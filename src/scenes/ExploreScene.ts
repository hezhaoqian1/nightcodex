import Phaser from 'phaser';
import {
  DEFAULT_AUDIO_PREFERENCES,
  resolveInitialAudioPreferences,
  saveStoredAudioPreferences,
  type AudioPreferences,
} from '../audio/preferences';
import {
  mapBattleEventToSfx,
  NightcodexAudio,
  type AmbienceFloorTheme,
  type ElementalCombatSfxParams,
  type SfxCueId,
} from '../audio/synth';
import { CONTENT_PACK } from '../data/content-pack';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  HUD_BANDS,
  SPRITE_SIZES,
  VIEWPORT,
  type Point2D,
} from '../render/coords';
import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  releaseCreatureContextCache,
  releaseCreatureTransientCaches,
  type CreatureRenderSpec,
} from '../render/creatures';
import {
  disposeEmblemCaches,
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
import { HaloTextAtlas, canUseRealCanvasHaloAtlas } from '../render/haloTextAtlas';
import {
  buildCompactIntentPlateTiers,
  releaseIntentPlateContextCache,
  resolveCachedPrimaryPlateText,
  type IntentVisual,
} from '../render/intentPlate';
import {
  ELEMENT_COLORS,
  ELEMENT_LABELS,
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
  releaseTileContextCaches,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
} from '../render/tiles';
import {
  BattleEntranceDirector,
  disposeBattleEntranceCaches,
  type BattleEntranceSnapshot,
} from '../render/battleEntrance';
import {
  disposeBattleStageAtmosphereCaches,
  drawFloorBattleDaisAtmosphere,
  type BattleStageAtmosphereParams,
} from '../render/battleStageAtmosphere';
import {
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  getBossPresentationMeta,
  prewarmBossStageGraphics,
  prewarmBossStageMetrics,
  releaseBossStageContextCaches,
  resolveBossHudLayout,
  type BossHudHpTrail,
} from '../render/bossStage';
import {
  BattleVfxDirector,
  releaseVfxContextCaches,
  type MutableUnitVfxTransform,
} from '../render/vfx';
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
  ACTIVE_BACK_SNIPE_SKILL_IDS,
  ALTAR_PROMPT_PILL_BG,
  ALTAR_RING_EXPLORED_STROKE,
  ALTAR_RING_INK_BACKING,
  ALTAR_RING_INNER_AMBER_EXP,
  ALTAR_RING_INNER_AMBER_VIS,
  ALTAR_SPENT_DIM_FILL_EXP,
  ALTAR_SPENT_DIM_FILL_VIS,
  ALTAR_SPENT_PIP_INK,
  ALTAR_SPENT_PIP_EXP,
  ALTAR_SPENT_PIP_VIS,
  ALTAR_SPENT_RING_EXP,
  ALTAR_SPENT_RING_VIS,
  AUTOWALK_CRUMB_DOT_CALM,
  AUTOWALK_CRUMB_DOT_FULL,
  AUTOWALK_CRUMB_HALO_FULL,
  AUTOWALK_CRUMB_INK_CALM,
  AUTOWALK_CRUMB_INK_FULL,
  AUTOWALK_DEST_BRACKET_CALM,
  AUTOWALK_DEST_BRACKET_FULL,
  AUTOWALK_DEST_INK_CALM,
  AUTOWALK_DEST_INK_FULL,
  BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
  BATTLE_ARRIVE_BANNER_PEAK_SCALE,
  BATTLE_ARRIVE_BANNER_SCALE,
  BATTLE_BACK_SPRITE_SIZE,
  BATTLE_BOSS_ARRIVE_BANNER_SCALE,
  BATTLE_COURT_TRAY_INNER,
  BATTLE_COURT_TRAY_MID,
  BATTLE_COURT_TRAY_OUTER,
  BATTLE_COURT_TRAY_RIM,
  BATTLE_VEIL_CLEAR,
  BATTLE_VEIL_FALLBACK,
  BATTLE_VEIL_FOREGROUND_BOT,
  BATTLE_VEIL_HORIZON_MID,
  BATTLE_VEIL_SKY_TOP,
  BATTLE_VEIL_SKY_UPPER,
  BATTLE_VEIL_VIGNETTE_EDGE,
  BATTLE_VEIL_VIGNETTE_MID,
  DASH_ALTAR_SPENT,
  DASH_CORRODE_RING,
  DASH_EMPTY,
  DASH_ENCOUNTER_DISENGAGED,
  DASH_RETICLE_WIDE,
  DASH_SANCTUARY_SPENT,
  DASH_SEAL_SLOW,
  DASH_STAIRS_LOCKED,
  DASH_VAULT_OPENED,
  DASH_WARMUP,
  DIR_VECTOR,
  DISENGAGED_ENCOUNTER_SPRITE_ALPHA,
  ENCOUNTER_FLOOR_RING_DISENGAGED_CUSHION,
  ENCOUNTER_FLOOR_RING_DISENGAGED_STROKE,
  ENCOUNTER_FLOOR_RING_INK_BACKING,
  ENCOUNTER_FLOOR_RING_NORMAL_CUSHION,
  ENCOUNTER_FLOOR_RING_NORMAL_STROKE,
  ENCOUNTER_STATUS_PILL_BG,
  ENCOUNTER_STATUS_PILL_DISENGAGED_BG,
  EXPLORE_AUTOWALK_DIR_DOWN,
  EXPLORE_AUTOWALK_DIR_LEFT,
  EXPLORE_AUTOWALK_DIR_RIGHT,
  EXPLORE_AUTOWALK_DIR_UP,
  FACTION_RIM_ALLY_CORE_BACK,
  FACTION_RIM_ALLY_CORE_FRONT,
  FACTION_RIM_ALLY_OUTER_BACK,
  FACTION_RIM_ALLY_OUTER_FRONT,
  FACTION_RIM_FOE_CORE_BACK,
  FACTION_RIM_FOE_CORE_FRONT,
  FACTION_RIM_FOE_OUTER_BACK,
  FACTION_RIM_FOE_OUTER_FRONT,
  HOVER_PATH_DOT_HAZARD_CALM,
  HOVER_PATH_DOT_HAZARD_FULL,
  HOVER_PATH_DOT_HAZARD_HALO,
  HOVER_PATH_DOT_INK_CALM,
  HOVER_PATH_DOT_INK_FULL,
  HOVER_PATH_DOT_INTERACT_CALM,
  HOVER_PATH_DOT_INTERACT_FULL,
  HOVER_PATH_DOT_INTERACT_HALO,
  HOVER_PATH_DOT_SAFE_CALM,
  HOVER_PATH_DOT_SAFE_FULL,
  HOVER_PATH_DOT_SAFE_HALO,
  HOVER_RETICLE_HAZARD_CALM,
  HOVER_RETICLE_HAZARD_FILL,
  HOVER_RETICLE_HAZARD_FULL,
  HOVER_RETICLE_INK_CALM,
  HOVER_RETICLE_INK_FULL,
  HOVER_RETICLE_INTERACT_CALM,
  HOVER_RETICLE_INTERACT_FILL,
  HOVER_RETICLE_INTERACT_FULL,
  HOVER_RETICLE_SAFE_CALM,
  HOVER_RETICLE_SAFE_FILL,
  HOVER_RETICLE_SAFE_FULL,
  MAX_EXPLORE_AUTOWALK_GRID_CELLS,
  MAX_EXPLORE_AUTOWALK_GRID_DIM,
  MAX_EXPLORE_AUTOWALK_STEPS,
  MAX_EXPLORE_DISENGAGE_GRACE_STEPS,
  NON_ACTIVE_SKILL_IDS,
  ON_TURN_END_PRE_DMG_VULN_COUNT_BY_SKILL_ID,
  ON_TURN_END_SKILL_IDS,
  PIERCE_HIT_COUNT_BY_SKILL_ID,
  PLAYER_REJECTED_ACTION_REASONS,
  RELIC_DEF_BY_ID,
  SCRATCH_EXPLORE_CLICK_PARAMS,
  SCRATCH_EXPLORE_HOVER_PARAMS,
  SKILL_DEF_BY_ID,
  SKILL_DETONATE_HIGHLIGHT_META_BY_ID,
  SPECIES_NAME_BY_ID,
  UNSAFE_CODEX_KEYS,
  advanceBattleOutroElapsedSec,
  buildPreRunSettlementBaseline,
  buildStageDungeonView,
  canBufferPostBattleExitMove,
  canFastFinishBattleOutroForExploreMove,
  classifyExploreHoverTileKind,
  collectFloorPrewarmCreatureSpecs,
  compareDeferredBeatAudio,
  computeBaseBattleOutroDurationSec,
  computeBattleArriveBannerLayout,
  computeBossArriveBannerLayout,
  computeBossArriveOverlayAlphaScale,
  computeCalmBattleOutroClampSec,
  computeCombatAudioHitRank,
  computeExploreAutoWalkPath,
  computeViewportMetrics,
  countValidRelics,
  drawBattleDuelingDais,
  drawCornerBrackets,
  drawDiamondPlinth,
  drawExploreChasingTrails,
  drawExploreEliteTrialLandmark,
  drawExploreResolvedRemnants,
  drawExploreRoamerScoutPill,
  drawExploreSanctuaryHearths,
  drawExploreTrapLandmark,
  drawExploreVaultLandmark,
  drawHaloText,
  drawHaloTextInPlace,
  drawOctagonalPlinth,
  exploreAutoWalkDirCodeToDirection,
  filterSuppressedEliteTrialMoveEvents,
  findLastValidRelicId,
  findResolvedEliteTrialChoiceEvent,
  formatBackSnipeKeyPrefix,
  formatPactConditionBlockedWhisper,
  formatSuppressedEliteTrialWalkWhisper,
  getActiveHaloTextAtlas,
  getActiveHaloTextAtlasCtx,
  getCachedAffixIds,
  getCachedPrimaryFoeStatusChips,
  getEncounterStatusPillLabel,
  getExploreEncounterDisengageGraceSteps,
  getFiniteGlobalAlpha,
  hasActiveBattleOutroState,
  hasBlockingHigherPriorityExploreOffer,
  hasEnteredEliteTrialEvent,
  hasNewRelicsSafe,
  hasUrgentExploreMoveEvent,
  hasUsableExploreInteractTargetAtPlayer,
  hashExploreHoverSteps,
  isActiveBackSnipeSkillCastableNow,
  isBattleUnitObject,
  isCodexChangeSeenOnly,
  isExploreAutoWalkStepBlockedByHazard,
  isInBoundsGridPoint,
  isSameBattleTurnAction,
  isValidElementId,
  isWalkableExploreTileKind,
  mapFloorNumberToFootstepTheme,
  normalizeBossStage,
  normalizeExploreDisengageGraceSteps,
  normalizeMetaProgressCodexForPack,
  projectFallbackBattleRewardOffer,
  recordDeclinedEliteTrialKey,
  resolveBattleOutroKeyPress,
  resolveBootSaveNotice,
  resolveDuplicateAwarePactReplaceSlot,
  resolveEliteTrialDeclineKeyAtPos,
  resolveExploreClickAction,
  resolveExploreConfirmOutroAction,
  resolveExploreCorrodeTideCurrentTurn,
  resolveExploreEmptyInteractWhisper,
  resolveExploreLatestEventLine,
  resolveExploreMoveKey,
  resolveExploreMoveOrInteractAction,
  resolveMovedFootstepFloorTheme,
  resolvePendingEliteTrialDeclineKey,
  resolveSwapBackRowPos,
  resolveSwapBeatActorId,
  safeInt,
  safeSetLineDash,
  setActiveHaloTextAtlasState,
  shouldPreserveBossVictoryOnOutroDismiss,
  syncBrowserSeedQueryParam,
  toBattleTurnActionFromInput,
  toQueuedPostBattleExitInput,
  traceDiamondPath,
  traceEllipseSafe,
  traceEllipticalArcSafe,
  traceOctagonPath,
  traceRoundedRect,
  willCorrodeTideSurgeAfterSteps,
  willCorrodeTideSurgeOnNextStep,
  type BackSnipeUnitCastCheckLike,
  type BattleArriveBannerLayout,
  type BootSaveNoticeOptions,
  type ClassifyExploreHoverTileParams,
  type DeferredBattleTurnAction,
  type DeferredBeatAudioEntry,
  type ExploreAutoWalkCorrodeTideLike,
  type ExploreAutoWalkDungeonLike,
  type ExploreClickAction,
  type ExploreClickDungeonLike,
  type ExploreHoverDungeonLike,
  type ExploreHoverTileKind,
  type MutableViewportMetrics,
  type PrimaryFoeStatusChip,
  type ResolveExploreClickActionParams,
  type RoamerScoutPillRectCacheEntry,
  type ViewportMetrics,
} from './exploreSceneHelpers';
export {
  EXPLORE_AUTOWALK_DIR_DOWN,
  EXPLORE_AUTOWALK_DIR_LEFT,
  EXPLORE_AUTOWALK_DIR_RIGHT,
  EXPLORE_AUTOWALK_DIR_UP,
  MAX_EXPLORE_AUTOWALK_GRID_CELLS,
  MAX_EXPLORE_AUTOWALK_GRID_DIM,
  MAX_EXPLORE_AUTOWALK_STEPS,
  buildPreRunSettlementBaseline,
  buildStageDungeonView,
  canBufferPostBattleExitMove,
  canFastFinishBattleOutroForExploreMove,
  classifyExploreHoverTileKind,
  collectFloorPrewarmCreatureSpecs,
  computeBattleArriveBannerLayout,
  computeBossArriveBannerLayout,
  computeBossArriveOverlayAlphaScale,
  computeExploreAutoWalkPath,
  exploreAutoWalkDirCodeToDirection,
  formatPactConditionBlockedWhisper,
  hasActiveBattleOutroState,
  isSameBattleTurnAction,
  projectFallbackBattleRewardOffer,
  resolveBootSaveNotice,
  resolveDuplicateAwarePactReplaceSlot,
  resolveExploreClickAction,
  resolveExploreLatestEventLine,
  resolveExploreMoveKey,
  traceEllipseSafe,
  traceEllipticalArcSafe,
  type BattleArriveBannerLayout,
  type BootSaveNoticeOptions,
  type ClassifyExploreHoverTileParams,
  type DeferredBattleTurnAction,
  type ExploreAutoWalkCorrodeTideLike,
  type ExploreAutoWalkDungeonLike,
  type ExploreClickAction,
  type ExploreClickDungeonLike,
  type ExploreHoverDungeonLike,
  type ExploreHoverTileKind,
  type ResolveExploreClickActionParams,
} from './exploreSceneHelpers';
import {
  exportMetaBackupCode,
  summarizeMetaChronicle,
  type MetaBackupExportResult,
  type MetaBackupImportMode,
  type MetaChronicleSummary,
} from '../save/chronicle';
import {
  META_SCHEMA_VERSION,
  RUN_STORAGE_KEY,
  buildHubRunLoadout,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  hasCodexChanged,
  hasNewRelics,
  importMetaBackupToStorage,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  parseBootQuery,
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
  type StorageLike,
} from '../save/storage';
import {
  BROWSER_PREVIEW_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
  type BrowserRunModeFlags,
} from '../save/browserModes';
import {
  loadOnboardingFunnel,
  observeBaseCampVisitForFunnel,
  observeRunStartForFunnel,
  observeRunStepForFunnel,
  saveOnboardingFunnel,
  type OnboardingFunnelState,
} from '../save/onboardingFunnel';
import {
  createRun,
  step,
  type AltarChoice,
  type AltarNode,
  type BossArchetypeId,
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
  type PatrolLanternNode,
  type Point,
  type Rarity,
  type RunState,
  type SanctuaryNode,
  type SecretRoomNode,
  type ShrineNode,
  type SimEvent,
  type SkillDef,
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
  projectRunStateToViewModel,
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
const EMPTY_SIM_EVENTS: readonly SimEvent[] = Object.freeze([]);
const ZERO_POINT: Point2D = Object.freeze({ x: 0, y: 0 });
const CODEX_BUTTON_FALLBACK_POS: Point2D = Object.freeze({ x: 1096, y: 24 });

const NO_RELIC_DOWNSIDE_MARKERS: ReadonlySet<string> = new Set([
  '无',
  '无代价',
  '无额外代价',
  '暂无',
  '暂无代价',
  '无负效',
  '无负面效果',
  '无副作用',
  '—',
  '-',
  'none',
  'n/a',
]);

type BackRowSnipeSkillLike = Pick<SkillSlotView, 'name' | 'rowTarget'> & {
  readonly keyHint?: string;
  readonly key?: string;
};

const BACK_ROW_SNIPE_KEYS_CACHE = new WeakMap<
  ReadonlyArray<BackRowSnipeSkillLike>,
  BackRowSnipeSnapshotEntry
>();
let lastBackRowSnipeSkillsRef: ReadonlyArray<BackRowSnipeSkillLike> | null = null;
let lastBackRowSnipeKeysResult: readonly string[] = EMPTY_STRING_ARRAY;
let lastBackRowSnipeSnap: BackRowSnipeSnapshotEntry | null = null;

const MAX_BACK_ROW_SNIPE_SCAN = 64;

export function resolveBackRowSnipeKeys(
  activeSkills: ReadonlyArray<BackRowSnipeSkillLike> | undefined,
  cacheResult = true,
): readonly string[] {
  let rawLen: unknown;
  try {
    if (!Array.isArray(activeSkills)) return EMPTY_STRING_ARRAY;
    rawLen = activeSkills.length;
  } catch {
    if (activeSkills !== null && typeof activeSkills === 'object') {
      evictBackRowSnipeCache(activeSkills);
    }
    return EMPTY_STRING_ARRAY;
  }
  if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
    return EMPTY_STRING_ARRAY;
  }
  if (cacheResult) {
    if (lastBackRowSnipeSkillsRef === activeSkills && lastBackRowSnipeSnap !== null) {
      if (isBackRowSnipeSnapshotValid(activeSkills, rawLen, lastBackRowSnipeSnap)) {
        return lastBackRowSnipeKeysResult;
      }
    } else {
      const cached = BACK_ROW_SNIPE_KEYS_CACHE.get(activeSkills);
      if (cached !== undefined && isBackRowSnipeSnapshotValid(activeSkills, rawLen, cached)) {
        lastBackRowSnipeSkillsRef = activeSkills;
        lastBackRowSnipeKeysResult = cached.result;
        lastBackRowSnipeSnap = cached;
        return cached.result;
      }
    }
  }
  return scanBackRowSnipeKeys(activeSkills, rawLen, cacheResult);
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
  hp: number;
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
  hp: 1,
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
  hp: 1,
  maxHp: 1,
  weakness: 0,
  statuses: undefined,
  clanTelemetry: undefined,
  animTimeSec: 0,
  reducedMotion: false,
  reducedStimulus: false,
  layer: 'overlay',
};


const MAX_SAME_BEAT_HEAL_SFX = 2;
const EMPTY_PARTY_MEMBERS: readonly never[] = Object.freeze([]);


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
  playerRenderX: number;
  playerRenderY: number;
} = {
  skipPlayerToken: false,
  cameraX: 0,
  cameraY: 0,
  playerRenderX: 0,
  playerRenderY: 0,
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


export interface ExploreSceneOptions {
  readonly uiContainer?: HTMLElement;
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
  readonly disengageGraceSteps?: number;
}

const EMPTY_STAGE_ENCOUNTER_SPRITES: readonly StageEncounterSprite[] = Object.freeze([]);

export const ENCOUNTER_STATUS_PILL_HEIGHT = 20;
export const ENCOUNTER_STATUS_PILL_TOP_SAFE_Y = HUD_BANDS.stageRect.y;
export const ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN = 154;
export const ENCOUNTER_STATUS_PILL_VERTICAL_GAP = 3;


export interface ChaserStatusBadgeRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface EncounterStatusBadgeSlot extends ChaserStatusBadgeRect {
  label: string;
  chasing: boolean;
  disengaged: boolean;
  cx: number;
}

const MAX_CHASER_BADGES = 64;
const MAX_CHASER_BADGE_SCAN = 128;
let chaserBadgeScratch: ChaserBadgeScratch | null = null;

/**
 * [R75-Play-7] Zero-GC deterministic vertical de-overlap for visible explore
 * chaser / boss status badges.
 *
 * - Mutates `badges[0..count-1].y` in place (and sanitizes non-finite fields so
 *   malformed entries never propagate `NaN` or corrupt valid badges).
 * - Preserves exact `(x, y)` (0px drift) for single or already disjoint badges
 *   within `[safeMinY, safeMaxY]`.
 * - Processes badges in strict deterministic order `(y, x, id, origIndex)` via
 *   in-place insertion sort over reusable capped `Int32Array`/`Float64Array` buffers.
 * - Resolves collisions with minimum-displacement vertical shift (tie-breaking
 *   upward above encounter sprites), strictly clamped within `[safeMinY, safeMaxY]`,
 *   with opposite-direction and 0px-gap fallback near viewport edges.
 */
export function deoverlapChaserStatusBadges(
  badges: ArrayLike<ChaserStatusBadgeRect | null | undefined> | null | undefined,
  count?: number,
  topHudSafeY: number = ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
  maxTopY: number = VIEWPORT.height - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN,
  verticalGap: number = ENCOUNTER_STATUS_PILL_VERTICAL_GAP,
): number {
  if (badges == null || (typeof badges !== 'object' && typeof badges !== 'function')) {
    return 0;
  }
  let rawLenProp: unknown;
  try {
    rawLenProp = badges.length;
  } catch {
    return 0;
  }
  const rawLen =
    typeof rawLenProp === 'number' && Number.isFinite(rawLenProp)
      ? Math.max(0, Math.floor(rawLenProp))
      : 0;
  const requestedCount =
    count === undefined
      ? rawLen
      : typeof count === 'number' && Number.isFinite(count)
        ? Math.max(0, Math.min(rawLen, Math.floor(count)))
        : 0;
  if (requestedCount <= 0) {
    return 0;
  }
  const scanLimit = requestedCount > MAX_CHASER_BADGE_SCAN ? MAX_CHASER_BADGE_SCAN : requestedCount;
  const safeMinY = Number.isFinite(topHudSafeY)
    ? Math.max(0, Math.ceil(topHudSafeY))
    : ENCOUNTER_STATUS_PILL_TOP_SAFE_Y;
  const fallbackMaxY = Math.max(safeMinY, VIEWPORT.height - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN);
  const safeMaxY = Number.isFinite(maxTopY) ? Math.max(safeMinY, Math.floor(maxTopY)) : fallbackMaxY;
  const safeGap =
    Number.isFinite(verticalGap) && verticalGap >= 0
      ? Math.round(verticalGap)
      : ENCOUNTER_STATUS_PILL_VERTICAL_GAP;

  const { order, cluster, mark, backup, xs, ys, ws, hs, ids, slots } = ensureChaserBadgeScratch();
  let validCount = 0;
  try {
    for (let i = 0; i < scanLimit && validCount < MAX_CHASER_BADGES; i += 1) {
      let hasOwn = false;
      try { hasOwn = Object.prototype.hasOwnProperty.call(badges, i); } catch { return 0; }
      if (!hasOwn) continue;
      let rawSlot: unknown;
      try { rawSlot = badges[i]; } catch { continue; }
      if (rawSlot == null || typeof rawSlot !== 'object') continue;
      let rawX: unknown;
      let rawY: unknown;
      let rawW: unknown;
      let rawH: unknown;
      let rawId: unknown;
      try {
        if (Array.isArray(rawSlot)) continue;
        const rec = rawSlot as ChaserStatusBadgeRect;
        rawX = rec.x;
        rawY = rec.y;
        rawW = rec.width;
        rawH = rec.height;
        rawId = rec.id;
      } catch {
        continue;
      }
      const slot = rawSlot as ChaserStatusBadgeRect;
      const sx = typeof rawX === 'number' && Number.isFinite(rawX) ? rawX : VIEWPORT.safePadding;
      const sw = typeof rawW === 'number' && Number.isFinite(rawW) && rawW >= 0 ? rawW : 0;
      const sh =
        typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0
          ? rawH
          : ENCOUNTER_STATUS_PILL_HEIGHT;
      const sy =
        typeof rawY !== 'number' || !Number.isFinite(rawY)
          ? safeMinY
          : rawY < safeMinY
            ? safeMinY
            : rawY > safeMaxY
              ? safeMaxY
              : rawY;
      if (sx !== rawX) { try { slot.x = sx; } catch { /* read-only */ } }
      if (sw !== rawW) { try { slot.width = sw; } catch { /* read-only */ } }
      if (sh !== rawH) { try { slot.height = sh; } catch { /* read-only */ } }
      if (sy !== rawY) { try { slot.y = sy; } catch { /* read-only */ } }
      slots[validCount] = slot;
      xs[validCount] = sx;
      ys[validCount] = sy;
      ws[validCount] = sw;
      hs[validCount] = sh;
      ids[validCount] = typeof rawId === 'string' ? rawId : '';
      order[validCount] = validCount;
      validCount += 1;
    }

    if (validCount <= 1) return validCount;

    for (let i = 1; i < validCount; i += 1) {
      const keyIdx = order[i]!;
      const keyY = ys[keyIdx]!;
      const keyX = xs[keyIdx]!;
      const keyId = ids[keyIdx]!;
      let j = i - 1;
      while (j >= 0) {
        const cmpIdx = order[j]!;
        let cmp = ys[cmpIdx]! - keyY;
        if (cmp === 0) {
          cmp = xs[cmpIdx]! - keyX;
          if (cmp === 0) {
            const cmpId = ids[cmpIdx]!;
            cmp = cmpId !== keyId ? (cmpId < keyId ? -1 : 1) : cmpIdx - keyIdx;
          }
        }
        if (cmp <= 0) break;
        order[j + 1] = cmpIdx;
        j -= 1;
      }
      order[j + 1] = keyIdx;
    }

    for (let i = 1; i < validCount; i += 1) {
      const curIdx = order[i]!;
      const curX = xs[curIdx]!;
      const curW = ws[curIdx]!;
      const curH = hs[curIdx]!;
      const curRight = curX + curW;
      const desiredY = ys[curIdx]!;
      if (curW <= 0) continue;

      let hasCollision = false;
      for (let j = 0; j < i; j += 1) {
        const p = order[j]!;
        if (
          ws[p]! > 0 &&
          curX < xs[p]! + ws[p]! &&
          xs[p]! < curRight &&
          desiredY < ys[p]! + hs[p]! &&
          ys[p]! < desiredY + curH
        ) {
          hasCollision = true;
          break;
        }
      }
      if (!hasCollision) continue;

      let resolvedY = desiredY;
      let found = false;
      for (let pass = 0; pass < 2; pass += 1) {
        const gap = pass === 0 ? safeGap : 0;
        if (pass === 1 && safeGap === 0) break;

        let upY = desiredY;
        let upMoved = true;
        let upIter = 0;
        while (upMoved && upIter <= i + 1) {
          upMoved = false;
          upIter += 1;
          for (let j = 0; j < i; j += 1) {
            const p = order[j]!;
            if (
              ws[p]! > 0 &&
              curX < xs[p]! + ws[p]! &&
              xs[p]! < curRight &&
              upY < ys[p]! + hs[p]! &&
              ys[p]! < upY + curH
            ) {
              const candidate = ys[p]! - curH - gap;
              if (candidate < upY) {
                upY = candidate;
                upMoved = true;
              }
            }
          }
          if (upY < safeMinY) break;
        }
        const upValid = !upMoved && upY >= safeMinY && upY <= safeMaxY;

        let downY = desiredY;
        let downMoved = true;
        let downIter = 0;
        while (downMoved && downIter <= i + 1) {
          downMoved = false;
          downIter += 1;
          for (let j = 0; j < i; j += 1) {
            const p = order[j]!;
            if (
              ws[p]! > 0 &&
              curX < xs[p]! + ws[p]! &&
              xs[p]! < curRight &&
              downY < ys[p]! + hs[p]! &&
              ys[p]! < downY + curH
            ) {
              const candidate = ys[p]! + hs[p]! + gap;
              if (candidate > downY) {
                downY = candidate;
                downMoved = true;
              }
            }
          }
          if (downY > safeMaxY) break;
        }
        const downValid = !downMoved && downY >= safeMinY && downY <= safeMaxY;

        if (upValid && downValid) {
          resolvedY = desiredY - upY <= downY - desiredY ? upY : downY;
          found = true;
          break;
        }
        if (upValid) { resolvedY = upY; found = true; break; }
        if (downValid) { resolvedY = downY; found = true; break; }
      }

      if (found) {
        ys[curIdx] = resolvedY;
      } else {
        for (let m = 0; m <= i; m += 1) mark[m] = 0;
        mark[i] = 1;
        cluster[0] = curIdx;
        let clusterCount = 1;
        for (let head = 0; head < clusterCount; head += 1) {
          const r = cluster[head]!;
          if (ws[r]! <= 0) continue;
          const refX = xs[r]!;
          const refRight = refX + ws[r]!;
          for (let m = 0; m <= i; m += 1) {
            if (mark[m] !== 0) continue;
            const c = order[m]!;
            if (ws[c]! > 0 && refX < xs[c]! + ws[c]! && xs[c]! < refRight) {
              mark[m] = 1;
              cluster[clusterCount] = c;
              clusterCount += 1;
            }
          }
        }

        for (let a = 1; a < clusterCount; a += 1) {
          const keyIdx = cluster[a]!;
          const keyY = ys[keyIdx]!;
          const keyX = xs[keyIdx]!;
          const keyId = ids[keyIdx]!;
          let b = a - 1;
          while (b >= 0) {
            const cmpIdx = cluster[b]!;
            let cmp = ys[cmpIdx]! - keyY;
            if (cmp === 0) {
              cmp = xs[cmpIdx]! - keyX;
              if (cmp === 0) {
                const cmpId = ids[cmpIdx]!;
                cmp = cmpId !== keyId ? (cmpId < keyId ? -1 : 1) : cmpIdx - keyIdx;
              }
            }
            if (cmp <= 0) break;
            cluster[b + 1] = cmpIdx;
            b -= 1;
          }
          cluster[b + 1] = keyIdx;
        }

        for (let k = 0; k < clusterCount; k += 1) backup[k] = ys[cluster[k]!]!;

        let compacted = false;
        for (let pass = 0; pass < 2; pass += 1) {
          const gap = pass === 0 ? safeGap : 0;
          if (pass === 1) {
            if (safeGap === 0) break;
            for (let k = 0; k < clusterCount; k += 1) ys[cluster[k]!] = backup[k]!;
          }

          for (let k = 0; k < clusterCount; k += 1) {
            const idx = cluster[k]!;
            let y = ys[idx]! < safeMinY ? safeMinY : ys[idx]!;
            const sx = xs[idx]!;
            const sRight = sx + ws[idx]!;
            for (let p = 0; p < k; p += 1) {
              const pIdx = cluster[p]!;
              if (sx < xs[pIdx]! + ws[pIdx]! && xs[pIdx]! < sRight) {
                const minAllowed = ys[pIdx]! + hs[pIdx]! + gap;
                if (y < minAllowed) y = minAllowed;
              }
            }
            ys[idx] = y;
          }

          for (let k = clusterCount - 1; k >= 0; k -= 1) {
            const idx = cluster[k]!;
            let y = ys[idx]! > safeMaxY ? safeMaxY : ys[idx]!;
            const sx = xs[idx]!;
            const sRight = sx + ws[idx]!;
            const sh = hs[idx]!;
            for (let p = k + 1; p < clusterCount; p += 1) {
              const nIdx = cluster[p]!;
              if (sx < xs[nIdx]! + ws[nIdx]! && xs[nIdx]! < sRight) {
                const maxAllowed = ys[nIdx]! - sh - gap;
                if (y > maxAllowed) y = maxAllowed;
              }
            }
            ys[idx] = y;
          }

          let valid = true;
          for (let k = 0; k < clusterCount; k += 1) {
            const aIdx = cluster[k]!;
            const ay = ys[aIdx]!;
            if (ay < safeMinY || ay > safeMaxY) { valid = false; break; }
            const ax = xs[aIdx]!;
            const aRight = ax + ws[aIdx]!;
            const aBot = ay + hs[aIdx]!;
            for (let p = k + 1; p < clusterCount; p += 1) {
              const bIdx = cluster[p]!;
              if (
                ax < xs[bIdx]! + ws[bIdx]! &&
                xs[bIdx]! < aRight &&
                ay < ys[bIdx]! + hs[bIdx]! &&
                ys[bIdx]! < aBot
              ) {
                valid = false;
                break;
              }
            }
            if (!valid) break;
          }
          if (valid) { compacted = true; break; }
        }

        if (!compacted) {
          for (let k = 0; k < clusterCount; k += 1) {
            const restoredY = backup[k]!;
            ys[cluster[k]!] = Number.isFinite(restoredY)
              ? clamp(restoredY, safeMinY, safeMaxY)
              : safeMinY;
          }
        }
      }
    }

    for (let k = 0; k < validCount; k += 1) {
      const target = slots[k]!;
      const resolvedY = ys[k]!;
      try {
        if (target.y !== resolvedY) target.y = resolvedY;
      } catch {
        // Ignore frozen/read-only/throwing-setter badge objects.
      }
    }
    return validCount;
  } finally {
    for (let k = 0; k < validCount; k += 1) {
      slots[k] = null;
      ids[k] = '';
    }
  }
}

interface PositionedBattleUnit {
  readonly unit: UnitView;
  readonly slotIndex: number;
  readonly pos: Point2D;
  readonly size: number;
  readonly isFront: boolean;
}

const STAGE_TEXTURE_KEY = 'nightcodex-stage';

interface DirectCanvasEventTargetLike {
  readonly width: number;
  readonly height: number;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

interface DirectCanvasRendererLike {
  readonly type: number;
  readonly config?: object | null;
  readonly gameCanvas?: DirectCanvasEventTargetLike | null;
  readonly gameContext?: unknown;
}

function isCanvas2DContextLike(value: unknown): value is CanvasRenderingContext2D {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<CanvasRenderingContext2D>;
  return (
    typeof candidate.fillRect === 'function' &&
    typeof candidate.save === 'function' &&
    typeof candidate.restore === 'function' &&
    typeof candidate.setTransform === 'function'
  );
}

function hasCreatureDrawCanvasPrimitives(value: unknown): value is CanvasRenderingContext2D {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<CanvasRenderingContext2D>;
  return (
    typeof candidate.save === 'function' &&
    typeof candidate.restore === 'function' &&
    typeof candidate.translate === 'function' &&
    typeof candidate.scale === 'function' &&
    typeof candidate.rotate === 'function' &&
    typeof candidate.beginPath === 'function' &&
    typeof candidate.moveTo === 'function' &&
    typeof candidate.lineTo === 'function' &&
    typeof candidate.closePath === 'function' &&
    typeof candidate.arc === 'function' &&
    typeof candidate.fill === 'function' &&
    typeof candidate.stroke === 'function'
  );
}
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
const MAX_PLAYER_ACTIVE_SKILL_SLOTS = 3;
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
const RELIC_SYNERGY_TAG_ORDER = [
  'corrode',
  'ember',
  'echo',
  'seal',
  'bond',
  'breaker',
  'sustain',
  'burst',
] as const;
const RELIC_SYNERGY_TAG_INDEX_BY_NAME: Readonly<Record<string, number>> = Object.freeze({
  corrode: 0,
  ember: 1,
  echo: 2,
  seal: 3,
  bond: 4,
  breaker: 5,
  sustain: 6,
  burst: 7,
});
const MAX_TRAIL_POINTS = 6;
const STAGE_FRAME_INTERVAL_SEC = 1 / 24;
const MAX_DELTA_SEC = 0.05;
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
const WARMUP_ALL_CLAN_SPECS: readonly CreatureRenderSpec[] = [
  { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood', facing: 'left' },
  { speciesId: 'seal_stele', clan: 'seal', element: 'earth', facing: 'left', isBoss: true },
  { speciesId: 'echo_eave', clan: 'echo', element: 'metal', facing: 'right' },
  { speciesId: 'ember_candle', clan: 'ember', element: 'fire', facing: 'right' },
];
const WARMUP_ELEMENT_IDS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const GPU_WARMUP_CANVAS_START_STAGE = 4;
const GPU_WARMUP_TOTAL_STAGES = 27;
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

function shouldClearSaveNoticeAfterStep(
  saveWriteFailed: boolean,
  saveNotice: SaveNoticeView | null | undefined,
  prevState: RunState,
  nextState: RunState,
): boolean {
  if (saveWriteFailed || saveNotice == null) {
    return false;
  }
  if (saveNotice.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
    return true;
  }
  if (saveNotice.tone !== 'saved') {
    return false;
  }
  const nextDispatchEvents = Array.isArray(nextState.lastEvents) ? nextState.lastEvents : null;
  const isNoOpStep =
    nextState === prevState ||
    nextState.tick <= prevState.tick ||
    (nextState.phase === prevState.phase &&
      nextState.floor === prevState.floor &&
      nextDispatchEvents !== null &&
      nextDispatchEvents.length > 0 &&
      nextDispatchEvents.every(
        (ev) => ev != null && (ev.type === 'move_blocked' || ev.type === 'action_ignored'),
      ));
  return !isNoOpStep;
}


function resolvePreviewScenario(): PreviewScenario | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return parsePreviewScenario(window.location.search);
}

export function parseFloorThemeModeQuery(search: string): boolean {
  if (typeof search !== 'string' || search.length === 0) {
    return false;
  }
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
  if (typeof search !== 'string' || search.length === 0) {
    return false;
  }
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

function isNonElementDomNode(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) {
    return true;
  }
  try {
    if (typeof document !== 'undefined' && document !== null && node === document) {
      return true;
    }
  } catch {
    // Ignore restricted document access.
  }
  try {
    const nodeType = (node as { readonly nodeType?: unknown }).nodeType;
    return typeof nodeType === 'number' && nodeType !== 1;
  } catch {
    return false;
  }
}

function getNextParentDomNode(node: unknown): unknown {
  if (node === null || node === undefined || typeof node !== 'object') {
    return null;
  }
  const candidate = node as {
    readonly parentElement?: unknown;
    readonly parentNode?: unknown;
  };
  try {
    const parentEl = candidate.parentElement;
    if (parentEl !== undefined && parentEl !== null) {
      return parentEl;
    }
  } catch {
    // Fall through to parentNode if parentElement getter throws.
  }
  try {
    return candidate.parentNode ?? null;
  } catch {
    return null;
  }
}

function safeClosestDomNode(el: unknown, selector: string): unknown {
  if (el === null || el === undefined || typeof el !== 'object') {
    return null;
  }
  try {
    const fn = (el as { readonly closest?: unknown }).closest;
    if (typeof fn !== 'function') {
      return null;
    }
    return (fn as (sel: string) => unknown).call(el, selector) ?? null;
  } catch {
    return null;
  }
}

function safeGetDomAttr(el: unknown, name: string): string | null {
  if (el === null || el === undefined || typeof el !== 'object') {
    return null;
  }
  try {
    const fn = (el as { readonly getAttribute?: unknown }).getAttribute;
    if (typeof fn !== 'function') {
      return null;
    }
    const value = (fn as (attr: string) => unknown).call(el, name);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function getActiveElementSafe(): EventTarget | null {
  try {
    if (typeof document === 'undefined' || document === null) {
      return null;
    }
    return (document.activeElement as EventTarget | null | undefined) ?? null;
  } catch {
    return null;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  try {
    if (typeof document !== 'undefined' && document !== null && target === document) {
      return false;
    }
  } catch {
    // Ignore restricted document access.
  }

  const MAX_ANCESTOR_HOPS = 64;

  let cur: unknown = target;
  let firstElement: unknown = null;
  let targetContentEditable = false;
  let resolvedEditable: boolean | null = null;
  let hops = 0;
  let firstParent: unknown = null;
  let seen: Set<unknown> | null = null;

  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops <= MAX_ANCESTOR_HOPS) {
    if (hops === 1) {
      if (cur === target) {
        break;
      }
      firstParent = cur;
    } else if (seen !== null) {
      if (seen.has(cur)) {
        break;
      }
      seen.add(cur);
    } else if (hops >= 2) {
      if (cur === target || cur === firstParent) {
        break;
      }
      seen = new Set<unknown>([target, firstParent, cur]);
    }

    const nonElement = isNonElementDomNode(cur);
    if (nonElement) {
      if (cur === target) {
        try {
          if ((cur as { readonly isContentEditable?: unknown }).isContentEditable === true) {
            targetContentEditable = true;
          }
        } catch {
          // Ignore throwing isContentEditable getter.
        }
      }
    } else {
      if (firstElement === null) {
        firstElement = cur;
      }
      try {
        const rawTag = (cur as { readonly tagName?: unknown }).tagName;
        const tag = typeof rawTag === 'string' ? rawTag.trim().toUpperCase() : '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          resolvedEditable = true;
          break;
        }
      } catch {
        // Continue checking contenteditable attribute independently.
      }

      const ceAttr = safeGetDomAttr(cur, 'contenteditable');
      if (ceAttr !== null) {
        const norm = ceAttr.trim().toLowerCase();
        if (norm === '' || norm === 'true' || norm === 'plaintext-only') {
          resolvedEditable = true;
          break;
        }
        if (norm === 'false') {
          resolvedEditable = false;
          break;
        }
      }

      try {
        if ((cur as { readonly isContentEditable?: unknown }).isContentEditable === true) {
          resolvedEditable = true;
          break;
        }
      } catch {
        // Ignore throwing isContentEditable getter.
      }
    }

    const next = getNextParentDomNode(cur);
    if (next === cur) {
      break;
    }
    cur = next;
    hops += 1;
  }

  if (resolvedEditable === null && firstElement !== null) {
    const nearestCe = safeClosestDomNode(
      firstElement,
      '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable="false"]',
    );
    if (nearestCe !== null && nearestCe !== undefined) {
      const nearestAttr = safeGetDomAttr(nearestCe, 'contenteditable');
      if (nearestAttr !== null) {
        const norm = nearestAttr.trim().toLowerCase();
        resolvedEditable = norm === '' || norm === 'true' || norm === 'plaintext-only';
      } else {
        try {
          resolvedEditable =
            (nearestCe as { readonly isContentEditable?: unknown }).isContentEditable === true;
        } catch {
          resolvedEditable = false;
        }
      }
    }
  }

  const isEditable = resolvedEditable !== null ? resolvedEditable : targetContentEditable;
  if (!isEditable) {
    return false;
  }

  // [R120-2][R124-5]: Reject detached or hidden editable targets (including hidden="until-found"
  // string properties, disconnected ancestors, deep ancestor chains up to 64 hops, and Text nodes
  // inside hidden contenteditable containers) so stale focus never deadlocks keyboard controls.
  try {
    if ((target as { readonly isConnected?: unknown }).isConnected === false) {
      return false;
    }
  } catch {
    // Ignore restricted/throwing isConnected getter on stubs.
  }

  if (firstElement === null && isNonElementDomNode(target)) {
    let elCur: unknown = getNextParentDomNode(target);
    let elHops = 0;
    const elSeen = new Set<unknown>([target]);
    while (
      elCur !== null &&
      elCur !== undefined &&
      typeof elCur === 'object' &&
      elHops < MAX_ANCESTOR_HOPS
    ) {
      if (elSeen.has(elCur)) {
        break;
      }
      elSeen.add(elCur);
      if (!isNonElementDomNode(elCur)) {
        firstElement = elCur;
        break;
      }
      elCur = getNextParentDomNode(elCur);
      elHops += 1;
    }
  }

  const inspectNode = (firstElement ?? target) as {
    readonly isConnected?: unknown;
    readonly hidden?: unknown;
  };
  try {
    if (typeof document !== 'undefined' && document !== null && inspectNode === document) {
      return false;
    }
  } catch {
    // Ignore restricted document access.
  }
  if (safeClosestDomNode(inspectNode, '[hidden]') != null) {
    return false;
  }

  let docBody: unknown = null;
  let docElement: unknown = null;
  try {
    if (typeof document !== 'undefined' && document !== null) {
      docBody = document.body ?? null;
      docElement = document.documentElement ?? null;
    }
  } catch {
    // Ignore restricted document root getters on stubs.
  }

  let visCur: unknown = inspectNode;
  let visHops = 0;
  let visFirstParent: unknown = null;
  let visSeen: Set<unknown> | null = null;
  while (
    visCur !== null &&
    visCur !== undefined &&
    typeof visCur === 'object' &&
    visHops <= MAX_ANCESTOR_HOPS
  ) {
    if (visHops === 1) {
      if (visCur === inspectNode) {
        break;
      }
      visFirstParent = visCur;
    } else if (visSeen !== null) {
      if (visSeen.has(visCur)) {
        break;
      }
      visSeen.add(visCur);
    } else if (visHops >= 2) {
      if (visCur === inspectNode || visCur === visFirstParent) {
        break;
      }
      visSeen = new Set<unknown>([inspectNode, visFirstParent, visCur]);
    }
    if (visCur !== inspectNode && isNonElementDomNode(visCur)) {
      // Stop before Document / DocumentFragment so Document.hidden (Page Visibility API) is never misread.
      break;
    }
    const isDocRootElement =
      (docBody !== null && visCur === docBody) ||
      (docElement !== null && visCur === docElement);
    if (!isDocRootElement) {
      try {
        if ((visCur as { readonly isConnected?: unknown }).isConnected === false) {
          return false;
        }
      } catch {
        // Ignore restricted/throwing isConnected getter on stubs.
      }
    }
    try {
      const rawHidden = (visCur as { readonly hidden?: unknown }).hidden;
      if (rawHidden === true || (typeof rawHidden === 'string' && rawHidden.length > 0)) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing hidden getter on stubs.
    }
    if (safeGetDomAttr(visCur, 'hidden') !== null) {
      return false;
    }
    const nextVis = getNextParentDomNode(visCur);
    if (nextVis === visCur) {
      break;
    }
    visCur = nextVis;
    visHops += 1;
  }

  return true;
}

function isInteractiveKeyTarget(target: EventTarget | null): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  try {
    if (
      typeof HTMLButtonElement === 'function' &&
      target instanceof HTMLButtonElement &&
      target.tagName === 'BUTTON'
    ) {
      return true;
    }
  } catch {
    // Guard hostile/cross-realm HTMLButtonElement [Symbol.hasInstance] or getters.
  }
  try {
    if (typeof HTMLElement === 'function' && target instanceof HTMLElement) {
      const tag = typeof target.tagName === 'string' ? target.tagName.trim().toUpperCase() : '';
      if (tag === 'BUTTON' || tag === 'A' || safeGetDomAttr(target, 'role') === 'button') {
        return true;
      }
      if (typeof target.tabIndex === 'number' && target.tabIndex >= 0) {
        return true;
      }
    }
  } catch {
    // Guard hostile/cross-realm HTMLElement [Symbol.hasInstance] or getters.
  }
  return false;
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
export const BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC = 0.032;
export const BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_REDUCED_SEC = 0.03;
export const BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_SEC = 0.045;
export const BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_REDUCED_SEC = 0.04;
export const BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_SEC = 0.135;
export const BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_REDUCED_SEC = 0.04;
export const BATTLE_ENTRANCE_NON_BOSS_CONFIRM_BUFFER_MS = 250;

export type BufferedBattleEntranceAction =
  | { readonly kind: 'skill'; readonly skillIndex: number }
  | { readonly kind: 'switch'; readonly memberIndex: number }
  | { readonly kind: 'pact'; readonly codexOnly?: boolean }
  | { readonly kind: 'flee' }
  | { readonly kind: 'tab' };


function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}


interface ResolvedBattleUnits {
  readonly allies: readonly PositionedBattleUnit[];
  readonly foes: readonly PositionedBattleUnit[];
  readonly primaryFoe: UnitView | null;
}

interface BackFoeMiniLayout {
  readonly headerText: string;
  readonly intentText: string;
  readonly pillW: number;
  readonly pillH: number;
  readonly emblemInOwnRow: boolean;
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


const MAX_BACK_FOE_MINI_LAYOUT_CACHE = 8;
const MAX_STAGE_TEXT_WIDTH_CACHE = 256;

let lastResolvedBattleRef: BattleView | null = null;
let lastResolvedBattleUnits: ResolvedBattleUnits | null = null;
let lastResolvedBattleSnap: BattleUnitsSnapshot | null = null;

const BACKDROP_VIEWPORT_OPTS = Object.freeze({ skipPlayerToken: true });

// Pre-computed battle stage depth veil, dueling dais, plinth, faction rim & roamer cushion styles
// (all derived once from registered PALETTE tokens for zero per-frame withAlpha() or cache churn).
const SETTLEMENT_VEIL_FILL = withAlpha(PALETTE.bgAbyss, 0.78);


function zeroCanvasSafe(canvas: HTMLCanvasElement | null | undefined): void {
  if (canvas == null) {
    return;
  }
  try {
    canvas.width = 0;
  } catch {
    // Ignore cleanup errors on hostile/read-only canvas stubs
  }
  try {
    canvas.height = 0;
  } catch {
    // Ignore cleanup errors on hostile/read-only canvas stubs
  }
}

function hasStaticTileOffscreenPrimitives(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx == null || typeof ctx !== 'object') {
    return false;
  }
  const c = ctx as Partial<CanvasRenderingContext2D>;
  return (
    typeof c.save === 'function' &&
    typeof c.restore === 'function' &&
    typeof c.beginPath === 'function' &&
    typeof c.moveTo === 'function' &&
    typeof c.lineTo === 'function' &&
    typeof c.closePath === 'function' &&
    typeof c.arc === 'function' &&
    typeof c.stroke === 'function' &&
    typeof c.fill === 'function' &&
    typeof c.fillRect === 'function' &&
    typeof c.strokeRect === 'function' &&
    typeof c.translate === 'function' &&
    typeof c.scale === 'function'
  );
}

function hasSpotlightOffscreenPrimitives(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx == null || typeof ctx !== 'object') {
    return false;
  }
  const c = ctx as Partial<CanvasRenderingContext2D>;
  return (
    typeof c.save === 'function' &&
    typeof c.restore === 'function' &&
    typeof c.fillRect === 'function' &&
    typeof c.beginPath === 'function' &&
    typeof c.fill === 'function' &&
    typeof c.stroke === 'function' &&
    (typeof c.ellipse === 'function' ||
      (typeof c.translate === 'function' &&
        typeof c.scale === 'function' &&
        typeof c.arc === 'function'))
  );
}

const MAX_CONSECUTIVE_OFFSCREEN_FAILURES = 5;
const BOSS_ULT_REDUCED_STIMULUS_DELAY_CAP_MS = 280;

interface OffscreenBakeCircuitBreaker {
  factory: unknown;
  failures: number;
}

function isOffscreenBreakerTripped(
  breaker: OffscreenBakeCircuitBreaker | null | undefined,
  factory: unknown,
): boolean {
  if (breaker == null) {
    return false;
  }
  if (breaker.factory !== factory) {
    breaker.factory = factory;
    breaker.failures = 0;
    return false;
  }
  const failures =
    typeof breaker.failures === 'number' && Number.isFinite(breaker.failures)
      ? breaker.failures
      : 0;
  return failures >= MAX_CONSECUTIVE_OFFSCREEN_FAILURES;
}

function recordOffscreenBreakerSuccess(
  breaker: OffscreenBakeCircuitBreaker | null | undefined,
  factory: unknown,
): void {
  if (breaker == null) {
    return;
  }
  breaker.factory = factory;
  breaker.failures = 0;
}

function recordOffscreenBreakerFailure(
  breaker: OffscreenBakeCircuitBreaker | null | undefined,
  factory: unknown,
): void {
  if (breaker == null) {
    return;
  }
  if (breaker.factory !== factory) {
    breaker.factory = factory;
    breaker.failures = 1;
    return;
  }
  const failures =
    typeof breaker.failures === 'number' && Number.isFinite(breaker.failures)
      ? breaker.failures
      : 0;
  if (failures < MAX_CONSECUTIVE_OFFSCREEN_FAILURES) {
    breaker.failures = failures + 1;
  }
}

function resetOffscreenBreaker(breaker: OffscreenBakeCircuitBreaker | null | undefined): void {
  if (breaker == null) {
    return;
  }
  breaker.factory = null;
  breaker.failures = 0;
}

const MAX_BATTLE_UNITS_SCAN = 64;
const EMPTY_POSITIONED_BATTLE_UNITS: readonly PositionedBattleUnit[] = Object.freeze([]);
const EMPTY_RESOLVED_BATTLE_UNITS: ResolvedBattleUnits = Object.freeze({
  allies: EMPTY_POSITIONED_BATTLE_UNITS,
  foes: EMPTY_POSITIONED_BATTLE_UNITS,
  primaryFoe: null,
});

interface ChaserBadgeScratch {
  readonly order: Int32Array;
  readonly cluster: Int32Array;
  readonly mark: Uint8Array;
  readonly backup: Float64Array;
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly ws: Float64Array;
  readonly hs: Float64Array;
  readonly ids: string[];
  readonly slots: Array<ChaserStatusBadgeRect | null>;
}

function ensureChaserBadgeScratch(): ChaserBadgeScratch {
  if (chaserBadgeScratch === null) {
    chaserBadgeScratch = {
      order: new Int32Array(MAX_CHASER_BADGES),
      cluster: new Int32Array(MAX_CHASER_BADGES),
      mark: new Uint8Array(MAX_CHASER_BADGES),
      backup: new Float64Array(MAX_CHASER_BADGES),
      xs: new Float64Array(MAX_CHASER_BADGES),
      ys: new Float64Array(MAX_CHASER_BADGES),
      ws: new Float64Array(MAX_CHASER_BADGES),
      hs: new Float64Array(MAX_CHASER_BADGES),
      ids: [],
      slots: [],
    };
  }
  return chaserBadgeScratch;
}

function resetChaserBadgeScratch(): void {
  chaserBadgeScratch = null;
}

interface BackRowSnipeSnapshotEntry {
  readonly result: readonly string[];
  readonly rawLen: number;
  readonly scanLen: number;
  readonly slots: readonly unknown[];
}

const SNIPE_SLOT_HOLE = Symbol('snipe_slot_hole');
const SNIPE_UNREAD = Symbol('snipe_unread');
const BATTLE_SLOT_HOLE = Symbol('battle_slot_hole');

function scanBackRowSnipeKeys(
  activeSkills: ReadonlyArray<BackRowSnipeSkillLike>,
  rawLen: number,
  cacheResult: boolean,
): readonly string[] {
  const scanLen = rawLen > MAX_BACK_ROW_SNIPE_SCAN ? MAX_BACK_ROW_SNIPE_SCAN : Math.floor(rawLen);
  const slots: unknown[] | null = cacheResult ? new Array<unknown>(scanLen * 5) : null;
  const keys: string[] = [];
  let hadFault = false;
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(activeSkills, i);
    } catch {
      evictBackRowSnipeCache(activeSkills);
      return EMPTY_STRING_ARRAY;
    }
    const base = i * 5;
    if (!hasOwn) {
      if (slots !== null) {
        slots[base] = SNIPE_SLOT_HOLE;
      }
      continue;
    }
    let rawItem: unknown;
    try {
      rawItem = activeSkills[i];
    } catch {
      hadFault = true;
      continue;
    }
    if (slots !== null) {
      slots[base] = rawItem;
      slots[base + 1] = SNIPE_UNREAD;
      slots[base + 2] = SNIPE_UNREAD;
      slots[base + 3] = SNIPE_UNREAD;
      slots[base + 4] = SNIPE_UNREAD;
    }
    if (rawItem === null || (typeof rawItem !== 'object' && typeof rawItem !== 'function')) {
      continue;
    }
    let rawKey: string;
    try {
      const sk = rawItem as { rowTarget?: unknown; name?: unknown; keyHint?: unknown; key?: unknown };
      const rowTarget = sk.rowTarget;
      if (slots !== null) slots[base + 1] = rowTarget;
      if (rowTarget !== 'back') {
        const name = sk.name;
        if (slots !== null) slots[base + 2] = name;
        if (typeof name !== 'string' || !name.endsWith('·后')) continue;
      }
      const keyHint = sk.keyHint;
      if (slots !== null) slots[base + 3] = keyHint;
      const trimmedHint = typeof keyHint === 'string' ? keyHint.trim() : '';
      if (trimmedHint.length > 0) {
        rawKey = trimmedHint;
      } else {
        const key = sk.key;
        if (slots !== null) slots[base + 4] = key;
        const trimmedKey = typeof key === 'string' ? key.trim() : '';
        rawKey = trimmedKey.length > 0 ? trimmedKey : (DEFAULT_SKILL_SLOT_KEYS[i] ?? String(i + 1));
      }
    } catch {
      hadFault = true;
      continue;
    }
    if (!keys.includes(rawKey)) {
      keys.push(rawKey);
    }
  }
  try {
    if (!Array.isArray(activeSkills)) {
      evictBackRowSnipeCache(activeSkills);
      return EMPTY_STRING_ARRAY;
    }
  } catch {
    evictBackRowSnipeCache(activeSkills);
    return EMPTY_STRING_ARRAY;
  }
  const result = keys.length === 0 ? EMPTY_STRING_ARRAY : Object.freeze(keys);
  if (cacheResult) {
    if (hadFault) {
      evictBackRowSnipeCache(activeSkills);
    } else {
      const snap: BackRowSnipeSnapshotEntry = { result, rawLen, scanLen, slots: slots! };
      BACK_ROW_SNIPE_KEYS_CACHE.set(activeSkills, snap);
      lastBackRowSnipeSkillsRef = activeSkills;
      lastBackRowSnipeKeysResult = result;
      lastBackRowSnipeSnap = snap;
    }
  }
  return result;
}

interface BattleUnitsSnapshot {
  readonly rawAlliesProp: unknown;
  readonly alliesIsArray: boolean;
  readonly alliesRawLen: number;
  readonly alliesScanLen: number;
  readonly allySlotVals: readonly unknown[];
  readonly allyUnitMasks: readonly number[];
  readonly rawFoesProp: unknown;
  readonly foesIsArray: boolean;
  readonly foesRawLen: number;
  readonly foesScanLen: number;
  readonly foeSlotVals: readonly unknown[];
  readonly foeUnitMasks: readonly number[];
}

function evictBackRowSnipeCache(activeSkills: ReadonlyArray<BackRowSnipeSkillLike>): void {
  BACK_ROW_SNIPE_KEYS_CACHE.delete(activeSkills);
  if (lastBackRowSnipeSkillsRef === activeSkills) {
    lastBackRowSnipeSkillsRef = null;
    lastBackRowSnipeKeysResult = EMPTY_STRING_ARRAY;
    lastBackRowSnipeSnap = null;
  }
}

function isBackRowSnipeSnapshotValid(
  activeSkills: ReadonlyArray<BackRowSnipeSkillLike>,
  rawLen: number,
  snap: BackRowSnipeSnapshotEntry,
): boolean {
  if (!Object.is(rawLen, snap.rawLen)) {
    return false;
  }
  const slots = snap.slots;
  const scanLen = snap.scanLen;
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(activeSkills, i);
    } catch {
      return false;
    }
    const base = i * 5;
    const expItem = slots[base];
    if (!hasOwn) {
      if (expItem !== SNIPE_SLOT_HOLE) return false;
      continue;
    }
    if (expItem === SNIPE_SLOT_HOLE) return false;
    let rawItem: unknown;
    try {
      rawItem = activeSkills[i];
    } catch {
      return false;
    }
    if (!Object.is(rawItem, expItem)) return false;
    if (rawItem === null || (typeof rawItem !== 'object' && typeof rawItem !== 'function')) {
      continue;
    }
    const sk = rawItem as { rowTarget?: unknown; name?: unknown; keyHint?: unknown; key?: unknown };
    try {
      const expRow = slots[base + 1];
      if (expRow !== SNIPE_UNREAD && !Object.is(sk.rowTarget, expRow)) return false;
      const expName = slots[base + 2];
      if (expName !== SNIPE_UNREAD && !Object.is(sk.name, expName)) return false;
      const expHint = slots[base + 3];
      if (expHint !== SNIPE_UNREAD && !Object.is(sk.keyHint, expHint)) return false;
      const expKey = slots[base + 4];
      if (expKey !== SNIPE_UNREAD && !Object.is(sk.key, expKey)) return false;
    } catch {
      return false;
    }
  }
  try {
    return Array.isArray(activeSkills);
  } catch {
    return false;
  }
}

function isBattleSideSnapshotValid(
  rawSide: unknown,
  expectedIsArray: boolean,
  expectedRawLen: number,
  scanLen: number,
  slotVals: readonly unknown[],
  unitMasks: readonly number[],
  checkFoeRow: boolean,
): boolean {
  if (!expectedIsArray) {
    if (rawSide !== null && typeof rawSide === 'object') {
      try {
        if (Array.isArray(rawSide)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }
  try {
    if (!Array.isArray(rawSide) || !Object.is(rawSide.length, expectedRawLen)) {
      return false;
    }
  } catch {
    return false;
  }
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(rawSide, i);
    } catch {
      return false;
    }
    const expVal = slotVals[i];
    if (!hasOwn) {
      if (expVal !== BATTLE_SLOT_HOLE) return false;
      continue;
    }
    if (expVal === BATTLE_SLOT_HOLE) return false;
    let curVal: unknown;
    try {
      curVal = rawSide[i];
    } catch {
      return false;
    }
    if (!Object.is(curVal, expVal)) return false;
    if (curVal !== null && typeof curVal === 'object') {
      try {
        if (Array.isArray(curVal)) {
          if (unitMasks[i] !== 0) return false;
          continue;
        }
      } catch {
        return false;
      }
      const mask = unitMasks[i]!;
      if (mask !== 0) {
        const rec = curVal as Record<string, unknown>;
        try {
          if ((mask & 1) !== 0 && (rec['isActive'] === true) !== ((mask & 2) !== 0)) {
            return false;
          }
          if ((mask & 4) !== 0) {
            const rawHp = rec['hp'];
            const isLiving = typeof rawHp === 'number' && Number.isFinite(rawHp) && rawHp > 0;
            if (isLiving !== ((mask & 8) !== 0)) {
              return false;
            }
          }
          if (checkFoeRow && (mask & 16) !== 0 && (rec['row'] === 'front') !== ((mask & 32) !== 0)) {
            return false;
          }
        } catch {
          return false;
        }
      }
    }
  }
  try {
    return Array.isArray(rawSide);
  } catch {
    return false;
  }
}

function isBattleUnitsSnapshotValid(battle: BattleView, snap: BattleUnitsSnapshot): boolean {
  let curAllies: unknown;
  let curFoes: unknown;
  try {
    const rec = battle as unknown as Record<string, unknown>;
    curAllies = rec['allies'];
    curFoes = rec['foes'];
  } catch {
    return false;
  }
  if (!Object.is(curAllies, snap.rawAlliesProp) || !Object.is(curFoes, snap.rawFoesProp)) {
    return false;
  }
  if (
    !isBattleSideSnapshotValid(
      curAllies,
      snap.alliesIsArray,
      snap.alliesRawLen,
      snap.alliesScanLen,
      snap.allySlotVals,
      snap.allyUnitMasks,
      false,
    ) ||
    !isBattleSideSnapshotValid(
      curFoes,
      snap.foesIsArray,
      snap.foesRawLen,
      snap.foesScanLen,
      snap.foeSlotVals,
      snap.foeUnitMasks,
      true,
    )
  ) {
    return false;
  }
  try {
    return !Array.isArray(battle);
  } catch {
    return false;
  }
}

function safeBattleArrayInfo(arr: readonly UnitView[]): { rawLen: number; scanLen: number; fault: boolean } {
  try {
    const rawLen = arr.length;
    if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
      return { rawLen: typeof rawLen === 'number' ? rawLen : 0, scanLen: 0, fault: false };
    }
    return {
      rawLen,
      scanLen: rawLen > MAX_BATTLE_UNITS_SCAN ? MAX_BATTLE_UNITS_SCAN : Math.floor(rawLen),
      fault: false,
    };
  } catch {
    return { rawLen: 0, scanLen: 0, fault: true };
  }
}

export function resolveBattleUnits(battle: BattleView, cacheResult = true): ResolvedBattleUnits {
  if (battle == null || typeof battle !== 'object') {
    return EMPTY_RESOLVED_BATTLE_UNITS;
  }
  try {
    if (Array.isArray(battle)) {
      return EMPTY_RESOLVED_BATTLE_UNITS;
    }
  } catch {
    if (lastResolvedBattleRef === battle) {
      lastResolvedBattleRef = null;
      lastResolvedBattleUnits = null;
      lastResolvedBattleSnap = null;
    }
    return EMPTY_RESOLVED_BATTLE_UNITS;
  }
  if (
    cacheResult &&
    lastResolvedBattleRef === battle &&
    lastResolvedBattleUnits !== null &&
    lastResolvedBattleSnap !== null &&
    isBattleUnitsSnapshotValid(battle, lastResolvedBattleSnap)
  ) {
    return lastResolvedBattleUnits;
  }

  let hadFault = false;
  let rawAlliesProp: unknown;
  let alliesIsArray = false;
  let battleAllies: readonly UnitView[] = EMPTY_UNIT_VIEW_ARRAY;
  try {
    rawAlliesProp = (battle as unknown as Record<string, unknown>)['allies'];
    if (Array.isArray(rawAlliesProp)) {
      alliesIsArray = true;
      battleAllies = rawAlliesProp as readonly UnitView[];
    }
  } catch {
    hadFault = true;
  }

  let rawFoesProp: unknown;
  let foesIsArray = false;
  let battleFoes: readonly UnitView[] = EMPTY_UNIT_VIEW_ARRAY;
  try {
    rawFoesProp = (battle as unknown as Record<string, unknown>)['foes'];
    if (Array.isArray(rawFoesProp)) {
      foesIsArray = true;
      battleFoes = rawFoesProp as readonly UnitView[];
    }
  } catch {
    hadFault = true;
  }

  const allyInfo = alliesIsArray
    ? safeBattleArrayInfo(battleAllies)
    : { rawLen: 0, scanLen: 0, fault: false };
  if (allyInfo.fault) {
    hadFault = true;
  }
  const allyScanLen = allyInfo.scanLen;
  const allySlotVals: unknown[] | null = cacheResult ? new Array<unknown>(allyScanLen) : null;
  const allyUnitMasks: number[] | null = cacheResult ? new Array<number>(allyScanLen).fill(0) : null;
  const allyUnits: UnitView[] = [];
  const allySlots: number[] = [];
  let activeAllyPos = -1;
  let firstLivingAllyPos = -1;
  let firstValidAllyPos = -1;
  for (let i = 0; i < allyScanLen; i += 1) {
    let hasOwn = false;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(battleAllies, i);
    } catch {
      if (lastResolvedBattleRef === battle) {
        lastResolvedBattleRef = null;
        lastResolvedBattleUnits = null;
        lastResolvedBattleSnap = null;
      }
      return EMPTY_RESOLVED_BATTLE_UNITS;
    }
    if (!hasOwn) {
      if (allySlotVals !== null) allySlotVals[i] = BATTLE_SLOT_HOLE;
      continue;
    }
    let rawUnit: unknown;
    try {
      rawUnit = battleAllies[i];
    } catch {
      hadFault = true;
      continue;
    }
    if (allySlotVals !== null) allySlotVals[i] = rawUnit;
    if (rawUnit == null || typeof rawUnit !== 'object') {
      continue;
    }
    try {
      if (Array.isArray(rawUnit)) {
        continue;
      }
    } catch {
      hadFault = true;
      continue;
    }
    const posIdx = allyUnits.length;
    allyUnits.push(rawUnit as UnitView);
    allySlots.push(i);
    if (activeAllyPos < 0) {
      const rec = rawUnit as Record<string, unknown>;
      let isActive = false;
      try {
        isActive = rec['isActive'] === true;
      } catch {
        hadFault = true;
        continue;
      }
      let mask = 1 | (isActive ? 2 : 0);
      if (isActive) {
        activeAllyPos = posIdx;
      } else {
        if (firstValidAllyPos < 0) {
          firstValidAllyPos = posIdx;
        }
        if (firstLivingAllyPos < 0) {
          try {
            const rawHp = rec['hp'];
            const isLiving = typeof rawHp === 'number' && Number.isFinite(rawHp) && rawHp > 0;
            mask |= 4 | (isLiving ? 8 : 0);
            if (isLiving) {
              firstLivingAllyPos = posIdx;
            }
          } catch {
            hadFault = true;
          }
        }
      }
      if (allyUnitMasks !== null) allyUnitMasks[i] = mask;
    }
  }
  if (alliesIsArray) {
    let stillArr = false;
    try {
      stillArr = Array.isArray(battleAllies);
    } catch {
      stillArr = false;
    }
    if (!stillArr) {
      hadFault = true;
      allyUnits.length = 0;
      allySlots.length = 0;
    }
  }

  const allies: PositionedBattleUnit[] = [];
  if (allyUnits.length > 0) {
    const frontAllyPos =
      activeAllyPos >= 0
        ? activeAllyPos
        : firstLivingAllyPos >= 0
          ? firstLivingAllyPos
          : firstValidAllyPos;
    let allyBackIdx = 0;
    for (let k = 0; k < allyUnits.length; k += 1) {
      const unit = allyUnits[k]!;
      const slotIndex = allySlots[k]!;
      if (k === frontAllyPos) {
        allies.push(
          Object.freeze({
            unit,
            slotIndex,
            pos: BATTLE_STAGE_SLOTS.allyFront,
            size: SPRITE_SIZES.portrait,
            isFront: true,
          }),
        );
      } else {
        const slot =
          BATTLE_STAGE_SLOTS.allyBackSlots[allyBackIdx] ??
          BATTLE_STAGE_SLOTS.allyBackSlots[BATTLE_STAGE_SLOTS.allyBackSlots.length - 1];
        allyBackIdx += 1;
        if (slot !== undefined) {
          allies.push(
            Object.freeze({
              unit,
              slotIndex,
              pos: slot,
              size: BATTLE_BACK_SPRITE_SIZE,
              isFront: false,
            }),
          );
        }
      }
    }
  }

  const foeInfo = foesIsArray
    ? safeBattleArrayInfo(battleFoes)
    : { rawLen: 0, scanLen: 0, fault: false };
  if (foeInfo.fault) {
    hadFault = true;
  }
  const foeScanLen = foeInfo.scanLen;
  const foeSlotVals: unknown[] | null = cacheResult ? new Array<unknown>(foeScanLen) : null;
  const foeUnitMasks: number[] | null = cacheResult ? new Array<number>(foeScanLen).fill(0) : null;
  const foeUnits: UnitView[] = [];
  const foeSlots: number[] = [];
  let activeLivingFoePos = -1;
  let frontLivingFoePos = -1;
  let anyLivingFoePos = -1;
  let activeFoePos = -1;
  for (let i = 0; i < foeScanLen; i += 1) {
    let hasOwn = false;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(battleFoes, i);
    } catch {
      if (lastResolvedBattleRef === battle) {
        lastResolvedBattleRef = null;
        lastResolvedBattleUnits = null;
        lastResolvedBattleSnap = null;
      }
      return EMPTY_RESOLVED_BATTLE_UNITS;
    }
    if (!hasOwn) {
      if (foeSlotVals !== null) foeSlotVals[i] = BATTLE_SLOT_HOLE;
      continue;
    }
    let rawUnit: unknown;
    try {
      rawUnit = battleFoes[i];
    } catch {
      hadFault = true;
      continue;
    }
    if (foeSlotVals !== null) foeSlotVals[i] = rawUnit;
    if (rawUnit == null || typeof rawUnit !== 'object') {
      continue;
    }
    try {
      if (Array.isArray(rawUnit)) {
        continue;
      }
    } catch {
      hadFault = true;
      continue;
    }
    const posIdx = foeUnits.length;
    foeUnits.push(rawUnit as UnitView);
    foeSlots.push(i);

    if (activeLivingFoePos < 0) {
      const rec = rawUnit as Record<string, unknown>;
      let mask = 0;
      let isActive = false;
      try {
        isActive = rec['isActive'] === true;
        mask |= 1 | (isActive ? 2 : 0);
      } catch {
        hadFault = true;
        isActive = false;
      }
      let isLiving = false;
      try {
        const rawHp = rec['hp'];
        isLiving = typeof rawHp === 'number' && Number.isFinite(rawHp) && rawHp > 0;
        mask |= 4 | (isLiving ? 8 : 0);
      } catch {
        hadFault = true;
        isLiving = false;
      }
      if (isActive && isLiving) {
        activeLivingFoePos = posIdx;
      } else {
        if (isActive && activeFoePos < 0) {
          activeFoePos = posIdx;
        }
        if (isLiving) {
          if (anyLivingFoePos < 0) {
            anyLivingFoePos = posIdx;
          }
          if (frontLivingFoePos < 0) {
            let isFrontRow = false;
            try {
              isFrontRow = rec['row'] === 'front';
              mask |= 16 | (isFrontRow ? 32 : 0);
            } catch {
              hadFault = true;
              isFrontRow = false;
            }
            if (isFrontRow) {
              frontLivingFoePos = posIdx;
            }
          }
        }
      }
      if (foeUnitMasks !== null) foeUnitMasks[i] = mask;
    }
  }
  if (foesIsArray) {
    let stillArr = false;
    try {
      stillArr = Array.isArray(battleFoes);
    } catch {
      stillArr = false;
    }
    if (!stillArr) {
      hadFault = true;
      foeUnits.length = 0;
      foeSlots.length = 0;
    }
  }

  const foes: PositionedBattleUnit[] = [];
  let primaryFoe: UnitView | null = null;
  if (foeUnits.length > 0) {
    const frontFoePos =
      activeLivingFoePos >= 0
        ? activeLivingFoePos
        : frontLivingFoePos >= 0
          ? frontLivingFoePos
          : anyLivingFoePos >= 0
            ? anyLivingFoePos
            : activeFoePos >= 0
              ? activeFoePos
              : 0;
    let foeBackIdx = 0;
    for (let k = 0; k < foeUnits.length; k += 1) {
      const unit = foeUnits[k]!;
      const slotIndex = foeSlots[k]!;
      if (k === frontFoePos) {
        primaryFoe = unit;
        foes.push(
          Object.freeze({
            unit,
            slotIndex,
            pos: BATTLE_STAGE_SLOTS.foeFront,
            size: SPRITE_SIZES.portrait,
            isFront: true,
          }),
        );
      } else {
        const slot =
          BATTLE_STAGE_SLOTS.foeBackSlots[foeBackIdx] ??
          BATTLE_STAGE_SLOTS.foeBackSlots[BATTLE_STAGE_SLOTS.foeBackSlots.length - 1];
        foeBackIdx += 1;
        if (slot !== undefined) {
          foes.push(
            Object.freeze({
              unit,
              slotIndex,
              pos: slot,
              size: BATTLE_BACK_SPRITE_SIZE,
              isFront: false,
            }),
          );
        }
      }
    }
  }

  try {
    if (Array.isArray(battle)) {
      return EMPTY_RESOLVED_BATTLE_UNITS;
    }
  } catch {
    if (lastResolvedBattleRef === battle) {
      lastResolvedBattleRef = null;
      lastResolvedBattleUnits = null;
      lastResolvedBattleSnap = null;
    }
    return EMPTY_RESOLVED_BATTLE_UNITS;
  }

  const resolved: ResolvedBattleUnits =
    allies.length === 0 && foes.length === 0 && primaryFoe === null
      ? EMPTY_RESOLVED_BATTLE_UNITS
      : Object.freeze({
          allies: allies.length === 0 ? EMPTY_POSITIONED_BATTLE_UNITS : Object.freeze(allies),
          foes: foes.length === 0 ? EMPTY_POSITIONED_BATTLE_UNITS : Object.freeze(foes),
          primaryFoe,
        });
  if (cacheResult) {
    if (hadFault) {
      if (lastResolvedBattleRef === battle) {
        lastResolvedBattleRef = null;
        lastResolvedBattleUnits = null;
        lastResolvedBattleSnap = null;
      }
    } else {
      lastResolvedBattleRef = battle;
      lastResolvedBattleUnits = resolved;
      lastResolvedBattleSnap = {
        rawAlliesProp,
        alliesIsArray,
        alliesRawLen: allyInfo.rawLen,
        alliesScanLen: allyScanLen,
        allySlotVals: allySlotVals!,
        allyUnitMasks: allyUnitMasks!,
        rawFoesProp,
        foesIsArray,
        foesRawLen: foeInfo.rawLen,
        foesScanLen: foeScanLen,
        foeSlotVals: foeSlotVals!,
        foeUnitMasks: foeUnitMasks!,
      };
    }
  }
  return resolved;
}

export type { PositionedBattleUnit, ResolvedBattleUnits };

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
  traceOctagonPath(ctx, cx, cy, rx, ry, chamferX, chamferY, scaleX, scaleY, offsetY);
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
  traceDiamondPath(ctx, cx, cy, rx, ry, scaleX, scaleY, offsetY);
}


/** High-contrast neutral structural stroke (#8CA4D4) clearing true 13-model WCAG SC 1.4.11 >=3.5:1 at 1080p 1.5x bilinear (0.75 peak). */
const STAGE_HIGH_CONTRAST_BORDER = '#8CA4D4';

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
  const rx = Math.round(px);
  const ry = Math.round(pillY);
  const rw = Math.max(0, Math.round(pw) - 1);
  const rh = Math.max(0, Math.round(pillH) - 1);
  if (rw > 0 && rh > 0) {
    traceRoundedRect(ctx, rx + 0.5, ry + 0.5, rw, rh, 3);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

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

const BOSS_PHASE_TRANSITION_CLEANSE_MINOR_BY_ARCHETYPE: Readonly<
  Record<BossArchetypeId, Readonly<Partial<Record<2 | 3, boolean>>>>
> = {
  f3_abyss: { 2: true },
  f3_kiln: { 2: true },
  f3_fume: { 2: true },
  f5_warden_brazier: { 2: true, 3: true },
  f5_abyss_fume: { 2: true, 3: true },
};

function isKnownBossArchetypeId(value: string): value is BossArchetypeId {
  return Object.prototype.hasOwnProperty.call(
    BOSS_PHASE_TRANSITION_CLEANSE_MINOR_BY_ARCHETYPE,
    value,
  );
}

export function doesBossPhaseTransitionCleanseMinor(
  archetypeId: unknown,
  toPhase: unknown,
): boolean {
  if (typeof archetypeId !== 'string' || (toPhase !== 2 && toPhase !== 3)) {
    return false;
  }
  if (!isKnownBossArchetypeId(archetypeId)) {
    return false;
  }
  const transitions = BOSS_PHASE_TRANSITION_CLEANSE_MINOR_BY_ARCHETYPE[archetypeId];
  return (
    transitions !== undefined &&
    Object.prototype.hasOwnProperty.call(transitions, toPhase) &&
    transitions[toPhase] === true
  );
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
  private readonly haloTextAtlas = new HaloTextAtlas();
  private bufferedBattleEntranceAction: BufferedBattleEntranceAction | null = null;
  private battleEntranceSameFrameSkipMode: 'none' | 'normal' | 'boss' = 'none';
  private pendingPostBattleExitMoveDir: Direction | 'interact' | null = null;
  private battleTurnCadenceRemainingSec = 0;
  private battleTurnCadenceArmedSec = 0;
  private battleTurnCadenceStateKey: string | null = null;
  private deferredBattleTurnAction: DeferredBattleTurnAction | null = null;
  private lastDispatchedBattleTurnAction: DeferredBattleTurnAction | null = null;
  private lastDispatchedBattleActorUid: string | null = null;
  private lastDispatchedPactAttemptConsumed = false;
  private activeDispatchBattleTurnAction: DeferredBattleTurnAction | null = null;
  private lastHudBattleCadenceLocked = false;
  private lastHudBattleCadenceSweepParity: 'a' | 'b' = 'a';
  private battleCadenceSweepParity: 'a' | 'b' = 'b';
  private lastHudBattleEntranceSkipHintVisible = false;
  private lastHudBattleEntranceSkipHintBoss = false;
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
  private readonly encounterStatusBadgeScratch: EncounterStatusBadgeSlot[] = Array.from(
    { length: 8 },
    () => ({
      id: '',
      label: '',
      chasing: false,
      disengaged: false,
      cx: 0,
      x: 0,
      y: 0,
      width: 0,
      height: ENCOUNTER_STATUS_PILL_HEIGHT,
    }),
  );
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
    audioCue?: SfxCueId;
    audioElement?: ElementId;
    audioRemainingSec?: number;
    rescheduleAudio?: (delaySec: number) => void;
  }> = [];
  private readonly pendingDelayedBossAudio: Array<{
    remainingSec: number;
    rescheduleAudio: (delaySec: number) => void;
  }> = [];
  private vmSource: UiViewModelSource | null;

  private runState: RunState | null;
  private currentVm: UiViewModel | null;
  private lastDungeonSource: UiViewModel['dungeon'] | null = null;
  private lastFloorThemeSource: FloorThemeRuntimeState | undefined = undefined;
  private lastSecretRoomsSource: readonly SecretRoomNode[] | undefined = undefined;
  private stageDungeonView: DungeonRenderView | null;

  private readonly chasingTrails = new Map<string, Point[]>();
  private readonly knownChasingEncounterIds = new Set<string>();
  private readonly knownRelicSynergyThresholds = new Map<string, number>();
  private lastSyncedRelicSynergyRelics: RunState['relics'] | null = null;
  private lastSyncedRelicSynergyCount = -1;
  private readonly nextRelicSynergyTagsScratch = new Set<string>();
  private readonly seenRelicSynergyIdsScratch = new Set<string>();
  private readonly relicSynergyTagCountsScratch = new Int32Array(RELIC_SYNERGY_TAG_ORDER.length);
  private pendingNewChaseAlert = false;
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
  private playerGlideChained = false;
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
  private exploreAutoWalkDestEncounterId: string | null = null;
  private exploreAutoWalkDestHadVisibleTrap = false;
  private exploreAutoWalkAllowedSurgeTurn: number | null = null;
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
  private readonly scratchAudioMixer = {
    masterVolume: DEFAULT_AUDIO_PREFERENCES.masterVolume,
    sfxVolume: DEFAULT_AUDIO_PREFERENCES.sfxVolume,
    ambienceVolume: DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
  };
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
  private readonly scratchBeatHitDelayMsByUid = new Map<string, number>();
  private readonly scratchLastHitDelayMsByUid = new Map<string, number>();
  private readonly scratchStatusMaxDelayByUid = new Map<string, number>();
  private readonly scratchLastActorDelayMsByUid = new Map<string, number>();
  private readonly scratchDefeatDelayByUid = new Map<string, number>();
  private readonly scratchBossUltDelayByUid = new Map<string, number>();
  private readonly scratchBossUltSkillIds = new Set<string>();
  private readonly scratchWeaknessCueKeys = new Set<string>();
  private readonly scratchHealCueCountByBeat = new Map<number, number>();
  private readonly scratchPierceHitsSeenByCastKey = new Map<string, number>();
  private readonly scratchDetonateHitsSeenByCastKey = new Map<string, number>();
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
  private hasResolvedBattleSynergyHudBounds = false;
  private battleSynergyHudBoundsDirty = true;
  private battleSynergyHudBoundsRafId: number | null = null;
  private battleSynergyHudBoundsRafGen = 0;
  private cachedSynergyHudInBattle = false;
  private lastSynergyHudLayoutSig = '';
  private suppressSyncEliteTrialForceDirty = false;
  private cachedSynergyDomContainer: HTMLElement | null = null;
  private cachedSynergyHudEl: Element | null = null;
  private cachedRelicPanelEl: Element | null = null;
  private cachedSynergyStripPanel: Element | null = null;
  private cachedSynergyStripEl: Element | null = null;
  private cachedSynergyStripOverflow = false;
  private cachedSynergyStripDense = false;
  private cachedRelicPanelHasSynergies = false;
  private cachedRelicPanelEmpty = false;
  private cachedRelicPanelHidden = false;
  private synergyOverflowWatchFrames = 0;
  private pendingExploreSynergyHudMeasure = false;
  private viewportResizeSeq = 0;
  private canonicalFontCtx: CanvasRenderingContext2D | null = null;
  private readonly canonicalFontByRaw = new Map<string, string>();
  private prewarmedStageCreatureCtx: CanvasRenderingContext2D | null = null;
  private readonly prewarmedStageCreatureKeys = new Set<string>();
  private pendingFloorPrewarmSpecs: CreatureRenderSpec[] = [];
  private pendingFloorPrewarmIndex = 0;
  private pendingBossPhasePrewarmCount = 0;
  private inUpdateTick = false;
  private modalsInitialSynced = false;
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
  private suppressedEliteTrialWalkWhisper: string | null = null;
  private battleTargetLockWhisper: string | null = null;
  private readonly foeTrailHpByUid = new Map<string, number>();
  private readonly foeTrailHoldRemainingSecByUid = new Map<string, number>();
  private battleOutroView: BattleView | null = null;
  private battleOutroRemainingSec = 0;
  private battleOutroElapsedSec = 0;
  private boundOutroConvergeRemainingSec = 0;
  private battleOutroHideFoePlate = false;
  private battleOutroNonStagedPact = false;
  private readonly boundOutroUnitIds = new Set<string>();

  private readonly persistRun: boolean;
  private persistMeta: boolean;
  private metaProtected: boolean;
  private readonly runProtected: boolean;
  private readonly browserRunModes: BrowserRunModeFlags;
  private readonly vaultModeEnabled: boolean;
  private readonly trapModeEnabled: boolean;
  private readonly floorThemeModeEnabled: boolean;
  private readonly battleRewardModeEnabled: boolean;
  private readonly relicSynergyModeEnabled: boolean;
  private readonly eliteTrialModeEnabled: boolean;
  private readonly altarModeEnabled: boolean;
  private readonly secretRoomModeEnabled: boolean;
  private readonly bootSeedBase: number;
  private metaProgress: MetaProgress | null = null;
  private onboardingFunnel: OnboardingFunnelState | null = null;
  private onboardingFunnelDirty = false;
  private pendingOnboardingFunnelTimer: ReturnType<typeof setTimeout> | null = null;
  private preRunBestFloor: number | null = null;
  private preRunUnlockedRelicIds: readonly string[] | null = null;
  private preRunUnboundStarterIds: readonly string[] = [];
  private saveNotice: SaveNoticeView | null = null;
  private hasSavedProgress = false;
  private saveWriteFailed = false;
  private runSaveFailed = false;
  private metaSaveFailed = false;
  private runSaveDirty = false;
  private pendingRunSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private metaSaveDirty = false;
  private pendingMetaSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private audioPrefsDirty = false;
  private pendingAudioPrefsTimer: ReturnType<typeof setTimeout> | null = null;

  private uiContainer: HTMLElement | null = null;
  private cachedCodexButtonPos: Point2D | null = null;
  private lastKnownCodexButtonPos: Point2D | null = null;
  private pendingResizeCodexButtonPosResolve = false;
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
  private lastRunPrevCodexCount: number | null = null;
  private lastRunRelicsCollected: number | null = null;
  private onboardingDismissed = false;
  private bossCoachDismissed = false;
  private relicToast: RelicToastView | null = null;
  private relicToastRemainingSec = 0;
  private stageTexture: Phaser.Textures.CanvasTexture | null = null;
  private stageCtx: CanvasRenderingContext2D | null = null;
  private stageImage: Phaser.GameObjects.Image | null = null;
  private usingDirectGameCanvas = false;
  private rendererClearsBeforeRender = true;
  private directCanvasTarget: DirectCanvasEventTargetLike | null = null;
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
    dungeonView: DungeonRenderView | null | undefined;
    cameraOverride: Point2D;
    spritesOverride: readonly StageEncounterSprite[];
  } = {
    dungeonView: undefined,
    cameraOverride: ZERO_POINT,
    spritesOverride: EMPTY_STAGE_ENCOUNTER_SPRITES,
  };
  private pendingBattleBackdropPrebake = false;
  private pendingBattleEntranceHudReveal = false;
  private pendingBattleEntranceFeedbackFlush = false;
  private pendingTerminalSettlementRedrawSplit = false;
  private battleSpotlightCanvas: HTMLCanvasElement | null = null;
  private gpuWarmupCanvas: HTMLCanvasElement | null = null;
  private gpuWarmupReleaseFrames = 0;
  private gpuWarmupBlitCompleted = false;
  private battleVfxPrewarmed = false;
  private battleSurfacePrewarmAttempted = false;
  private lastFlushedBattleCombatantSig = '';
  private prewarmedFloorTag = '';
  private fontAtlasPrewarmed = false;
  private deferredFloorPrewarmRafId: number | null = null;
  private deferredFloorPrewarmRafGen = 0;
  private codexPrewarmTimerId: ReturnType<typeof setTimeout> | null = null;
  private codexPrewarmIdleId: number | null = null;
  private pendingGpuWarmupStage = 0;
  private pendingCodexButtonPosResolve = false;
  private deferredWarmupStarveTicks = 0;
  private deferredWarmupPauseFrames = 0;
  private settlementBackdropCanvas: HTMLCanvasElement | null = null;
  private settlementBackdropKey = '';
  private hasActiveFoeTrail = false;
  private readonly foeTrailToneByUid = new Map<string, 'corrode' | 'hit'>();
  private readonly scratchBossHudTrail: { hp: number; tone: 'hit' | 'corrode' } = {
    hp: 0,
    tone: 'hit',
  };
  private readonly railSpriteCache = new Map<string, HTMLCanvasElement>();
  private readonly bossRailSpriteCache = new Map<string, HTMLCanvasElement>();
  private readonly battleSpotlightBreaker: OffscreenBakeCircuitBreaker = {
    factory: null,
    failures: 0,
  };
  private readonly battleBackdropBreaker: OffscreenBakeCircuitBreaker = {
    factory: null,
    failures: 0,
  };
  private readonly railSpriteBreaker: OffscreenBakeCircuitBreaker = {
    factory: null,
    failures: 0,
  };
  private readonly settlementBackdropBreaker: OffscreenBakeCircuitBreaker = {
    factory: null,
    failures: 0,
  };

  private elapsedSec = 0;
  private frameAccumSec = 0;
  private stageDirty = true;
  private sceneCreated = false;
  private cleanedUp = false;
  private audioDisposed = false;
  private suppressNextEliteTrialLeaveClick = false;
  private suppressNextRewardSkipClick = false;
  private readonly declinedEliteTrialKeys = new Set<string>();
  private readonly seenKeyDownEvents = new WeakSet<KeyboardEvent>();
  private readonly seenKeyUpEvents = new WeakSet<KeyboardEvent>();

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    this.onKeyDown(event);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.onKeyUp(event);
  };

  private isStageCanvasEventTarget(target: unknown): boolean {
    if (target === undefined || target === null) {
      return false;
    }
    const gameCanvas = this.game?.canvas;
    if (gameCanvas != null && target === gameCanvas) {
      return true;
    }
    return this.directCanvasTarget !== null && target === this.directCanvasTarget;
  }

  private readonly handleWindowBlur = (event?: Event): void => {
    if (event != null && typeof event === 'object') {
      const rawEvent = event as {
        readonly type?: unknown;
        readonly target?: unknown;
        preventDefault?: unknown;
      };
      if (
        (rawEvent.type === 'contextmenu' || rawEvent.type === undefined) &&
        this.isStageCanvasEventTarget(rawEvent.target) &&
        typeof rawEvent.preventDefault === 'function'
      ) {
        (rawEvent as { preventDefault: () => void }).preventDefault();
      }
    }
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
    this.viewportResizeSeq += 1;
    this.synergyOverflowWatchFrames = 3;
    if (this.currentVm?.phase !== 'battle') {
      this.pendingExploreSynergyHudMeasure = true;
    }
    if (this.isLiveRafLoopRunning()) {
      this.pendingResizeCodexButtonPosResolve = true;
    }
    this.stageDirty = true;
  };

  private readonly handlePointerDown = (): void => {
    this.unlockAudioIfNeeded();
  };

  private isBattleEntranceInputLocked(): boolean {
    const entrance = this.battleEntrance;
    if (entrance == null) {
      return false;
    }
    return typeof entrance.isInputLocked === 'function'
      ? entrance.isInputLocked()
      : typeof entrance.isActive === 'function'
        ? entrance.isActive()
        : false;
  }

  private isNormalBattleEntrance(): boolean {
    return (
      this.runState != null &&
      this.runState.phase === 'battle' &&
      this.runState.battle != null &&
      this.runState.battle.isBoss !== true
    );
  }

  private shouldBufferConfirmKeyDuringBattleEntrance(): boolean {
    if (
      !this.isNormalBattleEntrance() ||
      this.isPreview ||
      this.isAnyModalOrPendingChoiceOpen()
    ) {
      return false;
    }
    const snap =
      typeof this.battleEntrance?.getSnapshot === 'function'
        ? this.battleEntrance.getSnapshot()
        : null;
    if (
      snap == null ||
      snap.active !== true ||
      snap.inputLocked !== true ||
      !Number.isFinite(snap.elapsedMs)
    ) {
      return false;
    }
    return snap.elapsedMs >= BATTLE_ENTRANCE_NON_BOSS_CONFIRM_BUFFER_MS;
  }

  private shouldShowBattleEntranceSkipHint(): boolean {
    return (
      !this.isPreview &&
      this.runState != null &&
      this.runState.phase === 'battle' &&
      this.runState.battle != null &&
      !(this.battleOutroRemainingSec > 0) &&
      this.battleOutroView == null &&
      !this.isAnyModalOrPendingChoiceOpen() &&
      this.isBattleEntranceInputLocked()
    );
  }

  private syncBattleEntranceSkipHint(): void {
    const visible = this.shouldShowBattleEntranceSkipHint();
    const isBoss = visible && this.runState?.battle?.isBoss === true;
    const prevVisible = Boolean(this.lastHudBattleEntranceSkipHintVisible);
    const prevBoss = Boolean(this.lastHudBattleEntranceSkipHintBoss);
    if (prevVisible === visible && (!visible || prevBoss === isBoss)) {
      return;
    }
    this.lastHudBattleEntranceSkipHintVisible = visible;
    this.lastHudBattleEntranceSkipHintBoss = isBoss;
    this.hud?.setBattleEntranceSkipHint?.(visible, isBoss);
  }

  private handleLockedBattleEntranceBufferedAction(
    action: BufferedBattleEntranceAction,
  ): void {
    const inLiveBattle =
      !this.isPreview &&
      this.runState != null &&
      this.runState.phase === 'battle' &&
      this.runState.battle != null &&
      !this.isAnyModalOrPendingChoiceOpen();
    this.bufferBattleEntranceAction(action);
    this.battleEntranceSameFrameSkipMode = inLiveBattle
      ? this.isNormalBattleEntrance()
        ? 'normal'
        : 'boss'
      : 'none';
    this.skipBattleEntrance();
  }

  private tryHandleSameFrameEntranceBattleAction(
    action: BufferedBattleEntranceAction,
  ): boolean {
    const skipMode = this.battleEntranceSameFrameSkipMode;
    if (skipMode !== 'normal' && skipMode !== 'boss') {
      return false;
    }
    if (
      this.isPreview ||
      this.runState == null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle == null ||
      this.isAnyModalOrPendingChoiceOpen()
    ) {
      this.clearBufferedBattleEntranceAction();
      return false;
    }
    if (skipMode === 'boss') {
      // Guard rapid same-frame double-taps on Boss entrances from premature blind execution;
      // preserve latest-wins buffering so the next update() tick dispatches cleanly once.
      this.bufferBattleEntranceAction(action);
      return true;
    }
    // Normal (non-boss) battle: a real 2nd press confirms intent and flushes immediately once.
    this.battleEntranceSameFrameSkipMode = 'none';
    this.bufferBattleEntranceAction(action);
    this.flushBufferedBattleEntranceAction();
    return true;
  }

  private clearBufferedBattleEntranceAction(): void {
    this.bufferedBattleEntranceAction = null;
    this.battleEntranceSameFrameSkipMode = 'none';
    this.pendingPostBattleExitMoveDir = null;
  }

  private clearBufferedAndArmBossSkipGuard(): void {
    this.bufferedBattleEntranceAction = null;
    this.pendingPostBattleExitMoveDir = null;
    this.battleEntranceSameFrameSkipMode =
      !this.isPreview &&
      this.runState != null &&
      this.runState.phase === 'battle' &&
      this.runState.battle != null &&
      this.runState.battle.isBoss === true &&
      !this.isAnyModalOrPendingChoiceOpen()
        ? 'boss'
        : 'none';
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
        skillIndex: this.currentVm?.battle?.activeSkills?.[0]?.skillIndex ?? 0,
      };
    }
    if (code === 'KeyK') {
      const activeSkills = this.currentVm?.battle?.activeSkills;
      if (activeSkills !== undefined) {
        const second = activeSkills[1];
        return second !== undefined ? { kind: 'skill', skillIndex: second.skillIndex } : null;
      }
      return { kind: 'skill', skillIndex: 1 };
    }
    if (code === 'KeyL') {
      const third = this.currentVm?.battle?.activeSkills?.[2];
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
      this.runState == null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle == null ||
      this.isAnyModalOrPendingChoiceOpen()
    ) {
      return;
    }
    this.bufferedBattleEntranceAction = action;
    this.pendingPostBattleExitMoveDir = null;
  }

  private flushBufferedBattleEntranceAction(): void {
    const action = this.bufferedBattleEntranceAction;
    if (action == null) {
      return;
    }
    // Clear the 1-slot buffer FIRST so nested dispatches or phase changes are re-entrancy safe.
    this.bufferedBattleEntranceAction = null;
    if (
      this.isPreview ||
      this.runState == null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle == null ||
      this.isAnyModalOrPendingChoiceOpen() ||
      this.isBattleEntranceInputLocked()
    ) {
      return;
    }
    if (action.kind === 'flee') {
      this.dismissHudBattleActionPopovers();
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

  private getBattleTurnSameActionBufferTailSec(
    actionKind?: DeferredBattleTurnAction['kind'],
  ): number {
    if (actionKind === 'skill') {
      return this.reducedMotion === true
        ? BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_REDUCED_SEC
        : BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_SEC;
    }
    return this.reducedMotion === true
      ? BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_REDUCED_SEC
      : BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC;
  }

  private isWithinSameActionBufferTail(actionKind: DeferredBattleTurnAction['kind']): boolean {
    const remainingSec = this.battleTurnCadenceRemainingSec;
    if (!Number.isFinite(remainingSec) || remainingSec <= 0) {
      return false;
    }
    const tailSec = this.getBattleTurnSameActionBufferTailSec(actionKind);
    if (actionKind === 'skill') {
      const bounceGuardSec =
        this.reducedMotion === true
          ? BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_REDUCED_SEC
          : BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_SEC;
      const armedSec = this.battleTurnCadenceArmedSec;
      const effectiveTailSec =
        Number.isFinite(armedSec) && armedSec > 0
          ? Math.min(tailSec, Math.max(0, armedSec - bounceGuardSec))
          : tailSec;
      return remainingSec < effectiveTailSec - 1e-6;
    }
    return remainingSec <= tailSec + 1e-6;
  }

  private getBattleTurnCadenceStateKey(state: RunState | null = this.runState): string | null {
    if (state === null || state.phase !== 'battle' || state.battle === null) {
      return null;
    }
    return `${state.seed}:${state.floor}:${state.battle.encounterId}:${state.battle.turn}:${state.tick}`;
  }

  private getActiveLivingBattleActorUid(
    state: RunState | null | undefined = this.runState,
  ): string | null {
    if (
      state == null ||
      state.phase !== 'battle' ||
      state.battle == null ||
      !Array.isArray(state.party?.members)
    ) {
      return null;
    }
    const activeIdx = state.party.activeIndex;
    if (!Number.isInteger(activeIdx) || activeIdx < 0 || activeIdx >= state.party.members.length) {
      return null;
    }
    const member = state.party.members[activeIdx];
    if (
      member == null ||
      !Number.isFinite(member.hp) ||
      member.hp <= 0 ||
      typeof member.uid !== 'string' ||
      member.uid.length === 0
    ) {
      return null;
    }
    return member.uid;
  }

  private syncBattleTurnCadenceStateValidity(): void {
    if (
      !(this.battleTurnCadenceRemainingSec > 0) &&
      !(this.battleTurnCadenceArmedSec > 0) &&
      this.deferredBattleTurnAction == null &&
      this.lastDispatchedBattleTurnAction == null &&
      this.lastDispatchedBattleActorUid == null &&
      this.lastDispatchedPactAttemptConsumed !== true
    ) {
      this.battleTurnCadenceStateKey = null;
      return;
    }
    const currentKey = this.getBattleTurnCadenceStateKey();
    if (
      currentKey === null ||
      (this.battleTurnCadenceStateKey != null && currentKey !== this.battleTurnCadenceStateKey)
    ) {
      this.clearDeferredBattleTurnAction(true);
    }
  }

  private shouldShowBattleCadenceLock(): boolean {
    return (
      !this.isPreview &&
      Number.isFinite(this.battleTurnCadenceRemainingSec) &&
      this.battleTurnCadenceRemainingSec > 0 &&
      this.runState != null &&
      this.runState.phase === 'battle' &&
      this.runState.battle != null &&
      !(this.battleOutroRemainingSec > 0) &&
      this.battleOutroView == null &&
      !this.isAnyModalOrPendingChoiceOpen() &&
      !this.isBattleEntranceInputLocked()
    );
  }

  private syncBattleCadenceVisual(): void {
    const locked = this.shouldShowBattleCadenceLock();
    const parity: 'a' | 'b' = this.battleCadenceSweepParity === 'b' ? 'b' : 'a';
    const prevLocked = Boolean(this.lastHudBattleCadenceLocked);
    if (prevLocked === locked && (!locked || this.lastHudBattleCadenceSweepParity === parity)) {
      return;
    }
    this.lastHudBattleCadenceLocked = locked;
    if (locked) {
      this.lastHudBattleCadenceSweepParity = parity;
      this.hud?.setBattleCadenceLocked?.(true, parity);
    } else {
      this.hud?.setBattleCadenceLocked?.(false);
    }
  }

  private armBattleTurnCadence(
    dispatchedAction: DeferredBattleTurnAction | null = null,
    dispatchedActorUid: string | null = this.getActiveLivingBattleActorUid(),
    pactAttemptConsumed = false,
  ): void {
    const cadenceSec = this.getBattleTurnCadenceSec();
    this.battleTurnCadenceRemainingSec = cadenceSec;
    this.battleTurnCadenceArmedSec = cadenceSec;
    this.deferredBattleTurnAction = null;
    this.lastDispatchedBattleTurnAction = dispatchedAction;
    this.lastDispatchedBattleActorUid = dispatchedAction !== null ? dispatchedActorUid : null;
    this.lastDispatchedPactAttemptConsumed =
      dispatchedAction?.kind === 'pact' && pactAttemptConsumed === true;
    this.battleTurnCadenceStateKey = this.getBattleTurnCadenceStateKey();
    this.battleCadenceSweepParity = this.battleCadenceSweepParity === 'a' ? 'b' : 'a';
    this.syncBattleCadenceVisual();
  }

  private clearDeferredBattleTurnAction(resetCadence = false): void {
    this.deferredBattleTurnAction = null;
    this.pendingPostBattleExitMoveDir = null;
    if (resetCadence) {
      this.battleTurnCadenceRemainingSec = 0;
      this.battleTurnCadenceArmedSec = 0;
      this.battleTurnCadenceStateKey = null;
      this.lastDispatchedBattleTurnAction = null;
      this.lastDispatchedBattleActorUid = null;
      this.lastDispatchedPactAttemptConsumed = false;
      this.syncBattleCadenceVisual();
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
          const activeSkills = this.currentVm?.battle?.activeSkills;
          const slot = Array.isArray(activeSkills)
            ? activeSkills.find((s) => s != null && s.skillIndex === action.skillIndex)
            : undefined;
          const targetIndex = resolveSkillDispatchTargetIndex({
            ...(slot?.rowTarget !== undefined ? { skillRowTarget: slot.rowTarget } : {}),
            selectedTargetIndex: this.resolveSelectedTargetIndex(this.currentVm?.battle ?? null),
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

  private dismissHudBattleActionPopovers(): void {
    this.hud?.clearSkillInspect?.();
    this.hud?.dismissBattleActionPopovers?.();
  }

  private dismissHudPopoversForDispatch(inputType: Input['type']): void {
    if (
      this.runState?.phase === 'battle' &&
      (inputType === 'use_skill' ||
        inputType === 'attempt_pact' ||
        inputType === 'switch_active' ||
        inputType === 'flee')
    ) {
      this.dismissHudBattleActionPopovers();
    } else {
      this.hud?.clearSkillInspect?.();
    }
  }

  private dispatchOrDeferInteractiveBattleAction(action: DeferredBattleTurnAction): void {
    if (
      this.isPreview ||
      this.runState == null ||
      this.runState.phase !== 'battle' ||
      this.runState.battle == null ||
      this.isAnyModalOrPendingChoiceOpen() ||
      this.isBattleEntranceInputLocked()
    ) {
      return;
    }
    this.dismissActiveBattleEntranceOnAction(false);
    this.syncBattleTurnCadenceStateValidity();
    this.dismissHudBattleActionPopovers();
    if (this.battleTurnCadenceRemainingSec > 0) {
      const currentActorUid = this.getActiveLivingBattleActorUid();
      const actorSubstituted =
        this.lastDispatchedBattleActorUid != null &&
        currentActorUid !== null &&
        currentActorUid !== this.lastDispatchedBattleActorUid;
      const switchTarget =
        action.kind === 'switch' && Array.isArray(this.runState.party?.members)
          ? this.runState.party.members[action.memberIndex]
          : undefined;
      const isDuplicateSwitchBounce =
        action.kind === 'switch' &&
        (this.runState.party?.activeIndex === action.memberIndex ||
          switchTarget == null ||
          !Number.isFinite(switchTarget.hp) ||
          switchTarget.hp <= 0);
      const isConsumedPactBounce =
        action.kind === 'pact' && this.lastDispatchedPactAttemptConsumed === true;
      const inSameActionBufferTail = this.isWithinSameActionBufferTail(action.kind);
      if (
        this.deferredBattleTurnAction == null &&
        isSameBattleTurnAction(action, this.lastDispatchedBattleTurnAction) &&
        (isDuplicateSwitchBounce ||
          (!inSameActionBufferTail && (!actorSubstituted || isConsumedPactBounce)))
      ) {
        // Absorb accidental duplicate bounce inside the guard window (<=45ms full / <=40ms reduced
        // for skills; 148ms full / 50ms reduced for scarce pact attempts; full window for already-active
        // switches) while buffering intentional follow-up skill presses into the 1-slot cadence queue.
        return;
      }
      // 1-slot latest-wins cadence deferral: protects each turn's visual beat, damage floaters,
      // and whisper readability without ever dropping intentional distinct follow-up inputs.
      this.deferredBattleTurnAction = action;
      this.pendingPostBattleExitMoveDir = null;
      return;
    }
    this.executeDeferredBattleTurnAction(action);
  }

  private flushDeferredBattleTurnAction(): void {
    const action = this.deferredBattleTurnAction;
    if (action == null) {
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
      !(this.battleOutroRemainingSec > 0) &&
      this.battleOutroView == null &&
      !this.isAnyModalOrPendingChoiceOpen() &&
      this.currentVm != null &&
      this.currentVm.phase === 'battle' &&
      this.currentVm.battle != null
    );
  }

  private canInteractWithExploreStage(): boolean {
    return (
      !this.isPreview &&
      !this.isBattleEntranceInputLocked() &&
      !(this.battleOutroRemainingSec > 0) &&
      this.battleOutroView == null &&
      !this.isAnyModalOrPendingChoiceOpen() &&
      this.runState != null &&
      this.runState.phase === 'explore' &&
      this.currentVm != null &&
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

  private clearExploreAutoWalkPath(markDirty = true): void {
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
    this.exploreAutoWalkDestEncounterId = null;
    this.exploreAutoWalkDestHadVisibleTrap = false;
    this.exploreAutoWalkAllowedSurgeTurn = null;
    if (hadActive) {
      if (markDirty) {
        this.stageDirty = true;
      }
      if (
        this.runSaveDirty === true &&
        this.runSaveFailed !== true &&
        this.saveWriteFailed !== true &&
        this.persistRun === true &&
        this.cleanedUp !== true &&
        this.runState != null &&
        this.runState.phase === 'explore' &&
        typeof this.scheduleDebouncedRunSave === 'function'
      ) {
        this.scheduleDebouncedRunSave();
      }
      if (
        this.metaSaveFailed !== true &&
        this.saveWriteFailed !== true &&
        typeof this.rearmDeferredMetaSaveIfNeeded === 'function'
      ) {
        this.rearmDeferredMetaSaveIfNeeded();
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
    const trapEnabled = state.trapMode === true;
    const modeMask =
      (sanctuaryEnabled ? 1 : 0) |
      (vaultEnabled ? 2 : 0) |
      (altarEnabled ? 4 : 0) |
      (eliteTrialEnabled ? 8 : 0) |
      (secretRoomEnabled ? 16 : 0) |
      (floorThemeEnabled ? 32 : 0) |
      (trapEnabled ? 64 : 0);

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
          trapEnabled,
        );
        if (
          nextPathLen >= 2 &&
          this.isExploreAutoWalkNextStepBlockedByHazard(
            floor,
            this.exploreHoverStepX[0]!,
            this.exploreHoverStepY[0]!,
            false,
            activeCorrodeTide,
            state.floorTheme?.turn,
          )
        ) {
          nextPathLen = 0;
        }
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
    SCRATCH_EXPLORE_HOVER_PARAMS.trapMode = trapEnabled;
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
   *   already visibly present on the clicked destination at path start (matching the exact clicked
   *   `exploreAutoWalkDestEncounterId` so a different roamer swapping onto the tile or appearing on an
   *   originally-empty tile halts 1 tile short). For 4F `corrode_tide`, halts 1 tile short if the
   *   arrival turn surges unless that exact surge arrival turn matches `exploreAutoWalkAllowedSurgeTurn`
   *   captured from a predicted arrival-turn surge click (matching R73 coral hover hazard parity).
   */
  private isExploreAutoWalkNextStepBlockedByHazard(
    dungeon: DungeonFloor,
    nextX: number,
    nextY: number,
    isFinalStep: boolean,
    corrodeTide?: ExploreAutoWalkCorrodeTideLike | null,
    floorThemeTurn?: number,
    trapMode = true,
  ): boolean {
    return isExploreAutoWalkStepBlockedByHazard(
      dungeon,
      nextX,
      nextY,
      isFinalStep,
      this.exploreAutoWalkDestHadVisibleTrap === true,
      this.exploreAutoWalkDestEncounterId,
      this.exploreAutoWalkAllowedSurgeTurn,
      corrodeTide,
      floorThemeTurn,
      trapMode,
    );
  }

  private tryStartExploreAutoWalkFromStageClick(
    stageX: number,
    stageY: number,
  ): Direction | null {
    if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) {
      return null;
    }
    // Suppress auto-walk immediately while WASD/arrow movement keys are held so we never
    // arm a doomed 1-frame path or emit a redundant breadcrumb/cancel redraw on the next tick.
    if (Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0) {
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
    const trapEnabled = state.trapMode === true;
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
      true,
      trapEnabled,
    );
    if (pathLen < 2) {
      return null;
    }
    const firstDir = exploreAutoWalkDirCodeToDirection(this.exploreAutoWalkDirs[0]!);
    if (firstDir === null) {
      return null;
    }
    if (
      this.isExploreAutoWalkNextStepBlockedByHazard(
        floor,
        this.exploreAutoWalkStepX[0]!,
        this.exploreAutoWalkStepY[0]!,
        false,
        activeCorrodeTide,
        state.floorTheme?.turn,
      )
    ) {
      return null;
    }
    const destIdx = tileY * floor.width + tileX;
    const hasVisibleMask = Array.isArray(floor.visible);
    let destEncounterId: string | null = null;
    if (Array.isArray(floor.encounters) && hasVisibleMask && floor.visible[destIdx] === true) {
      for (let i = 0; i < floor.encounters.length; i += 1) {
        const enc = floor.encounters[i];
        if (
          enc != null &&
          enc.resolved !== true &&
          enc.pos != null &&
          enc.pos.x === tileX &&
          enc.pos.y === tileY &&
          typeof enc.id === 'string' &&
          enc.id.length > 0
        ) {
          destEncounterId = enc.id;
          break;
        }
      }
    }
    let destHadVisibleTrap = false;
    if (trapEnabled && Array.isArray(floor.traps)) {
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
    const clickCorrodeTurn = destWasFlooded
      ? resolveExploreCorrodeTideCurrentTurn(activeCorrodeTide, state.floorTheme?.turn)
      : null;
    const arrivalCorrodeTurn =
      clickCorrodeTurn !== null && Number.isSafeInteger(clickCorrodeTurn + pathLen)
        ? clickCorrodeTurn + pathLen
        : null;
    const allowedSurgeTurn =
      destWasFlooded &&
      arrivalCorrodeTurn !== null &&
      willCorrodeTideSurgeAfterSteps(activeCorrodeTide, pathLen, state.floorTheme?.turn)
        ? arrivalCorrodeTurn
        : null;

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
    this.exploreAutoWalkDestEncounterId = destEncounterId;
    this.exploreAutoWalkDestHadVisibleTrap = destHadVisibleTrap;
    this.exploreAutoWalkAllowedSurgeTurn = allowedSurgeTurn;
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
    const battle = this.currentVm?.battle ?? null;
    if (!this.canInteractWithBattleStage() || battle === null) {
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
      const { allies } = resolveBattleUnits(battle);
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
      const { foes } = resolveBattleUnits(battle);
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
    const battle = this.currentVm?.battle ?? null;
    if (!this.canInteractWithBattleStage() || battle === null) {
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
      battle,
    );
    const nextHoveredFoeSlot =
      nextHoveredBackAlly === null
        ? this.hitTestStageClickableFoeSlotIndex(pointer.x, pointer.y, battle)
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
      this.clearBufferedAndArmBossSkipGuard();
      this.clearDeferredBattleTurnAction(true);
      this.clearBattleStageHover(false);
      this.skipBattleEntrance();
      return;
    }
    if (this.canDispatchQueuedPostBattleExitMove() && this.hasActiveBattleOutro()) {
      this.dismissActiveBattleOutroInPlace();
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
        if (clickAction.type === 'move') {
          const state = this.runState;
          const floor = state?.dungeon;
          const playerPos = floor?.playerPos;
          if (
            state != null &&
            floor != null &&
            playerPos != null &&
            Number.isInteger(playerPos.x) &&
            Number.isInteger(playerPos.y) &&
            Number.isInteger(this.scratchExploreClickTileX) &&
            Number.isInteger(this.scratchExploreClickTileY)
          ) {
            const clickDist =
              Math.abs(this.scratchExploreClickTileX - playerPos.x) +
              Math.abs(this.scratchExploreClickTileY - playerPos.y);
            if (clickDist >= 2) {
              const nextX =
                playerPos.x +
                (clickAction.dir === 'right' ? 1 : clickAction.dir === 'left' ? -1 : 0);
              const nextY =
                playerPos.y +
                (clickAction.dir === 'down' ? 1 : clickAction.dir === 'up' ? -1 : 0);
              if (
                this.isExploreAutoWalkNextStepBlockedByHazard(
                  floor,
                  nextX,
                  nextY,
                  false,
                  this.getActiveExploreCorrodeTide(state),
                  state.floorTheme?.turn,
                )
              ) {
                return;
              }
            }
          }
        }
        this.setStageCanvasCursor('');
        this.triggerExploreClickTileFeedback(
          this.scratchExploreClickTileX,
          this.scratchExploreClickTileY,
        );
        this.dispatch(clickAction, false, 0);
      }
      return;
    }
    const battle = this.currentVm?.battle ?? null;
    if (!this.canInteractWithBattleStage() || battle === null) {
      return;
    }
    const clickedBackAllyIdx = this.hitTestStageBackAllyPartyIndex(
      pointer.x,
      pointer.y,
      battle,
    );
    if (clickedBackAllyIdx !== null) {
      if (this.stageSwitchLockRemainingSec > 0) {
        return;
      }
      this.stageSwitchLockRemainingSec = STAGE_SWITCH_LOCK_DURATION_SEC;
      this.clearBattleStageHover(false);
      if (this.runState?.phase === 'battle' && this.runState.battle !== null) {
        const switchAction: BufferedBattleEntranceAction = {
          kind: 'switch',
          memberIndex: clickedBackAllyIdx,
        };
        if (this.tryHandleSameFrameEntranceBattleAction(switchAction)) {
          return;
        }
        this.dispatchOrDeferInteractiveBattleAction(switchAction);
      } else {
        this.dispatch({ type: 'switch_active', memberIndex: clickedBackAllyIdx });
      }
      return;
    }
    const clickedFoeSlotIdx = this.hitTestStageClickableFoeSlotIndex(
      pointer.x,
      pointer.y,
      battle,
    );
    if (clickedFoeSlotIdx !== null) {
      this.selectBattleTarget(clickedFoeSlotIdx);
    }
  };

  private readonly handlePageHide = (): void => {
    this.flushPendingAudioPreferences();
    this.flushPendingOnboardingFunnel();
    this.flushSaveSilently();
  };

  private readonly handleDirectCanvasContextRestored = (): void => {
    if (this.cleanedUp || this.usingDirectGameCanvas !== true) {
      return;
    }
    const safeRun = (fn: () => void): void => {
      try {
        fn();
      } catch {
        // Isolate individual context-restore cache resets so downstream cleanup & stageDirty always run.
      }
    };
    safeRun(() => {
      if (this.canonicalFontByRaw instanceof Map) {
        this.canonicalFontByRaw.clear();
      }
    });
    this.canonicalFontCtx = null;
    if (this.stageCtx != null) {
      const restoredCtx = this.stageCtx;
      safeRun(() => this.releaseCachedTextMetricsForCtx(restoredCtx));
      safeRun(() => releaseCreatureContextCache(restoredCtx));
      safeRun(() => releaseTileContextCaches(restoredCtx));
      safeRun(() => disposeBattleStageAtmosphereCaches(restoredCtx));
      safeRun(() => releaseBossStageContextCaches(restoredCtx));
      safeRun(() => releaseVfxContextCaches(restoredCtx));
    }
    safeRun(() => releaseTileFloorCache());
    safeRun(() => disposeTileCaches());
    safeRun(() => disposeCreatureCaches());
    safeRun(() => disposeEmblemCaches());
    safeRun(() => disposeBattleEntranceCaches(this.stageCtx));
    safeRun(() => this.battleEntrance?.invalidateRenderCaches?.(this.stageCtx));
    safeRun(() => this.haloTextAtlas?.dispose());
    safeRun(() => this.vfx?.clear?.(true));
    this.battleVfxPrewarmed = false;
    safeRun(() => {
      if (this.prewarmedStageCreatureKeys instanceof Set) {
        this.prewarmedStageCreatureKeys.clear();
      }
    });
    this.prewarmedStageCreatureCtx = null;
    this.pendingFloorPrewarmSpecs = [];
    this.pendingFloorPrewarmIndex = 0;
    this.pendingBossPhasePrewarmCount = 0;
    if (this.railSpriteCache != null) {
      safeRun(() => {
        try {
          for (const badgeCanvas of this.railSpriteCache.values()) {
            if (badgeCanvas != null) {
              safeRun(() => zeroCanvasSafe(badgeCanvas));
            }
          }
        } finally {
          this.railSpriteCache.clear();
        }
      });
    }
    if (this.bossRailSpriteCache != null) {
      safeRun(() => {
        try {
          for (const badgeCanvas of this.bossRailSpriteCache.values()) {
            if (badgeCanvas != null) {
              safeRun(() => zeroCanvasSafe(badgeCanvas));
            }
          }
        } finally {
          this.bossRailSpriteCache.clear();
        }
      });
    }
    const battleSpotlight = this.battleSpotlightCanvas;
    this.battleSpotlightCanvas = null;
    if (battleSpotlight != null) {
      safeRun(() => zeroCanvasSafe(battleSpotlight));
    }
    const battleBackdrop = this.battleBackdropCanvas;
    this.battleBackdropCanvas = null;
    this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSecretRoomsRef = undefined;
    this.battleBackdropSeed = '';
    this.battleBackdropWidth = 0;
    this.battleBackdropHeight = 0;
    this.battleBackdropSecretBits = 0;
    if (battleBackdrop != null) {
      safeRun(() => zeroCanvasSafe(battleBackdrop));
    }
    safeRun(() => this.releaseSettlementBackdropCanvas());
    safeRun(() => this.releaseGpuWarmupCanvas());
    this.battleSurfacePrewarmAttempted = false;
    this.lastFlushedBattleCombatantSig = '';
    if (this.stageCtx != null) {
      const restoredCtx = this.stageCtx;
      safeRun(() => this.setCtxFont(restoredCtx, FONT_MONO_12));
    }
    this.stageDirty = true;
  };

  private readonly handleVisibilityChange = (): void => {
    if (this.cleanedUp || typeof document === 'undefined') {
      return;
    }
    const hidden = document.hidden === true || document.visibilityState === 'hidden';
    this.audio?.setBackgroundSuspended?.(hidden);
    if (hidden) {
      this.cancelCodexIdlePrewarm();
      if (this.codexModal !== null && !this.codexModal.isOpen()) {
        this.codexModal.releaseClosedCache?.();
      }
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
      this.clearHeldMovement();
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
      this.clearBattleStageHover();
      this.stageSwitchLockRemainingSec = 0;
      if (Array.isArray(this.pendingDelayedBossAudio)) {
        this.pendingDelayedBossAudio.length = 0;
      }
      if (Array.isArray(this.pendingBossCeremonies)) {
        for (let i = 0; i < this.pendingBossCeremonies.length; i += 1) {
          const entry = this.pendingBossCeremonies[i];
          if (entry !== undefined) {
            entry.audioCue = undefined;
            entry.audioElement = undefined;
            entry.audioRemainingSec = undefined;
            entry.rescheduleAudio = undefined;
          }
        }
      }
      if (!this.isPreview) {
        this.flushPendingAudioPreferences();
        this.flushPendingOnboardingFunnel();
        this.flushSaveSilently();
      }
    } else if (this.usingDirectGameCanvas === true) {
      this.stageDirty = true;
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
    const prevCalmAudio = this.reducedMotion || this.reducedStimulus;
    const effective = resolveEffectiveMotionMode(this.storedMotionChoice, this.osReducedMotion);
    this.reducedMotion = effective === 'reduced';
    this.reducedStimulus = resolveReducedStimulus(this.storedMotionChoice, this.osReducedMotion);
    const calm = this.reducedMotion || this.reducedStimulus;
    const enteredCalm = !prevCalmAudio && calm;
    this.vfx.setReducedMotion(this.reducedMotion);
    this.vfx.setReducedStimulus(this.reducedStimulus);
    this.bossStageDirector.setReducedMotion(this.reducedMotion);
    this.bossStageDirector.setReducedStimulus(this.reducedStimulus);
    this.audio?.setReducedStimulus?.(calm);
    this.syncContainerMotionClasses();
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
      this.foeTrailHpByUid?.clear();
      this.foeTrailToneByUid?.clear();
      this.foeTrailHoldRemainingSecByUid?.clear();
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
          computeCalmBattleOutroClampSec(
            true,
            this.battleOutroHideFoePlate,
            this.battleOutroNonStagedPact,
          ),
        );
      }
    } else if (
      this.reducedStimulus &&
      Number.isFinite(this.battleOutroRemainingSec) &&
      this.battleOutroRemainingSec > 0
    ) {
      this.battleOutroRemainingSec = Math.min(
        this.battleOutroRemainingSec,
        computeCalmBattleOutroClampSec(
          false,
          this.battleOutroHideFoePlate,
          this.battleOutroNonStagedPact,
        ),
      );
    }
    if (calm && Array.isArray(this.pendingBossCeremonies) && this.pendingBossCeremonies.length > 0) {
      const ceremonyCapSec = this.reducedMotion ? 0.16 : 0.28;
      for (let i = 0; i < this.pendingBossCeremonies.length; i += 1) {
        const entry = this.pendingBossCeremonies[i]!;
        const prevRemainingSec = entry.remainingSec;
        const prevAudioRemainingSec =
          entry.audioRemainingSec !== undefined ? entry.audioRemainingSec : prevRemainingSec;
        if (Number.isFinite(entry.remainingSec) && entry.remainingSec > ceremonyCapSec) {
          entry.remainingSec = ceremonyCapSec;
        }
        if (
          enteredCalm &&
          (entry.audioCue !== undefined || entry.rescheduleAudio !== undefined) &&
          Number.isFinite(prevAudioRemainingSec) &&
          prevAudioRemainingSec > 0.02 + 1e-6
        ) {
          const nextAudioDelaySec = Number.isFinite(entry.remainingSec)
            ? Math.max(0, Math.min(0.85, entry.remainingSec))
            : 0;
          entry.audioRemainingSec = nextAudioDelaySec;
          entry.rescheduleAudio?.(nextAudioDelaySec);
          if (entry.audioCue !== undefined) {
            this.audio?.playCue?.(
              entry.audioCue,
              entry.audioElement !== undefined
                ? { element: entry.audioElement, delaySec: nextAudioDelaySec }
                : { delaySec: nextAudioDelaySec },
            );
          }
        }
      }
    }
    if (
      enteredCalm &&
      Array.isArray(this.pendingDelayedBossAudio) &&
      this.pendingDelayedBossAudio.length > 0
    ) {
      const ceremonyCapSec = this.reducedMotion ? 0.16 : 0.28;
      for (let i = 0; i < this.pendingDelayedBossAudio.length; i += 1) {
        const entry = this.pendingDelayedBossAudio[i]!;
        const prevRemainingSec = entry.remainingSec;
        if (Number.isFinite(prevRemainingSec) && prevRemainingSec > 0.02 + 1e-6) {
          const nextAudioDelaySec = Math.max(
            0,
            Math.min(0.85, Math.min(prevRemainingSec, ceremonyCapSec)),
          );
          entry.remainingSec = nextAudioDelaySec;
          entry.rescheduleAudio(nextAudioDelaySec);
        }
      }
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
    if (
      Number.isFinite(this.battleTurnCadenceArmedSec) &&
      this.battleTurnCadenceArmedSec > 0
    ) {
      this.battleTurnCadenceArmedSec = Math.min(
        this.battleTurnCadenceArmedSec,
        this.getBattleTurnCadenceSec(),
      );
    }
    if (
      this.reducedMotion &&
      typeof this.battleEntrance?.isActive === 'function' &&
      this.battleEntrance.isActive() &&
      this.battleEntrance.getSnapshot().mode !== 'reduced'
    ) {
      this.skipBattleEntrance();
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
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
    const initialAudioPrefs = this.isPreview
      ? DEFAULT_AUDIO_PREFERENCES
      : resolveInitialAudioPreferences();
    this.audio = new NightcodexAudio({
      muted: initialAudioPrefs.muted,
      masterVolume: initialAudioPrefs.masterVolume,
      sfxVolume: initialAudioPrefs.sfxVolume,
      ambienceVolume: initialAudioPrefs.ambienceVolume,
      reducedStimulus: this.reducedMotion || this.reducedStimulus,
    });
    this.vfx = new BattleVfxDirector({
      reducedMotion: this.reducedMotion,
      reducedStimulus: this.reducedStimulus,
      calloutClarity: true,
      preserveEchoCallout: true,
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
      const bootStorage = isIsolatedBoot ? undefined : resolveDefaultStorage();
      const metaRes = isIsolatedBoot
        ? ({ status: 'empty', reason: 'not_found' } as const)
        : loadMetaSave(bootStorage);
      const runRes = isIsolatedBoot
        ? ({ status: 'empty', reason: 'not_found' } as const)
        : loadRunSave(bootStorage);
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

      this.persistRun = bootPlan.persistRun;
      this.persistMeta = bootPlan.persistMeta && !metaDegraded;
      this.metaProtected = metaDegraded;
      this.runProtected = !isIsolatedBoot && !bootPlan.persistRun;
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
          const healedRunWrite = saveRunState(this.runState, undefined, undefined, {
            preRunBaseline: this.getRunPreRunBaseline(),
          });
          if (!healedRunWrite.ok) {
            this.runSaveDirty = true;
            this.runSaveFailed = true;
            this.saveWriteFailed = true;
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
          const metaWrite = saveMetaProgress(this.metaProgress, undefined, undefined, {
            content: CONTENT_PACK,
          });
          if (!metaWrite.ok) {
            this.metaSaveDirty = true;
            this.metaSaveFailed = true;
            this.saveWriteFailed = true;
          }
        }
        if (this.canTrackOnboardingFunnel()) {
          const funnel = this.ensureOnboardingFunnelLoaded();
          if (funnel !== null) {
            const metaRuns = this.metaProgress?.runsAttempted ?? 0;
            const needsRun1Start = metaRuns === 0 && funnel.milestones.run1_started === undefined;
            const needsSecondNightStart =
              funnel.milestones.run1_started !== undefined &&
              funnel.milestones.second_night_started === undefined &&
              (metaRuns >= 1 || funnel.milestones.first_run_ended !== undefined);
            if (needsRun1Start || needsSecondNightStart) {
              this.observeFunnelRunStart(this.runState, metaRuns);
            }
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
          this.runState = createRun(freshSeed, hubLoadout);
        } else {
          this.preRunUnboundStarterIds = DEFAULT_STARTER_PARTY.map((spec) => spec.speciesId).filter(
            (id) => (preRunMeta?.codex.entries[id]?.pactedCount ?? 0) === 0,
          );
          this.runState = createRun(freshSeed, {
            starterParty: DEFAULT_STARTER_PARTY,
            maxFloors: bootPlan.maxFloors,
            content: CONTENT_PACK,
            rollStarterAffixes: true,
            ...initialModePatch,
            ...(bootPlan.initialCodex !== undefined ? { codex: bootPlan.initialCodex } : {}),
            ...(bootPlan.initialUnlockedRelicIds !== undefined
              ? { unlockedRelicIds: bootPlan.initialUnlockedRelicIds }
              : {}),
          });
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
                const metaWrite = saveMetaProgress(this.metaProgress, undefined, undefined, {
                  content: CONTENT_PACK,
                });
                if (!metaWrite.ok) {
                  this.metaSaveDirty = true;
                  this.metaSaveFailed = true;
                  this.saveWriteFailed = true;
                }
              }
            }
          }
          this.openBaseCampOnCreate = true;
          this.hasSavedProgress = true;
          this.observeFunnelBaseCampVisit();
        } else {
          if (this.persistRun) {
            const runWrite = saveRunState(this.runState, undefined, undefined, {
              preRunBaseline: this.getRunPreRunBaseline(),
            });
            if (runWrite.ok) {
              this.hasSavedProgress = true;
            } else {
              this.runSaveDirty = true;
              this.runSaveFailed = true;
              this.saveWriteFailed = true;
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
            const metaWrite = saveMetaProgress(this.metaProgress!, undefined, undefined, {
              content: CONTENT_PACK,
            });
            if (metaWrite.ok) {
              this.hasSavedProgress = true;
            } else {
              this.metaSaveDirty = true;
              this.metaSaveFailed = true;
              this.saveWriteFailed = true;
            }
          }
          this.observeFunnelRunStart(this.runState);
        }
      }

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
            metaMigratedFromVersion !== undefined
              ? {
                  metaMigratedFromVersion,
                  metaBoundCount: this.metaProgress?.codex.pactedSpeciesCount,
                  metaTotalCount: this.metaProgress?.codex.totalSpeciesCount,
                }
              : undefined,
          );

      this.vmSource = this.createLiveVmSource();
    }

    this.seedKnownChasingEncountersFromState(this.runState);
    this.seedKnownRelicSynergyThresholdsFromState(this.runState);
    const initialVm = this.readSnapshot();
    this.currentVm = initialVm;
    this.lastDungeonSource = initialVm.dungeon;
    const initialFloorTheme =
      this.runState?.floorThemeMode === true ? this.runState.floorTheme : undefined;
    this.lastFloorThemeSource = initialFloorTheme;
    const initialSecretRooms =
      this.runState?.secretRoomMode === true ? this.runState.dungeon?.secretRooms : undefined;
    this.lastSecretRoomsSource = initialSecretRooms;
    this.stageDungeonView = buildStageDungeonView(
      initialVm.dungeon,
      initialFloorTheme,
      initialSecretRooms,
    );
  }

  private createLiveVmSource(): UiViewModelSource {
    return createLiveViewModelSource(
      () => {
        if (this.runState == null) {
          throw new Error('Live RunState is unavailable');
        }
        return this.runState;
      },
      {
        content: CONTENT_PACK,
        getAudioMuted: () => this.audio?.isMuted?.() ?? false,
        getAudioMixer: () => {
          this.scratchAudioMixer.masterVolume =
            this.audio?.getMasterVolume?.() ?? DEFAULT_AUDIO_PREFERENCES.masterVolume;
          this.scratchAudioMixer.sfxVolume =
            this.audio?.getSfxVolume?.() ?? DEFAULT_AUDIO_PREFERENCES.sfxVolume;
          this.scratchAudioMixer.ambienceVolume =
            this.audio?.getAmbienceVolume?.() ?? DEFAULT_AUDIO_PREFERENCES.ambienceVolume;
          return this.scratchAudioMixer;
        },
        getSelectedTargetIndex: () =>
          this.hasManualTargetSelection ? this.selectedTargetIndex : undefined,
        getMetaProgress: () => this.metaProgress,
      },
    );
  }

  private exploreEmptyInteractWhisper: string | null = null;

  private rehydrateStateForRecreate(): void {
    this.declinedEliteTrialKeys?.clear?.();
    this.suppressedEliteTrialWalkWhisper = null;
    this.exploreEmptyInteractWhisper = null;
    if (this.isPreview && this.previewScenario != null) {
      this.runState = null;
      this.metaProgress = null;
      this.vmSource = createPreviewViewModelSource(this.previewScenario);
      return;
    }
    if (this.metaProgress == null && this.persistMeta) {
      const metaRes = loadMetaSave(resolveDefaultStorage());
      if (metaRes.status === 'ok') {
        this.metaProgress = metaRes.data;
      }
    }
    if (this.runState == null) {
      if (this.persistRun) {
        const runRes = loadRunSave(resolveDefaultStorage());
        if (runRes.status === 'ok') {
          this.runState = runRes.data.state;
        }
      }
      if (this.runState == null) {
        this.runState = createRun(this.bootSeedBase, {
          starterParty: DEFAULT_STARTER_PARTY,
          maxFloors: DEFAULT_MAX_FLOORS,
          content: CONTENT_PACK,
          rollStarterAffixes: true,
          ...buildBrowserRunModeLoadoutPatch(this.browserRunModes),
        });
      }
    }
    this.vmSource = this.createLiveVmSource();
  }

  public create(): void {
    const hadPriorSceneState =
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
      this.stageTexture !== null ||
      this.stageCtx !== null ||
      this.usingDirectGameCanvas === true ||
      this.rendererClearsBeforeRender === false ||
      this.directCanvasTarget !== null;
    const isSceneRestart = this.cleanedUp === true || hadPriorSceneState;
    if (hadPriorSceneState) {
      this.handleSceneShutdown();
    }
    if (isSceneRestart) {
      this.runSaveFailed = false;
      this.metaSaveFailed = false;
      this.saveWriteFailed = false;
      if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
        this.saveNotice = null;
      }
    }
    this.cleanedUp = false;
    this.sceneCreated = true;
    if (this.vmSource == null) {
      this.rehydrateStateForRecreate();
    }
    this.seedKnownChasingEncountersFromState(this.runState);
    this.seedKnownRelicSynergyThresholdsFromState(this.runState);
    if (this.audioDisposed) {
      const recreatedAudioPrefs = this.readCurrentAudioPreferences();
      this.audio = new NightcodexAudio({
        muted: recreatedAudioPrefs.muted,
        masterVolume: recreatedAudioPrefs.masterVolume,
        sfxVolume: recreatedAudioPrefs.sfxVolume,
        ambienceVolume: recreatedAudioPrefs.ambienceVolume,
        reducedStimulus: this.reducedMotion || this.reducedStimulus,
      });
      this.audioDisposed = false;
    }
    this.elapsedSec = 0;
    this.frameAccumSec = 0;
    this.stageDirty = true;
    this.inUpdateTick = false;
    this.modalsInitialSynced = false;
    this.pendingFloorPrewarmSpecs = [];
    this.pendingFloorPrewarmIndex = 0;
    this.pendingBossPhasePrewarmCount = 0;
    this.pendingGpuWarmupStage = 0;
    this.gpuWarmupBlitCompleted = false;
    this.battleVfxPrewarmed = false;
    this.battleSurfacePrewarmAttempted = false;
    this.lastFlushedBattleCombatantSig = '';
    this.pendingCodexButtonPosResolve = false;
    this.pendingResizeCodexButtonPosResolve = false;
    this.pendingBattleEntranceHudReveal = false;
    this.pendingBattleEntranceFeedbackFlush = false;
    this.deferredWarmupStarveTicks = 0;
    this.deferredWarmupPauseFrames = 0;
    this.synergyOverflowWatchFrames = 0;
    this.pendingExploreSynergyHudMeasure = false;
    this.viewportResizeSeq = 0;
    this.haloTextAtlas?.clear();

    this.uiContainer = this.resolveUiContainer();

    if (this.textures != null && this.textures.exists(STAGE_TEXTURE_KEY)) {
      this.textures.remove(STAGE_TEXTURE_KEY);
    }
    this.rendererClearsBeforeRender = this.resolveRendererClearsBeforeRender();
    const directBinding = this.resolveDirectGameCanvasBinding();
    if (directBinding !== null) {
      this.usingDirectGameCanvas = true;
      this.stageTexture = null;
      this.stageImage = null;
      this.stageCtx = directBinding.ctx;
      this.directCanvasTarget = null;
      if (typeof directBinding.canvas.addEventListener === 'function') {
        try {
          directBinding.canvas.addEventListener(
            'contextrestored',
            this.handleDirectCanvasContextRestored,
          );
          this.directCanvasTarget = directBinding.canvas;
        } catch {
          // Ignore restricted/throwing canvas proxies without retaining an unsubscribed ref.
          this.directCanvasTarget = null;
        }
      }
    } else {
      this.usingDirectGameCanvas = false;
      this.directCanvasTarget = null;
      const canvasTex =
        this.textures != null
          ? (this.textures.createCanvas(
              STAGE_TEXTURE_KEY,
              VIEWPORT.width,
              VIEWPORT.height,
            ) ?? null)
          : null;
      this.stageTexture = canvasTex;
      this.stageCtx =
        canvasTex != null && typeof canvasTex.getContext === 'function'
          ? (canvasTex.getContext() ?? null)
          : null;
      if (canvasTex != null && this.add != null) {
        this.stageImage = this.add.image(
          VIEWPORT.width / 2,
          VIEWPORT.height / 2,
          STAGE_TEXTURE_KEY,
        );
      } else {
        this.stageImage = null;
      }
    }
    if (this.stageCtx != null) {
      this.setCtxFont(this.stageCtx, FONT_MONO_12);
    }

    if (this.uiContainer !== null) {
      this.hud = mountHud(this.uiContainer, {
        onSelectPartySlot: (slotIndex: number) => {
          this.unlockAudioIfNeeded();
          if (
            this.isPreview ||
            this.isBaseCampBlocking() ||
            this.settlementOverlay?.isOpen() ||
            this.isAnyModalOrPendingChoiceOpen()
          ) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.handleLockedBattleEntranceBufferedAction({
              kind: 'switch',
              memberIndex: slotIndex,
            });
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
              ...(this.runState != null
                ? {
                    activeIndex: this.runState.party?.activeIndex ?? -1,
                    members: Array.isArray(this.runState.party?.members)
                      ? this.runState.party.members
                      : EMPTY_PARTY_MEMBERS,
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
            const switchAction: BufferedBattleEntranceAction = {
              kind: 'switch',
              memberIndex: slotIndex,
            };
            if (this.tryHandleSameFrameEntranceBattleAction(switchAction)) {
              return;
            }
            this.dispatchOrDeferInteractiveBattleAction(switchAction);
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
            !this.hasPendingSanctuaryOffer() &&
            !this.vaultOfferModal?.isOpen() &&
            !this.hasPendingVaultOffer() &&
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
        onSetMasterVolume: (volume: number) => {
          this.setMasterVolume(volume, true);
        },
        onSetSfxVolume: (volume: number) => {
          this.setSfxVolume(volume, true);
        },
        onSetAmbienceVolume: (volume: number) => {
          this.setAmbienceVolume(volume, true);
        },
        onCommitAudioPreferences: () => {
          this.flushPendingAudioPreferences();
        },
        isGlobalHotkeyBlocked: (key) => {
          if (this.isBattleEntranceInputLocked()) {
            return true;
          }
          if (key === 'm') {
            return this.isAnyModalOrPendingChoiceOpen();
          }
          return (
            this.shrineOfferModal?.isOpen() === true ||
            this.hasPendingRewardOffer() ||
            this.sanctuaryModal?.isOpen() === true ||
            this.hasPendingSanctuaryOffer() ||
            this.vaultOfferModal?.isOpen() === true ||
            this.hasPendingVaultOffer() ||
            this.altarOfferModal?.isOpen() === true ||
            this.hasPendingAltarOffer() ||
            this.eliteTrialModal?.isOpen() === true ||
            this.hasPendingEliteTrialOffer() ||
            this.pactReplaceModal?.isOpen() === true ||
            this.chronicleModal?.isOpen() === true
          );
        },
        onUiSound: (variant: 'focus' | 'confirm') => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
        onToggleMotionMode: () => {
          this.unlockAudioIfNeeded();
          this.toggleMotionMode();
        },
        onUseSkill: (skillIndex: number) => {
          this.unlockAudioIfNeeded();
          if (
            this.isPreview ||
            this.isBaseCampBlocking() ||
            this.settlementOverlay?.isOpen() ||
            this.isAnyModalOrPendingChoiceOpen()
          ) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.handleLockedBattleEntranceBufferedAction({ kind: 'skill', skillIndex });
            return;
          }
          const skillAction: BufferedBattleEntranceAction = { kind: 'skill', skillIndex };
          if (this.tryHandleSameFrameEntranceBattleAction(skillAction)) {
            return;
          }
          this.dispatchOrDeferInteractiveBattleAction(skillAction);
        },
        onCycleTarget: () => {
          this.unlockAudioIfNeeded();
          if (
            this.isPreview ||
            this.isBaseCampBlocking() ||
            this.settlementOverlay?.isOpen() ||
            this.isAnyModalOrPendingChoiceOpen()
          ) {
            return;
          }
          let forwardTargetCycle = true;
          const wasEntranceLocked = this.isBattleEntranceInputLocked();
          if (wasEntranceLocked) {
            const prevPhase = this.battleEntrance.getSnapshot().phase;
            forwardTargetCycle = shouldForwardTargetCycleAfterEntranceSkip(prevPhase);
            if (forwardTargetCycle) {
              this.clearBufferedAndArmBossSkipGuard();
              this.skipBattleEntrance();
            } else {
              this.handleLockedBattleEntranceBufferedAction({ kind: 'tab' });
            }
          }
          if (forwardTargetCycle) {
            if (!wasEntranceLocked && this.tryHandleSameFrameEntranceBattleAction({ kind: 'tab' })) {
              return;
            }
            this.cycleBattleTarget(wasEntranceLocked);
          }
        },
        onAttemptPact: () => {
          this.unlockAudioIfNeeded();
          if (
            this.isPreview ||
            this.isBaseCampBlocking() ||
            this.settlementOverlay?.isOpen() ||
            this.isAnyModalOrPendingChoiceOpen()
          ) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.handleLockedBattleEntranceBufferedAction({ kind: 'pact' });
            return;
          }
          if (this.tryHandleSameFrameEntranceBattleAction({ kind: 'pact' })) {
            return;
          }
          this.dispatchOrDeferInteractiveBattleAction({ kind: 'pact' });
        },
        onFlee: () => {
          this.unlockAudioIfNeeded();
          if (
            this.isPreview ||
            this.isBaseCampBlocking() ||
            this.settlementOverlay?.isOpen() ||
            this.isAnyModalOrPendingChoiceOpen()
          ) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.handleLockedBattleEntranceBufferedAction({ kind: 'flee' });
            return;
          }
          if (this.tryHandleSameFrameEntranceBattleAction({ kind: 'flee' })) {
            return;
          }
          this.dismissActiveBattleEntranceOnAction(false);
          this.clearDeferredBattleTurnAction(true);
          this.dismissHudBattleActionPopovers();
          this.dispatch({ type: 'flee' });
        },
        onSkipBattleEntrance: () => {
          this.unlockAudioIfNeeded();
          if (
            this.isPreview ||
            this.isBaseCampBlocking() ||
            this.isAnyModalOrPendingChoiceOpen()
          ) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.clearExploreAutoWalkPath();
            this.clearExploreHoverPreview();
            this.clearBufferedAndArmBossSkipGuard();
            this.clearDeferredBattleTurnAction(true);
            this.clearBattleStageHover(false);
            this.skipBattleEntrance();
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
          this.audio?.playCue?.('ui-click', { variant: 'focus' });
          this.refreshViewModel();
        },
        onDismissRelicToast: () => {
          this.unlockAudioIfNeeded();
          if (this.relicToast !== null) {
            this.relicToast = null;
            this.relicToastRemainingSec = 0;
            this.audio?.playCue?.('ui-click', { variant: 'focus' });
            this.refreshViewModel();
          }
        },
        onRestartRun: () => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.chronicleModal?.isOpen() &&
            !this.shrineOfferModal?.isOpen() &&
            !this.hasPendingRewardOffer() &&
            !this.sanctuaryModal?.isOpen() &&
            !this.hasPendingSanctuaryOffer() &&
            !this.vaultOfferModal?.isOpen() &&
            !this.hasPendingVaultOffer() &&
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
            !this.codexModal?.isOpen?.() &&
            !this.chronicleModal?.isOpen?.() &&
            !this.settlementOverlay?.isOpen?.() &&
            !this.pactReplaceModal?.isOpen?.()
          ) {
            this.audio?.playCue?.('ui-click', { variant: 'confirm' });
            this.dispatch({ type: 'choose_reward', optionIndex: index });
          }
        },
        onSkip: () => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen?.() &&
            !this.chronicleModal?.isOpen?.() &&
            !this.settlementOverlay?.isOpen?.() &&
            !this.pactReplaceModal?.isOpen?.()
          ) {
            this.audio?.playCue?.('ui-click', { variant: 'focus' });
            this.suppressNextRewardSkipClick = true;
            try {
              this.dispatch({ type: 'choose_reward', optionIndex: -1 });
            } finally {
              this.suppressNextRewardSkipClick = false;
            }
          }
        },
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
      });

      this.sanctuaryModal = mountSanctuaryModal(this.uiContainer, {
        onChoose: (choice) => {
          this.unlockAudioIfNeeded();
          const hasPendingReward =
            typeof this.hasPendingRewardOffer === 'function'
              ? this.hasPendingRewardOffer()
              : this.runState?.pendingShrineOffer != null ||
                (this.runState?.battleRewardMode === true &&
                  this.runState.pendingBattleReward != null);
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen?.() &&
            !this.chronicleModal?.isOpen?.() &&
            !this.settlementOverlay?.isOpen?.() &&
            !this.pactReplaceModal?.isOpen?.() &&
            !this.shrineOfferModal?.isOpen?.() &&
            !hasPendingReward
          ) {
            this.audio?.playCue?.('ui-click', {
              variant: choice === 'leave' ? 'focus' : 'confirm',
            });
            this.dispatch({ type: 'choose_sanctuary', choice });
          }
        },
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
      });

      this.vaultOfferModal = mountVaultOfferModal(this.uiContainer, {
        onChoose: (choice) => {
          this.unlockAudioIfNeeded();
          const hasPendingReward =
            typeof this.hasPendingRewardOffer === 'function'
              ? this.hasPendingRewardOffer()
              : this.runState?.pendingShrineOffer != null ||
                (this.runState?.battleRewardMode === true &&
                  this.runState.pendingBattleReward != null);
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen?.() &&
            !this.chronicleModal?.isOpen?.() &&
            !this.settlementOverlay?.isOpen?.() &&
            !this.pactReplaceModal?.isOpen?.() &&
            !this.shrineOfferModal?.isOpen?.() &&
            !hasPendingReward
          ) {
            this.audio?.playCue?.('ui-click', {
              variant: choice === 'leave' ? 'focus' : 'confirm',
            });
            this.dispatch({ type: 'choose_vault', choice });
          }
        },
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
      });

      this.altarOfferModal = mountAltarOfferModal(this.uiContainer, {
        onChoose: (choice) => this.handleAltarOfferChoice(choice),
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
      });

      this.eliteTrialModal = mountEliteTrialModal(this.uiContainer, {
        onChoose: (choice) => this.handleEliteTrialChoice(choice),
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
      });

      if (
        typeof document !== 'undefined' &&
        document !== null &&
        typeof document.createElement === 'function'
      ) {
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
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.chronicleModal?.isOpen()
          ) {
            this.handleRestartRequest();
          }
        },
        onReturnToBaseCamp: () => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen() &&
            !this.chronicleModal?.isOpen()
          ) {
            this.openBaseCampFromSettlement();
          }
        },
        onOpenCodex: () => {
          this.unlockAudioIfNeeded();
          this.toggleCodex();
        },
        onCardReveal: (index) => {
          if ((this.reducedMotion || this.reducedStimulus) && index > 0) {
            return;
          }
          this.audio?.playCue?.('card-flip');
        },
        onUnlockHighlight: () => {
          this.audio?.playCue?.('unlock-chime');
        },
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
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
        onCardReveal: (index) => {
          if ((this.reducedMotion || this.reducedStimulus) && index > 0) {
            return;
          }
          this.audio?.playCue?.('card-flip');
        },
        onUnlockHighlight: () => {
          this.audio?.playCue?.('unlock-chime');
        },
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
      });

      this.pactReplaceModal = mountPactReplaceModal(this.uiContainer, {
        onSelectSlot: (targetIndex: number, replaceSlotIndex: number) => {
          this.unlockAudioIfNeeded();
          if (
            !this.isPreview &&
            !this.isBaseCampBlocking() &&
            !this.codexModal?.isOpen?.() &&
            !this.chronicleModal?.isOpen?.() &&
            !this.settlementOverlay?.isOpen?.() &&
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
          } else {
            this.syncHudModalOverlayVisibility();
          }
        },
        onCancel: () => {
          this.audio?.playCue?.('ui-click', { variant: 'focus' });
          this.stageDirty = true;
          this.syncHudModalOverlayVisibility();
        },
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
      });

      this.codexModal = mountCodexModal(
        this.uiContainer,
        () => {
          this.audio?.playCue?.('ui-click', { variant: 'focus' });
          this.syncEliteTrialOverlay();
          this.syncHudModalOverlayVisibility();
        },
        {
          onUiSound: (variant) => {
            this.unlockAudioIfNeeded();
            this.audio?.playCue?.('ui-click', { variant });
          },
          persistSkipState: !this.isPreview && this.persistMeta,
        },
      );

      this.chronicleModal = mountChronicleModal(this.uiContainer, {
        onExportBackup: () => this.handleExportMetaBackup(),
        onImportBackup: (code, mode) => this.handleImportMetaBackup(code, mode),
        onClose: () => {
          this.audio?.playCue?.('ui-click', { variant: 'focus' });
          this.stageDirty = true;
          this.syncEliteTrialOverlay();
          this.syncHudModalOverlayVisibility();
        },
        onUiSound: (variant) => {
          this.unlockAudioIfNeeded();
          this.audio?.playCue?.('ui-click', { variant });
        },
      });

      this.uiContainer.addEventListener('pointerdown', this.handlePointerDown);
    }

    if (!this.isPreview && typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.handlePageHide);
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
    if (typeof document !== 'undefined') {
      if (typeof document.removeEventListener === 'function') {
        try {
          document.removeEventListener('visibilitychange', this.handleVisibilityChange);
        } catch {
          // Ignore partial/stub document listeners.
        }
      }
      if (typeof document.addEventListener === 'function') {
        try {
          document.addEventListener('visibilitychange', this.handleVisibilityChange);
        } catch {
          // Ignore partial/stub document listeners.
        }
      }
      this.audio?.setBackgroundSuspended?.(
        document.hidden === true || document.visibilityState === 'hidden',
      );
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
    this.audio?.setReducedStimulus?.(this.reducedMotion || this.reducedStimulus);
    this.syncContainerMotionClasses();

    this.input.on('pointerdown', this.handleStagePointerDown);
    this.input.on('pointermove', this.handleStagePointerMove);
    this.input.on('pointerout', this.handleStagePointerOut);
    this.input.on('gameout', this.handleStagePointerOut);

    this.events.off(Phaser.Scenes.Events.SHUTDOWN, this.handleSceneShutdown);
    this.events.off(Phaser.Scenes.Events.DESTROY, this.handleSceneDestroy);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.handleSceneShutdown);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.handleSceneDestroy);

    const scaleResizeEvent = Phaser.Scale?.Events?.RESIZE;
    if (scaleResizeEvent !== undefined) {
      this.scale?.off?.(scaleResizeEvent, this.handleWindowResize);
      this.scale?.on?.(scaleResizeEvent, this.handleWindowResize);
    }

    if (this.previewScenario === 'base_camp' || this.openBaseCampOnCreate) {
      this.baseCampOpen = true;
    }

    this.refreshViewModel();
    this.pendingResizeCodexButtonPosResolve = false;
    this.cachedCodexButtonPos = null;
    this.lastKnownCodexButtonPos = null;
    if (this.shouldSliceBootPrewarm()) {
      this.pendingCodexButtonPosResolve = true;
    } else {
      this.pendingCodexButtonPosResolve = false;
      this.resolveCodexButtonCanvasPos(false);
    }
    const deferExploreSynergyAfterCreate =
      this.shouldSliceBootPrewarm() && this.pendingExploreSynergyHudMeasure;
    if (deferExploreSynergyAfterCreate) {
      this.pendingExploreSynergyHudMeasure = false;
    }
    this.prewarmFloorAssets();
    this.stageDirty = false;
    this.redrawStage();
    if (deferExploreSynergyAfterCreate) {
      this.pendingExploreSynergyHudMeasure = true;
      if (this.pendingGpuWarmupStage <= 0) {
        this.stageDirty = true;
      }
    }
    this.scheduleCodexIdlePrewarm();
  }

  private ensureBattleSpotlightCanvas(width: number, height: number): HTMLCanvasElement | null {
    if (
      typeof document === 'undefined' ||
      document === null ||
      typeof document.createElement !== 'function' ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return null;
    }
    if (
      this.battleSpotlightCanvas != null &&
      this.battleSpotlightCanvas.width === width &&
      this.battleSpotlightCanvas.height === height
    ) {
      return this.battleSpotlightCanvas;
    }
    const createElement = document.createElement;
    if (isOffscreenBreakerTripped(this.battleSpotlightBreaker, createElement)) {
      const stale = this.battleSpotlightCanvas ?? null;
      this.battleSpotlightCanvas = null;
      if (stale != null) {
        zeroCanvasSafe(stale);
      }
      return null;
    }
    const reuse = this.battleSpotlightCanvas ?? null;
    this.battleSpotlightCanvas = null;
    let canvas: HTMLCanvasElement | null = reuse;
    if (canvas == null) {
      try {
        canvas = document.createElement('canvas');
      } catch {
        recordOffscreenBreakerFailure(this.battleSpotlightBreaker, createElement);
        return null;
      }
    }
    if (canvas == null || typeof canvas.getContext !== 'function') {
      if (canvas != null && typeof canvas === 'object') {
        zeroCanvasSafe(canvas);
      }
      recordOffscreenBreakerFailure(this.battleSpotlightBreaker, createElement);
      return null;
    }
    let baked = false;
    try {
      let sCtx: CanvasRenderingContext2D | null = null;
      try {
        canvas.width = width;
        canvas.height = height;
        sCtx = canvas.getContext('2d');
      } catch {
        sCtx = null;
      }
      if (!hasSpotlightOffscreenPrimitives(sCtx)) {
        return null;
      }
      sCtx.save();
      try {
        if (typeof sCtx.clearRect === 'function') {
          sCtx.clearRect(0, 0, width, height);
        }

        // Layer 1 (a): Vertical atmospheric night-ruin depth veil
        let verticalFill: string | CanvasGradient = BATTLE_VEIL_FALLBACK;
        if (typeof sCtx.createLinearGradient === 'function') {
          const verticalVeil = sCtx.createLinearGradient(0, 0, 0, height);
          if (verticalVeil != null && typeof verticalVeil.addColorStop === 'function') {
            verticalVeil.addColorStop(0, BATTLE_VEIL_SKY_TOP);
            verticalVeil.addColorStop(0.28, BATTLE_VEIL_SKY_UPPER);
            verticalVeil.addColorStop(0.52, BATTLE_VEIL_HORIZON_MID);
            verticalVeil.addColorStop(1, BATTLE_VEIL_FOREGROUND_BOT);
            verticalFill = verticalVeil;
          }
        }
        sCtx.fillStyle = verticalFill;
        sCtx.fillRect(0, 0, width, height);

        // Layer 2 (b): Elliptical peripheral vignette containment muting exposed wall grids behind back rows
        if (
          typeof sCtx.createRadialGradient === 'function' &&
          typeof sCtx.translate === 'function' &&
          typeof sCtx.scale === 'function'
        ) {
          const vigCx = width * 0.48;
          const vigCy = height * 0.50;
          const vigRx = Math.max(1, width * 0.56);
          const vigRy = Math.max(1, height * 0.52);
          const aspectY = vigRy / vigRx;
          sCtx.save();
          try {
            sCtx.translate(vigCx, vigCy);
            sCtx.scale(1, aspectY);
            const vignette = sCtx.createRadialGradient(0, 0, vigRx * 0.34, 0, 0, vigRx);
            if (vignette != null && typeof vignette.addColorStop === 'function') {
              vignette.addColorStop(0, BATTLE_VEIL_CLEAR);
              vignette.addColorStop(0.62, BATTLE_VEIL_VIGNETTE_MID);
              vignette.addColorStop(1, BATTLE_VEIL_VIGNETTE_EDGE);
              sCtx.fillStyle = vignette;
              sCtx.fillRect(-vigCx, -vigCy / aspectY, width, height / aspectY);
            }
          } finally {
            sCtx.restore();
          }
        }

        // Layer 3 (c): Pre-baked mid-ground stone-court horizon tray centered on dueling court
        const scaleX = width / 1280;
        const scaleY = height / 720;
        const courtCx = width * (605 / 1280);
        const courtCy = height * (356 / 720);

        traceEllipseSafe(sCtx, courtCx, courtCy + 6 * scaleY, 448 * scaleX, 92 * scaleY);
        sCtx.fillStyle = BATTLE_COURT_TRAY_OUTER;
        sCtx.fill();

        traceEllipseSafe(sCtx, courtCx, courtCy + 2 * scaleY, 376 * scaleX, 74 * scaleY);
        sCtx.fillStyle = BATTLE_COURT_TRAY_MID;
        sCtx.fill();
        sCtx.strokeStyle = BATTLE_COURT_TRAY_RIM;
        sCtx.lineWidth = 1;
        sCtx.stroke();

        traceEllipseSafe(sCtx, courtCx, courtCy, 338 * scaleX, 64 * scaleY);
        sCtx.fillStyle = BATTLE_COURT_TRAY_INNER;
        sCtx.fill();
      } finally {
        sCtx.restore();
      }
      this.battleSpotlightCanvas = canvas;
      recordOffscreenBreakerSuccess(this.battleSpotlightBreaker, createElement);
      baked = true;
      return canvas;
    } catch {
      return null;
    } finally {
      if (!baked) {
        recordOffscreenBreakerFailure(this.battleSpotlightBreaker, createElement);
        zeroCanvasSafe(canvas);
      }
    }
  }

  private cancelCodexIdlePrewarm(): void {
    const timerId = this.codexPrewarmTimerId;
    this.codexPrewarmTimerId = null;
    if (timerId !== null && typeof clearTimeout === 'function') {
      try {
        clearTimeout(timerId);
      } catch {
        // Best-effort timer teardown.
      }
    }
    const idleId = this.codexPrewarmIdleId;
    this.codexPrewarmIdleId = null;
    if (idleId !== null && typeof window !== 'undefined' && window !== null) {
      const cancelIdle = (
        window as Window & { readonly cancelIdleCallback?: (handle: number) => void }
      ).cancelIdleCallback;
      if (typeof cancelIdle === 'function') {
        try {
          cancelIdle.call(window, idleId);
        } catch {
          // Best-effort idle callback teardown.
        }
      }
    }
    try {
      this.codexModal?.cancelPrewarm?.();
    } catch {
      // Best-effort prewarm rAF teardown.
    }
  }

  private canRunCodexIdlePrewarm(): boolean {
    if (
      this.cleanedUp ||
      !this.sceneCreated ||
      this.codexModal === null ||
      typeof this.codexModal.prewarm !== 'function' ||
      this.codexModal.isOpen()
    ) {
      return false;
    }
    if (
      this.battleEntrance?.isActive?.() === true ||
      this.currentVm?.phase === 'battle' ||
      this.runState?.phase === 'battle'
    ) {
      return false;
    }
    if (
      typeof document !== 'undefined' &&
      document !== null &&
      (document.hidden === true || document.visibilityState === 'hidden')
    ) {
      return false;
    }
    return this.currentVm?.codex != null;
  }

  private scheduleCodexIdlePrewarm(): void {
    this.cancelCodexIdlePrewarm();
    if (!this.canRunCodexIdlePrewarm() || typeof setTimeout !== 'function') {
      return;
    }
    const runPrewarm = (): void => {
      this.codexPrewarmIdleId = null;
      if (!this.canRunCodexIdlePrewarm()) {
        return;
      }
      const codex = this.currentVm?.codex;
      if (codex != null) {
        this.codexModal?.prewarm?.(codex);
      }
    };
    this.codexPrewarmTimerId = setTimeout(() => {
      this.codexPrewarmTimerId = null;
      if (!this.canRunCodexIdlePrewarm()) {
        return;
      }
      const win =
        typeof window !== 'undefined' && window !== null
          ? (window as Window & {
              readonly requestIdleCallback?: (
                cb: () => void,
                opts?: { readonly timeout?: number },
              ) => number;
            })
          : null;
      if (win !== null && typeof win.requestIdleCallback === 'function') {
        try {
          let idleRanSync = false;
          const id = win.requestIdleCallback(
            () => {
              idleRanSync = true;
              runPrewarm();
            },
            { timeout: 1200 },
          );
          if (!idleRanSync) {
            this.codexPrewarmIdleId = id;
          }
          return;
        } catch {
          this.codexPrewarmIdleId = null;
        }
      }
      runPrewarm();
    }, 450);
  }

  private cancelDeferredFloorPrewarm(): void {
    const currentGen =
      typeof this.deferredFloorPrewarmRafGen === 'number' &&
      Number.isFinite(this.deferredFloorPrewarmRafGen)
        ? this.deferredFloorPrewarmRafGen
        : 0;
    this.deferredFloorPrewarmRafGen = currentGen + 1;
    if (
      typeof this.deferredFloorPrewarmRafId === 'number' &&
      Number.isFinite(this.deferredFloorPrewarmRafId)
    ) {
      const rafId = this.deferredFloorPrewarmRafId;
      this.deferredFloorPrewarmRafId = null;
      if (typeof cancelAnimationFrame === 'function') {
        try {
          cancelAnimationFrame(rafId);
        } catch {
          // Ignore restricted/stubbed cancelAnimationFrame errors during teardown
        }
      }
    } else {
      this.deferredFloorPrewarmRafId = null;
    }
  }

  private scheduleDeferredFloorPrewarm(): boolean {
    const isStaleOrInactive = (): boolean =>
      this.cleanedUp ||
      !this.sceneCreated ||
      this.baseCampOpen === true ||
      (this.runState != null && this.runState.phase !== 'explore');
    if (isStaleOrInactive()) {
      return false;
    }
    if (
      typeof this.deferredFloorPrewarmRafId === 'number' &&
      Number.isFinite(this.deferredFloorPrewarmRafId)
    ) {
      return true;
    }
    if (typeof requestAnimationFrame !== 'function') {
      this.prewarmFloorAssets(this.isLiveRafLoopRunning());
      return false;
    }
    const scheduledGen =
      typeof this.deferredFloorPrewarmRafGen === 'number' &&
      Number.isFinite(this.deferredFloorPrewarmRafGen)
        ? this.deferredFloorPrewarmRafGen
        : 0;
    this.deferredFloorPrewarmRafGen = scheduledGen;
    let prewarmRan = false;
    let fallbackTriggered = false;
    const runDeferredPrewarm = (): void => {
      if (scheduledGen !== this.deferredFloorPrewarmRafGen) {
        return;
      }
      this.deferredFloorPrewarmRafId = null;
      if (isStaleOrInactive()) {
        this.cancelDeferredFloorPrewarm();
        return;
      }
      this.deferredFloorPrewarmRafGen = scheduledGen + 1;
      prewarmRan = true;
      this.prewarmFloorAssets(this.isLiveRafLoopRunning());
    };
    let outerSettled = false;
    let outerRafId: number;
    try {
      outerRafId = requestAnimationFrame(() => {
        outerSettled = true;
        if (scheduledGen !== this.deferredFloorPrewarmRafGen) {
          return;
        }
        this.deferredFloorPrewarmRafId = null;
        if (isStaleOrInactive()) {
          this.cancelDeferredFloorPrewarm();
          return;
        }
        if (typeof requestAnimationFrame !== 'function') {
          fallbackTriggered = true;
          runDeferredPrewarm();
          return;
        }
        let innerSettled = false;
        let innerRafId: number;
        try {
          innerRafId = requestAnimationFrame(() => {
            innerSettled = true;
            runDeferredPrewarm();
          });
        } catch {
          fallbackTriggered = true;
          this.cancelDeferredFloorPrewarm();
          if (!prewarmRan && !isStaleOrInactive()) {
            prewarmRan = true;
            this.prewarmFloorAssets(this.isLiveRafLoopRunning());
          }
          return;
        }
        if (innerSettled) {
          return;
        }
        if (typeof innerRafId !== 'number' || !Number.isFinite(innerRafId)) {
          fallbackTriggered = true;
          this.cancelDeferredFloorPrewarm();
          if (!prewarmRan && !isStaleOrInactive()) {
            prewarmRan = true;
            this.prewarmFloorAssets(this.isLiveRafLoopRunning());
          }
          return;
        }
        if (scheduledGen === this.deferredFloorPrewarmRafGen) {
          this.deferredFloorPrewarmRafId = innerRafId;
        }
      });
    } catch {
      this.cancelDeferredFloorPrewarm();
      if (!prewarmRan && !isStaleOrInactive()) {
        prewarmRan = true;
        this.prewarmFloorAssets(this.isLiveRafLoopRunning());
      }
      return false;
    }
    if (outerSettled) {
      return !fallbackTriggered;
    }
    if (typeof outerRafId !== 'number' || !Number.isFinite(outerRafId)) {
      this.cancelDeferredFloorPrewarm();
      if (!prewarmRan && !isStaleOrInactive()) {
        prewarmRan = true;
        this.prewarmFloorAssets(this.isLiveRafLoopRunning());
      }
      return false;
    }
    if (scheduledGen === this.deferredFloorPrewarmRafGen) {
      this.deferredFloorPrewarmRafId = outerRafId;
    }
    return true;
  }

  private buildStageCreaturePrewarmKey(spec: CreatureRenderSpec): string {
    return `${spec.speciesId}|${spec.clan}|${spec.element}|${spec.isBoss ? 1 : 0}`;
  }

  private buildRailSpriteCacheKey(
    speciesId: string,
    clan: string,
    element: string,
    railFacing: 'left' | 'right',
  ): string {
    return `${speciesId}|${clan}|${element}|${railFacing}`;
  }

  private bakeRailSpriteIntoCache(
    targetCache: Map<string, HTMLCanvasElement>,
    maxEntries: number,
    railKey: string,
    spec: CreatureRenderSpec,
    railCreateElement: typeof document.createElement,
  ): void {
    if (targetCache.has(railKey) || targetCache.size >= maxEntries) {
      return;
    }
    let badgeCanvas: HTMLCanvasElement | null = null;
    try {
      badgeCanvas = document.createElement('canvas');
    } catch {
      badgeCanvas = null;
    }
    if (badgeCanvas != null && typeof badgeCanvas.getContext === 'function') {
      let badgeReady = false;
      try {
        badgeCanvas.width = 28;
        badgeCanvas.height = 28;
        const badgeCtx = badgeCanvas.getContext('2d');
        if (hasCreatureDrawCanvasPrimitives(badgeCtx)) {
          try {
            drawCreature(badgeCtx, spec, 14, 14, 22, 0);
          } finally {
            releaseCreatureContextCache(badgeCtx);
          }
          targetCache.set(railKey, badgeCanvas);
          recordOffscreenBreakerSuccess(this.railSpriteBreaker, railCreateElement);
          badgeReady = true;
        }
      } catch {
        // Ignore rail badge prewarm failures; turn-order rail falls back to direct draw
      } finally {
        if (!badgeReady) {
          recordOffscreenBreakerFailure(this.railSpriteBreaker, railCreateElement);
          zeroCanvasSafe(badgeCanvas);
        }
      }
    } else {
      if (badgeCanvas != null && typeof badgeCanvas === 'object') {
        zeroCanvasSafe(badgeCanvas);
      }
      recordOffscreenBreakerFailure(this.railSpriteBreaker, railCreateElement);
    }
  }

  private prewarmSingleRailSprite(spec: CreatureRenderSpec): void {
    if (
      typeof document === 'undefined' ||
      document === null ||
      typeof document.createElement !== 'function' ||
      !(this.railSpriteCache instanceof Map)
    ) {
      return;
    }
    const railCreateElement = document.createElement;
    if (isOffscreenBreakerTripped(this.railSpriteBreaker, railCreateElement)) {
      return;
    }
    const railFacing = spec.facing === 'right' ? 'right' : 'left';
    const railKey = this.buildRailSpriteCacheKey(
      spec.speciesId,
      spec.clan,
      spec.element,
      railFacing,
    );
    if (spec.isBoss) {
      // Keep Boss-crowned rail badges isolated in bossRailSpriteCache so railSpriteCache
      // preserves its 4-part key contract without ever poisoning non-boss badges with Boss crowns.
      if (this.bossRailSpriteCache instanceof Map) {
        this.bakeRailSpriteIntoCache(
          this.bossRailSpriteCache,
          16,
          railKey,
          spec,
          railCreateElement,
        );
      }
      if (!isOffscreenBreakerTripped(this.railSpriteBreaker, railCreateElement)) {
        this.bakeRailSpriteIntoCache(
          this.railSpriteCache,
          32,
          railKey,
          { ...spec, isBoss: false },
          railCreateElement,
        );
      }
      return;
    }
    this.bakeRailSpriteIntoCache(this.railSpriteCache, 32, railKey, spec, railCreateElement);
  }

  private syncPrewarmStageCtxCache(): void {
    if (this.prewarmedStageCreatureCtx !== this.stageCtx) {
      if (this.prewarmedStageCreatureKeys instanceof Set) {
        this.prewarmedStageCreatureKeys.clear();
      }
      this.prewarmedStageCreatureCtx = this.stageCtx;
    }
  }

  private recordPrewarmedStageCreatureKeys(specs: readonly CreatureRenderSpec[]): void {
    if (this.stageCtx == null || !(this.prewarmedStageCreatureKeys instanceof Set)) {
      return;
    }
    this.syncPrewarmStageCtxCache();
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i];
      if (!spec) {
        continue;
      }
      if (this.prewarmedStageCreatureKeys.size >= 128) {
        this.prewarmedStageCreatureKeys.clear();
      }
      this.prewarmedStageCreatureKeys.add(this.buildStageCreaturePrewarmKey(spec));
    }
  }

  private drainPendingFloorPrewarm(maxSpecs: number): number {
    const specs = this.pendingFloorPrewarmSpecs;
    if (!Array.isArray(specs) || maxSpecs <= 0) {
      return 0;
    }
    const total = specs.length;
    let index = Number.isFinite(this.pendingFloorPrewarmIndex)
      ? Math.max(0, Math.floor(this.pendingFloorPrewarmIndex))
      : 0;
    if (index >= total) {
      return 0;
    }
    this.syncPrewarmStageCtxCache();
    const hasStageKeys = this.prewarmedStageCreatureKeys instanceof Set;
    const uncachedForCtx: CreatureRenderSpec[] = [];
    let processed = 0;
    let remainingBossSpecs = Number.isFinite(this.pendingBossPhasePrewarmCount)
      ? Math.max(0, Math.floor(this.pendingBossPhasePrewarmCount))
      : 0;
    while (index < total && processed < maxSpecs) {
      const spec = specs[index];
      index += 1;
      if (!spec) {
        continue;
      }
      if (remainingBossSpecs > 0) {
        remainingBossSpecs -= 1;
      }
      processed += 1;
      const key = this.buildStageCreaturePrewarmKey(spec);
      if (this.stageCtx == null || !hasStageKeys || !this.prewarmedStageCreatureKeys.has(key)) {
        uncachedForCtx.push(spec);
      }
      this.prewarmSingleRailSprite(spec);
    }
    this.pendingFloorPrewarmIndex = index;
    this.pendingBossPhasePrewarmCount = remainingBossSpecs;
    if (uncachedForCtx.length > 0) {
      prewarmCreatureRenderer(uncachedForCtx, [42, 64, 84, 128], this.stageCtx ?? undefined);
      this.recordPrewarmedStageCreatureKeys(uncachedForCtx);
    }
    if (index >= total) {
      this.pendingFloorPrewarmSpecs = [];
      this.pendingFloorPrewarmIndex = 0;
      this.pendingBossPhasePrewarmCount = 0;
    }
    return processed;
  }

  private safeBoundedPrewarmArrayLength(value: unknown, maxLen: number): number {
    try {
      if (!Array.isArray(value)) {
        return -1;
      }
      const rawLen = value.length;
      if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
        return 0;
      }
      return rawLen > maxLen ? maxLen : Math.floor(rawLen);
    } catch {
      return -1;
    }
  }

  private buildBattleCombatantPrewarmSig(state: RunState): string {
    let battle: RunState['battle'] | undefined;
    let rawEnemies: unknown;
    try {
      battle = state?.battle;
      rawEnemies = battle?.enemies;
    } catch {
      return '';
    }
    const enemiesLen = this.safeBoundedPrewarmArrayLength(rawEnemies, 16);
    if (battle == null || enemiesLen < 0) {
      return '';
    }
    let sig = '';
    let rawMembers: unknown;
    try {
      rawMembers = state.party?.members;
    } catch {
      rawMembers = null;
    }
    const membersLen = this.safeBoundedPrewarmArrayLength(rawMembers, 16);
    if (membersLen > 0) {
      const members = rawMembers as readonly unknown[];
      for (let i = 0; i < membersLen; i += 1) {
        try {
          if (!Object.prototype.hasOwnProperty.call(members, i)) {
            sig += ',';
            continue;
          }
          const member = members[i] as { readonly speciesId?: unknown } | null | undefined;
          if (member != null && typeof member.speciesId === 'string') {
            sig += member.speciesId;
          }
        } catch {
          // Ignore hostile member proxy
        }
        sig += ',';
      }
    }
    sig += '|';
    let bossUid: string | null = null;
    try {
      const rawUid = battle.bossState?.bossUid;
      if (typeof rawUid === 'string') {
        bossUid = rawUid;
      }
    } catch {
      bossUid = null;
    }
    let battleIsBoss = false;
    try {
      battleIsBoss = state.battle != null && state.battle.isBoss === true;
    } catch {
      battleIsBoss = false;
    }
    const enemies = rawEnemies as readonly unknown[];
    for (let i = 0; i < enemiesLen; i += 1) {
      try {
        if (!Object.prototype.hasOwnProperty.call(enemies, i)) {
          sig += ',';
          continue;
        }
        const enemy = enemies[i] as
          | { readonly speciesId?: unknown; readonly element?: unknown; readonly uid?: unknown; readonly isBoss?: unknown }
          | null
          | undefined;
        if (enemy != null) {
          const sp = typeof enemy.speciesId === 'string' ? enemy.speciesId : '';
          const el =
            typeof enemy.element === 'string' && isValidElementId(enemy.element)
              ? enemy.element
              : '';
          const isBoss =
            Boolean(enemy.isBoss) ||
            (battleIsBoss && (bossUid !== null ? enemy.uid === bossUid : i === 0));
          sig += `${sp}@${el}:${isBoss ? 1 : 0}`;
        }
      } catch {
        // Ignore hostile enemy proxy
      }
      sig += ',';
    }
    return sig;
  }

  private flushPendingPrewarmForBattle(state: RunState): void {
    // Abort any pending/in-flight idle codex prewarm slices before battle entrance & combat hot frames.
    this.cancelCodexIdlePrewarm();
    // Only synchronously prepare the lightweight battle surfaces and active combatants needed
    // for the immediate battle frame. Leave remaining deferred GPU warmup stages (CJK glyph atlas,
    // preview battle shader pass, boss stage director) and Stage 1 codex rect probe to idle ticks
    // so battle entry never stalls input dispatch or triggers forced synchronous layout (FSL).
    if (
      !this.battleSurfacePrewarmAttempted &&
      (this.battleSpotlightCanvas == null ||
        this.battleBackdropCanvas == null ||
        !this.battleVfxPrewarmed)
    ) {
      this.ensureBattleSurfacePrewarm();
    }
    this.battleSurfacePrewarmAttempted = true;
    let battle: RunState['battle'] | undefined;
    let rawEnemies: unknown;
    try {
      battle = state?.battle;
      rawEnemies = battle?.enemies;
    } catch {
      return;
    }
    const enemiesLen = this.safeBoundedPrewarmArrayLength(rawEnemies, 16);
    if (battle == null || enemiesLen < 0) {
      return;
    }
    let battleIsBoss = false;
    try {
      battleIsBoss = state.battle != null && state.battle.isBoss === true;
    } catch {
      battleIsBoss = false;
    }
    if (this.stageCtx != null) {
      this.lastFlushedBattleCombatantSig = this.buildBattleCombatantPrewarmSig(state);
      if (battleIsBoss) {
        try {
          prewarmBossStageMetrics(this.stageCtx);
        } catch {
          // Degrade cleanly on restricted/detached live stage context.
        }
      }
    } else {
      this.lastFlushedBattleCombatantSig = '';
    }
    const urgentSpecs: CreatureRenderSpec[] = [];
    const seenUrgent = new Set<string>();
    const addUrgent = (
      speciesId: unknown,
      facing: 'right' | 'left',
      isBoss: boolean,
      elementOverride?: ElementId,
    ): void => {
      if (typeof speciesId !== 'string' || speciesId.trim().length === 0) {
        return;
      }
      const trimmedId = speciesId.trim();
      const visual = resolveVisualClanForSpecies(trimmedId, CONTENT_PACK);
      const element: ElementId =
        typeof elementOverride === 'string' && isValidElementId(elementOverride)
          ? elementOverride
          : visual.element;
      const key = `${trimmedId}|${visual.clan}|${element}|${facing}|${isBoss ? 1 : 0}`;
      if (seenUrgent.has(key)) {
        return;
      }
      seenUrgent.add(key);
      urgentSpecs.push({
        speciesId: trimmedId,
        clan: visual.clan,
        element,
        facing,
        isBoss,
      });
    };
    let rawMembers: unknown;
    try {
      rawMembers = state.party?.members;
    } catch {
      rawMembers = null;
    }
    const membersLen = this.safeBoundedPrewarmArrayLength(rawMembers, 16);
    if (membersLen > 0) {
      const members = rawMembers as readonly unknown[];
      for (let i = 0; i < membersLen; i += 1) {
        let memberSp: unknown;
        try {
          if (!Object.prototype.hasOwnProperty.call(members, i)) {
            continue;
          }
          const member = members[i] as { readonly speciesId?: unknown } | null | undefined;
          if (member == null) {
            continue;
          }
          memberSp = member.speciesId;
        } catch {
          continue;
        }
        addUrgent(memberSp, 'right', false);
      }
    }
    let bossUid: string | null = null;
    try {
      const rawUid = battle.bossState?.bossUid;
      if (typeof rawUid === 'string') {
        bossUid = rawUid;
      }
    } catch {
      bossUid = null;
    }
    const enemies = rawEnemies as readonly unknown[];
    for (let i = 0; i < enemiesLen; i += 1) {
      let isBoss = false;
      let el: ElementId | undefined;
      let sp: unknown;
      try {
        if (!Object.prototype.hasOwnProperty.call(enemies, i)) {
          continue;
        }
        const enemy = enemies[i] as
          | { readonly speciesId?: unknown; readonly element?: unknown; readonly uid?: unknown; readonly isBoss?: unknown }
          | null
          | undefined;
        if (enemy == null) {
          continue;
        }
        isBoss =
          Boolean(enemy.isBoss) ||
          (battleIsBoss && (bossUid !== null ? enemy.uid === bossUid : i === 0));
        el =
          typeof enemy.element === 'string' && isValidElementId(enemy.element)
            ? enemy.element
            : undefined;
        sp = enemy.speciesId;
      } catch {
        continue;
      }
      addUrgent(sp, 'left', isBoss, el);
    }
    this.syncPrewarmStageCtxCache();
    if (urgentSpecs.length === 0) {
      return;
    }
    const hasStageKeys = this.prewarmedStageCreatureKeys instanceof Set;
    const uncachedForCtx: CreatureRenderSpec[] = [];
    for (let i = 0; i < urgentSpecs.length; i += 1) {
      const spec = urgentSpecs[i]!;
      if (
        this.stageCtx == null ||
        !hasStageKeys ||
        !this.prewarmedStageCreatureKeys.has(this.buildStageCreaturePrewarmKey(spec))
      ) {
        uncachedForCtx.push(spec);
      }
      this.prewarmSingleRailSprite(spec);
    }
    if (uncachedForCtx.length > 0) {
      prewarmCreatureRenderer(uncachedForCtx, [42, 64, 84, 128], this.stageCtx ?? undefined);
      this.recordPrewarmedStageCreatureKeys(uncachedForCtx);
    }
    if (battleIsBoss) {
      this.enqueueUpcomingBossPhasePrewarmSpecs(state);
    }
  }

  private enqueueUpcomingBossPhasePrewarmSpecs(state: RunState): void {
    try {
      let battle: RunState['battle'] | undefined;
      let battleIsBoss = false;
      let rawEnemies: unknown;
      try {
        battle = state?.battle;
        battleIsBoss = battle?.isBoss === true;
        rawEnemies = battle?.enemies;
      } catch {
        return;
      }
      if (battle == null || !battleIsBoss || this.safeBoundedPrewarmArrayLength(rawEnemies, 16) < 0) {
        return;
      }
      let floor = 1;
      try {
        const rawFloor = state.floor;
        if (typeof rawFloor === 'number' && Number.isFinite(rawFloor)) {
          floor = Math.max(1, Math.floor(rawFloor));
        }
      } catch {
        floor = 1;
      }
      let seed = 0;
      try {
        const rawSeed = state.seed;
        if (typeof rawSeed === 'number' && Number.isFinite(rawSeed)) {
          seed = rawSeed;
        }
      } catch {
        seed = 0;
      }
      const bossOnlyState = {
        floor,
        seed,
        battle,
        party: { members: EMPTY_PARTY_MEMBERS },
        dungeon: { encounters: [], eliteTrials: [] },
      } as unknown as RunState;
      const bossSpecs = collectFloorPrewarmCreatureSpecs(bossOnlyState, null, CONTENT_PACK);
      if (bossSpecs.length === 0) {
        this.pendingBossPhasePrewarmCount = 0;
        return;
      }

      const hasStageKeys = this.prewarmedStageCreatureKeys instanceof Set;
      const hasRailCache = this.railSpriteCache instanceof Map;
      const railPrewarmUnavailable =
        typeof document === 'undefined' ||
        document === null ||
        typeof document.createElement !== 'function' ||
        !hasRailCache ||
        this.railSpriteCache.size >= 32 ||
        isOffscreenBreakerTripped(this.railSpriteBreaker, document.createElement);
      const upcoming: CreatureRenderSpec[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < bossSpecs.length; i += 1) {
        const spec = bossSpecs[i];
        if (!spec) {
          continue;
        }
        const stageKey = this.buildStageCreaturePrewarmKey(spec);
        if (seen.has(stageKey)) {
          continue;
        }
        seen.add(stageKey);
        const railFacing = spec.facing === 'right' ? 'right' : 'left';
        const railKey = this.buildRailSpriteCacheKey(
          spec.speciesId,
          spec.clan,
          spec.element,
          railFacing,
        );
        const stageWarm =
          this.stageCtx == null || (hasStageKeys && this.prewarmedStageCreatureKeys.has(stageKey));
        const railWarm =
          railPrewarmUnavailable ||
          (spec.isBoss
            ? this.bossRailSpriteCache instanceof Map
              ? this.bossRailSpriteCache.has(railKey) || this.railSpriteCache.has(railKey)
              : this.railSpriteCache.has(railKey)
            : this.railSpriteCache.has(railKey));
        if (!stageWarm || !railWarm) {
          upcoming.push(spec);
        }
      }
      if (upcoming.length === 0) {
        this.pendingBossPhasePrewarmCount = 0;
        return;
      }

      // Prioritize upcoming boss phase variants ahead of any remaining undrained floor specs
      // so Turn 1-2 frames warm them (1 spec/frame) before Turn 2-3 shifts/summons land.
      const existingSpecs = Array.isArray(this.pendingFloorPrewarmSpecs)
        ? this.pendingFloorPrewarmSpecs
        : [];
      const existingIdx = Number.isFinite(this.pendingFloorPrewarmIndex)
        ? Math.max(0, Math.floor(this.pendingFloorPrewarmIndex))
        : 0;
      const merged: CreatureRenderSpec[] = [...upcoming];
      for (let i = existingIdx; i < existingSpecs.length && merged.length < 32; i += 1) {
        const prev = existingSpecs[i];
        if (!prev) {
          continue;
        }
        const key = this.buildStageCreaturePrewarmKey(prev);
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(prev);
        }
      }
      this.pendingFloorPrewarmSpecs = merged;
      this.pendingFloorPrewarmIndex = 0;
      this.pendingBossPhasePrewarmCount = upcoming.length;
    } catch {
      return;
    }
  }

  private ensureBattleBackdropBackingPrewarm(): boolean {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return true;
    }
    let ok = true;
    if (
      this.battleBackdropCanvas == null ||
      this.battleBackdropCanvas.width !== VIEWPORT.width ||
      this.battleBackdropCanvas.height !== VIEWPORT.height
    ) {
      const backdropCreateElement = document.createElement;
      if (isOffscreenBreakerTripped(this.battleBackdropBreaker, backdropCreateElement)) {
        this.clearBattleBackdropCache();
        ok = false;
      } else {
        const reuse = this.battleBackdropCanvas ?? null;
        this.battleBackdropCanvas = null;
        this.battleBackdropKey = '';
        this.battleBackdropDungeonRef = null;
        this.battleBackdropSeed = '';
        this.battleBackdropWidth = 0;
        this.battleBackdropHeight = 0;
        this.battleBackdropSecretRoomsRef = undefined;
        this.battleBackdropSecretBits = 0;
        let backdrop: HTMLCanvasElement | null = reuse;
        if (backdrop == null) {
          try {
            backdrop = document.createElement('canvas');
          } catch {
            backdrop = null;
          }
        }
        if (backdrop != null && typeof backdrop.getContext === 'function') {
          let ready = false;
          try {
            backdrop.width = VIEWPORT.width;
            backdrop.height = VIEWPORT.height;
            const bCtx = backdrop.getContext('2d');
            if (hasStaticTileOffscreenPrimitives(bCtx)) {
              bCtx.fillStyle = PALETTE.bgAbyss;
              bCtx.fillRect(0, 0, 1, 1);
              this.battleBackdropCanvas = backdrop;
              recordOffscreenBreakerSuccess(this.battleBackdropBreaker, backdropCreateElement);
              ready = true;
            }
          } catch {
            // Ignore offscreen backdrop prewarm failures; stage falls back to direct rendering
          } finally {
            if (!ready) {
              recordOffscreenBreakerFailure(this.battleBackdropBreaker, backdropCreateElement);
              zeroCanvasSafe(backdrop);
              ok = false;
            }
          }
        } else {
          if (backdrop != null && typeof backdrop === 'object') {
            zeroCanvasSafe(backdrop);
          }
          recordOffscreenBreakerFailure(this.battleBackdropBreaker, backdropCreateElement);
          ok = false;
        }
      }
    }
    return ok;
  }

  private ensureBattleVfxPrewarm(): boolean {
    if (!this.battleVfxPrewarmed) {
      const vfxPrewarm = (
        this.vfx as { prewarm?: (w: number, h: number) => void } | null | undefined
      )?.prewarm;
      if (typeof vfxPrewarm === 'function') {
        try {
          vfxPrewarm.call(this.vfx, VIEWPORT.width, VIEWPORT.height);
          this.battleVfxPrewarmed = true;
        } catch {
          return false;
        }
      }
    }
    return true;
  }

  private ensureBattleSurfacePrewarm(): boolean {
    this.battleSurfacePrewarmAttempted = true;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return true;
    }
    let ok = true;
    try {
      if (this.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height) === null) {
        ok = false;
      }
    } catch {
      ok = false;
    }
    if (!this.ensureBattleBackdropBackingPrewarm()) {
      ok = false;
    }
    if (!this.ensureBattleVfxPrewarm()) {
      ok = false;
    }
    return ok;
  }

  private ensureGpuWarmupCanvasAndContext(): CanvasRenderingContext2D | null {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    const warmW = 640;
    const warmH = 360;
    if (
      this.gpuWarmupCanvas != null &&
      this.gpuWarmupCanvas.width === warmW &&
      this.gpuWarmupCanvas.height === warmH
    ) {
      const existingCtx =
        typeof this.gpuWarmupCanvas.getContext === 'function'
          ? (this.gpuWarmupCanvas.getContext('2d') ?? null)
          : null;
      if (existingCtx === null) {
        this.releaseGpuWarmupCanvas();
        return null;
      }
      return existingCtx;
    }
    if (this.gpuWarmupCanvas != null) {
      this.releaseGpuWarmupCanvas();
    }
    let warmCanvas: HTMLCanvasElement | null = null;
    try {
      warmCanvas = document.createElement('canvas');
    } catch {
      return null;
    }
    if (warmCanvas == null || typeof warmCanvas.getContext !== 'function') {
      if (warmCanvas != null && typeof warmCanvas === 'object') {
        zeroCanvasSafe(warmCanvas);
      }
      return null;
    }
    let wCtx: CanvasRenderingContext2D | null = null;
    try {
      warmCanvas.width = warmW;
      warmCanvas.height = warmH;
      wCtx = warmCanvas.getContext('2d') ?? null;
    } catch {
      wCtx = null;
    }
    if (wCtx === null) {
      zeroCanvasSafe(warmCanvas);
      return null;
    }
    this.gpuWarmupCanvas = warmCanvas;
    return wCtx;
  }

  private drawWarmupFontTableSlice(
    wCtx: CanvasRenderingContext2D,
    startIdx: number,
    endExclusive: number,
  ): void {
    wCtx.fillStyle = PALETTE.textPrimary;
    wCtx.strokeStyle = PALETTE.inkDeep;
    wCtx.lineWidth = 2;
    const glyphChunkSize = 18;
    const clampedEnd = Math.min(WARMUP_FONT_TABLE.length, endExclusive);
    for (let i = Math.max(0, startIdx); i < clampedEnd; i += 1) {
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
  }

  private abortGpuWarmup(): void {
    this.releaseGpuWarmupCanvas();
    this.fontAtlasPrewarmed = true;
    this.pendingGpuWarmupStage = 0;
    this.gpuWarmupReleaseFrames = 0;
    if (this.pendingCodexButtonPosResolve) {
      this.pendingCodexButtonPosResolve = false;
      try {
        this.resolveCodexButtonCanvasPos();
      } catch {
        // Ignore DOM layout probe errors while aborting GPU warmup
      }
    }
    if (this.pendingExploreSynergyHudMeasure) {
      this.stageDirty = true;
    }
  }

  private runGpuWarmupStage(stage: number): boolean {
    const abortWarmup = (): false => {
      this.abortGpuWarmup();
      return false;
    };

    if (stage === 1) {
      // Micro-stage 1: battle spotlight 1280x720 radial gradient ONLY (isolated from VFX vignette & FSL)
      try {
        if (this.battleSpotlightCanvas == null) {
          this.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
        }
        if (
          typeof document === 'object' &&
          document !== null &&
          typeof document.createElement === 'function' &&
          this.battleSpotlightCanvas === null
        ) {
          return abortWarmup();
        }
        return true;
      } catch {
        return abortWarmup();
      }
    }

    if (stage === 2) {
      // Micro-stage 2: battle backdrop 1280x720 backing + BattleVfxDirector boss vignette prewarm
      try {
        if (
          this.battleBackdropCanvas == null ||
          this.battleBackdropCanvas.width !== VIEWPORT.width ||
          this.battleBackdropCanvas.height !== VIEWPORT.height
        ) {
          this.ensureBattleBackdropBackingPrewarm();
        }
        if (!this.battleVfxPrewarmed) {
          this.ensureBattleVfxPrewarm();
        }
        if (
          typeof document === 'object' &&
          document !== null &&
          typeof document.createElement === 'function' &&
          this.battleBackdropCanvas === null
        ) {
          return abortWarmup();
        }
        return true;
      } catch {
        return abortWarmup();
      }
    }

    if (stage === 3) {
      // Micro-stage 3: deferred codex button DOM rect probe ONLY (zero canvas work on same tick)
      try {
        if (this.pendingCodexButtonPosResolve) {
          this.pendingCodexButtonPosResolve = false;
          this.resolveCodexButtonCanvasPos();
        }
        return true;
      } catch {
        return abortWarmup();
      }
    }

    let wCtx: CanvasRenderingContext2D | null = null;
    let savedCtx = false;
    try {
      if (
        stage === GPU_WARMUP_CANVAS_START_STAGE &&
        this.gpuWarmupCanvas != null &&
        this.gpuWarmupReleaseFrames > 0
      ) {
        this.releaseGpuWarmupCanvas();
      }

      wCtx = this.ensureGpuWarmupCanvasAndContext();
      if (wCtx === null) {
        return abortWarmup();
      }

      const warmW = 640;
      const warmH = 360;
      wCtx.save();
      savedCtx = true;
      wCtx.scale(warmW / VIEWPORT.width, warmH / VIEWPORT.height);

      if (stage === 4) {
        if (typeof wCtx.createRadialGradient === 'function') {
          wCtx.createRadialGradient(0, 0, 0, 0, 0, 1);
        }
        // 4a (part 1). Warm battle stage combatants, plinths, and turn-order rail shaders
        // (arena backdrop, dueling dais & status plates are split to Stage 27 so neither tick stalls)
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
            'units',
          );
        }
      } else if (stage === 5) {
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
        try {
          wCtx.strokeStyle = withAlpha(PALETTE.foeOchre, 0.72);
          wCtx.lineWidth = 2;
          safeSetLineDash(wCtx, DASH_WARMUP);
          wCtx.beginPath();
          wCtx.moveTo(160, 220);
          wCtx.lineTo(220, 220);
          wCtx.stroke();
        } finally {
          wCtx.restore();
        }
      } else if (stage >= 6 && stage <= 9) {
        // 4c (creatures). Warm all 4 clans + boss strictly 1 creature per tick
        const clanIdx = stage - 6;
        const spec = WARMUP_ALL_CLAN_SPECS[clanIdx];
        if (spec !== undefined) {
          drawCreature(wCtx, spec, 140 + clanIdx * 110, 310, 42, 0.25);
        }
      } else if (stage === 10) {
        // 4c (emblems/status glyphs). Warm all 5 element emblems + status glyphs
        for (let i = 0; i < WARMUP_ELEMENT_IDS.length; i += 1) {
          drawElementEmblem(wCtx, WARMUP_ELEMENT_IDS[i]!, 40 + i * 24, 260, 14);
        }
        drawStatusGlyph(wCtx, 'weakness', 40, 290, 13, STATUS_GLYPH_WEAKNESS_OPTS);
        drawStatusGlyph(wCtx, 'hostility', 64, 290, 13, STATUS_GLYPH_HOSTILITY_OPTS);
      } else if (stage >= 11 && stage <= 16) {
        // 4c (CJK font glyph atlas). Micro-slice 11 font rows at <= 2 rows/tick (30px stroked row alone)
        const sliceStart = (stage - 11) * 2;
        this.drawWarmupFontTableSlice(wCtx, sliceStart, sliceStart + 2);
      } else if (stage === 17) {
        // 4d (part 1). Warm BattleVfxDirector Batch 1 (metal/wood/water + AoE/ricochet/shield_break/defeat)
        const warmVfx = new BattleVfxDirector({ reducedMotion: false });
        try {
          warmVfx.prewarm(VIEWPORT.width, VIEWPORT.height);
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
          warmVfx.triggerBossChargeInterrupt('f0', BATTLE_STAGE_SLOTS.foeFront, 0, {
            element: 'metal',
            selfDamage: 12,
            seed: 17,
          });
          warmVfx.triggerUnitDefeat('f1', BATTLE_STAGE_SLOTS.foeBack, 0);
          warmVfx.update(0.11);
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'world');
          warmVfx.update(0.06);
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'world');
          warmVfx.draw(wCtx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        } finally {
          warmVfx.clear(true);
        }
      } else if (stage === 18) {
        // 4d (part 2). Warm BattleVfxDirector Batch 2 (fire/earth elemental hits + residue + callouts)
        const warmVfx = new BattleVfxDirector({ reducedMotion: false });
        try {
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
        } finally {
          warmVfx.clear(true);
        }
      } else if (stage === 19) {
        // 4d (part 3). Warm status auras + clan telemetry underlay/overlay shaders
        drawUnitStatusAuras(wCtx, {
          x: BATTLE_STAGE_SLOTS.foeFront.x,
          y: BATTLE_STAGE_SLOTS.foeFront.y,
          plinthX: BATTLE_STAGE_SLOTS.foeFront.x,
          plinthY: BATTLE_STAGE_SLOTS.foeFront.y + 128 * 0.37,
          size: 128,
          isFront: true,
          shield: 24,
          hp: 20,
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
      } else if (stage === 20) {
        // 4d (part 4). Warm BattleEntranceDirector normal & boss curtains/banners
        const warmEntrance = new BattleEntranceDirector();
        warmEntrance.prewarm(wCtx, VIEWPORT.width, VIEWPORT.height);
      } else if (stage >= 21 && stage <= 26) {
        // 4e. Micro-sliced Boss HUD bars, entrance warnings, BossStageDirector passes & CJK ceremony fonts
        prewarmBossStageGraphics(wCtx, VIEWPORT.width, VIEWPORT.height, stage - 21);
      } else if (stage === 27) {
        // 4a (part 2). Warm battle stage arena backdrop, spotlight blit, dueling dais atmosphere & status plates
        const warmupBattle = createPreviewViewModelSource('battle').getSnapshot().battle;
        if (warmupBattle !== null) {
          this.renderBattleStageBody(
            wCtx,
            warmupBattle,
            VIEWPORT.width,
            VIEWPORT.height,
            false,
            null,
            true,
            'arena_plates',
          );
        }
      }
    } catch {
      if (wCtx !== null && savedCtx) {
        try {
          wCtx.restore();
        } catch {
          // Ignore secondary restore failure on restricted/detached warmup context.
        }
        savedCtx = false;
      }
      if (wCtx !== null) {
        this.releaseCachedTextMetricsForCtx(wCtx);
      }
      return abortWarmup();
    } finally {
      if (wCtx !== null) {
        if (savedCtx) {
          try {
            wCtx.restore();
          } catch {
            // Ignore secondary restore failure on restricted/detached warmup context.
          }
        }
        // Release any text/layout cache references to detached warmup wCtx so warmCanvas can be GC'd cleanly
        this.releaseCachedTextMetricsForCtx(wCtx);
      }
    }

    if (stage === 26 && this.stageCtx != null) {
      try {
        prewarmBossStageMetrics(this.stageCtx);
      } catch {
        // Degrade cleanly on restricted/detached live stage context.
      }
    }

    if (stage >= GPU_WARMUP_TOTAL_STAGES) {
      this.fontAtlasPrewarmed = true;
      this.pendingGpuWarmupStage = 0;
      this.gpuWarmupReleaseFrames = 2;
      this.gpuWarmupBlitCompleted = false;
      this.stageDirty = true;
    }
    return true;
  }

  private advanceDeferredGpuWarmup(): boolean {
    const rawStage = this.pendingGpuWarmupStage;
    if (!Number.isFinite(rawStage)) {
      return false;
    }
    const stage = Math.floor(rawStage);
    if (stage <= 0 || stage > GPU_WARMUP_TOTAL_STAGES) {
      this.pendingGpuWarmupStage = 0;
      if (this.pendingExploreSynergyHudMeasure) {
        this.stageDirty = true;
      }
      return false;
    }
    if (this.fontAtlasPrewarmed) {
      this.pendingGpuWarmupStage = 0;
      if (this.pendingExploreSynergyHudMeasure) {
        this.stageDirty = true;
      }
      return false;
    }
    const ok = this.runGpuWarmupStage(stage);
    if (!ok) {
      this.pendingGpuWarmupStage = 0;
      return false;
    }
    if (stage >= GPU_WARMUP_TOTAL_STAGES) {
      this.pendingGpuWarmupStage = 0;
      if (this.gpuWarmupReleaseFrames > 0) {
        // Ensure at least one redrawStage() executes to blit the 1x1 GPU texture upload
        // slices before gpuWarmupReleaseFrames expires and releases gpuWarmupCanvas.
        this.stageDirty = true;
      }
    } else {
      this.pendingGpuWarmupStage = stage + 1;
    }
    return true;
  }

  private flushPendingGpuWarmup(): void {
    const rawStage = this.pendingGpuWarmupStage;
    if (!Number.isFinite(rawStage)) {
      return;
    }
    let stage = Math.floor(rawStage);
    if (stage <= 0 || this.fontAtlasPrewarmed) {
      this.pendingGpuWarmupStage = 0;
      return;
    }
    while (stage <= GPU_WARMUP_TOTAL_STAGES && !this.fontAtlasPrewarmed) {
      const ok = this.runGpuWarmupStage(stage);
      if (!ok) {
        this.pendingGpuWarmupStage = 0;
        return;
      }
      stage += 1;
    }
    this.pendingGpuWarmupStage = 0;
    if (this.gpuWarmupReleaseFrames > 0) {
      this.stageDirty = true;
    }
  }

  private runAllGpuWarmupStagesSync(skipSurfaceStages = false): void {
    const minStage = skipSurfaceStages ? GPU_WARMUP_CANVAS_START_STAGE : 1;
    if (skipSurfaceStages && this.pendingCodexButtonPosResolve) {
      this.pendingCodexButtonPosResolve = false;
      try {
        this.resolveCodexButtonCanvasPos();
      } catch {
        // Ignore restricted layout probe failure during sync warmup fallback.
      }
    }
    const startStage =
      Number.isFinite(this.pendingGpuWarmupStage) &&
      this.pendingGpuWarmupStage > minStage &&
      this.pendingGpuWarmupStage <= GPU_WARMUP_TOTAL_STAGES &&
      this.gpuWarmupCanvas != null
        ? Math.floor(this.pendingGpuWarmupStage)
        : minStage;
    for (let stage = startStage; stage <= GPU_WARMUP_TOTAL_STAGES; stage += 1) {
      if (!this.runGpuWarmupStage(stage)) {
        this.pendingGpuWarmupStage = 0;
        return;
      }
    }
    this.pendingGpuWarmupStage = 0;
    if (this.gpuWarmupReleaseFrames > 0) {
      this.stageDirty = true;
    }
  }

  private releaseFloorTransitionCaches(nextFloor?: number): void {
    this.cancelCodexIdlePrewarm();
    this.codexModal?.releaseClosedCache?.();
    if (this.backFoeMiniLayoutCache instanceof Map) {
      this.backFoeMiniLayoutCache.clear();
    }
    this.backFoeMiniLayoutCtx = null;
    if (this.stageTextWidthCache instanceof Map) {
      this.stageTextWidthCache.clear();
    }
    this.stageTextWidthCount = 0;
    this.stageTextWidthCtx = null;
    this.haloTextAtlas?.clear();
    releaseTileFloorCache(
      typeof nextFloor === 'number' && Number.isInteger(nextFloor) && nextFloor > 0
        ? { preserveCanvasBacking: true, keepVignetteFloor: nextFloor }
        : { preserveCanvasBacking: true },
    );
    releaseCreatureTransientCaches();
  }

  /**
   * Pre-warms audio context/noise buffers, battle backdrop spotlight, floor creature
   * genomes/gradients, turn-order rail sprites, and Canvas2D CJK font glyphs during
   * floor initialization so first-sight roamers and battle entry stay strictly < 50ms.
   */
  private prewarmFloorAssets(incremental = false): void {
    this.cancelDeferredFloorPrewarm();
    // 0. Register all 5 floors' theme & minimap palette hexes into Tier-1 PALETTE_ALPHA_TABLES once
    // so 2F-5F wall/floor/minimap withAlpha() calls stay O(1) with zero Tier-2 LRU churn.
    ensureFloorThemeAlphaHexesRegistered();

    // 1. Pre-create AudioContext & deterministic white/pink noise buffers (suspended, zero autoplay)
    if (!this.isPreview && !this.audioDisposed && typeof this.audio?.prewarm === 'function') {
      this.audio.prewarm();
    }

    if (
      typeof document === 'undefined' ||
      document === null ||
      typeof document.createElement !== 'function'
    ) {
      return;
    }

    const sliceBootPrewarm = !incremental && this.shouldSliceBootPrewarm();

    // 2. Pre-allocate & bake battle spotlight overlay + battle backdrop backing store once.
    // During live browser boot, defer to Stage 1 of the post-paint idle warmup queue so create()
    // avoids synchronous 1280x720 offscreen surface allocation and radial gradient fills.
    let prewarmedBattleSurfacesEarly = false;
    if (!incremental && !sliceBootPrewarm) {
      this.ensureBattleSurfacePrewarm();
      prewarmedBattleSurfacesEarly = true;
    }

    // 3. Collect party + active battle + actual floor encounter combatants (incl. matched partners/slots, boss summons & elite trials)
    const partyMembersForPrewarm =
      this.runState != null && Array.isArray(this.runState.party?.members)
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
      this.runState != null
        ? `${this.runState.seed}:${this.runState.floor}:${partyMembersForPrewarm.map((m) => (typeof m?.speciesId === 'string' ? m.speciesId : '')).join(',')}${activeBattleTag}`
        : `preview:${this.previewScenario ?? 'none'}`;
    if (this.prewarmedFloorTag === floorTag) {
      if (
        (incremental || sliceBootPrewarm) &&
        !this.fontAtlasPrewarmed &&
        this.pendingGpuWarmupStage === 0
      ) {
        this.pendingGpuWarmupStage = 1;
      }
      return;
    }
    this.prewarmedFloorTag = floorTag;

    const specs = collectFloorPrewarmCreatureSpecs(
      this.runState ?? null,
      this.currentVm?.battle ?? null,
      CONTENT_PACK,
    );

    if (incremental) {
      // During live gameplay floor descents / restarts, time-slice creature gradient & rail-sprite
      // warming across subsequent update() frames (~2 specs/frame) instead of blocking the descent
      // keydown handler for 50+ ms in one LongTask.
      this.pendingFloorPrewarmSpecs = specs;
      this.pendingFloorPrewarmIndex = 0;
      this.pendingBossPhasePrewarmCount = 0;
      if (!this.fontAtlasPrewarmed && this.pendingGpuWarmupStage === 0) {
        this.pendingGpuWarmupStage = 1;
      }
      return;
    }

    // Warm species genomes + Canvas2D gradient caches across explore & battle sprite sizes
    // synchronously during create() so stageCtx never rebuilds gradients on first sight.
    try {
      prewarmCreatureRenderer(specs, [42, 64, 84, 128], this.stageCtx ?? undefined);
      this.recordPrewarmedStageCreatureKeys(specs);
    } catch {
      // Ignore creature prewarm failures in degraded canvas environments
    }

    if (sliceBootPrewarm) {
      // Defer 28x28 turn-order rail sprites and 640x360 GPU/CJK/VFX warmup across post-paint
      // idle update() ticks (and flush urgently on early battle entry) so cold boot stays < 50ms.
      this.pendingFloorPrewarmSpecs = specs;
      this.pendingFloorPrewarmIndex = 0;
      this.pendingBossPhasePrewarmCount = 0;
      if (!this.fontAtlasPrewarmed && this.pendingGpuWarmupStage === 0) {
        this.pendingGpuWarmupStage = 1;
      }
      return;
    }

    this.pendingFloorPrewarmSpecs = [];
    this.pendingFloorPrewarmIndex = 0;
    this.pendingBossPhasePrewarmCount = 0;

    // Pre-populate turn-order rail sprite badges (28x28) so battle entry allocates 0 canvases
    for (const spec of specs) {
      this.prewarmSingleRailSprite(spec);
    }

    // 4. Pre-warm GPU-accelerated Canvas2D/Skia shader pipelines & CJK font glyph atlas once per scene.
    // Chrome OOP-R promotes canvases >= 256x256 (65,536px) to GPU; blitting 1x1 pixel of this
    // 640x360 warmup surface onto the visible stage canvas on Frame 0 forces CrGpuMain to compile
    // all roamer, plinth, status-plate hatch/clip, reticle, rail & VFX shaders at boot instead of
    // stalling 100-450ms when the first roamer enters sight or the first battle starts.
    if (!this.fontAtlasPrewarmed) {
      this.runAllGpuWarmupStagesSync(prewarmedBattleSurfacesEarly);
    }
  }

  public dispose(): void {
    this.teardownResources(true);
  }

  public override update(_time: number, delta: number): void {
    const rawDtSec = Number.isFinite(delta) ? delta / 1000 : 0;
    const dtSec = clamp(rawDtSec, 0, MAX_DELTA_SEC);
    if (dtSec <= 0) {
      if (this.stageDirty && this.sceneCreated && !this.cleanedUp) {
        this.inUpdateTick = true;
        try {
          this.stageDirty = false;
          this.frameAccumSec = 0;
          this.redrawStage();
        } finally {
          this.inUpdateTick = false;
        }
      }
      return;
    }

    this.inUpdateTick = true;
    try {
      this.runUpdateTick(dtSec);
    } finally {
      this.inUpdateTick = false;
    }
  }

  private runUpdateTick(dtSec: number): void {
    // Phase 1 Pure Read: refresh invalidated codex button canvas anchor BEFORE any DOM/HUD writes
    // in this frame so resize + hud.ts applyMinimapResize() never triggers Write->Read FSL.
    if (
      this.pendingResizeCodexButtonPosResolve === true &&
      this.cachedCodexButtonPos == null &&
      this.sceneCreated &&
      !this.cleanedUp
    ) {
      this.pendingResizeCodexButtonPosResolve = false;
      this.pendingCodexButtonPosResolve = false;
      this.resolveCodexButtonCanvasPos(false);
    }

    this.elapsedSec += dtSec;
    if (this.stageSwitchLockRemainingSec > 0) {
      const nextStageSwitchLockSec = this.stageSwitchLockRemainingSec - dtSec;
      this.stageSwitchLockRemainingSec =
        nextStageSwitchLockSec <= 1e-6 ? 0 : nextStageSwitchLockSec;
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
      this.battleOutroElapsedSec = advanceBattleOutroElapsedSec(
        this.battleOutroElapsedSec,
        dtSec,
      );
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
        this.playerGlideChained = false;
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
    const battleEntranceLocked =
      typeof this.isBattleEntranceInputLocked === 'function'
        ? this.isBattleEntranceInputLocked()
        : false;
    const battleOutroActive =
      typeof this.hasActiveBattleOutro === 'function'
        ? this.hasActiveBattleOutro()
        : hasActiveBattleOutroState(this.battleOutroRemainingSec, this.battleOutroView != null);
    if (
      hasHeldMoveDirs &&
      !this.isPreview &&
      this.runState?.phase === 'explore' &&
      !battleEntranceLocked &&
      !battleOutroActive &&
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
        battleEntranceLocked ||
        battleOutroActive ||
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
              state.trapMode === true,
            )
          ) {
            this.clearExploreAutoWalkPath();
          } else {
            if (isFinalStep) {
              this.clearExploreAutoWalkPath(false);
              this.stageDirty = true;
            } else {
              this.exploreAutoWalkHead = stepIdx + 1;
              this.exploreAutoWalkExpectedX = nextX;
              this.exploreAutoWalkExpectedY = nextY;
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
    const activeBattleForTrail = this.currentVm?.battle ?? this.battleOutroView ?? null;
    if (calmStimulus) {
      if (
        this.hasActiveFoeTrail ||
        this.foeTrailHpByUid.size > 0 ||
        this.foeTrailToneByUid.size > 0 ||
        (this.foeTrailHoldRemainingSecByUid?.size ?? 0) > 0
      ) {
        this.foeTrailHpByUid.clear();
        this.foeTrailToneByUid.clear();
        this.foeTrailHoldRemainingSecByUid?.clear();
        this.hasActiveFoeTrail = false;
        this.stageDirty = true;
      }
    } else if (
      this.hasActiveFoeTrail &&
      activeBattleForTrail != null &&
      this.foeTrailHpByUid.size > 0
    ) {
      const trailFoes = Array.isArray(activeBattleForTrail.foes) ? activeBattleForTrail.foes : null;
      if (trailFoes === null) {
        this.foeTrailHpByUid.clear();
        this.foeTrailToneByUid.clear();
        this.foeTrailHoldRemainingSecByUid?.clear();
        this.hasActiveFoeTrail = false;
      } else {
        for (let i = 0; i < trailFoes.length; i += 1) {
          const foe = trailFoes[i];
          if (foe == null || typeof foe.instanceId !== 'string') {
            continue;
          }
          const curTrail = this.foeTrailHpByUid.get(foe.instanceId);
          const targetHp = safeInt(foe.hp, 0);
          if (curTrail === undefined) {
            this.foeTrailHpByUid.set(foe.instanceId, targetHp);
            this.foeTrailHoldRemainingSecByUid?.delete(foe.instanceId);
            continue;
          }
          if (targetHp >= curTrail) {
            this.foeTrailHoldRemainingSecByUid?.delete(foe.instanceId);
            if (targetHp !== curTrail) {
              this.foeTrailHpByUid.set(foe.instanceId, targetHp);
              this.stageDirty = true;
            }
            continue;
          }
          let easeDtSec = dtSec;
          const rawHoldSec = this.foeTrailHoldRemainingSecByUid?.get(foe.instanceId) ?? 0;
          const curHoldSec = Number.isFinite(rawHoldSec) && rawHoldSec > 0 ? rawHoldSec : 0;
          if (curHoldSec > 0) {
            const nextHoldSec = curHoldSec - dtSec;
            if (nextHoldSec > 0) {
              this.foeTrailHoldRemainingSecByUid?.set(foe.instanceId, nextHoldSec);
              hasActiveTrailEase = true;
              continue;
            }
            this.foeTrailHoldRemainingSecByUid?.delete(foe.instanceId);
            easeDtSec = -nextHoldSec;
          } else if (rawHoldSec !== 0) {
            this.foeTrailHoldRemainingSecByUid?.delete(foe.instanceId);
          }
          const nextTrail =
            easeDtSec > 0
              ? stepTrailingBarValue(curTrail, targetHp, easeDtSec, calmStimulus)
              : curTrail;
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
          for (let i = 0; i < trailFoes.length; i += 1) {
            const foe = trailFoes[i];
            if (foe != null && foe.instanceId === uid) {
              aliveInBattle = true;
              break;
            }
          }
          if (!aliveInBattle) {
            this.foeTrailHpByUid.delete(uid);
            this.foeTrailToneByUid.delete(uid);
            this.foeTrailHoldRemainingSecByUid?.delete(uid);
          }
        }
        if (!hasActiveTrailEase) {
          this.hasActiveFoeTrail = false;
        }
      }
    }

    const prevEntranceSnap = this.battleEntrance.getSnapshot();
    const prevEntranceScene = prevEntranceSnap.renderScene;
    const prevEntrancePhase = prevEntranceSnap.phase;
    const entranceUpdated = this.battleEntrance.update(dtSec);
    let splitBattleEntranceHudRevealRedraw = false;
    const hadPendingEntranceHudReveal = this.pendingBattleEntranceHudReveal === true;
    const hadPendingEntranceFeedbackFlush = this.pendingBattleEntranceFeedbackFlush === true;
    if (entranceUpdated || hadPendingEntranceHudReveal || hadPendingEntranceFeedbackFlush) {
      const nextEntranceSnap = this.battleEntrance.getSnapshot();
      const liveRaf = this.isLiveRafLoopRunning();
      const inBattleVm = this.currentVm?.phase === 'battle';
      if (!inBattleVm && (hadPendingEntranceHudReveal || hadPendingEntranceFeedbackFlush)) {
        this.pendingBattleEntranceHudReveal = false;
        this.pendingBattleEntranceFeedbackFlush = false;
      }
      const flushingDeferredHudReveal = hadPendingEntranceHudReveal && inBattleVm;
      if (hadPendingEntranceHudReveal) {
        this.pendingBattleEntranceHudReveal = false;
      }
      let needsFullHudSync = false;
      if (
        (prevEntranceScene === 'explore' && nextEntranceSnap.renderScene === 'battle') ||
        (entranceUpdated && !nextEntranceSnap.active)
      ) {
        this.battleEntranceExploreVm = null;
        this.battleEntranceExploreDungeonView = null;
        this.battleEntranceExploreSprites = [];
        needsFullHudSync = true;
      }
      const lastSyncedAlpha =
        typeof this.lastSyncedBattleHudAlpha === 'number' &&
        Number.isFinite(this.lastSyncedBattleHudAlpha)
          ? this.lastSyncedBattleHudAlpha
          : 1;
      let needsAlphaOnlySync = false;
      let nextAlpha = lastSyncedAlpha;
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
          (Math.abs(nextAlpha - lastSyncedAlpha) >= 0.01 ||
            (nextAlpha > 0.01 && lastSyncedAlpha <= 0.01) ||
            (nextAlpha >= 0.99 && lastSyncedAlpha < 0.99) ||
            (nextAlpha >= 1 && lastSyncedAlpha < 1))
        ) {
          needsAlphaOnlySync = true;
        }
      }
      const battleHudWasHidden = lastSyncedAlpha <= 0.01 || prevEntranceScene === 'explore';
      const shouldDeferBattleHudReveal =
        liveRaf &&
        inBattleVm &&
        !flushingDeferredHudReveal &&
        nextEntranceSnap.active &&
        nextEntranceSnap.renderScene === 'battle' &&
        nextAlpha > 0.01 &&
        battleHudWasHidden;
      const shouldFlushBattleStartFeedback =
        (hadPendingEntranceFeedbackFlush && inBattleVm) ||
        (entranceUpdated &&
          prevEntrancePhase !== 'arrive' &&
          (nextEntranceSnap.phase === 'arrive' || !nextEntranceSnap.active));

      if (shouldDeferBattleHudReveal) {
        // Cold Battle Entrance Frame N: run the cold arrive battle stage draw ALONE while
        // keeping .nc-binding-bar hidden (0ms Battle HUD Style+Layout+Paint) and deferring
        // first-ever HUD reveal + battle-start feedback flush + synergy bounds read to Frame N+1/N+2.
        if (typeof this.battleSynergyHudBoundsRafId === 'number') {
          if (typeof this.cancelBattleRelicSynergyHudBoundsRefresh === 'function') {
            this.cancelBattleRelicSynergyHudBoundsRefresh();
          } else {
            this.battleSynergyHudBoundsRafId = null;
          }
          this.battleSynergyHudBoundsDirty = true;
        }
        this.pendingBattleEntranceHudReveal = true;
        if (shouldFlushBattleStartFeedback) {
          this.pendingBattleEntranceFeedbackFlush = true;
        }
        if (needsFullHudSync) {
          this.syncHudPresentation(0);
        }
      } else {
        if (needsFullHudSync) {
          this.syncHudPresentation();
        } else if (needsAlphaOnlySync) {
          this.lastSyncedBattleHudAlpha = nextAlpha;
          if (typeof this.hud?.setBattleHudAlpha === 'function') {
            this.hud.setBattleHudAlpha(nextAlpha);
          } else {
            this.syncHudPresentation();
          }
          if (
            flushingDeferredHudReveal &&
            this.currentVm != null &&
            typeof this.markSynergyHudBoundsDirtyIfLayoutChanged === 'function'
          ) {
            this.markSynergyHudBoundsDirtyIfLayoutChanged(this.currentVm, nextAlpha, false);
          }
        }
        if (
          flushingDeferredHudReveal &&
          liveRaf &&
          nextAlpha > 0.01 &&
          (needsFullHudSync || needsAlphaOnlySync)
        ) {
          // Cold Battle Entrance Frame N+1: first-ever Battle HUD reveal runs ALONE
          // (skipping redrawStage() on this tick, leaving stageDirty=true for Frame N+2).
          splitBattleEntranceHudRevealRedraw = true;
        }
        if (shouldFlushBattleStartFeedback) {
          this.pendingBattleEntranceFeedbackFlush = false;
          this.flushPendingBattleStartFeedback();
        } else if (hadPendingEntranceFeedbackFlush) {
          this.pendingBattleEntranceFeedbackFlush = false;
        }
        if (
          flushingDeferredHudReveal &&
          liveRaf &&
          this.battleSynergyHudBoundsDirty === true &&
          typeof this.battleSynergyHudBoundsRafId !== 'number' &&
          typeof this.scheduleBattleRelicSynergyHudBoundsRefresh === 'function'
        ) {
          this.scheduleBattleRelicSynergyHudBoundsRefresh();
        }
      }
      if (entranceUpdated && !nextEntranceSnap.active) {
        this.stageDirty = true;
        if (typeof this.rearmDeferredMetaSaveIfNeeded === 'function') {
          this.rearmDeferredMetaSaveIfNeeded();
        }
      }
    }
    if (entranceUpdated || Boolean(this.lastHudBattleEntranceSkipHintVisible)) {
      this.syncBattleEntranceSkipHint();
    }

    let splitDeferredBattleExitRedraw = false;
    if (
      this.battleTurnCadenceRemainingSec > 0 ||
      this.battleTurnCadenceArmedSec > 0 ||
      this.deferredBattleTurnAction != null ||
      this.lastDispatchedBattleTurnAction != null ||
      this.lastDispatchedBattleActorUid != null ||
      this.lastDispatchedPactAttemptConsumed === true ||
      this.lastHudBattleCadenceLocked === true
    ) {
      this.syncBattleTurnCadenceStateValidity();
      if (
        this.isPreview ||
        this.runState == null ||
        this.runState.phase !== 'battle' ||
        this.runState.battle == null ||
        this.isAnyModalOrPendingChoiceOpen()
      ) {
        this.clearDeferredBattleTurnAction(true);
      } else {
        if (this.battleTurnCadenceRemainingSec > 0) {
          const nextRemainingSec = this.battleTurnCadenceRemainingSec - dtSec;
          this.battleTurnCadenceRemainingSec = nextRemainingSec <= 1e-6 ? 0 : nextRemainingSec;
        }
        if (this.battleTurnCadenceRemainingSec <= 0) {
          this.battleTurnCadenceArmedSec = 0;
          this.lastDispatchedBattleTurnAction = null;
          this.lastDispatchedBattleActorUid = null;
          this.lastDispatchedPactAttemptConsumed = false;
          if (
            this.deferredBattleTurnAction != null &&
            !this.isBattleEntranceInputLocked()
          ) {
            const prevPhase = this.runState.phase;
            const queuedExitMoveDir = this.pendingPostBattleExitMoveDir;
            this.pendingPostBattleExitMoveDir = null;
            this.flushDeferredBattleTurnAction();
            const postFlushState: RunState | null = this.runState;
            const nextPhase = postFlushState?.phase;
            const hasPendingReward =
              typeof this.hasPendingRewardOffer === 'function'
                ? this.hasPendingRewardOffer()
                : postFlushState?.pendingShrineOffer != null ||
                  (postFlushState?.battleRewardMode === true &&
                    postFlushState.pendingBattleReward != null);
            const openedRewardModal =
              hasPendingReward ||
              (typeof this.shrineOfferModal?.isOpen === 'function' &&
                this.shrineOfferModal.isOpen() === true);
            const hasBossPhaseTransition =
              prevPhase === 'battle' &&
              nextPhase === 'battle' &&
              this.isLiveRafLoopRunning() &&
              this.hasDeferredBossPhaseTransitionEvent(postFlushState);
            if (
              (prevPhase === 'battle' && nextPhase !== 'battle') ||
              openedRewardModal ||
              hasBossPhaseTransition
            ) {
              splitDeferredBattleExitRedraw = true;
            }
            this.dispatchQueuedPostBattleExitMove(queuedExitMoveDir);
          } else if (this.deferredBattleTurnAction == null) {
            this.battleTurnCadenceStateKey = null;
          }
          this.syncBattleCadenceVisual();
        } else {
          this.syncBattleCadenceVisual();
        }
      }
    }

    this.battleEntranceSameFrameSkipMode = 'none';
    if (this.bufferedBattleEntranceAction != null) {
      if (
        this.isPreview ||
        this.runState == null ||
        this.runState.phase !== 'battle' ||
        this.runState.battle == null ||
        this.isAnyModalOrPendingChoiceOpen()
      ) {
        this.clearBufferedBattleEntranceAction();
      } else if (!this.isBattleEntranceInputLocked()) {
        const queuedExitMoveDir = this.pendingPostBattleExitMoveDir;
        this.pendingPostBattleExitMoveDir = null;
        this.flushBufferedBattleEntranceAction();
        this.dispatchQueuedPostBattleExitMove(queuedExitMoveDir);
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
        if (entry.audioRemainingSec !== undefined) {
          entry.audioRemainingSec = Math.max(0, entry.audioRemainingSec - dtSec);
        }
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
    if (Array.isArray(this.pendingDelayedBossAudio) && this.pendingDelayedBossAudio.length > 0) {
      let writeIdx = 0;
      const pendingAudioCount = this.pendingDelayedBossAudio.length;
      for (let i = 0; i < pendingAudioCount; i += 1) {
        const entry = this.pendingDelayedBossAudio[i]!;
        entry.remainingSec -= dtSec;
        if (entry.remainingSec > 1e-6) {
          this.pendingDelayedBossAudio[writeIdx] = entry;
          writeIdx += 1;
        }
      }
      this.pendingDelayedBossAudio.length = writeIdx;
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
    const vmPhase = this.currentVm?.phase;
    const isStaticPhase = vmPhase === 'victory' || vmPhase === 'gameover';
    const settlementOpen =
      isStaticPhase ||
      this.settlementOverlay?.isOpen() === true ||
      this.isBaseCampBlocking();
    this.frameAccumSec += dtSec;

    if (Number.isFinite(this.synergyOverflowWatchFrames) && this.synergyOverflowWatchFrames > 0) {
      this.synergyOverflowWatchFrames -= 1;
      if (this.hasSynergyDomClassDrifted()) {
        this.battleSynergyHudBoundsDirty = true;
        if (this.currentVm?.phase !== 'battle') {
          this.pendingExploreSynergyHudMeasure = true;
        }
        this.stageDirty = true;
        this.synergyOverflowWatchFrames = 0;
      }
    }

    const splitTerminalSettlementRedraw = this.pendingTerminalSettlementRedrawSplit;
    this.pendingTerminalSettlementRedrawSplit = false;
    const splitStageRedraw =
      splitDeferredBattleExitRedraw ||
      splitBattleEntranceHudRevealRedraw ||
      splitTerminalSettlementRedraw;
    if (splitStageRedraw) {
      this.stageDirty = true;
    }
    const wasStageDirty = this.stageDirty;
    const redrawArgs = this.scratchIdleRedrawArgs;
    redrawArgs.stageDirty = wasStageDirty;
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

    let didRedraw = false;
    if (!splitStageRedraw && shouldIdleRedrawStage(this.scratchIdleRedrawArgs)) {
      this.frameAccumSec = 0;
      this.stageDirty = false;
      this.redrawStage();
      didRedraw = true;
    }
    if (this.pendingBattleBackdropPrebake) {
      if (this.currentVm?.phase !== 'battle' || this.battleBackdropCanvas === null) {
        this.pendingBattleBackdropPrebake = false;
      } else {
        const curEntSnap =
          typeof this.battleEntrance?.getSnapshot === 'function'
            ? this.battleEntrance.getSnapshot()
            : null;
        const stillInExploreEntrance =
          curEntSnap != null && curEntSnap.active && curEntSnap.renderScene === 'explore';
        if (!stillInExploreEntrance || !wasStageDirty) {
          this.pendingBattleBackdropPrebake = false;
          this.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
        }
      }
    }
    if (this.gpuWarmupReleaseFrames > 0) {
      if (this.gpuWarmupBlitCompleted || !this.canBlitToStage()) {
        // Only count down & release gpuWarmupCanvas after at least one real 1x1 GPU upload blit
        // has executed onto stageCtx (or immediately in headless null-stageCtx environments where
        // drawStageFrame() cannot run). Works identically under reducedMotion = true.
        this.gpuWarmupReleaseFrames -= 1;
        if (this.gpuWarmupReleaseFrames <= 0) {
          this.releaseGpuWarmupCanvas();
        }
      } else {
        // Never allow an unblitted warmup canvas to decrement or stall if stageDirty was cleared.
        this.stageDirty = true;
      }
    }
    this.stepDeferredBootWarmup(didRedraw, wasStageDirty, hasActiveVfx, entranceUpdated);
  }

  private armDeferredWarmupPauseFrames(frames: number): void {
    const safeTarget = Number.isFinite(frames) ? Math.max(0, Math.floor(frames)) : 0;
    const prev =
      typeof this.deferredWarmupPauseFrames === 'number' &&
      Number.isFinite(this.deferredWarmupPauseFrames)
        ? Math.max(0, Math.floor(this.deferredWarmupPauseFrames))
        : 0;
    this.deferredWarmupPauseFrames = Math.max(prev, safeTarget);
  }

  private shouldPauseDeferredWarmup(
    wasStageDirty: boolean,
    hasActiveVfx: boolean,
    entranceUpdated: boolean,
  ): boolean {
    const battleEntranceActive = this.battleEntrance?.isActive?.() === true;
    const inBattleTransition =
      battleEntranceActive ||
      entranceUpdated ||
      (this.runState?.phase === 'battle' &&
        (this.pendingBattleBackdropPrebake === true ||
          this.battleOutroRemainingSec > 0 ||
          this.battleTurnCadenceRemainingSec > 0));
    const rawPauseFrames = this.deferredWarmupPauseFrames;
    const pauseFrames =
      typeof rawPauseFrames === 'number' && Number.isFinite(rawPauseFrames) && rawPauseFrames > 0
        ? Math.floor(rawPauseFrames)
        : 0;

    if (this.baseCampOpen === true || inBattleTransition || hasActiveVfx) {
      this.deferredWarmupPauseFrames = pauseFrames;
      return true;
    }

    if (pauseFrames > 0) {
      this.deferredWarmupPauseFrames = pauseFrames - 1;
      return true;
    }
    this.deferredWarmupPauseFrames = 0;

    return wasStageDirty;
  }

  private stepDeferredBootWarmup(
    didRedraw: boolean,
    wasStageDirty: boolean,
    hasActiveVfx: boolean,
    entranceUpdated: boolean,
  ): void {
    const pendingGpuStage = Number.isFinite(this.pendingGpuWarmupStage)
      ? Math.floor(this.pendingGpuWarmupStage)
      : 0;
    const pendingSpecs = this.pendingFloorPrewarmSpecs;
    const pendingIdx = Number.isFinite(this.pendingFloorPrewarmIndex)
      ? Math.max(0, Math.floor(this.pendingFloorPrewarmIndex))
      : 0;
    const hasPendingRailSpecs = Array.isArray(pendingSpecs) && pendingIdx < pendingSpecs.length;
    const pendingBossSpecs = Number.isFinite(this.pendingBossPhasePrewarmCount)
      ? Math.max(0, Math.floor(this.pendingBossPhasePrewarmCount))
      : 0;
    const hasPendingBossPhaseSpecs =
      hasPendingRailSpecs &&
      pendingBossSpecs > 0 &&
      this.runState?.phase === 'battle' &&
      this.runState?.battle?.isBoss === true;
    const hasPendingWarmup = pendingGpuStage > 0 || hasPendingRailSpecs;

    if (!hasPendingWarmup) {
      this.deferredWarmupStarveTicks = 0;
      this.pendingBossPhasePrewarmCount = 0;
      const rawPauseFrames = this.deferredWarmupPauseFrames;
      if (typeof rawPauseFrames === 'number' && Number.isFinite(rawPauseFrames) && rawPauseFrames > 0) {
        this.deferredWarmupPauseFrames = Math.max(0, Math.floor(rawPauseFrames) - 1);
      } else {
        this.deferredWarmupPauseFrames = 0;
      }
      return;
    }

    const rawPrevPause = this.deferredWarmupPauseFrames;
    const prevPauseFrames =
      typeof rawPrevPause === 'number' && Number.isFinite(rawPrevPause) && rawPrevPause > 0
        ? Math.floor(rawPrevPause)
        : 0;

    if (this.shouldPauseDeferredWarmup(wasStageDirty, hasActiveVfx, entranceUpdated)) {
      this.deferredWarmupStarveTicks = 0;
      // Anti-starvation: active boss battles stay in entrance/cadence/VFX continuously across
      // Turns 1-2. Once entry pause frames & backdrop prebake settle (and Base Camp is closed),
      // budget strictly 1 upcoming Boss Phase 2/3 spec per tick so shifted elements & summons are
      // always warm before Turn 2-3 transitions without causing a cold Turn-3 sync burst.
      if (
        hasPendingBossPhaseSpecs &&
        this.baseCampOpen !== true &&
        this.pendingBattleBackdropPrebake !== true &&
        this.battleOutroRemainingSec <= 0
      ) {
        if (prevPauseFrames > 0) {
          if (this.deferredWarmupPauseFrames === prevPauseFrames) {
            this.deferredWarmupPauseFrames = prevPauseFrames - 1;
          }
        } else if (!wasStageDirty) {
          this.drainPendingFloorPrewarm(1);
        }
      }
      return;
    }

    if (!didRedraw) {
      this.deferredWarmupStarveTicks = 0;
      if (hasPendingBossPhaseSpecs) {
        this.drainPendingFloorPrewarm(1);
      } else if (pendingGpuStage > 0) {
        this.advanceDeferredGpuWarmup();
      } else {
        this.drainPendingFloorPrewarm(2);
      }
    } else {
      const prevStarve = Number.isFinite(this.deferredWarmupStarveTicks)
        ? Math.max(0, Math.floor(this.deferredWarmupStarveTicks))
        : 0;
      const nextStarve = prevStarve + 1;
      if (nextStarve >= 2) {
        this.deferredWarmupStarveTicks = 0;
        if (hasPendingBossPhaseSpecs) {
          this.drainPendingFloorPrewarm(1);
        } else if (pendingGpuStage > 0) {
          this.advanceDeferredGpuWarmup();
        } else {
          this.drainPendingFloorPrewarm(1);
        }
      } else {
        this.deferredWarmupStarveTicks = nextStarve;
      }
    }
  }

  private resolveUiContainer(): HTMLElement | null {
    if (this.uiContainerOption !== undefined) {
      return this.uiContainerOption;
    }
    if (typeof document === 'undefined') {
      return null;
    }
    const hasHtmlEl = typeof HTMLElement === 'function';
    const parent = this.game?.canvas?.parentElement;
    if (hasHtmlEl && parent instanceof HTMLElement) {
      return parent;
    }
    const app = typeof document.getElementById === 'function' ? document.getElementById('app') : null;
    return hasHtmlEl && app instanceof HTMLElement ? app : (document.body ?? null);
  }

  private resolveRendererClearsBeforeRender(): boolean {
    const game: Phaser.Game | null | undefined = this.game;
    const renderer: DirectCanvasRendererLike | null | undefined = game?.renderer;
    const rawConfig: unknown = renderer?.config;
    if (
      typeof rawConfig === 'object' &&
      rawConfig !== null &&
      'clearBeforeRender' in rawConfig &&
      rawConfig.clearBeforeRender === false
    ) {
      return false;
    }
    return true;
  }

  private resolveDirectGameCanvasBinding(): {
    readonly canvas: DirectCanvasEventTargetLike;
    readonly ctx: CanvasRenderingContext2D;
  } | null {
    const canvasRenderType: unknown = Phaser.CANVAS;
    if (typeof canvasRenderType !== 'number') {
      return null;
    }

    const game: Phaser.Game | null | undefined = this.game;
    const renderer: DirectCanvasRendererLike | null | undefined = game?.renderer;
    if (renderer == null || renderer.type !== canvasRenderType) {
      return null;
    }

    if (this.resolveRendererClearsBeforeRender()) {
      return null;
    }

    const cameras: Phaser.Cameras.Scene2D.CameraManager | null | undefined = this.cameras;
    if (cameras?.main?.transparent === false) {
      return null;
    }

    const canvas: DirectCanvasEventTargetLike | null | undefined =
      renderer.gameCanvas ?? game?.canvas;
    if (
      canvas == null ||
      canvas.width !== VIEWPORT.width ||
      canvas.height !== VIEWPORT.height
    ) {
      return null;
    }

    const candidateCtx: unknown = renderer.gameContext ?? game?.context;
    if (!isCanvas2DContextLike(candidateCtx)) {
      return null;
    }

    return { canvas, ctx: candidateCtx };
  }

  private resolveSelectedTargetIndex(battle: BattleView | null): number {
    if (battle == null || !Array.isArray(battle.foes) || battle.foes.length === 0) {
      this.selectedTargetIndex = 0;
      this.hasManualTargetSelection = false;
      this.battleTargetLockWhisper = null;
      return 0;
    }
    let livingFoeCount = 0;
    for (let i = 0; i < battle.foes.length; i += 1) {
      const f = battle.foes[i];
      if (isBattleUnitObject(f) && Number.isFinite(f.hp) && f.hp > 0) {
        livingFoeCount += 1;
      }
    }
    if (livingFoeCount < 2) {
      this.hasManualTargetSelection = false;
      this.battleTargetLockWhisper = null;
    }
    const current = battle.foes[this.selectedTargetIndex];
    if (isBattleUnitObject(current) && Number.isFinite(current.hp) && current.hp > 0) {
      return this.selectedTargetIndex;
    }
    const livingFrontIdx = battle.foes.findIndex(
      (f) => isBattleUnitObject(f) && Number.isFinite(f.hp) && f.hp > 0 && f.row === 'front',
    );
    const firstLivingIdx = battle.foes.findIndex(
      (f) => isBattleUnitObject(f) && Number.isFinite(f.hp) && f.hp > 0,
    );
    const nextIdx = livingFrontIdx >= 0 ? livingFrontIdx : firstLivingIdx >= 0 ? firstLivingIdx : 0;
    this.selectedTargetIndex = nextIdx;
    this.hasManualTargetSelection = false;
    this.battleTargetLockWhisper = null;
    return nextIdx;
  }

  private hasAutoBackRowSnipeDivergence(
    enemies: ReadonlyArray<
      (BackSnipeUnitCastCheckLike & { readonly row?: 'front' | 'back' }) | null | undefined
    >,
    selectedIndex: number,
  ): boolean {
    if (this.hasManualTargetSelection) {
      return false;
    }
    const currentTarget = enemies[selectedIndex];
    if (
      currentTarget == null ||
      typeof currentTarget.hp !== 'number' ||
      !Number.isFinite(currentTarget.hp) ||
      currentTarget.hp <= 0 ||
      currentTarget.row !== 'front'
    ) {
      return false;
    }
    let firstLivingBackEnemy: BackSnipeUnitCastCheckLike | null = null;
    for (let i = 0; i < enemies.length; i += 1) {
      if (i === selectedIndex) {
        continue;
      }
      const foe = enemies[i];
      if (
        foe != null &&
        typeof foe.hp === 'number' &&
        Number.isFinite(foe.hp) &&
        foe.hp > 0 &&
        foe.row === 'back'
      ) {
        firstLivingBackEnemy = foe;
        break;
      }
    }
    if (firstLivingBackEnemy === null) {
      return false;
    }
    const members = this.runState?.party?.members;
    const activeIdx = this.runState?.party?.activeIndex;
    if (
      !Array.isArray(members) ||
      typeof activeIdx !== 'number' ||
      !Number.isInteger(activeIdx) ||
      activeIdx < 0 ||
      activeIdx >= members.length
    ) {
      return false;
    }
    const activeMember = members[activeIdx];
    if (
      activeMember == null ||
      typeof activeMember.hp !== 'number' ||
      !Number.isFinite(activeMember.hp) ||
      activeMember.hp <= 0 ||
      !Array.isArray(activeMember.skillIds)
    ) {
      return false;
    }
    const skillCooldowns = this.runState?.battle?.skillCooldowns;
    let activeSlotIdx = 0;
    for (let i = 0; i < activeMember.skillIds.length; i += 1) {
      const skillId = activeMember.skillIds[i];
      if (typeof skillId !== 'string' || skillId.trim().length === 0) {
        continue;
      }
      const def = SKILL_DEF_BY_ID.get(skillId);
      if (def !== undefined && def.trigger !== 'active') {
        continue;
      }
      if (activeSlotIdx >= MAX_PLAYER_ACTIVE_SKILL_SLOTS) {
        break;
      }
      activeSlotIdx += 1;
      if (
        def !== undefined &&
        ACTIVE_BACK_SNIPE_SKILL_IDS.has(skillId) &&
        isActiveBackSnipeSkillCastableNow(activeMember, def, skillCooldowns, firstLivingBackEnemy)
      ) {
        return true;
      }
    }
    return false;
  }

  private cycleBattleTarget(preserveSameFrameGuard = false): void {
    if (preserveSameFrameGuard) {
      this.bufferedBattleEntranceAction = null;
    } else {
      this.clearBufferedBattleEntranceAction();
    }
    if (this.isPreview || this.runState?.phase !== 'battle' || this.runState.battle === null) {
      return;
    }
    this.dismissActiveBattleEntranceOnAction();
    const enemies = this.runState.battle.enemies;
    if (!Array.isArray(enemies)) {
      this.hasManualTargetSelection = false;
      this.selectedTargetIndex = 0;
      this.battleTargetLockWhisper = null;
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
      this.battleTargetLockWhisper = null;
      return;
    }
    const curPos = livingIndices.indexOf(this.selectedTargetIndex);
    if (
      !this.hasManualTargetSelection &&
      curPos >= 0 &&
      this.hasAutoBackRowSnipeDivergence(enemies, this.selectedTargetIndex)
    ) {
      // [R105-Play-1] / [R110-Play-2]: When an unlocked front-row foe is implicitly highlighted while
      // an active castable [J]/[K]/[L] `rowTarget === 'back'` skill would auto-snipe a living back-row
      // enemy, first [Tab] locks the highlighted front-row foe in 1 keypress with concise feedback.
      const lockWhisper =
        this.runState.battle.isBoss === true
          ? '已锁定前排目标（再按 [Tab] 切换护卫）'
          : '已锁定前排目标（再按 [Tab] 切换后排）';
      this.selectBattleTarget(this.selectedTargetIndex, lockWhisper);
      return;
    }
    const nextPos = curPos >= 0 ? (curPos + 1) % livingIndices.length : 0;
    const nextTargetIdx = livingIndices[nextPos];
    if (nextTargetIdx === undefined) {
      return;
    }
    this.selectBattleTarget(nextTargetIdx);
  }

  private selectBattleTarget(targetIndex: number, targetLockWhisper: string | null = null): void {
    if (this.isPreview || this.runState?.phase !== 'battle' || this.runState.battle === null) {
      return;
    }
    this.dismissActiveBattleEntranceOnAction();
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
    const wasBackSnipeRetarget = (() => {
      if (
        this.hasManualTargetSelection ||
        this.lastDispatchedBattleTurnAction?.kind !== 'skill' ||
        !this.hasAutoBackRowSnipeDivergence(enemies, targetIndex)
      ) {
        return false;
      }
      const members = this.runState?.party?.members;
      const activeIdx = this.runState?.party?.activeIndex;
      if (
        !Array.isArray(members) ||
        typeof activeIdx !== 'number' ||
        !Number.isInteger(activeIdx) ||
        activeIdx < 0 ||
        activeIdx >= members.length
      ) {
        return false;
      }
      const activeMember = members[activeIdx];
      const skillIndex = this.lastDispatchedBattleTurnAction.skillIndex;
      const dispatchedSkillId =
        Array.isArray(activeMember?.skillIds) &&
        Number.isInteger(skillIndex) &&
        skillIndex >= 0 &&
        skillIndex < activeMember.skillIds.length
          ? activeMember.skillIds[skillIndex]
          : undefined;
      return (
        typeof dispatchedSkillId === 'string' &&
        ACTIVE_BACK_SNIPE_SKILL_IDS.has(dispatchedSkillId)
      );
    })();
    const targetChanged = this.selectedTargetIndex !== targetIndex || wasBackSnipeRetarget;
    this.selectedTargetIndex = targetIndex;
    this.hasManualTargetSelection = true;
    this.battleTargetLockWhisper = targetLockWhisper;
    if (targetChanged) {
      this.lastDispatchedBattleTurnAction = null;
      this.lastDispatchedBattleActorUid = null;
      this.lastDispatchedPactAttemptConsumed = false;
    }
    this.audio?.playCue?.('ui-click', { variant: 'focus' });
    this.refreshViewModel();
    this.requestStageRedraw(false);
  }

  private resolveOnboardingHint(snapshot: UiViewModel): OnboardingHintView | null {
    if (this.isPreview || this.runState === null) {
      return null;
    }
    if (this.runState.phase === 'battle' && this.runState.battle?.isBoss === true) {
      if (this.bossCoachDismissed) {
        return null;
      }
      return resolveBossBattleTacticalHint(
        this.runState,
        snapshot,
        CONTENT_PACK,
        this.hasManualTargetSelection,
      );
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
    if (this.vmSource == null) {
      throw new Error('UiViewModelSource is unavailable');
    }
    const snapshot = this.vmSource.getSnapshot();
    if (this.isPreview) {
      const muted = this.audio?.isMuted?.() ?? snapshot.audioMuted;
      const baseMixer = snapshot.audioMixer;
      const rawMaster = this.audio?.getMasterVolume?.();
      const masterVolume =
        typeof rawMaster === 'number' && Number.isFinite(rawMaster)
          ? rawMaster
          : (baseMixer?.masterVolume ?? DEFAULT_AUDIO_PREFERENCES.masterVolume);
      const rawSfx = this.audio?.getSfxVolume?.();
      const sfxVolume =
        typeof rawSfx === 'number' && Number.isFinite(rawSfx)
          ? rawSfx
          : (baseMixer?.sfxVolume ?? DEFAULT_AUDIO_PREFERENCES.sfxVolume);
      const rawAmbience = this.audio?.getAmbienceVolume?.();
      const ambienceVolume =
        typeof rawAmbience === 'number' && Number.isFinite(rawAmbience)
          ? rawAmbience
          : (baseMixer?.ambienceVolume ?? DEFAULT_AUDIO_PREFERENCES.ambienceVolume);
      const mixerChanged =
        baseMixer === undefined ||
        baseMixer.masterVolume !== masterVolume ||
        baseMixer.sfxVolume !== sfxVolume ||
        baseMixer.ambienceVolume !== ambienceVolume;
      if (snapshot.audioMuted !== muted || mixerChanged) {
        return {
          ...snapshot,
          audioMuted: muted,
          audioMixer: mixerChanged
            ? { masterVolume, sfxVolume, ambienceVolume }
            : baseMixer,
        };
      }
      return snapshot;
    }
    const saveStatusLabel =
      this.saveWriteFailed
        ? '⚠ 存储异常'
        : this.metaProtected || this.runProtected || this.saveNotice?.tone === 'warn'
          ? '⚠ 存档异常'
          : this.hasSavedProgress && (this.persistRun || this.persistMeta)
            ? '✓ 进度已保存'
            : null;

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
      snapshot.phase === 'explore' &&
      this.suppressedEliteTrialWalkWhisper !== null
    ) {
      latestEventLine = this.suppressedEliteTrialWalkWhisper;
    } else if (
      snapshot.phase === 'explore' &&
      this.exploreEmptyInteractWhisper !== null &&
      !hasPendingExploreOffer
    ) {
      latestEventLine = this.exploreEmptyInteractWhisper;
    } else if (
      snapshot.phase === 'battle' &&
      typeof this.battleTargetLockWhisper === 'string' &&
      this.battleTargetLockWhisper.length > 0
    ) {
      latestEventLine = this.battleTargetLockWhisper;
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
        const rawStarterGap = Math.max(0, effectiveNewlyBound - wildNewlyBound);
        // R69-B9J ([R164-4]): Align starterNewlyBound <= 3 clamp, resonanceStarterDetail & nextRunBonusPct with settlementOverlay & liveAdapter
        const starterNewlyBound = rawStarterGap <= 3 ? rawStarterGap : 0;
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
        const resonanceStarterDetail =
          starterNewlyBound > 0
            ? `，含首发首次入谱 ${starterNewlyBound} 种`
            : '';
        const bullet1 =
          runBonusDeltaLabel !== null
            ? `兽谱全局共鸣提升：+${fmtTenths(prevTenths)} → ${nextRunBonusLabel}（本局 ${runBonusDeltaLabel}${resonanceStarterDetail}；下局开局全队气血/攻击/防御同步生效，上限 +10%）`
            : `兽谱全局共鸣保留：当前 ${nextRunBonusLabel}（下局开局全队气血/攻击/防御生效 · ${resonanceMilestoneLabel}）`;
        const prevBullets = settlement.carryoverBullets ?? [];
        const carryoverBullets =
          prevBullets.length >= 3
            ? [bullet0, bullet1, ...prevBullets.slice(2)]
            : [bullet0, bullet1];
        settlement = {
          ...settlement,
          previousCodexBoundCount: syncedPrev,
          nextRunBonusPct: currTenths / 10,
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

  private cancelPendingRunSave(): void {
    if (this.pendingRunSaveTimer !== null) {
      clearTimeout(this.pendingRunSaveTimer);
      this.pendingRunSaveTimer = null;
    }
  }

  private cancelPendingMetaSave(): void {
    if (this.pendingMetaSaveTimer != null) {
      clearTimeout(this.pendingMetaSaveTimer);
      this.pendingMetaSaveTimer = null;
    }
  }

  private shouldDeferDebouncedMetaSave(): boolean {
    if (typeof this.battleEntrance?.isActive === 'function' && this.battleEntrance.isActive() === true) {
      return true;
    }
    return (
      this.runState?.phase === 'explore' &&
      ((Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0) ||
        (typeof this.hasActiveExploreAutoWalk === 'function' && this.hasActiveExploreAutoWalk()))
    );
  }

  private rearmDeferredMetaSaveIfNeeded(): void {
    if (
      this.metaSaveDirty === true &&
      this.metaSaveFailed !== true &&
      this.saveWriteFailed !== true &&
      this.persistMeta === true &&
      this.cleanedUp !== true &&
      this.metaProgress != null &&
      this.pendingMetaSaveTimer == null &&
      !(
        typeof this.shouldDeferDebouncedMetaSave === 'function' &&
        this.shouldDeferDebouncedMetaSave()
      ) &&
      typeof this.scheduleDebouncedMetaSave === 'function'
    ) {
      this.scheduleDebouncedMetaSave();
    }
  }

  private scheduleDebouncedMetaSave(): void {
    this.metaSaveDirty = true;
    if (typeof this.cancelPendingMetaSave === 'function') {
      this.cancelPendingMetaSave();
    } else if (this.pendingMetaSaveTimer != null) {
      clearTimeout(this.pendingMetaSaveTimer);
      this.pendingMetaSaveTimer = null;
    }
    this.pendingMetaSaveTimer = setTimeout(() => {
      this.pendingMetaSaveTimer = null;
      if (!this.metaSaveDirty || this.cleanedUp || !this.persistMeta || this.metaProgress == null) {
        return;
      }
      if (
        typeof this.shouldDeferDebouncedMetaSave === 'function' &&
        this.shouldDeferDebouncedMetaSave()
      ) {
        return;
      }
      this.metaSaveDirty = false;
      const metaWrite = saveMetaProgress(this.metaProgress, undefined, undefined, {
        content: CONTENT_PACK,
      });
      if (metaWrite.ok) {
        const wasFailed = this.saveWriteFailed;
        this.hasSavedProgress = true;
        this.metaSaveFailed = false;
        if (this.runSaveFailed !== true) {
          this.saveWriteFailed = false;
          const clearedWriteWarn = this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT;
          if (clearedWriteWarn) {
            this.saveNotice = null;
          }
          if (wasFailed || clearedWriteWarn) {
            if (typeof this.refreshViewModel === 'function') {
              this.refreshViewModel();
            }
          }
        }
      } else {
        this.metaSaveDirty = true;
        this.metaSaveFailed = true;
        this.saveWriteFailed = true;
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
        if (typeof this.refreshViewModel === 'function') {
          this.refreshViewModel();
        }
      }
    }, 350);
  }

  private scheduleDebouncedRunSave(): void {
    this.runSaveDirty = true;
    // True debounce: reset the timer on every explore step and defer synchronous
    // localStorage writes while a movement key is actively held so mid-walk saves
    // never cause periodic 350ms frame pacing spikes.
    this.cancelPendingRunSave();
    this.pendingRunSaveTimer = setTimeout(() => {
      this.pendingRunSaveTimer = null;
      if (!this.runSaveDirty || this.cleanedUp || this.runState === null || !this.persistRun) {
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
        if (!this.tryClearRunSave()) {
          this.runSaveDirty = true;
          this.runSaveFailed = true;
          this.saveWriteFailed = true;
          this.saveNotice = {
            tone: 'warn',
            text: SAVE_WRITE_FAILED_NOTICE_TEXT,
          };
          this.refreshViewModel();
        } else {
          const wasFailed = this.saveWriteFailed;
          this.runSaveFailed = false;
          if (this.metaSaveFailed !== true) {
            this.saveWriteFailed = false;
            const clearedWriteWarn = this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT;
            if (clearedWriteWarn) {
              this.saveNotice = null;
            }
            if (wasFailed || clearedWriteWarn) {
              this.refreshViewModel();
            }
          }
        }
        return;
      }
      const write = saveRunState(state, undefined, undefined, {
        preRunBaseline: this.getRunPreRunBaseline(),
      });
      if (write.ok) {
        const wasFailed = this.saveWriteFailed;
        this.hasSavedProgress = true;
        this.runSaveFailed = false;
        if (this.metaSaveFailed !== true) {
          this.saveWriteFailed = false;
          const clearedWriteWarn = this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT;
          if (clearedWriteWarn) {
            this.saveNotice = null;
          }
          if (wasFailed || clearedWriteWarn) {
            this.refreshViewModel();
          }
        }
      } else {
        this.runSaveDirty = true;
        this.runSaveFailed = true;
        this.saveWriteFailed = true;
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
        this.refreshViewModel();
      }
    }, 350);
  }

  private flushSaveSilently(): void {
    this.cancelPendingRunSave();
    this.cancelPendingMetaSave();
    if (this.isPreview || (!this.persistRun && !this.persistMeta)) {
      this.runSaveDirty = false;
      this.metaSaveDirty = false;
      return;
    }
    if (this.isBaseCampBlocking() || this.openBaseCampOnCreate) {
      if (this.persistMeta && this.metaProgress !== null) {
        this.metaSaveDirty = false;
        const write = saveMetaProgress(this.metaProgress, undefined, undefined, {
          content: CONTENT_PACK,
        });
        if (write.ok) {
          this.hasSavedProgress = true;
          this.metaSaveFailed = false;
          if (!this.runSaveDirty && this.runSaveFailed !== true) {
            this.saveWriteFailed = false;
            if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
              this.saveNotice = null;
            }
          }
        } else {
          this.metaSaveDirty = true;
          this.metaSaveFailed = true;
          this.saveWriteFailed = true;
        }
      }
      return;
    }
    if (this.runState === null) {
      this.runSaveDirty = false;
      this.metaSaveDirty = false;
      return;
    }
    this.runSaveDirty = false;
    this.metaSaveDirty = false;
    const state = this.runState;
    const isTerminal = state.phase === 'victory' || state.phase === 'gameover';
    let anyFailed = false;
    if (this.persistRun) {
      if (isTerminal) {
        if (!this.tryClearRunSave()) {
          this.runSaveDirty = true;
          this.runSaveFailed = true;
          anyFailed = true;
        } else {
          this.runSaveFailed = false;
        }
      } else if (
        saveRunState(state, undefined, undefined, {
          preRunBaseline: this.getRunPreRunBaseline(),
        }).ok
      ) {
        this.hasSavedProgress = true;
        this.runSaveFailed = false;
      } else {
        this.runSaveDirty = true;
        this.runSaveFailed = true;
        anyFailed = true;
      }
    }
    if (this.persistMeta) {
      this.metaProgress = mergeMetaFromRun(this.metaProgress, state, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      if (saveMetaProgress(this.metaProgress, undefined, undefined, { content: CONTENT_PACK }).ok) {
        this.hasSavedProgress = true;
        this.metaSaveFailed = false;
      } else {
        this.metaSaveDirty = true;
        this.metaSaveFailed = true;
        anyFailed = true;
      }
    }
    this.saveWriteFailed = anyFailed;
    if (!anyFailed && this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
      this.saveNotice = null;
    }
  }

  private tryClearRunSave(): boolean {
    const storage = resolveDefaultStorage();
    if (storage === null) {
      return false;
    }
    try {
      storage.removeItem(RUN_STORAGE_KEY);
      return true;
    } catch {
      return false;
    }
  }

  private flushSaveManually(): void {
    this.cancelPendingRunSave();
    this.cancelPendingMetaSave();
    if (this.isPreview) {
      this.runSaveDirty = false;
      this.metaSaveDirty = false;
      return;
    }
    if (!this.persistRun && !this.persistMeta) {
      this.runSaveDirty = false;
      this.metaSaveDirty = false;
      if (this.metaProtected || this.runProtected) {
        this.saveNotice = {
          tone: 'warn',
          text: this.metaProtected
            ? '▲ 原兽谱与局内原槽已保护 · 临时记录无法覆写本地存档'
            : '▲ 无法读取兽谱（局内原槽已保护）· 临时记录无法覆写',
        };
        this.audio?.playBlockedThudSfx?.({ kind: 'rejected' });
      } else {
        this.saveNotice = {
          tone: 'saved',
          text: '隔离试玩模式（?seed=/?fresh=1，不写本地存档）',
        };
        this.audio?.playCue?.('ui-click', { variant: 'focus' });
      }
      if (this.runState !== null) {
        this.refreshViewModel();
      }
      return;
    }
    if (this.isBaseCampBlocking() || this.openBaseCampOnCreate) {
      if (this.persistMeta && this.metaProgress !== null) {
        this.metaSaveDirty = false;
        const write = saveMetaProgress(this.metaProgress, undefined, undefined, {
          content: CONTENT_PACK,
        });
        if (write.ok) {
          this.hasSavedProgress = true;
          this.metaSaveFailed = false;
          if (!this.runSaveDirty && this.runSaveFailed !== true) {
            this.saveWriteFailed = false;
            if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
              this.saveNotice = null;
            }
          }
          this.audio?.playCue?.('ui-click', { variant: 'confirm' });
        } else {
          this.metaSaveDirty = true;
          this.metaSaveFailed = true;
          this.saveWriteFailed = true;
          this.saveNotice = {
            tone: 'warn',
            text: SAVE_WRITE_FAILED_NOTICE_TEXT,
          };
          this.audio?.playBlockedThudSfx?.({ kind: 'rejected' });
        }
      } else if (this.metaProtected) {
        this.audio?.playBlockedThudSfx?.({ kind: 'rejected' });
      } else {
        this.audio?.playCue?.('ui-click', { variant: 'focus' });
      }
      if (this.runState !== null) {
        this.refreshViewModel();
      }
      return;
    }
    if (this.runState === null) {
      this.runSaveDirty = false;
      this.metaSaveDirty = false;
      return;
    }

    this.runSaveDirty = false;
    this.metaSaveDirty = false;
    const state = this.runState;
    const isTerminal = state.phase === 'victory' || state.phase === 'gameover';
    let runAttempted = false;
    let runOk = true;
    let metaAttempted = false;
    let metaOk = true;

    if (this.persistRun) {
      if (isTerminal) {
        runOk = this.tryClearRunSave();
      } else {
        runAttempted = true;
        runOk = saveRunState(state, undefined, undefined, {
          preRunBaseline: this.getRunPreRunBaseline(),
        }).ok;
      }
      if (!runOk) {
        this.runSaveDirty = true;
        this.runSaveFailed = true;
      } else {
        this.runSaveFailed = false;
      }
    }
    if (this.persistMeta) {
      metaAttempted = true;
      this.metaProgress = mergeMetaFromRun(this.metaProgress, state, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      metaOk = saveMetaProgress(this.metaProgress, undefined, undefined, {
        content: CONTENT_PACK,
      }).ok;
      if (!metaOk) {
        this.metaSaveDirty = true;
        this.metaSaveFailed = true;
      } else {
        this.metaSaveFailed = false;
      }
    }

    const anyWriteAttempted = runAttempted || metaAttempted;
    const allWritesOk = runOk && metaOk;

    if (anyWriteAttempted && allWritesOk) {
      this.hasSavedProgress = true;
      this.saveWriteFailed = false;
      const boundCount = state.codex.pactedSpeciesCount;
      const totalCount = state.codex.totalSpeciesCount;
      this.saveNotice = this.metaProtected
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
      this.audio?.playCue?.('ui-click', { variant: 'confirm' });
    } else if (!anyWriteAttempted && isTerminal && runOk && (this.metaProtected || !this.persistMeta)) {
      this.saveWriteFailed = false;
      this.saveNotice = this.metaProtected
        ? {
            tone: 'warn',
            text: '本局已结算（原兽谱槽已保护）',
          }
        : {
            tone: 'saved',
            text: '本局已结算（局内存档已清理，兽谱未覆写）',
          };
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
    } else {
      this.saveWriteFailed = true;
      this.saveNotice = {
        tone: 'warn',
        text: SAVE_WRITE_FAILED_NOTICE_TEXT,
      };
      this.audio?.playBlockedThudSfx?.({ kind: 'rejected' });
    }
    this.refreshViewModel();
  }

  private buildHudStateKey(effectiveMotionMode: MotionMode): string {
    return `${this.isPreview ? 1 : 0}|${this.battleOutroRemainingSec > 0 ? 1 : 0}|${effectiveMotionMode}|${this.reducedStimulus ? 1 : 0}|${this.osReducedMotion ? 1 : 0}`;
  }

  private syncHudPresentation(battleHudAlphaOverride?: number): void {
    const effectiveMotionMode = resolveEffectiveMotionMode(
      this.storedMotionChoice,
      this.osReducedMotion,
    );
    const entSnap =
      typeof this.battleEntrance?.getSnapshot === 'function'
        ? this.battleEntrance.getSnapshot()
        : null;
    const hudVm =
      entSnap != null &&
      entSnap.active &&
      entSnap.renderScene === 'explore' &&
      this.battleEntranceExploreVm != null
        ? this.battleEntranceExploreVm
        : this.currentVm;
    if (hudVm == null) {
      return;
    }
    const battleHudAlpha =
      battleHudAlphaOverride !== undefined && Number.isFinite(battleHudAlphaOverride)
        ? clamp(battleHudAlphaOverride, 0, 1)
        : entSnap != null && entSnap.active
          ? entSnap.hudAlpha
          : 1;
    if (battleHudAlpha > 0.01) {
      this.pendingBattleEntranceHudReveal = false;
    }
    this.lastSyncedBattleHudAlpha = battleHudAlpha;
    this.lastSyncedHudVm = hudVm;
    this.lastSyncedHudStateKey = this.buildHudStateKey(effectiveMotionMode);
    this.hud?.update?.(hudVm, {
      isPreview: this.isPreview,
      inBattleOutro: this.battleOutroRemainingSec > 0,
      motionMode: effectiveMotionMode,
      reducedStimulus: this.reducedStimulus,
      osReducedMotion: this.osReducedMotion,
      battleHudAlpha,
    });
    this.syncBattleEntranceSkipHint();
    if (hudVm.phase === 'gameover' || hudVm.phase === 'victory') {
      this.cachedSynergyHudInBattle = false;
      this.hasCachedBattleSynergyHudRect = false;
      this.battleSynergyHudBoundsDirty = false;
      this.pendingExploreSynergyHudMeasure = false;
      this.synergyOverflowWatchFrames = 0;
      this.lastSynergyHudLayoutSig = '';
      if (typeof this.cancelBattleRelicSynergyHudBoundsRefresh === 'function') {
        this.cancelBattleRelicSynergyHudBoundsRefresh();
      }
      return;
    }
    const clearCachedOnExit = hudVm.phase !== 'battle' && this.cachedSynergyHudInBattle;
    const layoutChanged = this.markSynergyHudBoundsDirtyIfLayoutChanged(
      hudVm,
      battleHudAlpha,
      clearCachedOnExit,
    );
    if (
      this.pendingBattleEntranceHudReveal !== true &&
      (layoutChanged || this.battleSynergyHudBoundsDirty) &&
      (this.hasResolvedBattleSynergyHudBounds || this.isLiveRafLoopRunning()) &&
      (hudVm.phase === 'battle' || this.battleOutroView != null || this.cachedSynergyHudInBattle)
    ) {
      this.scheduleBattleRelicSynergyHudBoundsRefresh();
    }
  }

  private flushPendingBattleStartFeedback(): void {
    const pending = this.pendingBattleStartFeedback;
    if (pending == null) {
      return;
    }
    this.pendingBattleStartFeedback = null;
    if (this.currentVm == null || this.currentVm.phase !== 'battle' || this.currentVm.battle == null) {
      return;
    }
    this.triggerFeedbackForStep(pending.state, pending.vm, pending.prevBattleView, true);
    this.stageDirty = true;
  }

  private skipBattleEntrance(redrawNow = true): void {
    if (typeof this.battleEntrance?.skip !== 'function' || !this.battleEntrance.skip()) {
      this.syncBattleEntranceSkipHint();
      return;
    }
    this.battleEntranceExploreVm = null;
    this.battleEntranceExploreDungeonView = null;
    this.battleEntranceExploreSprites = [];
    this.pendingBattleEntranceHudReveal = false;
    this.pendingBattleEntranceFeedbackFlush = false;
    if (typeof this.vfx?.skipBossIntro === 'function') {
      this.vfx.skipBossIntro();
    }
    this.syncBattleEntranceSkipHint();
    this.armDeferredWarmupPauseFrames(1);
    if (redrawNow || this.lastSyncedBattleHudAlpha < 1) {
      this.syncHudPresentation();
    }
    this.flushPendingBattleStartFeedback();
    if (typeof this.rearmDeferredMetaSaveIfNeeded === 'function') {
      this.rearmDeferredMetaSaveIfNeeded();
    }
    this.requestStageRedraw(!redrawNow);
  }

  private dismissActiveBattleEntranceOnAction(redrawNow = true): void {
    if (this.isBattleEntranceInputLocked()) {
      return;
    }
    if (
      typeof this.battleEntrance?.isActive === 'function' &&
      this.battleEntrance.isActive() &&
      typeof this.battleEntrance.skip === 'function'
    ) {
      this.skipBattleEntrance(redrawNow);
    } else if (typeof this.vfx?.skipBossIntro === 'function') {
      this.vfx.skipBossIntro();
    }
  }

  private refreshViewModel(): void {
    if (this.vmSource == null || (!this.isPreview && this.runState == null)) {
      this.currentVm = null;
      return;
    }
    const vm = this.readSnapshot();
    this.currentVm = vm;
    if (vm.phase !== 'battle') {
      this.pactConditionBlockedBinding = null;
      this.pactConditionBlockedTargetUid = null;
      this.pactFailedWhisperMode = 'none';
      this.battleTargetLockWhisper = null;
    }
    if (vm.phase !== 'explore') {
      this.exploreEmptyInteractWhisper = null;
    }
    const nextFloorTheme =
      this.runState?.floorThemeMode === true ? this.runState.floorTheme : undefined;
    const nextSecretRooms =
      this.runState?.secretRoomMode === true ? this.runState.dungeon?.secretRooms : undefined;
    if (
      vm.dungeon !== this.lastDungeonSource ||
      nextFloorTheme !== this.lastFloorThemeSource ||
      nextSecretRooms !== this.lastSecretRoomsSource
    ) {
      this.lastDungeonSource = vm.dungeon;
      this.lastFloorThemeSource = nextFloorTheme;
      this.lastSecretRoomsSource = nextSecretRooms;
      this.stageDungeonView = buildStageDungeonView(
        vm.dungeon,
        nextFloorTheme,
        nextSecretRooms,
      );
      this.clearExploreHoverPreview();
    }
    if (this.pendingBattleBackdropPrebake) {
      const entSnap =
        typeof this.battleEntrance?.getSnapshot === 'function'
          ? this.battleEntrance.getSnapshot()
          : null;
      const deferDuringExploreEntrance =
        this.isLiveRafLoopRunning() &&
        vm.phase === 'battle' &&
        entSnap != null &&
        entSnap.active &&
        entSnap.renderScene === 'explore';
      if (!deferDuringExploreEntrance) {
        this.pendingBattleBackdropPrebake = false;
        if (this.battleBackdropCanvas !== null) {
          this.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
        }
      }
    }
    this.syncHudPresentation();
    this.syncBattleTurnCadenceStateValidity();
    if (vm.phase !== 'battle' || this.isAnyModalOrPendingChoiceOpen()) {
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
    }
    this.syncBattleCadenceVisual();
    if (!this.canInteractWithExploreStage()) {
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
    }
    const forceInitialModalSync = !this.modalsInitialSynced;
    const wasAnyVmModalOpen =
      this.shrineOfferModal?.isOpen?.() === true ||
      this.sanctuaryModal?.isOpen?.() === true ||
      this.vaultOfferModal?.isOpen?.() === true ||
      this.altarOfferModal?.isOpen?.() === true ||
      this.eliteTrialModal?.isOpen?.() === true ||
      this.settlementOverlay?.isOpen?.() === true ||
      this.baseCampOpen === true ||
      this.baseCampOverlay?.isOpen?.() === true;
    const nextShrineOffer = vm.shrineOffer ?? null;
    if (nextShrineOffer !== null) {
      this.clearHeldMovement();
    }
    if (
      this.shrineOfferModal != null &&
      (forceInitialModalSync ||
        nextShrineOffer !== null ||
        typeof this.shrineOfferModal.isOpen !== 'function' ||
        this.shrineOfferModal.isOpen())
    ) {
      this.shrineOfferModal.update(nextShrineOffer);
    }
    // [QA-Scene-ExploreModalKeyOrder]: While pendingBattleReward / pendingShrineOffer must drain
    // first in sim, suppress lower-priority explore modals so their higher z-index / capture listeners
    // cannot cover shrineOfferModal or reject keyboard input with action_ignored.
    const rewardBlocksLowerExploreModals =
      nextShrineOffer !== null || this.hasPendingRewardOffer();
    const rawSanctuaryPrompt = vm.sanctuaryPrompt ?? null;
    if (rawSanctuaryPrompt !== null) {
      this.clearHeldMovement();
    }
    const nextSanctuaryPrompt = rewardBlocksLowerExploreModals ? null : rawSanctuaryPrompt;
    if (
      this.sanctuaryModal != null &&
      (forceInitialModalSync ||
        nextSanctuaryPrompt !== null ||
        typeof this.sanctuaryModal.isOpen !== 'function' ||
        this.sanctuaryModal.isOpen())
    ) {
      this.sanctuaryModal.update(nextSanctuaryPrompt);
    }
    const rawPendingVault = vm.pendingVault ?? null;
    if (rawPendingVault !== null) {
      this.clearHeldMovement();
    }
    const nextPendingVault = rewardBlocksLowerExploreModals ? null : rawPendingVault;
    if (
      this.vaultOfferModal != null &&
      (forceInitialModalSync ||
        nextPendingVault !== null ||
        typeof this.vaultOfferModal.isOpen !== 'function' ||
        this.vaultOfferModal.isOpen())
    ) {
      this.vaultOfferModal.update(nextPendingVault);
    }
    const rawAltarOffer = vm.altarOffer ?? null;
    if (rawAltarOffer !== null || this.hasPendingAltarOffer()) {
      this.clearHeldMovement();
    }
    const nextAltarOffer = rewardBlocksLowerExploreModals ? null : rawAltarOffer;
    if (
      this.altarOfferModal != null &&
      (forceInitialModalSync ||
        nextAltarOffer !== null ||
        typeof this.altarOfferModal.isOpen !== 'function' ||
        this.altarOfferModal.isOpen())
    ) {
      this.altarOfferModal.update(nextAltarOffer);
    }
    const nextEliteTrialOffer = vm.eliteTrialOffer ?? null;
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
      if (
        this.settlementOverlay != null &&
        (forceInitialModalSync ||
          typeof this.settlementOverlay.isOpen !== 'function' ||
          this.settlementOverlay.isOpen())
      ) {
        this.settlementOverlay.update(null, vm.codex, this.isPreview, {
          reducedMotion: this.reducedMotion,
        });
      }
      this.baseCampOverlay?.update(this.buildCurrentBaseCampView(), {
        isPreview: this.isPreview,
        reducedMotion: this.reducedMotion,
      });
    } else {
      if (
        this.baseCampOverlay != null &&
        (forceInitialModalSync ||
          typeof this.baseCampOverlay.isOpen !== 'function' ||
          this.baseCampOverlay.isOpen())
      ) {
        this.baseCampOverlay.update(null);
      }
      const nextSettlement = vm.settlement;
      const wasSettlementOpen =
        typeof this.settlementOverlay?.isOpen === 'function' &&
        this.settlementOverlay.isOpen() === true;
      if (
        this.settlementOverlay != null &&
        (forceInitialModalSync ||
          nextSettlement !== null ||
          typeof this.settlementOverlay.isOpen !== 'function' ||
          wasSettlementOpen)
      ) {
        if (!wasSettlementOpen && nextSettlement !== null) {
          this.armDeferredWarmupPauseFrames(2);
        }
        const unlockNoticeTitles = this.isPreview
          ? undefined
          : (this.metaProgress?.lastRunUnlocks ?? []).map((u) => u.title);
        this.settlementOverlay.update(
          nextSettlement,
          vm.codex,
          this.isPreview,
          {
            reducedMotion: this.reducedMotion,
            deferInitialFocus: this.isLiveRafLoopRunning(),
            ...(unlockNoticeTitles !== undefined ? { unlockNoticeTitles } : {}),
          },
        );
      }
    }
    if (wasAnyVmModalOpen || this.baseCampOpen || this.baseCampOverlay?.isOpen?.() === true) {
      this.syncHudModalOverlayVisibility();
    }
    this.modalsInitialSynced = true;
    if (this.codexModal !== null && this.currentVm?.codex != null) {
      this.codexModal.update(this.currentVm.codex);
    }
    if (this.chronicleModal?.isOpen()) {
      this.chronicleModal.update(this.getChronicleSummaryForModal(), {
        isPreview: this.isPreview,
        speciesNameById: SPECIES_NAME_BY_ID,
      });
    }
    this.syncBattleStageHoverValidity();
    this.stageDirty = true;
  }

  private refreshAudioViewModel(): void {
    if (this.vmSource == null || (!this.isPreview && this.runState == null)) {
      return;
    }
    this.currentVm = this.readSnapshot();
    this.syncHudPresentation();
  }

  private getAnimTimeSec(): number {
    return this.reducedMotion || this.reducedStimulus ? 0 : this.elapsedSec;
  }

  private unlockAudioIfNeeded(): void {
    if (this.audio?.isUnlocked?.()) {
      return;
    }
    if (this.audio?.unlock?.()) {
      this.syncAmbience();
    }
  }

  private syncAmbience(): void {
    if (!this.audio?.isUnlocked?.()) {
      return;
    }
    const phase = this.runState?.phase ?? this.currentVm?.phase;
    if (phase === 'victory' || phase === 'gameover') {
      if (typeof this.audio.fadeOutAmbience === 'function') {
        this.audio.fadeOutAmbience();
      } else {
        this.audio.stopAmbience?.();
      }
      return;
    }
    const floorRuleId =
      this.runState?.floorThemeMode === true ? this.runState.floorTheme?.ruleId : undefined;
    this.audio.setAmbienceFloorTheme?.(floorRuleId ?? 'standard_lantern');
    const isBossContext =
      this.runState?.dungeon?.isBossFloor === true || this.currentVm?.battle?.isBoss === true;
    this.audio.startAmbience?.(isBossContext ? 'boss' : 'normal');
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
    if (this.persistMeta && !this.isPreview) {
      const write = saveMetaProgress(nextMeta, undefined, undefined, { content: CONTENT_PACK });
      if (write.ok) {
        this.hasSavedProgress = true;
        this.metaSaveDirty = false;
        this.metaSaveFailed = false;
        if (!this.runSaveDirty && this.runSaveFailed !== true) {
          this.saveWriteFailed = false;
          if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
            this.saveNotice = null;
          }
        }
      } else {
        this.metaSaveDirty = true;
        this.metaSaveFailed = true;
        this.saveWriteFailed = true;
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
    return (
      existingChronicle !== undefined
        ? liveView
        : {
            ...liveView,
            chronicle: buildChronicleSummaryForMeta(meta),
          }
    ) as BaseCampView;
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

  private seedKnownChasingEncountersFromState(state: RunState | null): void {
    this.knownChasingEncounterIds?.clear?.();
    this.pendingNewChaseAlert = false;
    const encounters = Array.isArray(state?.dungeon?.encounters)
      ? state.dungeon.encounters
      : null;
    if (encounters === null || this.knownChasingEncounterIds == null) {
      return;
    }
    for (let i = 0; i < encounters.length; i += 1) {
      const enc = encounters[i];
      if (
        enc != null &&
        !enc.resolved &&
        enc.aiState === 'chasing' &&
        typeof enc.id === 'string'
      ) {
        this.knownChasingEncounterIds.add(enc.id);
      }
    }
  }

  private fillRelicSynergyCountsIntoScratch(relics: RunState['relics']): Int32Array {
    const counts =
      this.relicSynergyTagCountsScratch ?? new Int32Array(RELIC_SYNERGY_TAG_ORDER.length);
    counts.fill(0);
    const seenRelicIds = this.seenRelicSynergyIdsScratch ?? new Set<string>();
    seenRelicIds.clear();
    try {
      for (let i = 0; i < relics.length; i += 1) {
        const relic = relics[i];
        if (
          relic == null ||
          typeof relic !== 'object' ||
          relic.active !== true ||
          typeof relic.id !== 'string' ||
          relic.id.length === 0 ||
          seenRelicIds.has(relic.id)
        ) {
          continue;
        }
        seenRelicIds.add(relic.id);
        const def = RELIC_DEF_BY_ID.get(relic.id);
        if (def === undefined || !Array.isArray(def.synergyTags) || def.synergyTags.length === 0) {
          continue;
        }
        let seenTagMask = 0;
        for (let j = 0; j < def.synergyTags.length; j += 1) {
          const rawTag: unknown = def.synergyTags[j];
          if (
            typeof rawTag !== 'string' ||
            !Object.prototype.hasOwnProperty.call(RELIC_SYNERGY_TAG_INDEX_BY_NAME, rawTag)
          ) {
            continue;
          }
          const tagIdx = RELIC_SYNERGY_TAG_INDEX_BY_NAME[rawTag]!;
          const bit = 1 << tagIdx;
          if ((seenTagMask & bit) !== 0) {
            continue;
          }
          seenTagMask |= bit;
          counts[tagIdx] = (counts[tagIdx] ?? 0) + 1;
        }
      }
    } finally {
      seenRelicIds.clear();
    }
    return counts;
  }

  private seedKnownRelicSynergyThresholdsFromState(state: RunState | null): void {
    this.knownRelicSynergyThresholds?.clear?.();
    this.lastSyncedRelicSynergyRelics = null;
    this.lastSyncedRelicSynergyCount = -1;
    if (
      this.knownRelicSynergyThresholds == null ||
      state == null ||
      state.relicSynergyMode !== true ||
      !Array.isArray(state.relics) ||
      state.relics.length < 2
    ) {
      return;
    }
    const counts = this.fillRelicSynergyCountsIntoScratch(state.relics);
    for (let i = 0; i < RELIC_SYNERGY_TAG_ORDER.length; i += 1) {
      const count = counts[i] ?? 0;
      if (count < 2) {
        continue;
      }
      const tag = RELIC_SYNERGY_TAG_ORDER[i]!;
      const threshold: 2 | 3 = count >= 3 ? 3 : 2;
      this.knownRelicSynergyThresholds.set(tag, threshold);
    }
    this.lastSyncedRelicSynergyRelics = state.relics;
    this.lastSyncedRelicSynergyCount = state.relics.length;
  }

  private syncAndDetectRelicSynergyUpgrade(state: RunState | null): 2 | 3 | null {
    if (this.knownRelicSynergyThresholds == null) {
      return null;
    }
    if (
      state == null ||
      state.relicSynergyMode !== true ||
      !Array.isArray(state.relics) ||
      state.relics.length < 2
    ) {
      this.knownRelicSynergyThresholds.clear();
      this.lastSyncedRelicSynergyRelics = null;
      this.lastSyncedRelicSynergyCount = -1;
      return null;
    }
    if (
      state.relics === this.lastSyncedRelicSynergyRelics &&
      state.relics.length === this.lastSyncedRelicSynergyCount
    ) {
      return null;
    }
    const counts = this.fillRelicSynergyCountsIntoScratch(state.relics);
    let highestNewThreshold: 2 | 3 | null = null;
    const nextActiveTags = this.nextRelicSynergyTagsScratch ?? new Set<string>();
    nextActiveTags.clear();
    try {
      for (let i = 0; i < RELIC_SYNERGY_TAG_ORDER.length; i += 1) {
        const count = counts[i] ?? 0;
        if (count < 2) {
          continue;
        }
        const tag = RELIC_SYNERGY_TAG_ORDER[i]!;
        const nextThreshold: 2 | 3 = count >= 3 ? 3 : 2;
        nextActiveTags.add(tag);
        const prevThreshold = this.knownRelicSynergyThresholds.get(tag) ?? 0;
        if (prevThreshold < 3 && nextThreshold >= 3) {
          highestNewThreshold = 3;
        } else if (prevThreshold < 2 && nextThreshold >= 2 && highestNewThreshold === null) {
          highestNewThreshold = 2;
        }
        this.knownRelicSynergyThresholds.set(tag, nextThreshold);
      }
      for (const knownTag of this.knownRelicSynergyThresholds.keys()) {
        if (!nextActiveTags.has(knownTag)) {
          this.knownRelicSynergyThresholds.delete(knownTag);
        }
      }
    } finally {
      nextActiveTags.clear();
    }
    this.lastSyncedRelicSynergyRelics = state.relics;
    this.lastSyncedRelicSynergyCount = state.relics.length;
    return highestNewThreshold;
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
      this.hasPendingSanctuaryOffer() ||
      this.vaultOfferModal?.isOpen() ||
      this.hasPendingVaultOffer() ||
      this.altarOfferModal?.isOpen() ||
      this.hasPendingAltarOffer() ||
      this.eliteTrialModal?.isOpen() ||
      this.hasPendingEliteTrialOffer() ||
      this.pactReplaceModal?.isOpen()
    ) {
      return;
    }
    this.dismissHudBattleActionPopovers();
    this.hud?.closeMixer?.();
    this.clearExploreAutoWalkPath();
    this.clearExploreHoverPreview();
    this.clearHeldMovement();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    this.chronicleModal.open(this.getChronicleSummaryForModal(), {
      isPreview: this.isPreview,
      speciesNameById: SPECIES_NAME_BY_ID,
    });
    this.syncEliteTrialOverlay();
    this.syncHudModalOverlayVisibility();
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
  }

  private syncHudModalOverlayVisibility(): void {
    const hasOpenModal =
      this.codexModal?.isOpen?.() === true ||
      this.chronicleModal?.isOpen?.() === true ||
      this.pactReplaceModal?.isOpen?.() === true ||
      this.shrineOfferModal?.isOpen?.() === true ||
      this.sanctuaryModal?.isOpen?.() === true ||
      this.vaultOfferModal?.isOpen?.() === true ||
      this.altarOfferModal?.isOpen?.() === true ||
      this.eliteTrialModal?.isOpen?.() === true ||
      this.settlementOverlay?.isOpen?.() === true ||
      this.baseCampOpen === true ||
      this.baseCampOverlay?.isOpen?.() === true;
    this.hud?.syncModalOverlayVisibility?.(hasOpenModal);
  }

  private syncEliteTrialOverlay(): void {
    const forceDirty = !this.suppressSyncEliteTrialForceDirty;
    if (forceDirty) {
      this.battleSynergyHudBoundsDirty = true;
    }
    const modalSuppressed =
      this.baseCampOpen ||
      this.codexModal?.isOpen?.() === true ||
      typeof this.chronicleModal?.isOpen === 'function' && this.chronicleModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen?.() === true;
    const nextEliteTrialOffer = this.currentVm?.eliteTrialOffer ?? null;
    const hasPendingReward =
      typeof this.hasPendingRewardOffer === 'function'
        ? this.hasPendingRewardOffer()
        : this.runState?.pendingShrineOffer != null ||
          (this.runState?.battleRewardMode === true && this.runState.pendingBattleReward != null);
    const effectiveEliteOffer =
      modalSuppressed ||
      this.shrineOfferModal?.isOpen?.() === true ||
      hasPendingReward
        ? null
        : nextEliteTrialOffer;
    if (
      this.eliteTrialModal != null &&
      (!this.modalsInitialSynced ||
        effectiveEliteOffer !== null ||
        typeof this.eliteTrialModal.isOpen !== 'function' ||
        this.eliteTrialModal.isOpen())
    ) {
      if (effectiveEliteOffer !== null) {
        this.eliteTrialModal?.update(effectiveEliteOffer, { party: this.currentVm?.party });
      } else {
        this.eliteTrialModal?.update(null);
      }
    }
    if (this.synergyHudCompatEl != null) {
      const synergies = this.currentVm?.relicSynergies;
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
    if (this.currentVm?.phase === 'gameover' || this.currentVm?.phase === 'victory') {
      this.cachedSynergyHudInBattle = false;
      this.hasCachedBattleSynergyHudRect = false;
      this.battleSynergyHudBoundsDirty = false;
      this.pendingExploreSynergyHudMeasure = false;
      this.synergyOverflowWatchFrames = 0;
      this.lastSynergyHudLayoutSig = '';
      if (typeof this.cancelBattleRelicSynergyHudBoundsRefresh === 'function') {
        this.cancelBattleRelicSynergyHudBoundsRefresh();
      }
      return;
    }
    if (!forceDirty) {
      const entSnap = this.battleEntrance?.getSnapshot?.() ?? null;
      const hudVm =
        entSnap != null &&
        entSnap.active &&
        entSnap.renderScene === 'explore' &&
        this.battleEntranceExploreVm != null
          ? this.battleEntranceExploreVm
          : this.currentVm;
      const battleHudAlpha = entSnap != null && entSnap.active ? entSnap.hudAlpha : 1;
      if (hudVm != null) {
        this.markSynergyHudBoundsDirtyIfLayoutChanged(hudVm, battleHudAlpha);
      }
    }
    if (
      this.battleSynergyHudBoundsDirty &&
      (this.hasResolvedBattleSynergyHudBounds || this.isLiveRafLoopRunning()) &&
      (this.currentVm?.phase === 'battle' ||
        this.battleOutroView != null ||
        this.cachedSynergyHudInBattle)
    ) {
      this.scheduleBattleRelicSynergyHudBoundsRefresh();
    }
  }

  public handleExportMetaBackup(): MetaBackupExportResult {
    if (this.isPreview) {
      return { ok: false, reason: 'invalid_meta' };
    }
    const meta = this.metaProgress ?? createDefaultMetaProgress(CONTENT_PACK);
    const result = exportMetaBackupCode(meta, { content: CONTENT_PACK });
    if (result.ok) {
      this.audio?.playCue?.('ui-click', { variant: 'confirm' });
    } else {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
    }
    return result;
  }

  public handleImportMetaBackup(
    code: string,
    mode: MetaBackupImportMode,
  ): MetaBackupStorageImportResult {
    if (this.isPreview) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (!this.persistMeta && !this.metaProtected) {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
      return { ok: false, reason: 'storage_unavailable' };
    }
    const result = importMetaBackupToStorage(code, resolveDefaultStorage(), {
      mode,
      content: CONTENT_PACK,
    });
    if (result.ok) {
      const wasMetaProtected = this.metaProtected;
      this.metaProgress = result.meta;
      this.metaProtected = false;
      this.persistMeta = true;
      this.hasSavedProgress = true;
      this.metaSaveDirty = false;
      this.metaSaveFailed = false;
      if (this.runSaveFailed !== true) {
        this.saveWriteFailed = false;
        if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
          this.saveNotice = null;
        }
      }
      this.lastRunPrevCodexCount = null;
      this.lastRunRelicsCollected = null;
      if (wasMetaProtected && !this.runProtected) {
        this.saveNotice = null;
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
      this.refreshViewModel();
      this.audio?.playCue?.('unlock-chime');
    } else {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
    }
    return result;
  }

  private canTrackOnboardingFunnel(): boolean {
    return this.isPreview === false && this.persistMeta === true;
  }

  private ensureOnboardingFunnelLoaded(): OnboardingFunnelState | null {
    if (!this.canTrackOnboardingFunnel()) {
      return null;
    }
    if (this.onboardingFunnel == null) {
      this.onboardingFunnel = loadOnboardingFunnel();
    }
    return this.onboardingFunnel;
  }

  private cancelPendingOnboardingFunnelSave(): void {
    const timer = this.pendingOnboardingFunnelTimer;
    this.pendingOnboardingFunnelTimer = null;
    if (timer != null && typeof clearTimeout === 'function') {
      try {
        clearTimeout(timer);
      } catch {
        // Ignore restricted/stubbed clearTimeout errors during teardown.
      }
    }
  }

  private flushPendingOnboardingFunnel(): void {
    this.cancelPendingOnboardingFunnelSave();
    if (!this.onboardingFunnelDirty) {
      return;
    }
    this.onboardingFunnelDirty = false;
    if (this.onboardingFunnel != null && this.canTrackOnboardingFunnel()) {
      // Optional local telemetry: never set `this.saveWriteFailed` on funnel storage failure.
      saveOnboardingFunnel(this.onboardingFunnel);
    }
  }

  private commitOnboardingFunnel(next: OnboardingFunnelState): void {
    if (this.cleanedUp || !this.canTrackOnboardingFunnel()) {
      return;
    }
    if (next !== this.onboardingFunnel) {
      this.onboardingFunnel = next;
      // Optional local telemetry: never set `this.saveWriteFailed` on funnel storage failure.
      if (this.isLiveRafLoopRunning() && typeof setTimeout === 'function') {
        this.onboardingFunnelDirty = true;
        this.cancelPendingOnboardingFunnelSave();
        try {
          this.pendingOnboardingFunnelTimer = setTimeout(() => {
            this.pendingOnboardingFunnelTimer = null;
            if (this.cleanedUp || !this.onboardingFunnelDirty) {
              return;
            }
            this.onboardingFunnelDirty = false;
            if (this.onboardingFunnel != null && this.canTrackOnboardingFunnel()) {
              saveOnboardingFunnel(this.onboardingFunnel);
            }
          }, 150);
        } catch {
          this.pendingOnboardingFunnelTimer = null;
          this.onboardingFunnelDirty = false;
          saveOnboardingFunnel(next);
        }
      } else {
        this.cancelPendingOnboardingFunnelSave();
        this.onboardingFunnelDirty = false;
        saveOnboardingFunnel(next);
      }
    }
  }

  private observeFunnelRunStart(state: RunState, metaRunsAttemptedOverride?: number): void {
    const funnel = this.ensureOnboardingFunnelLoaded();
    if (funnel === null) {
      return;
    }
    const metaRunsAttempted =
      metaRunsAttemptedOverride !== undefined
        ? metaRunsAttemptedOverride
        : (this.metaProgress?.runsAttempted ?? 0);
    const next = observeRunStartForFunnel(funnel, state, metaRunsAttempted, Date.now());
    this.commitOnboardingFunnel(next);
  }

  private observeFunnelStep(
    prevState: RunState,
    nextState: RunState,
    input: Input,
    deathCauseName?: string | null,
  ): void {
    const funnel = this.ensureOnboardingFunnelLoaded();
    if (funnel === null) {
      return;
    }
    const next = observeRunStepForFunnel(
      funnel,
      prevState,
      nextState,
      Date.now(),
      deathCauseName ?? null,
      input,
    );
    this.commitOnboardingFunnel(next);
  }

  private observeFunnelBaseCampVisit(runsAttemptedOverride?: number): void {
    const funnel = this.ensureOnboardingFunnelLoaded();
    if (funnel === null) {
      return;
    }
    const runsAttempted =
      runsAttemptedOverride !== undefined
        ? runsAttemptedOverride
        : (this.metaProgress?.runsAttempted ?? 0);
    const next = observeBaseCampVisitForFunnel(funnel, runsAttempted, Date.now());
    this.commitOnboardingFunnel(next);
  }

  public getOnboardingFunnelState(): OnboardingFunnelState | null {
    if (!this.canTrackOnboardingFunnel()) {
      return null;
    }
    return this.ensureOnboardingFunnelLoaded();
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
    this.cancelDeferredFloorPrewarm();
    this.pendingFloorPrewarmSpecs = [];
    this.pendingFloorPrewarmIndex = 0;
    this.pendingBossPhasePrewarmCount = 0;
    this.clearBattleBackdropCache();
    this.pendingBattleBackdropPrebake = false;
    this.pendingBattleEntranceHudReveal = false;
    this.pendingBattleEntranceFeedbackFlush = false;
    this.pendingTerminalSettlementRedrawSplit = false;
    this.cancelPendingMetaSave();
    if (
      this.metaSaveDirty === true &&
      this.persistMeta &&
      this.metaProgress !== null
    ) {
      this.metaSaveDirty = false;
      const metaWrite = saveMetaProgress(this.metaProgress, undefined, undefined, {
        content: CONTENT_PACK,
      });
      if (metaWrite.ok) {
        this.hasSavedProgress = true;
        this.metaSaveFailed = false;
        if (!this.runSaveDirty && this.runSaveFailed !== true) {
          this.saveWriteFailed = false;
          if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
            this.saveNotice = null;
          }
        }
      } else {
        this.metaSaveDirty = true;
        this.metaSaveFailed = true;
        this.saveWriteFailed = true;
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
      }
    } else if (!this.persistMeta) {
      this.metaSaveDirty = false;
    }
    this.releaseSettlementBackdropCanvas();
    this.chasingTrails?.clear();
    this.knownChasingEncounterIds?.clear?.();
    this.knownRelicSynergyThresholds?.clear?.();
    this.lastSyncedRelicSynergyRelics = null;
    this.lastSyncedRelicSynergyCount = -1;
    this.nextRelicSynergyTagsScratch?.clear?.();
    this.seenRelicSynergyIdsScratch?.clear?.();
    this.pendingNewChaseAlert = false;
    this.pactedEncounterIds?.clear();
    this.encounterGlides?.clear();
    if (this.railSpriteCache != null) {
      try {
        for (const badgeCanvas of this.railSpriteCache.values()) {
          if (badgeCanvas != null) {
            zeroCanvasSafe(badgeCanvas);
          }
        }
      } finally {
        this.railSpriteCache.clear();
      }
    }
    if (this.bossRailSpriteCache != null) {
      try {
        for (const badgeCanvas of this.bossRailSpriteCache.values()) {
          if (badgeCanvas != null) {
            zeroCanvasSafe(badgeCanvas);
          }
        }
      } finally {
        this.bossRailSpriteCache.clear();
      }
    }
    this.clearTransientFloorAndBattleRefs();
    this.vfx.clear();
    this.audio?.stopAllSfx?.();
    this.stageSwitchLockRemainingSec = 0;
    this.hud?.clearSkillInspect?.();
    this.ensureBaseCampMeta();
    this.baseCampOpen = true;
    const isTerminal =
      this.runState !== null &&
      (this.runState.phase === 'victory' || this.runState.phase === 'gameover');
    this.observeFunnelBaseCampVisit(
      Math.max(this.metaProgress?.runsAttempted ?? 0, isTerminal ? 1 : 0),
    );
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
        this.audio?.playCue?.('ui-click', { variant: 'focus' });
        return;
      }
      nextIds = current.filter((id) => id !== speciesId);
    } else {
      if (current.length >= 3) {
        this.audio?.playCue?.('ui-click', { variant: 'focus' });
        return;
      }
      nextIds = [...current, speciesId];
    }
    const updated = updateHubSelection(meta, { starterIds: nextIds }, CONTENT_PACK);
    if (!updated.ok) {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
  }

  public handleBaseCampSwapStarter(removeSpeciesId: string, addSpeciesId: string): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    if (removeSpeciesId === addSpeciesId) {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const current = [...(meta.selectedStarterIds ?? resolveDefaultStarterSpeciesIds(CONTENT_PACK))];
    const removeIdx = current.indexOf(removeSpeciesId);
    if (removeIdx < 0 || current.includes(addSpeciesId)) {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
      return;
    }
    const nextIds = current.map((id, idx) => (idx === removeIdx ? addSpeciesId : id));
    const updated = updateHubSelection(meta, { starterIds: nextIds }, CONTENT_PACK);
    if (!updated.ok) {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
    this.audio?.playCue?.('ui-click', { variant: 'focus' });
    this.refreshViewModel();
  }

  private handleBaseCampSelectRelic(relicId: string | null): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const updated = updateHubSelection(meta, { startingRelicId: relicId }, CONTENT_PACK);
    if (!updated.ok) {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
    this.refreshViewModel();
  }

  private handleBaseCampSelectDifficulty(difficultyId: string): void {
    if (this.isPreview || !this.baseCampOpen) {
      return;
    }
    const meta = this.ensureBaseCampMeta();
    const updated = updateHubSelection(meta, { difficultyId }, CONTENT_PACK);
    if (!updated.ok) {
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
      return;
    }
    this.persistHubMetaIfAllowed(updated.meta);
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
  }): void {
    if (this.isPreview) {
      return;
    }
    this.chronicleModal?.close();
    const prevState = this.runState;
    const wasAwaitingBaseCampEmbark = this.openBaseCampOnCreate === true;
    const wasTerminal =
      prevState !== null && (prevState.phase === 'victory' || prevState.phase === 'gameover');

    let attemptedMetaWriteInLaunch = false;
    if (
      !wasAwaitingBaseCampEmbark &&
      !wasTerminal &&
      prevState !== null &&
      this.persistMeta &&
      this.metaProgress !== null
    ) {
      attemptedMetaWriteInLaunch = true;
      this.cancelPendingMetaSave();
      this.metaSaveDirty = false;
      this.metaProgress = mergeMetaFromRun(this.metaProgress, prevState, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      const metaWrite = saveMetaProgress(this.metaProgress, undefined, undefined, {
        content: CONTENT_PACK,
      });
      if (metaWrite.ok) {
        this.hasSavedProgress = true;
        this.metaSaveFailed = false;
        if (this.runSaveFailed !== true) {
          this.saveWriteFailed = false;
          if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
            this.saveNotice = null;
          }
        }
      } else {
        this.metaSaveDirty = true;
        this.metaSaveFailed = true;
        this.saveWriteFailed = true;
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
      }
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
      nextSeed = (Math.floor(options.seedOverride) >>> 0) || 1;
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
    const freshRun = createRun(nextSeed, loadout);

    this.cancelPendingRunSave();
    this.runSaveDirty = false;
    this.baseCampOpen = false;
    this.openBaseCampOnCreate = false;
    this.lastRunPrevCodexCount = null;
    this.lastRunRelicsCollected = null;
    this.runState = freshRun;
    syncBrowserSeedQueryParam(freshRun.seed, { isPreview: this.isPreview });
    this.bossCoachDismissed = false;
    this.pactReplaceModal?.close();
    this.pactReplacedMemberName = null;
    this.pactConditionBlockedBinding = null;
    this.pactConditionBlockedTargetUid = null;
    this.pactFailedWhisperMode = 'none';
    this.exploreLeadSwapWhisper = null;
    this.suppressedEliteTrialWalkWhisper = null;
    this.exploreEmptyInteractWhisper = null;
    this.battleTargetLockWhisper = null;
    this.declinedEliteTrialKeys?.clear?.();
    this.activeBattleEncounterId = null;
    this.lastEncounterInitiatedBy = null;
    this.chasingTrails.clear();
    this.knownChasingEncounterIds?.clear?.();
    this.seedKnownRelicSynergyThresholdsFromState(freshRun);
    this.pendingNewChaseAlert = false;
    this.pactedEncounterIds.clear();
    this.selectedTargetIndex = 0;
    this.hasManualTargetSelection = false;
    this.foeTrailHpByUid.clear();
    this.foeTrailToneByUid.clear();
    this.foeTrailHoldRemainingSecByUid?.clear();
    this.hasActiveFoeTrail = false;
    this.clearBattleOutroState();
    this.playerGlideFrom = null;
    this.playerGlideTo = null;
    this.playerGlideElapsedSec = 0;
    this.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
    this.playerGlideLinear = false;
    this.playerGlideChained = false;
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
    this.clearBattleBackdropCache();
    this.pendingBattleBackdropPrebake = false;
    this.pendingBattleEntranceHudReveal = false;
    this.pendingBattleEntranceFeedbackFlush = false;
    this.pendingTerminalSettlementRedrawSplit = false;
    this.cancelPendingMetaSave();
    if (
      !attemptedMetaWriteInLaunch &&
      this.metaSaveDirty === true &&
      this.persistMeta &&
      this.metaProgress !== null
    ) {
      this.metaSaveDirty = false;
      const metaWrite = saveMetaProgress(this.metaProgress, undefined, undefined, {
        content: CONTENT_PACK,
      });
      if (metaWrite.ok) {
        this.hasSavedProgress = true;
        this.metaSaveFailed = false;
        if (this.runSaveFailed !== true) {
          this.saveWriteFailed = false;
          if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
            this.saveNotice = null;
          }
        }
      } else {
        this.metaSaveDirty = true;
        this.metaSaveFailed = true;
        this.saveWriteFailed = true;
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
      }
    } else if (!this.persistMeta) {
      this.metaSaveDirty = false;
    }
    this.releaseSettlementBackdropCanvas();
    this.invalidateSynergyHudBoundsCache(true);
    this.cancelDeferredFloorPrewarm();
    this.pendingFloorPrewarmSpecs = [];
    this.pendingFloorPrewarmIndex = 0;
    this.pendingBossPhasePrewarmCount = 0;
    lastResolvedBattleRef = null;
    lastResolvedBattleUnits = null;
    lastResolvedBattleSnap = null;
    this.clearTransientFloorAndBattleRefs();
    if (this.railSpriteCache != null) {
      try {
        for (const badgeCanvas of this.railSpriteCache.values()) {
          if (badgeCanvas != null) {
            zeroCanvasSafe(badgeCanvas);
          }
        }
      } finally {
        this.railSpriteCache.clear();
      }
    }
    if (this.bossRailSpriteCache != null) {
      try {
        for (const badgeCanvas of this.bossRailSpriteCache.values()) {
          if (badgeCanvas != null) {
            zeroCanvasSafe(badgeCanvas);
          }
        }
      } finally {
        this.bossRailSpriteCache.clear();
      }
    }
    this.prewarmedFloorTag = '';
    this.vfx.clear();
    this.audio?.stopAllSfx?.();
    this.bossStageDirector?.reset();
    this.clearPendingBossCeremonies();
    this.battleEntrance.reset();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.syncBattleEntranceSkipHint();
    this.battleEntranceExploreVm = null;
    this.battleEntranceExploreDungeonView = null;
    this.battleEntranceExploreSprites = [];
    this.lastSyncedBattleHudAlpha = 1;
    this.pendingBattleStartFeedback = null;
    this.clearHeldMovement();
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    this.hud?.clearSkillInspect?.();
    this.lastFlushedBattleCombatantSig = '';
    this.releaseFloorTransitionCaches(freshRun.floor);
    this.prewarmFloorAssets(this.isLiveRafLoopRunning());

    if (this.persistRun) {
      const runWrite = saveRunState(freshRun, undefined, undefined, {
        preRunBaseline: this.getRunPreRunBaseline(),
      });
      if (runWrite.ok) {
        this.hasSavedProgress = true;
        this.runSaveFailed = false;
        if (!this.metaSaveDirty && this.metaSaveFailed !== true) {
          this.saveWriteFailed = false;
        }
      } else {
        this.runSaveDirty = true;
        this.runSaveFailed = true;
        this.saveWriteFailed = true;
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
      }
    }
    if (!this.saveWriteFailed) {
      if (this.metaProtected || this.runProtected) {
        this.saveNotice = resolveBootSaveNotice(
          'none',
          this.metaProtected,
          this.runProtected,
          freshRun,
          this.persistRun,
        );
      } else if (
        this.saveNotice?.tone === 'saved' ||
        this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT
      ) {
        this.saveNotice = null;
      }
    }

    const effectiveMetaRuns = Math.max(
      meta?.runsAttempted ?? 0,
      wasTerminal || wasAwaitingBaseCampEmbark ? 1 : 0,
    );
    this.observeFunnelRunStart(freshRun, effectiveMetaRuns);

    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
    this.audio?.playRunRelightSfx?.();
    this.refreshViewModel();
    this.syncAmbience();
    this.requestStageRedraw(false);
  }

  private toggleCodex(): void {
    if (this.codexModal === null) {
      return;
    }
    if (this.codexModal.isOpen()) {
      this.codexModal.close();
      this.syncEliteTrialOverlay();
      this.syncHudModalOverlayVisibility();
      return;
    }
    if (
      this.chronicleModal?.isOpen() ||
      this.shrineOfferModal?.isOpen() ||
      this.hasPendingRewardOffer() ||
      this.sanctuaryModal?.isOpen() ||
      this.hasPendingSanctuaryOffer() ||
      this.vaultOfferModal?.isOpen() ||
      this.hasPendingVaultOffer() ||
      this.altarOfferModal?.isOpen() ||
      this.hasPendingAltarOffer() ||
      this.eliteTrialModal?.isOpen() ||
      this.hasPendingEliteTrialOffer() ||
      this.pactReplaceModal?.isOpen()
    ) {
      return;
    }
    this.dismissHudBattleActionPopovers();
    this.hud?.closeMixer?.();
    this.clearExploreAutoWalkPath();
    this.clearExploreHoverPreview();
    this.clearHeldMovement();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    this.cancelCodexIdlePrewarm();
    if (this.currentVm == null) {
      return;
    }
    this.codexModal.open(this.currentVm.codex);
    this.syncEliteTrialOverlay();
    this.syncHudModalOverlayVisibility();
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
  }

  private requestAttemptPact(options?: { readonly codexOnly?: boolean }): void {
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    if (this.isPreview || this.runState == null) {
      return;
    }
    const state = this.runState;
    const battle = state.battle ?? null;
    const party = state.party;
    const partyMembers = Array.isArray(party?.members) ? party.members : EMPTY_PARTY_MEMBERS;
    const partyActiveIndex = party?.activeIndex ?? -1;
    const partyMaxSize =
      typeof party?.maxSize === 'number' && Number.isFinite(party.maxSize) && party.maxSize >= 1
        ? Math.floor(party.maxSize)
        : 3;
    const activeMember = partyMembers[partyActiveIndex];
    const validPartyCount = partyMembers.filter((m) => m != null).length;
    const livingTargetIdx =
      battle !== null
        ? (() => {
            const selectedIdx = this.resolveSelectedTargetIndex(this.currentVm?.battle ?? null);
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
    const isFullParty = validPartyCount >= partyMaxSize;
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
    const rawBindingView = this.currentVm?.battle?.binding ?? null;
    const bindingMatchesTarget =
      rawBindingView !== null &&
      (targetEnemy === null || rawBindingView.targetInstanceId === targetEnemy.uid);
    const bindingView = bindingMatchesTarget ? rawBindingView : null;
    const foeView =
      targetEnemy !== null
        ? (this.currentVm?.battle?.foes?.find((f) => f != null && f.instanceId === targetEnemy.uid) ??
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
      this.pactReplaceModal != null &&
      typeof this.pactReplaceModal.open === 'function' &&
      shouldOpenPactReplaceModal({
        isPreview: this.isPreview,
        phase: state.phase,
        partySize: validPartyCount,
        partyMaxSize,
        hasLivingActiveMember: activeMember != null && activeMember.hp > 0,
        hasLivingEnemy: livingTargetIdx >= 0,
        pactConditionMet,
        pactAttempts: battle.pactAttempts,
        maxPactAttempts: battle.maxPactAttempts,
      });

    if (
      !openPicker ||
      battle === null ||
      this.pactReplaceModal == null ||
      typeof this.pactReplaceModal.open !== 'function'
    ) {
      this.dispatch(
        livingTargetIdx >= 0
          ? { type: 'attempt_pact', targetIndex: livingTargetIdx }
          : { type: 'attempt_pact' },
      );
      return;
    }

    const targetView = foeView ?? this.currentVm?.battle?.foes?.[livingTargetIdx] ?? null;
    const partyViews = Array.isArray(this.currentVm?.party)
      ? this.currentVm.party
      : EMPTY_PARTY_MEMBERS;
    const activeIdx = partyActiveIndex;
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
      resolvedTargetSpeciesId.length > 0 &&
      this.currentVm?.codex != null &&
      Array.isArray(this.currentVm.codex.entries)
        ? this.currentVm.codex.entries.find((e) => e != null && e.speciesId === resolvedTargetSpeciesId)
        : undefined;
    const targetAlreadyInCodex =
      codexTargetEntry !== undefined ? codexTargetEntry.boundCount > 0 : undefined;

    this.dismissHudBattleActionPopovers();
    this.hud?.closeMixer?.();
    this.clearHeldMovement();
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    if (this.pactReplaceModal == null || typeof this.pactReplaceModal.open !== 'function') {
      return;
    }
    this.pactReplaceModal.open({
      targetIndex: livingTargetIdx,
      targetName,
      ...(targetView !== null
        ? {
            targetSpeciesId: targetView.speciesId,
            targetClan: targetView.clan,
            targetElement: targetView.element,
            targetIsBoss: targetView.isBoss === true,
            ...(Array.isArray(targetView.affixes) && targetView.affixes.length > 0
              ? {
                  targetAffixIds: targetView.affixes
                    .slice(0, 16)
                    .map((a) => (a != null && typeof a.id === 'string' ? a.id : ''))
                    .filter((id) => id.length > 0),
                }
              : {}),
          }
        : {}),
      ...(targetAlreadyInCodex !== undefined ? { targetAlreadyInCodex } : {}),
      chancePct,
      slots,
      recommendedSlotIndex,
    });
    this.syncHudModalOverlayVisibility();
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
  }

  private clearHeldMovement(): void {
    const hadHeldMove = Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0;
    if (hadHeldMove) {
      this.heldMoveDirs.length = 0;
    }
    this.heldMoveCooldownSec = 0;
    this.pendingPostBattleExitMoveDir = null;
    this.clearExploreAutoWalkPath();
    this.clearExploreHoverPreview();
    if (
      hadHeldMove &&
      this.runSaveDirty === true &&
      this.runSaveFailed !== true &&
      this.saveWriteFailed !== true &&
      this.persistRun === true &&
      this.cleanedUp !== true &&
      this.runState != null &&
      this.runState.phase === 'explore' &&
      typeof this.scheduleDebouncedRunSave === 'function'
    ) {
      this.scheduleDebouncedRunSave();
    }
    if (
      (hadHeldMove || !Array.isArray(this.heldMoveDirs)) &&
      this.metaSaveFailed !== true &&
      this.saveWriteFailed !== true &&
      typeof this.rearmDeferredMetaSaveIfNeeded === 'function'
    ) {
      this.rearmDeferredMetaSaveIfNeeded();
    }
  }

  private getCurrentPlayerVisualPos(fallback: Point): Point2D {
    const out = this.scratchPlayerVisualPos ?? { x: fallback.x, y: fallback.y };
    if (this.playerGlideFrom != null && this.playerGlideTo != null) {
      if (
        !Number.isFinite(this.playerGlideFrom.x) ||
        !Number.isFinite(this.playerGlideFrom.y) ||
        !Number.isFinite(this.playerGlideTo.x) ||
        !Number.isFinite(this.playerGlideTo.y)
      ) {
        out.x = fallback.x;
        out.y = fallback.y;
        return out;
      }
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
    const moveKey = resolveExploreMoveKey(event.code, event.key);
    if (moveKey === null) {
      return;
    }
    if (!Array.isArray(this.heldMoveDirs)) {
      return;
    }
    const idx = this.heldMoveDirs.findIndex((entry) => entry.code === moveKey.code);
    const removedHeldDir = idx >= 0;
    if (removedHeldDir) {
      this.heldMoveDirs.splice(idx, 1);
    }
    if (
      removedHeldDir &&
      this.heldMoveDirs.length === 0 &&
      this.runSaveDirty &&
      this.runSaveFailed !== true &&
      this.saveWriteFailed !== true &&
      this.persistRun &&
      !this.cleanedUp &&
      this.runState !== null &&
      this.runState.phase === 'explore'
    ) {
      this.scheduleDebouncedRunSave();
    }
    if (
      removedHeldDir &&
      this.heldMoveDirs.length === 0 &&
      this.metaSaveFailed !== true &&
      this.saveWriteFailed !== true &&
      typeof this.rearmDeferredMetaSaveIfNeeded === 'function'
    ) {
      this.rearmDeferredMetaSaveIfNeeded();
    }
  }

  private readCurrentAudioPreferences(): AudioPreferences {
    let fallback: AudioPreferences | null = null;
    const getFallback = (): AudioPreferences => {
      if (fallback === null) {
        fallback = this.isPreview
          ? DEFAULT_AUDIO_PREFERENCES
          : resolveInitialAudioPreferences();
      }
      return fallback;
    };
    const muted = this.audio?.isMuted?.();
    const masterVolume = this.audio?.getMasterVolume?.();
    const sfxVolume = this.audio?.getSfxVolume?.();
    const ambienceVolume = this.audio?.getAmbienceVolume?.();
    return {
      muted: typeof muted === 'boolean' ? muted : getFallback().muted,
      masterVolume:
        typeof masterVolume === 'number' && Number.isFinite(masterVolume)
          ? masterVolume
          : getFallback().masterVolume,
      sfxVolume:
        typeof sfxVolume === 'number' && Number.isFinite(sfxVolume)
          ? sfxVolume
          : getFallback().sfxVolume,
      ambienceVolume:
        typeof ambienceVolume === 'number' && Number.isFinite(ambienceVolume)
          ? ambienceVolume
          : getFallback().ambienceVolume,
    };
  }

  private persistAudioPreferences(): void {
    if (this.isPreview) {
      return;
    }
    const muted = this.audio?.isMuted?.();
    const masterVolume = this.audio?.getMasterVolume?.();
    const sfxVolume = this.audio?.getSfxVolume?.();
    const ambienceVolume = this.audio?.getAmbienceVolume?.();
    const hasMuted = typeof muted === 'boolean';
    const hasMaster = typeof masterVolume === 'number' && Number.isFinite(masterVolume);
    const hasSfx = typeof sfxVolume === 'number' && Number.isFinite(sfxVolume);
    const hasAmbience = typeof ambienceVolume === 'number' && Number.isFinite(ambienceVolume);
    if (!hasMuted && !hasMaster && !hasSfx && !hasAmbience) {
      return;
    }
    saveStoredAudioPreferences({
      ...(hasMuted ? { muted } : {}),
      ...(hasMaster ? { masterVolume } : {}),
      ...(hasSfx ? { sfxVolume } : {}),
      ...(hasAmbience ? { ambienceVolume } : {}),
    });
  }

  private cancelPendingAudioPreferencesPersist(): void {
    if (this.pendingAudioPrefsTimer !== null) {
      clearTimeout(this.pendingAudioPrefsTimer);
      this.pendingAudioPrefsTimer = null;
    }
  }

  private scheduleDebouncedAudioPreferencesPersist(): void {
    if (this.isPreview || this.cleanedUp) {
      return;
    }
    this.audioPrefsDirty = true;
    this.cancelPendingAudioPreferencesPersist();
    this.pendingAudioPrefsTimer = setTimeout(() => {
      this.pendingAudioPrefsTimer = null;
      if (this.cleanedUp || !this.audioPrefsDirty) {
        return;
      }
      this.audioPrefsDirty = false;
      this.persistAudioPreferences();
    }, 150);
  }

  private flushPendingAudioPreferences(): void {
    this.cancelPendingAudioPreferencesPersist();
    if (!this.audioPrefsDirty) {
      return;
    }
    this.audioPrefsDirty = false;
    this.persistAudioPreferences();
  }

  private toggleMute(): void {
    this.cancelPendingAudioPreferencesPersist();
    this.audioPrefsDirty = false;
    const muted = this.audio?.toggleMuted?.() ?? false;
    this.persistAudioPreferences();
    if (!muted) {
      this.syncAmbience();
      this.audio?.playCue?.('ui-click', { variant: 'focus' });
    }
    this.refreshAudioViewModel();
  }

  private setMasterVolume(volume: number, deferPersist = false): void {
    if (typeof volume !== 'number' || !Number.isFinite(volume)) {
      return;
    }
    const clamped = Math.max(0, Math.min(1, volume));
    const wasUnlocked = this.audio?.isUnlocked?.() ?? false;
    this.unlockAudioIfNeeded();
    const prev = this.audio?.getMasterVolume?.();
    if (typeof prev === 'number' && Number.isFinite(prev) && Math.abs(prev - clamped) <= 1e-6) {
      this.audio?.setMasterVolume?.(clamped);
      if (!deferPersist && this.audioPrefsDirty) {
        this.flushPendingAudioPreferences();
      }
      if (!wasUnlocked && (this.audio?.isUnlocked?.() ?? false)) {
        this.refreshAudioViewModel();
      }
      return;
    }
    this.audio?.setMasterVolume?.(clamped);
    if (deferPersist && clamped > 0 && !this.cleanedUp) {
      this.audio?.playMixerAuditionSfx?.({ channel: 'master', normalizedLevel: clamped });
    }
    if (deferPersist) {
      this.scheduleDebouncedAudioPreferencesPersist();
    } else {
      this.cancelPendingAudioPreferencesPersist();
      this.audioPrefsDirty = false;
      this.persistAudioPreferences();
    }
    this.refreshAudioViewModel();
  }

  private setSfxVolume(volume: number, deferPersist = false): void {
    if (typeof volume !== 'number' || !Number.isFinite(volume)) {
      return;
    }
    const clamped = Math.max(0, Math.min(1, volume));
    const wasUnlocked = this.audio?.isUnlocked?.() ?? false;
    this.unlockAudioIfNeeded();
    const prev = this.audio?.getSfxVolume?.();
    if (typeof prev === 'number' && Number.isFinite(prev) && Math.abs(prev - clamped) <= 1e-6) {
      this.audio?.setSfxVolume?.(clamped);
      if (!deferPersist && this.audioPrefsDirty) {
        this.flushPendingAudioPreferences();
      }
      if (!wasUnlocked && (this.audio?.isUnlocked?.() ?? false)) {
        this.refreshAudioViewModel();
      }
      return;
    }
    this.audio?.setSfxVolume?.(clamped);
    if (deferPersist && clamped > 0 && !this.cleanedUp) {
      this.audio?.playMixerAuditionSfx?.({ channel: 'sfx', normalizedLevel: clamped });
    }
    if (deferPersist) {
      this.scheduleDebouncedAudioPreferencesPersist();
    } else {
      this.cancelPendingAudioPreferencesPersist();
      this.audioPrefsDirty = false;
      this.persistAudioPreferences();
    }
    this.refreshAudioViewModel();
  }

  private setAmbienceVolume(volume: number, deferPersist = false): void {
    if (typeof volume !== 'number' || !Number.isFinite(volume)) {
      return;
    }
    const clamped = Math.max(0, Math.min(1, volume));
    const wasUnlocked = this.audio?.isUnlocked?.() ?? false;
    this.unlockAudioIfNeeded();
    const prev = this.audio?.getAmbienceVolume?.();
    if (typeof prev === 'number' && Number.isFinite(prev) && Math.abs(prev - clamped) <= 1e-6) {
      this.audio?.setAmbienceVolume?.(clamped);
      if (!deferPersist && this.audioPrefsDirty) {
        this.flushPendingAudioPreferences();
      }
      if (!wasUnlocked && (this.audio?.isUnlocked?.() ?? false)) {
        this.refreshAudioViewModel();
      }
      return;
    }
    this.audio?.setAmbienceVolume?.(clamped);
    if (deferPersist) {
      this.scheduleDebouncedAudioPreferencesPersist();
    } else {
      this.cancelPendingAudioPreferencesPersist();
      this.audioPrefsDirty = false;
      this.persistAudioPreferences();
    }
    this.refreshAudioViewModel();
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
    if (isEditableTarget(event.target) || isEditableTarget(getActiveElementSafe())) {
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
        if (event.repeat && resolveExploreMoveKey(event.code, event.key) !== null) {
          event.preventDefault();
        }
        return;
      }
      if (event.code === 'Escape') {
        event.preventDefault();
        this.clearBufferedAndArmBossSkipGuard();
        this.skipBattleEntrance();
        return;
      }
      if (
        event.code === 'Space' ||
        event.code === 'Enter' ||
        event.code === 'NumpadEnter'
      ) {
        event.preventDefault();
        if (this.shouldBufferConfirmKeyDuringBattleEntrance()) {
          this.handleLockedBattleEntranceBufferedAction({
            kind: 'skill',
            skillIndex: this.currentVm?.battle?.activeSkills?.[0]?.skillIndex ?? 0,
          });
        } else {
          this.clearBufferedAndArmBossSkipGuard();
          this.skipBattleEntrance();
        }
        return;
      }
      if (event.code === 'Tab' || event.code === 'KeyQ') {
        const prevPhase = this.battleEntrance.getSnapshot().phase;
        if (shouldForwardTargetCycleAfterEntranceSkip(prevPhase)) {
          event.preventDefault();
          this.clearBufferedAndArmBossSkipGuard();
          this.skipBattleEntrance();
          if (
            !this.isPreview &&
            !this.isAnyModalOrPendingChoiceOpen() &&
            this.runState?.phase === 'battle' &&
            this.runState.battle !== null
          ) {
            this.cycleBattleTarget(true);
          }
          return;
        }
      }
      const isPactPopoverKey =
        event.code === 'KeyB' ||
        ((typeof event.code !== 'string' || event.code.length === 0) &&
          typeof event.key === 'string' &&
          event.key.toLowerCase() === 'b');
      const isTargetPopoverKey =
        event.code === 'KeyT' ||
        ((typeof event.code !== 'string' || event.code.length === 0) &&
          typeof event.key === 'string' &&
          event.key.toLowerCase() === 't');
      if (
        (isPactPopoverKey || isTargetPopoverKey) &&
        !event.shiftKey &&
        !isInteractiveKeyTarget(event.target) &&
        !isInteractiveKeyTarget(getActiveElementSafe()) &&
        !this.isPreview &&
        !this.isAnyModalOrPendingChoiceOpen() &&
        this.runState?.phase === 'battle' &&
        this.runState.battle !== null
      ) {
        const prevPhase =
          typeof this.battleEntrance?.getSnapshot === 'function'
            ? this.battleEntrance.getSnapshot().phase
            : 'idle';
        const popoverKind = isPactPopoverKey ? 'pact' : 'target';
        if (
          shouldForwardTargetCycleAfterEntranceSkip(prevPhase) &&
          this.hud?.canToggleBattlePopoverAfterEntranceSkip?.(popoverKind) === true
        ) {
          event.preventDefault();
          this.clearBufferedAndArmBossSkipGuard();
          this.skipBattleEntrance();
          if (isPactPopoverKey) {
            this.hud?.togglePactPopover?.();
          } else {
            this.hud?.toggleTargetPopover?.();
          }
          return;
        }
      }
      const bufferedAction = this.resolveBufferedBattleEntranceAction(
        event.code,
        event.shiftKey === true,
      );
      if (bufferedAction !== null) {
        event.preventDefault();
        this.handleLockedBattleEntranceBufferedAction(bufferedAction);
        return;
      }
      // [R102-Play-1]: Ignore exploration movement inertia (Arrow/WASD) and unrelated
      // non-battle/non-skip keys (e.g. KeyM/KeyX/KeyZ) while battle entrance is locked
      // so accidental taps never abort normal or Boss entrance ceremonies or leak downstream.
      if (resolveExploreMoveKey(event.code, event.key) !== null) {
        event.preventDefault();
      }
      return;
    }

    const codexOpen = this.codexModal?.isOpen?.() === true;
    const chronicleOpen = this.chronicleModal?.isOpen?.() === true;
    const settlementOpen = this.settlementOverlay?.isOpen?.() === true;
    const shrineOfferModalOpen = this.shrineOfferModal?.isOpen?.() === true;
    const shrineOfferOpen = shrineOfferModalOpen || this.hasPendingRewardOffer();
    const sanctuaryModalOpen = this.sanctuaryModal?.isOpen?.() === true;
    const vaultModalOpen = this.vaultOfferModal?.isOpen?.() === true;
    const sanctuaryOpen = sanctuaryModalOpen || this.hasPendingSanctuaryOffer();
    const vaultOpen = vaultModalOpen || this.hasPendingVaultOffer();
    const pactReplaceOpen = this.pactReplaceModal?.isOpen?.() === true;
    const higherNonPactOverlayOpen =
      codexOpen || chronicleOpen || settlementOpen || this.isBaseCampBlocking();
    const higherOverlayOpen = higherNonPactOverlayOpen || pactReplaceOpen;
    const altarModalOpen = this.altarOfferModal?.isOpen?.() === true;
    const altarOpen = altarModalOpen || this.hasPendingAltarOffer();
    const eliteTrialOpen =
      this.eliteTrialModal?.isOpen?.() === true || this.hasPendingEliteTrialOffer();

    if (event.code === 'KeyM' && !event.repeat && !this.isAnyModalOrPendingChoiceOpen()) {
      event.preventDefault();
      this.toggleMute();
      return;
    }
    const isInteractiveTarget = isInteractiveKeyTarget(event.target);

    const isKeyC = event.code === 'KeyC' || (typeof event.key === 'string' && event.key.toLowerCase() === 'c');

    // [QA-Scene-ExploreModalKeyOrder]: Match src/sim/index.ts drainable priority —
    // pendingBattleReward / pendingShrineOffer (choose_reward) blocks choose_vault, choose_sanctuary,
    // choose_altar, and choose_elite_trial until drained, so reward shortcuts MUST run first.
    if (shrineOfferOpen && !higherOverlayOpen) {
      this.clearHeldMovement();
      if (isKeyC) {
        event.preventDefault();
        return;
      }
      const optionCount = this.currentVm?.shrineOffer?.options?.length ?? 0;
      if (shrineOfferModalOpen && !event.repeat && !this.isPreview) {
        if ((event.code === 'Digit1' || event.code === 'Numpad1') && optionCount >= 1) {
          event.preventDefault();
          this.audio?.playCue?.('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_reward', optionIndex: 0 });
          return;
        }
        if ((event.code === 'Digit2' || event.code === 'Numpad2') && optionCount >= 2) {
          event.preventDefault();
          this.audio?.playCue?.('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_reward', optionIndex: 1 });
          return;
        }
        if ((event.code === 'Digit3' || event.code === 'Numpad3') && optionCount >= 3) {
          event.preventDefault();
          this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
          this.audio?.playCue?.('ui-click', { variant: 'focus' });
          this.suppressNextRewardSkipClick = true;
          try {
            this.dispatch({ type: 'choose_reward', optionIndex: -1 });
          } finally {
            this.suppressNextRewardSkipClick = false;
          }
          return;
        }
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

    if ((altarOpen || eliteTrialOpen) && !higherOverlayOpen) {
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

    if (vaultOpen && !higherOverlayOpen) {
      this.clearHeldMovement();
      if (isKeyC) {
        event.preventDefault();
        return;
      }
      if (vaultModalOpen && !event.repeat && !this.isPreview) {
        if (event.code === 'Digit1' || event.code === 'Numpad1') {
          event.preventDefault();
          this.audio?.playCue?.('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_vault', choice: 'plunder' });
          return;
        }
        if (event.code === 'Digit2' || event.code === 'Numpad2') {
          event.preventDefault();
          this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
          this.audio?.playCue?.('ui-click', { variant: 'focus' });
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

    if (sanctuaryOpen && !higherOverlayOpen) {
      this.clearHeldMovement();
      if (isKeyC) {
        event.preventDefault();
        return;
      }
      if (sanctuaryModalOpen && !event.repeat && !this.isPreview) {
        if (event.code === 'Digit1' || event.code === 'Numpad1') {
          event.preventDefault();
          this.audio?.playCue?.('ui-click', { variant: 'confirm' });
          this.dispatch({ type: 'choose_sanctuary', choice: 'kindle' });
          return;
        }
        if (event.code === 'Digit2' || event.code === 'Numpad2') {
          event.preventDefault();
          this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
          this.audio?.playCue?.('ui-click', { variant: 'focus' });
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

    if (pactReplaceOpen && !higherNonPactOverlayOpen) {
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
      resolveExploreConfirmOutroAction(event.code, event.key) !== null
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
      this.dismissActiveBattleEntranceOnAction();
      if (
        !this.isPreview &&
        this.hasActiveBattleOutro() &&
        this.runState?.phase === 'explore' &&
        !this.isAnyModalOrPendingChoiceOpen()
      ) {
        this.dismissActiveBattleOutroInPlace(true);
      }
      this.stageDirty = true;
      return;
    }

    if (this.isPreview) {
      return;
    }

    if (this.battleOutroRemainingSec > 0) {
      const outroDecision = resolveBattleOutroKeyPress(
        this.runState?.phase,
        event.repeat === true,
        this.isBattleEntranceInputLocked(),
        this.isAnyModalOrPendingChoiceOpen(),
        this.battleOutroElapsedSec,
        Boolean(this.reducedMotion),
        event.code,
        event.key,
        isBattleOutroBlockedKey,
        hasUsableExploreInteractTargetAtPlayer(this.runState),
      );
      if (outroDecision !== null) {
        event.preventDefault?.();
        if (outroDecision === 'dismiss') {
          this.dismissActiveBattleOutroInPlace();
        } else if (outroDecision === 'interact') {
          this.dispatch({ type: 'interact' }, false, 0);
        }
        return;
      }
    }

    const exploreAction = resolveExploreMoveOrInteractAction(event.code, event.key);
    if (
      exploreAction !== null &&
      canFastFinishBattleOutroForExploreMove({
        isPreview: Boolean(this.isPreview),
        phase: this.runState?.phase,
        isRepeat: false,
        isBattleEntranceLocked: this.isBattleEntranceInputLocked(),
        isAnyModalOrPendingChoiceOpen: this.isAnyModalOrPendingChoiceOpen(),
      })
    ) {
      event.preventDefault?.();
      // Ignore OS key-repeat events entirely; continuous walk is paced smoothly inside update()
      if (event.repeat) {
        return;
      }
      if (exploreAction.kind === 'interact') {
        this.dispatch({ type: 'interact' }, false, 0);
        return;
      }
      if (Array.isArray(this.heldMoveDirs)) {
        const existingIdx = this.heldMoveDirs.findIndex(
          (entry) => entry.code === exploreAction.code,
        );
        if (existingIdx >= 0) {
          this.heldMoveDirs.splice(existingIdx, 1);
        }
        this.heldMoveDirs.push({ code: exploreAction.code, dir: exploreAction.dir });
      }
      this.heldMoveCooldownSec = HOLD_MOVE_INTERVAL_SEC;
      this.dispatch({ type: 'move', dir: exploreAction.dir }, false, 0);
      return;
    }

    if (
      exploreAction !== null &&
      canBufferPostBattleExitMove({
        isPreview: Boolean(this.isPreview),
        phase: this.runState?.phase,
        hasActiveBattle: this.runState?.battle != null,
        isRepeat: event.repeat === true,
        isBattleEntranceLocked: this.isBattleEntranceInputLocked(),
        isAnyModalOrPendingChoiceOpen: this.isAnyModalOrPendingChoiceOpen(),
        hasQueuedBattleExitAction:
          (this.deferredBattleTurnAction != null &&
            this.deferredBattleTurnAction.kind !== 'switch') ||
          (this.bufferedBattleEntranceAction != null &&
            this.bufferedBattleEntranceAction.kind !== 'tab' &&
            this.bufferedBattleEntranceAction.kind !== 'switch'),
      })
    ) {
      event.preventDefault?.();
      this.pendingPostBattleExitMoveDir =
        exploreAction.kind === 'interact' ? 'interact' : exploreAction.dir;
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
      const hasSkills = (this.currentVm?.battle?.activeSkills?.length ?? 0) > 0;
      this.hud?.cycleSkillInspect?.();
      if (hasSkills) {
        this.audio?.playCue?.('ui-click', { variant: 'focus' });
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
        if (this.tryHandleSameFrameEntranceBattleAction({ kind: 'tab' })) {
          return;
        }
        this.cycleBattleTarget();
      }
      return;
    }

    const input = this.mapKeyToInput(event.code, event.repeat);
    if (input !== null) {
      event.preventDefault?.();
      if (input.type === 'attempt_pact') {
        const pactAction: BufferedBattleEntranceAction =
          event.shiftKey === true ? { kind: 'pact', codexOnly: true } : { kind: 'pact' };
        if (this.tryHandleSameFrameEntranceBattleAction(pactAction)) {
          return;
        }
        this.dispatchOrDeferInteractiveBattleAction(pactAction);
        return;
      }
      if (input.type === 'restart') {
        this.handleRestartRequest(input.seed);
        return;
      }
      if (this.runState?.phase === 'battle' && this.runState.battle !== null) {
        if (input.type === 'use_skill') {
          const skillAction: BufferedBattleEntranceAction = {
            kind: 'skill',
            skillIndex: input.skillIndex,
          };
          if (this.tryHandleSameFrameEntranceBattleAction(skillAction)) {
            return;
          }
          this.dispatchOrDeferInteractiveBattleAction(skillAction);
          return;
        }
        if (input.type === 'switch_active') {
          const switchAction: BufferedBattleEntranceAction = {
            kind: 'switch',
            memberIndex: input.memberIndex,
          };
          if (this.tryHandleSameFrameEntranceBattleAction(switchAction)) {
            return;
          }
          this.dispatchOrDeferInteractiveBattleAction(switchAction);
          return;
        }
        if (input.type === 'flee') {
          if (this.tryHandleSameFrameEntranceBattleAction({ kind: 'flee' })) {
            return;
          }
          this.dismissActiveBattleEntranceOnAction(false);
          this.clearDeferredBattleTurnAction(true);
          this.dismissHudBattleActionPopovers();
          this.dispatch(input, event.repeat);
          return;
        }
      }
      this.dispatch(input, event.repeat);
    }
  }

  private isBaseCampBlocking(): boolean {
    return this.baseCampOpen || this.baseCampOverlay?.isOpen?.() === true;
  }

  private hasPendingRewardOffer(): boolean {
    return (
      this.runState?.pendingShrineOffer != null ||
      (this.runState?.battleRewardMode === true && this.runState.pendingBattleReward != null)
    );
  }

  private hasPendingSanctuaryOffer(state: RunState | null = this.runState): boolean {
    return (
      state != null &&
      state.phase === 'explore' &&
      state.sanctuaryMode === true &&
      typeof state.pendingSanctuaryId === 'string' &&
      state.pendingSanctuaryId.trim().length > 0
    );
  }

  private hasPendingVaultOffer(state: RunState | null = this.runState): boolean {
    return (
      state != null &&
      state.phase === 'explore' &&
      state.vaultMode === true &&
      typeof state.pendingVaultId === 'string' &&
      state.pendingVaultId.trim().length > 0
    );
  }

  private hasPendingAltarOffer(): boolean {
    return (
      this.runState != null &&
      this.runState.phase === 'explore' &&
      this.runState.altarMode === true &&
      typeof this.runState.pendingAltarId === 'string' &&
      this.runState.pendingAltarId.trim().length > 0
    );
  }

  public handleAltarOfferChoice(choice: AltarChoice): void {
    this.unlockAudioIfNeeded();
    const hasPendingReward =
      typeof this.hasPendingRewardOffer === 'function'
        ? this.hasPendingRewardOffer()
        : this.runState?.pendingShrineOffer != null ||
          (this.runState?.battleRewardMode === true && this.runState.pendingBattleReward != null);
    if (
      this.isPreview ||
      this.runState === null ||
      this.isBaseCampBlocking() ||
      this.codexModal?.isOpen?.() === true ||
      typeof this.chronicleModal?.isOpen === 'function' && this.chronicleModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen?.() === true ||
      this.pactReplaceModal?.isOpen?.() === true ||
      this.shrineOfferModal?.isOpen?.() === true ||
      hasPendingReward ||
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
      this.runState != null &&
      this.runState.phase === 'explore' &&
      this.runState.eliteTrialMode === true &&
      typeof this.runState.pendingEliteTrialId === 'string' &&
      this.runState.pendingEliteTrialId.trim().length > 0
    );
  }

  public handleEliteTrialChoice(choice: EliteTrialChoice): void {
    this.unlockAudioIfNeeded();
    const hasPendingReward =
      typeof this.hasPendingRewardOffer === 'function'
        ? this.hasPendingRewardOffer()
        : this.runState?.pendingShrineOffer != null ||
          (this.runState?.battleRewardMode === true && this.runState.pendingBattleReward != null);
    if (
      this.isPreview ||
      this.runState === null ||
      this.isBaseCampBlocking() ||
      this.codexModal?.isOpen?.() === true ||
      typeof this.chronicleModal?.isOpen === 'function' && this.chronicleModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen?.() === true ||
      this.pactReplaceModal?.isOpen?.() === true ||
      this.shrineOfferModal?.isOpen?.() === true ||
      hasPendingReward ||
      !this.hasPendingEliteTrialOffer()
    ) {
      return;
    }
    if (choice !== 'accept' && choice !== 'leave') {
      return;
    }
    this.audio?.playCue?.('ui-click', { variant: choice === 'leave' ? 'focus' : 'confirm' });
    if (choice === 'leave') {
      this.suppressNextEliteTrialLeaveClick = true;
    }
    try {
      this.dispatch({ type: 'choose_elite_trial', choice });
    } finally {
      this.suppressNextEliteTrialLeaveClick = false;
    }
  }

  private isAnyModalOrPendingChoiceOpen(): boolean {
    return (
      this.codexModal?.isOpen?.() === true ||
      this.chronicleModal?.isOpen?.() === true ||
      this.shrineOfferModal?.isOpen?.() === true ||
      this.sanctuaryModal?.isOpen?.() === true ||
      this.vaultOfferModal?.isOpen?.() === true ||
      this.altarOfferModal?.isOpen?.() === true ||
      this.eliteTrialModal?.isOpen?.() === true ||
      this.settlementOverlay?.isOpen?.() === true ||
      this.isBaseCampBlocking() ||
      this.pactReplaceModal?.isOpen?.() === true ||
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
          selectedTargetIndex: this.resolveSelectedTargetIndex(this.currentVm?.battle ?? null),
          hasManualTargetSelection: this.hasManualTargetSelection,
        });
        return {
          type: 'use_skill',
          skillIndex: slot?.skillIndex ?? fallbackIndex,
          ...(targetIndex !== undefined ? { targetIndex } : {}),
        };
      };
      if (code === 'Space' || code === 'Enter' || code === 'NumpadEnter' || code === 'KeyJ') {
        return buildSkillInput(this.currentVm?.battle?.activeSkills?.[0], 0);
      }
      if (code === 'KeyK') {
        const activeSkills = this.currentVm?.battle?.activeSkills;
        if (activeSkills !== undefined) {
          const second = activeSkills[1];
          return second !== undefined ? buildSkillInput(second, second.skillIndex) : null;
        }
        return buildSkillInput(undefined, 1);
      }
      if (code === 'KeyL') {
        const third = this.currentVm?.battle?.activeSkills?.[2];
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
    if (exploreActionAllowed && (code === 'KeyE' || code === 'Enter' || code === 'NumpadEnter')) {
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
          ...(this.runState != null
            ? {
                activeIndex: this.runState.party?.activeIndex ?? -1,
                members: Array.isArray(this.runState.party?.members)
                  ? this.runState.party.members
                  : EMPTY_PARTY_MEMBERS,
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
    if (Array.isArray(this.pendingDelayedBossAudio)) {
      this.pendingDelayedBossAudio.length = 0;
    }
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

  private scheduleDelayedBossAudio(
    delaySec: number,
    rescheduleAudio: (nextDelaySec: number) => void,
  ): void {
    if (!Number.isFinite(delaySec) || delaySec <= 0.02 + 1e-6) {
      return;
    }
    if (!Array.isArray(this.pendingDelayedBossAudio)) {
      return;
    }
    if (this.pendingDelayedBossAudio.length >= MAX_PENDING_BOSS_CEREMONIES) {
      this.pendingDelayedBossAudio.shift();
    }
    this.pendingDelayedBossAudio.push({
      remainingSec: Math.min(0.85, delaySec),
      rescheduleAudio,
    });
  }

  private scheduleBossCeremony(
    delayMs: number,
    run: () => void,
    options?: {
      readonly isVictoryCeremony?: boolean;
      readonly audioCue?: SfxCueId;
      readonly audioElement?: ElementId;
      readonly audioDelaySec?: number;
      readonly rescheduleAudio?: (delaySec: number) => void;
    },
  ): void {
    if (!Number.isFinite(delayMs) || delayMs <= 0) {
      run();
      return;
    }
    const delaySec = Math.min(1.2, delayMs / 1000);
    if (this.pendingBossCeremonies.length >= MAX_PENDING_BOSS_CEREMONIES) {
      this.pendingBossCeremonies.shift();
    }
    const hasReschedulableAudio =
      options?.audioCue !== undefined || options?.rescheduleAudio !== undefined;
    const audioRemainingSec = hasReschedulableAudio
      ? options?.audioDelaySec !== undefined && Number.isFinite(options.audioDelaySec)
        ? Math.max(0, options.audioDelaySec)
        : Math.min(0.85, delaySec)
      : undefined;
    this.pendingBossCeremonies.push({
      remainingSec: delaySec,
      run,
      ...(options?.isVictoryCeremony === true ? { isVictoryCeremony: true } : {}),
      ...(options?.audioCue !== undefined ? { audioCue: options.audioCue } : {}),
      ...(options?.audioElement !== undefined ? { audioElement: options.audioElement } : {}),
      ...(audioRemainingSec !== undefined ? { audioRemainingSec } : {}),
      ...(options?.rescheduleAudio !== undefined
        ? { rescheduleAudio: options.rescheduleAudio }
        : {}),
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
    this.battleOutroElapsedSec = 0;
    this.boundOutroConvergeRemainingSec = 0;
    this.battleOutroHideFoePlate = false;
    this.battleOutroNonStagedPact = false;
    this.boundOutroUnitIds?.clear?.();
    this.foeTrailHpByUid?.clear?.();
    this.foeTrailToneByUid?.clear?.();
    this.foeTrailHoldRemainingSecByUid?.clear();
    this.hasActiveFoeTrail = false;
  }

  private dismissActiveBattleOutroInPlace(escapeOnly = false): void {
    const preserve =
      escapeOnly ||
      shouldPreserveBossVictoryOnOutroDismiss(
        this.pendingBossCeremonies,
        this.runState?.lastEvents,
        this.battleOutroView?.bossStage,
      );
    this.clearBattleOutroState(preserve ? 'flush' : 'clear');
    if (!preserve) {
      this.bossStageDirector?.reset?.();
      this.audio?.stopAllSfx?.();
    }
    this.vfx?.clear?.();
    this.refreshViewModel();
    this.stageDirty = true;
  }

  private hasActiveBattleOutro(): boolean {
    return hasActiveBattleOutroState(
      this.battleOutroRemainingSec,
      this.battleOutroView != null,
    );
  }

  private canDispatchQueuedPostBattleExitMove(): boolean {
    return canFastFinishBattleOutroForExploreMove({
      isPreview: this.isPreview === true,
      phase: this.runState?.phase,
      isRepeat: false,
      isBattleEntranceLocked: this.isBattleEntranceInputLocked(),
      isAnyModalOrPendingChoiceOpen: this.isAnyModalOrPendingChoiceOpen(),
    });
  }

  private dispatchQueuedPostBattleExitMove(
    dir: Direction | 'interact' | null | undefined,
  ): void {
    const inp = toQueuedPostBattleExitInput(dir);
    if (inp !== null && this.canDispatchQueuedPostBattleExitMove()) {
      this.dispatch(inp, false, 0);
    }
  }

  private dispatch(input: Input, isRepeat = false, glideCarryoverSec = 0): void {
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(false);
    if (this.isPreview || this.runState == null) {
      return;
    }

    const prevState = this.runState;
    const prevBattleView = this.currentVm?.battle ?? null;
    const hadOutro = this.hasActiveBattleOutro();
    if (hadOutro) {
      this.boundOutroUnitIds.clear();
      const preserveBossVictoryOutro =
        input.type !== 'restart' &&
        shouldPreserveBossVictoryOnOutroDismiss(
          this.pendingBossCeremonies,
          prevState.lastEvents,
          this.battleOutroView?.bossStage,
        );
      this.clearBattleOutroState(input.type === 'restart' ? 'clear' : 'preserve');
      if (!preserveBossVictoryOutro) {
        this.bossStageDirector?.reset();
        this.audio?.stopAllSfx?.();
      }
      this.vfx.clear();
    }
    this.dismissHudPopoversForDispatch(input.type);

    if (input.type === 'restart') {
      this.launchHubRun({
        ensureMeta: false,
        ...(input.seed !== undefined ? { seedOverride: input.seed } : {}),
      });
      return;
    }

    const prevActiveBattleActorUid = this.getActiveLivingBattleActorUid(prevState);
    const prevPendingEliteTrialKey =
      input.type === 'choose_elite_trial' || input.type === 'move'
        ? resolvePendingEliteTrialDeclineKey(prevState)
        : null;
    const steppedState = step(prevState, input, CONTENT_PACK);
    let nextState = steppedState;
    let presentationState = steppedState;
    let suppressedEliteTrialWalkEvents: readonly SimEvent[] | null = null;
    const declinedSet = this.declinedEliteTrialKeys;
    if (input.type === 'choose_elite_trial' && declinedSet instanceof Set) {
      const resolvedTrial = findResolvedEliteTrialChoiceEvent(steppedState);
      if (resolvedTrial !== null && resolvedTrial.choice === 'leave') {
        const declineKey =
          resolveEliteTrialDeclineKeyAtPos(steppedState, resolvedTrial.eliteTrialId) ??
          prevPendingEliteTrialKey;
        recordDeclinedEliteTrialKey(declinedSet, declineKey);
      } else if (
        input.choice === 'accept' &&
        prevPendingEliteTrialKey !== null &&
        resolvePendingEliteTrialDeclineKey(steppedState) === null
      ) {
        declinedSet.delete(prevPendingEliteTrialKey);
      }
    } else if (
      input.type === 'move' &&
      prevPendingEliteTrialKey === null &&
      declinedSet instanceof Set &&
      declinedSet.size > 0
    ) {
      const pendingKey = resolvePendingEliteTrialDeclineKey(steppedState);
      if (
        pendingKey !== null &&
        declinedSet.has(pendingKey) &&
        !hasBlockingHigherPriorityExploreOffer(steppedState) &&
        hasEnteredEliteTrialEvent(steppedState.lastEvents, steppedState.pendingEliteTrialId)
      ) {
        const autoLeft = step(
          steppedState,
          { type: 'choose_elite_trial', choice: 'leave' },
          CONTENT_PACK,
        );
        const autoLeftResolved = findResolvedEliteTrialChoiceEvent(autoLeft);
        if (
          autoLeft.phase === 'explore' &&
          autoLeftResolved !== null &&
          autoLeftResolved.choice === 'leave' &&
          resolvePendingEliteTrialDeclineKey(autoLeft) === null
        ) {
          nextState = autoLeft;
          suppressedEliteTrialWalkEvents = filterSuppressedEliteTrialMoveEvents(
            steppedState.lastEvents,
          );
          presentationState = {
            ...autoLeft,
            lastEvents: suppressedEliteTrialWalkEvents,
          };
        }
      }
    }
    this.runState = nextState;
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
      const dispatchedAction =
        this.activeDispatchBattleTurnAction ?? toBattleTurnActionFromInput(input);
      const pactAttemptConsumed =
        dispatchedAction?.kind === 'pact' &&
        nextState.battle.pactAttempts > prevState.battle.pactAttempts;
      this.armBattleTurnCadence(
        dispatchedAction,
        prevActiveBattleActorUid,
        pactAttemptConsumed,
      );
    }
    if (
      prevState.phase === 'battle' &&
      nextState.tick > prevState.tick &&
      typeof this.battleEntrance?.isActive === 'function' &&
      this.battleEntrance.isActive()
    ) {
      if (typeof this.battleEntrance.reset === 'function') {
        this.battleEntrance.reset();
      }
      this.battleEntranceExploreVm = null;
      this.battleEntranceExploreDungeonView = null;
      this.battleEntranceExploreSprites = [];
      this.pendingBattleEntranceHudReveal = false;
      this.pendingBattleEntranceFeedbackFlush = false;
      this.lastSyncedBattleHudAlpha = 1;
      this.hud?.setBattleHudAlpha?.(1);
      this.syncBattleEntranceSkipHint();
      this.pendingBattleStartFeedback = null;
      if (typeof this.vfx?.skipBossIntro === 'function') {
        this.vfx.skipBossIntro();
      }
      if (typeof this.rearmDeferredMetaSaveIfNeeded === 'function') {
        this.rearmDeferredMetaSaveIfNeeded();
      }
    }
    if (
      shouldClearSaveNoticeAfterStep(
        this.saveWriteFailed,
        this.saveNotice,
        prevState,
        presentationState,
      )
    ) {
      this.saveNotice = null;
    }
    this.persistProgressAfterStep(
      prevState,
      nextState,
      input,
      suppressedEliteTrialWalkEvents,
    );
    this.updatePresentationState(
      input,
      prevState,
      presentationState,
      prevBattleView,
      glideCarryoverSec,
    );
    if (suppressedEliteTrialWalkEvents !== null) {
      this.suppressedEliteTrialWalkWhisper = hasUrgentExploreMoveEvent(
        suppressedEliteTrialWalkEvents,
      )
        ? (projectRunStateToViewModel(presentationState, { content: CONTENT_PACK })
            .latestEventLine ?? formatSuppressedEliteTrialWalkWhisper(nextState.tick))
        : formatSuppressedEliteTrialWalkWhisper(nextState.tick);
    }
    if (
      hadOutro &&
      nextState.phase === 'explore' &&
      nextState.floor === prevState.floor &&
      !presentationState.lastEvents.some((ev) => ev != null && ev.type === 'floor_descended')
    ) {
      this.clearPendingBossCeremonies({ flushVictoryCeremonies: true });
    }
    this.refreshViewModel();
    this.observeFunnelStep(
      prevState,
      presentationState,
      input,
      nextState.phase === 'gameover' ? (this.currentVm?.settlement?.deathCauseName ?? null) : null,
    );
    if (this.currentVm != null) {
      this.triggerFeedbackForStep(presentationState, this.currentVm, prevBattleView);
    }
    this.syncAmbience();
    if (
      prevState.phase !== nextState.phase &&
      (nextState.phase === 'gameover' || nextState.phase === 'victory') &&
      this.isLiveRafLoopRunning()
    ) {
      this.pendingTerminalSettlementRedrawSplit = true;
    }
    this.requestStageRedraw(isRepeat);
  }

  private isLiveRafLoopRunning(): boolean {
    const loop = (
      this.game as { readonly loop?: { readonly running?: unknown } } | null | undefined
    )?.loop;
    return loop?.running === true;
  }

  private hasDeferredBossPhaseTransitionEvent(state: RunState | null | undefined): boolean {
    if (state == null) {
      return false;
    }
    let events: unknown;
    let rawLen: number;
    try {
      events = state.lastEvents;
      if (!Array.isArray(events)) {
        return false;
      }
      rawLen = events.length;
    } catch {
      return false;
    }
    const scanLen =
      typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
        ? Math.min(Math.floor(rawLen), 64)
        : 0;
    for (let i = 0; i < scanLen; i += 1) {
      try {
        if (!Object.prototype.hasOwnProperty.call(events, i)) {
          continue;
        }
        const ev = (events as readonly unknown[])[i] as { readonly type?: unknown } | null | undefined;
        if (ev == null || typeof ev !== 'object') {
          continue;
        }
        const evType = ev.type;
        if (
          evType === 'boss_phase_changed' ||
          evType === 'boss_summoned' ||
          evType === 'boss_element_shifted'
        ) {
          return true;
        }
      } catch {
        continue;
      }
    }
    return false;
  }

  private shouldSliceBootPrewarm(): boolean {
    if (this.isLiveRafLoopRunning()) {
      return true;
    }
    const game = this.game as
      | {
          readonly isBooted?: unknown;
          readonly isRunning?: unknown;
        }
      | null
      | undefined;
    return game?.isBooted === true || game?.isRunning === true;
  }

  private requestStageRedraw(deferToRaf: boolean): void {
    if (deferToRaf || this.inUpdateTick || this.isLiveRafLoopRunning()) {
      // Coalesce stage redraw to the single Phaser rAF tick (`update()`), avoiding both
      // redundant double-draws within the same frame and forced synchronous layout/style
      // recalculations immediately after DOM `hud.update()` inside input handlers.
      this.stageDirty = true;
      this.frameAccumSec = 0;
    } else {
      this.stageDirty = false;
      this.frameAccumSec = 0;
      this.redrawStage();
    }
  }

  private persistProgressAfterStep(
    prevState: RunState,
    nextState: RunState,
    input: Input,
    effectiveEventsOverride?: readonly SimEvent[] | null,
  ): void {
    const isTerminal = nextState.phase === 'victory' || nextState.phase === 'gameover';
    const wasTerminal = prevState.phase === 'victory' || prevState.phase === 'gameover';
    const nextEvents = Array.isArray(effectiveEventsOverride)
      ? effectiveEventsOverride
      : Array.isArray(nextState.lastEvents)
        ? nextState.lastEvents
        : null;
    const isNoOp =
      nextState.phase === prevState.phase &&
      nextState.floor === prevState.floor &&
      nextEvents !== null &&
      nextEvents.length > 0 &&
      nextEvents.every(
        (ev) => ev != null && (ev.type === 'move_blocked' || ev.type === 'action_ignored'),
      );

    if (isNoOp) {
      return;
    }

    const justTerminated = !wasTerminal && isTerminal;
    const deferRunClearToMetaCommit = this.persistMeta && justTerminated;

    let anyWriteFailed = false;
    let anyWriteSucceeded = false;

    if (this.persistRun) {
      if (isTerminal) {
        this.cancelPendingRunSave();
        this.runSaveDirty = false;
        if (!wasTerminal && !deferRunClearToMetaCommit) {
          if (!this.tryClearRunSave()) {
            this.runSaveDirty = true;
            this.runSaveFailed = true;
            anyWriteFailed = true;
          } else {
            this.runSaveFailed = false;
          }
        }
      } else {
        const deferMidBattleBossPhaseSave =
          this.sceneCreated === true &&
          this.isLiveRafLoopRunning() &&
          prevState.phase === 'battle' &&
          nextState.phase === 'battle' &&
          nextState.floor === prevState.floor;
        const isCriticalRunTransition =
          nextState.phase !== prevState.phase ||
          nextState.floor !== prevState.floor ||
          input.type === 'restart' ||
          input.type === 'choose_reward' ||
          input.type === 'choose_sanctuary' ||
          input.type === 'choose_vault' ||
          input.type === 'choose_altar' ||
          input.type === 'choose_elite_trial' ||
          (nextEvents !== null &&
            nextEvents.some(
              (ev) =>
                ev != null &&
                (ev.type === 'shrine_claimed' ||
                  ev.type === 'sanctuary_entered' ||
                  ev.type === 'sanctuary_resolved' ||
                  ev.type === 'vault_entered' ||
                  ev.type === 'vault_resolved' ||
                  ev.type === 'altar_entered' ||
                  ev.type === 'altar_resolved' ||
                  ev.type === 'elite_trial_entered' ||
                  ev.type === 'elite_trial_resolved' ||
                  (nextState.secretRoomMode === true &&
                    (ev.type === 'secret_room_revealed' || ev.type === 'secret_room_claimed')) ||
                  ev.type === 'battle_reward_offered' ||
                  ev.type === 'battle_reward_claimed' ||
                  ev.type === 'battle_reward_skipped' ||
                  ev.type === 'floor_descended' ||
                  ev.type === 'pact_resolved' ||
                  ev.type === 'boss_defeated' ||
                  ev.type === 'unit_fainted' ||
                  (!deferMidBattleBossPhaseSave && ev.type === 'boss_phase_changed')),
            ));
        if (isCriticalRunTransition) {
          this.cancelPendingRunSave();
          this.runSaveDirty = false;
          const runWrite = saveRunState(nextState, undefined, undefined, {
            preRunBaseline: this.getRunPreRunBaseline(),
          });
          if (runWrite.ok) {
            this.hasSavedProgress = true;
            this.runSaveFailed = false;
            anyWriteSucceeded = true;
          } else {
            this.runSaveDirty = true;
            this.runSaveFailed = true;
            anyWriteFailed = true;
          }
        } else {
          this.scheduleDebouncedRunSave();
        }
      }
    }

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
      this.lastRunRelicsCollected = countValidRelics(nextState.relics);
    }

    if (this.persistMeta) {
      if (justTerminated) {
        this.cancelPendingMetaSave();
        this.metaSaveDirty = false;
        let observedRunRemoveAttempt = false;
        let observedRunRemoveFailed = false;
        const baseStorage = resolveDefaultStorage();
        const trackingStorage: StorageLike | null =
          baseStorage !== null
            ? {
                getItem: (key: string) => baseStorage.getItem(key),
                setItem: (key: string, value: string) => {
                  baseStorage.setItem(key, value);
                },
                removeItem: (key: string) => {
                  if (key === RUN_STORAGE_KEY) {
                    if (!this.persistRun) {
                      return;
                    }
                    observedRunRemoveAttempt = true;
                    try {
                      baseStorage.removeItem(key);
                    } catch (err) {
                      observedRunRemoveFailed = true;
                      throw err;
                    }
                    return;
                  }
                  baseStorage.removeItem(key);
                },
              }
            : null;
        const committed = commitSettledRunToStorage(
          settlementBaseline,
          nextState,
          CONTENT_PACK,
          trackingStorage,
        );
        this.metaProgress = committed.meta;
        this.lastRunPrevCodexCount =
          committed.meta.lastRunSummary?.codexBoundBefore ??
          (settlementBaseline !== null
            ? settlementBaseline.codex.pactedSpeciesCount
            : 0);
        this.preRunUnboundStarterIds = [];
        if (committed.metaWrite.ok) {
          this.hasSavedProgress = true;
          this.metaSaveFailed = false;
          anyWriteSucceeded = true;
        } else {
          this.metaSaveDirty = true;
          this.metaSaveFailed = true;
          anyWriteFailed = true;
        }
        if (this.persistRun) {
          if (observedRunRemoveAttempt) {
            if (observedRunRemoveFailed) {
              this.runSaveDirty = true;
              this.runSaveFailed = true;
              anyWriteFailed = true;
            } else {
              this.runSaveFailed = false;
            }
          } else if (!this.tryClearRunSave()) {
            this.runSaveDirty = true;
            this.runSaveFailed = true;
            anyWriteFailed = true;
          } else {
            this.runSaveFailed = false;
          }
        }
      } else {
        const hasCriticalMetaChange =
          input.type === 'restart' ||
          hasNewRelicsSafe(this.metaProgress, nextState) ||
          nextState.floor > (this.metaProgress?.bestFloor ?? 0);
        const codexChanged = hasCodexChanged(prevState.codex, nextState.codex);
        const shouldPersistMeta = hasCriticalMetaChange || codexChanged;
        if (shouldPersistMeta) {
          this.metaProgress = mergeMetaFromRun(this.metaProgress, nextState, {
            authoritativeTotalSpecies: CONTENT_PACK.species.length,
          });
          const deferSeenOnlyMetaWrite =
            !hasCriticalMetaChange &&
            this.isLiveRafLoopRunning() &&
            isCodexChangeSeenOnly(prevState.codex, nextState.codex);
          if (deferSeenOnlyMetaWrite) {
            this.scheduleDebouncedMetaSave();
          } else {
            this.cancelPendingMetaSave();
            this.metaSaveDirty = false;
            const metaWrite = saveMetaProgress(this.metaProgress, undefined, undefined, {
              content: CONTENT_PACK,
            });
            if (metaWrite.ok) {
              this.hasSavedProgress = true;
              this.metaSaveFailed = false;
              anyWriteSucceeded = true;
            } else {
              this.metaSaveDirty = true;
              this.metaSaveFailed = true;
              anyWriteFailed = true;
            }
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

    if (anyWriteFailed) {
      this.saveWriteFailed = true;
      this.saveNotice = {
        tone: 'warn',
        text: SAVE_WRITE_FAILED_NOTICE_TEXT,
      };
    } else if (anyWriteSucceeded && this.runSaveFailed !== true && this.metaSaveFailed !== true) {
      this.saveWriteFailed = false;
      if (this.saveNotice?.text === SAVE_WRITE_FAILED_NOTICE_TEXT) {
        this.saveNotice = null;
      }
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
    this.suppressedEliteTrialWalkWhisper = null;
    this.exploreEmptyInteractWhisper = null;
    this.battleTargetLockWhisper = null;
    this.pendingNewChaseAlert = false;
    const nextEvents: readonly SimEvent[] = Array.isArray(nextState.lastEvents)
      ? nextState.lastEvents
      : EMPTY_SIM_EVENTS;
    if (
      nextState.phase === 'battle' &&
      nextState.battle != null &&
      nextEvents.some(
        (ev) =>
          ev != null &&
          ev.type === 'action_ignored' &&
          ev.inputType === 'attempt_pact' &&
          ev.reason === 'pact_condition_not_met',
      )
    ) {
      const battleEnemies = Array.isArray(nextState.battle.enemies)
        ? nextState.battle.enemies
        : null;
      const requestedIdx =
        battleEnemies !== null &&
        input.type === 'attempt_pact' &&
        typeof input.targetIndex === 'number' &&
        Number.isInteger(input.targetIndex) &&
        input.targetIndex >= 0 &&
        input.targetIndex < battleEnemies.length &&
        (battleEnemies[input.targetIndex]?.hp ?? 0) > 0
          ? input.targetIndex
          : -1;
      let attemptedEnemy: NonNullable<RunState['battle']>['enemies'][number] | null = null;
      if (battleEnemies !== null) {
        if (requestedIdx >= 0) {
          attemptedEnemy = battleEnemies[requestedIdx] ?? null;
        } else if (nextState.battle.pactTargetUid != null) {
          for (let i = 0; i < battleEnemies.length; i += 1) {
            const e = battleEnemies[i];
            if (e != null && e.uid === nextState.battle.pactTargetUid && e.hp > 0) {
              attemptedEnemy = e;
              break;
            }
          }
        } else {
          for (let i = 0; i < battleEnemies.length; i += 1) {
            const e = battleEnemies[i];
            if (e != null && e.hp > 0) {
              attemptedEnemy = e;
              break;
            }
          }
        }
      }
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
      nextState.battle != null &&
      nextEvents.some(
        (ev) => ev != null && ev.type === 'pact_resolved' && !ev.succeeded,
      )
    ) {
      const validNextPartyCount = Array.isArray(nextState.party?.members)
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
      const switchedEv = nextEvents.find((ev) => ev != null && ev.type === 'active_switched');
      if (switchedEv !== undefined && switchedEv.type === 'active_switched') {
        const newLead = Array.isArray(nextState.party?.members)
          ? nextState.party.members[switchedEv.toIndex]
          : undefined;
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
    if (input.type === 'interact') {
      this.exploreEmptyInteractWhisper = resolveExploreEmptyInteractWhisper(
        prevState,
        nextState,
      );
    }
    const descended = nextEvents.some((ev) => ev != null && ev.type === 'floor_descended');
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
      if (this.railSpriteCache != null) {
        try {
          for (const badgeCanvas of this.railSpriteCache.values()) {
            if (badgeCanvas != null) {
              zeroCanvasSafe(badgeCanvas);
            }
          }
        } finally {
          this.railSpriteCache.clear();
        }
      }
      if (this.bossRailSpriteCache != null) {
        try {
          for (const badgeCanvas of this.bossRailSpriteCache.values()) {
            if (badgeCanvas != null) {
              zeroCanvasSafe(badgeCanvas);
            }
          }
        } finally {
          this.bossRailSpriteCache.clear();
        }
      }
      this.chasingTrails.clear();
      this.knownChasingEncounterIds?.clear?.();
      this.pendingNewChaseAlert = false;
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
      this.playerGlideChained = false;
      this.playerWallBump = null;
      this.shrineBurst = null;
      this.trapBurst = null;
      this.clearBattleOutroState();
      this.relicToast = null;
      this.relicToastRemainingSec = 0;
      this.battleBackdropKey = '';
      this.pendingBattleBackdropPrebake = false;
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
        this.seedKnownRelicSynergyThresholdsFromState(nextState);
      }
      this.audio?.stopAllSfx?.();
      this.battleEntrance.reset();
      this.pendingBattleEntranceHudReveal = false;
      this.pendingBattleEntranceFeedbackFlush = false;
      this.pendingTerminalSettlementRedrawSplit = false;
      if (typeof this.rearmDeferredMetaSaveIfNeeded === 'function') {
        this.rearmDeferredMetaSaveIfNeeded();
      }
      this.bossStageDirector.reset();
      this.clearPendingBossCeremonies();
      this.battleEntranceExploreVm = null;
      this.battleEntranceExploreDungeonView = null;
      this.battleEntranceExploreSprites = [];
      this.lastSyncedBattleHudAlpha = 1;
      this.pendingBattleStartFeedback = null;
      this.vfx.clear();
      this.cancelDeferredFloorPrewarm();
      this.pendingFloorPrewarmSpecs = [];
      this.pendingFloorPrewarmIndex = 0;
      this.pendingBossPhasePrewarmCount = 0;
      this.lastFlushedBattleCombatantSig = '';
      this.armDeferredWarmupPauseFrames(2);
      this.releaseFloorTransitionCaches(nextState.floor);
      if (descended && input.type !== 'restart' && nextState.phase === 'explore') {
        ensureFloorThemeAlphaHexesRegistered();
        this.scheduleDeferredFloorPrewarm();
      } else {
        this.prewarmFloorAssets(this.isLiveRafLoopRunning());
      }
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
              ev.type === 'stele_brazier_ignited' ||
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
          const nextDungeon = nextState.dungeon;
          const nextVisible = Array.isArray(nextDungeon.visible) ? nextDungeon.visible : null;
          const nextEncounters = Array.isArray(nextDungeon.encounters)
            ? nextDungeon.encounters
            : null;
          const nextWidth = nextDungeon.width;
          const nextHeight = nextDungeon.height;
          if (
            nextVisible !== null &&
            nextEncounters !== null &&
            nextEncounters.length > 0 &&
            Number.isInteger(nextWidth) &&
            Number.isInteger(nextHeight) &&
            nextWidth > 0 &&
            nextHeight > 0
          ) {
            const prevDungeon = prevState.dungeon;
            const prevVisible =
              prevDungeon != null && Array.isArray(prevDungeon.visible)
                ? prevDungeon.visible
                : null;
            const prevEncounters =
              prevDungeon != null && Array.isArray(prevDungeon.encounters)
                ? prevDungeon.encounters
                : null;
            const prevWidth =
              prevDungeon != null && Number.isInteger(prevDungeon.width) && prevDungeon.width > 0
                ? prevDungeon.width
                : 0;
            const prevHeight =
              prevDungeon != null && Number.isInteger(prevDungeon.height) && prevDungeon.height > 0
                ? prevDungeon.height
                : 0;
            const nextPlayerPos = nextDungeon.playerPos;

            for (let i = 0; i < nextEncounters.length; i += 1) {
              const enc: EncounterNode | null | undefined = nextEncounters[i];
              if (
                enc == null ||
                enc.resolved === true ||
                enc.pos == null ||
                !Number.isInteger(enc.pos.x) ||
                !Number.isInteger(enc.pos.y) ||
                enc.pos.x < 0 ||
                enc.pos.x >= nextWidth ||
                enc.pos.y < 0 ||
                enc.pos.y >= nextHeight
              ) {
                continue;
              }
              const nextIdx = enc.pos.y * nextWidth + enc.pos.x;
              if (nextVisible[nextIdx] !== true) {
                continue;
              }
              if (
                typeof this.exploreAutoWalkDestEncounterId === 'string' &&
                this.exploreAutoWalkDestEncounterId.length > 0 &&
                enc.id === this.exploreAutoWalkDestEncounterId &&
                enc.pos.x === this.exploreAutoWalkTargetX &&
                enc.pos.y === this.exploreAutoWalkTargetY
              ) {
                continue;
              }

              let prevEnc: EncounterNode | null = null;
              if (prevEncounters !== null && typeof enc.id === 'string') {
                for (let j = 0; j < prevEncounters.length; j += 1) {
                  const candidate = prevEncounters[j];
                  if (candidate != null && candidate.resolved !== true && candidate.id === enc.id) {
                    prevEnc = candidate;
                    break;
                  }
                }
              }

              // Case A: Encounter newly entered current visibility
              let wasPrevVisible = false;
              if (
                prevEnc != null &&
                prevVisible !== null &&
                prevWidth > 0 &&
                prevHeight > 0 &&
                prevEnc.pos != null &&
                Number.isInteger(prevEnc.pos.x) &&
                Number.isInteger(prevEnc.pos.y) &&
                prevEnc.pos.x >= 0 &&
                prevEnc.pos.x < prevWidth &&
                prevEnc.pos.y >= 0 &&
                prevEnc.pos.y < prevHeight
              ) {
                const prevIdx = prevEnc.pos.y * prevWidth + prevEnc.pos.x;
                wasPrevVisible = prevVisible[prevIdx] === true;
              }
              if (prevVisible !== null && !wasPrevVisible) {
                shouldCancelAutoWalk = true;
                break;
              }

              // Case B: Visible encounter turned chasing, moved while chasing, or closed within ambush range
              if (enc.aiState === 'chasing') {
                const prevWasChasing = prevEnc != null && prevEnc.aiState === 'chasing';
                const encMoved =
                  prevEnc != null &&
                  prevEnc.pos != null &&
                  (prevEnc.pos.x !== enc.pos.x || prevEnc.pos.y !== enc.pos.y);
                const distToPlayer =
                  Math.abs(enc.pos.x - nextPlayerPos.x) + Math.abs(enc.pos.y - nextPlayerPos.y);
                if (!prevWasChasing || encMoved || distToPlayer <= 2) {
                  shouldCancelAutoWalk = true;
                  break;
                }
              }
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
        const prevPos = prevState.dungeon.playerPos;
        const nextPos = nextState.dungeon.playerPos;
        const hasMatchingActiveGlide =
          this.playerGlideFrom != null &&
          this.playerGlideTo != null &&
          samePoint(this.playerGlideTo, prevPos);
        const rawVisual = hasMatchingActiveGlide
          ? this.getCurrentPlayerVisualPos(prevPos)
          : prevPos;
        const curVisX = Number.isFinite(rawVisual.x) ? rawVisual.x : prevPos.x;
        const curVisY = Number.isFinite(rawVisual.y) ? rawVisual.y : prevPos.y;

        // Decompose visual offset along/perpendicular to the stepped corridor edge (prevPos -> nextPos)
        // so corner turns never clip diagonally across walls and rapid multi-taps never accumulate multi-tile lag.
        const stepDx = nextPos.x - prevPos.x;
        const stepDy = nextPos.y - prevPos.y;
        const offsetX = curVisX - prevPos.x;
        const offsetY = curVisY - prevPos.y;
        const along = offsetX * stepDx + offsetY * stepDy;
        const perp = Math.abs(offsetX * stepDy - offsetY * stepDx);

        const isOnCorridorAxis = perp <= 1e-4;
        const isWithinCurrentEdge = isOnCorridorAxis && along >= -1e-4 && along <= 1 + 1e-4;
        const canSmoothCollinearHandoff =
          isOnCorridorAxis &&
          along < -1e-4 &&
          along >= -1 - 1e-4 &&
          this.playerGlideChained !== true;

        let fromX = prevPos.x;
        let fromY = prevPos.y;
        let glideDurationSec = PLAYER_STEP_GLIDE_SEC;
        let nextChained = false;

        if (isWithinCurrentEdge) {
          fromX = curVisX;
          fromY = curVisY;
          glideDurationSec = PLAYER_STEP_GLIDE_SEC;
          nextChained = false;
        } else if (canSmoothCollinearHandoff) {
          fromX = curVisX;
          fromY = curVisY;
          const segDist = Math.hypot(nextPos.x - fromX, nextPos.y - fromY);
          glideDurationSec =
            segDist > 1.001
              ? Math.min(PLAYER_STEP_GLIDE_SEC * 2, PLAYER_STEP_GLIDE_SEC * segDist)
              : PLAYER_STEP_GLIDE_SEC;
          nextChained = true;
        } else {
          // Off-axis corner turn, stale lag > 1 tile behind prevPos, or consecutive rapid-tap burst:
          // snap glide origin to prevPos so visual token & camera stay strictly <= 1 tile on prevPos -> nextPos
          // with crisp <= PLAYER_STEP_GLIDE_SEC catch-up and zero diagonal wall clipping.
          fromX = prevPos.x;
          fromY = prevPos.y;
          glideDurationSec = PLAYER_STEP_GLIDE_SEC;
          nextChained = true;
        }

        const hasHeldDirs = Array.isArray(this.heldMoveDirs) && this.heldMoveDirs.length > 0;
        const continuousWalk = hasHeldDirs || this.hasActiveExploreAutoWalk();
        this.playerWallBump = null;
        this.playerGlideFrom = { x: fromX, y: fromY };
        this.playerGlideTo = { x: nextPos.x, y: nextPos.y };
        this.playerGlideDurationSec = glideDurationSec;
        this.playerGlideElapsedSec = clamp(glideCarryoverSec, 0, glideDurationSec * 0.5);
        this.playerGlideLinear = continuousWalk;
        this.playerGlideChained = nextChained;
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
        this.playerGlideChained = false;
      }
    }

    // Seed enemy trailing damage bars from pre-step HP so damage chunks slide down smoothly
    const calmStimulus = this.reducedMotion || this.reducedStimulus;
    if (calmStimulus) {
      this.foeTrailHpByUid?.clear();
      this.foeTrailToneByUid?.clear();
      this.foeTrailHoldRemainingSecByUid?.clear();
      this.hasActiveFoeTrail = false;
    } else if (prevBattleView != null && nextState.phase === 'battle' && nextState.battle != null) {
      const corrodeTickedUids = new Set<string>();
      for (let i = 0; i < nextEvents.length; i += 1) {
        const ev = nextEvents[i];
        if (ev && ev.type === 'status_damage' && ev.statusId === 'corrode' && ev.damage > 0) {
          corrodeTickedUids.add(ev.targetUid);
        }
      }
      if (Array.isArray(prevBattleView.foes)) {
        for (let i = 0; i < prevBattleView.foes.length; i += 1) {
          const prevFoe = prevBattleView.foes[i];
          if (prevFoe == null || typeof prevFoe.instanceId !== 'string') {
            continue;
          }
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
      }
      this.hasActiveFoeTrail = true;
    } else if (nextState.phase === 'battle' && nextState.battle != null) {
      this.foeTrailHpByUid.clear();
      this.foeTrailToneByUid.clear();
      this.foeTrailHoldRemainingSecByUid?.clear();
      if (Array.isArray(nextState.battle.enemies)) {
        for (let i = 0; i < nextState.battle.enemies.length; i += 1) {
          const foe = nextState.battle.enemies[i];
          if (foe == null || typeof foe.uid !== 'string') {
            continue;
          }
          this.foeTrailHpByUid.set(foe.uid, safeInt(foe.hp, 0));
        }
      }
      this.hasActiveFoeTrail = false;
    } else {
      if (this.battleOutroView === null) {
        this.foeTrailHpByUid.clear();
        this.foeTrailToneByUid.clear();
        this.foeTrailHoldRemainingSecByUid?.clear();
      }
      this.hasActiveFoeTrail = false;
    }

    const nextValidRelicCount = countValidRelics(nextState.relics);
    const prevValidRelicCount = countValidRelics(prevState.relics);
    const hasRelicGrantEvent =
      nextValidRelicCount > prevValidRelicCount &&
      nextEvents.some(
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
      const bossDefeatEv = nextEvents.find(
        (ev) =>
          ev != null &&
          ev.type === 'boss_defeated' &&
          ev.relicRewardGranted &&
          typeof ev.relicId === 'string' &&
          ev.relicId.length > 0,
      );
      const vaultRelicEv =
        nextState.vaultMode === true
          ? nextEvents.find(
              (ev) =>
                ev != null &&
                ev.type === 'vault_resolved' &&
                typeof ev.relicId === 'string' &&
                ev.relicId.length > 0,
            )
          : undefined;
      const altarRelicEv =
        nextState.altarMode === true
          ? nextEvents.find(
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
          ? nextEvents.find(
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
          ? nextEvents.find(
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
        findLastValidRelicId(nextState.relics);
      if (gainedId !== undefined) {
        const def = CONTENT_PACK.relics.find((r) => r.id === gainedId);
        this.relicToast = {
          id: gainedId,
          name: def?.name ?? gainedId,
          category: def?.category ?? 'combat',
          upside: def?.upsideSummary ?? '遗物增益生效中',
          downside: def?.downsideSummary ?? '无额外代价',
          totalRelics: nextValidRelicCount,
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

    if (nextState.battle != null) {
      if (prevState.battle?.encounterId !== nextState.battle.encounterId) {
        this.bossCoachDismissed = false;
      }
      this.activeBattleEncounterId = nextState.battle.encounterId;
    }

    let pactSucceeded = false;
    let hadBattleFinishStrike = false;
    let hadFlee = false;
    for (let i = 0; i < nextEvents.length; i += 1) {
      const ev = nextEvents[i];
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
        const nextPartyMembers = Array.isArray(nextState.party?.members)
          ? nextState.party.members
          : [];
        const prevPartyMembers = Array.isArray(prevState.party?.members)
          ? prevState.party.members
          : [];
        const nextUids = new Set<string>();
        for (let j = 0; j < nextPartyMembers.length; j += 1) {
          const m = nextPartyMembers[j];
          if (m != null && typeof m.uid === 'string') {
            nextUids.add(m.uid);
          }
        }
        let replaced: RunState['party']['members'][number] | undefined;
        for (let j = 0; j < prevPartyMembers.length; j += 1) {
          const m = prevPartyMembers[j];
          if (m != null && typeof m.uid === 'string' && !nextUids.has(m.uid)) {
            replaced = m;
            break;
          }
        }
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
      this.cancelDeferredFloorPrewarm();
      this.vfx.clear();
      this.audio?.stopAllSfx?.();
      this.clearPendingBossCeremonies();
    } else if (nextState.phase === 'victory' || nextState.phase === 'gameover') {
      this.cancelDeferredFloorPrewarm();
      this.pendingFloorPrewarmSpecs = [];
      this.pendingFloorPrewarmIndex = 0;
      this.pendingBossPhasePrewarmCount = 0;
    }

    if (
      !this.isPreview &&
      prevState.phase === 'explore' &&
      nextState.phase === 'battle' &&
      nextState.battle != null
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
      let firstEnemySpeciesId = '';
      if (Array.isArray(nextState.battle.enemies)) {
        for (let i = 0; i < nextState.battle.enemies.length; i += 1) {
          const enemy = nextState.battle.enemies[i];
          if (enemy != null && typeof enemy.speciesId === 'string' && enemy.speciesId.length > 0) {
            firstEnemySpeciesId = enemy.speciesId;
            break;
          }
        }
      }
      const leadSpeciesId =
        matchedTrial !== undefined
          ? firstEnemySpeciesId
          : (triggeredEnc?.speciesId ?? firstEnemySpeciesId);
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
      this.battleEntranceExploreVm =
        this.currentVm != null && (this.currentVm.saveNotice ?? null) !== this.saveNotice
          ? { ...this.currentVm, saveNotice: this.saveNotice }
          : this.currentVm;
      this.battleEntranceExploreDungeonView = this.stageDungeonView;
      this.battleEntranceExploreSprites = exploreSprites;
      this.pendingBattleEntranceHudReveal = false;
      this.pendingBattleEntranceFeedbackFlush = false;
      this.pendingBattleStartFeedback = null;
      this.clearBattleStageHover(false);
      this.clearDeferredBattleTurnAction(true);
      this.stageSwitchLockRemainingSec = 0;
      this.bossStageDirector.reset();
      this.vfx.clearPendingExternalFlashes?.();
      this.hud?.closeMixer?.();
      this.cancelCodexIdlePrewarm();
      const fastNonBoss =
        !nextState.battle.isBoss && (nextState.stats?.battlesWon ?? 0) >= 1;
      this.battleEntrance.start({
        isBoss: nextState.battle.isBoss,
        reducedMotion: this.reducedMotion,
        ...(fastNonBoss ? { fastNonBoss: true } : {}),
        enemyWorldPos,
        playerWorldPos: prevDungeon.playerPos,
        ...(leadSpecies?.name !== undefined ? { enemyName: leadSpecies.name } : {}),
        seed: nextState.seed + nextState.tick,
        floor: nextState.floor,
      });
      this.syncBattleEntranceSkipHint();
      this.armDeferredWarmupPauseFrames(1);
      this.flushPendingPrewarmForBattle(nextState);
      this.pendingBattleBackdropPrebake = this.battleBackdropCanvas !== null;
    } else if (
      !this.isPreview &&
      nextState.phase === 'battle' &&
      nextState.battle !== null &&
      (!this.battleSurfacePrewarmAttempted ||
        (this.stageCtx != null &&
          (this.prewarmedStageCreatureCtx !== this.stageCtx ||
            this.buildBattleCombatantPrewarmSig(nextState) !==
              this.lastFlushedBattleCombatantSig)))
    ) {
      this.flushPendingPrewarmForBattle(nextState);
    }

    if (nextState.phase !== 'battle') {
      this.lastFlushedBattleCombatantSig = '';
      this.pendingBossPhasePrewarmCount = 0;
      this.pendingBattleBackdropPrebake = false;
      this.bossCoachDismissed = false;
      this.battleEntrance.reset();
      this.pendingBattleEntranceHudReveal = false;
      this.pendingBattleEntranceFeedbackFlush = false;
      if (typeof this.rearmDeferredMetaSaveIfNeeded === 'function') {
        this.rearmDeferredMetaSaveIfNeeded();
      }
      this.syncBattleEntranceSkipHint();
      if (prevState.phase === 'battle') {
        const keepVictoryBossBanner =
          nextState.phase !== 'gameover' &&
          nextEvents.some((ev) => ev != null && ev.type === 'boss_defeated');
        const keepUltWipeBanner =
          nextState.phase === 'gameover' &&
          nextEvents.some((ev) => ev != null && ev.type === 'boss_ultimate_unleashed');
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
        prevBattleView != null &&
        nextState.phase === 'explore' &&
        !hadFlee &&
        (nextState.pendingBattleReward == null || nextState.pendingBattleReward.source === 'boss') &&
        (pactSucceeded || hadBattleFinishStrike);
      if (keepOutro) {
        const closingEvents = projectSimBattleEvents(
          nextEvents,
          nextState.tick,
          Array.isArray(nextState.party?.members) ? nextState.party.members : [],
        );
        if (closingEvents.length > 0) {
          const faintedUids = new Set<string>();
          for (let i = 0; i < nextEvents.length; i += 1) {
            const ev = nextEvents[i];
            if (ev != null && ev.type === 'unit_fainted') {
              faintedUids.add(ev.uid);
            }
          }
          // Update outro snapshot so fainted combatants immediately reflect hp: 0 / shield: 0
          // (allowing trailing HP bar drain + seamless defeat_fade -> fainted silhouette with zero pop-back)
          const rawPrevFoes = Array.isArray(prevBattleView.foes) ? prevBattleView.foes : [];
          const outroFoes: BattleView['foes'][number][] = [];
          for (let i = 0; i < rawPrevFoes.length; i += 1) {
            const u = rawPrevFoes[i];
            if (u == null) {
              continue;
            }
            outroFoes.push(faintedUids.has(u.instanceId) ? { ...u, hp: 0, shield: 0 } : u);
          }
          const nextPartyMembers = Array.isArray(nextState.party?.members) ? nextState.party.members : [];
          const nextActiveIdx =
            typeof nextState.party?.activeIndex === 'number' &&
            Number.isInteger(nextState.party.activeIndex)
              ? nextState.party.activeIndex
              : -1;
          const nextActiveUid =
            nextActiveIdx >= 0 && nextActiveIdx < nextPartyMembers.length
              ? nextPartyMembers[nextActiveIdx]?.uid
              : undefined;
          const hadActiveSwitch = nextEvents.some((ev) => ev != null && ev.type === 'active_switched');
          const rawPrevAllies = Array.isArray(prevBattleView.allies) ? prevBattleView.allies : [];
          const nextActiveInPrevAllies =
            typeof nextActiveUid === 'string' &&
            nextActiveUid.length > 0 &&
            rawPrevAllies.some((u) => u != null && u.instanceId === nextActiveUid);
          const outroAllies: BattleView['allies'][number][] = [];
          for (let i = 0; i < rawPrevAllies.length; i += 1) {
            const u = rawPrevAllies[i];
            if (u == null) {
              continue;
            }
            let updated = faintedUids.has(u.instanceId) ? { ...u, hp: 0, shield: 0 } : u;
            if (hadActiveSwitch && nextActiveInPrevAllies) {
              const isNowActive = updated.instanceId === nextActiveUid;
              const nextMember = nextPartyMembers.find((m) => m != null && m.uid === updated.instanceId);
              const nextRow: 'front' | 'back' =
                nextMember?.row === 'front' || nextMember?.row === 'back'
                  ? nextMember.row
                  : isNowActive
                    ? 'front'
                    : 'back';
              if (updated.isActive !== isNowActive || updated.row !== nextRow) {
                updated = { ...updated, isActive: isNowActive, row: nextRow };
              }
            }
            outroAllies.push(updated);
          }
          if (!calmStimulus && faintedUids.size > 0) {
            for (let i = 0; i < rawPrevFoes.length; i += 1) {
              const prevFoe = rawPrevFoes[i];
              if (
                prevFoe != null &&
                typeof prevFoe.instanceId === 'string' &&
                faintedUids.has(prevFoe.instanceId)
              ) {
                this.foeTrailHpByUid.set(prevFoe.instanceId, safeInt(prevFoe.hp, 0));
                this.foeTrailToneByUid.set(prevFoe.instanceId, 'hit');
              }
            }
            this.hasActiveFoeTrail = true;
          } else {
            this.foeTrailHpByUid.clear();
            this.foeTrailToneByUid.clear();
            this.foeTrailHoldRemainingSecByUid?.clear();
            this.hasActiveFoeTrail = false;
          }
          let bossFoeUid = '';
          let firstFoeUid = '';
          for (let i = 0; i < rawPrevFoes.length; i += 1) {
            const u = rawPrevFoes[i];
            if (u == null) {
              continue;
            }
            if (firstFoeUid === '' && typeof u.instanceId === 'string') {
              firstFoeUid = u.instanceId;
            }
            if (u.isBoss && typeof u.instanceId === 'string') {
              bossFoeUid = u.instanceId;
              break;
            }
          }
          if (bossFoeUid === '') {
            bossFoeUid = firstFoeUid;
          }
          const prevBossStage = normalizeBossStage(prevBattleView.bossStage);
          let bossDefeatedOutcome: 'slain' | 'pacted' | null = null;
          for (let i = 0; i < nextEvents.length; i += 1) {
            const ev = nextEvents[i];
            if (ev != null && ev.type === 'boss_defeated') {
              bossDefeatedOutcome = ev.outcome === 'pacted' ? 'pacted' : 'slain';
              break;
            }
          }
          const bossResolvedInOutro =
            prevBossStage !== null &&
            (faintedUids.has(bossFoeUid) ||
              prevBossStage.hp <= 0 ||
              pactSucceeded ||
              bossDefeatedOutcome !== null);
          const resolvedBossOutcome: 'slain' | 'pacted' =
            bossDefeatedOutcome !== null
              ? bossDefeatedOutcome
              : prevBossStage?.resolvedOutcome !== undefined
                ? prevBossStage.resolvedOutcome
                : prevBossStage !== null && prevBossStage.hp <= 0
                  ? 'slain'
                  : pactSucceeded
                    ? 'pacted'
                    : 'slain';
          const outroBossStage =
            prevBossStage !== null && bossResolvedInOutro
              ? {
                  ...prevBossStage,
                  hp: 0,
                  shield: 0,
                  charge: null,
                  weakness: 0,
                  enrageStacks: 0,
                  statuses: [],
                  isSelectedTarget: false,
                  intentSummary: resolvedBossOutcome === 'pacted' ? '已结契' : '已伏诛',
                  resolvedOutcome: resolvedBossOutcome,
                }
              : prevBossStage;
          const { bossStage: _prevBossStage, ...prevBattleBase } = prevBattleView;
          this.battleOutroView = {
            ...prevBattleBase,
            allies: outroAllies,
            foes: outroFoes,
            recentEvents: closingEvents,
            ...(outroBossStage !== null ? { bossStage: outroBossStage } : {}),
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
          const compactBossUltOutro =
            this.reducedStimulus &&
            !this.reducedMotion &&
            nextEvents.some(
              (ev) =>
                ev != null &&
                ev.type === 'boss_ultimate_unleashed' &&
                typeof ev.ultimateId === 'string' &&
                ev.ultimateId.length > 0,
            );
          const bindDelayMs = this.reducedMotion || compactBossUltOutro ? 160 : 440;
          this.boundOutroConvergeRemainingSec =
            pactSucceeded && hasStagedBindConverge ? bindDelayMs / 1000 : 0;
          this.battleOutroElapsedSec = 0;
          this.battleOutroRemainingSec = computeBaseBattleOutroDurationSec(
            pactSucceeded,
            hasStagedBindConverge,
            this.reducedMotion,
            this.reducedStimulus,
          );
          this.battleOutroHideFoePlate = pactSucceeded;
          this.battleOutroNonStagedPact = pactSucceeded && !hasStagedBindConverge;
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

    let plunderAlertedIds: Set<string> | null = null;
    if (nextState.vaultMode === true) {
      for (let i = 0; i < nextEvents.length; i += 1) {
        const ev = nextEvents[i];
        if (
          ev != null &&
          ev.type === 'vault_resolved' &&
          ev.choice === 'plunder' &&
          Array.isArray(ev.alertedEncounterIds)
        ) {
          for (let j = 0; j < ev.alertedEncounterIds.length; j += 1) {
            const alertedId = ev.alertedEncounterIds[j];
            if (typeof alertedId === 'string') {
              if (plunderAlertedIds === null) {
                plunderAlertedIds = new Set<string>();
              }
              plunderAlertedIds.add(alertedId);
            }
          }
        }
      }
    }
    let activeChasingIds: Set<string> | null = null;
    const nextEncounters = Array.isArray(nextState.dungeon?.encounters)
      ? nextState.dungeon.encounters
      : null;
    if (nextEncounters !== null) {
      for (let i = 0; i < nextEncounters.length; i += 1) {
        const enc = nextEncounters[i];
        if (
          enc != null &&
          !enc.resolved &&
          enc.aiState === 'chasing' &&
          typeof enc.id === 'string'
        ) {
          if (activeChasingIds === null) {
            activeChasingIds = new Set<string>();
          }
          activeChasingIds.add(enc.id);
          if (!this.knownChasingEncounterIds.has(enc.id)) {
            this.knownChasingEncounterIds.add(enc.id);
            if (!(plunderAlertedIds?.has(enc.id) ?? false) && nextState.phase === 'explore') {
              this.pendingNewChaseAlert = true;
            }
          }
        }
      }
    }
    for (const trailId of this.chasingTrails.keys()) {
      if (!(activeChasingIds?.has(trailId) ?? false)) {
        this.chasingTrails.delete(trailId);
      }
    }
    for (const knownId of this.knownChasingEncounterIds) {
      if (!(activeChasingIds?.has(knownId) ?? false)) {
        this.knownChasingEncounterIds.delete(knownId);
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
    this.scratchBeatHitDelayMsByUid.clear();
    this.scratchLastHitDelayMsByUid.clear();
    this.scratchStatusMaxDelayByUid.clear();
    this.scratchLastActorDelayMsByUid.clear();
    this.scratchDefeatDelayByUid.clear();
    this.scratchBossUltDelayByUid.clear();
    this.scratchBossUltSkillIds.clear();
    this.scratchWeaknessCueKeys.clear();
    this.scratchHealCueCountByBeat?.clear?.();
    this.scratchPierceHitsSeenByCastKey.clear();
    this.scratchDetonateHitsSeenByCastKey.clear();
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
        this.audio?.playElementalCombatSfx?.(entry.params);
      } else if (entry.kind === 'buff_gain') {
        const buffElem = isValidElementId(entry.element) ? entry.element : undefined;
        this.audio?.playBuffGainSfx?.({
          statusId: entry.statusId,
          ...(buffElem !== undefined ? { element: buffElem } : {}),
          ...(entry.audioDelaySec !== undefined ? { delaySec: entry.audioDelaySec } : {}),
        });
      } else if (entry.kind === 'evade_whoosh') {
        const evadeElem = isValidElementId(entry.element) ? entry.element : undefined;
        if (evadeElem !== undefined || entry.audioDelaySec !== undefined) {
          this.audio?.playEvadeWhooshSfx?.({
            ...(evadeElem !== undefined ? { element: evadeElem } : {}),
            ...(entry.audioDelaySec !== undefined ? { delaySec: entry.audioDelaySec } : {}),
          });
        } else {
          this.audio?.playEvadeWhooshSfx?.();
        }
      } else {
        this.audio?.playBattleEvent?.(entry.battleEv, entry.element, entry.audioDelaySec);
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
    if (battle == null) {
      return;
    }
    const { allies, foes } = resolveBattleUnits(battle);
    for (let i = 0; i < allies.length; i += 1) {
      const entry = allies[i];
      if (entry === undefined || typeof entry.unit.instanceId !== 'string') continue;
      posOut.set(entry.unit.instanceId, entry.pos);
      elemOut.set(entry.unit.instanceId, entry.unit.element);
      if (Number.isFinite(entry.unit.shield)) {
        shieldOut.set(entry.unit.instanceId, entry.unit.shield);
      }
    }
    for (let i = 0; i < foes.length; i += 1) {
      const entry = foes[i];
      if (entry === undefined || typeof entry.unit.instanceId !== 'string') continue;
      posOut.set(entry.unit.instanceId, entry.pos);
      elemOut.set(entry.unit.instanceId, entry.unit.element);
      if (Number.isFinite(entry.unit.shield)) {
        shieldOut.set(entry.unit.instanceId, entry.unit.shield);
      }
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
    this.audio?.setReducedStimulus?.(this.reducedMotion || this.reducedStimulus);
    try {
      let playedBattleAudio = false;
      let playedShieldGainSfx = false;
      let playedBossGong = false;
      let playedShieldBreakInStep = false;
      let calledBeginTurnStep = false;
      let playedUnlockChimeInStep = false;
      let playedBossDefeatInStep = false;
      let playedVictoryFanfare = false;
      let playedDefeatStinger = false;
      let clearedPendingBossCeremoniesInStep = false;
      let maxDefeatDelayMs = 0;
      let bindSuccessDelayMs = 0;
      let maxStepMotionDelayMs = 0;
      const lastEvents: readonly SimEvent[] = Array.isArray(state.lastEvents)
        ? state.lastEvents
        : EMPTY_SIM_EVENTS;
      interface BossPhaseChangedSnapshot {
        readonly archetypeId: string;
        readonly fromPhase: 1 | 2;
        readonly toPhase: 2 | 3;
        readonly rawToPhase: unknown;
        readonly shieldGained: number;
        readonly spdDelta: number;
        readonly bossUid: string;
      }
      let phaseChangedSnapshotsByIdx: Map<number, BossPhaseChangedSnapshot> | null = null;
      const getBossPhaseChangedSnapshot = (
        evIndex: number,
        evObj: Extract<SimEvent, { readonly type: 'boss_phase_changed' }>,
      ): BossPhaseChangedSnapshot => {
        const existing = phaseChangedSnapshotsByIdx?.get(evIndex);
        if (existing !== undefined) return existing;
        let rawArchetypeId: unknown;
        let rawFromPhase: unknown;
        let rawToPhase: unknown;
        let rawShieldGained: unknown;
        let rawSpdDelta: unknown;
        let rawBossUid: unknown;
        try {
          rawArchetypeId = evObj.archetypeId;
        } catch {
          rawArchetypeId = undefined;
        }
        try {
          rawFromPhase = evObj.fromPhase;
        } catch {
          rawFromPhase = undefined;
        }
        try {
          rawToPhase = evObj.toPhase;
        } catch {
          rawToPhase = undefined;
        }
        try {
          rawShieldGained = evObj.shieldGained;
        } catch {
          rawShieldGained = undefined;
        }
        try {
          rawSpdDelta = evObj.spdDelta;
        } catch {
          rawSpdDelta = undefined;
        }
        try {
          rawBossUid = evObj.bossUid;
        } catch {
          rawBossUid = undefined;
        }
        const snapshot: BossPhaseChangedSnapshot = {
          archetypeId: typeof rawArchetypeId === 'string' ? rawArchetypeId : '',
          fromPhase: rawFromPhase === 2 ? 2 : 1,
          toPhase: rawToPhase === 3 ? 3 : 2,
          rawToPhase,
          shieldGained:
            typeof rawShieldGained === 'number' &&
            Number.isFinite(rawShieldGained) &&
            rawShieldGained > 0
              ? Math.floor(rawShieldGained)
              : 0,
          spdDelta:
            typeof rawSpdDelta === 'number' &&
            Number.isFinite(rawSpdDelta) &&
            rawSpdDelta > 0
              ? Math.floor(rawSpdDelta)
              : 0,
          bossUid: typeof rawBossUid === 'string' ? rawBossUid : '',
        };
        if (phaseChangedSnapshotsByIdx === null) {
          phaseChangedSnapshotsByIdx = new Map();
        }
        phaseChangedSnapshotsByIdx.set(evIndex, snapshot);
        return snapshot;
      };
      const feedbackBattle = vm.battle ?? this.battleOutroView;
      const hideBossHudInFeedback =
        vm.battle === null &&
        this.battleOutroView !== null &&
        this.battleOutroHideFoePlate;
      const feedbackBossStage =
        feedbackBattle !== null ? normalizeBossStage(feedbackBattle.bossStage) : null;
      const bossHudActiveForFeedback =
        !hideBossHudInFeedback &&
        feedbackBattle !== null &&
        feedbackBossStage !== null &&
        ((Number.isFinite(feedbackBossStage.hp) && feedbackBossStage.hp > 0) ||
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
      for (let i = 0; i < lastEvents.length; i += 1) {
        const ev = lastEvents[i];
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
      const deferSyncLayoutRead = this.isLiveRafLoopRunning();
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
        if (deferSyncLayoutRead) {
          const targetInBattle = !inExploreHalfOfEntrance;
          const fallbackRect =
            this.hasCachedBattleSynergyHudRect &&
            this.cachedSynergyHudInBattle === targetInBattle &&
            (targetInBattle || this.scratchSynergyHudRect.y >= 400)
              ? this.scratchSynergyHudRect
              : null;
          if (this.battleSynergyHudBoundsDirty || this.hasSynergyDomClassDrifted()) {
            this.battleSynergyHudBoundsDirty = true;
            this.stageDirty = true;
          }
          this.vfx.setRelicSynergyHudBounds(fallbackRect);
        } else {
          const resolvedSynergyHudRect = this.getCachedBattleRelicSynergyHudBounds();
          this.cachedSynergyHudInBattle = !inExploreHalfOfEntrance;
          this.vfx.setRelicSynergyHudBounds(resolvedSynergyHudRect);
        }
      } else if (hasExploreCalloutEvent) {
        this.markSynergyHudBoundsDirtyIfLayoutChanged(vm, 1);
        if (this.cachedSynergyHudInBattle) {
          this.battleSynergyHudBoundsDirty = true;
        }
        if (deferSyncLayoutRead) {
          const fallbackExploreRect =
            this.hasCachedBattleSynergyHudRect &&
            !this.cachedSynergyHudInBattle &&
            this.scratchSynergyHudRect.y >= 400
              ? this.scratchSynergyHudRect
              : null;
          if (this.battleSynergyHudBoundsDirty || this.hasSynergyDomClassDrifted()) {
            this.battleSynergyHudBoundsDirty = true;
            this.pendingExploreSynergyHudMeasure = true;
            this.stageDirty = true;
          }
          this.vfx.setRelicSynergyHudBounds(fallbackExploreRect);
        } else {
          const resolvedSynergyHudRect = this.getCachedBattleRelicSynergyHudBounds();
          this.cachedSynergyHudInBattle = false;
          this.vfx.setRelicSynergyHudBounds(
            resolvedSynergyHudRect !== null && resolvedSynergyHudRect.y >= 400
              ? resolvedSynergyHudRect
              : null,
          );
        }
      } else {
        if (
          this.battleSynergyHudBoundsDirty &&
          this.cachedRelicPanelEl == null &&
          Array.isArray(vm.relics) &&
          vm.relics.length > 0
        ) {
          this.pendingExploreSynergyHudMeasure = true;
          this.stageDirty = true;
        }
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
        state.phase === 'battle' &&
        this.battleEntrance.isActive() &&
        this.battleEntrance.getSnapshot().phase !== 'arrive';
      const recentEvents = Array.isArray(feedbackBattle?.recentEvents)
        ? feedbackBattle.recentEvents
        : [];
      const hasBattleUnitEvents = recentEvents.length > 0 || hasBattleFainted;
      const shouldCheckShieldGain =
        !deferBattleStartEvents &&
        feedbackBattle !== null &&
        prevBattleView != null &&
        state.phase !== 'gameover';
      if (feedbackBattle !== null && (hasBattleUnitEvents || shouldCheckShieldGain)) {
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

        if (hasBattleUnitEvents && deferBattleStartEvents) {
          let hasDeferredEvents = hasBattleFainted;
          for (const battleEv of recentEvents) {
            if (battleEv == null) continue;
            if (battleEv.kind === 'boss_intro') {
              const mappedCue = mapBattleEventToSfx(battleEv);
              const audioDelaySec = computeBattleAudioDelaySec(0, mappedCue, 0);
              this.audio?.playBattleEvent?.(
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
        } else if (hasBattleUnitEvents) {
          let hasRenderableEvents = false;
          for (let i = 0; i < recentEvents.length; i += 1) {
            const ev = recentEvents[i];
            if (ev != null && !(isDeferredBattleStartFlush && ev.kind === 'boss_intro')) {
              hasRenderableEvents = true;
              break;
            }
          }
          if (hasRenderableEvents) {
            this.vfx.beginTurnStep();
            this.foeTrailHoldRemainingSecByUid?.clear();
            calledBeginTurnStep = true;
          }
          if (hasRenderableEvents || hasBattleFainted) {
            this.clearPendingBossCeremonies();
            clearedPendingBossCeremoniesInStep = true;
          }
          const isOngoingBattle = state.phase === 'battle' && vm.battle !== null;
          const calmMultiHitStagger = this.reducedMotion || this.reducedStimulus;
          const compactBossUltStep =
            this.reducedStimulus && !this.reducedMotion && this.scratchBossUltSkillIds.size > 0;
          let bossUltMaxBeat = 0;
          let prePassedSwap = false;
          let prePassedBindSuccess = false;
          let preLastAttackActorId: string | null = null;
          let preExchangeBeat = 0;
          for (let preIdx = 0; preIdx < recentEvents.length; preIdx += 1) {
            const battleEv = recentEvents[preIdx];
            if (battleEv == null) continue;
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
              const preSimIdx = resolveSimEventIndex(battleEv.id, lastEvents);
              const preSkillId = resolveSimEventSkillId(battleEv.id, lastEvents, preSimIdx);
              const preSkillProfile =
                preSkillId !== null ? SKILL_VFX_CATALOG.get(preSkillId) : undefined;
              const preIsBossUltChildAudio =
                preSkillId !== null && this.scratchBossUltSkillIds.has(preSkillId);
              if (compactBossUltStep && preIsBossUltChildAudio && preExchangeBeat > bossUltMaxBeat) {
                bossUltMaxBeat = preExchangeBeat;
              }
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
                const preUsePrevForSource =
                  isOngoingBattle && prePassedBindSuccess
                    ? false
                    : this.shouldUsePrevPosForUnit(
                        battleEv.sourceId,
                        prevBattleView,
                        prePassedSwap,
                        hadPactSuccess,
                        foeFaintedInStep,
                      );
                const preUsePrevForTargets =
                  isOngoingBattle && prePassedBindSuccess
                    ? false
                    : this.shouldUsePrevPosForUnit(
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
            } else if (compactBossUltStep && battleEv.kind === 'miss') {
              const preSimIdx = resolveSimEventIndex(battleEv.id, lastEvents);
              const preSkillId = resolveSimEventSkillId(battleEv.id, lastEvents, preSimIdx);
              if (
                preSkillId !== null &&
                this.scratchBossUltSkillIds.has(preSkillId) &&
                preExchangeBeat > bossUltMaxBeat
              ) {
                bossUltMaxBeat = preExchangeBeat;
              }
            }
            if (battleEv.kind === 'swap') {
              prePassedSwap = true;
            } else if (battleEv.kind === 'bind_success') {
              prePassedBindSuccess = true;
            }
          }

          let passedSwap = false;
          let passedBindSuccess = false;
          let lastBindAttemptTargetId: string | null = null;
          let bindSuccessTargetId: string | null = null;
          let bindSuccessTargetDelayMs = 0;
          let hitLightBatchIdx = 0;
          let sawBindAttemptInStep = false;
          let postBindDelayFloorMs = 0;
          let beatDelayFloorMs = 0;
          let currentBeatMaxDelayMs = 0;
          let currentBeatHadMultiHitStagger = false;
          let currentBeatWasPushedByFloor = false;
          let currentBeatLastMultiHitSkillId: string | null = null;
          let currentBeatLastMultiHitMaxDelayMs = 0;
          let lastAttackActorId: string | null = null;
          let exchangeBeat = 0;
          let bossUltExactUid: string | null = null;
          const compressBossUltBeats =
            compactBossUltStep &&
            bossUltMaxBeat > 0 &&
            bossUltMaxBeat * 200 > BOSS_ULT_REDUCED_STIMULUS_DELAY_CAP_MS;
          const computeBeatBaseDelayMs = (beat: number): number =>
            compressBossUltBeats
              ? Math.min(
                  420,
                  Math.round((beat * BOSS_ULT_REDUCED_STIMULUS_DELAY_CAP_MS) / bossUltMaxBeat),
                )
              : Math.min(420, beat * 200);
          for (let eventIdx = 0; eventIdx < recentEvents.length; eventIdx += 1) {
            const battleEv = recentEvents[eventIdx];
            if (battleEv == null) continue;
            if (isDeferredBattleStartFlush && battleEv.kind === 'boss_intro') {
              continue;
            }
            const isBindEvent =
              battleEv.kind === 'bind_attempt' ||
              battleEv.kind === 'bind_success' ||
              battleEv.kind === 'bind_fail_rage';
            const usePrevForSource =
              isOngoingBattle && passedBindSuccess
                ? false
                : this.shouldUsePrevPosForUnit(
                    battleEv.sourceId,
                    prevBattleView,
                    passedSwap,
                    hadPactSuccess,
                    foeFaintedInStep,
                  );
            const usePrevForTargets =
              isBindEvent || (isOngoingBattle && passedBindSuccess)
                ? false
                : this.shouldUsePrevPosForUnit(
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
              (usePrevForTargets || isBindEvent) && prevBattleView !== null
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
                } else if (
                  !calmMultiHitStagger &&
                  currentBeatWasPushedByFloor &&
                  beatDelayFloorMs > 0
                ) {
                  beatDelayFloorMs = Math.min(
                    800,
                    Math.max(beatDelayFloorMs, currentBeatMaxDelayMs) + 90,
                  );
                } else {
                  beatDelayFloorMs = 0;
                }
                currentBeatMaxDelayMs = 0;
                currentBeatHadMultiHitStagger = false;
                currentBeatWasPushedByFloor = false;
                currentBeatLastMultiHitSkillId = null;
                currentBeatLastMultiHitMaxDelayMs = 0;
                exchangeBeat += 1;
                hitLightBatchIdx = 0;
              }
              lastAttackActorId = beatActorId;
            }

            const simIdx = resolveSimEventIndex(battleEv.id, lastEvents);
            const skillId = resolveSimEventSkillId(battleEv.id, lastEvents, simIdx);
            const skillProfile = skillId !== null ? SKILL_VFX_CATALOG.get(skillId) : undefined;
            const isBossUltChildAudio =
              skillId !== null && this.scratchBossUltSkillIds.has(skillId);

            const baseMotionDelayMs =
              !this.reducedMotion && !compressBossUltBeats && exchangeBeat >= 4
                ? Math.min(600, 420 + (exchangeBeat - 3) * 90)
                : computeBeatBaseDelayMs(exchangeBeat);
            let motionDelayMs: number;
            if (battleEv.kind === 'bind_attempt') {
              motionDelayMs = 0;
            } else if (battleEv.kind === 'bind_success' || battleEv.kind === 'bind_fail_rage') {
              motionDelayMs = sawBindAttemptInStep
                ? this.reducedMotion || compactBossUltStep
                  ? 160
                  : 440
                : 0;
            } else {
              if (!calmMultiHitStagger && beatDelayFloorMs > baseMotionDelayMs) {
                currentBeatWasPushedByFloor = true;
              }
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
            if (isBossUltChildAudio && this.reducedStimulus && !this.reducedMotion) {
              motionDelayMs = Math.min(BOSS_ULT_REDUCED_STIMULUS_DELAY_CAP_MS, motionDelayMs);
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
              const lastHitDelayMs = this.scratchBeatHitDelayMsByUid.get(battleEv.targetId);
              if (lastHitDelayMs !== undefined) {
                motionDelayMs = Math.min(800, lastHitDelayMs);
              }
            }

            if (isDamageEvent && motionDelayMs > currentBeatMaxDelayMs) {
              currentBeatMaxDelayMs = motionDelayMs;
            }
            if (motionDelayMs > maxStepMotionDelayMs) {
              maxStepMotionDelayMs = motionDelayMs;
            }
            const actorUidForDelay =
              battleEv.kind === 'swap' ? battleEv.targetId : battleEv.sourceId;
            if (typeof actorUidForDelay === 'string') {
              this.scratchLastActorDelayMsByUid.set(
                actorUidForDelay,
                Math.max(
                  this.scratchLastActorDelayMsByUid.get(actorUidForDelay) ?? 0,
                  motionDelayMs,
                ),
              );
            }
            if (battleEv.kind === 'bind_success' && motionDelayMs > bindSuccessDelayMs) {
              bindSuccessDelayMs = motionDelayMs;
            }
            if (battleEv.targetId !== null && isDamageEvent) {
              const prevHitBeat = this.scratchLastHitBeatByUid.get(battleEv.targetId);
              this.scratchLastHitBeatByUid.set(battleEv.targetId, exchangeBeat);
              const prevBeatHitDelayMs =
                prevHitBeat === exchangeBeat
                  ? this.scratchBeatHitDelayMsByUid.get(battleEv.targetId)
                  : undefined;
              this.scratchBeatHitDelayMsByUid.set(
                battleEv.targetId,
                prevBeatHitDelayMs !== undefined
                  ? Math.max(prevBeatHitDelayMs, motionDelayMs)
                  : motionDelayMs,
              );
              const prevHitDelayMs = this.scratchLastHitDelayMsByUid.get(battleEv.targetId);
              this.scratchLastHitDelayMsByUid.set(
                battleEv.targetId,
                prevHitDelayMs !== undefined ? Math.max(prevHitDelayMs, motionDelayMs) : motionDelayMs,
              );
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

            const rawSimEv = simIdx >= 0 ? lastEvents[simIdx] : undefined;
            const isEmberBuff =
              battleEv.kind === 'weakness_add' &&
              ((rawSimEv != null &&
                rawSimEv.type === 'status_applied' &&
                rawSimEv.statusId === 'ember') ||
                (typeof battleEv.label === 'string' && battleEv.label.trimStart().startsWith('烬')));
            const mappedCue = mapBattleEventToSfx(battleEv);
            let skipAudio = false;
            let audioDelaySec: number | undefined;
            if (isBossUltChildAudio) {
              skipAudio = true;
            } else if (mappedCue === 'weakness-add') {
              const trimmedWeaknessLabel =
                battleEv.kind === 'weakness_add' && typeof battleEv.label === 'string'
                  ? battleEv.label.trimStart()
                  : '';
              const weaknessDedupKind = trimmedWeaknessLabel.startsWith('印')
                ? 'clan_seal'
                : trimmedWeaknessLabel.startsWith('鸣')
                  ? 'status_echo'
                  : isEmberBuff
                    ? 'buff_ember'
                    : battleEv.kind;
              const weaknessCueKey = `${weaknessDedupKind}:${exchangeBeat}`;
              if (this.scratchWeaknessCueKeys.has(weaknessCueKey)) {
                skipAudio = true;
              } else {
                this.scratchWeaknessCueKeys.add(weaknessCueKey);
                audioDelaySec = computeBattleAudioDelaySec(motionDelayMs, mappedCue, 0);
              }
            } else if (mappedCue === 'heal') {
              const prevBeatHealCount = this.scratchHealCueCountByBeat?.get?.(exchangeBeat) ?? 0;
              if (prevBeatHealCount >= MAX_SAME_BEAT_HEAL_SFX) {
                skipAudio = true;
              } else {
                this.scratchHealCueCountByBeat?.set?.(exchangeBeat, prevBeatHealCount + 1);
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
                this.audio?.playBattleEvent?.(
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
              lastEvents,
              simIdx,
            );
            const nextSimEv = simIdx >= 0 ? lastEvents[simIdx + 1] : undefined;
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
                const priorEv = lastEvents[j];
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
                } else if (priorEv.type === 'boss_phase_changed') {
                  const priorPhaseSnap = getBossPhaseChangedSnapshot(j, priorEv);
                  if (priorPhaseSnap.bossUid === battleEv.targetId && priorPhaseSnap.shieldGained > 0) {
                    brokeBeforeThisEvent = false;
                    gainedShieldBeforeThisEvent = true;
                  }
                } else if (
                  priorEv.type === 'boss_charge_started' &&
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
              for (let j = simIdx + 1; j < lastEvents.length; j += 1) {
                const laterEv = lastEvents[j];
                if (laterEv == null) continue;
                if (laterEv.type === 'boss_phase_changed') {
                  const laterPhaseSnap = getBossPhaseChangedSnapshot(j, laterEv);
                  if (laterPhaseSnap.bossUid === battleEv.targetId && laterPhaseSnap.shieldGained > 0) {
                    bossShieldGainedAfterThisEvent += laterPhaseSnap.shieldGained;
                  }
                } else if (
                  laterEv.type === 'boss_charge_started' &&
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
                ? lastEvents.find(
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
              const resolvedSimEv = simIdx >= 0 ? lastEvents[simIdx] : undefined;
              if (resolvedSimEv != null && resolvedSimEv.type === 'pact_resolved') {
                const speciesDef = CONTENT_PACK.species.find(
                  (s) => s.id === resolvedSimEv.speciesId,
                );
                if (speciesDef !== undefined) {
                  fallbackBindElement = speciesDef.element;
                }
              }
              if (battleEv.targetId === null) {
                const scanStart = simIdx > 0 ? simIdx - 1 : lastEvents.length - 1;
                for (let j = scanStart; j >= 0; j -= 1) {
                  const prevEv = lastEvents[j];
                  if (prevEv != null && prevEv.type === 'pact_attempted') {
                    if (typeof prevEv.targetUid === 'string' && prevEv.targetUid.length > 0) {
                      fallbackBindTargetId = prevEv.targetUid;
                    }
                    break;
                  }
                }
                if (fallbackBindTargetId === undefined && lastBindAttemptTargetId !== null) {
                  fallbackBindTargetId = lastBindAttemptTargetId;
                }
              }
            }

            let tacticalHighlight: 'detonate' | 'exploit' | undefined;
            if (battleEv.kind === 'hit' && skillId !== null) {
              const detMeta = SKILL_DETONATE_HIGHLIGHT_META_BY_ID.get(skillId);
              if (detMeta?.offensiveDetonate != null) {
                if (detMeta.baseDamageHitsBeforeDetonate === 0 && !detMeta.hasPostDetonateDamage) {
                  tacticalHighlight = 'detonate';
                } else {
                  const detCastKey = `${exchangeBeat}|${battleEv.sourceId ?? ''}|${battleEv.targetId ?? ''}|${skillId}`;
                  const seenHybridHits =
                    (this.scratchDetonateHitsSeenByCastKey?.get(detCastKey) ?? 0) + 1;
                  this.scratchDetonateHitsSeenByCastKey?.set(detCastKey, seenHybridHits);
                  if (seenHybridHits > detMeta.baseDamageHitsBeforeDetonate) {
                    if (!detMeta.hasPostDetonateDamage) {
                      tacticalHighlight = 'detonate';
                    } else if (seenHybridHits === detMeta.baseDamageHitsBeforeDetonate + 1) {
                      const ownerUid =
                        detMeta.offensiveDetonate.from === 'self'
                          ? battleEv.sourceId
                          : battleEv.targetId;
                      if (ownerUid !== null) {
                        const detStatusId = detMeta.offensiveDetonate.statusId;
                        let detStatusStacks = 0;
                        if (prevBattleView !== null) {
                          const preOwner =
                            prevBattleView.foes.find(
                              (u) => u != null && u.instanceId === ownerUid,
                            ) ??
                            prevBattleView.allies.find(
                              (u) => u != null && u.instanceId === ownerUid,
                            );
                          if (preOwner !== undefined && Array.isArray(preOwner.statuses)) {
                            for (let sIdx = 0; sIdx < preOwner.statuses.length; sIdx += 1) {
                              const st = preOwner.statuses[sIdx];
                              if (st != null && st.id === detStatusId && st.stacks > 0) {
                                detStatusStacks += Math.floor(st.stacks);
                              }
                            }
                          }
                        }
                        if (simIdx > 0) {
                          const scanEnd = Math.min(simIdx, lastEvents.length);
                          let priorDetHitsByKey: Map<string, number> | null = null;
                          let priorSelfDetConsumedKeys: Set<string> | null = null;
                          let priorCastFirstHitIdxByKey: Map<string, number> | null = null;
                          let priorAoeCastHitCountsByKey: Map<string, Map<string, number>> | null =
                            null;
                          let midWaveDeductByIdx: Map<number, number> | null = null;
                          for (let j = 0; j < scanEnd; j += 1) {
                            const priorEv = lastEvents[j];
                            if (priorEv == null) continue;
                            if (
                              priorEv.type === 'boss_phase_changed' ||
                              priorEv.type === 'boss_charge_interrupted' ||
                              priorEv.type === 'active_switched'
                            ) {
                              priorCastFirstHitIdxByKey?.clear();
                              priorAoeCastHitCountsByKey?.clear();
                            }
                            if (
                              priorEv.type === 'boss_phase_changed' &&
                              getBossPhaseChangedSnapshot(j, priorEv).bossUid === ownerUid &&
                              detStatusId !== 'ember'
                            ) {
                              const prevSimEv = j > 0 ? lastEvents[j - 1] : undefined;
                              const preservedBySameActionInterrupt =
                                detStatusId === 'vulnerable' &&
                                prevSimEv != null &&
                                prevSimEv.type === 'boss_charge_interrupted' &&
                                prevSimEv.bossUid === ownerUid &&
                                prevSimEv.vulnerableApplied > 0;
                              detStatusStacks = preservedBySameActionInterrupt
                                ? Math.floor(prevSimEv.vulnerableApplied)
                                : 0;
                            } else if (
                              priorEv.type === 'status_applied' &&
                              priorEv.targetUid === ownerUid &&
                              priorEv.statusId === detStatusId &&
                              priorEv.stacks > 0
                            ) {
                              detStatusStacks = Math.min(
                                99,
                                detStatusStacks + Math.floor(priorEv.stacks),
                              );
                            } else if (
                              priorEv.type === 'status_damage' &&
                              priorEv.targetUid === ownerUid &&
                              priorEv.statusId === detStatusId
                            ) {
                              const prevStacks = detStatusStacks;
                              detStatusStacks = Math.max(0, detStatusStacks - 1);
                              if (detStatusStacks < prevStacks) {
                                if (midWaveDeductByIdx === null) {
                                  midWaveDeductByIdx = new Map();
                                }
                                midWaveDeductByIdx.set(j, prevStacks - detStatusStacks);
                              }
                            } else if (
                              detStatusId === 'vulnerable' &&
                              priorEv.type === 'boss_charge_interrupted' &&
                              priorEv.bossUid === ownerUid &&
                              priorEv.vulnerableApplied > 0
                            ) {
                              detStatusStacks = Math.min(
                                99,
                                detStatusStacks + Math.floor(priorEv.vulnerableApplied),
                              );
                            } else if (priorEv.type === 'attack_resolved') {
                              const priorMeta = SKILL_DETONATE_HIGHLIGHT_META_BY_ID.get(
                                priorEv.skillId,
                              );
                              const priorDet = priorMeta?.detonateConsume ?? null;
                              if (
                                priorMeta !== undefined &&
                                priorDet !== null &&
                                priorDet.statusId === detStatusId
                              ) {
                                const priorOwnerUid =
                                  priorDet.from === 'self'
                                    ? priorEv.actorUid
                                    : priorEv.targetUid;
                                const priorCastKey = `${priorEv.actorUid}|${priorEv.skillId}`;
                                if (
                                  priorMeta.isAoe &&
                                  !priorDet.isOffensive &&
                                  priorMeta.baseDamageHitsBeforeDetonate === 0 &&
                                  priorMeta.postDetonatePreDamageApplyCount > 0
                                ) {
                                  if (priorCastFirstHitIdxByKey === null) {
                                    priorCastFirstHitIdxByKey = new Map();
                                  }
                                  if (priorAoeCastHitCountsByKey === null) {
                                    priorAoeCastHitCountsByKey = new Map();
                                  }
                                  const hitCounts = priorAoeCastHitCountsByKey.get(priorCastKey);
                                  const seenTargetHits = hitCounts?.get(priorEv.targetUid) ?? 0;
                                  const maxHitsPerTarget = Math.max(
                                    1,
                                    priorMeta.postDetonateDamageHits,
                                  );
                                  if (
                                    !priorCastFirstHitIdxByKey.has(priorCastKey) ||
                                    hitCounts === undefined ||
                                    seenTargetHits >= maxHitsPerTarget
                                  ) {
                                    priorCastFirstHitIdxByKey.set(priorCastKey, j);
                                    priorAoeCastHitCountsByKey.set(
                                      priorCastKey,
                                      new Map([[priorEv.targetUid, 1]]),
                                    );
                                  } else {
                                    hitCounts.set(priorEv.targetUid, seenTargetHits + 1);
                                  }
                                }
                                const isCurrentSelfCast =
                                  priorDet.from === 'self' &&
                                  priorEv.actorUid === battleEv.sourceId &&
                                  priorEv.skillId === skillId;
                                if (priorOwnerUid === ownerUid && !isCurrentSelfCast) {
                                  const triggerHitIdx = priorDet.isOffensive
                                    ? priorMeta.baseDamageHitsBeforeDetonate + 1
                                    : priorMeta.baseDamageHitsBeforeDetonate > 0
                                      ? priorMeta.baseDamageHitsBeforeDetonate
                                      : priorMeta.hasPostDetonateDamage
                                        ? 1
                                        : 0;
                                  if (triggerHitIdx > 0) {
                                    if (priorDetHitsByKey === null) {
                                      priorDetHitsByKey = new Map();
                                    }
                                    const priorHitKey = `${priorEv.actorUid}|${priorEv.targetUid}|${priorEv.skillId}`;
                                    const seenPriorHits =
                                      (priorDetHitsByKey.get(priorHitKey) ?? 0) + 1;
                                    priorDetHitsByKey.set(priorHitKey, seenPriorHits);
                                    if (seenPriorHits === triggerHitIdx) {
                                      let alreadyConsumedSelfCast = false;
                                      if (priorDet.from === 'self') {
                                        if (priorSelfDetConsumedKeys === null) {
                                          priorSelfDetConsumedKeys = new Set();
                                        }
                                        const selfCastKey = `${priorEv.actorUid}|${priorEv.skillId}`;
                                        if (priorSelfDetConsumedKeys.has(selfCastKey)) {
                                          alreadyConsumedSelfCast = true;
                                        } else {
                                          priorSelfDetConsumedKeys.add(selfCastKey);
                                        }
                                      }
                                      if (!alreadyConsumedSelfCast) {
                                        let postDetReappliedStacks = 0;
                                        let midWavePartialDeducted = 0;
                                        let ownerCleansedMidWave = false;
                                        if (
                                          !priorDet.isOffensive &&
                                          priorMeta.baseDamageHitsBeforeDetonate === 0 &&
                                          priorMeta.postDetonatePreDamageApplyCount > 0
                                        ) {
                                          const firstHitIdx = priorMeta.isAoe
                                            ? (priorCastFirstHitIdxByKey?.get(priorCastKey) ?? j)
                                            : j;
                                          for (let m = firstHitIdx; m < j; m += 1) {
                                            const midEv = lastEvents[m];
                                            if (midEv == null) continue;
                                            const midDeduct = midWaveDeductByIdx?.get(m);
                                            if (
                                              midDeduct === -1 ||
                                              (midEv.type === 'boss_phase_changed' &&
                                                getBossPhaseChangedSnapshot(m, midEv).bossUid ===
                                                  ownerUid &&
                                                detStatusId !== 'ember')
                                            ) {
                                              ownerCleansedMidWave = true;
                                              break;
                                            }
                                            if (midDeduct !== undefined && midDeduct > 0) {
                                              midWavePartialDeducted += midDeduct;
                                            }
                                            if (
                                              midEv.type === 'status_applied' &&
                                              midEv.targetUid === ownerUid &&
                                              midEv.statusId === detStatusId &&
                                              midEv.stacks > 0
                                            ) {
                                              postDetReappliedStacks += Math.floor(midEv.stacks);
                                            }
                                          }
                                          if (!ownerCleansedMidWave) {
                                            let remainingApplies =
                                              priorMeta.postDetonatePreDamageApplyCount;
                                            for (
                                              let k = firstHitIdx - 1;
                                              k >= 0 && remainingApplies > 0;
                                              k -= 1
                                            ) {
                                              const backEv = state.lastEvents[k];
                                              if (backEv == null) continue;
                                              if (
                                                backEv.type === 'status_applied' &&
                                                backEv.targetUid === ownerUid &&
                                                backEv.statusId === detStatusId &&
                                                backEv.stacks > 0
                                              ) {
                                                postDetReappliedStacks += Math.floor(backEv.stacks);
                                                remainingApplies -= 1;
                                                continue;
                                              }
                                              if (
                                                backEv.type === 'attack_resolved' ||
                                                backEv.type === 'status_damage' ||
                                                backEv.type === 'boss_phase_changed' ||
                                                backEv.type === 'boss_charge_interrupted' ||
                                                backEv.type === 'unit_fainted' ||
                                                backEv.type === 'active_switched'
                                              ) {
                                                break;
                                              }
                                            }
                                          }
                                        }
                                        if (!ownerCleansedMidWave) {
                                          const prevStacks = detStatusStacks;
                                          if (postDetReappliedStacks > 0) {
                                            const preDetStacks = Math.max(
                                              0,
                                              detStatusStacks +
                                                midWavePartialDeducted -
                                                postDetReappliedStacks,
                                            );
                                            const postDetBase = priorDet.consumeAll
                                              ? 0
                                              : Math.max(0, preDetStacks - 1);
                                            const remainingAfterMidWave = Math.max(
                                              0,
                                              postDetBase +
                                                postDetReappliedStacks -
                                                midWavePartialDeducted,
                                            );
                                            detStatusStacks = Math.min(
                                              detStatusStacks,
                                              Math.min(99, remainingAfterMidWave),
                                            );
                                          } else {
                                            detStatusStacks = priorDet.consumeAll
                                              ? 0
                                              : Math.max(0, detStatusStacks - 1);
                                          }
                                          if (priorDet.consumeAll) {
                                            if (midWaveDeductByIdx === null) {
                                              midWaveDeductByIdx = new Map();
                                            }
                                            midWaveDeductByIdx.set(j, -1);
                                          } else if (detStatusStacks < prevStacks) {
                                            if (midWaveDeductByIdx === null) {
                                              midWaveDeductByIdx = new Map();
                                            }
                                            midWaveDeductByIdx.set(j, prevStacks - detStatusStacks);
                                          }
                                        }
                                      }
                                    }
                                  }
                                }
                              }
                            }
                          }
                        }
                        if (detStatusStacks > 0) {
                          tacticalHighlight = 'detonate';
                        }
                      }
                    }
                  }
                }
              }
              if (
                tacticalHighlight === undefined &&
                battleEv.effectiveness === 'advantage' &&
                battleEv.targetId !== null
              ) {
                const currBattle = vm.battle ?? feedbackBattle;
                let vulnStacks = 0;
                let targetIsAlly = false;
                if (prevBattleView !== null) {
                  const preFoe = prevBattleView.foes.find(
                    (u) => u != null && u.instanceId === battleEv.targetId,
                  );
                  const preAlly =
                    preFoe === undefined
                      ? prevBattleView.allies.find(
                          (u) => u != null && u.instanceId === battleEv.targetId,
                        )
                      : undefined;
                  targetIsAlly = preAlly !== undefined;
                  const preTargetUnit = preFoe ?? preAlly;
                  if (preTargetUnit !== undefined && Array.isArray(preTargetUnit.statuses)) {
                    for (let sIdx = 0; sIdx < preTargetUnit.statuses.length; sIdx += 1) {
                      const st = preTargetUnit.statuses[sIdx];
                      if (st != null && st.id === 'vulnerable' && st.stacks > 0) {
                        vulnStacks += Math.floor(st.stacks);
                      }
                    }
                  }
                }
                if (!targetIsAlly) {
                  targetIsAlly =
                    !this.scratchFoeUids.has(battleEv.targetId) &&
                    currBattle.allies.some(
                      (u) => u != null && u.instanceId === battleEv.targetId,
                    );
                }
                const preVulnStacks = vulnStacks;
                const isEnemyEotHitOnAlly =
                  targetIsAlly &&
                  (battleEv.sourceId === null || this.scratchFoeUids.has(battleEv.sourceId)) &&
                  ON_TURN_END_SKILL_IDS.has(skillId);
                const isEnemyEotSimEvent = (ev: SimEvent | undefined): boolean =>
                  ev != null &&
                  ((ev.type === 'status_damage' &&
                    ev.statusId === 'corrode' &&
                    this.scratchFoeUids.has(ev.targetUid)) ||
                    (ev.type === 'attack_resolved' &&
                      this.scratchFoeUids.has(ev.actorUid) &&
                      (ON_TURN_END_SKILL_IDS.has(ev.skillId) ||
                        ev.skillId === 'echo_discharge')));
                let enemyEotPreDmgVulnStartIdx = -1;
                if (targetIsAlly && simIdx > 0) {
                  const scanEnd = Math.min(simIdx, state.lastEvents.length);
                  let firstEnemyEotIdx = -1;
                  for (let k = 0; k < scanEnd; k += 1) {
                    if (isEnemyEotSimEvent(state.lastEvents[k])) {
                      firstEnemyEotIdx = k;
                      break;
                    }
                  }
                  if (firstEnemyEotIdx === -1 && isEnemyEotHitOnAlly) {
                    firstEnemyEotIdx = simIdx;
                  }
                  if (firstEnemyEotIdx >= 0) {
                    const firstEnemyEotEv =
                      firstEnemyEotIdx === simIdx
                        ? state.lastEvents[simIdx]
                        : state.lastEvents[firstEnemyEotIdx];
                    const firstEnemyEotSkillId =
                      firstEnemyEotEv != null && firstEnemyEotEv.type === 'attack_resolved'
                        ? firstEnemyEotEv.skillId
                        : firstEnemyEotIdx === simIdx
                          ? skillId
                          : null;
                    const preDmgVulnCount =
                      firstEnemyEotSkillId !== null
                        ? (ON_TURN_END_PRE_DMG_VULN_COUNT_BY_SKILL_ID.get(firstEnemyEotSkillId) ??
                          0)
                        : 0;
                    if (preDmgVulnCount > 0) {
                      let remaining = preDmgVulnCount;
                      for (let k = firstEnemyEotIdx - 1; k >= 0 && remaining > 0; k -= 1) {
                        const prevEv = state.lastEvents[k];
                        if (prevEv == null) continue;
                        if (prevEv.type === 'status_applied') {
                          if (
                            prevEv.targetUid === battleEv.targetId &&
                            prevEv.statusId === 'vulnerable' &&
                            prevEv.stacks > 0
                          ) {
                            enemyEotPreDmgVulnStartIdx = k;
                            remaining -= 1;
                          }
                        } else if (prevEv.type === 'shield_broken') {
                          continue;
                        } else {
                          break;
                        }
                      }
                    }
                  }
                }
                let enemyEotSkippedEmptyDecay = false;
                if (targetIsAlly && preVulnStacks === 0) {
                  const postAllyUnit =
                    (state.phase === 'battle' && vm.battle !== null
                      ? vm.battle.allies.find(
                          (u) => u != null && u.instanceId === battleEv.targetId,
                        )
                      : undefined) ??
                    (Array.isArray(vm.party)
                      ? vm.party.find((u) => u != null && u.instanceId === battleEv.targetId)
                      : undefined);
                  const postAllySimMember =
                    postAllyUnit === undefined && Array.isArray(state.party?.members)
                      ? state.party.members.find((m) => m != null && m.uid === battleEv.targetId)
                      : undefined;
                  const postStatuses =
                    postAllyUnit !== undefined && Array.isArray(postAllyUnit.statuses)
                      ? postAllyUnit.statuses
                      : postAllySimMember !== undefined && Array.isArray(postAllySimMember.statuses)
                        ? postAllySimMember.statuses
                        : undefined;
                  if (postStatuses !== undefined) {
                    let postCurrVuln = 0;
                    for (let sIdx = 0; sIdx < postStatuses.length; sIdx += 1) {
                      const st = postStatuses[sIdx];
                      if (st != null && st.id === 'vulnerable' && st.stacks > 0) {
                        postCurrVuln += Math.floor(st.stacks);
                      }
                    }
                    let totalVulnAppliedInStep = 0;
                    for (let k = 0; k < state.lastEvents.length; k += 1) {
                      const stepEv = state.lastEvents[k];
                      if (
                        stepEv != null &&
                        stepEv.type === 'status_applied' &&
                        stepEv.targetUid === battleEv.targetId &&
                        stepEv.statusId === 'vulnerable' &&
                        stepEv.stacks > 0
                      ) {
                        totalVulnAppliedInStep += Math.floor(stepEv.stacks);
                      }
                    }
                    if (
                      totalVulnAppliedInStep > 0 &&
                      totalVulnAppliedInStep < 99 &&
                      postCurrVuln >= totalVulnAppliedInStep
                    ) {
                      enemyEotSkippedEmptyDecay = true;
                    }
                  }
                }
                let sawPlayerEot = false;
                let sawEnemyEot = false;
                let appliedPlayerEotDecay = false;
                let targetSkippedPlayerEotDecay = false;
                if (simIdx > 0) {
                  const scanEnd = Math.min(simIdx, lastEvents.length);
                  for (let j = 0; j < scanEnd; j += 1) {
                    const priorEv = lastEvents[j];
                    if (priorEv == null) continue;
                    if (targetIsAlly) {
                      const isEnemyEotMarker =
                        j === enemyEotPreDmgVulnStartIdx || isEnemyEotSimEvent(priorEv);
                      if (isEnemyEotMarker) {
                        sawEnemyEot = true;
                        if (!appliedPlayerEotDecay && !targetSkippedPlayerEotDecay) {
                          if (!enemyEotSkippedEmptyDecay) {
                            vulnStacks = Math.max(0, vulnStacks - 1);
                          }
                          appliedPlayerEotDecay = true;
                        }
                      } else if (
                        !sawEnemyEot &&
                        ((priorEv.type === 'status_damage' &&
                          priorEv.statusId === 'corrode' &&
                          !this.scratchFoeUids.has(priorEv.targetUid)) ||
                          (priorEv.type === 'attack_resolved' &&
                            !this.scratchFoeUids.has(priorEv.actorUid) &&
                            ON_TURN_END_SKILL_IDS.has(priorEv.skillId)))
                      ) {
                        sawPlayerEot = true;
                      } else if (
                        !sawPlayerEot &&
                        !sawEnemyEot &&
                        priorEv.type === 'attack_resolved' &&
                        !this.scratchFoeUids.has(priorEv.actorUid) &&
                        priorEv.skillId === 'echo_discharge'
                      ) {
                        let sawPlayerFaintBeforeSwitch = false;
                        let sawFaintDrivenSwitch = false;
                        let sawActiveSkillAfterSwitch = false;
                        for (let k = j + 1; k < scanEnd; k += 1) {
                          const laterEv = state.lastEvents[k];
                          if (laterEv == null) continue;
                          if (
                            k === enemyEotPreDmgVulnStartIdx ||
                            isEnemyEotSimEvent(laterEv)
                          ) {
                            break;
                          }
                          if (!sawFaintDrivenSwitch) {
                            if (laterEv.type === 'unit_fainted' && laterEv.side === 'player') {
                              sawPlayerFaintBeforeSwitch = true;
                            } else if (laterEv.type === 'active_switched') {
                              if (sawPlayerFaintBeforeSwitch) {
                                sawFaintDrivenSwitch = true;
                              } else {
                                break;
                              }
                            } else if (
                              laterEv.type === 'attack_resolved' &&
                              !this.scratchFoeUids.has(laterEv.actorUid) &&
                              laterEv.skillId === 'echo_discharge'
                            ) {
                              break;
                            }
                          } else if (
                            laterEv.type === 'attack_resolved' &&
                            !NON_ACTIVE_SKILL_IDS.has(laterEv.skillId)
                          ) {
                            sawActiveSkillAfterSwitch = true;
                            break;
                          }
                        }
                        if (sawFaintDrivenSwitch && !sawActiveSkillAfterSwitch) {
                          sawPlayerEot = true;
                        }
                      } else if (
                        sawPlayerEot &&
                        !sawEnemyEot &&
                        priorEv.type === 'active_switched'
                      ) {
                        const promotedMatch =
                          prevBattleView?.allies[priorEv.toIndex]?.instanceId ===
                            battleEv.targetId ||
                          currBattle.allies[priorEv.toIndex]?.instanceId === battleEv.targetId ||
                          state.party?.members?.[priorEv.toIndex]?.uid === battleEv.targetId;
                        if (promotedMatch) {
                          targetSkippedPlayerEotDecay = true;
                        }
                      }
                    }
                    if (
                      priorEv.type === 'boss_phase_changed' &&
                      getBossPhaseChangedSnapshot(j, priorEv).bossUid === battleEv.targetId
                    ) {
                      const prevSimEv = j > 0 ? lastEvents[j - 1] : undefined;
                      const preservedBySameActionInterrupt =
                        prevSimEv != null &&
                        prevSimEv.type === 'boss_charge_interrupted' &&
                        prevSimEv.bossUid === battleEv.targetId &&
                        prevSimEv.vulnerableApplied > 0;
                      vulnStacks = preservedBySameActionInterrupt
                        ? Math.floor(prevSimEv.vulnerableApplied)
                        : 0;
                    } else if (
                      priorEv.type === 'status_applied' &&
                      priorEv.targetUid === battleEv.targetId &&
                      priorEv.statusId === 'vulnerable' &&
                      priorEv.stacks > 0
                    ) {
                      vulnStacks = Math.min(99, vulnStacks + Math.floor(priorEv.stacks));
                    } else if (
                      priorEv.type === 'boss_charge_interrupted' &&
                      priorEv.bossUid === battleEv.targetId &&
                      priorEv.vulnerableApplied > 0
                    ) {
                      vulnStacks = Math.min(99, vulnStacks + Math.floor(priorEv.vulnerableApplied));
                    }
                  }
                }
                if (
                  isEnemyEotHitOnAlly &&
                  !appliedPlayerEotDecay &&
                  !targetSkippedPlayerEotDecay &&
                  !enemyEotSkippedEmptyDecay
                ) {
                  vulnStacks = Math.max(0, vulnStacks - 1);
                }
                if (vulnStacks > 0) {
                  tacticalHighlight = 'exploit';
                }
              }
            }
            if (battleEv.kind === 'weakness_add' && battleEv.targetId !== null) {
              const prevMax = this.scratchStatusMaxDelayByUid.get(battleEv.targetId);
              if (prevMax === undefined || motionDelayMs > prevMax) {
                this.scratchStatusMaxDelayByUid.set(battleEv.targetId, motionDelayMs);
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
              tacticalHighlight,
              isEmberBuff,
            );
            if (mappedCue === 'boss-gong' && !skipAudio) {
              playedBossGong = true;
            }
            if ((battleEv.kind === 'shield_break' || mappedCue === 'shield-break') && !skipAudio) {
              playedShieldBreakInStep = true;
            }
            if (battleEv.kind === 'bind_attempt') {
              sawBindAttemptInStep = true;
              if (typeof battleEv.targetId === 'string' && battleEv.targetId.length > 0) {
                lastBindAttemptTargetId = battleEv.targetId;
              }
            } else if (battleEv.kind === 'bind_success') {
              passedBindSuccess = true;
              if (motionDelayMs > 0) {
                const resolvedBindTargetId =
                  battleEv.targetId ??
                  fallbackBindTargetId ??
                  layoutBattle.binding?.targetInstanceId ??
                  null;
                if (resolvedBindTargetId !== null && motionDelayMs >= bindSuccessTargetDelayMs) {
                  bindSuccessTargetId = resolvedBindTargetId;
                  bindSuccessTargetDelayMs = motionDelayMs;
                }
                postBindDelayFloorMs = Math.min(
                  620,
                  Math.max(postBindDelayFloorMs, motionDelayMs + (this.reducedMotion ? 80 : 120)),
                );
                hitLightBatchIdx = 0;
              }
            } else if (battleEv.kind === 'bind_fail_rage' && motionDelayMs > 0) {
              postBindDelayFloorMs = Math.min(
                620,
                Math.max(
                  postBindDelayFloorMs,
                  motionDelayMs +
                    (this.reducedMotion ? 100 : compactBossUltStep ? 120 : 160),
                ),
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
          for (let i = 0; i < lastEvents.length; i += 1) {
            const ev = lastEvents[i];
            if (ev != null && ev.type === 'unit_fainted') {
              const faintPos = isOngoingBattle
                ? (this.scratchNextPos.get(ev.uid) ??
                  this.scratchPrevPos.get(ev.uid) ??
                  BATTLE_STAGE_SLOTS.foeFront)
                : (this.scratchPrevPos.get(ev.uid) ??
                  this.scratchNextPos.get(ev.uid) ??
                  BATTLE_STAGE_SLOTS.foeFront);
              const directHitDelayMs = this.scratchLastHitDelayMsByUid.get(ev.uid);
              let defeatDelayMs: number;
              if (directHitDelayMs !== undefined) {
                defeatDelayMs = Math.min(800, directHitDelayMs + 35);
              } else {
                const killerBeat = this.scratchLastHitBeatByUid.get(ev.uid) ?? 0;
                const beatDefeatDelayMs = compressBossUltBeats
                  ? computeBeatBaseDelayMs(killerBeat) + 35
                  : !this.reducedMotion && killerBeat >= 4
                    ? Math.min(600, 420 + (killerBeat - 3) * 90) + 35
                    : Math.min(420, killerBeat * 200) + 35;
                const isInterruptBacklashDefeat = lastEvents.some(
                  (e) => e != null && e.type === 'boss_charge_interrupted' && e.bossUid === ev.uid,
                );
                const baseHitDelayMs = isInterruptBacklashDefeat ? maxStepMotionDelayMs : 0;
                defeatDelayMs = Math.min(
                  800,
                  Math.max(beatDefeatDelayMs, baseHitDelayMs + 35),
                );
              }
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
              const prevFoeDirectHitDelayMs =
                this.scratchLastHitDelayMsByUid.get(prevPrimaryFoe.instanceId);
              const prevFoeDefeatDelayMs =
                this.scratchDefeatDelayByUid.get(prevPrimaryFoe.instanceId);
              const hitPromoteDelayMs =
                prevFoeDirectHitDelayMs === undefined ||
                prevFoeDirectHitDelayMs > 0 ||
                prevPrimaryFoe.isBoss
                  ? (prevFoeDefeatDelayMs ?? prevFoeDirectHitDelayMs ?? 0)
                  : 0;
              const prevFoeBindDelayMs =
                bindSuccessTargetId !== null
                  ? bindSuccessTargetId === prevPrimaryFoe.instanceId
                    ? bindSuccessTargetDelayMs
                    : 0
                  : hadPactSuccess &&
                      bindSuccessDelayMs > 0 &&
                      !this.scratchFaintedOrRemovedUids.has(prevPrimaryFoe.instanceId)
                    ? bindSuccessDelayMs
                    : 0;
              const promoteDelayMs = Math.max(hitPromoteDelayMs, prevFoeBindDelayMs);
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

          for (let i = 0; i < lastEvents.length; i += 1) {
            const ev = lastEvents[i];
            if (ev != null && ev.type === 'unit_fainted') {
              const delayMs = this.scratchDefeatDelayByUid.get(ev.uid) ?? 0;
              const defeatAudioDelaySec = delayMs > 0 ? Math.min(0.85, delayMs / 1000) : 0;
              this.audio?.playCue?.(
                'unit-defeat',
                defeatAudioDelaySec > 0 ? { delaySec: defeatAudioDelaySec } : undefined,
              );
              if (defeatAudioDelaySec > 0.02 + 1e-6) {
                const ownedBySlainBossDefeatCeremony =
                  hasBossStageEvents &&
                  state.phase !== 'gameover' &&
                  lastEvents.some(
                    (e) =>
                      e != null &&
                      e.type === 'boss_defeated' &&
                      e.outcome === 'slain' &&
                      e.bossUid === ev.uid,
                  );
                if (!ownedBySlainBossDefeatCeremony) {
                  this.scheduleDelayedBossAudio(defeatAudioDelaySec, (nextDelaySec) => {
                    this.audio?.playCue?.('unit-defeat', { delaySec: nextDelaySec });
                  });
                }
              }
            }
          }
        }

        if (shouldCheckShieldGain) {
          let playedAllyShieldGain = false;
          let playedFoeShieldGain = false;
          const prevTurnOrder = Array.isArray(prevBattleView?.turnOrder)
            ? prevBattleView.turnOrder
            : null;
          const nextBattleForOrder = vm.battle ?? feedbackBattle;
          const resolveTurnOrderSlotIdx = (targetUid: string, targetIsFoe: boolean): number => {
            if (prevTurnOrder === null || prevTurnOrder.length === 0) {
              return -1;
            }
            for (let i = 0; i < prevTurnOrder.length; i += 1) {
              const slot = prevTurnOrder[i];
              if (slot != null && slot.instanceId === targetUid) {
                return i;
              }
            }
            if (!targetIsFoe) {
              for (let i = 0; i < prevTurnOrder.length; i += 1) {
                const slot = prevTurnOrder[i];
                if (slot != null && slot.side === 'ally') {
                  return i;
                }
              }
            }
            return -1;
          };
          const resolveUnitOrderRank = (
            targetUid: string,
            targetIsFoe: boolean,
          ): { readonly spd: number; readonly isFoe: boolean; readonly slotIndex: number } | null => {
            const readList = (battleView: BattleView | null): readonly UnitView[] | null => {
              if (battleView == null) return null;
              const list = targetIsFoe ? battleView.foes : battleView.allies;
              return Array.isArray(list) ? list : null;
            };
            const findInList = (
              list: readonly UnitView[] | null,
            ): { readonly spd: number; readonly isFoe: boolean; readonly slotIndex: number } | null => {
              if (list === null) return null;
              if (!targetIsFoe) {
                // Player turn-queue slot uses the start-of-turn active ally's speed (combat.ts buildSpeedTurnQueue).
                for (let i = 0; i < list.length; i += 1) {
                  const u = list[i];
                  if (
                    u != null &&
                    u.isActive === true &&
                    typeof u.spd === 'number' &&
                    Number.isFinite(u.spd)
                  ) {
                    return { spd: u.spd, isFoe: false, slotIndex: i };
                  }
                }
              }
              for (let i = 0; i < list.length; i += 1) {
                const u = list[i];
                if (
                  u != null &&
                  u.instanceId === targetUid &&
                  typeof u.spd === 'number' &&
                  Number.isFinite(u.spd)
                ) {
                  return { spd: u.spd, isFoe: targetIsFoe, slotIndex: i };
                }
              }
              return null;
            };
            const fromPrev = findInList(readList(prevBattleView));
            if (fromPrev !== null) {
              return fromPrev;
            }
            const fromNext = findInList(readList(nextBattleForOrder));
            if (fromNext !== null) {
              return fromNext;
            }
            const stateUnits = targetIsFoe ? state.battle?.enemies : state.party?.members;
            if (Array.isArray(stateUnits)) {
              const buildStateRank = (
                u: (typeof stateUnits)[number],
                slotIndex: number,
              ): { readonly spd: number; readonly isFoe: boolean; readonly slotIndex: number } | null => {
                if (u == null || typeof u.spd !== 'number' || !Number.isFinite(u.spd)) {
                  return null;
                }
                let sealStacks = 0;
                if (Array.isArray(u.statuses)) {
                  for (let s = 0; s < u.statuses.length; s += 1) {
                    const st = u.statuses[s];
                    if (st != null && st.id === 'seal' && Number.isFinite(st.stacks)) {
                      sealStacks = st.stacks;
                      break;
                    }
                  }
                }
                const slow = sealStacks >= 3 ? Math.min(4, sealStacks - 2) : 0;
                return {
                  spd: Math.max(1, Math.floor(u.spd) - slow),
                  isFoe: targetIsFoe,
                  slotIndex,
                };
              };
              if (!targetIsFoe) {
                const activeIdx = state.party?.activeIndex;
                if (
                  typeof activeIdx === 'number' &&
                  Number.isInteger(activeIdx) &&
                  activeIdx >= 0 &&
                  activeIdx < stateUnits.length
                ) {
                  const activeRank = buildStateRank(stateUnits[activeIdx], activeIdx);
                  if (activeRank !== null) {
                    return activeRank;
                  }
                }
              }
              for (let i = 0; i < stateUnits.length; i += 1) {
                const u = stateUnits[i];
                if (u != null && u.uid === targetUid) {
                  const matchedRank = buildStateRank(u, i);
                  if (matchedRank !== null) {
                    return matchedRank;
                  }
                }
              }
            }
            return null;
          };
          const didBeatActorActBeforeShield = (
            actorUid: string,
            shieldUid: string,
            shieldIsFoe: boolean,
            shieldPrev: number,
          ): boolean => {
            // 1. Direct sim-event proof: if the unit had no prior shield and this actor's attack was blocked by shield,
            //    the shield gain MUST have occurred before this actor's attack.
            if (shieldPrev <= 0) {
              for (let i = 0; i < lastEvents.length; i += 1) {
                const ev = lastEvents[i];
                if (
                  ev != null &&
                  ev.type === 'attack_resolved' &&
                  ev.actorUid === actorUid &&
                  ev.targetUid === shieldUid &&
                  ev.blockedByShield > 0
                ) {
                  return false;
                }
              }
            }
            const actorIsFoe = this.scratchFoeUids.has(actorUid);
            // 2. Explicit start-of-turn speed queue from prevBattleView.turnOrder.
            const actorOrderIdx = resolveTurnOrderSlotIdx(actorUid, actorIsFoe);
            const shieldOrderIdx = resolveTurnOrderSlotIdx(shieldUid, shieldIsFoe);
            if (actorOrderIdx >= 0 && shieldOrderIdx >= 0) {
              return actorOrderIdx < shieldOrderIdx;
            }
            // 3. Speed-based turn order fallback mirroring combat.ts buildSpeedTurnQueue (SPD desc -> ally wins tie -> slot asc).
            const actorRank = resolveUnitOrderRank(actorUid, actorIsFoe);
            const shieldRank = resolveUnitOrderRank(shieldUid, shieldIsFoe);
            if (actorRank !== null && shieldRank !== null) {
              if (actorRank.spd !== shieldRank.spd) {
                return actorRank.spd > shieldRank.spd;
              }
              if (actorRank.isFoe !== shieldRank.isFoe) {
                return !actorRank.isFoe;
              }
              return actorRank.slotIndex < shieldRank.slotIndex;
            }
            // 4. Last-resort fallback when neither turnOrder nor unit SPD metadata is available.
            return actorIsFoe !== shieldIsFoe;
          };
          for (const [uid, nextShield] of this.scratchNextShield) {
            if (!this.scratchPrevShield.has(uid)) {
              continue;
            }
            const prevShield = this.scratchPrevShield.get(uid);
            if (
              prevShield === undefined ||
              !Number.isFinite(nextShield) ||
              !Number.isFinite(prevShield) ||
              nextShield <= prevShield
            ) {
              continue;
            }
            const isBossUid =
              this.scratchNextBoss.has(uid) ||
              this.scratchPrevBoss.has(uid) ||
              state.battle?.bossState?.bossUid === uid ||
              lastEvents.some(
                (e, idx) =>
                  e != null &&
                  ((e.type === 'boss_phase_changed' &&
                    getBossPhaseChangedSnapshot(idx, e).bossUid === uid) ||
                    (e.type === 'boss_charge_started' && e.bossUid === uid)),
              );
            if (isBossUid) {
              continue;
            }
            const isFoeUid = this.scratchFoeUids.has(uid);
            if ((isFoeUid && playedFoeShieldGain) || (!isFoeUid && playedAllyShieldGain)) {
              continue;
            }
            const rawShieldElem = this.scratchMergedElem.get(uid);
            const shieldElem = isValidElementId(rawShieldElem) ? rawShieldElem : undefined;
            const directActorDelayMs = this.scratchLastActorDelayMsByUid.get(uid);
            let shieldDelayMs: number;
            if (directActorDelayMs !== undefined) {
              shieldDelayMs = directActorDelayMs;
            } else {
              let hasPriorBeatActor = false;
              let maxPriorActorDelayMs = 0;
              for (const [actorUid, actorDelayMs] of this.scratchLastActorDelayMsByUid) {
                if (didBeatActorActBeforeShield(actorUid, uid, isFoeUid, prevShield)) {
                  hasPriorBeatActor = true;
                  if (actorDelayMs > maxPriorActorDelayMs) {
                    maxPriorActorDelayMs = actorDelayMs;
                  }
                }
              }
              shieldDelayMs = !hasPriorBeatActor
                ? 0
                : maxPriorActorDelayMs > 0
                  ? Math.min(800, maxPriorActorDelayMs + 45)
                  : 200;
            }
            const shieldDelaySec =
              shieldDelayMs > 0 ? Math.min(0.85, shieldDelayMs / 1000) : undefined;
            if (shieldElem !== undefined || shieldDelaySec !== undefined) {
              this.audio?.playShieldGainSfx?.({
                ...(shieldElem !== undefined ? { element: shieldElem } : {}),
                ...(shieldDelaySec !== undefined ? { delaySec: shieldDelaySec } : {}),
              });
            } else {
              this.audio?.playShieldGainSfx?.();
            }
            if (isFoeUid) {
              playedFoeShieldGain = true;
            } else {
              playedAllyShieldGain = true;
            }
            playedShieldGainSfx = true;
            if (playedAllyShieldGain && playedFoeShieldGain) {
              break;
            }
          }
        }
      }

      const isCrossBattleStep = lastEvents.some(
        (ev) => ev != null && (ev.type === 'encounter_triggered' || ev.type === 'boss_appeared'),
      );
      if (
        !deferBattleStartEvents &&
        !isCrossBattleStep &&
        prevBattleView != null &&
        vm.battle != null &&
        state.phase === 'battle' &&
        safeInt(vm.battle.turn, 0) >= safeInt(prevBattleView.turn, 0)
      ) {
        if (this.scratchNextPos.size === 0) {
          this.populateBattleUnitScratch(
            vm.battle,
            this.scratchNextPos,
            this.scratchNextElem,
            this.scratchNextBoss,
            this.scratchNextShield,
            this.scratchFoeUids,
          );
        }
        const recentEvs = Array.isArray(vm.battle.recentEvents) ? vm.battle.recentEvents : [];
        const utilSourceUids = new Set<string>();
        const utilDamagedOrBrokenUids = new Set<string>();
        for (let i = 0; i < recentEvs.length; i += 1) {
          const ev = recentEvs[i];
          if (ev == null) continue;
          if (ev.sourceId !== null) {
            utilSourceUids.add(ev.sourceId);
          }
          if (
            ev.targetId !== null &&
            (ev.kind === 'hit' ||
              ev.kind === 'crit' ||
              ev.kind === 'shield_break' ||
              ev.kind === 'corrode_tick' ||
              ev.kind === 'echo_discharge')
          ) {
            utilDamagedOrBrokenUids.add(ev.targetId);
          }
        }
        const bossShieldGainSuppressedUids = new Set<string>();
        for (let i = 0; i < lastEvents.length; i += 1) {
          const ev = lastEvents[i];
          if (ev == null) continue;
          if (ev.type === 'boss_phase_changed') {
            const phaseSnap = getBossPhaseChangedSnapshot(i, ev);
            if (phaseSnap.shieldGained > 0 && phaseSnap.bossUid.length > 0) {
              bossShieldGainSuppressedUids.add(phaseSnap.bossUid);
            }
          } else if (ev.type === 'boss_charge_started' && ev.shieldGained > 0) {
            bossShieldGainSuppressedUids.add(ev.bossUid);
          }
        }
        const prevUnitsById = new Map<string, (typeof prevBattleView.allies)[number]>();
        const prevAllies = Array.isArray(prevBattleView.allies) ? prevBattleView.allies : [];
        const prevFoes = Array.isArray(prevBattleView.foes) ? prevBattleView.foes : [];
        for (let i = 0; i < prevAllies.length; i += 1) {
          const u = prevAllies[i];
          if (u != null) prevUnitsById.set(u.instanceId, u);
        }
        for (let i = 0; i < prevFoes.length; i += 1) {
          const u = prevFoes[i];
          if (u != null) prevUnitsById.set(u.instanceId, u);
        }
        const ensureBeginTurnStepForUtility = (): void => {
          if (!calledBeginTurnStep) {
            this.vfx.beginTurnStep();
            this.foeTrailHoldRemainingSecByUid?.clear();
            calledBeginTurnStep = true;
          }
        };
        let synthesizedUtility = false;
        let synthesizedNonShieldUtility = false;
        let firstUtilityElement: ElementId | undefined;
        let synthIdx = 0;
        const nextAllies = Array.isArray(vm.battle.allies) ? vm.battle.allies : [];
        const nextFoes = Array.isArray(vm.battle.foes) ? vm.battle.foes : [];
        const allNextUnits = [...nextAllies, ...nextFoes];
        for (let i = 0; i < allNextUnits.length; i += 1) {
          const nextUnit = allNextUnits[i];
          if (nextUnit == null || safeInt(nextUnit.hp, 0) <= 0) continue;
          const prevUnit = prevUnitsById.get(nextUnit.instanceId);
          if (prevUnit == null) continue;
          const unitPos =
            this.scratchNextPos.get(nextUnit.instanceId) ??
            this.scratchPrevPos.get(nextUnit.instanceId);
          if (unitPos === undefined) continue;
          const prevStatusDelay = this.scratchStatusMaxDelayByUid.get(nextUnit.instanceId);
          let unitStaggerMs =
            prevStatusDelay !== undefined ? Math.min(800, prevStatusDelay + 110) : 0;
          const deltaShield = safeInt(nextUnit.shield, 0) - safeInt(prevUnit.shield, 0);
          if (deltaShield > 0 && !bossShieldGainSuppressedUids.has(nextUnit.instanceId)) {
            ensureBeginTurnStepForUtility();
            this.vfx.trigger(
              {
                id: `synth_util_${state.tick}_${synthIdx++}`,
                kind: 'weakness_add',
                sourceId: nextUnit.instanceId,
                targetId: nextUnit.instanceId,
                value: deltaShield,
                effectiveness: null,
                label: `盾+${deltaShield}`,
              },
              {
                targetPos: unitPos,
                element: nextUnit.element,
                ...(unitStaggerMs > 0 ? { delayMs: unitStaggerMs } : {}),
              },
            );
            unitStaggerMs = Math.min(800, unitStaggerMs + 110);
            synthesizedUtility = true;
            if (firstUtilityElement === undefined) firstUtilityElement = nextUnit.element;
          } else if (deltaShield < 0 && !utilDamagedOrBrokenUids.has(nextUnit.instanceId)) {
            ensureBeginTurnStepForUtility();
            const stripped = -deltaShield;
            this.vfx.trigger(
              {
                id: `synth_util_${state.tick}_${synthIdx++}`,
                kind: 'weakness_add',
                sourceId: null,
                targetId: nextUnit.instanceId,
                value: stripped,
                effectiveness: null,
                label: `剥盾 -${stripped}`,
              },
              {
                targetPos: unitPos,
                element: nextUnit.element,
                ...(unitStaggerMs > 0 ? { delayMs: unitStaggerMs } : {}),
              },
            );
            unitStaggerMs = Math.min(800, unitStaggerMs + 110);
            synthesizedUtility = true;
            synthesizedNonShieldUtility = true;
            if (firstUtilityElement === undefined) firstUtilityElement = nextUnit.element;
          }
          const deltaCharge = safeInt(nextUnit.charge, 0) - safeInt(prevUnit.charge, 0);
          if (deltaCharge > 0 && (!utilSourceUids.has(nextUnit.instanceId) || deltaCharge >= 2)) {
            ensureBeginTurnStepForUtility();
            this.vfx.trigger(
              {
                id: `synth_util_${state.tick}_${synthIdx++}`,
                kind: 'weakness_add',
                sourceId: nextUnit.instanceId,
                targetId: nextUnit.instanceId,
                value: deltaCharge,
                effectiveness: null,
                label: `充能+${deltaCharge}`,
              },
              {
                targetPos: unitPos,
                element: nextUnit.element,
                ...(unitStaggerMs > 0 ? { delayMs: unitStaggerMs } : {}),
              },
            );
            synthesizedUtility = true;
            synthesizedNonShieldUtility = true;
            if (firstUtilityElement === undefined) firstUtilityElement = nextUnit.element;
          }
        }
        if (
          synthesizedUtility &&
          !playedBattleAudio &&
          (!playedShieldGainSfx || synthesizedNonShieldUtility)
        ) {
          this.audio.playCue('ui-click', {
            variant: 'confirm',
            ...(firstUtilityElement !== undefined ? { element: firstUtilityElement } : {}),
          });
          playedBattleAudio = true;
        }
      }

      if (deferBattleStartEvents) {
        if (hasBossStageEvents) {
          if (this.pendingBattleStartFeedback === null) {
            this.pendingBattleStartFeedback = { state, vm, prevBattleView };
          }
          if (
            this.pendingBattleStartFeedback?.state === state &&
            lastEvents.some(
              (e) =>
                e != null &&
                e.type === 'boss_defeated' &&
                typeof e.floor === 'number' &&
                typeof state.maxFloors === 'number' &&
                e.floor >= state.maxFloors,
            )
          ) {
            playedVictoryFanfare = true;
          }
        }
      } else if (hasBossStageEvents) {
        // Cancel any un-fired prior-turn ceremonies and advance stepGen before scheduling this turn's ceremonies.
        // Skip re-clearing if this step already cleared prior-turn ceremonies before queuing unit-defeat audio.
        if (!clearedPendingBossCeremoniesInStep) {
          this.clearPendingBossCeremonies();
          clearedPendingBossCeremoniesInStep = true;
        }
        this.bossStageDirector.beginStep();
        let maxFoeHitDelayMs = 0;
        const partyMembers = Array.isArray(state.party?.members) ? state.party.members : null;
        for (const foeUid of this.scratchLastHitDelayMsByUid.keys()) {
          const isPlayerUid =
            partyMembers !== null && partyMembers.some((m) => m != null && m.uid === foeUid);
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
        let hasBossInterruptEvent = false;
        let hasBossChargeStartedEvent = false;
        const lastElementShiftIdxByBossUid = new Map<string, number>();
        for (let i = 0; i < lastEvents.length; i += 1) {
          const evItem = lastEvents[i];
          const evType = evItem?.type;
          if (evType === 'boss_phase_changed' && firstPhaseChangedIdx < 0) {
            firstPhaseChangedIdx = i;
          } else if (evType === 'boss_element_shifted') {
            lastElementShiftIdxByBossUid.set(evItem.bossUid, i);
          } else if (evType === 'boss_defeated') {
            hasBossDefeatedEvent = true;
          } else if (evType === 'boss_ultimate_unleashed') {
            hasBossUltimateUnleashedEvent = true;
          } else if (evType === 'boss_charge_interrupted') {
            hasBossInterruptEvent = true;
          } else if (evType === 'boss_charge_started') {
            hasBossChargeStartedEvent = true;
          }
        }
        if (
          firstPhaseChangedIdx >= 0 ||
          hasBossDefeatedEvent ||
          hasBossUltimateUnleashedEvent ||
          hasBossInterruptEvent ||
          hasBossChargeStartedEvent
        ) {
          this.bossStageDirector.clearStalePriorTurnBanners();
          this.vfx.clearPendingExternalFlashes?.();
        } else {
          this.bossStageDirector?.clearStalePriorTurnBanners?.();
          this.vfx?.clearPendingExternalFlashes?.();
        }
        const getFirstPhaseChangedSnap = (): BossPhaseChangedSnapshot | undefined => {
          if (firstPhaseChangedIdx < 0) return undefined;
          const evItem = lastEvents[firstPhaseChangedIdx];
          return evItem != null && evItem.type === 'boss_phase_changed'
            ? getBossPhaseChangedSnapshot(firstPhaseChangedIdx, evItem)
            : undefined;
        };
        const SEQUENTIAL_BOSS_CEREMONY_STAGGER_MS = 260;
        const phaseDelayByEvIdx = new Map<number, number>();
        const firstPhaseVisualDelayMsByBossUid = new Map<string, number>();
        const firstShiftVisualDelayMsByBossUid = new Map<string, number>();
        let phaseCeremonyCount = 0;
        let lastPhaseCeremonyDelayMs = -1;
        let shiftCeremonyCount = 0;
        const findNearestPrecedingPhaseEntry = (
          beforeIdx: number,
        ): {
          readonly index: number;
          readonly ev: Extract<SimEvent, { readonly type: 'boss_phase_changed' }>;
        } | null => {
          for (let i = beforeIdx - 1; i >= 0; i -= 1) {
            const candidate = lastEvents[i];
            if (candidate != null && candidate.type === 'boss_phase_changed') {
              return { index: i, ev: candidate };
            }
          }
          return null;
        };

        for (let evIdx = 0; evIdx < lastEvents.length; evIdx += 1) {
          const ev = lastEvents[evIdx];
          if (ev == null) continue;
          if (state.phase === 'gameover' && ev.type !== 'boss_ultimate_unleashed') continue;
          switch (ev.type) {
            case 'boss_phase_changed': {
              if (state.phase === 'gameover') break;
              const phaseSnap = getBossPhaseChangedSnapshot(evIdx, ev);
              const meta = getBossPresentationMeta(phaseSnap.archetypeId, phaseSnap.toPhase);
              const details: string[] = [];
              if (phaseSnap.shieldGained > 0) details.push(`护盾 +${phaseSnap.shieldGained}`);
              if (phaseSnap.spdDelta > 0) details.push(`速度 +${phaseSnap.spdDelta}`);
              if (doesBossPhaseTransitionCleanseMinor(phaseSnap.archetypeId, phaseSnap.rawToPhase)) {
                details.push('净异留虚弱');
              }
              const basePhaseDelayMs = Math.max(
                resolveBossCeremonyDelayMs(phaseSnap.bossUid),
                lastBossInterruptDelayMs,
              );
              const bossPhaseDelayMs =
                lastPhaseCeremonyDelayMs >= 0
                  ? Math.max(basePhaseDelayMs, lastPhaseCeremonyDelayMs + SEQUENTIAL_BOSS_CEREMONY_STAGGER_MS)
                  : basePhaseDelayMs;
              phaseDelayByEvIdx.set(evIdx, bossPhaseDelayMs);
              lastPhaseCeremonyDelayMs = bossPhaseDelayMs;
              const existingPhaseVisualDelayMs = firstPhaseVisualDelayMsByBossUid.get(phaseSnap.bossUid);
              const phaseVisualDelayMs =
                existingPhaseVisualDelayMs !== undefined ? existingPhaseVisualDelayMs : bossPhaseDelayMs;
              if (existingPhaseVisualDelayMs === undefined) {
                firstPhaseVisualDelayMsByBossUid.set(phaseSnap.bossUid, phaseVisualDelayMs);
              }
              const phaseSeedSalt =
                phaseCeremonyCount > 0 ? Math.imul(phaseCeremonyCount, 0x9e3779b9) : 0;
              phaseCeremonyCount += 1;
              const phasePayload = {
                fromPhase: phaseSnap.fromPhase,
                toPhase: phaseSnap.toPhase,
                phaseTitle: meta.phaseTitle,
                detailTag: details.join(' · '),
                bossPos: BATTLE_STAGE_SLOTS.foeFront,
                viewportWidth: VIEWPORT.width,
                viewportHeight: VIEWPORT.height,
                seed: (state.seed ^ state.tick ^ phaseSeedSalt) >>> 0,
              };
              const phaseAudioDelaySec =
                phaseVisualDelayMs > 0 ? Math.min(0.85, phaseVisualDelayMs / 1000) : 0;
              this.scheduleBossCeremony(
                phaseVisualDelayMs,
                () => {
                  this.bossStageDirector.triggerPhaseChange(phasePayload);
                },
                !playedBossGong && phaseVisualDelayMs > 0
                  ? { audioCue: 'boss-gong', audioDelaySec: phaseAudioDelaySec }
                  : undefined,
              );
              if (!playedBossGong) {
                if (phaseVisualDelayMs > 0) {
                  this.audio?.playCue?.('boss-gong', {
                    delaySec: phaseAudioDelaySec,
                  });
                } else {
                  this.audio?.playCue?.('boss-gong');
                }
                playedBossGong = true;
              }
              break;
            }
            case 'boss_charge_started': {
              const chargeDelaySec =
                maxStepMotionDelayMs > 0 ? Math.min(0.85, maxStepMotionDelayMs / 1000) : undefined;
              const playChargeGong = !playedBossGong;
              if (playChargeGong) {
                if (chargeDelaySec !== undefined) {
                  this.audio?.playCue?.('boss-gong', { delaySec: chargeDelaySec });
                } else {
                  this.audio?.playCue?.('boss-gong');
                }
                playedBossGong = true;
              }
              const chargeElem = isValidElementId(ev.element) ? ev.element : undefined;
              if (chargeElem !== undefined || chargeDelaySec !== undefined) {
                this.audio?.playBossChargeSfx?.({
                  ...(chargeElem !== undefined ? { element: chargeElem } : {}),
                  ...(chargeDelaySec !== undefined ? { delaySec: chargeDelaySec } : {}),
                });
              } else {
                this.audio?.playBossChargeSfx?.();
              }
              if (chargeDelaySec !== undefined) {
                this.scheduleDelayedBossAudio(chargeDelaySec, (nextDelaySec) => {
                  if (playChargeGong) {
                    this.audio?.playCue?.('boss-gong', { delaySec: nextDelaySec });
                  }
                  this.audio?.playBossChargeSfx?.({
                    ...(chargeElem !== undefined ? { element: chargeElem } : {}),
                    delaySec: nextDelaySec,
                  });
                });
              }
              break;
            }
            case 'boss_charge_interrupted': {
              if (state.phase === 'gameover') break;
              const bossDefeatedEv = lastEvents.find((e) => e != null && e.type === 'boss_defeated');
              let precedingPhaseEntry: {
                readonly index: number;
                readonly ev: Extract<SimEvent, { readonly type: 'boss_phase_changed' }>;
              } | null = null;
              let followingPhaseEntry: {
                readonly index: number;
                readonly ev: Extract<SimEvent, { readonly type: 'boss_phase_changed' }>;
              } | null = null;
              let prePhaseCount = 0;
              let chargeStartedSincePrePhase = false;
              for (let i = 0; i < lastEvents.length; i += 1) {
                const candidate = lastEvents[i];
                if (candidate == null) continue;
                if (candidate.type === 'boss_phase_changed') {
                  if (i < evIdx) {
                    precedingPhaseEntry = { index: i, ev: candidate };
                    prePhaseCount += 1;
                    chargeStartedSincePrePhase = false;
                  } else if (i > evIdx && followingPhaseEntry === null) {
                    followingPhaseEntry = { index: i, ev: candidate };
                  }
                } else if (
                  candidate.type === 'boss_charge_started' &&
                  i < evIdx &&
                  prePhaseCount > 0
                ) {
                  chargeStartedSincePrePhase = true;
                }
              }
              const precedingPhaseSnap =
                precedingPhaseEntry !== null
                  ? getBossPhaseChangedSnapshot(precedingPhaseEntry.index, precedingPhaseEntry.ev)
                  : undefined;
              const followingPhaseSnap =
                followingPhaseEntry !== null
                  ? getBossPhaseChangedSnapshot(followingPhaseEntry.index, followingPhaseEntry.ev)
                  : undefined;
              const firstPhaseSnap = getFirstPhaseChangedSnap();
              const archId =
                state.battle?.bossState?.archetypeId ??
                (precedingPhaseSnap !== undefined &&
                isKnownBossArchetypeId(precedingPhaseSnap.archetypeId)
                  ? precedingPhaseSnap.archetypeId
                  : undefined) ??
                (followingPhaseSnap !== undefined &&
                isKnownBossArchetypeId(followingPhaseSnap.archetypeId)
                  ? followingPhaseSnap.archetypeId
                  : undefined) ??
                (firstPhaseSnap !== undefined && isKnownBossArchetypeId(firstPhaseSnap.archetypeId)
                  ? firstPhaseSnap.archetypeId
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
              const interruptUsePreToPhase =
                precedingPhaseSnap !== undefined &&
                (chargeStartedSincePrePhase ||
                  prePhaseCount >= 2 ||
                  followingPhaseSnap !== undefined);
              const phase =
                ev.phase ??
                (interruptUsePreToPhase
                  ? precedingPhaseSnap?.toPhase
                  : precedingPhaseSnap?.fromPhase) ??
                followingPhaseSnap?.fromPhase ??
                (bossDefeatedEv?.type === 'boss_defeated'
                  ? bossDefeatedEv.finalPhase
                  : undefined) ??
                state.battle?.bossState?.phase ??
                prevBattleView?.bossStage?.phase ??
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
              const interruptBossPos =
                this.scratchNextPos.get(ev.bossUid) ??
                this.scratchPrevPos.get(ev.bossUid) ??
                BATTLE_STAGE_SLOTS.foeFront;
              const rawInterruptBossElem =
                this.scratchMergedElem.get(ev.bossUid) ??
                (state.battle != null && Array.isArray(state.battle.enemies)
                  ? state.battle.enemies.find((e) => e != null && e.uid === ev.bossUid)?.element
                  : undefined) ??
                (feedbackBattle != null && Array.isArray(feedbackBattle.foes)
                  ? feedbackBattle.foes.find((f) => f != null && f.instanceId === ev.bossUid)
                      ?.element
                  : undefined) ??
                (prevBattleView != null && Array.isArray(prevBattleView.foes)
                  ? prevBattleView.foes.find((f) => f != null && f.instanceId === ev.bossUid)
                      ?.element
                  : undefined) ??
                vm.battle?.bossStage?.element ??
                prevBattleView?.bossStage?.element;
              const interruptBossElem = isValidElementId(rawInterruptBossElem)
                ? rawInterruptBossElem
                : undefined;
              const interruptPayload = {
                ultimateName: meta.ultimateName,
                selfDamage: ev.selfDamage,
                vulnerableApplied: ev.vulnerableApplied,
                bossPos: interruptBossPos,
                seed: (state.seed ^ state.tick) >>> 0,
              };
              this.vfx.triggerBossChargeInterrupt?.(ev.bossUid, interruptBossPos, interruptDelayMs, {
                ...(interruptBossElem !== undefined ? { element: interruptBossElem } : {}),
                selfDamage: ev.selfDamage,
                seed: (state.seed ^ state.tick) >>> 0,
              });
              const interruptAudioDelaySec =
                interruptDelayMs > 0 ? Math.min(0.85, interruptDelayMs / 1000) : 0;
              this.scheduleBossCeremony(
                interruptDelayMs,
                () => {
                  this.bossStageDirector.triggerChargeInterrupt(interruptPayload);
                },
                interruptDelayMs > 0
                  ? {
                      ...(!playedShieldBreakInStep
                        ? {
                            audioCue: 'shield-break' as const,
                            ...(interruptBossElem !== undefined
                              ? { audioElement: interruptBossElem }
                              : {}),
                          }
                        : {}),
                      audioDelaySec: interruptAudioDelaySec,
                      rescheduleAudio: (nextDelaySec) => {
                        this.audio?.playBossInterruptPayoffSfx?.({
                          ...(interruptBossElem !== undefined
                            ? { element: interruptBossElem }
                            : {}),
                          delaySec: nextDelaySec,
                        });
                      },
                    }
                  : undefined,
              );
              const interruptDelaySec =
                interruptDelayMs > 0 ? Math.min(0.85, interruptDelayMs / 1000) : undefined;
              if (interruptBossElem !== undefined || interruptDelaySec !== undefined) {
                this.audio?.playBossInterruptPayoffSfx?.({
                  ...(interruptBossElem !== undefined ? { element: interruptBossElem } : {}),
                  ...(interruptDelaySec !== undefined ? { delaySec: interruptDelaySec } : {}),
                });
              } else {
                this.audio?.playBossInterruptPayoffSfx?.();
              }
              if (!playedShieldBreakInStep) {
                if (interruptBossElem !== undefined || interruptDelayMs > 0) {
                  this.audio?.playCue?.('shield-break', {
                    ...(interruptBossElem !== undefined ? { element: interruptBossElem } : {}),
                    ...(interruptDelayMs > 0 ? { delaySec: interruptAudioDelaySec } : {}),
                  });
                } else {
                  this.audio?.playCue?.('shield-break');
                }
                playedShieldBreakInStep = true;
              }
              break;
            }
            case 'boss_ultimate_unleashed': {
              const precedingPhaseEntry = findNearestPrecedingPhaseEntry(evIdx);
              const precedingPhaseSnap =
                precedingPhaseEntry !== null
                  ? getBossPhaseChangedSnapshot(precedingPhaseEntry.index, precedingPhaseEntry.ev)
                  : undefined;
              const firstPhaseSnap = getFirstPhaseChangedSnap();
              const phaseChangedBeforeUlt = precedingPhaseSnap !== undefined;
              const archId =
                state.battle?.bossState?.archetypeId ??
                (precedingPhaseSnap !== undefined &&
                isKnownBossArchetypeId(precedingPhaseSnap.archetypeId)
                  ? precedingPhaseSnap.archetypeId
                  : undefined) ??
                (firstPhaseSnap !== undefined && isKnownBossArchetypeId(firstPhaseSnap.archetypeId)
                  ? firstPhaseSnap.archetypeId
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
                (precedingPhaseSnap !== undefined
                  ? precedingPhaseSnap.toPhase
                  : firstPhaseSnap !== undefined
                    ? firstPhaseSnap.fromPhase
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
                precedingPhaseSnap.toPhase >= 2 &&
                (archId === 'f3_fume' || archId === 'f5_abyss_fume')
                  ? ('all' as const)
                  : (prevBattleView?.bossStage?.charge?.targetRow ??
                    ((archId === 'f3_fume' || archId === 'f5_abyss_fume') && phase === 1
                      ? ('back' as const)
                      : ('all' as const))));
              const meta = getBossPresentationMeta(archId, phase, ev.ultimateId, ev.element);
              const rawUltDelayMs = this.scratchBossUltDelayByUid.get(ev.bossUid) ?? 0;
              const safeRawUltDelayMs = Number.isFinite(rawUltDelayMs)
                ? Math.max(0, rawUltDelayMs)
                : 0;
              const ultDelayCapMs =
                this.reducedStimulus && !this.reducedMotion
                  ? BOSS_ULT_REDUCED_STIMULUS_DELAY_CAP_MS
                  : 800;
              const ultVisualDelayMs = this.reducedMotion
                ? 0
                : Math.min(ultDelayCapMs, Math.round(safeRawUltDelayMs));
              const ultAudioDelayMs = Math.min(ultDelayCapMs, safeRawUltDelayMs);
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
                phase,
                element: ev.element,
                totalDamage: ev.totalDamage,
                targetsHit: ev.targetsHit,
                targetRow: ultTargetRow,
                ...(ultVisualDelayMs > 0 ? { delayMs: ultVisualDelayMs } : {}),
                ...(suppressBossUltFlash ? { suppressFlash: true } : {}),
              });
              const ultAudioDelaySec =
                ultAudioDelayMs > 0 ? Math.min(0.85, ultAudioDelayMs / 1000) : undefined;
              const ultAudioBaseParams = {
                element: ev.element,
                tier: 'ultimate' as const,
                ...(ultTargetRow === 'all' ? { isAoe: true } : {}),
                ...(bossUltPiercedShield
                  ? { piercesShield: true }
                  : bossUltShieldAbsorbed
                    ? { shieldAbsorbed: true }
                    : {}),
              };
              this.audio?.playElementalCombatSfx?.({
                ...ultAudioBaseParams,
                ...(ultAudioDelaySec !== undefined ? { delaySec: ultAudioDelaySec } : {}),
              });
              if (ultAudioDelaySec !== undefined) {
                this.scheduleDelayedBossAudio(ultAudioDelaySec, (nextDelaySec) => {
                  this.audio?.playElementalCombatSfx?.({
                    ...ultAudioBaseParams,
                    delaySec: nextDelaySec,
                  });
                });
              }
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
              const summonElem = isValidElementId(sp?.element) ? sp.element : undefined;
              const summonAudioDelaySec =
                summonDelayMs > 0 ? Math.min(0.85, summonDelayMs / 1000) : 0;
              const summonRescheduleAudio = (nextDelaySec: number): void => {
                this.audio?.playBossSummonSfx?.({
                  ...(summonElem !== undefined ? { element: summonElem } : {}),
                  delaySec: nextDelaySec,
                });
              };
              this.scheduleBossCeremony(
                summonDelayMs,
                () => {
                  this.bossStageDirector.triggerSummonArrival(summonPayload);
                },
                summonDelayMs > 0
                  ? {
                      audioCue: 'unit-swap',
                      ...(summonElem !== undefined ? { audioElement: summonElem } : {}),
                      audioDelaySec: summonAudioDelaySec,
                      rescheduleAudio: summonRescheduleAudio,
                    }
                  : undefined,
              );
              if (summonElem !== undefined || summonDelayMs > 0) {
                this.audio?.playCue?.('unit-swap', {
                  ...(summonElem !== undefined ? { element: summonElem } : {}),
                  ...(summonDelayMs > 0 ? { delaySec: summonAudioDelaySec } : {}),
                });
                this.audio?.playBossSummonSfx?.({
                  ...(summonElem !== undefined ? { element: summonElem } : {}),
                  ...(summonDelayMs > 0 ? { delaySec: summonAudioDelaySec } : {}),
                });
              } else {
                this.audio?.playCue?.('unit-swap');
                this.audio?.playBossSummonSfx?.();
              }
              break;
            }
            case 'boss_element_shifted': {
              if (state.phase === 'gameover') break;
              const nearestShiftPhase = findNearestPrecedingPhaseEntry(evIdx);
              const shiftPhaseSnap =
                nearestShiftPhase !== null
                  ? getBossPhaseChangedSnapshot(nearestShiftPhase.index, nearestShiftPhase.ev)
                  : undefined;
              const matchedPhaseDelayMs =
                nearestShiftPhase !== null && shiftPhaseSnap !== undefined
                  ? (firstPhaseVisualDelayMsByBossUid.get(shiftPhaseSnap.bossUid) ??
                      phaseDelayByEvIdx.get(nearestShiftPhase.index) ??
                      0)
                  : 0;
              const baseShiftDelayMs = Math.max(
                resolveBossCeremonyDelayMs(ev.bossUid),
                lastBossInterruptDelayMs,
                matchedPhaseDelayMs,
              );
              const existingShiftVisualDelayMs = firstShiftVisualDelayMsByBossUid.get(ev.bossUid);
              const shiftVisualDelayMs =
                existingShiftVisualDelayMs !== undefined ? existingShiftVisualDelayMs : baseShiftDelayMs;
              if (existingShiftVisualDelayMs === undefined) {
                firstShiftVisualDelayMsByBossUid.set(ev.bossUid, shiftVisualDelayMs);
              }
              const shiftSeedSalt =
                shiftCeremonyCount > 0 ? Math.imul(shiftCeremonyCount, 0x9e3779b9) : 0;
              shiftCeremonyCount += 1;
              const shiftPayload = {
                fromElement: ev.fromElement,
                toElement: ev.toElement,
                bossPos: BATTLE_STAGE_SLOTS.foeFront,
                seed: (state.seed ^ state.tick ^ shiftSeedSalt) >>> 0,
              };
              const isFinalShiftForBoss = lastElementShiftIdxByBossUid.get(ev.bossUid) === evIdx;
              const shiftToElem = isValidElementId(ev.toElement) ? ev.toElement : undefined;
              const shiftAudioDelaySec =
                shiftVisualDelayMs > 0 ? Math.min(0.85, shiftVisualDelayMs / 1000) : 0;
              const shiftRescheduleAudio = (nextDelaySec: number): void => {
                this.audio?.playBossElementShiftSfx?.({
                  ...(shiftToElem !== undefined ? { toElement: shiftToElem } : {}),
                  delaySec: nextDelaySec,
                });
              };
              this.scheduleBossCeremony(
                shiftVisualDelayMs,
                () => {
                  this.bossStageDirector.triggerElementShift(shiftPayload);
                },
                isFinalShiftForBoss && shiftVisualDelayMs > 0
                  ? {
                      ...(!playedBossGong ? { audioCue: 'boss-gong' as const } : {}),
                      audioDelaySec: shiftAudioDelaySec,
                      rescheduleAudio: shiftRescheduleAudio,
                    }
                  : undefined,
              );
              if (isFinalShiftForBoss) {
                if (!playedBossGong) {
                  if (shiftVisualDelayMs > 0) {
                    this.audio?.playCue?.('boss-gong', {
                      delaySec: shiftAudioDelaySec,
                    });
                  } else {
                    this.audio?.playCue?.('boss-gong');
                  }
                  playedBossGong = true;
                }
                const shiftDelaySec =
                  shiftVisualDelayMs > 0 ? Math.min(0.85, shiftVisualDelayMs / 1000) : undefined;
                if (shiftToElem !== undefined || shiftDelaySec !== undefined) {
                  this.audio?.playBossElementShiftSfx?.({
                    ...(shiftToElem !== undefined ? { toElement: shiftToElem } : {}),
                    ...(shiftDelaySec !== undefined ? { delaySec: shiftDelaySec } : {}),
                  });
                } else {
                  this.audio?.playBossElementShiftSfx?.();
                }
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
                    : undefined) ?? findLastValidRelicId(state.relics);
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
              const defeatAudioDelaySec =
                bossDefeatCueDelayMs > 0 ? Math.min(0.85, bossDefeatCueDelayMs / 1000) : 0;
              const shouldPlayFinalBossVictory =
                typeof ev.floor === 'number' &&
                typeof state.maxFloors === 'number' &&
                ev.floor >= state.maxFloors &&
                !playedVictoryFanfare;
              this.scheduleBossCeremony(
                bossDefeatCueDelayMs,
                () => {
                  this.bossStageDirector.triggerBossDefeated(defeatPayload);
                },
                {
                  isVictoryCeremony: true,
                  ...(bossDefeatCueDelayMs > 0
                    ? {
                        audioCue: 'unlock-chime' as const,
                        audioDelaySec: defeatAudioDelaySec,
                        ...(shouldPlayFinalBossVictory
                          ? {
                              rescheduleAudio: (nextDelaySec: number) => {
                                this.audio?.playVictoryFanfare?.({
                                  isFinalBoss: true,
                                  delaySec: nextDelaySec,
                                });
                              },
                            }
                          : {}),
                      }
                    : {}),
                },
              );
              if (shouldPlayFinalBossVictory) {
                this.audio?.playVictoryFanfare?.({
                  isFinalBoss: true,
                  ...(bossDefeatCueDelayMs > 0
                    ? { delaySec: defeatAudioDelaySec }
                    : {}),
                });
                playedVictoryFanfare = true;
              }
              if (bossDefeatCueDelayMs > 0) {
                this.audio?.playCue?.('unlock-chime', {
                  delaySec: defeatAudioDelaySec,
                });
              } else {
                this.audio?.playCue?.('unlock-chime');
              }
              playedUnlockChimeInStep = true;
              playedBossDefeatInStep = true;
              break;
            }
            default:
              break;
          }
        }
      } else if (state.phase === 'battle' && normalizeBossStage(vm.battle?.bossStage) !== null) {
        const isNonAdvancingStep =
          lastEvents.length === 0 ||
          lastEvents.every(
            (ev) =>
              ev != null &&
              (ev.type === 'action_ignored' || (ev.type === 'fled' && !ev.succeeded)),
          );
        if (!isNonAdvancingStep) {
          if (!clearedPendingBossCeremoniesInStep) {
            this.clearPendingBossCeremonies();
            clearedPendingBossCeremoniesInStep = true;
          }
          this.bossStageDirector?.beginStep?.();
          this.bossStageDirector?.clearStalePriorTurnBanners?.();
          this.vfx?.clearPendingExternalFlashes?.();
        }
      }

      if (isDeferredBattleStartFlush) {
        return;
      }

      const shouldPlayChaseAlert = this.pendingNewChaseAlert;
      this.pendingNewChaseAlert = false;
      let playedVaultAlarmInStep = false;
      let directFirstChase = false;
      let hadRunRestartedInStep = false;

      for (let i = 0; i < lastEvents.length; i += 1) {
        const ev = lastEvents[i];
        if (ev == null) continue;
        switch (ev.type) {
          case 'phase_changed':
            if (ev.to === 'victory' && !playedVictoryFanfare) {
              this.audio?.playVictoryFanfare?.();
              playedVictoryFanfare = true;
            } else if (ev.to === 'gameover' && !playedDefeatStinger) {
              const defeatDelaySec =
                maxDefeatDelayMs > 0 ? Math.min(0.85, maxDefeatDelayMs / 1000) : undefined;
              this.audio?.playDefeatStinger?.(
                defeatDelaySec !== undefined ? { delaySec: defeatDelaySec } : undefined,
              );
              playedDefeatStinger = true;
            }
            break;
          case 'moved': {
            const floorTheme = resolveMovedFootstepFloorTheme(state, ev.floor);
            this.audio?.playCue?.('footstep', { floorTheme });
            break;
          }
          case 'move_blocked':
            this.audio?.playBlockedThudSfx?.({ kind: 'wall' });
            break;
          case 'shrine_claimed':
            if (lastEvents.some((e) => e != null && e.type === 'reward_chosen')) {
              if (!playedUnlockChimeInStep) {
                this.audio?.playCue?.('unlock-chime');
                playedUnlockChimeInStep = true;
              }
            } else {
              this.audio?.playCue?.('heal');
            }
            break;
          case 'reward_chosen':
            if (ev.optionIndex === -1) {
              if (
                !this.suppressNextRewardSkipClick &&
                !lastEvents.some(
                  (e) =>
                    e != null &&
                    state.battleRewardMode === true &&
                    e.type === 'battle_reward_skipped',
                )
              ) {
                this.audio?.playCue?.('ui-click', { variant: 'focus' });
              }
            } else if (ev.optionIndex >= 0) {
              if (
                !playedUnlockChimeInStep &&
                !lastEvents.some(
                  (e) =>
                    e != null &&
                    (e.type === 'shrine_claimed' ||
                      (state.battleRewardMode === true && e.type === 'battle_reward_claimed')),
                )
              ) {
                this.audio?.playCue?.('unlock-chime');
                playedUnlockChimeInStep = true;
              }
            }
            break;
          case 'battle_reward_offered': {
            if (state.battleRewardMode !== true) {
              break;
            }
            const hasOtherRewardChime =
              playedUnlockChimeInStep ||
              lastEvents.some(
                (e) =>
                  e != null &&
                  (e.type === 'boss_defeated' ||
                    e.type === 'battle_reward_claimed' ||
                    (state.eliteTrialMode === true &&
                      e.type === 'elite_trial_resolved' &&
                      e.choice === 'accept' &&
                      ((typeof e.relicId === 'string' && e.relicId.length > 0) ||
                        e.rewardKind === 'high_bond_sigil'))),
              );
            if (!hasOtherRewardChime) {
              const offerDelayMs = Math.max(maxDefeatDelayMs, bindSuccessDelayMs);
              if (offerDelayMs > 0) {
                this.audio?.playCue?.('unlock-chime', {
                  delaySec: Math.min(0.85, offerDelayMs / 1000),
                });
              } else {
                this.audio?.playCue?.('unlock-chime');
              }
              playedUnlockChimeInStep = true;
            }
            break;
          }
          case 'battle_reward_claimed':
            if (state.battleRewardMode === true) {
              this.audio?.playCue?.('unlock-chime');
              playedUnlockChimeInStep = true;
            }
            break;
          case 'battle_reward_skipped':
            if (state.battleRewardMode === true && !this.suppressNextRewardSkipClick) {
              this.audio?.playCue?.('ui-click', { variant: 'focus' });
            }
            break;
          case 'sanctuary_entered':
            if (state.sanctuaryMode === true) {
              if (typeof this.audio?.playLandmarkRitualSfx === 'function') {
                this.audio.playLandmarkRitualSfx({ kind: 'sanctuary_enter' });
              } else {
                this.audio?.playCue?.('ui-click', { variant: 'confirm' });
              }
            }
            break;
          case 'sanctuary_resolved':
            if (state.sanctuaryMode === true && (ev.choice === 'kindle' || ev.choice === 'meditate')) {
              if (typeof this.audio?.playLandmarkRitualSfx === 'function') {
                this.audio.playLandmarkRitualSfx({
                  kind: ev.choice === 'kindle' ? 'sanctuary_kindle' : 'sanctuary_meditate',
                });
              } else {
                this.audio?.playCue?.('heal');
              }
            }
            break;
          case 'vault_entered':
            if (state.vaultMode === true) {
              if (typeof this.audio?.playLandmarkRitualSfx === 'function') {
                this.audio.playLandmarkRitualSfx({ kind: 'vault_enter' });
              } else {
                this.audio?.playCue?.('ui-click', { variant: 'confirm' });
              }
            }
            break;
          case 'vault_resolved':
            if (state.vaultMode === true) {
              if (ev.choice === 'plunder') {
                this.audio?.playVaultAlarmSfx?.({ kind: 'plunder' });
                playedVaultAlarmInStep = true;
              }
              if (ev.choice === 'plunder' || ev.choice === 'skim') {
                if (ev.relicId) {
                  this.audio?.playCue?.('unlock-chime');
                  playedUnlockChimeInStep = true;
                } else if ((ev.healed ?? 0) > 0) {
                  this.audio?.playCue?.('heal');
                }
              }
            }
            break;
          case 'altar_entered':
            if (state.altarMode === true) {
              this.audio?.playCue?.('ui-click', { variant: 'focus' });
              this.audio?.playLandmarkRitualSfx?.({ kind: 'altar_enter' });
            }
            break;
          case 'elite_trial_entered':
            if (state.eliteTrialMode === true) {
              this.audio?.playCue?.('ui-click', { variant: 'confirm' });
              this.audio?.playEliteTrialSfx?.({ kind: 'enter' });
            }
            break;
          case 'elite_trial_resolved':
            if (state.eliteTrialMode !== true) {
              break;
            }
            if (ev.choice === 'leave') {
              if (!this.suppressNextEliteTrialLeaveClick) {
                this.audio?.playCue?.('ui-click', { variant: 'focus' });
              }
              this.audio?.playEliteTrialSfx?.({ kind: 'decline' });
            } else if (
              ev.choice === 'accept' &&
              !lastEvents.some(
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
                this.audio?.playCue?.('unlock-chime', {
                  delaySec: Math.min(0.85, trialCueDelayMs / 1000),
                });
              } else {
                this.audio?.playCue?.('unlock-chime');
              }
              playedUnlockChimeInStep = true;
            }
            break;
          case 'altar_resolved':
            if (state.altarMode !== true) {
              break;
            }
            if (ev.effect === 'left') {
              this.audio?.playCue?.('ui-click', { variant: 'focus' });
            } else {
              if (typeof ev.hpSacrificed === 'number' && ev.hpSacrificed > 0) {
                this.audio?.playLandmarkRitualSfx?.({ kind: 'altar_blood_pact' });
              }
              this.audio?.playCue?.('unlock-chime');
              playedUnlockChimeInStep = true;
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
            if (state.secretRoomMode === true && !(this.audio?.isMuted?.() ?? false)) {
              this.audio?.playSecretRevealSfx?.();
            }
            break;
          case 'secret_room_claimed':
            if (state.secretRoomMode === true && !(this.audio?.isMuted?.() ?? false)) {
              if (typeof ev.relicId === 'string' && ev.relicId.trim().length > 0) {
                this.audio?.playCue?.('unlock-chime');
                playedUnlockChimeInStep = true;
              } else if (typeof ev.healAmount === 'number' && ev.healAmount > 0) {
                this.audio?.playCue?.('heal');
              } else {
                this.audio?.playCue?.('ui-click', { variant: 'confirm' });
              }
              if (ev.kind === 'lore_vault') {
                this.audio?.playLoreVaultChimeSfx?.();
              }
            }
            break;
          case 'trap_triggered': {
            if (state.trapMode !== true) {
              break;
            }
            if (ev.kind === 'spike_plate') {
              this.audio?.playCue?.('hit-light', { element: 'metal' });
            } else if (ev.kind === 'ember_vent') {
              this.audio?.playCue?.('hit-light', { element: 'fire' });
            } else {
              this.audio?.playCue?.('weakness-add', { element: 'wood' });
            }
            this.audio?.playTrapTriggerSfx?.({ kind: ev.kind });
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
            this.audio?.playCue?.('weakness-add', { element: 'water' });
            this.audio?.playCorrodeTideSurgeSfx?.();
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
          case 'stele_brazier_ignited': {
            if (state.floorThemeMode !== true) {
              break;
            }
            if (typeof this.audio?.playSteleBrazierIgniteSfx === 'function') {
              const alertedEnemies =
                Array.isArray(ev.alertedEncounterIds) && ev.alertedEncounterIds.length > 0;
              this.audio.playSteleBrazierIgniteSfx({ alertedEnemies });
            } else {
              this.audio?.playCue?.('unlock-chime');
            }
            playedUnlockChimeInStep = true;
            break;
          }
          case 'waited':
            if (
              state.phase === 'explore' &&
              !lastEvents.some(
                (e) =>
                  e != null &&
                  (e.type === 'corrode_tide_surge' ||
                    e.type === 'stele_brazier_ignited' ||
                    e.type === 'encounter_triggered' ||
                    e.type === 'trap_triggered' ||
                    e.type === 'phase_changed'),
              )
            ) {
              this.audio?.playWaitSettleSfx?.();
            }
            break;
          case 'interacted':
            if (
              state.phase === 'explore' &&
              !lastEvents.some(
                (e) =>
                  e != null &&
                  (e.type === 'shrine_claimed' ||
                    e.type === 'sanctuary_entered' ||
                    e.type === 'vault_entered' ||
                    e.type === 'altar_entered' ||
                    e.type === 'elite_trial_entered' ||
                    e.type === 'secret_room_revealed' ||
                    e.type === 'secret_room_claimed' ||
                    e.type === 'stele_brazier_ignited' ||
                    e.type === 'floor_descended' ||
                    e.type === 'encounter_triggered' ||
                    e.type === 'trap_triggered' ||
                    e.type === 'corrode_tide_surge' ||
                    e.type === 'phase_changed'),
              )
            ) {
              this.audio?.playWaitSettleSfx?.();
            }
            break;
          case 'encounter_moved':
            if (
              ev.aiState === 'chasing' &&
              typeof ev.encounterId === 'string' &&
              !this.knownChasingEncounterIds.has(ev.encounterId)
            ) {
              this.knownChasingEncounterIds.add(ev.encounterId);
              directFirstChase = true;
            }
            break;
          case 'unit_fainted': {
            if (feedbackBattle === null) {
              this.audio?.playCue?.('unit-defeat');
            }
            break;
          }
          case 'floor_descended': {
            const newLevel =
              (Array.isArray(state.party?.members) ? state.party.members[0]?.level : undefined) ??
              ev.floor;
            let anchorPos: Point2D = { x: VIEWPORT.width * 0.5, y: VIEWPORT.height * 0.5 };
            if (
              this.stageDungeonView != null &&
              this.stageDungeonView.width > 0 &&
              this.stageDungeonView.height > 0
            ) {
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
              this.audio?.playCue?.('boss-gong');
            }
            this.audio?.playLevelUpCue?.(ev.isBossFloor ? 0.42 : 0);
            this.audio?.playFloorDescendSfx?.({
              floor: ev.floor,
              isBossFloor: ev.isBossFloor,
            });
            break;
          }
          case 'fled':
            if (ev.succeeded) {
              this.audio?.playCue?.('unit-swap', { variant: 'focus' });
              const partyMembers = Array.isArray(state.party?.members)
                ? state.party.members
                : undefined;
              const activeIdx =
                typeof state.party?.activeIndex === 'number' &&
                Number.isInteger(state.party.activeIndex) &&
                state.party.activeIndex >= 0
                  ? state.party.activeIndex
                  : 0;
              const activeMember = partyMembers !== undefined ? partyMembers[activeIdx] : undefined;
              const fleeElement =
                activeMember != null && isValidElementId(activeMember.element)
                  ? activeMember.element
                  : undefined;
              if (fleeElement !== undefined) {
                this.audio?.playEvadeWhooshSfx?.({ element: fleeElement });
              } else {
                this.audio?.playEvadeWhooshSfx?.();
              }
            } else {
              this.audio?.playBlockedThudSfx?.({ kind: 'rejected' });
            }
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
                this.audio?.playCue?.('unit-swap', { element: switchedElement });
              } else {
                this.audio?.playCue?.('unit-swap');
              }
            }
            break;
          case 'encounter_triggered': {
            const startTier = ev.tier === 'boss' ? 'boss' : ev.tier === 'elite' ? 'elite' : 'normal';
            const initiatedBy = ev.initiatedBy === 'enemy' ? 'enemy' : 'player';
            if (startTier !== 'boss' || !playedBossGong) {
              this.audio?.playEncounterStartSfx?.({ tier: startTier, initiatedBy });
            }
            if (state.eliteTrialMode === true) {
              const hasAcceptedTrialBattle =
                typeof state.battle?.eliteTrialId === 'string' &&
                state.battle.eliteTrialId.trim().length > 0;
              const hasInstantResolvedTrialAccept =
                state.battle == null &&
                (lastEvents.some(
                  (e) => e != null && e.type === 'elite_trial_resolved' && e.choice === 'accept',
                ) ||
                  (typeof ev.encounterId === 'string' &&
                    ev.encounterId.trim().length > 0 &&
                    Array.isArray(state.dungeon?.eliteTrials) &&
                    state.dungeon.eliteTrials.some((t) => t != null && t.id === ev.encounterId)));
              if (hasAcceptedTrialBattle || hasInstantResolvedTrialAccept) {
                this.audio?.playEliteTrialSfx?.({ kind: 'accept' });
              }
            }
            break;
          }
          case 'encounters_dispersed': {
            if (typeof ev.count === 'number' && Number.isFinite(ev.count) && ev.count > 0) {
              const dispersedCount = ev.count;
              const hasBossDefeatedInStep =
                playedBossDefeatInStep ||
                lastEvents.some((e) => e != null && e.type === 'boss_defeated');
              if (hasBossDefeatedInStep) {
                const dispersedDelaySec = Math.min(
                  0.85,
                  (Math.max(maxDefeatDelayMs, bindSuccessDelayMs) + 220) / 1000,
                );
                this.audio?.playEncounterDispersedSfx?.(
                  { count: dispersedCount },
                  dispersedDelaySec,
                );
                this.scheduleDelayedBossAudio(dispersedDelaySec, (nextDelaySec) => {
                  this.audio?.playEncounterDispersedSfx?.(
                    { count: dispersedCount },
                    nextDelaySec,
                  );
                });
              } else {
                this.audio?.playEncounterDispersedSfx?.({ count: dispersedCount });
              }
            }
            break;
          }
          case 'run_restarted':
            hadRunRestartedInStep = true;
            this.audio?.playCue?.('ui-click', { variant: 'confirm' });
            this.audio?.playRunRelightSfx?.();
            break;
          case 'action_ignored': {
            const reason = ev.reason;
            if (reason === 'pact_condition_not_met' || reason === 'pact_attempts_exhausted') {
              this.audio?.playCue?.('ui-click', { variant: 'focus' });
              this.audio?.playBlockedThudSfx?.({ kind: 'rejected' });
            } else if (
              PLAYER_REJECTED_ACTION_REASONS.has(reason) ||
              (reason === 'shrine_offer_pending' && state.pendingShrineOffer != null) ||
              (reason === 'sanctuary_choice_pending' && state.sanctuaryMode === true) ||
              (reason === 'vault_choice_pending' && state.vaultMode === true) ||
              (reason === 'altar_choice_pending' && state.altarMode === true) ||
              ((reason === 'pending_elite_trial_choice' || reason === 'cannot_flee_elite_trial') &&
                state.eliteTrialMode === true) ||
              (reason === 'battle_reward_pending' && state.battleRewardMode === true)
            ) {
              this.audio?.playBlockedThudSfx?.({ kind: 'rejected' });
            }
            break;
          }
          default:
            break;
        }
      }
      if (!this.reducedMotion && !this.reducedStimulus && !deferBattleStartEvents && feedbackBattle !== null) {
        const activeHitstopMs = Math.max(0, this.vfx.getHitstopRemainingMs());
        const interruptDelayByBossUid = new Map<string, number>();
        for (let i = 0; i < lastEvents.length; i += 1) {
          const ev = lastEvents[i];
          if (ev != null && ev.type === 'boss_charge_interrupted' && ev.selfDamage > 0) {
            const d = this.scratchLastHitDelayMsByUid.get(ev.bossUid) ?? maxStepMotionDelayMs;
            interruptDelayByBossUid.set(
              ev.bossUid,
              Math.max(interruptDelayByBossUid.get(ev.bossUid) ?? 0, d),
            );
          }
        }
        const feedbackFoes = Array.isArray(feedbackBattle.foes) ? feedbackBattle.foes : [];
        const prevFoesForHold = Array.isArray(prevBattleView?.foes) ? prevBattleView.foes : [];
        for (let i = 0; i < feedbackFoes.length; i += 1) {
          const foe = feedbackFoes[i];
          if (foe == null) continue;
          const uid = foe.instanceId;
          const hitDelayMs = this.scratchLastHitDelayMsByUid.get(uid);
          const interruptDelayMs = interruptDelayByBossUid.get(uid);
          if (hitDelayMs === undefined && interruptDelayMs === undefined) {
            continue;
          }
          const targetHp = safeInt(foe.hp, 0);
          const curTrail = this.foeTrailHpByUid.get(uid);
          const prevFoeHp = prevFoesForHold.find((f) => f != null && f.instanceId === uid)?.hp;
          const refHp = curTrail ?? (prevFoeHp !== undefined ? safeInt(prevFoeHp, targetHp) : targetHp);
          if (refHp <= targetHp) {
            continue;
          }
          const effectiveDelayMs = Math.max(hitDelayMs ?? 0, interruptDelayMs ?? 0);
          const hitstopPadMs =
            effectiveDelayMs > 0 ? Math.max(45, activeHitstopMs) : activeHitstopMs;
          const holdSec = Math.min(0.95, (effectiveDelayMs + hitstopPadMs) / 1000);
          if (holdSec > 0) {
            const prevHold = this.foeTrailHoldRemainingSecByUid?.get(uid) ?? 0;
            this.foeTrailHoldRemainingSecByUid?.set(uid, Math.max(prevHold, holdSec));
            this.hasActiveFoeTrail = true;
          }
        }
      }

      if (
        (shouldPlayChaseAlert || directFirstChase) &&
        !playedVaultAlarmInStep &&
        state.phase === 'explore' &&
        !lastEvents.some((e) => e != null && e.type === 'encounter_triggered')
      ) {
        this.audio?.playVaultAlarmSfx?.({ kind: 'chase' });
      }

      if (hadRunRestartedInStep) {
        this.seedKnownRelicSynergyThresholdsFromState(state);
      } else {
        const highestNewRelicSynergyThreshold = this.syncAndDetectRelicSynergyUpgrade(state);
        if (highestNewRelicSynergyThreshold !== null) {
          const synergyDelayMs = Math.max(maxDefeatDelayMs, bindSuccessDelayMs);
          if (synergyDelayMs > 0) {
            const synergyDelaySec = Math.min(0.85, synergyDelayMs / 1000);
            this.audio?.playRelicSynergySfx?.(
              { tier: highestNewRelicSynergyThreshold },
              synergyDelaySec,
            );
            this.scheduleDelayedBossAudio(synergyDelaySec, (nextDelaySec) => {
              this.audio?.playRelicSynergySfx?.(
                { tier: highestNewRelicSynergyThreshold },
                nextDelaySec,
              );
            });
          } else {
            this.audio?.playRelicSynergySfx?.({ tier: highestNewRelicSynergyThreshold });
          }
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
    tacticalHighlight?: 'detonate' | 'exploit',
    isEmberBuff = false,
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
      battleEv.kind === 'bind_success'
        ? this.resolveCodexButtonCanvasPos(this.isLiveRafLoopRunning())
        : undefined;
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
      ...(tacticalHighlight !== undefined ? { tacticalHighlight } : {}),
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
            isCrit: battleEv.kind === 'crit' || tacticalHighlight !== undefined,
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
            this.audio?.playElementalCombatSfx?.(sfxParams);
          }
        }
      } else if (battleEv.kind === 'miss') {
        const evadeElem = isValidElementId(resolvedElement) ? resolvedElement : undefined;
        if (deferBeatAudioBeat !== undefined) {
          this.scratchDeferredAoeWaveSfx.push({
            kind: 'evade_whoosh',
            beat: deferBeatAudioBeat,
            delaySec: audioDelaySec ?? 0,
            kindPriority: deferBeatAudioPriority,
            eventIdx: deferBeatAudioEventIdx,
            element: evadeElem,
            audioDelaySec,
          });
        } else if (evadeElem !== undefined || audioDelaySec !== undefined) {
          this.audio?.playEvadeWhooshSfx?.({
            ...(evadeElem !== undefined ? { element: evadeElem } : {}),
            ...(audioDelaySec !== undefined ? { delaySec: audioDelaySec } : {}),
          });
        } else {
          this.audio?.playEvadeWhooshSfx?.();
        }
      } else if (isEmberBuff) {
        const buffElem = isValidElementId(resolvedElement) ? resolvedElement : undefined;
        if (deferBeatAudioBeat !== undefined) {
          this.scratchDeferredAoeWaveSfx.push({
            kind: 'buff_gain',
            beat: deferBeatAudioBeat,
            delaySec: audioDelaySec ?? 0,
            kindPriority: deferBeatAudioPriority,
            eventIdx: deferBeatAudioEventIdx,
            statusId: 'ember',
            element: buffElem,
            audioDelaySec,
          });
        } else {
          this.audio?.playBuffGainSfx?.({
            statusId: 'ember',
            ...(buffElem !== undefined ? { element: buffElem } : {}),
            ...(audioDelaySec !== undefined ? { delaySec: audioDelaySec } : {}),
          });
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
        this.audio?.playBattleEvent?.(battleEv, resolvedElement, audioDelaySec);
      }
    }
  }

  private resolveCodexButtonCanvasPos(deferSyncDomRead = false): Point2D {
    if (this.cachedCodexButtonPos != null) {
      return this.cachedCodexButtonPos;
    }
    if (deferSyncDomRead) {
      if (this.sceneCreated && !this.cleanedUp) {
        this.pendingResizeCodexButtonPosResolve = true;
      }
      return this.lastKnownCodexButtonPos ?? CODEX_BUTTON_FALLBACK_POS;
    }
    this.pendingResizeCodexButtonPosResolve = false;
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
    const projected = projectDomRectToCanvas(
      btnRect,
      canvasRect,
      VIEWPORT,
      CODEX_BUTTON_FALLBACK_POS,
    );
    if (
      btnRect !== undefined &&
      canvasRect !== undefined &&
      btnRect.width > 0 &&
      btnRect.height > 0 &&
      canvasRect.width > 0 &&
      canvasRect.height > 0
    ) {
      this.cachedCodexButtonPos = projected;
      this.lastKnownCodexButtonPos = projected;
    }
    return projected;
  }

  private canBlitToStage(): boolean {
    return (
      this.stageCtx != null &&
      (this.usingDirectGameCanvas === true || this.stageTexture != null)
    );
  }

  private redrawStage(): void {
    const ctx = this.stageCtx;
    const tex = this.stageTexture;
    const vm = this.currentVm;
    if (ctx == null || (this.usingDirectGameCanvas !== true && tex == null) || vm == null) {
      return;
    }

    const w = VIEWPORT.width;
    const h = VIEWPORT.height;

    ctx.save();
    try {
      this.drawStageFrame(ctx, vm, w, h);
    } finally {
      ctx.restore();
    }
    if (tex != null) {
      tex.refresh();
    }
  }

  private drawStageFrame(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    w: number,
    h: number,
  ): void {
    const prevAtlas = getActiveHaloTextAtlas();
    const prevAtlasCtx = getActiveHaloTextAtlasCtx();
    const useAtlas =
      this.isLiveRafLoopRunning() &&
      this.haloTextAtlas != null &&
      canUseRealCanvasHaloAtlas(ctx);
    setActiveHaloTextAtlasState(useAtlas ? this.haloTextAtlas : null, useAtlas ? ctx : null);
    try {
      this.drawStageFrameBody(ctx, vm, w, h);
    } finally {
      setActiveHaloTextAtlasState(prevAtlas, prevAtlasCtx);
    }
  }

  private drawStageFrameBody(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    w: number,
    h: number,
  ): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.usingDirectGameCanvas === true || this.rendererClearsBeforeRender === false) {
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if (this.usingDirectGameCanvas === true) {
        if (typeof ctx.setLineDash === 'function') {
          ctx.setLineDash(DASH_EMPTY);
        }
        try {
          if (typeof ctx.filter === 'string' && ctx.filter !== 'none') {
            ctx.filter = 'none';
          }
        } catch {
          // Ignore non-writable or throwing filter accessors on non-standard Canvas2D contexts.
        }
      }
      ctx.fillStyle = PALETTE.bgAbyss;
      ctx.fillRect(0, 0, w, h);
    } else {
      ctx.clearRect(0, 0, w, h);
    }

    // Pre-warm GPU texture uploads for warmup + both 1280x720 battle canvases BEFORE the main stage
    // overwrites (0, 0) so CrGpuMain uploads textures at boot with zero visual artifact.
    if (this.gpuWarmupReleaseFrames > 0) {
      if (typeof ctx.drawImage === 'function') {
        const prevWarmupAlpha = getFiniteGlobalAlpha(ctx);
        ctx.save();
        try {
          ctx.globalAlpha = 0.01;
          if (
            this.gpuWarmupCanvas != null &&
            this.gpuWarmupCanvas.width > 0 &&
            this.gpuWarmupCanvas.height > 0
          ) {
            try {
              ctx.drawImage(this.gpuWarmupCanvas, 0, 0, 1, 1, 0, 0, 1, 1);
            } catch {
              // Immediately release & zero gpuWarmupCanvas on drawImage failure so no leak or retry loop persists,
              // while letting stage render proceed cleanly without aborting the frame.
              this.releaseGpuWarmupCanvas();
            }
          }
          if (
            this.battleBackdropCanvas != null &&
            this.battleBackdropCanvas.width > 0 &&
            this.battleBackdropCanvas.height > 0
          ) {
            try {
              ctx.drawImage(this.battleBackdropCanvas, 0, 0, 1, 1, 0, 0, 1, 1);
            } catch {
              // Ignore warmup drawImage errors so stage render proceeds cleanly
            }
          }
          if (
            this.battleSpotlightCanvas != null &&
            this.battleSpotlightCanvas.width > 0 &&
            this.battleSpotlightCanvas.height > 0
          ) {
            try {
              ctx.drawImage(this.battleSpotlightCanvas, 0, 0, 1, 1, 0, 0, 1, 1);
            } catch {
              // Ignore warmup drawImage errors so stage render proceeds cleanly
            }
          }
        } catch (err) {
          this.releaseGpuWarmupCanvas();
          throw err;
        } finally {
          ctx.globalAlpha = prevWarmupAlpha;
          ctx.restore();
          if (this.gpuWarmupReleaseFrames > 0) {
            this.gpuWarmupBlitCompleted = true;
          }
        }
      } else {
        // Mark minimal stub ctx without drawImage complete so runUpdateTick() can
        // count down gpuWarmupReleaseFrames and release gpuWarmupCanvas.
        this.gpuWarmupBlitCompleted = true;
      }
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
        if (dungeonView && dungeonView.width > 0 && dungeonView.height > 0) {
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
        const battleBossStage = normalizeBossStage(vm.battle.bossStage);
        const bossOverlayScale =
          battleBossStage !== null ? computeBossArriveOverlayAlphaScale(entSnap) : 1;
        if (entSnap.phase === 'arrive') {
          const effectiveBannerAlpha = entSnap.bannerAlpha * bossOverlayScale;
          if (effectiveBannerAlpha > 0.01) {
            const bannerLayout =
              battleBossStage !== null
                ? computeBossArriveBannerLayout(w, h)
                : computeBattleArriveBannerLayout(w, h);
            const applyFadeAlpha = bossOverlayScale < 0.999;
            let prevGlobalAlpha = 1;
            if (applyFadeAlpha) {
              try {
                const rawAlpha = ctx.globalAlpha;
                if (typeof rawAlpha === 'number' && Number.isFinite(rawAlpha)) {
                  prevGlobalAlpha = clamp(rawAlpha, 0, 1);
                }
              } catch {
                prevGlobalAlpha = 1;
              }
            }
            ctx.save();
            try {
              if (applyFadeAlpha) {
                try {
                  ctx.globalAlpha = clamp(prevGlobalAlpha * bossOverlayScale, 0, 1);
                } catch {
                  // Ignore read-only or throwing globalAlpha accessors on non-standard canvas stubs.
                }
              }
              ctx.translate(bannerLayout.translateX, bannerLayout.translateY);
              if (bannerLayout.scale !== 1) {
                ctx.scale(bannerLayout.scale, bannerLayout.scale);
              }
              this.battleEntrance.drawOverlay(ctx, bannerLayout.directorWidth, h);
            } finally {
              ctx.restore();
              if (applyFadeAlpha) {
                try {
                  ctx.globalAlpha = prevGlobalAlpha;
                } catch {
                  // Ignore read-only or throwing globalAlpha accessors on non-standard canvas stubs.
                }
              }
            }
          }
        } else {
          this.battleEntrance.drawOverlay(ctx, w, h);
        }
        const warningAlpha = entSnap.bannerAlpha * bossOverlayScale;
        if (battleBossStage !== null && warningAlpha > 0.01) {
          const calm = this.reducedMotion || this.reducedStimulus;
          drawBossEntranceWarning(
            ctx,
            battleBossStage.archetypeId,
            this.elapsedSec,
            calm,
            w,
            h,
            warningAlpha,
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
      if (this.pendingExploreSynergyHudMeasure) {
        this.pendingExploreSynergyHudMeasure = false;
        if (this.cachedSynergyHudInBattle) {
          this.battleSynergyHudBoundsDirty = true;
        }
        const resolvedExploreRect = this.getCachedBattleRelicSynergyHudBounds();
        this.cachedSynergyHudInBattle = false;
        this.vfx.setRelicSynergyHudBounds(
          resolvedExploreRect !== null && resolvedExploreRect.y >= 400
            ? resolvedExploreRect
            : null,
        );
      }
      this.renderExploreStage(ctx, vm, w, h);
      if (this.bossStageDirector.isActive()) {
        this.bossStageDirector.drawOverlay(ctx, w, h);
      }
    }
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
      readonly dungeonView?: DungeonRenderView | null;
      readonly cameraOverride: Point2D;
      readonly spritesOverride: readonly StageEncounterSprite[];
    },
  ): void {
    if (ctx == null || typeof ctx !== 'object') {
      return;
    }
    const animTime = this.getAnimTimeSec();
    const activeDungeonView = entranceOpts?.dungeonView ?? this.stageDungeonView;
    if (activeDungeonView == null) {
      return;
    }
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
      if (this.runState.trapMode === true && Array.isArray(traps)) {
        for (let i = 0; i < traps.length; i += 1) {
          const trap = traps[i];
          if (trap != null && trap.visible !== false && trap.pos != null && samePoint(trap.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && this.runState.vaultMode === true && Array.isArray(d.vaults)) {
        for (let i = 0; i < d.vaults.length; i += 1) {
          const vault = d.vaults[i];
          if (vault != null && vault.pos != null && samePoint(vault.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && this.runState.sanctuaryMode === true && Array.isArray(d.sanctuaries)) {
        for (let i = 0; i < d.sanctuaries.length; i += 1) {
          const sanc = d.sanctuaries[i];
          if (sanc != null && sanc.pos != null && samePoint(sanc.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && this.runState.altarMode === true && Array.isArray(d.altars)) {
        for (let i = 0; i < d.altars.length; i += 1) {
          const altar = d.altars[i];
          if (altar != null && altar.pos != null && samePoint(altar.pos, playerPos)) {
            hasPlayerOnFloorLandmark = true;
            break;
          }
        }
      }
      if (!hasPlayerOnFloorLandmark && this.runState.eliteTrialMode === true && Array.isArray(d.eliteTrials)) {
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

    const hasCtxSaveRestore =
      typeof ctx.save === 'function' && typeof ctx.restore === 'function';
    const hasStageOverlayCtx =
      hasCtxSaveRestore &&
      typeof ctx.beginPath === 'function' &&
      typeof ctx.moveTo === 'function' &&
      typeof ctx.lineTo === 'function' &&
      typeof ctx.arc === 'function' &&
      typeof ctx.fill === 'function' &&
      typeof ctx.stroke === 'function';

    const activeSecretRevealBurst =
      hasCtxSaveRestore &&
      typeof ctx.translate === 'function' &&
      entranceOpts === undefined &&
      !this.reducedMotion &&
      !this.reducedStimulus &&
      this.secretRevealBurst !== null &&
      Number.isFinite(this.secretRevealBurst.elapsedSec) &&
      this.secretRevealBurst.elapsedSec < SECRET_REVEAL_SHAKE_DURATION_SEC
        ? this.secretRevealBurst
        : null;
    const hasSecretRevealShake = activeSecretRevealBurst !== null;
    let shakeX = 0;
    let shakeY = 0;
    if (activeSecretRevealBurst !== null) {
      const shakeP = clamp(
        activeSecretRevealBurst.elapsedSec / SECRET_REVEAL_SHAKE_DURATION_SEC,
        0,
        1,
      );
      const shakeAmp = (1 - shakeP) * (1 - shakeP) * 2.5;
      shakeX = Math.sin(shakeP * Math.PI * 6) * shakeAmp;
      shakeY = Math.cos(shakeP * Math.PI * 4) * shakeAmp * 0.6;
      ctx.save();
    }

    try {
      if (
        hasSecretRevealShake &&
        typeof ctx.translate === 'function' &&
        Number.isFinite(shakeX) &&
        Number.isFinite(shakeY)
      ) {
        ctx.translate(shakeX, shakeY);
      }
    SCRATCH_DUNGEON_VIEWPORT_OPTS.skipPlayerToken = deferPlayerTokenToPassC;
    SCRATCH_DUNGEON_VIEWPORT_OPTS.cameraX = cameraPos.x;
    SCRATCH_DUNGEON_VIEWPORT_OPTS.cameraY = cameraPos.y;
    SCRATCH_DUNGEON_VIEWPORT_OPTS.playerRenderX = renderPos.x;
    SCRATCH_DUNGEON_VIEWPORT_OPTS.playerRenderY = renderPos.y;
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
    if (hasStageOverlayCtx && this.runState !== null && !this.runState.dungeon.stairsUnlocked) {
      const stairsPos = this.runState.dungeon.stairsPos;
      if (isTileVisible(this.runState.dungeon, stairsPos)) {
        const sx = originX + (stairsPos.x + 0.5) * tileSize;
        const sy = originY + (stairsPos.y + 0.5) * tileSize;
        ctx.save();
        try {
          ctx.strokeStyle = withAlpha(PALETTE.dangerCoral, 0.85);
          ctx.lineWidth = 1.6;
          safeSetLineDash(ctx, DASH_STAIRS_LOCKED);
          ctx.beginPath();
          ctx.arc(sx, sy, tileSize * 0.42, 0, Math.PI * 2);
          ctx.stroke();
        } finally {
          safeSetLineDash(ctx, DASH_EMPTY);
          ctx.restore();
        }
      }
    }

    // Pass A0: Resolved encounter remnants (ash cross for defeated, jade seal ring for pacted), sanctuary hearths, vaults, blood-pact altars & corridor traps
    if (hasStageOverlayCtx && this.runState !== null) {
      this.drawResolvedRemnants(ctx, this.runState.dungeon, metrics);
      if (this.runState.sanctuaryMode === true) {
        this.drawSanctuaryHearths(ctx, this.runState.dungeon, metrics, animTime);
      }
      if (this.runState.vaultMode === true) {
        this.drawVaultLandmark(ctx, this.runState.dungeon, metrics, animTime);
      }
      if (this.runState.altarMode === true) {
        this.drawAltarLandmark(ctx, this.runState.dungeon, metrics, animTime);
      }
      if (this.runState.eliteTrialMode === true) {
        this.drawEliteTrialLandmark(ctx, this.runState.dungeon, metrics, animTime);
      }
      if (this.runState.trapMode === true) {
        this.drawTrapLandmark(ctx, this.runState.dungeon, metrics, animTime);
      }
    }

    // Pass A: Chasing beast movement trails (strictly clipped to currently visible tiles)
    if (hasStageOverlayCtx && this.runState !== null) {
      this.drawChasingTrails(ctx, this.runState.dungeon, metrics);
    }

    // Pass A1.5: Subtle zero-GC warm-lantern breadcrumbs & destination corner brackets for active click-to-path auto-walk
    if (
      hasStageOverlayCtx &&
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
        safeSetLineDash(ctx, DASH_EMPTY);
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
        safeSetLineDash(ctx, DASH_EMPTY);
        ctx.restore();
      }
    }

    // Pass A1.5b: Subtle zero-GC ghost path preview & semantic hover tile reticle (R73)
    if (
      hasStageOverlayCtx &&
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
        safeSetLineDash(ctx, DASH_EMPTY);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (hoverLen >= 2) {
          const stepX = this.exploreHoverStepX;
          const stepY = this.exploreHoverStepY;
          const lastIdx = hoverLen - 1;
          const haloR = tileSize * 0.115;
          const inkR = tileSize * (calmHover ? 0.076 : 0.082);
          const dotR = tileSize * (calmHover ? 0.052 : 0.058);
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
          ctx.lineWidth = calmHover ? 3.2 : 3.6;
          ctx.stroke();
          ctx.strokeStyle = reticleStrokeColor;
          ctx.lineWidth = calmHover ? 1.55 : 1.8;
          ctx.stroke();
        }
      } finally {
        safeSetLineDash(ctx, DASH_EMPTY);
        ctx.restore();
      }
    }

    // Pass A2: Subtle zero-GC lantern corner bracket / ring tap feedback for explore click-to-move
    if (
      hasStageOverlayCtx &&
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
            safeSetLineDash(ctx, DASH_EMPTY);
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
            safeSetLineDash(ctx, DASH_EMPTY);
            ctx.restore();
          }
        }
      }
    }

    // Pass B: Visible unresolved wild encounters (smoothly interpolated during roamer step glides)
    const triggeredEnemyPos =
      entranceOpts !== undefined ? this.battleEntrance.getSnapshot().enemyWorldPos : null;
    let statusBadgeCount = 0;
    try {
    for (let i = 0; i < visibleSprites.length; i += 1) {
      const enc = visibleSprites[i];
      if (enc == null || enc.pos == null) {
        continue;
      }
      const visEncPos = this.getEncounterVisualPos(enc.id, enc.pos);
      const cx = originX + (visEncPos.x + 0.5) * tileSize;
      const cy = originY + (visEncPos.y + 0.5) * tileSize;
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

      const dist = manhattan(enc.pos, playerPos);
      const disengageGraceSteps = normalizeExploreDisengageGraceSteps(
        enc.disengageGraceSteps,
        enc.tier,
      );
      const isDisengaged = disengageGraceSteps > 0;
      const visual = resolveVisualClanForSpecies(enc.speciesId, CONTENT_PACK);
      this.drawEncounterFloorRing(ctx, cx, cy, tileSize, enc.tier, enc.chasing, isDisengaged);

      if (hasStageOverlayCtx) {
        if (isDisengaged) {
          let prevGlobalAlpha = 1;
          try {
            const rawAlpha = ctx.globalAlpha;
            if (typeof rawAlpha === 'number' && Number.isFinite(rawAlpha)) {
              prevGlobalAlpha = clamp(rawAlpha, 0, 1);
            }
          } catch {
            prevGlobalAlpha = 1;
          }
          const canSaveRestore =
            typeof ctx.save === 'function' && typeof ctx.restore === 'function';
          let didSave = false;
          if (canSaveRestore) {
            ctx.save();
            didSave = true;
          }
          let didMutateGlobalAlpha = false;
          try {
            try {
              ctx.globalAlpha = clamp(
                prevGlobalAlpha * DISENGAGED_ENCOUNTER_SPRITE_ALPHA,
                0,
                1,
              );
              didMutateGlobalAlpha = true;
            } catch {
              // Degrade cleanly on read-only or throwing canvas mocks.
            }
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
          } finally {
            if (didSave) {
              try {
                ctx.restore();
              } finally {
                if (didMutateGlobalAlpha) {
                  try {
                    ctx.globalAlpha = prevGlobalAlpha;
                  } catch {
                    // Degrade cleanly on read-only or throwing canvas mocks.
                  }
                }
              }
            } else if (didMutateGlobalAlpha) {
              try {
                ctx.globalAlpha = prevGlobalAlpha;
              } catch {
                // Degrade cleanly on read-only or throwing canvas mocks.
              }
            }
          }
        } else {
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
        }
      }

      const isTriggeredEntranceFoe =
        triggeredEnemyPos !== null && samePoint(enc.pos, triggeredEnemyPos);
      if ((isDisengaged || enc.chasing || enc.tier === 'boss') && !isTriggeredEntranceFoe) {
        const label = getEncounterStatusPillLabel(enc.chasing, dist, disengageGraceSteps);
        const pillTopY = computeEncounterStatusPillY(
          enc.pos,
          playerPos,
          cy,
          tileSize,
          ENCOUNTER_STATUS_PILL_HEIGHT,
        );
        const slot = this.acquireEncounterStatusBadgeSlot(statusBadgeCount);
        slot.id = enc.id;
        slot.label = label;
        slot.chasing = isDisengaged ? false : enc.chasing;
        slot.disengaged = isDisengaged;
        slot.cx = cx;
        slot.x = 0;
        slot.y = pillTopY;
        slot.width = 0;
        slot.height = ENCOUNTER_STATUS_PILL_HEIGHT;
        statusBadgeCount += 1;
      }
    }

    if (statusBadgeCount === 1) {
      const only = this.encounterStatusBadgeScratch[0]!;
      const safeViewportW =
        Number.isFinite(width) && width > 0 ? width : VIEWPORT.width;
      const safeViewportH =
        Number.isFinite(height) && height > 0 ? height : VIEWPORT.height;
      const maxPillY = Math.max(
        ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
        safeViewportH - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN,
      );
      const hasSaveRestore =
        typeof ctx.save === 'function' && typeof ctx.restore === 'function';
      let didSave = false;
      if (hasSaveRestore) {
        ctx.save();
        didSave = true;
      }
      try {
        this.setCtxFont(ctx, FONT_MONO_12);
        const pillW = this.measureMono12CeilWidth(ctx, only.label) + 16;
        const maxPillX = Math.max(
          VIEWPORT.safePadding,
          safeViewportW - VIEWPORT.safePadding - pillW,
        );
        only.width = pillW;
        only.height = ENCOUNTER_STATUS_PILL_HEIGHT;
        only.x = clamp(
          Math.round(Number.isFinite(only.cx) ? only.cx - pillW * 0.5 : VIEWPORT.safePadding),
          VIEWPORT.safePadding,
          maxPillX,
        );
        only.y = clamp(
          Math.round(Number.isFinite(only.y) ? only.y : ENCOUNTER_STATUS_PILL_TOP_SAFE_Y),
          ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
          maxPillY,
        );
      } finally {
        if (didSave) {
          ctx.restore();
        }
      }
      this.drawEncounterStatusPill(
        ctx,
        only.cx,
        only.y,
        only.label,
        only.chasing,
        width,
        height,
        only.disengaged,
      );
    } else if (statusBadgeCount > 1) {
      const safeViewportW =
        Number.isFinite(width) && width > 0 ? width : VIEWPORT.width;
      const safeViewportH =
        Number.isFinite(height) && height > 0 ? height : VIEWPORT.height;
      const maxPillY = Math.max(
        ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
        safeViewportH - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN,
      );
      const hasSaveRestore =
        typeof ctx.save === 'function' && typeof ctx.restore === 'function';
      let didSave = false;
      if (hasSaveRestore) {
        ctx.save();
        didSave = true;
      }
      try {
        this.setCtxFont(ctx, FONT_MONO_12);
        for (let i = 0; i < statusBadgeCount; i += 1) {
          const slot = this.encounterStatusBadgeScratch[i]!;
          const pillW = this.measureMono12CeilWidth(ctx, slot.label) + 16;
          const maxPillX = Math.max(
            VIEWPORT.safePadding,
            safeViewportW - VIEWPORT.safePadding - pillW,
          );
          slot.width = pillW;
          slot.height = ENCOUNTER_STATUS_PILL_HEIGHT;
          slot.x = clamp(
            Math.round(Number.isFinite(slot.cx) ? slot.cx - pillW * 0.5 : VIEWPORT.safePadding),
            VIEWPORT.safePadding,
            maxPillX,
          );
          slot.y = clamp(
            Math.round(Number.isFinite(slot.y) ? slot.y : ENCOUNTER_STATUS_PILL_TOP_SAFE_Y),
            ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
            maxPillY,
          );
        }
      } finally {
        if (didSave) {
          ctx.restore();
        }
      }
      deoverlapChaserStatusBadges(
        this.encounterStatusBadgeScratch,
        statusBadgeCount,
        ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
        maxPillY,
        ENCOUNTER_STATUS_PILL_VERTICAL_GAP,
      );
      for (let i = 0; i < statusBadgeCount; i += 1) {
        const slot = this.encounterStatusBadgeScratch[i]!;
        this.drawEncounterStatusPill(
          ctx,
          slot.cx,
          slot.y,
          slot.label,
          slot.chasing,
          width,
          height,
          slot.disengaged,
        );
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

      if (hasStageOverlayCtx && isStepGliding && this.playerGlideFrom !== null) {
        const fromCx = originX + (this.playerGlideFrom.x + 0.5) * tileSize;
        const fromCy = originY + (this.playerGlideFrom.y + 0.5) * tileSize;
        const wakeAlpha =
          0.34 * (1 - clamp(this.playerGlideElapsedSec / Math.max(0.01, this.playerGlideDurationSec), 0, 1));
        if (wakeAlpha > 0.02) {
          ctx.save();
          try {
            ctx.strokeStyle = withAlpha(PALETTE.amberBright, wakeAlpha);
            ctx.lineWidth = Math.max(2, tileSize * 0.06);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(fromCx, fromCy);
            ctx.lineTo(playerCx, playerCy);
            ctx.stroke();
          } finally {
            ctx.restore();
          }
        }
      }

      drawPlayerToken(ctx, playerCx, playerCy, tileSize, animTime);
    }

    // Pass C2: Expanding jade-amber seal halo when claiming a dungeon shrine (static calm ring under reducedStimulus)
    if (hasStageOverlayCtx && !this.reducedMotion && this.shrineBurst !== null) {
      const sx = originX + (this.shrineBurst.x + 0.5) * tileSize;
      const sy = originY + (this.shrineBurst.y + 0.5) * tileSize;
      if (this.reducedStimulus) {
        ctx.save();
        try {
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
        } finally {
          ctx.restore();
        }
      } else {
        const p = clamp(this.shrineBurst.elapsedSec / this.shrineBurst.durationSec, 0, 1);
        const easeOut = 1 - (1 - p) * (1 - p);
        const alpha = (1 - p) * 0.88;
        if (alpha > 0.02) {
          ctx.save();
          try {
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
          } finally {
            ctx.restore();
          }
        }
      }
    }

    // Pass C3: Deterministic tactile burst pulse on triggered corridor trap tile (static/subtle under reduced motion or reduced stimulus)
    if (hasStageOverlayCtx && this.trapBurst !== null) {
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
          safeSetLineDash(ctx, DASH_EMPTY);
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
          try {
            safeSetLineDash(ctx, DASH_EMPTY);
          } finally {
            ctx.restore();
          }
        }
      }
    }

    // Pass C4: Deterministic explore-stage ripple pulse when 4F corrode tide surges under the player
    if (hasStageOverlayCtx && this.tideSurgeBurst !== null) {
      const sx = originX + (this.tideSurgeBurst.x + 0.5) * tileSize;
      const sy = originY + (this.tideSurgeBurst.y + 0.5) * tileSize;
      if (Number.isFinite(sx) && Number.isFinite(sy)) {
        const calm = this.reducedMotion || this.reducedStimulus;
        ctx.save();
        try {
          safeSetLineDash(ctx, DASH_EMPTY);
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

            safeSetLineDash(ctx, DASH_EMPTY);
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, backingAlpha);
            ctx.lineWidth = 3.4;
            ctx.beginPath();
            ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
            ctx.stroke();
            safeSetLineDash(ctx, DASH_CORRODE_RING);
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

              safeSetLineDash(ctx, DASH_EMPTY);
              ctx.strokeStyle = withAlpha(PALETTE.inkDeep, Math.min(0.92, alpha * 0.95));
              ctx.lineWidth = 3.6;
              ctx.beginPath();
              ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
              ctx.stroke();
              safeSetLineDash(ctx, DASH_CORRODE_RING);
              ctx.strokeStyle = withAlpha(PALETTE.elWater, alpha * 0.84);
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
              ctx.stroke();
            }
          }
        } finally {
          try {
            safeSetLineDash(ctx, DASH_EMPTY);
          } finally {
            ctx.restore();
          }
        }
      }
    }

    // Pass C5: Ceremonial violet-amber halo celebration when a blood-pact altar offering resolves (suppressed in reducedMotion; static calm halo in OS reducedStimulus)
    if (hasStageOverlayCtx) {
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
          safeSetLineDash(ctx, DASH_EMPTY);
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
          try {
            safeSetLineDash(ctx, DASH_EMPTY);
          } finally {
            ctx.restore();
          }
        }
      }
      }
    }

    // Pass C6: Stone-fracture jade seal burst when a breakable secret wall opens (suppressed in reducedMotion; calm ring in reducedStimulus)
    if (hasStageOverlayCtx && !this.reducedMotion && this.secretRevealBurst !== null) {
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
          safeSetLineDash(ctx, DASH_EMPTY);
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
          safeSetLineDash(ctx, DASH_EMPTY);
          ctx.restore();
        }
      }
    }

    // Pass D: Contextual stairs, sanctuary, vault, unused blood-pact altar, or adjacent cracked-wall prompt pill
    let hasBottomPromptPill = false;
    if (hasStageOverlayCtx) {
      if (this.isPlayerOnStairs(vm)) {
        const unlocked =
          this.runState !== null
            ? this.runState.dungeon.stairsUnlocked
            : vm.dungeon.stairsUnlocked !== false;
        const isFinalFloor =
          this.runState !== null
            ? this.runState.floor >= this.runState.maxFloors
            : vm.dungeon.floor >= vm.dungeon.maxFloor;
        this.drawStairsPromptPill(ctx, width, unlocked, isFinalFloor);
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
    }

    // Pass E: Nearby visible roamer threat scout pill (memoized per (vm, playerX, playerY, modalOpen), anti-spoiler, HUD-safe)
    if (hasStageOverlayCtx && entranceOpts === undefined && this.runState !== null && vm.phase === 'explore') {
      const scout = this.resolveCachedNearbyRoamerScout(vm);
      if (scout !== null) {
        const visScoutPos = this.getEncounterVisualPos(scout.encounterId, scout.pos);
        const scx = originX + (visScoutPos.x + 0.5) * tileSize;
        const scy = originY + (visScoutPos.y + 0.5) * tileSize;
        let scoutHasDisengagedStatusPill = false;
        for (let i = 0; i < visibleSprites.length; i += 1) {
          const sp = visibleSprites[i];
          if (sp != null && sp.id === scout.encounterId) {
            scoutHasDisengagedStatusPill =
              normalizeExploreDisengageGraceSteps(sp.disengageGraceSteps, sp.tier) > 0;
            break;
          }
        }
        // R69-B9O (@mon-world [06:51]): Append a 0-alloc top relic-toast guard rect (bottom = 228px) into avoidRects
        // so tall 3-line upside + 2-line downside .nc-relic-toast banners never overlap Canvas roamerScoutPill.
        if (vm.relicToast != null && statusBadgeCount < 16) {
          const safeVw = Number.isFinite(width) && width > 0 ? width : VIEWPORT.width;
          const toastGuard = this.acquireEncounterStatusBadgeSlot(statusBadgeCount);
          toastGuard.id = '';
          toastGuard.label = '';
          toastGuard.chasing = false;
          toastGuard.disengaged = false;
          toastGuard.cx = safeVw * 0.5;
          toastGuard.x = safeVw * 0.5 - 228;
          toastGuard.y = 52;
          toastGuard.width = 456;
          toastGuard.height = 176;
          statusBadgeCount += 1;
        }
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
          scoutHasDisengagedStatusPill,
          this.encounterStatusBadgeScratch,
          statusBadgeCount,
        );
      }
    }
    } finally {
      for (let i = 0; i < statusBadgeCount; i += 1) {
        const slot = this.encounterStatusBadgeScratch[i]!;
        slot.id = '';
        slot.label = '';
        slot.chasing = false;
        slot.disengaged = false;
        slot.x = 0;
        slot.y = 0;
        slot.width = 0;
      }
    }

    // Pass F: Active explore-stage VFX (e.g. floor_descended party level-up ascension)
    if (
      hasStageOverlayCtx &&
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
      if (
        dungeon != null &&
        Array.isArray(dungeon.encounters) &&
        Array.isArray(dungeon.visible) &&
        Number.isInteger(dungeon.width) &&
        Number.isInteger(dungeon.height) &&
        dungeon.width > 0 &&
        dungeon.height > 0
      ) {
        for (const enc of dungeon.encounters) {
          if (
            enc == null ||
            enc.resolved ||
            !isInBoundsGridPoint(enc.pos, dungeon.width, dungeon.height)
          ) {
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
            disengageGraceSteps: getExploreEncounterDisengageGraceSteps(enc),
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
            disengageGraceSteps: 0,
          });
        } else if (cell.marker === 'encounter') {
          previewSprites.push({
            id: `preview_enc_${cell.x}_${cell.y}`,
            speciesId: (cell.x + cell.y) % 2 === 0 ? 'corrode_moss' : 'echo_eave',
            pos: { x: cell.x, y: cell.y },
            tier: 'common',
            chasing: cell.chasing === true,
            disengageGraceSteps: 0,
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
    drawExploreSanctuaryHearths(
      ctx,
      dungeon,
      metrics,
      animTime,
      this.runState?.sanctuaryMode === true,
      this.reducedMotion || this.reducedStimulus,
    );
  }

  private drawSanctuaryPromptPill(ctx: CanvasRenderingContext2D, width: number): void {
    const label = '◎ 已立于憩息火盆旁 · 按 [E] 或 [Enter] 启炉休整';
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
    drawExploreVaultLandmark(
      ctx,
      dungeon,
      metrics,
      animTime,
      this.runState?.vaultMode === true,
      this.reducedMotion || this.reducedStimulus,
    );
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
    drawExploreEliteTrialLandmark(
      ctx,
      dungeon,
      metrics,
      animTime,
      this.runState?.eliteTrialMode === true,
      this.reducedMotion || this.reducedStimulus,
    );
  }

  private drawAltarLandmark(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
    animTime: number,
  ): void {
    if (this.runState?.altarMode !== true) {
      return;
    }
    const altars = dungeon.altars;
    if (!Array.isArray(altars) || altars.length === 0) {
      return;
    }
    const visibleArr = Array.isArray(dungeon.visible) ? dungeon.visible : null;
    const exploredArr = Array.isArray(dungeon.explored) ? dungeon.explored : null;
    if (
      (visibleArr === null && exploredArr === null) ||
      !Number.isInteger(dungeon.width) ||
      !Number.isInteger(dungeon.height) ||
      dungeon.width <= 0 ||
      dungeon.height <= 0
    ) {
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
      safeSetLineDash(ctx, DASH_EMPTY);

      for (let i = 0; i < altars.length; i += 1) {
        const altar: AltarNode | undefined = altars[i];
        if (altar == null || !isInBoundsGridPoint(altar.pos, dungeon.width, dungeon.height)) {
          continue;
        }
        const ax: number = altar.pos.x;
        const ay: number = altar.pos.y;
        const idx = ay * dungeon.width + ax;
        const vis = visibleArr !== null && visibleArr[idx] === true;
        const exp = exploredArr !== null && exploredArr[idx] === true;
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
          safeSetLineDash(ctx, DASH_EMPTY);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.31, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = vis ? ALTAR_SPENT_RING_VIS : ALTAR_SPENT_RING_EXP;
          ctx.lineWidth = 1.5;
          safeSetLineDash(ctx, DASH_ALTAR_SPENT);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.31, 0, Math.PI * 2);
          ctx.stroke();
          safeSetLineDash(ctx, DASH_EMPTY);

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
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.restore();
    }
  }

  private drawAltarPromptPill(ctx: CanvasRenderingContext2D, width: number): void {
    const label = '❖ 已立于血契古坛旁 · 按 [E] 或 [Enter] 启坛立契';
    const accent = PALETTE.weaknessViolet;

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
    drawExploreTrapLandmark(
      ctx,
      dungeon,
      metrics,
      animTime,
      this.runState?.trapMode === true,
      this.reducedMotion || this.reducedStimulus,
    );
  }

  private drawVaultPromptPill(ctx: CanvasRenderingContext2D, width: number): void {
    const label = '◆ 已立于藏器宝库旁 · 按 [E] 或 [Enter] 启封宝匣';
    const accent = PALETTE.amberBright;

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

  private drawResolvedRemnants(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
  ): void {
    drawExploreResolvedRemnants(ctx, dungeon, metrics, this.pactedEncounterIds);
  }

  private drawChasingTrails(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: ViewportMetrics,
  ): void {
    drawExploreChasingTrails(ctx, dungeon, metrics, this.chasingTrails);
  }

  private drawEncounterFloorRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tileSize: number,
    tier: EncounterTier,
    chasing: boolean,
    disengaged = false,
  ): void {
    if (
      ctx == null ||
      typeof ctx !== 'object' ||
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(tileSize) ||
      tileSize <= 0 ||
      typeof ctx.beginPath !== 'function' ||
      typeof ctx.arc !== 'function' ||
      typeof ctx.fill !== 'function' ||
      typeof ctx.stroke !== 'function'
    ) {
      return;
    }
    const hasSaveRestore =
      typeof ctx.save === 'function' && typeof ctx.restore === 'function';
    let didSave = false;
    let didSetDash = false;
    if (hasSaveRestore) {
      ctx.save();
      didSave = true;
    }
    try {
      if (disengaged) {
        const ringR = tileSize * 0.39;
        // Calm cool-teal cushion + dashed ink-backed ring signals safely passable disengaged state
        ctx.fillStyle = ENCOUNTER_FLOOR_RING_DISENGAGED_CUSHION;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.fill();

        safeSetLineDash(ctx, DASH_ENCOUNTER_DISENGAGED);
        didSetDash = true;
        ctx.strokeStyle = ENCOUNTER_FLOOR_RING_INK_BACKING;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = ENCOUNTER_FLOOR_RING_DISENGAGED_STROKE;
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();
      } else if (chasing) {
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
        const ringR = tileSize * 0.39;
        // Warm ochre floor cushion lifts 32px dark-ink roamers off dark dungeon stone
        ctx.fillStyle = ENCOUNTER_FLOOR_RING_NORMAL_CUSHION;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.fill();

        // Dark-ink contrast backing ring strictly before foeOchre outer ring
        ctx.strokeStyle = ENCOUNTER_FLOOR_RING_INK_BACKING;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = ENCOUNTER_FLOOR_RING_NORMAL_STROKE;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();
      }
    } finally {
      if (didSetDash) {
        safeSetLineDash(ctx, DASH_EMPTY);
      }
      if (didSave) {
        ctx.restore();
      }
    }
  }

  private drawEncounterStatusPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    label: string,
    chasing: boolean,
    viewportWidth: number,
    viewportHeight: number = VIEWPORT.height,
    disengaged = false,
  ): void {
    if (
      ctx == null ||
      typeof ctx !== 'object' ||
      typeof ctx.beginPath !== 'function' ||
      typeof ctx.moveTo !== 'function' ||
      typeof ctx.lineTo !== 'function' ||
      typeof ctx.closePath !== 'function' ||
      typeof ctx.fill !== 'function' ||
      typeof ctx.stroke !== 'function' ||
      typeof ctx.fillText !== 'function'
    ) {
      return;
    }
    const hasSaveRestore =
      typeof ctx.save === 'function' && typeof ctx.restore === 'function';
    let didSave = false;
    if (hasSaveRestore) {
      ctx.save();
      didSave = true;
    }
    try {
      this.setCtxFont(ctx, FONT_MONO_12);
      const pillW = this.measureMono12CeilWidth(ctx, label) + 16;
      const pillH = ENCOUNTER_STATUS_PILL_HEIGHT;
      const safeViewportW =
        Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : VIEWPORT.width;
      const safeViewportH =
        Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : VIEWPORT.height;
      const maxPillX = Math.max(VIEWPORT.safePadding, safeViewportW - VIEWPORT.safePadding - pillW);
      const pillX = clamp(
        Math.round(Number.isFinite(cx) ? cx - pillW * 0.5 : VIEWPORT.safePadding),
        VIEWPORT.safePadding,
        maxPillX,
      );
      const maxPillY = Math.max(
        ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
        safeViewportH - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN,
      );
      const pillY = clamp(
        Math.round(Number.isFinite(topY) ? topY : ENCOUNTER_STATUS_PILL_TOP_SAFE_Y),
        ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
        maxPillY,
      );

      traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
      ctx.fillStyle = disengaged
        ? ENCOUNTER_STATUS_PILL_DISENGAGED_BG
        : ENCOUNTER_STATUS_PILL_BG;
      ctx.fill();
      ctx.strokeStyle = disengaged
        ? PALETTE.allyTeal
        : chasing
          ? PALETTE.foeOchre
          : PALETTE.amberPrimary;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawHaloTextInPlace(
        ctx,
        label,
        pillX + pillW * 0.5,
        pillY + pillH * 0.5 + 0.5,
        disengaged ? PALETTE.jadeBright : PALETTE.amberBright,
        2.5,
      );
    } finally {
      if (didSave) {
        ctx.restore();
      }
    }
  }

  private acquireEncounterStatusBadgeSlot(index: number): EncounterStatusBadgeSlot {
    while (this.encounterStatusBadgeScratch.length <= index) {
      this.encounterStatusBadgeScratch.push({
        id: '',
        label: '',
        chasing: false,
        disengaged: false,
        cx: 0,
        x: 0,
        y: 0,
        width: 0,
        height: ENCOUNTER_STATUS_PILL_HEIGHT,
      });
    }
    return this.encounterStatusBadgeScratch[index]!;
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
    hasDisengagedStatusPill = false,
    avoidRects?: readonly StageBoxRect[],
    avoidRectCount?: number,
  ): void {
    ctx.save();
    try {
      this.setCtxFont(ctx, FONT_MONO_12);
      const textW = this.measureMono12CeilWidth(ctx, scout.label);
      this.cachedRoamerScoutPillRect = drawExploreRoamerScoutPill(
        ctx,
        scout,
        textW,
        playerPos,
        roamerCenterX,
        roamerCenterY,
        tileSize,
        viewportWidth,
        viewportHeight,
        hasTopBanner,
        hasBottomPromptPill,
        hasRelicToast,
        hasDisengagedStatusPill,
        this.cachedRoamerScoutPillRect,
        avoidRects,
        avoidRectCount,
      );
    } finally {
      ctx.restore();
    }
  }

  private drawStairsPromptPill(
    ctx: CanvasRenderingContext2D,
    width: number,
    unlocked: boolean,
    isFinalFloor = false,
  ): void {
    const label = unlocked
      ? isFinalFloor
        ? '◆ 已立于通关出口 · 按 [E] 或 [Enter] 凯旋归营'
        : '◆ 已立于石阶之上 · 按 [E] 或 [Enter] 下探深层'
      : isFinalFloor
        ? '通关出口被终夜镇守封印 · 尚不可归营'
        : '石阶被镇守封印 · 尚不可下探';
    const accent = unlocked ? PALETTE.jadeBright : PALETTE.dangerCoral;

    ctx.save();
    try {
      this.setCtxFont(ctx, FONT_MONO_13);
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
      drawHaloTextInPlace(ctx, label, width * 0.5, pillY + pillH * 0.5 + 0.5, accent, 3);
    } finally {
      ctx.restore();
    }
  }

  // ===========================================================================
  // Battle Stage
  // ===========================================================================

  private getBackdropDungeonKey(width: number, height: number): string {
    const d = this.currentVm?.dungeon ?? null;
    if (d == null) {
      return '';
    }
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

  private clearBattleBackdropCache(): void {
    const stale = this.battleBackdropCanvas;
    this.battleBackdropCanvas = null;
    this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSeed = '';
    this.battleBackdropWidth = 0;
    this.battleBackdropHeight = 0;
    this.battleBackdropSecretRoomsRef = undefined;
    this.battleBackdropSecretBits = 0;
    if (stale != null && typeof stale === 'object') {
      zeroCanvasSafe(stale);
    }
  }

  private bakeBattleBackdropCanvas(
    width: number,
    height: number,
    resetBreakerOnSuccess = true,
  ): boolean {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      this.clearBattleBackdropCache();
      return false;
    }
    const d = this.currentVm?.dungeon ?? null;
    if (d == null) {
      this.clearBattleBackdropCache();
      return false;
    }
    const seed = this.runState?.seed ?? '';
    const secretRooms =
      this.runState?.secretRoomMode === true ? this.runState.dungeon?.secretRooms : undefined;
    const secretBits = this.computeBackdropSecretBits(secretRooms);
    if (
      this.battleBackdropCanvas != null &&
      typeof this.battleBackdropCanvas === 'object' &&
      typeof this.battleBackdropKey === 'string' &&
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
      this.pendingBattleBackdropPrebake = false;
      return true;
    }
    const key = this.getBackdropDungeonKey(width, height);
    if (
      this.battleBackdropCanvas != null &&
      typeof this.battleBackdropCanvas === 'object' &&
      this.battleBackdropCanvas.width === width &&
      this.battleBackdropCanvas.height === height &&
      key !== '' &&
      this.battleBackdropKey === key
    ) {
      this.battleBackdropDungeonRef = d;
      this.battleBackdropSeed = seed;
      this.battleBackdropWidth = width;
      this.battleBackdropHeight = height;
      this.battleBackdropSecretRoomsRef = secretRooms;
      this.battleBackdropSecretBits = secretBits;
      this.pendingBattleBackdropPrebake = false;
      return true;
    }
    if (
      typeof document === 'undefined' ||
      document === null ||
      typeof document.createElement !== 'function'
    ) {
      this.clearBattleBackdropCache();
      return false;
    }
    const createElement = document.createElement;
    if (isOffscreenBreakerTripped(this.battleBackdropBreaker, createElement)) {
      this.clearBattleBackdropCache();
      return false;
    }
    const reuse = this.battleBackdropCanvas ?? null;
    this.battleBackdropCanvas = null;
    this.battleBackdropKey = '';
    this.battleBackdropDungeonRef = null;
    this.battleBackdropSeed = '';
    this.battleBackdropWidth = 0;
    this.battleBackdropHeight = 0;
    this.battleBackdropSecretRoomsRef = undefined;
    this.battleBackdropSecretBits = 0;
    let cache: HTMLCanvasElement | null = reuse;
    if (cache == null) {
      try {
        cache = document.createElement('canvas');
      } catch {
        recordOffscreenBreakerFailure(this.battleBackdropBreaker, createElement);
        return false;
      }
    }
    if (cache == null || typeof cache !== 'object' || typeof cache.getContext !== 'function') {
      if (cache != null && typeof cache === 'object') {
        zeroCanvasSafe(cache);
      }
      recordOffscreenBreakerFailure(this.battleBackdropBreaker, createElement);
      return false;
    }
    let baked = false;
    try {
      if (cache.width !== width || cache.height !== height) {
        cache.width = width;
        cache.height = height;
      }
      const cacheCtx = cache.getContext('2d');
      if (!hasStaticTileOffscreenPrimitives(cacheCtx) || this.stageDungeonView == null) {
        return false;
      }
      drawDungeonViewport(cacheCtx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
      const spotlightOverlay = this.ensureBattleSpotlightCanvas(width, height);
      let blittedSpotlight = false;
      if (
        spotlightOverlay != null &&
        typeof spotlightOverlay === 'object' &&
        typeof cacheCtx.drawImage === 'function'
      ) {
        try {
          cacheCtx.drawImage(spotlightOverlay, 0, 0);
          blittedSpotlight = true;
        } catch {
          // Fall back to flat atmospheric veil fill when offscreen drawImage throws
        }
      }
      if (!blittedSpotlight) {
        cacheCtx.fillStyle = BATTLE_VEIL_FALLBACK;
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
      if (resetBreakerOnSuccess) {
        recordOffscreenBreakerSuccess(this.battleBackdropBreaker, createElement);
      }
      this.pendingBattleBackdropPrebake = false;
      baked = true;
      return true;
    } catch {
      return false;
    } finally {
      if (!baked) {
        recordOffscreenBreakerFailure(this.battleBackdropBreaker, createElement);
        zeroCanvasSafe(cache);
      }
    }
  }

  private drawCachedBattleBackdrop(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): boolean {
    if (typeof ctx.drawImage === 'function') {
      const ready = this.bakeBattleBackdropCanvas(width, height, false);

      if (
        ready &&
        this.battleBackdropCanvas != null &&
        typeof this.battleBackdropCanvas === 'object' &&
        this.battleBackdropCanvas.width === width &&
        this.battleBackdropCanvas.height === height &&
        typeof this.battleBackdropKey === 'string' &&
        this.battleBackdropKey !== ''
      ) {
        const createElement =
          typeof document !== 'undefined' &&
          document !== null &&
          typeof document.createElement === 'function'
            ? document.createElement
            : null;
        try {
          ctx.drawImage(this.battleBackdropCanvas, 0, 0);
          if (createElement !== null) {
            recordOffscreenBreakerSuccess(this.battleBackdropBreaker, createElement);
          }
          return true;
        } catch {
          this.clearBattleBackdropCache();
          if (createElement !== null) {
            recordOffscreenBreakerFailure(this.battleBackdropBreaker, createElement);
          }
          // Fall through to direct viewport + veil render when drawImage throws
        }
      }
    }

    // Fallback for non-DOM, drawImage-less, stale-cache, or throwing-drawImage contexts
    if (this.stageDungeonView != null) {
      drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
    }
    ctx.fillStyle = BATTLE_VEIL_FALLBACK;
    ctx.fillRect(0, 0, width, height);
    return false;
  }

  private renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate = false,
    entrance: BattleEntranceSnapshot | null = null,
    isWarmup = false,
    warmupSlice: 'all' | 'units' | 'arena_plates' = 'all',
  ): void {
    this.renderBattleStageBody(
      ctx,
      battle,
      width,
      height,
      hidePrimaryFoePlate,
      entrance,
      isWarmup,
      warmupSlice,
    );
  }

  private renderBattleStageBody(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate = false,
    entrance: BattleEntranceSnapshot | null = null,
    isWarmup = false,
    warmupSlice: 'all' | 'units' | 'arena_plates' = 'all',
  ): void {
    const drawArenaLayer = !isWarmup || warmupSlice !== 'units';
    const drawUnitsAndRail = !isWarmup || warmupSlice !== 'arena_plates';
    const drawPlatesAndRibbons = !isWarmup || warmupSlice !== 'units';

    // 1. Cached nocturnal ruin floor + 3-layer night-ruin depth veil & stone-court tray (1 blit/frame)
    // Warmup renders directly onto detached warmup ctx (warming tiles.ts caches without touching battleBackdropCanvas/Key).
    if (drawArenaLayer) {
      if (isWarmup) {
        if (this.stageDungeonView != null) {
          drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
        }
        let blittedSpotlight = false;
        if (
          this.battleSpotlightCanvas != null &&
          typeof this.battleSpotlightCanvas === 'object' &&
          this.battleSpotlightCanvas.width === width &&
          this.battleSpotlightCanvas.height === height &&
          typeof ctx.drawImage === 'function'
        ) {
          try {
            ctx.drawImage(this.battleSpotlightCanvas, 0, 0);
            blittedSpotlight = true;
          } catch {
            // Fall back to flat atmospheric veil fill when warmup drawImage throws
          }
        }
        if (!blittedSpotlight) {
          ctx.fillStyle = BATTLE_VEIL_FALLBACK;
          ctx.fillRect(0, 0, width, height);
        }
      } else {
        this.drawCachedBattleBackdrop(ctx, width, height);
      }
    }

    const { allies, foes, primaryFoe } = resolveBattleUnits(battle, !isWarmup);
    const battleFoes = Array.isArray(battle.foes) ? battle.foes : EMPTY_UNIT_VIEW_ARRAY;
    let livingFoeCount = 0;
    for (let i = 0; i < battleFoes.length; i += 1) {
      const foe = battleFoes[i];
      if (isBattleUnitObject(foe) && Number.isFinite(foe.hp) && foe.hp > 0) {
        livingFoeCount += 1;
      }
    }
    let selectedTargetIdx = -1;
    if (!isWarmup && !this.isPreview && this.currentVm?.phase === 'battle' && !hidePrimaryFoePlate) {
      const resolvedTargetIdx = this.resolveSelectedTargetIndex(battle);
      if (livingFoeCount >= 2) {
        selectedTargetIdx = resolvedTargetIdx;
      }
    }
    const backSnipeKeys = resolveBackRowSnipeKeys(battle.activeSkills, !isWarmup);
    const hasBackSnipe = backSnipeKeys.length > 0;
    let backSnipeTargetIdx: number | null = null;
    if (
      !isWarmup &&
      !this.isPreview &&
      this.currentVm?.phase === 'battle' &&
      !hidePrimaryFoePlate &&
      livingFoeCount >= 2
    ) {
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
    if (!isWarmup && !this.reducedMotion) {
      const cam = this.vfx.getCameraOffsetInto(SCRATCH_VFX_CAM_OFFSET);
      const bossShake = this.bossStageDirector.getShakeOffset();
      const rawCamX = cam.x + bossShake.x;
      const rawCamY = cam.y + bossShake.y;
      const maxShakePx = this.reducedStimulus ? 1 : 6;
      const clampedX = Number.isFinite(rawCamX) ? clamp(rawCamX, -maxShakePx, maxShakePx) : 0;
      const clampedY = Number.isFinite(rawCamY) ? clamp(rawCamY, -maxShakePx, maxShakePx) : 0;
      camX = clampedX === 0 ? 0 : clampedX;
      camY = clampedY === 0 ? 0 : clampedY;
    }

    // 2. Combat stage world (subject to damped camera shake: 0 under reducedMotion, ±1px under reducedStimulus, ±6px in full mode)
    const safePlateAlpha =
      entrance !== null && Number.isFinite(entrance.plateAlpha)
        ? clamp(entrance.plateAlpha, 0, 1)
        : 1;
    const drawStagePlates = entrance === null || (Number.isFinite(entrance.plateAlpha) && entrance.plateAlpha > 0.01);
    const bossStage = normalizeBossStage(battle.bossStage);
    const showBossHudBar =
      bossStage !== null &&
      ((Number.isFinite(bossStage.hp) && bossStage.hp > 0) ||
        primaryFoe === null ||
        primaryFoe.isBoss);
    const stageFloor =
      typeof this.currentVm?.dungeon?.floor === 'number' &&
      Number.isFinite(this.currentVm.dungeon.floor)
        ? this.currentVm.dungeon.floor
        : (this.runState?.floor ?? 1);
    ctx.save();
    try {
      ctx.translate(camX, camY);

      // Mid-ground twin-ring carved stone dueling dais + 5-floor procedural atmosphere + boss ancient-altar diamond crest
      if (drawArenaLayer) {
        drawBattleDuelingDais(
          ctx,
          battle,
          this.getAnimTimeSec(),
          stageFloor,
          width,
          height,
          this.reducedMotion,
          this.reducedStimulus,
        );
      }

      const allowBackAllyHover =
        !isWarmup &&
        !this.isPreview &&
        this.currentVm?.phase === 'battle' &&
        !hidePrimaryFoePlate &&
        !this.isBattleEntranceInputLocked() &&
        this.battleOutroRemainingSec <= 0 &&
        this.battleOutroView === null &&
        !this.isAnyModalOrPendingChoiceOpen();

      // Draw back-row pedestals + units first, then front-row pedestals + units (zero per-frame filter allocations)
      let backSnipeEntry: PositionedBattleUnit | null = null;
      let frontTargetEntry: PositionedBattleUnit | null = null;
      if (drawUnitsAndRail) {
        for (let i = 0; i < allies.length; i += 1) {
          const entry = allies[i];
          if (entry && !entry.isFront) {
            this.drawBattleUnitWithPedestal(ctx, entry, entrance);
            if (
              allowBackAllyHover &&
              this.hoveredBackAllyPartyIndex !== null &&
              !entry.unit.isActive &&
              Number.isFinite(entry.unit.hp) &&
              entry.unit.hp > 0 &&
              this.resolveBackAllyPartySlotIndex(entry) === this.hoveredBackAllyPartyIndex
            ) {
              this.drawBackAllyHoverReticle(ctx, entry);
            }
          }
        }
        const foeBackReticleReady =
          entrance === null || (entrance.plateAlpha > 0.01 && Math.abs(entrance.foeBackSlideX) <= 4);
        const foeFrontReticleReady =
          entrance === null || (entrance.plateAlpha > 0.01 && Math.abs(entrance.foeSlideX) <= 4);
        for (let i = 0; i < foes.length; i += 1) {
          const entry = foes[i];
          if (!entry || entry.isFront) continue;
          const reticleReady = foeBackReticleReady;
          const isFoeLiving = Number.isFinite(entry.unit.hp) && entry.unit.hp > 0;
          const isTargeted =
            reticleReady &&
            selectedTargetIdx >= 0 &&
            entry.slotIndex === selectedTargetIdx &&
            isFoeLiving;
          const isBackSnipeTarget =
            reticleReady &&
            !isTargeted &&
            backSnipeTargetIdx !== null &&
            entry.slotIndex === backSnipeTargetIdx &&
            isFoeLiving;
          this.drawBattleUnitWithPedestal(ctx, entry, entrance);
          if (isTargeted) {
            if (entrance !== null) {
              const baseAlpha = getFiniteGlobalAlpha(ctx);
              ctx.save();
              try {
                ctx.globalAlpha = baseAlpha * safePlateAlpha;
                this.drawTargetLockReticle(ctx, entry);
              } finally {
                ctx.globalAlpha = baseAlpha;
                ctx.restore();
              }
            } else {
              this.drawTargetLockReticle(ctx, entry);
            }
          } else if (isBackSnipeTarget) {
            if (entrance !== null) {
              const baseAlpha = getFiniteGlobalAlpha(ctx);
              ctx.save();
              try {
                ctx.globalAlpha = baseAlpha * safePlateAlpha;
                this.drawBackSnipeIndicator(ctx, entry);
              } finally {
                ctx.globalAlpha = baseAlpha;
                ctx.restore();
              }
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
            Number.isFinite(entry.unit.hp) &&
            entry.unit.hp > 0;
          this.drawBattleUnitWithPedestal(ctx, entry, entrance);
          if (isTargeted) {
            if (entrance !== null) {
              const baseAlpha = getFiniteGlobalAlpha(ctx);
              ctx.save();
              try {
                ctx.globalAlpha = baseAlpha * safePlateAlpha;
                this.drawTargetLockReticle(ctx, entry);
              } finally {
                ctx.globalAlpha = baseAlpha;
                ctx.restore();
              }
            } else {
              this.drawTargetLockReticle(ctx, entry);
            }
            frontTargetEntry = entry;
          }
        }
      }

      // World-space VFX (shatter rings, impact sparks, particles) beneath enemy status/mini-plates, target/snipe pills & clan ribbons so telemetry stays razor-sharp
      if (!isWarmup) {
        this.vfx.draw(ctx, width, height, 'world');
      }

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
      if (drawStagePlates && drawPlatesAndRibbons) {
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
                Number.isFinite(entry.unit.hp) &&
                entry.unit.hp > 0 &&
                this.resolveBackAllyPartySlotIndex(entry) === this.hoveredBackAllyPartyIndex;
              this.drawBackAllyKeyBadge(ctx, entry, allyBadgeSlideX, allyBadgeAlpha, isHovered);
            }
          }
        }

        const plateBaseAlpha = entrance !== null ? getFiniteGlobalAlpha(ctx) : 1;
        ctx.save();
        try {
          if (entrance !== null) {
            ctx.translate(0, entrance.plateOffsetY);
            ctx.globalAlpha = plateBaseAlpha * safePlateAlpha;
          }
          if (backSnipeEntry !== null) {
            this.drawBackSnipePill(ctx, backSnipeEntry, backSnipeKeys, activeSynergyHudRect);
          }
          if (frontTargetEntry !== null) {
            this.drawTargetLockPill(ctx, frontTargetEntry, backSnipeEntry !== null);
          }

          for (let i = 0; i < allies.length; i += 1) {
            const entry = allies[i];
            if (
              entry &&
              entry.isFront &&
              Number.isFinite(entry.unit.hp) &&
              entry.unit.hp > 0 &&
              entry.unit.clanTelemetry !== undefined
            ) {
              this.drawUnitClanTelemetryRibbon(ctx, entry);
            }
          }
          if (!hidePrimaryFoePlate && !showBossHudBar) {
            for (let i = 0; i < foes.length; i += 1) {
              const entry = foes[i];
              if (
                entry &&
                entry.isFront &&
                Number.isFinite(entry.unit.hp) &&
                entry.unit.hp > 0 &&
                entry.unit.clanTelemetry !== undefined
              ) {
                this.drawUnitClanTelemetryRibbon(ctx, entry);
              }
            }
          }

          const intents = battle.enemyIntents;
          let hasLivingFrontFoe = false;
          for (let i = 0; i < battleFoes.length; i += 1) {
            const foe = battleFoes[i];
            if (
              isBattleUnitObject(foe) &&
              foe.row === 'front' &&
              Number.isFinite(foe.hp) &&
              foe.hp > 0
            ) {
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
            const isBackFoeLiving = Number.isFinite(entry.unit.hp) && entry.unit.hp > 0;
            const isTargeted =
              selectedTargetIdx >= 0 && entry.slotIndex === selectedTargetIdx && isBackFoeLiving;
            let backIntent: EnemyIntentView | null = null;
            if (isBackFoeLiving && intents !== undefined) {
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
            const isPrimaryFoeLiving = Number.isFinite(primaryFoe.hp) && primaryFoe.hp > 0;
            const isPrimaryTargeted =
              selectedTargetIdx >= 0 &&
              primaryFoeSlotIdx === selectedTargetIdx &&
              isPrimaryFoeLiving;
            let leadIntent: EnemyIntentView | null = null;
            if (isPrimaryFoeLiving && intents !== undefined) {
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
                : typeof this.currentVm?.dungeon?.floorHostility === 'number' &&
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
        } finally {
          if (entrance !== null) {
            ctx.globalAlpha = plateBaseAlpha;
          }
          ctx.restore();
        }
      }
    } finally {
      ctx.restore();
    }

    // Fixed Anchor #1: Invariant Turn Order Rail at BATTLE_FIXED_ANCHORS.turnOrderRail (640, 68)
    // Drawn BEFORE overlay VFX so callouts & boss intro banner never get buried behind drawBossHudBar.
    // Suppressed during post-pact outro (hidePrimaryFoePlate) so bound foe never lingers alive on the rail.
    if (drawStagePlates && (drawUnitsAndRail || drawPlatesAndRibbons)) {
      const railBaseAlpha = entrance !== null ? getFiniteGlobalAlpha(ctx) : 1;
      ctx.save();
      try {
        if (entrance !== null) {
          ctx.translate(0, entrance.plateOffsetY);
          ctx.globalAlpha = railBaseAlpha * safePlateAlpha;
        }
        if (drawUnitsAndRail && !hidePrimaryFoePlate) {
          this.drawFixedTurnOrderRail(ctx, battle, primaryFoe, isWarmup);
        }
        if (drawPlatesAndRibbons && showBossHudBar && !hidePrimaryFoePlate && bossStage !== null) {
          const calm = this.reducedMotion || this.reducedStimulus;
          let bossTrail: BossHudHpTrail | undefined;
          if (!calm && this.foeTrailHpByUid.size > 0) {
            let bossUid: string | undefined = primaryFoe?.isBoss ? primaryFoe.instanceId : undefined;
            if (bossUid === undefined && Array.isArray(battle.foes)) {
              for (let i = 0; i < battle.foes.length; i += 1) {
                const foe = battle.foes[i];
                if (foe != null && foe.isBoss) {
                  bossUid = foe.instanceId;
                  break;
                }
              }
            }
            if (bossUid !== undefined) {
              const trailHp = this.foeTrailHpByUid.get(bossUid);
              if (trailHp !== undefined && trailHp > safeInt(bossStage.hp, 0)) {
                this.scratchBossHudTrail.hp = trailHp;
                this.scratchBossHudTrail.tone =
                  this.foeTrailToneByUid.get(bossUid) === 'corrode' ? 'corrode' : 'hit';
                bossTrail = this.scratchBossHudTrail;
              }
            }
          }
          drawBossHudBar(ctx, bossStage, this.elapsedSec, calm, width, bossTrail);
        }
      } finally {
        if (entrance !== null) {
          ctx.globalAlpha = railBaseAlpha;
        }
        ctx.restore();
      }
    }

    // Overlay VFX cleanly on top (Fixed Anchor #3 callouts & boss intro banner)
    if (!isWarmup) {
      this.vfx.draw(ctx, width, height, 'overlay');

      if (bossStage?.charge != null) {
        this.bossStageDirector?.clearStaleInterruptBanner?.();
      }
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
    try {
      // Glowing amber corner lock brackets around targeted creature
      drawCornerBrackets(ctx, boxX, boxY, boxW, boxH, armLen, PALETTE.amberBright);

      // Subtle dashed amber diamond accent around plinth
      const plinthY = pos.y + size * 0.37;
      const rx = size * 0.72;
      const ry = size * 0.25;
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.72 + 0.24 * pulse);
      ctx.lineWidth = 1.6;
      safeSetLineDash(ctx, DASH_RETICLE_WIDE);
      ctx.beginPath();
      ctx.moveTo(pos.x, plinthY - ry);
      ctx.lineTo(pos.x + rx, plinthY);
      ctx.lineTo(pos.x, plinthY + ry);
      ctx.lineTo(pos.x - rx, plinthY);
      ctx.closePath();
      ctx.stroke();
    } finally {
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.restore();
    }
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
    try {
      this.setCtxFont(ctx, FONT_MONO_12_BOLD);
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
      drawHaloTextInPlace(
        ctx,
        label,
        pillX + pillW * 0.5,
        pillY + pillH * 0.5 + 0.5,
        PALETTE.amberBright,
        2.2,
      );
    } finally {
      ctx.restore();
    }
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
    try {
      // Crisp amber corner brackets around hovered living back-row ally sprite
      drawCornerBrackets(ctx, boxX, boxY, boxW, boxH, armLen, PALETTE.amberBright);

      // Subtle dashed amber diamond accent around plinth (reusing module-level DASH constants)
      const plinthY = pos.y + size * 0.37;
      const rx = size * 0.66;
      const ry = size * 0.22;
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.72 + 0.22 * pulse);
      ctx.lineWidth = 1.5;
      safeSetLineDash(ctx, DASH_RETICLE_WIDE);
      ctx.beginPath();
      ctx.moveTo(pos.x, plinthY - ry);
      ctx.lineTo(pos.x + rx, plinthY);
      ctx.lineTo(pos.x, plinthY + ry);
      ctx.lineTo(pos.x - rx, plinthY);
      ctx.closePath();
      ctx.stroke();
    } finally {
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.restore();
    }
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
    try {
      // Crisp jade/cyan secondary snipe corner brackets around back-row target
      drawCornerBrackets(ctx, boxX, boxY, boxW, boxH, armLen, PALETTE.jadeBright);

      // Subtle dashed jade diamond accent around plinth (distinct from gold primary target reticle)
      const plinthY = pos.y + size * 0.37;
      const rx = size * 0.68;
      const ry = size * 0.23;
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.68 + 0.24 * pulse);
      ctx.lineWidth = 1.5;
      safeSetLineDash(ctx, DASH_SEAL_SLOW);
      ctx.beginPath();
      ctx.moveTo(pos.x, plinthY - ry);
      ctx.lineTo(pos.x + rx, plinthY);
      ctx.lineTo(pos.x, plinthY + ry);
      ctx.lineTo(pos.x - rx, plinthY);
      ctx.closePath();
      ctx.stroke();
    } finally {
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.restore();
    }
  }

  private invalidateSynergyHudBoundsCache(clearRect = false): void {
    this.cancelBattleRelicSynergyHudBoundsRefresh();
    if (clearRect) {
      this.hasCachedBattleSynergyHudRect = false;
      this.hasResolvedBattleSynergyHudBounds = false;
    }
    this.cachedSynergyHudInBattle = false;
    this.battleSynergyHudBoundsDirty = true;
    this.pendingExploreSynergyHudMeasure = false;
    this.synergyOverflowWatchFrames = 0;
    this.lastSynergyHudLayoutSig = '';
  }

  private cancelBattleRelicSynergyHudBoundsRefresh(): void {
    const currentGen =
      typeof this.battleSynergyHudBoundsRafGen === 'number' &&
      Number.isFinite(this.battleSynergyHudBoundsRafGen)
        ? this.battleSynergyHudBoundsRafGen
        : 0;
    this.battleSynergyHudBoundsRafGen = currentGen + 1;
    if (typeof this.battleSynergyHudBoundsRafId === 'number') {
      const rafId = this.battleSynergyHudBoundsRafId;
      this.battleSynergyHudBoundsRafId = null;
      if (typeof cancelAnimationFrame === 'function') {
        try {
          cancelAnimationFrame(rafId);
        } catch {
          // Ignore restricted/stubbed cancelAnimationFrame errors during teardown
        }
      }
    } else {
      this.battleSynergyHudBoundsRafId = null;
    }
  }

  private scheduleBattleRelicSynergyHudBoundsRefresh(): boolean {
    if (this.cleanedUp || !this.sceneCreated || typeof requestAnimationFrame !== 'function') {
      return false;
    }
    if (typeof this.battleSynergyHudBoundsRafId === 'number') {
      return true;
    }
    const scheduledGen =
      typeof this.battleSynergyHudBoundsRafGen === 'number' &&
      Number.isFinite(this.battleSynergyHudBoundsRafGen)
        ? this.battleSynergyHudBoundsRafGen
        : 0;
    this.battleSynergyHudBoundsRafGen = scheduledGen;
    let inScheduleCall = true;
    let completedSync = false;
    let rafId: number;
    try {
      rafId = requestAnimationFrame(() => {
        completedSync = true;
        if (scheduledGen !== this.battleSynergyHudBoundsRafGen) {
          return;
        }
        this.battleSynergyHudBoundsRafId = null;
        this.flushBattleRelicSynergyHudBoundsRefresh(!inScheduleCall);
      });
    } catch {
      inScheduleCall = false;
      if (scheduledGen === this.battleSynergyHudBoundsRafGen) {
        this.battleSynergyHudBoundsRafGen = scheduledGen + 1;
      }
      return false;
    }
    inScheduleCall = false;
    if (completedSync) {
      return true;
    }
    if (typeof rafId !== 'number' || !Number.isFinite(rafId)) {
      if (scheduledGen === this.battleSynergyHudBoundsRafGen) {
        this.battleSynergyHudBoundsRafGen = scheduledGen + 1;
      }
      return false;
    }
    if (scheduledGen === this.battleSynergyHudBoundsRafGen) {
      this.battleSynergyHudBoundsRafId = rafId;
    }
    return true;
  }

  private flushBattleRelicSynergyHudBoundsRefresh(allowImmediateRedraw: boolean): void {
    if (this.cleanedUp || !this.sceneCreated || !this.battleSynergyHudBoundsDirty) {
      return;
    }
    const prevRect = this.scratchSynergyHudRect ?? null;
    const prevHadRect = this.hasCachedBattleSynergyHudRect === true && prevRect !== null;
    const prevX = prevHadRect ? prevRect.x : 0;
    const prevY = prevHadRect ? prevRect.y : 0;
    const prevW = prevHadRect ? prevRect.width : 0;
    const prevH = prevHadRect ? prevRect.height : 0;

    const nextRect = this.resolveBattleRelicSynergyHudBounds();
    const nextHadRect = nextRect !== null;

    const vm = this.currentVm;
    const entSnap = this.battleEntrance?.getSnapshot?.() ?? null;
    const inExploreHalfOfEntrance =
      entSnap !== null &&
      entSnap.active &&
      entSnap.renderScene === 'explore' &&
      this.battleEntranceExploreVm != null;
    const inBattleOrOutro =
      !inExploreHalfOfEntrance &&
      ((vm != null && vm.phase === 'battle' && vm.battle != null) ||
        (this.battleOutroView != null && this.battleOutroRemainingSec > 0));
    if (inBattleOrOutro) {
      this.cachedSynergyHudInBattle = true;
      this.vfx?.setRelicSynergyHudBounds?.(nextRect);
    } else {
      this.cachedSynergyHudInBattle = false;
      this.vfx?.setRelicSynergyHudBounds?.(
        nextRect !== null && nextRect.y >= 400 ? nextRect : null,
      );
    }

    const rectChanged =
      prevHadRect !== nextHadRect ||
      (nextRect !== null &&
        (Math.abs(nextRect.x - prevX) >= 1 ||
          Math.abs(nextRect.y - prevY) >= 1 ||
          Math.abs(nextRect.width - prevW) >= 1 ||
          Math.abs(nextRect.height - prevH) >= 1));

    if (rectChanged) {
      this.stageDirty = true;
      const shrineOfferCovered =
        typeof this.shrineOfferModal?.isOpen === 'function' &&
        this.shrineOfferModal.isOpen() === true;
      const entranceActive =
        typeof this.battleEntrance?.isActive === 'function' &&
        this.battleEntrance.isActive() === true;
      if (allowImmediateRedraw && inBattleOrOutro && !shrineOfferCovered && !entranceActive) {
        this.redrawStage();
      }
    }
  }

  private buildSynergyHudLayoutSignature(
    vm: UiViewModel,
    battleHudAlpha: number,
  ): string {
    const inBattle = vm.phase === 'battle' && vm.battle !== null ? 1 : 0;
    const rawEntrancePhase =
      this.battleEntrance?.isActive?.() === true
        ? (this.battleEntrance.getSnapshot?.()?.phase ?? 'idle')
        : 'idle';
    // Collapse 'arrive' and 'idle' into the same settled 'idle' stage: HUD layout is already
    // positioned on 'arrive', so completing the entrance into 'idle' needs zero extra reflow.
    const entranceStage =
      rawEntrancePhase === 'idle' || rawEntrancePhase === 'arrive' ? 'idle' : rawEntrancePhase;
    const hudVisible = battleHudAlpha > 0.01 ? 1 : 0;
    const modalSuppressed =
      this.baseCampOpen ||
      this.codexModal?.isOpen() === true ||
      this.chronicleModal?.isOpen() === true ||
      this.settlementOverlay?.isOpen() === true;
    const eliteOpen = !modalSuppressed && (vm.eliteTrialOffer ?? null) !== null ? 1 : 0;
    const synergyMode = this.runState?.relicSynergyMode === true ? 1 : 0;
    const rawCanvas = this.game?.canvas as
      | { readonly width?: unknown; readonly height?: unknown }
      | null
      | undefined;
    const canvasW =
      typeof rawCanvas?.width === 'number' && Number.isFinite(rawCanvas.width)
        ? Math.round(rawCanvas.width)
        : 0;
    const canvasH =
      typeof rawCanvas?.height === 'number' && Number.isFinite(rawCanvas.height)
        ? Math.round(rawCanvas.height)
        : 0;
    const viewportSig = `${VIEWPORT.width}x${VIEWPORT.height}:${canvasW}x${canvasH}:${this.viewportResizeSeq ?? 0}`;

    let panelDomSig = '';
    const cachedPanel = this.cachedRelicPanelEl;
    if (cachedPanel != null) {
      const panelHidden = (cachedPanel as { readonly hidden?: boolean }).hidden === true ? 1 : 0;
      const panelEmpty =
        cachedPanel.classList?.contains?.('nc-relic-panel--empty') === true ? 1 : 0;
      const panelHasSynergies =
        cachedPanel.classList?.contains?.('nc-relic-panel--has-synergies') === true ? 1 : 0;
      const stripEl = this.resolveCachedSynergyStripEl(cachedPanel);
      const stripOverflow =
        stripEl?.classList?.contains?.('nc-synergy-strip--overflow') === true ? 1 : 0;
      const stripDense =
        stripEl?.classList?.contains?.('nc-synergy-strip--dense') === true ? 1 : 0;
      panelDomSig = `${panelHidden}${panelEmpty}${panelHasSynergies}${stripOverflow}${stripDense}`;
    }

    const relics = Array.isArray(vm.relics) ? vm.relics : null;
    const relicCount = relics !== null ? relics.length : 0;
    let activeDownsideCount = 0;
    let relicSig = '';
    if (relics !== null && relicCount > 0) {
      for (let i = 0; i < relicCount; i += 1) {
        const relic = relics[i];
        if (relic == null) {
          continue;
        }
        const safeId = typeof relic.id === 'string' ? relic.id : '';
        const safeName = typeof relic.name === 'string' ? relic.name : '';
        const safeCategory = typeof relic.category === 'string' ? relic.category : '';
        const isActive = relic.active === true;
        const safeCharges =
          relic.charges === null || relic.charges === undefined
            ? null
            : Number.isFinite(relic.charges)
              ? Math.floor(relic.charges)
              : 0;
        const trimmedDownside =
          typeof relic.downside === 'string' ? relic.downside.trim() : '';
        const hasDownside =
          isActive &&
          (safeCharges === null || safeCharges > 0) &&
          trimmedDownside.length > 0 &&
          !NO_RELIC_DOWNSIDE_MARKERS.has(trimmedDownside.toLowerCase());
        if (hasDownside) {
          activeDownsideCount += 1;
        }
        let tagSig = '';
        if (Array.isArray(relic.synergyTags) && relic.synergyTags.length > 0) {
          for (let j = 0; j < relic.synergyTags.length; j += 1) {
            const tagEntry = relic.synergyTags[j];
            if (tagEntry != null) {
              tagSig += `${tagEntry.tag}:${tagEntry.label},`;
            }
          }
        }
        relicSig += `${safeId}\u001f${safeName}\u001f${safeCategory}\u001f${isActive ? 1 : 0}\u001f${safeCharges ?? 'p'}\u001f${hasDownside ? 1 : 0}\u001f${trimmedDownside}\u001f${tagSig}\u001e`;
      }
    }

    const synergies = vm.relicSynergies;
    let synergySig = '';
    if (Array.isArray(synergies) && synergies.length > 0) {
      for (let i = 0; i < synergies.length; i += 1) {
        const entry = synergies[i];
        if (entry != null) {
          const safeLabel = typeof entry.label === 'string' ? entry.label : '';
          const safePill = typeof entry.pillLabel === 'string' ? entry.pillLabel : '';
          synergySig += `${entry.tag}\u001f${entry.count}\u001f${entry.tier}\u001f${safeLabel}\u001f${safePill}\u001e`;
        }
      }
    }
    return `${this.isPreview ? 1 : 0}|${vm.phase}|${inBattle}|${entranceStage}|${hudVisible}|${modalSuppressed ? 1 : 0}|${eliteOpen}|${synergyMode}|${viewportSig}|${panelDomSig}|${relicCount}:${activeDownsideCount}|${relicSig}|${synergySig}`;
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
      if (this.isLiveRafLoopRunning()) {
        this.synergyOverflowWatchFrames = 3;
      }
      if (
        vm.phase !== 'battle' &&
        ((Array.isArray(vm.relics) && vm.relics.length > 0) ||
          this.hasCachedBattleSynergyHudRect)
      ) {
        this.pendingExploreSynergyHudMeasure = true;
      }
      return true;
    }
    return false;
  }

  private resolveCachedSynergyStripEl(panelEl: Element | null | undefined): Element | null {
    if (panelEl == null) {
      this.cachedSynergyStripPanel = null;
      this.cachedSynergyStripEl = null;
      return null;
    }
    if (this.cachedSynergyStripPanel !== panelEl) {
      this.cachedSynergyStripPanel = panelEl;
      this.cachedSynergyStripEl = null;
    }
    const cached = this.cachedSynergyStripEl;
    if (cached != null && cached.isConnected !== false) {
      return cached;
    }
    const queried =
      typeof panelEl.querySelector === 'function'
        ? panelEl.querySelector('.nc-synergy-strip')
        : null;
    this.cachedSynergyStripEl = queried;
    return queried;
  }

  private snapshotSynergyDomClassState(panelEl: Element): void {
    this.cachedRelicPanelHidden =
      (panelEl as { readonly hidden?: boolean }).hidden === true;
    this.cachedRelicPanelEmpty =
      panelEl.classList?.contains?.('nc-relic-panel--empty') === true;
    this.cachedRelicPanelHasSynergies =
      panelEl.classList?.contains?.('nc-relic-panel--has-synergies') === true;
    const stripEl = this.resolveCachedSynergyStripEl(panelEl);
    this.cachedSynergyStripOverflow =
      stripEl?.classList?.contains?.('nc-synergy-strip--overflow') === true;
    this.cachedSynergyStripDense =
      stripEl?.classList?.contains?.('nc-synergy-strip--dense') === true;
  }

  private hasSynergyDomClassDrifted(): boolean {
    if (
      this.cachedSynergyDomContainer != null &&
      this.cachedSynergyDomContainer !== this.uiContainer
    ) {
      return true;
    }
    const panelEl = this.cachedRelicPanelEl;
    if (panelEl == null) {
      return false;
    }
    if (panelEl.isConnected === false) {
      return true;
    }
    const panelHidden = (panelEl as { readonly hidden?: boolean }).hidden === true;
    const panelEmpty = panelEl.classList?.contains?.('nc-relic-panel--empty') === true;
    const panelHasSynergies =
      panelEl.classList?.contains?.('nc-relic-panel--has-synergies') === true;
    if (
      panelHidden !== this.cachedRelicPanelHidden ||
      panelEmpty !== this.cachedRelicPanelEmpty ||
      panelHasSynergies !== this.cachedRelicPanelHasSynergies
    ) {
      return true;
    }
    const stripEl = this.resolveCachedSynergyStripEl(panelEl);
    const overflow =
      stripEl?.classList?.contains?.('nc-synergy-strip--overflow') === true;
    const dense = stripEl?.classList?.contains?.('nc-synergy-strip--dense') === true;
    return (
      overflow !== this.cachedSynergyStripOverflow ||
      dense !== this.cachedSynergyStripDense
    );
  }

  private getCachedBattleRelicSynergyHudBounds(): StageHudRect | null {
    if (!this.battleSynergyHudBoundsDirty && this.hasSynergyDomClassDrifted()) {
      this.battleSynergyHudBoundsDirty = true;
    }
    if (this.battleSynergyHudBoundsDirty) {
      if (this.pendingBattleEntranceHudReveal === true && this.isLiveRafLoopRunning()) {
        return this.hasCachedBattleSynergyHudRect && this.scratchSynergyHudRect != null
          ? this.scratchSynergyHudRect
          : null;
      }
      if (
        (this.hasResolvedBattleSynergyHudBounds || this.isLiveRafLoopRunning()) &&
        this.scheduleBattleRelicSynergyHudBoundsRefresh()
      ) {
        return this.hasCachedBattleSynergyHudRect && this.scratchSynergyHudRect != null
          ? this.scratchSynergyHudRect
          : null;
      }
      return this.resolveBattleRelicSynergyHudBounds();
    }
    return this.hasCachedBattleSynergyHudRect && this.scratchSynergyHudRect != null
      ? this.scratchSynergyHudRect
      : null;
  }

  private resolveCachedSynergyDomEl(kind: 'hud' | 'panel'): Element | null {
    const container = this.uiContainer;
    if (container == null || typeof container.querySelector !== 'function') {
      this.cachedSynergyDomContainer = null;
      this.cachedSynergyHudEl = null;
      this.cachedRelicPanelEl = null;
      this.cachedSynergyStripPanel = null;
      this.cachedSynergyStripEl = null;
      return null;
    }
    if (this.cachedSynergyDomContainer !== container) {
      this.cachedSynergyDomContainer = container;
      this.cachedSynergyHudEl = null;
      this.cachedRelicPanelEl = null;
      this.cachedSynergyStripPanel = null;
      this.cachedSynergyStripEl = null;
    }
    const cached = kind === 'hud' ? this.cachedSynergyHudEl : this.cachedRelicPanelEl;
    if (
      cached != null &&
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
    if (typeof this.battleSynergyHudBoundsRafId === 'number') {
      this.cancelBattleRelicSynergyHudBoundsRefresh();
    }
    this.battleSynergyHudBoundsDirty = false;
    if (typeof this.uiContainer?.querySelector !== 'function') {
      this.hasCachedBattleSynergyHudRect = false;
      return null;
    }
    this.hasResolvedBattleSynergyHudBounds = true;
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
            if (this.scratchSynergyHudRect != null) {
              this.scratchSynergyHudRect.x = x;
              this.scratchSynergyHudRect.y = y;
              this.scratchSynergyHudRect.width = width;
              this.scratchSynergyHudRect.height = height;
              this.hasCachedBattleSynergyHudRect = true;
              return this.scratchSynergyHudRect;
            }
            this.hasCachedBattleSynergyHudRect = false;
            return { x, y, width, height };
          }
        }
      }
    }

    const panelEl = this.resolveCachedSynergyDomEl('panel');
    if (
      panelEl === null ||
      (panelEl as { readonly hidden?: boolean }).hidden === true ||
      panelEl.classList?.contains?.('nc-relic-panel--empty') === true
    ) {
      if (panelEl !== null) {
        this.snapshotSynergyDomClassState(panelEl);
      }
      this.hasCachedBattleSynergyHudRect = false;
      return null;
    }
    this.snapshotSynergyDomClassState(panelEl);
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
    if (this.scratchSynergyHudRect != null) {
      this.scratchSynergyHudRect.x = x;
      this.scratchSynergyHudRect.y = y;
      this.scratchSynergyHudRect.width = width;
      this.scratchSynergyHudRect.height = height;
      this.hasCachedBattleSynergyHudRect = true;
      return this.scratchSynergyHudRect;
    }
    this.hasCachedBattleSynergyHudRect = false;
    return { x, y, width, height };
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
    try {
      this.setCtxFont(ctx, FONT_MONO_12_BOLD);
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
      drawHaloTextInPlace(
        ctx,
        label,
        pillX + pillW * 0.5 + 1,
        pillY + pillH * 0.5 + 0.5,
        PALETTE.jadeBright,
        2.2,
      );
    } finally {
      ctx.restore();
    }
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

    const safeLabel = typeof intent.label === 'string' ? intent.label.trim() : '';
    const safeSkillName = typeof intent.skillName === 'string' ? intent.skillName.trim() : '';
    const safeShortLabel =
      typeof intent.shortLabel === 'string' && intent.shortLabel.trim().length > 0
        ? intent.shortLabel.trim()
        : undefined;

    const resolveSupportCore = (fallbackVerb: string): string => {
      const hasRichLabel =
        safeLabel.length > 0 &&
        (safeLabel.includes('（') ||
          safeLabel.includes('(') ||
          safeLabel.includes('先手') ||
          (safeSkillName.length > 0 && safeLabel.includes(safeSkillName)));
      if (hasRichLabel) {
        return safeLabel;
      }
      return safeSkillName.length > 0
        ? `${fallbackVerb} · ${safeSkillName} · 无直伤`
        : safeLabel || fallbackVerb;
    };

    let fill: string;
    let border: string;
    let textColor: string;
    let plateText: string;
    let miniText: string;
    switch (kind) {
      case 'charge':
        fill = withAlpha(PALETTE.dangerCoral, 0.22);
        border = PALETTE.dangerCoral;
        textColor = PALETTE.amberBright;
        plateText = `▲ ${safeLabel || '蓄力中 · 即将施放绝技'}`;
        miniText = safeShortLabel ?? '▲ 蓄力中';
        break;
      case 'heal': {
        const core = resolveSupportCore('回复');
        fill = withAlpha(PALETTE.jadeBright, 0.14);
        border = PALETTE.jadeBright;
        textColor = PALETTE.jadeBright;
        plateText = `+ ${core}`;
        miniText = safeShortLabel ?? `+ 回复`;
        break;
      }
      case 'shield': {
        const core = resolveSupportCore('叠盾');
        fill = withAlpha(PALETTE.allyTeal, 0.14);
        border = PALETTE.allyTeal;
        textColor = PALETTE.jadeBright;
        plateText = `■ ${core}`;
        miniText = safeShortLabel ?? `■ 叠盾`;
        break;
      }
      case 'debuff': {
        const core = resolveSupportCore('削弱');
        fill = withAlpha(PALETTE.weaknessViolet, 0.16);
        border = PALETTE.weaknessViolet;
        textColor = PALETTE.weaknessViolet;
        plateText = `◆ ${core}`;
        miniText = safeShortLabel ?? `◆ 削弱`;
        break;
      }
      case 'snipe':
        fill = isEnraged ? withAlpha(PALETTE.dangerCoral, 0.22) : withAlpha(PALETTE.foeOchre, 0.2);
        border = isEnraged ? PALETTE.dangerCoral : PALETTE.foeOchre;
        textColor = PALETTE.amberBright;
        plateText = `▲ ${safeLabel || `袭后排 · 预计 ${estDmg} 伤`}`;
        miniText = safeShortLabel ?? `▲ 袭后 ${estDmg}伤`;
        break;
      case 'sweep': {
        const sweepLabel = typeof intent.label === 'string' ? intent.label.trim() : '';
        fill = withAlpha(PALETTE.dangerCoral, 0.18);
        border = PALETTE.dangerCoral;
        textColor = PALETTE.amberBright;
        plateText = `▲ ${sweepLabel || `群攻 · 预计 ${estDmg} 伤 (后排60%)`}`;
        miniText = safeShortLabel ?? `▲ 群攻 ${estDmg}伤`;
        break;
      }
      case 'attack':
      default:
        fill = isEnraged ? withAlpha(PALETTE.dangerCoral, 0.16) : withAlpha(PALETTE.inkDeep, 0.72);
        border = isEnraged ? PALETTE.dangerCoral : PALETTE.borderStrong;
        textColor = isEnraged ? PALETTE.amberBright : PALETTE.textSecondary;
        plateText = `▶ ${safeLabel || `前锋 · 预计 ${estDmg} 伤`}`;
        miniText = safeShortLabel ?? `▶ 前锋 ${estDmg}伤`;
        break;
    }

    const { compactPlateText, ultraCompactPlateText, tacticalPlateText } =
      buildCompactIntentPlateTiers(plateText, kind);
    const visual: IntentVisual = Object.freeze({
      fill,
      border,
      textColor,
      plateText,
      compactPlateText,
      ultraCompactPlateText,
      tacticalPlateText,
      miniText: miniText.trim(),
    });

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
    if (entry == null || typeof entry !== 'object') {
      return;
    }
    const { unit, pos, size, isFront } = entry;
    if (
      !isBattleUnitObject(unit) ||
      pos == null ||
      typeof pos !== 'object' ||
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(size) ||
      size <= 0
    ) {
      return;
    }
    const plinthY = pos.y + size * 0.37;
    const isLiving = Number.isFinite(unit.hp) && unit.hp > 0;
    const isFainted = !isLiving;

    if (unit.side === 'ally') {
      drawOctagonalPlinth(ctx, pos.x, plinthY, size * 0.56, size * 0.19, isFront, isFainted);
    } else {
      drawDiamondPlinth(
        ctx,
        pos.x,
        plinthY,
        size * 0.62,
        size * 0.21,
        isFront,
        unit.isBoss,
        isFainted,
      );
    }

    const tf = this.vfx.getUnitTransformInto(unit.instanceId, SCRATCH_UNIT_VFX_TRANSFORM);
    const isBoundDissolved =
      this.boundOutroUnitIds.has(unit.instanceId) && this.boundOutroConvergeRemainingSec <= 0;
    // Keep freshly bound targets visible during Phase 1 converge, then dissolved through the rest of pact-success outro (zero ghost pop-back)
    if (isBoundDissolved && !tf.isFainting && tf.alpha >= 0.99) {
      return;
    }
    const useFaintedPose = !tf.isFainting && isFainted;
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
    if (!Number.isFinite(renderAlpha) || renderAlpha <= 0.01) {
      return;
    }
    const safeRenderAlpha = clamp(renderAlpha, 0, 1);
    const animTimeSec = this.getAnimTimeSec();
    const drawStatusAuras =
      isLiving &&
      entrance === null &&
      safeRenderAlpha > 0.05 &&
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
      SCRATCH_STATUS_AURA_UNDERLAY.hp = unit.hp;
      SCRATCH_STATUS_AURA_UNDERLAY.maxHp = unit.maxHp;
      SCRATCH_STATUS_AURA_UNDERLAY.weakness = unit.weakness;
      SCRATCH_STATUS_AURA_UNDERLAY.statuses = unit.statuses;
      SCRATCH_STATUS_AURA_UNDERLAY.clanTelemetry = unit.clanTelemetry;
      SCRATCH_STATUS_AURA_UNDERLAY.animTimeSec = animTimeSec;
      SCRATCH_STATUS_AURA_UNDERLAY.reducedMotion = this.reducedMotion;
      SCRATCH_STATUS_AURA_UNDERLAY.reducedStimulus = this.reducedStimulus;
      const underlayBaseAlpha = getFiniteGlobalAlpha(ctx);
      ctx.save();
      try {
        ctx.globalAlpha = underlayBaseAlpha * safeRenderAlpha;
        drawUnitStatusAuras(ctx, SCRATCH_STATUS_AURA_UNDERLAY);
      } finally {
        SCRATCH_STATUS_AURA_UNDERLAY.statuses = undefined;
        SCRATCH_STATUS_AURA_UNDERLAY.clanTelemetry = undefined;
        ctx.globalAlpha = underlayBaseAlpha;
        ctx.restore();
      }
    }

    const bodyBaseAlpha = getFiniteGlobalAlpha(ctx);
    ctx.save();
    try {
      ctx.globalAlpha = bodyBaseAlpha * safeRenderAlpha;
      ctx.translate(pos.x + renderOffsetX, pos.y + renderOffsetY);
      ctx.scale(renderScaleX, renderScaleY);

      // Tight 2-layer concentric faction rim backlight behind living dark-ink silhouettes
      if (isLiving) {
        const isAlly = unit.side === 'ally';
        traceEllipseSafe(ctx, 0, -size * 0.02, size * 0.42, size * 0.40);
        ctx.fillStyle = isAlly
          ? isFront
            ? FACTION_RIM_ALLY_OUTER_FRONT
            : FACTION_RIM_ALLY_OUTER_BACK
          : isFront
            ? FACTION_RIM_FOE_OUTER_FRONT
            : FACTION_RIM_FOE_OUTER_BACK;
        ctx.fill();

        traceEllipseSafe(ctx, 0, -size * 0.03, size * 0.27, size * 0.25);
        ctx.fillStyle = isAlly
          ? isFront
            ? FACTION_RIM_ALLY_CORE_FRONT
            : FACTION_RIM_ALLY_CORE_BACK
          : isFront
            ? FACTION_RIM_FOE_CORE_FRONT
            : FACTION_RIM_FOE_CORE_BACK;
        ctx.fill();
      }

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
    } finally {
      ctx.globalAlpha = bodyBaseAlpha;
      ctx.restore();
    }

    if (drawStatusAuras) {
      SCRATCH_STATUS_AURA_OVERLAY.x = pos.x + renderOffsetX;
      SCRATCH_STATUS_AURA_OVERLAY.y = pos.y + renderOffsetY;
      SCRATCH_STATUS_AURA_OVERLAY.plinthX = pos.x + entranceOffsetX;
      SCRATCH_STATUS_AURA_OVERLAY.plinthY = plinthY;
      SCRATCH_STATUS_AURA_OVERLAY.size = size;
      SCRATCH_STATUS_AURA_OVERLAY.isFront = isFront;
      SCRATCH_STATUS_AURA_OVERLAY.shield = unit.shield;
      SCRATCH_STATUS_AURA_OVERLAY.hp = unit.hp;
      SCRATCH_STATUS_AURA_OVERLAY.maxHp = unit.maxHp;
      SCRATCH_STATUS_AURA_OVERLAY.weakness = unit.weakness;
      SCRATCH_STATUS_AURA_OVERLAY.statuses = unit.statuses;
      SCRATCH_STATUS_AURA_OVERLAY.clanTelemetry = unit.clanTelemetry;
      SCRATCH_STATUS_AURA_OVERLAY.animTimeSec = animTimeSec;
      SCRATCH_STATUS_AURA_OVERLAY.reducedMotion = this.reducedMotion;
      SCRATCH_STATUS_AURA_OVERLAY.reducedStimulus = this.reducedStimulus;
      const overlayBaseAlpha = getFiniteGlobalAlpha(ctx);
      ctx.save();
      try {
        ctx.globalAlpha = overlayBaseAlpha * safeRenderAlpha;
        drawUnitStatusAuras(ctx, SCRATCH_STATUS_AURA_OVERLAY);
      } finally {
        SCRATCH_STATUS_AURA_OVERLAY.statuses = undefined;
        SCRATCH_STATUS_AURA_OVERLAY.clanTelemetry = undefined;
        ctx.globalAlpha = overlayBaseAlpha;
        ctx.restore();
      }
    }
  }

  private resolveBackAllyPartySlotIndex(entry: PositionedBattleUnit): number {
    const party = this.currentVm?.party;
    if (!Array.isArray(party)) {
      return -1;
    }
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

    const badgeBaseAlpha = getFiniteGlobalAlpha(ctx);
    ctx.save();
    try {
      ctx.globalAlpha = badgeBaseAlpha * safeAlpha;
      this.setCtxFont(ctx, FONT_MONO_12);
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

      const alignedBadgeX = Math.round(badgeX);
      const alignedBadgeY = Math.round(badgeY);
      traceRoundedRect(ctx, alignedBadgeX, alignedBadgeY, badgeW, badgeH, 3);
      ctx.fillStyle = ALLY_KEY_BADGE_FILL;
      ctx.fill();
      if (isFainted) {
        // R69-B8U R2 ([R145-5][P2]): Under-stroke 2px integer-aligned #8CA4D4 ring before the r22-locked 1px borderStrong rim so 1080p 1.5x bilinear worst-case stays >=3.82:1 across all 13 models while preserving badgeStroke=borderStrong & badgeLineWidth=1
        traceRoundedRect(ctx, alignedBadgeX + 1, alignedBadgeY + 1, badgeW - 2, badgeH - 2, 3);
        ctx.strokeStyle = STAGE_HIGH_CONTRAST_BORDER;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      traceRoundedRect(ctx, alignedBadgeX + 0.5, alignedBadgeY + 0.5, badgeW - 1, badgeH - 1, 3);
      ctx.strokeStyle = isFainted
        ? PALETTE.borderStrong
        : hoveredLiving
          ? PALETTE.amberBright
          : PALETTE.amberPrimary;
      ctx.lineWidth = hoveredLiving ? 1.8 : 1;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawHaloTextInPlace(
        ctx,
        label,
        alignedBadgeX + badgeW * 0.5,
        alignedBadgeY + badgeH * 0.5 + 0.5,
        isFainted ? PALETTE.textMuted : PALETTE.amberBright,
        2,
      );
    } finally {
      ctx.globalAlpha = badgeBaseAlpha;
      ctx.restore();
    }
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
    try {
      this.setCtxFont(ctx, FONT_MONO_12);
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
        traceRoundedRect(ctx, Math.round(cursorX) + 0.5, Math.round(pillY) + 0.5, overflowW - 1, pillH - 1, 3);
        ctx.strokeStyle = STAGE_HIGH_CONTRAST_BORDER;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        drawHaloTextInPlace(
          ctx,
          `+${overflowCount}`,
          cursorX + overflowW * 0.5,
          pillY + pillH * 0.5 + 0.5,
          PALETTE.textPrimary,
          2,
          overflowW - 4,
        );
      }
    } finally {
      ctx.restore();
    }
  }

  private readCtxFontSafe(ctx: CanvasRenderingContext2D): string | null {
    try {
      const value: unknown = ctx.font;
      return typeof value === 'string' && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }

  private setCtxFont(ctx: CanvasRenderingContext2D, font: string): boolean {
    const fontMap = this.canonicalFontByRaw;
    if (!(fontMap instanceof Map)) {
      try {
        ctx.font = font;
        return true;
      } catch {
        return this.readCtxFontSafe(ctx) === font;
      }
    }
    if (this.canonicalFontCtx !== ctx) {
      fontMap.clear();
      this.canonicalFontCtx = ctx;
    }
    const currentFont = this.readCtxFontSafe(ctx);
    const cachedCanonical = fontMap.get(font);
    if (currentFont !== null) {
      if (cachedCanonical !== undefined && currentFont === cachedCanonical) {
        return true;
      }
      if (currentFont === font) {
        if (fontMap.size >= 32) {
          fontMap.clear();
        }
        fontMap.set(font, font);
        return true;
      }
    }
    try {
      ctx.font = font;
    } catch {
      return false;
    }
    if (cachedCanonical === undefined) {
      const realized = this.readCtxFontSafe(ctx);
      if (realized !== null) {
        if (fontMap.size >= 32) {
          fontMap.clear();
        }
        fontMap.set(font, realized);
      }
    }
    return true;
  }

  private releaseCachedTextMetricsForCtx(ctx: CanvasRenderingContext2D): void {
    if (this.backFoeMiniLayoutCtx === ctx) {
      if (this.backFoeMiniLayoutCache instanceof Map) {
        this.backFoeMiniLayoutCache.clear();
      }
      this.backFoeMiniLayoutCtx = null;
    }
    if (this.mono12WidthCtx === ctx) {
      if (this.mono12WidthCache instanceof Map) {
        this.mono12WidthCache.clear();
      }
      this.mono12WidthCtx = null;
    }
    if (this.stageTextWidthCtx === ctx) {
      if (this.stageTextWidthCache instanceof Map) {
        this.stageTextWidthCache.clear();
      }
      this.stageTextWidthCount = 0;
      this.stageTextWidthCtx = null;
    }
    if (this.canonicalFontCtx === ctx) {
      if (this.canonicalFontByRaw instanceof Map) {
        this.canonicalFontByRaw.clear();
      }
      this.canonicalFontCtx = null;
    }
    releaseIntentPlateContextCache(ctx);
  }

  private releaseGpuWarmupCanvas(): void {
    this.gpuWarmupBlitCompleted = false;
    const canvas = this.gpuWarmupCanvas;
    this.gpuWarmupCanvas = null;
    this.gpuWarmupReleaseFrames = 0;
    if (canvas == null) {
      return;
    }
    let warmCtx: CanvasRenderingContext2D | null | undefined = null;
    try {
      if (typeof canvas.getContext === 'function') {
        warmCtx = canvas.getContext('2d') ?? null;
      }
    } catch {
      warmCtx = null;
    }
    if (warmCtx != null) {
      const ctxToRelease = warmCtx;
      const safeRun = (fn: () => void): void => {
        try {
          fn();
        } catch {
          // Best-effort warmup context cache release; never block remaining disposers or canvas zeroing.
        }
      };
      safeRun(() => this.releaseCachedTextMetricsForCtx(ctxToRelease));
      safeRun(() => releaseCreatureContextCache(ctxToRelease));
      safeRun(() => releaseTileContextCaches(ctxToRelease));
      safeRun(() => disposeBattleEntranceCaches(ctxToRelease));
      safeRun(() => disposeBattleStageAtmosphereCaches(ctxToRelease));
      safeRun(() => releaseBossStageContextCaches(ctxToRelease));
      safeRun(() => releaseVfxContextCaches(ctxToRelease));
    }
    zeroCanvasSafe(canvas);
  }

  private releaseSettlementBackdropCanvas(): void {
    const canvas = this.settlementBackdropCanvas;
    this.settlementBackdropCanvas = null;
    this.settlementBackdropKey = '';
    if (canvas != null) {
      zeroCanvasSafe(canvas);
    }
  }

  private clearTransientFloorAndBattleRefs(): void {
    lastResolvedBattleRef = null;
    lastResolvedBattleUnits = null;
    lastResolvedBattleSnap = null;
    lastBackRowSnipeSkillsRef = null;
    lastBackRowSnipeKeysResult = EMPTY_STRING_ARRAY;
    lastBackRowSnipeSnap = null;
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
    this.suppressNextEliteTrialLeaveClick = false;
    this.suppressNextRewardSkipClick = false;
    this.declinedEliteTrialKeys?.clear?.();
    this.suppressedEliteTrialWalkWhisper = null;
    this.exploreEmptyInteractWhisper = null;
  }

  private static measurePrimaryPlateWidth(
    host: ExploreScene,
    ctx: CanvasRenderingContext2D,
    text: string,
  ): number {
    return host.measureMono12CeilWidth(ctx, text);
  }

  private measureMono12CeilWidth(ctx: CanvasRenderingContext2D, text: string): number {
    return this.measureFontCeilWidth(ctx, FONT_MONO_12, text);
  }

  private measureFontCeilWidth(
    ctx: CanvasRenderingContext2D,
    font: string,
    text: string,
  ): number {
    if (text.length === 0) {
      return 0;
    }
    const fallbackWidth = Math.ceil(text.length * 10);
    if (ctx == null || typeof ctx !== 'object' || typeof ctx.measureText !== 'function') {
      return fallbackWidth;
    }
    const widthCache = this.stageTextWidthCache;
    let byText: Map<string, number> | undefined;
    if (widthCache != null) {
      if (this.stageTextWidthCtx !== ctx) {
        widthCache.clear();
        this.stageTextWidthCount = 0;
        this.stageTextWidthCtx = ctx;
      }
      byText = widthCache.get(font);
      if (byText !== undefined) {
        const cached = byText.get(text);
        if (cached !== undefined) {
          return cached;
        }
      }
    }
    const prevFont = this.readCtxFontSafe(ctx);
    const fontReady = this.setCtxFont(ctx, font);
    let measured = Number.NaN;
    try {
      if (fontReady) {
        const metrics = ctx.measureText(text) as { readonly width?: unknown } | null | undefined;
        if (
          metrics !== null &&
          metrics !== undefined &&
          typeof metrics.width === 'number' &&
          Number.isFinite(metrics.width) &&
          metrics.width > 0
        ) {
          measured = metrics.width;
        }
      }
    } catch {
      // Degrade cleanly on restricted/mock Canvas2D contexts.
    } finally {
      if (fontReady && prevFont !== null && prevFont !== font) {
        this.setCtxFont(ctx, prevFont);
      }
    }
    if (!fontReady || !Number.isFinite(measured) || measured <= 0) {
      return fallbackWidth;
    }
    const width = Math.ceil(measured);
    if (widthCache != null) {
      const currentCount =
        typeof this.stageTextWidthCount === 'number' && Number.isFinite(this.stageTextWidthCount)
          ? this.stageTextWidthCount
          : 0;
      if (currentCount >= MAX_STAGE_TEXT_WIDTH_CACHE) {
        widthCache.clear();
        this.stageTextWidthCount = 0;
        byText = undefined;
      }
      if (byText === undefined) {
        byText = new Map<string, number>();
        widthCache.set(font, byText);
      }
      byText.set(text, width);
      this.stageTextWidthCount =
        (typeof this.stageTextWidthCount === 'number' && Number.isFinite(this.stageTextWidthCount)
          ? this.stageTextWidthCount
          : 0) + 1;
    }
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
      this.setCtxFont(ctx, FONT_MONO_12);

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
      traceRoundedRect(ctx, Math.round(pillX) + 0.5, Math.round(pillY) + 0.5, pillW - 1, pillH - 1, 3);
      ctx.strokeStyle = STAGE_HIGH_CONTRAST_BORDER;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawHaloTextInPlace(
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
    const hasOwnElemColor =
      typeof foe.element === 'string' &&
      Object.prototype.hasOwnProperty.call(ELEMENT_COLORS, foe.element);
    const elemColor = hasOwnElemColor ? ELEMENT_COLORS[foe.element] : PALETTE.textPrimary;
    const hasOwnElemLabel =
      typeof foe.element === 'string' &&
      Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, foe.element);
    const elemLabel = hasOwnElemLabel ? ELEMENT_LABELS[foe.element] : '';
    const elemSlotOffset = hasOwnElemLabel ? 33 : 19;
    const elemSlotPad = hasOwnElemLabel ? 39 : 25;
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
      const intentMiniText =
        intentVisual !== null && typeof intentVisual.miniText === 'string'
          ? intentVisual.miniText
          : '';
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
        // R69-B8X R2 (16781 R139 Top #4 + [R149-P1-2/P2-1]): Compact overflowing back-foe mini-intent text in strict O(N)
        // (1) condense 2-char status tokens first, (2) shorten trailing `· 先手` -> `·先` via O(N) reverse scan (0 regex backtracking, preserves actsFirst cue)
        let intentDisplayText = intentMiniText;
        let intentW = hasIntent ? this.measureMono12CeilWidth(ctx, intentDisplayText) : 0;
        const maxNaturalIntentW = 178 - elemSlotPad;
        if (hasIntent && intentW > maxNaturalIntentW) {
          let compacted = intentDisplayText
            .replace(/([+-]\d+)封能/g, '$1封')
            .replace(/([+-]\d+)易伤/g, '$1易')
            .replace(/([+-]\d+)侵蚀/g, '$1蚀')
            .replace(/([+-]\d+)虚弱/g, '$1弱')
            .replace(/([+-]\d+)灼烧/g, '$1灼')
            .replace(/([+-]\d+)减速/g, '$1缓')
            .replace(/([+-]\d+)护盾/g, '$1盾')
            .replace(/([+-]\d+)回响/g, '$1响');
          let compactedW =
            compacted !== intentDisplayText
              ? this.measureMono12CeilWidth(ctx, compacted)
              : intentW;
          if (compactedW > maxNaturalIntentW && compacted.endsWith('先手')) {
            let tailIdx = compacted.length - 2;
            while (tailIdx > 0 && compacted.charCodeAt(tailIdx - 1) <= 32) {
              tailIdx -= 1;
            }
            if (tailIdx > 0) {
              const sepCode = compacted.charCodeAt(tailIdx - 1);
              if (sepCode === 0x00b7 || sepCode === 0x30fb) {
                tailIdx -= 1;
                while (tailIdx > 0 && compacted.charCodeAt(tailIdx - 1) <= 32) {
                  tailIdx -= 1;
                }
                if (tailIdx > 0) {
                  compacted = `${compacted.slice(0, tailIdx)}·先`;
                  compactedW = this.measureMono12CeilWidth(ctx, compacted);
                }
              }
            }
          }
          if (compactedW > maxNaturalIntentW) {
            const tightSpaces = compacted
              .replace(/^▲ /, '▲')
              .replace(/伤 \+/g, '伤+');
            if (tightSpaces !== compacted) {
              compacted = tightSpaces;
              compactedW = this.measureMono12CeilWidth(ctx, compacted);
            }
          }
          intentDisplayText = compacted;
          intentW = compactedW;
        }
        const isStatusOnlyRow = !hasIntent && rawTokens.length > 0;
        const emblemInOwnRow =
          !hasIntent && rawTokens.length === 0 && hasOwnElemLabel && headerW > 150;
        const statusRowElemPad = hasOwnElemLabel ? 34 : 25;
        const rowTokenGap = isStatusOnlyRow && hasOwnElemLabel ? 4 : tokenGap;
        let effectiveRawTotalW = rawTotalW;
        if (rowTokenGap !== tokenGap && rawTokens.length > 1) {
          effectiveRawTotalW -= (tokenGap - rowTokenGap) * (rawTokens.length - 1);
        }
        const headerRowPad = hasIntent || rawTokens.length > 0 || emblemInOwnRow ? 14 : elemSlotPad;
        const pillW = clamp(
          Math.max(
            headerW + headerRowPad,
            hasIntent ? intentW + elemSlotPad : 0,
            effectiveRawTotalW + (isStatusOnlyRow ? statusRowElemPad : 18),
          ),
          148,
          178,
        );
        const plusBadgeW = this.measureMono12CeilWidth(ctx, '+2');
        const displayTokens = fitBackFoeMiniTokens(
          rawTokens,
          rawWidths,
          pillW - (isStatusOnlyRow ? statusRowElemPad : 16),
          rowTokenGap,
          plusBadgeW,
        );
        let tokenWidths: readonly number[];
        let tokensTotalW = 0;
        if (displayTokens === rawTokens) {
          tokenWidths = rawWidths;
          tokensTotalW = effectiveRawTotalW;
        } else {
          const fittedWidths: number[] = [];
          for (let i = 0; i < displayTokens.length; i += 1) {
            const tok = displayTokens[i];
            const w = tok ? this.measureMono12CeilWidth(ctx, tok.text) : 0;
            fittedWidths.push(w);
            tokensTotalW += w;
          }
          if (displayTokens.length > 1) {
            tokensTotalW += rowTokenGap * (displayTokens.length - 1);
          }
          tokenWidths = fittedWidths;
        }
        const hasStatuses = displayTokens.length > 0;
        const pillH = (hasIntent || emblemInOwnRow ? 42 : 24) + (hasStatuses ? 18 : 0);
        layout = {
          headerText,
          intentText: intentDisplayText,
          pillW,
          pillH,
          emblemInOwnRow,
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

    const { headerText, pillW, pillH, emblemInOwnRow, displayTokens, tokenWidths, tokensTotalW } =
      layout;
    const hasStatuses = displayTokens.length > 0;

    traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
    ctx.fillStyle = 'rgba(14, 20, 34, 0.94)';
    ctx.fill();
    // Pixel-align border (+0.5px inset) with opaque foeOchre (#DF8466, >=5.77:1 CVD on #090C17)
    // so 1.1px integer-edge anti-aliasing does not smear the unselected frame into #633F3A (2.19:1).
    const sx0 = Math.round(pillX);
    const sy0 = Math.round(pillY);
    const sw = Math.max(0, Math.round(pillX + pillW) - sx0 - 1);
    const sh = Math.max(0, Math.round(pillY + pillH) - sy0 - 1);
    if (sw > 0 && sh > 0) {
      traceRoundedRect(ctx, sx0 + 0.5, sy0 + 0.5, sw, sh, 3);
      ctx.strokeStyle = isSelectedTarget ? PALETTE.amberBright : PALETTE.foeOchre;
      ctx.lineWidth = isSelectedTarget ? 1.75 : 1.25;
      ctx.stroke();
    }

    // Left accent stripe matching primary foe plate
    ctx.fillStyle = isSelectedTarget ? PALETTE.amberPrimary : PALETTE.foeOchre;
    ctx.fillRect(pillX + 1, pillY + 1, 3, pillH - 2);

    // 12px WuXing element emblem + explicit text WuXing tag (`金`/`木`/`水`/`火`/`土`): docks in Row-2 left slot (intent row, status row, or dedicated Row-2 strip when headerW > 150) so Row-1 keeps full 164px (R61 <=1.08x) & >=5px inset; falls back to Row-1 only on compact single-row plates (headerW <= 150)
    const hasIntentRow = intentVisual !== null;
    const emblemInStatusRow = !hasIntentRow && hasStatuses;
    const emblemInHeaderRow = !hasIntentRow && !hasStatuses && !emblemInOwnRow;
    const emblemCx = emblemInOwnRow ? Math.round(pillX + pillW * 0.5 - 7) : pillX + 11;
    const emblemCy =
      hasIntentRow || emblemInOwnRow ? pillY + 32 : emblemInStatusRow ? pillY + 31.5 : pillY + 12;
    ctx.beginPath();
    ctx.arc(emblemCx, emblemCy, 5, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.bgAbyss;
    ctx.fill();
    ctx.strokeStyle = elemColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (hasOwnElemColor) {
      drawElementEmblem(ctx, foe.element, emblemCx, emblemCy, 12);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (elemLabel.length > 0) {
      const elemLabelX = emblemInOwnRow
        ? emblemCx + 13
        : emblemInStatusRow
          ? pillX + 23
          : pillX + 24;
      drawHaloText(ctx, elemLabel, elemLabelX, emblemCy, elemColor, 2, 13);
    }

    const headerMaxW = emblemInHeaderRow ? pillW - elemSlotPad : pillW - 14;
    const headerLeftX = emblemInHeaderRow ? pillX + elemSlotOffset : pillX + 8;
    const headerCenterX = headerLeftX + headerMaxW * 0.5;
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
    if (emblemInOwnRow) {
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.96);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(pillX + 8, nextRowY);
      ctx.lineTo(pillX + pillW - 6, nextRowY);
      ctx.stroke();
    } else if (intentVisual !== null) {
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.96);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(pillX + 8, nextRowY);
      ctx.lineTo(pillX + pillW - 6, nextRowY);
      ctx.stroke();

      const intentMaxW = pillW - elemSlotPad;
      drawHaloText(
        ctx,
        layout.intentText,
        pillX + elemSlotOffset + intentMaxW * 0.5,
        nextRowY + 10.5,
        intentVisual.textColor,
        2,
        intentMaxW,
      );
      nextRowY += 19;
    }

    if (hasStatuses) {
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.96);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(pillX + 8, nextRowY);
      ctx.lineTo(pillX + pillW - 6, nextRowY);
      ctx.stroke();

      const rowTokenGap = emblemInStatusRow && hasOwnElemLabel ? 4 : tokenGap;
      const statusLeftBound = emblemInStatusRow
        ? pillX + (hasOwnElemLabel ? 30 : 19)
        : pillX + 10;
      const statusSpanW = emblemInStatusRow
        ? pillW - (hasOwnElemLabel ? 34 : 25)
        : pillW - 2;
      const statusBaseX = emblemInStatusRow
        ? pillX + (hasOwnElemLabel ? 30 : 19)
        : pillX + 2;
      const statusRightPad = emblemInStatusRow && hasOwnElemLabel ? 4 : 6;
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
        const maxRemainingW = pillX + pillW - statusRightPad - cursorX;
        if (i > 0 && w > maxRemainingW) {
          break;
        }
        drawHaloTextInPlace(
          ctx,
          tok.text,
          cursorX,
          nextRowY + 9.5,
          tok.color,
          2,
          Math.max(20, maxRemainingW),
        );
        cursorX += Math.min(w, maxRemainingW) + rowTokenGap;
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
        if (isBattleUnitObject(u) && u.isActive && Number.isFinite(u.hp) && u.hp > 0) {
          built.push({
            instanceId: u.instanceId,
            speciesId: u.speciesId,
            name: u.name,
            side: 'ally',
            clan: u.clan,
            element: u.element,
            isCurrent: true,
            ...(u.isBoss ? { isBoss: true } : {}),
            ...(u.spd !== undefined ? { spd: u.spd } : {}),
          });
        }
      }
      for (let i = 0; i < railFoes.length; i += 1) {
        const u = railFoes[i];
        if (isBattleUnitObject(u) && Number.isFinite(u.hp) && u.hp > 0) {
          built.push({
            instanceId: u.instanceId,
            speciesId: u.speciesId,
            name: u.name,
            side: 'foe',
            clan: u.clan,
            element: u.element,
            isCurrent: false,
            ...(u.isBoss ? { isBoss: true } : {}),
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
    try {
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
      traceRoundedRect(ctx, railX + 0.5, railY + 0.5, railW - 1, railH - 1, 4);
      ctx.strokeStyle = enrageStacks > 0 || isBoss ? PALETTE.dangerCoral : STAGE_HIGH_CONTRAST_BORDER;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Pass 1: Side badges (我 vs 敌) grouped under a single FONT_SANS_12_BOLD state (zero per-slot save/restore)
      const startX = railX + leftPad;
      const sideBadgeW = 16;
      const sideBadgeH = 18;
      const sideBadgeY = Math.round(anchor.y - sideBadgeH * 0.5);
      this.setCtxFont(ctx, FONT_SANS_12_BOLD);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < turnOrder.length; i += 1) {
        const slot = turnOrder[i];
        if (!slot) continue;
        const slotLeft = startX + i * slotStride;
        const isAllySlot = slot.side === 'ally';

        // High-contrast side badge (我 vs 敌) with shape + luminance + color redundancy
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

        ctx.fillStyle = PALETTE.textOnAmber;
        ctx.fillText(isAllySlot ? '我' : '敌', slotLeft + sideBadgeW * 0.5, anchor.y + 0.5);
      }

      // Pass 2: Portrait frames + cached 28x28 sprites (zero font switches, zero per-slot save/restore on cache hit)
      for (let i = 0; i < turnOrder.length; i += 1) {
        const slot = turnOrder[i];
        if (!slot) continue;
        const slotLeft = startX + i * slotStride;
        const sx = slotLeft + 32;
        const sy = anchor.y + (slot.isCurrent ? 2 : 0);
        const half = slot.isCurrent ? 13 : 12;
        const isAllySlot = slot.side === 'ally';

        if (isAllySlot) {
          traceRoundedRect(ctx, sx - half + 0.5, sy - half + 0.5, half * 2 - 1, half * 2 - 1, 3);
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
        ctx.lineWidth = slot.isCurrent || slot.isBossUltimateDeferred ? 2 : 1.5;
        ctx.stroke();

        const railFacing = isAllySlot ? 'right' : 'left';
        let slotIsBoss = slot.isBoss === true;
        if (!slotIsBoss && slot.isBoss !== false) {
          const unitList = isAllySlot ? battle.allies : battle.foes;
          if (Array.isArray(unitList)) {
            for (let uIdx = 0; uIdx < unitList.length; uIdx += 1) {
              const u = unitList[uIdx];
              if (u != null && u.instanceId === slot.instanceId) {
                slotIsBoss = u.isBoss === true;
                break;
              }
            }
          }
        }
        let railBadge: HTMLCanvasElement | undefined;
        const railCache = slotIsBoss ? this.bossRailSpriteCache : this.railSpriteCache;
        const railCacheCap = slotIsBoss ? 16 : 32;
        if (!isWarmup && railCache != null && typeof ctx.drawImage === 'function') {
          const railKey = this.buildRailSpriteCacheKey(
            slot.speciesId,
            slot.clan,
            slot.element,
            railFacing,
          );
          railBadge = railCache.get(railKey);
          if (
            railBadge === undefined &&
            typeof document !== 'undefined' &&
            document !== null &&
            typeof document.createElement === 'function'
          ) {
            const createElement = document.createElement;
            if (!isOffscreenBreakerTripped(this.railSpriteBreaker, createElement)) {
              let badgeCanvas: HTMLCanvasElement | null = null;
              try {
                badgeCanvas = document.createElement('canvas');
              } catch {
                badgeCanvas = null;
              }
              if (badgeCanvas != null && typeof badgeCanvas.getContext === 'function') {
                let badgeBaked = false;
                try {
                  badgeCanvas.width = 28;
                  badgeCanvas.height = 28;
                  const badgeCtx = badgeCanvas.getContext('2d');
                  if (hasCreatureDrawCanvasPrimitives(badgeCtx)) {
                    try {
                      drawCreatureScratch(
                        badgeCtx,
                        slot.speciesId,
                        slot.clan,
                        slot.element,
                        undefined,
                        slotIsBoss,
                        railFacing,
                        0,
                        14,
                        14,
                        22,
                        0,
                      );
                    } finally {
                      releaseCreatureContextCache(badgeCtx);
                    }
                    if (railCache.size >= railCacheCap) {
                      try {
                        for (const oldCanvas of railCache.values()) {
                          if (oldCanvas != null) {
                            zeroCanvasSafe(oldCanvas);
                          }
                        }
                      } catch {
                        // Ignore hostile eviction iteration errors so cache clear always runs
                      } finally {
                        railCache.clear();
                      }
                    }
                    railCache.set(railKey, badgeCanvas);
                    railBadge = badgeCanvas;
                    recordOffscreenBreakerSuccess(this.railSpriteBreaker, createElement);
                    badgeBaked = true;
                  }
                } catch {
                  // Fall back to direct drawCreatureScratch when offscreen badge bake fails
                } finally {
                  if (!badgeBaked) {
                    recordOffscreenBreakerFailure(this.railSpriteBreaker, createElement);
                    zeroCanvasSafe(badgeCanvas);
                  }
                }
              } else {
                if (badgeCanvas != null && typeof badgeCanvas === 'object') {
                  zeroCanvasSafe(badgeCanvas);
                }
                recordOffscreenBreakerFailure(this.railSpriteBreaker, createElement);
              }
            }
          }
        }
        let blittedRailBadge = false;
        if (railBadge !== undefined && typeof ctx.drawImage === 'function') {
          try {
            ctx.drawImage(railBadge, Math.round(sx - 14), Math.round(sy - 14));
            blittedRailBadge = true;
          } catch {
            // Fall back to procedural draw on throwing drawImage mocks
          }
        }
        if (!blittedRailBadge) {
          ctx.save();
          try {
            drawCreatureScratch(
              ctx,
              slot.speciesId,
              slot.clan,
              slot.element,
              undefined,
              slotIsBoss,
              railFacing,
              0,
              sx,
              sy,
              22,
              0,
            );
          } finally {
            ctx.restore();
          }
        }
      }

      // Pass 3: Grouped halo/plain text passes (all geometric strokes complete -> zero lineCap/lineJoin leakage)
      // Right: Crisp state tag (reuses active FONT_SANS_12_BOLD from Pass 1!)
      this.setCtxFont(ctx, FONT_SANS_12_BOLD);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const tagColor =
        enrageStacks > 0 || isBoss
          ? PALETTE.dangerCoral
          : enemyActsFirst || this.lastEncounterInitiatedBy === 'enemy'
            ? PALETTE.foeOchre
            : PALETTE.allyTeal;
      drawHaloTextInPlace(ctx, tagLabel, railX + railW - 12, anchor.y + 0.5, tagColor, 2.2);

      // Left: Turn counter
      this.setCtxFont(ctx, FONT_MONO_12_BOLD);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      drawHaloTextInPlace(ctx, turnLabel, railX + 12, anchor.y + 0.5, PALETTE.amberBright, 2.2);

      // Center: Speed readouts & chevron arrows under a single FONT_MONO_12 state
      this.setCtxFont(ctx, FONT_MONO_12);
      if (showSpd) {
        const spdMaxW = Math.max(22, slotStride - 60);
        for (let i = 0; i < turnOrder.length; i += 1) {
          const slot = turnOrder[i];
          if (!slot || slot.spd === undefined) continue;
          const sx = startX + i * slotStride + 32;
          const isAllySlot = slot.side === 'ally';
          const isSealSlowed = slot.sealSlow !== undefined && slot.sealSlow > 0;
          const isDeferredUlt = slot.isBossUltimateDeferred === true;
          drawHaloTextInPlace(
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
            spdMaxW,
          );
        }
      }
      if (turnOrder.length > 1) {
        ctx.fillStyle = PALETTE.textMuted;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const arrowOffset = slotStride - (showSpd ? 6 : 5);
        for (let i = 0; i < turnOrder.length - 1; i += 1) {
          if (!turnOrder[i]) continue;
          ctx.fillText('›', startX + i * slotStride + arrowOffset, anchor.y + 0.5);
        }
      }
    } finally {
      ctx.restore();
    }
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
    try {
      // Framed nocturnal panel backdrop
      traceRoundedRect(ctx, plateX, plateY, plateW, plateH, 3);
      ctx.fillStyle = 'rgba(18, 25, 43, 0.94)';
      ctx.fill();
      traceRoundedRect(ctx, plateX + 0.5, plateY + 0.5, plateW - 1, plateH - 1, 3);
      ctx.strokeStyle = isEnraged
        ? PALETTE.dangerCoral
        : isSelectedTarget
          ? PALETTE.amberBright
          : foe.isBoss
            ? PALETTE.amberPrimary
            : STAGE_HIGH_CONTRAST_BORDER;
      ctx.lineWidth = isEnraged || isSelectedTarget ? 1.6 : 1.5;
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

        this.setCtxFont(ctx, FONT_SANS_12_BOLD);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = PALETTE.textOnAmber;
        ctx.fillText(rightTag, tagX + tagW * 0.5, row1Y + 0.5);
        nameMaxW -= tagW + 8;
      }

      const displayName = isSelectedTarget ? `◎ ${foe.name}` : foe.name;
      this.setCtxFont(ctx, FONT_SERIF_14_BOLD);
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

      this.setCtxFont(ctx, FONT_MONO_12);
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
          traceRoundedRect(ctx, Math.round(chipX) + 0.5, chipY + 0.5, chipW - 1, chipH - 1, 2);
          ctx.strokeStyle = chip.color;
          ctx.lineWidth = 1.5;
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

      const canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
      if (hpW > 0) {
        ctx.save();
        try {
          if (canClip) {
            ctx.beginPath();
            ctx.rect(barX, barY, hpW, barH);
            ctx.clip();
          }

          ctx.fillStyle = PALETTE.foeOchre;
          ctx.fillRect(barX, barY, hpW, barH);

          // Right-slant dark hatch stripes on enemy HP bar per docs/ART.md §3.2 (R69-B9P [R170-1]: 0.24 -> 0.64 >= 3.11:1 across 13 models on foeOchre)
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.64);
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
        } finally {
          ctx.restore();
        }
      }

      if (safeShield > 0 && shieldW > 0) {
        const shX = barX + hpW;
        ctx.save();
        try {
          if (canClip) {
            ctx.beginPath();
            ctx.rect(shX, barY, shieldW, barH);
            ctx.clip();
          }

          ctx.fillStyle = PALETTE.allyTeal;
          ctx.fillRect(shX, barY, shieldW, barH);

          // 135° diagonal hatch lines for colorblind-safe shield redundancy (R69-B9P [R170-1]: 0.42 -> 0.58 >= 3.23:1 across 13 models on allyTeal)
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.58);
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
        } finally {
          ctx.restore();
        }
      }

      ctx.strokeStyle = STAGE_HIGH_CONTRAST_BORDER;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

      // Row 3: Compact status badges (虚弱 W/5 in weaknessViolet, 敌意 H in foeOchre, 12px)
      const row3Y = plateY + 59;
      this.setCtxFont(ctx, FONT_MONO_12);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      drawStatusGlyph(ctx, 'weakness', barX + 7, row3Y, 13, STATUS_GLYPH_WEAKNESS_OPTS);
      drawHaloTextInPlace(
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
      drawHaloTextInPlace(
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
          drawHaloTextInPlace(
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
      const intentStripY = plateY + 68;
      const intentStripH = 20;
      const intentCenterY = intentStripY + intentStripH * 0.5 + 0.5;
      const intentMaxW = barW - 8;
      if (intent !== null && safeHp > 0) {
        const visual = this.resolveIntentVisual(intent, isEnraged);
        ctx.lineJoin = 'miter';
        ctx.lineCap = 'butt';
        ctx.fillStyle = visual.fill;
        ctx.fillRect(barX, intentStripY, barW, intentStripH);
        ctx.strokeStyle = visual.border === PALETTE.borderStrong ? STAGE_HIGH_CONTRAST_BORDER : visual.border;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(barX + 0.5, intentStripY + 0.5, barW - 1, intentStripH - 1);

        this.setCtxFont(ctx, FONT_MONO_12);
        const plateIntentText = resolveCachedPrimaryPlateText(
          visual,
          ctx,
          intentMaxW,
          this,
          ExploreScene.measurePrimaryPlateWidth,
        );
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        drawHaloTextInPlace(
          ctx,
          plateIntentText,
          plateAnchor.cx,
          intentCenterY,
          visual.textColor,
          2,
          intentMaxW,
        );
      } else if (safeHp <= 0) {
        ctx.lineJoin = 'miter';
        ctx.lineCap = 'butt';
        ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.85);
        ctx.fillRect(barX, intentStripY, barW, intentStripH);
        // R69-B8U R2 ([R145-6][P2] + R44-A #5 + R69-B8D): Under-stroke opaque 2px #8CA4D4 before R44-locked 2px borderStrong@0.86 so composited stroke [106.5,128.7,174.2] clears >=3.67:1 outside & >=3.89:1 inside across all 13 models while preserving 20px fillRect
        ctx.strokeStyle = STAGE_HIGH_CONTRAST_BORDER;
        ctx.lineWidth = 2;
        ctx.strokeRect(barX + 1, intentStripY + 1, barW - 2, intentStripH - 2);
        ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.86);
        ctx.lineWidth = 2;
        ctx.strokeRect(barX + 1, intentStripY + 1, barW - 2, intentStripH - 2);

        this.setCtxFont(ctx, FONT_MONO_12);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        drawHaloTextInPlace(
          ctx,
          '已退场',
          plateAnchor.cx,
          intentCenterY,
          PALETTE.textMuted,
          2,
          intentMaxW,
        );
      }
    } finally {
      ctx.restore();
    }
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
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      if (this.settlementBackdropCanvas !== null) {
        const stale = this.settlementBackdropCanvas;
        this.settlementBackdropCanvas = null;
        this.settlementBackdropKey = '';
        zeroCanvasSafe(stale);
      } else {
        this.settlementBackdropKey = '';
      }
      return;
    }

    const key = this.getBackdropDungeonKey(width, height);
    const hasValidSettlementCache =
      this.settlementBackdropCanvas != null &&
      this.settlementBackdropCanvas.width === width &&
      this.settlementBackdropCanvas.height === height &&
      this.settlementBackdropKey === key;

    let blittedBackdrop = false;
    if (hasValidSettlementCache && typeof ctx.drawImage === 'function') {
      try {
        ctx.drawImage(this.settlementBackdropCanvas!, 0, 0);
        blittedBackdrop = true;
      } catch {
        // Fall back to direct viewport + veil render when drawImage throws
      }
    }

    const liveRaf = this.isLiveRafLoopRunning();
    const bossBannerAnimating = this.bossStageDirector?.isActive?.() === true;
    if (!blittedBackdrop && liveRaf) {
      if (
        key !== '' &&
        this.battleBackdropCanvas != null &&
        typeof this.battleBackdropCanvas === 'object' &&
        this.battleBackdropCanvas.width === width &&
        this.battleBackdropCanvas.height === height &&
        this.battleBackdropKey === key &&
        typeof ctx.drawImage === 'function'
      ) {
        if (this.settlementBackdropCanvas != null) {
          this.releaseSettlementBackdropCanvas();
        }
        try {
          ctx.drawImage(this.battleBackdropCanvas, 0, 0);
          ctx.fillStyle = SETTLEMENT_VEIL_FILL;
          ctx.fillRect(0, 0, width, height);
          blittedBackdrop = true;
        } catch {
          // Fall through to direct viewport + veil render below without offscreen allocation
        }
      } else if (!bossBannerAnimating) {
        if (this.settlementBackdropCanvas != null) {
          this.releaseSettlementBackdropCanvas();
        }
        if (liveRaf && this.settlementOverlay?.isOpen() === true) {
          ctx.fillStyle = '#0B0F1A';
          ctx.fillRect(0, 0, width, height);
          ctx.fillStyle = SETTLEMENT_VEIL_FILL;
          ctx.fillRect(0, 0, width, height);
        } else {
          if (this.stageDungeonView != null) {
            drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
          }
          ctx.fillStyle = SETTLEMENT_VEIL_FILL;
          ctx.fillRect(0, 0, width, height);
        }
        blittedBackdrop = true;
      }
    }

    const allowOffscreenSettlementBake = !liveRaf || bossBannerAnimating;
    if (
      !blittedBackdrop &&
      allowOffscreenSettlementBake &&
      typeof ctx.drawImage === 'function' &&
      !hasValidSettlementCache
    ) {
      if (
        typeof document === 'undefined' ||
        document === null ||
        typeof document.createElement !== 'function'
      ) {
        this.releaseSettlementBackdropCanvas();
      } else {
        const createElement = document.createElement;
        if (isOffscreenBreakerTripped(this.settlementBackdropBreaker, createElement)) {
          this.releaseSettlementBackdropCanvas();
        } else {
          const reuse = this.settlementBackdropCanvas;
          this.settlementBackdropCanvas = null;
          this.settlementBackdropKey = '';
          let cache: HTMLCanvasElement | null = reuse;
          if (cache == null) {
            try {
              cache = document.createElement('canvas');
            } catch {
              cache = null;
            }
          }
          if (cache != null && typeof cache.getContext === 'function') {
            let baked = false;
            try {
              cache.width = width;
              cache.height = height;
              const cacheCtx = cache.getContext('2d');
              if (hasStaticTileOffscreenPrimitives(cacheCtx) && this.stageDungeonView != null) {
                drawDungeonViewport(cacheCtx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
                cacheCtx.fillStyle = SETTLEMENT_VEIL_FILL;
                cacheCtx.fillRect(0, 0, width, height);
                this.settlementBackdropCanvas = cache;
                this.settlementBackdropKey = key;
                recordOffscreenBreakerSuccess(this.settlementBackdropBreaker, createElement);
                baked = true;
              }
            } catch {
              // Fall back to direct viewport + veil render when offscreen settlement bake fails
            } finally {
              if (!baked) {
                recordOffscreenBreakerFailure(this.settlementBackdropBreaker, createElement);
                zeroCanvasSafe(cache);
              }
            }
          } else {
            if (cache != null) {
              zeroCanvasSafe(cache);
            }
            recordOffscreenBreakerFailure(this.settlementBackdropBreaker, createElement);
          }
        }
      }
      if (
        this.settlementBackdropCanvas != null &&
        this.settlementBackdropCanvas.width === width &&
        this.settlementBackdropCanvas.height === height &&
        this.settlementBackdropKey === key
      ) {
        try {
          ctx.drawImage(this.settlementBackdropCanvas, 0, 0);
          blittedBackdrop = true;
        } catch {
          // Fall back to direct viewport + veil render when drawImage throws
        }
      }
    }
    if (!blittedBackdrop) {
      if (this.stageDungeonView != null) {
        drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
      }
      ctx.fillStyle = SETTLEMENT_VEIL_FILL;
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
        : countValidRelics(vm.relics);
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
    try {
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
    } finally {
      ctx.restore();
    }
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
    const safeRun = (fn: () => void): void => {
      try {
        fn();
      } catch {
        // Best-effort teardown: never let one failing step abort remaining cleanup.
      }
    };

    safeRun(() => resetOffscreenBreaker(this.battleSpotlightBreaker));
    safeRun(() => resetOffscreenBreaker(this.battleBackdropBreaker));
    safeRun(() => resetOffscreenBreaker(this.railSpriteBreaker));
    safeRun(() => resetOffscreenBreaker(this.settlementBackdropBreaker));
    safeRun(() => resetChaserBadgeScratch());
    safeRun(() => this.invalidateSynergyHudBoundsCache(true));
    this.pendingResizeCodexButtonPosResolve = false;
    safeRun(() => this.cancelCodexIdlePrewarm());
    safeRun(() => this.cancelDeferredFloorPrewarm());
    this.cachedSynergyDomContainer = null;
    this.cachedSynergyHudEl = null;
    this.cachedRelicPanelEl = null;
    this.cachedSynergyStripPanel = null;
    this.cachedSynergyStripEl = null;
    this.cachedSynergyStripOverflow = false;
    this.cachedSynergyStripDense = false;
    this.cachedRelicPanelHasSynergies = false;
    this.cachedRelicPanelEmpty = false;
    this.cachedRelicPanelHidden = false;
    this.synergyOverflowWatchFrames = 0;
    this.pendingExploreSynergyHudMeasure = false;
    this.viewportResizeSeq = 0;
    this.pendingBattleBackdropPrebake = false;
    safeRun(() => this.events?.off?.(Phaser.Scenes.Events.SHUTDOWN, this.handleSceneShutdown));
    if (disposeAudio) {
      safeRun(() => this.events?.off?.(Phaser.Scenes.Events.DESTROY, this.handleSceneDestroy));
    }
    safeRun(() => this.flushPendingAudioPreferences());
    if (this.runSaveDirty || this.metaSaveDirty) {
      safeRun(() => this.flushSaveSilently());
    } else {
      safeRun(() => this.cancelPendingRunSave());
      safeRun(() => this.cancelPendingMetaSave());
    }
    this.runSaveFailed = false;
    this.metaSaveFailed = false;
    safeRun(() => this.flushPendingOnboardingFunnel());
    this.onboardingFunnel = null;

    if (this.cleanedUp) {
      this.sceneCreated = false;
      if (disposeAudio) {
        if (!this.audioDisposed) {
          this.audioDisposed = true;
          safeRun(() => this.audio?.dispose?.());
        }
        safeRun(() => disposeTileCaches());
        safeRun(() => disposeCreatureCaches());
        safeRun(() => disposeEmblemCaches());
        safeRun(() => disposeBattleEntranceCaches());
        safeRun(() => disposeBattleStageAtmosphereCaches());
        safeRun(() => releaseBossStageContextCaches());
        safeRun(() => releaseVfxContextCaches());
        safeRun(() => this.haloTextAtlas?.dispose());
        safeRun(() => {
          if (this.vfx != null) {
            this.vfx.clear(true);
          }
        });
        this.runState = null;
        this.metaProgress = null;
        this.vmSource = null;
        this.currentVm = null;
        this.stageDungeonView = null;
      }
      return;
    }
    this.cleanedUp = true;
    this.sceneCreated = false;

    safeRun(() => this.input?.off?.('pointerdown', this.handleStagePointerDown));
    safeRun(() => this.input?.off?.('pointermove', this.handleStagePointerMove));
    safeRun(() => this.input?.off?.('pointerout', this.handleStagePointerOut));
    safeRun(() => this.input?.off?.('gameout', this.handleStagePointerOut));

    safeRun(() => {
      const scaleResizeEvent = Phaser.Scale?.Events?.RESIZE;
      if (scaleResizeEvent !== undefined) {
        this.scale?.off?.(scaleResizeEvent, this.handleWindowResize);
      }
    });

    if (typeof window !== 'undefined' && window !== null) {
      safeRun(() => window.removeEventListener('pagehide', this.handlePageHide));
      safeRun(() => window.removeEventListener('blur', this.handleWindowBlur));
      safeRun(() => window.removeEventListener('contextmenu', this.handleWindowBlur));
      safeRun(() => window.removeEventListener('resize', this.handleWindowResize));
      safeRun(() => window.removeEventListener('keydown', this.handleKeyDown, false));
      safeRun(() => window.removeEventListener('keyup', this.handleKeyUp, false));
    }
    this.pendingResizeCodexButtonPosResolve = false;
    this.cachedCodexButtonPos = null;
    this.lastKnownCodexButtonPos = null;
    this.pendingBattleEntranceHudReveal = false;
    this.pendingBattleEntranceFeedbackFlush = false;
    this.pendingTerminalSettlementRedrawSplit = false;
    if (typeof document !== 'undefined' && document !== null) {
      safeRun(() => document.removeEventListener('visibilitychange', this.handleVisibilityChange));
    }
    safeRun(() => this.clearHeldMovement());
    safeRun(() => this.clearBufferedBattleEntranceAction());
    safeRun(() => this.clearDeferredBattleTurnAction(true));
    this.stageSwitchLockRemainingSec = 0;
    this.suppressNextEliteTrialLeaveClick = false;
    this.suppressNextRewardSkipClick = false;
    safeRun(() => this.declinedEliteTrialKeys?.clear?.());
    safeRun(() => this.encounterGlides?.clear?.());
    this.pactReplacedMemberName = null;
    this.pactConditionBlockedBinding = null;
    this.pactConditionBlockedTargetUid = null;
    this.pactFailedWhisperMode = 'none';
    this.exploreLeadSwapWhisper = null;
    this.suppressedEliteTrialWalkWhisper = null;
    this.exploreEmptyInteractWhisper = null;
    this.battleTargetLockWhisper = null;
    const mql = this.reducedMotionMql;
    this.reducedMotionMql = null;
    if (mql != null) {
      safeRun(() => mql.removeEventListener?.('change', this.handleReducedMotionChange));
    }

    const uiContainer = this.uiContainer;
    this.uiContainer = null;
    if (uiContainer != null) {
      safeRun(() => uiContainer.removeEventListener?.('pointerdown', this.handlePointerDown));
      safeRun(() => uiContainer.classList?.remove?.('nc-motion--reduced', 'nc-motion--full'));
      safeRun(() => {
        if (uiContainer.dataset) {
          delete uiContainer.dataset.ncMotion;
        }
      });
    }

    const hud = this.hud;
    this.hud = null;
    safeRun(() => hud?.destroy?.());

    const shrineOfferModal = this.shrineOfferModal;
    this.shrineOfferModal = null;
    safeRun(() => shrineOfferModal?.destroy?.());

    const sanctuaryModal = this.sanctuaryModal;
    this.sanctuaryModal = null;
    safeRun(() => sanctuaryModal?.destroy?.());

    const vaultOfferModal = this.vaultOfferModal;
    this.vaultOfferModal = null;
    safeRun(() => vaultOfferModal?.destroy?.());

    const altarOfferModal = this.altarOfferModal;
    this.altarOfferModal = null;
    safeRun(() => altarOfferModal?.destroy?.());

    const eliteTrialModal = this.eliteTrialModal;
    this.eliteTrialModal = null;
    safeRun(() => eliteTrialModal?.destroy?.());

    const synergyHudCompatEl = this.synergyHudCompatEl;
    this.synergyHudCompatEl = null;
    safeRun(() => synergyHudCompatEl?.remove?.());

    const settlementOverlay = this.settlementOverlay;
    this.settlementOverlay = null;
    safeRun(() => settlementOverlay?.destroy?.());

    const baseCampOverlay = this.baseCampOverlay;
    this.baseCampOverlay = null;
    this.baseCampOpen = false;
    safeRun(() => baseCampOverlay?.destroy?.());

    const pactReplaceModal = this.pactReplaceModal;
    this.pactReplaceModal = null;
    safeRun(() => pactReplaceModal?.destroy());

    const codexModal = this.codexModal;
    this.codexModal = null;
    safeRun(() => codexModal?.destroy?.());

    const chronicleModal = this.chronicleModal;
    this.chronicleModal = null;
    safeRun(() => chronicleModal?.destroy());

    safeRun(() => this.bossStageDirector?.reset?.());
    safeRun(() => this.clearPendingBossCeremonies());
    safeRun(() => this.battleEntrance?.reset?.());
    this.lastHudBattleEntranceSkipHintVisible = false;
    this.lastHudBattleEntranceSkipHintBoss = false;
    this.battleEntranceExploreVm = null;
    this.battleEntranceExploreDungeonView = null;
    this.battleEntranceExploreSprites = [];
    this.lastSyncedBattleHudAlpha = 1;
    this.lastSyncedHudVm = null;
    this.lastSyncedHudStateKey = '';
    safeRun(() => this.backFoeMiniLayoutCache?.clear?.());
    this.backFoeMiniLayoutCtx = null;
    this.backFoeMiniFastCache = new WeakMap<UnitView, BackFoeMiniFastCacheEntry>();
    this.backFoeDeadPlateCache = new WeakMap<UnitView, BackFoeDeadPlateCacheEntry>();
    this.cachedRoamerScoutPillRect = null;
    safeRun(() => {
      if (this.mono12WidthCache != null) {
        this.mono12WidthCache.clear();
      }
    });
    this.mono12WidthCtx = null;
    safeRun(() => {
      if (this.stageTextWidthCache != null) {
        this.stageTextWidthCache.clear();
      }
    });
    this.stageTextWidthCount = 0;
    this.stageTextWidthCtx = null;
    safeRun(() => {
      if (this.canonicalFontByRaw instanceof Map) {
        this.canonicalFontByRaw.clear();
      }
    });
    this.canonicalFontCtx = null;
    safeRun(() => {
      if (this.prewarmedStageCreatureKeys instanceof Set) {
        this.prewarmedStageCreatureKeys.clear();
      }
    });
    this.prewarmedStageCreatureCtx = null;
    this.pendingFloorPrewarmSpecs = [];
    this.pendingFloorPrewarmIndex = 0;
    this.pendingBossPhasePrewarmCount = 0;
    this.pendingFloorPrewarmSpecs = [];
    this.pendingFloorPrewarmIndex = 0;
    this.pendingBossPhasePrewarmCount = 0;
    this.pendingGpuWarmupStage = 0;
    this.gpuWarmupBlitCompleted = false;
    this.battleVfxPrewarmed = false;
    this.battleSurfacePrewarmAttempted = false;
    this.lastFlushedBattleCombatantSig = '';
    this.pendingCodexButtonPosResolve = false;
    this.pendingResizeCodexButtonPosResolve = false;
    this.deferredWarmupStarveTicks = 0;
    this.deferredWarmupPauseFrames = 0;
    this.inUpdateTick = false;
    this.modalsInitialSynced = false;
    safeRun(() => this.clearTransientFloorAndBattleRefs());
    safeRun(() => this.clearFeedbackScratch());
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
    if (Array.isArray(this.encounterStatusBadgeScratch)) {
      for (let i = 0; i < this.encounterStatusBadgeScratch.length; i += 1) {
        const slot = this.encounterStatusBadgeScratch[i];
        if (slot != null) {
          slot.id = '';
          slot.label = '';
          slot.chasing = false;
          slot.disengaged = false;
        }
      }
    }
    this.pendingBattleStartFeedback = null;
    safeRun(() => this.clearBattleOutroState());
    safeRun(() => {
      if (this.foeTrailHpByUid != null) {
        this.foeTrailHpByUid.clear();
      }
    });
    safeRun(() => {
      if (this.foeTrailToneByUid != null) {
        this.foeTrailToneByUid.clear();
      }
    });
    safeRun(() => {
      this.foeTrailHoldRemainingSecByUid?.clear();
    });
    this.hasActiveFoeTrail = false;
    this.relicToast = null;
    this.relicToastRemainingSec = 0;
    safeRun(() => this.chasingTrails?.clear?.());
    safeRun(() => this.knownChasingEncounterIds?.clear?.());
    safeRun(() => this.knownRelicSynergyThresholds?.clear?.());
    this.lastSyncedRelicSynergyRelics = null;
    this.lastSyncedRelicSynergyCount = -1;
    safeRun(() => this.nextRelicSynergyTagsScratch?.clear?.());
    safeRun(() => this.seenRelicSynergyIdsScratch?.clear?.());
    this.pendingNewChaseAlert = false;
    safeRun(() => this.pactedEncounterIds?.clear?.());
    if (this.railSpriteCache != null) {
      safeRun(() => {
        try {
          for (const badgeCanvas of this.railSpriteCache.values()) {
            if (badgeCanvas != null) {
              safeRun(() => zeroCanvasSafe(badgeCanvas));
            }
          }
        } finally {
          this.railSpriteCache.clear();
        }
      });
    }
    if (this.bossRailSpriteCache != null) {
      safeRun(() => {
        try {
          for (const badgeCanvas of this.bossRailSpriteCache.values()) {
            if (badgeCanvas != null) {
              safeRun(() => zeroCanvasSafe(badgeCanvas));
            }
          }
        } finally {
          this.bossRailSpriteCache.clear();
        }
      });
    }
    this.playerGlideFrom = null;
    this.playerGlideTo = null;
    this.playerGlideElapsedSec = 0;
    this.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
    this.playerGlideLinear = false;
    this.playerGlideChained = false;
    this.playerWallBump = null;
    this.shrineBurst = null;
    this.trapBurst = null;
    this.tideSurgeBurst = null;
    this.altarBurst = null;
    this.secretRevealBurst = null;
    safeRun(() => this.clearExploreClickTileFeedback());
    safeRun(() => this.clearExploreAutoWalkPath(false));
    safeRun(() => this.clearExploreHoverPreview(false));
    SCRATCH_EXPLORE_CLICK_PARAMS.dungeon = null;
    SCRATCH_EXPLORE_HOVER_PARAMS.dungeon = null;
    SCRATCH_EXPLORE_HOVER_PARAMS.corrodeTide = null;
    this.hasManualTargetSelection = false;
    safeRun(() => this.clearBattleStageHover(false));
    if (Array.isArray(this.backAllyHitTargetsScratch)) {
      this.backAllyHitTargetsScratch.length = 0;
    }
    safeRun(() => this.clearBattleBackdropCache());
    const battleSpotlight = this.battleSpotlightCanvas;
    this.battleSpotlightCanvas = null;
    if (battleSpotlight != null) {
      safeRun(() => zeroCanvasSafe(battleSpotlight));
    }
    safeRun(() => this.releaseGpuWarmupCanvas());
    this.prewarmedFloorTag = '';
    this.fontAtlasPrewarmed = false;
    safeRun(() => this.releaseSettlementBackdropCanvas());

    if (disposeAudio) {
      if (!this.audioDisposed) {
        this.audioDisposed = true;
        safeRun(() => this.audio?.dispose?.());
      }
    } else if (!this.audioDisposed) {
      safeRun(() => this.audio?.stopAmbience?.());
      safeRun(() => this.audio?.stopAllSfx?.());
    }
    safeRun(() => {
      if (this.stageCtx != null) {
        this.releaseCachedTextMetricsForCtx(this.stageCtx);
        releaseCreatureContextCache(this.stageCtx);
        releaseTileContextCaches(this.stageCtx);
      }
    });
    safeRun(() => disposeTileCaches());
    safeRun(() => disposeCreatureCaches());
    safeRun(() => disposeEmblemCaches());
    safeRun(() => disposeBattleEntranceCaches());
    safeRun(() => disposeBattleStageAtmosphereCaches());
    safeRun(() => releaseBossStageContextCaches());
    safeRun(() => releaseVfxContextCaches());
    safeRun(() => this.haloTextAtlas?.dispose());
    safeRun(() => {
      if (this.vfx != null) {
        this.vfx.clear(true);
      }
    });

    const directTarget = this.directCanvasTarget;
    this.directCanvasTarget = null;
    if (directTarget != null) {
      safeRun(() =>
        directTarget.removeEventListener?.(
          'contextrestored',
          this.handleDirectCanvasContextRestored,
        ),
      );
    }
    const stageImage = this.stageImage;
    this.stageImage = null;
    safeRun(() => stageImage?.destroy?.());
    this.stageCtx = null;
    this.stageTexture = null;
    this.usingDirectGameCanvas = false;
    this.rendererClearsBeforeRender = true;

    safeRun(() => {
      if (this.textures != null && this.textures.exists(STAGE_TEXTURE_KEY)) {
        this.textures.remove(STAGE_TEXTURE_KEY);
      }
    });

    if (disposeAudio) {
      this.runState = null;
      this.metaProgress = null;
      this.vmSource = null;
      this.currentVm = null;
      this.stageDungeonView = null;
    }
  }
}
