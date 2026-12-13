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
const MAX_PARITY_FLOORS = 100;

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
  readonly turnOrder?: 'player_first' | 'spd';
  readonly seed: number;
  readonly floor: number;
  readonly starterSpeciesIds: readonly string[];
  readonly enemySpeciesId: string;
  readonly partnerSpeciesId?: string;
  readonly encounterId?: string;
  readonly actions: readonly LockstepBattleAction[];
}

export interface PillarAlignmentRow {
  readonly id: string;
  readonly name: string;
  readonly owner: string;
  readonly aligned: boolean;
  readonly summary: string;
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
    title: 'Raw Encounter Entry (Option B Canonical — 100% Bit-for-Bit Aligned)',
    focus: 'Verifies Frame 0 dual-enemy enemySlots[] + entry setup and Frame 1 hp_pct pure-integer floor + Option B explicit-only weakness (no free WuXing/shield-break weakness) match 100% bit-for-bit',
    mode: 'raw_encounter',
    turnOrder: 'spd',
    seed: 10001,
    floor: 1,
    starterSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
    enemySpeciesId: 'corrode_moss',
    partnerSpeciesId: 'ember_candle',
    encounterId: 'enc_f1_moss_candle',
    actions: [{ type: 'use_skill', skillIndex: 0 }],
  },
  {
    id: 'normalized_basic_attack',
    title: 'Normalized Basic Attack (M2-D3 Pure-Integer Damage, Speed Order & Corrode DoT/Shred — Aligned)',
    focus: 'Verifies all frames (Frame 0, 1, 2) match bit-for-bit after M2-D3 (e992397) + pure-integer damage convergence + spd turn order',
    mode: 'normalized_entry',
    turnOrder: 'spd',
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
    title: 'Normalized HP% Cost Finisher (ember_sear Recoil, +14 Shield & Enemy AI — Aligned)',
    focus: 'Verifies Frame 0 & Frame 1 match bit-for-bit after M2-D3 (hp_pct recoil, +14 self-shield, corrode DoT/shred & enemy AI)',
    mode: 'normalized_entry',
    turnOrder: 'spd',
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
    turnOrder: 'spd',
    seed: 10003,
    floor: 1,
    starterSpeciesIds: ['ember_brazier', 'seal_stele'],
    enemySpeciesId: 'corrode_moss',
    actions: [{ type: 'use_skill', skillIndex: 1 }],
  },
  {
    id: 'normalized_switch_and_sweep',
    title: 'Normalized Switch & Passive Turn-End Shield (seal_rebound — Aligned in M2-D3)',
    focus: 'Verifies all frames (Frame 0, 1, 2) match bit-for-bit after M2-D3 (switch_active, seal_rebound on_turn_end +10 shield & structured-skill targeting)',
    mode: 'normalized_entry',
    turnOrder: 'spd',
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
    title: 'Normalized Utility Skill, Pact Recruit & Post-Battle Recovery (Aligned)',
    focus: 'Verifies Frame 0, Frame 1 (uni_moss_dew calm_hostility, heal, corrode DoT/shred, pactChanceBp=6800) and Frame 2 (post-pact recruit, status clear & 10% recovery) match bit-for-bit',
    mode: 'normalized_entry',
    turnOrder: 'spd',
    seed: 10005,
    floor: 1,
    starterSpeciesIds: ['corrode_moss', 'seal_stele'],
    enemySpeciesId: 'corrode_moss',
    actions: [
      { type: 'use_skill', skillIndex: 2 },
      { type: 'attempt_pact' },
    ],
  },
  {
    id: 'normalized_spd_initiative',
    title: 'Normalized Speed Initiative (Slow seal_stele SPD=8 vs Fast corrode_thorn SPD=14)',
    focus: 'Director Pillar 4 (速度先手): fast corrode_thorn breaks 22 shield & triggers uni_root_crack before seal_stele casts seal_bulwark; 1-HP post-skill vs mid-hit on_break ordering diff',
    mode: 'normalized_entry',
    turnOrder: 'spd',
    seed: 10006,
    floor: 1,
    starterSpeciesIds: ['seal_stele', 'corrode_moss'],
    enemySpeciesId: 'corrode_thorn',
    actions: [{ type: 'use_skill', skillIndex: 1 }],
  },
];

function safeFormatValue(val: unknown): string {
  if (typeof val === 'string') return val;
  if (
    typeof val === 'number' ||
    typeof val === 'boolean' ||
    typeof val === 'bigint' ||
    val === null ||
    val === undefined
  ) {
    return String(val);
  }
  if (typeof val === 'symbol') return val.toString();
  if (typeof val === 'object') {
    try {
      return Object.getPrototypeOf(val) === null ? '[Object: null prototype]' : '[object]';
    } catch {
      return '[Unprintable Object]';
    }
  }
  return typeof val;
}

function isValidArrayLength(len: unknown): len is number {
  return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= 0xffffffff;
}

