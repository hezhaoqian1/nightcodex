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

const ADVANTAGE_TARGET: Readonly<Record<Element, Element>> = Object.assign(
  Object.create(null) as Record<Element, Element>,
  {
    metal: 'wood',
    wood: 'earth',
    earth: 'water',
    water: 'fire',
    fire: 'metal',
  },
);

export function resolveWuXingRelation(
  attackElement: Element,
  defenderElement: Element,
): WuXingRelation {
  if (!isValidWuXingElement(attackElement) || !isValidWuXingElement(defenderElement)) {
    return 'neutral';
  }
  if (ADVANTAGE_TARGET[attackElement] === defenderElement) {
    return 'advantage';
  }
  if (ADVANTAGE_TARGET[defenderElement] === attackElement) {
    return 'disadvantage';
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
