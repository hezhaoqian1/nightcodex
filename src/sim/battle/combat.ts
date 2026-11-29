import { markEncounterResolved } from '../dungeon';
import { createRngCursor } from '../rng';
import type {
  BattleRow,
  BattleState,
  Clan,
  CodexEntry,
  CodexSnapshot,
  ContentPack,
  CreatureInstance,
  Element,
  EncounterNode,
  EnemyIntent,
  Input,
  PactConditionDef,
  PactFactors,
  PartyState,
  RngState,
  RunState,
  SimEvent,
  SkillCost,
  SkillEffectKind,
  SkillTarget,
  SkillTrigger,
  WuXingRelation,
} from '../types';
import { resolveWuXingRelation, rowDamageWeightBp, wuxingMultiplierBp } from './wuxing';

export const DEFAULT_MAX_CHARGE = 4;
export const DEFAULT_MAX_PACT_ATTEMPTS = 3;
export const MAX_WEAKNESS_STACKS = 5;

const DEFAULT_SKILL_ID = 'basic_strike';
const PROBE_WEAKNESS_SKILL_ID = 'probe_weakness';
const DEFAULT_SKILL_POWER = 100;
const PROBE_WEAKNESS_POWER = 65;
const DEFAULT_BASE_PACT_BP = 2500;
const WEAKNESS_PACT_BP = 800;
const SAME_CLAN_PACT_BP = 800;
const HOSTILITY_PENALTY_BP = 50;
const MIN_PACT_BP = 500;
const MAX_PACT_BP = 9500;
const COMBINED_BP_SCALE = 100000000;
const STRIP_SHIELD_MULT_BP = 15000;
const POST_BATTLE_HEAL_BP = 1000;
const ENEMY_FLOOR_HP_STEP_BP = 1300;
const ENEMY_FLOOR_ATK_STEP_BP = 1100;
const ENEMY_FLOOR_DEF_STEP_BP = 800;
const ENEMY_ELITE_HP_BP = 11200;
const ENEMY_ELITE_ATK_BP = 10800;
const ENEMY_ELITE_DEF_BP = 10500;
const ENEMY_BOSS_HP_BP = 13500;
const ENEMY_BOSS_ATK_BP = 11800;
const ENEMY_BOSS_DEF_BP = 11200;
const ENEMY_ELITE_SHIELD_STEP = 3;
const ENEMY_BOSS_LATE_SHIELD_STEP = 6;
const MAX_ENEMY_SCALE_FLOOR_DELTA = 20;
const PACT_FAIL_ENEMY_HOSTILITY_DELTA = 15;
const PACT_FAIL_FLOOR_HOSTILITY_DELTA = 5;
const PACT_FAIL_ATK_MULT_BP = 12500;
const PACT_FAIL_DEF_MULT_BP = 11500;