export function verifyLiveBenchLockstep(
  seeds: readonly number[],
  maxFloors?: number,
): LiveLockstepReport {
  if (!Array.isArray(seeds)) {
    throw new RangeError('seeds must be a non-empty array of uint32 integers.');
  }
  const seedLen = seeds.length;
  if (!isValidArrayLength(seedLen) || seedLen === 0) {
    throw new RangeError('seeds must be a non-empty array of uint32 integers.');
  }
  const normalizedSeeds: number[] = [];
  for (let i = 0; i < seedLen; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(seeds, i)) {
      throw new RangeError(`Invalid seed at index ${String(i)}: sparse hole.`);
    }
    const raw = seeds[i];
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > 0xffffffff) {
      throw new RangeError(
        `Invalid seed at index ${String(i)}: ${safeFormatValue(raw)}. Expected an integer in [0, 4294967295].`,
      );
    }
    normalizedSeeds.push(raw === 0 ? 0 : raw);
  }
  if (
    maxFloors !== undefined &&
    (!Number.isInteger(maxFloors) || maxFloors < 1 || maxFloors > MAX_PARITY_FLOORS)
  ) {
    throw new RangeError(
      `Invalid maxFloors: ${safeFormatValue(maxFloors)}. Expected an integer in [1, ${String(MAX_PARITY_FLOORS)}].`,
    );
  }
  const effectiveMaxFloors = maxFloors ?? DEFAULT_MAX_FLOORS;

  let totalFrames = 0;
  let matchedFrames = 0;
  let firstDivergenceFrame: number | null = null;
  let firstDivergenceSeed: number | null = null;
  const seedResults: LiveLockstepSeedResult[] = [];

  for (const seed of normalizedSeeds) {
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
    seeds: normalizedSeeds,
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
  partnerSpeciesId?: string,
  encounterId?: string,
): RealBattleEntry {
  const matchedAuthoredEntry =
    encounterId !== undefined
      ? CONTENT_PACK.encounters.find((enc) => enc.encounterId === encounterId)
      : undefined;
  const singleEnemyPack: ContentPack = {
    ...CONTENT_PACK,
    encounters: [
      matchedAuthoredEntry !== undefined
        ? {
            ...matchedAuthoredEntry,
            floorMin: 1,
            floorMax: 1,
            weight: 10,
            tier: 'common',
          }
        : {
            floorMin: 1,
            floorMax: 1,
            speciesId: enemySpeciesId,
            ...(partnerSpeciesId !== undefined ? { partnerSpeciesId } : {}),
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

function getCreatureStatusStacks(unit: CreatureInstance, statusId: string): number {
  let total = 0;
  for (const st of unit.statuses) {
    if (st.id === statusId && Number.isFinite(st.stacks) && st.stacks > 0) {
      total += Math.floor(st.stacks);
    }
  }
  return total;
}

function projectEffectiveDef(rawDef: number, corrodeStacks: number): number {
  const safeDef = Math.max(0, Math.floor(rawDef));
  const safeCorrode = Math.max(0, Math.floor(corrodeStacks));
  const effDef10 = Math.max(10, safeDef * 10 - Math.min(safeDef * 6, safeCorrode * 15));
  return Math.floor((effDef10 + 5) / 10);
}

function projectEffectiveSpd(rawSpd: number, sealStacks: number): number {
  const safeSpd = Math.max(1, Math.floor(rawSpd));
  const slow = sealStacks >= 3 ? Math.min(4, sealStacks - 2) : 0;
  return Math.max(1, safeSpd - slow);
}

function projectRealUnit(unit: CreatureInstance, enrageStacks: number): CanonicalUnitSnapshot {
  const corrodeStacks = getCreatureStatusStacks(unit, 'corrode');
  const sealStacks = getCreatureStatusStacks(unit, 'seal');
  return {
    speciesId: unit.speciesId,
    row: unit.row,
    hp: unit.hp,
    maxHp: unit.maxHp,
    atk: unit.atk,
    def: projectEffectiveDef(unit.def, corrodeStacks),
    spd: projectEffectiveSpd(unit.spd, sealStacks),
    shield: unit.shield,
    charge: unit.charge,
    weakness: unit.weakness,
    hostility: unit.hostility,
    enrageStacks,
  };
}

const CONTENT_SKILL_BY_ID = new Map(CONTENT_PACK.skills.map((s) => [s.id, s]));

export function projectRealBattleFrame(
  state: RunState,
  frameIndex: number,
  lastBattle: BattleState,
  executedAction?: LockstepBattleAction,
  preTurnParty?: RunState['party'],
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
    const advantageHitsOnFinish = state.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.relation === 'advantage' &&
        enemyUids.has(ev.targetUid),
    ).length;
    enemyShieldBroken = lastBattle.enemyShieldBroken || shieldBrokenOnFinish;
    enemyAdvantageHits = lastBattle.enemyAdvantageHits + advantageHitsOnFinish;
    pactChanceBp = null;
    pactConditionMet = null;
    // Replay enemy damage/heal/shield/charge/status/faint/pact/enrage/detonate/calm_hostility/row-promotion
    // events from state.lastEvents on both victory ('explore') and defeat ('gameover'), where src/sim clears
    // state.battle to null, so terminal snapshots match post-turn HP/shield/charge/atk/def/spd/weakness/hostility/row/enrageStacks.
    const projectedByUid = new Map<
      string,
      {
        speciesId: string;
        row: 'front' | 'back';
        hp: number;
        maxHp: number;
        atk: number;
        shield: number;
        charge: number;
        powerScaleBp: number;
        weakness: number;
        hostility: number;
        rawDef: number;
        rawSpd: number;
        skillIds: readonly string[];
        corrodeStacks: number;
        sealStacks: number;
        chargeLockStacks: number;
        emberStacks: number;
        echoStacks: number;
      }
    >();
    for (const e of lastBattle.enemies) {
      projectedByUid.set(e.uid, {
        speciesId: e.speciesId,
        row: e.row,
        hp: e.hp,
        maxHp: e.maxHp,
        atk: e.atk,
        shield: e.shield,
        charge: e.charge,
        powerScaleBp: e.powerScaleBp ?? 10000,
        weakness: e.weakness,
        hostility: e.hostility,
        rawDef: e.def,
        rawSpd: e.spd,
        skillIds: e.skillIds,
        corrodeStacks: getCreatureStatusStacks(e, 'corrode'),
        sealStacks: getCreatureStatusStacks(e, 'seal'),
        chargeLockStacks: getCreatureStatusStacks(e, 'charge_lock'),
        emberStacks: getCreatureStatusStacks(e, 'ember'),
        echoStacks: getCreatureStatusStacks(e, 'echo'),
      });
    }
    const preParty = preTurnParty ?? state.party;
    const livingPlayerUids = new Set<string>(
      preParty.members.filter((m) => m.hp > 0).map((m) => m.uid),
    );
    const playerStatusesByUid = new Map<
      string,
      { corrode: number; seal: number; ember: number; echo: number }
    >();
    const playerByUid = new Map<string, CreatureInstance>();
    const playerWeaknessByUid = new Map<string, number>();
    for (const m of preParty.members) {
      playerByUid.set(m.uid, m);
      playerWeaknessByUid.set(m.uid, m.weakness);
      playerStatusesByUid.set(m.uid, {
        corrode: getCreatureStatusStacks(m, 'corrode'),
        seal: getCreatureStatusStacks(m, 'seal'),
        ember: getCreatureStatusStacks(m, 'ember'),
        echo: getCreatureStatusStacks(m, 'echo'),
      });
    }
    for (const m of state.party.members) {
      if (!playerByUid.has(m.uid)) {
        playerByUid.set(m.uid, m);
        playerWeaknessByUid.set(m.uid, m.weakness);
      }
    }
    const scaleEnemySupport = (power: number, powerScaleBp: number): number => {
      const safePower = Math.max(1, Math.floor(power));
      if (powerScaleBp === 10000) return safePower;
      return Math.max(1, Math.floor((safePower * powerScaleBp + 5000) / 10000));
    };
    const promoteSurvivingEnemyFront = (): void => {
      const surviving = [...projectedByUid.values()].filter((entry) => entry.hp > 0);
      if (surviving.length > 0 && !surviving.some((entry) => entry.row === 'front')) {
        surviving[0]!.row = 'front';
      }
    };
    let projectedEnrageStacks = lastBattle.enemyEnrageStacks;
    let lastPactTargetUid: string | null = null;
    let pendingActionFrontSync = false;
    let lastDamageSourceWasEot = false;
    let inPostCastEot = false;
    let activeCastKey: string | null = null;
    let lastEnemyActorUid: string | null = null;
    let onHitJustGrantedShieldUid: string | null = null;
    const preActive = preParty.members[preParty.activeIndex];
    const executedSkillId =
      executedAction?.type === 'use_skill'
        ? preActive?.skillIds?.[executedAction.skillIndex]
        : undefined;
    let sawExecutedPlayerSkillAttack = false;
    let sawActionIgnored = false;
    const enemyCostsPaid = new Set<string>();
    const enemyCastsReplayed = new Set<string>();
    const enemyOnHitTriggered = new Set<string>();
    const playerOnHitTriggered = new Set<string>();
    const enemyStripReplayed = new Set<string>();
    const enemyShieldBrokenByStrip = new Set<string>();
    const calmReplayed = new Set<string>();
    const killedByNonEotUids = new Set<string>();
    type ProjectedEnemyEntry = NonNullable<ReturnType<typeof projectedByUid.get>>;
    type ContentSkillDef = NonNullable<ReturnType<typeof CONTENT_SKILL_BY_ID.get>>;
    type ContentSkillEffect = NonNullable<ContentSkillDef['effects']>[number];
    const pendingEnemyPostCasts: {
      readonly actorUid: string;
      readonly skillId: string;
      readonly actorEntry: ProjectedEnemyEntry;
      readonly enemySkill: ContentSkillDef;
      readonly postEffects: readonly ContentSkillEffect[];
      readonly targetUid: string;
      readonly initiallyLivingPlayerUids: ReadonlySet<string>;
      lastHitTriggeredImmediateCascade: boolean;
    }[] = [];
    const applyEnemyEffectSlice = (
      actorEntry: ProjectedEnemyEntry,
      enemySkill: ContentSkillDef,
      effectsSlice: readonly ContentSkillEffect[],
      targetUid: string,
      eligiblePlayerUids: ReadonlySet<string>,
    ): void => {
      for (const eff of effectsSlice) {
        if (eff.kind === 'shield' && eff.power > 0) {
          const amt = scaleEnemySupport(eff.power, actorEntry.powerScaleBp);
          if (enemySkill.target === 'ally_all') {
            for (const ally of projectedByUid.values()) {
              if (ally.hp > 0) ally.shield += amt;
            }
          } else if (actorEntry.hp > 0) {
            actorEntry.shield += amt;
          }
        } else if (eff.kind === 'detonate_status' && eff.bonusEffect === 'shield' && actorEntry.hp > 0) {
          if (eff.from === 'self') {
            const selfStacks =
              eff.statusId === 'ember'
                ? actorEntry.emberStacks
                : eff.statusId === 'corrode'
                  ? actorEntry.corrodeStacks
                  : eff.statusId === 'seal'
                    ? actorEntry.sealStacks
                    : eff.statusId === 'echo'
                      ? actorEntry.echoStacks
                      : 0;
            if (selfStacks > 0) {
              const nextStacks = eff.consumeAll ? 0 : Math.max(0, selfStacks - 1);
              if (eff.statusId === 'ember') actorEntry.emberStacks = nextStacks;
              else if (eff.statusId === 'corrode') actorEntry.corrodeStacks = nextStacks;
              else if (eff.statusId === 'seal') actorEntry.sealStacks = nextStacks;
              else if (eff.statusId === 'echo') actorEntry.echoStacks = nextStacks;
              actorEntry.shield += scaleEnemySupport(
                selfStacks * eff.powerPerStack,
                actorEntry.powerScaleBp,
              );
            }
          } else if (eff.from === 'target') {
            const targetUids =
              enemySkill.target === 'enemy_all'
                ? [...playerStatusesByUid.keys()]
                : [targetUid];
            for (const pUid of targetUids) {
              if (!eligiblePlayerUids.has(pUid)) continue;
              const pSt = playerStatusesByUid.get(pUid);
              if (pSt === undefined) continue;
              const stKey =
                eff.statusId === 'corrode' ||
                eff.statusId === 'seal' ||
                eff.statusId === 'ember' ||
                eff.statusId === 'echo'
                  ? eff.statusId
                  : null;
              if (stKey === null || pSt[stKey] <= 0) continue;
              const consumedBase = pSt[stKey];
              pSt[stKey] = eff.consumeAll ? 0 : Math.max(0, consumedBase - 1);
              actorEntry.shield += scaleEnemySupport(
                consumedBase * eff.powerPerStack,
                actorEntry.powerScaleBp,
              );
            }
          }
        } else if (eff.kind === 'gain_charge' && eff.amount > 0 && actorEntry.chargeLockStacks === 0) {
          actorEntry.charge = Math.min(4, actorEntry.charge + eff.amount);
        }
      }
    };
    const flushSinglePendingEnemyPostCast = (
      pending: (typeof pendingEnemyPostCasts)[number],
    ): void => {
      if (pending.actorEntry.hp <= 0) {
        return;
      }
      applyEnemyEffectSlice(
        pending.actorEntry,
        pending.enemySkill,
        pending.postEffects,
        pending.targetUid,
        pending.initiallyLivingPlayerUids,
      );
      const topChargeGain = pending.enemySkill.chargeGain ?? 0;
      if (topChargeGain > 0 && pending.actorEntry.chargeLockStacks === 0) {
        pending.actorEntry.charge = Math.min(4, pending.actorEntry.charge + topChargeGain);
      }
    };
    const flushPendingEnemyPostCasts = (): void => {
      while (pendingEnemyPostCasts.length > 0) {
        flushSinglePendingEnemyPostCast(pendingEnemyPostCasts.pop()!);
      }
    };
    const didNonDamageOnHitExecute = (
      hitEvIdx: number,
      attackerUid: string,
      defenderUid: string,
      passive: ContentSkillDef,
      attackerWeaknessNow: number,
    ): boolean => {
      const statusEffects = (passive.effects ?? []).filter(
        (e): e is Extract<ContentSkillEffect, { kind: 'apply_status' }> =>
          e.kind === 'apply_status' && e.target !== 'self' && e.target !== 'ally_all',
      );
      if (statusEffects.length === 0) {
        return true;
      }
      const expectedStatusIds = new Set(statusEffects.map((e) => e.statusId));
      const onlyWeakness = statusEffects.every((e) => e.statusId === 'weakness');
      const nextAfterHit = state.lastEvents[hitEvIdx + 1];
      const hitBrokeDefenderShield =
        nextAfterHit?.type === 'shield_broken' && nextAfterHit.targetUid === defenderUid;
      let allowInterveningOnBreakAttacks = hitBrokeDefenderShield;
      let sawInterveningOnBreakAttack = false;
      for (let j = hitEvIdx + 1; j < state.lastEvents.length; j += 1) {
        const jEv = state.lastEvents[j]!;
        if (
          jEv.type === 'status_damage' ||
          jEv.type === 'pact_attempted' ||
          jEv.type === 'active_switched' ||
          jEv.type === 'phase_changed'
        ) {
          break;
        }
        if (jEv.type === 'attack_resolved') {
          const jSk = CONTENT_SKILL_BY_ID.get(jEv.skillId);
          if (allowInterveningOnBreakAttacks && jSk?.trigger === 'on_break') {
            sawInterveningOnBreakAttack = true;
            continue;
          }
          break;
        }
        if (
          jEv.type === 'status_applied' &&
          jEv.targetUid === attackerUid &&
          expectedStatusIds.has(jEv.statusId)
        ) {
          return true;
        }
        if (
          jEv.type === 'weakness_applied' &&
          jEv.targetUid === attackerUid &&
          expectedStatusIds.has('weakness')
        ) {
          return true;
        }
        if (
          jEv.type === 'heal_resolved' &&
          jEv.actorUid === defenderUid &&
          jEv.targetUid === defenderUid
        ) {
          return true;
        }
        if (
          sawInterveningOnBreakAttack &&
          (jEv.type === 'status_applied' || jEv.type === 'weakness_applied') &&
          jEv.targetUid !== attackerUid
        ) {
          allowInterveningOnBreakAttacks = false;
        }
      }
      return onlyWeakness && attackerWeaknessNow >= 5;
    };
    const castTrackers = new Map<
      string,
      {
        readonly entry: NonNullable<ReturnType<typeof projectedByUid.get>>;
        readonly skillDef: NonNullable<ReturnType<typeof CONTENT_SKILL_BY_ID.get>>;
        hitCount: number;
        consumedCorrode: number;
        consumedSeal: number;
      }
    >();
    const ensureEnemyCostPaid = (actorUid: string, skillId: string): void => {
      const castActorSkill = `${actorUid}:${skillId}`;
      if (enemyCostsPaid.has(castActorSkill)) {
        return;
      }
      enemyCostsPaid.add(castActorSkill);
      const actorEntry = projectedByUid.get(actorUid);
      const enemySkill = CONTENT_SKILL_BY_ID.get(skillId);
      if (actorEntry !== undefined && enemySkill !== undefined && enemySkill.cost.type === 'charge' && enemySkill.cost.amount > 0) {
        actorEntry.charge = Math.max(0, actorEntry.charge - enemySkill.cost.amount);
      }
    };
    const flushPendingCalmHostility = (): void => {
      for (const [castKey, tracker] of castTrackers.entries()) {
        if (calmReplayed.has(castKey)) {
          continue;
        }
        calmReplayed.add(castKey);
        if (tracker.entry.hp <= 0 || tracker.skillDef.effects === undefined) {
          continue;
        }
        for (const eff of tracker.skillDef.effects) {
          if (eff.kind === 'calm_hostility') {
            tracker.entry.hostility = Math.max(0, tracker.entry.hostility - Math.abs(eff.delta));
          }
        }
      }
    };
    for (let evIdx = 0; evIdx < state.lastEvents.length; evIdx += 1) {
      const ev = state.lastEvents[evIdx]!;
      const prevOnHitShieldUid = onHitJustGrantedShieldUid;
      onHitJustGrantedShieldUid = null;
      if (ev.type === 'action_ignored') {
        sawActionIgnored = true;
      } else if (ev.type === 'active_switched') {
        // Mirror src/sim/battle/combat.ts:3054 vs 3179 & passives.ts:340-372:
        // flush ONLY consecutive completed top frames (enemy passives always complete before promotion;
        // active skills complete before promotion only when !lastHitTriggeredImmediateCascade).
        // Never drain an outer active cast still paused inside onImmediateBreakOrHit.
        while (pendingEnemyPostCasts.length > 0) {
          const topPending = pendingEnemyPostCasts[pendingEnemyPostCasts.length - 1]!;
          if (topPending.enemySkill.trigger === 'active' && topPending.lastHitTriggeredImmediateCascade) {
            break;
          }
          flushSinglePendingEnemyPostCast(pendingEnemyPostCasts.pop()!);
        }
      } else if (ev.type === 'attack_resolved') {
        const castActorSkill = `${ev.actorUid}:${ev.skillId}`;
        const resolvedSkill = CONTENT_SKILL_BY_ID.get(ev.skillId);
        const isSameContiguousCast = activeCastKey === castActorSkill;
        const topPendingBefore = pendingEnemyPostCasts[pendingEnemyPostCasts.length - 1];
        const isNestedPassiveAttack =
          resolvedSkill?.trigger === 'on_break' ||
          resolvedSkill?.trigger === 'on_hit' ||
          resolvedSkill?.trigger === 'on_enter';
        if (
          topPendingBefore !== undefined &&
          !(topPendingBefore.actorUid === ev.actorUid && topPendingBefore.skillId === ev.skillId) &&
          !isNestedPassiveAttack
        ) {
          flushPendingEnemyPostCasts();
        }
        if (
          ev.skillId === 'echo_discharge' ||
          (projectedByUid.has(ev.actorUid) && resolvedSkill?.trigger === 'active') ||
          (activeCastKey !== null &&
            !isSameContiguousCast &&
            resolvedSkill?.trigger !== 'on_break' &&
            resolvedSkill?.trigger !== 'on_hit')
        ) {
          flushPendingCalmHostility();
        }
        if (pendingActionFrontSync && !isSameContiguousCast) {
          promoteSurvivingEnemyFront();
          pendingActionFrontSync = false;
        }
        activeCastKey = castActorSkill;
        lastDamageSourceWasEot = false;
        if (ev.skillId === 'echo_discharge' || resolvedSkill?.trigger === 'on_turn_end') {
          inPostCastEot = true;
        }

        // 1. Replay enemy caster charge cost & pre-damage support immediately, and defer post-damage
        // self/ally shield, detonate_status(shield), gain_charge, and top-level chargeGain until the
        // cast finishes while the caster is still alive (mirroring src/sim/battle/effects.ts + combat.ts:3119).
        const actorEntry = projectedByUid.get(ev.actorUid);
        if (actorEntry !== undefined) {
          lastEnemyActorUid = ev.actorUid;
        }
        const shouldReplayEnemyCast =
          actorEntry !== undefined &&
          (resolvedSkill?.trigger === 'on_break'
            ? !isSameContiguousCast
            : !enemyCastsReplayed.has(castActorSkill));
        const computeEnemyHitTriggeredImmediateCascade = (): boolean => {
          const nextEv1 = state.lastEvents[evIdx + 1];
          const nextEv2 = state.lastEvents[evIdx + 2];
          const hitBrokeShield =
            nextEv1?.type === 'shield_broken' && nextEv1.targetUid === ev.targetUid;
          const hitKilledTarget =
            (nextEv1?.type === 'unit_fainted' &&
              nextEv1.side === 'player' &&
              nextEv1.uid === ev.targetUid) ||
            (hitBrokeShield &&
              nextEv2?.type === 'unit_fainted' &&
              nextEv2.side === 'player' &&
              nextEv2.uid === ev.targetUid);
          return hitBrokeShield || (ev.damage > 0 && !hitKilledTarget);
        };
        if (shouldReplayEnemyCast) {
          enemyCastsReplayed.add(castActorSkill);
          ensureEnemyCostPaid(ev.actorUid, ev.skillId);
          const enemySkill = resolvedSkill;
          if (enemySkill !== undefined) {
            const effects = enemySkill.effects ?? [];
            const firstDmgIdx = effects.findIndex(
              (e) => e.kind === 'damage' || (e.kind === 'detonate_status' && e.bonusEffect !== 'shield'),
            );
            const preEffects = firstDmgIdx > 0 ? effects.slice(0, firstDmgIdx) : [];
            const postEffects = firstDmgIdx >= 0 ? effects.slice(firstDmgIdx + 1) : effects;
            const castLivingPlayerUids = new Set(livingPlayerUids);
            if (preEffects.length > 0 && actorEntry.hp > 0) {
              applyEnemyEffectSlice(actorEntry, enemySkill, preEffects, ev.targetUid, castLivingPlayerUids);
            }
            pendingEnemyPostCasts.push({
              actorUid: ev.actorUid,
              skillId: ev.skillId,
              actorEntry,
              enemySkill,
              postEffects,
              targetUid: ev.targetUid,
              initiallyLivingPlayerUids: castLivingPlayerUids,
              lastHitTriggeredImmediateCascade: computeEnemyHitTriggeredImmediateCascade(),
            });
          }
        } else if (actorEntry !== undefined) {
          const topPending = pendingEnemyPostCasts[pendingEnemyPostCasts.length - 1];
          if (
            topPending !== undefined &&
            topPending.actorUid === ev.actorUid &&
            topPending.skillId === ev.skillId
          ) {
            topPending.lastHitTriggeredImmediateCascade = computeEnemyHitTriggeredImmediateCascade();
          }
        } else if (actorEntry === undefined) {
          if (
            preActive !== undefined &&
            executedSkillId !== undefined &&
            ev.actorUid === preActive.uid &&
            ev.skillId === executedSkillId
          ) {
            sawExecutedPlayerSkillAttack = true;
          }
        }

        // 1b. Replay non-damage player on_hit passives (e.g. uni_tide_calm -8 hostility, seal_arch_seal -6 hostility)
        // once per player per turn when surviving enemy HP damage and confirmed executed in state.lastEvents.
        if (
          actorEntry !== undefined &&
          !projectedByUid.has(ev.targetUid) &&
          ev.skillId !== 'echo_discharge' &&
          ev.damage > 0 &&
          actorEntry.hp > 0 &&
          !playerOnHitTriggered.has(ev.targetUid)
        ) {
          let playerSurvivedForOnHit = true;
          const next1 = state.lastEvents[evIdx + 1];
          if (next1?.type === 'unit_fainted' && next1.side === 'player' && next1.uid === ev.targetUid) {
            playerSurvivedForOnHit = false;
          } else if (next1?.type === 'shield_broken' && next1.targetUid === ev.targetUid) {
            const next2 = state.lastEvents[evIdx + 2];
            if (next2?.type === 'unit_fainted' && next2.side === 'player' && next2.uid === ev.targetUid) {
              playerSurvivedForOnHit = false;
            } else {
              for (let j = evIdx + 2; j < state.lastEvents.length; j += 1) {
                const jEv = state.lastEvents[j]!;
                if (jEv.type === 'unit_fainted' && jEv.side === 'player' && jEv.uid === ev.targetUid) {
                  playerSurvivedForOnHit = false;
                  break;
                }
                if (jEv.type === 'attack_resolved') {
                  const jSk = CONTENT_SKILL_BY_ID.get(jEv.skillId);
                  if (jSk?.trigger !== 'on_break') break;
                } else if (
                  jEv.type === 'status_damage' ||
                  jEv.type === 'pact_attempted' ||
                  jEv.type === 'active_switched'
                ) {
                  break;
                }
              }
            }
          }
          if (playerSurvivedForOnHit) {
            const playerUnit = playerByUid.get(ev.targetUid);
            if (playerUnit !== undefined) {
              let firedAnyPlayerOnHit = false;
              for (const pid of playerUnit.skillIds) {
                const passive = CONTENT_SKILL_BY_ID.get(pid);
                if (passive === undefined || passive.trigger !== 'on_hit' || passive.effects === undefined) {
                  continue;
                }
                if (passive.effects.some((e) => e.kind === 'damage')) {
                  continue;
                }
                if (!didNonDamageOnHitExecute(evIdx, ev.actorUid, ev.targetUid, passive, actorEntry.weakness)) {
                  continue;
                }
                firedAnyPlayerOnHit = true;
                for (const pEff of passive.effects) {
                  if (pEff.kind === 'calm_hostility') {
                    const delta = Math.abs(pEff.delta);
                    if (
                      passive.target === 'enemy_all' ||
                      passive.target === 'self' ||
                      passive.target === 'ally_all'
                    ) {
                      for (const foe of projectedByUid.values()) {
                        if (foe.hp > 0) {
                          foe.hostility = Math.max(0, foe.hostility - delta);
                        }
                      }
                    } else if (actorEntry.hp > 0) {
                      actorEntry.hostility = Math.max(0, actorEntry.hostility - delta);
                    }
                  }
                }
              }
              if (firedAnyPlayerOnHit) {
                playerOnHitTriggered.add(ev.targetUid);
              }
            }
          }
        }

        // 2. Replay attack damage & detonate_status against targeted enemy (calm_hostility flushed after cast completes)
        const entry = projectedByUid.get(ev.targetUid);
        if (entry !== undefined) {
          if (resolvedSkill?.effects !== undefined) {
            const preDamageStrips: ContentSkillEffect[] = [];
            for (const sEff of resolvedSkill.effects) {
              if (sEff.kind === 'damage') break;
              if (sEff.kind === 'strip_shield') preDamageStrips.push(sEff);
            }
            if (preDamageStrips.length > 0) {
              const stripKey = `${ev.actorUid}:${ev.targetUid}:${ev.skillId}`;
              if (!enemyStripReplayed.has(stripKey)) {
                enemyStripReplayed.add(stripKey);
                if (enemyShieldBrokenByStrip.has(ev.targetUid)) {
                  enemyShieldBrokenByStrip.delete(ev.targetUid);
                } else {
                  for (const sEff of preDamageStrips) {
                    if (sEff.kind === 'strip_shield') {
                      const stripAmt =
                        sEff.power !== undefined ? Math.max(1, Math.floor(sEff.power)) : entry.shield;
                      entry.shield = Math.max(0, entry.shield - stripAmt);
                    }
                  }
                }
              }
            }
          }
          entry.shield = Math.max(0, entry.shield - ev.blockedByShield);
          entry.hp = Math.max(0, entry.hp - ev.damage);
          const skillDef = resolvedSkill;
          if (skillDef?.effects !== undefined) {
            const castKey = `${ev.actorUid}:${ev.targetUid}:${ev.skillId}`;
            let tracker = castTrackers.get(castKey);
            if (tracker === undefined) {
              tracker = { entry, skillDef, hitCount: 0, consumedCorrode: 0, consumedSeal: 0 };
              castTrackers.set(castKey, tracker);
            }
            tracker.hitCount += 1;
            let priorDamageHits = 0;
            for (const eff of skillDef.effects) {
              if (eff.kind === 'damage') {
                priorDamageHits += eff.hits ?? 1;
              } else if (eff.kind === 'detonate_status' && eff.from === 'target') {
                // Mirror src/sim/battle/effects.ts:918-936:
                // - bonusEffect === 'shield' harvests even if a preceding damage effect KO'd the target (trigger on hit 1).
                // - bonusEffect !== 'shield' ('damage'/'weakness') only runs if target survived preceding damage effects,
                //   emitting its own attack_resolved at hitCount === priorDamageHits + 1 (skipped on Effect-1 KO).
                const shouldConsume =
                  eff.bonusEffect === 'shield'
                    ? tracker.hitCount === 1
                    : tracker.hitCount === priorDamageHits + 1;
                if (shouldConsume) {
                  if (eff.statusId === 'corrode' && entry.corrodeStacks > 0) {
                    const consumed = eff.consumeAll ? entry.corrodeStacks : 1;
                    entry.corrodeStacks = Math.max(0, entry.corrodeStacks - consumed);
                    tracker.consumedCorrode += consumed;
                  } else if (eff.statusId === 'seal' && entry.sealStacks > 0) {
                    const consumed = eff.consumeAll ? entry.sealStacks : 1;
                    entry.sealStacks = Math.max(0, entry.sealStacks - consumed);
                    tracker.consumedSeal += consumed;
                  }
                }
                if (eff.bonusEffect !== 'shield') {
                  priorDamageHits += 1;
                }
              }
            }
          }
          // Replay non-damage enemy on_hit passives (e.g. seal_arch_seal +3 shield/+1 charge, uni_rubble_ward +7 shield,
          // seal_glare +1 charge) once per enemy per turn when surviving HP damage while at least one player lives.
          if (
            ev.skillId !== 'echo_discharge' &&
            ev.damage > 0 &&
            entry.hp > 0 &&
            livingPlayerUids.size > 0 &&
            !enemyOnHitTriggered.has(ev.targetUid)
          ) {
            let killedByImmediateBreak = false;
            const afterEv = state.lastEvents[evIdx + 1];
            if (afterEv?.type === 'shield_broken' && afterEv.targetUid === ev.targetUid) {
              let simHp = entry.hp;
              for (let j = evIdx + 2; j < state.lastEvents.length; j += 1) {
                const jEv = state.lastEvents[j]!;
                if (jEv.type === 'unit_fainted' && jEv.side === 'enemy' && jEv.uid === ev.targetUid) {
                  killedByImmediateBreak = true;
                  break;
                }
                if (jEv.type === 'attack_resolved') {
                  const jSk = CONTENT_SKILL_BY_ID.get(jEv.skillId);
                  if (jSk?.trigger !== 'on_break') break;
                  if (jEv.targetUid === ev.targetUid) {
                    simHp -= jEv.damage;
                    if (simHp <= 0) {
                      killedByImmediateBreak = true;
                      break;
                    }
                  }
                } else if (jEv.type === 'status_damage' || jEv.type === 'pact_attempted') {
                  break;
                }
              }
            }
            if (!killedByImmediateBreak) {
              const attackerWeaknessNow = playerWeaknessByUid.get(ev.actorUid) ?? 0;
              let firedAnyEnemyOnHit = false;
              for (const pid of entry.skillIds) {
                const passive = CONTENT_SKILL_BY_ID.get(pid);
                if (passive === undefined || passive.trigger !== 'on_hit' || passive.effects === undefined) {
                  continue;
                }
                if (passive.effects.some((e) => e.kind === 'damage')) {
                  continue;
                }
                if (!didNonDamageOnHitExecute(evIdx, ev.actorUid, ev.targetUid, passive, attackerWeaknessNow)) {
                  continue;
                }
                firedAnyEnemyOnHit = true;
                for (const pEff of passive.effects) {
                  if (pEff.kind === 'shield' && pEff.power > 0) {
                    const amt = scaleEnemySupport(pEff.power, entry.powerScaleBp);
                    if (passive.target === 'ally_all') {
                      for (const ally of projectedByUid.values()) {
                        if (ally.hp > 0) ally.shield += amt;
                      }
                    } else {
                      entry.shield += amt;
                    }
                    onHitJustGrantedShieldUid = ev.targetUid;
                  } else if (
                    pEff.kind === 'gain_charge' &&
                    pEff.amount > 0 &&
                    entry.chargeLockStacks === 0
                  ) {
                    entry.charge = Math.min(4, entry.charge + pEff.amount);
                  }
                }
                const pChargeGain = passive.chargeGain ?? 0;
                if (pChargeGain > 0 && entry.chargeLockStacks === 0) {
                  entry.charge = Math.min(4, entry.charge + pChargeGain);
                }
              }
              if (firedAnyEnemyOnHit) {
                enemyOnHitTriggered.add(ev.targetUid);
              }
            }
          }
        }
      } else if (ev.type === 'shield_broken') {
        const entry = projectedByUid.get(ev.targetUid);
        if (entry !== undefined) {
          const prevEvForBreak = evIdx > 0 ? state.lastEvents[evIdx - 1] : undefined;
          const prevBreakSkill =
            prevEvForBreak?.type === 'attack_resolved'
              ? CONTENT_SKILL_BY_ID.get(prevEvForBreak.skillId)
              : undefined;
          const brokeInsideImmediateCascade =
            prevEvForBreak?.type === 'active_switched' ||
            prevBreakSkill?.trigger === 'on_enter' ||
            prevBreakSkill?.trigger === 'on_hit' ||
            prevBreakSkill?.trigger === 'on_break';
          if (!brokeInsideImmediateCascade) {
            flushPendingEnemyPostCasts();
          }
          if (
            prevEvForBreak?.type !== 'status_damage' &&
            !(prevEvForBreak?.type === 'attack_resolved' && prevEvForBreak.targetUid === ev.targetUid)
          ) {
            enemyShieldBrokenByStrip.add(ev.targetUid);
          }
          if (prevOnHitShieldUid !== ev.targetUid) {
            entry.shield = 0;
          }
        } else {
          // Player shield broken: reset activeCastKey so cascading enemy on_break triggers (e.g.
          // corrode_niter_flare breaking a promoted replacement's shield and firing a 2nd time) are
          // treated as distinct casts, and replay non-damage enemy on_break passives unless sole wipe.
          activeCastKey = null;
          const nextEv = state.lastEvents[evIdx + 1];
          const isSolePlayerLethalWipe =
            nextEv !== undefined &&
            nextEv.type === 'unit_fainted' &&
            nextEv.side === 'player' &&
            nextEv.uid === ev.targetUid &&
            livingPlayerUids.size <= 1;
          if (!isSolePlayerLethalWipe) {
            let breakerUid: string | undefined;
            const prevEv = evIdx > 0 ? state.lastEvents[evIdx - 1] : undefined;
            if (
              prevEv !== undefined &&
              prevEv.type === 'attack_resolved' &&
              prevEv.targetUid === ev.targetUid &&
              projectedByUid.has(prevEv.actorUid)
            ) {
              breakerUid = prevEv.actorUid;
            } else if (!(prevEv?.type === 'status_damage' && prevEv.targetUid === ev.targetUid)) {
              // strip_shield breaks player shield BEFORE the skill's damage emits attack_resolved:
              // look ahead to pay the breaking enemy's skill cost first so charge clamping matches src/sim.
              let foundForwardStripAttack = false;
              let firstForwardOnBreakActorUid: string | undefined;
              for (let j = evIdx + 1; j < state.lastEvents.length; j += 1) {
                const fwd = state.lastEvents[j]!;
                if (
                  (fwd.type === 'status_damage' && fwd.statusId === 'corrode') ||
                  fwd.type === 'pact_attempted'
                ) {
                  break;
                }
                if (fwd.type === 'attack_resolved') {
                  const fwdSkill = CONTENT_SKILL_BY_ID.get(fwd.skillId);
                  if (!projectedByUid.has(fwd.actorUid)) {
                    if (fwdSkill?.trigger === 'active' || fwd.skillId === 'echo_discharge') {
                      break;
                    }
                    continue;
                  }
                  if (
                    firstForwardOnBreakActorUid !== undefined &&
                    fwd.actorUid !== firstForwardOnBreakActorUid
                  ) {
                    break;
                  }
                  if (fwdSkill?.effects?.some((e) => e.kind === 'strip_shield')) {
                    breakerUid = fwd.actorUid;
                    foundForwardStripAttack = true;
                    ensureEnemyCostPaid(fwd.actorUid, fwd.skillId);
                    break;
                  }
                  if (fwdSkill?.trigger === 'on_break') {
                    if (firstForwardOnBreakActorUid === undefined) {
                      firstForwardOnBreakActorUid = fwd.actorUid;
                    }
                    continue;
                  }
                  break;
                }
              }
              if (!foundForwardStripAttack && firstForwardOnBreakActorUid !== undefined) {
                // Enemy strip_shield broke player shield and triggered on_break which finished the battle
                // before the enemy's own damage effect emitted attack_resolved: replay the active strip_shield
                // skill's post-damage support (self/ally shield, gain_charge) and post-cast chargeGain.
                breakerUid = firstForwardOnBreakActorUid;
                const stripCaster = projectedByUid.get(breakerUid);
                if (stripCaster !== undefined && stripCaster.hp > 0) {
                  const precededByHpRecoil =
                    prevEv?.type === 'status_damage' &&
                    prevEv.statusId === 'ember_recoil' &&
                    prevEv.targetUid === breakerUid;
                  const stripActives = stripCaster.skillIds
                    .map((sid) => CONTENT_SKILL_BY_ID.get(sid))
                    .filter(
                      (sk): sk is ContentSkillDef =>
                        sk !== undefined &&
                        sk.trigger === 'active' &&
                        (sk.effects?.some((e) => e.kind === 'strip_shield') ?? false),
                    );
                  const matchedStripSkill =
                    stripActives.find((sk) =>
                      precededByHpRecoil ? sk.cost.type === 'hp_pct' : sk.cost.type !== 'hp_pct',
                    ) ?? stripActives[0];
                  if (matchedStripSkill !== undefined) {
                    const stripCastKey = `${breakerUid}:${matchedStripSkill.id}`;
                    if (!enemyCastsReplayed.has(stripCastKey)) {
                      enemyCastsReplayed.add(stripCastKey);
                      ensureEnemyCostPaid(breakerUid, matchedStripSkill.id);
                      const postSupportEffects = (matchedStripSkill.effects ?? []).filter(
                        (e) =>
                          e.kind === 'shield' ||
                          e.kind === 'gain_charge' ||
                          (e.kind === 'detonate_status' && e.bonusEffect === 'shield' && e.from === 'self'),
                      );
                      pendingEnemyPostCasts.push({
                        actorUid: breakerUid,
                        skillId: matchedStripSkill.id,
                        actorEntry: stripCaster,
                        enemySkill: matchedStripSkill,
                        postEffects: postSupportEffects,
                        targetUid: ev.targetUid,
                        initiallyLivingPlayerUids: new Set(livingPlayerUids),
                        lastHitTriggeredImmediateCascade: true,
                      });
                    }
                  }
                }
              }
              if (breakerUid === undefined && lastEnemyActorUid !== null) {
                breakerUid = lastEnemyActorUid;
              }
            }
            const breakerEntry = breakerUid !== undefined ? projectedByUid.get(breakerUid) : undefined;
            if (breakerEntry !== undefined && breakerEntry.hp > 0) {
              for (const pid of breakerEntry.skillIds) {
                const passive = CONTENT_SKILL_BY_ID.get(pid);
                if (passive === undefined || passive.trigger !== 'on_break' || passive.effects === undefined) {
                  continue;
                }
                if (passive.effects.some((e) => e.kind === 'damage')) {
                  continue;
                }
                for (const pEff of passive.effects) {
                  if (pEff.kind === 'shield' && pEff.power > 0) {
                    const amt = scaleEnemySupport(pEff.power, breakerEntry.powerScaleBp);
                    if (passive.target === 'ally_all') {
                      for (const ally of projectedByUid.values()) {
                        if (ally.hp > 0) ally.shield += amt;
                      }
                    } else {
                      breakerEntry.shield += amt;
                    }
                  } else if (
                    pEff.kind === 'gain_charge' &&
                    pEff.amount > 0 &&
                    breakerEntry.chargeLockStacks === 0
                  ) {
                    breakerEntry.charge = Math.min(4, breakerEntry.charge + pEff.amount);
                  }
                }
                const pChargeGain = passive.chargeGain ?? 0;
                if (pChargeGain > 0 && breakerEntry.chargeLockStacks === 0) {
                  breakerEntry.charge = Math.min(4, breakerEntry.charge + pChargeGain);
                }
              }
            }
          }
        }
      } else if (ev.type === 'heal_resolved') {
        const entry = projectedByUid.get(ev.targetUid);
        if (entry !== undefined) {
          entry.hp = Math.max(0, Math.min(entry.maxHp, ev.resultingHp));
        }
      } else if (ev.type === 'status_damage') {
        if (ev.statusId === 'corrode') {
          flushPendingEnemyPostCasts();
        } else if (ev.statusId === 'ember_recoil') {
          while (
            pendingEnemyPostCasts.length > 0 &&
            pendingEnemyPostCasts[pendingEnemyPostCasts.length - 1]!.actorUid !== ev.targetUid
          ) {
            flushSinglePendingEnemyPostCast(pendingEnemyPostCasts.pop()!);
          }
        }
        flushPendingCalmHostility();
        if (pendingActionFrontSync) {
          promoteSurvivingEnemyFront();
          pendingActionFrontSync = false;
        }
        lastDamageSourceWasEot = ev.statusId === 'corrode';
        if (ev.statusId === 'corrode') {
          inPostCastEot = true;
        }
        const entry = projectedByUid.get(ev.targetUid);
        if (entry !== undefined) {
          entry.shield = Math.max(0, entry.shield - ev.blockedByShield);
          entry.hp = Math.max(0, Math.min(entry.maxHp, ev.remainingHp));
          if (ev.statusId === 'corrode') {
            entry.corrodeStacks = Math.max(0, Math.floor(ev.stacks) - 1);
          }
        }
      } else if (ev.type === 'weakness_applied') {
        const entry = projectedByUid.get(ev.targetUid);
        if (entry !== undefined) {
          entry.weakness = ev.totalWeakness;
        } else if (playerWeaknessByUid.has(ev.targetUid)) {
          playerWeaknessByUid.set(ev.targetUid, ev.totalWeakness);
        }
      } else if (ev.type === 'status_applied') {
        const added = Math.max(0, Math.floor(ev.stacks));
        const entry = projectedByUid.get(ev.targetUid);
        if (entry !== undefined) {
          if (ev.statusId === 'corrode') {
            entry.corrodeStacks = Math.min(99, entry.corrodeStacks + added);
          } else if (ev.statusId === 'seal') {
            entry.sealStacks = Math.min(99, entry.sealStacks + added);
          } else if (ev.statusId === 'charge_lock') {
            entry.chargeLockStacks = Math.min(99, entry.chargeLockStacks + added);
          } else if (ev.statusId === 'ember') {
            entry.emberStacks = Math.min(99, entry.emberStacks + added);
          } else if (ev.statusId === 'echo') {
            entry.echoStacks = Math.min(99, entry.echoStacks + added);
          }
        } else {
          const pSt = playerStatusesByUid.get(ev.targetUid);
          if (pSt !== undefined) {
            if (ev.statusId === 'corrode') pSt.corrode = Math.min(99, pSt.corrode + added);
            else if (ev.statusId === 'seal') pSt.seal = Math.min(99, pSt.seal + added);
            else if (ev.statusId === 'ember') pSt.ember = Math.min(99, pSt.ember + added);
            else if (ev.statusId === 'echo') pSt.echo = Math.min(99, pSt.echo + added);
          }
        }
      } else if (ev.type === 'pact_attempted') {
        flushPendingEnemyPostCasts();
        flushPendingCalmHostility();
        lastPactTargetUid = ev.targetUid;
      } else if (ev.type === 'pact_resolved') {
        const targetEntry =
          (lastPactTargetUid !== null ? projectedByUid.get(lastPactTargetUid) : undefined) ??
          [...projectedByUid.values()].find((item) => item.speciesId === ev.speciesId && item.hp > 0);
        if (ev.succeeded) {
          if (targetEntry !== undefined) {
            targetEntry.hp = 0;
            targetEntry.shield = 0;
            pendingActionFrontSync = true;
          }
        } else if (ev.enraged) {
          if (targetEntry !== undefined) {
            targetEntry.atk = Math.max(
              targetEntry.atk + 2,
              Math.floor((targetEntry.atk * 12500) / 10000),
            );
            targetEntry.rawDef = Math.max(
              targetEntry.rawDef + 1,
              Math.floor((targetEntry.rawDef * 11500) / 10000),
            );
            targetEntry.hostility += 15;
          }
          projectedEnrageStacks += 1;
        }
        lastPactTargetUid = null;
      } else if (ev.type === 'unit_fainted') {
        if (ev.side === 'player') {
          livingPlayerUids.delete(ev.uid);
        } else if (ev.side === 'enemy') {
          const entry = projectedByUid.get(ev.uid);
          if (entry !== undefined) {
            // Preserve unpierced shield on pierceShield KOs (matching src/sim & tools/balance/sim.ts);
            // non-piercing KOs already zeroed shield via attack_resolved/shield_broken/status_damage.
            entry.hp = 0;
            if (!inPostCastEot) {
              killedByNonEotUids.add(ev.uid);
            }
            if (!lastDamageSourceWasEot) {
              pendingActionFrontSync = true;
            }
          }
        }
      }
    }
    flushPendingEnemyPostCasts();
    flushPendingCalmHostility();
    // Replay non-damage player active skills (e.g. corrode_siphon detonate_status(shield), uni_moss_dew & echo_lullaby calm_hostility)
    // that emit no attack_resolved event before a terminal gameover/explore transition.
    if (!sawActionIgnored && !sawExecutedPlayerSkillAttack && executedAction?.type === 'use_skill') {
      const postActive =
        state.party.members.find((m) => preActive !== undefined && m.uid === preActive.uid) ??
        state.party.members[state.party.activeIndex];
      const skillId = executedSkillId;
      const playerSkill = typeof skillId === 'string' ? CONTENT_SKILL_BY_ID.get(skillId) : undefined;
      if (preActive !== undefined && playerSkill?.effects !== undefined) {
        const hasDirectDamageEff = playerSkill.effects.some((e) => e.kind === 'damage');
        // Confirm preActive actually acted before dying: emitted a non-attack event, survived, OR acted before its killer by SPD (ties favor player).
        const playerEmittedNonAttackEvent = state.lastEvents.some(
          (ev) =>
            (ev.type === 'weakness_applied' && projectedByUid.has(ev.targetUid)) ||
            (ev.type === 'status_applied' && projectedByUid.has(ev.targetUid)) ||
            (ev.type === 'heal_resolved' && !projectedByUid.has(ev.targetUid)),
        );
        const postActiveAlive = postActive !== undefined && postActive.hp > 0;
        let killerDetermined = false;
        let playerActedBeforeKiller = false;
        if (!postActiveAlive && preActive.hp > 0) {
          const preActiveEffSpd = projectEffectiveSpd(
            preActive.spd,
            getCreatureStatusStacks(preActive, 'seal'),
          );
          const faintIdx = state.lastEvents.findIndex(
            (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === preActive.uid,
          );
          if (faintIdx > 0) {
            for (let k = faintIdx - 1; k >= 0; k -= 1) {
              const kEv = state.lastEvents[k]!;
              if (kEv.type === 'status_damage' && kEv.targetUid === preActive.uid) {
                killerDetermined = true;
                playerActedBeforeKiller = true;
                break;
              }
              if (kEv.type === 'attack_resolved' && kEv.targetUid === preActive.uid) {
                const kSk = CONTENT_SKILL_BY_ID.get(kEv.skillId);
                if (kEv.skillId === 'echo_discharge' || kSk?.trigger === 'on_turn_end') {
                  killerDetermined = true;
                  playerActedBeforeKiller = true;
                } else {
                  const killer = lastBattle.enemies.find((e) => e.uid === kEv.actorUid);
                  if (killer !== undefined) {
                    const killerEffSpd = projectEffectiveSpd(
                      killer.spd,
                      getCreatureStatusStacks(killer, 'seal'),
                    );
                    killerDetermined = true;
                    playerActedBeforeKiller = preActiveEffSpd >= killerEffSpd;
                  }
                }
                break;
              }
            }
          }
        }
        const playerDidAct =
          postActiveAlive ||
          (killerDetermined ? playerActedBeforeKiller : playerEmittedNonAttackEvent);
        if (!hasDirectDamageEff && playerDidAct) {
          const preLivingEnemies = lastBattle.enemies
            .filter((e) => e.hp > 0)
            .map((e) => ({ uid: e.uid, entry: projectedByUid.get(e.uid) }))
            .filter(
              (item): item is { uid: string; entry: NonNullable<ReturnType<typeof projectedByUid.get>> } =>
                item.entry !== undefined,
            );
          const primaryEnemy =
            (playerSkill.rowTarget === 'back'
              ? preLivingEnemies.find((e) => e.entry.row === 'back')
              : preLivingEnemies.find((e) => e.entry.row === 'front')) ?? preLivingEnemies[0];
          const targetEntries =
            playerSkill.target === 'enemy_all'
              ? preLivingEnemies
              : primaryEnemy !== undefined
                ? [primaryEnemy]
                : [];
          for (const eff of playerSkill.effects) {
            if (eff.kind === 'detonate_status' && eff.from === 'target' && eff.bonusEffect === 'shield') {
              for (const t of targetEntries) {
                if (eff.statusId === 'corrode' && t.entry.corrodeStacks > 0) {
                  t.entry.corrodeStacks = eff.consumeAll ? 0 : Math.max(0, t.entry.corrodeStacks - 1);
                } else if (eff.statusId === 'seal' && t.entry.sealStacks > 0) {
                  t.entry.sealStacks = eff.consumeAll ? 0 : Math.max(0, t.entry.sealStacks - 1);
                }
              }
            } else if (eff.kind === 'calm_hostility') {
              const calmTargets =
                playerSkill.target === 'self' || playerSkill.target === 'ally_all'
                  ? preLivingEnemies
                  : targetEntries;
              for (const t of calmTargets) {
                if (!killedByNonEotUids.has(t.uid)) {
                  t.entry.hostility = Math.max(0, t.entry.hostility - Math.abs(eff.delta));
                }
              }
            }
          }
        }
      }
    }
    // Mirror src/sim/battle/combat.ts:2370-2406: reconcile unpaid target stacks cost (e.g. seal_cinnabar / corrode_quell
    // when Effect 1 damage KOs the target and detonate_status is skipped or consumeAll === false left an unpaid remainder).
    const reconciledCostCasts = new Set<string>();
    for (const [castKey, tracker] of castTrackers.entries()) {
      const cost = tracker.skillDef.cost;
      if (cost.type !== 'stacks' || cost.from !== 'target') {
        continue;
      }
      const actorSkillKey = `${castKey.split(':')[0] ?? ''}:${tracker.skillDef.id}`;
      if (reconciledCostCasts.has(actorSkillKey)) {
        continue;
      }
      reconciledCostCasts.add(actorSkillKey);
      if (cost.statusId === 'corrode') {
        const unpaid = Math.max(0, cost.amount - tracker.consumedCorrode);
        if (unpaid > 0) {
          tracker.entry.corrodeStacks = Math.max(0, tracker.entry.corrodeStacks - unpaid);
        }
      } else if (cost.statusId === 'seal') {
        const unpaid = Math.max(0, cost.amount - tracker.consumedSeal);
        if (unpaid > 0) {
          tracker.entry.sealStacks = Math.max(0, tracker.entry.sealStacks - unpaid);
        }
      }
    }
    if (phase === 'gameover') {
      promoteSurvivingEnemyFront();
    }
    enemies = lastBattle.enemies.map((e) => {
      const base = projectRealUnit(e, projectedEnrageStacks);
      const live = projectedByUid.get(e.uid);
      return live !== undefined
        ? {
            ...base,
            row: live.row,
            hp: phase === 'explore' ? 0 : live.hp,
            atk: live.atk,
            shield: live.shield,
            charge: live.charge,
            weakness: live.weakness,
            hostility: live.hostility,
            def: projectEffectiveDef(live.rawDef, live.corrodeStacks),
            spd: projectEffectiveSpd(live.rawSpd, live.sealStacks),
            enrageStacks: projectedEnrageStacks,
          }
        : base;
    });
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
  const entry = enterRealBattle(
    spec.seed,
    spec.starterSpeciesIds,
    spec.enemySpeciesId,
    spec.partnerSpeciesId,
    spec.encounterId,
  );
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
    const preTurnParty = realState.party;
    realState = step(realState, mapLockstepActionToSimInput(action), entry.contentPack);

    let rejectedReason: string | null = null;
    for (const ev of realState.lastEvents) {
      if (ev.type === 'action_ignored') {
        rejectedReason = ev.reason;
        break;
      }
    }
    realRejections.push(rejectedReason);
    realFrames.push(
      projectRealBattleFrame(realState, realFrames.length, lastRealBattle, action, preTurnParty),
    );
  }

  const standaloneTrace: StandaloneBattleTrace = runStandaloneBattleTrace(CODEX_DATASET, {
    seed: spec.seed,
    floor: spec.floor,
    starterSpeciesIds: spec.starterSpeciesIds,
    enemySpeciesId: spec.enemySpeciesId,
    ...(spec.encounterId !== undefined ? { encounterId: spec.encounterId } : {}),
    mode: spec.mode,
    ...(spec.turnOrder !== undefined ? { turnOrder: spec.turnOrder } : {}),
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

export function runLegacyVsRealParitySuite(
  scenarioIds?: readonly string[],
): LegacyParitySuiteReport {
  let selectedSpecs = LEGACY_PARITY_SCENARIOS;
  if (scenarioIds !== undefined) {
    if (!Array.isArray(scenarioIds)) {
      throw new RangeError(
        `Invalid scenarioIds: expected a non-empty array of 1..${String(LEGACY_PARITY_SCENARIOS.length)} scenario IDs.`,
      );
    }
    const scenarioCount = scenarioIds.length;
    if (!isValidArrayLength(scenarioCount) || scenarioCount === 0 || scenarioCount > LEGACY_PARITY_SCENARIOS.length) {
      throw new RangeError(
        `Invalid scenarioIds: expected a non-empty array of 1..${String(LEGACY_PARITY_SCENARIOS.length)} scenario IDs.`,
      );
    }
    const known = new Set(LEGACY_PARITY_SCENARIOS.map((s) => s.id));
    const requested = new Set<string>();
    const unknown: string[] = [];
    for (let i = 0; i < scenarioCount; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(scenarioIds, i)) {
        throw new RangeError(`Invalid scenarioIds[${String(i)}]: sparse hole is not allowed.`);
      }
      const id = scenarioIds[i];
      if (typeof id !== 'string') {
        throw new RangeError(`Invalid scenarioIds[${String(i)}]: ${safeFormatValue(id)}. Expected a string.`);
      }
      if (!known.has(id)) {
        unknown.push(id);
      } else {
        requested.add(id);
      }
    }
    if (unknown.length > 0) {
      throw new Error(
        `Unknown scenario ID(s): ${unknown.join(', ')}. Available: ${[...known].join(', ')}`,
      );
    }
    selectedSpecs = LEGACY_PARITY_SCENARIOS.filter((s) => requested.has(s.id));
  }

  const scenarios = selectedSpecs.map(runSingleLegacyScenario);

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
  liveReport: LiveLockstepReport | null,
  legacyReport: LegacyParitySuiteReport,
): string {
  const lines: string[] = [];
  lines.push('# Nightcodex Frame-by-Frame Engine Parity Report');
  lines.push('');

  lines.push('## Part 1: Live Bench (`live-sim-bench.ts`) vs Real Engine (`src/sim/index.ts`) Lockstep');
  if (liveReport === null) {
    lines.push('- **Lockstep Status**: SKIPPED (`--skip-live`)');
    lines.push('');
  } else {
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
  }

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

export function computePillarStatus(
  liveReport: LiveLockstepReport | null,
  legacyReport: LegacyParitySuiteReport,
): readonly PillarAlignmentRow[] {
  const byId = new Map(legacyReport.scenarios.map((s) => [s.id, s]));
  const raw = byId.get('raw_encounter_entry');
  const basic = byId.get('normalized_basic_attack');
  const hpPct = byId.get('normalized_hp_pct_finisher');
  const chargeGate = byId.get('normalized_charge_gated_skill');
  const sw = byId.get('normalized_switch_and_sweep');
  const pact = byId.get('normalized_pact_and_enrage');
  const spd = byId.get('normalized_spd_initiative');

  const rows: PillarAlignmentRow[] = [];

  if (liveReport !== null) {
    rows.push({
      id: 'single_sim_lockstep',
      name: '单模拟器逐帧锁步（live-sim-bench ↔ src/sim）',
      owner: 'mon-content + mon-core',
      aligned: liveReport.allMatched,
      summary: liveReport.allMatched
        ? `${String(liveReport.matchedFrames)}/${String(liveReport.totalFrames)} 帧 100% 一致（含中段 JSON 存档）`
        : `第 ${String(liveReport.firstDivergenceFrame)} 帧分叉（seed=${String(liveReport.firstDivergenceSeed)}）`,
    });
  }

  if (chargeGate !== undefined) {
    rows.push({
      id: 'skill_cost_gates',
      name: '主动技费用/充能门禁（M2-B）',
      owner: 'mon-core',
      aligned: chargeGate.firstDivergenceFrame === null,
      summary:
        chargeGate.firstDivergenceFrame === null
          ? 'normalized_charge_gated_skill 全帧 0 分叉（insufficient_charge 对齐）'
          : `第 ${String(chargeGate.firstDivergenceFrame)} 帧存在 ${String(chargeGate.fieldDiffs.length)} 处费用门禁分叉`,
    });
  }

  if (raw !== undefined) {
    const isFrame0Div = raw.firstDivergenceFrame === 0;
    const enemyCountDiff = isFrame0Div
      ? raw.fieldDiffs.find((d) => d.field === 'enemies.length')
      : undefined;
    const enemyRowDiff = isFrame0Div
      ? raw.fieldDiffs.find(
          (d) => d.field === 'enemies[0].row' || d.field === 'enemies[1].row',
        )
      : undefined;
    const enemySpeciesDiff = isFrame0Div
      ? raw.fieldDiffs.find(
          (d) => d.field === 'enemies[0].speciesId' || d.field === 'enemies[1].speciesId',
        )
      : undefined;
    const dualFormationAligned =
      isFrame0Div &&
      enemyCountDiff === undefined &&
      enemyRowDiff === undefined &&
      enemySpeciesDiff === undefined;
    rows.push({
      id: 'pillar_dual_enemies',
      name: '导演支柱 1：双敌前后排同场（2v3 遭遇模型）',
      owner: 'mon-core (M2-C/M2-D)',
      aligned: raw.firstDivergenceFrame === null,
      summary:
        raw.firstDivergenceFrame === null
          ? 'raw_encounter_entry 第 0 帧入战 0 分叉'
          : !isFrame0Div
            ? `第 0 帧双敌入战已对齐；第 ${String(raw.firstDivergenceFrame)} 帧仍有 ${String(raw.fieldDiffs.length)} 项战斗差异`
            : enemyCountDiff !== undefined
              ? `第 0 帧分叉：enemies.length 实机=${enemyCountDiff.realEngine} vs 模拟器=${enemyCountDiff.standaloneSim}（共 ${String(raw.fieldDiffs.length)} 项初始差异）`
              : dualFormationAligned
                ? `M2-C 双敌前后排已对齐（enemies.length=2, front+back）；第 0 帧剩余 ${String(raw.fieldDiffs.length)} 项缩放/词条/起手充能差异`
                : `第 0 帧仍有 ${String(raw.fieldDiffs.length)} 项入战/属性差异`,
    });
  }

  if (basic !== undefined || hpPct !== undefined || pact !== undefined) {
    const dotScenarios = [basic, hpPct, pact].filter(
      (s): s is LegacyScenarioResult => s !== undefined,
    );
    const openDot = dotScenarios.filter((s) => s.firstDivergenceFrame !== null);
    rows.push({
      id: 'pillar_clan_statuses',
      name: '导演支柱 2：族系状态 DoT/削甲与复合技能效果',
      owner: 'mon-core (M2-D)',
      aligned: openDot.length === 0,
      summary:
        openDot.length === 0
          ? 'basic / hp_pct / pact 全部 0 分叉'
          : `${String(openDot.length)}/${String(dotScenarios.length)} 场景存在分叉（首个分叉 ${openDot.map((s) => `${s.id}@F${String(s.firstDivergenceFrame)}`).join(', ')}）`,
    });
  }

  if (hpPct !== undefined || sw !== undefined) {
    const aiScenarios = [hpPct, sw].filter((s): s is LegacyScenarioResult => s !== undefined);
    const openAi = aiScenarios.filter((s) => s.firstDivergenceFrame !== null);
    rows.push({
      id: 'pillar_enemy_ai',
      name: '导演支柱 3：敌方全技能 AI 与被动触发',
      owner: 'mon-core (M2-C/M2-D)',
      aligned: openAi.length === 0,
      summary:
        openAi.length === 0
          ? 'hp_pct / switch_and_sweep 全部 0 分叉'
          : `M2-C 敌方主动技 AI 已接入；${String(openAi.length)}/${String(aiScenarios.length)} 场景因被动/AI选招仍有分叉（${openAi.map((s) => `${s.id}@F${String(s.firstDivergenceFrame)}`).join(', ')}）`,
    });
  }

  if (spd !== undefined) {
    const hpDiff = spd.fieldDiffs.find((d) => d.field === 'party[0].hp');
    const realActedFirst = hpDiff !== undefined && Number(hpDiff.realEngine) < 104;
    rows.push({
      id: 'pillar_spd_initiative',
      name: '导演支柱 4：速度先手（SPD 决定行动顺序）',
      owner: 'mon-core (M2-C/M2-D)',
      aligned: spd.firstDivergenceFrame === null,
      summary:
        spd.firstDivergenceFrame === null
          ? 'normalized_spd_initiative 全帧 0 分叉（速度先手已对齐）'
          : hpDiff !== undefined && realActedFirst
            ? `M2-C 速度先手顺序已对齐（实机高速敌先破盾 104→${hpDiff.realEngine}）；剩余伤害公式/M2-D 腐蚀/被动/AI 差异（实机=${hpDiff.realEngine} vs 模拟器=${hpDiff.standaloneSim}，共 ${String(spd.fieldDiffs.length)} 项）`
            : hpDiff !== undefined
              ? `第 ${String(spd.firstDivergenceFrame)} 帧分叉：高速敌兽未先手（party[0].hp 实机=${hpDiff.realEngine} vs 模拟器=${hpDiff.standaloneSim}，共 ${String(spd.fieldDiffs.length)} 项）`
              : `第 ${String(spd.firstDivergenceFrame)} 帧存在 ${String(spd.fieldDiffs.length)} 项先手顺序分叉`,
    });
  }

  return rows;
}

export interface CompactSummaryOptions {
  readonly onlyDiverged?: boolean;
  readonly maxRowsPerScenario?: number;
}

export function formatParityCompactSummary(
  liveReport: LiveLockstepReport | null,
  legacyReport: LegacyParitySuiteReport,
  options?: CompactSummaryOptions,
): string {
  const onlyDiverged = options?.onlyDiverged === true;
  const maxRowsPerScenario = options?.maxRowsPerScenario ?? 8;
  const pillars = computePillarStatus(liveReport, legacyReport);
  const lines: string[] = [];

  lines.push('# Nightcodex 引擎 vs 模拟器逐帧锁步对齐检查');
  lines.push('');
  const liveBanner =
    liveReport === null
      ? 'SKIPPED (--skip-live)'
      : liveReport.allMatched
        ? `PASS (${String(liveReport.matchedFrames)}/${String(liveReport.totalFrames)} 帧一致, hash=${liveReport.reportHash})`
        : `FAIL (seed=${String(liveReport.firstDivergenceSeed)}, frame=${String(liveReport.firstDivergenceFrame)})`;
  const legacyBanner =
    legacyReport.divergedScenarioCount === 0
      ? `ZERO-DIFF (${String(legacyReport.matchedScenarioCount)}/${String(legacyReport.scenarioCount)} 全零分叉, hash=${legacyReport.reportHash})`
      : `${String(legacyReport.matchedScenarioCount)}/${String(legacyReport.scenarioCount)} 零分叉, ${String(legacyReport.divergedScenarioCount)} 场景分叉 (suite=${legacyReport.reportHash})`;

  lines.push(`- **单模拟器锁步**：${liveBanner}`);
  lines.push(`- **旧模拟器 vs 实机逐帧比对**：${legacyBanner}`);
  lines.push('');

  lines.push('## 核心对齐进度看板（导演拍板 4 大支柱）');
  lines.push('| 状态 | 对齐项 | 负责方 | 实测结论 |');
  lines.push('|---|---|---|---|');
  for (const p of pillars) {
    lines.push(`| ${p.aligned ? 'ALIGNED' : 'OPEN'} | ${p.name} | ${p.owner} | ${p.summary} |`);
  }
  lines.push('');

  lines.push('## 全场景首个分叉点明细（第几帧 / 哪个字段 / 实机 / 模拟器）');
  lines.push('| 场景 | 第几帧 | 哪个字段 | 实机 (`src/sim`) | 模拟器 (`sim.ts`) | 类别 |');
  lines.push('|---|---|---|---|---|---|');
  for (const sc of legacyReport.scenarios) {
    if (sc.firstDivergenceFrame === null) {
      if (!onlyDiverged) {
        lines.push(
          `| \`${sc.id}\` | 无分叉 | — | 逐帧哈希一致 | 逐帧哈希一致 | \`aligned\` |`,
        );
      }
      continue;
    }
    const prioritizedDiffs = [...sc.fieldDiffs].sort((a, b) => {
      const rank = (d: ParityFieldDiff): number => {
        if (d.field === 'enemies.length' || d.field === 'party.length') return 0;
        if (d.field === 'actionRejected' || d.field === 'turn' || d.field === 'phase') return 1;
        if (d.field === 'enemies[0].maxHp' || d.field === 'enemies[0].hp') return 2;
        return 3;
      };
      return rank(a) - rank(b);
    });
    const shownDiffs =
      Number.isFinite(maxRowsPerScenario) && maxRowsPerScenario >= 0
        ? prioritizedDiffs.slice(0, maxRowsPerScenario)
        : prioritizedDiffs;
    for (const diff of shownDiffs) {
      lines.push(
        `| \`${sc.id}\` | Frame ${String(sc.firstDivergenceFrame)} | \`${diff.field}\` | \`${diff.realEngine}\` | \`${diff.standaloneSim}\` | \`${diff.category}\` |`,
      );
    }
    if (shownDiffs.length < prioritizedDiffs.length) {
      lines.push(
        `| \`${sc.id}\` | Frame ${String(sc.firstDivergenceFrame)} | _...余 ${String(prioritizedDiffs.length - shownDiffs.length)} 项差异_ | 见 \`--all-diffs\` | 见 \`--verbose\` | \`truncated\` |`,
      );
    }
  }
  lines.push('');
  lines.push(
    '> 提示：传 `--all-diffs` 展开全部首帧差异；传 `--only-diverged` 隐藏已对齐场景；传 `--verbose` 查看全帧明细；传 `--scenario=<id> --skip-live` 秒测单场景（<30ms）；传 `--strict` 在存在任意分叉时以退出码 1 失败。',
  );

  return lines.join('\n');
}

const STRICT_INT_RE = /^-?\d+$/;
const KNOWN_SCENARIO_IDS: ReadonlySet<string> = new Set(
  LEGACY_PARITY_SCENARIOS.map((scenario) => scenario.id),
);

export type ParityCliParseResult =
  | { readonly kind: 'help' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'run';
      readonly verbose: boolean;
      readonly allDiffs: boolean;
      readonly onlyDiverged: boolean;
      readonly jsonOutput: boolean;
      readonly strict: boolean;
      readonly skipLive: boolean;
      readonly seeds: readonly number[];
      readonly maxFloors: number;
      readonly scenarioIds?: readonly string[];
    };

function parseStrictSafeInt(raw: string, flagName: string): number | string {
  if (!STRICT_INT_RE.test(raw)) {
    return `Invalid value for ${flagName}: "${raw}". Expected a base-10 integer.`;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) {
    return `Out-of-range integer for ${flagName}: "${raw}".`;
  }
  return parsed === 0 ? 0 : parsed;
}

function printUsage(): void {
  const scenarioList = LEGACY_PARITY_SCENARIOS.map((s) => `  - ${s.id}: ${s.title}`).join('\n');
  console.log(
    [
      'Nightcodex Frame-by-Frame Engine Parity CLI',
      '',
      'Usage:',
      '  node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts [options]',
      '',
      'Options:',
      '  --verbose               Print full multi-frame markdown report for every scenario',
      '  --all-diffs             Show every first-divergence field without 8-row truncation',
      '  --only-diverged         Omit already-aligned scenarios from the compact table',
      '  --json                  Print machine-readable JSON { liveReport, legacyReport, pillars }',
      '  --scenario=<id1,id2>    Run only the specified scenario(s)',
      '  --skip-live             Skip 5-floor live-sim-bench lockstep replay (fast <30ms iteration)',
      '  --seeds=10001,10002,... Seeds for Part 1 live lockstep replay (default: 10001,10002,10003)',
      '  --max-floors=5          Max floors for Part 1 live lockstep replay (default: 5)',
      '  --strict                Exit with code 1 if live lockstep fails OR any scenario diverges',
      '  --help                  Show this help message',
      '',
      'Available scenarios:',
      scenarioList,
    ].join('\n'),
  );
}

function snapshotValidCliArgs(args: unknown): readonly string[] {
  if (!Array.isArray(args)) {
    throw new RangeError('Invalid args: expected a dense array of string arguments.');
  }
  const len = args.length;
  if (!isValidArrayLength(len) || len > 1024) {
    throw new RangeError('Invalid args: expected a dense array of string arguments.');
  }
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(args, i)) {
      throw new RangeError(`Invalid args[${String(i)}]: expected a string.`);
    }
    const arg = args[i];
    if (typeof arg !== 'string') {
      throw new RangeError(`Invalid args[${String(i)}]: expected a string.`);
    }
    out.push(arg);
  }
  return out;
}

export function findUnknownFlags(args: readonly string[]): readonly string[] {
  const safeArgs = snapshotValidCliArgs(args);
  const knownFlags = new Set([
    '--verbose',
    '--all-diffs',
    '--only-diverged',
    '--json',
    '--strict',
    '--skip-live',
    '--help',
    '-h',
  ]);
  const knownPrefixes = ['--scenario=', '--seeds=', '--max-floors='];
  const unknown: string[] = [];
  for (const arg of safeArgs) {
    if (!knownFlags.has(arg) && !knownPrefixes.some((prefix) => arg.startsWith(prefix))) {
      unknown.push(arg);
    }
  }
  return unknown;
}

export function parseParityCliArgs(args: readonly string[]): ParityCliParseResult {
  const safeArgs = snapshotValidCliArgs(args);
  if (safeArgs.includes('--help') || safeArgs.includes('-h')) {
    return { kind: 'help' };
  }

  const unknownFlags = findUnknownFlags(safeArgs);
  if (unknownFlags.length > 0) {
    return { kind: 'error', message: `Unknown option(s): ${unknownFlags.join(', ')}` };
  }

  let verbose = false;
  let allDiffs = false;
  let onlyDiverged = false;
  let jsonOutput = false;
  let strict = false;
  let skipLive = false;
  let seeds: readonly number[] = [10001, 10002, 10003];
  let maxFloors = DEFAULT_MAX_FLOORS;
  let scenarioIds: readonly string[] | undefined;

  for (const arg of safeArgs) {
    if (arg === '--verbose') {
      verbose = true;
      continue;
    }
    if (arg === '--all-diffs') {
      allDiffs = true;
      continue;
    }
    if (arg === '--only-diverged') {
      onlyDiverged = true;
      continue;
    }
    if (arg === '--json') {
      jsonOutput = true;
      continue;
    }
    if (arg === '--strict') {
      strict = true;
      continue;
    }
    if (arg === '--skip-live') {
      skipLive = true;
      continue;
    }
    if (arg.startsWith('--seeds=')) {
      const raw = arg.slice('--seeds='.length);
      if (raw.length === 0) {
        return { kind: 'error', message: 'Invalid value for --seeds: expected comma-separated non-negative integers.' };
      }
      const parsedSeeds: number[] = [];
      for (const part of raw.split(',')) {
        const trimmed = part.trim();
        if (trimmed.length === 0) {
          return { kind: 'error', message: `Invalid value for --seeds: "${raw}" contains an empty seed.` };
        }
        if (trimmed.startsWith('-')) {
          return {
            kind: 'error',
            message: `Invalid value for --seeds: "${trimmed}". Expected non-negative integer seed(s).`,
          };
        }
        const parsed = parseStrictSafeInt(trimmed, '--seeds');
        if (typeof parsed === 'string') {
          return { kind: 'error', message: parsed };
        }
        if (parsed < 0 || parsed > 0xffffffff) {
          return {
            kind: 'error',
            message: `Invalid value for --seeds: ${String(parsed)}. Expected integer seed(s) in [0, 4294967295].`,
          };
        }
        parsedSeeds.push(parsed);
      }
      seeds = parsedSeeds;
      continue;
    }
    if (arg.startsWith('--max-floors=')) {
      const parsed = parseStrictSafeInt(arg.slice('--max-floors='.length), '--max-floors');
      if (typeof parsed === 'string') {
        return { kind: 'error', message: parsed };
      }
      if (parsed < 1 || parsed > MAX_PARITY_FLOORS) {
        return {
          kind: 'error',
          message: `Invalid value for --max-floors: ${String(parsed)}. Expected an integer in [1, ${String(MAX_PARITY_FLOORS)}].`,
        };
      }
      maxFloors = parsed;
      continue;
    }
    if (arg.startsWith('--scenario=')) {
      const raw = arg.slice('--scenario='.length);
      if (raw.length === 0) {
        return { kind: 'error', message: 'Invalid value for --scenario: expected at least one scenario ID.' };
      }
      const parsedScenarios: string[] = [];
      const seenScenarios = new Set<string>();
      const unknownScenarios: string[] = [];
      for (const part of raw.split(',')) {
        const trimmed = part.trim();
        if (trimmed.length === 0) {
          return { kind: 'error', message: `Invalid value for --scenario: "${raw}" contains an empty scenario ID.` };
        }
        if (!KNOWN_SCENARIO_IDS.has(trimmed)) {
          unknownScenarios.push(trimmed);
        } else if (!seenScenarios.has(trimmed)) {
          seenScenarios.add(trimmed);
          parsedScenarios.push(trimmed);
        }
      }
      if (unknownScenarios.length > 0) {
        return {
          kind: 'error',
          message: `Unknown scenario ID(s): ${unknownScenarios.join(', ')}. Available: ${[...KNOWN_SCENARIO_IDS].join(', ')}`,
        };
      }
      scenarioIds = parsedScenarios;
    }
  }

  return {
    kind: 'run',
    verbose,
    allDiffs,
    onlyDiverged,
    jsonOutput,
    strict,
    skipLive,
    seeds,
    maxFloors,
    ...(scenarioIds !== undefined ? { scenarioIds } : {}),
  };
}

function runCli(): void {
  const parsed = parseParityCliArgs(process.argv.slice(2));
  if (parsed.kind === 'help') {
    printUsage();
    return;
  }
  if (parsed.kind === 'error') {
    console.error(`${parsed.message}\nRun with --help for usage.`);
    process.exitCode = 2;
    return;
  }

  const liveReport = parsed.skipLive
    ? null
    : verifyLiveBenchLockstep(parsed.seeds, parsed.maxFloors);
  const legacyReport = runLegacyVsRealParitySuite(parsed.scenarioIds);

  if (parsed.jsonOutput) {
    console.log(
      JSON.stringify(
        {
          liveReport,
          legacyReport,
          pillars: computePillarStatus(liveReport, legacyReport),
        },
        null,
        2,
      ),
    );
  } else if (parsed.verbose) {
    console.log(formatParityReportMarkdown(liveReport, legacyReport));
  } else {
    console.log(
      formatParityCompactSummary(liveReport, legacyReport, {
        onlyDiverged: parsed.onlyDiverged,
        maxRowsPerScenario: parsed.allDiffs ? Number.POSITIVE_INFINITY : 8,
      }),
    );
  }

  if (liveReport !== null && !liveReport.allMatched) {
    process.exitCode = 1;
  } else if (parsed.strict && legacyReport.divergedScenarioCount > 0) {
    process.exitCode = 1;
  }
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
