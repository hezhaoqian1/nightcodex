import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { CODEX_DATASET } from '../../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Input as SimInput,
  type Point,
  type RunState,
} from '../../src/sim/index';
import {
  DEFAULT_MAX_FLOORS,
  DEFAULT_STARTER_SPECIES_IDS,
  simulateLiveRun,
} from './live-sim-bench';
import {
  computeCanonicalFrameHash,
  fnv1aHash,
  runStandaloneBattleTrace,
  type CanonicalBattleFrame,
  type CanonicalBattleFrameBody,
  type CanonicalUnitSnapshot,
  type LockstepBattleAction,
  type StandaloneBattleTrace,
} from './sim';

const DIRECTIONS: readonly Direction[] = ['up', 'right', 'down', 'left'];
const DIR_DX: readonly number[] = [0, 1, 0, -1];
const DIR_DY: readonly number[] = [-1, 0, 1, 0];
const MAX_ENTER_BATTLE_STEPS = 250;

export interface LiveLockstepSeedResult {
  readonly seed: number;
  readonly totalFrames: number;
  readonly matchedFrames: number;
  readonly serializedRoundTripFrame: number;
  readonly roundTripHashMatched: boolean;
  readonly firstDivergenceFrame: number | null;
  readonly benchHashAtDivergence: string | null;
  readonly replayHashAtDivergence: string | null;
  readonly finalStateHash: string;
  readonly passed: boolean;
}

export interface LiveLockstepReport {
  readonly seeds: readonly number[];
  readonly maxFloors: number;
  readonly totalFrames: number;
  readonly matchedFrames: number;
  readonly firstDivergenceFrame: number | null;
  readonly firstDivergenceSeed: number | null;
  readonly allMatched: boolean;
  readonly seedResults: readonly LiveLockstepSeedResult[];
  readonly reportHash: string;
}

export interface ParityFieldDiff {
  readonly field: string;
  readonly realEngine: string;
  readonly standaloneSim: string;
  readonly category: string;
}

export interface ActionRejectionDiff {
  readonly realEngine: string | null;
  readonly standaloneSim: string | null;
}

export interface LegacyFrameComparison {
  readonly frame: number;
  readonly action: LockstepBattleAction | null;
  readonly matched: boolean;
  readonly realFrameHash: string | null;
  readonly standaloneFrameHash: string | null;
  readonly realRejectedReason: string | null;
  readonly standaloneRejectedReason: string | null;
  readonly fieldDiffs: readonly ParityFieldDiff[];
}

export interface LegacyParityScenarioSpec {
  readonly id: string;
  readonly title: string;
  readonly focus: string;
  readonly mode: 'raw_encounter' | 'normalized_entry';
  readonly seed: number;
  readonly floor: number;
  readonly starterSpeciesIds: readonly string[];
  readonly enemySpeciesId: string;
  readonly encounterId?: string;
  readonly actions: readonly LockstepBattleAction[];
}

export interface LegacyScenarioResult {
  readonly id: string;
  readonly title: string;
  readonly focus: string;
  readonly mode: 'raw_encounter' | 'normalized_entry';
  readonly seed: number;
  readonly starterSpeciesIds: readonly string[];
  readonly enemySpeciesId: string;
  readonly encounterId: string;
  readonly actions: readonly LockstepBattleAction[];
  readonly stepsToEnterRealBattle: number;
  readonly frame0Matched: boolean;
  readonly firstDivergenceFrame: number | null;
  readonly actionRejectionDiff: ActionRejectionDiff | null;
  readonly fieldDiffs: readonly ParityFieldDiff[];
  readonly frameComparisons: readonly LegacyFrameComparison[];
  readonly scenarioHash: string;
}

export interface LegacyParitySuiteReport {
  readonly scenarioCount: number;
  readonly matchedScenarioCount: number;
  readonly divergedScenarioCount: number;
  readonly scenarios: readonly LegacyScenarioResult[];
  readonly divergenceCategories: readonly string[];
  readonly reportHash: string;
}

