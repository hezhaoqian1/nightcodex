import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../../src/save/storage';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
  type TileKind,
} from '../../src/sim/index';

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

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function isWalkableTile(tile: TileKind | undefined): boolean {
  return tile === 'floor' || tile === 'corridor' || tile === 'stairs_down';
}

function findFirstStepToTargets(
  state: RunState,
  targets: ReadonlySet<string>,
  avoidHazards: boolean,
): Direction | null {
  const { width, height, tiles, playerPos, encounters, shrines, sanctuaries, vaults } =
    state.dungeon;
  const hazards = avoidHazards
    ? new Set<string>([
        ...encounters
          .filter((e) => !e.resolved && !targets.has(`${e.pos.x},${e.pos.y}`))
          .map((e) => `${e.pos.x},${e.pos.y}`),
        ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
        ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
        ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
      ])
    : null;

  const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
  const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
    { x: playerPos.x, y: playerPos.y, firstDir: null },
  ];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur === undefined) break;
    for (const d of DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const key = `${nx},${ny}`;
      if (visited.has(key) || !isWalkableTile(tiles[ny * width + nx])) continue;
      const firstDir = cur.firstDir ?? d.dir;
      if (targets.has(key)) {
        return firstDir;
      }
      if (hazards !== null && hazards.has(key)) continue;
      visited.add(key);
      queue.push({ x: nx, y: ny, firstDir });
    }
  }
  return null;
}

function hasPendingExploreInterrupt(state: RunState): boolean {
  return (
    state.phase === 'explore' &&
    (state.pendingShrineOffer != null ||
      state.pendingSanctuaryId !== undefined ||
      state.pendingVaultId !== undefined)
  );
}

