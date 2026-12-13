import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CODEX_DATASET,
  getElementMultiplier,
  type AffixDef,
  type BattleRow,
  type ClanId,
  type CodexDataset,
  type Element,
  type EncounterDef,
  type Rarity,
  type RelicCategory,
  type RelicDef,
  type RelicModifier,
  type SkillDef,
  type SkillEffect,
  type SpeciesDef,
  type StatusId,
} from '../../src/data/index';

export interface SeededRng {
  next(): number;
  nextInt(maxExclusive: number): number;
  pick<T>(items: readonly T[]): T;
  pickWeighted<T>(items: readonly T[], weightOf: (item: T) => number): T;
}

export function createRng(seed: number): SeededRng {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const nextInt = (maxExclusive: number): number => {
    if (maxExclusive <= 1) {
      return 0;
    }
    return Math.floor(next() * maxExclusive);
  };

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new Error('Cannot pick from an empty array.');
    }
    const idx = nextInt(items.length);
    const chosen = items[idx];
    if (chosen === undefined) {
      throw new Error(`Invalid RNG index ${idx}.`);
    }
    return chosen;
  };

  const pickWeighted = <T>(items: readonly T[], weightOf: (item: T) => number): T => {
    if (items.length === 0) {
      throw new Error('Cannot weighted-pick from an empty array.');
    }
    let total = 0;
    for (const item of items) {
      total += Math.max(0, weightOf(item));
    }
    if (total <= 0) {
      return pick(items);
    }
    let roll = next() * total;
    for (const item of items) {
      roll -= Math.max(0, weightOf(item));
      if (roll <= 0) {
        return item;
      }
    }
    const last = items[items.length - 1];
    if (last === undefined) {
      throw new Error('Unexpected empty array in pickWeighted.');
    }
    return last;
  };

  return { next, nextInt, pick, pickWeighted };
}

export function fnv1aHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + i) & 0xffff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

const MAX_SEED_RANGE_COUNT = 1_000_000;
const MAX_SIM_FLOOR = 100;
const MIN_CODEX_COMPLETION_BONUS = 0;
const MAX_CODEX_COMPLETION_BONUS = 10;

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

function assertValidDatasetObject(dataset: unknown): void {
  if (dataset === null || typeof dataset !== 'object' || Array.isArray(dataset)) {
    throw new RangeError('Invalid dataset: expected a non-null CodexDataset object.');
  }
}

export function createSeedRange(start: number, count: number): number[] {
  if (!Number.isSafeInteger(start)) {
    throw new RangeError(`Invalid startSeed: ${safeFormatValue(start)}. Expected a safe integer.`);
  }
  if (!Number.isInteger(count) || count < 0 || count > MAX_SEED_RANGE_COUNT) {
    throw new RangeError(
      `Invalid count: ${safeFormatValue(count)}. Expected an integer in [0, ${String(MAX_SEED_RANGE_COUNT)}].`,
    );
  }
  if (count > 0 && start > Number.MAX_SAFE_INTEGER - (count - 1)) {
    throw new RangeError(
      `Seed range starting at ${String(start)} with count ${String(count)} exceeds safe integer bounds.`,
    );
  }
  const seeds: number[] = [];
  for (let i = 0; i < count; i += 1) {
    seeds.push(start + i);
  }
  return seeds;
}

export interface BondBreakdown {
  readonly baseRate: number;
  readonly weaknessBonus: number;
  readonly sameClanBonus: number;
  readonly hostilityPenalty: number;
  readonly relicBonus: number;
  readonly affixBonus: number;
  readonly rawChance: number;
  readonly clampedChance: number;
}

export interface BondEvaluation {
  readonly chance: number;
  readonly conditionMet: boolean;
  readonly breakdown: BondBreakdown;
}