export const LEGACY_PARITY_SCENARIOS: readonly LegacyParityScenarioSpec[] = [
  {
    id: 'raw_encounter_entry',
    title: 'Raw Encounter Entry (Frame 0 Structural Divergence)',
    focus: 'Enemy count, levelScale, random affixes, preferredRow, starting charge/hostility, and on_enter setup',
    mode: 'raw_encounter',
    seed: 10001,
    floor: 1,
    starterSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
    enemySpeciesId: 'corrode_moss',
    encounterId: 'enc_f1_moss_candle',
    actions: [{ type: 'use_skill', skillIndex: 0 }],
  },
  {
    id: 'normalized_basic_attack',
    title: 'Normalized Basic Attack (Damage Formula, Corrode DoT/Shred & Enemy Charge)',
    focus: 'M2-B aligned player chargeGain (+1); remaining diffs: damage formula, corrode DoT/DEF shred, and enemy charge',
    mode: 'normalized_entry',
    seed: 10001,
    floor: 1,
    starterSpeciesIds: ['ember_candle', 'corrode_moss'],
    enemySpeciesId: 'corrode_moss',
    actions: [
      { type: 'use_skill', skillIndex: 0 },
      { type: 'use_skill', skillIndex: 0 },
    ],
  },
  {
    id: 'normalized_hp_pct_finisher',
    title: 'Normalized HP% Cost Finisher (ember_sear Recoil & Secondary Self-Shield)',
    focus: 'M2-B enforces hp_pct (10%) recoil; remaining diffs: secondary +14 self-shield on damage skill, damage formula & enemy AI',
    mode: 'normalized_entry',
    seed: 10002,
    floor: 1,
    starterSpeciesIds: ['ember_candle', 'seal_stele'],
    enemySpeciesId: 'corrode_moss',
    actions: [{ type: 'use_skill', skillIndex: 1 }],
  },
  {
    id: 'normalized_charge_gated_skill',
    title: 'Normalized Charge-Gated Skill (ember_molten Cost=2 Gate — Aligned in M2-B)',
    focus: 'Verifies both engines reject charge:2 cast at charge=1 with insufficient_charge and bit-identical Frame 0 & Frame 1 hashes',
    mode: 'normalized_entry',
    seed: 10003,
    floor: 1,
    starterSpeciesIds: ['ember_brazier', 'seal_stele'],
    enemySpeciesId: 'corrode_moss',
    actions: [{ type: 'use_skill', skillIndex: 1 }],
  },
  {
    id: 'normalized_switch_and_sweep',
    title: 'Normalized Switch & Even-Turn Backline Sweep',
    focus: 'Switch counter-attack, on_turn_end shield passive, enemy AI choice, and even-turn 60% backline sweep',
    mode: 'normalized_entry',
    seed: 10004,
    floor: 1,
    starterSpeciesIds: ['echo_eave', 'seal_stele'],
    enemySpeciesId: 'corrode_moss',
    actions: [
      { type: 'switch_active', partyIndex: 1 },
      { type: 'use_skill', skillIndex: 0 },
    ],
  },
  {
    id: 'normalized_pact_and_enrage',
    title: 'Normalized Utility Skill & Pact / Post-Battle Heal Divergence',
    focus: 'M2-B aligned zero-damage apply_weakness (uni_moss_dew); remaining diffs: calm_hostility, secondary heal, corrode & post-pact recruit',
    mode: 'normalized_entry',
    seed: 10005,
    floor: 1,
    starterSpeciesIds: ['corrode_moss', 'seal_stele'],
    enemySpeciesId: 'corrode_moss',
    actions: [
      { type: 'use_skill', skillIndex: 2 },
      { type: 'attempt_pact' },
    ],
  },
];

