import {
  advanceEncounters,
  generateDungeonFloor,
  markShrineClaimed,
  movePlayer,
  type DungeonConfig,
  type DungeonFloor,
  type EncounterNode,
  type EncounterStepEvent,
} from './dungeon';
import { stateHash as computeStateHash } from './hash';
import { createRngCursor, createRngState, nextUint32, normalizeSeed } from './rng';
import type {
  AffixDef,
  BattleState,
  Clan,
  CodexEntry,
  CodexSnapshot,
  ContentPack,
  CreatureInstance,
  Element,
  EnemyIntent,
  Input,
  Loadout,
  PactConditionDef,
  PactFactors,
  PartyState,
  RngState,
  RunState,
  RunStats,
  SimEvent,
  SpeciesDef,
  StarterCreatureSpec,
} from './types';

const FIXED_STEP_MS = 50;
const DEFAULT_MAX_FLOORS = 6;
const DEFAULT_TOTAL_SPECIES = 48;
const DEFAULT_MAX_PACT_ATTEMPTS = 3;
const FLEE_HOSTILITY_DELTA = 10;

const ELEMENTS: readonly Element[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const CLANS: readonly Clan[] = ['corrode', 'seal', 'echo', 'ember'];

export type {
  AffixDef,
  AffixStatMod,
  AtomicOp,
  BattleRow,
  BattleState,
  Clan,
  CodexEntry,
  CodexSnapshot,
  ContentPack,
  CreatureBaseStats,
  CreatureInstance,
  Direction,
  DungeonFloor,
  DungeonRelicMod,
  EffectHook,
  Element,
  EncounterAiState,
  EncounterNode,
  EncounterTier,
  EnemyIntent,
  FloorEncounterEntry,
  Input,
  Loadout,
  PactBreakdown,
  PactConditionDef,
  PactFactors,
  PartyState,
  Point,
  Rarity,
  RelicCategory,
  RelicDef,
  RelicInstance,
  RngState,
  Room,
  RoomKind,
  RunPhase,
  RunState,
  RunStats,
  ShrineNode,
  SimEvent,
  SkillCost,
  SkillDef,
  SkillEffectKind,
  SkillTarget,
  SkillTrigger,
  SpeciesDef,
  StarterCreatureSpec,
  StatusEffectState,
  TileKind,
  TriggeredEffect,
  WuXingRelation,
} from './types';

function clampInt(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return Math.floor(value);
}

function applyBp(base: number, bp: number): number {
  return Math.max(1, Math.floor((base * (10000 + bp)) / 10000));
}

function hashSpeciesId(speciesId: string): number {
  let acc = 0;
  for (let i = 0; i < speciesId.length; i += 1) {
    acc = (Math.imul(acc, 31) + speciesId.charCodeAt(i)) >>> 0;
  }
  return acc;
}

function createInitialStats(): RunStats {
  return {
    stepsTaken: 0,
    battlesWon: 0,
    pactsAttempted: 0,
    pactsSucceeded: 0,
    encountersAvoided: 0,
    creaturesLost: 0,
    damageDealt: 0,
    damageTaken: 0,
    maxFloorReached: 1,
    deathFloor: null,
    deathCause: null,
  };
}

function sanitizeAffixes(affixes: readonly string[] | undefined): readonly string[] {
  if (affixes === undefined) {
    return [];
  }
  const result: string[] = [];
  for (const raw of affixes) {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && !result.includes(trimmed)) {
      result.push(trimmed);
    }
  }
  return result;
}

