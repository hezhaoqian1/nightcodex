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
  readonly defDelta?: number;
  readonly cleanseDebuffs: boolean;
  readonly shiftElementTo?: Element;
  readonly phaseSkillIds?: readonly string[];
  readonly selfEmberGain?: number;
  readonly maxSelfEmber?: number;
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
      basePower: 150,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 46,
      chargeCadenceTurns: 3,
      firstChargeTurn: 1,
      interruptKinds: ['shield_break'],
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyWeakness: 1,
    },
    2: {
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow: 'all',
      basePower: 210,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 30,
      chargeCadenceTurns: 2,
      firstChargeTurn: 1,
      interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
      backlashDamageBp: 2000,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyWeakness: 1,
    },
  },
  phaseTransitions: [
    {
      phase: 2,
      shieldGain: 84,
      spdDelta: 1,
      defDelta: 16,
      cleanseDebuffs: true,
      summon: {
        speciesId: 'corrode_silt',
        scaleRatioBp: 7200,
        fallbackAllShield: 10,
      },
    },
  ],
};

const F3_KILN_SPEC: BossArchetypeSpec = {
  archetypeId: 'f3_kiln',
  floor: 3,
  leadSpeciesIds: ['ember_kiln'],
  encounterIds: ['enc_f3_boss_kiln'],
  maxPhases: 2,
  phaseThresholdsBp: [5000],
  phaseCharges: {
    1: {
      ultimateId: 'kiln_inferno',
      element: 'earth',
      targetRow: 'all',
      basePower: 240,
      pierceShield: true,
      chargeTurns: 2,
      chargeShieldGain: 46,
      chargeCadenceTurns: 3,
      firstChargeTurn: 1,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    },
    2: {
      ultimateId: 'kiln_inferno',
      element: 'fire',
      targetRow: 'all',
      basePower: 360,
      pierceShield: true,
      chargeTurns: 2,
      chargeShieldGain: 36,
      chargeCadenceTurns: 2,
      firstChargeTurn: 1,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    },
  },
  phaseTransitions: [
    {
      phase: 2,
      shieldGain: 22,
      spdDelta: 9,
      defDelta: 24,
      cleanseDebuffs: true,
      shiftElementTo: 'fire',
      selfEmberGain: 2,
    },
  ],
};

const F3_FUME_SPEC: BossArchetypeSpec = {
  archetypeId: 'f3_fume',
  floor: 3,
  leadSpeciesIds: ['corrode_fume'],
  encounterIds: ['enc_f3_boss_fume'],
  maxPhases: 2,
  phaseThresholdsBp: [5000],
  phaseCharges: {
    1: {
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'back',
      basePower: 140,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 30,
      chargeCadenceTurns: 3,
      firstChargeTurn: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    },
    2: {
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 32,
      chargeCadenceTurns: 2,
      firstChargeTurn: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1400,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    },
  },
  phaseTransitions: [
    {
      phase: 2,
      shieldGain: 58,
      spdDelta: 1,
      defDelta: 8,
      cleanseDebuffs: true,
      summon: {
        speciesId: 'corrode_moss',
        scaleRatioBp: 7200,
        fallbackAllShield: 10,
      },
    },
  ],
};

const F5_WARDEN_BRAZIER_SPEC: BossArchetypeSpec = {
  archetypeId: 'f5_warden_brazier',
  floor: 5,
  minFloor: 5,
  leadSpeciesIds: ['ember_brazier'],
  encounterIds: ['enc_f5_elite_warden_brazier', 'enc_f5_boss_warden_brazier'],
  maxPhases: 3,
  phaseThresholdsBp: [6500, 3000],
  phaseCharges: {
    1: {
      ultimateId: 'brazier_cataclysm',
      element: 'metal',
      targetRow: 'all',
      basePower: 220,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 56,
      chargeCadenceTurns: 3,
      firstChargeTurn: 1,
      interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 1,
      applyVulnerable: 2,
      applySelfEmber: 1,
    },
    2: {
      ultimateId: 'brazier_cataclysm',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      pierceShield: true,
      chargeTurns: 2,
      chargeShieldGain: 36,
      chargeCadenceTurns: 2,
      firstChargeTurn: 1,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    },
    3: {
      ultimateId: 'brazier_cataclysm',
      element: 'earth',
      targetRow: 'all',
      basePower: 360,
      pierceShield: true,
      chargeTurns: 2,
      chargeShieldGain: 90,
      chargeCadenceTurns: 2,
      firstChargeTurn: 1,
      interruptKinds: ['counter_element', 'shield_break', 'charge_lock'],
      backlashDamageBp: 300,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    },
  },
  phaseTransitions: [
    {
      phase: 2,
      shieldGain: 40,
      spdDelta: 7,
      defDelta: 10,
      cleanseDebuffs: true,
      shiftElementTo: 'fire',
      selfEmberGain: 1,
      summon: {
        speciesId: 'ember_candle',
        scaleRatioBp: 5400,
        fallbackAllShield: 10,
      },
    },
    {
      phase: 3,
      shieldGain: 36,
      spdDelta: 2,
      defDelta: 24,
      cleanseDebuffs: true,
      shiftElementTo: 'earth',
      phaseSkillIds: ['ember_mound_pack', 'ember_smoke', 'ember_stoke'],
      selfEmberGain: 2,
      maxSelfEmber: 5,
    },
  ],
};