export function verifyLiveBenchLockstep(
  seeds: readonly number[],
  maxFloors?: number,
): LiveLockstepReport {
  const effectiveMaxFloors =
    maxFloors !== undefined && Number.isInteger(maxFloors) && maxFloors >= 1
      ? maxFloors
      : DEFAULT_MAX_FLOORS;

  let totalFrames = 0;
  let matchedFrames = 0;
  let firstDivergenceFrame: number | null = null;
  let firstDivergenceSeed: number | null = null;
  const seedResults: LiveLockstepSeedResult[] = [];

  for (const seed of seeds) {
    const benchResult = simulateLiveRun(seed, {
      maxFloors: effectiveMaxFloors,
      starterSpeciesIds: DEFAULT_STARTER_SPECIES_IDS,
      recordSteps: true,
    });

    const recordedSteps = benchResult.recordedSteps ?? [];
    const benchInitialHash = benchResult.initialStateHash ?? '';

    let state = createRun(seed, {
      starterParty: DEFAULT_STARTER_SPECIES_IDS.map((speciesId) => ({ speciesId })),
      content: CONTENT_PACK,
      maxFloors: effectiveMaxFloors,
    });

    let seedTotalFrames = 1;
    let seedMatchedFrames = 0;
    let seedFirstDivergenceFrame: number | null = null;
    let benchHashAtDivergence: string | null = null;
    let replayHashAtDivergence: string | null = null;

    const replayInitialHash = stateHash(state);
    if (replayInitialHash === benchInitialHash) {
      seedMatchedFrames += 1;
    } else {
      seedFirstDivergenceFrame = 0;
      benchHashAtDivergence = benchInitialHash;
      replayHashAtDivergence = replayInitialHash;
    }

    const roundTripStepIndex = Math.floor(recordedSteps.length / 2);
    let roundTripHashMatched = true;

    for (let i = 0; i < recordedSteps.length; i += 1) {
      const rec = recordedSteps[i];
      if (rec === undefined) {
        continue;
      }

      if (i === roundTripStepIndex) {
        const beforeRoundTripHash = stateHash(state);
        const serialized = JSON.stringify(state);
        state = JSON.parse(serialized) as RunState;
        const afterRoundTripHash = stateHash(state);
        if (beforeRoundTripHash !== afterRoundTripHash) {
          roundTripHashMatched = false;
          if (seedFirstDivergenceFrame === null) {
            seedFirstDivergenceFrame = i;
            benchHashAtDivergence = beforeRoundTripHash;
            replayHashAtDivergence = afterRoundTripHash;
          }
        }
      }

      state = step(state, rec.input, CONTENT_PACK);
      const replayHash = stateHash(state);
      seedTotalFrames += 1;

      if (replayHash === rec.stateHash) {
        seedMatchedFrames += 1;
      } else if (seedFirstDivergenceFrame === null) {
        seedFirstDivergenceFrame = rec.frameIndex;
        benchHashAtDivergence = rec.stateHash;
        replayHashAtDivergence = replayHash;
      }
    }

    const finalStateHash = stateHash(state);
    if (finalStateHash !== benchResult.finalStateHash && seedFirstDivergenceFrame === null) {
      seedFirstDivergenceFrame = recordedSteps.length;
      benchHashAtDivergence = benchResult.finalStateHash;
      replayHashAtDivergence = finalStateHash;
    }

    const passed =
      seedFirstDivergenceFrame === null &&
      seedMatchedFrames === seedTotalFrames &&
      roundTripHashMatched;

    totalFrames += seedTotalFrames;
    matchedFrames += seedMatchedFrames;
    if (!passed && firstDivergenceSeed === null) {
      firstDivergenceSeed = seed;
      firstDivergenceFrame = seedFirstDivergenceFrame ?? 0;
    }

    seedResults.push({
      seed,
      totalFrames: seedTotalFrames,
      matchedFrames: seedMatchedFrames,
      serializedRoundTripFrame: roundTripStepIndex,
      roundTripHashMatched,
      firstDivergenceFrame: seedFirstDivergenceFrame,
      benchHashAtDivergence,
      replayHashAtDivergence,
      finalStateHash,
      passed,
    });
  }

  const allMatched = firstDivergenceFrame === null && matchedFrames === totalFrames;
  const reportHash = fnv1aHash(
    JSON.stringify({
      maxFloors: effectiveMaxFloors,
      totalFrames,
      matchedFrames,
      firstDivergenceSeed,
      firstDivergenceFrame,
      seedResults: seedResults.map((r) => ({
        seed: r.seed,
        totalFrames: r.totalFrames,
        matchedFrames: r.matchedFrames,
        roundTripFrame: r.serializedRoundTripFrame,
        roundTripHashMatched: r.roundTripHashMatched,
        firstDivergenceFrame: r.firstDivergenceFrame,
        finalStateHash: r.finalStateHash,
      })),
    }),
  );

  return {
    seeds: [...seeds],
    maxFloors: effectiveMaxFloors,
    totalFrames,
    matchedFrames,
    firstDivergenceFrame,
    firstDivergenceSeed,
    allMatched,
    seedResults,
    reportHash,
  };
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function findNextStepToCommonEncounter(
  floor: DungeonFloor,
  enemySpeciesId: string,
  avoidEliteRadius: boolean,
  avoidShrines: boolean,
): Direction | null {
  const width = floor.width;
  const height = floor.height;
  const total = width * height;
  const dist = new Int32Array(total);
  const firstDir = new Int8Array(total);
  const queue = new Int32Array(total);
  dist.fill(-1);
  firstDir.fill(-1);

  const blocked = new Uint8Array(total);
  if (avoidShrines) {
    for (const shrine of floor.shrines) {
      if (!shrine.claimed) {
        blocked[shrine.pos.y * width + shrine.pos.x] = 1;
      }
    }
  }

  const hazardEncounters: EncounterNode[] = [];
  for (const enc of floor.encounters) {
    if (enc.resolved) {
      continue;
    }
    if (enc.tier !== 'common' || enc.speciesId !== enemySpeciesId) {
      hazardEncounters.push(enc);
      blocked[enc.pos.y * width + enc.pos.x] = 1;
    }
  }

  if (avoidEliteRadius && hazardEncounters.length > 0) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const pt: Point = { x, y };
        for (const hazard of hazardEncounters) {
          if (manhattan(pt, hazard.pos) <= hazard.aggroRadius + 1) {
            blocked[y * width + x] = 1;
            break;
          }
        }
      }
    }
  }

  const startIdx = floor.playerPos.y * width + floor.playerPos.x;
  blocked[startIdx] = 0;

  let head = 0;
  let tail = 0;
  dist[startIdx] = 0;
  queue[tail] = startIdx;
  tail += 1;

  while (head < tail) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) {
      break;
    }
    const curDist = dist[cur] ?? -1;
    const curFirstDir = firstDir[cur] ?? -1;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (let d = 0; d < 4; d += 1) {
      const nx = cx + (DIR_DX[d] ?? 0);
      const ny = cy + (DIR_DY[d] ?? 0);
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) {
        continue;
      }
      const tile = floor.tiles[nIdx];
      if (tile === undefined || tile === 'wall') {
        continue;
      }
      if (blocked[nIdx] === 1) {
        continue;
      }
      dist[nIdx] = curDist + 1;
      firstDir[nIdx] = curFirstDir === -1 ? d : curFirstDir;
      queue[tail] = nIdx;
      tail += 1;
    }
  }

  let bestEncounter: EncounterNode | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const enc of floor.encounters) {
    if (enc.resolved || enc.tier !== 'common' || enc.speciesId !== enemySpeciesId) {
      continue;
    }
    const d = dist[enc.pos.y * width + enc.pos.x] ?? -1;
    if (d <= 0) {
      continue;
    }
    if (
      d < bestDist ||
      (d === bestDist && bestEncounter !== null && enc.id < bestEncounter.id)
    ) {
      bestDist = d;
      bestEncounter = enc;
    }
  }

  if (bestEncounter === null) {
    return null;
  }
  const dirIdx = firstDir[bestEncounter.pos.y * width + bestEncounter.pos.x] ?? -1;
  return dirIdx >= 0 && dirIdx < DIRECTIONS.length ? (DIRECTIONS[dirIdx] ?? null) : null;
}