function createStarterCreature(
  spec: StarterCreatureSpec,
  uidSeed: number,
  content?: ContentPack,
): CreatureInstance {
  const speciesId = spec.speciesId.trim();
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const affixes = sanitizeAffixes(spec.affixes);

  const speciesDef: SpeciesDef | undefined = content?.species.find((s) => s.id === speciesId);
  let maxHpBp = 0;
  let atkBp = 0;
  let defBp = 0;
  let spdFlat = 0;

  if (content !== undefined && affixes.length > 0) {
    for (const affixId of affixes) {
      const affixDef: AffixDef | undefined = content.affixes.find((a) => a.id === affixId);
      const statMod = affixDef?.statMod;
      if (statMod !== undefined) {
        maxHpBp += statMod.maxHpBp ?? 0;
        atkBp += statMod.atkBp ?? 0;
        defBp += statMod.defBp ?? 0;
        spdFlat += statMod.spdFlat ?? 0;
      }
    }
  }

  const baseMaxHp = speciesDef !== undefined ? Math.max(1, Math.floor(speciesDef.baseStats.maxHp)) : 36;
  const baseAtk = speciesDef !== undefined ? Math.max(1, Math.floor(speciesDef.baseStats.atk)) : 10;
  const baseDef = speciesDef !== undefined ? Math.max(0, Math.floor(speciesDef.baseStats.def)) : 6;
  const baseSpd = speciesDef !== undefined ? Math.max(1, Math.floor(speciesDef.baseStats.spd)) : 8;

  const maxHp = applyBp(baseMaxHp, maxHpBp);
  const atk = applyBp(baseAtk, atkBp);
  const def = Math.max(0, Math.floor((baseDef * (10000 + defBp)) / 10000));
  const spd = Math.max(1, Math.floor(baseSpd + spdFlat));

  return {
    uid: `beast_${suffix}`,
    speciesId,
    element: speciesDef?.element ?? 'water',
    clan: speciesDef?.clan ?? 'echo',
    row: speciesDef?.preferredRow ?? 'front',
    level: 1,
    hp: maxHp,
    maxHp,
    shield: 0,
    atk,
    def,
    spd,
    charge: 1,
    weakness: 0,
    hostility: speciesDef !== undefined ? Math.max(0, Math.floor(speciesDef.baseHostility)) : 0,
    skillIds: speciesDef !== undefined ? [...speciesDef.skillIds] : [],
    affixes,
    statuses: [],
  };
}

function resetCreatureForRestart(member: CreatureInstance, uidSeed: number): CreatureInstance {
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  return {
    uid: `beast_${suffix}`,
    speciesId: member.speciesId,
    element: member.element,
    clan: member.clan,
    row: member.row,
    level: 1,
    hp: member.maxHp,
    maxHp: member.maxHp,
    shield: 0,
    atk: member.atk,
    def: member.def,
    spd: member.spd,
    charge: 1,
    weakness: 0,
    hostility: member.hostility,
    skillIds: [...member.skillIds],
    affixes: [...member.affixes],
    statuses: [],
  };
}

function createInitialParty(members: readonly CreatureInstance[]): PartyState {
  return {
    members,
    activeIndex: 0,
    maxSize: 3,
  };
}

