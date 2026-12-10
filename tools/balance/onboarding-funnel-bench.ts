import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
} from '../../src/save/browserModes';
import {
  createRun,
  stateHash,
  step,
  type AltarNode,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Element,
  type EncounterNode,
  type Input as SimInput,
  type Point,
  type RelicDef,
  type RunState,
  type SanctuaryNode,
  type SecretRoomNode,
  type ShrineNode,
  type SimEvent,
  type SkillDef,
  type SkillTarget,
  type SpeciesDef,
  type TriggeredEffect,
  type VaultNode,
  type WuXingRelation,
} from '../../src/sim';

export const NOVICE_ARCHETYPE_IDS = [
  'blind_j',
  'explorer_no_pact',
  'guided_pact_and_switch',
] as const;

export type NoviceArchetypeId = (typeof NOVICE_ARCHETYPE_IDS)[number];

export const FUNNEL_MILESTONE_IDS = [
  'entered_f1',
  'first_battle',
  'first_skill_cast',
  'first_party_switch',
  'first_pact_attempted',
  'first_pact_succeeded',
  'first_relic_claimed',
  'f1_cleared_f2_entered',
  'f2_cleared_f3_entered',
  'f5_victory',
] as const;

export type FunnelMilestoneId = (typeof FUNNEL_MILESTONE_IDS)[number];

export const DEFAULT_RUNS = 50;
export const DEFAULT_SEED_START = 1001;
export const DEFAULT_MAX_STEPS_PER_RUN = 2000;
export const DEFAULT_MAX_FLOORS = 5;
export const MAX_BOUNDED_RUNS = 2000;
export const MAX_BOUNDED_STEPS_PER_RUN = 20000;
export const MAX_BOUNDED_FLOORS = 12;
export const MAX_BFS_CELLS = 65536;

export const DEFAULT_STARTER_SPECIES_IDS: readonly string[] = [
  'echo_eave',
  'corrode_moss',
  'ember_candle',
];

const ARCHETYPE_LABELS: Readonly<Record<NoviceArchetypeId, string>> = {
  blind_j: 'Blind [J] Stairs Rush (no explore, no pact, no switch)',
  explorer_no_pact: 'Explorer + Skills + Low-Vitality Switch (no pact)',
  guided_pact_and_switch: 'Guided Track A (corrode_moss weakness + [P] pact + switch)',
};

const MILESTONE_LABELS: Readonly<Record<FunnelMilestoneId, string>> = {
  entered_f1: 'Entered Floor 1',
  first_battle: 'First Battle Entered',
  first_skill_cast: 'First Skill Cast',
  first_party_switch: 'First Manual Switch',
  first_pact_attempted: 'First Pact Attempted',
  first_pact_succeeded: 'First Pact Succeeded',
  first_relic_claimed: 'First Relic Claimed',
  f1_cleared_f2_entered: 'F1 Cleared / F2 Entered',
  f2_cleared_f3_entered: 'F2 Cleared / F3 Entered',
  f5_victory: '5F Victory',
};

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;
const BP_UNIT = 10000;
const DEF_FACTOR_NUMERATOR = 400;
const MIN_EFFECTIVE_DEF_TENTHS = 10;
const DEFAULT_SKILL_POWER = 100;
const MAX_WEAKNESS_STACKS = 5;
const TOP_KILLERS_LIMIT = 5;

const WUXING_ADVANTAGE_TARGET: Readonly<Record<Element, Element>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

const DIRECTIONS: readonly Direction[] = ['up', 'right', 'down', 'left'];
const DIR_DX: readonly number[] = [0, 1, 0, -1];
const DIR_DY: readonly number[] = [-1, 0, 1, 0];

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((skill) => [skill.id, skill]),
);
const RELIC_BY_ID: ReadonlyMap<string, RelicDef> = new Map(
  CONTENT_PACK.relics.map((relic) => [relic.id, relic]),
);
const RELIC_EFFECTS_BY_ID: ReadonlyMap<string, readonly TriggeredEffect[]> = new Map(
  CONTENT_PACK.relics.map((relic) => [
    relic.id,
    relic.downside !== undefined ? [...relic.effects, relic.downside] : relic.effects,
  ]),
);

type RelicSynergyTag =
  | 'corrode'
  | 'ember'
  | 'echo'
  | 'seal'
  | 'bond'
  | 'breaker'
  | 'sustain'
  | 'burst';

const RELIC_SYNERGY_TAGS: readonly RelicSynergyTag[] = [
  'corrode',
  'ember',
  'echo',
  'seal',
  'bond',
  'breaker',
  'sustain',
  'burst',
];

const RELIC_SYNERGY_TAG_SET: ReadonlySet<string> = new Set<string>(RELIC_SYNERGY_TAGS);

const RELIC_SYNERGY_TAGS_BY_ID: ReadonlyMap<string, readonly RelicSynergyTag[]> = new Map(
  CONTENT_PACK.relics.map((relic) => {
    const tags: RelicSynergyTag[] = [];
    for (const rawTag of relic.synergyTags) {
      if (RELIC_SYNERGY_TAG_SET.has(rawTag) && !tags.includes(rawTag as RelicSynergyTag)) {
        tags.push(rawTag as RelicSynergyTag);
      }
    }
    return [relic.id, tags];
  }),
);

interface RelicSynergyCombatBonus {
  readonly offenseBp: number;
  readonly detonateOffenseBp: number;
  readonly selfHpCostDeltaBp: number;
  readonly breakWeaknessEnemyStacks: number;
}

const EMPTY_SYNERGY_COMBAT_BONUS: RelicSynergyCombatBonus = {
  offenseBp: 0,
  detonateOffenseBp: 0,
  selfHpCostDeltaBp: 0,
  breakWeaknessEnemyStacks: 0,
};

const RELIC_SYNERGY_TIER_BONUSES: Readonly<
  Record<RelicSynergyTag, readonly [RelicSynergyCombatBonus, RelicSynergyCombatBonus]>
> = {
  corrode: [
    { offenseBp: 0, detonateOffenseBp: 800, selfHpCostDeltaBp: 0, breakWeaknessEnemyStacks: 0 },
    { offenseBp: 400, detonateOffenseBp: 1500, selfHpCostDeltaBp: 0, breakWeaknessEnemyStacks: 0 },
  ],
  ember: [
    { offenseBp: 600, detonateOffenseBp: 0, selfHpCostDeltaBp: -1500, breakWeaknessEnemyStacks: 0 },
    { offenseBp: 1200, detonateOffenseBp: 0, selfHpCostDeltaBp: -2500, breakWeaknessEnemyStacks: 0 },
  ],
  echo: [
    EMPTY_SYNERGY_COMBAT_BONUS,
    EMPTY_SYNERGY_COMBAT_BONUS,
  ],
  seal: [
    EMPTY_SYNERGY_COMBAT_BONUS,
    EMPTY_SYNERGY_COMBAT_BONUS,
  ],
  bond: [
    EMPTY_SYNERGY_COMBAT_BONUS,
    EMPTY_SYNERGY_COMBAT_BONUS,
  ],
  breaker: [
    { offenseBp: 400, detonateOffenseBp: 0, selfHpCostDeltaBp: 0, breakWeaknessEnemyStacks: 1 },
    { offenseBp: 900, detonateOffenseBp: 0, selfHpCostDeltaBp: 0, breakWeaknessEnemyStacks: 2 },
  ],
  sustain: [
    EMPTY_SYNERGY_COMBAT_BONUS,
    EMPTY_SYNERGY_COMBAT_BONUS,
  ],
  burst: [
    { offenseBp: 700, detonateOffenseBp: 0, selfHpCostDeltaBp: 0, breakWeaknessEnemyStacks: 0 },
    { offenseBp: 1300, detonateOffenseBp: 500, selfHpCostDeltaBp: 0, breakWeaknessEnemyStacks: 0 },
  ],
};
const SPECIES_BY_ID: ReadonlyMap<string, SpeciesDef> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp]),
);
const AFFIX_BY_ID = new Map(CONTENT_PACK.affixes.map((affix) => [affix.id, affix]));

const DEFAULT_11_LOADOUT_PATCH = buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS);

export interface NoviceFunnelBenchmarkOptions {
  readonly runs?: number;
  readonly seedStart?: number;
  readonly maxStepsPerRun?: number;
  readonly maxFloors?: number;
  readonly archetypes?: readonly NoviceArchetypeId[];
  readonly starterSpeciesIds?: readonly string[];
}

export interface NormalizedNoviceFunnelOptions {
  readonly runs: number;
  readonly seedStart: number;
  readonly maxStepsPerRun: number;
  readonly maxFloors: number;
  readonly archetypes: readonly NoviceArchetypeId[];
  readonly starterSpeciesIds: readonly string[];
}

export interface NoviceRunOptions {
  readonly maxFloors?: number;
  readonly maxStepsPerRun?: number;
  readonly starterSpeciesIds?: readonly string[];
}

export interface NoviceRunResult {
  readonly archetype: NoviceArchetypeId;
  readonly seed: number;
  readonly maxFloors: number;
  readonly cleared: boolean;
  readonly gameover: boolean;
  readonly timedOut: boolean;
  readonly maxFloorReached: number;
  readonly deathFloor: number | null;
  readonly deathCause: string | null;
  readonly killerSpeciesId: string | null;
  readonly stepsTaken: number;
  readonly ticksTaken: number;
  readonly battlesWon: number;
  readonly relicsCollected: number;
  readonly pactsAttempted: number;
  readonly pactsSucceeded: number;
  readonly milestones: Readonly<Record<FunnelMilestoneId, boolean>>;
  readonly finalStateHash: string;
}

export interface KillerSpeciesEntry {
  readonly speciesId: string;
  readonly speciesName: string;
  readonly deaths: number;
  readonly shareOfFloorDeaths: number;
}

export interface FloorDeathSummary {
  readonly floor: number;
  readonly enteredRuns: number;
  readonly deaths: number;
  readonly floorMortalityRate: number;
  readonly cumulativeSurvivalRate: number;
  readonly topKillers: readonly KillerSpeciesEntry[];
}

export interface ArchetypeFunnelMetrics {
  readonly archetype: NoviceArchetypeId;
  readonly label: string;
  readonly runs: number;
  readonly clearCount: number;
  readonly gameoverCount: number;
  readonly timeoutCount: number;
  readonly f1ClearRate: number;
  readonly f2ClearRate: number;
  readonly f3ClearRate: number;
  readonly f5ClearRate: number;
  readonly avgMaxFloor: number;
  readonly avgBattlesWon: number;
  readonly avgSteps: number;
  readonly avgRelics: number;
  readonly avgPactsAttempted: number;
  readonly avgPactsSucceeded: number;
  readonly pactSuccessRate: number;
  readonly deathsByFloor: readonly FloorDeathSummary[];
  readonly milestoneCounts: Readonly<Record<FunnelMilestoneId, number>>;
  readonly milestoneRates: Readonly<Record<FunnelMilestoneId, number>>;
  readonly archetypeStateHash: string;
}

export interface NoviceFunnelBenchmarkReport {
  readonly version: 1;
  readonly runs: number;
  readonly seedStart: number;
  readonly maxFloors: number;
  readonly maxStepsPerRun: number;
  readonly default11Enabled: true;
  readonly starterSpeciesIds: readonly string[];
  readonly archetypes: readonly ArchetypeFunnelMetrics[];
  readonly reportHash: string;
}

export interface ParsedCliArgs {
  readonly options: NoviceFunnelBenchmarkOptions;
  readonly json: boolean;
  readonly help: boolean;
  readonly unknownFlags: readonly string[];
}

interface BfsScratch {
  dist: Int32Array;
  firstDir: Int8Array;
  queue: Int32Array;
  blockedStamp: Int32Array;
  stampCounter: number;
  valid: boolean;
}

export interface SkillCandidate {
  readonly skillIndex: number;
  readonly skillId: string;
  readonly targetIndex: number;
  readonly targetUid: string;
  readonly estDamage: number;
  readonly estHpDamage: number;
  readonly primaryEstDamage: number;
  readonly primaryEstHpDamage: number;
  readonly primaryBreaksShield: boolean;
  readonly primaryIsLethal: boolean;
  readonly killCount: number;
  readonly weaknessGain: number;
  readonly statusSetupScore: number;
  readonly breaksShield: boolean;
  readonly isLethal: boolean;
  readonly isNonDamage: boolean;
  readonly isSupportSkill: boolean;
  readonly isHealSkill: boolean;
  readonly isAllyAll: boolean;
  readonly isDetonateSkill: boolean;
  readonly relation: WuXingRelation;
}

export interface BattleSwitchTrackingState {
  readonly switchedInCurrentBattle: boolean;
  readonly switchedForPactInBattle: boolean;
  readonly lastStalemateSwitchTurn: number;
}

interface BattleDecision {
  readonly input: SimInput;
  readonly isManualSwitch: boolean;
  readonly didPactSwitch: boolean;
  readonly didStalemateSwitch: boolean;
}