interface RealBattleEntry {
  readonly state: RunState;
  readonly contentPack: ContentPack;
  readonly stepsToEnter: number;
}

function enterRealBattle(
  seed: number,
  starterSpeciesIds: readonly string[],
  enemySpeciesId: string,
): RealBattleEntry {
  const singleEnemyPack: ContentPack = {
    ...CONTENT_PACK,
    encounters: [
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: enemySpeciesId,
        weight: 10,
        tier: 'common',
      },
    ],
  };

  let state = createRun(seed, {
    starterParty: starterSpeciesIds.map((speciesId) => ({ speciesId })),
    content: singleEnemyPack,
    maxFloors: 1,
  });

  let stepsToEnter = 0;

  for (let i = 0; i < MAX_ENTER_BATTLE_STEPS; i += 1) {
    if (state.phase === 'battle' && state.battle !== null) {
      break;
    }
    if (state.phase !== 'explore') {
      throw new Error(
        `enterRealBattle(seed=${String(seed)}, enemy=${enemySpeciesId}) exited explore unexpectedly into phase=${state.phase}.`,
      );
    }

    const dir =
      findNextStepToCommonEncounter(state.dungeon, enemySpeciesId, true, true) ??
      findNextStepToCommonEncounter(state.dungeon, enemySpeciesId, false, true) ??
      findNextStepToCommonEncounter(state.dungeon, enemySpeciesId, false, false);

    if (dir === null) {
      throw new Error(
        `enterRealBattle(seed=${String(seed)}, enemy=${enemySpeciesId}) could not find a reachable common encounter on Floor 1.`,
      );
    }

    state = step(state, { type: 'move', dir }, singleEnemyPack);
    stepsToEnter += 1;
  }

  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error(
      `enterRealBattle(seed=${String(seed)}, enemy=${enemySpeciesId}) did not enter battle within ${String(MAX_ENTER_BATTLE_STEPS)} steps.`,
    );
  }
  if (state.floorHostility !== 0 || state.battle.turn !== 1) {
    throw new Error(
      `enterRealBattle(seed=${String(seed)}, enemy=${enemySpeciesId}) entered battle with dirty state: floorHostility=${String(state.floorHostility)}, turn=${String(state.battle.turn)}.`,
    );
  }
  for (const member of state.party.members) {
    if (member.hp !== member.maxHp) {
      throw new Error(
        `enterRealBattle(seed=${String(seed)}, enemy=${enemySpeciesId}) entered battle without full party HP.`,
      );
    }
  }

  return {
    state,
    contentPack: singleEnemyPack,
    stepsToEnter,
  };
}

function projectRealUnit(unit: CreatureInstance, enrageStacks: number): CanonicalUnitSnapshot {
  return {
    speciesId: unit.speciesId,
    row: unit.row,
    hp: unit.hp,
    maxHp: unit.maxHp,
    atk: unit.atk,
    def: unit.def,
    spd: unit.spd,
    shield: unit.shield,
    charge: unit.charge,
    weakness: unit.weakness,
    hostility: unit.hostility,
    enrageStacks,
  };
}

function projectRealBattleFrame(
  state: RunState,
  frameIndex: number,
  lastBattle: BattleState,
): CanonicalBattleFrame {
  const phase: 'battle' | 'explore' | 'gameover' =
    state.phase === 'battle'
      ? 'battle'
      : state.phase === 'gameover'
        ? 'gameover'
        : 'explore';

  const battle = state.battle;
  let turn: number;
  let enemyShieldBroken: boolean;
  let enemyAdvantageHits: number;
  let pactChanceBp: number | null;
  let pactConditionMet: boolean | null;
  let enemies: readonly CanonicalUnitSnapshot[];

  if (battle !== null) {
    turn = battle.turn;
    enemyShieldBroken = battle.enemyShieldBroken;
    enemyAdvantageHits = battle.enemyAdvantageHits;
    pactChanceBp = battle.pactFactors.chanceBp;
    pactConditionMet = battle.pactFactors.conditionMet;
    enemies = battle.enemies.map((e) => projectRealUnit(e, battle.enemyEnrageStacks));
  } else {
    turn = lastBattle.turn;
    const enemyUids = new Set(lastBattle.enemies.map((e) => e.uid));
    const shieldBrokenOnFinish = state.lastEvents.some(
      (ev) => ev.type === 'shield_broken' && enemyUids.has(ev.targetUid),
    );
    const advantageOnFinish = state.lastEvents.some(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.relation === 'advantage' &&
        enemyUids.has(ev.targetUid),
    );
    enemyShieldBroken = lastBattle.enemyShieldBroken || shieldBrokenOnFinish;
    enemyAdvantageHits = lastBattle.enemyAdvantageHits + (advantageOnFinish ? 1 : 0);
    pactChanceBp = null;
    pactConditionMet = null;
    enemies = lastBattle.enemies.map((e) =>
      phase === 'explore'
        ? { ...projectRealUnit(e, lastBattle.enemyEnrageStacks), hp: 0, shield: 0 }
        : projectRealUnit(e, lastBattle.enemyEnrageStacks),
    );
  }

  const body: CanonicalBattleFrameBody = {
    frame: frameIndex,
    turn,
    phase,
    activeIndex: state.party.activeIndex,
    floorHostility: state.floorHostility,
    enemyShieldBroken,
    enemyAdvantageHits,
    pactChanceBp,
    pactConditionMet,
    party: state.party.members.map((m) => projectRealUnit(m, 0)),
    enemies,
  };

  return {
    ...body,
    frameHash: computeCanonicalFrameHash(body),
  };
}

