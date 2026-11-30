import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  type HubRunLoadoutOptions,
} from '../src/save/progression';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type Point,
  type RunState,
  type TrapKind,
  type TrapNode,
} from '../src/sim/index';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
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

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onUnlockedStairs: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    state = step(onUnlockedStairs, { type: 'descend' }, content);
  }
  return state;
}

function oppositeDir(dir: Direction): Direction {
  switch (dir) {
    case 'up':
      return 'down';
    case 'down':
      return 'up';
    case 'left':
      return 'right';
    case 'right':
      return 'left';
  }
}

function positionAdjacentToTrap(
  state: RunState,
  options?: {
    readonly trapIndex?: number;
    readonly kind?: TrapKind;
    readonly preserveEncounters?: boolean;
  },
): {
  readonly positioned: RunState;
  readonly dir: Direction;
  readonly trap: TrapNode;
} {
  const traps = state.dungeon.traps ?? [];
  const trap =
    options?.kind !== undefined
      ? traps.find((t) => !t.triggered && !t.disarmed && t.kind === options.kind)
      : options?.trapIndex !== undefined
        ? traps[options.trapIndex]
        : traps.find((t) => !t.triggered && !t.disarmed);

  if (trap === undefined) {
    throw new Error(
      `Expected an active trap on Floor ${String(state.floor)} (kind=${String(options?.kind ?? 'any')})`,
    );
  }

  const offsets: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  const { width, height, tiles } = state.dungeon;
  for (const cand of offsets) {
    const px = trap.pos.x + cand.dx;
    const py = trap.pos.y + cand.dy;
    if (px < 0 || px >= width || py < 0 || py >= height) {
      continue;
    }
    const tile = tiles[py * width + px];
    if (tile === undefined || tile === 'wall') {
      continue;
    }
    const hasActiveTrapAtStart = traps.some(
      (t) => !t.triggered && !t.disarmed && t.pos.x === px && t.pos.y === py,
    );
    if (hasActiveTrapAtStart) {
      continue;
    }
    const encounterBlockingStart =
      options?.preserveEncounters === true &&
      state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === px && e.pos.y === py);
    if (encounterBlockingStart) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;

    const positioned: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
        encounters:
          options?.preserveEncounters === true
            ? state.dungeon.encounters
            : state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        stairsUnlocked:
          options?.preserveEncounters === true ? state.dungeon.stairsUnlocked : true,
        shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
      },
    };
    return { positioned, dir: cand.dir, trap };
  }

  throw new Error('Expected at least one walkable tile adjacent to trap');
}

function findRunWithTrapOnFloor(
  targetFloor: number,
  requiredKind?: TrapKind,
  extraLoadout?: {
    readonly sanctuaryMode?: boolean;
    readonly vaultMode?: boolean;
    readonly maxFloors?: number;
  },
): RunState {
  for (let seed = 20261130; seed < 20261230; seed += 1) {
    const initial = createRun(seed, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: extraLoadout?.maxFloors ?? Math.max(5, targetFloor),
      trapMode: true,
      ...(extraLoadout?.sanctuaryMode ? { sanctuaryMode: true } : {}),
      ...(extraLoadout?.vaultMode ? { vaultMode: true } : {}),
    });
    const atFloor = descendToFloor(initial, targetFloor, CONTENT_PACK);
    const traps = atFloor.dungeon.traps ?? [];
    if (
      requiredKind === undefined
        ? traps.length >= 1
        : traps.some((t) => !t.triggered && !t.disarmed && t.kind === requiredKind)
    ) {
      return atFloor;
    }
  }
  throw new Error(
    `Failed to find seed with trap on floor ${String(targetFloor)} kind=${String(requiredKind ?? 'any')}`,
  );
}