const F5_ABYSS_FUME_SPEC: BossArchetypeSpec = {
  archetypeId: 'f5_abyss_fume',
  floor: 5,
  minFloor: 5,
  leadSpeciesIds: ['corrode_fume'],
  encounterIds: ['enc_f5_elite_abyss_fume', 'enc_f5_boss_abyss_fume'],
  maxPhases: 3,
  phaseThresholdsBp: [6500, 3000],
  phaseCharges: {
    1: {
      ultimateId: 'abyss_fume_cataclysm',
      element: 'fire',
      targetRow: 'back',
      basePower: 260,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 48,
      chargeCadenceTurns: 3,
      firstChargeTurn: 1,
      interruptKinds: ['clear_adds', 'counter_element', 'charge_lock'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    },
    2: {
      ultimateId: 'abyss_fume_cataclysm',
      element: 'water',
      targetRow: 'all',
      basePower: 300,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 40,
      chargeCadenceTurns: 2,
      firstChargeTurn: 1,
      interruptKinds: ['counter_element', 'shield_break', 'charge_lock'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyWeakness: 1,
    },
    3: {
      ultimateId: 'abyss_fume_cataclysm',
      element: 'wood',
      targetRow: 'all',
      basePower: 380,
      pierceShield: true,
      chargeTurns: 2,
      chargeShieldGain: 88,
      chargeCadenceTurns: 2,
      firstChargeTurn: 1,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 400,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 3,
      applyVulnerable: 2,
    },
  },
  phaseTransitions: [
    {
      phase: 2,
      shieldGain: 42,
      spdDelta: 2,
      defDelta: 18,
      cleanseDebuffs: true,
      shiftElementTo: 'water',
      phaseSkillIds: ['corrode_spout', 'corrode_undertide', 'corrode_miasma'],
      summon: {
        speciesId: 'corrode_moss',
        scaleRatioBp: 5400,
        fallbackAllShield: 10,
      },
    },
    {
      phase: 3,
      shieldGain: 44,
      spdDelta: 2,
      defDelta: 34,
      cleanseDebuffs: true,
      shiftElementTo: 'wood',
      phaseSkillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
    },
  ],
};

export const BOSS_ARCHETYPE_REGISTRY: Readonly<Partial<Record<BossArchetypeId, BossArchetypeSpec>>> =
  {
    f3_abyss: F3_ABYSS_SPEC,
    f3_kiln: F3_KILN_SPEC,
    f3_fume: F3_FUME_SPEC,
    f5_warden_brazier: F5_WARDEN_BRAZIER_SPEC,
    f5_abyss_fume: F5_ABYSS_FUME_SPEC,
  };

const REGISTERED_ARCHETYPE_LIST: readonly BossArchetypeSpec[] = [
  F3_ABYSS_SPEC,
  F3_KILN_SPEC,
  F3_FUME_SPEC,
  F5_WARDEN_BRAZIER_SPEC,
  F5_ABYSS_FUME_SPEC,
];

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
      if (
        matchesBossFloor(spec, floor) &&
        spec.encounterIds.includes(normalizedEncounterId) &&
        (normalizedLeadSpeciesId.length === 0 ||
          spec.leadSpeciesIds.includes(normalizedLeadSpeciesId))
      ) {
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