export interface BondTargetSnapshot {
  readonly species: SpeciesDef;
  readonly hp: number;
  readonly maxHp: number;
  readonly hostility: number;
  readonly statuses: Readonly<Record<StatusId, number>>;
  readonly shieldBroken: boolean;
  readonly hitByElements: ReadonlySet<Element>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function evaluateBondChance(
  target: BondTargetSnapshot,
  sameClanCount: number,
  _floor: number,
  relicBondBonus: number,
  affixBondBonus = 0,
): BondEvaluation {
  const baseRate = target.species.baseBondRate;
  const weaknessBonus = target.statuses.weakness * 0.08;
  const sameClanBonus = sameClanCount * 0.08;
  const hostilityPenalty = target.hostility * 0.005;
  const rawChance =
    baseRate + weaknessBonus + sameClanBonus - hostilityPenalty + relicBondBonus + affixBondBonus;
  const clampedChance = clamp(rawChance, 0.05, 0.95);

  let conditionMet = true;
  const cond = target.species.bondCondition;
  if (cond !== undefined) {
    switch (cond.type) {
      case 'shield_broken':
        conditionMet = target.shieldBroken;
        break;
      case 'min_weakness':
        conditionMet = target.statuses.weakness >= cond.stacks;
        break;
      case 'hp_below_pct':
        conditionMet = target.maxHp > 0 && target.hp * 100 < target.maxHp * cond.pct;
        break;
      case 'element_counter_hit':
        conditionMet = target.hitByElements.has(cond.element);
        break;
    }
  }

  return {
    chance: conditionMet ? clampedChance : 0,
    conditionMet,
    breakdown: {
      baseRate,
      weaknessBonus,
      sameClanBonus,
      hostilityPenalty,
      relicBonus: relicBondBonus,
      affixBonus: affixBondBonus,
      rawChance,
      clampedChance,
    },
  };
}

export function applyBondFailure(target: { hostility: number; rageMult: number }): void {
  target.hostility += 15;
  target.rageMult = Number((target.rageMult * 1.1).toFixed(4));
}

export interface SimRunOptions {
  readonly maxFloor?: number;
  readonly codexCompletionBonus?: number;
  readonly recordTrace?: boolean;
  readonly startingSpeciesIds?: readonly [string, string, string];
  readonly startingRelicIds?: readonly string[];
}

export interface RunBattleSummary {
  readonly floor: number;
  readonly encounterId: string;
  readonly kind: 'normal' | 'elite' | 'boss';
  readonly outcome: 'win' | 'loss' | 'evade';
  readonly turns: number;
  readonly bondAttempts: number;
  readonly bondSuccesses: number;
}

export interface RunResult {
  readonly seed: number;
  readonly cleared: boolean;
  readonly floorReached: number;
  readonly maxFloor: number;
  readonly diedOnFloor: number | null;
  readonly startingSpeciesIds: readonly string[];
  readonly squadSpeciesIds: readonly string[];
  readonly acquiredRelicIds: readonly string[];
  readonly bondedSpeciesIds: readonly string[];
  readonly battles: readonly RunBattleSummary[];
  readonly totalTurns: number;
  readonly bondAttempts: number;
  readonly bondSuccesses: number;
  readonly speciesDamageDealt: Readonly<Record<string, number>>;
  readonly speciesActiveTurns: Readonly<Record<string, number>>;
  readonly skillUseCount: Readonly<Record<string, number>>;
  readonly skillDamageDealt: Readonly<Record<string, number>>;
  readonly trace: readonly string[];
  readonly runHash: string;
}

export interface SpeciesReportRow {
  readonly id: string;
  readonly name: string;
  readonly clan: ClanId;
  readonly rarity: Rarity;
  readonly picks: number;
  readonly pickRate: number;
  readonly wins: number;
  readonly winRate: number;
  readonly winRateDelta: number;
  readonly onFieldRuns: number;
  readonly onFieldRate: number;
  readonly onFieldWins: number;
  readonly onFieldWinRate: number;
  readonly onFieldWinContrib: number;
  readonly avgOnFieldTurns: number;
  readonly avgDamageDealt: number;
}

export interface RelicReportRow {
  readonly id: string;
  readonly name: string;
  readonly category: RelicCategory;
  readonly picks: number;
  readonly pickRate: number;
  readonly wins: number;
  readonly winRate: number;
  readonly winRateDelta: number;
  readonly percentile: number;
}

export interface SkillReportRow {
  readonly id: string;
  readonly name: string;
  readonly clan: ClanId | 'universal';
  readonly useCount: number;
  readonly avgDamage: number;
}

export interface BalanceFlag {
  readonly kind:
    | 'unused_species'
    | 'dominant_species'
    | 'weak_species'
    | 'unused_relic'
    | 'dominant_relic'
    | 'weak_relic'
    | 'unused_skill';
  readonly targetId: string;
  readonly message: string;
}

export interface FloorReportRow {
  readonly floor: number;
  readonly enteredRuns: number;
  readonly deathsOnFloor: number;
  readonly floorMortalityRate: number;
  readonly cumulativeSurvivalRate: number;
}

export interface BatchReport {
  readonly seedCount: number;
  readonly maxFloor: number;
  readonly resultHash: string;
  readonly floor3MortalityRate: number;
  readonly clearRate: number;
  readonly starterOnFieldBaselineWinRate: number;
  readonly avgFloorReached: number;
  readonly avgTurnsPerBattle: number;
  readonly bondAttemptRate: number;
  readonly bondSuccessRate: number;
  readonly floorStats: readonly FloorReportRow[];
  readonly speciesStats: readonly SpeciesReportRow[];
  readonly relicStats: readonly RelicReportRow[];
  readonly skillStats: readonly SkillReportRow[];
  readonly bottomSpecies: readonly SpeciesReportRow[];
  readonly bottomRelics: readonly RelicReportRow[];
  readonly flags: readonly BalanceFlag[];
}

interface CombatUnit {
  readonly side: 'player' | 'enemy';
  readonly slotIndex: number;
  readonly species: SpeciesDef;
  readonly affixes: readonly AffixDef[];
  readonly skills: readonly SkillDef[];
  row: BattleRow;
  maxHp: number;
  hp: number;
  baseAtk: number;
  baseDef: number;
  baseSpd: number;
  powerScale: number;
  rageMult: number;
  shield: number;
  shieldBroken: boolean;
  charge: number;
  hostility: number;
  bondFailCount: number;
  bonded: boolean;
  pendingEchoDamage: number;
  onHitTriggeredThisTurn: boolean;
  readonly statuses: Record<StatusId, number>;
  readonly cooldowns: Map<string, number>;
  readonly hitByElements: Set<Element>;
  readonly usedAffixStatusBonus: Set<string>;
}

function createEmptyStatuses(): Record<StatusId, number> {
  return {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
    weakness: 0,
    vulnerable: 0,
    charge_lock: 0,
  };
}

interface RelicAggregates {
  readonly allModifiers: readonly RelicModifier[];
  readonly incomingDamageMult: number;
  readonly maxHpMult: number;
  readonly startShield: number;
  readonly startCharge: number;
  readonly bondRateBonus: number;
  readonly hostilityDelta: number;
  readonly healBetweenFloors: number;
  readonly evadeCostDelta: number;
  readonly selfHpCostMult: number;
  readonly weaknessOnBreak: number;
}

function aggregateRelics(relics: readonly RelicDef[]): RelicAggregates {
  const allModifiers: RelicModifier[] = [];
  for (const relic of relics) {
    allModifiers.push(relic.benefit);
    allModifiers.push(relic.drawback);
  }

  let incomingDamageMult = 1;
  let maxHpMult = 1;
  let startShield = 0;
  let startCharge = 0;
  let bondRateBonus = 0;
  let hostilityDelta = 0;
  let healBetweenFloors = 0;
  let evadeCostDelta = 0;
  let selfHpCostMult = 1;
  let weaknessOnBreak = 0;

  for (const mod of allModifiers) {
    switch (mod.type) {
      case 'incoming_damage_mult':
        incomingDamageMult *= mod.value;
        break;
      case 'max_hp_mult':
        maxHpMult *= mod.value;
        break;
      case 'start_shield':
        startShield += mod.value;
        break;
      case 'start_charge':
        startCharge += mod.value;
        break;
      case 'bond_rate_bonus':
        bondRateBonus += mod.value;
        break;
      case 'hostility_delta':
        hostilityDelta += mod.value;
        break;
      case 'heal_between_floors':
        healBetweenFloors += mod.value;
        break;
      case 'evade_cost_delta':
        evadeCostDelta += mod.value;
        break;
      case 'self_hp_cost_mult':
        selfHpCostMult *= mod.value;
        break;
      case 'weakness_on_break':
        weaknessOnBreak += mod.value;
        break;
      case 'damage_mult':
      case 'clan_status_bonus':
      case 'echo_ratio_bonus':
        break;
    }
  }

  return {
    allModifiers,
    incomingDamageMult,
    maxHpMult,
    startShield,
    startCharge,
    bondRateBonus,
    hostilityDelta,
    healBetweenFloors,
    evadeCostDelta,
    selfHpCostMult,
    weaknessOnBreak,
  };
}

function getScopedDamageMult(
  relicAgg: RelicAggregates,
  clan: ClanId,
  element: Element,
  isDetonation = false,
): number {
  let mult = 1;
  for (const mod of relicAgg.allModifiers) {
    if (mod.type !== 'damage_mult') {
      continue;
    }
    const isGlobal = mod.clan === undefined && mod.element === undefined;
    if (isGlobal && isDetonation && mod.value < 1) {
      continue;
    }
    if (mod.clan !== undefined && mod.clan !== clan) {
      continue;
    }
    if (mod.element !== undefined && mod.element !== element) {
      continue;
    }
    mult *= mod.value;
  }
  return mult;
}

function getClanStatusBonus(
  relicAgg: RelicAggregates,
  clan: ClanId,
  statusId: StatusId,
): number {
  let bonus = 0;
  for (const mod of relicAgg.allModifiers) {
    if (mod.type !== 'clan_status_bonus') {
      continue;
    }
    if (mod.clan !== undefined && mod.clan !== clan) {
      continue;
    }
    if (mod.statusId !== undefined && mod.statusId !== statusId) {
      continue;
    }
    bonus += mod.value;
  }
  return bonus;
}

function getEchoRatioBonus(relicAgg: RelicAggregates, clan: ClanId): number {
  let bonus = 0;
  for (const mod of relicAgg.allModifiers) {
    if (mod.type !== 'echo_ratio_bonus') {
      continue;
    }
    if (mod.clan !== undefined && mod.clan !== clan) {
      continue;
    }
    bonus += mod.value;
  }
  return bonus;
}

function buildSkillsForSpecies(
  species: SpeciesDef,
  skillMap: ReadonlyMap<string, SkillDef>,
): readonly SkillDef[] {
  const list: SkillDef[] = [];
  for (const id of species.skillIds) {
    const skill = skillMap.get(id);
    if (skill !== undefined) {
      list.push(skill);
    }
  }
  return list;
}

function rollAffixesForBeast(dataset: CodexDataset, rng: SeededRng): readonly AffixDef[] {
  if (dataset.affixes.length === 0) {
    return [];
  }
  const count = rng.next() < 0.45 && dataset.affixes.length >= 2 ? 2 : 1;
  const chosen: AffixDef[] = [];
  const used = new Set<string>();
  for (let i = 0; i < count; i += 1) {
    const pool = dataset.affixes.filter((a) => !used.has(a.id));
    if (pool.length === 0) {
      break;
    }
    const picked = rng.pickWeighted(pool, (a) => {
      if (a.rarity === 'common') return 5;
      if (a.rarity === 'uncommon') return 3;
      return 1.5;
    });
    used.add(picked.id);
    chosen.push(picked);
  }
  return chosen;
}

function createPlayerUnit(
  slotIndex: number,
  species: SpeciesDef,
  affixes: readonly AffixDef[],
  skillMap: ReadonlyMap<string, SkillDef>,
  codexBonus: number,
): CombatUnit {
  let hp = species.stats.hp;
  let atk = species.stats.atk;
  let def = species.stats.def;
  let spd = species.stats.spd;

  let hpPct = codexBonus;
  let atkPct = codexBonus;
  let defPct = codexBonus;
  let spdPct = 0;

  for (const affix of affixes) {
    hp += affix.statMods.hp ?? 0;
    atk += affix.statMods.atk ?? 0;
    def += affix.statMods.def ?? 0;
    spd += affix.statMods.spd ?? 0;
    hpPct += affix.statPctMods?.hp ?? 0;
    atkPct += affix.statPctMods?.atk ?? 0;
    defPct += affix.statPctMods?.def ?? 0;
    spdPct += affix.statPctMods?.spd ?? 0;
  }

  const maxHp = Math.max(24, Math.round(hp * (1 + hpPct)));
  return {
    side: 'player',
    slotIndex,
    species,
    affixes,
    skills: buildSkillsForSpecies(species, skillMap),
    row: species.preferredRow,
    maxHp,
    hp: maxHp,
    baseAtk: Math.max(4, Math.round(atk * (1 + atkPct))),
    baseDef: Math.max(2, Math.round(def * (1 + defPct))),
    baseSpd: Math.max(2, Math.round(spd * (1 + spdPct))),
    powerScale: 1,
    rageMult: 1,
    shield: (species.startingShield ?? 0) + getAffixStartingShieldBonus(affixes),
    shieldBroken: false,
    charge: 0,
    hostility: 0,
    bondFailCount: 0,
    bonded: false,
    pendingEchoDamage: 0,
    onHitTriggeredThisTurn: false,
    statuses: createEmptyStatuses(),
    cooldowns: new Map<string, number>(),
    hitByElements: new Set<Element>(),
    usedAffixStatusBonus: new Set<StatusId>(),
  };
}

function createEnemyUnit(
  slotIndex: number,
  species: SpeciesDef,
  row: BattleRow,
  levelScale: number,
  extraShield: number,
  hostilityDelta: number,
  skillMap: ReadonlyMap<string, SkillDef>,
): CombatUnit {
  const maxHp = Math.max(20, Math.round(species.stats.hp * levelScale));
  const shield = Math.max(0, Math.round((species.startingShield ?? 0) * levelScale) + extraShield);
  return {
    side: 'enemy',
    slotIndex,
    species,
    affixes: [],
    skills: buildSkillsForSpecies(species, skillMap),
    row,
    maxHp,
    hp: maxHp,
    baseAtk: Math.max(4, Math.round(species.stats.atk * levelScale)),
    baseDef: Math.max(2, Math.round(species.stats.def * levelScale)),
    baseSpd: Math.max(2, Math.round(species.stats.spd * (0.9 + 0.1 * levelScale))),
    powerScale: levelScale,
    rageMult: 1,
    shield,
    shieldBroken: false,
    charge: 0,
    hostility: Math.max(0, species.baseHostility + hostilityDelta),
    bondFailCount: 0,
    bonded: false,
    pendingEchoDamage: 0,
    onHitTriggeredThisTurn: false,
    statuses: createEmptyStatuses(),
    cooldowns: new Map<string, number>(),
    hitByElements: new Set<Element>(),
    usedAffixStatusBonus: new Set<StatusId>(),
  };
}

function isAlive(unit: CombatUnit): boolean {
  return unit.hp > 0 && !unit.bonded;
}

function effectiveAtk(unit: CombatUnit): number {
  return unit.baseAtk * unit.rageMult;
}

function effectiveDef(unit: CombatUnit): number {
  const raw = unit.baseDef * unit.rageMult;
  const corrodeShred = Math.min(raw * 0.6, unit.statuses.corrode * 1.5);
  return Math.max(1, raw - corrodeShred);
}

function effectiveSpd(unit: CombatUnit): number {
  const sealSlow = unit.statuses.seal >= 3 ? Math.min(4, unit.statuses.seal - 2) : 0;
  return Math.max(1, unit.baseSpd - sealSlow);
}

export function computeRawSkillDamage(
  attackerAtk: number,
  basePower: number,
  powerScale = 1,
): number {
  const atkCoeff = Math.min(0.65, (basePower / 16) * 0.65);
  return basePower * powerScale + attackerAtk * atkCoeff;
}

function scaleSupportPoints(unit: CombatUnit, power: number): number {
  return Math.max(1, Math.round(power * unit.powerScale));
}

function getAffixStartingShieldBonus(affixes: readonly AffixDef[]): number {
  let bonus = 0;
  for (const affix of affixes) {
    if (affix.bonusTag === 'guard') {
      bonus += 6;
    }
  }
  return bonus;
}

function getAffixBondBonus(unit: CombatUnit): number {
  let bonus = 0;
  for (const affix of unit.affixes) {
    if (affix.bonusTag === 'bond') {
      bonus += 0.05;
    }
  }
  return bonus;
}

function consumeAffixStatusBonus(unit: CombatUnit, statusId: StatusId): number {
  let bonus = 0;
  for (const affix of unit.affixes) {
    if (affix.bonusStatus === statusId && !unit.usedAffixStatusBonus.has(affix.id)) {
      unit.usedAffixStatusBonus.add(affix.id);
      bonus += 1;
    }
  }
  return bonus;
}

function getDatasetMaxFloor(dataset: CodexDataset): number {
  let maxFloor = 1;
  for (const enc of dataset.encounters) {
    if (enc.floorMax > maxFloor) {
      maxFloor = enc.floorMax;
    }
  }
  return maxFloor;
}

interface FloorEncounterBuckets {
  readonly covering: readonly EncounterDef[];
  readonly normals: readonly EncounterDef[];
  readonly elites: readonly EncounterDef[];
  readonly nonBosses: readonly EncounterDef[];
  readonly bosses: readonly EncounterDef[];
}

interface DatasetIndex {
  readonly datasetMaxFloor: number;
  readonly speciesMap: ReadonlyMap<string, SpeciesDef>;
  readonly skillMap: ReadonlyMap<string, SkillDef>;
  readonly relicMap: ReadonlyMap<string, RelicDef>;
  readonly floorBuckets: Map<number, FloorEncounterBuckets>;
}

let canonicalDatasetIndex: DatasetIndex | undefined;

function buildFloorEncounterBuckets(
  dataset: CodexDataset,
  floor: number,
): FloorEncounterBuckets {
  const covering: EncounterDef[] = [];
  const normals: EncounterDef[] = [];
  const elites: EncounterDef[] = [];
  const nonBosses: EncounterDef[] = [];
  const bosses: EncounterDef[] = [];
  for (const e of dataset.encounters) {
    if (e.floorMin <= floor && floor <= e.floorMax) {
      covering.push(e);
      if (e.kind === 'boss') {
        bosses.push(e);
      } else {
        nonBosses.push(e);
        if (e.kind === 'normal') {
          normals.push(e);
        } else if (e.kind === 'elite') {
          elites.push(e);
        }
      }
    }
  }
  return { covering, normals, elites, nonBosses, bosses };
}

export function usesCanonicalIndexedTables(dataset: CodexDataset): boolean {
  if (dataset === null || typeof dataset !== 'object' || Array.isArray(dataset)) {
    return false;
  }
  return (
    dataset === CODEX_DATASET ||
    (dataset.species === CODEX_DATASET.species &&
      dataset.skills === CODEX_DATASET.skills &&
      dataset.relics === CODEX_DATASET.relics &&
      dataset.encounters === CODEX_DATASET.encounters)
  );
}

function buildDatasetIndex(dataset: CodexDataset): DatasetIndex {
  const datasetMaxFloor = getDatasetMaxFloor(dataset);
  const speciesMap = new Map<string, SpeciesDef>();
  for (const sp of dataset.species) {
    if (!speciesMap.has(sp.id)) {
      speciesMap.set(sp.id, sp);
    }
  }
  const skillMap = new Map<string, SkillDef>();
  for (const sk of dataset.skills) {
    if (!skillMap.has(sk.id)) {
      skillMap.set(sk.id, sk);
    }
  }
  const relicMap = new Map<string, RelicDef>();
  for (const r of dataset.relics) {
    if (!relicMap.has(r.id)) {
      relicMap.set(r.id, r);
    }
  }
  return {
    datasetMaxFloor,
    speciesMap,
    skillMap,
    relicMap,
    floorBuckets: new Map<number, FloorEncounterBuckets>(),
  };
}

function getDatasetIndex(dataset: CodexDataset): DatasetIndex {
  if (!usesCanonicalIndexedTables(dataset)) {
    return buildDatasetIndex(dataset);
  }
  if (canonicalDatasetIndex === undefined) {
    canonicalDatasetIndex = buildDatasetIndex(CODEX_DATASET);
  }
  return canonicalDatasetIndex;
}

function getFloorEncounterBuckets(
  dataset: CodexDataset,
  index: DatasetIndex,
  floor: number,
): FloorEncounterBuckets {
  const cached = index.floorBuckets.get(floor);
  if (cached !== undefined) {
    return cached;
  }
  const built = buildFloorEncounterBuckets(dataset, floor);
  index.floorBuckets.set(floor, built);
  return built;
}

function draftStartingSquad(
  dataset: CodexDataset,
  rng: SeededRng,
  startingIds?: readonly [string, string, string],
  speciesMap?: ReadonlyMap<string, SpeciesDef>,
): readonly SpeciesDef[] {
  if (startingIds !== undefined) {
    let byId: ReadonlyMap<string, SpeciesDef>;
    if (speciesMap !== undefined) {
      byId = speciesMap;
    } else {
      const built = new Map<string, SpeciesDef>();
      for (const sp of dataset.species) {
        if (!built.has(sp.id)) {
          built.set(sp.id, sp);
        }
      }
      byId = built;
    }
    const resolved: SpeciesDef[] = [];
    for (const id of startingIds) {
      const sp = byId.get(id);
      if (sp === undefined) {
        throw new Error(`Unknown starting species ID "${String(id)}".`);
      }
      resolved.push(sp);
    }
    return resolved;
  }

  const squad: SpeciesDef[] = [];
  const used = new Set<string>();
  const targetSize = Math.min(3, dataset.species.length);

  for (let i = 0; i < targetSize; i += 1) {
    const pool = dataset.species.filter((sp) => !used.has(sp.id));
    if (pool.length === 0) {
      break;
    }
    const picked = rng.pickWeighted(pool, (sp) => {
      if (sp.rarity === 'common') return 4.5;
      if (sp.rarity === 'uncommon') return 3.0;
      if (sp.rarity === 'rare') return 1.4;
      return 0.5;
    });
    used.add(picked.id);
    squad.push(picked);
  }
  return squad;
}

function scoreRelicForSquad(
  relic: RelicDef,
  squad: readonly CombatUnit[],
  rng: SeededRng,
): number {
  const clanSet = new Set<ClanId>(squad.map((u) => u.species.clan));
  let score = 1.0 + rng.next() * 1.1;
  for (const tag of relic.synergyTags) {
    if (tag === 'corrode' || tag === 'seal' || tag === 'echo' || tag === 'ember') {
      if (clanSet.has(tag)) {
        score += 1.4;
      }
    }
  }
  if (relic.category === 'dungeon' || relic.category === 'bond') {
    score += 0.55;
  }
  return score;
}

const MAX_WEAKNESS_STACKS = 5;

/**
 * Pure-integer `hp_pct` cost aligned with `src/sim/battle/combat.ts` (`docs/API.md:204`)
 * and `adjustSkillHpCostByRelics` (`src/sim/battle/relics.ts:1079`).
 */
function computeIntegerHpPctCost(
  maxHp: number,
  costValue: number,
  selfHpCostMult: number,
): number {
  const baseHpCostBp = Math.max(0, Math.min(10000, Math.round(costValue * 10000)));
  const baseHpCost = Math.max(1, Math.floor((maxHp * baseHpCostBp) / 10000));
  const scaleBp = Math.max(2500, Math.min(20000, Math.round(selfHpCostMult * 10000)));
  return scaleBp === 10000
    ? baseHpCost
    : Math.max(1, Math.floor((baseHpCost * scaleBp + 5000) / 10000));
}

function isSkillAffordable(
  caster: CombatUnit,
  skill: SkillDef,
  primaryTarget: CombatUnit | undefined,
  selfHpCostMult: number,
): boolean {
  switch (skill.cost.type) {
    case 'none':
      return true;
    case 'charge':
      return caster.charge >= skill.cost.value;
    case 'hp_pct': {
      const hpCost = computeIntegerHpPctCost(caster.maxHp, skill.cost.value, selfHpCostMult);
      return caster.hp > hpCost;
    }
    case 'cooldown':
      return (caster.cooldowns.get(skill.id) ?? 0) === 0;
    case 'stacks': {
      const holder = skill.cost.from === 'self' ? caster : primaryTarget;
      if (holder === undefined) {
        return false;
      }
      return holder.statuses[skill.cost.statusId] >= skill.cost.value;
    }
  }
}

function isValidArrayLength(len: unknown): len is number {
  return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= 0xffffffff;
}

function resolveTargets(
  caster: CombatUnit,
  skill: SkillDef,
  allies: readonly CombatUnit[],
  enemies: readonly CombatUnit[],
  strictLiveParity = false,
): readonly CombatUnit[] {
  const livingAllies = allies.filter(isAlive);
  const livingEnemies = enemies.filter(isAlive);
  if (livingEnemies.length === 0 && skill.target.startsWith('enemy')) {
    return [];
  }

  switch (skill.target) {
    case 'self':
      return isAlive(caster) ? [caster] : [];
    case 'ally_all':
      return livingAllies;
    case 'enemy_all':
      return livingEnemies;
    case 'enemy_front': {
      const front = livingEnemies.filter((e) => e.row === 'front');
      if (strictLiveParity) {
        const firstFront = front[0] ?? livingEnemies[0];
        return firstFront !== undefined ? [firstFront] : [];
      }
      return front.length > 0 ? front : livingEnemies;
    }
    case 'enemy_back': {
      const back = livingEnemies.filter((e) => e.row === 'back');
      if (strictLiveParity) {
        const firstBack = back[0] ?? livingEnemies[0];
        return firstBack !== undefined ? [firstBack] : [];
      }
      return back.length > 0 ? back : livingEnemies;
    }
    case 'enemy_single': {
      const front = livingEnemies.filter((e) => e.row === 'front');
      const pool = front.length > 0 ? front : livingEnemies;
      const first = pool[0];
      return first !== undefined ? [first] : [];
    }
  }
}

interface BattleContext {
  readonly floor: number;
  readonly relicAgg: RelicAggregates;
  readonly playerSquad: CombatUnit[];
  activePlayerIndex: number;
  readonly enemies: CombatUnit[];
  readonly rng: SeededRng;
  readonly trace: string[];
  readonly recordTrace: boolean;
  readonly speciesDamageDealt: Record<string, number>;
  readonly speciesActiveTurns: Record<string, number>;
  readonly skillUseCount: Record<string, number>;
  readonly skillDamageDealt: Record<string, number>;
  bondAttempts: number;
  bondSuccesses: number;
  enemyAdvantageHits: number;
  readonly bondedSpecies: SpeciesDef[];
  // true in runStandaloneBattleTrace (strict 1:1 mirror of live src/sim/battle/*.ts: depth-2 passive
  // cascades, AoE waveHasLivingFront snapshot, alive-only sameClanCount, maxCharge=4, cooldown
  // same-turn protection & bench decay, syncEnemyRows promotion, maxPactAttempts=3 & enrage);
  // false in legacy calibrated simulateRun/runBattle (frozen startCharge=0 & rageMult=1.1 ruleset).
  readonly strictLiveParity: boolean;
  readonly newlyAppliedCooldowns?: Map<CombatUnit, Set<string>>;
}

const STRICT_MAX_CHARGE = 4;
const STRICT_MAX_PACT_ATTEMPTS = 3;

function syncEnemyRowsInPlace(ctx: BattleContext): void {
  if (!ctx.strictLiveParity) {
    return;
  }
  if (ctx.enemies.some((e) => isAlive(e) && e.row === 'front')) {
    return;
  }
  const firstLiving = ctx.enemies.find(isAlive);
  if (firstLiving !== undefined) {
    firstLiving.row = 'front';
  }
}

function tickUnitCooldowns(ctx: BattleContext, unit: CombatUnit): void {
  const newly = ctx.strictLiveParity ? ctx.newlyAppliedCooldowns?.get(unit) : undefined;
  for (const [skillId, cd] of unit.cooldowns.entries()) {
    if (newly !== undefined && newly.has(skillId)) {
      continue;
    }
    if (cd <= 1) {
      unit.cooldowns.delete(skillId);
    } else {
      unit.cooldowns.set(skillId, cd - 1);
    }
  }
}

function createCounterRecord(): Record<string, number> {
  return Object.create(null) as Record<string, number>;
}

function readCounterRecord(record: Readonly<Record<string, number>>, key: string): number {
  return Object.prototype.hasOwnProperty.call(record, key) ? (record[key] ?? 0) : 0;
}

function addDamageRecord(record: Record<string, number>, key: string, amount: number): void {
  record[key] = readCounterRecord(record, key) + amount;
}

function getActivePlayer(ctx: BattleContext): CombatUnit | undefined {
  const active = ctx.playerSquad[ctx.activePlayerIndex];
  if (active !== undefined && isAlive(active)) {
    return active;
  }
  const replacementIdx = ctx.playerSquad.findIndex(isAlive);
  if (replacementIdx === -1) {
    return undefined;
  }
  ctx.activePlayerIndex = replacementIdx;
  for (const [idx, member] of ctx.playerSquad.entries()) {
    member.row = idx === ctx.activePlayerIndex ? 'front' : 'back';
  }
  const replacement = ctx.playerSquad[replacementIdx];
  if (replacement !== undefined && ctx.enemies.some(isAlive)) {
    if (ctx.recordTrace) {
      ctx.trace.push(`  [Enter] ${replacement.species.name} 替补登场`);
    }
    triggerPassiveSkills(ctx, replacement, 'on_enter', ctx.enemies.find(isAlive), 0);
  }
  return replacement;
}

function triggerPassiveSkills(
  ctx: BattleContext,
  unit: CombatUnit,
  trigger: 'on_enter' | 'on_hit' | 'on_turn_end' | 'on_break',
  primaryOpponent: CombatUnit | undefined,
  depth: number,
): void {
  if (depth > 2 || !isAlive(unit)) {
    return;
  }
  if (ctx.strictLiveParity && trigger === 'on_hit' && unit.onHitTriggeredThisTurn) {
    return;
  }
  if (ctx.strictLiveParity && (!ctx.playerSquad.some(isAlive) || !ctx.enemies.some(isAlive))) {
    return;
  }
  const selfHpCostMult = unit.side === 'player' ? ctx.relicAgg.selfHpCostMult : 1;
  for (const skill of unit.skills) {
    if (!isAlive(unit)) {
      break;
    }
    if (ctx.strictLiveParity && trigger === 'on_hit' && unit.onHitTriggeredThisTurn) {
      break;
    }
    if (ctx.strictLiveParity && (!ctx.playerSquad.some(isAlive) || !ctx.enemies.some(isAlive))) {
      break;
    }
    if (skill.trigger !== trigger) {
      continue;
    }
    if (!isSkillAffordable(unit, skill, primaryOpponent, selfHpCostMult)) {
      continue;
    }
    if (ctx.strictLiveParity && trigger === 'on_hit') {
      unit.onHitTriggeredThisTurn = true;
    }
    // In strictLiveParity (runStandaloneBattleTrace), callers already pass depth + 1 for hit/break
    // cascades (and 0 for on_enter/on_turn_end), matching src/sim/battle/passives.ts (no double increment).
    // Legacy simulateRun/runBattle preserves depth + 1 to keep all 66 calibrated R1-Track C-1 curves intact.
    executeSkill(ctx, unit, skill, ctx.strictLiveParity ? depth : depth + 1, primaryOpponent);
  }
}

function getElementMultiplierBp(attack: Element, defender: Element): number {
  const mult = getElementMultiplier(attack, defender);
  if (mult > 1) return 13500;
  if (mult < 1) return 7500;
  return 10000;
}

function effectiveDefTenths(unit: CombatUnit): number {
  const rawDef = Math.max(0, Math.floor(unit.baseDef * unit.rageMult));
  const corrode = Math.max(0, Math.floor(unit.statuses.corrode));
  const shred10 = Math.min(rawDef * 6, corrode * 15);
  return Math.max(10, rawDef * 10 - shred10);
}

function applyDamageHit(
  ctx: BattleContext,
  attacker: CombatUnit,
  defender: CombatUnit,
  skill: SkillDef,
  basePower: number,
  pierceShield: boolean,
  depth: number,
  isDetonation = false,
  hasLivingFrontOverride?: boolean,
  defenderRowOverride?: BattleRow,
): number {
  if (!isAlive(defender)) {
    return 0;
  }

  // Canonical pure-integer (zero-float) hyperbolic damage formula aligned bit-for-bit with src/sim/battle/damage.ts
  const safeAtk = Math.max(0, Math.floor(effectiveAtk(attacker)));
  const safeBasePower = Math.max(0, Math.floor(basePower));
  const powerScaleBp = Math.max(1, Math.round(attacker.powerScale * 10000));
  const atkCoeffBp =
    safeBasePower >= 16 ? 6500 : Math.floor((safeBasePower * 6500) / 16);
  const rawSkillBp = safeBasePower * powerScaleBp + safeAtk * atkCoeffBp;

  const effDef10 = effectiveDefTenths(defender);
  let scaled = Math.floor((rawSkillBp * 400) / (400 + effDef10));

  const wuxingBp = getElementMultiplierBp(skill.element, defender.species.element);
  const hasLivingFront =
    defender.side === 'player'
      ? ctx.strictLiveParity
        ? hasLivingFrontOverride !== undefined
          ? hasLivingFrontOverride
          : ctx.playerSquad.some((u) => isAlive(u) && u.row === 'front')
        : false
      : ctx.strictLiveParity && hasLivingFrontOverride !== undefined
        ? hasLivingFrontOverride
        : ctx.enemies.some((e) => isAlive(e) && e.row === 'front');
  const effectiveDefenderRow =
    ctx.strictLiveParity && defenderRowOverride !== undefined ? defenderRowOverride : defender.row;
  const rowBp =
    effectiveDefenderRow === 'back' && hasLivingFront
      ? defender.side === 'player'
        ? skill.target === 'enemy_back'
          ? 10000
          : 6000
        : skill.target === 'enemy_all'
          ? 8500
          : ctx.strictLiveParity && skill.target !== 'enemy_back'
            ? 6000
            : 10000
      : 10000;

  scaled = Math.floor((scaled * wuxingBp) / 10000);
  scaled = Math.floor((scaled * rowBp) / 10000);

  const vulnStacks = Math.max(0, Math.floor(defender.statuses.vulnerable));
  if (vulnStacks > 0) {
    const vulnBp = 10000 + Math.min(4800, vulnStacks * 1200);
    scaled = Math.floor((scaled * vulnBp) / 10000);
  }

  const weakStacks = Math.max(0, Math.floor(attacker.statuses.weakness));
  if (weakStacks > 0) {
    const weakBp = 10000 - Math.min(3500, weakStacks * 700);
    scaled = Math.floor((scaled * weakBp) / 10000);
  }

  if (attacker.species.clan === 'ember' || skill.clan === 'ember') {
    const maxHp = Math.max(0, Math.floor(attacker.maxHp));
    const hp = Math.max(0, Math.min(maxHp, Math.floor(attacker.hp)));
    const missingHpBp = maxHp > 0 ? Math.floor(((maxHp - hp) * 10000) / maxHp) : 0;
    const emberStacks = Math.min(5, Math.max(0, Math.floor(attacker.statuses.ember)));
    const emberBp = 10000 + Math.floor((missingHpBp * 2500) / 10000) + emberStacks * 600;
    if (emberBp !== 10000) {
      scaled = Math.floor((scaled * emberBp) / 10000);
    }
  }

  const relicOffenseMult =
    attacker.side === 'player'
      ? getScopedDamageMult(ctx.relicAgg, attacker.species.clan, skill.element, isDetonation)
      : 1.0;
  const relicDefenseMult =
    defender.side === 'player' ? ctx.relicAgg.incomingDamageMult : 1.0;

  const offenseBp = Math.max(1, Math.round(relicOffenseMult * 10000));
  if (offenseBp !== 10000) {
    scaled = Math.floor((scaled * offenseBp) / 10000);
  }
  const defenseBp = Math.max(1, Math.round(relicDefenseMult * 10000));
  if (defenseBp !== 10000) {
    scaled = Math.floor((scaled * defenseBp) / 10000);
  }

  const finalDamage = Math.max(1, Math.floor((scaled + 5000) / 10000));
  defender.hitByElements.add(skill.element);
  if (defender.side === 'enemy' && wuxingBp > 10000) {
    ctx.enemyAdvantageHits += 1;
  }

  const hadShield = defender.shield > 0;
  let remaining = finalDamage;

  if (!pierceShield && defender.shield > 0) {
    const absorbed = Math.min(defender.shield, remaining);
    defender.shield -= absorbed;
    remaining -= absorbed;
  }

  const hpBefore = defender.hp;
  defender.hp = Math.max(0, defender.hp - remaining);
  const hpLost = hpBefore - defender.hp;

  if (attacker.side === 'player') {
    addDamageRecord(ctx.speciesDamageDealt, attacker.species.id, finalDamage);
    addDamageRecord(ctx.skillDamageDealt, skill.id, finalDamage);
  }

  const shieldBrokenNow = hadShield && defender.shield === 0;
  if (shieldBrokenNow) {
    defender.shieldBroken = true;
  }

  // Canonical Option B (aligned with src/sim/battle/effects.ts:501-506 & docs/API.md:118-121):
  // living enemy defenders receive NO free WuXing/shield-break weakness; only explicit skill/passive/relic/affix weakness (capped at 5).
  if (
    defender.side === 'enemy' &&
    isAlive(defender) &&
    shieldBrokenNow &&
    attacker.side === 'player'
  ) {
    const relicBreakWeakness = ctx.relicAgg.weaknessOnBreak;
    if (relicBreakWeakness > 0) {
      defender.statuses.weakness = Math.min(
        MAX_WEAKNESS_STACKS,
        defender.statuses.weakness + relicBreakWeakness,
      );
    }
  }

  const survivedWithHpDamage = hpLost > 0 && isAlive(defender);
  if (ctx.strictLiveParity && (shieldBrokenNow || survivedWithHpDamage)) {
    // Mirror src/sim/battle/effects.ts:620 + combat.ts:3053-3100 vs passives.ts:340-372:
    // active skills (skill.trigger === 'active') promote a fainted active player inside onImmediateBreakOrHit
    // before on_break/on_hit (or bail early on full party wipe), and re-check active liveness after passives;
    // passive skills (on_break/on_turn_end/on_enter) trigger hit/break cascades without mid-passive promotion.
    let breakTarget = defender;
    if (defender.side === 'player' && skill.trigger === 'active') {
      const prevActive = ctx.playerSquad[ctx.activePlayerIndex];
      if (prevActive === undefined || !isAlive(prevActive)) {
        const promoted = getActivePlayer(ctx);
        if (promoted === undefined) {
          return finalDamage;
        }
        if (defender === prevActive) {
          breakTarget = promoted;
        }
      }
    }
    if (shieldBrokenNow) {
      triggerPassiveSkills(ctx, attacker, 'on_break', breakTarget, depth + 1);
    }
    if (survivedWithHpDamage && isAlive(defender) && !defender.onHitTriggeredThisTurn) {
      triggerPassiveSkills(ctx, defender, 'on_hit', attacker, depth + 1);
    }
    if (defender.side === 'player' && skill.trigger === 'active') {
      const curActive = ctx.playerSquad[ctx.activePlayerIndex];
      if (curActive === undefined || !isAlive(curActive)) {
        getActivePlayer(ctx);
      }
    }
    return finalDamage;
  }

  if (shieldBrokenNow) {
    triggerPassiveSkills(ctx, attacker, 'on_break', defender, depth + 1);
  }

  // Legacy simulateRun/runBattle (!strictLiveParity) preserves pre-call onHitTriggeredThisTurn = true
  // alongside the calibrated depth + 1 double-increment boundary (L1160) to keep all 66 R1-Track C-1 curves intact.
  if (survivedWithHpDamage && !defender.onHitTriggeredThisTurn) {
    defender.onHitTriggeredThisTurn = true;
    triggerPassiveSkills(ctx, defender, 'on_hit', attacker, depth + 1);
  }

  return finalDamage;
}

function applyStatusEffect(
  ctx: BattleContext,
  caster: CombatUnit,
  target: CombatUnit,
  statusId: StatusId,
  baseStacks: number,
  precomputedAffixBonus?: number,
): void {
  if (!isAlive(target)) {
    return;
  }
  let stacks = baseStacks;
  if (caster.side === 'player') {
    stacks += getClanStatusBonus(ctx.relicAgg, caster.species.clan, statusId);
    stacks +=
      precomputedAffixBonus !== undefined
        ? precomputedAffixBonus
        : consumeAffixStatusBonus(caster, statusId);
  }
  const finalStacks = Math.max(1, Math.round(stacks));
  target.statuses[statusId] =
    statusId === 'weakness'
      ? Math.min(MAX_WEAKNESS_STACKS, target.statuses.weakness + finalStacks)
      : target.statuses[statusId] + finalStacks;
}

function dischargeEcho(ctx: BattleContext, source: CombatUnit, depth: number): void {
  if (!isAlive(source)) {
    return;
  }
  const pending = source.pendingEchoDamage;
  if (pending <= 0) {
    return;
  }
  // Clear pending echo BEFORE damage and on_break passives (matching src/sim/battle/effects.ts:1165)
  // so echo_knell_ring or other on_break passives that queue fresh echo are not wiped out.
  source.pendingEchoDamage = 0;

  const opponents =
    source.side === 'player'
      ? ctx.enemies.filter(isAlive)
      : (() => {
          const active = getActivePlayer(ctx);
          return active !== undefined ? [active] : [];
        })();

  if (opponents.length === 0) {
    return;
  }

  const ratioBonus =
    source.side === 'player' ? getEchoRatioBonus(ctx.relicAgg, source.species.clan) : 0;
  const rawEcho = Math.max(1, Math.round(pending * (1 + ratioBonus)));

  const target = opponents[0];
  if (target !== undefined) {
    const totalEcho =
      target.side === 'player'
        ? Math.max(1, Math.round(rawEcho * ctx.relicAgg.incomingDamageMult))
        : rawEcho;
    const hadShield = target.shield > 0;
    let rem = totalEcho;
    if (target.shield > 0) {
      const absorbed = Math.min(target.shield, rem);
      target.shield -= absorbed;
      rem -= absorbed;
    }
    target.hp = Math.max(0, target.hp - rem);
    if (source.side === 'player') {
      addDamageRecord(ctx.speciesDamageDealt, source.species.id, totalEcho);
    }
    if (ctx.strictLiveParity && target.side === 'player') {
      // Mirror src/sim/battle/combat.ts:3695-3724: when enemy EOT echo discharge faints the active player,
      // promote the bench replacement (firing on_enter BEFORE on_break and BEFORE enemy EOT transient decay),
      // bail immediately on party wipe, and only trigger on_break if source survived on_enter.
      let breakTarget = target;
      if (!isAlive(target)) {
        const prevActive = ctx.playerSquad[ctx.activePlayerIndex];
        const promoted = getActivePlayer(ctx);
        if (promoted === undefined) {
          if (depth === 0) syncEnemyRowsInPlace(ctx);
          return;
        }
        if (target === prevActive) {
          breakTarget = promoted;
        }
      }
      if (hadShield && target.shield === 0) {
        target.shieldBroken = true;
        if (isAlive(source)) {
          triggerPassiveSkills(ctx, source, 'on_break', breakTarget, depth + 1);
          const curActive = ctx.playerSquad[ctx.activePlayerIndex];
          if (curActive === undefined || !isAlive(curActive)) {
            getActivePlayer(ctx);
          }
        }
      }
    } else if (hadShield && target.shield === 0) {
      target.shieldBroken = true;
      if (source.side === 'player' && isAlive(target) && ctx.relicAgg.weaknessOnBreak > 0) {
        target.statuses.weakness = Math.min(
          MAX_WEAKNESS_STACKS,
          target.statuses.weakness + ctx.relicAgg.weaknessOnBreak,
        );
      }
      triggerPassiveSkills(ctx, source, 'on_break', target, depth + 1);
    }
    if (ctx.recordTrace) {
      ctx.trace.push(
        `  [Echo] ${source.species.name} 回声结算对 ${target.species.name} 造成 ${totalEcho} 伤害`,
      );
    }
    if (depth === 0) syncEnemyRowsInPlace(ctx);
  }
}

function executeSkill(
  ctx: BattleContext,
  caster: CombatUnit,
  skill: SkillDef,
  depth: number,
  overrideSingleOpponent?: CombatUnit,
): void {
  if (!isAlive(caster)) {
    return;
  }
  const allies =
    caster.side === 'player' ? ctx.playerSquad : ctx.enemies;
  const opponents =
    caster.side === 'player'
      ? ctx.enemies
      : (() => {
          const active = ctx.strictLiveParity && skill.trigger !== 'active' ? (ctx.playerSquad[ctx.activePlayerIndex] !== undefined && isAlive(ctx.playerSquad[ctx.activePlayerIndex]!) ? ctx.playerSquad[ctx.activePlayerIndex] : undefined) : getActivePlayer(ctx);
          if (!ctx.strictLiveParity) {
            return active !== undefined ? [active] : [];
          }
          const livingBench = ctx.playerSquad.filter((u) => u !== active && isAlive(u));
          return active !== undefined ? [active, ...livingBench] : livingBench;
        })();
  const initiallyLivingOpponents = new Set<CombatUnit>(opponents.filter(isAlive));
  const resolvedTargets = resolveTargets(caster, skill, allies, opponents, ctx.strictLiveParity);
  const targets =
    skill.target === 'enemy_single' &&
    overrideSingleOpponent !== undefined &&
    isAlive(overrideSingleOpponent) &&
    overrideSingleOpponent.side !== caster.side
      ? [overrideSingleOpponent]
      : resolvedTargets;
  const primaryTarget = targets[0];

  // Pay skill cost
  const selfHpCostMult = caster.side === 'player' ? ctx.relicAgg.selfHpCostMult : 1;
  let stacksConsumedByDetonate = false;
  if (skill.cost.type === 'stacks') {
    for (const eff of skill.effects) {
      if (
        eff.kind === 'detonate_status' &&
        eff.detonate !== undefined &&
        eff.detonate.statusId === skill.cost.statusId &&
        eff.detonate.from === skill.cost.from
      ) {
        stacksConsumedByDetonate = true;
        break;
      }
    }
  }

  switch (skill.cost.type) {
    case 'none':
      break;
    case 'charge':
      caster.charge = Math.max(0, caster.charge - skill.cost.value);
      break;
    case 'hp_pct': {
      const hpCost = computeIntegerHpPctCost(caster.maxHp, skill.cost.value, selfHpCostMult);
      caster.hp = Math.max(1, caster.hp - hpCost);
      break;
    }
    case 'cooldown':
      caster.cooldowns.set(skill.id, skill.cost.value);
      if (ctx.strictLiveParity && ctx.newlyAppliedCooldowns !== undefined) {
        let newlySet = ctx.newlyAppliedCooldowns.get(caster);
        if (newlySet === undefined) {
          newlySet = new Set<string>();
          ctx.newlyAppliedCooldowns.set(caster, newlySet);
        }
        newlySet.add(skill.id);
      }
      break;
    case 'stacks':
      if (!stacksConsumedByDetonate) {
        const holder = skill.cost.from === 'self' ? caster : primaryTarget;
        if (holder !== undefined) {
          holder.statuses[skill.cost.statusId] = Math.max(
            0,
            holder.statuses[skill.cost.statusId] - skill.cost.value,
          );
        }
      }
      break;
  }

  if (caster.side === 'player') {
    addDamageRecord(ctx.skillUseCount, skill.id, 1);
  }

  if (ctx.recordTrace && depth === 0 && skill.trigger === 'active') {
    ctx.trace.push(`  [${caster.side}] ${caster.species.name} 施放「${skill.name}」`);
  }

  const detonatedCostTracker =
    skill.cost.type === 'stacks' && stacksConsumedByDetonate
      ? {
          from: skill.cost.from,
          statusId: skill.cost.statusId,
          primaryTarget,
          consumed: 0,
        }
      : undefined;

  for (const eff of skill.effects) {
    if (!isAlive(caster)) {
      break;
    }
    resolveEffect(
      ctx,
      caster,
      skill,
      eff,
      targets,
      allies,
      opponents,
      depth,
      detonatedCostTracker,
      initiallyLivingOpponents,
    );
  }

  // Reconcile any unpaid stacks cost remainder (matching src/sim countDetonatedStacksForCost)
  // when detonate_status had consumeAll: false or aborted early before consuming the full cost.
  if (skill.cost.type === 'stacks' && detonatedCostTracker !== undefined) {
    const unpaid = Math.max(0, skill.cost.value - detonatedCostTracker.consumed);
    if (unpaid > 0) {
      const holder = skill.cost.from === 'self' ? caster : primaryTarget;
      if (holder !== undefined) {
        holder.statuses[skill.cost.statusId] = Math.max(
          0,
          holder.statuses[skill.cost.statusId] - unpaid,
        );
      }
    }
  }

  if (
    isAlive(caster) &&
    skill.chargeGain !== undefined &&
    skill.chargeGain > 0 &&
    caster.statuses.charge_lock === 0
  ) {
    caster.charge = ctx.strictLiveParity
      ? Math.min(STRICT_MAX_CHARGE, caster.charge + skill.chargeGain)
      : caster.charge + skill.chargeGain;
  }
  if (depth === 0) syncEnemyRowsInPlace(ctx);
}

function resolveEffect(
  ctx: BattleContext,
  caster: CombatUnit,
  skill: SkillDef,
  eff: SkillEffect,
  targets: readonly CombatUnit[],
  allies: readonly CombatUnit[],
  opponents: readonly CombatUnit[],
  depth: number,
  detonatedCostTracker?: {
    readonly from: 'self' | 'target';
    readonly statusId: StatusId;
    readonly primaryTarget: CombatUnit | undefined;
    consumed: number;
  },
  initiallyLivingOpponents?: ReadonlySet<CombatUnit>,
): void {
  switch (eff.kind) {
    case 'damage': {
      const hits = eff.hits ?? 1;
      const power = eff.power ?? 10;
      const pierce = eff.pierceShield ?? false;
      const targetDivisor = Math.max(1, targets.length);
      // Snapshot front-row presence and pre-wave target rows once before the AoE wave (matching
      // src/sim/battle/effects.ts:654-663) so mid-wave KO/promotion cannot alter back-row mitigation.
      const waveHasLivingFront = opponents.some((e) => isAlive(e) && e.row === 'front');
      const waveTargetRows = ctx.strictLiveParity
        ? new Map<CombatUnit, BattleRow>(targets.map((t) => [t, t.row]))
        : undefined;
      for (const target of targets) {
        if (!isAlive(caster)) {
          break;
        }
        const preWaveRow = waveTargetRows?.get(target);
        let totalDealt = 0;
        for (let h = 0; h < hits; h += 1) {
          if (!isAlive(caster) || !isAlive(target)) {
            break;
          }
          totalDealt += applyDamageHit(
            ctx,
            caster,
            target,
            skill,
            power,
            pierce,
            depth,
            false,
            waveHasLivingFront,
            preWaveRow,
          );
        }
        if (isAlive(caster) && eff.echoRatio !== undefined && eff.echoRatio > 0 && totalDealt > 0) {
          caster.pendingEchoDamage += Math.max(
            1,
            Math.round((totalDealt * eff.echoRatio) / targetDivisor),
          );
        }
      }
      break;
    }
    case 'shield': {
      const amount = scaleSupportPoints(caster, eff.power ?? 12);
      const recipients =
        skill.target === 'ally_all' ? allies.filter(isAlive) : (isAlive(caster) ? [caster] : []);
      for (const r of recipients) {
        r.shield += amount;
      }
      break;
    }
    case 'heal': {
      const amount = scaleSupportPoints(caster, eff.power ?? 14);
      const recipients =
        skill.target === 'ally_all' ? allies.filter(isAlive) : (isAlive(caster) ? [caster] : []);
      for (const r of recipients) {
        r.hp = Math.min(r.maxHp, r.hp + amount);
      }
      break;
    }
    case 'apply_status': {
      if (eff.status === undefined) {
        break;
      }
      const { statusId, stacks, target: statusTarget } = eff.status;
      const recipients: CombatUnit[] =
        statusTarget === 'self'
          ? isAlive(caster)
            ? [caster]
            : []
          : statusTarget === 'ally_all'
            ? allies.filter(isAlive)
            : statusTarget === 'enemy_all'
              ? opponents.filter(isAlive)
              : targets.filter(isAlive);
      if (recipients.length === 0) {
        break;
      }
      // Consume oncePerBattle affix status bonus ONCE per cast so AoE (enemy_all) applies symmetrically to all hit targets (parity with src/sim 1b9f296)
      const affixBonus =
        caster.side === 'player' ? consumeAffixStatusBonus(caster, statusId) : 0;
      for (const recipient of recipients) {
        applyStatusEffect(ctx, caster, recipient, statusId, stacks, affixBonus);
      }
      break;
    }
    case 'detonate_status': {
      const det = eff.detonate;
      if (det === undefined) {
        break;
      }
      const detTargets = targets.length > 0 ? targets : [caster];
      const bonus = det.bonusEffect ?? 'damage';
      if (det.from === 'self') {
        const stacks = caster.statuses[det.statusId];
        if (stacks <= 0) {
          break;
        }
        if (
          ctx.strictLiveParity &&
          bonus !== 'shield' &&
          !detTargets.some((t) => isAlive(t) && t.side !== caster.side)
        ) {
          break;
        }
        caster.statuses[det.statusId] = det.consumeAll ? 0 : Math.max(0, stacks - 1);
        if (
          detonatedCostTracker !== undefined &&
          detonatedCostTracker.from === 'self' &&
          detonatedCostTracker.statusId === det.statusId
        ) {
          detonatedCostTracker.consumed += stacks - caster.statuses[det.statusId];
        }
        const totalPower = stacks * det.powerPerStack;
        if (bonus === 'shield') {
          if (isAlive(caster)) {
            caster.shield += scaleSupportPoints(caster, totalPower);
          }
        } else {
          const livingTargets = detTargets.filter((t) => isAlive(t) && t.side !== caster.side);
          const waveHasLivingFront = opponents.some((e) => isAlive(e) && e.row === 'front');
          const waveTargetRows = ctx.strictLiveParity
            ? new Map<CombatUnit, BattleRow>(livingTargets.map((t) => [t, t.row]))
            : undefined;
          const weaknessAffixBonus =
            bonus === 'weakness' && caster.side === 'player' && livingTargets.length > 0
              ? consumeAffixStatusBonus(caster, 'weakness')
              : 0;
          for (const target of livingTargets) {
            if (!isAlive(caster)) {
              break;
            }
            applyDamageHit(
              ctx,
              caster,
              target,
              skill,
              totalPower,
              false,
              depth,
              true,
              waveHasLivingFront,
              waveTargetRows?.get(target),
            );
            if (bonus === 'weakness') {
              applyStatusEffect(
                ctx,
                caster,
                target,
                'weakness',
                Math.max(1, Math.min(3, stacks)),
                weaknessAffixBonus,
              );
            }
          }
        }
        break;
      }

      const eligibleWeaknessTargets =
        bonus === 'weakness'
          ? detTargets.filter(
              (t) => isAlive(t) && t.side !== caster.side && t.statuses[det.statusId] > 0,
            )
          : [];
      const targetWeaknessAffixBonus =
        bonus === 'weakness' && caster.side === 'player' && eligibleWeaknessTargets.length > 0
          ? consumeAffixStatusBonus(caster, 'weakness')
          : 0;
      const targetWaveHasLivingFront = opponents.some((e) => isAlive(e) && e.row === 'front');
      const targetWaveRows = ctx.strictLiveParity
        ? new Map<CombatUnit, BattleRow>(detTargets.map((t) => [t, t.row]))
        : undefined;
      for (const target of detTargets) {
        if (!isAlive(caster)) {
          break;
        }
        if (
          ctx.strictLiveParity &&
          !isAlive(target) &&
          !(bonus === 'shield' && initiallyLivingOpponents?.has(target))
        ) {
          continue;
        }
        const stacks = target.statuses[det.statusId];
        if (stacks <= 0) {
          continue;
        }
        target.statuses[det.statusId] = det.consumeAll ? 0 : Math.max(0, stacks - 1);
        if (
          detonatedCostTracker !== undefined &&
          detonatedCostTracker.from === 'target' &&
          detonatedCostTracker.statusId === det.statusId &&
          target === detonatedCostTracker.primaryTarget
        ) {
          detonatedCostTracker.consumed += stacks - target.statuses[det.statusId];
        }
        const totalPower = stacks * det.powerPerStack;
        if (bonus === 'shield') {
          if (isAlive(caster)) {
            caster.shield += scaleSupportPoints(caster, totalPower);
          }
        } else if (bonus === 'weakness') {
          if (isAlive(target) && target.side !== caster.side) {
            applyDamageHit(
              ctx,
              caster,
              target,
              skill,
              totalPower,
              false,
              depth,
              true,
              targetWaveHasLivingFront,
              targetWaveRows?.get(target),
            );
            applyStatusEffect(
              ctx,
              caster,
              target,
              'weakness',
              Math.max(1, Math.min(3, stacks)),
              targetWeaknessAffixBonus,
            );
          }
        } else {
          if (isAlive(target) && target.side !== caster.side) {
            applyDamageHit(
              ctx,
              caster,
              target,
              skill,
              totalPower,
              false,
              depth,
              true,
              targetWaveHasLivingFront,
              targetWaveRows?.get(target),
            );
          }
        }
      }
      break;
    }
    case 'gain_charge': {
      const gain = eff.chargeGain ?? 1;
      const recipients =
        skill.target === 'ally_all' ? allies.filter(isAlive) : (isAlive(caster) ? [caster] : []);
      for (const r of recipients) {
        if (r.statuses.charge_lock === 0) {
          r.charge = ctx.strictLiveParity
            ? Math.min(STRICT_MAX_CHARGE, r.charge + gain)
            : r.charge + gain;
        }
      }
      break;
    }
    case 'strip_shield': {
      for (const t of targets) {
        if (!isAlive(caster)) {
          break;
        }
        if (!isAlive(t) || t.shield <= 0) {
          continue;
        }
        const stripAmt =
          eff.power !== undefined ? scaleSupportPoints(caster, eff.power) : t.shield;
        t.shield = Math.max(0, t.shield - stripAmt);
        if (t.shield === 0) {
          t.shieldBroken = true;
          if (caster.side === 'player' && isAlive(t) && ctx.relicAgg.weaknessOnBreak > 0) {
            t.statuses.weakness = Math.min(
              MAX_WEAKNESS_STACKS,
              t.statuses.weakness + ctx.relicAgg.weaknessOnBreak,
            );
          }
          if (ctx.strictLiveParity && t.side === 'player' && skill.trigger === 'active') {
            const prevActive = ctx.playerSquad[ctx.activePlayerIndex];
            if (prevActive === undefined || !isAlive(prevActive)) {
              if (getActivePlayer(ctx) === undefined) {
                continue;
              }
            }
          }
          triggerPassiveSkills(ctx, caster, 'on_break', t, depth + 1);
          if (ctx.strictLiveParity && t.side === 'player' && skill.trigger === 'active') {
            const curActive = ctx.playerSquad[ctx.activePlayerIndex];
            if (curActive === undefined || !isAlive(curActive)) {
              getActivePlayer(ctx);
            }
          }
        }
      }
      break;
    }
    case 'calm_hostility': {
      const rawDelta = eff.hostilityDelta ?? -12;
      const reduction = Math.abs(rawDelta);
      const calmTargets =
        skill.target === 'self' || skill.target === 'ally_all'
          ? opponents.filter(isAlive)
          : targets.filter(isAlive);
      for (const t of calmTargets) {
        t.hostility = Math.max(0, t.hostility - reduction);
      }
      break;
    }
  }
}

function computeStrictPreviewHitDamage(
  attacker: CombatUnit,
  defender: CombatUnit,
  skill: SkillDef,
  basePower: number,
  defenderCorrode: number,
  attackerHp: number,
  attackerEmber: number,
  rowBp: number,
): number {
  const safeAtk = Math.max(0, Math.floor(effectiveAtk(attacker)));
  const safeBasePower = Math.max(0, Math.floor(basePower));
  const powerScaleBp = Math.max(1, Math.round(attacker.powerScale * 10000));
  const atkCoeffBp =
    safeBasePower >= 16 ? 6500 : Math.floor((safeBasePower * 6500) / 16);
  const rawSkillBp = safeBasePower * powerScaleBp + safeAtk * atkCoeffBp;

  const rawDef = Math.max(0, Math.floor(defender.baseDef * defender.rageMult));
  const safeCorrode = Math.max(0, Math.floor(defenderCorrode));
  const effDef10 = Math.max(10, rawDef * 10 - Math.min(rawDef * 6, safeCorrode * 15));
  let scaled = Math.floor((rawSkillBp * 400) / (400 + effDef10));

  const wuxingBp = getElementMultiplierBp(skill.element, defender.species.element);
  scaled = Math.floor((scaled * wuxingBp) / 10000);
  scaled = Math.floor((scaled * rowBp) / 10000);

  const vulnStacks = Math.max(0, Math.floor(defender.statuses.vulnerable));
  if (vulnStacks > 0) {
    scaled = Math.floor((scaled * (10000 + Math.min(4800, vulnStacks * 1200))) / 10000);
  }
  const weakStacks = Math.max(0, Math.floor(attacker.statuses.weakness));
  if (weakStacks > 0) {
    scaled = Math.floor((scaled * (10000 - Math.min(3500, weakStacks * 700))) / 10000);
  }
  if (attacker.species.clan === 'ember' || skill.clan === 'ember') {
    const maxHp = Math.max(0, Math.floor(attacker.maxHp));
    const hp = Math.max(0, Math.min(maxHp, Math.floor(attackerHp)));
    const missingHpBp = maxHp > 0 ? Math.floor(((maxHp - hp) * 10000) / maxHp) : 0;
    const emberStacks = Math.min(5, Math.max(0, Math.floor(attackerEmber)));
    const emberBp = 10000 + Math.floor((missingHpBp * 2500) / 10000) + emberStacks * 600;
    if (emberBp !== 10000) {
      scaled = Math.floor((scaled * emberBp) / 10000);
    }
  }
  return Math.max(1, Math.floor((scaled + 5000) / 10000));
}

function estimateStrictEnemySkillDamage(
  enemy: CombatUnit,
  skill: SkillDef,
  defender: CombatUnit | undefined,
): number {
  const hpCost =
    skill.cost.type === 'hp_pct' ? computeIntegerHpPctCost(enemy.maxHp, skill.cost.value, 1) : 0;
  const simAttackerHp = hpCost > 0 && enemy.hp > hpCost ? enemy.hp - hpCost : enemy.hp;
  let simDefenderCorrode = defender !== undefined ? defender.statuses.corrode : 0;
  let simAttackerEmber = enemy.statuses.ember;
  const rowBp =
    defender !== undefined && (defender.row === 'front' || skill.target === 'enemy_back')
      ? 10000
      : 6000;
  let total = 0;
  for (const eff of skill.effects) {
    if (eff.kind === 'damage') {
      const hits = eff.hits !== undefined && eff.hits > 0 ? Math.floor(eff.hits) : 1;
      const single =
        defender !== undefined
          ? computeStrictPreviewHitDamage(
              enemy,
              defender,
              skill,
              eff.power ?? 10,
              simDefenderCorrode,
              simAttackerHp,
              simAttackerEmber,
              rowBp,
            )
          : Math.max(1, eff.power ?? 10);
      total += single * hits;
    } else if (eff.kind === 'detonate_status' && eff.detonate !== undefined) {
      const det = eff.detonate;
      const holder = det.from === 'self' ? enemy : defender;
      const stacks =
        det.from === 'self' && det.statusId === 'ember'
          ? simAttackerEmber
          : det.from === 'target' && det.statusId === 'corrode'
            ? simDefenderCorrode
            : holder !== undefined
              ? holder.statuses[det.statusId]
              : 0;
      if (stacks > 0) {
        const remaining = det.consumeAll ? 0 : Math.max(0, stacks - 1);
        if (det.from === 'target' && det.statusId === 'corrode') {
          simDefenderCorrode = remaining;
        }
        if (det.from === 'self' && det.statusId === 'ember') {
          simAttackerEmber = remaining;
        }
        if (det.bonusEffect !== 'shield') {
          const detPower = stacks * Math.max(1, Math.floor(det.powerPerStack));
          total +=
            defender !== undefined
              ? computeStrictPreviewHitDamage(
                  enemy,
                  defender,
                  skill,
                  detPower,
                  simDefenderCorrode,
                  simAttackerHp,
                  simAttackerEmber,
                  rowBp,
                )
              : detPower;
        }
      }
    }
  }
  return total;
}

function resolveStrictEnemyPrimaryTarget(
  ctx: BattleContext,
  activePlayer: CombatUnit | undefined,
  skill: SkillDef,
): CombatUnit | undefined {
  if (skill.target === 'enemy_back') {
    const firstBack = ctx.playerSquad.find((u) => isAlive(u) && u.row === 'back');
    if (firstBack !== undefined) {
      return firstBack;
    }
  }
  return activePlayer;
}

// Mirror src/sim/battle/combat.ts:644-862 (selectEnemySkill / scoreEnemySkillSpec) bit-for-bit without RNG tie-breaking.
function selectStrictEnemySkill(
  ctx: BattleContext,
  enemy: CombatUnit,
  activePlayer: CombatUnit | undefined,
): SkillDef | undefined {
  const livingPartyCount = ctx.playerSquad.filter(isAlive).length;
  const needsChargeForFinisher = enemy.skills.some(
    (sk) =>
      sk.trigger === 'active' &&
      sk.cost.type === 'charge' &&
      sk.cost.value >= 2 &&
      enemy.charge < sk.cost.value,
  );

  let bestSkill: SkillDef | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const sk of enemy.skills) {
    if (sk.trigger !== 'active') {
      continue;
    }
    const primaryTarget = resolveStrictEnemyPrimaryTarget(ctx, activePlayer, sk);
    if (!isSkillAffordable(enemy, sk, primaryTarget, 1)) {
      continue;
    }
    let score = 0;
    const estDmg = estimateStrictEnemySkillDamage(enemy, sk, primaryTarget);
    for (const eff of sk.effects) {
      if (eff.kind === 'damage') {
        score += estDmg * 10;
        if (sk.target === 'enemy_all' && livingPartyCount > 1) {
          score += Math.floor((estDmg * 6 * (livingPartyCount - 1)) / 10);
        }
        if (eff.echoRatio !== undefined && eff.echoRatio > 0) {
          score += Math.floor(Math.round(eff.echoRatio * 10000) / 100);
        }
      } else if (eff.kind === 'detonate_status' && eff.detonate !== undefined) {
        const holder = eff.detonate.from === 'self' ? enemy : primaryTarget;
        const stacks = holder !== undefined ? holder.statuses[eff.detonate.statusId] : 0;
        score += stacks > 0 ? stacks * eff.detonate.powerPerStack * 35 : -100;
      } else if (eff.kind === 'strip_shield') {
        score += primaryTarget !== undefined && primaryTarget.shield > 0 ? 220 : -40;
      } else if (eff.kind === 'heal') {
        const healTargets = sk.target === 'ally_all' ? ctx.enemies.filter(isAlive) : [enemy];
        const needsHeal = healTargets.some(
          (u) => u.maxHp > 0 && u.hp * 100 < u.maxHp * 72,
        );
        score += needsHeal ? Math.max(1, eff.power ?? 14) * 14 + 120 : 20;
      } else if (eff.kind === 'shield') {
        score +=
          enemy.shield < 18
            ? Math.max(1, eff.power ?? 12) * 11
            : Math.max(1, eff.power ?? 12) * 4;
      } else if (eff.kind === 'apply_status' && eff.status !== undefined) {
        const targetCount = eff.status.target === 'enemy_all' ? Math.max(1, livingPartyCount) : 1;
        const current = primaryTarget !== undefined ? primaryTarget.statuses[eff.status.statusId] : 0;
        if (eff.status.statusId === 'charge_lock') {
          score += eff.status.stacks * targetCount * (current === 0 ? 140 : 30);
        } else {
          score += eff.status.stacks * targetCount * (current < 3 ? 75 : 30);
        }
      } else if (eff.kind === 'gain_charge') {
        score +=
          enemy.statuses.charge_lock === 0 && enemy.charge < STRICT_MAX_CHARGE ? 110 : 10;
      } else if (eff.kind === 'calm_hostility') {
        score += primaryTarget !== undefined && primaryTarget.hostility > 20 ? 100 : 10;
      }
    }
    if (primaryTarget !== undefined && estDmg >= primaryTarget.hp + primaryTarget.shield) {
      score += 250;
    }
    if (sk.cost.type === 'hp_pct' && enemy.maxHp > 0 && enemy.hp * 100 < enemy.maxHp * 35) {
      score -= 120;
    }
    const chargeGain = sk.chargeGain ?? 0;
    if (
      chargeGain > 0 &&
      enemy.statuses.charge_lock === 0 &&
      enemy.charge < STRICT_MAX_CHARGE
    ) {
      score += chargeGain * (needsChargeForFinisher ? 40 : 10);
    }
    if (bestSkill === undefined || score > bestScore) {
      bestScore = score;
      bestSkill = sk;
    }
  }

