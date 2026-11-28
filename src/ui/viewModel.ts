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

import type { FogState, RoomMarker } from '../render/coords';
import type { ClanId, ElementId } from '../render/palette';
import type {
  BattleRow,
  Rarity,
  RelicCategory,
  RunPhase,
  WuXingRelation,
} from '../sim/index';

export type { FogState, RoomMarker };

export type ScreenPhase = 'base_camp' | RunPhase;
export type RowPosition = BattleRow;

export interface AffixView {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly polarity: 'positive' | 'tradeoff' | 'cursed';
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
  readonly affixes: readonly AffixView[];
}

export interface BindingFactorBreakdown {
  readonly weaknessBonusPct: number;
  readonly sameClanCount: number;
  readonly sameClanBonusPct: number;
  readonly hostilityPenaltyPct: number;
}

export interface BindingTelemetryView {
  readonly targetInstanceId: string;
  readonly targetSpeciesId: string;
  readonly targetName: string;
  /** Explicit integer percentage [0..100] projected from sim `chanceBp`, never recomputed by UI. */
  readonly chancePct: number;
  readonly breakdown: BindingFactorBreakdown;
  readonly bondConditionLabel: string | null;
  readonly conditionMet: boolean;
}

export interface MinimapCellView {
  readonly x: number;
  readonly y: number;
  readonly walkable: boolean;
  readonly fog: FogState;
  readonly marker: RoomMarker;
  readonly hasLantern: boolean;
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
  readonly cells: readonly MinimapCellView[];
}

export interface RelicView {
  readonly id: string;
  readonly name: string;
  readonly category: RelicCategory;
  readonly upside: string;
  readonly downside: string;
  readonly charges: number | null;
  readonly active: boolean;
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
}

export interface CodexView {
  readonly totalSpecies: number;
  readonly discoveredCount: number;
  readonly boundSpeciesCount: number;
  readonly completionPct: number;
  readonly globalBonusSummary: string;
  readonly entries: readonly CodexEntryView[];
}

export type BattleEventKind =
  | 'hit'
  | 'crit'
  | 'miss'
  | 'shield_break'
  | 'weakness_add'
  | 'heal'
  | 'bind_attempt'
  | 'bind_success'
  | 'bind_fail_rage'
  | 'swap'
  | 'boss_intro';

export interface BattleEventView {
  readonly id: string;
  readonly kind: BattleEventKind;
  readonly sourceId: string | null;
  readonly targetId: string | null;
  readonly value: number | null;
  readonly effectiveness: WuXingRelation | null;
  readonly label: string;
}

export interface BattleView {
  readonly turn: number;
  readonly allies: readonly UnitView[];
  readonly foes: readonly UnitView[];
  readonly binding: BindingTelemetryView | null;
  readonly recentEvents: readonly BattleEventView[];
}

export interface SettlementView {
  readonly outcome: 'victory' | 'defeat';
  readonly floorReached: number;
  readonly turnsElapsed: number;
  readonly newlyBoundSpecies: readonly string[];
  readonly relicsCollected: number;
}

export interface UiViewModel {
  readonly phase: ScreenPhase;
  readonly seedLabel: string;
  readonly dungeon: DungeonView;
  /** Up to 3 party slots, ordered left-to-right; active combatant flagged via `isActive`. */
  readonly party: readonly UnitView[];
  readonly relics: readonly RelicView[];
  readonly codex: CodexView;
  readonly battle: BattleView | null;
  readonly settlement: SettlementView | null;
  readonly audioMuted: boolean;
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
  readonly onSelectRelic?: (relicId: string) => void;
}