export function fnv1aHash(text: string): string {
  let safeText = '';
  if (typeof text === 'string') {
    safeText = text;
  } else if (text != null) {
    try {
      safeText = String(text);
    } catch {
      safeText = '';
    }
  }
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < safeText.length; i += 1) {
    hash ^= safeText.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function roundMetric(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function safeDiv(numerator: number, denominator: number): number {
  return denominator > 0 ? roundMetric(numerator / denominator) : 0;
}

function cmpCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isNoviceArchetypeId(value: unknown): value is NoviceArchetypeId {
  return (
    value === 'blind_j' ||
    value === 'explorer_no_pact' ||
    value === 'guided_pact_and_switch'
  );
}

function normalizeArchetypeId(value: unknown): NoviceArchetypeId {
  return isNoviceArchetypeId(value) ? value : 'blind_j';
}

function getArchetypeLabel(archetype: NoviceArchetypeId): string {
  return isNoviceArchetypeId(archetype) &&
    Object.prototype.hasOwnProperty.call(ARCHETYPE_LABELS, archetype)
    ? ARCHETYPE_LABELS[archetype]
    : ARCHETYPE_LABELS.blind_j;
}

export function normalizeBenchmarkOptions(
  options?: NoviceFunnelBenchmarkOptions,
): NormalizedNoviceFunnelOptions {
  let runs: number;
  if (options?.runs === undefined) {
    runs = DEFAULT_RUNS;
  } else if (typeof options.runs !== 'number' || !Number.isFinite(options.runs)) {
    runs = 0;
  } else {
    runs = Math.max(0, Math.min(MAX_BOUNDED_RUNS, Math.floor(options.runs)));
  }

  let seedStart: number;
  if (
    options?.seedStart === undefined ||
    typeof options.seedStart !== 'number' ||
    !Number.isFinite(options.seedStart)
  ) {
    seedStart = DEFAULT_SEED_START;
  } else {
    const truncated = Math.trunc(options.seedStart);
    seedStart = truncated < 0 ? 0 : truncated >>> 0;
  }

  let maxStepsPerRun: number;
  if (
    options?.maxStepsPerRun === undefined ||
    typeof options.maxStepsPerRun !== 'number' ||
    !Number.isFinite(options.maxStepsPerRun)
  ) {
    maxStepsPerRun = DEFAULT_MAX_STEPS_PER_RUN;
  } else {
    maxStepsPerRun = Math.max(
      1,
      Math.min(MAX_BOUNDED_STEPS_PER_RUN, Math.floor(options.maxStepsPerRun)),
    );
  }

  let maxFloors: number;
  if (
    options?.maxFloors === undefined ||
    typeof options.maxFloors !== 'number' ||
    !Number.isFinite(options.maxFloors)
  ) {
    maxFloors = DEFAULT_MAX_FLOORS;
  } else {
    maxFloors = Math.max(1, Math.min(MAX_BOUNDED_FLOORS, Math.floor(options.maxFloors)));
  }

  const archetypes: NoviceArchetypeId[] = [];
  if (Array.isArray(options?.archetypes)) {
    for (const raw of options.archetypes) {
      if (typeof raw === 'string' && isNoviceArchetypeId(raw) && !archetypes.includes(raw)) {
        archetypes.push(raw);
      }
    }
  }
  const normalizedArchetypes: readonly NoviceArchetypeId[] =
    archetypes.length > 0 ? archetypes : [...NOVICE_ARCHETYPE_IDS];

  const starterSpeciesIds: string[] = [];
  if (Array.isArray(options?.starterSpeciesIds)) {
    for (const rawId of options.starterSpeciesIds) {
      if (typeof rawId !== 'string') {
        continue;
      }
      const trimmed = rawId.trim();
      if (trimmed.length > 0 && SPECIES_BY_ID.has(trimmed) && starterSpeciesIds.length < 3) {
        starterSpeciesIds.push(trimmed);
      }
    }
  }
  const normalizedStarters: readonly string[] =
    starterSpeciesIds.length > 0 ? starterSpeciesIds : [...DEFAULT_STARTER_SPECIES_IDS];

  return {
    runs,
    seedStart,
    maxStepsPerRun,
    maxFloors,
    archetypes: normalizedArchetypes,
    starterSpeciesIds: normalizedStarters,
  };
}

export function createSeedSequence(seedStart: number, runs: number): readonly number[] {
  const safeRuns =
    typeof runs === 'number' && Number.isFinite(runs)
      ? Math.max(0, Math.min(MAX_BOUNDED_RUNS, Math.floor(runs)))
      : 0;
  const safeStart =
    typeof seedStart === 'number' && Number.isFinite(seedStart)
      ? Math.max(0, Math.trunc(seedStart)) >>> 0
      : DEFAULT_SEED_START;
  const seeds: number[] = [];
  for (let i = 0; i < safeRuns; i += 1) {
    seeds.push((safeStart + i) >>> 0);
  }
  return seeds;
}

function getWuXingRelation(attacker: Element, defender: Element): WuXingRelation {
  if (WUXING_ADVANTAGE_TARGET[attacker] === defender) {
    return 'advantage';
  }
  if (WUXING_ADVANTAGE_TARGET[defender] === attacker) {
    return 'disadvantage';
  }
  return 'neutral';
}

function getUnitStatusStacks(unit: CreatureInstance, statusId: string): number {
  if (statusId === 'weakness') {
    return unit.weakness;
  }
  let total = 0;
  for (const st of unit.statuses) {
    if (st.id === statusId) {
      total += st.stacks;
    }
  }
  return total;
}

function resolveTargetIndices(
  opponents: readonly CreatureInstance[],
  skillTarget: SkillTarget,
  rowTarget?: 'front' | 'back',
  preferredTargetIndex?: number,
): readonly number[] {
  if (!Array.isArray(opponents)) {
    return [];
  }
  if (skillTarget === 'enemy_all') {
    const all: number[] = [];
    for (let i = 0; i < opponents.length; i += 1) {
      const opp = opponents[i];
      if (opp != null && opp.hp > 0) {
        all.push(i);
      }
    }
    return all;
  }
  if (rowTarget === 'back') {
    const backIdx = opponents.findIndex((opp) => opp != null && opp.hp > 0 && opp.row === 'back');
    if (backIdx !== -1) {
      return [backIdx];
    }
  } else if (rowTarget === 'front') {
    const frontIdx = opponents.findIndex((opp) => opp != null && opp.hp > 0 && opp.row === 'front');
    if (frontIdx !== -1) {
      return [frontIdx];
    }
  } else if (
    preferredTargetIndex !== undefined &&
    preferredTargetIndex >= 0 &&
    preferredTargetIndex < opponents.length
  ) {
    const preferred = opponents[preferredTargetIndex];
    if (preferred != null && preferred.hp > 0) {
      return [preferredTargetIndex];
    }
  }
  const firstLiving = opponents.findIndex((opp) => opp != null && opp.hp > 0);
  return firstLiving !== -1 ? [firstLiving] : [];
}

function matchesTriggerScope(
  trig: TriggeredEffect,
  attackerClan: CreatureInstance['clan'],
  skillElement: Element,
  onceKey: string,
  triggeredOnceKeys: ReadonlySet<string> | undefined,
): boolean {
  if (trig.clanFilter !== undefined && trig.clanFilter !== attackerClan) {
    return false;
  }
  if (trig.elementFilter !== undefined && trig.elementFilter !== skillElement) {
    return false;
  }
  if (trig.oncePerBattle === true && triggeredOnceKeys?.has(onceKey) === true) {
    return false;
  }
  return true;
}

export function resolveRowWeightBp(
  defenderRow: 'front' | 'back',
  skillTarget: SkillTarget,
  rowTarget: 'front' | 'back' | undefined,
  hasLivingFront: boolean,
): number {
  if (defenderRow === 'front' || rowTarget === 'back' || !hasLivingFront) {
    return 10000;
  }
  return skillTarget === 'enemy_all' ? 8500 : 6000;
}

function evaluateActiveRelicSynergyBonuses(
  state: RunState | null | undefined,
): RelicSynergyCombatBonus {
  if (
    state == null ||
    state.relicSynergyMode !== true ||
    !Array.isArray(state.relics) ||
    state.relics.length < 2
  ) {
    return EMPTY_SYNERGY_COMBAT_BONUS;
  }
  const counts: Record<RelicSynergyTag, number> = {
    corrode: 0,
    ember: 0,
    echo: 0,
    seal: 0,
    bond: 0,
    breaker: 0,
    sustain: 0,
    burst: 0,
  };
  const seenRelicIds = new Set<string>();
  for (const inst of state.relics) {
    if (
      inst == null ||
      inst.active !== true ||
      typeof inst.id !== 'string' ||
      inst.id.length === 0 ||
      seenRelicIds.has(inst.id)
    ) {
      continue;
    }
    seenRelicIds.add(inst.id);
    const tags = RELIC_SYNERGY_TAGS_BY_ID.get(inst.id);
    if (tags === undefined || tags.length === 0) {
      continue;
    }
    for (const tag of tags) {
      counts[tag] += 1;
    }
  }

  let offenseBp = 0;
  let detonateOffenseBp = 0;
  let selfHpCostDeltaBp = 0;
  let breakWeaknessEnemyStacks = 0;
  for (const tag of RELIC_SYNERGY_TAGS) {
    const count = counts[tag];
    if (count < 2) {
      continue;
    }
    const tierBonus = RELIC_SYNERGY_TIER_BONUSES[tag][count >= 3 ? 1 : 0];
    offenseBp += tierBonus.offenseBp;
    detonateOffenseBp += tierBonus.detonateOffenseBp;
    selfHpCostDeltaBp += tierBonus.selfHpCostDeltaBp;
    breakWeaknessEnemyStacks += tierBonus.breakWeaknessEnemyStacks;
  }

  return {
    offenseBp: Math.max(-7500, Math.min(20000, offenseBp)),
    detonateOffenseBp: Math.max(-7500, Math.min(20000, detonateOffenseBp)),
    selfHpCostDeltaBp: Math.max(-7500, Math.min(10000, selfHpCostDeltaBp)),
    breakWeaknessEnemyStacks: Math.max(0, Math.min(10, breakWeaknessEnemyStacks)),
  };
}

export function resolveAttackerModifiers(
  state: RunState,
  actor: CreatureInstance,
  skillElement: Element,
  triggeredOnceKeys: ReadonlySet<string> | undefined,
  precomputedSynergy?: RelicSynergyCombatBonus,
): {
  readonly offenseBp: number;
  readonly detonateOffenseBp: number;
  readonly selfHpCostDeltaBp: number;
  readonly breakWeaknessBonus: number;
  readonly weaknessStatusBonus: number;
  readonly onceWeaknessStatusBonus: number;
} {
  let offenseDeltaBp = 0;
  let detonateOffenseDeltaBp = 0;
  let selfHpCostDeltaBp = 0;
  let breakWeaknessBonus = 0;
  let weaknessStatusBonus = 0;
  let onceWeaknessStatusBonus = 0;

  if (actor == null) {
    return {
      offenseBp: BP_UNIT,
      detonateOffenseBp: BP_UNIT,
      selfHpCostDeltaBp: 0,
      breakWeaknessBonus: 0,
      weaknessStatusBonus: 0,
      onceWeaknessStatusBonus: 0,
    };
  }

  let hasActiveRelic = false;
  if (state != null && Array.isArray(state.relics)) {
    for (const inst of state.relics) {
      if (inst == null || inst.active !== true) {
        continue;
      }
      hasActiveRelic = true;
      const effects = RELIC_EFFECTS_BY_ID.get(inst.id);
      if (effects === undefined) {
        continue;
      }
      for (let idx = 0; idx < effects.length; idx += 1) {
        const trig = effects[idx];
        if (trig === undefined) {
          continue;
        }
        const onceKey = `relic:${inst.id}:${String(idx)}`;
        if (
          trig.hook === 'on_break' &&
          trig.op.op === 'apply_weakness' &&
          trig.op.target === 'enemy' &&
          matchesTriggerScope(trig, actor.clan, skillElement, onceKey, triggeredOnceKeys)
        ) {
          breakWeaknessBonus += Math.max(0, Math.floor(trig.op.stacks));
          continue;
        }
        if (
          trig.hook !== 'on_hit' ||
          !matchesTriggerScope(trig, actor.clan, skillElement, onceKey, triggeredOnceKeys)
        ) {
          continue;
        }
        if (
          trig.triggerStatusId === 'weakness' &&
          ((trig.op.op === 'apply_weakness' && trig.op.target === 'enemy') ||
            (trig.op.op === 'apply_status' &&
              trig.op.statusId === 'weakness' &&
              trig.op.target === 'enemy'))
        ) {
          const stacks = Math.max(0, Math.floor(trig.op.stacks));
          if (trig.oncePerBattle === true) {
            onceWeaknessStatusBonus += stacks;
          } else {
            weaknessStatusBonus += stacks;
          }
        } else if (trig.op.op === 'add_damage_bp') {
          offenseDeltaBp += trig.op.value;
          const isGlobalPenalty =
            trig.op.value < 0 &&
            trig.clanFilter === undefined &&
            trig.elementFilter === undefined;
          if (!isGlobalPenalty) {
            detonateOffenseDeltaBp += trig.op.value;
          }
        } else if (trig.op.op === 'modify_self_hp_cost_bp') {
          selfHpCostDeltaBp += trig.op.value;
        }
      }
    }
  }

  if (hasActiveRelic && state != null && state.relicSynergyMode === true) {
    const synergy = precomputedSynergy ?? evaluateActiveRelicSynergyBonuses(state);
    offenseDeltaBp += synergy.offenseBp;
    detonateOffenseDeltaBp += synergy.detonateOffenseBp;
    selfHpCostDeltaBp += synergy.selfHpCostDeltaBp;
    breakWeaknessBonus += synergy.breakWeaknessEnemyStacks;
  }

  if (Array.isArray(actor.affixes)) {
    for (const affixId of actor.affixes) {
      const affixDef = AFFIX_BY_ID.get(affixId);
      if (affixDef === undefined || affixDef.effects === undefined) {
        continue;
      }
      for (let idx = 0; idx < affixDef.effects.length; idx += 1) {
        const trig = affixDef.effects[idx];
        if (trig === undefined) {
          continue;
        }
        const onceKey = `${actor.uid}:affix:${affixId}:${String(idx)}`;
        if (
          trig.hook === 'on_hit' &&
          trig.triggerStatusId === 'weakness' &&
          ((trig.op.op === 'apply_weakness' && trig.op.target === 'enemy') ||
            (trig.op.op === 'apply_status' &&
              trig.op.statusId === 'weakness' &&
              trig.op.target === 'enemy')) &&
          matchesTriggerScope(trig, actor.clan, skillElement, onceKey, triggeredOnceKeys)
        ) {
          const stacks = Math.max(0, Math.floor(trig.op.stacks));
          if (trig.oncePerBattle === true) {
            onceWeaknessStatusBonus += stacks;
          } else {
            weaknessStatusBonus += stacks;
          }
        }
      }
    }
  }

  return {
    offenseBp: Math.max(2500, Math.min(30000, BP_UNIT + offenseDeltaBp)),
    detonateOffenseBp: Math.max(2500, Math.min(30000, BP_UNIT + detonateOffenseDeltaBp)),
    selfHpCostDeltaBp: Math.max(-7500, Math.min(10000, selfHpCostDeltaBp)),
    breakWeaknessBonus: Math.max(0, Math.min(10, breakWeaknessBonus)),
    weaknessStatusBonus,
    onceWeaknessStatusBonus,
  };
}

function adjustHpCost(baseHpCost: number, selfHpCostDeltaBp: number): number {
  const safeBase = Math.max(1, Math.floor(baseHpCost));
  const safeDelta = Math.max(-7500, Math.min(10000, Math.floor(selfHpCostDeltaBp)));
  if (safeDelta === 0) {
    return safeBase;
  }
  return Math.max(1, Math.floor((safeBase * (BP_UNIT + safeDelta) + 5000) / BP_UNIT));
}

function computeSkillHpCost(
  actor: CreatureInstance,
  skillDef: SkillDef | undefined,
  selfHpCostDeltaBp: number,
): number {
  if (
    actor == null ||
    skillDef == null ||
    skillDef.cost == null ||
    typeof skillDef.cost !== 'object' ||
    skillDef.cost.type !== 'hp_pct' ||
    !Number.isFinite(skillDef.cost.amount) ||
    skillDef.cost.amount <= 0 ||
    !Number.isFinite(actor.maxHp) ||
    actor.maxHp <= 0
  ) {
    return 0;
  }
  const baseHpCostBp = Math.max(0, Math.min(10000, Math.floor(skillDef.cost.amount)));
  if (baseHpCostBp <= 0) {
    return 0;
  }
  const baseHpCost = Math.max(1, Math.floor((Math.floor(actor.maxHp) * baseHpCostBp) / 10000));
  return adjustHpCost(baseHpCost, selfHpCostDeltaBp);
}

function scaleSupportAmount(caster: CreatureInstance, power: number): number {
  const safePower = Math.max(1, Math.floor(power));
  const scaleBp =
    caster.powerScaleBp !== undefined &&
    Number.isFinite(caster.powerScaleBp) &&
    caster.powerScaleBp > 0
      ? Math.max(1, Math.min(100000, Math.floor(caster.powerScaleBp)))
      : BP_UNIT;
  if (scaleBp === BP_UNIT) {
    return safePower;
  }
  return Math.max(1, Math.floor((safePower * scaleBp + 5000) / BP_UNIT));
}

function computeIntegerDamageEstimate(params: {
  readonly attackerAtk: number;
  readonly basePower: number;
  readonly fallbackPower: number;
  readonly powerScaleBp: number;
  readonly attackElement: Element;
  readonly defenderDef: number;
  readonly defenderElement: Element;
  readonly defenderRow: 'front' | 'back';
  readonly rowWeightBp?: number;
  readonly defenderCorrodeStacks: number;
  readonly defenderVulnerableStacks: number;
  readonly attackerWeaknessStacks: number;
  readonly attackerClan: CreatureInstance['clan'];
  readonly skillClan: CreatureInstance['clan'];
  readonly attackerHp: number;
  readonly attackerMaxHp: number;
  readonly attackerEmberStacks: number;
  readonly offenseBp: number;
}): number {
  const safeAtk = Math.max(0, Math.floor(params.attackerAtk));
  const safeBasePower = Math.max(0, Math.floor(params.basePower));
  let rawSkillBp: number;
  if (safeBasePower > 0) {
    const atkCoeffBp =
      safeBasePower >= 16 ? 6500 : Math.floor((safeBasePower * 6500) / 16);
    rawSkillBp = safeBasePower * params.powerScaleBp + safeAtk * atkCoeffBp;
  } else {
    rawSkillBp =
      Math.max(1, Math.floor((safeAtk * Math.max(1, params.fallbackPower)) / 100)) * BP_UNIT;
  }

  const def10 = Math.max(0, Math.floor(params.defenderDef)) * 10;
  const shred10 = Math.min(
    Math.max(0, Math.floor(params.defenderDef)) * 6,
    Math.max(0, Math.floor(params.defenderCorrodeStacks)) * 15,
  );
  const effDef10 = Math.max(MIN_EFFECTIVE_DEF_TENTHS, def10 - shred10);
  let scaled = Math.floor((rawSkillBp * DEF_FACTOR_NUMERATOR) / (DEF_FACTOR_NUMERATOR + effDef10));

  const rel = getWuXingRelation(params.attackElement, params.defenderElement);
  const wuxingBp = rel === 'advantage' ? 13500 : rel === 'disadvantage' ? 7500 : 10000;
  const rowBp =
    params.rowWeightBp !== undefined && Number.isFinite(params.rowWeightBp) && params.rowWeightBp > 0
      ? Math.floor(params.rowWeightBp)
      : params.defenderRow === 'back'
        ? 6000
        : 10000;
  scaled = Math.floor((scaled * wuxingBp) / BP_UNIT);
  scaled = Math.floor((scaled * rowBp) / BP_UNIT);

  if (params.defenderVulnerableStacks > 0) {
    const vulnBp = BP_UNIT + Math.min(4800, params.defenderVulnerableStacks * 1200);
    scaled = Math.floor((scaled * vulnBp) / BP_UNIT);
  }
  if (params.attackerWeaknessStacks > 0) {
    const weakBp = BP_UNIT - Math.min(3500, params.attackerWeaknessStacks * 700);
    scaled = Math.floor((scaled * weakBp) / BP_UNIT);
  }
  if (params.attackerClan === 'ember' || params.skillClan === 'ember') {
    const maxHp = Math.max(1, Math.floor(params.attackerMaxHp));
    const missingHp = Math.max(0, maxHp - Math.max(0, Math.floor(params.attackerHp)));
    const missingHpBp = Math.floor((missingHp * BP_UNIT) / maxHp);
    const emberBp =
      BP_UNIT +
      Math.floor((missingHpBp * 2500) / BP_UNIT) +
      Math.min(5, Math.max(0, Math.floor(params.attackerEmberStacks))) * 600;
    scaled = Math.floor((scaled * emberBp) / BP_UNIT);
  }
  if (params.offenseBp !== BP_UNIT) {
    scaled = Math.floor((scaled * params.offenseBp) / BP_UNIT);
  }
  return Math.max(1, Math.floor((scaled + 5000) / BP_UNIT));
}

export function estimateSkillStrike(
  actor: CreatureInstance,
  target: CreatureInstance,
  skillDef: SkillDef | undefined,
  offenseBp: number,
  detonateOffenseBp: number,
  fallbackPower: number,
  rowWeightBp?: number,
  selfHpCostDeltaBp = 0,
): {
  readonly totalDamage: number;
  readonly hpDamage: number;
  readonly breaksShield: boolean;
  readonly isLethal: boolean;
} {
  const skillElement = skillDef?.element ?? actor.element;
  const skillClan = skillDef?.clan ?? actor.clan;
  const corrodeStacks = getUnitStatusStacks(target, 'corrode');
  const vulnStacks = getUnitStatusStacks(target, 'vulnerable');
  const weakStacks = getUnitStatusStacks(actor, 'weakness');
  const emberStacks = getUnitStatusStacks(actor, 'ember');
  const powerScaleBp =
    actor.powerScaleBp !== undefined && actor.powerScaleBp > 0 ? actor.powerScaleBp : BP_UNIT;

  // Match Default-11 sim execution order: deduct hp_pct self-HP cost BEFORE evaluating Ember missing-HP bonus.
  const hpCost = computeSkillHpCost(actor, skillDef, selfHpCostDeltaBp);
  const effectiveAttackerHp = hpCost > 0 ? Math.max(1, actor.hp - hpCost) : actor.hp;
  const effectiveRowWeightBp =
    rowWeightBp !== undefined && Number.isFinite(rowWeightBp) && rowWeightBp > 0
      ? Math.floor(rowWeightBp)
      : resolveRowWeightBp(
          target.row,
          skillDef?.target ?? 'enemy_active',
          skillDef?.rowTarget,
          true,
        );

  const hasStructuredEffects = skillDef?.effects !== undefined && skillDef.effects.length > 0;
  let simShield = target.shield;
  let simHp = target.hp;
  let totalDamage = 0;
  let totalHpDamage = 0;

  if (hasStructuredEffects && skillDef?.effects !== undefined) {
    for (const eff of skillDef.effects) {
      if (eff.kind === 'strip_shield') {
        if (simShield > 0) {
          const stripAmt =
            eff.power !== undefined && eff.power > 0
              ? scaleSupportAmount(actor, eff.power)
              : simShield;
          const removed = Math.min(simShield, stripAmt);
          simShield -= removed;
          totalDamage += removed;
        }
        continue;
      }
      if (eff.kind === 'detonate_status') {
        if (eff.bonusEffect === 'shield') {
          continue;
        }
        const holder = eff.from === 'self' ? actor : target;
        const stacks = getUnitStatusStacks(holder, eff.statusId);
        if (stacks <= 0) {
          continue;
        }
        const rawDmg = computeIntegerDamageEstimate({
          attackerAtk: actor.atk,
          basePower: stacks * Math.max(1, eff.powerPerStack),
          fallbackPower: 100,
          powerScaleBp,
          attackElement: skillElement,
          defenderDef: target.def,
          defenderElement: target.element,
          defenderRow: target.row,
          rowWeightBp: effectiveRowWeightBp,
          defenderCorrodeStacks: corrodeStacks,
          defenderVulnerableStacks: vulnStacks,
          attackerWeaknessStacks: weakStacks,
          attackerClan: actor.clan,
          skillClan,
          attackerHp: effectiveAttackerHp,
          attackerMaxHp: actor.maxHp,
          attackerEmberStacks: emberStacks,
          offenseBp: detonateOffenseBp,
        });
        totalDamage += rawDmg;
        const absorbed = Math.min(simShield, rawDmg);
        simShield -= absorbed;
        const hpDmg = Math.min(simHp, rawDmg - absorbed);
        simHp -= hpDmg;
        totalHpDamage += hpDmg;
        continue;
      }
      if (eff.kind === 'damage') {
        const hits = Math.max(1, eff.hits ?? 1);
        const pierce = eff.pierceShield === true;
        const rawDmg = computeIntegerDamageEstimate({
          attackerAtk: actor.atk,
          basePower: Math.max(1, eff.power),
          fallbackPower: 100,
          powerScaleBp,
          attackElement: skillElement,
          defenderDef: target.def,
          defenderElement: target.element,
          defenderRow: target.row,
          rowWeightBp: effectiveRowWeightBp,
          defenderCorrodeStacks: corrodeStacks,
          defenderVulnerableStacks: vulnStacks,
          attackerWeaknessStacks: weakStacks,
          attackerClan: actor.clan,
          skillClan,
          attackerHp: effectiveAttackerHp,
          attackerMaxHp: actor.maxHp,
          attackerEmberStacks: emberStacks,
          offenseBp,
        });
        for (let h = 0; h < hits; h += 1) {
          totalDamage += rawDmg;
          if (pierce) {
            const hpDmg = Math.min(simHp, rawDmg);
            simHp -= hpDmg;
            totalHpDamage += hpDmg;
          } else {
            const absorbed = Math.min(simShield, rawDmg);
            simShield -= absorbed;
            const hpDmg = Math.min(simHp, rawDmg - absorbed);
            simHp -= hpDmg;
            totalHpDamage += hpDmg;
          }
        }
      }
    }
  } else {
    const basePower =
      skillDef?.basePower !== undefined && skillDef.basePower > 0 ? skillDef.basePower : 0;
    const rawDmg = computeIntegerDamageEstimate({
      attackerAtk: actor.atk,
      basePower,
      fallbackPower,
      powerScaleBp,
      attackElement: skillElement,
      defenderDef: target.def,
      defenderElement: target.element,
      defenderRow: target.row,
      rowWeightBp: effectiveRowWeightBp,
      defenderCorrodeStacks: corrodeStacks,
      defenderVulnerableStacks: vulnStacks,
      attackerWeaknessStacks: weakStacks,
      attackerClan: actor.clan,
      skillClan,
      attackerHp: effectiveAttackerHp,
      attackerMaxHp: actor.maxHp,
      attackerEmberStacks: emberStacks,
      offenseBp,
    });
    totalDamage = rawDmg;
    const absorbed = Math.min(simShield, rawDmg);
    simShield -= absorbed;
    totalHpDamage = Math.min(simHp, rawDmg - absorbed);
    simHp -= totalHpDamage;
  }

  return {
    totalDamage,
    hpDamage: totalHpDamage,
    breaksShield: target.shield > 0 && simShield === 0,
    isLethal: simHp <= 0,
  };
}

export function buildCastableSkillCandidates(
  state: RunState,
  battle: BattleState,
  actor: CreatureInstance,
  primaryEnemyIndex: number,
  primaryEnemy: CreatureInstance,
  precomputedSynergy?: RelicSynergyCombatBonus,
): readonly SkillCandidate[] {
  const candidates: SkillCandidate[] = [];
  const skillCooldowns = battle.skillCooldowns;
  const hasSkillCooldowns =
    skillCooldowns != null && typeof skillCooldowns === 'object' && !Array.isArray(skillCooldowns);
  const triggeredOnceSet =
    Array.isArray(battle.triggeredOnceKeys) && battle.triggeredOnceKeys.length > 0
      ? new Set(battle.triggeredOnceKeys)
      : undefined;
  const hasLivingFront =
    Array.isArray(battle.enemies) &&
    battle.enemies.some(
      (enemy) => enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0 && enemy.row === 'front',
    );
  const synergy = precomputedSynergy ?? evaluateActiveRelicSynergyBonuses(state);

  if (!Array.isArray(actor.skillIds) || actor.skillIds.length === 0) {
    const mod = resolveAttackerModifiers(
      state,
      actor,
      actor.element,
      triggeredOnceSet,
      synergy,
    );
    const basicRowBp = resolveRowWeightBp(primaryEnemy.row, 'enemy_active', undefined, hasLivingFront);
    const strike = estimateSkillStrike(
      actor,
      primaryEnemy,
      undefined,
      mod.offenseBp,
      mod.detonateOffenseBp,
      DEFAULT_SKILL_POWER,
      basicRowBp,
      mod.selfHpCostDeltaBp,
    );
    candidates.push({
      skillIndex: 0,
      skillId: 'basic',
      targetIndex: primaryEnemyIndex,
      targetUid: primaryEnemy.uid,
      estDamage: strike.totalDamage,
      estHpDamage: strike.hpDamage,
      primaryEstDamage: strike.totalDamage,
      primaryEstHpDamage: strike.hpDamage,
      primaryBreaksShield: strike.breaksShield,
      primaryIsLethal: strike.isLethal,
      killCount: strike.isLethal ? 1 : 0,
      weaknessGain: 0,
      statusSetupScore: 0,
      breaksShield: strike.breaksShield,
      isLethal: strike.isLethal,
      isNonDamage: false,
      isSupportSkill: false,
      isHealSkill: false,
      isAllyAll: false,
      isDetonateSkill: false,
      relation: getWuXingRelation(actor.element, primaryEnemy.element),
    });
    return candidates;
  }

  let passiveBreakWeakness = 0;
  for (const pid of actor.skillIds) {
    const pDef = SKILL_BY_ID.get(pid);
    if (pDef?.trigger !== 'on_break' || pDef.effects === undefined) {
      continue;
    }
    for (const peff of pDef.effects) {
      if (
        peff.kind === 'apply_status' &&
        peff.statusId === 'weakness' &&
        peff.target !== 'self' &&
        peff.target !== 'ally_all'
      ) {
        passiveBreakWeakness += Math.max(0, Math.floor(peff.stacks));
      }
    }
  }

  type AttackerModifiers = ReturnType<typeof resolveAttackerModifiers>;
  let cachedElem0: Element | undefined;
  let cachedMod0: AttackerModifiers | undefined;
  let cachedElem1: Element | undefined;
  let cachedMod1: AttackerModifiers | undefined;
  let cachedElem2: Element | undefined;
  let cachedMod2: AttackerModifiers | undefined;

  for (let idx = 0; idx < actor.skillIds.length; idx += 1) {
    const skillId = actor.skillIds[idx];
    if (skillId === undefined) {
      continue;
    }
    const skillDef = SKILL_BY_ID.get(skillId);
    const element = skillDef?.element ?? actor.element;
    let attackerMod: AttackerModifiers;
    if (element === cachedElem0 && cachedMod0 !== undefined) {
      attackerMod = cachedMod0;
    } else if (element === cachedElem1 && cachedMod1 !== undefined) {
      attackerMod = cachedMod1;
    } else if (element === cachedElem2 && cachedMod2 !== undefined) {
      attackerMod = cachedMod2;
    } else {
      attackerMod = resolveAttackerModifiers(
        state,
        actor,
        element,
        triggeredOnceSet,
        synergy,
      );
      if (cachedElem0 === undefined) {
        cachedElem0 = element;
        cachedMod0 = attackerMod;
      } else if (cachedElem1 === undefined) {
        cachedElem1 = element;
        cachedMod1 = attackerMod;
      } else if (cachedElem2 === undefined) {
        cachedElem2 = element;
        cachedMod2 = attackerMod;
      }
    }

    const targetIndices =
      skillDef !== undefined
        ? resolveTargetIndices(battle.enemies, skillDef.target, skillDef.rowTarget, primaryEnemyIndex)
        : [primaryEnemyIndex];
    const resolvedTargetIdx =
      skillDef?.target === 'enemy_all' && targetIndices.includes(primaryEnemyIndex)
        ? primaryEnemyIndex
        : (targetIndices[0] ?? primaryEnemyIndex);
    const resolvedTarget = battle.enemies[resolvedTargetIdx] ?? primaryEnemy;

    if (skillDef !== undefined) {
      if (skillDef.trigger !== 'active') {
        continue;
      }
      const cdKey = `${actor.uid}:${skillId}`;
      const rawCd =
        hasSkillCooldowns &&
        skillCooldowns != null &&
        typeof skillCooldowns === 'object' &&
        Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)
          ? skillCooldowns[cdKey]
          : 0;
      const cdRemaining = typeof rawCd === 'number' && Number.isFinite(rawCd) ? rawCd : 0;
      if (cdRemaining > 0) {
        continue;
      }
      if (skillDef.cost != null && typeof skillDef.cost === 'object') {
        if (skillDef.cost.type === 'charge' && actor.charge < skillDef.cost.amount) {
          continue;
        }
        if (skillDef.cost.type === 'stacks' && skillDef.cost.amount > 0) {
          if (skillDef.cost.from !== undefined && skillDef.cost.statusId !== undefined) {
            const holder = skillDef.cost.from === 'self' ? actor : resolvedTarget;
            const stacks = getUnitStatusStacks(holder, skillDef.cost.statusId);
            if (stacks < skillDef.cost.amount) {
              continue;
            }
          } else if (actor.charge < skillDef.cost.amount) {
            continue;
          }
        }
        if (skillDef.cost.type === 'hp_pct' && skillDef.cost.amount > 0) {
          const hpCost = computeSkillHpCost(actor, skillDef, attackerMod.selfHpCostDeltaBp);
          if (hpCost > 0 && actor.hp <= hpCost) {
            continue;
          }
        }
      }
    }

    const isNonDamage =
      skillDef !== undefined &&
      (skillDef.effect === 'shield' ||
        skillDef.effect === 'heal' ||
        skillDef.effect === 'apply_weakness' ||
        skillDef.effect === 'apply_status');
    const power =
      skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power > 0
        ? Math.floor(skillDef.power)
        : DEFAULT_SKILL_POWER;

    let skillWeakness = 0;
    let isDetonateSkill = false;
    if (skillDef?.effects !== undefined && skillDef.effects.length > 0) {
      for (const eff of skillDef.effects) {
        if (
          eff.kind === 'apply_status' &&
          eff.statusId === 'weakness' &&
          eff.target !== 'self' &&
          eff.target !== 'ally_all'
        ) {
          skillWeakness += Math.max(0, Math.floor(eff.stacks));
        } else if (eff.kind === 'detonate_status') {
          isDetonateSkill = true;
          if (eff.bonusEffect === 'weakness') {
            const holder = eff.from === 'self' ? actor : resolvedTarget;
            skillWeakness += Math.min(3, Math.max(0, getUnitStatusStacks(holder, eff.statusId)));
          }
        }
      }
    } else if (
      skillDef?.weaknessStacks !== undefined &&
      Number.isFinite(skillDef.weaknessStacks) &&
      skillDef.weaknessStacks > 0
    ) {
      skillWeakness = Math.floor(skillDef.weaknessStacks);
    } else if (skillDef?.effect === 'apply_weakness') {
      skillWeakness = 1;
    }

    let estDamage = 0;
    let estHpDamage = 0;
    let primaryEstDamage = 0;
    let primaryEstHpDamage = 0;
    let primaryBreaksShield = false;
    let primaryIsLethal = false;
    let breaksShield = false;
    let killCount = 0;
    if (!isNonDamage) {
      const skillTargetKind: SkillTarget = skillDef?.target ?? 'enemy_active';
      const strikeIndices =
        skillTargetKind === 'enemy_all' ? targetIndices : [resolvedTargetIdx];
      for (const tIdx of strikeIndices) {
        const strikeTarget = battle.enemies[tIdx];
        if (strikeTarget == null || strikeTarget.hp <= 0) {
          continue;
        }
        const rowBp = resolveRowWeightBp(
          strikeTarget.row,
          skillTargetKind,
          skillDef?.rowTarget,
          hasLivingFront,
        );
        const strike = estimateSkillStrike(
          actor,
          strikeTarget,
          skillDef,
          attackerMod.offenseBp,
          attackerMod.detonateOffenseBp,
          power,
          rowBp,
          attackerMod.selfHpCostDeltaBp,
        );
        estDamage += strike.totalDamage;
        estHpDamage += strike.hpDamage;
        if (strike.breaksShield) {
          breaksShield = true;
        }
        if (strike.isLethal) {
          killCount += 1;
        }
        if (tIdx === resolvedTargetIdx) {
          primaryEstDamage = strike.totalDamage;
          primaryEstHpDamage = strike.hpDamage;
          primaryBreaksShield = strike.breaksShield;
          primaryIsLethal = strike.isLethal;
        }
      }
    }
    const isLethal = killCount > 0;

    const explicitWeakness =
      skillWeakness + (skillWeakness > 0 ? attackerMod.weaknessStatusBonus : 0);
    const breakWeakness = primaryBreaksShield
      ? attackerMod.breakWeaknessBonus +
        passiveBreakWeakness +
        (passiveBreakWeakness > 0 ? attackerMod.weaknessStatusBonus : 0)
      : 0;
    const onceWeakness =
      skillWeakness > 0 || (primaryBreaksShield && passiveBreakWeakness > 0)
        ? attackerMod.onceWeaknessStatusBonus
        : 0;
    const rawWeakness = explicitWeakness + breakWeakness + onceWeakness;
    const weaknessGain = primaryIsLethal
      ? 0
      : Math.min(Math.max(0, MAX_WEAKNESS_STACKS - resolvedTarget.weakness), rawWeakness);

    const isHealSkill =
      skillDef !== undefined &&
      (skillDef.effect === 'heal' ||
        (skillDef.effects?.some((eff) => eff.kind === 'heal') ?? false));
    const hasDamageEffect =
      skillDef !== undefined &&
      (skillDef.effect === 'damage' ||
        skillDef.effect === 'strip_shield' ||
        (skillDef.effects?.some(
          (eff) =>
            eff.kind === 'damage' || eff.kind === 'detonate_status' || eff.kind === 'strip_shield',
        ) ??
          false));
    const isSupportSkill =
      skillDef !== undefined &&
      skillDef.trigger === 'active' &&
      (skillDef.effect === 'shield' ||
        skillDef.effect === 'heal' ||
        (isHealSkill && !hasDamageEffect));

    let statusSetupScore = 0;
    if (skillDef?.effects !== undefined) {
      for (const eff of skillDef.effects) {
        if (eff.kind === 'apply_status') {
          const stacks = Math.max(0, Math.floor(eff.stacks));
          if (eff.statusId === 'corrode' || eff.statusId === 'vulnerable') {
            statusSetupScore += stacks * 160;
          } else if (eff.statusId === 'charge_lock') {
            statusSetupScore += stacks * 180;
          } else if (eff.statusId === 'seal' || eff.statusId === 'echo' || eff.statusId === 'ember') {
            statusSetupScore += stacks * 110;
          }
        }
      }
    }

    candidates.push({
      skillIndex: idx,
      skillId,
      targetIndex: resolvedTargetIdx,
      targetUid: resolvedTarget.uid,
      estDamage,
      estHpDamage,
      primaryEstDamage,
      primaryEstHpDamage,
      primaryBreaksShield,
      primaryIsLethal,
      killCount,
      weaknessGain,
      statusSetupScore,
      breaksShield,
      isLethal,
      isNonDamage,
      isSupportSkill,
      isHealSkill,
      isAllyAll: skillDef?.target === 'ally_all',
      isDetonateSkill,
      relation: getWuXingRelation(element, resolvedTarget.element),
    });
  }

  return candidates;
}

function createBfsScratch(initialCells: number): BfsScratch {
  const safeCells =
    typeof initialCells === 'number' && Number.isFinite(initialCells)
      ? Math.max(1, Math.min(MAX_BFS_CELLS, Math.floor(initialCells)))
      : 1;
  return {
    dist: new Int32Array(safeCells),
    firstDir: new Int8Array(safeCells),
    queue: new Int32Array(safeCells),
    blockedStamp: new Int32Array(safeCells),
    stampCounter: 0,
    valid: false,
  };
}

function runBfsFromPlayer(
  floor: DungeonFloor,
  scratch: BfsScratch,
  avoidEncounters = false,
  avoidTraps = false,
): boolean {
  scratch.valid = false;
  if (floor == null || typeof floor !== 'object') {
    return false;
  }
  const width =
    typeof floor.width === 'number' && Number.isFinite(floor.width) ? Math.floor(floor.width) : 0;
  const height =
    typeof floor.height === 'number' && Number.isFinite(floor.height) ? Math.floor(floor.height) : 0;
  if (width <= 0 || height <= 0) {
    return false;
  }
  const total = width * height;
  if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_BFS_CELLS) {
    return false;
  }
  if (!Array.isArray(floor.tiles) || floor.playerPos == null || typeof floor.playerPos !== 'object') {
    return false;
  }
  if (scratch.dist.length < total) {
    scratch.dist = new Int32Array(total);
    scratch.firstDir = new Int8Array(total);
    scratch.queue = new Int32Array(total);
    scratch.blockedStamp = new Int32Array(total);
    scratch.stampCounter = 0;
  }

  const dist = scratch.dist;
  const firstDir = scratch.firstDir;
  const queue = scratch.queue;
  dist.fill(-1, 0, total);
  firstDir.fill(-1, 0, total);

  const startX =
    typeof floor.playerPos.x === 'number' && Number.isFinite(floor.playerPos.x)
      ? Math.floor(floor.playerPos.x)
      : -1;
  const startY =
    typeof floor.playerPos.y === 'number' && Number.isFinite(floor.playerPos.y)
      ? Math.floor(floor.playerPos.y)
      : -1;
  if (startX < 0 || startX >= width || startY < 0 || startY >= height) {
    return false;
  }
  const startIdx = startY * width + startX;
  if (floor.tiles[startIdx] === undefined || floor.tiles[startIdx] === 'wall') {
    return false;
  }

  let activeBlockedStamp = 0;
  if (avoidEncounters || avoidTraps) {
    if (scratch.stampCounter >= 0x7fffffff) {
      scratch.blockedStamp.fill(0);
      scratch.stampCounter = 0;
    }
    scratch.stampCounter += 1;
    activeBlockedStamp = scratch.stampCounter;
    const blockedStamp = scratch.blockedStamp;

    if (avoidEncounters && Array.isArray(floor.encounters)) {
      for (const enc of floor.encounters) {
        if (enc == null || enc.resolved || enc.pos == null) {
          continue;
        }
        const ex = enc.pos.x;
        const ey = enc.pos.y;
        if (
          !Number.isInteger(ex) ||
          !Number.isInteger(ey) ||
          ex < 0 ||
          ex >= width ||
          ey < 0 ||
          ey >= height
        ) {
          continue;
        }
        const idx = ey * width + ex;
        if (idx !== startIdx) {
          blockedStamp[idx] = activeBlockedStamp;
        }
      }
    }
    if (avoidTraps && Array.isArray(floor.traps)) {
      for (const trap of floor.traps) {
        if (trap == null || trap.triggered || trap.disarmed || trap.pos == null) {
          continue;
        }
        const tx = trap.pos.x;
        const ty = trap.pos.y;
        if (
          !Number.isInteger(tx) ||
          !Number.isInteger(ty) ||
          tx < 0 ||
          tx >= width ||
          ty < 0 ||
          ty >= height
        ) {
          continue;
        }
        const idx = ty * width + tx;
        if (idx !== startIdx) {
          blockedStamp[idx] = activeBlockedStamp;
        }
      }
    }
  }

  const blockedStamp = scratch.blockedStamp;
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
      if (activeBlockedStamp !== 0 && blockedStamp[nIdx] === activeBlockedStamp) {
        continue;
      }
      dist[nIdx] = curDist + 1;
      firstDir[nIdx] = curFirstDir === -1 ? d : curFirstDir;
      queue[tail] = nIdx;
      tail += 1;
    }
  }
  scratch.valid = true;
  return true;
}

