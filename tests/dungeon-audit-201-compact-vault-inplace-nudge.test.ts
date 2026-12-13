import { describe, expect, it } from 'vitest';
import {
  alertEncountersNear,
  markVaultOpened,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type Room,
  type SanctuaryNode,
  type TileKind,
} from '../src/sim/dungeon';
import {
  evaluateCompactVaultInteriorGuardability,
  selectGuardedCompactVaultInteriorMove,
  type CompactVaultInteriorCandidate,
  type PlannedEncounterRelocationMove,
} from '../src/sim/dungeon/generator';

const VAULT_ALERT_RADIUS = 9;

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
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

function computeWalkDistAvoidingMask(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  origin: Point,
  blockedMask: Uint8Array,
): Int32Array {
  const dist = new Int32Array(width * height).fill(-1);
  const startIdx = origin.y * width + origin.x;
  dist[startIdx] = 0;
  const queue: number[] = [startIdx];
  let head = 0;
  const dirs: readonly (readonly [number, number])[] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) continue;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    const nextD = (dist[cur] ?? 0) + 1;
    for (const [dx, dy] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) continue;
      if (blockedMask[nIdx] === 1) continue;
      const tile = tiles[nIdx];
      if (tile === 'floor' || tile === 'corridor' || tile === 'stairs_down') {
        dist[nIdx] = nextD;
        queue.push(nIdx);
      }
    }
  }
  return dist;
}

/**
 * 10x10 Sanctuary-partitioned room layout:
 * - Room: x=2..5, y=2..5 (4x4, center=(3,3))
 * - Interior walls at (4,2), (4,4), (4,5) + active Sanctuary POI at (4,3)
 *   completely split the west alcove (x=2..3) from the east doorway strip (x=5).
 * - East corridor from doorway (5,2) through (6,2)..(8,2) so external guard at
 *   (8,2) has md=3, wd=3 from (5,2) while remaining unreachable from (3,3).
 */
function buildSanctuaryPartitionedRoomMap(): {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
  readonly room: Room;
  readonly sanctuary: SanctuaryNode;
  readonly staticPoiMask: Uint8Array;
  readonly originalPos: Point;
  readonly isolatedCand: CompactVaultInteriorCandidate;
} {
  const width = 10;
  const height = 10;
  const tiles: TileKind[] = Array<TileKind>(width * height).fill('wall');
  carveRect(tiles, width, 2, 2, 4, 4, 'floor');
  tiles[2 * width + 4] = 'wall';
  tiles[4 * width + 4] = 'wall';
  tiles[5 * width + 4] = 'wall';
  // Corridor east from doorway (5,2) to (8,2)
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

  return {
    width,
    height,
    tiles,
    room,
    sanctuary,
    staticPoiMask,
    originalPos: { x: 5, y: 2 },
    isolatedCand: {
      pos: { x: 3, y: 3 },
      safe: true,
      encDist: 2,
      centerDist: 0,
    },
  };
}

function makeRuntimeFloor(params: {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly room: Room;
  readonly sanctuary: SanctuaryNode;
  readonly vaultPos: Point;
  readonly alertRadius: number;
  readonly encounters: readonly EncounterNode[];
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
    stairsPos: { x: 2, y: 2 },
    encounters: params.encounters.slice(),
    shrines: [],
    sanctuaries: [params.sanctuary],
    vaults: [
      {
        id: 'vault_aud_201',
        pos: params.vaultPos,
        opened: false,
        alertRadius: params.alertRadius,
      },
    ],
  };
}

