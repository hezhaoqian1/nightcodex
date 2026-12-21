/**
 * Strictly read-only ViewModel adapter contract for Nightcodex (夜谱) UI.
 *
 * Architecture rule:
 * - Presentation components (HUD, Codex modal, Battle overlay, Settlement) ONLY consume
 *   this immutable UiViewModel snapshot.
 * - Imports simulation contract types strictly from `../sim/index` (never deep sim internals).
 * - Zero game logic, probability calculation, or state mutation may live here or in UI views.
 * - Both the live simulation adapter (`src/ui/liveAdapter.ts`) and the isolated preview
 *   adapter (`src/ui/previewAdapter.ts`) implement `UiViewModelSource`.
 */

import type {
  BossStageChargeView,
  BossStageHudView,
  BossStageStatusView,
} from '../render/bossStage';
import type { FogState, RoomMarker } from '../render/coords';
import type { ClanId, ElementId } from '../render/palette';
import type {
  BattleRow,
  EliteTrialKind,
  EliteTrialRewardKind,
  Rarity,
  RelicCategory,
  RelicSynergyTag,
  RelicSynergyTier,
  RunPhase,
  WuXingRelation,
} from '../sim/index';

export type {
  BossStageChargeView,
  BossStageHudView,
  BossStageStatusView,
  EliteTrialKind,
  EliteTrialRewardKind,
  FogState,
  RelicSynergyTag,
  RelicSynergyTier,
  RoomMarker,
};

export type MinimapMarkerKind = RoomMarker;

export type ScreenPhase = 'base_camp' | RunPhase;
export type RowPosition = BattleRow;

export interface AffixView {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly polarity: 'positive' | 'tradeoff' | 'cursed';
}

export type SkillMatchupTone = 'advantage' | 'disadvantage' | 'neutral';

export interface SkillImpactPreviewView {
  readonly targetSummary: string;
  readonly matchupTag: string | null;
  readonly matchupTone: SkillMatchupTone;
  readonly effectSummary: string;
}

export interface SkillSlotView {
  readonly id: string;
  readonly name: string;
  readonly keyHint: string;
  readonly skillIndex: number;
  readonly costTag?: string | null;
  readonly cooldownRemaining?: number;
  readonly castable?: boolean;
  readonly blockedReason?: string | null;
  readonly description?: string | null;
  readonly rowTarget?: RowPosition;
  readonly impactPreview?: SkillImpactPreviewView;
  readonly interruptsBossCharge?: boolean;
  readonly interruptReason?: string;
}

export type StatusTone = 'corrode' | 'seal' | 'echo' | 'ember' | 'debuff';

export interface StatusEffectView {
  readonly id: string;
  readonly shortLabel: string;
  readonly stacks: number;
  readonly duration: number;
  readonly tone: StatusTone;
}

export interface UnitClanTelemetryView {
  readonly corrodeStacks: number;
  readonly corrodeDefShred: number;
  readonly corrodeEotDamage: number;
  readonly sealStacks: number;
  readonly sealSlow: number;
  readonly echoStacks: number;
  readonly pendingEcho: number;
  readonly emberStacks: number;
  readonly emberBonusPct: number;
}

export interface UnitBondBadgeView {
  readonly label: string;
  readonly met: boolean;
}

export type SwitchBadgeTone = 'advantage' | 'disadvantage' | 'risk' | 'lethal';

export interface UnitSwitchForecastView {
  readonly matchup: WuXingRelation;
  readonly counteredByEnemyElement: ElementId | null;
  readonly countersEnemyElement: ElementId | null;
  readonly targetName?: string;
  readonly estimatedIncomingDamage: number;
  readonly estimatedNetDamage: number;
  readonly highRisk: boolean;
  readonly lethalRisk: boolean;
  readonly isForcedSwitch: boolean;
  readonly badgeLabel: string | null;
  readonly badgeTone: SwitchBadgeTone | null;
  readonly tooltip: string;
  readonly interruptsBossCharge?: boolean;
  readonly interruptReason?: string;
}