function getBfsDistance(floor: DungeonFloor, scratch: BfsScratch, pos: Point): number {
  if (
    !scratch.valid ||
    floor == null ||
    pos == null ||
    !Number.isInteger(floor.width) ||
    !Number.isInteger(floor.height) ||
    floor.width <= 0 ||
    floor.height <= 0 ||
    floor.width * floor.height > MAX_BFS_CELLS ||
    !Number.isInteger(pos.x) ||
    !Number.isInteger(pos.y) ||
    pos.x < 0 ||
    pos.x >= floor.width ||
    pos.y < 0 ||
    pos.y >= floor.height
  ) {
    return -1;
  }
  const idx = pos.y * floor.width + pos.x;
  if (idx < 0 || idx >= scratch.dist.length) {
    return -1;
  }
  return scratch.dist[idx] ?? -1;
}

function getBfsFirstDirection(
  floor: DungeonFloor,
  scratch: BfsScratch,
  pos: Point,
): Direction | null {
  if (
    !scratch.valid ||
    floor == null ||
    pos == null ||
    !Number.isInteger(floor.width) ||
    !Number.isInteger(floor.height) ||
    floor.width <= 0 ||
    floor.height <= 0 ||
    floor.width * floor.height > MAX_BFS_CELLS ||
    !Number.isInteger(pos.x) ||
    !Number.isInteger(pos.y) ||
    pos.x < 0 ||
    pos.x >= floor.width ||
    pos.y < 0 ||
    pos.y >= floor.height
  ) {
    return null;
  }
  const idx = pos.y * floor.width + pos.x;
  if (idx < 0 || idx >= scratch.firstDir.length) {
    return null;
  }
  const dirCode = scratch.firstDir[idx] ?? -1;
  if (dirCode < 0 || dirCode >= DIRECTIONS.length) {
    return null;
  }
  return DIRECTIONS[dirCode] ?? null;
}

function findNearestNode<T extends { readonly id: string; readonly pos: Point }>(
  floor: DungeonFloor,
  scratch: BfsScratch,
  nodes: readonly T[] | undefined,
  predicate: (node: T) => boolean,
): { readonly node: T; readonly distance: number } | null {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return null;
  }
  let best: T | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const node of nodes) {
    if (node == null || node.pos == null || !predicate(node)) {
      continue;
    }
    const d = getBfsDistance(floor, scratch, node.pos);
    if (d <= 0) {
      continue;
    }
    if (d < bestDist || (d === bestDist && best !== null && node.id < best.id)) {
      bestDist = d;
      best = node;
    }
  }
  return best !== null ? { node: best, distance: bestDist } : null;
}