  return bestSkill;
}

function chooseBestActiveSkill(
  ctx: BattleContext,
  unit: CombatUnit,
  opponents: readonly CombatUnit[],
): SkillDef | undefined {
  const livingOpponents = opponents.filter(isAlive);
  const frontOpp = livingOpponents.find((o) => o.row === 'front') ?? livingOpponents[0];
  const backOpp = livingOpponents.find((o) => o.row === 'back') ?? frontOpp;
  const selfHpCostMult = unit.side === 'player' ? ctx.relicAgg.selfHpCostMult : 1;

  const affordable = unit.skills.filter((sk) => {
    const primaryOpp = sk.target === 'enemy_back' ? backOpp : frontOpp;
    return sk.trigger === 'active' && isSkillAffordable(unit, sk, primaryOpp, selfHpCostMult);
  });
  if (affordable.length === 0) {
    return undefined;
  }

  let bestSkill = affordable[0];
  let bestScore = -Infinity;

  for (const sk of affordable) {
    let score = 0;
    const primaryOpp = sk.target === 'enemy_back' ? backOpp : frontOpp;
    const elemMult =
      primaryOpp !== undefined ? getElementMultiplier(sk.element, primaryOpp.species.element) : 1.0;

    for (const eff of sk.effects) {
      switch (eff.kind) {
        case 'damage': {
          const hits = eff.hits ?? 1;
          const pwr =
            computeRawSkillDamage(effectiveAtk(unit), eff.power ?? 10, unit.powerScale) *
            hits *
            elemMult;
          const aoeBonus = sk.target === 'enemy_all' ? Math.min(1.6, 0.8 + livingOpponents.length * 0.4) : 1;
          score += pwr * 0.9 * aoeBonus;
          if (eff.echoRatio !== undefined) {
            score += eff.echoRatio * 10;
          }
          break;
        }
        case 'detonate_status': {
          if (eff.detonate !== undefined) {
            if (eff.detonate.from === 'self') {
              const stacks = unit.statuses[eff.detonate.statusId];
              score += stacks > 0 ? stacks * eff.detonate.powerPerStack * 3.5 : -10;
            } else if (sk.target === 'enemy_all' && !(ctx.strictLiveParity && unit.side === 'enemy')) {
              let totalStacks = 0;
              for (const opp of livingOpponents) {
                totalStacks += opp.statuses[eff.detonate.statusId];
              }
              score += totalStacks > 0 ? totalStacks * eff.detonate.powerPerStack * 3.5 : -10;
            } else {
              const stacks = primaryOpp?.statuses[eff.detonate.statusId] ?? 0;
              score += stacks > 0 ? stacks * eff.detonate.powerPerStack * 3.5 : -10;
            }
          }
          break;
        }
        case 'apply_status': {
          if (eff.status !== undefined) {
            const st = eff.status.statusId;
            const targetCount =
              eff.status.target === 'enemy_all' ? Math.max(1, livingOpponents.length) : 1;
            if (st === 'charge_lock') {
              const unlocked = (primaryOpp?.statuses.charge_lock ?? 0) === 0;
              score += eff.status.stacks * targetCount * (unlocked ? 14 : 3);
            } else if (st === 'corrode' || st === 'seal' || st === 'weakness' || st === 'vulnerable') {
              const current = primaryOpp?.statuses[st] ?? 0;
              score += eff.status.stacks * targetCount * (current < 3 ? 8 : 3.5);
            } else {
              score += eff.status.stacks * targetCount * 6;
            }
          }
          break;
        }
        case 'strip_shield':
          score += primaryOpp !== undefined && primaryOpp.shield > 0 ? 22 : -4;
          break;
        case 'heal': {
          const livingAllies =
            unit.side === 'player' && sk.target === 'ally_all'
              ? ctx.playerSquad.filter(isAlive)
              : [unit];
          const injuredAllies = livingAllies.filter(
            (a) => a.hp / a.maxHp < (sk.target === 'ally_all' ? 0.85 : 0.72),
          );
          if (sk.target === 'ally_all' && unit.side === 'player') {
            const healAmt = eff.power ?? 10;
            score +=
              injuredAllies.length > 0
                ? injuredAllies.length * Math.max(12, healAmt * 1.3)
                : livingAllies.length * 4;
          } else {
            score += injuredAllies.length > 0 ? 26 : 4;
          }
          break;
        }
        case 'shield': {
          const shieldAmt = eff.power ?? 12;
          if (unit.side === 'player' && sk.target === 'ally_all') {
            const benchLow = ctx.playerSquad.filter((a) => isAlive(a) && a !== unit && a.shield < 10).length;
            const activeScore = unit.shield < 14 ? shieldAmt * 1.05 : shieldAmt * 0.25;
            score += activeScore + benchLow * shieldAmt * 0.25;
          } else {
            score += unit.shield < 18 ? shieldAmt * 1.1 : shieldAmt * 0.75;
          }
          break;
        }
        case 'gain_charge': {
          const needsCharge =
            unit.side === 'player' && sk.target === 'ally_all'
              ? ctx.playerSquad.some((a) => isAlive(a) && a.statuses.charge_lock === 0 && a.charge < 2)
              : unit.statuses.charge_lock === 0 && unit.charge < 2;
          score += needsCharge ? 11 : 1;
          break;
        }
        case 'calm_hostility':
          score += primaryOpp !== undefined && primaryOpp.hostility > 20 ? 10 : 1;
          break;
      }
    }

    if (sk.chargeGain !== undefined && sk.chargeGain > 0 && unit.statuses.charge_lock === 0) {
      const hasHighChargePayoff = unit.skills.some(
        (other) => other.cost.type === 'charge' && other.cost.value >= 2,
      );
      score += sk.chargeGain * (hasHighChargePayoff && unit.charge < 2 ? 7 : 3);
    }

    if (sk.cost.type === 'hp_pct' && unit.hp / unit.maxHp < 0.35) {
      score -= 10;
    }
    if (sk.cost.type === 'none') {
      score += 0.5;
    }

    // Small deterministic tie-breaker so equally scored skills vary cleanly across runs
    score += ctx.rng.next() * 2.5;

    if (score > bestScore) {
      bestScore = score;
      bestSkill = sk;
    }
  }

  return bestSkill;
}

