import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  advanceEncounters,
  computeVisible,
  findPath,
  FLEE_DISENGAGE_GRACE_STEPS,
  movePlayer,
  validateDungeonFloor,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type Room,
  type TileKind,
} from '../src/sim/dungeon';
import { createRun, step, type RunState } from '../src/sim/index';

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
    ...(overrides.disengageGraceSteps !== undefined
      ? { disengageGraceSteps: overrides.disengageGraceSteps }
      : {}),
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
  const visionRadius = overrides.visionRadius ?? 8;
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

function findEncounterById(
  floor: DungeonFloor,
  id: string,
): EncounterNode | undefined {
  return floor.encounters.find((e) => e.id === id);
}

// Arena (Room 0: x=1..5, y=1..3) connected via corridor (6,2) to Stairs Room (Room 1: x=7..9, y=1..3)
//   01234567890
// 0 ###########
// 1 #.....#...#
// 2 #.....,.>.#
// 3 #.....#...#
// 4 ###########
const ARENA_ROWS = [
  '###########',
  '#.....#...#',
  '#.....,.>.#',
  '#.....#...#',
  '###########',
] as const;

const ARENA_ROOMS: readonly Room[] = [
  { id: 0, x: 1, y: 1, width: 5, height: 3, center: { x: 3, y: 2 }, kind: 'spawn' },
  { id: 1, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
];

// Same arena with a separate spawn room on the right and an arena room on the left
// so mid-run validation passes with arbitrary encounters in the arena room.
const MID_RUN_ARENA_ROWS = [
  '###############',
  '#.....#...#...#',
  '#.....,...,.>.#',
  '#.....#...#...#',
  '###############',
] as const;

const MID_RUN_ARENA_ROOMS: readonly Room[] = [
  { id: 0, x: 7, y: 1, width: 3, height: 3, center: { x: 8, y: 2 }, kind: 'spawn' },
  { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
  { id: 2, x: 1, y: 1, width: 5, height: 3, center: { x: 3, y: 2 }, kind: 'normal' },
];

// Narrow 1-tile corridor connecting two rooms (no flank lane at y=2)
const CORRIDOR_ROWS = [
  '#############',
  '#...#####...#',
  '#...,,,,,.>.#',
  '#...#####...#',
  '#############',
] as const;

const CORRIDOR_ROOMS: readonly Room[] = [
  { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
  { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
];

// Long-range leash map (precomputedFallbackPath path):
// enc-chaser at (1, 3), player + enc-disengaged at (13, 1):
// manhattan = |13-1| + |1-3| = 14 > leashRadius (12).
// Solid wall at (3, 1) and (3, 2) breaks direct LOS from (1, 3) to (13, 1)?
// Let's make an explicit L-corner barrier so geometric LOS is strictly blocked
// while walkable path length is 14 <= walkLeash (16):
//
//   x: 01234567890123456789
// y=0  ####################
// y=1  #...#..............#
// y=2  #...#.........#...##
// y=3  #...#.........#.>.##
// y=4  #...#.........#...##
// y=5  #.............#####
// y=6  #.............######
// y=7  ####################
//
// Keep every row equal width (19 chars).
const LEASH_FLANK_ROWS = [
  '###################',
  '#...#######...#...#',
  '#...#######...,.>.#',
  '#...#######...#...#',
  '#...#######...#####',
  '#...,,,,,,,...#...#',
  '###########...#...#',
  '###########...,...#',
  '###################',
] as const;

const LEASH_FLANK_ROOMS: readonly Room[] = [
  { id: 0, x: 1, y: 1, width: 3, height: 5, center: { x: 2, y: 3 }, kind: 'normal' },
  { id: 1, x: 11, y: 1, width: 3, height: 7, center: { x: 12, y: 4 }, kind: 'normal' },
  { id: 2, x: 15, y: 1, width: 3, height: 3, center: { x: 16, y: 2 }, kind: 'stairs' },
  { id: 3, x: 15, y: 5, width: 3, height: 3, center: { x: 16, y: 6 }, kind: 'spawn' },
];

describe('[WORLD-AUD-24.1][P1] Chasing encounter flanks around blockers when player occupies a disengaged encounter', () => {
  describe('1. Direct R24 repro & obstacle-combined flanking in advanceEncounters', () => {
    it('routes chasing encounter around an intervening encounter instead of freezing when player stands on a disengaged encounter (grace 3 & 2, both array orders)', () => {
      for (const grace of [3, 2] as const) {
        for (const order of ['chaser_first', 'disengaged_first'] as const) {
          const chaser = makeEncounter({
            id: 'enc-chaser',
            pos: { x: 1, y: 2 },
            aiState: 'chasing',
            aggroRadius: 6,
          });
          const blocker = makeEncounter({
            id: 'enc-blocker',
            pos: { x: 2, y: 2 },
            aiState: 'idle',
            aggroRadius: 0,
          });
          const disengaged = makeEncounter({
            id: 'enc-disengaged',
            pos: { x: 5, y: 2 },
            aiState: 'idle',
            aggroRadius: 6,
            disengageGraceSteps: grace,
          });

          const encounters =
            order === 'chaser_first'
              ? [chaser, blocker, disengaged]
              : [disengaged, blocker, chaser];

          const floor = buildFloorFromAscii(
            MID_RUN_ARENA_ROWS,
            { x: 5, y: 2 },
            { x: 12, y: 2 },
            MID_RUN_ARENA_ROOMS,
            { encounters },
          );

          const preVal = validateDungeonFloor(floor, { allowPlayerOutsideSpawn: true });
          expect(preVal.ok, `pre-step valid (${order}, grace=${grace}): ${preVal.errors.join(' | ')}`).toBe(
            true,
          );

          const res = advanceEncounters(floor);
          expect(res.triggeredEncounterId).toBeUndefined();

          const movedChaser = findEncounterById(res.floor, 'enc-chaser');
          const afterBlocker = findEncounterById(res.floor, 'enc-blocker');
          const afterDisengaged = findEncounterById(res.floor, 'enc-disengaged');

          expect(
            movedChaser?.pos,
            `enc-chaser must flank to (1,1) instead of freezing at (1,2) (${order}, grace=${grace})`,
          ).toEqual({ x: 1, y: 1 });
          expect(res.movedEncounters).toEqual([
            {
              encounterId: 'enc-chaser',
              from: { x: 1, y: 2 },
              to: { x: 1, y: 1 },
              aiState: 'chasing',
            },
          ]);
          expect(afterBlocker?.pos).toEqual({ x: 2, y: 2 });
          expect(afterDisengaged?.pos).toEqual({ x: 5, y: 2 });
          expect(afterDisengaged?.disengageGraceSteps).toBe(grace - 1);

          const postVal = validateDungeonFloor(res.floor, { allowPlayerOutsideSpawn: true });
          expect(
            postVal.ok,
            `post-step valid (${order}, grace=${grace}): ${postVal.errors.join(' | ')}`,
          ).toBe(true);
        }
      }
    });

    it('avoids active traps and unclaimed shrines independently while flanking around a blocking beast toward a player on a disengaged encounter', () => {
      const makeFlankEncounters = (): readonly EncounterNode[] => [
        makeEncounter({
          id: 'enc-chaser',
          pos: { x: 1, y: 2 },
          aiState: 'chasing',
          aggroRadius: 6,
        }),
        makeEncounter({
          id: 'enc-blocker',
          pos: { x: 2, y: 2 },
          aiState: 'idle',
          aggroRadius: 0,
        }),
        makeEncounter({
          id: 'enc-disengaged',
          pos: { x: 5, y: 2 },
          aiState: 'idle',
          aggroRadius: 6,
          disengageGraceSteps: 3,
        }),
      ];

      // Subcase A: active trap ONLY on upper lane (1,1) -> avoidTraps alone must steer chaser to lower lane (1,3).
      {
        const trapFloor = buildFloorFromAscii(
          MID_RUN_ARENA_ROWS,
          { x: 5, y: 2 },
          { x: 12, y: 2 },
          MID_RUN_ARENA_ROOMS,
          {
            traps: [
              {
                id: 'trap-upper-lane',
                pos: { x: 1, y: 1 },
                kind: 'spike_plate',
                triggered: false,
                disarmed: false,
                visible: true,
              },
            ],
            encounters: makeFlankEncounters(),
          },
        );
        const preTrap = validateDungeonFloor(trapFloor, { allowPlayerOutsideSpawn: true });
        expect(preTrap.ok, `trap pre-step valid: ${preTrap.errors.join(' | ')}`).toBe(true);
        const res = advanceEncounters(trapFloor);
        expect(res.triggeredEncounterId).toBeUndefined();
        expect(findEncounterById(res.floor, 'enc-chaser')?.pos).toEqual({ x: 1, y: 3 });
        expect(findEncounterById(res.floor, 'enc-blocker')?.pos).toEqual({ x: 2, y: 2 });
        expect(findEncounterById(res.floor, 'enc-disengaged')?.pos).toEqual({ x: 5, y: 2 });
        const postTrap = validateDungeonFloor(res.floor, { allowPlayerOutsideSpawn: true });
        expect(postTrap.ok, `trap post-step valid: ${postTrap.errors.join(' | ')}`).toBe(true);
      }

      // Subcase B: unclaimed shrine ONLY on upper lane (1,1) -> avoidStaticPois alone must steer chaser to lower lane (1,3).
      {
        const shrineRooms: readonly Room[] = MID_RUN_ARENA_ROOMS.map((r) =>
          r.id === 2 ? { ...r, kind: 'shrine' as const } : r,
        );
        const shrineFloor = buildFloorFromAscii(
          MID_RUN_ARENA_ROWS,
          { x: 5, y: 2 },
          { x: 12, y: 2 },
          shrineRooms,
          {
            shrines: [
              {
                id: 'shrine-upper-corner',
                pos: { x: 1, y: 1 },
                claimed: false,
              },
            ],
            encounters: makeFlankEncounters(),
          },
        );
        const preShrine = validateDungeonFloor(shrineFloor, { allowPlayerOutsideSpawn: true });
        expect(preShrine.ok, `shrine pre-step valid: ${preShrine.errors.join(' | ')}`).toBe(true);
        const res = advanceEncounters(shrineFloor);
        expect(res.triggeredEncounterId).toBeUndefined();
        expect(findEncounterById(res.floor, 'enc-chaser')?.pos).toEqual({ x: 1, y: 3 });
        expect(findEncounterById(res.floor, 'enc-blocker')?.pos).toEqual({ x: 2, y: 2 });
        expect(findEncounterById(res.floor, 'enc-disengaged')?.pos).toEqual({ x: 5, y: 2 });
        const postShrine = validateDungeonFloor(res.floor, { allowPlayerOutsideSpawn: true });
        expect(postShrine.ok, `shrine post-step valid: ${postShrine.errors.join(' | ')}`).toBe(true);
      }
    });

    it('never stacks onto an intermediate disengaged encounter (flanks around it in open room, waits in 1-tile corridor)', () => {
      // Open room: intermediate disengaged encounter at (2,2), goal disengaged encounter at (5,2) === playerPos.
      const openFloor = buildFloorFromAscii(
        MID_RUN_ARENA_ROWS,
        { x: 5, y: 2 },
        { x: 12, y: 2 },
        MID_RUN_ARENA_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-chaser',
              pos: { x: 1, y: 2 },
              aiState: 'chasing',
              aggroRadius: 6,
            }),
            makeEncounter({
              id: 'enc-mid-disengaged',
              pos: { x: 2, y: 2 },
              aiState: 'idle',
              aggroRadius: 6,
              disengageGraceSteps: 3,
            }),
            makeEncounter({
              id: 'enc-goal-disengaged',
              pos: { x: 5, y: 2 },
              aiState: 'idle',
              aggroRadius: 6,
              disengageGraceSteps: 3,
            }),
          ],
        },
      );
      expect(validateDungeonFloor(openFloor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);
      const openRes = advanceEncounters(openFloor);
      expect(findEncounterById(openRes.floor, 'enc-chaser')?.pos).toEqual({ x: 1, y: 1 });
      expect(findEncounterById(openRes.floor, 'enc-mid-disengaged')?.pos).toEqual({ x: 2, y: 2 });
      expect(findEncounterById(openRes.floor, 'enc-goal-disengaged')?.pos).toEqual({ x: 5, y: 2 });
      expect(validateDungeonFloor(openRes.floor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

      // 1-tile corridor: enc-chaser at (4,2), enc-mid-disengaged at (5,2), player + enc-goal-disengaged at (7,2).
      // No flanking lane exists -> enc-chaser MUST wait at (4,2) and NEVER stack onto (5,2).
      const corridorFloor = buildFloorFromAscii(
        CORRIDOR_ROWS,
        { x: 7, y: 2 },
        { x: 10, y: 2 },
        CORRIDOR_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-chaser',
              pos: { x: 4, y: 2 },
              aiState: 'chasing',
              aggroRadius: 6,
            }),
            makeEncounter({
              id: 'enc-mid-disengaged',
              pos: { x: 5, y: 2 },
              aiState: 'idle',
              aggroRadius: 6,
              disengageGraceSteps: 3,
            }),
            makeEncounter({
              id: 'enc-goal-disengaged',
              pos: { x: 7, y: 2 },
              aiState: 'idle',
              aggroRadius: 6,
              disengageGraceSteps: 3,
            }),
          ],
        },
      );
      expect(validateDungeonFloor(corridorFloor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);
      const corridorRes = advanceEncounters(corridorFloor);
      expect(findEncounterById(corridorRes.floor, 'enc-chaser')?.pos).toEqual({ x: 4, y: 2 });
      expect(corridorRes.movedEncounters).toEqual([]);
      expect(validateDungeonFloor(corridorRes.floor, { allowPlayerOutsideSpawn: true }).ok).toBe(
        true,
      );
    });

    it('routes cleanly through the long-range leash precomputedFallbackPath branch when player stands on a disengaged encounter', () => {
      // enc-chaser at (1, 1), player + enc-disengaged at (13, 1):
      // manhattan = 12 -> let's place enc-chaser at (1, 2) and player at (13, 1)? manhattan = 13 > leashRadius (12)!
      // Solid wall columns x=4..10 at y=1..2 block geometric LOS between (1, 2) and (13, 1).
      // Shortest walk path from (1,2) to (13,1) goes down to y=5 and around:
      // (1,2)->(1,5)=3, (1,5)->(13,5)=12 -> wait, 3+12+4=19 > 16!
      // Instead place enc-chaser at (2, 1) and player + enc-disengaged at (13, 3):
      // Wait: manhattan(|13-2| + |3-1|) = 13 > 12 (leashRadius for aggroRadius=6 is 12, walkLeash=16)!
      // Check LOS from (2,1) to (13,3): solid wall block x=4..10, y=1..2 and x=4..6, y=3..4 blocks LOS!
      // Shortest walk path from (2,1) to (13,3):
      // (2,1)->(3,1)->(3,2)->(3,3)->(3,4)->(3,5)->(4,5)->(5,5)->(6,5)->(7,5)->(7,4)->(7,3)->(8,3)->(9,3)->(10,3)->(11,3)->(12,3)->(13,3) = 17 > 16.
      // Put enc-chaser at (3, 1) and player at (13, 4)? manhattan = 10 + 3 = 13 > 12!
      // Walk from (3,1) to (13,4): (3,1)->(3,5)=4, (3,5)->(13,5)=10, (13,5)->(13,4)=1 -> total walk = 15 <= 16 (walkLeash)!
      // And geometric LOS from (3,1) to (13,4) passes through walls at x=4..6, y=1..4!
      const playerPos: Point = { x: 13, y: 4 };
      const chaserPos: Point = { x: 3, y: 1 };
      const losCheck = computeVisible(19, 9, makeGrid(LEASH_FLANK_ROWS).tiles, playerPos, 28);
      expect(losCheck[chaserPos.y * 19 + chaserPos.x]).toBe(false);

      // Subcase A: blocker on precomputedFallbackPath at (3, 2) with open flank lane at (2, 1)->(2, 2)->...
      const leashFlankFloor = buildFloorFromAscii(
        LEASH_FLANK_ROWS,
        playerPos,
        { x: 16, y: 2 },
        LEASH_FLANK_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-chaser',
              pos: chaserPos,
              aiState: 'chasing',
              aggroRadius: 6,
            }),
            makeEncounter({
              id: 'enc-blocker',
              pos: { x: 3, y: 2 },
              aiState: 'idle',
              aggroRadius: 0,
            }),
            makeEncounter({
              id: 'enc-disengaged',
              pos: playerPos,
              aiState: 'idle',
              aggroRadius: 6,
              disengageGraceSteps: 3,
            }),
          ],
        },
      );

      const preFlankVal = validateDungeonFloor(leashFlankFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(preFlankVal.ok, preFlankVal.errors.join(' | ')).toBe(true);
      const flankRes = advanceEncounters(leashFlankFloor);
      // Must NOT de-aggro and must NOT freeze at (3,1) — flanks left to (2,1) around (3,2)!
      const chaserAfterFlank = findEncounterById(flankRes.floor, 'enc-chaser');
      expect(chaserAfterFlank?.aiState).toBe('chasing');
      expect(chaserAfterFlank?.pos).toEqual({ x: 2, y: 1 });
      const postFlankVal = validateDungeonFloor(flankRes.floor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(postFlankVal.ok, postFlankVal.errors.join(' | ')).toBe(true);

      // Subcase B: NO intermediate blocker, ONLY enc-disengaged at goal playerPos ->
      // precomputedFallbackPath reused directly with ZERO wasted extra BFS!
      const countOffPathResolvedReads = (includeGoalDisengaged: boolean): number => {
        let resolvedReads = 0;
        const offPathSpy: EncounterNode = {
          ...makeEncounter({
            id: 'enc-off-path-spy',
            pos: { x: 11, y: 1 },
            aiState: 'idle',
            aggroRadius: 0,
          }),
        };
        Object.defineProperty(offPathSpy, 'resolved', {
          enumerable: true,
          configurable: true,
          get: () => {
            resolvedReads += 1;
            return false;
          },
        });
        const encounters: EncounterNode[] = [
          makeEncounter({
            id: 'enc-chaser',
            pos: chaserPos,
            aiState: 'chasing',
            aggroRadius: 6,
          }),
          offPathSpy,
          ...(includeGoalDisengaged
            ? [
                makeEncounter({
                  id: 'enc-disengaged',
                  pos: playerPos,
                  aiState: 'idle',
                  aggroRadius: 6,
                  disengageGraceSteps: 3,
                }),
              ]
            : []),
        ];
        const floor = buildFloorFromAscii(
          LEASH_FLANK_ROWS,
          playerPos,
          { x: 16, y: 2 },
          LEASH_FLANK_ROOMS,
          { encounters },
        );
        const res = advanceEncounters(floor);
        expect(findEncounterById(res.floor, 'enc-chaser')?.pos).toEqual({ x: 3, y: 2 });
        const postVal = validateDungeonFloor(res.floor, { allowPlayerOutsideSpawn: true });
        expect(postVal.ok, postVal.errors.join(' | ')).toBe(true);
        return resolvedReads;
      };

      const readsWithoutGoalEnc = countOffPathResolvedReads(false);
      const readsWithGoalDisengaged = countOffPathResolvedReads(true);
      // Presence of enc-disengaged on goal playerPos must NOT trigger a wasted extra BFS.
      expect(readsWithGoalDisengaged).toBe(readsWithoutGoalEnc);
    });
  });

  describe('2. Adjacent to disengaged player (Case 2) — zero encounter stacking invariant', () => {
    it('closes from dist 2 to dist 1 and then triggers ambush from adjacent tile without ever stacking onto disengaged encounter', () => {
      const startFloor = buildFloorFromAscii(
        MID_RUN_ARENA_ROWS,
        { x: 5, y: 2 },
        { x: 12, y: 2 },
        MID_RUN_ARENA_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-chaser',
              pos: { x: 3, y: 2 },
              aiState: 'chasing',
              aggroRadius: 6,
            }),
            makeEncounter({
              id: 'enc-disengaged',
              pos: { x: 5, y: 2 },
              aiState: 'idle',
              aggroRadius: 6,
              disengageGraceSteps: 3,
            }),
          ],
        },
      );
      expect(validateDungeonFloor(startFloor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

      // Turn 1: dist 2 -> steps to (4, 2) (dist 1), grace 3 -> 2
      const turn1 = advanceEncounters(startFloor);
      expect(turn1.triggeredEncounterId).toBeUndefined();
      expect(findEncounterById(turn1.floor, 'enc-chaser')?.pos).toEqual({ x: 4, y: 2 });
      expect(findEncounterById(turn1.floor, 'enc-disengaged')?.pos).toEqual({ x: 5, y: 2 });
      expect(findEncounterById(turn1.floor, 'enc-disengaged')?.disengageGraceSteps).toBe(2);
      expect(validateDungeonFloor(turn1.floor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

      // Turn 2: chasing enc-chaser at dist 1 triggers combat in Pass 1 WITHOUT stepping onto (5, 2)
      const turn2 = advanceEncounters(turn1.floor);
      expect(turn2.triggeredEncounterId).toBe('enc-chaser');
      expect(turn2.movedEncounters).toEqual([]);
      expect(findEncounterById(turn2.floor, 'enc-chaser')?.pos).toEqual({ x: 4, y: 2 });
      expect(findEncounterById(turn2.floor, 'enc-disengaged')?.pos).toEqual({ x: 5, y: 2 });
      expect(validateDungeonFloor(turn2.floor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);
    });

    it('preserves blind-corner telegraph and zero stacking when an idle encounter spots the player at dist 1 on a disengaged encounter', () => {
      const floor = buildFloorFromAscii(
        MID_RUN_ARENA_ROWS,
        { x: 5, y: 2 },
        { x: 12, y: 2 },
        MID_RUN_ARENA_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-disengaged',
              pos: { x: 5, y: 2 },
              aiState: 'idle',
              aggroRadius: 6,
              disengageGraceSteps: 3,
            }),
            makeEncounter({
              id: 'enc-adjacent-idle',
              pos: { x: 4, y: 2 },
              aiState: 'idle',
              aggroRadius: 6,
            }),
          ],
        },
      );
      expect(validateDungeonFloor(floor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

      // Turn 1: idle wakes to chasing at (4, 2) without stepping onto (5, 2)
      const turn1 = advanceEncounters(floor);
      expect(turn1.triggeredEncounterId).toBeUndefined();
      expect(turn1.movedEncounters).toEqual([]);
      expect(findEncounterById(turn1.floor, 'enc-adjacent-idle')?.aiState).toBe('chasing');
      expect(findEncounterById(turn1.floor, 'enc-adjacent-idle')?.pos).toEqual({ x: 4, y: 2 });
      expect(findEncounterById(turn1.floor, 'enc-disengaged')?.pos).toEqual({ x: 5, y: 2 });
      expect(findEncounterById(turn1.floor, 'enc-disengaged')?.disengageGraceSteps).toBe(2);
      expect(validateDungeonFloor(turn1.floor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

      // Turn 2: now chasing at dist 1 -> Pass 1 triggers combat without stacking
      const turn2 = advanceEncounters(turn1.floor);
      expect(turn2.triggeredEncounterId).toBe('enc-adjacent-idle');
      expect(turn2.movedEncounters).toEqual([]);
      expect(findEncounterById(turn2.floor, 'enc-adjacent-idle')?.pos).toEqual({ x: 4, y: 2 });
      expect(findEncounterById(turn2.floor, 'enc-disengaged')?.pos).toEqual({ x: 5, y: 2 });
      expect(validateDungeonFloor(turn2.floor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);
    });

    it('handles array-order priority at dist === 1 (grace=2 skips to adjacent chaser; grace=1 triggers disengaged first) and boss flanking with zero stacking', () => {
      // grace=2 before adjacent chasing enc-chaser: Pass 1 skips enc-disengaged, triggers enc-chaser, zero stacking
      const grace2Order = buildFloorFromAscii(
        MID_RUN_ARENA_ROWS,
        { x: 5, y: 2 },
        { x: 12, y: 2 },
        MID_RUN_ARENA_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-disengaged',
              pos: { x: 5, y: 2 },
              aiState: 'idle',
              disengageGraceSteps: 2,
            }),
            makeEncounter({
              id: 'enc-chaser',
              pos: { x: 4, y: 2 },
              aiState: 'chasing',
            }),
          ],
        },
      );
      const grace2Res = advanceEncounters(grace2Order);
      expect(grace2Res.triggeredEncounterId).toBe('enc-chaser');
      expect(grace2Res.movedEncounters).toEqual([]);
      expect(findEncounterById(grace2Res.floor, 'enc-chaser')?.pos).toEqual({ x: 4, y: 2 });
      expect(findEncounterById(grace2Res.floor, 'enc-disengaged')?.pos).toEqual({ x: 5, y: 2 });
      expect(validateDungeonFloor(grace2Res.floor, { allowPlayerOutsideSpawn: true }).ok).toBe(
        true,
      );

      // grace=1 before adjacent chasing enc-chaser: Pass 1 triggers enc-disengaged (grace expired while lingering), zero stacking
      const grace1Order = buildFloorFromAscii(
        MID_RUN_ARENA_ROWS,
        { x: 5, y: 2 },
        { x: 12, y: 2 },
        MID_RUN_ARENA_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-disengaged',
              pos: { x: 5, y: 2 },
              aiState: 'idle',
              disengageGraceSteps: 1,
            }),
            makeEncounter({
              id: 'enc-chaser',
              pos: { x: 4, y: 2 },
              aiState: 'chasing',
            }),
          ],
        },
      );
      const grace1Res = advanceEncounters(grace1Order);
      expect(grace1Res.triggeredEncounterId).toBe('enc-disengaged');
      expect(grace1Res.movedEncounters).toEqual([]);
      expect(findEncounterById(grace1Res.floor, 'enc-disengaged')?.disengageGraceSteps).toBeUndefined();
      expect(findEncounterById(grace1Res.floor, 'enc-disengaged')?.aiState).toBe('chasing');
      expect(findEncounterById(grace1Res.floor, 'enc-chaser')?.pos).toEqual({ x: 4, y: 2 });
      expect(findEncounterById(grace1Res.floor, 'enc-disengaged')?.pos).toEqual({ x: 5, y: 2 });

      // Boss chaser also flanks around an intervening encounter when player stands on a disengaged encounter
      const bossFlankFloor = buildFloorFromAscii(
        MID_RUN_ARENA_ROWS,
        { x: 5, y: 2 },
        { x: 12, y: 2 },
        MID_RUN_ARENA_ROOMS,
        {
          floorIndex: 3,
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: [
            makeEncounter({
              id: 'enc-boss',
              speciesId: 'abyss_maw',
              tier: 'boss',
              pos: { x: 1, y: 2 },
              aiState: 'chasing',
              aggroRadius: 8,
            }),
            makeEncounter({
              id: 'enc-blocker',
              pos: { x: 2, y: 2 },
              aiState: 'idle',
              aggroRadius: 0,
            }),
            makeEncounter({
              id: 'enc-disengaged',
              pos: { x: 5, y: 2 },
              aiState: 'idle',
              disengageGraceSteps: 3,
            }),
          ],
        },
      );
      const bossRes = advanceEncounters(bossFlankFloor);
      expect(bossRes.triggeredEncounterId).toBeUndefined();
      expect(findEncounterById(bossRes.floor, 'enc-boss')?.pos).toEqual({ x: 1, y: 1 });
      expect(
        validateDungeonFloor(bossRes.floor, {
          allowPlayerOutsideSpawn: true,
          allowBossOutsideStairs: true,
        }).ok,
      ).toBe(true);
    });
  });

  describe('3. End-to-end createRun -> flee -> pass-through -> chaser flanks around blocker', () => {
    it('flanks a chasing pack member around an intervening beast on the exact turn the player steps through a fled encounter', () => {
      const baseRun = createRun(20261213, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });

      const floor = buildFloorFromAscii(
        MID_RUN_ARENA_ROWS,
        { x: 4, y: 2 },
        { x: 12, y: 2 },
        MID_RUN_ARENA_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-flee-target',
              speciesId: 'seal_inscribe',
              pos: { x: 5, y: 2 },
              tier: 'elite',
              aiState: 'idle',
              aggroRadius: 6,
            }),
            makeEncounter({
              id: 'enc-blocker',
              speciesId: 'night_hound',
              pos: { x: 2, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 0,
            }),
            makeEncounter({
              id: 'enc-chaser',
              speciesId: 'night_hound',
              pos: { x: 1, y: 2 },
              tier: 'common',
              aiState: 'chasing',
              aggroRadius: 6,
            }),
          ],
        },
      );
      expect(validateDungeonFloor(floor, { allowPlayerOutsideSpawn: true }).ok).toBe(true);

      const startRun: RunState = { ...baseRun, dungeon: floor };

      // 1. Bump right from (4,2) into enc-flee-target at (5,2) -> enters battle
      const battleRun = step(startRun, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(battleRun.phase).toBe('battle');

      // 2. Flee -> explore at (4,2) with enc-flee-target disengaged (grace === 3)
      const afterFlee = step(battleRun, { type: 'flee' }, CONTENT_PACK);
      expect(afterFlee.phase).toBe('explore');
      expect(afterFlee.dungeon.playerPos).toEqual({ x: 4, y: 2 });
      expect(findEncounterById(afterFlee.dungeon, 'enc-flee-target')?.disengageGraceSteps).toBe(
        FLEE_DISENGAGE_GRACE_STEPS,
      );
      const fleeVal = validateDungeonFloor(afterFlee.dungeon, { allowPlayerOutsideSpawn: true });
      expect(fleeVal.ok, fleeVal.errors.join(' | ')).toBe(true);

      // 3. Step right ONTO fled enc-flee-target at (5,2):
      //    playerPos === enc-flee-target.pos (grace ticks 3 -> 2) AND enc-chaser MUST flank around enc-blocker to (1,1)!
      const onDisengaged = step(afterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(onDisengaged.phase).toBe('explore');
      expect(onDisengaged.dungeon.playerPos).toEqual({ x: 5, y: 2 });
      expect(findEncounterById(onDisengaged.dungeon, 'enc-flee-target')?.disengageGraceSteps).toBe(
        2,
      );
      expect(findEncounterById(onDisengaged.dungeon, 'enc-chaser')?.pos).toEqual({ x: 1, y: 1 });
      expect(findEncounterById(onDisengaged.dungeon, 'enc-blocker')?.pos).toEqual({ x: 2, y: 2 });
      const onTileVal = validateDungeonFloor(onDisengaged.dungeon, {
        allowPlayerOutsideSpawn: true,
      });
      expect(onTileVal.ok, onTileVal.errors.join(' | ')).toBe(true);

      // 4. Step right OFF to corridor (6,2) -> grace ticks 2 -> 1, enc-chaser continues advancing along flank to (2,1)
      const steppedOff = step(onDisengaged, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(steppedOff.phase).toBe('explore');
      expect(steppedOff.dungeon.playerPos).toEqual({ x: 6, y: 2 });
      expect(findEncounterById(steppedOff.dungeon, 'enc-flee-target')?.disengageGraceSteps).toBe(1);
      expect(findEncounterById(steppedOff.dungeon, 'enc-chaser')?.pos).toEqual({ x: 2, y: 1 });
      const offTileVal = validateDungeonFloor(steppedOff.dungeon, {
        allowPlayerOutsideSpawn: true,
      });
      expect(offTileVal.ok, offTileVal.errors.join(' | ')).toBe(true);
    });
  });

  describe('4. findPath allowGoalEncounter & allowDisengagedPassThrough unit contracts', () => {
    it('preserves 100% backward compatibility for default avoidEncounters: true (including non-boolean truthy option hardening)', () => {
      const floor = buildFloorFromAscii(
        ARENA_ROWS,
        { x: 1, y: 2 },
        { x: 8, y: 2 },
        ARENA_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-goal-grace',
              pos: { x: 5, y: 2 },
              disengageGraceSteps: 3,
            }),
            makeEncounter({
              id: 'enc-mid-grace',
              pos: { x: 3, y: 2 },
              disengageGraceSteps: 3,
            }),
          ],
        },
      );

      // Without new flags, unresolved encounters on goal or same-tile STILL block even if disengaged.
      expect(
        findPath(floor, { x: 1, y: 2 }, { x: 5, y: 2 }, { avoidEncounters: true }),
      ).toBeNull();
      expect(
        findPath(floor, { x: 5, y: 2 }, { x: 5, y: 2 }, { avoidEncounters: true }),
      ).toBeNull();

      // Non-boolean truthy values must NOT activate either flag (strict `=== true`).
      expect(
        findPath(floor, { x: 1, y: 2 }, { x: 5, y: 2 }, {
          avoidEncounters: true,
          allowGoalEncounter: 1 as unknown as boolean,
          allowDisengagedPassThrough: 'true' as unknown as boolean,
        }),
      ).toBeNull();
      expect(
        findPath(floor, { x: 5, y: 2 }, { x: 5, y: 2 }, {
          avoidEncounters: true,
          allowGoalEncounter: 'yes' as unknown as boolean,
          allowDisengagedPassThrough: 1 as unknown as boolean,
        }),
      ).toBeNull();
    });

    it('allowGoalEncounter: true permits encounters on goalIdx (including start === goal) while keeping all intermediate encounters blocked', () => {
      const floor = buildFloorFromAscii(
        ARENA_ROWS,
        { x: 1, y: 2 },
        { x: 8, y: 2 },
        ARENA_ROOMS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-self',
              pos: { x: 1, y: 2 },
              aiState: 'chasing',
            }),
            makeEncounter({
              id: 'enc-mid-disengaged',
              pos: { x: 2, y: 2 },
              disengageGraceSteps: 3,
            }),
            makeEncounter({
              id: 'enc-goal',
              pos: { x: 5, y: 2 },
              disengageGraceSteps: 2,
            }),
          ],
        },
      );

      const flankPath = findPath(floor, { x: 1, y: 2 }, { x: 5, y: 2 }, {
        avoidEncounters: true,
        ignoreEncounterId: 'enc-self',
        allowGoalEncounter: true,
      });
      expect(flankPath).not.toBeNull();
      expect(flankPath?.[0]).toEqual({ x: 1, y: 2 });
      expect(flankPath?.[1]).toEqual({ x: 1, y: 1 });
      expect(flankPath?.[flankPath.length - 1]).toEqual({ x: 5, y: 2 });
      // Must NOT step through intermediate disengaged encounter at (2, 2)!
      expect(flankPath?.some((p) => p.x === 2 && p.y === 2)).toBe(false);

      // start === goal with allowGoalEncounter: true returns [start], never null.
      expect(
        findPath(floor, { x: 5, y: 2 }, { x: 5, y: 2 }, {
          avoidEncounters: true,
          allowGoalEncounter: true,
        }),
      ).toEqual([{ x: 5, y: 2 }]);

      // In a 1-tile corridor with an intermediate blocker, allowGoalEncounter: true still returns null.
      const blockedCorridor = buildFloorFromAscii(
        CORRIDOR_ROWS,
        { x: 4, y: 2 },
        { x: 10, y: 2 },
        CORRIDOR_ROOMS,
        {
          encounters: [
            makeEncounter({ id: 'enc-mid', pos: { x: 5, y: 2 }, disengageGraceSteps: 3 }),
            makeEncounter({ id: 'enc-goal', pos: { x: 7, y: 2 }, disengageGraceSteps: 3 }),
          ],
        },
      );
      expect(
        findPath(blockedCorridor, { x: 4, y: 2 }, { x: 7, y: 2 }, {
          avoidEncounters: true,
          allowGoalEncounter: true,
        }),
      ).toBeNull();

      // Combines cleanly with avoidTraps: true and avoidStaticPois: true even when goalIdx
      // also holds an active trap and unclaimed shrine, while intermediate obstacles are avoided.
      const comboFloor = buildFloorFromAscii(
        ARENA_ROWS,
        { x: 1, y: 2 },
        { x: 8, y: 2 },
        ARENA_ROOMS,
        {
          traps: [
            {
              id: 'trap-mid',
              pos: { x: 1, y: 1 },
              kind: 'spike_plate',
              triggered: false,
              disarmed: false,
              visible: true,
            },
            {
              id: 'trap-goal',
              pos: { x: 5, y: 2 },
              kind: 'spike_plate',
              triggered: false,
              disarmed: false,
              visible: true,
            },
          ],
          shrines: [
            { id: 'shrine-goal', pos: { x: 5, y: 2 }, claimed: false },
          ],
          encounters: [
            makeEncounter({ id: 'enc-mid', pos: { x: 2, y: 2 } }),
            makeEncounter({ id: 'enc-goal', pos: { x: 5, y: 2 }, disengageGraceSteps: 3 }),
          ],
        },
      );
      const comboPath = findPath(comboFloor, { x: 1, y: 2 }, { x: 5, y: 2 }, {
        avoidEncounters: true,
        allowGoalEncounter: true,
        avoidTraps: true,
        avoidStaticPois: true,
      });
      expect(comboPath).not.toBeNull();
      expect(comboPath?.[1]).toEqual({ x: 1, y: 3 });
      expect(comboPath?.[comboPath.length - 1]).toEqual({ x: 5, y: 2 });
    });

    it('allowDisengagedPassThrough: true matches movePlayer 1:1 across grace=3/2/1, boss, resolved, chasing, corrupted grace, and TOCTOU getters', () => {
      const target: Point = { x: 5, y: 2 };
      const start: Point = { x: 4, y: 2 };
      const beyond: Point = { x: 6, y: 2 };

      const cases: readonly {
        readonly label: string;
        readonly enc: EncounterNode;
        readonly expectedPassable: boolean;
      }[] = [
        {
          label: 'common grace=3',
          enc: makeEncounter({ id: 'e', pos: target, tier: 'common', disengageGraceSteps: 3 }),
          expectedPassable: true,
        },
        {
          label: 'elite grace=2',
          enc: makeEncounter({ id: 'e', pos: target, tier: 'elite', disengageGraceSteps: 2 }),
          expectedPassable: true,
        },
        {
          label: 'common grace=1 (must block — matches movePlayer)',
          enc: makeEncounter({ id: 'e', pos: target, tier: 'common', disengageGraceSteps: 1 }),
          expectedPassable: false,
        },
        {
          label: 'common no grace',
          enc: makeEncounter({ id: 'e', pos: target, tier: 'common' }),
          expectedPassable: false,
        },
        {
          label: 'boss with grace=3 (bosses never pass-through)',
          enc: makeEncounter({ id: 'e', pos: target, tier: 'boss', disengageGraceSteps: 3 }),
          expectedPassable: false,
        },
        {
          label: 'resolved encounter',
          enc: makeEncounter({ id: 'e', pos: target, resolved: true }),
          expectedPassable: true,
        },
        {
          label: 'chasing without grace',
          enc: makeEncounter({ id: 'e', pos: target, aiState: 'chasing' }),
          expectedPassable: false,
        },
        {
          label: 'chasing with grace=2 (matches movePlayer getActiveDisengageGraceSteps >= 2)',
          enc: makeEncounter({
            id: 'e',
            pos: target,
            aiState: 'chasing',
            disengageGraceSteps: 2,
          }),
          expectedPassable: true,
        },
        {
          label: 'clamped high integer grace=99 (matches movePlayer Math.min clamp)',
          enc: makeEncounter({ id: 'e', pos: target, disengageGraceSteps: 99 }),
          expectedPassable: true,
        },
        ...[0, -1, -3, 1.5, 2.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '3', null, true].map(
          (badVal) => ({
            label: `corrupted grace=${String(badVal)}`,
            enc: {
              ...makeEncounter({ id: 'e', pos: target }),
              disengageGraceSteps: badVal as number,
            },
            expectedPassable: false,
          }),
        ),
      ];

      for (const tc of cases) {
        const floor = buildFloorFromAscii(
          CORRIDOR_ROWS,
          start,
          { x: 10, y: 2 },
          CORRIDOR_ROOMS,
          { encounters: [tc.enc] },
        );

        const moveRes = movePlayer(floor, 'right');
        expect(moveRes.moved, `movePlayer parity for ${tc.label}`).toBe(tc.expectedPassable);

        // Through-tile path (start -> target -> beyond) in 1-tile corridor
        const throughPath = findPath(floor, start, beyond, {
          avoidEncounters: true,
          allowDisengagedPassThrough: true,
        });
        expect(throughPath !== null, `through-tile findPath for ${tc.label}`).toBe(
          tc.expectedPassable,
        );

        // Goal-tile path (start -> target)
        const toGoalPath = findPath(floor, start, target, {
          avoidEncounters: true,
          allowDisengagedPassThrough: true,
        });
        expect(toGoalPath !== null, `goal-tile findPath for ${tc.label}`).toBe(tc.expectedPassable);

        // Same-tile path (target -> target)
        const sameTilePath = findPath(floor, target, target, {
          avoidEncounters: true,
          allowDisengagedPassThrough: true,
        });
        expect(sameTilePath !== null, `same-tile findPath for ${tc.label}`).toBe(
          tc.expectedPassable,
        );
      }

      // Single-snapshot TOCTOU safety: disengageGraceSteps getter is read at most once per call.
      let getterReads = 0;
      const toctouEnc: EncounterNode = { ...makeEncounter({ id: 'e-toctou', pos: target }) };
      Object.defineProperty(toctouEnc, 'disengageGraceSteps', {
        enumerable: true,
        configurable: true,
        get: () => {
          getterReads += 1;
          return getterReads === 1 ? 3 : 0;
        },
      });
      const toctouFloor = buildFloorFromAscii(
        CORRIDOR_ROWS,
        start,
        { x: 10, y: 2 },
        CORRIDOR_ROOMS,
        { encounters: [toctouEnc] },
      );
      const toctouPath = findPath(toctouFloor, start, beyond, {
        avoidEncounters: true,
        allowDisengagedPassThrough: true,
      });
      expect(toctouPath).toEqual([start, target, beyond]);
      expect(getterReads).toBe(1);

      // Single-snapshot TOCTOU safety on enc.pos and enc.pos.x across BOTH startIdx !== goalIdx
      // (allowGoalEncounter: true) AND startIdx === goalIdx (avoidEncounters: true):
      // 1) Flipping enc.pos getter returning {x:5,y:2} (corridor chokepoint) on read #1 and
      //    either undefined (crash repro) or goal {x:6,y:2} (allowGoalEncounter bypass repro) on read #2
      //    must NEVER throw or leave (5,2) silently unblocked.
      for (const flipMode of ['undefined', 'goal', 'nan_x'] as const) {
        let posReads = 0;
        let xReads = 0;
        const posFlakyEnc: EncounterNode = { ...makeEncounter({ id: `e-pos-${flipMode}`, pos: target }) };
        if (flipMode === 'nan_x') {
          const flakyPt = { y: target.y } as { x: number; y: number };
          Object.defineProperty(flakyPt, 'x', {
            enumerable: true,
            configurable: true,
            get: () => {
              xReads += 1;
              return xReads === 1 ? target.x : Number.NaN;
            },
          });
          Object.defineProperty(posFlakyEnc, 'pos', {
            enumerable: true,
            configurable: true,
            get: () => {
              posReads += 1;
              return flakyPt;
            },
          });
        } else {
          Object.defineProperty(posFlakyEnc, 'pos', {
            enumerable: true,
            configurable: true,
            get: () => {
              posReads += 1;
              if (posReads === 1) return target;
              return flipMode === 'goal' ? beyond : (undefined as unknown as Point);
            },
          });
        }

        const flakyFloor = buildFloorFromAscii(
          CORRIDOR_ROWS,
          start,
          { x: 10, y: 2 },
          CORRIDOR_ROOMS,
          { encounters: [posFlakyEnc] },
        );

        // startIdx !== goalIdx with allowGoalEncounter: true -> intermediate (5,2) MUST remain blocked!
        expect(
          findPath(flakyFloor, start, beyond, {
            avoidEncounters: true,
            allowGoalEncounter: true,
          }),
          `startIdx!==goalIdx pos TOCTOU (${flipMode}) must keep intermediate tile blocked without throwing`,
        ).toBeNull();
        expect(posReads, `startIdx!==goalIdx (${flipMode}) must read enc.pos strictly once`).toBe(1);
        if (flipMode === 'nan_x') {
          expect(xReads, 'startIdx!==goalIdx (nan_x) must read enc.pos.x strictly once').toBe(1);
        }

        // Reset counters and test startIdx === goalIdx loop too!
        posReads = 0;
        xReads = 0;
        expect(
          findPath(flakyFloor, target, target, {
            avoidEncounters: true,
          }),
          `startIdx===goalIdx pos TOCTOU (${flipMode}) must block same-tile goal without throwing`,
        ).toBeNull();
        expect(posReads, `startIdx===goalIdx (${flipMode}) must read enc.pos strictly once`).toBe(1);
        if (flipMode === 'nan_x') {
          expect(xReads, 'startIdx===goalIdx (nan_x) must read enc.pos.x strictly once').toBe(1);
        }
      }
    });
  });
});
