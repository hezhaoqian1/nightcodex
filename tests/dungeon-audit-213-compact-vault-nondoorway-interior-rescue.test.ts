import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  generateDungeonFloor,
  markVaultOpened,
  validateDungeonFloor,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type Room,
  type SanctuaryNode,
  type TileKind,
} from '../src/sim/dungeon';
import {
  collectCompactVaultInteriorCandidates,
  evaluateCompactVaultInteriorGuardability,
  selectGuardedCompactVaultInteriorMove,
  type CompactVaultInteriorCandidate,
  type PlannedEncounterRelocationMove,
} from '../src/sim/dungeon/generator';

const VAULT_ALERT_RADIUS = 9;

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function makeSeededRng(seed: number): DungeonRng {
  let state = (seed >>> 0) || 1;
  const nextUint = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextFloat: () => nextUint() / 0x100000000,
    nextInt: (min: number, maxInclusive: number) => {
      if (maxInclusive <= min) return min;
      return min + (nextUint() % (maxInclusive - min + 1));
    },
  };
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

function carveRect(
  tiles: TileKind[],
  width: number,
  x: number,
  y: number,
  w: number,
  h: number,
  kind: TileKind = 'floor',
): void {
  for (let py = y; py < y + h; py += 1) {
    for (let px = x; px < x + w; px += 1) {
      tiles[py * width + px] = kind;
    }
  }
}

function makeRuntimeFloor(params: {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly room: Room;
  readonly sanctuaries?: readonly SanctuaryNode[];
  readonly vaultPos: Point;
  readonly alertRadius: number;
  readonly encounters: readonly EncounterNode[];
  readonly stairsPos?: Point;
}): DungeonFloor {
  const total = params.width * params.height;
  return {
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    width: params.width,
    height: params.height,
    tiles: params.tiles.slice(),
    visible: Array<boolean>(total).fill(true),
    explored: Array<boolean>(total).fill(true),
    visionRadius: 5,
    rooms: [params.room],
    playerPos: params.vaultPos,
    stairsPos: params.stairsPos ?? { x: 1, y: 1 },
    encounters: params.encounters.slice(),
    shrines: [],
    sanctuaries: params.sanctuaries ? params.sanctuaries.slice() : [],
    vaults: [
      {
        id: 'vault_aud_213',
        pos: params.vaultPos,
        opened: false,
        alertRadius: params.alertRadius,
      },
    ],
  };
}

/**
 * 9x7 compact room layout from R21 [WORLD-AUD-21.3]:
 * - 3x3 room: x=3..5, y=2..4 (center=(4,3))
 * - West corridor at (2,3) -> doorway is (3,3); non-doorway interior tiles include (4,2), (4,4), (5,2), (5,3), (5,4).
 */
function buildCompact3x3RoomMap(): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
  readonly room: Room;
  readonly staticPoiMask: Uint8Array;
} {
  const width = 9;
  const height = 7;
  const tiles: TileKind[] = Array<TileKind>(width * height).fill('wall');
  carveRect(tiles, width, 3, 2, 3, 3, 'floor');
  tiles[3 * width + 2] = 'corridor';
  const room: Room = {
    id: 0,
    x: 3,
    y: 2,
    width: 3,
    height: 3,
    center: { x: 4, y: 3 },
    kind: 'vault',
  };
  return {
    width,
    height,
    tiles,
    room,
    staticPoiMask: new Uint8Array(width * height),
  };
}