export interface UnitEotWarningView {
  readonly corrodeDamage: number;
  readonly echoDamage: number;
  readonly totalDamage: number;
  readonly netHpDamage: number;
  readonly lethalRisk: boolean;
  readonly badgeLabel: string;
  readonly tooltip: string;
}

export interface UnitView {
  readonly instanceId: string;
  readonly speciesId: string;
  readonly name: string;
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly side: 'ally' | 'foe';
  readonly row: RowPosition;
  readonly isActive: boolean;
  readonly isBoss: boolean;
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly weakness: number;
  readonly hostility: number;
  readonly charge: number;
  /** Null when live sim has not exposed a charge cap yet (presentation never invents one). */
  readonly maxCharge: number | null;
  readonly spd?: number;
  readonly statuses?: readonly StatusEffectView[];
  readonly clanTelemetry?: UnitClanTelemetryView;
  readonly bondStatusBadge?: UnitBondBadgeView;
  readonly switchForecast?: UnitSwitchForecastView;
  readonly eotWarning?: UnitEotWarningView;
  readonly affixes: readonly AffixView[];
  readonly skills?: readonly SkillSlotView[];
}

export interface BindingFactorBreakdown {
  readonly basePct?: number;
  readonly weaknessBonusPct: number;
  readonly sameClanCount: number;
  readonly sameClanBonusPct: number;
  readonly hostilityPenaltyPct: number;
  /** Optional floor-wide global hostility contributing to effective hostility (projected by liveAdapter). */
  readonly floorHostility?: number;
  /** Optional target individual hostility (base + battle enrage - calm, projected by liveAdapter). */
  readonly targetHostility?: number;
  readonly relicAffixBonusPct?: number;
  readonly relicAffixBonusDetails?: readonly string[];
}

export interface BindingTelemetryView {
  readonly targetInstanceId: string;
  readonly targetSpeciesId: string;
  readonly targetName: string;
  readonly targetElement?: ElementId;
  readonly targetRow?: RowPosition;
  readonly targetShield?: number;
  readonly targetHp?: number;
  readonly targetMaxHp?: number;
  /** Explicit integer percentage [0..100] projected from sim `chanceBp`, never recomputed by UI. */
  readonly chancePct: number;
  readonly breakdown: BindingFactorBreakdown;
  readonly bondConditionLabel: string | null;
  readonly bondConditionProgress?: string | null;
  readonly conditionMet: boolean;
  readonly attemptsRemaining?: number;
  readonly maxAttempts?: number;
  readonly enrageStacks?: number;
  readonly effectiveHostility?: number;
  readonly pactSetupHint?: string | null;
}

export interface MinimapCellView {
  readonly x: number;
  readonly y: number;
  readonly walkable: boolean;
  readonly fog: FogState;
  readonly marker: RoomMarker;
  readonly hasLantern: boolean;
  readonly chasing?: boolean;
  /**
   * Optional explicit corridor hint mirrored into `DungeonRenderCell.isCorridor`:
   * `true` = explicit corridor tile (`tile === 'corridor'`),
   * `false` = explicit non-corridor tile (`floor` / `stairs_down` / `wall`),
   * `undefined` = omitted by legacy/preview callers (geometry fallback).
   */
  readonly isCorridor?: boolean;
}

export type FloorStairsStatus = 'undiscovered' | 'locked_boss' | 'unlocked';

export interface FloorTelemetryView {
  readonly exploredPct: number;
  readonly remainingRoamers: number;
  readonly discoveredUnclaimedRelics: number;
  readonly discoveredUnclaimedSanctuaries: number;
  readonly discoveredUnopenedVaults?: number;
  readonly discoveredActiveTraps?: number;
  readonly altarUnspent?: number;
  readonly eliteTrialUnresolved?: number;
  readonly secretRoomUnclaimed?: number;
  readonly stairsStatus: FloorStairsStatus;
  readonly stairsLabel: string;
}

