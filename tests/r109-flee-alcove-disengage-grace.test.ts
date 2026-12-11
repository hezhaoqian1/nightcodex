import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  alertEncountersNear,
  advanceEncounters,
  markEncounterResolved,
  movePlayer,
} from '../src/sim/dungeon/movement';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type TileKind,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

function writeTamperedRunState(state: RunState): ReturnType<typeof loadRunSave> {
  const storage = new MemoryStorage();
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796200000000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return loadRunSave(storage);
}

/**
 * Builds a deterministic 1-tile dead-end shrine alcove matching [R108-Play-1]:
 *
 *   y\x  0 1 2 3 4 5 6
 *    0   # # # # # # #
 *    1   # P E . . S #
 *    2   # # # . . . #
 *    3   # # # # # # #
 *
 * Player P at (1, 1) is walled on up/left/down; the ONLY exit is (2, 1) where
 * encounter E stands. Moving right -> (2, 1) -> (3, 1) -> (4, 1) is the sole escape.
 */
function buildAlcoveRunState(options?: {
  readonly encounterAiState?: 'idle' | 'chasing';
  readonly extraEncounters?: readonly EncounterNode[];
  readonly seed?: number;
}): { readonly state: RunState; readonly primaryEncounterId: string } {
  const seed = options?.seed ?? 20270115;
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });

  const width = 7;
  const height = 4;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const openCoords: readonly (readonly [number, number])[] = [
    [1, 1],
    [2, 1],
    [3, 1],
    [4, 1],
    [5, 1],
    [3, 2],
    [4, 2],
    [5, 2],
  ];
  for (const [x, y] of openCoords) {
    tiles[y * width + x] = x === 5 && y === 1 ? 'stairs_down' : 'floor';
  }

  const visible = new Array<boolean>(width * height).fill(true);
  const explored = new Array<boolean>(width * height).fill(true);
  const primaryEncounterId = 'enc-1-1';
  const primaryEncounter: EncounterNode = {
    id: primaryEncounterId,
    speciesId: 'seal_inscribe',
    pos: { x: 2, y: 1 },
    tier: 'elite',
    aiState: options?.encounterAiState ?? 'chasing',
    aggroRadius: 6,
    resolved: false,
  };

  const dungeon: DungeonFloor = {
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [
      {
        id: 0,
        x: 1,
        y: 1,
        width: 5,
        height: 2,
        center: { x: 3, y: 1 },
        kind: 'spawn',
      },
    ],
    playerPos: { x: 1, y: 1 },
    stairsPos: { x: 5, y: 1 },
    encounters: [primaryEncounter, ...(options?.extraEncounters ?? [])],
    shrines: [{ id: 'shrine-1-0', pos: { x: 1, y: 1 }, claimed: true }],
    visionRadius: 6,
    visible,
    explored,
  };

  return {
    state: {
      ...base,
      dungeon,
    },
    primaryEncounterId,
  };
}

function enterAlcoveBattleAndFlee(options?: {
  readonly encounterAiState?: 'idle' | 'chasing';
  readonly extraEncounters?: readonly EncounterNode[];
}): {
  readonly battleState: RunState;
  readonly afterFlee: RunState;
  readonly primaryEncounterId: string;
} {
  const { state, primaryEncounterId } = buildAlcoveRunState(options);
  const battleState = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
  expect(battleState.phase).toBe('battle');
  expect(battleState.battle?.encounterId).toBe(primaryEncounterId);
  expect(battleState.dungeon.playerPos).toEqual({ x: 1, y: 1 });

  const afterFlee = step(battleState, { type: 'flee' }, CONTENT_PACK);
  expect(afterFlee.phase).toBe('explore');
  expect(afterFlee.battle).toBeNull();
  return { battleState, afterFlee, primaryEncounterId };
}