function chooseSwapTargetIndex(ctx: BattleContext, active: CombatUnit): number {
  const livingEnemies = ctx.enemies.filter(isAlive);
  const frontEnemy = livingEnemies.find((e) => e.row === 'front') ?? livingEnemies[0];
  if (frontEnemy === undefined) {
    return -1;
  }

  const activeThreat = getElementMultiplier(frontEnemy.species.element, active.species.element);
  const lowHp = active.hp / active.maxHp < 0.28;
  const shouldConsiderSwap = lowHp || activeThreat > 1.0 || active.pendingEchoDamage > 6;
  if (!shouldConsiderSwap) {
    return -1;
  }

  let bestIdx = -1;
  let bestScore = -Infinity;

  for (const [idx, candidate] of ctx.playerSquad.entries()) {
    if (idx === ctx.activePlayerIndex || !isAlive(candidate)) {
      continue;
    }
    const candHpRatio = candidate.hp / candidate.maxHp;
    if (candHpRatio < 0.35 && !lowHp) {
      continue;
    }
    const offense = getElementMultiplier(candidate.species.element, frontEnemy.species.element);
    const defense = getElementMultiplier(frontEnemy.species.element, candidate.species.element);
    const score = offense * 2 - defense * 2 + candHpRatio * 1.8;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  if (bestIdx === -1) {
    return -1;
  }
  const activeScore =
    getElementMultiplier(active.species.element, frontEnemy.species.element) * 2 -
    activeThreat * 2 +
    (active.hp / active.maxHp) * 1.8;

  return bestScore > activeScore + 0.9 ? bestIdx : -1;
}

function chooseBondCandidate(
  ctx: BattleContext,
  active: CombatUnit,
  encounterKind: 'normal' | 'elite' | 'boss',
): { readonly target: CombatUnit; readonly evaluation: BondEvaluation } | undefined {
  const livingEnemies = ctx.enemies.filter(isAlive);
  let best: { readonly target: CombatUnit; readonly evaluation: BondEvaluation } | undefined;

  for (const enemy of livingEnemies) {
    if (enemy.bondFailCount >= 2) {
      continue;
    }
    // Preserve legacy runBattle campaign-calibration squad-clan count when strictLiveParity is false;
    // live src/sim alive-only sameClanCount is strictly enforced in strictLiveParity / runStandaloneBattleTrace.
    const sameClanCount = ctx.playerSquad.filter(
      (u) => (!ctx.strictLiveParity || isAlive(u)) && u.species.clan === enemy.species.clan,
    ).length;
    const evaluation = evaluateBondChance(
      enemy,
      sameClanCount,
      ctx.floor,
      ctx.relicAgg.bondRateBonus,
      getAffixBondBonus(active),
    );
    if (!evaluation.conditionMet) {
      continue;
    }
    if (active.hp / active.maxHp < 0.45 && evaluation.chance < 0.65) {
      continue;
    }
    const threshold =
      encounterKind === 'boss'
        ? 0.45
        : enemy.species.rarity === 'rare'
          ? 0.34
          : 0.48;
    if (evaluation.chance >= threshold && (best === undefined || evaluation.chance > best.evaluation.chance)) {
      best = { target: enemy, evaluation };
    }
  }

  return best;
}

function processEndOfTurnEffects(ctx: BattleContext, unit: CombatUnit): void {
  if (!isAlive(unit)) {
    return;
  }

  // Corrode DoT
  if (unit.statuses.corrode > 0) {
    const dot =
      unit.side === 'player'
        ? Math.max(1, Math.round(unit.statuses.corrode * 3 * 0.75))
        : unit.statuses.corrode * 3;
    const hadShield = unit.shield > 0;
    let rem = dot;
    if (unit.shield > 0) {
      const absorbed = Math.min(unit.shield, rem);
      unit.shield -= absorbed;
      rem -= absorbed;
    }
    if (hadShield && unit.shield === 0) {
      unit.shieldBroken = true;
    }
    unit.hp = Math.max(0, unit.hp - rem);
    unit.statuses.corrode = Math.max(0, unit.statuses.corrode - 1);
  }

  if (!isAlive(unit)) {
    return;
  }

  // Passive on_turn_end skills run BEFORE pending Echo discharge so same-turn
  // echo-generating passives (e.g. echo_wind) resolve without a full-turn delay.
  const opp =
    unit.side === 'player'
      ? ctx.enemies.find(isAlive)
      : getActivePlayer(ctx);
  triggerPassiveSkills(ctx, unit, 'on_turn_end', opp, 0);
  if (ctx.strictLiveParity && unit.side === 'enemy') {
    const curActive = ctx.playerSquad[ctx.activePlayerIndex];
    if (curActive === undefined || !isAlive(curActive)) {
      if (getActivePlayer(ctx) === undefined) {
        return;
      }
    }
  }

  // Pending Echo discharge
  if (
    isAlive(unit) &&
    (!ctx.strictLiveParity || (ctx.playerSquad.some(isAlive) && ctx.enemies.some(isAlive)))
  ) {
    dischargeEcho(ctx, unit, 0);
  }

  if (ctx.strictLiveParity && (!isAlive(unit) || !ctx.playerSquad.some(isAlive))) {
    return;
  }

  // Decay transient debuffs & (in legacy non-strict mode) per-unit cooldowns
  if (unit.statuses.vulnerable > 0) {
    unit.statuses.vulnerable -= 1;
  }
  if (unit.statuses.charge_lock > 0) {
    unit.statuses.charge_lock -= 1;
  }
  if (!ctx.strictLiveParity) {
    tickUnitCooldowns(ctx, unit);
  }
}

function runBattle(
  ctx: BattleContext,
  encounter: EncounterDef,
): RunBattleSummary {
  const activeStart = getActivePlayer(ctx);
  if (activeStart === undefined) {
    return {
      floor: ctx.floor,
      encounterId: encounter.id,
      kind: encounter.kind,
      outcome: 'loss',
      turns: 0,
      bondAttempts: 0,
      bondSuccesses: 0,
    };
  }

  // Battle start setup for player squad
  for (const unit of ctx.playerSquad) {
    unit.statuses.corrode = 0;
    unit.statuses.seal = 0;
    unit.statuses.echo = 0;
    unit.statuses.ember = 0;
    unit.statuses.weakness = 0;
    unit.statuses.vulnerable = 0;
    unit.statuses.charge_lock = 0;
    unit.pendingEchoDamage = 0;
    unit.shieldBroken = false;
    unit.onHitTriggeredThisTurn = false;
    unit.cooldowns.clear();
    unit.hitByElements.clear();
    unit.usedAffixStatusBonus.clear();
    unit.charge = Math.max(0, ctx.relicAgg.startCharge);
    unit.shield = Math.max(
      0,
      (unit.species.startingShield ?? 0) + getAffixStartingShieldBonus(unit.affixes),
    );
  }
  activeStart.shield = Math.max(0, activeStart.shield + ctx.relicAgg.startShield);

  if (ctx.recordTrace) {
    ctx.trace.push(
      `Floor ${ctx.floor} [${encounter.kind}] ${encounter.name} (${ctx.enemies.map((e) => e.species.name).join(' + ')})`,
    );
  }

  // Fire on_enter skills at battle start
  triggerPassiveSkills(ctx, activeStart, 'on_enter', ctx.enemies[0], 0);
  for (const enemy of ctx.enemies) {
    triggerPassiveSkills(ctx, enemy, 'on_enter', activeStart, 0);
  }

  let turns = 0;
  let battleBondAttempts = 0;
  let battleBondSuccesses = 0;
  const maxTurns = 30;

  while (turns < maxTurns) {
    const activePlayer = getActivePlayer(ctx);
    const livingEnemies = ctx.enemies.filter(isAlive);
    if (activePlayer === undefined || livingEnemies.length === 0) {
      break;
    }

    turns += 1;
    for (const u of ctx.playerSquad) {
      u.onHitTriggeredThisTurn = false;
    }
    for (const e of ctx.enemies) {
      e.onHitTriggeredThisTurn = false;
    }
    const actors: CombatUnit[] = [activePlayer, ...livingEnemies];
    actors.sort((a, b) => {
      const diff = effectiveSpd(b) - effectiveSpd(a);
      if (diff !== 0) {
        return diff;
      }
      if (a.side !== b.side) {
        return a.side === 'player' ? -1 : 1;
      }
      return a.slotIndex - b.slotIndex;
    });

    for (const actor of actors) {
      if (!isAlive(actor)) {
        continue;
      }
      const currentActive = getActivePlayer(ctx);
      if (currentActive === undefined || ctx.enemies.every((e) => !isAlive(e))) {
        break;
      }

      if (actor.side === 'player') {
        if (actor !== currentActive) {
          continue;
        }
        // 1. Check tactical swap
        const swapIdx = chooseSwapTargetIndex(ctx, actor);
        if (swapIdx !== -1) {
          addDamageRecord(ctx.speciesActiveTurns, actor.species.id, 1);
          dischargeEcho(ctx, actor, 0);
          ctx.activePlayerIndex = swapIdx;
          const incoming = ctx.playerSquad[swapIdx];
          if (incoming !== undefined) {
            if (ctx.recordTrace) {
              ctx.trace.push(`  [Swap] ${actor.species.name} -> ${incoming.species.name}`);
            }
            triggerPassiveSkills(ctx, incoming, 'on_enter', ctx.enemies.find(isAlive), 0);
          }
          continue;
        }

        // 2. Check bonding opportunity
        const bondCandidate = chooseBondCandidate(ctx, actor, encounter.kind);
        if (bondCandidate !== undefined) {
          addDamageRecord(ctx.speciesActiveTurns, actor.species.id, 1);
          battleBondAttempts += 1;
          ctx.bondAttempts += 1;
          const success = ctx.rng.next() < bondCandidate.evaluation.chance;
          if (success) {
            bondCandidate.target.bonded = true;
            battleBondSuccesses += 1;
            ctx.bondSuccesses += 1;
            ctx.bondedSpecies.push(bondCandidate.target.species);
            if (ctx.recordTrace) {
              ctx.trace.push(
                `  [Bond OK] 结契成功 ${bondCandidate.target.species.name} (p=${(bondCandidate.evaluation.chance * 100).toFixed(0)}%)`,
              );
            }
          } else {
            bondCandidate.target.bondFailCount += 1;
            applyBondFailure(bondCandidate.target);
            if (ctx.recordTrace) {
              ctx.trace.push(
                `  [Bond FAIL] 结契失败 ${bondCandidate.target.species.name}，敌意升至 ${bondCandidate.target.hostility}`,
              );
            }
          }
          continue;
        }

        // 3. Cast best active skill
        const chosenSkill = chooseBestActiveSkill(ctx, actor, ctx.enemies);
        if (chosenSkill !== undefined) {
          addDamageRecord(ctx.speciesActiveTurns, actor.species.id, 1);
          executeSkill(ctx, actor, chosenSkill, 0);
        }
      } else {
        const chosenSkill = chooseBestActiveSkill(ctx, actor, [currentActive]);
        if (chosenSkill !== undefined) {
          executeSkill(ctx, actor, chosenSkill, 0);
        }
      }
    }

    // End of round effects
    const endActive = getActivePlayer(ctx);
    if (endActive !== undefined) {
      processEndOfTurnEffects(ctx, endActive);
    }
    for (const enemy of ctx.enemies) {
      processEndOfTurnEffects(ctx, enemy);
    }
  }

  const playerAlive = ctx.playerSquad.some(isAlive);
  const enemiesDefeated = ctx.enemies.every((e) => !isAlive(e));
  const outcome: 'win' | 'loss' = playerAlive && enemiesDefeated ? 'win' : 'loss';

  return {
    floor: ctx.floor,
    encounterId: encounter.id,
    kind: encounter.kind,
    outcome,
    turns,
    bondAttempts: battleBondAttempts,
    bondSuccesses: battleBondSuccesses,
  };
}

function rarityRank(rarity: Rarity): number {
  switch (rarity) {
    case 'common':
      return 1;
    case 'uncommon':
      return 2;
    case 'rare':
      return 3;
    case 'boss':
      return 4;
  }
}

function applyMaxHpRelicAdjustment(squad: CombatUnit[], oldMult: number, newMult: number): void {
  if (oldMult === newMult || oldMult <= 0) {
    return;
  }
  const ratio = newMult / oldMult;
  for (const unit of squad) {
    const nextMax = Math.max(20, Math.round(unit.maxHp * ratio));
    unit.maxHp = nextMax;
    unit.hp = Math.min(nextMax, Math.max(unit.hp > 0 ? 1 : 0, Math.round(unit.hp * ratio)));
  }
}

export function computeEvadeDecisionThreshold(evadeCostDelta: number): {
  readonly evadeCostBp: number;
  readonly hpRatioThreshold: number;
  readonly fleeHostilityDelta: number;
  readonly visionRadiusDelta: number;
} {
  // Pure integer basis points (10000 = 100%) mirror real src/sim flee hostility scaling (base 10 * evadeCostBp / 1000)
  // and vision radius delta (+1 / 0 / -1) with smooth signed threshold progression (no clamping of positive penalties).
  const safeDelta = Number.isFinite(evadeCostDelta) ? evadeCostDelta : 0;
  const evadeCostBp = Math.max(0, Math.min(2500, 1000 + Math.round(safeDelta * 10000)));
  const signedDeltaBp = Math.max(-800, Math.min(800, 1000 - evadeCostBp));
  const hpRatioThreshold = (4200 + signedDeltaBp) / 10000;
  const fleeHostilityDelta = Math.max(0, Math.round((10 * evadeCostBp) / 1000));
  const visionRadiusDelta = safeDelta <= -0.09 ? 2 : safeDelta < 0 ? 1 : safeDelta > 0 ? -1 : 0;
  return { evadeCostBp, hpRatioThreshold, fleeHostilityDelta, visionRadiusDelta };
}

function normalizeSimRunOptions(options?: SimRunOptions): SimRunOptions | undefined {
  if (options === undefined) {
    return undefined;
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('Invalid options: expected an object or undefined.');
  }
  const maxFloor = options.maxFloor;
  if (
    maxFloor !== undefined &&
    (!Number.isInteger(maxFloor) || maxFloor < 1 || maxFloor > MAX_SIM_FLOOR)
  ) {
    throw new RangeError(
      `Invalid maxFloor: ${safeFormatValue(maxFloor)}. Expected an integer in [1, ${String(MAX_SIM_FLOOR)}].`,
    );
  }
  const codexCompletionBonus = options.codexCompletionBonus;
  if (
    codexCompletionBonus !== undefined &&
    (typeof codexCompletionBonus !== 'number' ||
      !Number.isFinite(codexCompletionBonus) ||
      codexCompletionBonus < MIN_CODEX_COMPLETION_BONUS ||
      codexCompletionBonus > MAX_CODEX_COMPLETION_BONUS)
  ) {
    throw new RangeError(
      `Invalid codexCompletionBonus: ${safeFormatValue(codexCompletionBonus)}. Expected a finite number in [${String(MIN_CODEX_COMPLETION_BONUS)}, ${String(MAX_CODEX_COMPLETION_BONUS)}].`,
    );
  }
  const recordTrace = options.recordTrace;
  if (recordTrace !== undefined && typeof recordTrace !== 'boolean') {
    throw new RangeError(`Invalid recordTrace: ${safeFormatValue(recordTrace)}. Expected a boolean or undefined.`);
  }
  let startingSpeciesIds: SimRunOptions['startingSpeciesIds'] | undefined;
  const rawStartingSpecies = options.startingSpeciesIds;
  if (rawStartingSpecies !== undefined) {
    if (!Array.isArray(rawStartingSpecies)) {
      throw new RangeError(
        `Invalid startingSpeciesIds: expected an array of 1..3 species IDs.`,
      );
    }
    const len = rawStartingSpecies.length;
    if (!isValidArrayLength(len) || len < 1 || len > 3) {
      throw new RangeError(
        `Invalid startingSpeciesIds: expected an array of 1..3 species IDs.`,
      );
    }
    const snap: string[] = [];
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawStartingSpecies, i)) {
        throw new RangeError(
          `Invalid startingSpeciesIds[${String(i)}]: expected a non-empty string.`,
        );
      }
      const spId = rawStartingSpecies[i];
      if (typeof spId !== 'string' || spId.length === 0) {
        throw new RangeError(
          `Invalid startingSpeciesIds[${String(i)}]: expected a non-empty string.`,
        );
      }
      snap.push(spId);
    }
    startingSpeciesIds = snap as unknown as SimRunOptions['startingSpeciesIds'];
  }
  let startingRelicIds: readonly string[] | undefined;
  const rawStartingRelics = options.startingRelicIds;
  if (rawStartingRelics !== undefined) {
    if (!Array.isArray(rawStartingRelics)) {
      throw new RangeError(
        `Invalid startingRelicIds: expected a dense array of relic ID strings.`,
      );
    }
    const len = rawStartingRelics.length;
    if (!isValidArrayLength(len) || len > 10_000) {
      throw new RangeError(
        `Invalid startingRelicIds: expected a dense array of relic ID strings.`,
      );
    }
    const snap: string[] = [];
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawStartingRelics, i)) {
        throw new RangeError(
          `Invalid startingRelicIds[${String(i)}]: expected a string.`,
        );
      }
      const rId = rawStartingRelics[i];
      if (typeof rId !== 'string') {
        throw new RangeError(
          `Invalid startingRelicIds[${String(i)}]: expected a string.`,
        );
      }
      snap.push(rId);
    }
    startingRelicIds = snap;
  }
  return {
    ...(maxFloor !== undefined ? { maxFloor } : {}),
    ...(codexCompletionBonus !== undefined ? { codexCompletionBonus } : {}),
    ...(recordTrace !== undefined ? { recordTrace } : {}),
    ...(startingSpeciesIds !== undefined ? { startingSpeciesIds } : {}),
    ...(startingRelicIds !== undefined ? { startingRelicIds } : {}),
  };
}

