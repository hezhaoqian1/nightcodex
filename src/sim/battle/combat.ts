import { markEncounterResolved } from '../dungeon';
import type {
  BattleRow,
  BattleState,
  Clan,
  ContentPack,
  CreatureInstance,
  Element,
  EncounterNode,
  EnemyIntent,
  Input,
  PactConditionDef,
  PactFactors,
  PartyState,
  RunState,
  SimEvent,
  WuXingRelation,
} from '../types';
import { resolveWuXingRelation, rowDamageWeightBp, wuxingMultiplierBp } from './wuxing';

export const DEFAULT_MAX_CHARGE = 4;
export const DEFAULT_MAX_PACT_ATTEMPTS = 3;

const DEFAULT_SKILL_ID = 'basic_strike';
const DEFAULT_SKILL_POWER = 100;
const DEFAULT_BASE_PACT_BP = 2500;
const WEAKNESS_PACT_BP = 800;
const SAME_CLAN_PACT_BP = 800;
const HOSTILITY_PENALTY_BP = 50;
const MIN_PACT_BP = 500;
const MAX_PACT_BP = 9500;
const COMBINED_BP_SCALE = 100000000;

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

interface AttackSpec {
  readonly skillId: string;
  readonly element: Element;
  readonly power: number;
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

function applyDamageToUnit(target: CreatureInstance, totalDamage: number): DamageApplication {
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

function resolveAttackSpecById(
  actor: CreatureInstance,
  skillId: string,
  content?: ContentPack,
): AttackSpec {
  const skillDef = content?.skills.find((s) => s.id === skillId);
  const power =
    skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power > 0
      ? Math.floor(skillDef.power)
      : DEFAULT_SKILL_POWER;
  return {
    skillId,
    element: skillDef?.element ?? actor.element,
    power,
  };
}

function resolveSkillSpec(
  actor: CreatureInstance,
  skillIndex: number,
  content?: ContentPack,
): AttackSpec | null {
  if (!Number.isInteger(skillIndex) || skillIndex < 0) {
    return null;
  }
  if (actor.skillIds.length === 0) {
    return skillIndex === 0
      ? { skillId: DEFAULT_SKILL_ID, element: actor.element, power: DEFAULT_SKILL_POWER }
      : null;
  }
  if (skillIndex >= actor.skillIds.length) {
    return null;
  }
  return resolveAttackSpecById(actor, actor.skillIds[skillIndex] ?? DEFAULT_SKILL_ID, content);
}

function resolveEnemyAttackSpec(enemy: CreatureInstance, content?: ContentPack): AttackSpec {
  return resolveAttackSpecById(enemy, enemy.skillIds[0] ?? DEFAULT_SKILL_ID, content);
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

  const defaultShield = encounter.tier === 'boss' ? 20 : encounter.tier === 'elite' ? 10 : 0;

  if (speciesDef !== undefined) {
    element = speciesDef.element;
    clan = speciesDef.clan;
    maxHp = Math.max(1, Math.floor(speciesDef.baseStats.maxHp));
    atk = Math.max(1, Math.floor(speciesDef.baseStats.atk));
    def = Math.max(0, Math.floor(speciesDef.baseStats.def));
    spd = Math.max(1, Math.floor(speciesDef.baseStats.spd));
    shield =
      speciesDef.startingShield !== undefined && Number.isFinite(speciesDef.startingShield)
        ? Math.max(0, Math.floor(speciesDef.startingShield))
        : defaultShield;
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
    skillIds = [DEFAULT_SKILL_ID];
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
): boolean {
  if (condition === null || condition.kind === 'none') {
    return true;
  }
  if (condition.kind === 'shield_broken') {
    return enemyShieldBroken;
  }
  if (condition.kind === 'min_weakness') {
    return (targetEnemy?.weakness ?? 0) >= (condition.value ?? 1);
  }
  if (condition.kind === 'clear_adds') {
    return livingEnemyCount <= 1;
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
    pactAttempts: 0,
    maxPactAttempts: DEFAULT_MAX_PACT_ATTEMPTS,
    pactTargetUid: enemy.uid,
    pactFactors: computePactFactors(enemy, party, floorHostility, isBoss, false, 1, content),
    awaitingAction: 'player',
    isBoss,
  };
}

function runEnemyCounterAttackTurn(
  state: RunState,
  battle: BattleState,
  enemies: readonly CreatureInstance[],
  enemyShieldBroken: boolean,
  initialParty: PartyState,
  nextTick: number,
  damageDealt: number,
  events: SimEvent[],
  content?: ContentPack,
): RunState {
  let partyMembers: readonly CreatureInstance[] = initialParty.members;
  let activeIndex = initialParty.activeIndex;
  let damageTaken = state.stats.damageTaken;
  let creaturesLost = state.stats.creaturesLost;
  const targetRow = resolveEnemyTargetRow(battle.turn);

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
          phase: 'gameover',
          party: {
            ...initialParty,
            members: partyMembers,
            activeIndex,
          },
          battle: null,
          stats: {
            ...state.stats,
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
    enemyShieldBroken,
    pactTargetUid: primaryEnemy?.uid ?? null,
    pactFactors: computePactFactors(
      primaryEnemy,
      nextParty,
      state.floorHostility,
      battle.isBoss,
      enemyShieldBroken,
      livingEnemies.length,
      content,
    ),
    awaitingAction: 'player',
  };

  return {
    ...state,
    tick: nextTick,
    party: nextParty,
    battle: nextBattle,
    stats: {
      ...state.stats,
      damageDealt,
      damageTaken,
      creaturesLost,
    },
    lastEvents: events,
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
  const actor = state.party.members[state.party.activeIndex];
  if (actor === undefined || actor.hp <= 0) {
    return ignoreAction(state, nextTick, input, 'no_active_creature');
  }

  const skillSpec = resolveSkillSpec(actor, input.skillIndex, content);
  if (skillSpec === null) {
    return ignoreAction(state, nextTick, input, 'skill_index_out_of_bounds');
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
  if (target === undefined) {
    return ignoreAction(state, nextTick, input, 'no_living_enemy');
  }

  const calc = calculateAttackDamage(
    actor.atk,
    skillSpec.power,
    skillSpec.element,
    target.def,
    target.element,
    target.row,
  );
  const dmg = applyDamageToUnit(target, calc.totalDamage);
  const nextEnemies = battle.enemies.map((enemy, idx) =>
    idx === targetIdx ? dmg.updatedTarget : enemy,
  );
  const damageDealt = state.stats.damageDealt + dmg.hpDamage;
  const events: SimEvent[] = [
    {
      type: 'attack_resolved',
      actorUid: actor.uid,
      targetUid: target.uid,
      skillId: skillSpec.skillId,
      damage: dmg.hpDamage,
      relation: calc.relation,
      isCrit: false,
      blockedByShield: dmg.blockedByShield,
    },
  ];

  let enemyShieldBroken = battle.enemyShieldBroken;
  if (dmg.shieldBroken) {
    enemyShieldBroken = true;
    events.push({ type: 'shield_broken', targetUid: target.uid });
  }
  if (dmg.fainted) {
    events.push({ type: 'unit_fainted', uid: target.uid, side: 'enemy' });
  }

  const hasLivingEnemy = nextEnemies.some((enemy) => enemy.hp > 0);
  if (!hasLivingEnemy) {
    const resolvedDungeon = markEncounterResolved(state.dungeon, battle.encounterId);
    events.push({ type: 'phase_changed', from: 'battle', to: 'explore' });
    return {
      ...state,
      tick: nextTick,
      phase: 'explore',
      dungeon: resolvedDungeon,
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
    state.party,
    nextTick,
    damageDealt,
    events,
    content,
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
    switchedParty,
    nextTick,
    state.stats.damageDealt,
    [switchEvent],
    content,
  );
}