export type FloorThemeRuleId =
  | 'standard_lantern'
  | 'stele_mist'
  | 'patrol_lantern'
  | 'corrode_tide'
  | 'bell_echo';

export type FloorThemeTone =
  | 'neutral'
  | 'mist'
  | 'lantern'
  | 'tide_calm'
  | 'tide_warning'
  | 'tide_surge'
  | 'echo';

export interface FloorThemeView {
  readonly ruleId: FloorThemeRuleId;
  readonly turn: number;
  readonly chipLabel: string;
  readonly title: string;
  readonly detail: string;
  readonly tone: FloorThemeTone;
  readonly tidePhase?: 'calm' | 'warning' | 'surge';
}

export type SteleBrazierViewState = 'unlit' | 'lit' | 'spent';

export interface SteleBrazierView {
  readonly x: number;
  readonly y: number;
  readonly state: SteleBrazierViewState;
  readonly turnsRemaining?: number;
  readonly lightRadius?: number;
}

export type CourtyardHearthViewState = 'dim' | 'kindled' | 'embers';

export interface CourtyardHearthView {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly state: CourtyardHearthViewState;
  readonly turnsRemaining: number;
  readonly kindledRadius: number;
  readonly emberRadius: number;
}

export interface DungeonView {
  readonly floor: number;
  readonly maxFloor: number;
  readonly floorTitle: string;
  readonly width: number;
  readonly height: number;
  readonly playerX: number;
  readonly playerY: number;
  readonly turn: number;
  readonly chasingCount?: number;
  readonly exploredPct?: number;
  readonly floorHostility?: number;
  readonly isBossFloor?: boolean;
  readonly stairsUnlocked?: boolean;
  readonly floorTelemetry?: FloorTelemetryView;
  readonly floorTheme?: FloorThemeView;
  readonly steleBraziers?: readonly SteleBrazierView[];
  readonly courtyardHearths?: readonly CourtyardHearthView[];
  readonly cells: readonly MinimapCellView[];
}

export interface RelicSynergyTagView {
  readonly tag: RelicSynergyTag;
  readonly label: string;
}

export interface RelicSynergyBadgeView {
  readonly tag: RelicSynergyTag;
  readonly label: string;
  readonly count: number;
  /** 0 = approaching (1-piece), 1 = 2-piece resonance, 2 = 3-piece max resonance. */
  readonly tier: 0 | RelicSynergyTier;
  readonly nextThreshold: 2 | 3 | null;
  readonly pillLabel: string;
  readonly activeBonusSummary: string;
  readonly nextBonusSummary: string | null;
  readonly tooltip: string;
}

export interface RelicOfferSynergyPreview {
  readonly tag: RelicSynergyTag;
  readonly tagLabel: string;
  readonly currentCount: number;
  readonly nextCount: number;
  readonly currentTier: 0 | RelicSynergyTier;
  readonly nextTier: 0 | RelicSynergyTier;
  readonly willActivateTier: RelicSynergyTier | null;
  readonly threshold: 2 | 3;
  readonly chipLabel: string;
  readonly bonusSummary: string;
  /**
   * Optional 2-piece resonance teaser bonus populated for `0→1（差1共鸣）` previews so players
   * evaluating their first relic of a tag can immediately see what 2 pieces unlock.
   */
  readonly teaserBonusSummary?: string;
}

export interface RelicView {
  readonly id: string;
  readonly name: string;
  readonly category: RelicCategory;
  readonly upside: string;
  readonly downside: string;
  readonly charges: number | null;
  readonly active: boolean;
  readonly synergyTags?: readonly RelicSynergyTagView[];
}

export interface ShrineOfferOptionView extends RelicView {
  readonly synergyPreviews?: readonly RelicOfferSynergyPreview[];
}