function resolveEffectiveMaxFloor(datasetMaxFloor: number, options?: SimRunOptions): number {
  const effectiveMaxFloor = options?.maxFloor ?? datasetMaxFloor;
  if (
    !Number.isInteger(effectiveMaxFloor) ||
    effectiveMaxFloor < 1 ||
    effectiveMaxFloor > MAX_SIM_FLOOR
  ) {
    throw new RangeError(
      `Invalid effective maxFloor: ${String(effectiveMaxFloor)}. Expected an integer in [1, ${String(MAX_SIM_FLOOR)}].`,
    );
  }
  return effectiveMaxFloor;
}

function normalizeValidSeed(seed: number, label = 'seed'): number {
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed)) {
    throw new RangeError(`Invalid ${label}: ${safeFormatValue(seed)}. Expected a safe integer.`);
  }
  return seed === 0 ? 0 : seed;
}

export function simulateRun(
  dataset: CodexDataset,
  seed: number,
  options?: SimRunOptions,
): RunResult {
  assertValidDatasetObject(dataset);
  const validSeed = normalizeValidSeed(seed);
  const normalizedOptions = normalizeSimRunOptions(options);
  const index = getDatasetIndex(dataset);
  return simulateRunWithIndex(dataset, validSeed, normalizedOptions, index);
}

function simulateRunWithIndex(
  dataset: CodexDataset,
  seed: number,
  options: SimRunOptions | undefined,
  index: DatasetIndex,
): RunResult {
  const rng = createRng(seed);
  const effectiveMaxFloor = resolveEffectiveMaxFloor(index.datasetMaxFloor, options);
  const codexBonus = options?.codexCompletionBonus ?? 0;
  const recordTrace = options?.recordTrace ?? false;

  const { speciesMap, skillMap, relicMap } = index;

  const startingSpecies = draftStartingSquad(
    dataset,
    rng,
    options?.startingSpeciesIds,
    speciesMap,
  );
  const playerSquad: CombatUnit[] = startingSpecies.map((sp, idx) =>
    createPlayerUnit(idx, sp, rollAffixesForBeast(dataset, rng), skillMap, codexBonus),
  );

  const ownedRelics: RelicDef[] = [];
  const ownedRelicIds = new Set<string>();
  if (options?.startingRelicIds !== undefined) {
    for (const rId of options.startingRelicIds) {
      const r = relicMap.get(rId);
      if (r !== undefined && !ownedRelicIds.has(r.id)) {
        ownedRelicIds.add(r.id);
        ownedRelics.push(r);
      }
    }
  }

  let relicAgg = aggregateRelics(ownedRelics);
  applyMaxHpRelicAdjustment(playerSquad, 1, relicAgg.maxHpMult);

  const trace: string[] = [];
  const battles: RunBattleSummary[] = [];
  const speciesDamageDealt = createCounterRecord();
  const speciesActiveTurns = createCounterRecord();
  const skillUseCount = createCounterRecord();
  const skillDamageDealt = createCounterRecord();
  const bondedSpeciesIds: string[] = [];
  const squadSpeciesHistory = new Set<string>(startingSpecies.map((s) => s.id));

  let floorReached = 1;
  let diedOnFloor: number | null = null;
  let totalTurns = 0;
  let totalBondAttempts = 0;
  let totalBondSuccesses = 0;

  const awardRelicChoices = (choiceCount: number): void => {
    const availableRelics = dataset.relics.filter((r) => !ownedRelicIds.has(r.id));
    if (availableRelics.length === 0 || choiceCount <= 0) {
      return;
    }
    const choices: RelicDef[] = [];
    const pool = [...availableRelics];
    const numChoices = Math.min(choiceCount, pool.length);
    for (let c = 0; c < numChoices; c += 1) {
      const pickIdx = rng.nextInt(pool.length);
      const picked = pool.splice(pickIdx, 1)[0];
      if (picked !== undefined) {
        choices.push(picked);
      }
    }
    let bestRelic: RelicDef | undefined;
    let bestScore = -Infinity;
    for (const candidate of choices) {
      const score = scoreRelicForSquad(candidate, playerSquad, rng);
      if (score > bestScore) {
        bestScore = score;
        bestRelic = candidate;
      }
    }
    if (bestRelic !== undefined) {
      const oldMaxHpMult = relicAgg.maxHpMult;
      ownedRelicIds.add(bestRelic.id);
      ownedRelics.push(bestRelic);
      relicAgg = aggregateRelics(ownedRelics);
      applyMaxHpRelicAdjustment(playerSquad, oldMaxHpMult, relicAgg.maxHpMult);
      if (recordTrace) {
        trace.push(`  [Relic] 获得遗物「${bestRelic.name}」`);
      }
    }
  };

  for (let floor = 1; floor <= effectiveMaxFloor; floor += 1) {
    floorReached = floor;
    const { normals, elites, nonBosses, bosses } = getFloorEncounterBuckets(
      dataset,
      index,
      floor,
    );

    // Mirror src/sim/index.ts: floors divisible by 3 use explicit kind:'boss', while terminal floor (Floor 5)
    // promotes an elite encounter to Guardian Boss so every full run clears a real Guardian Boss fight.
    const floorVisionDelta = computeEvadeDecisionThreshold(relicAgg.evadeCostDelta).visionRadiusDelta;
    const livingAtFloorStart = playerSquad.filter(isAlive);
    const floorStartHpRatio =
      livingAtFloorStart.length > 0
        ? livingAtFloorStart.reduce((acc, u) => acc + u.hp / u.maxHp, 0) / livingAtFloorStart.length
        : 0;
    const guardianPool = bosses.length > 0 ? bosses : floor === effectiveMaxFloor ? elites : [];
    const roomEncounters: EncounterDef[] = [];
    const isBossFloor = (floor % 3 === 0 || floor === effectiveMaxFloor) && guardianPool.length > 0;
    const scoutHpCutoff = floorVisionDelta >= 2 ? 0.99 : 0.9;
    if (isBossFloor) {
      const preBossPool =
        bosses.length > 0
          ? floorVisionDelta > 0 && floorStartHpRatio < scoutHpCutoff && normals.length > 0
            ? normals
            : nonBosses
          : normals.length > 0
            ? normals
            : nonBosses;
      if (preBossPool.length > 0) {
        roomEncounters.push(rng.pickWeighted(preBossPool, (e) => e.weight));
      }
      roomEncounters.push(rng.pickWeighted(guardianPool, (e) => e.weight));
    } else if (nonBosses.length > 0) {
      const f1SafeCutoff = floorVisionDelta < 0 ? 0.5 : 0.7;
      const scoutAvoidsElite = floorVisionDelta > 0 && floorStartHpRatio < scoutHpCutoff && normals.length > 0;
      const avgLivingMaxHp =
        livingAtFloorStart.length > 0
          ? livingAtFloorStart.reduce((acc, u) => acc + u.maxHp, 0) / livingAtFloorStart.length
          : 0;
      const scoutHuntsElite =
        floorVisionDelta >= 2 &&
        floor === 2 &&
        livingAtFloorStart.length >= 3 &&
        avgLivingMaxHp >= 95 &&
        floorStartHpRatio >= 0.96 &&
        elites.length > 0;
      const pool = scoutHuntsElite
        ? elites
        : scoutAvoidsElite || (floor === 1 && normals.length > 0 && rng.next() < f1SafeCutoff)
          ? normals
          : nonBosses;
      roomEncounters.push(rng.pickWeighted(pool, (e) => e.weight));
    }

    let evadesUsedOnFloor = 0;
    let floorEvadeHostility = 0;

    for (const [roomIdx, enc] of roomEncounters.entries()) {
      // Decide evade on non-boss rooms if squad HP is low (max 1 evade per floor)
      const livingSquad = playerSquad.filter(isAlive);
      const avgHpRatio =
        livingSquad.length > 0
          ? livingSquad.reduce((acc, u) => acc + u.hp / u.maxHp, 0) / livingSquad.length
          : 0;
      const {
        hpRatioThreshold: evadeThreshold,
        fleeHostilityDelta,
        visionRadiusDelta,
      } = computeEvadeDecisionThreshold(relicAgg.evadeCostDelta);

      if (
        enc.kind !== 'boss' &&
        floor < effectiveMaxFloor &&
        enc.allowEvade && floor < 5 &&
        evadesUsedOnFloor < 1 &&
        avgHpRatio < evadeThreshold &&
        avgHpRatio > 0
      ) {
        evadesUsedOnFloor += 1;
        // Mirror real src/sim flee: 0 HP loss, raises current-floor hostility by fleeHostilityDelta (10 base / 5 / 2 / 20)
        floorEvadeHostility += fleeHostilityDelta;
        battles.push({
          floor,
          encounterId: enc.id,
          kind: enc.kind,
          outcome: 'evade',
          turns: 0,
          bondAttempts: 0,
          bondSuccesses: 0,
        });
        if (recordTrace) {
          const visLabel = visionRadiusDelta >= 0 ? `+${String(visionRadiusDelta)}` : String(visionRadiusDelta);
          trace.push(
            `Floor ${floor} [Evade] 避开 ${enc.name} (本层敌意 +${String(fleeHostilityDelta)}, 视野 ${visLabel})`,
          );
        }
        // +vision lets the party scout around an encounter and still reach the floor's independent shrine relic (1 choice, mirroring real src/sim).
        if (
          visionRadiusDelta > 0 &&
          enc.rewardRelicChoices > 0 &&
          floor < effectiveMaxFloor &&
          (floor < 4 || enc.kind !== 'normal')
        ) {
          awardRelicChoices(1);
        }
        continue;
      }

      const enemies: CombatUnit[] = [];
      for (const [slotIdx, slot] of enc.enemies.entries()) {
        const sp = speciesMap.get(slot.speciesId);
        if (sp === undefined) {
          continue;
        }
        enemies.push(
          createEnemyUnit(
            slotIdx,
            sp,
            slot.row,
            slot.levelScale,
            slot.extraShield ?? 0,
            relicAgg.hostilityDelta + floorEvadeHostility,
            skillMap,
          ),
        );
      }

      const ctx: BattleContext = {
        floor,
        relicAgg,
        playerSquad,
        activePlayerIndex: Math.max(0, playerSquad.findIndex(isAlive)),
        enemies,
        rng,
        trace,
        recordTrace,
        speciesDamageDealt,
        speciesActiveTurns,
        skillUseCount,
        skillDamageDealt,
        bondAttempts: 0,
        bondSuccesses: 0,
        enemyAdvantageHits: 0,
        bondedSpecies: [],
        strictLiveParity: false,
      };

      const summary = runBattle(ctx, enc);
      battles.push(summary);
      totalTurns += summary.turns;
      totalBondAttempts += summary.bondAttempts;
      totalBondSuccesses += summary.bondSuccesses;

      // Integrate bonded beasts into squad if an ally fainted or is lower rarity
      for (const bondedSp of ctx.bondedSpecies) {
        bondedSpeciesIds.push(bondedSp.id);
        const faintedIdx = playerSquad.findIndex((u) => !isAlive(u));
        if (faintedIdx !== -1) {
          const recruit = createPlayerUnit(
            faintedIdx,
            bondedSp,
            rollAffixesForBeast(dataset, rng),
            skillMap,
            codexBonus,
          );
          applyMaxHpRelicAdjustment([recruit], 1, relicAgg.maxHpMult);
          playerSquad[faintedIdx] = recruit;
          squadSpeciesHistory.add(bondedSp.id);
        } else {
          let weakestIdx = -1;
          let weakestScore = Infinity;
          for (const [idx, u] of playerSquad.entries()) {
            const rankScore = rarityRank(u.species.rarity) * 100 + (u.hp / u.maxHp) * 50;
            if (rankScore < weakestScore) {
              weakestScore = rankScore;
              weakestIdx = idx;
            }
          }
          const weakest = weakestIdx !== -1 ? playerSquad[weakestIdx] : undefined;
          if (
            weakest !== undefined &&
            rarityRank(bondedSp.rarity) > rarityRank(weakest.species.rarity)
          ) {
            const recruit = createPlayerUnit(
              weakestIdx,
              bondedSp,
              rollAffixesForBeast(dataset, rng),
              skillMap,
              codexBonus,
            );
            applyMaxHpRelicAdjustment([recruit], 1, relicAgg.maxHpMult);
            playerSquad[weakestIdx] = recruit;
            squadSpeciesHistory.add(bondedSp.id);
          }
        }
      }

      if (summary.outcome === 'loss') {
        diedOnFloor = floor;
        break;
      }

      // Relic reward choice after winning a fight (no post-victory phantom relic on final boss or terminal room; Floor 4+ normal rooms yield no free relics)
      const isFinalGuardian =
        floor === effectiveMaxFloor &&
        (enc.kind === 'boss' || roomIdx === roomEncounters.length - 1);
      if (!isFinalGuardian && enc.rewardRelicChoices > 0 && (floor < 4 || enc.kind !== 'normal')) {
        awardRelicChoices(enc.rewardRelicChoices);
      }
    }

    if (diedOnFloor !== null) {
      break;
    }

    // Between-floor recovery (living units only; fainted units stay fainted)
    if (floor < effectiveMaxFloor) {
      const healPct = clamp(0.22 + relicAgg.healBetweenFloors, 0, 0.65);
      for (const u of playerSquad) {
        if (isAlive(u)) {
          u.hp = Math.min(u.maxHp, u.hp + Math.round(u.maxHp * healPct));
        }
      }
    }
  }

  const cleared = diedOnFloor === null;
  const startingSpeciesIds = startingSpecies.map((s) => s.id);
  const squadSpeciesIds = Array.from(squadSpeciesHistory);
  const acquiredRelicIds = ownedRelics.map((r) => r.id);

  const hashPayload = [
    seed,
    cleared ? 1 : 0,
    floorReached,
    diedOnFloor ?? 0,
    totalTurns,
    totalBondAttempts,
    totalBondSuccesses,
    startingSpeciesIds.join(','),
    squadSpeciesIds.join(','),
    acquiredRelicIds.join(','),
    bondedSpeciesIds.join(','),
    battles.map((b) => `${b.floor}:${b.encounterId}:${b.outcome}:${b.turns}`).join('|'),
  ].join('#');

  return {
    seed,
    cleared,
    floorReached,
    maxFloor: effectiveMaxFloor,
    diedOnFloor,
    startingSpeciesIds,
    squadSpeciesIds,
    acquiredRelicIds,
    bondedSpeciesIds,
    battles,
    totalTurns,
    bondAttempts: totalBondAttempts,
    bondSuccesses: totalBondSuccesses,
    speciesDamageDealt,
    speciesActiveTurns,
    skillUseCount,
    skillDamageDealt,
    trace,
    runHash: fnv1aHash(hashPayload),
  };
}