const ELEMENTS: readonly Element[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const CLANS: readonly Clan[] = ['corrode', 'seal', 'echo', 'ember'];

export interface FallbackSpeciesProfile {
  readonly element: Element;
  readonly clan: Clan;
}

const FALLBACK_SPECIES_PROFILE: Readonly<Record<string, FallbackSpeciesProfile>> = {
  starter_echo: { element: 'water', clan: 'echo' },
  starter_corrode: { element: 'wood', clan: 'corrode' },
  starter_ember: { element: 'fire', clan: 'ember' },
  starter_seal: { element: 'earth', clan: 'seal' },
  wild_corrode_01: { element: 'wood', clan: 'corrode' },
  wild_seal_01: { element: 'earth', clan: 'seal' },
  wild_echo_01: { element: 'water', clan: 'echo' },
  wild_ember_01: { element: 'fire', clan: 'ember' },
  boss_ruin_warden: { element: 'metal', clan: 'seal' },
};

export function resolveFallbackSpeciesProfile(
  speciesId: string,
): FallbackSpeciesProfile | undefined {
  return Object.prototype.hasOwnProperty.call(FALLBACK_SPECIES_PROFILE, speciesId)
    ? FALLBACK_SPECIES_PROFILE[speciesId]
    : undefined;
}

function resolveEnemyTargetRow(turn: number): BattleRow | 'all' {
  return turn % 2 === 0 ? 'all' : 'front';
}

export interface DamageCalculation {
  readonly relation: WuXingRelation;
  readonly totalDamage: number;
}

interface SkillSpec {
  readonly skillId: string;
  readonly element: Element;
  readonly trigger: SkillTrigger;
  readonly target: SkillTarget;
  readonly effect: SkillEffectKind;
  readonly power: number;
  readonly cost: SkillCost;
  readonly weaknessStacks: number;
}

interface DamageApplication {
  readonly updatedTarget: CreatureInstance;
  readonly blockedByShield: number;
  readonly hpDamage: number;
  readonly shieldBroken: boolean;
  readonly fainted: boolean;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return value < min ? min : value > max ? max : Math.floor(value);
}

function cloneBondCondition(condition: PactConditionDef): PactConditionDef {
  if (condition.value !== undefined && Number.isFinite(condition.value)) {
    return { kind: condition.kind, value: Math.floor(condition.value) };
  }
  return { kind: condition.kind };
}

function hashSpeciesId(speciesId: string): number {
  let acc = 0;
  for (let i = 0; i < speciesId.length; i += 1) {
    acc = (Math.imul(acc, 31) + speciesId.charCodeAt(i)) >>> 0;
  }
  return acc;
}

function ignoreAction(state: RunState, nextTick: number, input: Input, reason: string): RunState {
  return {
    ...state,
    tick: nextTick,
    lastEvents: [{ type: 'action_ignored', inputType: input.type, reason }],
  };
}

export function syncPartyRows(
  members: readonly CreatureInstance[],
  activeIndex: number,
): readonly CreatureInstance[] {
  return members.map((member, index) => {
    const nextRow: BattleRow = index === activeIndex ? 'front' : 'back';
    return member.row === nextRow ? member : { ...member, row: nextRow };
  });
}

export function calculateAttackDamage(
  attackerAtk: number,
  skillPower: number,
  attackElement: Element,
  defenderDef: number,
  defenderElement: Element,
  defenderRow: BattleRow,
): DamageCalculation {
  const power = Math.max(1, Math.floor(skillPower));
  const raw = Math.max(
    1,
    Math.floor((attackerAtk * power) / 100) - Math.floor(defenderDef / 2),
  );
  const relation = resolveWuXingRelation(attackElement, defenderElement);
  const wuxingBp = wuxingMultiplierBp(relation);
  const rowBp = rowDamageWeightBp(defenderRow);
  const totalDamage = Math.max(
    1,
    Math.floor((raw * wuxingBp * rowBp) / COMBINED_BP_SCALE),
  );
  return { relation, totalDamage };
}

function applyDamageToUnit(
  target: CreatureInstance,
  totalDamage: number,
  stripShield = false,
): DamageApplication {
  if (stripShield && target.shield > 0) {
    const shieldBreakPower = Math.max(
      1,
      Math.floor((totalDamage * STRIP_SHIELD_MULT_BP) / 10000),
    );
    if (shieldBreakPower <= target.shield) {
      const nextShield = target.shield - shieldBreakPower;
      return {
        updatedTarget: {
          ...target,
          shield: nextShield,
        },
        blockedByShield: shieldBreakPower,
        hpDamage: 0,
        shieldBroken: nextShield === 0,
        fainted: false,
      };
    }
    const remainingShieldPower = shieldBreakPower - target.shield;
    const overflowDamage = Math.floor((remainingShieldPower * 10000) / STRIP_SHIELD_MULT_BP);
    const hpDamage = Math.min(target.hp, Math.max(0, overflowDamage));
    const nextHp = target.hp - hpDamage;
    return {
      updatedTarget: {
        ...target,
        shield: 0,
        hp: nextHp,
      },
      blockedByShield: target.shield,
      hpDamage,
      shieldBroken: true,
      fainted: target.hp > 0 && nextHp === 0,
    };
  }

  const blockedByShield = Math.min(target.shield, totalDamage);
  const nextShield = target.shield - blockedByShield;
  const hpDamage = Math.min(target.hp, totalDamage - blockedByShield);
  const nextHp = target.hp - hpDamage;
  return {
    updatedTarget: {
      ...target,
      shield: nextShield,
      hp: nextHp,
    },
    blockedByShield,
    hpDamage,
    shieldBroken: target.shield > 0 && nextShield === 0,
    fainted: target.hp > 0 && nextHp === 0,
  };
}

function sanitizeSkillCost(cost: SkillCost | undefined): SkillCost {
  if (cost === undefined) {
    return { type: 'none', amount: 0 };
  }
  const amount =
    Number.isFinite(cost.amount) && cost.amount > 0 ? Math.floor(cost.amount) : 0;
  return cost.statusId !== undefined
    ? { type: cost.type, amount, statusId: cost.statusId }
    : { type: cost.type, amount };
}

function resolveSkillSpecById(
  actor: CreatureInstance,
  skillId: string,
  content?: ContentPack,
): SkillSpec {
  const skillDef = content?.skills.find((s) => s.id === skillId);
  const trigger: SkillTrigger = skillDef?.trigger ?? 'active';
  const target: SkillTarget = skillDef?.target ?? 'enemy_active';
  const effect: SkillEffectKind = skillDef?.effect ?? 'damage';
  const isNonDamageEffect =
    effect === 'shield' || effect === 'heal' || effect === 'apply_weakness';
  const power = isNonDamageEffect
    ? skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power >= 0
      ? Math.floor(skillDef.power)
      : 0
    : skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power > 0
      ? Math.floor(skillDef.power)
      : DEFAULT_SKILL_POWER;
  let weaknessStacks = 0;
  if (skillDef !== undefined) {
    if (
      skillDef.weaknessStacks !== undefined &&
      Number.isFinite(skillDef.weaknessStacks) &&
      skillDef.weaknessStacks > 0
    ) {
      weaknessStacks = Math.floor(skillDef.weaknessStacks);
    } else if (skillDef.effect === 'apply_weakness') {
      weaknessStacks = 1;
    }
  }
  return {
    skillId,
    element: skillDef?.element ?? actor.element,
    trigger,
    target,
    effect,
    power,
    cost: sanitizeSkillCost(skillDef?.cost),
    weaknessStacks,
  };
}

function resolveSkillSpec(
  actor: CreatureInstance,
  skillIndex: number,
  content?: ContentPack,
): SkillSpec | null {
  if (!Number.isInteger(skillIndex) || skillIndex < 0) {
    return null;
  }
  if (actor.skillIds.length === 0) {
    if (skillIndex === 0) {
      return {
        skillId: DEFAULT_SKILL_ID,
        element: actor.element,
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: DEFAULT_SKILL_POWER,
        cost: { type: 'none', amount: 0 },
        weaknessStacks: 0,
      };
    }
    if (skillIndex === 1) {
      return {
        skillId: PROBE_WEAKNESS_SKILL_ID,
        element: actor.element,
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: PROBE_WEAKNESS_POWER,
        cost: { type: 'none', amount: 0 },
        weaknessStacks: 1,
      };
    }
    return null;
  }
  if (skillIndex >= actor.skillIds.length) {
    return null;
  }
  return resolveSkillSpecById(actor, actor.skillIds[skillIndex] ?? DEFAULT_SKILL_ID, content);
}

function resolveEnemyAttackSpec(enemy: CreatureInstance, content?: ContentPack): SkillSpec {
  const spec = resolveSkillSpecById(enemy, enemy.skillIds[0] ?? DEFAULT_SKILL_ID, content);
  if (spec.power <= 0) {
    return { ...spec, power: DEFAULT_SKILL_POWER };
  }
  return spec;
}

function applyPostBattleRecovery(party: PartyState, events: SimEvent[]): PartyState {
  let changed = false;
  const members = party.members.map((member) => {
    if (member.hp <= 0 || member.hp >= member.maxHp) {
      return member;
    }
    const healAmount = Math.min(
      member.maxHp - member.hp,
      Math.max(1, Math.floor((member.maxHp * POST_BATTLE_HEAL_BP) / 10000)),
    );
    if (healAmount <= 0) {
      return member;
    }
    changed = true;
    const resultingHp = member.hp + healAmount;
    events.push({
      type: 'heal_resolved',
      actorUid: member.uid,
      targetUid: member.uid,
      amount: healAmount,
      resultingHp,
    });
    return {
      ...member,
      hp: resultingHp,
    };
  });
  return changed ? { ...party, members } : party;
}

function recordSpeciesPacted(
  codex: CodexSnapshot,
  speciesId: string,
): { readonly codex: CodexSnapshot; readonly isNewlyPacted: boolean } {
  const existing = Object.prototype.hasOwnProperty.call(codex.entries, speciesId)
    ? codex.entries[speciesId]
    : undefined;
  const isNewlyPacted = existing === undefined || existing.pactedCount === 0;
  const updatedEntry: CodexEntry =
    existing === undefined
      ? {
          speciesId,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: [],
        }
      : {
          speciesId: existing.speciesId,
          seenCount: Math.max(1, existing.seenCount),
          pactedCount: existing.pactedCount + 1,
          discoveredAffixes: [...existing.discoveredAffixes],
        };

  const nextEntries: Record<string, CodexEntry> = {
    ...codex.entries,
    [speciesId]: updatedEntry,
  };
  let pactedSpeciesCount = 0;
  for (const key of Object.keys(nextEntries)) {
    const entry = nextEntries[key];
    if (entry !== undefined && entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }
  const globalBonusBp =
    codex.totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / codex.totalSpeciesCount))
      : 0;

  return {
    codex: {
      entries: nextEntries,
      pactedSpeciesCount,
      totalSpeciesCount: codex.totalSpeciesCount,
      globalBonusBp,
    },
    isNewlyPacted,
  };
}