export interface ShrineOfferView {
  readonly shrineId: string;
  readonly source?: 'shrine' | 'elite' | 'boss';
  readonly options: readonly ShrineOfferOptionView[];
}

export interface SanctuaryPromptView {
  readonly sanctuaryId: string;
  readonly floor: number;
  readonly floorHostility: number;
  readonly livingCount: number;
  readonly faintedCount: number;
  readonly partyCount: number;
  readonly kindleLivingHealPct: number;
  readonly kindleRevivePct: number;
  readonly kindleHostilityDelta: number;
  readonly kindleTotalHeal: number;
  readonly meditateHostilityRelief: number;
  readonly meditateActualHostilityDelta: number;
  readonly meditateLivingHealPct: number;
  readonly meditateTotalHeal: number;
  readonly meditateChargeGain: number;
}

export interface VaultPromptView {
  readonly vaultId: string;
  readonly floor: number;
  readonly floorHostility: number;
  readonly plunderHostilityAfter: number;
  readonly alertRadius: number;
  readonly nearbyAlertableCount: number;
  readonly nearbyChasingCount?: number;
  readonly nearbyChasingHasBoss?: boolean;
  readonly hasUnownedHighTierRelic: boolean;
  readonly hasUnownedUncommonRelic?: boolean;
  readonly hasUnownedCommonRelic: boolean;
  readonly plunderFallbackTotalHeal: number;
  readonly skimFallbackHeal: number;
}

export type AltarKindView = 'vitality_pact' | 'charge_pact' | 'sight_pact';

export interface AltarOfferMemberCostPreview {
  readonly name: string;
  readonly currentHp: number;
  readonly maxHp: number;
  readonly hpLoss: number;
  readonly hpAfter: number;
}

export interface AltarOfferView {
  readonly altarId: string;
  readonly floor: number;
  readonly kind: AltarKindView;
  readonly hpCostPct: number;
  readonly livingCount: number;
  readonly totalHpSacrificed: number;
  readonly totalHpHealed?: number;
  readonly anyClampedToOneHp: boolean;
  readonly memberPreviews: readonly AltarOfferMemberCostPreview[];
  readonly blessingHeadline: string;
  readonly blessingDetail: string;
  readonly fallbackNote?: string | null;
  readonly offerBlockedReason?: string | null;
}

export interface EliteTrialOfferView {
  readonly eliteTrialId: string;
  readonly floor: number;
  readonly kind: EliteTrialKind;
  readonly rewardKind: EliteTrialRewardKind;
  readonly title: string;
  readonly tag: string;
  readonly modifierHeadline: string;
  readonly modifierDetail: string;
  readonly rewardBadge: string;
  readonly rewardHeadline: string;
  readonly rewardDetail: string;
  readonly floorHostility: number;
  readonly livingCount: number;
  readonly partyCount: number;
  readonly isRareRelicOfferChoice: boolean;
  readonly hasUnownedRelic: boolean;
  readonly pactBonusPct: number;
  readonly victoryHealPct: number;
  readonly hostilityRelief: number;
}

export interface CodexBaseStatsView {
  readonly maxHp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
}

export interface CodexSkillSummaryView {
  readonly id: string;
  readonly name: string;
  readonly trigger: 'active' | 'passive';
  readonly costTag?: string | null;
  readonly rowTarget?: RowPosition;
  readonly description: string;
}

export interface CodexEntryView {
  readonly speciesId: string;
  readonly name: string;
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly discovered: boolean;
  readonly boundCount: number;
  readonly rarity: Rarity;
  readonly lore: string;
  readonly signatureAffixes: readonly AffixView[];
  readonly bondHint: string | null;
  readonly minFloor?: number;
  readonly floors?: readonly number[];
  readonly habitatLabel?: string;
  readonly baseStats?: CodexBaseStatsView;
  readonly skills?: readonly CodexSkillSummaryView[];
  readonly playstyleTip?: string;
  readonly weaknessNote?: string;
}