describe('[WORLD-AUD-20.1][P2] Compact Vault doorway branch must not short-circuit in-place encounter nudge rescue', () => {
  it('Case 1A: prefers guarded in-place nudge at originalPos (5,2) -> soleGuard (5,5) over Sanctuary-isolated unguarded interior fallback (3,3) and wakes enc_sole (md=3, wd=3)', () => {
    const m = buildSanctuaryPartitionedRoomMap();
    const soleGuard = makeEncounter({ id: 'enc_sole', pos: { x: 5, y: 3 } });
    const encounters: readonly EncounterNode[] = [soleGuard];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;
    const nudgeDest: Point = { x: 5, y: 5 };
    const inPlacePlan: readonly PlannedEncounterRelocationMove[] = [
      { encIndex: 0, dest: nudgeDest },
    ];

    // Pre-conditions: originalPos is point-blank (md=1 -> unguarded), and (3,3) is Sanctuary-isolated (unguarded)
    expect(manhattan(m.originalPos, soleGuard.pos)).toBe(1);
    expect(
      evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.room,
        m.originalPos,
        encounters,
        preNudgeEncPos,
        VAULT_ALERT_RADIUS,
        null,
        m.staticPoiMask,
      ).guarded,
    ).toBe(false);
    expect(
      evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.room,
        m.isolatedCand.pos,
        encounters,
        preNudgeEncPos,
        VAULT_ALERT_RADIUS,
        null,
        m.staticPoiMask,
      ).guarded,
    ).toBe(false);

    // Baseline check: leaving the vault at unguarded (3,3) produces 0 runtime alerts
    const unguardedFloor = makeRuntimeFloor({
      width: m.width,
      height: m.height,
      tiles: m.tiles,
      room: m.room,
      sanctuary: m.sanctuary,
      vaultPos: m.isolatedCand.pos,
      alertRadius: VAULT_ALERT_RADIUS,
      encounters,
    });
    const openedUnguarded = markVaultOpened(unguardedFloor, 'vault_aud_201');
    expect(
      alertEncountersNear(openedUnguarded, m.isolatedCand.pos, VAULT_ALERT_RADIUS)
        .alertedIds,
    ).toEqual([]);

    // Selector must NOT short-circuit on unguarded (3,3); must rescue in-place at (5,2)
    const selection = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos: m.originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: false,
      originalIsDoorway: true,
      interiorCandidates: [m.isolatedCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) =>
        targetPos.x === m.originalPos.x && targetPos.y === m.originalPos.y
          ? inPlacePlan
          : null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });

    expect(selection).toEqual({
      pos: m.originalPos,
      safeFromEnc: true,
      nonDoorway: false,
      nudgePlan: inPlacePlan,
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });

    // Apply returned in-place nudge and verify exact md=3, wd=3, and runtime alert parity
    const nudgedGuard: EncounterNode = { ...soleGuard, pos: nudgeDest };
    expect(manhattan(m.originalPos, nudgedGuard.pos)).toBe(3);
    const walkDists = computeWalkDistAvoidingMask(
      m.tiles,
      m.width,
      m.height,
      m.originalPos,
      m.staticPoiMask,
    );
    expect(walkDists[nudgedGuard.pos.y * m.width + nudgedGuard.pos.x]).toBe(3);

    const rescuedFloor = makeRuntimeFloor({
      width: m.width,
      height: m.height,
      tiles: m.tiles,
      room: m.room,
      sanctuary: m.sanctuary,
      vaultPos: m.originalPos,
      alertRadius: VAULT_ALERT_RADIUS,
      encounters: [nudgedGuard],
    });
    const openedRescued = markVaultOpened(rescuedFloor, 'vault_aud_201');
    expect(
      alertEncountersNear(openedRescued, m.originalPos, VAULT_ALERT_RADIUS)
        .alertedIds,
    ).toEqual(['enc_sole']);
  });

  it('Case 1B: rescues point-blank in-room encounter via in-place nudge even when external guard at (8,2) makes isOriginalGuarded()===true and all interior candidates are rejected', () => {
    const m = buildSanctuaryPartitionedRoomMap();
    const soleGuard = makeEncounter({ id: 'enc_sole', pos: { x: 5, y: 3 } });
    const extGuard = makeEncounter({ id: 'ext_guard', pos: { x: 8, y: 2 } });
    const encounters: readonly EncounterNode[] = [soleGuard, extGuard];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;
    const nudgeDest: Point = { x: 5, y: 5 };
    const inPlacePlan: readonly PlannedEncounterRelocationMove[] = [
      { encIndex: 0, dest: nudgeDest },
    ];

    // Pre-conditions: extGuard at (8,2) keeps originalPos (5,2) guarded (md=3, wd=3),
    // while isolated interior (3,3) is cut off from both encounters -> rejected (unguardedFallback===null)
    expect(manhattan(m.originalPos, extGuard.pos)).toBe(3);
    expect(
      evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.room,
        m.originalPos,
        encounters,
        preNudgeEncPos,
        VAULT_ALERT_RADIUS,
        null,
        m.staticPoiMask,
      ),
    ).toEqual({
      guarded: true,
      hasPostInRoom: false,
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });
    expect(
      evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.room,
        m.isolatedCand.pos,
        encounters,
        preNudgeEncPos,
        VAULT_ALERT_RADIUS,
        null,
        m.staticPoiMask,
      ).guarded,
    ).toBe(false);

    // Selector must NOT return null; must upgrade originalPos to safeFromEnc: true via in-place nudge
    const selection = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos: m.originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: false,
      originalIsDoorway: true,
      interiorCandidates: [m.isolatedCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) =>
        targetPos.x === m.originalPos.x && targetPos.y === m.originalPos.y
          ? inPlacePlan
          : null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });

    expect(selection).toEqual({
      pos: m.originalPos,
      safeFromEnc: true,
      nonDoorway: false,
      nudgePlan: inPlacePlan,
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });

    const postEncounters: readonly EncounterNode[] = [
      { ...soleGuard, pos: nudgeDest },
      extGuard,
    ];
    expect(
      evaluateCompactVaultInteriorGuardability(
        m.tiles,
        m.width,
        m.height,
        m.room,
        m.originalPos,
        postEncounters,
        (ei) => postEncounters[ei]?.pos,
        VAULT_ALERT_RADIUS,
        null,
        m.staticPoiMask,
      ),
    ).toEqual({
      guarded: true,
      hasPostInRoom: true,
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });

    const rescuedFloor = makeRuntimeFloor({
      width: m.width,
      height: m.height,
      tiles: m.tiles,
      room: m.room,
      sanctuary: m.sanctuary,
      vaultPos: m.originalPos,
      alertRadius: VAULT_ALERT_RADIUS,
      encounters: postEncounters,
    });
    const openedRescued = markVaultOpened(rescuedFloor, 'vault_aud_201');
    expect(
      alertEncountersNear(openedRescued, m.originalPos, VAULT_ALERT_RADIUS)
        .alertedIds,
    ).toEqual(['enc_sole', 'ext_guard']);
  });

  it('Non-regression: strictly prefers guarded non-doorway interior candidate (Pass 1 or Pass 2) over guarded in-place doorway nudge', () => {
    const m = buildSanctuaryPartitionedRoomMap();
    const soleGuard = makeEncounter({ id: 'enc_sole', pos: { x: 5, y: 3 } });
    const encounters: readonly EncounterNode[] = [soleGuard];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;

    const pass1GuardedCand: CompactVaultInteriorCandidate = {
      pos: { x: 5, y: 5 },
      safe: true,
      encDist: 2,
      centerDist: 2,
    };
    const pass2GuardedCand: CompactVaultInteriorCandidate = {
      pos: { x: 5, y: 4 },
      safe: false,
      encDist: 1,
      centerDist: 1,
    };
    const pass2Plan: readonly PlannedEncounterRelocationMove[] = [
      { encIndex: 0, dest: { x: 5, y: 2 } },
    ];
    const inPlacePlan: readonly PlannedEncounterRelocationMove[] = [
      { encIndex: 0, dest: { x: 5, y: 5 } },
    ];

    // Pass 1 guarded interior (5,5) beats guarded in-place nudge at (5,2)
    const resPass1 = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos: m.originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: false,
      originalIsDoorway: true,
      interiorCandidates: [m.isolatedCand, pass1GuardedCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) =>
        targetPos.x === m.originalPos.x && targetPos.y === m.originalPos.y
          ? inPlacePlan
          : null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });
    expect(resPass1).toEqual({
      pos: pass1GuardedCand.pos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: [],
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });

    // Pass 2 guarded interior (5,4) beats guarded in-place nudge at (5,2)
    const resPass2 = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos: m.originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: false,
      originalIsDoorway: true,
      interiorCandidates: [m.isolatedCand, pass2GuardedCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) => {
        if (
          targetPos.x === pass2GuardedCand.pos.x &&
          targetPos.y === pass2GuardedCand.pos.y
        ) {
          return pass2Plan;
        }
        if (targetPos.x === m.originalPos.x && targetPos.y === m.originalPos.y) {
          return inPlacePlan;
        }
        return null;
      },
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });
    expect(resPass2).toEqual({
      pos: pass2GuardedCand.pos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: pass2Plan,
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });
  });

  it('Non-regression: keeps non-doorway unguardedFallback when encounters=[] and prefers non-doorway unguardedFallback over unguarded doorway inPlaceFallback', () => {
    const m = buildSanctuaryPartitionedRoomMap();

    // 1) encounters = [] and no in-place nudge -> returns non-doorway unguardedFallback (3,3)
    const resEmpty = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos: m.originalPos,
      originalSafeFromEnc: true,
      originalNonDoorway: false,
      originalIsDoorway: true,
      interiorCandidates: [m.isolatedCand],
      encounters: [],
      preNudgeEncPos: () => undefined,
      planInRoomEncounterNudges: () => null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });
    expect(resEmpty).toEqual({
      pos: m.isolatedCand.pos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: [],
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });

    // 2) Only unguarded options exist (sole encounter is already chasing -> guarded=false for both,
    //    nudgeMovesIdleGuard=false): must still prefer non-doorway unguardedFallback (3,3) over doorway (5,2)
    const chasingEnc = makeEncounter({
      id: 'enc_chasing',
      pos: { x: 5, y: 3 },
      aiState: 'chasing',
    });
    const resPreferInteriorFallback = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos: m.originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: false,
      originalIsDoorway: true,
      interiorCandidates: [m.isolatedCand],
      encounters: [chasingEnc],
      preNudgeEncPos: (ei) => (ei === 0 ? chasingEnc.pos : undefined),
      planInRoomEncounterNudges: (targetPos) =>
        targetPos.x === m.originalPos.x && targetPos.y === m.originalPos.y
          ? [{ encIndex: 0, dest: { x: 5, y: 5 } }]
          : null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });
    expect(resPreferInteriorFallback).toEqual({
      pos: m.isolatedCand.pos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: [],
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });
  });

  it('Non-regression: nudgeMovesIdleGuard strictly rejects an in-place nudge that pushes an idle guard into an unreachable/unguarded tile', () => {
    const m = buildSanctuaryPartitionedRoomMap();
    const soleGuard = makeEncounter({ id: 'enc_sole', pos: { x: 5, y: 3 } });
    const encounters: readonly EncounterNode[] = [soleGuard];
    const preNudgeEncPos = (ei: number): Point | undefined => encounters[ei]?.pos;
    // Pushing soleGuard behind Sanctuary at (4,3) into (3,3) disconnects it from (5,2) -> walkDist=-1, guarded=false
    const brokenInPlacePlan: readonly PlannedEncounterRelocationMove[] = [
      { encIndex: 0, dest: { x: 3, y: 3 } },
    ];

    // 1) With no interiorCandidates: returns null (strictly blocked by nudgeMovesIdleGuard)
    const resNoInterior = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos: m.originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: false,
      originalIsDoorway: true,
      interiorCandidates: [],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) =>
        targetPos.x === m.originalPos.x && targetPos.y === m.originalPos.y
          ? brokenInPlacePlan
          : null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });
    expect(resNoInterior).toBeNull();

    // 2) With isolatedCand in interiorCandidates: broken in-place nudge is strictly rejected
    //    and never committed (falls back to unguarded interior with empty nudgePlan, never moving the idle guard)
    const resWithIsolated = selectGuardedCompactVaultInteriorMove({
      tiles: m.tiles,
      width: m.width,
      height: m.height,
      room: m.room,
      originalPos: m.originalPos,
      originalSafeFromEnc: false,
      originalNonDoorway: false,
      originalIsDoorway: true,
      interiorCandidates: [m.isolatedCand],
      encounters,
      preNudgeEncPos,
      planInRoomEncounterNudges: (targetPos) =>
        targetPos.x === m.originalPos.x && targetPos.y === m.originalPos.y
          ? brokenInPlacePlan
          : null,
      currentAlertRadius: VAULT_ALERT_RADIUS,
      vaultStaticPoiMask: m.staticPoiMask,
    });
    expect(resWithIsolated).toEqual({
      pos: m.isolatedCand.pos,
      safeFromEnc: true,
      nonDoorway: true,
      nudgePlan: [],
      nextAlertRadius: VAULT_ALERT_RADIUS,
    });
  });
});