function createRecruitedCreature(
  target: CreatureInstance,
  encounter: EncounterNode | undefined,
  floor: number,
  uidSeed: number,
  content?: ContentPack,
): CreatureInstance {
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const speciesDef = content?.species.find((s) => s.id === target.speciesId);

  let maxHp: number;
  let atk: number;
  let def: number;
  let spd: number;
  let level: number;
  let skillIds: readonly string[];

  if (speciesDef !== undefined) {
    maxHp = Math.max(1, Math.floor(speciesDef.baseStats.maxHp));
    atk = Math.max(1, Math.floor(speciesDef.baseStats.atk));
    def = Math.max(0, Math.floor(speciesDef.baseStats.def));
    spd = Math.max(1, Math.floor(speciesDef.baseStats.spd));
    level = 1;
    skillIds = [...speciesDef.skillIds];
  } else {
    // Recompute clean un-enraged base stats matching floor tier so failed pacts cannot inflate recruited stats.
    const tier = encounter?.tier ?? 'common';
    const safeFloor = clampInt(floor, 1, Number.MAX_SAFE_INTEGER);
    const scaledFloor = 1 + clampInt(safeFloor - 1, 0, MAX_ENEMY_SCALE_FLOOR_DELTA);
    level = scaledFloor;
    if (tier === 'boss') {
      maxHp = 72 + scaledFloor * 12;
      atk = 13 + scaledFloor * 3;
      def = 8 + scaledFloor * 2;
      spd = 9 + scaledFloor;
    } else if (tier === 'elite') {
      maxHp = 44 + scaledFloor * 8;
      atk = 10 + scaledFloor * 2;
      def = 6 + scaledFloor;
      spd = 8 + scaledFloor;
    } else {
      maxHp = 28 + scaledFloor * 6;
      atk = 7 + scaledFloor * 2;
      def = 4 + scaledFloor;
      spd = 7 + scaledFloor;
    }
    skillIds = [];
  }

  const startHp = Math.max(1, Math.min(maxHp, Math.max(Math.floor(maxHp / 2), target.hp)));

  return {
    uid: `beast_${suffix}`,
    speciesId: target.speciesId,
    element: target.element,
    clan: target.clan,
    row: 'back',
    level,
    hp: startHp,
    maxHp,
    shield: 0,
    atk,
    def,
    spd,
    charge: 1,
    maxCharge: DEFAULT_MAX_CHARGE,
    weakness: 0,
    hostility: 0,
    skillIds,
    affixes: [...target.affixes],
    statuses: [],
  };
}

function scaleEnemyStat(
  base: number,
  floorBp: number,
  tierBp: number,
  minValue: number,
): number {
  const afterFloor = Math.floor((base * floorBp) / 10000);
  const afterTier = Math.floor((afterFloor * tierBp) / 10000);
  return Math.max(minValue, afterTier);
}

export function createEnemyCreature(
  encounter: EncounterNode,
  floor: number,
  uidSeed: number,
  content?: ContentPack,
): CreatureInstance {
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const speciesDef = content?.species.find((s) => s.id === encounter.speciesId);

  let element: Element;
  let clan: Clan;
  let maxHp: number;
  let atk: number;
  let def: number;
  let spd: number;
  let shield: number;
  let hostility: number;
  let skillIds: readonly string[];

  const safeFloor = clampInt(floor, 1, Number.MAX_SAFE_INTEGER);
  const floorDelta = clampInt(safeFloor - 1, 0, MAX_ENEMY_SCALE_FLOOR_DELTA);
  const scaledFloor = 1 + floorDelta;
  const defaultShield = encounter.tier === 'boss' ? 20 : encounter.tier === 'elite' ? 10 : 0;

  if (speciesDef !== undefined) {
    const floorHpBp = 10000 + floorDelta * ENEMY_FLOOR_HP_STEP_BP;
    const floorAtkBp = 10000 + floorDelta * ENEMY_FLOOR_ATK_STEP_BP;
    const floorDefBp = 10000 + floorDelta * ENEMY_FLOOR_DEF_STEP_BP;
    const isScaledElite = safeFloor >= 2 && encounter.tier === 'elite';
    const isBossTier = encounter.tier === 'boss';
    const tierHpBp = isBossTier ? ENEMY_BOSS_HP_BP : isScaledElite ? ENEMY_ELITE_HP_BP : 10000;
    const tierAtkBp = isBossTier ? ENEMY_BOSS_ATK_BP : isScaledElite ? ENEMY_ELITE_ATK_BP : 10000;
    const tierDefBp = isBossTier ? ENEMY_BOSS_DEF_BP : isScaledElite ? ENEMY_ELITE_DEF_BP : 10000;
    const baseMaxHp = Math.max(1, Math.floor(speciesDef.baseStats.maxHp));
    const baseAtk = Math.max(1, Math.floor(speciesDef.baseStats.atk));
    const baseDef = Math.max(0, Math.floor(speciesDef.baseStats.def));
    const baseShield =
      speciesDef.startingShield !== undefined && Number.isFinite(speciesDef.startingShield)
        ? Math.max(0, Math.floor(speciesDef.startingShield))
        : defaultShield;
    const bonusShield = isBossTier
      ? Math.max(0, floorDelta - 2) * ENEMY_BOSS_LATE_SHIELD_STEP
      : isScaledElite
        ? floorDelta * ENEMY_ELITE_SHIELD_STEP
        : 0;

    element = speciesDef.element;
    clan = speciesDef.clan;
    maxHp = scaleEnemyStat(baseMaxHp, floorHpBp, tierHpBp, 1);
    atk = scaleEnemyStat(baseAtk, floorAtkBp, tierAtkBp, 1);
    def = scaleEnemyStat(baseDef, floorDefBp, tierDefBp, 0);
    spd = Math.max(1, Math.floor(speciesDef.baseStats.spd));
    shield = baseShield + bonusShield;
    hostility = Math.max(0, Math.floor(speciesDef.baseHostility));
    skillIds = speciesDef.skillIds.length > 0 ? [...speciesDef.skillIds] : [DEFAULT_SKILL_ID];
  } else {
    const profile = resolveFallbackSpeciesProfile(encounter.speciesId);
    if (profile !== undefined) {
      element = profile.element;
      clan = profile.clan;
    } else {
      const speciesHash = hashSpeciesId(encounter.speciesId);
      element = ELEMENTS[speciesHash % ELEMENTS.length] ?? 'fire';
      clan = CLANS[(speciesHash >>> 3) % CLANS.length] ?? 'ember';
    }

    if (encounter.tier === 'boss') {
      maxHp = 72 + scaledFloor * 12;
      atk = 13 + scaledFloor * 3;
      def = 8 + scaledFloor * 2;
      spd = 9 + scaledFloor;
      shield = 20;
      hostility = 50;
    } else if (encounter.tier === 'elite') {
      maxHp = 44 + scaledFloor * 8;
      atk = 10 + scaledFloor * 2;
      def = 6 + scaledFloor;
      spd = 8 + scaledFloor;
      shield = 10;
      hostility = 35;
    } else {
      maxHp = 28 + scaledFloor * 6;
      atk = 7 + scaledFloor * 2;
      def = 4 + scaledFloor;
      spd = 7 + scaledFloor;
      shield = 0;
      hostility = 20;
    }
    skillIds = [DEFAULT_SKILL_ID];
  }

  return {
    uid: `enemy_${suffix}`,
    speciesId: encounter.speciesId,
    element,
    clan,
    row: 'front',
    level: safeFloor,
    hp: maxHp,
    maxHp,
    shield,
    atk,
    def,
    spd,
    charge: 1,
    maxCharge: DEFAULT_MAX_CHARGE,
    weakness: 0,
    hostility,
    skillIds,
    affixes: [],
    statuses: [],
  };
}