export interface CodexNextTargetView {
  readonly speciesId: string;
  readonly floorLabel: string;
  readonly summary: string;
}

export interface CodexView {
  readonly totalSpecies: number;
  readonly discoveredCount: number;
  readonly boundSpeciesCount: number;
  readonly completionPct: number;
  readonly globalBonusSummary: string;
  readonly globalBonusPct?: number;
  readonly nextTarget?: CodexNextTargetView | null;
  readonly entries: readonly CodexEntryView[];
}

export type BattleEventKind =
  | 'hit'
  | 'crit'
  | 'miss'
  | 'shield_break'
  | 'weakness_add'
  | 'corrode_tick'
  | 'echo_discharge'
  | 'ember_recoil'
  | 'heal'
  | 'bind_attempt'
  | 'bind_success'
  | 'bind_fail_rage'
  | 'swap'
  | 'boss_intro'
  | 'faint';

export interface BattleEventView {
  readonly id: string;
  readonly kind: BattleEventKind;
  readonly sourceId: string | null;
  readonly targetId: string | null;
  readonly value: number | null;
  readonly effectiveness: WuXingRelation | null;
  readonly label: string;
  /** Optional battle turn on which this event occurred (0 for enemy ambush opener, 1-based for battle turns; projected by liveAdapter). */
  readonly turn?: number;
}

export type EnemyIntentKind = 'attack' | 'snipe' | 'sweep' | 'shield' | 'heal' | 'debuff' | 'charge';

export interface EnemyIntentView {
  readonly actorUid: string;
  readonly targetRow: RowPosition | 'all';
  readonly estimatedDamage: number;
  readonly label: string;
  readonly kind?: EnemyIntentKind;
  readonly skillName?: string;
  readonly shortLabel?: string;
  readonly actsFirst?: boolean;
  readonly remainingTurns?: number;
}

export interface TurnOrderSlotView {
  readonly instanceId: string;
  readonly speciesId: string;
  readonly name: string;
  readonly side: 'ally' | 'foe';
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly isCurrent: boolean;
  readonly isBoss?: boolean;
  readonly spd?: number;
  readonly sealSlow?: number;
  readonly isBossUltimateDeferred?: boolean;
}

export interface BattleView {
  readonly turn: number;
  readonly allies: readonly UnitView[];
  readonly foes: readonly UnitView[];
  readonly binding: BindingTelemetryView | null;
  readonly recentEvents: readonly BattleEventView[];
  /**
   * Optional read-only battle log channel extending `recentEvents` with Boss milestone entries
   * (charge start, interrupt, phase shift, summon, element shift, ultimate unleash) in true event order.
   * Consumed strictly by the HUD combat log drawer so `recentEvents` VFX/SFX consumers remain untouched.
   */
  readonly combatLogEvents?: readonly BattleEventView[];
  readonly canFlee?: boolean;
  readonly fleeHostilityDelta?: number;
  readonly isBoss?: boolean;
  readonly isEliteTrial?: boolean;
  readonly enemyEnrageStacks?: number;
  readonly enemyIntents?: readonly EnemyIntentView[];
  readonly turnOrder?: readonly TurnOrderSlotView[];
  readonly activeSkills?: readonly SkillSlotView[];
  readonly selectedTargetName?: string | null;
  readonly selectedTargetRow?: RowPosition | null;
  readonly hasExplicitTarget?: boolean;
  readonly livingFoeCount?: number;
  readonly bossStage?: BossStageHudView;
}

export interface NewlyBoundBeastView {
  readonly speciesId: string;
  readonly name: string;
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly isBoss?: boolean;
}

