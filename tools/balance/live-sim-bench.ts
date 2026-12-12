import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Element,
  type EncounterNode,
  type Input as SimInput,
  type Point,
  type RunState,
  type ShrineNode,
  type SkillDef,
  type SkillTarget,
  type TriggeredEffect,
  type WuXingRelation,
} from '../../src/sim/index';

export const DEFAULT_MAX_FLOORS = 5;
export const DEFAULT_MAX_STEPS = 1200;
const MAX_BENCH_FLOORS = 100;
const MAX_BENCH_STEPS = 1_000_000;
const MAX_SEED_RANGE_COUNT = 1_000_000;
export const DEFAULT_STARTER_SPECIES_IDS: readonly string[] = [
  'echo_eave',
  'corrode_moss',
  'ember_candle',
];

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;
const DEFAULT_SKILL_POWER = 100;
const MAX_WEAKNESS_STACKS = 5;
const PACT_ATTEMPT_MIN_BP = 5500;
const NEARBY_SHRINE_BOSS_FLOOR_DIST = 16;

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
const RELIC_EFFECTS_BY_ID: ReadonlyMap<string, readonly TriggeredEffect[]> = new Map(
  CONTENT_PACK.relics.map((relic) => [
    relic.id,
    relic.downside !== undefined ? [...relic.effects, relic.downside] : relic.effects,
  ]),
);
const AFFIX_BY_ID: ReadonlyMap<string, (typeof CONTENT_PACK.affixes)[number]> = (() => {
  const map = new Map<string, (typeof CONTENT_PACK.affixes)[number]>();
  for (const affix of CONTENT_PACK.affixes) {
    if (!map.has(affix.id)) {
      map.set(affix.id, affix);
    }
  }
  return map;
})();
const VALID_SPECIES_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.species.map((species) => species.id),
);

const BP_UNIT = 10000;
const DEF_FACTOR_NUMERATOR = 400;
const MIN_EFFECTIVE_DEF_TENTHS = 10;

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

function resolveBenchTargetIndices(
  opponents: readonly CreatureInstance[],
  skillTarget: SkillTarget,
  rowTarget?: 'front' | 'back',
): readonly number[] {
  if (skillTarget === 'enemy_all') {
    const all: number[] = [];
    for (let i = 0; i < opponents.length; i += 1) {
      const opp = opponents[i];
      if (opp !== undefined && opp.hp > 0) {
        all.push(i);
      }
    }
    return all;
  }
  if (rowTarget === 'back') {
    const backIdx = opponents.findIndex((opp) => opp.hp > 0 && opp.row === 'back');
    if (backIdx !== -1) {
      return [backIdx];
    }
  } else if (rowTarget === 'front') {
    const frontIdx = opponents.findIndex((opp) => opp.hp > 0 && opp.row === 'front');
    if (frontIdx !== -1) {
      return [frontIdx];
    }
  }
  const firstLiving = opponents.findIndex((opp) => opp.hp > 0);
  return firstLiving !== -1 ? [firstLiving] : [];
}