function computePartyAverageHpRatio(state: RunState): number {
  const members = state?.party?.members;
  if (!Array.isArray(members)) {
    return 0;
  }
  let sum = 0;
  let count = 0;
  for (const m of members) {
    if (m != null && m.maxHp > 0) {
      sum += Math.max(0, m.hp) / m.maxHp;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

function hasAnyFaintedMember(state: RunState): boolean {
  const members = state?.party?.members;
  if (!Array.isArray(members)) {
    return false;
  }
  return members.some((m) => m != null && m.hp <= 0);
}

function partyNeedsRecovery(state: RunState, thresholdPct = 80): boolean {
  const members = state?.party?.members;
  if (!Array.isArray(members)) {
    return false;
  }
  return members.some(
    (m) => m != null && (m.hp <= 0 || (m.maxHp > 0 && m.hp * 100 < m.maxHp * thresholdPct)),
  );
}

function scoreOfferedRelic(relicId: string, state: RunState, preferPact: boolean): number {
  const def = RELIC_BY_ID.get(relicId);
  if (def === undefined) {
    return 0;
  }
  let score =
    def.rarity === 'rare' ? 300 : def.rarity === 'uncommon' ? 200 : 120;
  if (def.category === 'combat') {
    score += 180;
  } else if (preferPact && def.category === 'pact') {
    score += 120;
  } else {
    score += 90;
  }
  const ownedTags = new Set<string>();
  if (Array.isArray(state?.relics)) {
    for (const owned of state.relics) {
      if (owned == null || owned.active !== true) {
        continue;
      }
      const ownedDef = RELIC_BY_ID.get(owned.id);
      if (ownedDef !== undefined) {
        for (const tag of ownedDef.synergyTags) {
          ownedTags.add(tag);
        }
      }
    }
  }
  for (const tag of def.synergyTags) {
    if (ownedTags.has(tag)) {
      score += 170;
    }
  }
  for (const eff of def.effects) {
    if (eff.op.op === 'add_damage_bp' && eff.op.value > 0) {
      score += 150;
    }
    if (eff.op.op === 'add_shield' || eff.op.op === 'reduce_damage_taken_bp') {
      score += 160;
    }
    if (eff.op.op === 'heal_hp_bp' && eff.op.value > 0) {
      score += 130;
    }
    if (eff.op.op === 'apply_weakness' && eff.op.target === 'enemy') {
      score += 180;
    }
    if (eff.op.op === 'modify_pact_bp' && eff.op.value > 0 && preferPact && state.stats?.pactsSucceeded === 0) {
      score += 100;
    }
  }
  if (def.downside !== undefined) {
    if (def.downside.op.op === 'drain_hp_bp' || def.downside.op.op === 'modify_max_hp_bp') {
      score -= 120;
    } else if (def.downside.op.op === 'add_damage_bp' && def.downside.op.value < 0) {
      score -= 100;
    }
  }
  return score;
}

function chooseBestRelicOptionIndex(
  relicIds: readonly string[],
  state: RunState,
  preferPact: boolean,
): number {
  if (relicIds.length === 0) {
    return -1;
  }
  let bestIdx = 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < relicIds.length; i += 1) {
    const id = relicIds[i];
    if (id === undefined) {
      continue;
    }
    const score = scoreOfferedRelic(id, state, preferPact);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function choosePendingPromptInput(
  state: RunState,
  archetype: NoviceArchetypeId,
): SimInput | null {
  if (state.pendingBattleReward !== undefined && state.pendingBattleReward !== null) {
    const ids = Array.isArray(state.pendingBattleReward.relicIds)
      ? state.pendingBattleReward.relicIds
      : [];
    if (ids.length === 0) {
      return { type: 'choose_reward', optionIndex: -1 };
    }
    const optionIndex =
      archetype === 'guided_pact_and_switch'
        ? chooseBestRelicOptionIndex(ids, state, true)
        : 0;
    return { type: 'choose_reward', optionIndex };
  }

  if (state.pendingShrineOffer !== undefined && state.pendingShrineOffer !== null) {
    const ids = Array.isArray(state.pendingShrineOffer.relicIds)
      ? state.pendingShrineOffer.relicIds
      : [];
    if (archetype === 'blind_j' || ids.length === 0) {
      return { type: 'choose_reward', optionIndex: -1 };
    }
    const optionIndex =
      archetype === 'guided_pact_and_switch'
        ? chooseBestRelicOptionIndex(ids, state, true)
        : 0;
    return { type: 'choose_reward', optionIndex };
  }

  if (
    state.sanctuaryMode === true &&
    typeof state.pendingSanctuaryId === 'string' &&
    state.pendingSanctuaryId.trim().length > 0
  ) {
    if (archetype === 'blind_j') {
      return { type: 'choose_sanctuary', choice: 'leave' };
    }
    const needsBigHeal = hasAnyFaintedMember(state) || computePartyAverageHpRatio(state) < 0.72;
    return { type: 'choose_sanctuary', choice: needsBigHeal ? 'kindle' : 'meditate' };
  }

  if (
    state.vaultMode === true &&
    typeof state.pendingVaultId === 'string' &&
    state.pendingVaultId.trim().length > 0
  ) {
    if (archetype === 'blind_j') {
      return { type: 'choose_vault', choice: 'leave' };
    }
    return { type: 'choose_vault', choice: 'skim' };
  }

  if (
    state.altarMode === true &&
    typeof state.pendingAltarId === 'string' &&
    state.pendingAltarId.trim().length > 0
  ) {
    if (archetype !== 'guided_pact_and_switch') {
      return { type: 'choose_altar', choice: 'leave' };
    }
    const active = state.party?.members?.[state.party.activeIndex];
    const healthyEnough =
      active != null &&
      Number.isFinite(active.maxHp) &&
      active.maxHp > 0 &&
      Number.isFinite(active.hp) &&
      active.hp * 100 >= active.maxHp * 65;
    return { type: 'choose_altar', choice: healthyEnough ? 'offer' : 'leave' };
  }

  if (
    state.eliteTrialMode === true &&
    typeof state.pendingEliteTrialId === 'string' &&
    state.pendingEliteTrialId.trim().length > 0
  ) {
    return { type: 'choose_elite_trial', choice: 'leave' };
  }

  return null;
}

function findEmergencyLivingMemberIndex(state: RunState): number {
  const members = state?.party?.members;
  if (!Array.isArray(members)) {
    return -1;
  }
  const active = members[state.party.activeIndex];
  if (active != null && active.hp > 0) {
    return -1;
  }
  return members.findIndex((m) => m != null && m.hp > 0);
}

function chooseExploreDecision(
  state: RunState,
  archetype: NoviceArchetypeId,
  scratch: BfsScratch,
  floorExploreSteps: number,
): { readonly input: SimInput; readonly isManualSwitch: boolean } {
  const pendingInput = choosePendingPromptInput(state, archetype);
  if (pendingInput !== null) {
    return { input: pendingInput, isManualSwitch: false };
  }

  const emergencyIdx = findEmergencyLivingMemberIndex(state);
  if (emergencyIdx !== -1 && emergencyIdx !== state.party.activeIndex) {
    return { input: { type: 'switch_active', memberIndex: emergencyIdx }, isManualSwitch: false };
  }

  const floor = state.dungeon;
  if (floor == null || typeof floor !== 'object' || floor.playerPos == null || typeof floor.playerPos !== 'object') {
    return { input: { type: 'wait' }, isManualSwitch: false };
  }

  if (archetype === 'blind_j') {
    if (floor.stairsUnlocked && floor.stairsPos != null) {
      if (floor.playerPos.x === floor.stairsPos.x && floor.playerPos.y === floor.stairsPos.y) {
        return { input: { type: 'descend' }, isManualSwitch: false };
      }
      runBfsFromPlayer(floor, scratch, false, false);
      const stairsDir = getBfsFirstDirection(floor, scratch, floor.stairsPos);
      if (stairsDir !== null) {
        return { input: { type: 'move', dir: stairsDir }, isManualSwitch: false };
      }
    } else {
      runBfsFromPlayer(floor, scratch, false, false);
      const boss =
        findNearestNode<EncounterNode>(floor, scratch, floor.encounters, (e) => !e.resolved && e.tier === 'boss') ??
        findNearestNode<EncounterNode>(floor, scratch, floor.encounters, (e) => !e.resolved);
      if (boss !== null) {
        const dir = getBfsFirstDirection(floor, scratch, boss.node.pos);
        if (dir !== null) {
          return { input: { type: 'move', dir }, isManualSwitch: false };
        }
      }
    }
    return { input: { type: 'wait' }, isManualSwitch: false };
  }

  // Explorer & Guided: switch out low-HP active member before entering next room/encounter
  const active = state.party.members[state.party.activeIndex];
  if (active != null && active.maxHp > 0 && active.hp * 100 < active.maxHp * 45) {
    let bestIdx = -1;
    let bestRatio = active.hp / active.maxHp;
    for (let i = 0; i < state.party.members.length; i += 1) {
      if (i === state.party.activeIndex) {
        continue;
      }
      const bench = state.party.members[i];
      if (bench == null || bench.hp <= 0 || bench.maxHp <= 0) {
        continue;
      }
      const ratio = bench.hp / bench.maxHp;
      if (ratio >= 0.6 && ratio > bestRatio) {
        bestRatio = ratio;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      return { input: { type: 'switch_active', memberIndex: bestIdx }, isManualSwitch: true };
    }
  }

  const allowSafePath = floorExploreSteps <= 36;
  const preferSafePass = archetype === 'guided_pact_and_switch' && allowSafePath;
  const wantRecovery = partyNeedsRecovery(state, 80);
  const healthyEnoughForRisk =
    !hasAnyFaintedMember(state) && computePartyAverageHpRatio(state) >= 0.65;

  const tryGoalOnBfs = (
    avoidEnc: boolean,
    avoidTrap: boolean,
  ): Direction | null => {
    if (!runBfsFromPlayer(floor, scratch, avoidEnc, avoidTrap)) {
      return null;
    }

    const secret = findNearestNode<SecretRoomNode>(
      floor,
      scratch,
      floor.secretRooms,
      (sr) => sr.revealed && !sr.claimed,
    );
    if (secret !== null) {
      const dir = getBfsFirstDirection(floor, scratch, secret.node.pos);
      if (dir !== null) {
        return dir;
      }
    }

    const shrine = findNearestNode<ShrineNode>(
      floor,
      scratch,
      floor.shrines,
      (s) => !s.claimed,
    );
    if (shrine !== null && floorExploreSteps <= 95) {
      const dir = getBfsFirstDirection(floor, scratch, shrine.node.pos);
      if (dir !== null) {
        return dir;
      }
    }

    const sanctuary = findNearestNode<SanctuaryNode>(
      floor,
      scratch,
      floor.sanctuaries,
      (s) => !s.used,
    );
    if (
      sanctuary !== null &&
      floorExploreSteps <= 95 &&
      (wantRecovery || sanctuary.distance <= 10)
    ) {
      const dir = getBfsFirstDirection(floor, scratch, sanctuary.node.pos);
      if (dir !== null) {
        return dir;
      }
    }

    const vault = findNearestNode<VaultNode>(
      floor,
      scratch,
      floor.vaults,
      (v) => !v.opened,
    );
    if (vault !== null && floorExploreSteps <= 85 && healthyEnoughForRisk) {
      const dir = getBfsFirstDirection(floor, scratch, vault.node.pos);
      if (dir !== null) {
        return dir;
      }
    }

    const altar =
      archetype === 'guided_pact_and_switch' && state.floor === 2
        ? findNearestNode<AltarNode>(floor, scratch, floor.altars, (a) => !a.used)
        : null;
    if (
      altar !== null &&
      floorExploreSteps <= 80 &&
      healthyEnoughForRisk &&
      active != null &&
      active.maxHp > 0 &&
      active.hp * 100 >= active.maxHp * 85
    ) {
      const dir = getBfsFirstDirection(floor, scratch, altar.node.pos);
      if (dir !== null) {
        return dir;
      }
    }

    return null;
  };

  let cachedSafeStairsDir: Direction | null | undefined;
  let cachedDirectStairsDir: Direction | null | undefined;
  let hasDirectBfs = false;

  if (preferSafePass) {
    const safeGoalDir = tryGoalOnBfs(true, true);
    if (safeGoalDir !== null) {
      return { input: { type: 'move', dir: safeGoalDir }, isManualSwitch: false };
    }
    if (floor.stairsUnlocked && floor.stairsPos != null) {
      cachedSafeStairsDir = getBfsFirstDirection(floor, scratch, floor.stairsPos);
    }
  }

  const directAvoidTraps = archetype === 'guided_pact_and_switch' && allowSafePath;
  const directGoalDir = tryGoalOnBfs(false, directAvoidTraps);
  if (directGoalDir !== null) {
    return { input: { type: 'move', dir: directGoalDir }, isManualSwitch: false };
  }

  if (!directAvoidTraps) {
    // scratch already holds the exact (false, false) BFS from directGoalDir pass.
    hasDirectBfs = true;
    if (floor.stairsUnlocked && floor.stairsPos != null) {
      cachedDirectStairsDir = getBfsFirstDirection(floor, scratch, floor.stairsPos);
    }
  }

  if (!hasDirectBfs) {
    runBfsFromPlayer(floor, scratch, false, false);
    if (floor.stairsUnlocked && floor.stairsPos != null) {
      cachedDirectStairsDir = getBfsFirstDirection(floor, scratch, floor.stairsPos);
    }
  }

  // Guided Track A Floor 1: seek a common (non-elite, non-boss) encounter to practice the guided pact loop
  if (
    archetype === 'guided_pact_and_switch' &&
    state.floor === 1 &&
    (state.stats?.pactsAttempted ?? 0) === 0 &&
    floorExploreSteps <= 90
  ) {
    const practiceEnc =
      findNearestNode<EncounterNode>(
        floor,
        scratch,
        floor.encounters,
        (e) => !e.resolved && e.tier === 'common',
      ) ??
      findNearestNode<EncounterNode>(
        floor,
        scratch,
        floor.encounters,
        (e) => !e.resolved && e.tier !== 'boss',
      );
    if (practiceEnc !== null) {
      const dir = getBfsFirstDirection(floor, scratch, practiceEnc.node.pos);
      if (dir !== null) {
        return { input: { type: 'move', dir }, isManualSwitch: false };
      }
    }
  }

  // Explorer: explores rooms and engages nearby common room encounters before heading to stairs
  if (
    archetype === 'explorer_no_pact' &&
    floor.stairsUnlocked &&
    floorExploreSteps <= 45 &&
    healthyEnoughForRisk
  ) {
    const roomEnc = findNearestNode<EncounterNode>(
      floor,
      scratch,
      floor.encounters,
      (e) => !e.resolved && e.tier === 'common',
    );
    if (roomEnc !== null && roomEnc.distance <= 10) {
      const dir = getBfsFirstDirection(floor, scratch, roomEnc.node.pos);
      if (dir !== null) {
        return { input: { type: 'move', dir }, isManualSwitch: false };
      }
    }
  }

  // Guided: engage nearby elites/unpacted rooms on Floors 1-2 & 4 when healthy to build relics & Codex binds
  if (
    archetype === 'guided_pact_and_switch' &&
    floor.stairsUnlocked &&
    floorExploreSteps <= 75 &&
    healthyEnoughForRisk
  ) {
    const relicCount = Array.isArray(state.relics) ? state.relics.length : 0;
    const eliteEnc =
      relicCount >= 1 && state.floor !== 3
        ? findNearestNode<EncounterNode>(
            floor,
            scratch,
            floor.encounters,
            (e) => !e.resolved && e.tier === 'elite',
          )
        : null;
    if (eliteEnc !== null && eliteEnc.distance <= 14) {
      const dir = getBfsFirstDirection(floor, scratch, eliteEnc.node.pos);
      if (dir !== null) {
        return { input: { type: 'move', dir }, isManualSwitch: false };
      }
    }
    const codexEntries = state.codex?.entries;
    const unpactedEnc =
      state.floor <= 2
        ? findNearestNode<EncounterNode>(
            floor,
            scratch,
            floor.encounters,
            (e) =>
              !e.resolved &&
              e.tier === 'common' &&
              (codexEntries?.[e.speciesId]?.pactedCount ?? 0) === 0,
          )
        : null;
    if (unpactedEnc !== null && unpactedEnc.distance <= 10) {
      const dir = getBfsFirstDirection(floor, scratch, unpactedEnc.node.pos);
      if (dir !== null) {
        return { input: { type: 'move', dir }, isManualSwitch: false };
      }
    }
  }

  if (floor.stairsUnlocked && floor.stairsPos != null) {
    if (floor.playerPos.x === floor.stairsPos.x && floor.playerPos.y === floor.stairsPos.y) {
      return { input: { type: 'descend' }, isManualSwitch: false };
    }
    if (preferSafePass && cachedSafeStairsDir !== undefined && cachedSafeStairsDir !== null) {
      return { input: { type: 'move', dir: cachedSafeStairsDir }, isManualSwitch: false };
    }
    const stairsDir =
      cachedDirectStairsDir !== undefined
        ? cachedDirectStairsDir
        : getBfsFirstDirection(floor, scratch, floor.stairsPos);
    if (stairsDir !== null) {
      return { input: { type: 'move', dir: stairsDir }, isManualSwitch: false };
    }
  } else {
    const boss =
      findNearestNode<EncounterNode>(floor, scratch, floor.encounters, (e) => !e.resolved && e.tier === 'boss') ??
      findNearestNode<EncounterNode>(floor, scratch, floor.encounters, (e) => !e.resolved);
    if (boss !== null) {
      const dir = getBfsFirstDirection(floor, scratch, boss.node.pos);
      if (dir !== null) {
        return { input: { type: 'move', dir }, isManualSwitch: false };
      }
    }
  }

  return { input: { type: 'wait' }, isManualSwitch: false };
}

export function selectExploreStepInput(
  state: RunState,
  archetype: NoviceArchetypeId,
  floorExploreSteps = 1,
): { readonly input: SimInput; readonly isManualSwitch: boolean } {
  if (
    state == null ||
    typeof state !== 'object' ||
    Array.isArray(state) ||
    state.dungeon == null ||
    typeof state.dungeon !== 'object' ||
    state.party == null ||
    typeof state.party !== 'object' ||
    !Array.isArray(state.party.members)
  ) {
    return { input: { type: 'wait' }, isManualSwitch: false };
  }
  const safeArchetype = normalizeArchetypeId(archetype);
  const rawW =
    typeof state.dungeon.width === 'number' && Number.isFinite(state.dungeon.width)
      ? Math.max(0, Math.floor(state.dungeon.width))
      : 0;
  const rawH =
    typeof state.dungeon.height === 'number' && Number.isFinite(state.dungeon.height)
      ? Math.max(0, Math.floor(state.dungeon.height))
      : 0;
  const product = rawW * rawH;
  const initialCells =
    rawW > 0 && rawH > 0 && Number.isSafeInteger(product) && product <= MAX_BFS_CELLS
      ? product
      : 1;
  const scratch = createBfsScratch(initialCells);
  const safeSteps =
    typeof floorExploreSteps === 'number' && Number.isFinite(floorExploreSteps)
      ? Math.max(0, Math.floor(floorExploreSteps))
      : 1;
  return chooseExploreDecision(state, safeArchetype, scratch, safeSteps);
}

function resolvePrimaryEnemy(
  battle: BattleState,
): { readonly index: number; readonly enemy: CreatureInstance } | null {
  if (battle == null || !Array.isArray(battle.enemies)) {
    return null;
  }
  if (battle.pactTargetUid != null) {
    const idx = battle.enemies.findIndex(
      (e) => e != null && e.uid === battle.pactTargetUid && e.hp > 0,
    );
    if (idx !== -1) {
      const enemy = battle.enemies[idx];
      if (enemy != null) {
        return { index: idx, enemy };
      }
    }
  }
  const fallbackIdx = battle.enemies.findIndex((e) => e != null && e.hp > 0);
  if (fallbackIdx === -1) {
    return null;
  }
  const enemy = battle.enemies[fallbackIdx];
  return enemy != null ? { index: fallbackIdx, enemy } : null;
}

function findWeaknessBenchAllyIndex(
  state: RunState,
  battle: BattleState,
  primaryEnemyIndex: number,
  primaryEnemy: CreatureInstance,
  precomputedSynergy?: RelicSynergyCombatBonus,
): number {
  let bestIdx = -1;
  let bestScore = Number.NEGATIVE_INFINITY;
  const livingEnemies = Array.isArray(battle.enemies)
    ? battle.enemies.filter((e) => e != null && e.hp > 0)
    : [];

  for (let i = 0; i < state.party.members.length; i += 1) {
    if (i === state.party.activeIndex) {
      continue;
    }
    const ally = state.party.members[i];
    if (ally == null || ally.hp <= 0 || ally.maxHp <= 0) {
      continue;
    }
    if (ally.hp * 100 < ally.maxHp * 50) {
      continue;
    }
    // Honor Track A's counter-element & lethal-switch safety guard
    const counteredByAnyLiving = livingEnemies.some(
      (enemy) => getWuXingRelation(enemy.element, ally.element) === 'advantage',
    );
    if (counteredByAnyLiving && ally.hp * 100 < ally.maxHp * 85) {
      continue;
    }
    const allyCandidates = buildCastableSkillCandidates(
      state,
      battle,
      ally,
      primaryEnemyIndex,
      primaryEnemy,
      precomputedSynergy,
    );
    const weaknessSkills = allyCandidates.filter(
      (c) => c.weaknessGain > 0 && c.targetUid === primaryEnemy.uid && !c.primaryIsLethal,
    );
    if (weaknessSkills.length === 0) {
      continue;
    }
    const maxWeaknessGain = weaknessSkills.reduce((m, c) => Math.max(m, c.weaknessGain), 0);
    const hasZeroDamageWeakness = weaknessSkills.some((c) => c.isNonDamage);
    const rel = getWuXingRelation(ally.element, primaryEnemy.element);
    const score =
      (ally.speciesId === 'corrode_moss' ? 5000 : 0) +
      (hasZeroDamageWeakness ? 2000 : 0) +
      maxWeaknessGain * 800 +
      (rel === 'advantage' ? 600 : counteredByAnyLiving ? -2500 : 0) +
      Math.floor((ally.hp * 100) / ally.maxHp);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function choosePactReplaceSlotIndex(state: RunState): number | undefined {
  if (state.party.members.length < state.party.maxSize) {
    return undefined;
  }
  const faintedIdx = state.party.members.findIndex((m) => m != null && m.hp <= 0);
  if (faintedIdx !== -1) {
    return faintedIdx;
  }
  // Keep living 3-member starter/guided squad intact while recording Codex bind and resolving target
  return -1;
}

function wouldAdvanceBondCondition(
  candidate: SkillCandidate,
  battle: BattleState,
  primaryEnemy: CreatureInstance,
): boolean {
  if (candidate.primaryIsLethal || candidate.targetUid !== primaryEnemy.uid) {
    return false;
  }
  const cond = battle.pactFactors.bondCondition;
  if (cond === null || battle.pactFactors.conditionMet) {
    return false;
  }
  if (cond.kind === 'shield_broken' && candidate.primaryBreaksShield) {
    return true;
  }
  if (cond.kind === 'min_weakness' && candidate.weaknessGain > 0) {
    return true;
  }
  if (cond.kind === 'advantage_hits' && candidate.relation === 'advantage') {
    return true;
  }
  if (cond.kind === 'hp_below_pct') {
    const threshold = cond.value ?? 50;
    const hpAfter = primaryEnemy.hp - candidate.primaryEstHpDamage;
    if (hpAfter > 0 && hpAfter * 100 < primaryEnemy.maxHp * threshold) {
      return true;
    }
  }
  return false;
}

export function chooseBattleDecision(
  state: RunState,
  battle: BattleState,
  archetype: NoviceArchetypeId,
  switchedInBattle: boolean,
  switchedForPactInBattle: boolean,
  lastStalemateSwitchTurn: number,
  stagnantEnemyHpTurns: number,
): BattleDecision {
  const emergencyIdx = findEmergencyLivingMemberIndex(state);
  if (emergencyIdx !== -1 && emergencyIdx !== state.party.activeIndex) {
    return {
      input: { type: 'switch_active', memberIndex: emergencyIdx },
      isManualSwitch: false,
      didPactSwitch: false,
      didStalemateSwitch: false,
    };
  }

  const actor = state.party?.members?.[state.party.activeIndex];
  const primary = resolvePrimaryEnemy(battle);
  if (actor == null || primary === null) {
    return {
      input: { type: 'use_skill', skillIndex: 0 },
      isManualSwitch: false,
      didPactSwitch: false,
      didStalemateSwitch: false,
    };
  }

  const { index: primaryEnemyIndex, enemy: primaryEnemy } = primary;

  // Archetype 1: blind_j -> strictly basic slot-0 [J], never pacts, never manually switches
  if (archetype === 'blind_j') {
    return {
      input: { type: 'use_skill', skillIndex: 0 },
      isManualSwitch: false,
      didPactSwitch: false,
      didStalemateSwitch: false,
    };
  }

  const precomputedSynergy = evaluateActiveRelicSynergyBonuses(state);
  const allCandidates = buildCastableSkillCandidates(
    state,
    battle,
    actor,
    primaryEnemyIndex,
    primaryEnemy,
    precomputedSynergy,
  );
  const attackCandidates = allCandidates.filter((c) => !c.isSupportSkill);
  const candidates = attackCandidates.length > 0 ? attackCandidates : allCandidates;
  const canKillNow = candidates.some((c) => c.isLethal);

  // Archetype 3: guided_pact_and_switch -> Track A weakness setup + [P] pact flow
  if (archetype === 'guided_pact_and_switch') {
    const livingEnemyCount = battle.enemies.reduce(
      (acc, e) => acc + (e != null && e.hp > 0 ? 1 : 0),
      0,
    );
    const canAttemptPact =
      battle.pactAttempts < battle.maxPactAttempts && battle.pactAttempts === 0;
    const isUnpacted = (state.codex.entries[primaryEnemy.speciesId]?.pactedCount ?? 0) === 0;
    const needsFirstPact = state.stats.pactsSucceeded === 0;
    const wantsReinforcement =
      hasAnyFaintedMember(state) || state.party.members.length < state.party.maxSize;
    const safeToSetupPact =
      livingEnemyCount === 1 &&
      (needsFirstPact || state.floor <= 2 || computePartyAverageHpRatio(state) >= 0.72);
    const wantPact =
      canAttemptPact &&
      safeToSetupPact &&
      (!battle.isBoss || (battle.pactFactors.conditionMet && battle.pactFactors.chanceBp >= 6000)) &&
      (needsFirstPact || isUnpacted || wantsReinforcement);

    if (wantPact) {
      const factors = battle.pactFactors;
      const hasReadyPactWindow =
        factors.conditionMet &&
        ((primaryEnemy.weakness >= 2 && factors.chanceBp >= 4800) ||
          (primaryEnemy.weakness >= 1 && factors.chanceBp >= 5600) ||
          factors.chanceBp >= 6800);

      if (hasReadyPactWindow) {
        return {
          input: {
            type: 'attempt_pact',
            targetIndex: primaryEnemyIndex,
            replaceSlotIndex: choosePactReplaceSlotIndex(state),
          },
          isManualSwitch: false,
          didPactSwitch: false,
          didStalemateSwitch: false,
        };
      }

      if (
        (!canKillNow || (needsFirstPact && !battle.isBoss)) &&
        battle.turn <= 6 &&
        actor.maxHp > 0 &&
        actor.hp * 100 >= actor.maxHp * 45
      ) {
        // Check if active already has a castable non-lethal weakness/condition setup skill
        let bestSetup: SkillCandidate | null = null;
        let bestSetupScore = Number.NEGATIVE_INFINITY;
        for (const c of allCandidates) {
          const advancesCond = wouldAdvanceBondCondition(c, battle, primaryEnemy);
          const addsWeaknessToPrimary =
            c.weaknessGain > 0 && c.targetUid === primaryEnemy.uid && !c.primaryIsLethal;
          if (!advancesCond && !addsWeaknessToPrimary) {
            continue;
          }
          const score =
            (advancesCond ? 6000 : 0) +
            (c.isNonDamage ? 2500 : 0) +
            c.weaknessGain * 1200 +
            (c.primaryBreaksShield ? 1000 : 0) +
            c.estDamage;
          if (score > bestSetupScore) {
            bestSetupScore = score;
            bestSetup = c;
          }
        }
        if (bestSetup !== null) {
          return {
            input: {
              type: 'use_skill',
              skillIndex: bestSetup.skillIndex,
              targetIndex: bestSetup.targetIndex,
            },
            isManualSwitch: false,
            didPactSwitch: false,
            didStalemateSwitch: false,
          };
        }

        // Track A core lesson: switch to corrode_moss / weakness setter on bench before pressing [P]
        if (
          !switchedForPactInBattle &&
          primaryEnemy.weakness === 0 &&
          computePartyAverageHpRatio(state) >= 0.55
        ) {
          const weaknessBenchIdx = findWeaknessBenchAllyIndex(
            state,
            battle,
            primaryEnemyIndex,
            primaryEnemy,
            precomputedSynergy,
          );
          if (weaknessBenchIdx !== -1) {
            return {
              input: { type: 'switch_active', memberIndex: weaknessBenchIdx },
              isManualSwitch: true,
              didPactSwitch: true,
              didStalemateSwitch: false,
            };
          }
        }
      }
    }
  }

  // Stalemate breaker for both explorer_no_pact and guided_pact_and_switch
  const bestEstDamage = candidates.reduce((m, c) => Math.max(m, c.estDamage), 0);
  const bestHpDamage = candidates.reduce((m, c) => Math.max(m, c.estHpDamage), 0);
  const isStalled =
    !canKillNow &&
    battle.turn >= 8 &&
    ((primaryEnemy.shield > 0 && bestHpDamage === 0) || stagnantEnemyHpTurns >= 6);
  if (isStalled) {
    if (battle.turn - lastStalemateSwitchTurn >= 4) {
      let bestBenchIdx = -1;
      let bestBenchScore = bestEstDamage + (bestHpDamage > 0 ? 1000 : 0);
      for (let i = 0; i < state.party.members.length; i += 1) {
        if (i === state.party.activeIndex) {
          continue;
        }
        const ally = state.party.members[i];
        if (ally == null || ally.hp <= 0 || ally.maxHp <= 0) {
          continue;
        }
        const allyCands = buildCastableSkillCandidates(
          state,
          battle,
          ally,
          primaryEnemyIndex,
          primaryEnemy,
          precomputedSynergy,
        ).filter((c) => !c.isSupportSkill);
        const allyDmg = allyCands.reduce((m, c) => Math.max(m, c.estDamage), 0);
        const allyHpDmg = allyCands.reduce((m, c) => Math.max(m, c.estHpDamage), 0);
        const score = allyDmg + (allyHpDmg > 0 ? 1000 : 0);
        if (score > bestBenchScore) {
          bestBenchScore = score;
          bestBenchIdx = i;
        }
      }
      if (bestBenchIdx !== -1) {
        return {
          input: { type: 'switch_active', memberIndex: bestBenchIdx },
          isManualSwitch: true,
          didPactSwitch: false,
          didStalemateSwitch: true,
        };
      }
    }
    if (
      (battle.turn >= 18 || stagnantEnemyHpTurns >= 10) &&
      !battle.isBoss &&
      battle.allowEvade !== false &&
      battle.eliteTrialId === undefined
    ) {
      return {
        input: { type: 'flee' },
        isManualSwitch: false,
        didPactSwitch: false,
        didStalemateSwitch: false,
      };
    }
  }

  // Low-HP / WuXing switch when safe
  if (!switchedInBattle && !canKillNow) {
    const isCriticallyLow = actor.maxHp > 0 && actor.hp * 100 < actor.maxHp * 38;
    const isDisadvantaged =
      archetype === 'guided_pact_and_switch' &&
      getWuXingRelation(actor.element, primaryEnemy.element) === 'disadvantage';
    if (isCriticallyLow || isDisadvantaged) {
      let bestBenchIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < state.party.members.length; i += 1) {
        if (i === state.party.activeIndex) {
          continue;
        }
        const ally = state.party.members[i];
        if (ally == null || ally.hp <= 0 || ally.maxHp <= 0) {
          continue;
        }
        const rel = getWuXingRelation(ally.element, primaryEnemy.element);
        if (isDisadvantaged && rel === 'advantage' && ally.hp * 100 >= ally.maxHp * 45) {
          const score = 10000 + ally.hp;
          if (score > bestScore) {
            bestScore = score;
            bestBenchIdx = i;
          }
        } else if (isCriticallyLow && ally.hp * 100 >= ally.maxHp * 55 && rel !== 'disadvantage') {
          const score = (rel === 'advantage' ? 5000 : 1000) + ally.hp;
          if (score > bestScore) {
            bestScore = score;
            bestBenchIdx = i;
          }
        }
      }
      if (bestBenchIdx !== -1) {
        return {
          input: { type: 'switch_active', memberIndex: bestBenchIdx },
          isManualSwitch: true,
          didPactSwitch: false,
          didStalemateSwitch: false,
        };
      }
    }
  }

  // Defensive support/heal when pressured
  if (!canKillNow) {
    const supportCandidates = allCandidates.filter((c) => c.isSupportSkill);
    if (supportCandidates.length > 0) {
      const actorPressured = actor.maxHp > 0 && actor.hp * 100 < actor.maxHp * 58;
      const anyAllyDamaged = state.party.members.some(
        (m) => m != null && m.hp > 0 && m.maxHp > 0 && m.hp * 100 < m.maxHp * 72,
      );
      const chosenSupport = supportCandidates.find((c) =>
        c.isHealSkill ? (c.isAllyAll ? anyAllyDamaged : actorPressured) : actorPressured && actor.shield < 12,
      );
      if (chosenSupport !== undefined) {
        return {
          input: {
            type: 'use_skill',
            skillIndex: chosenSupport.skillIndex,
            targetIndex: chosenSupport.targetIndex,
          },
          isManualSwitch: false,
          didPactSwitch: false,
          didStalemateSwitch: false,
        };
      }
    }
  }

  // Immediate lethal strike
  let bestLethal: SkillCandidate | null = null;
  for (const c of candidates) {
    if (!c.isLethal) {
      continue;
    }
    if (
      bestLethal === null ||
      c.killCount > bestLethal.killCount ||
      (c.killCount === bestLethal.killCount && c.estDamage > bestLethal.estDamage) ||
      (c.killCount === bestLethal.killCount &&
        c.estDamage === bestLethal.estDamage &&
        c.skillIndex < bestLethal.skillIndex)
    ) {
      bestLethal = c;
    }
  }
  if (bestLethal !== null) {
    return {
      input: {
        type: 'use_skill',
        skillIndex: bestLethal.skillIndex,
        targetIndex: bestLethal.targetIndex,
      },
      isManualSwitch: false,
      didPactSwitch: false,
      didStalemateSwitch: false,
    };
  }

  // Pick best castable skill (guided emphasizes combos, shield breaks & boss interrupts)
  const bossCharge = battle.bossState?.charge ?? null;
  const bossCharging = bossCharge !== null && bossCharge.remainingTurns <= 2;
  const bossWantsShieldBreak =
    bossCharging && bossCharge.interruptKinds.includes('shield_break');
  const bossWantsWeakness =
    bossCharging && bossCharge.interruptKinds.includes('min_weakness');
  let bestSkill: SkillCandidate | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const c of candidates) {
    let score =
      c.estDamage * 100 +
      c.statusSetupScore +
      (c.breaksShield ? (bossWantsShieldBreak ? 2200 : bossCharging ? 1400 : 500) : 0);
    if (archetype === 'guided_pact_and_switch') {
      score +=
        c.weaknessGain * (bossWantsWeakness ? 1500 : 260) +
        (c.isDetonateSkill && c.estDamage > 0 ? 350 : 0);
    } else {
      // explorer_no_pact prefers casting higher-slot castable active skills when available
      score += c.skillIndex > 0 && c.estDamage > 0 ? 120 : 0;
    }
    if (
      bestSkill === null ||
      score > bestScore ||
      (score === bestScore && c.estDamage > bestSkill.estDamage) ||
      (score === bestScore &&
        c.estDamage === bestSkill.estDamage &&
        c.skillIndex < bestSkill.skillIndex)
    ) {
      bestScore = score;
      bestSkill = c;
    }
  }

  return {
    input: {
      type: 'use_skill',
      skillIndex: bestSkill?.skillIndex ?? 0,
      ...(bestSkill !== null ? { targetIndex: bestSkill.targetIndex } : {}),
    },
    isManualSwitch: false,
    didPactSwitch: false,
    didStalemateSwitch: false,
  };
}

function resolveKillerSpeciesId(
  finalState: RunState,
  lastBattleState: BattleState | null,
): string | null {
  if (finalState.phase !== 'gameover') {
    return null;
  }
  const rawCause = finalState.stats.deathCause;
  if (rawCause !== null && SPECIES_BY_ID.has(rawCause)) {
    return rawCause;
  }
  if (lastBattleState !== null) {
    const bossUid = lastBattleState.bossState?.bossUid;
    if (bossUid !== undefined) {
      const bossEnemy = lastBattleState.enemies.find((e) => e != null && e.uid === bossUid);
      if (bossEnemy != null && SPECIES_BY_ID.has(bossEnemy.speciesId)) {
        return bossEnemy.speciesId;
      }
    }
    const livingEnemy =
      lastBattleState.enemies.find((e) => e != null && e.hp > 0) ?? lastBattleState.enemies[0];
    if (livingEnemy != null && SPECIES_BY_ID.has(livingEnemy.speciesId)) {
      return livingEnemy.speciesId;
    }
  }
  if (rawCause !== null && rawCause.trim().length > 0) {
    return rawCause.trim();
  }
  return 'unknown';
}

export function isPreTurnActionIgnored(
  events: readonly SimEvent[] | null | undefined,
): boolean {
  return (
    Array.isArray(events) &&
    events.length === 1 &&
    events[0] != null &&
    events[0].type === 'action_ignored'
  );
}

export function didManualSwitchExecute(
  events: readonly SimEvent[] | null | undefined,
  prevActiveIndex: number,
  targetMemberIndex: number,
  prevActiveUid: string | null,
): boolean {
  if (!Array.isArray(events) || events.length === 0) {
    return false;
  }
  if (events.some((ev) => ev != null && ev.type === 'action_ignored')) {
    return false;
  }
  for (const ev of events) {
    if (ev == null) {
      continue;
    }
    if (
      prevActiveUid !== null &&
      ev.type === 'unit_fainted' &&
      ev.side === 'player' &&
      ev.uid === prevActiveUid
    ) {
      return false;
    }
    if (
      ev.type === 'active_switched' &&
      ev.fromIndex === prevActiveIndex &&
      ev.toIndex === targetMemberIndex
    ) {
      return true;
    }
  }
  return false;
}

const MAX_SKILL_SCAN = 32;

function unitHasPassiveEffect(
  unit: CreatureInstance | null | undefined,
  trigger: 'on_hit' | 'on_hit_or_turn_end' | 'any_passive',
  kind: 'charge' | 'calm',
): boolean {
  if (
    unit == null ||
    typeof unit !== 'object' ||
    Array.isArray(unit) ||
    !Object.prototype.hasOwnProperty.call(unit, 'skillIds') ||
    !Array.isArray(unit.skillIds)
  ) {
    return false;
  }
  const scanLimit = Math.min(unit.skillIds.length, MAX_SKILL_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(unit.skillIds, i)) {
      continue;
    }
    const skillId = unit.skillIds[i];
    if (typeof skillId !== 'string') {
      continue;
    }
    const def = SKILL_BY_ID.get(skillId);
    if (def === undefined) {
      continue;
    }
    const triggerMatches =
      trigger === 'any_passive'
        ? def.trigger !== 'active'
        : trigger === 'on_hit_or_turn_end'
          ? def.trigger === 'on_hit' || def.trigger === 'on_turn_end'
          : def.trigger === trigger;
    if (!triggerMatches) {
      continue;
    }
    if (kind === 'charge' && typeof def.chargeGain === 'number' && def.chargeGain > 0) {
      return true;
    }
    if (Array.isArray(def.effects)) {
      for (const eff of def.effects) {
        if (kind === 'charge' && eff.kind === 'gain_charge') {
          return true;
        }
        if (kind === 'calm' && eff.kind === 'calm_hostility') {
          return true;
        }
      }
    }
  }
  return false;
}

function unitHasSkillId(unit: CreatureInstance | null | undefined, skillId: string): boolean {
  if (
    unit == null ||
    typeof unit !== 'object' ||
    Array.isArray(unit) ||
    !Object.prototype.hasOwnProperty.call(unit, 'skillIds') ||
    !Array.isArray(unit.skillIds)
  ) {
    return false;
  }
  const scanLimit = Math.min(unit.skillIds.length, MAX_SKILL_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (Object.prototype.hasOwnProperty.call(unit.skillIds, i) && unit.skillIds[i] === skillId) {
      return true;
    }
  }
  return false;
}

function scalePassiveSupportAmount(
  unit: CreatureInstance | null | undefined,
  power: number,
): number {
  const safePower = Math.max(1, Math.floor(power));
  if (unit == null || typeof unit !== 'object') {
    return safePower;
  }
  const rawScale = unit.powerScaleBp;
  const scaleBp =
    typeof rawScale === 'number' && Number.isFinite(rawScale) && rawScale > 0
      ? Math.max(1, Math.min(100_000, Math.floor(rawScale)))
      : 10_000;
  if (scaleBp === 10_000) {
    return safePower;
  }
  return Math.max(1, Math.floor((safePower * scaleBp + 5000) / 10_000));
}

function getUnitEotPassiveShieldBonus(unit: CreatureInstance | null | undefined): number {
  let bonus = 0;
  if (unitHasSkillId(unit, 'seal_rebound')) {
    bonus += scalePassiveSupportAmount(unit, 10);
  }
  if (unitHasSkillId(unit, 'ember_stoke')) {
    bonus += scalePassiveSupportAmount(unit, 7);
  }
  return bonus;
}

const END_OF_TURN_ATTACK_SKILL_IDS: ReadonlySet<string> = new Set([
  'echo_discharge',
  'corrode_seep',
  'echo_wind',
  'seal_flutter',
  'ember_glimmer',
]);

function computeEffectiveUnitSpd(unit: unknown): number | null {
  if (
    unit == null ||
    typeof unit !== 'object' ||
    Array.isArray(unit) ||
    !Object.prototype.hasOwnProperty.call(unit, 'spd')
  ) {
    return null;
  }
  const rec = unit as Record<string, unknown>;
  const rawSpd = rec['spd'];
  const baseSpd =
    typeof rawSpd === 'number' && Number.isFinite(rawSpd) && rawSpd > 0
      ? Math.max(1, Math.min(1_000_000, Math.floor(rawSpd)))
      : 1;
  let sealStacks = 0;
  const rawStatuses = rec['statuses'];
  if (Array.isArray(rawStatuses)) {
    for (let i = 0; i < rawStatuses.length; i += 1) {
      const st = rawStatuses[i];
      if (
        st != null &&
        typeof st === 'object' &&
        !Array.isArray(st) &&
        (st as Record<string, unknown>)['id'] === 'seal'
      ) {
        const stacks = (st as Record<string, unknown>)['stacks'];
        if (typeof stacks === 'number' && Number.isFinite(stacks) && stacks > 0) {
          sealStacks = Math.min(99, sealStacks + Math.floor(stacks));
        }
      }
    }
  }
  const slow = sealStacks >= 3 ? Math.min(4, sealStacks - 2) : 0;
  return Math.max(1, baseSpd - slow);
}

function findUnitByUid(
  units: readonly (CreatureInstance | null | undefined)[] | null | undefined,
  uid: string,
): CreatureInstance | undefined {
  if (!Array.isArray(units)) {
    return undefined;
  }
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];
    if (unit != null && typeof unit === 'object' && unit.uid === uid) {
      return unit;
    }
  }
  return undefined;
}

function isUnitFainted(unit: CreatureInstance | null | undefined): boolean {
  return (
    unit != null &&
    typeof unit === 'object' &&
    (typeof unit.hp !== 'number' || !Number.isFinite(unit.hp) || unit.hp <= 0)
  );
}

function readFiniteNonNegNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function isAllyUidInStates(
  uid: unknown,
  prevActiveUid: string,
  prevPartyMembers: readonly (CreatureInstance | null | undefined)[] | undefined,
  nextPartyMembers: readonly (CreatureInstance | null | undefined)[] | undefined,
): boolean {
  return (
    typeof uid === 'string' &&
    uid.length > 0 &&
    (uid === prevActiveUid ||
      findUnitByUid(prevPartyMembers, uid) !== undefined ||
      findUnitByUid(nextPartyMembers, uid) !== undefined)
  );
}

function hasValidPartyMemberUid(
  members: readonly (CreatureInstance | null | undefined)[] | undefined,
): boolean {
  if (!Array.isArray(members)) {
    return false;
  }
  for (let i = 0; i < members.length; i += 1) {
    const member = members[i];
    if (
      member != null &&
      typeof member === 'object' &&
      typeof member.uid === 'string' &&
      member.uid.trim().length > 0
    ) {
      return true;
    }
  }
  return false;
}

function isEnemyTargetInStates(
  uid: unknown,
  prevActiveUid: string,
  enemyUids: ReadonlySet<string> | undefined,
  prevPartyMembers: readonly (CreatureInstance | null | undefined)[] | undefined,
  nextPartyMembers: readonly (CreatureInstance | null | undefined)[] | undefined,
): boolean {
  const hasPartyRoster =
    hasValidPartyMemberUid(prevPartyMembers) || hasValidPartyMemberUid(nextPartyMembers);
  return (
    typeof uid === 'string' &&
    uid.length > 0 &&
    ((enemyUids !== undefined && enemyUids.has(uid)) ||
      ((enemyUids === undefined || hasPartyRoster) &&
        !isAllyUidInStates(uid, prevActiveUid, prevPartyMembers, nextPartyMembers)))
  );
}

const MAX_CORRODE_SEEP_LOOKAHEAD = 16;
const MAX_STATUS_STACKS = 99;
const MAX_STATUS_BONUS = 10;
const MAX_RELIC_SCAN = 128;
const MAX_AFFIX_SCAN = 16;
const MAX_TRIGGERED_ONCE_KEYS = 256;

const BENCH_RELIC_ENEMY_STATUS_BONUS: ReadonlyMap<
  string,
  readonly { readonly statusId: 'corrode' | 'seal' | 'echo'; readonly stacks: number }[]
> = (() => {
  const map = new Map<
    string,
    { readonly statusId: 'corrode' | 'seal' | 'echo'; readonly stacks: number }[]
  >();
  for (const relic of CONTENT_PACK.relics) {
    const entries: { readonly statusId: 'corrode' | 'seal' | 'echo'; readonly stacks: number }[] = [];
    for (const eff of relic.effects ?? []) {
      if (
        eff?.hook === 'on_hit' &&
        eff.op?.op === 'apply_status' &&
        eff.op.target === 'enemy' &&
        (eff.op.statusId === 'corrode' || eff.op.statusId === 'seal' || eff.op.statusId === 'echo') &&
        typeof eff.op.stacks === 'number' &&
        Number.isFinite(eff.op.stacks) &&
        eff.op.stacks > 0
      ) {
        entries.push({ statusId: eff.op.statusId, stacks: Math.floor(eff.op.stacks) });
      }
    }
    if (entries.length > 0) {
      map.set(relic.id, entries);
    }
  }
  return map;
})();

const BENCH_AFFIX_ENEMY_STATUS_BONUS: ReadonlyMap<
  string,
  readonly {
    readonly statusId: 'corrode' | 'seal' | 'echo';
    readonly stacks: number;
    readonly oncePerBattle: boolean;
    readonly effectIdx: number;
  }[]
> = (() => {
  const map = new Map<
    string,
    {
      readonly statusId: 'corrode' | 'seal' | 'echo';
      readonly stacks: number;
      readonly oncePerBattle: boolean;
      readonly effectIdx: number;
    }[]
  >();
  for (const affix of CONTENT_PACK.affixes) {
    const entries: {
      readonly statusId: 'corrode' | 'seal' | 'echo';
      readonly stacks: number;
      readonly oncePerBattle: boolean;
      readonly effectIdx: number;
    }[] = [];
    const effects = affix.effects ?? [];
    for (let effectIdx = 0; effectIdx < effects.length; effectIdx += 1) {
      const eff = effects[effectIdx];
      if (
        eff?.hook === 'on_hit' &&
        eff.op?.op === 'apply_status' &&
        eff.op.target === 'enemy' &&
        (eff.op.statusId === 'corrode' || eff.op.statusId === 'seal' || eff.op.statusId === 'echo') &&
        typeof eff.op.stacks === 'number' &&
        Number.isFinite(eff.op.stacks) &&
        eff.op.stacks > 0
      ) {
        entries.push({
          statusId: eff.op.statusId,
          stacks: Math.floor(eff.op.stacks),
          oncePerBattle: eff.oncePerBattle === true,
          effectIdx,
        });
      }
    }
    if (entries.length > 0) {
      map.set(affix.id, entries);
    }
  }
  return map;
})();

function buildTriggeredOnceKeySetBench(rawKeys: unknown): ReadonlySet<string> | null {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
    return null;
  }
  const scanLimit = Math.min(rawKeys.length, MAX_TRIGGERED_ONCE_KEYS);
  let set: Set<string> | null = null;
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawKeys, i)) {
      continue;
    }
    const key = rawKeys[i];
    if (typeof key === 'string' && key.length > 0) {
      if (set === null) {
        set = new Set<string>();
      }
      set.add(key);
    }
  }
  return set;
}

