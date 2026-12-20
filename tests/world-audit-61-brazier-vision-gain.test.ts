import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  advanceSteleBraziers,
  applySteleBrazierVisibility,
  computeVisible,
  createCourtyardHearths,
  createPatrolLanterns,
  createSteleBraziers,
  generateDungeonFloor,
  igniteSteleBrazier,
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_DURATION_TURNS,
  STELE_BRAZIER_LIGHT_RADIUS,
  updateFloorVisibility,
  type Direction,
  type DungeonConfig,
  type DungeonFloor,
  type Point,
  type Room,
  type SecretRoomNode,
  type SteleBrazierNode,
  type TileKind,
} from '../src/sim/dungeon/index';
import {
  createRun,
  stateHash,
  step,
  type RunState,
} from '../src/sim/index';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

const CARDINAL_STEPS: readonly {
  readonly dir: Direction;
  readonly dx: number;
  readonly dy: number;
}[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
        deepFreeze(child);
      }
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function makeOneShotTilesProxy(
  tiles: readonly TileKind[],
  label: string,
): {
  readonly proxy: readonly TileKind[];
  readonly readCounts: Int32Array;
} {
  const readCounts = new Int32Array(tiles.length);
  const proxy = new Proxy(tiles, {
    get(target, prop, receiver) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && idx < target.length) {
          const nextCount = (readCounts[idx] ?? 0) + 1;
          readCounts[idx] = nextCount;
          if (nextCount > 1) {
            throw new Error(`${label}: floor.tiles[${idx}] read ${nextCount}x (> 1x)`);
          }
          return target[idx];
        }
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, readCounts };
}

function expectEveryTileReadAtMostOnce(readCounts: Int32Array, label: string): void {
  let maxReads = 0;
  for (let i = 0; i < readCounts.length; i++) {
    const c = readCounts[i] ?? 0;
    if (c > maxReads) {
      maxReads = c;
    }
  }
  expect(maxReads, `${label}: max reads per floor.tiles[i]`).toBeLessThanOrEqual(1);
}

function buildCustom2FFloor(options: {
  readonly width: number;
  readonly height: number;
  readonly visionRadius?: number;
  readonly rooms: readonly Room[];
  readonly carve?: (setTile: (x: number, y: number, kind: TileKind) => void) => void;
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly secretRooms?: readonly SecretRoomNode[];
}): DungeonFloor {
  const { width, height } = options;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const setTile = (x: number, y: number, kind: TileKind): void => {
    if (x >= 0 && x < width && y >= 0 && y < height) {
      tiles[y * width + x] = kind;
    }
  };
  for (const room of options.rooms) {
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        setTile(x, y, 'floor');
      }
    }
  }
  if (options.carve !== undefined) {
    options.carve(setTile);
  }
  setTile(options.stairsPos.x, options.stairsPos.y, 'stairs_down');

  const base: DungeonFloor = {
    width,
    height,
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: options.rooms,
    playerPos: options.playerPos,
    stairsPos: options.stairsPos,
    encounters: [],
    shrines: [],
    ...(options.secretRooms !== undefined ? { secretRooms: options.secretRooms } : {}),
    visionRadius: options.visionRadius ?? 5,
    visible: new Array<boolean>(width * height).fill(false),
    explored: new Array<boolean>(width * height).fill(false),
  };
  return updateFloorVisibility(base);
}

function countExtraVisibleTilesBeyondPlayer(
  floor: DungeonFloor,
  visibleMask: readonly boolean[],
): number {
  const playerOnly = computeVisible(
    floor.width,
    floor.height,
    floor.tiles,
    floor.playerPos,
    floor.visionRadius,
  );
  const unrevealedSecret = new Set<number>();
  for (const sr of floor.secretRooms ?? []) {
    if (!sr.revealed) {
      unrevealedSecret.add(sr.pos.y * floor.width + sr.pos.x);
      for (const ct of sr.chamberTiles) {
        unrevealedSecret.add(ct.y * floor.width + ct.x);
      }
    }
  }
  let extra = 0;
  for (let i = 0; i < visibleMask.length; i++) {
    if (visibleMask[i] === true && playerOnly[i] !== true && !unrevealedSecret.has(i)) {
      extra += 1;
    }
  }
  return extra;
}