describe('[R108-Play-1][P1] Post-flee alcove disengage pass-through grace', () => {
  it('lets a player trapped in a 1-tile shrine alcove cleanly slip past the fled encounter and escape without immediate re-engage', () => {
    const { afterFlee, primaryEncounterId } = enterAlcoveBattleAndFlee({
      encounterAiState: 'chasing',
    });

    // Step 1: Step right ONTO the fled encounter's tile (2, 1) — MUST NOT re-trigger battle!
    const step1Direct = step(afterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(step1Direct.phase).toBe('explore');
    expect(step1Direct.battle).toBeNull();
    expect(step1Direct.dungeon.playerPos).toEqual({ x: 2, y: 1 });

    const encAfterFlee = afterFlee.dungeon.encounters.find((e) => e.id === primaryEncounterId);
    expect(encAfterFlee).toBeDefined();
    expect(encAfterFlee?.resolved).toBe(false);
    expect(encAfterFlee?.aiState).toBe('idle');
    expect(encAfterFlee?.disengageGraceSteps).toBe(3);

    // Walls are still respected and bumping a wall does not consume grace.
    const bumpedWall = step(afterFlee, { type: 'move', dir: 'left' }, CONTENT_PACK);
    expect(bumpedWall.phase).toBe('explore');
    expect(bumpedWall.dungeon.playerPos).toEqual({ x: 1, y: 1 });
    expect(bumpedWall.lastEvents).toContainEqual({
      type: 'move_blocked',
      dir: 'left',
      pos: { x: 1, y: 1 },
    });
    expect(
      bumpedWall.dungeon.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBe(3);

    // Step 1: Step right ONTO the fled encounter's tile (2, 1) — MUST NOT re-trigger battle!
    const step1 = step(bumpedWall, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(step1.phase).toBe('explore');
    expect(step1.battle).toBeNull();
    expect(step1.dungeon.playerPos).toEqual({ x: 2, y: 1 });
    const encStep1 = step1.dungeon.encounters.find((e) => e.id === primaryEncounterId);
    expect(encStep1?.pos).toEqual({ x: 2, y: 1 });
    expect(encStep1?.aiState).toBe('idle');
    expect(encStep1?.disengageGraceSteps).toBe(2);

    // Step 2: Step right OFF the fled encounter's tile to (3, 1) — still no re-engage!
    const step2 = step(step1, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(step2.phase).toBe('explore');
    expect(step2.battle).toBeNull();
    expect(step2.dungeon.playerPos).toEqual({ x: 3, y: 1 });
    const encStep2 = step2.dungeon.encounters.find((e) => e.id === primaryEncounterId);
    expect(encStep2?.aiState).toBe('idle');
    expect(encStep2?.disengageGraceSteps).toBe(1);

    // Step 3: Step right to (4, 1) — grace expires cleanly and optional property is omitted!
    const step3 = step(step2, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(step3.phase).toBe('explore');
    expect(step3.battle).toBeNull();
    expect(step3.dungeon.playerPos).toEqual({ x: 4, y: 1 });
    const encStep3 = step3.dungeon.encounters.find((e) => e.id === primaryEncounterId);
    expect(encStep3?.aiState).toBe('idle');
    expect(encStep3?.disengageGraceSteps).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(encStep3, 'disengageGraceSteps')).toBe(false);

    // Step 4: Once grace is gone, the encounter resumes normal aggro & chasing behavior.
    const step4 = step(step3, { type: 'wait' }, CONTENT_PACK);
    expect(step4.phase).toBe('explore');
    const encStep4 = step4.dungeon.encounters.find((e) => e.id === primaryEncounterId);
    expect(encStep4?.aiState).toBe('chasing');
    expect(encStep4?.pos).toEqual({ x: 3, y: 1 });
  });

  it('grants disengage grace even when fleeing an encounter that started in idle aiState', () => {
    const { afterFlee, primaryEncounterId } = enterAlcoveBattleAndFlee({
      encounterAiState: 'idle',
    });
    const enc = afterFlee.dungeon.encounters.find((e) => e.id === primaryEncounterId);
    expect(enc?.aiState).toBe('idle');
    expect(enc?.disengageGraceSteps).toBe(3);

    const step1 = step(afterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(step1.phase).toBe('explore');
    expect(step1.dungeon.playerPos).toEqual({ x: 2, y: 1 });
  });

  it('allows a 1-step delayed alcove escape and prevents permanent camping atop a living encounter', () => {
    // (a) Wait 1 turn (grace 3 -> 2), then slip onto (2,1) (2 -> 1), then step off to (3,1) (1 -> omitted).
    const { afterFlee, primaryEncounterId } = enterAlcoveBattleAndFlee();
    const afterWait = step(afterFlee, { type: 'wait' }, CONTENT_PACK);
    expect(afterWait.phase).toBe('explore');
    expect(
      afterWait.dungeon.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBe(2);

    const ontoEnc = step(afterWait, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(ontoEnc.phase).toBe('explore');
    expect(ontoEnc.dungeon.playerPos).toEqual({ x: 2, y: 1 });
    expect(
      ontoEnc.dungeon.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBe(1);

    const offEnc = step(ontoEnc, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(offEnc.phase).toBe('explore');
    expect(offEnc.dungeon.playerPos).toEqual({ x: 3, y: 1 });
    expect(
      offEnc.dungeon.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBeUndefined();

    // (b) Camping exploit guard: stepping onto E then waiting until grace expires re-engages E cleanly.
    const camp1 = step(afterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK); // grace 3 -> 2
    expect(camp1.phase).toBe('explore');
    expect(camp1.dungeon.playerPos).toEqual({ x: 2, y: 1 });

    const camp2 = step(camp1, { type: 'wait' }, CONTENT_PACK); // grace 2 -> 1
    expect(camp2.phase).toBe('explore');
    expect(camp2.dungeon.playerPos).toEqual({ x: 2, y: 1 });
    expect(
      camp2.dungeon.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBe(1);

    const camp3 = step(camp2, { type: 'wait' }, CONTENT_PACK); // grace 1 expires with dist===0 -> engages!
    expect(camp3.phase).toBe('battle');
    expect(camp3.battle?.encounterId).toBe(primaryEncounterId);
    const encDuringCampBattle = camp3.dungeon.encounters.find((e) => e.id === primaryEncounterId);
    expect(encDuringCampBattle?.disengageGraceSteps).toBeUndefined();
    expect(encDuringCampBattle?.aiState).toBe('chasing');

    // (c) Bumping E from adjacent tile when only 1 grace step remains performs clean bump-to-engage (clears grace).
    const wait2 = step(afterWait, { type: 'wait' }, CONTENT_PACK); // grace 2 -> 1 at (1, 1)
    expect(wait2.phase).toBe('explore');
    expect(
      wait2.dungeon.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBe(1);
    const bumpOnLastGrace = step(wait2, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(bumpOnLastGrace.phase).toBe('battle');
    expect(bumpOnLastGrace.battle?.encounterId).toBe(primaryEncounterId);
    expect(bumpOnLastGrace.dungeon.playerPos).toEqual({ x: 1, y: 1 });
    expect(
      bumpOnLastGrace.dungeon.encounters.find((e) => e.id === primaryEncounterId)
        ?.disengageGraceSteps,
    ).toBeUndefined();
  });

  it('does NOT suppress other non-fled encounters when fleeing mob A, and shields fled mob A from alertEncountersNear', () => {
    const secondEncounter: EncounterNode = {
      id: 'enc-1-2',
      speciesId: 'ember_candle',
      pos: { x: 3, y: 1 },
      tier: 'common',
      aiState: 'idle',
      aggroRadius: 6,
      resolved: false,
    };
    const { afterFlee, primaryEncounterId } = enterAlcoveBattleAndFlee({
      extraEncounters: [secondEncounter],
    });

    // Only fled mob A has disengage grace; mob B does not.
    expect(
      afterFlee.dungeon.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBe(3);
    expect(
      afterFlee.dungeon.encounters.find((e) => e.id === secondEncounter.id)?.disengageGraceSteps,
    ).toBeUndefined();

    // alertEncountersNear must NOT wake fled mob A while grace is active, while mob B (at dist 2 from player) CAN be alerted.
    const alerted = alertEncountersNear(afterFlee.dungeon, { x: 4, y: 1 }, 6);
    expect(alerted.alertedIds).not.toContain(primaryEncounterId);
    expect(alerted.alertedIds).toContain(secondEncounter.id);
    expect(
      alerted.floor.encounters.find((e) => e.id === primaryEncounterId)?.aiState,
    ).toBe('idle');

    // Step 1: Slip onto fled mob A at (2, 1) -> mob A stays passive; idle mob B at (3, 1) wakes to chasing (blind-corner telegraph).
    const step1 = step(afterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(step1.phase).toBe('explore');
    expect(step1.dungeon.playerPos).toEqual({ x: 2, y: 1 });
    expect(step1.dungeon.encounters.find((e) => e.id === secondEncounter.id)?.aiState).toBe(
      'chasing',
    );

    // Step 2: Stepping right into mob B at (3, 1) immediately engages mob B (fleeing A never suppresses B!).
    const step2 = step(step1, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(step2.phase).toBe('battle');
    expect(step2.battle?.encounterId).toBe(secondEncounter.id);
    expect(step2.dungeon.playerPos).toEqual({ x: 2, y: 1 });
    // Mob A still keeps its grace while fighting mob B!
    expect(
      step2.dungeon.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBe(2);
  });

  it('never grants disengage grace to bosses and strips grace on markEncounterResolved', () => {
    const { state: baseAlcove, primaryEncounterId } = buildAlcoveRunState();
    const bossId = 'boss-3-0';
    const bossExplore: RunState = {
      ...baseAlcove,
      floor: 3,
      dungeon: {
        ...baseAlcove.dungeon,
        floorIndex: 3,
        isBossFloor: true,
        stairsUnlocked: false,
        encounters: [
          {
            id: bossId,
            speciesId: 'abyss_maw',
            pos: { x: 2, y: 1 },
            tier: 'boss',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
        ],
      },
    };
    const bossBattle = step(bossExplore, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(bossBattle.phase).toBe('battle');
    expect(bossBattle.battle?.isBoss).toBe(true);

    const deniedBossFlee = step(bossBattle, { type: 'flee' }, CONTENT_PACK);
    expect(deniedBossFlee.phase).toBe('battle');
    expect(deniedBossFlee.lastEvents).toEqual([
      { type: 'fled', succeeded: false, hostilityDelta: 0 },
    ]);
    const bossNodeAfter = deniedBossFlee.dungeon.encounters.find((e) => e.id === bossId);
    expect(bossNodeAfter?.disengageGraceSteps).toBeUndefined();

    // Defense-in-depth: markEncounterResolved strips grace, and raw movePlayer/advanceEncounters ignore forged boss grace.
    const { afterFlee } = enterAlcoveBattleAndFlee();
    const resolvedFloor = markEncounterResolved(afterFlee.dungeon, primaryEncounterId);
    const resolvedNode = resolvedFloor.encounters.find((e) => e.id === primaryEncounterId);
    expect(resolvedNode?.resolved).toBe(true);
    expect(resolvedNode?.disengageGraceSteps).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(resolvedNode, 'disengageGraceSteps')).toBe(false);

    const forgedBossFloor: DungeonFloor = {
      ...afterFlee.dungeon,
      encounters: afterFlee.dungeon.encounters.map((e) =>
        e.id === primaryEncounterId ? { ...e, tier: 'boss', disengageGraceSteps: 3 } : e,
      ),
    };
    const bossMove = movePlayer(forgedBossFloor, 'right');
    expect(bossMove.outcome).toBe('encounter');
    const bossAdv = advanceEncounters(forgedBossFloor);
    expect(
      bossAdv.floor.encounters.find((e) => e.id === primaryEncounterId)?.disengageGraceSteps,
    ).toBeUndefined();
  });

  it('round-trips valid mid-grace saves (including player standing atop disengaged encounter) with exact stateHash and rejects forged/corrupted cooldowns in storage.ts', () => {
    const { afterFlee, primaryEncounterId } = enterAlcoveBattleAndFlee();

    // 1. Save immediately after flee (grace=3, adjacent) -> exact stateHash round-trip
    const s0 = new MemoryStorage();
    expect(saveRunState(afterFlee, s0, () => 1796200010000)).toEqual({ ok: true });
    const l0 = loadRunSave(s0);
    expect(l0.status).toBe('ok');
    if (l0.status === 'ok') {
      expect(l0.data.stateHash).toBe(stateHash(afterFlee));
      expect(stateHash(l0.data.state)).toBe(stateHash(afterFlee));
      expect(
        l0.data.state.dungeon.encounters.find((e) => e.id === primaryEncounterId)
          ?.disengageGraceSteps,
      ).toBe(3);
    }

    // 2. Save while standing directly ON the disengaged encounter's tile (grace=2, playerPos === enc.pos)
    const onTileState = step(afterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(onTileState.phase).toBe('explore');
    expect(onTileState.dungeon.playerPos).toEqual({ x: 2, y: 1 });
    const s1 = new MemoryStorage();
    expect(saveRunState(onTileState, s1, () => 1796200020000)).toEqual({ ok: true });
    const l1 = loadRunSave(s1);
    expect(l1.status).toBe('ok');
    if (l1.status === 'ok') {
      expect(l1.data.stateHash).toBe(stateHash(onTileState));
      expect(stateHash(l1.data.state)).toBe(stateHash(onTileState));
      // Resuming from reloaded mid-overlap save still escapes cleanly!
      const escaped = step(l1.data.state, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(escaped.phase).toBe('explore');
      expect(escaped.dungeon.playerPos).toEqual({ x: 3, y: 1 });
    }

    // 3. Backward-compatibility control: legacy save lacking disengageGraceSteps loads cleanly
    const legacyState = buildAlcoveRunState({ encounterAiState: 'idle' }).state;
    const sLegacy = new MemoryStorage();
    expect(saveRunState(legacyState, sLegacy, () => 1796200030000)).toEqual({ ok: true });
    expect(loadRunSave(sLegacy).status).toBe('ok');

    // 4. Anti-tamper rejections:
    const withEncOverride = (
      baseState: RunState,
      patch: Record<string, unknown>,
      extraStatePatch?: Partial<RunState>,
    ): RunState => ({
      ...baseState,
      ...extraStatePatch,
      dungeon: {
        ...baseState.dungeon,
        encounters: baseState.dungeon.encounters.map((e) =>
          e.id === primaryEncounterId ? ({ ...e, ...patch } as unknown as EncounterNode) : e,
        ),
      },
    });

    // 4a. Zero / negative / float / excessive / non-number grace
    for (const badVal of [0, -1, -99, 1.5, 4, 999, '2', null, true]) {
      expect(
        writeTamperedRunState(withEncOverride(afterFlee, { disengageGraceSteps: badVal })),
        `disengageGraceSteps=${String(badVal)} must be rejected`,
      ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }

    // 4b. Grace on resolved encounter
    expect(
      writeTamperedRunState(
        withEncOverride(afterFlee, { resolved: true, disengageGraceSteps: 2 }),
      ),
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 4c. Grace on chasing encounter
    expect(
      writeTamperedRunState(
        withEncOverride(afterFlee, { aiState: 'chasing', disengageGraceSteps: 2 }),
      ),
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 4d. Grace on boss encounter
    expect(
      writeTamperedRunState(
        withEncOverride(afterFlee, { tier: 'boss', disengageGraceSteps: 2 }),
      ),
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 4e. Grace forged when encountersAvoided === 0 (player never fled)
    expect(
      writeTamperedRunState(
        withEncOverride(afterFlee, { disengageGraceSteps: 2 }, {
          stats: { ...afterFlee.stats, encountersAvoided: 0 },
        }),
      ),
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 4e-2. Two encounters carrying grace when encountersAvoided === 1 (cannot exceed flee count)
    const { afterFlee: twoMobAfterFlee } = enterAlcoveBattleAndFlee({
      extraEncounters: [
        {
          id: 'enc-1-extra',
          speciesId: 'ember_candle',
          pos: { x: 4, y: 2 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
      ],
    });
    const forgedTwoGrace: RunState = {
      ...twoMobAfterFlee,
      dungeon: {
        ...twoMobAfterFlee.dungeon,
        encounters: twoMobAfterFlee.dungeon.encounters.map((e) => ({
          ...e,
          aiState: 'idle',
          disengageGraceSteps: 2,
        })),
      },
    };
    expect(writeTamperedRunState(forgedTwoGrace)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 4e-3. Sole surviving party member fleeing inside alcove still escapes cleanly
    const { battleState: soleBattle } = enterAlcoveBattleAndFlee();
    const soleLivingBattle: RunState = {
      ...soleBattle,
      party: {
        ...soleBattle.party,
        activeIndex: 0,
        members: soleBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 5, row: 'front' } : { ...m, hp: 0, row: 'back' },
        ),
      },
    };
    const soleAfterFlee = step(soleLivingBattle, { type: 'flee' }, CONTENT_PACK);
    expect(soleAfterFlee.phase).toBe('explore');
    const soleStep1 = step(soleAfterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(soleStep1.phase).toBe('explore');
    expect(soleStep1.dungeon.playerPos).toEqual({ x: 2, y: 1 });
    const soleStep2 = step(soleStep1, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(soleStep2.phase).toBe('explore');
    expect(soleStep2.dungeon.playerPos).toEqual({ x: 3, y: 1 });

    // 4f. Player overlapping non-disengaged encounter in explore MUST remain rejected!
    const strippedOverlap: RunState = {
      ...onTileState,
      dungeon: {
        ...onTileState.dungeon,
        encounters: onTileState.dungeon.encounters.map((e) => {
          if (e.id !== primaryEncounterId) return e;
          const { disengageGraceSteps: _drop, ...rest } = e;
          void _drop;
          return rest;
        }),
      },
    };
    expect(writeTamperedRunState(strippedOverlap)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 4g. Actively battled encounter cannot carry disengageGraceSteps during battle phase
    const { battleState } = enterAlcoveBattleAndFlee();
    const forgedActiveBattleGrace = withEncOverride(
      {
        ...battleState,
        stats: { ...battleState.stats, encountersAvoided: 1 },
      },
      { aiState: 'idle', disengageGraceSteps: 2 },
    );
    expect(writeTamperedRunState(forgedActiveBattleGrace)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  it('preserves strict simApi export surface and clean diegetic flee whisper in liveAdapter', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const { afterFlee } = enterAlcoveBattleAndFlee();
    const vm = projectRunStateToViewModel(afterFlee, { content: CONTENT_PACK });
    expect(vm.latestEventLine).not.toBeNull();
    expect(vm.latestEventLine!).toContain('撤退脱战');
    expect(findForbiddenTerm(vm.latestEventLine!)).toBeNull();
  });
});