function getMaxExpectedPassiveStatusStacksBench(
  relics: readonly ({ readonly id?: unknown; readonly active?: unknown } | null | undefined)[] | undefined,
  owner: { readonly uid?: unknown; readonly affixes?: unknown } | null | undefined,
  statusId: 'corrode' | 'seal' | 'echo',
  triggeredOnceKeys?: unknown,
): number {
  let relicBonus = 0;
  if (Array.isArray(relics) && relics.length > 0) {
    const scanLimit = Math.min(relics.length, MAX_RELIC_SCAN);
    for (let i = 0; i < scanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(relics, i)) {
        continue;
      }
      const r = relics[i];
      if (r == null || typeof r !== 'object' || Array.isArray(r)) {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(r, 'active') && r.active === false) {
        continue;
      }
      const relicId = Object.prototype.hasOwnProperty.call(r, 'id') ? r.id : undefined;
      if (typeof relicId !== 'string') {
        continue;
      }
      const entries = BENCH_RELIC_ENEMY_STATUS_BONUS.get(relicId);
      if (entries !== undefined) {
        for (let j = 0; j < entries.length; j += 1) {
          if (entries[j]!.statusId === statusId) {
            relicBonus += entries[j]!.stacks;
          }
        }
      }
    }
  }

  let affixBonus = 0;
  if (
    owner != null &&
    typeof owner === 'object' &&
    !Array.isArray(owner) &&
    Object.prototype.hasOwnProperty.call(owner, 'affixes') &&
    Array.isArray(owner.affixes) &&
    owner.affixes.length > 0
  ) {
    const affixes = owner.affixes;
    const affixScanLimit = Math.min(affixes.length, MAX_AFFIX_SCAN);
    const rawOwnerUid = Object.prototype.hasOwnProperty.call(owner, 'uid') ? owner.uid : undefined;
    const ownerUid = typeof rawOwnerUid === 'string' ? rawOwnerUid : '';
    let triggeredOnceKeySetResolved = false;
    let triggeredOnceKeySet: ReadonlySet<string> | null = null;
    let seenOnceKeys: Set<string> | null = null;
    for (let i = 0; i < affixScanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(affixes, i)) {
        continue;
      }
      const affixId = affixes[i];
      if (typeof affixId !== 'string') {
        continue;
      }
      const entries = BENCH_AFFIX_ENEMY_STATUS_BONUS.get(affixId);
      if (entries === undefined) {
        continue;
      }
      for (let j = 0; j < entries.length; j += 1) {
        const entry = entries[j]!;
        if (entry.statusId !== statusId) {
          continue;
        }
        if (entry.oncePerBattle) {
          if (ownerUid.length > 0) {
            if (!triggeredOnceKeySetResolved) {
              triggeredOnceKeySetResolved = true;
              triggeredOnceKeySet = buildTriggeredOnceKeySetBench(triggeredOnceKeys);
            }
            if (
              triggeredOnceKeySet !== null &&
              triggeredOnceKeySet.has(`${ownerUid}:affix:${affixId}:${entry.effectIdx}`)
            ) {
              continue;
            }
          }
          const onceKey = `${affixId}:${entry.effectIdx}`;
          if (seenOnceKeys === null) {
            seenOnceKeys = new Set<string>();
          } else if (seenOnceKeys.has(onceKey)) {
            continue;
          }
          seenOnceKeys.add(onceKey);
        }
        affixBonus += entry.stacks;
      }
    }
  }

  return Math.min(MAX_STATUS_STACKS, 1 + Math.min(MAX_STATUS_BONUS, relicBonus + affixBonus));
}