export function buildEnemyIntents(
  enemies: readonly CreatureInstance[],
  activePlayer: CreatureInstance | undefined,
  turn: number,
  content?: ContentPack,
): readonly EnemyIntent[] {
  const targetRow = resolveEnemyTargetRow(turn);
  const intents: EnemyIntent[] = [];
  for (const enemy of enemies) {
    if (enemy.hp <= 0) {
      continue;
    }
    const spec = resolveEnemyAttackSpec(enemy, content);
    const estimatedDamage =
      activePlayer !== undefined
        ? calculateAttackDamage(
            enemy.atk,
            spec.power,
            spec.element,
            activePlayer.def,
            activePlayer.element,
            activePlayer.row,
          ).totalDamage
        : Math.max(1, enemy.atk);
    intents.push({
      actorUid: enemy.uid,
      skillId: spec.skillId,
      targetSide: 'player',
      targetRow,
      estimatedDamage,
    });
  }
  return intents;
}

function evaluateBondCondition(
  condition: PactConditionDef | null,
  targetEnemy: CreatureInstance | null,
  enemyShieldBroken: boolean,
  livingEnemyCount: number,
  enemyAdvantageHits: number,
): boolean {
  if (condition === null || condition.kind === 'none') {
    return true;
  }
  if (condition.kind === 'shield_broken') {
    return enemyShieldBroken;
  }
  if (condition.kind === 'min_weakness') {
    return (targetEnemy?.weakness ?? 0) >= Math.max(1, Math.floor(condition.value ?? 1));
  }
  if (condition.kind === 'clear_adds') {
    return livingEnemyCount <= 1;
  }
  if (condition.kind === 'advantage_hits') {
    if (targetEnemy === null) {
      return false;
    }
    const required =
      condition.value !== undefined && Number.isFinite(condition.value)
        ? Math.max(1, Math.floor(condition.value))
        : 1;
    const safeAdvantageHits = Number.isFinite(enemyAdvantageHits)
      ? Math.max(0, Math.floor(enemyAdvantageHits))
      : 0;
    return safeAdvantageHits >= required;
  }
  if (condition.kind === 'hp_below_pct') {
    if (targetEnemy === null || targetEnemy.maxHp <= 0) {
      return false;
    }
    return targetEnemy.hp * 100 < targetEnemy.maxHp * (condition.value ?? 50);
  }
  return false;
}

export function computePactFactors(
  targetEnemy: CreatureInstance | null,
  party: PartyState,
  floorHostility: number,
  isBoss: boolean,
  enemyShieldBroken: boolean,
  livingEnemyCount: number,
  content?: ContentPack,
  enemyAdvantageHits = 0,
): PactFactors {
  let sameClanCount = 0;
  if (targetEnemy !== null) {
    for (const member of party.members) {
      if (member.hp > 0 && member.clan === targetEnemy.clan) {
        sameClanCount += 1;
      }
    }
  }

  const speciesDef =
    targetEnemy !== null
      ? content?.species.find((s) => s.id === targetEnemy.speciesId)
      : undefined;
  const baseBp =
    speciesDef?.basePactBp !== undefined && Number.isFinite(speciesDef.basePactBp)
      ? Math.max(0, Math.floor(speciesDef.basePactBp))
      : DEFAULT_BASE_PACT_BP;

  const weakness = targetEnemy?.weakness ?? 0;
  const hostility = Math.max(0, floorHostility + (targetEnemy?.hostility ?? 0));
  const weaknessBp = weakness * WEAKNESS_PACT_BP;
  const sameClanBp = sameClanCount * SAME_CLAN_PACT_BP;
  const hostilityPenaltyBp = hostility * HOSTILITY_PENALTY_BP;
  const chanceBp = clampInt(
    baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp,
    MIN_PACT_BP,
    MAX_PACT_BP,
  );
  const bondCondition: PactConditionDef | null =
    speciesDef?.bondCondition !== undefined
      ? cloneBondCondition(speciesDef.bondCondition)
      : isBoss
        ? { kind: 'shield_broken' }
        : null;
  const conditionMet = evaluateBondCondition(
    bondCondition,
    targetEnemy,
    enemyShieldBroken,
    livingEnemyCount,
    enemyAdvantageHits,
  );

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
    conditionMet,
  };
}

function makeSkillCooldownKey(actorUid: string, skillId: string): string {
  return `${actorUid}:${skillId}`;
}