function mapLockstepActionToSimInput(action: LockstepBattleAction): SimInput {
  switch (action.type) {
    case 'use_skill':
      return { type: 'use_skill', skillIndex: action.skillIndex };
    case 'switch_active':
      return { type: 'switch_active', memberIndex: action.partyIndex };
    case 'attempt_pact':
      return { type: 'attempt_pact' };
  }
}

function diffUnitLists(
  prefix: 'party' | 'enemies',
  realUnits: readonly CanonicalUnitSnapshot[],
  simUnits: readonly CanonicalUnitSnapshot[],
  frameIndex: number,
  diffs: ParityFieldDiff[],
): void {
  if (realUnits.length !== simUnits.length) {
    diffs.push({
      field: `${prefix}.length`,
      realEngine: String(realUnits.length),
      standaloneSim: String(simUnits.length),
      category: 'encounter_composition',
    });
  }

  const sharedCount = Math.min(realUnits.length, simUnits.length);
  for (let i = 0; i < sharedCount; i += 1) {
    const r = realUnits[i];
    const s = simUnits[i];
    if (r === undefined || s === undefined) {
      continue;
    }
    const base = `${prefix}[${String(i)}]`;
    const statCategory =
      frameIndex === 0
        ? 'stat_scaling_and_affixes'
        : r.enrageStacks !== s.enrageStacks || r.enrageStacks > 0 || s.enrageStacks > 0
          ? 'enrage_scaling'
          : 'stat_scaling_and_affixes';

    if (r.speciesId !== s.speciesId) {
      diffs.push({
        field: `${base}.speciesId`,
        realEngine: r.speciesId,
        standaloneSim: s.speciesId,
        category: 'encounter_composition',
      });
    }
    if (r.row !== s.row) {
      diffs.push({
        field: `${base}.row`,
        realEngine: r.row,
        standaloneSim: s.row,
        category: 'row_and_formation',
      });
    }
    if (r.hp !== s.hp) {
      diffs.push({
        field: `${base}.hp`,
        realEngine: String(r.hp),
        standaloneSim: String(s.hp),
        category: 'damage_and_healing',
      });
    }
    if (r.maxHp !== s.maxHp) {
      diffs.push({
        field: `${base}.maxHp`,
        realEngine: String(r.maxHp),
        standaloneSim: String(s.maxHp),
        category: 'stat_scaling_and_affixes',
      });
    }
    if (r.atk !== s.atk) {
      diffs.push({
        field: `${base}.atk`,
        realEngine: String(r.atk),
        standaloneSim: String(s.atk),
        category: statCategory,
      });
    }
    if (r.def !== s.def) {
      diffs.push({
        field: `${base}.def`,
        realEngine: String(r.def),
        standaloneSim: String(s.def),
        category: statCategory,
      });
    }
    if (r.spd !== s.spd) {
      diffs.push({
        field: `${base}.spd`,
        realEngine: String(r.spd),
        standaloneSim: String(s.spd),
        category: statCategory,
      });
    }
    if (r.shield !== s.shield) {
      diffs.push({
        field: `${base}.shield`,
        realEngine: String(r.shield),
        standaloneSim: String(s.shield),
        category: 'shield_and_break',
      });
    }
    if (r.charge !== s.charge) {
      diffs.push({
        field: `${base}.charge`,
        realEngine: String(r.charge),
        standaloneSim: String(s.charge),
        category: 'charge_economy',
      });
    }
    if (r.weakness !== s.weakness) {
      diffs.push({
        field: `${base}.weakness`,
        realEngine: String(r.weakness),
        standaloneSim: String(s.weakness),
        category: 'status_and_weakness',
      });
    }
    if (r.hostility !== s.hostility) {
      diffs.push({
        field: `${base}.hostility`,
        realEngine: String(r.hostility),
        standaloneSim: String(s.hostility),
        category: 'hostility_and_pact',
      });
    }
    if (r.enrageStacks !== s.enrageStacks) {
      diffs.push({
        field: `${base}.enrageStacks`,
        realEngine: String(r.enrageStacks),
        standaloneSim: String(s.enrageStacks),
        category: 'enrage_scaling',
      });
    }
  }
}