function matchesBenchTriggerScope(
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

/**
 * Mirrors `resolveAttackerRelicModifiers` (`src/sim/battle/relics.ts:748-868`) without deep imports:
 * honors `hook === 'on_hit'`, `clanFilter`, `elementFilter`, `oncePerBattle` (`battle.triggeredOnceKeys`),
 * global direct-damage drawback exemption on `detonate_status` (`detonateOffenseBp`),
 * and exact `[-7500, 10000]` `selfHpCostDeltaBp` clamping (`[2500, 20000]` scale).
 * Note: per `src/sim/battle/relics.ts:833-859`, creature affixes only supply `apply_status`/`apply_weakness`
 * on_hit hooks (using key `${actor.uid}:affix:${affixId}:${effectIdx}`), not `add_damage_bp`/`modify_self_hp_cost_bp`.
 */
export function resolveBenchAttackerModifiers(
  state: RunState,
  actor: CreatureInstance,
  skillElement: Element,
  triggeredOnceKeys: ReadonlySet<string> | undefined,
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

  for (const inst of state.relics) {
    if (!inst.active) {
      continue;
    }
    const relicEffects = RELIC_EFFECTS_BY_ID.get(inst.id);
    if (relicEffects === undefined) {
      continue;
    }
    for (let idx = 0; idx < relicEffects.length; idx += 1) {
      const trig = relicEffects[idx]!;
      const onceKey = `relic:${inst.id}:${String(idx)}`;
      if (
        trig.hook === 'on_break' &&
        trig.op.op === 'apply_weakness' &&
        trig.op.target === 'enemy' &&
        matchesBenchTriggerScope(trig, actor.clan, skillElement, onceKey, triggeredOnceKeys)
      ) {
        breakWeaknessBonus += Math.max(0, Math.floor(trig.op.stacks));
        continue;
      }
      if (
        trig.hook !== 'on_hit' ||
        !matchesBenchTriggerScope(trig, actor.clan, skillElement, onceKey, triggeredOnceKeys)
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
        // Mirror src/sim/battle/relics.ts:769-773: global direct-damage penalties do not penalize detonate_status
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

  for (const affixId of actor.affixes) {
    const affixDef = AFFIX_BY_ID.get(affixId);
    if (affixDef === undefined || affixDef.effects === undefined) {
      continue;
    }
    for (let idx = 0; idx < affixDef.effects.length; idx += 1) {
      const trig = affixDef.effects[idx]!;
      const onceKey = `${actor.uid}:affix:${affixId}:${String(idx)}`;
      if (
        trig.hook === 'on_hit' &&
        trig.triggerStatusId === 'weakness' &&
        ((trig.op.op === 'apply_weakness' && trig.op.target === 'enemy') ||
          (trig.op.op === 'apply_status' &&
            trig.op.statusId === 'weakness' &&
            trig.op.target === 'enemy')) &&
        matchesBenchTriggerScope(trig, actor.clan, skillElement, onceKey, triggeredOnceKeys)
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

  return {
    offenseBp: Math.max(2500, Math.min(30000, BP_UNIT + offenseDeltaBp)),
    detonateOffenseBp: Math.max(2500, Math.min(30000, BP_UNIT + detonateOffenseDeltaBp)),
    selfHpCostDeltaBp: Math.max(-7500, Math.min(10000, selfHpCostDeltaBp)),
    breakWeaknessBonus,
    weaknessStatusBonus,
    onceWeaknessStatusBonus,
  };
}

function scaleBenchSupportAmount(caster: CreatureInstance, power: number): number {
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

function adjustBenchHpCost(baseHpCost: number, selfHpCostDeltaBp: number): number {
  const safeBase = Math.max(1, Math.floor(baseHpCost));
  const safeDelta = Math.max(-7500, Math.min(10000, Math.floor(selfHpCostDeltaBp)));
  if (safeDelta === 0) {
    return safeBase;
  }
  return Math.max(1, Math.floor((safeBase * (BP_UNIT + safeDelta) + 5000) / BP_UNIT));
}

/**
 * Pure-integer mirror of `computeIntegerSkillDamage` (`src/sim/battle/damage.ts:119`),
 * respecting `MIN_EFFECTIVE_DEF_TENTHS = 10`, `basePower`/`powerScaleBp`, WuXing, row,
 * vulnerable/weakness/ember, and `offenseBp`.
 */
function computeBenchIntegerDamage(params: {
  readonly attackerAtk: number;
  readonly basePower: number;
  readonly fallbackPower: number;
  readonly powerScaleBp: number;
  readonly attackElement: Element;
  readonly defenderDef: number;
  readonly defenderElement: Element;
  readonly defenderRow: 'front' | 'back';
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
    rawSkillBp = Math.max(1, Math.floor((safeAtk * Math.max(1, params.fallbackPower)) / 100)) * BP_UNIT;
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
  const rowBp = params.defenderRow === 'back' ? 6000 : 10000;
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

function estimateLiveSkillStrike(
  actor: CreatureInstance,
  target: CreatureInstance,
  skillDef: SkillDef | undefined,
  offenseBp: number,
  detonateOffenseBp: number,
  fallbackPower: number,
): { readonly totalDamage: number; readonly hpDamage: number; readonly breaksShield: boolean; readonly isLethal: boolean } {
  const skillElement = skillDef?.element ?? actor.element;
  const skillClan = skillDef?.clan ?? actor.clan;
  const corrodeStacks = getUnitStatusStacks(target, 'corrode');
  const vulnStacks = getUnitStatusStacks(target, 'vulnerable');
  const weakStacks = getUnitStatusStacks(actor, 'weakness');
  const emberStacks = getUnitStatusStacks(actor, 'ember');
  const powerScaleBp =
    actor.powerScaleBp !== undefined && actor.powerScaleBp > 0 ? actor.powerScaleBp : BP_UNIT;

  const hasStructuredEffects = skillDef?.effects !== undefined && skillDef.effects.length > 0;
  let simShield = target.shield;
  let simHp = target.hp;
  let totalDamage = 0;
  let totalHpDamage = 0;

  if (hasStructuredEffects && skillDef?.effects !== undefined) {
    for (const eff of skillDef.effects) {
      if (eff.kind === 'strip_shield') {
        // Mirror src/sim/battle/effects.ts:888-937: strips flat scaled shield only (0 HP damage, no overflow)
        if (simShield > 0) {
          const stripAmt =
            eff.power !== undefined && eff.power > 0
              ? scaleBenchSupportAmount(actor, eff.power)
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
        const detBasePower = stacks * Math.max(1, eff.powerPerStack);
        const rawDmg = computeBenchIntegerDamage({
          attackerAtk: actor.atk,
          basePower: detBasePower,
          fallbackPower: 100,
          powerScaleBp,
          attackElement: skillElement,
          defenderDef: target.def,
          defenderElement: target.element,
          defenderRow: skillDef.rowTarget === 'back' ? 'front' : target.row,
          defenderCorrodeStacks: corrodeStacks,
          defenderVulnerableStacks: vulnStacks,
          attackerWeaknessStacks: weakStacks,
          attackerClan: actor.clan,
          skillClan,
          attackerHp: actor.hp,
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
        const effBasePower = Math.max(1, eff.power);
        const rawDmg = computeBenchIntegerDamage({
          attackerAtk: actor.atk,
          basePower: effBasePower,
          fallbackPower: 100,
          powerScaleBp,
          attackElement: skillElement,
          defenderDef: target.def,
          defenderElement: target.element,
          defenderRow: skillDef.rowTarget === 'back' ? 'front' : target.row,
          defenderCorrodeStacks: corrodeStacks,
          defenderVulnerableStacks: vulnStacks,
          attackerWeaknessStacks: weakStacks,
          attackerClan: actor.clan,
          skillClan,
          attackerHp: actor.hp,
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
    const rawDmg = computeBenchIntegerDamage({
      attackerAtk: actor.atk,
      basePower,
      fallbackPower,
      powerScaleBp,
      attackElement: skillElement,
      defenderDef: target.def,
      defenderElement: target.element,
      defenderRow: skillDef?.rowTarget === 'back' ? 'front' : target.row,
      defenderCorrodeStacks: corrodeStacks,
      defenderVulnerableStacks: vulnStacks,
      attackerWeaknessStacks: weakStacks,
      attackerClan: actor.clan,
      skillClan,
      attackerHp: actor.hp,
      attackerMaxHp: actor.maxHp,
      attackerEmberStacks: emberStacks,
      offenseBp,
    });
    totalDamage = rawDmg;
    if (skillDef?.effect === 'strip_shield' && simShield > 0) {
      const shieldEff = Math.max(1, Math.floor((rawDmg * 15000) / BP_UNIT));
      if (shieldEff >= simShield) {
        const overflow = Math.floor(((shieldEff - simShield) * BP_UNIT) / 15000);
        simShield = 0;
        totalHpDamage = Math.min(simHp, overflow);
        simHp -= totalHpDamage;
      } else {
        simShield -= shieldEff;
      }
    } else {
      const absorbed = Math.min(simShield, rawDmg);
      simShield -= absorbed;
      totalHpDamage = Math.min(simHp, rawDmg - absorbed);
      simHp -= totalHpDamage;
    }
  }

  return {
    totalDamage,
    hpDamage: totalHpDamage,
    breaksShield: target.shield > 0 && simShield === 0,
    isLethal: simHp <= 0,
  };
}

export interface LiveRunOptions {
  readonly maxFloors?: number;
  readonly starterSpeciesIds?: readonly string[];
  readonly maxSteps?: number;
  readonly recordSteps?: boolean;
}

export interface LiveRecordedStep {
  readonly frameIndex: number;
  readonly input: SimInput;
  readonly stateHash: string;
  readonly phase: RunState['phase'];
  readonly floor: number;
  readonly tick: number;
}

export interface LiveRunResult {
  readonly seed: number;
  readonly maxFloors: number;
  readonly cleared: boolean;
  readonly gameover: boolean;
  readonly timedOut: boolean;
  readonly floorReached: number;
  readonly deathFloor: number | null;
  readonly deathCause: string | null;
  readonly stepsTaken: number;
  readonly ticksTaken: number;
  readonly battlesWon: number;
  readonly pactsAttempted: number;
  readonly pactsSucceeded: number;
  readonly relicsCollected: number;
  readonly encounteredSpeciesIds: readonly string[];
  readonly collectedRelicIds: readonly string[];
  readonly finalStateHash: string;
  readonly initialStateHash?: string;
  readonly recordedSteps?: readonly LiveRecordedStep[];
}

export interface LiveBenchFloorRow {
  readonly floor: number;
  readonly enteredRuns: number;
  readonly deathsOnFloor: number;
  readonly floorMortalityRate: number;
  readonly cumulativeSurvivalRate: number;
}

export interface LiveBenchOptions {
  readonly maxFloors?: number;
  readonly starterSpeciesIds?: readonly string[];
  readonly maxSteps?: number;
}

export interface LiveBenchReport {
  readonly runCount: number;
  readonly maxFloors: number;
  readonly starterSpeciesIds: readonly string[];
  readonly clearCount: number;
  readonly gameoverCount: number;
  readonly timeoutCount: number;
  readonly clearRate: number;
  readonly gameoverRate: number;
  readonly timeoutRate: number;
  readonly floor1To3MortalityRate: number;
  readonly avgFloorReached: number;
  readonly avgStepsTaken: number;
  readonly avgTicksTaken: number;
  readonly avgBattlesWon: number;
  readonly avgPactsAttempted: number;
  readonly avgPactsSucceeded: number;
  readonly pactSuccessRate: number;
  readonly avgRelicsCollected: number;
  readonly distinctSpeciesEncounteredCount: number;
  readonly distinctSpeciesEncountered: readonly string[];
  readonly distinctRelicsCollectedCount: number;
  readonly distinctRelicsCollected: readonly string[];
  readonly floorStats: readonly LiveBenchFloorRow[];
  readonly reportHash: string;
}

interface BfsScratch {
  dist: Int32Array;
  firstDir: Int8Array;
  queue: Int32Array;
}

interface SkillCandidate {
  readonly skillIndex: number;
  readonly estDamage: number;
  readonly estHpDamage: number;
  readonly weaknessGain: number;
  readonly statusSetupScore: number;
  readonly breaksShield: boolean;
  readonly isLethal: boolean;
  readonly isActiveCombatSkill: boolean;
  readonly isSupportSkill: boolean;
  readonly isHealSkill: boolean;
  readonly isAllyAll: boolean;
  readonly targetUid: string;
  readonly relation: WuXingRelation;
}

function fnv1aHash(text: string): string {
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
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

function createBfsScratch(initialCells: number): BfsScratch {
  return {
    dist: new Int32Array(initialCells),
    firstDir: new Int8Array(initialCells),
    queue: new Int32Array(initialCells),
  };
}

function runBfsFromPlayer(
  floor: DungeonFloor,
  scratch: BfsScratch,
  avoidEncounters = false,
): void {
  const width = floor.width;
  const height = floor.height;
  const total = width * height;
  if (scratch.dist.length < total) {
    scratch.dist = new Int32Array(total);
    scratch.firstDir = new Int8Array(total);
    scratch.queue = new Int32Array(total);
  }

  const dist = scratch.dist;
  const firstDir = scratch.firstDir;
  const queue = scratch.queue;
  dist.fill(-1, 0, total);
  firstDir.fill(-1, 0, total);

  const startX = floor.playerPos.x;
  const startY = floor.playerPos.y;
  if (startX < 0 || startX >= width || startY < 0 || startY >= height) {
    return;
  }

  const startIdx = startY * width + startX;
  if (floor.tiles[startIdx] === undefined || floor.tiles[startIdx] === 'wall') {
    return;
  }

  let blockedEncounters: Set<number> | null = null;
  if (avoidEncounters) {
    blockedEncounters = new Set<number>();
    for (const enc of floor.encounters) {
      if (enc.resolved) {
        continue;
      }
      const idx = enc.pos.y * width + enc.pos.x;
      if (idx !== startIdx) {
        blockedEncounters.add(idx);
      }
    }
  }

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
      const dx = DIR_DX[d] ?? 0;
      const dy = DIR_DY[d] ?? 0;
      const nx = cx + dx;
      const ny = cy + dy;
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
      if (blockedEncounters !== null && blockedEncounters.has(nIdx)) {
        continue;
      }
      dist[nIdx] = curDist + 1;
      firstDir[nIdx] = curFirstDir === -1 ? d : curFirstDir;
      queue[tail] = nIdx;
      tail += 1;
    }
  }
}

function getBfsDistance(floor: DungeonFloor, scratch: BfsScratch, pos: Point): number {
  if (pos.x < 0 || pos.x >= floor.width || pos.y < 0 || pos.y >= floor.height) {
    return -1;
  }
  return scratch.dist[pos.y * floor.width + pos.x] ?? -1;
}

function getBfsFirstDirection(
  floor: DungeonFloor,
  scratch: BfsScratch,
  pos: Point,
): Direction | null {
  if (pos.x < 0 || pos.x >= floor.width || pos.y < 0 || pos.y >= floor.height) {
    return null;
  }
  const dirCode = scratch.firstDir[pos.y * floor.width + pos.x] ?? -1;
  if (dirCode < 0 || dirCode >= DIRECTIONS.length) {
    return null;
  }
  return DIRECTIONS[dirCode] ?? null;
}

function findNearestReachableShrine(
  floor: DungeonFloor,
  scratch: BfsScratch,
): { readonly shrine: ShrineNode; readonly distance: number } | null {
  let bestShrine: ShrineNode | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const shrine of floor.shrines) {
    if (shrine.claimed) {
      continue;
    }
    const d = getBfsDistance(floor, scratch, shrine.pos);
    if (d <= 0) {
      continue;
    }
    if (
      d < bestDist ||
      (d === bestDist && bestShrine !== null && shrine.id < bestShrine.id)
    ) {
      bestDist = d;
      bestShrine = shrine;
    }
  }

  return bestShrine !== null ? { shrine: bestShrine, distance: bestDist } : null;
}

function findNearestReachableEncounter(
  floor: DungeonFloor,
  scratch: BfsScratch,
  bossOnly: boolean,
): { readonly encounter: EncounterNode; readonly distance: number } | null {
  let bestEnc: EncounterNode | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const enc of floor.encounters) {
    if (enc.resolved) {
      continue;
    }
    if (bossOnly && enc.tier !== 'boss') {
      continue;
    }
    const d = getBfsDistance(floor, scratch, enc.pos);
    if (d <= 0) {
      continue;
    }
    if (
      d < bestDist ||
      (d === bestDist && bestEnc !== null && enc.id < bestEnc.id)
    ) {
      bestDist = d;
      bestEnc = enc;
    }
  }

  return bestEnc !== null ? { encounter: bestEnc, distance: bestDist } : null;
}

function partyNeedsShrineRecovery(state: RunState): boolean {
  for (const member of state.party.members) {
    if (member.hp <= 0 || member.hp * 100 < member.maxHp * 80) {
      return true;
    }
  }
  return false;
}

function chooseExploreInput(
  state: RunState,
  scratch: BfsScratch,
  allowEncounterAvoidance = true,
): SimInput {
  const active = state.party.members[state.party.activeIndex];
  if (active !== undefined && active.hp * 100 < active.maxHp * 35) {
    let healthiestIdx = -1;
    let healthiestRatio = 0;
    for (let i = 0; i < state.party.members.length; i += 1) {
      if (i === state.party.activeIndex) {
        continue;
      }
      const bench = state.party.members[i];
      if (bench === undefined || bench.hp <= 0 || bench.maxHp <= 0) {
        continue;
      }
      const ratio = bench.hp / bench.maxHp;
      if (ratio >= 0.65 && ratio > healthiestRatio) {
        healthiestRatio = ratio;
        healthiestIdx = i;
      }
    }
    if (healthiestIdx !== -1) {
      return { type: 'switch_active', memberIndex: healthiestIdx };
    }
  }

  const floor = state.dungeon;

  // Prefer encounter-safe paths to shrines/stairs while exploring cleanly (capped to prevent patrol oscillation)
  if (floor.stairsUnlocked) {
    if (
      floor.playerPos.x === floor.stairsPos.x &&
      floor.playerPos.y === floor.stairsPos.y
    ) {
      return { type: 'descend' };
    }
    if (allowEncounterAvoidance) {
      runBfsFromPlayer(floor, scratch, true);
      const safeShrine = findNearestReachableShrine(floor, scratch);
      if (safeShrine !== null) {
        const dir = getBfsFirstDirection(floor, scratch, safeShrine.shrine.pos);
        if (dir !== null) {
          return { type: 'move', dir };
        }
      }
      const safeStairsDir = getBfsFirstDirection(floor, scratch, floor.stairsPos);
      if (safeStairsDir !== null) {
        return { type: 'move', dir: safeStairsDir };
      }
    }
  } else if (allowEncounterAvoidance) {
    runBfsFromPlayer(floor, scratch, true);
    const safeShrine = findNearestReachableShrine(floor, scratch);
    if (
      safeShrine !== null &&
      (safeShrine.distance <= NEARBY_SHRINE_BOSS_FLOOR_DIST ||
        partyNeedsShrineRecovery(state))
    ) {
      const dir = getBfsFirstDirection(floor, scratch, safeShrine.shrine.pos);
      if (dir !== null) {
        return { type: 'move', dir };
      }
    }
  }

  runBfsFromPlayer(floor, scratch, false);
  const nearestShrine = findNearestReachableShrine(floor, scratch);
  if (!floor.stairsUnlocked) {
    if (
      nearestShrine !== null &&
      (nearestShrine.distance <= NEARBY_SHRINE_BOSS_FLOOR_DIST ||
        partyNeedsShrineRecovery(state))
    ) {
      const dir = getBfsFirstDirection(floor, scratch, nearestShrine.shrine.pos);
      if (dir !== null) {
        return { type: 'move', dir };
      }
    }

    const bossTarget =
      findNearestReachableEncounter(floor, scratch, true) ??
      findNearestReachableEncounter(floor, scratch, false);
    if (bossTarget !== null) {
      const dir = getBfsFirstDirection(floor, scratch, bossTarget.encounter.pos);
      if (dir !== null) {
        return { type: 'move', dir };
      }
    }
  } else {
    if (nearestShrine !== null) {
      const dir = getBfsFirstDirection(floor, scratch, nearestShrine.shrine.pos);
      if (dir !== null) {
        return { type: 'move', dir };
      }
    }

    const stairsDir = getBfsFirstDirection(floor, scratch, floor.stairsPos);
    if (stairsDir !== null) {
      return { type: 'move', dir: stairsDir };
    }
  }

  const fallbackEnemy = findNearestReachableEncounter(floor, scratch, false);
  if (fallbackEnemy !== null) {
    const dir = getBfsFirstDirection(floor, scratch, fallbackEnemy.encounter.pos);
    if (dir !== null) {
      return { type: 'move', dir };
    }
  }

  return { type: 'wait' };
}

function buildSkillCandidates(
  state: RunState,
  battle: BattleState,
  actor: CreatureInstance,
  primaryEnemy: CreatureInstance,
): readonly SkillCandidate[] {
  const candidates: SkillCandidate[] = [];
  const skillCooldowns = battle.skillCooldowns;
  const triggeredOnceSet =
    battle.triggeredOnceKeys !== undefined && battle.triggeredOnceKeys.length > 0
      ? new Set(battle.triggeredOnceKeys)
      : undefined;

  if (actor.skillIds.length === 0) {
    const fallbackMod = resolveBenchAttackerModifiers(
      state,
      actor,
      actor.element,
      triggeredOnceSet,
    );
    const fallbackSpecs: readonly {
      readonly index: number;
      readonly power: number;
      readonly weakness: number;
    }[] = [
      { index: 0, power: DEFAULT_SKILL_POWER, weakness: 0 },
      { index: 1, power: 65, weakness: 1 },
    ];
    for (const spec of fallbackSpecs) {
      const relation = getWuXingRelation(actor.element, primaryEnemy.element);
      const strike = estimateLiveSkillStrike(
        actor,
        primaryEnemy,
        undefined,
        fallbackMod.offenseBp,
        fallbackMod.detonateOffenseBp,
        spec.power,
      );
      // Canonical Option B: no free universal WuXing/shield-break weakness; only explicit skill/relic weakness.
      const rawWeakness =
        spec.weakness + (strike.breaksShield ? fallbackMod.breakWeaknessBonus : 0);
      const weaknessGain = strike.isLethal
        ? 0
        : Math.min(Math.max(0, MAX_WEAKNESS_STACKS - primaryEnemy.weakness), rawWeakness);
      candidates.push({
        skillIndex: spec.index,
        estDamage: strike.totalDamage,
        estHpDamage: strike.hpDamage,
        weaknessGain,
        statusSetupScore: 0,
        breaksShield: strike.breaksShield,
        isLethal: strike.isLethal,
        isActiveCombatSkill: true,
        isSupportSkill: false,
        isHealSkill: false,
        isAllyAll: false,
        targetUid: primaryEnemy.uid,
        relation,
      });
    }
    return candidates;
  }

  for (let idx = 0; idx < actor.skillIds.length; idx += 1) {
    const skillId = actor.skillIds[idx];
    if (skillId === undefined) {
      continue;
    }
    const skillDef = SKILL_BY_ID.get(skillId);
    const element = skillDef?.element ?? actor.element;
    const attackerMod = resolveBenchAttackerModifiers(
      state,
      actor,
      element,
      triggeredOnceSet,
    );

    // Resolve the actual living target enemy for this skill (honoring rowTarget: 'back' / 'front' per src/sim)
    const targetIndices =
      skillDef !== undefined
        ? resolveBenchTargetIndices(battle.enemies, skillDef.target, skillDef.rowTarget)
        : [];
    const resolvedTarget =
      targetIndices.length > 0 && battle.enemies[targetIndices[0]!] !== undefined
        ? battle.enemies[targetIndices[0]!]!
        : primaryEnemy;

    if (skillDef !== undefined) {
      if (skillDef.trigger !== 'active') {
        continue;
      }
      const cdKey = `${actor.uid}:${skillId}`;
      const cdRemaining = Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)
        ? (skillCooldowns[cdKey] ?? 0)
        : 0;
      if (cdRemaining > 0) {
        continue;
      }
      if (skillDef.cost.type === 'charge' && actor.charge < skillDef.cost.amount) {
        continue;
      }
      if (skillDef.cost.type === 'stacks' && skillDef.cost.amount > 0) {
        if (skillDef.cost.from !== undefined && skillDef.cost.statusId !== undefined) {
          const holder = skillDef.cost.from === 'self' ? actor : resolvedTarget;
          const stacks =
            skillDef.cost.statusId === 'weakness'
              ? holder.weakness
              : holder.statuses.reduce(
                  (sum, st) => (st.id === skillDef.cost.statusId ? sum + st.stacks : sum),
                  0,
                );
          if (stacks < skillDef.cost.amount) {
            continue;
          }
        } else if (actor.charge < skillDef.cost.amount) {
          continue;
        }
      }
      if (skillDef.cost.type === 'hp_pct' && skillDef.cost.amount > 0) {
        const baseHpCostBp = Math.max(0, Math.min(10000, Math.floor(skillDef.cost.amount)));
        const baseHpCost = Math.max(1, Math.floor((actor.maxHp * baseHpCostBp) / 10000));
        const hpCost = adjustBenchHpCost(baseHpCost, attackerMod.selfHpCostDeltaBp);
        if (actor.hp <= hpCost) {
          continue;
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
    if (skillDef?.effects !== undefined && skillDef.effects.length > 0) {
      for (const eff of skillDef.effects) {
        if (
          eff.kind === 'apply_status' &&
          eff.statusId === 'weakness' &&
          eff.target !== 'self' &&
          eff.target !== 'ally_all'
        ) {
          skillWeakness += Math.max(0, Math.floor(eff.stacks));
        } else if (
          eff.kind === 'detonate_status' &&
          eff.bonusEffect === 'weakness' &&
          eff.statusId !== undefined
        ) {
          const holder = eff.from === 'self' ? actor : resolvedTarget;
          const curStacks =
            eff.statusId === 'weakness'
              ? holder.weakness
              : holder.statuses.reduce(
                  (sum, st) => (st.id === eff.statusId ? sum + st.stacks : sum),
                  0,
                );
          skillWeakness += Math.min(3, Math.max(0, curStacks));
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

    const relation = getWuXingRelation(element, resolvedTarget.element);
    let estDamage = 0;
    let estHpDamage = 0;
    let breaksShield = false;
    let isLethal = false;
    if (!isNonDamage) {
      const strike = estimateLiveSkillStrike(
        actor,
        resolvedTarget,
        skillDef,
        attackerMod.offenseBp,
        attackerMod.detonateOffenseBp,
        power,
      );
      estDamage = strike.totalDamage;
      estHpDamage = strike.hpDamage;
      breaksShield = strike.breaksShield;
      isLethal = strike.isLethal;
    }
    // Canonical Option B: no free universal WuXing/shield-break weakness; count only explicit skill, passive on_break, and relic/affix weakness.
    const explicitWeakness =
      skillWeakness + (skillWeakness > 0 ? attackerMod.weaknessStatusBonus : 0);
    const breakWeakness = breaksShield
      ? attackerMod.breakWeaknessBonus +
        passiveBreakWeakness +
        (passiveBreakWeakness > 0 ? attackerMod.weaknessStatusBonus : 0)
      : 0;
    const onceWeakness =
      skillWeakness > 0 || (breaksShield && passiveBreakWeakness > 0)
        ? attackerMod.onceWeaknessStatusBonus
        : 0;
    const rawWeakness = explicitWeakness + breakWeakness + onceWeakness;
    const weaknessGain = isLethal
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
          (eff) => eff.kind === 'damage' || eff.kind === 'detonate_status' || eff.kind === 'strip_shield',
        ) ??
          false));
    const isActiveCombatSkill =
      skillDef === undefined ||
      (skillDef.trigger === 'active' &&
        (skillDef.effect === 'damage' ||
          skillDef.effect === 'strip_shield' ||
          skillDef.effect === 'apply_weakness' ||
          skillWeakness > 0));
    const isSupportSkill =
      skillDef !== undefined &&
      skillDef.trigger === 'active' &&
      (skillDef.effect === 'shield' ||
        skillDef.effect === 'heal' ||
        (isHealSkill && !hasDamageEffect));
    const isAllyAll = skillDef?.target === 'ally_all';

    let statusSetupScore = 0;
    if (skillDef?.effects !== undefined && skillDef.effects.length > 0) {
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
      estDamage,
      estHpDamage,
      weaknessGain,
      statusSetupScore,
      breaksShield,
      isLethal,
      isActiveCombatSkill,
      isSupportSkill,
      isHealSkill,
      isAllyAll,
      targetUid: resolvedTarget.uid,
      relation,
    });
  }

  return candidates;
}

function wouldAdvancePactSetup(
  candidate: SkillCandidate,
  battle: BattleState,
  enemy: CreatureInstance,
): boolean {
  if (candidate.isLethal || candidate.targetUid !== enemy.uid) {
    return false;
  }
  const factors = battle.pactFactors;
  const cond = factors.bondCondition;
  if (!factors.conditionMet && cond !== null) {
    if (cond.kind === 'shield_broken' && candidate.breaksShield) {
      return true;
    }
    if (cond.kind === 'min_weakness' && candidate.weaknessGain > 0) {
      return true;
    }
    if (cond.kind === 'hp_below_pct') {
      const hpAfter = enemy.hp - candidate.estHpDamage;
      const pctThreshold = cond.value ?? 50;
      if (hpAfter > 0 && hpAfter * 100 < enemy.maxHp * pctThreshold) {
        return true;
      }
    }
    if (cond.kind === 'advantage_hits' && candidate.relation === 'advantage') {
      return true;
    }
  }
  if (
    factors.chanceBp < PACT_ATTEMPT_MIN_BP &&
    candidate.weaknessGain > 0 &&
    factors.chanceBp + candidate.weaknessGain * 800 >= PACT_ATTEMPT_MIN_BP
  ) {
    return true;
  }
  return false;
}

export function chooseBattleInput(
  state: RunState,
  battle: BattleState,
  switchedInBattle: boolean,
  lastStalemateSwitchTurn: number,
  stagnantEnemyHpTurns: number,
): { readonly input: SimInput; readonly didSwitch: boolean; readonly didStalemateSwitch: boolean } {
  const actor = state.party.members[state.party.activeIndex];
  const primaryEnemy = battle.enemies.find((enemy) => enemy.hp > 0);
  if (actor === undefined || primaryEnemy === undefined) {
    return { input: { type: 'use_skill', skillIndex: 0 }, didSwitch: false, didStalemateSwitch: false };
  }

  const hasOpenPartySlot = state.party.members.length < state.party.maxSize;
  const isUnpactedInCodex =
    (state.codex.entries[primaryEnemy.speciesId]?.pactedCount ?? 0) === 0;
  const wantPact = hasOpenPartySlot || isUnpactedInCodex;

  if (
    (wantPact || (battle.turn >= 12 && (primaryEnemy.shield > 0 || stagnantEnemyHpTurns >= 6))) &&
    battle.pactAttempts === 0 &&
    battle.pactFactors.conditionMet &&
    battle.pactFactors.chanceBp >= PACT_ATTEMPT_MIN_BP
  ) {
    return { input: { type: 'attempt_pact' }, didSwitch: false, didStalemateSwitch: false };
  }

  const allCandidates = buildSkillCandidates(state, battle, actor, primaryEnemy);
  const activeCombatCandidates = allCandidates.filter((c) => c.isActiveCombatSkill);
  const candidates =
    activeCombatCandidates.length > 0 ? activeCombatCandidates : allCandidates;

  const canKillNow = candidates.some((c) => c.isLethal);

  // Stalemate breaker: if active unit deals 0 HP damage into regenerating enemy shield for >= 8 turns,
  // OR total enemy HP fails to drop for >= 6 turns (catching heal-regen loops like seal_ink vs seal_ink),
  // swap to a living bench ally that outputs strictly higher damage/HP damage (4-turn cooldown).
  // In non-boss fights stalled past turn 20 (or 12 stagnant HP turns), flee cleanly instead of timing out.
  const bestActiveEstDamage = candidates.reduce((m, c) => Math.max(m, c.estDamage), 0);
  const bestActiveHpDamage = candidates.reduce((m, c) => Math.max(m, c.estHpDamage), 0);
  const isShieldStalemate = primaryEnemy.shield > 0 && bestActiveHpDamage === 0;
  const isHpStagnant = stagnantEnemyHpTurns >= 6;
  if (
    !canKillNow &&
    battle.turn >= 8 &&
    (isShieldStalemate || isHpStagnant)
  ) {
    if (battle.turn - lastStalemateSwitchTurn >= 4) {
      let bestBenchIdx = -1;
      let bestBenchScore = bestActiveEstDamage + (bestActiveHpDamage > 0 ? 1000 : 0);
      for (let i = 0; i < state.party.members.length; i += 1) {
        if (i === state.party.activeIndex) {
          continue;
        }
        const ally = state.party.members[i];
        if (ally === undefined || ally.hp <= 0 || ally.maxHp <= 0) {
          continue;
        }
        const allyCands = buildSkillCandidates(state, battle, ally, primaryEnemy).filter(
          (c) => c.isActiveCombatSkill,
        );
        const allyMaxDmg = allyCands.reduce((m, c) => Math.max(m, c.estDamage), 0);
        const allyMaxHpDmg = allyCands.reduce((m, c) => Math.max(m, c.estHpDamage), 0);
        const benchScore = allyMaxDmg + (allyMaxHpDmg > 0 ? 1000 : 0);
        if (benchScore > bestBenchScore) {
          bestBenchScore = benchScore;
          bestBenchIdx = i;
        }
      }
      if (bestBenchIdx !== -1) {
        return {
          input: { type: 'switch_active', memberIndex: bestBenchIdx },
          didSwitch: true,
          didStalemateSwitch: true,
        };
      }
    }
    if (
      (battle.turn >= 20 || stagnantEnemyHpTurns >= 12) &&
      !battle.isBoss &&
      battle.allowEvade !== false &&
      battle.eliteTrialId === undefined
    ) {
      return { input: { type: 'flee' }, didSwitch: false, didStalemateSwitch: false };
    }
  }

  // Switch out on WuXing disadvantage or critically low HP BEFORE wasting a heal/support turn into lethal counter damage
  if (!switchedInBattle && !canKillNow) {
    const isDisadvantaged =
      getWuXingRelation(actor.element, primaryEnemy.element) === 'disadvantage';
    const isCriticallyLow = actor.maxHp > 0 && actor.hp * 100 < actor.maxHp * 35;
    if (isDisadvantaged || isCriticallyLow) {
      let bestBenchIdx = -1;
      let bestBenchScore = -1;
      for (let i = 0; i < state.party.members.length; i += 1) {
        if (i === state.party.activeIndex) {
          continue;
        }
        const ally = state.party.members[i];
        if (ally === undefined || ally.hp <= 0 || ally.maxHp <= 0) {
          continue;
        }
        const rel = getWuXingRelation(ally.element, primaryEnemy.element);
        if (isDisadvantaged && rel === 'advantage' && ally.hp * 100 >= ally.maxHp * 40) {
          const score = 10000 + ally.hp;
          if (score > bestBenchScore) {
            bestBenchScore = score;
            bestBenchIdx = i;
          }
        } else if (
          isCriticallyLow &&
          rel !== 'disadvantage' &&
          ally.hp * 100 >= ally.maxHp * 50
        ) {
          const score = (rel === 'advantage' ? 5000 : 1000) + ally.hp;
          if (score > bestBenchScore) {
            bestBenchScore = score;
            bestBenchIdx = i;
          }
        }
      }
      if (bestBenchIdx !== -1) {
        return {
          input: { type: 'switch_active', memberIndex: bestBenchIdx },
          didSwitch: true,
          didStalemateSwitch: false,
        };
      }
    }
  }

  // Emergency defensive/support casting when HP is pressured and no immediate kill is available
  if (!canKillNow) {
    const supportCandidates = allCandidates.filter((c) => c.isSupportSkill);
    if (supportCandidates.length > 0) {
      const actorPressured = actor.maxHp > 0 && actor.hp * 100 < actor.maxHp * 65;
      const anyLivingAllyDamaged = state.party.members.some(
        (m) => m.hp > 0 && m.maxHp > 0 && m.hp * 100 < m.maxHp * 75,
      );
      const chosenSupport = supportCandidates.find((c) =>
        c.isHealSkill
          ? (c.isAllyAll ? anyLivingAllyDamaged : actorPressured)
          : actorPressured && actor.shield < 12,
      );
      if (chosenSupport !== undefined) {
        return {
          input: { type: 'use_skill', skillIndex: chosenSupport.skillIndex },
          didSwitch: false,
          didStalemateSwitch: false,
        };
      }
    }
  }

  if (
    wantPact &&
    battle.pactAttempts === 0 &&
    battle.turn <= 3 &&
    actor.hp * 100 >= actor.maxHp * 45 &&
    (!battle.pactFactors.conditionMet ||
      battle.pactFactors.chanceBp < PACT_ATTEMPT_MIN_BP)
  ) {
    let bestSetup: SkillCandidate | null = null;
    let bestSetupScore = Number.NEGATIVE_INFINITY;
    for (const c of candidates) {
      if (!wouldAdvancePactSetup(c, battle, primaryEnemy)) {
        continue;
      }
      const score =
        (c.breaksShield ? 5000 : 0) + c.weaknessGain * 1000 + c.estDamage;
      if (
        score > bestSetupScore ||
        (score === bestSetupScore &&
          bestSetup !== null &&
          c.skillIndex < bestSetup.skillIndex)
      ) {
        bestSetupScore = score;
        bestSetup = c;
      }
    }
    if (bestSetup !== null) {
      return {
        input: { type: 'use_skill', skillIndex: bestSetup.skillIndex },
        didSwitch: false,
        didStalemateSwitch: false,
      };
    }
  }

  let bestLethal: SkillCandidate | null = null;
  for (const c of candidates) {
    if (!c.isLethal) {
      continue;
    }
    if (
      bestLethal === null ||
      c.estDamage > bestLethal.estDamage ||
      (c.estDamage === bestLethal.estDamage && c.skillIndex < bestLethal.skillIndex)
    ) {
      bestLethal = c;
    }
  }
  if (bestLethal !== null) {
    return {
      input: { type: 'use_skill', skillIndex: bestLethal.skillIndex },
      didSwitch: false,
      didStalemateSwitch: false,
    };
  }

  let bestSkill: SkillCandidate | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const c of candidates) {
    const score =
      c.estDamage * 100 + c.weaknessGain * 250 + c.statusSetupScore + (c.breaksShield ? 400 : 0);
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
    input: { type: 'use_skill', skillIndex: bestSkill?.skillIndex ?? 0 },
    didSwitch: false,
    didStalemateSwitch: false,
  };
}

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

function assertValidOptionsObject(options: unknown): void {
  if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) {
    throw new RangeError('Invalid options: expected a non-null plain object or undefined.');
  }
}

function resolveValidatedMaxFloors(maxFloors: number | undefined): number {
  if (maxFloors === undefined) {
    return DEFAULT_MAX_FLOORS;
  }
  if (!Number.isInteger(maxFloors) || maxFloors < 1 || maxFloors > MAX_BENCH_FLOORS) {
    throw new RangeError(
      `Invalid maxFloors: ${safeFormatValue(maxFloors)}. Expected an integer in [1, ${String(MAX_BENCH_FLOORS)}].`,
    );
  }
  return maxFloors;
}

function resolveValidatedMaxSteps(maxSteps: number | undefined): number {
  if (maxSteps === undefined) {
    return DEFAULT_MAX_STEPS;
  }
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_BENCH_STEPS) {
    throw new RangeError(
      `Invalid maxSteps: ${safeFormatValue(maxSteps)}. Expected an integer in [1, ${String(MAX_BENCH_STEPS)}].`,
    );
  }
  return maxSteps;
}

function normalizeValidUint32Seed(seed: number, label = 'seed'): number {
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError(
      `Invalid ${label}: ${safeFormatValue(seed)}. Expected an integer in [0, 4294967295].`,
    );
  }
  return seed === 0 ? 0 : seed;
}

function isValidArrayLength(len: unknown): len is number {
  return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= 0xffffffff;
}

function resolveValidatedStarterSpeciesIds(
  starterSpeciesIds: readonly string[] | undefined,
): readonly string[] {
  if (starterSpeciesIds === undefined) {
    return DEFAULT_STARTER_SPECIES_IDS;
  }
  if (!Array.isArray(starterSpeciesIds)) {
    throw new RangeError('starterSpeciesIds must be an array of 1..3 species IDs.');
  }
  const len = starterSpeciesIds.length;
  if (!isValidArrayLength(len) || len < 1 || len > 3) {
    throw new RangeError(
      `Invalid starterSpeciesIds length: ${safeFormatValue(len)}. Expected 1..3 species IDs.`,
    );
  }
  const validated: string[] = [];
  for (let i = 0; i < len; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(starterSpeciesIds, i)) {
      throw new RangeError(`Unknown starter species ID at index ${String(i)}.`);
    }
    const speciesId = starterSpeciesIds[i];
    if (typeof speciesId !== 'string' || !VALID_SPECIES_IDS.has(speciesId)) {
      throw new RangeError(`Unknown starter species ID "${safeFormatValue(speciesId)}".`);
    }
    validated.push(speciesId);
  }
  return validated;
}

export function simulateLiveRun(
  seed: number,
  options?: LiveRunOptions,
): LiveRunResult {
  assertValidOptionsObject(options);
  const validSeed = normalizeValidUint32Seed(seed);
  const maxFloors = resolveValidatedMaxFloors(options?.maxFloors);
  const maxSteps = resolveValidatedMaxSteps(options?.maxSteps);
  const starterSpeciesIds = resolveValidatedStarterSpeciesIds(options?.starterSpeciesIds);

  let state = createRun(validSeed, {
    starterParty: starterSpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors,
  });

  const recordSteps = options?.recordSteps === true;
  const initialStateHash = recordSteps ? stateHash(state) : undefined;
  const recordedSteps: LiveRecordedStep[] | undefined = recordSteps ? [] : undefined;

  const scratch = createBfsScratch(state.dungeon.width * state.dungeon.height);
  const encounteredSpeciesSet = new Set<string>();

  let currentBattleKey = '';
  let switchedInCurrentBattle = false;
  let lastStalemateSwitchTurn = -100;
  let minEnemyTotalHpSeen = Number.POSITIVE_INFINITY;
  let stagnantEnemyHpTurns = 0;
  let currentExploreFloor = state.floor;
  let floorExploreSteps = 0;

  for (let iter = 0; iter < maxSteps; iter += 1) {
    if (state.phase === 'victory' || state.phase === 'gameover') {
      break;
    }
    if (state.floor !== currentExploreFloor) {
      currentExploreFloor = state.floor;
      floorExploreSteps = 0;
    }

    let nextInput: SimInput;
    if (state.phase === 'battle' && state.battle !== null) {
      const battleKey = `${String(state.floor)}|${state.battle.encounterId}`;
      const enemyTotalHp = state.battle.enemies.reduce((acc, e) => acc + Math.max(0, e.hp), 0);
      if (battleKey !== currentBattleKey) {
        currentBattleKey = battleKey;
        switchedInCurrentBattle = false;
        lastStalemateSwitchTurn = -100;
        minEnemyTotalHpSeen = enemyTotalHp;
        stagnantEnemyHpTurns = 0;
      } else if (enemyTotalHp < minEnemyTotalHpSeen) {
        minEnemyTotalHpSeen = enemyTotalHp;
        stagnantEnemyHpTurns = 0;
      } else {
        stagnantEnemyHpTurns += 1;
      }
      const decision = chooseBattleInput(
        state,
        state.battle,
        switchedInCurrentBattle,
        lastStalemateSwitchTurn,
        stagnantEnemyHpTurns,
      );
      if (decision.didSwitch) {
        switchedInCurrentBattle = true;
      }
      if (decision.didStalemateSwitch) {
        lastStalemateSwitchTurn = state.battle.turn;
      }
      nextInput = decision.input;
    } else if (state.phase === 'explore') {
      currentBattleKey = '';
      switchedInCurrentBattle = false;
      lastStalemateSwitchTurn = -100;
      minEnemyTotalHpSeen = Number.POSITIVE_INFINITY;
      stagnantEnemyHpTurns = 0;
      floorExploreSteps += 1;
      nextInput = chooseExploreInput(state, scratch, floorExploreSteps <= 36);
    } else {
      nextInput = { type: 'choose_reward', optionIndex: 0 };
    }

    const nextState = step(state, nextInput, CONTENT_PACK);
    if (recordedSteps !== undefined) {
      recordedSteps.push({
        frameIndex: recordedSteps.length + 1,
        input: nextInput,
        stateHash: stateHash(nextState),
        phase: nextState.phase,
        floor: nextState.floor,
        tick: nextState.tick,
      });
    }
    for (const ev of nextState.lastEvents) {
      if (ev.type === 'encounter_triggered') {
        encounteredSpeciesSet.add(ev.speciesId);
      }
    }

    if (
      state.phase === 'reward' &&
      nextState.lastEvents.some((ev) => ev.type === 'action_ignored')
    ) {
      state = nextState;
      break;
    }

    state = nextState;
  }

  const cleared = state.phase === 'victory';
  const gameover = state.phase === 'gameover';
  const timedOut = !cleared && !gameover;
  const floorReached = Math.max(state.floor, state.stats.maxFloorReached);
  const deathFloor = gameover ? (state.stats.deathFloor ?? state.floor) : null;
  const encounteredSpeciesIds = [...encounteredSpeciesSet].sort();
  const collectedRelicIds = state.relics.map((relic) => relic.id);

  return {
    seed: state.seed,
    maxFloors,
    cleared,
    gameover,
    timedOut,
    floorReached,
    deathFloor,
    deathCause: gameover ? state.stats.deathCause : null,
    stepsTaken: state.stats.stepsTaken,
    ticksTaken: state.tick,
    battlesWon: state.stats.battlesWon,
    pactsAttempted: state.stats.pactsAttempted,
    pactsSucceeded: state.stats.pactsSucceeded,
    relicsCollected: collectedRelicIds.length,
    encounteredSpeciesIds,
    collectedRelicIds,
    finalStateHash: stateHash(state),
    ...(recordSteps && initialStateHash !== undefined && recordedSteps !== undefined
      ? { initialStateHash, recordedSteps }
      : {}),
  };
}

export function createSeedRange(startSeed: number, count: number): readonly number[] {
  const validStart = normalizeValidUint32Seed(startSeed, 'startSeed');
  if (!Number.isInteger(count) || count < 0 || count > MAX_SEED_RANGE_COUNT) {
    throw new RangeError(
      `Invalid count: ${safeFormatValue(count)}. Expected an integer in [0, ${String(MAX_SEED_RANGE_COUNT)}].`,
    );
  }
  if (count > 0 && validStart > 0xffffffff - (count - 1)) {
    throw new RangeError(
      `Seed range starting at ${String(validStart)} with count ${String(count)} exceeds uint32 bounds (4294967295).`,
    );
  }
  const seeds: number[] = [];
  for (let i = 0; i < count; i += 1) {
    seeds.push(validStart + i);
  }
  return seeds;
}

function safeDiv(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}

export function runLiveEngineBench(
  seeds: readonly number[],
  options?: LiveBenchOptions,
): LiveBenchReport {
  assertValidOptionsObject(options);
  if (!Array.isArray(seeds)) {
    throw new RangeError('seeds must be an array of uint32 integers.');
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
    normalizedSeeds.push(normalizeValidUint32Seed(seeds[i]!, `seeds[${String(i)}]`));
  }
  const maxFloors = resolveValidatedMaxFloors(options?.maxFloors);
  const maxSteps = resolveValidatedMaxSteps(options?.maxSteps);
  const starterSpeciesIds = [...resolveValidatedStarterSpeciesIds(options?.starterSpeciesIds)];

  const runCount = normalizedSeeds.length;
  let clearCount = 0;
  let gameoverCount = 0;
  let timeoutCount = 0;
  let diedInFirst3Count = 0;
  let totalFloorReached = 0;
  let totalStepsTaken = 0;
  let totalTicksTaken = 0;
  let totalBattlesWon = 0;
  let totalPactsAttempted = 0;
  let totalPactsSucceeded = 0;
  let totalRelicsCollected = 0;

  const floorEntered = new Int32Array(maxFloors + 1);
  const floorDeaths = new Int32Array(maxFloors + 1);
  const floorSurvived = new Int32Array(maxFloors + 1);

  const distinctSpeciesSet = new Set<string>();
  const distinctRelicsSet = new Set<string>();
  const runHashEntries: string[] = [];

  for (const seed of normalizedSeeds) {
    const res = simulateLiveRun(seed, {
      maxFloors,
      maxSteps,
      starterSpeciesIds,
    });

    runHashEntries.push(
      `${String(res.seed)}:${res.finalStateHash}:${res.cleared ? 'V' : res.gameover ? 'D' : 'T'}:${String(res.floorReached)}`,
    );

    const cappedFloor = Math.min(maxFloors, res.floorReached);
    for (let f = 1; f <= cappedFloor; f += 1) {
      floorEntered[f] = (floorEntered[f] ?? 0) + 1;
      if (res.cleared || res.floorReached > f) {
        floorSurvived[f] = (floorSurvived[f] ?? 0) + 1;
      }
    }

    if (res.deathFloor !== null && res.deathFloor >= 1 && res.deathFloor <= maxFloors) {
      floorDeaths[res.deathFloor] = (floorDeaths[res.deathFloor] ?? 0) + 1;
    }

    if (res.cleared) {
      clearCount += 1;
    } else if (res.gameover) {
      gameoverCount += 1;
    } else {
      timeoutCount += 1;
    }

    if (res.deathFloor !== null && res.deathFloor <= 3) {
      diedInFirst3Count += 1;
    }

    totalFloorReached += res.floorReached;
    totalStepsTaken += res.stepsTaken;
    totalTicksTaken += res.ticksTaken;
    totalBattlesWon += res.battlesWon;
    totalPactsAttempted += res.pactsAttempted;
    totalPactsSucceeded += res.pactsSucceeded;
    totalRelicsCollected += res.relicsCollected;

    for (const speciesId of res.encounteredSpeciesIds) {
      distinctSpeciesSet.add(speciesId);
    }
    for (const relicId of res.collectedRelicIds) {
      distinctRelicsSet.add(relicId);
    }
  }

  const floorStats: LiveBenchFloorRow[] = [];
  for (let f = 1; f <= maxFloors; f += 1) {
    const enteredRuns = floorEntered[f] ?? 0;
    const deathsOnFloor = floorDeaths[f] ?? 0;
    const survivedRuns = floorSurvived[f] ?? 0;
    floorStats.push({
      floor: f,
      enteredRuns,
      deathsOnFloor,
      floorMortalityRate: safeDiv(deathsOnFloor, enteredRuns),
      cumulativeSurvivalRate: safeDiv(survivedRuns, runCount),
    });
  }

  const clearRate = safeDiv(clearCount, runCount);
  const gameoverRate = safeDiv(gameoverCount, runCount);
  const timeoutRate = safeDiv(timeoutCount, runCount);
  const floor1To3MortalityRate = safeDiv(diedInFirst3Count, runCount);
  const avgFloorReached = safeDiv(totalFloorReached, runCount);
  const avgStepsTaken = safeDiv(totalStepsTaken, runCount);
  const avgTicksTaken = safeDiv(totalTicksTaken, runCount);
  const avgBattlesWon = safeDiv(totalBattlesWon, runCount);
  const avgPactsAttempted = safeDiv(totalPactsAttempted, runCount);
  const avgPactsSucceeded = safeDiv(totalPactsSucceeded, runCount);
  const pactSuccessRate = safeDiv(totalPactsSucceeded, totalPactsAttempted);
  const avgRelicsCollected = safeDiv(totalRelicsCollected, runCount);

  const distinctSpeciesEncountered = [...distinctSpeciesSet].sort();
  const distinctRelicsCollected = [...distinctRelicsSet].sort();

  const floorDigest = floorStats
    .map(
      (row) =>
        `F${String(row.floor)}:${String(row.enteredRuns)}/${String(row.deathsOnFloor)}/${row.cumulativeSurvivalRate.toFixed(6)}`,
    )
    .join(';');

  const reportHash = fnv1aHash(
    [
      `N=${String(runCount)}`,
      `MF=${String(maxFloors)}`,
      `ST=${starterSpeciesIds.join(',')}`,
      `CL=${String(clearCount)}`,
      `GO=${String(gameoverCount)}`,
      `TO=${String(timeoutCount)}`,
      `F3M=${String(diedInFirst3Count)}`,
      `STP=${String(totalStepsTaken)}`,
      `TCK=${String(totalTicksTaken)}`,
      `BW=${String(totalBattlesWon)}`,
      `PA=${String(totalPactsAttempted)}`,
      `PS=${String(totalPactsSucceeded)}`,
      `RC=${String(totalRelicsCollected)}`,
      `SP=${distinctSpeciesEncountered.join(',')}`,
      `RL=${distinctRelicsCollected.join(',')}`,
      `FL=${floorDigest}`,
      `RUNS=${runHashEntries.join(',')}`,
    ].join('|'),
  );

  return {
    runCount,
    maxFloors,
    starterSpeciesIds,
    clearCount,
    gameoverCount,
    timeoutCount,
    clearRate,
    gameoverRate,
    timeoutRate,
    floor1To3MortalityRate,
    avgFloorReached,
    avgStepsTaken,
    avgTicksTaken,
    avgBattlesWon,
    avgPactsAttempted,
    avgPactsSucceeded,
    pactSuccessRate,
    avgRelicsCollected,
    distinctSpeciesEncounteredCount: distinctSpeciesEncountered.length,
    distinctSpeciesEncountered,
    distinctRelicsCollectedCount: distinctRelicsCollected.length,
    distinctRelicsCollected,
    floorStats,
    reportHash,
  };
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

export function formatLiveBenchMarkdown(report: LiveBenchReport): string {
  const lines: string[] = [];
  lines.push(
    `# Nightcodex Live Engine Benchmark Report (N=${String(report.runCount)}, MaxFloors=${String(report.maxFloors)})`,
  );
  lines.push('');
  lines.push(`- **Report Hash (FNV-1a)**: \`${report.reportHash}\``);
  lines.push(`- **Starter Party**: ${report.starterSpeciesIds.map((id) => `\`${id}\``).join(', ')}`);
  lines.push(
    `- **Clear Rate**: ${pct(report.clearRate)} (${String(report.clearCount)}/${String(report.runCount)})`,
  );
  lines.push(
    `- **Game Over Rate**: ${pct(report.gameoverRate)} (${String(report.gameoverCount)}/${String(report.runCount)})`,
  );
  lines.push(
    `- **Timeouts**: ${String(report.timeoutCount)} (${pct(report.timeoutRate)})`,
  );
  lines.push(`- **Floor 1–3 Mortality Rate**: ${pct(report.floor1To3MortalityRate)}`);
  lines.push(`- **Avg Floor Reached**: ${report.avgFloorReached.toFixed(2)}`);
  lines.push(
    `- **Avg Steps / Ticks**: ${report.avgStepsTaken.toFixed(1)} steps (${report.avgTicksTaken.toFixed(1)} ticks)`,
  );
  lines.push(`- **Avg Battles Won**: ${report.avgBattlesWon.toFixed(2)}`);
  lines.push(
    `- **Avg Pacts Attempted / Succeeded**: ${report.avgPactsAttempted.toFixed(2)} / ${report.avgPactsSucceeded.toFixed(2)} (Success: ${pct(report.pactSuccessRate)})`,
  );
  lines.push(`- **Avg Relics Collected**: ${report.avgRelicsCollected.toFixed(2)}`);
  lines.push(
    `- **Distinct Species Encountered**: ${String(report.distinctSpeciesEncounteredCount)} / ${String(CONTENT_PACK.species.length)}`,
  );
  lines.push(
    `- **Distinct Relics Collected**: ${String(report.distinctRelicsCollectedCount)} / ${String(CONTENT_PACK.relics.length)}`,
  );
  lines.push('');
  lines.push('## Per-Floor Progression & Mortality');
  lines.push('| Floor | Entered | Deaths | Floor Mortality% | Cumulative Survival% |');
  lines.push('|---:|---:|---:|---:|---:|');
  for (const row of report.floorStats) {
    lines.push(
      `| Floor ${String(row.floor)} | ${String(row.enteredRuns)} | ${String(row.deathsOnFloor)} | ${pct(row.floorMortalityRate)} | ${pct(row.cumulativeSurvivalRate)} |`,
    );
  }

  return lines.join('\n');
}

const STRICT_INT_RE = /^-?\d+$/;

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

export type LiveBenchCliParseResult =
  | { readonly kind: 'help' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'run';
      readonly jsonOutput: boolean;
      readonly runs: number;
      readonly startSeed: number;
      readonly maxFloors: number;
      readonly maxSteps: number;
      readonly starterSpeciesIds?: readonly string[];
    };

const KNOWN_EXACT_LIVE_BENCH_FLAGS = new Set<string>(['--json', '--help', '-h']);
const KNOWN_PREFIX_LIVE_BENCH_FLAGS = [
  '--runs=',
  '--seed=',
  '--max-floors=',
  '--max-steps=',
  '--starters=',
] as const;

function snapshotValidLiveBenchCliArgs(args: unknown): readonly string[] {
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

export function findUnknownLiveBenchFlags(args: readonly string[]): readonly string[] {
  const safeArgs = snapshotValidLiveBenchCliArgs(args);
  const unknown: string[] = [];
  for (const arg of safeArgs) {
    if (KNOWN_EXACT_LIVE_BENCH_FLAGS.has(arg)) {
      continue;
    }
    if (KNOWN_PREFIX_LIVE_BENCH_FLAGS.some((prefix) => arg.startsWith(prefix))) {
      continue;
    }
    unknown.push(arg);
  }
  return unknown;
}

export function parseLiveBenchCliArgs(args: readonly string[]): LiveBenchCliParseResult {
  const safeArgs = snapshotValidLiveBenchCliArgs(args);
  if (safeArgs.includes('--help') || safeArgs.includes('-h')) {
    return { kind: 'help' };
  }

  const unknownFlags = findUnknownLiveBenchFlags(safeArgs);
  if (unknownFlags.length > 0) {
    return { kind: 'error', message: `Unknown flag(s): ${unknownFlags.join(', ')}` };
  }

  let jsonOutput = false;
  let runs = 200;
  let startSeed = 10001;
  let maxFloors = DEFAULT_MAX_FLOORS;
  let maxSteps = DEFAULT_MAX_STEPS;
  let starterSpeciesIds: readonly string[] | undefined;

  for (const arg of safeArgs) {
    if (arg === '--json') {
      jsonOutput = true;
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
      if (parsed < 0 || parsed > 0xffffffff) {
        return {
          kind: 'error',
          message: `Invalid value for --seed: ${String(parsed)}. Expected an integer in [0, 4294967295].`,
        };
      }
      startSeed = parsed;
      continue;
    }
    if (arg.startsWith('--max-floors=')) {
      const parsed = parseStrictSafeInt(arg.slice('--max-floors='.length), '--max-floors');
      if (typeof parsed === 'string') {
        return { kind: 'error', message: parsed };
      }
      if (parsed < 1 || parsed > MAX_BENCH_FLOORS) {
        return {
          kind: 'error',
          message: `Invalid value for --max-floors: ${String(parsed)}. Expected an integer in [1, ${String(MAX_BENCH_FLOORS)}].`,
        };
      }
      maxFloors = parsed;
      continue;
    }
    if (arg.startsWith('--max-steps=')) {
      const parsed = parseStrictSafeInt(arg.slice('--max-steps='.length), '--max-steps');
      if (typeof parsed === 'string') {
        return { kind: 'error', message: parsed };
      }
      if (parsed < 1 || parsed > MAX_BENCH_STEPS) {
        return {
          kind: 'error',
          message: `Invalid value for --max-steps: ${String(parsed)}. Expected an integer in [1, ${String(MAX_BENCH_STEPS)}].`,
        };
      }
      maxSteps = parsed;
      continue;
    }
    if (arg.startsWith('--starters=')) {
      const raw = arg.slice('--starters='.length);
      if (raw.length === 0) {
        return { kind: 'error', message: 'Invalid value for --starters: expected 1..3 species IDs.' };
      }
      const parts = raw.split(',');
      const ids: string[] = [];
      for (const part of parts) {
        const trimmed = part.trim();
        if (trimmed.length === 0) {
          return {
            kind: 'error',
            message: `Invalid value for --starters: "${raw}" contains an empty species ID.`,
          };
        }
        if (!VALID_SPECIES_IDS.has(trimmed)) {
          return {
            kind: 'error',
            message: `Unknown starter species ID "${trimmed}" in --starters.`,
          };
        }
        ids.push(trimmed);
      }
      if (ids.length < 1 || ids.length > 3) {
        return {
          kind: 'error',
          message: `Invalid --starters count (${String(ids.length)}): expected 1..3 species IDs.`,
        };
      }
      starterSpeciesIds = ids;
    }
  }

  if (startSeed > 0xffffffff - (runs - 1)) {
    return {
      kind: 'error',
      message: `Seed range starting at ${String(startSeed)} with count ${String(runs)} exceeds uint32 bounds (4294967295).`,
    };
  }

  return {
    kind: 'run',
    jsonOutput,
    runs,
    startSeed,
    maxFloors,
    maxSteps,
    ...(starterSpeciesIds !== undefined ? { starterSpeciesIds } : {}),
  };
}

export function formatLiveBenchHelp(): string {
  return [
    'Nightcodex 真实引擎无头压测工具 (live-sim-bench.ts)',
    '',
    '用法:',
    '  node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts [选项]',
    '',
    '选项:',
    '  --runs=<N>           运行局数（默认 200；2000 局全样本约 7.5s）',
    '  --seed=<N>           起始随机种子（默认 10001，依次生成 seed..seed+N-1）',
    '  --max-floors=<N>     最大地牢层数（默认 5）',
    '  --max-steps=<N>      单局最大步数熔断阈值（默认 1200）',
    '  --starters=<a,b,c>   自定义 1~3 只首发夜兽 ID（默认 echo_eave,corrode_moss,ember_candle）',
    '  --json               输出机器可读 JSON（不含耗时尾巴，便于脚本比对 reportHash）',
    '  -h, --help           显示此帮助信息（传入未知或非法参数返回退出码 2）',
    '',
    '常用一键复现命令:',
    '  node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=200',
    '  node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=2000',
    '  node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=200 --starters=corrode_moss,seal_script,echo_chime',
    '',
  ].join('\n');
}

function runCli(): void {
  const parsed = parseLiveBenchCliArgs(process.argv.slice(2));
  if (parsed.kind === 'help') {
    console.log(formatLiveBenchHelp());
    return;
  }
  if (parsed.kind === 'error') {
    console.error(parsed.message);
    console.error('Run with --help to see supported options.');
    process.exitCode = 2;
    return;
  }

  const seeds = createSeedRange(parsed.startSeed, parsed.runs);
  const startedAtMs = performance.now();
  const report = runLiveEngineBench(seeds, {
    maxFloors: parsed.maxFloors,
    maxSteps: parsed.maxSteps,
    ...(parsed.starterSpeciesIds !== undefined
      ? { starterSpeciesIds: parsed.starterSpeciesIds }
      : {}),
  });
  const elapsedMs = performance.now() - startedAtMs;

  if (parsed.jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(formatLiveBenchMarkdown(report));
  console.log('');
  console.log(`Elapsed: ${elapsedMs.toFixed(1)} ms (${(elapsedMs / parsed.runs).toFixed(2)} ms/run)`);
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
