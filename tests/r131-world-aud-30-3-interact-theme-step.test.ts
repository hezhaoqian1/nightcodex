import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type RunState,
  type SecretRoomNode,
  type TileKind,
} from '../src/sim/index';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
    }
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function assertSaveRoundTrip(state: RunState, label: string): void {
  const storage = createMemoryStorage();
  const writeRes = saveRunState(state, storage, () => 1_798_100_000_000);
  expect(writeRes, `${label}: saveRunState`).toEqual({ ok: true });
  const loadRes = loadRunSave(storage);
  expect(loadRes.status, `${label}: loadRunSave`).toBe('ok');
  if (loadRes.status === 'ok') {
    expect(stateHash(loadRes.data.state), `${label}: stateHash round-trip`).toBe(stateHash(state));
  }
}

function descendToFloor(
  initial: RunState,
  targetFloor: number,
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    });
    state = step(ready, { type: 'descend' }, content);
  }
  return state;
}

function makeFloorRun(
  seed: number,
  targetFloor: number,
  shrineChoiceMode: boolean,
): RunState {
  const f1 = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    shrineChoiceMode,
    secretRoomMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
  });
  return descendToFloor(f1, targetFloor, CONTENT_PACK);
}

function findAdjacentWalkableNeighbor(
  dungeon: DungeonFloor,
  target: Point,
  exclude?: readonly Point[],
): { readonly pos: Point; readonly dirToTarget: Direction } {
  const excludeSet = new Set((exclude ?? []).map((p) => `${String(p.x)},${String(p.y)}`));
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= dungeon.width || py >= dungeon.height) continue;
    const tile = dungeon.tiles[py * dungeon.width + px];
    if (tile === 'wall' || tile === 'stairs_down') continue;
    if (excludeSet.has(`${String(px)},${String(py)}`)) continue;
    return { pos: { x: px, y: py }, dirToTarget: d.dir };
  }
  throw new Error(`No walkable neighbor around (${String(target.x)},${String(target.y)})`);
}

function findSecondAdjacentWalkable(
  dungeon: DungeonFloor,
  target: Point,
  exclude: readonly Point[],
): Point {
  return findAdjacentWalkableNeighbor(dungeon, target, exclude).pos;
}

function pacifyEncountersForSave(dungeon: DungeonFloor): DungeonFloor['encounters'] {
  return dungeon.encounters.map((e) =>
    e.tier === 'boss' ? { ...e, aiState: 'idle' as const } : { ...e, resolved: true },
  );
}

function revealSecretRoomForStanding(dungeon: DungeonFloor, sr: SecretRoomNode): DungeonFloor {
  const tiles: TileKind[] = [...dungeon.tiles];
  tiles[sr.crackedWallPos.y * dungeon.width + sr.crackedWallPos.x] = 'floor';
  const secretRooms = (dungeon.secretRooms ?? []).map((room) =>
    room.id === sr.id ? { ...room, revealed: true, claimed: false } : room,
  );
  return updateFloorVisibility({
    ...dungeon,
    tiles,
    secretRooms,
    playerPos: { ...sr.pos },
    encounters: pacifyEncountersForSave(dungeon),
  });
}

function igniteFirstBrazierOnFloor2(f2: RunState): RunState {
  const brazier = f2.floorTheme?.steleBraziers?.[0];
  expect(brazier).toBeDefined();
  const onBrazier: RunState = deepFreeze({
    ...f2,
    dungeon: updateFloorVisibility({
      ...f2.dungeon,
      playerPos: { ...brazier!.pos },
      encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
    }),
  });
  const ignited = step(onBrazier, { type: 'interact' }, CONTENT_PACK);
  expect(ignited.floorTheme?.ruleId).toBe('stele_mist');
  expect(ignited.floorTheme?.steleBraziers?.[0]?.state).toBe('lit');
  expect(ignited.floorTheme?.steleBraziers?.[0]?.turnsRemaining).toBe(6);
  expect(ignited.floorTheme?.turn).toBe(1);
  expect(ignited.stats.stepsTaken).toBe(1);
  return ignited;
}