function diffCanonicalFrames(
  realFrame: CanonicalBattleFrame | undefined,
  simFrame: CanonicalBattleFrame | undefined,
  realRejectedReason: string | null,
  simRejectedReason: string | null,
): readonly ParityFieldDiff[] {
  const diffs: ParityFieldDiff[] = [];

  if (realRejectedReason !== simRejectedReason) {
    diffs.push({
      field: 'actionRejected',
      realEngine: realRejectedReason ?? 'accepted',
      standaloneSim: simRejectedReason ?? 'accepted',
      category: 'action_gate_and_validation',
    });
  }

  if (realFrame === undefined || simFrame === undefined) {
    diffs.push({
      field: 'framePresence',
      realEngine: realFrame !== undefined ? `present(phase=${realFrame.phase})` : 'ended',
      standaloneSim: simFrame !== undefined ? `present(phase=${simFrame.phase})` : 'ended',
      category: 'battle_outcome',
    });
    return diffs;
  }

  if (realFrame.turn !== simFrame.turn) {
    diffs.push({
      field: 'turn',
      realEngine: String(realFrame.turn),
      standaloneSim: String(simFrame.turn),
      category: 'turn_progression',
    });
  }
  if (realFrame.phase !== simFrame.phase) {
    diffs.push({
      field: 'phase',
      realEngine: realFrame.phase,
      standaloneSim: simFrame.phase,
      category: 'battle_outcome',
    });
  }
  if (realFrame.activeIndex !== simFrame.activeIndex) {
    diffs.push({
      field: 'activeIndex',
      realEngine: String(realFrame.activeIndex),
      standaloneSim: String(simFrame.activeIndex),
      category: 'party_switching',
    });
  }
  if (realFrame.floorHostility !== simFrame.floorHostility) {
    diffs.push({
      field: 'floorHostility',
      realEngine: String(realFrame.floorHostility),
      standaloneSim: String(simFrame.floorHostility),
      category: 'hostility_and_pact',
    });
  }
  if (realFrame.enemyShieldBroken !== simFrame.enemyShieldBroken) {
    diffs.push({
      field: 'enemyShieldBroken',
      realEngine: String(realFrame.enemyShieldBroken),
      standaloneSim: String(simFrame.enemyShieldBroken),
      category: 'shield_and_break',
    });
  }
  if (realFrame.enemyAdvantageHits !== simFrame.enemyAdvantageHits) {
    diffs.push({
      field: 'enemyAdvantageHits',
      realEngine: String(realFrame.enemyAdvantageHits),
      standaloneSim: String(simFrame.enemyAdvantageHits),
      category: 'elemental_tracking',
    });
  }
  if (realFrame.pactChanceBp !== simFrame.pactChanceBp) {
    diffs.push({
      field: 'pactChanceBp',
      realEngine: String(realFrame.pactChanceBp),
      standaloneSim: String(simFrame.pactChanceBp),
      category: 'hostility_and_pact',
    });
  }
  if (realFrame.pactConditionMet !== simFrame.pactConditionMet) {
    diffs.push({
      field: 'pactConditionMet',
      realEngine: String(realFrame.pactConditionMet),
      standaloneSim: String(simFrame.pactConditionMet),
      category: 'hostility_and_pact',
    });
  }

  diffUnitLists('party', realFrame.party, simFrame.party, realFrame.frame, diffs);
  diffUnitLists('enemies', realFrame.enemies, simFrame.enemies, realFrame.frame, diffs);

  return diffs;
}

function runSingleLegacyScenario(spec: LegacyParityScenarioSpec): LegacyScenarioResult {
  const entry = enterRealBattle(spec.seed, spec.starterSpeciesIds, spec.enemySpeciesId);
  let realState = entry.state;
  const initialRealBattle = realState.battle;
  if (initialRealBattle === null) {
    throw new Error(`Scenario ${spec.id}: expected active battle state at frame 0.`);
  }

  let lastRealBattle: BattleState = initialRealBattle;
  const realFrames: CanonicalBattleFrame[] = [
    projectRealBattleFrame(realState, 0, lastRealBattle),
  ];
  const realRejections: (string | null)[] = [];

  for (const action of spec.actions) {
    if (realState.phase !== 'battle' || realState.battle === null) {
      break;
    }
    lastRealBattle = realState.battle;
    realState = step(realState, mapLockstepActionToSimInput(action), entry.contentPack);

    let rejectedReason: string | null = null;
    for (const ev of realState.lastEvents) {
      if (ev.type === 'action_ignored') {
        rejectedReason = ev.reason;
        break;
      }
    }
    realRejections.push(rejectedReason);
    realFrames.push(projectRealBattleFrame(realState, realFrames.length, lastRealBattle));
  }

  const standaloneTrace: StandaloneBattleTrace = runStandaloneBattleTrace(CODEX_DATASET, {
    seed: spec.seed,
    floor: spec.floor,
    starterSpeciesIds: spec.starterSpeciesIds,
    enemySpeciesId: spec.enemySpeciesId,
    ...(spec.encounterId !== undefined ? { encounterId: spec.encounterId } : {}),
    mode: spec.mode,
    actions: spec.actions,
  });

  const maxFrameCount = Math.max(realFrames.length, standaloneTrace.frames.length);
  const frameComparisons: LegacyFrameComparison[] = [];
  let firstDivergenceFrame: number | null = null;
  let firstActionRejectionDiff: ActionRejectionDiff | null = null;
  let firstFieldDiffs: readonly ParityFieldDiff[] = [];

  for (let f = 0; f < maxFrameCount; f += 1) {
    const rFrame = realFrames[f];
    const sFrame = standaloneTrace.frames[f];
    const action = f > 0 ? (spec.actions[f - 1] ?? null) : null;
    const rRejected = f > 0 ? (realRejections[f - 1] ?? null) : null;
    const sRejected = f > 0 ? (standaloneTrace.steps[f - 1]?.actionRejectedReason ?? null) : null;

    const hashMatches =
      rFrame !== undefined && sFrame !== undefined && rFrame.frameHash === sFrame.frameHash;
    const rejectionMatches = rRejected === sRejected;
    const matched = hashMatches && rejectionMatches;
    const diffs = matched ? [] : diffCanonicalFrames(rFrame, sFrame, rRejected, sRejected);

    frameComparisons.push({
      frame: f,
      action,
      matched,
      realFrameHash: rFrame?.frameHash ?? null,
      standaloneFrameHash: sFrame?.frameHash ?? null,
      realRejectedReason: rRejected,
      standaloneRejectedReason: sRejected,
      fieldDiffs: diffs,
    });

    if (!matched && firstDivergenceFrame === null) {
      firstDivergenceFrame = f;
      firstFieldDiffs = diffs;
      firstActionRejectionDiff = !rejectionMatches
        ? { realEngine: rRejected, standaloneSim: sRejected }
        : null;
    }
  }

  const frame0Matched = frameComparisons[0]?.matched ?? false;
  const scenarioHash = fnv1aHash(
    JSON.stringify({
      id: spec.id,
      mode: spec.mode,
      seed: spec.seed,
      encounterId: standaloneTrace.encounterId,
      frame0Matched,
      firstDivergenceFrame,
      actionRejectionDiff: firstActionRejectionDiff,
      frameComparisons: frameComparisons.map((fc) => ({
        frame: fc.frame,
        matched: fc.matched,
        realFrameHash: fc.realFrameHash,
        standaloneFrameHash: fc.standaloneFrameHash,
        realRejectedReason: fc.realRejectedReason,
        standaloneRejectedReason: fc.standaloneRejectedReason,
        fieldDiffs: fc.fieldDiffs,
      })),
    }),
  );

  return {
    id: spec.id,
    title: spec.title,
    focus: spec.focus,
    mode: spec.mode,
    seed: spec.seed,
    starterSpeciesIds: spec.starterSpeciesIds,
    enemySpeciesId: spec.enemySpeciesId,
    encounterId: standaloneTrace.encounterId,
    actions: spec.actions,
    stepsToEnterRealBattle: entry.stepsToEnter,
    frame0Matched,
    firstDivergenceFrame,
    actionRejectionDiff: firstActionRejectionDiff,
    fieldDiffs: firstFieldDiffs,
    frameComparisons,
    scenarioHash,
  };
}