function isCorrodeSeepPreAttackStatus(
  events: readonly SimEvent[],
  index: number,
  targetUid: string,
  prevActiveUid: string,
  enemyUids: ReadonlySet<string> | undefined,
  prevPartyMembers: readonly (CreatureInstance | null | undefined)[] | undefined,
  nextPartyMembers: readonly (CreatureInstance | null | undefined)[] | undefined,
  appliedStacks = 1,
  maxExpectedStacks = 1,
): boolean {
  if (appliedStacks < 1 || appliedStacks > maxExpectedStacks) {
    return false;
  }
  const lookaheadEnd = Math.min(events.length, index + 1 + MAX_CORRODE_SEEP_LOOKAHEAD);
  for (let j = index + 1; j < lookaheadEnd; j += 1) {
    const nextEv = events[j];
    if (nextEv == null || typeof nextEv !== 'object') {
      continue;
    }
    if (nextEv.type === 'status_applied') {
      const nextStacks =
        typeof nextEv.stacks === 'number' && Number.isFinite(nextEv.stacks)
          ? Math.floor(nextEv.stacks)
          : 0;
      if (
        nextEv.statusId !== 'corrode' ||
        nextStacks < 1 ||
        nextStacks > maxExpectedStacks ||
        typeof nextEv.targetUid !== 'string' ||
        nextEv.targetUid.length === 0 ||
        nextEv.targetUid === targetUid ||
        !isEnemyTargetInStates(
          nextEv.targetUid,
          prevActiveUid,
          enemyUids,
          prevPartyMembers,
          nextPartyMembers,
        )
      ) {
        return false;
      }
      for (let k = index + 1; k < j; k += 1) {
        const prevEv = events[k];
        if (
          prevEv != null &&
          typeof prevEv === 'object' &&
          prevEv.type === 'status_applied' &&
          prevEv.targetUid === nextEv.targetUid
        ) {
          return false;
        }
      }
      continue;
    }
    return (
      nextEv.type === 'attack_resolved' &&
      nextEv.skillId === 'corrode_seep' &&
      typeof nextEv.actorUid === 'string' &&
      isAllyUidInStates(nextEv.actorUid, prevActiveUid, prevPartyMembers, nextPartyMembers)
    );
  }
  return false;
}

function didActiveSkillCauseStateDelta(
  prevActiveUid: string,
  events: readonly SimEvent[],
  enemyUids: ReadonlySet<string> | undefined,
  prevState: RunState | null | undefined,
  nextState: RunState | null | undefined,
  wasOutspedBeforeFaint: boolean,
  prevActiveShieldConsumedBeforeFirstHpHit: number,
  prevActiveShieldBrokenBeforeFirstHpHit: boolean,
  prevActiveSurvivedHpHitBeforeFaint: boolean,
  prevActiveShieldConsumedBeforePostTurn = prevActiveShieldConsumedBeforeFirstHpHit,
  prevActiveShieldBrokenBeforePostTurn = prevActiveShieldBrokenBeforeFirstHpHit,
): boolean {
  if (
    prevState == null ||
    nextState == null ||
    typeof prevState !== 'object' ||
    typeof nextState !== 'object'
  ) {
    return false;
  }

  // 1. Newly applied/increased skill cooldown owned by prevActiveUid (passives never set cooldowns)
  const nextCooldowns = nextState.battle?.skillCooldowns;
  const prevCooldowns = prevState.battle?.skillCooldowns;
  if (nextCooldowns != null && typeof nextCooldowns === 'object' && !Array.isArray(nextCooldowns)) {
    const hasPrevCooldowns =
      prevCooldowns != null && typeof prevCooldowns === 'object' && !Array.isArray(prevCooldowns);
    const uidLen = prevActiveUid.length;
    for (const key in nextCooldowns) {
      if (
        !Object.prototype.hasOwnProperty.call(nextCooldowns, key) ||
        key.length <= uidLen ||
        key.charCodeAt(uidLen) !== 58 ||
        !key.startsWith(prevActiveUid)
      ) {
        continue;
      }
      const nextCd = nextCooldowns[key];
      const prevCd =
        hasPrevCooldowns &&
        Object.prototype.hasOwnProperty.call(prevCooldowns, key) &&
        typeof prevCooldowns[key] === 'number' &&
        Number.isFinite(prevCooldowns[key])
          ? prevCooldowns[key]
          : 0;
      if (typeof nextCd === 'number' && Number.isFinite(nextCd) && nextCd > 0 && nextCd > prevCd) {
        return true;
      }
    }
  }

  // 2. Caster charge delta & bench ally_all charge gain (e.g. full-HP echo_lullaby)
  const prevMembers = Array.isArray(prevState.party?.members) ? prevState.party.members : null;
  const nextMembers = Array.isArray(nextState.party?.members) ? nextState.party.members : null;
  const prevMember = findUnitByUid(prevMembers, prevActiveUid);
  const nextMember = findUnitByUid(nextMembers, prevActiveUid);
  const prevCharge = readFiniteNonNegNumber(prevMember?.charge);
  const nextCharge = readFiniteNonNegNumber(nextMember?.charge);
  if (prevCharge !== null && nextCharge !== null) {
    if (nextCharge < prevCharge) {
      return true;
    }
    if (
      nextCharge > prevCharge &&
      !wasOutspedBeforeFaint &&
      !unitHasPassiveEffect(prevMember, 'on_hit', 'charge')
    ) {
      return true;
    }
  }
  const rawNextPhase: string = typeof nextState.phase === 'string' ? nextState.phase : '';
  const isGameoverPhase = rawNextPhase === 'gameover' || rawNextPhase === 'defeat';
  if (!wasOutspedBeforeFaint && prevMembers !== null && nextMembers !== null) {
    const nextActiveIndex =
      typeof nextState.party?.activeIndex === 'number' &&
      Number.isInteger(nextState.party.activeIndex) &&
      nextState.party.activeIndex >= 0
        ? nextState.party.activeIndex
        : -1;
    const nextActiveMember =
      !isGameoverPhase && nextActiveIndex >= 0 && nextActiveIndex < nextMembers.length
        ? nextMembers[nextActiveIndex]
        : undefined;
    const nextActiveUid =
      nextActiveMember != null &&
      typeof nextActiveMember.uid === 'string' &&
      nextActiveMember.uid.length > 0
        ? nextActiveMember.uid
        : undefined;
    for (let i = 0; i < prevMembers.length; i += 1) {
      const prevM = prevMembers[i];
      if (
        prevM == null ||
        typeof prevM !== 'object' ||
        typeof prevM.uid !== 'string' ||
        prevM.uid.length === 0 ||
        prevM.uid === prevActiveUid ||
        (!isGameoverPhase &&
          (nextActiveUid !== undefined ? prevM.uid === nextActiveUid : i === nextActiveIndex)) ||
        isUnitFainted(prevM)
      ) {
        continue;
      }
      const prevBenchCharge = readFiniteNonNegNumber(prevM.charge);
      const nextBenchCharge = readFiniteNonNegNumber(findUnitByUid(nextMembers, prevM.uid)?.charge);
      if (
        prevBenchCharge !== null &&
        nextBenchCharge !== null &&
        nextBenchCharge > prevBenchCharge
      ) {
        return true;
      }
    }
  }

  // 3. prevActive gained shield prior to first HP damage (e.g. ember_hearth_wall shield absorbed/broken or pierced)
  if (!wasOutspedBeforeFaint && prevMember != null) {
    const prevShield = readFiniteNonNegNumber(prevMember.shield) ?? 0;
    const nextShield = readFiniteNonNegNumber(nextMember?.shield) ?? 0;
    const eotPassiveShieldBonus = getUnitEotPassiveShieldBonus(prevMember);
    const postTurnShieldCap = prevShield + eotPassiveShieldBonus;
    if (
      prevActiveShieldConsumedBeforePostTurn > prevShield ||
      prevActiveShieldConsumedBeforeFirstHpHit > postTurnShieldCap ||
      (prevActiveShieldBrokenBeforePostTurn && prevShield === 0) ||
      (prevActiveShieldBrokenBeforeFirstHpHit && prevShield === 0 && eotPassiveShieldBonus === 0) ||
      (!prevActiveSurvivedHpHitBeforeFaint && nextShield > postTurnShieldCap)
    ) {
      return true;
    }
  }

  // 4. Enemy hostility decrease (calm_hostility) when neither prevActive on_hit/on_turn_end nor promoted replacement passive has calm_hostility
  if (
    !wasOutspedBeforeFaint &&
    Array.isArray(prevState.battle?.enemies) &&
    Array.isArray(nextState.battle?.enemies) &&
    !unitHasPassiveEffect(prevMember, 'on_hit_or_turn_end', 'calm')
  ) {
    let promotedHasPassiveCalm = false;
    if (nextMembers !== null) {
      for (let i = 0; i < events.length; i += 1) {
        const ev = events[i];
        if (ev != null && ev.type === 'active_switched') {
          const promoted = nextMembers[ev.toIndex];
          if (unitHasPassiveEffect(promoted, 'any_passive', 'calm')) {
            promotedHasPassiveCalm = true;
            break;
          }
        }
      }
    }
    if (!promotedHasPassiveCalm) {
      const prevEnemies = prevState.battle.enemies;
      const nextEnemies = nextState.battle.enemies;
      for (let i = 0; i < prevEnemies.length; i += 1) {
        const prevEnemy = prevEnemies[i];
        if (
          prevEnemy == null ||
          typeof prevEnemy.uid !== 'string' ||
          !Number.isFinite(prevEnemy.hostility)
        ) {
          continue;
        }
        if (enemyUids !== undefined && !enemyUids.has(prevEnemy.uid)) {
          continue;
        }
        const nextEnemy = findUnitByUid(nextEnemies, prevEnemy.uid);
        if (
          nextEnemy != null &&
          Number.isFinite(nextEnemy.hostility) &&
          nextEnemy.hostility < prevEnemy.hostility
        ) {
          return true;
        }
      }
    }
  }

  return false;
}