describe('Trap Corridor (机关走廊) Core Sim Contract, Determinism, Hub Passthrough & Save Anti-Tamper', () => {
  it('keeps strict runtime exports and 100% zero-drift backward compatibility when trapMode is omitted or false', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // Type-level check for re-exported TrapKind & TrapNode
    const kindCheck: TrapKind = 'ember_vent';
    const trapShapeCheck: TrapNode | null = null;
    expect(kindCheck).toBe('ember_vent');
    expect(trapShapeCheck).toBeNull();

    const defaultRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const explicitFalseRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      trapMode: false,
    });

    expect('trapMode' in defaultRun).toBe(false);
    expect('traps' in defaultRun.dungeon).toBe(false);
    expect('trapMode' in explicitFalseRun).toBe(false);
    expect('traps' in explicitFalseRun.dungeon).toBe(false);
    expect(stateHash(defaultRun)).toBe(stateHash(explicitFalseRun));

    const f2Default = descendToFloor(defaultRun, 2, CONTENT_PACK);
    const f2False = descendToFloor(explicitFalseRun, 2, CONTENT_PACK);
    expect('trapMode' in f2Default).toBe(false);
    expect('traps' in f2Default.dungeon).toBe(false);
    expect(stateHash(f2Default)).toBe(stateHash(f2False));

    const restartedDefault = step(f2Default, { type: 'restart', seed: 112233 }, CONTENT_PACK);
    const restartedFalse = step(f2False, { type: 'restart', seed: 112233 }, CONTENT_PACK);
    expect('trapMode' in restartedDefault).toBe(false);
    expect('traps' in restartedDefault.dungeon).toBe(false);
    expect(stateHash(restartedDefault)).toBe(stateHash(restartedFalse));

    // Even if a synthetic floor contains traps while trapMode is false/omitted, step does not fire trap_triggered
    const trapFloor = findRunWithTrapOnFloor(1, 'spike_plate');
    const adj = positionAdjacentToTrap(trapFloor);
    const disabledState: RunState = deepFreeze({
      ...adj.positioned,
      trapMode: false,
    });
    const hpBefore = disabledState.party.members[0]!.hp;
    const afterDisabledMove = step(disabledState, { type: 'move', dir: adj.dir }, CONTENT_PACK);
    expect(afterDisabledMove.party.members[0]!.hp).toBe(hpBefore);
    expect(afterDisabledMove.lastEvents.some((ev) => ev.type === 'trap_triggered')).toBe(false);
    expect(afterDisabledMove.dungeon.traps?.find((t) => t.id === adj.trap.id)?.triggered).toBe(
      false,
    );
  });

  it('deterministically generates traps when trapMode is true, preserves trapMode across descend and restart, and stays hash-invariant across JSON round-trip', () => {
    const baseWithoutTraps = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const runA = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      trapMode: true,
    });
    const runB = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      trapMode: true,
    });

    expect(runA.trapMode).toBe(true);
    expect(Array.isArray(runA.dungeon.traps)).toBe(true);
    expect(stateHash(runA)).toBe(stateHash(runB));
    expect(stateHash(runA)).not.toBe(stateHash(baseWithoutTraps));
    expect(stateHash(JSON.parse(JSON.stringify(runA)) as RunState)).toBe(stateHash(runA));

    // Preserved across descend through floors 2 & 3
    const f2A = descendToFloor(runA, 2, CONTENT_PACK);
    const f2B = descendToFloor(runB, 2, CONTENT_PACK);
    expect(f2A.trapMode).toBe(true);
    expect(Array.isArray(f2A.dungeon.traps)).toBe(true);
    expect(stateHash(f2A)).toBe(stateHash(f2B));

    const f3A = descendToFloor(f2A, 3, CONTENT_PACK);
    expect(f3A.trapMode).toBe(true);
    expect(Array.isArray(f3A.dungeon.traps)).toBe(true);

    // Preserved across restart with fresh untriggered floor 1 traps
    const restarted = step(deepFreeze(f3A), { type: 'restart', seed: 778899 }, CONTENT_PACK);
    expect(restarted.trapMode).toBe(true);
    expect(restarted.floor).toBe(1);
    expect(Array.isArray(restarted.dungeon.traps)).toBe(true);
    expect(restarted.dungeon.traps!.every((t) => !t.triggered && !t.disarmed)).toBe(true);

    // Contentless run also supports trapMode: true cleanly across floor 1, descend, and restart
    const contentlessRun = createRun(20261130, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 5,
      trapMode: true,
    });
    expect(contentlessRun.trapMode).toBe(true);
    expect(Array.isArray(contentlessRun.dungeon.traps)).toBe(true);
    const contentlessF2 = descendToFloor(contentlessRun, 2);
    expect(contentlessF2.trapMode).toBe(true);
    expect(Array.isArray(contentlessF2.dungeon.traps)).toBe(true);
  });

  it('resolves all 3 TrapKind deterministic pure-integer tactical effects, floor scaling, and exact caps', () => {
    // 1. spike_plate: damage = clampInt(4 + floor * 2, 1, 20), chargeGained = 0, hostilityDelta = 0
    const f1Spike = findRunWithTrapOnFloor(1, 'spike_plate');
    const adjSpike = positionAdjacentToTrap(f1Spike, { kind: 'spike_plate' });
    const spikeActor = adjSpike.positioned.party.members[0]!;
    const afterSpikeF1 = step(deepFreeze(adjSpike.positioned), { type: 'move', dir: adjSpike.dir }, CONTENT_PACK);

    expect(afterSpikeF1.phase).toBe('explore');
    expect(afterSpikeF1.tick).toBe(adjSpike.positioned.tick + 1);
    expect(afterSpikeF1.stats.stepsTaken).toBe(adjSpike.positioned.stats.stepsTaken + 1);
    expect(afterSpikeF1.stats.damageTaken).toBe(adjSpike.positioned.stats.damageTaken + 6);
    expect(afterSpikeF1.party.members[0]!.hp).toBe(spikeActor.hp - 6);
    expect(afterSpikeF1.party.members[0]!.charge).toBe(spikeActor.charge);
    expect(afterSpikeF1.floorHostility).toBe(adjSpike.positioned.floorHostility);
    expect(afterSpikeF1.dungeon.traps?.find((t) => t.id === adjSpike.trap.id)?.triggered).toBe(
      true,
    );
    expect(afterSpikeF1.lastEvents).toEqual([
      {
        type: 'moved',
        dir: adjSpike.dir,
        from: adjSpike.positioned.dungeon.playerPos,
        to: adjSpike.trap.pos,
        floor: 1,
      },
      {
        type: 'trap_triggered',
        trapId: adjSpike.trap.id,
        kind: 'spike_plate',
        pos: adjSpike.trap.pos,
        actorUid: spikeActor.uid,
        damage: 6,
        chargeGained: 0,
        hostilityDelta: 0,
      },
    ]);

    // spike_plate cap at 20 on deep floor (floor 10 -> 4 + 20 = 24 -> clamped to 20)
    const deepSpikeState: RunState = deepFreeze({
      ...adjSpike.positioned,
      floor: 10,
      maxFloors: 12,
      dungeon: { ...adjSpike.positioned.dungeon, floorIndex: 10 },
      party: {
        ...adjSpike.positioned.party,
        members: adjSpike.positioned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, maxHp: 60, hp: 50 } : m,
        ),
      },
    });
    const afterDeepSpike = step(deepSpikeState, { type: 'move', dir: adjSpike.dir }, CONTENT_PACK);
    expect(afterDeepSpike.party.members[0]!.hp).toBe(30); // 50 - 20
    expect(
      afterDeepSpike.lastEvents.find((ev) => ev.type === 'trap_triggered'),
    ).toMatchObject({
      kind: 'spike_plate',
      damage: 20,
      chargeGained: 0,
      hostilityDelta: 0,
    });

    // 2. ember_vent: damage = clampInt(2 + floor, 1, 12), chargeGained = min(maxCharge, charge + 1) - charge, hostilityDelta = 0
    const f3Ember = findRunWithTrapOnFloor(3, 'ember_vent');
    const adjEmber = positionAdjacentToTrap(f3Ember, { kind: 'ember_vent' });
    const emberReady: RunState = deepFreeze({
      ...adjEmber.positioned,
      party: {
        ...adjEmber.positioned.party,
        members: adjEmber.positioned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: m.maxHp, charge: 1 } : m,
        ),
      },
    });
    const emberActor = emberReady.party.members[0]!;
    const afterEmberF3 = step(emberReady, { type: 'move', dir: adjEmber.dir }, CONTENT_PACK);
    expect(afterEmberF3.party.members[0]!.hp).toBe(emberActor.hp - 5); // 2 + 3 = 5
    expect(afterEmberF3.party.members[0]!.charge).toBe(2); // 1 + 1
    expect(afterEmberF3.floorHostility).toBe(emberReady.floorHostility);
    expect(afterEmberF3.lastEvents).toEqual([
      {
        type: 'moved',
        dir: adjEmber.dir,
        from: emberReady.dungeon.playerPos,
        to: adjEmber.trap.pos,
        floor: 3,
      },
      {
        type: 'trap_triggered',
        trapId: adjEmber.trap.id,
        kind: 'ember_vent',
        pos: adjEmber.trap.pos,
        actorUid: emberActor.uid,
        damage: 5,
        chargeGained: 1,
        hostilityDelta: 0,
      },
    ]);

    // ember_vent at maxCharge -> chargeGained = 0, and deep floor damage capped at 12
    const emberFullChargeDeep: RunState = deepFreeze({
      ...adjEmber.positioned,
      floor: 12,
      maxFloors: 12,
      dungeon: { ...adjEmber.positioned.dungeon, floorIndex: 12 },
      party: {
        ...adjEmber.positioned.party,
        members: adjEmber.positioned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, maxHp: 60, hp: 40, charge: m.maxCharge } : m,
        ),
      },
    });
    const afterEmberFull = step(emberFullChargeDeep, { type: 'move', dir: adjEmber.dir }, CONTENT_PACK);
    expect(afterEmberFull.party.members[0]!.hp).toBe(28); // 40 - 12
    expect(afterEmberFull.party.members[0]!.charge).toBe(emberActor.maxCharge);
    expect(
      afterEmberFull.lastEvents.find((ev) => ev.type === 'trap_triggered'),
    ).toMatchObject({
      kind: 'ember_vent',
      damage: 12,
      chargeGained: 0,
      hostilityDelta: 0,
    });

    // 3. corrode_snare: damage = clampInt(2 + floor, 1, 10), chargeGained = 0, hostilityDelta = max(0, min(100, hostility + clampInt(3 + floor, 1, 10)) - hostility)
    const f2Corrode = findRunWithTrapOnFloor(2, 'corrode_snare');
    const adjCorrode = positionAdjacentToTrap(f2Corrode, { kind: 'corrode_snare' });
    const corrodeActor = adjCorrode.positioned.party.members[0]!;
    const afterCorrodeF2 = step(
      deepFreeze({ ...adjCorrode.positioned, floorHostility: 10 }),
      { type: 'move', dir: adjCorrode.dir },
      CONTENT_PACK,
    );
    expect(afterCorrodeF2.party.members[0]!.hp).toBe(corrodeActor.hp - 4); // 2 + 2 = 4
    expect(afterCorrodeF2.party.members[0]!.charge).toBe(corrodeActor.charge);
    expect(afterCorrodeF2.floorHostility).toBe(15); // 10 + (3 + 2)
    expect(afterCorrodeF2.lastEvents).toEqual([
      {
        type: 'moved',
        dir: adjCorrode.dir,
        from: adjCorrode.positioned.dungeon.playerPos,
        to: adjCorrode.trap.pos,
        floor: 2,
      },
      {
        type: 'trap_triggered',
        trapId: adjCorrode.trap.id,
        kind: 'corrode_snare',
        pos: adjCorrode.trap.pos,
        actorUid: corrodeActor.uid,
        damage: 4,
        chargeGained: 0,
        hostilityDelta: 5,
      },
    ]);

    // corrode_snare hostility boundary: near cap (97 -> 100 delta 3), at cap (100 -> 100 delta 0), above cap (120 -> 120 delta 0)
    const nearCapCorrode = step(
      deepFreeze({ ...adjCorrode.positioned, floorHostility: 97 }),
      { type: 'move', dir: adjCorrode.dir },
      CONTENT_PACK,
    );
    expect(nearCapCorrode.floorHostility).toBe(100);
    expect(nearCapCorrode.lastEvents.find((ev) => ev.type === 'trap_triggered')).toMatchObject({
      kind: 'corrode_snare',
      hostilityDelta: 3,
    });

    const atCapCorrode = step(
      deepFreeze({ ...adjCorrode.positioned, floorHostility: 100 }),
      { type: 'move', dir: adjCorrode.dir },
      CONTENT_PACK,
    );
    expect(atCapCorrode.floorHostility).toBe(100);
    expect(atCapCorrode.lastEvents.find((ev) => ev.type === 'trap_triggered')).toMatchObject({
      kind: 'corrode_snare',
      hostilityDelta: 0,
    });

    const aboveCapCorrode = step(
      deepFreeze({ ...adjCorrode.positioned, floorHostility: 120 }),
      { type: 'move', dir: adjCorrode.dir },
      CONTENT_PACK,
    );
    expect(aboveCapCorrode.floorHostility).toBe(120);
    expect(aboveCapCorrode.lastEvents.find((ev) => ev.type === 'trap_triggered')).toMatchObject({
      kind: 'corrode_snare',
      hostilityDelta: 0,
    });

    // corrode_snare deep floor caps: damage <= 10, hostilityDelta <= 10
    const deepCorrodeState: RunState = deepFreeze({
      ...adjCorrode.positioned,
      floor: 10,
      maxFloors: 12,
      floorHostility: 10,
      dungeon: { ...adjCorrode.positioned.dungeon, floorIndex: 10 },
      party: {
        ...adjCorrode.positioned.party,
        members: adjCorrode.positioned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, maxHp: 60, hp: 50 } : m,
        ),
      },
    });
    const afterDeepCorrode = step(deepCorrodeState, { type: 'move', dir: adjCorrode.dir }, CONTENT_PACK);
    expect(afterDeepCorrode.party.members[0]!.hp).toBe(40); // 50 - 10
    expect(afterDeepCorrode.floorHostility).toBe(20); // 10 + 10
    expect(afterDeepCorrode.lastEvents.find((ev) => ev.type === 'trap_triggered')).toMatchObject({
      kind: 'corrode_snare',
      damage: 10,
      chargeGained: 0,
      hostilityDelta: 10,
    });
  });

  it('enforces the 1-HP non-lethal survival floor across all 3 trap kinds and falls back to first living bench member when active is fainted', () => {
    // 1. Low HP (3 HP) clamped to 1 HP (damage = 2 instead of 6)
    const f1Spike = findRunWithTrapOnFloor(1, 'spike_plate');
    const adjSpike = positionAdjacentToTrap(f1Spike, { kind: 'spike_plate' });
    const lowHpState: RunState = deepFreeze({
      ...adjSpike.positioned,
      party: {
        ...adjSpike.positioned.party,
        members: adjSpike.positioned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 3 } : m,
        ),
      },
    });
    const afterLowHp = step(lowHpState, { type: 'move', dir: adjSpike.dir }, CONTENT_PACK);
    expect(afterLowHp.phase).toBe('explore');
    expect(afterLowHp.party.members[0]!.hp).toBe(1);
    expect(afterLowHp.lastEvents.find((ev) => ev.type === 'trap_triggered')).toMatchObject({
      damage: 2,
      chargeGained: 0,
      hostilityDelta: 0,
    });

    // 2. Already at 1 HP -> 0 damage, survives cleanly; ember_vent still grants +1 charge; corrode_snare still raises hostility
    const f3Ember = findRunWithTrapOnFloor(3, 'ember_vent');
    const adjEmber = positionAdjacentToTrap(f3Ember, { kind: 'ember_vent' });
    const oneHpEmber: RunState = deepFreeze({
      ...adjEmber.positioned,
      party: {
        ...adjEmber.positioned.party,
        members: adjEmber.positioned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 1, charge: 1 } : m,
        ),
      },
    });
    const afterOneHpEmber = step(oneHpEmber, { type: 'move', dir: adjEmber.dir }, CONTENT_PACK);
    expect(afterOneHpEmber.phase).toBe('explore');
    expect(afterOneHpEmber.party.members[0]!.hp).toBe(1);
    expect(afterOneHpEmber.party.members[0]!.charge).toBe(2);
    expect(afterOneHpEmber.lastEvents.find((ev) => ev.type === 'trap_triggered')).toMatchObject({
      kind: 'ember_vent',
      damage: 0,
      chargeGained: 1,
      hostilityDelta: 0,
    });

    const f2Corrode = findRunWithTrapOnFloor(2, 'corrode_snare');
    const adjCorrode = positionAdjacentToTrap(f2Corrode, { kind: 'corrode_snare' });
    const oneHpCorrode: RunState = deepFreeze({
      ...adjCorrode.positioned,
      floorHostility: 5,
      party: {
        ...adjCorrode.positioned.party,
        members: adjCorrode.positioned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 1 } : m,
        ),
      },
    });
    const afterOneHpCorrode = step(oneHpCorrode, { type: 'move', dir: adjCorrode.dir }, CONTENT_PACK);
    expect(afterOneHpCorrode.phase).toBe('explore');
    expect(afterOneHpCorrode.party.members[0]!.hp).toBe(1);
    expect(afterOneHpCorrode.floorHostility).toBe(10); // 5 + 5
    expect(afterOneHpCorrode.lastEvents.find((ev) => ev.type === 'trap_triggered')).toMatchObject({
      kind: 'corrode_snare',
      damage: 0,
      chargeGained: 0,
      hostilityDelta: 5,
    });

    // 3. Active member down (hp: 0) -> falls back to first living member (index 1)
    const benchMember = adjSpike.positioned.party.members[1]!;
    const activeDownState: RunState = deepFreeze({
      ...adjSpike.positioned,
      party: {
        ...adjSpike.positioned.party,
        activeIndex: 0,
        members: adjSpike.positioned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 0 } : { ...m, hp: m.maxHp },
        ),
      },
    });
    const afterActiveDown = step(activeDownState, { type: 'move', dir: adjSpike.dir }, CONTENT_PACK);
    expect(afterActiveDown.phase).toBe('explore');
    expect(afterActiveDown.party.members[0]!.hp).toBe(0);
    expect(afterActiveDown.party.members[1]!.hp).toBe(benchMember.maxHp - 6);
    expect(afterActiveDown.lastEvents.find((ev) => ev.type === 'trap_triggered')).toMatchObject({
      actorUid: benchMember.uid,
      damage: 6,
    });
  });

  it('never double-triggers on revisit and ignores disarmed traps cleanly', () => {
    const f1Spike = findRunWithTrapOnFloor(1, 'spike_plate');
    const adj = positionAdjacentToTrap(f1Spike, { kind: 'spike_plate' });

    // First step onto trap triggers it
    const triggered = deepFreeze(step(deepFreeze(adj.positioned), { type: 'move', dir: adj.dir }, CONTENT_PACK));
    const hpAfterFirst = triggered.party.members[0]!.hp;
    expect(triggered.dungeon.traps?.find((t) => t.id === adj.trap.id)?.triggered).toBe(true);
    expect(triggered.lastEvents.some((ev) => ev.type === 'trap_triggered')).toBe(true);

    // Step back off trap
    const steppedOff = deepFreeze(
      step(triggered, { type: 'move', dir: oppositeDir(adj.dir) }, CONTENT_PACK),
    );
    expect(steppedOff.dungeon.playerPos).toEqual(adj.positioned.dungeon.playerPos);

    // Step back onto the same triggered trap -> no double trigger!
    const revisited = step(steppedOff, { type: 'move', dir: adj.dir }, CONTENT_PACK);
    expect(revisited.dungeon.playerPos).toEqual(adj.trap.pos);
    expect(revisited.party.members[0]!.hp).toBe(hpAfterFirst);
    expect(revisited.lastEvents.some((ev) => ev.type === 'trap_triggered')).toBe(false);
    expect(revisited.lastEvents).toEqual([
      {
        type: 'moved',
        dir: adj.dir,
        from: steppedOff.dungeon.playerPos,
        to: adj.trap.pos,
        floor: 1,
      },
    ]);

    // Disarmed trap never triggers
    const disarmedState: RunState = deepFreeze({
      ...adj.positioned,
      dungeon: {
        ...adj.positioned.dungeon,
        traps: adj.positioned.dungeon.traps!.map((t) =>
          t.id === adj.trap.id ? { ...t, disarmed: true } : t,
        ),
      },
    });
    const hpBeforeDisarmed = disarmedState.party.members[0]!.hp;
    const afterDisarmed = step(disarmedState, { type: 'move', dir: adj.dir }, CONTENT_PACK);
    expect(afterDisarmed.party.members[0]!.hp).toBe(hpBeforeDisarmed);
    expect(afterDisarmed.lastEvents.some((ev) => ev.type === 'trap_triggered')).toBe(false);
    expect(afterDisarmed.dungeon.traps?.find((t) => t.id === adj.trap.id)?.triggered).toBe(false);
  });

  it('advances chasing encounters normally on a trap step and preserves trap_triggered when battle starts on the same turn', () => {
    const f2Corrode = findRunWithTrapOnFloor(2, 'corrode_snare');
    const adj = positionAdjacentToTrap(f2Corrode, { kind: 'corrode_snare' });
    const { width, height, tiles } = adj.positioned.dungeon;
    const trapPos = adj.trap.pos;
    const playerStartPos = adj.positioned.dungeon.playerPos;

    // Find another walkable neighbor of trapPos (distinct from playerStartPos) for a chasing encounter
    const dirs: readonly Point[] = [
      { x: 0, y: -1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: -1, y: 0 },
    ];
    let chasePos: Point | null = null;
    for (const d of dirs) {
      const nx = trapPos.x + d.x;
      const ny = trapPos.y + d.y;
      if (
        nx >= 0 &&
        nx < width &&
        ny >= 0 &&
        ny < height &&
        tiles[ny * width + nx] !== 'wall' &&
        (nx !== playerStartPos.x || ny !== playerStartPos.y)
      ) {
        chasePos = { x: nx, y: ny };
        break;
      }
    }
    expect(chasePos).not.toBeNull();

    const enc0 = f2Corrode.dungeon.encounters[0]!;
    const staged: RunState = deepFreeze({
      ...adj.positioned,
      floorHostility: 10,
      dungeon: {
        ...adj.positioned.dungeon,
        encounters: [
          {
            ...enc0,
            pos: chasePos!,
            tier: 'common',
            aiState: 'chasing',
            resolved: false,
          },
          ...adj.positioned.dungeon.encounters.slice(1).map((e) => ({ ...e, resolved: true })),
        ],
      },
    });

    const hpBefore = staged.party.members[0]!.hp;
    const afterTrapAndChase = step(staged, { type: 'move', dir: adj.dir }, CONTENT_PACK);

    // Trap triggered AND chasing encounter immediately engaged battle on the same turn!
    expect(afterTrapAndChase.phase).toBe('battle');
    expect(afterTrapAndChase.battle).not.toBeNull();
    expect(afterTrapAndChase.dungeon.playerPos).toEqual(trapPos);
    expect(afterTrapAndChase.dungeon.traps?.find((t) => t.id === adj.trap.id)?.triggered).toBe(
      true,
    );
    expect(afterTrapAndChase.floorHostility).toBe(15); // 10 + 5 from corrode_snare on F2
    expect(afterTrapAndChase.battle!.pactFactors.hostility).toBe(
      15 + afterTrapAndChase.battle!.enemies[0]!.hostility,
    );
    expect(afterTrapAndChase.party.members[0]!.hp).toBeLessThanOrEqual(hpBefore - 4);

    // Event ordering: moved -> trap_triggered -> encounter_triggered -> phase_changed
    const eventTypes = afterTrapAndChase.lastEvents.map((ev) => ev.type);
    const movedIdx = eventTypes.indexOf('moved');
    const trapIdx = eventTypes.indexOf('trap_triggered');
    const encIdx = eventTypes.indexOf('encounter_triggered');
    const phaseIdx = eventTypes.indexOf('phase_changed');
    expect(movedIdx).toBeGreaterThanOrEqual(0);
    expect(trapIdx).toBeGreaterThan(movedIdx);
    expect(encIdx).toBeGreaterThan(trapIdx);
    expect(phaseIdx).toBeGreaterThan(encIdx);

    // Verify battle state with trap_triggered in lastEvents round-trips cleanly through save/load!
    const storage = createMemoryStorage();
    expect(saveRunState(afterTrapAndChase, storage, () => 9000).ok).toBe(true);
    const loadedBattle = loadRunSave(storage);
    expect(loadedBattle.status).toBe('ok');
    if (loadedBattle.status === 'ok') {
      expect(stateHash(loadedBattle.data.state)).toBe(stateHash(afterTrapAndChase));
    }
  });

  it('passes trapMode through buildHubRunLoadout ONLY when options.trapMode === true, preserving default loadout bit-for-bit', () => {
    const meta = createDefaultMetaProgress(CONTENT_PACK);

    const optsCheck: HubRunLoadoutOptions = { maxFloors: 5, trapMode: true };
    expect(optsCheck.trapMode).toBe(true);

    const defaultLoadout = buildHubRunLoadout(meta, CONTENT_PACK, { maxFloors: 5 });
    const falseLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
      maxFloors: 5,
      trapMode: false,
    });
    const enabledLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
      maxFloors: 5,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
    });

    expect('trapMode' in defaultLoadout).toBe(false);
    expect('trapMode' in falseLoadout).toBe(false);
    expect(defaultLoadout).toEqual(falseLoadout);

    expect(enabledLoadout.trapMode).toBe(true);
    expect(enabledLoadout.sanctuaryMode).toBe(true);
    expect(enabledLoadout.vaultMode).toBe(true);

    const runDefault = createRun(55001, defaultLoadout);
    const runFalse = createRun(55001, falseLoadout);
    const runEnabled = createRun(55001, enabledLoadout);

    expect('trapMode' in runDefault).toBe(false);
    expect('traps' in runDefault.dungeon).toBe(false);
    expect(stateHash(runDefault)).toBe(stateHash(runFalse));

    expect(runEnabled.trapMode).toBe(true);
    expect(Array.isArray(runEnabled.dungeon.traps)).toBe(true);
  });

  it('round-trips valid trap saves (active, triggered, combined sanctuary+vault+trap, chasing/post-flee encounter on trap) and rejects all tampered trap payloads', () => {
    const storage = createMemoryStorage();
    const floor2 = findRunWithTrapOnFloor(2, 'corrode_snare', {
      sanctuaryMode: true,
      vaultMode: true,
      maxFloors: 5,
    });
    expect(floor2.trapMode).toBe(true);
    expect(floor2.dungeon.sanctuaries?.length).toBeGreaterThanOrEqual(1);
    expect(floor2.dungeon.vaults?.length).toBeGreaterThanOrEqual(1);
    expect(floor2.dungeon.traps?.length).toBeGreaterThanOrEqual(1);

    // 1. Round-trip fresh trap floor save
    expect(saveRunState(floor2, storage, () => 1000).ok).toBe(true);
    const loadedFresh = loadRunSave(storage);
    expect(loadedFresh.status).toBe('ok');
    if (loadedFresh.status === 'ok') {
      expect(loadedFresh.data.state.trapMode).toBe(true);
      expect(stateHash(loadedFresh.data.state)).toBe(stateHash(floor2));
    }

    // 2. Round-trip post-trap-trigger save (standing ON triggered trap tile with trap_triggered in lastEvents)
    const adjCorrode = positionAdjacentToTrap(floor2, { kind: 'corrode_snare' });
    const afterCorrode = step(deepFreeze(adjCorrode.positioned), { type: 'move', dir: adjCorrode.dir }, CONTENT_PACK);
    expect(saveRunState(afterCorrode, storage, () => 2000).ok).toBe(true);
    const loadedCorrode = loadRunSave(storage);
    expect(loadedCorrode.status).toBe('ok');
    if (loadedCorrode.status === 'ok') {
      expect(stateHash(loadedCorrode.data.state)).toBe(stateHash(afterCorrode));
    }

    // 3. Round-trip spike_plate & ember_vent triggered saves
    const f1Spike = findRunWithTrapOnFloor(1, 'spike_plate');
    const adjSpike = positionAdjacentToTrap(f1Spike, { kind: 'spike_plate' });
    const afterSpike = step(deepFreeze(adjSpike.positioned), { type: 'move', dir: adjSpike.dir }, CONTENT_PACK);
    expect(saveRunState(afterSpike, storage, () => 2100).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    const f3Ember = findRunWithTrapOnFloor(3, 'ember_vent');
    const adjEmber = positionAdjacentToTrap(f3Ember, { kind: 'ember_vent' });
    const afterEmber = step(deepFreeze(adjEmber.positioned), { type: 'move', dir: adjEmber.dir }, CONTENT_PACK);
    expect(saveRunState(afterEmber, storage, () => 2200).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    // 4. Legitimate control: real chasing encounter steps onto trap tile -> battle -> flee -> calmed idle on trap tile
    const trap0 = floor2.dungeon.traps![0]!;
    const { width, height, tiles } = floor2.dungeon;
    const neighbors: Point[] = [
      { x: trap0.pos.x + 1, y: trap0.pos.y },
      { x: trap0.pos.x - 1, y: trap0.pos.y },
      { x: trap0.pos.x, y: trap0.pos.y + 1 },
      { x: trap0.pos.x, y: trap0.pos.y - 1 },
    ].filter(
      (p) =>
        p.x >= 0 &&
        p.x < width &&
        p.y >= 0 &&
        p.y < height &&
        tiles[p.y * width + p.x] !== 'wall' &&
        !floor2.dungeon.traps!.some((t) => t.pos.x === p.x && t.pos.y === p.y),
    );
    let pA: Point | null = null;
    let pB: Point | null = null;
    // Prefer straight opposite axis, else any L-bend pair separated by trap0 (dist === 2)
    for (let i = 0; i < neighbors.length && pA === null; i += 1) {
      for (let j = i + 1; j < neighbors.length; j += 1) {
        const a = neighbors[i]!;
        const b = neighbors[j]!;
        if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 2) {
          pA = a;
          pB = b;
          if (a.x === b.x || a.y === b.y) {
            break;
          }
        }
      }
    }
    expect(pA).not.toBeNull();
    expect(pB).not.toBeNull();
    const fleeVisible = [...floor2.dungeon.visible];
    const fleeExplored = [...floor2.dungeon.explored];
    fleeVisible[pA!.y * width + pA!.x] = true;
    fleeExplored[pA!.y * width + pA!.x] = true;
    const stagedChaser: RunState = {
      ...floor2,
      dungeon: {
        ...floor2.dungeon,
        playerPos: pA!,
        visible: fleeVisible,
        explored: fleeExplored,
        traps: floor2.dungeon.traps!.map((t) =>
          t.id === trap0.id ? { ...t, triggered: true } : t,
        ),
        encounters: floor2.dungeon.encounters.map((e, idx) =>
          idx === 0
            ? { ...e, pos: pB!, tier: 'common' as const, aiState: 'chasing' as const, resolved: false }
            : { ...e, resolved: true },
        ),
      },
    };
    const chaserOnTrap = step(stagedChaser, { type: 'wait' }, CONTENT_PACK);
    expect(chaserOnTrap.phase).toBe('explore');
    expect(chaserOnTrap.dungeon.encounters[0]!.pos).toEqual(trap0.pos);
    expect(chaserOnTrap.dungeon.encounters[0]!.aiState).toBe('chasing');
    expect(saveRunState(chaserOnTrap, storage, () => 2300).ok).toBe(true);
    expect(loadRunSave(storage).status, 'chasing encounter legitimately on trap tile').toBe('ok');

    const battleFromTrap = step(chaserOnTrap, { type: 'wait' }, CONTENT_PACK);
    expect(battleFromTrap.phase).toBe('battle');
    const fledFromTrap = step(battleFromTrap, { type: 'flee' }, CONTENT_PACK);
    expect(fledFromTrap.phase).toBe('explore');
    expect(fledFromTrap.stats.encountersAvoided).toBeGreaterThanOrEqual(1);
    expect(fledFromTrap.dungeon.encounters[0]!.pos).toEqual(trap0.pos);
    expect(fledFromTrap.dungeon.encounters[0]!.aiState).toBe('idle');
    expect(saveRunState(fledFromTrap, storage, () => 2400).ok).toBe(true);
    expect(loadRunSave(storage).status, 'post-flee calmed non-boss encounter on trap tile').toBe('ok');

    // 5. Anti-tamper rejection suite
    const writeTampered = (mutated: unknown): ReturnType<typeof loadRunSave> => {
      const castState = mutated as RunState;
      let computed = 'deadbeefdeadbeefdeadbeefdeadbeef';
      try {
        computed = stateHash(castState);
      } catch {
        // non-hashable values still rejected by shape validation
      }
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 5000,
          stateHash: computed,
          state: castState,
        }),
      );
      return loadRunSave(storage);
    };

    let wallPos: Point = { x: 0, y: 0 };
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (tiles[y * width + x] === 'wall') {
          wallPos = { x, y };
          break;
        }
      }
    }

    const nonTrapRun = createRun(606062, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const shrine0 = floor2.dungeon.shrines[0]!;
    const sanctuary0 = floor2.dungeon.sanctuaries![0]!;
    const vault0 = floor2.dungeon.vaults![0]!;
    const spawnRoom = floor2.dungeon.rooms.find((r) => r.kind === 'spawn')!;
    const stairsRoom = floor2.dungeon.rooms.find((r) => r.kind === 'stairs')!;
    const enc0 = floor2.dungeon.encounters[0]!;
    const triggeredTrap = afterCorrode.dungeon.traps!.find((t) => t.triggered)!;
    const validTrapEvent = afterCorrode.lastEvents.find((ev) => ev.type === 'trap_triggered')!;

    // Collect 17 distinct valid non-room walkable positions to test >16 traps limit cleanly
    const extraTraps: TrapNode[] = [];
    for (let y = 1; y < height - 1 && extraTraps.length < 17; y += 1) {
      for (let x = 1; x < width - 1 && extraTraps.length < 17; x += 1) {
        const tile = tiles[y * width + x];
        if (tile !== 'corridor') {
          continue;
        }
        const overlapsEntity =
          (x === floor2.dungeon.stairsPos.x && y === floor2.dungeon.stairsPos.y) ||
          floor2.dungeon.shrines.some((s) => s.pos.x === x && s.pos.y === y) ||
          floor2.dungeon.sanctuaries!.some((s) => s.pos.x === x && s.pos.y === y) ||
          floor2.dungeon.vaults!.some((v) => v.pos.x === x && v.pos.y === y) ||
          floor2.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y);
        if (!overlapsEntity) {
          extraTraps.push({
            id: `trap_many_${extraTraps.length}`,
            pos: { x, y },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          });
        }
      }
    }
    expect(extraTraps.length).toBe(17);

    // Build a genuine corridor-only bypass violation: place active traps strictly OUTSIDE spawnRoom & stairsRoom
    // on all exterior corridor tiles bordering stairsRoom so stairsPos has zero trap-free path!
    const sealedStairsState: RunState = (() => {
      const exteriorDoorTraps: TrapNode[] = [];
      const seenExt = new Set<number>();
      for (let ry = stairsRoom.y - 1; ry <= stairsRoom.y + stairsRoom.height; ry += 1) {
        for (let rx = stairsRoom.x - 1; rx <= stairsRoom.x + stairsRoom.width; rx += 1) {
          const insideStairs =
            rx >= stairsRoom.x &&
            rx < stairsRoom.x + stairsRoom.width &&
            ry >= stairsRoom.y &&
            ry < stairsRoom.y + stairsRoom.height;
          if (insideStairs || rx < 0 || rx >= width || ry < 0 || ry >= height) {
            continue;
          }
          const tile = tiles[ry * width + rx];
          if (tile === 'wall' || tile === 'stairs_down') {
            continue;
          }
          const idx = ry * width + rx;
          if (seenExt.has(idx)) {
            continue;
          }
          seenExt.add(idx);
          exteriorDoorTraps.push({
            id: `trap_seal_${exteriorDoorTraps.length}`,
            pos: { x: rx, y: ry },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          });
        }
      }
      expect(exteriorDoorTraps.length).toBeGreaterThanOrEqual(1);
      expect(exteriorDoorTraps.length).toBeLessThanOrEqual(16);
      return {
        ...floor2,
        dungeon: {
          ...floor2.dungeon,
          encounters: floor2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          traps: exteriorDoorTraps,
        },
      };
    })();

    const badCases: readonly { readonly label: string; readonly state: unknown }[] = [
      {
        label: 'non-boolean trapMode',
        state: { ...floor2, trapMode: 'true' },
      },
      {
        label: 'dungeon.traps present when trapMode omitted',
        state: (() => {
          const { trapMode: _tm, ...rest } = floor2;
          return rest;
        })(),
      },
      {
        label: 'dungeon.traps present when trapMode is false',
        state: { ...floor2, trapMode: false },
      },
      {
        label: 'dungeon.traps undefined when trapMode is true',
        state: (() => {
          const { traps: _t, ...dungeonNoTraps } = floor2.dungeon;
          return { ...floor2, dungeon: dungeonNoTraps };
        })(),
      },
      {
        label: 'trap_triggered event in lastEvents when trapMode omitted',
        state: {
          ...nonTrapRun,
          lastEvents: [validTrapEvent],
        },
      },
      {
        label: 'trap_triggered event in lastEvents when trapMode is false',
        state: {
          ...nonTrapRun,
          trapMode: false,
          lastEvents: [validTrapEvent],
        },
      },
      {
        label: 'dungeon.traps non-array',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: {} },
        },
      },
      {
        label: 'dungeon.traps length > 16',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: extraTraps },
        },
      },
      {
        label: 'trap entry is null',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [null] },
        },
      },
      {
        label: 'trap entry has extra forged key',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, forged: 123 }] },
        },
      },
      {
        label: 'trap entry missing required key (visible)',
        state: {
          ...floor2,
          dungeon: {
            ...floor2.dungeon,
            traps: [
              (() => {
                const { visible: _v, ...rest } = trap0;
                return rest;
              })(),
            ],
          },
        },
      },
      {
        label: 'trap pos has extra forged key',
        state: {
          ...floor2,
          dungeon: {
            ...floor2.dungeon,
            traps: [{ ...trap0, pos: { x: trap0.pos.x, y: trap0.pos.y, z: 0 } }],
          },
        },
      },
      {
        label: 'trap with empty id',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, id: '' }] },
        },
      },
      {
        label: 'trap with untrimmed id',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, id: ' trap_0 ' }] },
        },
      },
      {
        label: 'duplicate trap ids',
        state: {
          ...floor2,
          dungeon: {
            ...floor2.dungeon,
            traps: [trap0, { ...trap0, pos: floor2.dungeon.traps![1]?.pos ?? trap0.pos }],
          },
        },
      },
      {
        label: 'duplicate trap coordinates',
        state: {
          ...floor2,
          dungeon: {
            ...floor2.dungeon,
            traps: [trap0, { ...trap0, id: 'trap_dup_coord' }],
          },
        },
      },
      {
        label: 'invalid trap kind',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, kind: 'poison_dart' }] },
        },
      },
      {
        label: 'non-boolean triggered flag',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, triggered: 1 }] },
        },
      },
      {
        label: 'non-boolean disarmed flag',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, disarmed: 'false' }] },
        },
      },
      {
        label: 'non-boolean visible flag',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, visible: 0 }] },
        },
      },
      {
        label: 'trap out-of-bounds pos',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, pos: { x: 999, y: 999 } }] },
        },
      },
      {
        label: 'trap float pos',
        state: {
          ...floor2,
          dungeon: {
            ...floor2.dungeon,
            traps: [{ ...trap0, pos: { x: trap0.pos.x + 0.5, y: trap0.pos.y } }],
          },
        },
      },
      {
        label: 'trap on wall tile',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, pos: wallPos }] },
        },
      },
      {
        label: 'trap on stairsPos',
        state: {
          ...floor2,
          dungeon: {
            ...floor2.dungeon,
            traps: [{ ...trap0, pos: { ...floor2.dungeon.stairsPos } }],
          },
        },
      },
      {
        label: 'trap overlapping shrine',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, pos: { ...shrine0.pos } }] },
        },
      },
      {
        label: 'trap overlapping sanctuary',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, pos: { ...sanctuary0.pos } }] },
        },
      },
      {
        label: 'trap overlapping vault',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, pos: { ...vault0.pos } }] },
        },
      },
      {
        label: 'trap overlapping unresolved idle encounter (encountersAvoided === 0)',
        state: {
          ...floor2,
          dungeon: {
            ...floor2.dungeon,
            encounters: floor2.dungeon.encounters.map((e, idx) =>
              idx === 0
                ? { ...e, pos: { ...trap0.pos }, aiState: 'idle' as const, resolved: false }
                : e,
            ),
          },
        },
      },
      {
        label: 'trap overlapping unresolved idle boss even when encountersAvoided > 0',
        state: {
          ...fledFromTrap,
          dungeon: {
            ...fledFromTrap.dungeon,
            isBossFloor: true,
            stairsUnlocked: false,
            encounters: fledFromTrap.dungeon.encounters.map((e, idx) =>
              idx === 0
                ? {
                    ...e,
                    pos: { ...trap0.pos },
                    tier: 'boss' as const,
                    aiState: 'idle' as const,
                    resolved: false,
                  }
                : e,
            ),
          },
        },
      },
      {
        label: 'trap on spawn room center',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, pos: { ...spawnRoom.center } }] },
        },
      },
      {
        label: 'trap inside stairs room',
        state: {
          ...floor2,
          dungeon: { ...floor2.dungeon, traps: [{ ...trap0, pos: { ...stairsRoom.center } }] },
        },
      },
      {
        label: 'active untriggered trap directly under playerPos',
        state: {
          ...afterCorrode,
          dungeon: {
            ...afterCorrode.dungeon,
            traps: afterCorrode.dungeon.traps!.map((t) =>
              t.id === triggeredTrap.id ? { ...t, triggered: false } : t,
            ),
          },
          lastEvents: [],
        },
      },
      {
        label: 'active traps sealing off stairs (trap-free bypass violation)',
        state: sealedStairsState,
      },
      {
        label: 'trap_triggered event with extra forged key',
        state: {
          ...afterCorrode,
          lastEvents: [{ ...validTrapEvent, forged: true }],
        },
      },
      {
        label: 'trap_triggered event referencing phantom trapId',
        state: {
          ...afterCorrode,
          lastEvents: [{ ...validTrapEvent, trapId: 'trap_phantom_99' }],
        },
      },
      {
        label: 'trap_triggered event referencing untriggered trap',
        state: {
          ...floor2,
          lastEvents: [
            {
              type: 'trap_triggered',
              trapId: trap0.id,
              kind: trap0.kind,
              pos: trap0.pos,
              actorUid: floor2.party.members[0]!.uid,
              damage: 4,
              chargeGained: 0,
              hostilityDelta: trap0.kind === 'corrode_snare' ? 5 : 0,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event with mismatched kind',
        state: {
          ...afterCorrode,
          lastEvents: [
            {
              ...validTrapEvent,
              kind: 'spike_plate',
              hostilityDelta: 0,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event with mismatched pos',
        state: {
          ...afterCorrode,
          lastEvents: [{ ...validTrapEvent, pos: { x: 1, y: 1 } }],
        },
      },
      {
        label: 'trap_triggered event with forged actorUid not in party',
        state: {
          ...afterCorrode,
          lastEvents: [{ ...validTrapEvent, actorUid: 'beast_forged_999' }],
        },
      },
      {
        label: 'trap_triggered event with null actorUid and positive damage',
        state: {
          ...afterCorrode,
          lastEvents: [{ ...validTrapEvent, actorUid: null, damage: 4 }],
        },
      },
      {
        label: 'trap_triggered event with damage > 20',
        state: {
          ...afterSpike,
          lastEvents: [
            {
              ...afterSpike.lastEvents.find((ev) => ev.type === 'trap_triggered')!,
              damage: 21,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event with negative damage',
        state: {
          ...afterSpike,
          lastEvents: [
            {
              ...afterSpike.lastEvents.find((ev) => ev.type === 'trap_triggered')!,
              damage: -1,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event ember_vent with damage > 12',
        state: {
          ...afterEmber,
          lastEvents: [
            {
              ...afterEmber.lastEvents.find((ev) => ev.type === 'trap_triggered')!,
              damage: 13,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event corrode_snare with damage > 10',
        state: {
          ...afterCorrode,
          lastEvents: [{ ...validTrapEvent, damage: 11 }],
        },
      },
      {
        label: 'trap_triggered event with chargeGained > 1',
        state: {
          ...afterEmber,
          lastEvents: [
            {
              ...afterEmber.lastEvents.find((ev) => ev.type === 'trap_triggered')!,
              chargeGained: 2,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event spike_plate with non-zero chargeGained',
        state: {
          ...afterSpike,
          lastEvents: [
            {
              ...afterSpike.lastEvents.find((ev) => ev.type === 'trap_triggered')!,
              chargeGained: 1,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event with hostilityDelta > 10',
        state: {
          ...afterCorrode,
          lastEvents: [{ ...validTrapEvent, hostilityDelta: 11 }],
        },
      },
      {
        label: 'trap_triggered event ember_vent with non-zero hostilityDelta',
        state: {
          ...afterEmber,
          lastEvents: [
            {
              ...afterEmber.lastEvents.find((ev) => ev.type === 'trap_triggered')!,
              hostilityDelta: 3,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event with negative hostilityDelta',
        state: {
          ...afterCorrode,
          lastEvents: [{ ...validTrapEvent, hostilityDelta: -2 }],
        },
      },
      {
        label: 'duplicate trap_triggered events in single lastEvents array',
        state: {
          ...afterCorrode,
          lastEvents: [validTrapEvent, validTrapEvent],
        },
      },
      {
        label: 'trap_triggered event with playerPos !== trap.pos',
        state: {
          ...afterCorrode,
          dungeon: {
            ...afterCorrode.dungeon,
            playerPos: adjCorrode.positioned.dungeon.playerPos,
          },
        },
      },
      {
        label: 'trap_triggered event exceeding floor-1 spike_plate cap (damage 10 > 6)',
        state: {
          ...afterSpike,
          stats: { ...afterSpike.stats, damageTaken: 100 },
          lastEvents: [
            {
              ...afterSpike.lastEvents.find((ev) => ev.type === 'trap_triggered')!,
              damage: 10,
            },
          ],
        },
      },
      {
        label: 'trap_triggered event damage exceeding cumulative stats.damageTaken',
        state: {
          ...afterSpike,
          stats: { ...afterSpike.stats, damageTaken: 1 },
        },
      },
      {
        label: 'trap_triggered event hostilityDelta exceeding state.floorHostility',
        state: {
          ...afterCorrode,
          floorHostility: 1,
        },
      },
    ];

    void enc0;
    for (const tc of badCases) {
      expect(writeTampered(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('contains zero forbidden originality terms across all touched files', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const filesToScan = [
      path.join(repoRoot, 'src', 'sim', 'types.ts'),
      path.join(repoRoot, 'src', 'sim', 'index.ts'),
      path.join(repoRoot, 'src', 'save', 'progression.ts'),
      path.join(repoRoot, 'src', 'save', 'storage.ts'),
      path.join(repoRoot, 'docs', 'API.md'),
      path.join(repoRoot, 'tests', 'trap-core-and-save.test.ts'),
    ];
    for (const filePath of filesToScan) {
      const text = fs.readFileSync(filePath, 'utf8');
      expect(findForbiddenTerm(text), filePath).toBeNull();
    }
  });
});