export function runLegacyVsRealParitySuite(): LegacyParitySuiteReport {
  const scenarios = LEGACY_PARITY_SCENARIOS.map(runSingleLegacyScenario);

  let matchedScenarioCount = 0;
  let divergedScenarioCount = 0;
  const categorySet = new Set<string>();

  for (const scenario of scenarios) {
    if (scenario.firstDivergenceFrame === null) {
      matchedScenarioCount += 1;
    } else {
      divergedScenarioCount += 1;
    }
    for (const fc of scenario.frameComparisons) {
      for (const diff of fc.fieldDiffs) {
        categorySet.add(diff.category);
      }
    }
  }

  const divergenceCategories = [...categorySet].sort();
  const reportHash = fnv1aHash(
    JSON.stringify({
      scenarioCount: scenarios.length,
      matchedScenarioCount,
      divergedScenarioCount,
      divergenceCategories,
      scenarioHashes: scenarios.map((s) => `${s.id}:${s.scenarioHash}`),
    }),
  );

  return {
    scenarioCount: scenarios.length,
    matchedScenarioCount,
    divergedScenarioCount,
    scenarios,
    divergenceCategories,
    reportHash,
  };
}

function formatActionLabel(action: LockstepBattleAction): string {
  switch (action.type) {
    case 'use_skill':
      return `use_skill(${String(action.skillIndex)})`;
    case 'switch_active':
      return `switch_active(${String(action.partyIndex)})`;
    case 'attempt_pact':
      return 'attempt_pact()';
  }
}