function isDoorwayTileInRoom(
  floor: DungeonFloor,
  room: Room,
  x: number,
  y: number,
): boolean {
  const minX = room.x;
  const maxX = room.x + room.width - 1;
  const minY = room.y;
  const maxY = room.y + room.height - 1;
  for (const stepDir of CARDINAL_STEPS) {
    const nx = x + stepDir.dx;
    const ny = y + stepDir.dy;
    if (nx < 0 || nx >= floor.width || ny < 0 || ny >= floor.height) {
      continue;
    }
    const tile = floor.tiles[ny * floor.width + nx];
    if (tile === 'corridor') {
      return true;
    }
    const outsideRoom = nx < minX || nx > maxX || ny < minY || ny > maxY;
    if (outsideRoom && tile !== undefined && tile !== 'wall') {
      return true;
    }
  }
  return false;
}

function descendToFloor2(seed: number): RunState {
  const run = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    trapMode: true,
  });
  const onUnlockedStairs: RunState = deepFreeze({
    ...run,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...run.dungeon,
      playerPos: { ...run.dungeon.stairsPos },
      stairsUnlocked: true,
      encounters: run.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
    },
  });
  return step(onUnlockedStairs, { type: 'descend' }, CONTENT_PACK);
}

function findAdjacentWalkableStep(
  floor: DungeonFloor,
  target: Point,
): { readonly from: Point; readonly dir: Direction } | null {
  for (const s of CARDINAL_STEPS) {
    const fx = target.x - s.dx;
    const fy = target.y - s.dy;
    if (fx < 0 || fy < 0 || fx >= floor.width || fy >= floor.height) {
      continue;
    }
    if (floor.tiles[fy * floor.width + fx] === 'wall') {
      continue;
    }
    return { from: { x: fx, y: fy }, dir: s.dir };
  }
  return null;
}