function computeCodexSummary(
  entries: Readonly<Record<string, CodexEntry>>,
  totalSpeciesCount: number,
): CodexSnapshot {
  let pactedSpeciesCount = 0;
  for (const key of Object.keys(entries)) {
    const entry = entries[key];
    if (entry !== undefined && entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }

  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;

  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

function mergeAffixList(
  existing: readonly string[],
  added: readonly string[],
): readonly string[] {
  const merged = [...existing];
  for (const affixId of added) {
    if (!merged.includes(affixId)) {
      merged.push(affixId);
    }
  }
  return merged;
}

function cloneCodexWithStarters(
  codex: CodexSnapshot | undefined,
  starters: readonly { readonly speciesId: string; readonly affixes: readonly string[] }[],
  contentSpeciesCount?: number,
): CodexSnapshot {
  const clonedEntries: Record<string, CodexEntry> = {};

  if (codex !== undefined) {
    for (const key of Object.keys(codex.entries)) {
      const entry = codex.entries[key];
      if (entry !== undefined) {
        clonedEntries[key] = {
          speciesId: entry.speciesId,
          seenCount: Math.max(0, Math.floor(entry.seenCount)),
          pactedCount: Math.max(0, Math.floor(entry.pactedCount)),
          discoveredAffixes: [...entry.discoveredAffixes],
        };
      }
    }
  }

  for (const starter of starters) {
    const existing = clonedEntries[starter.speciesId];
    if (existing === undefined) {
      clonedEntries[starter.speciesId] = {
        speciesId: starter.speciesId,
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: [...starter.affixes],
      };
    } else {
      clonedEntries[starter.speciesId] = {
        speciesId: existing.speciesId,
        seenCount: Math.max(1, existing.seenCount),
        pactedCount: Math.max(1, existing.pactedCount),
        discoveredAffixes: mergeAffixList(existing.discoveredAffixes, starter.affixes),
      };
    }
  }

  const fallbackTotal =
    contentSpeciesCount !== undefined && contentSpeciesCount > 0
      ? contentSpeciesCount
      : DEFAULT_TOTAL_SPECIES;
  const rawTotal = codex !== undefined ? codex.totalSpeciesCount : fallbackTotal;
  const totalSpeciesCount = Number.isFinite(rawTotal) && rawTotal > 0 ? Math.floor(rawTotal) : 0;

  return computeCodexSummary(clonedEntries, totalSpeciesCount);
}

function recordSpeciesSeen(codex: CodexSnapshot, speciesId: string): CodexSnapshot {
  const existing = codex.entries[speciesId];
  const updatedEntry: CodexEntry =
    existing === undefined
      ? {
          speciesId,
          seenCount: 1,
          pactedCount: 0,
          discoveredAffixes: [],
        }
      : {
          speciesId: existing.speciesId,
          seenCount: existing.seenCount + 1,
          pactedCount: existing.pactedCount,
          discoveredAffixes: [...existing.discoveredAffixes],
        };

  return computeCodexSummary(
    {
      ...codex.entries,
      [speciesId]: updatedEntry,
    },
    codex.totalSpeciesCount,
  );
}

function buildDungeonConfig(floorIndex: number, content?: ContentPack): DungeonConfig {
  const isBossFloor = floorIndex % 3 === 0;
  if (content === undefined || content.encounters.length === 0) {
    return {
      floorIndex,
      isBossFloor,
    };
  }

  const speciesPool: string[] = [];
  let bossSpeciesId: string | undefined;

  for (const entry of content.encounters) {
    if (floorIndex < entry.floorMin || floorIndex > entry.floorMax) {
      continue;
    }
    const speciesId = entry.speciesId.trim();
    if (speciesId.length === 0) {
      continue;
    }
    if (entry.tier === 'boss') {
      if (bossSpeciesId === undefined) {
        bossSpeciesId = speciesId;
      }
    } else {
      if (!Number.isFinite(entry.weight) || entry.weight <= 0) {
        continue;
      }
      const weight = Math.max(1, Math.min(20, Math.floor(entry.weight)));
      for (let w = 0; w < weight; w += 1) {
        speciesPool.push(speciesId);
      }
    }
  }

  if (speciesPool.length > 0 && bossSpeciesId !== undefined) {
    return {
      floorIndex,
      isBossFloor,
      speciesPool,
      bossSpeciesId,
    };
  }
  if (speciesPool.length > 0) {
    return {
      floorIndex,
      isBossFloor,
      speciesPool,
    };
  }
  if (bossSpeciesId !== undefined) {
    return {
      floorIndex,
      isBossFloor,
      bossSpeciesId,
    };
  }
  return {
    floorIndex,
    isBossFloor,
  };
}

function createEnemyCreature(
  encounter: EncounterNode,
  floor: number,
  uidSeed: number,
): CreatureInstance {
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const speciesHash = hashSpeciesId(encounter.speciesId);
  const element = ELEMENTS[speciesHash % ELEMENTS.length] ?? 'fire';
  const clan = CLANS[(speciesHash >>> 3) % CLANS.length] ?? 'ember';

  let maxHp: number;
  let atk: number;
  let def: number;
  let spd: number;
  let shield: number;
  let hostility: number;

  if (encounter.tier === 'boss') {
    maxHp = 72 + floor * 12;
    atk = 13 + floor * 3;
    def = 8 + floor * 2;
    spd = 9 + floor;
    shield = 20;
    hostility = 50;
  } else if (encounter.tier === 'elite') {
    maxHp = 44 + floor * 8;
    atk = 10 + floor * 2;
    def = 6 + floor;
    spd = 8 + floor;
    shield = 10;
    hostility = 35;
  } else {
    maxHp = 28 + floor * 6;
    atk = 7 + floor * 2;
    def = 4 + floor;
    spd = 7 + floor;
    shield = 0;
    hostility = 20;
  }

  return {
    uid: `enemy_${suffix}`,
    speciesId: encounter.speciesId,
    element,
    clan,
    row: 'front',
    level: floor,
    hp: maxHp,
    maxHp,
    shield,
    atk,
    def,
    spd,
    charge: 1,
    weakness: 0,
    hostility,
    skillIds: ['basic_strike'],
    affixes: [],
    statuses: [],
  };
}

function computeInitialPactFactors(
  enemy: CreatureInstance,
  party: PartyState,
  floorHostility: number,
  isBoss: boolean,
): PactFactors {
  let sameClanCount = 0;
  for (const member of party.members) {
    if (member.hp > 0 && member.clan === enemy.clan) {
      sameClanCount += 1;
    }
  }

  const weakness = enemy.weakness;
  const hostility = Math.max(0, floorHostility + enemy.hostility);
  const baseBp = 2500;
  const weaknessBp = weakness * 1000;
  const sameClanBp = sameClanCount * 800;
  const hostilityPenaltyBp = hostility * 50;
  const chanceBp = clampInt(baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp, 500, 9500);
  const bondCondition: PactConditionDef | null = isBoss ? { kind: 'shield_broken' } : null;

  return {
    weakness,
    sameClanCount,
    hostility,
    chanceBp,
    breakdown: {
      baseBp,
      weaknessBp,
      sameClanBp,
      hostilityPenaltyBp,
    },
    bondCondition,
    conditionMet: !isBoss,
  };
}

function mapEncounterMoves(moves: readonly EncounterStepEvent[]): SimEvent[] {
  const events: SimEvent[] = [];
  for (const move of moves) {
    events.push({
      type: 'encounter_moved',
      encounterId: move.encounterId,
      from: move.from,
      to: move.to,
      aiState: move.aiState,
    });
  }
  return events;
}

function enterBattle(
  state: RunState,
  dungeon: DungeonFloor,
  rngState: RngState,
  nextTick: number,
  nextStepsTaken: number,
  encounter: EncounterNode,
  initiatedBy: 'player' | 'enemy',
  priorEvents: readonly SimEvent[],
): RunState {
  const uidDraw = nextUint32(rngState);
  const isBoss = encounter.tier === 'boss';
  const enemy = createEnemyCreature(encounter, state.floor, uidDraw.value);
  const enemyIntents: readonly EnemyIntent[] = [
    {
      actorUid: enemy.uid,
      skillId: enemy.skillIds[0] ?? 'basic_strike',
      targetSide: 'player',
      targetRow: 'front',
      estimatedDamage: enemy.atk,
    },
  ];
  const pactFactors = computeInitialPactFactors(enemy, state.party, state.floorHostility, isBoss);

  const battle: BattleState = {
    turn: 1,
    encounterId: encounter.id,
    enemies: [enemy],
    enemyIntents,
    enemyEnrageStacks: 0,
    enemyShieldBroken: false,
    pactAttempts: 0,
    maxPactAttempts: DEFAULT_MAX_PACT_ATTEMPTS,
    pactFactors,
    awaitingAction: 'player',
    isBoss,
  };

  const events: SimEvent[] = [
    ...priorEvents,
    {
      type: 'encounter_triggered',
      encounterId: encounter.id,
      speciesId: encounter.speciesId,
      tier: encounter.tier,
      initiatedBy,
    },
  ];
  if (isBoss) {
    events.push({
      type: 'boss_appeared',
      encounterId: encounter.id,
      speciesId: encounter.speciesId,
      floor: state.floor,
    });
  }
  events.push({
    type: 'phase_changed',
    from: 'explore',
    to: 'battle',
  });

  return {
    ...state,
    tick: nextTick,
    rngState: uidDraw.state,
    phase: 'battle',
    dungeon,
    codex: recordSpeciesSeen(state.codex, encounter.speciesId),
    battle,
    stats: {
      ...state.stats,
      stepsTaken: nextStepsTaken,
    },
    lastEvents: events,
  };
}

function advanceEncountersAndMaybeEngage(
  state: RunState,
  dungeon: DungeonFloor,
  rngState: RngState,
  nextTick: number,
  nextStepsTaken: number,
  baseEvents: readonly SimEvent[],
): RunState {
  const encounterStep = advanceEncounters(dungeon);
  const events: SimEvent[] = [
    ...baseEvents,
    ...mapEncounterMoves(encounterStep.movedEncounters),
  ];

  if (encounterStep.triggeredEncounterId !== undefined) {
    const triggered = encounterStep.floor.encounters.find(
      (e) => e.id === encounterStep.triggeredEncounterId,
    );
    if (triggered !== undefined) {
      return enterBattle(
        state,
        encounterStep.floor,
        rngState,
        nextTick,
        nextStepsTaken,
        triggered,
        'enemy',
        events,
      );
    }
  }

  return {
    ...state,
    tick: nextTick,
    rngState,
    dungeon: encounterStep.floor,
    stats: {
      ...state.stats,
      stepsTaken: nextStepsTaken,
    },
    lastEvents: events,
  };
}

function withIgnored(state: RunState, nextTick: number, input: Input, reason: string): RunState {
  return {
    ...state,
    tick: nextTick,
    lastEvents: [
      {
        type: 'action_ignored',
        inputType: input.type,
        reason,
      },
    ],
  };
}

function isStandingOnStairs(dungeon: DungeonFloor): boolean {
  return (
    dungeon.playerPos.x === dungeon.stairsPos.x &&
    dungeon.playerPos.y === dungeon.stairsPos.y
  );
}

function handleDescend(state: RunState, nextTick: number, input: Input): RunState {
  if (!isStandingOnStairs(state.dungeon)) {
    return withIgnored(state, nextTick, input, 'not_on_stairs');
  }
  if (!state.dungeon.stairsUnlocked) {
    return withIgnored(state, nextTick, input, 'boss_locks_stairs');
  }
  if (state.floor >= state.maxFloors) {
    return {
      ...state,
      tick: nextTick,
      phase: 'victory',
      lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'victory' }],
    };
  }

  const nextFloor = state.floor + 1;
  const cursor = createRngCursor(state.rngState);
  const nextDungeon = generateDungeonFloor(cursor, buildDungeonConfig(nextFloor));

  return {
    ...state,
    tick: nextTick,
    rngState: cursor.getState(),
    floor: nextFloor,
    floorHostility: 0,
    dungeon: nextDungeon,
    stats: {
      ...state.stats,
      maxFloorReached: Math.max(state.stats.maxFloorReached, nextFloor),
    },
    lastEvents: [
      {
        type: 'floor_descended',
        floor: nextFloor,
        isBossFloor: nextDungeon.isBossFloor,
      },
    ],
  };
}

