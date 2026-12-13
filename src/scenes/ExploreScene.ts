import Phaser from 'phaser';
import {
  mapBattleEventToSfx,
  NightcodexAudio,
  type ElementalCombatSfxParams,
} from '../audio/synth';
import { CONTENT_PACK } from '../data/content-pack';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  SPRITE_SIZES,
  VIEWPORT,
  type Point2D,
} from '../render/coords';
import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../render/creatures';
import {
  drawClanEmblem,
  drawElementEmblem,
  drawStatusGlyph,
  type EmblemOptions,
} from '../render/emblems';
import { getFloorMinimapPalette, getFloorTheme } from '../render/floorThemes';
import {
  buildSkillVfxCatalog,
  resolveSimEventBlockedByShield,
  resolveSimEventIndex,
  resolveSimEventSkillId,
  type SkillVfxProfile,
} from '../render/fxSkillCatalog';
import {
  ELEMENT_COLORS,
  PALETTE,
  registerAlphaTableHex,
  withAlpha,
  type ClanId,
  type ElementId,
} from '../render/palette';
import {
  drawUnitStatusAuras,
  hasVisibleStatusAura,
  type StatusAuraLayer,
} from '../render/statusAura';
import {
  disposeTileCaches,
  drawDungeonViewport,
  drawPlayerToken,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
} from '../render/tiles';
import {
  BattleEntranceDirector,
  type BattleEntranceSnapshot,
} from '../render/battleEntrance';
import {
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  getBossPresentationMeta,
  resolveBossHudLayout,
} from '../render/bossStage';
import { BattleVfxDirector, type MutableUnitVfxTransform } from '../render/vfx';
import {
  buildBackFoeMiniTokens,
  canDispatchExploreLeadSwap,
  computeBackAllyKeyBadgeBottomY,
  computeBackFoeMiniPlateRect,
  computeBattleAudioDelaySec,
  computeEncounterStatusPillY,
  computeRoamerScoutPillRect,
  computeWallBumpOffset,
  detectOsReducedMotion,
  FAINTED_RESTING_POSE,
  fitBackFoeMiniTokens,
  formatExploreLeadSwapWhisper,
  hitTestBattleBackAllySlot,
  isBattleOutroBlockedKey,
  loadStoredMotionMode,
  projectDomRectToCanvas,
  resolveBackRowSnipeTargetIndex,
  resolveBattleFrontAllyIndex,
  resolveBossBattleTacticalHint,
  resolveEffectiveMotionMode,
  resolveExploreOnboardingHint,
  resolveFrontTargetReticleLabel,
  resolveNearbyRoamerScout,
  resolveRecommendedPactReplaceSlot,
  resolveReducedStimulus,
  resolveSkillDispatchTargetIndex,
  safeMatchMedia,
  saveStoredMotionMode,
  shouldForwardTargetCycleAfterEntranceSkip,
  shouldIdleRedrawStage,
  shouldOpenPactReplaceModal,
  shouldPreventStageKeyDefault,
  stepTrailingBarValue,
  type BackFoeMiniToken,
  type MotionMode,
  type NearbyRoamerScoutView,
  type PactReplaceSlotCandidate,
  type StageBoxRect,
} from './sceneHelpers';
import {
  DEFAULT_AUTOSAVE_POLICY,
  classifyAutosaveStep,
  createAutosaveController,
  type AutosaveController,
  type AutosaveFlushTrigger,
  type AutosaveLifecycleEvent,
  type AutosaveStepOutcome,
  type ResolvedAutosavePolicyConfig,
} from '../save/autosave';
import {
  exportMetaBackupCode,
  inspectMetaBackupCode,
  summarizeMetaChronicle,
  type MetaBackupExportResult,
  type MetaBackupImportMode,
  type MetaBackupInspectResult,
  type MetaChronicleSummary,
} from '../save/chronicle';
import {
  clearRunReplayLog,
  createReplayRecorder,
  decodeReplayCode,
  encodeReplayCode,
  loadRunReplayLog,
  replayRun,
  resumeReplayRecorderFromLog,
  saveRunReplayLog,
  type ReplayLogV1,
  type ReplayRecorder,
  type ReplayVerificationResult,
} from '../save/replay';
import {
  buildSaveHealthDiagnosticReport,
  classifyCrossTabStorageEvent,
  copySaveSlot,
  createSlotScopedStorage,
  deleteSaveSlot,
  formatSaveHealthDiagnosticText,
  getActiveSaveSlot,
  inspectSaveSlotsWithUsage,
  isValidSaveSlotId,
  listSaveSlots,
  measureSaveSlotStorageUsage,
  switchSaveSlot,
  type CopySaveSlotOptions,
  type CopySaveSlotResult,
  type DeleteSaveSlotOptions,
  type DeleteSaveSlotResult,
  type SaveHealthDiagnosticReport,
  type SaveSlotId,
  type SaveSlotSummary,
  type SaveStorageUsageReport,
  type SwitchSaveSlotResult,
} from '../save/slots';
import {
  META_SCHEMA_VERSION,
  buildHubRunLoadout,
  clearRunSaveWithStatus,
  clearSettlementTxnWithStatus,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  hasCodexChanged,
  hasNewRelics,
  importMetaBackupToStorage,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  parseBootQuery,
  recoverPendingSettlementInStorage,
  resolveBootPlan,
  resolveDefaultStarterSpeciesIds,
  resolveDefaultStorage,
  saveMetaProgress,
  saveRunState,
  settleRunToMeta,
  updateHubSelection,
  type BootSaveNotice,
  type MetaBackupStorageImportResult,
  type MetaProgress,
  type RunPreRunBaseline,
  type SaveWriteResult,
  type StorageLike,
} from '../save/storage';
import {
  BROWSER_PREVIEW_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
  type BrowserRunModeFlags,
} from '../save/browserModes';
import {
  createRun,
  stateHash,
  step,
  type AltarChoice,
  type AltarNode,
  type CodexSnapshot,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type EliteTrialChoice,
  type EliteTrialKind,
  type EliteTrialNode,
  type EncounterNode,
  type EncounterTier,
  type FloorEncounterEntry,
  type FloorThemeRuntimeState,
  type Input,
  type Loadout,
  type PatrolLanternNode,
  type Point,
  type Rarity,
  type RunState,
  type SanctuaryNode,
  type SecretRoomNode,
  type ShrineNode,
  type SimEvent,
  type SpeciesDef,
  type StarterCreatureSpec,
  type TileKind,
  type TrapKind,
  type TrapNode,
  type VaultNode,
} from '../sim/index';
import {
  mountBaseCampOverlay,
  type BaseCampOverlayController,
} from '../ui/baseCampOverlay';
import {
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  type BaseCampSaveSlotNotice,
  type BaseCampView,
} from '../ui/baseCampView';
import {
  mountChronicleModal,
  type ChronicleModalController,
} from '../ui/chronicleModal';
import { mountCodexModal, type CodexModalController } from '../ui/codexModal';
import { mountHud, type HudController } from '../ui/hud';
import {
  mountPactReplaceModal,
  type PactReplaceModalController,
  type PactReplaceSlotOption,
} from '../ui/pactReplaceModal';
import {
  mountSanctuaryModal,
  type SanctuaryModalController,
} from '../ui/sanctuaryModal';
import {
  mountSettlementOverlay,
  type SettlementOverlayController,
  type SettlementSaveState,
} from '../ui/settlementOverlay';
import {
  mountShrineOfferModal,
  type ShrineOfferModalController,
} from '../ui/shrineOfferModal';
import {
  mountVaultOfferModal,
  type VaultOfferModalController,
} from '../ui/vaultOfferModal';
import {
  mountAltarOfferModal,
  type AltarOfferModalController,
} from '../ui/altarOfferModal';
import {
  mountEliteTrialModal,
  type EliteTrialModalController,
} from '../ui/eliteTrialModal';
import {
  createLiveViewModelSource,
  formatSecretRoomWhisperFromEvents,
  projectSimBattleEvents,
  resolveVisualClanForSpecies,
} from '../ui/liveAdapter';
import {
  createPreviewViewModelSource,
  parsePreviewScenario,
  type PreviewScenario,
} from '../ui/previewAdapter';
import type {
  AffixView,
  BattleEventView,
  BattleView,
  BindingTelemetryView,
  DungeonView,
  EnemyIntentView,
  OnboardingHintView,
  RelicToastView,
  RelicView,
  SaveNoticeView,
  ShrineOfferView,
  SkillSlotView,
  StatusEffectView,
  TurnOrderSlotView,
  UiViewModel,
  UiViewModelSource,
  UnitClanTelemetryView,
  UnitView,
} from '../ui/viewModel';

const DEFAULT_SKILL_SLOT_KEYS = ['J', 'K', 'L'] as const;

let floorThemeAlphaHexesRegistered = false;

function ensureFloorThemeAlphaHexesRegistered(): void {
  if (floorThemeAlphaHexesRegistered) {
    return;
  }
  floorThemeAlphaHexesRegistered = true;
  for (let floor = 1; floor <= 5; floor += 1) {
    const themePalette = getFloorTheme(floor).palette;
    for (const val of Object.values(themePalette)) {
      registerAlphaTableHex(val);
    }
    const minimapPalette = getFloorMinimapPalette(floor);
    for (const val of Object.values(minimapPalette)) {
      registerAlphaTableHex(val);
    }
  }
}

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const DEFAULT_SINGLE_SNIPE_KEYS: readonly string[] = Object.freeze(['J']);
const EMPTY_UNIT_VIEW_ARRAY: readonly UnitView[] = Object.freeze([]);
const ZERO_POINT: Point2D = Object.freeze({ x: 0, y: 0 });

type BackRowSnipeSkillLike = Pick<SkillSlotView, 'name' | 'rowTarget'> & {
  readonly keyHint?: string;
  readonly key?: string;
};

const BACK_ROW_SNIPE_KEYS_CACHE = new WeakMap<
  ReadonlyArray<BackRowSnipeSkillLike>,
  readonly string[]
>();
let lastBackRowSnipeSkillsRef: ReadonlyArray<BackRowSnipeSkillLike> | null = null;
let lastBackRowSnipeKeysResult: readonly string[] = EMPTY_STRING_ARRAY;

export function resolveBackRowSnipeKeys(
  activeSkills: ReadonlyArray<BackRowSnipeSkillLike> | undefined,
  cacheResult = true,
): readonly string[] {
  if (!Array.isArray(activeSkills) || activeSkills.length === 0) {
    return EMPTY_STRING_ARRAY;
  }
  if (lastBackRowSnipeSkillsRef === activeSkills) {
    return lastBackRowSnipeKeysResult;
  }
  const cached = BACK_ROW_SNIPE_KEYS_CACHE.get(activeSkills);
  if (cached !== undefined) {
    if (cacheResult) {
      lastBackRowSnipeSkillsRef = activeSkills;
      lastBackRowSnipeKeysResult = cached;
    }
    return cached;
  }
  const keys: string[] = [];
  for (let i = 0; i < activeSkills.length; i += 1) {
    const sk = activeSkills[i];
    if (
      sk !== undefined &&
      sk !== null &&
      (sk.rowTarget === 'back' || (typeof sk.name === 'string' && sk.name.endsWith('·后')))
    ) {
      const rawKey =
        typeof sk.keyHint === 'string' && sk.keyHint.trim().length > 0
          ? sk.keyHint.trim()
          : typeof sk.key === 'string' && sk.key.trim().length > 0
            ? sk.key.trim()
            : (DEFAULT_SKILL_SLOT_KEYS[i] ?? String(i + 1));
      if (!keys.includes(rawKey)) {
        keys.push(rawKey);
      }
    }
  }
  const result = keys.length === 0 ? EMPTY_STRING_ARRAY : Object.freeze(keys);
  if (cacheResult) {
    BACK_ROW_SNIPE_KEYS_CACHE.set(activeSkills, result);
    lastBackRowSnipeSkillsRef = activeSkills;
    lastBackRowSnipeKeysResult = result;
  }
  return result;
}

interface IntentVisual {
  readonly fill: string;
  readonly border: string;
  readonly textColor: string;
  readonly plateText: string;
  readonly miniText: string;
}

interface IntentVisualCacheEntry {
  normal?: IntentVisual;
  enraged?: IntentVisual;
}

const INTENT_VISUAL_CACHE = new WeakMap<EnemyIntentView, IntentVisualCacheEntry>();

interface MutableCreatureRenderSpec {
  speciesId: string;
  clan: ClanId;
  element: ElementId;
  affixes: readonly string[] | undefined;
  isBoss: boolean;
  undiscovered: boolean;
  facing: 'right' | 'left';
  hitFlash: number;
}

const SCRATCH_CREATURE_SPEC: MutableCreatureRenderSpec = {
  speciesId: '',
  clan: 'echo',
  element: 'metal',
  affixes: undefined,
  isBoss: false,
  undiscovered: false,
  facing: 'right',
  hitFlash: 0,
};

function drawCreatureScratch(
  ctx: CanvasRenderingContext2D,
  speciesId: string,
  clan: ClanId,
  element: ElementId,
  affixes: readonly string[] | undefined,
  isBoss: boolean,
  facing: 'right' | 'left',
  hitFlash: number,
  cx: number,
  cy: number,
  size: number,
  timeSec: number,
): void {
  SCRATCH_CREATURE_SPEC.speciesId = speciesId;
  SCRATCH_CREATURE_SPEC.clan = clan;
  SCRATCH_CREATURE_SPEC.element = element;
  SCRATCH_CREATURE_SPEC.affixes = affixes;
  SCRATCH_CREATURE_SPEC.isBoss = isBoss;
  SCRATCH_CREATURE_SPEC.undiscovered = false;
  SCRATCH_CREATURE_SPEC.facing = facing;
  SCRATCH_CREATURE_SPEC.hitFlash = hitFlash;
  try {
    drawCreature(ctx, SCRATCH_CREATURE_SPEC, cx, cy, size, timeSec);
  } finally {
    SCRATCH_CREATURE_SPEC.affixes = undefined;
  }
}

interface MutableStatusAuraInput {
  x: number;
  y: number;
  plinthX: number;
  plinthY: number;
  size: number;
  isFront: boolean;
  shield: number;
  maxHp: number;
  weakness: number;
  statuses: readonly StatusEffectView[] | undefined;
  clanTelemetry: UnitClanTelemetryView | undefined;
  animTimeSec: number;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  readonly layer: StatusAuraLayer;
}

const SCRATCH_STATUS_AURA_UNDERLAY: MutableStatusAuraInput = {
  x: 0,
  y: 0,
  plinthX: 0,
  plinthY: 0,
  size: 128,
  isFront: true,
  shield: 0,
  maxHp: 1,
  weakness: 0,
  statuses: undefined,
  clanTelemetry: undefined,
  animTimeSec: 0,
  reducedMotion: false,
  reducedStimulus: false,
  layer: 'underlay',
};

const SCRATCH_STATUS_AURA_OVERLAY: MutableStatusAuraInput = {
  x: 0,
  y: 0,
  plinthX: 0,
  plinthY: 0,
  size: 128,
  isFront: true,
  shield: 0,
  maxHp: 1,
  weakness: 0,
  statuses: undefined,
  clanTelemetry: undefined,
  animTimeSec: 0,
  reducedMotion: false,
  reducedStimulus: false,
  layer: 'overlay',
};

function isValidElementId(el: string | undefined): el is ElementId {
  return (
    el === 'metal' || el === 'wood' || el === 'water' || el === 'fire' || el === 'earth'
  );
}

const MIN_SWAP_ENDPOINT_DIST_SQ = 100 * 100;

function isSeparatedFromAnchor(pos: Point2D | undefined, anchor: Point2D): pos is Point2D {
  if (pos === undefined || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
    return false;
  }
  const dx = pos.x - anchor.x;
  const dy = pos.y - anchor.y;
  return dx * dx + dy * dy >= MIN_SWAP_ENDPOINT_DIST_SQ;
}

/**
 * Resolves the back-row endpoint (`targetPos`) for a `swap` battle event so it stays cleanly
 * separated (>= 100px) from `BATTLE_FIXED_ANCHORS.swapLanding` (`sourcePos`), preferring the
 * incoming ally's exact pre-swap back-row slot (`[1]`/`[2]`/`[3]`) without collapsing onto `allyFront`.
 */
function resolveSwapBackRowPos(
  battleEv: BattleEventView,
  prevPosById: ReadonlyMap<string, Point2D>,
  posById: ReadonlyMap<string, Point2D>,
  fallbackPosById: ReadonlyMap<string, Point2D>,
): Point2D {
  const landing = BATTLE_FIXED_ANCHORS.swapLanding;
  if (battleEv.targetId !== null) {
    const prevIncoming = prevPosById.get(battleEv.targetId);
    if (isSeparatedFromAnchor(prevIncoming, landing)) {
      return prevIncoming;
    }
  }
  if (battleEv.sourceId !== null) {
    const prevOutgoing = prevPosById.get(battleEv.sourceId);
    if (isSeparatedFromAnchor(prevOutgoing, landing)) {
      return prevOutgoing;
    }
    const fallbackOutgoing = fallbackPosById.get(battleEv.sourceId);
    if (isSeparatedFromAnchor(fallbackOutgoing, landing)) {
      return fallbackOutgoing;
    }
    const currentOutgoing = posById.get(battleEv.sourceId);
    if (isSeparatedFromAnchor(currentOutgoing, landing)) {
      return currentOutgoing;
    }
  }
  if (battleEv.targetId !== null) {
    const fallbackIncoming = fallbackPosById.get(battleEv.targetId);
    if (isSeparatedFromAnchor(fallbackIncoming, landing)) {
      return fallbackIncoming;
    }
    const currentIncoming = posById.get(battleEv.targetId);
    if (isSeparatedFromAnchor(currentIncoming, landing)) {
      return currentIncoming;
    }
  }
  return BATTLE_STAGE_SLOTS.allyBack;
}

/**
 * Resolves the active incoming actor ID for a `swap` battle event so beat transitions
 * separate opposing-actor exchanges cleanly while keeping same-actor swap->attack chains aligned.
 */
function resolveSwapBeatActorId(
  battleEv: BattleEventView,
  nextPosById: ReadonlyMap<string, Point2D>,
): string | null {
  const landing = BATTLE_FIXED_ANCHORS.swapLanding;
  const targetId = battleEv.targetId;
  const sourceId = battleEv.sourceId;
  if (targetId !== null && sourceId !== null) {
    const nextSourcePos = nextPosById.get(sourceId);
    const nextTargetPos = nextPosById.get(targetId);
    if (
      nextSourcePos !== undefined &&
      !isSeparatedFromAnchor(nextSourcePos, landing) &&
      isSeparatedFromAnchor(nextTargetPos, landing)
    ) {
      return sourceId;
    }
  }
  return targetId ?? sourceId;
}

interface DeferredElementalBeatAudioEntry {
  readonly kind: 'elemental';
  readonly beat: number;
  readonly delaySec: number;
  readonly kindPriority: number;
  readonly eventIdx: number;
  readonly params: ElementalCombatSfxParams;
}

interface DeferredBattleEventBeatAudioEntry {
  readonly kind: 'battle_event';
  readonly beat: number;
  readonly delaySec: number;
  readonly kindPriority: number;
  readonly eventIdx: number;
  readonly battleEv: BattleEventView;
  readonly element: ElementId | undefined;
  readonly audioDelaySec: number | undefined;
}

type DeferredBeatAudioEntry =
  | DeferredElementalBeatAudioEntry
  | DeferredBattleEventBeatAudioEntry;

function compareDeferredBeatAudio(
  a: DeferredBeatAudioEntry,
  b: DeferredBeatAudioEntry,
): number {
  if (a.beat !== b.beat) {
    return a.beat - b.beat;
  }
  const delayDelta = a.delaySec - b.delaySec;
  if (Math.abs(delayDelta) > 1e-6) {
    return delayDelta;
  }
  if (a.kindPriority !== b.kindPriority) {
    return a.kindPriority - b.kindPriority;
  }
  const aWave = a.kind === 'elemental' ? (a.params.multiHitIndex ?? 0) : 0;
  const bWave = b.kind === 'elemental' ? (b.params.multiHitIndex ?? 0) : 0;
  if (aWave !== bWave) {
    return aWave - bWave;
  }
  return a.eventIdx - b.eventIdx;
}

function computeCombatAudioHitRank(battleEv: BattleEventView): number {
  return (
    (battleEv.kind === 'crit' ? 4 : 0) +
    (battleEv.effectiveness === 'advantage'
      ? 3
      : battleEv.effectiveness === 'disadvantage'
        ? 1
        : 2)
  );
}

const SCRATCH_EXPLORE_PLAYER_POS: { x: number; y: number } = { x: 0, y: 0 };
const SCRATCH_VFX_CAM_OFFSET: { x: number; y: number } = { x: 0, y: 0 };
const SCRATCH_UNIT_VFX_TRANSFORM: MutableUnitVfxTransform = {
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  alpha: 1,
  hitFlash: 0,
  isFainting: false,
};

const SCRATCH_DUNGEON_VIEWPORT_OPTS: {
  skipPlayerToken: boolean;
  cameraX: number;
  cameraY: number;
} = {
  skipPlayerToken: false,
  cameraX: 0,
  cameraY: 0,
};

const MAX_PENDING_BOSS_CEREMONIES = 8;

interface ClanRibbonCueBuffer {
  text0: string;
  color0: string;
  text1: string;
  color1: string;
  shownCount: number;
  totalCues: number;
}

const SCRATCH_CLAN_RIBBON_CUES: ClanRibbonCueBuffer = {
  text0: '',
  color0: '',
  text1: '',
  color1: '',
  shownCount: 0,
  totalCues: 0,
};

function pushClanRibbonCue(buf: ClanRibbonCueBuffer, text: string, color: string): void {
  buf.totalCues += 1;
  if (buf.shownCount === 0) {
    buf.text0 = text;
    buf.color0 = color;
    buf.shownCount = 1;
  } else if (buf.shownCount === 1) {
    buf.text1 = text;
    buf.color1 = color;
    buf.shownCount = 2;
  }
}

const SCRATCH_BACK_SNIPE_TARGET_INPUT: {
  enemies: readonly UnitView[];
  primarySkillRowTarget: 'front' | 'back' | undefined;
  hasManualTargetSelection: boolean;
  selectedTargetIndex: number | undefined;
} = {
  enemies: EMPTY_UNIT_VIEW_ARRAY,
  primarySkillRowTarget: undefined,
  hasManualTargetSelection: false,
  selectedTargetIndex: undefined,
};

const SCRATCH_ROAMER_SCOUT_PILL_INPUT: {
  roamerPos: Point2D;
  playerPos: Point2D;
  roamerCenterX: number;
  roamerCenterY: number;
  tileSize: number;
  hasStatusPill: boolean;
  pillWidth: number;
  pillHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  hasTopBanner: boolean;
  hasRelicToast: boolean;
  hasBottomPromptPill: boolean;
} = {
  roamerPos: ZERO_POINT,
  playerPos: ZERO_POINT,
  roamerCenterX: 0,
  roamerCenterY: 0,
  tileSize: 52,
  hasStatusPill: false,
  pillWidth: 160,
  pillHeight: 24,
  viewportWidth: VIEWPORT.width,
  viewportHeight: VIEWPORT.height,
  hasTopBanner: false,
  hasRelicToast: false,
  hasBottomPromptPill: false,
};

function formatBackSnipeKeyPrefix(backSnipeKeys: readonly string[]): string {
  let prefix = '';
  for (let i = 0; i < backSnipeKeys.length; i += 1) {
    if (i > 0) prefix += '/';
    prefix += `[${backSnipeKeys[i]}]`;
  }
  return prefix;
}

export interface ExploreSceneOptions {
  readonly uiContainer?: HTMLElement;
}

interface ViewportMetrics {
  readonly tileSize: number;
  readonly originX: number;
  readonly originY: number;
}

interface MutableViewportMetrics {
  tileSize: number;
  originX: number;
  originY: number;
}

const SCRATCH_VIEWPORT_METRICS: MutableViewportMetrics = {
  tileSize: 52,
  originX: 0,
  originY: 0,
};

interface StageEncounterSprite {
  readonly id: string;
  readonly speciesId: string;
  readonly pos: Point;
  readonly tier: EncounterTier;
  readonly chasing: boolean;
}

const EMPTY_STAGE_ENCOUNTER_SPRITES: readonly StageEncounterSprite[] = Object.freeze([]);

interface PositionedBattleUnit {
  readonly unit: UnitView;
  readonly slotIndex: number;
  readonly pos: Point2D;
  readonly size: number;
  readonly isFront: boolean;
}

const STAGE_TEXTURE_KEY = 'nightcodex-stage';
const DEFAULT_SEED = 20261128;
const DEFAULT_MAX_FLOORS = 5;
const DEFAULT_STARTER_PARTY: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];
const SPECIES_RARITY_BY_ID: ReadonlyMap<string, Rarity> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.rarity]),
);
interface StageHudRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const SKILL_VFX_CATALOG = buildSkillVfxCatalog(CONTENT_PACK.skills);
const SHIELD_GRANTING_SKILL_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.skills
    .filter(
      (sk) =>
        sk.effects !== undefined &&
        sk.effects.some(
          (eff) =>
            eff.kind === 'shield' ||
            (eff.kind === 'detonate_status' && eff.bonusEffect === 'shield'),
        ),
    )
    .map((sk) => sk.id),
);
const PIERCE_HIT_COUNT_BY_SKILL_ID: ReadonlyMap<string, number> = (() => {
  const map = new Map<string, number>();
  for (const sk of CONTENT_PACK.skills) {
    if (sk.effects === undefined) continue;
    let hasDetonate = false;
    let pierceHits = 0;
    for (const eff of sk.effects) {
      if (eff.kind === 'detonate_status') {
        hasDetonate = true;
      } else if (eff.kind === 'damage' && eff.pierceShield === true) {
        pierceHits += Math.max(1, Math.floor(eff.hits ?? 1));
      }
    }
    if (hasDetonate && pierceHits > 0) {
      map.set(sk.id, pierceHits);
    }
  }
  return map;
})();
const RELIC_DEF_BY_ID = new Map(CONTENT_PACK.relics.map((relic) => [relic.id, relic] as const));
const MAX_TRAIL_POINTS = 6;
const STAGE_FRAME_INTERVAL_SEC = 1 / 24;
const MAX_DELTA_SEC = 0.05;
const BATTLE_BACK_SPRITE_SIZE = 84;
const ENCOUNTER_FLOOR_RING_INK_BACKING = withAlpha(PALETTE.inkDeep, 0.82);
const BATTLE_ARRIVE_BANNER_SCALE = 0.88;
const BATTLE_BOSS_ARRIVE_BANNER_SCALE = 0.86;
const BATTLE_ARRIVE_BANNER_PEAK_SCALE = 1.18;
const BATTLE_ARRIVE_BANNER_HALF_HEIGHT = 42;
const RELIC_TOAST_DURATION_SEC = 5.0;
const STAGE_SWITCH_LOCK_DURATION_SEC = 0.3;
const HOLD_MOVE_INTERVAL_SEC = 0.14;
const PLAYER_STEP_GLIDE_SEC = 0.14;
const ENCOUNTER_STEP_GLIDE_SEC = 0.14;
const WALL_BUMP_DURATION_SEC = 0.115;
const SHRINE_BURST_DURATION_SEC = 0.48;
const SHRINE_BURST_REDUCED_DURATION_SEC = 0.24;
const TRAP_BURST_DURATION_SEC = 0.42;
const TRAP_BURST_REDUCED_DURATION_SEC = 0.24;
const TIDE_SURGE_BURST_DURATION_SEC = 0.46;
const TIDE_SURGE_BURST_REDUCED_DURATION_SEC = 0.24;
const ALTAR_BURST_DURATION_SEC = 0.5;
const ALTAR_BURST_REDUCED_DURATION_SEC = 0.24;
const SECRET_REVEAL_BURST_DURATION_SEC = 0.44;
const SECRET_REVEAL_BURST_REDUCED_DURATION_SEC = 0.22;
const SECRET_REVEAL_SHAKE_DURATION_SEC = 0.18;
const CLICK_TILE_FEEDBACK_DURATION_SEC = 0.2;
const CLICK_TILE_FEEDBACK_REDUCED_DURATION_SEC = 0.14;
const AUTOWALK_CRUMB_INK_FULL = withAlpha(PALETTE.inkDeep, 0.72);
const AUTOWALK_CRUMB_DOT_FULL = withAlpha(PALETTE.amberBright, 0.56);
const AUTOWALK_CRUMB_HALO_FULL = withAlpha(PALETTE.amberPrimary, 0.24);
const AUTOWALK_CRUMB_INK_CALM = withAlpha(PALETTE.inkDeep, 0.68);
const AUTOWALK_CRUMB_DOT_CALM = withAlpha(PALETTE.amberPrimary, 0.52);
const AUTOWALK_DEST_INK_FULL = withAlpha(PALETTE.inkDeep, 0.78);
const AUTOWALK_DEST_BRACKET_FULL = withAlpha(PALETTE.amberBright, 0.72);
const AUTOWALK_DEST_INK_CALM = withAlpha(PALETTE.inkDeep, 0.74);
const AUTOWALK_DEST_BRACKET_CALM = withAlpha(PALETTE.amberPrimary, 0.58);
const HOVER_PATH_DOT_INK_FULL = withAlpha(PALETTE.inkDeep, 0.52);
const HOVER_PATH_DOT_INK_CALM = withAlpha(PALETTE.inkDeep, 0.44);
const HOVER_PATH_DOT_SAFE_FULL = withAlpha(PALETTE.amberPrimary, 0.36);
const HOVER_PATH_DOT_SAFE_CALM = withAlpha(PALETTE.amberPrimary, 0.28);
const HOVER_PATH_DOT_SAFE_HALO = withAlpha(PALETTE.amberPrimary, 0.14);
const HOVER_PATH_DOT_INTERACT_FULL = withAlpha(PALETTE.amberBright, 0.42);
const HOVER_PATH_DOT_INTERACT_CALM = withAlpha(PALETTE.amberBright, 0.32);
const HOVER_PATH_DOT_INTERACT_HALO = withAlpha(PALETTE.amberBright, 0.16);
const HOVER_PATH_DOT_HAZARD_FULL = withAlpha(PALETTE.dangerCoral, 0.4);
const HOVER_PATH_DOT_HAZARD_CALM = withAlpha(PALETTE.dangerCoral, 0.3);
const HOVER_PATH_DOT_HAZARD_HALO = withAlpha(PALETTE.dangerCoral, 0.15);
const HOVER_RETICLE_INK_FULL = withAlpha(PALETTE.inkDeep, 0.62);
const HOVER_RETICLE_INK_CALM = withAlpha(PALETTE.inkDeep, 0.52);
const HOVER_RETICLE_SAFE_FULL = withAlpha(PALETTE.amberPrimary, 0.5);
const HOVER_RETICLE_SAFE_CALM = withAlpha(PALETTE.amberPrimary, 0.4);
const HOVER_RETICLE_SAFE_FILL = withAlpha(PALETTE.amberPrimary, 0.08);
const HOVER_RETICLE_INTERACT_FULL = withAlpha(PALETTE.amberBright, 0.62);
const HOVER_RETICLE_INTERACT_CALM = withAlpha(PALETTE.amberBright, 0.48);
const HOVER_RETICLE_INTERACT_FILL = withAlpha(PALETTE.amberBright, 0.1);
const HOVER_RETICLE_HAZARD_FULL = withAlpha(PALETTE.dangerCoral, 0.6);
const HOVER_RETICLE_HAZARD_CALM = withAlpha(PALETTE.dangerCoral, 0.48);
const HOVER_RETICLE_HAZARD_FILL = withAlpha(PALETTE.dangerCoral, 0.1);
const ALTAR_RING_INK_BACKING = withAlpha(PALETTE.inkDeep, 0.82);
const ALTAR_RING_EXPLORED_STROKE = withAlpha(PALETTE.weaknessViolet, 0.78);
const ALTAR_RING_INNER_AMBER_VIS = withAlpha(PALETTE.amberBright, 0.84);
const ALTAR_RING_INNER_AMBER_EXP = withAlpha(PALETTE.amberPrimary, 0.78);
const ALTAR_SPENT_DIM_FILL_VIS = withAlpha(PALETTE.inkDeep, 0.58);
const ALTAR_SPENT_DIM_FILL_EXP = withAlpha(PALETTE.inkDeep, 0.48);
const ALTAR_SPENT_RING_VIS = withAlpha(PALETTE.textMuted, 0.84);
const ALTAR_SPENT_RING_EXP = withAlpha(PALETTE.textMuted, 0.76);
const ALTAR_SPENT_PIP_INK = withAlpha(PALETTE.inkDeep, 0.88);
const ALTAR_SPENT_PIP_VIS = withAlpha(PALETTE.textMuted, 0.88);
const ALTAR_SPENT_PIP_EXP = withAlpha(PALETTE.textMuted, 0.8);
const ALTAR_PROMPT_PILL_BG = withAlpha(PALETTE.bgAbyss, 0.94);
const DIR_VECTOR: Readonly<Record<Direction, { readonly dx: number; readonly dy: number }>> = {
  up: { dx: 0, dy: -1 },
  down: { dx: 0, dy: 1 },
  left: { dx: -1, dy: 0 },
  right: { dx: 1, dy: 0 },
};
const DASH_CORRODE_RING: number[] = [7, 5];
const DASH_SEAL_SLOW: number[] = [4, 4];
const DASH_RETICLE_WIDE: number[] = [6, 4];
const DASH_STAIRS_LOCKED: number[] = [5, 3];
const DASH_SANCTUARY_SPENT: number[] = [4, 3];
const DASH_VAULT_OPENED: number[] = [3, 3];
const DASH_ALTAR_SPENT: number[] = [4, 3];
const DASH_WARMUP: number[] = [5, 4];
const DASH_EMPTY: number[] = [];
const STATUS_GLYPH_WEAKNESS_OPTS: EmblemOptions = { color: PALETTE.weaknessViolet };
const STATUS_GLYPH_HOSTILITY_OPTS: EmblemOptions = { color: PALETTE.foeOchre };

const FONT_SERIF =
  '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "Microsoft YaHei", serif';
const FONT_SANS = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
const FONT_MONO =
  '"JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace';
const FONT_CALLOUT_NUM = `${FONT_MONO}, ${FONT_SANS}`;
const FONT_MONO_12 = `600 12px ${FONT_MONO}`;
const FONT_MONO_12_BOLD = `700 12px ${FONT_MONO}`;
const FONT_MONO_13 = `600 13px ${FONT_MONO}`;
const FONT_MONO_13_MED = `500 13px ${FONT_MONO}`;
const FONT_SANS_12_MED = `500 12px ${FONT_SANS}`;
const FONT_SANS_12_BOLD = `700 12px ${FONT_SANS}`;
const FONT_SERIF_14_BOLD = `700 14px ${FONT_SERIF}`;
const FONT_SERIF_22_BOLD = `700 22px ${FONT_SERIF}`;

interface FontWarmupEntry {
  readonly font: string;
  readonly glyphs: string;
  readonly stroke: boolean;
}

const WARMUP_HUD_SAMPLE_TEXT =
  '追击镇守气血虚弱敌意预计攻目标主选未知异兽金木水火土行领队遭按换切首发平势后第回合速护盾结契已退场破克制%▲阻▼暴闪避蚀印鸣烬余响易伤封能越排满◎▶›×↓·';
const WARMUP_MONO_GLYPHS = '0123456789/+-%·×↓[]JKP';
const WARMUP_CALLOUT_NUM_GLYPHS = '0123456789+-克▲阻▼暴击破盾闪避回声护换阵结契入谱';
const WARMUP_SERIF_14_GLYPHS = '蚀印鸣烬余响易伤封能虚弱破盾克▲阻▼+-';
const WARMUP_FONT_TABLE: readonly FontWarmupEntry[] = [
  { font: FONT_MONO_12, glyphs: WARMUP_MONO_GLYPHS, stroke: false },
  { font: FONT_SANS_12_BOLD, glyphs: WARMUP_HUD_SAMPLE_TEXT, stroke: false },
  { font: `600 13px ${FONT_SANS}`, glyphs: '追击镇守气血护盾结契破克制主选目标预计攻', stroke: false },
  { font: `700 14px ${FONT_SANS}`, glyphs: '气血护盾虚弱敌意破克制易伤封能领队首发平势', stroke: false },
  { font: FONT_SERIF_14_BOLD, glyphs: WARMUP_SERIF_14_GLYPHS, stroke: true },
  { font: `700 16px ${FONT_SANS}`, glyphs: '追击镇守护盾破克制暴换阵结契入谱', stroke: false },
  { font: `700 18px ${FONT_MONO}`, glyphs: WARMUP_MONO_GLYPHS, stroke: false },
  { font: `700 20px ${FONT_CALLOUT_NUM}`, glyphs: WARMUP_CALLOUT_NUM_GLYPHS, stroke: true },
  { font: FONT_SERIF_22_BOLD, glyphs: '追击镇守破盾克制暴结契入谱', stroke: false },
  { font: `700 26px ${FONT_CALLOUT_NUM}`, glyphs: WARMUP_CALLOUT_NUM_GLYPHS, stroke: true },
  { font: `700 30px ${FONT_CALLOUT_NUM}`, glyphs: WARMUP_CALLOUT_NUM_GLYPHS, stroke: true },
];
const ALLY_KEY_LABELS = ['[1]', '[2]', '[3]'] as const;
const ALLY_FAINT_KEY_LABELS = ['[1] ✕', '[2] ✕', '[3] ✕'] as const;
const ALLY_KEY_BADGE_FILL = 'rgba(14, 20, 34, 0.92)';
const ALLY_KEY_BADGE_HEIGHT = 18;
const ALLY_KEY_BADGE_PAD_X = 10;
const ALLY_KEY_BADGE_MAX_BOTTOM_Y = 410;

const KEY_TO_DIR: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
};

const SAVE_WRITE_FAILED_NOTICE_TEXT = '▲ 本地存储不可用 · 进度仅暂存内存';

export interface BootSaveNoticeOptions {
  readonly metaMigratedFromVersion?: 1;
  readonly metaBoundCount?: number;
  readonly metaTotalCount?: number;
  readonly metaRecoveredFromBackup?: boolean;
  readonly runRecoveredFromBackup?: boolean;
  readonly settlementRecovered?: boolean;
  readonly saveSlotId?: SaveSlotId;
}

export function withSlotNoticePrefix(
  notice: SaveNoticeView | null,
  saveSlotId?: SaveSlotId,
): SaveNoticeView | null {
  if (notice === null || (saveSlotId !== 1 && saveSlotId !== 2)) {
    return notice;
  }
  const slotTag = `档位 ${saveSlotId + 1} · `;
  if (
    notice.text.startsWith(slotTag) ||
    notice.text.startsWith(`✓ ${slotTag}`) ||
    notice.text.startsWith(`▲ ${slotTag}`)
  ) {
    return notice;
  }
  if (notice.text.startsWith('✓ ')) {
    return { tone: notice.tone, text: `✓ ${slotTag}${notice.text.slice(2)}` };
  }
  if (notice.text.startsWith('▲ ')) {
    return { tone: notice.tone, text: `▲ ${slotTag}${notice.text.slice(2)}` };
  }
  return { tone: notice.tone, text: `${slotTag}${notice.text}` };
}

export function withSlotSaveStatusLabel(
  label: string | null,
  saveSlotId?: SaveSlotId,
): string | null {
  if (label === null || (saveSlotId !== 1 && saveSlotId !== 2)) {
    return label;
  }
  const slotTag = `档位 ${saveSlotId + 1}`;
  if (label.includes(slotTag)) {
    return label;
  }
  if (label === '✓ 进度已保存') {
    return `✓ ${slotTag} 已保存`;
  }
  if (label.startsWith('⚠ ')) {
    return `⚠ ${slotTag} ${label.slice(2)}`;
  }
  if (label.startsWith('▲ ')) {
    return `▲ ${slotTag} ${label.slice(2)}`;
  }
  if (label.startsWith('✓ ')) {
    return `✓ ${slotTag} ${label.slice(2)}`;
  }
  return `${slotTag} ${label}`;
}

function resolveBootSaveNoticeCore(
  notice: BootSaveNotice,
  metaDegraded: boolean,
  runDegraded: boolean,
  state: RunState,
  persistRun = true,
  options?: BootSaveNoticeOptions,
): SaveNoticeView | null {
  const boundCount = state.codex.pactedSpeciesCount;
  const totalCount = state.codex.totalSpeciesCount;
  const migratedFrom = options?.metaMigratedFromVersion;
  const migratedBoundCount = options?.metaBoundCount ?? boundCount;
  const migratedTotalCount = options?.metaTotalCount ?? totalCount;
  const metaRecovered = options?.metaRecoveredFromBackup === true;
  const runRecovered = options?.runRecoveredFromBackup === true;
  const settlementRecovered = options?.settlementRecovered === true;

  if (metaDegraded && notice === 'resumed') {
    if (runRecovered) {
      return {
        tone: 'warn',
        text: `▲ 兽谱异常（原槽已保护）· 局内主档已由影备自动回滚 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步`,
      };
    }
    return {
      tone: 'warn',
      text: `▲ 兽谱异常（原槽已保护）· 续接第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步`,
    };
  }
  if (metaDegraded && runDegraded) {
    if (!persistRun) {
      return {
        tone: 'warn',
        text: '▲ 兽谱异常（原兽谱与局内原槽已保护）· 临时记录启程',
      };
    }
    return {
      tone: 'warn',
      text: '▲ 局内存档已清理，兽谱异常（原槽已保护）· 已开新夜潜',
    };
  }
  if (metaDegraded) {
    if (!persistRun) {
      return {
        tone: 'warn',
        text: '▲ 兽谱存档异常（原槽已保护）· 以临时记录启程',
      };
    }
    return {
      tone: 'warn',
      text: '▲ 兽谱存档异常（原槽已保护）· 已开新夜潜并仅存局内',
    };
  }
  if (runDegraded || notice === 'run_degraded') {
    if (!persistRun) {
      return {
        tone: 'warn',
        text: '▲ 无法校验兽谱（局内原槽已保护）· 以临时记录启程',
      };
    }
    if (migratedFrom !== undefined) {
      return {
        tone: 'warn',
        text: `▲ 局内存档异常已清理 · 兽谱已由 v${migratedFrom} 迁移至 v${META_SCHEMA_VERSION}（${migratedBoundCount}/${migratedTotalCount}）`,
      };
    }
    if (metaRecovered) {
      return {
        tone: 'warn',
        text: `▲ 局内存档异常已清理 · 兽谱主档已由影备自动回滚（${migratedBoundCount}/${migratedTotalCount}）`,
      };
    }
    return {
      tone: 'warn',
      text: `▲ 局内存档异常已清理 · 保留兽谱 ${boundCount}/${totalCount} 重开`,
    };
  }
  if (notice === 'resumed') {
    if (metaRecovered && runRecovered) {
      return {
        tone: 'saved',
        text: `✓ 兽谱与局内主档已由影备自动回滚 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步`,
      };
    }
    if (runRecovered) {
      return {
        tone: 'saved',
        text: `✓ 局内主档异常已由影备自动回滚 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步 · 兽谱 ${boundCount}/${totalCount}`,
      };
    }
    if (metaRecovered) {
      return {
        tone: 'saved',
        text: `✓ 兽谱主档异常已由影备自动回滚 · 续接第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步`,
      };
    }
    if (migratedFrom !== undefined) {
      return {
        tone: 'saved',
        text: `✓ 已续接存档 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步 · 兽谱已由 v${migratedFrom} 迁移至 v${META_SCHEMA_VERSION}（${migratedBoundCount}/${migratedTotalCount}）`,
      };
    }
    return {
      tone: 'saved',
      text: `✓ 已续接存档 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步 · 兽谱 ${boundCount}/${totalCount}`,
    };
  }
  if (notice === 'meta_loaded') {
    if (settlementRecovered) {
      return {
        tone: 'saved',
        text: `✓ 已自动恢复中断的结算记录 · 兽谱 ${migratedBoundCount}/${migratedTotalCount} · 提灯启程`,
      };
    }
    if (metaRecovered) {
      return {
        tone: 'saved',
        text: `✓ 兽谱主档异常已由影备自动回滚 · 已恢复 ${migratedBoundCount}/${migratedTotalCount} · 提灯启程`,
      };
    }
    if (migratedFrom !== undefined) {
      return {
        tone: 'saved',
        text: `✓ 兽谱已由 v${migratedFrom} 迁移至 v${META_SCHEMA_VERSION} · 已恢复 ${migratedBoundCount}/${migratedTotalCount} · 提灯启程`,
      };
    }
    return {
      tone: 'saved',
      text: `✓ 已恢复兽谱 ${boundCount}/${totalCount} · 提灯启程`,
    };
  }
  if (settlementRecovered) {
    return {
      tone: 'saved',
      text: `✓ 已自动恢复中断的结算记录 · 兽谱 ${migratedBoundCount}/${migratedTotalCount} · 提灯启程`,
    };
  }
  return null;
}

export function resolveBootSaveNotice(
  notice: BootSaveNotice,
  metaDegraded: boolean,
  runDegraded: boolean,
  state: RunState,
  persistRun = true,
  options?: BootSaveNoticeOptions,
): SaveNoticeView | null {
  const core = resolveBootSaveNoticeCore(
    notice,
    metaDegraded,
    runDegraded,
    state,
    persistRun,
    options,
  );
  return withSlotNoticePrefix(core, options?.saveSlotId);
}

function resolvePreviewScenario(): PreviewScenario | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return parsePreviewScenario(window.location.search);
}

export function parseFloorThemeModeQuery(search: string): boolean {
  const withoutHash = search.split('#', 1)[0] ?? '';
  const queryIndex = withoutHash.indexOf('?');
  const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : withoutHash;
  const params = new URLSearchParams(rawQuery);
  for (const [key, value] of params.entries()) {
    if (key.toLowerCase() === 'floortheme') {
      const normalized = value.trim().toLowerCase();
      return normalized === '1' || normalized === 'true';
    }
  }
  return false;
}

export function parseBattleRewardModeQuery(search: string): boolean {
  const withoutHash = search.split('#', 1)[0] ?? '';
  const queryIndex = withoutHash.indexOf('?');
  const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : withoutHash;
  const params = new URLSearchParams(rawQuery);
  for (const [key, value] of params.entries()) {
    if (key.toLowerCase() === 'battlereward') {
      const normalized = value.trim().toLowerCase();
      return normalized === '1' || normalized === 'true';
    }
  }
  return false;
}

export function parseAltarModeQuery(search: string): boolean {
  if (typeof search !== 'string' || search.length === 0) {
    return false;
  }
  const withoutHash = search.split('#', 1)[0] ?? '';
  const queryIndex = withoutHash.indexOf('?');
  const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : withoutHash;
  const params = new URLSearchParams(rawQuery);
  for (const [key, value] of params.entries()) {
    const lowerKey = key.toLowerCase();
    if (lowerKey === 'altar' || lowerKey === 'altarmode') {
      const normalized = value.trim().toLowerCase();
      return normalized === '1' || normalized === 'true';
    }
  }
  return false;
}

export function parseSecretRoomModeQuery(search: string): boolean {
  if (typeof search !== 'string' || search.length === 0) {
    return false;
  }
  const withoutHash = search.split('#', 1)[0] ?? '';
  const queryIndex = withoutHash.indexOf('?');
  const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : withoutHash;
  const params = new URLSearchParams(rawQuery);
  for (const [key, value] of params.entries()) {
    const lowerKey = key.trim().toLowerCase();
    if (
      lowerKey === 'secret' ||
      lowerKey === 'secretroom' ||
      lowerKey === 'secretroommode'
    ) {
      const normalized = value.trim().toLowerCase();
      return normalized === '1' || normalized === 'true';
    }
  }
  return false;
}

export function formatSecretRoomWhisper(
  events: readonly SimEvent[] | undefined,
  tick?: number,
): string | null {
  return formatSecretRoomWhisperFromEvents(
    events,
    tick,
    (relicId) => RELIC_DEF_BY_ID.get(relicId)?.name ?? relicId,
  );
}

function detectReducedMotion(): boolean {
  return detectOsReducedMotion();
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function isTileVisible(floor: DungeonFloor, pos: Point): boolean {
  if (
    floor == null ||
    pos == null ||
    !Array.isArray(floor.visible) ||
    !Number.isInteger(floor.width) ||
    !Number.isInteger(floor.height) ||
    floor.width <= 0 ||
    floor.height <= 0 ||
    !Number.isInteger(pos.x) ||
    !Number.isInteger(pos.y) ||
    pos.x < 0 ||
    pos.y < 0 ||
    pos.x >= floor.width ||
    pos.y >= floor.height
  ) {
    return false;
  }
  return floor.visible[pos.y * floor.width + pos.x] === true;
}

export const BATTLE_TURN_CADENCE_SEC = 0.18;
export const BATTLE_TURN_CADENCE_REDUCED_SEC = 0.08;

export type BufferedBattleEntranceAction =
  | { readonly kind: 'skill'; readonly skillIndex: number }
  | { readonly kind: 'switch'; readonly memberIndex: number }
  | { readonly kind: 'pact'; readonly codexOnly?: boolean }
  | { readonly kind: 'flee' }
  | { readonly kind: 'tab' };

export type DeferredBattleTurnAction =
  | { readonly kind: 'skill'; readonly skillIndex: number }
  | { readonly kind: 'switch'; readonly memberIndex: number }
  | { readonly kind: 'pact'; readonly codexOnly?: boolean };

export function isSameBattleTurnAction(
  a: DeferredBattleTurnAction | null | undefined,
  b: DeferredBattleTurnAction | null | undefined,
): boolean {
  if (a == null || b == null || a.kind !== b.kind) {
    return false;
  }
  switch (a.kind) {
    case 'skill':
      return b.kind === 'skill' && a.skillIndex === b.skillIndex;
    case 'switch':
      return b.kind === 'switch' && a.memberIndex === b.memberIndex;
    case 'pact':
      return b.kind === 'pact' && Boolean(a.codexOnly) === Boolean(b.codexOnly);
  }
}

function toBattleTurnActionFromInput(input: Input): DeferredBattleTurnAction | null {
  switch (input.type) {
    case 'use_skill':
      return { kind: 'skill', skillIndex: input.skillIndex };
    case 'switch_active':
      return { kind: 'switch', memberIndex: input.memberIndex };
    case 'attempt_pact':
      return input.replaceSlotIndex === -1 ? { kind: 'pact', codexOnly: true } : { kind: 'pact' };
    default:
      return null;
  }
}

/**
 * Enriches a generic `action_ignored: 'pact_condition_not_met'` whisper with the
 * target's exact unmet bond condition & live progress from `BindingTelemetryView`,
 * keeping `'尚未满足稀有结契条件'` intact and free of forbidden terms.
 */
export function formatPactConditionBlockedWhisper(
  baseWhisper: string | null,
  binding: BindingTelemetryView | null | undefined,
): string | null {
  if (
    typeof baseWhisper !== 'string' ||
    baseWhisper.trim().length === 0 ||
    !baseWhisper.includes('尚未满足稀有结契条件') ||
    binding == null ||
    binding.conditionMet === true
  ) {
    return baseWhisper;
  }
  const rawLabel = typeof binding.bondConditionLabel === 'string' ? binding.bondConditionLabel.trim() : '';
  if (rawLabel.length === 0) {
    return baseWhisper;
  }
  const rawProgress =
    typeof binding.bondConditionProgress === 'string' ? binding.bondConditionProgress.trim() : '';
  let progressSuffix = '';
  if (!rawLabel.includes('（')) {
    if (rawProgress.length > 0) {
      progressSuffix = `（${rawProgress}）`;
    } else if (rawLabel.includes('护盾') && typeof binding.targetShield === 'number') {
      const shieldFloor = Number.isFinite(binding.targetShield)
        ? Math.floor(binding.targetShield)
        : 0;
      if (shieldFloor > 0) {
        progressSuffix = `（剩盾 ${shieldFloor}）`;
      }
    }
  }
  const targetName = typeof binding.targetName === 'string' ? binding.targetName.trim() : '';
  if (targetName.length > 0 && !rawLabel.includes(targetName)) {
    return `${baseWhisper} · ${targetName}${progressSuffix}：${rawLabel}`;
  }
  return `${baseWhisper}${progressSuffix}：${rawLabel}`;
}

type SpeciesRarityLookup =
  | ReadonlyMap<string, Rarity>
  | Readonly<Record<string, Rarity | undefined>>;

function resolvePactReplaceRarityRank(rarity: Rarity | undefined): number {
  if (rarity === 'boss') return 4;
  if (rarity === 'rare') return 3;
  if (rarity === 'uncommon') return 2;
  return 1;
}

function lookupPactReplaceRarity(
  rarityBySpeciesId: SpeciesRarityLookup | undefined,
  speciesId: string,
): Rarity | undefined {
  if (rarityBySpeciesId == null) {
    return undefined;
  }
  if (
    rarityBySpeciesId instanceof Map ||
    typeof (rarityBySpeciesId as { get?: unknown }).get === 'function'
  ) {
    return (rarityBySpeciesId as ReadonlyMap<string, Rarity>).get(speciesId);
  }
  return Object.prototype.hasOwnProperty.call(rarityBySpeciesId, speciesId)
    ? (rarityBySpeciesId as Readonly<Record<string, Rarity | undefined>>)[speciesId]
    : undefined;
}

function toPactReplaceRarityMap(
  rarityBySpeciesId: SpeciesRarityLookup | undefined,
): ReadonlyMap<string, Rarity> | undefined {
  if (rarityBySpeciesId == null) {
    return undefined;
  }
  if (
    rarityBySpeciesId instanceof Map ||
    typeof (rarityBySpeciesId as { get?: unknown }).get === 'function'
  ) {
    return rarityBySpeciesId as ReadonlyMap<string, Rarity>;
  }
  const map = new Map<string, Rarity>();
  for (const [speciesId, rarity] of Object.entries(rarityBySpeciesId)) {
    if (rarity !== undefined) {
      map.set(speciesId, rarity);
    }
  }
  return map;
}

/**
 * Duplicate-species-aware wrapper around `resolveRecommendedPactReplaceSlot`.
 * When pacting a target whose species already exists on a non-living-active slot,
 * recommends replacing that duplicate slot instead of sacrificing a distinct role/element.
 * Ranks duplicate candidates with deterministic integer-only comparisons:
 * 1) fainted (`hp <= 0`) before living (`hp > 0`),
 * 2) lower HP ratio (`aHp * bMaxHp < bHp * aMaxHp`),
 * 3) lower rarity (`common < uncommon < rare < boss`),
 * 4) higher `slotIndex` on ties.
 * Never recommends a living active member (`slotIdx === activeIndex && member.hp > 0`).
 * When the living active member matches `targetSpeciesId` and no non-living-active
 * duplicate exists in `members`, returns `-1` (recommending `[0] 仅结契入谱` instead
 * of sacrificing a distinct bench species).
 * Falls back identically to `resolveRecommendedPactReplaceSlot` when no member matches
 * `targetSpeciesId` or `targetSpeciesId` is absent.
 */
export function resolveDuplicateAwarePactReplaceSlot(
  members: readonly (PactReplaceSlotCandidate | null | undefined)[],
  activeIndex: number,
  rarityBySpeciesId?: SpeciesRarityLookup,
  targetSpeciesId?: string | null,
): number {
  if (!Array.isArray(members)) {
    return -1;
  }
  const normalizedTargetSpeciesId =
    typeof targetSpeciesId === 'string' ? targetSpeciesId.trim() : '';

  if (normalizedTargetSpeciesId.length > 0) {
    let bestIdx = -1;
    let bestFainted = false;
    let bestHp = 0;
    let bestMaxHp = 1;
    let bestRarityRank = Number.MAX_SAFE_INTEGER;
    let hasLivingActiveDuplicate = false;

    for (let slotIdx = 0; slotIdx < members.length; slotIdx += 1) {
      const member = members[slotIdx];
      if (member == null) {
        continue;
      }
      if (member.speciesId !== normalizedTargetSpeciesId) {
        continue;
      }
      if (slotIdx === activeIndex && member.hp > 0) {
        hasLivingActiveDuplicate = true;
        continue;
      }

      const safeMaxHp = Number.isFinite(member.maxHp) ? Math.max(1, Math.floor(member.maxHp)) : 1;
      const isFainted = !(member.hp > 0);
      const safeHp = Number.isFinite(member.hp)
        ? Math.max(0, Math.floor(member.hp))
        : member.hp === Number.POSITIVE_INFINITY
          ? safeMaxHp
          : 0;
      const rarityRank = resolvePactReplaceRarityRank(
        lookupPactReplaceRarity(rarityBySpeciesId, member.speciesId),
      );

      let isBetter = false;
      if (bestIdx === -1) {
        isBetter = true;
      } else if (isFainted !== bestFainted) {
        isBetter = isFainted;
      } else {
        const curRatioCross = BigInt(safeHp) * BigInt(bestMaxHp);
        const bestRatioCross = BigInt(bestHp) * BigInt(safeMaxHp);
        if (curRatioCross !== bestRatioCross) {
          isBetter = curRatioCross < bestRatioCross;
        } else if (rarityRank !== bestRarityRank) {
          isBetter = rarityRank < bestRarityRank;
        } else {
          isBetter = slotIdx > bestIdx;
        }
      }

      if (isBetter) {
        bestIdx = slotIdx;
        bestFainted = isFainted;
        bestHp = safeHp;
        bestMaxHp = safeMaxHp;
        bestRarityRank = rarityRank;
      }
    }

    if (bestIdx !== -1) {
      return bestIdx;
    }
    if (hasLivingActiveDuplicate) {
      return -1;
    }
  }

  return resolveRecommendedPactReplaceSlot(
    members as readonly PactReplaceSlotCandidate[],
    activeIndex,
    toPactReplaceRarityMap(rarityBySpeciesId),
  );
}

const EXPLORE_PRESERVED_OUTCOME_EVENTS: ReadonlySet<SimEvent['type']> = new Set([
  'boss_defeated',
  'elite_trial_resolved',
  'fled',
  'shrine_claimed',
  'battle_reward_claimed',
  'battle_reward_skipped',
  'reward_chosen',
  'sanctuary_entered',
  'sanctuary_resolved',
  'vault_entered',
  'vault_resolved',
  'altar_entered',
  'altar_resolved',
  'elite_trial_entered',
  'secret_room_revealed',
  'secret_room_claimed',
  'trap_triggered',
  'corrode_tide_surge',
  'floor_descended',
  'run_started',
  'run_restarted',
]);

const COMBAT_ONLY_WHISPER_EVENTS: ReadonlySet<SimEvent['type']> = new Set([
  'shield_broken',
  'weakness_applied',
  'status_applied',
  'status_damage',
  'attack_resolved',
  'attack_missed',
  'unit_fainted',
  'pact_attempted',
  'boss_appeared',
  'boss_phase_changed',
  'boss_charge_started',
  'boss_charge_interrupted',
  'boss_ultimate_unleashed',
  'boss_summoned',
  'boss_element_shifted',
]);

const STALE_COMBAT_WHISPER_RE =
  /护盾碎裂|破绽大开|破绽叠加|削减护盾|蚀渊侵蚀发作|残薪燃血消耗|首领开始蓄力|首领倾泻(?:绝技|大招)|打断成功！|五行转相|唤出增援|镇守转入第|转入[二三]阶段|施加「/;

export function resolveExploreLatestEventLine(
  state: RunState | null,
  rawWhisper: string | null | undefined,
  options?: { readonly hasPendingExploreOffer?: boolean },
): string | null | undefined {
  if (state === null || state.phase !== 'explore' || state.battle !== null) {
    return rawWhisper;
  }
  if (options?.hasPendingExploreOffer === true) {
    return rawWhisper;
  }
  const events = Array.isArray(state.lastEvents) ? state.lastEvents : [];
  let battleToExploreIdx = -1;
  let hasPreservedOutcome = false;
  let hasExploreStepEvent = false;
  let hasCombatOnlyEvent = false;
  let lastSucceededPactEv: Extract<SimEvent, { readonly type: 'pact_resolved' }> | null = null;
  let lastFailedPactEv: Extract<SimEvent, { readonly type: 'pact_resolved' }> | null = null;
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') {
      continue;
    }
    if (ev.type === 'phase_changed' && ev.from === 'battle' && ev.to === 'explore') {
      battleToExploreIdx = i;
    }
    if (ev.type === 'pact_resolved') {
      if (ev.succeeded === true) {
        hasPreservedOutcome = true;
        lastSucceededPactEv = ev;
      } else {
        lastFailedPactEv = ev;
        hasCombatOnlyEvent = true;
      }
    } else if (EXPLORE_PRESERVED_OUTCOME_EVENTS.has(ev.type)) {
      hasPreservedOutcome = true;
    }
    if (
      ev.type === 'moved' ||
      ev.type === 'move_blocked' ||
      ev.type === 'waited' ||
      ev.type === 'encounter_moved'
    ) {
      hasExploreStepEvent = true;
    }
    if (COMBAT_ONLY_WHISPER_EVENTS.has(ev.type)) {
      hasCombatOnlyEvent = true;
    }
  }

  const isStaleCombatText =
    typeof rawWhisper === 'string' && STALE_COMBAT_WHISPER_RE.test(rawWhisper);

  if (battleToExploreIdx >= 0 && (!hasPreservedOutcome || isStaleCombatText)) {
    let postBattleHeal = 0;
    for (let i = battleToExploreIdx - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (!ev || ev.type !== 'heal_resolved') {
        break;
      }
      if (Number.isFinite(ev.amount) && ev.amount > 0) {
        postBattleHeal += Math.floor(ev.amount);
      }
    }
    const tick = typeof state.tick === 'number' && Number.isFinite(state.tick) ? Math.floor(state.tick) : 0;
    const prefix = tick > 0 ? `#${tick} ` : '';
    const victoryTail =
      postBattleHeal > 0
        ? `胜出脱战 · 休整回复 +${postBattleHeal} 气血`
        : '胜出脱战 · 继续探索夜墟';
    if (lastSucceededPactEv !== null) {
      const rawSpeciesId =
        typeof lastSucceededPactEv.speciesId === 'string'
          ? lastSucceededPactEv.speciesId.trim()
          : '';
      const name =
        rawSpeciesId.length > 0
          ? (SPECIES_NAME_BY_ID.get(rawSpeciesId) ?? rawSpeciesId)
          : '未知异兽';
      const pctSuffix = Number.isFinite(lastSucceededPactEv.chanceBp)
        ? `（${Math.max(0, Math.min(100, Math.round(lastSucceededPactEv.chanceBp / 100)))}%）`
        : '';
      const sep = pctSuffix.length > 0 ? '· ' : ' · ';
      return `${prefix}结契成功！${name} 已结契入谱${pctSuffix}${sep}${victoryTail}`;
    }
    if (!hasPreservedOutcome && lastFailedPactEv !== null) {
      const pctSuffix = Number.isFinite(lastFailedPactEv.chanceBp)
        ? `（${Math.max(0, Math.min(100, Math.round(lastFailedPactEv.chanceBp / 100)))}%）`
        : '';
      const sep = pctSuffix.length > 0 ? '· ' : ' · ';
      return `${prefix}结契未果${pctSuffix}${sep}${victoryTail}`;
    }
    return `${prefix}${victoryTail}`;
  }

  if (isStaleCombatText || (!hasPreservedOutcome && hasCombatOnlyEvent && !hasExploreStepEvent)) {
    return null;
  }

  return rawWhisper;
}

function computeViewportMetrics(
  dungeon: DungeonRenderView,
  width: number,
  height: number,
  focusPos?: Point2D,
  out?: MutableViewportMetrics,
): ViewportMetrics {
  const rawTileSize = Math.floor(
    Math.min((width * 0.72) / dungeon.width, (height * 0.76) / dungeon.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const fx = focusPos != null && Number.isFinite(focusPos.x) ? focusPos.x : dungeon.playerX;
  const fy = focusPos != null && Number.isFinite(focusPos.y) ? focusPos.y : dungeon.playerY;
  const isResting = Math.abs(fx - Math.round(fx)) < 1e-4 && Math.abs(fy - Math.round(fy)) < 1e-4;
  const rawOriginX = width * 0.5 - (fx + 0.5) * tileSize;
  const rawOriginY = height * 0.5 - (fy + 0.5) * tileSize;
  const originX = isResting ? Math.round(rawOriginX) : rawOriginX;
  const originY = isResting ? Math.round(rawOriginY) : rawOriginY;
  if (out != null) {
    out.tileSize = tileSize;
    out.originX = originX;
    out.originY = originY;
    return out;
  }
  return { tileSize, originX, originY };
}

export interface ExploreClickDungeonLike {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly playerPos: Point;
  readonly stairsPos?: Point | null;
  readonly stairsUnlocked?: boolean;
  readonly shrines?: readonly ShrineNode[] | null;
  readonly sanctuaries?: readonly SanctuaryNode[] | null;
  readonly vaults?: readonly VaultNode[] | null;
  readonly altars?: readonly AltarNode[] | null;
  readonly eliteTrials?: readonly EliteTrialNode[] | null;
  readonly secretRooms?: readonly SecretRoomNode[] | null;
  readonly visible?: readonly boolean[] | null;
  readonly explored?: readonly boolean[] | null;
}

export interface ResolveExploreClickActionParams {
  readonly stageX: number;
  readonly stageY: number;
  readonly tileSize: number;
  readonly originX: number;
  readonly originY: number;
  readonly dungeon: ExploreClickDungeonLike | null | undefined;
  readonly canAct: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
}

export type ExploreClickAction =
  | { readonly type: 'move'; readonly dir: Direction }
  | { readonly type: 'interact' }
  | { readonly type: 'descend' };

interface MutableExploreClickParams {
  stageX: number;
  stageY: number;
  tileSize: number;
  originX: number;
  originY: number;
  dungeon: ExploreClickDungeonLike | null;
  canAct: boolean;
  sanctuaryMode: boolean;
  vaultMode: boolean;
  altarMode: boolean;
  eliteTrialMode: boolean;
  secretRoomMode: boolean;
}

const SCRATCH_EXPLORE_CLICK_PARAMS: MutableExploreClickParams = {
  stageX: 0,
  stageY: 0,
  tileSize: 52,
  originX: 0,
  originY: 0,
  dungeon: null,
  canAct: false,
  sanctuaryMode: false,
  vaultMode: false,
  altarMode: false,
  eliteTrialMode: false,
  secretRoomMode: false,
};

function isWalkableExploreTileKind(tile: unknown): boolean {
  return tile === 'floor' || tile === 'corridor' || tile === 'stairs_down';
}

function isExploreStepWalkable(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  px: number,
  py: number,
  dir: Direction,
): boolean {
  const sx = px + (dir === 'right' ? 1 : dir === 'left' ? -1 : 0);
  const sy = py + (dir === 'down' ? 1 : dir === 'up' ? -1 : 0);
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
    return false;
  }
  return isWalkableExploreTileKind(tiles[sy * width + sx]);
}

function resolveExploreLandmarkActionAtTile(
  dungeon: ExploreClickDungeonLike,
  tileX: number,
  tileY: number,
  sanctuaryEnabled: boolean,
  vaultEnabled: boolean,
  altarEnabled: boolean,
  eliteTrialEnabled: boolean,
  secretRoomEnabled: boolean,
): 'descend' | 'interact' | null {
  const stairsPos = dungeon.stairsPos;
  if (
    dungeon.stairsUnlocked === true &&
    stairsPos !== null &&
    stairsPos !== undefined &&
    Number.isInteger(stairsPos.x) &&
    Number.isInteger(stairsPos.y) &&
    stairsPos.x === tileX &&
    stairsPos.y === tileY
  ) {
    return 'descend';
  }
  if (Array.isArray(dungeon.shrines)) {
    for (let i = 0; i < dungeon.shrines.length; i += 1) {
      const shrine = dungeon.shrines[i];
      if (
        shrine !== null &&
        shrine !== undefined &&
        !shrine.claimed &&
        shrine.pos !== null &&
        shrine.pos !== undefined &&
        shrine.pos.x === tileX &&
        shrine.pos.y === tileY
      ) {
        return 'interact';
      }
    }
  }
  if (sanctuaryEnabled && Array.isArray(dungeon.sanctuaries)) {
    for (let i = 0; i < dungeon.sanctuaries.length; i += 1) {
      const sanc = dungeon.sanctuaries[i];
      if (
        sanc !== null &&
        sanc !== undefined &&
        !sanc.used &&
        sanc.pos !== null &&
        sanc.pos !== undefined &&
        sanc.pos.x === tileX &&
        sanc.pos.y === tileY
      ) {
        return 'interact';
      }
    }
  }
  if (vaultEnabled && Array.isArray(dungeon.vaults)) {
    for (let i = 0; i < dungeon.vaults.length; i += 1) {
      const vault = dungeon.vaults[i];
      if (
        vault !== null &&
        vault !== undefined &&
        !vault.opened &&
        vault.pos !== null &&
        vault.pos !== undefined &&
        vault.pos.x === tileX &&
        vault.pos.y === tileY
      ) {
        return 'interact';
      }
    }
  }
  if (altarEnabled && Array.isArray(dungeon.altars)) {
    for (let i = 0; i < dungeon.altars.length; i += 1) {
      const altar = dungeon.altars[i];
      if (
        altar !== null &&
        altar !== undefined &&
        !altar.used &&
        altar.pos !== null &&
        altar.pos !== undefined &&
        altar.pos.x === tileX &&
        altar.pos.y === tileY
      ) {
        return 'interact';
      }
    }
  }
  if (eliteTrialEnabled && Array.isArray(dungeon.eliteTrials)) {
    for (let i = 0; i < dungeon.eliteTrials.length; i += 1) {
      const trial = dungeon.eliteTrials[i];
      if (
        trial !== null &&
        trial !== undefined &&
        !trial.resolved &&
        trial.pos !== null &&
        trial.pos !== undefined &&
        trial.pos.x === tileX &&
        trial.pos.y === tileY
      ) {
        return 'interact';
      }
    }
  }
  if (secretRoomEnabled && Array.isArray(dungeon.secretRooms)) {
    for (let i = 0; i < dungeon.secretRooms.length; i += 1) {
      const sr = dungeon.secretRooms[i];
      if (
        sr !== null &&
        sr !== undefined &&
        sr.revealed === true &&
        sr.claimed !== true &&
        sr.pos !== null &&
        sr.pos !== undefined &&
        sr.pos.x === tileX &&
        sr.pos.y === tileY
      ) {
        return 'interact';
      }
    }
  }
  return null;
}

export function resolveExploreClickAction(
  params: ResolveExploreClickActionParams,
): ExploreClickAction | null {
  if (params === null || params === undefined || !params.canAct) {
    return null;
  }
  const { stageX, stageY, tileSize, originX, originY, dungeon } = params;
  if (
    !Number.isFinite(stageX) ||
    !Number.isFinite(stageY) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return null;
  }
  if (dungeon === null || dungeon === undefined || typeof dungeon !== 'object') {
    return null;
  }
  const width = dungeon.width;
  const height = dungeon.height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !Array.isArray(dungeon.tiles) ||
    dungeon.tiles.length < width * height
  ) {
    return null;
  }
  const playerPos = dungeon.playerPos;
  if (
    playerPos === null ||
    playerPos === undefined ||
    !Number.isInteger(playerPos.x) ||
    !Number.isInteger(playerPos.y) ||
    playerPos.x < 0 ||
    playerPos.x >= width ||
    playerPos.y < 0 ||
    playerPos.y >= height
  ) {
    return null;
  }

  const tx = Math.floor((stageX - originX) / tileSize);
  const ty = Math.floor((stageY - originY) / tileSize);
  if (
    !Number.isInteger(tx) ||
    !Number.isInteger(ty) ||
    tx < 0 ||
    ty < 0 ||
    tx >= width ||
    ty >= height
  ) {
    return null;
  }

  const px = playerPos.x;
  const py = playerPos.y;

  // Case A: Clicked player's own tile -> descend on unlocked stairs, or interact on active landmark
  if (tx === px && ty === py) {
    const landmarkAction = resolveExploreLandmarkActionAtTile(
      dungeon,
      px,
      py,
      params.sanctuaryMode !== false,
      params.vaultMode !== false,
      params.altarMode !== false,
      params.eliteTrialMode !== false,
      params.secretRoomMode !== false,
    );
    return landmarkAction !== null ? { type: landmarkAction } : null;
  }

  // Case B: Clicked another tile -> 1-step cardinal move toward (tx, ty)
  const dx = tx - px;
  const dy = ty - py;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const clickedIdx = ty * width + tx;
  const clickedTile = dungeon.tiles[clickedIdx];

  if (absDx + absDy === 1) {
    if (typeof clickedTile !== 'string') {
      return null;
    }
    if (clickedTile === 'wall') {
      if (Array.isArray(dungeon.visible) && dungeon.visible[clickedIdx] !== true) {
        return null;
      }
    } else if (!isWalkableExploreTileKind(clickedTile)) {
      return null;
    }
    const dir: Direction = dx === 1 ? 'right' : dx === -1 ? 'left' : dy === 1 ? 'down' : 'up';
    return { type: 'move', dir };
  }

  // Non-adjacent clicks (|dx| + |dy| > 1): ignore solid walls, sparse/invalid tiles, and unexplored/unlit void tiles
  if (!isWalkableExploreTileKind(clickedTile)) {
    return null;
  }
  if (
    Array.isArray(dungeon.explored) &&
    dungeon.explored[clickedIdx] !== true &&
    (!Array.isArray(dungeon.visible) || dungeon.visible[clickedIdx] !== true)
  ) {
    return null;
  }

  const primaryDir: Direction =
    absDx >= absDy ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
  const secondaryDir: Direction | null =
    dx !== 0 && dy !== 0
      ? absDx >= absDy
        ? dy > 0
          ? 'down'
          : 'up'
        : dx > 0
          ? 'right'
          : 'left'
      : null;

  if (isExploreStepWalkable(dungeon.tiles, width, height, px, py, primaryDir)) {
    return { type: 'move', dir: primaryDir };
  }
  if (
    secondaryDir !== null &&
    isExploreStepWalkable(dungeon.tiles, width, height, px, py, secondaryDir)
  ) {
    return { type: 'move', dir: secondaryDir };
  }
  return { type: 'move', dir: primaryDir };
}

export const MAX_EXPLORE_AUTOWALK_STEPS = 128;
export const MAX_EXPLORE_AUTOWALK_GRID_CELLS = 65536;
export const MAX_EXPLORE_AUTOWALK_GRID_DIM = 32767;
export const EXPLORE_AUTOWALK_DIR_UP = 0;
export const EXPLORE_AUTOWALK_DIR_DOWN = 1;
export const EXPLORE_AUTOWALK_DIR_LEFT = 2;
export const EXPLORE_AUTOWALK_DIR_RIGHT = 3;

const EXPLORE_AUTOWALK_CODE_TO_DIR: readonly Direction[] = ['up', 'down', 'left', 'right'];
const EXPLORE_AUTOWALK_DX = new Int8Array([0, 0, -1, 1]);
const EXPLORE_AUTOWALK_DY = new Int8Array([-1, 1, 0, 0]);

export function exploreAutoWalkDirCodeToDirection(code: number): Direction | null {
  return code === 0 || code === 1 || code === 2 || code === 3
    ? EXPLORE_AUTOWALK_CODE_TO_DIR[code]!
    : null;
}

export interface ExploreAutoWalkCorrodeTideLike {
  readonly period?: number;
  readonly turn?: number;
  readonly phase?: 'calm' | 'warning' | 'surge';
  readonly floodedMask: readonly boolean[];
}

export interface ExploreAutoWalkDungeonLike {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly explored: readonly boolean[];
  readonly visible?: readonly boolean[] | null;
  readonly playerPos: Point;
  readonly traps?: readonly TrapNode[] | null;
  readonly encounters?: readonly EncounterNode[] | null;
}

function computeExploreCorrodeTidePhase(
  turn: number,
  period: number,
): 'calm' | 'warning' | 'surge' {
  if (!Number.isFinite(turn) || !Number.isFinite(period)) {
    return 'calm';
  }
  const normalizedPeriod = Math.floor(period);
  if (normalizedPeriod <= 1 || !Number.isSafeInteger(normalizedPeriod)) {
    return 'calm';
  }
  const normalizedTurn = Math.floor(turn);
  const rem = normalizedTurn % normalizedPeriod;
  const mod = rem < 0 ? rem + normalizedPeriod : rem === 0 ? 0 : rem;
  if (mod === normalizedPeriod - 1) {
    return 'surge';
  }
  if (mod === normalizedPeriod - 2) {
    return 'warning';
  }
  return 'calm';
}

function willCorrodeTideSurgeOnNextStep(
  corrodeTide: ExploreAutoWalkCorrodeTideLike | null | undefined,
  floorThemeTurn?: number,
): boolean {
  return willCorrodeTideSurgeAfterSteps(corrodeTide, 1, floorThemeTurn);
}

function willCorrodeTideSurgeAfterSteps(
  corrodeTide: ExploreAutoWalkCorrodeTideLike | null | undefined,
  steps: number,
  floorThemeTurn?: number,
): boolean {
  if (
    corrodeTide == null ||
    typeof corrodeTide !== 'object' ||
    !Number.isSafeInteger(steps) ||
    steps <= 0
  ) {
    return false;
  }
  const rawPeriod = corrodeTide.period;
  if (rawPeriod === undefined) {
    return steps === 1 && corrodeTide.phase === 'warning';
  }
  if (typeof rawPeriod !== 'number' || !Number.isFinite(rawPeriod)) {
    return false;
  }
  const normalizedPeriod = Math.floor(rawPeriod);
  if (normalizedPeriod <= 1 || !Number.isSafeInteger(normalizedPeriod)) {
    return false;
  }
  const rawTurn =
    typeof floorThemeTurn === 'number' && Number.isFinite(floorThemeTurn)
      ? floorThemeTurn
      : typeof corrodeTide.turn === 'number' && Number.isFinite(corrodeTide.turn)
        ? corrodeTide.turn
        : 0;
  const clampedTurn = Math.max(0, Math.floor(rawTurn));
  const a = clampedTurn % normalizedPeriod;
  const b = steps % normalizedPeriod;
  const arrivalMod = a >= normalizedPeriod - b ? a - (normalizedPeriod - b) : a + b;
  return arrivalMod === normalizedPeriod - 1;
}

// Pre-allocated zero-GC BFS scratch buffers (resized atomically up to MAX_EXPLORE_AUTOWALK_GRID_CELLS).
let autoWalkBfsCapacity = 4096;
let autoWalkBfsVisitedStamp = new Uint32Array(autoWalkBfsCapacity);
let autoWalkBfsHazardStamp = new Uint32Array(autoWalkBfsCapacity);
let autoWalkBfsQueue = new Int32Array(autoWalkBfsCapacity);
let autoWalkBfsParentIdx = new Int32Array(autoWalkBfsCapacity);
let autoWalkBfsParentDir = new Uint8Array(autoWalkBfsCapacity);
let autoWalkBfsDist = new Uint16Array(autoWalkBfsCapacity);
let autoWalkBfsVisitToken = 0;
let autoWalkBfsHazardToken = 0;

function ensureAutoWalkBfsCapacity(requiredCells: number): boolean {
  if (
    !Number.isInteger(requiredCells) ||
    requiredCells <= 0 ||
    requiredCells > MAX_EXPLORE_AUTOWALK_GRID_CELLS
  ) {
    return false;
  }
  if (requiredCells <= autoWalkBfsCapacity) {
    return true;
  }
  let nextCap = autoWalkBfsCapacity;
  while (nextCap < requiredCells && nextCap < MAX_EXPLORE_AUTOWALK_GRID_CELLS) {
    nextCap *= 2;
  }
  if (nextCap > MAX_EXPLORE_AUTOWALK_GRID_CELLS) {
    nextCap = MAX_EXPLORE_AUTOWALK_GRID_CELLS;
  }
  try {
    // Allocate all 6 buffers into locals first so a thrown RangeError never corrupts static state.
    const nextVisitedStamp = new Uint32Array(nextCap);
    const nextHazardStamp = new Uint32Array(nextCap);
    const nextQueue = new Int32Array(nextCap);
    const nextParentIdx = new Int32Array(nextCap);
    const nextParentDir = new Uint8Array(nextCap);
    const nextDist = new Uint16Array(nextCap);
    autoWalkBfsVisitedStamp = nextVisitedStamp;
    autoWalkBfsHazardStamp = nextHazardStamp;
    autoWalkBfsQueue = nextQueue;
    autoWalkBfsParentIdx = nextParentIdx;
    autoWalkBfsParentDir = nextParentDir;
    autoWalkBfsDist = nextDist;
    autoWalkBfsCapacity = nextCap;
    autoWalkBfsVisitToken = 0;
    autoWalkBfsHazardToken = 0;
    return true;
  } catch {
    return false;
  }
}

/**
 * Pure zero-GC cardinal BFS pathfinder over explored, safe dungeon tiles.
 *
 * - Safety caps: Rejects grids with `width > 32767`, `height > 32767`, or `width * height > 65536`,
 *   and rejects non-`Int16Array` `outStepX`/`outStepY` buffers without mutation.
 * - Fog-of-War Honesty: Only traverses tiles where `explored[idx] === true` AND `isWalkableExploreTileKind(tiles[idx])`.
 *   When `Array.isArray(dungeon.visible)`, only unresolved encounters on currently visible tiles
 *   (`visible[idx] === true`) are avoided so unseen monsters in dark explored rooms are never leaked.
 * - Hazard & Encounter Avoidance: Never routes through intermediate tiles with an active visible trap
 *   (`!triggered && !disarmed && visible !== false`), a visible undefeated encounter (`!resolved`), or
 *   an active 4F `corrode_tide` flooded tile (so guaranteed dry connectivity is preferred), unless
 *   that tile is the exact clicked destination `(targetX, targetY)` itself.
 * - Writes step direction codes (`0=up, 1=down, 2=left, 3=right`) into `outDirCodes` and optional
 *   step coordinates into `outStepX`/`outStepY`. Returns step count (`0` if unreachable/invalid/capped).
 */
export function computeExploreAutoWalkPath(
  dungeon: ExploreAutoWalkDungeonLike | null | undefined,
  targetX: number,
  targetY: number,
  outDirCodes: Uint8Array,
  outStepX?: Int16Array | null,
  outStepY?: Int16Array | null,
  maxSteps = MAX_EXPLORE_AUTOWALK_STEPS,
  corrodeTide?: ExploreAutoWalkCorrodeTideLike | null,
  requireVisibleMask = false,
): number {
  if (
    dungeon === null ||
    dungeon === undefined ||
    typeof dungeon !== 'object' ||
    !(outDirCodes instanceof Uint8Array) ||
    outDirCodes.length <= 0 ||
    (outStepX != null && !(outStepX instanceof Int16Array)) ||
    (outStepY != null && !(outStepY instanceof Int16Array))
  ) {
    return 0;
  }
  const width = dungeon.width;
  const height = dungeon.height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_EXPLORE_AUTOWALK_GRID_DIM ||
    height > MAX_EXPLORE_AUTOWALK_GRID_DIM
  ) {
    return 0;
  }
  const totalCells = width * height;
  if (
    !Number.isSafeInteger(totalCells) ||
    totalCells <= 0 ||
    totalCells > MAX_EXPLORE_AUTOWALK_GRID_CELLS ||
    !Array.isArray(dungeon.tiles) ||
    dungeon.tiles.length < totalCells ||
    !Array.isArray(dungeon.explored) ||
    dungeon.explored.length < totalCells
  ) {
    return 0;
  }
  const playerPos = dungeon.playerPos;
  if (
    playerPos === null ||
    playerPos === undefined ||
    !Number.isInteger(playerPos.x) ||
    !Number.isInteger(playerPos.y) ||
    playerPos.x < 0 ||
    playerPos.x >= width ||
    playerPos.y < 0 ||
    playerPos.y >= height
  ) {
    return 0;
  }
  if (
    !Number.isInteger(targetX) ||
    !Number.isInteger(targetY) ||
    targetX < 0 ||
    targetX >= width ||
    targetY < 0 ||
    targetY >= height
  ) {
    return 0;
  }
  const px = playerPos.x;
  const py = playerPos.y;
  if (targetX === px && targetY === py) {
    return 0;
  }

  let effectiveMaxSteps =
    typeof maxSteps === 'number' && Number.isFinite(maxSteps)
      ? Math.floor(maxSteps)
      : MAX_EXPLORE_AUTOWALK_STEPS;
  if (effectiveMaxSteps > MAX_EXPLORE_AUTOWALK_STEPS) {
    effectiveMaxSteps = MAX_EXPLORE_AUTOWALK_STEPS;
  }
  if (effectiveMaxSteps > outDirCodes.length) {
    effectiveMaxSteps = outDirCodes.length;
  }
  if (outStepX != null && effectiveMaxSteps > outStepX.length) {
    effectiveMaxSteps = outStepX.length;
  }
  if (outStepY != null && effectiveMaxSteps > outStepY.length) {
    effectiveMaxSteps = outStepY.length;
  }
  if (effectiveMaxSteps <= 0) {
    return 0;
  }

  const startIdx = py * width + px;
  const targetIdx = targetY * width + targetX;
  const tiles = dungeon.tiles;
  const explored = dungeon.explored;
  const visible: readonly boolean[] | null = Array.isArray(dungeon.visible)
    ? dungeon.visible
    : null;

  // Target itself must be explored and a valid walkable TileKind (rejects walls & sparse holes)
  if (explored[targetIdx] !== true || !isWalkableExploreTileKind(tiles[targetIdx])) {
    return 0;
  }

  if (!ensureAutoWalkBfsCapacity(totalCells)) {
    return 0;
  }

  autoWalkBfsVisitToken += 1;
  if (autoWalkBfsVisitToken >= 0xfffffff0) {
    autoWalkBfsVisitedStamp.fill(0);
    autoWalkBfsVisitToken = 1;
  }
  const visitToken = autoWalkBfsVisitToken;

  autoWalkBfsHazardToken += 1;
  if (autoWalkBfsHazardToken >= 0xfffffff0) {
    autoWalkBfsHazardStamp.fill(0);
    autoWalkBfsHazardToken = 1;
  }
  const hazardToken = autoWalkBfsHazardToken;

  // Mark intermediate active visible traps as impassable (destination tile remains allowed)
  const traps = dungeon.traps;
  if (Array.isArray(traps)) {
    for (let i = 0; i < traps.length; i += 1) {
      const trap: TrapNode | null | undefined = traps[i];
      if (
        trap != null &&
        trap.triggered !== true &&
        trap.disarmed !== true &&
        trap.visible !== false &&
        trap.pos != null &&
        Number.isInteger(trap.pos.x) &&
        Number.isInteger(trap.pos.y) &&
        trap.pos.x >= 0 &&
        trap.pos.x < width &&
        trap.pos.y >= 0 &&
        trap.pos.y < height
      ) {
        const idx = trap.pos.y * width + trap.pos.x;
        if (idx !== startIdx && idx !== targetIdx) {
          autoWalkBfsHazardStamp[idx] = hazardToken;
        }
      }
    }
  }

  // Mark intermediate visible undefeated encounters as impassable (destination tile remains allowed;
  // when `dungeon.visible` is present, unseen dark-room encounters are skipped to preserve fog honesty,
  // and when `requireVisibleMask` is true, omitted/non-array `dungeon.visible` also fails closed).
  const encounters = dungeon.encounters;
  if (Array.isArray(encounters)) {
    for (let i = 0; i < encounters.length; i += 1) {
      const enc: EncounterNode | null | undefined = encounters[i];
      if (
        enc != null &&
        enc.resolved !== true &&
        enc.pos != null &&
        Number.isInteger(enc.pos.x) &&
        Number.isInteger(enc.pos.y) &&
        enc.pos.x >= 0 &&
        enc.pos.x < width &&
        enc.pos.y >= 0 &&
        enc.pos.y < height
      ) {
        const idx = enc.pos.y * width + enc.pos.x;
        if (
          idx !== startIdx &&
          idx !== targetIdx &&
          (visible !== null ? visible[idx] === true : !requireVisibleMask)
        ) {
          autoWalkBfsHazardStamp[idx] = hazardToken;
        }
      }
    }
  }

  // Mark explored intermediate 4F corrode_tide flooded tiles so dry connectivity is preferred
  // (destination tile itself remains allowed so deliberate clicks onto flooded tiles succeed).
  if (
    corrodeTide != null &&
    typeof corrodeTide === 'object' &&
    Array.isArray(corrodeTide.floodedMask) &&
    (corrodeTide.period === undefined ||
      (Number.isFinite(corrodeTide.period) && Math.floor(corrodeTide.period) > 1))
  ) {
    const floodedMask = corrodeTide.floodedMask;
    const limit = Math.min(totalCells, floodedMask.length);
    for (let idx = 0; idx < limit; idx += 1) {
      if (
        idx !== startIdx &&
        idx !== targetIdx &&
        explored[idx] === true &&
        floodedMask[idx] === true
      ) {
        autoWalkBfsHazardStamp[idx] = hazardToken;
      }
    }
  }

  // Standard 4-directional shortest-path BFS using module-level typed arrays
  let qHead = 0;
  let qTail = 0;
  autoWalkBfsVisitedStamp[startIdx] = visitToken;
  autoWalkBfsDist[startIdx] = 0;
  autoWalkBfsParentIdx[startIdx] = -1;
  autoWalkBfsQueue[qTail] = startIdx;
  qTail += 1;

  let found = false;
  while (qHead < qTail) {
    const curIdx = autoWalkBfsQueue[qHead]!;
    qHead += 1;
    const curDist = autoWalkBfsDist[curIdx]!;
    if (curDist >= effectiveMaxSteps) {
      continue;
    }
    const cx = curIdx % width;
    const cy = (curIdx - cx) / width;
    const nextDist = curDist + 1;

    for (let dirCode = 0; dirCode < 4; dirCode += 1) {
      const nx = cx + EXPLORE_AUTOWALK_DX[dirCode]!;
      const ny = cy + EXPLORE_AUTOWALK_DY[dirCode]!;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (autoWalkBfsVisitedStamp[nIdx] === visitToken) {
        continue;
      }
      if (explored[nIdx] !== true || !isWalkableExploreTileKind(tiles[nIdx])) {
        continue;
      }
      if (autoWalkBfsHazardStamp[nIdx] === hazardToken) {
        continue;
      }
      autoWalkBfsVisitedStamp[nIdx] = visitToken;
      autoWalkBfsParentIdx[nIdx] = curIdx;
      autoWalkBfsParentDir[nIdx] = dirCode;
      autoWalkBfsDist[nIdx] = nextDist;
      if (nIdx === targetIdx) {
        found = true;
        break;
      }
      if (nextDist < effectiveMaxSteps) {
        autoWalkBfsQueue[qTail] = nIdx;
        qTail += 1;
      }
    }
    if (found) {
      break;
    }
  }

  if (!found) {
    return 0;
  }

  const pathLen = autoWalkBfsDist[targetIdx]!;
  if (pathLen <= 0 || pathLen > effectiveMaxSteps) {
    return 0;
  }

  let cur = targetIdx;
  for (let i = pathLen - 1; i >= 0; i -= 1) {
    outDirCodes[i] = autoWalkBfsParentDir[cur]!;
    const remX = cur % width;
    if (outStepX != null) {
      outStepX[i] = remX;
    }
    if (outStepY != null) {
      outStepY[i] = (cur - remX) / width;
    }
    cur = autoWalkBfsParentIdx[cur]!;
  }
  return pathLen;
}

export type ExploreHoverTileKind = 'none' | 'safe' | 'interact' | 'hazard';

export interface ExploreHoverDungeonLike extends ExploreClickDungeonLike {
  readonly traps?: readonly TrapNode[] | null;
  readonly encounters?: readonly EncounterNode[] | null;
}

export interface ClassifyExploreHoverTileParams {
  readonly dungeon: ExploreHoverDungeonLike | null | undefined;
  readonly tileX: number;
  readonly tileY: number;
  readonly canAct?: boolean;
  readonly isAutoWalkActive?: boolean;
  readonly pathLen?: number;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly corrodeTide?: ExploreAutoWalkCorrodeTideLike | null;
  readonly floorThemeTurn?: number;
}

interface MutableExploreHoverParams {
  dungeon: ExploreHoverDungeonLike | null;
  tileX: number;
  tileY: number;
  canAct: boolean;
  isAutoWalkActive: boolean;
  pathLen: number | undefined;
  sanctuaryMode: boolean;
  vaultMode: boolean;
  altarMode: boolean;
  eliteTrialMode: boolean;
  secretRoomMode: boolean;
  corrodeTide: ExploreAutoWalkCorrodeTideLike | null;
  floorThemeTurn: number | undefined;
}

const SCRATCH_EXPLORE_HOVER_PARAMS: MutableExploreHoverParams = {
  dungeon: null,
  tileX: -1,
  tileY: -1,
  canAct: false,
  isAutoWalkActive: false,
  pathLen: undefined,
  sanctuaryMode: false,
  vaultMode: false,
  altarMode: false,
  eliteTrialMode: false,
  secretRoomMode: false,
  corrodeTide: null,
  floorThemeTurn: undefined,
};

const SCRATCH_HOVER_CLASSIFY_DIRS = new Uint8Array(MAX_EXPLORE_AUTOWALK_STEPS);

function hashExploreHoverSteps(
  stepX: Int16Array,
  stepY: Int16Array,
  len: number,
): number {
  let hash = 2166136261;
  for (let i = 0; i < len; i += 1) {
    hash = Math.imul(hash ^ (stepX[i]! & 0xffff), 16777619);
    hash = Math.imul(hash ^ (stepY[i]! & 0xffff), 16777619);
  }
  return hash >>> 0;
}

/**
 * Pure, zero-GC classifier for Explore canvas hover tile reticles (`R73`).
 * Enforces strict FOV honesty: never leaks unseen (`visible[idx] !== true`) encounters,
 * unrevealed secret rooms, or hidden (`visible === false`) traps.
 */
export function classifyExploreHoverTileKind(
  params: ClassifyExploreHoverTileParams | null | undefined,
): ExploreHoverTileKind {
  if (
    params == null ||
    typeof params !== 'object' ||
    params.canAct === false ||
    params.isAutoWalkActive === true
  ) {
    return 'none';
  }
  const dungeon = params.dungeon;
  if (dungeon == null || typeof dungeon !== 'object') {
    return 'none';
  }
  const width = dungeon.width;
  const height = dungeon.height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_EXPLORE_AUTOWALK_GRID_DIM ||
    height > MAX_EXPLORE_AUTOWALK_GRID_DIM
  ) {
    return 'none';
  }
  const totalCells = width * height;
  if (
    !Number.isSafeInteger(totalCells) ||
    totalCells <= 0 ||
    totalCells > MAX_EXPLORE_AUTOWALK_GRID_CELLS ||
    !Array.isArray(dungeon.tiles) ||
    dungeon.tiles.length < totalCells
  ) {
    return 'none';
  }
  const hasExplored = Array.isArray(dungeon.explored);
  if (dungeon.explored != null && (!hasExplored || dungeon.explored.length < totalCells)) {
    return 'none';
  }
  const playerPos = dungeon.playerPos;
  if (
    playerPos == null ||
    !Number.isInteger(playerPos.x) ||
    !Number.isInteger(playerPos.y) ||
    playerPos.x < 0 ||
    playerPos.x >= width ||
    playerPos.y < 0 ||
    playerPos.y >= height
  ) {
    return 'none';
  }
  const tileX = params.tileX;
  const tileY = params.tileY;
  if (
    !Number.isInteger(tileX) ||
    !Number.isInteger(tileY) ||
    tileX < 0 ||
    tileX >= width ||
    tileY < 0 ||
    tileY >= height
  ) {
    return 'none';
  }

  const sanctuaryEnabled = params.sanctuaryMode !== false;
  const vaultEnabled = params.vaultMode !== false;
  const altarEnabled = params.altarMode !== false;
  const eliteTrialEnabled = params.eliteTrialMode !== false;
  const secretRoomEnabled = params.secretRoomMode !== false;

  const px = playerPos.x;
  const py = playerPos.y;
  const dist = Math.abs(tileX - px) + Math.abs(tileY - py);

  // Own tile: mirror resolveExploreClickAction ('descend' | 'interact')
  if (dist === 0) {
    return resolveExploreLandmarkActionAtTile(
      dungeon,
      px,
      py,
      sanctuaryEnabled,
      vaultEnabled,
      altarEnabled,
      eliteTrialEnabled,
      secretRoomEnabled,
    ) !== null
      ? 'interact'
      : 'none';
  }

  const idx = tileY * width + tileX;
  const tile = dungeon.tiles[idx];
  const hasVisible = Array.isArray(dungeon.visible);

  // Adjacent visible unrevealed unclaimed cracked secret wall -> 'interact'
  if (dist === 1 && tile === 'wall') {
    if (
      secretRoomEnabled &&
      hasVisible &&
      dungeon.visible[idx] === true &&
      Array.isArray(dungeon.secretRooms)
    ) {
      for (let i = 0; i < dungeon.secretRooms.length; i += 1) {
        const sr = dungeon.secretRooms[i];
        if (
          sr != null &&
          typeof sr === 'object' &&
          sr.revealed === false &&
          sr.claimed === false &&
          isInBoundsGridPoint(sr.crackedWallPos, width, height) &&
          sr.crackedWallPos.x === tileX &&
          sr.crackedWallPos.y === tileY
        ) {
          return 'interact';
        }
      }
    }
    return 'none';
  }

  // Must be explored and a valid walkable TileKind
  if (!isWalkableExploreTileKind(tile) || !hasExplored || dungeon.explored![idx] !== true) {
    return 'none';
  }

  // Determine step count / reachability for multi-tile destinations
  let effectiveSteps = 1;
  if (dist >= 2) {
    if (params.pathLen !== undefined) {
      if (
        typeof params.pathLen !== 'number' ||
        !Number.isInteger(params.pathLen) ||
        params.pathLen < dist ||
        params.pathLen > MAX_EXPLORE_AUTOWALK_STEPS
      ) {
        return 'none';
      }
      effectiveSteps = params.pathLen;
    } else {
      const computedLen = computeExploreAutoWalkPath(
        dungeon as ExploreAutoWalkDungeonLike,
        tileX,
        tileY,
        SCRATCH_HOVER_CLASSIFY_DIRS,
        null,
        null,
        MAX_EXPLORE_AUTOWALK_STEPS,
        params.corrodeTide,
        true,
      );
      if (computedLen < 2) {
        return 'none';
      }
      effectiveSteps = computedLen;
    }
  }

  // Priority 1: Hazard (visible unresolved encounter, explored visible active trap, or surging 4F tide)
  if (hasVisible && dungeon.visible[idx] === true && Array.isArray(dungeon.encounters)) {
    for (let i = 0; i < dungeon.encounters.length; i += 1) {
      const enc = dungeon.encounters[i];
      if (
        enc != null &&
        enc.resolved !== true &&
        enc.pos != null &&
        enc.pos.x === tileX &&
        enc.pos.y === tileY
      ) {
        return 'hazard';
      }
    }
  }

  if (Array.isArray(dungeon.traps)) {
    for (let i = 0; i < dungeon.traps.length; i += 1) {
      const trap = dungeon.traps[i];
      if (
        trap != null &&
        trap.triggered !== true &&
        trap.disarmed !== true &&
        trap.visible !== false &&
        trap.pos != null &&
        trap.pos.x === tileX &&
        trap.pos.y === tileY
      ) {
        return 'hazard';
      }
    }
  }

  const corrodeTide = params.corrodeTide;
  if (
    corrodeTide != null &&
    typeof corrodeTide === 'object' &&
    Array.isArray(corrodeTide.floodedMask) &&
    corrodeTide.floodedMask[idx] === true &&
    (willCorrodeTideSurgeOnNextStep(corrodeTide, params.floorThemeTurn) ||
      (effectiveSteps > 1 &&
        willCorrodeTideSurgeAfterSteps(corrodeTide, effectiveSteps, params.floorThemeTurn)))
  ) {
    return 'hazard';
  }

  // Priority 2: Explored unlocked stairs / active landmark
  if (
    resolveExploreLandmarkActionAtTile(
      dungeon,
      tileX,
      tileY,
      sanctuaryEnabled,
      vaultEnabled,
      altarEnabled,
      eliteTrialEnabled,
      secretRoomEnabled,
    ) !== null
  ) {
    return 'interact';
  }

  // Priority 3: Reachable safe floor/corridor tile
  return 'safe';
}

function resolvePatrolLanternRenderItems(
  rawLanterns: readonly PatrolLanternNode[] | undefined,
): readonly PatrolLanternRenderItem[] | undefined {
  if (!Array.isArray(rawLanterns) || rawLanterns.length === 0) {
    return undefined;
  }
  const items: PatrolLanternRenderItem[] = [];
  for (let i = 0; i < rawLanterns.length; i += 1) {
    const lantern = rawLanterns[i];
    if (!lantern || typeof lantern !== 'object') {
      continue;
    }
    if (
      !Array.isArray(lantern.route) ||
      lantern.route.length === 0 ||
      typeof lantern.routeIndex !== 'number' ||
      !Number.isFinite(lantern.routeIndex)
    ) {
      continue;
    }
    const len = lantern.route.length;
    const floored = Math.floor(lantern.routeIndex);
    const idx = ((floored % len) + len) % len;
    const pt = lantern.route[idx];
    if (
      !pt ||
      typeof pt.x !== 'number' ||
      typeof pt.y !== 'number' ||
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y)
    ) {
      continue;
    }
    const hasValidRadius =
      typeof lantern.lightRadius === 'number' &&
      Number.isFinite(lantern.lightRadius) &&
      lantern.lightRadius > 0;
    items.push(
      hasValidRadius ? { x: pt.x, y: pt.y, lightRadius: lantern.lightRadius } : { x: pt.x, y: pt.y },
    );
  }
  return items.length > 0 ? items : undefined;
}

function resolveCorrodeTideRenderState(
  rawTide: FloorThemeRuntimeState['corrodeTide'],
  width: number,
  height: number,
): CorrodeTideRenderState | undefined {
  if (!rawTide || typeof rawTide !== 'object') {
    return undefined;
  }
  const phase = rawTide.phase;
  if (phase !== 'calm' && phase !== 'warning' && phase !== 'surge') {
    return undefined;
  }
  const mask = rawTide.floodedMask;
  const expectedCells =
    Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
      ? width * height
      : 0;
  if (!Array.isArray(mask) || (expectedCells > 0 && mask.length < expectedCells)) {
    return undefined;
  }
  return {
    phase,
    floodedMask: mask,
  };
}

function isInBoundsGridPoint(pos: unknown, width: number, height: number): pos is Point {
  if (pos === null || typeof pos !== 'object') {
    return false;
  }
  const pt = pos as { readonly x?: unknown; readonly y?: unknown };
  return (
    typeof pt.x === 'number' &&
    typeof pt.y === 'number' &&
    Number.isInteger(pt.x) &&
    Number.isInteger(pt.y) &&
    pt.x >= 0 &&
    pt.x < width &&
    pt.y >= 0 &&
    pt.y < height
  );
}

export function buildStageDungeonView(
  dungeon: DungeonView,
  floorTheme?: FloorThemeRuntimeState,
  secretRooms?: readonly SecretRoomNode[],
): DungeonRenderView {
  let secretOverrides: Map<number, 'wall' | 'floor'> | null = null;
  let claimedSecretClear: Set<number> | null = null;
  const gridWidth = dungeon.width;
  const gridHeight = dungeon.height;
  if (
    Array.isArray(secretRooms) &&
    secretRooms.length > 0 &&
    Number.isInteger(gridWidth) &&
    Number.isInteger(gridHeight) &&
    gridWidth > 0 &&
    gridHeight > 0
  ) {
    for (let i = 0; i < secretRooms.length; i += 1) {
      const sr = secretRooms[i];
      if (sr === null || sr === undefined || typeof sr !== 'object') {
        continue;
      }
      if (typeof sr.revealed !== 'boolean' || typeof sr.claimed !== 'boolean') {
        continue;
      }
      if (!sr.revealed && !sr.claimed) {
        if (isInBoundsGridPoint(sr.crackedWallPos, gridWidth, gridHeight)) {
          if (secretOverrides === null) {
            secretOverrides = new Map();
          }
          secretOverrides.set(sr.crackedWallPos.y * gridWidth + sr.crackedWallPos.x, 'wall');
        }
      } else if (sr.revealed && !sr.claimed) {
        if (isInBoundsGridPoint(sr.pos, gridWidth, gridHeight)) {
          if (secretOverrides === null) {
            secretOverrides = new Map();
          }
          secretOverrides.set(sr.pos.y * gridWidth + sr.pos.x, 'floor');
        }
      } else if (sr.claimed) {
        if (isInBoundsGridPoint(sr.pos, gridWidth, gridHeight)) {
          if (claimedSecretClear === null) {
            claimedSecretClear = new Set();
          }
          claimedSecretClear.add(sr.pos.y * gridWidth + sr.pos.x);
        }
      }
    }
  }

  const rawCells = Array.isArray(dungeon.cells) ? dungeon.cells : [];
  const cells: DungeonRenderCell[] = [];
  for (let i = 0; i < rawCells.length; i += 1) {
    const cell = rawCells[i];
    if (cell === null || cell === undefined || typeof cell !== 'object') {
      continue;
    }
    const baseMarker =
      cell.marker === 'encounter' ||
      cell.marker === 'boss' ||
      cell.marker === 'vault' ||
      cell.marker === 'trap'
        ? 'none'
        : cell.marker;
    let marker = baseMarker;
    if (cell.fog === 'hidden') {
      if (marker === 'secret') {
        marker = 'none';
      }
    } else if (
      (secretOverrides !== null || claimedSecretClear !== null) &&
      Number.isInteger(cell.x) &&
      Number.isInteger(cell.y) &&
      cell.x >= 0 &&
      cell.x < gridWidth &&
      cell.y >= 0 &&
      cell.y < gridHeight
    ) {
      const idx = cell.y * gridWidth + cell.x;
      const expectedTerrain = secretOverrides?.get(idx);
      if (expectedTerrain === 'wall') {
        if (!cell.walkable && marker === 'none') {
          marker = 'secret';
        }
      } else if (expectedTerrain === 'floor') {
        if (cell.walkable && marker === 'none') {
          marker = 'secret';
        }
      } else if (claimedSecretClear?.has(idx) === true && marker === 'secret') {
        marker = 'none';
      }
    }
    cells.push({
      x: cell.x,
      y: cell.y,
      walkable: cell.walkable,
      fog: cell.fog,
      marker,
      hasLantern: cell.hasLantern,
      ...(typeof cell.isCorridor === 'boolean' ? { isCorridor: cell.isCorridor } : {}),
    });
  }

  const patrolLanterns = resolvePatrolLanternRenderItems(floorTheme?.patrolLanterns);
  const corrodeTide = resolveCorrodeTideRenderState(
    floorTheme?.corrodeTide,
    dungeon.width,
    dungeon.height,
  );

  return {
    floor: dungeon.floor,
    width: dungeon.width,
    height: dungeon.height,
    playerX: dungeon.playerX,
    playerY: dungeon.playerY,
    cells,
    ...(patrolLanterns !== undefined ? { patrolLanterns } : {}),
    ...(corrodeTide !== undefined ? { corrodeTide } : {}),
  };
}

function safeInt(value: number, min = 0): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.round(value));
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

export interface BattleArriveBannerLayout {
  readonly boxLeft: number;
  readonly boxWidth: number;
  readonly directorWidth: number;
  readonly scale: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly translateX: number;
  readonly translateY: number;
}

function buildBattleArriveBannerLayout(
  viewportWidth: number,
  viewportHeight: number,
): BattleArriveBannerLayout {
  const safeW =
    Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : VIEWPORT.width;
  const safeH =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : VIEWPORT.height;
  const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
  const rail = BATTLE_FIXED_ANCHORS.turnOrderRail;
  const plateLeft = plate.cx - plate.width * 0.5;
  // Position Round-1 / Boss-Entry arrive banner in the open upper-left sky clear of all 5 zones:
  // 1) Top whisper bar (Y <= 84) & turnOrderRail (Y = 68±19 -> bottom 87, floor > 96)
  // 2) [2] back-ally sprite top (allyBack.y=222, visual hull top ~185 / head Y>=190)
  // 3) allyFront Round-1 on_enter floater column (X = 385..465, Y = 100..210)
  // 4) foePrimaryPlate (X = 646..914, Y = 104..194)
  // 5) Viewport safePadding (16px)
  const allyFrontFloaterLeft = BATTLE_STAGE_SLOTS.allyFront.x - 45;
  const rightLimit = Math.min(
    safeW - VIEWPORT.safePadding,
    plateLeft - 10,
    allyFrontFloaterLeft - 7,
  );
  const leftLimit = VIEWPORT.safePadding + 2;
  const boxWidth = Math.max(220, rightLimit - leftLimit);
  const boxLeft = Math.max(VIEWPORT.safePadding, rightLimit - boxWidth);
  const centerX = boxLeft + boxWidth * 0.5;

  const scale = BATTLE_ARRIVE_BANNER_SCALE;
  const directorWidth = boxWidth / scale;
  const peakHalfH =
    BATTLE_ARRIVE_BANNER_HALF_HEIGHT * BATTLE_ARRIVE_BANNER_PEAK_SCALE * scale;
  const topFloor = Math.max(rail.y + 28, 96);
  const backAllyVisualTop = BATTLE_STAGE_SLOTS.allyBack.y - BATTLE_BACK_SPRITE_SIZE * 0.44;
  const bottomCeiling = Math.min(
    backAllyVisualTop,
    186,
    BATTLE_STAGE_SLOTS.allyFront.y - SPRITE_SIZES.portrait * 0.5 - 8,
  );
  const minCenterY = Math.ceil(topFloor + peakHalfH);
  const maxCenterY = Math.min(
    Math.floor(bottomCeiling - peakHalfH),
    safeH - VIEWPORT.safePadding - BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
  );
  const centerY =
    minCenterY <= maxCenterY
      ? minCenterY
      : clamp(
          Math.round((topFloor + bottomCeiling) * 0.5),
          VIEWPORT.safePadding + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
          Math.max(
            VIEWPORT.safePadding + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
            safeH - VIEWPORT.safePadding - BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
          ),
        );
  const rawDirectorCy = clamp(
    safeH * 0.42,
    VIEWPORT.safePadding + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
    Math.max(
      VIEWPORT.safePadding + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
      safeH - VIEWPORT.safePadding - BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
    ),
  );
  return {
    boxLeft,
    boxWidth,
    directorWidth,
    scale,
    centerX,
    centerY,
    translateX: boxLeft,
    translateY: centerY - rawDirectorCy * scale,
  };
}

const DEFAULT_BATTLE_ARRIVE_BANNER_LAYOUT: BattleArriveBannerLayout = Object.freeze(
  buildBattleArriveBannerLayout(VIEWPORT.width, VIEWPORT.height),
);

export function computeBattleArriveBannerLayout(
  viewportWidth: number,
  viewportHeight: number,
): BattleArriveBannerLayout {
  if (viewportWidth === VIEWPORT.width && viewportHeight === VIEWPORT.height) {
    return DEFAULT_BATTLE_ARRIVE_BANNER_LAYOUT;
  }
  return buildBattleArriveBannerLayout(viewportWidth, viewportHeight);
}

function buildBossArriveBannerLayout(
  viewportWidth: number,
  viewportHeight: number,
): BattleArriveBannerLayout {
  const safeW =
    Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : VIEWPORT.width;
  const safeH =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : VIEWPORT.height;
  const safePad = VIEWPORT.safePadding;
  const bossHud = resolveBossHudLayout(safeW);
  const bossHudBottom = bossHud.y + bossHud.totalHeightWithCharge;
  const warningStripH = 50;
  const warningTop =
    safeH <= 650
      ? clamp(
          Math.min(Math.round(safeH * 0.42) + 46, safeH - 256 - warningStripH),
          safePad,
          Math.max(safePad, safeH - 256 - warningStripH),
        )
      : clamp(
          Math.round(safeH * 0.42) + 52,
          safePad,
          Math.max(safePad, safeH - 294 - warningStripH),
        );

  const scale = BATTLE_BOSS_ARRIVE_BANNER_SCALE;
  const settledHalfH = BATTLE_ARRIVE_BANNER_HALF_HEIGHT * scale;
  const peakHalfH =
    BATTLE_ARRIVE_BANNER_HALF_HEIGHT * BATTLE_ARRIVE_BANNER_PEAK_SCALE * scale;
  // Centered compact boss tablet strictly below drawBossHudBar (+charge strip) and lifted above
  // front-row sprite midline & drawBossEntranceWarning across both 1280x720 and 1024x640.
  const minCenterY = Math.ceil(bossHudBottom + 41 + settledHalfH);
  const maxCenterY = Math.min(
    Math.floor(warningTop - peakHalfH - 4),
    safeH - safePad - settledHalfH,
  );
  const centerY =
    minCenterY <= maxCenterY
      ? minCenterY
      : clamp(
          Math.round((bossHudBottom + warningTop) * 0.5),
          safePad + settledHalfH,
          Math.max(safePad + settledHalfH, safeH - safePad - settledHalfH),
        );

  const centerX = safeW * 0.5;
  // Compact box trims lateral flanking bars so allyFront, allyBack & foeBack stay 100% clear even at 1.18x peak.
  const maxAvailBoxW = Math.max(160, safeW - safePad * 2);
  const boxWidth = Math.min(maxAvailBoxW, 344 * scale);
  const directorWidth = boxWidth / scale;
  const boxLeft = centerX - boxWidth * 0.5;

  const rawDirectorCy = clamp(
    safeH * 0.42,
    safePad + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
    Math.max(
      safePad + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
      safeH - safePad - BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
    ),
  );

  return {
    boxLeft,
    boxWidth,
    directorWidth,
    scale,
    centerX,
    centerY,
    translateX: boxLeft,
    translateY: centerY - rawDirectorCy * scale,
  };
}

const DEFAULT_BOSS_ARRIVE_BANNER_LAYOUT: BattleArriveBannerLayout = Object.freeze(
  buildBossArriveBannerLayout(VIEWPORT.width, VIEWPORT.height),
);

export function computeBossArriveBannerLayout(
  viewportWidth: number,
  viewportHeight: number,
): BattleArriveBannerLayout {
  if (viewportWidth === VIEWPORT.width && viewportHeight === VIEWPORT.height) {
    return DEFAULT_BOSS_ARRIVE_BANNER_LAYOUT;
  }
  return buildBossArriveBannerLayout(viewportWidth, viewportHeight);
}

export function projectFallbackBattleRewardOffer(state: RunState | null): ShrineOfferView | null {
  if (state === null || state.phase !== 'explore' || state.battleRewardMode !== true) {
    return null;
  }
  const offer = state.pendingBattleReward;
  if (offer === undefined || offer === null || !Array.isArray(offer.relicIds)) {
    return null;
  }
  const encounterId = typeof offer.encounterId === 'string' ? offer.encounterId.trim() : '';
  if (encounterId.length === 0) {
    return null;
  }
  const options: RelicView[] = [];
  const seen = new Set<string>();
  for (const rawId of offer.relicIds) {
    if (typeof rawId !== 'string') {
      continue;
    }
    const id = rawId.trim();
    if (id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const def = RELIC_DEF_BY_ID.get(id);
    options.push({
      id,
      name: def?.name ?? id,
      category: def?.category ?? 'combat',
      upside: def?.upsideSummary ?? '遗物增益生效中',
      downside: def?.downsideSummary ?? '无额外代价',
      charges: null,
      active: true,
    });
  }
  if (options.length === 0) {
    return null;
  }
  return {
    shrineId: `battle_reward:${encounterId}`,
    source: offer.source === 'boss' ? 'boss' : 'elite',
    options,
  };
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width * 0.5, height * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawHaloText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth = 3,
  maxWidth?: number,
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = PALETTE.inkDeep;
  ctx.lineWidth = strokeWidth;
  if (maxWidth !== undefined) {
    ctx.strokeText(text, x, y, maxWidth);
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y, maxWidth);
  } else {
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}

function drawCornerBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  len: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'square';
  ctx.beginPath();
  // Top-left
  ctx.moveTo(x, y + len);
  ctx.lineTo(x, y);
  ctx.lineTo(x + len, y);
  // Top-right
  ctx.moveTo(x + w - len, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + len);
  // Bottom-left
  ctx.moveTo(x, y + h - len);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + len, y + h);
  // Bottom-right
  ctx.moveTo(x + w - len, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w, y + h - len);
  ctx.stroke();
  ctx.restore();
}

interface ResolvedBattleUnits {
  readonly allies: readonly PositionedBattleUnit[];
  readonly foes: readonly PositionedBattleUnit[];
  readonly primaryFoe: UnitView | null;
}

interface BackFoeMiniLayout {
  readonly headerText: string;
  readonly pillW: number;
  readonly pillH: number;
  readonly displayTokens: readonly BackFoeMiniToken[];
  readonly tokenWidths: readonly number[];
  readonly tokensTotalW: number;
}

interface BackFoeMiniFastCacheEntry {
  ctx: CanvasRenderingContext2D;
  intent: EnemyIntentView | null;
  isSelectedTarget: boolean;
  isFrontCleared: boolean;
  backSnipe: boolean | readonly string[];
  posX: number;
  posY: number;
  hp: number;
  maxHp: number;
  shield: number;
  weakness: number;
  hostility: number | null;
  name: string;
  element: ElementId;
  row: UnitView['row'];
  statuses: readonly StatusEffectView[] | undefined;
  bondStatusBadge: UnitView['bondStatusBadge'];
  layout: BackFoeMiniLayout;
  pillX: number;
}

interface BackFoeDeadPlateCacheEntry {
  ctx: CanvasRenderingContext2D;
  name: string;
  posX: number;
  deadLabel: string;
  pillW: number;
  pillX: number;
}

interface RoamerScoutPillRectCacheEntry {
  roamerX: number;
  roamerY: number;
  playerX: number;
  playerY: number;
  roamerCenterX: number;
  roamerCenterY: number;
  tileSize: number;
  hasStatusPill: boolean;
  pillWidth: number;
  pillHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  hasTopBanner: boolean;
  hasRelicToast: boolean;
  hasBottomPromptPill: boolean;
  rect: StageBoxRect;
}

interface PrimaryFoeStatusChip {
  readonly text: string;
  readonly color: string;
}

const MAX_BACK_FOE_MINI_LAYOUT_CACHE = 8;
const MAX_STAGE_TEXT_WIDTH_CACHE = 256;
const AFFIX_IDS_CACHE = new WeakMap<readonly AffixView[], readonly string[]>();
const EMPTY_PRIMARY_FOE_STATUS_CHIPS: readonly PrimaryFoeStatusChip[] = Object.freeze([]);
const PRIMARY_FOE_STATUS_CHIPS_CACHE = new WeakMap<
  readonly StatusEffectView[],
  readonly PrimaryFoeStatusChip[]
>();

function getCachedAffixIds(affixes: readonly AffixView[]): readonly string[] {
  if (affixes.length === 0) {
    return EMPTY_STRING_ARRAY;
  }
  const cached = AFFIX_IDS_CACHE.get(affixes);
  if (cached !== undefined) {
    return cached;
  }
  const ids = affixes.map((a) => a.id);
  AFFIX_IDS_CACHE.set(affixes, ids);
  return ids;
}

function getCachedPrimaryFoeStatusChips(
  statuses: readonly StatusEffectView[] | undefined,
): readonly PrimaryFoeStatusChip[] {
  if (statuses === undefined || statuses.length === 0) {
    return EMPTY_PRIMARY_FOE_STATUS_CHIPS;
  }
  const cached = PRIMARY_FOE_STATUS_CHIPS_CACHE.get(statuses);
  if (cached !== undefined) {
    return cached;
  }
  let chips: PrimaryFoeStatusChip[] | null = null;
  for (let i = 0; i < statuses.length; i += 1) {
    const st = statuses[i];
    if (!st) continue;
    const trimmed = st.shortLabel.trim();
    if (trimmed.length === 0 || !Number.isFinite(st.stacks)) continue;
    const stStacks = Math.floor(st.stacks);
    if (stStacks <= 0) continue;
    const text = `${trimmed}${stStacks}${st.id === 'seal' && stStacks >= 3 ? '↓' : ''}`;
    const color =
      st.tone === 'corrode'
        ? PALETTE.clanCorrode
        : st.tone === 'seal'
          ? PALETTE.amberBright
          : st.tone === 'echo'
            ? PALETTE.clanEcho
            : st.tone === 'ember'
              ? PALETTE.clanEmber
              : PALETTE.dangerCoral;
    if (chips === null) {
      chips = [];
    }
    chips.push({ text, color });
  }
  const result = chips ?? EMPTY_PRIMARY_FOE_STATUS_CHIPS;
  PRIMARY_FOE_STATUS_CHIPS_CACHE.set(statuses, result);
  return result;
}

let lastResolvedBattleRef: BattleView | null = null;
let lastResolvedBattleUnits: ResolvedBattleUnits | null = null;

function resolveBattleUnits(battle: BattleView, cacheResult = true): ResolvedBattleUnits {
  if (lastResolvedBattleRef === battle && lastResolvedBattleUnits !== null) {
    return lastResolvedBattleUnits;
  }
  const battleAllies = Array.isArray(battle.allies) ? battle.allies : EMPTY_UNIT_VIEW_ARRAY;
  const battleFoes = Array.isArray(battle.foes) ? battle.foes : EMPTY_UNIT_VIEW_ARRAY;
  const allies: PositionedBattleUnit[] = [];
  let hasNullishAlly = false;
  for (let i = 0; i < battleAllies.length; i += 1) {
    if (battleAllies[i] == null) {
      hasNullishAlly = true;
      break;
    }
  }
  let frontAllyIdx: number;
  if (!hasNullishAlly) {
    frontAllyIdx = resolveBattleFrontAllyIndex(battleAllies);
  } else {
    const activeAllyIdx = battleAllies.findIndex((u) => u != null && u.isActive);
    const firstLivingAllyIdx =
      activeAllyIdx >= 0 ? activeAllyIdx : battleAllies.findIndex((u) => u != null && u.hp > 0);
    frontAllyIdx =
      firstLivingAllyIdx >= 0 ? firstLivingAllyIdx : battleAllies.findIndex((u) => u != null);
  }

  let allyBackIdx = 0;
  for (let i = 0; i < battleAllies.length; i += 1) {
    const unit = battleAllies[i];
    if (unit == null) {
      continue;
    }
    if (i === frontAllyIdx) {
      allies.push({
        unit,
        slotIndex: i,
        pos: BATTLE_STAGE_SLOTS.allyFront,
        size: SPRITE_SIZES.portrait,
        isFront: true,
      });
    } else {
      const slot =
        BATTLE_STAGE_SLOTS.allyBackSlots[allyBackIdx] ??
        BATTLE_STAGE_SLOTS.allyBackSlots[BATTLE_STAGE_SLOTS.allyBackSlots.length - 1];
      allyBackIdx += 1;
      if (slot !== undefined) {
        allies.push({
          unit,
          slotIndex: i,
          pos: slot,
          size: BATTLE_BACK_SPRITE_SIZE,
          isFront: false,
        });
      }
    }
  }

  const foes: PositionedBattleUnit[] = [];
  const activeLivingFoeIdx = battleFoes.findIndex((u) => u != null && u.isActive && u.hp > 0);
  const frontLivingFoeIdx = battleFoes.findIndex((u) => u != null && u.row === 'front' && u.hp > 0);
  const anyLivingFoeIdx = battleFoes.findIndex((u) => u != null && u.hp > 0);
  const activeFoeIdx = battleFoes.findIndex((u) => u != null && u.isActive);
  const frontFoeIdx =
    activeLivingFoeIdx >= 0
      ? activeLivingFoeIdx
      : frontLivingFoeIdx >= 0
        ? frontLivingFoeIdx
        : anyLivingFoeIdx >= 0
          ? anyLivingFoeIdx
          : activeFoeIdx >= 0
            ? activeFoeIdx
            : battleFoes.findIndex((u) => u != null);

  let primaryFoe: UnitView | null = null;
  let foeBackIdx = 0;
  for (let i = 0; i < battleFoes.length; i += 1) {
    const unit = battleFoes[i];
    if (unit == null) {
      continue;
    }
    if (i === frontFoeIdx) {
      primaryFoe = unit;
      foes.push({
        unit,
        slotIndex: i,
        pos: BATTLE_STAGE_SLOTS.foeFront,
        size: SPRITE_SIZES.portrait,
        isFront: true,
      });
    } else {
      const slot =
        BATTLE_STAGE_SLOTS.foeBackSlots[foeBackIdx] ??
        BATTLE_STAGE_SLOTS.foeBackSlots[BATTLE_STAGE_SLOTS.foeBackSlots.length - 1];
      foeBackIdx += 1;
      if (slot !== undefined) {
        foes.push({
          unit,
          slotIndex: i,
          pos: slot,
          size: BATTLE_BACK_SPRITE_SIZE,
          isFront: false,
        });
      }
    }
  }

  const resolved: ResolvedBattleUnits = { allies, foes, primaryFoe };
  if (cacheResult) {
    lastResolvedBattleRef = battle;
    lastResolvedBattleUnits = resolved;
  }
  return resolved;
}

function traceOctagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  chamferX: number,
  chamferY: number,
  scaleX: number,
  scaleY: number,
  offsetY: number,
): void {
  const ox = rx * scaleX;
  const oy = ry * scaleY;
  const cxChamfer = chamferX * scaleX;
  const cyChamfer = chamferY * scaleY;
  const py = cy + offsetY;
  ctx.beginPath();
  ctx.moveTo(cx - cxChamfer, py - oy);
  ctx.lineTo(cx + cxChamfer, py - oy);
  ctx.lineTo(cx + ox, py - cyChamfer);
  ctx.lineTo(cx + ox, py + cyChamfer);
  ctx.lineTo(cx + cxChamfer, py + oy);
  ctx.lineTo(cx - cxChamfer, py + oy);
  ctx.lineTo(cx - ox, py + cyChamfer);
  ctx.lineTo(cx - ox, py - cyChamfer);
  ctx.closePath();
}

function drawOctagonalPlinth(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  isFront: boolean,
): void {
  const chamferX = rx * 0.56;
  const chamferY = ry * 0.56;

  ctx.save();
  // Ground shadow
  traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 1.08, 1.12, 6);
  ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.72);
  ctx.fill();

  // Carved stone base thickness
  traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 1, 1, 4);
  ctx.fillStyle = PALETTE.inkDeep;
  ctx.fill();

  // Top face
  traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 1, 1, 0);
  ctx.fillStyle = withAlpha(PALETTE.bgPanel, isFront ? 0.94 : 0.84);
  ctx.fill();
  ctx.strokeStyle = withAlpha(PALETTE.allyTeal, isFront ? 0.92 : 0.65);
  ctx.lineWidth = isFront ? 2 : 1.4;
  ctx.stroke();

  // Inner carved jade ring
  traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 0.76, 0.74, 0);
  ctx.strokeStyle = withAlpha(PALETTE.jadeMid, isFront ? 0.62 : 0.42);
  ctx.lineWidth = 1;
  ctx.stroke();

  // Subtle ally chevron marker on front rim for shape redundancy
  if (isFront) {
    ctx.fillStyle = withAlpha(PALETTE.allyTeal, 0.88);
    ctx.beginPath();
    ctx.moveTo(cx, cy + ry - 2);
    ctx.lineTo(cx + 6, cy + ry - 8);
    ctx.lineTo(cx - 6, cy + ry - 8);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function traceDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  scaleX: number,
  scaleY: number,
  offsetY: number,
): void {
  const ox = rx * scaleX;
  const oy = ry * scaleY;
  const py = cy + offsetY;
  ctx.beginPath();
  ctx.moveTo(cx, py - oy);
  ctx.lineTo(cx + ox, py);
  ctx.lineTo(cx, py + oy);
  ctx.lineTo(cx - ox, py);
  ctx.closePath();
}

function drawDiamondPlinth(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  isFront: boolean,
  isBoss: boolean,
): void {
  ctx.save();
  // Ground shadow
  traceDiamond(ctx, cx, cy, rx, ry, 1.1, 1.14, 6);
  ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.72);
  ctx.fill();

  // Boss aura ring
  if (isBoss) {
    traceDiamond(ctx, cx, cy, rx, ry, 1.16, 1.18, 0);
    ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, 0.42);
    ctx.lineWidth = 1.5;
    ctx.setLineDash(DASH_RETICLE_WIDE);
    ctx.stroke();
    ctx.setLineDash(DASH_EMPTY);
  }

  // Stone base thickness
  traceDiamond(ctx, cx, cy, rx, ry, 1, 1, 4);
  ctx.fillStyle = PALETTE.inkDeep;
  ctx.fill();

  // Top face
  traceDiamond(ctx, cx, cy, rx, ry, 1, 1, 0);
  ctx.fillStyle = withAlpha(PALETTE.bgPanel, isFront ? 0.94 : 0.84);
  ctx.fill();
  ctx.strokeStyle = withAlpha(
    isBoss ? PALETTE.amberBright : PALETTE.foeOchre,
    isFront ? 0.94 : 0.65,
  );
  ctx.lineWidth = isFront ? 2 : 1.4;
  ctx.stroke();

  // Inner carved facet
  traceDiamond(ctx, cx, cy, rx, ry, 0.72, 0.7, 0);
  ctx.strokeStyle = withAlpha(PALETTE.foeOchre, isFront ? 0.56 : 0.36);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawCuePill(
  ctx: CanvasRenderingContext2D,
  px: number,
  pillY: number,
  pw: number,
  pillH: number,
  text: string,
  color: string,
): void {
  traceRoundedRect(ctx, px, pillY, pw, pillH, 3);
  ctx.fillStyle = 'rgba(11, 15, 26, 0.92)';
  ctx.fill();
  ctx.strokeStyle = withAlpha(color, 0.88);
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.fillRect(px + 1, pillY + 1, 3, pillH - 2);

  drawHaloText(
    ctx,
    text,
    px + pw * 0.5 + 1,
    pillY + pillH * 0.5 + 0.5,
    color,
    2,
    pw - 10,
  );
}

/**
 * Reconstructs the pre-run meta baseline prior to calling `settleRunToMeta` /
 * `commitSettledRunToStorage`.
 *
 * Mid-run crash-safe persistence (`mergeMetaFromRun`) eagerly writes newly bound
 * codex species, best floor, and collected relics into `this.metaProgress`. Passing
 * that mutated snapshot directly into `settleRunToMeta` collapses `after - before`
 * and hides real M3 unlocks (`lastRunUnlocks`). Rewinding ONLY this run's
 * `newlyPactedSpeciesIds` (guaranteed `pactedCount === 0` before the run, persisted
 * across mid-run browser reloads inside `RunState`) plus pre-run floor/relic snapshots
 * lets `settleRunToMeta` monotonically re-merge `terminalState` and emit the exact
 * unlocks crossed during this run.
 */
const UNSAFE_CODEX_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function deriveEmbarkSeed(baseSeed: number, runsAttempted: number): number {
  const safeBase = Number.isFinite(baseSeed) ? (Math.floor(baseSeed) >>> 0) || 1 : DEFAULT_SEED;
  const safeRuns =
    Number.isFinite(runsAttempted) && runsAttempted > 0 ? Math.floor(runsAttempted) : 0;
  if (safeRuns === 0) {
    return safeBase;
  }
  const span = 0xffffffff;
  const baseOffset = (safeBase - 1) % span;
  const runOffset = safeRuns % span;
  return 1 + ((baseOffset + runOffset) % span);
}

export function buildChronicleSummaryForMeta(
  meta: MetaProgress | null | undefined,
): MetaChronicleSummary {
  return summarizeMetaChronicle(meta ?? null, CONTENT_PACK);
}

const SPECIES_NAME_BY_ID: ReadonlyMap<string, string> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.name]),
);

export function buildPreRunSettlementBaseline(
  currentMeta: MetaProgress | null,
  terminalState: RunState,
  preRunBestFloor: number | null = null,
  preRunUnlockedRelicIds: readonly string[] | null = null,
  extraRewindSpeciesIds: readonly string[] = [],
): MetaProgress | null {
  if (currentMeta === null) {
    return null;
  }

  const rewindIds = new Set<string>();
  for (const rawId of terminalState.stats.newlyPactedSpeciesIds) {
    if (
      typeof rawId === 'string' &&
      rawId.length > 0 &&
      !UNSAFE_CODEX_KEYS.has(rawId) &&
      (terminalState.codex.entries[rawId]?.pactedCount ?? 0) > 0
    ) {
      rewindIds.add(rawId);
    }
  }
  for (const rawId of extraRewindSpeciesIds) {
    if (
      typeof rawId === 'string' &&
      rawId.length > 0 &&
      !UNSAFE_CODEX_KEYS.has(rawId) &&
      (terminalState.codex.entries[rawId]?.pactedCount ?? 0) > 0
    ) {
      rewindIds.add(rawId);
    }
  }

  let baselineCodex: CodexSnapshot = currentMeta.codex;
  if (rewindIds.size > 0) {
    const nextEntries: Record<string, CodexSnapshot['entries'][string]> = {};
    let pactedCount = 0;
    for (const [speciesId, entry] of Object.entries(currentMeta.codex.entries)) {
      if (UNSAFE_CODEX_KEYS.has(speciesId)) {
        continue;
      }
      if (rewindIds.has(speciesId) && entry.pactedCount > 0) {
        nextEntries[speciesId] = {
          ...entry,
          pactedCount: 0,
        };
      } else {
        nextEntries[speciesId] = entry;
        if (entry.pactedCount > 0) {
          pactedCount += 1;
        }
      }
    }
    const totalSpecies = Math.max(1, currentMeta.codex.totalSpeciesCount);
    baselineCodex = {
      ...currentMeta.codex,
      entries: nextEntries,
      pactedSpeciesCount: pactedCount,
      globalBonusBp: Math.min(1000, Math.floor((pactedCount * 1000) / totalSpecies)),
    };
  }

  const rawFloor =
    typeof terminalState.floor === 'number' && Number.isFinite(terminalState.floor)
      ? Math.floor(terminalState.floor)
      : 1;
  const rawMaxFloor =
    typeof terminalState.stats?.maxFloorReached === 'number' &&
    Number.isFinite(terminalState.stats.maxFloorReached)
      ? Math.floor(terminalState.stats.maxFloorReached)
      : rawFloor;
  const terminalFloor = Math.min(1000, Math.max(1, rawFloor, rawMaxFloor));
  const bestFloor =
    preRunBestFloor !== null &&
    Number.isFinite(preRunBestFloor) &&
    preRunBestFloor >= 0 &&
    currentMeta.bestFloor <= terminalFloor
      ? Math.min(currentMeta.bestFloor, Math.floor(preRunBestFloor))
      : currentMeta.bestFloor;

  const terminalRelicIds = new Set<string>(
    Array.isArray(terminalState.relics)
      ? terminalState.relics
          .filter((r) => r != null && typeof r.id === 'string')
          .map((r) => r.id)
      : [],
  );
  const preRunRelicSet =
    preRunUnlockedRelicIds !== null ? new Set<string>(preRunUnlockedRelicIds) : null;
  const unlockedRelicIds =
    preRunRelicSet !== null
      ? currentMeta.unlockedRelicIds.filter(
          (id) => preRunRelicSet.has(id) || !terminalRelicIds.has(id),
        )
      : currentMeta.unlockedRelicIds;

  return {
    ...currentMeta,
    codex: baselineCodex,
    bestFloor,
    unlockedRelicIds,
  };
}

const PREWARM_ELITE_TRIAL_FALLBACK_PAIRS: Readonly<
  Record<EliteTrialKind, readonly [string, string]>
> = {
  iron_gauntlet: ['wild_seal_01', 'wild_corrode_01'],
  ember_crucible: ['wild_ember_01', 'wild_corrode_01'],
  echo_duel: ['wild_echo_01', 'wild_seal_01'],
};

interface PrewarmBossPhaseSpec {
  readonly archetypeId: string;
  readonly floor: number;
  readonly minFloor?: number;
  readonly encounterIds: readonly string[];
  readonly leadSpeciesIds: readonly string[];
  readonly summonSpeciesIds: readonly string[];
  readonly shiftElements: readonly ElementId[];
}

// Read-only mirror of src/sim/boss/registry.ts summon species & phaseTransitions[].shiftElementTo
// (enforced by tests/r57-floor-prewarm-perf.test.ts) to avoid forbidden deep imports into ../sim/boss/*
// from src/scenes/ExploreScene.ts.
const PREWARM_BOSS_PHASE_SPECS: readonly PrewarmBossPhaseSpec[] = [
  {
    archetypeId: 'f3_abyss',
    floor: 3,
    encounterIds: ['enc_f3_boss_abyss'],
    leadSpeciesIds: ['corrode_abyss'],
    summonSpeciesIds: ['corrode_silt'],
    shiftElements: [],
  },
  {
    archetypeId: 'f3_kiln',
    floor: 3,
    encounterIds: ['enc_f3_boss_kiln'],
    leadSpeciesIds: ['ember_kiln'],
    summonSpeciesIds: [],
    shiftElements: ['fire'],
  },
  {
    archetypeId: 'f3_fume',
    floor: 3,
    encounterIds: ['enc_f3_boss_fume'],
    leadSpeciesIds: ['corrode_fume'],
    summonSpeciesIds: ['corrode_moss'],
    shiftElements: [],
  },
  {
    archetypeId: 'f5_warden_brazier',
    floor: 5,
    minFloor: 5,
    encounterIds: ['enc_f5_elite_warden_brazier', 'enc_f5_boss_warden_brazier'],
    leadSpeciesIds: ['ember_brazier'],
    summonSpeciesIds: ['ember_candle'],
    shiftElements: ['fire', 'earth'],
  },
  {
    archetypeId: 'f5_abyss_fume',
    floor: 5,
    minFloor: 5,
    encounterIds: ['enc_f5_elite_abyss_fume', 'enc_f5_boss_abyss_fume'],
    leadSpeciesIds: ['corrode_fume'],
    summonSpeciesIds: ['corrode_moss'],
    shiftElements: ['water', 'wood'],
  },
];

function matchesPrewarmBossFloor(spec: PrewarmBossPhaseSpec, floor: number): boolean {
  if (spec.minFloor !== undefined) {
    return floor >= spec.minFloor;
  }
  return spec.floor === floor;
}

function resolvePrewarmBossPhaseSpecByArchetypeId(
  archetypeId: unknown,
): PrewarmBossPhaseSpec | undefined {
  if (typeof archetypeId !== 'string') {
    return undefined;
  }
  const normalized = archetypeId.trim();
  if (normalized.length === 0) {
    return undefined;
  }
  for (const spec of PREWARM_BOSS_PHASE_SPECS) {
    if (spec.archetypeId === normalized) {
      return spec;
    }
  }
  return undefined;
}

function resolvePrewarmBossPhaseSpec(
  floor: number,
  encounterId: string,
  leadSpeciesId: string,
): PrewarmBossPhaseSpec | undefined {
  if (!Number.isSafeInteger(floor) || floor < 1) {
    return undefined;
  }
  const normalizedEncounterId = encounterId.trim();
  const normalizedLeadSpeciesId = leadSpeciesId.trim();

  if (normalizedEncounterId.length > 0) {
    for (const spec of PREWARM_BOSS_PHASE_SPECS) {
      if (
        matchesPrewarmBossFloor(spec, floor) &&
        spec.encounterIds.includes(normalizedEncounterId)
      ) {
        return spec;
      }
    }
  }

  if (normalizedLeadSpeciesId.length > 0) {
    for (const spec of PREWARM_BOSS_PHASE_SPECS) {
      if (
        matchesPrewarmBossFloor(spec, floor) &&
        spec.leadSpeciesIds.includes(normalizedLeadSpeciesId)
      ) {
        return spec;
      }
    }
  }

  return undefined;
}

function comparePrewarmCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isUnsafePrewarmKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isValidPrewarmEliteTrialKind(kind: unknown): kind is EliteTrialKind {
  return kind === 'iron_gauntlet' || kind === 'ember_crucible' || kind === 'echo_duel';
}

function matchesPrewarmEliteTrialPrimaryClan(species: SpeciesDef, kind: EliteTrialKind): boolean {
  if (kind === 'iron_gauntlet') {
    return species.clan === 'seal';
  }
  if (kind === 'ember_crucible') {
    return species.clan === 'ember';
  }
  return species.clan === 'echo';
}

function matchesPrewarmEliteTrialAffinity(species: SpeciesDef, kind: EliteTrialKind): boolean {
  if (kind === 'iron_gauntlet') {
    return species.clan === 'seal' || species.element === 'metal' || species.element === 'earth';
  }
  if (kind === 'ember_crucible') {
    return species.clan === 'ember' || species.element === 'fire';
  }
  return species.clan === 'echo' || species.element === 'metal' || species.element === 'water';
}

function hashPrewarmEncounterSelectionUint32(
  seed: number,
  floor: number,
  encounterId: string,
  tier: string,
): number {
  let h = 0x811c9dc5;
  const mixUint32 = (value: number): void => {
    const u = value >>> 0;
    h = Math.imul(h ^ (u & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 8) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 16) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 24) & 0xff), 0x01000193) >>> 0;
  };
  const mixString = (text: string): void => {
    mixUint32(text.length);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      h = Math.imul(h ^ (code & 0xff), 0x01000193) >>> 0;
      h = Math.imul(h ^ ((code >>> 8) & 0xff), 0x01000193) >>> 0;
    }
  };
  mixUint32(Number.isFinite(seed) ? (seed | 0) >>> 0 : 0);
  mixUint32(Number.isFinite(floor) ? (floor | 0) >>> 0 : 0);
  mixString(encounterId);
  mixString(tier);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function resolvePrewarmEffectiveEncounterFloor(
  floorIndex: number,
  content: ContentPack,
  tierFilter?: EncounterTier,
): number {
  let maxEncounterFloor = -Infinity;
  for (const entry of content.encounters) {
    if (entry == null || (tierFilter !== undefined && entry.tier !== tierFilter)) {
      continue;
    }
    const speciesId = typeof entry.speciesId === 'string' ? entry.speciesId.trim() : '';
    if (
      speciesId.length === 0 ||
      !Number.isFinite(entry.weight) ||
      entry.weight <= 0 ||
      !Number.isFinite(entry.floorMin) ||
      !Number.isFinite(entry.floorMax)
    ) {
      continue;
    }
    if (floorIndex >= entry.floorMin && floorIndex <= entry.floorMax) {
      return floorIndex;
    }
    if (entry.floorMax > maxEncounterFloor) {
      maxEncounterFloor = entry.floorMax;
    }
  }
  return Number.isFinite(maxEncounterFloor)
    ? Math.min(floorIndex, maxEncounterFloor)
    : floorIndex;
}

function resolveMatchedFloorEncounterDefsForPrewarm(
  encounter: EncounterNode,
  floor: number,
  effectiveFloor: number,
  content: ContentPack,
): readonly FloorEncounterEntry[] {
  const leadId = encounter.speciesId.trim();
  if (leadId.length === 0 || content.encounters.length === 0) {
    return [];
  }
  const onFloor: FloorEncounterEntry[] = [];
  for (const entry of content.encounters) {
    if (
      entry == null ||
      typeof entry.speciesId !== 'string' ||
      !Number.isFinite(entry.weight) ||
      entry.weight <= 0 ||
      !Number.isFinite(entry.floorMin) ||
      !Number.isFinite(entry.floorMax)
    ) {
      continue;
    }
    if (
      entry.floorMin <= effectiveFloor &&
      effectiveFloor <= entry.floorMax &&
      entry.speciesId.trim() === leadId
    ) {
      onFloor.push(entry);
    }
  }

  const exact = onFloor.filter((entry) => entry.tier === encounter.tier);
  if (exact.length > 0) {
    return exact;
  }

  if (encounter.tier === 'boss') {
    const eliteFallback = onFloor.filter((entry) => entry.tier === 'elite');
    if (eliteFallback.length > 0) {
      return eliteFallback;
    }
    const clampedBossFloor = resolvePrewarmEffectiveEncounterFloor(floor, content, 'boss');
    if (clampedBossFloor !== effectiveFloor) {
      const clampedBossEntries = content.encounters.filter(
        (entry) =>
          entry != null &&
          entry.tier === 'boss' &&
          typeof entry.speciesId === 'string' &&
          entry.speciesId.trim() === leadId &&
          Number.isFinite(entry.weight) &&
          entry.weight > 0 &&
          entry.floorMin <= clampedBossFloor &&
          clampedBossFloor <= entry.floorMax,
      );
      if (clampedBossEntries.length > 0) {
        return clampedBossEntries;
      }
    }
    const commonFallback = onFloor.filter((entry) => entry.tier === 'common');
    if (commonFallback.length > 0) {
      return commonFallback;
    }
  }

  return onFloor.filter(
    (entry) =>
      typeof entry.partnerSpeciesId === 'string' && entry.partnerSpeciesId.trim().length > 0,
  );
}

function resolvePrewarmEliteTrialEnemyPair(
  trial: EliteTrialNode,
  floor: number,
  seed: number,
  effectiveFloor: number,
  content: ContentPack,
): readonly [string, string] | null {
  if (
    trial == null ||
    typeof trial.id !== 'string' ||
    !isValidPrewarmEliteTrialKind(trial.kind)
  ) {
    return null;
  }
  if (content.species.length === 0 && content.encounters.length === 0) {
    return PREWARM_ELITE_TRIAL_FALLBACK_PAIRS[trial.kind];
  }

  const speciesById = new Map<string, SpeciesDef>();
  const sortedSpecies = [...content.species]
    .filter(
      (sp) =>
        sp != null &&
        typeof sp.id === 'string' &&
        sp.id.trim().length > 0 &&
        !isUnsafePrewarmKey(sp.id.trim()),
    )
    .sort((a, b) => comparePrewarmCodeUnits(a.id.trim(), b.id.trim()));
  for (const sp of sortedSpecies) {
    const trimmed = sp.id.trim();
    if (!speciesById.has(trimmed)) {
      speciesById.set(trimmed, sp);
    }
  }

  const floorEliteSet = new Set<string>();
  const floorNonBossSet = new Set<string>();
  for (const entry of content.encounters) {
    if (
      entry == null ||
      entry.tier === 'boss' ||
      effectiveFloor < entry.floorMin ||
      effectiveFloor > entry.floorMax ||
      typeof entry.speciesId !== 'string' ||
      !Number.isFinite(entry.weight) ||
      entry.weight <= 0
    ) {
      continue;
    }
    const id = entry.speciesId.trim();
    if (id.length === 0 || isUnsafePrewarmKey(id)) {
      continue;
    }
    const sp = speciesById.get(id);
    if (sp?.rarity === 'boss') {
      continue;
    }
    floorNonBossSet.add(id);
    if (entry.tier === 'elite') {
      floorEliteSet.add(id);
    }
  }

  const floorEliteIds = [...floorEliteSet].sort(comparePrewarmCodeUnits);
  const floorNonBossIds = [...floorNonBossSet].sort(comparePrewarmCodeUnits);
  const allNonBossIds = [...speciesById.entries()]
    .filter(([, sp]) => sp.rarity !== 'boss')
    .map(([id]) => id)
    .sort(comparePrewarmCodeUnits);
  const allSpeciesIds = [...speciesById.keys()].sort(comparePrewarmCodeUnits);

  const filterByPrimaryClan = (ids: readonly string[]): readonly string[] =>
    ids.filter((id) => {
      const sp = speciesById.get(id);
      return sp !== undefined && matchesPrewarmEliteTrialPrimaryClan(sp, trial.kind);
    });
  const filterByAffinity = (ids: readonly string[]): readonly string[] =>
    ids.filter((id) => {
      const sp = speciesById.get(id);
      return sp !== undefined && matchesPrewarmEliteTrialAffinity(sp, trial.kind);
    });

  const prioritizedPools: readonly (readonly string[])[] = [
    filterByPrimaryClan(floorEliteIds),
    filterByAffinity(floorEliteIds),
    filterByPrimaryClan(floorNonBossIds),
    filterByAffinity(floorNonBossIds),
    floorEliteIds,
    floorNonBossIds,
    filterByPrimaryClan(allNonBossIds),
    filterByAffinity(allNonBossIds),
    allNonBossIds,
    allSpeciesIds,
  ];

  let leadSpeciesId: string | undefined;
  for (const pool of prioritizedPools) {
    if (pool.length > 0) {
      const roll = hashPrewarmEncounterSelectionUint32(seed, floor, `${trial.id}:lead`, trial.kind);
      leadSpeciesId = pool[roll % pool.length];
      break;
    }
  }
  if (leadSpeciesId === undefined) {
    return PREWARM_ELITE_TRIAL_FALLBACK_PAIRS[trial.kind];
  }

  let partnerSpeciesId: string | undefined;
  for (const pool of prioritizedPools) {
    const distinct = pool.filter((id) => id !== leadSpeciesId);
    if (distinct.length > 0) {
      const roll = hashPrewarmEncounterSelectionUint32(
        seed,
        floor,
        `${trial.id}:partner`,
        trial.kind,
      );
      partnerSpeciesId = distinct[roll % distinct.length];
      break;
    }
  }
  return [leadSpeciesId, partnerSpeciesId ?? leadSpeciesId];
}

/**
 * Collects ONLY the actual species that can appear in battle on the current floor in strict
 * priority order (party -> active battle -> actual floor encounters + matched partners/slots +
 * boss phase summons -> unresolved elite trial pairs) so floor descent prewarm stays bounded
 * strictly below the 32-entry `railSpriteCache` cap without blanket floor-pool scanning.
 */
export function collectFloorPrewarmCreatureSpecs(
  runState: RunState | null,
  fallbackBattleVm: UiViewModel['battle'] | null = null,
  content: ContentPack = CONTENT_PACK,
): CreatureRenderSpec[] {
  const specs: CreatureRenderSpec[] = [];
  const seenSpec = new Set<string>();
  const addSpeciesSpec = (
    speciesId: unknown,
    facing: 'right' | 'left',
    isBoss = false,
    elementOverride?: ElementId,
  ): void => {
    if (typeof speciesId !== 'string') {
      return;
    }
    const trimmedId = speciesId.trim();
    if (trimmedId.length === 0) {
      return;
    }
    const visual = resolveVisualClanForSpecies(trimmedId, content);
    const resolvedElement: ElementId =
      typeof elementOverride === 'string' && isValidElementId(elementOverride)
        ? elementOverride
        : visual.element;
    const key = `${trimmedId}|${visual.clan}|${resolvedElement}|${facing}|${isBoss ? 1 : 0}`;
    if (seenSpec.has(key)) {
      return;
    }
    seenSpec.add(key);
    specs.push({
      speciesId: trimmedId,
      clan: visual.clan,
      element: resolvedElement,
      facing,
      isBoss,
    });
  };

  const addBossPhasePrewarm = (bossSpec: PrewarmBossPhaseSpec | undefined): void => {
    if (bossSpec === undefined) {
      return;
    }
    for (const summonSpeciesId of bossSpec.summonSpeciesIds) {
      addSpeciesSpec(summonSpeciesId, 'left', false);
    }
    for (const shiftElement of bossSpec.shiftElements) {
      for (const leadSpeciesId of bossSpec.leadSpeciesIds) {
        addSpeciesSpec(leadSpeciesId, 'left', true, shiftElement);
      }
    }
  };

  if (runState !== null) {
    const floor =
      typeof runState.floor === 'number' && Number.isFinite(runState.floor)
        ? Math.max(1, Math.floor(runState.floor))
        : 1;
    const seed =
      typeof runState.seed === 'number' && Number.isFinite(runState.seed) ? runState.seed : 0;
    const effectiveFloor = resolvePrewarmEffectiveEncounterFloor(floor, content);

    // Priority 1: Live party members
    if (Array.isArray(runState.party?.members)) {
      for (const member of runState.party.members) {
        if (member == null || typeof member.speciesId !== 'string') {
          continue;
        }
        addSpeciesSpec(member.speciesId, 'right', false);
      }
    }

    // Priority 2: Currently active battle enemies (mid-battle load/restore) + active boss summons
    if (runState.battle != null && Array.isArray(runState.battle.enemies)) {
      const battle = runState.battle;
      const battleBossUid =
        typeof battle.bossState?.bossUid === 'string' ? battle.bossState.bossUid : null;
      for (let idx = 0; idx < battle.enemies.length; idx += 1) {
        const enemy = battle.enemies[idx];
        if (enemy == null || typeof enemy.speciesId !== 'string') {
          continue;
        }
        const explicitIsBoss = Boolean((enemy as { isBoss?: unknown }).isBoss);
        const enemyIsBoss =
          explicitIsBoss ||
          (battle.isBoss === true &&
            (battleBossUid !== null ? enemy.uid === battleBossUid : idx === 0));
        const liveElement =
          typeof enemy.element === 'string' && isValidElementId(enemy.element)
            ? enemy.element
            : undefined;
        addSpeciesSpec(enemy.speciesId, 'left', enemyIsBoss, liveElement);
      }
      if (battle.isBoss === true) {
        if (battle.bossState?.archetypeId !== undefined) {
          addBossPhasePrewarm(
            resolvePrewarmBossPhaseSpecByArchetypeId(battle.bossState.archetypeId),
          );
        }
        const leadEnemySpecies =
          typeof battle.enemies[0]?.speciesId === 'string' ? battle.enemies[0].speciesId : '';
        const battleEncounterId =
          typeof battle.encounterId === 'string' ? battle.encounterId : '';
        addBossPhasePrewarm(
          resolvePrewarmBossPhaseSpec(floor, battleEncounterId, leadEnemySpecies),
        );
      }
    }

    // Priority 3: Actual unresolved floor encounters + matched partner/enemySlots + boss phase summons
    const unresolvedEncounters: EncounterNode[] = [];
    if (Array.isArray(runState.dungeon?.encounters)) {
      for (const enc of runState.dungeon.encounters) {
        if (enc == null || enc.resolved === true || typeof enc.speciesId !== 'string') {
          continue;
        }
        unresolvedEncounters.push(enc);
        addSpeciesSpec(enc.speciesId, 'left', enc.tier === 'boss');
      }
    }

    for (const enc of unresolvedEncounters) {
      const encIsBoss = enc.tier === 'boss';
      const leadId = enc.speciesId.trim();
      const matchedDefs = resolveMatchedFloorEncounterDefsForPrewarm(
        enc,
        floor,
        effectiveFloor,
        content,
      );
      for (const encDef of matchedDefs) {
        if (typeof encDef.partnerSpeciesId === 'string') {
          addSpeciesSpec(encDef.partnerSpeciesId, 'left', false);
        }
        if (Array.isArray(encDef.enemySlots)) {
          for (const slot of encDef.enemySlots) {
            if (slot == null || typeof slot.speciesId !== 'string') {
              continue;
            }
            const slotIsBoss = encIsBoss && slot.speciesId.trim() === leadId;
            addSpeciesSpec(slot.speciesId, 'left', slotIsBoss);
          }
        }
        if (encIsBoss) {
          const defEncounterId =
            typeof encDef.encounterId === 'string' ? encDef.encounterId : '';
          addBossPhasePrewarm(resolvePrewarmBossPhaseSpec(floor, defEncounterId, leadId));
        }
      }
      if (encIsBoss) {
        const nodeId = typeof enc.id === 'string' ? enc.id : '';
        addBossPhasePrewarm(resolvePrewarmBossPhaseSpec(floor, nodeId, leadId));
        addBossPhasePrewarm(resolvePrewarmBossPhaseSpec(floor, '', leadId));
      }
    }

    // Priority 4: Unresolved elite trials (exact deterministic pair per trial)
    if (Array.isArray(runState.dungeon?.eliteTrials)) {
      for (const trial of runState.dungeon.eliteTrials) {
        if (trial == null || trial.resolved === true) {
          continue;
        }
        const pair = resolvePrewarmEliteTrialEnemyPair(
          trial,
          floor,
          seed,
          effectiveFloor,
          content,
        );
        if (pair !== null) {
          addSpeciesSpec(pair[0], 'left', false);
          addSpeciesSpec(pair[1], 'left', false);
        }
      }
    }
  } else if (fallbackBattleVm !== null) {
    if (Array.isArray(fallbackBattleVm.allies)) {
      for (const ally of fallbackBattleVm.allies) {
        if (ally != null && typeof ally.speciesId === 'string') {
          addSpeciesSpec(ally.speciesId, 'right', false);
        }
      }
    }
    if (Array.isArray(fallbackBattleVm.foes)) {
      for (const foe of fallbackBattleVm.foes) {
        if (foe != null && typeof foe.speciesId === 'string') {
          const foeElement =
            typeof foe.element === 'string' && isValidElementId(foe.element)
              ? foe.element
              : undefined;
          addSpeciesSpec(foe.speciesId, 'left', Boolean(foe.isBoss), foeElement);
        }
      }
    }
  }

  return specs;
}

/**
 * ExploreScene autosave policy: keeps 15-tile held corridor traversal (~2.2s) 100%
 * hitch-free at 60Hz while guaranteeing bounded crash-safety backstops at 20 steps
 * or 2500ms during sustained movement.
 */
export const EXPLORE_AUTOSAVE_POLICY: ResolvedAutosavePolicyConfig = Object.freeze({
  ...DEFAULT_AUTOSAVE_POLICY,
  maxDirtySteps: 20,
});

export type RunReplayUnavailableReason =
  | 'preview_mode'
  | 'awaiting_embark'
  | 'resumed_mid_run'
  | 'state_replaced'
  | 'input_limit_exceeded'
  | 'recorder_error'
  | 'disposed';

export interface RunReplayStatus {
  readonly available: boolean;
  readonly frameCount: number;
  readonly reason: RunReplayUnavailableReason | null;
}

export type ExportRunReplayResult =
  | {
      readonly ok: true;
      readonly code: string;
      readonly log: ReplayLogV1;
      readonly frameCount: number;
      readonly finalStateHash: string;
    }
  | {
      readonly ok: false;
      readonly reason: RunReplayUnavailableReason | string;
    };

export type VerifyRunReplayResult =
  | {
      readonly ok: true;
      readonly log: ReplayLogV1;
      readonly verification: ReplayVerificationResult;
    }
  | {
      readonly ok: false;
      readonly stage: 'decode' | 'verify';
      readonly reason: string;
      readonly log?: ReplayLogV1;
      readonly verification?: ReplayVerificationResult;
    };

function normalizeMetaProgressCodexForPack(
  meta: MetaProgress,
  authoritativeTotal: number,
): MetaProgress {
  const codex = meta.codex;
  if (!Number.isSafeInteger(authoritativeTotal) || authoritativeTotal < 1 || codex == null) {
    return meta;
  }
  const pacted =
    typeof codex.pactedSpeciesCount === 'number' &&
    Number.isSafeInteger(codex.pactedSpeciesCount) &&
    codex.pactedSpeciesCount >= 0
      ? codex.pactedSpeciesCount
      : 0;
  const prevTotal =
    typeof codex.totalSpeciesCount === 'number' &&
    Number.isSafeInteger(codex.totalSpeciesCount) &&
    codex.totalSpeciesCount >= 0
      ? codex.totalSpeciesCount
      : 0;
  const totalSpeciesCount = Math.max(prevTotal, authoritativeTotal, pacted);
  const globalBonusBp =
    totalSpeciesCount > 0 ? Math.min(1000, Math.floor((pacted * 1000) / totalSpeciesCount)) : 0;
  if (codex.totalSpeciesCount === totalSpeciesCount && codex.globalBonusBp === globalBonusBp) {
    return meta;
  }
  return {
    ...meta,
    codex: {
      ...codex,
      totalSpeciesCount,
      globalBonusBp,
    },
  };
}

export class ExploreScene extends Phaser.Scene {
  private readonly uiContainerOption: HTMLElement | undefined;
  private readonly previewScenario: PreviewScenario | null;
  private readonly isPreview: boolean;
  private osReducedMotion: boolean;
  private storedMotionChoice: MotionMode | null;
  private reducedMotion: boolean;
  private reducedStimulus: boolean;
  private reducedMotionMql: MediaQueryList | null = null;
  private audio: NightcodexAudio;
  private readonly vfx: BattleVfxDirector;
  private readonly bossStageDirector: BossStageDirector;
  private readonly battleEntrance = new BattleEntranceDirector();
  private bufferedBattleEntranceAction: BufferedBattleEntranceAction | null = null;
  private battleTurnCadenceRemainingSec = 0;
  private battleTurnCadenceStateKey: string | null = null;
  private deferredBattleTurnAction: DeferredBattleTurnAction | null = null;
  private lastDispatchedBattleTurnAction: DeferredBattleTurnAction | null = null;
  private activeDispatchBattleTurnAction: DeferredBattleTurnAction | null = null;
  private battleEntranceExploreVm: UiViewModel | null = null;
  private battleEntranceExploreDungeonView: DungeonRenderView | null = null;
  private battleEntranceExploreSprites: readonly StageEncounterSprite[] = [];
  private lastSyncedBattleHudAlpha = 1;
  private lastSyncedHudVm: UiViewModel | null = null;
  private lastSyncedHudStateKey = '';
  private backFoeMiniLayoutCtx: CanvasRenderingContext2D | null = null;
  private readonly backFoeMiniLayoutCache = new Map<string, BackFoeMiniLayout>();
  private backFoeMiniFastCache = new WeakMap<UnitView, BackFoeMiniFastCacheEntry>();
  private backFoeDeadPlateCache = new WeakMap<UnitView, BackFoeDeadPlateCacheEntry>();
  private cachedRoamerScoutPillRect: RoamerScoutPillRectCacheEntry | null = null;
  private mono12WidthCtx: CanvasRenderingContext2D | null = null;
  private readonly mono12WidthCache = new Map<string, number>();
  private stageTextWidthCtx: CanvasRenderingContext2D | null = null;
  private readonly stageTextWidthCache = new Map<string, Map<string, number>>();
  private stageTextWidthCount = 0;
  private cachedEncounterSpritesVm: UiViewModel | null = null;
  private cachedEncounterSpritesRunState: RunState | null = null;
  private cachedEncounterSpritesPlayerX = Number.NaN;
  private cachedEncounterSpritesPlayerY = Number.NaN;
  private cachedEncounterSprites: readonly StageEncounterSprite[] = EMPTY_STAGE_ENCOUNTER_SPRITES;
  private cachedRoamerScoutVm: UiViewModel | null = null;
  private cachedRoamerScoutRunState: RunState | null = null;
  private cachedRoamerScoutPlayerX = Number.NaN;
  private cachedRoamerScoutPlayerY = Number.NaN;
  private cachedRoamerScoutModalOpen = false;
  private cachedRoamerScout: NearbyRoamerScoutView | null = null;
  private cachedFallbackTurnOrderBattle: BattleView | null = null;
  private cachedFallbackTurnOrder: readonly TurnOrderSlotView[] = [];
  private pendingBattleStartFeedback: {
    readonly state: RunState;
    readonly vm: UiViewModel;
    readonly prevBattleView: BattleView | null;
  } | null = null;
  private readonly pendingBossCeremonies: Array<{
    remainingSec: number;
    run: () => void;
    isVictoryCeremony?: boolean;
  }> = [];
  private readonly vmSource: UiViewModelSource;

  private runState: RunState | null;
  private currentVm: UiViewModel;
  private lastDungeonSource: UiViewModel['dungeon'] | null = null;
  private lastFloorThemeSource: FloorThemeRuntimeState | undefined = undefined;
  private lastSecretRoomsSource: readonly SecretRoomNode[] | undefined = undefined;
  private stageDungeonView: DungeonRenderView;

  private readonly chasingTrails = new Map<string, Point[]>();
  private readonly pactedEncounterIds = new Set<string>();
  private activeBattleEncounterId: string | null = null;
  private lastEncounterInitiatedBy: 'player' | 'enemy' | null = null;
  private selectedTargetIndex = 0;
  private hasManualTargetSelection = false;
  private hoveredBackAllyPartyIndex: number | null = null;
  private hoveredClickableFoeSlotIndex: number | null = null;
  private stagePointerCursor: '' | 'pointer' = '';
  private stageSwitchLockRemainingSec = 0;
  private readonly backAllyHitTargetsScratch: Array<{
    partyIndex: number;
    pos: Point2D;
    size: number;
    alive: boolean;
    badgeBottomY: number;
  }> = [];
  private heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }> = [];
  private heldMoveCooldownSec = 0;
  private playerGlideFrom: Point2D | null = null;
  private playerGlideTo: Point | null = null;
  private playerGlideElapsedSec = 0;
  private playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
  private playerGlideLinear = false;
  private playerWallBump: { dx: number; dy: number; elapsedSec: number; durationSec: number } | null = null;
  private shrineBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null = null;
  private trapBurst: {
    x: number;
    y: number;
    kind: TrapKind;
    elapsedSec: number;
    durationSec: number;
  } | null = null;
  private tideSurgeBurst: {
    x: number;
    y: number;
    elapsedSec: number;
    durationSec: number;
  } | null = null;
  private altarBurst: {
    x: number;
    y: number;
    elapsedSec: number;
    durationSec: number;
  } | null = null;
  private secretRevealBurst: {
    x: number;
    y: number;
    elapsedSec: number;
    durationSec: number;
  } | null = null;
  private clickTileFeedbackX = -1;
  private clickTileFeedbackY = -1;
  private clickTileFeedbackRemainingSec = 0;
  private clickTileFeedbackDurationSec = CLICK_TILE_FEEDBACK_DURATION_SEC;
  private scratchExploreClickTileX = -1;
  private scratchExploreClickTileY = -1;
  private exploreAutoWalkDirs = new Uint8Array(MAX_EXPLORE_AUTOWALK_STEPS);
  private exploreAutoWalkStepX = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
  private exploreAutoWalkStepY = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
  private exploreAutoWalkHead = 0;
  private exploreAutoWalkLen = 0;
  private exploreAutoWalkCooldownSec = 0;
  private exploreAutoWalkRunFloor = -1;
  private exploreAutoWalkFloor = -1;
  private exploreAutoWalkExpectedX = -1;
  private exploreAutoWalkExpectedY = -1;
  private exploreAutoWalkTargetX = -1;
  private exploreAutoWalkTargetY = -1;
  private exploreAutoWalkDestHadVisibleEncounter = false;
  private exploreAutoWalkDestHadVisibleTrap = false;
  private exploreAutoWalkDestWasImminentSurge = false;
  private exploreHoverTileX = -1;
  private exploreHoverTileY = -1;
  private exploreHoverKind: ExploreHoverTileKind = 'none';
  private exploreHoverPathLen = 0;
  private exploreHoverOriginX = -1;
  private exploreHoverOriginY = -1;
  private exploreHoverRunFloor = -1;
  private exploreHoverFloor = -1;
  private exploreHoverTick = -1;
  private exploreHoverThemeTurn = -1;
  private exploreHoverModeMask = -1;
  private exploreHoverMissTileX = -1;
  private exploreHoverMissTileY = -1;
  private exploreHoverDirs = new Uint8Array(MAX_EXPLORE_AUTOWALK_STEPS);
  private exploreHoverStepX = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
  private exploreHoverStepY = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
  private readonly encounterGlides = new Map<
    string,
    {
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      elapsedSec: number;
      durationSec: number;
      readonly linear: boolean;
    }
  >();
  private readonly scratchPlayerVisualPos: { x: number; y: number } = { x: 0, y: 0 };
  private readonly scratchEncounterVisualPos: { x: number; y: number } = { x: 0, y: 0 };
  private readonly scratchPrevPos = new Map<string, Point2D>();
  private readonly scratchPrevElem = new Map<string, ElementId>();
  private readonly scratchPrevBoss = new Set<string>();
  private readonly scratchPrevShield = new Map<string, number>();
  private readonly scratchNextPos = new Map<string, Point2D>();
  private readonly scratchNextElem = new Map<string, ElementId>();
  private readonly scratchNextBoss = new Set<string>();
  private readonly scratchNextShield = new Map<string, number>();
  private readonly scratchMergedElem = new Map<string, ElementId>();
  private readonly scratchFaintedOrRemovedUids = new Set<string>();
  private readonly scratchFoeUids = new Set<string>();
  private readonly scratchLastHitBeatByUid = new Map<string, number>();
  private readonly scratchLastHitDelayMsByUid = new Map<string, number>();
  private readonly scratchDefeatDelayByUid = new Map<string, number>();
  private readonly scratchBossUltDelayByUid = new Map<string, number>();
  private readonly scratchBossUltSkillIds = new Set<string>();
  private readonly scratchWeaknessCueKeys = new Set<string>();
  private readonly scratchPierceHitsSeenByCastKey = new Map<string, number>();
  private readonly scratchMultiHitCountByKey = new Map<string, number>();
  private readonly scratchMultiHitSeenByKey = new Map<string, number>();
  private readonly scratchPreMultiHitSeenByKey = new Map<string, number>();
  private readonly scratchCalmMultiHitBestIdxByKey = new Map<string, number>();
  private readonly scratchCalmMultiHitBestRankByKey = new Map<string, number>();
  private readonly scratchAoeWaveBestIdxByKey = new Map<string, number>();
  private readonly scratchAoeWaveBestRankByKey = new Map<string, number>();
  private readonly scratchDeferredAudioBeats = new Set<number>();
  private readonly scratchDeferredAoeWaveSfx: DeferredBeatAudioEntry[] = [];
  private readonly scratchAoeTargetCountByKey = new Map<string, number>();
  private readonly scratchAoeTargetIdxByKey = new Map<string, number>();
  private readonly scratchAoeFarthestPosByKey = new Map<string, Point2D>();
  private readonly scratchAoeFarthestDistSqByKey = new Map<string, number>();
  private readonly scratchAoeAudioEmittedKeys = new Set<string>();
  private readonly scratchSynergyHudRect = { x: 0, y: 0, width: 0, height: 0 };
  private hasCachedBattleSynergyHudRect = false;
  private battleSynergyHudBoundsDirty = true;
  private cachedSynergyHudInBattle = false;
  private lastSynergyHudLayoutSig = '';
  private suppressSyncEliteTrialForceDirty = false;
  private cachedSynergyDomContainer: HTMLElement | null = null;
  private cachedSynergyHudEl: Element | null = null;
  private cachedRelicPanelEl: Element | null = null;
  private pactReplacedMemberName: string | null = null;
  private pactConditionBlockedBinding: BindingTelemetryView | null = null;
  private pactConditionBlockedTargetUid: string | null = null;
  private pactFailedWhisperMode: 'none' | 'codex_retry' | 'exhausted' | 'failed' = 'none';

  private get pactCodexRetryHintActive(): boolean {
    return this.pactFailedWhisperMode === 'codex_retry';
  }

  private set pactCodexRetryHintActive(active: boolean) {
    if (active) {
      this.pactFailedWhisperMode = 'codex_retry';
    } else if (this.pactFailedWhisperMode === 'codex_retry') {
      this.pactFailedWhisperMode = 'none';
    }
  }

  private get pactCodexFailedNoAttemptsLeft(): boolean {
    return this.pactFailedWhisperMode === 'exhausted';
  }

  private set pactCodexFailedNoAttemptsLeft(active: boolean) {
    if (active) {
      this.pactFailedWhisperMode = 'exhausted';
    } else if (this.pactFailedWhisperMode === 'exhausted') {
      this.pactFailedWhisperMode = 'none';
    }
  }
  private exploreLeadSwapWhisper: string | null = null;
  private readonly foeTrailHpByUid = new Map<string, number>();
  private battleOutroView: BattleView | null = null;
  private battleOutroRemainingSec = 0;
  private boundOutroConvergeRemainingSec = 0;
  private battleOutroHideFoePlate = false;
  private readonly boundOutroUnitIds = new Set<string>();

  private persistRun: boolean;
  private persistMeta: boolean;
  private metaProtected: boolean;
  private runProtected: boolean;
  private readonly browserRunModes: BrowserRunModeFlags;
  private readonly vaultModeEnabled: boolean;
  private readonly trapModeEnabled: boolean;
  private readonly floorThemeModeEnabled: boolean;
  private readonly battleRewardModeEnabled: boolean;
  private readonly relicSynergyModeEnabled: boolean;
  private readonly eliteTrialModeEnabled: boolean;
  private readonly altarModeEnabled: boolean;
  private readonly secretRoomModeEnabled: boolean;
  private bootSeedBase: number;
  private metaProgress: MetaProgress | null = null;
  private preRunBestFloor: number | null = null;
  private preRunUnlockedRelicIds: readonly string[] | null = null;
  private preRunUnboundStarterIds: readonly string[] = [];
  private saveNotice: SaveNoticeView | null = null;
  private hasSavedProgress = false;
  private saveWriteFailed = false;
  private runWriteFailed = false;
  private metaWriteFailed = false;
  private settlementCleanupBlocked = false;
  private settlementMetaBlocked = false;
  private pendingTerminalSettlementBaseline: MetaProgress | null = null;
  private activeSaveSlotId: SaveSlotId = 0;
  private isIsolatedBootMode = false;
  private crossTabConflictDetected = false;
  private replayRecorder: ReplayRecorder | null = null;
  private replayUnavailableReason: RunReplayUnavailableReason | null = null;
  private lastSyncedReplayRef: {
    readonly slotId: SaveSlotId;
    readonly storage: StorageLike;
    readonly recorder: ReplayRecorder;
    readonly state: RunState;
    readonly frameCount: number;
  } | null = null;
  private runSaveDirty = false;
  private pendingRunSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private autosaveController: AutosaveController | null = null;
  private inPersistStep = false;
  private deferTerminalRunClearToWal = false;
  private lastAutosaveRunReclaimedReplay = false;

  private uiContainer: HTMLElement | null = null;
  private cachedCodexButtonPos: Point2D | null = null;
  private hud: HudController | null = null;
  private shrineOfferModal: ShrineOfferModalController | null = null;
  private sanctuaryModal: SanctuaryModalController | null = null;
  private vaultOfferModal: VaultOfferModalController | null = null;
  private altarOfferModal: AltarOfferModalController | null = null;
  private eliteTrialModal: EliteTrialModalController | null = null;
  private synergyHudCompatEl: HTMLElement | null = null;
  private settlementOverlay: SettlementOverlayController | null = null;
  private baseCampOverlay: BaseCampOverlayController | null = null;
  private codexModal: CodexModalController | null = null;
  private chronicleModal: ChronicleModalController | null = null;
  private pactReplaceModal: PactReplaceModalController | null = null;
  private baseCampOpen = false;
  private openBaseCampOnCreate = false;
  private baseCampSaveSlotNotice: BaseCampSaveSlotNotice | null = null;
  private lastSlotReloadRecovery: 'none' | 'wal_settlement' | 'shadow_backup' = 'none';
  private cachedBaseCampSaveSlots: readonly SaveSlotSummary[] | null = null;
  private cachedBaseCampStorageUsage: SaveStorageUsageReport | null = null;
  private lastRunPrevCodexCount: number | null = null;
  private lastRunRelicsCollected: number | null = null;
  private onboardingDismissed = false;
  private bossCoachDismissed = false;
  private relicToast: RelicToastView | null = null;
  private relicToastRemainingSec = 0;
  private stageTexture: Phaser.Textures.CanvasTexture | null = null;
  private stageCtx: CanvasRenderingContext2D | null = null;
  private stageImage: Phaser.GameObjects.Image | null = null;
  private battleBackdropCanvas: HTMLCanvasElement | null = null;
  private battleBackdropKey = '';
  private battleBackdropDungeonRef: UiViewModel['dungeon'] | null = null;
  private battleBackdropSeed: number | string = '';
  private battleBackdropWidth = 0;
  private battleBackdropHeight = 0;
  private battleBackdropSecretRoomsRef: readonly SecretRoomNode[] | undefined = undefined;
  private battleBackdropSecretBits = 0;
  private readonly scratchIdleRedrawArgs = {
    stageDirty: false,
    hasActiveVfx: false,
    codexOpen: false,
    settlementOpen: false,
    shrineOfferOpen: false,
    pactReplaceOpen: false,
    sanctuaryOpen: false,
    reducedMotion: false,
    frameAccumSec: 0,
    intervalSec: STAGE_FRAME_INTERVAL_SEC,
  };
  private readonly scratchEntranceFocusPos: { x: number; y: number } = { x: 0, y: 0 };
  private readonly scratchEntranceExploreOpts: {
    dungeonView: DungeonRenderView | undefined;
    cameraOverride: Point2D;
    spritesOverride: readonly StageEncounterSprite[];
  } = {
    dungeonView: undefined,
    cameraOverride: ZERO_POINT,
    spritesOverride: EMPTY_STAGE_ENCOUNTER_SPRITES,
  };
  private pendingBattleBackdropPrebake = false;
  private battleSpotlightCanvas: HTMLCanvasElement | null = null;
  private gpuWarmupCanvas: HTMLCanvasElement | null = null;
  private gpuWarmupReleaseFrames = 0;
  private prewarmedFloorTag = '';
  private fontAtlasPrewarmed = false;
  private settlementBackdropCanvas: HTMLCanvasElement | null = null;
  private settlementBackdropKey = '';
  private hasActiveFoeTrail = false;
  private readonly foeTrailToneByUid = new Map<string, 'corrode' | 'hit'>();
  private readonly railSpriteCache = new Map<string, HTMLCanvasElement>();

  private elapsedSec = 0;
  private frameAccumSec = 0;
  private stageDirty = true;
  private sceneCreated = false;
  private cleanedUp = false;
  private audioDisposed = false;
  private readonly seenKeyDownEvents = new WeakSet<KeyboardEvent>();
  private readonly seenKeyUpEvents = new WeakSet<KeyboardEvent>();

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    this.onKeyDown(event);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.onKeyUp(event);
  };

  private readonly handleWindowBlur = (): void => {
    this.clearExploreAutoWalkPath();
    this.clearExploreHoverPreview();
    this.clearHeldMovement();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
  };

  private readonly handleWindowResize = (): void => {
    this.cachedCodexButtonPos = null;
    this.battleSynergyHudBoundsDirty = true;
  };

  private readonly handlePointerDown = (): void => {
    this.unlockAudioIfNeeded();
  };

  private isBattleEntranceInputLocked(): boolean {
    const entrance = this.battleEntrance;
    return typeof entrance.isInputLocked === 'function'
      ? entrance.isInputLocked()
      : entrance.isActive();
  }

  private clearBufferedBattleEntranceAction(): void {
    this.bufferedBattleEntranceAction = null;
  }

  private resolveBufferedBattleEntranceAction(
    code: string,
    shiftKey = false,
  ): BufferedBattleEntranceAction | null {
    if (
      this.isPreview ||
      this.runState === null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle === null ||
      this.isAnyModalOrPendingChoiceOpen()
    ) {
      return null;
    }
    if (code === 'KeyJ') {
      return {
        kind: 'skill',
        skillIndex: this.currentVm.battle?.activeSkills?.[0]?.skillIndex ?? 0,
      };
    }
    if (code === 'KeyK') {
      const activeSkills = this.currentVm.battle?.activeSkills;
      if (activeSkills !== undefined) {
        const second = activeSkills[1];
        return second !== undefined ? { kind: 'skill', skillIndex: second.skillIndex } : null;
      }
      return { kind: 'skill', skillIndex: 1 };
    }
    if (code === 'KeyL') {
      const third = this.currentVm.battle?.activeSkills?.[2];
      return third !== undefined ? { kind: 'skill', skillIndex: third.skillIndex } : null;
    }
    if (code === 'Digit1' || code === 'Numpad1') {
      return { kind: 'switch', memberIndex: 0 };
    }
    if (code === 'Digit2' || code === 'Numpad2') {
      return { kind: 'switch', memberIndex: 1 };
    }
    if (code === 'Digit3' || code === 'Numpad3') {
      return { kind: 'switch', memberIndex: 2 };
    }
    if (code === 'KeyP') {
      return shiftKey ? { kind: 'pact', codexOnly: true } : { kind: 'pact' };
    }
    if (code === 'KeyF') {
      return { kind: 'flee' };
    }
    if (code === 'Tab' || code === 'KeyQ') {
      return { kind: 'tab' };
    }
    return null;
  }

  private bufferBattleEntranceAction(action: BufferedBattleEntranceAction): void {
    if (
      this.isPreview ||
      this.runState === null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle === null ||
      this.isAnyModalOrPendingChoiceOpen()
    ) {
      return;
    }
    this.bufferedBattleEntranceAction = action;
  }

  private flushBufferedBattleEntranceAction(): void {
    const action = this.bufferedBattleEntranceAction;
    if (action === null) {
      return;
    }
    // Clear the 1-slot buffer FIRST so nested dispatches or phase changes are re-entrancy safe.
    this.bufferedBattleEntranceAction = null;
    if (
      this.isPreview ||
      this.runState === null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle === null ||
      this.isAnyModalOrPendingChoiceOpen() ||
      this.isBattleEntranceInputLocked()
    ) {
      return;
    }
    if (action.kind === 'flee') {
      this.dispatch({ type: 'flee' });
      return;
    }
    if (action.kind === 'tab') {
      this.cycleBattleTarget();
      return;
    }
    this.executeDeferredBattleTurnAction(action);
  }

  private getBattleTurnCadenceSec(): number {
    return this.reducedMotion ? BATTLE_TURN_CADENCE_REDUCED_SEC : BATTLE_TURN_CADENCE_SEC;
  }

  private getBattleTurnCadenceStateKey(state: RunState | null = this.runState): string | null {
    if (state === null || state.phase !== 'battle' || state.battle === null) {
      return null;
    }
    return `${state.seed}:${state.floor}:${state.battle.encounterId}:${state.battle.turn}:${state.tick}`;
  }

  private syncBattleTurnCadenceStateValidity(): void {
    if (
      this.battleTurnCadenceRemainingSec <= 0 &&
      this.deferredBattleTurnAction === null &&
      this.lastDispatchedBattleTurnAction === null
    ) {
      this.battleTurnCadenceStateKey = null;
      return;
    }
    const currentKey = this.getBattleTurnCadenceStateKey();
    if (
      currentKey === null ||
      (this.battleTurnCadenceStateKey !== null && currentKey !== this.battleTurnCadenceStateKey)
    ) {
      this.clearDeferredBattleTurnAction(true);
    }
  }

  private armBattleTurnCadence(dispatchedAction: DeferredBattleTurnAction | null = null): void {
    this.battleTurnCadenceRemainingSec = this.getBattleTurnCadenceSec();
    this.deferredBattleTurnAction = null;
    this.lastDispatchedBattleTurnAction = dispatchedAction;
    this.battleTurnCadenceStateKey = this.getBattleTurnCadenceStateKey();
  }

  private clearDeferredBattleTurnAction(resetCadence = false): void {
    this.deferredBattleTurnAction = null;
    if (resetCadence) {
      this.battleTurnCadenceRemainingSec = 0;
      this.battleTurnCadenceStateKey = null;
      this.lastDispatchedBattleTurnAction = null;
    }
  }

  private executeDeferredBattleTurnAction(action: DeferredBattleTurnAction): void {
    if (
      this.isPreview ||
      this.runState === null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle === null ||
      this.isAnyModalOrPendingChoiceOpen() ||
      this.isBattleEntranceInputLocked()
    ) {
      return;
    }
    const prevActiveAction = this.activeDispatchBattleTurnAction;
    this.activeDispatchBattleTurnAction = action;
    try {
      switch (action.kind) {
        case 'skill': {
          const slot = this.currentVm.battle?.activeSkills?.find(
            (s) => s.skillIndex === action.skillIndex,
          );
          const targetIndex = resolveSkillDispatchTargetIndex({
            ...(slot?.rowTarget !== undefined ? { skillRowTarget: slot.rowTarget } : {}),
            selectedTargetIndex: this.resolveSelectedTargetIndex(this.currentVm.battle),
            hasManualTargetSelection: this.hasManualTargetSelection,
          });
          this.dispatch({
            type: 'use_skill',
            skillIndex: action.skillIndex,
            ...(targetIndex !== undefined ? { targetIndex } : {}),
          });
          return;
        }
        case 'switch':
          this.dispatch({ type: 'switch_active', memberIndex: action.memberIndex });
          return;
        case 'pact':
          if (action.codexOnly === true) {
            this.requestAttemptPact({ codexOnly: true });
          } else {
            this.requestAttemptPact();
          }
          return;
      }
    } finally {
      this.activeDispatchBattleTurnAction = prevActiveAction;
    }
  }

  private dispatchOrDeferInteractiveBattleAction(action: DeferredBattleTurnAction): void {
    if (
      this.isPreview ||
      this.runState === null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle === null ||
      this.isAnyModalOrPendingChoiceOpen() ||
      this.isBattleEntranceInputLocked()
    ) {
      return;
    }
    this.syncBattleTurnCadenceStateValidity();
    this.hud?.clearSkillInspect?.();
    if (this.battleTurnCadenceRemainingSec > 0) {
      if (
        this.deferredBattleTurnAction === null &&
        isSameBattleTurnAction(action, this.lastDispatchedBattleTurnAction)
      ) {
        // Absorb accidental duplicate bounce inside the cadence window so double-tap / double-click
        // never auto-replays a surprise 2nd attack or burns a 2nd scarce pact attempt.
        return;
      }
      // 1-slot latest-wins cadence deferral: protects each turn's visual beat, damage floaters,
      // and whisper readability without ever dropping intentional distinct follow-up inputs.
      this.deferredBattleTurnAction = action;
      return;
    }
    this.executeDeferredBattleTurnAction(action);
  }

  private flushDeferredBattleTurnAction(): void {
    const action = this.deferredBattleTurnAction;
    if (action === null) {
      return;
    }
    // Clear the 1-slot buffer FIRST so nested dispatches or phase transitions are re-entrancy safe.
    this.deferredBattleTurnAction = null;
    this.executeDeferredBattleTurnAction(action);
  }

  private canInteractWithBattleStage(): boolean {
    return (
      !this.isPreview &&
      !this.isBattleEntranceInputLocked() &&
      this.battleOutroRemainingSec <= 0 &&
      this.battleOutroView === null &&
      !this.isAnyModalOrPendingChoiceOpen() &&
      this.currentVm.phase === 'battle' &&
      this.currentVm.battle !== null
    );
  }

  private canInteractWithExploreStage(): boolean {
    return (
      !this.isPreview &&
      !this.isBattleEntranceInputLocked() &&
      this.battleOutroRemainingSec <= 0 &&
      this.battleOutroView === null &&
      !this.isAnyModalOrPendingChoiceOpen() &&
      this.runState !== null &&
      this.runState.phase === 'explore' &&
      this.currentVm.phase === 'explore'
    );
  }

  private clearExploreClickTileFeedback(): void {
    this.clickTileFeedbackX = -1;
    this.clickTileFeedbackY = -1;
    this.clickTileFeedbackRemainingSec = 0;
    this.clickTileFeedbackDurationSec = CLICK_TILE_FEEDBACK_DURATION_SEC;
  }

  private triggerExploreClickTileFeedback(tileX: number, tileY: number): void {
    if (!Number.isInteger(tileX) || !Number.isInteger(tileY) || tileX < 0 || tileY < 0) {
      return;
    }
    const durationSec =
      this.reducedMotion || this.reducedStimulus
        ? CLICK_TILE_FEEDBACK_REDUCED_DURATION_SEC
        : CLICK_TILE_FEEDBACK_DURATION_SEC;
    this.clickTileFeedbackX = tileX;
    this.clickTileFeedbackY = tileY;
    this.clickTileFeedbackDurationSec = durationSec;
    this.clickTileFeedbackRemainingSec = durationSec;
    this.stageDirty = true;
  }

  private hasActiveExploreAutoWalk(): boolean {
    return (
      Number.isInteger(this.exploreAutoWalkHead) &&
      Number.isInteger(this.exploreAutoWalkLen) &&
      this.exploreAutoWalkLen > 0 &&
      this.exploreAutoWalkHead >= 0 &&
      this.exploreAutoWalkHead < this.exploreAutoWalkLen &&
      this.exploreAutoWalkDirs instanceof Uint8Array &&
      this.exploreAutoWalkStepX instanceof Int16Array &&
      this.exploreAutoWalkStepY instanceof Int16Array &&
      this.exploreAutoWalkLen <= this.exploreAutoWalkDirs.length &&
      this.exploreAutoWalkLen <= this.exploreAutoWalkStepX.length &&
      this.exploreAutoWalkLen <= this.exploreAutoWalkStepY.length
    );
  }

  private ensureExploreAutoWalkBuffers(): void {
    if (!(this.exploreAutoWalkDirs instanceof Uint8Array)) {
      this.exploreAutoWalkDirs = new Uint8Array(MAX_EXPLORE_AUTOWALK_STEPS);
    }
    if (!(this.exploreAutoWalkStepX instanceof Int16Array)) {
      this.exploreAutoWalkStepX = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
    }
    if (!(this.exploreAutoWalkStepY instanceof Int16Array)) {
      this.exploreAutoWalkStepY = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
    }
  }

  private clearExploreAutoWalkPath(markDirty = true, suppressAutosaveNotify = false): void {
    const hadActive = this.hasActiveExploreAutoWalk();
    this.exploreAutoWalkHead = 0;
    this.exploreAutoWalkLen = 0;
    this.exploreAutoWalkCooldownSec = 0;
    this.exploreAutoWalkRunFloor = -1;
    this.exploreAutoWalkFloor = -1;
    this.exploreAutoWalkExpectedX = -1;
    this.exploreAutoWalkExpectedY = -1;
    this.exploreAutoWalkTargetX = -1;
    this.exploreAutoWalkTargetY = -1;
    this.exploreAutoWalkDestHadVisibleEncounter = false;
    this.exploreAutoWalkDestHadVisibleTrap = false;
    this.exploreAutoWalkDestWasImminentSurge = false;
    if (hadActive) {
      if (markDirty) {
        this.stageDirty = true;
      }
      if (
        !suppressAutosaveNotify &&
        this.persistRun === true &&
        this.cleanedUp !== true &&
        this.runState != null &&
        this.runState.phase === 'explore'
      ) {
        if (this.autosaveController != null && this.autosaveController.getSnapshot().dirty) {
          this.notifyAutosaveMovementStopped();
        } else if (
          this.runSaveDirty === true &&
          !this.isBaseCampBlocking() &&
          this.openBaseCampOnCreate !== true &&
          typeof this.scheduleDebouncedRunSave === 'function'
        ) {
          this.scheduleDebouncedRunSave();
        }
      }
    }
  }

  private hasActiveExploreHoverPreview(): boolean {
    const kind = this.exploreHoverKind;
    if (kind !== 'safe' && kind !== 'interact' && kind !== 'hazard') {
      return false;
    }
    if (
      !Number.isInteger(this.exploreHoverTileX) ||
      !Number.isInteger(this.exploreHoverTileY) ||
      this.exploreHoverTileX < 0 ||
      this.exploreHoverTileY < 0
    ) {
      return false;
    }
    const len = this.exploreHoverPathLen;
    if (!Number.isInteger(len) || len < 0) {
      return false;
    }
    if (len > 0) {
      return (
        this.exploreHoverDirs instanceof Uint8Array &&
        this.exploreHoverStepX instanceof Int16Array &&
        this.exploreHoverStepY instanceof Int16Array &&
        len <= this.exploreHoverDirs.length &&
        len <= this.exploreHoverStepX.length &&
        len <= this.exploreHoverStepY.length
      );
    }
    return true;
  }

  private ensureExploreHoverBuffers(): void {
    if (!(this.exploreHoverDirs instanceof Uint8Array)) {
      this.exploreHoverDirs = new Uint8Array(MAX_EXPLORE_AUTOWALK_STEPS);
    }
    if (!(this.exploreHoverStepX instanceof Int16Array)) {
      this.exploreHoverStepX = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
    }
    if (!(this.exploreHoverStepY instanceof Int16Array)) {
      this.exploreHoverStepY = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
    }
  }

  private clearExploreHoverPreview(markDirty = true, clearCursor = true): void {
    const hadActive = this.hasActiveExploreHoverPreview();
    this.exploreHoverTileX = -1;
    this.exploreHoverTileY = -1;
    this.exploreHoverKind = 'none';
    this.exploreHoverPathLen = 0;
    this.exploreHoverOriginX = -1;
    this.exploreHoverOriginY = -1;
    this.exploreHoverRunFloor = -1;
    this.exploreHoverFloor = -1;
    this.exploreHoverTick = -1;
    this.exploreHoverThemeTurn = -1;
    this.exploreHoverModeMask = -1;
    this.exploreHoverMissTileX = -1;
    this.exploreHoverMissTileY = -1;
    if (clearCursor && (hadActive || this.stagePointerCursor === 'pointer')) {
      const battleHoverActive =
        this.hoveredBackAllyPartyIndex != null || this.hoveredClickableFoeSlotIndex != null;
      if (!battleHoverActive) {
        this.setStageCanvasCursor('');
      }
    }
    if (hadActive && markDirty) {
      this.stageDirty = true;
    }
  }

  private updateExploreHoverPreview(stageX: number, stageY: number): void {
    if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) {
      this.clearExploreHoverPreview();
      return;
    }
    const state = this.runState;
    if (
      state == null ||
      state.phase !== 'explore' ||
      state.dungeon == null ||
      typeof state.dungeon !== 'object' ||
      state.dungeon.playerPos == null ||
      !Number.isInteger(state.dungeon.playerPos.x) ||
      !Number.isInteger(state.dungeon.playerPos.y) ||
      !Number.isInteger(state.dungeon.width) ||
      !Number.isInteger(state.dungeon.height) ||
      state.dungeon.width <= 0 ||
      state.dungeon.height <= 0 ||
      this.stageDungeonView == null ||
      !Number.isFinite(this.stageDungeonView.width) ||
      !Number.isFinite(this.stageDungeonView.height) ||
      this.stageDungeonView.width <= 0 ||
      this.stageDungeonView.height <= 0
    ) {
      this.clearExploreHoverPreview();
      return;
    }
    if (this.hasActiveExploreAutoWalk()) {
      const autoWalkMatchesState =
        state.floor === this.exploreAutoWalkRunFloor &&
        state.dungeon.floorIndex === this.exploreAutoWalkFloor &&
        state.dungeon.playerPos.x === this.exploreAutoWalkExpectedX &&
        state.dungeon.playerPos.y === this.exploreAutoWalkExpectedY;
      if (autoWalkMatchesState) {
        this.clearExploreHoverPreview();
        return;
      }
      this.clearExploreAutoWalkPath();
    }
    const floor = state.dungeon;
    const playerPos = floor.playerPos;
    const isStepGliding =
      this.playerGlideFrom != null &&
      this.playerGlideTo != null &&
      samePoint(this.playerGlideTo, playerPos);
    const cameraPos = isStepGliding ? this.getCurrentPlayerVisualPos(playerPos) : playerPos;
    const metrics = computeViewportMetrics(
      this.stageDungeonView,
      VIEWPORT.width,
      VIEWPORT.height,
      cameraPos,
      SCRATCH_VIEWPORT_METRICS,
    );
    if (!Number.isFinite(metrics.tileSize) || metrics.tileSize <= 0) {
      this.clearExploreHoverPreview();
      return;
    }
    const tileX = Math.floor((stageX - metrics.originX) / metrics.tileSize);
    const tileY = Math.floor((stageY - metrics.originY) / metrics.tileSize);
    if (
      !Number.isInteger(tileX) ||
      !Number.isInteger(tileY) ||
      tileX < 0 ||
      tileY < 0 ||
      tileX >= floor.width ||
      tileY >= floor.height
    ) {
      this.clearExploreHoverPreview();
      return;
    }
    if (
      this.secretRevealBurst != null &&
      this.secretRevealBurst.x === tileX &&
      this.secretRevealBurst.y === tileY
    ) {
      this.clearExploreHoverPreview();
      return;
    }

    const px = playerPos.x;
    const py = playerPos.y;
    const runFloor =
      typeof state.floor === 'number' && Number.isInteger(state.floor) ? state.floor : -1;
    const floorIndex =
      typeof floor.floorIndex === 'number' && Number.isInteger(floor.floorIndex)
        ? floor.floorIndex
        : -1;
    const tick =
      typeof state.tick === 'number' && Number.isFinite(state.tick) ? Math.floor(state.tick) : -1;
    const floorThemeEnabled = state.floorThemeMode === true;
    const rawThemeTurn = floorThemeEnabled
      ? typeof state.floorTheme?.turn === 'number' && Number.isFinite(state.floorTheme.turn)
        ? state.floorTheme.turn
        : state.floorTheme?.corrodeTide?.turn
      : undefined;
    const themeTurn =
      typeof rawThemeTurn === 'number' && Number.isFinite(rawThemeTurn)
        ? Math.floor(rawThemeTurn)
        : -1;
    const sanctuaryEnabled = state.sanctuaryMode === true;
    const vaultEnabled = state.vaultMode === true;
    const altarEnabled = state.altarMode === true;
    const eliteTrialEnabled = state.eliteTrialMode === true;
    const secretRoomEnabled = state.secretRoomMode === true;
    const modeMask =
      (sanctuaryEnabled ? 1 : 0) |
      (vaultEnabled ? 2 : 0) |
      (altarEnabled ? 4 : 0) |
      (eliteTrialEnabled ? 8 : 0) |
      (secretRoomEnabled ? 16 : 0) |
      (floorThemeEnabled ? 32 : 0);

    const sameContext =
      px === this.exploreHoverOriginX &&
      py === this.exploreHoverOriginY &&
      runFloor === this.exploreHoverRunFloor &&
      floorIndex === this.exploreHoverFloor &&
      tick === this.exploreHoverTick &&
      themeTurn === this.exploreHoverThemeTurn &&
      modeMask === this.exploreHoverModeMask;

    const hadActive = this.hasActiveExploreHoverPreview();
    if (sameContext) {
      if (hadActive && tileX === this.exploreHoverTileX && tileY === this.exploreHoverTileY) {
        if (this.stagePointerCursor !== 'pointer') {
          this.setStageCanvasCursor('pointer');
        }
        return;
      }
      if (!hadActive && tileX === this.exploreHoverMissTileX && tileY === this.exploreHoverMissTileY) {
        if (this.stagePointerCursor !== '') {
          this.setStageCanvasCursor('');
        }
        return;
      }
    }

    const prevTileX = this.exploreHoverTileX;
    const prevTileY = this.exploreHoverTileY;
    const prevKind = this.exploreHoverKind;
    const prevPathLen = this.exploreHoverPathLen;
    const prevPathHash =
      hadActive && prevTileX === tileX && prevTileY === tileY && prevPathLen >= 2
        ? hashExploreHoverSteps(this.exploreHoverStepX, this.exploreHoverStepY, prevPathLen)
        : 0;

    const dist = Math.abs(tileX - px) + Math.abs(tileY - py);
    const activeCorrodeTide = this.getActiveExploreCorrodeTide(state);
    let nextPathLen = 0;
    if (dist >= 2) {
      const idx = tileY * floor.width + tileX;
      if (
        Array.isArray(floor.tiles) &&
        Array.isArray(floor.explored) &&
        floor.explored[idx] === true &&
        isWalkableExploreTileKind(floor.tiles[idx])
      ) {
        this.ensureExploreHoverBuffers();
        nextPathLen = computeExploreAutoWalkPath(
          floor,
          tileX,
          tileY,
          this.exploreHoverDirs,
          this.exploreHoverStepX,
          this.exploreHoverStepY,
          MAX_EXPLORE_AUTOWALK_STEPS,
          activeCorrodeTide,
          true,
        );
      }
    }

    SCRATCH_EXPLORE_HOVER_PARAMS.dungeon = floor;
    SCRATCH_EXPLORE_HOVER_PARAMS.tileX = tileX;
    SCRATCH_EXPLORE_HOVER_PARAMS.tileY = tileY;
    SCRATCH_EXPLORE_HOVER_PARAMS.canAct = true;
    SCRATCH_EXPLORE_HOVER_PARAMS.isAutoWalkActive = false;
    SCRATCH_EXPLORE_HOVER_PARAMS.pathLen = dist >= 2 ? nextPathLen : undefined;
    SCRATCH_EXPLORE_HOVER_PARAMS.sanctuaryMode = sanctuaryEnabled;
    SCRATCH_EXPLORE_HOVER_PARAMS.vaultMode = vaultEnabled;
    SCRATCH_EXPLORE_HOVER_PARAMS.altarMode = altarEnabled;
    SCRATCH_EXPLORE_HOVER_PARAMS.eliteTrialMode = eliteTrialEnabled;
    SCRATCH_EXPLORE_HOVER_PARAMS.secretRoomMode = secretRoomEnabled;
    SCRATCH_EXPLORE_HOVER_PARAMS.corrodeTide = activeCorrodeTide;
    SCRATCH_EXPLORE_HOVER_PARAMS.floorThemeTurn = state.floorTheme?.turn;
    let nextKind: ExploreHoverTileKind;
    try {
      nextKind = classifyExploreHoverTileKind(SCRATCH_EXPLORE_HOVER_PARAMS);
    } finally {
      SCRATCH_EXPLORE_HOVER_PARAMS.dungeon = null;
      SCRATCH_EXPLORE_HOVER_PARAMS.corrodeTide = null;
    }

    if (nextKind === 'none') {
      this.clearExploreHoverPreview();
      this.exploreHoverOriginX = px;
      this.exploreHoverOriginY = py;
      this.exploreHoverRunFloor = runFloor;
      this.exploreHoverFloor = floorIndex;
      this.exploreHoverTick = tick;
      this.exploreHoverThemeTurn = themeTurn;
      this.exploreHoverModeMask = modeMask;
      this.exploreHoverMissTileX = tileX;
      this.exploreHoverMissTileY = tileY;
      return;
    }

    const storedPathLen = dist >= 2 ? nextPathLen : 0;
    const nextPathHash =
      hadActive &&
      prevTileX === tileX &&
      prevTileY === tileY &&
      prevPathLen >= 2 &&
      storedPathLen === prevPathLen
        ? hashExploreHoverSteps(this.exploreHoverStepX, this.exploreHoverStepY, storedPathLen)
        : 0;

    this.exploreHoverTileX = tileX;
    this.exploreHoverTileY = tileY;
    this.exploreHoverKind = nextKind;
    this.exploreHoverPathLen = storedPathLen;
    this.exploreHoverOriginX = px;
    this.exploreHoverOriginY = py;
    this.exploreHoverRunFloor = runFloor;
    this.exploreHoverFloor = floorIndex;
    this.exploreHoverTick = tick;
    this.exploreHoverThemeTurn = themeTurn;
    this.exploreHoverModeMask = modeMask;
    this.exploreHoverMissTileX = -1;
    this.exploreHoverMissTileY = -1;
    this.setStageCanvasCursor('pointer');

    if (
      !hadActive ||
      prevTileX !== tileX ||
      prevTileY !== tileY ||
      prevKind !== nextKind ||
      prevPathLen !== storedPathLen ||
      prevPathHash !== nextPathHash
    ) {
      this.stageDirty = true;
    }
  }

  private getActiveExploreCorrodeTide(
    state: RunState | null | undefined,
  ): ExploreAutoWalkCorrodeTideLike | null {
    if (
      state == null ||
      state.floorThemeMode !== true ||
      state.floorTheme == null ||
      state.floorTheme.ruleId !== 'corrode_tide' ||
      state.floorTheme.corrodeTide == null ||
      !Array.isArray(state.floorTheme.corrodeTide.floodedMask)
    ) {
      return null;
    }
    return state.floorTheme.corrodeTide;
  }

  /**
   * Checks whether stepping onto `(nextX, nextY)` during auto-walk should halt safely:
   * - Rejects invalid/stub dungeons, out-of-bounds, unexplored, wall, or sparse/invalid `tiles` holes.
   * - Intermediate steps (`isFinalStep === false`): ALWAYS halt before active visible traps,
   *   visible unresolved encounters (respecting `dungeon.visible`), or flooded tiles surging on arrival.
   * - Final step (`isFinalStep === true`): Allows entry onto a visible encounter/trap ONLY if it was
   *   already visibly present on the clicked destination at path start (halting 1 tile short if a
   *   roamer stepped onto an originally-empty tile or a dark-room foe/trap became visible mid-walk).
   *   For 4F `corrode_tide`, halts 1 tile short if the arrival turn surges unless the player
   *   deliberately clicked that flooded destination while surge warning was already imminent.
   */
  private isExploreAutoWalkNextStepBlockedByHazard(
    dungeon: DungeonFloor,
    nextX: number,
    nextY: number,
    isFinalStep: boolean,
    corrodeTide?: ExploreAutoWalkCorrodeTideLike | null,
    floorThemeTurn?: number,
  ): boolean {
    if (
      dungeon == null ||
      typeof dungeon !== 'object' ||
      !Number.isInteger(dungeon.width) ||
      !Number.isInteger(dungeon.height) ||
      dungeon.width <= 0 ||
      dungeon.height <= 0 ||
      !Array.isArray(dungeon.tiles) ||
      !Array.isArray(dungeon.explored) ||
      !Number.isInteger(nextX) ||
      !Number.isInteger(nextY) ||
      nextX < 0 ||
      nextX >= dungeon.width ||
      nextY < 0 ||
      nextY >= dungeon.height
    ) {
      return true;
    }
    const idx = nextY * dungeon.width + nextX;
    if (
      idx < 0 ||
      idx >= dungeon.tiles.length ||
      idx >= dungeon.explored.length ||
      !isWalkableExploreTileKind(dungeon.tiles[idx]) ||
      dungeon.explored[idx] !== true
    ) {
      return true;
    }
    if (Array.isArray(dungeon.traps)) {
      for (let i = 0; i < dungeon.traps.length; i += 1) {
        const trap = dungeon.traps[i];
        if (
          trap != null &&
          trap.triggered !== true &&
          trap.disarmed !== true &&
          trap.visible !== false &&
          trap.pos != null &&
          trap.pos.x === nextX &&
          trap.pos.y === nextY
        ) {
          if (!isFinalStep || this.exploreAutoWalkDestHadVisibleTrap !== true) {
            return true;
          }
        }
      }
    }
    const hasVisibleMask = Array.isArray(dungeon.visible);
    if (Array.isArray(dungeon.encounters)) {
      for (let i = 0; i < dungeon.encounters.length; i += 1) {
        const enc = dungeon.encounters[i];
        if (
          enc != null &&
          enc.resolved !== true &&
          enc.pos != null &&
          enc.pos.x === nextX &&
          enc.pos.y === nextY &&
          (!hasVisibleMask || dungeon.visible[idx] === true)
        ) {
          if (!isFinalStep || this.exploreAutoWalkDestHadVisibleEncounter !== true) {
            return true;
          }
        }
      }
    }
    if (
      corrodeTide != null &&
      typeof corrodeTide === 'object' &&
      Array.isArray(corrodeTide.floodedMask) &&
      corrodeTide.floodedMask[idx] === true &&
      willCorrodeTideSurgeOnNextStep(corrodeTide, floorThemeTurn)
    ) {
      if (!isFinalStep || this.exploreAutoWalkDestWasImminentSurge !== true) {
        return true;
      }
    }
    return false;
  }

  private tryStartExploreAutoWalkFromStageClick(
    stageX: number,
    stageY: number,
  ): Direction | null {
    if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) {
      return null;
    }
    const state = this.runState;
    if (
      state == null ||
      state.phase !== 'explore' ||
      state.dungeon == null ||
      typeof state.dungeon !== 'object' ||
      state.dungeon.playerPos == null ||
      !Number.isInteger(state.dungeon.playerPos.x) ||
      !Number.isInteger(state.dungeon.playerPos.y) ||
      this.stageDungeonView == null ||
      !Number.isFinite(this.stageDungeonView.width) ||
      !Number.isFinite(this.stageDungeonView.height) ||
      this.stageDungeonView.width <= 0 ||
      this.stageDungeonView.height <= 0
    ) {
      return null;
    }
    const floor = state.dungeon;
    const playerPos = floor.playerPos;
    const isStepGliding =
      this.playerGlideFrom != null &&
      this.playerGlideTo != null &&
      samePoint(this.playerGlideTo, playerPos);
    const cameraPos = isStepGliding ? this.getCurrentPlayerVisualPos(playerPos) : playerPos;
    const metrics = computeViewportMetrics(
      this.stageDungeonView,
      VIEWPORT.width,
      VIEWPORT.height,
      cameraPos,
      SCRATCH_VIEWPORT_METRICS,
    );
    if (!Number.isFinite(metrics.tileSize) || metrics.tileSize <= 0) {
      return null;
    }
    const tileX = Math.floor((stageX - metrics.originX) / metrics.tileSize);
    const tileY = Math.floor((stageY - metrics.originY) / metrics.tileSize);
    if (
      !Number.isInteger(tileX) ||
      !Number.isInteger(tileY) ||
      tileX < 0 ||
      tileY < 0 ||
      tileX >= floor.width ||
      tileY >= floor.height
    ) {
      return null;
    }
    if (
      this.secretRevealBurst != null &&
      this.secretRevealBurst.x === tileX &&
      this.secretRevealBurst.y === tileY
    ) {
      return null;
    }
    // Self-tile (dist=0) and adjacent tile (dist=1) preserve 100% identical R68 single-step behavior
    const dist = Math.abs(tileX - playerPos.x) + Math.abs(tileY - playerPos.y);
    if (dist < 2) {
      return null;
    }
    const activeCorrodeTide = this.getActiveExploreCorrodeTide(state);
    this.ensureExploreAutoWalkBuffers();
    const pathLen = computeExploreAutoWalkPath(
      floor,
      tileX,
      tileY,
      this.exploreAutoWalkDirs,
      this.exploreAutoWalkStepX,
      this.exploreAutoWalkStepY,
      MAX_EXPLORE_AUTOWALK_STEPS,
      activeCorrodeTide,
    );
    if (pathLen < 2) {
      return null;
    }
    const firstDir = exploreAutoWalkDirCodeToDirection(this.exploreAutoWalkDirs[0]!);
    if (firstDir === null) {
      return null;
    }
    const destIdx = tileY * floor.width + tileX;
    const hasVisibleMask = Array.isArray(floor.visible);
    let destHadVisibleEncounter = false;
    if (Array.isArray(floor.encounters) && (!hasVisibleMask || floor.visible[destIdx] === true)) {
      for (let i = 0; i < floor.encounters.length; i += 1) {
        const enc = floor.encounters[i];
        if (
          enc != null &&
          enc.resolved !== true &&
          enc.pos != null &&
          enc.pos.x === tileX &&
          enc.pos.y === tileY
        ) {
          destHadVisibleEncounter = true;
          break;
        }
      }
    }
    let destHadVisibleTrap = false;
    if (Array.isArray(floor.traps)) {
      for (let i = 0; i < floor.traps.length; i += 1) {
        const trap = floor.traps[i];
        if (
          trap != null &&
          trap.triggered !== true &&
          trap.disarmed !== true &&
          trap.visible !== false &&
          trap.pos != null &&
          trap.pos.x === tileX &&
          trap.pos.y === tileY
        ) {
          destHadVisibleTrap = true;
          break;
        }
      }
    }
    const destWasFlooded =
      activeCorrodeTide !== null && activeCorrodeTide.floodedMask[destIdx] === true;
    const destWasImminentSurge =
      destWasFlooded && willCorrodeTideSurgeOnNextStep(activeCorrodeTide, state.floorTheme?.turn);

    this.clearExploreHoverPreview(false);
    this.exploreAutoWalkHead = 1;
    this.exploreAutoWalkLen = pathLen;
    this.exploreAutoWalkCooldownSec = HOLD_MOVE_INTERVAL_SEC;
    this.exploreAutoWalkRunFloor = state.floor;
    this.exploreAutoWalkFloor = floor.floorIndex;
    this.exploreAutoWalkExpectedX = this.exploreAutoWalkStepX[0]!;
    this.exploreAutoWalkExpectedY = this.exploreAutoWalkStepY[0]!;
    this.exploreAutoWalkTargetX = tileX;
    this.exploreAutoWalkTargetY = tileY;
    this.exploreAutoWalkDestHadVisibleEncounter = destHadVisibleEncounter;
    this.exploreAutoWalkDestHadVisibleTrap = destHadVisibleTrap;
    this.exploreAutoWalkDestWasImminentSurge = destWasImminentSurge;
    this.scratchExploreClickTileX = tileX;
    this.scratchExploreClickTileY = tileY;
    this.stageDirty = true;
    return firstDir;
  }

  private resolveExploreStageClickAction(
    stageX: number,
    stageY: number,
  ): ExploreClickAction | null {
    if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) {
      return null;
    }
    const state = this.runState;
    if (
      state == null ||
      state.phase !== 'explore' ||
      state.dungeon == null ||
      typeof state.dungeon !== 'object' ||
      state.dungeon.playerPos == null ||
      !Number.isInteger(state.dungeon.playerPos.x) ||
      !Number.isInteger(state.dungeon.playerPos.y) ||
      this.stageDungeonView == null ||
      !Number.isFinite(this.stageDungeonView.width) ||
      !Number.isFinite(this.stageDungeonView.height) ||
      this.stageDungeonView.width <= 0 ||
      this.stageDungeonView.height <= 0
    ) {
      return null;
    }
    const floor = state.dungeon;
    const playerPos = floor.playerPos;
    const isStepGliding =
      this.playerGlideFrom != null &&
      this.playerGlideTo != null &&
      samePoint(this.playerGlideTo, playerPos);
    const cameraPos = isStepGliding ? this.getCurrentPlayerVisualPos(playerPos) : playerPos;
    const metrics = computeViewportMetrics(
      this.stageDungeonView,
      VIEWPORT.width,
      VIEWPORT.height,
      cameraPos,
      SCRATCH_VIEWPORT_METRICS,
    );
    if (!Number.isFinite(metrics.tileSize) || metrics.tileSize <= 0) {
      return null;
    }
    const tileX = Math.floor((stageX - metrics.originX) / metrics.tileSize);
    const tileY = Math.floor((stageY - metrics.originY) / metrics.tileSize);
    if (
      this.secretRevealBurst != null &&
      this.secretRevealBurst.x === tileX &&
      this.secretRevealBurst.y === tileY
    ) {
      return null;
    }
    SCRATCH_EXPLORE_CLICK_PARAMS.stageX = stageX;
    SCRATCH_EXPLORE_CLICK_PARAMS.stageY = stageY;
    SCRATCH_EXPLORE_CLICK_PARAMS.tileSize = metrics.tileSize;
    SCRATCH_EXPLORE_CLICK_PARAMS.originX = metrics.originX;
    SCRATCH_EXPLORE_CLICK_PARAMS.originY = metrics.originY;
    SCRATCH_EXPLORE_CLICK_PARAMS.dungeon = floor;
    SCRATCH_EXPLORE_CLICK_PARAMS.canAct = true;
    SCRATCH_EXPLORE_CLICK_PARAMS.sanctuaryMode = state.sanctuaryMode === true;
    SCRATCH_EXPLORE_CLICK_PARAMS.vaultMode = state.vaultMode === true;
    SCRATCH_EXPLORE_CLICK_PARAMS.altarMode = state.altarMode === true;
    SCRATCH_EXPLORE_CLICK_PARAMS.eliteTrialMode = state.eliteTrialMode === true;
    SCRATCH_EXPLORE_CLICK_PARAMS.secretRoomMode = state.secretRoomMode === true;
    let action: ExploreClickAction | null;
    try {
      action = resolveExploreClickAction(SCRATCH_EXPLORE_CLICK_PARAMS);
    } finally {
      SCRATCH_EXPLORE_CLICK_PARAMS.dungeon = null;
    }
    if (action !== null) {
      this.scratchExploreClickTileX = tileX;
      this.scratchExploreClickTileY = tileY;
    }
    return action;
  }

  private isHoveringExploreSelfTileAction(stageX: number, stageY: number): boolean {
    if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) {
      return false;
    }
    const state = this.runState;
    if (
      state == null ||
      state.phase !== 'explore' ||
      state.dungeon == null ||
      typeof state.dungeon !== 'object' ||
      state.dungeon.playerPos == null ||
      !Number.isInteger(state.dungeon.playerPos.x) ||
      !Number.isInteger(state.dungeon.playerPos.y) ||
      this.stageDungeonView == null ||
      !Number.isFinite(this.stageDungeonView.width) ||
      !Number.isFinite(this.stageDungeonView.height) ||
      this.stageDungeonView.width <= 0 ||
      this.stageDungeonView.height <= 0
    ) {
      return false;
    }
    const floor = state.dungeon;
    const playerPos = floor.playerPos;
    const isStepGliding =
      this.playerGlideFrom != null &&
      this.playerGlideTo != null &&
      samePoint(this.playerGlideTo, playerPos);
    const cameraPos = isStepGliding ? this.getCurrentPlayerVisualPos(playerPos) : playerPos;
    const metrics = computeViewportMetrics(
      this.stageDungeonView,
      VIEWPORT.width,
      VIEWPORT.height,
      cameraPos,
      SCRATCH_VIEWPORT_METRICS,
    );
    if (!Number.isFinite(metrics.tileSize) || metrics.tileSize <= 0) {
      return false;
    }
    const tileX = Math.floor((stageX - metrics.originX) / metrics.tileSize);
    const tileY = Math.floor((stageY - metrics.originY) / metrics.tileSize);
    if (tileX !== playerPos.x || tileY !== playerPos.y) {
      return false;
    }
    SCRATCH_EXPLORE_CLICK_PARAMS.stageX = stageX;
    SCRATCH_EXPLORE_CLICK_PARAMS.stageY = stageY;
    SCRATCH_EXPLORE_CLICK_PARAMS.tileSize = metrics.tileSize;
    SCRATCH_EXPLORE_CLICK_PARAMS.originX = metrics.originX;
    SCRATCH_EXPLORE_CLICK_PARAMS.originY = metrics.originY;
    SCRATCH_EXPLORE_CLICK_PARAMS.dungeon = floor;
    SCRATCH_EXPLORE_CLICK_PARAMS.canAct = true;
    SCRATCH_EXPLORE_CLICK_PARAMS.sanctuaryMode = state.sanctuaryMode === true;
    SCRATCH_EXPLORE_CLICK_PARAMS.vaultMode = state.vaultMode === true;
    SCRATCH_EXPLORE_CLICK_PARAMS.altarMode = state.altarMode === true;
    SCRATCH_EXPLORE_CLICK_PARAMS.eliteTrialMode = state.eliteTrialMode === true;
    SCRATCH_EXPLORE_CLICK_PARAMS.secretRoomMode = state.secretRoomMode === true;
    let action: ExploreClickAction | null;
    try {
      action = resolveExploreClickAction(SCRATCH_EXPLORE_CLICK_PARAMS);
    } finally {
      SCRATCH_EXPLORE_CLICK_PARAMS.dungeon = null;
    }
    return action !== null;
  }

  private resolveExploreAdjacentSecretWallClickDir(
    stageX: number,
    stageY: number,
  ): Direction | null {
    if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) {
      return null;
    }
    const state = this.runState;
    if (
      state == null ||
      state.phase !== 'explore' ||
      state.secretRoomMode !== true ||
      state.dungeon == null ||
      typeof state.dungeon !== 'object' ||
      state.dungeon.playerPos == null ||
      !Number.isInteger(state.dungeon.playerPos.x) ||
      !Number.isInteger(state.dungeon.playerPos.y)
    ) {
      return null;
    }
    const floor = state.dungeon;
    if (
      !Number.isInteger(floor.width) ||
      !Number.isInteger(floor.height) ||
      floor.width <= 0 ||
      floor.height <= 0 ||
      !Array.isArray(floor.tiles) ||
      !Array.isArray(floor.secretRooms) ||
      floor.secretRooms.length === 0 ||
      this.stageDungeonView == null ||
      !Number.isFinite(this.stageDungeonView.width) ||
      !Number.isFinite(this.stageDungeonView.height) ||
      this.stageDungeonView.width <= 0 ||
      this.stageDungeonView.height <= 0
    ) {
      return null;
    }
    const playerPos = floor.playerPos;
    const isStepGliding =
      this.playerGlideFrom != null &&
      this.playerGlideTo != null &&
      samePoint(this.playerGlideTo, playerPos);
    const cameraPos = isStepGliding ? this.getCurrentPlayerVisualPos(playerPos) : playerPos;
    const metrics = computeViewportMetrics(
      this.stageDungeonView,
      VIEWPORT.width,
      VIEWPORT.height,
      cameraPos,
      SCRATCH_VIEWPORT_METRICS,
    );
    if (!Number.isFinite(metrics.tileSize) || metrics.tileSize <= 0) {
      return null;
    }
    const tileX = Math.floor((stageX - metrics.originX) / metrics.tileSize);
    const tileY = Math.floor((stageY - metrics.originY) / metrics.tileSize);
    if (tileX < 0 || tileY < 0 || tileX >= floor.width || tileY >= floor.height) {
      return null;
    }
    const dx = tileX - playerPos.x;
    const dy = tileY - playerPos.y;
    if (Math.abs(dx) + Math.abs(dy) !== 1) {
      return null;
    }
    if (!Array.isArray(floor.visible) || floor.visible[tileY * floor.width + tileX] !== true) {
      return null;
    }
    if (floor.tiles[tileY * floor.width + tileX] !== 'wall') {
      return null;
    }
    for (let i = 0; i < floor.secretRooms.length; i += 1) {
      const sr = floor.secretRooms[i];
      if (
        sr === null ||
        sr === undefined ||
        typeof sr !== 'object' ||
        sr.revealed !== false ||
        sr.claimed !== false ||
        !isInBoundsGridPoint(sr.crackedWallPos, floor.width, floor.height)
      ) {
        continue;
      }
      if (sr.crackedWallPos.x === tileX && sr.crackedWallPos.y === tileY) {
        if (dx === 1) return 'right';
        if (dx === -1) return 'left';
        if (dy === 1) return 'down';
        return 'up';
      }
    }
    return null;
  }

  private setStageCanvasCursor(cursor: '' | 'pointer'): void {
    this.stagePointerCursor = cursor;
    const canvasStyle = this.game?.canvas?.style;
    if (canvasStyle !== undefined && canvasStyle !== null && canvasStyle.cursor !== cursor) {
      canvasStyle.cursor = cursor;
    }
  }

  private clearBattleStageHover(markDirty = true): void {
    const hadHover = this.hoveredBackAllyPartyIndex !== null;
    this.hoveredBackAllyPartyIndex = null;
    this.hoveredClickableFoeSlotIndex = null;
    this.setStageCanvasCursor('');
    if (hadHover && markDirty) {
      this.stageDirty = true;
    }
  }

  private syncBattleStageHoverValidity(): void {
    if (
      this.hoveredBackAllyPartyIndex === null &&
      this.hoveredClickableFoeSlotIndex === null &&
      this.stagePointerCursor === ''
    ) {
      return;
    }
    if (!this.canInteractWithBattleStage() || this.currentVm.battle === null) {
      const keepExploreHoverCursor =
        this.hasActiveExploreHoverPreview() && this.canInteractWithExploreStage();
      if (
        this.hoveredBackAllyPartyIndex !== null ||
        this.hoveredClickableFoeSlotIndex !== null ||
        !keepExploreHoverCursor
      ) {
        this.clearBattleStageHover(false);
        if (keepExploreHoverCursor) {
          this.setStageCanvasCursor('pointer');
        }
      }
      return;
    }
    if (this.hoveredBackAllyPartyIndex !== null) {
      const { allies } = resolveBattleUnits(this.currentVm.battle);
      let stillValid = false;
      for (let i = 0; i < allies.length; i += 1) {
        const entry = allies[i];
        if (!entry || entry.isFront) {
          continue;
        }
        if (
          this.resolveBackAllyPartySlotIndex(entry) === this.hoveredBackAllyPartyIndex &&
          !entry.unit.isActive &&
          safeInt(entry.unit.hp, 0) > 0
        ) {
          stillValid = true;
          break;
        }
      }
      if (!stillValid) {
        this.clearBattleStageHover(false);
      }
      return;
    }
    if (this.hoveredClickableFoeSlotIndex !== null) {
      const { foes } = resolveBattleUnits(this.currentVm.battle);
      let livingFoeCount = 0;
      let hoveredAlive = false;
      for (let i = 0; i < foes.length; i += 1) {
        const entry = foes[i];
        if (!entry || safeInt(entry.unit.hp, 0) <= 0) {
          continue;
        }
        livingFoeCount += 1;
        if (entry.slotIndex === this.hoveredClickableFoeSlotIndex) {
          hoveredAlive = true;
        }
      }
      if (livingFoeCount < 2 || !hoveredAlive) {
        this.clearBattleStageHover(false);
      }
      return;
    }
    if (this.stagePointerCursor !== '') {
      this.clearBattleStageHover(false);
    }
  }

  private hitTestStageBackAllyPartyIndex(
    stageX: number,
    stageY: number,
    battle: BattleView,
  ): number | null {
    const { allies } = resolveBattleUnits(battle);
    let count = 0;
    for (let i = 0; i < allies.length; i += 1) {
      const entry = allies[i];
      if (!entry || entry.isFront) {
        continue;
      }
      const partyIndex = this.resolveBackAllyPartySlotIndex(entry);
      const alive = !entry.unit.isActive && safeInt(entry.unit.hp, 0) > 0;
      const badgeBottomY = computeBackAllyKeyBadgeBottomY(entry.pos.y, entry.size);
      let slot = this.backAllyHitTargetsScratch[count];
      if (slot === undefined) {
        slot = {
          partyIndex,
          pos: entry.pos,
          size: entry.size,
          alive,
          badgeBottomY,
        };
        this.backAllyHitTargetsScratch.push(slot);
      } else {
        slot.partyIndex = partyIndex;
        slot.pos = entry.pos;
        slot.size = entry.size;
        slot.alive = alive;
        slot.badgeBottomY = badgeBottomY;
      }
      count += 1;
    }
    this.backAllyHitTargetsScratch.length = count;
    if (count === 0) {
      return null;
    }
    return hitTestBattleBackAllySlot(stageX, stageY, this.backAllyHitTargetsScratch);
  }

  private hitTestStageClickableFoeSlotIndex(
    stageX: number,
    stageY: number,
    battle: BattleView,
  ): number | null {
    if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) {
      return null;
    }
    const { foes } = resolveBattleUnits(battle);
    let livingFoeCount = 0;
    for (let i = 0; i < foes.length; i += 1) {
      if ((foes[i]?.unit.hp ?? 0) > 0) {
        livingFoeCount += 1;
      }
    }
    if (livingFoeCount < 2) {
      return null;
    }
    for (let i = 0; i < foes.length; i += 1) {
      const entry = foes[i];
      if (!entry || entry.unit.hp <= 0) {
        continue;
      }
      const halfHit = entry.size * 0.56;
      const inSprite =
        Math.abs(stageX - entry.pos.x) <= halfHit &&
        Math.abs(stageY - entry.pos.y) <= halfHit;
      let inBackMiniPlate = false;
      if (!entry.isFront) {
        const plateRect = computeBackFoeMiniPlateRect(entry.pos, 178, 60, entry.size);
        inBackMiniPlate =
          stageX >= plateRect.x &&
          stageX <= plateRect.x + plateRect.width &&
          stageY >= plateRect.y - 8 &&
          stageY <= plateRect.y + plateRect.height + 4;
      }
      if (inSprite || inBackMiniPlate) {
        return entry.slotIndex;
      }
    }
    return null;
  }

  private readonly handleStagePointerMove = (pointer: Phaser.Input.Pointer): void => {
    if (!pointer) {
      this.clearExploreHoverPreview();
      this.clearBattleStageHover();
      return;
    }
    const rawTarget = (pointer.event as { target?: unknown } | undefined)?.target;
    const canvas = this.game?.canvas;
    if (rawTarget !== undefined && rawTarget !== null && canvas && rawTarget !== canvas) {
      this.clearExploreHoverPreview();
      this.clearBattleStageHover();
      return;
    }
    if (!this.canInteractWithBattleStage() || this.currentVm.battle === null) {
      if (this.canInteractWithExploreStage()) {
        if (this.hoveredBackAllyPartyIndex !== null || this.hoveredClickableFoeSlotIndex !== null) {
          this.clearBattleStageHover();
        }
        this.updateExploreHoverPreview(pointer.x, pointer.y);
        return;
      }
      this.clearExploreHoverPreview();
      this.clearBattleStageHover();
      return;
    }
    this.clearExploreHoverPreview(true, false);
    const nextHoveredBackAlly = this.hitTestStageBackAllyPartyIndex(
      pointer.x,
      pointer.y,
      this.currentVm.battle,
    );
    const nextHoveredFoeSlot =
      nextHoveredBackAlly === null
        ? this.hitTestStageClickableFoeSlotIndex(pointer.x, pointer.y, this.currentVm.battle)
        : null;
    this.hoveredClickableFoeSlotIndex = nextHoveredFoeSlot;
    this.setStageCanvasCursor(
      nextHoveredBackAlly !== null || nextHoveredFoeSlot !== null ? 'pointer' : '',
    );
    if (nextHoveredBackAlly !== this.hoveredBackAllyPartyIndex) {
      this.hoveredBackAllyPartyIndex = nextHoveredBackAlly;
      this.stageDirty = true;
    }
  };

  private readonly handleStagePointerOut = (): void => {
    this.clearExploreHoverPreview();
    this.clearBattleStageHover();
  };

  private readonly handleStagePointerDown = (pointer: Phaser.Input.Pointer): void => {
    this.unlockAudioIfNeeded();
    if (!pointer) {
      return;
    }
    if (
      (pointer.button !== undefined && pointer.button !== 0) ||
      (typeof pointer.rightButtonDown === 'function' && pointer.rightButtonDown())
    ) {
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
      return;
    }
    const rawTarget = (pointer.event as { target?: unknown } | undefined)?.target;
    const canvas = this.game?.canvas;
    if (rawTarget !== undefined && rawTarget !== null && canvas && rawTarget !== canvas) {
      this.clearExploreHoverPreview();
      return;
    }
    if (this.isBattleEntranceInputLocked()) {
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
      this.clearBattleStageHover(false);
      this.skipBattleEntrance();
      return;
    }
    if (this.canInteractWithExploreStage()) {
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
      const autoWalkDir = this.tryStartExploreAutoWalkFromStageClick(pointer.x, pointer.y);
      if (autoWalkDir !== null) {
        this.setStageCanvasCursor('');
        this.triggerExploreClickTileFeedback(
          this.scratchExploreClickTileX,
          this.scratchExploreClickTileY,
        );
        this.dispatch({ type: 'move', dir: autoWalkDir }, false, 0);
        return;
      }
      const clickAction = this.resolveExploreStageClickAction(pointer.x, pointer.y);
      if (clickAction !== null) {
        this.setStageCanvasCursor('');
        this.triggerExploreClickTileFeedback(
          this.scratchExploreClickTileX,
          this.scratchExploreClickTileY,
        );
        this.dispatch(clickAction, false, 0);
      }
      return;
    }
    if (!this.canInteractWithBattleStage() || this.currentVm.battle === null) {
      return;
    }
    const clickedBackAllyIdx = this.hitTestStageBackAllyPartyIndex(
      pointer.x,
      pointer.y,
      this.currentVm.battle,
    );
    if (clickedBackAllyIdx !== null) {
      if (this.stageSwitchLockRemainingSec > 0) {
        return;
      }
      this.stageSwitchLockRemainingSec = STAGE_SWITCH_LOCK_DURATION_SEC;
      this.clearBattleStageHover(false);
      if (this.runState?.phase === 'battle' && this.runState.battle !== null) {
        this.dispatchOrDeferInteractiveBattleAction({
          kind: 'switch',
          memberIndex: clickedBackAllyIdx,
        });
      } else {
        this.dispatch({ type: 'switch_active', memberIndex: clickedBackAllyIdx });
      }
      return;
    }
    const clickedFoeSlotIdx = this.hitTestStageClickableFoeSlotIndex(
      pointer.x,
      pointer.y,
      this.currentVm.battle,
    );
    if (clickedFoeSlotIdx !== null) {
      this.selectBattleTarget(clickedFoeSlotIdx);
    }
  };

  private readonly handlePageHide = (): void => {
    this.flushSaveSilently('pagehide');
  };

  private readonly handleBeforeUnload = (): void => {
    this.flushSaveSilently('beforeunload');
  };

  private readonly handleWindowStorage = (event: StorageEvent): void => {
    if (this.cleanedUp || this.isPreview || this.isIsolatedBootMode) {
      return;
    }
    if (event == null || typeof event !== 'object') {
      return;
    }
    let eventArea: Storage | null | undefined;
    let eventKey: string | null | undefined;
    try {
      eventArea = event.storageArea;
      eventKey = event.key;
    } catch {
      return;
    }
    if (eventArea != null) {
      let local: Storage | null = null;
      let readable = false;
      try {
        if (typeof window !== 'undefined' && window.localStorage != null) {
          local = window.localStorage;
          readable = true;
        }
      } catch {
        readable = false;
      }
      if (!readable || eventArea !== local) {
        return;
      }
    }
    const effect = classifyCrossTabStorageEvent(eventKey, this.activeSaveSlotId);
    if (effect.kind === 'ignore') {
      return;
    }
    this.invalidateBaseCampSaveSlotsCache();
    if (effect.kind === 'other_slot_mutated' || effect.kind === 'active_slot_pointer_changed') {
      if (this.baseCampOpen || this.chronicleModal?.isOpen()) {
        this.refreshViewModel();
      }
      return;
    }
    this.crossTabConflictDetected = true;
    this.persistRun = false;
    this.persistMeta = false;
    this.cancelPendingRunSave();
    this.runSaveDirty = false;
    this.autosaveController?.reset();
    this.pendingTerminalSettlementBaseline = null;
    this.lastSyncedReplayRef = null;
    this.runWriteFailed = false;
    this.metaWriteFailed = false;
    this.saveWriteFailed = false;
    this.settlementCleanupBlocked = false;
    this.settlementMetaBlocked = false;
    this.saveNotice = withSlotNoticePrefix(
      {
        tone: 'warn',
        text: '▲ 检测到其他标签页已修改当前存档：已暂停本页自动保存以防覆盖新进度，请刷新页面同步',
      },
      this.activeSaveSlotId,
    );
    this.baseCampSaveSlotNotice = {
      tone: 'warn',
      text: `▲ 检测到其他标签页已修改档位 ${this.activeSaveSlotId + 1}：已暂停本页自动保存以防覆盖，请刷新页面或切换档位同步。`,
    };
    this.refreshViewModel();
  };

  private readonly handleVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.flushSaveSilently('visibility_hidden');
      this.clearExploreAutoWalkPath(true, true);
      this.clearExploreHoverPreview();
      this.clearHeldMovement(true);
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
      this.clearBattleStageHover();
      this.stageSwitchLockRemainingSec = 0;
    }
  };

  private readonly handleReducedMotionChange = (event: MediaQueryListEvent): void => {
    this.osReducedMotion = event.matches;
    this.syncMotionStimulusMode();
  };

  private syncContainerMotionClasses(): void {
    if (this.uiContainer === null) {
      return;
    }
    this.uiContainer.classList.toggle('nc-motion--reduced', this.reducedMotion);
    this.uiContainer.classList.toggle('nc-motion--full', !this.reducedMotion);
    if (this.uiContainer.dataset) {
      this.uiContainer.dataset.ncMotion = this.reducedMotion ? 'reduced' : 'full';
    }
  }

  private syncMotionStimulusMode(): void {
    const effective = resolveEffectiveMotionMode(this.storedMotionChoice, this.osReducedMotion);
    this.reducedMotion = effective === 'reduced';
    this.reducedStimulus = resolveReducedStimulus(this.storedMotionChoice, this.osReducedMotion);
    this.vfx.setReducedMotion(this.reducedMotion);
    this.vfx.setReducedStimulus(this.reducedStimulus);
    this.bossStageDirector.setReducedMotion(this.reducedMotion);
    this.bossStageDirector.setReducedStimulus(this.reducedStimulus);
    this.audio.setReducedStimulus(this.reducedMotion || this.reducedStimulus);
    this.syncContainerMotionClasses();
    const calm = this.reducedMotion || this.reducedStimulus;
    if (calm) {
      this.playerWallBump = null;
      if (this.shrineBurst !== null) {
        this.shrineBurst.durationSec = Math.min(
          this.shrineBurst.durationSec,
          SHRINE_BURST_REDUCED_DURATION_SEC,
        );
      }
      if (this.trapBurst !== null) {
        this.trapBurst.durationSec = Math.min(
          this.trapBurst.durationSec,
          TRAP_BURST_REDUCED_DURATION_SEC,
        );
      }
      if (this.tideSurgeBurst !== null) {
        this.tideSurgeBurst.durationSec = Math.min(
          this.tideSurgeBurst.durationSec,
          TIDE_SURGE_BURST_REDUCED_DURATION_SEC,
        );
      }
      if (this.altarBurst !== null) {
        this.altarBurst.durationSec = Math.min(
          this.altarBurst.durationSec,
          ALTAR_BURST_REDUCED_DURATION_SEC,
        );
      }
      if (this.secretRevealBurst !== null) {
        this.secretRevealBurst.durationSec = Math.min(
          this.secretRevealBurst.durationSec,
          SECRET_REVEAL_BURST_REDUCED_DURATION_SEC,
        );
      }
      if (this.clickTileFeedbackRemainingSec > 0) {
        this.clickTileFeedbackDurationSec = Math.min(
          this.clickTileFeedbackDurationSec,
          CLICK_TILE_FEEDBACK_REDUCED_DURATION_SEC,
        );
        this.clickTileFeedbackRemainingSec = Math.min(
          this.clickTileFeedbackRemainingSec,
          this.clickTileFeedbackDurationSec,
        );
      }
      this.foeTrailHpByUid.clear();
      this.foeTrailToneByUid.clear();
      this.hasActiveFoeTrail = false;
    }
    if (this.reducedMotion) {
      this.shrineBurst = null;
      this.trapBurst = null;
      this.tideSurgeBurst = null;
      this.altarBurst = null;
      this.secretRevealBurst = null;
      if (
        Number.isFinite(this.boundOutroConvergeRemainingSec) &&
        this.boundOutroConvergeRemainingSec > 0
      ) {
        this.boundOutroConvergeRemainingSec = Math.min(this.boundOutroConvergeRemainingSec, 0.16);
      }
      if (Number.isFinite(this.battleOutroRemainingSec) && this.battleOutroRemainingSec > 0) {
        this.battleOutroRemainingSec = Math.min(
          this.battleOutroRemainingSec,
          this.battleOutroHideFoePlate ? 0.62 : 0.42,
        );
      }
      if (
        this.battleEntrance.isActive() &&
        this.battleEntrance.getSnapshot().mode !== 'reduced'
      ) {
        this.skipBattleEntrance();
      }
    } else if (
      this.reducedStimulus &&
      Number.isFinite(this.battleOutroRemainingSec) &&
      this.battleOutroRemainingSec > 0
    ) {
      this.battleOutroRemainingSec = Math.min(
        this.battleOutroRemainingSec,
        this.battleOutroHideFoePlate ? 0.96 : 0.56,
      );
    }
    if (
      Number.isFinite(this.battleTurnCadenceRemainingSec) &&
      this.battleTurnCadenceRemainingSec > 0
    ) {
      this.battleTurnCadenceRemainingSec = Math.min(
        this.battleTurnCadenceRemainingSec,
        this.getBattleTurnCadenceSec(),
      );
    }
    this.refreshViewModel();
    this.stageDirty = true;
  }

  private toggleMotionMode(): void {
    const effective = resolveEffectiveMotionMode(this.storedMotionChoice, this.osReducedMotion);
    const next: MotionMode = effective === 'full' ? 'reduced' : 'full';
    this.storedMotionChoice = next;
    if (!this.isPreview) {
      saveStoredMotionMode(next);
    }
    this.syncMotionStimulusMode();
    this.audio.playCue('ui-click', { variant: 'confirm' });
  }

  constructor(options?: ExploreSceneOptions) {
    super({ key: 'ExploreScene' });
    this.uiContainerOption = options?.uiContainer;
    this.previewScenario = resolvePreviewScenario();
    this.isPreview = this.previewScenario !== null;
    this.osReducedMotion = detectReducedMotion();
    this.storedMotionChoice = this.isPreview ? 'full' : loadStoredMotionMode();
    this.reducedMotion =
      resolveEffectiveMotionMode(this.storedMotionChoice, this.osReducedMotion) === 'reduced';
    this.reducedStimulus = resolveReducedStimulus(this.storedMotionChoice, this.osReducedMotion);
    this.audio = new NightcodexAudio({
      reducedStimulus: this.reducedMotion || this.reducedStimulus,
    });
    this.vfx = new BattleVfxDirector({
      reducedMotion: this.reducedMotion,
      reducedStimulus: this.reducedStimulus,
      calloutClarity: true,
    });
    this.bossStageDirector = new BossStageDirector({
      reducedMotion: this.reducedMotion,
      reducedStimulus: this.reducedStimulus,
    });

    if (this.previewScenario !== null) {
      this.persistRun = false;
      this.persistMeta = false;
      this.metaProtected = false;
      this.runProtected = false;
      this.browserRunModes = BROWSER_PREVIEW_RUN_MODE_FLAGS;
      this.vaultModeEnabled = false;
      this.trapModeEnabled = false;
      this.floorThemeModeEnabled = false;
      this.battleRewardModeEnabled = false;
      this.relicSynergyModeEnabled = false;
      this.eliteTrialModeEnabled = false;
      this.altarModeEnabled = false;
      this.secretRoomModeEnabled = false;
      this.bootSeedBase = DEFAULT_SEED;
      this.replayRecorder = null;
      this.replayUnavailableReason = 'preview_mode';
      this.runState = null;
      this.vmSource = createPreviewViewModelSource(this.previewScenario);
    } else {
      const search = typeof window !== 'undefined' ? window.location.search : '';
      this.browserRunModes = resolveBrowserRunModeFlags(search);
      this.vaultModeEnabled = this.browserRunModes.vaultMode;
      this.trapModeEnabled = this.browserRunModes.trapMode;
      this.floorThemeModeEnabled = this.browserRunModes.floorThemeMode;
      this.battleRewardModeEnabled = this.browserRunModes.battleRewardMode;
      this.relicSynergyModeEnabled = this.browserRunModes.relicSynergyMode;
      this.eliteTrialModeEnabled = this.browserRunModes.eliteTrialMode;
      this.altarModeEnabled = this.browserRunModes.altarMode;
      this.secretRoomModeEnabled = this.browserRunModes.secretRoomMode;
      const bootQuery = parseBootQuery(search);
      const isIsolatedBoot =
        !bootQuery.forceResume && (bootQuery.explicitSeed !== null || bootQuery.freshMeta);
      this.isIsolatedBootMode = isIsolatedBoot;
      const rawBootStorage = isIsolatedBoot ? null : resolveDefaultStorage();
      this.activeSaveSlotId =
        !isIsolatedBoot && rawBootStorage !== null ? getActiveSaveSlot(rawBootStorage) : 0;
      const bootStorage =
        !isIsolatedBoot && rawBootStorage !== null
          ? this.activeSaveSlotId === 0
            ? rawBootStorage
            : createSlotScopedStorage(rawBootStorage, this.activeSaveSlotId)
          : undefined;
      const settlementRecovery =
        !isIsolatedBoot && bootStorage !== undefined && bootStorage !== null
          ? recoverPendingSettlementInStorage(bootStorage, { content: CONTENT_PACK })
          : null;
      const settlementTxnVersionMismatch =
        settlementRecovery !== null && settlementRecovery.reason === 'version_mismatch';
      const settlementWalUnresolved =
        settlementTxnVersionMismatch ||
        (settlementRecovery !== null &&
          settlementRecovery.status !== 'none' &&
          settlementRecovery.txnCleared === false);
      const settlementMetaBlocked =
        settlementTxnVersionMismatch ||
        (settlementWalUnresolved &&
          (settlementRecovery.reason === 'roll_forward_write_failed' ||
            settlementRecovery.reason === 'meta_unreadable' ||
            settlementRecovery.reason === 'meta_version_mismatch'));
      const settlementRecovered =
        settlementRecovery !== null &&
        !settlementWalUnresolved &&
        (settlementRecovery.status === 'rolled_forward' ||
          settlementRecovery.status === 'completed_cleanup');
      // When WAL roll-forward/meta inspection is unresolved, read meta without `.bak` healing
      // so we never clobber the torn primary over a pending WAL.
      const metaRes = isIsolatedBoot
        ? ({ status: 'empty', reason: 'not_found' } as const)
        : loadMetaSave(bootStorage, {
            healPrimaryOnRecovery: !settlementMetaBlocked,
          });
      // Never load/resume the lingering already-settled run when any WAL state is unresolved;
      // keep WAL intact and mark `saveWriteFailed` so next healthy boot finishes recovery.
      const runRes =
        isIsolatedBoot || settlementWalUnresolved
          ? ({ status: 'empty', reason: 'not_found' } as const)
          : loadRunSave(bootStorage);
      const metaRecoveredFromBackup = metaRes.status === 'ok' && metaRes.recoveredFromBackup === true;
      const runRecoveredFromBackup = runRes.status === 'ok' && runRes.recoveredFromBackup === true;
      const bootPlan = resolveBootPlan(
        bootQuery,
        metaRes,
        runRes,
        {
          defaultSeed: DEFAULT_SEED,
          defaultFloors: DEFAULT_MAX_FLOORS,
          authoritativeTotalSpecies: CONTENT_PACK.species.length,
        },
        bootStorage,
      );

      const metaDegraded =
        metaRes.status === 'corrupted' || metaRes.status === 'version_mismatch';
      const runDegraded =
        runRes.status === 'corrupted' ||
        runRes.status === 'version_mismatch' ||
        bootPlan.notice === 'run_degraded';

      this.persistRun = bootPlan.persistRun && !settlementWalUnresolved;
      this.persistMeta = bootPlan.persistMeta && !metaDegraded && !settlementMetaBlocked;
      this.metaProtected = metaDegraded || settlementMetaBlocked;
      this.runProtected = !isIsolatedBoot && (!bootPlan.persistRun || settlementWalUnresolved);
      this.settlementCleanupBlocked = settlementWalUnresolved;
      this.settlementMetaBlocked = settlementMetaBlocked;
      if (settlementWalUnresolved) {
        this.syncAggregateSaveWriteFailed();
      }
      this.bootSeedBase = bootPlan.seed;
      this.metaProgress = metaRes.status === 'ok' ? metaRes.data : null;
      const metaMigratedFromVersion =
        this.persistMeta && bootPlan.metaLoaded && metaRes.status === 'ok'
          ? metaRes.data.migratedFromVersion
          : undefined;
      this.preRunBestFloor = this.metaProgress?.bestFloor ?? 0;
      this.preRunUnlockedRelicIds = [...(this.metaProgress?.unlockedRelicIds ?? [])];

      if (bootPlan.mode === 'resume' && bootPlan.resumedState !== null) {
        if (runRes.status === 'ok' && runRes.data.preRunBaseline !== undefined) {
          this.preRunBestFloor = runRes.data.preRunBaseline.bestFloor;
          this.preRunUnlockedRelicIds = [...runRes.data.preRunBaseline.unlockedRelicIds];
          this.preRunUnboundStarterIds = [...runRes.data.preRunBaseline.unboundStarterIds];
        } else {
          this.preRunUnboundStarterIds = [];
        }
        this.runState = bootPlan.resumedState;
        this.hydrateReplayRecorderForResumedRun(bootStorage, this.runState);
        this.activeBattleEncounterId = this.runState.battle?.encounterId ?? null;
        this.hasSavedProgress = true;
        const resumedHealed =
          runRes.status === 'ok' &&
          (bootPlan.resumedState.codex.totalSpeciesCount !==
            runRes.data.state.codex.totalSpeciesCount ||
            bootPlan.resumedState.codex.globalBonusBp !== runRes.data.state.codex.globalBonusBp ||
            (runRes.data.migratedLegacyFields !== undefined &&
              runRes.data.migratedLegacyFields.length > 0));
        if (resumedHealed && this.persistRun) {
          const healedRunWrite = saveRunState(this.runState, bootStorage, undefined, {
            preRunBaseline: this.getRunPreRunBaseline(),
          });
          if (healedRunWrite.ok) {
            this.noteQuotaReplayReclaimed(healedRunWrite);
          } else {
            this.runWriteFailed = true;
            this.syncAggregateSaveWriteFailed();
          }
        }
        const healedResumedMeta =
          this.metaProgress !== null
            ? normalizeMetaProgressCodexForPack(this.metaProgress, CONTENT_PACK.species.length)
            : null;
        const resumedMetaNeedsSync =
          this.metaProgress !== null && healedResumedMeta !== this.metaProgress;
        if (
          this.persistMeta &&
          !metaDegraded &&
          this.metaProgress !== null &&
          (resumedMetaNeedsSync || metaMigratedFromVersion !== undefined)
        ) {
          if (healedResumedMeta !== null) {
            this.metaProgress = healedResumedMeta;
          }
          const metaWrite = saveMetaProgress(this.metaProgress, bootStorage, undefined, {
            content: CONTENT_PACK,
          });
          if (metaWrite.ok) {
            this.noteQuotaReplayReclaimed(metaWrite);
          } else {
            this.metaWriteFailed = true;
            this.syncAggregateSaveWriteFailed();
          }
        }
      } else {
        const preRunMeta = this.metaProgress;
        const useHubLoadout = !isIsolatedBoot && preRunMeta !== null;
        const hubMetaForBoot: MetaProgress | null =
          useHubLoadout &&
          bootPlan.initialCodex !== undefined &&
          bootPlan.initialCodex !== preRunMeta.codex
            ? { ...preRunMeta, codex: bootPlan.initialCodex }
            : preRunMeta;
        const freshSeed =
          useHubLoadout && bootQuery.explicitSeed === null && preRunMeta.runsAttempted > 0
            ? deriveEmbarkSeed(bootPlan.seed, preRunMeta.runsAttempted)
            : bootPlan.seed;
        const bootIntoBaseCamp =
          useHubLoadout &&
          this.persistRun &&
          preRunMeta.lastRunSummary != null &&
          !runDegraded;

        const initialModePatch = buildBrowserRunModeLoadoutPatch(this.browserRunModes);
        if (useHubLoadout && hubMetaForBoot !== null) {
          const hubLoadout = buildHubRunLoadout(hubMetaForBoot, CONTENT_PACK, {
            maxFloors: bootPlan.maxFloors,
            rollStarterAffixes: true,
            ...initialModePatch,
          });
          this.preRunUnboundStarterIds = hubLoadout.starterParty
            .map((spec) => spec.speciesId)
            .filter((id) => (preRunMeta.codex.entries[id]?.pactedCount ?? 0) === 0);
          if (bootIntoBaseCamp) {
            this.replayRecorder = null;
            this.replayUnavailableReason = 'awaiting_embark';
            this.lastSyncedReplayRef = null;
            this.runState = createRun(freshSeed, hubLoadout);
          } else {
            this.runState = this.startFreshRunWithReplay(freshSeed, hubLoadout);
          }
        } else {
          this.preRunUnboundStarterIds = DEFAULT_STARTER_PARTY.map((spec) => spec.speciesId).filter(
            (id) => (preRunMeta?.codex.entries[id]?.pactedCount ?? 0) === 0,
          );
          const freshLoadout: Loadout = {
            starterParty: DEFAULT_STARTER_PARTY,
            maxFloors: bootPlan.maxFloors,
            content: CONTENT_PACK,
            rollStarterAffixes: true,
            ...initialModePatch,
            ...(bootPlan.initialCodex !== undefined ? { codex: bootPlan.initialCodex } : {}),
            ...(bootPlan.initialUnlockedRelicIds !== undefined
              ? { unlockedRelicIds: bootPlan.initialUnlockedRelicIds }
              : {}),
          };
          if (bootIntoBaseCamp) {
            this.replayRecorder = null;
            this.replayUnavailableReason = 'awaiting_embark';
            this.lastSyncedReplayRef = null;
            this.runState = createRun(freshSeed, { ...freshLoadout, rollStarterAffixes: true });
          } else {
            this.runState = this.startFreshRunWithReplay(freshSeed, freshLoadout);
          }
        }

        if (bootIntoBaseCamp) {
          if (this.metaProgress !== null) {
            const healedMeta = normalizeMetaProgressCodexForPack(
              this.metaProgress,
              CONTENT_PACK.species.length,
            );
            if (healedMeta !== this.metaProgress || metaMigratedFromVersion !== undefined) {
              this.metaProgress = healedMeta;
              if (this.persistMeta && !metaDegraded) {
                const metaWrite = saveMetaProgress(this.metaProgress, bootStorage, undefined, {
                  content: CONTENT_PACK,
                });
                if (metaWrite.ok) {
                  this.noteQuotaReplayReclaimed(metaWrite);
                } else {
                  this.metaWriteFailed = true;
                  this.syncAggregateSaveWriteFailed();
                }
              }
            }
          }
          this.openBaseCampOnCreate = true;
          this.hasSavedProgress = true;
        } else {
          if (this.persistRun) {
            const runWrite = saveRunState(this.runState, bootStorage, undefined, {
              preRunBaseline: this.getRunPreRunBaseline(),
            });
            if (runWrite.ok) {
              if (!this.noteQuotaReplayReclaimed(runWrite)) {
                this.syncPersistedReplayForCurrentRun(bootStorage, this.runState);
              }
              this.hasSavedProgress = true;
            } else {
              this.runWriteFailed = true;
              this.syncAggregateSaveWriteFailed();
            }
          }
          const freshMetaMissing = this.metaProgress === null;
          const healedFreshMeta =
            this.metaProgress !== null
              ? normalizeMetaProgressCodexForPack(this.metaProgress, CONTENT_PACK.species.length)
              : null;
          const freshMetaDenominatorHealed =
            this.metaProgress !== null && healedFreshMeta !== this.metaProgress;
          if (
            this.persistMeta &&
            !metaDegraded &&
            (freshMetaMissing ||
              freshMetaDenominatorHealed ||
              metaMigratedFromVersion !== undefined)
          ) {
            if (freshMetaMissing) {
              this.metaProgress = mergeMetaFromRun(null, this.runState, {
                authoritativeTotalSpecies: CONTENT_PACK.species.length,
              });
            } else if (healedFreshMeta !== null) {
              this.metaProgress = healedFreshMeta;
            }
            const metaWrite = saveMetaProgress(this.metaProgress!, bootStorage, undefined, {
              content: CONTENT_PACK,
            });
            if (metaWrite.ok) {
              this.noteQuotaReplayReclaimed(metaWrite);
              this.hasSavedProgress = true;
            } else {
              this.metaWriteFailed = true;
              this.syncAggregateSaveWriteFailed();
            }
          }
        }
      }

      const activeNoticeSlotId: SaveSlotId | undefined =
        !this.isIsolatedBootMode && (this.activeSaveSlotId === 1 || this.activeSaveSlotId === 2)
          ? this.activeSaveSlotId
          : undefined;
      const bootNoticeOptions: BootSaveNoticeOptions | undefined =
        metaMigratedFromVersion !== undefined ||
        metaRecoveredFromBackup ||
        runRecoveredFromBackup ||
        settlementRecovered ||
        activeNoticeSlotId !== undefined
          ? {
              ...(metaMigratedFromVersion !== undefined ? { metaMigratedFromVersion } : {}),
              metaBoundCount: this.metaProgress?.codex.pactedSpeciesCount,
              metaTotalCount: this.metaProgress?.codex.totalSpeciesCount,
              ...(metaRecoveredFromBackup ? { metaRecoveredFromBackup: true } : {}),
              ...(runRecoveredFromBackup ? { runRecoveredFromBackup: true } : {}),
              ...(settlementRecovered ? { settlementRecovered: true } : {}),
              ...(activeNoticeSlotId !== undefined ? { saveSlotId: activeNoticeSlotId } : {}),
            }
          : undefined;

      this.saveNotice = this.saveWriteFailed
        ? {
            tone: 'warn',
            text: SAVE_WRITE_FAILED_NOTICE_TEXT,
          }
        : resolveBootSaveNotice(
            bootPlan.notice,
            metaDegraded,
            runDegraded,
            this.runState,
            this.persistRun,
            bootNoticeOptions,
          );

      this.vmSource = createLiveViewModelSource(
        () => {
          if (this.runState === null) {
            throw new Error('Live RunState is unavailable');
          }
          return this.runState;
        },
        {
          content: CONTENT_PACK,
          getAudioMuted: () => this.audio.isMuted(),
          getSelectedTargetIndex: () =>
            this.hasManualTargetSelection ? this.selectedTargetIndex : undefined,
          getMetaProgress: () => this.metaProgress,
        },
      );
    }

    this.currentVm = this.readSnapshot();
    this.lastDungeonSource = this.currentVm.dungeon;
    const initialFloorTheme =
      this.runState?.floorThemeMode === true ? this.runState.floorTheme : undefined;
    this.lastFloorThemeSource = initialFloorTheme;
    const initialSecretRooms =
      this.runState?.secretRoomMode === true ? this.runState.dungeon?.secretRooms : undefined;
    this.lastSecretRoomsSource = initialSecretRooms;
    this.stageDungeonView = buildStageDungeonView(
      this.currentVm.dungeon,
      initialFloorTheme,
      initialSecretRooms,
    );
  }

  public create(): void {
    if (
      this.sceneCreated ||
      this.hud !== null ||
      this.shrineOfferModal !== null ||
      this.sanctuaryModal !== null ||
      this.vaultOfferModal !== null ||
      this.altarOfferModal !== null ||
      this.eliteTrialModal !== null ||
      this.settlementOverlay !== null ||
      this.baseCampOverlay !== null ||
      this.pactReplaceModal !== null ||
      this.codexModal !== null ||
      this.chronicleModal !== null ||
      this.uiContainer !== null ||
      this.reducedMotionMql !== null ||
      this.stageImage !== null ||
      this.stageTexture !== null
    ) {
      this.handleSceneShutdown();
    }
    this.cleanedUp = false;
    this.crossTabConflictDetected = false;
    this.sceneCreated = true;
    this.autosaveController?.reset();
    this.runSaveDirty = false;
    if (this.audioDisposed) {
      this.audio = new NightcodexAudio({
        reducedStimulus: this.reducedMotion || this.reducedStimulus,
      });
      this.audioDisposed = false;
    }
    this.elapsedSec = 0;
    this.frameAccumSec = 0;
    this.stageDirty = true;

    this.uiContainer = this.resolveUiContainer();

    if (this.textures.exists(STAGE_TEXTURE_KEY)) {
      this.textures.remove(STAGE_TEXTURE_KEY);
    }
    const canvasTex = this.textures.createCanvas(
      STAGE_TEXTURE_KEY,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    this.stageTexture = canvasTex;
    this.stageCtx = canvasTex !== null ? canvasTex.getContext() : null;
    if (canvasTex !== null) {
      this.stageImage = this.add.image(
        VIEWPORT.width / 2,
        VIEWPORT.height / 2,
        STAGE_TEXTURE_KEY,
      );
    }

    if (this.uiContainer !== null) {
      this.hud = mountHud(this.uiContainer, {
        onSelectPartySlot: (slotIndex: number) => {
          this.unlockAudioIfNeeded();
          if (this.isBaseCampBlocking()) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.bufferBattleEntranceAction({ kind: 'switch', memberIndex: slotIndex });
            this.skipBattleEntrance();
            return;
          }
          const phase = this.runState?.phase;
          const allowedInExplore =
            !this.isBaseCampBlocking() &&
            canDispatchExploreLeadSwap({
              isPreview: this.isPreview,
              phase,
              codexOpen: this.codexModal?.isOpen() === true,
              shrineOfferOpen: this.shrineOfferModal?.isOpen() === true,
              sanctuaryOpen:
                this.sanctuaryModal?.isOpen() === true ||
                this.vaultOfferModal?.isOpen() === true ||
                this.altarOfferModal?.isOpen() === true ||
                this.eliteTrialModal?.isOpen() === true,
              pactReplaceOpen: this.pactReplaceModal?.isOpen() === true,
              settlementOpen:
                this.settlementOverlay?.isOpen() === true || this.isBaseCampBlocking(),
              hasPendingShrineOffer: this.hasPendingRewardOffer(),
              hasPendingSanctuary:
                this.hasPendingSanctuaryOffer() ||
                this.hasPendingVaultOffer() ||
                this.hasPendingAltarOffer() ||
                this.hasPendingEliteTrialOffer(),
              battleEntranceActive: this.isBattleEntranceInputLocked(),
              targetIndex: slotIndex,
              ...(this.runState !== null
                ? {
                    activeIndex: this.runState.party.activeIndex,
                    members: this.runState.party.members,
                  }
                : {}),
            });
          const allowedInBattle =
            !this.isPreview &&
            phase === 'battle' &&
            !this.isAnyModalOrPendingChoiceOpen();
          if (allowedInExplore) {
            this.dispatch({ type: 'switch_active', memberIndex: slotIndex });
          } else if (allowedInBattle) {
            this.dispatchOrDeferInteractiveBattleAction({
              kind: 'switch',
              memberIndex: slotIndex,
            });
          }
        },
        onOpenCodex: () => {
          this.unlockAudioIfNeeded();
          if (this.isBattleEntranceInputLocked()) {
            this.clearBufferedBattleEntranceAction();
            this.skipBattleEntrance();
            return;
          }
          if (
            !this.shrineOfferModal?.isOpen() &&
            !this.hasPendingRewardOffer() &&
            !this.sanctuaryModal?.isOpen() &&
            !this.vaultOfferModal?.isOpen() &&
            !this.altarOfferModal?.isOpen() &&
            !this.hasPendingAltarOffer() &&
            !this.eliteTrialModal?.isOpen() &&
            !this.hasPendingEliteTrialOffer() &&
            !this.pactReplaceModal?.isOpen()
          ) {
            this.toggleCodex();
          }
        },
        onToggleMute: () => {
          this.unlockAudioIfNeeded();
          this.toggleMute();
        },
        onToggleMotionMode: () => {
          this.unlockAudioIfNeeded();
          this.toggleMotionMode();
        },
        onUseSkill: (skillIndex: number) => {
          this.unlockAudioIfNeeded();
          if (this.isBaseCampBlocking()) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.bufferBattleEntranceAction({ kind: 'skill', skillIndex });
            this.skipBattleEntrance();
            return;
          }
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.shrineOfferModal?.isOpen() &&
            !this.sanctuaryModal?.isOpen() &&
            !this.vaultOfferModal?.isOpen() &&
            !this.altarOfferModal?.isOpen() &&
            !this.settlementOverlay?.isOpen() &&
            !this.pactReplaceModal?.isOpen()
          ) {
            this.dispatchOrDeferInteractiveBattleAction({ kind: 'skill', skillIndex });
          }
        },
        onCycleTarget: () => {
          this.unlockAudioIfNeeded();
          if (this.isBaseCampBlocking()) {
            return;
          }
          let forwardTargetCycle = true;
          if (this.isBattleEntranceInputLocked()) {
            const prevPhase = this.battleEntrance.getSnapshot().phase;
            forwardTargetCycle = shouldForwardTargetCycleAfterEntranceSkip(prevPhase);
            if (forwardTargetCycle) {
              this.clearBufferedBattleEntranceAction();
            } else {
              this.bufferBattleEntranceAction({ kind: 'tab' });
            }
            this.skipBattleEntrance();
          }
          if (
            forwardTargetCycle &&
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.shrineOfferModal?.isOpen() &&
            !this.sanctuaryModal?.isOpen() &&
            !this.vaultOfferModal?.isOpen() &&
            !this.altarOfferModal?.isOpen() &&
            !this.settlementOverlay?.isOpen() &&
            !this.pactReplaceModal?.isOpen()
          ) {
            this.cycleBattleTarget();
          }
        },
        onAttemptPact: () => {
          this.unlockAudioIfNeeded();
          if (this.isBaseCampBlocking()) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.bufferBattleEntranceAction({ kind: 'pact' });
            this.skipBattleEntrance();
            return;
          }
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.shrineOfferModal?.isOpen() &&
            !this.sanctuaryModal?.isOpen() &&
            !this.vaultOfferModal?.isOpen() &&
            !this.altarOfferModal?.isOpen() &&
            !this.settlementOverlay?.isOpen() &&
            !this.pactReplaceModal?.isOpen()
          ) {
            this.dispatchOrDeferInteractiveBattleAction({ kind: 'pact' });
          }
        },
        onFlee: () => {
          this.unlockAudioIfNeeded();
          if (this.isBaseCampBlocking()) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.bufferBattleEntranceAction({ kind: 'flee' });
            this.skipBattleEntrance();
            return;
          }
          if (!this.isPreview && !this.isAnyModalOrPendingChoiceOpen()) {
            this.clearDeferredBattleTurnAction(true);
            this.dispatch({ type: 'flee' });
          }
        },
        onManualSave: () => {
          this.unlockAudioIfNeeded();
          this.flushSaveManually();
        },
        onDismissOnboarding: () => {
          this.unlockAudioIfNeeded();
          if (this.runState?.phase === 'battle' && this.runState.battle?.isBoss === true) {
            this.bossCoachDismissed = true;
          } else {
            this.onboardingDismissed = true;
          }
          this.audio.playCue('ui-click', { variant: 'focus' });
          this.refreshViewModel();
        },
        onDismissRelicToast: () => {
          this.unlockAudioIfNeeded();
          if (this.relicToast !== null) {
            this.relicToast = null;
            this.relicToastRemainingSec = 0;
            this.audio.playCue('ui-click', { variant: 'focus' });
            this.refreshViewModel();
          }
        },
        onRestartRun: () => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.shrineOfferModal?.isOpen() &&
            !this.sanctuaryModal?.isOpen() &&
            !this.vaultOfferModal?.isOpen() &&
            !this.altarOfferModal?.isOpen() &&
            !this.hasPendingAltarOffer() &&
            !this.eliteTrialModal?.isOpen() &&
            !this.hasPendingEliteTrialOffer() &&
            !this.pactReplaceModal?.isOpen()
          ) {
            this.handleRestartRequest();
          }
        },
      });

      this.shrineOfferModal = mountShrineOfferModal(this.uiContainer, {
        onPick: (index: number) => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.settlementOverlay?.isOpen()
          ) {
            this.audio.playCue('ui-click', { variant: 'confirm' });
            this.dispatch({ type: 'choose_reward', optionIndex: index });
          }
        },
        onSkip: () => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.settlementOverlay?.isOpen()
          ) {
            this.audio.playCue('ui-click', { variant: 'focus' });
            this.dispatch({ type: 'choose_reward', optionIndex: -1 });
          }
        },
      });

      this.sanctuaryModal = mountSanctuaryModal(this.uiContainer, {
        onChoose: (choice) => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.settlementOverlay?.isOpen()
          ) {
            this.audio.playCue('ui-click', {
              variant: choice === 'leave' ? 'focus' : 'confirm',
            });
            this.dispatch({ type: 'choose_sanctuary', choice });
          }
        },
      });

      this.vaultOfferModal = mountVaultOfferModal(this.uiContainer, {
        onChoose: (choice) => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.settlementOverlay?.isOpen()
          ) {
            this.audio.playCue('ui-click', {
              variant: choice === 'leave' ? 'focus' : 'confirm',
            });
            this.dispatch({ type: 'choose_vault', choice });
          }
        },
      });

      this.altarOfferModal = mountAltarOfferModal(this.uiContainer, {
        onChoose: (choice) => this.handleAltarOfferChoice(choice),
      });

      this.eliteTrialModal = mountEliteTrialModal(this.uiContainer, {
        onChoose: (choice) => this.handleEliteTrialChoice(choice),
      });

      if (typeof document !== 'undefined') {
        const synCompat = document.createElement('div');
        synCompat.className = 'nc-relic-synergy-hud';
        synCompat.hidden = true;
        synCompat.setAttribute('aria-hidden', 'true');
        synCompat.setAttribute('data-relic-synergy-hud', 'empty');
        this.uiContainer.appendChild(synCompat);
        this.synergyHudCompatEl = synCompat;
      }

      this.settlementOverlay = mountSettlementOverlay(this.uiContainer, {
        onRestartRun: () => {
          this.unlockAudioIfNeeded();
          if (!this.isPreview && !this.isBaseCampBlocking() && !this.codexModal?.isOpen()) {
            this.handleRestartRequest();
          }
        },
        onReturnToBaseCamp: () => {
          this.unlockAudioIfNeeded();
          if (!this.isPreview && !this.isBaseCampBlocking() && !this.codexModal?.isOpen()) {
            this.openBaseCampFromSettlement();
          }
        },
        onOpenCodex: () => {
          this.unlockAudioIfNeeded();
          this.toggleCodex();
        },
        onRetrySave: () => {
          this.unlockAudioIfNeeded();
          if (!this.isPreview && !this.isBaseCampBlocking() && !this.codexModal?.isOpen()) {
            this.flushSaveManually();
          }
        },
        onExportReplay: () => {
          this.unlockAudioIfNeeded();
          const res = this.exportCurrentRunReplayCode();
          this.audio.playCue('ui-click', { variant: res.ok ? 'confirm' : 'focus' });
          if (!res.ok) {
            return res;
          }
          return {
            ok: true,
            code: res.code,
            frameCount: res.frameCount,
            finalStateHash: res.finalStateHash,
          };
        },
        onCardReveal: (index) => {
          if ((this.reducedMotion || this.reducedStimulus) && index > 0) {
            return;
          }
          this.audio.playCue('card-flip');
        },
        onUnlockHighlight: () => {
          this.audio.playCue('unlock-chime');
        },
      });

      this.baseCampOverlay = mountBaseCampOverlay(this.uiContainer, {
        onToggleStarter: (speciesId) => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampToggleStarter(speciesId);
        },
        onSwapStarter: (removeSpeciesId, addSpeciesId) => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampSwapStarter(removeSpeciesId, addSpeciesId);
        },
        onPromoteLead: (speciesId) => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampPromoteLead(speciesId);
        },
        onResetDefaultSquad: () => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampResetDefaultSquad();
        },
        onSelectStartingRelic: (relicId) => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampSelectRelic(relicId);
        },
        onSelectDifficulty: (difficultyId) => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampSelectDifficulty(difficultyId);
        },
        onStartRun: () => {
          this.unlockAudioIfNeeded();
          this.embarkFromBaseCamp();
        },
        onOpenCodex: () => {
          this.unlockAudioIfNeeded();
          this.toggleCodex();
        },
        onOpenChronicle: () => {
          this.unlockAudioIfNeeded();
          this.openChronicle();
        },
        onSwitchSaveSlot: (slotId) => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampSwitchSaveSlot(slotId);
        },
        onCopySaveSlot: (sourceSlotId, targetSlotId, overwrite) => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampCopySaveSlot(sourceSlotId, targetSlotId, overwrite);
        },
        onDeleteSaveSlot: (slotId) => {
          this.unlockAudioIfNeeded();
          this.handleBaseCampDeleteSaveSlot(slotId);
        },
        onCardReveal: (index) => {
          if ((this.reducedMotion || this.reducedStimulus) && index > 0) {
            return;
          }
          this.audio.playCue('card-flip');
        },
        onUnlockHighlight: () => {
          this.audio.playCue('unlock-chime');
        },
      });

      this.pactReplaceModal = mountPactReplaceModal(this.uiContainer, {
        onSelectSlot: (targetIndex: number, replaceSlotIndex: number) => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            this.runState?.phase === 'battle' &&
            this.runState.battle !== null &&
            Number.isInteger(replaceSlotIndex) &&
            replaceSlotIndex >= -1
          ) {
            this.dispatch({
              type: 'attempt_pact',
              targetIndex,
              replaceSlotIndex,
            });
          }
        },
        onCancel: () => {
          this.audio.playCue('ui-click', { variant: 'focus' });
          this.stageDirty = true;
        },
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio.playCue('ui-click', { variant });
        },
      });

      this.codexModal = mountCodexModal(
        this.uiContainer,
        () => {
          this.audio.playCue('ui-click', { variant: 'focus' });
          this.syncEliteTrialOverlay();
        },
        {
          onUiSound: (variant) => {
            this.unlockAudioIfNeeded();
            this.audio.playCue('ui-click', { variant });
          },
          persistSkipState: !this.isPreview && this.persistMeta,
        },
      );

      this.chronicleModal = mountChronicleModal(this.uiContainer, {
        onExportBackup: () => this.handleExportMetaBackup(),
        onInspectBackup: (code) => this.handleInspectMetaBackup(code),
        onImportBackup: (code, mode) => this.handleImportMetaBackup(code, mode),
        onExportReplay: () => {
          this.unlockAudioIfNeeded();
          const res = this.exportCurrentRunReplayCode();
          this.audio.playCue('ui-click', { variant: res.ok ? 'confirm' : 'focus' });
          if (!res.ok) {
            return res;
          }
          return {
            ok: true,
            code: res.code,
            frameCount: res.frameCount,
            seed: res.log.seed,
            finalStateHash: res.finalStateHash,
          };
        },
        onVerifyReplay: (code) => {
          this.unlockAudioIfNeeded();
          const res = this.verifyRunReplayCode(code);
          this.audio.playCue('ui-click', { variant: res.ok ? 'confirm' : 'focus' });
          if (!res.ok) {
            return {
              ok: false,
              stage: res.stage,
              reason: res.reason,
              firstDivergenceFrame: res.verification?.firstDivergenceFrame ?? null,
            };
          }
          return {
            ok: true,
            seed: res.log.seed,
            frameCount: res.verification.verifiedFrames,
            peakFloor:
              res.log.metadata?.floorReached ??
              res.verification.finalState?.stats.maxFloorReached ??
              res.verification.finalState?.floor ??
              1,
            finalPhase: res.verification.finalState?.phase ?? 'explore',
            finalStateHash: res.verification.finalStateHash ?? res.log.finalStateHash,
            difficultyId:
              res.log.loadout.difficultyId ??
              res.verification.finalState?.difficultyId ??
              'standard',
            starterSpeciesIds: res.log.loadout.starterParty.map((spec) => spec.speciesId),
          };
        },
        onStartRunWithSeed: (seed) => this.handleChronicleStartSeedRun(seed),
        onCopySaveDiagnostic: () => {
          if (this.isPreview === true || this.isIsolatedBootMode === true || this.cleanedUp === true) {
            return null;
          }
          this.unlockAudioIfNeeded();
          const report = this.getSaveHealthDiagnosticReport();
          this.audio.playCue('ui-click', { variant: report.available ? 'confirm' : 'focus' });
          return report.available ? formatSaveHealthDiagnosticText(report) : null;
        },
        onClose: () => {
          this.audio.playCue('ui-click', { variant: 'focus' });
          this.stageDirty = true;
          this.syncEliteTrialOverlay();
        },
      });

      this.uiContainer.addEventListener('pointerdown', this.handlePointerDown);
    }

    if (!this.isPreview && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.handlePageHide);
      window.removeEventListener('beforeunload', this.handleBeforeUnload);
      window.removeEventListener('storage', this.handleWindowStorage);
      window.addEventListener('pagehide', this.handlePageHide);
      window.addEventListener('beforeunload', this.handleBeforeUnload);
      window.addEventListener('storage', this.handleWindowStorage);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', this.handleWindowBlur);
      window.addEventListener('contextmenu', this.handleWindowBlur);
      window.removeEventListener('resize', this.handleWindowResize);
      window.addEventListener('resize', this.handleWindowResize);
      window.removeEventListener('keydown', this.handleKeyDown, false);
      window.removeEventListener('keyup', this.handleKeyUp, false);
      window.addEventListener('keydown', this.handleKeyDown, false);
      window.addEventListener('keyup', this.handleKeyUp, false);
    }
    if (!this.isPreview && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
    const mql = safeMatchMedia('(prefers-reduced-motion: reduce)');
    if (mql !== null) {
      this.osReducedMotion = mql.matches;
      this.reducedMotion =
        resolveEffectiveMotionMode(this.storedMotionChoice, this.osReducedMotion) === 'reduced';
      this.reducedStimulus = resolveReducedStimulus(this.storedMotionChoice, this.osReducedMotion);
      this.vfx.setReducedMotion(this.reducedMotion);
      this.vfx.setReducedStimulus(this.reducedStimulus);
      this.bossStageDirector.setReducedMotion(this.reducedMotion);
      this.bossStageDirector.setReducedStimulus(this.reducedStimulus);
      if (typeof mql.addEventListener === 'function') {
        try {
          mql.addEventListener('change', this.handleReducedMotionChange);
          this.reducedMotionMql = mql;
        } catch {
          // Ignore restricted/legacy MediaQueryList implementations without retaining an unsubscribed ref
          this.reducedMotionMql = null;
        }
      }
    }
    this.audio.setReducedStimulus(this.reducedMotion || this.reducedStimulus);
    this.syncContainerMotionClasses();

    this.input.on('pointerdown', this.handleStagePointerDown);
    this.input.on('pointermove', this.handleStagePointerMove);
    this.input.on('pointerout', this.handleStagePointerOut);
    this.input.on('gameout', this.handleStagePointerOut);

    this.events.off(Phaser.Scenes.Events.SHUTDOWN, this.handleSceneShutdown);
    this.events.off(Phaser.Scenes.Events.DESTROY, this.handleSceneDestroy);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.handleSceneShutdown);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.handleSceneDestroy);

    if (this.previewScenario === 'base_camp' || this.openBaseCampOnCreate) {
      this.baseCampOpen = true;
    }

    this.refreshViewModel();
    this.cachedCodexButtonPos = null;
    this.resolveCodexButtonCanvasPos();
    this.prewarmFloorAssets();
    this.redrawStage();
  }

  private ensureBattleSpotlightCanvas(width: number, height: number): HTMLCanvasElement | null {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    if (
      this.battleSpotlightCanvas !== null &&
      this.battleSpotlightCanvas.width === width &&
      this.battleSpotlightCanvas.height === height
    ) {
      return this.battleSpotlightCanvas;
    }
    const canvas = this.battleSpotlightCanvas ?? document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const sCtx = canvas.getContext('2d');
    if (sCtx === null) {
      return null;
    }
    sCtx.clearRect(0, 0, width, height);
    sCtx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.72);
    sCtx.fillRect(0, 0, width, height);

    const spotCx = 605;
    const spotCy = 312;
    const spotlight = sCtx.createRadialGradient(spotCx, spotCy, 36, spotCx, spotCy, 460);
    spotlight.addColorStop(0, withAlpha(PALETTE.inkWash, 0.28));
    spotlight.addColorStop(0.55, withAlpha(PALETTE.amberPrimary, 0.06));
    spotlight.addColorStop(1, withAlpha(PALETTE.bgAbyss, 0));
    sCtx.fillStyle = spotlight;
    sCtx.fillRect(0, 0, width, height);
    this.battleSpotlightCanvas = canvas;
    return canvas;
  }

  /**
   * Pre-warms audio context/noise buffers, battle backdrop spotlight, floor creature
   * genomes/gradients, turn-order rail sprites, and Canvas2D CJK font glyphs during
   * floor initialization so first-sight roamers and battle entry stay strictly < 50ms.
   */
  private prewarmFloorAssets(): void {
    // 0. Register all 5 floors' theme & minimap palette hexes into Tier-1 PALETTE_ALPHA_TABLES once
    // so 2F-5F wall/floor/minimap withAlpha() calls stay O(1) with zero Tier-2 LRU churn.
    ensureFloorThemeAlphaHexesRegistered();

    // 1. Pre-create AudioContext & deterministic white/pink noise buffers (suspended, zero autoplay)
    if (!this.isPreview && !this.audioDisposed) {
      this.audio.prewarm();
    }

    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return;
    }

    // 2. Pre-allocate & bake battle spotlight overlay + battle backdrop backing store once
    this.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
    if (
      this.battleBackdropCanvas === null ||
      this.battleBackdropCanvas.width !== VIEWPORT.width ||
      this.battleBackdropCanvas.height !== VIEWPORT.height
    ) {
      const backdrop = this.battleBackdropCanvas ?? document.createElement('canvas');
      backdrop.width = VIEWPORT.width;
      backdrop.height = VIEWPORT.height;
      const bCtx = typeof backdrop.getContext === 'function' ? backdrop.getContext('2d') : null;
      if (bCtx !== null) {
        bCtx.fillStyle = PALETTE.bgAbyss;
        bCtx.fillRect(0, 0, 1, 1);
      }
      this.battleBackdropCanvas = backdrop;
      this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSecretRoomsRef = undefined;
    }
    (this.vfx as { prewarm?: (w: number, h: number) => void }).prewarm?.(
      VIEWPORT.width,
      VIEWPORT.height,
    );

    // 3. Collect party + active battle + actual floor encounter combatants (incl. matched partners/slots, boss summons & elite trials)
    const partyMembersForPrewarm =
      this.runState !== null && Array.isArray(this.runState.party?.members)
        ? this.runState.party.members
        : [];
    const activeBattleEnemiesForPrewarm =
      this.runState?.battle != null && Array.isArray(this.runState.battle.enemies)
        ? this.runState.battle.enemies
        : [];
    const activeBattleTag =
      activeBattleEnemiesForPrewarm.length > 0
        ? `|b:${activeBattleEnemiesForPrewarm
            .map((e) => {
              const id = typeof e?.speciesId === 'string' ? e.speciesId : '';
              const el =
                typeof e?.element === 'string' && isValidElementId(e.element) ? e.element : '';
              return el.length > 0 ? `${id}@${el}` : id;
            })
            .join(',')}`
        : '';
    const floorTag =
      this.runState !== null
        ? `${this.runState.seed}:${this.runState.floor}:${partyMembersForPrewarm.map((m) => (typeof m?.speciesId === 'string' ? m.speciesId : '')).join(',')}${activeBattleTag}`
        : `preview:${this.previewScenario ?? 'none'}`;
    if (this.prewarmedFloorTag === floorTag) {
      return;
    }
    this.prewarmedFloorTag = floorTag;

    const specs = collectFloorPrewarmCreatureSpecs(
      this.runState,
      this.currentVm.battle,
      CONTENT_PACK,
    );

    // Warm species genomes + Canvas2D gradient caches across explore & battle sprite sizes
    prewarmCreatureRenderer(specs, [42, 64, 84, 128], this.stageCtx ?? undefined);

    // Pre-populate turn-order rail sprite badges (28x28) so battle entry allocates 0 canvases
    for (const spec of specs) {
      const railFacing = spec.facing === 'right' ? 'right' : 'left';
      const railKey = `${spec.speciesId}|${spec.clan}|${spec.element}|${railFacing}`;
      if (this.railSpriteCache.has(railKey) || this.railSpriteCache.size >= 32) {
        continue;
      }
      const badgeCanvas = document.createElement('canvas');
      badgeCanvas.width = 28;
      badgeCanvas.height = 28;
      const badgeCtx = badgeCanvas.getContext('2d');
      if (badgeCtx !== null) {
        drawCreature(badgeCtx, spec, 14, 14, 22, 0);
        this.railSpriteCache.set(railKey, badgeCanvas);
      }
    }

    // 4. Pre-warm GPU-accelerated Canvas2D/Skia shader pipelines & CJK font glyph atlas once per scene.
    // Chrome OOP-R promotes canvases >= 256x256 (65,536px) to GPU; blitting 1x1 pixel of this
    // 640x360 warmup surface onto the visible stage canvas on Frame 0 forces CrGpuMain to compile
    // all roamer, plinth, status-plate hatch/clip, reticle, rail & VFX shaders at boot instead of
    // stalling 100-450ms when the first roamer enters sight or the first battle starts.
    if (!this.fontAtlasPrewarmed) {
      this.fontAtlasPrewarmed = true;
      const warmW = 640;
      const warmH = 360;
      const warmCanvas = document.createElement('canvas');
      warmCanvas.width = warmW;
      warmCanvas.height = warmH;
      const wCtx = warmCanvas.getContext('2d');
      if (wCtx !== null) {
        wCtx.save();
        try {
          wCtx.scale(warmW / VIEWPORT.width, warmH / VIEWPORT.height);

          // 4a. Warm battle stage GPU shaders (backdrop, plinths, 4 clans, clipped hatch plates, rail, reticle)
          const warmupBattle = createPreviewViewModelSource('battle').getSnapshot().battle;
          if (warmupBattle !== null) {
            this.renderBattleStage(
              wCtx,
              warmupBattle,
              VIEWPORT.width,
              VIEWPORT.height,
              false,
              null,
              true,
            );
          }

          // 4b. Warm explore roamer ring, chasing dashed trail, encounter status & threat scout pill shaders
          this.drawEncounterFloorRing(wCtx, 220, 220, 48, 'common', true);
          this.drawEncounterFloorRing(wCtx, 320, 220, 48, 'boss', false);
          this.drawEncounterStatusPill(wCtx, 220, 180, '追击 · 距2', true, VIEWPORT.width);
          this.drawEncounterStatusPill(wCtx, 320, 180, '镇守 · 距3', false, VIEWPORT.width);
          this.drawRoamerScoutPill(
            wCtx,
            {
              encounterId: 'warm_scout',
              speciesId: 'echo_knell',
              pos: { x: 4, y: 4 },
              distance: 2,
              tier: 'common',
              isBoss: false,
              isChasing: true,
              discovered: false,
              displayName: '未知异兽',
              element: 'metal',
              elementLabel: '金行',
              matchup: 'disadvantage',
              tone: 'danger',
              counterSlotNumber: 3,
              matchupTag: '遭克 · 按[3]换克制',
              label: '未知异兽 · 金行 · 遭克 · 按[3]换克制',
            },
            { x: 4, y: 6 },
            220,
            180,
            48,
            VIEWPORT.width,
            VIEWPORT.height,
            false,
            false,
          );
          wCtx.save();
          wCtx.strokeStyle = withAlpha(PALETTE.foeOchre, 0.72);
          wCtx.lineWidth = 2;
          wCtx.setLineDash(DASH_WARMUP);
          wCtx.beginPath();
          wCtx.moveTo(160, 220);
          wCtx.lineTo(220, 220);
          wCtx.stroke();
          wCtx.restore();

          // 4c. Warm all 4 clans + boss + 5 elements & CJK font glyph atlases
          const allClanSpecs: readonly CreatureRenderSpec[] = [
            { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood', facing: 'left' },
            { speciesId: 'seal_stele', clan: 'seal', element: 'earth', facing: 'left', isBoss: true },
            { speciesId: 'echo_eave', clan: 'echo', element: 'metal', facing: 'right' },
            { speciesId: 'ember_candle', clan: 'ember', element: 'fire', facing: 'right' },
          ];
          for (let i = 0; i < allClanSpecs.length; i += 1) {
            drawCreature(wCtx, allClanSpecs[i]!, 140 + i * 110, 310, 42, 0.25);
          }

          wCtx.fillStyle = PALETTE.textPrimary;
          wCtx.strokeStyle = PALETTE.inkDeep;
          wCtx.lineWidth = 2;
          const glyphChunkSize = 18;
          for (let i = 0; i < WARMUP_FONT_TABLE.length; i += 1) {
            const entry = WARMUP_FONT_TABLE[i]!;
            wCtx.font = entry.font;
            wCtx.measureText(
              !entry.stroke && entry.font.includes(FONT_SANS)
                ? WARMUP_HUD_SAMPLE_TEXT
                : entry.glyphs,
            );
            const rowY = 34 + i * 34;
            const glyphs = entry.glyphs;
            for (let offset = 0; offset < glyphs.length; offset += glyphChunkSize) {
              const chunk = glyphs.slice(offset, offset + glyphChunkSize);
              if (entry.stroke) {
                wCtx.strokeText(chunk, 20, rowY);
              }
              wCtx.fillText(chunk, 20, rowY);
            }
          }
          const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
          for (let i = 0; i < elements.length; i += 1) {
            drawElementEmblem(wCtx, elements[i]!, 40 + i * 24, 260, 14);
          }
          drawStatusGlyph(wCtx, 'weakness', 40, 290, 13, STATUS_GLYPH_WEAKNESS_OPTS);
          drawStatusGlyph(wCtx, 'hostility', 64, 290, 13, STATUS_GLYPH_HOSTILITY_OPTS);

          // 4d. Warm BattleVfxDirector (all 5 elements + residue > 95ms hitstop + R6 AoE/curved ricochet + R7 shield absorb/pierce + ultimate seal + shield_break + defeat) on Frame 0
          const warmVfx = new BattleVfxDirector({ reducedMotion: false });
          warmVfx.prewarm(VIEWPORT.width, VIEWPORT.height);
          // Batch 1 (20 <= 24 stageEffects, zero eviction): metal/wood/water + R6 AoE/curved metal ricochet + R7 shield absorb/pierce + ultimate seal + shield_break + defeat
          warmVfx.trigger(
            {
              id: 'warm-el-metal',
              kind: 'crit',
              sourceId: 'a0',
              targetId: 'f0',
              value: 24,
              effectiveness: 'advantage',
              label: '24',
            },
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element: 'metal',
              skillTier: 'ultimate',
              isAoe: true,
              aoeTargetCount: 2,
              aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
              multiHitIndex: 0,
              multiHitTotal: 2,
            },
          );
          warmVfx.trigger(
            {
              id: 'warm-ricochet-metal',
              kind: 'hit',
              sourceId: 'a0',
              targetId: 'f0',
              value: 14,
              effectiveness: 'neutral',
              label: '14',
            },
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element: 'metal',
              multiHitIndex: 1,
              multiHitTotal: 2,
            },
          );
          warmVfx.trigger(
            {
              id: 'warm-el-wood',
              kind: 'hit',
              sourceId: 'a0',
              targetId: 'f1',
              value: 24,
              effectiveness: 'neutral',
              label: '24',
            },
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeBack,
              element: 'wood',
              shieldAbsorbed: 6,
            },
          );
          warmVfx.trigger(
            {
              id: 'warm-el-water',
              kind: 'hit',
              sourceId: 'a0',
              targetId: 'f2',
              value: 24,
              effectiveness: 'neutral',
              label: '24',
            },
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
              element: 'water',
              piercesShield: true,
            },
          );
          warmVfx.trigger(
            { id: 'warm-brk', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '破盾' },
            { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
          );
          warmVfx.triggerUnitDefeat('f1', BATTLE_STAGE_SLOTS.foeBack, 0);
          warmVfx.update(0.11);
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'world');
          warmVfx.update(0.06);
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'world');
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'overlay');

          // Batch 2 (10 <= 24 stageEffects, zero eviction): fire/earth elemental hits + residue (>=55ms) + advantage/disadvantage callouts
          warmVfx.clear(false);
          warmVfx.trigger(
            {
              id: 'warm-el-fire',
              kind: 'hit',
              sourceId: 'a0',
              targetId: 'f0',
              value: 24,
              effectiveness: 'advantage',
              label: '24',
            },
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element: 'fire',
              skillTier: 'ultimate',
              isAoe: true,
              aoeTargetCount: 2,
              aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
            },
          );
          warmVfx.trigger(
            {
              id: 'warm-el-earth',
              kind: 'hit',
              sourceId: 'a0',
              targetId: 'f1',
              value: 24,
              effectiveness: 'disadvantage',
              label: '24',
            },
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeBack,
              element: 'earth',
            },
          );
          warmVfx.update(0.08);
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'world');
          warmVfx.update(0.06);
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'world');
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'overlay');
          warmVfx.clear(true);

          drawUnitStatusAuras(wCtx, {
            x: BATTLE_STAGE_SLOTS.foeFront.x,
            y: BATTLE_STAGE_SLOTS.foeFront.y,
            plinthX: BATTLE_STAGE_SLOTS.foeFront.x,
            plinthY: BATTLE_STAGE_SLOTS.foeFront.y + 128 * 0.37,
            size: 128,
            isFront: true,
            shield: 24,
            maxHp: 100,
            weakness: 2,
            statuses: [
              { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
              { id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' },
              { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' },
              { id: 'echo', shortLabel: '鸣', stacks: 1, duration: 2, tone: 'echo' },
              { id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 2, tone: 'debuff' },
              { id: 'charge_lock', shortLabel: '封蓄', stacks: 1, duration: 1, tone: 'debuff' },
            ],
            clanTelemetry: {
              corrodeStacks: 2,
              corrodeDefShred: 4,
              corrodeEotDamage: 6,
              sealStacks: 3,
              sealSlow: 2,
              echoStacks: 1,
              pendingEcho: 12,
              emberStacks: 2,
              emberBonusPct: 16,
            },
            animTimeSec: 0.25,
            reducedMotion: false,
            reducedStimulus: false,
            layer: 'all',
          });

          const warmEntrance = new BattleEntranceDirector();
          warmEntrance.prewarm(wCtx, VIEWPORT.width, VIEWPORT.height);

          // 4e. Warm Boss HUD bar, entrance warning, and BossStageDirector CJK glyphs/paths on Frame 0
          drawBossHudBar(
            wCtx,
            {
              archetypeId: 'f3_abyss',
              bossName: '渊蚀兽',
              bossTitle: '渊蚀守坛',
              clan: 'corrode',
              element: 'water',
              hp: 96,
              maxHp: 140,
              shield: 25,
              phase: 1,
              maxPhases: 2,
              phaseTitle: '渊潮凝盾',
              phaseThresholdsBp: [5000],
              weakness: 2,
              enrageStacks: 1,
              effectiveHostility: 15,
              statuses: [
                { id: 'vulnerable', label: '易伤', stacks: 1 },
                { id: 'charge_lock', label: '封能', stacks: 1 },
              ],
              isSelectedTarget: true,
              charge: {
                ultimateId: 'abyss_deluge',
                ultimateName: '渊潮覆坛',
                element: 'water',
                remainingTurns: 1,
                interruptLabel: '打断：击破护盾',
                targetSummary: '全阵',
                estimatedPower: 26,
              },
              intentSummary: null,
            },
            0,
            false,
            VIEWPORT.width,
          );
          drawBossEntranceWarning(wCtx, 'f3_abyss', 0, false, VIEWPORT.width, VIEWPORT.height, 1);
          const warmBossDir = new BossStageDirector({ reducedMotion: false });
          warmBossDir.triggerPhaseChange({
            fromPhase: 1,
            toPhase: 2,
            phaseTitle: '浊渊唤潮',
            detailTag: '护盾 +18 · 速度 +1',
            bossPos: BATTLE_STAGE_SLOTS.foeFront,
            viewportWidth: VIEWPORT.width,
            viewportHeight: VIEWPORT.height,
            seed: 1,
          });
          warmBossDir.triggerSummonArrival({
            speciesName: '淤蚀兽',
            slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          });
          warmBossDir.triggerElementShift({
            fromElement: 'earth',
            toElement: 'fire',
            bossPos: BATTLE_STAGE_SLOTS.foeFront,
            seed: 3,
          });
          warmBossDir.triggerChargeInterrupt({
            ultimateName: '渊潮覆坛',
            selfDamage: 12,
            vulnerableApplied: 1,
            bossPos: BATTLE_STAGE_SLOTS.foeFront,
            seed: 2,
          });
          warmBossDir.triggerUltimateUnleashed({
            archetypeId: 'f3_abyss',
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 26,
            targetsHit: 2,
          });
          warmBossDir.triggerBossDefeated({
            isFinalBoss: false,
            outcome: 'slain',
            bossName: '渊蚀守坛 · 渊蚀兽',
            rewardSummary: '全队回血 +24 · 获赠遗物',
            viewportWidth: VIEWPORT.width,
            viewportHeight: VIEWPORT.height,
          });
          warmBossDir.update(60);
          warmBossDir.drawOverlay(wCtx, VIEWPORT.width, VIEWPORT.height);
          warmBossDir.reset();
        } finally {
          wCtx.restore();
          // Release any text/layout cache references to detached warmup wCtx so warmCanvas can be GC'd cleanly
          this.releaseCachedTextMetricsForCtx(wCtx);
        }
        this.gpuWarmupCanvas = warmCanvas;
        this.gpuWarmupReleaseFrames = 2;
      } else {
        warmCanvas.width = 0;
        warmCanvas.height = 0;
      }
    }
  }

  public dispose(): void {
    this.teardownResources(true);
  }

  public override update(_time: number, delta: number): void {
    const rawDtSec = Number.isFinite(delta) ? delta / 1000 : 0;
    const dtSec = clamp(rawDtSec, 0, MAX_DELTA_SEC);
    if (dtSec <= 0) {
      return;
    }

    this.elapsedSec += dtSec;
    if (this.stageSwitchLockRemainingSec > 0) {
      const nextStageSwitchLockSec = this.stageSwitchLockRemainingSec - dtSec;
      this.stageSwitchLockRemainingSec =
        nextStageSwitchLockSec <= 1e-6 ? 0 : nextStageSwitchLockSec;
    }
    if (this.gpuWarmupReleaseFrames > 0) {
      this.gpuWarmupReleaseFrames -= 1;
      if (this.gpuWarmupReleaseFrames <= 0) {
        this.releaseGpuWarmupCanvas();
      }
    }
    if (this.relicToastRemainingSec > 0) {
      this.relicToastRemainingSec = Math.max(0, this.relicToastRemainingSec - dtSec);
      if (this.relicToastRemainingSec <= 0 && this.relicToast !== null) {
        this.relicToast = null;
        this.refreshViewModel();
      }
    }
    if (this.boundOutroConvergeRemainingSec > 0) {
      this.boundOutroConvergeRemainingSec = Math.max(
        0,
        this.boundOutroConvergeRemainingSec - dtSec,
      );
    }
    if (this.battleOutroRemainingSec > 0) {
      this.battleOutroRemainingSec = Math.max(0, this.battleOutroRemainingSec - dtSec);
      if (this.battleOutroRemainingSec <= 0) {
        if (this.runState?.phase === 'explore') {
          this.clearPendingBossCeremonies({ flushVictoryCeremonies: true });
        } else {
          this.clearPendingBossCeremonies();
        }
        this.clearBattleOutroState();
        this.vfx.clear();
        this.refreshViewModel();
        this.stageDirty = true;
      }
    }
    // Spatial walk & roamer glides ALWAYS run smoothly even when OS prefers-reduced-motion is active
    if (this.playerGlideFrom != null && this.playerGlideTo != null) {
      this.playerGlideElapsedSec += dtSec;
      const graceSec =
        (Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0) ||
        this.hasActiveExploreAutoWalk()
          ? MAX_DELTA_SEC
          : 0;
      if (this.playerGlideElapsedSec >= this.playerGlideDurationSec + graceSec) {
        this.playerGlideFrom = null;
        this.playerGlideTo = null;
        this.playerGlideElapsedSec = 0;
        this.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
        this.playerGlideLinear = false;
        this.clearExploreHoverPreview(false);
        this.stageDirty = true;
      }
    }

    const calmStimulus = this.reducedMotion || this.reducedStimulus;
    if (this.playerWallBump !== null) {
      if (calmStimulus) {
        this.playerWallBump = null;
        this.stageDirty = true;
      } else {
        this.playerWallBump.elapsedSec += dtSec;
        if (this.playerWallBump.elapsedSec >= this.playerWallBump.durationSec) {
          this.playerWallBump = null;
          this.stageDirty = true;
        }
      }
    }

    if (this.shrineBurst !== null) {
      if (this.reducedMotion) {
        this.shrineBurst = null;
        this.stageDirty = true;
      } else {
        this.shrineBurst.elapsedSec += dtSec;
        if (this.shrineBurst.elapsedSec >= this.shrineBurst.durationSec) {
          this.shrineBurst = null;
          this.stageDirty = true;
        }
      }
    }

    if (this.trapBurst !== null) {
      this.trapBurst.elapsedSec += dtSec;
      if (this.trapBurst.elapsedSec >= this.trapBurst.durationSec) {
        this.trapBurst = null;
        this.stageDirty = true;
      }
    }

    if (this.tideSurgeBurst !== null) {
      this.tideSurgeBurst.elapsedSec += dtSec;
      if (this.tideSurgeBurst.elapsedSec >= this.tideSurgeBurst.durationSec) {
        this.tideSurgeBurst = null;
        this.stageDirty = true;
      }
    }

    if (this.altarBurst !== null) {
      if (this.reducedMotion) {
        this.altarBurst = null;
        this.stageDirty = true;
      } else {
        this.altarBurst.elapsedSec += dtSec;
        if (this.altarBurst.elapsedSec >= this.altarBurst.durationSec) {
          this.altarBurst = null;
          this.stageDirty = true;
        }
      }
    }

    if (this.secretRevealBurst !== null) {
      if (this.reducedMotion) {
        this.secretRevealBurst = null;
        this.stageDirty = true;
      } else {
        this.secretRevealBurst.elapsedSec += dtSec;
        if (this.secretRevealBurst.elapsedSec >= this.secretRevealBurst.durationSec) {
          this.secretRevealBurst = null;
          this.stageDirty = true;
        }
      }
    }

    if (this.clickTileFeedbackRemainingSec > 0) {
      const nextClickFeedbackSec = this.clickTileFeedbackRemainingSec - dtSec;
      if (nextClickFeedbackSec <= 1e-6) {
        this.clearExploreClickTileFeedback();
        this.stageDirty = true;
      } else {
        this.clickTileFeedbackRemainingSec = nextClickFeedbackSec;
      }
    }

    if (this.encounterGlides.size > 0) {
      for (const [encId, glide] of this.encounterGlides.entries()) {
        glide.elapsedSec += dtSec;
        if (glide.elapsedSec >= glide.durationSec) {
          this.encounterGlides.delete(encId);
          this.stageDirty = true;
        }
      }
    }

    // Fixed-cadence held-key exploration movement (completely decoupled from OS key-repeat delay/rate)
    const shrineOfferActive =
      this.shrineOfferModal?.isOpen() === true || this.hasPendingRewardOffer();
    const sanctuaryActive =
      this.sanctuaryModal?.isOpen() === true || this.hasPendingSanctuaryOffer();
    const vaultActive =
      this.vaultOfferModal?.isOpen() === true || this.hasPendingVaultOffer();
    const altarActive =
      this.altarOfferModal?.isOpen() === true || this.hasPendingAltarOffer();
    const eliteTrialActive =
      this.eliteTrialModal?.isOpen() === true || this.hasPendingEliteTrialOffer();
    const baseCampBlocking = this.isBaseCampBlocking();
    const hasHeldMoveDirs = Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0;
    if (
      hasHeldMoveDirs &&
      !this.isPreview &&
      this.runState?.phase === 'explore' &&
      !baseCampBlocking &&
      !shrineOfferActive &&
      !sanctuaryActive &&
      !vaultActive &&
      !altarActive &&
      !eliteTrialActive &&
      !this.codexModal?.isOpen() &&
      !this.chronicleModal?.isOpen() &&
      !this.settlementOverlay?.isOpen() &&
      !this.pactReplaceModal?.isOpen()
    ) {
      this.heldMoveCooldownSec -= dtSec;
      if (this.heldMoveCooldownSec <= 0) {
        const carryoverSec = clamp(-this.heldMoveCooldownSec, 0, HOLD_MOVE_INTERVAL_SEC * 0.5);
        const activeDir = this.heldMoveDirs[this.heldMoveDirs.length - 1]?.dir;
        if (activeDir !== undefined) {
          this.heldMoveCooldownSec = Math.max(0.02, HOLD_MOVE_INTERVAL_SEC - carryoverSec);
          this.dispatch({ type: 'move', dir: activeDir }, true, carryoverSec);
        }
      }
    } else if (
      hasHeldMoveDirs &&
      (this.runState?.phase !== 'explore' ||
        baseCampBlocking ||
        shrineOfferActive ||
        sanctuaryActive ||
        vaultActive ||
        altarActive ||
        eliteTrialActive)
    ) {
      this.clearHeldMovement();
    }

    // Fixed-cadence explore click-to-path auto-walk (shares crisp HOLD_MOVE_INTERVAL_SEC cadence)
    if (this.hasActiveExploreAutoWalk()) {
      const state = this.runState;
      const autoWalkHeldMove = Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0;
      if (
        !this.canInteractWithExploreStage() ||
        autoWalkHeldMove ||
        state == null ||
        state.dungeon == null ||
        typeof state.dungeon !== 'object' ||
        state.dungeon.playerPos == null ||
        state.floor !== this.exploreAutoWalkRunFloor ||
        state.dungeon.floorIndex !== this.exploreAutoWalkFloor ||
        state.dungeon.playerPos.x !== this.exploreAutoWalkExpectedX ||
        state.dungeon.playerPos.y !== this.exploreAutoWalkExpectedY
      ) {
        this.clearExploreAutoWalkPath();
      } else {
        this.exploreAutoWalkCooldownSec -= dtSec;
        if (this.exploreAutoWalkCooldownSec <= 0) {
          const carryoverSec = clamp(
            -this.exploreAutoWalkCooldownSec,
            0,
            HOLD_MOVE_INTERVAL_SEC * 0.5,
          );
          const stepIdx = this.exploreAutoWalkHead;
          const dirCode = this.exploreAutoWalkDirs[stepIdx]!;
          const nextX = this.exploreAutoWalkStepX[stepIdx]!;
          const nextY = this.exploreAutoWalkStepY[stepIdx]!;
          const dir = exploreAutoWalkDirCodeToDirection(dirCode);
          const isFinalStep = stepIdx + 1 >= this.exploreAutoWalkLen;
          const activeCorrodeTide = this.getActiveExploreCorrodeTide(state);
          if (
            dir === null ||
            this.isExploreAutoWalkNextStepBlockedByHazard(
              state.dungeon,
              nextX,
              nextY,
              isFinalStep,
              activeCorrodeTide,
              state.floorTheme?.turn,
            )
          ) {
            this.clearExploreAutoWalkPath();
          } else {
            this.exploreAutoWalkHead = stepIdx + 1;
            this.exploreAutoWalkExpectedX = nextX;
            this.exploreAutoWalkExpectedY = nextY;
            if (isFinalStep) {
              this.clearExploreAutoWalkPath(false);
              this.stageDirty = true;
            } else {
              this.exploreAutoWalkCooldownSec = Math.max(
                0.02,
                HOLD_MOVE_INTERVAL_SEC - carryoverSec,
              );
            }
            this.dispatch({ type: 'move', dir }, true, carryoverSec);
          }
        }
      }
    }
    if (
      this.hasActiveExploreHoverPreview() &&
      (!this.canInteractWithExploreStage() || this.hasActiveExploreAutoWalk())
    ) {
      this.clearExploreHoverPreview();
    }

    let hasActiveTrailEase = false;
    const activeBattleForTrail = this.currentVm.battle ?? this.battleOutroView;
    if (calmStimulus) {
      if (this.hasActiveFoeTrail || this.foeTrailHpByUid.size > 0 || this.foeTrailToneByUid.size > 0) {
        this.foeTrailHpByUid.clear();
        this.foeTrailToneByUid.clear();
        this.hasActiveFoeTrail = false;
        this.stageDirty = true;
      }
    } else if (this.hasActiveFoeTrail && activeBattleForTrail !== null && this.foeTrailHpByUid.size > 0) {
      for (const foe of activeBattleForTrail.foes) {
        const curTrail = this.foeTrailHpByUid.get(foe.instanceId);
        const targetHp = safeInt(foe.hp, 0);
        if (curTrail === undefined) {
          this.foeTrailHpByUid.set(foe.instanceId, targetHp);
          continue;
        }
        const nextTrail = stepTrailingBarValue(curTrail, targetHp, dtSec, calmStimulus);
        if (nextTrail !== curTrail) {
          this.foeTrailHpByUid.set(foe.instanceId, nextTrail);
          if (nextTrail === targetHp) {
            this.stageDirty = true;
          } else {
            hasActiveTrailEase = true;
          }
        } else if (nextTrail > targetHp) {
          hasActiveTrailEase = true;
        }
      }
      for (const uid of this.foeTrailHpByUid.keys()) {
        let aliveInBattle = false;
        for (let i = 0; i < activeBattleForTrail.foes.length; i += 1) {
          if (activeBattleForTrail.foes[i]?.instanceId === uid) {
            aliveInBattle = true;
            break;
          }
        }
        if (!aliveInBattle) {
          this.foeTrailHpByUid.delete(uid);
          this.foeTrailToneByUid.delete(uid);
        }
      }
      if (!hasActiveTrailEase) {
        this.hasActiveFoeTrail = false;
      }
    }

    const prevEntranceSnap = this.battleEntrance.getSnapshot();
    const prevEntranceScene = prevEntranceSnap.renderScene;
    const prevEntrancePhase = prevEntranceSnap.phase;
    const entranceUpdated = this.battleEntrance.update(dtSec);
    if (entranceUpdated) {
      const nextEntranceSnap = this.battleEntrance.getSnapshot();
      let needsFullHudSync = false;
      if (
        (prevEntranceScene === 'explore' && nextEntranceSnap.renderScene === 'battle') ||
        !nextEntranceSnap.active
      ) {
        this.battleEntranceExploreVm = null;
        this.battleEntranceExploreDungeonView = null;
        this.battleEntranceExploreSprites = [];
        needsFullHudSync = true;
      }
      let needsAlphaOnlySync = false;
      let nextAlpha = this.lastSyncedBattleHudAlpha;
      if (nextEntranceSnap.renderScene === 'battle') {
        const effectiveMotionMode = resolveEffectiveMotionMode(
          this.storedMotionChoice,
          this.osReducedMotion,
        );
        const curHudStateKey = this.buildHudStateKey(effectiveMotionMode);
        if (
          this.lastSyncedHudVm !== this.currentVm ||
          this.lastSyncedHudStateKey !== curHudStateKey
        ) {
          needsFullHudSync = true;
        }
        nextAlpha = nextEntranceSnap.active ? nextEntranceSnap.hudAlpha : 1;
        if (
          !needsFullHudSync &&
          (Math.abs(nextAlpha - this.lastSyncedBattleHudAlpha) >= 0.01 ||
            (nextAlpha > 0.01 && this.lastSyncedBattleHudAlpha <= 0.01) ||
            (nextAlpha >= 0.99 && this.lastSyncedBattleHudAlpha < 0.99) ||
            (nextAlpha >= 1 && this.lastSyncedBattleHudAlpha < 1))
        ) {
          needsAlphaOnlySync = true;
        }
      }
      if (needsFullHudSync) {
        this.syncHudPresentation();
      } else if (needsAlphaOnlySync) {
        this.lastSyncedBattleHudAlpha = nextAlpha;
        if (typeof this.hud?.setBattleHudAlpha === 'function') {
          this.hud.setBattleHudAlpha(nextAlpha);
        } else {
          this.syncHudPresentation();
        }
      }
      if (
        prevEntrancePhase !== 'arrive' &&
        (nextEntranceSnap.phase === 'arrive' || !nextEntranceSnap.active)
      ) {
        this.flushPendingBattleStartFeedback();
      }
      if (!nextEntranceSnap.active) {
        this.stageDirty = true;
      }
    }

    if (
      this.battleTurnCadenceRemainingSec > 0 ||
      this.deferredBattleTurnAction !== null ||
      this.lastDispatchedBattleTurnAction !== null
    ) {
      this.syncBattleTurnCadenceStateValidity();
      if (
        this.isPreview ||
        this.runState === null ||
        this.runState.phase !== 'battle' ||
        this.runState.battle === null ||
        this.isAnyModalOrPendingChoiceOpen()
      ) {
        this.clearDeferredBattleTurnAction(true);
      } else {
        if (this.battleTurnCadenceRemainingSec > 0) {
          const nextRemainingSec = this.battleTurnCadenceRemainingSec - dtSec;
          this.battleTurnCadenceRemainingSec = nextRemainingSec <= 1e-6 ? 0 : nextRemainingSec;
        }
        if (this.battleTurnCadenceRemainingSec <= 0) {
          this.lastDispatchedBattleTurnAction = null;
          if (
            this.deferredBattleTurnAction !== null &&
            !this.isBattleEntranceInputLocked()
          ) {
            this.flushDeferredBattleTurnAction();
          } else if (this.deferredBattleTurnAction === null) {
            this.battleTurnCadenceStateKey = null;
          }
        }
      }
    }

    if (this.bufferedBattleEntranceAction !== null) {
      if (
        this.isPreview ||
        this.runState === null ||
        this.runState.phase !== 'battle' ||
        this.runState.battle === null ||
        this.isAnyModalOrPendingChoiceOpen()
      ) {
        this.bufferedBattleEntranceAction = null;
      } else if (!this.isBattleEntranceInputLocked()) {
        this.flushBufferedBattleEntranceAction();
      }
    }

    const vfxWasActive =
      this.vfx.getActiveEffectCount() > 0 || this.vfx.getActiveParticleCount() > 0;
    this.vfx.update(dtSec);
    const vfxNowActive =
      this.vfx.getActiveEffectCount() > 0 || this.vfx.getActiveParticleCount() > 0;
    if (vfxWasActive && !vfxNowActive) {
      this.stageDirty = true;
    }
    const bossStageWasActive =
      this.bossStageDirector.isActive() || this.pendingBossCeremonies.length > 0;
    if (this.pendingBossCeremonies.length > 0) {
      let firedPendingBossCeremony = false;
      let writeIdx = 0;
      const pendingCount = this.pendingBossCeremonies.length;
      for (let i = 0; i < pendingCount; i += 1) {
        const entry = this.pendingBossCeremonies[i]!;
        entry.remainingSec -= dtSec;
        if (entry.remainingSec <= 1e-6) {
          firedPendingBossCeremony = true;
          entry.run();
        } else {
          this.pendingBossCeremonies[writeIdx] = entry;
          writeIdx += 1;
        }
      }
      this.pendingBossCeremonies.length = writeIdx;
      if (firedPendingBossCeremony) {
        this.stageDirty = true;
      }
    }
    this.bossStageDirector.update(dtSec * 1000);
    const bossStageActive =
      this.bossStageDirector.isActive() || this.pendingBossCeremonies.length > 0;
    if (bossStageWasActive && !bossStageActive) {
      this.stageDirty = true;
    }

    const calmExploreBursts = this.reducedMotion || this.reducedStimulus;
    const isStepGliding =
      (this.playerGlideFrom !== null && this.playerGlideTo !== null) ||
      this.playerWallBump !== null ||
      (!calmExploreBursts && this.shrineBurst !== null) ||
      (!calmExploreBursts && this.altarBurst !== null) ||
      (!calmExploreBursts && this.secretRevealBurst !== null) ||
      (!calmExploreBursts && this.clickTileFeedbackRemainingSec > 0) ||
      (!calmExploreBursts && this.trapBurst !== null) ||
      (!calmExploreBursts && this.tideSurgeBurst !== null) ||
      this.encounterGlides.size > 0;
    const hasActiveVfx =
      isStepGliding ||
      hasActiveTrailEase ||
      this.battleEntrance.isActive() ||
      this.battleOutroRemainingSec > 0 ||
      bossStageActive ||
      vfxNowActive;
    const isStaticPhase =
      this.currentVm.phase === 'victory' || this.currentVm.phase === 'gameover';
    const settlementOpen =
      isStaticPhase ||
      this.settlementOverlay?.isOpen() === true ||
      this.isBaseCampBlocking();
    this.frameAccumSec += dtSec;

    const redrawArgs = this.scratchIdleRedrawArgs;
    redrawArgs.stageDirty = this.stageDirty;
    redrawArgs.hasActiveVfx = hasActiveVfx;
    redrawArgs.codexOpen =
      this.codexModal?.isOpen() === true || this.chronicleModal?.isOpen() === true;
    redrawArgs.settlementOpen = settlementOpen && !bossStageActive;
    redrawArgs.shrineOfferOpen = this.shrineOfferModal?.isOpen() === true;
    redrawArgs.pactReplaceOpen = this.pactReplaceModal?.isOpen() === true;
    redrawArgs.sanctuaryOpen =
      this.sanctuaryModal?.isOpen() === true ||
      this.vaultOfferModal?.isOpen() === true ||
      this.altarOfferModal?.isOpen() === true ||
      this.eliteTrialModal?.isOpen() === true;
    redrawArgs.reducedMotion = this.reducedMotion || this.reducedStimulus;
    redrawArgs.frameAccumSec = this.frameAccumSec;
    redrawArgs.intervalSec = STAGE_FRAME_INTERVAL_SEC;

    if (shouldIdleRedrawStage(this.scratchIdleRedrawArgs)) {
      this.frameAccumSec = 0;
      this.stageDirty = false;
      this.redrawStage();
    }
  }

  private resolveUiContainer(): HTMLElement | null {
    if (this.uiContainerOption !== undefined) {
      return this.uiContainerOption;
    }
    if (typeof document === 'undefined') {
      return null;
    }
    const parent = this.game.canvas?.parentElement;
    if (parent instanceof HTMLElement) {
      return parent;
    }
    const app = document.getElementById('app');
    return app instanceof HTMLElement ? app : document.body;
  }

  private resolveSelectedTargetIndex(battle: BattleView | null): number {
    if (battle == null || !Array.isArray(battle.foes) || battle.foes.length === 0) {
      this.selectedTargetIndex = 0;
      this.hasManualTargetSelection = false;
      return 0;
    }
    let livingFoeCount = 0;
    for (let i = 0; i < battle.foes.length; i += 1) {
      const f = battle.foes[i];
      if (f != null && f.hp > 0) {
        livingFoeCount += 1;
      }
    }
    if (livingFoeCount < 2) {
      this.hasManualTargetSelection = false;
    }
    const current = battle.foes[this.selectedTargetIndex];
    if (current != null && current.hp > 0) {
      return this.selectedTargetIndex;
    }
    const livingFrontIdx = battle.foes.findIndex((f) => f != null && f.hp > 0 && f.row === 'front');
    const firstLivingIdx = battle.foes.findIndex((f) => f != null && f.hp > 0);
    const nextIdx = livingFrontIdx >= 0 ? livingFrontIdx : firstLivingIdx >= 0 ? firstLivingIdx : 0;
    this.selectedTargetIndex = nextIdx;
    this.hasManualTargetSelection = false;
    return nextIdx;
  }

  private cycleBattleTarget(): void {
    this.clearBufferedBattleEntranceAction();
    if (this.isPreview || this.runState?.phase !== 'battle' || this.runState.battle === null) {
      return;
    }
    const enemies = this.runState.battle.enemies;
    if (!Array.isArray(enemies)) {
      this.hasManualTargetSelection = false;
      this.selectedTargetIndex = 0;
      return;
    }
    const livingIndices: number[] = [];
    for (let i = 0; i < enemies.length; i += 1) {
      if ((enemies[i]?.hp ?? 0) > 0) {
        livingIndices.push(i);
      }
    }
    if (livingIndices.length < 2) {
      this.hasManualTargetSelection = false;
      this.selectedTargetIndex = livingIndices[0] ?? 0;
      return;
    }
    const curPos = livingIndices.indexOf(this.selectedTargetIndex);
    const nextPos = curPos >= 0 ? (curPos + 1) % livingIndices.length : 0;
    const nextTargetIdx = livingIndices[nextPos];
    if (nextTargetIdx === undefined) {
      return;
    }
    this.selectBattleTarget(nextTargetIdx);
  }

  private selectBattleTarget(targetIndex: number): void {
    if (this.isPreview || this.runState?.phase !== 'battle' || this.runState.battle === null) {
      return;
    }
    const enemies = this.runState.battle.enemies;
    const target = Array.isArray(enemies) ? enemies[targetIndex] : undefined;
    if (
      target == null ||
      !Number.isFinite(target.hp) ||
      target.hp <= 0 ||
      (this.selectedTargetIndex === targetIndex && this.hasManualTargetSelection)
    ) {
      return;
    }
    const targetChanged = this.selectedTargetIndex !== targetIndex;
    this.selectedTargetIndex = targetIndex;
    this.hasManualTargetSelection = true;
    if (targetChanged) {
      this.lastDispatchedBattleTurnAction = null;
    }
    this.audio.playCue('ui-click', { variant: 'focus' });
    this.refreshViewModel();
    this.stageDirty = false;
    this.redrawStage();
  }

  private resolveOnboardingHint(snapshot: UiViewModel): OnboardingHintView | null {
    if (this.isPreview || this.runState === null) {
      return null;
    }
    if (this.runState.phase === 'battle' && this.runState.battle?.isBoss === true) {
      if (this.bossCoachDismissed) {
        return null;
      }
      const bossHint = resolveBossBattleTacticalHint(
        this.runState,
        snapshot,
        CONTENT_PACK,
        this.hasManualTargetSelection,
      );
      if (bossHint !== null) {
        return bossHint;
      }
    }
    return resolveExploreOnboardingHint(
      this.runState,
      snapshot,
      this.metaProgress?.runsAttempted ?? 0,
      this.onboardingDismissed,
      CONTENT_PACK,
    );
  }

  private readSnapshot(): UiViewModel {
    const snapshot = this.vmSource.getSnapshot();
    if (this.isPreview) {
      const muted = this.audio.isMuted();
      if (snapshot.audioMuted !== muted) {
        return { ...snapshot, audioMuted: muted };
      }
      return snapshot;
    }
    const rawSaveStatusLabel =
      this.saveWriteFailed
        ? '⚠ 存储异常'
        : this.crossTabConflictDetected ||
            this.metaProtected ||
            this.runProtected ||
            this.saveNotice?.tone === 'warn'
          ? '⚠ 存档异常'
          : this.hasSavedProgress && (this.persistRun || this.persistMeta)
            ? '✓ 进度已保存'
            : null;
    const saveStatusLabel = withSlotSaveStatusLabel(
      rawSaveStatusLabel,
      !this.isIsolatedBootMode ? this.activeSaveSlotId : undefined,
    );

    let battle = snapshot.battle;
    if (battle !== null) {
      const targetIdx = this.resolveSelectedTargetIndex(battle);
      const selectedFoe = Array.isArray(battle.foes) ? (battle.foes[targetIdx] ?? null) : null;
      battle = {
        ...battle,
        selectedTargetName: selectedFoe?.name ?? null,
        selectedTargetRow: selectedFoe?.row ?? null,
      };
    }

    const onboarding = this.resolveOnboardingHint(snapshot);
    const hasPendingExploreOffer =
      this.hasPendingRewardOffer() ||
      this.hasPendingSanctuaryOffer() ||
      this.hasPendingVaultOffer() ||
      this.hasPendingAltarOffer() ||
      this.hasPendingEliteTrialOffer();
    const sanitizedSnapshotWhisper = resolveExploreLatestEventLine(
      this.runState,
      snapshot.latestEventLine,
      { hasPendingExploreOffer },
    );
    let pactBlockedPendingMismatch = false;
    if (this.pactConditionBlockedTargetUid !== null) {
      const expectedTargetUid = this.pactConditionBlockedTargetUid;
      this.pactConditionBlockedTargetUid = null;
      if (
        snapshot.battle?.binding != null &&
        snapshot.battle.binding.conditionMet === false &&
        snapshot.battle.binding.targetInstanceId === expectedTargetUid
      ) {
        this.pactConditionBlockedBinding = snapshot.battle.binding;
      } else {
        pactBlockedPendingMismatch = true;
      }
    }
    const pactBlockedBindingForWhisper =
      snapshot.phase === 'battle'
        ? (this.pactConditionBlockedBinding ??
          (!pactBlockedPendingMismatch &&
          snapshot.battle?.binding != null &&
          snapshot.battle.binding.conditionMet === false
            ? snapshot.battle.binding
            : null))
        : null;
    let latestEventLine: string | null | undefined;
    if (this.exploreLeadSwapWhisper !== null) {
      latestEventLine = this.exploreLeadSwapWhisper;
    } else if (
      typeof sanitizedSnapshotWhisper === 'string' &&
      sanitizedSnapshotWhisper.includes('尚未满足稀有结契条件') &&
      pactBlockedBindingForWhisper !== null
    ) {
      latestEventLine = formatPactConditionBlockedWhisper(
        sanitizedSnapshotWhisper,
        pactBlockedBindingForWhisper,
      );
    } else if (snapshot.phase === 'battle' && this.pactFailedWhisperMode !== 'none') {
      const trimmedWhisper =
        typeof sanitizedSnapshotWhisper === 'string' ? sanitizedSnapshotWhisper.trim() : '';
      if (this.pactFailedWhisperMode === 'codex_retry') {
        if (trimmedWhisper.includes('结契未果')) {
          latestEventLine = trimmedWhisper.includes('Shift+P')
            ? sanitizedSnapshotWhisper
            : `${sanitizedSnapshotWhisper} · 按 [Shift+P] 可直接仅入谱再试`;
        } else if (trimmedWhisper.length > 0) {
          const tickMatch = /^(#\d+\s+)(.+)$/.exec(trimmedWhisper);
          latestEventLine =
            tickMatch !== null
              ? `${tickMatch[1]}结契未果（按 [Shift+P] 仅入谱再试）· ${tickMatch[2]}`
              : `结契未果（按 [Shift+P] 仅入谱再试）· ${trimmedWhisper}`;
        } else {
          latestEventLine = '结契未果 · 按 [Shift+P] 可直接仅入谱再试';
        }
      } else if (this.pactFailedWhisperMode === 'exhausted') {
        if (trimmedWhisper.includes('结契未果')) {
          latestEventLine = sanitizedSnapshotWhisper;
        } else if (trimmedWhisper.length > 0) {
          const tickMatch = /^(#\d+\s+)(.+)$/.exec(trimmedWhisper);
          latestEventLine =
            tickMatch !== null
              ? `${tickMatch[1]}结契未果（次数已尽）· ${tickMatch[2]}`
              : `结契未果（次数已尽）· ${trimmedWhisper}`;
        } else {
          latestEventLine = '结契未果（次数已尽）';
        }
      } else if (trimmedWhisper.includes('结契未果')) {
        latestEventLine = sanitizedSnapshotWhisper;
      } else if (trimmedWhisper.length > 0) {
        const tickMatch = /^(#\d+\s+)(.+)$/.exec(trimmedWhisper);
        latestEventLine =
          tickMatch !== null
            ? `${tickMatch[1]}结契未果 · ${tickMatch[2]}`
            : `结契未果 · ${trimmedWhisper}`;
      } else {
        latestEventLine = '结契未果';
      }
    } else if (
      this.pactReplacedMemberName !== null &&
      typeof sanitizedSnapshotWhisper === 'string' &&
      sanitizedSnapshotWhisper.includes('结契成功')
    ) {
      latestEventLine = `${sanitizedSnapshotWhisper}（已替换「${this.pactReplacedMemberName}」）`;
    } else {
      latestEventLine = sanitizedSnapshotWhisper;
    }

    let settlement = snapshot.settlement;
    if (settlement !== null && this.lastRunPrevCodexCount !== null) {
      const boundCount = Math.max(
        0,
        Math.floor(settlement.codexBoundCount ?? snapshot.codex.boundSpeciesCount),
      );
      const totalSpecies = Math.max(
        1,
        Math.floor(settlement.codexTotalSpecies ?? snapshot.codex.totalSpecies),
      );
      const syncedPrev = Math.max(0, Math.min(boundCount, Math.floor(this.lastRunPrevCodexCount)));
      if (syncedPrev !== settlement.previousCodexBoundCount) {
        const simTotalRaw = this.runState?.codex.totalSpeciesCount ?? 0;
        const simTotal = simTotalRaw > 0 ? simTotalRaw : totalSpecies;
        const rawCurrBp = this.runState?.codex.globalBonusBp;
        const currBp =
          typeof rawCurrBp === 'number' && Number.isFinite(rawCurrBp)
            ? Math.max(0, Math.min(1000, Math.floor(rawCurrBp)))
            : Math.min(1000, Math.floor((boundCount * 1000) / simTotal));
        const effectiveNewlyBound = Math.max(0, boundCount - syncedPrev);
        const prevBp =
          effectiveNewlyBound === 0
            ? currBp
            : Math.min(currBp, Math.min(1000, Math.floor((syncedPrev * 1000) / simTotal)));
        const bpToTenths = (bp: number): number => Math.max(0, Math.round(bp / 10));
        const fmtTenths = (tenths: number): string =>
          tenths % 10 === 0 ? `${tenths / 10}%` : `${(tenths / 10).toFixed(1)}%`;
        const currTenths = bpToTenths(currBp);
        const prevTenths = bpToTenths(prevBp);
        const deltaTenths = Math.max(0, currTenths - prevTenths);
        const nextRunBonusLabel = `+${fmtTenths(currTenths)}`;
        const runBonusDeltaLabel = deltaTenths > 0 ? `+${fmtTenths(deltaTenths)}` : null;
        const wildNewlyBound =
          (settlement.newlyBoundBeasts?.length ?? 0) > 0
            ? settlement.newlyBoundBeasts!.length
            : settlement.newlyBoundSpecies.length;
        const starterNewlyBound = Math.max(0, effectiveNewlyBound - wildNewlyBound);
        const isVictoryOutcome = settlement.outcome === 'victory';
        const starterPart =
          starterNewlyBound > 0 ? `，含首发首次入谱 ${starterNewlyBound} 种` : '';
        const bullet0 =
          effectiveNewlyBound > 0
            ? `兽谱进度永久继承：已结契 ${syncedPrev}/${totalSpecies} → ${boundCount}/${totalSpecies}（本局新增 +${effectiveNewlyBound} 种${starterPart}，${isVictoryOutcome ? '跨局永久留存' : '战败不重置'}）`
            : `兽谱进度永久保留：已结契 ${boundCount}/${totalSpecies} 种，重开直接继承全部已录档案`;
        const nextStepTenths = bpToTenths(
          Math.min(1000, Math.floor(((boundCount + 1) * 1000) / simTotal)),
        );
        const resonanceMilestoneLabel =
          boundCount >= totalSpecies
            ? `已达全谱满阶共鸣 +10%（${totalSpecies}/${totalSpecies} 夜兽全录）`
            : `再结契 1 种新夜兽 → 共鸣跃升至 +${fmtTenths(nextStepTenths)}（满谱上限 +10%）`;
        const bullet1 =
          runBonusDeltaLabel !== null
            ? `兽谱全局共鸣提升：+${fmtTenths(prevTenths)} → ${nextRunBonusLabel}（本局 ${runBonusDeltaLabel}；下局开局全队气血/攻击/防御同步生效，上限 +10%）`
            : `兽谱全局共鸣保留：当前 ${nextRunBonusLabel}（下局开局全队气血/攻击/防御生效 · ${resonanceMilestoneLabel}）`;
        const prevBullets = settlement.carryoverBullets ?? [];
        const carryoverBullets =
          prevBullets.length >= 3
            ? [bullet0, bullet1, ...prevBullets.slice(2)]
            : [bullet0, bullet1];
        settlement = {
          ...settlement,
          previousCodexBoundCount: syncedPrev,
          nextRunBonusLabel,
          runBonusDeltaLabel,
          carryoverBullets,
        };
      }
    }

    const effectiveShrineOffer =
      snapshot.shrineOffer ?? projectFallbackBattleRewardOffer(this.runState);

    if (
      this.saveNotice !== null ||
      saveStatusLabel !== null ||
      battle !== snapshot.battle ||
      settlement !== snapshot.settlement ||
      onboarding !== null ||
      this.relicToast !== null ||
      latestEventLine !== snapshot.latestEventLine ||
      effectiveShrineOffer !== (snapshot.shrineOffer ?? null)
    ) {
      return {
        ...snapshot,
        battle,
        settlement,
        ...(effectiveShrineOffer !== null ? { shrineOffer: effectiveShrineOffer } : {}),
        ...(latestEventLine !== undefined ? { latestEventLine } : {}),
        ...(saveStatusLabel !== null ? { saveStatusLabel } : {}),
        ...(this.saveNotice !== null ? { saveNotice: this.saveNotice } : {}),
        ...(onboarding !== null ? { onboarding } : {}),
        ...(this.relicToast !== null ? { relicToast: this.relicToast } : {}),
      };
    }
    return snapshot;
  }

  private getRunPreRunBaseline(): RunPreRunBaseline {
    return {
      bestFloor: this.preRunBestFloor ?? 0,
      unlockedRelicIds: [...(this.preRunUnlockedRelicIds ?? [])],
      unboundStarterIds: [...this.preRunUnboundStarterIds],
    };
  }

  private resolveActiveSlotStorage(): StorageLike | null {
    const raw = resolveDefaultStorage();
    if (raw === null) {
      return null;
    }
    const slotId: SaveSlotId =
      this.activeSaveSlotId === 1 || this.activeSaveSlotId === 2 ? this.activeSaveSlotId : 0;
    return slotId === 0 ? raw : createSlotScopedStorage(raw, slotId);
  }

  private startFreshRunWithReplay(seed: number, loadout: Loadout): RunState {
    this.lastSyncedReplayRef = null;
    if (this.isPreview) {
      this.replayRecorder = null;
      this.replayUnavailableReason = 'preview_mode';
      return createRun(seed, loadout);
    }
    try {
      const recorder = createReplayRecorder(seed, loadout, {
        content: CONTENT_PACK,
        now: () => Date.now(),
      });
      this.replayRecorder = recorder;
      this.replayUnavailableReason = null;
      return recorder.initialState;
    } catch {
      this.replayRecorder = null;
      this.replayUnavailableReason = 'recorder_error';
      return createRun(seed, loadout);
    }
  }

  private hydrateReplayRecorderForResumedRun(
    storage: StorageLike | null | undefined,
    state: RunState,
  ): void {
    this.replayRecorder = null;
    this.replayUnavailableReason = 'resumed_mid_run';
    this.lastSyncedReplayRef = null;
    if (this.isPreview === true || this.isIsolatedBootMode === true || storage == null) {
      return;
    }
    let expectedFinalStateHash: string;
    try {
      expectedFinalStateHash = stateHash(state);
    } catch {
      return;
    }
    const loaded = loadRunReplayLog(storage, {
      content: CONTENT_PACK,
      expectedFinalStateHash,
      cleanupOnError: this.persistRun === true,
    });
    if (loaded.status !== 'ok') {
      return;
    }
    try {
      const hydrated = resumeReplayRecorderFromLog(loaded.log, state, {
        content: CONTENT_PACK,
        now: () => Date.now(),
      });
      this.replayRecorder = hydrated;
      this.replayUnavailableReason = null;
      this.lastSyncedReplayRef = {
        slotId: this.getActiveSaveSlotId(),
        storage,
        recorder: hydrated,
        state,
        frameCount: hydrated.getFrameCount(),
      };
    } catch {
      this.replayRecorder = null;
      this.replayUnavailableReason = 'resumed_mid_run';
      this.lastSyncedReplayRef = null;
      if (this.persistRun === true) {
        clearRunReplayLog(storage);
      }
    }
  }

  private syncPersistedReplayForCurrentRun(
    storage: StorageLike | null | undefined,
    state: RunState,
  ): void {
    if (
      this.isPreview === true ||
      this.isIsolatedBootMode === true ||
      this.persistRun !== true ||
      storage == null
    ) {
      return;
    }
    if (state.phase === 'victory' || state.phase === 'gameover') {
      return;
    }
    if (this.replayRecorder == null) {
      this.lastSyncedReplayRef = null;
      this.cachedBaseCampStorageUsage = null;
      clearRunReplayLog(storage, { preserveFutureVersion: true });
      return;
    }
    const recorderState = this.replayRecorder.getCurrentState();
    let statesEquivalent = recorderState === state;
    if (!statesEquivalent) {
      try {
        statesEquivalent = stateHash(recorderState) === stateHash(state);
      } catch {
        statesEquivalent = false;
      }
    }
    if (!statesEquivalent) {
      this.lastSyncedReplayRef = null;
      this.cachedBaseCampStorageUsage = null;
      clearRunReplayLog(storage, { preserveFutureVersion: true });
      return;
    }
    const activeSlotId = this.getActiveSaveSlotId();
    const frameCount = this.replayRecorder.getFrameCount();
    const prev = this.lastSyncedReplayRef;
    if (
      prev != null &&
      prev.slotId === activeSlotId &&
      prev.storage === storage &&
      prev.recorder === this.replayRecorder &&
      prev.frameCount === frameCount &&
      (prev.state === state || prev.state === recorderState)
    ) {
      return;
    }
    try {
      const log = this.replayRecorder.finalize();
      const write = saveRunReplayLog(log, storage, { preserveFutureVersion: true });
      this.cachedBaseCampStorageUsage = null;
      if (write.ok) {
        this.lastSyncedReplayRef = {
          slotId: activeSlotId,
          storage,
          recorder: this.replayRecorder,
          state: recorderState,
          frameCount,
        };
      } else {
        this.lastSyncedReplayRef = null;
        clearRunReplayLog(storage, { preserveFutureVersion: true });
      }
    } catch {
      this.lastSyncedReplayRef = null;
      this.cachedBaseCampStorageUsage = null;
      clearRunReplayLog(storage, { preserveFutureVersion: true });
    }
  }

  private recordReplayTransitionAfterStep(
    prevState: RunState,
    input: Input,
    nextState: RunState,
  ): void {
    if (this.replayRecorder === null) {
      return;
    }
    const recorderState = this.replayRecorder.getCurrentState();
    if (recorderState !== prevState) {
      let statesEquivalent = false;
      try {
        statesEquivalent = stateHash(recorderState) === stateHash(prevState);
      } catch {
        statesEquivalent = false;
      }
      if (!statesEquivalent) {
        this.replayRecorder = null;
        this.replayUnavailableReason = 'state_replaced';
        return;
      }
    }
    if (nextState === prevState) {
      return;
    }
    try {
      this.replayRecorder.recordTransition(input, nextState);
    } catch (err) {
      this.replayRecorder = null;
      this.replayUnavailableReason =
        err instanceof RangeError ? 'input_limit_exceeded' : 'recorder_error';
    }
  }

  public canExportCurrentRunReplay(): boolean {
    return !this.cleanedUp && !this.isPreview && this.replayRecorder !== null;
  }

  public getCurrentRunReplayStatus(): RunReplayStatus {
    if (this.cleanedUp) {
      return { available: false, frameCount: 0, reason: 'disposed' };
    }
    if (this.isPreview) {
      return { available: false, frameCount: 0, reason: 'preview_mode' };
    }
    if (this.replayRecorder === null) {
      return {
        available: false,
        frameCount: 0,
        reason: this.replayUnavailableReason ?? 'resumed_mid_run',
      };
    }
    return {
      available: true,
      frameCount: this.replayRecorder.getFrameCount(),
      reason: null,
    };
  }

  public exportCurrentRunReplayCode(): ExportRunReplayResult {
    const status = this.getCurrentRunReplayStatus();
    if (!status.available || this.replayRecorder === null) {
      return { ok: false, reason: status.reason ?? 'resumed_mid_run' };
    }
    try {
      const log = this.replayRecorder.finalize();
      const encoded = encodeReplayCode(log);
      if (!encoded.ok) {
        return { ok: false, reason: encoded.reason };
      }
      return {
        ok: true,
        code: encoded.code,
        log,
        frameCount: log.inputs.length,
        finalStateHash: log.finalStateHash,
      };
    } catch {
      return { ok: false, reason: 'recorder_error' };
    }
  }

  public verifyRunReplayCode(code: string): VerifyRunReplayResult {
    if (typeof code !== 'string' || code.trim().length === 0) {
      return { ok: false, stage: 'decode', reason: 'empty_code' };
    }
    const decoded = decodeReplayCode(code);
    if (!decoded.ok) {
      return { ok: false, stage: 'decode', reason: decoded.reason };
    }
    const verification = replayRun(decoded.log, {
      content: CONTENT_PACK,
      verifyContentFingerprint: true,
    });
    if (!verification.ok) {
      return {
        ok: false,
        stage: 'verify',
        reason: verification.reason ?? 'verification_failed',
        log: decoded.log,
        verification,
      };
    }
    return {
      ok: true,
      log: decoded.log,
      verification,
    };
  }

  public getActiveSaveSlotId(): SaveSlotId {
    return this.activeSaveSlotId === 1 || this.activeSaveSlotId === 2 ? this.activeSaveSlotId : 0;
  }

  public listSaveSlotsSummary(): readonly SaveSlotSummary[] {
    return listSaveSlots(resolveDefaultStorage(), { content: CONTENT_PACK });
  }

  public getSaveHealthDiagnosticReport(): SaveHealthDiagnosticReport {
    if (this.isPreview === true || this.isIsolatedBootMode === true) {
      return buildSaveHealthDiagnosticReport(null, { content: CONTENT_PACK });
    }
    return buildSaveHealthDiagnosticReport(resolveDefaultStorage(), { content: CONTENT_PACK });
  }

  public getSaveHealthDiagnosticText(): string {
    return formatSaveHealthDiagnosticText(this.getSaveHealthDiagnosticReport());
  }

  private invalidateBaseCampSaveSlotsCache(): void {
    this.cachedBaseCampSaveSlots = null;
    this.cachedBaseCampStorageUsage = null;
  }

  private noteQuotaReplayReclaimed(write: SaveWriteResult | null | undefined): boolean {
    if (write != null && write.ok && write.reclaimedReplayOnQuota === true) {
      this.lastSyncedReplayRef = null;
      this.invalidateBaseCampSaveSlotsCache();
      return true;
    }
    return false;
  }

  private flushActiveSlotBeforeSlotOp(): boolean {
    if (this.cleanedUp) {
      this.cancelPendingRunSave();
      return false;
    }
    if (this.crossTabConflictDetected === true) {
      this.cancelPendingRunSave();
      return true;
    }
    const hadDirtyAutosave = this.autosaveController?.getSnapshot().dirty === true;
    const state = this.runState;
    const isTerminal =
      state !== null && (state.phase === 'victory' || state.phase === 'gameover');
    if (
      hadDirtyAutosave &&
      !isTerminal &&
      state !== null &&
      this.persistRun &&
      !this.isPreview &&
      this.isBaseCampBlocking() &&
      !this.openBaseCampOnCreate
    ) {
      this.cancelPendingRunSave();
      const activeStorage = this.resolveActiveSlotStorage();
      const write = saveRunState(state, activeStorage, undefined, {
        preRunBaseline: this.getRunPreRunBaseline(),
      });
      if (write.ok) {
        this.invalidateBaseCampSaveSlotsCache();
        if (!this.noteQuotaReplayReclaimed(write)) {
          this.syncPersistedReplayForCurrentRun(activeStorage, state);
        }
        this.autosaveController?.reset();
        this.runSaveDirty = false;
        this.runWriteFailed = false;
        this.hasSavedProgress = true;
      } else {
        this.runWriteFailed = true;
      }
      this.syncAggregateSaveWriteFailed();
    }
    if (
      this.runSaveDirty ||
      this.autosaveController?.getSnapshot().dirty === true ||
      this.pendingTerminalSettlementBaseline != null ||
      this.runWriteFailed === true ||
      this.metaWriteFailed === true
    ) {
      this.flushSaveSilently('pagehide');
    } else {
      this.cancelPendingRunSave();
    }
    const hasUnflushedProgress =
      this.runSaveDirty === true ||
      this.autosaveController?.getSnapshot().dirty === true ||
      this.pendingTerminalSettlementBaseline != null ||
      this.runWriteFailed === true ||
      this.metaWriteFailed === true;
    if (hasUnflushedProgress) {
      this.saveNotice = {
        tone: 'warn',
        text: SAVE_WRITE_FAILED_NOTICE_TEXT,
      };
      this.refreshViewModel();
      return false;
    }
    return true;
  }

  public handleSwitchSaveSlot(targetSlotId: SaveSlotId): SwitchSaveSlotResult {
    if (this.isPreview || this.isIsolatedBootMode || this.cleanedUp) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (!isValidSaveSlotId(targetSlotId)) {
      return { ok: false, reason: 'invalid_slot' };
    }
    const rawStorage = resolveDefaultStorage();
    if (rawStorage === null) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    const previousSlot = this.getActiveSaveSlotId();
    if (targetSlotId !== previousSlot && !this.flushActiveSlotBeforeSlotOp()) {
      return { ok: false, reason: 'quota_or_write_error' };
    }
    const result = switchSaveSlot(targetSlotId, rawStorage);
    if (!result.ok) {
      return result;
    }
    this.activeSaveSlotId = result.activeSlot;
    if (result.activeSlot !== previousSlot) {
      this.reloadActiveSaveSlotFromStorage({
        stayInBaseCampWhenFresh: this.baseCampOpen || this.openBaseCampOnCreate,
      });
    }
    return result;
  }

  public handleCopySaveSlot(
    sourceSlotId: SaveSlotId,
    targetSlotId: SaveSlotId,
    options?: CopySaveSlotOptions,
  ): CopySaveSlotResult {
    if (this.isPreview || this.isIsolatedBootMode || this.cleanedUp) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (!isValidSaveSlotId(sourceSlotId) || !isValidSaveSlotId(targetSlotId)) {
      return { ok: false, reason: 'invalid_slot' };
    }
    if (sourceSlotId === targetSlotId) {
      return { ok: false, reason: 'same_slot' };
    }
    const rawStorage = resolveDefaultStorage();
    if (rawStorage === null) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    const currentSlot = this.getActiveSaveSlotId();
    if (sourceSlotId === currentSlot && !this.flushActiveSlotBeforeSlotOp()) {
      return { ok: false, reason: 'quota_or_write_error' };
    }
    const result = copySaveSlot(sourceSlotId, targetSlotId, rawStorage, {
      ...options,
      content: options?.content ?? CONTENT_PACK,
    });
    if (result.ok) {
      this.invalidateBaseCampSaveSlotsCache();
      if (targetSlotId === currentSlot) {
        this.reloadActiveSaveSlotFromStorage({
          stayInBaseCampWhenFresh: this.baseCampOpen || this.openBaseCampOnCreate,
        });
      } else if (!this.cleanedUp) {
        this.refreshViewModel();
      }
    }
    return result;
  }

  public handleDeleteSaveSlot(
    slotId: SaveSlotId,
    options?: DeleteSaveSlotOptions,
  ): DeleteSaveSlotResult {
    if (this.isPreview || this.isIsolatedBootMode || this.cleanedUp) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (!isValidSaveSlotId(slotId)) {
      return { ok: false, reason: 'invalid_slot' };
    }
    const rawStorage = resolveDefaultStorage();
    if (rawStorage === null) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    const previousSlot = this.getActiveSaveSlotId();
    const result = deleteSaveSlot(slotId, rawStorage, options);
    if (result.ok) {
      this.invalidateBaseCampSaveSlotsCache();
      this.activeSaveSlotId = result.activeSlot;
      if (slotId === previousSlot || result.activeSlot !== previousSlot) {
        const deletedActiveWithoutSwitch =
          slotId === previousSlot && result.activeSlot === previousSlot;
        this.reloadActiveSaveSlotFromStorage({
          stayInBaseCampWhenFresh:
            deletedActiveWithoutSwitch || this.baseCampOpen || this.openBaseCampOnCreate,
        });
      } else if (!this.cleanedUp) {
        this.refreshViewModel();
      }
    }
    return result;
  }

  private reloadActiveSaveSlotFromStorage(options?: {
    readonly stayInBaseCampWhenFresh?: boolean;
  }): void {
    this.crossTabConflictDetected = false;
    const slotStorage = this.resolveActiveSlotStorage();
    this.cancelPendingRunSave();
    this.autosaveController?.reset();
    this.lastSyncedReplayRef = null;
    this.runSaveDirty = false;
    this.pendingTerminalSettlementBaseline = null;
    this.runWriteFailed = false;
    this.metaWriteFailed = false;
    this.saveWriteFailed = false;
    this.settlementCleanupBlocked = false;
    this.settlementMetaBlocked = false;
    this.hasSavedProgress = false;
    this.saveNotice = null;
    this.baseCampSaveSlotNotice = null;
    this.lastSlotReloadRecovery = 'none';
    this.invalidateBaseCampSaveSlotsCache();
    this.lastRunPrevCodexCount = null;
    this.lastRunRelicsCollected = null;
    this.chronicleModal?.close();
    this.pactReplaceModal?.close();

    const settlementRecovery =
      slotStorage !== null
        ? recoverPendingSettlementInStorage(slotStorage, { content: CONTENT_PACK })
        : null;
    const settlementTxnVersionMismatch =
      settlementRecovery !== null && settlementRecovery.reason === 'version_mismatch';
    const settlementWalUnresolved =
      settlementTxnVersionMismatch ||
      (settlementRecovery !== null &&
        settlementRecovery.status !== 'none' &&
        settlementRecovery.txnCleared === false);
    const settlementMetaBlocked =
      settlementTxnVersionMismatch ||
      (settlementWalUnresolved &&
        (settlementRecovery.reason === 'roll_forward_write_failed' ||
          settlementRecovery.reason === 'meta_unreadable' ||
          settlementRecovery.reason === 'meta_version_mismatch'));
    const settlementRecovered =
      settlementRecovery !== null &&
      !settlementWalUnresolved &&
      (settlementRecovery.status === 'rolled_forward' ||
        settlementRecovery.status === 'completed_cleanup');

    const metaRes = loadMetaSave(slotStorage, {
      healPrimaryOnRecovery: !settlementMetaBlocked,
    });
    const runRes = settlementWalUnresolved
      ? ({ status: 'empty', reason: 'not_found' } as const)
      : loadRunSave(slotStorage);
    const metaRecoveredFromBackup = metaRes.status === 'ok' && metaRes.recoveredFromBackup === true;
    const runRecoveredFromBackup = runRes.status === 'ok' && runRes.recoveredFromBackup === true;
    this.lastSlotReloadRecovery = settlementRecovered
      ? 'wal_settlement'
      : metaRecoveredFromBackup || runRecoveredFromBackup
        ? 'shadow_backup'
        : 'none';
    const bootPlan = resolveBootPlan(
      parseBootQuery(''),
      metaRes,
      runRes,
      {
        defaultSeed: DEFAULT_SEED,
        defaultFloors: DEFAULT_MAX_FLOORS,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      },
      slotStorage ?? undefined,
    );

    const metaDegraded = metaRes.status === 'corrupted' || metaRes.status === 'version_mismatch';
    const runDegraded =
      runRes.status === 'corrupted' ||
      runRes.status === 'version_mismatch' ||
      bootPlan.notice === 'run_degraded';

    this.persistRun = bootPlan.persistRun && !settlementWalUnresolved;
    this.persistMeta = bootPlan.persistMeta && !metaDegraded && !settlementMetaBlocked;
    this.metaProtected = metaDegraded || settlementMetaBlocked;
    this.runProtected = !bootPlan.persistRun || settlementWalUnresolved;
    this.settlementCleanupBlocked = settlementWalUnresolved;
    this.settlementMetaBlocked = settlementMetaBlocked;
    if (settlementWalUnresolved) {
      this.syncAggregateSaveWriteFailed();
    }
    this.bootSeedBase = bootPlan.seed;
    this.metaProgress = metaRes.status === 'ok' ? metaRes.data : null;
    const metaMigratedFromVersion =
      this.persistMeta && bootPlan.metaLoaded && metaRes.status === 'ok'
        ? metaRes.data.migratedFromVersion
        : undefined;
    this.preRunBestFloor = this.metaProgress?.bestFloor ?? 0;
    this.preRunUnlockedRelicIds = [...(this.metaProgress?.unlockedRelicIds ?? [])];

    if (bootPlan.mode === 'resume' && bootPlan.resumedState !== null) {
      if (runRes.status === 'ok' && runRes.data.preRunBaseline !== undefined) {
        this.preRunBestFloor = runRes.data.preRunBaseline.bestFloor;
        this.preRunUnlockedRelicIds = [...runRes.data.preRunBaseline.unlockedRelicIds];
        this.preRunUnboundStarterIds = [...runRes.data.preRunBaseline.unboundStarterIds];
      } else {
        this.preRunUnboundStarterIds = [];
      }
      this.runState = bootPlan.resumedState;
      this.hydrateReplayRecorderForResumedRun(slotStorage, this.runState);
      this.activeBattleEncounterId = this.runState.battle?.encounterId ?? null;
      this.hasSavedProgress = true;
      this.baseCampOpen = false;
      this.openBaseCampOnCreate = false;
      const resumedHealed =
        runRes.status === 'ok' &&
        (bootPlan.resumedState.codex.totalSpeciesCount !== runRes.data.state.codex.totalSpeciesCount ||
          bootPlan.resumedState.codex.globalBonusBp !== runRes.data.state.codex.globalBonusBp ||
          (runRes.data.migratedLegacyFields !== undefined &&
            runRes.data.migratedLegacyFields.length > 0));
      if (resumedHealed && this.persistRun) {
        const healedRunWrite = saveRunState(this.runState, slotStorage, undefined, {
          preRunBaseline: this.getRunPreRunBaseline(),
        });
        if (healedRunWrite.ok) {
          this.noteQuotaReplayReclaimed(healedRunWrite);
        } else {
          this.runWriteFailed = true;
          this.syncAggregateSaveWriteFailed();
        }
      }
      const healedResumedMeta =
        this.metaProgress !== null
          ? normalizeMetaProgressCodexForPack(this.metaProgress, CONTENT_PACK.species.length)
          : null;
      const resumedMetaNeedsSync =
        this.metaProgress !== null && healedResumedMeta !== this.metaProgress;
      if (
        this.persistMeta &&
        !metaDegraded &&
        this.metaProgress !== null &&
        (resumedMetaNeedsSync || metaMigratedFromVersion !== undefined)
      ) {
        if (healedResumedMeta !== null) {
          this.metaProgress = healedResumedMeta;
        }
        const metaWrite = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
          content: CONTENT_PACK,
        });
        if (metaWrite.ok) {
          this.noteQuotaReplayReclaimed(metaWrite);
        } else {
          this.metaWriteFailed = true;
          this.syncAggregateSaveWriteFailed();
        }
      }
    } else {
      const preRunMeta = this.metaProgress;
      const useHubLoadout = preRunMeta !== null;
      const hubMetaForBoot: MetaProgress | null =
        useHubLoadout &&
        bootPlan.initialCodex !== undefined &&
        bootPlan.initialCodex !== preRunMeta.codex
          ? { ...preRunMeta, codex: bootPlan.initialCodex }
          : preRunMeta;
      const freshSeed =
        useHubLoadout && preRunMeta.runsAttempted > 0
          ? deriveEmbarkSeed(bootPlan.seed, preRunMeta.runsAttempted)
          : bootPlan.seed;
      const bootIntoBaseCamp =
        options?.stayInBaseCampWhenFresh === true ||
        (useHubLoadout && this.persistRun && preRunMeta.lastRunSummary != null && !runDegraded);
      const initialModePatch = buildBrowserRunModeLoadoutPatch(this.browserRunModes);
      if (useHubLoadout && hubMetaForBoot !== null) {
        const hubLoadout = buildHubRunLoadout(hubMetaForBoot, CONTENT_PACK, {
          maxFloors: bootPlan.maxFloors,
          rollStarterAffixes: true,
          ...initialModePatch,
        });
        this.preRunUnboundStarterIds = hubLoadout.starterParty
          .map((spec) => spec.speciesId)
          .filter((id) => (preRunMeta.codex.entries[id]?.pactedCount ?? 0) === 0);
        if (bootIntoBaseCamp) {
          this.replayRecorder = null;
          this.replayUnavailableReason = 'awaiting_embark';
          this.runState = createRun(freshSeed, hubLoadout);
        } else {
          this.runState = this.startFreshRunWithReplay(freshSeed, hubLoadout);
        }
      } else {
        this.preRunUnboundStarterIds = DEFAULT_STARTER_PARTY.map((spec) => spec.speciesId).filter(
          (id) => (preRunMeta?.codex.entries[id]?.pactedCount ?? 0) === 0,
        );
        const freshLoadout: Loadout = {
          starterParty: DEFAULT_STARTER_PARTY,
          maxFloors: bootPlan.maxFloors,
          content: CONTENT_PACK,
          rollStarterAffixes: true,
          ...initialModePatch,
          ...(bootPlan.initialCodex !== undefined ? { codex: bootPlan.initialCodex } : {}),
          ...(bootPlan.initialUnlockedRelicIds !== undefined
            ? { unlockedRelicIds: bootPlan.initialUnlockedRelicIds }
            : {}),
        };
        if (bootIntoBaseCamp) {
          this.replayRecorder = null;
          this.replayUnavailableReason = 'awaiting_embark';
          this.runState = createRun(freshSeed, freshLoadout);
        } else {
          this.runState = this.startFreshRunWithReplay(freshSeed, freshLoadout);
        }
      }
      this.activeBattleEncounterId = null;

      if (bootIntoBaseCamp) {
        if (this.metaProgress !== null) {
          const healedMeta = normalizeMetaProgressCodexForPack(
            this.metaProgress,
            CONTENT_PACK.species.length,
          );
          if (healedMeta !== this.metaProgress || metaMigratedFromVersion !== undefined) {
            this.metaProgress = healedMeta;
            if (this.persistMeta && !metaDegraded) {
              const metaWrite = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
                content: CONTENT_PACK,
              });
              if (metaWrite.ok) {
                this.noteQuotaReplayReclaimed(metaWrite);
              } else {
                this.metaWriteFailed = true;
                this.syncAggregateSaveWriteFailed();
              }
            }
          }
          this.hasSavedProgress = true;
        }
        this.baseCampOpen = true;
        this.openBaseCampOnCreate = false;
      } else {
        this.baseCampOpen = false;
        this.openBaseCampOnCreate = false;
        if (this.persistRun) {
          const runWrite = saveRunState(this.runState, slotStorage, undefined, {
            preRunBaseline: this.getRunPreRunBaseline(),
          });
          if (runWrite.ok) {
            if (!this.noteQuotaReplayReclaimed(runWrite)) {
              this.syncPersistedReplayForCurrentRun(slotStorage, this.runState);
            }
            this.hasSavedProgress = true;
          } else {
            this.runWriteFailed = true;
            this.syncAggregateSaveWriteFailed();
          }
        }
        const freshMetaMissing = this.metaProgress === null;
        const healedFreshMeta =
          this.metaProgress !== null
            ? normalizeMetaProgressCodexForPack(this.metaProgress, CONTENT_PACK.species.length)
            : null;
        const freshMetaDenominatorHealed =
          this.metaProgress !== null && healedFreshMeta !== this.metaProgress;
        if (
          this.persistMeta &&
          !metaDegraded &&
          (freshMetaMissing || freshMetaDenominatorHealed || metaMigratedFromVersion !== undefined)
        ) {
          if (freshMetaMissing) {
            this.metaProgress = mergeMetaFromRun(null, this.runState, {
              authoritativeTotalSpecies: CONTENT_PACK.species.length,
            });
          } else if (healedFreshMeta !== null) {
            this.metaProgress = healedFreshMeta;
          }
          const metaWrite = saveMetaProgress(this.metaProgress!, slotStorage, undefined, {
            content: CONTENT_PACK,
          });
          if (metaWrite.ok) {
            this.noteQuotaReplayReclaimed(metaWrite);
            this.hasSavedProgress = true;
          } else {
            this.metaWriteFailed = true;
            this.syncAggregateSaveWriteFailed();
          }
        }
      }
    }

    const activeNoticeSlotId: SaveSlotId | undefined =
      !this.isIsolatedBootMode && (this.activeSaveSlotId === 1 || this.activeSaveSlotId === 2)
        ? this.activeSaveSlotId
        : undefined;
    const bootNoticeOptions: BootSaveNoticeOptions | undefined =
      metaMigratedFromVersion !== undefined ||
      metaRecoveredFromBackup ||
      runRecoveredFromBackup ||
      settlementRecovered ||
      activeNoticeSlotId !== undefined
        ? {
            ...(metaMigratedFromVersion !== undefined ? { metaMigratedFromVersion } : {}),
            metaBoundCount: this.metaProgress?.codex.pactedSpeciesCount,
            metaTotalCount: this.metaProgress?.codex.totalSpeciesCount,
            ...(metaRecoveredFromBackup ? { metaRecoveredFromBackup: true } : {}),
            ...(runRecoveredFromBackup ? { runRecoveredFromBackup: true } : {}),
            ...(settlementRecovered ? { settlementRecovered: true } : {}),
            ...(activeNoticeSlotId !== undefined ? { saveSlotId: activeNoticeSlotId } : {}),
          }
        : undefined;

    this.saveNotice = this.saveWriteFailed
      ? {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        }
      : resolveBootSaveNotice(
          bootPlan.notice,
          metaDegraded,
          runDegraded,
          this.runState,
          this.persistRun,
          bootNoticeOptions,
        );

    this.bossCoachDismissed = false;
    this.pactReplacedMemberName = null;
    this.pactConditionBlockedBinding = null;
    this.pactConditionBlockedTargetUid = null;
    this.pactFailedWhisperMode = 'none';
    this.exploreLeadSwapWhisper = null;
    this.lastEncounterInitiatedBy = null;
    this.chasingTrails.clear();
    this.pactedEncounterIds.clear();
    this.selectedTargetIndex = 0;
    this.hasManualTargetSelection = false;
    this.foeTrailHpByUid.clear();
    this.foeTrailToneByUid.clear();
    this.hasActiveFoeTrail = false;
    this.clearBattleOutroState();
    this.playerGlideFrom = null;
    this.playerGlideTo = null;
    this.playerGlideElapsedSec = 0;
    this.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
    this.playerGlideLinear = false;
    this.playerWallBump = null;
    this.shrineBurst = null;
    this.trapBurst = null;
    this.tideSurgeBurst = null;
    this.altarBurst = null;
    this.secretRevealBurst = null;
    this.clearExploreClickTileFeedback();
    this.clearExploreAutoWalkPath(false, true);
    this.clearExploreHoverPreview(false);
    this.encounterGlides.clear();
    this.relicToast = null;
    this.relicToastRemainingSec = 0;
    this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSecretRoomsRef = undefined;
    this.pendingBattleBackdropPrebake = false;
    this.releaseSettlementBackdropCanvas();
    this.invalidateSynergyHudBoundsCache(true);
    lastResolvedBattleRef = null;
    lastResolvedBattleUnits = null;
    this.clearTransientFloorAndBattleRefs();
    if (this.railSpriteCache != null) {
      for (const badgeCanvas of this.railSpriteCache.values()) {
        badgeCanvas.width = 0;
        badgeCanvas.height = 0;
      }
      this.railSpriteCache.clear();
    }
    this.prewarmedFloorTag = '';
    this.codexModal?.close();
    this.vfx.clear();
    this.audio.stopAllSfx?.();
    this.bossStageDirector?.reset();
    this.clearPendingBossCeremonies();
    this.battleEntrance.reset();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.battleEntranceExploreVm = null;
    this.battleEntranceExploreDungeonView = null;
    this.battleEntranceExploreSprites = [];
    this.lastSyncedBattleHudAlpha = 1;
    this.pendingBattleStartFeedback = null;
    this.clearHeldMovement(true);
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    this.hud?.clearSkillInspect?.();
    this.refreshViewModel();
    this.prewarmFloorAssets();
    this.syncAmbience();
    if (this.sceneCreated && !this.cleanedUp) {
      this.stageDirty = false;
      this.frameAccumSec = 0;
      this.redrawStage();
    }
  }

  private syncAggregateSaveWriteFailed(): boolean {
    this.saveWriteFailed =
      this.runWriteFailed === true ||
      this.metaWriteFailed === true ||
      this.settlementCleanupBlocked === true;
    return this.saveWriteFailed;
  }

  private applyTransactionalSettlementCleanupOutcome(committed: {
    readonly metaWrite: { readonly ok: boolean };
    readonly runCleared?: boolean;
    readonly txnCleared?: boolean;
  }): boolean {
    if (!committed.metaWrite.ok) {
      return false;
    }
    if (committed.runCleared === false || committed.txnCleared === false) {
      this.runWriteFailed = true;
      this.settlementCleanupBlocked = true;
      return false;
    }
    this.runWriteFailed = false;
    if (this.persistRun === true && this.isPreview !== true && this.isIsolatedBootMode !== true) {
      this.lastSyncedReplayRef = null;
      clearRunReplayLog(this.resolveActiveSlotStorage());
    }
    return true;
  }

  private syncAutosaveDirtyFlag(): void {
    if (this.autosaveController != null) {
      this.runSaveDirty = this.autosaveController.getSnapshot().dirty;
    }
  }

  private handleControllerRunWriteOutcome(ok: boolean, trigger: AutosaveFlushTrigger): void {
    if (
      this.inPersistStep === true ||
      trigger === 'manual' ||
      trigger === 'lifecycle_pagehide' ||
      trigger === 'lifecycle_visibility_hidden' ||
      trigger === 'lifecycle_beforeunload' ||
      trigger === 'lifecycle_dispose'
    ) {
      if (ok) {
        this.hasSavedProgress = true;
      }
      return;
    }
    if (ok) {
      const wasFailed = this.saveWriteFailed;
      this.hasSavedProgress = true;
      this.runWriteFailed = false;
      const stillFailed = this.syncAggregateSaveWriteFailed();
      if (wasFailed && !stillFailed) {
        this.saveNotice = null;
        this.refreshViewModel();
      }
    } else {
      this.runWriteFailed = true;
      this.syncAggregateSaveWriteFailed();
      this.saveNotice = {
        tone: 'warn',
        text: SAVE_WRITE_FAILED_NOTICE_TEXT,
      };
      this.refreshViewModel();
    }
  }

  private getAutosaveController(): AutosaveController {
    if (this.autosaveController == null) {
      this.autosaveController = createAutosaveController({
        config: EXPLORE_AUTOSAVE_POLICY,
        now: () => Date.now(),
        scheduleTimer: (fn, delayMs) =>
          setTimeout(() => {
            fn();
            this.syncAutosaveDirtyFlag();
          }, delayMs),
        clearTimer: (handle) => {
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        },
        isContinuousMovementActive: () =>
          (Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0) ||
          this.hasActiveExploreAutoWalk(),
        canPersistRun: () =>
          this.isPreview !== true &&
          this.cleanedUp !== true &&
          this.persistRun === true &&
          this.runState != null &&
          !this.isBaseCampBlocking() &&
          this.openBaseCampOnCreate !== true,
        persistRun: (state, trigger) => {
          const slotStorage = this.resolveActiveSlotStorage();
          const write = saveRunState(state, slotStorage, undefined, {
            preRunBaseline: this.getRunPreRunBaseline(),
          });
          this.lastAutosaveRunReclaimedReplay =
            write.ok && write.reclaimedReplayOnQuota === true;
          if (write.ok) {
            this.invalidateBaseCampSaveSlotsCache();
            if (!this.noteQuotaReplayReclaimed(write)) {
              this.syncPersistedReplayForCurrentRun(slotStorage, state);
            }
          }
          this.handleControllerRunWriteOutcome(write.ok, trigger);
          return write.ok;
        },
        clearTerminalRun: (_state, trigger) => {
          // Never pre-clear `RUN_STORAGE_KEY` while a fresh terminal WAL commit is about to
          // execute or while a prior failed terminal WAL commit is still pending retry.
          if (
            this.persistMeta === true &&
            (this.deferTerminalRunClearToWal === true ||
              this.pendingTerminalSettlementBaseline != null)
          ) {
            return true;
          }
          const cleared = this.tryClearRunSave();
          if (!cleared) {
            this.handleControllerRunWriteOutcome(false, trigger);
          }
          return cleared;
        },
      });
    }
    return this.autosaveController;
  }

  private notifyAutosaveMovementStopped(): void {
    if (this.autosaveController == null) {
      return;
    }
    if (
      this.persistRun !== true ||
      this.cleanedUp === true ||
      this.runState == null ||
      this.runState.phase !== 'explore'
    ) {
      return;
    }
    this.autosaveController.notifyMovementStopped(this.runState);
    this.syncAutosaveDirtyFlag();
  }

  private cancelPendingRunSave(): void {
    if (this.pendingRunSaveTimer !== null) {
      clearTimeout(this.pendingRunSaveTimer);
      this.pendingRunSaveTimer = null;
    }
    this.autosaveController?.cancelPending();
  }

  private scheduleDebouncedRunSave(): void {
    this.runSaveDirty = true;
    // Legacy compatibility debounce wrapper for direct test invocations; normal step flow
    // routes through `this.getAutosaveController().handleStep(...)` with 12-step / 2.5s backstops.
    this.cancelPendingRunSave();
    this.pendingRunSaveTimer = setTimeout(() => {
      this.pendingRunSaveTimer = null;
      if (
        !this.runSaveDirty ||
        this.cleanedUp ||
        this.runState === null ||
        !this.persistRun ||
        this.isBaseCampBlocking() ||
        this.openBaseCampOnCreate === true
      ) {
        if (this.isBaseCampBlocking() || this.openBaseCampOnCreate === true) {
          this.runSaveDirty = false;
        }
        return;
      }
      if (
        ((Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0) ||
          this.hasActiveExploreAutoWalk()) &&
        this.runState.phase === 'explore'
      ) {
        return;
      }
      this.runSaveDirty = false;
      const state = this.runState;
      const isTerminal = state.phase === 'victory' || state.phase === 'gameover';
      if (isTerminal) {
        if (this.persistMeta === true && this.pendingTerminalSettlementBaseline != null) {
          return;
        }
        if (!this.tryClearRunSave()) {
          this.runWriteFailed = true;
          this.syncAggregateSaveWriteFailed();
          this.saveNotice = {
            tone: 'warn',
            text: SAVE_WRITE_FAILED_NOTICE_TEXT,
          };
          this.refreshViewModel();
        } else {
          const wasFailed = this.saveWriteFailed;
          this.runWriteFailed = false;
          const stillFailed = this.syncAggregateSaveWriteFailed();
          if (wasFailed && !stillFailed) {
            this.saveNotice = null;
            this.refreshViewModel();
          }
        }
        return;
      }
      const slotStorage = this.resolveActiveSlotStorage();
      const write = saveRunState(state, slotStorage, undefined, {
        preRunBaseline: this.getRunPreRunBaseline(),
      });
      if (write.ok) {
        this.invalidateBaseCampSaveSlotsCache();
        if (!this.noteQuotaReplayReclaimed(write)) {
          this.syncPersistedReplayForCurrentRun(slotStorage, state);
        }
        const wasFailed = this.saveWriteFailed;
        this.hasSavedProgress = true;
        this.runWriteFailed = false;
        const stillFailed = this.syncAggregateSaveWriteFailed();
        if (wasFailed && !stillFailed) {
          this.saveNotice = null;
          this.refreshViewModel();
        }
      } else {
        this.runSaveDirty = true;
        this.runWriteFailed = true;
        this.syncAggregateSaveWriteFailed();
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
        this.refreshViewModel();
      }
    }, DEFAULT_AUTOSAVE_POLICY.debounceMs);
  }

  private flushSaveSilently(lifecycleEvent: AutosaveLifecycleEvent = 'pagehide'): void {
    this.cancelPendingRunSave();
    if (this.cleanedUp === true) {
      return;
    }
    const hadDirtyAutosave = this.autosaveController?.getSnapshot().dirty === true;
    const hadLegacyDirty = this.runSaveDirty === true && !hadDirtyAutosave;
    if (this.isPreview || this.runState === null || (!this.persistRun && !this.persistMeta)) {
      this.runSaveDirty = false;
      return;
    }
    const slotStorage = this.resolveActiveSlotStorage();
    const state = this.runState;
    const isTerminal = state.phase === 'victory' || state.phase === 'gameover';
    const wasFailed = this.saveWriteFailed;
    if (this.isBaseCampBlocking() || this.openBaseCampOnCreate) {
      this.runSaveDirty = false;
      let mutatedStorage = false;
      if (isTerminal && this.persistMeta && this.pendingTerminalSettlementBaseline !== null) {
        mutatedStorage = true;
        const committed = commitSettledRunToStorage(
          this.pendingTerminalSettlementBaseline,
          state,
          CONTENT_PACK,
          slotStorage,
          undefined,
          { useTransactionLog: this.persistRun, clearRun: this.persistRun },
        );
        this.metaProgress = committed.meta;
        if (committed.metaWrite.ok) {
          this.invalidateBaseCampSaveSlotsCache();
          this.noteQuotaReplayReclaimed(committed.metaWrite);
          this.pendingTerminalSettlementBaseline = null;
          this.metaWriteFailed = false;
          this.applyTransactionalSettlementCleanupOutcome(committed);
          this.hasSavedProgress = true;
        } else {
          this.metaWriteFailed = true;
        }
      } else if (this.persistMeta && this.metaProgress !== null && this.metaWriteFailed === true) {
        mutatedStorage = true;
        const metaWrite = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
          content: CONTENT_PACK,
        });
        if (metaWrite.ok) {
          this.noteQuotaReplayReclaimed(metaWrite);
          this.metaWriteFailed = false;
          this.hasSavedProgress = true;
        } else {
          this.metaWriteFailed = true;
        }
      }
      if (mutatedStorage) {
        this.invalidateBaseCampSaveSlotsCache();
      }
      const stillFailed = this.syncAggregateSaveWriteFailed();
      if (wasFailed && !stillFailed) {
        this.saveNotice = null;
        if (!this.cleanedUp) {
          this.refreshViewModel();
        }
      }
      return;
    }
    if (isTerminal && this.persistMeta) {
      // Never pre-clear `RUN_STORAGE_KEY` before terminal meta commits: retry pending WAL
      // settlement atomically so pagehide/visibilitychange/beforeunload cannot reopen the pre-clear window.
      if (hadDirtyAutosave && this.autosaveController != null) {
        const prevDefer = this.deferTerminalRunClearToWal;
        this.deferTerminalRunClearToWal = true;
        try {
          this.autosaveController.handleLifecycleEvent(lifecycleEvent, state);
        } finally {
          this.deferTerminalRunClearToWal = prevDefer;
          this.syncAutosaveDirtyFlag();
        }
      } else {
        this.runSaveDirty = false;
      }
      if (this.pendingTerminalSettlementBaseline !== null) {
        const committed = commitSettledRunToStorage(
          this.pendingTerminalSettlementBaseline,
          state,
          CONTENT_PACK,
          slotStorage,
          undefined,
          { useTransactionLog: this.persistRun, clearRun: this.persistRun },
        );
        this.metaProgress = committed.meta;
        if (committed.metaWrite.ok) {
          this.invalidateBaseCampSaveSlotsCache();
          this.noteQuotaReplayReclaimed(committed.metaWrite);
          this.pendingTerminalSettlementBaseline = null;
          this.metaWriteFailed = false;
          this.applyTransactionalSettlementCleanupOutcome(committed);
          this.hasSavedProgress = true;
        } else {
          this.metaWriteFailed = true;
        }
      } else if (this.metaProgress !== null && this.metaWriteFailed === true) {
        const metaWrite = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
          content: CONTENT_PACK,
        });
        if (metaWrite.ok) {
          this.noteQuotaReplayReclaimed(metaWrite);
          this.metaWriteFailed = false;
          this.hasSavedProgress = true;
        } else {
          this.metaWriteFailed = true;
        }
      }
      const stillFailed = this.syncAggregateSaveWriteFailed();
      this.invalidateBaseCampSaveSlotsCache();
      if (wasFailed && !stillFailed) {
        this.saveNotice = null;
        if (!this.cleanedUp) {
          this.refreshViewModel();
        }
      }
      return;
    }
    if (this.persistRun) {
      if (hadDirtyAutosave && this.autosaveController != null) {
        const flushedOk = this.autosaveController.handleLifecycleEvent(lifecycleEvent, state);
        this.syncAutosaveDirtyFlag();
        this.runWriteFailed = !flushedOk;
        if (flushedOk && !isTerminal) {
          this.hasSavedProgress = true;
        }
      } else if (isTerminal) {
        this.runSaveDirty = false;
        if (hadLegacyDirty || this.runWriteFailed === true) {
          this.runWriteFailed = !this.tryClearRunSave();
        }
      } else if (hadLegacyDirty || this.runWriteFailed === true) {
        const write = saveRunState(state, slotStorage, undefined, {
          preRunBaseline: this.getRunPreRunBaseline(),
        });
        if (write.ok) {
          if (!this.noteQuotaReplayReclaimed(write)) {
            this.syncPersistedReplayForCurrentRun(slotStorage, state);
          }
          this.hasSavedProgress = true;
          this.runSaveDirty = false;
          this.runWriteFailed = false;
        } else {
          this.runWriteFailed = true;
        }
      } else {
        this.runSaveDirty = false;
      }
    } else {
      this.runSaveDirty = false;
    }
    if (this.persistMeta) {
      const shouldFlushMeta =
        this.metaWriteFailed === true ||
        this.metaProgress === null ||
        hasCodexChanged(this.metaProgress.codex, state.codex) ||
        hasNewRelics(this.metaProgress, state) ||
        Math.max(state.floor, state.stats.maxFloorReached) > this.metaProgress.bestFloor;
      if (shouldFlushMeta) {
        this.metaProgress = mergeMetaFromRun(this.metaProgress, state, {
          authoritativeTotalSpecies: CONTENT_PACK.species.length,
        });
        const metaWrite = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
          content: CONTENT_PACK,
        });
        if (metaWrite.ok) {
          this.noteQuotaReplayReclaimed(metaWrite);
          this.hasSavedProgress = true;
          this.metaWriteFailed = false;
        } else {
          this.metaWriteFailed = true;
        }
      }
    }
    const stillFailed = this.syncAggregateSaveWriteFailed();
    this.invalidateBaseCampSaveSlotsCache();
    if (wasFailed && !stillFailed) {
      this.saveNotice = null;
      if (!this.cleanedUp) {
        this.refreshViewModel();
      }
    }
  }

  private tryClearRunSave(): boolean {
    const storage = this.resolveActiveSlotStorage();
    const cleared = clearRunSaveWithStatus(storage);
    if (cleared) {
      this.invalidateBaseCampSaveSlotsCache();
    }
    if (cleared && this.isPreview !== true && this.isIsolatedBootMode !== true) {
      this.lastSyncedReplayRef = null;
      clearRunReplayLog(storage);
    }
    return cleared;
  }

  private flushSaveManually(): void {
    if (this.isPreview || this.runState === null) {
      return;
    }
    if (!this.persistRun && !this.persistMeta) {
      if (this.crossTabConflictDetected) {
        this.saveNotice = withSlotNoticePrefix(
          {
            tone: 'warn',
            text: '▲ 检测到其他标签页已修改当前存档：本页已暂停覆写以防丢失新进度，请刷新页面或切换档位同步',
          },
          !this.isIsolatedBootMode ? this.activeSaveSlotId : undefined,
        );
      } else if (this.metaProtected || this.runProtected) {
        this.saveNotice = withSlotNoticePrefix(
          {
            tone: 'warn',
            text: this.metaProtected
              ? '▲ 原兽谱与局内原槽已保护 · 临时记录无法覆写本地存档'
              : '▲ 无法读取兽谱（局内原槽已保护）· 临时记录无法覆写',
          },
          !this.isIsolatedBootMode ? this.activeSaveSlotId : undefined,
        );
      } else {
        this.saveNotice = {
          tone: 'saved',
          text: '隔离试玩模式（?seed=/?fresh=1，不写本地存档）',
        };
      }
      this.invalidateBaseCampSaveSlotsCache();
      this.refreshViewModel();
      return;
    }
    const slotStorage = this.resolveActiveSlotStorage();
    if (this.isBaseCampBlocking() || this.openBaseCampOnCreate) {
      const baseCampState = this.runState;
      const baseCampTerminal =
        baseCampState.phase === 'victory' || baseCampState.phase === 'gameover';
      let baseCampReclaimedReplay = false;
      if (
        baseCampTerminal &&
        this.persistMeta &&
        this.pendingTerminalSettlementBaseline !== null
      ) {
        const committed = commitSettledRunToStorage(
          this.pendingTerminalSettlementBaseline,
          baseCampState,
          CONTENT_PACK,
          slotStorage,
          undefined,
          { useTransactionLog: this.persistRun, clearRun: this.persistRun },
        );
        this.metaProgress = committed.meta;
        if (committed.metaWrite.ok) {
          this.invalidateBaseCampSaveSlotsCache();
          baseCampReclaimedReplay = this.noteQuotaReplayReclaimed(committed.metaWrite);
          this.pendingTerminalSettlementBaseline = null;
          this.metaWriteFailed = false;
          this.applyTransactionalSettlementCleanupOutcome(committed);
          this.hasSavedProgress = true;
        } else {
          this.metaWriteFailed = true;
        }
        const stillFailed = this.syncAggregateSaveWriteFailed();
        this.saveNotice = stillFailed
          ? { tone: 'warn', text: SAVE_WRITE_FAILED_NOTICE_TEXT }
          : baseCampReclaimedReplay
            ? withSlotNoticePrefix(
                { tone: 'saved', text: '✓ 进度已保存（空间紧张，已释放回放缓存保主档）' },
                !this.isIsolatedBootMode ? this.activeSaveSlotId : undefined,
              )
            : null;
      } else if (this.persistMeta && this.metaProgress !== null) {
        const write = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
          content: CONTENT_PACK,
        });
        if (write.ok) {
          baseCampReclaimedReplay = this.noteQuotaReplayReclaimed(write);
          this.hasSavedProgress = true;
          this.metaWriteFailed = false;
        } else {
          this.metaWriteFailed = true;
        }
        const stillFailed = this.syncAggregateSaveWriteFailed();
        if (!write.ok) {
          this.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_NOTICE_TEXT };
        } else if (!stillFailed) {
          this.saveNotice = baseCampReclaimedReplay
            ? withSlotNoticePrefix(
                { tone: 'saved', text: '✓ 进度已保存（空间紧张，已释放回放缓存保主档）' },
                !this.isIsolatedBootMode ? this.activeSaveSlotId : undefined,
              )
            : null;
        }
      }
      this.invalidateBaseCampSaveSlotsCache();
      this.refreshViewModel();
      return;
    }

    this.cancelPendingRunSave();
    const state = this.runState;
    const isTerminal = state.phase === 'victory' || state.phase === 'gameover';
    let runAttempted = false;
    let runOk = true;
    let metaAttempted = false;
    let metaOk = true;
    let reclaimedReplayOnQuota = false;

    if (isTerminal && this.persistMeta) {
      if (this.autosaveController != null && this.autosaveController.getSnapshot().dirty) {
        const prevDefer = this.deferTerminalRunClearToWal;
        this.deferTerminalRunClearToWal = true;
        try {
          this.lastAutosaveRunReclaimedReplay = false;
          this.autosaveController.flushManual(state);
          if (this.lastAutosaveRunReclaimedReplay) {
            reclaimedReplayOnQuota = true;
          }
        } finally {
          this.deferTerminalRunClearToWal = prevDefer;
          this.syncAutosaveDirtyFlag();
        }
      } else {
        this.runSaveDirty = false;
      }
      if (this.pendingTerminalSettlementBaseline !== null) {
        metaAttempted = true;
        const committed = commitSettledRunToStorage(
          this.pendingTerminalSettlementBaseline,
          state,
          CONTENT_PACK,
          slotStorage,
          undefined,
          { useTransactionLog: this.persistRun, clearRun: this.persistRun },
        );
        this.metaProgress = committed.meta;
        metaOk = committed.metaWrite.ok;
        if (metaOk) {
          if (this.noteQuotaReplayReclaimed(committed.metaWrite)) {
            reclaimedReplayOnQuota = true;
          }
          this.pendingTerminalSettlementBaseline = null;
          this.metaWriteFailed = false;
          runOk = this.applyTransactionalSettlementCleanupOutcome(committed);
        } else {
          this.metaWriteFailed = true;
        }
      } else if (this.metaProgress !== null) {
        metaAttempted = true;
        const metaWrite = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
          content: CONTENT_PACK,
        });
        metaOk = metaWrite.ok;
        if (metaOk && this.noteQuotaReplayReclaimed(metaWrite)) {
          reclaimedReplayOnQuota = true;
        }
        this.metaWriteFailed = !metaOk;
        if (metaOk && this.persistRun) {
          runOk = this.tryClearRunSave();
          this.runWriteFailed = !runOk;
        }
      } else if (this.persistRun) {
        runOk = this.tryClearRunSave();
        this.runWriteFailed = !runOk;
      }
    } else {
      if (this.persistRun) {
        const controller = this.getAutosaveController();
        const prevInPersistStep = this.inPersistStep;
        this.inPersistStep = true;
        try {
          if (!isTerminal) {
            runAttempted = true;
          }
          this.lastAutosaveRunReclaimedReplay = false;
          runOk = controller.flushManual(state);
          if (runOk && this.lastAutosaveRunReclaimedReplay) {
            reclaimedReplayOnQuota = true;
          }
          this.runWriteFailed = !runOk;
        } finally {
          this.inPersistStep = prevInPersistStep;
          this.syncAutosaveDirtyFlag();
        }
      } else {
        this.runSaveDirty = false;
      }
      if (this.persistMeta) {
        metaAttempted = true;
        this.metaProgress = mergeMetaFromRun(this.metaProgress, state, {
          authoritativeTotalSpecies: CONTENT_PACK.species.length,
        });
        const metaWrite = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
          content: CONTENT_PACK,
        });
        metaOk = metaWrite.ok;
        if (metaOk && this.noteQuotaReplayReclaimed(metaWrite)) {
          reclaimedReplayOnQuota = true;
        }
        this.metaWriteFailed = !metaOk;
      }
    }

    const anyWriteAttempted = runAttempted || metaAttempted;
    const stillFailed = this.syncAggregateSaveWriteFailed();
    const allWritesOk = runOk && metaOk && !stillFailed;
    const appendReclaimNotice = (notice: SaveNoticeView): SaveNoticeView => {
      if (!reclaimedReplayOnQuota) {
        return notice;
      }
      const text = notice.text.endsWith('）')
        ? `${notice.text.slice(0, -1)} · 空间紧张已释放回放缓存保主档）`
        : `${notice.text}（空间紧张，已释放回放缓存保主档）`;
      return { tone: notice.tone, text };
    };

    if (anyWriteAttempted && allWritesOk) {
      this.hasSavedProgress = true;
      this.saveWriteFailed = false;
      const boundCount = state.codex.pactedSpeciesCount;
      const totalCount = state.codex.totalSpeciesCount;
      const activeNoticeSlotId: SaveSlotId | undefined = !this.isIsolatedBootMode
        ? this.activeSaveSlotId
        : undefined;
      const rawNotice: SaveNoticeView = this.metaProtected
        ? {
            tone: 'warn',
            text: `✓ 局内已保存 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步（原兽谱槽已保护）`,
          }
        : !this.persistMeta
          ? {
              tone: 'saved',
              text: `✓ 仅存局内 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步（兽谱未覆写）`,
            }
          : {
              tone: 'saved',
              text: `✓ 进度已保存 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步 · 兽谱 ${boundCount}/${totalCount}`,
            };
      this.saveNotice = withSlotNoticePrefix(
        appendReclaimNotice(rawNotice),
        activeNoticeSlotId,
      );
      this.audio.playCue('ui-click', { variant: 'confirm' });
    } else if (
      !anyWriteAttempted &&
      isTerminal &&
      runOk &&
      !stillFailed &&
      (this.metaProtected || !this.persistMeta || (this.persistRun && this.metaProgress === null))
    ) {
      this.saveWriteFailed = false;
      const activeNoticeSlotId: SaveSlotId | undefined = !this.isIsolatedBootMode
        ? this.activeSaveSlotId
        : undefined;
      const rawNotice: SaveNoticeView = this.metaProtected
        ? {
            tone: 'warn',
            text: '本局已结算（原兽谱槽已保护）',
          }
        : !this.persistMeta
          ? {
              tone: 'saved',
              text: '本局已结算（局内存档已清理，兽谱未覆写）',
            }
          : {
              tone: 'saved',
              text: '本局已结算（局内存档已清理）',
            };
      this.saveNotice = withSlotNoticePrefix(
        appendReclaimNotice(rawNotice),
        activeNoticeSlotId,
      );
    } else {
      this.saveWriteFailed = true;
      this.saveNotice = {
        tone: 'warn',
        text: SAVE_WRITE_FAILED_NOTICE_TEXT,
      };
    }
    this.invalidateBaseCampSaveSlotsCache();
    this.refreshViewModel();
  }

  private buildHudStateKey(effectiveMotionMode: MotionMode): string {
    return `${this.isPreview ? 1 : 0}|${this.battleOutroRemainingSec > 0 ? 1 : 0}|${effectiveMotionMode}|${this.reducedStimulus ? 1 : 0}|${this.osReducedMotion ? 1 : 0}`;
  }

  private syncHudPresentation(): void {
    const effectiveMotionMode = resolveEffectiveMotionMode(
      this.storedMotionChoice,
      this.osReducedMotion,
    );
    const entSnap = this.battleEntrance.getSnapshot();
    const hudVm =
      entSnap.active && entSnap.renderScene === 'explore' && this.battleEntranceExploreVm !== null
        ? this.battleEntranceExploreVm
        : this.currentVm;
    const battleHudAlpha = entSnap.active ? entSnap.hudAlpha : 1;
    this.lastSyncedBattleHudAlpha = battleHudAlpha;
    this.lastSyncedHudVm = hudVm;
    this.lastSyncedHudStateKey = this.buildHudStateKey(effectiveMotionMode);
    this.hud?.update(hudVm, {
      isPreview: this.isPreview,
      inBattleOutro: this.battleOutroRemainingSec > 0,
      motionMode: effectiveMotionMode,
      reducedStimulus: this.reducedStimulus,
      osReducedMotion: this.osReducedMotion,
      battleHudAlpha,
    });
    const clearCachedOnExit = hudVm.phase !== 'battle' && this.cachedSynergyHudInBattle;
    this.markSynergyHudBoundsDirtyIfLayoutChanged(hudVm, battleHudAlpha, clearCachedOnExit);
  }

  private flushPendingBattleStartFeedback(): void {
    const pending = this.pendingBattleStartFeedback;
    if (pending === null) {
      return;
    }
    this.pendingBattleStartFeedback = null;
    if (this.currentVm.phase !== 'battle' || this.currentVm.battle === null) {
      return;
    }
    this.triggerFeedbackForStep(pending.state, pending.vm, pending.prevBattleView, true);
    this.stageDirty = true;
  }

  private skipBattleEntrance(): void {
    if (!this.battleEntrance.skip()) {
      return;
    }
    this.battleEntranceExploreVm = null;
    this.battleEntranceExploreDungeonView = null;
    this.battleEntranceExploreSprites = [];
    this.vfx.skipBossIntro();
    this.syncHudPresentation();
    this.flushPendingBattleStartFeedback();
    this.stageDirty = true;
    this.frameAccumSec = 0;
    this.redrawStage();
  }

  private refreshViewModel(): void {
    this.currentVm = this.readSnapshot();
    if (this.currentVm.phase !== 'battle') {
      this.pactConditionBlockedBinding = null;
      this.pactConditionBlockedTargetUid = null;
      this.pactFailedWhisperMode = 'none';
    }
    const nextFloorTheme =
      this.runState?.floorThemeMode === true ? this.runState.floorTheme : undefined;
    const nextSecretRooms =
      this.runState?.secretRoomMode === true ? this.runState.dungeon?.secretRooms : undefined;
    if (
      this.currentVm.dungeon !== this.lastDungeonSource ||
      nextFloorTheme !== this.lastFloorThemeSource ||
      nextSecretRooms !== this.lastSecretRoomsSource
    ) {
      this.lastDungeonSource = this.currentVm.dungeon;
      this.lastFloorThemeSource = nextFloorTheme;
      this.lastSecretRoomsSource = nextSecretRooms;
      this.stageDungeonView = buildStageDungeonView(
        this.currentVm.dungeon,
        nextFloorTheme,
        nextSecretRooms,
      );
      this.clearExploreHoverPreview();
    }
    if (this.pendingBattleBackdropPrebake) {
      this.pendingBattleBackdropPrebake = false;
      if (this.battleBackdropCanvas !== null) {
        this.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      }
    }
    this.syncHudPresentation();
    this.syncBattleTurnCadenceStateValidity();
    if (this.currentVm.phase !== 'battle' || this.isAnyModalOrPendingChoiceOpen()) {
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
    }
    if (!this.canInteractWithExploreStage()) {
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
    }
    const nextShrineOffer = this.currentVm.shrineOffer ?? null;
    if (nextShrineOffer !== null) {
      this.clearHeldMovement();
    }
    this.shrineOfferModal?.update(nextShrineOffer);
    const nextSanctuaryPrompt = this.currentVm.sanctuaryPrompt ?? null;
    if (nextSanctuaryPrompt !== null) {
      this.clearHeldMovement();
    }
    this.sanctuaryModal?.update(nextSanctuaryPrompt);
    const nextPendingVault = this.currentVm.pendingVault ?? null;
    if (nextPendingVault !== null) {
      this.clearHeldMovement();
    }
    this.vaultOfferModal?.update(nextPendingVault);
    const nextAltarOffer = this.currentVm.altarOffer ?? null;
    if (nextAltarOffer !== null || this.hasPendingAltarOffer()) {
      this.clearHeldMovement();
    }
    this.altarOfferModal?.update(nextAltarOffer);
    const nextEliteTrialOffer = this.currentVm.eliteTrialOffer ?? null;
    if (nextEliteTrialOffer !== null || this.hasPendingEliteTrialOffer()) {
      this.clearHeldMovement();
    }
    this.suppressSyncEliteTrialForceDirty = true;
    try {
      this.syncEliteTrialOverlay();
    } finally {
      this.suppressSyncEliteTrialForceDirty = false;
    }
    if (this.baseCampOpen) {
      this.settlementOverlay?.update(null, this.currentVm.codex, this.isPreview, {
        reducedMotion: this.reducedMotion,
      });
      this.baseCampOverlay?.update(this.buildCurrentBaseCampView(), {
        isPreview: this.isPreview,
        reducedMotion: this.reducedMotion,
      });
    } else {
      this.baseCampOverlay?.update(null);
      const unlockNoticeTitles = this.isPreview
        ? undefined
        : (this.metaProgress?.lastRunUnlocks ?? []).map((u) => u.title);
      const replayStatus = this.getCurrentRunReplayStatus();
      const settlementSaveState: SettlementSaveState | undefined = this.isPreview
        ? undefined
        : this.isIsolatedBootMode
          ? 'isolated'
          : this.pendingTerminalSettlementBaseline !== null ||
              this.saveWriteFailed ||
              this.settlementCleanupBlocked ||
              this.settlementMetaBlocked
            ? 'write_failed'
            : this.crossTabConflictDetected || this.metaProtected || !this.persistMeta
              ? 'meta_protected'
              : 'saved';
      this.settlementOverlay?.update(
        this.currentVm.settlement,
        this.currentVm.codex,
        this.isPreview,
        {
          reducedMotion: this.reducedMotion,
          canExportReplay: replayStatus.available,
          replayFrameCount: replayStatus.frameCount,
          ...(!this.isPreview && !this.isIsolatedBootMode
            ? { activeSaveSlotId: this.activeSaveSlotId }
            : {}),
          ...(settlementSaveState !== undefined ? { settlementSaveState } : {}),
          ...(unlockNoticeTitles !== undefined ? { unlockNoticeTitles } : {}),
        },
      );
    }
    if (this.codexModal?.isOpen()) {
      this.codexModal.update(this.currentVm.codex);
    }
    if (this.chronicleModal?.isOpen()) {
      const replayStatus = this.getCurrentRunReplayStatus();
      this.chronicleModal.update(this.getChronicleSummaryForModal(), {
        isPreview: this.isPreview,
        speciesNameById: SPECIES_NAME_BY_ID,
        canExportReplay: replayStatus.available,
        replayFrameCount: replayStatus.frameCount,
        replayUnavailableReason: replayStatus.reason,
        canStartSeedRun: this.canStartSeedRunFromChronicle(),
        canCopySaveDiagnostic: !this.isPreview && !this.isIsolatedBootMode,
        ...this.getChronicleSlotUsageOptions(),
      });
    }
    this.syncBattleStageHoverValidity();
    this.stageDirty = true;
  }

  private getAnimTimeSec(): number {
    return this.reducedMotion || this.reducedStimulus ? 0 : this.elapsedSec;
  }

  private unlockAudioIfNeeded(): void {
    if (this.audio.isUnlocked()) {
      return;
    }
    if (this.audio.unlock()) {
      this.syncAmbience();
    }
  }

  private syncAmbience(): void {
    if (!this.audio.isUnlocked()) {
      return;
    }
    const isBossContext =
      this.runState?.dungeon.isBossFloor === true || this.currentVm.battle?.isBoss === true;
    this.audio.startAmbience(isBossContext ? 'boss' : 'normal');
  }

  private ensureBaseCampMeta(): MetaProgress {
    if (this.metaProgress !== null) {
      const normalized = normalizeMetaProgressCodexForPack(
        this.metaProgress,
        CONTENT_PACK.species.length,
      );
      if (normalized !== this.metaProgress) {
        this.metaProgress = normalized;
      }
      return this.metaProgress;
    }
    const base = createDefaultMetaProgress(CONTENT_PACK);
    if (this.runState !== null) {
      this.metaProgress = mergeMetaFromRun(base, this.runState, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      return this.metaProgress;
    }
    this.metaProgress = base;
    return base;
  }

  private persistHubMetaIfAllowed(nextMeta: MetaProgress): void {
    this.metaProgress = nextMeta;
    if (!this.crossTabConflictDetected) {
      this.baseCampSaveSlotNotice = null;
    }
    this.invalidateBaseCampSaveSlotsCache();
    if (this.persistMeta && !this.isPreview) {
      const wasFailed = this.saveWriteFailed;
      const write = saveMetaProgress(nextMeta, this.resolveActiveSlotStorage(), undefined, {
        content: CONTENT_PACK,
      });
      if (write.ok) {
        this.noteQuotaReplayReclaimed(write);
        this.hasSavedProgress = true;
        this.metaWriteFailed = false;
        if (this.pendingTerminalSettlementBaseline != null) {
          this.pendingTerminalSettlementBaseline = null;
          if (
            this.persistRun === true &&
            this.runState != null &&
            (this.runState.phase === 'victory' || this.runState.phase === 'gameover')
          ) {
            const runCleared = this.tryClearRunSave();
            const txnCleared = clearSettlementTxnWithStatus(this.resolveActiveSlotStorage());
            this.runWriteFailed = !(runCleared && txnCleared);
          }
        }
      } else {
        this.metaWriteFailed = true;
      }
      const stillFailed = this.syncAggregateSaveWriteFailed();
      if (!write.ok || stillFailed) {
        if (!write.ok || this.runWriteFailed) {
          this.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_NOTICE_TEXT };
        }
      } else if (wasFailed) {
        this.saveNotice = null;
      }
    }
  }

  private buildCurrentBaseCampView(): BaseCampView {
    if (this.isPreview) {
      const previewView = createPreviewBaseCampView();
      const existingChronicle = (
        previewView as BaseCampView & { readonly chronicle?: MetaChronicleSummary }
      ).chronicle;
      return (
        existingChronicle !== undefined
          ? previewView
          : {
              ...previewView,
              chronicle: buildChronicleSummaryForMeta(null),
            }
      ) as BaseCampView;
    }
    const meta = this.ensureBaseCampMeta();
    const liveView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta,
      ...(this.lastRunPrevCodexCount !== null
        ? { previousCodexBoundCount: this.lastRunPrevCodexCount }
        : {}),
      ...(this.lastRunRelicsCollected !== null
        ? { relicsCollected: this.lastRunRelicsCollected }
        : {}),
    });
    const existingChronicle = (
      liveView as BaseCampView & { readonly chronicle?: MetaChronicleSummary }
    ).chronicle;
    const rawStorage = !this.isIsolatedBootMode ? resolveDefaultStorage() : null;
    if (rawStorage !== null && this.cachedBaseCampSaveSlots === null && this.cachedBaseCampStorageUsage === null) {
      const snapshot = inspectSaveSlotsWithUsage(rawStorage, { content: CONTENT_PACK });
      this.cachedBaseCampSaveSlots = snapshot.slots;
      this.cachedBaseCampStorageUsage = snapshot.usage;
    } else {
      if (rawStorage !== null && this.cachedBaseCampSaveSlots === null) {
        this.cachedBaseCampSaveSlots = listSaveSlots(rawStorage, { content: CONTENT_PACK });
      }
      if (rawStorage !== null && this.cachedBaseCampStorageUsage === null) {
        this.cachedBaseCampStorageUsage = measureSaveSlotStorageUsage(rawStorage);
      }
    }
    const saveSlotFields: {
      readonly saveSlots?: readonly SaveSlotSummary[];
      readonly activeSaveSlotId?: SaveSlotId;
      readonly saveSlotNotice?: BaseCampSaveSlotNotice | null;
      readonly saveStorageUsage?: SaveStorageUsageReport | null;
    } =
      rawStorage !== null && this.cachedBaseCampSaveSlots !== null
        ? {
            saveSlots: this.cachedBaseCampSaveSlots,
            activeSaveSlotId: this.getActiveSaveSlotId(),
            ...(this.baseCampSaveSlotNotice !== null
              ? { saveSlotNotice: this.baseCampSaveSlotNotice }
              : {}),
            ...(this.cachedBaseCampStorageUsage !== null
              ? { saveStorageUsage: this.cachedBaseCampStorageUsage }
              : {}),
          }
        : {};
    return {
      ...liveView,
      ...(existingChronicle !== undefined
        ? {}
        : { chronicle: buildChronicleSummaryForMeta(meta) }),
      ...saveSlotFields,
    } as BaseCampView;
  }

  private formatBaseCampSaveSlotError(
    op: 'switch' | 'copy' | 'delete',
    reason: string,
    slotId: SaveSlotId,
  ): string {
    if (reason === 'quota_or_write_error') {
      return op === 'switch'
        ? '当前档位写入失败，已阻止切换以保护进度'
        : `档位 ${slotId + 1} 写入受限，请检查本地存储空间`;
    }
    if (reason === 'source_unreadable') {
      return '无法复制：当前档位存在未完成结算或数据异常';
    }
    if (reason === 'source_empty') {
      return '当前档位为空，暂无可复制的进度';
    }
    if (reason === 'target_occupied') {
      return `档位 ${slotId + 1} 已有存档，请二次确认覆盖`;
    }
    if (reason === 'same_slot') {
      return '源档位与目标档位相同';
    }
    return '本地存储不可用，无法执行档位操作';
  }

  private handleBaseCampSwitchSaveSlot(slotId: SaveSlotId): void {
    if (this.isPreview || this.isIsolatedBootMode || !this.baseCampOpen || this.cleanedUp) {
      return;
    }
    if (slotId === this.getActiveSaveSlotId()) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return;
    }
    const res = this.handleSwitchSaveSlot(slotId);
    if (res.ok) {
      this.audio.playCue('ui-click', { variant: 'confirm' });
      if (this.baseCampOpen) {
        if (this.settlementCleanupBlocked) {
          this.baseCampSaveSlotNotice = {
            tone: 'warn',
            text: SAVE_WRITE_FAILED_NOTICE_TEXT,
          };
        } else if (this.metaProtected || this.runProtected) {
          this.baseCampSaveSlotNotice = null;
        } else {
          const recoveryKind = this.lastSlotReloadRecovery;
          this.lastSlotReloadRecovery = 'none';
          const noticeText =
            recoveryKind === 'wal_settlement'
              ? `✓ 已切换至档位 ${slotId + 1}（已自动前滚恢复未完成结算）`
              : recoveryKind === 'shadow_backup'
                ? `✓ 已切换至档位 ${slotId + 1}（已由影备自动回滚恢复）`
                : `已切换至档位 ${slotId + 1}`;
          this.baseCampSaveSlotNotice = {
            tone: 'info',
            text: noticeText,
          };
        }
        this.refreshViewModel();
      }
    } else {
      this.audio.playCue('ui-click', { variant: 'focus' });
      this.baseCampSaveSlotNotice = {
        tone: 'warn',
        text: this.formatBaseCampSaveSlotError('switch', res.reason, slotId),
      };
      this.refreshViewModel();
    }
  }

  private handleBaseCampCopySaveSlot(
    sourceSlotId: SaveSlotId,
    targetSlotId: SaveSlotId,
    overwrite?: boolean,
  ): void {
    if (this.isPreview || this.isIsolatedBootMode || !this.baseCampOpen || this.cleanedUp) {
      return;
    }
    const res = this.handleCopySaveSlot(sourceSlotId, targetSlotId, {
      overwrite: overwrite === true,
    });
    if (res.ok) {
      this.audio.playCue('ui-click', { variant: 'confirm' });
      this.baseCampSaveSlotNotice = {
        tone: 'info',
        text: `已复制档位 ${sourceSlotId + 1} 至档位 ${targetSlotId + 1}`,
      };
      this.refreshViewModel();
    } else {
      this.audio.playCue('ui-click', { variant: 'focus' });
      this.baseCampSaveSlotNotice = {
        tone: 'warn',
        text: this.formatBaseCampSaveSlotError('copy', res.reason, targetSlotId),
      };
      this.refreshViewModel();
    }
  }

  private handleBaseCampDeleteSaveSlot(slotId: SaveSlotId): void {
    if (this.isPreview || this.isIsolatedBootMode || !this.baseCampOpen || this.cleanedUp) {
      return;
    }
    const res = this.handleDeleteSaveSlot(slotId);
    if (res.ok) {
      this.audio.playCue('ui-click', { variant: 'confirm' });
      this.baseCampSaveSlotNotice = {
        tone: 'info',
        text: `已清空档位 ${slotId + 1}`,
      };
      this.refreshViewModel();
    } else {
      this.audio.playCue('ui-click', { variant: 'focus' });
      this.baseCampSaveSlotNotice = {
        tone: 'warn',
        text: this.formatBaseCampSaveSlotError('delete', res.reason, slotId),
      };
      this.refreshViewModel();
    }
  }

  public getCurrentChronicleSummary(): MetaChronicleSummary {
    return buildChronicleSummaryForMeta(this.isPreview ? null : this.metaProgress);
  }

  private getChronicleSummaryForModal(): MetaChronicleSummary {
    if (this.isPreview) {
      return this.buildCurrentBaseCampView().chronicle ?? this.getCurrentChronicleSummary();
    }
    return this.getCurrentChronicleSummary();
  }

  private getChronicleSlotUsageOptions(): {
    readonly activeSaveSlotId?: SaveSlotId;
    readonly activeSlotStorageChars?: number;
  } {
    if (this.isPreview === true || this.isIsolatedBootMode === true) {
      return {};
    }
    const activeSlotId = this.getActiveSaveSlotId();
    if (this.cachedBaseCampStorageUsage === null) {
      const rawStorage = resolveDefaultStorage();
      if (rawStorage !== null) {
        if (this.cachedBaseCampSaveSlots === null) {
          const snapshot = inspectSaveSlotsWithUsage(rawStorage, { content: CONTENT_PACK });
          this.cachedBaseCampSaveSlots = snapshot.slots;
          this.cachedBaseCampStorageUsage = snapshot.usage;
        } else {
          this.cachedBaseCampStorageUsage = measureSaveSlotStorageUsage(rawStorage);
        }
      }
    }
    const report = this.cachedBaseCampStorageUsage;
    const slotChars =
      report?.available === true && Array.isArray(report.slots)
        ? report.slots.find((s) => s.slotId === activeSlotId)?.totalChars
        : undefined;
    return {
      activeSaveSlotId: activeSlotId,
      ...(slotChars !== undefined ? { activeSlotStorageChars: slotChars } : {}),
    };
  }

  private canStartSeedRunFromChronicle(): boolean {
    if (
      this.isPreview ||
      this.cleanedUp ||
      this.pendingTerminalSettlementBaseline !== null ||
      this.settlementCleanupBlocked ||
      this.settlementMetaBlocked
    ) {
      return false;
    }
    return (
      this.baseCampOpen ||
      this.openBaseCampOnCreate ||
      this.runState === null ||
      this.runState.phase === 'victory' ||
      this.runState.phase === 'gameover'
    );
  }

  private handleChronicleStartSeedRun(seed: number): void {
    if (
      !this.canStartSeedRunFromChronicle() ||
      typeof seed !== 'number' ||
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed > 0xffffffff
    ) {
      return;
    }
    const normalizedSeed = seed >>> 0;
    this.unlockAudioIfNeeded();
    this.audio.playCue('ui-click', { variant: 'confirm' });
    this.launchHubRun({
      ensureMeta: this.baseCampOpen && !this.isIsolatedBootMode,
      seedOverride: normalizedSeed,
      exactSeed: true,
    });
  }

  private openChronicle(): void {
    if (this.chronicleModal === null) {
      return;
    }
    if (this.chronicleModal.isOpen()) {
      return;
    }
    if (
      this.codexModal?.isOpen() ||
      this.shrineOfferModal?.isOpen() ||
      this.hasPendingRewardOffer() ||
      this.sanctuaryModal?.isOpen() ||
      this.vaultOfferModal?.isOpen() ||
      this.altarOfferModal?.isOpen() ||
      this.hasPendingAltarOffer() ||
      this.eliteTrialModal?.isOpen() ||
      this.hasPendingEliteTrialOffer() ||
      this.pactReplaceModal?.isOpen()
    ) {
      return;
    }
    this.hud?.clearSkillInspect?.();
    this.clearExploreAutoWalkPath();
    this.clearExploreHoverPreview();
    this.clearHeldMovement();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    const replayStatus = this.getCurrentRunReplayStatus();
    this.chronicleModal.open(this.getChronicleSummaryForModal(), {
      isPreview: this.isPreview,
      speciesNameById: SPECIES_NAME_BY_ID,
      canExportReplay: replayStatus.available,
      replayFrameCount: replayStatus.frameCount,
      replayUnavailableReason: replayStatus.reason,
      canStartSeedRun: this.canStartSeedRunFromChronicle(),
      canCopySaveDiagnostic: !this.isPreview && !this.isIsolatedBootMode,
      ...this.getChronicleSlotUsageOptions(),
    });
    this.syncEliteTrialOverlay();
    this.audio.playCue('ui-click', { variant: 'confirm' });
  }

  private syncEliteTrialOverlay(): void {
    const forceDirty = !this.suppressSyncEliteTrialForceDirty;
    if (forceDirty) {
      this.battleSynergyHudBoundsDirty = true;
    }
    const modalSuppressed =
      this.baseCampOpen ||
      this.codexModal?.isOpen() === true ||
      this.chronicleModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen() === true;
    const nextEliteTrialOffer = this.currentVm.eliteTrialOffer ?? null;
    this.eliteTrialModal?.update(modalSuppressed ? null : nextEliteTrialOffer);
    if (this.synergyHudCompatEl !== null) {
      const synergies = this.currentVm.relicSynergies;
      const hasActiveSynergy =
        !this.isPreview &&
        !modalSuppressed &&
        this.runState?.relicSynergyMode === true &&
        Array.isArray(synergies) &&
        synergies.some((entry) => entry != null && (entry.tier === 1 || entry.tier === 2));
      const nextAttr = hasActiveSynergy ? 'active' : 'empty';
      if (this.synergyHudCompatEl.getAttribute('data-relic-synergy-hud') !== nextAttr) {
        this.synergyHudCompatEl.setAttribute('data-relic-synergy-hud', nextAttr);
        this.battleSynergyHudBoundsDirty = true;
      }
    }
    if (!forceDirty) {
      const entSnap = this.battleEntrance.getSnapshot();
      const hudVm =
        entSnap.active && entSnap.renderScene === 'explore' && this.battleEntranceExploreVm !== null
          ? this.battleEntranceExploreVm
          : this.currentVm;
      const battleHudAlpha = entSnap.active ? entSnap.hudAlpha : 1;
      this.markSynergyHudBoundsDirtyIfLayoutChanged(hudVm, battleHudAlpha);
    }
  }

  public handleExportMetaBackup(): MetaBackupExportResult {
    if (this.isPreview) {
      return { ok: false, reason: 'invalid_meta' };
    }
    const meta = this.metaProgress ?? createDefaultMetaProgress(CONTENT_PACK);
    const result = exportMetaBackupCode(meta, { content: CONTENT_PACK });
    if (result.ok) {
      this.audio.playCue('ui-click', { variant: 'confirm' });
    } else {
      this.audio.playCue('ui-click', { variant: 'focus' });
    }
    return result;
  }

  public handleInspectMetaBackup(
    code: string,
  ): MetaBackupInspectResult | { readonly ok: false; readonly reason: 'storage_unavailable' } {
    if (this.isPreview) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (this.crossTabConflictDetected === true || this.settlementMetaBlocked === true) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (!this.persistMeta && !this.metaProtected) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (this.resolveActiveSlotStorage() === null) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return { ok: false, reason: 'storage_unavailable' };
    }
    const result = inspectMetaBackupCode(code, this.metaProgress, { content: CONTENT_PACK });
    this.audio.playCue('ui-click', { variant: 'focus' });
    return result;
  }

  public handleImportMetaBackup(
    code: string,
    mode: MetaBackupImportMode,
  ): MetaBackupStorageImportResult {
    if (this.isPreview) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (this.crossTabConflictDetected === true || this.settlementMetaBlocked === true) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (!this.persistMeta && !this.metaProtected) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return { ok: false, reason: 'storage_unavailable' };
    }
    const result = importMetaBackupToStorage(code, this.resolveActiveSlotStorage(), {
      mode,
      content: CONTENT_PACK,
    });
    if (result.ok) {
      const wasMetaProtected = this.metaProtected;
      const hadPendingTerminal = this.pendingTerminalSettlementBaseline != null;
      this.pendingTerminalSettlementBaseline = null;
      this.metaProgress = result.meta;
      this.metaProtected = false;
      this.persistMeta = true;
      this.hasSavedProgress = true;
      this.metaWriteFailed = false;
      if (
        this.persistRun === true &&
        (hadPendingTerminal ||
          (this.runState != null &&
            (this.runState.phase === 'victory' || this.runState.phase === 'gameover')))
      ) {
        const runCleared = this.tryClearRunSave();
        const txnCleared = clearSettlementTxnWithStatus(this.resolveActiveSlotStorage());
        this.runWriteFailed = !(runCleared && txnCleared);
      }
      const stillFailed = this.syncAggregateSaveWriteFailed();
      this.lastRunPrevCodexCount = null;
      this.lastRunRelicsCollected = null;
      if (!stillFailed && (wasMetaProtected ? !this.runProtected : true)) {
        this.saveNotice = null;
      } else if (this.runWriteFailed) {
        this.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_NOTICE_TEXT };
      }
      if (
        this.runState !== null &&
        (this.isBaseCampBlocking() ||
          this.openBaseCampOnCreate ||
          this.runState.phase === 'victory' ||
          this.runState.phase === 'gameover')
      ) {
        this.runState = {
          ...this.runState,
          codex: result.meta.codex,
        };
      }
      this.baseCampSaveSlotNotice = null;
      this.invalidateBaseCampSaveSlotsCache();
      this.refreshViewModel();
      this.audio.playCue('unlock-chime');
    } else {
      this.audio.playCue('ui-click', { variant: 'focus' });
    }
    return result;
  }

  private openBaseCampFromSettlement(): void {
    if (this.isPreview) {
      return;
    }
    this.clearHeldMovement();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.clearBattleStageHover();
    this.clearExploreClickTileFeedback();
    this.clearExploreAutoWalkPath(false);
    this.clearExploreHoverPreview(false);
    this.clearPendingBossCeremonies();
    this.bossStageDirector.reset();
    this.clearBattleOutroState();
    this.invalidateSynergyHudBoundsCache(true);
    this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSecretRoomsRef = undefined;
    this.pendingBattleBackdropPrebake = false;
    this.releaseSettlementBackdropCanvas();
    this.chasingTrails?.clear();
    this.pactedEncounterIds?.clear();
    this.encounterGlides?.clear();
    if (this.railSpriteCache != null) {
      for (const badgeCanvas of this.railSpriteCache.values()) {
        badgeCanvas.width = 0;
        badgeCanvas.height = 0;
      }
      this.railSpriteCache.clear();
    }
    this.clearTransientFloorAndBattleRefs();
    this.vfx.clear();
    this.audio.stopAllSfx?.();
    this.stageSwitchLockRemainingSec = 0;
    this.hud?.clearSkillInspect?.();
    this.ensureBaseCampMeta();
    if (!this.crossTabConflictDetected) {
      this.baseCampSaveSlotNotice = null;
    }
    this.invalidateBaseCampSaveSlotsCache();
    this.baseCampOpen = true;
    this.audio.playCue('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
  }

  private handleBaseCampToggleStarter(speciesId: string): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const current = [...(meta.selectedStarterIds ?? resolveDefaultStarterSpeciesIds(CONTENT_PACK))];
    const existingIdx = current.indexOf(speciesId);
    let nextIds: string[];
    if (existingIdx >= 0) {
      if (current.length <= 1) {
        this.audio.playCue('ui-click', { variant: 'focus' });
        return;
      }
      nextIds = current.filter((id) => id !== speciesId);
    } else {
      if (current.length >= 3) {
        this.audio.playCue('ui-click', { variant: 'focus' });
        return;
      }
      nextIds = [...current, speciesId];
    }
    const updated = updateHubSelection(meta, { starterIds: nextIds }, CONTENT_PACK);
    if (!updated.ok) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio.playCue('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
  }

  public handleBaseCampSwapStarter(removeSpeciesId: string, addSpeciesId: string): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    if (removeSpeciesId === addSpeciesId) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const current = [...(meta.selectedStarterIds ?? resolveDefaultStarterSpeciesIds(CONTENT_PACK))];
    const removeIdx = current.indexOf(removeSpeciesId);
    if (removeIdx < 0 || current.includes(addSpeciesId)) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return;
    }
    const nextIds = current.map((id, idx) => (idx === removeIdx ? addSpeciesId : id));
    const updated = updateHubSelection(meta, { starterIds: nextIds }, CONTENT_PACK);
    if (!updated.ok) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio.playCue('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
  }

  private handleBaseCampPromoteLead(speciesId: string): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const current = [...(meta.selectedStarterIds ?? resolveDefaultStarterSpeciesIds(CONTENT_PACK))];
    const idx = current.indexOf(speciesId);
    if (idx <= 0) {
      return;
    }
    const nextIds = [speciesId, ...current.filter((id) => id !== speciesId)];
    const updated = updateHubSelection(meta, { starterIds: nextIds }, CONTENT_PACK);
    if (!updated.ok) {
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio.playCue('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
  }

  private handleBaseCampResetDefaultSquad(): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const defaults = [...resolveDefaultStarterSpeciesIds(CONTENT_PACK)];
    const updated = updateHubSelection(meta, { starterIds: defaults }, CONTENT_PACK);
    if (!updated.ok) {
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio.playCue('ui-click', { variant: 'focus' });
    this.refreshViewModel();
  }

  private handleBaseCampSelectRelic(relicId: string | null): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const updated = updateHubSelection(meta, { startingRelicId: relicId }, CONTENT_PACK);
    if (!updated.ok) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio.playCue('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
  }

  private handleBaseCampSelectDifficulty(difficultyId: string): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const updated = updateHubSelection(meta, { difficultyId }, CONTENT_PACK);
    if (!updated.ok) {
      this.audio.playCue('ui-click', { variant: 'focus' });
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio.playCue('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
  }

  private embarkFromBaseCamp(): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    this.launchHubRun({ ensureMeta: true });
  }

  private handleRestartRequest(seedOverride?: number): void {
    if (this.isPreview || this.runState === null) {
      return;
    }
    this.launchHubRun({
      ensureMeta: false,
      ...(seedOverride !== undefined ? { seedOverride } : {}),
    });
  }

  private launchHubRun(options?: {
    readonly ensureMeta?: boolean;
    readonly seedOverride?: number;
    readonly exactSeed?: boolean;
  }): void {
    if (this.isPreview) {
      return;
    }
    this.baseCampSaveSlotNotice = null;
    this.invalidateBaseCampSaveSlotsCache();
    this.chronicleModal?.close();
    const prevState = this.runState;
    const wasAwaitingBaseCampEmbark = this.openBaseCampOnCreate === true;
    const wasTerminal =
      prevState !== null && (prevState.phase === 'victory' || prevState.phase === 'gameover');

    let anyLaunchWriteFailed = false;
    let anyLaunchWriteSucceeded = false;
    if (
      !wasAwaitingBaseCampEmbark &&
      !wasTerminal &&
      prevState !== null &&
      this.persistMeta &&
      this.metaProgress !== null
    ) {
      this.metaProgress = mergeMetaFromRun(this.metaProgress, prevState, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      const metaWrite = saveMetaProgress(
        this.metaProgress,
        this.resolveActiveSlotStorage(),
        undefined,
        {
          content: CONTENT_PACK,
        },
      );
      if (metaWrite.ok) {
        this.noteQuotaReplayReclaimed(metaWrite);
        this.hasSavedProgress = true;
        this.metaWriteFailed = false;
        anyLaunchWriteSucceeded = true;
      } else {
        this.metaWriteFailed = true;
        anyLaunchWriteFailed = true;
      }
      this.syncAggregateSaveWriteFailed();
    }

    const rawMeta = options?.ensureMeta === true ? this.ensureBaseCampMeta() : this.metaProgress;
    const meta =
      rawMeta !== null
        ? normalizeMetaProgressCodexForPack(rawMeta, CONTENT_PACK.species.length)
        : null;
    if (meta !== null && meta !== this.metaProgress) {
      this.metaProgress = meta;
    }

    const maxFloors = prevState?.maxFloors ?? DEFAULT_MAX_FLOORS;
    const baseSeed = this.bootSeedBase ?? DEFAULT_SEED;
    const prevSeed = prevState?.seed ?? baseSeed;
    let nextSeed: number;
    if (options?.seedOverride !== undefined && Number.isFinite(options.seedOverride)) {
      nextSeed =
        options.exactSeed === true
          ? (options.seedOverride | 0) >>> 0
          : (Math.floor(options.seedOverride) >>> 0) || 1;
    } else if (wasAwaitingBaseCampEmbark) {
      nextSeed =
        meta !== null && meta.runsAttempted > 0
          ? deriveEmbarkSeed(baseSeed, meta.runsAttempted)
          : baseSeed;
    } else if (!wasTerminal) {
      nextSeed = ((prevSeed + 1) >>> 0) || 1;
    } else if (meta !== null && meta.runsAttempted > 0) {
      const derived = deriveEmbarkSeed(baseSeed, meta.runsAttempted);
      const prevOffset = (prevSeed - baseSeed) >>> 0;
      nextSeed =
        prevOffset < (meta.runsAttempted >>> 0)
          ? derived
          : ((prevSeed + 1) >>> 0) || 1;
    } else {
      nextSeed = ((prevSeed + 1) >>> 0) || 1;
    }

    const restartModePatch = buildBrowserRunModeLoadoutPatch(this.browserRunModes, prevState);
    const baseLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
      maxFloors,
      rollStarterAffixes: true,
      ...restartModePatch,
    });
    const loadout =
      meta === null && prevState !== null ? { ...baseLoadout, codex: prevState.codex } : baseLoadout;
    const codexBeforeRun = meta?.codex ?? prevState?.codex;
    this.preRunBestFloor = meta?.bestFloor ?? 0;
    this.preRunUnlockedRelicIds = [...(meta?.unlockedRelicIds ?? [])];
    this.preRunUnboundStarterIds = loadout.starterParty
      .map((spec) => spec.speciesId)
      .filter((id) => (codexBeforeRun?.entries[id]?.pactedCount ?? 0) === 0);
    const freshRun = this.startFreshRunWithReplay(nextSeed, loadout);

    this.cancelPendingRunSave();
    this.autosaveController?.reset();
    this.runSaveDirty = false;
    this.pendingTerminalSettlementBaseline = null;
    this.baseCampOpen = false;
    this.openBaseCampOnCreate = false;
    this.lastRunPrevCodexCount = null;
    this.lastRunRelicsCollected = null;
    this.runState = freshRun;
    this.bossCoachDismissed = false;
    this.pactReplaceModal?.close();
    this.pactReplacedMemberName = null;
    this.pactConditionBlockedBinding = null;
    this.pactConditionBlockedTargetUid = null;
    this.pactFailedWhisperMode = 'none';
    this.exploreLeadSwapWhisper = null;
    this.activeBattleEncounterId = null;
    this.lastEncounterInitiatedBy = null;
    this.chasingTrails.clear();
    this.pactedEncounterIds.clear();
    this.selectedTargetIndex = 0;
    this.hasManualTargetSelection = false;
    this.foeTrailHpByUid.clear();
    this.foeTrailToneByUid.clear();
    this.hasActiveFoeTrail = false;
    this.clearBattleOutroState();
    this.playerGlideFrom = null;
    this.playerGlideTo = null;
    this.playerGlideElapsedSec = 0;
    this.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
    this.playerGlideLinear = false;
    this.playerWallBump = null;
    this.shrineBurst = null;
    this.trapBurst = null;
    this.tideSurgeBurst = null;
    this.altarBurst = null;
    this.secretRevealBurst = null;
    this.clearExploreClickTileFeedback();
    this.clearExploreAutoWalkPath(false);
    this.clearExploreHoverPreview(false);
    this.encounterGlides.clear();
    this.relicToast = null;
    this.relicToastRemainingSec = 0;
    this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSecretRoomsRef = undefined;
    this.pendingBattleBackdropPrebake = false;
    this.releaseSettlementBackdropCanvas();
    this.invalidateSynergyHudBoundsCache(true);
    lastResolvedBattleRef = null;
    lastResolvedBattleUnits = null;
    this.clearTransientFloorAndBattleRefs();
    for (const badgeCanvas of this.railSpriteCache.values()) {
      badgeCanvas.width = 0;
      badgeCanvas.height = 0;
    }
    this.railSpriteCache.clear();
    this.prewarmedFloorTag = '';
    this.vfx.clear();
    this.audio.stopAllSfx?.();
    this.bossStageDirector?.reset();
    this.clearPendingBossCeremonies();
    this.battleEntrance.reset();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.battleEntranceExploreVm = null;
    this.battleEntranceExploreDungeonView = null;
    this.battleEntranceExploreSprites = [];
    this.lastSyncedBattleHudAlpha = 1;
    this.pendingBattleStartFeedback = null;
    this.clearHeldMovement();
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    this.hud?.clearSkillInspect?.();
    this.prewarmFloorAssets();

    if (this.persistRun) {
      const slotStorage = this.resolveActiveSlotStorage();
      const runWrite = saveRunState(freshRun, slotStorage, undefined, {
        preRunBaseline: this.getRunPreRunBaseline(),
      });
      if (runWrite.ok) {
        this.invalidateBaseCampSaveSlotsCache();
        if (!this.noteQuotaReplayReclaimed(runWrite)) {
          this.syncPersistedReplayForCurrentRun(slotStorage, freshRun);
        }
        this.hasSavedProgress = true;
        this.runWriteFailed = false;
        anyLaunchWriteSucceeded = true;
      } else {
        this.runWriteFailed = true;
        anyLaunchWriteFailed = true;
      }
    }
    const stillFailedAfterLaunch = this.syncAggregateSaveWriteFailed();
    if (anyLaunchWriteFailed) {
      this.saveNotice = {
        tone: 'warn',
        text: SAVE_WRITE_FAILED_NOTICE_TEXT,
      };
    } else if (anyLaunchWriteSucceeded && !stillFailedAfterLaunch) {
      this.saveNotice = null;
    }

    this.audio.playCue('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
    this.syncAmbience();
    this.stageDirty = false;
    this.frameAccumSec = 0;
    this.redrawStage();
  }

  private toggleCodex(): void {
    if (this.codexModal === null) {
      return;
    }
    if (this.codexModal.isOpen()) {
      this.codexModal.close();
      this.syncEliteTrialOverlay();
      return;
    }
    if (
      this.chronicleModal?.isOpen() ||
      this.shrineOfferModal?.isOpen() ||
      this.hasPendingRewardOffer() ||
      this.sanctuaryModal?.isOpen() ||
      this.vaultOfferModal?.isOpen() ||
      this.altarOfferModal?.isOpen() ||
      this.hasPendingAltarOffer() ||
      this.eliteTrialModal?.isOpen() ||
      this.hasPendingEliteTrialOffer() ||
      this.pactReplaceModal?.isOpen()
    ) {
      return;
    }
    this.hud?.clearSkillInspect?.();
    this.clearExploreAutoWalkPath();
    this.clearExploreHoverPreview();
    this.clearHeldMovement();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    this.codexModal.open(this.currentVm.codex);
    this.syncEliteTrialOverlay();
    this.audio.playCue('ui-click', { variant: 'confirm' });
  }

  private requestAttemptPact(options?: { readonly codexOnly?: boolean }): void {
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    if (this.isPreview || this.runState === null) {
      return;
    }
    const state = this.runState;
    const battle = state.battle;
    const partyMembers = Array.isArray(state.party.members) ? state.party.members : [];
    const activeMember = partyMembers[state.party.activeIndex];
    const validPartyCount = partyMembers.filter((m) => m != null).length;
    const livingTargetIdx =
      battle !== null
        ? (() => {
            const selectedIdx = this.resolveSelectedTargetIndex(this.currentVm.battle);
            if (
              selectedIdx >= 0 &&
              selectedIdx < battle.enemies.length &&
              (battle.enemies[selectedIdx]?.hp ?? 0) > 0
            ) {
              return selectedIdx;
            }
            const byUid =
              battle.pactTargetUid !== null
                ? battle.enemies.findIndex((e) => e != null && e.uid === battle.pactTargetUid && e.hp > 0)
                : -1;
            return byUid >= 0 ? byUid : battle.enemies.findIndex((e) => e != null && e.hp > 0);
          })()
        : -1;

    const codexOnly = options?.codexOnly === true;
    const isFullParty = validPartyCount >= state.party.maxSize;
    if (codexOnly) {
      this.dispatch(
        livingTargetIdx >= 0
          ? isFullParty
            ? { type: 'attempt_pact', targetIndex: livingTargetIdx, replaceSlotIndex: -1 }
            : { type: 'attempt_pact', targetIndex: livingTargetIdx }
          : isFullParty
            ? { type: 'attempt_pact', replaceSlotIndex: -1 }
            : { type: 'attempt_pact' },
      );
      return;
    }

    const targetEnemy =
      battle !== null && livingTargetIdx >= 0 ? (battle.enemies[livingTargetIdx] ?? null) : null;
    const rawBindingView = this.currentVm.battle?.binding ?? null;
    const bindingMatchesTarget =
      rawBindingView !== null &&
      (targetEnemy === null || rawBindingView.targetInstanceId === targetEnemy.uid);
    const bindingView = bindingMatchesTarget ? rawBindingView : null;
    const foeView =
      targetEnemy !== null
        ? (this.currentVm.battle?.foes?.find((f) => f != null && f.instanceId === targetEnemy.uid) ??
          null)
        : null;
    const pactFactorsMatchTarget =
      battle !== null && targetEnemy !== null && battle.pactTargetUid === targetEnemy.uid;
    const pactConditionMet =
      bindingView !== null
        ? bindingView.conditionMet === true
        : pactFactorsMatchTarget
          ? battle.pactFactors?.conditionMet === true
          : foeView !== null
            ? foeView.bondStatusBadge == null || foeView.bondStatusBadge.met === true
            : false;

    const openPicker =
      battle !== null &&
      this.pactReplaceModal !== null &&
      shouldOpenPactReplaceModal({
        isPreview: this.isPreview,
        phase: state.phase,
        partySize: validPartyCount,
        partyMaxSize: state.party.maxSize,
        hasLivingActiveMember: activeMember != null && activeMember.hp > 0,
        hasLivingEnemy: livingTargetIdx >= 0,
        pactConditionMet,
        pactAttempts: battle.pactAttempts,
        maxPactAttempts: battle.maxPactAttempts,
      });

    if (!openPicker || battle === null || this.pactReplaceModal === null) {
      this.dispatch(
        livingTargetIdx >= 0
          ? { type: 'attempt_pact', targetIndex: livingTargetIdx }
          : { type: 'attempt_pact' },
      );
      return;
    }

    const targetView = foeView ?? this.currentVm.battle?.foes[livingTargetIdx] ?? null;
    const partyViews = this.currentVm.party;
    const activeIdx = state.party.activeIndex;
    const rawTargetSpeciesId =
      typeof targetEnemy?.speciesId === 'string' && targetEnemy.speciesId.trim().length > 0
        ? targetEnemy.speciesId
        : targetView?.speciesId;
    const recommendedSlotIndex = resolveDuplicateAwarePactReplaceSlot(
      partyMembers,
      activeIdx,
      SPECIES_RARITY_BY_ID,
      rawTargetSpeciesId,
    );

    const usedSimIndices = new Set<number>();
    const slots: PactReplaceSlotOption[] = [];
    for (let idx = 0; idx < partyViews.length; idx += 1) {
      const unit = partyViews[idx];
      if (unit == null) {
        continue;
      }
      let slotIndex = partyMembers.findIndex(
        (m, memberIdx) =>
          m != null && !usedSimIndices.has(memberIdx) && m.uid === unit.instanceId,
      );
      if (slotIndex < 0) {
        let nonNullSeen = 0;
        for (let memberIdx = 0; memberIdx < partyMembers.length; memberIdx += 1) {
          if (partyMembers[memberIdx] != null) {
            if (nonNullSeen === idx && !usedSimIndices.has(memberIdx)) {
              slotIndex = memberIdx;
              break;
            }
            nonNullSeen += 1;
          }
        }
      }
      if (slotIndex < 0) {
        continue;
      }
      usedSimIndices.add(slotIndex);
      const simMember = partyMembers[slotIndex];
      const isLivingActive =
        slotIndex === activeIdx && (simMember != null ? simMember.hp > 0 : unit.hp > 0);
      slots.push({
        slotIndex,
        unit,
        isLivingActive,
        isRecommended: !isLivingActive && slotIndex === recommendedSlotIndex,
      });
    }

    let modalBindingView = bindingView;
    if (modalBindingView === null && targetEnemy !== null && !pactFactorsMatchTarget) {
      const refreshedBinding = this.readSnapshot().battle?.binding ?? null;
      if (refreshedBinding !== null && refreshedBinding.targetInstanceId === targetEnemy.uid) {
        modalBindingView = refreshedBinding;
      }
    }
    const targetName =
      modalBindingView?.targetName ??
      targetView?.name ??
      battle.enemies[livingTargetIdx]?.speciesId ??
      '夜兽';
    const rawModalChancePct = modalBindingView?.chancePct;
    const chancePct =
      typeof rawModalChancePct === 'number' && Number.isFinite(rawModalChancePct)
        ? Math.max(0, Math.min(100, Math.round(rawModalChancePct)))
        : targetEnemy === null || pactFactorsMatchTarget
          ? Math.max(0, Math.min(100, Math.round((battle.pactFactors?.chanceBp ?? 0) / 100)))
          : 0;

    const resolvedTargetSpeciesId =
      targetView?.speciesId ?? rawTargetSpeciesId ?? '';
    const codexTargetEntry =
      resolvedTargetSpeciesId.length > 0
        ? this.currentVm.codex.entries.find((e) => e.speciesId === resolvedTargetSpeciesId)
        : undefined;
    const targetAlreadyInCodex =
      codexTargetEntry !== undefined ? codexTargetEntry.boundCount > 0 : undefined;

    this.hud?.clearSkillInspect?.();
    this.clearHeldMovement();
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    this.pactReplaceModal.open({
      targetIndex: livingTargetIdx,
      targetName,
      ...(targetView !== null
        ? {
            targetSpeciesId: targetView.speciesId,
            targetClan: targetView.clan,
            targetElement: targetView.element,
          }
        : {}),
      ...(targetAlreadyInCodex !== undefined ? { targetAlreadyInCodex } : {}),
      chancePct,
      slots,
      recommendedSlotIndex,
    });
    this.audio.playCue('ui-click', { variant: 'confirm' });
  }

  private clearHeldMovement(suppressAutosaveNotify = false): void {
    if (Array.isArray(this.heldMoveDirs)) {
      this.heldMoveDirs.length = 0;
    }
    this.heldMoveCooldownSec = 0;
    this.clearExploreAutoWalkPath(true, suppressAutosaveNotify);
    this.clearExploreHoverPreview();
    if (
      !suppressAutosaveNotify &&
      this.persistRun === true &&
      this.cleanedUp !== true &&
      this.runState != null &&
      this.runState.phase === 'explore'
    ) {
      if (this.autosaveController != null && this.autosaveController.getSnapshot().dirty) {
        this.notifyAutosaveMovementStopped();
      } else if (
        this.runSaveDirty === true &&
        !this.isBaseCampBlocking() &&
        this.openBaseCampOnCreate !== true &&
        typeof this.scheduleDebouncedRunSave === 'function'
      ) {
        this.scheduleDebouncedRunSave();
      }
    }
  }

  private getCurrentPlayerVisualPos(fallback: Point): Point2D {
    const out = this.scratchPlayerVisualPos;
    if (this.playerGlideFrom !== null && this.playerGlideTo !== null) {
      if (
        !Number.isFinite(this.playerGlideElapsedSec) ||
        !Number.isFinite(this.playerGlideDurationSec) ||
        this.playerGlideDurationSec <= 0 ||
        this.playerGlideElapsedSec >= this.playerGlideDurationSec
      ) {
        out.x = this.playerGlideTo.x;
        out.y = this.playerGlideTo.y;
        return out;
      }
      const t = clamp(this.playerGlideElapsedSec / this.playerGlideDurationSec, 0, 1);
      let factor = t;
      if (!this.playerGlideLinear) {
        const inv = 1 - t;
        const inv2 = inv * inv;
        factor = 1 - inv2 * inv2 * inv;
      }
      out.x = this.playerGlideFrom.x + (this.playerGlideTo.x - this.playerGlideFrom.x) * factor;
      out.y = this.playerGlideFrom.y + (this.playerGlideTo.y - this.playerGlideFrom.y) * factor;
      return out;
    }
    out.x = fallback.x;
    out.y = fallback.y;
    return out;
  }

  private getEncounterVisualPos(encounterId: string, fallback: Point): Point2D {
    const glide = this.encounterGlides.get(encounterId);
    if (glide === undefined) {
      return fallback;
    }
    const out = this.scratchEncounterVisualPos;
    if (
      !Number.isFinite(glide.elapsedSec) ||
      !Number.isFinite(glide.durationSec) ||
      glide.durationSec <= 0 ||
      glide.elapsedSec >= glide.durationSec
    ) {
      out.x = glide.toX;
      out.y = glide.toY;
      return out;
    }
    const t = clamp(glide.elapsedSec / glide.durationSec, 0, 1);
    const mode = glide.linear ? 'linear' : 'ease';
    let factor = t;
    if (mode === 'ease') {
      const inv = 1 - t;
      const inv2 = inv * inv;
      factor = 1 - inv2 * inv2 * inv;
    }
    out.x = glide.fromX + (glide.toX - glide.fromX) * factor;
    out.y = glide.fromY + (glide.toY - glide.fromY) * factor;
    return out;
  }

  private onKeyUp(event: KeyboardEvent): void {
    if (typeof event === 'object' && event !== null && this.seenKeyUpEvents !== undefined) {
      if (this.seenKeyUpEvents.has(event)) {
        return;
      }
      this.seenKeyUpEvents.add(event);
    }
    if (KEY_TO_DIR[event.code] === undefined) {
      return;
    }
    const idx = this.heldMoveDirs.findIndex((entry) => entry.code === event.code);
    if (idx >= 0) {
      this.heldMoveDirs.splice(idx, 1);
    }
    if (
      this.heldMoveDirs.length === 0 &&
      this.persistRun &&
      !this.cleanedUp &&
      this.runState !== null &&
      this.runState.phase === 'explore'
    ) {
      if (this.autosaveController != null && this.autosaveController.getSnapshot().dirty) {
        this.notifyAutosaveMovementStopped();
      } else if (this.runSaveDirty && typeof this.scheduleDebouncedRunSave === 'function') {
        this.scheduleDebouncedRunSave();
      }
    }
  }

  private toggleMute(): void {
    const muted = this.audio.toggleMuted();
    if (!muted) {
      this.syncAmbience();
      this.audio.playCue('ui-click', { variant: 'focus' });
    }
    this.refreshViewModel();
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (typeof event === 'object' && event !== null && this.seenKeyDownEvents !== undefined) {
      if (this.seenKeyDownEvents.has(event)) {
        return;
      }
      this.seenKeyDownEvents.add(event);
    }
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.isComposing === true ||
      event.key === 'Process'
    ) {
      return;
    }
    if (isEditableTarget(event.target)) {
      return;
    }

    if (
      event.code !== 'ShiftLeft' &&
      event.code !== 'ShiftRight' &&
      event.code !== 'ControlLeft' &&
      event.code !== 'ControlRight' &&
      event.code !== 'AltLeft' &&
      event.code !== 'AltRight' &&
      event.code !== 'MetaLeft' &&
      event.code !== 'MetaRight'
    ) {
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
    }

    this.unlockAudioIfNeeded();

    if (this.isBattleEntranceInputLocked()) {
      if (
        event.repeat ||
        event.code === 'ShiftLeft' ||
        event.code === 'ShiftRight' ||
        event.code === 'ControlLeft' ||
        event.code === 'ControlRight' ||
        event.code === 'AltLeft' ||
        event.code === 'AltRight' ||
        event.code === 'MetaLeft' ||
        event.code === 'MetaRight'
      ) {
        return;
      }
      const prevPhase = this.battleEntrance.getSnapshot().phase;
      event.preventDefault();
      if (event.code === 'Escape') {
        this.clearBufferedBattleEntranceAction();
        this.skipBattleEntrance();
        return;
      }
      if (
        (event.code === 'Tab' || event.code === 'KeyQ') &&
        shouldForwardTargetCycleAfterEntranceSkip(prevPhase)
      ) {
        this.clearBufferedBattleEntranceAction();
        this.skipBattleEntrance();
        if (
          !this.isPreview &&
          !this.isAnyModalOrPendingChoiceOpen() &&
          this.runState?.phase === 'battle' &&
          this.runState.battle !== null
        ) {
          this.cycleBattleTarget();
        }
        return;
      }
      const bufferedAction = this.resolveBufferedBattleEntranceAction(
        event.code,
        event.shiftKey === true,
      );
      if (bufferedAction !== null) {
        this.bufferBattleEntranceAction(bufferedAction);
      } else {
        this.clearBufferedBattleEntranceAction();
      }
      this.skipBattleEntrance();
      return;
    }

    if (event.code === 'KeyM' && !event.repeat) {
      event.preventDefault();
      this.toggleMute();
      return;
    }

    const codexOpen = this.codexModal?.isOpen() === true;
    const chronicleOpen = this.chronicleModal?.isOpen() === true;
    const settlementOpen = this.settlementOverlay?.isOpen() === true;
    const shrineOfferOpen = this.shrineOfferModal?.isOpen() === true;
    const sanctuaryOpen = this.sanctuaryModal?.isOpen() === true;
    const vaultOpen = this.vaultOfferModal?.isOpen() === true;
    const altarOpen = this.altarOfferModal?.isOpen() === true;
    const eliteTrialOpen =
      this.eliteTrialModal?.isOpen() === true || this.hasPendingEliteTrialOffer();
    const pactReplaceOpen = this.pactReplaceModal?.isOpen() === true;
    const isInteractiveTarget =
      (typeof HTMLButtonElement !== 'undefined' &&
        event.target instanceof HTMLButtonElement &&
        event.target.tagName === 'BUTTON') ||
      (typeof HTMLElement !== 'undefined' &&
        event.target instanceof HTMLElement &&
        (event.target.tagName === 'BUTTON' ||
          event.target.tagName === 'A' ||
          event.target.getAttribute('role') === 'button' ||
          event.target.tabIndex >= 0));

    const isKeyC = event.code === 'KeyC' || (typeof event.key === 'string' && event.key.toLowerCase() === 'c');

    if (altarOpen || eliteTrialOpen) {
      this.clearHeldMovement();
      if (isKeyC) {
        event.preventDefault();
        return;
      }
      if (
        shouldPreventStageKeyDefault(event.code, {
          codexOpen,
          settlementOpen,
          shrineOfferOpen,
          sanctuaryOpen: sanctuaryOpen || vaultOpen || altarOpen || eliteTrialOpen,
          pactReplaceOpen,
          isInteractiveTarget,
        })
      ) {
        event.preventDefault();
      }
      return;
    }

    if (vaultOpen) {
      this.clearHeldMovement();
      if (isKeyC) {
        event.preventDefault();
        return;
      }
      if (!event.repeat && !this.isPreview) {
        if (event.code === 'Digit1' || event.code === 'Numpad1') {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_vault', choice: 'plunder' });
          return;
        }
        if (event.code === 'Digit2' || event.code === 'Numpad2') {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_vault', choice: 'skim' });
          return;
        }
        if (
          event.code === 'Digit0' ||
          event.code === 'Numpad0' ||
          event.code === 'KeyS' ||
          event.code === 'Escape'
        ) {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'focus' });
          this.dispatch({ type: 'choose_vault', choice: 'leave' });
          return;
        }
      }
      if (
        shouldPreventStageKeyDefault(event.code, {
          codexOpen,
          settlementOpen,
          shrineOfferOpen,
          sanctuaryOpen: sanctuaryOpen || vaultOpen,
          pactReplaceOpen,
          isInteractiveTarget,
        })
      ) {
        event.preventDefault();
      }
      return;
    }

    if (sanctuaryOpen) {
      this.clearHeldMovement();
      if (isKeyC) {
        event.preventDefault();
        return;
      }
      if (!event.repeat && !this.isPreview) {
        if (event.code === 'Digit1' || event.code === 'Numpad1') {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_sanctuary', choice: 'kindle' });
          return;
        }
        if (event.code === 'Digit2' || event.code === 'Numpad2') {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_sanctuary', choice: 'meditate' });
          return;
        }
        if (
          event.code === 'Digit0' ||
          event.code === 'Numpad0' ||
          event.code === 'KeyS' ||
          event.code === 'Escape'
        ) {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'focus' });
          this.dispatch({ type: 'choose_sanctuary', choice: 'leave' });
          return;
        }
      }
      if (
        shouldPreventStageKeyDefault(event.code, {
          codexOpen,
          settlementOpen,
          shrineOfferOpen,
          sanctuaryOpen,
          pactReplaceOpen,
          isInteractiveTarget,
        })
      ) {
        event.preventDefault();
      }
      return;
    }

    if (shrineOfferOpen) {
      this.clearHeldMovement();
      if (isKeyC) {
        event.preventDefault();
        return;
      }
      const optionCount = this.currentVm.shrineOffer?.options.length ?? 0;
      if (!event.repeat && !this.isPreview) {
        if ((event.code === 'Digit1' || event.code === 'Numpad1') && optionCount >= 1) {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_reward', optionIndex: 0 });
          return;
        }
        if ((event.code === 'Digit2' || event.code === 'Numpad2') && optionCount >= 2) {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_reward', optionIndex: 1 });
          return;
        }
        if ((event.code === 'Digit3' || event.code === 'Numpad3') && optionCount >= 3) {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_reward', optionIndex: 2 });
          return;
        }
        if (
          event.code === 'Digit0' ||
          event.code === 'Numpad0' ||
          event.code === 'KeyS' ||
          event.code === 'Escape'
        ) {
          event.preventDefault();
          this.audio.playCue('ui-click', { variant: 'focus' });
          this.dispatch({ type: 'choose_reward', optionIndex: -1 });
          return;
        }
      }
      if (
        shouldPreventStageKeyDefault(event.code, {
          codexOpen,
          settlementOpen,
          shrineOfferOpen,
          sanctuaryOpen,
          pactReplaceOpen,
          isInteractiveTarget,
        })
      ) {
        event.preventDefault();
      }
      return;
    }

    if (pactReplaceOpen) {
      if (
        isKeyC ||
        event.code === 'Digit0' ||
        event.code === 'Numpad0' ||
        event.key === '0'
      ) {
        event.preventDefault();
        return;
      }
      if (
        shouldPreventStageKeyDefault(event.code, {
          codexOpen,
          settlementOpen,
          shrineOfferOpen,
          sanctuaryOpen,
          pactReplaceOpen,
          isInteractiveTarget,
        })
      ) {
        event.preventDefault();
      }
      return;
    }

    if (chronicleOpen) {
      this.clearHeldMovement();
      if (isKeyC) {
        event.preventDefault();
        return;
      }
      if (
        shouldPreventStageKeyDefault(event.code, {
          codexOpen: true,
          settlementOpen,
          shrineOfferOpen,
          sanctuaryOpen,
          pactReplaceOpen,
          isInteractiveTarget,
        })
      ) {
        event.preventDefault();
      }
      return;
    }

    if (this.isBaseCampBlocking() && !codexOpen) {
      this.clearHeldMovement();
      if (
        shouldPreventStageKeyDefault(event.code, {
          codexOpen,
          settlementOpen,
          shrineOfferOpen,
          sanctuaryOpen,
          pactReplaceOpen,
          baseCampOpen: true,
          isInteractiveTarget,
        })
      ) {
        event.preventDefault?.();
      }
      return;
    }

    if (
      settlementOpen &&
      !codexOpen &&
      !event.repeat &&
      !this.isPreview &&
      event.code === 'KeyB'
    ) {
      event.preventDefault();
      this.openBaseCampFromSettlement();
      return;
    }

    if (event.code === 'KeyC' && !event.repeat) {
      event.preventDefault();
      this.toggleCodex();
      return;
    }

    if (codexOpen) {
      if (
        shouldPreventStageKeyDefault(event.code, {
          codexOpen,
          settlementOpen,
          sanctuaryOpen,
          pactReplaceOpen,
          isInteractiveTarget,
        })
      ) {
        event.preventDefault();
      }
      return;
    }

    if (
      isInteractiveTarget &&
      (event.code === 'Enter' || event.code === 'NumpadEnter' || event.code === 'Space')
    ) {
      return;
    }

    if (
      shouldPreventStageKeyDefault(event.code, {
        codexOpen,
        settlementOpen,
        sanctuaryOpen,
        pactReplaceOpen,
        isInteractiveTarget,
      })
    ) {
      event.preventDefault?.();
    }

    if (event.code === 'Escape' && !event.repeat) {
      event.preventDefault?.();
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(false);
      this.hud?.clearSkillInspect?.();
      this.vfx.skipBossIntro();
      this.stageDirty = true;
      return;
    }

    if (this.isPreview) {
      return;
    }

    if (this.battleOutroRemainingSec > 0 && isBattleOutroBlockedKey(event.code)) {
      event.preventDefault?.();
      return;
    }

    const moveDir = KEY_TO_DIR[event.code];
    if (
      moveDir !== undefined &&
      this.runState?.phase === 'explore' &&
      !this.hasPendingRewardOffer() &&
      !this.hasPendingSanctuaryOffer() &&
      !this.hasPendingVaultOffer() &&
      !this.hasPendingAltarOffer()
    ) {
      event.preventDefault?.();
      // Ignore OS key-repeat events entirely; continuous walk is paced smoothly inside update()
      if (event.repeat) {
        return;
      }
      const existingIdx = this.heldMoveDirs.findIndex((entry) => entry.code === event.code);
      if (existingIdx >= 0) {
        this.heldMoveDirs.splice(existingIdx, 1);
      }
      this.heldMoveDirs.push({ code: event.code, dir: moveDir });
      this.heldMoveCooldownSec = HOLD_MOVE_INTERVAL_SEC;
      this.dispatch({ type: 'move', dir: moveDir }, false, 0);
      return;
    }

    if (
      event.code === 'KeyI' &&
      !event.repeat &&
      !settlementOpen &&
      this.battleOutroRemainingSec <= 0 &&
      this.runState?.phase === 'battle' &&
      this.runState.battle !== null &&
      !this.isAnyModalOrPendingChoiceOpen()
    ) {
      event.preventDefault?.();
      const hasSkills = (this.currentVm.battle?.activeSkills?.length ?? 0) > 0;
      this.hud?.cycleSkillInspect?.();
      if (hasSkills) {
        this.audio.playCue('ui-click', { variant: 'focus' });
      }
      return;
    }

    if (
      (event.code === 'Tab' || event.code === 'KeyQ') &&
      this.runState?.phase === 'battle' &&
      this.runState.battle !== null
    ) {
      event.preventDefault?.();
      if (!event.repeat) {
        this.cycleBattleTarget();
      }
      return;
    }

    const input = this.mapKeyToInput(event.code, event.repeat);
    if (input !== null) {
      event.preventDefault?.();
      if (input.type === 'attempt_pact') {
        this.dispatchOrDeferInteractiveBattleAction(
          event.shiftKey === true ? { kind: 'pact', codexOnly: true } : { kind: 'pact' },
        );
        return;
      }
      if (input.type === 'restart') {
        this.handleRestartRequest(input.seed);
        return;
      }
      if (this.runState?.phase === 'battle' && this.runState.battle !== null) {
        if (input.type === 'use_skill') {
          this.dispatchOrDeferInteractiveBattleAction({
            kind: 'skill',
            skillIndex: input.skillIndex,
          });
          return;
        }
        if (input.type === 'switch_active') {
          this.dispatchOrDeferInteractiveBattleAction({
            kind: 'switch',
            memberIndex: input.memberIndex,
          });
          return;
        }
        if (input.type === 'flee') {
          this.clearDeferredBattleTurnAction(true);
          this.dispatch(input, event.repeat);
          return;
        }
      }
      this.dispatch(input, event.repeat);
    }
  }

  private isBaseCampBlocking(): boolean {
    return this.baseCampOpen || this.baseCampOverlay?.isOpen() === true;
  }

  private hasPendingRewardOffer(): boolean {
    return (
      this.runState?.pendingShrineOffer != null ||
      (this.runState?.battleRewardMode === true && this.runState.pendingBattleReward != null)
    );
  }

  private hasPendingSanctuaryOffer(state: RunState | null = this.runState): boolean {
    return (
      state !== null &&
      state.phase === 'explore' &&
      state.sanctuaryMode === true &&
      typeof state.pendingSanctuaryId === 'string' &&
      state.pendingSanctuaryId.trim().length > 0
    );
  }

  private hasPendingVaultOffer(state: RunState | null = this.runState): boolean {
    return (
      state !== null &&
      state.phase === 'explore' &&
      state.vaultMode === true &&
      typeof state.pendingVaultId === 'string' &&
      state.pendingVaultId.trim().length > 0
    );
  }

  private hasPendingAltarOffer(): boolean {
    return (
      this.runState !== null &&
      this.runState.phase === 'explore' &&
      this.runState.altarMode === true &&
      typeof this.runState.pendingAltarId === 'string' &&
      this.runState.pendingAltarId.trim().length > 0
    );
  }

  public handleAltarOfferChoice(choice: AltarChoice): void {
    this.unlockAudioIfNeeded();
    if (
      this.isPreview ||
      this.runState === null ||
      this.isBaseCampBlocking() ||
      this.codexModal?.isOpen() === true ||
      this.chronicleModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen() === true ||
      !this.hasPendingAltarOffer()
    ) {
      return;
    }
    if (choice !== 'offer' && choice !== 'leave') {
      return;
    }
    this.dispatch({ type: 'choose_altar', choice });
  }

  private hasPendingEliteTrialOffer(): boolean {
    return (
      this.runState !== null &&
      this.runState.phase === 'explore' &&
      this.runState.eliteTrialMode === true &&
      typeof this.runState.pendingEliteTrialId === 'string' &&
      this.runState.pendingEliteTrialId.trim().length > 0
    );
  }

  public handleEliteTrialChoice(choice: EliteTrialChoice): void {
    this.unlockAudioIfNeeded();
    if (
      this.isPreview ||
      this.runState === null ||
      this.isBaseCampBlocking() ||
      this.codexModal?.isOpen() === true ||
      this.chronicleModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen() === true ||
      !this.hasPendingEliteTrialOffer()
    ) {
      return;
    }
    if (choice !== 'accept' && choice !== 'leave') {
      return;
    }
    this.audio.playCue('ui-click', { variant: choice === 'leave' ? 'focus' : 'confirm' });
    this.dispatch({ type: 'choose_elite_trial', choice });
  }

  private isAnyModalOrPendingChoiceOpen(): boolean {
    return (
      this.codexModal?.isOpen() === true ||
      this.chronicleModal?.isOpen() === true ||
      this.shrineOfferModal?.isOpen() === true ||
      this.sanctuaryModal?.isOpen() === true ||
      this.vaultOfferModal?.isOpen() === true ||
      this.altarOfferModal?.isOpen() === true ||
      this.eliteTrialModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen() === true ||
      this.isBaseCampBlocking() ||
      this.pactReplaceModal?.isOpen() === true ||
      this.hasPendingRewardOffer() ||
      this.hasPendingSanctuaryOffer() ||
      this.hasPendingVaultOffer() ||
      this.hasPendingAltarOffer() ||
      this.hasPendingEliteTrialOffer()
    );
  }

  private mapKeyToInput(code: string, isRepeat: boolean): Input | null {
    if (this.isBaseCampBlocking()) {
      return null;
    }
    const phase = this.runState?.phase;
    const settlementOpen = this.settlementOverlay?.isOpen() === true;
    if (phase === 'victory' || phase === 'gameover' || settlementOpen) {
      if (!isRepeat && code === 'KeyR') {
        return { type: 'restart' };
      }
      return null;
    }

    if (this.battleOutroRemainingSec > 0 && isBattleOutroBlockedKey(code)) {
      return null;
    }

    const inBattle = phase === 'battle' && this.runState?.battle !== null;

    if (inBattle) {
      if (isRepeat) {
        return null;
      }
      const buildSkillInput = (
        slot: { readonly skillIndex: number; readonly rowTarget?: 'front' | 'back' } | undefined,
        fallbackIndex: number,
      ): Input => {
        const targetIndex = resolveSkillDispatchTargetIndex({
          ...(slot?.rowTarget !== undefined ? { skillRowTarget: slot.rowTarget } : {}),
          selectedTargetIndex: this.resolveSelectedTargetIndex(this.currentVm.battle),
          hasManualTargetSelection: this.hasManualTargetSelection,
        });
        return {
          type: 'use_skill',
          skillIndex: slot?.skillIndex ?? fallbackIndex,
          ...(targetIndex !== undefined ? { targetIndex } : {}),
        };
      };
      if (code === 'Space' || code === 'Enter' || code === 'KeyJ') {
        return buildSkillInput(this.currentVm.battle?.activeSkills?.[0], 0);
      }
      if (code === 'KeyK') {
        const activeSkills = this.currentVm.battle?.activeSkills;
        if (activeSkills !== undefined) {
          const second = activeSkills[1];
          return second !== undefined ? buildSkillInput(second, second.skillIndex) : null;
        }
        return buildSkillInput(undefined, 1);
      }
      if (code === 'KeyL') {
        const third = this.currentVm.battle?.activeSkills?.[2];
        return third !== undefined ? buildSkillInput(third, third.skillIndex) : null;
      }
      if (code === 'KeyP') {
        return { type: 'attempt_pact' };
      }
      if (code === 'Digit1' || code === 'Numpad1') {
        return { type: 'switch_active', memberIndex: 0 };
      }
      if (code === 'Digit2' || code === 'Numpad2') {
        return { type: 'switch_active', memberIndex: 1 };
      }
      if (code === 'Digit3' || code === 'Numpad3') {
        return { type: 'switch_active', memberIndex: 2 };
      }
      if (code === 'KeyF') {
        return { type: 'flee' };
      }
      if (code === 'KeyR') {
        return { type: 'restart' };
      }
      return null;
    }

    const exploreGuardBase = {
      isPreview: this.isPreview,
      phase,
      codexOpen: this.codexModal?.isOpen() === true,
      shrineOfferOpen: this.shrineOfferModal?.isOpen() === true,
      sanctuaryOpen:
        this.sanctuaryModal?.isOpen() === true ||
        this.vaultOfferModal?.isOpen() === true ||
        this.altarOfferModal?.isOpen() === true ||
        this.eliteTrialModal?.isOpen() === true,
      pactReplaceOpen: this.pactReplaceModal?.isOpen() === true,
      settlementOpen,
      hasPendingShrineOffer: this.hasPendingRewardOffer(),
      hasPendingSanctuary:
        this.hasPendingSanctuaryOffer() ||
        this.hasPendingVaultOffer() ||
        this.hasPendingAltarOffer() ||
        this.hasPendingEliteTrialOffer(),
      battleEntranceActive: this.isBattleEntranceInputLocked(),
    };
    const exploreActionAllowed = canDispatchExploreLeadSwap(exploreGuardBase);

    if (exploreActionAllowed) {
      const dir = KEY_TO_DIR[code];
      if (dir !== undefined) {
        return { type: 'move', dir };
      }
      if (code === 'Space') {
        return { type: 'wait' };
      }
    }
    if (isRepeat) {
      return null;
    }
    if (exploreActionAllowed && (code === 'KeyE' || code === 'Enter')) {
      return { type: 'interact' };
    }
    if (code === 'KeyF') {
      return { type: 'flee' };
    }
    if (code === 'KeyR') {
      return { type: 'restart' };
    }
    if (exploreActionAllowed) {
      const switchSlotIdx =
        code === 'Digit1' || code === 'Numpad1'
          ? 0
          : code === 'Digit2' || code === 'Numpad2'
            ? 1
            : code === 'Digit3' || code === 'Numpad3'
              ? 2
              : -1;
      if (
        switchSlotIdx >= 0 &&
        canDispatchExploreLeadSwap({
          ...exploreGuardBase,
          targetIndex: switchSlotIdx,
          ...(this.runState !== null
            ? {
                activeIndex: this.runState.party.activeIndex,
                members: this.runState.party.members,
              }
            : {}),
        })
      ) {
        return { type: 'switch_active', memberIndex: switchSlotIdx };
      }
    }
    return null;
  }

  private clearPendingBossCeremonies(options?: {
    readonly preserveVictoryCeremonies?: boolean;
    readonly flushVictoryCeremonies?: boolean;
  }): void {
    if (!Array.isArray(this.pendingBossCeremonies) || this.pendingBossCeremonies.length === 0) {
      return;
    }
    if (options?.preserveVictoryCeremonies === true) {
      let writeIdx = 0;
      for (let i = 0; i < this.pendingBossCeremonies.length; i += 1) {
        const entry = this.pendingBossCeremonies[i]!;
        if (entry.isVictoryCeremony === true) {
          this.pendingBossCeremonies[writeIdx] = entry;
          writeIdx += 1;
        }
      }
      this.pendingBossCeremonies.length = writeIdx;
      return;
    }
    if (options?.flushVictoryCeremonies === true) {
      const victoryCallbacks: Array<() => void> = [];
      for (let i = 0; i < this.pendingBossCeremonies.length; i += 1) {
        const entry = this.pendingBossCeremonies[i]!;
        if (entry.isVictoryCeremony === true) {
          victoryCallbacks.push(entry.run);
        }
      }
      this.pendingBossCeremonies.length = 0;
      for (let i = 0; i < victoryCallbacks.length; i += 1) {
        victoryCallbacks[i]!();
      }
      if (victoryCallbacks.length > 0) {
        this.stageDirty = true;
      }
      return;
    }
    this.pendingBossCeremonies.length = 0;
  }

  private scheduleBossCeremony(
    delayMs: number,
    run: () => void,
    options?: { readonly isVictoryCeremony?: boolean },
  ): void {
    if (!Number.isFinite(delayMs) || delayMs <= 0) {
      run();
      return;
    }
    const delaySec = Math.min(1.2, delayMs / 1000);
    if (this.pendingBossCeremonies.length >= MAX_PENDING_BOSS_CEREMONIES) {
      this.pendingBossCeremonies.shift();
    }
    this.pendingBossCeremonies.push({
      remainingSec: delaySec,
      run,
      ...(options?.isVictoryCeremony === true ? { isVictoryCeremony: true } : {}),
    });
    this.stageDirty = true;
  }

  private clearBattleOutroState(
    victoryCeremonyPolicy: 'clear' | 'preserve' | 'flush' = 'clear',
  ): void {
    if (this.battleOutroView !== null || this.battleOutroRemainingSec > 0) {
      if (victoryCeremonyPolicy === 'preserve') {
        this.clearPendingBossCeremonies({ preserveVictoryCeremonies: true });
      } else if (victoryCeremonyPolicy === 'flush') {
        this.clearPendingBossCeremonies({ flushVictoryCeremonies: true });
      } else {
        this.clearPendingBossCeremonies();
      }
    }
    this.battleOutroView = null;
    this.battleOutroRemainingSec = 0;
    this.boundOutroConvergeRemainingSec = 0;
    this.battleOutroHideFoePlate = false;
    this.boundOutroUnitIds.clear();
    this.foeTrailHpByUid.clear();
    this.foeTrailToneByUid.clear();
    this.hasActiveFoeTrail = false;
  }

  private dispatch(input: Input, isRepeat = false, glideCarryoverSec = 0): void {
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(false);
    if (this.isPreview || this.runState === null) {
      return;
    }
    this.hud?.clearSkillInspect?.();

    const prevState = this.runState;
    const prevBattleView = this.currentVm.battle;
    const hadOutro = this.battleOutroRemainingSec > 0;
    if (hadOutro) {
      this.boundOutroUnitIds.clear();
      const preserveBossVictoryOutro =
        input.type !== 'restart' &&
        (this.pendingBossCeremonies.some((entry) => entry.isVictoryCeremony) ||
          (Array.isArray(prevState.lastEvents) &&
            prevState.lastEvents.some((ev) => ev != null && ev.type === 'boss_defeated')) ||
          this.battleOutroView?.bossStage !== undefined);
      this.clearBattleOutroState(input.type === 'restart' ? 'clear' : 'preserve');
      if (!preserveBossVictoryOutro) {
        this.bossStageDirector?.reset();
        this.audio.stopAllSfx?.();
      }
      this.vfx.clear();
    }

    if (input.type === 'restart') {
      this.launchHubRun({
        ensureMeta: false,
        ...(input.seed !== undefined ? { seedOverride: input.seed } : {}),
      });
      return;
    }

    const nextState = step(prevState, input, CONTENT_PACK);
    this.runState = nextState;
    this.recordReplayTransitionAfterStep(prevState, input, nextState);
    if (
      nextState.phase !== 'battle' ||
      nextState.floor !== prevState.floor ||
      (prevState.battle !== null &&
        nextState.battle !== null &&
        nextState.battle.encounterId !== prevState.battle.encounterId)
    ) {
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
    } else if (
      prevState.phase === 'battle' &&
      prevState.battle !== null &&
      nextState.battle !== null &&
      nextState.battle.turn > prevState.battle.turn
    ) {
      this.armBattleTurnCadence(
        this.activeDispatchBattleTurnAction ?? toBattleTurnActionFromInput(input),
      );
    }
    if (
      prevState.phase === 'battle' &&
      nextState.tick > prevState.tick &&
      this.battleEntrance.isActive()
    ) {
      this.battleEntrance.reset();
      this.battleEntranceExploreSprites = [];
      this.lastSyncedBattleHudAlpha = 1;
      this.hud?.setBattleHudAlpha?.(1);
    }
    if (!this.saveWriteFailed) {
      this.saveNotice = null;
    }
    this.persistProgressAfterStep(prevState, nextState, input);
    this.updatePresentationState(input, prevState, nextState, prevBattleView, glideCarryoverSec);
    if (
      hadOutro &&
      nextState.phase === 'explore' &&
      nextState.floor === prevState.floor &&
      !nextState.lastEvents.some((ev) => ev != null && ev.type === 'floor_descended')
    ) {
      this.clearPendingBossCeremonies({ flushVictoryCeremonies: true });
    }
    this.refreshViewModel();
    this.triggerFeedbackForStep(nextState, this.currentVm, prevBattleView);
    this.syncAmbience();
    if (isRepeat) {
      // Defer canvas/WebGL texture re-upload to the Phaser RAF tick during held-key steps
      this.stageDirty = true;
    } else {
      this.stageDirty = false;
      this.frameAccumSec = 0;
      this.redrawStage();
    }
  }

  private persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void {
    const isTerminal = nextState.phase === 'victory' || nextState.phase === 'gameover';
    const wasTerminal = prevState.phase === 'victory' || prevState.phase === 'gameover';
    const stepDecision = classifyAutosaveStep(prevState, nextState, input);

    if (stepDecision.kind === 'noop') {
      return;
    }

    let anyWriteFailed = false;
    let anyWriteSucceeded = false;

    if (this.persistRun) {
      // Cancel any legacy direct timer before routing through the policy controller
      if (this.pendingRunSaveTimer !== null) {
        clearTimeout(this.pendingRunSaveTimer);
        this.pendingRunSaveTimer = null;
      }
      const controller = this.getAutosaveController();
      const prevInPersistStep = this.inPersistStep;
      const prevDeferTerminal = this.deferTerminalRunClearToWal;
      this.inPersistStep = true;
      this.deferTerminalRunClearToWal = !wasTerminal && isTerminal && this.persistMeta === true;
      let stepOutcome: AutosaveStepOutcome;
      try {
        stepOutcome = controller.handleStep(prevState, nextState, input);
      } finally {
        this.inPersistStep = prevInPersistStep;
        this.deferTerminalRunClearToWal = prevDeferTerminal;
        this.syncAutosaveDirtyFlag();
      }
      if (stepOutcome.writeOk === true) {
        this.runWriteFailed = false;
        if (!isTerminal) {
          this.hasSavedProgress = true;
          anyWriteSucceeded = true;
        } else if (!this.persistMeta) {
          anyWriteSucceeded = true;
        }
      } else if (stepOutcome.writeOk === false) {
        this.runWriteFailed = true;
        anyWriteFailed = true;
      }
    }

    const justTerminated = !wasTerminal && isTerminal;
    const settlementSourceMeta = justTerminated
      ? (this.metaProgress ?? {
          ...createDefaultMetaProgress(CONTENT_PACK),
          codex: nextState.codex,
        })
      : null;
    const settlementBaseline = justTerminated
      ? buildPreRunSettlementBaseline(
          settlementSourceMeta,
          nextState,
          this.preRunBestFloor,
          this.preRunUnlockedRelicIds,
          this.preRunUnboundStarterIds,
        )
      : null;
    if (justTerminated) {
      this.lastRunRelicsCollected = nextState.relics.length;
    }

    if (this.persistMeta) {
      const slotStorage = this.resolveActiveSlotStorage();
      if (justTerminated) {
        const committed = commitSettledRunToStorage(
          settlementBaseline,
          nextState,
          CONTENT_PACK,
          slotStorage,
          undefined,
          { useTransactionLog: this.persistRun, clearRun: this.persistRun },
        );
        this.metaProgress = committed.meta;
        this.lastRunPrevCodexCount =
          committed.meta.lastRunSummary?.codexBoundBefore ??
          (settlementBaseline !== null
            ? settlementBaseline.codex.pactedSpeciesCount
            : 0);
        this.preRunUnboundStarterIds = [];
        if (committed.metaWrite.ok) {
          this.invalidateBaseCampSaveSlotsCache();
          this.noteQuotaReplayReclaimed(committed.metaWrite);
          this.pendingTerminalSettlementBaseline = null;
          this.metaWriteFailed = false;
          const cleanupOk = this.applyTransactionalSettlementCleanupOutcome(committed);
          this.hasSavedProgress = true;
          if (cleanupOk) {
            anyWriteSucceeded = true;
          } else {
            anyWriteFailed = true;
          }
        } else {
          this.pendingTerminalSettlementBaseline = settlementBaseline;
          this.metaWriteFailed = true;
          anyWriteFailed = true;
        }
      } else {
        if (input.type === 'restart') {
          this.pendingTerminalSettlementBaseline = null;
        }
        const shouldPersistMeta =
          input.type === 'restart' ||
          hasCodexChanged(prevState.codex, nextState.codex) ||
          hasNewRelics(this.metaProgress, nextState) ||
          nextState.floor > (this.metaProgress?.bestFloor ?? 0);
        if (shouldPersistMeta) {
          this.metaProgress = mergeMetaFromRun(this.metaProgress, nextState, {
            authoritativeTotalSpecies: CONTENT_PACK.species.length,
          });
          const metaWrite = saveMetaProgress(this.metaProgress, slotStorage, undefined, {
            content: CONTENT_PACK,
          });
          if (metaWrite.ok) {
            this.invalidateBaseCampSaveSlotsCache();
            this.noteQuotaReplayReclaimed(metaWrite);
            this.metaWriteFailed = false;
            this.hasSavedProgress = true;
            anyWriteSucceeded = true;
          } else {
            this.metaWriteFailed = true;
            anyWriteFailed = true;
          }
        }
        if (input.type === 'restart') {
          this.preRunBestFloor = this.metaProgress?.bestFloor ?? 0;
          this.preRunUnlockedRelicIds = [...(this.metaProgress?.unlockedRelicIds ?? [])];
          this.preRunUnboundStarterIds = [];
        }
      }
    } else if (justTerminated) {
      this.metaProgress = settleRunToMeta(settlementBaseline, nextState, CONTENT_PACK);
      this.lastRunPrevCodexCount =
        this.metaProgress.lastRunSummary?.codexBoundBefore ??
        (settlementBaseline !== null
          ? settlementBaseline.codex.pactedSpeciesCount
          : 0);
      this.preRunUnboundStarterIds = [];
    } else if (input.type === 'restart') {
      this.preRunBestFloor = this.metaProgress?.bestFloor ?? 0;
      this.preRunUnlockedRelicIds = [...(this.metaProgress?.unlockedRelicIds ?? [])];
      this.preRunUnboundStarterIds = [];
    }

    const stillFailed = this.syncAggregateSaveWriteFailed();
    if (anyWriteFailed || stillFailed) {
      this.saveWriteFailed = true;
      if (anyWriteFailed) {
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
      }
    } else if (anyWriteSucceeded) {
      this.saveWriteFailed = false;
      this.saveNotice = null;
    }
  }

  private updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec = 0,
  ): void {
    this.pactReplacedMemberName = null;
    this.pactConditionBlockedBinding = null;
    this.pactConditionBlockedTargetUid = null;
    this.pactFailedWhisperMode = 'none';
    this.exploreLeadSwapWhisper = null;
    if (
      nextState.phase === 'battle' &&
      nextState.battle !== null &&
      nextState.lastEvents.some(
        (ev) =>
          ev != null &&
          ev.type === 'action_ignored' &&
          ev.inputType === 'attempt_pact' &&
          ev.reason === 'pact_condition_not_met',
      )
    ) {
      const battleEnemies = nextState.battle.enemies;
      const requestedIdx =
        input.type === 'attempt_pact' &&
        typeof input.targetIndex === 'number' &&
        Number.isInteger(input.targetIndex) &&
        input.targetIndex >= 0 &&
        input.targetIndex < battleEnemies.length &&
        (battleEnemies[input.targetIndex]?.hp ?? 0) > 0
          ? input.targetIndex
          : -1;
      const attemptedEnemy =
        requestedIdx >= 0
          ? (battleEnemies[requestedIdx] ?? null)
          : nextState.battle.pactTargetUid !== null
            ? (battleEnemies.find(
                (e) => e != null && e.uid === nextState.battle!.pactTargetUid && e.hp > 0,
              ) ?? null)
            : (battleEnemies.find((e) => e != null && e.hp > 0) ?? null);
      if (
        prevBattleView?.binding != null &&
        prevBattleView.binding.conditionMet === false &&
        (attemptedEnemy === null || prevBattleView.binding.targetInstanceId === attemptedEnemy.uid)
      ) {
        this.pactConditionBlockedBinding = prevBattleView.binding;
      } else if (attemptedEnemy !== null) {
        this.pactConditionBlockedTargetUid = attemptedEnemy.uid;
      }
    }
    if (
      input.type === 'attempt_pact' &&
      nextState.phase === 'battle' &&
      nextState.battle !== null &&
      nextState.lastEvents.some(
        (ev) => ev != null && ev.type === 'pact_resolved' && !ev.succeeded,
      )
    ) {
      const validNextPartyCount = Array.isArray(nextState.party.members)
        ? nextState.party.members.filter((m) => m != null).length
        : 0;
      if (nextState.battle.pactAttempts >= nextState.battle.maxPactAttempts) {
        this.pactFailedWhisperMode = 'exhausted';
      } else if (
        input.replaceSlotIndex === -1 &&
        validNextPartyCount >= nextState.party.maxSize
      ) {
        this.pactFailedWhisperMode = 'codex_retry';
      } else {
        this.pactFailedWhisperMode = 'failed';
      }
    }
    if (
      prevState.phase === 'explore' &&
      nextState.phase === 'explore' &&
      input.type === 'switch_active'
    ) {
      const switchedEv = nextState.lastEvents.find((ev) => ev != null && ev.type === 'active_switched');
      if (switchedEv !== undefined && switchedEv.type === 'active_switched') {
        const newLead = nextState.party.members[switchedEv.toIndex];
        if (newLead != null && newLead.hp > 0) {
          const leadSpecies = CONTENT_PACK.species.find((s) => s.id === newLead.speciesId);
          this.exploreLeadSwapWhisper = formatExploreLeadSwapWhisper(
            leadSpecies?.name ?? newLead.speciesId,
            newLead.element,
            nextState.tick,
          );
        }
      }
    }
    const descended = nextState.lastEvents.some((ev) => ev != null && ev.type === 'floor_descended');
    const nextHasPendingBattleReward =
      nextState.battleRewardMode === true && nextState.pendingBattleReward != null;
    const nextHasPendingSanctuary = this.hasPendingSanctuaryOffer(nextState);
    const nextHasPendingVault = this.hasPendingVaultOffer(nextState);
    const nextHasPendingAltar =
      nextState.phase === 'explore' &&
      nextState.altarMode === true &&
      typeof nextState.pendingAltarId === 'string' &&
      nextState.pendingAltarId.trim().length > 0;
    const nextHasPendingEliteTrial =
      nextState.phase === 'explore' &&
      nextState.eliteTrialMode === true &&
      typeof nextState.pendingEliteTrialId === 'string' &&
      nextState.pendingEliteTrialId.trim().length > 0;
    if (input.type === 'restart' || descended) {
      this.bossCoachDismissed = false;
      this.pactReplaceModal?.close();
      this.clearHeldMovement();
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
      this.chasingTrails.clear();
      this.encounterGlides.clear();
      this.pactedEncounterIds.clear();
      this.activeBattleEncounterId = null;
      this.lastEncounterInitiatedBy = null;
      this.selectedTargetIndex = 0;
      this.hasManualTargetSelection = false;
      this.stageSwitchLockRemainingSec = 0;
      this.clearBattleStageHover(false);
      this.playerGlideFrom = null;
      this.playerGlideTo = null;
      this.playerGlideElapsedSec = 0;
      this.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
      this.playerGlideLinear = false;
      this.playerWallBump = null;
      this.shrineBurst = null;
      this.trapBurst = null;
      this.clearBattleOutroState();
      this.relicToast = null;
      this.relicToastRemainingSec = 0;
      this.battleBackdropKey = '';
      this.pendingBattleBackdropPrebake = false;
      for (const badgeCanvas of this.railSpriteCache.values()) {
        badgeCanvas.width = 0;
        badgeCanvas.height = 0;
      }
      this.railSpriteCache.clear();
      this.releaseSettlementBackdropCanvas();
      this.clearTransientFloorAndBattleRefs();
      this.battleBackdropDungeonRef = null;
      this.battleBackdropSecretRoomsRef = undefined;
      this.prewarmedFloorTag = '';
      this.tideSurgeBurst = null;
      this.altarBurst = null;
      this.secretRevealBurst = null;
      this.clearExploreClickTileFeedback();
      this.clearExploreAutoWalkPath(false);
      this.clearExploreHoverPreview(false);
      if (input.type === 'restart') {
        this.baseCampOpen = false;
        this.openBaseCampOnCreate = false;
        this.baseCampSaveSlotNotice = null;
        this.invalidateBaseCampSaveSlotsCache();
      }
      this.audio.stopAllSfx?.();
      this.battleEntrance.reset();
      this.bossStageDirector.reset();
      this.clearPendingBossCeremonies();
      this.battleEntranceExploreVm = null;
      this.battleEntranceExploreDungeonView = null;
      this.battleEntranceExploreSprites = [];
      this.lastSyncedBattleHudAlpha = 1;
      this.pendingBattleStartFeedback = null;
      this.vfx.clear();
      this.prewarmFloorAssets();
    } else {
      // Validate active explore auto-walk BEFORE configuring step glide so any interrupted
      // step cancels cleanly, eases to a stop, and draws zero stale breadcrumbs.
      if (this.hasActiveExploreAutoWalk()) {
        let shouldCancelAutoWalk =
          input.type !== 'move' ||
          nextState.phase !== 'explore' ||
          nextState.dungeon == null ||
          nextState.dungeon.playerPos == null ||
          nextState.floor !== this.exploreAutoWalkRunFloor ||
          nextState.dungeon.floorIndex !== this.exploreAutoWalkFloor ||
          nextState.pendingShrineOffer != null ||
          nextHasPendingBattleReward ||
          nextHasPendingSanctuary ||
          nextHasPendingVault ||
          nextHasPendingAltar ||
          nextHasPendingEliteTrial ||
          nextState.dungeon.playerPos.x !== this.exploreAutoWalkExpectedX ||
          nextState.dungeon.playerPos.y !== this.exploreAutoWalkExpectedY;

        if (!shouldCancelAutoWalk && Array.isArray(nextState.lastEvents)) {
          for (let i = 0; i < nextState.lastEvents.length; i += 1) {
            const ev = nextState.lastEvents[i];
            if (ev == null) {
              continue;
            }
            if (
              ev.type === 'encounter_triggered' ||
              ev.type === 'trap_triggered' ||
              ev.type === 'corrode_tide_surge' ||
              ev.type === 'move_blocked' ||
              ev.type === 'action_ignored' ||
              ev.type === 'floor_descended' ||
              ev.type === 'phase_changed' ||
              ev.type === 'shrine_claimed' ||
              ev.type === 'sanctuary_entered' ||
              ev.type === 'vault_entered' ||
              ev.type === 'altar_entered' ||
              ev.type === 'elite_trial_entered' ||
              ev.type === 'secret_room_revealed' ||
              ev.type === 'secret_room_claimed' ||
              ev.type === 'unit_fainted' ||
              ev.type === 'status_damage'
            ) {
              shouldCancelAutoWalk = true;
              break;
            }
          }
        }

        if (!shouldCancelAutoWalk) {
          const prevMembers = prevState.party?.members;
          const nextMembers = nextState.party?.members;
          if (Array.isArray(prevMembers) && Array.isArray(nextMembers)) {
            let prevTotalHp = 0;
            for (let i = 0; i < prevMembers.length; i += 1) {
              const m = prevMembers[i];
              if (m != null && Number.isFinite(m.hp)) {
                prevTotalHp += m.hp;
              }
            }
            let nextTotalHp = 0;
            for (let i = 0; i < nextMembers.length; i += 1) {
              const m = nextMembers[i];
              if (m != null && Number.isFinite(m.hp)) {
                nextTotalHp += m.hp;
              }
            }
            if (nextTotalHp < prevTotalHp) {
              shouldCancelAutoWalk = true;
            }
          }
        }

        if (shouldCancelAutoWalk) {
          this.clearExploreAutoWalkPath();
        }
      }

      if (
        prevState.phase === 'explore' &&
        nextState.phase === 'explore' &&
        nextState.pendingShrineOffer == null &&
        !nextHasPendingBattleReward &&
        !nextHasPendingSanctuary &&
        !nextHasPendingVault &&
        !nextHasPendingAltar &&
        !nextHasPendingEliteTrial &&
        manhattan(prevState.dungeon.playerPos, nextState.dungeon.playerPos) === 1
      ) {
        // Chain smoothly from the currently drawn visual position and lock velocity <= 1 / PLAYER_STEP_GLIDE_SEC
        const curVisual = this.getCurrentPlayerVisualPos(prevState.dungeon.playerPos);
        const segDist = Math.hypot(
          nextState.dungeon.playerPos.x - curVisual.x,
          nextState.dungeon.playerPos.y - curVisual.y,
        );
        const glideDurationSec =
          segDist > 1.001 ? PLAYER_STEP_GLIDE_SEC * segDist : PLAYER_STEP_GLIDE_SEC;
        const hasHeldDirs = Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0;
        const continuousWalk = hasHeldDirs || this.hasActiveExploreAutoWalk();
        this.playerWallBump = null;
        this.playerGlideFrom = { x: curVisual.x, y: curVisual.y };
        this.playerGlideTo = { ...nextState.dungeon.playerPos };
        this.playerGlideDurationSec = glideDurationSec;
        this.playerGlideElapsedSec = clamp(glideCarryoverSec, 0, glideDurationSec * 0.5);
        this.playerGlideLinear = continuousWalk;
        if (continuousWalk && glideDurationSec > PLAYER_STEP_GLIDE_SEC + 0.0005) {
          const syncedCooldownSec = Math.max(0.02, glideDurationSec - this.playerGlideElapsedSec);
          if (hasHeldDirs) {
            this.heldMoveCooldownSec = syncedCooldownSec;
          }
          if (this.hasActiveExploreAutoWalk()) {
            this.exploreAutoWalkCooldownSec = syncedCooldownSec;
          }
        }
      } else if (
        nextState.phase !== 'explore' ||
        nextState.pendingShrineOffer != null ||
        nextHasPendingBattleReward ||
        nextHasPendingSanctuary ||
        nextHasPendingVault ||
        nextHasPendingAltar ||
        nextHasPendingEliteTrial ||
        !samePoint(prevState.dungeon.playerPos, nextState.dungeon.playerPos)
      ) {
        if (
          nextState.phase !== 'explore' ||
          nextState.pendingShrineOffer != null ||
          nextHasPendingBattleReward ||
          nextHasPendingSanctuary ||
          nextHasPendingVault ||
          nextHasPendingAltar ||
          nextHasPendingEliteTrial
        ) {
          this.clearHeldMovement();
          this.encounterGlides.clear();
          this.playerWallBump = null;
          this.shrineBurst = null;
          this.trapBurst = null;
          this.tideSurgeBurst = null;
          this.altarBurst = null;
          this.secretRevealBurst = null;
          this.clearExploreClickTileFeedback();
          this.clearExploreAutoWalkPath(false);
          this.clearExploreHoverPreview(false);
        }
        this.playerGlideFrom = null;
        this.playerGlideTo = null;
        this.playerGlideElapsedSec = 0;
        this.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
        this.playerGlideLinear = false;
      }
    }

    // Seed enemy trailing damage bars from pre-step HP so damage chunks slide down smoothly
    const calmStimulus = this.reducedMotion || this.reducedStimulus;
    if (calmStimulus) {
      this.foeTrailHpByUid.clear();
      this.foeTrailToneByUid.clear();
      this.hasActiveFoeTrail = false;
    } else if (prevBattleView !== null && nextState.phase === 'battle' && nextState.battle !== null) {
      const corrodeTickedUids = new Set<string>();
      for (const ev of nextState.lastEvents) {
        if (ev && ev.type === 'status_damage' && ev.statusId === 'corrode' && ev.damage > 0) {
          corrodeTickedUids.add(ev.targetUid);
        }
      }
      for (const prevFoe of prevBattleView.foes) {
        const existingTrail = this.foeTrailHpByUid.get(prevFoe.instanceId);
        const prevHp = safeInt(prevFoe.hp, 0);
        if (existingTrail === undefined || prevHp > existingTrail) {
          this.foeTrailHpByUid.set(prevFoe.instanceId, prevHp);
        }
        this.foeTrailToneByUid.set(
          prevFoe.instanceId,
          corrodeTickedUids.has(prevFoe.instanceId) ? 'corrode' : 'hit',
        );
      }
      this.hasActiveFoeTrail = true;
    } else if (nextState.phase === 'battle' && nextState.battle !== null) {
      this.foeTrailHpByUid.clear();
      this.foeTrailToneByUid.clear();
      for (const foe of nextState.battle.enemies) {
        if (foe == null) {
          continue;
        }
        this.foeTrailHpByUid.set(foe.uid, safeInt(foe.hp, 0));
      }
      this.hasActiveFoeTrail = false;
    } else {
      if (this.battleOutroView === null) {
        this.foeTrailHpByUid.clear();
        this.foeTrailToneByUid.clear();
      }
      this.hasActiveFoeTrail = false;
    }

    const hasRelicGrantEvent =
      nextState.relics.length > prevState.relics.length &&
      nextState.lastEvents.some(
        (ev) =>
          ev != null &&
          (ev.type === 'shrine_claimed' ||
            (nextState.vaultMode === true && ev.type === 'vault_resolved') ||
            (nextState.secretRoomMode === true && ev.type === 'secret_room_claimed') ||
            (nextState.altarMode === true &&
              ev.type === 'altar_resolved' &&
              ev.effect === 'charge_and_relic') ||
            (nextState.eliteTrialMode === true &&
              ev.type === 'elite_trial_resolved' &&
              ev.choice === 'accept' &&
              typeof ev.relicId === 'string' &&
              ev.relicId.length > 0) ||
            (ev.type === 'boss_defeated' && ev.relicRewardGranted)),
      );
    if (hasRelicGrantEvent) {
      const bossDefeatEv = nextState.lastEvents.find(
        (ev) =>
          ev != null &&
          ev.type === 'boss_defeated' &&
          ev.relicRewardGranted &&
          typeof ev.relicId === 'string' &&
          ev.relicId.length > 0,
      );
      const vaultRelicEv =
        nextState.vaultMode === true
          ? nextState.lastEvents.find(
              (ev) =>
                ev != null &&
                ev.type === 'vault_resolved' &&
                typeof ev.relicId === 'string' &&
                ev.relicId.length > 0,
            )
          : undefined;
      const altarRelicEv =
        nextState.altarMode === true
          ? nextState.lastEvents.find(
              (ev) =>
                ev != null &&
                ev.type === 'altar_resolved' &&
                ev.effect === 'charge_and_relic' &&
                typeof ev.relicId === 'string' &&
                ev.relicId.length > 0,
            )
          : undefined;
      const eliteTrialRelicEv =
        nextState.eliteTrialMode === true
          ? nextState.lastEvents.find(
              (ev) =>
                ev != null &&
                ev.type === 'elite_trial_resolved' &&
                ev.choice === 'accept' &&
                typeof ev.relicId === 'string' &&
                ev.relicId.length > 0,
            )
          : undefined;
      const secretRoomRelicEv =
        nextState.secretRoomMode === true
          ? nextState.lastEvents.find(
              (ev) =>
                ev != null &&
                ev.type === 'secret_room_claimed' &&
                typeof ev.relicId === 'string' &&
                ev.relicId.length > 0,
            )
          : undefined;
      const gainedId =
        (bossDefeatEv?.type === 'boss_defeated' ? bossDefeatEv.relicId : undefined) ??
        (vaultRelicEv?.type === 'vault_resolved' ? vaultRelicEv.relicId : undefined) ??
        (altarRelicEv?.type === 'altar_resolved' ? altarRelicEv.relicId : undefined) ??
        (eliteTrialRelicEv?.type === 'elite_trial_resolved'
          ? eliteTrialRelicEv.relicId
          : undefined) ??
        (secretRoomRelicEv?.type === 'secret_room_claimed'
          ? secretRoomRelicEv.relicId
          : undefined) ??
        nextState.relics[nextState.relics.length - 1]?.id;
      if (gainedId !== undefined) {
        const def = CONTENT_PACK.relics.find((r) => r.id === gainedId);
        this.relicToast = {
          id: gainedId,
          name: def?.name ?? gainedId,
          category: def?.category ?? 'combat',
          upside: def?.upsideSummary ?? '遗物增益生效中',
          downside: def?.downsideSummary ?? '无额外代价',
          totalRelics: nextState.relics.length,
        };
        this.relicToastRemainingSec = RELIC_TOAST_DURATION_SEC;
      }
    } else if (
      nextState.phase === 'gameover' ||
      (prevState.phase === 'explore' && nextState.phase !== 'explore') ||
      this.relicToastRemainingSec <= 0
    ) {
      this.relicToast = null;
      this.relicToastRemainingSec = 0;
    }

    if (nextState.battle !== null) {
      if (prevState.battle?.encounterId !== nextState.battle.encounterId) {
        this.bossCoachDismissed = false;
      }
      this.activeBattleEncounterId = nextState.battle.encounterId;
    }

    let pactSucceeded = false;
    let hadBattleFinishStrike = false;
    let hadFlee = false;
    for (const ev of nextState.lastEvents) {
      if (!ev || typeof ev.type !== 'string') {
        continue;
      }
      if (ev.type === 'move_blocked') {
        if (!calmStimulus && nextState.phase === 'explore') {
          const vec = DIR_VECTOR[ev.dir];
          this.playerWallBump = {
            dx: vec.dx,
            dy: vec.dy,
            elapsedSec: 0,
            durationSec: WALL_BUMP_DURATION_SEC,
          };
        }
      } else if (ev.type === 'shrine_claimed') {
        if (!this.reducedMotion && nextState.phase === 'explore' && nextState.pendingShrineOffer == null) {
          this.shrineBurst = {
            x: nextState.dungeon.playerPos.x,
            y: nextState.dungeon.playerPos.y,
            elapsedSec: 0,
            durationSec: this.reducedStimulus
              ? SHRINE_BURST_REDUCED_DURATION_SEC
              : SHRINE_BURST_DURATION_SEC,
          };
        }
      } else if (
        ((nextState.sanctuaryMode === true && ev.type === 'sanctuary_resolved') ||
          (nextState.vaultMode === true && ev.type === 'vault_resolved')) &&
        ev.choice !== 'leave'
      ) {
        if (!this.reducedMotion && nextState.phase === 'explore') {
          this.shrineBurst = {
            x: nextState.dungeon.playerPos.x,
            y: nextState.dungeon.playerPos.y,
            elapsedSec: 0,
            durationSec: this.reducedStimulus
              ? SHRINE_BURST_REDUCED_DURATION_SEC
              : SHRINE_BURST_DURATION_SEC,
          };
        }
      } else if (ev.type === 'secret_room_revealed') {
        if (nextState.secretRoomMode === true) {
          this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSecretRoomsRef = undefined;
          this.settlementBackdropKey = '';
          if (
            !this.reducedMotion &&
            nextState.phase === 'explore' &&
            Number.isFinite(ev.crackedWallPos?.x) &&
            Number.isFinite(ev.crackedWallPos?.y)
          ) {
            this.secretRevealBurst = {
              x: ev.crackedWallPos.x,
              y: ev.crackedWallPos.y,
              elapsedSec: 0,
              durationSec: this.reducedStimulus
                ? SECRET_REVEAL_BURST_REDUCED_DURATION_SEC
                : SECRET_REVEAL_BURST_DURATION_SEC,
            };
          }
        }
      } else if (ev.type === 'secret_room_claimed') {
        if (nextState.secretRoomMode === true) {
          this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSecretRoomsRef = undefined;
          this.settlementBackdropKey = '';
          if (!this.reducedMotion && nextState.phase === 'explore') {
            const bx = Number.isFinite(ev.pos?.x) ? ev.pos.x : nextState.dungeon.playerPos.x;
            const by = Number.isFinite(ev.pos?.y) ? ev.pos.y : nextState.dungeon.playerPos.y;
            this.shrineBurst = {
              x: bx,
              y: by,
              elapsedSec: 0,
              durationSec: this.reducedStimulus
                ? SHRINE_BURST_REDUCED_DURATION_SEC
                : SHRINE_BURST_DURATION_SEC,
            };
          }
        }
      } else if (ev.type === 'encounter_moved') {
        if (nextState.phase === 'explore') {
          const curEncVis = this.getEncounterVisualPos(ev.encounterId, ev.from);
          this.encounterGlides.set(ev.encounterId, {
            fromX: curEncVis.x,
            fromY: curEncVis.y,
            toX: ev.to.x,
            toY: ev.to.y,
            elapsedSec: clamp(glideCarryoverSec, 0, ENCOUNTER_STEP_GLIDE_SEC * 0.5),
            durationSec: ENCOUNTER_STEP_GLIDE_SEC,
            linear:
              (Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0) ||
              this.hasActiveExploreAutoWalk(),
          });
        }
        if (ev.aiState === 'chasing') {
          const existing = this.chasingTrails.get(ev.encounterId) ?? [];
          const trail = [...existing];
          const lastPoint = trail[trail.length - 1];
          if (lastPoint === undefined || !samePoint(lastPoint, ev.from)) {
            trail.push(ev.from);
          }
          trail.push(ev.to);
          const trimmed =
            trail.length > MAX_TRAIL_POINTS
              ? trail.slice(trail.length - MAX_TRAIL_POINTS)
              : trail;
          this.chasingTrails.set(ev.encounterId, trimmed);
        } else {
          this.chasingTrails.delete(ev.encounterId);
        }
      } else if (ev.type === 'encounter_triggered') {
        this.lastEncounterInitiatedBy = ev.initiatedBy;
        this.activeBattleEncounterId = ev.encounterId;
        this.selectedTargetIndex = 0;
        this.hasManualTargetSelection = false;
      } else if (ev.type === 'pact_resolved' && ev.succeeded) {
        pactSucceeded = true;
        if (this.activeBattleEncounterId !== null) {
          this.pactedEncounterIds.add(this.activeBattleEncounterId);
        }
        const nextUids = new Set(nextState.party.members.filter((m) => m != null).map((m) => m.uid));
        const replaced = prevState.party.members.find((m) => m != null && !nextUids.has(m.uid));
        if (replaced !== undefined) {
          const sp = CONTENT_PACK.species.find((s) => s.id === replaced.speciesId);
          this.pactReplacedMemberName = sp?.name ?? replaced.speciesId;
        }
      } else if (
        ev.type === 'unit_fainted' ||
        ev.type === 'attack_resolved' ||
        ev.type === 'status_damage'
      ) {
        hadBattleFinishStrike = true;
      } else if (ev.type === 'fled') {
        hadFlee = true;
      }
    }

    if (prevState.phase !== 'battle' && nextState.phase === 'battle') {
      this.vfx.clear();
      this.audio?.stopAllSfx?.();
      this.clearPendingBossCeremonies();
    }

    if (
      !this.isPreview &&
      prevState.phase === 'explore' &&
      nextState.phase === 'battle' &&
      nextState.battle !== null
    ) {
      const prevDungeon = prevState.dungeon;
      const trialId = nextState.battle.eliteTrialId ?? this.activeBattleEncounterId;
      const matchedTrial =
        trialId !== null && Array.isArray(prevDungeon.eliteTrials)
          ? prevDungeon.eliteTrials.find((t) => t != null && t.id === trialId)
          : undefined;
      const prevEncounters = Array.isArray(prevDungeon.encounters) ? prevDungeon.encounters : [];
      const triggeredEnc =
        matchedTrial !== undefined
          ? undefined
          : (this.activeBattleEncounterId !== null
              ? prevEncounters.find((e) => e != null && e.id === this.activeBattleEncounterId)
              : undefined) ??
            prevEncounters
              .filter((e) => e != null && !e.resolved && e.pos != null)
              .sort(
                (a, b) =>
                  manhattan(a.pos, prevDungeon.playerPos) - manhattan(b.pos, prevDungeon.playerPos),
              )[0];
      const enemyWorldPos: Point =
        matchedTrial?.pos ?? triggeredEnc?.pos ?? nextState.dungeon.playerPos;
      const leadSpeciesId =
        matchedTrial !== undefined
          ? (nextState.battle.enemies[0]?.speciesId ?? '')
          : (triggeredEnc?.speciesId ?? nextState.battle.enemies[0]?.speciesId ?? '');
      const leadSpecies = CONTENT_PACK.species.find((sp) => sp.id === leadSpeciesId);
      const exploreSprites: StageEncounterSprite[] = [];
      for (const enc of prevEncounters) {
        if (enc == null || enc.resolved || enc.pos == null) continue;
        const isVis =
          prevDungeon.visible[enc.pos.y * prevDungeon.width + enc.pos.x] === true ||
          enc.id === triggeredEnc?.id;
        if (!isVis) continue;
        exploreSprites.push({
          id: enc.id,
          speciesId: enc.speciesId,
          pos: enc.pos,
          tier: enc.tier,
          chasing: enc.aiState === 'chasing',
        });
      }
      this.battleEntranceExploreVm = this.currentVm;
      this.battleEntranceExploreDungeonView = this.stageDungeonView;
      this.battleEntranceExploreSprites = exploreSprites;
      this.pendingBattleStartFeedback = null;
      this.clearBattleStageHover(false);
      this.clearDeferredBattleTurnAction(true);
      this.stageSwitchLockRemainingSec = 0;
      this.bossStageDirector.reset();
      this.vfx.clearPendingExternalFlashes?.();
      this.battleEntrance.start({
        isBoss: nextState.battle.isBoss,
        reducedMotion: this.reducedMotion,
        enemyWorldPos,
        playerWorldPos: prevDungeon.playerPos,
        ...(leadSpecies?.name !== undefined ? { enemyName: leadSpecies.name } : {}),
        seed: nextState.seed + nextState.tick,
      });
      this.pendingBattleBackdropPrebake = this.battleBackdropCanvas !== null;
    }

    if (nextState.phase !== 'battle') {
      this.pendingBattleBackdropPrebake = false;
      this.bossCoachDismissed = false;
      this.battleEntrance.reset();
      if (prevState.phase === 'battle') {
        const keepVictoryBossBanner =
          nextState.phase !== 'gameover' &&
          nextState.lastEvents.some((ev) => ev != null && ev.type === 'boss_defeated');
        const keepUltWipeBanner =
          nextState.phase === 'gameover' &&
          nextState.lastEvents.some((ev) => ev != null && ev.type === 'boss_ultimate_unleashed');
        if (!keepVictoryBossBanner) {
          this.clearPendingBossCeremonies();
        }
        if (!keepVictoryBossBanner && !keepUltWipeBanner) {
          this.bossStageDirector.reset();
          this.vfx.clearPendingExternalFlashes?.();
        }
      } else if (nextState.phase === 'gameover' || nextState.phase === 'victory') {
        this.clearPendingBossCeremonies();
        this.bossStageDirector.reset();
        this.vfx.clearPendingExternalFlashes?.();
      }
      this.battleEntranceExploreVm = null;
      this.battleEntranceExploreDungeonView = null;
      this.battleEntranceExploreSprites = [];
      this.lastSyncedBattleHudAlpha = 1;
      this.pendingBattleStartFeedback = null;
      this.pactReplaceModal?.close();
      this.lastEncounterInitiatedBy = null;
      this.activeBattleEncounterId = null;
      this.selectedTargetIndex = 0;
      this.hasManualTargetSelection = false;
      this.stageSwitchLockRemainingSec = 0;
      const keepOutro =
        prevBattleView !== null &&
        nextState.phase === 'explore' &&
        !hadFlee &&
        (nextState.pendingBattleReward == null || nextState.pendingBattleReward.source === 'boss') &&
        (pactSucceeded || hadBattleFinishStrike);
      if (keepOutro) {
        const closingEvents = projectSimBattleEvents(
          nextState.lastEvents,
          nextState.tick,
          nextState.party.members,
        );
        if (closingEvents.length > 0) {
          const faintedUids = new Set<string>();
          for (const ev of nextState.lastEvents) {
            if (ev != null && ev.type === 'unit_fainted') {
              faintedUids.add(ev.uid);
            }
          }
          // Update outro snapshot so fainted combatants immediately reflect hp: 0 / shield: 0
          // (allowing trailing HP bar drain + seamless defeat_fade -> fainted silhouette with zero pop-back)
          const outroFoes = prevBattleView.foes.map((u) =>
            faintedUids.has(u.instanceId) ? { ...u, hp: 0, shield: 0 } : u,
          );
          const outroAllies = prevBattleView.allies.map((u) =>
            faintedUids.has(u.instanceId) ? { ...u, hp: 0, shield: 0 } : u,
          );
          if (!calmStimulus && faintedUids.size > 0) {
            for (const prevFoe of prevBattleView.foes) {
              if (faintedUids.has(prevFoe.instanceId)) {
                this.foeTrailHpByUid.set(prevFoe.instanceId, safeInt(prevFoe.hp, 0));
                this.foeTrailToneByUid.set(prevFoe.instanceId, 'hit');
              }
            }
            this.hasActiveFoeTrail = true;
          } else {
            this.foeTrailHpByUid.clear();
            this.foeTrailToneByUid.clear();
            this.hasActiveFoeTrail = false;
          }
          const bossFoeUid = prevBattleView.foes.find((u) => u.isBoss)?.instanceId ?? prevBattleView.foes[0]?.instanceId ?? '';
          const outroBossStage =
            prevBattleView.bossStage !== undefined && faintedUids.has(bossFoeUid)
              ? { ...prevBattleView.bossStage, hp: 0, shield: 0, charge: null }
              : prevBattleView.bossStage;
          this.battleOutroView = {
            ...prevBattleView,
            allies: outroAllies,
            foes: outroFoes,
            recentEvents: closingEvents,
            ...(outroBossStage !== undefined ? { bossStage: outroBossStage } : {}),
          };
          let sawAttemptBeforeSuccess = false;
          let hasStagedBindConverge = false;
          for (const cEv of closingEvents) {
            if (cEv.kind === 'bind_attempt') {
              sawAttemptBeforeSuccess = true;
            } else if (cEv.kind === 'bind_success' && sawAttemptBeforeSuccess) {
              hasStagedBindConverge = true;
              break;
            }
          }
          const bindDelayMs = this.reducedMotion ? 160 : 440;
          this.boundOutroConvergeRemainingSec =
            pactSucceeded && hasStagedBindConverge ? bindDelayMs / 1000 : 0;
          this.battleOutroRemainingSec = pactSucceeded
            ? hasStagedBindConverge
              ? this.reducedMotion
                ? 0.62
                : this.reducedStimulus
                  ? 0.96
                  : 1.18
              : this.reducedMotion
                ? 0.46
                : this.reducedStimulus
                  ? 0.64
                  : 0.82
            : this.reducedMotion
              ? 0.42
              : this.reducedStimulus
                ? 0.56
                : 0.74;
          this.battleOutroHideFoePlate = pactSucceeded;
          this.clearBattleStageHover(false);
          this.stageSwitchLockRemainingSec = 0;
          this.boundOutroUnitIds.clear();
          if (pactSucceeded) {
            for (const cEv of closingEvents) {
              if (
                (cEv.kind === 'bind_success' || cEv.kind === 'bind_attempt') &&
                cEv.targetId !== null
              ) {
                this.boundOutroUnitIds.add(cEv.targetId);
              }
            }
            if (this.boundOutroUnitIds.size === 0 && prevBattleView.binding?.targetInstanceId) {
              this.boundOutroUnitIds.add(prevBattleView.binding.targetInstanceId);
            }
          }
        } else {
          this.clearBattleOutroState();
          this.vfx.clear();
          this.audio?.stopAllSfx?.();
        }
      } else {
        const hadBattleOrOutro =
          prevState.phase === 'battle' ||
          prevBattleView !== null ||
          this.battleOutroView !== null;
        const enteredTerminalPhase =
          prevState.phase !== nextState.phase &&
          (nextState.phase === 'gameover' || nextState.phase === 'victory');
        this.clearBattleOutroState();
        if (hadBattleOrOutro || enteredTerminalPhase) {
          this.vfx?.clear?.();
          this.audio?.stopAllSfx?.();
        }
      }
    }

    const activeChasingIds = new Set<string>();
    if (Array.isArray(nextState.dungeon.encounters)) {
      for (const enc of nextState.dungeon.encounters) {
        if (enc != null && !enc.resolved && enc.aiState === 'chasing') {
          activeChasingIds.add(enc.id);
        }
      }
    }
    for (const trailId of this.chasingTrails.keys()) {
      if (!activeChasingIds.has(trailId)) {
        this.chasingTrails.delete(trailId);
      }
    }
  }

  private clearFeedbackScratch(): void {
    this.scratchPrevPos.clear();
    this.scratchPrevElem.clear();
    this.scratchPrevBoss.clear();
    this.scratchPrevShield.clear();
    this.scratchNextPos.clear();
    this.scratchNextElem.clear();
    this.scratchNextBoss.clear();
    this.scratchNextShield.clear();
    this.scratchMergedElem.clear();
    this.scratchFaintedOrRemovedUids.clear();
    this.scratchFoeUids.clear();
    this.scratchLastHitBeatByUid.clear();
    this.scratchLastHitDelayMsByUid.clear();
    this.scratchDefeatDelayByUid.clear();
    this.scratchBossUltDelayByUid.clear();
    this.scratchBossUltSkillIds.clear();
    this.scratchWeaknessCueKeys.clear();
    this.scratchPierceHitsSeenByCastKey.clear();
    this.scratchMultiHitCountByKey.clear();
    this.scratchMultiHitSeenByKey.clear();
    this.scratchPreMultiHitSeenByKey.clear();
    this.scratchCalmMultiHitBestIdxByKey.clear();
    this.scratchCalmMultiHitBestRankByKey.clear();
    this.scratchAoeWaveBestIdxByKey.clear();
    this.scratchAoeWaveBestRankByKey.clear();
    this.scratchDeferredAudioBeats.clear();
    this.scratchDeferredAoeWaveSfx.length = 0;
    this.scratchAoeTargetCountByKey.clear();
    this.scratchAoeTargetIdxByKey.clear();
    this.scratchAoeFarthestPosByKey.clear();
    this.scratchAoeFarthestDistSqByKey.clear();
    this.scratchAoeAudioEmittedKeys.clear();
  }

  private flushDeferredAoeWaveSfx(): void {
    const count = this.scratchDeferredAoeWaveSfx.length;
    if (count === 0) {
      return;
    }
    if (count > 1) {
      this.scratchDeferredAoeWaveSfx.sort(compareDeferredBeatAudio);
    }
    for (let i = 0; i < count; i += 1) {
      const entry = this.scratchDeferredAoeWaveSfx[i];
      if (entry === undefined) continue;
      if (entry.kind === 'elemental') {
        this.audio.playElementalCombatSfx(entry.params);
      } else {
        this.audio.playBattleEvent(entry.battleEv, entry.element, entry.audioDelaySec);
      }
    }
    this.scratchDeferredAoeWaveSfx.length = 0;
  }

  private populateBattleUnitScratch(
    battle: BattleView | null,
    posOut: Map<string, Point2D>,
    elemOut: Map<string, ElementId>,
    bossOut: Set<string>,
    shieldOut: Map<string, number>,
    foeUidsOut?: Set<string>,
  ): void {
    if (battle === null) {
      return;
    }
    const { allies, foes } = resolveBattleUnits(battle);
    for (let i = 0; i < allies.length; i += 1) {
      const entry = allies[i];
      if (entry === undefined) continue;
      posOut.set(entry.unit.instanceId, entry.pos);
      elemOut.set(entry.unit.instanceId, entry.unit.element);
      shieldOut.set(entry.unit.instanceId, entry.unit.shield);
    }
    for (let i = 0; i < foes.length; i += 1) {
      const entry = foes[i];
      if (entry === undefined) continue;
      posOut.set(entry.unit.instanceId, entry.pos);
      elemOut.set(entry.unit.instanceId, entry.unit.element);
      shieldOut.set(entry.unit.instanceId, entry.unit.shield);
      foeUidsOut?.add(entry.unit.instanceId);
      if (entry.unit.isBoss) {
        bossOut.add(entry.unit.instanceId);
      }
    }
  }

  private shouldUsePrevPosForUnit(
    uid: string | null,
    prevBattleView: BattleView | null,
    passedSwap: boolean,
    hadPactSuccess: boolean,
    foeFaintedInStep: boolean,
  ): boolean {
    if (prevBattleView === null) {
      return false;
    }
    if (!passedSwap || hadPactSuccess) {
      return true;
    }
    if (uid !== null) {
      if (this.scratchFaintedOrRemovedUids.has(uid)) {
        return true;
      }
      if (foeFaintedInStep && this.scratchFoeUids.has(uid)) {
        return true;
      }
    }
    return false;
  }

  private triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush = false,
  ): void {
    this.clearFeedbackScratch();
    this.audio.setReducedStimulus(this.reducedMotion || this.reducedStimulus);
    try {
      let playedBattleAudio = false;
      let playedBossGong = false;
      let playedShieldBreakInStep = false;
      let maxDefeatDelayMs = 0;
      let bindSuccessDelayMs = 0;
      let maxStepMotionDelayMs = 0;
      const feedbackBattle = vm.battle ?? this.battleOutroView;
      const bossHudActiveForFeedback =
        feedbackBattle !== null &&
        feedbackBattle.bossStage !== undefined &&
        (feedbackBattle.bossStage.hp > 0 ||
          resolveBattleUnits(feedbackBattle).primaryFoe === null ||
          resolveBattleUnits(feedbackBattle).primaryFoe?.isBoss === true);
      this.vfx.setBossHudActive(bossHudActiveForFeedback);
      let hasBattleFainted = false;
      let foeFaintedInStep = false;
      let hasBossStageEvents = false;
      let hadPactSuccess = false;
      let hasExploreCalloutEvent = false;
      let bossUltPiercedShield = false;
      let bossUltShieldAbsorbed = false;
      for (let i = 0; i < state.lastEvents.length; i += 1) {
        const ev = state.lastEvents[i];
        if (ev == null) continue;
        if (ev.type === 'unit_fainted') {
          hasBattleFainted = true;
          if (ev.side === 'enemy') {
            foeFaintedInStep = true;
          }
          this.scratchFaintedOrRemovedUids.add(ev.uid);
        } else if (ev.type === 'pact_resolved' && ev.succeeded) {
          hadPactSuccess = true;
        } else if (ev.type === 'floor_descended') {
          hasExploreCalloutEvent = true;
        } else if (
          ev.type === 'boss_phase_changed' ||
          ev.type === 'boss_charge_started' ||
          ev.type === 'boss_charge_interrupted' ||
          ev.type === 'boss_ultimate_unleashed' ||
          ev.type === 'boss_summoned' ||
          ev.type === 'boss_element_shifted' ||
          ev.type === 'boss_defeated'
        ) {
          hasBossStageEvents = true;
          if (
            ev.type === 'boss_ultimate_unleashed' &&
            typeof ev.ultimateId === 'string' &&
            ev.ultimateId.length > 0
          ) {
            this.scratchBossUltSkillIds.add(ev.ultimateId);
          }
        }
      }
      if (feedbackBattle !== null) {
        const entSnap = this.battleEntrance.getSnapshot();
        const inExploreHalfOfEntrance =
          entSnap.active &&
          entSnap.renderScene === 'explore' &&
          this.battleEntranceExploreVm !== null;
        const effectiveHudVm = inExploreHalfOfEntrance ? this.battleEntranceExploreVm! : vm;
        const effectiveBattleHudAlpha = entSnap.active ? entSnap.hudAlpha : 1;
        this.markSynergyHudBoundsDirtyIfLayoutChanged(effectiveHudVm, effectiveBattleHudAlpha);
        if (!inExploreHalfOfEntrance && !this.cachedSynergyHudInBattle) {
          this.battleSynergyHudBoundsDirty = true;
        }
        const resolvedSynergyHudRect = this.getCachedBattleRelicSynergyHudBounds();
        this.cachedSynergyHudInBattle = !inExploreHalfOfEntrance;
        this.vfx.setRelicSynergyHudBounds(resolvedSynergyHudRect);
      } else if (hasExploreCalloutEvent) {
        this.markSynergyHudBoundsDirtyIfLayoutChanged(vm, 1);
        if (this.cachedSynergyHudInBattle) {
          this.battleSynergyHudBoundsDirty = true;
        }
        const resolvedSynergyHudRect = this.getCachedBattleRelicSynergyHudBounds();
        this.cachedSynergyHudInBattle = false;
        this.vfx.setRelicSynergyHudBounds(
          resolvedSynergyHudRect !== null && resolvedSynergyHudRect.y >= 400
            ? resolvedSynergyHudRect
            : null,
        );
      } else {
        const cachedExploreRect =
          !this.battleSynergyHudBoundsDirty &&
          !this.cachedSynergyHudInBattle &&
          this.hasCachedBattleSynergyHudRect &&
          this.scratchSynergyHudRect.y >= 400
            ? this.scratchSynergyHudRect
            : null;
        this.vfx.setRelicSynergyHudBounds(cachedExploreRect);
      }
      const deferBattleStartEvents =
        !isDeferredBattleStartFlush &&
        this.battleEntrance.isActive() &&
        this.battleEntrance.getSnapshot().phase !== 'arrive';
      if (feedbackBattle !== null && (feedbackBattle.recentEvents.length > 0 || hasBattleFainted)) {
        this.populateBattleUnitScratch(
          prevBattleView,
          this.scratchPrevPos,
          this.scratchPrevElem,
          this.scratchPrevBoss,
          this.scratchPrevShield,
          this.scratchFoeUids,
        );
        this.populateBattleUnitScratch(
          vm.battle ?? feedbackBattle,
          this.scratchNextPos,
          this.scratchNextElem,
          this.scratchNextBoss,
          this.scratchNextShield,
          this.scratchFoeUids,
        );
        if (!foeFaintedInStep && this.scratchFaintedOrRemovedUids.size > 0) {
          for (const uid of this.scratchFaintedOrRemovedUids) {
            if (this.scratchFoeUids.has(uid)) {
              foeFaintedInStep = true;
              break;
            }
          }
        }
        for (const [uid, el] of this.scratchPrevElem) {
          this.scratchMergedElem.set(uid, el);
        }
        for (const [uid, el] of this.scratchNextElem) {
          this.scratchMergedElem.set(uid, el);
        }

        if (deferBattleStartEvents) {
          let hasDeferredEvents = hasBattleFainted;
          for (const battleEv of feedbackBattle.recentEvents) {
            if (battleEv.kind === 'boss_intro') {
              const mappedCue = mapBattleEventToSfx(battleEv);
              const audioDelaySec = computeBattleAudioDelaySec(0, mappedCue, 0);
              this.audio.playBattleEvent(
                battleEv,
                this.scratchMergedElem.get(battleEv.sourceId ?? '') ?? undefined,
                audioDelaySec,
              );
              playedBattleAudio = true;
              playedBossGong = true;
            } else {
              hasDeferredEvents = true;
            }
          }
          if (hasDeferredEvents) {
            this.pendingBattleStartFeedback = { state, vm, prevBattleView };
          }
        } else {
          let hasRenderableEvents = false;
          for (let i = 0; i < feedbackBattle.recentEvents.length; i += 1) {
            const ev = feedbackBattle.recentEvents[i];
            if (ev !== undefined && !(isDeferredBattleStartFlush && ev.kind === 'boss_intro')) {
              hasRenderableEvents = true;
              break;
            }
          }
          if (hasRenderableEvents) {
            this.vfx.beginTurnStep();
            this.clearPendingBossCeremonies();
          }
          const calmMultiHitStagger = this.reducedMotion || this.reducedStimulus;
          let prePassedSwap = false;
          let preLastAttackActorId: string | null = null;
          let preExchangeBeat = 0;
          for (let preIdx = 0; preIdx < feedbackBattle.recentEvents.length; preIdx += 1) {
            const battleEv = feedbackBattle.recentEvents[preIdx];
            if (battleEv === undefined) continue;
            if (isDeferredBattleStartFlush && battleEv.kind === 'boss_intro') {
              continue;
            }
            const preIsAttackEvent =
              battleEv.kind === 'hit' ||
              battleEv.kind === 'crit' ||
              battleEv.kind === 'miss' ||
              battleEv.kind === 'echo_discharge';
            const preIsBeatActorEvent =
              preIsAttackEvent ||
              battleEv.kind === 'swap' ||
              battleEv.kind === 'ember_recoil';
            const preBeatActorId =
              battleEv.kind === 'swap'
                ? resolveSwapBeatActorId(battleEv, this.scratchNextPos)
                : battleEv.kind === 'ember_recoil'
                  ? (battleEv.sourceId ?? battleEv.targetId)
                  : battleEv.sourceId;
            if (preIsBeatActorEvent && preBeatActorId !== null) {
              if (preLastAttackActorId !== null && preBeatActorId !== preLastAttackActorId) {
                preExchangeBeat += 1;
              }
              preLastAttackActorId = preBeatActorId;
            }
            if (
              (battleEv.kind === 'hit' || battleEv.kind === 'crit') &&
              battleEv.sourceId !== null &&
              battleEv.targetId !== null
            ) {
              const preSimIdx = resolveSimEventIndex(battleEv.id, state.lastEvents);
              const preSkillId = resolveSimEventSkillId(battleEv.id, state.lastEvents, preSimIdx);
              const preSkillProfile =
                preSkillId !== null ? SKILL_VFX_CATALOG.get(preSkillId) : undefined;
              const preIsBossUltChildAudio =
                preSkillId !== null && this.scratchBossUltSkillIds.has(preSkillId);
              let preMhKey: string | null = null;
              if (preSkillProfile?.isMultiHit === true && !preIsBossUltChildAudio) {
                preMhKey = `${preExchangeBeat}|${battleEv.sourceId}|${battleEv.targetId}|${preSkillProfile.skillId}`;
                this.scratchMultiHitCountByKey.set(
                  preMhKey,
                  (this.scratchMultiHitCountByKey.get(preMhKey) ?? 0) + 1,
                );
                if (calmMultiHitStagger && preSkillProfile.isAoe !== true) {
                  const hitRank = computeCombatAudioHitRank(battleEv);
                  const prevBestRank = this.scratchCalmMultiHitBestRankByKey.get(preMhKey);
                  if (prevBestRank === undefined || hitRank > prevBestRank) {
                    this.scratchCalmMultiHitBestRankByKey.set(preMhKey, hitRank);
                    this.scratchCalmMultiHitBestIdxByKey.set(preMhKey, preIdx);
                    if (prevBestRank !== undefined) {
                      this.scratchDeferredAudioBeats.add(preExchangeBeat);
                    }
                  }
                }
              }
              if (preSkillProfile?.isAoe === true && !preIsBossUltChildAudio) {
                const aoeKey = `${preExchangeBeat}|${battleEv.sourceId}|${preSkillProfile.skillId}`;
                const aoeTargetKey = `${aoeKey}|${battleEv.targetId}`;
                if (!this.scratchAoeTargetIdxByKey.has(aoeTargetKey)) {
                  const nextIdx = this.scratchAoeTargetCountByKey.get(aoeKey) ?? 0;
                  this.scratchAoeTargetIdxByKey.set(aoeTargetKey, nextIdx);
                  this.scratchAoeTargetCountByKey.set(aoeKey, nextIdx + 1);
                }
                if (preSkillProfile.isMultiHit === true && preMhKey !== null) {
                  const preHitWaveIdx = this.scratchPreMultiHitSeenByKey.get(preMhKey) ?? 0;
                  this.scratchPreMultiHitSeenByKey.set(preMhKey, preHitWaveIdx + 1);
                  const waveRank = computeCombatAudioHitRank(battleEv);
                  if (calmMultiHitStagger) {
                    const calmAoeRank = waveRank * 10000 - Math.min(9999, preHitWaveIdx);
                    const prevBestCalmRank = this.scratchCalmMultiHitBestRankByKey.get(aoeKey);
                    if (prevBestCalmRank === undefined || calmAoeRank > prevBestCalmRank) {
                      this.scratchCalmMultiHitBestRankByKey.set(aoeKey, calmAoeRank);
                      this.scratchCalmMultiHitBestIdxByKey.set(aoeKey, preIdx);
                      if (prevBestCalmRank !== undefined) {
                        this.scratchDeferredAudioBeats.add(preExchangeBeat);
                      }
                    }
                  } else {
                    this.scratchDeferredAudioBeats.add(preExchangeBeat);
                    const waveKey = `${aoeKey}|${preHitWaveIdx}`;
                    const prevBestRank = this.scratchAoeWaveBestRankByKey.get(waveKey);
                    if (prevBestRank === undefined || waveRank > prevBestRank) {
                      this.scratchAoeWaveBestRankByKey.set(waveKey, waveRank);
                      this.scratchAoeWaveBestIdxByKey.set(waveKey, preIdx);
                    }
                  }
                } else if (calmMultiHitStagger) {
                  const calmAoeKey = `calm_aoe:${aoeKey}`;
                  const hitRank = computeCombatAudioHitRank(battleEv);
                  const prevBestCalmRank = this.scratchCalmMultiHitBestRankByKey.get(calmAoeKey);
                  if (prevBestCalmRank === undefined || hitRank > prevBestCalmRank) {
                    this.scratchCalmMultiHitBestRankByKey.set(calmAoeKey, hitRank);
                    this.scratchCalmMultiHitBestIdxByKey.set(calmAoeKey, preIdx);
                    if (prevBestCalmRank !== undefined) {
                      this.scratchDeferredAudioBeats.add(preExchangeBeat);
                    }
                  }
                }
                const preUsePrevForSource = this.shouldUsePrevPosForUnit(
                  battleEv.sourceId,
                  prevBattleView,
                  prePassedSwap,
                  hadPactSuccess,
                  foeFaintedInStep,
                );
                const preUsePrevForTargets = this.shouldUsePrevPosForUnit(
                  battleEv.targetId,
                  prevBattleView,
                  prePassedSwap,
                  hadPactSuccess,
                  foeFaintedInStep,
                );
                const preSourcePosMap = preUsePrevForSource
                  ? this.scratchPrevPos
                  : this.scratchNextPos;
                const preSourceFallbackMap = preUsePrevForSource
                  ? this.scratchNextPos
                  : this.scratchPrevPos;
                const preTargetPosMap = preUsePrevForTargets
                  ? this.scratchPrevPos
                  : this.scratchNextPos;
                const preTargetFallbackMap = preUsePrevForTargets
                  ? this.scratchNextPos
                  : this.scratchPrevPos;
                const srcPos =
                  preSourcePosMap.get(battleEv.sourceId) ??
                  preSourceFallbackMap.get(battleEv.sourceId);
                const tgtPos =
                  preTargetPosMap.get(battleEv.targetId) ??
                  preTargetFallbackMap.get(battleEv.targetId);
                if (srcPos !== undefined && tgtPos !== undefined) {
                  const dx = tgtPos.x - srcPos.x;
                  const dy = tgtPos.y - srcPos.y;
                  const distSq = dx * dx + dy * dy;
                  const prevDistSq = this.scratchAoeFarthestDistSqByKey.get(aoeKey) ?? -1;
                  if (Number.isFinite(distSq) && distSq > prevDistSq) {
                    this.scratchAoeFarthestDistSqByKey.set(aoeKey, distSq);
                    this.scratchAoeFarthestPosByKey.set(aoeKey, tgtPos);
                  }
                }
              }
            }
            if (battleEv.kind === 'swap') {
              prePassedSwap = true;
            }
          }

          let passedSwap = false;
          let hitLightBatchIdx = 0;
          let sawBindAttemptInStep = false;
          let postBindDelayFloorMs = 0;
          let beatDelayFloorMs = 0;
          let currentBeatMaxDelayMs = 0;
          let currentBeatHadMultiHitStagger = false;
          let currentBeatLastMultiHitSkillId: string | null = null;
          let currentBeatLastMultiHitMaxDelayMs = 0;
          let lastAttackActorId: string | null = null;
          let exchangeBeat = 0;
          let bossUltExactUid: string | null = null;
          for (let eventIdx = 0; eventIdx < feedbackBattle.recentEvents.length; eventIdx += 1) {
            const battleEv = feedbackBattle.recentEvents[eventIdx];
            if (battleEv === undefined) continue;
            if (isDeferredBattleStartFlush && battleEv.kind === 'boss_intro') {
              continue;
            }
            const usePrevForSource = this.shouldUsePrevPosForUnit(
              battleEv.sourceId,
              prevBattleView,
              passedSwap,
              hadPactSuccess,
              foeFaintedInStep,
            );
            const usePrevForTargets = this.shouldUsePrevPosForUnit(
              battleEv.targetId,
              prevBattleView,
              passedSwap,
              hadPactSuccess,
              foeFaintedInStep,
            );
            const sourcePosMap = usePrevForSource ? this.scratchPrevPos : this.scratchNextPos;
            const sourceFallbackPosMap = usePrevForSource
              ? this.scratchNextPos
              : this.scratchPrevPos;
            const activePosMap = usePrevForTargets ? this.scratchPrevPos : this.scratchNextPos;
            const fallbackPosMap = usePrevForTargets ? this.scratchNextPos : this.scratchPrevPos;
            const layoutBattle =
              usePrevForTargets && prevBattleView !== null
                ? prevBattleView
                : (vm.battle ?? feedbackBattle);

            const isAttackEvent =
              battleEv.kind === 'hit' ||
              battleEv.kind === 'crit' ||
              battleEv.kind === 'miss' ||
              battleEv.kind === 'echo_discharge';
            const isBeatActorEvent =
              isAttackEvent ||
              battleEv.kind === 'swap' ||
              battleEv.kind === 'ember_recoil';
            const beatActorId =
              battleEv.kind === 'swap'
                ? resolveSwapBeatActorId(battleEv, this.scratchNextPos)
                : battleEv.kind === 'ember_recoil'
                  ? (battleEv.sourceId ?? battleEv.targetId)
                  : battleEv.sourceId;
            const isDamageEvent =
              isAttackEvent ||
              battleEv.kind === 'corrode_tick' ||
              battleEv.kind === 'ember_recoil';

            // Stagger counter-attack beats so swap / ally lunge and foe counter-attack recoil visibly read one after another
            if (isBeatActorEvent && beatActorId !== null) {
              if (lastAttackActorId !== null && beatActorId !== lastAttackActorId) {
                this.flushDeferredAoeWaveSfx();
                if (!calmMultiHitStagger && currentBeatHadMultiHitStagger) {
                  beatDelayFloorMs = Math.min(
                    800,
                    Math.max(beatDelayFloorMs, currentBeatMaxDelayMs + 45),
                  );
                }
                currentBeatMaxDelayMs = 0;
                currentBeatHadMultiHitStagger = false;
                currentBeatLastMultiHitSkillId = null;
                currentBeatLastMultiHitMaxDelayMs = 0;
                exchangeBeat += 1;
                hitLightBatchIdx = 0;
              }
              lastAttackActorId = beatActorId;
            }

            const simIdx = resolveSimEventIndex(battleEv.id, state.lastEvents);
            const skillId = resolveSimEventSkillId(battleEv.id, state.lastEvents, simIdx);
            const skillProfile = skillId !== null ? SKILL_VFX_CATALOG.get(skillId) : undefined;
            const isBossUltChildAudio =
              skillId !== null && this.scratchBossUltSkillIds.has(skillId);

            const baseMotionDelayMs = Math.min(420, exchangeBeat * 200);
            let motionDelayMs: number;
            if (battleEv.kind === 'bind_attempt') {
              motionDelayMs = 0;
            } else if (battleEv.kind === 'bind_success' || battleEv.kind === 'bind_fail_rage') {
              motionDelayMs = sawBindAttemptInStep ? (this.reducedMotion ? 160 : 440) : 0;
            } else {
              motionDelayMs = Math.min(
                800,
                Math.max(baseMotionDelayMs, postBindDelayFloorMs, beatDelayFloorMs),
              );
            }
            if (
              !calmMultiHitStagger &&
              currentBeatHadMultiHitStagger &&
              currentBeatLastMultiHitSkillId !== null &&
              skillId !== currentBeatLastMultiHitSkillId &&
              isAttackEvent
            ) {
              motionDelayMs = Math.min(
                800,
                Math.max(motionDelayMs, currentBeatLastMultiHitMaxDelayMs),
              );
            }

            let multiHitIndex: number | undefined;
            let multiHitTotal: number | undefined;
            let suppressMultiHitAudio = false;
            let omitAudioMultiHit = false;
            if (
              (battleEv.kind === 'hit' || battleEv.kind === 'crit') &&
              skillProfile?.isMultiHit === true &&
              !isBossUltChildAudio &&
              battleEv.sourceId !== null &&
              battleEv.targetId !== null
            ) {
              const mhKey = `${exchangeBeat}|${battleEv.sourceId}|${battleEv.targetId}|${skillProfile.skillId}`;
              const totalHits = this.scratchMultiHitCountByKey.get(mhKey) ?? 0;
              if (totalHits > 1) {
                const seenIdx = this.scratchMultiHitSeenByKey.get(mhKey) ?? 0;
                this.scratchMultiHitSeenByKey.set(mhKey, seenIdx + 1);
                multiHitIndex = seenIdx;
                multiHitTotal = totalHits;
                const hitStaggerMs = calmMultiHitStagger ? 0 : seenIdx * 45;
                motionDelayMs = Math.min(800, motionDelayMs + hitStaggerMs);
                if (hitStaggerMs > 0) {
                  currentBeatHadMultiHitStagger = true;
                  currentBeatLastMultiHitSkillId = skillId;
                  currentBeatLastMultiHitMaxDelayMs = Math.max(
                    currentBeatLastMultiHitMaxDelayMs,
                    motionDelayMs,
                  );
                }
                if (calmMultiHitStagger && skillProfile.isAoe !== true) {
                  const calmWinnerIdx = this.scratchCalmMultiHitBestIdxByKey.get(mhKey);
                  suppressMultiHitAudio = calmWinnerIdx !== undefined && calmWinnerIdx !== eventIdx;
                  omitAudioMultiHit = true;
                }
              }
            }

            let aoeTargetIndex: number | undefined;
            let aoeTargetCount: number | undefined;
            let aoeSpanPos: Point2D | undefined;
            let emitAudioAoe = false;
            let suppressAoeWaveAudio = suppressMultiHitAudio;
            let audioMultiHitIndex: number | undefined = multiHitIndex;
            let audioMultiHitTotal: number | undefined = multiHitTotal;
            if (
              (battleEv.kind === 'hit' || battleEv.kind === 'crit') &&
              skillProfile?.isAoe === true &&
              !isBossUltChildAudio &&
              battleEv.sourceId !== null &&
              battleEv.targetId !== null
            ) {
              const aoeKey = `${exchangeBeat}|${battleEv.sourceId}|${skillProfile.skillId}`;
              const aoeTargetKey = `${aoeKey}|${battleEv.targetId}`;
              const resolvedAoeIdx = this.scratchAoeTargetIdxByKey.get(aoeTargetKey);
              const resolvedAoeCount = this.scratchAoeTargetCountByKey.get(aoeKey) ?? 0;
              if (skillProfile.isMultiHit === true) {
                const hitWaveIdx = multiHitIndex ?? 0;
                if (calmMultiHitStagger) {
                  const calmWinnerIdx = this.scratchCalmMultiHitBestIdxByKey.get(aoeKey);
                  suppressAoeWaveAudio = calmWinnerIdx !== undefined && calmWinnerIdx !== eventIdx;
                  omitAudioMultiHit = true;
                  if (!suppressAoeWaveAudio && !this.scratchAoeAudioEmittedKeys.has(aoeKey)) {
                    this.scratchAoeAudioEmittedKeys.add(aoeKey);
                    emitAudioAoe = true;
                  }
                } else {
                  const waveKey = `${aoeKey}|${hitWaveIdx}`;
                  const waveWinnerIdx = this.scratchAoeWaveBestIdxByKey.get(waveKey);
                  suppressAoeWaveAudio = waveWinnerIdx !== undefined && waveWinnerIdx !== eventIdx;
                  if (
                    hitWaveIdx === 0 &&
                    !suppressAoeWaveAudio &&
                    !this.scratchAoeAudioEmittedKeys.has(aoeKey)
                  ) {
                    this.scratchAoeAudioEmittedKeys.add(aoeKey);
                    emitAudioAoe = true;
                  }
                  if (!suppressAoeWaveAudio && audioMultiHitTotal === undefined) {
                    let castWaveTotal = 0;
                    while (this.scratchAoeWaveBestIdxByKey.has(`${aoeKey}|${castWaveTotal}`)) {
                      castWaveTotal += 1;
                    }
                    if (castWaveTotal > 1) {
                      audioMultiHitIndex = hitWaveIdx;
                      audioMultiHitTotal = castWaveTotal;
                    }
                  }
                }
              } else if (calmMultiHitStagger) {
                const calmAoeKey = `calm_aoe:${aoeKey}`;
                const calmWinnerIdx = this.scratchCalmMultiHitBestIdxByKey.get(calmAoeKey);
                suppressAoeWaveAudio = calmWinnerIdx !== undefined && calmWinnerIdx !== eventIdx;
                if (!suppressAoeWaveAudio && !this.scratchAoeAudioEmittedKeys.has(aoeKey)) {
                  this.scratchAoeAudioEmittedKeys.add(aoeKey);
                  emitAudioAoe = true;
                }
              } else if (resolvedAoeIdx === 0 && !this.scratchAoeAudioEmittedKeys.has(aoeKey)) {
                this.scratchAoeAudioEmittedKeys.add(aoeKey);
                emitAudioAoe = true;
              }
              if (resolvedAoeCount > 1 && resolvedAoeIdx !== undefined) {
                aoeTargetIndex = resolvedAoeIdx;
                aoeTargetCount = resolvedAoeCount;
                aoeSpanPos = this.scratchAoeFarthestPosByKey.get(aoeKey);
              }
            }
            const deferBeatAudioBeat = this.scratchDeferredAudioBeats.has(exchangeBeat)
              ? exchangeBeat
              : undefined;
            const isPrimaryMultiHitAudio =
              (battleEv.kind === 'hit' || battleEv.kind === 'crit') &&
              !isBossUltChildAudio &&
              ((skillProfile?.isMultiHit === true &&
                (skillProfile.isAoe === true ||
                  (calmMultiHitStagger && multiHitTotal !== undefined && multiHitTotal > 1))) ||
                (calmMultiHitStagger && skillProfile?.isAoe === true));
            const deferBeatAudioPriority = isPrimaryMultiHitAudio
              ? 0
              : battleEv.kind === 'shield_break'
                ? 1
                : 2;

            if (
              battleEv.kind === 'shield_break' &&
              battleEv.targetId !== null &&
              this.scratchLastHitBeatByUid.get(battleEv.targetId) === exchangeBeat
            ) {
              motionDelayMs = Math.min(
                800,
                Math.max(motionDelayMs, this.scratchLastHitDelayMsByUid.get(battleEv.targetId) ?? 0),
              );
            }

            if (isDamageEvent && motionDelayMs > currentBeatMaxDelayMs) {
              currentBeatMaxDelayMs = motionDelayMs;
            }
            if (motionDelayMs > maxStepMotionDelayMs) {
              maxStepMotionDelayMs = motionDelayMs;
            }
            if (battleEv.kind === 'bind_success' && motionDelayMs > bindSuccessDelayMs) {
              bindSuccessDelayMs = motionDelayMs;
            }
            if (battleEv.targetId !== null && isDamageEvent) {
              if (this.scratchLastHitBeatByUid.get(battleEv.targetId) !== exchangeBeat) {
                this.scratchLastHitBeatByUid.set(battleEv.targetId, exchangeBeat);
                this.scratchLastHitDelayMsByUid.set(battleEv.targetId, motionDelayMs);
              } else {
                this.scratchLastHitDelayMsByUid.set(
                  battleEv.targetId,
                  Math.max(
                    this.scratchLastHitDelayMsByUid.get(battleEv.targetId) ?? 0,
                    motionDelayMs,
                  ),
                );
              }
            }

            if (battleEv.sourceId !== null) {
              if (isBossUltChildAudio) {
                if (bossUltExactUid !== battleEv.sourceId) {
                  this.scratchBossUltDelayByUid.set(battleEv.sourceId, motionDelayMs);
                  bossUltExactUid = battleEv.sourceId;
                }
              } else if (
                !this.scratchBossUltDelayByUid.has(battleEv.sourceId) &&
                (battleEv.kind === 'hit' ||
                  battleEv.kind === 'crit' ||
                  battleEv.kind === 'miss' ||
                  battleEv.kind === 'echo_discharge')
              ) {
                this.scratchBossUltDelayByUid.set(battleEv.sourceId, motionDelayMs);
              }
            }
            const resolvedEventElem =
              skillProfile?.element ??
              (battleEv.sourceId !== null
                ? this.scratchMergedElem.get(battleEv.sourceId)
                : undefined) ??
              (battleEv.targetId !== null
                ? this.scratchMergedElem.get(battleEv.targetId)
                : undefined);
            const routesToElementalSfx =
              (battleEv.kind === 'hit' || battleEv.kind === 'crit') &&
              isValidElementId(resolvedEventElem);

            const mappedCue = mapBattleEventToSfx(battleEv);
            let skipAudio = false;
            let audioDelaySec: number | undefined;
            if (isBossUltChildAudio) {
              skipAudio = true;
            } else if (mappedCue === 'weakness-add') {
              const weaknessDedupKind =
                battleEv.kind === 'weakness_add' &&
                typeof battleEv.label === 'string' &&
                battleEv.label.trimStart().startsWith('印')
                  ? 'clan_seal'
                  : battleEv.kind;
              const weaknessCueKey = `${weaknessDedupKind}:${exchangeBeat}`;
              if (this.scratchWeaknessCueKeys.has(weaknessCueKey)) {
                skipAudio = true;
              } else {
                this.scratchWeaknessCueKeys.add(weaknessCueKey);
                audioDelaySec = computeBattleAudioDelaySec(motionDelayMs, mappedCue, 0);
              }
            } else if (mappedCue === 'hit-light') {
              if (routesToElementalSfx) {
                audioDelaySec = computeBattleAudioDelaySec(motionDelayMs, mappedCue, 0);
              } else {
                audioDelaySec = computeBattleAudioDelaySec(
                  motionDelayMs,
                  mappedCue,
                  hitLightBatchIdx,
                );
                hitLightBatchIdx += 1;
              }
            } else {
              audioDelaySec = computeBattleAudioDelaySec(motionDelayMs, mappedCue, 0);
            }
            if (audioDelaySec !== undefined) {
              audioDelaySec = Math.min(0.85, audioDelaySec);
            }

            if (battleEv.kind === 'boss_intro' && this.battleEntrance.isActive()) {
              if (!skipAudio) {
                this.audio.playBattleEvent(
                  battleEv,
                  this.scratchMergedElem.get(battleEv.sourceId ?? '') ?? undefined,
                  audioDelaySec,
                );
                playedBossGong = true;
              }
              playedBattleAudio = true;
              continue;
            }

            const rawBlockedByShield = resolveSimEventBlockedByShield(
              battleEv.id,
              state.lastEvents,
              simIdx,
            );
            const nextSimEv = simIdx >= 0 ? state.lastEvents[simIdx + 1] : undefined;
            const brokeOnThisEvent =
              battleEv.targetId !== null &&
              nextSimEv != null &&
              nextSimEv.type === 'shield_broken' &&
              nextSimEv.targetUid === battleEv.targetId;
            const shieldAbsorbed =
              rawBlockedByShield > 0 && !brokeOnThisEvent ? rawBlockedByShield : 0;

            let isDetonateFollowupHit = false;
            if (
              (battleEv.kind === 'hit' || battleEv.kind === 'crit') &&
              skillProfile !== undefined &&
              battleEv.sourceId !== null &&
              battleEv.targetId !== null
            ) {
              const maxPierceHits = PIERCE_HIT_COUNT_BY_SKILL_ID.get(skillProfile.skillId);
              if (maxPierceHits !== undefined) {
                const detKey = `${battleEv.sourceId}|${battleEv.targetId}|${skillProfile.skillId}`;
                const seen = (this.scratchPierceHitsSeenByCastKey.get(detKey) ?? 0) + 1;
                this.scratchPierceHitsSeenByCastKey.set(detKey, seen);
                if (seen > maxPierceHits) {
                  isDetonateFollowupHit = true;
                }
              }
            }

            let brokeBeforeThisEvent = false;
            let gainedShieldBeforeThisEvent = false;
            let hasPriorNonSelfRecoilEvent = false;
            let sawSameCastStart = false;
            let targetActedNonShieldBefore = false;
            if (battleEv.targetId !== null && simIdx > 0) {
              for (let j = 0; j < simIdx; j += 1) {
                const priorEv = state.lastEvents[j];
                if (priorEv == null) continue;
                const isSelfRecoilPriorEv =
                  priorEv.type === 'status_damage' &&
                  battleEv.sourceId !== null &&
                  priorEv.targetUid === battleEv.sourceId;
                const isSameCastPriorEv =
                  battleEv.sourceId !== null &&
                  skillId !== null &&
                  (priorEv.type === 'attack_resolved' || priorEv.type === 'attack_missed') &&
                  priorEv.actorUid === battleEv.sourceId &&
                  priorEv.skillId === skillId;
                if (isSameCastPriorEv) {
                  sawSameCastStart = true;
                }
                if (!sawSameCastStart && !isSelfRecoilPriorEv && !isSameCastPriorEv) {
                  hasPriorNonSelfRecoilEvent = true;
                }
                if (priorEv.type === 'shield_broken' && priorEv.targetUid === battleEv.targetId) {
                  brokeBeforeThisEvent = true;
                  gainedShieldBeforeThisEvent = false;
                } else if (
                  (priorEv.type === 'boss_phase_changed' ||
                    priorEv.type === 'boss_charge_started') &&
                  priorEv.bossUid === battleEv.targetId &&
                  priorEv.shieldGained > 0
                ) {
                  brokeBeforeThisEvent = false;
                  gainedShieldBeforeThisEvent = true;
                } else if (
                  priorEv.type === 'attack_resolved' &&
                  priorEv.actorUid === battleEv.targetId
                ) {
                  if (SHIELD_GRANTING_SKILL_IDS.has(priorEv.skillId)) {
                    brokeBeforeThisEvent = false;
                    gainedShieldBeforeThisEvent = true;
                  } else {
                    targetActedNonShieldBefore = true;
                  }
                }
              }
            }
            let bossShieldGainedAfterThisEvent = 0;
            let targetGainedShieldAfterThisEvent = false;
            if (battleEv.targetId !== null && simIdx >= 0) {
              for (let j = simIdx + 1; j < state.lastEvents.length; j += 1) {
                const laterEv = state.lastEvents[j];
                if (laterEv == null) continue;
                if (
                  (laterEv.type === 'boss_phase_changed' ||
                    laterEv.type === 'boss_charge_started') &&
                  laterEv.bossUid === battleEv.targetId &&
                  laterEv.shieldGained > 0
                ) {
                  bossShieldGainedAfterThisEvent += laterEv.shieldGained;
                } else if (
                  laterEv.type === 'attack_resolved' &&
                  laterEv.actorUid === battleEv.targetId &&
                  SHIELD_GRANTING_SKILL_IDS.has(laterEv.skillId)
                ) {
                  targetGainedShieldAfterThisEvent = true;
                }
              }
            }
            const hasPrevShieldEntry =
              battleEv.targetId !== null && this.scratchPrevShield.has(battleEv.targetId);
            const prevShield =
              battleEv.targetId !== null ? (this.scratchPrevShield.get(battleEv.targetId) ?? 0) : 0;
            const nextShield =
              battleEv.targetId !== null ? (this.scratchNextShield.get(battleEv.targetId) ?? 0) : 0;
            const effectivePostShield = Math.max(0, nextShield - bossShieldGainedAfterThisEvent);
            const hadPrevUnbroken = prevShield > 0 && !brokeBeforeThisEvent;
            const hasActivePostShield =
              effectivePostShield > 0 &&
              !brokeBeforeThisEvent &&
              !targetActedNonShieldBefore &&
              !targetGainedShieldAfterThisEvent &&
              (!hasPrevShieldEntry ||
                passedSwap ||
                exchangeBeat > 0 ||
                hasPriorNonSelfRecoilEvent);
            const targetHadShield =
              battleEv.targetId !== null &&
              (hadPrevUnbroken || gainedShieldBeforeThisEvent || hasActivePostShield);
            const matchingBossUltEv =
              isBossUltChildAudio && skillId !== null
                ? state.lastEvents.find(
                    (e): e is Extract<SimEvent, { readonly type: 'boss_ultimate_unleashed' }> =>
                      e != null && e.type === 'boss_ultimate_unleashed' && e.ultimateId === skillId,
                  )
                : undefined;
            const bossUltPhaseFromEv =
              matchingBossUltEv !== undefined
                ? (matchingBossUltEv.phase ??
                  (matchingBossUltEv.ultimateId === 'abyss_fume_cataclysm'
                    ? matchingBossUltEv.element === 'wood'
                      ? 3
                      : matchingBossUltEv.element === 'water'
                        ? 2
                        : 1
                    : matchingBossUltEv.ultimateId === 'brazier_cataclysm'
                      ? matchingBossUltEv.element === 'earth'
                        ? 3
                        : matchingBossUltEv.element === 'fire'
                          ? 2
                          : 1
                      : matchingBossUltEv.element === 'fire' || matchingBossUltEv.element === 'earth'
                        ? 2
                        : 1))
                : 1;
            const knownNonPierceBossUlt =
              matchingBossUltEv !== undefined &&
              (matchingBossUltEv.ultimateId === 'abyss_deluge' ||
                matchingBossUltEv.ultimateId === 'fume_blight' ||
                (matchingBossUltEv.ultimateId === 'brazier_cataclysm' && bossUltPhaseFromEv < 2) ||
                (matchingBossUltEv.ultimateId === 'abyss_fume_cataclysm' && bossUltPhaseFromEv < 3));
            const isBossUltPierce =
              isBossUltChildAudio &&
              (prevBattleView?.bossStage?.charge?.pierceShield === true ||
                (matchingBossUltEv !== undefined &&
                  (matchingBossUltEv.ultimateId === 'kiln_inferno' ||
                    (matchingBossUltEv.ultimateId === 'brazier_cataclysm' &&
                      bossUltPhaseFromEv >= 2) ||
                    (matchingBossUltEv.ultimateId === 'abyss_fume_cataclysm' &&
                      bossUltPhaseFromEv >= 3))) ||
                (!knownNonPierceBossUlt && targetHadShield && rawBlockedByShield === 0));
            const piercesActiveShield =
              (battleEv.kind === 'hit' || battleEv.kind === 'crit') &&
              !isDetonateFollowupHit &&
              (skillProfile?.piercesShield === true || isBossUltPierce) &&
              targetHadShield &&
              rawBlockedByShield === 0;
            if (isBossUltPierce && piercesActiveShield) {
              bossUltPiercedShield = true;
            }
            if (isBossUltChildAudio && shieldAbsorbed > 0) {
              bossUltShieldAbsorbed = true;
            }

            let fallbackBindTargetId: string | undefined;
            let fallbackBindElement: ElementId | undefined;
            if (battleEv.kind === 'bind_success' || battleEv.kind === 'bind_fail_rage') {
              const resolvedSimEv = simIdx >= 0 ? state.lastEvents[simIdx] : undefined;
              if (resolvedSimEv != null && resolvedSimEv.type === 'pact_resolved') {
                const speciesDef = CONTENT_PACK.species.find(
                  (s) => s.id === resolvedSimEv.speciesId,
                );
                if (speciesDef !== undefined) {
                  fallbackBindElement = speciesDef.element;
                }
              }
              if (battleEv.targetId === null) {
                const scanStart = simIdx > 0 ? simIdx - 1 : state.lastEvents.length - 1;
                for (let j = scanStart; j >= 0; j -= 1) {
                  const prevEv = state.lastEvents[j];
                  if (prevEv != null && prevEv.type === 'pact_attempted') {
                    if (typeof prevEv.targetUid === 'string' && prevEv.targetUid.length > 0) {
                      fallbackBindTargetId = prevEv.targetUid;
                    }
                    break;
                  }
                }
              }
            }

            this.triggerBattleEventFeedback(
              battleEv,
              layoutBattle,
              activePosMap,
              fallbackPosMap,
              this.scratchPrevPos,
              this.scratchMergedElem,
              skipAudio,
              audioDelaySec,
              motionDelayMs,
              skillProfile,
              shieldAbsorbed,
              piercesActiveShield,
              multiHitIndex,
              multiHitTotal,
              aoeTargetIndex,
              aoeTargetCount,
              aoeSpanPos,
              emitAudioAoe,
              sourcePosMap,
              sourceFallbackPosMap,
              suppressAoeWaveAudio,
              audioMultiHitIndex,
              audioMultiHitTotal,
              omitAudioMultiHit,
              deferBeatAudioBeat,
              deferBeatAudioPriority,
              eventIdx,
              fallbackBindTargetId,
              fallbackBindElement,
            );
            if (mappedCue === 'boss-gong' && !skipAudio) {
              playedBossGong = true;
            }
            if ((battleEv.kind === 'shield_break' || mappedCue === 'shield-break') && !skipAudio) {
              playedShieldBreakInStep = true;
            }
            if (battleEv.kind === 'bind_attempt') {
              sawBindAttemptInStep = true;
            } else if (battleEv.kind === 'bind_success' && motionDelayMs > 0) {
              postBindDelayFloorMs = Math.min(
                620,
                motionDelayMs + (this.reducedMotion ? 80 : 120),
              );
              hitLightBatchIdx = 0;
            } else if (battleEv.kind === 'bind_fail_rage' && motionDelayMs > 0) {
              postBindDelayFloorMs = Math.min(
                620,
                motionDelayMs + (this.reducedMotion ? 100 : 160),
              );
              hitLightBatchIdx = 0;
            }
            playedBattleAudio = true;

            if (battleEv.kind === 'swap') {
              passedSwap = true;
            }
          }
          this.flushDeferredAoeWaveSfx();

          // Trigger shudder -> collapse -> ash fade-out animation strictly after each unit's lethal beat lands
          const isOngoingBattle = state.phase === 'battle' && vm.battle !== null;
          for (const ev of state.lastEvents) {
            if (ev != null && ev.type === 'unit_fainted') {
              const faintPos = isOngoingBattle
                ? (this.scratchNextPos.get(ev.uid) ??
                  this.scratchPrevPos.get(ev.uid) ??
                  BATTLE_STAGE_SLOTS.foeFront)
                : (this.scratchPrevPos.get(ev.uid) ??
                  this.scratchNextPos.get(ev.uid) ??
                  BATTLE_STAGE_SLOTS.foeFront);
              const killerBeat = this.scratchLastHitBeatByUid.get(ev.uid) ?? 0;
              const beatDefeatDelayMs = Math.min(420, killerBeat * 200) + 35;
              const directHitDelayMs = this.scratchLastHitDelayMsByUid.get(ev.uid);
              const isInterruptBacklashDefeat =
                directHitDelayMs === undefined &&
                state.lastEvents.some(
                  (e) => e != null && e.type === 'boss_charge_interrupted' && e.bossUid === ev.uid,
                );
              const baseHitDelayMs = isInterruptBacklashDefeat
                ? maxStepMotionDelayMs
                : (directHitDelayMs ?? 0);
              const defeatDelayMs = Math.min(
                800,
                Math.max(beatDefeatDelayMs, baseHitDelayMs + 35),
              );
              this.scratchDefeatDelayByUid.set(ev.uid, defeatDelayMs);
              if (defeatDelayMs > maxDefeatDelayMs) {
                maxDefeatDelayMs = defeatDelayMs;
              }
              const faintElem = this.scratchMergedElem.get(ev.uid);
              const faintIsBoss =
                this.scratchPrevBoss.has(ev.uid) || this.scratchNextBoss.has(ev.uid);
              this.vfx.triggerUnitDefeat(ev.uid, faintPos, defeatDelayMs, {
                ...(faintElem !== undefined ? { element: faintElem } : {}),
                isBoss: faintIsBoss,
              });
            }
          }
          if (isOngoingBattle && prevBattleView !== null && vm.battle !== null) {
            const prevPrimaryFoe = resolveBattleUnits(prevBattleView).primaryFoe;
            const nextPrimaryFoe = resolveBattleUnits(vm.battle).primaryFoe;
            if (
              prevPrimaryFoe !== null &&
              nextPrimaryFoe !== null &&
              prevPrimaryFoe.instanceId !== nextPrimaryFoe.instanceId &&
              nextPrimaryFoe.hp > 0
            ) {
              const fromPos = this.scratchPrevPos.get(nextPrimaryFoe.instanceId);
              const toPos = this.scratchNextPos.get(nextPrimaryFoe.instanceId);
              const prevFoeHitDelayMs =
                this.scratchLastHitDelayMsByUid.get(prevPrimaryFoe.instanceId) ?? 0;
              const promoteDelayMs =
                prevFoeHitDelayMs > 0
                  ? (this.scratchDefeatDelayByUid.get(prevPrimaryFoe.instanceId) ??
                    prevFoeHitDelayMs)
                  : 0;
              this.vfx.triggerUnitSwap(nextPrimaryFoe.instanceId, 'in', {
                ...(fromPos !== undefined ? { fromPos } : {}),
                ...(toPos !== undefined ? { toPos } : {}),
                ...(promoteDelayMs > 0 ? { delayMs: promoteDelayMs } : {}),
              });
            }
          }
          if (this.battleOutroRemainingSec > 0 && maxDefeatDelayMs > 0) {
            const minDefeatOutroSec = hadPactSuccess
              ? (maxDefeatDelayMs + (this.reducedMotion ? 160 : 240)) / 1000
              : (maxDefeatDelayMs + 420) / 1000;
            this.battleOutroRemainingSec = Math.max(
              this.battleOutroRemainingSec,
              minDefeatOutroSec,
            );
          }

          for (const ev of state.lastEvents) {
            if (ev != null && ev.type === 'unit_fainted') {
              const delayMs = this.scratchDefeatDelayByUid.get(ev.uid) ?? 0;
              this.audio.playCue(
                'unit-defeat',
                delayMs > 0 ? { delaySec: Math.min(0.85, delayMs / 1000) } : undefined,
              );
            }
          }
        }
      }

      if (deferBattleStartEvents) {
        if (hasBossStageEvents && this.pendingBattleStartFeedback === null) {
          this.pendingBattleStartFeedback = { state, vm, prevBattleView };
        }
      } else if (hasBossStageEvents) {
        // Cancel any un-fired prior-turn ceremonies and advance stepGen before scheduling this turn's ceremonies.
        this.clearPendingBossCeremonies();
        this.bossStageDirector.beginStep();
        let maxFoeHitDelayMs = 0;
        for (const foeUid of this.scratchLastHitDelayMsByUid.keys()) {
          const isPlayerUid = state.party.members.some((m) => m != null && m.uid === foeUid);
          if (!isPlayerUid) {
            const d = this.scratchLastHitDelayMsByUid.get(foeUid) ?? 0;
            if (d > maxFoeHitDelayMs) maxFoeHitDelayMs = d;
          }
        }
        const resolveBossCeremonyDelayMs = (bossUid: string): number =>
          this.scratchLastHitDelayMsByUid.get(bossUid) ??
          (maxFoeHitDelayMs > 0 ? maxFoeHitDelayMs : maxStepMotionDelayMs);
        let lastBossInterruptDelayMs = 0;
        let firstPhaseChangedIdx = -1;
        let hasBossDefeatedEvent = false;
        let hasBossUltimateUnleashedEvent = false;
        for (let i = 0; i < state.lastEvents.length; i += 1) {
          const evType = state.lastEvents[i]?.type;
          if (evType === 'boss_phase_changed' && firstPhaseChangedIdx < 0) {
            firstPhaseChangedIdx = i;
          } else if (evType === 'boss_defeated') {
            hasBossDefeatedEvent = true;
          } else if (evType === 'boss_ultimate_unleashed') {
            hasBossUltimateUnleashedEvent = true;
          }
        }
        if (firstPhaseChangedIdx >= 0 || hasBossDefeatedEvent || hasBossUltimateUnleashedEvent) {
          this.bossStageDirector.clearStalePriorTurnBanners();
          this.vfx.clearPendingExternalFlashes?.();
        }
        const firstPhaseChangedEv =
          firstPhaseChangedIdx >= 0 ? state.lastEvents[firstPhaseChangedIdx] : undefined;
        const SEQUENTIAL_BOSS_CEREMONY_STAGGER_MS = 260;
        const phaseDelayByEvIdx = new Map<number, number>();
        let phaseCeremonyCount = 0;
        let lastPhaseCeremonyDelayMs = -1;
        let shiftCeremonyCount = 0;
        let lastShiftCeremonyDelayMs = -1;
        const findNearestPrecedingPhaseEntry = (
          beforeIdx: number,
        ): {
          readonly index: number;
          readonly ev: Extract<SimEvent, { readonly type: 'boss_phase_changed' }>;
        } | null => {
          for (let i = beforeIdx - 1; i >= 0; i -= 1) {
            const candidate = state.lastEvents[i];
            if (candidate != null && candidate.type === 'boss_phase_changed') {
              return { index: i, ev: candidate };
            }
          }
          return null;
        };

        for (let evIdx = 0; evIdx < state.lastEvents.length; evIdx += 1) {
          const ev = state.lastEvents[evIdx];
          if (ev == null) continue;
          if (state.phase === 'gameover' && ev.type !== 'boss_ultimate_unleashed') continue;
          switch (ev.type) {
            case 'boss_phase_changed': {
              if (state.phase === 'gameover') break;
              const meta = getBossPresentationMeta(ev.archetypeId, ev.toPhase);
              const details: string[] = [];
              if (ev.shieldGained > 0) details.push(`护盾 +${ev.shieldGained}`);
              if (ev.spdDelta > 0) details.push(`速度 +${ev.spdDelta}`);
              const basePhaseDelayMs = Math.max(
                resolveBossCeremonyDelayMs(ev.bossUid),
                lastBossInterruptDelayMs,
              );
              const bossPhaseDelayMs =
                lastPhaseCeremonyDelayMs >= 0
                  ? Math.max(basePhaseDelayMs, lastPhaseCeremonyDelayMs + SEQUENTIAL_BOSS_CEREMONY_STAGGER_MS)
                  : basePhaseDelayMs;
              phaseDelayByEvIdx.set(evIdx, bossPhaseDelayMs);
              lastPhaseCeremonyDelayMs = bossPhaseDelayMs;
              const phaseSeedSalt =
                phaseCeremonyCount > 0 ? Math.imul(phaseCeremonyCount, 0x9e3779b9) : 0;
              phaseCeremonyCount += 1;
              const phasePayload = {
                fromPhase: ev.fromPhase,
                toPhase: ev.toPhase,
                phaseTitle: meta.phaseTitle,
                detailTag: details.join(' · '),
                bossPos: BATTLE_STAGE_SLOTS.foeFront,
                viewportWidth: VIEWPORT.width,
                viewportHeight: VIEWPORT.height,
                seed: (state.seed ^ state.tick ^ phaseSeedSalt) >>> 0,
              };
              this.scheduleBossCeremony(bossPhaseDelayMs, () => {
                this.bossStageDirector.triggerPhaseChange(phasePayload);
              });
              if (!playedBossGong) {
                if (bossPhaseDelayMs > 0) {
                  this.audio.playCue('boss-gong', {
                    delaySec: Math.min(0.85, bossPhaseDelayMs / 1000),
                  });
                } else {
                  this.audio.playCue('boss-gong');
                }
                playedBossGong = true;
              }
              break;
            }
            case 'boss_charge_started':
              if (!playedBossGong) {
                if (maxStepMotionDelayMs > 0) {
                  this.audio.playCue('boss-gong', {
                    delaySec: Math.min(0.85, maxStepMotionDelayMs / 1000),
                  });
                } else {
                  this.audio.playCue('boss-gong');
                }
                playedBossGong = true;
              }
              break;
            case 'boss_charge_interrupted': {
              if (state.phase === 'gameover') break;
              const bossDefeatedEv = state.lastEvents.find((e) => e.type === 'boss_defeated');
              const precedingPhase = findNearestPrecedingPhaseEntry(evIdx)?.ev;
              const archId =
                state.battle?.bossState?.archetypeId ??
                precedingPhase?.archetypeId ??
                (firstPhaseChangedEv?.type === 'boss_phase_changed'
                  ? firstPhaseChangedEv.archetypeId
                  : undefined) ??
                (bossDefeatedEv?.type === 'boss_defeated'
                  ? bossDefeatedEv.archetypeId
                  : undefined) ??
                prevBattleView?.bossStage?.archetypeId ??
                (ev.ultimateId === 'abyss_fume_cataclysm'
                  ? 'f5_abyss_fume'
                  : ev.ultimateId === 'brazier_cataclysm'
                    ? 'f5_warden_brazier'
                    : ev.ultimateId === 'fume_blight'
                      ? 'f3_fume'
                      : ev.ultimateId === 'kiln_inferno'
                        ? 'f3_kiln'
                        : 'f3_abyss');
              const phase =
                ev.phase ??
                precedingPhase?.toPhase ??
                prevBattleView?.bossStage?.phase ??
                (firstPhaseChangedEv?.type === 'boss_phase_changed'
                  ? firstPhaseChangedEv.fromPhase
                  : bossDefeatedEv?.type === 'boss_defeated'
                    ? bossDefeatedEv.finalPhase
                    : state.battle?.bossState?.phase) ??
                1;
              const meta = getBossPresentationMeta(archId, phase, ev.ultimateId);
              const directBossHitDelayMs = this.scratchLastHitDelayMsByUid.get(ev.bossUid);
              const interruptDelayMs =
                ev.reason === 'clear_adds' || directBossHitDelayMs === undefined
                  ? Math.max(
                      directBossHitDelayMs ?? 0,
                      maxFoeHitDelayMs,
                      maxDefeatDelayMs,
                      maxStepMotionDelayMs,
                    )
                  : directBossHitDelayMs;
              if (interruptDelayMs > lastBossInterruptDelayMs) {
                lastBossInterruptDelayMs = interruptDelayMs;
              }
              const interruptPayload = {
                ultimateName: meta.ultimateName,
                selfDamage: ev.selfDamage,
                vulnerableApplied: ev.vulnerableApplied,
                bossPos: BATTLE_STAGE_SLOTS.foeFront,
                seed: (state.seed ^ state.tick) >>> 0,
              };
              this.scheduleBossCeremony(interruptDelayMs, () => {
                this.bossStageDirector.triggerChargeInterrupt(interruptPayload);
              });
              if (!playedShieldBreakInStep) {
                const rawInterruptBossElem =
                  this.scratchMergedElem.get(ev.bossUid) ??
                  state.battle?.enemies.find((e) => e.uid === ev.bossUid)?.element ??
                  feedbackBattle?.foes.find((f) => f.instanceId === ev.bossUid)?.element ??
                  prevBattleView?.foes.find((f) => f.instanceId === ev.bossUid)?.element ??
                  vm.battle?.bossStage?.element ??
                  prevBattleView?.bossStage?.element;
                const interruptBossElem = isValidElementId(rawInterruptBossElem)
                  ? rawInterruptBossElem
                  : undefined;
                if (interruptBossElem !== undefined || interruptDelayMs > 0) {
                  this.audio.playCue('shield-break', {
                    ...(interruptBossElem !== undefined ? { element: interruptBossElem } : {}),
                    ...(interruptDelayMs > 0
                      ? { delaySec: Math.min(0.85, interruptDelayMs / 1000) }
                      : {}),
                  });
                } else {
                  this.audio.playCue('shield-break');
                }
                playedShieldBreakInStep = true;
              }
              break;
            }
            case 'boss_ultimate_unleashed': {
              const precedingPhaseEv = findNearestPrecedingPhaseEntry(evIdx)?.ev;
              const phaseChangedBeforeUlt = precedingPhaseEv !== undefined;
              const archId =
                state.battle?.bossState?.archetypeId ??
                precedingPhaseEv?.archetypeId ??
                (firstPhaseChangedEv?.type === 'boss_phase_changed'
                  ? firstPhaseChangedEv.archetypeId
                  : undefined) ??
                prevBattleView?.bossStage?.archetypeId ??
                (ev.ultimateId === 'abyss_fume_cataclysm'
                  ? 'f5_abyss_fume'
                  : ev.ultimateId === 'brazier_cataclysm'
                    ? 'f5_warden_brazier'
                    : ev.ultimateId === 'fume_blight'
                      ? 'f3_fume'
                      : ev.ultimateId === 'kiln_inferno'
                        ? 'f3_kiln'
                        : 'f3_abyss');
              const phase =
                ev.phase ??
                (precedingPhaseEv !== undefined
                  ? precedingPhaseEv.toPhase
                  : firstPhaseChangedEv?.type === 'boss_phase_changed'
                    ? firstPhaseChangedEv.fromPhase
                    : (state.battle?.bossState?.phase ??
                      prevBattleView?.bossStage?.phase ??
                      (ev.ultimateId === 'abyss_fume_cataclysm'
                        ? ev.element === 'wood'
                          ? 3
                          : ev.element === 'water'
                            ? 2
                            : 1
                        : ev.ultimateId === 'brazier_cataclysm'
                          ? ev.element === 'earth'
                            ? 3
                            : ev.element === 'fire'
                              ? 2
                              : 1
                          : 1)));
              const ultTargetRow =
                ev.targetRow ??
                (phaseChangedBeforeUlt &&
                precedingPhaseEv.toPhase >= 2 &&
                (archId === 'f3_fume' || archId === 'f5_abyss_fume')
                  ? ('all' as const)
                  : (prevBattleView?.bossStage?.charge?.targetRow ??
                    ((archId === 'f3_fume' || archId === 'f5_abyss_fume') && phase === 1
                      ? ('back' as const)
                      : ('all' as const))));
              const meta = getBossPresentationMeta(archId, phase, ev.ultimateId, ev.element);
              const rawUltDelayMs = this.scratchBossUltDelayByUid.get(ev.bossUid) ?? 0;
              const ultVisualDelayMs = this.reducedMotion ? 0 : Math.max(0, Math.min(800, Math.round(rawUltDelayMs)));
              const suppressBossUltFlash =
                this.reducedMotion ||
                this.reducedStimulus ||
                this.vfx.wouldExceedFlashRateAt(ultVisualDelayMs);
              if (!suppressBossUltFlash) {
                this.vfx.recordExternalFlash(ultVisualDelayMs);
              }
              this.bossStageDirector.triggerUltimateUnleashed({
                ultimateName: meta.ultimateName,
                ultimateId: ev.ultimateId,
                archetypeId: archId,
                element: ev.element,
                totalDamage: ev.totalDamage,
                targetsHit: ev.targetsHit,
                targetRow: ultTargetRow,
                ...(ultVisualDelayMs > 0 ? { delayMs: ultVisualDelayMs } : {}),
                ...(suppressBossUltFlash ? { suppressFlash: true } : {}),
              });
              this.audio.playElementalCombatSfx({
                element: ev.element,
                tier: 'ultimate',
                ...(ultTargetRow === 'all' ? { isAoe: true } : {}),
                ...(bossUltPiercedShield
                  ? { piercesShield: true }
                  : bossUltShieldAbsorbed
                    ? { shieldAbsorbed: true }
                    : {}),
                ...(rawUltDelayMs > 0 ? { delaySec: Math.min(0.85, rawUltDelayMs / 1000) } : {}),
              });
              break;
            }
            case 'boss_summoned': {
              if (state.phase === 'gameover') break;
              const sp = CONTENT_PACK.species.find((s) => s.id === ev.speciesId);
              const resolvedFoes = vm.battle !== null ? resolveBattleUnits(vm.battle).foes : [];
              const summonedEntry = resolvedFoes.find((f) => f.unit.instanceId === ev.summonedUid);
              const slot0Occupied = resolvedFoes.some(
                (f) =>
                  !f.isFront &&
                  f.pos.x === BATTLE_STAGE_SLOTS.foeBackSlots[0].x &&
                  f.pos.y === BATTLE_STAGE_SLOTS.foeBackSlots[0].y,
              );
              const slotPos =
                summonedEntry?.pos ??
                (slot0Occupied
                  ? BATTLE_STAGE_SLOTS.foeBackSlots[1]
                  : BATTLE_STAGE_SLOTS.foeBackSlots[0]);
              const nearestSummonPhase = findNearestPrecedingPhaseEntry(evIdx);
              const nearestSummonPhaseDelayMs =
                nearestSummonPhase !== null ? (phaseDelayByEvIdx.get(nearestSummonPhase.index) ?? 0) : 0;
              const summonDelayMs = Math.max(
                resolveBossCeremonyDelayMs(ev.bossUid),
                lastBossInterruptDelayMs,
                nearestSummonPhaseDelayMs,
              );
              const summonPayload = {
                speciesName: sp?.name ?? ev.speciesId,
                slotPos: { x: slotPos.x, y: slotPos.y },
              };
              this.scheduleBossCeremony(summonDelayMs, () => {
                this.bossStageDirector.triggerSummonArrival(summonPayload);
              });
              const summonElem = isValidElementId(sp?.element) ? sp.element : undefined;
              if (summonElem !== undefined || summonDelayMs > 0) {
                this.audio.playCue('unit-swap', {
                  ...(summonElem !== undefined ? { element: summonElem } : {}),
                  ...(summonDelayMs > 0 ? { delaySec: Math.min(0.85, summonDelayMs / 1000) } : {}),
                });
              } else {
                this.audio.playCue('unit-swap');
              }
              break;
            }
            case 'boss_element_shifted': {
              if (state.phase === 'gameover') break;
              const nearestShiftPhase = findNearestPrecedingPhaseEntry(evIdx);
              const matchedPhaseDelayMs =
                nearestShiftPhase !== null ? (phaseDelayByEvIdx.get(nearestShiftPhase.index) ?? 0) : 0;
              const baseShiftDelayMs = Math.max(
                resolveBossCeremonyDelayMs(ev.bossUid),
                lastBossInterruptDelayMs,
                matchedPhaseDelayMs,
              );
              const shiftDelayMs =
                lastShiftCeremonyDelayMs >= 0 && baseShiftDelayMs <= lastShiftCeremonyDelayMs
                  ? lastShiftCeremonyDelayMs + SEQUENTIAL_BOSS_CEREMONY_STAGGER_MS
                  : baseShiftDelayMs;
              lastShiftCeremonyDelayMs = shiftDelayMs;
              const shiftSeedSalt =
                shiftCeremonyCount > 0 ? Math.imul(shiftCeremonyCount, 0x9e3779b9) : 0;
              shiftCeremonyCount += 1;
              const shiftPayload = {
                fromElement: ev.fromElement,
                toElement: ev.toElement,
                bossPos: BATTLE_STAGE_SLOTS.foeFront,
                seed: (state.seed ^ state.tick ^ shiftSeedSalt) >>> 0,
              };
              this.scheduleBossCeremony(shiftDelayMs, () => {
                this.bossStageDirector.triggerElementShift(shiftPayload);
              });
              if (!playedBossGong) {
                if (shiftDelayMs > 0) {
                  this.audio.playCue('boss-gong', {
                    delaySec: Math.min(0.85, shiftDelayMs / 1000),
                  });
                } else {
                  this.audio.playCue('boss-gong');
                }
                playedBossGong = true;
              }
              break;
            }
            case 'boss_defeated': {
              const meta = getBossPresentationMeta(ev.archetypeId, ev.finalPhase);
              const rewards: string[] = [];
              if (ev.partyHealAmount > 0) rewards.push(`全队回血 +${ev.partyHealAmount}`);
              if (ev.relicRewardGranted) {
                const relicId =
                  (typeof ev.relicId === 'string' && ev.relicId.length > 0
                    ? ev.relicId
                    : undefined) ?? state.relics[state.relics.length - 1]?.id;
                const relicDef =
                  relicId !== undefined
                    ? CONTENT_PACK.relics.find((r) => r.id === relicId)
                    : undefined;
                rewards.push(relicDef !== undefined ? `获赠「${relicDef.name}」` : '获赠遗物');
              }
              const bossDefeatCueDelayMs =
                ev.outcome === 'pacted'
                  ? Math.max(maxDefeatDelayMs, bindSuccessDelayMs)
                  : maxDefeatDelayMs;
              if (this.battleOutroRemainingSec > 0 && bossDefeatCueDelayMs > 0) {
                const scheduledBossDefeatDelaySec = Math.min(1.2, bossDefeatCueDelayMs / 1000);
                this.battleOutroRemainingSec = Math.max(
                  this.battleOutroRemainingSec,
                  scheduledBossDefeatDelaySec + 0.42,
                );
              }
              const defeatPayload = {
                isFinalBoss: ev.floor >= state.maxFloors,
                archetypeId: ev.archetypeId,
                maxPhases: meta.maxPhases,
                outcome: ev.outcome,
                bossName: meta.bossTitle.includes(meta.bossName)
                  ? meta.bossTitle
                  : `${meta.bossTitle} · ${meta.bossName}`,
                rewardSummary: rewards.join(' · '),
                viewportWidth: VIEWPORT.width,
                viewportHeight: VIEWPORT.height,
              };
              this.scheduleBossCeremony(
                bossDefeatCueDelayMs,
                () => {
                  this.bossStageDirector.triggerBossDefeated(defeatPayload);
                },
                { isVictoryCeremony: true },
              );
              if (bossDefeatCueDelayMs > 0) {
                this.audio.playCue('unlock-chime', {
                  delaySec: Math.min(0.85, bossDefeatCueDelayMs / 1000),
                });
              } else {
                this.audio.playCue('unlock-chime');
              }
              break;
            }
            default:
              break;
          }
        }
      }

      if (isDeferredBattleStartFlush) {
        return;
      }

      for (const ev of state.lastEvents) {
        if (ev == null) continue;
        switch (ev.type) {
          case 'moved':
            this.audio.playCue('footstep');
            break;
          case 'shrine_claimed':
            if (!state.lastEvents.some((e) => e != null && e.type === 'reward_chosen')) {
              this.audio.playCue('heal');
            }
            break;
          case 'battle_reward_claimed':
            if (state.battleRewardMode === true) {
              this.audio.playCue('unlock-chime');
            }
            break;
          case 'battle_reward_skipped':
            if (state.battleRewardMode === true) {
              this.audio.playCue('ui-click', { variant: 'focus' });
            }
            break;
          case 'sanctuary_entered':
            if (state.sanctuaryMode === true) {
              this.audio.playCue('ui-click', { variant: 'confirm' });
            }
            break;
          case 'sanctuary_resolved':
            if (state.sanctuaryMode === true && (ev.choice === 'kindle' || ev.choice === 'meditate')) {
              this.audio.playCue('heal');
            }
            break;
          case 'vault_entered':
            if (state.vaultMode === true) {
              this.audio.playCue('ui-click', { variant: 'confirm' });
            }
            break;
          case 'vault_resolved':
            if (state.vaultMode === true && (ev.choice === 'plunder' || ev.choice === 'skim')) {
              if (ev.relicId) {
                this.audio.playCue('unlock-chime');
              } else if ((ev.healed ?? 0) > 0) {
                this.audio.playCue('heal');
              }
            }
            break;
          case 'altar_entered':
            if (state.altarMode === true) {
              this.audio.playCue('ui-click', { variant: 'focus' });
            }
            break;
          case 'elite_trial_entered':
            if (state.eliteTrialMode === true) {
              this.audio.playCue('ui-click', { variant: 'confirm' });
            }
            break;
          case 'elite_trial_resolved':
            if (state.eliteTrialMode !== true) {
              break;
            }
            if (ev.choice === 'leave') {
              this.audio.playCue('ui-click', { variant: 'focus' });
            } else if (
              ev.choice === 'accept' &&
              !state.lastEvents.some(
                (e) =>
                  e != null &&
                  state.battleRewardMode === true &&
                  e.type === 'battle_reward_claimed',
              ) &&
              ((typeof ev.relicId === 'string' && ev.relicId.length > 0) ||
                ev.rewardKind === 'high_bond_sigil')
            ) {
              const trialCueDelayMs = Math.max(maxDefeatDelayMs, bindSuccessDelayMs);
              if (trialCueDelayMs > 0) {
                this.audio.playCue('unlock-chime', {
                  delaySec: Math.min(0.85, trialCueDelayMs / 1000),
                });
              } else {
                this.audio.playCue('unlock-chime');
              }
            }
            break;
          case 'altar_resolved':
            if (state.altarMode !== true) {
              break;
            }
            if (ev.effect === 'left') {
              this.audio.playCue('ui-click', { variant: 'focus' });
            } else {
              this.audio.playCue('unlock-chime');
              const altarNode = Array.isArray(state.dungeon.altars)
                ? state.dungeon.altars.find((a) => a != null && a.id === ev.altarId)
                : undefined;
              const burstPos = altarNode?.pos != null ? altarNode.pos : state.dungeon.playerPos;
              if (
                !this.reducedMotion &&
                state.phase === 'explore' &&
                Number.isFinite(burstPos?.x) &&
                Number.isFinite(burstPos?.y)
              ) {
                this.altarBurst = {
                  x: burstPos.x,
                  y: burstPos.y,
                  elapsedSec: 0,
                  durationSec: this.reducedStimulus
                    ? ALTAR_BURST_REDUCED_DURATION_SEC
                    : ALTAR_BURST_DURATION_SEC,
                };
              }
            }
            break;
          case 'secret_room_revealed':
            if (state.secretRoomMode === true && !this.audio.isMuted()) {
              this.audio.playSecretRevealSfx();
            }
            break;
          case 'secret_room_claimed':
            if (state.secretRoomMode === true && !this.audio.isMuted()) {
              if (typeof ev.relicId === 'string' && ev.relicId.trim().length > 0) {
                this.audio.playCue('unlock-chime');
              } else if (typeof ev.healAmount === 'number' && ev.healAmount > 0) {
                this.audio.playCue('heal');
              } else {
                this.audio.playCue('ui-click', { variant: 'confirm' });
              }
            }
            break;
          case 'trap_triggered': {
            if (state.trapMode !== true) {
              break;
            }
            if (ev.kind === 'spike_plate') {
              this.audio.playCue('hit-light', { element: 'metal' });
            } else if (ev.kind === 'ember_vent') {
              this.audio.playCue('hit-light', { element: 'fire' });
            } else {
              this.audio.playCue('weakness-add', { element: 'wood' });
            }
            if (
              state.phase === 'explore' &&
              Number.isFinite(ev.pos?.x) &&
              Number.isFinite(ev.pos?.y)
            ) {
              const calmBurst = this.reducedMotion || this.reducedStimulus;
              this.trapBurst = {
                x: ev.pos.x,
                y: ev.pos.y,
                kind: ev.kind,
                elapsedSec: 0,
                durationSec: calmBurst
                  ? TRAP_BURST_REDUCED_DURATION_SEC
                  : TRAP_BURST_DURATION_SEC,
              };
            }
            break;
          }
          case 'corrode_tide_surge': {
            if (state.floorThemeMode !== true) {
              break;
            }
            this.audio.playCue('weakness-add', { element: 'water' });
            if (
              state.phase === 'explore' &&
              Number.isFinite(ev.pos?.x) &&
              Number.isFinite(ev.pos?.y)
            ) {
              const calmBurst = this.reducedMotion || this.reducedStimulus;
              this.tideSurgeBurst = {
                x: ev.pos.x,
                y: ev.pos.y,
                elapsedSec: 0,
                durationSec: calmBurst
                  ? TIDE_SURGE_BURST_REDUCED_DURATION_SEC
                  : TIDE_SURGE_BURST_DURATION_SEC,
              };
            }
            break;
          }
          case 'unit_fainted': {
            if (feedbackBattle === null) {
              this.audio.playCue('unit-defeat');
            }
            break;
          }
          case 'floor_descended': {
            const newLevel = state.party.members[0]?.level ?? ev.floor;
            let anchorPos: Point2D = { x: VIEWPORT.width * 0.5, y: VIEWPORT.height * 0.5 };
            if (this.stageDungeonView.width > 0 && this.stageDungeonView.height > 0) {
              const pPos = state.dungeon.playerPos;
              const metrics = computeViewportMetrics(
                this.stageDungeonView,
                VIEWPORT.width,
                VIEWPORT.height,
                pPos,
              );
              const ax = metrics.originX + (pPos.x + 0.5) * metrics.tileSize;
              const ay = metrics.originY + (pPos.y + 0.5) * metrics.tileSize;
              if (Number.isFinite(ax) && Number.isFinite(ay)) {
                anchorPos = { x: ax, y: ay };
              }
            }
            const levelUpDelayMs = ev.isBossFloor ? 420 : 0;
            this.vfx.triggerLevelUp(newLevel, anchorPos, undefined, levelUpDelayMs);
            if (ev.isBossFloor) {
              this.audio.playCue('boss-gong');
            }
            this.audio.playLevelUpCue(ev.isBossFloor ? 0.42 : 0);
            break;
          }
          case 'fled':
            this.audio.playCue(ev.succeeded ? 'unit-swap' : 'ui-click', {
              variant: 'focus',
            });
            break;
          case 'active_switched':
            if (!playedBattleAudio) {
              const members = Array.isArray(state.party?.members) ? state.party.members : undefined;
              const switchedMember = members !== undefined ? members[ev.toIndex] : undefined;
              const switchedElement =
                switchedMember != null && isValidElementId(switchedMember.element)
                  ? switchedMember.element
                  : undefined;
              if (switchedElement !== undefined) {
                this.audio.playCue('unit-swap', { element: switchedElement });
              } else {
                this.audio.playCue('unit-swap');
              }
            }
            break;
          case 'encounter_triggered':
            if (ev.tier !== 'boss' && !playedBattleAudio) {
              this.audio.playCue('ui-click', { variant: 'confirm' });
            }
            break;
          case 'run_restarted':
            this.audio.playCue('ui-click', { variant: 'confirm' });
            break;
          case 'action_ignored':
            if (
              ev.reason === 'pact_condition_not_met' ||
              ev.reason === 'pact_attempts_exhausted'
            ) {
              this.audio.playCue('ui-click', { variant: 'focus' });
            }
            break;
          default:
            break;
        }
      }
    } finally {
      this.clearFeedbackScratch();
    }
  }

  private triggerBattleEventFeedback(
    battleEv: BattleEventView,
    battle: BattleView,
    posById: ReadonlyMap<string, Point2D>,
    fallbackPosById: ReadonlyMap<string, Point2D>,
    prevPosById: ReadonlyMap<string, Point2D>,
    elemById: ReadonlyMap<string, ElementId>,
    skipAudio = false,
    audioDelaySec?: number,
    motionDelayMs = 0,
    skillProfile?: SkillVfxProfile,
    shieldAbsorbed = 0,
    piercesActiveShield = false,
    multiHitIndex?: number,
    multiHitTotal?: number,
    aoeTargetIndex?: number,
    aoeTargetCount?: number,
    aoeSpanPos?: Point2D,
    emitAudioAoe = false,
    sourcePosById?: ReadonlyMap<string, Point2D>,
    sourceFallbackPosById?: ReadonlyMap<string, Point2D>,
    suppressAoeWaveAudio = false,
    audioMultiHitIndex?: number,
    audioMultiHitTotal?: number,
    omitAudioMultiHit = false,
    deferBeatAudioBeat?: number,
    deferBeatAudioPriority = 2,
    deferBeatAudioEventIdx = 0,
    fallbackBindTargetId?: string,
    fallbackBindElement?: ElementId,
  ): void {
    const resolvedSourcePosMap = sourcePosById ?? posById;
    const resolvedSourceFallbackMap = sourceFallbackPosById ?? fallbackPosById;
    const isSwap = battleEv.kind === 'swap';
    const isBindEvent =
      battleEv.kind === 'bind_attempt' ||
      battleEv.kind === 'bind_success' ||
      battleEv.kind === 'bind_fail_rage';
    const sourcePos = isSwap
      ? BATTLE_FIXED_ANCHORS.swapLanding
      : battleEv.sourceId !== null
        ? (resolvedSourcePosMap.get(battleEv.sourceId) ??
          resolvedSourceFallbackMap.get(battleEv.sourceId))
        : undefined;
    const effectiveTargetId =
      battleEv.targetId ??
      fallbackBindTargetId ??
      (battleEv.kind === 'bind_success' || battleEv.kind === 'bind_fail_rage'
        ? (battle.binding?.targetInstanceId ?? null)
        : null);
    const targetPos = isSwap
      ? resolveSwapBackRowPos(battleEv, prevPosById, posById, fallbackPosById)
      : effectiveTargetId !== null
        ? (posById.get(effectiveTargetId) ?? fallbackPosById.get(effectiveTargetId))
        : undefined;
    const element =
      isSwap || isBindEvent
        ? (effectiveTargetId !== null ? elemById.get(effectiveTargetId) : undefined) ??
          fallbackBindElement ??
          (battleEv.sourceId !== null ? elemById.get(battleEv.sourceId) : undefined)
        : (battleEv.sourceId !== null ? elemById.get(battleEv.sourceId) : undefined) ??
          (effectiveTargetId !== null ? elemById.get(effectiveTargetId) : undefined);
    const resolvedElement = skillProfile?.element ?? element;

    const codexButtonPos =
      battleEv.kind === 'bind_success' ? this.resolveCodexButtonCanvasPos() : undefined;
    const hasMultiHit =
      multiHitTotal !== undefined && multiHitTotal > 1 && multiHitIndex !== undefined;
    const resolvedAudioMultiHitIndex = omitAudioMultiHit
      ? undefined
      : (audioMultiHitIndex ?? multiHitIndex);
    const resolvedAudioMultiHitTotal = omitAudioMultiHit
      ? undefined
      : (audioMultiHitTotal ?? multiHitTotal);
    const hasAudioMultiHit =
      resolvedAudioMultiHitTotal !== undefined &&
      resolvedAudioMultiHitTotal > 1 &&
      resolvedAudioMultiHitIndex !== undefined;
    const hasMultiTargetAoe =
      aoeTargetCount !== undefined && aoeTargetCount > 1 && aoeTargetIndex !== undefined;

    this.vfx.trigger(battleEv, {
      ...(sourcePos !== undefined ? { sourcePos } : {}),
      ...(targetPos !== undefined ? { targetPos } : {}),
      ...(resolvedElement !== undefined ? { element: resolvedElement } : {}),
      ...(battle.binding !== null ? { bindChancePct: battle.binding.chancePct } : {}),
      ...(codexButtonPos !== undefined ? { codexButtonPos } : {}),
      ...(motionDelayMs > 0 ? { delayMs: motionDelayMs } : {}),
      ...(shieldAbsorbed > 0 ? { shieldAbsorbed } : {}),
      ...(piercesActiveShield ? { piercesShield: true } : {}),
      ...(hasMultiHit ? { multiHitIndex, multiHitTotal } : {}),
      ...(hasMultiTargetAoe
        ? {
            aoeTargetIndex,
            aoeTargetCount,
            ...(aoeSpanPos !== undefined ? { aoeSpanPos } : {}),
          }
        : {}),
      ...(skillProfile !== undefined
        ? {
            skillTier: skillProfile.tier,
            isAoe: skillProfile.isAoe,
            isDetonate: skillProfile.isDetonate,
          }
        : {}),
    });
    if (!skipAudio) {
      if (
        (battleEv.kind === 'hit' || battleEv.kind === 'crit') &&
        isValidElementId(resolvedElement)
      ) {
        if (!suppressAoeWaveAudio) {
          const sfxParams: ElementalCombatSfxParams = {
            element: resolvedElement,
            tier: skillProfile?.tier ?? (battleEv.kind === 'crit' ? 'heavy' : 'light'),
            relation:
              battleEv.effectiveness === 'advantage'
                ? 'advantage'
                : battleEv.effectiveness === 'disadvantage'
                  ? 'disadvantage'
                  : 'neutral',
            isCrit: battleEv.kind === 'crit',
            ...(piercesActiveShield
              ? { piercesShield: true }
              : shieldAbsorbed > 0
                ? { shieldAbsorbed: true }
                : {}),
            ...(hasAudioMultiHit
              ? {
                  multiHitIndex: resolvedAudioMultiHitIndex,
                  multiHitTotal: resolvedAudioMultiHitTotal,
                }
              : {}),
            ...(emitAudioAoe ? { isAoe: true } : {}),
            ...(audioDelaySec !== undefined ? { delaySec: audioDelaySec } : {}),
          };
          if (deferBeatAudioBeat !== undefined) {
            this.scratchDeferredAoeWaveSfx.push({
              kind: 'elemental',
              beat: deferBeatAudioBeat,
              delaySec: audioDelaySec ?? 0,
              kindPriority: deferBeatAudioPriority,
              eventIdx: deferBeatAudioEventIdx,
              params: sfxParams,
            });
          } else {
            this.audio.playElementalCombatSfx(sfxParams);
          }
        }
      } else if (deferBeatAudioBeat !== undefined) {
        this.scratchDeferredAoeWaveSfx.push({
          kind: 'battle_event',
          beat: deferBeatAudioBeat,
          delaySec: audioDelaySec ?? 0,
          kindPriority: deferBeatAudioPriority,
          eventIdx: deferBeatAudioEventIdx,
          battleEv,
          element: resolvedElement,
          audioDelaySec,
        });
      } else {
        this.audio.playBattleEvent(battleEv, resolvedElement, audioDelaySec);
      }
    }
  }

  private resolveCodexButtonCanvasPos(): Point2D {
    if (this.cachedCodexButtonPos !== null) {
      return this.cachedCodexButtonPos;
    }
    const codexBtn =
      typeof this.uiContainer?.querySelector === 'function'
        ? this.uiContainer.querySelector('.nc-codex-btn')
        : null;
    const btnRect =
      codexBtn !== null && typeof codexBtn.getBoundingClientRect === 'function'
        ? codexBtn.getBoundingClientRect()
        : undefined;
    const canvasRect =
      typeof this.game?.canvas?.getBoundingClientRect === 'function'
        ? this.game.canvas.getBoundingClientRect()
        : undefined;
    const projected = projectDomRectToCanvas(btnRect, canvasRect, VIEWPORT, { x: 1096, y: 24 });
    if (
      btnRect !== undefined &&
      canvasRect !== undefined &&
      btnRect.width > 0 &&
      btnRect.height > 0 &&
      canvasRect.width > 0 &&
      canvasRect.height > 0
    ) {
      this.cachedCodexButtonPos = projected;
    }
    return projected;
  }

  private redrawStage(): void {
    const ctx = this.stageCtx;
    const tex = this.stageTexture;
    if (ctx === null || tex === null) {
      return;
    }

    const vm = this.currentVm;
    const w = VIEWPORT.width;
    const h = VIEWPORT.height;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Pre-warm GPU texture uploads for warmup + both 1280x720 battle canvases BEFORE the main stage
    // overwrites (0, 0) so CrGpuMain uploads textures at boot with zero visual artifact.
    if (this.gpuWarmupReleaseFrames > 0 && typeof ctx.drawImage === 'function') {
      ctx.save();
      ctx.globalAlpha = 0.01;
      if (
        this.gpuWarmupCanvas !== null &&
        this.gpuWarmupCanvas.width > 0 &&
        this.gpuWarmupCanvas.height > 0
      ) {
        ctx.drawImage(this.gpuWarmupCanvas, 0, 0, 1, 1, 0, 0, 1, 1);
      }
      if (
        this.battleBackdropCanvas !== null &&
        this.battleBackdropCanvas.width > 0 &&
        this.battleBackdropCanvas.height > 0
      ) {
        ctx.drawImage(this.battleBackdropCanvas, 0, 0, 1, 1, 0, 0, 1, 1);
      }
      if (
        this.battleSpotlightCanvas !== null &&
        this.battleSpotlightCanvas.width > 0 &&
        this.battleSpotlightCanvas.height > 0
      ) {
        ctx.drawImage(this.battleSpotlightCanvas, 0, 0, 1, 1, 0, 0, 1, 1);
      }
      ctx.restore();
    }

    const entSnap = this.battleEntrance.getSnapshot();
    if (
      entSnap.active &&
      entSnap.renderScene === 'explore' &&
      this.battleEntranceExploreVm !== null
    ) {
      const dungeonView = this.battleEntranceExploreDungeonView ?? this.stageDungeonView;
      const focusPos = this.scratchEntranceFocusPos;
      focusPos.x = entSnap.cameraFocusX;
      focusPos.y = entSnap.cameraFocusY;
      this.scratchEntranceExploreOpts.dungeonView = dungeonView;
      this.scratchEntranceExploreOpts.cameraOverride = focusPos;
      this.scratchEntranceExploreOpts.spritesOverride = this.battleEntranceExploreSprites;
      ctx.save();
      try {
        if (entSnap.cameraZoom > 1.0005) {
          ctx.translate(w * 0.5, h * 0.5);
          ctx.scale(entSnap.cameraZoom, entSnap.cameraZoom);
          ctx.translate(-w * 0.5, -h * 0.5);
        }
        this.renderExploreStage(
          ctx,
          this.battleEntranceExploreVm,
          w,
          h,
          this.scratchEntranceExploreOpts,
        );
        if (dungeonView.width > 0 && dungeonView.height > 0) {
          const metrics = computeViewportMetrics(dungeonView, w, h, focusPos);
          const ex = metrics.originX + (entSnap.enemyWorldPos.x + 0.5) * metrics.tileSize;
          const ey = metrics.originY + (entSnap.enemyWorldPos.y + 0.5) * metrics.tileSize;
          this.battleEntrance.drawExploreAlert(ctx, ex, ey, metrics.tileSize, w, h);
        }
      } finally {
        this.scratchEntranceExploreOpts.dungeonView = undefined;
        this.scratchEntranceExploreOpts.spritesOverride = EMPTY_STAGE_ENCOUNTER_SPRITES;
        ctx.restore();
      }
      this.battleEntrance.drawOverlay(ctx, w, h);
    } else if (vm.phase === 'battle' && vm.battle !== null) {
      this.renderBattleStage(ctx, vm.battle, w, h, false, entSnap.active ? entSnap : null);
      if (entSnap.active) {
        if (entSnap.phase === 'arrive') {
          const bannerLayout =
            vm.battle.bossStage !== undefined
              ? computeBossArriveBannerLayout(w, h)
              : computeBattleArriveBannerLayout(w, h);
          ctx.save();
          try {
            ctx.translate(bannerLayout.translateX, bannerLayout.translateY);
            if (bannerLayout.scale !== 1) {
              ctx.scale(bannerLayout.scale, bannerLayout.scale);
            }
            this.battleEntrance.drawOverlay(ctx, bannerLayout.directorWidth, h);
          } finally {
            ctx.restore();
          }
        } else {
          this.battleEntrance.drawOverlay(ctx, w, h);
        }
        if (vm.battle.bossStage !== undefined && entSnap.bannerAlpha > 0.01) {
          const calm = this.reducedMotion || this.reducedStimulus;
          drawBossEntranceWarning(
            ctx,
            vm.battle.bossStage.archetypeId,
            this.elapsedSec,
            calm,
            w,
            h,
            entSnap.bannerAlpha,
          );
        }
      }
    } else if (this.battleOutroView !== null && this.battleOutroRemainingSec > 0) {
      this.renderBattleStage(ctx, this.battleOutroView, w, h, this.battleOutroHideFoePlate);
    } else if (vm.phase === 'victory' || vm.phase === 'gameover') {
      this.renderSettlementStage(ctx, vm, w, h);
      if (this.bossStageDirector.isActive()) {
        this.bossStageDirector.drawOverlay(ctx, w, h);
      }
    } else {
      this.renderExploreStage(ctx, vm, w, h);
      if (this.bossStageDirector.isActive()) {
        this.bossStageDirector.drawOverlay(ctx, w, h);
      }
    }

    ctx.restore();
    tex.refresh();
  }

  // ===========================================================================
  // Explore Stage
  // ===========================================================================

  private renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
    entranceOpts?: {
      readonly dungeonView?: DungeonRenderView;
      readonly cameraOverride: Point2D;
      readonly spritesOverride: readonly StageEncounterSprite[];
    },
  ): void {
    const animTime = this.getAnimTimeSec();
    const activeDungeonView = entranceOpts?.dungeonView ?? this.stageDungeonView;
    const visibleSprites =
      entranceOpts?.spritesOverride ??
      (activeDungeonView.width > 0 && activeDungeonView.height > 0
        ? this.collectVisibleEncounterSprites(vm)
        : EMPTY_STAGE_ENCOUNTER_SPRITES);
    SCRATCH_EXPLORE_PLAYER_POS.x = vm.dungeon.playerX;
    SCRATCH_EXPLORE_PLAYER_POS.y = vm.dungeon.playerY;
    const playerPos: Point = SCRATCH_EXPLORE_PLAYER_POS;
    const isStepGliding =
      entranceOpts === undefined &&
      this.playerGlideFrom !== null &&
      this.playerGlideTo !== null &&
      samePoint(this.playerGlideTo, playerPos);
    const calmWallBump = this.reducedMotion || this.reducedStimulus;
    const hasWallBump = entranceOpts === undefined && !calmWallBump && this.playerWallBump !== null;
    const renderPos = isStepGliding ? this.getCurrentPlayerVisualPos(playerPos) : playerPos;
    const cameraPos: Point2D = entranceOpts?.cameraOverride ?? renderPos;
    let hasAdjacentEncounter = false;
    for (let i = 0; i < visibleSprites.length; i += 1) {
      const enc = visibleSprites[i];
      if (enc != null && enc.pos != null && manhattan(enc.pos, playerPos) <= 1) {
        hasAdjacentEncounter = true;
        break;
      }
    }

    let hasPlayerOnFloorLandmark = false;
    if (this.runState !== null) {
      const d = this.runState.dungeon;
      const traps = d.traps;
      if (Array.isArray(traps)) {
        for (let i = 0; i < traps.length; i += 1) {
          const trap = traps[i];
          if (trap != null && trap.visible !== false && trap.pos != null && samePoint(trap.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && Array.isArray(d.vaults)) {
        for (let i = 0; i < d.vaults.length; i += 1) {
          const vault = d.vaults[i];
          if (vault != null && vault.pos != null && samePoint(vault.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && Array.isArray(d.sanctuaries)) {
        for (let i = 0; i < d.sanctuaries.length; i += 1) {
          const sanc = d.sanctuaries[i];
          if (sanc != null && sanc.pos != null && samePoint(sanc.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && Array.isArray(d.altars)) {
        for (let i = 0; i < d.altars.length; i += 1) {
          const altar = d.altars[i];
          if (altar != null && altar.pos != null && samePoint(altar.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && Array.isArray(d.eliteTrials)) {
        for (let i = 0; i < d.eliteTrials.length; i += 1) {
          const trial = d.eliteTrials[i];
          if (trial != null && trial.pos != null && samePoint(trial.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (
        !hasPlayerOnFloorLandmark &&
        this.runState.secretRoomMode === true &&
        Array.isArray(d.secretRooms)
      ) {
        for (let i = 0; i < d.secretRooms.length; i += 1) {
          const sr = d.secretRooms[i];
          if (
            sr != null &&
            sr.revealed === true &&
            sr.claimed !== true &&
            sr.pos != null &&
            samePoint(sr.pos, playerPos)
          ) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && Array.isArray(d.encounters)) {
        for (let i = 0; i < d.encounters.length; i += 1) {
          const enc = d.encounters[i];
          if (enc != null && enc.resolved === true && enc.pos != null && samePoint(enc.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
    }

    const deferPlayerTokenToPassC =
      hasAdjacentEncounter || isStepGliding || hasWallBump || hasPlayerOnFloorLandmark;

    const hasSecretRevealShake =
      entranceOpts === undefined &&
      !this.reducedMotion &&
      !this.reducedStimulus &&
      this.secretRevealBurst !== null &&
      this.secretRevealBurst.elapsedSec < SECRET_REVEAL_SHAKE_DURATION_SEC;
    if (hasSecretRevealShake && this.secretRevealBurst !== null) {
      const shakeP = clamp(
        this.secretRevealBurst.elapsedSec / SECRET_REVEAL_SHAKE_DURATION_SEC,
        0,
        1,
      );
      const shakeAmp = (1 - shakeP) * (1 - shakeP) * 2.5;
      const shakeX = Math.sin(shakeP * Math.PI * 6) * shakeAmp;
      const shakeY = Math.cos(shakeP * Math.PI * 4) * shakeAmp * 0.6;
      ctx.save();
      ctx.translate(shakeX, shakeY);
    }

    try {
    SCRATCH_DUNGEON_VIEWPORT_OPTS.skipPlayerToken = deferPlayerTokenToPassC;
    SCRATCH_DUNGEON_VIEWPORT_OPTS.cameraX = cameraPos.x;
    SCRATCH_DUNGEON_VIEWPORT_OPTS.cameraY = cameraPos.y;
    drawDungeonViewport(ctx, activeDungeonView, width, height, animTime, SCRATCH_DUNGEON_VIEWPORT_OPTS);

    if (activeDungeonView.width <= 0 || activeDungeonView.height <= 0) {
      return;
    }

    const metrics = computeViewportMetrics(
      activeDungeonView,
      width,
      height,
      cameraPos,
      SCRATCH_VIEWPORT_METRICS,
    );
    const { tileSize, originX, originY } = metrics;

    // Subtle sealed ward ring if stairs are locked and currently visible
    if (this.runState !== null && !this.runState.dungeon.stairsUnlocked) {
      const stairsPos = this.runState.dungeon.stairsPos;
      if (isTileVisible(this.runState.dungeon, stairsPos)) {
        const sx = originX + (stairsPos.x + 0.5) * tileSize;
        const sy = originY + (stairsPos.y + 0.5) * tileSize;
        ctx.save();
        ctx.strokeStyle = withAlpha(PALETTE.dangerCoral, 0.85);
        ctx.lineWidth = 1.6;
        ctx.setLineDash(DASH_STAIRS_LOCKED);
        ctx.beginPath();
        ctx.arc(sx, sy, tileSize * 0.42, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Pass A0: Resolved encounter remnants (ash cross for defeated, jade seal ring for pacted), sanctuary hearths, vaults, blood-pact altars & corridor traps
    if (this.runState !== null) {
      this.drawResolvedRemnants(ctx, this.runState.dungeon, metrics);
      this.drawSanctuaryHearths(ctx, this.runState.dungeon, metrics, animTime);
      this.drawVaultLandmark(ctx, this.runState.dungeon, metrics, animTime);
      this.drawAltarLandmark(ctx, this.runState.dungeon, metrics, animTime);
      this.drawEliteTrialLandmark(ctx, this.runState.dungeon, metrics, animTime);
      this.drawTrapLandmark(ctx, this.runState.dungeon, metrics, animTime);
    }

    // Pass A: Chasing beast movement trails (strictly clipped to currently visible tiles)
    if (this.runState !== null) {
      this.drawChasingTrails(ctx, this.runState.dungeon, metrics);
    }

    // Pass A1.5: Subtle zero-GC warm-lantern breadcrumbs & destination corner brackets for active click-to-path auto-walk
    if (
      entranceOpts === undefined &&
      this.hasActiveExploreAutoWalk() &&
      Number.isFinite(tileSize) &&
      tileSize > 0 &&
      Number.isFinite(originX) &&
      Number.isFinite(originY)
    ) {
      const calmCrumb = this.reducedMotion || this.reducedStimulus;
      const head = this.exploreAutoWalkHead;
      const len = this.exploreAutoWalkLen;
      const lastIdx = len - 1;
      const stepX = this.exploreAutoWalkStepX;
      const stepY = this.exploreAutoWalkStepY;
      ctx.save();
      try {
        ctx.setLineDash(DASH_EMPTY);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const haloR = tileSize * 0.13;
        const inkR = tileSize * (calmCrumb ? 0.08 : 0.085);
        const dotR = tileSize * (calmCrumb ? 0.058 : 0.065);
        for (let i = head; i < lastIdx; i += 1) {
          const tx = stepX[i]!;
          const ty = stepY[i]!;
          const cx = originX + (tx + 0.5) * tileSize;
          const cy = originY + (ty + 0.5) * tileSize;
          if (
            !Number.isFinite(cx) ||
            !Number.isFinite(cy) ||
            cx + tileSize < 0 ||
            cx - tileSize > width ||
            cy + tileSize < 0 ||
            cy - tileSize > height
          ) {
            continue;
          }
          if (!calmCrumb) {
            ctx.beginPath();
            ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
            ctx.fillStyle = AUTOWALK_CRUMB_HALO_FULL;
            ctx.fill();
          }
          ctx.beginPath();
          ctx.arc(cx, cy, inkR, 0, Math.PI * 2);
          ctx.fillStyle = calmCrumb ? AUTOWALK_CRUMB_INK_CALM : AUTOWALK_CRUMB_INK_FULL;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
          ctx.fillStyle = calmCrumb ? AUTOWALK_CRUMB_DOT_CALM : AUTOWALK_CRUMB_DOT_FULL;
          ctx.fill();
        }

        // Destination corner bracket + subtle center pip on final target tile
        const destX = stepX[lastIdx]!;
        const destY = stepY[lastIdx]!;
        const fx = originX + destX * tileSize;
        const fy = originY + destY * tileSize;
        if (
          Number.isFinite(fx) &&
          Number.isFinite(fy) &&
          fx + tileSize >= 0 &&
          fx <= width &&
          fy + tileSize >= 0 &&
          fy <= height
        ) {
          const inset = tileSize * 0.15;
          const arm = tileSize * 0.17;
          const x0 = fx + inset;
          const y0 = fy + inset;
          const x1 = fx + tileSize - inset;
          const y1 = fy + tileSize - inset;
          ctx.beginPath();
          ctx.moveTo(x0, y0 + arm);
          ctx.lineTo(x0, y0);
          ctx.lineTo(x0 + arm, y0);
          ctx.moveTo(x1 - arm, y0);
          ctx.lineTo(x1, y0);
          ctx.lineTo(x1, y0 + arm);
          ctx.moveTo(x0, y1 - arm);
          ctx.lineTo(x0, y1);
          ctx.lineTo(x0 + arm, y1);
          ctx.moveTo(x1 - arm, y1);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x1, y1 - arm);
          ctx.strokeStyle = calmCrumb ? AUTOWALK_DEST_INK_CALM : AUTOWALK_DEST_INK_FULL;
          ctx.lineWidth = 2.6;
          ctx.stroke();
          ctx.strokeStyle = calmCrumb ? AUTOWALK_DEST_BRACKET_CALM : AUTOWALK_DEST_BRACKET_FULL;
          ctx.lineWidth = 1.45;
          ctx.stroke();

          const dcx = fx + tileSize * 0.5;
          const dcy = fy + tileSize * 0.5;
          ctx.beginPath();
          ctx.arc(dcx, dcy, tileSize * 0.055, 0, Math.PI * 2);
          ctx.fillStyle = calmCrumb ? AUTOWALK_CRUMB_DOT_CALM : AUTOWALK_CRUMB_DOT_FULL;
          ctx.fill();
        }
      } finally {
        ctx.setLineDash(DASH_EMPTY);
        ctx.restore();
      }
    }

    // Pass A1.5b: Subtle zero-GC ghost path preview & semantic hover tile reticle (R73)
    if (
      entranceOpts === undefined &&
      !this.hasActiveExploreAutoWalk() &&
      this.hasActiveExploreHoverPreview() &&
      this.canInteractWithExploreStage() &&
      Number.isFinite(tileSize) &&
      tileSize > 0 &&
      Number.isFinite(originX) &&
      Number.isFinite(originY)
    ) {
      const calmHover = this.reducedMotion || this.reducedStimulus;
      const hoverKind = this.exploreHoverKind;
      const hoverLen = this.exploreHoverPathLen;
      const dotInkColor = calmHover ? HOVER_PATH_DOT_INK_CALM : HOVER_PATH_DOT_INK_FULL;
      const dotFillColor =
        hoverKind === 'hazard'
          ? calmHover
            ? HOVER_PATH_DOT_HAZARD_CALM
            : HOVER_PATH_DOT_HAZARD_FULL
          : hoverKind === 'interact'
            ? calmHover
              ? HOVER_PATH_DOT_INTERACT_CALM
              : HOVER_PATH_DOT_INTERACT_FULL
            : calmHover
              ? HOVER_PATH_DOT_SAFE_CALM
              : HOVER_PATH_DOT_SAFE_FULL;
      const dotHaloColor =
        hoverKind === 'hazard'
          ? HOVER_PATH_DOT_HAZARD_HALO
          : hoverKind === 'interact'
            ? HOVER_PATH_DOT_INTERACT_HALO
            : HOVER_PATH_DOT_SAFE_HALO;
      const reticleInkColor = calmHover ? HOVER_RETICLE_INK_CALM : HOVER_RETICLE_INK_FULL;
      const reticleStrokeColor =
        hoverKind === 'hazard'
          ? calmHover
            ? HOVER_RETICLE_HAZARD_CALM
            : HOVER_RETICLE_HAZARD_FULL
          : hoverKind === 'interact'
            ? calmHover
              ? HOVER_RETICLE_INTERACT_CALM
              : HOVER_RETICLE_INTERACT_FULL
            : calmHover
              ? HOVER_RETICLE_SAFE_CALM
              : HOVER_RETICLE_SAFE_FULL;
      const reticleWashColor =
        hoverKind === 'hazard'
          ? HOVER_RETICLE_HAZARD_FILL
          : hoverKind === 'interact'
            ? HOVER_RETICLE_INTERACT_FILL
            : HOVER_RETICLE_SAFE_FILL;

      ctx.save();
      try {
        ctx.setLineDash(DASH_EMPTY);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (hoverLen >= 2) {
          const stepX = this.exploreHoverStepX;
          const stepY = this.exploreHoverStepY;
          const lastIdx = hoverLen - 1;
          const haloR = tileSize * 0.095;
          const inkR = tileSize * (calmHover ? 0.056 : 0.062);
          const dotR = tileSize * (calmHover ? 0.04 : 0.045);
          for (let i = 0; i < lastIdx; i += 1) {
            const tx = stepX[i]!;
            const ty = stepY[i]!;
            const cx = originX + (tx + 0.5) * tileSize;
            const cy = originY + (ty + 0.5) * tileSize;
            if (
              !Number.isFinite(cx) ||
              !Number.isFinite(cy) ||
              cx + tileSize < 0 ||
              cx - tileSize > width ||
              cy + tileSize < 0 ||
              cy - tileSize > height
            ) {
              continue;
            }
            if (!calmHover) {
              ctx.beginPath();
              ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
              ctx.fillStyle = dotHaloColor;
              ctx.fill();
            }
            ctx.beginPath();
            ctx.arc(cx, cy, inkR, 0, Math.PI * 2);
            ctx.fillStyle = dotInkColor;
            ctx.fill();
            ctx.beginPath();
            ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
            ctx.fillStyle = dotFillColor;
            ctx.fill();
          }
        }

        const fx = originX + this.exploreHoverTileX * tileSize;
        const fy = originY + this.exploreHoverTileY * tileSize;
        if (
          Number.isFinite(fx) &&
          Number.isFinite(fy) &&
          fx + tileSize >= 0 &&
          fx <= width &&
          fy + tileSize >= 0 &&
          fy <= height
        ) {
          const inset = tileSize * 0.14;
          const arm = tileSize * 0.16;
          const x0 = fx + inset;
          const y0 = fy + inset;
          const x1 = fx + tileSize - inset;
          const y1 = fy + tileSize - inset;
          if (!calmHover) {
            ctx.fillStyle = reticleWashColor;
            ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
          }
          ctx.beginPath();
          ctx.moveTo(x0, y0 + arm);
          ctx.lineTo(x0, y0);
          ctx.lineTo(x0 + arm, y0);
          ctx.moveTo(x1 - arm, y0);
          ctx.lineTo(x1, y0);
          ctx.lineTo(x1, y0 + arm);
          ctx.moveTo(x0, y1 - arm);
          ctx.lineTo(x0, y1);
          ctx.lineTo(x0 + arm, y1);
          ctx.moveTo(x1 - arm, y1);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x1, y1 - arm);
          ctx.strokeStyle = reticleInkColor;
          ctx.lineWidth = calmHover ? 1.9 : 2.2;
          ctx.stroke();
          ctx.strokeStyle = reticleStrokeColor;
          ctx.lineWidth = calmHover ? 1.05 : 1.2;
          ctx.stroke();
        }
      } finally {
        ctx.setLineDash(DASH_EMPTY);
        ctx.restore();
      }
    }

    // Pass A2: Subtle zero-GC lantern corner bracket / ring tap feedback for explore click-to-move
    if (
      entranceOpts === undefined &&
      this.clickTileFeedbackRemainingSec > 0 &&
      this.clickTileFeedbackX >= 0 &&
      this.clickTileFeedbackY >= 0
    ) {
      const fx = originX + this.clickTileFeedbackX * tileSize;
      const fy = originY + this.clickTileFeedbackY * tileSize;
      if (
        Number.isFinite(fx) &&
        Number.isFinite(fy) &&
        fx + tileSize >= 0 &&
        fx <= width &&
        fy + tileSize >= 0 &&
        fy <= height
      ) {
        const calmTap = this.reducedMotion || this.reducedStimulus;
        const dur = Math.max(0.01, this.clickTileFeedbackDurationSec);
        const p = calmTap ? 0 : clamp(1 - this.clickTileFeedbackRemainingSec / dur, 0, 1);
        const easeOut = calmTap ? 0 : 1 - (1 - p) * (1 - p);
        const alpha = calmTap ? 0.54 : (1 - p) * 0.78;
        if (alpha > 0.02) {
          const inset = tileSize * (calmTap ? 0.14 : 0.09 + easeOut * 0.06);
          const arm = tileSize * (calmTap ? 0.18 : 0.2);
          const x0 = fx + inset;
          const y0 = fy + inset;
          const x1 = fx + tileSize - inset;
          const y1 = fy + tileSize - inset;
          ctx.save();
          try {
            ctx.setLineDash(DASH_EMPTY);
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(x0, y0 + arm);
            ctx.lineTo(x0, y0);
            ctx.lineTo(x0 + arm, y0);
            ctx.moveTo(x1 - arm, y0);
            ctx.lineTo(x1, y0);
            ctx.lineTo(x1, y0 + arm);
            ctx.moveTo(x0, y1 - arm);
            ctx.lineTo(x0, y1);
            ctx.lineTo(x0 + arm, y1);
            ctx.moveTo(x1 - arm, y1);
            ctx.lineTo(x1, y1);
            ctx.lineTo(x1, y1 - arm);
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.85, alpha * 0.95));
            ctx.lineWidth = calmTap ? 2.8 : 3.2;
            ctx.stroke();
            ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha);
            ctx.lineWidth = calmTap ? 1.5 : 1.8;
            ctx.stroke();
            if (!calmTap) {
              const cx = fx + tileSize * 0.5;
              const cy = fy + tileSize * 0.5;
              const ringR = tileSize * (0.14 + easeOut * 0.16);
              ctx.beginPath();
              ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
              ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, alpha * 0.55);
              ctx.lineWidth = 1.25;
              ctx.stroke();
            }
          } finally {
            ctx.setLineDash(DASH_EMPTY);
            ctx.restore();
          }
        }
      }
    }

    // Pass B: Visible unresolved wild encounters (smoothly interpolated during roamer step glides)
    const triggeredEnemyPos =
      entranceOpts !== undefined ? this.battleEntrance.getSnapshot().enemyWorldPos : null;
    for (const enc of visibleSprites) {
      const visEncPos = this.getEncounterVisualPos(enc.id, enc.pos);
      const cx = originX + (visEncPos.x + 0.5) * tileSize;
      const cy = originY + (visEncPos.y + 0.5) * tileSize;
      if (cx + tileSize < 0 || cx - tileSize > width || cy + tileSize < 0 || cy - tileSize > height) {
        continue;
      }

      const dist = manhattan(enc.pos, playerPos);
      const visual = resolveVisualClanForSpecies(enc.speciesId, CONTENT_PACK);
      this.drawEncounterFloorRing(ctx, cx, cy, tileSize, enc.tier, enc.chasing);

      drawCreatureScratch(
        ctx,
        enc.speciesId,
        visual.clan,
        visual.element,
        undefined,
        enc.tier === 'boss',
        visEncPos.x >= renderPos.x ? 'left' : 'right',
        0,
        cx,
        cy,
        Math.round(tileSize * 0.88),
        animTime,
      );

      const isTriggeredEntranceFoe =
        triggeredEnemyPos !== null && samePoint(enc.pos, triggeredEnemyPos);
      if ((enc.chasing || enc.tier === 'boss') && !isTriggeredEntranceFoe) {
        const label = enc.chasing ? `追击 · 距${dist}` : `镇守 · 距${dist}`;
        const pillTopY = computeEncounterStatusPillY(enc.pos, playerPos, cy, tileSize, 20);
        this.drawEncounterStatusPill(ctx, cx, pillTopY, label, enc.chasing, width);
      }
    }

    // Pass C: Player token top-pass during smooth step glide, wall bump, adjacent encounter, or resting on floor landmarks
    if (deferPlayerTokenToPassC) {
      const bump =
        !calmWallBump && this.playerWallBump !== null
          ? computeWallBumpOffset(
              this.playerWallBump.dx,
              this.playerWallBump.dy,
              this.playerWallBump.elapsedSec,
              this.playerWallBump.durationSec,
              calmWallBump,
              Math.max(4, tileSize * 0.12),
            )
          : ZERO_POINT;
      const playerCx = originX + (renderPos.x + 0.5) * tileSize + bump.x;
      const playerCy = originY + (renderPos.y + 0.5) * tileSize + bump.y;

      if (isStepGliding && this.playerGlideFrom !== null) {
        const fromCx = originX + (this.playerGlideFrom.x + 0.5) * tileSize;
        const fromCy = originY + (this.playerGlideFrom.y + 0.5) * tileSize;
        const wakeAlpha =
          0.34 * (1 - clamp(this.playerGlideElapsedSec / Math.max(0.01, this.playerGlideDurationSec), 0, 1));
        if (wakeAlpha > 0.02) {
          ctx.save();
          ctx.strokeStyle = withAlpha(PALETTE.amberBright, wakeAlpha);
          ctx.lineWidth = Math.max(2, tileSize * 0.06);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(fromCx, fromCy);
          ctx.lineTo(playerCx, playerCy);
          ctx.stroke();
          ctx.restore();
        }
      }

      drawPlayerToken(ctx, playerCx, playerCy, tileSize, animTime);
    }

    // Pass C2: Expanding jade-amber seal halo when claiming a dungeon shrine (static calm ring under reducedStimulus)
    if (!this.reducedMotion && this.shrineBurst !== null) {
      const sx = originX + (this.shrineBurst.x + 0.5) * tileSize;
      const sy = originY + (this.shrineBurst.y + 0.5) * tileSize;
      if (this.reducedStimulus) {
        ctx.save();
        ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.62);
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(sx, sy, tileSize * 0.44, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.5);
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(sx, sy, tileSize * 0.3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else {
        const p = clamp(this.shrineBurst.elapsedSec / this.shrineBurst.durationSec, 0, 1);
        const easeOut = 1 - (1 - p) * (1 - p);
        const alpha = (1 - p) * 0.88;
        if (alpha > 0.02) {
          ctx.save();
          ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha);
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(sx, sy, tileSize * (0.32 + easeOut * 0.82), 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.8);
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(sx, sy, tileSize * (0.2 + easeOut * 0.52), 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Pass C3: Deterministic tactile burst pulse on triggered corridor trap tile (static/subtle under reduced motion or reduced stimulus)
    if (this.trapBurst !== null) {
      const tx = originX + (this.trapBurst.x + 0.5) * tileSize;
      const ty = originY + (this.trapBurst.y + 0.5) * tileSize;
      if (Number.isFinite(tx) && Number.isFinite(ty)) {
        const primary =
          this.trapBurst.kind === 'spike_plate'
            ? PALETTE.dangerCoral
            : this.trapBurst.kind === 'ember_vent'
              ? PALETTE.amberPrimary
              : PALETTE.jadeBright;
        const secondary =
          this.trapBurst.kind === 'spike_plate'
            ? PALETTE.textPrimary
            : this.trapBurst.kind === 'ember_vent'
              ? PALETTE.amberBright
              : PALETTE.weaknessViolet;
        const calm = this.reducedMotion || this.reducedStimulus;
        ctx.save();
        try {
          ctx.setLineDash(DASH_EMPTY);
          if (calm) {
            const outerR = tileSize * 0.44;
            const innerR = tileSize * 0.34;
            const backingAlpha = this.reducedMotion ? 0.92 : 0.78;
            const ringAlpha = this.reducedMotion ? 0.88 : 0.62;
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, backingAlpha);
            ctx.lineWidth = 4.0;
            ctx.beginPath();
            ctx.arc(tx, ty, outerR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.strokeStyle = withAlpha(primary, ringAlpha);
            ctx.lineWidth = 2.0;
            ctx.beginPath();
            ctx.arc(tx, ty, outerR, 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, backingAlpha);
            ctx.lineWidth = 3.3;
            ctx.beginPath();
            ctx.arc(tx, ty, innerR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.strokeStyle = withAlpha(secondary, ringAlpha);
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(tx, ty, innerR, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            const p = clamp(
              this.trapBurst.elapsedSec / Math.max(0.01, this.trapBurst.durationSec),
              0,
              1,
            );
            const easeOut = 1 - (1 - p) * (1 - p);
            const alpha = (1 - p) * 0.88;
            if (alpha > 0.02) {
              const outerR = tileSize * (0.28 + easeOut * 0.72);
              const backingAlpha = Math.min(0.92, alpha * 1.05);
              ctx.strokeStyle = withAlpha(PALETTE.inkDeep, backingAlpha);
              ctx.lineWidth = 4.2;
              ctx.beginPath();
              ctx.arc(tx, ty, outerR, 0, Math.PI * 2);
              ctx.stroke();
              ctx.strokeStyle = withAlpha(primary, alpha);
              ctx.lineWidth = 2.2;
              ctx.beginPath();
              ctx.arc(tx, ty, outerR, 0, Math.PI * 2);
              ctx.stroke();

              if (this.trapBurst.kind === 'spike_plate') {
                const rInner = tileSize * (0.16 + easeOut * 0.16);
                const rOuter = tileSize * (0.36 + easeOut * 0.44);
                const diag = 0.70710678;
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(tx - rInner * diag, ty - rInner * diag);
                ctx.lineTo(tx - rOuter * diag, ty - rOuter * diag);
                ctx.moveTo(tx + rInner * diag, ty - rInner * diag);
                ctx.lineTo(tx + rOuter * diag, ty - rOuter * diag);
                ctx.moveTo(tx - rInner * diag, ty + rInner * diag);
                ctx.lineTo(tx - rOuter * diag, ty + rOuter * diag);
                ctx.moveTo(tx + rInner * diag, ty + rInner * diag);
                ctx.lineTo(tx + rOuter * diag, ty + rOuter * diag);
                ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.92, alpha * 0.95));
                ctx.lineWidth = 3.6;
                ctx.stroke();
                ctx.strokeStyle = withAlpha(secondary, alpha * 0.86);
                ctx.lineWidth = 1.6;
                ctx.stroke();
              } else {
                const innerScale = this.trapBurst.kind === 'ember_vent' ? 0.48 : 0.56;
                const innerBase = this.trapBurst.kind === 'ember_vent' ? 0.18 : 0.22;
                const innerR = tileSize * (innerBase + easeOut * innerScale);
                ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.92, alpha * 0.95));
                ctx.lineWidth = 3.5;
                ctx.beginPath();
                ctx.arc(tx, ty, innerR, 0, Math.PI * 2);
                ctx.stroke();
                ctx.strokeStyle = withAlpha(secondary, alpha * 0.84);
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(tx, ty, innerR, 0, Math.PI * 2);
                ctx.stroke();
              }
            }
          }
        } finally {
          ctx.setLineDash(DASH_EMPTY);
          ctx.restore();
        }
      }
    }

    // Pass C4: Deterministic explore-stage ripple pulse when 4F corrode tide surges under the player
    if (this.tideSurgeBurst !== null) {
      const sx = originX + (this.tideSurgeBurst.x + 0.5) * tileSize;
      const sy = originY + (this.tideSurgeBurst.y + 0.5) * tileSize;
      if (Number.isFinite(sx) && Number.isFinite(sy)) {
        const calm = this.reducedMotion || this.reducedStimulus;
        ctx.save();
        try {
          ctx.setLineDash(DASH_EMPTY);
          if (calm) {
            const outerR = tileSize * 0.44;
            const innerR = tileSize * 0.32;
            const backingAlpha = this.reducedMotion ? 0.92 : 0.78;
            const ringAlpha = this.reducedMotion ? 0.88 : 0.62;
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, backingAlpha);
            ctx.lineWidth = 4.0;
            ctx.beginPath();
            ctx.arc(sx, sy, outerR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.strokeStyle = withAlpha(PALETTE.jadeBright, ringAlpha);
            ctx.lineWidth = 2.0;
            ctx.beginPath();
            ctx.arc(sx, sy, outerR, 0, Math.PI * 2);
            ctx.stroke();

            ctx.setLineDash(DASH_EMPTY);
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, backingAlpha);
            ctx.lineWidth = 3.4;
            ctx.beginPath();
            ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash(DASH_CORRODE_RING);
            ctx.strokeStyle = withAlpha(PALETTE.elWater, ringAlpha);
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            const p = clamp(
              this.tideSurgeBurst.elapsedSec / Math.max(0.01, this.tideSurgeBurst.durationSec),
              0,
              1,
            );
            const easeOut = 1 - (1 - p) * (1 - p);
            const alpha = (1 - p) * 0.86;
            if (alpha > 0.02) {
              const outerR = tileSize * (0.26 + easeOut * 0.78);
              const innerR = tileSize * (0.16 + easeOut * 0.56);
              ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.92, alpha * 1.07));
              ctx.lineWidth = 4.2;
              ctx.beginPath();
              ctx.arc(sx, sy, outerR, 0, Math.PI * 2);
              ctx.stroke();
              ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha);
              ctx.lineWidth = 2.2;
              ctx.beginPath();
              ctx.arc(sx, sy, outerR, 0, Math.PI * 2);
              ctx.stroke();

              ctx.setLineDash(DASH_EMPTY);
              ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.92, alpha * 0.95));
              ctx.lineWidth = 3.6;
              ctx.beginPath();
              ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
              ctx.stroke();
              ctx.setLineDash(DASH_CORRODE_RING);
              ctx.strokeStyle = withAlpha(PALETTE.elWater, alpha * 0.84);
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
              ctx.stroke();
            }
          }
        } finally {
          ctx.setLineDash(DASH_EMPTY);
          ctx.restore();
        }
      }
    }

    // Pass C5: Ceremonial violet-amber halo celebration when a blood-pact altar offering resolves (suppressed in reducedMotion; static calm halo in OS reducedStimulus)
    if (!this.reducedMotion && this.altarBurst !== null) {
      const ax = originX + (this.altarBurst.x + 0.5) * tileSize;
      const ay = originY + (this.altarBurst.y + 0.5) * tileSize;
      if (Number.isFinite(ax) && Number.isFinite(ay)) {
        const p = clamp(
          this.altarBurst.elapsedSec / Math.max(0.01, this.altarBurst.durationSec),
          0,
          1,
        );
        ctx.save();
        try {
          ctx.setLineDash(DASH_EMPTY);
          if (this.reducedStimulus) {
            const calmAlpha = 0.62 * (1 - p * 0.55);
            const calmOuterR = tileSize * 0.44;
            const calmInnerR = tileSize * 0.3;
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.82, calmAlpha * 1.15));
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.arc(ax, ay, calmOuterR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.strokeStyle = withAlpha(PALETTE.weaknessViolet, calmAlpha);
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(ax, ay, calmOuterR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.strokeStyle = withAlpha(PALETTE.amberBright, calmAlpha * 0.8);
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(ax, ay, calmInnerR, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            const easeOut = 1 - (1 - p) * (1 - p);
            const alpha = (1 - p) * 0.9;
            if (alpha > 0.02) {
              const outerR = tileSize * (0.28 + easeOut * 0.8);
              const innerR = tileSize * (0.18 + easeOut * 0.54);
              ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.92, alpha * 1.05));
              ctx.lineWidth = 4.2;
              ctx.beginPath();
              ctx.arc(ax, ay, outerR, 0, Math.PI * 2);
              ctx.stroke();
              ctx.strokeStyle = withAlpha(PALETTE.weaknessViolet, alpha);
              ctx.lineWidth = 2.2;
              ctx.beginPath();
              ctx.arc(ax, ay, outerR, 0, Math.PI * 2);
              ctx.stroke();

              ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.92, alpha * 0.95));
              ctx.lineWidth = 3.5;
              ctx.beginPath();
              ctx.arc(ax, ay, innerR, 0, Math.PI * 2);
              ctx.stroke();
              ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.88);
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(ax, ay, innerR, 0, Math.PI * 2);
              ctx.stroke();
            }
          }
        } finally {
          ctx.setLineDash(DASH_EMPTY);
          ctx.restore();
        }
      }
    }

    // Pass C6: Stone-fracture jade seal burst when a breakable secret wall opens (suppressed in reducedMotion; calm ring in reducedStimulus)
    if (!this.reducedMotion && this.secretRevealBurst !== null) {
      const rx = originX + (this.secretRevealBurst.x + 0.5) * tileSize;
      const ry = originY + (this.secretRevealBurst.y + 0.5) * tileSize;
      if (Number.isFinite(rx) && Number.isFinite(ry)) {
        const p = clamp(
          this.secretRevealBurst.elapsedSec / Math.max(0.01, this.secretRevealBurst.durationSec),
          0,
          1,
        );
        ctx.save();
        try {
          ctx.setLineDash(DASH_EMPTY);
          if (this.reducedStimulus) {
            const calmAlpha = 0.6 * (1 - p * 0.55);
            ctx.strokeStyle = withAlpha(PALETTE.jadeBright, calmAlpha);
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(rx, ry, tileSize * 0.42, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            const easeOut = 1 - (1 - p) * (1 - p);
            const alpha = (1 - p) * 0.88;
            if (alpha > 0.02) {
              const outerR = tileSize * (0.24 + easeOut * 0.72);
              ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.9, alpha * 1.05));
              ctx.lineWidth = 3.8;
              ctx.beginPath();
              ctx.arc(rx, ry, outerR, 0, Math.PI * 2);
              ctx.stroke();

              ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha);
              ctx.lineWidth = 2.0;
              ctx.beginPath();
              ctx.arc(rx, ry, outerR, 0, Math.PI * 2);
              ctx.stroke();

              // Four subtle radial stone-dust fracture sparks
              const rIn = tileSize * (0.14 + easeOut * 0.18);
              const rOut = tileSize * (0.34 + easeOut * 0.42);
              const diag = 0.70710678;
              ctx.lineCap = 'round';
              ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.78);
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.moveTo(rx - rIn * diag, ry - rIn * diag);
              ctx.lineTo(rx - rOut * diag, ry - rOut * diag);
              ctx.moveTo(rx + rIn * diag, ry - rIn * diag);
              ctx.lineTo(rx + rOut * diag, ry - rOut * diag);
              ctx.moveTo(rx - rIn * diag, ry + rIn * diag);
              ctx.lineTo(rx - rOut * diag, ry + rOut * diag);
              ctx.moveTo(rx + rIn * diag, ry + rIn * diag);
              ctx.lineTo(rx + rOut * diag, ry + rOut * diag);
              ctx.stroke();
            }
          }
        } finally {
          ctx.setLineDash(DASH_EMPTY);
          ctx.restore();
        }
      }
    }

    // Pass D: Contextual stairs, sanctuary, vault, unused blood-pact altar, or adjacent cracked-wall prompt pill
    let hasBottomPromptPill = false;
    if (this.isPlayerOnStairs(vm)) {
      const unlocked =
        this.runState !== null
          ? this.runState.dungeon.stairsUnlocked
          : vm.dungeon.stairsUnlocked !== false;
      this.drawStairsPromptPill(ctx, width, unlocked);
      hasBottomPromptPill = true;
    } else if (this.isPlayerOnUnusedSanctuary(vm)) {
      this.drawSanctuaryPromptPill(ctx, width);
      hasBottomPromptPill = true;
    } else if (this.isPlayerOnUnopenedVault(vm)) {
      this.drawVaultPromptPill(ctx, width);
      hasBottomPromptPill = true;
    } else if (this.isPlayerOnUnusedAltar(vm)) {
      this.drawAltarPromptPill(ctx, width);
      hasBottomPromptPill = true;
    } else if (this.isPlayerOnUnresolvedEliteTrial(vm)) {
      this.drawEliteTrialPromptPill(ctx, width);
      hasBottomPromptPill = true;
    } else if (this.isPlayerAdjacentToUnrevealedSecretWall(vm)) {
      this.drawSecretWallPromptPill(ctx, width);
      hasBottomPromptPill = true;
    }

    // Pass E: Nearby visible roamer threat scout pill (memoized per (vm, playerX, playerY, modalOpen), anti-spoiler, HUD-safe)
    if (entranceOpts === undefined && this.runState !== null && vm.phase === 'explore') {
      const scout = this.resolveCachedNearbyRoamerScout(vm);
      if (scout !== null) {
        const visScoutPos = this.getEncounterVisualPos(scout.encounterId, scout.pos);
        const scx = originX + (visScoutPos.x + 0.5) * tileSize;
        const scy = originY + (visScoutPos.y + 0.5) * tileSize;
        this.drawRoamerScoutPill(
          ctx,
          scout,
          playerPos,
          scx,
          scy,
          tileSize,
          width,
          height,
          vm.onboarding != null,
          hasBottomPromptPill,
          vm.relicToast != null,
        );
      }
    }

    // Pass F: Active explore-stage VFX (e.g. floor_descended party level-up ascension)
    if (
      entranceOpts === undefined &&
      (this.vfx.getActiveEffectCount() > 0 || this.vfx.getActiveParticleCount() > 0)
    ) {
      this.vfx.draw(ctx, width, height, 'all');
    }
    } finally {
      if (hasSecretRevealShake) {
        ctx.restore();
      }
    }
  }

  private resolveCachedNearbyRoamerScout(vm: UiViewModel): NearbyRoamerScoutView | null {
    if (this.runState === null) {
      return null;
    }
    const modalOpen = this.isAnyModalOrPendingChoiceOpen();
    const playerX = vm.dungeon.playerX;
    const playerY = vm.dungeon.playerY;
    if (
      this.cachedRoamerScoutVm === vm &&
      this.cachedRoamerScoutRunState === this.runState &&
      this.cachedRoamerScoutPlayerX === playerX &&
      this.cachedRoamerScoutPlayerY === playerY &&
      this.cachedRoamerScoutModalOpen === modalOpen
    ) {
      return this.cachedRoamerScout;
    }
    const scout = resolveNearbyRoamerScout({
      phase: this.runState.phase,
      modalOpen,
      playerPos: this.runState.dungeon.playerPos,
      encounters: this.runState.dungeon.encounters,
      width: this.runState.dungeon.width,
      height: this.runState.dungeon.height,
      visible: this.runState.dungeon.visible,
      party: this.runState.party,
      codex: this.runState.codex,
      content: CONTENT_PACK,
    });
    this.cachedRoamerScoutVm = vm;
    this.cachedRoamerScoutRunState = this.runState;
    this.cachedRoamerScoutPlayerX = playerX;
    this.cachedRoamerScoutPlayerY = playerY;
    this.cachedRoamerScoutModalOpen = modalOpen;
    this.cachedRoamerScout = scout;
    return scout;
  }

  private collectVisibleEncounterSprites(vm: UiViewModel): readonly StageEncounterSprite[] {
    const playerX = vm.dungeon.playerX;
    const playerY = vm.dungeon.playerY;
    if (
      this.cachedEncounterSpritesVm === vm &&
      this.cachedEncounterSpritesRunState === this.runState &&
      this.cachedEncounterSpritesPlayerX === playerX &&
      this.cachedEncounterSpritesPlayerY === playerY
    ) {
      return this.cachedEncounterSprites;
    }

    let result: readonly StageEncounterSprite[];
    if (this.runState !== null) {
      const dungeon = this.runState.dungeon;
      const sprites: StageEncounterSprite[] = [];
      if (Array.isArray(dungeon.encounters)) {
        for (const enc of dungeon.encounters) {
          if (enc == null || enc.resolved || enc.pos == null) {
            continue;
          }
          if (dungeon.visible[enc.pos.y * dungeon.width + enc.pos.x] !== true) {
            continue;
          }
          sprites.push({
            id: enc.id,
            speciesId: enc.speciesId,
            pos: enc.pos,
            tier: enc.tier,
            chasing: enc.aiState === 'chasing',
          });
        }
      }
      result = sprites;
    } else {
      // Preview mode: draw procedural creatures for visible encounter/boss markers
      const previewSprites: StageEncounterSprite[] = [];
      for (const cell of vm.dungeon.cells) {
        if (cell.fog !== 'visible') {
          continue;
        }
        if (cell.marker === 'boss') {
          previewSprites.push({
            id: `preview_boss_${cell.x}_${cell.y}`,
            speciesId: 'seal_stele',
            pos: { x: cell.x, y: cell.y },
            tier: 'boss',
            chasing: cell.chasing === true,
          });
        } else if (cell.marker === 'encounter') {
          previewSprites.push({
            id: `preview_enc_${cell.x}_${cell.y}`,
            speciesId: (cell.x + cell.y) % 2 === 0 ? 'corrode_moss' : 'echo_eave',
            pos: { x: cell.x, y: cell.y },
            tier: 'common',
            chasing: cell.chasing === true,
          });
        }
      }
      result = previewSprites;
    }

    this.cachedEncounterSpritesVm = vm;
    this.cachedEncounterSpritesRunState = this.runState;
    this.cachedEncounterSpritesPlayerX = playerX;
    this.cachedEncounterSpritesPlayerY = playerY;
    this.cachedEncounterSprites = result;
    return result;
  }

  private isPlayerOnStairs(vm: UiViewModel): boolean {
    if (vm.phase !== 'explore') {
      return false;
    }
    if (this.runState !== null) {
      return samePoint(this.runState.dungeon.playerPos, this.runState.dungeon.stairsPos);
    }
    const cell = vm.dungeon.cells.find(
      (c) => c.x === vm.dungeon.playerX && c.y === vm.dungeon.playerY,
    );
    return cell?.marker === 'exit';
  }

  private isPlayerOnUnusedSanctuary(vm: UiViewModel): boolean {
    if (
      vm.phase !== 'explore' ||
      this.sanctuaryModal?.isOpen() === true ||
      this.runState === null ||
      this.runState.sanctuaryMode !== true ||
      this.hasPendingSanctuaryOffer()
    ) {
      return false;
    }
    const pos = this.runState.dungeon.playerPos;
    return (
      Array.isArray(this.runState.dungeon.sanctuaries) &&
      this.runState.dungeon.sanctuaries.some(
        (s) => s != null && !s.used && s.pos != null && s.pos.x === pos.x && s.pos.y === pos.y,
      )
    );
  }

  private drawSanctuaryHearths(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
    animTime: number,
  ): void {
    const sanctuaries = dungeon.sanctuaries;
    if (!Array.isArray(sanctuaries) || sanctuaries.length === 0) {
      return;
    }
    const { tileSize, originX, originY } = metrics;
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 2.8);

    ctx.save();
    try {
      for (const sanctuary of sanctuaries) {
        if (sanctuary == null || sanctuary.pos == null) {
          continue;
        }
        const idx = sanctuary.pos.y * dungeon.width + sanctuary.pos.x;
        const vis = dungeon.visible[idx] === true;
        const exp = dungeon.explored[idx] === true;
        if (!vis && !exp) {
          continue;
        }
        const cx = originX + (sanctuary.pos.x + 0.5) * tileSize;
        const cy = originY + (sanctuary.pos.y + 0.5) * tileSize;

        if (!sanctuary.used) {
          if (vis) {
            // Zero-allocation concentric teal-jade lantern glow around unused sanctuary hearth
            const auraR = tileSize * (0.48 + 0.04 * pulse);
            ctx.fillStyle = withAlpha(PALETTE.allyTeal, 0.1 + 0.06 * pulse);
            ctx.beginPath();
            ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = withAlpha(PALETTE.jadeBright, 0.1 + 0.05 * pulse);
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * 0.34, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.7 + 0.24 * pulse);
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * (0.4 + 0.025 * pulse), 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = withAlpha(PALETTE.allyTeal, 0.85);
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * 0.31, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            ctx.strokeStyle = withAlpha(PALETTE.allyTeal, 0.58);
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * 0.36, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else {
          // Spent hearth: dimmed ash ring + high-contrast center ember pip (>= 3.8:1 across 1F–5F & CVD)
          const ashAlpha = vis ? 0.72 : 0.62;
          ctx.fillStyle = withAlpha(PALETTE.inkDeep, ashAlpha * 0.6);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.28, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = withAlpha(PALETTE.textMuted, ashAlpha);
          ctx.lineWidth = 1.5;
          ctx.setLineDash(DASH_SANCTUARY_SPENT);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.3, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash(DASH_EMPTY);

          const pipR = Math.max(2, tileSize * 0.06);
          ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.88);
          ctx.beginPath();
          ctx.arc(cx, cy, pipR + 1, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = withAlpha(PALETTE.textMuted, vis ? 0.88 : 0.78);
          ctx.beginPath();
          ctx.arc(cx, cy, pipR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } finally {
      ctx.setLineDash(DASH_EMPTY);
      ctx.restore();
    }
  }

  private drawSanctuaryPromptPill(ctx: CanvasRenderingContext2D, width: number): void {
    const label = '◎ 已立于憩息火盆旁 · 按 [E] 或 [Enter] 启炉休整';
    const accent = PALETTE.jadeBright;

    ctx.save();
    ctx.font = FONT_MONO_13;
    const pillW = this.measureFontCeilWidth(ctx, FONT_MONO_13, label) + 30;
    const pillH = 30;
    const pillX = Math.round((width - pillW) * 0.5);
    const pillY = 486 - Math.round(pillH * 0.5);

    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
    ctx.fillStyle = 'rgba(11, 15, 26, 0.94)';
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(ctx, label, width * 0.5, pillY + pillH * 0.5 + 0.5, accent, 3);
    ctx.restore();
  }

  private isPlayerOnUnopenedVault(vm: UiViewModel): boolean {
    if (
      vm.phase !== 'explore' ||
      this.vaultOfferModal?.isOpen() === true ||
      this.runState === null ||
      this.runState.vaultMode !== true ||
      this.hasPendingVaultOffer()
    ) {
      return false;
    }
    const pos = this.runState.dungeon.playerPos;
    return (
      Array.isArray(this.runState.dungeon.vaults) &&
      this.runState.dungeon.vaults.some(
        (v) => v != null && !v.opened && v.pos != null && v.pos.x === pos.x && v.pos.y === pos.y,
      )
    );
  }

  private drawVaultLandmark(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
    animTime: number,
  ): void {
    const vaults = dungeon.vaults;
    if (!Array.isArray(vaults) || vaults.length === 0) {
      return;
    }
    const { tileSize, originX, originY } = metrics;
    if (
      !Number.isFinite(tileSize) ||
      tileSize <= 0 ||
      !Number.isFinite(originX) ||
      !Number.isFinite(originY)
    ) {
      return;
    }
    const safeTime = Number.isFinite(animTime) ? animTime : 0;
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.6);

    ctx.save();
    try {
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      ctx.setLineDash(DASH_EMPTY);

      for (const vault of vaults) {
        if (vault == null || vault.pos == null) {
          continue;
        }
        const idx = vault.pos.y * dungeon.width + vault.pos.x;
        const vis = dungeon.visible[idx] === true;
        const exp = dungeon.explored[idx] === true;
        if (!vis && !exp) {
          continue;
        }
        const cx = originX + (vault.pos.x + 0.5) * tileSize;
        const cy = originY + (vault.pos.y + 0.5) * tileSize;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
          continue;
        }

        if (!vault.opened) {
          const ringR = tileSize * (0.41 + 0.02 * pulse);
          const halfW = tileSize * 0.27;
          const lidTopW = tileSize * 0.2;
          const topY = cy - tileSize * 0.21;
          const shoulderY = cy - tileSize * 0.1;
          const seamY = cy - tileSize * 0.01;
          const botY = cy + tileSize * 0.21;

          if (vis) {
            // Subtle warm amber lantern aura (zero allocations)
            ctx.fillStyle = withAlpha(PALETTE.amberPrimary, 0.12 + 0.06 * pulse);
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * (0.48 + 0.03 * pulse), 0, Math.PI * 2);
            ctx.fill();

            // Outer jade seal ring (>= 6.5:1 across Normal/Protanopia/Deuteranopia)
            ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.78 + 0.2 * pulse);
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.72);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * 0.39, 0, Math.PI * 2);
            ctx.stroke();
          }

          // Bronze sealed treasure coffer silhouette
          ctx.fillStyle = PALETTE.inkDeep;
          ctx.beginPath();
          ctx.moveTo(cx - halfW, shoulderY);
          ctx.lineTo(cx - lidTopW, topY);
          ctx.lineTo(cx + lidTopW, topY);
          ctx.lineTo(cx + halfW, shoulderY);
          ctx.lineTo(cx + halfW, botY);
          ctx.lineTo(cx - halfW, botY);
          ctx.closePath();
          ctx.fill();

          ctx.strokeStyle = vis ? PALETTE.amberBright : withAlpha(PALETTE.amberBright, 0.82);
          ctx.lineWidth = 1.9;
          ctx.stroke();

          // Horizontal lid seam + twin vertical bronze clasp straps
          const strapX = halfW * 0.46;
          ctx.strokeStyle = vis ? PALETTE.amberPrimary : withAlpha(PALETTE.amberPrimary, 0.8);
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(cx - halfW, seamY);
          ctx.lineTo(cx + halfW, seamY);
          ctx.moveTo(cx - strapX, shoulderY);
          ctx.lineTo(cx - strapX, botY);
          ctx.moveTo(cx + strapX, shoulderY);
          ctx.lineTo(cx + strapX, botY);
          ctx.stroke();

          // Central jade seal diamond clasp
          const sealR = Math.max(3, tileSize * 0.095);
          ctx.fillStyle = vis ? PALETTE.jadeBright : withAlpha(PALETTE.jadeBright, 0.82);
          ctx.beginPath();
          ctx.moveTo(cx, seamY - sealR);
          ctx.lineTo(cx + sealR * 0.88, seamY);
          ctx.lineTo(cx, seamY + sealR);
          ctx.lineTo(cx - sealR * 0.88, seamY);
          ctx.closePath();
          ctx.fill();
        } else {
          // Opened vault: subdued unsealed bronze stone plinth (>= 3.0:1 across Normal/Protanopia/Deuteranopia)
          const plinthAlpha = vis ? 0.88 : 0.78;
          const baseW = tileSize * 0.25;
          const baseH = tileSize * 0.16;

          ctx.strokeStyle = withAlpha(PALETTE.textMuted, plinthAlpha);
          ctx.lineWidth = 1.4;
          ctx.setLineDash(DASH_VAULT_OPENED);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.34, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash(DASH_EMPTY);

          ctx.fillStyle = PALETTE.inkDeep;
          ctx.fillRect(cx - baseW, cy - baseH * 0.35, baseW * 2, baseH * 1.45);
          ctx.strokeStyle = withAlpha(PALETTE.textMuted, plinthAlpha);
          ctx.lineWidth = 1.6;
          ctx.strokeRect(cx - baseW, cy - baseH * 0.35, baseW * 2, baseH * 1.45);

          // Unsealed tilted bronze lid rim resting behind the open cavity
          ctx.strokeStyle = withAlpha(PALETTE.elEarth, plinthAlpha);
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cx - baseW * 0.92, cy - baseH * 0.55);
          ctx.lineTo(cx + baseW * 0.78, cy - baseH * 1.25);
          ctx.stroke();
        }
      }
    } finally {
      ctx.setLineDash(DASH_EMPTY);
      ctx.restore();
    }
  }

  private isPlayerOnUnusedAltar(vm: UiViewModel): boolean {
    if (
      vm.phase !== 'explore' ||
      this.altarOfferModal?.isOpen() === true ||
      this.runState === null ||
      this.runState.altarMode !== true ||
      this.hasPendingAltarOffer()
    ) {
      return false;
    }
    const pos = this.runState.dungeon.playerPos;
    return (
      this.runState.dungeon.altars?.some(
        (a) => a != null && !a.used && a.pos != null && a.pos.x === pos.x && a.pos.y === pos.y,
      ) === true
    );
  }

  private isPlayerOnUnresolvedEliteTrial(vm: UiViewModel): boolean {
    if (
      vm.phase !== 'explore' ||
      this.eliteTrialModal?.isOpen() === true ||
      this.runState === null ||
      this.runState.eliteTrialMode !== true ||
      this.hasPendingEliteTrialOffer()
    ) {
      return false;
    }
    const pos = this.runState.dungeon.playerPos;
    return (
      this.runState.dungeon.eliteTrials?.some(
        (t) =>
          t != null && !t.resolved && t.pos != null && t.pos.x === pos.x && t.pos.y === pos.y,
      ) === true
    );
  }

  private drawEliteTrialLandmark(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
    animTime: number,
  ): void {
    const trials = dungeon.eliteTrials;
    if (!Array.isArray(trials) || trials.length === 0) {
      return;
    }
    const { tileSize, originX, originY } = metrics;
    if (
      !Number.isFinite(tileSize) ||
      tileSize <= 0 ||
      !Number.isFinite(originX) ||
      !Number.isFinite(originY)
    ) {
      return;
    }
    const calm = this.reducedMotion || this.reducedStimulus;
    const safeTime = Number.isFinite(animTime) ? animTime : 0;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.5);

    ctx.save();
    try {
      ctx.setLineDash(DASH_EMPTY);
      for (let i = 0; i < trials.length; i += 1) {
        const trial: EliteTrialNode | undefined = trials[i];
        if (trial == null || trial.pos == null) {
          continue;
        }
        const tx: number = trial.pos.x;
        const ty: number = trial.pos.y;
        if (
          !Number.isInteger(tx) ||
          !Number.isInteger(ty) ||
          tx < 0 ||
          ty < 0 ||
          tx >= dungeon.width ||
          ty >= dungeon.height
        ) {
          continue;
        }
        const idx = ty * dungeon.width + tx;
        const vis = dungeon.visible[idx] === true;
        const exp = dungeon.explored[idx] === true;
        if (!vis && !exp) {
          continue;
        }
        const cx = originX + (tx + 0.5) * tileSize;
        const cy = originY + (ty + 0.5) * tileSize;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
          continue;
        }
        const outerR = tileSize * (trial.resolved ? 0.34 : 0.42 + (vis ? 0.02 * pulse : 0));
        const innerR = tileSize * 0.24;
        const accentColor = trial.resolved ? PALETTE.textMuted : PALETTE.dangerCoral;
        const innerColor = trial.resolved ? PALETTE.textMuted : PALETTE.amberPrimary;

        if (!trial.resolved && vis) {
          ctx.fillStyle = withAlpha(PALETTE.dangerCoral, 0.1 + 0.05 * pulse);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * (0.46 + 0.02 * pulse), 0, Math.PI * 2);
          ctx.fill();
        }

        // Crisp dark-ink backed diamond crest for Elite Trial Chamber
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.92);
        ctx.lineWidth = 3.8;
        ctx.beginPath();
        ctx.moveTo(cx, cy - outerR);
        ctx.lineTo(cx + outerR, cy);
        ctx.lineTo(cx, cy + outerR);
        ctx.lineTo(cx - outerR, cy);
        ctx.closePath();
        ctx.stroke();

        ctx.strokeStyle = withAlpha(accentColor, trial.resolved ? 0.48 : vis ? 0.85 + 0.14 * pulse : 0.6);
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        ctx.moveTo(cx, cy - outerR);
        ctx.lineTo(cx + outerR, cy);
        ctx.lineTo(cx, cy + outerR);
        ctx.lineTo(cx - outerR, cy);
        ctx.closePath();
        ctx.stroke();

        ctx.strokeStyle = withAlpha(innerColor, trial.resolved ? 0.4 : vis ? 0.92 : 0.55);
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(cx, cy - innerR);
        ctx.lineTo(cx + innerR, cy);
        ctx.lineTo(cx, cy + innerR);
        ctx.lineTo(cx - innerR, cy);
        ctx.closePath();
        ctx.stroke();
      }
    } finally {
      ctx.setLineDash(DASH_EMPTY);
      ctx.restore();
    }
  }

  private drawAltarLandmark(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
    animTime: number,
  ): void {
    const altars = dungeon.altars;
    if (!Array.isArray(altars) || altars.length === 0) {
      return;
    }
    const { tileSize, originX, originY } = metrics;
    if (
      !Number.isFinite(tileSize) ||
      tileSize <= 0 ||
      !Number.isFinite(originX) ||
      !Number.isFinite(originY)
    ) {
      return;
    }
    const safeTime = Number.isFinite(animTime) ? animTime : 0;
    const pulse =
      this.reducedMotion || this.reducedStimulus ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.7);

    ctx.save();
    try {
      ctx.setLineDash(DASH_EMPTY);

      for (let i = 0; i < altars.length; i += 1) {
        const altar: AltarNode | undefined = altars[i];
        if (altar == null || altar.pos == null) {
          continue;
        }
        const ax: number = altar.pos.x;
        const ay: number = altar.pos.y;
        if (
          !Number.isInteger(ax) ||
          !Number.isInteger(ay) ||
          ax < 0 ||
          ay < 0 ||
          ax >= dungeon.width ||
          ay >= dungeon.height
        ) {
          continue;
        }
        const idx = ay * dungeon.width + ax;
        const vis = dungeon.visible[idx] === true;
        const exp = dungeon.explored[idx] === true;
        if (!vis && !exp) {
          continue;
        }
        const cx = originX + (ax + 0.5) * tileSize;
        const cy = originY + (ay + 0.5) * tileSize;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
          continue;
        }

        if (!altar.used) {
          if (vis) {
            // Soft pulsing ceremonial violet aura (zero per-frame allocations via Tier-1 palette table)
            const auraR = tileSize * (0.48 + 0.03 * pulse);
            ctx.fillStyle = withAlpha(PALETTE.weaknessViolet, 0.1 + 0.06 * pulse);
            ctx.beginPath();
            ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
            ctx.fill();

            // Dark-ink backing + crisp pulsing violet ceremonial outer ring (>= 3.5:1 CVD contrast on 1F-5F)
            const outerR = tileSize * (0.42 + 0.025 * pulse);
            ctx.strokeStyle = ALTAR_RING_INK_BACKING;
            ctx.lineWidth = 3.8;
            ctx.beginPath();
            ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = withAlpha(PALETTE.weaknessViolet, 0.78 + 0.2 * pulse);
            ctx.lineWidth = 1.9;
            ctx.beginPath();
            ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
            ctx.stroke();

            // Inner amber offering ring over dark-ink backing
            const innerR = tileSize * 0.33;
            ctx.strokeStyle = ALTAR_RING_INK_BACKING;
            ctx.lineWidth = 2.8;
            ctx.beginPath();
            ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = ALTAR_RING_INNER_AMBER_VIS;
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            // Explored fog-of-war memory: static dark-ink backed violet/amber rings
            ctx.strokeStyle = ALTAR_RING_INK_BACKING;
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * 0.38, 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = ALTAR_RING_EXPLORED_STROKE;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * 0.38, 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = ALTAR_RING_INNER_AMBER_EXP;
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * 0.3, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else {
          // Spent blood-pact altar: quiet dimmed plinth indicator (>= 3.8:1 CVD contrast on 1F-5F)
          ctx.fillStyle = vis ? ALTAR_SPENT_DIM_FILL_VIS : ALTAR_SPENT_DIM_FILL_EXP;
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.29, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = ALTAR_RING_INK_BACKING;
          ctx.lineWidth = 3.2;
          ctx.setLineDash(DASH_EMPTY);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.31, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = vis ? ALTAR_SPENT_RING_VIS : ALTAR_SPENT_RING_EXP;
          ctx.lineWidth = 1.5;
          ctx.setLineDash(DASH_ALTAR_SPENT);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.31, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash(DASH_EMPTY);

          const plinthW = tileSize * 0.16;
          const plinthY = cy + tileSize * 0.11;
          ctx.strokeStyle = ALTAR_SPENT_PIP_INK;
          ctx.lineWidth = 3.0;
          ctx.beginPath();
          ctx.moveTo(cx - plinthW, plinthY);
          ctx.lineTo(cx + plinthW, plinthY);
          ctx.stroke();

          ctx.strokeStyle = vis ? ALTAR_SPENT_PIP_VIS : ALTAR_SPENT_PIP_EXP;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx - plinthW, plinthY);
          ctx.lineTo(cx + plinthW, plinthY);
          ctx.stroke();

          const pipR = Math.max(2, tileSize * 0.055);
          ctx.fillStyle = ALTAR_SPENT_PIP_INK;
          ctx.beginPath();
          ctx.arc(cx, cy - tileSize * 0.03, pipR + 1, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = vis ? ALTAR_SPENT_PIP_VIS : ALTAR_SPENT_PIP_EXP;
          ctx.beginPath();
          ctx.arc(cx, cy - tileSize * 0.03, pipR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } finally {
      ctx.setLineDash(DASH_EMPTY);
      ctx.restore();
    }
  }

  private drawAltarPromptPill(ctx: CanvasRenderingContext2D, width: number): void {
    const label = '❖ 已立于血契古坛旁 · 按 [E] 或 [Enter] 启坛立契';
    const accent = PALETTE.weaknessViolet;

    ctx.save();
    ctx.font = FONT_MONO_13;
    const pillW = this.measureFontCeilWidth(ctx, FONT_MONO_13, label) + 30;
    const pillH = 30;
    const pillX = Math.round((width - pillW) * 0.5);
    const pillY = 486 - Math.round(pillH * 0.5);

    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
    ctx.fillStyle = ALTAR_PROMPT_PILL_BG;
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(ctx, label, width * 0.5, pillY + pillH * 0.5 + 0.5, accent, 3);
    ctx.restore();
  }

  private drawEliteTrialPromptPill(ctx: CanvasRenderingContext2D, width: number): void {
    const label = '❖ 已立于精锐试炼坛旁 · 按 [E] 或 [Enter] 再次迎战';
    const accent = PALETTE.amberBright;

    ctx.save();
    try {
      ctx.font = FONT_MONO_13;
      const pillW = this.measureFontCeilWidth(ctx, FONT_MONO_13, label) + 30;
      const pillH = 30;
      const pillX = Math.round((width - pillW) * 0.5);
      const pillY = 486 - Math.round(pillH * 0.5);

      traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
      ctx.fillStyle = ALTAR_PROMPT_PILL_BG;
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawHaloText(ctx, label, width * 0.5, pillY + pillH * 0.5 + 0.5, accent, 3);
    } finally {
      ctx.restore();
    }
  }

  private isPlayerAdjacentToUnrevealedSecretWall(vm: UiViewModel): boolean {
    if (
      vm.phase !== 'explore' ||
      this.runState === null ||
      this.runState.secretRoomMode !== true ||
      this.isAnyModalOrPendingChoiceOpen()
    ) {
      return false;
    }
    const floor = this.runState.dungeon;
    if (!Array.isArray(floor.secretRooms) || floor.secretRooms.length === 0) {
      return false;
    }
    const pos = floor.playerPos;
    for (let i = 0; i < floor.secretRooms.length; i += 1) {
      const sr = floor.secretRooms[i];
      if (
        sr == null ||
        typeof sr !== 'object' ||
        sr.revealed !== false ||
        sr.claimed !== false ||
        !isInBoundsGridPoint(sr.crackedWallPos, floor.width, floor.height)
      ) {
        continue;
      }
      if (
        manhattan(pos, sr.crackedWallPos) === 1 &&
        isTileVisible(floor, sr.crackedWallPos) &&
        floor.tiles[sr.crackedWallPos.y * floor.width + sr.crackedWallPos.x] === 'wall'
      ) {
        return true;
      }
    }
    return false;
  }

  private drawSecretWallPromptPill(ctx: CanvasRenderingContext2D, width: number): void {
    const label = '◈ 石壁裂隙 · 撞击裂墙或按 [E] 破开暗室';
    const accent = PALETTE.jadeBright;

    ctx.save();
    try {
      ctx.font = FONT_MONO_13;
      const pillW = this.measureFontCeilWidth(ctx, FONT_MONO_13, label) + 30;
      const pillH = 30;
      const pillX = Math.round((width - pillW) * 0.5);
      const pillY = 486 - Math.round(pillH * 0.5);

      traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
      ctx.fillStyle = 'rgba(11, 15, 26, 0.94)';
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawHaloText(ctx, label, width * 0.5, pillY + pillH * 0.5 + 0.5, accent, 3);
    } finally {
      ctx.restore();
    }
  }

  private drawTrapLandmark(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
    animTime: number,
  ): void {
    const traps = dungeon.traps;
    if (!Array.isArray(traps) || traps.length === 0) {
      return;
    }
    const { tileSize, originX, originY } = metrics;
    if (
      !Number.isFinite(tileSize) ||
      tileSize <= 0 ||
      !Number.isFinite(originX) ||
      !Number.isFinite(originY)
    ) {
      return;
    }
    const safeTime = Number.isFinite(animTime) ? animTime : 0;
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 3.1);

    ctx.save();
    try {
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      ctx.setLineDash(DASH_EMPTY);

      for (let i = 0; i < traps.length; i += 1) {
        const trap: TrapNode | null | undefined = traps[i];
        if (trap == null || trap.visible === false || trap.pos == null) {
          continue;
        }
        const tx: number = trap.pos.x;
        const ty: number = trap.pos.y;
        if (
          !Number.isInteger(tx) ||
          !Number.isInteger(ty) ||
          tx < 0 ||
          ty < 0 ||
          tx >= dungeon.width ||
          ty >= dungeon.height
        ) {
          continue;
        }
        const idx = ty * dungeon.width + tx;
        const vis = dungeon.visible[idx] === true;
        const exp = dungeon.explored[idx] === true;
        if (!vis && !exp) {
          continue;
        }
        const cx = originX + (tx + 0.5) * tileSize;
        const cy = originY + (ty + 0.5) * tileSize;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
          continue;
        }

        if (trap.triggered === true || trap.disarmed === true) {
          // Triggered / disarmed spent plate: flattened darkened plate with muted borderStrong rim & recessed cross slot (>= 3.0:1 across 1F-5F & CVD)
          const half = tileSize * 0.25;
          const cham = tileSize * 0.06;
          const rimColor = vis ? PALETTE.borderStrong : withAlpha(PALETTE.borderStrong, 0.88);
          const slotColor = vis
            ? withAlpha(PALETTE.borderStrong, 0.92)
            : withAlpha(PALETTE.borderStrong, 0.88);

          ctx.fillStyle = PALETTE.inkDeep;
          ctx.beginPath();
          ctx.moveTo(cx - half + cham, cy - half);
          ctx.lineTo(cx + half - cham, cy - half);
          ctx.lineTo(cx + half, cy - half + cham);
          ctx.lineTo(cx + half, cy + half - cham);
          ctx.lineTo(cx + half - cham, cy + half);
          ctx.lineTo(cx - half + cham, cy + half);
          ctx.lineTo(cx - half, cy + half - cham);
          ctx.lineTo(cx - half, cy - half + cham);
          ctx.closePath();
          ctx.fill();

          ctx.strokeStyle = rimColor;
          ctx.lineWidth = 1.4;
          ctx.stroke();

          // Recessed spent cross slot
          const arm = half * 0.56;
          ctx.strokeStyle = slotColor;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(cx - arm, cy);
          ctx.lineTo(cx + arm, cy);
          ctx.moveTo(cx, cy - arm);
          ctx.lineTo(cx, cy + arm);
          ctx.stroke();
          continue;
        }

        if (trap.kind === 'spike_plate') {
          // 断刃石板: chamfered dark slate iron plate + twin opposing jagged steel-coral blade wedges + textPrimary edge glint
          const half = tileSize * 0.3;
          const cham = tileSize * 0.075;
          const coralColor = vis ? PALETTE.dangerCoral : withAlpha(PALETTE.dangerCoral, 0.86);
          const glintColor = vis ? PALETTE.textPrimary : withAlpha(PALETTE.textPrimary, 0.86);

          ctx.fillStyle = PALETTE.inkDeep;
          ctx.beginPath();
          ctx.moveTo(cx - half + cham, cy - half);
          ctx.lineTo(cx + half - cham, cy - half);
          ctx.lineTo(cx + half, cy - half + cham);
          ctx.lineTo(cx + half, cy + half - cham);
          ctx.lineTo(cx + half - cham, cy + half);
          ctx.lineTo(cx - half + cham, cy + half);
          ctx.lineTo(cx - half, cy + half - cham);
          ctx.lineTo(cx - half, cy - half + cham);
          ctx.closePath();
          ctx.fill();

          ctx.strokeStyle = coralColor;
          ctx.lineWidth = 1.8;
          ctx.stroke();

          // Recessed center pressure seam
          ctx.strokeStyle = vis ? PALETTE.borderStrong : withAlpha(PALETTE.borderStrong, 0.88);
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(cx, cy - half * 0.72);
          ctx.lineTo(cx, cy + half * 0.72);
          ctx.stroke();

          // Twin opposing jagged steel-coral blade wedges (left & right inward teeth)
          const outerX = half * 0.78;
          const tipX = half * 0.14;
          const midX = half * 0.44;
          const topY = half * 0.62;
          const midToothY = half * 0.24;

          ctx.fillStyle = coralColor;
          ctx.beginPath();
          // Left jagged double-tooth blade
          ctx.moveTo(cx - outerX, cy - topY);
          ctx.lineTo(cx - tipX, cy - midToothY);
          ctx.lineTo(cx - midX, cy);
          ctx.lineTo(cx - tipX, cy + midToothY);
          ctx.lineTo(cx - outerX, cy + topY);
          ctx.closePath();
          // Right jagged double-tooth blade
          ctx.moveTo(cx + outerX, cy - topY);
          ctx.lineTo(cx + tipX, cy - midToothY);
          ctx.lineTo(cx + midX, cy);
          ctx.lineTo(cx + tipX, cy + midToothY);
          ctx.lineTo(cx + outerX, cy + topY);
          ctx.closePath();
          ctx.fill();

          // Crisp steel edge glint along inward cutting edges
          ctx.strokeStyle = glintColor;
          ctx.lineWidth = 1.35;
          ctx.beginPath();
          ctx.moveTo(cx - outerX * 0.88, cy - topY * 0.86);
          ctx.lineTo(cx - tipX, cy - midToothY);
          ctx.lineTo(cx - midX, cy);
          ctx.lineTo(cx - tipX, cy + midToothY);
          ctx.moveTo(cx + outerX * 0.88, cy - topY * 0.86);
          ctx.lineTo(cx + tipX, cy - midToothY);
          ctx.lineTo(cx + midX, cy);
          ctx.lineTo(cx + tipX, cy + midToothY);
          ctx.stroke();
        } else if (trap.kind === 'ember_vent') {
          // 余烬风口: recessed bronze vent grill with 3 glowing warm-amber vent slots (deterministic breathing under full motion, static under reduced motion)
          const outerR = tileSize * 0.31;
          const rimColor = vis ? PALETTE.amberPrimary : withAlpha(PALETTE.amberPrimary, 0.86);
          const slotBaseColor = vis ? PALETTE.amberPrimary : withAlpha(PALETTE.amberPrimary, 0.86);
          const slotCoreColor = vis
            ? withAlpha(PALETTE.amberBright, 0.86 + 0.14 * pulse)
            : withAlpha(PALETTE.amberBright, 0.86);

          if (vis) {
            ctx.fillStyle = withAlpha(PALETTE.amberPrimary, 0.11 + 0.08 * pulse);
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * (0.4 + 0.03 * pulse), 0, Math.PI * 2);
            ctx.fill();
          }

          // Recessed circular bronze vent housing
          ctx.fillStyle = PALETTE.inkDeep;
          ctx.beginPath();
          ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = rimColor;
          ctx.lineWidth = 1.9;
          ctx.stroke();

          // 3 glowing warm-amber horizontal vent slots
          const slotH = Math.max(2.4, tileSize * 0.072);
          const coreH = Math.max(1.2, slotH * 0.48);
          const slotGap = tileSize * 0.145;
          for (let s = -1; s <= 1; s += 1) {
            const sy = cy + s * slotGap;
            const halfLen = s === 0 ? outerR * 0.66 : outerR * 0.5;
            ctx.fillStyle = slotBaseColor;
            ctx.fillRect(cx - halfLen, sy - slotH * 0.5, halfLen * 2, slotH);
            ctx.fillStyle = slotCoreColor;
            ctx.fillRect(cx - halfLen * 0.82, sy - coreH * 0.5, halfLen * 1.64, coreH);
          }
        } else {
          // 蚀雾机关 (corrode_snare): concentric stone snare ring with jade-violet tension filaments & inner core
          const outerR = tileSize * 0.31;
          const innerR = tileSize * 0.155;
          const jadeColor = vis ? PALETTE.jadeBright : withAlpha(PALETTE.jadeBright, 0.86);
          const violetColor = vis ? PALETTE.weaknessViolet : withAlpha(PALETTE.weaknessViolet, 0.86);

          if (vis) {
            ctx.fillStyle = withAlpha(PALETTE.jadeBright, 0.08 + 0.05 * pulse);
            ctx.beginPath();
            ctx.arc(cx, cy, tileSize * (0.39 + 0.02 * pulse), 0, Math.PI * 2);
            ctx.fill();
          }

          // Recessed stone snare bed
          ctx.fillStyle = PALETTE.inkDeep;
          ctx.beginPath();
          ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
          ctx.fill();

          // Outer jade snare ring
          ctx.strokeStyle = jadeColor;
          ctx.lineWidth = 1.85;
          ctx.stroke();

          // 4 diagonal tension filaments anchoring outer ring to inner snare ring
          const diag = 0.70710678;
          const fOut = outerR * 0.94;
          const fIn = innerR * 1.04;
          ctx.strokeStyle = jadeColor;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(cx - fOut * diag, cy - fOut * diag);
          ctx.lineTo(cx - fIn * diag, cy - fIn * diag);
          ctx.moveTo(cx + fOut * diag, cy - fOut * diag);
          ctx.lineTo(cx + fIn * diag, cy - fIn * diag);
          ctx.moveTo(cx - fOut * diag, cy + fOut * diag);
          ctx.lineTo(cx - fIn * diag, cy + fIn * diag);
          ctx.moveTo(cx + fOut * diag, cy + fOut * diag);
          ctx.lineTo(cx + fIn * diag, cy + fIn * diag);
          ctx.stroke();

          // Inner violet tension ring
          ctx.strokeStyle = violetColor;
          ctx.lineWidth = 1.45;
          ctx.beginPath();
          ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
          ctx.stroke();

          // Central violet snare diamond core
          const coreR = Math.max(3, tileSize * 0.085);
          ctx.fillStyle = violetColor;
          ctx.beginPath();
          ctx.moveTo(cx, cy - coreR);
          ctx.lineTo(cx + coreR, cy);
          ctx.lineTo(cx, cy + coreR);
          ctx.lineTo(cx - coreR, cy);
          ctx.closePath();
          ctx.fill();
        }
      }
    } finally {
      ctx.setLineDash(DASH_EMPTY);
      ctx.restore();
    }
  }

  private drawVaultPromptPill(ctx: CanvasRenderingContext2D, width: number): void {
    const label = '◆ 已立于藏器宝库旁 · 按 [E] 或 [Enter] 启封宝匣';
    const accent = PALETTE.amberBright;

    ctx.save();
    ctx.font = FONT_MONO_13;
    const pillW = this.measureFontCeilWidth(ctx, FONT_MONO_13, label) + 30;
    const pillH = 30;
    const pillX = Math.round((width - pillW) * 0.5);
    const pillY = 486 - Math.round(pillH * 0.5);

    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
    ctx.fillStyle = 'rgba(11, 15, 26, 0.94)';
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(ctx, label, width * 0.5, pillY + pillH * 0.5 + 0.5, accent, 3);
    ctx.restore();
  }

  private drawResolvedRemnants(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
  ): void {
    if (!Array.isArray(dungeon.encounters) || dungeon.encounters.length === 0) {
      return;
    }
    const { tileSize, originX, originY } = metrics;
    ctx.save();
    for (const enc of dungeon.encounters) {
      if (enc == null || !enc.resolved || enc.pos == null) {
        continue;
      }
      const idx = enc.pos.y * dungeon.width + enc.pos.x;
      const vis = dungeon.visible[idx] === true;
      const exp = dungeon.explored[idx] === true;
      if (!vis && !exp) {
        continue;
      }
      const cx = originX + (enc.pos.x + 0.5) * tileSize;
      const cy = originY + (enc.pos.y + 0.5) * tileSize;
      const pactedAlpha = vis ? 0.72 : 0.58;
      const defeatedAlpha = vis ? 0.84 : 0.76;
      const wasPacted = this.pactedEncounterIds.has(enc.id);
      if (wasPacted) {
        ctx.strokeStyle = withAlpha(PALETTE.jadeBright, pactedAlpha);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(cx, cy, tileSize * 0.24, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = withAlpha(PALETTE.jadeBright, pactedAlpha * 0.7);
        ctx.beginPath();
        ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const arm = tileSize * 0.16;
        ctx.strokeStyle = withAlpha(PALETTE.textMuted, defeatedAlpha);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx - arm, cy - arm);
        ctx.lineTo(cx + arm, cy + arm);
        ctx.moveTo(cx + arm, cy - arm);
        ctx.lineTo(cx - arm, cy + arm);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawChasingTrails(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
  ): void {
    if (!Array.isArray(dungeon.encounters) || dungeon.encounters.length === 0) {
      return;
    }
    const { tileSize, originX, originY } = metrics;

    ctx.save();
    try {
      const inkBacking = withAlpha(PALETTE.inkDeep, 0.88);
      for (const enc of dungeon.encounters) {
        if (enc == null || enc.resolved || enc.aiState !== 'chasing') {
          continue;
        }
        const trail = this.chasingTrails.get(enc.id);
        if (trail === undefined || trail.length < 2) {
          continue;
        }

        const segmentCount = trail.length - 1;
        for (let i = 0; i < segmentCount; i += 1) {
          const ptA = trail[i];
          const ptB = trail[i + 1];
          if (
            ptA === undefined ||
            ptB === undefined ||
            !isTileVisible(dungeon, ptA) ||
            !isTileVisible(dungeon, ptB)
          ) {
            continue;
          }

          const ax = originX + (ptA.x + 0.5) * tileSize;
          const ay = originY + (ptA.y + 0.5) * tileSize;
          const bx = originX + (ptB.x + 0.5) * tileSize;
          const by = originY + (ptB.y + 0.5) * tileSize;
          const t = (i + 1) / segmentCount;

          // Dark-ink solid backing stroke beneath dashed trajectory segment (>= 4.5:1 across 1F–5F & CVD)
          ctx.setLineDash(DASH_EMPTY);
          ctx.strokeStyle = inkBacking;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();

          // Warm amber-ochre dashed trajectory segment
          ctx.setLineDash(DASH_RETICLE_WIDE);
          ctx.strokeStyle = withAlpha(PALETTE.foeOchre, 0.86 + 0.12 * t);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();

          // Glowing midpoint pip with dark-ink backing
          const midX = (ax + bx) * 0.5;
          const midY = (ay + by) * 0.5;
          const midR = 2 + 1.1 * t;
          ctx.setLineDash(DASH_EMPTY);
          ctx.fillStyle = inkBacking;
          ctx.beginPath();
          ctx.arc(midX, midY, midR + 1, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = withAlpha(PALETTE.amberBright, 0.72 + 0.26 * t);
          ctx.beginPath();
          ctx.arc(midX, midY, midR, 0, Math.PI * 2);
          ctx.fill();
        }

        // Fading footprint rings along historical steps (dark-ink backing + high-contrast amber/ochre)
        ctx.setLineDash(DASH_EMPTY);
        for (let i = 0; i < segmentCount; i += 1) {
          const pt = trail[i];
          if (pt === undefined || !isTileVisible(dungeon, pt)) {
            continue;
          }
          const cx = originX + (pt.x + 0.5) * tileSize;
          const cy = originY + (pt.y + 0.5) * tileSize;
          const t = (i + 1) / segmentCount;
          const ringR = 4 + 2.4 * t;
          const dotR = 2 + 1.4 * t;

          ctx.strokeStyle = inkBacking;
          ctx.lineWidth = 3.4;
          ctx.beginPath();
          ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, 0.72 + 0.26 * t);
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = inkBacking;
          ctx.beginPath();
          ctx.arc(cx, cy, dotR + 1, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = withAlpha(PALETTE.foeOchre, 0.86 + 0.12 * t);
          ctx.beginPath();
          ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } finally {
      ctx.setLineDash(DASH_EMPTY);
      ctx.restore();
    }
  }

  private drawEncounterFloorRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tileSize: number,
    tier: EncounterTier,
    chasing: boolean,
  ): void {
    ctx.save();
    if (chasing) {
      const calm = this.reducedMotion || this.reducedStimulus;
      const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(this.elapsedSec * 4.4);
      const auraR = tileSize * (0.54 + 0.04 * pulse);
      // Zero-allocation concentric ochre glow instead of per-frame createRadialGradient
      ctx.fillStyle = withAlpha(PALETTE.foeOchre, 0.12);
      ctx.beginPath();
      ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = withAlpha(PALETTE.foeOchre, 0.14);
      ctx.beginPath();
      ctx.arc(cx, cy, auraR * 0.68, 0, Math.PI * 2);
      ctx.fill();

      // Outer breathing amberBright alert ring
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.8 + 0.2 * pulse);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, tileSize * (0.46 + 0.025 * pulse), 0, Math.PI * 2);
      ctx.stroke();

      // Inner foeOchre alert ring
      ctx.strokeStyle = withAlpha(PALETTE.foeOchre, 0.92);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cy, tileSize * 0.38, 0, Math.PI * 2);
      ctx.stroke();
    } else if (tier === 'boss' || tier === 'elite') {
      const ringColor = tier === 'boss' ? PALETTE.amberPrimary : PALETTE.foeOchre;
      ctx.fillStyle = withAlpha(ringColor, 0.14);
      ctx.beginPath();
      ctx.arc(cx, cy, tileSize * 0.44, 0, Math.PI * 2);
      ctx.fill();

      // Dark-ink backing stroke lifts Protanopia/Deuteranopia floor-ring contrast over lit tiles
      ctx.strokeStyle = ENCOUNTER_FLOOR_RING_INK_BACKING;
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.arc(cx, cy, tileSize * 0.42, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(
        tier === 'boss' ? PALETTE.amberBright : PALETTE.foeOchre,
        0.74,
      );
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, tileSize * 0.42, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.28);
      ctx.beginPath();
      ctx.arc(cx, cy, tileSize * 0.39, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = withAlpha(PALETTE.foeOchre, 0.78);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cy, tileSize * 0.39, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawEncounterStatusPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    label: string,
    chasing: boolean,
    viewportWidth: number,
  ): void {
    ctx.save();
    ctx.font = FONT_MONO_12;
    const pillW = this.measureMono12CeilWidth(ctx, label) + 16;
    const pillH = 20;
    const pillX = clamp(
      Math.round(cx - pillW * 0.5),
      VIEWPORT.safePadding,
      viewportWidth - VIEWPORT.safePadding - pillW,
    );
    const pillY = clamp(Math.round(topY), 60, VIEWPORT.height - 154);

    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
    ctx.fillStyle = 'rgba(11, 15, 26, 0.92)';
    ctx.fill();
    ctx.strokeStyle = chasing ? PALETTE.foeOchre : PALETTE.amberPrimary;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(
      ctx,
      label,
      pillX + pillW * 0.5,
      pillY + pillH * 0.5 + 0.5,
      PALETTE.amberBright,
      2.5,
    );
    ctx.restore();
  }

  private drawRoamerScoutPill(
    ctx: CanvasRenderingContext2D,
    scout: NearbyRoamerScoutView,
    playerPos: Point,
    roamerCenterX: number,
    roamerCenterY: number,
    tileSize: number,
    viewportWidth: number,
    viewportHeight: number,
    hasTopBanner: boolean,
    hasBottomPromptPill: boolean,
    hasRelicToast = false,
  ): void {
    ctx.save();
    ctx.font = FONT_MONO_12;
    const textW = this.measureMono12CeilWidth(ctx, scout.label);
    const emblemPadLeft = 26;
    const padRight = 10;
    const pillW = Math.min(
      viewportWidth - VIEWPORT.safePadding * 2,
      textW + emblemPadLeft + padRight,
    );
    const pillH = 24;
    const hasStatusPill = scout.isChasing || scout.isBoss;
    const cachedRect = this.cachedRoamerScoutPillRect;
    let rect: StageBoxRect;
    if (
      cachedRect !== null &&
      cachedRect.roamerX === scout.pos.x &&
      cachedRect.roamerY === scout.pos.y &&
      cachedRect.playerX === playerPos.x &&
      cachedRect.playerY === playerPos.y &&
      cachedRect.roamerCenterX === roamerCenterX &&
      cachedRect.roamerCenterY === roamerCenterY &&
      cachedRect.tileSize === tileSize &&
      cachedRect.hasStatusPill === hasStatusPill &&
      cachedRect.pillWidth === pillW &&
      cachedRect.pillHeight === pillH &&
      cachedRect.viewportWidth === viewportWidth &&
      cachedRect.viewportHeight === viewportHeight &&
      cachedRect.hasTopBanner === hasTopBanner &&
      cachedRect.hasRelicToast === hasRelicToast &&
      cachedRect.hasBottomPromptPill === hasBottomPromptPill
    ) {
      rect = cachedRect.rect;
    } else {
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.roamerPos = scout.pos;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.playerPos = playerPos;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.roamerCenterX = roamerCenterX;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.roamerCenterY = roamerCenterY;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.tileSize = tileSize;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.hasStatusPill = hasStatusPill;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.pillWidth = pillW;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.pillHeight = pillH;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.viewportWidth = viewportWidth;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.viewportHeight = viewportHeight;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.hasTopBanner = hasTopBanner;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.hasRelicToast = hasRelicToast;
      SCRATCH_ROAMER_SCOUT_PILL_INPUT.hasBottomPromptPill = hasBottomPromptPill;
      try {
        rect = computeRoamerScoutPillRect(SCRATCH_ROAMER_SCOUT_PILL_INPUT);
      } finally {
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.roamerPos = ZERO_POINT;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.playerPos = ZERO_POINT;
      }
      if (cachedRect === null) {
        this.cachedRoamerScoutPillRect = {
          roamerX: scout.pos.x,
          roamerY: scout.pos.y,
          playerX: playerPos.x,
          playerY: playerPos.y,
          roamerCenterX,
          roamerCenterY,
          tileSize,
          hasStatusPill,
          pillWidth: pillW,
          pillHeight: pillH,
          viewportWidth,
          viewportHeight,
          hasTopBanner,
          hasRelicToast,
          hasBottomPromptPill,
          rect,
        };
      } else {
        cachedRect.roamerX = scout.pos.x;
        cachedRect.roamerY = scout.pos.y;
        cachedRect.playerX = playerPos.x;
        cachedRect.playerY = playerPos.y;
        cachedRect.roamerCenterX = roamerCenterX;
        cachedRect.roamerCenterY = roamerCenterY;
        cachedRect.tileSize = tileSize;
        cachedRect.hasStatusPill = hasStatusPill;
        cachedRect.pillWidth = pillW;
        cachedRect.pillHeight = pillH;
        cachedRect.viewportWidth = viewportWidth;
        cachedRect.viewportHeight = viewportHeight;
        cachedRect.hasTopBanner = hasTopBanner;
        cachedRect.hasRelicToast = hasRelicToast;
        cachedRect.hasBottomPromptPill = hasBottomPromptPill;
        cachedRect.rect = rect;
      }
    }

    const borderColor =
      scout.tone === 'advantage'
        ? PALETTE.allyTeal
        : scout.tone === 'danger'
          ? PALETTE.dangerCoral
          : scout.counterSlotNumber !== null
            ? PALETTE.amberPrimary
            : PALETTE.borderStrong;
    const textColor =
      scout.tone === 'advantage'
        ? PALETTE.jadeBright
        : scout.tone === 'danger'
          ? PALETTE.dangerCoral
          : scout.counterSlotNumber !== null
            ? PALETTE.amberBright
            : PALETTE.textPrimary;

    traceRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, 4);
    ctx.fillStyle = 'rgba(11, 15, 26, 0.94)';
    ctx.fill();
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Left semantic accent stripe
    ctx.fillStyle = borderColor;
    ctx.fillRect(rect.x + 1, rect.y + 1, 3, rect.height - 2);

    // Colorblind-safe WuXing geometric emblem
    const midY = rect.y + rect.height * 0.5;
    drawElementEmblem(ctx, scout.element, rect.x + 14, midY, 14);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    drawHaloText(
      ctx,
      scout.label,
      rect.x + emblemPadLeft,
      midY + 0.5,
      textColor,
      2.4,
      rect.width - emblemPadLeft - padRight + 2,
    );
    ctx.restore();
  }

  private drawStairsPromptPill(
    ctx: CanvasRenderingContext2D,
    width: number,
    unlocked: boolean,
  ): void {
    const label = unlocked
      ? '◆ 已立于石阶之上 · 按 [E] 或 [Enter] 下探深层'
      : '石阶被镇守封印 · 尚不可下探';
    const accent = unlocked ? PALETTE.jadeBright : PALETTE.dangerCoral;

    ctx.save();
    ctx.font = FONT_MONO_13;
    const pillW = this.measureFontCeilWidth(ctx, FONT_MONO_13, label) + 30;
    const pillH = 30;
    const pillX = Math.round((width - pillW) * 0.5);
    const pillY = 486 - Math.round(pillH * 0.5);

    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
    ctx.fillStyle = 'rgba(11, 15, 26, 0.94)';
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(ctx, label, width * 0.5, pillY + pillH * 0.5 + 0.5, accent, 3);
    ctx.restore();
  }

  // ===========================================================================
  // Battle Stage
  // ===========================================================================

  private getBackdropDungeonKey(width: number, height: number): string {
    const d = this.currentVm.dungeon;
    const seed = this.runState?.seed ?? '';
    const secretRooms =
      this.runState?.secretRoomMode === true ? this.runState.dungeon?.secretRooms : undefined;
    let secretSig = '';
    if (Array.isArray(secretRooms) && secretRooms.length > 0) {
      let bits = 0;
      for (let i = 0; i < secretRooms.length; i += 1) {
        const sr = secretRooms[i];
        if (sr !== null && sr !== undefined && typeof sr === 'object') {
          const code = sr.claimed === true ? 2 : sr.revealed === true ? 1 : 0;
          bits = (bits * 3 + code) | 0;
        }
      }
      secretSig = `|sr:${secretRooms.length}:${bits}`;
    }
    return `${seed}|${d.floor}|${d.playerX}|${d.playerY}|${d.exploredPct ?? ''}|${d.width}x${d.height}|${width}x${height}${secretSig}`;
  }

  private computeBackdropSecretBits(secretRooms: readonly SecretRoomNode[] | undefined): number {
    if (!Array.isArray(secretRooms) || secretRooms.length === 0) {
      return 0;
    }
    let bits = 0;
    for (let i = 0; i < secretRooms.length; i += 1) {
      const sr = secretRooms[i];
      if (sr !== null && sr !== undefined && typeof sr === 'object') {
        const code = sr.claimed === true ? 2 : sr.revealed === true ? 1 : 0;
        bits = (bits * 3 + code) | 0;
      }
    }
    return bits;
  }

  private bakeBattleBackdropCanvas(width: number, height: number): void {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return;
    }
    const d = this.currentVm.dungeon;
    const seed = this.runState?.seed ?? '';
    const secretRooms =
      this.runState?.secretRoomMode === true ? this.runState.dungeon?.secretRooms : undefined;
    const secretBits = this.computeBackdropSecretBits(secretRooms);
    if (
      this.battleBackdropCanvas !== null &&
      this.battleBackdropKey !== '' &&
      this.battleBackdropDungeonRef === d &&
      this.battleBackdropSeed === seed &&
      this.battleBackdropWidth === width &&
      this.battleBackdropHeight === height &&
      this.battleBackdropCanvas.width === width &&
      this.battleBackdropCanvas.height === height &&
      this.battleBackdropSecretRoomsRef === secretRooms &&
      this.battleBackdropSecretBits === secretBits
    ) {
      return;
    }
    const key = this.getBackdropDungeonKey(width, height);
    if (
      this.battleBackdropCanvas !== null &&
      this.battleBackdropCanvas.width === width &&
      this.battleBackdropCanvas.height === height &&
      this.battleBackdropKey === key
    ) {
      this.battleBackdropDungeonRef = d;
      this.battleBackdropSeed = seed;
      this.battleBackdropWidth = width;
      this.battleBackdropHeight = height;
      this.battleBackdropSecretRoomsRef = secretRooms;
      this.battleBackdropSecretBits = secretBits;
      return;
    }
    const cache = this.battleBackdropCanvas ?? document.createElement('canvas');
    if (cache.width !== width || cache.height !== height) {
      cache.width = width;
      cache.height = height;
    }
    const cacheCtx = typeof cache.getContext === 'function' ? cache.getContext('2d') : null;
    if (cacheCtx !== null) {
      drawDungeonViewport(cacheCtx, this.stageDungeonView, width, height, 0);
      const spotlightOverlay = this.ensureBattleSpotlightCanvas(width, height);
      if (spotlightOverlay !== null) {
        cacheCtx.drawImage(spotlightOverlay, 0, 0);
      } else {
        cacheCtx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.72);
        cacheCtx.fillRect(0, 0, width, height);
      }
      this.battleBackdropCanvas = cache;
      this.battleBackdropKey = key;
      this.battleBackdropDungeonRef = d;
      this.battleBackdropSeed = seed;
      this.battleBackdropWidth = width;
      this.battleBackdropHeight = height;
      this.battleBackdropSecretRoomsRef = secretRooms;
      this.battleBackdropSecretBits = secretBits;
    }
  }

  private drawCachedBattleBackdrop(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): void {
    this.bakeBattleBackdropCanvas(width, height);

    if (this.battleBackdropCanvas !== null) {
      ctx.drawImage(this.battleBackdropCanvas, 0, 0);
      return;
    }

    // Fallback for non-DOM test contexts
    drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0);
    ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.72);
    ctx.fillRect(0, 0, width, height);
  }

  private renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate = false,
    entrance: BattleEntranceSnapshot | null = null,
    isWarmup = false,
  ): void {
    // 1. Cached nocturnal ruin floor + dim veil + radial combat spotlight (1 blit/frame)
    // Warmup renders directly onto detached warmup ctx (warming tiles.ts caches without touching battleBackdropCanvas/Key).
    if (isWarmup) {
      drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0);
      if (this.battleSpotlightCanvas !== null) {
        ctx.drawImage(this.battleSpotlightCanvas, 0, 0);
      } else {
        ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.72);
        ctx.fillRect(0, 0, width, height);
      }
    } else {
      this.drawCachedBattleBackdrop(ctx, width, height);
    }

    const { allies, foes, primaryFoe } = resolveBattleUnits(battle, !isWarmup);
    const battleFoes = Array.isArray(battle.foes) ? battle.foes : EMPTY_UNIT_VIEW_ARRAY;
    let livingFoeCount = 0;
    for (let i = 0; i < battleFoes.length; i += 1) {
      if ((battleFoes[i]?.hp ?? 0) > 0) {
        livingFoeCount += 1;
      }
    }
    let selectedTargetIdx = -1;
    if (!isWarmup && !this.isPreview && this.currentVm.phase === 'battle' && !hidePrimaryFoePlate) {
      const resolvedTargetIdx = this.resolveSelectedTargetIndex(battle);
      if (livingFoeCount >= 2) {
        selectedTargetIdx = resolvedTargetIdx;
      }
    }
    const backSnipeKeys = resolveBackRowSnipeKeys(battle.activeSkills, !isWarmup);
    const hasBackSnipe = backSnipeKeys.length > 0;
    let backSnipeTargetIdx: number | null = null;
    if (!isWarmup && !this.isPreview && this.currentVm.phase === 'battle' && !hidePrimaryFoePlate) {
      SCRATCH_BACK_SNIPE_TARGET_INPUT.enemies = battleFoes;
      SCRATCH_BACK_SNIPE_TARGET_INPUT.primarySkillRowTarget = hasBackSnipe
        ? 'back'
        : battle.activeSkills?.[0]?.rowTarget;
      SCRATCH_BACK_SNIPE_TARGET_INPUT.hasManualTargetSelection = this.hasManualTargetSelection;
      SCRATCH_BACK_SNIPE_TARGET_INPUT.selectedTargetIndex =
        selectedTargetIdx >= 0 ? selectedTargetIdx : undefined;
      try {
        backSnipeTargetIdx = resolveBackRowSnipeTargetIndex(SCRATCH_BACK_SNIPE_TARGET_INPUT);
      } finally {
        SCRATCH_BACK_SNIPE_TARGET_INPUT.enemies = EMPTY_UNIT_VIEW_ARRAY;
      }
    }
    let camX = 0;
    let camY = 0;
    if (!isWarmup) {
      const cam = this.vfx.getCameraOffsetInto(SCRATCH_VFX_CAM_OFFSET);
      const bossShake = this.bossStageDirector.getShakeOffset();
      const rawCamX = cam.x + bossShake.x;
      const rawCamY = cam.y + bossShake.y;
      camX = Number.isFinite(rawCamX) ? clamp(rawCamX, -6, 6) : 0;
      camY = Number.isFinite(rawCamY) ? clamp(rawCamY, -6, 6) : 0;
    }

    // 2. Combat stage world (subject to damped camera shake, clamped to ±6px combined)
    ctx.save();
    ctx.translate(camX, camY);

    // Subtle carved stage arena ring linking front positions
    ctx.save();
    ctx.strokeStyle = withAlpha(PALETTE.borderSubtle, 0.34);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(605, 356, 330, 62, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const allowBackAllyHover =
      !isWarmup &&
      !this.isPreview &&
      this.currentVm.phase === 'battle' &&
      !hidePrimaryFoePlate &&
      !this.isBattleEntranceInputLocked() &&
      this.battleOutroRemainingSec <= 0 &&
      this.battleOutroView === null &&
      !this.isAnyModalOrPendingChoiceOpen();

    // Draw back-row pedestals + units first, then front-row pedestals + units (zero per-frame filter allocations)
    for (let i = 0; i < allies.length; i += 1) {
      const entry = allies[i];
      if (entry && !entry.isFront) {
        this.drawBattleUnitWithPedestal(ctx, entry, entrance);
        if (
          allowBackAllyHover &&
          this.hoveredBackAllyPartyIndex !== null &&
          !entry.unit.isActive &&
          entry.unit.hp > 0 &&
          this.resolveBackAllyPartySlotIndex(entry) === this.hoveredBackAllyPartyIndex
        ) {
          this.drawBackAllyHoverReticle(ctx, entry);
        }
      }
    }
    let backSnipeEntry: PositionedBattleUnit | null = null;
    let frontTargetEntry: PositionedBattleUnit | null = null;
    const foeBackReticleReady =
      entrance === null || (entrance.plateAlpha > 0.01 && Math.abs(entrance.foeBackSlideX) <= 4);
    const foeFrontReticleReady =
      entrance === null || (entrance.plateAlpha > 0.01 && Math.abs(entrance.foeSlideX) <= 4);
    for (let i = 0; i < foes.length; i += 1) {
      const entry = foes[i];
      if (!entry || entry.isFront) continue;
      const reticleReady = foeBackReticleReady;
      const isTargeted =
        reticleReady &&
        selectedTargetIdx >= 0 &&
        entry.slotIndex === selectedTargetIdx &&
        entry.unit.hp > 0;
      const isBackSnipeTarget =
        reticleReady &&
        !isTargeted &&
        backSnipeTargetIdx !== null &&
        entry.slotIndex === backSnipeTargetIdx &&
        entry.unit.hp > 0;
      this.drawBattleUnitWithPedestal(ctx, entry, entrance);
      if (isTargeted) {
        if (entrance !== null) {
          ctx.save();
          ctx.globalAlpha *= entrance.plateAlpha;
          this.drawTargetLockReticle(ctx, entry);
          ctx.restore();
        } else {
          this.drawTargetLockReticle(ctx, entry);
        }
      } else if (isBackSnipeTarget) {
        if (entrance !== null) {
          ctx.save();
          ctx.globalAlpha *= entrance.plateAlpha;
          this.drawBackSnipeIndicator(ctx, entry);
          ctx.restore();
        } else {
          this.drawBackSnipeIndicator(ctx, entry);
        }
        backSnipeEntry = entry;
      }
    }
    for (let i = 0; i < allies.length; i += 1) {
      const entry = allies[i];
      if (entry && entry.isFront) {
        this.drawBattleUnitWithPedestal(ctx, entry, entrance);
      }
    }
    for (let i = 0; i < foes.length; i += 1) {
      const entry = foes[i];
      if (!entry || !entry.isFront) continue;
      const reticleReady = foeFrontReticleReady;
      const isTargeted =
        reticleReady &&
        selectedTargetIdx >= 0 &&
        entry.slotIndex === selectedTargetIdx &&
        entry.unit.hp > 0;
      this.drawBattleUnitWithPedestal(ctx, entry, entrance);
      if (isTargeted) {
        if (entrance !== null) {
          ctx.save();
          ctx.globalAlpha *= entrance.plateAlpha;
          this.drawTargetLockReticle(ctx, entry);
          ctx.restore();
        } else {
          this.drawTargetLockReticle(ctx, entry);
        }
        frontTargetEntry = entry;
      }
    }

    // World-space VFX (shatter rings, impact sparks, particles) beneath enemy status/mini-plates, target/snipe pills & clan ribbons so telemetry stays razor-sharp
    if (!isWarmup) {
      this.vfx.draw(ctx, width, height, 'world');
    }

    const drawStagePlates = entrance === null || entrance.plateAlpha > 0.01;
    const showBossHudBar =
      battle.bossStage !== undefined &&
      (battle.bossStage.hp > 0 || primaryFoe === null || primaryFoe.isBoss);
    let activeSynergyHudRect: StageHudRect | null = null;
    if (!isWarmup) {
      this.vfx.setBossHudActive(showBossHudBar && !hidePrimaryFoePlate);
      if (!this.cachedSynergyHudInBattle) {
        this.battleSynergyHudBoundsDirty = true;
      }
      activeSynergyHudRect = this.getCachedBattleRelicSynergyHudBounds();
      this.cachedSynergyHudInBattle = true;
      this.vfx.setRelicSynergyHudBounds(activeSynergyHudRect);
    }
    const isBattleOutroRender =
      this.battleOutroView !== null && battle === this.battleOutroView;
    if (drawStagePlates) {
      const allyBadgeAlpha = entrance !== null ? entrance.plateAlpha : 1;
      const allyBadgeSlideX = entrance !== null ? entrance.allyBackSlideX : 0;
      if (!isBattleOutroRender) {
        for (let i = 0; i < allies.length; i += 1) {
          const entry = allies[i];
          if (entry && !entry.isFront) {
            const isHovered =
              allowBackAllyHover &&
              this.hoveredBackAllyPartyIndex !== null &&
              !entry.unit.isActive &&
              entry.unit.hp > 0 &&
              this.resolveBackAllyPartySlotIndex(entry) === this.hoveredBackAllyPartyIndex;
            this.drawBackAllyKeyBadge(ctx, entry, allyBadgeSlideX, allyBadgeAlpha, isHovered);
          }
        }
      }

      ctx.save();
      if (entrance !== null) {
        ctx.translate(0, entrance.plateOffsetY);
        ctx.globalAlpha *= entrance.plateAlpha;
      }
      if (backSnipeEntry !== null) {
        this.drawBackSnipePill(ctx, backSnipeEntry, backSnipeKeys, activeSynergyHudRect);
      }
      if (frontTargetEntry !== null) {
        this.drawTargetLockPill(ctx, frontTargetEntry, backSnipeEntry !== null);
      }

      for (let i = 0; i < allies.length; i += 1) {
        const entry = allies[i];
        if (entry && entry.isFront && entry.unit.hp > 0 && entry.unit.clanTelemetry !== undefined) {
          this.drawUnitClanTelemetryRibbon(ctx, entry);
        }
      }
      if (!hidePrimaryFoePlate && !showBossHudBar) {
        for (let i = 0; i < foes.length; i += 1) {
          const entry = foes[i];
          if (entry && entry.isFront && entry.unit.hp > 0 && entry.unit.clanTelemetry !== undefined) {
            this.drawUnitClanTelemetryRibbon(ctx, entry);
          }
        }
      }

      const intents = battle.enemyIntents;
      let hasLivingFrontFoe = false;
      for (let i = 0; i < battleFoes.length; i += 1) {
        const foe = battleFoes[i];
        if (foe && foe.row === 'front' && foe.hp > 0) {
          hasLivingFrontFoe = true;
          break;
        }
      }
      const isFrontCleared = !hasLivingFrontFoe;
      for (let i = 0; i < foes.length; i += 1) {
        const entry = foes[i];
        if (!entry || entry.isFront) continue;
        if (
          this.boundOutroUnitIds.has(entry.unit.instanceId) &&
          this.boundOutroConvergeRemainingSec <= 0
        ) {
          continue;
        }
        const isTargeted =
          selectedTargetIdx >= 0 && entry.slotIndex === selectedTargetIdx && entry.unit.hp > 0;
        let backIntent: EnemyIntentView | null = null;
        if (entry.unit.hp > 0 && intents !== undefined) {
          for (let j = 0; j < intents.length; j += 1) {
            const it = intents[j];
            if (it !== undefined && it.actorUid === entry.unit.instanceId) {
              backIntent = it;
              break;
            }
          }
        }
        const backHostility =
          isTargeted &&
          battle.binding?.targetInstanceId === entry.unit.instanceId &&
          battle.binding.effectiveHostility !== undefined &&
          Number.isFinite(battle.binding.effectiveHostility)
            ? safeInt(battle.binding.effectiveHostility, 0)
            : null;
        this.drawBackFoeMiniPlate(
          ctx,
          entry.unit,
          entry.pos,
          backIntent,
          isTargeted,
          isFrontCleared,
          backSnipeKeys,
          backHostility,
          isWarmup,
        );
      }

      // Fixed Anchor #2: Enemy status plate + telegraphed intent at BATTLE_FIXED_ANCHORS.foePrimaryPlate
      // Dissolves cleanly on pact success outro so the golden seal banner has unobstructed sky.
      // Skipped only while dedicated bossStage HUD bar is active; promoted living adds get full status plate.
      if (primaryFoe !== null && !hidePrimaryFoePlate && !showBossHudBar) {
        let primaryFoeSlotIdx = -1;
        for (let i = 0; i < foes.length; i += 1) {
          const entry = foes[i];
          if (entry?.isFront) {
            primaryFoeSlotIdx = entry.slotIndex;
            break;
          }
        }
        const isPrimaryTargeted =
          selectedTargetIdx >= 0 && primaryFoeSlotIdx === selectedTargetIdx && primaryFoe.hp > 0;
        let leadIntent: EnemyIntentView | null = null;
        if (primaryFoe.hp > 0 && intents !== undefined) {
          for (let j = 0; j < intents.length; j += 1) {
            const it = intents[j];
            if (it !== undefined && it.actorUid === primaryFoe.instanceId) {
              leadIntent = it;
              break;
            }
          }
          if (leadIntent === null) {
            leadIntent = intents[0] ?? null;
          }
        }
        const frozenFloorHostility = isBattleOutroRender
          ? battle.binding?.breakdown?.floorHostility
          : undefined;
        const rawFloorHostility =
          typeof frozenFloorHostility === 'number' && Number.isFinite(frozenFloorHostility)
            ? frozenFloorHostility
            : typeof this.currentVm.dungeon.floorHostility === 'number' &&
                Number.isFinite(this.currentVm.dungeon.floorHostility)
              ? this.currentVm.dungeon.floorHostility
              : (this.runState?.floorHostility ?? 0);
        const baseFloorHostility = Number.isFinite(rawFloorHostility)
          ? Math.floor(rawFloorHostility)
          : 0;
        const effectiveHostility =
          battle.binding?.targetInstanceId === primaryFoe.instanceId &&
          battle.binding.effectiveHostility !== undefined &&
          Number.isFinite(battle.binding.effectiveHostility)
            ? battle.binding.effectiveHostility
            : Math.max(0, baseFloorHostility + safeInt(primaryFoe.hostility, 0));
        this.drawEnemyStatusPlate(
          ctx,
          primaryFoe,
          leadIntent,
          battle.enemyEnrageStacks ?? 0,
          effectiveHostility,
          isPrimaryTargeted,
          baseFloorHostility,
        );
      }
      ctx.restore();
    }

    ctx.restore();

    // Fixed Anchor #1: Invariant Turn Order Rail at BATTLE_FIXED_ANCHORS.turnOrderRail (640, 68)
    // Drawn BEFORE overlay VFX so callouts & boss intro banner never get buried behind drawBossHudBar.
    // Suppressed during post-pact outro (hidePrimaryFoePlate) so bound foe never lingers alive on the rail.
    if (drawStagePlates) {
      ctx.save();
      if (entrance !== null) {
        ctx.translate(0, entrance.plateOffsetY);
        ctx.globalAlpha *= entrance.plateAlpha;
      }
      if (!hidePrimaryFoePlate) {
        this.drawFixedTurnOrderRail(ctx, battle, primaryFoe, isWarmup);
      }
      if (showBossHudBar && !hidePrimaryFoePlate && battle.bossStage !== undefined) {
        const calm = this.reducedMotion || this.reducedStimulus;
        drawBossHudBar(ctx, battle.bossStage, this.elapsedSec, calm, width);
      }
      ctx.restore();
    }

    // Overlay VFX cleanly on top (Fixed Anchor #3 callouts & boss intro banner)
    if (!isWarmup) {
      this.vfx.draw(ctx, width, height, 'overlay');

      if (this.bossStageDirector.isActive()) {
        this.bossStageDirector.drawOverlay(ctx, width, height);
      }
    }
  }

  private drawTargetLockReticle(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnit,
  ): void {
    const { pos, size } = entry;
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(this.elapsedSec * 4.2);
    const pad = Math.round(size * 0.48 + pulse * 2);
    const boxW = pad * 2;
    const boxH = pad * 2;
    const boxX = Math.round(pos.x - pad);
    const boxY = Math.round(pos.y - pad);
    const armLen = Math.max(10, Math.round(size * 0.14));

    ctx.save();
    // Glowing amber corner lock brackets around targeted creature
    drawCornerBrackets(ctx, boxX, boxY, boxW, boxH, armLen, PALETTE.amberBright);

    // Subtle dashed amber diamond accent around plinth
    const plinthY = pos.y + size * 0.37;
    const rx = size * 0.72;
    const ry = size * 0.25;
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.72 + 0.24 * pulse);
    ctx.lineWidth = 1.6;
    ctx.setLineDash(DASH_RETICLE_WIDE);
    ctx.beginPath();
    ctx.moveTo(pos.x, plinthY - ry);
    ctx.lineTo(pos.x + rx, plinthY);
    ctx.lineTo(pos.x, plinthY + ry);
    ctx.lineTo(pos.x - rx, plinthY);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash(DASH_EMPTY);
    ctx.restore();
  }

  private drawTargetLockPill(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnit,
    hasAutoBackSnipe = false,
  ): void {
    const { pos, size } = entry;
    const plinthY = pos.y + size * 0.37;
    const ry = size * 0.25;
    const label = resolveFrontTargetReticleLabel(hasAutoBackSnipe);

    ctx.save();
    ctx.font = FONT_MONO_12_BOLD;
    const pillW = this.measureFontCeilWidth(ctx, FONT_MONO_12_BOLD, label) + 14;
    const pillH = 20;
    const pillX = clamp(
      Math.round(pos.x - pillW * 0.5),
      VIEWPORT.safePadding,
      VIEWPORT.width - VIEWPORT.safePadding - pillW,
    );
    const pillY = clamp(
      Math.round(plinthY + ry + 6),
      VIEWPORT.safePadding,
      VIEWPORT.height - VIEWPORT.safePadding - pillH,
    );
    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
    ctx.fillStyle = 'rgba(11, 15, 26, 0.92)';
    ctx.fill();
    ctx.strokeStyle = PALETTE.amberPrimary;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(
      ctx,
      label,
      pillX + pillW * 0.5,
      pillY + pillH * 0.5 + 0.5,
      PALETTE.amberBright,
      2.2,
    );
    ctx.restore();
  }

  private drawBackAllyHoverReticle(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnit,
  ): void {
    const { pos, size } = entry;
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(this.elapsedSec * 4.6);
    const pad = Math.round(size * 0.46 + pulse * 1.5);
    const boxW = pad * 2;
    const boxH = pad * 2;
    const boxX = Math.round(pos.x - pad);
    const boxY = Math.round(pos.y - pad);
    const armLen = Math.max(9, Math.round(size * 0.13));

    ctx.save();
    // Crisp amber corner brackets around hovered living back-row ally sprite
    drawCornerBrackets(ctx, boxX, boxY, boxW, boxH, armLen, PALETTE.amberBright);

    // Subtle dashed amber diamond accent around plinth (reusing module-level DASH constants)
    const plinthY = pos.y + size * 0.37;
    const rx = size * 0.66;
    const ry = size * 0.22;
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.72 + 0.22 * pulse);
    ctx.lineWidth = 1.5;
    ctx.setLineDash(DASH_RETICLE_WIDE);
    ctx.beginPath();
    ctx.moveTo(pos.x, plinthY - ry);
    ctx.lineTo(pos.x + rx, plinthY);
    ctx.lineTo(pos.x, plinthY + ry);
    ctx.lineTo(pos.x - rx, plinthY);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash(DASH_EMPTY);
    ctx.restore();
  }

  private drawBackSnipeIndicator(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnit,
  ): void {
    const { pos, size } = entry;
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(this.elapsedSec * 4.2 + 1.2);
    const pad = Math.round(size * 0.46 + pulse * 1.5);
    const boxW = pad * 2;
    const boxH = pad * 2;
    const boxX = Math.round(pos.x - pad);
    const boxY = Math.round(pos.y - pad);
    const armLen = Math.max(9, Math.round(size * 0.13));

    ctx.save();
    // Crisp jade/cyan secondary snipe corner brackets around back-row target
    drawCornerBrackets(ctx, boxX, boxY, boxW, boxH, armLen, PALETTE.jadeBright);

    // Subtle dashed jade diamond accent around plinth (distinct from gold primary target reticle)
    const plinthY = pos.y + size * 0.37;
    const rx = size * 0.68;
    const ry = size * 0.23;
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.68 + 0.24 * pulse);
    ctx.lineWidth = 1.5;
    ctx.setLineDash(DASH_SEAL_SLOW);
    ctx.beginPath();
    ctx.moveTo(pos.x, plinthY - ry);
    ctx.lineTo(pos.x + rx, plinthY);
    ctx.lineTo(pos.x, plinthY + ry);
    ctx.lineTo(pos.x - rx, plinthY);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash(DASH_EMPTY);
    ctx.restore();
  }

  private invalidateSynergyHudBoundsCache(clearRect = false): void {
    if (clearRect) {
      this.hasCachedBattleSynergyHudRect = false;
    }
    this.cachedSynergyHudInBattle = false;
    this.battleSynergyHudBoundsDirty = true;
    this.lastSynergyHudLayoutSig = '';
  }

  private buildSynergyHudLayoutSignature(
    vm: UiViewModel,
    battleHudAlpha: number,
  ): string {
    const inBattle = vm.phase === 'battle' && vm.battle !== null ? 1 : 0;
    const inOutro = this.battleOutroRemainingSec > 0 || this.battleOutroView !== null ? 1 : 0;
    const entrancePhase = this.battleEntrance.isActive()
      ? this.battleEntrance.getSnapshot().phase
      : 'idle';
    const hudVisible = battleHudAlpha > 0 ? 1 : 0;
    const modalSuppressed =
      this.baseCampOpen ||
      this.codexModal?.isOpen() === true ||
      this.chronicleModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen() === true;
    const eliteOpen = !modalSuppressed && (vm.eliteTrialOffer ?? null) !== null ? 1 : 0;
    const synergyMode = this.runState?.relicSynergyMode === true ? 1 : 0;
    const relicCount = Array.isArray(vm.relics) ? vm.relics.length : 0;
    const synergies = vm.relicSynergies;
    let synergySig = '';
    if (Array.isArray(synergies) && synergies.length > 0) {
      for (let i = 0; i < synergies.length; i += 1) {
        const entry = synergies[i];
        if (entry != null) {
          synergySig += `${entry.tag}:${entry.count}:${entry.tier},`;
        }
      }
    }
    return `${this.isPreview ? 1 : 0}|${vm.phase}|${inBattle}|${inOutro}|${entrancePhase}|${hudVisible}|${modalSuppressed ? 1 : 0}|${eliteOpen}|${synergyMode}|${relicCount}|${synergySig}`;
  }

  private markSynergyHudBoundsDirtyIfLayoutChanged(
    vm: UiViewModel,
    battleHudAlpha: number,
    clearCachedOnChange = false,
  ): boolean {
    const nextSig = this.buildSynergyHudLayoutSignature(vm, battleHudAlpha);
    if (nextSig !== this.lastSynergyHudLayoutSig) {
      this.lastSynergyHudLayoutSig = nextSig;
      if (clearCachedOnChange) {
        this.hasCachedBattleSynergyHudRect = false;
      }
      this.battleSynergyHudBoundsDirty = true;
      return true;
    }
    return false;
  }

  private getCachedBattleRelicSynergyHudBounds(): StageHudRect | null {
    if (this.battleSynergyHudBoundsDirty) {
      return this.resolveBattleRelicSynergyHudBounds();
    }
    return this.hasCachedBattleSynergyHudRect ? this.scratchSynergyHudRect : null;
  }

  private resolveCachedSynergyDomEl(kind: 'hud' | 'panel'): Element | null {
    const container = this.uiContainer;
    if (container === null || typeof container.querySelector !== 'function') {
      this.cachedSynergyDomContainer = null;
      this.cachedSynergyHudEl = null;
      this.cachedRelicPanelEl = null;
      return null;
    }
    if (this.cachedSynergyDomContainer !== container) {
      this.cachedSynergyDomContainer = container;
      this.cachedSynergyHudEl = null;
      this.cachedRelicPanelEl = null;
    }
    const cached = kind === 'hud' ? this.cachedSynergyHudEl : this.cachedRelicPanelEl;
    if (
      cached !== null &&
      cached.isConnected === true &&
      (typeof container.contains !== 'function' || container.contains(cached))
    ) {
      return cached;
    }
    const queried = container.querySelector(
      kind === 'hud' ? '.nc-relic-synergy-hud' : '.nc-relic-panel',
    );
    if (kind === 'hud') {
      this.cachedSynergyHudEl = queried;
    } else {
      this.cachedRelicPanelEl = queried;
    }
    return queried;
  }

  private resolveBattleRelicSynergyHudBounds(): StageHudRect | null {
    this.battleSynergyHudBoundsDirty = false;
    if (typeof this.uiContainer?.querySelector !== 'function') {
      this.hasCachedBattleSynergyHudRect = false;
      return null;
    }
    let canvasRect: DOMRect | undefined;
    const hudEl = this.resolveCachedSynergyDomEl('hud');
    if (hudEl !== null && hudEl.getAttribute('data-relic-synergy-hud') === 'active') {
      const hudRect =
        typeof hudEl.getBoundingClientRect === 'function'
          ? hudEl.getBoundingClientRect()
          : undefined;
      if (hudRect !== undefined && hudRect.width > 4 && hudRect.height > 4) {
        canvasRect =
          typeof this.game?.canvas?.getBoundingClientRect === 'function'
            ? this.game.canvas.getBoundingClientRect()
            : undefined;
        if (canvasRect !== undefined && canvasRect.width > 0 && canvasRect.height > 0) {
          const scaleX = VIEWPORT.width / canvasRect.width;
          const scaleY = VIEWPORT.height / canvasRect.height;
          const x = (hudRect.left - canvasRect.left) * scaleX;
          const y = (hudRect.top - canvasRect.top) * scaleY;
          const width = hudRect.width * scaleX;
          const height = hudRect.height * scaleY;
          if (
            Number.isFinite(x) &&
            Number.isFinite(y) &&
            Number.isFinite(width) &&
            Number.isFinite(height) &&
            width > 4 &&
            height > 4
          ) {
            this.scratchSynergyHudRect.x = x;
            this.scratchSynergyHudRect.y = y;
            this.scratchSynergyHudRect.width = width;
            this.scratchSynergyHudRect.height = height;
            this.hasCachedBattleSynergyHudRect = true;
            return this.scratchSynergyHudRect;
          }
        }
      }
    }

    const panelEl = this.resolveCachedSynergyDomEl('panel');
    if (panelEl === null || (panelEl as { readonly hidden?: boolean }).hidden === true) {
      this.hasCachedBattleSynergyHudRect = false;
      return null;
    }
    const panelRect =
      typeof panelEl.getBoundingClientRect === 'function'
        ? panelEl.getBoundingClientRect()
        : undefined;
    if (panelRect === undefined || panelRect.width <= 4 || panelRect.height <= 4) {
      this.hasCachedBattleSynergyHudRect = false;
      return null;
    }
    if (canvasRect === undefined) {
      canvasRect =
        typeof this.game?.canvas?.getBoundingClientRect === 'function'
          ? this.game.canvas.getBoundingClientRect()
          : undefined;
    }
    if (canvasRect === undefined || canvasRect.width <= 0 || canvasRect.height <= 0) {
      this.hasCachedBattleSynergyHudRect = false;
      return null;
    }
    const scaleX = VIEWPORT.width / canvasRect.width;
    const scaleY = VIEWPORT.height / canvasRect.height;
    const x = (panelRect.left - canvasRect.left) * scaleX;
    const y = (panelRect.top - canvasRect.top) * scaleY;
    const width = panelRect.width * scaleX;
    const height = panelRect.height * scaleY;
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 4 ||
      height <= 4 ||
      y < 400 ||
      y >= VIEWPORT.height - 148
    ) {
      this.hasCachedBattleSynergyHudRect = false;
      return null;
    }
    this.scratchSynergyHudRect.x = x;
    this.scratchSynergyHudRect.y = y;
    this.scratchSynergyHudRect.width = width;
    this.scratchSynergyHudRect.height = height;
    this.hasCachedBattleSynergyHudRect = true;
    return this.scratchSynergyHudRect;
  }

  private drawBackSnipePill(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnit,
    backSnipeKeys?: readonly string[],
    synergyHudRect?: StageHudRect | null,
  ): void {
    const { pos, size } = entry;
    // Compact `[J] 越排满伤` (or `[K]`/`[L]`/`[J]/[K]`) pill raised cleanly above back-row sprite crown/halo & rendered post-world-VFX (font >= 12px)
    const label =
      backSnipeKeys === undefined ||
      backSnipeKeys.length === 0 ||
      (backSnipeKeys.length === 1 && backSnipeKeys[0] === 'J')
        ? '[J] 越排满伤'
        : `${formatBackSnipeKeyPrefix(backSnipeKeys)} 越排满伤`;

    ctx.save();
    ctx.font = FONT_MONO_12_BOLD;
    const pillW = this.measureFontCeilWidth(ctx, FONT_MONO_12_BOLD, label) + 14;
    const pillH = 20;
    const minPillX = Math.max(VIEWPORT.safePadding, BATTLE_STAGE_SLOTS.foeFront.x + 80);
    const maxPillX = VIEWPORT.width - VIEWPORT.safePadding - pillW;
    let pillX = clamp(Math.round(pos.x - pillW * 0.5), minPillX, maxPillX);
    const minPillY = Math.max(
      VIEWPORT.safePadding,
      Math.round(BATTLE_FIXED_ANCHORS.turnOrderRail.y + 24),
    );
    const maxPillY = VIEWPORT.height - VIEWPORT.safePadding - pillH;
    let pillY = clamp(Math.round(pos.y - size * 0.5 - pillH - 10), minPillY, maxPillY);
    if (
      synergyHudRect !== undefined &&
      synergyHudRect !== null &&
      pillX + pillW > synergyHudRect.x - 4 &&
      pillX < synergyHudRect.x + synergyHudRect.width + 4 &&
      pillY + pillH > synergyHudRect.y - 4 &&
      pillY < synergyHudRect.y + synergyHudRect.height + 4
    ) {
      const shiftedX = Math.round(synergyHudRect.x - pillW - 6);
      if (shiftedX >= minPillX) {
        pillX = shiftedX;
      } else {
        pillY = clamp(Math.round(synergyHudRect.y + synergyHudRect.height + 6), minPillY, maxPillY);
      }
    }

    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
    ctx.fillStyle = 'rgba(11, 15, 26, 0.94)';
    ctx.fill();
    ctx.strokeStyle = PALETTE.jadeBright;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.fillStyle = PALETTE.allyTeal;
    ctx.fillRect(pillX + 1, pillY + 1, 3, pillH - 2);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(
      ctx,
      label,
      pillX + pillW * 0.5 + 1,
      pillY + pillH * 0.5 + 0.5,
      PALETTE.jadeBright,
      2.2,
    );
    ctx.restore();
  }

  private resolveIntentVisual(intent: EnemyIntentView, isEnraged: boolean): IntentVisual {
    let entry = INTENT_VISUAL_CACHE.get(intent);
    const cached = isEnraged ? entry?.enraged : entry?.normal;
    if (cached !== undefined) {
      return cached;
    }

    const kind =
      intent.kind ??
      (intent.estimatedDamage <= 0
        ? 'debuff'
        : intent.targetRow === 'all'
          ? 'sweep'
          : intent.targetRow === 'back'
            ? 'snipe'
            : 'attack');
    const estDmg = safeInt(intent.estimatedDamage, 0);

    let visual: IntentVisual;
    switch (kind) {
      case 'heal': {
        const core = intent.skillName ? `回复 · ${intent.skillName} · 无直伤` : intent.label;
        visual = {
          fill: withAlpha(PALETTE.jadeBright, 0.14),
          border: PALETTE.jadeBright,
          textColor: PALETTE.jadeBright,
          plateText: `+ ${core}`,
          miniText: intent.shortLabel ?? `+ 回复`,
        };
        break;
      }
      case 'shield': {
        const core = intent.skillName ? `叠盾 · ${intent.skillName} · 无直伤` : intent.label;
        visual = {
          fill: withAlpha(PALETTE.allyTeal, 0.14),
          border: PALETTE.allyTeal,
          textColor: PALETTE.jadeBright,
          plateText: `■ ${core}`,
          miniText: intent.shortLabel ?? `■ 叠盾`,
        };
        break;
      }
      case 'debuff': {
        const core = intent.skillName ? `削弱 · ${intent.skillName} · 无直伤` : intent.label;
        visual = {
          fill: withAlpha(PALETTE.weaknessViolet, 0.16),
          border: PALETTE.weaknessViolet,
          textColor: PALETTE.weaknessViolet,
          plateText: `◆ ${core}`,
          miniText: intent.shortLabel ?? `◆ 削弱`,
        };
        break;
      }
      case 'snipe':
        visual = {
          fill: isEnraged ? withAlpha(PALETTE.dangerCoral, 0.22) : withAlpha(PALETTE.foeOchre, 0.2),
          border: isEnraged ? PALETTE.dangerCoral : PALETTE.foeOchre,
          textColor: PALETTE.amberBright,
          plateText: `▲ ${intent.label || `袭后排 · 预计 ${estDmg} 伤`}`,
          miniText: intent.shortLabel ?? `▲ 袭后 ${estDmg}伤`,
        };
        break;
      case 'sweep':
        visual = {
          fill: withAlpha(PALETTE.dangerCoral, 0.18),
          border: PALETTE.dangerCoral,
          textColor: PALETTE.amberBright,
          plateText: `▲ ${intent.label || `群攻 · 预计 ${estDmg} 伤 (后排60%)`}`,
          miniText: intent.shortLabel ?? `▲ 群攻 ${estDmg}伤`,
        };
        break;
      case 'attack':
      default:
        visual = {
          fill: isEnraged ? withAlpha(PALETTE.dangerCoral, 0.16) : withAlpha(PALETTE.inkDeep, 0.72),
          border: isEnraged ? PALETTE.dangerCoral : PALETTE.borderStrong,
          textColor: isEnraged ? PALETTE.amberBright : PALETTE.textSecondary,
          plateText: `▶ ${intent.label || `前锋 · 预计 ${estDmg} 伤`}`,
          miniText: intent.shortLabel ?? `▶ 前锋 ${estDmg}伤`,
        };
        break;
    }

    if (entry === undefined) {
      entry = isEnraged ? { enraged: visual } : { normal: visual };
      INTENT_VISUAL_CACHE.set(intent, entry);
    } else if (isEnraged) {
      entry.enraged = visual;
    } else {
      entry.normal = visual;
    }
    return visual;
  }

  private drawBattleUnitWithPedestal(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnit,
    entrance: BattleEntranceSnapshot | null = null,
  ): void {
    const { unit, pos, size, isFront } = entry;
    const plinthY = pos.y + size * 0.37;

    if (unit.side === 'ally') {
      drawOctagonalPlinth(ctx, pos.x, plinthY, size * 0.56, size * 0.19, isFront);
    } else {
      drawDiamondPlinth(
        ctx,
        pos.x,
        plinthY,
        size * 0.62,
        size * 0.21,
        isFront,
        unit.isBoss,
      );
    }

    const tf = this.vfx.getUnitTransformInto(unit.instanceId, SCRATCH_UNIT_VFX_TRANSFORM);
    const isBoundDissolved =
      this.boundOutroUnitIds.has(unit.instanceId) && this.boundOutroConvergeRemainingSec <= 0;
    // Keep freshly bound targets visible during Phase 1 converge, then dissolved through the rest of pact-success outro (zero ghost pop-back)
    if (isBoundDissolved && !tf.isFainting && tf.alpha >= 0.99) {
      return;
    }
    const useFaintedPose = !tf.isFainting && unit.hp <= 0;
    const entranceOffsetX =
      entrance !== null
        ? unit.side === 'ally'
          ? isFront
            ? entrance.allySlideX
            : entrance.allyBackSlideX
          : isFront
            ? entrance.foeSlideX
            : entrance.foeBackSlideX
        : 0;
    const entranceAlpha = entrance !== null ? entrance.unitAlpha : 1;
    const renderOffsetX = tf.offsetX + entranceOffsetX;
    const renderOffsetY = useFaintedPose ? FAINTED_RESTING_POSE.offsetY : tf.offsetY;
    const renderScaleX = useFaintedPose ? FAINTED_RESTING_POSE.scaleX : tf.scaleX;
    const renderScaleY = useFaintedPose ? FAINTED_RESTING_POSE.scaleY : tf.scaleY;
    const renderAlpha = (useFaintedPose ? FAINTED_RESTING_POSE.alpha : tf.alpha) * entranceAlpha;
    if (renderAlpha <= 0.01) {
      return;
    }
    const animTimeSec = this.getAnimTimeSec();
    const drawStatusAuras =
      unit.hp > 0 &&
      entrance === null &&
      renderAlpha > 0.05 &&
      !isBoundDissolved &&
      hasVisibleStatusAura(unit);

    if (drawStatusAuras) {
      SCRATCH_STATUS_AURA_UNDERLAY.x = pos.x + renderOffsetX;
      SCRATCH_STATUS_AURA_UNDERLAY.y = pos.y + renderOffsetY;
      SCRATCH_STATUS_AURA_UNDERLAY.plinthX = pos.x + entranceOffsetX;
      SCRATCH_STATUS_AURA_UNDERLAY.plinthY = plinthY;
      SCRATCH_STATUS_AURA_UNDERLAY.size = size;
      SCRATCH_STATUS_AURA_UNDERLAY.isFront = isFront;
      SCRATCH_STATUS_AURA_UNDERLAY.shield = unit.shield;
      SCRATCH_STATUS_AURA_UNDERLAY.maxHp = unit.maxHp;
      SCRATCH_STATUS_AURA_UNDERLAY.weakness = unit.weakness;
      SCRATCH_STATUS_AURA_UNDERLAY.statuses = unit.statuses;
      SCRATCH_STATUS_AURA_UNDERLAY.clanTelemetry = unit.clanTelemetry;
      SCRATCH_STATUS_AURA_UNDERLAY.animTimeSec = animTimeSec;
      SCRATCH_STATUS_AURA_UNDERLAY.reducedMotion = this.reducedMotion;
      SCRATCH_STATUS_AURA_UNDERLAY.reducedStimulus = this.reducedStimulus;
      ctx.save();
      try {
        ctx.globalAlpha *= renderAlpha;
        drawUnitStatusAuras(ctx, SCRATCH_STATUS_AURA_UNDERLAY);
      } finally {
        SCRATCH_STATUS_AURA_UNDERLAY.statuses = undefined;
        SCRATCH_STATUS_AURA_UNDERLAY.clanTelemetry = undefined;
        ctx.restore();
      }
    }

    ctx.save();
    ctx.globalAlpha *= renderAlpha;
    ctx.translate(pos.x + renderOffsetX, pos.y + renderOffsetY);
    ctx.scale(renderScaleX, renderScaleY);

    drawCreatureScratch(
      ctx,
      unit.speciesId,
      unit.clan,
      unit.element,
      getCachedAffixIds(unit.affixes),
      unit.isBoss,
      unit.side === 'ally' ? 'right' : 'left',
      tf.hitFlash,
      0,
      0,
      size,
      animTimeSec,
    );
    ctx.restore();

    if (drawStatusAuras) {
      SCRATCH_STATUS_AURA_OVERLAY.x = pos.x + renderOffsetX;
      SCRATCH_STATUS_AURA_OVERLAY.y = pos.y + renderOffsetY;
      SCRATCH_STATUS_AURA_OVERLAY.plinthX = pos.x + entranceOffsetX;
      SCRATCH_STATUS_AURA_OVERLAY.plinthY = plinthY;
      SCRATCH_STATUS_AURA_OVERLAY.size = size;
      SCRATCH_STATUS_AURA_OVERLAY.isFront = isFront;
      SCRATCH_STATUS_AURA_OVERLAY.shield = unit.shield;
      SCRATCH_STATUS_AURA_OVERLAY.maxHp = unit.maxHp;
      SCRATCH_STATUS_AURA_OVERLAY.weakness = unit.weakness;
      SCRATCH_STATUS_AURA_OVERLAY.statuses = unit.statuses;
      SCRATCH_STATUS_AURA_OVERLAY.clanTelemetry = unit.clanTelemetry;
      SCRATCH_STATUS_AURA_OVERLAY.animTimeSec = animTimeSec;
      SCRATCH_STATUS_AURA_OVERLAY.reducedMotion = this.reducedMotion;
      SCRATCH_STATUS_AURA_OVERLAY.reducedStimulus = this.reducedStimulus;
      ctx.save();
      try {
        ctx.globalAlpha *= renderAlpha;
        drawUnitStatusAuras(ctx, SCRATCH_STATUS_AURA_OVERLAY);
      } finally {
        SCRATCH_STATUS_AURA_OVERLAY.statuses = undefined;
        SCRATCH_STATUS_AURA_OVERLAY.clanTelemetry = undefined;
        ctx.restore();
      }
    }
  }

  private resolveBackAllyPartySlotIndex(entry: PositionedBattleUnit): number {
    const party = this.currentVm.party;
    const targetId = entry.unit.instanceId;
    for (let i = 0; i < party.length; i += 1) {
      if (party[i]?.instanceId === targetId) {
        return i;
      }
    }
    return entry.slotIndex;
  }

  private drawBackAllyKeyBadge(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnit,
    slideX = 0,
    alpha = 1,
    isHovered = false,
  ): void {
    const safeAlpha = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
    if (entry.isFront || safeAlpha <= 0.01) {
      return;
    }
    const { pos, size } = entry;
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(size) || size <= 0) {
      return;
    }
    const partyIdx = this.resolveBackAllyPartySlotIndex(entry);
    const isFainted = safeInt(entry.unit.hp, 0) <= 0;
    const label = isFainted ? ALLY_FAINT_KEY_LABELS[partyIdx] : ALLY_KEY_LABELS[partyIdx];
    if (label === undefined) {
      return;
    }

    const plinthY = pos.y + size * 0.37;
    const pedestalRy = size * 0.19;
    const safeSlideX = Number.isFinite(slideX) ? slideX : 0;
    const hoveredLiving = isHovered && !isFainted;

    ctx.save();
    ctx.globalAlpha *= safeAlpha;
    ctx.font = FONT_MONO_12;
    const textW = this.measureMono12CeilWidth(ctx, label);
    const rawBadgeW = Math.max(28, textW + ALLY_KEY_BADGE_PAD_X);
    const badgeW = rawBadgeW % 2 === 0 ? rawBadgeW : rawBadgeW + 1;
    const badgeH = ALLY_KEY_BADGE_HEIGHT;
    const baseBadgeX = clamp(
      Math.round(pos.x - badgeW * 0.5),
      VIEWPORT.safePadding,
      VIEWPORT.width - VIEWPORT.safePadding - badgeW,
    );
    const badgeX = baseBadgeX + safeSlideX;
    const badgeY = clamp(
      Math.round(plinthY + pedestalRy + 5),
      VIEWPORT.safePadding,
      ALLY_KEY_BADGE_MAX_BOTTOM_Y - badgeH,
    );

    traceRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 3);
    ctx.fillStyle = ALLY_KEY_BADGE_FILL;
    ctx.fill();
    ctx.strokeStyle = isFainted
      ? PALETTE.borderStrong
      : hoveredLiving
        ? PALETTE.amberBright
        : PALETTE.amberPrimary;
    ctx.lineWidth = hoveredLiving ? 1.8 : 1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(
      ctx,
      label,
      badgeX + badgeW * 0.5,
      badgeY + badgeH * 0.5 + 0.5,
      isFainted ? PALETTE.textMuted : PALETTE.amberBright,
      2,
    );
    ctx.restore();
  }

  private drawUnitClanTelemetryRibbon(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnit,
  ): void {
    const t = entry.unit.clanTelemetry;
    if (t === undefined) {
      return;
    }

    const cues = SCRATCH_CLAN_RIBBON_CUES;
    cues.text0 = '';
    cues.color0 = '';
    cues.text1 = '';
    cues.color1 = '';
    cues.shownCount = 0;
    cues.totalCues = 0;

    // Priority order: active offense threat (Ember ATK boost) -> active corrode EOT -> active seal slow -> echo -> passive seal
    if (t.emberStacks > 0 || t.emberBonusPct > 0) {
      const label =
        t.emberStacks > 0
          ? t.emberBonusPct > 0
            ? `烬×${t.emberStacks}·攻+${t.emberBonusPct}%`
            : `烬×${t.emberStacks}`
          : `燃势·攻+${t.emberBonusPct}%`;
      pushClanRibbonCue(cues, label, PALETTE.clanEmber);
    }
    if (t.corrodeStacks > 0) {
      const shredTag = t.corrodeDefShred > 0 ? `·破甲-${t.corrodeDefShred}` : '';
      pushClanRibbonCue(
        cues,
        `蚀×${t.corrodeStacks}${shredTag}·末-${t.corrodeEotDamage}`,
        PALETTE.clanCorrode,
      );
    }
    if (t.sealStacks > 0 && t.sealSlow > 0) {
      pushClanRibbonCue(cues, `印×${t.sealStacks}·缓-${t.sealSlow}`, PALETTE.amberBright);
    }
    if (t.pendingEcho > 0) {
      pushClanRibbonCue(cues, `◎余响 ${t.pendingEcho}`, PALETTE.clanEcho);
    } else if (t.echoStacks > 0) {
      pushClanRibbonCue(cues, `鸣×${t.echoStacks}·引爆`, PALETTE.clanEcho);
    }
    if (t.sealStacks > 0 && t.sealSlow === 0) {
      pushClanRibbonCue(cues, `印×${t.sealStacks}(3层缓)`, PALETTE.clanSeal);
    }
    const shownCount = cues.shownCount;
    if (shownCount === 0) {
      return;
    }
    const text0 = cues.text0;
    const color0 = cues.color0;
    const text1 = cues.text1;
    const color1 = cues.color1;
    const totalCues = cues.totalCues;

    // Place foe front-row ribbon directly beneath foePrimaryPlate (y=199..219, wide-open sky)
    // and ally front-row ribbon in a single horizontal row cleanly above .nc-binding-bar (y=396..416).
    const isFoe = entry.unit.side === 'foe';
    const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
    const centerX = isFoe ? plate.cx : entry.pos.x;
    const pillY = isFoe
      ? plate.y + plate.height + 5
      : Math.round(entry.pos.y + entry.size * 0.37 + entry.size * 0.25 + 5);
    const maxRowW = isFoe ? plate.width : 310;
    const pillH = 20;
    const gap = 5;
    const overflowCount = Math.max(0, totalCues - shownCount);
    const overflowW = overflowCount > 0 ? 30 : 0;
    const availableW = maxRowW - (overflowCount > 0 ? overflowW + gap : 0);

    ctx.save();
    ctx.font = FONT_MONO_12;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const rawW0 = this.measureMono12CeilWidth(ctx, text0) + 16;
    const rawW1 = shownCount === 2 ? this.measureMono12CeilWidth(ctx, text1) + 16 : 0;
    const maxSingleW = shownCount === 2 ? Math.floor((availableW - gap) * 0.56) : availableW;
    let w0 = Math.min(maxSingleW, Math.max(76, rawW0));
    let w1 = shownCount === 2 ? Math.min(availableW - gap - w0, Math.max(70, rawW1)) : 0;
    if (shownCount === 2 && w0 + gap + w1 > availableW) {
      const scale = (availableW - gap) / (w0 + w1);
      w0 = Math.floor(w0 * scale);
      w1 = availableW - gap - w0;
    }

    const totalW =
      (shownCount === 2 ? w0 + gap + w1 : w0) + (overflowCount > 0 ? gap + overflowW : 0);
    const startX = Math.round(centerX - totalW * 0.5);

    drawCuePill(ctx, startX, pillY, w0, pillH, text0, color0);
    let cursorX = startX + w0;
    if (shownCount === 2 && w1 >= 48) {
      cursorX += gap;
      drawCuePill(ctx, cursorX, pillY, w1, pillH, text1, color1);
      cursorX += w1;
    }
    if (overflowCount > 0) {
      cursorX += gap;
      traceRoundedRect(ctx, cursorX, pillY, overflowW, pillH, 3);
      ctx.fillStyle = 'rgba(11, 15, 26, 0.92)';
      ctx.fill();
      ctx.strokeStyle = PALETTE.borderStrong;
      ctx.lineWidth = 1.1;
      ctx.stroke();
      drawHaloText(
        ctx,
        `+${overflowCount}`,
        cursorX + overflowW * 0.5,
        pillY + pillH * 0.5 + 0.5,
        PALETTE.textPrimary,
        2,
        overflowW - 4,
      );
    }
    ctx.restore();
  }

  private releaseCachedTextMetricsForCtx(ctx: CanvasRenderingContext2D): void {
    if (this.backFoeMiniLayoutCtx === ctx) {
      this.backFoeMiniLayoutCache.clear();
      this.backFoeMiniLayoutCtx = null;
    }
    if (this.mono12WidthCtx === ctx) {
      this.mono12WidthCache.clear();
      this.mono12WidthCtx = null;
    }
    if (this.stageTextWidthCtx === ctx) {
      this.stageTextWidthCache.clear();
      this.stageTextWidthCount = 0;
      this.stageTextWidthCtx = null;
    }
  }

  private releaseGpuWarmupCanvas(): void {
    if (this.gpuWarmupCanvas === null) {
      this.gpuWarmupReleaseFrames = 0;
      return;
    }
    const warmCtx =
      typeof this.gpuWarmupCanvas.getContext === 'function'
        ? this.gpuWarmupCanvas.getContext('2d')
        : null;
    if (warmCtx !== null) {
      this.releaseCachedTextMetricsForCtx(warmCtx);
    }
    this.gpuWarmupCanvas.width = 0;
    this.gpuWarmupCanvas.height = 0;
    this.gpuWarmupCanvas = null;
    this.gpuWarmupReleaseFrames = 0;
  }

  private releaseSettlementBackdropCanvas(): void {
    if (this.settlementBackdropCanvas != null) {
      this.settlementBackdropCanvas.width = 0;
      this.settlementBackdropCanvas.height = 0;
      this.settlementBackdropCanvas = null;
    }
    this.settlementBackdropKey = '';
  }

  private clearTransientFloorAndBattleRefs(): void {
    lastResolvedBattleRef = null;
    lastResolvedBattleUnits = null;
    lastBackRowSnipeSkillsRef = null;
    lastBackRowSnipeKeysResult = EMPTY_STRING_ARRAY;
    this.cachedFallbackTurnOrderBattle = null;
    this.cachedFallbackTurnOrder = [];
    this.cachedEncounterSpritesVm = null;
    this.cachedEncounterSpritesRunState = null;
    this.cachedEncounterSpritesPlayerX = Number.NaN;
    this.cachedEncounterSpritesPlayerY = Number.NaN;
    this.cachedEncounterSprites = EMPTY_STAGE_ENCOUNTER_SPRITES;
    this.cachedRoamerScoutVm = null;
    this.cachedRoamerScoutRunState = null;
    this.cachedRoamerScoutPlayerX = Number.NaN;
    this.cachedRoamerScoutPlayerY = Number.NaN;
    this.cachedRoamerScoutModalOpen = false;
    this.cachedRoamerScout = null;
    this.lastDungeonSource = null;
    this.lastFloorThemeSource = undefined;
    this.lastSecretRoomsSource = undefined;
    SCRATCH_EXPLORE_CLICK_PARAMS.dungeon = null;
    SCRATCH_EXPLORE_HOVER_PARAMS.dungeon = null;
    SCRATCH_EXPLORE_HOVER_PARAMS.corrodeTide = null;
    this.clearExploreAutoWalkPath(false);
    this.clearExploreHoverPreview(false);
  }

  private measureMono12CeilWidth(ctx: CanvasRenderingContext2D, text: string): number {
    return this.measureFontCeilWidth(ctx, FONT_MONO_12, text);
  }

  private measureFontCeilWidth(
    ctx: CanvasRenderingContext2D,
    font: string,
    text: string,
  ): number {
    if (this.stageTextWidthCtx !== ctx) {
      this.stageTextWidthCache.clear();
      this.stageTextWidthCount = 0;
      this.stageTextWidthCtx = ctx;
    }
    let byText = this.stageTextWidthCache.get(font);
    if (byText !== undefined) {
      const cached = byText.get(text);
      if (cached !== undefined) {
        return cached;
      }
    }
    if (ctx.font !== font) {
      ctx.font = font;
    }
    const rawWidth =
      typeof ctx.measureText === 'function' ? ctx.measureText(text).width : text.length * 10;
    const width = Math.ceil(Number.isFinite(rawWidth) ? rawWidth : text.length * 10);
    if (this.stageTextWidthCount >= MAX_STAGE_TEXT_WIDTH_CACHE) {
      this.stageTextWidthCache.clear();
      this.stageTextWidthCount = 0;
      byText = undefined;
    }
    if (byText === undefined) {
      byText = new Map<string, number>();
      this.stageTextWidthCache.set(font, byText);
    }
    byText.set(text, width);
    this.stageTextWidthCount += 1;
    return width;
  }

  private drawBackFoeMiniPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    pos: Point2D,
    intent: EnemyIntentView | null,
    isSelectedTarget: boolean,
    isFrontCleared = false,
    backSnipe: boolean | readonly string[] = false,
    hostility: number | null = null,
    isWarmup = false,
  ): void {
    const safeHp = safeInt(foe.hp, 0);
    const safeMaxHp = safeInt(foe.maxHp, 1);
    const safeShield = safeInt(foe.shield, 0);
    const safeWeak = safeInt(foe.weakness, 0);
    const safeHostility =
      isSelectedTarget && hostility !== null && Number.isFinite(hostility)
        ? safeInt(hostility, 0)
        : null;
    const pillY = Math.round(pos.y + BATTLE_BACK_SPRITE_SIZE * 0.5 + 8);

    ctx.save();
    try {
      ctx.font = FONT_MONO_12;

      if (safeHp <= 0) {
      let deadLabel: string;
      let pillW: number;
      let pillX: number;
      if (isWarmup) {
        deadLabel = `${foe.name} · 已退场`;
        pillW = Math.min(176, this.measureMono12CeilWidth(ctx, deadLabel) + 18);
        pillX = clamp(
          Math.round(pos.x - pillW * 0.5),
          BATTLE_STAGE_SLOTS.foeFront.x + 80,
          VIEWPORT.width - VIEWPORT.safePadding - pillW,
        );
      } else {
        let deadEntry = this.backFoeDeadPlateCache.get(foe);
        if (
          deadEntry === undefined ||
          deadEntry.ctx !== ctx ||
          deadEntry.name !== foe.name ||
          deadEntry.posX !== pos.x
        ) {
          deadLabel = `${foe.name} · 已退场`;
          pillW = Math.min(176, this.measureMono12CeilWidth(ctx, deadLabel) + 18);
          pillX = clamp(
            Math.round(pos.x - pillW * 0.5),
            BATTLE_STAGE_SLOTS.foeFront.x + 80,
            VIEWPORT.width - VIEWPORT.safePadding - pillW,
          );
          if (deadEntry === undefined) {
            deadEntry = { ctx, name: foe.name, posX: pos.x, deadLabel, pillW, pillX };
            this.backFoeDeadPlateCache.set(foe, deadEntry);
          } else {
            deadEntry.ctx = ctx;
            deadEntry.name = foe.name;
            deadEntry.posX = pos.x;
            deadEntry.deadLabel = deadLabel;
            deadEntry.pillW = pillW;
            deadEntry.pillX = pillX;
          }
        } else {
          deadLabel = deadEntry.deadLabel;
          pillW = deadEntry.pillW;
          pillX = deadEntry.pillX;
        }
      }
      const pillH = 22;
      traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
      ctx.fillStyle = 'rgba(11, 15, 26, 0.78)';
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.92);
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawHaloText(
        ctx,
        deadLabel,
        pillX + pillW * 0.5,
        pillY + pillH * 0.5 + 0.5,
        PALETTE.textMuted,
        2,
        pillW - 10,
      );
      return;
    }

    const intentVisual = intent !== null ? this.resolveIntentVisual(intent, false) : null;
    const tokenGap = 8;
    if (!isWarmup && this.backFoeMiniLayoutCtx !== ctx) {
      this.backFoeMiniLayoutCache.clear();
      this.backFoeMiniLayoutCtx = ctx;
    }

    let layout: BackFoeMiniLayout | undefined;
    let pillX = 0;
    const fast = isWarmup ? undefined : this.backFoeMiniFastCache.get(foe);
    if (
      fast !== undefined &&
      fast.ctx === ctx &&
      fast.intent === intent &&
      fast.isSelectedTarget === isSelectedTarget &&
      fast.isFrontCleared === isFrontCleared &&
      fast.backSnipe === backSnipe &&
      fast.posX === pos.x &&
      fast.posY === pos.y &&
      fast.hp === safeHp &&
      fast.maxHp === safeMaxHp &&
      fast.shield === safeShield &&
      fast.weakness === safeWeak &&
      fast.hostility === safeHostility &&
      fast.name === foe.name &&
      fast.element === foe.element &&
      fast.row === foe.row &&
      fast.statuses === foe.statuses &&
      fast.bondStatusBadge === foe.bondStatusBadge
    ) {
      layout = fast.layout;
      pillX = fast.pillX;
    } else {
      let statusSig = '';
      const statuses = foe.statuses;
      if (statuses !== undefined && statuses.length > 0) {
        for (let i = 0; i < statuses.length; i += 1) {
          const st = statuses[i];
          if (!st) continue;
          statusSig += `${st.id}:${st.shortLabel}:${st.stacks}:${st.tone};`;
        }
      }
      const bondBadge = foe.bondStatusBadge;
      const bondSig = bondBadge ? `${bondBadge.label}:${bondBadge.met ? 1 : 0}` : '';
      const backSnipeKeyList = Array.isArray(backSnipe)
        ? backSnipe
        : backSnipe
          ? DEFAULT_SINGLE_SNIPE_KEYS
          : EMPTY_STRING_ARRAY;
      const isBackSnipeActive = backSnipeKeyList.length > 0;
      const isPrimaryOnlyBackSnipe =
        backSnipeKeyList.length === 1 && backSnipeKeyList[0] === 'J';
      const backSnipeKeyPrefix = isBackSnipeActive
        ? isPrimaryOnlyBackSnipe
          ? '[J]'
          : formatBackSnipeKeyPrefix(backSnipeKeyList)
        : '';
      const snipeSig = isBackSnipeActive ? (isPrimaryOnlyBackSnipe ? 'J' : backSnipeKeyPrefix) : '0';
      const intentMiniText = intentVisual !== null ? intentVisual.miniText : '';
      const hostSig = isSelectedTarget && safeHostility !== null ? String(safeHostility) : '';
      const safeElementSig = typeof foe.element === 'string' ? foe.element : '';
      const layoutKey = `${isSelectedTarget ? 1 : 0}|${isFrontCleared ? 1 : 0}|${snipeSig}|${foe.name}|${safeElementSig}|${foe.row}|${safeHp}/${safeMaxHp}+${safeShield}|${intentMiniText}|${safeWeak}|${hostSig}|${bondSig}|${statusSig}`;

      layout = isWarmup ? undefined : this.backFoeMiniLayoutCache.get(layoutKey);
      if (layout === undefined) {
        const shieldSuffix = safeShield > 0 ? `+${safeShield}` : '';
        const fullRowTag =
          foe.row === 'back'
            ? isFrontCleared
              ? '后100%'
              : isBackSnipeActive
                ? isPrimaryOnlyBackSnipe
                  ? '后60%·越排满'
                  : `后60%·${backSnipeKeyPrefix} 越排满伤`
                : '后60%'
            : '前锋';
        let headerText = `${isSelectedTarget ? '◎ ' : ''}${foe.name} ${fullRowTag} ${safeHp}/${safeMaxHp}${shieldSuffix}`;
        let headerW = this.measureMono12CeilWidth(ctx, headerText);
        const BACK_FOE_HEADER_COMPACT_MAX_W = 184;
        if (headerW > BACK_FOE_HEADER_COMPACT_MAX_W && foe.row === 'back' && !isFrontCleared) {
          if (isBackSnipeActive) {
            if (isPrimaryOnlyBackSnipe) {
              headerText = `${isSelectedTarget ? '◎ ' : ''}${foe.name} 后·越满 ${safeHp}/${safeMaxHp}${shieldSuffix}`;
              headerW = this.measureMono12CeilWidth(ctx, headerText);
            } else {
              headerText = `${isSelectedTarget ? '◎ ' : ''}${foe.name} ${backSnipeKeyPrefix} 越排满 ${safeHp}/${safeMaxHp}${shieldSuffix}`;
              headerW = this.measureMono12CeilWidth(ctx, headerText);
              if (headerW > BACK_FOE_HEADER_COMPACT_MAX_W) {
                headerText = `${isSelectedTarget ? '◎ ' : ''}${foe.name} ${backSnipeKeyPrefix}越满 ${safeHp}/${safeMaxHp}${shieldSuffix}`;
                headerW = this.measureMono12CeilWidth(ctx, headerText);
              }
              if (headerW > BACK_FOE_HEADER_COMPACT_MAX_W) {
                headerText = `${isSelectedTarget ? '◎ ' : ''}${foe.name} 后·越满 ${safeHp}/${safeMaxHp}${shieldSuffix}`;
                headerW = this.measureMono12CeilWidth(ctx, headerText);
              }
            }
          } else {
            headerText = `${isSelectedTarget ? '◎ ' : ''}${foe.name} 后 ${safeHp}/${safeMaxHp}${shieldSuffix}`;
            headerW = this.measureMono12CeilWidth(ctx, headerText);
          }
        }
        const baseTokens = buildBackFoeMiniTokens(foe);
        const showWeakTelemetry = isSelectedTarget || safeWeak > 0;
        const showHostTelemetry = isSelectedTarget && safeHostility !== null;
        let rawTokens: readonly BackFoeMiniToken[];
        if (showWeakTelemetry || showHostTelemetry) {
          const built: BackFoeMiniToken[] = [];
          const hasBondWeakToken =
            !isSelectedTarget &&
            bondBadge !== undefined &&
            bondBadge.label.trim().startsWith('弱');
          if (showWeakTelemetry && !hasBondWeakToken) {
            built.push({ text: `虚弱 ${safeWeak}/5`, color: PALETTE.weaknessViolet });
          }
          if (showHostTelemetry) {
            built.push({ text: `敌意 ${safeHostility}`, color: PALETTE.foeOchre });
          }
          const redundantWeakText = safeWeak > 0 ? `弱${safeWeak}` : '';
          for (let i = 0; i < baseTokens.length; i += 1) {
            const tok = baseTokens[i];
            if (!tok) continue;
            if (showWeakTelemetry && !hasBondWeakToken && tok.text === redundantWeakText) {
              continue;
            }
            built.push(tok);
          }
          rawTokens = built;
        } else {
          rawTokens = baseTokens;
        }
        const rawWidths: number[] = [];
        let rawTotalW = 0;
        for (let i = 0; i < rawTokens.length; i += 1) {
          const tok = rawTokens[i];
          const w = tok ? this.measureMono12CeilWidth(ctx, tok.text) : 0;
          rawWidths.push(w);
          rawTotalW += w;
        }
        if (rawTokens.length > 1) {
          rawTotalW += tokenGap * (rawTokens.length - 1);
        }

        const hasIntent = intentVisual !== null;
        const intentW =
          intentVisual !== null
            ? this.measureMono12CeilWidth(ctx, intentVisual.miniText)
            : 0;
        const hasSecondaryRow = hasIntent || rawTokens.length > 0;
        const pillW = clamp(
          Math.max(
            hasSecondaryRow ? headerW + 14 : headerW + 25,
            hasIntent ? intentW + 25 : 0,
            rawTotalW + (!hasIntent && rawTokens.length > 0 ? 25 : 18),
          ),
          148,
          178,
        );
        const plusBadgeW = this.measureMono12CeilWidth(ctx, '+2');
        const displayTokens = fitBackFoeMiniTokens(
          rawTokens,
          rawWidths,
          pillW - (!hasIntent && rawTokens.length > 0 ? 25 : 16),
          tokenGap,
          plusBadgeW,
        );
        let tokenWidths: readonly number[];
        let tokensTotalW = 0;
        if (displayTokens === rawTokens) {
          tokenWidths = rawWidths;
          tokensTotalW = rawTotalW;
        } else {
          const fittedWidths: number[] = [];
          for (let i = 0; i < displayTokens.length; i += 1) {
            const tok = displayTokens[i];
            const w = tok ? this.measureMono12CeilWidth(ctx, tok.text) : 0;
            fittedWidths.push(w);
            tokensTotalW += w;
          }
          if (displayTokens.length > 1) {
            tokensTotalW += tokenGap * (displayTokens.length - 1);
          }
          tokenWidths = fittedWidths;
        }
        const hasStatuses = displayTokens.length > 0;
        const pillH = (hasIntent ? 42 : 24) + (hasStatuses ? 18 : 0);
        layout = {
          headerText,
          pillW,
          pillH,
          displayTokens,
          tokenWidths,
          tokensTotalW,
        };
        if (!isWarmup) {
          if (this.backFoeMiniLayoutCache.size >= MAX_BACK_FOE_MINI_LAYOUT_CACHE) {
            this.backFoeMiniLayoutCache.clear();
          }
          this.backFoeMiniLayoutCache.set(layoutKey, layout);
        }
      }

      const plateRect = computeBackFoeMiniPlateRect(
        pos,
        layout.pillW,
        layout.pillH,
        BATTLE_BACK_SPRITE_SIZE,
      );
      pillX = plateRect.x;

      if (!isWarmup) {
        if (fast === undefined) {
          this.backFoeMiniFastCache.set(foe, {
            ctx,
            intent,
            isSelectedTarget,
            isFrontCleared,
            backSnipe,
            posX: pos.x,
            posY: pos.y,
            hp: safeHp,
            maxHp: safeMaxHp,
            shield: safeShield,
            weakness: safeWeak,
            hostility: safeHostility,
            name: foe.name,
            element: foe.element,
            row: foe.row,
            statuses: foe.statuses,
            bondStatusBadge: foe.bondStatusBadge,
            layout,
            pillX,
          });
        } else {
          fast.ctx = ctx;
          fast.intent = intent;
          fast.isSelectedTarget = isSelectedTarget;
          fast.isFrontCleared = isFrontCleared;
          fast.backSnipe = backSnipe;
          fast.posX = pos.x;
          fast.posY = pos.y;
          fast.hp = safeHp;
          fast.maxHp = safeMaxHp;
          fast.shield = safeShield;
          fast.weakness = safeWeak;
          fast.hostility = safeHostility;
          fast.name = foe.name;
          fast.element = foe.element;
          fast.row = foe.row;
          fast.statuses = foe.statuses;
          fast.bondStatusBadge = foe.bondStatusBadge;
          fast.layout = layout;
          fast.pillX = pillX;
        }
      }
    }

    const { headerText, pillW, pillH, displayTokens, tokenWidths, tokensTotalW } = layout;
    const hasStatuses = displayTokens.length > 0;

    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
    ctx.fillStyle = 'rgba(14, 20, 34, 0.94)';
    ctx.fill();
    ctx.strokeStyle = isSelectedTarget
      ? PALETTE.amberBright
      : withAlpha(PALETTE.foeOchre, 0.82);
    ctx.lineWidth = isSelectedTarget ? 1.75 : 1.1;
    ctx.stroke();

    // Left accent stripe matching primary foe plate
    ctx.fillStyle = isSelectedTarget ? PALETTE.amberPrimary : PALETTE.foeOchre;
    ctx.fillRect(pillX + 1, pillY + 1, 3, pillH - 2);

    // 12px WuXing element emblem: docks in Row-2 left slot (intent row, or status row when intent is null) so Row-1 keeps full 164px (R61 <=1.08x) & >=5px inset; falls back to Row-1 only on single-row plates
    const hasIntentRow = intentVisual !== null;
    const emblemInStatusRow = !hasIntentRow && hasStatuses;
    const emblemInHeaderRow = !hasIntentRow && !hasStatuses;
    const emblemCx = pillX + 11;
    const emblemCy = hasIntentRow ? pillY + 32 : emblemInStatusRow ? pillY + 31.5 : pillY + 12;
    const hasOwnElemColor =
      typeof foe.element === 'string' &&
      Object.prototype.hasOwnProperty.call(ELEMENT_COLORS, foe.element);
    const elemColor = hasOwnElemColor ? ELEMENT_COLORS[foe.element] : PALETTE.textPrimary;
    ctx.beginPath();
    ctx.arc(emblemCx, emblemCy, 5, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.bgAbyss;
    ctx.fill();
    ctx.strokeStyle = withAlpha(elemColor, 0.72);
    ctx.lineWidth = 0.9;
    ctx.stroke();
    if (hasOwnElemColor) {
      drawElementEmblem(ctx, foe.element, emblemCx, emblemCy, 12);
    }

    const headerMaxW = emblemInHeaderRow ? pillW - 25 : pillW - 14;
    const headerCenterX = (emblemInHeaderRow ? pillX + 19 : pillX + 8) + headerMaxW * 0.5;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawHaloText(
      ctx,
      headerText,
      headerCenterX,
      pillY + 12,
      isSelectedTarget ? PALETTE.amberBright : PALETTE.textPrimary,
      2.2,
      headerMaxW,
    );

    let nextRowY = pillY + 21.5;
    if (intentVisual !== null) {
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.9);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pillX + 8, nextRowY);
      ctx.lineTo(pillX + pillW - 6, nextRowY);
      ctx.stroke();

      const intentMaxW = pillW - 25;
      drawHaloText(
        ctx,
        intentVisual.miniText,
        pillX + 19 + intentMaxW * 0.5,
        nextRowY + 10.5,
        intentVisual.textColor,
        2,
        intentMaxW,
      );
      nextRowY += 19;
    }

    if (hasStatuses) {
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.9);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pillX + 8, nextRowY);
      ctx.lineTo(pillX + pillW - 6, nextRowY);
      ctx.stroke();

      const statusLeftBound = emblemInStatusRow ? pillX + 19 : pillX + 10;
      const statusSpanW = emblemInStatusRow ? pillW - 25 : pillW - 2;
      const statusBaseX = emblemInStatusRow ? pillX + 19 : pillX + 2;
      let cursorX = Math.max(
        statusLeftBound,
        Math.round(statusBaseX + (statusSpanW - tokensTotalW) * 0.5),
      );
      ctx.textAlign = 'left';
      for (let i = 0; i < displayTokens.length; i += 1) {
        const tok = displayTokens[i];
        if (!tok) {
          continue;
        }
        const w = tokenWidths[i] ?? 0;
        const maxRemainingW = pillX + pillW - 6 - cursorX;
        if (i > 0 && w > maxRemainingW) {
          break;
        }
        drawHaloText(
          ctx,
          tok.text,
          cursorX,
          nextRowY + 9.5,
          tok.color,
          2,
          Math.max(20, maxRemainingW),
        );
        cursorX += Math.min(w, maxRemainingW) + tokenGap;
      }
    }
    } finally {
      ctx.restore();
    }
  }

  private drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup = false,
  ): void {
    const anchor = BATTLE_FIXED_ANCHORS.turnOrderRail;
    const isBoss = battle.isBoss === true || primaryFoe?.isBoss === true;
    const enrageStacks = safeInt(battle.enemyEnrageStacks ?? 0, 0);
    let turnOrder: readonly TurnOrderSlotView[];
    if (battle.turnOrder && battle.turnOrder.length > 0) {
      turnOrder = battle.turnOrder;
    } else if (!isWarmup && this.cachedFallbackTurnOrderBattle === battle) {
      turnOrder = this.cachedFallbackTurnOrder;
    } else {
      const built: TurnOrderSlotView[] = [];
      const railAllies = Array.isArray(battle.allies) ? battle.allies : EMPTY_UNIT_VIEW_ARRAY;
      const railFoes = Array.isArray(battle.foes) ? battle.foes : EMPTY_UNIT_VIEW_ARRAY;
      for (let i = 0; i < railAllies.length; i += 1) {
        const u = railAllies[i];
        if (u != null && u.isActive && u.hp > 0) {
          built.push({
            instanceId: u.instanceId,
            speciesId: u.speciesId,
            name: u.name,
            side: 'ally',
            clan: u.clan,
            element: u.element,
            isCurrent: true,
            ...(u.spd !== undefined ? { spd: u.spd } : {}),
          });
        }
      }
      for (let i = 0; i < railFoes.length; i += 1) {
        const u = railFoes[i];
        if (u != null && u.hp > 0) {
          built.push({
            instanceId: u.instanceId,
            speciesId: u.speciesId,
            name: u.name,
            side: 'foe',
            clan: u.clan,
            element: u.element,
            isCurrent: false,
            ...(u.spd !== undefined ? { spd: u.spd } : {}),
          });
        }
      }
      if (!isWarmup) {
        this.cachedFallbackTurnOrderBattle = battle;
        this.cachedFallbackTurnOrder = built;
      }
      turnOrder = built;
    }

    let showSpd = false;
    for (let i = 0; i < turnOrder.length; i += 1) {
      if (turnOrder[i]?.spd !== undefined) {
        showSpd = true;
        break;
      }
    }
    const turnLabel = `第 ${safeInt(battle.turn, 1)} 回合`;
    const enemyActsFirst = turnOrder[0]?.side === 'foe';
    const tagLabel =
      enrageStacks > 0
        ? `激怒×${enrageStacks}`
        : isBoss
          ? '镇守'
          : enemyActsFirst
            ? '敌先手'
            : this.lastEncounterInitiatedBy === 'enemy'
              ? '遭追袭'
              : '我先手';

    ctx.save();
    ctx.font = FONT_MONO_12_BOLD;
    const turnLabelW = this.measureFontCeilWidth(ctx, FONT_MONO_12_BOLD, turnLabel);
    const tagLabelW = this.measureFontCeilWidth(ctx, FONT_MONO_12_BOLD, tagLabel);
    const leftPad = Math.max(82, turnLabelW + 24);
    const rightPad = Math.max(74, tagLabelW + 28);
    const slotCount = Math.max(1, turnOrder.length);
    const maxCenterW = Math.max(80, 540 - leftPad - rightPad);
    const slotStride = showSpd
      ? Math.min(94, Math.max(72, Math.floor((maxCenterW + 10) / slotCount)))
      : Math.min(56, Math.max(46, Math.floor((maxCenterW + 6) / slotCount)));
    const slotsWidth = slotCount * slotStride - (showSpd ? 10 : 6);
    const railW = Math.min(540, Math.max(264, leftPad + slotsWidth + rightPad));
    const railH = 38;
    const railX = Math.round(anchor.x - railW * 0.5);
    const railY = Math.round(anchor.y - railH * 0.5);

    traceRoundedRect(ctx, railX, railY, railW, railH, 4);
    ctx.fillStyle = 'rgba(11, 15, 26, 0.92)';
    ctx.fill();
    ctx.strokeStyle = enrageStacks > 0 || isBoss ? PALETTE.dangerCoral : PALETTE.borderStrong;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Left: Turn counter
    ctx.font = FONT_MONO_12_BOLD;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    drawHaloText(ctx, turnLabel, railX + 12, anchor.y + 0.5, PALETTE.amberBright, 2.2);

    // Center: SPD-ordered actor badges (我 jade-teal rounded pill + square frame vs 敌 vermilion-coral chamfered badge + diamond frame)
    const startX = railX + leftPad;
    const sideBadgeW = 16;
    const sideBadgeH = 18;
    const sideBadgeY = Math.round(anchor.y - sideBadgeH * 0.5);
    for (let i = 0; i < turnOrder.length; i += 1) {
      const slot = turnOrder[i];
      if (!slot) continue;
      const slotLeft = startX + i * slotStride;
      const sx = slotLeft + 32;
      const sy = anchor.y + (slot.isCurrent ? 2 : 0);
      const half = slot.isCurrent ? 13 : 12;
      const isAllySlot = slot.side === 'ally';

      // High-contrast side badge (我 vs 敌) with shape + luminance + color redundancy
      ctx.save();
      if (isAllySlot) {
        traceRoundedRect(ctx, slotLeft, sideBadgeY, sideBadgeW, sideBadgeH, 3);
      } else {
        const bx0 = slotLeft;
        const bx1 = slotLeft + sideBadgeW;
        const by0 = sideBadgeY;
        const by1 = sideBadgeY + sideBadgeH;
        const ch = 3;
        ctx.beginPath();
        ctx.moveTo(bx0 + ch, by0);
        ctx.lineTo(bx1 - ch, by0);
        ctx.lineTo(bx1, by0 + ch);
        ctx.lineTo(bx1, by1 - ch);
        ctx.lineTo(bx1 - ch, by1);
        ctx.lineTo(bx0 + ch, by1);
        ctx.lineTo(bx0, by1 - ch);
        ctx.lineTo(bx0, by0 + ch);
        ctx.closePath();
      }
      ctx.fillStyle = isAllySlot ? PALETTE.allyTeal : PALETTE.dangerCoral;
      ctx.fill();
      ctx.strokeStyle = slot.isCurrent
        ? PALETTE.amberBright
        : isAllySlot
          ? PALETTE.jadeBright
          : PALETTE.foeOchre;
      ctx.lineWidth = slot.isCurrent ? 1.5 : 1.1;
      ctx.stroke();

      ctx.font = FONT_SANS_12_BOLD;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = PALETTE.textOnAmber;
      ctx.fillText(isAllySlot ? '我' : '敌', slotLeft + sideBadgeW * 0.5, anchor.y + 0.5);
      ctx.restore();

      ctx.save();
      if (isAllySlot) {
        traceRoundedRect(ctx, sx - half, sy - half, half * 2, half * 2, 3);
      } else {
        ctx.beginPath();
        ctx.moveTo(sx, sy - half - 1);
        ctx.lineTo(sx + half + 1, sy);
        ctx.lineTo(sx, sy + half + 1);
        ctx.lineTo(sx - half - 1, sy);
        ctx.closePath();
      }
      ctx.fillStyle = PALETTE.bgIndigo;
      ctx.fill();
      ctx.strokeStyle = slot.isBossUltimateDeferred
        ? PALETTE.dangerCoral
        : slot.isCurrent
          ? PALETTE.amberBright
          : isAllySlot
            ? PALETTE.allyTeal
            : PALETTE.dangerCoral;
      ctx.lineWidth = slot.isCurrent || slot.isBossUltimateDeferred ? 2 : 1.25;
      ctx.stroke();

      const railFacing = isAllySlot ? 'right' : 'left';
      let railBadge: HTMLCanvasElement | undefined;
      if (!isWarmup) {
        const railKey = `${slot.speciesId}|${slot.clan}|${slot.element}|${railFacing}`;
        railBadge = this.railSpriteCache.get(railKey);
        if (railBadge === undefined && typeof document !== 'undefined') {
          if (this.railSpriteCache.size >= 32) {
            for (const oldCanvas of this.railSpriteCache.values()) {
              oldCanvas.width = 0;
              oldCanvas.height = 0;
            }
            this.railSpriteCache.clear();
          }
          const badgeCanvas = document.createElement('canvas');
          badgeCanvas.width = 28;
          badgeCanvas.height = 28;
          const badgeCtx = badgeCanvas.getContext('2d');
          if (badgeCtx) {
            drawCreatureScratch(
              badgeCtx,
              slot.speciesId,
              slot.clan,
              slot.element,
              undefined,
              false,
              railFacing,
              0,
              14,
              14,
              22,
              0,
            );
            this.railSpriteCache.set(railKey, badgeCanvas);
            railBadge = badgeCanvas;
          }
        }
      }
      if (railBadge !== undefined && typeof ctx.drawImage === 'function') {
        ctx.drawImage(railBadge, Math.round(sx - 14), Math.round(sy - 14));
      } else {
        drawCreatureScratch(
          ctx,
          slot.speciesId,
          slot.clan,
          slot.element,
          undefined,
          false,
          railFacing,
          0,
          sx,
          sy,
          22,
          0,
        );
      }
      ctx.restore();

      if (showSpd && slot.spd !== undefined) {
        const isSealSlowed = slot.sealSlow !== undefined && slot.sealSlow > 0;
        const isDeferredUlt = slot.isBossUltimateDeferred === true;
        ctx.font = FONT_MONO_12;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        drawHaloText(
          ctx,
          isDeferredUlt
            ? (battle.bossStage?.charge?.remainingTurns ?? 1) > 1
              ? '蓄力'
              : '绝技'
            : isSealSlowed
              ? `速${safeInt(slot.spd, 0)}↓`
              : `速${safeInt(slot.spd, 0)}`,
          sx + 16,
          anchor.y + 0.5,
          isDeferredUlt
            ? PALETTE.dangerCoral
            : isSealSlowed
              ? PALETTE.amberBright
              : slot.isCurrent
                ? PALETTE.amberBright
                : isAllySlot
                  ? PALETTE.allyTeal
                  : PALETTE.textSecondary,
          2,
          Math.max(22, slotStride - 60),
        );
      }

      if (i < turnOrder.length - 1) {
        ctx.fillStyle = PALETTE.textMuted;
        ctx.font = FONT_MONO_12;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const arrowX = slotLeft + slotStride - (showSpd ? 6 : 5);
        ctx.fillText('›', arrowX, anchor.y + 0.5);
      }
    }

    // Right: Crisp state tag reflecting live SPD initiative / enrage / boss status
    ctx.font = FONT_SANS_12_BOLD;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const tagColor =
      enrageStacks > 0 || isBoss
        ? PALETTE.dangerCoral
        : enemyActsFirst || this.lastEncounterInitiatedBy === 'enemy'
          ? PALETTE.foeOchre
          : PALETTE.allyTeal;
    drawHaloText(ctx, tagLabel, railX + railW - 12, anchor.y + 0.5, tagColor, 2.2);
    ctx.restore();
  }

  private drawEnemyStatusPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    intent: EnemyIntentView | null,
    enrageStacks: number,
    effectiveHostility: number,
    isSelectedTarget: boolean,
    baseFloorHostility = 0,
  ): void {
    const safeHp = safeInt(foe.hp, 0);
    const safeMaxHp = safeInt(foe.maxHp, 1);
    const safeShield = safeInt(foe.shield, 0);
    const safeWeak = safeInt(foe.weakness, 0);
    const safeHostility = safeInt(effectiveHostility, 0);
    const isEnraged = enrageStacks > 0;

    const plateAnchor = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
    const plateW = plateAnchor.width;
    const plateH = intent !== null || safeHp <= 0 ? plateAnchor.height : 74;
    const plateX = Math.round(plateAnchor.cx - plateW * 0.5);
    const plateY = plateAnchor.y;

    ctx.save();
    // Framed nocturnal panel backdrop
    traceRoundedRect(ctx, plateX, plateY, plateW, plateH, 3);
    ctx.fillStyle = 'rgba(18, 25, 43, 0.94)';
    ctx.fill();
    ctx.strokeStyle = isEnraged
      ? PALETTE.dangerCoral
      : isSelectedTarget
        ? PALETTE.amberBright
        : foe.isBoss
          ? PALETTE.amberPrimary
          : PALETTE.borderStrong;
    ctx.lineWidth = isEnraged || isSelectedTarget ? 1.6 : 1.25;
    ctx.stroke();

    ctx.strokeStyle = withAlpha(PALETTE.borderSubtle, 0.75);
    ctx.lineWidth = 1;
    ctx.strokeRect(plateX + 2.5, plateY + 2.5, plateW - 5, plateH - 5);

    // Left semantic accent stripe
    ctx.fillStyle =
      isEnraged || foe.isBoss
        ? PALETTE.dangerCoral
        : isSelectedTarget
          ? PALETTE.amberPrimary
          : PALETTE.foeOchre;
    ctx.fillRect(plateX + 1, plateY + 1, 3, plateH - 2);

    // Row 1: Clan emblem (16px) + Element emblem (16px) + Name (14px serif bold) + optional tag
    const row1Y = plateY + 16;
    const clan: ClanId = foe.clan;
    const element: ElementId = foe.element;
    drawClanEmblem(ctx, clan, plateX + 20, row1Y, SPRITE_SIZES.emblemSmall);
    drawElementEmblem(ctx, element, plateX + 40, row1Y, SPRITE_SIZES.emblemSmall);

    let nameMaxW = plateW - 66;
    const rightTag = isEnraged ? `激怒×${enrageStacks}` : foe.isBoss ? '镇守' : null;
    if (rightTag !== null) {
      const tagW = isEnraged ? 54 : 38;
      const tagH = 18;
      const tagX = plateX + plateW - tagW - 10;
      const tagY = row1Y - tagH * 0.5;
      traceRoundedRect(ctx, tagX, tagY, tagW, tagH, 2);
      ctx.fillStyle = PALETTE.dangerCoral;
      ctx.fill();

      ctx.font = FONT_SANS_12_BOLD;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = PALETTE.textOnAmber;
      ctx.fillText(rightTag, tagX + tagW * 0.5, row1Y + 0.5);
      nameMaxW -= tagW + 8;
    }

    const displayName = isSelectedTarget ? `◎ ${foe.name}` : foe.name;
    ctx.font = FONT_SERIF_14_BOLD;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    drawHaloText(
      ctx,
      displayName,
      plateX + 54,
      row1Y + 0.5,
      isSelectedTarget ? PALETTE.amberBright : PALETTE.textPrimary,
      2.5,
      nameMaxW,
    );

    // Row 2: Tabular HP + Shield readout & bar with 135° hatched shield overlay
    const barX = plateX + 12;
    const barW = plateW - 24;
    const readoutY = plateY + 33;
    const barY = plateY + 42;
    const barH = 9;

    ctx.font = FONT_MONO_12;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const hpLabel = `气血 ${safeHp}/${safeMaxHp}`;
    drawHaloText(ctx, hpLabel, barX, readoutY, PALETTE.textPrimary, 2.2);
    const hpRightBound = barX + this.measureMono12CeilWidth(ctx, hpLabel) + 8;

    let rightCursor = barX + barW;
    if (safeShield > 0) {
      const shieldLabel = `盾 ${safeShield}`;
      ctx.textAlign = 'right';
      drawHaloText(ctx, shieldLabel, rightCursor, readoutY, PALETTE.allyTeal, 2.2);
      rightCursor -= this.measureMono12CeilWidth(ctx, shieldLabel) + 8;
    }

    const foeStatusChips = getCachedPrimaryFoeStatusChips(foe.statuses);
    if (foeStatusChips.length > 0) {
      let drawnStatuses = 0;
      const maxDirect = foeStatusChips.length > 2 ? 2 : foeStatusChips.length;
      const overflowReserve = foeStatusChips.length > 2 ? 26 : 0;
      for (let i = 0; i < maxDirect; i += 1) {
        const chip = foeStatusChips[i];
        if (!chip) continue;
        const stW = this.measureMono12CeilWidth(ctx, chip.text);
        const chipW = stW + 8;
        const chipH = 15;
        if (rightCursor - chipW - overflowReserve < hpRightBound) {
          break;
        }
        const chipX = rightCursor - chipW;
        const chipY = Math.round(readoutY - 7);
        traceRoundedRect(ctx, chipX, chipY, chipW, chipH, 2);
        ctx.fillStyle = 'rgba(11, 15, 26, 0.9)';
        ctx.fill();
        ctx.strokeStyle = withAlpha(chip.color, 0.85);
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.textAlign = 'center';
        drawHaloText(ctx, chip.text, chipX + chipW * 0.5, readoutY + 0.5, chip.color, 1.8);
        rightCursor -= chipW + 4;
        drawnStatuses += 1;
      }
      const hiddenCount = foeStatusChips.length - drawnStatuses;
      if (hiddenCount > 0) {
        ctx.textAlign = 'right';
        const overflowText = `+${hiddenCount}`;
        const ovW = this.measureMono12CeilWidth(ctx, overflowText);
        if (rightCursor - ovW >= hpRightBound) {
          drawHaloText(ctx, overflowText, rightCursor, readoutY, PALETTE.textSecondary, 2);
        }
      }
    }

    // Track background
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fillRect(barX, barY, barW, barH);

    const denom = Math.max(safeMaxHp, safeHp + safeShield);
    const hpW = Math.round(barW * clamp(safeHp / denom, 0, 1));
    const rawTrailHp =
      this.reducedMotion || this.reducedStimulus
        ? safeHp
        : (this.foeTrailHpByUid.get(foe.instanceId) ?? safeHp);
    const trailW = Math.round(barW * clamp(Math.max(safeHp, rawTrailHp) / denom, 0, 1));
    const shieldW = Math.min(
      barW - hpW,
      Math.round(barW * clamp(safeShield / denom, 0, 1)),
    );

    const trailStart = hpW + shieldW;
    if (trailW > trailStart) {
      const isCorrodeTrail = this.foeTrailToneByUid.get(foe.instanceId) === 'corrode';
      ctx.fillStyle = isCorrodeTrail
        ? withAlpha(PALETTE.jadeBright, 0.88)
        : withAlpha(PALETTE.amberBright, 0.72);
      ctx.fillRect(barX + trailStart, barY, trailW - trailStart, barH);
      if (trailStart > 0) {
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fillRect(barX + trailStart, barY, 1.5, barH);
      }
    }

    if (hpW > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(barX, barY, hpW, barH);
      ctx.clip();

      ctx.fillStyle = PALETTE.foeOchre;
      ctx.fillRect(barX, barY, hpW, barH);

      // Right-slant dark hatch stripes on enemy HP bar per docs/ART.md §3.2
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.24);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let d = -barH; d < hpW + barH; d += 8) {
        ctx.moveTo(barX + d, barY + barH);
        ctx.lineTo(barX + d + barH, barY);
      }
      ctx.stroke();

      // High-contrast (>= 6.5:1) colorblind-safe corrode EOT HP-loss preview with dark cut seam + jade hazard ticks
      const pendingCorrodeDot = foe.clanTelemetry?.corrodeEotDamage ?? 0;
      const hpCorrodeLoss = Math.max(0, pendingCorrodeDot - safeShield);
      if (hpCorrodeLoss > 0) {
        const dotW = Math.min(
          hpW,
          Math.max(6, Math.round(barW * clamp(hpCorrodeLoss / denom, 0, 1))),
        );
        const dotX = barX + hpW - dotW;
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fillRect(dotX, barY, dotW, barH);

        ctx.strokeStyle = PALETTE.jadeBright;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let d = -barH; d < dotW + barH; d += 5) {
          ctx.moveTo(dotX + d, barY + barH);
          ctx.lineTo(dotX + d + barH, barY);
        }
        ctx.stroke();

        // Crisp 1.5px dark divider separating surviving HP from impending corrode loss
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fillRect(dotX, barY, 1.5, barH);
      }
      ctx.restore();
    }

    if (safeShield > 0 && shieldW > 0) {
      const shX = barX + hpW;
      ctx.save();
      ctx.beginPath();
      ctx.rect(shX, barY, shieldW, barH);
      ctx.clip();

      ctx.fillStyle = PALETTE.allyTeal;
      ctx.fillRect(shX, barY, shieldW, barH);

      // 135° diagonal hatch lines for colorblind-safe shield redundancy
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.42);
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let d = -barH; d < shieldW + barH; d += 6) {
        ctx.moveTo(shX + d, barY + barH);
        ctx.lineTo(shX + d + barH, barY);
      }
      ctx.stroke();
      if (hpW > 0) {
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fillRect(shX, barY, 1.5, barH);
      }
      ctx.restore();
    }

    ctx.strokeStyle = PALETTE.borderStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

    // Row 3: Compact status badges (虚弱 W/5 in weaknessViolet, 敌意 H in foeOchre, 12px)
    const row3Y = plateY + 62;
    ctx.font = FONT_MONO_12;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    drawStatusGlyph(ctx, 'weakness', barX + 7, row3Y, 13, STATUS_GLYPH_WEAKNESS_OPTS);
    drawHaloText(
      ctx,
      `虚弱 ${safeWeak}/5`,
      barX + 18,
      row3Y + 0.5,
      PALETTE.weaknessViolet,
      2.2,
    );

    const safeFloorHostility = Math.max(0, safeInt(baseFloorHostility, 0));
    const unitHostility = Math.max(0, safeHostility - safeFloorHostility);
    const showHostilityBreakdown = safeFloorHostility > 0;
    const hostilityX = showHostilityBreakdown ? plateX + 102 : plateX + 142;
    drawStatusGlyph(ctx, 'hostility', hostilityX + 7, row3Y, 13, STATUS_GLYPH_HOSTILITY_OPTS);
    const hostilityText = `敌意 ${safeHostility}`;
    drawHaloText(
      ctx,
      hostilityText,
      hostilityX + 18,
      row3Y + 0.5,
      PALETTE.foeOchre,
      2.2,
    );
    if (showHostilityBreakdown) {
      const breakdownX = hostilityX + 18 + this.measureMono12CeilWidth(ctx, hostilityText) + 4;
      const breakdownMaxW = plateX + plateW - 8 - breakdownX;
      if (breakdownMaxW >= 36) {
        drawHaloText(
          ctx,
          `(层${safeFloorHostility}+兽${unitHostility})`,
          breakdownX,
          row3Y + 0.5,
          PALETTE.textSecondary,
          2,
          breakdownMaxW,
        );
      }
    }

    // Row 4: Telegraphed enemy intent strip supporting attack / snipe / sweep / shield / heal / debuff
    if (intent !== null && safeHp > 0) {
      const intentY = plateY + 78;
      const visual = this.resolveIntentVisual(intent, isEnraged);
      ctx.fillStyle = visual.fill;
      ctx.fillRect(barX, plateY + 70, barW, 18);
      ctx.strokeStyle = visual.border;
      ctx.lineWidth = 1;
      ctx.strokeRect(barX + 0.5, plateY + 70.5, barW - 1, 17);

      ctx.font = FONT_MONO_12;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawHaloText(
        ctx,
        visual.plateText,
        plateAnchor.cx,
        intentY + 1,
        visual.textColor,
        2,
        barW - 8,
      );
    } else if (safeHp <= 0) {
      const intentY = plateY + 78;
      ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.85);
      ctx.fillRect(barX, plateY + 70, barW, 18);
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.86);
      ctx.lineWidth = 1;
      ctx.strokeRect(barX + 0.5, plateY + 70.5, barW - 1, 17);

      ctx.font = FONT_MONO_12;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawHaloText(
        ctx,
        '已退场',
        plateAnchor.cx,
        intentY + 1,
        PALETTE.textMuted,
        2,
        barW - 8,
      );
    }

    ctx.restore();
  }

  // ===========================================================================
  // Victory / Defeat Settlement Overlay
  // ===========================================================================

  private renderSettlementStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
  ): void {
    const key = this.getBackdropDungeonKey(width, height);
    if (
      typeof document !== 'undefined' &&
      (this.settlementBackdropCanvas === null ||
        this.settlementBackdropCanvas.width !== width ||
        this.settlementBackdropCanvas.height !== height ||
        this.settlementBackdropKey !== key)
    ) {
      const cache = this.settlementBackdropCanvas ?? document.createElement('canvas');
      cache.width = width;
      cache.height = height;
      const cacheCtx = cache.getContext('2d');
      if (cacheCtx !== null) {
        drawDungeonViewport(cacheCtx, this.stageDungeonView, width, height, 0);
        cacheCtx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.78);
        cacheCtx.fillRect(0, 0, width, height);
        this.settlementBackdropCanvas = cache;
        this.settlementBackdropKey = key;
      }
    }

    if (this.settlementBackdropCanvas !== null) {
      ctx.drawImage(this.settlementBackdropCanvas, 0, 0);
    } else {
      drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0);
      ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.78);
      ctx.fillRect(0, 0, width, height);
    }

    // Interactive DOM SettlementOverlay renders cleanly on top when mounted
    if (this.settlementOverlay !== null) {
      return;
    }

    const isVictory =
      vm.settlement !== null ? vm.settlement.outcome === 'victory' : vm.phase === 'victory';
    const floorReached =
      vm.settlement !== null
        ? safeInt(vm.settlement.floorReached, 1)
        : safeInt(this.runState?.stats.maxFloorReached ?? vm.dungeon.floor, 1);
    const turnsElapsed =
      vm.settlement !== null
        ? safeInt(vm.settlement.turnsElapsed, 0)
        : safeInt(this.runState?.stats.stepsTaken ?? vm.dungeon.turn, 0);
    const relicsCollected =
      vm.settlement !== null
        ? safeInt(vm.settlement.relicsCollected, 0)
        : vm.relics.length;
    const newlyBoundList = vm.settlement?.newlyBoundSpecies ?? [];
    const battlesWon = safeInt(vm.settlement?.battlesWon ?? this.runState?.stats.battlesWon ?? 0, 0);
    const pactsSucc = safeInt(
      vm.settlement?.pactsSucceeded ?? this.runState?.stats.pactsSucceeded ?? 0,
      0,
    );
    const pactsAtt = safeInt(
      vm.settlement?.pactsAttempted ?? this.runState?.stats.pactsAttempted ?? 0,
      0,
    );

    const tabletW = 540;
    const tabletH = 224;
    const centerX = 640;
    const centerY = 316;
    const tabletX = Math.round(centerX - tabletW * 0.5);
    const tabletY = Math.round(centerY - tabletH * 0.5);

    const accentColor = isVictory ? PALETTE.jadeBright : PALETTE.dangerCoral;
    const title = isVictory ? '【凯旋】夜墟终层已踏破' : '【陨落】夜行探查失利';
    const statsLine = `深入第 ${floorReached} 层 · 总步数 ${turnsElapsed} · 胜场 ${battlesWon} · 结契 ${pactsSucc}/${pactsAtt} · 遗物 ${relicsCollected}`;
    const codexLine =
      newlyBoundList.length > 0
        ? `兽谱留存（${vm.codex.boundSpeciesCount}/${vm.codex.totalSpecies}）· 本局新入谱：${newlyBoundList.join('、')}`
        : `兽谱留存（${vm.codex.boundSpeciesCount}/${vm.codex.totalSpecies}）· ${vm.codex.globalBonusSummary}`;
    const promptLine = '按 [R] 携带兽谱开启下一夜下潜';

    ctx.save();
    // Outer ink drop glow
    traceRoundedRect(ctx, tabletX - 4, tabletY - 4, tabletW + 8, tabletH + 8, 6);
    ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.85);
    ctx.fill();

    // Carved stone tablet body
    traceRoundedRect(ctx, tabletX, tabletY, tabletW, tabletH, 4);
    ctx.fillStyle = 'rgba(18, 25, 43, 0.96)';
    ctx.fill();
    ctx.strokeStyle = PALETTE.amberPrimary;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Inner recessed ink border
    ctx.strokeStyle = withAlpha(PALETTE.borderSubtle, 0.85);
    ctx.lineWidth = 1;
    ctx.strokeRect(tabletX + 6.5, tabletY + 6.5, tabletW - 13, tabletH - 13);

    // Subtle amber corner brackets
    drawCornerBrackets(ctx, tabletX + 3, tabletY + 3, tabletW - 6, tabletH - 6, 12, accentColor);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Title (22px serif bold)
    ctx.font = FONT_SERIF_22_BOLD;
    drawHaloText(ctx, title, centerX, tabletY + 52, accentColor, 4, tabletW - 40);

    // Ornamental divider line
    ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(tabletX + 48, tabletY + 86);
    ctx.lineTo(tabletX + tabletW - 48, tabletY + 86);
    ctx.stroke();

    // Stats line (13px mono)
    ctx.font = FONT_MONO_13_MED;
    drawHaloText(
      ctx,
      statsLine,
      centerX,
      tabletY + 112,
      PALETTE.textPrimary,
      3,
      tabletW - 36,
    );

    // Codex persistence line (12px sans)
    ctx.font = FONT_SANS_12_MED;
    drawHaloText(
      ctx,
      codexLine,
      centerX,
      tabletY + 140,
      PALETTE.jadeBright,
      2.4,
      tabletW - 36,
    );

    // Prompt pill (13px)
    ctx.font = FONT_MONO_13;
    const promptW = this.measureFontCeilWidth(ctx, FONT_MONO_13, promptLine) + 28;
    const promptH = 28;
    const promptX = Math.round(centerX - promptW * 0.5);
    const promptY = tabletY + 170;
    traceRoundedRect(ctx, promptX, promptY, promptW, promptH, 3);
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();
    ctx.strokeStyle = PALETTE.amberPrimary;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    drawHaloText(ctx, promptLine, centerX, promptY + promptH * 0.5 + 0.5, PALETTE.amberBright, 2.5);
    ctx.restore();
  }

  // ===========================================================================
  // Resource Cleanup
  // ===========================================================================

  private readonly handleSceneShutdown = (): void => {
    this.teardownResources(false);
  };

  private readonly handleSceneDestroy = (): void => {
    this.teardownResources(true);
  };

  private teardownResources(disposeAudio: boolean): void {
    this.invalidateSynergyHudBoundsCache(true);
    this.cachedSynergyDomContainer = null;
    this.cachedSynergyHudEl = null;
    this.cachedRelicPanelEl = null;
    this.pendingBattleBackdropPrebake = false;
    this.events?.off(Phaser.Scenes.Events.SHUTDOWN, this.handleSceneShutdown);
    if (disposeAudio) {
      this.events?.off(Phaser.Scenes.Events.DESTROY, this.handleSceneDestroy);
    }
    if (
      !this.cleanedUp &&
      (this.runSaveDirty ||
        this.autosaveController?.getSnapshot().dirty === true ||
        this.pendingTerminalSettlementBaseline != null ||
        this.runWriteFailed === true ||
        this.metaWriteFailed === true)
    ) {
      this.flushSaveSilently('dispose');
    } else {
      this.cancelPendingRunSave();
    }

    if (this.cleanedUp) {
      this.sceneCreated = false;
      if (disposeAudio) {
        if (!this.audioDisposed) {
          this.audio.dispose();
          this.audioDisposed = true;
        }
        disposeTileCaches();
        disposeCreatureCaches();
        this.vfx.clear(true);
      }
      return;
    }
    this.cleanedUp = true;
    this.crossTabConflictDetected = false;
    this.sceneCreated = false;

    this.input?.off('pointerdown', this.handleStagePointerDown);
    this.input?.off('pointermove', this.handleStagePointerMove);
    this.input?.off('pointerout', this.handleStagePointerOut);
    this.input?.off('gameout', this.handleStagePointerOut);

    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.handlePageHide);
      window.removeEventListener('beforeunload', this.handleBeforeUnload);
      window.removeEventListener('storage', this.handleWindowStorage);
      window.removeEventListener('blur', this.handleWindowBlur);
      window.removeEventListener('contextmenu', this.handleWindowBlur);
      window.removeEventListener('resize', this.handleWindowResize);
      window.removeEventListener('keydown', this.handleKeyDown, false);
      window.removeEventListener('keyup', this.handleKeyUp, false);
    }
    this.cachedCodexButtonPos = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.clearHeldMovement();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.stageSwitchLockRemainingSec = 0;
    this.encounterGlides.clear();
    this.pactReplacedMemberName = null;
    this.pactConditionBlockedBinding = null;
    this.pactConditionBlockedTargetUid = null;
    this.pactFailedWhisperMode = 'none';
    this.exploreLeadSwapWhisper = null;
    if (this.reducedMotionMql !== null) {
      const mql = this.reducedMotionMql;
      this.reducedMotionMql = null;
      try {
        mql.removeEventListener?.('change', this.handleReducedMotionChange);
      } catch {
        // Never allow restricted/legacy MediaQueryList teardown to abort DOM & listener cleanup
      }
    }

    if (this.uiContainer !== null) {
      this.uiContainer.removeEventListener('pointerdown', this.handlePointerDown);
      this.uiContainer.classList?.remove('nc-motion--reduced', 'nc-motion--full');
      if (this.uiContainer.dataset) {
        delete this.uiContainer.dataset.ncMotion;
      }
      this.uiContainer = null;
    }

    this.hud?.destroy();
    this.hud = null;

    this.shrineOfferModal?.destroy();
    this.shrineOfferModal = null;

    this.sanctuaryModal?.destroy();
    this.sanctuaryModal = null;

    this.vaultOfferModal?.destroy();
    this.vaultOfferModal = null;

    this.altarOfferModal?.destroy();
    this.altarOfferModal = null;

    this.eliteTrialModal?.destroy();
    this.eliteTrialModal = null;

    this.synergyHudCompatEl?.remove();
    this.synergyHudCompatEl = null;

    this.settlementOverlay?.destroy();
    this.settlementOverlay = null;

    this.baseCampOverlay?.destroy();
    this.baseCampOverlay = null;
    this.baseCampOpen = false;
    this.baseCampSaveSlotNotice = null;
    this.lastSlotReloadRecovery = 'none';
    this.invalidateBaseCampSaveSlotsCache();
    this.replayRecorder = null;
    this.replayUnavailableReason = 'disposed';
    this.lastSyncedReplayRef = null;

    this.pactReplaceModal?.destroy();
    this.pactReplaceModal = null;

    this.codexModal?.destroy();
    this.codexModal = null;

    this.chronicleModal?.destroy();
    this.chronicleModal = null;
    this.bossStageDirector.reset();
    this.clearPendingBossCeremonies();
    this.battleEntrance.reset();
    this.battleEntranceExploreVm = null;
    this.battleEntranceExploreDungeonView = null;
    this.battleEntranceExploreSprites = [];
    this.lastSyncedBattleHudAlpha = 1;
    this.lastSyncedHudVm = null;
    this.lastSyncedHudStateKey = '';
    this.backFoeMiniLayoutCache.clear();
    this.backFoeMiniLayoutCtx = null;
    this.backFoeMiniFastCache = new WeakMap<UnitView, BackFoeMiniFastCacheEntry>();
    this.backFoeDeadPlateCache = new WeakMap<UnitView, BackFoeDeadPlateCacheEntry>();
    this.cachedRoamerScoutPillRect = null;
    this.mono12WidthCache.clear();
    this.mono12WidthCtx = null;
    this.stageTextWidthCache.clear();
    this.stageTextWidthCount = 0;
    this.stageTextWidthCtx = null;
    this.clearTransientFloorAndBattleRefs();
    this.clearFeedbackScratch();
    SCRATCH_STATUS_AURA_UNDERLAY.statuses = undefined;
    SCRATCH_STATUS_AURA_UNDERLAY.clanTelemetry = undefined;
    SCRATCH_STATUS_AURA_OVERLAY.statuses = undefined;
    SCRATCH_STATUS_AURA_OVERLAY.clanTelemetry = undefined;
    SCRATCH_CLAN_RIBBON_CUES.text0 = '';
    SCRATCH_CLAN_RIBBON_CUES.color0 = '';
    SCRATCH_CLAN_RIBBON_CUES.text1 = '';
    SCRATCH_CLAN_RIBBON_CUES.color1 = '';
    SCRATCH_CLAN_RIBBON_CUES.shownCount = 0;
    SCRATCH_CLAN_RIBBON_CUES.totalCues = 0;
    this.pendingBattleStartFeedback = null;
    this.clearBattleOutroState();
    this.foeTrailHpByUid.clear();
    this.foeTrailToneByUid.clear();
    this.hasActiveFoeTrail = false;
    this.relicToast = null;
    this.relicToastRemainingSec = 0;
    this.chasingTrails.clear();
    this.pactedEncounterIds.clear();
    for (const badgeCanvas of this.railSpriteCache.values()) {
      badgeCanvas.width = 0;
      badgeCanvas.height = 0;
    }
    this.railSpriteCache.clear();
    this.playerGlideFrom = null;
    this.playerGlideTo = null;
    this.playerGlideElapsedSec = 0;
    this.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
    this.playerGlideLinear = false;
    this.playerWallBump = null;
    this.shrineBurst = null;
    this.trapBurst = null;
    this.tideSurgeBurst = null;
    this.altarBurst = null;
    this.secretRevealBurst = null;
    this.clearExploreClickTileFeedback();
    this.clearExploreAutoWalkPath(false);
    this.clearExploreHoverPreview(false);
    SCRATCH_EXPLORE_CLICK_PARAMS.dungeon = null;
    SCRATCH_EXPLORE_HOVER_PARAMS.dungeon = null;
    SCRATCH_EXPLORE_HOVER_PARAMS.corrodeTide = null;
    this.hasManualTargetSelection = false;
    this.clearBattleStageHover(false);
    this.backAllyHitTargetsScratch.length = 0;
    if (this.battleBackdropCanvas !== null) {
      this.battleBackdropCanvas.width = 0;
      this.battleBackdropCanvas.height = 0;
      this.battleBackdropCanvas = null;
    }
    this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSecretRoomsRef = undefined;
    if (this.battleSpotlightCanvas !== null) {
      this.battleSpotlightCanvas.width = 0;
      this.battleSpotlightCanvas.height = 0;
      this.battleSpotlightCanvas = null;
    }
    this.releaseGpuWarmupCanvas();
    this.prewarmedFloorTag = '';
    this.fontAtlasPrewarmed = false;
    this.releaseSettlementBackdropCanvas();

    if (disposeAudio) {
      this.audio.dispose();
      this.audioDisposed = true;
    } else {
      this.audio.stopAmbience();
      this.audio.stopAllSfx?.();
    }
    disposeTileCaches();
    disposeCreatureCaches();
    this.vfx.clear(true);

    this.stageImage?.destroy();
    this.stageImage = null;
    this.stageCtx = null;
    this.stageTexture = null;

    if (this.textures != null && this.textures.exists(STAGE_TEXTURE_KEY)) {
      this.textures.remove(STAGE_TEXTURE_KEY);
    }
  }
}