describe('[WORLD-AUD-61.3][P1] 2F Stele Brazier sight_pact +0 & Pure-Trap Placement Closure', () => {
  it('1. sight_pact (visionRadius=7) and sight-relic (visionRadius=6..9) ignition + subsequent lit turns reveal strictly > 0 extra tiles while keeping stored lightRadius === 6 and masking unrevealed secret chambers', () => {
    // Long open cloister hall (x=2..26 at y=5) with a sealed secret chamber at x=19..20 (behind cracked wall at x=18)
    // so player at (8,5) with visionRadius in 5..9 always has open sightline beyond visionRadius + 1.
    const secretRoom: SecretRoomNode = {
      id: 'secret_61_3',
      crackedWallPos: { x: 18, y: 5 },
      pos: { x: 20, y: 5 },
      chamberTiles: [
        { x: 19, y: 5 },
        { x: 20, y: 5 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    for (const visionRadius of [5, 6, 7, 8, 9] as const) {
      const floor = deepFreeze(
        buildCustom2FFloor({
          width: 28,
          height: 11,
          visionRadius,
          rooms: [
            { id: 0, x: 1, y: 3, width: 3, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
            { id: 1, x: 5, y: 3, width: 13, height: 5, center: { x: 8, y: 5 }, kind: 'normal' },
            { id: 2, x: 22, y: 3, width: 5, height: 5, center: { x: 24, y: 5 }, kind: 'stairs' },
          ],
          carve: (setTile) => {
            setTile(4, 5, 'corridor');
            // Long north gallery corridor visible straight East from (8, 4) up to x=25
            for (let x = 18; x <= 25; x++) {
              setTile(x, 4, 'corridor');
            }
            // Sealed secret chamber behind cracked wall at (18, 5)
            setTile(19, 5, 'floor');
            setTile(20, 5, 'floor');
          },
          playerPos: { x: 8, y: 4 },
          stairsPos: { x: 24, y: 5 },
          secretRooms: [secretRoom],
        }),
      );

      const brazier: SteleBrazierNode = deepFreeze({
        id: 'stele_brazier_f2_0',
        pos: { x: 8, y: 4 },
        roomId: 1,
        state: 'unlit',
        turnsRemaining: 0,
        lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
        alertRadius: STELE_BRAZIER_ALERT_RADIUS,
      });

      const expectedEffRadius = Math.max(STELE_BRAZIER_LIGHT_RADIUS, visionRadius + 1);
      const ignited = igniteSteleBrazier(floor, [brazier], brazier.pos);
      expect(ignited.ignitedId).toBe(brazier.id);
      expect(ignited.braziers[0]?.state).toBe('lit');
      expect(ignited.braziers[0]?.turnsRemaining).toBe(STELE_BRAZIER_DURATION_TURNS);
      // Save-schema compatibility: stored lightRadius MUST stay 6!
      expect(ignited.braziers[0]?.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);

      // Strictly > 0 extra tiles revealed on ignition turn (specifically at distance = visionRadius + 1 East)
      const extraOnIgnite = countExtraVisibleTilesBeyondPlayer(ignited.floor, ignited.floor.visible);
      expect(
        extraOnIgnite,
        `visionRadius=${visionRadius} (eff=${expectedEffRadius}) must reveal > 0 extra tiles on ignition`,
      ).toBeGreaterThan(0);

      // Exact tile at (8 + expectedEffRadius, 4) is newly revealed!
      const farGalleryIdx = 4 * floor.width + (8 + expectedEffRadius);
      expect(floor.visible[farGalleryIdx], `pre-ignite r=${visionRadius} hides +1 tile`).toBe(false);
      expect(ignited.floor.visible[farGalleryIdx], `ignited r=${visionRadius} reveals +1 tile`).toBe(true);

      // Unrevealed secret chamber stays strictly dark even under boosted effRadius = 8..10
      expect(ignited.floor.visible[5 * floor.width + 19]).toBe(false);
      expect(ignited.floor.visible[5 * floor.width + 20]).toBe(false);
      expect(ignited.floor.explored[5 * floor.width + 19]).toBe(false);
      expect(ignited.floor.explored[5 * floor.width + 20]).toBe(false);

      // Subsequent lit turns (applySteleBrazierVisibility) MUST NOT shrink back to radius 6!
      let curBraziers = ignited.braziers;
      for (let t = 1; t < STELE_BRAZIER_DURATION_TURNS; t++) {
        curBraziers = advanceSteleBraziers(curBraziers);
        expect(curBraziers[0]?.state).toBe('lit');
        expect(curBraziers[0]?.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
        const turnFloor = applySteleBrazierVisibility(floor, curBraziers);
        expect(
          countExtraVisibleTilesBeyondPlayer(turnFloor, turnFloor.visible),
          `visionRadius=${visionRadius} turn T+${t} must preserve > 0 extra visible tiles`,
        ).toBe(extraOnIgnite);
        expect(turnFloor.visible[farGalleryIdx]).toBe(true);
      }

      // Final tick -> spent: visibility cleanly returns to player-only FOV while explored persists
      const spentBraziers = advanceSteleBraziers(curBraziers);
      expect(spentBraziers[0]?.state).toBe('spent');
      const decayedFloor = applySteleBrazierVisibility(ignited.floor, spentBraziers);
      expect(decayedFloor.visible[farGalleryIdx]).toBe(false);
      expect(decayedFloor.explored[farGalleryIdx]).toBe(true);
    }
  });

  it('2. Live 2F run under sight_pact (visionRadius=7) reveals extra tiles on ignition + subsequent turn AND round-trips cleanly through saveRunState/loadRunSave with lightRadius === 6', () => {
    let f2WithSightAltar: RunState | null = null;
    let sightAltarId: string | null = null;

    for (let seed = 1301; seed <= 1340 && f2WithSightAltar === null; seed++) {
      const f2 = descendToFloor2(seed);
      const altar = (f2.dungeon.altars ?? []).find(
        (a) => !a.used && a.kind === 'sight_pact',
      );
      if (altar !== undefined && (f2.floorTheme?.steleBraziers?.length ?? 0) >= 1) {
        f2WithSightAltar = f2;
        sightAltarId = altar.id;
      }
    }

    expect(f2WithSightAltar).not.toBeNull();
    expect(sightAltarId).not.toBeNull();
    if (f2WithSightAltar === null || sightAltarId === null) {
      return;
    }

    const altarNode = (f2WithSightAltar.dungeon.altars ?? []).find(
      (a) => a.id === sightAltarId,
    );
    expect(altarNode).toBeDefined();
    if (altarNode === undefined) {
      return;
    }

    // Clear encounters so exploration steps are deterministic, then offer the sight_pact altar
    const atAltar: RunState = deepFreeze({
      ...f2WithSightAltar,
      pendingAltarId: altarNode.id,
      dungeon: {
        ...f2WithSightAltar.dungeon,
        playerPos: { ...altarNode.pos },
        encounters: f2WithSightAltar.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    const afterSightPact = step(
      atAltar,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    expect(afterSightPact.dungeon.visionRadius).toBe(7);

    const targetBrazier = afterSightPact.floorTheme?.steleBraziers?.[0];
    expect(targetBrazier).toBeDefined();
    if (targetBrazier === undefined) {
      return;
    }
    const approach = findAdjacentWalkableStep(afterSightPact.dungeon, targetBrazier.pos);
    expect(approach).not.toBeNull();
    if (approach === null) {
      return;
    }

    const beforeIgnite: RunState = deepFreeze({
      ...afterSightPact,
      dungeon: {
        ...afterSightPact.dungeon,
        playerPos: approach.from,
      },
    });

    // Ignite brazier under sight_pact (visionRadius = 7)
    const afterIgnite = step(
      beforeIgnite,
      { type: 'move', dir: approach.dir },
      CONTENT_PACK,
    );
    expect(afterIgnite.dungeon.visionRadius).toBe(7);
    const litNode = afterIgnite.floorTheme?.steleBraziers?.find(
      (b) => b.id === targetBrazier.id,
    );
    expect(litNode?.state).toBe('lit');
    expect(litNode?.turnsRemaining).toBe(STELE_BRAZIER_DURATION_TURNS);
    expect(litNode?.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);

    const igniteEv = afterIgnite.lastEvents.find(
      (ev) => ev.type === 'stele_brazier_ignited',
    );
    expect(igniteEv).toBeDefined();
    if (igniteEv?.type === 'stele_brazier_ignited') {
      expect(igniteEv.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
    }

    const extraIgnite = countExtraVisibleTilesBeyondPlayer(
      afterIgnite.dungeon,
      afterIgnite.dungeon.visible,
    );
    expect(extraIgnite).toBeGreaterThan(0);

    // Save/load round-trip MUST succeed cleanly with lightRadius === 6 preserved
    const storage = createMemoryStorage();
    expect(saveRunState(afterIgnite, storage)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') {
      return;
    }
    expect(stateHash(loaded.data.state)).toBe(stateHash(afterIgnite));

    // Next turn after reload (`wait`): brazier ticks 6 -> 5 and STILL reveals > 0 extra tiles!
    const afterWait = step(deepFreeze(loaded.data.state), { type: 'wait' }, CONTENT_PACK);
    const litAfterWait = afterWait.floorTheme?.steleBraziers?.find(
      (b) => b.id === targetBrazier.id,
    );
    expect(litAfterWait?.state).toBe('lit');
    expect(litAfterWait?.turnsRemaining).toBe(STELE_BRAZIER_DURATION_TURNS - 1);
    expect(litAfterWait?.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
    expect(
      countExtraVisibleTilesBeyondPlayer(afterWait.dungeon, afterWait.dungeon.visible),
    ).toBeGreaterThan(0);
  });

  it('3. 300-seed sweep (seeds 1301..1600, 44x28, 2F) yields 0 pure-trap braziers at visionRadius=5, visionRadius=6 (+1 relic), AND sight_pact (visionRadius=7), while preserving 1F & 3F audit-49 SHA-256 parity', () => {
    let totalBraziers = 0;
    let pureTrapBase5 = 0;
    let pureTrapRelic6 = 0;
    let pureTrapSightPact7 = 0;

    for (let seed = 1301; seed <= 1600; seed++) {
      const floor = deepFreeze(
        generateDungeonFloor(createRngCursor(createRngState(seed)), {
          width: 44,
          height: 28,
          floorIndex: 2,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        }),
      );
      const braziers = createSteleBraziers(floor);
      expect(braziers.length, `seed=${seed} brazier count`).toBeGreaterThanOrEqual(1);
      expect(braziers.length, `seed=${seed} brazier count`).toBeLessThanOrEqual(3);

      // Room-order permutation invariance
      const reversedBraziers = createSteleBraziers(
        deepFreeze({ ...floor, rooms: floor.rooms.slice().reverse() }),
      );
      expect(reversedBraziers, `seed=${seed} room-order permutation invariance`).toEqual(braziers);

      for (const b of braziers) {
        totalBraziers += 1;
        expect(b.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);

        const room = floor.rooms.find((r) => r.id === b.roomId);
        expect(room).toBeDefined();
        if (room !== undefined) {
          expect(
            isDoorwayTileInRoom(floor, room, b.pos.x, b.pos.y),
            `seed=${seed} ${b.id} must not be on a doorway`,
          ).toBe(false);
        }

        // Base 2F visionRadius = 5 ignition
        const baseAtBrazier: DungeonFloor = updateFloorVisibility({
          ...floor,
          playerPos: b.pos,
          visionRadius: 5,
        });
        const ignitedBase = igniteSteleBrazier(baseAtBrazier, braziers, b.pos);
        expect(ignitedBase.ignitedId).toBe(b.id);
        const extraBase = countExtraVisibleTilesBeyondPlayer(
          ignitedBase.floor,
          ignitedBase.floor.visible,
        );
        if (extraBase === 0) {
          pureTrapBase5 += 1;
        }

        // +1 vision relic (e.g. relic_night_lantern) visionRadius = 6 ignition
        const relicAtBrazier: DungeonFloor = updateFloorVisibility({
          ...floor,
          playerPos: b.pos,
          visionRadius: 6,
        });
        const ignitedRelic = igniteSteleBrazier(relicAtBrazier, braziers, b.pos);
        expect(ignitedRelic.ignitedId).toBe(b.id);
        const extraRelic = countExtraVisibleTilesBeyondPlayer(
          ignitedRelic.floor,
          ignitedRelic.floor.visible,
        );
        if (extraRelic === 0) {
          pureTrapRelic6 += 1;
        }

        // sight_pact visionRadius = 7 ignition
        const sightAtBrazier: DungeonFloor = updateFloorVisibility({
          ...floor,
          playerPos: b.pos,
          visionRadius: 7,
        });
        const ignitedSight = igniteSteleBrazier(sightAtBrazier, braziers, b.pos);
        expect(ignitedSight.ignitedId).toBe(b.id);
        const extraSight = countExtraVisibleTilesBeyondPlayer(
          ignitedSight.floor,
          ignitedSight.floor.visible,
        );
        if (extraSight === 0) {
          pureTrapSightPact7 += 1;
        }
      }
    }

    expect(totalBraziers).toBeGreaterThanOrEqual(850);
    expect(pureTrapBase5, '0 pure-trap braziers at base visionRadius=5 across 300 seeds').toBe(0);
    expect(
      pureTrapRelic6,
      '0 pure-trap braziers at +1 vision relic visionRadius=6 across 300 seeds',
    ).toBe(0);
    expect(
      pureTrapSightPact7,
      '0 pure-trap braziers under sight_pact visionRadius=7 across 300 seeds',
    ).toBe(0);

    // Verify 1F (createCourtyardHearths) & 3F (createPatrolLanterns) audit-49 30-seed digests remain 100% unchanged!
    const h1 = createHash('sha256');
    const h3 = createHash('sha256');
    for (let seed = 1; seed <= 30; seed++) {
      for (const fi of [1, 3] as const) {
        const rng = createRngCursor(createRngState(49300 + seed * 97 + fi));
        const f = generateDungeonFloor(rng, {
          width: 44,
          height: 28,
          floorIndex: fi,
          includeSecretRoom: true,
          includeVault: true,
        });
        if (fi === 1) {
          h1.update(JSON.stringify({ seed, fi, out: createCourtyardHearths(f) }));
        } else {
          h3.update(JSON.stringify({ seed, fi, out: createPatrolLanterns(f) }));
        }
      }
    }
    expect(h1.digest('hex')).toBe(
      'd7fc3f6b49f72a4073f7c5400d6b8f0d0d640f7f1c5df86cc895b57d5fb78769',
    );
    expect(h3.digest('hex')).toBe(
      'ec616ccad81c1d2e6c9c2598d61a6320739d19286c4bd12441745cdf64e32b1b',
    );
  });

  it('4. Synthetic lightRadius < 6 (2 and 4) stays strictly unboosted (audit-47/r155 lock), and adversarial visionRadius stays safely capped', () => {
    // Wide open floor: player at (2, 5) with visionRadius=7; distant lit brazier at (20, 5)
    const floor = deepFreeze(
      buildCustom2FFloor({
        width: 30,
        height: 11,
        visionRadius: 7,
        rooms: [
          { id: 0, x: 1, y: 1, width: 28, height: 9, center: { x: 15, y: 5 }, kind: 'normal' },
        ],
        playerPos: { x: 2, y: 5 },
        stairsPos: { x: 28, y: 5 },
      }),
    );

    for (const syntheticRadius of [2, 4] as const) {
      const litBrazier: SteleBrazierNode = deepFreeze({
        id: `synthetic_r${syntheticRadius}`,
        pos: { x: 20, y: 5 },
        roomId: 0,
        state: 'lit',
        turnsRemaining: 5,
        lightRadius: syntheticRadius,
        alertRadius: 6,
      });

      const actual = applySteleBrazierVisibility(floor, [litBrazier]);
      const expectedPlayer = computeVisible(
        floor.width,
        floor.height,
        floor.tiles,
        floor.playerPos,
        floor.visionRadius,
      );
      const expectedBrazier = computeVisible(
        floor.width,
        floor.height,
        floor.tiles,
        litBrazier.pos,
        syntheticRadius,
      );

      for (let i = 0; i < actual.visible.length; i++) {
        expect(
          actual.visible[i],
          `lightRadius=${syntheticRadius} tile ${i} must remain strictly unboosted`,
        ).toBe(expectedPlayer[i] === true || expectedBrazier[i] === true);
      }
      // Explicitly verify tile at distance syntheticRadius + 1 East of brazier is NOT lit!
      expect(actual.visible[5 * floor.width + (20 + syntheticRadius + 1)]).toBe(false);
    }

    // Adversarial non-finite / negative / oversized visionRadius values never throw and respect cap
    const canonicalLit: SteleBrazierNode = deepFreeze({
      id: 'b_canonical',
      pos: { x: 20, y: 5 },
      roomId: 0,
      state: 'lit',
      turnsRemaining: 4,
      lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
      alertRadius: STELE_BRAZIER_ALERT_RADIUS,
    });
    for (const badVision of [Number.NaN, Number.POSITIVE_INFINITY, -5, 500]) {
      const weirdFloor: DungeonFloor = { ...floor, visionRadius: badVision };
      const res = applySteleBrazierVisibility(weirdFloor, [canonicalLit]);
      expect(res.visible[5 * floor.width + 20]).toBe(true);
      expect(res.visible[5 * floor.width + 26]).toBe(true);
    }
  });

  it('5. Enforces <= 1x floor.tiles read contract on fallback placement + boosted visibility AND retains brazier in tiny synthetic room with 0 vision-gain tiles', () => {
    // 5a. Boxed center room (pillars around center (10,5)) where center has 0 visionGain,
    // forcing the lazy vision-gain fallback scan while reading every floor.tiles[i] <= 1x!
    const pillarRoomFloor = buildCustom2FFloor({
      width: 26,
      height: 11,
      visionRadius: 5,
      rooms: [
        { id: 0, x: 1, y: 3, width: 3, height: 5, center: { x: 2, y: 5 }, kind: 'spawn' },
        { id: 1, x: 7, y: 3, width: 7, height: 5, center: { x: 10, y: 5 }, kind: 'normal' },
        { id: 2, x: 22, y: 3, width: 3, height: 5, center: { x: 23, y: 5 }, kind: 'stairs' },
      ],
      carve: (setTile) => {
        for (let x = 4; x <= 6; x++) setTile(x, 5, 'corridor');
        for (let x = 14; x <= 21; x++) setTile(x, 5, 'corridor');
        // Pillars immediately West (9,5) and East (11,5) of center (10,5) box center into <= r3 sightline
        // (0 vision gain at both 5->6 and 7->8), while (10,4) or (12,5) sees straight down the long East corridor!
        setTile(9, 5, 'wall');
        setTile(11, 5, 'wall');
        setTile(9, 4, 'wall');
        setTile(9, 6, 'wall');
        setTile(11, 6, 'wall');
      },
      playerPos: { x: 2, y: 5 },
      stairsPos: { x: 23, y: 5 },
    });

    const oneShotCreate = makeOneShotTilesProxy(pillarRoomFloor.tiles, 'createSteleBraziers-fallback');
    const created = createSteleBraziers({ ...pillarRoomFloor, tiles: oneShotCreate.proxy });
    expectEveryTileReadAtMostOnce(oneShotCreate.readCounts, 'createSteleBraziers-fallback');
    expect(created).toHaveLength(1);
    const placed = created[0];
    expect(placed).toBeDefined();
    if (placed !== undefined) {
      // Must NOT remain on a 0-gain pure trap!
      const atPlaced = updateFloorVisibility({ ...pillarRoomFloor, playerPos: placed.pos, visionRadius: 5 });
      const ign5 = igniteSteleBrazier(atPlaced, created, placed.pos);
      expect(countExtraVisibleTilesBeyondPlayer(ign5.floor, ign5.floor.visible)).toBeGreaterThan(0);

      // Boosted igniteSteleBrazier & applySteleBrazierVisibility at visionRadius=7 also read floor.tiles <= 1x!
      const atPlaced7 = updateFloorVisibility({ ...pillarRoomFloor, playerPos: placed.pos, visionRadius: 7 });
      const oneShotIgnite = makeOneShotTilesProxy(atPlaced7.tiles, 'igniteSteleBrazier-r7');
      const ign7 = igniteSteleBrazier({ ...atPlaced7, tiles: oneShotIgnite.proxy }, created, placed.pos);
      expectEveryTileReadAtMostOnce(oneShotIgnite.readCounts, 'igniteSteleBrazier-r7');
      expect(ign7.ignitedId).toBe(placed.id);
      expect(countExtraVisibleTilesBeyondPlayer(ign7.floor, ign7.floor.visible)).toBeGreaterThan(0);

      const oneShotApply = makeOneShotTilesProxy(atPlaced7.tiles, 'applySteleBrazierVisibility-r7');
      const applied7 = applySteleBrazierVisibility(
        { ...atPlaced7, tiles: oneShotApply.proxy },
        ign7.braziers,
      );
      expectEveryTileReadAtMostOnce(oneShotApply.readCounts, 'applySteleBrazierVisibility-r7');
      expect(applied7.visible).toEqual(ign7.floor.visible);
    }

    // 5b. Tiny synthetic room where EVERY tile has 0 visionGain (small 3x3 pocket connected by a 1-tile dogleg)
    // -> MUST retain fallback candidate and NEVER drop the brazier!
    const tinyPocketFloor = deepFreeze(
      buildCustom2FFloor({
        width: 11,
        height: 9,
        visionRadius: 5,
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 5, width: 3, height: 3, center: { x: 6, y: 6 }, kind: 'normal' },
          { id: 2, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
        carve: (setTile) => {
          setTile(4, 2, 'corridor');
          setTile(5, 2, 'corridor');
          setTile(6, 2, 'corridor');
          // Bent 1-tile dogleg into Room 1 so max sightline from any Room 1 tile is <= 4
          setTile(5, 3, 'corridor');
          setTile(5, 4, 'corridor');
        },
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 8, y: 2 },
      }),
    );

    const tinyBraziers = createSteleBraziers(tinyPocketFloor);
    expect(tinyBraziers).toHaveLength(1);
    expect(tinyBraziers[0]?.roomId).toBe(1);
    expect(tinyBraziers[0]?.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
  });
});
