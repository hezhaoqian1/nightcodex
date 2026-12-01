import type { BattleRow, Element } from '../types';
import type { BossArchetypeId, BossInterruptKind } from './types';

export interface BossPhaseChargeSpec {
  readonly ultimateId: string;
  readonly element: Element;
  readonly targetRow: BattleRow | 'all';
  readonly basePower: number;
  readonly pierceShield: boolean;
  readonly chargeTurns: number;
  readonly chargeShieldGain: number;
  readonly chargeCadenceTurns: number;
  readonly firstChargeTurn?: number;
  readonly interruptKinds: readonly BossInterruptKind[];
  readonly interruptMinWeakness?: number;
  readonly backlashDamageBp: number;
  readonly backlashWeakness: number;
  readonly backlashVulnerable: number;
  readonly applyCorrode?: number;
  readonly applySeal?: number;
  readonly applyWeakness?: number;
  readonly applyVulnerable?: number;
  readonly applySelfEmber?: number;
}

export interface BossSummonSpec {
  readonly speciesId: string;
  readonly scaleRatioBp: number;
  readonly fallbackAllShield: number;
}

export interface BossPhaseTransitionSpec {
  readonly phase: 2 | 3;
  readonly shieldGain: number;
  readonly spdDelta: number;
  readonly cleanseDebuffs: boolean;
  readonly summon?: BossSummonSpec;
}

export interface BossArchetypeSpec {
  readonly archetypeId: BossArchetypeId;
  readonly floor: number;
  readonly minFloor?: number;
  readonly leadSpeciesIds: readonly string[];
  readonly encounterIds: readonly string[];
  readonly maxPhases: 2 | 3;
  readonly phaseThresholdsBp: readonly number[];
  readonly phaseCharges: Readonly<Partial<Record<1 | 2 | 3, BossPhaseChargeSpec>>>;
  readonly phaseTransitions: readonly BossPhaseTransitionSpec[];
}

const F3_ABYSS_SPEC: BossArchetypeSpec = {
  archetypeId: 'f3_abyss',
  floor: 3,
  leadSpeciesIds: ['corrode_abyss'],
  encounterIds: ['enc_f3_boss_abyss'],
  maxPhases: 2,
  phaseThresholdsBp: [5000],
  phaseCharges: {
    1: {
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow: 'all',
      basePower: 44,
      pierceShield: false,
      chargeTurns: 1,
      chargeShieldGain: 24,
      chargeCadenceTurns: 3,
      firstChargeTurn: 1,
      interruptKinds: ['shield_break'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 1,
      applyCorrode: 2,
      applyWeakness: 1,
    },
    2: {
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow: 'all',
      basePower: 48,
      pierceShield: false,
      chargeTurns: 1,
      chargeShieldGain: 26,
      chargeCadenceTurns: 2,
      interruptKinds: ['shield_break'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 1,
      applyCorrode: 2,
      applyWeakness: 1,
    },
  },
  phaseTransitions: [
    {
      phase: 2,
      shieldGain: 18,
      spdDelta: 1,
      cleanseDebuffs: true,
      summon: {
        speciesId: 'corrode_silt',
        scaleRatioBp: 7200,
        fallbackAllShield: 10,
      },
    },
  ],
};

export const BOSS_ARCHETYPE_REGISTRY: Readonly<Partial<Record<BossArchetypeId, BossArchetypeSpec>>> =
  {
    f3_abyss: F3_ABYSS_SPEC,
  };

const REGISTERED_ARCHETYPE_LIST: readonly BossArchetypeSpec[] = [F3_ABYSS_SPEC];

function matchesBossFloor(spec: BossArchetypeSpec, floor: number): boolean {
  if (spec.minFloor !== undefined) {
    return floor >= spec.minFloor;
  }
  return spec.floor === floor;
}

export function getBossArchetypeSpec(
  archetypeId: BossArchetypeId,
): BossArchetypeSpec | undefined {
  return Object.prototype.hasOwnProperty.call(BOSS_ARCHETYPE_REGISTRY, archetypeId)
    ? BOSS_ARCHETYPE_REGISTRY[archetypeId]
    : undefined;
}

export function resolveBossArchetype(
  floor: number,
  encounterId: string,
  leadSpeciesId: string,
): BossArchetypeSpec | undefined {
  if (!Number.isSafeInteger(floor) || floor < 1) {
    return undefined;
  }
  const normalizedEncounterId = encounterId.trim();
  const normalizedLeadSpeciesId = leadSpeciesId.trim();

  if (normalizedEncounterId.length > 0) {
    for (const spec of REGISTERED_ARCHETYPE_LIST) {
      if (matchesBossFloor(spec, floor) && spec.encounterIds.includes(normalizedEncounterId)) {
        return spec;
      }
    }
  }

  if (normalizedLeadSpeciesId.length > 0) {
    for (const spec of REGISTERED_ARCHETYPE_LIST) {
      if (matchesBossFloor(spec, floor) && spec.leadSpeciesIds.includes(normalizedLeadSpeciesId)) {
        return spec;
      }
    }
  }

  return undefined;
}