export interface BatchSimulationAccumulator {
  readonly count: number;
  addRun(res: RunResult): void;
  buildReport(): BatchReport;
}

export function createBatchSimulationAccumulator(
  dataset: CodexDataset,
  options?: SimRunOptions,
): BatchSimulationAccumulator {
  assertValidDatasetObject(dataset);
  const normalizedOptions = normalizeSimRunOptions(options);
  const index = getDatasetIndex(dataset);
  const effectiveMaxFloor = resolveEffectiveMaxFloor(index.datasetMaxFloor, normalizedOptions);

  let seedCount = 0;
  let clearedCount = 0;
  let diedInFirst3Count = 0;
  let totalFloorReached = 0;
  let totalCombatBattles = 0;
  let totalTurns = 0;
  let totalBondAttempts = 0;
  let totalBondSuccesses = 0;
  let runsWithBondAttempt = 0;
  let runsWithRelic = 0;
  let clearsWithRelic = 0;
  let totalStarterOnFieldRuns = 0;
  let totalStarterOnFieldWins = 0;

  const floorEntered = new Map<number, number>();
  const floorDeaths = new Map<number, number>();

  const speciesPicks = new Map<string, number>();
  const speciesWins = new Map<string, number>();
  const speciesDmg = new Map<string, number>();
  const speciesOnFieldRuns = new Map<string, number>();
  const speciesOnFieldWins = new Map<string, number>();
  const speciesActiveTurnTotal = new Map<string, number>();

  const relicPicks = new Map<string, number>();
  const relicWins = new Map<string, number>();

  const skillUses = new Map<string, number>();
  const skillDmg = new Map<string, number>();

  const runHashes: string[] = [];

  const snapshotRecordOfFiniteNumbers = (
    val: unknown,
    label: string,
  ): readonly (readonly [string, number])[] => {
    if (val === null || typeof val !== 'object' || Array.isArray(val)) {
      throw new RangeError(`Invalid run.${label}: expected a non-null record.`);
    }
    const entries: (readonly [string, number])[] = [];
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        throw new RangeError(`Invalid run.${label}[${k}]: ${safeFormatValue(v)}.`);
      }
      entries.push([k, v]);
    }
    return entries;
  };

  const addRun = (res: RunResult): void => {
    if (res === null || typeof res !== 'object' || Array.isArray(res)) {
      throw new RangeError('Invalid RunResult: expected a non-null object.');
    }
    const runHash = res.runHash;
    if (typeof runHash !== 'string') {
      throw new RangeError(`Invalid run.runHash: ${safeFormatValue(runHash)}.`);
    }
    const cleared = res.cleared;
    if (typeof cleared !== 'boolean') {
      throw new RangeError(`Invalid run.cleared: ${safeFormatValue(cleared)}.`);
    }
    const floorReached = res.floorReached;
    if (!Number.isSafeInteger(floorReached) || floorReached < 0) {
      throw new RangeError(`Invalid run.floorReached: ${safeFormatValue(floorReached)}.`);
    }
    const diedOnFloor = res.diedOnFloor;
    if (diedOnFloor !== null && (!Number.isSafeInteger(diedOnFloor) || diedOnFloor < 1)) {
      throw new RangeError(`Invalid run.diedOnFloor: ${safeFormatValue(diedOnFloor)}.`);
    }
    const runTotalTurns = res.totalTurns;
    if (!Number.isSafeInteger(runTotalTurns) || runTotalTurns < 0) {
      throw new RangeError(`Invalid run.totalTurns: ${safeFormatValue(runTotalTurns)}.`);
    }
    const runBondAttempts = res.bondAttempts;
    if (!Number.isSafeInteger(runBondAttempts) || runBondAttempts < 0) {
      throw new RangeError(`Invalid run.bondAttempts: ${safeFormatValue(runBondAttempts)}.`);
    }
    const runBondSuccesses = res.bondSuccesses;
    if (!Number.isSafeInteger(runBondSuccesses) || runBondSuccesses < 0) {
      throw new RangeError(`Invalid run.bondSuccesses: ${safeFormatValue(runBondSuccesses)}.`);
    }
    const rawBattles = res.battles;
    if (!Array.isArray(rawBattles)) {
      throw new RangeError('Invalid run.battles: expected an array.');
    }
    const battleCount = rawBattles.length;
    if (!isValidArrayLength(battleCount) || battleCount > 10_000) {
      throw new RangeError(`Invalid run.battles length: ${safeFormatValue(battleCount)}.`);
    }
    let combatBattleCount = 0;
    for (let i = 0; i < battleCount; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawBattles, i)) {
        throw new RangeError(`Invalid run.battles[${String(i)}]: sparse hole.`);
      }
      const b = rawBattles[i];
      if (b === null || typeof b !== 'object' || Array.isArray(b)) {
        throw new RangeError(`Invalid run.battles[${String(i)}]: expected battle summary object.`);
      }
      const outcome = b.outcome;
      if (outcome !== 'win' && outcome !== 'loss' && outcome !== 'evade') {
        throw new RangeError(`Invalid run.battles[${String(i)}].outcome: ${safeFormatValue(outcome)}.`);
      }
      if (outcome !== 'evade') {
        combatBattleCount += 1;
      }
    }
    const rawStartingSpecies = res.startingSpeciesIds;
    if (!Array.isArray(rawStartingSpecies)) {
      throw new RangeError('Invalid run.startingSpeciesIds: expected an array.');
    }
    const startingSpeciesCount = rawStartingSpecies.length;
    if (!isValidArrayLength(startingSpeciesCount) || startingSpeciesCount > 1_000) {
      throw new RangeError(`Invalid run.startingSpeciesIds length: ${safeFormatValue(startingSpeciesCount)}.`);
    }
    const startingSpeciesIds: string[] = [];
    for (let i = 0; i < startingSpeciesCount; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawStartingSpecies, i)) {
        throw new RangeError(`Invalid run.startingSpeciesIds[${String(i)}].`);
      }
      const spId = rawStartingSpecies[i];
      if (typeof spId !== 'string') {
        throw new RangeError(`Invalid run.startingSpeciesIds[${String(i)}].`);
      }
      startingSpeciesIds.push(spId);
    }
    const rawAcquiredRelics = res.acquiredRelicIds;
    if (!Array.isArray(rawAcquiredRelics)) {
      throw new RangeError('Invalid run.acquiredRelicIds: expected an array.');
    }
    const acquiredRelicCount = rawAcquiredRelics.length;
    if (!isValidArrayLength(acquiredRelicCount) || acquiredRelicCount > 1_000) {
      throw new RangeError(`Invalid run.acquiredRelicIds length: ${safeFormatValue(acquiredRelicCount)}.`);
    }
    const acquiredRelicIds: string[] = [];
    for (let i = 0; i < acquiredRelicCount; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawAcquiredRelics, i)) {
        throw new RangeError(`Invalid run.acquiredRelicIds[${String(i)}].`);
      }
      const rId = rawAcquiredRelics[i];
      if (typeof rId !== 'string') {
        throw new RangeError(`Invalid run.acquiredRelicIds[${String(i)}].`);
      }
      acquiredRelicIds.push(rId);
    }
    const speciesDamageEntries = snapshotRecordOfFiniteNumbers(res.speciesDamageDealt, 'speciesDamageDealt');
    const speciesActiveTurnEntries = snapshotRecordOfFiniteNumbers(res.speciesActiveTurns, 'speciesActiveTurns');
    const skillUseEntries = snapshotRecordOfFiniteNumbers(res.skillUseCount, 'skillUseCount');
    const skillDamageEntries = snapshotRecordOfFiniteNumbers(res.skillDamageDealt, 'skillDamageDealt');

    seedCount += 1;
    runHashes.push(runHash);

    for (let floor = 1; floor <= Math.min(effectiveMaxFloor, floorReached); floor += 1) {
      floorEntered.set(floor, (floorEntered.get(floor) ?? 0) + 1);
    }
    if (diedOnFloor !== null) {
      floorDeaths.set(diedOnFloor, (floorDeaths.get(diedOnFloor) ?? 0) + 1);
    }

    if (cleared) {
      clearedCount += 1;
    }
    if (diedOnFloor !== null && diedOnFloor <= 3) {
      diedInFirst3Count += 1;
    }
    if (acquiredRelicIds.length > 0) {
      runsWithRelic += 1;
      if (cleared) {
        clearsWithRelic += 1;
      }
    }
    totalFloorReached += floorReached;
    totalTurns += runTotalTurns;
    totalBondAttempts += runBondAttempts;
    totalBondSuccesses += runBondSuccesses;
    if (runBondAttempts > 0) {
      runsWithBondAttempt += 1;
    }
    totalCombatBattles += combatBattleCount;

    const starterSet = new Set(startingSpeciesIds);
    for (const spId of startingSpeciesIds) {
      speciesPicks.set(spId, (speciesPicks.get(spId) ?? 0) + 1);
      if (cleared) {
        speciesWins.set(spId, (speciesWins.get(spId) ?? 0) + 1);
      }
    }
    for (const [spId, dmg] of speciesDamageEntries) {
      if (starterSet.has(spId)) {
        speciesDmg.set(spId, (speciesDmg.get(spId) ?? 0) + dmg);
      }
    }
    for (const [spId, activeTurns] of speciesActiveTurnEntries) {
      if (starterSet.has(spId) && activeTurns > 0) {
        totalStarterOnFieldRuns += 1;
        speciesOnFieldRuns.set(spId, (speciesOnFieldRuns.get(spId) ?? 0) + 1);
        speciesActiveTurnTotal.set(spId, (speciesActiveTurnTotal.get(spId) ?? 0) + activeTurns);
        if (cleared) {
          totalStarterOnFieldWins += 1;
          speciesOnFieldWins.set(spId, (speciesOnFieldWins.get(spId) ?? 0) + 1);
        }
      }
    }

    for (const rId of acquiredRelicIds) {
      relicPicks.set(rId, (relicPicks.get(rId) ?? 0) + 1);
      if (cleared) {
        relicWins.set(rId, (relicWins.get(rId) ?? 0) + 1);
      }
    }

    for (const [skId, cnt] of skillUseEntries) {
      skillUses.set(skId, (skillUses.get(skId) ?? 0) + cnt);
    }
    for (const [skId, dmg] of skillDamageEntries) {
      skillDmg.set(skId, (skillDmg.get(skId) ?? 0) + dmg);
    }
  };

  const buildReport = (): BatchReport => {
    const safeDiv = (num: number, den: number): number => (den > 0 ? num / den : 0);
    const clearRate = safeDiv(clearedCount, seedCount);
    const starterOnFieldBaselineWinRate = safeDiv(totalStarterOnFieldWins, totalStarterOnFieldRuns);
    const relicCohortClearRate = safeDiv(clearsWithRelic, runsWithRelic);
    const floor3MortalityRate = safeDiv(diedInFirst3Count, seedCount);
    const avgFloorReached = safeDiv(totalFloorReached, seedCount);
    const avgTurnsPerBattle = safeDiv(totalTurns, totalCombatBattles);
    const bondAttemptRate = safeDiv(runsWithBondAttempt, seedCount);
    const bondSuccessRate = safeDiv(totalBondSuccesses, totalBondAttempts);

    const floorStats: FloorReportRow[] = [];
    for (let floor = 1; floor <= effectiveMaxFloor; floor += 1) {
      const enteredRuns = floorEntered.get(floor) ?? 0;
      const deathsOnFloor = floorDeaths.get(floor) ?? 0;
      const survivedAfterFloor = Math.max(0, enteredRuns - deathsOnFloor);
      floorStats.push({
        floor,
        enteredRuns,
        deathsOnFloor,
        floorMortalityRate: safeDiv(deathsOnFloor, enteredRuns),
        cumulativeSurvivalRate: safeDiv(survivedAfterFloor, seedCount),
      });
    }

    const speciesStats: SpeciesReportRow[] = dataset.species.map((sp) => {
      const picks = speciesPicks.get(sp.id) ?? 0;
      const wins = speciesWins.get(sp.id) ?? 0;
      const winRate = safeDiv(wins, picks);
      const dmg = speciesDmg.get(sp.id) ?? 0;
      const onFieldRuns = speciesOnFieldRuns.get(sp.id) ?? 0;
      const onFieldWins = speciesOnFieldWins.get(sp.id) ?? 0;
      const onFieldWinRate = safeDiv(onFieldWins, onFieldRuns);
      const totalActiveTurns = speciesActiveTurnTotal.get(sp.id) ?? 0;
      return {
        id: sp.id,
        name: sp.name,
        clan: sp.clan,
        rarity: sp.rarity,
        picks,
        pickRate: safeDiv(picks, seedCount),
        wins,
        winRate,
        winRateDelta: picks > 0 ? winRate - clearRate : 0,
        onFieldRuns,
        onFieldRate: safeDiv(onFieldRuns, seedCount),
        onFieldWins,
        onFieldWinRate,
        onFieldWinContrib: onFieldRuns > 0 ? onFieldWinRate - starterOnFieldBaselineWinRate : 0,
        avgOnFieldTurns: safeDiv(totalActiveTurns, onFieldRuns),
        avgDamageDealt: safeDiv(dmg, picks),
      };
    });

    const rawRelics = dataset.relics.map((r) => {
      const picks = relicPicks.get(r.id) ?? 0;
      const wins = relicWins.get(r.id) ?? 0;
      const winRate = safeDiv(wins, picks);
      return {
        id: r.id,
        name: r.name,
        category: r.category,
        picks,
        pickRate: safeDiv(picks, seedCount),
        wins,
        winRate,
        winRateDelta: picks > 0 ? winRate - relicCohortClearRate : 0,
      };
    });

    const pickedDeltas = rawRelics
      .filter((r) => r.picks > 0)
      .map((r) => r.winRateDelta)
      .sort((a, b) => a - b);

    const relicStats: RelicReportRow[] = rawRelics.map((r) => {
      let percentile = 0;
      if (r.picks > 0 && pickedDeltas.length > 0) {
        const belowOrEqual = pickedDeltas.filter((d) => d <= r.winRateDelta).length;
        percentile = Math.round((belowOrEqual / pickedDeltas.length) * 100);
      }
      return {
        ...r,
        percentile,
      };
    });

    const skillStats: SkillReportRow[] = dataset.skills.map((sk) => {
      const useCount = skillUses.get(sk.id) ?? 0;
      const dmg = skillDmg.get(sk.id) ?? 0;
      return {
        id: sk.id,
        name: sk.name,
        clan: sk.clan,
        useCount,
        avgDamage: safeDiv(dmg, useCount),
      };
    });

    const bottomSpecies: readonly SpeciesReportRow[] = [...speciesStats]
      .sort((a, b) => {
        if (a.winRateDelta !== b.winRateDelta) {
          return a.winRateDelta - b.winRateDelta;
        }
        if (a.onFieldWinContrib !== b.onFieldWinContrib) {
          return a.onFieldWinContrib - b.onFieldWinContrib;
        }
        if (a.pickRate !== b.pickRate) {
          return a.pickRate - b.pickRate;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .slice(0, 3);

    const bottomRelics: readonly RelicReportRow[] = [...relicStats]
      .sort((a, b) => {
        if (a.winRateDelta !== b.winRateDelta) {
          return a.winRateDelta - b.winRateDelta;
        }
        if (a.pickRate !== b.pickRate) {
          return a.pickRate - b.pickRate;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .slice(0, 3);

    const flags: BalanceFlag[] = [];
    if (seedCount >= 50) {
      for (const sp of speciesStats) {
        if (sp.picks === 0) {
          flags.push({
            kind: 'unused_species',
            targetId: sp.id,
            message: `Species ${sp.name} (${sp.id}) was never picked across ${seedCount} runs.`,
          });
        } else if (sp.winRate - clearRate > 0.18) {
          flags.push({
            kind: 'dominant_species',
            targetId: sp.id,
            message: `Species ${sp.name} (${sp.id}) winRate ${(sp.winRate * 100).toFixed(1)}% exceeds baseline by >18pp.`,
          });
        }
        if (seedCount >= 200 && sp.picks >= 20 && sp.winRateDelta < -0.06) {
          flags.push({
            kind: 'weak_species',
            targetId: sp.id,
            message: `Species ${sp.name} (${sp.id}) starter winRateDelta ${signedPp(sp.winRateDelta)} (${sp.picks} picks, on-field ${signedPp(sp.onFieldWinContrib)} across ${sp.onFieldRuns} runs) is >6pp below baseline.`,
          });
        }
      }
      for (const r of relicStats) {
        if (r.picks === 0) {
          flags.push({
            kind: 'unused_relic',
            targetId: r.id,
            message: `Relic ${r.name} (${r.id}) was never acquired across ${seedCount} runs.`,
          });
        } else if (r.winRateDelta > 0.15) {
          flags.push({
            kind: 'dominant_relic',
            targetId: r.id,
            message: `Relic ${r.name} (${r.id}) winRateDelta +${(r.winRateDelta * 100).toFixed(1)}pp is potentially over-tuned.`,
          });
        }
        if (seedCount >= 200 && r.picks >= 20 && r.winRateDelta < -0.08) {
          flags.push({
            kind: 'weak_relic',
            targetId: r.id,
            message: `Relic ${r.name} (${r.id}) winRateDelta ${(r.winRateDelta * 100).toFixed(1)}pp (${r.picks} picks) is >8pp below baseline.`,
          });
        }
      }
      for (const sk of skillStats) {
        if (sk.useCount === 0) {
          flags.push({
            kind: 'unused_skill',
            targetId: sk.id,
            message: `Skill ${sk.name} (${sk.id}) was never triggered across ${seedCount} runs.`,
          });
        }
      }
    }

    const resultHash = fnv1aHash(
      `${seedCount}|${effectiveMaxFloor}|${clearRate.toFixed(6)}|${floor3MortalityRate.toFixed(6)}|${runHashes.join(',')}`,
    );

    return {
      seedCount,
      maxFloor: effectiveMaxFloor,
      resultHash,
      floor3MortalityRate,
      clearRate,
      starterOnFieldBaselineWinRate,
      avgFloorReached,
      avgTurnsPerBattle,
      bondAttemptRate,
      bondSuccessRate,
      floorStats,
      speciesStats,
      relicStats,
      skillStats,
      bottomSpecies,
      bottomRelics,
      flags,
    };
  };

  return {
    get count() {
      return seedCount;
    },
    addRun,
    buildReport,
  };
}

export function runBatchSimulation(
  dataset: CodexDataset,
  seeds: readonly number[],
  options?: SimRunOptions,
): BatchReport {
  assertValidDatasetObject(dataset);
  const normalizedOptions = normalizeSimRunOptions(options);
  if (!Array.isArray(seeds)) {
    throw new RangeError('seeds must be an array of safe integers.');
  }
  const seedLen = seeds.length;
  if (!isValidArrayLength(seedLen)) {
    throw new RangeError(`Invalid seeds length: ${safeFormatValue(seedLen)}.`);
  }
  const normalizedSeeds: number[] = [];
  for (let i = 0; i < seedLen; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(seeds, i)) {
      throw new RangeError(`Invalid seeds[${String(i)}]: sparse hole.`);
    }
    normalizedSeeds.push(normalizeValidSeed(seeds[i]!, `seeds[${String(i)}]`));
  }
  const index = getDatasetIndex(dataset);
  const acc = createBatchSimulationAccumulator(dataset, normalizedOptions);
  const batchRunOptions: SimRunOptions =
    normalizedOptions !== undefined
      ? { ...normalizedOptions, recordTrace: false }
      : { recordTrace: false };

  for (const seed of normalizedSeeds) {
    acc.addRun(simulateRunWithIndex(dataset, seed, batchRunOptions, index));
  }

  return acc.buildReport();
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function signedPct(v: number): string {
  const scaled = v * 100;
  const normalized = Math.abs(scaled) < 0.05 ? 0 : scaled;
  const sign = normalized >= 0 ? '+' : '';
  return `${sign}${normalized.toFixed(1)}%`;
}

function signedPp(v: number): string {
  const scaled = v * 100;
  const normalized = Math.abs(scaled) < 0.05 ? 0 : scaled;
  const sign = normalized >= 0 ? '+' : '';
  return `${sign}${normalized.toFixed(1)}pp`;
}

export function formatReportMarkdown(report: BatchReport): string {
  const lines: string[] = [];
  lines.push(`# Nightcodex Balance Simulation Report (N=${report.seedCount}, MaxFloor=${report.maxFloor})`);
  lines.push('');
  lines.push(`- **Result Hash**: \`${report.resultHash}\``);
  lines.push(`- **Floor 1–3 Mortality Rate**: ${pct(report.floor3MortalityRate)}`);
  lines.push(`- **Full Clear Rate (Floor ${report.maxFloor})**: ${pct(report.clearRate)}`);
  lines.push(`- **Starter On-Field Baseline Win Rate**: ${pct(report.starterOnFieldBaselineWinRate)}`);
  lines.push(`- **Avg Floor Reached**: ${report.avgFloorReached.toFixed(2)}`);
  lines.push(`- **Avg Turns / Battle**: ${report.avgTurnsPerBattle.toFixed(2)}`);
  lines.push(`- **Bond Attempt Rate**: ${pct(report.bondAttemptRate)} (Success: ${pct(report.bondSuccessRate)})`);
  lines.push('');

  lines.push('## Per-Floor Mortality');
  lines.push('| Floor | Entered | Deaths | Floor Mortality% | Cumulative Survival% |');
  lines.push('|---:|---:|---:|---:|---:|');
  for (const row of report.floorStats) {
    lines.push(
      `| Floor ${row.floor} | ${row.enteredRuns} | ${row.deathsOnFloor} | ${pct(row.floorMortalityRate)} | ${pct(row.cumulativeSurvivalRate)} |`,
    );
  }
  lines.push('');

  lines.push('## Weakest Content Audit (Bottom 3 Species & Relics)');
  lines.push('### Bottom 3 Species (Rework / Cut Candidates)');
  lines.push(
    '| Rank | Species | Clan | Rarity | Pick% | Win% | Starter Δpp | OnField% | OnField Win% | OnField Δpp | AvgTurns | AvgDmg |',
  );
  lines.push('|---:|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [idx, sp] of report.bottomSpecies.entries()) {
    lines.push(
      `| #${idx + 1} | ${sp.name} (\`${sp.id}\`) | ${sp.clan} | ${sp.rarity} | ${pct(sp.pickRate)} | ${pct(sp.winRate)} | ${signedPp(sp.winRateDelta)} | ${pct(sp.onFieldRate)} | ${pct(sp.onFieldWinRate)} | ${signedPp(sp.onFieldWinContrib)} | ${sp.avgOnFieldTurns.toFixed(1)} | ${sp.avgDamageDealt.toFixed(1)} |`,
    );
  }
  lines.push('');
  lines.push('### Bottom 3 Relics');
  lines.push('| Rank | Relic | Category | Pick% | Win% | Delta | Percentile |');
  lines.push('|---:|---|---|---:|---:|---:|---:|');
  for (const [idx, r] of report.bottomRelics.entries()) {
    lines.push(
      `| #${idx + 1} | ${r.name} (\`${r.id}\`) | ${r.category} | ${pct(r.pickRate)} | ${pct(r.winRate)} | ${signedPct(r.winRateDelta)} | P${r.percentile} |`,
    );
  }
  lines.push('');

  lines.push('## Species Performance');
  lines.push(
    '| Species | Clan | Rarity | Picks | Pick% | Win% | Starter Δpp | OnField% | OnField Δpp | AvgTurns | AvgDmg |',
  );
  lines.push('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const sp of report.speciesStats) {
    lines.push(
      `| ${sp.name} (\`${sp.id}\`) | ${sp.clan} | ${sp.rarity} | ${sp.picks} | ${pct(sp.pickRate)} | ${pct(sp.winRate)} | ${signedPp(sp.winRateDelta)} | ${pct(sp.onFieldRate)} | ${signedPp(sp.onFieldWinContrib)} | ${sp.avgOnFieldTurns.toFixed(1)} | ${sp.avgDamageDealt.toFixed(1)} |`,
    );
  }
  lines.push('');

  lines.push('## Relic Performance');
  lines.push('| Relic | Category | Picks | Pick% | Win% | Delta | Percentile |');
  lines.push('|---|---|---:|---:|---:|---:|---:|');
  for (const r of report.relicStats) {
    lines.push(
      `| ${r.name} (\`${r.id}\`) | ${r.category} | ${r.picks} | ${pct(r.pickRate)} | ${pct(r.winRate)} | ${signedPct(r.winRateDelta)} | P${r.percentile} |`,
    );
  }
  lines.push('');

  lines.push('## Top / Low Skill Usage');
  lines.push('| Skill | Clan | Uses | AvgDmg |');
  lines.push('|---|---|---:|---:|');
  for (const sk of report.skillStats) {
    lines.push(`| ${sk.name} (\`${sk.id}\`) | ${sk.clan} | ${sk.useCount} | ${sk.avgDamage.toFixed(1)} |`);
  }

  if (report.flags.length > 0) {
    lines.push('');
    lines.push('## Balance Flags');
    for (const flag of report.flags) {
      lines.push(`- [${flag.kind}] ${flag.message}`);
    }
  }

  return lines.join('\n');
}

export type LockstepBattleAction =
  | { readonly type: 'use_skill'; readonly skillIndex: number }
  | { readonly type: 'switch_active'; readonly partyIndex: number }
  | { readonly type: 'attempt_pact' };

export interface CanonicalUnitSnapshot {
  readonly speciesId: string;
  readonly row: 'front' | 'back';
  readonly hp: number;
  readonly maxHp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
  readonly shield: number;
  readonly charge: number;
  readonly weakness: number;
  readonly hostility: number;
  readonly enrageStacks: number;
}

export interface CanonicalBattleFrame {
  readonly frame: number;
  readonly turn: number;
  readonly phase: 'battle' | 'explore' | 'gameover';
  readonly activeIndex: number;
  readonly floorHostility: number;
  readonly enemyShieldBroken: boolean;
  readonly enemyAdvantageHits: number;
  readonly pactChanceBp: number | null;
  readonly pactConditionMet: boolean | null;
  readonly party: readonly CanonicalUnitSnapshot[];
  readonly enemies: readonly CanonicalUnitSnapshot[];
  readonly frameHash: string;
}

export type CanonicalBattleFrameBody = Omit<CanonicalBattleFrame, 'frameHash'>;

export interface StandaloneBattleTraceConfig {
  readonly seed: number;
  readonly floor: number;
  readonly starterSpeciesIds: readonly string[];
  readonly enemySpeciesId: string;
  readonly encounterId?: string;
  readonly mode: 'raw_encounter' | 'normalized_entry';
  readonly turnOrder?: 'player_first' | 'spd';
  readonly actions: readonly LockstepBattleAction[];
}

export interface StandaloneBattleStepRecord {
  readonly frame: number;
  readonly action: LockstepBattleAction;
  readonly actionConsumedTurn: boolean;
  readonly actionRejectedReason: string | null;
}

export interface StandaloneBattleTrace {
  readonly mode: 'raw_encounter' | 'normalized_entry';
  readonly seed: number;
  readonly floor: number;
  readonly encounterId: string;
  readonly frames: readonly CanonicalBattleFrame[];
  readonly steps: readonly StandaloneBattleStepRecord[];
  readonly traceHash: string;
}

function canonicalizeUnitSnapshot(unit: CanonicalUnitSnapshot): CanonicalUnitSnapshot {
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
    enrageStacks: unit.enrageStacks,
  };
}

export function computeCanonicalFrameHash(frame: CanonicalBattleFrameBody): string {
  return fnv1aHash(
    JSON.stringify({
      frame: frame.frame,
      turn: frame.turn,
      phase: frame.phase,
      activeIndex: frame.activeIndex,
      floorHostility: frame.floorHostility,
      enemyShieldBroken: frame.enemyShieldBroken,
      enemyAdvantageHits: frame.enemyAdvantageHits,
      pactChanceBp: frame.pactChanceBp,
      pactConditionMet: frame.pactConditionMet,
      party: frame.party.map(canonicalizeUnitSnapshot),
      enemies: frame.enemies.map(canonicalizeUnitSnapshot),
    }),
  );
}

function resolveStrictRarityRank(rarity: Rarity): number {
  if (rarity === 'boss') return 4;
  if (rarity === 'rare') return 3;
  if (rarity === 'uncommon') return 2;
  return 1;
}

function selectStrictFullPartyReplacementSlot(
  partyMembers: readonly CombatUnit[],
  activeIndex: number,
  target: CombatUnit,
): number {
  const firstFaintedIdx = partyMembers.findIndex((member) => !isAlive(member));
  if (firstFaintedIdx !== -1) {
    return firstFaintedIdx;
  }
  let weakestBenchIdx = -1;
  let weakestRank = Number.MAX_SAFE_INTEGER;
  let weakestHp = 1n;
  let weakestMaxHp = 1n;
  for (let idx = 0; idx < partyMembers.length; idx += 1) {
    if (idx === activeIndex) {
      continue;
    }
    const member = partyMembers[idx];
    if (member === undefined) {
      continue;
    }
    const rank = resolveStrictRarityRank(member.species.rarity);
    const safeMaxHp = Math.max(1, Math.floor(member.maxHp));
    const safeHp = Math.max(0, Math.floor(member.hp));
    const hpBig = BigInt(safeHp);
    const maxHpBig = BigInt(safeMaxHp);
    const ratioCmp = weakestBenchIdx === -1 ? -1n : hpBig * weakestMaxHp - weakestHp * maxHpBig;
    const isLowerPriority =
      weakestBenchIdx === -1 ||
      rank < weakestRank ||
      (rank === weakestRank && ratioCmp < 0n) ||
      (rank === weakestRank && ratioCmp === 0n && idx > weakestBenchIdx);
    if (isLowerPriority) {
      weakestBenchIdx = idx;
      weakestRank = rank;
      weakestHp = hpBig;
      weakestMaxHp = maxHpBig;
    }
  }
  if (weakestBenchIdx === -1) {
    return -1;
  }
  const targetRank = resolveStrictRarityRank(target.species.rarity);
  const alreadyOwned = partyMembers.some((member) => member.species.id === target.species.id);
  if (targetRank > weakestRank || (targetRank === weakestRank && !alreadyOwned)) {
    return weakestBenchIdx;
  }
  return -1;
}

function snapshotCombatUnit(unit: CombatUnit, battleEnemyEnrageStacks?: number): CanonicalUnitSnapshot {
  const isBondedEnemy = unit.side === 'enemy' && unit.bonded;
  return {
    speciesId: unit.species.id,
    row: unit.row,
    hp: isBondedEnemy ? 0 : unit.hp,
    maxHp: unit.maxHp,
    atk: Math.round(effectiveAtk(unit)),
    def: Math.round(effectiveDef(unit)),
    spd: Math.round(effectiveSpd(unit)),
    shield: isBondedEnemy ? 0 : unit.shield,
    charge: unit.charge,
    weakness: unit.statuses.weakness,
    hostility: unit.hostility,
    enrageStacks: unit.side === 'enemy' ? (battleEnemyEnrageStacks ?? unit.bondFailCount) : 0,
  };
}

export function runStandaloneBattleTrace(
  dataset: CodexDataset,
  config: StandaloneBattleTraceConfig,
): StandaloneBattleTrace {
  assertValidDatasetObject(dataset);
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new RangeError('Invalid config: expected a non-null plain object.');
  }
  const validSeed = normalizeValidSeed(config.seed, 'config.seed');
  const floor = config.floor;
  if (!Number.isInteger(floor) || floor < 1 || floor > MAX_SIM_FLOOR) {
    throw new RangeError(
      `Invalid config.floor: ${safeFormatValue(floor)}. Expected an integer in [1, ${String(MAX_SIM_FLOOR)}].`,
    );
  }
  const rawStarters = config.starterSpeciesIds;
  if (!Array.isArray(rawStarters)) {
    throw new RangeError('runStandaloneBattleTrace requires starterSpeciesIds as an array of 1..3 species IDs.');
  }
  const starterCount = rawStarters.length;
  if (!isValidArrayLength(starterCount) || starterCount === 0 || starterCount > 3) {
    throw new RangeError('runStandaloneBattleTrace requires starterSpeciesIds as an array of 1..3 species IDs.');
  }
  const starterSpeciesIds: string[] = [];
  for (let i = 0; i < starterCount; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawStarters, i)) {
      throw new RangeError(`Invalid starterSpeciesIds[${String(i)}]: expected a non-empty string.`);
    }
    const id = rawStarters[i];
    if (typeof id !== 'string' || id.length === 0) {
      throw new RangeError(`Invalid starterSpeciesIds[${String(i)}]: expected a non-empty string.`);
    }
    starterSpeciesIds.push(id);
  }
  const enemySpeciesId = config.enemySpeciesId;
  if (typeof enemySpeciesId !== 'string' || enemySpeciesId.length === 0) {
    throw new RangeError(`Invalid enemySpeciesId: expected a non-empty string.`);
  }
  const mode = config.mode;
  if (mode !== 'raw_encounter' && mode !== 'normalized_entry') {
    throw new RangeError(
      `Invalid config.mode: ${safeFormatValue(mode)}. Expected 'raw_encounter' or 'normalized_entry'.`,
    );
  }
  const turnOrder = config.turnOrder;
  if (turnOrder !== undefined && turnOrder !== 'player_first' && turnOrder !== 'spd') {
    throw new RangeError(
      `Invalid config.turnOrder: ${safeFormatValue(turnOrder)}. Expected 'player_first' or 'spd'.`,
    );
  }
  const encounterId = config.encounterId;
  if (encounterId !== undefined && (typeof encounterId !== 'string' || encounterId.length === 0)) {
    throw new RangeError(
      `Invalid config.encounterId: ${safeFormatValue(encounterId)}. Expected a non-empty string.`,
    );
  }
  const rawActions = config.actions;
  if (!Array.isArray(rawActions)) {
    throw new RangeError('Invalid config.actions: expected a dense array of action objects.');
  }
  const actionCount = rawActions.length;
  if (!isValidArrayLength(actionCount) || actionCount > 10_000) {
    throw new RangeError('Invalid config.actions: expected a dense array of action objects.');
  }
  const actions: StandaloneBattleTraceConfig['actions'][number][] = [];
  for (let i = 0; i < actionCount; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawActions, i)) {
      throw new RangeError(
        `Invalid config.actions[${String(i)}]: expected action type in ('use_skill', 'switch_active', 'attempt_pact').`,
      );
    }
    const act = rawActions[i];
    if (act === null || typeof act !== 'object' || Array.isArray(act)) {
      throw new RangeError(
        `Invalid config.actions[${String(i)}]: expected action type in ('use_skill', 'switch_active', 'attempt_pact').`,
      );
    }
    const actType = act.type;
    if (actType === 'use_skill') {
      actions.push({ type: 'use_skill', skillIndex: act.skillIndex });
    } else if (actType === 'switch_active') {
      actions.push({ type: 'switch_active', partyIndex: act.partyIndex });
    } else if (actType === 'attempt_pact') {
      actions.push({ type: 'attempt_pact' });
    } else {
      throw new RangeError(
        `Invalid config.actions[${String(i)}]: expected action type in ('use_skill', 'switch_active', 'attempt_pact').`,
      );
    }
  }

  const { speciesMap, skillMap } = getDatasetIndex(dataset);

  const starterSpecies: SpeciesDef[] = [];
  for (const id of starterSpeciesIds) {
    const sp = speciesMap.get(id);
    if (sp === undefined) {
      throw new Error(`Unknown starter species ID "${String(id)}" in runStandaloneBattleTrace.`);
    }
    starterSpecies.push(sp);
  }

  const enemySpecies = speciesMap.get(enemySpeciesId);
  if (enemySpecies === undefined) {
    throw new Error(`Unknown enemy species ID "${String(enemySpeciesId)}" in runStandaloneBattleTrace.`);
  }

  const rng = createRng(validSeed);
  const relicAgg = aggregateRelics([]);

  let playerSquad: CombatUnit[];
  let enemies: CombatUnit[];
  let resolvedEncounterId: string;

  if (mode === 'raw_encounter') {
    let encounter =
      encounterId !== undefined
        ? dataset.encounters.find((e) => e.id === encounterId)
        : undefined;
    if (encounter === undefined) {
      encounter = dataset.encounters.find(
        (e) =>
          e.floorMin <= floor &&
          floor <= e.floorMax &&
          e.enemies.some((slot) => slot.speciesId === enemySpeciesId),
      );
    }
    if (encounter === undefined) {
      encounter = dataset.encounters.find((e) =>
        e.enemies.some((slot) => slot.speciesId === enemySpeciesId),
      );
    }

    // Align raw_encounter battle entry to src/sim contract: no random starter affixes, active front / bench back, charge=1, baseHostility
    playerSquad = starterSpecies.map((sp, idx) => {
      const unit = createPlayerUnit(idx, sp, [], skillMap, 0);
      unit.row = idx === 0 ? 'front' : 'back';
      unit.charge = 1;
      unit.hostility = Math.max(0, Math.floor(sp.baseHostility));
      return unit;
    });

    if (encounter !== undefined) {
      resolvedEncounterId = encounter.id;
      enemies = [];
      for (const [slotIdx, slot] of encounter.enemies.entries()) {
        const sp = speciesMap.get(slot.speciesId);
        if (sp === undefined) {
          continue;
        }
        const enemyUnit = createEnemyUnit(
          slotIdx,
          sp,
          slot.row,
          slot.levelScale,
          slot.extraShield ?? 0,
          relicAgg.hostilityDelta,
          skillMap,
        );
        enemyUnit.charge = 1;
        enemies.push(enemyUnit);
      }
    } else {
      resolvedEncounterId = `raw_${enemySpeciesId}`;
      const fallbackEnemy = createEnemyUnit(0, enemySpecies, 'front', 1.0, 0, relicAgg.hostilityDelta, skillMap);
      fallbackEnemy.charge = 1;
      enemies = [fallbackEnemy];
    }
  } else {
    resolvedEncounterId = encounterId ?? `normalized_${enemySpeciesId}`;
    playerSquad = starterSpecies.map((sp, idx) => {
      const unit = createPlayerUnit(idx, sp, [], skillMap, 0);
      unit.row = idx === 0 ? 'front' : 'back';
      unit.charge = 1;
      unit.hostility = Math.max(0, Math.floor(sp.baseHostility));
      return unit;
    });
    const enemyUnit = createEnemyUnit(0, enemySpecies, 'front', 1.0, 0, 0, skillMap);
    enemyUnit.charge = 1;
    enemyUnit.hostility = Math.max(0, Math.floor(enemySpecies.baseHostility));
    enemyUnit.shield = Math.max(0, Math.floor(enemySpecies.startingShield ?? 0));
    enemies = [enemyUnit];
  }

  const ctx: BattleContext = {
    floor,
    relicAgg,
    playerSquad,
    activePlayerIndex: 0,
    enemies,
    rng,
    trace: [],
    recordTrace: false,
    speciesDamageDealt: createCounterRecord(),
    speciesActiveTurns: createCounterRecord(),
    skillUseCount: createCounterRecord(),
    skillDamageDealt: createCounterRecord(),
    bondAttempts: 0,
    bondSuccesses: 0,
    enemyAdvantageHits: 0,
    bondedSpecies: [],
    strictLiveParity: true,
    newlyAppliedCooldowns: new Map<CombatUnit, Set<string>>(),
  };

  // Mirror src/sim/index.ts:5360-5395: both raw_encounter and normalized_entry trigger battle-start on_enter passives at Frame 0
  const activeStart = getActivePlayer(ctx);
  if (activeStart !== undefined) {
    triggerPassiveSkills(ctx, activeStart, 'on_enter', ctx.enemies.find(isAlive), 0);
    syncEnemyRowsInPlace(ctx);
    getActivePlayer(ctx);
    for (const enemy of ctx.enemies) {
      if (!isAlive(enemy) || !ctx.playerSquad.some(isAlive)) {
        continue;
      }
      triggerPassiveSkills(ctx, enemy, 'on_enter', getActivePlayer(ctx), 0);
      syncEnemyRowsInPlace(ctx);
      getActivePlayer(ctx);
    }
  }

  let turn = 1;
  let pactAttempts = 0;
  let floorHostility = 0;
  let enemyEnrageStacks = 0;

  const resolvePhase = (): 'battle' | 'explore' | 'gameover' => {
    if (!ctx.playerSquad.some(isAlive)) {
      return 'gameover';
    }
    if (!ctx.enemies.some(isAlive)) {
      return 'explore';
    }
    return 'battle';
  };

  const captureFrame = (frameIndex: number): CanonicalBattleFrame => {
    const phase = resolvePhase();
    let pactChanceBp: number | null = null;
    let pactConditionMet: boolean | null = null;

    if (phase === 'battle') {
      const primaryEnemy = ctx.enemies.find(isAlive);
      const active = ctx.playerSquad[ctx.activePlayerIndex];
      if (primaryEnemy !== undefined) {
        const sameClanCount = ctx.playerSquad.filter(
          (u) => isAlive(u) && u.species.clan === primaryEnemy.species.clan,
        ).length;
        const affixBondBonus = active !== undefined ? getAffixBondBonus(active) : 0;
        const evaluation = evaluateBondChance(
          { ...primaryEnemy, hostility: Math.max(0, floorHostility + primaryEnemy.hostility) },
          sameClanCount,
          ctx.floor,
          0,
          affixBondBonus,
        );
        pactChanceBp = Math.round(evaluation.breakdown.clampedChance * 10000);
        pactConditionMet = evaluation.conditionMet;
      }
    }

    const body: CanonicalBattleFrameBody = {
      frame: frameIndex,
      turn,
      phase,
      activeIndex: ctx.activePlayerIndex,
      floorHostility,
      enemyShieldBroken: ctx.enemies.some((e) => e.shieldBroken),
      enemyAdvantageHits: ctx.enemyAdvantageHits,
      pactChanceBp,
      pactConditionMet,
      party: ctx.playerSquad.map((u) => snapshotCombatUnit(u)),
      enemies: ctx.enemies.map((u) => snapshotCombatUnit(u, enemyEnrageStacks)),
    };

    return {
      ...body,
      frameHash: computeCanonicalFrameHash(body),
    };
  };

  const frames: CanonicalBattleFrame[] = [captureFrame(0)];
  const steps: StandaloneBattleStepRecord[] = [];

  for (const action of actions) {
    if (resolvePhase() !== 'battle') {
      break;
    }

    ctx.newlyAppliedCooldowns?.clear();
    for (const u of ctx.playerSquad) {
      u.onHitTriggeredThisTurn = false;
    }
    for (const e of ctx.enemies) {
      e.onHitTriggeredThisTurn = false;
    }

    let actionConsumedTurn = false;
    let actionRejectedReason: string | null = null;
    const useSpdOrder = turnOrder === 'spd';

    let switchTurnIntents: Map<CombatUnit, SkillDef> | undefined;

    const runEnemyList = (enemiesToAct: readonly CombatUnit[]): void => {
      for (const enemy of enemiesToAct) {
        if (!isAlive(enemy) || resolvePhase() !== 'battle') {
          continue;
        }
        const currentActive = getActivePlayer(ctx);
        if (currentActive === undefined) {
          break;
        }
        let chosenSkill: SkillDef | undefined;
        const telegraphed = switchTurnIntents?.get(enemy);
        if (telegraphed !== undefined) {
          const telegraphedTarget = resolveStrictEnemyPrimaryTarget(ctx, currentActive, telegraphed);
          if (isSkillAffordable(enemy, telegraphed, telegraphedTarget, 1)) {
            chosenSkill = telegraphed;
          }
        }
        if (chosenSkill === undefined) {
          chosenSkill = selectStrictEnemySkill(ctx, enemy, currentActive);
        }
        if (chosenSkill !== undefined) {
          executeSkill(ctx, enemy, chosenSkill, 0);
        }
      }
    };

    const splitEnemiesBySpd = (
      playerSpd: number,
    ): { readonly faster: readonly CombatUnit[]; readonly slower: readonly CombatUnit[] } => {
      const living = ctx.enemies.filter(isAlive);
      if (!useSpdOrder) {
        return { faster: [], slower: living };
      }
      const faster = living
        .filter((e) => effectiveSpd(e) > playerSpd)
        .sort((a, b) => effectiveSpd(b) - effectiveSpd(a));
      const slower = living
        .filter((e) => effectiveSpd(e) <= playerSpd)
        .sort((a, b) => effectiveSpd(b) - effectiveSpd(a));
      return { faster, slower };
    };

    let slowerEnemies: readonly CombatUnit[] = [];

    switch (action.type) {
      case 'use_skill': {
        const active = getActivePlayer(ctx);
        if (active === undefined) {
          actionRejectedReason = 'no_active_creature';
          break;
        }
        const skillIdx = action.skillIndex;
        if (!Number.isInteger(skillIdx) || skillIdx < 0 || skillIdx >= active.skills.length) {
          actionRejectedReason = 'skill_index_out_of_bounds';
          break;
        }
        const skill = active.skills[skillIdx];
        if (skill === undefined) {
          actionRejectedReason = 'skill_index_out_of_bounds';
          break;
        }
        const livingEnemies = ctx.enemies.filter(isAlive);
        const frontOpp = livingEnemies.find((e) => e.row === 'front') ?? livingEnemies[0];
        const backOpp = livingEnemies.find((e) => e.row === 'back') ?? frontOpp;
        const primaryOpp = skill.target === 'enemy_back' ? backOpp : frontOpp;

        if (skill.trigger !== 'active') {
          actionRejectedReason = 'passive_skill_not_castable';
          break;
        }
        if (!isSkillAffordable(active, skill, primaryOpp, ctx.relicAgg.selfHpCostMult)) {
          switch (skill.cost.type) {
            case 'charge':
              actionRejectedReason = 'insufficient_charge';
              break;
            case 'hp_pct':
              actionRejectedReason = 'insufficient_hp';
              break;
            case 'cooldown':
              actionRejectedReason = 'skill_on_cooldown';
              break;
            case 'stacks':
              actionRejectedReason = 'insufficient_stacks';
              break;
            default:
              actionRejectedReason = 'cost_not_met';
              break;
          }
          break;
        }

        const { faster, slower } = splitEnemiesBySpd(effectiveSpd(active));
        slowerEnemies = slower;
        if (faster.length > 0) {
          runEnemyList(faster);
        }

        if (isAlive(active) && resolvePhase() === 'battle') {
          let canExecuteNow = true;
          if (skill.cost.type === 'stacks') {
            const liveEnemiesNow = ctx.enemies.filter(isAlive);
            const liveFrontNow = liveEnemiesNow.find((e) => e.row === 'front') ?? liveEnemiesNow[0];
            const liveBackNow = liveEnemiesNow.find((e) => e.row === 'back') ?? liveFrontNow;
            const livePrimaryNow = skill.target === 'enemy_back' ? liveBackNow : liveFrontNow;
            canExecuteNow = isSkillAffordable(active, skill, livePrimaryNow, ctx.relicAgg.selfHpCostMult);
          }
          if (canExecuteNow) {
            executeSkill(ctx, active, skill, 0);
          } else {
            actionRejectedReason = 'stacks_lost_mid_turn';
          }
        }
        actionConsumedTurn = true;
        break;
      }

      case 'switch_active': {
        const targetIdx = action.partyIndex;
        if (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= ctx.playerSquad.length) {
          actionRejectedReason = 'member_index_out_of_bounds';
          break;
        }
        if (targetIdx === ctx.activePlayerIndex) {
          actionRejectedReason = 'member_already_active';
          break;
        }
        const outgoing = ctx.playerSquad[ctx.activePlayerIndex];
        if (outgoing === undefined || !isAlive(outgoing)) {
          actionRejectedReason = 'no_active_creature';
          break;
        }
        const incoming = ctx.playerSquad[targetIdx];
        if (incoming === undefined || !isAlive(incoming)) {
          actionRejectedReason = 'member_fainted';
          break;
        }
        // Mirror src/sim/battle/combat.ts:2913-2936: honor turn-start telegraphed enemy intents during switch_active
        switchTurnIntents = new Map<CombatUnit, SkillDef>();
        for (const enemy of ctx.enemies) {
          if (!isAlive(enemy)) {
            continue;
          }
          const intentSkill = selectStrictEnemySkill(ctx, enemy, outgoing);
          if (intentSkill !== undefined) {
            switchTurnIntents.set(enemy, intentSkill);
          }
        }
        const { faster, slower } = splitEnemiesBySpd(effectiveSpd(outgoing));
        slowerEnemies = slower;
        if (faster.length > 0) {
          runEnemyList(faster);
        }
        actionConsumedTurn = true;
        if (isAlive(outgoing) && isAlive(incoming) && resolvePhase() === 'battle') {
          dischargeEcho(ctx, outgoing, 0);
          if (isAlive(incoming)) {
            ctx.activePlayerIndex = targetIdx;
            for (const [idx, member] of ctx.playerSquad.entries()) {
              member.row = idx === ctx.activePlayerIndex ? 'front' : 'back';
            }
            if (ctx.enemies.some(isAlive)) {
              triggerPassiveSkills(ctx, incoming, 'on_enter', ctx.enemies.find(isAlive), 0);
              if (!isAlive(incoming) && resolvePhase() === 'battle') {
                getActivePlayer(ctx);
              }
            }
          }
        } else if (!isAlive(outgoing) && resolvePhase() === 'battle') {
          getActivePlayer(ctx);
          for (const [idx, member] of ctx.playerSquad.entries()) {
            member.row = idx === ctx.activePlayerIndex ? 'front' : 'back';
          }
        }
        break;
      }

      case 'attempt_pact': {
        const active = getActivePlayer(ctx);
        if (active === undefined || !isAlive(active)) {
          actionRejectedReason = 'no_active_creature';
          break;
        }
        if (pactAttempts >= STRICT_MAX_PACT_ATTEMPTS) {
          actionRejectedReason = 'pact_attempts_exhausted';
          break;
        }
        const target = ctx.enemies.find(isAlive);
        if (target === undefined) {
          actionRejectedReason = 'no_living_enemy';
          break;
        }
        const sameClanCount = ctx.playerSquad.filter(
          (u) => isAlive(u) && u.species.clan === target.species.clan,
        ).length;
        const evaluation = evaluateBondChance(
          { ...target, hostility: Math.max(0, floorHostility + target.hostility) },
          sameClanCount,
          ctx.floor,
          0,
          getAffixBondBonus(active),
        );
        if (!evaluation.conditionMet) {
          actionRejectedReason = 'pact_condition_not_met';
          break;
        }
        const { faster, slower } = splitEnemiesBySpd(effectiveSpd(active));
        slowerEnemies = slower;
        if (faster.length > 0) {
          runEnemyList(faster);
        }
        actionConsumedTurn = true;
        if (isAlive(active) && isAlive(target) && resolvePhase() === 'battle') {
          const liveSameClanCount = ctx.playerSquad.filter(
            (u) => isAlive(u) && u.species.clan === target.species.clan,
          ).length;
          const liveEval = evaluateBondChance(
            { ...target, hostility: Math.max(0, floorHostility + target.hostility) },
            liveSameClanCount,
            ctx.floor,
            0,
            getAffixBondBonus(active),
          );
          if (liveEval.conditionMet) {
            pactAttempts += 1;
            ctx.bondAttempts += 1;
            if (ctx.rng.next() < liveEval.chance) {
              target.bonded = true;
              ctx.bondSuccesses += 1;
              ctx.bondedSpecies.push(target.species);
              // Mirror src/sim createRecruitedCreature (floor > 1 growth +3 maxHp / +1 atk / +1 def per level)
              // + selectFullPartyReplacementSlot (src/sim/battle/combat.ts:110-112, 975-1038, 1166-1190, 2799-2837)
              const createRecruited = (slotIdx: number): CombatUnit => {
                const gainedLevels = Math.max(0, ctx.floor - 1);
                const recruited = createPlayerUnit(slotIdx, target.species, [], skillMap, 0);
                recruited.maxHp += gainedLevels * 3;
                recruited.baseAtk += gainedLevels * 1;
                recruited.baseDef += gainedLevels * 1;
                recruited.row = slotIdx === ctx.activePlayerIndex ? 'front' : 'back';
                recruited.hp = Math.max(
                  1,
                  Math.min(recruited.maxHp, Math.max(Math.floor(recruited.maxHp / 2), target.hp)),
                );
                recruited.shield = 0;
                recruited.charge = 1;
                recruited.hostility = 0;
                return recruited;
              };
              if (ctx.playerSquad.length < 3) {
                ctx.playerSquad.push(createRecruited(ctx.playerSquad.length));
              } else {
                const replaceIdx = selectStrictFullPartyReplacementSlot(
                  ctx.playerSquad,
                  ctx.activePlayerIndex,
                  target,
                );
                if (replaceIdx >= 0 && replaceIdx < ctx.playerSquad.length) {
                  ctx.playerSquad[replaceIdx] = createRecruited(replaceIdx);
                  for (const [idx, member] of ctx.playerSquad.entries()) {
                    member.row = idx === ctx.activePlayerIndex ? 'front' : 'back';
                  }
                }
              }
              syncEnemyRowsInPlace(ctx);
            } else {
              // Mirror src/sim/battle/combat.ts:2861-2878 failed pact enrage & floorHostility delta
              target.bondFailCount += 1;
              enemyEnrageStacks += 1;
              target.baseAtk = Math.max(
                target.baseAtk + 2,
                Math.floor((target.baseAtk * 12500) / 10000),
              );
              target.baseDef = Math.max(
                target.baseDef + 1,
                Math.floor((target.baseDef * 11500) / 10000),
              );
              target.hostility += 15;
              floorHostility += 5;
            }
          } else {
            actionRejectedReason = 'pact_condition_invalidated_mid_turn';
          }
        }
        break;
      }
    }

    if (actionConsumedTurn && resolvePhase() === 'battle') {
      runEnemyList(slowerEnemies);

      if (resolvePhase() === 'battle') {
        const endActive = getActivePlayer(ctx);
        const processedEotUnits = new Set<CombatUnit>();
        if (endActive !== undefined && resolvePhase() === 'battle') {
          processedEotUnits.add(endActive);
          processEndOfTurnEffects(ctx, endActive);
          if (!isAlive(endActive) && resolvePhase() === 'battle') {
            getActivePlayer(ctx);
          }
        }
        if (resolvePhase() === 'battle') {
          for (let idx = 0; idx < ctx.playerSquad.length; idx += 1) {
            if (resolvePhase() !== 'battle') {
              break;
            }
            const benchMember = ctx.playerSquad[idx];
            if (
              benchMember === undefined ||
              !isAlive(benchMember) ||
              processedEotUnits.has(benchMember)
            ) {
              continue;
            }
            processedEotUnits.add(benchMember);
            if (benchMember.statuses.corrode > 0) {
              const dot = Math.max(1, Math.round(benchMember.statuses.corrode * 3 * 0.75));
              const hadShield = benchMember.shield > 0;
              let rem = dot;
              if (benchMember.shield > 0) {
                const absorbed = Math.min(benchMember.shield, rem);
                benchMember.shield -= absorbed;
                rem -= absorbed;
              }
              if (hadShield && benchMember.shield === 0) {
                benchMember.shieldBroken = true;
              }
              benchMember.hp = Math.max(0, benchMember.hp - rem);
              benchMember.statuses.corrode = Math.max(0, benchMember.statuses.corrode - 1);
              if (!isAlive(benchMember)) {
                if (idx === ctx.activePlayerIndex && resolvePhase() === 'battle') {
                  getActivePlayer(ctx);
                }
                continue;
              }
            }
            // Only decay transient debuffs on true bench units; a replacement promoted mid-EOT
            // keeps its transient statuses intact per src/sim's EOT no-spillover contract.
            if (idx !== ctx.activePlayerIndex && isAlive(benchMember)) {
              if (benchMember.statuses.vulnerable > 0) {
                benchMember.statuses.vulnerable -= 1;
              }
              if (benchMember.statuses.charge_lock > 0) {
                benchMember.statuses.charge_lock -= 1;
              }
            }
          }
        }
        if (resolvePhase() === 'battle') {
          for (const enemy of ctx.enemies) {
            if (resolvePhase() !== 'battle') {
              break;
            }
            processEndOfTurnEffects(ctx, enemy);
          }
          syncEnemyRowsInPlace(ctx);
        }
        // Mirror src/sim/battle/combat.ts:3794 advanceSkillCooldownsBatch: tick cooldowns once at turn end
        // for all participants (including bench party members), skipping cooldowns applied on this turn.
        if (resolvePhase() === 'battle') {
          for (const member of ctx.playerSquad) {
            tickUnitCooldowns(ctx, member);
          }
          for (const enemy of ctx.enemies) {
            tickUnitCooldowns(ctx, enemy);
          }
        }
      }

      getActivePlayer(ctx);
      for (const [idx, member] of ctx.playerSquad.entries()) {
        member.row = idx === ctx.activePlayerIndex ? 'front' : 'back';
      }

      if (resolvePhase() === 'battle') {
        turn += 1;
      }
    }

    // Mirror src/sim applyPostBattleRecovery (clearBattleStatuses + 10% post-battle heal) upon battle victory/pact -> explore
    if (actionConsumedTurn && resolvePhase() === 'explore') {
      getActivePlayer(ctx);
      for (const [idx, member] of ctx.playerSquad.entries()) {
        member.row = idx === ctx.activePlayerIndex ? 'front' : 'back';
        member.statuses.corrode = 0;
        member.statuses.seal = 0;
        member.statuses.echo = 0;
        member.statuses.ember = 0;
        member.statuses.weakness = 0;
        member.statuses.vulnerable = 0;
        member.statuses.charge_lock = 0;
        member.pendingEchoDamage = 0;
        member.shield = 0;
        if (member.hp > 0 && member.hp < member.maxHp) {
          const healAmount = Math.min(
            member.maxHp - member.hp,
            Math.max(1, Math.floor((member.maxHp * 1000) / 10000)),
          );
          member.hp += healAmount;
        }
      }
    }

    const nextFrameIndex = frames.length;
    frames.push(captureFrame(nextFrameIndex));
    steps.push({
      frame: nextFrameIndex,
      action,
      actionConsumedTurn,
      actionRejectedReason,
    });
  }

  const traceHash = fnv1aHash(
    JSON.stringify({
      mode,
      seed: validSeed,
      floor,
      encounterId: resolvedEncounterId,
      frameHashes: frames.map((f) => f.frameHash),
      steps: steps.map((s) => `${String(s.frame)}:${s.action.type}:${s.actionConsumedTurn ? '1' : '0'}:${s.actionRejectedReason ?? ''}`),
    }),
  );

  return {
    mode,
    seed: validSeed,
    floor,
    encounterId: resolvedEncounterId,
    frames,
    steps,
    traceHash,
  };
}

