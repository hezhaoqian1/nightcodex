import type { BattleRow, Element } from '../types';

export type BossArchetypeId =
  | 'f3_abyss'
  | 'f3_kiln'
  | 'f3_fume'
  | 'f5_warden_brazier'
  | 'f5_abyss_fume';

export type BossUltimateId =
  | 'abyss_deluge'
  | 'kiln_inferno'
  | 'fume_blight'
  | 'brazier_cataclysm'
  | 'abyss_fume_cataclysm';

export type BossInterruptKind =
  | 'shield_break'
  | 'counter_element'
  | 'min_weakness'
  | 'charge_lock'
  | 'clear_adds';

export interface BossChargeState {
  readonly ultimateId: string;
  readonly element: Element;
  readonly targetRow: BattleRow | 'all';
  readonly basePower: number;
  readonly pierceShield: boolean;
  readonly remainingTurns: number;
  readonly totalTurns: number;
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

export interface BossBattleState {
  readonly archetypeId: BossArchetypeId;
  readonly bossUid: string;
  readonly phase: 1 | 2 | 3;
  readonly maxPhases: 2 | 3;
  readonly phaseThresholdsBp: readonly number[];
  readonly turnsSinceCharge: number;
  readonly summonCount: number;
  readonly charge: BossChargeState | null;
  readonly bossPacted?: true;
}

export type BossSimEvent =
  | {
      readonly type: 'boss_phase_changed';
      readonly bossUid: string;
      readonly archetypeId: BossArchetypeId;
      readonly fromPhase: 1 | 2;
      readonly toPhase: 2 | 3;
      readonly shieldGained: number;
      readonly spdDelta: number;
    }
  | {
      readonly type: 'boss_charge_started';
      readonly bossUid: string;
      readonly ultimateId: string;
      readonly element: Element;
      readonly remainingTurns: number;
      readonly shieldGained: number;
      readonly interruptKinds: readonly BossInterruptKind[];
    }
  | {
      readonly type: 'boss_charge_interrupted';
      readonly bossUid: string;
      readonly ultimateId: string;
      readonly reason: BossInterruptKind;
      readonly selfDamage: number;
      readonly weaknessApplied: number;
      readonly vulnerableApplied: number;
      readonly phase?: 1 | 2 | 3;
    }
  | {
      readonly type: 'boss_ultimate_unleashed';
      readonly bossUid: string;
      readonly ultimateId: string;
      readonly element: Element;
      readonly totalDamage: number;
      readonly targetsHit: number;
      readonly phase?: 1 | 2 | 3;
      readonly targetRow?: BattleRow | 'all';
    }
  | {
      readonly type: 'boss_summoned';
      readonly bossUid: string;
      readonly summonedUid: string;
      readonly speciesId: string;
      readonly row: 'back';
      readonly scaleBp: number;
    }
  | {
      readonly type: 'boss_element_shifted';
      readonly bossUid: string;
      readonly fromElement: Element;
      readonly toElement: Element;
      readonly phase: 2 | 3;
    }
  | {
      readonly type: 'boss_defeated';
      readonly bossUid: string;
      readonly archetypeId: BossArchetypeId;
      readonly floor: number;
      readonly finalPhase: 1 | 2 | 3;
      readonly outcome: 'slain' | 'pacted';
      readonly partyHealAmount: number;
      readonly relicRewardGranted: boolean;
      readonly relicId?: string;
    };