describe('[WORLD-AUD-21.3][P2] Non-doorway point-blank compact Vault must rescue via interior candidates', () => {
  it('Case 1 (Pass 2 interior nudge): rescues non-doorway point-blank (4,2) by moving to (4,4) and nudging enc_0 -> (4,2) (md=2, wakes enc_0)', () => {
    const m = buildCompact3x3RoomMap();
    const originalPos: Point = { x: 4, y: 2 };
    const altPos: Point = { x: 4, y: 4 };
    const enc0 = makeEncounter({ id: 'enc_0', pos: { x: 4, y: 3 } });
    const encounters: readonly EncounterNode[] = [enc0];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;
    const altPlan: readonly PlannedEncounterRelocationMove[] = [
      { encIndex: 0, dest: originalPos },
    ];

    // Pre-conditions: originalPos (4,2) is md=1 (unguarded 0-alert freebie)
    expect(manhattan(originalPos, enc0.pos)).toBe(1);
    expect(
      evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.room,
        originalPos,
        encounters,
        preNudgeEncPos,
        VAULT_ALERT_RADIUS,
        null,
        m.staticPoiMask,
      ).guarded,
    ).toBe(false);

    const unrescuedFloor = makeRuntimeFloor({
      width: m.width,
      height: m.height,
      tiles: m.tiles,
      room: m.room,
      vaultPos: originalPos,
      alertRadius: VAULT_ALERT_RADIUS,
      encounters,
    });
    expect(
      alertEncountersNear(
        markVaultOpened(unrescuedFloor, 'vault_aud_213'),
        originalPos,
        VAULT_ALERT_RADIUS,
      ).alertedIds,
    ).toEqual([]);

    const altCand: CompactVaultInteriorCandidate = {
      pos: altPos,
      safe: false,
      centerDist: 1,
      encDist: 1,
    };

    const selection = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: true,
      originalIsDoorway: false,
      interiorCandidates: [altCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) => {
        if (targetPos.x === originalPos.x && targetPos.y === originalPos.y) {
          return null;
        }
        if (targetPos.x === altPos.x && targetPos.y === altPos.y) {
          return altPlan;
        }
        return null;
      },
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });

    expect(selection).toEqual({
      pos: altPos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: altPlan,
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });

    // Runtime parity: nudged enc_0 at (4,2) is md=2 from altPos (4,4) and alerts cleanly
    const rescuedEnc: EncounterNode = { ...enc0, pos: originalPos };
    expect(manhattan(altPos, rescuedEnc.pos)).toBe(2);
    const rescuedFloor = makeRuntimeFloor({
      width: m.width,
      height: m.height,
      tiles: m.tiles,
      room: m.room,
      vaultPos: altPos,
      alertRadius: VAULT_ALERT_RADIUS,
      encounters: [rescuedEnc],
    });
    expect(
      alertEncountersNear(
        markVaultOpened(rescuedFloor, 'vault_aud_213'),
        altPos,
        VAULT_ALERT_RADIUS,
      ).alertedIds,
    ).toEqual(['enc_0']);
  });

  it('Case 2 (Pass 1 already-safe interior tile): moves from point-blank (4,2) to already-safe guarded (5,4) with zero nudges when in-place nudge fails', () => {
    const m = buildCompact3x3RoomMap();
    const originalPos: Point = { x: 4, y: 2 };
    const safePos: Point = { x: 5, y: 4 };
    const enc0 = makeEncounter({ id: 'enc_0', pos: { x: 4, y: 3 } });
    const encounters: readonly EncounterNode[] = [enc0];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

    expect(manhattan(safePos, enc0.pos)).toBe(2);

    const safeCand: CompactVaultInteriorCandidate = {
      pos: safePos,
      safe: true,
      centerDist: 2,
      encDist: 2,
    };

    const selection = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: true,
      originalIsDoorway: false,
      interiorCandidates: [safeCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: () => null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });

    expect(selection).toEqual({
      pos: safePos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: [],
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });

    const rescuedFloor = makeRuntimeFloor({
      width: m.width,
      height: m.height,
      tiles: m.tiles,
      room: m.room,
      vaultPos: safePos,
      alertRadius: VAULT_ALERT_RADIUS,
      encounters,
    });
    expect(
      alertEncountersNear(
        markVaultOpened(rescuedFloor, 'vault_aud_213'),
        safePos,
        VAULT_ALERT_RADIUS,
      ).alertedIds,
    ).toEqual(['enc_0']);
  });

  it('Case 3 (Guarded interior preferred over unguarded in-place fallback): does not stop at an unguarded chasing-only in-place nudge when a guarded Pass 1 interior tile exists', () => {
    const width = 10;
    const height = 8;
    const tiles: TileKind[] = Array<TileKind>(width * height).fill('wall');
    carveRect(tiles, width, 2, 2, 5, 4, 'floor');
    tiles[2 * width + 4] = 'wall';
    tiles[4 * width + 4] = 'wall';
    tiles[5 * width + 4] = 'wall';
    const room: Room = {
      id: 0,
      x: 2,
      y: 2,
      width: 5,
      height: 4,
      center: { x: 4, y: 3 },
      kind: 'vault',
    };
    const sanctuary: SanctuaryNode = {
      id: 'sanc_split',
      pos: { x: 4, y: 3 },
      used: false,
    };
    const staticPoiMask = new Uint8Array(width * height);
    staticPoiMask[sanctuary.pos.y * width + sanctuary.pos.x] = 1;

    // West side (x=2..3) has only a chasing encounter (not alertable by Vault -> unguarded)
    // East side (x=5..6) has an idle sentinel at (6,5) reachable from (5,2) (md=4, wd=4 -> guarded)
    const originalPos: Point = { x: 2, y: 2 };
    const chasingEnc = makeEncounter({
      id: 'enc_chasing',
      pos: { x: 2, y: 3 },
      aiState: 'chasing',
    });
    const eastIdleGuard = makeEncounter({
      id: 'enc_east_guard',
      pos: { x: 6, y: 5 },
      aiState: 'idle',
    });
    const encounters: readonly EncounterNode[] = [chasingEnc, eastIdleGuard];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;
    const inPlacePlan: readonly PlannedEncounterRelocationMove[] = [
      { encIndex: 0, dest: { x: 3, y: 5 } },
    ];
    const eastCand: CompactVaultInteriorCandidate = {
      pos: { x: 5, y: 2 },
      safe: true,
      centerDist: 2,
      encDist: 4,
    };

    const selection = selectGuardedCompactVaultInteriorMove({
      tiles,
      width,
      height,
      room,
      originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: true,
      originalIsDoorway: false,
      interiorCandidates: [eastCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) =>
        targetPos.x === originalPos.x && targetPos.y === originalPos.y
          ? inPlacePlan
          : null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: staticPoiMask,
    });

    expect(selection).toEqual({
      pos: eastCand.pos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: [],
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });
  });

  it('Case 4 (Preserves guarded in-place nudge priority): keeps originalPos when in-place nudge already achieves guarded===true', () => {
    const m = buildCompact3x3RoomMap();
    const originalPos: Point = { x: 4, y: 2 };
    const enc0 = makeEncounter({ id: 'enc_0', pos: { x: 4, y: 3 } });
    const encounters: readonly EncounterNode[] = [enc0];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;
    const inPlacePlan: readonly PlannedEncounterRelocationMove[] = [
      { encIndex: 0, dest: { x: 5, y: 4 } },
    ];
    const safeCand: CompactVaultInteriorCandidate = {
      pos: { x: 5, y: 4 },
      safe: true,
      centerDist: 2,
      encDist: 2,
    };

    const selection = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: true,
      originalIsDoorway: false,
      interiorCandidates: [safeCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) =>
        targetPos.x === originalPos.x && targetPos.y === originalPos.y
          ? inPlacePlan
          : null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });

    expect(selection).toEqual({
      pos: originalPos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: inPlacePlan,
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });
  });

  it('Case 5 (No-regression & self-skip defense): rejects unguarded interior candidates when originalPos is externally guarded and ignores stale self-candidate originalPos', () => {
    const width = 10;
    const height = 8;
    const tiles: TileKind[] = Array<TileKind>(width * height).fill('wall');
    carveRect(tiles, width, 2, 2, 4, 4, 'floor');
    tiles[2 * width + 4] = 'wall';
    tiles[4 * width + 4] = 'wall';
    tiles[5 * width + 4] = 'wall';
    tiles[2 * width + 6] = 'corridor';
    tiles[2 * width + 7] = 'corridor';
    tiles[2 * width + 8] = 'corridor';

    const room: Room = {
      id: 0,
      x: 2,
      y: 2,
      width: 4,
      height: 4,
      center: { x: 3, y: 3 },
      kind: 'vault',
    };
    const sanctuary: SanctuaryNode = {
      id: 'sanc_split',
      pos: { x: 4, y: 3 },
      used: false,
    };
    const staticPoiMask = new Uint8Array(width * height);
    staticPoiMask[sanctuary.pos.y * width + sanctuary.pos.x] = 1;

    // originalPos (5,4) is non-doorway (corridor is at (6,2)), point-blank to (5,3)
    // AND externally guarded by (8,2) (md=5, wd=5).
    const originalPos: Point = { x: 5, y: 4 };
    const pointBlankEnc = makeEncounter({ id: 'enc_pb', pos: { x: 5, y: 3 } });
    const extGuard = makeEncounter({ id: 'enc_ext', pos: { x: 8, y: 2 } });
    const encounters: readonly EncounterNode[] = [pointBlankEnc, extGuard];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

    const staleSelfCand: CompactVaultInteriorCandidate = {
      pos: originalPos,
      safe: true,
      centerDist: 3,
      encDist: 1,
    };
    const isolatedCand: CompactVaultInteriorCandidate = {
      pos: { x: 3, y: 3 },
      safe: true,
      centerDist: 0,
      encDist: 2,
    };

    const selection = selectGuardedCompactVaultInteriorMove({
      tiles,
      width,
      height,
      room,
      originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: true,
      originalIsDoorway: false,
      interiorCandidates: [staleSelfCand, isolatedCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: () => null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: staticPoiMask,
    });

    expect(selection).toBeNull();
  });

  it('Case 6 (Pass 3 guarded-only upgrade): upgrades unguarded non-doorway originalPos to a guarded !safe non-doorway tile when Pass 1/2 fail, and rejects unguarded !safe churn', () => {
    const m = buildCompact3x3RoomMap();
    // originalPos (4,2) has md=1 to enc_a (4,3) and md=1 to enc_b (5,2) -> unguarded;
    // altPos (4,4) has md=1 to enc_a (4,3) and md=3 to enc_b (5,2) -> guarded!
    const originalPos: Point = { x: 4, y: 2 };
    const altPos: Point = { x: 4, y: 4 };
    const encA = makeEncounter({ id: 'enc_a', pos: { x: 4, y: 3 } });
    const encB = makeEncounter({ id: 'enc_b', pos: { x: 5, y: 2 } });
    const encounters: readonly EncounterNode[] = [encA, encB];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

    expect(manhattan(originalPos, encA.pos)).toBe(1);
    expect(manhattan(originalPos, encB.pos)).toBe(1);
    expect(manhattan(altPos, encA.pos)).toBe(1);
    expect(manhattan(altPos, encB.pos)).toBe(3);

    const altCand: CompactVaultInteriorCandidate = {
      pos: altPos,
      safe: false,
      centerDist: 1,
      encDist: 1,
    };

    const upgraded = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: true,
      originalIsDoorway: false,
      interiorCandidates: [altCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: () => null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });

    expect(upgraded).toEqual({
      pos: altPos,
      safeFromEnc: false,
      nonDoorway: true,
      nudgePlan: [],
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });

    // Control: when altCand is ALSO unguarded (only encA at (4,3)), do NOT churn to another unguarded !safe tile
    const singleEnc: readonly EncounterNode[] = [encA];
    const noChurn = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: true,
      originalIsDoorway: false,
      interiorCandidates: [altCand],
      encounters: singleEnc,
      preNudgeEncPos: (ei) => singleEnc[ei]?.pos,
      planInRoomEncounterNudges: () => null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });
    expect(noChurn).toBeNull();
  });

  it('Case 7 (Step 9 candidate collector): collects sorted non-doorway interior alternatives excluding originalPos when !originalIsDoorway && !originalSafeFromEnc, supports originalIsDoorway, and returns [] when already safe non-doorway', () => {
    const m = buildCompact3x3RoomMap();
    const originalPos: Point = { x: 4, y: 2 };
    const enc0 = makeEncounter({ id: 'enc_0', pos: { x: 4, y: 3 } });
    const encounters: readonly EncounterNode[] = [enc0];
    const isAdjacentToCorridor = (p: Point): boolean => p.x === 3 && p.y === 3;
    const isFreePreNudge = (x: number, y: number): boolean =>
      !(x === enc0.pos.x && y === enc0.pos.y) && m.tiles[y * m.width + x] === 'floor';

    const cands = collectCompactVaultInteriorCandidates({
      room: m.room,
      originalPos,
      originalIsDoorway: false,
      originalSafeFromEnc: false,
      isFreePreNudge,
      isAdjacentToCorridor,
      encounterCount: encounters.length,
      preNudgeEncPos: (ei) => encounters[ei]?.pos,
    });

    // Must exclude originalPos (4,2), doorway (3,3), and occupied enc_0 (4,3)
    expect(cands.some((c) => c.pos.x === 4 && c.pos.y === 2)).toBe(false);
    expect(cands.some((c) => c.pos.x === 3 && c.pos.y === 3)).toBe(false);
    expect(cands.some((c) => c.pos.x === 4 && c.pos.y === 3)).toBe(false);

    // Remaining 6 free non-doorway tiles in the 3x3 room:
    // safe (encDist=2, centerDist=2): (3,2), (5,2), (3,4), (5,4)
    // unsafe (encDist=1, centerDist=1): (5,3), (4,4)
    expect(cands.map((c) => [c.pos.x, c.pos.y, c.safe])).toEqual([
      [3, 2, true],
      [5, 2, true],
      [3, 4, true],
      [5, 4, true],
      [5, 3, false],
      [4, 4, false],
    ]);

    // When originalIsDoorway is true at (3,3), collector includes (4,2) in exact deterministic order
    const doorwayCands = collectCompactVaultInteriorCandidates({
      room: m.room,
      originalPos: { x: 3, y: 3 },
      originalIsDoorway: true,
      originalSafeFromEnc: false,
      isFreePreNudge,
      isAdjacentToCorridor,
      encounterCount: encounters.length,
      preNudgeEncPos: (ei) => encounters[ei]?.pos,
    });
    expect(doorwayCands.map((c) => [c.pos.x, c.pos.y, c.safe])).toEqual([
      [3, 2, true],
      [5, 2, true],
      [3, 4, true],
      [5, 4, true],
      [4, 2, false],
      [5, 3, false],
      [4, 4, false],
    ]);

    // When non-doorway AND already safeFromEnc, collector short-circuits to []
    expect(
      collectCompactVaultInteriorCandidates({
        room: m.room,
        originalPos,
        originalIsDoorway: false,
        originalSafeFromEnc: true,
        isFreePreNudge,
        isAdjacentToCorridor,
        encounterCount: encounters.length,
        preNudgeEncPos: (ei) => encounters[ei]?.pos,
      }),
    ).toEqual([]);
  });

  it('Case 8 (Compact profiled integration): 150 compact floors across 1F-5F generate 0 validator errors and 0 unguarded vaults', () => {
    const dims: readonly (readonly [number, number])[] = [
      [20, 16],
      [21, 17],
      [24, 18],
    ];
    for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
      for (const [width, height] of dims) {
        for (let seed = 1; seed <= 10; seed += 1) {
          const floor = generateDungeonFloor(
            makeSeededRng(floorIndex * 10000 + width * 100 + seed),
            {
              width,
              height,
              floorIndex,
              useFloorProfile: true,
              includeSanctuary: true,
              includeVault: true,
              includeAltar: true,
              includeEliteTrial: true,
              includeTraps: true,
              includeSecretRoom: true,
            },
          );
          const validation = validateDungeonFloor(floor, {
            requireBossHall: true,
            requireTrapSafeVaultGuard: true,
          });
          expect(validation.ok).toBe(true);
          expect(validation.errors).toEqual([]);
          for (const v of floor.vaults ?? []) {
            const opened = markVaultOpened(floor, v.id);
            const alerted = alertEncountersNear(opened, v.pos, v.alertRadius).alertedIds;
            expect(alerted.length).toBeGreaterThan(0);
          }
        }
      }
    }
  });
});
