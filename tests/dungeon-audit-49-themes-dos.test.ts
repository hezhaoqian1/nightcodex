import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  createCourtyardHearths,
  createPatrolLanterns,
  createSteleBraziers,
  generateDungeonFloor,
  STELE_BRAZIER_ALERT_RADIUS,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type Room,
  type TileKind,
} from '../src/sim/dungeon/index';
import { createRngCursor, createRngState } from '../src/sim/rng';

function buildOpenGridFloor(options: {
  readonly width: number;
  readonly height: number;
  readonly floorIndex: 1 | 2 | 3;
  readonly rooms: readonly Room[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly isBossFloor?: boolean;
  readonly visionRadius?: number;
  readonly encounters?: readonly EncounterNode[];
  readonly walls?: readonly Point[];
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
  if (options.walls !== undefined) {
    for (const w of options.walls) {
      if (w.x >= 0 && w.x < width && w.y >= 0 && w.y < height) {
        tiles[w.y * width + w.x] = 'wall';
      }
    }
  }
  tiles[options.stairsPos.y * width + options.stairsPos.x] = 'stairs_down';

  return {
    floorIndex: options.floorIndex,
    width,
    height,
    tiles,
    rooms: options.rooms,
    playerPos: options.playerPos,
    stairsPos: options.stairsPos,
    encounters: options.encounters ?? [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
    visionRadius: options.visionRadius ?? (options.floorIndex === 2 ? 5 : 7),
    isBossFloor: options.isBossFloor ?? false,
    stairsUnlocked: true,
  };
}

function makeIdleEncounter(
  id: string,
  pos: Point,
  overrides: Partial<EncounterNode> = {},
): EncounterNode {
  return {
    id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
  };
}

function buildOverlapping90x90Rooms(count: number): readonly Room[] {
  const rooms: Room[] = [];
  for (let i = 0; i < count; i++) {
    const rx = 2 + (i % 6);
    const ry = 2 + (Math.floor(i / 6) % 6);
    rooms.push({
      id: i + 1,
      x: rx,
      y: ry,
      width: 90,
      height: 90,
      center: { x: rx + 45, y: ry + 45 },
      kind: 'normal',
    });
  }
  return rooms;
}

function measureWarmMinMs<T>(
  fn: () => T,
  runs = 3,
): { readonly result: T; readonly bestMs: number } {
  // Warm up JIT / inline caches before timing so cold-start compilation jitter
  // under parallel Vitest workers never flakes timing budgets.
  const result = fn();
  let bestMs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    const elapsed = performance.now() - t0;
    if (elapsed < bestMs) {
      bestMs = elapsed;
    }
  }
  return { result, bestMs };
}

function buildSpreadEncounters(count: number): readonly EncounterNode[] {
  const encounters: EncounterNode[] = [];
  for (let i = 0; i < count; i++) {
    const ex = 10 + (i % 80);
    const ey = 10 + Math.floor(i / 80) * 6;
    encounters.push(makeIdleEncounter(`enc_${i}`, { x: ex, y: ey }));
  }
  return encounters;
}

describe('[WORLD-AUD-49.3][P1] Themes generator O(R*W*H*E) & O(R*W^2*H^2) DoS hardening', () => {
  it('1. createSteleBraziers bounds 100x100 with 50 overlapping 90x90 rooms and 1,000 encounters to < 100ms (warm min-of-3)', () => {
    const rooms = buildOverlapping90x90Rooms(50);
    const encounters = buildSpreadEncounters(1_000);
    const floor = buildOpenGridFloor({
      width: 100,
      height: 100,
      floorIndex: 2,
      rooms,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 98, y: 98 },
      encounters,
    });

    const { result: braziers, bestMs: elapsedMs } = measureWarmMinMs(() =>
      createSteleBraziers(floor),
    );

    expect(
      elapsedMs,
      `createSteleBraziers(100x100, 50x 90x90 overlapping rooms, 1000 encounters) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);

    // Every emitted brazier must still obey strict floor/bounds/non-overlap invariants.
    for (const b of braziers) {
      expect(b.pos.x).toBeGreaterThanOrEqual(0);
      expect(b.pos.x).toBeLessThan(100);
      expect(b.pos.y).toBeGreaterThanOrEqual(0);
      expect(b.pos.y).toBeLessThan(100);
      expect(floor.tiles[b.pos.y * 100 + b.pos.x]).toBe('floor');
      expect(b.state).toBe('unlit');
      expect(b.alertRadius).toBe(STELE_BRAZIER_ALERT_RADIUS);
    }

    // Room-permutation invariance must remain exact even under overlapping hostile input.
    const reversedFloor: DungeonFloor = {
      ...floor,
      rooms: floor.rooms.slice().reverse(),
    };
    expect(createSteleBraziers(reversedFloor)).toEqual(braziers);
  });

  it('2. createSteleBraziers bounds 500x500 with 1 large room and 1 walled-off encounter to < 100ms without allocation storm', () => {
    const encPos: Point = { x: 250, y: 250 };
    const floor = buildOpenGridFloor({
      width: 500,
      height: 500,
      floorIndex: 2,
      rooms: [
        {
          id: 1,
          x: 2,
          y: 2,
          width: 494,
          height: 494,
          center: { x: 250, y: 250 },
          kind: 'normal',
        },
      ],
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 497, y: 497 },
      encounters: [makeIdleEncounter('walled_enc', encPos)],
      walls: [
        { x: encPos.x - 1, y: encPos.y },
        { x: encPos.x + 1, y: encPos.y },
        { x: encPos.x, y: encPos.y - 1 },
        { x: encPos.x, y: encPos.y + 1 },
      ],
    });

    const { result: braziers, bestMs: elapsedMs } = measureWarmMinMs(() =>
      createSteleBraziers(floor),
    );

    expect(
      elapsedMs,
      `createSteleBraziers(500x500, 1 room + 1 walled-off encounter) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(braziers.length).toBe(1);
    const placed = braziers[0];
    expect(placed).toBeDefined();
    if (placed !== undefined) {
      expect(floor.tiles[placed.pos.y * 500 + placed.pos.x]).toBe('floor');
      expect(
        Math.abs(placed.pos.x - encPos.x) + Math.abs(placed.pos.y - encPos.y),
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it('3. createCourtyardHearths bounds 100x100 with 50 overlapping 90x90 rooms and 1,000 encounters to < 100ms (warm min-of-3)', () => {
    const rooms = buildOverlapping90x90Rooms(50);
    const encounters = buildSpreadEncounters(1_000);
    const floor = buildOpenGridFloor({
      width: 100,
      height: 100,
      floorIndex: 1,
      rooms,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 98, y: 98 },
      encounters,
    });

    const { result: hearths, bestMs: elapsedMs } = measureWarmMinMs(() =>
      createCourtyardHearths(floor),
    );

    expect(
      elapsedMs,
      `createCourtyardHearths(100x100, 50x 90x90 overlapping rooms, 1000 encounters) took ${elapsedMs.toFixed(2)}ms`,
    ).toBeLessThan(100);

    for (const h of hearths) {
      expect(h.pos.x).toBeGreaterThanOrEqual(0);
      expect(h.pos.x).toBeLessThan(100);
      expect(h.pos.y).toBeGreaterThanOrEqual(0);
      expect(h.pos.y).toBeLessThan(100);
      expect(floor.tiles[h.pos.y * 100 + h.pos.x]).toBe('floor');
      expect(h.state).toBe('dim');
      for (const enc of encounters) {
        expect(
          Math.abs(h.pos.x - enc.pos.x) + Math.abs(h.pos.y - enc.pos.y),
        ).toBeGreaterThanOrEqual(2);
      }
    }

    const reversedFloor: DungeonFloor = {
      ...floor,
      rooms: floor.rooms.slice().reverse(),
    };
    expect(createCourtyardHearths(reversedFloor)).toEqual(hearths);
  });

  it('4. createPatrolLanterns bounds 300x300 with 100x100 spawn, 20x20 normal, 100x100 stairs to < 100ms (both 3-room and full-apron 4-room variants)', () => {
    const threeRoomFloor = buildOpenGridFloor({
      width: 300,
      height: 300,
      floorIndex: 3,
      isBossFloor: true,
      rooms: [
        {
          id: 0,
          x: 10,
          y: 10,
          width: 100,
          height: 100,
          center: { x: 60, y: 60 },
          kind: 'spawn',
        },
        {
          id: 1,
          x: 140,
          y: 140,
          width: 20,
          height: 20,
          center: { x: 150, y: 150 },
          kind: 'normal',
        },
        {
          id: 2,
          x: 180,
          y: 180,
          width: 100,
          height: 100,
          center: { x: 230, y: 230 },
          kind: 'stairs',
        },
      ],
      playerPos: { x: 60, y: 60 },
      stairsPos: { x: 230, y: 230 },
    });

    const { result: lanterns3, bestMs: ms3 } = measureWarmMinMs(() =>
      createPatrolLanterns(threeRoomFloor),
    );

    expect(
      ms3,
      `createPatrolLanterns(300x300, 3 rooms: 100x100 spawn + 20x20 normal + 100x100 stairs) took ${ms3.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(lanterns3.length).toBeGreaterThanOrEqual(1);

    // Also test with 2 non-spawn/non-boss rooms so getAvoidBossSpawnAndLightMask()
    // MUST evaluate the entire walkable apron around BOTH 100x100 boxes!
    const fourRoomFloor: DungeonFloor = {
      ...threeRoomFloor,
      rooms: [
        ...threeRoomFloor.rooms,
        {
          id: 3,
          x: 140,
          y: 20,
          width: 20,
          height: 20,
          center: { x: 150, y: 30 },
          kind: 'normal',
        },
      ],
    };

    const { result: lanterns4, bestMs: ms4 } = measureWarmMinMs(() =>
      createPatrolLanterns(fourRoomFloor),
    );

    expect(
      ms4,
      `createPatrolLanterns(300x300, 4 rooms exercising full dual-100x100 apron) took ${ms4.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(lanterns4.length).toBeGreaterThanOrEqual(1);
    for (const lantern of lanterns4) {
      expect(lantern.route.length).toBeGreaterThanOrEqual(2);
      const startPt = lantern.route[lantern.routeIndex];
      expect(startPt).toBeDefined();
      if (startPt !== undefined) {
        // Turn-0 lantern position must not illuminate either 100x100 spawn or boss box.
        const vis = computeVisible(
          300,
          300,
          fourRoomFloor.tiles,
          startPt,
          lantern.lightRadius,
        );
        for (const box of [
          { minX: 10, maxX: 109, minY: 10, maxY: 109 },
          { minX: 180, maxX: 279, minY: 180, maxY: 279 },
        ]) {
          for (let y = box.minY; y <= box.maxY; y++) {
            for (let x = box.minX; x <= box.maxX; x++) {
              expect(vis[y * 300 + x]).toBe(false);
            }
          }
        }
      }
    }

    // Also test 50 overlapping 80x80 spawn rooms on 100x100 to exercise the
    // O(R + W*H) 2D difference array + Chebyshev apron dilation fallback paths.
    const overlappingSpawnRooms: Room[] = [];
    for (let i = 0; i < 50; i++) {
      const rx = 2 + (i % 5);
      const ry = 2 + (Math.floor(i / 5) % 5);
      overlappingSpawnRooms.push({
        id: i,
        x: rx,
        y: ry,
        width: 80,
        height: 80,
        center: { x: rx + 40, y: ry + 40 },
        kind: 'spawn',
      });
    }
    overlappingSpawnRooms.push(
      {
        id: 100,
        x: 90,
        y: 10,
        width: 8,
        height: 8,
        center: { x: 94, y: 14 },
        kind: 'normal',
      },
      {
        id: 101,
        x: 90,
        y: 80,
        width: 8,
        height: 8,
        center: { x: 94, y: 84 },
        kind: 'normal',
      },
    );
    const overlappingSpawnFloor = buildOpenGridFloor({
      width: 100,
      height: 100,
      floorIndex: 3,
      isBossFloor: true,
      rooms: overlappingSpawnRooms,
      playerPos: { x: 42, y: 42 },
      stairsPos: { x: 98, y: 98 },
    });
    const { result: lanternsOverlap, bestMs: msOverlap } = measureWarmMinMs(
      () => createPatrolLanterns(overlappingSpawnFloor),
    );
    expect(
      msOverlap,
      `createPatrolLanterns(100x100, 50 overlapping 80x80 spawn rooms) took ${msOverlap.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(lanternsOverlap.length).toBeGreaterThanOrEqual(1);
  });

  it('5. createSteleBraziers & createCourtyardHearths handle high-count special POIs and > 4,096 alertable encounters in O(W*H + E + P)', () => {
    const width = 100;
    const height = 100;
    const rooms = buildOverlapping90x90Rooms(30);
    const manyEncounters: EncounterNode[] = [];
    for (let i = 0; i < 4_500; i++) {
      const ex = 2 + (i % 90);
      const ey = 2 + Math.floor(i / 90);
      manyEncounters.push(makeIdleEncounter(`dense_${i}`, { x: ex, y: ey }));
    }
    const manyVaults = Array.from({ length: 1_000 }, (_, i) => ({
      id: `v_${i}`,
      pos: { x: 2 + (i % 95), y: 95 },
      opened: false,
      alertRadius: 6,
    }));
    const floor2: DungeonFloor = {
      ...buildOpenGridFloor({
        width,
        height,
        floorIndex: 2,
        rooms,
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 98, y: 98 },
        encounters: manyEncounters,
      }),
      vaults: manyVaults,
    };

    const { result: braziers, bestMs: ms2 } = measureWarmMinMs(() =>
      createSteleBraziers(floor2),
    );
    expect(
      ms2,
      `createSteleBraziers(4500 alertable encounters + 1000 vaults) took ${ms2.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(Array.isArray(braziers)).toBe(true);

    const floor1: DungeonFloor = {
      ...floor2,
      floorIndex: 1,
      visionRadius: 7,
    };
    const { result: hearths, bestMs: ms1 } = measureWarmMinMs(() =>
      createCourtyardHearths(floor1),
    );
    expect(
      ms1,
      `createCourtyardHearths(4500 encounters + 1000 vaults) took ${ms1.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(Array.isArray(hearths)).toBe(true);
  });

  it('6. Exact bit-for-bit parity (90-floor SHA-256 lock), room-permutation invariance, obstacle-endpoint & maxAlertWalk boundary semantics, and zero RNG drift across 1F/2F/3F seeds', () => {
    // 6a. Multi-seed 1F/2F/3F generated floors: exact pre-optimization SHA-256 bit-parity,
    // determinism, permutation invariance, and zero RNG usage across 90 diverse floors.
    const digest = createHash('sha256');
    for (let seed = 1; seed <= 30; seed++) {
      for (const floorIndex of [1, 2, 3] as const) {
        const rng = createRngCursor(createRngState(49300 + seed * 97 + floorIndex));
        const floor = generateDungeonFloor(rng, {
          width: 44,
          height: 28,
          floorIndex,
          includeSecretRoom: true,
          includeVault: true,
        });
        const rngAfterGen = rng.getState();
        const reversed: DungeonFloor = {
          ...floor,
          rooms: floor.rooms.slice().reverse(),
        };

        if (floorIndex === 1) {
          const a = createCourtyardHearths(floor);
          const b = createCourtyardHearths(reversed);
          expect(a.length).toBeGreaterThanOrEqual(1);
          expect(a).toEqual(b);
          digest.update(JSON.stringify({ seed, fi: floorIndex, out: a }));
        } else if (floorIndex === 2) {
          const a = createSteleBraziers(floor);
          const b = createSteleBraziers(reversed);
          expect(a.length).toBeGreaterThanOrEqual(1);
          expect(a).toEqual(b);
          digest.update(JSON.stringify({ seed, fi: floorIndex, out: a }));
        } else {
          const a = createPatrolLanterns(floor);
          const b = createPatrolLanterns(reversed);
          expect(a.length).toBeGreaterThanOrEqual(1);
          expect(a).toEqual(b);
          digest.update(JSON.stringify({ seed, fi: floorIndex, out: a }));
        }
        expect(rng.getState()).toEqual(rngAfterGen);
      }
    }
    // Updated under [R64-64.1] (after [WORLD-AUD-61.3]): 1F (createCourtyardHearths) and
    // 3F (createPatrolLanterns) remain 100% bit-identical; 2F stele braziers now require
    // genuine walkable non-secret tile vision gain (eliminating all 16 wall-only r=6/r=7 gaps).
    expect(digest.digest('hex')).toBe(
      'ceef04a0ae6cef7f71806ec13df085a3e05a40f42f83038af7b745dac206a2dc',
    );

    // 6b. Exact obstacle-endpoint and duplicate-encounter semantics in createSteleBraziers:
    // Room center (17, 5) is at md=9 from alertable encounter (8, 5) sitting on an active
    // trap (blocked endpoint). Local 23x23 BFS + reverse reachability mask must still detect
    // the blocked endpoint and pull the brazier left to (15, 5) (md=7, walkDist=7).
    const trapEncPos: Point = { x: 8, y: 5 };
    const floorWithTrapEnc: DungeonFloor = {
      ...buildOpenGridFloor({
        width: 30,
        height: 12,
        floorIndex: 2,
        rooms: [
          {
            id: 0,
            x: 1,
            y: 1,
            width: 4,
            height: 9,
            center: { x: 2, y: 5 },
            kind: 'spawn',
          },
          {
            id: 1,
            x: 7,
            y: 2,
            width: 14,
            height: 7,
            center: { x: 17, y: 5 },
            kind: 'normal',
          },
        ],
        playerPos: { x: 2, y: 5 },
        stairsPos: { x: 28, y: 5 },
        encounters: [
          makeIdleEncounter('on_trap_1', trapEncPos),
          makeIdleEncounter('on_trap_2', trapEncPos),
        ],
      }),
      traps: [
        {
          id: 'trap_1',
          kind: 'spike_plate',
          pos: trapEncPos,
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    };

    const trapBraziers = createSteleBraziers(floorWithTrapEnc);
    expect(trapBraziers.length).toBe(1);
    const chosen = trapBraziers[0];
    expect(chosen).toBeDefined();
    if (chosen !== undefined) {
      expect(chosen.pos).toEqual({ x: 15, y: 5 });
    }

    // 6c. Exact maxAlertWalk = 11 detour boundary: encounter at (11, 5) separated from
    // room center (15, 5) by a vertical wall at x=13, y=2..8, with a gap at y=9 ->
    // path (15,5)->(15,9)->(11,9)->(11,5) has walkDist = 4+4+4 = 12 (> 11, unreachable!),
    // while tile (15, 6) has walkDist = 3+4+4 = 11 (<= 11, reachable! md = 5 <= 7).
    const detourWalls: Point[] = [];
    for (let y = 1; y <= 8; y++) {
      detourWalls.push({ x: 13, y });
    }
    const detourFloor = buildOpenGridFloor({
      width: 24,
      height: 12,
      floorIndex: 2,
      rooms: [
        {
          id: 0,
          x: 1,
          y: 1,
          width: 4,
          height: 9,
          center: { x: 2, y: 5 },
          kind: 'spawn',
        },
        {
          id: 1,
          x: 14,
          y: 2,
          width: 7,
          height: 7,
          center: { x: 15, y: 5 },
          kind: 'normal',
        },
      ],
      playerPos: { x: 2, y: 5 },
      stairsPos: { x: 22, y: 10 },
      encounters: [makeIdleEncounter('detour_enc', { x: 11, y: 5 })],
      walls: detourWalls,
    });
    const detourBraziers = createSteleBraziers(detourFloor);
    expect(detourBraziers.length).toBe(1);
    const detourChosen = detourBraziers[0];
    expect(detourChosen).toBeDefined();
    if (detourChosen !== undefined) {
      // Center (15,5) has walkDist=12 > 11 (freebie!), so risk fallback moves 1 tile south
      // to (15,6) where walkDist=11 <= 11 and md=5 <= 7!
      expect(detourChosen.pos).toEqual({ x: 15, y: 6 });
    }
  });

  it('7a. [R1-P1-1] createPatrolLanterns bounds 100x100 with 501 disjoint 1x1 rooms to < 100ms', () => {
    const rooms501: Room[] = [
      {
        id: 0,
        x: 2,
        y: 2,
        width: 1,
        height: 1,
        center: { x: 2, y: 2 },
        kind: 'spawn',
      },
    ];
    for (let i = 0; i < 500; i++) {
      const rx = 4 + (i % 46) * 2;
      const ry = 4 + Math.floor(i / 46) * 2;
      rooms501.push({
        id: i + 1,
        x: rx,
        y: ry,
        width: 1,
        height: 1,
        center: { x: rx, y: ry },
        kind: 'normal',
      });
    }
    const floor501 = buildOpenGridFloor({
      width: 100,
      height: 100,
      floorIndex: 3,
      isBossFloor: true,
      rooms: rooms501,
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 98, y: 98 },
    });
    const { result: lanterns501, bestMs: ms501 } = measureWarmMinMs(() =>
      createPatrolLanterns(floor501),
    );
    expect(
      ms501,
      `createPatrolLanterns(100x100, 501 disjoint 1x1 rooms) took ${ms501.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(lanterns501.length).toBeGreaterThanOrEqual(1);
    expect(
      createPatrolLanterns({
        ...floor501,
        rooms: floor501.rooms.slice().reverse(),
      }),
    ).toEqual(lanterns501);
  });

  it('7b. [R1-P1-1] createPatrolLanterns bounds 300x300 with 50 overlapping 90x90 rooms to < 100ms', () => {
    const rooms300Overlap: Room[] = [];
    for (let i = 0; i < 50; i++) {
      const rx = 20 + (i % 10) * 3;
      const ry = 20 + Math.floor(i / 10) * 3;
      rooms300Overlap.push({
        id: i + 1,
        x: rx,
        y: ry,
        width: 90,
        height: 90,
        center: { x: rx + 45, y: ry + 45 },
        kind: 'normal',
      });
    }
    const floor300Overlap = buildOpenGridFloor({
      width: 300,
      height: 300,
      floorIndex: 3,
      isBossFloor: true,
      rooms: rooms300Overlap,
      playerPos: { x: 10, y: 10 },
      stairsPos: { x: 295, y: 295 },
    });
    const { result: lanterns300, bestMs: ms300 } = measureWarmMinMs(() =>
      createPatrolLanterns(floor300Overlap),
    );
    expect(
      ms300,
      `createPatrolLanterns(300x300, 50 overlapping 90x90 rooms) took ${ms300.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(lanterns300.length).toBeGreaterThanOrEqual(1);
    expect(
      createPatrolLanterns({
        ...floor300Overlap,
        rooms: floor300Overlap.rooms.slice().reverse(),
      }),
    ).toEqual(lanterns300);
  });

  it('7c. [R1-P1-1] createPatrolLanterns bounds 500x500 with 50 overlapping 90x90 normal + 100x100 spawn/boss to < 100ms', () => {
    const rooms500: Room[] = [
      {
        id: 0,
        x: 10,
        y: 10,
        width: 100,
        height: 100,
        center: { x: 60, y: 60 },
        kind: 'spawn',
      },
      {
        id: 1,
        x: 380,
        y: 380,
        width: 100,
        height: 100,
        center: { x: 430, y: 430 },
        kind: 'stairs',
      },
    ];
    for (let i = 0; i < 50; i++) {
      const rx = 140 + (i % 10) * 5;
      const ry = 140 + Math.floor(i / 10) * 5;
      rooms500.push({
        id: i + 2,
        x: rx,
        y: ry,
        width: 90,
        height: 90,
        center: { x: rx + 45, y: ry + 45 },
        kind: 'normal',
      });
    }
    const floor500 = buildOpenGridFloor({
      width: 500,
      height: 500,
      floorIndex: 3,
      isBossFloor: true,
      rooms: rooms500,
      playerPos: { x: 60, y: 60 },
      stairsPos: { x: 430, y: 430 },
    });
    const { result: lanterns500, bestMs: ms500 } = measureWarmMinMs(() =>
      createPatrolLanterns(floor500),
    );
    expect(
      ms500,
      `createPatrolLanterns(500x500, 50 overlapping 90x90 normal + 100x100 spawn/boss) took ${ms500.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(lanterns500.length).toBeGreaterThanOrEqual(1);
    expect(
      createPatrolLanterns({
        ...floor500,
        rooms: floor500.rooms.slice().reverse(),
      }),
    ).toEqual(lanterns500);
  });

  it('8. [R1-P1-1] createPatrolLanterns selectSecondaryLanternRoute bounds 200x200 with 23 rooms (20 unused starts along L1 corridor feeding open hall) to < 100ms with exact O(1) uniqueCount parity', () => {
    const width = 200;
    const height = 200;
    const total = width * height;
    const tiles = new Array<TileKind>(total).fill('wall');
    // Spawn pocket at (2..6, 2..6), linked into corridor at y=10
    for (let y = 2; y <= 10; y++) {
      for (let x = 2; x <= 6; x++) {
        tiles[y * width + x] = y <= 6 ? 'floor' : 'corridor';
      }
    }
    // Long straight corridor along y=10 from x=6..194; L1 spans (12,10) <-> (192,10)
    for (let x = 6; x <= 194; x++) {
      tiles[10 * width + x] = 'corridor';
    }
    // Single choke at (192, 11) feeding a massive open corridor hall (x=10..195, y=12..195)
    tiles[11 * width + 192] = 'corridor';
    for (let y = 12; y <= 195; y++) {
      for (let x = 10; x <= 195; x++) {
        tiles[y * width + x] = 'corridor';
      }
    }
    tiles[195 * width + 195] = 'stairs_down';

    const rooms: Room[] = [
      {
        id: 0,
        x: 2,
        y: 2,
        width: 5,
        height: 5,
        center: { x: 4, y: 4 },
        kind: 'spawn',
      },
      {
        id: 1,
        x: 12,
        y: 10,
        width: 1,
        height: 1,
        center: { x: 12, y: 10 },
        kind: 'normal',
      },
      {
        id: 2,
        x: 192,
        y: 10,
        width: 1,
        height: 1,
        center: { x: 192, y: 10 },
        kind: 'normal',
      },
    ];
    // 20 unused 1x1 rooms right along Lantern 1's occupied y=10 corridor
    for (let i = 0; i < 20; i++) {
      const rx = 20 + i * 8;
      rooms.push({
        id: 3 + i,
        x: rx,
        y: 10,
        width: 1,
        height: 1,
        center: { x: rx, y: 10 },
        kind: 'normal',
      });
    }

    const floor: DungeonFloor = {
      floorIndex: 3,
      width,
      height,
      tiles,
      rooms,
      playerPos: { x: 4, y: 4 },
      stairsPos: { x: 195, y: 195 },
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      traps: [],
      secretRooms: [],
      visible: new Array<boolean>(total).fill(false),
      explored: new Array<boolean>(total).fill(false),
      visionRadius: 7,
      isBossFloor: false,
      stairsUnlocked: true,
    };

    const { result: lanterns, bestMs } = measureWarmMinMs(() =>
      createPatrolLanterns(floor),
    );
    expect(
      bestMs,
      `createPatrolLanterns(200x200, 23 rooms selectSecondaryLanternRoute) took ${bestMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
    // Must spawn BOTH Lantern 1 (along y=10) and Lantern 2 (via selectSecondaryLanternRoute into hall)
    expect(lanterns.length).toBe(2);
    const l1 = lanterns[0];
    const l2 = lanterns[1];
    expect(l1).toBeDefined();
    expect(l2).toBeDefined();
    if (l1 !== undefined && l2 !== undefined) {
      const l1Set = new Set(l1.route.map((p) => p.y * width + p.x));
      let uniqueInL2 = 0;
      const seenL2 = new Set<number>();
      for (const pt of l2.route) {
        const idx = pt.y * width + pt.x;
        if (!seenL2.has(idx)) {
          seenL2.add(idx);
          if (!l1Set.has(idx)) {
            uniqueInL2 += 1;
          }
        }
      }
      expect(uniqueInL2).toBeGreaterThanOrEqual(4);
      expect(uniqueInL2 * 20).toBeGreaterThanOrEqual(seenL2.size * 7);
    }

    // Compact differential parity fixture exercising exact uniqueCount + spawn-penalized
    // maskHits/playerHits on a small 30x16 floor (zero caps triggered).
    const smallW = 30;
    const smallH = 16;
    const smallTotal = smallW * smallH;
    const smallTiles = new Array<TileKind>(smallTotal).fill('wall');
    for (let y = 1; y <= 4; y++) {
      for (let x = 1; x <= 4; x++) {
        smallTiles[y * smallW + x] = 'floor';
      }
    }
    smallTiles[5 * smallW + 2] = 'corridor';
    for (let x = 2; x <= 27; x++) {
      smallTiles[6 * smallW + x] = 'corridor';
    }
    smallTiles[7 * smallW + 26] = 'corridor';
    for (let y = 8; y <= 14; y++) {
      for (let x = 10; x <= 27; x++) {
        smallTiles[y * smallW + x] = 'corridor';
      }
    }
    smallTiles[14 * smallW + 27] = 'stairs_down';
    const smallRooms: Room[] = [
      {
        id: 0,
        x: 1,
        y: 1,
        width: 4,
        height: 4,
        center: { x: 2, y: 2 },
        kind: 'spawn',
      },
      {
        id: 1,
        x: 8,
        y: 6,
        width: 1,
        height: 1,
        center: { x: 8, y: 6 },
        kind: 'normal',
      },
      {
        id: 2,
        x: 26,
        y: 6,
        width: 1,
        height: 1,
        center: { x: 26, y: 6 },
        kind: 'normal',
      },
      {
        id: 3,
        x: 14,
        y: 6,
        width: 1,
        height: 1,
        center: { x: 14, y: 6 },
        kind: 'normal',
      },
      {
        id: 4,
        x: 18,
        y: 6,
        width: 1,
        height: 1,
        center: { x: 18, y: 6 },
        kind: 'normal',
      },
      {
        id: 5,
        x: 22,
        y: 6,
        width: 1,
        height: 1,
        center: { x: 22, y: 6 },
        kind: 'normal',
      },
    ];
    const smallFloor: DungeonFloor = {
      floorIndex: 3,
      width: smallW,
      height: smallH,
      tiles: smallTiles,
      rooms: smallRooms,
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 27, y: 14 },
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      traps: [],
      secretRooms: [],
      visible: new Array<boolean>(smallTotal).fill(false),
      explored: new Array<boolean>(smallTotal).fill(false),
      visionRadius: 7,
      isBossFloor: false,
      stairsUnlocked: true,
    };
    const smallLanterns = createPatrolLanterns(smallFloor);
    expect(smallLanterns.length).toBe(2);
    const smallL2 = smallLanterns[1];
    expect(smallL2).toBeDefined();
    if (smallL2 !== undefined) {
      // Exact greedy-best secondary route: start (22,6) -> (26,6) -> (26,7) -> (10,14)
      // (max uniqueTiles=25, min steps among ties)
      expect(smallL2.route[0]).toEqual({ x: 22, y: 6 });
      const midPt = smallL2.route[Math.floor(smallL2.route.length / 2)];
      expect(midPt).toEqual({ x: 10, y: 14 });
    }

    // Also verify exact O(1) spawnHits & playerHits parity in selectSpawnPenalizedAnchorPair
    // (both avoiding playerPos when a spawn skirt exists and falling back through playerPos
    // when spawn is a 1-tile bridge and wings are < 4 steps so single-component returns null).
    for (const playerBlocksBridge of [false, true]) {
      const bw = 25;
      const bh = 9;
      const bTotal = bw * bh;
      const bTiles = new Array<TileKind>(bTotal).fill('wall');
      for (let y = 2; y <= 6; y++) {
        for (let x = 9; x <= 15; x++) bTiles[y * bw + x] = 'floor';
      }
      bTiles[4 * bw + 7] = 'floor';
      bTiles[4 * bw + 8] = 'corridor';
      bTiles[4 * bw + 16] = 'corridor';
      bTiles[4 * bw + 17] = 'floor';
      if (playerBlocksBridge) {
        for (let y = 2; y <= 6; y++) {
          if (y === 4) continue;
          for (let x = 9; x <= 15; x++) bTiles[y * bw + x] = 'wall';
        }
      }
      const bridgeFloor: DungeonFloor = {
        floorIndex: 3,
        width: bw,
        height: bh,
        tiles: bTiles,
        rooms: [
          {
            id: 0,
            x: 9,
            y: 2,
            width: 7,
            height: 5,
            center: { x: 12, y: 4 },
            kind: 'spawn',
          },
          {
            id: 1,
            x: 7,
            y: 4,
            width: 1,
            height: 1,
            center: { x: 7, y: 4 },
            kind: 'normal',
          },
          {
            id: 2,
            x: 17,
            y: 4,
            width: 1,
            height: 1,
            center: { x: 17, y: 4 },
            kind: 'normal',
          },
        ],
        playerPos: { x: 12, y: 4 },
        stairsPos: { x: 17, y: 4 },
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        altars: [],
        eliteTrials: [],
        traps: [],
        secretRooms: [],
        visible: new Array<boolean>(bTotal).fill(false),
        explored: new Array<boolean>(bTotal).fill(false),
        visionRadius: 7,
        isBossFloor: false,
        stairsUnlocked: true,
      };
      const bridgeLanterns = createPatrolLanterns(bridgeFloor);
      expect(bridgeLanterns.length).toBe(1);
      const bL1 = bridgeLanterns[0];
      expect(bL1).toBeDefined();
      if (bL1 !== undefined) {
        const hitsPlayer = bL1.route.some((p) => p.x === 12 && p.y === 4);
        expect(hitsPlayer).toBe(playerBlocksBridge);
        expect(bL1.route[0]).toEqual({ x: 7, y: 4 });
        expect(bL1.route[Math.floor(bL1.route.length / 2)]).toEqual({
          x: 17,
          y: 4,
        });
      }
    }
  });

  const buildSteleAmplificationFloor = (openPocketE1: boolean): DungeonFloor => {
    const width = 500;
    const height = 500;
    const rooms: Room[] = [];
    const encounters: EncounterNode[] = [];
    const walls: Point[] = [];
    let encId = 0;

    // 22 disjoint horizontal rooms (360x6 each) stacked vertically at stride 21
    for (let r = 0; r < 22; r++) {
      const ry = 14 + r * 21;
      const rx = 70;
      const rw = 360;
      const rh = 6;
      rooms.push({
        id: r + 1,
        x: rx,
        y: ry,
        width: rw,
        height: rh,
        center: { x: rx + Math.floor(rw / 2), y: ry + Math.floor(rh / 2) },
        kind: 'normal',
      });

      // E1 row at y = ry - 2: md <= 7 covers the entire room.
      // In walled-off mode, all 4 cardinal neighbors of E1 are walls (0 walkable neighbors).
      // In openPocketE1 mode, E1 sits in a 2x1 sealed pocket (1 walkable neighbor, yet unreachable!).
      for (let ex = rx; ex < rx + rw; ex += 6) {
        const ey = ry - 2;
        encounters.push(makeIdleEncounter(`e1_${encId++}`, { x: ex, y: ey }));
        if (!openPocketE1) {
          walls.push(
            { x: ex - 1, y: ey },
            { x: ex + 1, y: ey },
            { x: ex, y: ey - 1 },
            { x: ex, y: ey + 1 },
          );
        } else {
          walls.push(
            { x: ex - 1, y: ey },
            { x: ex + 2, y: ey },
            { x: ex, y: ey - 1 },
            { x: ex + 1, y: ey - 1 },
            { x: ex, y: ey + 1 },
            { x: ex + 1, y: ey + 1 },
          );
        }
      }

      // Open E2 rows at y = ry - 8 (north) and y = ry + 13 (south):
      // md >= 8 (NEVER alertable from room!) yet walkDist = 8..11 (reachable within maxAlertWalk=11!).
      for (let ex = rx; ex < rx + rw; ex += 4) {
        encounters.push(
          makeIdleEncounter(`e2n_${encId++}`, { x: ex, y: ry - 8 }),
        );
        encounters.push(
          makeIdleEncounter(`e2s_${encId++}`, { x: ex, y: ry + 13 }),
        );
      }
    }

    return buildOpenGridFloor({
      width,
      height,
      floorIndex: 2,
      rooms,
      playerPos: { x: 2, y: 2 },
      stairsPos: { x: 497, y: 497 },
      encounters,
      walls,
    });
  };

  it('9a. [R1-P1-2] createSteleBraziers bounds 500x500 false-positive Pass-2 local-BFS amplification (walled-off E1 + open E2) to < 100ms', () => {
    const walledFloor = buildSteleAmplificationFloor(false);
    expect(walledFloor.encounters.length).toBeGreaterThan(5_000);
    const { result: walledBraziers, bestMs: walledMs } = measureWarmMinMs(() =>
      createSteleBraziers(walledFloor),
    );
    expect(
      walledMs,
      `createSteleBraziers(500x500, 22 rooms, walled-off E1 + open E2) took ${walledMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(walledBraziers.length).toBeGreaterThanOrEqual(1);
    expect(
      createSteleBraziers({
        ...walledFloor,
        rooms: walledFloor.rooms.slice().reverse(),
      }),
    ).toEqual(walledBraziers);
  });

  it('9b. [R1-P1-2] createSteleBraziers bounds 500x500 false-positive Pass-2 local-BFS amplification (detour/pocket open E1 + open E2) via deterministic Pass-2 BFS cap to < 100ms', () => {
    const openPocketFloor = buildSteleAmplificationFloor(true);
    const { result: openPocketBraziers, bestMs: openPocketMs } =
      measureWarmMinMs(() => createSteleBraziers(openPocketFloor));
    expect(
      openPocketMs,
      `createSteleBraziers(500x500, 22 rooms, open-pocket E1 + open E2) took ${openPocketMs.toFixed(2)}ms`,
    ).toBeLessThan(100);
    expect(openPocketBraziers.length).toBeGreaterThanOrEqual(1);
    expect(
      createSteleBraziers({
        ...openPocketFloor,
        rooms: openPocketFloor.rooms.slice().reverse(),
      }),
    ).toEqual(openPocketBraziers);
  });
});