export type SimCliParseResult =
  | { readonly kind: 'help' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'run';
      readonly single: boolean;
      readonly runs: number;
      readonly seed: number;
      readonly maxFloor?: number;
      readonly codexBonus: number;
    };

const STRICT_INT_RE = /^-?\d+$/;
const STRICT_FINITE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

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

function parseStrictFiniteFloat(raw: string, flagName: string): number | string {
  if (!STRICT_FINITE_NUMBER_RE.test(raw)) {
    return `Invalid value for ${flagName}: "${raw}". Expected a finite number.`;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return `Non-finite value for ${flagName}: "${raw}".`;
  }
  return parsed === 0 ? 0 : parsed;
}

export function formatSimHelp(): string {
  return [
    'Nightcodex Standalone Balance Simulator (sim.ts)',
    '',
    'Usage:',
    '  node --import ./tools/balance/ts-loader.mjs tools/balance/sim.ts [options]',
    '',
    'Options:',
    `  --runs=<N>             Number of batch seeds to run (default 1000, integer in 1..${String(MAX_SEED_RANGE_COUNT)})`,
    '  --seed=<N>             Starting seed (default 10001, safe integer)',
    `  --max-floor=<N>        Max floor override (optional, integer in 1..${String(MAX_SIM_FLOOR)})`,
    `  --codex-bonus=<float>  Codex completion stat bonus (default 0, finite number in ${String(MIN_CODEX_COMPLETION_BONUS)}..${String(MAX_CODEX_COMPLETION_BONUS)})`,
    '  --single               Run a single traced simulation for --seed instead of batch report',
    '  -h, --help             Show this help message (invalid/unknown options exit with code 2)',
    '',
  ].join('\n');
}

