import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  findPath,
  generateDungeonFloor,
  markVaultOpened,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type Room,
  type TileKind,
} from '../src/sim/dungeon';
import {
  computeSoleVaultGuardRoomIdsFromState,
  countStep10InRoomVaultSentinels,
  hasAlertableInRoomVaultGuard,
  isAlertableInRoomVaultGuard,
  isBetterInRoomVaultNudgeDest,
  isDownstreamInRoomVaultGuard,
  type DownstreamVaultGuardContext,
} from '../src/sim/dungeon/generator';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

const VAULT_ALERT_RADIUS = 9;
const VAULT_ALERT_WALK_SLACK = 4;

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function pointInRoom(
  p: Point,
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  return (
    p.x >= room.x &&
    p.x < room.x + room.width &&
    p.y >= room.y &&
    p.y < room.y + room.height
  );
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'wild_corrode_01',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    resolved: overrides.resolved ?? false,
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
  };
}

function makeElongatedVaultFloor(
  roomWidth: number,
  roomHeight: number,
  vaultPos: Point,
  guardPos: Point,
  alertRadius: number,
): DungeonFloor {
  const width = roomWidth + 2;
  const height = roomHeight + 2;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (let y = 1; y <= roomHeight; y += 1) {
    for (let x = 1; x <= roomWidth; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const room: Room = {
    id: 0,
    x: 1,
    y: 1,
    width: roomWidth,
    height: roomHeight,
    center: {
      x: 1 + Math.floor(roomWidth / 2),
      y: 1 + Math.floor(roomHeight / 2),
    },
    kind: 'vault',
  };
  return {
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    width,
    height,
    tiles,
    rooms: [room],
    playerPos: vaultPos,
    stairsPos: { x: 1, y: roomHeight },
    encounters: [makeEncounter({ id: 'guard_0', pos: guardPos })],
    shrines: [],
    vaults: [{ id: 'vault_f2_0', pos: vaultPos, opened: false, alertRadius }],
    explored: new Array<boolean>(total).fill(true),
    visible: new Array<boolean>(total).fill(true),
    visionRadius: 5,
  };
}

describe('[WORLD-AUD-4.6][P1] Compact 2F Vault Nudge alertRank Priority & hasPostInRoom Alertability Check', () => {
  describe('1. planInRoomEncounterNudges comparator (isBetterInRoomVaultNudgeDest)', () => {
    it('strictly ranks alertRank ahead of doorRank and otherRank on elongated 10x5 / 4x9 rooms', () => {
      // Elongated 10x5 room (max span 13 > 9):
      // Candidate A: doorway tile adjacent to another encounter, but alertable (vaultDist = 8 <= 9, alertRank = 0)
      // Candidate B: clean isolated far corner beyond alertRadius (vaultDist = 13 > 9, alertRank = 1)
      expect(
        isBetterInRoomVaultNudgeDest(
          0, 1, 1, 8, 2, // cand: alertable, doorway, adjacent to other, closer to vault/player
          1, 0, 0, 13, 10, // best: non-alertable, non-doorway, isolated, farther
        ),
        'alertRank=0 (doorway+adjacent) must strictly outrank alertRank=1 (clean far corner)',
      ).toBe(true);

      expect(
        isBetterInRoomVaultNudgeDest(
          1, 0, 0, 13, 10, // cand: non-alertable clean far corner
          0, 1, 1, 8, 2, // best: alertable doorway+adjacent
        ),
        'alertRank=1 (clean far corner) must never beat alertRank=0 (doorway+adjacent)',
      ).toBe(false);

      // Doorway-only vs non-doorway out-of-radius (4x9 room: vaultDist=9 vs vaultDist=11)
      expect(
        isBetterInRoomVaultNudgeDest(0, 1, 0, 9, 4, 1, 0, 0, 11, 8),
        'alertRank=0 doorway at dist=9 must beat alertRank=1 non-doorway at dist=11',
      ).toBe(true);
      expect(
        isBetterInRoomVaultNudgeDest(1, 0, 0, 11, 8, 0, 1, 0, 9, 4),
        'alertRank=1 non-doorway at dist=11 must not beat alertRank=0 doorway at dist=9',
      ).toBe(false);

      // Other-encounter-adjacent vs isolated out-of-radius (vaultDist=7 vs vaultDist=10)
      expect(
        isBetterInRoomVaultNudgeDest(0, 0, 1, 7, 3, 1, 0, 0, 10, 9),
        'alertRank=0 other-adjacent at dist=7 must beat alertRank=1 isolated at dist=10',
      ).toBe(true);
      expect(
        isBetterInRoomVaultNudgeDest(1, 0, 0, 10, 9, 0, 0, 1, 7, 3),
        'alertRank=1 isolated at dist=10 must not beat alertRank=0 other-adjacent at dist=7',
      ).toBe(false);
    });

    it('matches exact lexicographic ordering (alertRank ASC, doorRank ASC, otherRank ASC, vaultDist DESC, playerDist DESC) across all combinations', () => {
      interface State {
        readonly alertRank: number;
        readonly doorRank: number;
        readonly otherRank: number;
        readonly vaultDist: number;
        readonly playerDist: number;
      }
      const states: State[] = [];
      for (const alertRank of [0, 1]) {
        for (const doorRank of [0, 1]) {
          for (const otherRank of [0, 1]) {
            const vaultDists = alertRank === 0 ? [2, 8, 9] : [10, 11, 13];
            for (const vaultDist of vaultDists) {
              for (const playerDist of [2, 6]) {
                states.push({ alertRank, doorRank, otherRank, vaultDist, playerDist });
              }
            }
          }
        }
      }

      const expectedBetter = (c: State, b: State): boolean => {
        if (c.alertRank !== b.alertRank) return c.alertRank < b.alertRank;
        if (c.doorRank !== b.doorRank) return c.doorRank < b.doorRank;
        if (c.otherRank !== b.otherRank) return c.otherRank < b.otherRank;
        if (c.vaultDist !== b.vaultDist) return c.vaultDist > b.vaultDist;
        return c.playerDist > b.playerDist;
      };

      let checkedPairs = 0;
      for (const cand of states) {
        for (const best of states) {
          checkedPairs += 1;
          expect(
            isBetterInRoomVaultNudgeDest(
              cand.alertRank,
              cand.doorRank,
              cand.otherRank,
              cand.vaultDist,
              cand.playerDist,
              best.alertRank,
              best.doorRank,
              best.otherRank,
              best.vaultDist,
              best.playerDist,
            ),
            `cand=${JSON.stringify(cand)} vs best=${JSON.stringify(best)}`,
          ).toBe(expectedBetter(cand, best));
        }
      }
      expect(checkedPairs).toBe(states.length * states.length);
    });
  });

  describe('2. hasPostInRoom alertability predicate (hasAlertableInRoomVaultGuard)', () => {
    const elongated10x5Room: Pick<Room, 'x' | 'y' | 'width' | 'height'> = {
      x: 1,
      y: 1,
      width: 10,
      height: 5,
    };
    const vaultCorner: Point = { x: 1, y: 1 };

    it('returns false when the sole in-room guard sits beyond vaultAlertRadius (manhattan >= 10) so radius expansion runs', () => {
      // Opposite corner of 10x5 room: (10, 5), manhattan = 9 + 4 = 13 > 9.
      const farCornerPos: Point = { x: 10, y: 5 };
      const dist10Pos: Point = { x: 9, y: 3 }; // |9-1| + |3-1| = 10 > 9
      const dist9Pos: Point = { x: 8, y: 3 }; // |8-1| + |3-1| = 9 <= 9

      const farEnc = makeEncounter({ id: 'enc_far', pos: farCornerPos });
      const dist10Enc = makeEncounter({ id: 'enc_10', pos: dist10Pos });
      const dist9Enc = makeEncounter({ id: 'enc_9', pos: dist9Pos });

      expect(
        hasAlertableInRoomVaultGuard(
          [farEnc],
          (i) => (i === 0 ? farEnc.pos : undefined),
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        'in-room guard at manhattan=13 (> 9) is NOT alertable at radius 9',
      ).toBe(false);

      expect(
        hasAlertableInRoomVaultGuard(
          [dist10Enc],
          (i) => (i === 0 ? dist10Enc.pos : undefined),
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        'in-room guard at manhattan=10 (> 9) is NOT alertable at radius 9',
      ).toBe(false);

      expect(
        hasAlertableInRoomVaultGuard(
          [dist9Enc],
          (i) => (i === 0 ? dist9Enc.pos : undefined),
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        'in-room guard at manhattan=9 (=== 9) IS alertable at radius 9',
      ).toBe(true);

      // Confirm runtime alertEncountersNear parity: at radius 9 the far-corner guard alerts 0 (freebie!),
      // whereas expanding alertRadius to manhattan=13 alerts the guard.
      const unexpandedFloor = makeElongatedVaultFloor(10, 5, vaultCorner, farCornerPos, 9);
      const unexpandedOpened = markVaultOpened(unexpandedFloor, 'vault_f2_0');
      expect(
        alertEncountersNear(unexpandedOpened, vaultCorner, 9).alertedIds,
      ).toEqual([]);

      const expandedFloor = makeElongatedVaultFloor(10, 5, vaultCorner, farCornerPos, 13);
      const expandedOpened = markVaultOpened(expandedFloor, 'vault_f2_0');
      expect(
        alertEncountersNear(expandedOpened, vaultCorner, 13).alertedIds,
      ).toEqual(['guard_0']);
    });

    it('ignores resolved, boss, and non-idle in-room encounters and honors post-nudge coordinates', () => {
      const closePos: Point = { x: 4, y: 2 }; // manhattan = 4 <= 9
      const farPos: Point = { x: 10, y: 5 }; // manhattan = 13 > 9

      const bossEnc = makeEncounter({ id: 'boss_0', pos: closePos, tier: 'boss' });
      const chasingEnc = makeEncounter({ id: 'chase_0', pos: closePos, aiState: 'chasing' });
      const resolvedEnc = makeEncounter({ id: 'res_0', pos: closePos, resolved: true });
      const idleEnc = makeEncounter({ id: 'idle_0', pos: closePos, aiState: 'idle' });

      expect(
        hasAlertableInRoomVaultGuard(
          [bossEnc, chasingEnc, resolvedEnc],
          (i) => [bossEnc, chasingEnc, resolvedEnc][i]?.pos,
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        'boss, chasing, and resolved in-room encounters are not alertable Vault guards',
      ).toBe(false);

      // Post-nudge override: pre-nudge enc.pos is at manhattan=4, but post-nudge pushed it to manhattan=13.
      expect(
        hasAlertableInRoomVaultGuard(
          [idleEnc],
          () => farPos,
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        'post-nudge coordinate outside alertRadius must evaluate false even if pre-nudge pos was close',
      ).toBe(false);

      // Post-nudge override: pre-nudge enc.pos is at manhattan=13, but post-nudge pulled it to manhattan=4.
      const farIdleEnc = makeEncounter({ id: 'idle_far', pos: farPos, aiState: 'idle' });
      expect(
        hasAlertableInRoomVaultGuard(
          [farIdleEnc],
          () => closePos,
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        'post-nudge coordinate inside alertRadius must evaluate true',
      ).toBe(true);
    });

    it('rejects encounters outside the Vault room even within alertRadius and handles mixed multi-guard rooms', () => {
      // Encounter outside room (x=0, y=1) is only manhattan=1 from vaultCorner (1,1),
      // yet MUST return false for an in-room guard check.
      const outsidePos: Point = { x: 0, y: 1 };
      expect(pointInRoom(outsidePos, elongated10x5Room)).toBe(false);
      expect(manhattan(outsidePos, vaultCorner)).toBe(1);

      const outsideEnc = makeEncounter({ id: 'enc_outside', pos: outsidePos });
      expect(
        hasAlertableInRoomVaultGuard(
          [outsideEnc],
          (i) => (i === 0 ? outsideEnc.pos : undefined),
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        'encounter outside room at manhattan<=9 must NOT count as an in-room Vault guard',
      ).toBe(false);

      // Multiple in-room encounters: one out-of-radius (dist=13 > 9) + one in-radius (dist=4 <= 9).
      const farInRoomEnc = makeEncounter({ id: 'enc_far_13', pos: { x: 10, y: 5 } });
      const closeInRoomEnc = makeEncounter({ id: 'enc_close_4', pos: { x: 4, y: 2 } });
      expect(manhattan(farInRoomEnc.pos, vaultCorner)).toBe(13);
      expect(manhattan(closeInRoomEnc.pos, vaultCorner)).toBe(4);

      const farThenClose = [farInRoomEnc, closeInRoomEnc];
      expect(
        hasAlertableInRoomVaultGuard(
          farThenClose,
          (i) => farThenClose[i]?.pos,
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        '[out-of-radius dist=13, in-radius dist=4] must return true',
      ).toBe(true);

      const closeThenFar = [closeInRoomEnc, farInRoomEnc];
      expect(
        hasAlertableInRoomVaultGuard(
          closeThenFar,
          (i) => closeThenFar[i]?.pos,
          elongated10x5Room,
          vaultCorner,
          VAULT_ALERT_RADIUS,
        ),
        '[in-radius dist=4, out-of-radius dist=13] must return true',
      ).toBe(true);

      // Single-encounter predicate parity
      const vaultRef = { pos: vaultCorner, alertRadius: VAULT_ALERT_RADIUS };
      expect(
        isAlertableInRoomVaultGuard(outsideEnc, outsideEnc.pos, elongated10x5Room, vaultRef),
      ).toBe(false);
      expect(
        isAlertableInRoomVaultGuard(farInRoomEnc, farInRoomEnc.pos, elongated10x5Room, vaultRef),
      ).toBe(false);
      expect(
        isAlertableInRoomVaultGuard(closeInRoomEnc, closeInRoomEnc.pos, elongated10x5Room, vaultRef),
      ).toBe(true);
    });
  });

  describe('2b. Downstream Steps 9.5 / 9.6 / 10 in-room Vault guard alertRadius consistency', () => {
    const vaultRoom10x5: Room = {
      id: 0,
      x: 1,
      y: 1,
      width: 10,
      height: 5,
      center: { x: 6, y: 3 },
      kind: 'vault',
    };
    const extGuardRoom: Room = {
      id: 1,
      x: 1,
      y: 7,
      width: 4,
      height: 4,
      center: { x: 3, y: 9 },
      kind: 'normal',
    };
    const vault = { pos: { x: 1, y: 1 }, alertRadius: VAULT_ALERT_RADIUS };

    it('rejects out-of-radius, boss, chasing, resolved, and out-of-room encounters in profiled Steps 9.5/9.6 isDownstreamInRoomVaultGuard while preserving legacy parity', () => {
      const dist10Enc = makeEncounter({ id: 'in_room_dist10', pos: { x: 9, y: 3 } }); // |9-1|+|3-1| = 10 > 9
      const dist13Enc = makeEncounter({ id: 'in_room_dist13', pos: { x: 10, y: 5 } }); // 13 > 9
      const dist9Enc = makeEncounter({ id: 'in_room_dist9', pos: { x: 8, y: 3 } }); // 9 <= 9
      const bossClose = makeEncounter({ id: 'in_room_boss', pos: { x: 3, y: 2 }, tier: 'boss' });
      const chasingClose = makeEncounter({ id: 'in_room_chasing', pos: { x: 3, y: 2 }, aiState: 'chasing' });
      const resolvedClose = makeEncounter({ id: 'in_room_resolved', pos: { x: 3, y: 2 }, resolved: true });
      const outsideClose = makeEncounter({ id: 'outside_dist1', pos: { x: 0, y: 1 } });

      // Profiled (`profile !== null`): strict alertRadius + non-boss + idle + in-room
      expect(
        isDownstreamInRoomVaultGuard(dist10Enc, dist10Enc.pos, vaultRoom10x5, vault, true),
        'profiled: in-room encounter at dist=10 (> 9) must NOT count as Vault guard',
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(dist13Enc, dist13Enc.pos, vaultRoom10x5, vault, true),
        'profiled: in-room encounter at dist=13 (> 9) must NOT count as Vault guard',
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(bossClose, bossClose.pos, vaultRoom10x5, vault, true),
        'profiled: in-room boss must NOT count as Vault guard',
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(chasingClose, chasingClose.pos, vaultRoom10x5, vault, true),
        'profiled: in-room non-idle encounter must NOT count as Vault guard',
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(resolvedClose, resolvedClose.pos, vaultRoom10x5, vault, true),
        'profiled: resolved in-room encounter must NOT count as Vault guard',
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(outsideClose, outsideClose.pos, vaultRoom10x5, vault, true),
        'profiled: outside-room encounter must NOT count as in-room Vault guard',
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(dist9Enc, dist9Enc.pos, vaultRoom10x5, vault, true),
        'profiled: in-room idle non-boss encounter at exact dist=9 (=== alertRadius) IS alertable',
      ).toBe(true);

      // Legacy (`profile === null`): preserves exact pre-profile `!resolved && pointInRoom`
      expect(
        isDownstreamInRoomVaultGuard(dist10Enc, dist10Enc.pos, vaultRoom10x5, vault, false),
        'legacy: preserves pre-profile !resolved && pointInRoom parity',
      ).toBe(true);
      expect(
        isDownstreamInRoomVaultGuard(resolvedClose, resolvedClose.pos, vaultRoom10x5, vault, false),
      ).toBe(false);
      expect(
        isDownstreamInRoomVaultGuard(outsideClose, outsideClose.pos, vaultRoom10x5, vault, false),
      ).toBe(false);
    });

    it('protects sole external Vault guard room in computeSoleVaultGuardRoomIdsFromState when an in-room encounter sits beyond alertRadius', () => {
      const gridWidth = 14;
      const gridHeight = 14;
      const distFromVault = new Int32Array(gridWidth * gridHeight).fill(-1);
      distFromVault[vault.pos.y * gridWidth + vault.pos.x] = 0;
      const extPos: Point = { x: 1, y: 7 }; // manhattan = 6 <= 9, inside extGuardRoom
      distFromVault[extPos.y * gridWidth + extPos.x] = 6;
      distFromVault[3 * gridWidth + 8] = 9; // inRadiusInRoom at { x: 8, y: 3 }

      const ctx: DownstreamVaultGuardContext = {
        vault,
        vaultRoom: vaultRoom10x5,
        distFromVault,
        maxWalkDist: VAULT_ALERT_RADIUS + VAULT_ALERT_WALK_SLACK,
      };
      const rooms: readonly Room[] = [vaultRoom10x5, extGuardRoom];
      const extGuard = makeEncounter({ id: 'ext_sole', pos: extPos });
      const outOfRadiusInRoom = makeEncounter({ id: 'in_room_dist10', pos: { x: 9, y: 3 } }); // dist = 10 > 9
      const bossInRoom = makeEncounter({ id: 'in_room_boss', pos: { x: 3, y: 2 }, tier: 'boss' });
      const chasingInRoom = makeEncounter({ id: 'in_room_chasing', pos: { x: 3, y: 2 }, aiState: 'chasing' });
      const inRadiusInRoom = makeEncounter({ id: 'in_room_dist9', pos: { x: 8, y: 3 } }); // dist = 9 <= 9

      // Out-of-radius in-room encounter must NOT trick Steps 9.5/9.6 into unprotecting extGuardRoom!
      expect(
        [...computeSoleVaultGuardRoomIdsFromState([ctx], [outOfRadiusInRoom, extGuard], rooms, gridWidth, true)],
        'profiled: out-of-radius in-room encounter (dist=10 > 9) must keep extGuardRoom protected',
      ).toEqual([extGuardRoom.id]);

      expect(
        [...computeSoleVaultGuardRoomIdsFromState([ctx], [bossInRoom, extGuard], rooms, gridWidth, true)],
        'profiled: in-room boss must keep extGuardRoom protected',
      ).toEqual([extGuardRoom.id]);

      expect(
        [...computeSoleVaultGuardRoomIdsFromState([ctx], [chasingInRoom, extGuard], rooms, gridWidth, true)],
        'profiled: in-room chasing encounter must keep extGuardRoom protected',
      ).toEqual([extGuardRoom.id]);

      // Once an alertable in-room guard sits within alertRadius (dist=9 <= 9), extGuardRoom is no longer sole guard.
      expect(
        [...computeSoleVaultGuardRoomIdsFromState([ctx], [inRadiusInRoom, extGuard], rooms, gridWidth, true)],
        'profiled: alertable in-room guard (dist=9 <= 9) removes sole-guard lock on extGuardRoom',
      ).toEqual([]);

      // Legacy parity (`profiled=false`): preserves pre-profile behavior.
      expect(
        [...computeSoleVaultGuardRoomIdsFromState([ctx], [outOfRadiusInRoom, extGuard], rooms, gridWidth, false)],
      ).toEqual([]);
    });

    it('excludes out-of-radius and non-idle in-room encounters from Step 10 countStep10InRoomVaultSentinels', () => {
      const dist10Idle = makeEncounter({ id: 's10_dist10', pos: { x: 9, y: 3 } }); // dist = 10 > 9
      const dist13Idle = makeEncounter({ id: 's10_dist13', pos: { x: 10, y: 5 } }); // dist = 13 > 9
      const chasingClose = makeEncounter({ id: 's10_chasing', pos: { x: 3, y: 2 }, aiState: 'chasing' }); // dist = 3
      const bossClose = makeEncounter({ id: 's10_boss', pos: { x: 2, y: 2 }, tier: 'boss' }); // dist = 2
      const resolvedClose = makeEncounter({ id: 's10_resolved', pos: { x: 2, y: 2 }, resolved: true }); // dist = 2
      const outsideClose = makeEncounter({ id: 's10_outside', pos: { x: 0, y: 1 } }); // outside room, dist = 1
      const inRadiusA = makeEncounter({ id: 's10_ok_4', pos: { x: 4, y: 2 } }); // dist = 4 <= 9
      const inRadiusBoundary = makeEncounter({ id: 's10_ok_9', pos: { x: 8, y: 3 } }); // dist = 9 <= 9

      expect(
        countStep10InRoomVaultSentinels([dist10Idle], vaultRoom10x5, vault),
        'Step 10 inRoomSentinels must be 0 when sole in-room encounter is at dist=10 (> 9)',
      ).toBe(0);
      expect(
        countStep10InRoomVaultSentinels([dist13Idle], vaultRoom10x5, vault),
        'Step 10 inRoomSentinels must be 0 when sole in-room encounter is at dist=13 (> 9)',
      ).toBe(0);
      expect(
        countStep10InRoomVaultSentinels([chasingClose], vaultRoom10x5, vault),
        'Step 10 inRoomSentinels must be 0 when sole in-room encounter is non-idle',
      ).toBe(0);
      expect(
        countStep10InRoomVaultSentinels([bossClose, resolvedClose, outsideClose], vaultRoom10x5, vault),
        'Step 10 inRoomSentinels must ignore boss, resolved, and outside-room encounters',
      ).toBe(0);
      expect(
        countStep10InRoomVaultSentinels(
          [dist10Idle, dist13Idle, chasingClose, bossClose, resolvedClose, outsideClose, inRadiusA, inRadiusBoundary],
          vaultRoom10x5,
          vault,
        ),
        'Step 10 inRoomSentinels must count only the 2 alertable idle non-boss in-room sentinels within alertRadius',
      ).toBe(2);
      expect(countStep10InRoomVaultSentinels([inRadiusA], undefined, vault)).toBe(0);
    });
  });

  describe('3. Compact 2F cloister end-to-end sweep (600+ floors, 0 freebie Vaults, 0 RNG drift)', () => {
    it('keeps every in-room & nudged Vault guard within vault.alertRadius and alerts >= 1 obstacle-safe guard on concrete nudge / elongated 4x9 seeds and 600+ compact 2F floors', () => {
      const concreteCases: readonly {
        readonly label: string;
        readonly seed: number;
        readonly cfg: DungeonConfig;
        readonly expectElongated?: boolean;
      }[] = [
        // Concrete compact 2F pure Step 9 in-room nudge seeds
        {
          label: '22x16 tr=5 F2 sanc+vault s=9',
          seed: 9,
          cfg: { width: 22, height: 16, floorIndex: 2, targetRooms: 5, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '22x16 tr=5 F2 sanc+vault s=29',
          seed: 29,
          cfg: { width: 22, height: 16, floorIndex: 2, targetRooms: 5, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '22x16 tr=5 F2 sanc+vault s=37',
          seed: 37,
          cfg: { width: 22, height: 16, floorIndex: 2, targetRooms: 5, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        {
          label: '22x16 tr=5 F2 sanc+vault s=649',
          seed: 649,
          cfg: { width: 22, height: 16, floorIndex: 2, targetRooms: 5, useFloorProfile: true, includeSanctuary: true, includeVault: true },
        },
        // Concrete compact 2F elongated 4x9 Vault room seeds (max span 11 > 9)
        {
          label: '22x18 F2 ALL_SIX 4x9 s=5118',
          seed: 5118,
          cfg: { width: 22, height: 18, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
          expectElongated: true,
        },
        {
          label: '24x16 F2 ALL_SIX 4x9 s=1051',
          seed: 1051,
          cfg: { width: 24, height: 16, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
          expectElongated: true,
        },
        {
          label: '24x16 F2 ALL_SIX 4x9 s=4185',
          seed: 4185,
          cfg: { width: 24, height: 16, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
          expectElongated: true,
        },
        {
          label: '24x18 F2 ALL_SIX 4x9 s=175312',
          seed: 175312,
          cfg: { width: 24, height: 18, floorIndex: 2, useFloorProfile: true, ...ALL_SIX_FLAGS },
          expectElongated: true,
        },
      ];

      for (const tc of concreteCases) {
        const rngWith = createRngCursor(createRngState(tc.seed));
        const rngWithout = createRngCursor(createRngState(tc.seed));
        const floor = generateDungeonFloor(rngWith, tc.cfg);
        const withoutVault = generateDungeonFloor(rngWithout, {
          ...tc.cfg,
          includeVault: false,
        });
        expect(rngWith.nextFloat(), `${tc.label}: zero RNG drift`).toBe(
          rngWithout.nextFloat(),
        );
        expect(withoutVault.vaults).toBeUndefined();

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join(' | ')}`).toBe(true);

        const vault = floor.vaults?.[0];
        expect(vault, `${tc.label}: vault placed`).toBeDefined();
        if (vault === undefined) continue;

        const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
        expect(room, `${tc.label}: vault inside room`).toBeDefined();
        if (room !== undefined) {
          if (tc.expectElongated === true) {
            const span = room.width - 1 + (room.height - 1);
            expect(
              span,
              `${tc.label}: expected elongated Vault room span >= 10 (got ${room.width}x${room.height})`,
            ).toBeGreaterThanOrEqual(10);
          }
          for (const enc of floor.encounters) {
            if (enc.resolved || enc.tier === 'boss' || !pointInRoom(enc.pos, room)) {
              continue;
            }
            expect(
              manhattan(enc.pos, vault.pos),
              `${tc.label}: in-room guard ${enc.id} within alertRadius=${vault.alertRadius}`,
            ).toBeLessThanOrEqual(vault.alertRadius);
          }
        }

        const opened: DungeonFloor = {
          ...markVaultOpened(floor, vault.id),
          playerPos: vault.pos,
        };
        const alerted = alertEncountersNear(opened, vault.pos, vault.alertRadius);
        expect(
          alerted.alertedIds.length,
          `${tc.label}: opening vault must alert >= 1 guard (0 freebies)`,
        ).toBeGreaterThanOrEqual(1);
      }

      // 640-floor compact 2F sweep across 24x18, 22x16, 20x14, 18x14
      // covering ALL_SIX_FLAGS, includeSanctuary+includeVault, includeVault-only, and targetRooms=5.
      const sweepBatches: readonly {
        readonly width: number;
        readonly height: number;
        readonly flags: DungeonConfig;
        readonly count: number;
        readonly seedStride: number;
      }[] = [
        { width: 24, height: 18, flags: ALL_SIX_FLAGS, count: 120, seedStride: 137 },
        { width: 24, height: 18, flags: { includeSanctuary: true, includeVault: true }, count: 80, seedStride: 191 },
        { width: 24, height: 18, flags: { includeVault: true, targetRooms: 5 }, count: 80, seedStride: 211 },
        { width: 22, height: 16, flags: ALL_SIX_FLAGS, count: 120, seedStride: 149 },
        { width: 22, height: 16, flags: { includeSanctuary: true, includeVault: true, targetRooms: 5 }, count: 60, seedStride: 157 },
        { width: 20, height: 14, flags: ALL_SIX_FLAGS, count: 90, seedStride: 163 },
        { width: 18, height: 14, flags: ALL_SIX_FLAGS, count: 90, seedStride: 173 },
      ];

      let checkedVaults = 0;
      let elongatedRoomsSeen = 0;
      const failures: string[] = [];

      for (const batch of sweepBatches) {
        for (let i = 1; i <= batch.count; i += 1) {
          const seed = i * batch.seedStride + batch.width * 17 + batch.height * 7;
          const cfg: DungeonConfig = {
            width: batch.width,
            height: batch.height,
            floorIndex: 2,
            useFloorProfile: true,
            ...batch.flags,
          };
          const rng = createRngCursor(createRngState(seed));
          const floor = generateDungeonFloor(rng, cfg);
          const label = `${batch.width}x${batch.height} F2 s=${seed}`;

          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            failures.push(`${label} VALIDATION: ${val.errors.join(' | ')}`);
            continue;
          }

          const vault = floor.vaults?.[0];
          if (vault === undefined) continue;
          checkedVaults += 1;

          const room = floor.rooms.find((r) => pointInRoom(vault.pos, r));
          if (room !== undefined) {
            const span = room.width - 1 + (room.height - 1);
            if (span >= 10) {
              elongatedRoomsSeen += 1;
            }
            for (const enc of floor.encounters) {
              if (enc.resolved || enc.tier === 'boss' || !pointInRoom(enc.pos, room)) {
                continue;
              }
              const dist = manhattan(enc.pos, vault.pos);
              if (dist > vault.alertRadius) {
                failures.push(
                  `${label} OUT-OF-RADIUS IN-ROOM GUARD ${enc.id} dist=${dist} > alertRadius=${vault.alertRadius} room=${room.width}x${room.height}`,
                );
              }
            }
          }

          const opened: DungeonFloor = {
            ...markVaultOpened(floor, vault.id),
            playerPos: vault.pos,
          };
          const alertRes = alertEncountersNear(opened, vault.pos, vault.alertRadius);
          if (alertRes.alertedIds.length === 0) {
            failures.push(
              `${label} FREEBIE VAULT r=${vault.alertRadius} pos=(${vault.pos.x},${vault.pos.y})`,
            );
            continue;
          }

          const maxWalk = vault.alertRadius + VAULT_ALERT_WALK_SLACK;
          let hasObstacleSafeSentinel = false;
          for (const encId of alertRes.alertedIds) {
            const enc = opened.encounters.find((e) => e.id === encId);
            if (enc === undefined) continue;
            const path = findPath(opened, enc.pos, vault.pos, {
              avoidTraps: true,
              avoidStaticPois: true,
            });
            const walkDist = path !== null ? path.length - 1 : -1;
            if (walkDist >= 0 && walkDist <= maxWalk) {
              hasObstacleSafeSentinel = true;
            } else {
              failures.push(
                `${label} UNREACHABLE ALERT ${encId} walkDist=${walkDist} > maxWalk=${maxWalk}`,
              );
            }
          }
          if (!hasObstacleSafeSentinel) {
            failures.push(`${label} NO OBSTACLE-SAFE SENTINEL`);
          }
        }
      }

      expect(checkedVaults).toBeGreaterThanOrEqual(600);
      expect(elongatedRoomsSeen).toBeGreaterThan(0);
      expect(
        failures,
        `Found ${failures.length} compact 2F Vault guard violations (first 10):\n${failures.slice(0, 10).join('\n')}`,
      ).toEqual([]);
    }, 20_000);
  });

  describe('4. Legacy useFloorProfile: false zero-drift parity (LEGACY_HASH_50)', () => {
    it('keeps Bucket B (50 legacy 44x28 all-6-features floors) 100% bit-identical with zero extra RNG', () => {
      const hasher = createHash('sha256');
      for (let f = 1; f <= 5; f += 1) {
        for (let s = 1; s <= 10; s += 1) {
          const seed = s * 1009 + f * 13 + 7;
          const rng: DungeonRng = createRngCursor(createRngState(seed));
          const floor = generateDungeonFloor(rng, {
            width: 44,
            height: 28,
            floorIndex: f,
            useFloorProfile: false,
            ...ALL_SIX_FLAGS,
          });
          const postRng = [rng.nextInt(0, 1_000_000), rng.nextFloat()];
          hasher.update(`44x28_leg_F${f}_s${seed}`);
          hasher.update(':');
          hasher.update(JSON.stringify({ floor, postRng }));
          hasher.update('\n');

          const val = validateDungeonFloor(floor);
          expect(val.errors).toEqual([]);
        }
      }
      expect(hasher.digest('hex')).toBe(
        '3cc3edf531253199d8eb997efe35b4bf583269ed5a92c8af112fcbe73253b908',
      );
    });
  });
});