export function didActiveSkillExecute(
  events: readonly SimEvent[] | null | undefined,
  prevActiveUid: string | null | undefined,
  enemyUids?: ReadonlySet<string>,
  prevState?: RunState | null,
  nextState?: RunState | null,
): boolean {
  if (
    !Array.isArray(events) ||
    typeof prevActiveUid !== 'string' ||
    prevActiveUid.length === 0
  ) {
    return false;
  }
  const prevPartyMembers = Array.isArray(prevState?.party?.members)
    ? prevState.party.members
    : undefined;
  const prevMember = findUnitByUid(prevPartyMembers, prevActiveUid);
  if (isUnitFainted(prevMember)) {
    return false;
  }
  if (events.length === 0) {
    return didActiveSkillCauseStateDelta(
      prevActiveUid,
      events,
      enemyUids,
      prevState,
      nextState,
      false,
      0,
      false,
      false,
    );
  }

  const nextPartyMembers = Array.isArray(nextState?.party?.members)
    ? nextState.party.members
    : undefined;
  const prevEnemies = Array.isArray(prevState?.battle?.enemies)
    ? prevState.battle.enemies
    : undefined;
  const prevBattleObj =
    prevState != null &&
    typeof prevState === 'object' &&
    !Array.isArray(prevState) &&
    Object.prototype.hasOwnProperty.call(prevState, 'battle')
      ? prevState.battle
      : undefined;
  const prevBattleTriggeredOnceKeys =
    prevBattleObj != null &&
    typeof prevBattleObj === 'object' &&
    !Array.isArray(prevBattleObj) &&
    Object.prototype.hasOwnProperty.call(prevBattleObj, 'triggeredOnceKeys')
      ? prevBattleObj.triggeredOnceKeys
      : undefined;
  const activePassiveOwner = prevMember ?? findUnitByUid(nextPartyMembers, prevActiveUid);

  let hasValidEvent = false;
  let prevActiveFaintedInEvents = false;
  let otherAllyFaintedInEvents = false;
  let hasPrevActiveActiveAttackBeforeFaint = false;
  let hasPrevActiveDirectActionBeforeFaint = false;
  let hasEnemyNonEmberStatusBeforeFaint = false;
  let echoDischargeBreakTargetUid: string | undefined;
  let inPostTurnQueuePhase = false;
  let passiveSealReboundStatusMatches = 0;
  let passiveEchoXiaoLullStatusMatches = 0;
  let passiveHealCountByPair: Map<string, number> | null = null;
  let hasAllyNonAttackEotPassiveEvent = false;
  let prevActiveFaintCauseKind: 'none' | 'enemy_attack' | 'end_of_turn_dot' = 'none';
  let prevActiveFaintAttackerUid: string | undefined;
  let bossUltimateUid: string | undefined;
  let prevActiveTookHpDamageBeforeFaint = false;
  let prevActiveSurvivedHpHitBeforeFaint = false;
  let prevActiveShieldConsumedBeforeFirstHpHit = 0;
  let prevActiveShieldConsumedBeforePostTurn = 0;
  let prevActiveShieldBrokenBeforeFirstHpHit = false;
  let prevActiveShieldBrokenBeforePostTurn = false;

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev == null || typeof ev !== 'object') {
      continue;
    }
    hasValidEvent = true;
    if (ev.type === 'action_ignored') {
      return false;
    }
    if (ev.type !== 'shield_broken' && ev.type !== 'weakness_applied') {
      echoDischargeBreakTargetUid = undefined;
    }
    switch (ev.type) {
      case 'attack_resolved':
      case 'attack_missed':
        if (
          typeof ev.actorUid === 'string' &&
          isAllyUidInStates(ev.actorUid, prevActiveUid, prevPartyMembers, nextPartyMembers)
        ) {
          const isEotPassiveAttack =
            typeof ev.skillId === 'string' && END_OF_TURN_ATTACK_SKILL_IDS.has(ev.skillId);
          if (isEotPassiveAttack && ev.skillId !== 'echo_discharge') {
            inPostTurnQueuePhase = true;
          } else if (
            ev.type === 'attack_resolved' &&
            ev.skillId === 'echo_discharge' &&
            typeof ev.targetUid === 'string' &&
            ev.targetUid.length > 0
          ) {
            echoDischargeBreakTargetUid = ev.targetUid;
          }
          if (!prevActiveFaintedInEvents && !isEotPassiveAttack && ev.actorUid === prevActiveUid) {
            hasPrevActiveDirectActionBeforeFaint = true;
            hasPrevActiveActiveAttackBeforeFaint = true;
          }
        } else if (ev.type === 'attack_resolved') {
          const isEotEnemyAttack =
            typeof ev.skillId === 'string' && END_OF_TURN_ATTACK_SKILL_IDS.has(ev.skillId);
          if (isEotEnemyAttack) {
            inPostTurnQueuePhase = true;
          }
          if (
            !prevActiveFaintedInEvents &&
            ev.targetUid === prevActiveUid &&
            typeof ev.actorUid === 'string' &&
            ev.actorUid.length > 0
          ) {
            if (inPostTurnQueuePhase) {
              prevActiveFaintCauseKind = 'end_of_turn_dot';
              prevActiveFaintAttackerUid = undefined;
            } else {
              prevActiveFaintCauseKind = 'enemy_attack';
              prevActiveFaintAttackerUid = ev.actorUid;
            }
            const blocked =
              typeof ev.blockedByShield === 'number' &&
              Number.isFinite(ev.blockedByShield) &&
              ev.blockedByShield > 0
                ? ev.blockedByShield
                : 0;
            const dmg =
              typeof ev.damage === 'number' && Number.isFinite(ev.damage) && ev.damage > 0
                ? ev.damage
                : 0;
            if (!prevActiveTookHpDamageBeforeFaint) {
              prevActiveShieldConsumedBeforeFirstHpHit += blocked;
              if (!inPostTurnQueuePhase) {
                prevActiveShieldConsumedBeforePostTurn += blocked;
              }
            } else {
              prevActiveSurvivedHpHitBeforeFaint = true;
            }
            if (dmg > 0) {
              prevActiveTookHpDamageBeforeFaint = true;
            }
          }
        }
        break;
      case 'heal_resolved':
        if (
          !prevActiveFaintedInEvents &&
          !inPostTurnQueuePhase &&
          ev.actorUid === prevActiveUid
        ) {
          const hasUniInkMist = unitHasSkillId(activePassiveOwner, 'uni_ink_mist');
          const hasEmberBath = unitHasSkillId(activePassiveOwner, 'ember_bath');
          const passiveHealCountLimit = (hasUniInkMist ? 1 : 0) + (hasEmberBath ? 1 : 0);
          const maxPassiveHeal = Math.max(
            hasUniInkMist ? scalePassiveSupportAmount(activePassiveOwner, 6) : 0,
            hasEmberBath ? scalePassiveSupportAmount(activePassiveOwner, 3) : 0,
          );
          const healAmount =
            typeof ev.amount === 'number' && Number.isFinite(ev.amount) ? ev.amount : 0;
          let matchesEotHealPassive = false;
          if (
            passiveHealCountLimit > 0 &&
            typeof ev.targetUid === 'string' &&
            isAllyUidInStates(ev.targetUid, prevActiveUid, prevPartyMembers, nextPartyMembers) &&
            healAmount > 0 &&
            healAmount <= maxPassiveHeal
          ) {
            const pairKey = `${ev.actorUid}\0${ev.targetUid}`;
            if (passiveHealCountByPair === null) {
              passiveHealCountByPair = new Map<string, number>();
            }
            const seen = passiveHealCountByPair.get(pairKey) ?? 0;
            if (seen < passiveHealCountLimit) {
              passiveHealCountByPair.set(pairKey, seen + 1);
              matchesEotHealPassive = true;
              hasAllyNonAttackEotPassiveEvent = true;
            }
          }
          if (!matchesEotHealPassive) {
            hasPrevActiveDirectActionBeforeFaint = true;
          }
        }
        break;
      case 'shield_broken':
        if (
          isEnemyTargetInStates(
            ev.targetUid,
            prevActiveUid,
            enemyUids,
            prevPartyMembers,
            nextPartyMembers,
          )
        ) {
          if (
            !prevActiveFaintedInEvents &&
            !inPostTurnQueuePhase &&
            ev.targetUid !== echoDischargeBreakTargetUid
          ) {
            hasPrevActiveDirectActionBeforeFaint = true;
          }
        } else if (
          !prevActiveFaintedInEvents &&
          ev.targetUid === prevActiveUid &&
          !prevActiveTookHpDamageBeforeFaint
        ) {
          prevActiveShieldBrokenBeforeFirstHpHit = true;
          if (!inPostTurnQueuePhase) {
            prevActiveShieldBrokenBeforePostTurn = true;
          }
        }
        break;
      case 'weakness_applied':
        if (
          !prevActiveFaintedInEvents &&
          !inPostTurnQueuePhase &&
          ev.targetUid !== echoDischargeBreakTargetUid &&
          isEnemyTargetInStates(
            ev.targetUid,
            prevActiveUid,
            enemyUids,
            prevPartyMembers,
            nextPartyMembers,
          )
        ) {
          hasPrevActiveDirectActionBeforeFaint = true;
        }
        break;
      case 'status_applied':
        if (
          !prevActiveFaintedInEvents &&
          !inPostTurnQueuePhase &&
          isEnemyTargetInStates(
            ev.targetUid,
            prevActiveUid,
            enemyUids,
            prevPartyMembers,
            nextPartyMembers,
          ) &&
          ev.statusId !== 'ember'
        ) {
          const appliedStacks =
            typeof ev.stacks === 'number' && Number.isFinite(ev.stacks)
              ? Math.floor(ev.stacks)
              : 0;
          const activeRelics = Array.isArray(prevState?.relics)
            ? prevState.relics
            : Array.isArray(nextState?.relics)
              ? nextState.relics
              : undefined;
          if (
            ev.statusId === 'corrode' &&
            typeof ev.targetUid === 'string' &&
            isCorrodeSeepPreAttackStatus(
              events,
              i,
              ev.targetUid,
              prevActiveUid,
              enemyUids,
              prevPartyMembers,
              nextPartyMembers,
              appliedStacks,
              getMaxExpectedPassiveStatusStacksBench(
                activeRelics,
                activePassiveOwner,
                'corrode',
                prevBattleTriggeredOnceKeys,
              ),
            )
          ) {
            inPostTurnQueuePhase = true;
          } else if (
            ev.statusId === 'seal' &&
            appliedStacks >= 1 &&
            passiveSealReboundStatusMatches === 0 &&
            unitHasSkillId(activePassiveOwner, 'seal_rebound') &&
            appliedStacks <=
              getMaxExpectedPassiveStatusStacksBench(
                activeRelics,
                activePassiveOwner,
                'seal',
                prevBattleTriggeredOnceKeys,
              )
          ) {
            passiveSealReboundStatusMatches = 1;
            hasAllyNonAttackEotPassiveEvent = true;
          } else if (
            ev.statusId === 'echo' &&
            appliedStacks >= 1 &&
            passiveEchoXiaoLullStatusMatches === 0 &&
            unitHasSkillId(activePassiveOwner, 'echo_xiao_lull') &&
            appliedStacks <=
              getMaxExpectedPassiveStatusStacksBench(
                activeRelics,
                activePassiveOwner,
                'echo',
                prevBattleTriggeredOnceKeys,
              )
          ) {
            passiveEchoXiaoLullStatusMatches = 1;
            hasAllyNonAttackEotPassiveEvent = true;
          } else {
            hasEnemyNonEmberStatusBeforeFaint = true;
          }
        }
        break;
      case 'status_damage':
        if (ev.statusId === 'ember_recoil') {
          if (!prevActiveFaintedInEvents && ev.targetUid === prevActiveUid) {
            hasPrevActiveDirectActionBeforeFaint = true;
          }
        } else {
          inPostTurnQueuePhase = true;
          if (!prevActiveFaintedInEvents && ev.targetUid === prevActiveUid) {
            prevActiveFaintCauseKind = 'end_of_turn_dot';
            prevActiveFaintAttackerUid = undefined;
            const blocked =
              typeof ev.blockedByShield === 'number' &&
              Number.isFinite(ev.blockedByShield) &&
              ev.blockedByShield > 0
                ? ev.blockedByShield
                : 0;
            const dmg =
              typeof ev.damage === 'number' && Number.isFinite(ev.damage) && ev.damage > 0
                ? ev.damage
                : 0;
            if (!prevActiveTookHpDamageBeforeFaint) {
              prevActiveShieldConsumedBeforeFirstHpHit += blocked;
            } else if (dmg > 0) {
              prevActiveSurvivedHpHitBeforeFaint = true;
            }
            if (dmg > 0) {
              prevActiveTookHpDamageBeforeFaint = true;
            }
          }
        }
        break;
      case 'boss_ultimate_unleashed':
        inPostTurnQueuePhase = true;
        if (typeof ev.bossUid === 'string' && ev.bossUid.length > 0) {
          bossUltimateUid = ev.bossUid;
        }
        break;
      case 'unit_fainted':
        if (ev.side === 'player') {
          if (ev.uid === prevActiveUid) {
            prevActiveFaintedInEvents = true;
          } else if (typeof ev.uid === 'string' && ev.uid.length > 0) {
            otherAllyFaintedInEvents = true;
          }
        }
        break;
      default:
        break;
    }
  }

  if (!prevActiveFaintedInEvents) {
    if (hasPrevActiveDirectActionBeforeFaint || hasEnemyNonEmberStatusBeforeFaint) {
      return true;
    }
    if (
      didActiveSkillCauseStateDelta(
        prevActiveUid,
        events,
        enemyUids,
        prevState,
        nextState,
        false,
        prevActiveShieldConsumedBeforeFirstHpHit,
        prevActiveShieldBrokenBeforeFirstHpHit,
        prevActiveSurvivedHpHitBeforeFaint,
        prevActiveShieldConsumedBeforePostTurn,
        prevActiveShieldBrokenBeforePostTurn,
      )
    ) {
      return true;
    }
    const hasStateSnapshots =
      prevState != null &&
      nextState != null &&
      typeof prevState === 'object' &&
      typeof nextState === 'object';
    if (
      hasAllyNonAttackEotPassiveEvent ||
      otherAllyFaintedInEvents ||
      (hasStateSnapshots && inPostTurnQueuePhase)
    ) {
      return false;
    }
    return hasValidEvent;
  }

  // Compute speed-order relation between prevActive and the lethal action (matches sim turn queue)
  // BEFORE evaluating passive-producible signals (on_hit status_applied / weakness_applied / heal_resolved).
  let wasOutspedBeforeFaint = false;
  let prevActiveActedBeforeFaintBySpeed = false;
  if (prevActiveFaintCauseKind !== 'none') {
    if (
      prevActiveFaintCauseKind === 'end_of_turn_dot' ||
      (prevActiveFaintCauseKind === 'enemy_attack' &&
        bossUltimateUid !== undefined &&
        prevActiveFaintAttackerUid === bossUltimateUid)
    ) {
      prevActiveActedBeforeFaintBySpeed = true;
    } else if (
      prevActiveFaintCauseKind === 'enemy_attack' &&
      prevActiveFaintAttackerUid !== undefined &&
      prevEnemies !== undefined
    ) {
      const prevActiveSpd = computeEffectiveUnitSpd(prevMember);
      if (prevActiveSpd !== null) {
        const killer = findUnitByUid(prevEnemies, prevActiveFaintAttackerUid);
        const killerSpd = computeEffectiveUnitSpd(killer);
        if (killerSpd !== null) {
          if (killerSpd > prevActiveSpd) {
            wasOutspedBeforeFaint = true;
          } else {
            prevActiveActedBeforeFaintBySpeed = true;
          }
        }
      }
    }
  }

  // If a strictly faster enemy KO'd prevActive in its turn slot before prevActive's speed slot
  // (and prevActive did not already execute an active attack), combat.ts skips prevActive's turn;
  // any pre-faint status/weakness/heal/charge/shield/hostility signals came from on_hit passives.
  if (wasOutspedBeforeFaint && !hasPrevActiveActiveAttackBeforeFaint) {
    return false;
  }

  if (hasPrevActiveDirectActionBeforeFaint || hasEnemyNonEmberStatusBeforeFaint) {
    return true;
  }

  if (
    didActiveSkillCauseStateDelta(
      prevActiveUid,
      events,
      enemyUids,
      prevState,
      nextState,
      wasOutspedBeforeFaint,
      prevActiveShieldConsumedBeforeFirstHpHit,
      prevActiveShieldBrokenBeforeFirstHpHit,
      prevActiveSurvivedHpHitBeforeFaint,
      prevActiveShieldConsumedBeforePostTurn,
      prevActiveShieldBrokenBeforePostTurn,
    )
  ) {
    return true;
  }

  // Speed-order invariant fallback (e.g. solo full-HP + maxCharge echo_lullaby -> gameover where nextBattle === null)
  if (prevActiveActedBeforeFaintBySpeed && !hasAllyNonAttackEotPassiveEvent) {
    return true;
  }

  return false;
}

export function applyBattleSwitchTrackingUpdate(
  tracking: BattleSwitchTrackingState,
  decision: {
    readonly isManualSwitch: boolean;
    readonly didPactSwitch: boolean;
    readonly didStalemateSwitch: boolean;
  },
  battleTurn: number,
  manualSwitchExecuted: boolean,
): BattleSwitchTrackingState {
  if (!manualSwitchExecuted) {
    return tracking;
  }
  return {
    switchedInCurrentBattle: tracking.switchedInCurrentBattle || decision.isManualSwitch,
    switchedForPactInBattle: tracking.switchedForPactInBattle || decision.didPactSwitch,
    lastStalemateSwitchTurn: decision.didStalemateSwitch
      ? battleTurn
      : tracking.lastStalemateSwitchTurn,
  };
}

export function didAchieveFiveFloorVictory(cleared: boolean, maxFloors: number): boolean {
  return (
    cleared === true &&
    typeof maxFloors === 'number' &&
    Number.isFinite(maxFloors) &&
    maxFloors >= 5
  );
}

function didClearFloor(cleared: boolean, maxFloorReached: number, maxFloors: number, floor: number): boolean {
  if (floor > maxFloors) {
    return false;
  }
  if (floor === maxFloors) {
    return cleared;
  }
  return cleared || maxFloorReached > floor;
}

export function simulateNoviceRun(
  archetype: NoviceArchetypeId,
  seed: number,
  options?: NoviceRunOptions,
): NoviceRunResult {
  const safeArchetype = normalizeArchetypeId(archetype);
  const maxFloors =
    options?.maxFloors === undefined ||
    typeof options.maxFloors !== 'number' ||
    !Number.isFinite(options.maxFloors)
      ? DEFAULT_MAX_FLOORS
      : Math.max(1, Math.min(MAX_BOUNDED_FLOORS, Math.floor(options.maxFloors)));
  const maxStepsPerRun =
    options?.maxStepsPerRun === undefined ||
    typeof options.maxStepsPerRun !== 'number' ||
    !Number.isFinite(options.maxStepsPerRun)
      ? DEFAULT_MAX_STEPS_PER_RUN
      : Math.max(1, Math.min(MAX_BOUNDED_STEPS_PER_RUN, Math.floor(options.maxStepsPerRun)));
  const validStarters: string[] = [];
  if (Array.isArray(options?.starterSpeciesIds)) {
    for (const rawId of options.starterSpeciesIds) {
      if (typeof rawId !== 'string') {
        continue;
      }
      const trimmed = rawId.trim();
      if (trimmed.length > 0 && SPECIES_BY_ID.has(trimmed) && validStarters.length < 3) {
        validStarters.push(trimmed);
      }
    }
  }
  const starterSpeciesIds =
    validStarters.length > 0 ? validStarters : DEFAULT_STARTER_SPECIES_IDS;
  const safeSeed =
    typeof seed === 'number' && Number.isFinite(seed)
      ? Math.max(0, Math.trunc(seed)) >>> 0
      : DEFAULT_SEED_START;

  let state = createRun(safeSeed, {
    starterParty: starterSpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors,
    rollStarterAffixes: true,
    ...DEFAULT_11_LOADOUT_PATCH,
  });

  const scratch = createBfsScratch(state.dungeon.width * state.dungeon.height);

  let currentBattleKey = '';
  let battleSwitchTracking: BattleSwitchTrackingState = {
    switchedInCurrentBattle: false,
    switchedForPactInBattle: false,
    lastStalemateSwitchTurn: -100,
  };
  let minEnemyTotalHpSeen = Number.POSITIVE_INFINITY;
  let stagnantEnemyHpTurns = 0;
  let currentExploreFloor = state.floor;
  let floorExploreSteps = 0;
  let lastBattleState: BattleState | null = null;

  let firstBattle = false;
  let firstSkillCast = false;
  let firstPartySwitch = false;
  let firstPactAttempted = false;
  let firstPactSucceeded = false;
  let firstRelicClaimed = state.relics.length > 0;

  for (let iter = 0; iter < maxStepsPerRun; iter += 1) {
    if (state.phase === 'victory' || state.phase === 'gameover') {
      break;
    }
    if (state.floor !== currentExploreFloor) {
      currentExploreFloor = state.floor;
      floorExploreSteps = 0;
    }

    let nextInput: SimInput;
    let isManualSwitch = false;
    let pendingBattleDecision: BattleDecision | null = null;
    let battleTurnAtDecision = -1;

    if (state.phase === 'battle' && state.battle !== null) {
      firstBattle = true;
      lastBattleState = state.battle;
      const battleKey = `${String(state.floor)}|${state.battle.encounterId}`;
      const enemyTotalHp = state.battle.enemies.reduce((acc, e) => acc + Math.max(0, e.hp), 0);
      if (battleKey !== currentBattleKey) {
        currentBattleKey = battleKey;
        battleSwitchTracking = {
          switchedInCurrentBattle: false,
          switchedForPactInBattle: false,
          lastStalemateSwitchTurn: -100,
        };
        minEnemyTotalHpSeen = enemyTotalHp;
        stagnantEnemyHpTurns = 0;
      } else if (enemyTotalHp < minEnemyTotalHpSeen) {
        minEnemyTotalHpSeen = enemyTotalHp;
        stagnantEnemyHpTurns = 0;
      } else {
        stagnantEnemyHpTurns += 1;
      }

      const decision = chooseBattleDecision(
        state,
        state.battle,
        safeArchetype,
        battleSwitchTracking.switchedInCurrentBattle,
        battleSwitchTracking.switchedForPactInBattle,
        battleSwitchTracking.lastStalemateSwitchTurn,
        stagnantEnemyHpTurns,
      );
      pendingBattleDecision = decision;
      battleTurnAtDecision = state.battle.turn;
      nextInput = decision.input;
      isManualSwitch = decision.isManualSwitch;
    } else if (state.phase === 'explore') {
      currentBattleKey = '';
      battleSwitchTracking = {
        switchedInCurrentBattle: false,
        switchedForPactInBattle: false,
        lastStalemateSwitchTurn: -100,
      };
      minEnemyTotalHpSeen = Number.POSITIVE_INFINITY;
      stagnantEnemyHpTurns = 0;
      lastBattleState = null;
      floorExploreSteps += 1;

      const decision = chooseExploreDecision(state, safeArchetype, scratch, floorExploreSteps);
      nextInput = decision.input;
      isManualSwitch = decision.isManualSwitch;
    } else {
      nextInput = { type: 'choose_reward', optionIndex: 0 };
    }

    const prevActiveIndex = state.party.activeIndex;
    const prevActiveUid = state.party.members[prevActiveIndex]?.uid ?? null;

    let nextState = step(state, nextInput, CONTENT_PACK);
    const wasPreTurnIgnored = isPreTurnActionIgnored(nextState.lastEvents);

    // Defensive recovery ONLY on pre-turn rejection (never rewind a resolved turn or gameover)
    if (wasPreTurnIgnored) {
      let fallbackInput: SimInput | null = null;
      if (state.phase === 'battle' && state.battle !== null) {
        const emergencyIdx = findEmergencyLivingMemberIndex(state);
        if (emergencyIdx !== -1 && emergencyIdx !== state.party.activeIndex) {
          fallbackInput = { type: 'switch_active', memberIndex: emergencyIdx };
        } else if (nextInput.type !== 'use_skill' || nextInput.skillIndex !== 0) {
          fallbackInput = { type: 'use_skill', skillIndex: 0 };
        }
      } else if (state.phase === 'explore') {
        fallbackInput = choosePendingPromptInput(state, safeArchetype) ?? { type: 'wait' };
      }
      if (fallbackInput !== null) {
        isManualSwitch = false;
        pendingBattleDecision = null;
        nextInput = fallbackInput;
        nextState = step(state, fallbackInput, CONTENT_PACK);
      } else if (state.phase === 'reward') {
        state = nextState;
        break;
      }
    }

    if (
      !firstSkillCast &&
      nextInput.type === 'use_skill' &&
      didActiveSkillExecute(nextState.lastEvents, prevActiveUid, undefined, state, nextState)
    ) {
      firstSkillCast = true;
    }
    const manualSwitchExecuted =
      nextInput.type === 'switch_active' &&
      isManualSwitch &&
      didManualSwitchExecute(
        nextState.lastEvents,
        prevActiveIndex,
        nextInput.memberIndex,
        prevActiveUid,
      );
    if (manualSwitchExecuted) {
      firstPartySwitch = true;
      if (pendingBattleDecision !== null) {
        battleSwitchTracking = applyBattleSwitchTrackingUpdate(
          battleSwitchTracking,
          pendingBattleDecision,
          battleTurnAtDecision,
          true,
        );
      }
    }
    if (
      nextState.phase === 'battle' ||
      nextState.lastEvents.some((ev) => ev.type === 'encounter_triggered')
    ) {
      firstBattle = true;
    }
    if (nextState.stats.pactsAttempted > 0) {
      firstPactAttempted = true;
    }
    if (nextState.stats.pactsSucceeded > 0) {
      firstPactSucceeded = true;
    }
    if (nextState.relics.length > 0) {
      firstRelicClaimed = true;
    }

    state = nextState;
  }

  const cleared = state.phase === 'victory';
  const gameover = state.phase === 'gameover';
  const timedOut = !cleared && !gameover;
  const maxFloorReached = Math.max(state.floor, state.stats.maxFloorReached);
  const deathFloor = gameover ? (state.stats.deathFloor ?? state.floor) : null;
  const killerSpeciesId = resolveKillerSpeciesId(state, lastBattleState);

  const milestones: Record<FunnelMilestoneId, boolean> = {
    entered_f1: true,
    first_battle: firstBattle,
    first_skill_cast: firstSkillCast,
    first_party_switch: firstPartySwitch,
    first_pact_attempted: firstPactAttempted,
    first_pact_succeeded: firstPactSucceeded,
    first_relic_claimed: firstRelicClaimed,
    f1_cleared_f2_entered: didClearFloor(cleared, maxFloorReached, maxFloors, 1),
    f2_cleared_f3_entered: didClearFloor(cleared, maxFloorReached, maxFloors, 2),
    f5_victory: didAchieveFiveFloorVictory(cleared, maxFloors),
  };

  return {
    archetype: safeArchetype,
    seed: state.seed,
    maxFloors,
    cleared,
    gameover,
    timedOut,
    maxFloorReached,
    deathFloor,
    deathCause: gameover ? state.stats.deathCause : null,
    killerSpeciesId,
    stepsTaken: state.stats.stepsTaken,
    ticksTaken: state.tick,
    battlesWon: state.stats.battlesWon,
    relicsCollected: state.relics.length,
    pactsAttempted: state.stats.pactsAttempted,
    pactsSucceeded: state.stats.pactsSucceeded,
    milestones,
    finalStateHash: stateHash(state),
  };
}

