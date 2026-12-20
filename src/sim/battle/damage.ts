import type { BattleRow, Clan, Element, WuXingRelation } from '../types';
import {
  isValidWuXingElement,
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

function isReadableRecord(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(value)) {
      return false;
    }
    Object.getPrototypeOf(value);
    return true;
  } catch {
    return false;
  }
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
  if (!isReadableRecord(params)) {
    return { relation: 'neutral', totalDamage: 1 };
  }
  const safeAtk = clampNonNegInt(safeProp(params, 'attackerAtk'), MAX_SAFE_STAT);
  const safeBasePower = clampNonNegInt(safeProp(params, 'basePower'), MAX_SAFE_STAT);
  const rawSkillBp =
    safeBasePower > 0
      ? computeIntegerRawSkillDamageBp(
          safeAtk,
          safeBasePower,
          (safeProp(params, 'powerScaleBp') as number | undefined) ?? BP_UNIT,
        )
      : Math.min(
          MAX_SCALED_BP,
          Math.max(
            1,
            Math.floor(
              (safeAtk * Math.max(1, clampNonNegInt(safeProp(params, 'skillPower'), MAX_SAFE_BP))) /
                100,
            ),
          ) * BP_UNIT,
        );

  const effDef10 = effectiveDefTenths(
    safeProp(params, 'defenderDef') as number,
    (safeProp(params, 'defenderCorrodeStacks') as number | undefined) ?? 0,
  );
  let scaled = Math.floor(
    (rawSkillBp * DEF_FACTOR_NUMERATOR) / (DEF_FACTOR_NUMERATOR + effDef10),
  );

  const attackElement: unknown = safeProp(params, 'attackElement');
  const defenderElement: unknown = safeProp(params, 'defenderElement');
  const relation: WuXingRelation =
    isValidWuXingElement(attackElement) && isValidWuXingElement(defenderElement)
      ? resolveWuXingRelation(attackElement, defenderElement)
      : 'neutral';
  const wuxingBp = wuxingMultiplierBp(relation);
  const explicitRowBp = clampNonNegInt(safeProp(params, 'rowWeightBp'), MAX_SAFE_BP);
  const rowBp =
    explicitRowBp > 0
      ? explicitRowBp
      : rowDamageWeightBp(safeProp(params, 'defenderRow') as BattleRow);

  scaled = scaleByBp(scaled, wuxingBp);
  scaled = scaleByBp(scaled, rowBp);

  const vulnStacks = clampNonNegInt(safeProp(params, 'defenderVulnerableStacks'), MAX_SAFE_STAT);
  if (vulnStacks > 0) {
    const vulnBp = BP_UNIT + Math.min(MAX_VULNERABLE_BP, vulnStacks * VULNERABLE_BP_PER_STACK);
    scaled = scaleByBp(scaled, vulnBp);
  }

  const weakStacks = clampNonNegInt(safeProp(params, 'attackerWeaknessStacks'), MAX_SAFE_STAT);
  if (weakStacks > 0) {
    const weakBp = BP_UNIT - Math.min(MAX_WEAKNESS_BP, weakStacks * WEAKNESS_BP_PER_STACK);
    scaled = scaleByBp(scaled, weakBp);
  }

  if (safeProp(params, 'attackerClan') === 'ember' || safeProp(params, 'skillClan') === 'ember') {
    const maxHp = clampNonNegInt(safeProp(params, 'attackerMaxHp'), MAX_SAFE_STAT);
    const rawAttackerHp: unknown = safeProp(params, 'attackerHp');
    const hp =
      typeof rawAttackerHp === 'number' && Number.isFinite(rawAttackerHp)
        ? Math.max(0, Math.min(maxHp, Math.floor(rawAttackerHp)))
        : maxHp;
    const missingHpBp = maxHp > 0 ? Math.floor(((maxHp - hp) * BP_UNIT) / maxHp) : 0;
    const emberStacks = Math.min(
      MAX_EMBER_DAMAGE_STACKS,
      clampNonNegInt(safeProp(params, 'attackerEmberStacks'), MAX_EMBER_DAMAGE_STACKS),
    );
    const emberBp =
      BP_UNIT +
      Math.floor((missingHpBp * EMBER_MISSING_HP_MAX_BP) / BP_UNIT) +
      emberStacks * EMBER_STACK_BP;
    if (emberBp !== BP_UNIT) {
      scaled = scaleByBp(scaled, emberBp);
    }
  }

  const offenseBp = clampNonNegInt(safeProp(params, 'offenseBp'), MAX_SAFE_BP);
  if (offenseBp > 0 && offenseBp !== BP_UNIT) {
    scaled = scaleByBp(scaled, offenseBp);
  }
  const defenseBp = clampNonNegInt(safeProp(params, 'defenseBp'), MAX_SAFE_BP);
  if (defenseBp > 0 && defenseBp !== BP_UNIT) {
    scaled = scaleByBp(scaled, defenseBp);
  }

  const totalDamage = Math.max(1, Math.floor((scaled + 5000) / BP_UNIT));
  return { relation, totalDamage };
}