function snapshotValidSimCliArgs(args: unknown): readonly string[] {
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

export function parseSimCliArgs(args: readonly string[]): SimCliParseResult {
  const safeArgs = snapshotValidSimCliArgs(args);
  if (safeArgs.includes('--help') || safeArgs.includes('-h')) {
    return { kind: 'help' };
  }

  let single = false;
  let runs = 1000;
  let seed = 10001;
  let maxFloor: number | undefined;
  let codexBonus = 0;

  for (const arg of safeArgs) {
    if (arg === '--single') {
      single = true;
      continue;
    }
    if (arg.startsWith('--runs=')) {
      const parsed = parseStrictSafeInt(arg.slice('--runs='.length), '--runs');
      if (typeof parsed === 'string') {
        return { kind: 'error', message: parsed };
      }
      if (parsed < 1 || parsed > MAX_SEED_RANGE_COUNT) {
        return {
          kind: 'error',
          message: `Invalid value for --runs: ${String(parsed)}. Expected an integer in [1, ${String(MAX_SEED_RANGE_COUNT)}].`,
        };
      }
      runs = parsed;
      continue;
    }
    if (arg.startsWith('--seed=')) {
      const parsed = parseStrictSafeInt(arg.slice('--seed='.length), '--seed');
      if (typeof parsed === 'string') {
        return { kind: 'error', message: parsed };
      }
      seed = parsed;
      continue;
    }
    if (arg.startsWith('--max-floor=')) {
      const parsed = parseStrictSafeInt(arg.slice('--max-floor='.length), '--max-floor');
      if (typeof parsed === 'string') {
        return { kind: 'error', message: parsed };
      }
      if (parsed < 1 || parsed > MAX_SIM_FLOOR) {
        return {
          kind: 'error',
          message: `Invalid value for --max-floor: ${String(parsed)}. Expected an integer in [1, ${String(MAX_SIM_FLOOR)}].`,
        };
      }
      maxFloor = parsed;
      continue;
    }
    if (arg.startsWith('--codex-bonus=')) {
      const parsed = parseStrictFiniteFloat(arg.slice('--codex-bonus='.length), '--codex-bonus');
      if (typeof parsed === 'string') {
        return { kind: 'error', message: parsed };
      }
      if (parsed < MIN_CODEX_COMPLETION_BONUS || parsed > MAX_CODEX_COMPLETION_BONUS) {
        return {
          kind: 'error',
          message: `Invalid value for --codex-bonus: ${String(parsed)}. Expected a finite number in [${String(MIN_CODEX_COMPLETION_BONUS)}, ${String(MAX_CODEX_COMPLETION_BONUS)}].`,
        };
      }
      codexBonus = parsed;
      continue;
    }
    return { kind: 'error', message: `Unknown flag: ${arg}` };
  }

  if (!single && seed > Number.MAX_SAFE_INTEGER - (runs - 1)) {
    return {
      kind: 'error',
      message: `Seed range starting at ${String(seed)} with count ${String(runs)} exceeds safe integer bounds.`,
    };
  }

  return {
    kind: 'run',
    single,
    runs,
    seed,
    ...(maxFloor !== undefined ? { maxFloor } : {}),
    codexBonus,
  };
}

function runCli(): void {
  const parsed = parseSimCliArgs(process.argv.slice(2));
  if (parsed.kind === 'help') {
    console.log(formatSimHelp());
    return;
  }
  if (parsed.kind === 'error') {
    console.error(parsed.message);
    console.error('Run with --help to see supported options.');
    process.exitCode = 2;
    return;
  }

  const options: SimRunOptions = {
    ...(parsed.maxFloor !== undefined ? { maxFloor: parsed.maxFloor } : {}),
    codexCompletionBonus: parsed.codexBonus,
    recordTrace: parsed.single,
  };

  if (parsed.single) {
    const res = simulateRun(CODEX_DATASET, parsed.seed, options);
    console.log(`=== Single Run Trace (seed=${res.seed}, hash=${res.runHash}) ===`);
    console.log(
      `Cleared: ${res.cleared} | Floor: ${res.floorReached}/${res.maxFloor} | Squad: ${res.squadSpeciesIds.join(', ')} | Relics: ${res.acquiredRelicIds.join(', ') || 'none'}`,
    );
    for (const line of res.trace) {
      console.log(line);
    }
    return;
  }

  const seeds = createSeedRange(parsed.seed, parsed.runs);
  const report = runBatchSimulation(CODEX_DATASET, seeds, options);
  console.log(formatReportMarkdown(report));
}

const entryArg = process.argv[1];
const isMain =
  entryArg !== undefined && import.meta.url === pathToFileURL(resolve(entryArg)).href;

if (isMain) {
  runCli();
}