export function createRun(seed: number, loadout: Loadout): RunState {
  const normalizedSeed = normalizeSeed(seed);
  if (loadout.starterParty.length < 1 || loadout.starterParty.length > 3) {
    throw new RangeError(
      `loadout.starterParty must contain between 1 and 3 creatures, received: ${String(loadout.starterParty.length)}`,
    );
  }

  for (const spec of loadout.starterParty) {
    if (spec.speciesId.trim().length === 0) {
      throw new RangeError('loadout.starterParty entries must have a non-empty speciesId');
    }
  }

  const maxFloors =
    loadout.maxFloors !== undefined &&
    Number.isInteger(loadout.maxFloors) &&
    loadout.maxFloors >= 1
      ? loadout.maxFloors
      : DEFAULT_MAX_FLOORS;

  const cursor = createRngCursor(createRngState(normalizedSeed));
  const members: CreatureInstance[] = [];
  for (const spec of loadout.starterParty) {
    members.push(createStarterCreature(spec, cursor.nextUint32(), loadout.content));
  }

  const dungeon = generateDungeonFloor(cursor, buildDungeonConfig(1, loadout.content));
  const starterSpeciesIds = members.map((m) => m.speciesId);

  return {
    version: 1,
    seed: normalizedSeed,
    tick: 0,
    fixedStepMs: FIXED_STEP_MS,
    rngState: cursor.getState(),
    phase: 'explore',
    floor: 1,
    maxFloors,
    floorHostility: 0,
    dungeon,
    party: createInitialParty(members),
    relics: [],
    codex: cloneCodexWithStarters(loadout.codex, members, loadout.content?.species.length),
    battle: null,
    stats: createInitialStats(),
    lastEvents: [
      {
        type: 'run_started',
        seed: normalizedSeed,
        starterSpeciesIds,
      },
    ],
  };
}

