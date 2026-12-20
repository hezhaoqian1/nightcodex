import type { BattleRow, Element, WuXingRelation } from '../types';

export const WUXING_ADVANTAGE_BP = 13500;
export const WUXING_NEUTRAL_BP = 10000;
export const WUXING_DISADVANTAGE_BP = 7500;

export const FRONT_ROW_DAMAGE_BP = 10000;
export const BACK_ROW_DAMAGE_BP = 6000;

export function isValidWuXingElement(value: unknown): value is Element {
  return (
    value === 'metal' ||
    value === 'wood' ||
    value === 'water' ||
    value === 'fire' ||
    value === 'earth'
  );
}

export function resolveWuXingRelation(
  attackElement: Element,
  defenderElement: Element,
): WuXingRelation {
  if (attackElement === 'metal') {
    return defenderElement === 'wood'
      ? 'advantage'
      : defenderElement === 'fire'
        ? 'disadvantage'
        : 'neutral';
  }
  if (attackElement === 'wood') {
    return defenderElement === 'earth'
      ? 'advantage'
      : defenderElement === 'metal'
        ? 'disadvantage'
        : 'neutral';
  }
  if (attackElement === 'earth') {
    return defenderElement === 'water'
      ? 'advantage'
      : defenderElement === 'wood'
        ? 'disadvantage'
        : 'neutral';
  }
  if (attackElement === 'water') {
    return defenderElement === 'fire'
      ? 'advantage'
      : defenderElement === 'earth'
        ? 'disadvantage'
        : 'neutral';
  }
  if (attackElement === 'fire') {
    return defenderElement === 'metal'
      ? 'advantage'
      : defenderElement === 'water'
        ? 'disadvantage'
        : 'neutral';
  }
  return 'neutral';
}

export function wuxingMultiplierBp(relation: WuXingRelation): number {
  if (relation === 'advantage') {
    return WUXING_ADVANTAGE_BP;
  }
  if (relation === 'disadvantage') {
    return WUXING_DISADVANTAGE_BP;
  }
  return WUXING_NEUTRAL_BP;
}

export function rowDamageWeightBp(row: BattleRow): number {
  return row === 'front' ? FRONT_ROW_DAMAGE_BP : BACK_ROW_DAMAGE_BP;
}