function getSkillCooldownRemaining(
  cooldowns: Readonly<Record<string, number>>,
  actorUid: string,
  skillId: string,
): number {
  const key = makeSkillCooldownKey(actorUid, skillId);
  if (!Object.prototype.hasOwnProperty.call(cooldowns, key)) {
    return 0;
  }
  const raw = cooldowns[key];
  return raw !== undefined && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

function advanceSkillCooldowns(
  cooldowns: Readonly<Record<string, number>>,
  appliedKey?: string,
  appliedTurns = 0,
): Readonly<Record<string, number>> {
  const next: Record<string, number> = {};
  for (const key of Object.keys(cooldowns)) {
    if (appliedKey !== undefined && key === appliedKey) {
      continue;
    }
    const raw = cooldowns[key];
    const remaining = raw !== undefined && Number.isFinite(raw) ? Math.floor(raw) - 1 : 0;
    if (remaining > 0) {
      next[key] = remaining;
    }
  }
  if (appliedKey !== undefined && Number.isFinite(appliedTurns) && appliedTurns > 0) {
    next[appliedKey] = Math.floor(appliedTurns);
  }
  return next;
}

export function createInitialBattleState(
  encounter: EncounterNode,
  enemy: CreatureInstance,
  party: PartyState,
  floorHostility: number,
  content?: ContentPack,
): BattleState {
  const isBoss = encounter.tier === 'boss';
  const enemies: readonly CreatureInstance[] = [enemy];
  const activePlayer = party.members[party.activeIndex];
  return {
    turn: 1,
    encounterId: encounter.id,
    enemies,
    enemyIntents: buildEnemyIntents(enemies, activePlayer, 1, content),
    enemyEnrageStacks: 0,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    skillCooldowns: {},
    pactAttempts: 0,
    maxPactAttempts: DEFAULT_MAX_PACT_ATTEMPTS,
    pactTargetUid: enemy.uid,
    pactFactors: computePactFactors(enemy, party, floorHostility, isBoss, false, 1, content, 0),
    awaitingAction: 'player',
    isBoss,
  };
}

interface CounterTurnOverrides {
  readonly rngState?: RngState;
  readonly floorHostility?: number;
  readonly enemyEnrageStacks?: number;
  readonly pactAttempts?: number;
  readonly codex?: CodexSnapshot;
  readonly pactsAttempted?: number;
  readonly pactsSucceeded?: number;
  readonly newlyPactedSpeciesIds?: readonly string[];
}

function runEnemyCounterAttackTurn(
  state: RunState,
  battle: BattleState,
  enemies: readonly CreatureInstance[],
  enemyShieldBroken: boolean,
  enemyAdvantageHits: number,
  skillCooldowns: Readonly<Record<string, number>>,
  initialParty: PartyState,
  nextTick: number,
  damageDealt: number,
  events: SimEvent[],
  content?: ContentPack,
  overrides?: CounterTurnOverrides,
): RunState {
  let partyMembers: readonly CreatureInstance[] = initialParty.members;
  let activeIndex = initialParty.activeIndex;
  let damageTaken = state.stats.damageTaken;
  let creaturesLost = state.stats.creaturesLost;
  const targetRow = resolveEnemyTargetRow(battle.turn);
  const rngState = overrides?.rngState ?? state.rngState;
  const floorHostility = overrides?.floorHostility ?? state.floorHostility;
  const enemyEnrageStacks = overrides?.enemyEnrageStacks ?? battle.enemyEnrageStacks;
  const pactAttempts = overrides?.pactAttempts ?? battle.pactAttempts;
  const codex = overrides?.codex ?? state.codex;
  const pactsAttempted = overrides?.pactsAttempted ?? state.stats.pactsAttempted;
  const pactsSucceeded = overrides?.pactsSucceeded ?? state.stats.pactsSucceeded;
  const newlyPactedSpeciesIds =
    overrides?.newlyPactedSpeciesIds ?? state.stats.newlyPactedSpeciesIds;

  for (const enemy of enemies) {
    if (enemy.hp <= 0) {
      continue;
    }
    const activeMember = partyMembers[activeIndex];
    if (activeMember === undefined || activeMember.hp <= 0) {
      break;
    }

    const targetIndices: number[] = [activeIndex];
    if (targetRow === 'all') {
      for (let i = 0; i < partyMembers.length; i += 1) {
        if (i === activeIndex) {
          continue;
        }
        const benchMember = partyMembers[i];
        if (benchMember !== undefined && benchMember.hp > 0) {
          targetIndices.push(i);
        }
      }
    }

    const spec = resolveEnemyAttackSpec(enemy, content);
    let activeFainted = false;

    for (const targetIdx of targetIndices) {
      const targetMember = partyMembers[targetIdx];
      if (targetMember === undefined || targetMember.hp <= 0) {
        continue;
      }

      const calc = calculateAttackDamage(
        enemy.atk,
        spec.power,
        spec.element,
        targetMember.def,
        targetMember.element,
        targetMember.row,
      );
      const dmg = applyDamageToUnit(targetMember, calc.totalDamage);
      partyMembers = partyMembers.map((member, idx) =>
        idx === targetIdx ? dmg.updatedTarget : member,
      );
      damageTaken += dmg.hpDamage;

      events.push({
        type: 'attack_resolved',
        actorUid: enemy.uid,
        targetUid: targetMember.uid,
        skillId: spec.skillId,
        damage: dmg.hpDamage,
        relation: calc.relation,
        isCrit: false,
        blockedByShield: dmg.blockedByShield,
      });

      if (dmg.shieldBroken) {
        events.push({ type: 'shield_broken', targetUid: targetMember.uid });
      }

      if (dmg.fainted) {
        creaturesLost += 1;
        events.push({ type: 'unit_fainted', uid: targetMember.uid, side: 'player' });
        if (targetIdx === activeIndex) {
          activeFainted = true;
        }
      }
    }

    if (activeFainted) {
      const nextAliveIndex = partyMembers.findIndex((member) => member.hp > 0);
      if (nextAliveIndex === -1) {
        events.push({ type: 'phase_changed', from: 'battle', to: 'gameover' });
        return {
          ...state,
          tick: nextTick,
          rngState,
          phase: 'gameover',
          floorHostility,
          party: {
            ...initialParty,
            members: partyMembers,
            activeIndex,
          },
          codex,
          battle: null,
          stats: {
            ...state.stats,
            pactsAttempted,
            pactsSucceeded,
            newlyPactedSpeciesIds,
            damageDealt,
            damageTaken,
            creaturesLost,
            deathFloor: state.floor,
            deathCause: enemy.speciesId,
          },
          lastEvents: events,
        };
      }

      const fromIndex = activeIndex;
      activeIndex = nextAliveIndex;
      partyMembers = syncPartyRows(partyMembers, activeIndex);
      events.push({ type: 'active_switched', fromIndex, toIndex: activeIndex });
    }
  }

  const nextParty: PartyState = {
    ...initialParty,
    members: partyMembers,
    activeIndex,
  };
  const livingEnemies = enemies.filter((enemy) => enemy.hp > 0);
  const primaryEnemy = livingEnemies[0] ?? null;
  const activePlayer = nextParty.members[nextParty.activeIndex];
  const nextTurn = battle.turn + 1;

  const nextBattle: BattleState = {
    ...battle,
    turn: nextTurn,
    enemies,
    enemyIntents: buildEnemyIntents(enemies, activePlayer, nextTurn, content),
    enemyEnrageStacks,
    enemyShieldBroken,
    enemyAdvantageHits,
    skillCooldowns,
    pactAttempts,
    pactTargetUid: primaryEnemy?.uid ?? null,
    pactFactors: computePactFactors(
      primaryEnemy,
      nextParty,
      floorHostility,
      battle.isBoss,
      enemyShieldBroken,
      livingEnemies.length,
      content,
      enemyAdvantageHits,
    ),
    awaitingAction: 'player',
  };

  return {
    ...state,
    tick: nextTick,
    rngState,
    floorHostility,
    party: nextParty,
    codex,
    battle: nextBattle,
    stats: {
      ...state.stats,
      pactsAttempted,
      pactsSucceeded,
      newlyPactedSpeciesIds,
      damageDealt,
      damageTaken,
      creaturesLost,
    },
    lastEvents: events,
  };
}

function applyWeaknessToEnemy(
  enemy: CreatureInstance,
  rawGain: number,
  events: SimEvent[],
): CreatureInstance {
  if (enemy.hp <= 0 || rawGain <= 0) {
    return enemy;
  }
  const addedWeakness = Math.min(
    Math.max(0, MAX_WEAKNESS_STACKS - enemy.weakness),
    rawGain,
  );
  if (addedWeakness <= 0) {
    return enemy;
  }
  const totalWeakness = enemy.weakness + addedWeakness;
  events.push({
    type: 'weakness_applied',
    targetUid: enemy.uid,
    stacks: addedWeakness,
    totalWeakness,
  });
  return {
    ...enemy,
    weakness: totalWeakness,
  };
}

export function handleUseSkill(
  state: RunState,
  input: Extract<Input, { readonly type: 'use_skill' }>,
  nextTick: number,
  content?: ContentPack,
): RunState {
  if (state.phase !== 'battle' || state.battle === null) {
    return ignoreAction(state, nextTick, input, 'not_in_battle_phase');
  }

  const battle = state.battle;
  const activeIdx = state.party.activeIndex;
  const actor = state.party.members[activeIdx];
  if (actor === undefined || actor.hp <= 0) {
    return ignoreAction(state, nextTick, input, 'no_active_creature');
  }

  const skillSpec = resolveSkillSpec(actor, input.skillIndex, content);
  if (skillSpec === null) {
    return ignoreAction(state, nextTick, input, 'skill_index_out_of_bounds');
  }
  if (skillSpec.trigger !== 'active') {
    return ignoreAction(state, nextTick, input, 'passive_skill_not_castable');
  }

  let targetIdx: number;
  if (input.targetIndex === undefined) {
    targetIdx = battle.enemies.findIndex((enemy) => enemy.hp > 0);
    if (targetIdx === -1) {
      return ignoreAction(state, nextTick, input, 'no_living_enemy');
    }
  } else {
    if (
      !Number.isInteger(input.targetIndex) ||
      input.targetIndex < 0 ||
      input.targetIndex >= battle.enemies.length
    ) {
      return ignoreAction(state, nextTick, input, 'target_index_out_of_bounds');
    }
    const chosen = battle.enemies[input.targetIndex];
    if (chosen === undefined || chosen.hp <= 0) {
      return ignoreAction(state, nextTick, input, 'target_fainted');
    }
    targetIdx = input.targetIndex;
  }

  const primaryTarget = battle.enemies[targetIdx];
  if (primaryTarget === undefined) {
    return ignoreAction(state, nextTick, input, 'no_living_enemy');
  }

  // Enforce cooldown, charge, and hp_pct active skill costs before mutating state or advancing turns.
  const cooldownKey = makeSkillCooldownKey(actor.uid, skillSpec.skillId);
  if (getSkillCooldownRemaining(battle.skillCooldowns, actor.uid, skillSpec.skillId) > 0) {
    return ignoreAction(state, nextTick, input, 'skill_on_cooldown');
  }

  const chargeCost = skillSpec.cost.type === 'charge' ? skillSpec.cost.amount : 0;
  if (chargeCost > 0 && actor.charge < chargeCost) {
    return ignoreAction(state, nextTick, input, 'insufficient_charge');
  }

  const hpCostBp =
    skillSpec.cost.type === 'hp_pct' ? clampInt(skillSpec.cost.amount, 0, 10000) : 0;
  const hpCost =
    hpCostBp > 0 ? Math.max(1, Math.floor((actor.maxHp * hpCostBp) / 10000)) : 0;
  if (hpCost > 0 && actor.hp <= hpCost) {
    return ignoreAction(state, nextTick, input, 'insufficient_hp');
  }

  const cooldownTurns = skillSpec.cost.type === 'cooldown' ? skillSpec.cost.amount : 0;
  const nextSkillCooldowns = advanceSkillCooldowns(
    battle.skillCooldowns,
    cooldownTurns > 0 ? cooldownKey : undefined,
    cooldownTurns,
  );

  const nextCharge =
    skillSpec.cost.type === 'none'
      ? Math.min(actor.maxCharge, actor.charge + 1)
      : chargeCost > 0
        ? Math.max(0, actor.charge - chargeCost)
        : actor.charge;
  const spentActor: CreatureInstance = {
    ...actor,
    hp: actor.hp - hpCost,
    charge: nextCharge,
  };
  let nextPartyMembers: readonly CreatureInstance[] = state.party.members.map((member, idx) =>
    idx === activeIdx ? spentActor : member,
  );
  let nextEnemies: readonly CreatureInstance[] = battle.enemies;
  let enemyShieldBroken = battle.enemyShieldBroken;
  let enemyAdvantageHits = battle.enemyAdvantageHits;
  let damageDealt = state.stats.damageDealt;
  const events: SimEvent[] = [];

  if (skillSpec.effect === 'shield') {
    const shieldGain = Math.max(1, skillSpec.power);
    if (skillSpec.target === 'ally_all') {
      nextPartyMembers = nextPartyMembers.map((member) =>
        member.hp > 0 ? { ...member, shield: member.shield + shieldGain } : member,
      );
    } else {
      // Both self/ally_active and enemy_active shield skills (e.g., corrode_siphon) shield the caster, never the foe.
      nextPartyMembers = nextPartyMembers.map((member, idx) =>
        idx === activeIdx ? { ...member, shield: member.shield + shieldGain } : member,
      );
    }
    if (skillSpec.weaknessStacks > 0) {
      const weakTargetIndices =
        skillSpec.target === 'enemy_all'
          ? nextEnemies.reduce<number[]>((acc, enemy, idx) => {
              if (enemy.hp > 0) acc.push(idx);
              return acc;
            }, [])
          : [targetIdx];
      const updated = [...nextEnemies];
      for (const idx of weakTargetIndices) {
        const enemy = updated[idx];
        if (enemy !== undefined && enemy.hp > 0) {
          updated[idx] = applyWeaknessToEnemy(enemy, skillSpec.weaknessStacks, events);
        }
      }
      nextEnemies = updated;
    }
  } else if (skillSpec.effect === 'heal') {
    const healPower = Math.max(1, skillSpec.power);
    if (skillSpec.target === 'ally_all') {
      nextPartyMembers = nextPartyMembers.map((member) => {
        if (member.hp <= 0 || member.hp >= member.maxHp) {
          return member;
        }
        const amount = Math.min(member.maxHp - member.hp, healPower);
        if (amount <= 0) {
          return member;
        }
        const resultingHp = member.hp + amount;
        events.push({
          type: 'heal_resolved',
          actorUid: spentActor.uid,
          targetUid: member.uid,
          amount,
          resultingHp,
        });
        return { ...member, hp: resultingHp };
      });
    } else {
      const currentActor = nextPartyMembers[activeIdx];
      if (currentActor !== undefined && currentActor.hp > 0 && currentActor.hp < currentActor.maxHp) {
        const amount = Math.min(currentActor.maxHp - currentActor.hp, healPower);
        if (amount > 0) {
          const resultingHp = currentActor.hp + amount;
          events.push({
            type: 'heal_resolved',
            actorUid: spentActor.uid,
            targetUid: currentActor.uid,
            amount,
            resultingHp,
          });
          nextPartyMembers = nextPartyMembers.map((member, idx) =>
            idx === activeIdx ? { ...member, hp: resultingHp } : member,
          );
        }
      }
    }
  } else if (skillSpec.effect === 'apply_weakness') {
    const stacks = Math.max(1, skillSpec.weaknessStacks);
    const weakTargetIndices =
      skillSpec.target === 'enemy_all'
        ? nextEnemies.reduce<number[]>((acc, enemy, idx) => {
            if (enemy.hp > 0) acc.push(idx);
            return acc;
          }, [])
        : [targetIdx];
    const updated = [...nextEnemies];
    for (const idx of weakTargetIndices) {
      const enemy = updated[idx];
      if (enemy !== undefined && enemy.hp > 0) {
        updated[idx] = applyWeaknessToEnemy(enemy, stacks, events);
      }
    }
    nextEnemies = updated;
  } else {
    const isStripShield = skillSpec.effect === 'strip_shield';
    const hitIndices =
      skillSpec.target === 'enemy_all'
        ? nextEnemies.reduce<number[]>((acc, enemy, idx) => {
            if (enemy.hp > 0) acc.push(idx);
            return acc;
          }, [])
        : [targetIdx];
    const updated = [...nextEnemies];

    for (const idx of hitIndices) {
      const target = updated[idx];
      if (target === undefined || target.hp <= 0) {
        continue;
      }
      const calc = calculateAttackDamage(
        spentActor.atk,
        skillSpec.power,
        skillSpec.element,
        target.def,
        target.element,
        target.row,
      );
      const dmg = applyDamageToUnit(target, calc.totalDamage, isStripShield);
      let updatedEnemy = dmg.updatedTarget;
      damageDealt += dmg.hpDamage;
      events.push({
        type: 'attack_resolved',
        actorUid: spentActor.uid,
        targetUid: target.uid,
        skillId: skillSpec.skillId,
        damage: dmg.hpDamage,
        relation: calc.relation,
        isCrit: false,
        blockedByShield: dmg.blockedByShield,
      });

      if (dmg.shieldBroken) {
        enemyShieldBroken = true;
        events.push({ type: 'shield_broken', targetUid: target.uid });
      }

      if (calc.relation === 'advantage') {
        enemyAdvantageHits += 1;
      }

      // Stack weakness cleanly on surviving enemies via skill weakness (+N), WuXing advantage (+1), and shield break (+2).
      if (!dmg.fainted && updatedEnemy.hp > 0) {
        const rawWeaknessGain =
          skillSpec.weaknessStacks +
          (calc.relation === 'advantage' ? 1 : 0) +
          (dmg.shieldBroken ? 2 : 0);
        updatedEnemy = applyWeaknessToEnemy(updatedEnemy, rawWeaknessGain, events);
      }

      if (dmg.fainted) {
        events.push({ type: 'unit_fainted', uid: target.uid, side: 'enemy' });
      }

      updated[idx] = updatedEnemy;
    }

    nextEnemies = updated;
  }

  const updatedParty: PartyState = {
    ...state.party,
    members: nextPartyMembers,
  };

  const hasLivingEnemy = nextEnemies.some((enemy) => enemy.hp > 0);
  if (!hasLivingEnemy) {
    const resolvedDungeon = markEncounterResolved(state.dungeon, battle.encounterId);
    const recoveredParty = applyPostBattleRecovery(updatedParty, events);
    events.push({ type: 'phase_changed', from: 'battle', to: 'explore' });
    return {
      ...state,
      tick: nextTick,
      phase: 'explore',
      dungeon: resolvedDungeon,
      party: recoveredParty,
      battle: null,
      stats: {
        ...state.stats,
        battlesWon: state.stats.battlesWon + 1,
        damageDealt,
      },
      lastEvents: events,
    };
  }

  return runEnemyCounterAttackTurn(
    state,
    battle,
    nextEnemies,
    enemyShieldBroken,
    enemyAdvantageHits,
    nextSkillCooldowns,
    updatedParty,
    nextTick,
    damageDealt,
    events,
    content,
  );
}

export function handleAttemptPact(
  state: RunState,
  input: Extract<Input, { readonly type: 'attempt_pact' }>,
  nextTick: number,
  content?: ContentPack,
): RunState {
  if (state.phase !== 'battle' || state.battle === null) {
    return ignoreAction(state, nextTick, input, 'not_in_battle_phase');
  }

  const battle = state.battle;
  if (battle.pactAttempts >= battle.maxPactAttempts) {
    return ignoreAction(state, nextTick, input, 'pact_attempts_exhausted');
  }

  let targetIdx: number;
  if (input.targetIndex === undefined) {
    targetIdx = battle.enemies.findIndex((enemy) => enemy.hp > 0);
    if (targetIdx === -1) {
      return ignoreAction(state, nextTick, input, 'no_living_enemy');
    }
  } else {
    if (
      !Number.isInteger(input.targetIndex) ||
      input.targetIndex < 0 ||
      input.targetIndex >= battle.enemies.length
    ) {
      return ignoreAction(state, nextTick, input, 'target_index_out_of_bounds');
    }
    const chosen = battle.enemies[input.targetIndex];
    if (chosen === undefined || chosen.hp <= 0) {
      return ignoreAction(state, nextTick, input, 'target_fainted');
    }
    targetIdx = input.targetIndex;
  }

  const target = battle.enemies[targetIdx];
  if (target === undefined || target.hp <= 0) {
    return ignoreAction(state, nextTick, input, 'no_living_enemy');
  }

  const livingCount = battle.enemies.filter((enemy) => enemy.hp > 0).length;
  const factors = computePactFactors(
    target,
    state.party,
    state.floorHostility,
    battle.isBoss,
    battle.enemyShieldBroken,
    livingCount,
    content,
    battle.enemyAdvantageHits,
  );
  if (!factors.conditionMet) {
    return ignoreAction(state, nextTick, input, 'pact_condition_not_met');
  }

  const cursor = createRngCursor(state.rngState);
  const rollBp = cursor.nextUint32() % 10000;
  const succeeded = rollBp < factors.chanceBp;
  const nextPactAttempts = battle.pactAttempts + 1;
  const nextStatsPactsAttempted = state.stats.pactsAttempted + 1;

  const events: SimEvent[] = [
    {
      type: 'pact_attempted',
      speciesId: target.speciesId,
      targetUid: target.uid,
      chanceBp: factors.chanceBp,
    },
  ];

  if (succeeded) {
    events.push({
      type: 'pact_resolved',
      speciesId: target.speciesId,
      succeeded: true,
      chanceBp: factors.chanceBp,
      enraged: false,
    });

    const codexUpdate = recordSpeciesPacted(state.codex, target.speciesId);
    const newlyPactedSpeciesIds =
      codexUpdate.isNewlyPacted && !state.stats.newlyPactedSpeciesIds.includes(target.speciesId)
        ? [...state.stats.newlyPactedSpeciesIds, target.speciesId]
        : state.stats.newlyPactedSpeciesIds;
    const nextStatsPactsSucceeded = state.stats.pactsSucceeded + 1;

    let nextParty = state.party;
    if (state.party.members.length < state.party.maxSize) {
      const encounterNode = state.dungeon.encounters.find((e) => e.id === battle.encounterId);
      const recruited = createRecruitedCreature(
        target,
        encounterNode,
        state.floor,
        cursor.nextUint32(),
        content,
      );
      nextParty = {
        ...state.party,
        members: syncPartyRows([...state.party.members, recruited], state.party.activeIndex),
      };
    }

    const nextEnemies = battle.enemies.map((enemy, idx) =>
      idx === targetIdx ? { ...enemy, hp: 0, shield: 0 } : enemy,
    );
    const hasLivingEnemy = nextEnemies.some((enemy) => enemy.hp > 0);
    if (!hasLivingEnemy) {
      const resolvedDungeon = markEncounterResolved(state.dungeon, battle.encounterId);
      const recoveredParty = applyPostBattleRecovery(nextParty, events);
      events.push({ type: 'phase_changed', from: 'battle', to: 'explore' });
      return {
        ...state,
        tick: nextTick,
        rngState: cursor.getState(),
        phase: 'explore',
        dungeon: resolvedDungeon,
        party: recoveredParty,
        codex: codexUpdate.codex,
        battle: null,
        stats: {
          ...state.stats,
          battlesWon: state.stats.battlesWon + 1,
          pactsAttempted: nextStatsPactsAttempted,
          pactsSucceeded: nextStatsPactsSucceeded,
          newlyPactedSpeciesIds,
        },
        lastEvents: events,
      };
    }

    return runEnemyCounterAttackTurn(
      state,
      battle,
      nextEnemies,
      battle.enemyShieldBroken,
      battle.enemyAdvantageHits,
      advanceSkillCooldowns(battle.skillCooldowns),
      nextParty,
      nextTick,
      state.stats.damageDealt,
      events,
      content,
      {
        rngState: cursor.getState(),
        pactAttempts: nextPactAttempts,
        codex: codexUpdate.codex,
        pactsAttempted: nextStatsPactsAttempted,
        pactsSucceeded: nextStatsPactsSucceeded,
        newlyPactedSpeciesIds,
      },
    );
  }

  // Failed pact enrages the target: ATK +25% (min +2), DEF +15% (min +1), hostility +15, floorHostility +5.
  const enragedAtk = Math.max(
    target.atk + 2,
    Math.floor((target.atk * PACT_FAIL_ATK_MULT_BP) / 10000),
  );
  const enragedDef = Math.max(
    target.def + 1,
    Math.floor((target.def * PACT_FAIL_DEF_MULT_BP) / 10000),
  );
  const enragedTarget: CreatureInstance = {
    ...target,
    atk: enragedAtk,
    def: enragedDef,
    hostility: target.hostility + PACT_FAIL_ENEMY_HOSTILITY_DELTA,
  };
  const enragedEnemies = battle.enemies.map((enemy, idx) =>
    idx === targetIdx ? enragedTarget : enemy,
  );

  events.push({
    type: 'pact_resolved',
    speciesId: target.speciesId,
    succeeded: false,
    chanceBp: factors.chanceBp,
    enraged: true,
  });

  return runEnemyCounterAttackTurn(
    state,
    battle,
    enragedEnemies,
    battle.enemyShieldBroken,
    battle.enemyAdvantageHits,
    advanceSkillCooldowns(battle.skillCooldowns),
    state.party,
    nextTick,
    state.stats.damageDealt,
    events,
    content,
    {
      rngState: cursor.getState(),
      floorHostility: state.floorHostility + PACT_FAIL_FLOOR_HOSTILITY_DELTA,
      enemyEnrageStacks: battle.enemyEnrageStacks + 1,
      pactAttempts: nextPactAttempts,
      pactsAttempted: nextStatsPactsAttempted,
    },
  );
}

export function handleBattleSwitch(
  state: RunState,
  switchedParty: PartyState,
  nextTick: number,
  switchEvent: SimEvent,
  content?: ContentPack,
): RunState {
  if (state.battle === null) {
    return {
      ...state,
      tick: nextTick,
      party: switchedParty,
      lastEvents: [switchEvent],
    };
  }

  return runEnemyCounterAttackTurn(
    state,
    state.battle,
    state.battle.enemies,
    state.battle.enemyShieldBroken,
    state.battle.enemyAdvantageHits,
    advanceSkillCooldowns(state.battle.skillCooldowns),
    switchedParty,
    nextTick,
    state.stats.damageDealt,
    [switchEvent],
    content,
  );
}