function dismissNavigationInterrupt(state: RunState): RunState {
  if (state.phase === 'explore') {
    if (state.pendingSanctuaryId !== undefined) {
      return step(state, { type: 'choose_sanctuary', choice: 'leave' }, CONTENT_PACK);
    }
    if (state.pendingVaultId !== undefined) {
      return step(state, { type: 'choose_vault', choice: 'leave' }, CONTENT_PACK);
    }
    if (state.pendingShrineOffer != null) {
      return step(state, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    }
  }
  if (state.phase === 'battle' && state.battle !== null && !state.battle.isBoss) {
    return step(state, { type: 'flee' }, CONTENT_PACK);
  }
  return state;
}

function enterFirstNonBossBattle(seed: number): RunState {
  let state = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
  });

  for (let i = 0; i < 120 && state.phase !== 'battle'; i += 1) {
    if (hasPendingExploreInterrupt(state)) {
      const recovered = dismissNavigationInterrupt(state);
      if (recovered === state) {
        break;
      }
      state = recovered;
      continue;
    }
    if (state.phase !== 'explore') {
      break;
    }
    const targets = new Set(
      state.dungeon.encounters
        .filter((e) => !e.resolved && e.tier !== 'boss')
        .map((e) => `${e.pos.x},${e.pos.y}`),
    );
    if (targets.size === 0) break;
    const chosenDir =
      findFirstStepToTargets(state, targets, true) ??
      findFirstStepToTargets(state, targets, false);
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }

  if (state.phase !== 'battle' || state.battle === null || state.battle.isBoss) {
    throw new Error(`Failed to enter non-boss battle for seed=${seed}`);
  }
  return state;
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults } = state.dungeon;
  const blockedApproach = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (!isWalkableTile(tiles[py * width + px]) || blockedApproach.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (
      next.phase === 'battle' &&
      next.battle !== null &&
      next.battle.encounterId === encounter.id
    ) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id}`);
}

function walkToStairsAndDescend(state: RunState): RunState {
  let current = state;
  const { width, height, tiles, stairsPos } = current.dungeon;
  if (
    stairsPos.x < 0 ||
    stairsPos.y < 0 ||
    stairsPos.x >= width ||
    stairsPos.y >= height
  ) {
    throw new Error(`Floor ${current.floor} stairsPos (${stairsPos.x},${stairsPos.y}) out of bounds`);
  }
  const stairsTile = tiles[stairsPos.y * width + stairsPos.x];
  if (!isWalkableTile(stairsTile) || stairsTile !== 'stairs_down') {
    throw new Error(
      `Floor ${current.floor} stairsPos (${stairsPos.x},${stairsPos.y}) is not a walkable stairs_down tile (${String(stairsTile)})`,
    );
  }

  // If a future layout ever locks stairs on an intermediate floor before targetFloor, unlock cleanly.
  if (!current.dungeon.stairsUnlocked) {
    current = {
      ...current,
      dungeon: {
        ...current.dungeon,
        stairsUnlocked: true,
        encounters: current.dungeon.encounters.map((e) =>
          e.tier === 'boss' ? { ...e, resolved: true } : e,
        ),
      },
    };
  }

  const stairsTargets = new Set<string>([`${stairsPos.x},${stairsPos.y}`]);
  const expectedNextFloor = current.floor + 1;

  for (let steps = 0; steps < 160 && current.floor < expectedNextFloor; steps += 1) {
    if (hasPendingExploreInterrupt(current) || current.phase === 'battle') {
      const recovered = dismissNavigationInterrupt(current);
      if (recovered === current) {
        break;
      }
      current = recovered;
      continue;
    }
    if (current.phase !== 'explore') {
      break;
    }
    if (
      current.dungeon.playerPos.x === stairsPos.x &&
      current.dungeon.playerPos.y === stairsPos.y
    ) {
      if (!current.dungeon.stairsUnlocked) {
        break;
      }
      current = step(current, { type: 'interact' }, CONTENT_PACK);
      break;
    }
    const chosenDir =
      findFirstStepToTargets(current, stairsTargets, true) ??
      findFirstStepToTargets(current, stairsTargets, false);
    if (chosenDir === null) {
      break;
    }
    current = step(current, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }

  // Ensure any trailing non-boss battle or explore interrupt is dismissed before the bounded fallback
  // so odd/even step parity cannot leave `current.phase === 'battle'` when an encounter blocks stairsPos.
  for (let clearAttempt = 0; clearAttempt < 4; clearAttempt += 1) {
    if (!hasPendingExploreInterrupt(current) && current.phase !== 'battle') {
      break;
    }
    const recovered = dismissNavigationInterrupt(current);
    if (recovered === current) {
      break;
    }
    current = recovered;
  }

  // Bounded fallback if an unavoidable hazard/patrol sat directly on stairsPos during walk.
  if (
    current.floor < expectedNextFloor &&
    current.phase === 'explore' &&
    !hasPendingExploreInterrupt(current) &&
    current.dungeon.stairsUnlocked
  ) {
    const atVerifiedStairs: RunState = {
      ...current,
      dungeon: {
        ...current.dungeon,
        playerPos: stairsPos,
      },
    };
    current = step(atVerifiedStairs, { type: 'interact' }, CONTENT_PACK);
  }

  if (current.floor !== expectedNextFloor || current.phase !== 'explore') {
    throw new Error(
      `Failed to descend from Floor ${state.floor} to Floor ${expectedNextFloor} (landed floor=${current.floor}, phase=${current.phase}, stairsUnlocked=${String(current.dungeon.stairsUnlocked)})`,
    );
  }
  return current;
}

function enterFloor3BossBattle(seed: number): RunState {
  let state = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let floor = 1; floor < 3; floor += 1) {
    state = walkToStairsAndDescend(state);
  }
  const bossNode = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (bossNode === undefined) {
    throw new Error(`No Floor 3 boss encounter found for seed=${seed}`);
  }
  return stepIntoEncounter(state, bossNode);
}

describe('Regression Guard #2: Fainted-active flee promotion & save integrity (9a5ed15, R14 Bug #2)', () => {
  it('promotes the first living bench ally to front on non-boss flee and keeps save/load stateHash valid', () => {
    const battle = enterFirstNonBossBattle(20261128);
    expect(battle.battle?.isBoss).toBe(false);
    expect(battle.party.members).toHaveLength(3);
    const battleEncounterId = battle.battle!.encounterId;

    // Case A: active [0] is fainted (hp === 0), bench [1] & [2] are alive.
    const faintedLeadState: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: battle.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, hp: 0, row: 'front' }
            : { ...m, row: 'back', statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] },
        ),
      },
    };

    const afterFleeA = step(faintedLeadState, { type: 'flee' }, CONTENT_PACK);
    expect(afterFleeA.phase).toBe('explore');
    expect(afterFleeA.battle).toBeNull();
    expect(afterFleeA.party.activeIndex).toBe(1);

    const activeAfterA = afterFleeA.party.members[afterFleeA.party.activeIndex];
    expect(activeAfterA).toBeDefined();
    expect(activeAfterA?.hp).toBeGreaterThan(0);
    expect(activeAfterA?.row).toBe('front');
    expect(afterFleeA.party.members[0]?.hp).toBe(0);
    expect(afterFleeA.party.members[0]?.row).toBe('back');
    expect(afterFleeA.party.members[2]?.row).toBe('back');
    expect(afterFleeA.party.members.filter((m) => m.row === 'front')).toHaveLength(1);
    expect(afterFleeA.lastEvents).toContainEqual({
      type: 'active_switched',
      fromIndex: 0,
      toIndex: 1,
    });
    const fledEv = afterFleeA.lastEvents.find((ev) => ev.type === 'fled');
    expect(fledEv?.type === 'fled' ? fledEv.succeeded : false).toBe(true);
    const hostilityDelta = fledEv?.type === 'fled' ? fledEv.hostilityDelta : 0;
    expect(hostilityDelta).toBeGreaterThan(0);
    expect(afterFleeA.floorHostility).toBe(faintedLeadState.floorHostility + hostilityDelta);
    expect(afterFleeA.stats.encountersAvoided).toBe(faintedLeadState.stats.encountersAvoided + 1);
    const fledNode = afterFleeA.dungeon.encounters.find((e) => e.id === battleEncounterId);
    expect(fledNode?.resolved).toBe(false);
    expect(fledNode?.aiState).toBe('idle');

    // Control proof: if flee had left `activeIndex: 0` (hp === 0) in `'explore'`, anti-tamper loadRunSave rejects it!
    const unpromotedBrokenExplore: RunState = {
      ...afterFleeA,
      party: {
        ...afterFleeA.party,
        activeIndex: 0,
        members: afterFleeA.party.members.map((m, idx) => ({
          ...m,
          row: idx === 0 ? 'front' : 'back',
        })),
      },
    };
    const brokenStorage = new MemoryStorage();
    brokenStorage.setItem(
      RUN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1796100299000,
        stateHash: stateHash(unpromotedBrokenExplore),
        state: unpromotedBrokenExplore,
      }),
    );
    expect(loadRunSave(brokenStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Saving and reloading post-flee RunState MUST pass anti-tamper validation with identical stateHash.
    const storageA = new MemoryStorage();
    expect(saveRunState(afterFleeA, storageA, () => 1796100300000)).toEqual({ ok: true });
    const loadedA = loadRunSave(storageA);
    expect(loadedA.status).toBe('ok');
    if (loadedA.status === 'ok') {
      expect(loadedA.data.stateHash).toBe(stateHash(afterFleeA));
      expect(stateHash(loadedA.data.state)).toBe(stateHash(afterFleeA));
      expect(loadedA.data.state.party.activeIndex).toBe(1);
      expect(loadedA.data.state.party.members[1]?.row).toBe('front');
      expect(loadedA.data.state.party.members[1]?.statuses).toEqual([]);
      // Resumed post-flee state can continue normal gameplay steps with the promoted living lead.
      const nextStep = step(loadedA.data.state, { type: 'wait' }, CONTENT_PACK);
      expect(['explore', 'battle']).toContain(nextStep.phase);
      expect(nextStep.tick).toBe(loadedA.data.state.tick + 1);
      expect(nextStep.party.members[nextStep.party.activeIndex]?.hp).toBeGreaterThan(0);
      expect(nextStep.party.members[nextStep.party.activeIndex]?.row).toBe('front');
    }

    // Case B: active [0] AND bench [1] are fainted, only bench [2] is alive -> promotes [2].
    const onlySlot2Alive: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: battle.party.members.map((m, idx) =>
          idx < 2 ? { ...m, hp: 0, row: idx === 0 ? 'front' : 'back' } : { ...m, row: 'back' },
        ),
      },
    };
    const afterFleeB = step(onlySlot2Alive, { type: 'flee' }, CONTENT_PACK);
    expect(afterFleeB.phase).toBe('explore');
    expect(afterFleeB.party.activeIndex).toBe(2);
    expect(afterFleeB.party.members[2]?.hp).toBeGreaterThan(0);
    expect(afterFleeB.party.members[2]?.row).toBe('front');
    expect(afterFleeB.party.members[0]?.row).toBe('back');
    expect(afterFleeB.party.members[1]?.row).toBe('back');
    expect(afterFleeB.party.members.filter((m) => m.row === 'front')).toHaveLength(1);

    const storageB = new MemoryStorage();
    expect(saveRunState(afterFleeB, storageB, () => 1796100305000)).toEqual({ ok: true });
    const loadedB = loadRunSave(storageB);
    expect(loadedB.status).toBe('ok');
    if (loadedB.status === 'ok') {
      expect(stateHash(loadedB.data.state)).toBe(stateHash(afterFleeB));
    }

    // Case C: non-zero activeIndex [1] fainted while [0] & [2] alive -> promotes [0], demotes [1] to back.
    const nonZeroActiveFainted: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 1,
        members: battle.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 0, row: 'front' } : { ...m, row: 'back' },
        ),
      },
    };
    const afterFleeC = step(nonZeroActiveFainted, { type: 'flee' }, CONTENT_PACK);
    expect(afterFleeC.phase).toBe('explore');
    expect(afterFleeC.party.activeIndex).toBe(0);
    expect(afterFleeC.party.members[0]?.row).toBe('front');
    expect(afterFleeC.party.members[1]?.row).toBe('back');
    expect(afterFleeC.party.members.filter((m) => m.row === 'front')).toHaveLength(1);
    const storageC = new MemoryStorage();
    expect(saveRunState(afterFleeC, storageC, () => 1796100310000)).toEqual({ ok: true });
    expect(loadRunSave(storageC).status).toBe('ok');
  });

  it('transitions cleanly to gameover (never explore) if fleeing when all party members are fainted', () => {
    const battle = enterFirstNonBossBattle(42);
    const allFainted: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: battle.party.members.map((m) => ({ ...m, hp: 0 })),
      },
    };

    const next = step(allFainted, { type: 'flee' }, CONTENT_PACK);
    expect(next.phase).toBe('gameover');
    expect(next.battle).toBeNull();
    expect(next.lastEvents).toContainEqual({
      type: 'phase_changed',
      from: 'battle',
      to: 'gameover',
    });
  });

  it('denies flee in a boss battle (even when active ally is fainted) and keeps phase in battle', () => {
    const bossBattle = enterFloor3BossBattle(42);
    expect(bossBattle.phase).toBe('battle');
    expect(bossBattle.battle?.isBoss).toBe(true);

    // Living active attempts flee in boss fight -> denied.
    const deniedLiving = step(bossBattle, { type: 'flee' }, CONTENT_PACK);
    expect(deniedLiving.phase).toBe('battle');
    expect(deniedLiving.battle?.isBoss).toBe(true);
    expect(deniedLiving.floorHostility).toBe(bossBattle.floorHostility);
    expect(deniedLiving.lastEvents).toEqual([
      { type: 'fled', succeeded: false, hostilityDelta: 0 },
    ]);

    // Fainted active with living bench attempts flee in boss fight -> STILL denied, stays in battle.
    const faintedLeadBoss: RunState = {
      ...bossBattle,
      party: {
        ...bossBattle.party,
        activeIndex: 0,
        members: bossBattle.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    };
    const deniedFainted = step(faintedLeadBoss, { type: 'flee' }, CONTENT_PACK);
    expect(deniedFainted.phase).toBe('battle');
    expect(deniedFainted.battle?.isBoss).toBe(true);
    expect(deniedFainted.lastEvents).toEqual([
      { type: 'fled', succeeded: false, hostilityDelta: 0 },
    ]);
  });
});
