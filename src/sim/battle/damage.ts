import type { BattleRow, Clan, Element, WuXingRelation } from '../types';
import {
  resolveWuXingRelation,
  rowDamageWeightBp,
  wuxingMultiplierBp,
} from './wuxing';

export const BP_UNIT = 10000;
export const DEF_TENTHS_SCALE = 10;
/**
 * Exact pure-integer equivalent of hyperbolic defense factor `100 / (100 + effDef * 2.5)`:
 * multiplying numerator and denominator by 4 with `effDef10 = effDef * 10` yields `400 / (400 + effDef10)`.
 */
export const DEF_FACTOR_NUMERATOR = 400;
export const MAX_ATK_COEFF_BP = 6500;
export const ATK_COEFF_BASE_POWER_DIVISOR = 16;
export const CORRODE_SHRED_TENTHS_PER_STACK = 15;
export const CORRODE_MAX_SHRED_TENTHS_NUMERATOR = 6;
export const MIN_EFFECTIVE_DEF_TENTHS = 10;
export const VULNERABLE_BP_PER_STACK = 1200;
export const MAX_VULNERABLE_BP = 4800;
export const WEAKNESS_BP_PER_STACK = 700;
export const MAX_WEAKNESS_BP = 3500;
export const EMBER_MISSING_HP_MAX_BP = 2500;
export const EMBER_STACK_BP = 600;
export const MAX_EMBER_DAMAGE_STACKS = 5;
export const ENEMY_ALL_BACK_ROW_BP = 8500;

const MAX_SAFE_STAT = 1000000;
const MAX_SAFE_BP = 100000;
// 90_000_000_000 * 100_000 = 9e15 < Number.MAX_SAFE_INTEGER (9_007_199_254_740_991)
const MAX_SCALED_BP = 90000000000;

export interface DamageCalculation {
  readonly relation: WuXingRelation;
  readonly totalDamage: number;
}

export interface IntegerDamageParams {
  readonly attackerAtk: number;
  readonly skillPower: number;
  readonly basePower?: number;
  readonly powerScaleBp?: number;
  readonly attackElement: Element;
  readonly defenderDef: number;
  readonly defenderElement: Element;
  readonly defenderRow: BattleRow;
  readonly rowWeightBp?: number;
  readonly defenderCorrodeStacks?: number;
  readonly defenderVulnerableStacks?: number;
  readonly attackerWeaknessStacks?: number;
  readonly attackerClan?: Clan;
  readonly skillClan?: Clan;
  readonly attackerHp?: number;
  readonly attackerMaxHp?: number;
  readonly attackerEmberStacks?: number;
  readonly offenseBp?: number;
  readonly defenseBp?: number;
}

function safeProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

function clampNonNegInt(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > max ? max : floored;
}

function scaleByBp(scaled: number, bp: number): number {
  const safeScaled = scaled > MAX_SCALED_BP ? MAX_SCALED_BP : scaled < 0 ? 0 : scaled;
  const product = Math.floor((safeScaled * bp) / BP_UNIT);
  return product > MAX_SCALED_BP ? MAX_SCALED_BP : product;
}

/**
 * Computes effective defense scaled by 10 (`effDef10`), applying integer `corrode` DEF shred:
 * `min(rawDef * 6, corrodeStacks * 15)`, floored at `10` (1.0 DEF).
 */
export function effectiveDefTenths(rawDef: number, corrodeStacks = 0): number {
  const safeDef = clampNonNegInt(rawDef, MAX_SAFE_STAT);
  const safeCorrode = clampNonNegInt(corrodeStacks, MAX_SAFE_STAT);
  const def10 = safeDef * DEF_TENTHS_SCALE;
  const shred10 = Math.min(
    safeDef * CORRODE_MAX_SHRED_TENTHS_NUMERATOR,
    safeCorrode * CORRODE_SHRED_TENTHS_PER_STACK,
  );
  return Math.max(MIN_EFFECTIVE_DEF_TENTHS, def10 - shred10);
}

/**
 * Half-up rounded integer display DEF derived purely from integer `effectiveDefTenths`.
 */
export function effectiveDefInt(rawDef: number, corrodeStacks = 0): number {
  return Math.floor((effectiveDefTenths(rawDef, corrodeStacks) + 5) / DEF_TENTHS_SCALE);
}

/**
 * Pure-integer bp raw skill damage:
 * `basePower * powerScaleBp + attackerAtk * min(6500, floor(basePower * 6500 / 16))`
 */
export function computeIntegerRawSkillDamageBp(
  attackerAtk: number,
  basePower: number,
  powerScaleBp = BP_UNIT,
): number {
  const safeAtk = clampNonNegInt(attackerAtk, MAX_SAFE_STAT);
  const safePower = clampNonNegInt(basePower, MAX_SAFE_STAT);
  const flooredScale = clampNonNegInt(powerScaleBp, MAX_SAFE_BP);
  const safeScaleBp = flooredScale > 0 ? flooredScale : BP_UNIT;
  const atkCoeffBp =
    safePower >= ATK_COEFF_BASE_POWER_DIVISOR
      ? MAX_ATK_COEFF_BP
      : Math.floor((safePower * MAX_ATK_COEFF_BP) / ATK_COEFF_BASE_POWER_DIVISOR);
  const raw = safePower * safeScaleBp + safeAtk * atkCoeffBp;
  return raw > MAX_SCALED_BP ? MAX_SCALED_BP : raw;
}

