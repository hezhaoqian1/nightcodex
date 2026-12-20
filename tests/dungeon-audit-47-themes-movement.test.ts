import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  applyCourtyardHearthVisibility,
  applyPatrolLanternVisibility,
  applySteleBrazierVisibility,
  computeVisible,
  createCourtyardHearths,
  createPatrolLanterns,
  createSteleBraziers,
  generateDungeonFloor,
  igniteSteleBrazier,
  kindleCourtyardHearth,
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_LIGHT_RADIUS,
  updateFloorVisibility,
  type CourtyardHearthNode,
  type DungeonFloor,
  type EncounterNode,
  type PatrolLanternNode,
  type Point,
  type Room,
  type SecretRoomNode,
  type SteleBrazierNode,
  type TileKind,
} from '../src/sim/dungeon/index';
import { createRngCursor, createRngState } from '../src/sim/rng';

function buildOpenLargeFloor(options: {
  readonly width: number;
  readonly height: number;
  readonly floorIndex: 1 | 2 | 3;
  readonly playerPos: Point;
  readonly visionRadius: number;
  readonly encounters?: readonly EncounterNode[];
  readonly secretRooms?: readonly SecretRoomNode[];
}): DungeonFloor {
  const { width, height } = options;
  const total = width * height;
  const tiles = new Array<TileKind>(total).fill('floor');
  for (let x = 0; x < width; x++) {
    tiles[x] = 'wall';
    tiles[(height - 1) * width + x] = 'wall';
  }
  for (let y = 0; y < height; y++) {
    tiles[y * width] = 'wall';
    tiles[y * width + (width - 1)] = 'wall';
  }
  // Sprinkle deterministic interior pillars for non-trivial shadowcasting & BFS routing
  for (let y = 6; y < height - 6; y += 12) {
    for (let x = 6; x < width - 6; x += 12) {
      if (x === options.playerPos.x && y === options.playerPos.y) {
        continue;
      }
      tiles[y * width + x] = 'wall';
    }
  }
  const stairsPos: Point = { x: width - 2, y: height - 2 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

  return {
    floorIndex: options.floorIndex,
    width,
    height,
    tiles,
    rooms: [
      {
        id: 0,
        x: 1,
        y: 1,
        width: width - 2,
        height: height - 2,
        center: { x: Math.floor(width / 2), y: Math.floor(height / 2) },
        kind: 'spawn',
      },
    ],
    playerPos: options.playerPos,
    stairsPos,
    encounters: options.encounters ?? [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: options.secretRooms ?? [],
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
    visionRadius: options.visionRadius,
    isBossFloor: false,
    stairsUnlocked: true,
  };
}

function buildCorridorFloor(options: {
  readonly floorIndex: 1 | 2 | 3;
  readonly visionRadius?: number;
  readonly encounters?: readonly EncounterNode[];
}): DungeonFloor {
  const width = 28;
  const height = 10;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const setTile = (x: number, y: number, tile: TileKind): void => {
    tiles[y * width + x] = tile;
  };
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 2, width: 4, height: 5, center: { x: 2, y: 4 }, kind: 'spawn' },
    { id: 1, x: 7, y: 2, width: 5, height: 5, center: { x: 9, y: 4 }, kind: 'normal' },
    { id: 2, x: 15, y: 2, width: 5, height: 5, center: { x: 17, y: 4 }, kind: 'vault' },
    { id: 3, x: 22, y: 2, width: 5, height: 5, center: { x: 24, y: 4 }, kind: 'stairs' },
  ];
  for (const r of rooms) {
    for (let y = r.y; y < r.y + r.height; y++) {
      for (let x = r.x; x < r.x + r.width; x++) {
        setTile(x, y, 'floor');
      }
    }
  }
  for (let x = 5; x <= 6; x++) setTile(x, 4, 'corridor');
  for (let x = 12; x <= 14; x++) setTile(x, 4, 'corridor');
  for (let x = 20; x <= 21; x++) setTile(x, 4, 'corridor');
  setTile(24, 4, 'stairs_down');

  const base: DungeonFloor = {
    floorIndex: options.floorIndex,
    width,
    height,
    tiles,
    rooms,
    playerPos: { x: 2, y: 4 },
    stairsPos: { x: 24, y: 4 },
    encounters: options.encounters ?? [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
    visionRadius: options.visionRadius ?? 2,
    isBossFloor: false,
    stairsUnlocked: true,
  };
  return updateFloorVisibility(base);
}

function fullGridVisibilityOracle(
  floor: DungeonFloor,
  sources: readonly { readonly pos: Point; readonly radius: number }[],
): { readonly visible: readonly boolean[]; readonly explored: readonly boolean[] } {
  const { width, height, tiles } = floor;
  const total = width * height;
  const secretMask = new Uint8Array(total);
  for (const sr of floor.secretRooms ?? []) {
    if (!sr.revealed) {
      for (const ct of sr.chamberTiles) {
        if (ct.x >= 0 && ct.x < width && ct.y >= 0 && ct.y < height) {
          secretMask[ct.y * width + ct.x] = 1;
        }
      }
    }
  }

  const vis = computeVisible(width, height, tiles, floor.playerPos, floor.visionRadius);
  for (const src of sources) {
    const idx = src.pos.y * width + src.pos.x;
    if (
      src.pos.x < 0 ||
      src.pos.x >= width ||
      src.pos.y < 0 ||
      src.pos.y >= height ||
      tiles[idx] === 'wall' ||
      secretMask[idx] === 1
    ) {
      continue;
    }
    const lit = computeVisible(width, height, tiles, src.pos, src.radius);
    for (let i = 0; i < total; i++) {
      if (lit[i] === true) {
        vis[i] = true;
      }
    }
  }

  const nextVisible = new Array<boolean>(total);
  const nextExplored = new Array<boolean>(total);
  for (let i = 0; i < total; i++) {
    const v = secretMask[i] === 1 ? false : vis[i] === true;
    nextVisible[i] = v;
    nextExplored[i] = floor.explored[i] === true || v;
  }
  return { visible: nextVisible, explored: nextExplored };
}

function makeExtraThrowingGetter<T extends object>(
  base: T,
  extraProp: string,
  msg: string,
  enumerable = true,
): T {
  const copy: Record<string, unknown> = {
    ...(base as unknown as Record<string, unknown>),
  };
  Object.defineProperty(copy, extraProp, {
    enumerable,
    configurable: true,
    get(): never {
      throw new Error(msg);
    },
  });
  return copy as unknown as T;
}

function makeThrowingOwnKeysProxy<T extends object>(base: T, msg: string): T {
  return new Proxy({ ...(base as unknown as Record<string, unknown>) }, {
    ownKeys(): never {
      throw new Error(msg);
    },
  }) as unknown as T;
}

function makeThrowingDescriptorProxy<T extends object>(base: T, msg: string): T {
  return new Proxy({ ...(base as unknown as Record<string, unknown>) }, {
    getOwnPropertyDescriptor(): never {
      throw new Error(msg);
    },
  }) as unknown as T;
}

function makeEncounter(
  id: string,
  pos: Point,
  overrides: Partial<EncounterNode> = {},
): EncounterNode {
  return {
    id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'chasing',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
    ...(overrides.disengageGraceSteps !== undefined
      ? { disengageGraceSteps: overrides.disengageGraceSteps }
      : {}),
  };
}

describe('[WORLD-AUD-47.2A][P1] Bounded local-box visibility & source deduplication in 2F Stele Braziers & 3F Patrol Lanterns', () => {
  it('1. applySteleBrazierVisibility bounds N=2,000 lit braziers and N=5,000 huge-radius braziers on 300x300 to < 50ms while preserving 100% bit-parity on normal floors & fail-closed validation beyond cap', () => {
    // 1a. Exact bit-for-bit parity vs full-grid computeVisible oracle across generated 2F floors
    for (let seed = 1; seed <= 5; seed++) {
      const floor = generateDungeonFloor(createRngCursor(createRngState(47200 + seed * 31)), {
        width: 40,
        height: 26,
        floorIndex: 2,
        includeSecretRoom: true,
        includeVault: true,
      });
      const braziers = createSteleBraziers(floor);
      const litBraziers: SteleBrazierNode[] = braziers.map((b) => ({
        ...b,
        state: 'lit',
        turnsRemaining: 6,
      }));
      const actual = applySteleBrazierVisibility(floor, litBraziers);
      // Aligned with [WORLD-AUD-61.3]: canonical braziers (lightRadius >= 6) dynamically expand
      // to min(max(lightRadius, floor.visionRadius + 1), 32) while synthetic lightRadius < 6 stays unboosted.
      const expected = fullGridVisibilityOracle(
        floor,
        litBraziers.map((b) => ({
          pos: b.pos,
          radius:
            b.lightRadius >= STELE_BRAZIER_LIGHT_RADIUS
              ? Math.min(Math.max(b.lightRadius, floor.visionRadius + 1), 32)
              : b.lightRadius,
        })),
      );
      expect(actual.visible, `2F seed=${seed} visible bit-parity`).toEqual(expected.visible);
      expect(actual.explored, `2F seed=${seed} explored bit-parity`).toEqual(expected.explored);
    }

    // 1b. Performance DoS guard: N = 2,000 lit braziers on 300x300 (mix of duplicate coords + distinct coords)
    const width = 300;
    const height = 300;
    const secretPos: Point = { x: 25, y: 25 };
    const largeFloor = buildOpenLargeFloor({
      width,
      height,
      floorIndex: 2,
      playerPos: { x: 10, y: 10 },
      visionRadius: 5,
      secretRooms: [
        {
          id: 'sr_sealed',
          crackedWallPos: { x: 24, y: 25 },
          pos: secretPos,
          chamberTiles: [secretPos],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ],
    });

    const braziers2k: SteleBrazierNode[] = [];
    // Duplicate coordinate (40, 40) with smaller radius first, larger radius later -> dedup keeps max radius (6)
    braziers2k.push({
      id: 'dup_small',
      pos: { x: 40, y: 40 },
      roomId: 0,
      state: 'lit',
      turnsRemaining: 6,
      lightRadius: 2,
      alertRadius: 7,
    });
    braziers2k.push({
      id: 'dup_large',
      pos: { x: 40, y: 40 },
      roomId: 0,
      state: 'lit',
      turnsRemaining: 6,
      lightRadius: 6,
      alertRadius: 7,
    });
    // Brazier adjacent to sealed secret chamber (25, 25) must never leak secret interior
    braziers2k.push({
      id: 'near_secret',
      pos: { x: 23, y: 25 },
      roomId: 0,
      state: 'lit',
      turnsRemaining: 6,
      lightRadius: 6,
      alertRadius: 7,
    });
    for (let i = 3; i < 2_000; i++) {
      const bx = 50 + ((i * 7) % 240);
      const by = 50 + (Math.floor(i / 35) * 4) % 240;
      braziers2k.push({
        id: `b_${i}`,
        pos: { x: bx, y: by },
        roomId: 0,
        state: 'lit',
        turnsRemaining: 6,
        lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
        alertRadius: STELE_BRAZIER_ALERT_RADIUS,
      });
    }

    const t0 = performance.now();
    const lit2k = applySteleBrazierVisibility(largeFloor, braziers2k);
    const ms2k = performance.now() - t0;
    expect(ms2k, `applySteleBrazierVisibility(300x300, N=2000) took ${ms2k.toFixed(2)}ms`).toBeLessThan(50);
    // Max radius kept on duplicate coordinate (40, 40): tile (45, 40) at dist 5 must be lit!
    expect(lit2k.visible[40 * width + 45]).toBe(true);
    // Secret chamber interior remains masked
    expect(lit2k.visible[secretPos.y * width + secretPos.x]).toBe(false);

    // 1c. Adversarial N = 5,000 braziers with huge lightRadius = 500 on 300x300
    const braziers5kHuge: SteleBrazierNode[] = new Array<SteleBrazierNode>(5_000);
    for (let i = 0; i < 5_000; i++) {
      braziers5kHuge[i] = {
        id: `huge_${i}`,
        pos: { x: 2 + ((i * 3) % 290), y: 2 + ((i * 5) % 290) },
        roomId: 0,
        state: 'lit',
        turnsRemaining: 6,
        lightRadius: 500,
        alertRadius: 7,
      };
    }
    const tHuge = performance.now();
    const litHuge = applySteleBrazierVisibility(largeFloor, braziers5kHuge);
    const msHuge = performance.now() - tHuge;
    expect(msHuge, `applySteleBrazierVisibility(300x300, N=5000, r=500) took ${msHuge.toFixed(2)}ms`).toBeLessThan(50);
    expect(litHuge.visible[10 * width + 10]).toBe(true);

    // 1d. Fail-closed preserved even when hostile element sits beyond index 64!
    const valid100: SteleBrazierNode[] = braziers2k.slice(0, 100);
    const throwing101: SteleBrazierNode = Object.defineProperty(
      { ...valid100[0] },
      'state',
      {
        enumerable: true,
        configurable: true,
        get(): never {
          throw new Error('hostile past cap');
        },
      },
    ) as unknown as SteleBrazierNode;
    expect(applySteleBrazierVisibility(lit2k, [...valid100, throwing101])).toBe(lit2k);
  });

  it('2. igniteSteleBrazier bounds N=2,000 already-lit braziers + trailing unlit target on 300x300 to < 50ms while always illuminating the newly ignited target', () => {
    const width = 300;
    const height = 300;
    const targetPos: Point = { x: 260, y: 260 };
    const nearEnc = makeEncounter('enc_near_target', { x: 264, y: 260 }, { aiState: 'idle' });
    const largeFloor = buildOpenLargeFloor({
      width,
      height,
      floorIndex: 2,
      playerPos: { x: 10, y: 10 },
      visionRadius: 5,
      encounters: [nearEnc],
    });

    const braziers: SteleBrazierNode[] = [];
    for (let i = 0; i < 2_000; i++) {
      braziers.push({
        id: `lit_${i}`,
        pos: { x: 20 + ((i * 5) % 200), y: 20 + ((i * 7) % 200) },
        roomId: 0,
        state: 'lit',
        turnsRemaining: 6,
        lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
        alertRadius: STELE_BRAZIER_ALERT_RADIUS,
      });
    }
    braziers.push({
      id: 'target_trailing',
      pos: targetPos,
      roomId: 0,
      state: 'unlit',
      turnsRemaining: 0,
      lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
      alertRadius: STELE_BRAZIER_ALERT_RADIUS,
    });

    const t0 = performance.now();
    const res = igniteSteleBrazier(largeFloor, braziers, targetPos);
    const ms = performance.now() - t0;

    expect(ms, `igniteSteleBrazier(300x300, N=2001) took ${ms.toFixed(2)}ms`).toBeLessThan(50);
    expect(res.ignitedId).toBe('target_trailing');
    expect(res.alertedIds).toEqual(['enc_near_target']);
    // Newly ignited trailing target MUST be illuminated even though 2,000 lit braziers preceded it!
    expect(res.floor.visible[targetPos.y * width + targetPos.x]).toBe(true);
    expect(res.floor.visible[targetPos.y * width + (targetPos.x + 5)]).toBe(true);
  });

  it('3. applyPatrolLanternVisibility bounds N=2,000 lanterns and N=5,000 huge-radius lanterns on 300x300 to < 50ms while preserving 100% bit-parity on normal 3F floors & fail-closed validation beyond cap', () => {
    // 3a. Exact bit-for-bit parity vs full-grid computeVisible oracle across generated 3F floors
    for (let seed = 1; seed <= 5; seed++) {
      const floor = generateDungeonFloor(createRngCursor(createRngState(47300 + seed * 37)), {
        width: 40,
        height: 26,
        floorIndex: 3,
        includeSecretRoom: true,
        includeVault: true,
      });
      const lanterns = createPatrolLanterns(floor);
      const actual = applyPatrolLanternVisibility(floor, lanterns);
      const activeSources: { readonly pos: Point; readonly radius: number }[] = [];
      for (const l of lanterns) {
        const pt = l.route[l.routeIndex];
        if (pt !== undefined) {
          activeSources.push({ pos: pt, radius: l.lightRadius });
        }
      }
      const expected = fullGridVisibilityOracle(floor, activeSources);
      expect(actual.visible, `3F seed=${seed} visible bit-parity`).toEqual(expected.visible);
      expect(actual.explored, `3F seed=${seed} explored bit-parity`).toEqual(expected.explored);
    }

    // 3b. Performance DoS guard: N = 2,000 lanterns on 300x300
    const width = 300;
    const height = 300;
    const largeFloor = buildOpenLargeFloor({
      width,
      height,
      floorIndex: 3,
      playerPos: { x: 10, y: 10 },
      visionRadius: 5,
    });

    const lanterns2k: PatrolLanternNode[] = [
      { id: 'dup_l_small', route: [{ x: 35, y: 35 }], routeIndex: 0, lightRadius: 1 },
      { id: 'dup_l_large', route: [{ x: 35, y: 35 }], routeIndex: 0, lightRadius: 4 },
    ];
    for (let i = 2; i < 2_000; i++) {
      lanterns2k.push({
        id: `l_${i}`,
        route: [{ x: 45 + ((i * 7) % 245), y: 45 + ((i * 11) % 245) }],
        routeIndex: 0,
        lightRadius: 3,
      });
    }

    const t0 = performance.now();
    const lit2k = applyPatrolLanternVisibility(largeFloor, lanterns2k);
    const ms2k = performance.now() - t0;
    expect(ms2k, `applyPatrolLanternVisibility(300x300, N=2000) took ${ms2k.toFixed(2)}ms`).toBeLessThan(50);
    // Max radius (4) kept on duplicate coordinate (35, 35): tile (39, 35) at dist 4 is lit!
    expect(lit2k.visible[35 * width + 39]).toBe(true);

    // 3c. Adversarial N = 5,000 huge-radius lanterns on 300x300
    const lanterns5kHuge: PatrolLanternNode[] = new Array<PatrolLanternNode>(5_000);
    for (let i = 0; i < 5_000; i++) {
      lanterns5kHuge[i] = {
        id: `lh_${i}`,
        route: [{ x: 2 + ((i * 3) % 290), y: 2 + ((i * 5) % 290) }],
        routeIndex: 0,
        lightRadius: 500,
      };
    }
    const tHuge = performance.now();
    applyPatrolLanternVisibility(largeFloor, lanterns5kHuge);
    const msHuge = performance.now() - tHuge;
    expect(msHuge, `applyPatrolLanternVisibility(300x300, N=5000, r=500) took ${msHuge.toFixed(2)}ms`).toBeLessThan(50);

    // 3d. Fail-closed preserved when hostile lantern sits beyond index 64
    const valid100 = lanterns2k.slice(0, 100);
    const throwing101 = Object.defineProperty({ ...valid100[0] }, 'route', {
      enumerable: true,
      configurable: true,
      get(): never {
        throw new Error('hostile lantern past cap');
      },
    }) as unknown as PatrolLanternNode;
    expect(applyPatrolLanternVisibility(lit2k, [...valid100, throwing101])).toBe(lit2k);
  });
});

describe('[WORLD-AUD-47.2B][P1] Bounded O(1)-occupancy & reverse-BFS advanceEncounters hardening', () => {
  it('4. advanceEncounters completes in < 50ms for E=400 and E=2,000 chasing encounters on a 200x200 floor with zero stacking and proper de-aggro', () => {
    const width = 200;
    const height = 200;
    const playerPos: Point = { x: 100, y: 100 };

    const buildCrowdEncounters = (count: number): EncounterNode[] => {
      const list: EncounterNode[] = [];
      const used = new Set<number>();
      used.add(playerPos.y * width + playerPos.x);
      // Place encounters in concentric rings around playerPos starting at Chebyshev radius 3
      // (all Manhattan dist >= 3, so Pass 1 does not trigger immediate engagement!)
      let placed = 0;
      for (let ring = 3; ring < 90 && placed < count; ring++) {
        for (let y = playerPos.y - ring; y <= playerPos.y + ring && placed < count; y++) {
          for (let x = playerPos.x - ring; x <= playerPos.x + ring && placed < count; x++) {
            if (
              Math.max(Math.abs(x - playerPos.x), Math.abs(y - playerPos.y)) !== ring
            ) {
              continue;
            }
            // Skip interior pillar tiles (every 12 starting at 6)
            if (x >= 6 && x < width - 6 && (x - 6) % 12 === 0 && y >= 6 && y < height - 6 && (y - 6) % 12 === 0) {
              continue;
            }
            const idx = y * width + x;
            if (used.has(idx)) {
              continue;
            }
            used.add(idx);
            list.push(
              makeEncounter(`chaser_${placed}`, { x, y }, {
                aiState: 'chasing',
                aggroRadius: 8,
                // Keep encounters chasing even when far via boss tier on half, normal on half
                tier: placed % 2 === 0 ? 'boss' : 'common',
              }),
            );
            placed += 1;
          }
        }
      }
      return list;
    };

    for (const count of [400, 2_000] as const) {
      const encounters = buildCrowdEncounters(count);
      expect(encounters.length).toBe(count);

      const floor = buildOpenLargeFloor({
        width,
        height,
        floorIndex: 1,
        playerPos,
        visionRadius: 7,
        encounters,
      });

      const t0 = performance.now();
      const res = advanceEncounters(floor);
      const ms = performance.now() - t0;

      expect(
        ms,
        `advanceEncounters(200x200, E=${count}) took ${ms.toFixed(2)}ms`,
      ).toBeLessThan(50);
      expect(res.triggeredEncounterId).toBeUndefined();
      expect(res.movedEncounters.length).toBeGreaterThan(0);

      // Strict zero-stacking invariant across all E encounters + zero wall/player overlaps
      const occupiedAfter = new Set<number>();
      for (const enc of res.floor.encounters) {
        const idx = enc.pos.y * width + enc.pos.x;
        expect(res.floor.tiles[idx], `${enc.id} stepped onto walkable tile`).not.toBe('wall');
        expect(idx, `${enc.id} did not stack onto player`).not.toBe(playerPos.y * width + playerPos.x);
        expect(occupiedAfter.has(idx), `${enc.id} did not stack onto another encounter`).toBe(false);
        occupiedAfter.add(idx);
      }
    }
  });

  it('5. advanceEncounters preserves exact clockwise [U,R,D,L] tie-breaking, blocker flanking, corridor queuing, trap/POI avoidance, unreachable de-aggro, and duplicate-ID occupancy parity', () => {
    // 5a. Clockwise tie-breaking: open room from (1,1) to (4,4) -> Right (2,1) beats Down (1,2)
    //     and from (4,4) to (1,1) -> Up (4,3) beats Left (3,4)
    const width = 10;
    const height = 10;
    const tiles = new Array<TileKind>(width * height).fill('floor');
    for (let i = 0; i < width; i++) {
      tiles[i] = 'wall';
      tiles[(height - 1) * width + i] = 'wall';
      tiles[i * width] = 'wall';
      tiles[i * width + (width - 1)] = 'wall';
    }
    tiles[8 * width + 8] = 'stairs_down';

    const tieFloor = updateFloorVisibility({
      floorIndex: 1,
      width,
      height,
      tiles,
      rooms: [{ id: 0, x: 1, y: 1, width: 8, height: 8, center: { x: 4, y: 4 }, kind: 'spawn' }],
      playerPos: { x: 4, y: 4 },
      stairsPos: { x: 8, y: 8 },
      encounters: [
        makeEncounter('nw', { x: 1, y: 1 }),
        makeEncounter('se', { x: 7, y: 7 }),
      ],
      shrines: [],
      traps: [],
      visible: new Array<boolean>(width * height).fill(false),
      explored: new Array<boolean>(width * height).fill(false),
      visionRadius: 8,
      isBossFloor: false,
      stairsUnlocked: true,
    });
    const tieRes = advanceEncounters(tieFloor);
    expect(tieRes.floor.encounters[0]?.pos).toEqual({ x: 2, y: 1 }); // Right beats Down
    expect(tieRes.floor.encounters[1]?.pos).toEqual({ x: 7, y: 6 }); // Up beats Left

    // 5b. Blocker two steps ahead in open room triggers exact detour (Up to (1,1), NOT Right to (2,2))
    const flankRows = [
      '#########',
      '#.......#',
      '#.......#',
      '#.......#',
      '#########',
    ];
    const fw = 9;
    const fh = 5;
    const ftiles: TileKind[] = [];
    for (const row of flankRows) {
      for (const ch of row) ftiles.push(ch === '#' ? 'wall' : 'floor');
    }
    ftiles[3 * fw + 7] = 'stairs_down';
    const flankFloor = updateFloorVisibility({
      floorIndex: 1,
      width: fw,
      height: fh,
      tiles: ftiles,
      rooms: [{ id: 0, x: 1, y: 1, width: 7, height: 3, center: { x: 4, y: 2 }, kind: 'spawn' }],
      playerPos: { x: 5, y: 2 },
      stairsPos: { x: 7, y: 3 },
      encounters: [
        makeEncounter('chaser', { x: 1, y: 2 }),
        makeEncounter('blocker_mid', { x: 3, y: 2 }, { aiState: 'idle', aggroRadius: 0 }),
      ],
      shrines: [],
      traps: [],
      visible: new Array<boolean>(fw * fh).fill(false),
      explored: new Array<boolean>(fw * fh).fill(false),
      visionRadius: 8,
      isBossFloor: false,
      stairsUnlocked: true,
    });
    const flankRes = advanceEncounters(flankFloor);
    expect(flankRes.floor.encounters[0]?.pos).toEqual({ x: 1, y: 1 });

    // 5c. 1-tile corridor queuing: chaser behind a blocker 2 steps ahead still advances 1 step into the corridor!
    const corrRows = [
      '#########',
      '#.......#',
      '#########',
    ];
    const ctiles: TileKind[] = [];
    for (const row of corrRows) {
      for (const ch of row) ctiles.push(ch === '#' ? 'wall' : 'floor');
    }
    ctiles[1 * 9 + 7] = 'stairs_down';
    const corrFloor = updateFloorVisibility({
      floorIndex: 1,
      width: 9,
      height: 3,
      tiles: ctiles,
      rooms: [{ id: 0, x: 1, y: 1, width: 7, height: 1, center: { x: 4, y: 1 }, kind: 'spawn' }],
      playerPos: { x: 6, y: 1 },
      stairsPos: { x: 7, y: 1 },
      encounters: [
        makeEncounter('back_chaser', { x: 1, y: 1 }),
        makeEncounter('front_idle', { x: 3, y: 1 }, { aiState: 'idle', aggroRadius: 0 }),
      ],
      shrines: [],
      traps: [],
      visible: new Array<boolean>(27).fill(false),
      explored: new Array<boolean>(27).fill(false),
      visionRadius: 8,
      isBossFloor: false,
      stairsUnlocked: true,
    });
    const corrRes = advanceEncounters(corrFloor);
    expect(corrRes.floor.encounters[0]?.pos).toEqual({ x: 2, y: 1 });

    // 5d. Duplicate-ID edge case: slot with same id does NOT treat its own duplicate-id peer as an "other" blocker,
    //     while still blocking distinct-id peers (exact parity with legacy isTileOccupiedByOtherSlot)
    const dupIdFloor: DungeonFloor = {
      ...corrFloor,
      encounters: [
        makeEncounter('dup_id', { x: 1, y: 1 }),
        makeEncounter('dup_id', { x: 2, y: 1 }, { aiState: 'idle', aggroRadius: 0 }),
      ],
    };
    const dupRes = advanceEncounters(dupIdFloor);
    expect(dupRes.floor.encounters[0]?.pos).toEqual({ x: 2, y: 1 });
  });
});

describe('[WORLD-AUD-47.3][P2] Order-independent fail-closed hardening for extra own-enumerable throwing getters & hostile Proxy traps', () => {
  it('6. igniteSteleBrazier fails closed identically in both orders for extra own-enumerable throwing getters and Proxy ownKeys/descriptor traps while preserving 0x other-pos reads and clean extra props', () => {
    const idleEncounter = makeEncounter('enc_near_b0', { x: 11, y: 4 }, { aiState: 'idle' });
    const baseFloor = buildCorridorFloor({
      floorIndex: 2,
      visionRadius: 2,
      encounters: [idleEncounter],
    });
    const braziers = createSteleBraziers(baseFloor);
    expect(braziers.length).toBe(2);
    const b0 = braziers[0] as SteleBrazierNode;
    const b1 = braziers[1] as SteleBrazierNode;
    const b0Idx = b0.pos.y * baseFloor.width + b0.pos.x;

    // Non-vacuous baseline
    expect(baseFloor.visible[b0Idx]).toBe(false);
    const baseline = igniteSteleBrazier(baseFloor, [b0], b0.pos);
    expect(baseline.ignitedId).toBe(b0.id);
    expect(baseline.alertedIds).toEqual(['enc_near_b0']);
    expect(baseline.floor.visible[b0Idx]).toBe(true);

    const hostileCases: readonly { readonly label: string; readonly node: SteleBrazierNode }[] = [
      {
        label: 'valid same-pos + extra own-enumerable throwing getter',
        node: makeExtraThrowingGetter({ ...b0, id: 'hostile_extra' }, 'extraBomb', 'boom extra'),
      },
      {
        label: 'malformed lightRadius=0 same-pos + extra own-enumerable throwing getter',
        node: makeExtraThrowingGetter(
          { ...b0, id: 'hostile_malformed_extra', lightRadius: 0 },
          'extraBomb',
          'boom malformed extra',
        ),
      },
      {
        label: 'same-pos Proxy with throwing ownKeys trap',
        node: makeThrowingOwnKeysProxy({ ...b0, id: 'hostile_ownKeys' }, 'boom ownKeys'),
      },
      {
        label: 'same-pos Proxy with throwing getOwnPropertyDescriptor trap',
        node: makeThrowingDescriptorProxy({ ...b0, id: 'hostile_desc' }, 'boom desc'),
      },
    ];

    for (const tc of hostileCases) {
      const listBefore: readonly SteleBrazierNode[] = [tc.node, b0];
      const resBefore = igniteSteleBrazier(baseFloor, listBefore, b0.pos);
      expect(resBefore.ignitedId, `${tc.label} [hostile, clean]`).toBeUndefined();
      expect(resBefore.alertedIds, `${tc.label} [hostile, clean] alertedIds`).toEqual([]);
      expect(resBefore.floor, `${tc.label} [hostile, clean] floor`).toBe(baseFloor);
      expect(resBefore.braziers, `${tc.label} [hostile, clean] braziers`).toBe(listBefore);

      const listAfter: readonly SteleBrazierNode[] = [b0, tc.node];
      const resAfter = igniteSteleBrazier(baseFloor, listAfter, b0.pos);
      expect(resAfter.ignitedId, `${tc.label} [clean, hostile] must ALSO fail closed`).toBeUndefined();
      expect(resAfter.alertedIds, `${tc.label} [clean, hostile] alertedIds`).toEqual([]);
      expect(resAfter.floor, `${tc.label} [clean, hostile] floor`).toBe(baseFloor);
      expect(resAfter.braziers, `${tc.label} [clean, hostile] braziers`).toBe(listAfter);
      expect(resAfter.floor.visible[b0Idx], `${tc.label} [clean, hostile] stays dark`).toBe(false);
    }

    // Non-enumerable throwing extra getter does NOT break clean target (matches cloneObjectSafe)
    const nonEnumSibling = makeExtraThrowingGetter(
      { ...b0, id: 'non_enum_extra' },
      'hiddenBomb',
      'should not read non-enumerable',
      false,
    );
    expect(igniteSteleBrazier(baseFloor, [b0, nonEnumSibling], b0.pos).ignitedId).toBe(b0.id);

    // Other-pos 'unlit' sibling with extra throwing getter incurs 0 extra reads and does NOT block b0!
    let otherExtraReads = 0;
    const otherPosExtra: SteleBrazierNode = Object.defineProperty(
      { ...b1 },
      'extraBomb',
      {
        enumerable: true,
        configurable: true,
        get(): never {
          otherExtraReads += 1;
          throw new Error('other-pos extra must not be read');
        },
      },
    ) as unknown as SteleBrazierNode;
    expect(igniteSteleBrazier(baseFloor, [b0, otherPosExtra], b0.pos).ignitedId).toBe(b0.id);
    expect(igniteSteleBrazier(baseFloor, [otherPosExtra, b0], b0.pos).ignitedId).toBe(b0.id);
    expect(otherExtraReads).toBe(0);

    // Clean extra own-enumerable property is preserved on winning target and read <= 1x
    let extraReads = 0;
    const cleanWithExtra: SteleBrazierNode = Object.defineProperty(
      { ...b0 },
      'customTag',
      {
        enumerable: true,
        configurable: true,
        get(): string {
          extraReads += 1;
          return 'ancient_stele';
        },
      },
    ) as unknown as SteleBrazierNode;
    const cleanRes = igniteSteleBrazier(baseFloor, [cleanWithExtra], b0.pos);
    expect(cleanRes.ignitedId).toBe(b0.id);
    expect(extraReads).toBe(1);
    expect((cleanRes.braziers[0] as unknown as Record<string, unknown>)['customTag']).toBe('ancient_stele');
  });

  it('7. kindleCourtyardHearth fails closed identically in both orders for extra own-enumerable throwing getters and Proxy ownKeys/descriptor traps without banking kindled sibling', () => {
    const baseFloor = buildCorridorFloor({ floorIndex: 1, visionRadius: 2 });
    const initial = createCourtyardHearths(baseFloor);
    expect(initial.length).toBe(2);
    const h0 = initial[0] as CourtyardHearthNode;
    const h1 = initial[1] as CourtyardHearthNode;

    const firstKindle = kindleCourtyardHearth(baseFloor, initial, h0.pos);
    expect(firstKindle.kindledId).toBe(h0.id);
    const kindledFloor = firstKindle.floor;
    const kindledH0 = firstKindle.hearths[0] as CourtyardHearthNode;
    const h1Idx = h1.pos.y * baseFloor.width + h1.pos.x;

    // Non-vacuous baseline
    expect(kindledFloor.visible[h1Idx]).toBe(false);
    const baseline = kindleCourtyardHearth(kindledFloor, [kindledH0, h1], h1.pos);
    expect(baseline.kindledId).toBe(h1.id);
    expect(baseline.bankedId).toBe(h0.id);
    expect(baseline.floor.visible[h1Idx]).toBe(true);

    const hostileCases: readonly { readonly label: string; readonly node: CourtyardHearthNode }[] = [
      {
        label: 'valid same-pos dim + extra own-enumerable throwing getter',
        node: makeExtraThrowingGetter({ ...h1, id: 'hostile_extra' }, 'extraBomb', 'boom extra'),
      },
      {
        label: 'malformed id="" same-pos dim + extra own-enumerable throwing getter',
        node: makeExtraThrowingGetter({ ...h1, id: '' }, 'extraBomb', 'boom malformed extra'),
      },
      {
        label: 'same-pos dim Proxy with throwing ownKeys trap',
        node: makeThrowingOwnKeysProxy({ ...h1, id: 'hostile_ownKeys' }, 'boom ownKeys'),
      },
      {
        label: 'same-pos dim Proxy with throwing getOwnPropertyDescriptor trap',
        node: makeThrowingDescriptorProxy({ ...h1, id: 'hostile_desc' }, 'boom desc'),
      },
    ];

    for (const tc of hostileCases) {
      const listBefore: readonly CourtyardHearthNode[] = [kindledH0, tc.node, h1];
      const resBefore = kindleCourtyardHearth(kindledFloor, listBefore, h1.pos);
      expect(resBefore.kindledId, `${tc.label} [hostile, clean]`).toBeUndefined();
      expect(resBefore.bankedId, `${tc.label} [hostile, clean] bankedId`).toBeUndefined();
      expect(resBefore.floor, `${tc.label} [hostile, clean] floor`).toBe(kindledFloor);
      expect(resBefore.hearths, `${tc.label} [hostile, clean] hearths`).toBe(listBefore);

      const listAfter: readonly CourtyardHearthNode[] = [kindledH0, h1, tc.node];
      const resAfter = kindleCourtyardHearth(kindledFloor, listAfter, h1.pos);
      expect(resAfter.kindledId, `${tc.label} [clean, hostile] must ALSO fail closed`).toBeUndefined();
      expect(resAfter.bankedId, `${tc.label} [clean, hostile] must NOT bank kindledH0`).toBeUndefined();
      expect(resAfter.floor, `${tc.label} [clean, hostile] floor`).toBe(kindledFloor);
      expect(resAfter.hearths, `${tc.label} [clean, hostile] hearths`).toBe(listAfter);
      expect(resAfter.hearths[0]?.state, `${tc.label} [clean, hostile] kindledH0 stays kindled`).toBe('kindled');
      expect(resAfter.floor.visible[h1Idx], `${tc.label} [clean, hostile] h1Idx stays dark`).toBe(false);
    }

    // Non-enumerable throwing extra getter does NOT break clean target
    const nonEnumSibling = makeExtraThrowingGetter(
      { ...h1, id: 'non_enum_extra' },
      'hiddenBomb',
      'should not read non-enumerable',
      false,
    );
    expect(kindleCourtyardHearth(kindledFloor, [kindledH0, h1, nonEnumSibling], h1.pos).kindledId).toBe(h1.id);

    // Other-pos 'dim' sibling with extra throwing getter incurs 0 extra reads and does NOT block h0!
    let otherExtraReads = 0;
    const otherPosExtra: CourtyardHearthNode = Object.defineProperty(
      { ...h1 },
      'extraBomb',
      {
        enumerable: true,
        configurable: true,
        get(): never {
          otherExtraReads += 1;
          throw new Error('other-pos extra must not be read');
        },
      },
    ) as unknown as CourtyardHearthNode;
    expect(kindleCourtyardHearth(baseFloor, [h0, otherPosExtra], h0.pos).kindledId).toBe(h0.id);
    expect(kindleCourtyardHearth(baseFloor, [otherPosExtra, h0], h0.pos).kindledId).toBe(h0.id);
    expect(otherExtraReads).toBe(0);

    // Clean extra own-enumerable property is preserved on winning target and read <= 1x
    let extraReads = 0;
    const cleanWithExtra: CourtyardHearthNode = Object.defineProperty(
      { ...h1 },
      'customTag',
      {
        enumerable: true,
        configurable: true,
        get(): string {
          extraReads += 1;
          return 'courtyard_flame';
        },
      },
    ) as unknown as CourtyardHearthNode;
    const cleanRes = kindleCourtyardHearth(kindledFloor, [kindledH0, cleanWithExtra], h1.pos);
    expect(cleanRes.kindledId).toBe(h1.id);
    expect(extraReads).toBe(1);
    expect((cleanRes.hearths[1] as unknown as Record<string, unknown>)['customTag']).toBe('courtyard_flame');
  });
});

describe('[COMMIT-207X-R2] Red Team R1 closure regressions', () => {
  it('8a. [P1] advanceEncounters duplicate-ID occupancy stays O(1) (< 50ms) for E=10,000 moving same-tile duplicate IDs on 300x300', () => {
    // Moving same-tile duplicate IDs: E = 10,000 chasing 'dup' at (10,10) -> (15,10) on 300x300
    const width = 300;
    const height = 300;
    const dupMoving: EncounterNode[] = new Array<EncounterNode>(10_000);
    for (let i = 0; i < 10_000; i++) {
      dupMoving[i] = makeEncounter('dup', { x: 10, y: 10 }, {
        aiState: 'chasing',
        aggroRadius: 8,
      });
    }
    const moveFloor = buildOpenLargeFloor({
      width,
      height,
      floorIndex: 1,
      playerPos: { x: 15, y: 10 },
      visionRadius: 6,
      encounters: dupMoving,
    });

    const tMove0 = performance.now();
    const moveRes = advanceEncounters(moveFloor);
    const msMove = performance.now() - tMove0;

    expect(
      msMove,
      `advanceEncounters(300x300, E=10000 same-tile dup moving) took ${msMove.toFixed(2)}ms`,
    ).toBeLessThan(50);
    expect(moveRes.movedEncounters.length).toBe(10_000);
    expect(moveRes.floor.encounters[0]?.pos).toEqual({ x: 11, y: 10 });
    expect(moveRes.floor.encounters[9_999]?.pos).toEqual({ x: 11, y: 10 });
  });

  it('8b. [P1] advanceEncounters duplicate-ID occupancy stays O(1) (< 50ms) for E=10,001 blocked 1-tile corridor duplicate-ID scan with exact blocking parity', () => {
    // Blocked 1-tile corridor duplicate-ID scan:
    // 5,000 chasing 'dup' at (10,10) + 5,000 idle 'dup' at (11,10) + 1 idle 'blocker' at (11,10)
    const corrW = 300;
    const corrH = 300;
    const corrTiles = new Array<TileKind>(corrW * corrH).fill('wall');
    for (let x = 8; x <= 18; x++) {
      corrTiles[10 * corrW + x] = 'floor';
    }
    corrTiles[10 * corrW + 18] = 'stairs_down';

    const blockedEncounters: EncounterNode[] = [];
    for (let i = 0; i < 5_000; i++) {
      blockedEncounters.push(
        makeEncounter('dup', { x: 10, y: 10 }, {
          aiState: 'chasing',
          aggroRadius: 8,
        }),
      );
    }
    for (let i = 0; i < 5_000; i++) {
      blockedEncounters.push(
        makeEncounter('dup', { x: 11, y: 10 }, {
          aiState: 'idle',
          aggroRadius: 0,
        }),
      );
    }
    // Place distinct-ID blocker at the tail of the (11,10) slot group (worst-case scan for naive buckets)
    blockedEncounters.push(
      makeEncounter('blocker', { x: 11, y: 10 }, {
        aiState: 'idle',
        aggroRadius: 0,
      }),
    );

    const baseCorrFloor: DungeonFloor = {
      floorIndex: 1,
      width: corrW,
      height: corrH,
      tiles: corrTiles,
      rooms: [
        { id: 0, x: 8, y: 10, width: 11, height: 1, center: { x: 13, y: 10 }, kind: 'spawn' },
      ],
      playerPos: { x: 15, y: 10 },
      stairsPos: { x: 18, y: 10 },
      encounters: blockedEncounters,
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      traps: [],
      secretRooms: [],
      visible: new Array<boolean>(corrW * corrH).fill(false),
      explored: new Array<boolean>(corrW * corrH).fill(false),
      visionRadius: 6,
      isBossFloor: false,
      stairsUnlocked: true,
    };

    const tBlocked0 = performance.now();
    const blockedRes = advanceEncounters(baseCorrFloor);
    const msBlocked = performance.now() - tBlocked0;

    expect(
      msBlocked,
      `advanceEncounters(300x300 corridor, E=10001 blocked dup scan) took ${msBlocked.toFixed(2)}ms`,
    ).toBeLessThan(50);
    // Strict blocking parity: distinct-ID 'blocker' at (11,10) blocks all 5,000 chasing 'dup'
    expect(blockedRes.movedEncounters.length).toBe(0);
    expect(blockedRes.floor.encounters[0]?.pos).toEqual({ x: 10, y: 10 });
    expect(blockedRes.floor.encounters[4_999]?.pos).toEqual({ x: 10, y: 10 });
    expect(blockedRes.floor.encounters[10_000]?.pos).toEqual({ x: 11, y: 10 });

    // Without 'blocker', same-ID idle 'dup' peers at (11,10) do NOT block chasing 'dup' (exact parity)
    const unblockedFloor: DungeonFloor = {
      ...baseCorrFloor,
      encounters: blockedEncounters.slice(0, 10_000),
    };
    const tUnblocked0 = performance.now();
    const unblockedRes = advanceEncounters(unblockedFloor);
    const msUnblocked = performance.now() - tUnblocked0;
    expect(
      msUnblocked,
      `advanceEncounters(300x300 corridor, E=10000 unblocked dup) took ${msUnblocked.toFixed(2)}ms`,
    ).toBeLessThan(50);
    expect(unblockedRes.movedEncounters.length).toBe(5_000);
    expect(unblockedRes.floor.encounters[0]?.pos).toEqual({ x: 11, y: 10 });
    expect(unblockedRes.floor.encounters[4_999]?.pos).toEqual({ x: 11, y: 10 });
  });

  it('9. [P2] resolved: true encounters do not trigger ADVANCE_CROWD_ENCOUNTER_THRESHOLD on a 60x40 split-room >1,024-expansion detour', () => {
    const width = 60;
    const height = 40;
    const total = width * height;
    const tiles = new Array<TileKind>(total).fill('floor');
    for (let x = 0; x < width; x++) {
      tiles[x] = 'wall';
      tiles[(height - 1) * width + x] = 'wall';
    }
    for (let y = 0; y < height; y++) {
      tiles[y * width] = 'wall';
      tiles[y * width + (width - 1)] = 'wall';
    }
    // Vertical split wall at x = 30 with only 2 doorways:
    // - direct doorway at (30, 20) plugged by an idle blocker
    // - far bottom detour doorway at (30, 38) requiring >1,024 BFS expansions to reach (35, 20)
    for (let y = 1; y < height - 1; y++) {
      if (y === 20 || y === 38) {
        continue;
      }
      tiles[y * width + 30] = 'wall';
    }
    const stairsPos: Point = { x: 58, y: 38 };
    tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

    const buildSplitFloor = (encounters: readonly EncounterNode[]): DungeonFloor => ({
      floorIndex: 1,
      width,
      height,
      tiles,
      rooms: [
        { id: 0, x: 1, y: 1, width: 58, height: 38, center: { x: 30, y: 20 }, kind: 'spawn' },
      ],
      playerPos: { x: 35, y: 20 },
      stairsPos,
      encounters,
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      traps: [],
      secretRooms: [],
      visible: new Array<boolean>(total).fill(false),
      explored: new Array<boolean>(total).fill(false),
      visionRadius: 6,
      isBossFloor: false,
      stairsUnlocked: true,
    });

    const liveChaser = makeEncounter('detour_chaser', { x: 29, y: 20 }, {
      aiState: 'chasing',
      tier: 'boss',
      aggroRadius: 8,
    });
    const doorBlocker = makeEncounter('door_blocker', { x: 30, y: 20 }, {
      aiState: 'idle',
      aggroRadius: 0,
    });

    // Baseline: 0 resolved encounters -> dynamic BFS explores >1,024 nodes and routes Down to (29, 21)
    const baseRes = advanceEncounters(buildSplitFloor([liveChaser, doorBlocker]));
    expect(baseRes.floor.encounters[0]?.pos).toEqual({ x: 29, y: 21 });

    // With 65 resolved: true encounters (total length = 67 > 64, but unresolved = 2 <= 64):
    // MUST still route cleanly around the detour identically to 0 resolved encounters!
    const resolved65: EncounterNode[] = [];
    for (let i = 0; i < 65; i++) {
      resolved65.push(
        makeEncounter(`resolved_${i}`, { x: 2 + (i % 13), y: 2 + Math.floor(i / 13) }, {
          aiState: 'idle',
          aggroRadius: 0,
          resolved: true,
        }),
      );
    }
    const withResolvedRes = advanceEncounters(
      buildSplitFloor([liveChaser, doorBlocker, ...resolved65]),
    );
    expect(withResolvedRes.floor.encounters[0]?.pos).toEqual(baseRes.floor.encounters[0]?.pos);
    expect(withResolvedRes.floor.encounters[0]?.pos).toEqual({ x: 29, y: 21 });

    // Non-vacuous check: when those 65 encounters are actually unresolved (unresolved = 67 > 64),
    // the 1,024-expansion crowd cap DOES engage (proving the detour exceeds 1,024 expansions)
    const liveCrowd65 = resolved65.map((e) => ({ ...e, resolved: false }));
    const withLiveCrowdRes = advanceEncounters(
      buildSplitFloor([liveChaser, doorBlocker, ...liveCrowd65]),
    );
    expect(withLiveCrowdRes.floor.encounters[0]?.pos).toEqual({ x: 29, y: 20 });
  });

  it('10. [P2] kindleCourtyardHearth clamps kindledRadius to MAX_THEME_LIGHT_RADIUS (32) identically to applyCourtyardHearthVisibility, keeps revealedCrackedWallIds consistent with visible, and is strictly idempotent', () => {
    const width = 90;
    const height = 90;
    const total = width * height;
    const tiles = new Array<TileKind>(total).fill('floor');
    for (let x = 0; x < width; x++) {
      tiles[x] = 'wall';
      tiles[(height - 1) * width + x] = 'wall';
    }
    for (let y = 0; y < height; y++) {
      tiles[y * width] = 'wall';
      tiles[y * width + (width - 1)] = 'wall';
    }
    const stairsPos: Point = { x: 88, y: 88 };
    tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

    // Hearth at (40, 40) with kindledRadius = 40 (> MAX_THEME_LIGHT_RADIUS = 32)
    // Cracked wall #1 at (76, 40) (distance 36: > 32, <= 40) -> MUST NOT be lit or reported
    // Cracked wall #2 at (40, 68) (distance 28: <= 32) -> MUST be lit and reported
    const farCrackedWall: Point = { x: 76, y: 40 };
    const farChamber: Point = { x: 77, y: 40 };
    const nearCrackedWall: Point = { x: 40, y: 68 };
    const nearChamber: Point = { x: 40, y: 69 };
    tiles[farCrackedWall.y * width + farCrackedWall.x] = 'wall';
    tiles[nearCrackedWall.y * width + nearCrackedWall.x] = 'wall';

    const secretRooms: readonly SecretRoomNode[] = [
      {
        id: 'sr_dist_36',
        crackedWallPos: farCrackedWall,
        pos: farChamber,
        chamberTiles: [farChamber],
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      },
      {
        id: 'sr_dist_28',
        crackedWallPos: nearCrackedWall,
        pos: nearChamber,
        chamberTiles: [nearChamber],
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      },
    ];

    const floor: DungeonFloor = {
      floorIndex: 1,
      width,
      height,
      tiles,
      rooms: [
        { id: 0, x: 1, y: 1, width: width - 2, height: height - 2, center: { x: 40, y: 40 }, kind: 'spawn' },
      ],
      playerPos: { x: 5, y: 5 },
      stairsPos,
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      traps: [],
      secretRooms,
      visible: new Array<boolean>(total).fill(false),
      explored: new Array<boolean>(total).fill(false),
      visionRadius: 3,
      isBossFloor: false,
      stairsUnlocked: true,
    };

    const hearth: CourtyardHearthNode = {
      id: 'hearth_r40',
      pos: { x: 40, y: 40 },
      roomId: 0,
      state: 'dim',
      turnsRemaining: 0,
      kindledRadius: 40,
      emberRadius: 4,
    };

    const kRes = kindleCourtyardHearth(floor, [hearth], hearth.pos);
    expect(kRes.kindledId).toBe('hearth_r40');

    // Distance 32 tile is lit; distance 33 and distance 36 cracked wall are NOT lit
    expect(kRes.floor.visible[40 * width + 72]).toBe(true);
    expect(kRes.floor.visible[40 * width + 73]).toBe(false);
    expect(kRes.floor.visible[farCrackedWall.y * width + farCrackedWall.x]).toBe(false);
    // Distance 28 cracked wall IS lit, and its sealed chamber remains masked
    expect(kRes.floor.visible[nearCrackedWall.y * width + nearCrackedWall.x]).toBe(true);
    expect(kRes.floor.visible[nearChamber.y * width + nearChamber.x]).toBe(false);

    // revealedCrackedWallIds stays 100% consistent with visible
    expect(kRes.revealedCrackedWallIds).toEqual(['sr_dist_28']);

    // Strict idempotency: re-applying courtyard hearth visibility returns the exact same floor reference!
    expect(applyCourtyardHearthVisibility(kRes.floor, kRes.hearths)).toBe(kRes.floor);
  });
});