function buildFlooded4FState(
  base4F: RunState,
  mode: 'shrine' | 'secret',
  shrineChoiceMode: boolean,
): RunState {
  const width = 9;
  const height = 7;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (let y = 1; y <= 5; y += 1) {
    for (let x = 1; x <= 7; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const targetPos: Point = { x: 4, y: 3 };
  tiles[1 * width + 7] = 'stairs_down';

  const baseFloor: DungeonFloor = {
    width,
    height,
    floorIndex: 4,
    tiles,
    rooms: [{ id: 0, x: 1, y: 1, width: 7, height: 5, center: { x: 4, y: 3 }, kind: 'spawn' }],
    explored: new Array<boolean>(total).fill(true),
    visible: new Array<boolean>(total).fill(true),
    stairsPos: { x: 7, y: 1 },
    stairsUnlocked: true,
    isBossFloor: false,
    playerPos: targetPos,
    visionRadius: 6,
    encounters: [],
    shrines:
      mode === 'shrine'
        ? [{ id: 'shrine_f4_flood', pos: targetPos, claimed: false }]
        : [],
    secretRooms:
      mode === 'secret'
        ? [
            {
              id: 'secret_f4_flood',
              kind: 'relic_cache',
              pos: targetPos,
              crackedWallPos: { x: 3, y: 3 },
              chamberTiles: [targetPos],
              revealed: true,
              claimed: false,
            },
          ]
        : [],
  };

  const floodedMask = new Array<boolean>(total).fill(false);
  floodedMask[targetPos.y * width + targetPos.x] = true;

  return deepFreeze({
    ...base4F,
    shrineChoiceMode,
    secretRoomMode: true,
    floorThemeMode: true,
    stats: { ...base4F.stats, stepsTaken: 2 },
    dungeon: updateFloorVisibility(baseFloor),
    floorTheme: {
      ruleId: 'corrode_tide',
      turn: 2,
      corrodeTide: {
        turn: 2,
        period: 4,
        phase: 'warning',
        floodedMask,
      },
    },
    lastEvents: [],
  });
}

describe('[WORLD-AUD-30.3][P2] interact on unclaimed shrine & claimable secret room advances floorTheme + stepsTaken', () => {
  it('keeps simApi public exports strictly [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  describe('2F stele_mist: ignited brazier turnsRemaining decrements & expires without free extra light turn', () => {
    it('advances 2F brazier turnsRemaining, floorTheme.turn, and stepsTaken on post-ambush interact over unclaimedShrineHere (shrineChoiceMode: true)', () => {
      const f2 = makeFloorRun(131201, 2, true);
      const ignited = igniteFirstBrazierOnFloor2(f2);
      const shrine = ignited.dungeon.shrines.find((s) => !s.claimed);
      expect(shrine).toBeDefined();

      // Reproduce exact audit path: step onto unclaimed shrine with adjacent chaser -> ambush -> exit battle -> interact in place
      const approach = findAdjacentWalkableNeighbor(ignited.dungeon, shrine!.pos);
      const chaserPos = findSecondAdjacentWalkable(ignited.dungeon, shrine!.pos, [approach.pos]);
      const chaser: EncounterNode = {
        id: 'enc_r131_2f_chaser',
        speciesId: 'echo_eave',
        pos: chaserPos,
        tier: 'common',
        aiState: 'chasing',
        aggroRadius: 6,
        resolved: false,
      };
      const preAmbush: RunState = deepFreeze({
        ...ignited,
        dungeon: updateFloorVisibility({
          ...ignited.dungeon,
          playerPos: approach.pos,
          encounters: [
            chaser,
            ...ignited.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          ],
        }),
      });
      const ambushed = step(preAmbush, { type: 'move', dir: approach.dirToTarget }, CONTENT_PACK);
      expect(ambushed.phase).toBe('battle');
      expect(ambushed.dungeon.playerPos).toEqual(shrine!.pos);
      expect(ambushed.dungeon.shrines.find((s) => s.id === shrine!.id)?.claimed).toBe(false);
      expect(ambushed.floorTheme?.turn).toBe(2);
      expect(ambushed.floorTheme?.steleBraziers?.[0]?.turnsRemaining).toBe(5);
      expect(ambushed.stats.stepsTaken).toBe(2);

      // Post-battle explore state still standing on the unclaimed shrine
      const postBattleExplore: RunState = deepFreeze({
        ...ambushed,
        phase: 'explore',
        battle: null,
        dungeon: {
          ...ambushed.dungeon,
          encounters: ambushed.dungeon.encounters.map((e) =>
            e.id === chaser.id ? { ...e, resolved: true } : e,
          ),
        },
        lastEvents: [],
      });

      const afterInteract = step(postBattleExplore, { type: 'interact' }, CONTENT_PACK);
      const afterInteractReplay = step(postBattleExplore, { type: 'interact' }, CONTENT_PACK);

      expect(afterInteract.phase).toBe('explore');
      expect(afterInteract.pendingShrineOffer?.shrineId).toBe(shrine!.id);
      expect(afterInteract.pendingShrineOffer?.relicIds).toHaveLength(3);
      expect(afterInteract.dungeon.shrines.find((s) => s.id === shrine!.id)?.claimed).toBe(true);
      expect(afterInteract.floorTheme?.turn).toBe(3);
      expect(afterInteract.floorTheme?.steleBraziers?.[0]?.state).toBe('lit');
      expect(afterInteract.floorTheme?.steleBraziers?.[0]?.turnsRemaining).toBe(4);
      expect(afterInteract.stats.stepsTaken).toBe(3);
      expect(stateHash(afterInteractReplay)).toBe(stateHash(afterInteract));
      assertSaveRoundTrip(afterInteract, '2F stele_mist interact shrine (shrineChoiceMode: true)');

      // Picking from pendingShrineOffer afterward MUST NOT double-advance floorTheme or stepsTaken
      const afterChoice = step(deepFreeze(afterInteract), { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
      expect('pendingShrineOffer' in afterChoice).toBe(false);
      expect(afterChoice.floorTheme?.turn).toBe(3);
      expect(afterChoice.floorTheme?.steleBraziers?.[0]?.turnsRemaining).toBe(4);
      expect(afterChoice.stats.stepsTaken).toBe(3);
      assertSaveRoundTrip(afterChoice, '2F stele_mist choose_reward after shrine interact');
    });

    it('advances 2F brazier turnsRemaining, floorTheme.turn, and stepsTaken on interact over unclaimedShrineHere (shrineChoiceMode: false)', () => {
      const f2 = makeFloorRun(131202, 2, false);
      const ignited = igniteFirstBrazierOnFloor2(f2);
      const shrine = ignited.dungeon.shrines.find((s) => !s.claimed)!;

      const staged: RunState = deepFreeze({
        ...ignited,
        dungeon: updateFloorVisibility({
          ...ignited.dungeon,
          playerPos: { ...shrine.pos },
        }),
      });

      const afterInteract = step(staged, { type: 'interact' }, CONTENT_PACK);
      const afterInteractReplay = step(staged, { type: 'interact' }, CONTENT_PACK);

      expect(afterInteract.phase).toBe('explore');
      expect('pendingShrineOffer' in afterInteract).toBe(false);
      expect(afterInteract.dungeon.shrines.find((s) => s.id === shrine.id)?.claimed).toBe(true);
      expect(afterInteract.relics.length).toBe(1);
      expect(afterInteract.floorTheme?.turn).toBe(2);
      expect(afterInteract.floorTheme?.steleBraziers?.[0]?.turnsRemaining).toBe(5);
      expect(afterInteract.stats.stepsTaken).toBe(2);
      expect(stateHash(afterInteractReplay)).toBe(stateHash(afterInteract));
      assertSaveRoundTrip(afterInteract, '2F stele_mist interact shrine (shrineChoiceMode: false)');
    });

    it('advances & expires 2F brazier turnsRemaining (1 -> spent), floorTheme.turn, and stepsTaken on interact over claimableSecretHere', () => {
      const f2 = makeFloorRun(131203, 2, true);
      let ignited = igniteFirstBrazierOnFloor2(f2);
      // Advance 5 waits so lit brazier has turnsRemaining === 1 (next turn MUST extinguish it to spent)
      for (let i = 0; i < 5; i += 1) {
        ignited = step(deepFreeze(ignited), { type: 'wait' }, CONTENT_PACK);
      }
      expect(ignited.floorTheme?.turn).toBe(6);
      expect(ignited.stats.stepsTaken).toBe(6);
      expect(ignited.floorTheme?.steleBraziers?.[0]?.state).toBe('lit');
      expect(ignited.floorTheme?.steleBraziers?.[0]?.turnsRemaining).toBe(1);

      const sr = ignited.dungeon.secretRooms?.[0];
      expect(sr).toBeDefined();
      const staged: RunState = deepFreeze({
        ...ignited,
        dungeon: revealSecretRoomForStanding(ignited.dungeon, sr!),
      });

      const afterInteract = step(staged, { type: 'interact' }, CONTENT_PACK);
      const afterInteractReplay = step(staged, { type: 'interact' }, CONTENT_PACK);

      expect(afterInteract.dungeon.secretRooms?.[0]?.claimed).toBe(true);
      expect(afterInteract.lastEvents.some((e) => e.type === 'secret_room_claimed')).toBe(true);
      expect(afterInteract.floorTheme?.turn).toBe(7);
      expect(afterInteract.stats.stepsTaken).toBe(7);
      expect(afterInteract.floorTheme?.steleBraziers?.[0]?.state).toBe('spent');
      expect(afterInteract.floorTheme?.steleBraziers?.[0]?.turnsRemaining).toBe(0);
      expect(stateHash(afterInteractReplay)).toBe(stateHash(afterInteract));
      assertSaveRoundTrip(afterInteract, '2F stele_mist interact claimableSecretHere expiry');
    });
  });

  describe('3F patrol_lantern: routeIndex, pos, floorTheme.turn, and stepsTaken advance', () => {
    it.each([true, false])(
      'advances 3F patrol_lantern routeIndex & stepsTaken on interact over unclaimedShrineHere (shrineChoiceMode: %s)',
      (shrineChoiceMode) => {
        const f3 = makeFloorRun(131301, 3, shrineChoiceMode);
        expect(f3.floorTheme?.ruleId).toBe('patrol_lantern');
        const lanternsBefore = f3.floorTheme?.patrolLanterns ?? [];
        expect(lanternsBefore.length).toBeGreaterThan(0);

        const shrine = f3.dungeon.shrines.find((s) => !s.claimed)!;
        const staged: RunState = deepFreeze({
          ...f3,
          dungeon: updateFloorVisibility({
            ...f3.dungeon,
            playerPos: { ...shrine.pos },
            encounters: pacifyEncountersForSave(f3.dungeon),
          }),
        });

        const afterInteract = step(staged, { type: 'interact' }, CONTENT_PACK);
        const afterInteractReplay = step(staged, { type: 'interact' }, CONTENT_PACK);

        expect(afterInteract.dungeon.shrines.find((s) => s.id === shrine.id)?.claimed).toBe(true);
        expect(afterInteract.floorTheme?.turn).toBe(f3.floorTheme!.turn + 1);
        expect(afterInteract.stats.stepsTaken).toBe(f3.stats.stepsTaken + 1);

        const lanternsAfter = afterInteract.floorTheme?.patrolLanterns ?? [];
        expect(lanternsAfter).toHaveLength(lanternsBefore.length);
        for (let i = 0; i < lanternsBefore.length; i += 1) {
          const prev = lanternsBefore[i]!;
          const next = lanternsAfter[i]!;
          const expectedIdx = (prev.routeIndex + 1) % prev.route.length;
          expect(next.routeIndex).toBe(expectedIdx);
          const lanternPos = next.route[expectedIdx]!;
          expect(
            afterInteract.dungeon.visible[lanternPos.y * afterInteract.dungeon.width + lanternPos.x],
          ).toBe(true);
        }

        expect(stateHash(afterInteractReplay)).toBe(stateHash(afterInteract));
        assertSaveRoundTrip(
          afterInteract,
          `3F patrol_lantern interact shrine (shrineChoiceMode: ${String(shrineChoiceMode)})`,
        );
      },
    );

    it('advances 3F patrol_lantern routeIndex, pos, floorTheme.turn, and stepsTaken on interact over claimableSecretHere', () => {
      const f3 = makeFloorRun(131302, 3, true);
      expect(f3.floorTheme?.ruleId).toBe('patrol_lantern');
      const lanternsBefore = f3.floorTheme?.patrolLanterns ?? [];
      expect(lanternsBefore.length).toBeGreaterThan(0);
      const sr = f3.dungeon.secretRooms?.[0];
      expect(sr).toBeDefined();

      const staged: RunState = deepFreeze({
        ...f3,
        dungeon: revealSecretRoomForStanding(f3.dungeon, sr!),
      });

      const afterInteract = step(staged, { type: 'interact' }, CONTENT_PACK);
      const afterInteractReplay = step(staged, { type: 'interact' }, CONTENT_PACK);

      expect(afterInteract.dungeon.secretRooms?.[0]?.claimed).toBe(true);
      expect(afterInteract.lastEvents.some((e) => e.type === 'secret_room_claimed')).toBe(true);
      expect(afterInteract.floorTheme?.turn).toBe(f3.floorTheme!.turn + 1);
      expect(afterInteract.stats.stepsTaken).toBe(f3.stats.stepsTaken + 1);

      const lanternsAfter = afterInteract.floorTheme?.patrolLanterns ?? [];
      for (let i = 0; i < lanternsBefore.length; i += 1) {
        const prev = lanternsBefore[i]!;
        const next = lanternsAfter[i]!;
        const expectedIdx = (prev.routeIndex + 1) % prev.route.length;
        expect(next.routeIndex).toBe(expectedIdx);
        const lanternPos = next.route[expectedIdx]!;
        expect(
          afterInteract.dungeon.visible[lanternPos.y * afterInteract.dungeon.width + lanternPos.x],
        ).toBe(true);
      }

      expect(stateHash(afterInteractReplay)).toBe(stateHash(afterInteract));
      assertSaveRoundTrip(afterInteract, '3F patrol_lantern interact claimableSecretHere');
    });
  });

  describe('4F corrode_tide: turn, phase transition, surge handling, and stepsTaken advance', () => {
    it.each([true, false])(
      'advances 4F corrode_tide turn (warning -> surge) & stepsTaken on interact over unclaimedShrineHere (shrineChoiceMode: %s)',
      (shrineChoiceMode) => {
        const f4 = makeFloorRun(131401, 4, shrineChoiceMode);
        expect(f4.floorTheme?.ruleId).toBe('corrode_tide');
        const shrine = f4.dungeon.shrines.find((s) => !s.claimed)!;

        const staged: RunState = deepFreeze({
          ...f4,
          stats: { ...f4.stats, stepsTaken: 2 },
          dungeon: updateFloorVisibility({
            ...f4.dungeon,
            playerPos: { ...shrine.pos },
            encounters: f4.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          }),
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 2,
            corrodeTide: {
              ...f4.floorTheme!.corrodeTide!,
              turn: 2,
              phase: 'warning',
            },
          },
        });

        const afterInteract = step(staged, { type: 'interact' }, CONTENT_PACK);
        const afterInteractReplay = step(staged, { type: 'interact' }, CONTENT_PACK);

        expect(afterInteract.dungeon.shrines.find((s) => s.id === shrine.id)?.claimed).toBe(true);
        expect(afterInteract.floorTheme?.turn).toBe(3);
        expect(afterInteract.floorTheme?.corrodeTide?.turn).toBe(3);
        expect(afterInteract.floorTheme?.corrodeTide?.phase).toBe('surge');
        expect(afterInteract.stats.stepsTaken).toBe(3);
        expect(stateHash(afterInteractReplay)).toBe(stateHash(afterInteract));
        assertSaveRoundTrip(
          afterInteract,
          `4F corrode_tide interact shrine (shrineChoiceMode: ${String(shrineChoiceMode)})`,
        );
      },
    );

    it('advances 4F corrode_tide turn (warning -> surge) & stepsTaken on interact over claimableSecretHere', () => {
      const f4 = makeFloorRun(131402, 4, true);
      expect(f4.floorTheme?.ruleId).toBe('corrode_tide');
      const sr = f4.dungeon.secretRooms?.[0];
      expect(sr).toBeDefined();

      const staged: RunState = deepFreeze({
        ...f4,
        stats: { ...f4.stats, stepsTaken: 2 },
        dungeon: revealSecretRoomForStanding(f4.dungeon, sr!),
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: {
            ...f4.floorTheme!.corrodeTide!,
            turn: 2,
            phase: 'warning',
          },
        },
      });

      const afterInteract = step(staged, { type: 'interact' }, CONTENT_PACK);
      const afterInteractReplay = step(staged, { type: 'interact' }, CONTENT_PACK);

      expect(afterInteract.dungeon.secretRooms?.[0]?.claimed).toBe(true);
      expect(afterInteract.lastEvents.some((e) => e.type === 'secret_room_claimed')).toBe(true);
      expect(afterInteract.floorTheme?.turn).toBe(3);
      expect(afterInteract.floorTheme?.corrodeTide?.turn).toBe(3);
      expect(afterInteract.floorTheme?.corrodeTide?.phase).toBe('surge');
      expect(afterInteract.stats.stepsTaken).toBe(3);
      expect(stateHash(afterInteractReplay)).toBe(stateHash(afterInteract));
      assertSaveRoundTrip(afterInteract, '4F corrode_tide interact claimableSecretHere');
    });

    it('emits corrode_tide_surge & tracks damageTaken when interacting on a flooded tile during warning -> surge', () => {
      const f4 = makeFloorRun(131403, 4, true);

      const floodedShrine = buildFlooded4FState(f4, 'shrine', true);
      const afterShrine = step(floodedShrine, { type: 'interact' }, CONTENT_PACK);
      expect(afterShrine.floorTheme?.turn).toBe(3);
      expect(afterShrine.stats.stepsTaken).toBe(3);
      expect(afterShrine.stats.damageTaken).toBeGreaterThan(floodedShrine.stats.damageTaken);
      expect(afterShrine.lastEvents.some((e) => e.type === 'corrode_tide_surge' && e.floorTurn === 3)).toBe(true);
      expect(afterShrine.lastEvents.some((e) => e.type === 'shrine_claimed')).toBe(true);

      const floodedSecret = buildFlooded4FState(f4, 'secret', true);
      const afterSecret = step(floodedSecret, { type: 'interact' }, CONTENT_PACK);
      expect(afterSecret.floorTheme?.turn).toBe(3);
      expect(afterSecret.stats.stepsTaken).toBe(3);
      expect(afterSecret.stats.damageTaken).toBeGreaterThan(floodedSecret.stats.damageTaken);
      expect(afterSecret.lastEvents.some((e) => e.type === 'corrode_tide_surge' && e.floorTurn === 3)).toBe(true);
      expect(afterSecret.lastEvents.some((e) => e.type === 'secret_room_claimed')).toBe(true);
    });
  });

  describe('Sibling 0-turn modal POI re-opens remain non-turn-consuming', () => {
    it('does NOT advance 3F patrol_lantern or stepsTaken on in-place interact over sanctuary, vault, altar, or eliteTrial', () => {
      const f3 = makeFloorRun(131501, 3, true);
      const sanctuary = f3.dungeon.sanctuaries?.find((s) => !s.used);
      const vault = f3.dungeon.vaults?.find((v) => !v.opened);
      const altar = f3.dungeon.altars?.find((a) => !a.used);
      const trial = f3.dungeon.eliteTrials?.find((t) => !t.resolved);

      const cases: ReadonlyArray<{ readonly label: string; readonly pos: Point }> = [
        ...(sanctuary ? [{ label: 'sanctuary', pos: sanctuary.pos }] : []),
        ...(vault ? [{ label: 'vault', pos: vault.pos }] : []),
        ...(altar ? [{ label: 'altar', pos: altar.pos }] : []),
        ...(trial ? [{ label: 'eliteTrial', pos: trial.pos }] : []),
      ];
      expect(cases.length).toBeGreaterThanOrEqual(3);

      for (const c of cases) {
        const staged: RunState = deepFreeze({
          ...f3,
          dungeon: updateFloorVisibility({
            ...f3.dungeon,
            playerPos: { ...c.pos },
            encounters: f3.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          }),
        });
        const reopened = step(staged, { type: 'interact' }, CONTENT_PACK);
        expect(reopened.floorTheme?.turn, `${c.label}: floorTheme.turn unchanged`).toBe(
          staged.floorTheme?.turn,
        );
        expect(
          reopened.floorTheme?.patrolLanterns?.map((l) => l.routeIndex),
          `${c.label}: patrolLanterns routeIndex unchanged`,
        ).toEqual(staged.floorTheme?.patrolLanterns?.map((l) => l.routeIndex));
        expect(reopened.stats.stepsTaken, `${c.label}: stepsTaken unchanged`).toBe(
          staged.stats.stepsTaken,
        );
      }
    });
  });
});
