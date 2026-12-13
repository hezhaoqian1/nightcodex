import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  FLEE_DISENGAGE_GRACE_STEPS,
  MAX_DISENGAGE_GRACE_STEPS,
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

// 4-room layout:
// Room 0 (spawn):  x=1..3,   y=1..3 (center 2,2)
// Room 1 (stairs): x=11..13, y=1..3 (center 12,2; stairs at 12,2)
// Room 2 (vault):  x=1..3,   y=5..7 (center 2,6; vault at 2,6)
// Room 3 (normal): x=7..9,   y=5..7 (center 8,6; guard at 8,6, walk=6 from vault)
const FOUR_ROOM_ROWS = [
  '###############',
  '#...#######...#',
  '#...####,,,.>.#',
  '#...####,##...#',
  '##,#####,######',
  '#...###...#####',
  '#...,,,...#####',
  '#...###...#####',
  '###############',
] as const;

const FOUR_ROOM_SPECS: readonly Room[] = [
  { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
  { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
  { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'normal' },
  { id: 3, x: 7, y: 5, width: 3, height: 3, center: { x: 8, y: 6 }, kind: 'normal' },
];

const SHRINE_ROOM_SPECS: readonly Room[] = [
  { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
  { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
  { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'normal' },
  { id: 3, x: 7, y: 5, width: 3, height: 3, center: { x: 8, y: 6 }, kind: 'shrine' },
];

const VAULT_ROOM_SPECS: readonly Room[] = [
  { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
  { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
  { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'vault' },
  { id: 3, x: 7, y: 5, width: 3, height: 3, center: { x: 8, y: 6 }, kind: 'normal' },
];

describe('[WORLD-AUD-23.2][P1] validateDungeonFloor parity with disengageGraceSteps', () => {
  describe('1. Mid-run pass-through overlap parity with movePlayer / advanceEncounters / step', () => {
    it('accepts playerPos === enc.pos after legal movePlayer pass-through onto disengaged common and elite encounters across grace 3 -> 2 -> 1', () => {
      for (const tier of ['common', 'elite'] as const) {
        const encPos: Point = { x: 8, y: 6 };
        const beforeStep = buildFloorFromAscii(
          FOUR_ROOM_ROWS,
          { x: 7, y: 6 },
          { x: 12, y: 2 },
          FOUR_ROOM_SPECS,
          {
            encounters: [
              makeEncounter({
                id: `enc_${tier}_grace`,
                pos: encPos,
                tier,
                aiState: 'idle',
                disengageGraceSteps: FLEE_DISENGAGE_GRACE_STEPS,
              }),
            ],
          },
        );

        // Immediately before stepping onto encounter (grace === 3): valid mid-run.
        const preRes = validateDungeonFloor(beforeStep, { allowPlayerOutsideSpawn: true });
        expect(preRes.ok, preRes.errors.join(' | ')).toBe(true);

        // Raw movePlayer pass-through onto encPos leaves playerPos === encPos with grace === 3.
        const moved = movePlayer(beforeStep, 'right');
        expect(moved.moved).toBe(true);
        expect(moved.outcome).toBe('moved');
        expect(moved.floor.playerPos).toEqual(encPos);
        expect(moved.floor.encounters[0]?.disengageGraceSteps).toBe(3);

        const afterMoveRes = validateDungeonFloor(moved.floor, {
          allowPlayerOutsideSpawn: true,
        });
        expect(afterMoveRes.ok, afterMoveRes.errors.join(' | ')).toBe(true);

        // After advanceEncounters ticks grace 3 -> 2 while still on encPos: valid mid-run.
        const adv1 = advanceEncounters(moved.floor);
        expect(adv1.triggeredEncounterId).toBeUndefined();
        expect(adv1.floor.playerPos).toEqual(encPos);
        expect(adv1.floor.encounters[0]?.disengageGraceSteps).toBe(2);

        const afterAdv1Res = validateDungeonFloor(adv1.floor, {
          allowPlayerOutsideSpawn: true,
        });
        expect(afterAdv1Res.ok, afterAdv1Res.errors.join(' | ')).toBe(true);

        // After another advanceEncounters ticks grace 2 -> 1 while still on encPos: valid mid-run.
        const adv2 = advanceEncounters(adv1.floor);
        expect(adv2.triggeredEncounterId).toBeUndefined();
        expect(adv2.floor.playerPos).toEqual(encPos);
        expect(adv2.floor.encounters[0]?.disengageGraceSteps).toBe(1);

        const afterAdv2Res = validateDungeonFloor(adv2.floor, {
          allowPlayerOutsideSpawn: true,
        });
        expect(afterAdv2Res.ok, afterAdv2Res.errors.join(' | ')).toBe(true);

        // Stepping off onto (9, 6) and letting grace expire to omitted: valid mid-run.
        const movedOff = movePlayer(adv2.floor, 'right');
        expect(movedOff.moved).toBe(true);
        expect(movedOff.floor.playerPos).toEqual({ x: 9, y: 6 });
        const adv3 = advanceEncounters(movedOff.floor);
        expect(adv3.floor.encounters[0]?.disengageGraceSteps).toBeUndefined();
        const afterExitRes = validateDungeonFloor(adv3.floor, {
          allowPlayerOutsideSpawn: true,
        });
        expect(afterExitRes.ok, afterExitRes.errors.join(' | ')).toBe(true);
      }
    });

    it('accepts full end-to-end sim step flee -> pass-through onto encounter tile -> escape', () => {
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
        FOUR_ROOM_ROWS,
        { x: 7, y: 6 },
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          encounters: [
            makeEncounter({
              id: 'enc-flee-e2e',
              speciesId: 'seal_inscribe',
              pos: { x: 8, y: 6 },
              tier: 'elite',
              aiState: 'chasing',
              aggroRadius: 6,
            }),
          ],
        },
      );
      const startRun: RunState = { ...baseRun, dungeon: floor };

      // Bump right into encounter -> battle
      const battleRun = step(startRun, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(battleRun.phase).toBe('battle');

      // Flee -> explore at (7, 6) with disengageGraceSteps === 3
      const afterFlee = step(battleRun, { type: 'flee' }, CONTENT_PACK);
      expect(afterFlee.phase).toBe('explore');
      expect(afterFlee.dungeon.encounters[0]?.disengageGraceSteps).toBe(3);
      const fleeVal = validateDungeonFloor(afterFlee.dungeon, {
        allowPlayerOutsideSpawn: true,
      });
      expect(fleeVal.ok, fleeVal.errors.join(' | ')).toBe(true);

      // Step right ONTO fled encounter tile (8, 6) -> explore, playerPos === enc.pos, grace === 2
      const onTile = step(afterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(onTile.phase).toBe('explore');
      expect(onTile.dungeon.playerPos).toEqual({ x: 8, y: 6 });
      expect(onTile.dungeon.encounters[0]?.disengageGraceSteps).toBe(2);
      const onTileVal = validateDungeonFloor(onTile.dungeon, {
        allowPlayerOutsideSpawn: true,
      });
      expect(onTileVal.ok, onTileVal.errors.join(' | ')).toBe(true);

      // Step right OFF to (9, 6) -> grace === 1
      const escaped = step(onTile, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(escaped.phase).toBe('explore');
      expect(escaped.dungeon.playerPos).toEqual({ x: 9, y: 6 });
      expect(escaped.dungeon.encounters[0]?.disengageGraceSteps).toBe(1);
      const escapedVal = validateDungeonFloor(escaped.dungeon, {
        allowPlayerOutsideSpawn: true,
      });
      expect(escapedVal.ok, escapedVal.errors.join(' | ')).toBe(true);
    });

    it('still rejects non-disengaged player-on-encounter overlap mid-run and rejects Turn-0 overlap even with grace', () => {
      const noGraceOverlap = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 8, y: 6 },
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          encounters: [makeEncounter({ id: 'enc_no_grace', pos: { x: 8, y: 6 } })],
        },
      );
      const noGraceRes = validateDungeonFloor(noGraceOverlap, {
        allowPlayerOutsideSpawn: true,
      });
      expect(noGraceRes.ok).toBe(false);
      expect(
        noGraceRes.errors.some(
          (e) => e.includes('Entity overlap') && e.includes('collides with player'),
        ),
        `Expected player overlap error, got: ${noGraceRes.errors.join(' | ')}`,
      ).toBe(true);

      // Turn-0 overlap at spawn (2, 2) with grace MUST fail BOTH Turn-0 grace and player overlap!
      const turn0Overlap = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          encounters: [
            makeEncounter({
              id: 'enc_turn0_overlap',
              pos: { x: 2, y: 2 },
              disengageGraceSteps: 2,
            }),
          ],
        },
      );
      const turn0Res = validateDungeonFloor(turn0Overlap, {
        allowEncountersInSpawn: true,
      });
      expect(turn0Res.ok).toBe(false);
      expect(
        turn0Res.errors.some((e) => e.includes('disengageGraceSteps')),
        `Expected Turn-0 disengageGraceSteps error, got: ${turn0Res.errors.join(' | ')}`,
      ).toBe(true);
      expect(
        turn0Res.errors.some(
          (e) => e.includes('Entity overlap') && e.includes('collides with player'),
        ),
        `Expected Turn-0 player overlap error, got: ${turn0Res.errors.join(' | ')}`,
      ).toBe(true);
    });
  });

  describe('2. Encounter schema & contextual disengageGraceSteps rejections', () => {
    it('rejects corrupted disengageGraceSteps values (0, negative, >MAX, float, NaN, Infinity, non-number) and denies player overlap forgiveness', () => {
      const invalidValues: readonly unknown[] = [
        0,
        -1,
        -5,
        MAX_DISENGAGE_GRACE_STEPS + 1,
        999,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        '2',
        null,
        true,
      ];

      for (const badVal of invalidValues) {
        const badEnc: EncounterNode = {
          ...makeEncounter({ id: 'enc_bad_grace', pos: { x: 8, y: 6 } }),
          disengageGraceSteps: badVal as number,
        };

        // (a) Off-tile mid-run must reject schema value
        const offTileFloor = buildFloorFromAscii(
          FOUR_ROOM_ROWS,
          { x: 7, y: 6 },
          { x: 12, y: 2 },
          FOUR_ROOM_SPECS,
          { encounters: [badEnc] },
        );
        const offRes = validateDungeonFloor(offTileFloor, {
          allowPlayerOutsideSpawn: true,
        });
        expect(offRes.ok, `Expected badVal=${String(badVal)} to fail`).toBe(false);
        expect(
          offRes.errors.some(
            (e) => e.includes('enc_bad_grace') && e.includes('disengageGraceSteps'),
          ),
          `Expected disengageGraceSteps error for badVal=${String(badVal)}, got: ${offRes.errors.join(' | ')}`,
        ).toBe(true);

        // (b) On-tile mid-run must ALSO reject player overlap (never grant pass-through forgiveness for invalid grace!)
        const onTileFloor = buildFloorFromAscii(
          FOUR_ROOM_ROWS,
          { x: 8, y: 6 },
          { x: 12, y: 2 },
          FOUR_ROOM_SPECS,
          { encounters: [badEnc] },
        );
        const onRes = validateDungeonFloor(onTileFloor, {
          allowPlayerOutsideSpawn: true,
        });
        expect(onRes.ok, `Expected on-tile badVal=${String(badVal)} to fail`).toBe(false);
        expect(
          onRes.errors.some(
            (e) => e.includes('Entity overlap') && e.includes('collides with player'),
          ),
          `Expected player overlap rejection for badVal=${String(badVal)}, got: ${onRes.errors.join(' | ')}`,
        ).toBe(true);
      }
    });

    it('rejects boss encounters with disengageGraceSteps > 0 (off-tile and overlapping player)', () => {
      const bossOffTile = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 7, y: 6 },
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          floorIndex: 3,
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: [
            makeEncounter({
              id: 'boss_grace',
              speciesId: 'abyss_maw',
              pos: { x: 13, y: 2 },
              tier: 'boss',
              aiState: 'idle',
              disengageGraceSteps: 2,
            }),
          ],
        },
      );
      const bossOffRes = validateDungeonFloor(bossOffTile, {
        allowPlayerOutsideSpawn: true,
      });
      expect(bossOffRes.ok).toBe(false);
      expect(
        bossOffRes.errors.some(
          (e) => e.includes('boss_grace') && e.includes('disengageGraceSteps'),
        ),
        `Expected boss disengageGraceSteps error, got: ${bossOffRes.errors.join(' | ')}`,
      ).toBe(true);

      const bossOnPlayer: DungeonFloor = {
        ...bossOffTile,
        playerPos: { x: 13, y: 2 },
      };
      const bossOnRes = validateDungeonFloor(bossOnPlayer, {
        allowPlayerOutsideSpawn: true,
      });
      expect(bossOnRes.ok).toBe(false);
      expect(
        bossOnRes.errors.some(
          (e) => e.includes('Entity overlap') && e.includes('collides with player'),
        ),
        `Expected boss-vs-player overlap error, got: ${bossOnRes.errors.join(' | ')}`,
      ).toBe(true);
    });

    it('rejects resolved, chasing, and Turn-0 encounters carrying disengageGraceSteps > 0', () => {
      // Resolved encounter with grace > 0
      const resolvedGraceFloor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 7, y: 6 },
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          encounters: [
            makeEncounter({
              id: 'enc_resolved_grace',
              pos: { x: 8, y: 6 },
              resolved: true,
              disengageGraceSteps: 2,
            }),
          ],
        },
      );
      const resolvedRes = validateDungeonFloor(resolvedGraceFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(resolvedRes.ok).toBe(false);
      expect(
        resolvedRes.errors.some(
          (e) => e.includes('enc_resolved_grace') && e.includes('disengageGraceSteps'),
        ),
        `Expected resolved disengageGraceSteps error, got: ${resolvedRes.errors.join(' | ')}`,
      ).toBe(true);

      // Chasing encounter with grace > 0 (off-tile and overlapping player)
      const chasingGraceFloor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 8, y: 6 },
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          encounters: [
            makeEncounter({
              id: 'enc_chasing_grace',
              pos: { x: 8, y: 6 },
              aiState: 'chasing',
              disengageGraceSteps: 2,
            }),
          ],
        },
      );
      const chasingRes = validateDungeonFloor(chasingGraceFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(chasingRes.ok).toBe(false);
      expect(
        chasingRes.errors.some(
          (e) => e.includes('enc_chasing_grace') && e.includes('disengageGraceSteps'),
        ),
        `Expected chasing disengageGraceSteps error, got: ${chasingRes.errors.join(' | ')}`,
      ).toBe(true);
      expect(
        chasingRes.errors.some(
          (e) => e.includes('Entity overlap') && e.includes('collides with player'),
        ),
        `Expected chasing-with-grace player overlap rejection, got: ${chasingRes.errors.join(' | ')}`,
      ).toBe(true);

      // Turn-0 (!allowPlayerOutsideSpawn) with grace > 0 on valid non-boss idle encounter
      const turn0GraceFloor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          encounters: [
            makeEncounter({
              id: 'enc_turn0_grace',
              pos: { x: 8, y: 6 },
              aiState: 'idle',
              disengageGraceSteps: 3,
            }),
          ],
        },
      );
      const turn0Res = validateDungeonFloor(turn0GraceFloor);
      expect(turn0Res.ok).toBe(false);
      expect(
        turn0Res.errors.some(
          (e) => e.includes('enc_turn0_grace') && e.includes('disengageGraceSteps'),
        ),
        `Expected Turn-0 disengageGraceSteps error, got: ${turn0Res.errors.join(' | ')}`,
      ).toBe(true);
    });

    it('reads enc.disengageGraceSteps at most once (single-snapshot TOCTOU safety)', () => {
      let graceReads = 0;
      const encBase = makeEncounter({
        id: 'enc_toctou_grace',
        pos: { x: 8, y: 6 },
        aiState: 'idle',
      });
      const encWithGetter: EncounterNode = { ...encBase };
      Object.defineProperty(encWithGetter, 'disengageGraceSteps', {
        enumerable: true,
        configurable: true,
        get: () => {
          graceReads += 1;
          return graceReads === 1 ? 2 : 999;
        },
      });
      const floor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 8, y: 6 },
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        { encounters: [encWithGetter] },
      );
      const res = validateDungeonFloor(floor, { allowPlayerOutsideSpawn: true });
      expect(res.ok, res.errors.join(' | ')).toBe(true);
      expect(graceReads).toBe(1);
    });
  });

  describe('3. Encounter-to-encounter and encounter-to-POI overlap invariants remain strictly enforced', () => {
    it('rejects two encounters stacked on the same tile even when both have valid disengageGraceSteps > 0', () => {
      const stackedPos: Point = { x: 8, y: 6 };
      const stackedFloor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        stackedPos,
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          encounters: [
            makeEncounter({
              id: 'enc_stack_a',
              pos: stackedPos,
              disengageGraceSteps: 2,
            }),
            makeEncounter({
              id: 'enc_stack_b',
              pos: stackedPos,
              disengageGraceSteps: 3,
            }),
          ],
        },
      );
      const res = validateDungeonFloor(stackedFloor, { allowPlayerOutsideSpawn: true });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) =>
            e.includes('Entity overlap') &&
            e.includes('encounter "enc_stack_b" collides with encounter "enc_stack_a"'),
        ),
        `Expected encounter-vs-encounter overlap error, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
    });

    it('rejects a disengaged encounter overlapping an active shrine/trap while allowing overlap on a spent shrine mid-run', () => {
      const tilePos: Point = { x: 8, y: 6 };

      // Active shrine + disengaged encounter + player -> MUST FAIL (encounter vs active shrine)
      const activeShrineFloor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        tilePos,
        { x: 12, y: 2 },
        SHRINE_ROOM_SPECS,
        {
          shrines: [{ id: 'shrine_active', pos: tilePos, claimed: false }],
          encounters: [
            makeEncounter({
              id: 'enc_on_active_shrine',
              pos: tilePos,
              disengageGraceSteps: 2,
            }),
          ],
        },
      );
      const activeRes = validateDungeonFloor(activeShrineFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(activeRes.ok).toBe(false);
      expect(
        activeRes.errors.some(
          (e) =>
            e.includes('Entity overlap') &&
            e.includes('encounter "enc_on_active_shrine" collides with shrine "shrine_active"'),
        ),
        `Expected encounter-vs-active-shrine overlap error, got: ${activeRes.errors.join(' | ')}`,
      ).toBe(true);

      // Active trap + disengaged encounter + player -> MUST FAIL (active trap vs encounter)
      const activeTrapFloor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        tilePos,
        { x: 12, y: 2 },
        FOUR_ROOM_SPECS,
        {
          traps: [
            {
              id: 'trap_active',
              pos: tilePos,
              kind: 'spike_plate',
              triggered: false,
              disarmed: false,
              visible: true,
            },
          ],
          encounters: [
            makeEncounter({
              id: 'enc_on_active_trap',
              pos: tilePos,
              disengageGraceSteps: 2,
            }),
          ],
        },
      );
      const activeTrapRes = validateDungeonFloor(activeTrapFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(activeTrapRes.ok).toBe(false);
      expect(
        activeTrapRes.errors.some(
          (e) =>
            e.includes('Entity overlap') &&
            e.includes('trap "trap_active" collides with encounter "enc_on_active_trap"'),
        ),
        `Expected encounter-vs-active-trap overlap error, got: ${activeTrapRes.errors.join(' | ')}`,
      ).toBe(true);

      // Spent shrine + disengaged encounter + player -> MUST PASS mid-run
      const spentShrineFloor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        tilePos,
        { x: 12, y: 2 },
        SHRINE_ROOM_SPECS,
        {
          shrines: [{ id: 'shrine_spent', pos: tilePos, claimed: true }],
          encounters: [
            makeEncounter({
              id: 'enc_on_spent_shrine',
              pos: tilePos,
              disengageGraceSteps: 2,
            }),
          ],
        },
      );
      const spentRes = validateDungeonFloor(spentShrineFloor, {
        allowPlayerOutsideSpawn: true,
      });
      expect(spentRes.ok, spentRes.errors.join(' | ')).toBe(true);
    });
  });

  describe('4. Vault guardability 1:1 parity with alertEncountersNear (movement.ts:1145)', () => {
    it('rejects an unopened Vault whose only guard(s) have disengageGraceSteps > 0 with an explicit Unguarded vault error matching alertEncountersNear === []', () => {
      const vaultPos: Point = { x: 2, y: 6 };
      const guardPos: Point = { x: 8, y: 6 };

      // Control baseline: idle non-disengaged guard wakes on alertEncountersNear and passes validation.
      const baselineFloor = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        VAULT_ROOM_SPECS,
        {
          vaults: [{ id: 'vault_guarded', pos: vaultPos, opened: false, alertRadius: 9 }],
          encounters: [makeEncounter({ id: 'enc_vault_guard', pos: guardPos, aiState: 'idle' })],
        },
      );
      expect(alertEncountersNear(baselineFloor, vaultPos, 9).alertedIds).toEqual([
        'enc_vault_guard',
      ]);
      const baselineRes = validateDungeonFloor(baselineFloor);
      expect(baselineRes.ok, baselineRes.errors.join(' | ')).toBe(true);

      // Mutating the sole guard to disengageGraceSteps > 0 (1, 2, 3, and out-of-range 999):
      // alertEncountersNear returns [] AND validateDungeonFloor MUST emit `Unguarded vault`!
      for (const grace of [1, 2, 3, 999]) {
        const disengagedVaultFloor: DungeonFloor = {
          ...baselineFloor,
          encounters: [
            makeEncounter({
              id: 'enc_vault_guard',
              pos: guardPos,
              aiState: 'idle',
              disengageGraceSteps: grace,
            }),
          ],
        };

        expect(
          alertEncountersNear(disengagedVaultFloor, vaultPos, 9).alertedIds,
          `Runtime alertEncountersNear must skip grace=${grace}`,
        ).toEqual([]);

        const defaultVal = validateDungeonFloor(disengagedVaultFloor);
        expect(defaultVal.ok).toBe(false);
        expect(
          defaultVal.errors.some(
            (e) => e.includes('Unguarded vault') && e.includes('vault_guarded'),
          ),
          `Expected Unguarded vault error for grace=${grace}, got: ${defaultVal.errors.join(' | ')}`,
        ).toBe(true);

        const strictVal = validateDungeonFloor(disengagedVaultFloor, {
          requireTrapSafeVaultGuard: true,
        });
        expect(strictVal.ok).toBe(false);
        expect(
          strictVal.errors.some(
            (e) => e.includes('Unguarded vault') && e.includes('vault_guarded'),
          ),
          `Expected strict Unguarded vault error for grace=${grace}, got: ${strictVal.errors.join(' | ')}`,
        ).toBe(true);
      }

      // Adding a second non-disengaged idle guard within alertRadius restores alertability:
      // alertEncountersNear alerts ONLY the second guard, and validator emits ZERO Unguarded vault errors.
      const secondGuardFloor: DungeonFloor = {
        ...baselineFloor,
        encounters: [
          makeEncounter({
            id: 'enc_vault_guard_disengaged',
            pos: guardPos,
            aiState: 'idle',
            disengageGraceSteps: 2,
          }),
          makeEncounter({
            id: 'enc_vault_guard_ready',
            pos: { x: 9, y: 6 },
            aiState: 'idle',
          }),
        ],
      };
      expect(alertEncountersNear(secondGuardFloor, vaultPos, 9).alertedIds).toEqual([
        'enc_vault_guard_ready',
      ]);
      const secondGuardVal = validateDungeonFloor(secondGuardFloor);
      expect(secondGuardVal.ok).toBe(false); // still rejects Turn-0 grace on enc_vault_guard_disengaged
      expect(
        secondGuardVal.errors.some((e) => e.includes('Unguarded vault')),
        `Must NOT report Unguarded vault when enc_vault_guard_ready is alertable, got: ${secondGuardVal.errors.join(' | ')}`,
      ).toBe(false);

      // Mid-run (allowPlayerOutsideSpawn: true): a player who legitimately fled the Vault's guard
      // before opening the Vault produces a valid mid-run floor snapshot.
      const midRunFledVaultGuard = buildFloorFromAscii(
        FOUR_ROOM_ROWS,
        { x: 7, y: 6 },
        { x: 12, y: 2 },
        VAULT_ROOM_SPECS,
        {
          vaults: [{ id: 'vault_guarded', pos: vaultPos, opened: false, alertRadius: 9 }],
          encounters: [
            makeEncounter({
              id: 'enc_vault_guard',
              pos: guardPos,
              aiState: 'idle',
              disengageGraceSteps: 2,
            }),
          ],
        },
      );
      const midRunVal = validateDungeonFloor(midRunFledVaultGuard, {
        allowPlayerOutsideSpawn: true,
      });
      expect(midRunVal.ok, midRunVal.errors.join(' | ')).toBe(true);
    });
  });
});
