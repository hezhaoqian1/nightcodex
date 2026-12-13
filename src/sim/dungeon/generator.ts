/**
 * Procedural nocturnal ruin floor generator.
 *
 * Pipeline:
 * 1. Varied-proportion room placement (bounded attempts + deterministic fallback).
 * 2. Prim's MST corridor connection (guaranteed 100% connectivity).
 * 3. Deliberate tactical loop carving (1-3 verified cycle-forming corridors so
 *    players can flank or detour around dangerous encounters).
 * 4. Role assignment via true grid BFS distance (spawn, farthest stairs, side shrines).
 * 5. Topology-safe ruined stone pillars inside large rooms for FOV cover.
 * 6. Non-overlapping tactical placement of shrines and wild encounters (common/elite/boss).
 * 7. Initial symmetric FOV & explored mask calculation.
 */

import { computeVisible } from './fov';
import {
  computeFloorAggroRadius,
  computeFloorVisionRadius,
  getFloorStructuralProfile,
  normalizeCampaignFloor,
} from './themes';
import type { BossHallSpec, FloorStructuralProfile } from './themes';
import type {
  AltarKind,
  AltarNode,
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  EliteTrialKind,
  EliteTrialNode,
  EliteTrialRewardKind,
  EncounterNode,
  EncounterTier,
  Point,
  Room,
  RoomKind,
  SanctuaryNode,
  SecretRoomKind,
  SecretRoomNode,
  ShrineNode,
  TileKind,
  TrapKind,
  TrapNode,
  VaultNode,
} from './types';

const DEFAULT_WIDTH = 44;
const DEFAULT_HEIGHT = 28;
const DEFAULT_VISION_RADIUS = 7;
const DEFAULT_FLOOR_INDEX = 1;
const MIN_WIDTH = 18;
const MIN_HEIGHT = 14;
const MAX_WIDTH = 120;
const MAX_HEIGHT = 80;
const DEFAULT_SPECIES_POOL = [
  'wild_corrode_01',
  'wild_seal_01',
  'wild_echo_01',
  'wild_ember_01',
] as const;
const DEFAULT_BOSS_SPECIES_ID = 'boss_ruin_warden';
const DEFAULT_AGGRO_RADIUS = 6;
const BOSS_AGGRO_RADIUS = 7;
const VAULT_ALERT_RADIUS = 9;
const VAULT_ALERT_WALK_SLACK = 4;
const MAX_VAULT_ALERT_RADIUS = 64;

interface MutableRoom {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly center: Point;
  kind: RoomKind;
}

const CARDINAL_DIRS: readonly Point[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Pure helper computing the exact post-relocation minimum external guard walk
 * distance for a Vault candidate, excluding the pre-relocation position of the
 * moved encounter.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function computeEffectiveExternalGuardWalkDist(
  externalGuards: readonly { readonly encIndex: number; readonly walkDist: number }[],
  relocation: { readonly encIndex: number; readonly walkDist: number } | null,
): number {
  let minWalk = relocation !== null ? relocation.walkDist : Number.MAX_SAFE_INTEGER;
  for (const guard of externalGuards) {
    if (
      (relocation === null || guard.encIndex !== relocation.encIndex) &&
      guard.walkDist < minWalk
    ) {
      minWalk = guard.walkDist;
    }
  }
  return minWalk;
}

/**
 * Pure primitive comparator for Step 9 Vault sentinel destination ranking.
 * When `preferRoomBeforeDist` is true (non-chokepoint `'elite'` sentinels),
 * open room `'floor'` (`tileRank = 0`) strictly outranks 1-wide `'corridor'`
 * (`tileRank = 1`) ahead of `distFromIdeal = |walkDist - 6|` within the same
 * `(optScore, avoidsSoleOptRoom)` tier.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function isBetterVaultSentinelDest(
  optScore: 0 | 1 | 2 | 3,
  avoidsSoleOptRoom: number,
  distFromIdeal: number,
  tileRank: number,
  spawnDist: number,
  spatialHash: number,
  bestOptScore: 0 | 1 | 2 | 3,
  bestAvoidsSoleOptRoom: number,
  bestPrimaryRank: number,
  bestSecondaryRank: number,
  bestSpawnDist: number,
  bestSpatialHash: number,
  preferRoomBeforeDist: boolean,
): boolean {
  const primaryRank = preferRoomBeforeDist ? tileRank : distFromIdeal;
  const secondaryRank = preferRoomBeforeDist ? distFromIdeal : tileRank;
  return (
    optScore > bestOptScore ||
    (optScore === bestOptScore &&
      (avoidsSoleOptRoom < bestAvoidsSoleOptRoom ||
        (avoidsSoleOptRoom === bestAvoidsSoleOptRoom &&
          (primaryRank < bestPrimaryRank ||
            (primaryRank === bestPrimaryRank &&
              (secondaryRank < bestSecondaryRank ||
                (secondaryRank === bestSecondaryRank &&
                  (spawnDist > bestSpawnDist ||
                    (spawnDist === bestSpawnDist &&
                      spatialHash < bestSpatialHash)))))))))
  );
}

/**
 * Pure comparator for Step 9 `bestUnguarded` / Tier 2.5 top-tier Vault fallback ranking:
 * Tier 1: `score > 0` (preserves sole strictly-optional side chamber `O`) beats `score === 0`.
 * Tier 2: `hasEncounter` (in-room guard) beats `!hasEncounter` within the same preservation tier.
 * Tier 3: `preservesFlank` (`realDegree >= 2 || firstCandidate.realDegree < 2`) beats `!preservesFlank`.
 * Tier 4: higher `score` (`3 > 2 > 1`).
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function isBetterUnguardedVaultFallback(
  candScore: 0 | 1 | 2 | 3,
  candHasEncounter: boolean,
  bestScore: 0 | 1 | 2 | 3,
  bestHasEncounter: boolean,
  candPreservesFlank = true,
  bestPreservesFlank = true,
): boolean {
  const candPreservesOpt = candScore > 0;
  const bestPreservesOpt = bestScore > 0;
  if (candPreservesOpt !== bestPreservesOpt) {
    return candPreservesOpt;
  }
  if (candHasEncounter !== bestHasEncounter) {
    return candHasEncounter;
  }
  if (candPreservesFlank !== bestPreservesFlank) {
    return candPreservesFlank;
  }
  return candScore > bestScore;
}

/**
 * Pure primitive comparator for compact Step 9 `planInRoomEncounterNudges`
 * destination ranking (Audit 4.6 [P1]):
 * Tier 1: `alertRank` (`vaultDist <= vaultAlertRadius ? 0 : 1`) strictly outranks
 *         `doorRank` and `otherRank` so nudged in-room Vault guards never abandon
 *         alertability for a non-doorway/isolated corner beyond `vaultAlertRadius`.
 * Tier 2: `doorRank` (`isAdjacentToCorridor(dest) ? 1 : 0`).
 * Tier 3: `otherRank` (`minOtherDist >= 2 ? 0 : 1`).
 * Tier 4: larger `vaultDist` (keeps comfort spacing within the alertable tier).
 * Tier 5: larger `playerDist`.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function isBetterInRoomVaultNudgeDest(
  alertRank: number,
  doorRank: number,
  otherRank: number,
  vaultDist: number,
  playerDist: number,
  bestAlertRank: number,
  bestDoorRank: number,
  bestOtherRank: number,
  bestVaultDist: number,
  bestPlayerDist: number,
): boolean {
  return (
    alertRank < bestAlertRank ||
    (alertRank === bestAlertRank &&
      (doorRank < bestDoorRank ||
        (doorRank === bestDoorRank &&
          (otherRank < bestOtherRank ||
            (otherRank === bestOtherRank &&
              (vaultDist > bestVaultDist ||
                (vaultDist === bestVaultDist &&
                  playerDist > bestPlayerDist)))))))
  );
}

/**
 * Pure predicate checking whether a single encounter at `pos` inside `room` is
 * an alertable in-room Vault guard (`!resolved`, `tier !== 'boss'`,
 * `aiState === 'idle'`, `pointInRoom(pos, room)`,
 * `2 <= manhattan(pos, vault.pos) <= vault.alertRadius` mirroring
 * `alertEncountersNear`'s 1-turn blind-corner telegraph guard, and when
 * obstacle-aware BFS parameters `(distFromVault, width, maxWalkDist)` are
 * provided, `0 <= walkDist <= maxWalkDist`) (Audit 4.6 [P1]/[P2], Audit 4.10 [P2],
 * Audit 10.2C [P1]).
 * Shared by Step 9 candidate evaluation / compact interior nudge rescue and
 * profiled downstream Steps 9.5/9.6/10 Vault guard checks.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function isAlertableInRoomVaultGuard(
  enc: Pick<EncounterNode, 'resolved' | 'tier' | 'aiState'>,
  pos: Point,
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
  vault: Pick<VaultNode, 'pos' | 'alertRadius'>,
  distFromVault?: Int32Array,
  width?: number,
  maxWalkDist?: number,
): boolean {
  if (
    enc.resolved ||
    enc.tier === 'boss' ||
    enc.aiState !== 'idle' ||
    !pointInRoom(pos, room)
  ) {
    return false;
  }
  const md = manhattan(pos, vault.pos);
  if (md < 2 || md > vault.alertRadius) {
    return false;
  }
  if (
    distFromVault !== undefined &&
    width !== undefined &&
    maxWalkDist !== undefined
  ) {
    if (pos.x < 0 || pos.x >= width || pos.y < 0) {
      return false;
    }
    const wd = distFromVault[pos.y * width + pos.x] ?? -1;
    return wd >= 0 && wd <= maxWalkDist;
  }
  return true;
}

/**
 * Pure predicate checking whether at least one unresolved, non-boss, `'idle'`
 * encounter inside `room` lies within `2 <= manhattan <= vaultAlertRadius` of
 * `vaultPos` (and within `maxWalkDist` obstacle-aware BFS steps when provided)
 * (Audit 4.6 [P1], Audit 4.10 [P2], Audit 10.2C [P1]). When `false`, compact interior Vault rescue
 * runs obstacle-aware BFS expansion so an out-of-radius or obstacle-blocked
 * in-room guard (e.g., on an elongated 2F cloister room or behind a pillar /
 * shared Sanctuary POI) never yields a 0-alert freebie Vault.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function hasAlertableInRoomVaultGuard(
  encounters: readonly EncounterNode[],
  getPos: (encIndex: number) => Point | undefined,
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
  vaultPos: Point,
  vaultAlertRadius: number,
  distFromVault?: Int32Array,
  width?: number,
  maxWalkDist?: number,
): boolean {
  const vault = { pos: vaultPos, alertRadius: vaultAlertRadius };
  for (let ei = 0; ei < encounters.length; ei += 1) {
    const enc = encounters[ei];
    if (enc === undefined) {
      continue;
    }
    const ePos = getPos(ei);
    if (
      ePos !== undefined &&
      isAlertableInRoomVaultGuard(
        enc,
        ePos,
        room,
        vault,
        distFromVault,
        width,
        maxWalkDist,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Pure helper collecting unresolved non-boss external encounters outside `room`
 * within `2 <= manhattan(enc.pos, vaultPos) <= maxManhattan` (mirroring
 * `alertEncountersNear`'s 1-turn blind-corner telegraph guard; Audit 10.2C [P1]).
 * Shared by Step 9 candidate evaluation and Tier 4.5 `altCandidates` scoring.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function collectManhattanExternalVaultGuards(
  encounters: readonly EncounterNode[],
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
  vaultPos: Point,
  maxManhattan: number,
  requireIdle: boolean,
): { readonly encIndex: number; readonly enc: EncounterNode }[] {
  const out: { readonly encIndex: number; readonly enc: EncounterNode }[] = [];
  for (let encIndex = 0; encIndex < encounters.length; encIndex += 1) {
    const enc = encounters[encIndex];
    if (
      enc !== undefined &&
      !enc.resolved &&
      enc.tier !== 'boss' &&
      (!requireIdle || enc.aiState === 'idle') &&
      !pointInRoom(enc.pos, room)
    ) {
      const md = manhattan(enc.pos, vaultPos);
      if (md >= 2 && md <= maxManhattan) {
        out.push({ encIndex, enc });
      }
    }
  }
  return out;
}

/**
 * Computes the minimum expanded `alertRadius` in `[minAlertRadius, maxAlertRadius]`
 * such that at least one unresolved idle non-boss encounter satisfies
 * `2 <= manhattan(enc.pos, vaultPos) <= r` and obstacle-safe
 * `0 <= walkDist <= r + walkSlack` (Audit 4.12 [P2], Audit 10.2C [P1]).
 * Returns `minAlertRadius` when no reachable `md >= 2` encounter fits within `maxAlertRadius`.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function computeExpandedUnguardedVaultAlertRadius(
  encounters: readonly EncounterNode[],
  vaultPos: Point,
  distFromChosen: Int32Array,
  width: number,
  minAlertRadius: number = VAULT_ALERT_RADIUS,
  maxAlertRadius: number = MAX_VAULT_ALERT_RADIUS,
  walkSlack: number = VAULT_ALERT_WALK_SLACK,
): number {
  let minRequiredAlertRadius = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < encounters.length; i += 1) {
    const enc = encounters[i];
    if (
      enc === undefined ||
      enc.resolved ||
      enc.tier === 'boss' ||
      enc.aiState !== 'idle'
    ) {
      continue;
    }
    const md = manhattan(enc.pos, vaultPos);
    if (md < 2) {
      continue;
    }
    const walkDist = distFromChosen[enc.pos.y * width + enc.pos.x] ?? -1;
    if (walkDist < 0) {
      continue;
    }
    const neededRadius = Math.max(minAlertRadius, md, walkDist - walkSlack);
    if (neededRadius < minRequiredAlertRadius) {
      minRequiredAlertRadius = neededRadius;
    }
  }
  if (
    minRequiredAlertRadius >= minAlertRadius &&
    minRequiredAlertRadius <= maxAlertRadius
  ) {
    return minRequiredAlertRadius;
  }
  return minAlertRadius;
}

/**
 * Pure predicate checking whether `enc` is an alertable Vault sentinel for Step 10
 * corridor trap protection (`!resolved`, `tier !== 'boss'`, `aiState === 'idle'`,
 * `2 <= manhattan(enc.pos, vaultPos) <= vaultAlertRadius`) (Audit 10.2C [P1]).
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function isStep10AlertableVaultSentinel(
  enc: Pick<EncounterNode, 'pos' | 'resolved' | 'tier' | 'aiState'>,
  vaultPos: Point,
  vaultAlertRadius: number,
): boolean {
  if (enc.resolved || enc.tier === 'boss' || enc.aiState !== 'idle') {
    return false;
  }
  const md = manhattan(enc.pos, vaultPos);
  return md >= 2 && md <= vaultAlertRadius;
}

/**
 * Downstream Steps 9.5 / 9.6 in-room Vault guard check (Audit 4.6 [P2], Audit 4.10 [P2]).
 * Under profiled generation (`profiled === true`), requires alertable guard
 * eligibility via `isAlertableInRoomVaultGuard` (including obstacle-aware walk
 * distance when `(distFromVault, width, maxWalkDist)` are provided); under legacy
 * generation (`profiled === false`), preserves exact pre-profile `!resolved && pointInRoom`.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function isDownstreamInRoomVaultGuard(
  enc: Pick<EncounterNode, 'resolved' | 'tier' | 'aiState'>,
  pos: Point,
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
  vault: Pick<VaultNode, 'pos' | 'alertRadius'>,
  profiled: boolean,
  distFromVault?: Int32Array,
  width?: number,
  maxWalkDist?: number,
): boolean {
  if (profiled) {
    return isAlertableInRoomVaultGuard(
      enc,
      pos,
      room,
      vault,
      distFromVault,
      width,
      maxWalkDist,
    );
  }
  return !enc.resolved && pointInRoom(pos, room);
}

/**
 * Context shape shared by downstream Steps 9.5 / 9.6 Vault guard checks.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export interface DownstreamVaultGuardContext {
  readonly vault: Pick<VaultNode, 'pos' | 'alertRadius'>;
  readonly vaultRoom: Pick<Room, 'x' | 'y' | 'width' | 'height'> | undefined;
  readonly distFromVault: Int32Array;
  readonly maxWalkDist: number;
}

/**
 * Computes room IDs whose encounters are the sole external guards for at least
 * one Vault (Steps 9.5 Altar & 9.6 Elite Trial eviction protection, Audit 4.6 [P2], Audit 4.10 [P2]).
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function computeSoleVaultGuardRoomIdsFromState(
  contexts: readonly DownstreamVaultGuardContext[],
  encounters: readonly EncounterNode[],
  rooms: readonly Room[],
  width: number,
  profiled: boolean,
): ReadonlySet<number> {
  const soleRoomIds = new Set<number>();
  if (contexts.length === 0) {
    return soleRoomIds;
  }
  for (const ctx of contexts) {
    const vRoom = ctx.vaultRoom;
    if (
      vRoom !== undefined &&
      encounters.some((e) =>
        isDownstreamInRoomVaultGuard(
          e,
          e.pos,
          vRoom,
          ctx.vault,
          profiled,
          ctx.distFromVault,
          width,
          ctx.maxWalkDist,
        ),
      )
    ) {
      continue;
    }
    const guardRoomIds = new Set<number>();
    let hasCorridorGuard = false;
    for (const enc of encounters) {
      if (enc.resolved || enc.tier === 'boss') {
        continue;
      }
      if (profiled && enc.aiState !== 'idle') {
        continue;
      }
      if (vRoom !== undefined && pointInRoom(enc.pos, vRoom)) {
        continue;
      }
      const md = manhattan(enc.pos, ctx.vault.pos);
      if (md < 2 || md > ctx.vault.alertRadius) {
        continue;
      }
      if (enc.pos.x < 0 || enc.pos.x >= width || enc.pos.y < 0) {
        continue;
      }
      const wd = ctx.distFromVault[enc.pos.y * width + enc.pos.x] ?? -1;
      if (wd < 0 || wd > ctx.maxWalkDist) {
        continue;
      }
      const encRoom = rooms.find((r) => pointInRoom(enc.pos, r));
      if (encRoom === undefined) {
        hasCorridorGuard = true;
        break;
      }
      guardRoomIds.add(encRoom.id);
    }
    if (!hasCorridorGuard && guardRoomIds.size === 1) {
      for (const rid of guardRoomIds) {
        soleRoomIds.add(rid);
      }
    }
  }
  return soleRoomIds;
}

/**
 * Pure helper checking whether `p` is an external Vault guard position (outside
 * `ctx.vaultRoom`, within `2 <= manhattan <= ctx.vault.alertRadius` mirroring
 * `alertEncountersNear`'s 1-turn blind-corner telegraph guard, and
 * obstacle-aware walk distance `0 <= wd <= ctx.maxWalkDist`).
 */
function isExternalVaultGuardPosForState(
  p: Point,
  ctx: DownstreamVaultGuardContext,
  width: number,
): boolean {
  if (ctx.vaultRoom !== undefined && pointInRoom(p, ctx.vaultRoom)) {
    return false;
  }
  const md = manhattan(p, ctx.vault.pos);
  if (md < 2 || md > ctx.vault.alertRadius) {
    return false;
  }
  if (p.x < 0 || p.x >= width || p.y < 0) {
    return false;
  }
  const wd = ctx.distFromVault[p.y * width + p.x] ?? -1;
  return wd >= 0 && wd <= ctx.maxWalkDist;
}

/**
 * Planned encounter move shape shared by Steps 9.5/9.6 relocation & pending-POI
 * Vault guard checks.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export interface PlannedEncounterRelocationMove {
  readonly encIndex: number;
  readonly dest: Point;
}

/**
 * Checks whether a Vault has at least one guard (in-room or external) before
 * Steps 9.5/9.6 encounter eviction / POI placement.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function isVaultGuardedBeforeEvictionFromState(
  ctx: DownstreamVaultGuardContext,
  encounters: readonly Pick<EncounterNode, 'resolved' | 'tier' | 'aiState' | 'pos'>[],
  width: number,
  profiled: boolean,
): boolean {
  const vRoom = ctx.vaultRoom;
  for (let ei = 0; ei < encounters.length; ei++) {
    const enc = encounters[ei];
    if (enc === undefined || enc.resolved) {
      continue;
    }
    if (
      vRoom !== undefined &&
      isDownstreamInRoomVaultGuard(
        enc,
        enc.pos,
        vRoom,
        ctx.vault,
        profiled,
        ctx.distFromVault,
        width,
        ctx.maxWalkDist,
      )
    ) {
      return true;
    }
    if (
      enc.tier !== 'boss' &&
      (!profiled || enc.aiState === 'idle') &&
      isExternalVaultGuardPosForState(enc.pos, ctx, width)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Profiled Step 9.5 / 9.6 check (Audit 4.5 [P1], Audit 4.10 [P2]): verifies that
 * placing a new active static POI at `poiPos` does not sever the last
 * obstacle-safe path (within `maxWalkDist`) between a guarded Vault and its
 * alertable sentinels.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function doesPendingPoiBreakVaultGuardFromState(
  poiPos: Point,
  vaultContexts: readonly DownstreamVaultGuardContext[],
  staticPoiMask: Uint8Array | null,
  relocationMoves: readonly PlannedEncounterRelocationMove[] | null,
  encounters: readonly Pick<EncounterNode, 'resolved' | 'tier' | 'aiState' | 'pos'>[],
  tiles: readonly TileKind[],
  width: number,
  height: number,
  profiled: boolean,
  tileCode: Uint8Array | null = null,
): boolean {
  if (!profiled || vaultContexts.length === 0 || staticPoiMask === null) {
    return false;
  }
  if (poiPos.x < 0 || poiPos.x >= width || poiPos.y < 0 || poiPos.y >= height) {
    return false;
  }
  const poiIdx = poiPos.y * width + poiPos.x;
  if (staticPoiMask[poiIdx] === 1) {
    return false;
  }
  for (const ctx of vaultContexts) {
    if (!isVaultGuardedBeforeEvictionFromState(ctx, encounters, width, true)) {
      continue;
    }
    const poiDist = ctx.distFromVault[poiIdx] ?? -1;
    if (poiDist <= 0 || poiDist >= ctx.maxWalkDist) {
      continue;
    }
    staticPoiMask[poiIdx] = 1;
    const nextDist = computeGridDistances(
      tiles,
      width,
      height,
      ctx.vault.pos,
      ctx.maxWalkDist,
      tileCode,
      staticPoiMask,
    );
    staticPoiMask[poiIdx] = 0;
    const vRoom = ctx.vaultRoom;
    let stillGuarded = false;
    for (let ei = 0; ei < encounters.length; ei++) {
      const enc = encounters[ei];
      if (
        enc === undefined ||
        enc.resolved ||
        enc.tier === 'boss' ||
        enc.aiState !== 'idle'
      ) {
        continue;
      }
      const moved = relocationMoves?.find((m) => m.encIndex === ei);
      const pos = moved !== undefined ? moved.dest : enc.pos;
      if (
        vRoom !== undefined &&
        isDownstreamInRoomVaultGuard(
          enc,
          pos,
          vRoom,
          ctx.vault,
          true,
          nextDist,
          width,
          ctx.maxWalkDist,
        )
      ) {
        stillGuarded = true;
        break;
      }
      if (
        (vRoom === undefined || !pointInRoom(pos, vRoom)) &&
        pos.x >= 0 &&
        pos.x < width &&
        pos.y >= 0
      ) {
        const md = manhattan(pos, ctx.vault.pos);
        if (md >= 2 && md <= ctx.vault.alertRadius) {
          const wd = nextDist[pos.y * width + pos.x] ?? -1;
          if (wd >= 0 && wd <= ctx.maxWalkDist) {
            stillGuarded = true;
            break;
          }
        }
      }
    }
    if (!stillGuarded) {
      return true;
    }
  }
  return false;
}

/**
 * Counts alertable in-room Vault sentinels for profiled Step 10 trap chase-policy
 * protection (`placeStep10CorridorTraps`, Audit 4.6 [P2], Audit 4.10 [P2]).
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function countStep10InRoomVaultSentinels(
  encounters: readonly Pick<EncounterNode, 'resolved' | 'tier' | 'aiState' | 'pos'>[],
  vaultRoom: Pick<Room, 'x' | 'y' | 'width' | 'height'> | undefined,
  vault: Pick<VaultNode, 'pos' | 'alertRadius'>,
  distFromVault?: Int32Array,
  width?: number,
  maxWalkDist?: number,
): number {
  if (vaultRoom === undefined) {
    return 0;
  }
  let count = 0;
  for (const enc of encounters) {
    if (
      isAlertableInRoomVaultGuard(
        enc,
        enc.pos,
        vaultRoom,
        vault,
        distFromVault,
        width,
        maxWalkDist,
      )
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * Guardability evaluation result for compact Step 9 Vault doorway-threshold /
 * point-blank interior rescue (Audit 4.14 [P1]).
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export interface CompactVaultInteriorGuardEval {
  readonly guarded: boolean;
  readonly hasPostInRoom: boolean;
  readonly nextAlertRadius: number;
}

/**
 * Sorted interior floor tile candidate evaluated by compact Step 9 Vault
 * doorway-threshold / point-blank rescue (Audit 4.14 [P1]).
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export interface CompactVaultInteriorCandidate {
  readonly pos: Point;
  readonly safe: boolean;
  readonly centerDist: number;
  readonly encDist: number;
}

/**
 * Confirmed compact Step 9 Vault interior rescue move / nudge selection
 * (Audit 4.14 [P1]).
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export interface CompactVaultInteriorMoveSelection {
  readonly pos: Point;
  readonly safeFromEnc: boolean;
  readonly nonDoorway: boolean;
  readonly nudgePlan: readonly PlannedEncounterRelocationMove[];
  readonly nextAlertRadius: number;
}

/**
 * Pure guardability evaluator for compact Step 9 Vault interior rescue
 * (Audit 4.14 [P1]): evaluates a candidate `(vaultPos, getEncPos)` BEFORE
 * committing, checking whether an alertable idle non-boss in-room guard exists
 * within `currentAlertRadius` (using obstacle-aware `computeGridDistances` +
 * `vaultStaticPoiMask`) OR whether an obstacle-safe idle non-boss guard exists
 * anywhere on the floor with `minRequiredAlertRadius <= maxAlertRadius`.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function evaluateCompactVaultInteriorGuardability(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
  vaultPos: Point,
  encounters: readonly EncounterNode[],
  getEncPos: (encIndex: number) => Point | undefined,
  currentAlertRadius: number,
  tileCode: Uint8Array | null = null,
  vaultStaticPoiMask: Uint8Array | null = null,
  maxAlertRadius: number = MAX_VAULT_ALERT_RADIUS,
): CompactVaultInteriorGuardEval {
  if (
    vaultPos.x < 0 ||
    vaultPos.x >= width ||
    vaultPos.y < 0 ||
    vaultPos.y >= height
  ) {
    return {
      guarded: false,
      hasPostInRoom: false,
      nextAlertRadius: currentAlertRadius,
    };
  }
  const postMaxWalk = currentAlertRadius + VAULT_ALERT_WALK_SLACK;
  const hasPostInRoomManhattan =
    currentAlertRadius <= maxAlertRadius &&
    hasAlertableInRoomVaultGuard(
      encounters,
      getEncPos,
      room,
      vaultPos,
      currentAlertRadius,
    );
  const hasPostInRoom =
    hasPostInRoomManhattan &&
    hasAlertableInRoomVaultGuard(
      encounters,
      getEncPos,
      room,
      vaultPos,
      currentAlertRadius,
      computeGridDistances(
        tiles,
        width,
        height,
        vaultPos,
        postMaxWalk,
        tileCode,
        vaultStaticPoiMask,
      ),
      width,
      postMaxWalk,
    );
  if (hasPostInRoom) {
    return {
      guarded: true,
      hasPostInRoom: true,
      nextAlertRadius: currentAlertRadius,
    };
  }

  const distFromInterior = computeGridDistances(
    tiles,
    width,
    height,
    vaultPos,
    Number.POSITIVE_INFINITY,
    tileCode,
    vaultStaticPoiMask,
  );
  let minRequiredAlertRadius = Number.MAX_SAFE_INTEGER;
  for (let ei = 0; ei < encounters.length; ei += 1) {
    const enc = encounters[ei];
    if (
      enc === undefined ||
      enc.resolved ||
      enc.tier === 'boss' ||
      enc.aiState !== 'idle'
    ) {
      continue;
    }
    const ePos = getEncPos(ei);
    if (
      ePos === undefined ||
      ePos.x < 0 ||
      ePos.x >= width ||
      ePos.y < 0 ||
      ePos.y >= height
    ) {
      continue;
    }
    const md = manhattan(ePos, vaultPos);
    if (md < 2) continue;
    const walkDist = distFromInterior[ePos.y * width + ePos.x] ?? -1;
    if (walkDist < 0) continue;
    const neededRadius = Math.max(
      VAULT_ALERT_RADIUS,
      md,
      walkDist - VAULT_ALERT_WALK_SLACK,
    );
    if (neededRadius < minRequiredAlertRadius) {
      minRequiredAlertRadius = neededRadius;
    }
  }
  if (
    minRequiredAlertRadius >= VAULT_ALERT_RADIUS &&
    minRequiredAlertRadius <= maxAlertRadius
  ) {
    return {
      guarded: true,
      hasPostInRoom: false,
      nextAlertRadius: minRequiredAlertRadius,
    };
  }
  return {
    guarded: false,
    hasPostInRoom: false,
    nextAlertRadius: currentAlertRadius,
  };
}

/**
 * Deterministic collector for compact Step 9 Vault non-doorway interior rescue
 * candidates (Audit 21.3 [P2]). Runs whenever the chosen tile is either a
 * doorway threshold (`originalIsDoorway`) OR point-blank to an encounter
 * (`!originalSafeFromEnc`), excluding `originalPos` itself so non-doorway
 * point-blank rescues can evaluate alternative interior room tiles without
 * duplicating `originalPos` and with zero extra RNG.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function collectCompactVaultInteriorCandidates(params: {
  readonly room: Pick<Room, 'x' | 'y' | 'width' | 'height' | 'center'>;
  readonly originalPos: Point;
  readonly originalIsDoorway: boolean;
  readonly originalSafeFromEnc: boolean;
  readonly isFreePreNudge: (x: number, y: number) => boolean;
  readonly isAdjacentToCorridor: (p: Point) => boolean;
  readonly encounterCount: number;
  readonly preNudgeEncPos: (encIndex: number) => Point | undefined;
}): CompactVaultInteriorCandidate[] {
  const {
    room,
    originalPos,
    originalIsDoorway,
    originalSafeFromEnc,
    isFreePreNudge,
    isAdjacentToCorridor,
    encounterCount,
    preNudgeEncPos,
  } = params;
  const interiorCandidates: CompactVaultInteriorCandidate[] = [];
  if (!originalIsDoorway && originalSafeFromEnc) {
    return interiorCandidates;
  }
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) {
      if (x === originalPos.x && y === originalPos.y) {
        continue;
      }
      if (!isFreePreNudge(x, y)) {
        continue;
      }
      const p: Point = { x, y };
      if (isAdjacentToCorridor(p)) {
        continue;
      }
      let encDist = Number.MAX_SAFE_INTEGER;
      for (let ei = 0; ei < encounterCount; ei += 1) {
        const ePos = preNudgeEncPos(ei);
        if (ePos === undefined) continue;
        const d = manhattan(p, ePos);
        if (d < encDist) encDist = d;
      }
      interiorCandidates.push({
        pos: p,
        safe: encDist >= 2,
        centerDist: manhattan(p, room.center),
        encDist,
      });
    }
  }
  interiorCandidates.sort((a, b) => {
    const safeDiff = (a.safe ? 0 : 1) - (b.safe ? 0 : 1);
    if (safeDiff !== 0) return safeDiff;
    const centerDiff = a.centerDist - b.centerDist;
    if (centerDiff !== 0) return centerDiff;
    const encDiff = b.encDist - a.encDist;
    if (encDiff !== 0) return encDiff;
    const yDiff = a.pos.y - b.pos.y;
    if (yDiff !== 0) return yDiff;
    return a.pos.x - b.pos.x;
  });
  return interiorCandidates;
}

/**
 * Pure selector for compact Step 9 Vault doorway-threshold / point-blank
 * interior rescue (Audit 4.14 [P1]). Evaluates candidate `(pos, nudgePlan)`
 * guardability BEFORE committing: whenever the pre-rescue position
 * (`originalPos`) is already guarded at `currentAlertRadius`, strictly requires
 * any chosen interior tile / nudge plan to preserve obstacle-safe guardability
 * within `maxAlertRadius`, trying remaining sorted `interiorCandidates` in
 * exact deterministic order (`safe`, `centerDist`, `encDist`, `y`, `x`) and
 * returning `null` (clean rollback) if no candidate preserves guardability.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function selectGuardedCompactVaultInteriorMove(params: {
  readonly tiles: readonly TileKind[];
  readonly width: number;
  readonly height: number;
  readonly room: Pick<Room, 'x' | 'y' | 'width' | 'height'>;
  readonly originalPos: Point;
  readonly originalSafeFromEnc: boolean;
  readonly originalNonDoorway: boolean;
  readonly originalIsDoorway: boolean;
  readonly interiorCandidates: readonly CompactVaultInteriorCandidate[];
  readonly encounters: readonly EncounterNode[];
  readonly preNudgeEncPos: (encIndex: number) => Point | undefined;
  readonly planInRoomEncounterNudges: (
    targetPos: Point,
  ) => readonly PlannedEncounterRelocationMove[] | null;
  readonly currentAlertRadius: number;
  readonly tileCode?: Uint8Array | null;
  readonly vaultStaticPoiMask?: Uint8Array | null;
  readonly maxAlertRadius?: number;
}): CompactVaultInteriorMoveSelection | null {
  const {
    tiles,
    width,
    height,
    room,
    originalPos,
    originalSafeFromEnc,
    originalNonDoorway,
    originalIsDoorway,
    interiorCandidates,
    encounters,
    preNudgeEncPos,
    planInRoomEncounterNudges,
    currentAlertRadius,
  } = params;
  const tileCode = params.tileCode ?? null;
  const vaultStaticPoiMask = params.vaultStaticPoiMask ?? null;
  const maxAlertRadius = params.maxAlertRadius ?? MAX_VAULT_ALERT_RADIUS;

  let wasOriginalGuardedCached: boolean | null = null;
  const isOriginalGuarded = (): boolean => {
    if (wasOriginalGuardedCached === null) {
      wasOriginalGuardedCached = evaluateCompactVaultInteriorGuardability(
        tiles,
        width,
        height,
        room,
        originalPos,
        encounters,
        preNudgeEncPos,
        currentAlertRadius,
        tileCode,
        vaultStaticPoiMask,
        Math.min(currentAlertRadius, maxAlertRadius),
      ).guarded;
    }
    return wasOriginalGuardedCached;
  };

  const evaluateCandidate = (
    pos: Point,
    safeFromEnc: boolean,
    nonDoorway: boolean,
    nudgePlan: readonly PlannedEncounterRelocationMove[],
  ): { readonly move: CompactVaultInteriorMoveSelection; readonly guarded: boolean } | null => {
    const getPostPos =
      nudgePlan.length === 0
        ? preNudgeEncPos
        : (ei: number): Point | undefined => {
            const enc = encounters[ei];
            if (enc === undefined || enc.resolved) return undefined;
            for (let i = 0; i < nudgePlan.length; i += 1) {
              const entry = nudgePlan[i];
              if (entry !== undefined && entry.encIndex === ei) {
                return entry.dest;
              }
            }
            return preNudgeEncPos(ei);
          };
    const guardEval = evaluateCompactVaultInteriorGuardability(
      tiles,
      width,
      height,
      room,
      pos,
      encounters,
      getPostPos,
      currentAlertRadius,
      tileCode,
      vaultStaticPoiMask,
      maxAlertRadius,
    );
    if (!guardEval.guarded) {
      // Never accept a move that regresses an already-guarded originalPos OR a
      // nudge of a point-blank idle non-boss guard that leaves the Vault unguarded
      // (e.g., nudging the sole in-room sentinel behind an active Sanctuary POI).
      const nudgeMovesIdleGuard = nudgePlan.some((entry) => {
        const enc = encounters[entry.encIndex];
        return (
          enc !== undefined &&
          !enc.resolved &&
          enc.tier !== 'boss' &&
          enc.aiState === 'idle'
        );
      });
      if (isOriginalGuarded() || nudgeMovesIdleGuard) {
        return null;
      }
    }
    return {
      move: {
        pos,
        safeFromEnc,
        nonDoorway,
        nudgePlan,
        nextAlertRadius: guardEval.nextAlertRadius,
      },
      guarded: guardEval.guarded,
    };
  };

  if (originalIsDoorway) {
    // Prefer any candidate across Pass 1 -> Pass 2 -> Pass 3 -> in-place nudge
    // that achieves `guarded === true`; only fall back to an admissible
    // unguarded candidate (preferring non-doorway `unguardedFallback` over
    // doorway `inPlaceFallback`) after all guarded passes exhaust
    // (Audit 10.2C R1B [P1], Audit 20.1 [P2]).
    let unguardedFallback: CompactVaultInteriorMoveSelection | null = null;

    if (interiorCandidates.length > 0) {
      for (let i = 0; i < interiorCandidates.length; i += 1) {
        const cand = interiorCandidates[i];
        if (cand === undefined || !cand.safe) {
          continue;
        }
        const selected = evaluateCandidate(cand.pos, true, true, []);
        if (selected !== null) {
          if (selected.guarded) {
            return selected.move;
          }
          if (unguardedFallback === null) {
            unguardedFallback = selected.move;
          }
        }
      }

      for (let i = 0; i < interiorCandidates.length; i += 1) {
        const cand = interiorCandidates[i];
        if (cand === undefined || cand.safe) {
          continue;
        }
        const plan = planInRoomEncounterNudges(cand.pos);
        if (plan === null) {
          continue;
        }
        const selected = evaluateCandidate(cand.pos, true, true, plan);
        if (selected !== null) {
          if (selected.guarded) {
            return selected.move;
          }
          if (unguardedFallback === null) {
            unguardedFallback = selected.move;
          }
        }
      }

      if (!originalSafeFromEnc) {
        for (let i = 0; i < interiorCandidates.length; i += 1) {
          const cand = interiorCandidates[i];
          if (cand === undefined || cand.safe) {
            continue;
          }
          const selected = evaluateCandidate(cand.pos, false, true, []);
          if (selected !== null) {
            if (selected.guarded) {
              return selected.move;
            }
            if (unguardedFallback === null) {
              unguardedFallback = selected.move;
            }
          }
        }
      }
    }

    let inPlaceFallback: CompactVaultInteriorMoveSelection | null = null;
    if (!originalSafeFromEnc) {
      const plan = planInRoomEncounterNudges(originalPos);
      if (plan !== null && plan.length > 0) {
        const selected = evaluateCandidate(originalPos, true, originalNonDoorway, plan);
        if (selected !== null) {
          if (selected.guarded) {
            return selected.move;
          }
          inPlaceFallback = selected.move;
        }
      }
    }

    return unguardedFallback ?? inPlaceFallback;
  }

  if (!originalSafeFromEnc) {
    // Non-doorway point-blank rescue (Audit 21.3 [P2]):
    // 1) Try in-place encounter nudge at `originalPos` first; return immediately
    //    if it achieves `guarded === true`, otherwise remember `inPlaceFallback`.
    // 2) If in-place nudge fails or stays unguarded, search remaining non-doorway
    //    `interiorCandidates` (Pass 1 safe -> Pass 2 nudge -> Pass 3 guarded-only
    //    when `!isOriginalGuarded()`), returning the first `guarded === true`
    //    solution and falling back to `inPlaceFallback ?? unguardedFallback`.
    let inPlaceFallback: CompactVaultInteriorMoveSelection | null = null;
    const plan = planInRoomEncounterNudges(originalPos);
    if (plan !== null && plan.length > 0) {
      const selected = evaluateCandidate(originalPos, true, originalNonDoorway, plan);
      if (selected !== null) {
        if (selected.guarded) {
          return selected.move;
        }
        inPlaceFallback = selected.move;
      }
    }

    let unguardedFallback: CompactVaultInteriorMoveSelection | null = null;
    if (interiorCandidates.length > 0) {
      for (let i = 0; i < interiorCandidates.length; i += 1) {
        const cand = interiorCandidates[i];
        if (
          cand === undefined ||
          !cand.safe ||
          (cand.pos.x === originalPos.x && cand.pos.y === originalPos.y)
        ) {
          continue;
        }
        const selected = evaluateCandidate(cand.pos, true, true, []);
        if (selected !== null) {
          if (selected.guarded) {
            return selected.move;
          }
          if (unguardedFallback === null) {
            unguardedFallback = selected.move;
          }
        }
      }

      for (let i = 0; i < interiorCandidates.length; i += 1) {
        const cand = interiorCandidates[i];
        if (
          cand === undefined ||
          cand.safe ||
          (cand.pos.x === originalPos.x && cand.pos.y === originalPos.y)
        ) {
          continue;
        }
        const candPlan = planInRoomEncounterNudges(cand.pos);
        if (candPlan === null) {
          continue;
        }
        const selected = evaluateCandidate(cand.pos, true, true, candPlan);
        if (selected !== null) {
          if (selected.guarded) {
            return selected.move;
          }
          if (unguardedFallback === null) {
            unguardedFallback = selected.move;
          }
        }
      }

      if (!isOriginalGuarded()) {
        for (let i = 0; i < interiorCandidates.length; i += 1) {
          const cand = interiorCandidates[i];
          if (
            cand === undefined ||
            cand.safe ||
            (cand.pos.x === originalPos.x && cand.pos.y === originalPos.y)
          ) {
            continue;
          }
          const selected = evaluateCandidate(cand.pos, false, true, []);
          if (selected !== null && selected.guarded) {
            return selected.move;
          }
        }
      }
    }

    return inPlaceFallback ?? unguardedFallback;
  }

  return null;
}

function safeInt(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.floor(value);
}

function randInt(rng: DungeonRng, min: number, maxInclusive: number): number {
  if (maxInclusive <= min) {
    return min;
  }
  return clamp(Math.floor(rng.nextInt(min, maxInclusive)), min, maxInclusive);
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function shuffleInPlace<T>(items: T[], rng: DungeonRng): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randInt(rng, 0, i);
    const tmp = items[i];
    const swap = items[j];
    if (tmp !== undefined && swap !== undefined) {
      items[i] = swap;
      items[j] = tmp;
    }
  }
}

/** Returns the tile at `(x, y)`, or `'wall'` when out of bounds, non-integer, corrupted, or malformed floor. */
export function tileAt(floor: DungeonFloor, x: number, y: number): TileKind {
  if (floor === null || floor === undefined || typeof floor !== 'object') {
    return 'wall';
  }
  let width: number;
  let height: number;
  let tiles: readonly TileKind[];
  let tilesLength: number;
  try {
    if (Array.isArray(floor)) {
      return 'wall';
    }
    width = floor.width;
    height = floor.height;
    tiles = floor.tiles;
    if (!Array.isArray(tiles)) {
      return 'wall';
    }
    tilesLength = tiles.length;
  } catch {
    return 'wall';
  }
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    tilesLength !== width * height ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    x >= width ||
    y < 0 ||
    y >= height
  ) {
    return 'wall';
  }
  let raw: unknown;
  try {
    raw = tiles[y * width + x];
  } catch {
    return 'wall';
  }
  return raw === 'floor' || raw === 'corridor' || raw === 'stairs_down'
    ? raw
    : 'wall';
}

/** Returns `true` iff `(x, y)` is in bounds and not a wall. */
export function isWalkable(floor: DungeonFloor, x: number, y: number): boolean {
  return tileAt(floor, x, y) !== 'wall';
}

function overlapsAny(
  x: number,
  y: number,
  w: number,
  h: number,
  rooms: readonly MutableRoom[],
  padding: number,
): boolean {
  for (const r of rooms) {
    const separated =
      x + w + padding <= r.x ||
      r.x + r.width + padding <= x ||
      y + h + padding <= r.y ||
      r.y + r.height + padding <= y;
    if (!separated) {
      return true;
    }
  }
  return false;
}

function createRoom(
  id: number,
  x: number,
  y: number,
  width: number,
  height: number,
): MutableRoom {
  return {
    id,
    x,
    y,
    width,
    height,
    center: {
      x: x + Math.floor(width / 2),
      y: y + Math.floor(height / 2),
    },
    kind: 'normal',
  };
}

function placeRooms(
  width: number,
  height: number,
  targetRooms: number,
  rng: DungeonRng,
): MutableRoom[] {
  const rooms: MutableRoom[] = [];
  const maxRoomW = clamp(Math.floor((width - 4) / 3), 4, 9);
  const maxRoomH = clamp(Math.floor((height - 4) / 3), 4, 7);
  const minRoomW = Math.min(4, maxRoomW);
  const minRoomH = Math.min(4, maxRoomH);

  const maxAttempts = targetRooms * 36;
  const relaxThreshold = Math.floor(maxAttempts / 2);

  for (let attempt = 0; attempt < maxAttempts && rooms.length < targetRooms; attempt++) {
    const rw = randInt(rng, minRoomW, maxRoomW);
    const rh = randInt(rng, minRoomH, maxRoomH);
    const maxX = width - rw - 2;
    const maxY = height - rh - 2;
    if (maxX < 1 || maxY < 1) {
      continue;
    }
    const rx = randInt(rng, 1, maxX);
    const ry = randInt(rng, 1, maxY);
    const padding = attempt < relaxThreshold ? 2 : 1;

    if (!overlapsAny(rx, ry, rw, rh, rooms, padding)) {
      rooms.push(createRoom(rooms.length, rx, ry, rw, rh));
    }
  }

  // Deterministic scan fallback guarantees >= 5 rooms on standard maps even
  // under pathological RNG streams (e.g. constant zero).
  const minRequired = Math.min(targetRooms, 5);
  if (rooms.length < minRequired) {
    const fallbackSizes: readonly (readonly [number, number])[] = [
      [5, 4],
      [4, 4],
      [3, 3],
    ];
    for (const [fw, fh] of fallbackSizes) {
      for (let ry = 1; ry <= height - fh - 1 && rooms.length < minRequired; ry++) {
        for (let rx = 1; rx <= width - fw - 1 && rooms.length < minRequired; rx++) {
          if (!overlapsAny(rx, ry, fw, fh, rooms, 1)) {
            rooms.push(createRoom(rooms.length, rx, ry, fw, fh));
          }
        }
      }
    }
    // Last-resort clean grid layout when random rooms jammed a compact floor.
    if (rooms.length < minRequired) {
      rooms.length = 0;
      const cellW = 4; // 3-wide room + 1-tile wall
      const cellH = 4; // 3-tall room + 1-tile wall
      for (let ry = 1; ry + 3 <= height - 1 && rooms.length < minRequired; ry += cellH) {
        for (let rx = 1; rx + 3 <= width - 1 && rooms.length < minRequired; rx += cellW) {
          rooms.push(createRoom(rooms.length, rx, ry, 3, 3));
        }
      }
    }
  }

  return rooms;
}

function carveRoom(tiles: TileKind[], width: number, room: MutableRoom): void {
  for (let y = room.y; y < room.y + room.height; y++) {
    const rowOffset = y * width;
    for (let x = room.x; x < room.x + room.width; x++) {
      tiles[rowOffset + x] = 'floor';
    }
  }
}

function collectLCorridorPoints(
  from: Point,
  to: Point,
  horizontalFirst: boolean,
): Point[] {
  const pts: Point[] = [];
  let cx = from.x;
  let cy = from.y;
  pts.push({ x: cx, y: cy });

  if (horizontalFirst) {
    const stepX = to.x >= cx ? 1 : -1;
    while (cx !== to.x) {
      cx += stepX;
      pts.push({ x: cx, y: cy });
    }
    const stepY = to.y >= cy ? 1 : -1;
    while (cy !== to.y) {
      cy += stepY;
      pts.push({ x: cx, y: cy });
    }
  } else {
    const stepY = to.y >= cy ? 1 : -1;
    while (cy !== to.y) {
      cy += stepY;
      pts.push({ x: cx, y: cy });
    }
    const stepX = to.x >= cx ? 1 : -1;
    while (cx !== to.x) {
      cx += stepX;
      pts.push({ x: cx, y: cy });
    }
  }

  return pts;
}

function countNewWallTiles(
  tiles: readonly TileKind[],
  width: number,
  pts: readonly Point[],
): number {
  let count = 0;
  for (const p of pts) {
    if (tiles[p.y * width + p.x] === 'wall') {
      count++;
    }
  }
  return count;
}

function countExistingCorridorTiles(
  tiles: readonly TileKind[],
  width: number,
  pts: readonly Point[],
): number {
  let count = 0;
  for (const p of pts) {
    if (tiles[p.y * width + p.x] === 'corridor') {
      count++;
    }
  }
  return count;
}

function carveCorridorPoints(
  tiles: TileKind[],
  width: number,
  pts: readonly Point[],
): void {
  for (const p of pts) {
    const idx = p.y * width + p.x;
    if (tiles[idx] === 'wall') {
      tiles[idx] = 'corridor';
    }
  }
}

function appendOrthogonalSegment(
  pts: Point[],
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): void {
  let cx = fromX;
  let cy = fromY;
  const stepX = toX >= cx ? 1 : -1;
  while (cx !== toX) {
    cx += stepX;
    pts.push({ x: cx, y: cy });
  }
  const stepY = toY >= cy ? 1 : -1;
  while (cy !== toY) {
    cy += stepY;
    pts.push({ x: cx, y: cy });
  }
}

/**
 * Builds a 2-bend orthogonal corridor via `midY` or `midX`.
 * Returns `null` when out of interior bounds or when endpoints are collinear
 * along the chosen bend axis (preventing self-retracing dead-end fold-back stubs).
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function collectTwoBendCorridorPoints(
  from: Point,
  to: Point,
  axis: 'midY' | 'midX',
  midVal: number,
  width: number,
  height: number,
): Point[] | null {
  if (axis === 'midY') {
    if (midVal < 1 || midVal > height - 2 || from.x === to.x) {
      return null;
    }
    const pts: Point[] = [{ x: from.x, y: from.y }];
    appendOrthogonalSegment(pts, from.x, from.y, from.x, midVal);
    appendOrthogonalSegment(pts, from.x, midVal, to.x, midVal);
    appendOrthogonalSegment(pts, to.x, midVal, to.x, to.y);
    return pts;
  }
  if (midVal < 1 || midVal > width - 2 || from.y === to.y) {
    return null;
  }
  const pts: Point[] = [{ x: from.x, y: from.y }];
  appendOrthogonalSegment(pts, from.x, from.y, midVal, from.y);
  appendOrthogonalSegment(pts, midVal, from.y, midVal, to.y);
  appendOrthogonalSegment(pts, midVal, to.y, to.x, to.y);
  return pts;
}

interface BossHallBorderImpact {
  readonly maxRun: number;
  readonly sumSqRuns: number;
  readonly newBorderCarves: number;
}

function measureBossHallBorderImpact(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  bossRoom: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
  pts: readonly Point[],
): BossHallBorderImpact {
  const bx0 = bossRoom.x;
  const bx1 = bossRoom.x + bossRoom.width - 1;
  const by0 = bossRoom.y;
  const by1 = bossRoom.y + bossRoom.height - 1;

  const carvedBorderKeys = new Set<number>();
  for (const p of pts) {
    const onHorizBorder =
      (p.y === by0 - 1 || p.y === by1 + 1) && p.x >= bx0 && p.x <= bx1;
    const onVertBorder =
      (p.x === bx0 - 1 || p.x === bx1 + 1) && p.y >= by0 && p.y <= by1;
    if (onHorizBorder || onVertBorder) {
      carvedBorderKeys.add(p.y * width + p.x);
    }
  }

  let newBorderCarves = 0;
  for (const key of carvedBorderKeys) {
    if (tiles[key] === 'wall') {
      newBorderCarves += 1;
    }
  }

  let maxRun = 0;
  let sumSqRuns = 0;
  const scanEdge = (
    startX: number,
    startY: number,
    dx: number,
    dy: number,
    len: number,
  ): void => {
    let curRun = 0;
    for (let i = 0; i < len; i += 1) {
      const x = startX + dx * i;
      const y = startY + dy * i;
      const inBounds = x >= 0 && x < width && y >= 0 && y < height;
      const key = y * width + x;
      const open =
        inBounds && (tiles[key] !== 'wall' || carvedBorderKeys.has(key));
      if (open) {
        curRun += 1;
      } else if (curRun > 0) {
        if (curRun > maxRun) maxRun = curRun;
        sumSqRuns += curRun * curRun;
        curRun = 0;
      }
    }
    if (curRun > 0) {
      if (curRun > maxRun) maxRun = curRun;
      sumSqRuns += curRun * curRun;
    }
  };

  scanEdge(bx0, by0 - 1, 1, 0, bossRoom.width);
  scanEdge(bx0, by1 + 1, 1, 0, bossRoom.width);
  scanEdge(bx0 - 1, by0, 0, 1, bossRoom.height);
  scanEdge(bx1 + 1, by0, 0, 1, bossRoom.height);

  return { maxRun, sumSqRuns, newBorderCarves };
}

/**
 * Selects a Boss-Hall-safe corridor route when `originalPts` would carve a
 * `>= 2`-tile perimeter wall gash along `bossRoom`.
 * @internal Exported solely for deterministic unit verification (not re-exported by `dungeon/index.ts`).
 */
export function chooseBossSafeCorridorPoints(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  bossRoom: Pick<Room, 'x' | 'y' | 'width' | 'height' | 'center'>,
  from: Point,
  to: Point,
  originalPts: Point[],
  preferHorizFirst: boolean,
  mode: 'mst' | 'loop',
  minNewWalls = 0,
): Point[] {
  const originalImpact = measureBossHallBorderImpact(
    tiles,
    width,
    height,
    bossRoom,
    originalPts,
  );
  // Preserve original corridor routing bit-identically whenever it does not carve
  // a >= 2-tile perimeter wall gash along the Boss Hall.
  if (originalImpact.maxRun < 2) {
    return originalPts;
  }

  const horizPts = collectLCorridorPoints(from, to, true);
  const vertPts = collectLCorridorPoints(from, to, false);
  const endpointsTouchBoss =
    pointInRoom(from, bossRoom) || pointInRoom(to, bossRoom);
  const baseManhattan = manhattan(from, to);

  interface CorridorOption {
    readonly pts: Point[];
    readonly meetsMinWalls: boolean;
    readonly maxRun: number;
    readonly sumSqRuns: number;
    readonly throughBossPenalty: number;
    readonly overlap: number;
    readonly newWalls: number;
    readonly lengthPenalty: number;
    readonly tieOrder: number;
  }

  const scoreOption = (pts: Point[], tieOrder: number): CorridorOption => {
    const impact = measureBossHallBorderImpact(tiles, width, height, bossRoom, pts);
    const newWalls = countNewWallTiles(tiles, width, pts);
    const overlap = countExistingCorridorTiles(tiles, width, pts);
    return {
      pts,
      meetsMinWalls: newWalls >= minNewWalls,
      maxRun: impact.maxRun,
      sumSqRuns: impact.sumSqRuns,
      throughBossPenalty: endpointsTouchBoss ? 0 : impact.newBorderCarves,
      overlap,
      newWalls,
      lengthPenalty: Math.max(0, pts.length - 1 - baseManhattan),
      tieOrder,
    };
  };

  const options: CorridorOption[] = [
    scoreOption(horizPts, preferHorizFirst ? 0 : 1),
    scoreOption(vertPts, preferHorizFirst ? 1 : 0),
  ];

  const needsDetour = !options.some(
    (opt) => opt.meetsMinWalls && opt.maxRun <= 1,
  );
  if (needsDetour) {
    const bx0 = bossRoom.x;
    const bx1 = bossRoom.x + bossRoom.width - 1;
    const by0 = bossRoom.y;
    const by1 = bossRoom.y + bossRoom.height - 1;

    const midYCandidates: readonly number[] = [
      by0 - 2,
      by1 + 2,
      from.y - 1,
      from.y + 1,
      to.y - 1,
      to.y + 1,
      Math.floor((from.y + to.y) / 2),
      bossRoom.center.y,
    ];
    const seenMidY = new Set<number>();
    let orderIdx = 2;
    for (const midY of midYCandidates) {
      if (
        midY < 1 ||
        midY > height - 2 ||
        midY === by0 - 1 ||
        midY === by1 + 1 ||
        seenMidY.has(midY)
      ) {
        continue;
      }
      seenMidY.add(midY);
      const pts = collectTwoBendCorridorPoints(from, to, 'midY', midY, width, height);
      if (pts !== null) {
        options.push(scoreOption(pts, orderIdx++));
      }
    }

    const midXCandidates: readonly number[] = [
      bx0 - 2,
      bx1 + 2,
      from.x - 1,
      from.x + 1,
      to.x - 1,
      to.x + 1,
      Math.floor((from.x + to.x) / 2),
      bossRoom.center.x,
    ];
    const seenMidX = new Set<number>();
    for (const midX of midXCandidates) {
      if (
        midX < 1 ||
        midX > width - 2 ||
        midX === bx0 - 1 ||
        midX === bx1 + 1 ||
        seenMidX.has(midX)
      ) {
        continue;
      }
      seenMidX.add(midX);
      const pts = collectTwoBendCorridorPoints(from, to, 'midX', midX, width, height);
      if (pts !== null) {
        options.push(scoreOption(pts, orderIdx++));
      }
    }
  }

  let best = options[0];
  for (let i = 1; i < options.length; i += 1) {
    const cand = options[i];
    if (cand === undefined || best === undefined) continue;
    if (cand.meetsMinWalls !== best.meetsMinWalls) {
      if (cand.meetsMinWalls) best = cand;
      continue;
    }
    if (cand.maxRun !== best.maxRun) {
      if (cand.maxRun < best.maxRun) best = cand;
      continue;
    }
    if (cand.sumSqRuns !== best.sumSqRuns) {
      if (cand.sumSqRuns < best.sumSqRuns) best = cand;
      continue;
    }
    if (cand.throughBossPenalty !== best.throughBossPenalty) {
      if (cand.throughBossPenalty < best.throughBossPenalty) best = cand;
      continue;
    }
    if (mode === 'loop') {
      if (cand.overlap !== best.overlap) {
        if (cand.overlap < best.overlap) best = cand;
        continue;
      }
      if (cand.lengthPenalty !== best.lengthPenalty) {
        if (cand.lengthPenalty < best.lengthPenalty) best = cand;
        continue;
      }
      if (cand.newWalls !== best.newWalls) {
        if (cand.newWalls > best.newWalls) best = cand;
        continue;
      }
    } else {
      if (cand.lengthPenalty !== best.lengthPenalty) {
        if (cand.lengthPenalty < best.lengthPenalty) best = cand;
        continue;
      }
    }
    if (cand.tieOrder < best.tieOrder) {
      best = cand;
    }
  }

  return best !== undefined ? best.pts : horizPts;
}

function computeGridDistances(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  start: Point,
  maxDistance: number = Number.POSITIVE_INFINITY,
  tileCode: Uint8Array | null = null,
  blockedMask: Uint8Array | null = null,
): Int32Array {
  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);

  const startIdx = start.y * width + start.x;
  if (
    tileCode !== null
      ? (tileCode[startIdx] ?? 0) === 0
      : tiles[startIdx] === undefined || tiles[startIdx] === 'wall'
  ) {
    return dist;
  }

  const queue = new Int32Array(total);
  const lastRowStart = total - width;
  const maxX = width - 1;
  let head = 0;
  let tail = 0;
  dist[startIdx] = 0;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++] ?? -1;
    if (cur < 0) {
      break;
    }
    const curDist = dist[cur] ?? -1;
    if (curDist >= maxDistance) {
      continue;
    }
    const nextDist = curDist + 1;
    const cx = cur % width;

    // Up
    if (cur >= width) {
      const nIdx = cur - width;
      if (
        dist[nIdx] === -1 &&
        (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
      ) {
        dist[nIdx] = nextDist;
        if (blockedMask === null || blockedMask[nIdx] === 0) {
          queue[tail++] = nIdx;
        }
      }
    }
    // Right
    if (cx < maxX) {
      const nIdx = cur + 1;
      if (
        dist[nIdx] === -1 &&
        (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
      ) {
        dist[nIdx] = nextDist;
        if (blockedMask === null || blockedMask[nIdx] === 0) {
          queue[tail++] = nIdx;
        }
      }
    }
    // Down
    if (cur < lastRowStart) {
      const nIdx = cur + width;
      if (
        dist[nIdx] === -1 &&
        (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
      ) {
        dist[nIdx] = nextDist;
        if (blockedMask === null || blockedMask[nIdx] === 0) {
          queue[tail++] = nIdx;
        }
      }
    }
    // Left
    if (cx > 0) {
      const nIdx = cur - 1;
      if (
        dist[nIdx] === -1 &&
        (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
      ) {
        dist[nIdx] = nextDist;
        if (blockedMask === null || blockedMask[nIdx] === 0) {
          queue[tail++] = nIdx;
        }
      }
    }
  }

  return dist;
}

function findGridDistanceWithinLimit(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  startIdx: number,
  targetIdx: number,
  maxDistance: number,
  stamp: Int32Array,
  distBuf: Int32Array,
  queue: Int32Array,
  epochState: { value: number },
): number {
  const startTile = tiles[startIdx];
  if (startTile === undefined || startTile === 'wall') {
    return -1;
  }
  if (startIdx === targetIdx) {
    return 0;
  }
  if (maxDistance <= 0) {
    return -1;
  }
  const total = width * height;
  const lastRowStart = total - width;
  const maxX = width - 1;
  epochState.value++;
  const epoch = epochState.value;

  let head = 0;
  let tail = 0;
  stamp[startIdx] = epoch;
  distBuf[startIdx] = 0;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++] ?? -1;
    if (cur < 0) break;
    const curDist = distBuf[cur] ?? 0;
    if (curDist >= maxDistance) {
      continue;
    }
    const nextDist = curDist + 1;
    const cx = cur % width;

    if (cur >= width) {
      const nIdx = cur - width;
      if (stamp[nIdx] !== epoch && tiles[nIdx] !== 'wall') {
        if (nIdx === targetIdx) return nextDist;
        stamp[nIdx] = epoch;
        distBuf[nIdx] = nextDist;
        queue[tail++] = nIdx;
      }
    }
    if (cx < maxX) {
      const nIdx = cur + 1;
      if (stamp[nIdx] !== epoch && tiles[nIdx] !== 'wall') {
        if (nIdx === targetIdx) return nextDist;
        stamp[nIdx] = epoch;
        distBuf[nIdx] = nextDist;
        queue[tail++] = nIdx;
      }
    }
    if (cur < lastRowStart) {
      const nIdx = cur + width;
      if (stamp[nIdx] !== epoch && tiles[nIdx] !== 'wall') {
        if (nIdx === targetIdx) return nextDist;
        stamp[nIdx] = epoch;
        distBuf[nIdx] = nextDist;
        queue[tail++] = nIdx;
      }
    }
    if (cx > 0) {
      const nIdx = cur - 1;
      if (stamp[nIdx] !== epoch && tiles[nIdx] !== 'wall') {
        if (nIdx === targetIdx) return nextDist;
        stamp[nIdx] = epoch;
        distBuf[nIdx] = nextDist;
        queue[tail++] = nIdx;
      }
    }
  }

  return -1;
}

interface WalkableArticulationResult {
  readonly disc: Int32Array;
  readonly isArticulation: Uint8Array;
  readonly walkableDeg: Uint8Array;
}

interface WalkableArticulationScratch {
  readonly disc: Int32Array;
  readonly low: Int32Array;
  readonly parent: Int32Array;
  readonly isArticulation: Uint8Array;
  readonly walkableDeg: Uint8Array;
  readonly dfsNode: Int32Array;
  readonly dfsDir: Int32Array;
  readonly subReq: Int32Array;
}

interface WalkableArticulationWork {
  readonly low: Int32Array;
  readonly parent: Int32Array;
  readonly dfsNode: Int32Array;
  readonly dfsDir: Int32Array;
  readonly subReq: Int32Array;
}

function createWalkableArticulationWork(totalTiles: number): WalkableArticulationWork {
  return {
    low: new Int32Array(totalTiles),
    parent: new Int32Array(totalTiles),
    dfsNode: new Int32Array(totalTiles),
    dfsDir: new Int32Array(totalTiles),
    subReq: new Int32Array(totalTiles),
  };
}

function createWalkableArticulationScratch(
  totalTiles: number,
  sharedWork?: WalkableArticulationWork,
): WalkableArticulationScratch {
  const work = sharedWork ?? createWalkableArticulationWork(totalTiles);
  return {
    disc: new Int32Array(totalTiles),
    low: work.low,
    parent: work.parent,
    isArticulation: new Uint8Array(totalTiles),
    walkableDeg: new Uint8Array(totalTiles),
    dfsNode: work.dfsNode,
    dfsDir: work.dfsDir,
    subReq: work.subReq,
  };
}

function computeWalkableArticulation(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  startIdx: number,
  blockedMask: Uint8Array | null = null,
  tileCode: Uint8Array | null = null,
  scratch: WalkableArticulationScratch | null = null,
  requiredMask: Uint8Array | null = null,
  cutsRequiredOut: Uint8Array | null = null,
  computeDeg = true,
): WalkableArticulationResult {
  const totalTiles = width * height;
  const disc = scratch !== null ? scratch.disc : new Int32Array(totalTiles);
  const low = scratch !== null ? scratch.low : new Int32Array(totalTiles);
  const parent = scratch !== null ? scratch.parent : new Int32Array(totalTiles);
  const isArticulation =
    scratch !== null ? scratch.isArticulation : new Uint8Array(totalTiles);
  const walkableDeg =
    scratch !== null ? scratch.walkableDeg : new Uint8Array(totalTiles);
  const dfsNode = scratch !== null ? scratch.dfsNode : new Int32Array(totalTiles);
  const dfsDir = scratch !== null ? scratch.dfsDir : new Int32Array(totalTiles);
  const trackRequired = requiredMask !== null && cutsRequiredOut !== null;
  const subReq = trackRequired
    ? scratch !== null
      ? scratch.subReq
      : new Int32Array(totalTiles)
    : null;

  // Note: when reusing `scratch`, only `disc` (and `walkableDeg` if `computeDeg`)
  // is bulk-zeroed; `isArticulation` and `cutsRequiredOut` are zeroed per-vertex
  // on DFS discovery (`disc[v] > 0`), so callers MUST guard reads with `disc[idx] > 0`.
  if (scratch !== null) {
    disc.fill(0);
    if (computeDeg) {
      walkableDeg.fill(0);
    }
  }

  const startWalkable =
    tileCode !== null
      ? (tileCode[startIdx] ?? 0) !== 0
      : tiles[startIdx] !== undefined && tiles[startIdx] !== 'wall';
  if (
    startWalkable &&
    (blockedMask === null || blockedMask[startIdx] === 0)
  ) {
    const lastRowStart = totalTiles - width;
    const maxX = width - 1;
    let timer = 1;
    let top = 0;
    let rootChildren = 0;
    disc[startIdx] = timer;
    low[startIdx] = timer;
    parent[startIdx] = -1;
    isArticulation[startIdx] = 0;
    if (cutsRequiredOut !== null) {
      cutsRequiredOut[startIdx] = 0;
    }
    dfsNode[0] = startIdx;
    dfsDir[0] = 0;
    if (subReq !== null && requiredMask !== null) {
      subReq[startIdx] = requiredMask[startIdx] === 1 ? 1 : 0;
    }

    while (top >= 0) {
      const u = dfsNode[top] ?? -1;
      const dirIdx = dfsDir[top] ?? 4;
      if (u < 0) {
        top--;
        continue;
      }
      if (dirIdx < 4) {
        dfsDir[top] = dirIdx + 1;
        let nIdx = -1;
        if (dirIdx === 0) {
          if (u >= width) nIdx = u - width;
        } else if (dirIdx === 1) {
          if (u % width < maxX) nIdx = u + 1;
        } else if (dirIdx === 2) {
          if (u < lastRowStart) nIdx = u + width;
        } else {
          if (u % width > 0) nIdx = u - 1;
        }
        if (nIdx < 0) {
          continue;
        }
        if (blockedMask !== null && blockedMask[nIdx] === 1) {
          continue;
        }
        if (
          tileCode !== null
            ? tileCode[nIdx] === 0
            : tiles[nIdx] === undefined || tiles[nIdx] === 'wall'
        ) {
          continue;
        }
        if (computeDeg) {
          walkableDeg[u] = (walkableDeg[u] ?? 0) + 1;
        }

        const nDisc = disc[nIdx] ?? 0;
        if (nDisc === 0) {
          parent[nIdx] = u;
          isArticulation[nIdx] = 0;
          if (cutsRequiredOut !== null) {
            cutsRequiredOut[nIdx] = 0;
          }
          if (u === startIdx) {
            rootChildren++;
          }
          timer++;
          disc[nIdx] = timer;
          low[nIdx] = timer;
          if (subReq !== null && requiredMask !== null) {
            subReq[nIdx] = requiredMask[nIdx] === 1 ? 1 : 0;
          }
          top++;
          dfsNode[top] = nIdx;
          dfsDir[top] = 0;
        } else if (nIdx !== (parent[u] ?? -1)) {
          const uLow = low[u] ?? timer;
          if (nDisc < uLow) {
            low[u] = nDisc;
          }
        }
      } else {
        top--;
        const p = parent[u] ?? -1;
        if (p !== -1) {
          const uLow = low[u] ?? 0;
          const pLow = low[p] ?? 0;
          if (uLow < pLow) {
            low[p] = uLow;
          }
          const uSubReq = subReq !== null ? (subReq[u] ?? 0) : 0;
          if (subReq !== null) {
            subReq[p] = (subReq[p] ?? 0) + uSubReq;
          }
          if (p !== startIdx && uLow >= (disc[p] ?? 0)) {
            isArticulation[p] = 1;
            if (cutsRequiredOut !== null && uSubReq > 0) {
              cutsRequiredOut[p] = 1;
            }
          }
        }
      }
    }

    if (rootChildren > 1) {
      isArticulation[startIdx] = 1;
    }
  }

  return { disc, isArticulation, walkableDeg };
}

interface GraphDetourSpan {
  readonly maxDist: number;
  readonly minDist: number;
}

function computeGraphDetourSpan(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  candX: number,
  candY: number,
  blocked: Uint8Array,
  detourStamp: Int32Array,
  detourDistBuf: Int32Array,
  detourQueue: Int32Array,
  neighborScratch: Int32Array,
  neighborDxScratch: Int32Array,
  neighborDyScratch: Int32Array,
  epochState: { value: number },
  tileCode: Uint8Array | null = null,
  maxBfsDepth: number = Number.MAX_SAFE_INTEGER,
  knownConnected = false,
): GraphDetourSpan {
  const isOpenWalkable = (x: number, y: number): boolean => {
    if (x < 0 || x >= width || y < 0 || y >= height) {
      return false;
    }
    const cIdx = y * width + x;
    if (blocked[cIdx] !== 0) {
      return false;
    }
    return tileCode !== null
      ? tileCode[cIdx] !== 0
      : tiles[cIdx] !== undefined && tiles[cIdx] !== 'wall';
  };

  const candIdx = candY * width + candX;
  let neighborCount = 0;
  if (candY > 0) {
    const nIdx = candIdx - width;
    if (
      blocked[nIdx] === 0 &&
      (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
    ) {
      neighborScratch[neighborCount] = nIdx;
      neighborDxScratch[neighborCount] = 0;
      neighborDyScratch[neighborCount] = -1;
      neighborCount++;
    }
  }
  if (candX + 1 < width) {
    const nIdx = candIdx + 1;
    if (
      blocked[nIdx] === 0 &&
      (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
    ) {
      neighborScratch[neighborCount] = nIdx;
      neighborDxScratch[neighborCount] = 1;
      neighborDyScratch[neighborCount] = 0;
      neighborCount++;
    }
  }
  if (candY + 1 < height) {
    const nIdx = candIdx + width;
    if (
      blocked[nIdx] === 0 &&
      (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
    ) {
      neighborScratch[neighborCount] = nIdx;
      neighborDxScratch[neighborCount] = 0;
      neighborDyScratch[neighborCount] = 1;
      neighborCount++;
    }
  }
  if (candX > 0) {
    const nIdx = candIdx - 1;
    if (
      blocked[nIdx] === 0 &&
      (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
    ) {
      neighborScratch[neighborCount] = nIdx;
      neighborDxScratch[neighborCount] = -1;
      neighborDyScratch[neighborCount] = 0;
      neighborCount++;
    }
  }
  if (neighborCount < 2) {
    return { maxDist: -1, minDist: -1 };
  }

  if (neighborCount === 2) {
    const sx = (neighborDxScratch[0] ?? 0) + (neighborDxScratch[1] ?? 0);
    const sy = (neighborDyScratch[0] ?? 0) + (neighborDyScratch[1] ?? 0);
    if ((sx !== 0 || sy !== 0) && isOpenWalkable(candX + sx, candY + sy)) {
      return { maxDist: 2, minDist: 2 };
    }
    // On a 4-connected grid graph, two neighbors of `cand` have identical (x+y) parity,
    // so if no 2-step corner bypass exists and `cand` is known not to disconnect them,
    // their shortest bypass distance is guaranteed even and >= 4.
    if (knownConnected && maxBfsDepth <= 4) {
      return { maxDist: 4, minDist: 4 };
    }
  } else if (neighborCount === 3) {
    const mx = -(
      (neighborDxScratch[0] ?? 0) +
      (neighborDxScratch[1] ?? 0) +
      (neighborDxScratch[2] ?? 0)
    );
    const my = -(
      (neighborDyScratch[0] ?? 0) +
      (neighborDyScratch[1] ?? 0) +
      (neighborDyScratch[2] ?? 0)
    );
    if (
      isOpenWalkable(candX - mx - my, candY - my + mx) &&
      isOpenWalkable(candX - mx + my, candY - my - mx)
    ) {
      return { maxDist: 4, minDist: 2 };
    }
  } else if (
    isOpenWalkable(candX - 1, candY - 1) &&
    isOpenWalkable(candX + 1, candY - 1) &&
    isOpenWalkable(candX + 1, candY + 1) &&
    isOpenWalkable(candX - 1, candY + 1)
  ) {
    return { maxDist: 4, minDist: 2 };
  }

  const total = width * height;
  const lastRowStart = total - width;
  const maxX = width - 1;
  const prevBlocked = blocked[candIdx] ?? 0;
  blocked[candIdx] = 1;

  // Exact bidirectional BFS for degree-2 tiles (expands smaller frontier one layer
  // at a time using opposite ends of `detourQueue`, visiting ~4-5x fewer tiles).
  if (neighborCount === 2 && maxBfsDepth === Number.MAX_SAFE_INTEGER) {
    const n0 = neighborScratch[0] ?? -1;
    const n1 = neighborScratch[1] ?? -1;
    const epochA = ++epochState.value;
    const epochB = ++epochState.value;
    let headA = 0;
    let tailA = 0;
    let headB = total - 1;
    let tailB = total - 1;
    let distA = 0;
    let distB = 0;

    detourStamp[n0] = epochA;
    detourQueue[tailA++] = n0;
    detourStamp[n1] = epochB;
    detourQueue[tailB--] = n1;

    while (headA < tailA && headB > tailB) {
      if (tailA - headA <= headB - tailB) {
        const layerEnd = tailA;
        distA++;
        while (headA < layerEnd) {
          const cur = detourQueue[headA++] ?? -1;
          if (cur < 0) break;
          const cx = cur % width;

          if (cur >= width) {
            const nIdx = cur - width;
            if (
              blocked[nIdx] === 0 &&
              (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
            ) {
              const st = detourStamp[nIdx];
              if (st === epochB) {
                blocked[candIdx] = prevBlocked;
                const d = distA + distB;
                return { maxDist: d, minDist: d };
              }
              if (st !== epochA) {
                detourStamp[nIdx] = epochA;
                detourQueue[tailA++] = nIdx;
              }
            }
          }
          if (cx < maxX) {
            const nIdx = cur + 1;
            if (
              blocked[nIdx] === 0 &&
              (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
            ) {
              const st = detourStamp[nIdx];
              if (st === epochB) {
                blocked[candIdx] = prevBlocked;
                const d = distA + distB;
                return { maxDist: d, minDist: d };
              }
              if (st !== epochA) {
                detourStamp[nIdx] = epochA;
                detourQueue[tailA++] = nIdx;
              }
            }
          }
          if (cur < lastRowStart) {
            const nIdx = cur + width;
            if (
              blocked[nIdx] === 0 &&
              (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
            ) {
              const st = detourStamp[nIdx];
              if (st === epochB) {
                blocked[candIdx] = prevBlocked;
                const d = distA + distB;
                return { maxDist: d, minDist: d };
              }
              if (st !== epochA) {
                detourStamp[nIdx] = epochA;
                detourQueue[tailA++] = nIdx;
              }
            }
          }
          if (cx > 0) {
            const nIdx = cur - 1;
            if (
              blocked[nIdx] === 0 &&
              (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
            ) {
              const st = detourStamp[nIdx];
              if (st === epochB) {
                blocked[candIdx] = prevBlocked;
                const d = distA + distB;
                return { maxDist: d, minDist: d };
              }
              if (st !== epochA) {
                detourStamp[nIdx] = epochA;
                detourQueue[tailA++] = nIdx;
              }
            }
          }
        }
      } else {
        const layerEnd = tailB;
        distB++;
        while (headB > layerEnd) {
          const cur = detourQueue[headB--] ?? -1;
          if (cur < 0) break;
          const cx = cur % width;

          if (cur >= width) {
            const nIdx = cur - width;
            if (
              blocked[nIdx] === 0 &&
              (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
            ) {
              const st = detourStamp[nIdx];
              if (st === epochA) {
                blocked[candIdx] = prevBlocked;
                const d = distA + distB;
                return { maxDist: d, minDist: d };
              }
              if (st !== epochB) {
                detourStamp[nIdx] = epochB;
                detourQueue[tailB--] = nIdx;
              }
            }
          }
          if (cx < maxX) {
            const nIdx = cur + 1;
            if (
              blocked[nIdx] === 0 &&
              (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
            ) {
              const st = detourStamp[nIdx];
              if (st === epochA) {
                blocked[candIdx] = prevBlocked;
                const d = distA + distB;
                return { maxDist: d, minDist: d };
              }
              if (st !== epochB) {
                detourStamp[nIdx] = epochB;
                detourQueue[tailB--] = nIdx;
              }
            }
          }
          if (cur < lastRowStart) {
            const nIdx = cur + width;
            if (
              blocked[nIdx] === 0 &&
              (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
            ) {
              const st = detourStamp[nIdx];
              if (st === epochA) {
                blocked[candIdx] = prevBlocked;
                const d = distA + distB;
                return { maxDist: d, minDist: d };
              }
              if (st !== epochB) {
                detourStamp[nIdx] = epochB;
                detourQueue[tailB--] = nIdx;
              }
            }
          }
          if (cx > 0) {
            const nIdx = cur - 1;
            if (
              blocked[nIdx] === 0 &&
              (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
            ) {
              const st = detourStamp[nIdx];
              if (st === epochA) {
                blocked[candIdx] = prevBlocked;
                const d = distA + distB;
                return { maxDist: d, minDist: d };
              }
              if (st !== epochB) {
                detourStamp[nIdx] = epochB;
                detourQueue[tailB--] = nIdx;
              }
            }
          }
        }
      }
    }

    blocked[candIdx] = prevBlocked;
    return { maxDist: -1, minDist: -1 };
  }

  let maxPairwiseDist = 0;
  let minPairwiseDist = Number.MAX_SAFE_INTEGER;
  let disconnected = false;
  const n1 = neighborScratch[1] ?? -1;

  for (let i = 0; i < neighborCount - 1 && !disconnected; i++) {
    const srcIdx = neighborScratch[i];
    if (srcIdx === undefined) {
      continue;
    }
    let remainingTargets = neighborCount - 1 - i;

    epochState.value++;
    const epoch = epochState.value;
    let head = 0;
    let tail = 0;
    detourStamp[srcIdx] = epoch;
    detourDistBuf[srcIdx] = 0;
    detourQueue[tail++] = srcIdx;

    while (head < tail && remainingTargets > 0) {
      const cur = detourQueue[head++] ?? -1;
      if (cur < 0) {
        break;
      }
      const curDist = detourDistBuf[cur] ?? 0;
      if (curDist >= maxBfsDepth) {
        continue;
      }
      const nextDist = curDist + 1;
      const cx = cur % width;

      // Up
      if (cur >= width) {
        const nIdx = cur - width;
        if (
          detourStamp[nIdx] !== epoch &&
          blocked[nIdx] === 0 &&
          (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
        ) {
          detourStamp[nIdx] = epoch;
          detourDistBuf[nIdx] = nextDist;
          detourQueue[tail++] = nIdx;
          if (neighborCount === 2) {
            if (nIdx === n1) {
              if (nextDist > maxPairwiseDist) maxPairwiseDist = nextDist;
              if (nextDist < minPairwiseDist) minPairwiseDist = nextDist;
              remainingTargets = 0;
              break;
            }
          } else {
            for (let j = i + 1; j < neighborCount; j++) {
              if (neighborScratch[j] === nIdx) {
                if (nextDist > maxPairwiseDist) maxPairwiseDist = nextDist;
                if (nextDist < minPairwiseDist) minPairwiseDist = nextDist;
                remainingTargets--;
                break;
              }
            }
          }
        }
      }
      if (remainingTargets <= 0) break;
      // Right
      if (cx < maxX) {
        const nIdx = cur + 1;
        if (
          detourStamp[nIdx] !== epoch &&
          blocked[nIdx] === 0 &&
          (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
        ) {
          detourStamp[nIdx] = epoch;
          detourDistBuf[nIdx] = nextDist;
          detourQueue[tail++] = nIdx;
          if (neighborCount === 2) {
            if (nIdx === n1) {
              if (nextDist > maxPairwiseDist) maxPairwiseDist = nextDist;
              if (nextDist < minPairwiseDist) minPairwiseDist = nextDist;
              remainingTargets = 0;
              break;
            }
          } else {
            for (let j = i + 1; j < neighborCount; j++) {
              if (neighborScratch[j] === nIdx) {
                if (nextDist > maxPairwiseDist) maxPairwiseDist = nextDist;
                if (nextDist < minPairwiseDist) minPairwiseDist = nextDist;
                remainingTargets--;
                break;
              }
            }
          }
        }
      }
      if (remainingTargets <= 0) break;
      // Down
      if (cur < lastRowStart) {
        const nIdx = cur + width;
        if (
          detourStamp[nIdx] !== epoch &&
          blocked[nIdx] === 0 &&
          (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
        ) {
          detourStamp[nIdx] = epoch;
          detourDistBuf[nIdx] = nextDist;
          detourQueue[tail++] = nIdx;
          if (neighborCount === 2) {
            if (nIdx === n1) {
              if (nextDist > maxPairwiseDist) maxPairwiseDist = nextDist;
              if (nextDist < minPairwiseDist) minPairwiseDist = nextDist;
              remainingTargets = 0;
              break;
            }
          } else {
            for (let j = i + 1; j < neighborCount; j++) {
              if (neighborScratch[j] === nIdx) {
                if (nextDist > maxPairwiseDist) maxPairwiseDist = nextDist;
                if (nextDist < minPairwiseDist) minPairwiseDist = nextDist;
                remainingTargets--;
                break;
              }
            }
          }
        }
      }
      if (remainingTargets <= 0) break;
      // Left
      if (cx > 0) {
        const nIdx = cur - 1;
        if (
          detourStamp[nIdx] !== epoch &&
          blocked[nIdx] === 0 &&
          (tileCode !== null ? tileCode[nIdx] !== 0 : tiles[nIdx] !== 'wall')
        ) {
          detourStamp[nIdx] = epoch;
          detourDistBuf[nIdx] = nextDist;
          detourQueue[tail++] = nIdx;
          if (neighborCount === 2) {
            if (nIdx === n1) {
              if (nextDist > maxPairwiseDist) maxPairwiseDist = nextDist;
              if (nextDist < minPairwiseDist) minPairwiseDist = nextDist;
              remainingTargets = 0;
              break;
            }
          } else {
            for (let j = i + 1; j < neighborCount; j++) {
              if (neighborScratch[j] === nIdx) {
                if (nextDist > maxPairwiseDist) maxPairwiseDist = nextDist;
                if (nextDist < minPairwiseDist) minPairwiseDist = nextDist;
                remainingTargets--;
                break;
              }
            }
          }
        }
      }
    }

    if (remainingTargets > 0) {
      if (knownConnected && maxBfsDepth < Number.MAX_SAFE_INTEGER) {
        blocked[candIdx] = prevBlocked;
        const lowerBound = maxBfsDepth + 1;
        return {
          maxDist: lowerBound,
          minDist: minPairwiseDist < lowerBound ? minPairwiseDist : lowerBound,
        };
      }
      disconnected = true;
    }
  }

  blocked[candIdx] = prevBlocked;
  if (disconnected) {
    return { maxDist: -1, minDist: -1 };
  }
  return { maxDist: maxPairwiseDist, minDist: minPairwiseDist };
}

function roomGraphHopDistance(
  adj: readonly (readonly number[])[],
  from: number,
  to: number,
): number {
  const n = adj.length;
  const dist = new Int32Array(n);
  dist.fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  dist[from] = 0;
  queue[tail++] = from;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) {
      break;
    }
    const curDist = dist[cur] ?? -1;
    if (cur === to) {
      return curDist;
    }
    const neighbors = adj[cur];
    if (neighbors === undefined) {
      continue;
    }
    for (const nxt of neighbors) {
      if (dist[nxt] === -1) {
        dist[nxt] = curDist + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return -1;
}

function connectRoomsWithLoops(
  tiles: TileKind[],
  width: number,
  height: number,
  rooms: readonly MutableRoom[],
  rng: DungeonRng,
  extraLoopRange: readonly [number, number] = [2, 3],
  bossHallRoomId: number | null = null,
  bossPrepRoomIds: readonly number[] = [],
): number[][] {
  const n = rooms.length;
  const adj: number[][] = Array.from({ length: n }, () => []);
  if (n <= 1) {
    return adj;
  }

  const edgeKey = (a: number, b: number): number =>
    a < b ? a * n + b : b * n + a;
  const connectedEdges = new Uint8Array(n * n);
  const bossRoomForRouting =
    bossHallRoomId !== null ? rooms[bossHallRoomId] : undefined;

  // 1. Prim's Minimum Spanning Tree over room centers.
  const inTree = new Uint8Array(n);
  inTree[0] = 1;
  let treeCount = 1;

  while (treeCount < n) {
    let bestFrom = -1;
    let bestTo = -1;
    let bestDist = Number.POSITIVE_INFINITY;

    for (let i = 0; i < n; i++) {
      if (inTree[i] !== 1) continue;
      const ri = rooms[i];
      if (ri === undefined) continue;
      for (let j = 0; j < n; j++) {
        if (inTree[j] === 1) continue;
        const rj = rooms[j];
        if (rj === undefined) continue;
        const d = manhattan(ri.center, rj.center);
        if (d < bestDist) {
          bestDist = d;
          bestFrom = i;
          bestTo = j;
        }
      }
    }

    if (bestFrom === -1 || bestTo === -1) {
      break;
    }

    inTree[bestTo] = 1;
    treeCount++;
    connectedEdges[edgeKey(bestFrom, bestTo)] = 1;
    adj[bestFrom]?.push(bestTo);
    adj[bestTo]?.push(bestFrom);

    const rFrom = rooms[bestFrom];
    const rTo = rooms[bestTo];
    if (rFrom !== undefined && rTo !== undefined) {
      const horizFirst = randInt(rng, 0, 1) === 0;
      const basePts = collectLCorridorPoints(rFrom.center, rTo.center, horizFirst);
      const pts =
        bossRoomForRouting !== undefined
          ? chooseBossSafeCorridorPoints(
              tiles,
              width,
              height,
              bossRoomForRouting,
              rFrom.center,
              rTo.center,
              basePts,
              horizFirst,
              'mst',
            )
          : basePts;
      carveCorridorPoints(tiles, width, pts);
    }
  }

  // 1b. Optional boss-floor wiring: ensure every flanking prep/wing room connects
  // directly into the Boss Hall (skipped in default mode when bossHallRoomId === null).
  if (bossHallRoomId !== null) {
    const bossRoom = rooms[bossHallRoomId];
    if (bossRoom !== undefined) {
      for (const prepId of bossPrepRoomIds) {
        if (
          prepId === bossHallRoomId ||
          prepId < 0 ||
          prepId >= n ||
          connectedEdges[edgeKey(bossHallRoomId, prepId)] === 1
        ) {
          continue;
        }
        const prepRoom = rooms[prepId];
        if (prepRoom === undefined) continue;

        const horizPts = collectLCorridorPoints(bossRoom.center, prepRoom.center, true);
        const vertPts = collectLCorridorPoints(bossRoom.center, prepRoom.center, false);
        const horizOverlap = countExistingCorridorTiles(tiles, width, horizPts);
        const vertOverlap = countExistingCorridorTiles(tiles, width, vertPts);
        const horizWalls = countNewWallTiles(tiles, width, horizPts);
        const vertWalls = countNewWallTiles(tiles, width, vertPts);
        const preferHoriz =
          horizOverlap !== vertOverlap
            ? horizOverlap < vertOverlap
            : horizWalls !== vertWalls
              ? horizWalls > vertWalls
              : randInt(rng, 0, 1) === 0;
        const basePrepPts = preferHoriz ? horizPts : vertPts;

        const chosenPts = chooseBossSafeCorridorPoints(
          tiles,
          width,
          height,
          bossRoom,
          bossRoom.center,
          prepRoom.center,
          basePrepPts,
          preferHoriz,
          'loop',
        );

        carveCorridorPoints(tiles, width, chosenPts);
        connectedEdges[edgeKey(bossHallRoomId, prepId)] = 1;
        adj[bossHallRoomId]?.push(prepId);
        adj[prepId]?.push(bossHallRoomId);
      }
    }
  }

  // 2. Deliberate extra loop connections verified to create real cycles.
  if (n >= 3) {
    const [minLoops, maxLoops] = extraLoopRange;
    const desiredLoops = n >= 5 ? randInt(rng, minLoops, maxLoops) : 1;

    interface LoopCandidate {
      readonly a: number;
      readonly b: number;
      readonly dist: number;
      readonly tieBreak: number;
    }

    const candidates: LoopCandidate[] = [];
    for (let i = 0; i < n; i++) {
      const ri = rooms[i];
      if (ri === undefined) continue;
      for (let j = i + 1; j < n; j++) {
        if (connectedEdges[edgeKey(i, j)] === 1) continue;
        const rj = rooms[j];
        if (rj === undefined) continue;
        candidates.push({
          a: i,
          b: j,
          dist: manhattan(ri.center, rj.center),
          tieBreak: rng.nextFloat(),
        });
      }
    }

    candidates.sort((u, v) =>
      u.dist !== v.dist ? u.dist - v.dist : u.tieBreak - v.tieBreak,
    );

    const totalLoopTiles = width * height;
    const loopBfsStamp = new Int32Array(totalLoopTiles);
    const loopBfsDist = new Int32Array(totalLoopTiles);
    const loopBfsQueue = new Int32Array(totalLoopTiles);
    const loopBfsEpoch = { value: 0 };

    let loopsAdded = 0;
    const tryAddLoops = (minGridSavings: number, minNewWalls: number, preferLongHop: boolean): void => {
      for (const cand of candidates) {
        if (loopsAdded >= desiredLoops) {
          break;
        }
        if (connectedEdges[edgeKey(cand.a, cand.b)] === 1) {
          continue;
        }
        if (preferLongHop) {
          const hops = roomGraphHopDistance(adj, cand.a, cand.b);
          if (hops < 3) {
            continue;
          }
        }

        const ra = rooms[cand.a];
        const rb = rooms[cand.b];
        if (ra === undefined || rb === undefined) {
          continue;
        }

        const curGridDist = findGridDistanceWithinLimit(
          tiles,
          width,
          height,
          ra.center.y * width + ra.center.x,
          rb.center.y * width + rb.center.x,
          cand.dist + minGridSavings,
          loopBfsStamp,
          loopBfsDist,
          loopBfsQueue,
          loopBfsEpoch,
        );
        if (curGridDist >= 0) {
          continue;
        }

        const horizPts = collectLCorridorPoints(ra.center, rb.center, true);
        const vertPts = collectLCorridorPoints(ra.center, rb.center, false);
        const horizWalls = countNewWallTiles(tiles, width, horizPts);
        const vertWalls = countNewWallTiles(tiles, width, vertPts);
        const horizOverlap = countExistingCorridorTiles(tiles, width, horizPts);
        const vertOverlap = countExistingCorridorTiles(tiles, width, vertPts);

        // Prefer the L-bend that carves fresh rock and avoids tracing existing hallways;
        // on profile Boss floors, avoid tangential grazing along the Boss Hall perimeter.
        let chosen: Point[];
        if (bossRoomForRouting !== undefined) {
          const preferHoriz =
            horizOverlap !== vertOverlap
              ? horizOverlap < vertOverlap
              : horizWalls !== vertWalls
                ? horizWalls > vertWalls
                : randInt(rng, 0, 1) === 0;
          const baseLoopPts = preferHoriz ? horizPts : vertPts;
          chosen = chooseBossSafeCorridorPoints(
            tiles,
            width,
            height,
            bossRoomForRouting,
            ra.center,
            rb.center,
            baseLoopPts,
            preferHoriz,
            'loop',
            minNewWalls,
          );
        } else if (horizOverlap !== vertOverlap) {
          chosen = horizOverlap < vertOverlap ? horizPts : vertPts;
        } else if (horizWalls !== vertWalls) {
          chosen = horizWalls > vertWalls ? horizPts : vertPts;
        } else {
          chosen = randInt(rng, 0, 1) === 0 ? horizPts : vertPts;
        }

        if (countNewWallTiles(tiles, width, chosen) < minNewWalls) {
          continue;
        }

        carveCorridorPoints(tiles, width, chosen);
        connectedEdges[edgeKey(cand.a, cand.b)] = 1;
        adj[cand.a]?.push(cand.b);
        adj[cand.b]?.push(cand.a);
        loopsAdded++;
      }
    };

    // Pass 1: Prefer multi-room flanking cycles (hop >= 3) with substantial detour savings.
    tryAddLoops(4, 2, true);
    // Pass 2: Allow 2-hop loops with substantial savings if still below target.
    if (loopsAdded < desiredLoops) {
      tryAddLoops(4, 2, false);
    }
    // Pass 3: Fallback for compact floors so at least 1 loop is formed whenever possible.
    if (loopsAdded === 0) {
      tryAddLoops(1, 1, false);
    }
  }

  // 2b. Boss-Hall dual-entry guard (profiled 3F/5F Boss Halls only; zero extra RNG,
  // zero drift on seeds that already have >= 2 distinct Boss Hall doorways, and
  // zero legacy useFloorProfile: false impact because bossHallRoomId === null):
  // when MST + prep wiring + extra loops collapse the Boss Hall to <= 1 distinct
  // doorway (e.g. both flanking prep L-corridors exiting the same border tile),
  // carve one clean maxRun <= 1 second approach corridor from a flanking prep room
  // (or nearest neighbor room) using deterministic offset anchors.
  if (bossHallRoomId !== null) {
    const bossRoom = rooms[bossHallRoomId];
    if (
      bossRoom !== undefined &&
      countRoomDoorways(tiles, width, height, bossRoom) < 2
    ) {
      const bx0 = bossRoom.x;
      const bx1 = bossRoom.x + bossRoom.width - 1;
      const by0 = bossRoom.y;
      const by1 = bossRoom.y + bossRoom.height - 1;

      const rawAnchors: readonly Point[] = [
        bossRoom.center,
        { x: bossRoom.center.x, y: by0 },
        { x: bossRoom.center.x, y: by1 },
        { x: bx0, y: bossRoom.center.y },
        { x: bx1, y: bossRoom.center.y },
        { x: bx0, y: by0 },
        { x: bx1, y: by0 },
        { x: bx0, y: by1 },
        { x: bx1, y: by1 },
        { x: Math.min(bx1, bx0 + 2), y: by0 },
        { x: Math.max(bx0, bx1 - 2), y: by0 },
        { x: Math.min(bx1, bx0 + 2), y: by1 },
        { x: Math.max(bx0, bx1 - 2), y: by1 },
        { x: bx0, y: Math.min(by1, by0 + 2) },
        { x: bx0, y: Math.max(by0, by1 - 2) },
        { x: bx1, y: Math.min(by1, by0 + 2) },
        { x: bx1, y: Math.max(by0, by1 - 2) },
      ];
      const anchorSeen = new Set<number>();
      const anchors: Point[] = [];
      for (const a of rawAnchors) {
        if (a.x < bx0 || a.x > bx1 || a.y < by0 || a.y > by1) {
          continue;
        }
        const key = a.y * width + a.x;
        if (!anchorSeen.has(key)) {
          anchorSeen.add(key);
          anchors.push(a);
        }
      }

      const prepIdSet = new Set<number>(bossPrepRoomIds);
      const targetOrder: { readonly room: MutableRoom; readonly isPrep: boolean }[] = [];
      for (const prepId of bossPrepRoomIds) {
        if (prepId === bossHallRoomId || prepId < 0 || prepId >= n) continue;
        const pr = rooms[prepId];
        if (pr !== undefined) {
          targetOrder.push({ room: pr, isPrep: true });
        }
      }
      const otherRooms = rooms
        .filter((r) => r.id !== bossHallRoomId && !prepIdSet.has(r.id))
        .sort((a, b) => {
          const da = manhattan(a.center, bossRoom.center);
          const db = manhattan(b.center, bossRoom.center);
          return da !== db ? da - db : a.id - b.id;
        });
      for (const r of otherRooms) {
        targetOrder.push({ room: r, isPrep: false });
      }

      interface SecondEntryOption {
        readonly targetId: number;
        readonly pts: Point[];
        readonly isPrep: boolean;
        readonly isCenterAnchor: boolean;
        readonly sumSqRuns: number;
        readonly overlap: number;
        readonly length: number;
      }

      const buildSecondEntryOption = (
        targetId: number,
        isPrep: boolean,
        isCenterAnchor: boolean,
        pts: Point[],
      ): SecondEntryOption | null => {
        for (const p of pts) {
          if (p.x < 1 || p.x > width - 2 || p.y < 1 || p.y > height - 2) {
            return null;
          }
        }
        const impact = measureBossHallBorderImpact(tiles, width, height, bossRoom, pts);
        if (impact.maxRun > 1) {
          return null;
        }
        const carvedIndices: number[] = [];
        for (const p of pts) {
          const idx = p.y * width + p.x;
          if (tiles[idx] === 'wall') {
            tiles[idx] = 'corridor';
            carvedIndices.push(idx);
          }
        }
        const postDoors = countRoomDoorways(tiles, width, height, bossRoom);
        for (const idx of carvedIndices) {
          tiles[idx] = 'wall';
        }
        if (postDoors < 2) {
          return null;
        }
        const overlap = countExistingCorridorTiles(tiles, width, pts);
        return {
          targetId,
          pts,
          isPrep,
          isCenterAnchor,
          sumSqRuns: impact.sumSqRuns,
          overlap,
          length: pts.length,
        };
      };

      const isBetterSecondEntry = (
        cand: SecondEntryOption,
        cur: SecondEntryOption | null,
      ): boolean =>
        cur === null ||
        (cand.isPrep && !cur.isPrep) ||
        (cand.isPrep === cur.isPrep &&
          ((cand.isCenterAnchor && !cur.isCenterAnchor) ||
            (cand.isCenterAnchor === cur.isCenterAnchor &&
              (cand.sumSqRuns < cur.sumSqRuns ||
                (cand.sumSqRuns === cur.sumSqRuns &&
                  (cand.overlap < cur.overlap ||
                    (cand.overlap === cur.overlap &&
                      cand.length < cur.length)))))));

      let bestEntry: SecondEntryOption | null = null;
      for (const target of targetOrder) {
        if (bestEntry !== null && bestEntry.isPrep && !target.isPrep) {
          break;
        }
        for (const anchor of anchors) {
          const isCenterAnchor =
            anchor.x === bossRoom.center.x && anchor.y === bossRoom.center.y;
          for (const horizFirst of [true, false] as const) {
            const basePts = collectLCorridorPoints(
              anchor,
              target.room.center,
              horizFirst,
            );
            const safePts = chooseBossSafeCorridorPoints(
              tiles,
              width,
              height,
              bossRoom,
              anchor,
              target.room.center,
              basePts,
              horizFirst,
              'loop',
            );
            const cand = buildSecondEntryOption(
              target.room.id,
              target.isPrep,
              isCenterAnchor,
              safePts,
            );
            if (cand !== null && isBetterSecondEntry(cand, bestEntry)) {
              bestEntry = cand;
            }
          }
        }
      }

      if (bestEntry !== null) {
        carveCorridorPoints(tiles, width, bestEntry.pts);
        if (connectedEdges[edgeKey(bossHallRoomId, bestEntry.targetId)] === 0) {
          connectedEdges[edgeKey(bossHallRoomId, bestEntry.targetId)] = 1;
          adj[bossHallRoomId]?.push(bestEntry.targetId);
          adj[bestEntry.targetId]?.push(bossHallRoomId);
        }
      }
    }
  }

  return adj;
}

function canPlacePillarSafely(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  x: number,
  y: number,
  allowStairsNeighbor = false,
): boolean {
  if (x <= 1 || x >= width - 2 || y <= 1 || y >= height - 2) {
    return false;
  }
  if (tiles[y * width + x] !== 'floor') {
    return false;
  }
  // Requiring all 8 neighbors to be strictly 'floor' (or 'stairs_down' when
  // allowStairsNeighbor is enabled on profiled non-boss rooms) topologically
  // guarantees a closed 4-connected walkable ring around the pillar, so it can
  // never block a doorway or disconnect any pair of walkable tiles.
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const neighbor = tiles[(y + dy) * width + (x + dx)];
      if (
        neighbor !== 'floor' &&
        !(allowStairsNeighbor && neighbor === 'stairs_down')
      ) {
        return false;
      }
    }
  }
  return true;
}

type BossHallAnchorSide = 'west' | 'east' | 'north' | 'south';

interface ProfileRoomPlacement {
  readonly rooms: MutableRoom[];
  readonly bossHallRoomId: number | null;
  readonly bossPrepRoomIds: readonly number[];
  readonly bossHallAnchorSide: BossHallAnchorSide | null;
}

function placeRoomsWithProfile(
  width: number,
  height: number,
  targetRooms: number,
  profile: FloorStructuralProfile,
  isBossFloor: boolean,
  rng: DungeonRng,
): ProfileRoomPlacement {
  const rooms: MutableRoom[] = [];
  let bossHallRoomId: number | null = null;
  const bossPrepRoomIds: number[] = [];
  let bossHallAnchorSide: BossHallAnchorSide | null = null;

  const activeBossHall = isBossFloor ? profile.bossHall : null;

  // 1. Place dedicated 3F/5F Boss Hall (Room 0) + flanking prep/wing chambers first.
  // Because generateDungeonFloor clamps width >= MIN_WIDTH (18) and height >= MIN_HEIGHT (14),
  // every campaign boss hall (minWidth <= 10, minHeight === 7) always satisfies minWidth+4 / minHeight+4.
  if (activeBossHall !== null) {
    const isSpaciousBossMap =
      width >= activeBossHall.minWidth + 14 &&
      height >= activeBossHall.minHeight + 10;
    const supportsNorthSouthBossHall =
      width >= activeBossHall.minWidth + 14 &&
      height >= activeBossHall.minHeight + 12;

    if (supportsNorthSouthBossHall) {
      const sides: readonly BossHallAnchorSide[] = ['north', 'south', 'west', 'east'];
      bossHallAnchorSide = sides[randInt(rng, 0, sides.length - 1)] ?? 'west';
    } else {
      bossHallAnchorSide = randInt(rng, 0, 1) === 0 ? 'west' : 'east';
    }

    if (isSpaciousBossMap) {
      const isNorthSouth =
        bossHallAnchorSide === 'north' || bossHallAnchorSide === 'south';
      const maxBossWCap = activeBossHall.layout === 'twin_wing_gallery' ? 12 : 11;
      const maxBossW = isNorthSouth
        ? Math.max(activeBossHall.minWidth, Math.min(maxBossWCap, width - 14))
        : Math.max(activeBossHall.minWidth, Math.min(maxBossWCap, width - 6));
      const maxBossH = isNorthSouth
        ? Math.max(activeBossHall.minHeight, Math.min(8, height - 12))
        : Math.max(activeBossHall.minHeight, Math.min(8, height - 6));
      const bossW = randInt(rng, activeBossHall.minWidth, maxBossW);
      const bossH = randInt(rng, activeBossHall.minHeight, maxBossH);

      let bossX: number;
      let bossY: number;

      if (isNorthSouth) {
        const anchorNorth = bossHallAnchorSide === 'north';
        const maxJitterY = Math.max(0, Math.min(2, height - bossH - 12));
        const jitterY = randInt(rng, 0, maxJitterY);
        bossY = anchorNorth
          ? clamp(2 + jitterY, 2, Math.max(2, height - bossH - 2))
          : clamp(height - bossH - 2 - jitterY, 2, Math.max(2, height - bossH - 2));
        const centerX = Math.floor((width - bossW) / 2);
        const maxJitterX = Math.max(
          0,
          Math.min(6, Math.floor((width - bossW - 14) / 2)),
        );
        const jitterX = randInt(rng, -maxJitterX, maxJitterX);
        bossX = clamp(centerX + jitterX, 2, Math.max(2, width - bossW - 2));
      } else {
        const anchorWest = bossHallAnchorSide === 'west';
        const maxJitterX = Math.max(0, Math.min(2, width - bossW - 6));
        const jitterX = randInt(rng, 0, maxJitterX);
        bossX = anchorWest
          ? clamp(2 + jitterX, 2, width - bossW - 2)
          : clamp(width - bossW - 2 - jitterX, 2, width - bossW - 2);
        const centerY = Math.floor((height - bossH) / 2);
        const jitterY = randInt(rng, -2, 2);
        bossY = clamp(centerY + jitterY, 2, Math.max(2, height - bossH - 2));
      }

      const bossHallRoom = createRoom(0, bossX, bossY, bossW, bossH);
      rooms.push(bossHallRoom);
      bossHallRoomId = bossHallRoom.id;

      // Place flanking prep/wing chambers on the approach flanks of the Boss Hall.
      const prepMaxW = activeBossHall.layout === 'twin_wing_gallery' ? 7 : 6;
      const prepMinW = 5;
      const prepMinH = 4;
      const prepMaxH = 5;

      if (isNorthSouth) {
        const anchorNorth = bossHallAnchorSide === 'north';
        const wingBands: readonly ('west' | 'east')[] = ['west', 'east'];

        for (
          let wIdx = 0;
          wIdx < activeBossHall.prepRoomCount && rooms.length < targetRooms;
          wIdx++
        ) {
          const band = wingBands[wIdx % wingBands.length] ?? 'west';
          let placedWing = false;

          for (let attempt = 0; attempt < 16 && !placedWing; attempt++) {
            const pw = randInt(rng, prepMinW, prepMaxW);
            const ph = randInt(rng, prepMinH, prepMaxH);
            const padding = attempt < 10 ? 2 : 1;

            let minPX: number;
            let maxPX: number;
            if (band === 'west') {
              minPX = Math.max(1, bossX - pw - 5);
              maxPX = bossX - pw - padding;
            } else {
              minPX = bossX + bossW + padding;
              maxPX = Math.min(width - pw - 1, bossX + bossW + 5);
            }
            if (minPX > maxPX) {
              continue;
            }

            // Flank the west/east shoulders of the north/south boss hall so the
            // opposite end of the floor stays wide open for normal rooms & spawn.
            const minPY = anchorNorth
              ? Math.max(1, bossY)
              : Math.max(1, bossY + 2 - ph);
            const maxPY = anchorNorth
              ? Math.min(height - ph - 1, bossY + bossH - 2)
              : Math.min(height - ph - 1, bossY + bossH - ph);
            if (minPY > maxPY) {
              continue;
            }

            const px = randInt(rng, minPX, maxPX);
            const py = randInt(rng, minPY, maxPY);
            if (!overlapsAny(px, py, pw, ph, rooms, padding)) {
              const wingRoom = createRoom(rooms.length, px, py, pw, ph);
              rooms.push(wingRoom);
              bossPrepRoomIds.push(wingRoom.id);
              placedWing = true;
            }
          }

          // Deterministic flanking scan fallback if random attempts missed.
          if (!placedWing) {
            const pw = prepMinW;
            const ph = prepMinH;
            const minPX =
              band === 'west'
                ? Math.max(1, bossX - pw - 6)
                : bossX + bossW + 1;
            const maxPX =
              band === 'west'
                ? bossX - pw - 1
                : Math.min(width - pw - 1, bossX + bossW + 6);
            const minPY = anchorNorth
              ? Math.max(1, bossY)
              : Math.max(1, bossY + 1 - ph);
            const maxPY = anchorNorth
              ? Math.min(height - ph - 1, bossY + bossH - 1)
              : Math.min(height - ph - 1, bossY + bossH - ph);

            for (let py = minPY; py <= maxPY && !placedWing; py++) {
              for (let px = minPX; px <= maxPX && !placedWing; px++) {
                if (!overlapsAny(px, py, pw, ph, rooms, 1)) {
                  const wingRoom = createRoom(rooms.length, px, py, pw, ph);
                  rooms.push(wingRoom);
                  bossPrepRoomIds.push(wingRoom.id);
                  placedWing = true;
                }
              }
            }
          }
        }
      } else {
        const anchorWest = bossHallAnchorSide === 'west';
        const wingBands: readonly ('upper' | 'lower')[] = ['upper', 'lower'];

        for (
          let wIdx = 0;
          wIdx < activeBossHall.prepRoomCount && rooms.length < targetRooms;
          wIdx++
        ) {
          const band = wingBands[wIdx % wingBands.length] ?? 'upper';
          let placedWing = false;

          for (let attempt = 0; attempt < 16 && !placedWing; attempt++) {
            const pw = randInt(rng, prepMinW, prepMaxW);
            const ph = randInt(rng, prepMinH, prepMaxH);
            const minPX = anchorWest
              ? bossX + bossW + 2
              : Math.max(2, bossX - pw - 5);
            const maxPX = anchorWest
              ? Math.min(width - pw - 2, bossX + bossW + 5)
              : bossX - pw - 2;
            if (minPX > maxPX) {
              continue;
            }

            let minPY: number;
            let maxPY: number;
            if (band === 'upper') {
              minPY = Math.max(1, bossY - ph - 3);
              maxPY = Math.min(
                height - ph - 2,
                bossY + Math.floor(bossH / 2) - ph,
              );
            } else {
              minPY = Math.max(1, bossY + Math.ceil(bossH / 2) + 1);
              maxPY = Math.min(height - ph - 1, bossY + bossH + 3);
            }
            if (minPY > maxPY) {
              continue;
            }

            const px = randInt(rng, minPX, maxPX);
            const py = randInt(rng, minPY, maxPY);
            const padding = attempt < 10 ? 2 : 1;
            if (!overlapsAny(px, py, pw, ph, rooms, padding)) {
              const wingRoom = createRoom(rooms.length, px, py, pw, ph);
              rooms.push(wingRoom);
              bossPrepRoomIds.push(wingRoom.id);
              placedWing = true;
            }
          }

          // Deterministic flanking scan fallback if random attempts missed.
          if (!placedWing) {
            const pw = prepMinW;
            const ph = prepMinH;
            const minPX = anchorWest
              ? bossX + bossW + 1
              : Math.max(1, bossX - pw - 6);
            const maxPX = anchorWest
              ? Math.min(width - pw - 1, bossX + bossW + 6)
              : bossX - pw - 1;
            const minPY =
              band === 'upper' ? 1 : Math.max(1, bossY + Math.ceil(bossH / 2));
            const maxPY =
              band === 'upper'
                ? Math.min(height - ph - 1, bossY + Math.floor(bossH / 2) - ph)
                : height - ph - 1;

            for (let py = minPY; py <= maxPY && !placedWing; py++) {
              for (let px = minPX; px <= maxPX && !placedWing; px++) {
                if (!overlapsAny(px, py, pw, ph, rooms, 1)) {
                  const wingRoom = createRoom(rooms.length, px, py, pw, ph);
                  rooms.push(wingRoom);
                  bossPrepRoomIds.push(wingRoom.id);
                  placedWing = true;
                }
              }
            }
          }
        }
      }
    } else {
      // Tight-but-qualifying map (e.g. 18x14): anchor exact minWidth x minHeight
      // Boss Hall cleanly in a corner so >= 5 rooms & symmetric pillars always fit.
      const anchorWest = bossHallAnchorSide === 'west';
      const anchorNorth = randInt(rng, 0, 1) === 0;
      const bossW = activeBossHall.minWidth;
      const bossH = activeBossHall.minHeight;
      const bossX = anchorWest ? 1 : width - bossW - 1;
      const bossY = anchorNorth ? 1 : height - bossH - 1;
      const bossHallRoom = createRoom(0, bossX, bossY, bossW, bossH);
      rooms.push(bossHallRoom);
      bossHallRoomId = bossHallRoom.id;
    }
  }

  // 2. Fill remaining rooms using the floor's room size profile & elongation preference.
  const maxAttempts = targetRooms * 40;
  const relaxThreshold = Math.floor(maxAttempts / 2);

  if (profile.preferElongatedRooms) {
    const horizMaxW = clamp(
      Math.min(profile.roomWidthRange[1], Math.floor((width - 4) / 3)),
      4,
      Math.max(4, width - 4),
    );
    const horizMinW = clamp(profile.roomWidthRange[0], 3, horizMaxW);
    const horizMaxH = clamp(
      Math.min(profile.roomHeightRange[1], Math.floor((height - 4) / 3)),
      3,
      Math.max(3, height - 4),
    );
    const horizMinH = clamp(profile.roomHeightRange[0], 3, horizMaxH);

    // Raise vertical maxRoomH up to 9 when preferElongatedRooms is enabled.
    const vertMaxW = horizMaxH;
    const vertMinW = horizMinH;
    const vertMaxH = clamp(
      Math.min(9, profile.roomWidthRange[1], height - 4),
      4,
      Math.max(4, height - 4),
    );
    const vertMinH = clamp(profile.roomWidthRange[0], 3, vertMaxH);

    for (let attempt = 0; attempt < maxAttempts && rooms.length < targetRooms; attempt++) {
      const vertical = randInt(rng, 0, 1) === 1;
      const rw = vertical
        ? randInt(rng, vertMinW, vertMaxW)
        : randInt(rng, horizMinW, horizMaxW);
      const rh = vertical
        ? randInt(rng, vertMinH, vertMaxH)
        : randInt(rng, horizMinH, horizMaxH);
      const maxX = width - rw - 2;
      const maxY = height - rh - 2;
      if (maxX < 1 || maxY < 1) {
        continue;
      }
      const rx = randInt(rng, 1, maxX);
      const ry = randInt(rng, 1, maxY);
      const padding = attempt < relaxThreshold ? 2 : 1;

      if (!overlapsAny(rx, ry, rw, rh, rooms, padding)) {
        rooms.push(createRoom(rooms.length, rx, ry, rw, rh));
      }
    }
  } else {
    const maxCapW = clamp(
      Math.floor((width - 4) / 3),
      4,
      Math.max(9, profile.roomWidthRange[1]),
    );
    const maxCapH = clamp(
      Math.floor((height - 4) / 3),
      4,
      Math.max(7, profile.roomHeightRange[1]),
    );
    const minRoomW = clamp(profile.roomWidthRange[0], 3, maxCapW);
    const maxRoomW = clamp(profile.roomWidthRange[1], minRoomW, maxCapW);
    const minRoomH = clamp(profile.roomHeightRange[0], 3, maxCapH);
    const maxRoomH = clamp(profile.roomHeightRange[1], minRoomH, maxCapH);

    for (let attempt = 0; attempt < maxAttempts && rooms.length < targetRooms; attempt++) {
      const rw = randInt(rng, minRoomW, maxRoomW);
      const rh = randInt(rng, minRoomH, maxRoomH);
      const maxX = width - rw - 2;
      const maxY = height - rh - 2;
      if (maxX < 1 || maxY < 1) {
        continue;
      }
      const rx = randInt(rng, 1, maxX);
      const ry = randInt(rng, 1, maxY);
      const padding = attempt < relaxThreshold ? 2 : 1;

      if (!overlapsAny(rx, ry, rw, rh, rooms, padding)) {
        rooms.push(createRoom(rooms.length, rx, ry, rw, rh));
      }
    }
  }

  // 3. Deterministic scan fallback preserving Room 0 (Boss Hall) & placed wings.
  const minRequired = Math.min(targetRooms, 5);
  if (rooms.length < minRequired) {
    const fallbackSizes: readonly (readonly [number, number])[] = [
      [5, 4],
      [4, 4],
      [3, 3],
    ];
    for (const [fw, fh] of fallbackSizes) {
      for (let ry = 1; ry <= height - fh - 1 && rooms.length < minRequired; ry++) {
        for (let rx = 1; rx <= width - fw - 1 && rooms.length < minRequired; rx++) {
          if (!overlapsAny(rx, ry, fw, fh, rooms, 1)) {
            rooms.push(createRoom(rooms.length, rx, ry, fw, fh));
          }
        }
      }
    }
    // If random rooms jammed a compact boss-hall map, preserve Room 0 (Boss Hall)
    // and deterministically pack compact rooms around it before any full reset.
    if (rooms.length < minRequired && bossHallRoomId === 0 && rooms[0] !== undefined) {
      rooms.splice(1);
      bossPrepRoomIds.length = 0;
      const compactSizes: readonly (readonly [number, number])[] = [
        [4, 4],
        [3, 3],
      ];
      for (const [fw, fh] of compactSizes) {
        for (let ry = 1; ry <= height - fh - 1 && rooms.length < minRequired; ry++) {
          for (let rx = 1; rx <= width - fw - 1 && rooms.length < minRequired; rx++) {
            if (!overlapsAny(rx, ry, fw, fh, rooms, 1)) {
              rooms.push(createRoom(rooms.length, rx, ry, fw, fh));
            }
          }
        }
      }
    }
    // Last-resort clean grid layout when random rooms jammed a compact floor.
    if (rooms.length < minRequired) {
      rooms.length = 0;
      bossHallRoomId = null;
      bossPrepRoomIds.length = 0;
      bossHallAnchorSide = null;
      const cellW = 4;
      const cellH = 4;
      for (let ry = 1; ry + 3 <= height - 1 && rooms.length < minRequired; ry += cellH) {
        for (let rx = 1; rx + 3 <= width - 1 && rooms.length < minRequired; rx += cellW) {
          rooms.push(createRoom(rooms.length, rx, ry, 3, 3));
        }
      }
    }
  }

  return {
    rooms,
    bossHallRoomId,
    bossPrepRoomIds,
    bossHallAnchorSide,
  };
}

function placeBossHallSymmetricPillars(
  tiles: TileKind[],
  width: number,
  height: number,
  room: MutableRoom,
  bossHallSpec: BossHallSpec,
  protectedPositions: readonly Point[],
  anchorSide: BossHallAnchorSide | null = null,
): void {
  if (!bossHallSpec.symmetricPillars || room.width < 9 || room.height < 7) {
    return;
  }

  const isProtected = (x: number, y: number): boolean => {
    for (const p of protectedPositions) {
      if (p.x === x && p.y === y) return true;
    }
    return false;
  };

  const canPlaceSymmetricGroup = (group: readonly Point[]): boolean => {
    for (const c of group) {
      if (isProtected(c.x, c.y)) return false;
      if (manhattan(c, room.center) <= 1) return false;
      if (!canPlacePillarSafely(tiles, width, height, c.x, c.y)) return false;
    }
    return true;
  };

  // Guaranteed 4-pillar symmetric colonnade (placed atomically).
  const colonnade4: readonly Point[] = [
    { x: room.x + 2, y: room.y + 1 },
    { x: room.x + room.width - 3, y: room.y + 1 },
    { x: room.x + 2, y: room.y + room.height - 2 },
    { x: room.x + room.width - 3, y: room.y + room.height - 2 },
  ];
  const corner4: readonly Point[] = [
    { x: room.x + 1, y: room.y + 1 },
    { x: room.x + room.width - 2, y: room.y + 1 },
    { x: room.x + 1, y: room.y + room.height - 2 },
    { x: room.x + room.width - 2, y: room.y + room.height - 2 },
  ];
  const nave4: readonly Point[] = [
    { x: room.x + 3, y: room.y + 1 },
    { x: room.x + room.width - 4, y: room.y + 1 },
    { x: room.x + 3, y: room.y + room.height - 2 },
    { x: room.x + room.width - 4, y: room.y + room.height - 2 },
  ];
  const archetypeHash =
    (Math.imul(room.x, 73856093) ^
      Math.imul(room.y, 19349663) ^
      Math.imul(room.width, 83492791) ^
      Math.imul(room.height, 2971215073)) >>>
    0;

  const commitGroup = (group: readonly Point[]): boolean => {
    if (!canPlaceSymmetricGroup(group)) {
      return false;
    }
    for (const c of group) {
      tiles[c.y * width + c.x] = 'wall';
    }
    return true;
  };

  // On 3F ceremonial_axis, deterministically vary symmetric pillar archetypes across
  // seeds (zero extra RNG) using room geometry hash while guaranteeing >= 4 symmetric
  // interior pillars and full doorway/center/stairs clearance.
  if (bossHallSpec.layout === 'ceremonial_axis') {
    const archetype = archetypeHash % 3;

    if (archetype === 1) {
      if (commitGroup(corner4)) {
        return;
      }
    } else if (archetype === 2) {
      const isNorthSouth = anchorSide === 'north' || anchorSide === 'south';
      if (isNorthSouth) {
        if (room.height >= 7 && room.height % 2 === 1) {
          const midY = room.y + Math.floor(room.height / 2);
          const flankPair: readonly Point[] = [
            { x: room.x + 1, y: midY },
            { x: room.x + room.width - 2, y: midY },
          ];
          if (commitGroup(corner4)) {
            commitGroup(flankPair);
            return;
          }
        } else if (room.width >= 10 && commitGroup(nave4)) {
          return;
        }
      } else if (room.width >= 11 && room.width % 2 === 1) {
        const midX = room.x + Math.floor(room.width / 2);
        const centerPair: readonly Point[] = [
          { x: midX, y: room.y + 1 },
          { x: midX, y: room.y + room.height - 2 },
        ];
        if (commitGroup(colonnade4)) {
          commitGroup(centerPair);
          return;
        }
      } else if (room.width >= 10 && commitGroup(nave4)) {
        return;
      }
    }

    commitGroup(colonnade4);
    return;
  }

  // On 5F twin_wing_gallery, deterministically vary symmetric pillar archetypes across
  // seeds (zero extra RNG) using room geometry hash (`colonnade4`, `corner4`, `nave4`)
  // plus optional symmetric center-aisle pairs oriented parallel to the approach axis.
  if (bossHallSpec.layout === 'twin_wing_gallery') {
    const archetype = archetypeHash % 3;
    const isNorthSouth = anchorSide === 'north' || anchorSide === 'south';

    const tryAddOptionalAislePair = (useOuterFlanks: boolean): void => {
      if (isNorthSouth) {
        if (room.height >= 7 && room.height % 2 === 1) {
          const midY = room.y + Math.floor(room.height / 2);
          const insetX = useOuterFlanks ? 1 : 2;
          const sidePair: readonly Point[] = [
            { x: room.x + insetX, y: midY },
            { x: room.x + room.width - 1 - insetX, y: midY },
          ];
          commitGroup(sidePair);
        }
      } else if (room.width >= 11 && room.height >= 7 && room.width % 2 === 1) {
        const midX = room.x + Math.floor(room.width / 2);
        const centerPair: readonly Point[] = [
          { x: midX, y: room.y + 1 },
          { x: midX, y: room.y + room.height - 2 },
        ];
        commitGroup(centerPair);
      }
    };

    if (archetype === 1 && commitGroup(corner4)) {
      tryAddOptionalAislePair(true);
      return;
    }
    if (archetype === 2 && room.width >= 10 && commitGroup(nave4)) {
      tryAddOptionalAislePair(true);
      return;
    }
    if (commitGroup(colonnade4)) {
      tryAddOptionalAislePair(false);
    }
    return;
  }

  commitGroup(colonnade4);
}

function placeRuinedPillars(
  tiles: TileKind[],
  width: number,
  height: number,
  rooms: readonly MutableRoom[],
  protectedPositions: readonly Point[],
  rng: DungeonRng,
  skipRoomId: number | null = null,
  allowVerticalColonnade = false,
  useSymmetricProfile = false,
): void {
  const isProtected = (x: number, y: number): boolean => {
    for (const p of protectedPositions) {
      if (p.x === x && p.y === y) return true;
    }
    return false;
  };

  for (const room of rooms) {
    if (skipRoomId !== null && room.id === skipRoomId) {
      continue;
    }
    const qualifies = allowVerticalColonnade
      ? Math.max(room.width, room.height) >= 6 &&
        Math.min(room.width, room.height) >= 5
      : room.width >= 6 && room.height >= 5;
    if (!qualifies) {
      continue;
    }
    if (rng.nextFloat() >= 0.7) {
      continue;
    }

    // Inner colonnade 1 tile inset from room walls: guaranteed 1-tile perimeter
    // walkway, >=2-tile major-axis and >=1-tile minor-axis gap between columns,
    // and clear cardinal sightlines from the room center.
    const tl: Point = { x: room.x + 1, y: room.y + 1 };
    const tr: Point = { x: room.x + room.width - 2, y: room.y + 1 };
    const bl: Point = { x: room.x + 1, y: room.y + room.height - 2 };
    const br: Point = { x: room.x + room.width - 2, y: room.y + room.height - 2 };
    const candidates: Point[] = [tl, tr, bl, br];

    if (!useSymmetricProfile) {
      // Legacy default (useFloorProfile: false): preserve bit-identical weathered behavior.
      if (rng.nextFloat() < 0.5) {
        const dropIndex = randInt(rng, 0, candidates.length - 1);
        candidates.splice(dropIndex, 1);
      }

      for (const c of candidates) {
        if (isProtected(c.x, c.y)) {
          continue;
        }
        // Keep immediate cardinal neighbors of room center open.
        if (manhattan(c, room.center) <= 1) {
          continue;
        }
        if (canPlacePillarSafely(tiles, width, height, c.x, c.y)) {
          tiles[c.y * width + c.x] = 'wall';
        }
      }
      continue;
    }

    // Profiled floors: preserve exact RNG draw count while committing only
    // reflection-symmetric atomic colonnade patterns (4-corner or 2-pillar opposite pair).
    // Preserve strict 8-neighbor stairs clearance on 2F vertical 5x6..5x9 cloister halls.
    const usePair = rng.nextFloat() < 0.5;
    const dropIndex = usePair ? randInt(rng, 0, candidates.length - 1) : -1;
    const allowStairsNeighbor = !(
      allowVerticalColonnade &&
      room.width === 5 &&
      room.height >= 6
    );
    const canCommitGroup = (group: readonly Point[]): boolean => {
      for (let i = 0; i < group.length; i++) {
        const c = group[i];
        if (c === undefined) return false;
        if (isProtected(c.x, c.y)) return false;
        if (manhattan(c, room.center) <= 1) return false;
        if (
          !canPlacePillarSafely(tiles, width, height, c.x, c.y, allowStairsNeighbor)
        ) {
          return false;
        }
        for (let j = i + 1; j < group.length; j++) {
          const other = group[j];
          if (other === undefined) return false;
          if (Math.max(Math.abs(c.x - other.x), Math.abs(c.y - other.y)) < 2) {
            return false;
          }
        }
      }
      return true;
    };
    const commitGroup = (group: readonly Point[]): boolean => {
      if (!canCommitGroup(group)) {
        return false;
      }
      for (const c of group) {
        tiles[c.y * width + c.x] = 'wall';
      }
      return true;
    };

    const allFour: readonly Point[] = [tl, tr, bl, br];
    // On stairs rooms, require all 4 corners to be eligible so stairs_down never
    // silently clips a 4-pillar colonnade down to a lopsided or same-side remnant.
    if (room.kind === 'stairs' && !canCommitGroup(allFour)) {
      continue;
    }

    const pairPatterns: readonly (readonly Point[])[] = [
      [tl, tr],
      [bl, br],
      [tl, bl],
      [tr, br],
    ];
    if (usePair) {
      const startIdx = dropIndex >= 0 ? dropIndex % pairPatterns.length : 0;
      let placed = false;
      for (let offset = 0; offset < pairPatterns.length; offset++) {
        const pair = pairPatterns[(startIdx + offset) % pairPatterns.length];
        if (pair !== undefined && commitGroup(pair)) {
          placed = true;
          break;
        }
      }
      if (!placed) {
        commitGroup(allFour);
      }
    } else if (!commitGroup(allFour)) {
      for (const pair of pairPatterns) {
        if (commitGroup(pair)) {
          break;
        }
      }
    }
  }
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

function isOrthogonallyAdjacentToRoom(
  p: Point,
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  for (const d of CARDINAL_DIRS) {
    const nx = p.x + d.x;
    const ny = p.y + d.y;
    if (
      nx >= room.x &&
      nx < room.x + room.width &&
      ny >= room.y &&
      ny < room.y + room.height
    ) {
      return true;
    }
  }
  return false;
}

function isCorridorDoorway(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  x: number,
  y: number,
): boolean {
  if (tiles[y * width + x] !== 'corridor') {
    return false;
  }
  for (const d of CARDINAL_DIRS) {
    const nx = x + d.x;
    const ny = y + d.y;
    if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
      if (tiles[ny * width + nx] === 'floor') {
        return true;
      }
    }
  }
  return false;
}

const TRAP_KIND_POOLS: Readonly<Record<1 | 2 | 3 | 4 | 5, readonly TrapKind[]>> = {
  1: ['spike_plate', 'spike_plate', 'spike_plate', 'ember_vent', 'corrode_snare'],
  2: ['spike_plate', 'corrode_snare', 'spike_plate', 'corrode_snare', 'ember_vent'],
  3: ['ember_vent', 'spike_plate', 'ember_vent', 'corrode_snare'],
  4: ['corrode_snare', 'spike_plate', 'corrode_snare', 'ember_vent'],
  5: ['ember_vent', 'corrode_snare', 'spike_plate', 'ember_vent', 'corrode_snare'],
};

function computeTrapLayoutHash(
  playerPos: Point,
  stairsPos: Point,
  trapPos: Point,
  roomCount: number,
  trapOrdinal: number,
  floorIndex: number,
): number {
  let h = 2166136261;
  const mix = (v: number): void => {
    h ^= v | 0;
    h = Math.imul(h, 16777619);
  };
  mix(floorIndex);
  mix(roomCount);
  mix(playerPos.x);
  mix(playerPos.y);
  mix(stairsPos.x);
  mix(stairsPos.y);
  mix(trapPos.x);
  mix(trapPos.y);
  mix(trapOrdinal);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function selectTrapKind(
  floorIndex: number,
  trapOrdinal: number,
  layoutHash: number,
): TrapKind {
  const pool = TRAP_KIND_POOLS[normalizeCampaignFloor(floorIndex)];
  const idx = ((layoutHash + trapOrdinal) >>> 0) % pool.length;
  return pool[idx] ?? 'spike_plate';
}

const ALTAR_KIND_POOLS: Readonly<Record<1 | 2 | 3 | 4 | 5, readonly AltarKind[]>> = {
  1: ['charge_pact', 'charge_pact', 'vitality_pact', 'vitality_pact', 'sight_pact'],
  2: ['sight_pact', 'sight_pact', 'charge_pact', 'vitality_pact'],
  3: ['vitality_pact', 'charge_pact', 'vitality_pact', 'sight_pact'],
  4: ['vitality_pact', 'sight_pact', 'charge_pact', 'vitality_pact', 'sight_pact'],
  5: ['charge_pact', 'vitality_pact', 'sight_pact', 'charge_pact', 'vitality_pact'],
};

const ALTAR_HP_COST_PCT: Readonly<Record<AltarKind, number>> = {
  charge_pact: 15,
  vitality_pact: 20,
  sight_pact: 25,
};

function computeAltarLayoutHash(
  floorIndex: number,
  roomCount: number,
  playerPos: Point,
  stairsPos: Point,
  altarPos: Point,
): number {
  let h = 2166136261;
  const mix = (v: number): void => {
    h ^= v | 0;
    h = Math.imul(h, 16777619);
  };
  mix(floorIndex);
  mix(roomCount);
  mix(playerPos.x);
  mix(playerPos.y);
  mix(stairsPos.x);
  mix(stairsPos.y);
  mix(altarPos.x);
  mix(altarPos.y);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function selectAltarKind(floorIndex: number, layoutHash: number): AltarKind {
  const pool = ALTAR_KIND_POOLS[normalizeCampaignFloor(floorIndex)];
  const idx = (layoutHash >>> 0) % pool.length;
  return pool[idx] ?? 'vitality_pact';
}

const ELITE_TRIAL_KIND_POOLS: Readonly<
  Record<1 | 2 | 3 | 4 | 5, readonly EliteTrialKind[]>
> = {
  1: ['iron_gauntlet', 'iron_gauntlet', 'echo_duel', 'echo_duel', 'ember_crucible'],
  2: ['echo_duel', 'echo_duel', 'iron_gauntlet', 'ember_crucible'],
  3: ['iron_gauntlet', 'ember_crucible', 'iron_gauntlet', 'echo_duel'],
  4: ['ember_crucible', 'ember_crucible', 'iron_gauntlet', 'echo_duel'],
  5: ['echo_duel', 'ember_crucible', 'echo_duel', 'ember_crucible', 'iron_gauntlet'],
};

function computeEliteTrialLayoutHash(
  floorIndex: number,
  roomCount: number,
  playerPos: Point,
  stairsPos: Point,
  trialPos: Point,
): number {
  let h = 2166136261;
  const mix = (v: number): void => {
    h ^= v | 0;
    h = Math.imul(h, 16777619);
  };
  mix(floorIndex);
  mix(roomCount);
  mix(playerPos.x);
  mix(playerPos.y);
  mix(stairsPos.x);
  mix(stairsPos.y);
  mix(trialPos.x);
  mix(trialPos.y);
  mix(0x454c4954);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function selectEliteTrialKind(
  floorIndex: number,
  layoutHash: number,
): EliteTrialKind {
  const pool = ELITE_TRIAL_KIND_POOLS[normalizeCampaignFloor(floorIndex)];
  const idx = (layoutHash >>> 0) % pool.length;
  return pool[idx] ?? 'iron_gauntlet';
}

function selectEliteTrialRewardKind(layoutHash: number): EliteTrialRewardKind {
  let mixed = (layoutHash ^ (layoutHash >>> 16)) >>> 0;
  mixed = Math.imul(mixed, 0x7feb352d) >>> 0;
  mixed ^= mixed >>> 15;
  return (mixed & 1) === 0 ? 'rare_relic' : 'high_bond_sigil';
}

const SECRET_ROOM_KIND_POOLS: Readonly<
  Record<1 | 2 | 3 | 4 | 5, readonly SecretRoomKind[]>
> = {
  1: ['relic_cache', 'shrine_alcove', 'lore_vault'],
  2: ['shrine_alcove', 'lore_vault', 'relic_cache'],
  3: ['lore_vault', 'relic_cache', 'shrine_alcove'],
  4: ['relic_cache', 'lore_vault', 'shrine_alcove'],
  5: ['lore_vault', 'shrine_alcove', 'relic_cache'],
};

interface SecretChamberShape {
  readonly depth: number;
  readonly span: number;
  readonly lateralOffset: number;
  readonly sizeGroup: 0 | 1 | 2;
  readonly shapeRank: number;
}

function buildSecretChamberShapeList(
  style: 0 | 1 | 2,
  flipLateral: boolean,
): readonly SecretChamberShape[] {
  const o2a = flipLateral ? -1 : 0;
  const o2b = flipLateral ? 0 : -1;
  const o3a = flipLateral ? -2 : 0;
  const o3b = flipLateral ? 0 : -2;
  const fallbacks: readonly SecretChamberShape[] = [
    { depth: 2, span: 1, lateralOffset: 0, sizeGroup: 1, shapeRank: 4 },
    { depth: 1, span: 2, lateralOffset: o2a, sizeGroup: 1, shapeRank: 5 },
    { depth: 1, span: 2, lateralOffset: o2b, sizeGroup: 1, shapeRank: 5 },
    { depth: 1, span: 1, lateralOffset: 0, sizeGroup: 2, shapeRank: 6 },
  ];
  if (style === 1) {
    return [
      { depth: 3, span: 2, lateralOffset: o2a, sizeGroup: 0, shapeRank: 0 },
      { depth: 3, span: 2, lateralOffset: o2b, sizeGroup: 0, shapeRank: 0 },
      { depth: 2, span: 3, lateralOffset: -1, sizeGroup: 0, shapeRank: 1 },
      { depth: 2, span: 2, lateralOffset: o2a, sizeGroup: 0, shapeRank: 2 },
      { depth: 2, span: 2, lateralOffset: o2b, sizeGroup: 0, shapeRank: 2 },
      { depth: 2, span: 3, lateralOffset: o3a, sizeGroup: 0, shapeRank: 3 },
      { depth: 2, span: 3, lateralOffset: o3b, sizeGroup: 0, shapeRank: 3 },
      ...fallbacks,
    ];
  }
  if (style === 2) {
    return [
      { depth: 2, span: 2, lateralOffset: o2a, sizeGroup: 0, shapeRank: 0 },
      { depth: 2, span: 2, lateralOffset: o2b, sizeGroup: 0, shapeRank: 0 },
      { depth: 2, span: 3, lateralOffset: -1, sizeGroup: 0, shapeRank: 1 },
      { depth: 3, span: 2, lateralOffset: o2a, sizeGroup: 0, shapeRank: 2 },
      { depth: 3, span: 2, lateralOffset: o2b, sizeGroup: 0, shapeRank: 2 },
      { depth: 2, span: 3, lateralOffset: o3a, sizeGroup: 0, shapeRank: 3 },
      { depth: 2, span: 3, lateralOffset: o3b, sizeGroup: 0, shapeRank: 3 },
      ...fallbacks,
    ];
  }
  return [
    { depth: 2, span: 3, lateralOffset: -1, sizeGroup: 0, shapeRank: 0 },
    { depth: 3, span: 2, lateralOffset: o2a, sizeGroup: 0, shapeRank: 1 },
    { depth: 3, span: 2, lateralOffset: o2b, sizeGroup: 0, shapeRank: 1 },
    { depth: 2, span: 3, lateralOffset: o3a, sizeGroup: 0, shapeRank: 2 },
    { depth: 2, span: 3, lateralOffset: o3b, sizeGroup: 0, shapeRank: 2 },
    { depth: 2, span: 2, lateralOffset: o2a, sizeGroup: 0, shapeRank: 3 },
    { depth: 2, span: 2, lateralOffset: o2b, sizeGroup: 0, shapeRank: 3 },
    ...fallbacks,
  ];
}

const SECRET_CHAMBER_SHAPE_TABLES: readonly (readonly SecretChamberShape[])[] = [
  buildSecretChamberShapeList(0, false),
  buildSecretChamberShapeList(0, true),
  buildSecretChamberShapeList(1, false),
  buildSecretChamberShapeList(1, true),
  buildSecretChamberShapeList(2, false),
  buildSecretChamberShapeList(2, true),
];

/** Murmur3 uint32 avalanche finalizer for unbiased spatial & tie-break hashing. */
function mixUint32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function computeSecretRoomLayoutHash(
  floorIndex: number,
  roomCount: number,
  playerPos: Point,
  stairsPos: Point,
  crackedWallPos: Point,
  chamberSize: number,
): number {
  let h = 2166136261;
  const mix = (v: number): void => {
    h ^= v | 0;
    h = Math.imul(h, 16777619);
  };
  mix(floorIndex);
  mix(roomCount);
  mix(playerPos.x);
  mix(playerPos.y);
  mix(stairsPos.x);
  mix(stairsPos.y);
  mix(crackedWallPos.x);
  mix(crackedWallPos.y);
  mix(chamberSize);
  mix(0x53454352);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function selectSecretRoomKind(
  floorIndex: number,
  layoutHash: number,
): SecretRoomKind {
  const pool = SECRET_ROOM_KIND_POOLS[normalizeCampaignFloor(floorIndex)];
  const idx = (layoutHash >>> 0) % pool.length;
  return pool[idx] ?? 'relic_cache';
}

/**
 * Counts distinct physical doorway / escape exits around the 1-tile exterior
 * perimeter of `room`.
 *
 * - Every contiguous walkable Ring1 segment must actually open into the room
 *   (`hasRoomDoor`) AND reach at least one walkable Ring2 exit tile; dead-end
 *   Ring1 niches/alcoves with zero Ring2 exits score strictly 0.
 * - Multi-tile segments check for single-tile Ring1 cut vertices before
 *   counting distinct 4-connected outward exit clusters, capped by doorway
 *   width, exiting Ring1 cell count, and per-segment exit clusters.
 * - Finally, direct Ring2 clusters across all valid segments are grouped by
 *   walkable Ring2-shell components: a component connecting >= 2 direct
 *   clusters collapses to 1 iff a single Ring2 tile is a cut vertex sealing
 *   all Ring3 exits (catching shared 1-corridor bottlenecks without falsely
 *   collapsing multi-wall doorways connected by an open Ring2 loop).
 */
export function countRoomDoorways(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
): number {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    tiles.length !== width * height ||
    !Number.isInteger(room.x) ||
    !Number.isInteger(room.y) ||
    !Number.isInteger(room.width) ||
    !Number.isInteger(room.height) ||
    room.width <= 0 ||
    room.height <= 0 ||
    room.x < 0 ||
    room.y < 0 ||
    room.width > width - room.x ||
    room.height > height - room.y
  ) {
    return 0;
  }

  interface RingCell {
    readonly x: number;
    readonly y: number;
    readonly open: boolean;
    readonly hasRoomDoor: boolean;
    readonly isCorner: boolean;
  }

  const isTileWalkable = (x: number, y: number): boolean => {
    if (x < 0 || x >= width || y < 0 || y >= height) {
      return false;
    }
    const tile = tiles[y * width + x];
    return tile !== undefined && tile !== 'wall';
  };

  const x0 = room.x;
  const y0 = room.y;
  const x1 = room.x + room.width - 1;
  const y1 = room.y + room.height - 1;

  const isInRoomOrRing1 = (x: number, y: number): boolean =>
    x >= x0 - 1 && x <= x1 + 1 && y >= y0 - 1 && y <= y1 + 1;

  const isInRing2Shell = (x: number, y: number): boolean =>
    x >= x0 - 2 &&
    x <= x1 + 2 &&
    y >= y0 - 2 &&
    y <= y1 + 2 &&
    !isInRoomOrRing1(x, y);

  const ring: RingCell[] = [];

  // Top edge (left to right) + top-right corner
  for (let x = x0; x <= x1; x++) {
    const r1Open = isTileWalkable(x, y0 - 1);
    ring.push({
      x,
      y: y0 - 1,
      open: r1Open,
      hasRoomDoor: r1Open && isTileWalkable(x, y0),
      isCorner: false,
    });
  }
  ring.push({
    x: x1 + 1,
    y: y0 - 1,
    open: isTileWalkable(x1 + 1, y0 - 1),
    hasRoomDoor: false,
    isCorner: true,
  });

  // Right edge (top to bottom) + bottom-right corner
  for (let y = y0; y <= y1; y++) {
    const r1Open = isTileWalkable(x1 + 1, y);
    ring.push({
      x: x1 + 1,
      y,
      open: r1Open,
      hasRoomDoor: r1Open && isTileWalkable(x1, y),
      isCorner: false,
    });
  }
  ring.push({
    x: x1 + 1,
    y: y1 + 1,
    open: isTileWalkable(x1 + 1, y1 + 1),
    hasRoomDoor: false,
    isCorner: true,
  });

  // Bottom edge (right to left) + bottom-left corner
  for (let x = x1; x >= x0; x--) {
    const r1Open = isTileWalkable(x, y1 + 1);
    ring.push({
      x,
      y: y1 + 1,
      open: r1Open,
      hasRoomDoor: r1Open && isTileWalkable(x, y1),
      isCorner: false,
    });
  }
  ring.push({
    x: x0 - 1,
    y: y1 + 1,
    open: isTileWalkable(x0 - 1, y1 + 1),
    hasRoomDoor: false,
    isCorner: true,
  });

  // Left edge (bottom to top) + top-left corner
  for (let y = y1; y >= y0; y--) {
    const r1Open = isTileWalkable(x0 - 1, y);
    ring.push({
      x: x0 - 1,
      y,
      open: r1Open,
      hasRoomDoor: r1Open && isTileWalkable(x0, y),
      isCorner: false,
    });
  }
  ring.push({
    x: x0 - 1,
    y: y0 - 1,
    open: isTileWalkable(x0 - 1, y0 - 1),
    hasRoomDoor: false,
    isCorner: true,
  });

  const globalRing2Set = new Set<number>();
  const globalRing2Cells: Point[] = [];

  const scoreSegment = (
    segment: readonly RingCell[],
    isFullRing: boolean,
  ): number => {
    let cardinalCount = 0;
    for (const cell of segment) {
      if (cell.hasRoomDoor) {
        cardinalCount++;
      }
    }
    if (cardinalCount === 0) {
      return 0;
    }

    // Collect Ring2 outward cells for every valid segment (including 1-tile
    // openings) so 0-exit dead-end Ring1 niches never count as real doorways
    // and single-tile articulation bottlenecks are caught accurately.
    const ring2Set = new Set<number>();
    const ring2Cells: Point[] = [];
    const hasRing2 = new Array<boolean>(segment.length).fill(false);
    let exitingSegmentCells = 0;

    for (let i = 0; i < segment.length; i++) {
      const cell = segment[i];
      if (cell === undefined) continue;
      let cellExits = false;
      for (const d of CARDINAL_DIRS) {
        const nx = cell.x + d.x;
        const ny = cell.y + d.y;
        if (!isTileWalkable(nx, ny) || isInRoomOrRing1(nx, ny)) {
          continue;
        }
        cellExits = true;
        const key = ny * width + nx;
        if (!ring2Set.has(key)) {
          ring2Set.add(key);
          ring2Cells.push({ x: nx, y: ny });
        }
        if (!globalRing2Set.has(key)) {
          globalRing2Set.add(key);
          globalRing2Cells.push({ x: nx, y: ny });
        }
      }
      if (cellExits) {
        hasRing2[i] = true;
        exitingSegmentCells++;
      }
    }

    if (exitingSegmentCells === 0 || ring2Cells.length === 0) {
      return 0;
    }

    let exitClusters = 0;
    const visited = new Set<number>();
    for (const start of ring2Cells) {
      const startKey = start.y * width + start.x;
      if (visited.has(startKey)) {
        continue;
      }
      exitClusters++;
      const queue: Point[] = [start];
      visited.add(startKey);
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        if (cur === undefined) {
          break;
        }
        for (const d of CARDINAL_DIRS) {
          const nx = cur.x + d.x;
          const ny = cur.y + d.y;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
            continue;
          }
          const nKey = ny * width + nx;
          if (ring2Set.has(nKey) && !visited.has(nKey)) {
            visited.add(nKey);
            queue.push({ x: nx, y: ny });
          }
        }
      }
    }

    if (exitClusters === 0) {
      return 0;
    }

    if (exitClusters >= 2) {
      if (isFullRing) {
        if (exitingSegmentCells <= 1) {
          return 1;
        }
      } else {
        for (let skipIdx = 0; skipIdx < segment.length; skipIdx++) {
          let leftHasCardinal = false;
          let leftHasExit = false;
          for (let i = 0; i < skipIdx; i++) {
            const cell = segment[i];
            if (cell !== undefined && cell.hasRoomDoor) leftHasCardinal = true;
            if (hasRing2[i]) leftHasExit = true;
          }
          let rightHasCardinal = false;
          let rightHasExit = false;
          for (let i = skipIdx + 1; i < segment.length; i++) {
            const cell = segment[i];
            if (cell !== undefined && cell.hasRoomDoor) rightHasCardinal = true;
            if (hasRing2[i]) rightHasExit = true;
          }
          if (!(leftHasCardinal && leftHasExit) && !(rightHasCardinal && rightHasExit)) {
            return 1;
          }
        }
      }
    }

    return Math.min(cardinalCount, exitingSegmentCells, exitClusters);
  };

  let totalExits = 0;
  const firstClosed = ring.findIndex((cell) => !cell.open);
  if (firstClosed === -1) {
    totalExits = scoreSegment(ring, true);
  } else {
    let currentSegment: RingCell[] = [];
    for (let k = 0; k < ring.length; k++) {
      const cell = ring[(firstClosed + k) % ring.length];
      if (cell === undefined) continue;
      if (cell.open) {
        currentSegment.push(cell);
      } else if (currentSegment.length > 0) {
        totalExits += scoreSegment(currentSegment, false);
        currentSegment = [];
      }
    }
    if (currentSegment.length > 0) {
      totalExits += scoreSegment(currentSegment, false);
    }
  }

  if (totalExits === 0 || globalRing2Cells.length === 0) {
    return 0;
  }

  // Tier 1: Cluster directly-touched Ring2 exit tiles strictly via 4-adjacency
  // inside `globalRing2Set`.
  const directClusterId = new Map<number, number>();
  let directClusterCount = 0;
  for (const start of globalRing2Cells) {
    const startKey = start.y * width + start.x;
    if (directClusterId.has(startKey)) {
      continue;
    }
    const clusterId = directClusterCount++;
    directClusterId.set(startKey, clusterId);
    const queue: Point[] = [start];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      if (cur === undefined) {
        break;
      }
      for (const d of CARDINAL_DIRS) {
        const nx = cur.x + d.x;
        const ny = cur.y + d.y;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
          continue;
        }
        const nKey = ny * width + nx;
        if (globalRing2Set.has(nKey) && !directClusterId.has(nKey)) {
          directClusterId.set(nKey, clusterId);
          queue.push({ x: nx, y: ny });
        }
      }
    }
  }

  if (directClusterCount <= 1) {
    return Math.min(totalExits, directClusterCount);
  }

  // Tier 2: Group direct Ring2 clusters by walkable Ring2-shell component.
  // A Ring2 shell component connecting >= 2 direct clusters collapses to 1 ONLY
  // if a single Ring2 tile is a cut vertex sealing off all Ring3 exits (e.g. two
  // Ring1 holes funneling into one shared 1-exit Ring2 corridor); genuine multi-wall
  // doorways connected by an open Ring2 loop preserve their distinct doorway count.
  let effectiveGlobalClusters = 0;
  const shellVisited = new Set<number>();

  for (const start of globalRing2Cells) {
    const startKey = start.y * width + start.x;
    if (shellVisited.has(startKey)) {
      continue;
    }

    const compKeys = new Set<number>([startKey]);
    const compPoints: Point[] = [start];
    shellVisited.add(startKey);
    let head = 0;
    while (head < compPoints.length) {
      const cur = compPoints[head++];
      if (cur === undefined) {
        break;
      }
      for (const d of CARDINAL_DIRS) {
        const nx = cur.x + d.x;
        const ny = cur.y + d.y;
        if (!isTileWalkable(nx, ny)) {
          continue;
        }
        const nKey = ny * width + nx;
        if (shellVisited.has(nKey)) {
          continue;
        }
        if (globalRing2Set.has(nKey) || isInRing2Shell(nx, ny)) {
          shellVisited.add(nKey);
          compKeys.add(nKey);
          compPoints.push({ x: nx, y: ny });
        }
      }
    }

    const directIdsInComp = new Set<number>();
    const entryPoints: Point[] = [];
    const ring3ExitKeys = new Set<number>();

    for (const pt of compPoints) {
      const key = pt.y * width + pt.x;
      const dId = directClusterId.get(key);
      if (dId !== undefined) {
        directIdsInComp.add(dId);
        entryPoints.push(pt);
      }
      for (const d of CARDINAL_DIRS) {
        const rx = pt.x + d.x;
        const ry = pt.y + d.y;
        if (
          isTileWalkable(rx, ry) &&
          !isInRoomOrRing1(rx, ry) &&
          !isInRing2Shell(rx, ry)
        ) {
          ring3ExitKeys.add(key);
          break;
        }
      }
    }

    const directCount = directIdsInComp.size;
    if (directCount <= 1) {
      effectiveGlobalClusters += directCount;
      continue;
    }

    if (ring3ExitKeys.size <= 1) {
      effectiveGlobalClusters += 1;
      continue;
    }

    let hasRing2CutVertex = false;
    for (const blockedPt of compPoints) {
      const blockedKey = blockedPt.y * width + blockedPt.x;
      const seen = new Set<number>([blockedKey]);
      const bfsQueue: Point[] = [];
      let reachedRing3 = false;

      for (const ep of entryPoints) {
        const epKey = ep.y * width + ep.x;
        if (epKey === blockedKey || seen.has(epKey)) {
          continue;
        }
        if (ring3ExitKeys.has(epKey)) {
          reachedRing3 = true;
          break;
        }
        seen.add(epKey);
        bfsQueue.push(ep);
      }

      let bHead = 0;
      while (!reachedRing3 && bHead < bfsQueue.length) {
        const cur = bfsQueue[bHead++];
        if (cur === undefined) {
          break;
        }
        for (const d of CARDINAL_DIRS) {
          const nx = cur.x + d.x;
          const ny = cur.y + d.y;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
            continue;
          }
          const nKey = ny * width + nx;
          if (!compKeys.has(nKey) || seen.has(nKey)) {
            continue;
          }
          if (ring3ExitKeys.has(nKey)) {
            reachedRing3 = true;
            break;
          }
          seen.add(nKey);
          bfsQueue.push({ x: nx, y: ny });
        }
      }

      if (!reachedRing3) {
        hasRing2CutVertex = true;
        break;
      }
    }

    effectiveGlobalClusters += hasRing2CutVertex ? 1 : directCount;
  }

  return Math.min(totalExits, effectiveGlobalClusters);
}

const MAX_SPECIES_POOL_LEN = 4096;

function sanitizeSpeciesPool(raw: unknown): string[] {
  let len: number;
  try {
    if (!Array.isArray(raw)) {
      return [];
    }
    const rawLen: unknown = raw.length;
    if (
      typeof rawLen !== 'number' ||
      !Number.isInteger(rawLen) ||
      rawLen <= 0 ||
      rawLen > MAX_SPECIES_POOL_LEN
    ) {
      return [];
    }
    len = rawLen;
  } catch {
    return [];
  }
  const result: string[] = [];
  for (let i = 0; i < len; i++) {
    let entry: unknown;
    try {
      entry = raw[i];
    } catch {
      continue;
    }
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (trimmed.length > 0) {
        result.push(trimmed);
      }
    }
  }
  return result;
}

function isConfigObject(config: unknown): config is DungeonConfig {
  if (config === null || config === undefined || typeof config !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(config);
  } catch {
    return false;
  }
}

function readConfigProp<K extends keyof DungeonConfig>(
  config: DungeonConfig | null,
  key: K,
): unknown {
  if (config === null) {
    return undefined;
  }
  try {
    return config[key];
  } catch {
    return undefined;
  }
}

/**
 * Generates a deterministic procedural nocturnal ruin dungeon floor.
 */
export function generateDungeonFloor(
  rng: DungeonRng,
  config?: DungeonConfig,
): DungeonFloor {
  const safeConfig = isConfigObject(config) ? config : null;
  const width = clamp(
    safeInt(readConfigProp(safeConfig, 'width'), DEFAULT_WIDTH),
    MIN_WIDTH,
    MAX_WIDTH,
  );
  const height = clamp(
    safeInt(readConfigProp(safeConfig, 'height'), DEFAULT_HEIGHT),
    MIN_HEIGHT,
    MAX_HEIGHT,
  );
  const floorIndex = Math.max(
    1,
    safeInt(readConfigProp(safeConfig, 'floorIndex'), DEFAULT_FLOOR_INDEX),
  );
  const useFloorProfile = readConfigProp(safeConfig, 'useFloorProfile') === true;
  const profile = useFloorProfile ? getFloorStructuralProfile(floorIndex) : null;
  const rawVisionRadius = readConfigProp(safeConfig, 'visionRadius');
  const visionRadius =
    typeof rawVisionRadius === 'number' && Number.isFinite(rawVisionRadius)
      ? Math.max(1, Math.floor(rawVisionRadius))
      : profile !== null
        ? computeFloorVisionRadius(floorIndex)
        : DEFAULT_VISION_RADIUS;
  const rawTargetRooms = readConfigProp(safeConfig, 'targetRooms');
  const targetRooms =
    typeof rawTargetRooms === 'number' && Number.isFinite(rawTargetRooms)
      ? clamp(Math.floor(rawTargetRooms), 5, 16)
      : profile !== null
        ? randInt(rng, profile.roomCountRange[0], profile.roomCountRange[1])
        : randInt(rng, 7, 9);
  const rawIsBossFloor = readConfigProp(safeConfig, 'isBossFloor');
  const isBossFloor =
    typeof rawIsBossFloor === 'boolean'
      ? rawIsBossFloor
      : profile !== null
        ? profile.bossHall !== null
        : floorIndex % 3 === 0;
  const sanitizedSpeciesPool = sanitizeSpeciesPool(
    readConfigProp(safeConfig, 'speciesPool'),
  );
  const speciesPool: readonly string[] =
    sanitizedSpeciesPool.length > 0 ? sanitizedSpeciesPool : DEFAULT_SPECIES_POOL;
  const sanitizedEliteSpeciesPool = sanitizeSpeciesPool(
    readConfigProp(safeConfig, 'eliteSpeciesPool'),
  );
  const eliteSpeciesPool: readonly string[] =
    sanitizedEliteSpeciesPool.length > 0 ? sanitizedEliteSpeciesPool : speciesPool;
  const rawBossSpeciesId = readConfigProp(safeConfig, 'bossSpeciesId');
  const trimmedBossSpeciesId =
    typeof rawBossSpeciesId === 'string' ? rawBossSpeciesId.trim() : '';
  const bossSpeciesId =
    trimmedBossSpeciesId.length > 0
      ? trimmedBossSpeciesId
      : DEFAULT_BOSS_SPECIES_ID;
  const includeSanctuary =
    readConfigProp(safeConfig, 'includeSanctuary') === true;
  const includeVault = readConfigProp(safeConfig, 'includeVault') === true;
  const includeAltar = readConfigProp(safeConfig, 'includeAltar') === true;
  const includeEliteTrial =
    readConfigProp(safeConfig, 'includeEliteTrial') === true;
  const includeTraps = readConfigProp(safeConfig, 'includeTraps') === true;
  const includeSecretRoom =
    readConfigProp(safeConfig, 'includeSecretRoom') === true;

  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');

  // 1. Place rooms and carve floor rectangles.
  let rooms: MutableRoom[];
  let bossHallRoomId: number | null = null;
  let bossPrepRoomIds: readonly number[] = [];
  let bossHallAnchorSide: BossHallAnchorSide | null = null;

  if (profile !== null) {
    const placed = placeRoomsWithProfile(
      width,
      height,
      targetRooms,
      profile,
      isBossFloor,
      rng,
    );
    rooms = placed.rooms;
    bossHallRoomId = placed.bossHallRoomId;
    bossPrepRoomIds = placed.bossPrepRoomIds;
    bossHallAnchorSide = placed.bossHallAnchorSide;
  } else {
    rooms = placeRooms(width, height, targetRooms, rng);
  }
  for (const room of rooms) {
    carveRoom(tiles, width, room);
  }

  // 2. Connect rooms via MST + deliberate tactical loops.
  const adj =
    profile !== null
      ? connectRoomsWithLoops(
          tiles,
          width,
          height,
          rooms,
          rng,
          profile.extraLoopRange,
          bossHallRoomId,
          bossPrepRoomIds,
        )
      : connectRoomsWithLoops(tiles, width, height, rooms, rng);

  // 3. Assign spawn room and stairs room.
  let spawnRoom: MutableRoom;
  let stairsRoom: MutableRoom;
  let playerPos: Point;
  let distFromSpawn: Int32Array;

  const lockedBossHallRoom =
    bossHallRoomId !== null ? rooms[bossHallRoomId] : undefined;

  if (lockedBossHallRoom !== undefined && rooms.length > 1) {
    // Dedicated 3F/5F Boss Hall: lock stairsRoom = bossHallRoom and choose a far
    // non-prep spawn room (>= 80% of max BFS distance, preferring low-degree rooms).
    stairsRoom = lockedBossHallRoom;
    stairsRoom.kind = 'stairs';

    let distFromStairs = computeGridDistances(
      tiles,
      width,
      height,
      stairsRoom.center,
    );
    for (const room of rooms) {
      if ((distFromStairs[room.center.y * width + room.center.x] ?? -1) === -1) {
        const baseRepairPts = collectLCorridorPoints(
          stairsRoom.center,
          room.center,
          true,
        );
        const repairPts = chooseBossSafeCorridorPoints(
          tiles,
          width,
          height,
          stairsRoom,
          stairsRoom.center,
          room.center,
          baseRepairPts,
          true,
          'mst',
        );
        carveCorridorPoints(tiles, width, repairPts);
        distFromStairs = computeGridDistances(
          tiles,
          width,
          height,
          stairsRoom.center,
        );
      }
    }

    const nonPrepCandidates = rooms.filter(
      (r) => r.id !== stairsRoom.id && !bossPrepRoomIds.includes(r.id),
    );
    const baseSpawnCandidates =
      nonPrepCandidates.length > 0
        ? nonPrepCandidates
        : rooms.filter((r) => r.id !== stairsRoom.id);
    const oppositeHalfCandidates =
      bossHallAnchorSide === 'north'
        ? baseSpawnCandidates.filter((r) => r.center.y >= Math.floor(height / 2))
        : bossHallAnchorSide === 'south'
          ? baseSpawnCandidates.filter((r) => r.center.y < Math.floor(height / 2))
          : bossHallAnchorSide === 'west'
            ? baseSpawnCandidates.filter((r) => r.center.x >= Math.floor(width / 2))
            : bossHallAnchorSide === 'east'
              ? baseSpawnCandidates.filter((r) => r.center.x < Math.floor(width / 2))
              : [];
    const oppositeSideOfStairsCandidates =
      bossHallAnchorSide === 'north'
        ? baseSpawnCandidates.filter((r) => r.center.y > stairsRoom.center.y)
        : bossHallAnchorSide === 'south'
          ? baseSpawnCandidates.filter((r) => r.center.y < stairsRoom.center.y)
          : bossHallAnchorSide === 'west'
            ? baseSpawnCandidates.filter((r) => r.center.x > stairsRoom.center.x)
            : bossHallAnchorSide === 'east'
              ? baseSpawnCandidates.filter((r) => r.center.x < stairsRoom.center.x)
              : [];
    const eligibleSpawnRooms =
      oppositeHalfCandidates.length > 0
        ? oppositeHalfCandidates
        : oppositeSideOfStairsCandidates.length > 0
          ? oppositeSideOfStairsCandidates
          : baseSpawnCandidates;

    let maxDistFromStairs = -1;
    for (const r of eligibleSpawnRooms) {
      const d = distFromStairs[r.center.y * width + r.center.x] ?? -1;
      if (d > maxDistFromStairs) {
        maxDistFromStairs = d;
      }
    }
    const minFarDist = Math.floor((maxDistFromStairs * 4) / 5);
    const farCandidates = eligibleSpawnRooms.filter(
      (r) => (distFromStairs[r.center.y * width + r.center.x] ?? -1) >= minFarDist,
    );
    const lowDegreeFar = farCandidates.filter(
      (r) => (adj[r.id]?.length ?? 0) <= 2,
    );
    const spawnPool =
      lowDegreeFar.length > 0
        ? lowDegreeFar
        : farCandidates.length > 0
          ? farCandidates
          : eligibleSpawnRooms;

    const pickedSpawn =
      spawnPool[randInt(rng, 0, spawnPool.length - 1)] ?? eligibleSpawnRooms[0];
    if (pickedSpawn === undefined) {
      throw new Error('Dungeon generator failed to assign spawn room.');
    }
    spawnRoom = pickedSpawn;
    spawnRoom.kind = 'spawn';
    playerPos = { x: spawnRoom.center.x, y: spawnRoom.center.y };
    distFromSpawn = computeGridDistances(tiles, width, height, playerPos);
  } else {
    let spawnIndex = 0;
    if (rooms.length > 1) {
      const lowDegreeIndices: number[] = [];
      for (let i = 0; i < rooms.length; i++) {
        const deg = adj[i]?.length ?? 0;
        if (deg <= 2) {
          lowDegreeIndices.push(i);
        }
      }
      const pool = lowDegreeIndices.length > 0
        ? lowDegreeIndices
        : rooms.map((r) => r.id);
      spawnIndex = pool[randInt(rng, 0, pool.length - 1)] ?? 0;
    }

    const pickedSpawn = rooms[spawnIndex];
    if (pickedSpawn === undefined) {
      throw new Error('Dungeon generator failed to place any rooms.');
    }
    spawnRoom = pickedSpawn;
    spawnRoom.kind = 'spawn';
    playerPos = { x: spawnRoom.center.x, y: spawnRoom.center.y };

    // Verify reachability of every room center from spawn; repair if ever needed.
    distFromSpawn = computeGridDistances(tiles, width, height, playerPos);
    for (const room of rooms) {
      if ((distFromSpawn[room.center.y * width + room.center.x] ?? -1) === -1) {
        const repairPts = collectLCorridorPoints(playerPos, room.center, true);
        carveCorridorPoints(tiles, width, repairPts);
        distFromSpawn = computeGridDistances(tiles, width, height, playerPos);
      }
    }

    // Maximize true walkable BFS distance from spawn for stairs placement.
    let stairsIndex = spawnIndex === 0 && rooms.length > 1 ? 1 : 0;
    let bestStairsDist = -1;
    for (let i = 0; i < rooms.length; i++) {
      if (i === spawnIndex) continue;
      const room = rooms[i];
      if (room === undefined) continue;
      const d = distFromSpawn[room.center.y * width + room.center.x] ?? -1;
      if (d > bestStairsDist) {
        bestStairsDist = d;
        stairsIndex = i;
      }
    }

    stairsRoom = rooms[stairsIndex] ?? spawnRoom;
    if (stairsRoom.id !== spawnRoom.id) {
      stairsRoom.kind = 'stairs';
    }
  }

  const stairsPos: Point = { x: stairsRoom.center.x, y: stairsRoom.center.y };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

  // 4. Assign 1-2 relic shrine rooms, preferring side / lower-degree rooms
  // (and prioritizing 1 flanking boss prep room on dedicated boss-hall floors).
  const shrineCandidates: MutableRoom[] = rooms.filter(
    (r) => r.id !== spawnRoom.id && r.id !== stairsRoom.id,
  );
  shuffleInPlace(shrineCandidates, rng);
  shrineCandidates.sort((a, b) => {
    const degA = adj[a.id]?.length ?? 0;
    const degB = adj[b.id]?.length ?? 0;
    return degA - degB;
  });

  if (bossPrepRoomIds.length > 0) {
    const prepIdx = shrineCandidates.findIndex((r) =>
      bossPrepRoomIds.includes(r.id),
    );
    if (prepIdx > 0) {
      const [preferredPrep] = shrineCandidates.splice(prepIdx, 1);
      if (preferredPrep !== undefined) {
        shrineCandidates.unshift(preferredPrep);
      }
    }
  }

  const shrineCount = Math.min(shrineCandidates.length, randInt(rng, 1, 2));
  // On profiled floors with >= 2 shrines, avoid consuming the last strictly-optional
  // side chamber(s) with the 2nd shrine when a non-optional room is available (zero extra
  // RNG, toggle-independent of optional feature flags, zero legacy drift).
  const step4OptionalRoomIds = new Set<number>();
  let step4RemainingOptional = 0;
  const step4MinRemainingOptional =
    floorIndex >= 2 && width >= 24 && height >= 18 ? 2 : 1;
  if (profile !== null && shrineCount >= 2) {
    const bfsTotal = width * height;
    const bfsVis = new Uint8Array(bfsTotal);
    const bfsQ = new Int32Array(bfsTotal);
    const startIdx = playerPos.y * width + playerPos.x;
    const stairsIdx = stairsPos.y * width + stairsPos.x;
    const roomAnchors = rooms.map((r) => {
      const cIdx = r.center.y * width + r.center.x;
      if (tiles[cIdx] !== undefined && tiles[cIdx] !== 'wall') {
        return cIdx;
      }
      for (let ry = r.y; ry < r.y + r.height; ry++) {
        for (let rx = r.x; rx < r.x + r.width; rx++) {
          const rIdx = ry * width + rx;
          if (tiles[rIdx] !== undefined && tiles[rIdx] !== 'wall') {
            return rIdx;
          }
        }
      }
      return -1;
    });
    const isStep4RoomStrictlyOptional = (cand: MutableRoom): boolean => {
      const startTile = tiles[startIdx];
      if (startTile === undefined || startTile === 'wall' || pointInRoom(playerPos, cand)) {
        return false;
      }
      bfsVis.fill(0);
      let head = 0;
      let tail = 0;
      bfsVis[startIdx] = 1;
      bfsQ[tail++] = startIdx;
      const rx0 = cand.x;
      const ry0 = cand.y;
      const rx1 = cand.x + cand.width;
      const ry1 = cand.y + cand.height;
      while (head < tail) {
        const cur = bfsQ[head++];
        if (cur === undefined) break;
        const cx = cur % width;
        const cy = Math.trunc(cur / width);
        for (const d of CARDINAL_DIRS) {
          const nx = cx + d.x;
          const ny = cy + d.y;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          if (nx >= rx0 && nx < rx1 && ny >= ry0 && ny < ry1) continue;
          const nIdx = ny * width + nx;
          if (bfsVis[nIdx] === 1) continue;
          const nt = tiles[nIdx];
          if (nt === undefined || nt === 'wall') continue;
          bfsVis[nIdx] = 1;
          bfsQ[tail++] = nIdx;
        }
      }
      if (bfsVis[stairsIdx] !== 1) return false;
      for (let ri = 0; ri < rooms.length; ri++) {
        if (rooms[ri]?.id === cand.id) continue;
        const aIdx = roomAnchors[ri] ?? -1;
        if (aIdx >= 0 && bfsVis[aIdx] !== 1) return false;
      }
      return true;
    };
    for (const cand of shrineCandidates) {
      if (isStep4RoomStrictlyOptional(cand)) {
        step4OptionalRoomIds.add(cand.id);
        step4RemainingOptional += 1;
      }
    }
  }

  const shrineRooms: MutableRoom[] = [];
  for (let i = 0; i < shrineCount; i++) {
    let sr = shrineCandidates[i];
    if (
      profile !== null &&
      i >= 1 &&
      sr !== undefined &&
      step4OptionalRoomIds.has(sr.id) &&
      step4RemainingOptional - 1 < step4MinRemainingOptional
    ) {
      const nonOptIdx = shrineCandidates.findIndex(
        (cand, idx) => idx > i && !step4OptionalRoomIds.has(cand.id),
      );
      if (nonOptIdx > i) {
        const [nonOptRoom] = shrineCandidates.splice(nonOptIdx, 1);
        if (nonOptRoom !== undefined) {
          shrineCandidates.splice(i, 0, nonOptRoom);
          sr = nonOptRoom;
        }
      }
    }
    if (sr !== undefined) {
      sr.kind = 'shrine';
      shrineRooms.push(sr);
      if (step4OptionalRoomIds.has(sr.id)) {
        step4RemainingOptional -= 1;
      }
    }
  }

  // 5. Place optional ruined stone pillars inside large rooms for FOV cover
  // (with guaranteed symmetric colonnade inside dedicated 3F/5F Boss Halls).
  const protectedPoints: Point[] = [playerPos, stairsPos, ...rooms.map((r) => r.center)];
  const allowVerticalColonnade = profile?.preferElongatedRooms === true;
  if (
    lockedBossHallRoom !== undefined &&
    profile !== null &&
    profile.bossHall !== null
  ) {
    placeBossHallSymmetricPillars(
      tiles,
      width,
      height,
      lockedBossHallRoom,
      profile.bossHall,
      protectedPoints,
      bossHallAnchorSide,
    );
    placeRuinedPillars(
      tiles,
      width,
      height,
      rooms,
      protectedPoints,
      rng,
      lockedBossHallRoom.id,
      allowVerticalColonnade,
      true,
    );
  } else {
    placeRuinedPillars(
      tiles,
      width,
      height,
      rooms,
      protectedPoints,
      rng,
      null,
      allowVerticalColonnade,
      profile !== null,
    );
  }

  // Recompute distances after pillar placement for entity placement checks.
  distFromSpawn = computeGridDistances(tiles, width, height, playerPos);

  // Post-Step-5 immutable geometry cache (tiles never mutate again until Step 9.7 carving):
  // zero extra RNG, zero behavior change, accelerates Steps 6-10 & 9.7.
  const totalGridTiles = width * height;
  const tileCode = new Uint8Array(totalGridTiles);
  const adjToCorridorMask = new Uint8Array(totalGridTiles);
  const staticRoomIdxByTile = new Int32Array(totalGridTiles);
  staticRoomIdxByTile.fill(-1);
  for (let ri = 0; ri < rooms.length; ri++) {
    const r = rooms[ri];
    if (r === undefined) continue;
    const rx0 = Math.max(0, r.x);
    const ry0 = Math.max(0, r.y);
    const rx1 = Math.min(width, r.x + r.width);
    const ry1 = Math.min(height, r.y + r.height);
    for (let ry = ry0; ry < ry1; ry++) {
      const rowOff = ry * width;
      for (let rx = rx0; rx < rx1; rx++) {
        staticRoomIdxByTile[rowOff + rx] = ri;
      }
    }
  }
  const reachableWalkableIndices: number[] = [];
  const interiorWalkableIndices: number[] = [];
  const interiorFloorIndices: number[] = [];
  const interiorCorridorIndices: number[] = [];
  let maxReachableWalkDist = 0;
  const maxInteriorX = width - 1;
  const maxInteriorY = height - 1;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    const isInteriorY = y >= 1 && y < maxInteriorY;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      const t = tiles[idx];
      if (t === 'wall' || t === undefined) {
        continue;
      }
      const code = t === 'floor' ? 1 : t === 'corridor' ? 2 : 3;
      tileCode[idx] = code;
      if (code === 2) {
        if (y > 0) adjToCorridorMask[idx - width] = 1;
        if (x + 1 < width) adjToCorridorMask[idx + 1] = 1;
        if (y + 1 < height) adjToCorridorMask[idx + width] = 1;
        if (x > 0) adjToCorridorMask[idx - 1] = 1;
      }
      const dSpawn = distFromSpawn[idx] ?? -1;
      if (dSpawn >= 0) {
        if (dSpawn > maxReachableWalkDist) {
          maxReachableWalkDist = dSpawn;
        }
        reachableWalkableIndices.push(idx);
        if (isInteriorY && x >= 1 && x < maxInteriorX) {
          if (code === 1) {
            interiorFloorIndices.push(idx);
            interiorWalkableIndices.push(idx);
          } else if (code === 2) {
            interiorCorridorIndices.push(idx);
            interiorWalkableIndices.push(idx);
          }
        }
      }
    }
  }
  const roomDoorwayCache = new Int32Array(rooms.length);
  roomDoorwayCache.fill(-1);
  const getRoomDoorways = (
    room: Pick<Room, 'id' | 'x' | 'y' | 'width' | 'height'>,
  ): number => {
    const id = room.id;
    if (id >= 0 && id < roomDoorwayCache.length) {
      const cached = roomDoorwayCache[id] ?? -1;
      if (cached >= 0) {
        return cached;
      }
      const computed = countRoomDoorways(tiles, width, height, room);
      roomDoorwayCache[id] = computed;
      return computed;
    }
    return countRoomDoorways(tiles, width, height, room);
  };
  let sharedArticWork: WalkableArticulationWork | null = null;
  const getSharedArticWork = (): WalkableArticulationWork => {
    if (sharedArticWork === null) {
      sharedArticWork = createWalkableArticulationWork(totalGridTiles);
    }
    return sharedArticWork;
  };
  let cachedBaseArtic: WalkableArticulationResult | null = null;
  const getBaseArticulation = (): WalkableArticulationResult => {
    if (cachedBaseArtic === null) {
      cachedBaseArtic = computeWalkableArticulation(
        tiles,
        width,
        height,
        playerPos.y * width + playerPos.x,
        null,
        tileCode,
        createWalkableArticulationScratch(totalGridTiles, getSharedArticWork()),
      );
    }
    return cachedBaseArtic;
  };

  // Compute initial FOV once geometry (rooms, corridors, pillars) is finalized.
  // Zero RNG calls; reused for Turn-1 LOS safety (rooms, corridors, sentinels) and Step 7 output.
  const initialVisible = computeVisible(width, height, tiles, playerPos, visionRadius);
  // Zero-RNG extended Turn-0 echo FOV solely for bell_echo floors (5F) where boss aggroRadius
  // exceeds visionRadius; null on legacy (profile === null) and 1F-4F floors for bit-identity.
  const initialEchoVisible =
    profile !== null &&
    profile.aggroRadiusDelta > 0 &&
    visionRadius >= profile.baseVisionRadius
      ? computeVisible(
          width,
          height,
          tiles,
          playerPos,
          visionRadius + profile.aggroRadiusDelta,
        )
      : null;
  const isTurn0VisibleForAggro = (idx: number, targetAggroRadius: number): boolean =>
    initialVisible[idx] === true ||
    (initialEchoVisible !== null &&
      targetAggroRadius > visionRadius &&
      initialEchoVisible[idx] === true);

  // 6. Place shrines and tactical encounters with strict zero-overlap guarantees.
  const occupied = new Uint8Array(width * height);
  occupied[playerPos.y * width + playerPos.x] = 1;
  occupied[stairsPos.y * width + stairsPos.x] = 1;

  const shrines: ShrineNode[] = [];
  for (let i = 0; i < shrineRooms.length; i++) {
    const room = shrineRooms[i];
    if (room === undefined) continue;
    const pos: Point = { x: room.center.x, y: room.center.y };
    const idx = pos.y * width + pos.x;
    if (occupied[idx] === 0 && tiles[idx] !== 'wall') {
      occupied[idx] = 1;
      shrines.push({
        id: `shrine-${floorIndex}-${shrines.length}`,
        pos,
        claimed: false,
      });
    }
  }

  const desiredEncounters = randInt(rng, 4, 6);
  const remainingTiers: EncounterTier[] = [];
  if (isBossFloor) {
    remainingTiers.push('boss');
    if (desiredEncounters >= 4) {
      remainingTiers.push('elite');
    }
  } else {
    remainingTiers.push('elite');
  }
  while (remainingTiers.length < desiredEncounters) {
    remainingTiers.push('common');
  }

  const encounters: EncounterNode[] = [];
  const isAvailableTile = (p: Point): boolean => {
    const idx = p.y * width + p.x;
    return (
      tiles[idx] !== undefined &&
      tiles[idx] !== 'wall' &&
      occupied[idx] === 0 &&
      (distFromSpawn[idx] ?? -1) >= 0
    );
  };

  const pickSpeciesId = (tier: EncounterTier): string => {
    if (tier === 'boss') {
      return bossSpeciesId;
    }
    const pool = tier === 'elite' ? eliteSpeciesPool : speciesPool;
    const idx = randInt(rng, 0, pool.length - 1);
    return pool[idx] ?? DEFAULT_SPECIES_POOL[0];
  };

  const aggroRadiusForTier = (tier: EncounterTier): number =>
    profile !== null
      ? computeFloorAggroRadius(floorIndex, tier === 'boss')
      : tier === 'boss'
        ? BOSS_AGGRO_RADIUS
        : DEFAULT_AGGRO_RADIUS;

  const addEncounter = (pos: Point, tier: EncounterTier): void => {
    occupied[pos.y * width + pos.x] = 1;
    encounters.push({
      id: `enc-${floorIndex}-${encounters.length}`,
      speciesId: pickSpeciesId(tier),
      pos,
      tier,
      aiState: 'idle',
      aggroRadius: aggroRadiusForTier(tier),
      resolved: false,
    });
  };

  const collectRoomTiles = (room: MutableRoom): Point[] => {
    const pts: Point[] = [];
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        const p: Point = { x, y };
        if (isAvailableTile(p)) {
          pts.push(p);
        }
      }
    }
    return pts;
  };

  // Zero-RNG Turn-0 LOS + aggroRadius safety predicate for room floor tiles.
  // Preserves already-safe behind-wall placements while preventing Turn-1 LOS+aggro ambushes
  // (including 5F bell_echo extended LOS when targetAggroRadius > visionRadius).
  const isTurn0SafeRoomTile = (p: Point, targetAggroRadius: number): boolean => {
    const idx = p.y * width + p.x;
    return !(
      isTurn0VisibleForAggro(idx, targetAggroRadius) &&
      manhattan(p, playerPos) <= targetAggroRadius
    );
  };
  const enforceStep7StairsSpacing = useFloorProfile || width < 44 || height < 28;
  const isStairsSpaced = (p: Point): boolean =>
    !enforceStep7StairsSpacing || manhattan(p, stairsPos) >= 2;
  const pickSafeRoomTile = (
    roomTiles: readonly Point[],
    targetAggroRadius: number,
  ): Point | undefined => {
    const isSpaced = (p: Point): boolean =>
      encounters.every((e) => manhattan(p, e.pos) >= 3);
    return (
      roomTiles.find(
        (p) => isSpaced(p) && isStairsSpaced(p) && isTurn0SafeRoomTile(p, targetAggroRadius),
      ) ??
      roomTiles.find((p) => isStairsSpaced(p) && isTurn0SafeRoomTile(p, targetAggroRadius)) ??
      roomTiles.find((p) => isSpaced(p) && isTurn0SafeRoomTile(p, targetAggroRadius)) ??
      roomTiles.find((p) => isTurn0SafeRoomTile(p, targetAggroRadius))
    );
  };

  const seededRooms = new Uint8Array(rooms.length);
  seededRooms[spawnRoom.id] = 1;

  // 1. Boss guards the stairs chamber (near stairs, never on stairs tile).
  if (remainingTiers[0] === 'boss') {
    const stairsTiles = collectRoomTiles(stairsRoom);
    if (stairsTiles.length > 0) {
      shuffleInPlace(stairsTiles, rng);
      const bossAggroRadius = aggroRadiusForTier('boss');
      // Zero-RNG Turn-1 spawn-step safety masks on profiled floors (profile !== null):
      // prevent Boss placement (3F, 5F, and +vision 5F) from waking when the player takes
      // a single cardinal step while still inside `spawnRoom`.
      const turn1SpawnStepMasks: readonly {
        readonly pos: Point;
        readonly visible: readonly boolean[];
      }[] = (() => {
        if (profile === null) {
          return [];
        }
        const stepLosRadius =
          initialEchoVisible !== null && bossAggroRadius > visionRadius
            ? visionRadius + profile.aggroRadiusDelta
            : visionRadius;
        const masks: { readonly pos: Point; readonly visible: readonly boolean[] }[] = [];
        for (const dir of CARDINAL_DIRS) {
          const sx = playerPos.x + dir.x;
          const sy = playerPos.y + dir.y;
          if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
            continue;
          }
          const stepPos: Point = { x: sx, y: sy };
          if (!pointInRoom(stepPos, spawnRoom)) {
            continue;
          }
          const stepTile = tiles[sy * width + sx];
          if (stepTile === undefined || stepTile === 'wall') {
            continue;
          }
          const minRoomDx =
            sx < stairsRoom.x
              ? stairsRoom.x - sx
              : sx >= stairsRoom.x + stairsRoom.width
                ? sx - (stairsRoom.x + stairsRoom.width - 1)
                : 0;
          const minRoomDy =
            sy < stairsRoom.y
              ? stairsRoom.y - sy
              : sy >= stairsRoom.y + stairsRoom.height
                ? sy - (stairsRoom.y + stairsRoom.height - 1)
                : 0;
          if (minRoomDx + minRoomDy > bossAggroRadius) {
            continue;
          }
          masks.push({
            pos: stepPos,
            visible: computeVisible(width, height, tiles, stepPos, stepLosRadius),
          });
        }
        return masks;
      })();
      const isTurn1SpawnStepSafeForBoss = (p: Point): boolean => {
        if (turn1SpawnStepMasks.length === 0) {
          return true;
        }
        const idx = p.y * width + p.x;
        for (const step of turn1SpawnStepMasks) {
          if (
            manhattan(p, step.pos) <= bossAggroRadius &&
            step.visible[idx] === true
          ) {
            return false;
          }
        }
        return true;
      };
      if (lockedBossHallRoom !== undefined) {
        // Ceremonial axis boss staging: prefer approach side of stairsPos at
        // Manhattan distance 2 (falling back to 1..3), never on stairs or pillars,
        // and never triggering a Turn-0 ambush (+1000) or Turn-1 spawn-step ambush (+500).
        const isVerticalAxis =
          bossHallAnchorSide === 'north' || bossHallAnchorSide === 'south';
        const approachSign = isVerticalAxis
          ? bossHallAnchorSide === 'north'
            ? 1
            : -1
          : bossHallAnchorSide === 'west'
            ? 1
            : bossHallAnchorSide === 'east'
              ? -1
              : spawnRoom.center.x >= stairsPos.x
                ? 1
                : -1;
        const bossTileScore = (p: Point): number => {
          const safetyPenalty =
            (isTurn0SafeRoomTile(p, bossAggroRadius) ? 0 : 1000) +
            (isTurn1SpawnStepSafeForBoss(p) ? 0 : 500);
          const dist = manhattan(p, stairsPos);
          const axisSigned = isVerticalAxis
            ? (p.y - stairsPos.y) * approachSign
            : (p.x - stairsPos.x) * approachSign;
          const perpAbs = isVerticalAxis
            ? Math.abs(p.x - stairsPos.x)
            : Math.abs(p.y - stairsPos.y);
          if (perpAbs === 0 && axisSigned === 2) {
            return safetyPenalty;
          }
          if (axisSigned > 0 && dist >= 1 && dist <= 3) {
            return safetyPenalty + 10 + Math.abs(dist - 2) * 4 + perpAbs;
          }
          if (dist >= 1 && dist <= 3) {
            return safetyPenalty + 40 + Math.abs(dist - 2) * 4 + perpAbs;
          }
          return safetyPenalty + 100 + dist;
        };
        stairsTiles.sort((a, b) => bossTileScore(a) - bossTileScore(b));
      } else {
        const bossSafetyRank = (p: Point): number =>
          (isTurn0SafeRoomTile(p, bossAggroRadius) ? 0 : 2) +
          (isTurn1SpawnStepSafeForBoss(p) ? 0 : 1);
        stairsTiles.sort((a, b) => {
          const safeDiff = bossSafetyRank(a) - bossSafetyRank(b);
          if (safeDiff !== 0) return safeDiff;
          return manhattan(a, stairsPos) - manhattan(b, stairsPos);
        });
      }
      const guardTile = stairsTiles[0];
      if (guardTile !== undefined) {
        addEncounter(guardTile, 'boss');
        remainingTiers.shift();
        seededRooms[stairsRoom.id] = 1;
      }
    }
  }

  // 2. Guarantee 1 encounter in a room adjacent to spawnRoom (preferring unseeded
  // non-stairs rooms closest to spawn) so players quickly spot a chasing wild beast.
  if (remainingTiers.length > 0) {
    const adjacentIds = adj[spawnRoom.id] ?? [];
    const adjacentRooms: MutableRoom[] = [];
    for (const id of adjacentIds) {
      const room = rooms[id];
      if (
        room !== undefined &&
        room.id !== spawnRoom.id &&
        !adjacentRooms.some((existing) => existing.id === room.id) &&
        collectRoomTiles(room).length > 0
      ) {
        adjacentRooms.push(room);
      }
    }

    const nearbyTierIdxForRoom = (room: MutableRoom): number => {
      const preferredIdx =
        room.kind === 'shrine'
          ? 0
          : remainingTiers.findIndex((t) => t === 'common');
      return preferredIdx >= 0 ? preferredIdx : 0;
    };
    const roomHasTurn0SafeTileForNearby = (room: MutableRoom): boolean => {
      const candidateTier = remainingTiers[nearbyTierIdxForRoom(room)];
      const targetAggro =
        candidateTier !== undefined
          ? aggroRadiusForTier(candidateTier)
          : aggroRadiusForTier('common');
      return collectRoomTiles(room).some((p) => isTurn0SafeRoomTile(p, targetAggro));
    };
    const compareNearbyRooms = (a: MutableRoom, b: MutableRoom): number => {
      const safeDiff =
        (roomHasTurn0SafeTileForNearby(a) ? 0 : 1) -
        (roomHasTurn0SafeTileForNearby(b) ? 0 : 1);
      if (safeDiff !== 0) return safeDiff;
      const seededDiff = (seededRooms[a.id] ?? 0) - (seededRooms[b.id] ?? 0);
      if (seededDiff !== 0) return seededDiff;
      const stairsDiff = (a.kind === 'stairs' ? 1 : 0) - (b.kind === 'stairs' ? 1 : 0);
      if (stairsDiff !== 0) return stairsDiff;
      const da = distFromSpawn[a.center.y * width + a.center.x] ?? Number.MAX_SAFE_INTEGER;
      const db = distFromSpawn[b.center.y * width + b.center.x] ?? Number.MAX_SAFE_INTEGER;
      return da - db;
    };

    let nearbyRoom: MutableRoom | undefined;
    if (adjacentRooms.length > 0) {
      shuffleInPlace(adjacentRooms, rng);
      adjacentRooms.sort(compareNearbyRooms);
      const firstAdj = adjacentRooms.find(
        (r) => !(isBossFloor && r.id === stairsRoom.id) && roomHasTurn0SafeTileForNearby(r),
      );
      if (firstAdj !== undefined) {
        nearbyRoom = firstAdj;
      }
    }
    if (nearbyRoom === undefined) {
      const fallbackRooms = rooms.filter(
        (r) =>
          r.id !== spawnRoom.id &&
          !(isBossFloor && r.id === stairsRoom.id) &&
          collectRoomTiles(r).length > 0,
      );
      fallbackRooms.sort(compareNearbyRooms);
      if (
        fallbackRooms[0] !== undefined &&
        roomHasTurn0SafeTileForNearby(fallbackRooms[0])
      ) {
        nearbyRoom = fallbackRooms[0];
      }
    }

    if (nearbyRoom !== undefined) {
      const roomTiles = collectRoomTiles(nearbyRoom);
      shuffleInPlace(roomTiles, rng);
      const tierIdx = nearbyTierIdxForRoom(nearbyRoom);
      const candidateTier = remainingTiers[tierIdx];
      const targetAggroRadius =
        candidateTier !== undefined
          ? aggroRadiusForTier(candidateTier)
          : aggroRadiusForTier('common');
      const chosen = pickSafeRoomTile(roomTiles, targetAggroRadius);

      if (chosen !== undefined) {
        const [tier] = remainingTiers.splice(tierIdx, 1);
        if (tier !== undefined) {
          addEncounter(chosen, tier);
          seededRooms[nearbyRoom.id] = 1;
        }
      }
    }
  }

  // 3. Spread remaining encounters across distinct unseeded non-spawn rooms,
  // prioritizing shrine rooms before normal rooms so shrines are guarded.
  const nonSpawnRooms = rooms.filter(
    (r) => r.id !== spawnRoom.id && seededRooms[r.id] === 0,
  );
  shuffleInPlace(nonSpawnRooms, rng);
  const roomPriority = (kind: RoomKind): number => {
    // Vault rooms are designated later in Step 9 (zero extra RNG), so only
    // spawn/shrine/normal/stairs exist during encounter seeding.
    switch (kind) {
      case 'shrine':
        return 0;
      case 'stairs':
        return 2;
      case 'spawn':
        return 3;
      default:
        return 1;
    }
  };
  nonSpawnRooms.sort((a, b) => roomPriority(a.kind) - roomPriority(b.kind));

  // Optional corridor chokepoint encounters (away from spawn room) for tactical variety.
  // Populated and shuffled before post-shuffle safety filtering so legacy RNG streams stay 100% intact.
  const chokepointCandidates: Point[] = [];
  for (let ci = 0; ci < interiorCorridorIndices.length; ci++) {
    const idx = interiorCorridorIndices[ci] ?? -1;
    if (idx < 0 || occupied[idx] !== 0 || (distFromSpawn[idx] ?? 0) < 5) {
      continue;
    }
    if (
      tileCode[idx - width] === 1 ||
      tileCode[idx + 1] === 1 ||
      tileCode[idx + width] === 1 ||
      tileCode[idx - 1] === 1
    ) {
      const x = idx % width;
      chokepointCandidates.push({ x, y: (idx - x) / width });
    }
  }
  shuffleInPlace(chokepointCandidates, rng);

  // Under floor-profile mode, avoid plugging the sole doorway of any single-doorway room
  // during Step 6 corridor placement (preserving legacy useFloorProfile: false bit-identically).
  const singleDoorwayRooms: readonly MutableRoom[] =
    profile !== null
      ? rooms.filter((r) => getRoomDoorways(r) === 1)
      : [];
  const isAdjacentToSingleDoorwayRoom = (p: Point): boolean =>
    singleDoorwayRooms.some((r) => isOrthogonallyAdjacentToRoom(p, r));

  // Two-tier corridor safety predicates:
  // - Strict: never orthogonally adjacent to spawnRoom, never in Turn-0 LOS, never within aggroRadius.
  // - Compact fallback: still strictly forbids spawnRoom doorways AND simultaneous Turn-0 LOS + aggroRadius.
  const isStrictSafeChokepoint = (
    p: Point,
    targetAggroRadius: number,
    forbidSingleDoorway = false,
  ): boolean => {
    const idx = p.y * width + p.x;
    if (forbidSingleDoorway && isAdjacentToSingleDoorwayRoom(p)) {
      return false;
    }
    return (
      !isOrthogonallyAdjacentToRoom(p, spawnRoom) &&
      !isTurn0VisibleForAggro(idx, targetAggroRadius) &&
      manhattan(p, playerPos) > targetAggroRadius
    );
  };
  const isCompactSafeChokepoint = (
    p: Point,
    targetAggroRadius: number,
    forbidSingleDoorway = false,
  ): boolean => {
    const idx = p.y * width + p.x;
    if (isOrthogonallyAdjacentToRoom(p, spawnRoom)) {
      return false;
    }
    if (forbidSingleDoorway && isAdjacentToSingleDoorwayRoom(p)) {
      return false;
    }
    return !(
      isTurn0VisibleForAggro(idx, targetAggroRadius) &&
      manhattan(p, playerPos) <= targetAggroRadius
    );
  };
  const pickChokepoint = (
    targetAggroRadius: number,
    allowCompactFallback: boolean,
    allowRelaxedSpacing = false,
  ): Point | undefined => {
    const pickWithPolicies = (
      requireStairsSpaced: boolean,
      forbidSingleDoorway: boolean,
    ): Point | undefined => {
      const stairsOk = (p: Point): boolean => !requireStairsSpaced || isStairsSpaced(p);
      const strictSpacedPick = chokepointCandidates.find(
        (p) =>
          isAvailableTile(p) &&
          stairsOk(p) &&
          isStrictSafeChokepoint(p, targetAggroRadius, forbidSingleDoorway) &&
          encounters.every((e) => manhattan(p, e.pos) >= 3),
      );
      if (strictSpacedPick !== undefined) {
        return strictSpacedPick;
      }
      if (allowRelaxedSpacing) {
        const strictUnspacedPick = chokepointCandidates.find(
          (p) =>
            isAvailableTile(p) &&
            stairsOk(p) &&
            isStrictSafeChokepoint(p, targetAggroRadius, forbidSingleDoorway),
        );
        if (strictUnspacedPick !== undefined) {
          return strictUnspacedPick;
        }
      }
      if (!allowCompactFallback) {
        return undefined;
      }
      const isUnseenCompactSafe = (p: Point): boolean =>
        isCompactSafeChokepoint(p, targetAggroRadius, forbidSingleDoorway) &&
        !isTurn0VisibleForAggro(p.y * width + p.x, targetAggroRadius);
      const compactSpacedPick =
        chokepointCandidates.find(
          (p) =>
            isAvailableTile(p) &&
            stairsOk(p) &&
            isUnseenCompactSafe(p) &&
            encounters.every((e) => manhattan(p, e.pos) >= 3),
        ) ??
        chokepointCandidates.find(
          (p) =>
            isAvailableTile(p) &&
            stairsOk(p) &&
            isCompactSafeChokepoint(p, targetAggroRadius, forbidSingleDoorway) &&
            encounters.every((e) => manhattan(p, e.pos) >= 3),
        );
      if (compactSpacedPick !== undefined || !allowRelaxedSpacing) {
        return compactSpacedPick;
      }
      return (
        chokepointCandidates.find(
          (p) => isAvailableTile(p) && stairsOk(p) && isUnseenCompactSafe(p),
        ) ??
        chokepointCandidates.find(
          (p) =>
            isAvailableTile(p) &&
            stairsOk(p) &&
            isCompactSafeChokepoint(p, targetAggroRadius, forbidSingleDoorway),
        )
      );
    };
    const stairsPolicies: readonly boolean[] = enforceStep7StairsSpacing
      ? [true, false]
      : [false];
    const soleDoorPolicies: readonly boolean[] =
      profile !== null
        ? allowCompactFallback
          ? ([true, false] as const)
          : ([true] as const)
        : ([false] as const);
    for (const forbidSingleDoorway of soleDoorPolicies) {
      for (const requireStairsSpaced of stairsPolicies) {
        const picked = pickWithPolicies(requireStairsSpaced, forbidSingleDoorway);
        if (picked !== undefined) {
          return picked;
        }
      }
    }
    return undefined;
  };

  // Under floor-profile mode, roll/guarantee corridor chokepoint ambushers BEFORE
  // exhausting non-spawn rooms so 4F aqueduct delivers real corridor chokepoints,
  // while never starving any unseeded Relic Shrine room of its guard.
  const unseededShrineCount = nonSpawnRooms.filter(
    (r) => r.kind === 'shrine',
  ).length;
  if (
    profile !== null &&
    profile.corridorChokepointChancePct > 0 &&
    chokepointCandidates.length > 0 &&
    remainingTiers.length >= 2 &&
    remainingTiers.length > unseededShrineCount
  ) {
    const placeProfileChokepoint = (
      allowCompactFallback: boolean,
      allowRelaxedSpacing = false,
    ): boolean => {
      const commonIdx = remainingTiers.findIndex((t) => t === 'common');
      const tierIdx = commonIdx >= 0 ? commonIdx : 0;
      const candidateTier = remainingTiers[tierIdx];
      if (candidateTier === undefined) {
        return false;
      }
      const choke = pickChokepoint(
        aggroRadiusForTier(candidateTier),
        allowCompactFallback,
        allowRelaxedSpacing,
      );
      if (choke === undefined) {
        return false;
      }
      const [tier] = remainingTiers.splice(tierIdx, 1);
      if (tier === undefined) {
        return false;
      }
      addEncounter(choke, tier);
      return true;
    };

    if (profile.corridorChokepointChancePct >= 35) {
      // 4F aqueduct: guarantee 1 corridor chokepoint common + roll for a 2nd spaced chokepoint.
      placeProfileChokepoint(true, true);
      if (
        remainingTiers.length >= 3 &&
        remainingTiers.length > unseededShrineCount + 1 &&
        randInt(rng, 1, 100) <= profile.corridorChokepointChancePct
      ) {
        placeProfileChokepoint(false);
      }
    } else if (randInt(rng, 1, 100) <= profile.corridorChokepointChancePct) {
      placeProfileChokepoint(false);
    }
  }

  // Place up to 1 encounter per distinct unseeded non-spawn room.
  for (const room of nonSpawnRooms) {
    if (remainingTiers.length === 0) break;

    const roomTiles = collectRoomTiles(room);
    if (roomTiles.length === 0) continue;
    shuffleInPlace(roomTiles, rng);

    // Prefer Turn-0 LOS + aggroRadius safe tiles spaced away from existing encounters;
    // skip completely Turn-0-unsafe rooms so safe rooms / Step 6.3d place safely first.
    const nextTier = remainingTiers[0];
    const targetAggroRadius =
      nextTier !== undefined
        ? aggroRadiusForTier(nextTier)
        : aggroRadiusForTier('common');
    const chosen = pickSafeRoomTile(roomTiles, targetAggroRadius);

    if (chosen !== undefined) {
      const tier = remainingTiers.shift();
      if (tier !== undefined) {
        addEncounter(chosen, tier);
        seededRooms[room.id] = 1;
      }
    }
  }

  // Place one encounter in a corridor doorway chokepoint if we still have tiers left.
  // Compact fallback is strictly reserved for 4F's required corridor encounter above;
  // leftover slots here require strict safety and otherwise fall through to safe room tiles.
  if (remainingTiers.length > 0 && chokepointCandidates.length > 0) {
    const nextTier = remainingTiers[0];
    if (nextTier !== undefined) {
      const choke = pickChokepoint(aggroRadiusForTier(nextTier), false);
      if (choke !== undefined) {
        const tier = remainingTiers.shift();
        if (tier !== undefined) {
          addEncounter(choke, tier);
        }
      }
    }
  }

  // Fill any remaining encounters in non-spawn walkable tiles, spaced out.
  if (remainingTiers.length > 0) {
    const extraCandidates: Point[] = [];
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const p: Point = { x, y };
        if (!isAvailableTile(p)) continue;
        if (pointInRoom(p, spawnRoom)) continue;
        extraCandidates.push(p);
      }
    }
    shuffleInPlace(extraCandidates, rng);

    const placeExtraPass = (
      requireSpaced: boolean,
      corridorCheck: (p: Point, targetAggroRadius: number) => boolean,
      roomCheck: (p: Point, targetAggroRadius: number) => boolean,
      requireStairsSpaced = true,
      allowBossHall = false,
    ): void => {
      for (const p of extraCandidates) {
        if (remainingTiers.length === 0) break;
        const nextTier = remainingTiers[0];
        if (nextTier === undefined) break;
        if (!isAvailableTile(p)) continue;
        if (!allowBossHall && isBossFloor && pointInRoom(p, stairsRoom)) continue;
        if (requireStairsSpaced && !isStairsSpaced(p)) continue;
        const targetAggro = aggroRadiusForTier(nextTier);
        const isCorridor = tiles[p.y * width + p.x] === 'corridor';
        if (
          isCorridor
            ? !corridorCheck(p, targetAggro)
            : !roomCheck(p, targetAggro)
        ) {
          continue;
        }
        if (requireSpaced && !encounters.every((e) => manhattan(p, e.pos) >= 3)) {
          continue;
        }
        const tier = remainingTiers.shift();
        if (tier !== undefined) {
          addEncounter(p, tier);
        }
      }
    };

    const isUnseenCompactSafeChokepoint = (
      p: Point,
      targetAggroRadius: number,
      forbidSingleDoorway = false,
    ): boolean =>
      isCompactSafeChokepoint(p, targetAggroRadius, forbidSingleDoorway) &&
      !isTurn0VisibleForAggro(p.y * width + p.x, targetAggroRadius);

    const stairsPolicies: readonly boolean[] = enforceStep7StairsSpacing
      ? [true, false]
      : [false];
    const bossHallPolicies: readonly boolean[] = isBossFloor ? [false, true] : [true];
    const extraSoleDoorPolicies: readonly boolean[] =
      singleDoorwayRooms.length > 0 ? [true, false] : [false];
    for (const allowBossHall of bossHallPolicies) {
      if (remainingTiers.length === 0) break;
      for (const forbidSingleDoorway of extraSoleDoorPolicies) {
        if (remainingTiers.length === 0) break;
        const strictCorr = (p: Point, r: number): boolean =>
          isStrictSafeChokepoint(p, r, forbidSingleDoorway);
        const unseenCompactCorr = (p: Point, r: number): boolean =>
          isUnseenCompactSafeChokepoint(p, r, forbidSingleDoorway);
        const compactCorr = (p: Point, r: number): boolean =>
          isCompactSafeChokepoint(p, r, forbidSingleDoorway);
        for (const requireStairsSpaced of stairsPolicies) {
          // Tier 1: spaced (>= 3) & Turn-0-safe room floors + strict-safe corridors.
          placeExtraPass(true, strictCorr, isTurn0SafeRoomTile, requireStairsSpaced, allowBossHall);
          // Tier 2: relax spacing on compact maps while preserving Turn-0-safe rooms & strict-safe corridors.
          placeExtraPass(false, strictCorr, isTurn0SafeRoomTile, requireStairsSpaced, allowBossHall);
          // Tier 3: compact fallback preferring unseen compact-safe corridors before visible ones.
          placeExtraPass(true, unseenCompactCorr, isTurn0SafeRoomTile, requireStairsSpaced, allowBossHall);
          placeExtraPass(true, compactCorr, isTurn0SafeRoomTile, requireStairsSpaced, allowBossHall);
          placeExtraPass(false, unseenCompactCorr, isTurn0SafeRoomTile, requireStairsSpaced, allowBossHall);
          placeExtraPass(false, compactCorr, isTurn0SafeRoomTile, requireStairsSpaced, allowBossHall);
        }
      }
    }
    // Audit 4.8 [P1]: Tier 4 was removed — never bypass `isTurn0SafeRoomTile`
    // (Tier 3 already exhausts all Turn-0-safe room & compact-safe corridor passes).
  }

  // 7. Reuse initial FOV & compute explored state (geometry finalized at Step 5).
  const visible = initialVisible;
  const explored = visible.slice();

  const finalizedRooms: readonly Room[] = rooms.map((r) => ({
    id: r.id,
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
    center: { x: r.center.x, y: r.center.y },
    kind: r.kind,
  }));

  // Shared POI placement helpers for Steps 8, 9, 9.5, and 9.6 (observes in-place `encounters` updates).
  const minEncounterManhattan = (p: Point): number => {
    let minDist = Number.MAX_SAFE_INTEGER;
    for (const enc of encounters) {
      if (enc.resolved) continue;
      const d = manhattan(p, enc.pos);
      if (d < minDist) {
        minDist = d;
      }
    }
    return minDist;
  };
  const isAdjacentToCorridor = (p: Point): boolean => {
    if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
      return false;
    }
    return adjToCorridorMask[p.y * width + p.x] === 1;
  };

  // Shared strictly-optional side-chamber topology helper for Steps 8, 9, 9.5, and 9.6
  // (zero extra RNG; only allocates BFS buffers when Sanctuary, Vault, Altar, or Elite Trial is enabled).
  // Removing all interior tiles of a strictly-optional side chamber keeps playerPos connected
  // to stairsPos, all placed mandatory POIs, unresolved bosses, and every other room.
  let sanctuaries: readonly SanctuaryNode[] | undefined;
  let outputRooms: readonly Room[] = finalizedRooms;
  let vaults: readonly VaultNode[] | undefined;
  let altars: readonly AltarNode[] | undefined;
  let eliteTrials: readonly EliteTrialNode[] | undefined;

  const needsOptionalChamberCheck =
    (includeSanctuary && floorIndex >= 2) ||
    includeVault ||
    includeAltar ||
    includeEliteTrial;
  const optTotalTiles = needsOptionalChamberCheck ? width * height : 0;
  const optVisited: Uint8Array | null = needsOptionalChamberCheck
    ? new Uint8Array(optTotalTiles)
    : null;
  const optQueue: Int32Array | null = needsOptionalChamberCheck
    ? new Int32Array(optTotalTiles)
    : null;
  const optPlayerStartIdx = playerPos.y * width + playerPos.x;
  const optRoomAnchorIndices: readonly number[] = needsOptionalChamberCheck
    ? finalizedRooms.map((r) => {
        const cIdx = r.center.y * width + r.center.x;
        const cTile = tiles[cIdx];
        if (
          cTile !== undefined &&
          cTile !== 'wall' &&
          (distFromSpawn[cIdx] ?? -1) >= 0
        ) {
          return cIdx;
        }
        for (let ry = r.y; ry < r.y + r.height; ry++) {
          for (let rx = r.x; rx < r.x + r.width; rx++) {
            const rIdx = ry * width + rx;
            const rt = tiles[rIdx];
            if (
              rt !== undefined &&
              rt !== 'wall' &&
              (distFromSpawn[rIdx] ?? -1) >= 0
            ) {
              return rIdx;
            }
          }
        }
        return -1;
      })
    : [];

  const collectRequiredOptionalTargets = (
    includeSanctuaryTargets: boolean,
    includeVaultTargets: boolean,
    includeAltarTargets: boolean,
  ): readonly number[] => {
    const targetSet = new Set<number>();
    const addTarget = (p: Point): void => {
      if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) return;
      const idx = p.y * width + p.x;
      if ((distFromSpawn[idx] ?? -1) >= 0) {
        targetSet.add(idx);
      }
    };
    addTarget(stairsPos);
    for (const shrine of shrines) addTarget(shrine.pos);
    if (includeSanctuaryTargets && sanctuaries !== undefined) {
      for (const sanctuary of sanctuaries) addTarget(sanctuary.pos);
    }
    if (includeVaultTargets && vaults !== undefined) {
      for (const vault of vaults) addTarget(vault.pos);
    }
    if (includeAltarTargets && altars !== undefined) {
      for (const altar of altars) addTarget(altar.pos);
    }
    for (const enc of encounters) {
      if (enc.tier === 'boss' && !enc.resolved) {
        addTarget(enc.pos);
      }
    }
    return Array.from(targetSet);
  };

  const nonOptionalRoomIds = new Set<number>();
  const optRoomEvalCache = new Map<
    number,
    {
      readonly okAllAnchors: boolean;
      readonly unvisitedOutside: ReadonlySet<number> | null;
    }
  >();

  const isStrictlyOptionalSideChamber = (
    room: Room,
    requiredTargets: readonly number[],
  ): boolean => {
    if (optVisited === null || optQueue === null) {
      return false;
    }
    if (nonOptionalRoomIds.has(room.id) || pointInRoom(playerPos, room)) {
      return false;
    }
    const rx0 = room.x;
    const ry0 = room.y;
    const rx1 = room.x + room.width;
    const ry1 = room.y + room.height;

    let cachedEval = optRoomEvalCache.get(room.id);
    if (cachedEval === undefined) {
      if (tileCode[optPlayerStartIdx] === 0) {
        return false;
      }

      const visitedBuf: Uint8Array = optVisited;
      const queueBuf: Int32Array = optQueue;
      visitedBuf.fill(0);
      const lastRowStart = totalGridTiles - width;
      const maxX = width - 1;
      let head = 0;
      let tail = 0;
      visitedBuf[optPlayerStartIdx] = 1;
      queueBuf[tail++] = optPlayerStartIdx;

      while (head < tail) {
        const cur = queueBuf[head++] ?? -1;
        if (cur < 0) {
          break;
        }
        const cx = cur % width;
        const cy = (cur - cx) / width;

        // Up
        if (cur >= width) {
          const ny = cy - 1;
          if (!(cx >= rx0 && cx < rx1 && ny >= ry0 && ny < ry1)) {
            const nIdx = cur - width;
            if (visitedBuf[nIdx] === 0 && tileCode[nIdx] !== 0) {
              visitedBuf[nIdx] = 1;
              queueBuf[tail++] = nIdx;
            }
          }
        }
        // Right
        if (cx < maxX) {
          const nx = cx + 1;
          if (!(nx >= rx0 && nx < rx1 && cy >= ry0 && cy < ry1)) {
            const nIdx = cur + 1;
            if (visitedBuf[nIdx] === 0 && tileCode[nIdx] !== 0) {
              visitedBuf[nIdx] = 1;
              queueBuf[tail++] = nIdx;
            }
          }
        }
        // Down
        if (cur < lastRowStart) {
          const ny = cy + 1;
          if (!(cx >= rx0 && cx < rx1 && ny >= ry0 && ny < ry1)) {
            const nIdx = cur + width;
            if (visitedBuf[nIdx] === 0 && tileCode[nIdx] !== 0) {
              visitedBuf[nIdx] = 1;
              queueBuf[tail++] = nIdx;
            }
          }
        }
        // Left
        if (cx > 0) {
          const nx = cx - 1;
          if (!(nx >= rx0 && nx < rx1 && cy >= ry0 && cy < ry1)) {
            const nIdx = cur - 1;
            if (visitedBuf[nIdx] === 0 && tileCode[nIdx] !== 0) {
              visitedBuf[nIdx] = 1;
              queueBuf[tail++] = nIdx;
            }
          }
        }
      }

      let okAllAnchors = true;
      for (let j = 0; j < optRoomAnchorIndices.length; j++) {
        if (finalizedRooms[j]?.id === room.id) continue;
        const anchorIdx = optRoomAnchorIndices[j] ?? -1;
        if (anchorIdx >= 0 && visitedBuf[anchorIdx] !== 1) {
          okAllAnchors = false;
          break;
        }
      }

      if (!okAllAnchors) {
        cachedEval = { okAllAnchors: false, unvisitedOutside: null };
        optRoomEvalCache.set(room.id, cachedEval);
        nonOptionalRoomIds.add(room.id);
        return false;
      }

      let roomReachableCount = 0;
      const crx0 = Math.max(0, rx0);
      const cry0 = Math.max(0, ry0);
      const crx1 = Math.min(width, rx1);
      const cry1 = Math.min(height, ry1);
      for (let ry = cry0; ry < cry1; ry++) {
        const rowOff = ry * width;
        for (let rx = crx0; rx < crx1; rx++) {
          const idx = rowOff + rx;
          if (tileCode[idx] !== 0 && (distFromSpawn[idx] ?? -1) >= 0) {
            roomReachableCount++;
          }
        }
      }

      let unvisitedOutside: Set<number> | null = null;
      if (tail !== reachableWalkableIndices.length - roomReachableCount) {
        unvisitedOutside = new Set<number>();
        for (const rIdx of reachableWalkableIndices) {
          if (visitedBuf[rIdx] === 0) {
            const tx = rIdx % width;
            const ty = (rIdx - tx) / width;
            if (!(tx >= rx0 && tx < rx1 && ty >= ry0 && ty < ry1)) {
              unvisitedOutside.add(rIdx);
            }
          }
        }
      }

      cachedEval = { okAllAnchors: true, unvisitedOutside };
      optRoomEvalCache.set(room.id, cachedEval);
    }

    if (!cachedEval.okAllAnchors) {
      nonOptionalRoomIds.add(room.id);
      return false;
    }

    const unvisited = cachedEval.unvisitedOutside;
    for (const tIdx of requiredTargets) {
      if (tileCode[tIdx] === 0 || (distFromSpawn[tIdx] ?? -1) < 0) {
        nonOptionalRoomIds.add(room.id);
        return false;
      }
      const tx = tIdx % width;
      const ty = (tIdx - tx) / width;
      if (
        (tx >= rx0 && tx < rx1 && ty >= ry0 && ty < ry1) ||
        (unvisited !== null && unvisited.has(tIdx))
      ) {
        nonOptionalRoomIds.add(room.id);
        return false;
      }
    }
    return true;
  };

  // Shared deterministic helper for Steps 8 (Sanctuary), 9.5 (Altar), & 9.6 (Elite Trial):
  // identifies rooms holding the sole external guard(s) of a Vault and relocates
  // resident unresolved non-boss wild encounters out of special rooms with ZERO extra
  // RNG calls while preserving vault guarding, doorway exclusions, and Turn-0 safety.
  // Shared active static POI mask for Vault guard BFS (Audit 4.5 [P1], Audit 4.12 [P2]):
  // matches `advanceEncounters` / `alertEncountersNear` `avoidStaticPois` mask
  // (`stairsPos`, unclaimed shrines, unused sanctuaries, unopened vaults, unused
  // altars, unresolved elite trials) across both profiled and legacy floors with
  // zero extra RNG and 0 perf-r4 drift.
  const buildActiveStaticPoiMask = (): Uint8Array => {
    const mask = new Uint8Array(width * height);
    const markPos = (pos: Point): void => {
      if (pos.x >= 0 && pos.x < width && pos.y >= 0 && pos.y < height) {
        mask[pos.y * width + pos.x] = 1;
      }
    };
    markPos(stairsPos);
    for (const sh of shrines) {
      if (!sh.claimed) {
        markPos(sh.pos);
      }
    }
    if (sanctuaries !== undefined) {
      for (const sc of sanctuaries) {
        if (!sc.used) {
          markPos(sc.pos);
        }
      }
    }
    if (vaults !== undefined) {
      for (const v of vaults) {
        if (!v.opened) {
          markPos(v.pos);
        }
      }
    }
    if (altars !== undefined) {
      for (const a of altars) {
        if (!a.used) {
          markPos(a.pos);
        }
      }
    }
    if (eliteTrials !== undefined) {
      for (const et of eliteTrials) {
        if (!et.resolved) {
          markPos(et.pos);
        }
      }
    }
    return mask;
  };

  interface VaultGuardContext {
    readonly vault: VaultNode;
    readonly vaultRoom: Room | undefined;
    readonly distFromVault: Int32Array;
    readonly maxWalkDist: number;
  }

  const buildVaultGuardContexts = (
    staticPoiMask: Uint8Array | null = buildActiveStaticPoiMask(),
  ): readonly VaultGuardContext[] => {
    if (vaults === undefined || vaults.length === 0) {
      return [];
    }
    const contexts: VaultGuardContext[] = [];
    for (const vault of vaults) {
      const maxWalkDist = vault.alertRadius + VAULT_ALERT_WALK_SLACK;
      const vaultRoom = outputRooms.find((r) => pointInRoom(vault.pos, r));
      const distFromVault = computeGridDistances(
        tiles,
        width,
        height,
        vault.pos,
        maxWalkDist,
        tileCode,
        staticPoiMask,
      );
      contexts.push({ vault, vaultRoom, distFromVault, maxWalkDist });
    }
    return contexts;
  };

  const isExternalVaultGuardPos = (
    p: Point,
    ctx: VaultGuardContext,
  ): boolean => isExternalVaultGuardPosForState(p, ctx, width);

  interface PlannedEncounterRelocation {
    readonly encIndex: number;
    readonly dest: Point;
  }

  interface EncounterRelocationPlan {
    readonly moves: readonly PlannedEncounterRelocation[];
    readonly unplacedCount: number;
    readonly breaksVaultGuard: boolean;
  }

  const computeSoleVaultGuardRoomIds = (
    contexts: readonly VaultGuardContext[] = buildVaultGuardContexts(),
  ): ReadonlySet<number> =>
    computeSoleVaultGuardRoomIdsFromState(
      contexts,
      encounters,
      outputRooms,
      width,
      true,
    );

  const isVaultGuardedBeforeEviction = (ctx: VaultGuardContext): boolean =>
    isVaultGuardedBeforeEvictionFromState(ctx, encounters, width, true);

  // Step 9.5 / 9.6 check (Audit 4.5 [P1], Audit 4.10 [P2], Audit 4.12 [P2]): verifies
  // that placing a new active static POI at `poiPos` does not sever the last
  // obstacle-safe path (within `maxWalkDist`) between a guarded Vault and its
  // alertable sentinels (both profiled and legacy floors; zero extra RNG / perf-r4 drift).
  const doesPendingPoiBreakVaultGuard = (
    poiPos: Point,
    vaultContexts: readonly VaultGuardContext[],
    staticPoiMask: Uint8Array | null,
    relocationPlan: EncounterRelocationPlan | null,
  ): boolean =>
    doesPendingPoiBreakVaultGuardFromState(
      poiPos,
      vaultContexts,
      staticPoiMask,
      relocationPlan?.moves ?? null,
      encounters,
      tiles,
      width,
      height,
      true,
      tileCode,
    );

  // Pure deterministic planner (zero mutation, zero RNG) shared by Step 8 Sanctuary
  // and Step 9.5/9.6 `breaksVaultGuard` candidate verification and actual relocation.
  const isSoleDoorwayCorridorPlug = (
    enc: EncounterNode,
    room: Room,
    isSingleDoorway?: boolean,
  ): boolean =>
    !enc.resolved &&
    enc.tier !== 'boss' &&
    tiles[enc.pos.y * width + enc.pos.x] === 'corridor' &&
    !pointInRoom(enc.pos, room) &&
    isOrthogonallyAdjacentToRoom(enc.pos, room) &&
    (isSingleDoorway ?? getRoomDoorways(room) === 1);

  const planResidentEncounterRelocations = (
    chosenRoom: Room,
    avoidOptionalRoomIds: ReadonlySet<number>,
    vaultContexts: readonly VaultGuardContext[],
    pendingPoiPos?: Point,
    pendingPoiMinDist = 2,
    preferEuclideanTieBreak = false,
    avoidChosenRoomCorridorNeck = false,
    roomFloorOnly = false,
    existentialOnly = false,
  ): EncounterRelocationPlan => {
    const chosenRoomSingleDoorway =
      getRoomDoorways(chosenRoom) === 1;
    const residentIndices: number[] = [];
    for (let ei = 0; ei < encounters.length; ei++) {
      const enc = encounters[ei];
      if (
        enc !== undefined &&
        !enc.resolved &&
        enc.tier !== 'boss' &&
        (pointInRoom(enc.pos, chosenRoom) ||
          isSoleDoorwayCorridorPlug(enc, chosenRoom, chosenRoomSingleDoorway))
      ) {
        residentIndices.push(ei);
      }
    }
    if (residentIndices.length === 0) {
      return { moves: [], unplacedCount: 0, breaksVaultGuard: false };
    }

    const numRooms = outputRooms.length;
    // Bit 0: forbidden destination room (chosen, spawn, sanctuary, vault, altar, elite, shrine, boss stairs)
    // Bit 1: normal room
    // Bit 2: non-boss stairs room
    // Bit 3: avoidOptionalRoomIds
    const roomFlags = new Uint8Array(numRooms);
    const protectedCorridorRooms: Array<{
      readonly room: Room;
      readonly doorways: number;
    }> = [];

    for (let ri = 0; ri < numRooms; ri++) {
      const r = outputRooms[ri];
      if (r === undefined) {
        continue;
      }

      let hasSanctuary = false;
      if (sanctuaries !== undefined) {
        for (const s of sanctuaries) {
          if (pointInRoom(s.pos, r)) {
            hasSanctuary = true;
            break;
          }
        }
      }
      let hasVault = r.kind === 'vault';
      if (!hasVault && vaults !== undefined) {
        for (const v of vaults) {
          if (pointInRoom(v.pos, r)) {
            hasVault = true;
            break;
          }
        }
      }
      let hasAltar = r.kind === 'altar';
      if (!hasAltar && altars !== undefined) {
        for (const a of altars) {
          if (pointInRoom(a.pos, r)) {
            hasAltar = true;
            break;
          }
        }
      }
      let hasElite = r.kind === 'elite';
      if (!hasElite && eliteTrials !== undefined) {
        for (const t of eliteTrials) {
          if (pointInRoom(t.pos, r)) {
            hasElite = true;
            break;
          }
        }
      }
      let hasShrine = r.kind === 'shrine';
      if (!hasShrine) {
        for (const s of shrines) {
          if (pointInRoom(s.pos, r)) {
            hasShrine = true;
            break;
          }
        }
      }

      let flags = 0;
      if (
        r.id === chosenRoom.id ||
        r.id === spawnRoom.id ||
        hasSanctuary ||
        hasVault ||
        hasAltar ||
        hasElite ||
        hasShrine ||
        (isBossFloor && r.id === stairsRoom.id)
      ) {
        flags |= 1;
      } else if (r.kind === 'normal') {
        flags |= 2;
        if (avoidOptionalRoomIds.has(r.id)) {
          flags |= 8;
        }
      } else if (!isBossFloor && r.id === stairsRoom.id) {
        flags |= 4;
      } else {
        flags |= 1;
      }
      roomFlags[ri] = flags;

      if (
        !roomFloorOnly &&
        (r.id === spawnRoom.id ||
          r.id === stairsRoom.id ||
          r.id === chosenRoom.id ||
          hasSanctuary ||
          hasVault ||
          hasAltar ||
          hasElite ||
          hasShrine)
      ) {
        protectedCorridorRooms.push({
          room: r,
          doorways: getRoomDoorways(r),
        });
      }
    }

    // Flatten static POI distance exclusions for fast inner-loop checks (zero closure allocations).
    const poiExclX: number[] = [stairsPos.x];
    const poiExclY: number[] = [stairsPos.y];
    const poiExclMinD: number[] = [2];
    if (pendingPoiPos !== undefined && pendingPoiMinDist > 0) {
      poiExclX.push(pendingPoiPos.x);
      poiExclY.push(pendingPoiPos.y);
      poiExclMinD.push(pendingPoiMinDist);
    }
    if (sanctuaries !== undefined) {
      for (const s of sanctuaries) {
        poiExclX.push(s.pos.x);
        poiExclY.push(s.pos.y);
        poiExclMinD.push(3);
      }
    }
    for (const s of shrines) {
      poiExclX.push(s.pos.x);
      poiExclY.push(s.pos.y);
      poiExclMinD.push(2);
    }
    if (vaults !== undefined) {
      for (const v of vaults) {
        poiExclX.push(v.pos.x);
        poiExclY.push(v.pos.y);
        poiExclMinD.push(2);
      }
    }
    if (altars !== undefined) {
      for (const a of altars) {
        poiExclX.push(a.pos.x);
        poiExclY.push(a.pos.y);
        poiExclMinD.push(2);
      }
    }
    if (eliteTrials !== undefined) {
      for (const t of eliteTrials) {
        poiExclX.push(t.pos.x);
        poiExclY.push(t.pos.y);
        poiExclMinD.push(2);
      }
    }
    const poiExclCount = poiExclX.length;

    const preGuardedVaults: VaultGuardContext[] = [];
    for (const ctx of vaultContexts) {
      if (isVaultGuardedBeforeEviction(ctx)) {
        preGuardedVaults.push(ctx);
      }
    }

    const fastExistential =
      existentialOnly &&
      residentIndices.length === 1 &&
      vaultContexts.length === 0;
    const candidateTileIndices = roomFloorOnly
      ? interiorFloorIndices
      : interiorWalkableIndices;
    const chosenX0 = chosenRoom.x;
    const chosenX1 = chosenRoom.x + chosenRoom.width;
    const chosenY0 = chosenRoom.y;
    const chosenY1 = chosenRoom.y + chosenRoom.height;
    const spawnX0 = spawnRoom.x;
    const spawnX1 = spawnRoom.x + spawnRoom.width;
    const spawnY0 = spawnRoom.y;
    const spawnY1 = spawnRoom.y + spawnRoom.height;
    const playerX = playerPos.x;
    const playerY = playerPos.y;
    const stairsX = stairsPos.x;
    const stairsY = stairsPos.y;

    const isSingleResident = residentIndices.length === 1;
    const pendingResidentSet = isSingleResident ? null : new Set<number>(residentIndices);
    const plannedPos = isSingleResident ? null : new Map<number, Point>();
    const claimedDestTiles = isSingleResident ? null : new Set<number>();
    const moves: PlannedEncounterRelocation[] = [];
    let unplacedCount = 0;
    let singleMovedIdx = -1;
    let singleMovedDest: Point | undefined;
    const roomHasEncBuf = preferEuclideanTieBreak ? new Uint8Array(numRooms) : null;

    for (const encIdx of residentIndices) {
      if (pendingResidentSet !== null) {
        pendingResidentSet.delete(encIdx);
      }
      const movingEnc = encounters[encIdx];
      if (movingEnc === undefined) {
        continue;
      }

      const guardedVaults: VaultGuardContext[] = [];
      const soleGuardedVaults: VaultGuardContext[] = [];
      for (const ctx of vaultContexts) {
        if (
          (profile !== null && movingEnc.aiState !== 'idle') ||
          !isExternalVaultGuardPos(movingEnc.pos, ctx)
        ) {
          continue;
        }
        guardedVaults.push(ctx);
        const vRoom = ctx.vaultRoom;
        const hasInRoomGuard =
          vRoom !== undefined &&
          encounters.some((e) =>
            isDownstreamInRoomVaultGuard(
              e,
              e.pos,
              vRoom,
              ctx.vault,
              true,
              ctx.distFromVault,
              width,
              ctx.maxWalkDist,
            ),
          );
        if (hasInRoomGuard) {
          continue;
        }
        let hasOtherExternalGuard = false;
        for (let oi = 0; oi < encounters.length; oi++) {
          if (
            oi === encIdx ||
            (pendingResidentSet !== null && pendingResidentSet.has(oi))
          ) {
            continue;
          }
          const other = encounters[oi];
          if (
            other !== undefined &&
            !other.resolved &&
            other.tier !== 'boss' &&
            (profile === null || other.aiState === 'idle') &&
            isExternalVaultGuardPos(
              (plannedPos !== null ? plannedPos.get(oi) : undefined) ?? other.pos,
              ctx,
            )
          ) {
            hasOtherExternalGuard = true;
            break;
          }
        }
        if (!hasOtherExternalGuard) {
          soleGuardedVaults.push(ctx);
        }
      }

      // Pre-collect other unresolved encounters once per resident (eliminates repeated
      // `plannedPos.get` + `pendingResidentSet.has` + room-occupancy scans inside tile loop).
      const otherEncX: number[] = [];
      const otherEncY: number[] = [];
      if (roomHasEncBuf !== null) {
        roomHasEncBuf.fill(0);
      }
      if (!fastExistential) {
        for (let j = 0; j < encounters.length; j++) {
          if (
            j === encIdx ||
            (pendingResidentSet !== null && pendingResidentSet.has(j))
          ) {
            continue;
          }
          const other = encounters[j];
          if (other !== undefined && !other.resolved) {
            const otherPos =
              (plannedPos !== null ? plannedPos.get(j) : undefined) ?? other.pos;
            otherEncX.push(otherPos.x);
            otherEncY.push(otherPos.y);
            if (roomHasEncBuf !== null) {
              const oRi = staticRoomIdxByTile[otherPos.y * width + otherPos.x] ?? -1;
              if (oRi >= 0) {
                roomHasEncBuf[oRi] = 1;
              }
            }
          }
        }
      }
      const otherEncCount = otherEncX.length;

      const firstSoleVault = soleGuardedVaults[0];
      const hasSoleVaults = soleGuardedVaults.length > 0;
      const hasGuardedVaults = guardedVaults.length > 0;
      const movingAggro = movingEnc.aggroRadius;
      const movingOrigX = movingEnc.pos.x;
      const movingOrigY = movingEnc.pos.y;
      const encHashMix = Math.imul(encIdx + 1, 83492791);
      const hasClaimed = claimedDestTiles !== null && claimedDestTiles.size > 0;

      let bestX = -1;
      let bestY = -1;
      let bestSoleVaultPen = Number.MAX_SAFE_INTEGER;
      let bestStrictSpawnSafetyPen = Number.MAX_SAFE_INTEGER;
      let bestEncStackedPen = Number.MAX_SAFE_INTEGER;
      let bestPrimaryRoomBucket = Number.MAX_SAFE_INTEGER;
      let bestSpawnDistPen = Number.MAX_SAFE_INTEGER;
      let bestEncSpacePen = Number.MAX_SAFE_INTEGER;
      let bestRoomTier = Number.MAX_SAFE_INTEGER;
      let bestDoorwayFloorPen = Number.MAX_SAFE_INTEGER;
      let bestAnyVaultPen = Number.MAX_SAFE_INTEGER;
      let bestEliteNeckPen = Number.MAX_SAFE_INTEGER;
      let bestDistMetric = Number.MAX_SAFE_INTEGER;
      let bestSqDistFromOrig = Number.MAX_SAFE_INTEGER;
      let bestSpatialHash = Number.MAX_SAFE_INTEGER;

      for (let ti = 0; ti < candidateTileIndices.length; ti++) {
        const tIdx = candidateTileIndices[ti] ?? -1;
        if (tIdx < 0) continue;
        if (
          occupied[tIdx] !== 0 ||
          (hasClaimed && claimedDestTiles !== null && claimedDestTiles.has(tIdx))
        ) {
          continue;
        }
        const x = tIdx % width;
        const y = (tIdx - x) / width;
        if ((x === playerX && y === playerY) || (x === stairsX && y === stairsY)) {
          continue;
        }
        if (
          (x >= chosenX0 && x < chosenX1 && y >= chosenY0 && y < chosenY1) ||
          (x >= spawnX0 && x < spawnX1 && y >= spawnY0 && y < spawnY1)
        ) {
          continue;
        }
        const playerDist = Math.abs(x - playerX) + Math.abs(y - playerY);
        const turn0Vis = isTurn0VisibleForAggro(tIdx, movingAggro);
        // True Turn-0 ambush invariant: never both initially visible AND within aggroRadius.
        if (turn0Vis && playerDist <= movingAggro) {
          continue;
        }
        let poiBlocked = false;
        for (let pi = 0; pi < poiExclCount; pi++) {
          const d =
            Math.abs(x - (poiExclX[pi] ?? 0)) + Math.abs(y - (poiExclY[pi] ?? 0));
          if (d < (poiExclMinD[pi] ?? 0)) {
            poiBlocked = true;
            break;
          }
        }
        if (poiBlocked) {
          continue;
        }

        const tCode = tileCode[tIdx] ?? 0;
        let roomTier: number;
        if (tCode === 1) {
          const ri = staticRoomIdxByTile[tIdx] ?? -1;
          if (ri < 0) {
            roomTier = 1;
          } else {
            const flags = roomFlags[ri] ?? 1;
            if ((flags & 1) !== 0) {
              continue;
            } else if ((flags & 2) !== 0) {
              const destHasEnc =
                roomHasEncBuf !== null && roomHasEncBuf[ri] === 1;
              roomTier = destHasEnc || (flags & 8) !== 0 ? 2 : 0;
            } else {
              roomTier = 4;
            }
          }
        } else {
          if (
            ((x === spawnX0 - 1 || x === spawnX1) && y >= spawnY0 && y < spawnY1) ||
            ((y === spawnY0 - 1 || y === spawnY1) && x >= spawnX0 && x < spawnX1)
          ) {
            continue;
          }
          let hardBlockedCorridor = false;
          let touchesMultiDoorProtected = false;
          for (let ci = 0; ci < protectedCorridorRooms.length; ci++) {
            const entry = protectedCorridorRooms[ci];
            if (entry === undefined) continue;
            const er = entry.room;
            if (
              ((x === er.x - 1 || x === er.x + er.width) &&
                y >= er.y &&
                y < er.y + er.height) ||
              ((y === er.y - 1 || y === er.y + er.height) &&
                x >= er.x &&
                x < er.x + er.width)
            ) {
              if (entry.doorways <= 1) {
                hardBlockedCorridor = true;
                break;
              }
              touchesMultiDoorProtected = true;
            }
          }
          if (hardBlockedCorridor) {
            continue;
          }
          roomTier = touchesMultiDoorProtected ? 3 : 1;
        }

        // Existential fast path: for single-resident rooms with no vault constraints,
        // the very first legal destination tile proves `unplacedCount === 0`.
        if (fastExistential) {
          return { moves: [], unplacedCount: 0, breaksVaultGuard: false };
        }

        let soleVaultPen = 0;
        if (hasSoleVaults) {
          const pTmp: Point = { x, y };
          for (const ctx of soleGuardedVaults) {
            if (!isExternalVaultGuardPos(pTmp, ctx)) {
              soleVaultPen = 1;
              break;
            }
          }
        }

        const strictSpawnSafetyPen =
          turn0Vis || playerDist <= movingAggro ? 1 : 0;
        const spawnDist = distFromSpawn[tIdx] ?? -1;
        const spawnDistPen = spawnDist >= 5 ? 0 : 1;

        let minOtherEncDist = Number.MAX_SAFE_INTEGER;
        for (let j = 0; j < otherEncCount; j++) {
          const d =
            Math.abs(x - (otherEncX[j] ?? 0)) + Math.abs(y - (otherEncY[j] ?? 0));
          if (d < minOtherEncDist) {
            minOtherEncDist = d;
          }
        }
        const encStackedPen = minOtherEncDist < 2 ? 1 : 0;
        const primaryRoomBucket =
          roomTier <= 1 ? 0 : roomTier === 2 ? 1 : 2;
        const encSpacePen =
          minOtherEncDist >= 3 ? 0 : minOtherEncDist >= 2 ? 1 : 2;
        const doorwayFloorPen =
          tCode === 1 && adjToCorridorMask[tIdx] === 0 ? 0 : 1;
        let anyVaultPen = 0;
        if (hasGuardedVaults) {
          const pTmp: Point = { x, y };
          let guardsAny = false;
          for (const ctx of guardedVaults) {
            if (isExternalVaultGuardPos(pTmp, ctx)) {
              guardsAny = true;
              break;
            }
          }
          if (!guardsAny) {
            anyVaultPen = 1;
          }
        }
        let eliteNeckPen = 0;
        if (avoidChosenRoomCorridorNeck && tCode === 2) {
          const dxBox =
            x < chosenX0 ? chosenX0 - x : x >= chosenX1 ? x - (chosenX1 - 1) : 0;
          const dyBox =
            y < chosenY0 ? chosenY0 - y : y >= chosenY1 ? y - (chosenY1 - 1) : 0;
          if (dxBox + dyBox <= 3) {
            eliteNeckPen = 1;
          }
        }
        const dxFromOrig = x - movingOrigX;
        const dyFromOrig = y - movingOrigY;
        const distMetric =
          firstSoleVault !== undefined && soleVaultPen === 0
            ? Math.abs((firstSoleVault.distFromVault[tIdx] ?? 6) - 6)
            : Math.abs(dxFromOrig) + Math.abs(dyFromOrig);
        const sqDistFromOrig = preferEuclideanTieBreak
          ? dxFromOrig * dxFromOrig + dyFromOrig * dyFromOrig
          : 0;
        const spatialHash =
          (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ encHashMix) >>> 0;

        let isBetter = bestX < 0;
        if (!isBetter) {
          if (soleVaultPen !== bestSoleVaultPen) {
            isBetter = soleVaultPen < bestSoleVaultPen;
          } else if (strictSpawnSafetyPen !== bestStrictSpawnSafetyPen) {
            isBetter = strictSpawnSafetyPen < bestStrictSpawnSafetyPen;
          } else if (encStackedPen !== bestEncStackedPen) {
            isBetter = encStackedPen < bestEncStackedPen;
          } else if (primaryRoomBucket !== bestPrimaryRoomBucket) {
            isBetter = primaryRoomBucket < bestPrimaryRoomBucket;
          } else if (spawnDistPen !== bestSpawnDistPen) {
            isBetter = spawnDistPen < bestSpawnDistPen;
          } else if (encSpacePen !== bestEncSpacePen) {
            isBetter = encSpacePen < bestEncSpacePen;
          } else if (roomTier !== bestRoomTier) {
            isBetter = roomTier < bestRoomTier;
          } else if (doorwayFloorPen !== bestDoorwayFloorPen) {
            isBetter = doorwayFloorPen < bestDoorwayFloorPen;
          } else if (anyVaultPen !== bestAnyVaultPen) {
            isBetter = anyVaultPen < bestAnyVaultPen;
          } else if (eliteNeckPen !== bestEliteNeckPen) {
            isBetter = eliteNeckPen < bestEliteNeckPen;
          } else if (distMetric !== bestDistMetric) {
            isBetter = distMetric < bestDistMetric;
          } else if (sqDistFromOrig !== bestSqDistFromOrig) {
            isBetter = sqDistFromOrig < bestSqDistFromOrig;
          } else if (spatialHash !== bestSpatialHash) {
            isBetter = spatialHash < bestSpatialHash;
          } else {
            isBetter = y !== bestY ? y < bestY : x < bestX;
          }
        }

        if (isBetter) {
          bestX = x;
          bestY = y;
          bestSoleVaultPen = soleVaultPen;
          bestStrictSpawnSafetyPen = strictSpawnSafetyPen;
          bestEncStackedPen = encStackedPen;
          bestPrimaryRoomBucket = primaryRoomBucket;
          bestSpawnDistPen = spawnDistPen;
          bestEncSpacePen = encSpacePen;
          bestRoomTier = roomTier;
          bestDoorwayFloorPen = doorwayFloorPen;
          bestAnyVaultPen = anyVaultPen;
          bestEliteNeckPen = eliteNeckPen;
          bestDistMetric = distMetric;
          bestSqDistFromOrig = sqDistFromOrig;
          bestSpatialHash = spatialHash;
        }
      }

      if (bestX >= 0) {
        const bestDest: Point = { x: bestX, y: bestY };
        moves.push({ encIndex: encIdx, dest: bestDest });
        if (isSingleResident) {
          singleMovedIdx = encIdx;
          singleMovedDest = bestDest;
        } else {
          plannedPos?.set(encIdx, bestDest);
          claimedDestTiles?.add(bestY * width + bestX);
        }
      } else {
        unplacedCount++;
      }
    }

    let breaksVaultGuard = false;
    for (const ctx of preGuardedVaults) {
      const vRoom = ctx.vaultRoom;
      let stillGuarded = false;
      for (let ei = 0; ei < encounters.length; ei++) {
        const enc = encounters[ei];
        if (enc === undefined || enc.resolved) {
          continue;
        }
        const pos = isSingleResident
          ? ei === singleMovedIdx && singleMovedDest !== undefined
            ? singleMovedDest
            : enc.pos
          : (plannedPos?.get(ei) ?? enc.pos);
        if (pointInRoom(pos, chosenRoom)) {
          continue;
        }
        if (
          vRoom !== undefined &&
          isDownstreamInRoomVaultGuard(
            enc,
            pos,
            vRoom,
            ctx.vault,
            true,
            ctx.distFromVault,
            width,
            ctx.maxWalkDist,
          )
        ) {
          stillGuarded = true;
          break;
        }
        if (
          enc.tier !== 'boss' &&
          (profile === null || enc.aiState === 'idle') &&
          isExternalVaultGuardPos(pos, ctx)
        ) {
          stillGuarded = true;
          break;
        }
      }
      if (!stillGuarded) {
        breaksVaultGuard = true;
        break;
      }
    }

    return { moves, unplacedCount, breaksVaultGuard };
  };

  const applyEncounterRelocationPlan = (plan: EncounterRelocationPlan): boolean => {
    if (plan.breaksVaultGuard || plan.unplacedCount > 0) {
      return false;
    }
    if (plan.moves.length === 0) {
      return true;
    }

    const hasOtherStaticOccupantAt = (p: Point, ignoreEncIdx: number): boolean => {
      if (p.x === playerPos.x && p.y === playerPos.y) return true;
      if (p.x === stairsPos.x && p.y === stairsPos.y) return true;
      if (shrines.some((s) => s.pos.x === p.x && s.pos.y === p.y)) return true;
      if (
        sanctuaries !== undefined &&
        sanctuaries.some((s) => s.pos.x === p.x && s.pos.y === p.y)
      ) {
        return true;
      }
      if (
        vaults !== undefined &&
        vaults.some((v) => v.pos.x === p.x && v.pos.y === p.y)
      ) {
        return true;
      }
      if (
        altars !== undefined &&
        altars.some((a) => a.pos.x === p.x && a.pos.y === p.y)
      ) {
        return true;
      }
      if (
        eliteTrials !== undefined &&
        eliteTrials.some((t) => t.pos.x === p.x && t.pos.y === p.y)
      ) {
        return true;
      }
      for (let j = 0; j < encounters.length; j++) {
        if (j === ignoreEncIdx) continue;
        const other = encounters[j];
        if (other !== undefined && other.pos.x === p.x && other.pos.y === p.y) {
          return true;
        }
      }
      return false;
    };

    for (const move of plan.moves) {
      const movingEnc = encounters[move.encIndex];
      if (movingEnc === undefined) {
        continue;
      }
      const oldIdx = movingEnc.pos.y * width + movingEnc.pos.x;
      if (!hasOtherStaticOccupantAt(movingEnc.pos, move.encIndex)) {
        occupied[oldIdx] = 0;
      }
      occupied[move.dest.y * width + move.dest.x] = 1;
      encounters[move.encIndex] = {
        ...movingEnc,
        pos: move.dest,
      };
    }
    return true;
  };

  const relocateResidentEncountersFromSpecialRoom = (
    chosenRoom: Room,
    avoidOptionalRoomIds: ReadonlySet<number>,
    vaultContexts: readonly VaultGuardContext[] = buildVaultGuardContexts(),
    pendingPoiPos?: Point,
    pendingPoiMinDist = 2,
    preferEuclideanTieBreak = false,
    avoidChosenRoomCorridorNeck = false,
    roomFloorOnly = false,
  ): boolean =>
    applyEncounterRelocationPlan(
      planResidentEncounterRelocations(
        chosenRoom,
        avoidOptionalRoomIds,
        vaultContexts,
        pendingPoiPos,
        pendingPoiMinDist,
        preferEuclideanTieBreak,
        avoidChosenRoomCorridorNeck,
        roomFloorOnly,
      ),
    );

  // 8. Optional deterministic rest sanctuary placement (zero extra RNG; omitted unless opted in).
  if (includeSanctuary) {
    if (floorIndex < 2) {
      sanctuaries = [];
    } else {
      const isFreeSanctuaryTile = (p: Point): boolean => {
        if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
          return false;
        }
        const idx = p.y * width + p.x;
        const tile = tiles[idx];
        if (tile === undefined || tile === 'wall' || tile === 'stairs_down') {
          return false;
        }
        return occupied[idx] === 0 && (distFromSpawn[idx] ?? -1) >= 0;
      };

      const isFreeSanctuaryTileAfterEviction = (p: Point, room: Room): boolean => {
        if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
          return false;
        }
        const idx = p.y * width + p.x;
        const tile = tiles[idx];
        if (tile === undefined || tile === 'wall' || tile === 'stairs_down') {
          return false;
        }
        if ((distFromSpawn[idx] ?? -1) < 0) {
          return false;
        }
        if (occupied[idx] === 0) {
          return true;
        }
        if (
          (p.x === playerPos.x && p.y === playerPos.y) ||
          (p.x === stairsPos.x && p.y === stairsPos.y) ||
          shrines.some((s) => s.pos.x === p.x && s.pos.y === p.y)
        ) {
          return false;
        }
        let hasResidentWildAtTile = false;
        for (const enc of encounters) {
          if (enc.pos.x === p.x && enc.pos.y === p.y) {
            if (!enc.resolved && enc.tier !== 'boss' && pointInRoom(enc.pos, room)) {
              hasResidentWildAtTile = true;
            } else {
              return false;
            }
          }
        }
        return hasResidentWildAtTile;
      };

      const hasRoomSoleDoorwayPlug = (r: Room): boolean => {
        const singleDoorway = getRoomDoorways(r) === 1;
        return (
          singleDoorway &&
          encounters.some((e) => isSoleDoorwayCorridorPlug(e, r, singleDoorway))
        );
      };
      const isRoomEncounterFree = (r: Room): boolean =>
        encounters.every((e) => e.resolved || !pointInRoom(e.pos, r)) &&
        !hasRoomSoleDoorwayPlug(r);
      const hasRoomResidentWild = (r: Room): boolean =>
        encounters.some((e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, r)) ||
        hasRoomSoleDoorwayPlug(r);
      const isPointSpacedFromEncounters = (p: Point, minDist: number): boolean =>
        minDist <= 0 || encounters.every((e) => e.resolved || manhattan(p, e.pos) >= minDist);
      const isPointSpacedFromExternalEncounters = (
        p: Point,
        room: Room,
        minDist: number,
      ): boolean => {
        if (minDist <= 0) return true;
        const singleDoorway = getRoomDoorways(room) === 1;
        return encounters.every(
          (e) =>
            e.resolved ||
            (e.tier !== 'boss' && pointInRoom(e.pos, room)) ||
            isSoleDoorwayCorridorPlug(e, room, singleDoorway) ||
            manhattan(p, e.pos) >= minDist,
        );
      };
      const pickMedianRoomCenter = (candidates: readonly Room[]): Point | undefined => {
        if (candidates.length === 0) return undefined;
        const sortedCenters = [...candidates].sort((a, b) => {
          const da = manhattan(a.center, playerPos);
          const db = manhattan(b.center, playerPos);
          return da !== db ? da - db : a.id - b.id;
        });
        const pickedRoom = sortedCenters[Math.floor(sortedCenters.length / 2)];
        return pickedRoom !== undefined
          ? { x: pickedRoom.center.x, y: pickedRoom.center.y }
          : undefined;
      };

      let chosenPos: Point | undefined;
      const nonSpawnRoomsForSanctuary = finalizedRooms.filter((r) => r.kind !== 'spawn');
      const normalRoomsForSanctuary = nonSpawnRoomsForSanctuary.filter(
        (r) => r.kind === 'normal',
      );
      const sanctuaryRequiredOptionalTargets = collectRequiredOptionalTargets(
        false,
        false,
        false,
      );
      const sanctuaryOptionalRoomIds = new Set<number>();
      for (const r of normalRoomsForSanctuary) {
        if (isStrictlyOptionalSideChamber(r, sanctuaryRequiredOptionalTargets)) {
          sanctuaryOptionalRoomIds.add(r.id);
        }
      }
      // When only 1 strictly-optional normal room exists on the floor, avoid taking
      // it in Step 8 whenever a non-optional room exists in the exact same safety tier.
      const reserveSoleOptionalRoom = sanctuaryOptionalRoomIds.size === 1;
      const avoidSoleOptional = (candidates: readonly Room[]): readonly Room[] => {
        if (!reserveSoleOptionalRoom || candidates.length <= 1) {
          return candidates;
        }
        const nonOpt = candidates.filter((r) => !sanctuaryOptionalRoomIds.has(r.id));
        return nonOpt.length > 0 ? nonOpt : candidates;
      };
      const orderedNormalRoomsForSanctuary = reserveSoleOptionalRoom
        ? [
            ...normalRoomsForSanctuary.filter((r) => !sanctuaryOptionalRoomIds.has(r.id)),
            ...normalRoomsForSanctuary.filter((r) => sanctuaryOptionalRoomIds.has(r.id)),
          ]
        : normalRoomsForSanctuary;

      const allowSanctuaryEviction =
        (width >= 24 && height >= 18) || profile !== null;
      // On sub-24x18 compact profiled floors (e.g. 18x14), relocate Sanctuary wilds
      // opportunistically to other room floor tiles only so cramped corridor loops
      // stay open for Step 10 traps, Step 9.7 secret-room entries, and sole-room fallback.
      const sanctuaryEvictRoomFloorOnly = width < 24 || height < 18;
      // Audit D-2: memoize `canEvictSanctuaryRoom` across multi-pass center & tile
      // probes (since `Math.max(3, minDist)` is always 3 across minDist=3/2/0 and
      // requireNonDoorway=true/false, eliminating 5-6x redundant full-grid relocations).
      const sanctuaryEvictCache = new Map<number, boolean>();
      const canEvictSanctuaryRoom = (room: Room, poiPos: Point, minDist: number): boolean => {
        if (!hasRoomResidentWild(room)) {
          return true;
        }
        if (!allowSanctuaryEviction) {
          return false;
        }
        const effMinDist = Math.max(3, minDist);
        const cacheKey =
          (room.id * totalGridTiles + poiPos.y * width + poiPos.x) * 32 +
          Math.min(31, effMinDist);
        const cached = sanctuaryEvictCache.get(cacheKey);
        if (cached !== undefined) {
          return cached;
        }
        const plan = planResidentEncounterRelocations(
          room,
          sanctuaryOptionalRoomIds,
          [],
          poiPos,
          effMinDist,
          true,
          false,
          sanctuaryEvictRoomFloorOnly,
          true,
        );
        const ok = plan.unplacedCount === 0;
        sanctuaryEvictCache.set(cacheKey, ok);
        return ok;
      };

      const scanRoomGroupForSanctuaryTile = (
        roomGroup: readonly Room[],
        minDists: readonly number[],
        evictMode: 'none' | 'evictable' | 'fallback',
      ): Point | undefined => {
        for (const minDist of minDists) {
          for (const requireNonDoorway of [true, false] as const) {
            for (const room of roomGroup) {
              if (evictMode === 'evictable') {
                const roomCands: {
                  readonly pos: Point;
                  readonly centerDist: number;
                  readonly encDist: number;
                }[] = [];
                for (let y = room.y; y < room.y + room.height; y += 1) {
                  for (let x = room.x; x < room.x + room.width; x += 1) {
                    const p: Point = { x, y };
                    if (
                      !isFreeSanctuaryTileAfterEviction(p, room) ||
                      !isPointSpacedFromExternalEncounters(p, room, minDist)
                    ) {
                      continue;
                    }
                    if (requireNonDoorway && isAdjacentToCorridor(p)) {
                      continue;
                    }
                    roomCands.push({
                      pos: p,
                      centerDist: manhattan(p, room.center),
                      encDist: minEncounterManhattan(p),
                    });
                  }
                }
                roomCands.sort((a, b) =>
                  a.centerDist !== b.centerDist
                    ? a.centerDist - b.centerDist
                    : b.encDist - a.encDist,
                );
                for (const cand of roomCands) {
                  if (canEvictSanctuaryRoom(room, cand.pos, minDist)) {
                    return cand.pos;
                  }
                }
                continue;
              }
              let bestPos: Point | undefined;
              let bestCenterDist = Number.MAX_SAFE_INTEGER;
              let bestEncDist = -1;
              for (let y = room.y; y < room.y + room.height; y += 1) {
                for (let x = room.x; x < room.x + room.width; x += 1) {
                  const p: Point = { x, y };
                  if (
                    !isFreeSanctuaryTile(p) ||
                    !isPointSpacedFromEncounters(p, minDist)
                  ) {
                    continue;
                  }
                  if (requireNonDoorway && isAdjacentToCorridor(p)) {
                    continue;
                  }
                  const centerDist = manhattan(p, room.center);
                  const encDist = minEncounterManhattan(p);
                  if (
                    bestPos === undefined ||
                    centerDist < bestCenterDist ||
                    (centerDist === bestCenterDist && encDist > bestEncDist)
                  ) {
                    bestCenterDist = centerDist;
                    bestEncDist = encDist;
                    bestPos = p;
                  }
                }
              }
              if (bestPos !== undefined) {
                return bestPos;
              }
            }
          }
        }
        return undefined;
      };

      const selectSanctuaryInRoomPool = (
        roomPool: readonly Room[],
        orderedPool: readonly Room[],
        applySoleOptionalGuard: boolean,
      ): Point | undefined => {
        const guard = applySoleOptionalGuard
          ? avoidSoleOptional
          : (xs: readonly Room[]): readonly Room[] => xs;
        const encounterFreeRooms = orderedPool.filter((r) => isRoomEncounterFree(r));
        const encounterOccupiedRooms = orderedPool.filter((r) => !isRoomEncounterFree(r));
        const freeCenterRooms = roomPool.filter((r) => isFreeSanctuaryTile(r.center));

        // 1. Encounter-free room centers at manhattan >= 3 (bit-identical fast path).
        const tier1Centers = freeCenterRooms.filter(
          (r) => isRoomEncounterFree(r) && isPointSpacedFromEncounters(r.center, 3),
        );
        if (tier1Centers.length > 0) {
          return pickMedianRoomCenter(guard(tier1Centers));
        }

        // 2. Encounter-free room centers at manhattan >= 2 (bit-identical fast path;
        //    already 0 resident encounters in the sanctuary room).
        const tier2Centers = freeCenterRooms.filter(
          (r) => isRoomEncounterFree(r) && isPointSpacedFromEncounters(r.center, 2),
        );
        if (tier2Centers.length > 0) {
          return pickMedianRoomCenter(guard(tier2Centers));
        }

        // 3. Occupied room centers at manhattan >= 3 (evictable when eviction is enabled).
        const tier3Centers = freeCenterRooms.filter(
          (r) =>
            !isRoomEncounterFree(r) &&
            isPointSpacedFromEncounters(r.center, 3) &&
            (!allowSanctuaryEviction || canEvictSanctuaryRoom(r, r.center, 3)),
        );
        if (tier3Centers.length > 0) {
          return pickMedianRoomCenter(guard(tier3Centers));
        }

        // 4. Occupied room centers at manhattan >= 2 (evictable when eviction is enabled).
        const tier4Centers = freeCenterRooms.filter(
          (r) =>
            !isRoomEncounterFree(r) &&
            isPointSpacedFromEncounters(r.center, 2) &&
            (!allowSanctuaryEviction || canEvictSanctuaryRoom(r, r.center, 2)),
        );
        if (tier4Centers.length > 0) {
          return pickMedianRoomCenter(guard(tier4Centers));
        }

        // 5. Encounter-free off-center tiles at manhattan >= 3 then >= 2.
        const freeOffCenterTile = scanRoomGroupForSanctuaryTile(
          encounterFreeRooms,
          [3, 2],
          'none',
        );
        if (freeOffCenterTile !== undefined) {
          return freeOffCenterTile;
        }

        // 6. Evictable occupied centers & off-center tiles (for rooms whose resident sat
        //    on or adjacent to room.center).
        if (allowSanctuaryEviction) {
          const evictableDist3Centers = roomPool.filter(
            (r) =>
              !isRoomEncounterFree(r) &&
              isFreeSanctuaryTileAfterEviction(r.center, r) &&
              isPointSpacedFromExternalEncounters(r.center, r, 3) &&
              canEvictSanctuaryRoom(r, r.center, 3),
          );
          if (evictableDist3Centers.length > 0) {
            return pickMedianRoomCenter(guard(evictableDist3Centers));
          }
          const evictableDist3Tile = scanRoomGroupForSanctuaryTile(
            encounterOccupiedRooms,
            [3],
            'evictable',
          );
          if (evictableDist3Tile !== undefined) {
            return evictableDist3Tile;
          }
          const evictableDist2Centers = roomPool.filter(
            (r) =>
              !isRoomEncounterFree(r) &&
              isFreeSanctuaryTileAfterEviction(r.center, r) &&
              isPointSpacedFromExternalEncounters(r.center, r, 2) &&
              canEvictSanctuaryRoom(r, r.center, 2),
          );
          if (evictableDist2Centers.length > 0) {
            return pickMedianRoomCenter(guard(evictableDist2Centers));
          }
          const evictableDist2Tile = scanRoomGroupForSanctuaryTile(
            encounterOccupiedRooms,
            [2],
            'evictable',
          );
          if (evictableDist2Tile !== undefined) {
            return evictableDist2Tile;
          }
        }

        // 7. Non-evicting occupied off-center tiles at manhattan >= 3 then >= 2
        //    (preserves compact 18x14 manhattan >= 2 tile preference before dist=1 centers).
        const occupiedSafeTile = scanRoomGroupForSanctuaryTile(
          encounterOccupiedRooms,
          [3, 2],
          'fallback',
        );
        if (occupiedSafeTile !== undefined) {
          return occupiedSafeTile;
        }

        // 8. Last-resort dist >= 0 (preferring evictable rooms before non-evictable).
        if (allowSanctuaryEviction) {
          const evictableAnyCenters = roomPool.filter(
            (r) =>
              isFreeSanctuaryTileAfterEviction(r.center, r) &&
              canEvictSanctuaryRoom(r, r.center, 0),
          );
          if (evictableAnyCenters.length > 0) {
            return pickMedianRoomCenter(guard(evictableAnyCenters));
          }
          const evictableAnyTile = scanRoomGroupForSanctuaryTile(
            orderedPool,
            [0],
            'evictable',
          );
          if (evictableAnyTile !== undefined) {
            return evictableAnyTile;
          }
        }
        if (freeCenterRooms.length > 0) {
          return pickMedianRoomCenter(guard(freeCenterRooms));
        }
        return scanRoomGroupForSanctuaryTile(orderedPool, [0], 'fallback');
      };

      chosenPos = selectSanctuaryInRoomPool(
        normalRoomsForSanctuary,
        orderedNormalRoomsForSanctuary,
        true,
      );

      if (chosenPos === undefined) {
        const fallbackRooms = [
          ...nonSpawnRoomsForSanctuary.filter((r) => r.kind !== 'normal'),
          ...(finalizedRooms.length <= 1
            ? finalizedRooms.filter((r) => r.kind === 'spawn')
            : []),
        ];
        chosenPos = selectSanctuaryInRoomPool(fallbackRooms, fallbackRooms, false);
      }

      if (chosenPos === undefined) {
        for (const minDist of [3, 2, 0] as const) {
          for (const [preferredTile, requireNonDoorway] of [
            ['floor', true],
            ['floor', false],
            ['corridor', false],
          ] as const) {
            for (let y = 1; y < height - 1 && chosenPos === undefined; y += 1) {
              for (let x = 1; x < width - 1 && chosenPos === undefined; x += 1) {
                const p: Point = { x, y };
                if (finalizedRooms.length >= 2 && pointInRoom(p, spawnRoom)) {
                  continue;
                }
                if (
                  tiles[y * width + x] === preferredTile &&
                  isFreeSanctuaryTile(p) &&
                  isPointSpacedFromEncounters(p, minDist) &&
                  (!requireNonDoorway || !isAdjacentToCorridor(p))
                ) {
                  chosenPos = p;
                }
              }
            }
            if (chosenPos !== undefined) {
              break;
            }
          }
          if (chosenPos !== undefined) {
            break;
          }
        }
      }

      if (chosenPos !== undefined) {
        const chosenSanctuaryPos = chosenPos;
        const chosenRoom = finalizedRooms.find((r) => pointInRoom(chosenSanctuaryPos, r));
        if (allowSanctuaryEviction && chosenRoom !== undefined && hasRoomResidentWild(chosenRoom)) {
          relocateResidentEncountersFromSpecialRoom(
            chosenRoom,
            sanctuaryOptionalRoomIds,
            [],
            chosenSanctuaryPos,
            3,
            true,
            false,
            sanctuaryEvictRoomFloorOnly,
          );
        }
        occupied[chosenSanctuaryPos.y * width + chosenSanctuaryPos.x] = 1;
      }

      sanctuaries =
        chosenPos !== undefined
          ? [
              {
                id: `sanctuary_f${floorIndex}_0`,
                pos: chosenPos,
                used: false,
              },
            ]
          : [];
    }
  }

  // Shared lazy topological Step-10 loop-trap bypass cache for Steps 9 / 9.5 / 9.6
  // (profiled floors only; zero extra RNG, zero tile mutations, 100% independent of
  // downstream config flags such as includeAltar / includeEliteTrial / includeTraps).
  interface LoopTrapCorridorEntry {
    readonly pos: Point;
    readonly idx: number;
  }
  interface BaseLoopTrapContext {
    readonly totalTiles: number;
    readonly startIdx: number;
    readonly baseLoopCorridors: readonly LoopTrapCorridorEntry[];
    readonly fixedPoiTargets: readonly number[];
    readonly candRoomMask: Uint8Array;
    readonly articScratch: WalkableArticulationScratch;
    readonly requiredMask: Uint8Array;
    readonly cutsRequired: Uint8Array;
    readonly survivingByOptRoom: Map<number, readonly LoopTrapCorridorEntry[]>;
  }
  let cachedLoopTrapCtx: BaseLoopTrapContext | null = null;

  const getLoopTrapContext = (): BaseLoopTrapContext => {
    if (cachedLoopTrapCtx !== null) {
      return cachedLoopTrapCtx;
    }
    const totalTiles = totalGridTiles;
    const startIdx = playerPos.y * width + playerPos.x;
    const baseHardProtectedRooms: Room[] = [];
    for (const r of finalizedRooms) {
      const hasShrine =
        r.kind === 'shrine' || shrines.some((s) => pointInRoom(s.pos, r));
      const hasSanctuary =
        sanctuaries !== undefined &&
        sanctuaries.some((s) => pointInRoom(s.pos, r));
      if (
        r.id === spawnRoom.id ||
        r.id === stairsRoom.id ||
        hasShrine ||
        hasSanctuary
      ) {
        baseHardProtectedRooms.push(r);
      }
    }

    const baseArtic = getBaseArticulation();
    const emptyBlocked = new Uint8Array(totalTiles);
    const detourStamp = new Int32Array(totalTiles);
    const detourDistBuf = new Int32Array(totalTiles);
    const detourQueue = new Int32Array(totalTiles);
    const neighborScratch = new Int32Array(4);
    const neighborDxScratch = new Int32Array(4);
    const neighborDyScratch = new Int32Array(4);
    const epochState = { value: 0 };

    const baseLoopCorridors: LoopTrapCorridorEntry[] = [];
    for (const idx of interiorCorridorIndices) {
      if ((distFromSpawn[idx] ?? -1) < 3) continue;
      if (baseArtic.isArticulation[idx] === 1) continue;
      if ((baseArtic.walkableDeg[idx] ?? 0) < 2) continue;
      const x = idx % width;
      const y = (idx - x) / width;
      const p: Point = { x, y };
      let adjHard = false;
      for (const r of baseHardProtectedRooms) {
        if (isOrthogonallyAdjacentToRoom(p, r)) {
          adjHard = true;
          break;
        }
      }
      if (adjHard) {
        continue;
      }
      if (
        sanctuaries !== undefined &&
        sanctuaries.some((s) => manhattan(p, s.pos) < 2)
      ) {
        continue;
      }
      // `idx` is reachable from `startIdx` and NOT an articulation point in `G`, so
      // removing `idx` keeps all of its walkable neighbors mutually connected.
      // Thus exact `span.maxDist < 4 || (span.maxDist <= 4 && span.minDist <= 2)` is
      // strictly determined within BFS depth 4 (and in O(1) for all degree-2 tiles).
      const span = computeGraphDetourSpan(
        tiles,
        width,
        height,
        x,
        y,
        emptyBlocked,
        detourStamp,
        detourDistBuf,
        detourQueue,
        neighborScratch,
        neighborDxScratch,
        neighborDyScratch,
        epochState,
        tileCode,
        4,
        true,
      );
      if (span.maxDist < 4 || (span.maxDist <= 4 && span.minDist <= 2)) {
        continue;
      }
      baseLoopCorridors.push({ pos: p, idx });
    }

    const fixedPoiTargetSet = new Set<number>();
    const addFixedPoi = (idx: number): void => {
      if (idx >= 0 && idx < totalTiles && (distFromSpawn[idx] ?? -1) >= 0) {
        fixedPoiTargetSet.add(idx);
      }
    };
    addFixedPoi(stairsPos.y * width + stairsPos.x);
    for (const shrine of shrines) {
      addFixedPoi(shrine.pos.y * width + shrine.pos.x);
    }
    if (sanctuaries !== undefined) {
      for (const sanctuary of sanctuaries) {
        addFixedPoi(sanctuary.pos.y * width + sanctuary.pos.x);
      }
    }
    for (const enc of encounters) {
      if (enc.tier === 'boss' && !enc.resolved) {
        addFixedPoi(enc.pos.y * width + enc.pos.x);
      }
    }

    cachedLoopTrapCtx = {
      totalTiles,
      startIdx,
      baseLoopCorridors,
      fixedPoiTargets: Array.from(fixedPoiTargetSet),
      candRoomMask: new Uint8Array(totalTiles),
      articScratch: createWalkableArticulationScratch(totalTiles, getSharedArticWork()),
      requiredMask: new Uint8Array(totalTiles),
      cutsRequired: new Uint8Array(totalTiles),
      survivingByOptRoom: new Map<number, readonly LoopTrapCorridorEntry[]>(),
    };
    return cachedLoopTrapCtx;
  };

  const getSurvivingLoopTilesForOptionalRoom = (
    optRoom: Room,
  ): readonly LoopTrapCorridorEntry[] => {
    const ctx = getLoopTrapContext();
    const cached = ctx.survivingByOptRoom.get(optRoom.id);
    if (cached !== undefined) {
      return cached;
    }
    if (ctx.baseLoopCorridors.length === 0) {
      ctx.survivingByOptRoom.set(optRoom.id, []);
      return [];
    }

    const ex0 = Math.max(0, optRoom.x);
    const ey0 = Math.max(0, optRoom.y);
    const ex1 = Math.min(width, optRoom.x + optRoom.width);
    const ey1 = Math.min(height, optRoom.y + optRoom.height);
    for (let ey = ey0; ey < ey1; ey++) {
      const rowOffset = ey * width;
      for (let ex = ex0; ex < ex1; ex++) {
        ctx.candRoomMask[rowOffset + ex] = 1;
      }
    }

    const markedReq: number[] = [];
    for (const tIdx of ctx.fixedPoiTargets) {
      if (ctx.candRoomMask[tIdx] === 0 && ctx.requiredMask[tIdx] === 0) {
        ctx.requiredMask[tIdx] = 1;
        markedReq.push(tIdx);
      }
    }
    for (let ri = 0; ri < finalizedRooms.length; ri++) {
      const r = finalizedRooms[ri];
      const anchorIdx = optRoomAnchorIndices[ri] ?? -1;
      if (
        r !== undefined &&
        r.id !== optRoom.id &&
        anchorIdx >= 0 &&
        ctx.candRoomMask[anchorIdx] === 0 &&
        ctx.requiredMask[anchorIdx] === 0
      ) {
        ctx.requiredMask[anchorIdx] = 1;
        markedReq.push(anchorIdx);
      }
    }

    const candArtic = computeWalkableArticulation(
      tiles,
      width,
      height,
      ctx.startIdx,
      ctx.candRoomMask,
      tileCode,
      ctx.articScratch,
      ctx.requiredMask,
      ctx.cutsRequired,
      false,
    );

    let anyReqUnreachable = false;
    for (const tIdx of markedReq) {
      if ((candArtic.disc[tIdx] ?? 0) === 0) {
        anyReqUnreachable = true;
        break;
      }
    }

    const surviving: LoopTrapCorridorEntry[] = [];
    for (const tileEntry of ctx.baseLoopCorridors) {
      if (isOrthogonallyAdjacentToRoom(tileEntry.pos, optRoom)) {
        continue;
      }
      if (
        (candArtic.disc[tileEntry.idx] ?? 0) === 0 ||
        candArtic.isArticulation[tileEntry.idx] === 0
      ) {
        surviving.push(tileEntry);
        continue;
      }
      if (ctx.candRoomMask[ctx.startIdx] !== 0) {
        continue;
      }
      // Single-DFS Tarjan subtree theorem: removing articulation vertex `u` (`u !== startIdx`)
      // disconnects a required target `t` from `startIdx` iff `t` was already unreachable,
      // `t === u`, or `t` lies inside a DFS child subtree `c` of `u` with `low[c] >= disc[u]`.
      if (
        !anyReqUnreachable &&
        ctx.requiredMask[tileEntry.idx] === 0 &&
        ctx.cutsRequired[tileEntry.idx] === 0
      ) {
        surviving.push(tileEntry);
      }
    }

    for (const tIdx of markedReq) {
      ctx.requiredMask[tIdx] = 0;
    }
    for (let ey = ey0; ey < ey1; ey++) {
      const rowOffset = ey * width;
      for (let ex = ex0; ex < ex1; ex++) {
        ctx.candRoomMask[rowOffset + ex] = 0;
      }
    }

    ctx.survivingByOptRoom.set(optRoom.id, surviving);
    return surviving;
  };

  const roomPreservesStep10LoopTrap = (
    optRoom: Room,
    extraHardProtectedRooms: readonly Room[],
    singleMoveEncIndex = -1,
    singleMoveDest: Point | null = null,
    multiMoves: readonly PlannedEncounterRelocation[] | null = null,
  ): boolean => {
    const surviving = getSurvivingLoopTilesForOptionalRoom(optRoom);
    if (surviving.length === 0) {
      return false;
    }
    let singleFreedIdx = -1;
    if (singleMoveEncIndex >= 0 && singleMoveDest !== null) {
      const origEnc = encounters[singleMoveEncIndex];
      if (origEnc !== undefined) {
        singleFreedIdx = origEnc.pos.y * width + origEnc.pos.x;
      }
    }
    const singleClaimedIdx =
      singleMoveDest !== null ? singleMoveDest.y * width + singleMoveDest.x : -1;

    for (const tileEntry of surviving) {
      let adjExtraHard = false;
      for (const hr of extraHardProtectedRooms) {
        if (isOrthogonallyAdjacentToRoom(tileEntry.pos, hr)) {
          adjExtraHard = true;
          break;
        }
      }
      if (adjExtraHard) {
        continue;
      }
      if (multiMoves !== null && multiMoves.length > 0) {
        let isFreed = false;
        let isClaimed = false;
        for (const m of multiMoves) {
          const origEnc = encounters[m.encIndex];
          if (
            origEnc !== undefined &&
            origEnc.pos.y * width + origEnc.pos.x === tileEntry.idx
          ) {
            isFreed = true;
          }
          if (m.dest.y * width + m.dest.x === tileEntry.idx) {
            isClaimed = true;
          }
        }
        if ((occupied[tileEntry.idx] !== 0 && !isFreed) || isClaimed) {
          continue;
        }
      } else if (
        (occupied[tileEntry.idx] !== 0 && tileEntry.idx !== singleFreedIdx) ||
        tileEntry.idx === singleClaimedIdx
      ) {
        continue;
      }

      let nearEnc = false;
      for (let ei = 0; ei < encounters.length; ei++) {
        const enc = encounters[ei];
        if (enc === undefined || enc.resolved) continue;
        let encPos: Point = enc.pos;
        if (ei === singleMoveEncIndex && singleMoveDest !== null) {
          encPos = singleMoveDest;
        } else if (multiMoves !== null && multiMoves.length > 0) {
          for (const m of multiMoves) {
            if (m.encIndex === ei) {
              encPos = m.dest;
              break;
            }
          }
        }
        if (manhattan(tileEntry.pos, encPos) < 2) {
          nearEnc = true;
          break;
        }
      }
      if (!nearEnc) {
        return true;
      }
    }
    return false;
  };

  // 9. Optional deterministic treasure vault placement (zero extra RNG; omitted unless opted in).
  if (includeVault) {
    const isFreeVaultTile = (p: Point): boolean => {
      if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
        return false;
      }
      if (pointInRoom(p, spawnRoom)) {
        return false;
      }
      const idx = p.y * width + p.x;
      const tile = tiles[idx];
      if (tile === undefined || tile === 'wall' || tile === 'stairs_down') {
        return false;
      }
      return occupied[idx] === 0 && (distFromSpawn[idx] ?? -1) >= 0;
    };

    const spawnAdjacentIds = adj[spawnRoom.id] ?? [];
    const stairsAdjacentIds = adj[stairsRoom.id] ?? [];
    const maxVaultAlertWalkDist = VAULT_ALERT_RADIUS + VAULT_ALERT_WALK_SLACK;
    const VAULT_CLOSE_GUARD_WALK_DIST = 5;
    const tightenVaultGuards = useFloorProfile;
    const vaultStaticPoiMask = buildActiveStaticPoiMask();
    const vaultRequiredOptionalTargets = collectRequiredOptionalTargets(true, false, false);
    const evaluateInRoomVaultGuard = (
      room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
      vaultPos: Point,
      existingSafeDist: Int32Array | null,
    ): { readonly guarded: boolean; readonly safeDist: Int32Array | null } => {
      const vaultRef = { pos: vaultPos, alertRadius: VAULT_ALERT_RADIUS };
      if (
        !encounters.some((e) =>
          isAlertableInRoomVaultGuard(e, e.pos, room, vaultRef),
        )
      ) {
        return { guarded: false, safeDist: existingSafeDist };
      }
      const safeDist =
        existingSafeDist ??
        computeGridDistances(
          tiles,
          width,
          height,
          vaultPos,
          maxVaultAlertWalkDist,
          tileCode,
          vaultStaticPoiMask,
        );
      return {
        guarded: encounters.some((e) =>
          isAlertableInRoomVaultGuard(
            e,
            e.pos,
            room,
            vaultRef,
            safeDist,
            width,
            maxVaultAlertWalkDist,
          ),
        ),
        safeDist,
      };
    };

    interface VaultCandidate {
      readonly room: MutableRoom;
      readonly pos: Point;
      readonly centerFree: boolean;
      readonly safeFromEnc: boolean;
      readonly nonDoorway: boolean;
      readonly hasSanctuary: boolean;
      readonly isStrictlyOptional: boolean;
      readonly hasEncounter: boolean;
      readonly hasRoomEncounter: boolean;
      readonly isAdjacentToSpawn: boolean;
      readonly isBossAdjacent: boolean;
      readonly realDegree: number;
      readonly hasExternalNearbyGuard: boolean;
      readonly minExternalGuardWalkDist: number;
      readonly externalGuards: readonly {
        readonly encIndex: number;
        readonly walkDist: number;
      }[];
      readonly spawnDist: number;
      cachedDistFromVault: Int32Array | null;
      cachedSafeDistFromVault: Int32Array | null;
    }

    const candidates: VaultCandidate[] = [];
    for (const room of rooms) {
      if (room.kind !== 'normal') {
        continue;
      }

      const centerFreeTile = isFreeVaultTile(room.center);
      const centerIdeal =
        centerFreeTile &&
        minEncounterManhattan(room.center) >= 2 &&
        !isAdjacentToCorridor(room.center);
      let bestPos: Point | undefined;
      let centerFree = false;
      let candidateSafeFromEnc = false;
      let candidateNonDoorway = false;
      if (centerIdeal) {
        bestPos = { x: room.center.x, y: room.center.y };
        centerFree = true;
        candidateSafeFromEnc = true;
        candidateNonDoorway = true;
      } else {
        let bestSafe = false;
        let bestNonDoorway = false;
        let bestCenterDist = Number.MAX_SAFE_INTEGER;
        let bestEncDist = -1;
        for (let y = room.y; y < room.y + room.height; y += 1) {
          for (let x = room.x; x < room.x + room.width; x += 1) {
            const p: Point = { x, y };
            if (!isFreeVaultTile(p)) {
              continue;
            }
            const encDist = minEncounterManhattan(p);
            const safeFromEnc = encDist >= 2;
            const nonDoorway = !isAdjacentToCorridor(p);
            const centerDist = manhattan(p, room.center);
            if (
              bestPos === undefined ||
              (safeFromEnc && !bestSafe) ||
              (safeFromEnc === bestSafe &&
                ((nonDoorway && !bestNonDoorway) ||
                  (nonDoorway === bestNonDoorway &&
                    (centerDist < bestCenterDist ||
                      (centerDist === bestCenterDist && encDist > bestEncDist)))))
            ) {
              bestSafe = safeFromEnc;
              bestNonDoorway = nonDoorway;
              bestCenterDist = centerDist;
              bestEncDist = encDist;
              bestPos = p;
            }
          }
        }
        candidateSafeFromEnc = bestSafe;
        candidateNonDoorway = bestNonDoorway;
        centerFree =
          bestPos !== undefined &&
          bestPos.x === room.center.x &&
          bestPos.y === room.center.y;
      }

      if (bestPos === undefined) {
        continue;
      }

      const candidatePos = bestPos;
      const hasSanctuary =
        sanctuaries !== undefined &&
        sanctuaries.some((s) => pointInRoom(s.pos, room));
      const isStrictlyOptional =
        !hasSanctuary &&
        isStrictlyOptionalSideChamber(room, vaultRequiredOptionalTargets);
      const hasRoomEncounter = encounters.some(
        (e) => !e.resolved && pointInRoom(e.pos, room),
      );
      const isAdjacentToSpawn = spawnAdjacentIds.includes(room.id);
      const isBossAdjacent = isBossFloor && stairsAdjacentIds.includes(room.id);
      const realDegree = getRoomDoorways(room);

      // Must match `alertEncountersNear` defaults: non-boss unresolved encounter
      // outside the vault room within 2 <= Manhattan <= VAULT_ALERT_RADIUS AND actual
      // BFS walk distance <= VAULT_ALERT_RADIUS + VAULT_ALERT_WALK_SLACK.
      const manhattanExternalGuards = collectManhattanExternalVaultGuards(
        encounters,
        room,
        candidatePos,
        VAULT_ALERT_RADIUS,
        profile !== null,
      );
      const externalGuards: { readonly encIndex: number; readonly walkDist: number }[] = [];
      let hasExternalNearbyGuard = false;
      let minExternalGuardWalkDist = Number.MAX_SAFE_INTEGER;
      let cachedDistFromVault: Int32Array | null = null;
      let cachedSafeDistFromVault: Int32Array | null = null;
      if (manhattanExternalGuards.length > 0) {
        const distFromVault = computeGridDistances(
          tiles,
          width,
          height,
          candidatePos,
          maxVaultAlertWalkDist,
          tileCode,
        );
        cachedDistFromVault = distFromVault;
        const safeDistFromVault = computeGridDistances(
          tiles,
          width,
          height,
          candidatePos,
          maxVaultAlertWalkDist,
          tileCode,
          vaultStaticPoiMask,
        );
        cachedSafeDistFromVault = safeDistFromVault;
        for (const entry of manhattanExternalGuards) {
          const eIdx = entry.enc.pos.y * width + entry.enc.pos.x;
          const walkDist = distFromVault[eIdx] ?? -1;
          const safeWalkDist = safeDistFromVault[eIdx] ?? -1;
          if (
            walkDist >= 0 &&
            walkDist <= maxVaultAlertWalkDist &&
            safeWalkDist >= 0 &&
            safeWalkDist <= maxVaultAlertWalkDist
          ) {
            hasExternalNearbyGuard = true;
            externalGuards.push({ encIndex: entry.encIndex, walkDist });
            if (walkDist < minExternalGuardWalkDist) {
              minExternalGuardWalkDist = walkDist;
            }
          }
        }
      }

      const evalRes = evaluateInRoomVaultGuard(
        room,
        candidatePos,
        cachedSafeDistFromVault,
      );
      const hasEncounter = evalRes.guarded;
      cachedSafeDistFromVault = evalRes.safeDist;

      const spawnDist = distFromSpawn[room.center.y * width + room.center.x] ?? 0;

      candidates.push({
        room,
        pos: candidatePos,
        centerFree,
        safeFromEnc: candidateSafeFromEnc,
        nonDoorway: candidateNonDoorway,
        hasSanctuary,
        isStrictlyOptional,
        hasEncounter,
        hasRoomEncounter,
        isAdjacentToSpawn,
        isBossAdjacent,
        realDegree,
        hasExternalNearbyGuard,
        minExternalGuardWalkDist,
        externalGuards,
        spawnDist,
        cachedDistFromVault,
        cachedSafeDistFromVault,
      });
    }

    candidates.sort((a, b) => {
      const sancDiff = (a.hasSanctuary ? 1 : 0) - (b.hasSanctuary ? 1 : 0);
      if (sancDiff !== 0) return sancDiff;
      const safeDiff = (b.safeFromEnc ? 1 : 0) - (a.safeFromEnc ? 1 : 0);
      if (safeDiff !== 0) return safeDiff;
      const doorDiff = (b.nonDoorway ? 1 : 0) - (a.nonDoorway ? 1 : 0);
      if (doorDiff !== 0) return doorDiff;
      const flankDiff =
        (b.realDegree >= 2 ? 1 : 0) - (a.realDegree >= 2 ? 1 : 0);
      if (flankDiff !== 0) return flankDiff;
      const adjDiff = (a.isAdjacentToSpawn ? 1 : 0) - (b.isAdjacentToSpawn ? 1 : 0);
      if (adjDiff !== 0) return adjDiff;
      const guardDiff =
        (b.hasExternalNearbyGuard ? 1 : 0) - (a.hasExternalNearbyGuard ? 1 : 0);
      if (guardDiff !== 0) return guardDiff;
      const degDiff = a.realDegree - b.realDegree;
      if (degDiff !== 0) return degDiff;
      const bossAdjDiff = (a.isBossAdjacent ? 1 : 0) - (b.isBossAdjacent ? 1 : 0);
      if (bossAdjDiff !== 0) return bossAdjDiff;
      const centerDiff = (b.centerFree ? 1 : 0) - (a.centerFree ? 1 : 0);
      if (centerDiff !== 0) return centerDiff;
      const distDiff = b.spawnDist - a.spawnDist;
      if (distDiff !== 0) return distDiff;
      return a.room.id - b.room.id;
    });

    const firstCandidate = candidates[0];
    if (firstCandidate !== undefined) {
      let corridorUnresolvedCount = 0;
      for (const enc of encounters) {
        if (!enc.resolved && tiles[enc.pos.y * width + enc.pos.x] === 'corridor') {
          corridorUnresolvedCount++;
        }
      }
      const preserveAqueductChokepoint =
        profile !== null && profile.corridorChokepointChancePct >= 35;
      const sanctuaryList = sanctuaries ?? [];
      const sanctuaryRooms =
        sanctuaryList.length > 0
          ? rooms.filter((r) =>
              sanctuaryList.some((s) => pointInRoom(s.pos, r)),
            )
          : [];
      const singleDoorwaySanctuaryRooms = sanctuaryRooms.filter(
        (r) => getRoomDoorways(r) <= 1,
      );
      const protectedShrineRooms = finalizedRooms.filter(
        (r) =>
          r.kind === 'shrine' || shrines.some((s) => pointInRoom(s.pos, r)),
      );
      const singleDoorwayShrineRooms = protectedShrineRooms.filter(
        (r) => getRoomDoorways(r) <= 1,
      );
      const isSingleDoorwayStairsRoom =
        getRoomDoorways(stairsRoom) <= 1;
      const singleDoorwayNormalRooms =
        profile !== null
          ? rooms.filter(
              (r) =>
                r.kind === 'normal' &&
                getRoomDoorways(r) === 1,
            )
          : [];

      interface GuardCandidate {
        readonly encIndex: number;
        readonly isElite: boolean;
        readonly isSoleAqueductChokepoint: boolean;
        readonly isNormalOrCorridor: boolean;
        readonly hasRoommate: boolean;
        readonly isSpawnAdj: boolean;
        readonly distToVault: number;
      }

      interface VaultSentinelRelocation {
        readonly encIndex: number;
        readonly dest: Point;
        readonly walkDist: number;
      }

      type CorridorDoorwayFallback =
        | 'none'
        | 'stairs_multi'
        | 'stairs_or_shrine_multi'
        | 'stairs_or_sanctuary_multi'
        | 'multi_door_non_spawn'
        | 'single_stairs_last_resort'
        | 'single_shrine_last_resort';

      const pointNearRoom = (p: Point, room: Room): boolean =>
        p.x >= room.x - 1 &&
        p.x <= room.x + room.width &&
        p.y >= room.y - 1 &&
        p.y <= room.y + room.height;

      // Exact post-relocation Step 9.5 Altar top-3 priority rank (safeFromEnc > !hasEncounter > nonDoorway)
      // for a non-vault, non-sanctuary normal room; returns -1 if no free floor tile remains.
      // Note: Step 9.5 also evaluates `leavesTrapSafeOptional` before `hasEncounter` on profiled floors,
      // which is always false for the sole optional room `O` (so it can only help `N` beat `O`, never
      // let `O` steal from `N`) while keeping `!hasEncounter` here ensures Step 9 still proactively
      // vacates dirty `N` (Audit cdd62c92 Defect #2) whenever a legal sentinel upgrade exists.
      const roomAltarPriorityRank = (
        room: Room,
        relocation: VaultSentinelRelocation | null,
        preSafe: boolean,
        preNonDoorway: boolean,
        preHasEncounter: boolean,
      ): number => {
        const movingEnc =
          relocation !== null ? encounters[relocation.encIndex] : undefined;
        const affected =
          relocation !== null &&
          movingEnc !== undefined &&
          (pointNearRoom(movingEnc.pos, room) ||
            pointNearRoom(relocation.dest, room));
        if (!affected) {
          return (
            (preSafe ? 4 : 0) +
            (!preHasEncounter ? 2 : 0) +
            (preNonDoorway ? 1 : 0)
          );
        }
        let hasEncounter = false;
        for (let ei = 0; ei < encounters.length; ei++) {
          const enc = encounters[ei];
          if (enc === undefined || enc.resolved) {
            continue;
          }
          const pos =
            relocation !== null && ei === relocation.encIndex
              ? relocation.dest
              : enc.pos;
          if (pointInRoom(pos, room)) {
            hasEncounter = true;
            break;
          }
        }
        let bestSafe = false;
        let bestNonDoorway = false;
        let hasAnyFree = false;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            const idx = y * width + x;
            if (tiles[idx] !== 'floor' || (distFromSpawn[idx] ?? -1) < 0) {
              continue;
            }
            const isOccupiedPost =
              (occupied[idx] !== 0 &&
                (movingEnc === undefined ||
                  movingEnc.pos.x !== x ||
                  movingEnc.pos.y !== y)) ||
              (relocation !== null &&
                relocation.dest.x === x &&
                relocation.dest.y === y);
            if (isOccupiedPost) {
              continue;
            }
            hasAnyFree = true;
            let safe = true;
            for (let ei = 0; ei < encounters.length; ei++) {
              const enc = encounters[ei];
              if (enc === undefined || enc.resolved) {
                continue;
              }
              const pos =
                relocation !== null && ei === relocation.encIndex
                  ? relocation.dest
                  : enc.pos;
              if (Math.abs(x - pos.x) + Math.abs(y - pos.y) < 2) {
                safe = false;
                break;
              }
            }
            const nonDoor = !isAdjacentToCorridor({ x, y });
            if (safe && nonDoor) {
              bestSafe = true;
              bestNonDoorway = true;
              break;
            }
            if (safe && !bestSafe) {
              bestSafe = true;
              bestNonDoorway = nonDoor;
            } else if (!bestSafe && nonDoor && !bestNonDoorway) {
              bestNonDoorway = true;
            }
          }
          if (bestSafe && bestNonDoorway) {
            break;
          }
        }
        if (!hasAnyFree) {
          return -1;
        }
        return (
          (bestSafe ? 4 : 0) +
          (!hasEncounter ? 2 : 0) +
          (bestNonDoorway ? 1 : 0)
        );
      };

      // 4-tier downstream optional-chamber preservation score:
      // 3 = survives both Step 9 Vault and downstream Step 9.5 Altar without degrading any
      //     sole remaining strictly-optional side chamber (remOpt >= 2, remTotal < 2 without
      //     degrading O, or remOpt === 1 && remTotal >= 2 with non-opt >= opt Altar rank and
      //     post-relocation opt rank >= pre-relocation opt rank)
      // 2 = survives Step 9 Vault without degrading the sole strictly-optional side chamber O
      //     (remOpt === 1, postOptRank >= preOptRank; preserves clean O whenever Altar is off)
      // 1 = remOpt === 1, but relocation degrades O's Altar/safety rank (postOptRank < preOptRank)
      //     — strictly below any non-degrading destination/candidate, strictly above stealing O
      // 0 = Vault steals the sole strictly-optional side chamber (remOpt === 0), shares a
      //     Sanctuary room, or leaves no free floor tile in O (postOptRank < 0)
      const postVaultOptionalScore = (
        candidate: VaultCandidate,
        relocation: VaultSentinelRelocation | null,
      ): 0 | 1 | 2 | 3 => {
        if (candidate.hasSanctuary) {
          return 0;
        }
        let remTotal = 0;
        let remOpt = 0;
        for (const other of candidates) {
          if (other.hasSanctuary || other.room.id === candidate.room.id) {
            continue;
          }
          remTotal++;
          if (other.isStrictlyOptional) {
            remOpt++;
          }
        }
        if (remOpt <= 0) {
          return 0;
        }
        if (remOpt >= 2) {
          return 3;
        }
        let preBestOptRank = -1;
        let bestOptRank = -1;
        let bestNonOptRank = -1;
        for (const other of candidates) {
          if (other.hasSanctuary || other.room.id === candidate.room.id) {
            continue;
          }
          const rank = roomAltarPriorityRank(
            other.room,
            relocation,
            other.safeFromEnc,
            other.nonDoorway,
            other.hasRoomEncounter,
          );
          if (rank < 0) {
            continue;
          }
          if (other.isStrictlyOptional) {
            const preRank =
              relocation === null
                ? rank
                : roomAltarPriorityRank(
                    other.room,
                    null,
                    other.safeFromEnc,
                    other.nonDoorway,
                    other.hasRoomEncounter,
                  );
            if (preRank > preBestOptRank) {
              preBestOptRank = preRank;
            }
            if (rank > bestOptRank) {
              bestOptRank = rank;
            }
          } else if (rank > bestNonOptRank) {
            bestNonOptRank = rank;
          }
        }
        if (bestOptRank < 0) {
          return 0;
        }
        if (bestOptRank < preBestOptRank) {
          return 1;
        }
        if (remTotal < 2 || bestNonOptRank >= bestOptRank) {
          return 3;
        }
        return 2;
      };

      const findSoleOptRoom = (candidate: VaultCandidate): Room | null => {
        if (candidate.hasSanctuary) {
          return null;
        }
        let remOptCount = 0;
        let foundOptRoom: Room | null = null;
        for (const other of candidates) {
          if (other.hasSanctuary || other.room.id === candidate.room.id) {
            continue;
          }
          if (other.isStrictlyOptional) {
            remOptCount++;
            if (remOptCount > 1) {
              return null;
            }
            foundOptRoom = other.room;
          }
        }
        return remOptCount === 1 ? foundOptRoom : null;
      };

      const postVaultPreservesTrapSafeOpt = (
        candidate: VaultCandidate,
        moveEncIndex = -1,
        moveDest: Point | null = null,
      ): boolean => {
        if (profile === null) {
          return true;
        }
        if (candidate.hasSanctuary) {
          return false;
        }
        const extraHard: readonly Room[] = [candidate.room];
        for (const other of candidates) {
          if (
            other.hasSanctuary ||
            other.room.id === candidate.room.id ||
            !other.isStrictlyOptional
          ) {
            continue;
          }
          if (
            roomPreservesStep10LoopTrap(
              other.room,
              extraHard,
              moveEncIndex,
              moveDest,
            )
          ) {
            return true;
          }
        }
        return false;
      };

      // Read-only probe: deterministically finds 1 existing non-boss 'common'
      // (or secondary 'elite' when `allowEliteSentinel` is true) encounter that
      // can be repositioned as an external vault patrol sentinel without mutating
      // `occupied` or `encounters` (zero extra RNG). When `allowStairsRoommate` is
      // true, a non-boss encounter sharing `stairsRoom` with at least one other
      // unresolved encounter (e.g. a common add alongside the Boss) is also eligible,
      // while bosses and sole stairsRoom guards remain strictly protected.
      type CompactVaultSentinelFallback =
        | 'none'
        | 'visible_outside_aggro'
        | 'behind_wall_corridor'
        | 'stairs_room_floor';

      const findVaultSentinelRelocation = (
        candidate: VaultCandidate,
        doorwayFallback: CorridorDoorwayFallback = 'none',
        allowEliteSentinel = false,
        allowStairsRoommate = false,
        compactLastResort: CompactVaultSentinelFallback = 'none',
      ): VaultSentinelRelocation | null => {
        let distFromVault = candidate.cachedDistFromVault;
        if (distFromVault === null) {
          distFromVault = computeGridDistances(
            tiles,
            width,
            height,
            candidate.pos,
            maxVaultAlertWalkDist,
            tileCode,
          );
          candidate.cachedDistFromVault = distFromVault;
        }
        let safeDistFromVault = candidate.cachedSafeDistFromVault;
        if (safeDistFromVault === null) {
          safeDistFromVault = computeGridDistances(
            tiles,
            width,
            height,
            candidate.pos,
            maxVaultAlertWalkDist,
            tileCode,
            vaultStaticPoiMask,
          );
          candidate.cachedSafeDistFromVault = safeDistFromVault;
        }
        const candidatePosIdx = candidate.pos.y * width + candidate.pos.x;

        const guardCandidates: GuardCandidate[] = [];
        for (let idx = 0; idx < encounters.length; idx++) {
          const enc = encounters[idx];
          if (
            enc === undefined ||
            enc.resolved ||
            (profile !== null && enc.aiState !== 'idle') ||
            (allowEliteSentinel
              ? enc.tier !== 'common' && enc.tier !== 'elite'
              : enc.tier !== 'common')
          ) {
            continue;
          }
          const isInStairsRoom = pointInRoom(enc.pos, stairsRoom);
          if (
            pointInRoom(enc.pos, candidate.room) ||
            pointInRoom(enc.pos, spawnRoom) ||
            (isInStairsRoom && !allowStairsRoommate)
          ) {
            continue;
          }
          const encRi = staticRoomIdxByTile[enc.pos.y * width + enc.pos.x] ?? -1;
          const encRoom = encRi >= 0 ? rooms[encRi] : undefined;
          let roomUnresolvedCount = 0;
          if (encRoom !== undefined) {
            for (const other of encounters) {
              if (!other.resolved && pointInRoom(other.pos, encRoom)) {
                roomUnresolvedCount++;
              }
            }
          }
          if (isInStairsRoom && roomUnresolvedCount < 2) {
            continue;
          }
          const isSoleShrineGuard =
            encRoom !== undefined &&
            protectedShrineRooms.some((r) => r.id === encRoom.id) &&
            roomUnresolvedCount <= 1;
          if (isSoleShrineGuard) {
            continue;
          }
          const isSoleAqueductChokepoint =
            preserveAqueductChokepoint &&
            tileCode[enc.pos.y * width + enc.pos.x] === 2 &&
            corridorUnresolvedCount <= 1;
          const isNormalOrCorridor =
            encRoom === undefined || encRoom.kind === 'normal';
          const hasRoommate = encRoom !== undefined && roomUnresolvedCount >= 2;
          const isSpawnAdj =
            encRoom !== undefined && spawnAdjacentIds.includes(encRoom.id);

          guardCandidates.push({
            encIndex: idx,
            isElite: enc.tier === 'elite',
            isSoleAqueductChokepoint,
            isNormalOrCorridor,
            hasRoommate,
            isSpawnAdj,
            distToVault: manhattan(enc.pos, candidate.pos),
          });
        }
        if (guardCandidates.length === 0) {
          return null;
        }

        guardCandidates.sort((a, b) => {
          const tierDiff = (a.isElite ? 1 : 0) - (b.isElite ? 1 : 0);
          if (tierDiff !== 0) return tierDiff;
          const chokeDiff =
            (a.isSoleAqueductChokepoint ? 1 : 0) -
            (b.isSoleAqueductChokepoint ? 1 : 0);
          if (chokeDiff !== 0) return chokeDiff;
          const normalDiff =
            (b.isNormalOrCorridor ? 1 : 0) - (a.isNormalOrCorridor ? 1 : 0);
          if (normalDiff !== 0) return normalDiff;
          const mateDiff = (b.hasRoommate ? 1 : 0) - (a.hasRoommate ? 1 : 0);
          if (mateDiff !== 0) return mateDiff;
          const spawnAdjDiff = (a.isSpawnAdj ? 1 : 0) - (b.isSpawnAdj ? 1 : 0);
          if (spawnAdjDiff !== 0) return spawnAdjDiff;
          const distDiff = a.distToVault - b.distToVault;
          if (distDiff !== 0) return distDiff;
          return a.encIndex - b.encIndex;
        });

        const soleOptRoom = findSoleOptRoom(candidate);
        let candRemOpt = 0;
        if (!candidate.hasSanctuary) {
          for (const other of candidates) {
            if (!other.hasSanctuary && other.room.id !== candidate.room.id && other.isStrictlyOptional) {
              candRemOpt++;
            }
          }
        }
        const constOptScore: 0 | 3 | -1 =
          candidate.hasSanctuary || candRemOpt <= 0
            ? 0
            : candRemOpt >= 2
              ? 3
              : -1;

        const blockMultiStairsDoorway = doorwayFallback === 'none';
        const blockSingleStairsDoorway =
          isSingleDoorwayStairsRoom &&
          doorwayFallback !== 'single_stairs_last_resort' &&
          doorwayFallback !== 'single_shrine_last_resort';
        const blockStairsDoorway =
          blockMultiStairsDoorway || blockSingleStairsDoorway;
        const blockMultiShrineDoorway =
          doorwayFallback === 'none' || doorwayFallback === 'stairs_multi';
        const blockSingleShrineDoorway =
          doorwayFallback !== 'single_shrine_last_resort';
        const blockMultiSanctuaryDoorway =
          doorwayFallback === 'none' ||
          doorwayFallback === 'stairs_multi' ||
          doorwayFallback === 'stairs_or_shrine_multi';
        const blockVaultDoorway =
          candidate.realDegree <= 1 ||
          (doorwayFallback !== 'multi_door_non_spawn' &&
            doorwayFallback !== 'single_stairs_last_resort' &&
            doorwayFallback !== 'single_shrine_last_resort');

        // Pre-filter guard-independent candidate tiles inside the exact VAULT_ALERT_RADIUS
        // bounding box into `walkDist >= 4` and `walkDist === 3` buckets (in exact y,x order).
        interface PreFilteredSentinelTile {
          readonly x: number;
          readonly y: number;
          readonly tIdx: number;
          readonly walkDist: number;
          readonly spawnDist: number;
          readonly isCorridor: boolean;
          readonly avoidsSoleOptRoom: number;
          readonly closeRank: 0 | 1;
          readonly distFromIdeal: number;
          readonly tileRank: 0 | 1;
          readonly spatialHash: number;
          readonly playerDist: number;
        }
        const idealWalkDist = tightenVaultGuards ? 4 : 6;
        const tilesW4: PreFilteredSentinelTile[] = [];
        const tilesW3: PreFilteredSentinelTile[] = [];
        const minBoxY = Math.max(1, candidate.pos.y - VAULT_ALERT_RADIUS);
        const maxBoxY = Math.min(height - 2, candidate.pos.y + VAULT_ALERT_RADIUS);
        const minBoxX = Math.max(1, candidate.pos.x - VAULT_ALERT_RADIUS);
        const maxBoxX = Math.min(width - 2, candidate.pos.x + VAULT_ALERT_RADIUS);

        for (let y = minBoxY; y <= maxBoxY; y++) {
          const rowOffset = y * width;
          const dyVault = Math.abs(y - candidate.pos.y);
          for (let x = minBoxX; x <= maxBoxX; x++) {
            if (dyVault + Math.abs(x - candidate.pos.x) > VAULT_ALERT_RADIUS) {
              continue;
            }
            const tIdx = rowOffset + x;
            if (tIdx === candidatePosIdx) {
              continue;
            }
            const walkDist = distFromVault[tIdx] ?? -1;
            if (walkDist < 3 || walkDist > maxVaultAlertWalkDist) {
              continue;
            }
            const safeWalkDist = safeDistFromVault[tIdx] ?? -1;
            if (safeWalkDist < 3 || safeWalkDist > maxVaultAlertWalkDist) {
              continue;
            }
            const tCode = tileCode[tIdx] ?? 0;
            if (compactLastResort === 'behind_wall_corridor') {
              if (tCode !== 2) continue;
            } else if (compactLastResort === 'stairs_room_floor') {
              if (tCode !== 1) continue;
            } else if (tCode !== 1 && tCode !== 2) {
              continue;
            }
            const spawnDist = distFromSpawn[tIdx] ?? -1;
            if (occupied[tIdx] !== 0 || spawnDist < 5) {
              continue;
            }
            const p: Point = { x, y };
            if (compactLastResort === 'stairs_room_floor') {
              if (
                !pointInRoom(p, stairsRoom) ||
                adjToCorridorMask[tIdx] === 1 ||
                manhattan(p, stairsPos) < 2
              ) {
                continue;
              }
            } else if (
              pointInRoom(p, candidate.room) ||
              pointInRoom(p, spawnRoom) ||
              pointInRoom(p, stairsRoom)
            ) {
              continue;
            }
            if (
              sanctuaryList.some((s) => manhattan(p, s.pos) < 3) ||
              sanctuaryRooms.some((r) => pointInRoom(p, r)) ||
              shrines.some((s) => manhattan(p, s.pos) < 2) ||
              protectedShrineRooms.some((r) => pointInRoom(p, r))
            ) {
              continue;
            }
            const isCorridor = tCode === 2;
            if (
              isCorridor &&
              (isOrthogonallyAdjacentToRoom(p, spawnRoom) ||
                (blockVaultDoorway &&
                  isOrthogonallyAdjacentToRoom(p, candidate.room)) ||
                singleDoorwaySanctuaryRooms.some((r) =>
                  isOrthogonallyAdjacentToRoom(p, r),
                ) ||
                (blockMultiSanctuaryDoorway &&
                  sanctuaryRooms.some((r) =>
                    isOrthogonallyAdjacentToRoom(p, r),
                  )) ||
                (blockSingleShrineDoorway &&
                  singleDoorwayShrineRooms.some((r) =>
                    isOrthogonallyAdjacentToRoom(p, r),
                  )) ||
                (blockMultiShrineDoorway &&
                  protectedShrineRooms.some((r) =>
                    isOrthogonallyAdjacentToRoom(p, r),
                  )) ||
                singleDoorwayNormalRooms.some((r) =>
                  isOrthogonallyAdjacentToRoom(p, r),
                ) ||
                (blockStairsDoorway &&
                  isOrthogonallyAdjacentToRoom(p, stairsRoom)))
            ) {
              continue;
            }
            const entry: PreFilteredSentinelTile = {
              x,
              y,
              tIdx,
              walkDist,
              spawnDist,
              isCorridor,
              avoidsSoleOptRoom:
                soleOptRoom !== null && pointInRoom(p, soleOptRoom) ? 1 : 0,
              closeRank:
                tightenVaultGuards && walkDist > VAULT_CLOSE_GUARD_WALK_DIST
                  ? 1
                  : 0,
              distFromIdeal: Math.abs(walkDist - idealWalkDist),
              tileRank: isCorridor ? 1 : 0,
              spatialHash: ((x * 73856093) ^ (y * 19349663)) >>> 0,
              playerDist: Math.abs(x - playerPos.x) + Math.abs(y - playerPos.y),
            };
            if (walkDist >= 4) {
              tilesW4.push(entry);
            } else {
              tilesW3.push(entry);
            }
          }
        }
        if (tilesW4.length === 0 && tilesW3.length === 0) {
          return null;
        }

        // Precompute optional rooms whose surviving loop tiles could cover trap-safety for `candidate`.
        const optLoopTileLists: (readonly LoopTrapCorridorEntry[])[] = [];
        if (profile !== null && !candidate.hasSanctuary) {
          for (const other of candidates) {
            if (
              other.hasSanctuary ||
              other.room.id === candidate.room.id ||
              !other.isStrictlyOptional
            ) {
              continue;
            }
            const surv = getSurvivingLoopTilesForOptionalRoom(other.room);
            if (surv.length > 0) {
              optLoopTileLists.push(surv);
            }
          }
        }

        const allowVisibleOutsideAggro =
          compactLastResort === 'visible_outside_aggro';
        const allowBehindWallWithinAggro =
          compactLastResort === 'behind_wall_corridor';

        let bestRelocation: VaultSentinelRelocation | null = null;
        let bestRelocScore = -1;
        let bestRelocAvoidsSoleOpt = Number.MAX_SAFE_INTEGER;
        let bestRelocClose = 0;
        let bestRelocTrapSafe = 0;
        let bestRelocWalkDist = Number.MAX_SAFE_INTEGER;
        for (const selectedGuard of guardCandidates) {
          const movingEnc = encounters[selectedGuard.encIndex];
          if (movingEnc === undefined) {
            continue;
          }
          const requireCorridorDest = selectedGuard.isSoleAqueductChokepoint;
          if (compactLastResort === 'stairs_room_floor' && requireCorridorDest) {
            continue;
          }

          // O(1) trap-safe precomputation for `(candidate, selectedGuard.encIndex)`:
          // find surviving loop tiles that pass all destination-independent checks;
          // if >= 2 tiles are Manhattan >= 3 apart (or >= 6 distinct tiles exist),
          // NO single destination `p` can cover all of them with its Manhattan<=1 cross!
          let trapSafeAlwaysTrue = profile === null;
          let trapSafeAlwaysFalse = profile !== null && (candidate.hasSanctuary || optLoopTileLists.length === 0);
          const smallValidLoopTiles: LoopTrapCorridorEntry[] = [];
          if (!trapSafeAlwaysTrue && !trapSafeAlwaysFalse) {
            const singleFreedIdx = movingEnc.pos.y * width + movingEnc.pos.x;
            for (const surv of optLoopTileLists) {
              for (const tileEntry of surv) {
                if (isOrthogonallyAdjacentToRoom(tileEntry.pos, candidate.room)) {
                  continue;
                }
                if (occupied[tileEntry.idx] !== 0 && tileEntry.idx !== singleFreedIdx) {
                  continue;
                }
                let nearFixedEnc = false;
                for (let ei = 0; ei < encounters.length; ei++) {
                  if (ei === selectedGuard.encIndex) continue;
                  const enc = encounters[ei];
                  if (enc === undefined || enc.resolved) continue;
                  if (manhattan(tileEntry.pos, enc.pos) < 2) {
                    nearFixedEnc = true;
                    break;
                  }
                }
                if (nearFixedEnc) {
                  continue;
                }
                let dup = false;
                for (const prev of smallValidLoopTiles) {
                  if (prev.idx === tileEntry.idx) {
                    dup = true;
                    break;
                  }
                  if (manhattan(prev.pos, tileEntry.pos) >= 3) {
                    trapSafeAlwaysTrue = true;
                    break;
                  }
                }
                if (trapSafeAlwaysTrue) break;
                if (!dup) {
                  smallValidLoopTiles.push(tileEntry);
                  if (smallValidLoopTiles.length >= 6) {
                    trapSafeAlwaysTrue = true;
                    break;
                  }
                }
              }
              if (trapSafeAlwaysTrue) break;
            }
            if (!trapSafeAlwaysTrue && smallValidLoopTiles.length === 0) {
              trapSafeAlwaysFalse = true;
            }
          }

          const preferRoomBeforeDist =
            movingEnc.tier === 'elite' && !requireCorridorDest;
          const movingAggro = movingEnc.aggroRadius;

          const scanSentinelBucket = (
            bucket: readonly PreFilteredSentinelTile[],
          ):
            | {
                readonly dest: Point;
                readonly score: 0 | 1 | 2 | 3;
                readonly avoidsSoleOptRoom: number;
                readonly closeRank: 0 | 1;
                readonly trapSafeRank: 0 | 1;
                readonly walkDist: number;
              }
            | undefined => {
            let bestDestTile: PreFilteredSentinelTile | undefined;
            let bestOptScore: 0 | 1 | 2 | 3 = 0;
            let bestAvoidsSoleOptRoom = Number.MAX_SAFE_INTEGER;
            let bestCloseRank: 0 | 1 = 1;
            let bestTrapSafeRank: 0 | 1 = 1;
            let bestPrimaryRank = Number.MAX_SAFE_INTEGER;
            let bestSecondaryRank = Number.MAX_SAFE_INTEGER;
            let bestSpawnDist = -1;
            let bestSpatialHash = Number.MAX_SAFE_INTEGER;
            let bestWalkDist = Number.MAX_SAFE_INTEGER;

            for (let bi = 0; bi < bucket.length; bi++) {
              const candTile = bucket[bi];
              if (candTile === undefined) continue;
              if (requireCorridorDest && !candTile.isCorridor) {
                continue;
              }
              if (
                (!allowVisibleOutsideAggro &&
                  isTurn0VisibleForAggro(candTile.tIdx, movingAggro)) ||
                (!allowBehindWallWithinAggro && candTile.playerDist <= movingAggro)
              ) {
                continue;
              }

              let spaced = true;
              for (let j = 0; j < encounters.length; j++) {
                if (j === selectedGuard.encIndex) continue;
                const other = encounters[j];
                if (other === undefined) continue;
                const minOtherDist =
                  compactLastResort === 'stairs_room_floor' && other.tier !== 'boss'
                    ? 2
                    : 3;
                if (
                  Math.abs(candTile.x - other.pos.x) +
                    Math.abs(candTile.y - other.pos.y) <
                  minOtherDist
                ) {
                  spaced = false;
                  break;
                }
              }
              if (!spaced) {
                continue;
              }

              const optScore: 0 | 1 | 2 | 3 =
                constOptScore !== -1
                  ? constOptScore
                  : postVaultOptionalScore(candidate, {
                      encIndex: selectedGuard.encIndex,
                      dest: { x: candTile.x, y: candTile.y },
                      walkDist: candTile.walkDist,
                    });
              let trapSafeRank: 0 | 1;
              if (trapSafeAlwaysTrue) {
                trapSafeRank = 0;
              } else if (trapSafeAlwaysFalse) {
                trapSafeRank = 1;
              } else {
                let anyLoopSafe = false;
                for (let li = 0; li < smallValidLoopTiles.length; li++) {
                  const lt = smallValidLoopTiles[li];
                  if (
                    lt !== undefined &&
                    lt.idx !== candTile.tIdx &&
                    Math.abs(lt.pos.x - candTile.x) +
                      Math.abs(lt.pos.y - candTile.y) >=
                      2
                  ) {
                    anyLoopSafe = true;
                    break;
                  }
                }
                trapSafeRank = anyLoopSafe ? 0 : 1;
              }
              const avoidsSoleOptRoom = candTile.avoidsSoleOptRoom;
              const closeRank = candTile.closeRank;
              const distFromIdeal = candTile.distFromIdeal;
              const tileRank = candTile.tileRank;
              const spawnDist = candTile.spawnDist;
              const spatialHash = candTile.spatialHash;
              let isBetterDest = bestDestTile === undefined;
              if (!isBetterDest) {
                if (optScore !== bestOptScore) {
                  isBetterDest = optScore > bestOptScore;
                } else if (avoidsSoleOptRoom !== bestAvoidsSoleOptRoom) {
                  isBetterDest = avoidsSoleOptRoom < bestAvoidsSoleOptRoom;
                } else if (closeRank !== bestCloseRank) {
                  isBetterDest = closeRank < bestCloseRank;
                } else if (trapSafeRank !== bestTrapSafeRank) {
                  isBetterDest = trapSafeRank < bestTrapSafeRank;
                } else {
                  isBetterDest = isBetterVaultSentinelDest(
                    optScore,
                    avoidsSoleOptRoom,
                    distFromIdeal,
                    tileRank,
                    spawnDist,
                    spatialHash,
                    bestOptScore,
                    bestAvoidsSoleOptRoom,
                    bestPrimaryRank,
                    bestSecondaryRank,
                    bestSpawnDist,
                    bestSpatialHash,
                    preferRoomBeforeDist,
                  );
                }
              }
              if (isBetterDest) {
                bestOptScore = optScore;
                bestAvoidsSoleOptRoom = avoidsSoleOptRoom;
                bestCloseRank = closeRank;
                bestTrapSafeRank = trapSafeRank;
                bestPrimaryRank = preferRoomBeforeDist ? tileRank : distFromIdeal;
                bestSecondaryRank = preferRoomBeforeDist ? distFromIdeal : tileRank;
                bestSpawnDist = spawnDist;
                bestSpatialHash = spatialHash;
                bestWalkDist = candTile.walkDist;
                bestDestTile = candTile;
              }
            }

            return bestDestTile !== undefined
              ? {
                  dest: { x: bestDestTile.x, y: bestDestTile.y },
                  score: bestOptScore,
                  avoidsSoleOptRoom: bestAvoidsSoleOptRoom,
                  closeRank: bestCloseRank,
                  trapSafeRank: bestTrapSafeRank,
                  walkDist: bestWalkDist,
                }
              : undefined;
          };

          let chosenDest = scanSentinelBucket(tilesW4);
          if (
            tilesW3.length > 0 &&
            (chosenDest === undefined ||
              chosenDest.score < 3 ||
              chosenDest.avoidsSoleOptRoom > 0 ||
              chosenDest.closeRank > 0 ||
              chosenDest.trapSafeRank > 0)
          ) {
            const d3 = scanSentinelBucket(tilesW3);
            if (
              d3 !== undefined &&
              (chosenDest === undefined ||
                d3.score > chosenDest.score ||
                (d3.score === chosenDest.score &&
                  (d3.avoidsSoleOptRoom < chosenDest.avoidsSoleOptRoom ||
                    (d3.avoidsSoleOptRoom === chosenDest.avoidsSoleOptRoom &&
                      (d3.closeRank < chosenDest.closeRank ||
                        (d3.closeRank === chosenDest.closeRank &&
                          d3.trapSafeRank < chosenDest.trapSafeRank))))))
            ) {
              chosenDest = d3;
            }
          }
          if (chosenDest !== undefined) {
            const candidateRelocation: VaultSentinelRelocation = {
              encIndex: selectedGuard.encIndex,
              dest: chosenDest.dest,
              walkDist: chosenDest.walkDist,
            };
            const candClose =
              tightenVaultGuards &&
              chosenDest.walkDist <= VAULT_CLOSE_GUARD_WALK_DIST
                ? 1
                : 0;
            const candTrapSafe = chosenDest.trapSafeRank === 0 ? 1 : 0;
            if (
              chosenDest.score === 3 &&
              chosenDest.avoidsSoleOptRoom === 0 &&
              (!tightenVaultGuards || candClose === 1) &&
              candTrapSafe === 1
            ) {
              return candidateRelocation;
            }
            if (
              chosenDest.score > bestRelocScore ||
              (chosenDest.score === bestRelocScore &&
                (chosenDest.avoidsSoleOptRoom < bestRelocAvoidsSoleOpt ||
                  (chosenDest.avoidsSoleOptRoom === bestRelocAvoidsSoleOpt &&
                    ((tightenVaultGuards && candClose !== bestRelocClose
                      ? candClose > bestRelocClose
                      : candTrapSafe !== bestRelocTrapSafe
                        ? candTrapSafe > bestRelocTrapSafe
                        : tightenVaultGuards &&
                          chosenDest.walkDist < bestRelocWalkDist)))))
            ) {
              bestRelocScore = chosenDest.score;
              bestRelocAvoidsSoleOpt = chosenDest.avoidsSoleOptRoom;
              bestRelocClose = candClose;
              bestRelocTrapSafe = candTrapSafe;
              bestRelocWalkDist = chosenDest.walkDist;
              bestRelocation = candidateRelocation;
            }
          }
        }

        return bestRelocation;
      };

      // Select the highest-priority candidate (within the top sanctuary-avoidance,
      // encounter-spacing, and non-doorway safety tier) that either already has an
      // external nearby guard or can relocate a patrol sentinel while maximizing
      // (flankability, downstream optional-chamber preservation score, sole-optional
      // avoidance); fall back to `candidates[0]` (preferring highest optional
      // preservation in the top tier) if none is guardable to preserve 100% vault placement.
      const selectBestGuardable = (
        doorwayFallback: CorridorDoorwayFallback,
        allowExistingGuard: boolean,
        allowEliteSentinel = false,
        allowStairsRoommate = false,
        candidatePool: readonly VaultCandidate[] = candidates,
        compactLastResort: CompactVaultSentinelFallback = 'none',
      ): {
        readonly candidate: VaultCandidate;
        readonly relocation: VaultSentinelRelocation | null;
      } | null => {
        let best: {
          readonly candidate: VaultCandidate;
          readonly relocation: VaultSentinelRelocation | null;
          readonly preservesFlank: boolean;
          readonly optScore: 0 | 1 | 2 | 3;
          readonly avoidsSoleOpt: boolean;
          readonly guardRank: 0 | 1;
          readonly preservesTrapSafeOpt: boolean;
        } | null = null;
        for (const candidate of candidatePool) {
          if (
            (candidate.hasSanctuary && !firstCandidate.hasSanctuary) ||
            (!candidate.safeFromEnc && firstCandidate.safeFromEnc) ||
            (!candidate.nonDoorway && firstCandidate.nonDoorway)
          ) {
            break;
          }
          const hasExisting = allowExistingGuard && candidate.hasExternalNearbyGuard;
          let relocation = hasExisting
            ? null
            : findVaultSentinelRelocation(
                candidate,
                doorwayFallback,
                allowEliteSentinel,
                allowStairsRoommate,
                compactLastResort,
              );
          if (!hasExisting && relocation === null) {
            continue;
          }
          const preservesFlank =
            candidate.realDegree >= 2 || firstCandidate.realDegree < 2;
          let optScore = postVaultOptionalScore(candidate, relocation);
          let preservesTrapSafeOpt = postVaultPreservesTrapSafeOpt(
            candidate,
            relocation !== null ? relocation.encIndex : -1,
            relocation !== null ? relocation.dest : null,
          );
          const soleOptRoom = findSoleOptRoom(candidate);
          // Even when an external nearby guard already exists, probe whether relocating
          // a common encounter strictly improves downstream optional-chamber preservation
          // (optScore < 3 -> 3) OR tightens a distant external guard (> 5 walk steps)
          // on a multi-doorway Vault with no in-room guard to walkDist <= 5 without
          // degrading optional-chamber preservation. Zero extra RNG & zero toggle drift.
          const needsTighterGuard =
            tightenVaultGuards &&
            hasExisting &&
            candidate.realDegree >= 2 &&
            !candidate.hasEncounter &&
            candidate.minExternalGuardWalkDist > VAULT_CLOSE_GUARD_WALK_DIST;
          if (
            (hasExisting && optScore < 3 && soleOptRoom !== null) ||
            (hasExisting && !preservesTrapSafeOpt) ||
            needsTighterGuard
          ) {
            const upgradeReloc = findVaultSentinelRelocation(
              candidate,
              doorwayFallback,
              allowEliteSentinel,
              allowStairsRoommate,
              compactLastResort,
            );
            if (upgradeReloc !== null) {
              const upgradeScore = postVaultOptionalScore(
                candidate,
                upgradeReloc,
              );
              const upgradeAvoidsSoleOpt =
                soleOptRoom === null || !pointInRoom(upgradeReloc.dest, soleOptRoom);
              const upgradeTrapSafe = postVaultPreservesTrapSafeOpt(
                candidate,
                upgradeReloc.encIndex,
                upgradeReloc.dest,
              );
              const improvesOpt =
                soleOptRoom !== null &&
                upgradeScore > optScore &&
                upgradeAvoidsSoleOpt;
              const tightensGuard =
                needsTighterGuard &&
                upgradeReloc.walkDist <= VAULT_CLOSE_GUARD_WALK_DIST &&
                upgradeScore >= optScore &&
                upgradeAvoidsSoleOpt;
              const improvesTrapSafe =
                !preservesTrapSafeOpt &&
                upgradeTrapSafe &&
                upgradeScore >= optScore &&
                upgradeAvoidsSoleOpt;
              if (improvesOpt || tightensGuard || improvesTrapSafe) {
                relocation = upgradeReloc;
                optScore = upgradeScore;
                preservesTrapSafeOpt = upgradeTrapSafe;
              }
            }
          }
          const avoidsSoleOpt =
            relocation === null ||
            soleOptRoom === null ||
            !pointInRoom(relocation.dest, soleOptRoom);
          const effectiveExtWalkDist = computeEffectiveExternalGuardWalkDist(
            candidate.externalGuards,
            relocation,
          );
          const guardRank: 0 | 1 = !tightenVaultGuards
            ? 1
            : candidate.hasEncounter ||
                candidate.realDegree <= 1 ||
                effectiveExtWalkDist <= VAULT_CLOSE_GUARD_WALK_DIST
              ? 1
              : 0;
          if (
            preservesFlank &&
            optScore === 3 &&
            avoidsSoleOpt &&
            guardRank === 1 &&
            preservesTrapSafeOpt
          ) {
            return { candidate, relocation };
          }
          if (
            best === null ||
            (preservesFlank && !best.preservesFlank) ||
            (preservesFlank === best.preservesFlank &&
              (optScore > best.optScore ||
                (optScore === best.optScore &&
                  ((avoidsSoleOpt && !best.avoidsSoleOpt) ||
                    (avoidsSoleOpt === best.avoidsSoleOpt &&
                      (guardRank > best.guardRank ||
                        (guardRank === best.guardRank &&
                          preservesTrapSafeOpt &&
                          !best.preservesTrapSafeOpt)))))))
          ) {
            best = {
              candidate,
              relocation,
              preservesFlank,
              optScore,
              avoidsSoleOpt,
              guardRank,
              preservesTrapSafeOpt,
            };
          }
        }
        return best !== null
          ? { candidate: best.candidate, relocation: best.relocation }
          : null;
      };

      type GuardableSelection = {
        readonly candidate: VaultCandidate;
        readonly relocation: VaultSentinelRelocation | null;
      };
      const multiDoorFallbacks: readonly CorridorDoorwayFallback[] = [
        'stairs_multi',
        'stairs_or_shrine_multi',
        'stairs_or_sanctuary_multi',
        'multi_door_non_spawn',
      ];
      const singleDoorLastResortFallbacks: readonly CorridorDoorwayFallback[] = [
        'single_stairs_last_resort',
        'single_shrine_last_resort',
      ];
      const sentinelPasses: readonly (readonly [boolean, boolean])[] = [
        [false, false],
        [false, true],
        [true, false],
        [true, true],
      ];

      // 1. Primary pass (all map sizes): existing external guard or non-stairs
      //    'common' sentinel with full doorway protection.
      let guardedSelection: GuardableSelection | null = selectBestGuardable('none', true);

      // 2. Strict-doorway secondary sentinel pools (Audit 5e7c7b42 #5 + Audit 6abb5136 #1):
      //    when no non-stairs 'common' sentinel fits (e.g. 4-encounter Boss floors with
      //    2 shrines and a common add sharing the Boss Hall), try safe non-boss roommates
      //    in stairsRoom (leaving stairsRoom guarded) and non-sole-shrine 'elite'
      //    sentinels while still preserving 100% doorway protection on all map sizes.
      if (guardedSelection === null) {
        guardedSelection = selectBestGuardable('none', false, false, true);
      }
      if (guardedSelection === null) {
        guardedSelection = selectBestGuardable('none', false, true, false);
      }
      if (guardedSelection === null) {
        guardedSelection = selectBestGuardable('none', false, true, true);
      }

      const compactMap = width <= 24 && height <= 18;

      // 2.5. Non-compact in-room-guarded safe vault preference (before doorway relaxation):
      //      on non-compact maps (`width > 24 || height > 18`), when strict-doorway external
      //      sentinel passes (Tiers 1-2) find no tile, check whether any top-tier safe
      //      candidate ALREADY has an in-room encounter (`candidate.hasEncounter === true`).
      //      Scanning past `realDegree < 2` via `isBetterUnguardedVaultFallback` keeps the
      //      Vault 100% guarded with zero corridor doorway violations while preserving
      //      `(score > 0) > preservesFlank > score`. Never commit a `bestInRoomScore === 0`
      //      candidate (which steals the sole strictly-optional side chamber `O`) when any
      //      top-tier candidate preserves `O` (`anyTopTierPreservesOpt`), letting Tier 3 /
      //      Tier 5 preserve `O` instead.
      if (guardedSelection === null && !compactMap) {
        let bestInRoom: VaultCandidate | null = null;
        let bestInRoomScore: 0 | 1 | 2 | 3 = 0;
        let bestInRoomPreservesFlank = false;
        let anyTopTierPreservesOpt = false;
        for (const candidate of candidates) {
          if (
            (candidate.hasSanctuary && !firstCandidate.hasSanctuary) ||
            (!candidate.safeFromEnc && firstCandidate.safeFromEnc) ||
            (!candidate.nonDoorway && firstCandidate.nonDoorway)
          ) {
            break;
          }
          const score = postVaultOptionalScore(candidate, null);
          if (score > 0) {
            anyTopTierPreservesOpt = true;
          }
          if (!candidate.hasEncounter) {
            continue;
          }
          const preservesFlank =
            candidate.realDegree >= 2 || firstCandidate.realDegree < 2;
          if (
            bestInRoom === null ||
            isBetterUnguardedVaultFallback(
              score,
              true,
              bestInRoomScore,
              true,
              preservesFlank,
              bestInRoomPreservesFlank,
            )
          ) {
            bestInRoom = candidate;
            bestInRoomScore = score;
            bestInRoomPreservesFlank = preservesFlank;
            if (bestInRoomScore === 3 && bestInRoomPreservesFlank) {
              break;
            }
          }
        }
        if (
          bestInRoom !== null &&
          (bestInRoomScore > 0 || !anyTopTierPreservesOpt)
        ) {
          guardedSelection = { candidate: bestInRoom, relocation: null };
        }
      }

      // 3. Multi-doorway (>= 2 doorways) corridor relaxation (all map sizes):
      //    when tight corridors leave zero non-doorway external sentinel tiles across
      //    all top-tier candidates (including compact <= 24x18 and medium 28x20/28x22/32x22
      //    Boss maps), relax multi-doorway protection in strict severity order
      //    (multi-door stairs -> shrine -> sanctuary -> vault) while NEVER touching
      //    spawn or ANY single-doorway room.
      if (guardedSelection === null) {
        for (const [allowElite, allowStairsMate] of sentinelPasses) {
          for (const fallbackMode of multiDoorFallbacks) {
            guardedSelection = selectBestGuardable(
              fallbackMode,
              false,
              allowElite,
              allowStairsMate,
            );
            if (guardedSelection !== null) {
              break;
            }
          }
          if (guardedSelection !== null) {
            break;
          }
        }
      }

      // 4. Compact-map absolute last resort (width <= 24 && height <= 18 ONLY):
      //    allow single-doorway stairs or shrine corridor tile (never spawn,
      //    single-door sanctuary, or single-door vault).
      if (guardedSelection === null && compactMap) {
        for (const [allowElite, allowStairsMate] of sentinelPasses) {
          for (const fallbackMode of singleDoorLastResortFallbacks) {
            guardedSelection = selectBestGuardable(
              fallbackMode,
              false,
              allowElite,
              allowStairsMate,
            );
            if (guardedSelection !== null) {
              break;
            }
          }
          if (guardedSelection !== null) {
            break;
          }
        }
      }

      // 4.5. Alternate interior-tile guardability rescue (runs ONLY when Tiers 1..4 all
      //      failed AND no top-tier candidate already has an in-room encounter, i.e. the
      //      default center-closest tile would otherwise emit a truly unguarded freebie
      //      Vault): scan other free interior tiles in top-tier candidate rooms that
      //      preserve `(safeFromEnc, nonDoorway)` ordered closest-to-center first, and
      //      re-run the exact same guardability cascade (zero extra RNG, zero toggle drift).
      if (guardedSelection === null) {
        let anyTopTierHasInRoomGuard = false;
        const topTierCandidates: VaultCandidate[] = [];
        for (const candidate of candidates) {
          if (
            (candidate.hasSanctuary && !firstCandidate.hasSanctuary) ||
            (!candidate.safeFromEnc && firstCandidate.safeFromEnc) ||
            (!candidate.nonDoorway && firstCandidate.nonDoorway)
          ) {
            break;
          }
          topTierCandidates.push(candidate);
          if (candidate.hasEncounter) {
            anyTopTierHasInRoomGuard = true;
          }
        }

        if (!anyTopTierHasInRoomGuard) {
          const altCandidates: VaultCandidate[] = [];
          for (const baseCand of topTierCandidates) {
            const room = baseCand.room;
            const altTiles: {
              readonly pos: Point;
              readonly safeFromEnc: boolean;
              readonly nonDoorway: boolean;
              readonly centerDist: number;
              readonly encDist: number;
            }[] = [];
            for (let y = room.y; y < room.y + room.height; y += 1) {
              for (let x = room.x; x < room.x + room.width; x += 1) {
                if (x === baseCand.pos.x && y === baseCand.pos.y) {
                  continue;
                }
                const p: Point = { x, y };
                if (!isFreeVaultTile(p)) {
                  continue;
                }
                const encDist = minEncounterManhattan(p);
                const safeFromEnc = encDist >= 2;
                const nonDoorway = !isAdjacentToCorridor(p);
                if (
                  (firstCandidate.safeFromEnc && !safeFromEnc) ||
                  (firstCandidate.nonDoorway && !nonDoorway)
                ) {
                  continue;
                }
                altTiles.push({
                  pos: p,
                  safeFromEnc,
                  nonDoorway,
                  centerDist: manhattan(p, room.center),
                  encDist,
                });
              }
            }
            altTiles.sort((a, b) =>
              a.centerDist !== b.centerDist
                ? a.centerDist - b.centerDist
                : a.encDist !== b.encDist
                  ? b.encDist - a.encDist
                  : a.pos.y !== b.pos.y
                    ? a.pos.y - b.pos.y
                    : a.pos.x - b.pos.x,
            );

            for (const alt of altTiles) {
              const p = alt.pos;
              const manhattanExt = collectManhattanExternalVaultGuards(
                encounters,
                room,
                p,
                VAULT_ALERT_RADIUS,
                profile !== null,
              );
              const altExternalGuards: { readonly encIndex: number; readonly walkDist: number }[] =
                [];
              let hasExtGuard = false;
              let minAltExtWalkDist = Number.MAX_SAFE_INTEGER;
              let cachedDistFromAlt: Int32Array | null = null;
              let cachedSafeDistFromAlt: Int32Array | null = null;
              if (manhattanExt.length > 0) {
                const distFromAlt = computeGridDistances(
                  tiles,
                  width,
                  height,
                  p,
                  maxVaultAlertWalkDist,
                  tileCode,
                );
                cachedDistFromAlt = distFromAlt;
                const safeDistFromAlt = computeGridDistances(
                  tiles,
                  width,
                  height,
                  p,
                  maxVaultAlertWalkDist,
                  tileCode,
                  vaultStaticPoiMask,
                );
                cachedSafeDistFromAlt = safeDistFromAlt;
                for (const entry of manhattanExt) {
                  const eIdx = entry.enc.pos.y * width + entry.enc.pos.x;
                  const walkDist = distFromAlt[eIdx] ?? -1;
                  const safeWalkDist = safeDistFromAlt[eIdx] ?? -1;
                  if (
                    walkDist >= 0 &&
                    walkDist <= maxVaultAlertWalkDist &&
                    safeWalkDist >= 0 &&
                    safeWalkDist <= maxVaultAlertWalkDist
                  ) {
                    hasExtGuard = true;
                    altExternalGuards.push({ encIndex: entry.encIndex, walkDist });
                    if (walkDist < minAltExtWalkDist) {
                      minAltExtWalkDist = walkDist;
                    }
                  }
                }
              }
              const altEval = evaluateInRoomVaultGuard(
                room,
                p,
                cachedSafeDistFromAlt,
              );
              const altHasEncounter = altEval.guarded;
              cachedSafeDistFromAlt = altEval.safeDist;
              altCandidates.push({
                ...baseCand,
                pos: p,
                centerFree: p.x === room.center.x && p.y === room.center.y,
                safeFromEnc: alt.safeFromEnc,
                nonDoorway: alt.nonDoorway,
                hasEncounter: altHasEncounter,
                hasExternalNearbyGuard: hasExtGuard,
                minExternalGuardWalkDist: minAltExtWalkDist,
                externalGuards: altExternalGuards,
                cachedDistFromVault: cachedDistFromAlt,
                cachedSafeDistFromVault: cachedSafeDistFromAlt,
              });
            }
          }

          if (altCandidates.length > 0) {
            guardedSelection = selectBestGuardable('none', true, false, false, altCandidates);
            if (guardedSelection === null) {
              guardedSelection = selectBestGuardable('none', false, false, true, altCandidates);
            }
            if (guardedSelection === null) {
              guardedSelection = selectBestGuardable('none', false, true, false, altCandidates);
            }
            if (guardedSelection === null) {
              guardedSelection = selectBestGuardable('none', false, true, true, altCandidates);
            }
            if (guardedSelection === null) {
              for (const [allowElite, allowStairsMate] of sentinelPasses) {
                for (const fallbackMode of multiDoorFallbacks) {
                  guardedSelection = selectBestGuardable(
                    fallbackMode,
                    false,
                    allowElite,
                    allowStairsMate,
                    altCandidates,
                  );
                  if (guardedSelection !== null) {
                    break;
                  }
                }
                if (guardedSelection !== null) {
                  break;
                }
              }
            }
            if (guardedSelection === null && compactMap) {
              for (const [allowElite, allowStairsMate] of sentinelPasses) {
                for (const fallbackMode of singleDoorLastResortFallbacks) {
                  guardedSelection = selectBestGuardable(
                    fallbackMode,
                    false,
                    allowElite,
                    allowStairsMate,
                    altCandidates,
                  );
                  if (guardedSelection !== null) {
                    break;
                  }
                }
                if (guardedSelection !== null) {
                  break;
                }
              }
            }
          }

          // 4.55. Profiled non-ambush guardability rescue (runs ONLY when Tiers 1..4.5 all
          //       failed and no top-tier candidate already has an in-room encounter; zero
          //       legacy useFloorProfile: false drift, zero extra RNG, zero Boss Hall wilds):
          //       (a) Allow Turn-0-visible tiles strictly outside aggroRadius (`manhattan >
          //           movingEnc.aggroRadius && spawnDist >= 5`, zero Turn-1 aggro) under the
          //           exact non-single-doorway severity cascade ('none' -> multiDoorFallbacks).
          //       (b) On non-compact profiled maps, if still unguarded, allow Turn-0-invisible
          //           behind-wall corridor tiles (`!isTurn0VisibleForAggro && spawnDist >= 5`)
          //           under the same non-single-doorway cascade (never Boss Hall).
          if (guardedSelection === null && profile !== null) {
            const rescuePools: readonly (readonly VaultCandidate[])[] =
              altCandidates.length > 0 ? [candidates, altCandidates] : [candidates];
            const nonSingleDoorModes: readonly CorridorDoorwayFallback[] = [
              'none',
              ...multiDoorFallbacks,
            ];
            for (const fallbackMode of nonSingleDoorModes) {
              for (const pool of rescuePools) {
                for (const [allowElite, allowStairsMate] of sentinelPasses) {
                  guardedSelection = selectBestGuardable(
                    fallbackMode,
                    false,
                    allowElite,
                    allowStairsMate,
                    pool,
                    'visible_outside_aggro',
                  );
                  if (guardedSelection !== null) {
                    break;
                  }
                }
                if (guardedSelection !== null) {
                  break;
                }
              }
              if (guardedSelection !== null) {
                break;
              }
            }
            if (guardedSelection === null && !compactMap) {
              for (const fallbackMode of nonSingleDoorModes) {
                for (const pool of rescuePools) {
                  for (const [allowElite, allowStairsMate] of sentinelPasses) {
                    guardedSelection = selectBestGuardable(
                      fallbackMode,
                      false,
                      allowElite,
                      allowStairsMate,
                      pool,
                      'behind_wall_corridor',
                    );
                    if (guardedSelection !== null) {
                      break;
                    }
                  }
                  if (guardedSelection !== null) {
                    break;
                  }
                }
                if (guardedSelection !== null) {
                  break;
                }
              }
            }
          }

          // 4.6. Compact-map last-resort guardability rescue (width <= 24 && height <= 18 ONLY):
          //      runs ONLY when Tiers 1..4.5 all failed and no top-tier candidate already has an
          //      in-room encounter.
          //      (a) Allow Turn-0-invisible behind-wall corridor tiles (`visible[tIdx] !== true &&
          //          spawnDist >= 5`) even when `manhattan(p, playerPos) <= movingEnc.aggroRadius`
          //          (matching Step 8/9.5/9.6 Turn-0 safety; strict doorway severity cascade).
          //      (b) If still unguarded, allow non-boss sentinel placement on non-doorway
          //          `stairsRoom` floor tiles (`manhattan(p, stairsPos) >= 2 && manhattan(p, boss) >= 3 &&
          //          visible[tIdx] !== true && manhattan(p, playerPos) > movingEnc.aggroRadius`,
          //          unoccupied and not adjacent to other encounters).
          if (guardedSelection === null && compactMap) {
            const compactCandidatePools: readonly (readonly VaultCandidate[])[] =
              altCandidates.length > 0 ? [candidates, altCandidates] : [candidates];
            const behindWallDoorwayModes: readonly CorridorDoorwayFallback[] = [
              'none',
              ...multiDoorFallbacks,
              ...singleDoorLastResortFallbacks,
            ];
            for (const fallbackMode of behindWallDoorwayModes) {
              for (const pool of compactCandidatePools) {
                for (const [allowElite, allowStairsMate] of sentinelPasses) {
                  guardedSelection = selectBestGuardable(
                    fallbackMode,
                    false,
                    allowElite,
                    allowStairsMate,
                    pool,
                    'behind_wall_corridor',
                  );
                  if (guardedSelection !== null) {
                    break;
                  }
                }
                if (guardedSelection !== null) {
                  break;
                }
              }
              if (guardedSelection !== null) {
                break;
              }
            }
            if (guardedSelection === null) {
              for (const pool of compactCandidatePools) {
                for (const [allowElite, allowStairsMate] of sentinelPasses) {
                  guardedSelection = selectBestGuardable(
                    'none',
                    false,
                    allowElite,
                    allowStairsMate,
                    pool,
                    'stairs_room_floor',
                  );
                  if (guardedSelection !== null) {
                    break;
                  }
                }
                if (guardedSelection !== null) {
                  break;
                }
              }
            }
          }
        }
      }

      let chosen: VaultCandidate = firstCandidate;
      let chosenRelocation: VaultSentinelRelocation | null = null;
      let vaultAlertRadius = VAULT_ALERT_RADIUS;
      if (guardedSelection !== null) {
        chosen = guardedSelection.candidate;
        chosenRelocation = guardedSelection.relocation;
      } else {
        let bestUnguarded: VaultCandidate = firstCandidate;
        let bestUnguardedScore = postVaultOptionalScore(firstCandidate, null);
        let bestUnguardedHasEnc = firstCandidate.hasEncounter;
        let bestUnguardedPreservesFlank = true;
        if (
          !(
            bestUnguardedScore === 3 &&
            bestUnguardedHasEnc &&
            bestUnguardedPreservesFlank
          )
        ) {
          for (let ci = 1; ci < candidates.length; ci++) {
            const candidate = candidates[ci];
            if (
              candidate === undefined ||
              (candidate.hasSanctuary && !firstCandidate.hasSanctuary) ||
              (!candidate.safeFromEnc && firstCandidate.safeFromEnc) ||
              (!candidate.nonDoorway && firstCandidate.nonDoorway)
            ) {
              break;
            }
            const score = postVaultOptionalScore(candidate, null);
            const preservesFlank =
              candidate.realDegree >= 2 || firstCandidate.realDegree < 2;
            if (
              isBetterUnguardedVaultFallback(
                score,
                candidate.hasEncounter,
                bestUnguardedScore,
                bestUnguardedHasEnc,
                preservesFlank,
                bestUnguardedPreservesFlank,
              )
            ) {
              bestUnguarded = candidate;
              bestUnguardedScore = score;
              bestUnguardedHasEnc = candidate.hasEncounter;
              bestUnguardedPreservesFlank = preservesFlank;
              if (
                bestUnguardedScore === 3 &&
                bestUnguardedHasEnc &&
                bestUnguardedPreservesFlank
              ) {
                break;
              }
            }
          }
        }
        chosen = bestUnguarded;

        // Unguarded fallback (profiled & legacy, Audit d892 #4 + R1 P1-1/P1-2/P1-3 + Audit 4.12 [P2]):
        // when ALL legal non-Boss-Hall, non-doorway guard tiers returned null and
        // `bestUnguarded` has 0 alertable in-room or default-radius sentinels, expand this
        // VaultNode's `alertRadius` to the minimum integer >= VAULT_ALERT_RADIUS such that
        // `alertEncountersNear` wakes at least 1 unresolved idle non-boss encounter on the
        // floor (`2 <= manhattan <= r` AND obstacle-safe `walkDist <= r + VAULT_ALERT_WALK_SLACK`),
        // bounded by `MAX_VAULT_ALERT_RADIUS`. Zero extra RNG, zero tile mutation, zero Boss
        // Hall wilds, zero doorway Vaults, zero perf-r4 327/327 drift; Steps 9.5/9.6
        // `buildVaultGuardContexts` already read `vault.alertRadius` dynamically.
        if (!chosen.hasEncounter && !chosen.hasExternalNearbyGuard) {
          const distFromChosen = computeGridDistances(
            tiles,
            width,
            height,
            chosen.pos,
            Number.POSITIVE_INFINITY,
            tileCode,
            vaultStaticPoiMask,
          );
          vaultAlertRadius = computeExpandedUnguardedVaultAlertRadius(
            encounters,
            chosen.pos,
            distFromChosen,
            width,
            VAULT_ALERT_RADIUS,
            MAX_VAULT_ALERT_RADIUS,
            VAULT_ALERT_WALK_SLACK,
          );
        }
      }

      // Compact profiled doorway-threshold & point-blank rescue (Audit 6b89 #2 + c115 #1 + 4.4 + 4.6 + 4.14):
      // on compact maps (`width <= 24 && height <= 18`) under floor profiles:
      // 1) strictly prefer an unoccupied non-doorway interior floor tile inside
      //    `chosen.room` over a corridor-adjacent doorway tile whenever one exists
      //    without regressing `safeFromEnc: true -> false`;
      // 2) whenever the chosen interior Vault tile has `manhattan < 2` to an in-room
      //    non-boss encounter, deterministically nudge conflicting in-room non-boss
      //    encounters to free Turn-0-safe tiles within `chosen.room` at `manhattan >= 2`
      //    (also keeping `manhattan >= 3` to sanctuaries, `>= 2` to shrines, and ranking
      //    tiles within `vaultAlertRadius` strictly ahead of doorway/other-encounter ties),
      //    expanding `vaultAlertRadius` via obstacle-safe BFS whenever no alertable idle
      //    non-boss in-room guard remains within radius;
      // 3) verify guardability BEFORE committing any move/nudge so an already-guarded
      //    Vault never regresses into an unguarded 0-alert freebie (falling back to the
      //    next guarded interior candidate in deterministic sort order, or rolling back
      //    cleanly to the original `chosen.pos` / `chosenRelocation` / `vaultAlertRadius`
      //    with zero nudges when none preserves guardability). Zero legacy drift and zero extra RNG.
      const extraInteriorNudges: { readonly encIndex: number; readonly dest: Point }[] = [];
      if (
        profile !== null &&
        compactMap &&
        (isAdjacentToCorridor(chosen.pos) || !chosen.safeFromEnc)
      ) {
        const room = chosen.room;
        const relocEncIdx = chosenRelocation !== null ? chosenRelocation.encIndex : -1;
        const relocOrigPos =
          relocEncIdx >= 0 ? encounters[relocEncIdx]?.pos : undefined;
        const relocDestPos = chosenRelocation !== null ? chosenRelocation.dest : undefined;
        const preNudgeEncPos = (ei: number): Point | undefined => {
          const enc = encounters[ei];
          if (enc === undefined || enc.resolved) return undefined;
          return ei === relocEncIdx && relocDestPos !== undefined ? relocDestPos : enc.pos;
        };
        const isFreePreNudge = (x: number, y: number): boolean => {
          const idx = y * width + x;
          if (tiles[idx] !== 'floor' || (distFromSpawn[idx] ?? -1) < 0) {
            return false;
          }
          const vacatedByReloc =
            relocOrigPos !== undefined &&
            relocOrigPos.x === x &&
            relocOrigPos.y === y;
          const claimedByReloc =
            relocDestPos !== undefined &&
            relocDestPos.x === x &&
            relocDestPos.y === y;
          return !claimedByReloc && (occupied[idx] === 0 || vacatedByReloc);
        };
        const planInRoomEncounterNudges = (
          targetPos: Point,
        ): readonly { readonly encIndex: number; readonly dest: Point }[] | null => {
          const conflicting: number[] = [];
          for (let ei = 0; ei < encounters.length; ei += 1) {
            const enc = encounters[ei];
            const ePos = preNudgeEncPos(ei);
            if (enc === undefined || ePos === undefined) continue;
            if (manhattan(targetPos, ePos) < 2) {
              if (enc.tier === 'boss' || !pointInRoom(ePos, room)) {
                return null;
              }
              conflicting.push(ei);
            }
          }
          if (conflicting.length === 0) {
            return [];
          }

          const plan: { readonly encIndex: number; readonly dest: Point }[] = [];
          const claimedTileIndices = new Set<number>();

          for (const ci of conflicting) {
            const movingEnc = encounters[ci];
            if (movingEnc === undefined) {
              return null;
            }
            let bestDest: Point | undefined;
            let bestDestDoorRank = 2;
            let bestDestOtherRank = 2;
            let bestDestAlertRank = 2;
            let bestDestVaultDist = -1;
            let bestDestPlayerDist = -1;

            for (let ty = room.y; ty < room.y + room.height; ty += 1) {
              for (let tx = room.x; tx < room.x + room.width; tx += 1) {
                if (tx === targetPos.x && ty === targetPos.y) {
                  continue;
                }
                const tIdx = ty * width + tx;
                if (claimedTileIndices.has(tIdx) || !isFreePreNudge(tx, ty)) {
                  continue;
                }
                const dest: Point = { x: tx, y: ty };
                const vaultDist = manhattan(dest, targetPos);
                if (vaultDist < 2) {
                  continue;
                }
                const playerDist = manhattan(dest, playerPos);
                if (
                  playerDist < 2 ||
                  manhattan(dest, stairsPos) < 2 ||
                  sanctuaryList.some((s) => manhattan(dest, s.pos) < 3) ||
                  shrines.some((sh) => manhattan(dest, sh.pos) < 2) ||
                  !isTurn0SafeRoomTile(dest, movingEnc.aggroRadius)
                ) {
                  continue;
                }

                let minOtherDist = Number.MAX_SAFE_INTEGER;
                for (let oj = 0; oj < encounters.length; oj += 1) {
                  if (oj === ci) continue;
                  const planned = plan.find((entry) => entry.encIndex === oj);
                  const otherPos =
                    planned !== undefined ? planned.dest : preNudgeEncPos(oj);
                  if (otherPos === undefined) continue;
                  const d = manhattan(dest, otherPos);
                  if (d < minOtherDist) minOtherDist = d;
                }
                const doorRank = isAdjacentToCorridor(dest) ? 1 : 0;
                const otherRank = minOtherDist >= 2 ? 0 : 1;
                const alertRank = vaultDist <= vaultAlertRadius ? 0 : 1;
                if (
                  bestDest === undefined ||
                  isBetterInRoomVaultNudgeDest(
                    alertRank,
                    doorRank,
                    otherRank,
                    vaultDist,
                    playerDist,
                    bestDestAlertRank,
                    bestDestDoorRank,
                    bestDestOtherRank,
                    bestDestVaultDist,
                    bestDestPlayerDist,
                  )
                ) {
                  bestDest = dest;
                  bestDestDoorRank = doorRank;
                  bestDestOtherRank = otherRank;
                  bestDestAlertRank = alertRank;
                  bestDestVaultDist = vaultDist;
                  bestDestPlayerDist = playerDist;
                }
              }
            }

            if (bestDest === undefined) {
              return null;
            }
            claimedTileIndices.add(bestDest.y * width + bestDest.x);
            plan.push({ encIndex: ci, dest: bestDest });
          }

          return plan;
        };

        const originalIsDoorway = isAdjacentToCorridor(chosen.pos);
        const interiorCandidates = collectCompactVaultInteriorCandidates({
          room,
          originalPos: chosen.pos,
          originalIsDoorway,
          originalSafeFromEnc: chosen.safeFromEnc,
          isFreePreNudge,
          isAdjacentToCorridor,
          encounterCount: encounters.length,
          preNudgeEncPos,
        });

        const rescueSelection = selectGuardedCompactVaultInteriorMove({
          tiles,
          width,
          height,
          room,
          originalPos: chosen.pos,
          originalSafeFromEnc: chosen.safeFromEnc,
          originalNonDoorway: chosen.nonDoorway,
          originalIsDoorway,
          interiorCandidates,
          encounters,
          preNudgeEncPos,
          planInRoomEncounterNudges,
          currentAlertRadius: vaultAlertRadius,
          tileCode,
          vaultStaticPoiMask,
        });

        if (rescueSelection !== null) {
          const interiorPos = rescueSelection.pos;
          for (const nudge of rescueSelection.nudgePlan) {
            if (nudge.encIndex === relocEncIdx && chosenRelocation !== null) {
              chosenRelocation = {
                ...chosenRelocation,
                dest: nudge.dest,
              };
            } else {
              extraInteriorNudges.push(nudge);
            }
          }
          chosen = {
            ...chosen,
            pos: interiorPos,
            centerFree:
              interiorPos.x === room.center.x && interiorPos.y === room.center.y,
            safeFromEnc: rescueSelection.safeFromEnc,
            nonDoorway: rescueSelection.nonDoorway,
            cachedDistFromVault: null,
            cachedSafeDistFromVault: null,
          };
          vaultAlertRadius = rescueSelection.nextAlertRadius;
        }
      }

      occupied[chosen.pos.y * width + chosen.pos.x] = 1;
      outputRooms = finalizedRooms.map((r) =>
        r.id === chosen.room.id ? { ...r, kind: 'vault' } : r,
      );
      vaults = [
        {
          id: `vault_f${floorIndex}_0`,
          pos: chosen.pos,
          opened: false,
          alertRadius: vaultAlertRadius,
        },
      ];

      if (chosenRelocation !== null) {
        const movingEnc = encounters[chosenRelocation.encIndex];
        if (movingEnc !== undefined) {
          occupied[movingEnc.pos.y * width + movingEnc.pos.x] = 0;
          occupied[chosenRelocation.dest.y * width + chosenRelocation.dest.x] = 1;
          encounters[chosenRelocation.encIndex] = {
            ...movingEnc,
            pos: chosenRelocation.dest,
          };
        }
      }
      for (const nudge of extraInteriorNudges) {
        const movingEnc = encounters[nudge.encIndex];
        if (movingEnc !== undefined) {
          occupied[movingEnc.pos.y * width + movingEnc.pos.x] = 0;
          occupied[nudge.dest.y * width + nudge.dest.x] = 1;
          encounters[nudge.encIndex] = {
            ...movingEnc,
            pos: nudge.dest,
          };
        }
      }
    } else {
      vaults = [];
    }
  }

  const isFreeSpecialRoomTileAfterEviction = (p: Point, room: Room): boolean => {
    if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
      return false;
    }
    if (pointInRoom(p, spawnRoom) || pointInRoom(p, stairsRoom)) {
      return false;
    }
    const idx = p.y * width + p.x;
    if (tiles[idx] !== 'floor' || (distFromSpawn[idx] ?? -1) < 0) {
      return false;
    }
    if (occupied[idx] === 0) {
      return true;
    }
    if (
      (p.x === playerPos.x && p.y === playerPos.y) ||
      (p.x === stairsPos.x && p.y === stairsPos.y) ||
      shrines.some((s) => s.pos.x === p.x && s.pos.y === p.y) ||
      (sanctuaries !== undefined &&
        sanctuaries.some((s) => s.pos.x === p.x && s.pos.y === p.y)) ||
      (vaults !== undefined &&
        vaults.some((v) => v.pos.x === p.x && v.pos.y === p.y)) ||
      (altars !== undefined &&
        altars.some((a) => a.pos.x === p.x && a.pos.y === p.y)) ||
      (eliteTrials !== undefined &&
        eliteTrials.some((t) => t.pos.x === p.x && t.pos.y === p.y))
    ) {
      return false;
    }
    let hasResidentWildAtTile = false;
    for (const enc of encounters) {
      if (enc.pos.x === p.x && enc.pos.y === p.y) {
        if (!enc.resolved && enc.tier !== 'boss' && pointInRoom(enc.pos, room)) {
          hasResidentWildAtTile = true;
        } else {
          return false;
        }
      }
    }
    return hasResidentWildAtTile;
  };

  const minExternalEncounterManhattan = (
    p: Point,
    room: Room,
    isSingleDoorway: boolean,
  ): number => {
    let minDist = Number.MAX_SAFE_INTEGER;
    for (const enc of encounters) {
      if (enc.resolved) continue;
      if (enc.tier !== 'boss' && pointInRoom(enc.pos, room)) continue;
      if (isSoleDoorwayCorridorPlug(enc, room, isSingleDoorway)) continue;
      const d = manhattan(p, enc.pos);
      if (d < minDist) {
        minDist = d;
      }
    }
    return minDist;
  };

  // 9.5. Optional deterministic Blood-Pact Altar placement (zero extra RNG; omitted unless opted in).
  if (includeAltar) {
    const isFreeAltarTile = (p: Point): boolean => {
      if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
        return false;
      }
      if (pointInRoom(p, spawnRoom) || pointInRoom(p, stairsRoom)) {
        return false;
      }
      const idx = p.y * width + p.x;
      if (tiles[idx] !== 'floor') {
        return false;
      }
      return occupied[idx] === 0 && (distFromSpawn[idx] ?? -1) >= 0;
    };

    const maxWalkDist = maxReachableWalkDist;

    const altarRequiredOptionalTargets = collectRequiredOptionalTargets(true, true, false);
    const altarStaticPoiMask = buildActiveStaticPoiMask();
    const altarVaultContexts = buildVaultGuardContexts(altarStaticPoiMask);
    const altarSoleVaultGuardRoomIds = computeSoleVaultGuardRoomIds(altarVaultContexts);

    interface AltarPosSelection {
      readonly pos: Point;
      readonly safeFromEnc: boolean;
      readonly nonDoorway: boolean;
      readonly centerIdeal: boolean;
    }

    interface AltarCandidate {
      readonly room: Room;
      pos: Point;
      safeFromEnc: boolean;
      readonly hasEncounter: boolean;
      nonDoorway: boolean;
      readonly fallbackPosSelection: AltarPosSelection | undefined;
      readonly flankable: boolean;
      readonly hasSoleVaultGuard: boolean;
      breaksVaultGuard: boolean;
      unplacedCount: number;
      relocationPlan: EncounterRelocationPlan | null;
      readonly isStrictlyOptional: boolean;
      leavesOptionalSideChamber: boolean;
      leavesSafeNonDoorOptional: boolean;
      leavesTrapSafeOptional: boolean;
      leavesCleanSafeOptional: boolean;
      tier: number;
      targetDistDiff: number;
      readonly spatialHash: number;
    }

    const altarCandidates: AltarCandidate[] = [];
    for (const room of outputRooms) {
      if (
        room.kind !== 'normal' ||
        room.id === spawnRoom.id ||
        room.id === stairsRoom.id
      ) {
        continue;
      }
      if (
        (sanctuaries !== undefined &&
          sanctuaries.some((s) => pointInRoom(s.pos, room))) ||
        (vaults !== undefined && vaults.some((v) => pointInRoom(v.pos, room))) ||
        shrines.some((s) => pointInRoom(s.pos, room))
      ) {
        continue;
      }

      const doorways = getRoomDoorways(room);
      const isSingleDoorway = doorways === 1;
      const hasEncounter = encounters.some(
        (e) =>
          !e.resolved &&
          e.tier !== 'boss' &&
          (pointInRoom(e.pos, room) ||
            isSoleDoorwayCorridorPlug(e, room, isSingleDoorway)),
      );
      const selectAltarPos = (ignoreResidents: boolean): AltarPosSelection | undefined => {
        const isTileFree = (p: Point): boolean =>
          ignoreResidents
            ? isFreeSpecialRoomTileAfterEviction(p, room)
            : isFreeAltarTile(p);
        const encDistAt = (p: Point): number =>
          ignoreResidents
            ? minExternalEncounterManhattan(p, room, isSingleDoorway)
            : minEncounterManhattan(p);
        const centerFree = isTileFree(room.center);
        const centerEncDist = centerFree ? encDistAt(room.center) : -1;
        const centerNonDoor = centerFree && !isAdjacentToCorridor(room.center);
        const centerIdeal = centerFree && centerEncDist >= 2 && centerNonDoor;
        if (centerIdeal) {
          return {
            pos: { x: room.center.x, y: room.center.y },
            safeFromEnc: true,
            nonDoorway: true,
            centerIdeal: true,
          };
        }
        let bestPos: Point | undefined;
        let bestSafe = false;
        let bestNonDoorway = false;
        let bestCenterDist = Number.MAX_SAFE_INTEGER;
        let bestEncDist = -1;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            const p: Point = { x, y };
            if (!isTileFree(p)) {
              continue;
            }
            const encDist = encDistAt(p);
            const safeFromEnc = encDist >= 2;
            const nonDoorway = !isAdjacentToCorridor(p);
            const centerDist = manhattan(p, room.center);
            if (
              bestPos === undefined ||
              (safeFromEnc && !bestSafe) ||
              (safeFromEnc === bestSafe &&
                ((nonDoorway && !bestNonDoorway) ||
                  (nonDoorway === bestNonDoorway &&
                    (centerDist < bestCenterDist ||
                      (centerDist === bestCenterDist && encDist > bestEncDist)))))
            ) {
              bestSafe = safeFromEnc;
              bestNonDoorway = nonDoorway;
              bestCenterDist = centerDist;
              bestEncDist = encDist;
              bestPos = p;
            }
          }
        }
        if (bestPos === undefined) {
          return undefined;
        }
        return {
          pos: bestPos,
          safeFromEnc: bestSafe,
          nonDoorway: bestNonDoorway,
          centerIdeal: false,
        };
      };

      const usePostEvictionCentering = profile !== null && hasEncounter;
      const primarySelection = selectAltarPos(usePostEvictionCentering);
      const fallbackPosSelection = usePostEvictionCentering
        ? selectAltarPos(false)
        : undefined;
      const chosenSelection = primarySelection ?? fallbackPosSelection;
      if (chosenSelection === undefined) {
        continue;
      }

      const isStrictlyOptional = isStrictlyOptionalSideChamber(
        room,
        altarRequiredOptionalTargets,
      );
      const flankable = doorways >= 2;
      const tier = chosenSelection.centerIdeal
        ? flankable
          ? 0
          : 1
        : flankable
          ? 2
          : 3;
      const walkDist =
        distFromSpawn[chosenSelection.pos.y * width + chosenSelection.pos.x] ?? 0;
      // Exact integer form of 5 * |walkDist - 0.60 * maxWalkDist|
      const targetDistDiff = Math.abs(walkDist * 5 - maxWalkDist * 3);
      const spatialHash =
        ((room.center.x * 73856093) ^
          (room.center.y * 19349663) ^
          (stairsPos.x * 83492791)) >>>
        0;

      altarCandidates.push({
        room,
        pos: chosenSelection.pos,
        safeFromEnc: chosenSelection.safeFromEnc,
        hasEncounter,
        nonDoorway: chosenSelection.nonDoorway,
        fallbackPosSelection:
          primarySelection !== undefined ? fallbackPosSelection : undefined,
        flankable,
        hasSoleVaultGuard: altarSoleVaultGuardRoomIds.has(room.id),
        breaksVaultGuard: false,
        unplacedCount: 0,
        relocationPlan: null,
        isStrictlyOptional,
        leavesOptionalSideChamber: false,
        leavesSafeNonDoorOptional: false,
        leavesTrapSafeOptional: false,
        leavesCleanSafeOptional: false,
        tier,
        targetDistDiff,
        spatialHash,
      });
    }

    const allOptionalAltarRoomIds = new Set<number>();
    for (const c of altarCandidates) {
      if (c.isStrictlyOptional) {
        allOptionalAltarRoomIds.add(c.room.id);
      }
    }
    for (const c of altarCandidates) {
      if (c.hasEncounter) {
        const optionalRoomIds = new Set<number>();
        for (const oid of allOptionalAltarRoomIds) {
          if (oid !== c.room.id) {
            optionalRoomIds.add(oid);
          }
        }
        let plan = planResidentEncounterRelocations(
          c.room,
          optionalRoomIds,
          altarVaultContexts,
          c.pos,
        );
        let planBreaks =
          plan.breaksVaultGuard ||
          (plan.unplacedCount === 0 &&
            doesPendingPoiBreakVaultGuard(c.pos, altarVaultContexts, altarStaticPoiMask, plan));
        if (
          (planBreaks || plan.unplacedCount > 0) &&
          c.fallbackPosSelection !== undefined &&
          (c.fallbackPosSelection.pos.x !== c.pos.x ||
            c.fallbackPosSelection.pos.y !== c.pos.y)
        ) {
          const fallbackPlan = planResidentEncounterRelocations(
            c.room,
            optionalRoomIds,
            altarVaultContexts,
            c.fallbackPosSelection.pos,
          );
          const fallbackBreaks =
            fallbackPlan.breaksVaultGuard ||
            (fallbackPlan.unplacedCount === 0 &&
              doesPendingPoiBreakVaultGuard(
                c.fallbackPosSelection.pos,
                altarVaultContexts,
                altarStaticPoiMask,
                fallbackPlan,
              ));
          if (!fallbackBreaks && fallbackPlan.unplacedCount === 0) {
            const fb = c.fallbackPosSelection;
            c.pos = fb.pos;
            c.safeFromEnc = fb.safeFromEnc;
            c.nonDoorway = fb.nonDoorway;
            c.tier = fb.centerIdeal
              ? c.flankable
                ? 0
                : 1
              : c.flankable
                ? 2
                : 3;
            const fbWalkDist = distFromSpawn[fb.pos.y * width + fb.pos.x] ?? 0;
            c.targetDistDiff = Math.abs(fbWalkDist * 5 - maxWalkDist * 3);
            plan = fallbackPlan;
            planBreaks = false;
          }
        }
        c.breaksVaultGuard = planBreaks;
        c.unplacedCount = plan.unplacedCount;
        c.relocationPlan = plan;
      } else if (
        doesPendingPoiBreakVaultGuard(c.pos, altarVaultContexts, altarStaticPoiMask, null)
      ) {
        c.breaksVaultGuard = true;
      }
    }

    const eligibleAltarCandidates = altarCandidates.filter(
      (c) => !c.breaksVaultGuard && c.unplacedCount === 0,
    );

    let optionalAltarCandidateCount = 0;
    let safeNonDoorOptionalCount = 0;
    let cleanSafeNonDoorOptionalCount = 0;
    for (const c of eligibleAltarCandidates) {
      if (!c.isStrictlyOptional) continue;
      optionalAltarCandidateCount++;
      if (c.safeFromEnc && c.nonDoorway) {
        safeNonDoorOptionalCount++;
        if (!c.hasEncounter) {
          cleanSafeNonDoorOptionalCount++;
        }
      }
    }
    const placedVaultHardRooms: Room[] = [];
    if (profile !== null && vaults !== undefined && vaults.length > 0) {
      for (const r of outputRooms) {
        if (
          r.kind === 'vault' ||
          vaults.some((v) => pointInRoom(v.pos, r))
        ) {
          placedVaultHardRooms.push(r);
        }
      }
    }
    for (const c of eligibleAltarCandidates) {
      const remOpt = optionalAltarCandidateCount - (c.isStrictlyOptional ? 1 : 0);
      const isSafeNonDoorOpt =
        c.isStrictlyOptional && c.safeFromEnc && c.nonDoorway;
      const remSafeNonDoorOpt =
        safeNonDoorOptionalCount - (isSafeNonDoorOpt ? 1 : 0);
      const isCleanSafeNonDoorOpt = isSafeNonDoorOpt && !c.hasEncounter;
      const remCleanSafeNonDoorOpt =
        cleanSafeNonDoorOptionalCount - (isCleanSafeNonDoorOpt ? 1 : 0);
      c.leavesOptionalSideChamber = remOpt >= 1;
      c.leavesSafeNonDoorOptional = remSafeNonDoorOpt >= 1;
      c.leavesCleanSafeOptional = remCleanSafeNonDoorOpt >= 1;
      if (profile !== null && remOpt >= 1) {
        const extraHardRooms: readonly Room[] =
          getRoomDoorways(c.room) <= 1
            ? [...placedVaultHardRooms, c.room]
            : placedVaultHardRooms;
        const altarMoves = c.relocationPlan?.moves ?? null;
        let hasTrapSafeOpt = false;
        for (const other of eligibleAltarCandidates) {
          if (other.room.id === c.room.id || !other.isStrictlyOptional) {
            continue;
          }
          if (
            roomPreservesStep10LoopTrap(
              other.room,
              extraHardRooms,
              -1,
              null,
              altarMoves,
            )
          ) {
            hasTrapSafeOpt = true;
            break;
          }
        }
        c.leavesTrapSafeOptional = hasTrapSafeOpt;
      }
    }

    eligibleAltarCandidates.sort((a, b) => {
      if (a.safeFromEnc !== b.safeFromEnc) {
        return a.safeFromEnc ? -1 : 1;
      }
      if (a.leavesTrapSafeOptional !== b.leavesTrapSafeOptional) {
        return a.leavesTrapSafeOptional ? -1 : 1;
      }
      if (a.hasEncounter !== b.hasEncounter) {
        return (a.hasEncounter ? 1 : 0) - (b.hasEncounter ? 1 : 0);
      }
      if (a.nonDoorway !== b.nonDoorway) {
        return a.nonDoorway ? -1 : 1;
      }
      if (a.leavesOptionalSideChamber !== b.leavesOptionalSideChamber) {
        return a.leavesOptionalSideChamber ? -1 : 1;
      }
      if (a.leavesSafeNonDoorOptional !== b.leavesSafeNonDoorOptional) {
        return a.leavesSafeNonDoorOptional ? -1 : 1;
      }
      if (a.hasSoleVaultGuard !== b.hasSoleVaultGuard) {
        return a.hasSoleVaultGuard ? 1 : -1;
      }
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.leavesCleanSafeOptional !== b.leavesCleanSafeOptional) {
        return a.leavesCleanSafeOptional ? -1 : 1;
      }
      if (a.targetDistDiff !== b.targetDistDiff) {
        return a.targetDistDiff - b.targetDistDiff;
      }
      if (a.spatialHash !== b.spatialHash) {
        return a.spatialHash - b.spatialHash;
      }
      return a.room.id - b.room.id;
    });

    const chosenAltar = eligibleAltarCandidates[0];
    if (chosenAltar !== undefined) {
      let relocationOk = true;
      if (chosenAltar.hasEncounter) {
        if (chosenAltar.relocationPlan !== null) {
          relocationOk = applyEncounterRelocationPlan(chosenAltar.relocationPlan);
        } else {
          const optionalRoomIds = new Set<number>();
          for (const oid of allOptionalAltarRoomIds) {
            if (oid !== chosenAltar.room.id) {
              optionalRoomIds.add(oid);
            }
          }
          relocationOk = relocateResidentEncountersFromSpecialRoom(
            chosenAltar.room,
            optionalRoomIds,
            altarVaultContexts,
            chosenAltar.pos,
          );
        }
      }
      if (relocationOk) {
        occupied[chosenAltar.pos.y * width + chosenAltar.pos.x] = 1;
        outputRooms = outputRooms.map((r) =>
          r.id === chosenAltar.room.id ? { ...r, kind: 'altar' } : r,
        );
        const layoutHash = computeAltarLayoutHash(
          floorIndex,
          outputRooms.length,
          playerPos,
          stairsPos,
          chosenAltar.pos,
        );
        const kind = selectAltarKind(floorIndex, layoutHash);
        altars = [
          {
            id: `altar_f${floorIndex}_0`,
            pos: chosenAltar.pos,
            kind,
            used: false,
            hpCostPct: ALTAR_HP_COST_PCT[kind],
          },
        ];
      } else {
        altars = [];
      }
    } else {
      altars = [];
    }
  }

  // 9.6. Optional deterministic Elite Trial Chamber placement (zero extra RNG; omitted unless opted in).
  // Strictly optional side-chamber invariant: removing all interior tiles of the chosen room
  // must keep playerPos connected to stairsPos, all shrines/sanctuaries/vaults/altars, and all other rooms.
  if (includeEliteTrial) {
    const isFreeEliteTrialTile = (p: Point): boolean => {
      if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
        return false;
      }
      if (pointInRoom(p, spawnRoom) || pointInRoom(p, stairsRoom)) {
        return false;
      }
      const idx = p.y * width + p.x;
      if (tiles[idx] !== 'floor') {
        return false;
      }
      return occupied[idx] === 0 && (distFromSpawn[idx] ?? -1) >= 0;
    };

    const maxWalkDist = maxReachableWalkDist;

    const eliteRequiredOptionalTargets = collectRequiredOptionalTargets(true, true, true);
    const eliteStaticPoiMask = buildActiveStaticPoiMask();
    const eliteVaultContexts = buildVaultGuardContexts(eliteStaticPoiMask);
    const eliteSoleVaultGuardRoomIds = computeSoleVaultGuardRoomIds(eliteVaultContexts);

    interface EliteTrialCandidate {
      readonly room: Room;
      readonly pos: Point;
      readonly safeFromEnc: boolean;
      preservesLoopTrapBypass: boolean;
      readonly nonDoorway: boolean;
      readonly roomHasEncounter: boolean;
      readonly hasSoleVaultGuard: boolean;
      readonly tier: number;
      readonly targetDistDiff: number;
      readonly spatialHash: number;
      readonly relocationPlan: EncounterRelocationPlan | undefined;
    }

    const eliteCandidates: EliteTrialCandidate[] = [];
    for (const room of outputRooms) {
      if (
        room.kind !== 'normal' ||
        room.id === spawnRoom.id ||
        room.id === stairsRoom.id
      ) {
        continue;
      }
      if (
        shrines.some((s) => pointInRoom(s.pos, room)) ||
        (sanctuaries !== undefined &&
          sanctuaries.some((s) => pointInRoom(s.pos, room))) ||
        (vaults !== undefined && vaults.some((v) => pointInRoom(v.pos, room))) ||
        (altars !== undefined && altars.some((a) => pointInRoom(a.pos, room)))
      ) {
        continue;
      }
      if (!isStrictlyOptionalSideChamber(room, eliteRequiredOptionalTargets)) {
        continue;
      }

      const doorways = getRoomDoorways(room);
      const isSingleDoorway = doorways === 1;
      const roomHasEncounter = encounters.some(
        (e) =>
          !e.resolved &&
          e.tier !== 'boss' &&
          (pointInRoom(e.pos, room) ||
            isSoleDoorwayCorridorPlug(e, room, isSingleDoorway)),
      );
      const selectElitePos = (
        ignoreResidents: boolean,
      ):
        | {
            readonly pos: Point;
            readonly safeFromEnc: boolean;
            readonly nonDoorway: boolean;
            readonly centerIdeal: boolean;
          }
        | undefined => {
        const isTileFree = (p: Point): boolean =>
          ignoreResidents
            ? isFreeSpecialRoomTileAfterEviction(p, room)
            : isFreeEliteTrialTile(p);
        const encDistAt = (p: Point): number =>
          ignoreResidents
            ? minExternalEncounterManhattan(p, room, isSingleDoorway)
            : minEncounterManhattan(p);
        const centerFree = isTileFree(room.center);
        const centerIdeal =
          centerFree &&
          encDistAt(room.center) >= 2 &&
          !isAdjacentToCorridor(room.center);
        if (centerIdeal) {
          return {
            pos: { x: room.center.x, y: room.center.y },
            safeFromEnc: true,
            nonDoorway: true,
            centerIdeal: true,
          };
        }
        let bestPos: Point | undefined;
        let bestSafe = false;
        let bestNonDoorway = false;
        let bestCenterDist = Number.MAX_SAFE_INTEGER;
        let bestEncDist = -1;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            const p: Point = { x, y };
            if (!isTileFree(p)) {
              continue;
            }
            const encDist = encDistAt(p);
            const safeFromEnc = encDist >= 2;
            const nonDoorway = !isAdjacentToCorridor(p);
            const centerDist = manhattan(p, room.center);
            if (
              bestPos === undefined ||
              (safeFromEnc && !bestSafe) ||
              (safeFromEnc === bestSafe &&
                ((nonDoorway && !bestNonDoorway) ||
                  (nonDoorway === bestNonDoorway &&
                    (centerDist < bestCenterDist ||
                      (centerDist === bestCenterDist && encDist > bestEncDist)))))
            ) {
              bestSafe = safeFromEnc;
              bestNonDoorway = nonDoorway;
              bestCenterDist = centerDist;
              bestEncDist = encDist;
              bestPos = p;
            }
          }
        }
        if (bestPos === undefined) {
          return undefined;
        }
        return {
          pos: bestPos,
          safeFromEnc: bestSafe,
          nonDoorway: bestNonDoorway,
          centerIdeal: false,
        };
      };

      const usePostEvictionCentering = profile !== null && roomHasEncounter;
      const primarySelection = selectElitePos(usePostEvictionCentering);
      const fallbackSelection = usePostEvictionCentering
        ? selectElitePos(false)
        : undefined;
      let chosenSelection = primarySelection ?? fallbackSelection;
      if (chosenSelection === undefined) {
        continue;
      }

      const hasSoleVaultGuard = eliteSoleVaultGuardRoomIds.has(room.id);
      let relocationPlan = roomHasEncounter
        ? planResidentEncounterRelocations(
            room,
            new Set<number>(),
            eliteVaultContexts,
            chosenSelection.pos,
            2,
            false,
            profile !== null,
          )
        : undefined;
      let planBreaksVaultGuard =
        (relocationPlan?.breaksVaultGuard ?? false) ||
        ((relocationPlan?.unplacedCount ?? 0) === 0 &&
          doesPendingPoiBreakVaultGuard(
            chosenSelection.pos,
            eliteVaultContexts,
            eliteStaticPoiMask,
            relocationPlan ?? null,
          ));
      if (
        roomHasEncounter &&
        relocationPlan !== undefined &&
        (planBreaksVaultGuard || relocationPlan.unplacedCount > 0) &&
        primarySelection !== undefined &&
        fallbackSelection !== undefined &&
        (fallbackSelection.pos.x !== chosenSelection.pos.x ||
          fallbackSelection.pos.y !== chosenSelection.pos.y)
      ) {
        const fbPlan = planResidentEncounterRelocations(
          room,
          new Set<number>(),
          eliteVaultContexts,
          fallbackSelection.pos,
          2,
          false,
          profile !== null,
        );
        const fbBreaks =
          fbPlan.breaksVaultGuard ||
          (fbPlan.unplacedCount === 0 &&
            doesPendingPoiBreakVaultGuard(
              fallbackSelection.pos,
              eliteVaultContexts,
              eliteStaticPoiMask,
              fbPlan,
            ));
        if (!fbBreaks && fbPlan.unplacedCount === 0) {
          chosenSelection = fallbackSelection;
          relocationPlan = fbPlan;
          planBreaksVaultGuard = false;
        }
      }
      const breaksVaultGuard = planBreaksVaultGuard;
      const unplacedCount = relocationPlan?.unplacedCount ?? 0;
      if (breaksVaultGuard || unplacedCount > 0) {
        continue;
      }

      const tier = chosenSelection.centerIdeal
        ? isSingleDoorway
          ? 0
          : 1
        : isSingleDoorway
          ? 2
          : 3;
      const walkDist =
        distFromSpawn[chosenSelection.pos.y * width + chosenSelection.pos.x] ?? 0;
      // Exact integer form of 20 * |walkDist - 0.65 * maxWalkDist|
      const targetDistDiff = Math.abs(walkDist * 20 - maxWalkDist * 13);
      const spatialHash =
        (Math.imul(room.center.x, 73856093) ^
          Math.imul(room.center.y, 19349663) ^
          Math.imul(stairsPos.x, 83492791) ^
          Math.imul(stairsPos.y, 2971215073)) >>>
        0;

      eliteCandidates.push({
        room,
        pos: chosenSelection.pos,
        safeFromEnc: chosenSelection.safeFromEnc,
        preservesLoopTrapBypass: true,
        nonDoorway: chosenSelection.nonDoorway,
        roomHasEncounter,
        hasSoleVaultGuard,
        tier,
        targetDistDiff,
        spatialHash,
        relocationPlan,
      });
    }

    // Profiled detour-loop preservation (zero extra RNG, zero tile mutations, toggle-independent
    // of `config?.includeTraps`): prefer Elite Trial rooms whose conversion to `'elite'` leaves at
    // least one Step-10-eligible non-articulation loop corridor tile in `G \ candidateRoom`, so
    // Step 10 (`includeTraps: true`) is never starved to 0 traps when an off-loop chamber exists.
    if (profile !== null && eliteCandidates.length >= 2) {
      const extraHardProtectedRooms: Room[] = [];
      for (const r of outputRooms) {
        const hasVault =
          r.kind === 'vault' ||
          (vaults !== undefined && vaults.some((v) => pointInRoom(v.pos, r)));
        const hasAltar =
          r.kind === 'altar' ||
          (altars !== undefined && altars.some((a) => pointInRoom(a.pos, r)));
        if (
          hasVault ||
          (hasAltar && getRoomDoorways(r) <= 1)
        ) {
          extraHardProtectedRooms.push(r);
        }
      }
      for (const cand of eliteCandidates) {
        cand.preservesLoopTrapBypass = roomPreservesStep10LoopTrap(
          cand.room,
          extraHardProtectedRooms,
          -1,
          null,
          cand.relocationPlan?.moves ?? null,
        );
      }
    }

    eliteCandidates.sort((a, b) => {
      if (a.safeFromEnc !== b.safeFromEnc) {
        return a.safeFromEnc ? -1 : 1;
      }
      if (a.preservesLoopTrapBypass !== b.preservesLoopTrapBypass) {
        return a.preservesLoopTrapBypass ? -1 : 1;
      }
      if (a.roomHasEncounter !== b.roomHasEncounter) {
        return a.roomHasEncounter ? 1 : -1;
      }
      if (a.nonDoorway !== b.nonDoorway) {
        return a.nonDoorway ? -1 : 1;
      }
      if (a.hasSoleVaultGuard !== b.hasSoleVaultGuard) {
        return a.hasSoleVaultGuard ? 1 : -1;
      }
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.targetDistDiff !== b.targetDistDiff) {
        return a.targetDistDiff - b.targetDistDiff;
      }
      if (a.spatialHash !== b.spatialHash) {
        return a.spatialHash - b.spatialHash;
      }
      return a.room.id - b.room.id;
    });

    const chosenTrial = eliteCandidates[0];
    if (chosenTrial !== undefined) {
      const relocationOk = chosenTrial.roomHasEncounter
        ? chosenTrial.relocationPlan !== undefined
          ? applyEncounterRelocationPlan(chosenTrial.relocationPlan)
          : relocateResidentEncountersFromSpecialRoom(
              chosenTrial.room,
              new Set<number>(),
              eliteVaultContexts,
              chosenTrial.pos,
              2,
              false,
              profile !== null,
            )
        : true;
      if (relocationOk) {
        occupied[chosenTrial.pos.y * width + chosenTrial.pos.x] = 1;
        outputRooms = outputRooms.map((r) =>
          r.id === chosenTrial.room.id ? { ...r, kind: 'elite' } : r,
        );
        const layoutHash = computeEliteTrialLayoutHash(
          floorIndex,
          outputRooms.length,
          playerPos,
          stairsPos,
          chosenTrial.pos,
        );
        eliteTrials = [
          {
            id: `elite_trial_f${floorIndex}_0`,
            pos: chosenTrial.pos,
            kind: selectEliteTrialKind(floorIndex, layoutHash),
            rewardKind: selectEliteTrialRewardKind(layoutHash),
            resolved: false,
          },
        ];
      } else {
        eliteTrials = [];
      }
    } else {
      eliteTrials = [];
    }
  }

  // 10. Optional deterministic risk-choice trap corridor placement (zero extra RNG; omitted unless opted in).
  let traps: readonly TrapNode[] | undefined;
  if (includeTraps) {
    traps = placeStep10CorridorTraps({
      width,
      height,
      floorIndex,
      tiles,
      tileCode,
      occupied,
      distFromSpawn,
      interiorCorridorIndices,
      playerPos,
      stairsPos,
      spawnRoom,
      stairsRoom,
      outputRooms,
      shrines,
      sanctuaries,
      vaults,
      altars,
      eliteTrials,
      encounters,
      profile,
      getRoomDoorways,
      getBaseArticulation,
      getSharedArticWork,
    });
  }

  // 9.7 (post-trap). Optional deterministic breakable-wall secret room generation
  // (zero extra RNG; omitted unless opted in). Runs after Step 10 so traps retain
  // 100% toggle parity and crackedWallPos is verified jointly trap-free & non-elite.
  let secretRooms: readonly SecretRoomNode[] | undefined;
  if (includeSecretRoom) {
    secretRooms = placeStep97SecretRooms({
      width,
      height,
      floorIndex,
      isBossFloor,
      tiles,
      tileCode,
      staticRoomIdxByTile,
      occupied,
      distFromSpawn,
      maxWalkDist: maxReachableWalkDist,
      visible,
      playerPos,
      stairsPos,
      spawnRoom,
      stairsRoom,
      outputRooms,
      encounters,
      traps,
    });
  }

  return {
    width,
    height,
    floorIndex,
    isBossFloor,
    stairsUnlocked: !isBossFloor,
    tiles,
    rooms: outputRooms,
    playerPos,
    stairsPos,
    encounters,
    shrines,
    ...(sanctuaries !== undefined ? { sanctuaries } : {}),
    ...(vaults !== undefined ? { vaults } : {}),
    ...(altars !== undefined ? { altars } : {}),
    ...(eliteTrials !== undefined ? { eliteTrials } : {}),
    ...(traps !== undefined ? { traps } : {}),
    ...(secretRooms !== undefined ? { secretRooms } : {}),
    visionRadius,
    visible,
    explored,
  };
}

interface Step10TrapParams {
  readonly width: number;
  readonly height: number;
  readonly floorIndex: number;
  readonly tiles: readonly TileKind[];
  readonly tileCode: Uint8Array;
  readonly occupied: Uint8Array;
  readonly distFromSpawn: Int32Array;
  readonly interiorCorridorIndices: readonly number[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly spawnRoom: Room;
  readonly stairsRoom: Room;
  readonly outputRooms: readonly Room[];
  readonly shrines: readonly ShrineNode[];
  readonly sanctuaries: readonly SanctuaryNode[] | undefined;
  readonly vaults: readonly VaultNode[] | undefined;
  readonly altars: readonly AltarNode[] | undefined;
  readonly eliteTrials: readonly EliteTrialNode[] | undefined;
  readonly encounters: readonly EncounterNode[];
  readonly profile: FloorStructuralProfile | null;
  readonly getRoomDoorways: (room: Pick<Room, 'id' | 'x' | 'y' | 'width' | 'height'>) => number;
  readonly getBaseArticulation: () => WalkableArticulationResult;
  readonly getSharedArticWork: () => WalkableArticulationWork;
}

function placeStep10CorridorTraps(params: Step10TrapParams): readonly TrapNode[] {
  const {
    width,
    height,
    floorIndex,
    tiles,
    tileCode,
    occupied,
    distFromSpawn,
    interiorCorridorIndices,
    playerPos,
    stairsPos,
    spawnRoom,
    stairsRoom,
    outputRooms,
    shrines,
    sanctuaries,
    vaults,
    altars,
    eliteTrials,
    encounters,
    profile,
    getRoomDoorways,
    getBaseArticulation,
    getSharedArticWork,
  } = params;

  const targetTraps = floorIndex >= 3 ? 3 : 2;
  const placedTraps: TrapNode[] = [];
  const totalTiles = width * height;
  const trapBlocked = new Uint8Array(totalTiles);
  const startIdx = playerPos.y * width + playerPos.x;
  const stairsDist = Math.max(0, distFromSpawn[stairsPos.y * width + stairsPos.x] ?? 0);
  const idealMidDist = Math.floor(stairsDist / 2);

  // Every mandatory destination must remain 100% reachable without stepping on any trap.
  const requiredTargetSet = new Set<number>();
  requiredTargetSet.add(stairsPos.y * width + stairsPos.x);
  for (const shrine of shrines) {
    requiredTargetSet.add(shrine.pos.y * width + shrine.pos.x);
  }
  if (sanctuaries !== undefined) {
    for (const sanctuary of sanctuaries) {
      requiredTargetSet.add(sanctuary.pos.y * width + sanctuary.pos.x);
    }
  }
  if (vaults !== undefined) {
    for (const vault of vaults) {
      requiredTargetSet.add(vault.pos.y * width + vault.pos.x);
    }
  }
  if (altars !== undefined) {
    for (const altar of altars) {
      requiredTargetSet.add(altar.pos.y * width + altar.pos.x);
    }
  }
  if (eliteTrials !== undefined) {
    for (const trial of eliteTrials) {
      requiredTargetSet.add(trial.pos.y * width + trial.pos.x);
    }
  }
  for (const room of outputRooms) {
    const centerIdx = room.center.y * width + room.center.x;
    if (tileCode[centerIdx] !== 0) {
      requiredTargetSet.add(centerIdx);
    } else {
      let anchorIdx = -1;
      for (let ry = room.y; ry < room.y + room.height && anchorIdx === -1; ry++) {
        const rowOff = ry * width;
        for (let rx = room.x; rx < room.x + room.width && anchorIdx === -1; rx++) {
          const rIdx = rowOff + rx;
          if (tileCode[rIdx] !== 0) {
            anchorIdx = rIdx;
          }
        }
      }
      if (anchorIdx !== -1) {
        requiredTargetSet.add(anchorIdx);
      }
    }
  }
  const requiredTargets = Array.from(requiredTargetSet);
  const requiredTargetMask = new Uint8Array(totalTiles);
  for (const tIdx of requiredTargets) {
    if (tIdx >= 0 && tIdx < totalTiles) {
      requiredTargetMask[tIdx] = 1;
    }
  }

  let eliteRoomMask: Uint8Array | null = null;
  let combinedEliteMask: Uint8Array | null = null;
  let nonEliteRequiredTargets: readonly number[] = [];
  let nonEliteReqMask: Uint8Array | null = null;
  if (eliteTrials !== undefined && eliteTrials.length > 0) {
    const mask = new Uint8Array(totalTiles);
    let hasMaskedTile = false;
    for (const room of outputRooms) {
      if (room.kind !== 'elite') {
        continue;
      }
      const ex0 = Math.max(0, room.x);
      const ey0 = Math.max(0, room.y);
      const ex1 = Math.min(width, room.x + room.width);
      const ey1 = Math.min(height, room.y + room.height);
      for (let ey = ey0; ey < ey1; ey++) {
        const rowOffset = ey * width;
        for (let ex = ex0; ex < ex1; ex++) {
          mask[rowOffset + ex] = 1;
          hasMaskedTile = true;
        }
      }
    }
    if (hasMaskedTile) {
      eliteRoomMask = mask;
      combinedEliteMask = mask.slice();
      const nonEliteTargetSet = new Set<number>();
      const addNonEliteTarget = (idx: number): void => {
        if (
          idx >= 0 &&
          idx < totalTiles &&
          (distFromSpawn[idx] ?? -1) >= 0 &&
          mask[idx] === 0
        ) {
          nonEliteTargetSet.add(idx);
        }
      };
      addNonEliteTarget(stairsPos.y * width + stairsPos.x);
      for (const shrine of shrines) {
        addNonEliteTarget(shrine.pos.y * width + shrine.pos.x);
      }
      if (sanctuaries !== undefined) {
        for (const sanctuary of sanctuaries) {
          addNonEliteTarget(sanctuary.pos.y * width + sanctuary.pos.x);
        }
      }
      if (vaults !== undefined) {
        for (const vault of vaults) {
          addNonEliteTarget(vault.pos.y * width + vault.pos.x);
        }
      }
      if (altars !== undefined) {
        for (const altar of altars) {
          addNonEliteTarget(altar.pos.y * width + altar.pos.x);
        }
      }
      for (const enc of encounters) {
        if (enc.tier === 'boss' && !enc.resolved) {
          addNonEliteTarget(enc.pos.y * width + enc.pos.x);
        }
      }
      for (const room of outputRooms) {
        if (room.kind === 'elite') {
          continue;
        }
        const centerIdx = room.center.y * width + room.center.x;
        if (
          tileCode[centerIdx] !== 0 &&
          (distFromSpawn[centerIdx] ?? -1) >= 0 &&
          mask[centerIdx] === 0
        ) {
          nonEliteTargetSet.add(centerIdx);
        } else {
          let anchorIdx = -1;
          for (let ry = room.y; ry < room.y + room.height && anchorIdx === -1; ry++) {
            const rowOff = ry * width;
            for (let rx = room.x; rx < room.x + room.width && anchorIdx === -1; rx++) {
              const rIdx = rowOff + rx;
              if (
                tileCode[rIdx] !== 0 &&
                (distFromSpawn[rIdx] ?? -1) >= 0 &&
                mask[rIdx] === 0
              ) {
                anchorIdx = rIdx;
              }
            }
          }
          if (anchorIdx !== -1) {
            nonEliteTargetSet.add(anchorIdx);
          }
        }
      }
      nonEliteRequiredTargets = Array.from(nonEliteTargetSet);
      if (nonEliteRequiredTargets.length > 0) {
        nonEliteReqMask = new Uint8Array(totalTiles);
        for (const tIdx of nonEliteRequiredTargets) {
          nonEliteReqMask[tIdx] = 1;
        }
      }
    }
  }

  // Single-pass iterative O(V + E) Tarjan articulation-point & degree precomputation
  // over the reachable graph G (zero recursion, zero extra RNG). Delegates directly to
  // shared `computeWalkableArticulation` for exact algorithmic parity with Step 9.5/9.6.
  const baseArtic = getBaseArticulation();
  const { isArticulation, walkableDeg } = baseArtic;

  // Lazy Tarjan connectivity caches over `G \ T` and `G \ (T U eliteRooms)`:
  // invalidated ONLY when a trap is actually committed (<= 3 times per floor),
  // turning O(V) per-candidate double BFS into O(1) bit-identical lookups.
  let trapGraphVersion = 0;
  let cachedTrapArticVersion = 0;
  let currentTrapArtic: WalkableArticulationResult = baseArtic;
  let trapArticScratch: WalkableArticulationScratch | null = null;
  let allReqReachableInTrapGraph = tileCode[startIdx] !== 0;
  if (allReqReachableInTrapGraph) {
    for (const targetIdx of requiredTargets) {
      if ((baseArtic.disc[targetIdx] ?? 0) === 0) {
        allReqReachableInTrapGraph = false;
        break;
      }
    }
  }

  let cachedEliteArticVersion = -1;
  let eliteArticScratch: WalkableArticulationScratch | null = null;
  let eliteCutsReq: Uint8Array | null = null;
  let currentEliteDisc: Int32Array | null = null;
  let allNonEliteReqReachable = false;

  const ensureTrapGraphArtic = (): void => {
    if (cachedTrapArticVersion === trapGraphVersion) {
      return;
    }
    if (trapArticScratch === null) {
      trapArticScratch = createWalkableArticulationScratch(totalTiles, getSharedArticWork());
    }
    currentTrapArtic = computeWalkableArticulation(
      tiles,
      width,
      height,
      startIdx,
      trapBlocked,
      tileCode,
      trapArticScratch,
      null,
      null,
      false,
    );
    allReqReachableInTrapGraph =
      tileCode[startIdx] !== 0 && trapBlocked[startIdx] === 0;
    if (allReqReachableInTrapGraph) {
      for (const targetIdx of requiredTargets) {
        if ((currentTrapArtic.disc[targetIdx] ?? 0) === 0) {
          allReqReachableInTrapGraph = false;
          break;
        }
      }
    }
    cachedTrapArticVersion = trapGraphVersion;
  };

  const ensureEliteGraphArtic = (): void => {
    if (
      cachedEliteArticVersion === trapGraphVersion ||
      combinedEliteMask === null ||
      nonEliteReqMask === null
    ) {
      return;
    }
    if (eliteArticScratch === null) {
      eliteArticScratch = createWalkableArticulationScratch(totalTiles, getSharedArticWork());
    }
    if (eliteCutsReq === null) {
      eliteCutsReq = new Uint8Array(totalTiles);
    }
    const res = computeWalkableArticulation(
      tiles,
      width,
      height,
      startIdx,
      combinedEliteMask,
      tileCode,
      eliteArticScratch,
      nonEliteReqMask,
      eliteCutsReq,
      false,
    );
    currentEliteDisc = res.disc;
    allNonEliteReqReachable =
      tileCode[startIdx] !== 0 && combinedEliteMask[startIdx] === 0;
    if (allNonEliteReqReachable) {
      for (const targetIdx of nonEliteRequiredTargets) {
        if ((res.disc[targetIdx] ?? 0) === 0) {
          allNonEliteReqReachable = false;
          break;
        }
      }
    }
    cachedEliteArticVersion = trapGraphVersion;
  };

  const preservesTrapFreeConnectivity = (candX: number, candY: number): boolean => {
    const candIdx = candY * width + candX;
    if (candIdx === startIdx || tileCode[startIdx] === 0 || trapBlocked[startIdx] !== 0) {
      return false;
    }

    ensureTrapGraphArtic();
    if (!allReqReachableInTrapGraph || requiredTargetMask[candIdx] === 1) {
      return false;
    }
    const candDisc = currentTrapArtic.disc[candIdx] ?? 0;
    if (candDisc > 0) {
      if (currentTrapArtic.isArticulation[candIdx] === 1) {
        return false;
      }
    } else {
      // Unreachable candidate fails iff it has any walkable non-blocked cardinal neighbor.
      if (
        (candY > 0 && tileCode[candIdx - width] !== 0 && trapBlocked[candIdx - width] === 0) ||
        (candX + 1 < width && tileCode[candIdx + 1] !== 0 && trapBlocked[candIdx + 1] === 0) ||
        (candY + 1 < height && tileCode[candIdx + width] !== 0 && trapBlocked[candIdx + width] === 0) ||
        (candX > 0 && tileCode[candIdx - 1] !== 0 && trapBlocked[candIdx - 1] === 0)
      ) {
        return false;
      }
    }

    // Joint optional-bypass invariant in G \ (activeTraps U eliteRooms).
    if (eliteRoomMask !== null && nonEliteRequiredTargets.length > 0) {
      if (eliteRoomMask[startIdx] === 1) {
        return false;
      }
      ensureEliteGraphArtic();
      if (!allNonEliteReqReachable || currentEliteDisc === null || eliteCutsReq === null || nonEliteReqMask === null) {
        return false;
      }
      if (
        (currentEliteDisc[candIdx] ?? 0) > 0 &&
        (nonEliteReqMask[candIdx] === 1 || eliteCutsReq[candIdx] === 1)
      ) {
        return false;
      }
    }

    trapBlocked[candIdx] = 1;
    return true;
  };

  const detourStamp = new Int32Array(totalTiles);
  const detourDistBuf = new Int32Array(totalTiles);
  const detourQueue = new Int32Array(totalTiles);
  const neighborScratch = new Int32Array(4);
  const neighborDxScratch = new Int32Array(4);
  const neighborDyScratch = new Int32Array(4);
  const detourEpochState = { value: 0 };

  // Protected rooms whose doorways must stay trap-free:
  // spawnRoom, stairsRoom (incl. 3F/5F Boss Hall), shrine rooms, vault rooms,
  // sanctuary rooms, altar rooms, and elite trial chambers.
  const protectedRooms: Room[] = [];
  for (const room of outputRooms) {
    const hasShrine = shrines.some((s) => pointInRoom(s.pos, room));
    const hasVault =
      vaults !== undefined && vaults.some((v) => pointInRoom(v.pos, room));
    const hasSanctuary =
      sanctuaries !== undefined &&
      sanctuaries.some((s) => pointInRoom(s.pos, room));
    const hasAltar =
      altars !== undefined && altars.some((a) => pointInRoom(a.pos, room));
    const hasEliteTrial =
      eliteTrials !== undefined &&
      eliteTrials.some((t) => pointInRoom(t.pos, room));
    if (
      room.id === spawnRoom.id ||
      room.id === stairsRoom.id ||
      room.kind === 'shrine' ||
      room.kind === 'elite' ||
      hasShrine ||
      hasVault ||
      hasSanctuary ||
      hasAltar ||
      hasEliteTrial
    ) {
      protectedRooms.push(room);
    }
  }

  // Computes max and min pairwise shortest-path distance among `cand`'s walkable
  // non-blocked cardinal neighbors in `G \ (T U {cand})`.
  const computeDetourSpan = (
    candX: number,
    candY: number,
    maxBfsDepth: number = Number.MAX_SAFE_INTEGER,
    knownConnected = false,
  ): GraphDetourSpan =>
    computeGraphDetourSpan(
      tiles,
      width,
      height,
      candX,
      candY,
      trapBlocked,
      detourStamp,
      detourDistBuf,
      detourQueue,
      neighborScratch,
      neighborDxScratch,
      neighborDyScratch,
      detourEpochState,
      tileCode,
      maxBfsDepth,
      knownConnected,
    );

  // Every tile on a 1-tile-wide degree-2 chain in G shares the exact same detourDist;
  // propagate once per chain to avoid redundant BFS traversals along long corridors.
  const chainDetourCache = new Int32Array(totalTiles);
  const lastRowStart = totalTiles - width;
  const maxX = width - 1;
  const propagateDegree2Chain = (startCell: number, detourVal: number): void => {
    chainDetourCache[startCell] = detourVal;
    const sx = startCell % width;
    const startDirs: number[] = [];
    if (startCell >= width && tileCode[startCell - width] !== 0) startDirs.push(startCell - width);
    if (sx < maxX && tileCode[startCell + 1] !== 0) startDirs.push(startCell + 1);
    if (startCell < lastRowStart && tileCode[startCell + width] !== 0) startDirs.push(startCell + width);
    if (sx > 0 && tileCode[startCell - 1] !== 0) startDirs.push(startCell - 1);

    for (let di = 0; di < startDirs.length; di++) {
      let cur = startDirs[di] ?? -1;
      if (cur < 0) continue;
      let prev = startCell;
      while (walkableDeg[cur] === 2 && chainDetourCache[cur] === 0) {
        chainDetourCache[cur] = detourVal;
        const cx = cur % width;
        let next = -1;
        if (cur >= width && cur - width !== prev && tileCode[cur - width] !== 0) {
          next = cur - width;
        } else if (cx < maxX && cur + 1 !== prev && tileCode[cur + 1] !== 0) {
          next = cur + 1;
        } else if (cur < lastRowStart && cur + width !== prev && tileCode[cur + width] !== 0) {
          next = cur + width;
        } else if (cx > 0 && cur - 1 !== prev && tileCode[cur - 1] !== 0) {
          next = cur - 1;
        }
        if (next < 0) {
          break;
        }
        prev = cur;
        cur = next;
      }
    }
  };

  interface TrapCandidate {
    readonly pos: Point;
    readonly idx: number;
    readonly routeDist: number;
    readonly detourDist: number;
    readonly minDetourDist: number;
    readonly isNarrowPassage: boolean;
    readonly isDoorway: boolean;
    readonly midDistDiff: number;
    readonly spawnDist: number;
    readonly spatialHash: number;
  }

  const trapCandidates: TrapCandidate[] = [];
  const multiDoorAltarFallbackCandidates: TrapCandidate[] = [];
  const hardProtectedFallbackRooms: Room[] = [];
  const softMultiDoorAltarRooms: Room[] = [];
  for (const room of protectedRooms) {
    const hasShrine = room.kind === 'shrine' || shrines.some((s) => pointInRoom(s.pos, room));
    const hasVault =
      room.kind === 'vault' ||
      (vaults !== undefined && vaults.some((v) => pointInRoom(v.pos, room)));
    const hasSanctuary =
      sanctuaries !== undefined &&
      sanctuaries.some((s) => pointInRoom(s.pos, room));
    const hasEliteTrial =
      room.kind === 'elite' ||
      (eliteTrials !== undefined &&
        eliteTrials.some((t) => pointInRoom(t.pos, room)));
    const isAltarOnly =
      room.id !== spawnRoom.id &&
      room.id !== stairsRoom.id &&
      !hasShrine &&
      !hasVault &&
      !hasSanctuary &&
      !hasEliteTrial &&
      (room.kind === 'altar' ||
        (altars !== undefined && altars.some((a) => pointInRoom(a.pos, room))));
    if (isAltarOnly && getRoomDoorways(room) >= 2) {
      softMultiDoorAltarRooms.push(room);
    } else {
      hardProtectedFallbackRooms.push(room);
    }
  }

  // Flatten unresolved encounter coords for fast manhattan < 2 check inside corridor loop.
  const activeEncX: number[] = [];
  const activeEncY: number[] = [];
  for (const enc of encounters) {
    if (!enc.resolved) {
      activeEncX.push(enc.pos.x);
      activeEncY.push(enc.pos.y);
    }
  }
  const activeEncCount = activeEncX.length;
  const playerHashMix = (playerPos.x * 83492791) ^ (stairsPos.y * 2971215073);

  for (let ci = 0; ci < interiorCorridorIndices.length; ci++) {
    const idx = interiorCorridorIndices[ci] ?? -1;
    if (idx < 0 || occupied[idx] !== 0) {
      continue;
    }
    const spawnDist = distFromSpawn[idx] ?? -1;
    if (spawnDist < 3) {
      continue;
    }
    if (isArticulation[idx] === 1) {
      continue;
    }
    const walkableNeighbors = walkableDeg[idx] ?? 0;
    if (walkableNeighbors < 2) {
      continue;
    }
    const x = idx % width;
    const y = (idx - x) / width;
    if (
      (x >= spawnRoom.x &&
        x < spawnRoom.x + spawnRoom.width &&
        y >= spawnRoom.y &&
        y < spawnRoom.y + spawnRoom.height) ||
      (x >= stairsRoom.x &&
        x < stairsRoom.x + stairsRoom.width &&
        y >= stairsRoom.y &&
        y < stairsRoom.y + stairsRoom.height)
    ) {
      continue;
    }
    let adjHardProtected = false;
    for (let ri = 0; ri < hardProtectedFallbackRooms.length; ri++) {
      const r = hardProtectedFallbackRooms[ri];
      if (
        r !== undefined &&
        (((x === r.x - 1 || x === r.x + r.width) && y >= r.y && y < r.y + r.height) ||
          ((y === r.y - 1 || y === r.y + r.height) && x >= r.x && x < r.x + r.width))
      ) {
        adjHardProtected = true;
        break;
      }
    }
    if (adjHardProtected) {
      continue;
    }
    let adjSoftProtected = false;
    for (let ri = 0; ri < softMultiDoorAltarRooms.length; ri++) {
      const r = softMultiDoorAltarRooms[ri];
      if (
        r !== undefined &&
        (((x === r.x - 1 || x === r.x + r.width) && y >= r.y && y < r.y + r.height) ||
          ((y === r.y - 1 || y === r.y + r.height) && x >= r.x && x < r.x + r.width))
      ) {
        adjSoftProtected = true;
        break;
      }
    }
    if (sanctuaries !== undefined) {
      let nearSanc = false;
      for (const s of sanctuaries) {
        if (Math.abs(x - s.pos.x) + Math.abs(y - s.pos.y) < 2) {
          nearSanc = true;
          break;
        }
      }
      if (nearSanc) continue;
    }
    let nearEnc = false;
    for (let ei = 0; ei < activeEncCount; ei++) {
      if (
        Math.abs(x - (activeEncX[ei] ?? 0)) + Math.abs(y - (activeEncY[ei] ?? 0)) < 2
      ) {
        nearEnc = true;
        break;
      }
    }
    if (nearEnc) {
      continue;
    }

    let span: GraphDetourSpan;
    if (walkableNeighbors === 2) {
      const cached = chainDetourCache[idx] ?? 0;
      if (cached > 0) {
        span = { maxDist: cached, minDist: cached };
      } else {
        span = computeDetourSpan(x, y);
        if (span.maxDist > 2) {
          propagateDegree2Chain(idx, span.maxDist);
        }
      }
    } else {
      span = computeDetourSpan(x, y);
    }

    // Reject cut-vertices (-1), 0-savings grazing corners (maxDist < 4),
    // and 2-wide side-lane / room-wall grazers (maxDist <= 4 via local 2x2 bypasses).
    if (span.maxDist < 4 || (span.maxDist <= 4 && span.minDist <= 2)) {
      continue;
    }

    const spatialHash =
      ((x * 73856093) ^ (y * 19349663) ^ playerHashMix) >>> 0;

    const trapCand: TrapCandidate = {
      pos: { x, y },
      idx,
      routeDist:
        Math.abs(x - playerPos.x) +
        Math.abs(y - playerPos.y) +
        Math.abs(x - stairsPos.x) +
        Math.abs(y - stairsPos.y),
      detourDist: span.maxDist,
      minDetourDist: span.minDist,
      isNarrowPassage: walkableNeighbors === 2,
      isDoorway:
        tileCode[idx - width] === 1 ||
        tileCode[idx + 1] === 1 ||
        tileCode[idx + width] === 1 ||
        tileCode[idx - 1] === 1,
      midDistDiff: Math.abs(spawnDist - idealMidDist),
      spawnDist,
      spatialHash,
    };
    if (adjSoftProtected) {
      multiDoorAltarFallbackCandidates.push(trapCand);
    } else {
      trapCandidates.push(trapCand);
    }
  }

  const compareTrapCandidates = (a: TrapCandidate, b: TrapCandidate): number => {
    const doorwayDiff = (a.isDoorway ? 1 : 0) - (b.isDoorway ? 1 : 0);
    if (doorwayDiff !== 0) return doorwayDiff;
    const narrowDiff = (a.isNarrowPassage ? 0 : 1) - (b.isNarrowPassage ? 0 : 1);
    if (narrowDiff !== 0) return narrowDiff;
    const minDetourTierDiff =
      (a.minDetourDist >= 4 ? 0 : 1) - (b.minDetourDist >= 4 ? 0 : 1);
    if (minDetourTierDiff !== 0) return minDetourTierDiff;
    const routeDiff = a.routeDist - b.routeDist;
    if (routeDiff !== 0) return routeDiff;
    const detourDiff = b.detourDist - a.detourDist;
    if (detourDiff !== 0) return detourDiff;
    const midDiff = a.midDistDiff - b.midDistDiff;
    if (midDiff !== 0) return midDiff;
    const spawnDiff = a.spawnDist - b.spawnDist;
    if (spawnDiff !== 0) return spawnDiff;
    const hashDiff = a.spatialHash - b.spatialHash;
    if (hashDiff !== 0) return hashDiff;
    return a.idx - b.idx;
  };

  trapCandidates.sort(compareTrapCandidates);

  // Profiled Vault-to-sentinel direct chase corridor protection (Audit 6b89 #1 + Audit D-3 + c115 #3):
  // single 2-BFS initialization (no duplicate initial `fullEpoch` or `computeGridDistances`),
  // early-exit BFS once all sentinels are reached, and per-candidate 4-bit policy evaluation cache
  // across `'strict'` / `'no_sever'` / `'no_spike'` / `'non_breaking'` passes (invalidated on trap commit),
  // trying clean multi-door Altar fallbacks before inflating Vault chase corridors, strictly
  // forbidding breaking a Vault's last direct sentinel OR last external direct sentinel, and
  // minimizing chase inflation under compact fallback. Zero legacy drift and zero extra RNG.
  type VaultTrapPolicy =
    | 'unrestricted'
    | 'strict'
    | 'no_sever'
    | 'no_spike'
    | 'non_breaking';
  interface VaultSentinelChaseEntry {
    readonly encIdx: number;
    readonly inRoom: boolean;
    readonly rawWalkDist: number;
    readonly baseFullSafeWalkDist: number;
    readonly hadDirectFullSafe: boolean;
    curTrapSafe: number;
    curFullSafe: number;
  }
  interface VaultChaseContext {
    readonly vaultIdx: number;
    readonly maxWalk: number;
    readonly maxBfsLimit: number;
    readonly inRoomSentinels: number;
    readonly sentinels: readonly VaultSentinelChaseEntry[];
    readonly uniqueSentinelIndices: readonly number[];
  }
  const vaultChaseContexts: VaultChaseContext[] = [];
  let staticPoiBlocked: Uint8Array | null = null;
  let vaultPathMask: Uint8Array | null = null;
  let vaultBfsStamp: Int32Array | null = null;
  let vaultBfsDist: Int32Array | null = null;
  let vaultBfsParent: Int32Array | null = null;
  let vaultBfsQueue: Int32Array | null = null;
  let vaultTargetStamp: Int32Array | null = null;
  let vaultBfsEpoch = 0;
  let vaultTargetEpoch = 0;
  let vaultChaseVersion = 1;
  let vaultTrapVer: Int32Array | null = null;
  let vaultTrapFlags: Uint8Array | null = null;
  let vaultFullVer: Int32Array | null = null;
  let vaultFullFlags: Uint8Array | null = null;

  const runBoundedVaultBfs = (
    startCell: number,
    maxLimit: number,
    extraBlockedIdx: number,
    useStaticPoiMask: boolean,
    recordParents: boolean,
    targetIndices: readonly number[] | null = null,
  ): number => {
    const stamp = vaultBfsStamp;
    const distBuf = vaultBfsDist;
    const queue = vaultBfsQueue;
    const parentBuf = vaultBfsParent;
    if (stamp === null || distBuf === null || queue === null) {
      return 0;
    }
    vaultBfsEpoch += 1;
    const epoch = vaultBfsEpoch;

    let remainingTargets = -1;
    let tEpoch = 0;
    const tStamp = vaultTargetStamp;
    if (targetIndices !== null && targetIndices.length > 0 && tStamp !== null) {
      vaultTargetEpoch += 1;
      tEpoch = vaultTargetEpoch;
      remainingTargets = 0;
      for (let ti = 0; ti < targetIndices.length; ti++) {
        const idx = targetIndices[ti] ?? -1;
        if (idx >= 0 && idx !== startCell && idx !== extraBlockedIdx && trapBlocked[idx] === 0) {
          if (tStamp[idx] !== tEpoch) {
            tStamp[idx] = tEpoch;
            remainingTargets++;
          }
        }
      }
      if (remainingTargets === 0) {
        stamp[startCell] = epoch;
        distBuf[startCell] = 0;
        if (recordParents && parentBuf !== null) {
          parentBuf[startCell] = -1;
        }
        return epoch;
      }
    }

    let head = 0;
    let tail = 0;
    stamp[startCell] = epoch;
    distBuf[startCell] = 0;
    if (recordParents && parentBuf !== null) {
      parentBuf[startCell] = -1;
    }
    queue[tail++] = startCell;

    const poiMask = useStaticPoiMask ? staticPoiBlocked : null;

    while (head < tail) {
      const cur: number = queue[head++] ?? -1;
      if (cur < 0) break;
      const curDist: number = distBuf[cur] ?? 0;
      if (curDist >= maxLimit) continue;
      const nextDist = curDist + 1;
      const cx = cur % width;

      // Up
      if (cur >= width) {
        const nIdx = cur - width;
        if (
          stamp[nIdx] !== epoch &&
          nIdx !== extraBlockedIdx &&
          trapBlocked[nIdx] === 0 &&
          tileCode[nIdx] !== 0 &&
          (poiMask === null || poiMask[nIdx] === 0 || nIdx === startCell)
        ) {
          stamp[nIdx] = epoch;
          distBuf[nIdx] = nextDist;
          if (recordParents && parentBuf !== null) {
            parentBuf[nIdx] = cur;
          }
          queue[tail++] = nIdx;
          if (remainingTargets > 0 && tStamp !== null && tStamp[nIdx] === tEpoch) {
            remainingTargets--;
            if (remainingTargets === 0) break;
          }
        }
      }
      // Right
      if (cx < maxX) {
        const nIdx = cur + 1;
        if (
          stamp[nIdx] !== epoch &&
          nIdx !== extraBlockedIdx &&
          trapBlocked[nIdx] === 0 &&
          tileCode[nIdx] !== 0 &&
          (poiMask === null || poiMask[nIdx] === 0 || nIdx === startCell)
        ) {
          stamp[nIdx] = epoch;
          distBuf[nIdx] = nextDist;
          if (recordParents && parentBuf !== null) {
            parentBuf[nIdx] = cur;
          }
          queue[tail++] = nIdx;
          if (remainingTargets > 0 && tStamp !== null && tStamp[nIdx] === tEpoch) {
            remainingTargets--;
            if (remainingTargets === 0) break;
          }
        }
      }
      // Down
      if (cur < lastRowStart) {
        const nIdx = cur + width;
        if (
          stamp[nIdx] !== epoch &&
          nIdx !== extraBlockedIdx &&
          trapBlocked[nIdx] === 0 &&
          tileCode[nIdx] !== 0 &&
          (poiMask === null || poiMask[nIdx] === 0 || nIdx === startCell)
        ) {
          stamp[nIdx] = epoch;
          distBuf[nIdx] = nextDist;
          if (recordParents && parentBuf !== null) {
            parentBuf[nIdx] = cur;
          }
          queue[tail++] = nIdx;
          if (remainingTargets > 0 && tStamp !== null && tStamp[nIdx] === tEpoch) {
            remainingTargets--;
            if (remainingTargets === 0) break;
          }
        }
      }
      // Left
      if (cx > 0) {
        const nIdx = cur - 1;
        if (
          stamp[nIdx] !== epoch &&
          nIdx !== extraBlockedIdx &&
          trapBlocked[nIdx] === 0 &&
          tileCode[nIdx] !== 0 &&
          (poiMask === null || poiMask[nIdx] === 0 || nIdx === startCell)
        ) {
          stamp[nIdx] = epoch;
          distBuf[nIdx] = nextDist;
          if (recordParents && parentBuf !== null) {
            parentBuf[nIdx] = cur;
          }
          queue[tail++] = nIdx;
          if (remainingTargets > 0 && tStamp !== null && tStamp[nIdx] === tEpoch) {
            remainingTargets--;
            if (remainingTargets === 0) break;
          }
        }
      }
    }
    return epoch;
  };

  const refreshVaultChasePaths = (): void => {
    if (
      vaultPathMask === null ||
      vaultBfsStamp === null ||
      vaultBfsDist === null ||
      vaultBfsParent === null
    ) {
      return;
    }
    vaultPathMask.fill(0);
    for (const ctx of vaultChaseContexts) {
      const trapEpoch = runBoundedVaultBfs(
        ctx.vaultIdx,
        ctx.maxBfsLimit,
        -1,
        false,
        true,
        ctx.uniqueSentinelIndices,
      );
      for (const s of ctx.sentinels) {
        if (vaultBfsStamp[s.encIdx] === trapEpoch) {
          s.curTrapSafe = vaultBfsDist[s.encIdx] ?? -1;
          let trace = s.encIdx;
          while (trace >= 0 && trace !== ctx.vaultIdx) {
            vaultPathMask[trace] = 1;
            trace = vaultBfsParent[trace] ?? -1;
          }
        } else {
          s.curTrapSafe = -1;
        }
      }
      const fullEpoch = runBoundedVaultBfs(
        ctx.vaultIdx,
        ctx.maxBfsLimit,
        -1,
        true,
        true,
        ctx.uniqueSentinelIndices,
      );
      for (const s of ctx.sentinels) {
        if (vaultBfsStamp[s.encIdx] === fullEpoch) {
          s.curFullSafe = vaultBfsDist[s.encIdx] ?? -1;
          let trace = s.encIdx;
          while (trace >= 0 && trace !== ctx.vaultIdx) {
            vaultPathMask[trace] = 1;
            trace = vaultBfsParent[trace] ?? -1;
          }
        } else {
          s.curFullSafe = -1;
        }
      }
    }
  };

  if (profile !== null && vaults !== undefined && vaults.length > 0) {
    const poiMask = new Uint8Array(totalTiles);
    const stIdx = stairsPos.y * width + stairsPos.x;
    if (stIdx >= 0 && stIdx < totalTiles) poiMask[stIdx] = 1;
    for (const sh of shrines) {
      if (!sh.claimed) {
        const i = sh.pos.y * width + sh.pos.x;
        if (i >= 0 && i < totalTiles) poiMask[i] = 1;
      }
    }
    if (sanctuaries !== undefined) {
      for (const sc of sanctuaries) {
        if (!sc.used) {
          const i = sc.pos.y * width + sc.pos.x;
          if (i >= 0 && i < totalTiles) poiMask[i] = 1;
        }
      }
    }
    if (altars !== undefined) {
      for (const a of altars) {
        if (!a.used) {
          const i = a.pos.y * width + a.pos.x;
          if (i >= 0 && i < totalTiles) poiMask[i] = 1;
        }
      }
    }
    if (eliteTrials !== undefined) {
      for (const et of eliteTrials) {
        if (!et.resolved) {
          const i = et.pos.y * width + et.pos.x;
          if (i >= 0 && i < totalTiles) poiMask[i] = 1;
        }
      }
    }
    for (const v of vaults) {
      if (!v.opened) {
        const i = v.pos.y * width + v.pos.x;
        if (i >= 0 && i < totalTiles) poiMask[i] = 1;
      }
    }
    staticPoiBlocked = poiMask;
    vaultBfsStamp = new Int32Array(totalTiles);
    vaultBfsDist = new Int32Array(totalTiles);
    vaultBfsParent = new Int32Array(totalTiles);
    vaultBfsQueue = new Int32Array(totalTiles);
    vaultTargetStamp = new Int32Array(totalTiles);
    const initialPathMask = new Uint8Array(totalTiles);

    for (const vault of vaults) {
      const maxWalk = vault.alertRadius + VAULT_ALERT_WALK_SLACK;
      const vaultIdx = vault.pos.y * width + vault.pos.x;
      const vaultRoom = outputRooms.find((r) => pointInRoom(vault.pos, r));
      // Single initial trap-free BFS (replaces separate `computeGridDistances` + duplicate `refreshVaultChasePaths`).
      const rawEpoch = runBoundedVaultBfs(vaultIdx, maxWalk, -1, false, true, null);
      const rawEntries: {
        readonly encIdx: number;
        readonly inRoom: boolean;
        readonly rawWalkDist: number;
      }[] = [];
      let maxRaw = 0;
      for (const enc of encounters) {
        if (!isStep10AlertableVaultSentinel(enc, vault.pos, vault.alertRadius)) {
          continue;
        }
        const encIdx = enc.pos.y * width + enc.pos.x;
        const d =
          vaultBfsStamp[encIdx] === rawEpoch ? (vaultBfsDist[encIdx] ?? -1) : -1;
        if (d >= 0 && d <= maxWalk) {
          rawEntries.push({
            encIdx,
            inRoom: vaultRoom !== undefined && pointInRoom(enc.pos, vaultRoom),
            rawWalkDist: d,
          });
          if (d > maxRaw) maxRaw = d;
        }
      }
      if (rawEntries.length === 0) continue;

      // Trace initial trap-safe sentinel paths directly into `initialPathMask`.
      const uniqueSentinelIndices: number[] = [];
      for (const entry of rawEntries) {
        uniqueSentinelIndices.push(entry.encIdx);
        let trace = entry.encIdx;
        while (trace >= 0 && trace !== vaultIdx) {
          initialPathMask[trace] = 1;
          trace = vaultBfsParent[trace] ?? -1;
        }
      }

      const maxBfsLimit = Math.max(maxWalk, maxRaw + 9);
      // Single initial full-safe BFS (records parents and populates `baseFullSafeWalkDist` + `initialPathMask` in one pass).
      const fullEpoch = runBoundedVaultBfs(
        vaultIdx,
        maxBfsLimit,
        -1,
        true,
        true,
        uniqueSentinelIndices,
      );
      const sentinels: VaultSentinelChaseEntry[] = rawEntries.map((entry) => {
        const reached = vaultBfsStamp !== null && vaultBfsStamp[entry.encIdx] === fullEpoch;
        const baseFull =
          reached && vaultBfsDist !== null
            ? (vaultBfsDist[entry.encIdx] ?? -1)
            : -1;
        if (reached && vaultBfsParent !== null) {
          let trace = entry.encIdx;
          while (trace >= 0 && trace !== vaultIdx) {
            initialPathMask[trace] = 1;
            trace = vaultBfsParent[trace] ?? -1;
          }
        }
        return {
          encIdx: entry.encIdx,
          inRoom: entry.inRoom,
          rawWalkDist: entry.rawWalkDist,
          baseFullSafeWalkDist: baseFull,
          hadDirectFullSafe: baseFull >= 0 && baseFull <= maxWalk,
          curTrapSafe: entry.rawWalkDist,
          curFullSafe: baseFull,
        };
      });
      let inRoomSentinels = 0;
      if (vaultRoom !== undefined) {
        let fullDist: Int32Array | undefined;
        for (const s of sentinels) {
          if (!s.inRoom) continue;
          if (fullDist === undefined) {
            fullDist = new Int32Array(totalTiles).fill(-1);
          }
          fullDist[s.encIdx] = s.baseFullSafeWalkDist;
        }
        inRoomSentinels =
          fullDist !== undefined
            ? countStep10InRoomVaultSentinels(
                encounters,
                vaultRoom,
                vault,
                fullDist,
                width,
                maxWalk,
              )
            : 0;
      }
      vaultChaseContexts.push({
        vaultIdx,
        maxWalk,
        maxBfsLimit,
        inRoomSentinels,
        sentinels,
        uniqueSentinelIndices,
      });
    }

    if (vaultChaseContexts.length > 0) {
      vaultPathMask = initialPathMask;
      vaultTrapVer = new Int32Array(totalTiles);
      vaultTrapFlags = new Uint8Array(totalTiles);
      vaultFullVer = new Int32Array(totalTiles);
      vaultFullFlags = new Uint8Array(totalTiles);
    }
  }

  const passesVaultChasePolicy = (
    candIdx: number,
    policy: VaultTrapPolicy,
  ): boolean => {
    if (
      policy === 'unrestricted' ||
      vaultChaseContexts.length === 0 ||
      vaultPathMask === null ||
      vaultBfsStamp === null ||
      vaultBfsDist === null ||
      vaultTrapVer === null ||
      vaultTrapFlags === null ||
      vaultFullVer === null ||
      vaultFullFlags === null ||
      vaultPathMask[candIdx] === 0
    ) {
      return true;
    }

    // 4-bit policy bitmask hierarchy:
    // bit0 (1) = breaksLast (last direct sentinel when inRoomSentinels===0 OR last external direct sentinel),
    // bit1 (2) = anySpike (>= +10 chase spike),
    // bit2 (4) = anySever (exceeds maxWalk),
    // bit3 (8) = anyInflated (exceeds baseline walk dist).
    const failMask =
      policy === 'strict'
        ? 15
        : policy === 'no_sever'
          ? 7
          : policy === 'no_spike'
            ? 3
            : 1;

    if (vaultTrapVer[candIdx] !== vaultChaseVersion) {
      let tFlags = 0;
      for (const ctx of vaultChaseContexts) {
        const trapEpoch = runBoundedVaultBfs(
          ctx.vaultIdx,
          ctx.maxBfsLimit,
          candIdx,
          false,
          false,
          ctx.uniqueSentinelIndices,
        );
        let prevTrapDirect = 0;
        let nextTrapDirect = 0;
        let prevExtTrapDirect = 0;
        let nextExtTrapDirect = 0;
        let anySpike = false;
        let anySever = false;
        let anyInflated = false;

        for (const s of ctx.sentinels) {
          if (s.curTrapSafe >= 0 && s.curTrapSafe <= ctx.maxWalk) {
            prevTrapDirect += 1;
            if (!s.inRoom) {
              prevExtTrapDirect += 1;
            }
          }
          const nextTrap =
            vaultBfsStamp[s.encIdx] === trapEpoch
              ? (vaultBfsDist[s.encIdx] ?? -1)
              : -1;
          if (nextTrap >= 0 && nextTrap <= ctx.maxWalk) {
            nextTrapDirect += 1;
            if (!s.inRoom) {
              nextExtTrapDirect += 1;
            }
          } else {
            anySever = true;
          }
          if (nextTrap < 0 || nextTrap >= s.rawWalkDist + 10) {
            anySpike = true;
          }
          if (nextTrap < 0 || nextTrap > s.rawWalkDist) {
            anyInflated = true;
          }
        }
        if (
          (ctx.inRoomSentinels === 0 && prevTrapDirect > 0 && nextTrapDirect === 0) ||
          (prevExtTrapDirect > 0 && nextExtTrapDirect === 0)
        ) {
          tFlags |= 1;
        }
        if (anySpike) {
          tFlags |= 2;
        }
        if (anySever) {
          tFlags |= 4;
        }
        if (anyInflated) {
          tFlags |= 8;
        }
      }
      vaultTrapVer[candIdx] = vaultChaseVersion;
      vaultTrapFlags[candIdx] = tFlags;
    }

    if (((vaultTrapFlags[candIdx] ?? 0) & failMask) !== 0) {
      return false;
    }

    if (vaultFullVer[candIdx] !== vaultChaseVersion) {
      let fFlags = 0;
      for (const ctx of vaultChaseContexts) {
        const fullEpoch = runBoundedVaultBfs(
          ctx.vaultIdx,
          ctx.maxBfsLimit,
          candIdx,
          true,
          false,
          ctx.uniqueSentinelIndices,
        );
        let prevFullDirect = 0;
        let nextFullDirect = 0;
        let prevExtFullDirect = 0;
        let nextExtFullDirect = 0;
        let anySpike = false;
        let anySever = false;
        let anyInflated = false;
        for (const s of ctx.sentinels) {
          if (!s.hadDirectFullSafe) continue;
          if (s.curFullSafe >= 0 && s.curFullSafe <= ctx.maxWalk) {
            prevFullDirect += 1;
            if (!s.inRoom) {
              prevExtFullDirect += 1;
            }
          }
          const nextFull =
            vaultBfsStamp[s.encIdx] === fullEpoch
              ? (vaultBfsDist[s.encIdx] ?? -1)
              : -1;
          if (nextFull >= 0 && nextFull <= ctx.maxWalk) {
            nextFullDirect += 1;
            if (!s.inRoom) {
              nextExtFullDirect += 1;
            }
          } else {
            anySever = true;
          }
          if (nextFull < 0 || nextFull >= s.rawWalkDist + 10) {
            anySpike = true;
          }
          if (nextFull < 0 || nextFull > s.baseFullSafeWalkDist) {
            anyInflated = true;
          }
        }
        if (
          (ctx.inRoomSentinels === 0 && prevFullDirect > 0 && nextFullDirect === 0) ||
          (prevExtFullDirect > 0 && nextExtFullDirect === 0)
        ) {
          fFlags |= 1;
        }
        if (anySpike) {
          fFlags |= 2;
        }
        if (anySever) {
          fFlags |= 4;
        }
        if (anyInflated) {
          fFlags |= 8;
        }
      }
      vaultFullVer[candIdx] = vaultChaseVersion;
      vaultFullFlags[candIdx] = fFlags;
    }

    return ((vaultFullFlags[candIdx] ?? 0) & failMask) === 0;
  };

  const sortCandidatesByMinVaultInflation = (
    list: readonly TrapCandidate[],
  ): readonly TrapCandidate[] => {
    if (
      list.length <= 1 ||
      vaultChaseContexts.length === 0 ||
      vaultPathMask === null ||
      vaultBfsStamp === null ||
      vaultBfsDist === null
    ) {
      return list;
    }
    const scored = list.map((cand) => {
      if (vaultPathMask[cand.idx] === 0) {
        return { cand, maxTrapInfl: 0, maxFullInfl: 0 };
      }
      let maxTrapInfl = 0;
      let maxFullInfl = 0;
      for (const ctx of vaultChaseContexts) {
        const trapEpoch = runBoundedVaultBfs(
          ctx.vaultIdx,
          totalTiles,
          cand.idx,
          false,
          false,
          ctx.uniqueSentinelIndices,
        );
        for (const s of ctx.sentinels) {
          const nextTrap =
            vaultBfsStamp[s.encIdx] === trapEpoch
              ? (vaultBfsDist[s.encIdx] ?? -1)
              : -1;
          const infl =
            nextTrap < 0
              ? Number.MAX_SAFE_INTEGER
              : Math.max(0, nextTrap - s.rawWalkDist);
          if (infl > maxTrapInfl) {
            maxTrapInfl = infl;
          }
        }
        const fullEpoch = runBoundedVaultBfs(
          ctx.vaultIdx,
          totalTiles,
          cand.idx,
          true,
          false,
          ctx.uniqueSentinelIndices,
        );
        for (const s of ctx.sentinels) {
          if (!s.hadDirectFullSafe) continue;
          const nextFull =
            vaultBfsStamp[s.encIdx] === fullEpoch
              ? (vaultBfsDist[s.encIdx] ?? -1)
              : -1;
          const infl =
            nextFull < 0
              ? Number.MAX_SAFE_INTEGER
              : Math.max(0, nextFull - s.baseFullSafeWalkDist);
          if (infl > maxFullInfl) {
            maxFullInfl = infl;
          }
        }
      }
      return { cand, maxTrapInfl, maxFullInfl };
    });
    scored.sort((a, b) => {
      const trapDiff = a.maxTrapInfl - b.maxTrapInfl;
      if (trapDiff !== 0) return trapDiff;
      const fullDiff = a.maxFullInfl - b.maxFullInfl;
      if (fullDiff !== 0) return fullDiff;
      return compareTrapCandidates(a.cand, b.cand);
    });
    return scored.map((entry) => entry.cand);
  };

  const tryCommitCandidatesFrom = (
    candidatesList: readonly TrapCandidate[],
    minSpawnDist: number,
    maxSpawnDist: number,
    maxTraps: number = targetTraps,
    vaultPolicy: VaultTrapPolicy = 'unrestricted',
  ): void => {
    for (const cand of candidatesList) {
      if (placedTraps.length >= maxTraps) {
        break;
      }
      if (cand.spawnDist < minSpawnDist || cand.spawnDist > maxSpawnDist) {
        continue;
      }
      if (occupied[cand.idx] !== 0) {
        continue;
      }
      let wellSpaced = true;
      for (const prev of placedTraps) {
        if (manhattan(cand.pos, prev.pos) < 4) {
          wellSpaced = false;
          break;
        }
      }
      if (!wellSpaced) {
        continue;
      }
      if (!passesVaultChasePolicy(cand.idx, vaultPolicy)) {
        continue;
      }
      if (!preservesTrapFreeConnectivity(cand.pos.x, cand.pos.y)) {
        continue;
      }
      // Defense-in-depth live check on G \ (T U {cand}) to guarantee genuine shortcut span.
      // `preservesTrapFreeConnectivity` just guaranteed all non-blocked walkable cardinal
      // neighbors of `cand` stay mutually connected, so depth-4 bounded check is 100% exact.
      const liveSpan = computeDetourSpan(cand.pos.x, cand.pos.y, 4, true);
      if (
        liveSpan.maxDist < 4 ||
        (liveSpan.maxDist <= 4 && liveSpan.minDist <= 2)
      ) {
        trapBlocked[cand.idx] = 0;
        continue;
      }

      occupied[cand.idx] = 1;
      if (combinedEliteMask !== null) {
        combinedEliteMask[cand.idx] = 1;
      }
      trapGraphVersion += 1;
      vaultChaseVersion += 1;
      const trapOrdinal = placedTraps.length;
      const layoutHash = computeTrapLayoutHash(
        playerPos,
        stairsPos,
        cand.pos,
        outputRooms.length,
        trapOrdinal,
        floorIndex,
      );
      placedTraps.push({
        id: `trap_f${floorIndex}_${trapOrdinal}`,
        pos: cand.pos,
        kind: selectTrapKind(floorIndex, trapOrdinal, layoutHash),
        triggered: false,
        disarmed: false,
        visible: true,
      });
      if (vaultPathMask !== null && vaultPathMask[cand.idx] === 1) {
        refreshVaultChasePaths();
      }
    }
  };

  const hasVaultChaseGuard = vaultChaseContexts.length > 0;
  const isCompactMap = width <= 24 && height <= 18;

  // Pass 1: Standard spacing from spawn (>= 5 steps), real shortcut savings (detourDist >= 4),
  // and strict avoidance of protected-room doorways & encounter-adjacent ambush stacking.
  if (hasVaultChaseGuard) {
    tryCommitCandidatesFrom(trapCandidates, 5, Number.MAX_SAFE_INTEGER, targetTraps, 'strict');
    if (placedTraps.length < targetTraps) {
      tryCommitCandidatesFrom(
        trapCandidates,
        5,
        Number.MAX_SAFE_INTEGER,
        targetTraps,
        'no_sever',
      );
    }
  } else {
    tryCommitCandidatesFrom(trapCandidates, 5, Number.MAX_SAFE_INTEGER);
  }

  // Pass 2: Relax spawn distance to 3..4 on genuinely compact maps (both dimensions compact)
  // or if Pass 1 placed 0 traps, still strictly enforcing all doorway, sanctuary, encounter,
  // and detour-savings invariants.
  if (
    placedTraps.length === 0 ||
    (isCompactMap && placedTraps.length < targetTraps)
  ) {
    const pass2Max = isCompactMap ? targetTraps : 1;
    if (hasVaultChaseGuard) {
      tryCommitCandidatesFrom(trapCandidates, 3, 4, pass2Max, 'strict');
      if (placedTraps.length < pass2Max) {
        tryCommitCandidatesFrom(trapCandidates, 3, 4, pass2Max, 'no_sever');
      }
    } else {
      tryCommitCandidatesFrom(trapCandidates, 3, 4, pass2Max);
    }
  }

  // Zero-trap fallback cascade when Pass 1 + Pass 2 placed 0 traps (Audit c115 #3):
  // When `hasVaultChaseGuard` is active, prefer clean multi-door Altar corridors
  // (`Pass 3 ['strict', 'no_sever']`) before any Vault-chase-inflating candidate,
  // then enforce `'no_spike'` (`Pass 2.5 ['no_spike']` -> `Pass 3 ['no_spike']`)
  // sorted by minimal max chase inflation, and finally allow `'non_breaking'`
  // (`Pass 2.5 ['non_breaking']` -> `Pass 3 ['non_breaking']`) sorted by minimal
  // max chase inflation on compact maps only (still strictly forbidding breaking
  // a Vault's last direct sentinel or last external direct sentinel).
  if (placedTraps.length === 0) {
    if (multiDoorAltarFallbackCandidates.length > 0) {
      multiDoorAltarFallbackCandidates.sort(compareTrapCandidates);
    }
    if (hasVaultChaseGuard) {
      if (multiDoorAltarFallbackCandidates.length > 0) {
        const cleanAltarPolicies: readonly VaultTrapPolicy[] = ['strict', 'no_sever'];
        for (const policy of cleanAltarPolicies) {
          if (placedTraps.length > 0) break;
          tryCommitCandidatesFrom(
            multiDoorAltarFallbackCandidates,
            5,
            Number.MAX_SAFE_INTEGER,
            1,
            policy,
          );
          if (placedTraps.length === 0) {
            tryCommitCandidatesFrom(
              multiDoorAltarFallbackCandidates,
              3,
              4,
              1,
              policy,
            );
          }
        }
      }

      if (placedTraps.length === 0) {
        const minInflTrapCandidates =
          sortCandidatesByMinVaultInflation(trapCandidates);

        // Pass 2.5 ['no_spike']
        tryCommitCandidatesFrom(
          minInflTrapCandidates,
          5,
          Number.MAX_SAFE_INTEGER,
          1,
          'no_spike',
        );
        if (placedTraps.length === 0) {
          tryCommitCandidatesFrom(minInflTrapCandidates, 3, 4, 1, 'no_spike');
        }

        // Compute `minInflAltarCandidates` lazily only when Pass 2.5 ['no_spike'] placed 0 traps.
        const minInflAltarCandidates =
          placedTraps.length === 0 && multiDoorAltarFallbackCandidates.length > 0
            ? sortCandidatesByMinVaultInflation(multiDoorAltarFallbackCandidates)
            : [];

        // Pass 3 ['no_spike']
        if (placedTraps.length === 0 && minInflAltarCandidates.length > 0) {
          tryCommitCandidatesFrom(
            minInflAltarCandidates,
            5,
            Number.MAX_SAFE_INTEGER,
            1,
            'no_spike',
          );
          if (placedTraps.length === 0) {
            tryCommitCandidatesFrom(minInflAltarCandidates, 3, 4, 1, 'no_spike');
          }
        }

        // Pass 2.5 ['non_breaking'] -> Pass 3 ['non_breaking'] on compact maps only.
        if (isCompactMap && placedTraps.length === 0) {
          tryCommitCandidatesFrom(
            minInflTrapCandidates,
            5,
            Number.MAX_SAFE_INTEGER,
            1,
            'non_breaking',
          );
          if (placedTraps.length === 0) {
            tryCommitCandidatesFrom(minInflTrapCandidates, 3, 4, 1, 'non_breaking');
          }
          if (placedTraps.length === 0 && minInflAltarCandidates.length > 0) {
            tryCommitCandidatesFrom(
              minInflAltarCandidates,
              5,
              Number.MAX_SAFE_INTEGER,
              1,
              'non_breaking',
            );
            if (placedTraps.length === 0) {
              tryCommitCandidatesFrom(
                minInflAltarCandidates,
                3,
                4,
                1,
                'non_breaking',
              );
            }
          }
        }
      }
    } else if (multiDoorAltarFallbackCandidates.length > 0) {
      tryCommitCandidatesFrom(
        multiDoorAltarFallbackCandidates,
        5,
        Number.MAX_SAFE_INTEGER,
        1,
      );
      if (placedTraps.length === 0) {
        tryCommitCandidatesFrom(multiDoorAltarFallbackCandidates, 3, 4, 1);
      }
    }
  }

  return placedTraps;
}

interface Step97SecretRoomParams {
  readonly width: number;
  readonly height: number;
  readonly floorIndex: number;
  readonly isBossFloor: boolean;
  readonly tiles: TileKind[];
  readonly tileCode: Uint8Array;
  readonly staticRoomIdxByTile: Int32Array;
  readonly occupied: Uint8Array;
  readonly distFromSpawn: Int32Array;
  readonly maxWalkDist: number;
  readonly visible: readonly boolean[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly spawnRoom: Room;
  readonly stairsRoom: Room;
  readonly outputRooms: readonly Room[];
  readonly encounters: readonly EncounterNode[];
  readonly traps: readonly TrapNode[] | undefined;
}

function placeStep97SecretRooms(
  params: Step97SecretRoomParams,
): readonly SecretRoomNode[] {
  const {
    width,
    height,
    floorIndex,
    isBossFloor,
    tiles,
    tileCode,
    staticRoomIdxByTile,
    occupied,
    distFromSpawn,
    maxWalkDist,
    visible,
    playerPos,
    stairsPos,
    spawnRoom,
    stairsRoom,
    outputRooms,
    encounters,
    traps,
  } = params;

  const totalTiles = width * height;
  const safeBlocked = new Uint8Array(totalTiles);

  for (let ri = 0; ri < outputRooms.length; ri++) {
    const room = outputRooms[ri];
    if (room === undefined || room.kind !== 'elite') continue;
    const rx0 = Math.max(0, room.x);
    const ry0 = Math.max(0, room.y);
    const rx1 = Math.min(width, room.x + room.width);
    const ry1 = Math.min(height, room.y + room.height);
    for (let ry = ry0; ry < ry1; ry++) {
      const rowOff = ry * width;
      for (let rx = rx0; rx < rx1; rx++) {
        safeBlocked[rowOff + rx] = 1;
      }
    }
  }

  if (traps !== undefined) {
    for (const trap of traps) {
      if (!trap.triggered && !trap.disarmed) {
        const tIdx = trap.pos.y * width + trap.pos.x;
        if (tIdx >= 0 && tIdx < totalTiles) {
          safeBlocked[tIdx] = 1;
        }
      }
    }
  }

  // Joint trap-free + non-elite reachability from playerPos guarantees
  // trap-free bypass, elite-room bypass, and joint trap+elite bypass.
  const safeReachable = new Uint8Array(totalTiles);
  const startIdx = playerPos.y * width + playerPos.x;
  if (
    startIdx >= 0 &&
    startIdx < totalTiles &&
    tileCode[startIdx] !== 0 &&
    safeBlocked[startIdx] === 0
  ) {
    const bfsQueue = new Int32Array(totalTiles);
    const lastRowStart = totalTiles - width;
    const maxX = width - 1;
    let head = 0;
    let tail = 0;
    safeReachable[startIdx] = 1;
    bfsQueue[tail++] = startIdx;

    while (head < tail) {
      const cur = bfsQueue[head++] ?? -1;
      if (cur < 0) break;
      const cx = cur % width;
      if (cur >= width) {
        const nIdx = cur - width;
        if (safeReachable[nIdx] === 0 && safeBlocked[nIdx] === 0 && tileCode[nIdx] !== 0) {
          safeReachable[nIdx] = 1;
          bfsQueue[tail++] = nIdx;
        }
      }
      if (cx < maxX) {
        const nIdx = cur + 1;
        if (safeReachable[nIdx] === 0 && safeBlocked[nIdx] === 0 && tileCode[nIdx] !== 0) {
          safeReachable[nIdx] = 1;
          bfsQueue[tail++] = nIdx;
        }
      }
      if (cur < lastRowStart) {
        const nIdx = cur + width;
        if (safeReachable[nIdx] === 0 && safeBlocked[nIdx] === 0 && tileCode[nIdx] !== 0) {
          safeReachable[nIdx] = 1;
          bfsQueue[tail++] = nIdx;
        }
      }
      if (cx > 0) {
        const nIdx = cur - 1;
        if (safeReachable[nIdx] === 0 && safeBlocked[nIdx] === 0 && tileCode[nIdx] !== 0) {
          safeReachable[nIdx] = 1;
          bfsQueue[tail++] = nIdx;
        }
      }
    }
  }

  const minIdealWalk = Math.max(5, Math.floor((maxWalkDist * 3) / 10));
  const maxIdealWalk = Math.max(minIdealWalk, Math.floor((maxWalkDist * 17 + 19) / 20));

  // Pre-collect unresolved encounter coordinates for fast inline Manhattan checks.
  const activeEncX: number[] = [];
  const activeEncY: number[] = [];
  for (const enc of encounters) {
    if (!enc.resolved) {
      activeEncX.push(enc.pos.x);
      activeEncY.push(enc.pos.y);
    }
  }
  const activeEncCount = activeEncX.length;

  interface SecretRoomCandidate {
    readonly crackedWallPos: Point;
    readonly rx0: number;
    readonly rx1: number;
    readonly ry0: number;
    readonly ry1: number;
    readonly dirIdx: number;
    readonly tier5: number;
    readonly entryUnoccupied: 0 | 1;
    readonly sizeGroup: 0 | 1 | 2;
    readonly entryKindRank: 0 | 1;
    readonly shapeRank: number;
    readonly spatialHash: number;
  }

  let bestCandidate: SecretRoomCandidate | undefined;
  let bestTier5 = Number.MAX_SAFE_INTEGER;

  const floorShapeHash = computeSecretRoomLayoutHash(
    floorIndex,
    outputRooms.length,
    playerPos,
    stairsPos,
    { x: width, y: height },
    0,
  );
  const floorShapeStyle = floorShapeHash % 3;
  const preferCorridorEntry = ((floorShapeHash >>> 3) % 10) < 4;
  const shapeTableEven =
    SECRET_CHAMBER_SHAPE_TABLES[floorShapeStyle * 2] ??
    SECRET_CHAMBER_SHAPE_TABLES[0] ??
    [];
  const shapeTableOdd =
    SECRET_CHAMBER_SHAPE_TABLES[floorShapeStyle * 2 + 1] ?? shapeTableEven;
  const hashBaseMix =
    Math.imul(floorIndex, 2971215073) ^
    Math.imul((playerPos.x << 8) ^ playerPos.y, 16777619) ^
    Math.imul((stairsPos.x << 8) ^ stairsPos.y, 2654435761);
  const spawnX0 = spawnRoom.x;
  const spawnX1 = spawnRoom.x + spawnRoom.width;
  const spawnY0 = spawnRoom.y;
  const spawnY1 = spawnRoom.y + spawnRoom.height;
  const numRooms = outputRooms.length;
  const maxWx = width - 2;
  const maxWy = height - 2;

  for (let wy = 1; wy <= maxWy; wy++) {
    const rowOff = wy * width;
    for (let wx = 1; wx <= maxWx; wx++) {
      const cwIdx = rowOff + wx;
      if (
        tileCode[cwIdx] !== 0 ||
        staticRoomIdxByTile[cwIdx] !== -1 ||
        occupied[cwIdx] !== 0
      ) {
        continue;
      }
      // Fast wall-neighbor skip: a wall can only be a crackedWallPos if at least one
      // cardinal neighbor is safeReachable. Skips ~80% of solid rock tiles in 1 check.
      if (
        safeReachable[cwIdx - width] === 0 &&
        safeReachable[cwIdx + 1] === 0 &&
        safeReachable[cwIdx + width] === 0 &&
        safeReachable[cwIdx - 1] === 0
      ) {
        continue;
      }

      const hiddenAtTurn0: 0 | 1 = visible[cwIdx] === true ? 1 : 0;

      for (let dirIdx = 0; dirIdx < 4; dirIdx++) {
        const dx = dirIdx === 1 ? 1 : dirIdx === 3 ? -1 : 0;
        const dy = dirIdx === 2 ? 1 : dirIdx === 0 ? -1 : 0;
        const mainX = wx - dx;
        const mainY = wy - dy;
        const mainIdx = mainY * width + mainX;
        const mainCode = tileCode[mainIdx] ?? 0;
        if ((mainCode !== 1 && mainCode !== 2) || safeReachable[mainIdx] !== 1) {
          continue;
        }
        if (numRooms >= 2 && occupied[mainIdx] !== 0) {
          continue;
        }
        const mainRoomIdx = staticRoomIdxByTile[mainIdx] ?? -1;
        const mainRoom = mainRoomIdx >= 0 ? outputRooms[mainRoomIdx] : undefined;
        if (
          mainRoom !== undefined &&
          ((numRooms >= 2 && mainRoom.id === spawnRoom.id) ||
            (isBossFloor && mainRoom.id === stairsRoom.id))
        ) {
          continue;
        }

        // Perpendicular flanks must both be solid walls outside any room.
        const perpX = -dy;
        const perpY = dx;
        const flankAIdx = (wy + perpY) * width + (wx + perpX);
        const flankBIdx = (wy - perpY) * width + (wx - perpX);
        if (
          tileCode[flankAIdx] !== 0 ||
          staticRoomIdxByTile[flankAIdx] !== -1 ||
          tileCode[flankBIdx] !== 0 ||
          staticRoomIdxByTile[flankBIdx] !== -1
        ) {
          continue;
        }

        // Forward tile into chamber must be strictly interior solid rock outside all rooms.
        const entryX = wx + dx;
        const entryY = wy + dy;
        if (entryX < 1 || entryX > maxWx || entryY < 1 || entryY > maxWy) {
          continue;
        }
        const entryIdx = entryY * width + entryX;
        if (
          tileCode[entryIdx] !== 0 ||
          staticRoomIdxByTile[entryIdx] !== -1 ||
          occupied[entryIdx] !== 0 ||
          visible[entryIdx] === true
        ) {
          continue;
        }

        // Exact top-5 lexicographic pruning BEFORE shape rectangle validation:
        // none of the top 5 sort keys depend on matchedShape, so any candidate
        // strictly worse than `bestTier5` can never beat `bestCandidate`.
        const walkDist = distFromSpawn[mainIdx] ?? 0;
        const isSpawnOrStairsRoom =
          mainRoom !== undefined &&
          (mainRoom.id === spawnRoom.id || mainRoom.id === stairsRoom.id);
        const isSpawnAdjacentCorridor =
          mainRoom === undefined &&
          (((mainX === spawnX0 - 1 || mainX === spawnX1) &&
            mainY >= spawnY0 &&
            mainY < spawnY1) ||
            ((mainY === spawnY0 - 1 || mainY === spawnY1) &&
              mainX >= spawnX0 &&
              mainX < spawnX1));
        const outsideSpawnAndStairs: 0 | 1 =
          isSpawnOrStairsRoom || isSpawnAdjacentCorridor || walkDist < 5 ? 1 : 0;
        const entryUnoccupied: 0 | 1 = occupied[mainIdx] === 0 ? 0 : 1;
        let safeFromEnc: 0 | 1 = 0;
        for (let ei = 0; ei < activeEncCount; ei++) {
          if (
            Math.abs(mainX - (activeEncX[ei] ?? 0)) +
              Math.abs(mainY - (activeEncY[ei] ?? 0)) <
            2
          ) {
            safeFromEnc = 1;
            break;
          }
        }
        const depthTier: 0 | 1 =
          walkDist >= minIdealWalk && walkDist <= maxIdealWalk ? 0 : 1;
        const tier5 =
          (entryUnoccupied << 4) |
          (outsideSpawnAndStairs << 3) |
          (safeFromEnc << 2) |
          (hiddenAtTurn0 << 1) |
          depthTier;
        if (tier5 > bestTier5) {
          continue;
        }

        // Pick the highest-ranked rectangular chamber shape for this floor's
        // deterministic cozy silhouette style (2x3 wide, 3x2 deep, or 2x2 square)
        // that satisfies the strict 8-way perimeter seal behind crackedWallPos.
        let matchedShape: SecretChamberShape | undefined;
        let matchedRx0 = 0;
        let matchedRx1 = 0;
        let matchedRy0 = 0;
        let matchedRy1 = 0;
        const shapesForCandidate =
          ((wx ^ wy ^ dirIdx ^ floorIndex) & 1) === 0
            ? shapeTableEven
            : shapeTableOdd;

        for (let si = 0; si < shapesForCandidate.length; si++) {
          const shape = shapesForCandidate[si];
          if (shape === undefined) continue;
          const ax = entryX + perpX * shape.lateralOffset;
          const ay = entryY + perpY * shape.lateralOffset;
          const bx =
            wx +
            dx * shape.depth +
            perpX * (shape.lateralOffset + shape.span - 1);
          const by =
            wy +
            dy * shape.depth +
            perpY * (shape.lateralOffset + shape.span - 1);
          const rx0 = ax < bx ? ax : bx;
          const rx1 = ax > bx ? ax : bx;
          const ry0 = ay < by ? ay : by;
          const ry1 = ay > by ? ay : by;

          if (rx0 < 1 || rx1 > maxWx || ry0 < 1 || ry1 > maxWy) {
            continue;
          }

          let valid = true;
          for (let py = ry0 - 1; py <= ry1 + 1 && valid; py++) {
            const pRowOff = py * width;
            const insideY = py >= ry0 && py <= ry1;
            for (let px = rx0 - 1; px <= rx1 + 1; px++) {
              const pIdx = pRowOff + px;
              const insideX = px >= rx0 && px <= rx1;
              if (insideX && insideY) {
                if (
                  tileCode[pIdx] !== 0 ||
                  staticRoomIdxByTile[pIdx] !== -1 ||
                  occupied[pIdx] !== 0 ||
                  visible[pIdx] === true
                ) {
                  valid = false;
                  break;
                }
              } else {
                if (pIdx === cwIdx) {
                  continue;
                }
                if (tileCode[pIdx] !== 0 || staticRoomIdxByTile[pIdx] !== -1) {
                  valid = false;
                  break;
                }
              }
            }
          }

          if (valid) {
            matchedShape = shape;
            matchedRx0 = rx0;
            matchedRx1 = rx1;
            matchedRy0 = ry0;
            matchedRy1 = ry1;
            break;
          }
        }

        if (matchedShape === undefined) {
          continue;
        }

        const isRoomEntry = mainRoom !== undefined && mainCode === 1;
        const entryKindRank: 0 | 1 = preferCorridorEntry
          ? isRoomEntry
            ? 1
            : 0
          : isRoomEntry
            ? 0
            : 1;
        const spatialHash = mixUint32(
          Math.imul(wx, 73856093) ^
            Math.imul(wy, 19349663) ^
            Math.imul(dirIdx + 1, 83492791) ^
            hashBaseMix,
        );

        let isBetter = bestCandidate === undefined;
        if (!isBetter && bestCandidate !== undefined) {
          if (tier5 !== bestTier5) {
            isBetter = tier5 < bestTier5;
          } else if (matchedShape.sizeGroup !== bestCandidate.sizeGroup) {
            isBetter = matchedShape.sizeGroup < bestCandidate.sizeGroup;
          } else if (entryKindRank !== bestCandidate.entryKindRank) {
            isBetter = entryKindRank < bestCandidate.entryKindRank;
          } else if (matchedShape.shapeRank !== bestCandidate.shapeRank) {
            isBetter = matchedShape.shapeRank < bestCandidate.shapeRank;
          } else if (spatialHash !== bestCandidate.spatialHash) {
            isBetter = spatialHash < bestCandidate.spatialHash;
          } else if (wy !== bestCandidate.crackedWallPos.y) {
            isBetter = wy < bestCandidate.crackedWallPos.y;
          } else if (wx !== bestCandidate.crackedWallPos.x) {
            isBetter = wx < bestCandidate.crackedWallPos.x;
          } else {
            isBetter = dirIdx < bestCandidate.dirIdx;
          }
        }

        if (isBetter) {
          bestTier5 = tier5;
          bestCandidate = {
            crackedWallPos: { x: wx, y: wy },
            rx0: matchedRx0,
            rx1: matchedRx1,
            ry0: matchedRy0,
            ry1: matchedRy1,
            dirIdx,
            tier5,
            entryUnoccupied,
            sizeGroup: matchedShape.sizeGroup,
            entryKindRank,
            shapeRank: matchedShape.shapeRank,
            spatialHash,
          };
        }
      }
    }
  }

  if (
    bestCandidate !== undefined &&
    (outputRooms.length < 2 || bestCandidate.entryUnoccupied === 0)
  ) {
    const chamberTiles: Point[] = [];
    let rewardPos: Point | undefined;
    let maxRewardDist = -1;
    let bestRewardHash = 0xffffffff;
    for (let cy = bestCandidate.ry0; cy <= bestCandidate.ry1; cy++) {
      const cRowOff = cy * width;
      for (let cx = bestCandidate.rx0; cx <= bestCandidate.rx1; cx++) {
        const cIdx = cRowOff + cx;
        tiles[cIdx] = 'floor';
        occupied[cIdx] = 1;
        const ct: Point = { x: cx, y: cy };
        chamberTiles.push(ct);
        const d = manhattan(ct, bestCandidate.crackedWallPos);
        const rewardHash = mixUint32(
          Math.imul(cx, 73856093) ^
            Math.imul(cy, 19349663) ^
            bestCandidate.spatialHash,
        );
        if (
          rewardPos === undefined ||
          d > maxRewardDist ||
          (d === maxRewardDist && rewardHash < bestRewardHash)
        ) {
          maxRewardDist = d;
          bestRewardHash = rewardHash;
          rewardPos = ct;
        }
      }
    }

    if (rewardPos !== undefined) {
      const layoutHash = computeSecretRoomLayoutHash(
        floorIndex,
        outputRooms.length,
        playerPos,
        stairsPos,
        bestCandidate.crackedWallPos,
        chamberTiles.length,
      );
      const kind = selectSecretRoomKind(floorIndex, layoutHash);
      return [
        {
          id: `secret-${floorIndex}-0`,
          crackedWallPos: bestCandidate.crackedWallPos,
          pos: rewardPos,
          chamberTiles,
          kind,
          revealed: false,
          claimed: false,
        },
      ];
    }
  }

  return [];
}