export function formatParityReportMarkdown(
  liveReport: LiveLockstepReport,
  legacyReport: LegacyParitySuiteReport,
): string {
  const lines: string[] = [];
  lines.push('# Nightcodex Frame-by-Frame Engine Parity Report');
  lines.push('');

  lines.push('## Part 1: Live Bench (`live-sim-bench.ts`) vs Real Engine (`src/sim/index.ts`) Lockstep');
  lines.push(`- **Lockstep Status**: ${liveReport.allMatched ? 'PASS (100% Bit-Identical)' : 'FAIL (Divergence Detected)'}`);
  lines.push(`- **Report Hash (FNV-1a)**: \`${liveReport.reportHash}\``);
  lines.push(`- **Seeds Verified**: ${liveReport.seeds.map((s) => `\`${String(s)}\``).join(', ')} (MaxFloors=${String(liveReport.maxFloors)})`);
  lines.push(`- **Matched Frames**: ${String(liveReport.matchedFrames)} / ${String(liveReport.totalFrames)}`);
  lines.push(
    `- **First Divergence**: ${
      liveReport.firstDivergenceFrame === null
        ? 'None (`null`)'
        : `seed=${String(liveReport.firstDivergenceSeed)}, frame=${String(liveReport.firstDivergenceFrame)}`
    }`,
  );
  lines.push('');
  lines.push('| Seed | Frames Matched | JSON Round-Trip Frame | Round-Trip Hash OK | First Divergence | Final State Hash |');
  lines.push('|---:|---:|---:|---|---|---|');
  for (const row of liveReport.seedResults) {
    lines.push(
      `| ${String(row.seed)} | ${String(row.matchedFrames)}/${String(row.totalFrames)} | Frame ${String(row.serializedRoundTripFrame)} | ${row.roundTripHashMatched ? 'PASS' : 'FAIL'} | ${row.firstDivergenceFrame === null ? 'None' : `Frame ${String(row.firstDivergenceFrame)}`} | \`${row.finalStateHash}\` |`,
    );
  }
  lines.push('');

  lines.push('## Part 2: Standalone Balance Sim (`tools/balance/sim.ts`) vs Real Engine (`src/sim/index.ts`)');
  lines.push(`- **Suite Hash (FNV-1a)**: \`${legacyReport.reportHash}\``);
  lines.push(
    `- **Scenarios**: ${String(legacyReport.scenarioCount)} total (${String(legacyReport.matchedScenarioCount)} matched, ${String(legacyReport.divergedScenarioCount)} diverged)`,
  );
  lines.push(
    `- **Divergence Categories Detected (${String(legacyReport.divergenceCategories.length)})**: ${legacyReport.divergenceCategories.map((c) => `\`${c}\``).join(', ')}`,
  );
  lines.push('');
  lines.push('| Scenario | Mode | Seed | Actions | Frame 0 Match | First Divergence | Diff Count | Scenario Hash |');
  lines.push('|---|---|---:|---|---|---|---:|---|');
  for (const sc of legacyReport.scenarios) {
    lines.push(
      `| \`${sc.id}\` | \`${sc.mode}\` | ${String(sc.seed)} | ${sc.actions.map(formatActionLabel).join(' -> ')} | ${sc.frame0Matched ? 'YES' : 'NO'} | ${sc.firstDivergenceFrame === null ? 'None' : `Frame ${String(sc.firstDivergenceFrame)}`} | ${String(sc.fieldDiffs.length)} | \`${sc.scenarioHash}\` |`,
    );
  }
  lines.push('');

  for (const sc of legacyReport.scenarios) {
    lines.push(`### Scenario: \`${sc.id}\` — ${sc.title}`);
    lines.push(`- **Focus**: ${sc.focus}`);
    lines.push(
      `- **Setup**: mode=\`${sc.mode}\`, seed=\`${String(sc.seed)}\`, party=[${sc.starterSpeciesIds.map((id) => `\`${id}\``).join(', ')}], enemy=\`${sc.enemySpeciesId}\` (sim encounter=\`${sc.encounterId}\`, real battle entry steps=${String(sc.stepsToEnterRealBattle)})`,
    );
    lines.push(
      `- **Frame 0 Match**: ${sc.frame0Matched ? 'YES (bit-identical canonical hash)' : 'NO (diverges at entry)'} | **First Divergence**: ${sc.firstDivergenceFrame === null ? 'None' : `Frame ${String(sc.firstDivergenceFrame)}`}`,
    );
    if (sc.actionRejectionDiff !== null) {
      lines.push(
        `- **Action Rejection Diff**: realEngine=\`${sc.actionRejectionDiff.realEngine ?? 'accepted'}\` vs standaloneSim=\`${sc.actionRejectionDiff.standaloneSim ?? 'accepted'}\``,
      );
    }

    for (const fc of sc.frameComparisons) {
      const actionNote = fc.action !== null ? ` after \`${formatActionLabel(fc.action)}\`` : ' (battle start)';
      if (fc.matched) {
        lines.push(
          `- **Frame ${String(fc.frame)}**${actionNote}: MATCH (\`${fc.realFrameHash ?? 'n/a'}\`)`,
        );
      } else {
        lines.push(
          `- **Frame ${String(fc.frame)}**${actionNote}: DIVERGED (real=\`${fc.realFrameHash ?? 'ended'}\` vs sim=\`${fc.standaloneFrameHash ?? 'ended'}\`)`,
        );
        lines.push('  | Field | Real Engine (`src/sim`) | Standalone Sim (`sim.ts`) | Category |');
        lines.push('  |---|---|---|---|');
        for (const diff of fc.fieldDiffs) {
          lines.push(
            `  | \`${diff.field}\` | \`${diff.realEngine}\` | \`${diff.standaloneSim}\` | \`${diff.category}\` |`,
          );
        }
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

function parseSeedsFlag(args: readonly string[]): readonly number[] {
  for (const arg of args) {
    if (arg.startsWith('--seeds=')) {
      const parsed = arg
        .slice('--seeds='.length)
        .split(',')
        .map((part) => Number.parseInt(part.trim(), 10))
        .filter((num) => Number.isSafeInteger(num));
      if (parsed.length > 0) {
        return parsed;
      }
    }
  }
  return [10001, 10002, 10003];
}

function parseIntFlag(args: readonly string[], prefix: string, fallback: number): number {
  for (const arg of args) {
    if (arg.startsWith(prefix)) {
      const parsed = Number.parseInt(arg.slice(prefix.length), 10);
      if (Number.isSafeInteger(parsed)) {
        return parsed;
      }
    }
  }
  return fallback;
}

function runCli(): void {
  const args = process.argv.slice(2);
  const seeds = parseSeedsFlag(args);
  const maxFloors = Math.max(1, parseIntFlag(args, '--max-floors=', DEFAULT_MAX_FLOORS));

  const liveReport = verifyLiveBenchLockstep(seeds, maxFloors);
  const legacyReport = runLegacyVsRealParitySuite();
  console.log(formatParityReportMarkdown(liveReport, legacyReport));
}

function isMainModule(): boolean {
  const entryArg = process.argv[1];
  return (
    entryArg !== undefined &&
    import.meta.url === pathToFileURL(resolve(entryArg)).href
  );
}

if (isMainModule()) {
  runCli();
}