export interface SettlementView {
  readonly outcome: 'victory' | 'defeat';
  readonly floorReached: number;
  readonly maxFloor?: number;
  readonly turnsElapsed: number;
  readonly newlyBoundSpecies: readonly string[];
  readonly newlyBoundBeasts?: readonly NewlyBoundBeastView[];
  readonly relicsCollected: number;
  readonly battlesWon?: number;
  readonly pactsSucceeded?: number;
  readonly pactsAttempted?: number;
  readonly deathCauseName?: string | null;
  readonly codexBoundCount?: number;
  readonly previousCodexBoundCount?: number;
  readonly codexDiscoveredCount?: number;
  readonly codexTotalSpecies?: number;
  readonly nextRunBonusPct?: number;
  readonly nextRunBonusLabel?: string;
  readonly runBonusDeltaLabel?: string | null;
  readonly nextMilestoneLabel?: string | null;
  readonly carryoverBullets?: readonly string[];
  readonly nextTargetHint?: string | null;
  readonly defeatPostmortem?: string | null;
}

export interface RelicToastView {
  readonly id: string;
  readonly name: string;
  readonly category: RelicCategory;
  readonly upside: string;
  readonly downside: string;
  readonly totalRelics: number;
}

export interface OnboardingHintView {
  readonly mode: 'explore' | 'battle_attack' | 'battle_pact';
  readonly stepTag: string;
  readonly text: string;
  readonly highlightAction?: 'skill0' | 'skill1' | 'skill2' | 'pact' | null;
}

export interface SaveNoticeView {
  readonly tone: 'saved' | 'warn';
  readonly text: string;
}

export interface AudioMixerView {
  readonly masterVolume: number;
  readonly sfxVolume: number;
  readonly ambienceVolume: number;
}

export interface UiViewModel {
  readonly phase: ScreenPhase;
  readonly seedLabel: string;
  readonly dungeon: DungeonView;
  /** Up to 3 party slots, ordered left-to-right; active combatant flagged via `isActive`. */
  readonly party: readonly UnitView[];
  readonly relics: readonly RelicView[];
  readonly relicSynergies?: readonly RelicSynergyBadgeView[];
  readonly codex: CodexView;
  readonly battle: BattleView | null;
  readonly settlement: SettlementView | null;
  readonly audioMuted: boolean;
  readonly audioMixer?: AudioMixerView;
  readonly latestEventLine?: string | null;
  readonly saveStatusLabel?: string | null;
  readonly saveNotice?: SaveNoticeView | null;
  readonly onboarding?: OnboardingHintView | null;
  readonly relicToast?: RelicToastView | null;
  readonly shrineOffer?: ShrineOfferView | null;
  readonly sanctuaryPrompt?: SanctuaryPromptView | null;
  readonly pendingVault?: VaultPromptView | null;
  readonly altarOffer?: AltarOfferView | null;
  readonly eliteTrialOffer?: EliteTrialOfferView | null;
}

export interface UiViewModelSource {
  readonly mode: 'live' | 'preview';
  getSnapshot(): UiViewModel;
}

export interface UiActionHandlers {
  readonly onSelectPartySlot?: (slotIndex: number) => void;
  readonly onOpenCodex?: () => void;
  readonly onCloseOverlay?: () => void;
  readonly onToggleMute?: () => void;
  readonly onSetMasterVolume?: (volume: number) => void;
  readonly onSetSfxVolume?: (volume: number) => void;
  readonly onSetAmbienceVolume?: (volume: number) => void;
  readonly onCommitAudioPreferences?: () => void;
  readonly isGlobalHotkeyBlocked?: (key: 'm' | 'c') => boolean;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
  readonly onToggleMotionMode?: () => void;
  readonly onSelectRelic?: (relicId: string) => void;
  readonly onUseSkill?: (skillIndex: number) => void;
  readonly onCycleTarget?: () => void;
  readonly onAttemptPact?: () => void;
  readonly onFlee?: () => void;
  readonly onSkipBattleEntrance?: () => void;
  readonly onManualSave?: () => void;
  readonly onDismissOnboarding?: () => void;
  readonly onDismissRelicToast?: () => void;
  readonly onRestartRun?: () => void;
}