export function step(state: RunState, input: Input): RunState {
  const nextTick = state.tick + 1;

  switch (input.type) {
    case 'move': {
      if (state.phase !== 'explore') {
        return withIgnored(state, nextTick, input, 'not_in_explore_phase');
      }

      const fromPos = state.dungeon.playerPos;
      const moveResult = movePlayer(state.dungeon, input.dir);

      if (moveResult.outcome === 'blocked') {
        return {
          ...state,
          tick: nextTick,
          lastEvents: [{ type: 'move_blocked', dir: input.dir, pos: fromPos }],
        };
      }

      if (moveResult.outcome === 'encounter') {
        const encounter = moveResult.floor.encounters.find(
          (e) => e.id === moveResult.encounterId,
        );
        if (encounter === undefined) {
          return withIgnored(state, nextTick, input, 'encounter_not_found');
        }
        return enterBattle(
          state,
          moveResult.floor,
          state.rngState,
          nextTick,
          state.stats.stepsTaken,
          encounter,
          'player',
          [],
        );
      }

      if (moveResult.outcome === 'shrine') {
        const claimedFloor =
          moveResult.shrineId !== undefined
            ? markShrineClaimed(moveResult.floor, moveResult.shrineId)
            : moveResult.floor;
        const events: SimEvent[] = [
          {
            type: 'moved',
            dir: input.dir,
            from: fromPos,
            to: claimedFloor.playerPos,
            floor: state.floor,
          },
        ];
        if (moveResult.shrineId !== undefined) {
          events.push({
            type: 'shrine_claimed',
            shrineId: moveResult.shrineId,
            pos: claimedFloor.playerPos,
          });
        }
        return advanceEncountersAndMaybeEngage(
          state,
          claimedFloor,
          state.rngState,
          nextTick,
          state.stats.stepsTaken + 1,
          events,
        );
      }

      const movedEvent: SimEvent = {
        type: 'moved',
        dir: input.dir,
        from: fromPos,
        to: moveResult.floor.playerPos,
        floor: state.floor,
      };
      return advanceEncountersAndMaybeEngage(
        state,
        moveResult.floor,
        state.rngState,
        nextTick,
        state.stats.stepsTaken + 1,
        [movedEvent],
      );
    }

    case 'wait': {
      if (state.phase !== 'explore') {
        return withIgnored(state, nextTick, input, 'not_in_explore_phase');
      }
      const rngAdvance = nextUint32(state.rngState);
      return advanceEncountersAndMaybeEngage(
        state,
        state.dungeon,
        rngAdvance.state,
        nextTick,
        state.stats.stepsTaken + 1,
        [{ type: 'waited', tick: nextTick }],
      );
    }

    case 'interact': {
      if (state.phase !== 'explore') {
        return withIgnored(state, nextTick, input, 'not_in_explore_phase');
      }
      if (isStandingOnStairs(state.dungeon)) {
        return handleDescend(state, nextTick, input);
      }
      return {
        ...state,
        tick: nextTick,
        lastEvents: [
          {
            type: 'interacted',
            floor: state.floor,
            pos: state.dungeon.playerPos,
          },
        ],
      };
    }

    case 'descend': {
      if (state.phase !== 'explore') {
        return withIgnored(state, nextTick, input, 'not_in_explore_phase');
      }
      return handleDescend(state, nextTick, input);
    }

    case 'switch_active': {
      if (state.phase !== 'explore' && state.phase !== 'battle') {
        return withIgnored(state, nextTick, input, 'invalid_phase_for_switch');
      }
      const idx = input.memberIndex;
      if (!Number.isInteger(idx) || idx < 0 || idx >= state.party.members.length) {
        return withIgnored(state, nextTick, input, 'member_index_out_of_bounds');
      }
      if (idx === state.party.activeIndex) {
        return withIgnored(state, nextTick, input, 'member_already_active');
      }
      const target = state.party.members[idx];
      if (target === undefined || target.hp <= 0) {
        return withIgnored(state, nextTick, input, 'member_fainted');
      }
      const fromIndex = state.party.activeIndex;
      return {
        ...state,
        tick: nextTick,
        party: {
          ...state.party,
          activeIndex: idx,
        },
        lastEvents: [{ type: 'active_switched', fromIndex, toIndex: idx }],
      };
    }

    case 'flee': {
      if (state.phase !== 'battle' || state.battle === null) {
        return withIgnored(state, nextTick, input, 'not_in_battle_phase');
      }
      if (state.battle.isBoss) {
        return {
          ...state,
          tick: nextTick,
          lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
        };
      }
      return {
        ...state,
        tick: nextTick,
        phase: 'explore',
        floorHostility: state.floorHostility + FLEE_HOSTILITY_DELTA,
        battle: null,
        stats: {
          ...state.stats,
          encountersAvoided: state.stats.encountersAvoided + 1,
        },
        lastEvents: [
          { type: 'fled', succeeded: true, hostilityDelta: FLEE_HOSTILITY_DELTA },
          { type: 'phase_changed', from: 'battle', to: 'explore' },
        ],
      };
    }

    case 'use_skill':
    case 'attempt_pact': {
      if (state.phase !== 'battle' || state.battle === null) {
        return withIgnored(state, nextTick, input, 'not_in_battle_phase');
      }
      return withIgnored(state, nextTick, input, 'battle_module_pending');
    }

    case 'choose_reward': {
      if (state.phase !== 'reward') {
        return withIgnored(state, nextTick, input, 'not_in_reward_phase');
      }
      return withIgnored(state, nextTick, input, 'reward_module_pending');
    }

    case 'restart': {
      const nextSeed =
        input.seed !== undefined
          ? normalizeSeed(input.seed)
          : nextUint32(state.rngState).value;
      const cursor = createRngCursor(createRngState(nextSeed));

      const sourceMembers = state.party.members.slice(0, 3);
      const members: CreatureInstance[] =
        sourceMembers.length > 0
          ? sourceMembers.map((member) => resetCreatureForRestart(member, cursor.nextUint32()))
          : [createStarterCreature({ speciesId: 'starter_echo' }, cursor.nextUint32())];

      const dungeon = generateDungeonFloor(cursor, buildDungeonConfig(1));

      return {
        version: 1,
        seed: nextSeed,
        tick: nextTick,
        fixedStepMs: FIXED_STEP_MS,
        rngState: cursor.getState(),
        phase: 'explore',
        floor: 1,
        maxFloors: state.maxFloors,
        floorHostility: 0,
        dungeon,
        party: createInitialParty(members),
        relics: [],
        codex: cloneCodexWithStarters(state.codex, members),
        battle: null,
        stats: createInitialStats(),
        lastEvents: [{ type: 'run_restarted', seed: nextSeed }],
      };
    }

    default: {
      const _exhaustive: never = input;
      return _exhaustive;
    }
  }
}

export function stateHash(state: RunState): string {
  return computeStateHash(state);
}