export function aggregateArchetypeMetrics(
  archetype: NoviceArchetypeId,
  results: readonly NoviceRunResult[],
  maxFloors: number,
): ArchetypeFunnelMetrics {
  const safeArchetype = normalizeArchetypeId(archetype);
  const safeMaxFloors =
    typeof maxFloors === 'number' && Number.isFinite(maxFloors)
      ? Math.max(1, Math.min(MAX_BOUNDED_FLOORS, Math.floor(maxFloors)))
      : DEFAULT_MAX_FLOORS;
  const safeResults: NoviceRunResult[] = Array.isArray(results)
    ? results.filter(
        (entry): entry is NoviceRunResult =>
          entry != null && typeof entry === 'object' && !Array.isArray(entry),
      )
    : [];
  const runs = safeResults.length;

  let clearCount = 0;
  let gameoverCount = 0;
  let timeoutCount = 0;
  let f1Clears = 0;
  let f2Clears = 0;
  let f3Clears = 0;
  let f5Clears = 0;

  let totalMaxFloor = 0;
  let totalBattlesWon = 0;
  let totalSteps = 0;
  let totalRelics = 0;
  let totalPactsAttempted = 0;
  let totalPactsSucceeded = 0;

  const floorEntered = new Int32Array(safeMaxFloors + 1);
  const floorDeaths = new Int32Array(safeMaxFloors + 1);
  const floorSurvived = new Int32Array(safeMaxFloors + 1);
  const killersByFloor: Array<Map<string, number>> = Array.from(
    { length: safeMaxFloors + 1 },
    () => new Map<string, number>(),
  );

  const milestoneCounts: Record<FunnelMilestoneId, number> = {
    entered_f1: 0,
    first_battle: 0,
    first_skill_cast: 0,
    first_party_switch: 0,
    first_pact_attempted: 0,
    first_pact_succeeded: 0,
    first_relic_claimed: 0,
    f1_cleared_f2_entered: 0,
    f2_cleared_f3_entered: 0,
    f5_victory: 0,
  };

  const runHashEntries: string[] = [];

  for (const res of safeResults) {
    const seed =
      typeof res.seed === 'number' && Number.isFinite(res.seed)
        ? Math.max(0, Math.trunc(res.seed)) >>> 0
        : 0;
    const cleared = res.cleared === true;
    const gameover = !cleared && res.gameover === true;
    const resMaxFloors =
      typeof res.maxFloors === 'number' && Number.isFinite(res.maxFloors)
        ? Math.max(1, Math.min(MAX_BOUNDED_FLOORS, Math.floor(res.maxFloors)))
        : safeMaxFloors;
    const maxFloorReached =
      typeof res.maxFloorReached === 'number' && Number.isFinite(res.maxFloorReached)
        ? Math.max(1, Math.floor(res.maxFloorReached))
        : 1;
    const battlesWon =
      typeof res.battlesWon === 'number' && Number.isFinite(res.battlesWon)
        ? Math.max(0, Math.floor(res.battlesWon))
        : 0;
    const stepsTaken =
      typeof res.stepsTaken === 'number' && Number.isFinite(res.stepsTaken)
        ? Math.max(0, Math.floor(res.stepsTaken))
        : 0;
    const relicsCollected =
      typeof res.relicsCollected === 'number' && Number.isFinite(res.relicsCollected)
        ? Math.max(0, Math.floor(res.relicsCollected))
        : 0;
    const pactsAttempted =
      typeof res.pactsAttempted === 'number' && Number.isFinite(res.pactsAttempted)
        ? Math.max(0, Math.floor(res.pactsAttempted))
        : 0;
    const pactsSucceeded =
      typeof res.pactsSucceeded === 'number' && Number.isFinite(res.pactsSucceeded)
        ? Math.max(0, Math.floor(res.pactsSucceeded))
        : 0;
    const finalHash = typeof res.finalStateHash === 'string' ? res.finalStateHash : '';

    runHashEntries.push(
      `${String(seed)}:${finalHash}:${cleared ? 'V' : gameover ? 'D' : 'T'}:${String(maxFloorReached)}`,
    );

    if (cleared) {
      clearCount += 1;
    } else if (gameover) {
      gameoverCount += 1;
    } else {
      timeoutCount += 1;
    }

    if (didClearFloor(cleared, maxFloorReached, resMaxFloors, 1)) {
      f1Clears += 1;
    }
    if (didClearFloor(cleared, maxFloorReached, resMaxFloors, 2)) {
      f2Clears += 1;
    }
    if (didClearFloor(cleared, maxFloorReached, resMaxFloors, 3)) {
      f3Clears += 1;
    }
    if (didClearFloor(cleared, maxFloorReached, resMaxFloors, 5)) {
      f5Clears += 1;
    }

    totalMaxFloor += maxFloorReached;
    totalBattlesWon += battlesWon;
    totalSteps += stepsTaken;
    totalRelics += relicsCollected;
    totalPactsAttempted += pactsAttempted;
    totalPactsSucceeded += pactsSucceeded;

    const cappedFloor = Math.min(safeMaxFloors, maxFloorReached);
    for (let f = 1; f <= cappedFloor; f += 1) {
      floorEntered[f] = (floorEntered[f] ?? 0) + 1;
      if (didClearFloor(cleared, maxFloorReached, resMaxFloors, f)) {
        floorSurvived[f] = (floorSurvived[f] ?? 0) + 1;
      }
    }

    if (
      gameover &&
      typeof res.deathFloor === 'number' &&
      Number.isInteger(res.deathFloor) &&
      res.deathFloor >= 1 &&
      res.deathFloor <= cappedFloor
    ) {
      floorDeaths[res.deathFloor] = (floorDeaths[res.deathFloor] ?? 0) + 1;
      const killerKey =
        typeof res.killerSpeciesId === 'string' && res.killerSpeciesId.trim().length > 0
          ? res.killerSpeciesId.trim()
          : 'unknown';
      const killerMap = killersByFloor[res.deathFloor];
      if (killerMap !== undefined) {
        killerMap.set(killerKey, (killerMap.get(killerKey) ?? 0) + 1);
      }
    }

    const milestonesObj =
      res.milestones != null && typeof res.milestones === 'object' ? res.milestones : null;
    if (milestonesObj !== null) {
      for (const milestoneId of FUNNEL_MILESTONE_IDS) {
        if (milestonesObj[milestoneId] === true) {
          milestoneCounts[milestoneId] += 1;
        }
      }
    }
  }

  const deathsByFloor: FloorDeathSummary[] = [];
  for (let f = 1; f <= safeMaxFloors; f += 1) {
    const enteredRuns = floorEntered[f] ?? 0;
    const deaths = floorDeaths[f] ?? 0;
    const survived = floorSurvived[f] ?? 0;
    const killerMap = killersByFloor[f] ?? new Map<string, number>();
    const topKillers: KillerSpeciesEntry[] = [...killerMap.entries()]
      .sort((a, b) => b[1] - a[1] || cmpCodeUnits(a[0], b[0]))
      .slice(0, TOP_KILLERS_LIMIT)
      .map(([speciesId, count]) => ({
        speciesId,
        speciesName: SPECIES_BY_ID.get(speciesId)?.name ?? speciesId,
        deaths: count,
        shareOfFloorDeaths: safeDiv(count, deaths),
      }));

    deathsByFloor.push({
      floor: f,
      enteredRuns,
      deaths,
      floorMortalityRate: safeDiv(deaths, enteredRuns),
      cumulativeSurvivalRate: safeDiv(survived, runs),
      topKillers,
    });
  }

  const milestoneRates: Record<FunnelMilestoneId, number> = {
    entered_f1: safeDiv(milestoneCounts.entered_f1, runs),
    first_battle: safeDiv(milestoneCounts.first_battle, runs),
    first_skill_cast: safeDiv(milestoneCounts.first_skill_cast, runs),
    first_party_switch: safeDiv(milestoneCounts.first_party_switch, runs),
    first_pact_attempted: safeDiv(milestoneCounts.first_pact_attempted, runs),
    first_pact_succeeded: safeDiv(milestoneCounts.first_pact_succeeded, runs),
    first_relic_claimed: safeDiv(milestoneCounts.first_relic_claimed, runs),
    f1_cleared_f2_entered: safeDiv(milestoneCounts.f1_cleared_f2_entered, runs),
    f2_cleared_f3_entered: safeDiv(milestoneCounts.f2_cleared_f3_entered, runs),
    f5_victory: safeDiv(milestoneCounts.f5_victory, runs),
  };

  const archetypeStateHash = fnv1aHash(
    `${safeArchetype}|N=${String(runs)}|MF=${String(safeMaxFloors)}|${runHashEntries.join(',')}`,
  );

  return {
    archetype: safeArchetype,
    label: getArchetypeLabel(safeArchetype),
    runs,
    clearCount,
    gameoverCount,
    timeoutCount,
    f1ClearRate: safeDiv(f1Clears, runs),
    f2ClearRate: safeDiv(f2Clears, runs),
    f3ClearRate: safeDiv(f3Clears, runs),
    f5ClearRate: safeDiv(f5Clears, runs),
    avgMaxFloor: safeDiv(totalMaxFloor, runs),
    avgBattlesWon: safeDiv(totalBattlesWon, runs),
    avgSteps: safeDiv(totalSteps, runs),
    avgRelics: safeDiv(totalRelics, runs),
    avgPactsAttempted: safeDiv(totalPactsAttempted, runs),
    avgPactsSucceeded: safeDiv(totalPactsSucceeded, runs),
    pactSuccessRate: safeDiv(totalPactsSucceeded, totalPactsAttempted),
    deathsByFloor,
    milestoneCounts,
    milestoneRates,
    archetypeStateHash,
  };
}

export function computeNoviceFunnelReportHash(
  reportBody: Omit<NoviceFunnelBenchmarkReport, 'reportHash'>,
): string {
  if (reportBody == null || typeof reportBody !== 'object') {
    return fnv1aHash('');
  }
  try {
    const serialized = JSON.stringify(reportBody);
    return fnv1aHash(typeof serialized === 'string' ? serialized : '');
  } catch {
    return fnv1aHash('');
  }
}

export function runNoviceFunnelBenchmark(
  options?: NoviceFunnelBenchmarkOptions,
): NoviceFunnelBenchmarkReport {
  const normalized = normalizeBenchmarkOptions(options);
  const seeds = createSeedSequence(normalized.seedStart, normalized.runs);

  const archetypeMetrics: ArchetypeFunnelMetrics[] = [];
  for (const archetype of normalized.archetypes) {
    const results: NoviceRunResult[] = [];
    for (const seed of seeds) {
      results.push(
        simulateNoviceRun(archetype, seed, {
          maxFloors: normalized.maxFloors,
          maxStepsPerRun: normalized.maxStepsPerRun,
          starterSpeciesIds: normalized.starterSpeciesIds,
        }),
      );
    }
    archetypeMetrics.push(aggregateArchetypeMetrics(archetype, results, normalized.maxFloors));
  }

  const reportBody: Omit<NoviceFunnelBenchmarkReport, 'reportHash'> = {
    version: 1,
    runs: normalized.runs,
    seedStart: normalized.seedStart,
    maxFloors: normalized.maxFloors,
    maxStepsPerRun: normalized.maxStepsPerRun,
    default11Enabled: true,
    starterSpeciesIds: normalized.starterSpeciesIds,
    archetypes: archetypeMetrics,
  };

  return {
    ...reportBody,
    reportHash: computeNoviceFunnelReportHash(reportBody),
  };
}

function formatPct(rate: number): string {
  const safeRate = typeof rate === 'number' && Number.isFinite(rate) ? rate : 0;
  return `${(safeRate * 100).toFixed(1)}%`;
}

function formatFixed(value: unknown, digits: number): string {
  const safeValue = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return safeValue.toFixed(digits);
}

function safeNonNegInt(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : fallback;
}

function formatTopKillersInline(killers: readonly KillerSpeciesEntry[] | null | undefined): string {
  if (!Array.isArray(killers) || killers.length === 0) {
    return '-';
  }
  const formatted: string[] = [];
  for (const k of killers) {
    if (formatted.length >= 3) {
      break;
    }
    if (k == null || typeof k !== 'object') {
      continue;
    }
    const speciesId =
      typeof k.speciesId === 'string' && k.speciesId.length > 0 ? k.speciesId : 'unknown';
    const speciesName =
      typeof k.speciesName === 'string' && k.speciesName.length > 0 ? k.speciesName : speciesId;
    const deaths = safeNonNegInt(k.deaths, 0);
    formatted.push(`${speciesName}(\`${speciesId}\`)×${String(deaths)}`);
  }
  return formatted.length > 0 ? formatted.join(', ') : '-';
}

export function formatNoviceFunnelMarkdown(report: NoviceFunnelBenchmarkReport): string {
  const safeReport: Partial<NoviceFunnelBenchmarkReport> =
    report != null && typeof report === 'object' && !Array.isArray(report) ? report : {};
  const runs = safeNonNegInt(safeReport.runs, 0);
  const seedStart =
    typeof safeReport.seedStart === 'number' && Number.isFinite(safeReport.seedStart)
      ? Math.max(0, Math.trunc(safeReport.seedStart)) >>> 0
      : 0;
  const maxFloors = safeNonNegInt(safeReport.maxFloors, 0);
  const maxStepsPerRun = safeNonNegInt(safeReport.maxStepsPerRun, 0);
  const reportHash =
    typeof safeReport.reportHash === 'string' && safeReport.reportHash.length > 0
      ? safeReport.reportHash
      : '00000000';
  const starterSpeciesIds = Array.isArray(safeReport.starterSpeciesIds)
    ? safeReport.starterSpeciesIds.filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      )
    : [];
  const archetypes = Array.isArray(safeReport.archetypes)
    ? safeReport.archetypes.filter(
        (row): row is ArchetypeFunnelMetrics =>
          row != null && typeof row === 'object' && !Array.isArray(row),
      )
    : [];

  const lines: string[] = [];
  const seedEnd = runs > 0 ? (seedStart + runs - 1) >>> 0 : seedStart;
  const seedRangeLabel =
    runs > 0
      ? `${String(seedStart)}..${String(seedEnd)}`
      : `${String(seedStart)} (0 runs)`;

  lines.push(
    `# Nightcodex Novice Funnel Benchmark (N=${String(runs)}/archetype, Default-11, MaxFloors=${String(maxFloors)})`,
  );
  lines.push('');
  lines.push(`- **Report Hash (FNV-1a)**: \`${reportHash}\``);
  lines.push(`- **Seeds**: \`${seedRangeLabel}\` | **Max Steps/Run**: ${String(maxStepsPerRun)}`);
  lines.push(
    `- **Starter Party**: ${starterSpeciesIds.map((id) => `${SPECIES_BY_ID.get(id)?.name ?? id}(\`${id}\`)`).join(', ')}`,
  );
  lines.push('');

  lines.push('## 1. Archetype Progression Comparison');
  lines.push(
    '| Archetype | Runs | F1 Clear | F2 Clear | F3 Clear | 5F Clear | Avg Floor | Avg Wins | Avg Steps | Avg Relics | Pacts (Att/Suc, Rate) |',
  );
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const row of archetypes) {
    const archetypeId =
      typeof row.archetype === 'string' && row.archetype.length > 0 ? row.archetype : 'unknown';
    const rowRuns = safeNonNegInt(row.runs, 0);
    lines.push(
      `| \`${archetypeId}\` | ${String(rowRuns)} | ${formatPct(row.f1ClearRate)} | ${formatPct(row.f2ClearRate)} | ${formatPct(row.f3ClearRate)} | ${formatPct(row.f5ClearRate)} | ${formatFixed(row.avgMaxFloor, 2)} | ${formatFixed(row.avgBattlesWon, 2)} | ${formatFixed(row.avgSteps, 1)} | ${formatFixed(row.avgRelics, 2)} | ${formatFixed(row.avgPactsAttempted, 2)} / ${formatFixed(row.avgPactsSucceeded, 2)} (${formatPct(row.pactSuccessRate)}) |`,
    );
  }
  lines.push('');

  lines.push('## 2. Funnel Milestone Completion Rates');
  const milestoneHeader = [
    '| Milestone |',
    ...archetypes.map(
      (a) =>
        ` \`${typeof a.archetype === 'string' && a.archetype.length > 0 ? a.archetype : 'unknown'}\` |`,
    ),
  ].join('');
  const milestoneSep = ['|---|', ...archetypes.map(() => '---:|')].join('');
  lines.push(milestoneHeader);
  lines.push(milestoneSep);
  for (const milestoneId of FUNNEL_MILESTONE_IDS) {
    const cells = archetypes.map((a) => {
      const rate =
        a.milestoneRates != null && typeof a.milestoneRates === 'object'
          ? a.milestoneRates[milestoneId]
          : 0;
      return formatPct(rate);
    });
    lines.push(`| ${MILESTONE_LABELS[milestoneId]} (\`${milestoneId}\`) | ${cells.join(' | ')} |`);
  }
  lines.push('');

  lines.push('## 3. Per-Floor Deaths & Cliff Killers (F2 & F3 Spotlight)');
  lines.push(
    '| Archetype | Floor | Entered | Deaths | Floor Mortality | Top Killer Species |',
  );
  lines.push('|---|---:|---:|---:|---:|---|');
  for (const row of archetypes) {
    const archetypeId =
      typeof row.archetype === 'string' && row.archetype.length > 0 ? row.archetype : 'unknown';
    const deathsByFloor = Array.isArray(row.deathsByFloor) ? row.deathsByFloor : [];
    for (const floorRow of deathsByFloor) {
      if (floorRow == null || typeof floorRow !== 'object') {
        continue;
      }
      const floorNum = safeNonNegInt(floorRow.floor, 0);
      const floorTag =
        floorNum === 2 || floorNum === 3
          ? `**F${String(floorNum)}**`
          : `F${String(floorNum)}`;
      lines.push(
        `| \`${archetypeId}\` | ${floorTag} | ${String(safeNonNegInt(floorRow.enteredRuns, 0))} | ${String(safeNonNegInt(floorRow.deaths, 0))} | ${formatPct(floorRow.floorMortalityRate)} | ${formatTopKillersInline(floorRow.topKillers)} |`,
      );
    }
  }

  return lines.join('\n');
}

const KNOWN_EXACT_FLAGS = new Set<string>(['--json', '--help', '-h']);
const KNOWN_PREFIX_FLAGS = [
  '--runs=',
  '--seedStart=',
  '--seed=',
  '--maxStepsPerRun=',
  '--max-steps=',
  '--maxFloors=',
  '--max-floors=',
  '--archetypes=',
] as const;

function parseNumberFlag(rawValue: string): number {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return Number.NaN;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : Number.NaN;
}

export function parseNoviceFunnelCliArgs(args: readonly string[]): ParsedCliArgs {
  let runs: number | undefined;
  let seedStart: number | undefined;
  let maxStepsPerRun: number | undefined;
  let maxFloors: number | undefined;
  let archetypes: NoviceArchetypeId[] | undefined;
  let json = false;
  let help = false;
  const unknownFlags: string[] = [];

  if (Array.isArray(args)) {
    for (const arg of args) {
      if (typeof arg !== 'string') {
        continue;
      }
      if (arg === '--json') {
        json = true;
        continue;
      }
      if (arg === '--help' || arg === '-h') {
        help = true;
        continue;
      }
      if (arg.startsWith('--runs=')) {
        runs = parseNumberFlag(arg.slice('--runs='.length));
        continue;
      }
      if (arg.startsWith('--seedStart=')) {
        seedStart = parseNumberFlag(arg.slice('--seedStart='.length));
        continue;
      }
      if (arg.startsWith('--seed=')) {
        seedStart = parseNumberFlag(arg.slice('--seed='.length));
        continue;
      }
      if (arg.startsWith('--maxStepsPerRun=')) {
        maxStepsPerRun = parseNumberFlag(arg.slice('--maxStepsPerRun='.length));
        continue;
      }
      if (arg.startsWith('--max-steps=')) {
        maxStepsPerRun = parseNumberFlag(arg.slice('--max-steps='.length));
        continue;
      }
      if (arg.startsWith('--maxFloors=')) {
        maxFloors = parseNumberFlag(arg.slice('--maxFloors='.length));
        continue;
      }
      if (arg.startsWith('--max-floors=')) {
        maxFloors = parseNumberFlag(arg.slice('--max-floors='.length));
        continue;
      }
      if (arg.startsWith('--archetypes=')) {
        const parsed = arg
          .slice('--archetypes='.length)
          .split(',')
          .map((part) => part.trim())
          .filter((part): part is NoviceArchetypeId => isNoviceArchetypeId(part));
        if (parsed.length > 0) {
          archetypes = parsed;
        }
        continue;
      }
      if (
        !KNOWN_EXACT_FLAGS.has(arg) &&
        !KNOWN_PREFIX_FLAGS.some((prefix) => arg.startsWith(prefix))
      ) {
        unknownFlags.push(arg);
      }
    }
  }

  return {
    options: {
      ...(runs !== undefined ? { runs } : {}),
      ...(seedStart !== undefined ? { seedStart } : {}),
      ...(maxStepsPerRun !== undefined ? { maxStepsPerRun } : {}),
      ...(maxFloors !== undefined ? { maxFloors } : {}),
      ...(archetypes !== undefined ? { archetypes } : {}),
    },
    json,
    help,
    unknownFlags,
  };
}

export function formatNoviceFunnelHelp(): string {
  return [
    'Nightcodex Deterministic Headless Novice Funnel Benchmark (onboarding-funnel-bench.ts)',
    '',
    'Usage:',
    '  node --import ./tools/balance/ts-loader.mjs tools/balance/onboarding-funnel-bench.ts [options]',
    '',
    'Options:',
    `  --runs=<N>              Runs per archetype (default ${String(DEFAULT_RUNS)}; 0..${String(MAX_BOUNDED_RUNS)})`,
    `  --seedStart=<N>         Starting seed (default ${String(DEFAULT_SEED_START)}; alias --seed=<N>)`,
    `  --maxStepsPerRun=<N>    Step cap per run (default ${String(DEFAULT_MAX_STEPS_PER_RUN)}; alias --max-steps=<N>)`,
    `  --maxFloors=<N>         Dungeon floor depth (default ${String(DEFAULT_MAX_FLOORS)}; alias --max-floors=<N>)`,
    '  --archetypes=<list>     Comma-separated subset of blind_j,explorer_no_pact,guided_pact_and_switch',
    '  --json                  Emit deterministic machine-readable JSON report (no wall-clock fields)',
    '  -h, --help              Show this usage message',
    '',
    'Examples:',
    '  node --import ./tools/balance/ts-loader.mjs tools/balance/onboarding-funnel-bench.ts --runs=20',
    '  node --import ./tools/balance/ts-loader.mjs tools/balance/onboarding-funnel-bench.ts --runs=50 --seedStart=1001 --json',
    '',
  ].join('\n');
}

function runCli(): void {
  const parsed = parseNoviceFunnelCliArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(formatNoviceFunnelHelp());
    return;
  }
  if (parsed.unknownFlags.length > 0) {
    console.error(`Unknown flag(s): ${parsed.unknownFlags.join(', ')}`);
    console.error('Run with --help to see supported options.');
    process.exitCode = 2;
    return;
  }

  const report = runNoviceFunnelBenchmark(parsed.options);
  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(formatNoviceFunnelMarkdown(report));
}

function isMainModule(): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined) {
    return false;
  }
  const resolvedEntry = resolve(entryArg);
  if (import.meta.url === pathToFileURL(resolvedEntry).href) {
    return true;
  }
  if (process.platform === 'win32') {
    const resolvedSelf = resolve(fileURLToPath(import.meta.url));
    return resolvedEntry.toLowerCase() === resolvedSelf.toLowerCase();
  }
  return false;
}

if (isMainModule()) {
  runCli();
}