/**
 * Canonical pure-integer (zero-float) Nightcodex combat damage formula.
 * Uses hyperbolic integer `defFactor = 400 / (400 + effDef10)` and sequential integer bp scaling,
 * finishing with half-up integer rounding (`Math.max(1, Math.floor((scaled + 5000) / 10000))`).
 */
export function computeIntegerSkillDamage(params: IntegerDamageParams): DamageCalculation {
  if (params == null || typeof params !== 'object') {
    return { relation: 'neutral', totalDamage: 1 };
  }
  let stage = 0;
  let rawAttackerAtk: unknown;
  let rawBasePower: unknown;
  let rawPowerScaleBp: unknown;
  let rawSkillPower: unknown;
  let rawDefenderDef: unknown;
  let rawDefenderCorrode: unknown;
  let attackElement: unknown;
  let defenderElement: unknown;
  let rawRowWeightBp: unknown;
  let rawDefenderRow: unknown;
  let rawDefenderVuln: unknown;
  let rawAttackerWeak: unknown;
  let rawAttackerClan: unknown;
  let rawSkillClan: unknown;
  let rawAttackerMaxHp: unknown;
  let rawAttackerHp: unknown;
  let rawAttackerEmber: unknown;
  let rawOffenseBp: unknown;
  let rawDefenseBp: unknown;
  try {
    if (Array.isArray(params)) {
      return { relation: 'neutral', totalDamage: 1 };
    }
    stage = 1;
    rawAttackerAtk = params.attackerAtk;
    stage = 2;
    rawBasePower = params.basePower;
    if (typeof rawBasePower === 'number' && Number.isFinite(rawBasePower) && rawBasePower >= 1) {
      stage = 3;
      rawPowerScaleBp = params.powerScaleBp;
    } else {
      stage = 4;
      rawSkillPower = params.skillPower;
    }
    stage = 5;
    rawDefenderDef = params.defenderDef;
    stage = 6;
    rawDefenderCorrode = params.defenderCorrodeStacks;
    stage = 7;
    attackElement = params.attackElement;
    stage = 8;
    defenderElement = params.defenderElement;
    stage = 9;
    rawRowWeightBp = params.rowWeightBp;
    if (
      !(
        typeof rawRowWeightBp === 'number' &&
        Number.isFinite(rawRowWeightBp) &&
        rawRowWeightBp >= 1
      )
    ) {
      stage = 10;
      rawDefenderRow = params.defenderRow;
    }
    stage = 11;
    rawDefenderVuln = params.defenderVulnerableStacks;
    stage = 12;
    rawAttackerWeak = params.attackerWeaknessStacks;
    stage = 13;
    rawAttackerClan = params.attackerClan;
    if (rawAttackerClan !== 'ember') {
      stage = 14;
      rawSkillClan = params.skillClan;
    }
    if (rawAttackerClan === 'ember' || rawSkillClan === 'ember') {
      stage = 15;
      rawAttackerMaxHp = params.attackerMaxHp;
      stage = 16;
      rawAttackerHp = params.attackerHp;
      stage = 17;
      rawAttackerEmber = params.attackerEmberStacks;
    }
    stage = 18;
    rawOffenseBp = params.offenseBp;
    stage = 19;
    rawDefenseBp = params.defenseBp;
  } catch {
    if (stage === 0) {
      return { relation: 'neutral', totalDamage: 1 };
    }
    const rec = params as unknown as Record<string, unknown>;
    if (stage < 2) {
      rawBasePower = safeProp(rec, 'basePower');
    }
    if (typeof rawBasePower === 'number' && Number.isFinite(rawBasePower) && rawBasePower >= 1) {
      if (stage < 3) {
        rawPowerScaleBp = safeProp(rec, 'powerScaleBp');
      }
    } else if (stage < 4) {
      rawSkillPower = safeProp(rec, 'skillPower');
    }
    if (stage < 5) {
      rawDefenderDef = safeProp(rec, 'defenderDef');
    }
    if (stage < 6) {
      rawDefenderCorrode = safeProp(rec, 'defenderCorrodeStacks');
    }
    if (stage < 7) {
      attackElement = safeProp(rec, 'attackElement');
    }
    if (stage < 8) {
      defenderElement = safeProp(rec, 'defenderElement');
    }
    if (stage < 9) {
      rawRowWeightBp = safeProp(rec, 'rowWeightBp');
    }
    if (
      !(
        typeof rawRowWeightBp === 'number' &&
        Number.isFinite(rawRowWeightBp) &&
        rawRowWeightBp >= 1
      ) &&
      stage < 10
    ) {
      rawDefenderRow = safeProp(rec, 'defenderRow');
    }
    if (stage < 11) {
      rawDefenderVuln = safeProp(rec, 'defenderVulnerableStacks');
    }
    if (stage < 12) {
      rawAttackerWeak = safeProp(rec, 'attackerWeaknessStacks');
    }
    if (stage < 13) {
      rawAttackerClan = safeProp(rec, 'attackerClan');
    }
    if (rawAttackerClan !== 'ember' && stage < 14) {
      rawSkillClan = safeProp(rec, 'skillClan');
    }
    if (rawAttackerClan === 'ember' || rawSkillClan === 'ember') {
      if (stage < 15) {
        rawAttackerMaxHp = safeProp(rec, 'attackerMaxHp');
      }
      if (stage < 16) {
        rawAttackerHp = safeProp(rec, 'attackerHp');
      }
      if (stage < 17) {
        rawAttackerEmber = safeProp(rec, 'attackerEmberStacks');
      }
    }
    if (stage < 18) {
      rawOffenseBp = safeProp(rec, 'offenseBp');
    }
    if (stage < 19) {
      rawDefenseBp = safeProp(rec, 'defenseBp');
    }
  }

  const safeAtk = clampNonNegInt(rawAttackerAtk, MAX_SAFE_STAT);
  const safeBasePower = clampNonNegInt(rawBasePower, MAX_SAFE_STAT);
  const rawSkillBp =
    safeBasePower > 0
      ? computeIntegerRawSkillDamageBp(
          safeAtk,
          safeBasePower,
          (rawPowerScaleBp as number | undefined) ?? BP_UNIT,
        )
      : Math.min(
          MAX_SCALED_BP,
          Math.max(
            1,
            Math.floor(
              (safeAtk * Math.max(1, clampNonNegInt(rawSkillPower, MAX_SAFE_BP))) / 100,
            ),
          ) * BP_UNIT,
        );

  const effDef10 = effectiveDefTenths(
    rawDefenderDef as number,
    (rawDefenderCorrode as number | undefined) ?? 0,
  );
  let scaled = Math.floor(
    (rawSkillBp * DEF_FACTOR_NUMERATOR) / (DEF_FACTOR_NUMERATOR + effDef10),
  );

  const relation = resolveWuXingRelation(attackElement as Element, defenderElement as Element);
  const wuxingBp = wuxingMultiplierBp(relation);
  const explicitRowBp = clampNonNegInt(rawRowWeightBp, MAX_SAFE_BP);
  const rowBp =
    explicitRowBp > 0 ? explicitRowBp : rowDamageWeightBp(rawDefenderRow as BattleRow);

  scaled = scaleByBp(scaled, wuxingBp);
  scaled = scaleByBp(scaled, rowBp);

  const vulnStacks = clampNonNegInt(rawDefenderVuln, MAX_SAFE_STAT);
  if (vulnStacks > 0) {
    const vulnBp = BP_UNIT + Math.min(MAX_VULNERABLE_BP, vulnStacks * VULNERABLE_BP_PER_STACK);
    scaled = scaleByBp(scaled, vulnBp);
  }

  const weakStacks = clampNonNegInt(rawAttackerWeak, MAX_SAFE_STAT);
  if (weakStacks > 0) {
    const weakBp = BP_UNIT - Math.min(MAX_WEAKNESS_BP, weakStacks * WEAKNESS_BP_PER_STACK);
    scaled = scaleByBp(scaled, weakBp);
  }

  if (rawAttackerClan === 'ember' || rawSkillClan === 'ember') {
    const maxHp = clampNonNegInt(rawAttackerMaxHp, MAX_SAFE_STAT);
    const hp =
      typeof rawAttackerHp === 'number' && Number.isFinite(rawAttackerHp)
        ? Math.max(0, Math.min(maxHp, Math.floor(rawAttackerHp)))
        : maxHp;
    const missingHpBp = maxHp > 0 ? Math.floor(((maxHp - hp) * BP_UNIT) / maxHp) : 0;
    const emberStacks = Math.min(
      MAX_EMBER_DAMAGE_STACKS,
      clampNonNegInt(rawAttackerEmber, MAX_EMBER_DAMAGE_STACKS),
    );
    const emberBp =
      BP_UNIT +
      Math.floor((missingHpBp * EMBER_MISSING_HP_MAX_BP) / BP_UNIT) +
      emberStacks * EMBER_STACK_BP;
    if (emberBp !== BP_UNIT) {
      scaled = scaleByBp(scaled, emberBp);
    }
  }

  const offenseBp = clampNonNegInt(rawOffenseBp, MAX_SAFE_BP);
  if (offenseBp > 0 && offenseBp !== BP_UNIT) {
    scaled = scaleByBp(scaled, offenseBp);
  }
  const defenseBp = clampNonNegInt(rawDefenseBp, MAX_SAFE_BP);
  if (defenseBp > 0 && defenseBp !== BP_UNIT) {
    scaled = scaleByBp(scaled, defenseBp);
  }

  const totalDamage = Math.max(1, Math.floor((scaled + 5000) / BP_UNIT));
  return { relation, totalDamage };
}
