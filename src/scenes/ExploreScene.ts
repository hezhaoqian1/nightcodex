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
  releaseBossStageContextCaches,
  resolveBossHudLayout,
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

interface DeferredBuffGainBeatAudioEntry {
  readonly kind: 'buff_gain';
  readonly beat: number;
  readonly delaySec: number;
  readonly kindPriority: number;
  readonly eventIdx: number;
  readonly statusId: string;
  readonly element: ElementId | undefined;
  readonly audioDelaySec: number | undefined;
}

interface DeferredEvadeWhooshBeatAudioEntry {
  readonly kind: 'evade_whoosh';
  readonly beat: number;
  readonly delaySec: number;
  readonly kindPriority: number;
  readonly eventIdx: number;
  readonly element: ElementId | undefined;
  readonly audioDelaySec: number | undefined;
}

type DeferredBeatAudioEntry =
  | DeferredElementalBeatAudioEntry
  | DeferredBattleEventBeatAudioEntry
  | DeferredBuffGainBeatAudioEntry
  | DeferredEvadeWhooshBeatAudioEntry;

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

export const ENCOUNTER_STATUS_PILL_HEIGHT = 20;
export const ENCOUNTER_STATUS_PILL_TOP_SAFE_Y = HUD_BANDS.stageRect.y;
export const ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN = 154;
export const ENCOUNTER_STATUS_PILL_VERTICAL_GAP = 3;

const CACHED_CHASE_PILL_LABELS: readonly string[] = Array.from(
  { length: 33 },
  (_, d) => `追击 · 距${d}`,
);
const CACHED_BOSS_PILL_LABELS: readonly string[] = Array.from(
  { length: 33 },
  (_, d) => `镇守 · 距${d}`,
);

function getEncounterStatusPillLabel(chasing: boolean, dist: number): string {
  if (Number.isInteger(dist) && dist >= 0 && dist < CACHED_CHASE_PILL_LABELS.length) {
    return chasing ? CACHED_CHASE_PILL_LABELS[dist]! : CACHED_BOSS_PILL_LABELS[dist]!;
  }
  return chasing ? `追击 · 距${dist}` : `镇守 · 距${dist}`;
}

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
  cx: number;
}

let SCRATCH_CHASER_BADGE_ORDER = new Int32Array(64);
let SCRATCH_CHASER_COMPACT_CLUSTER = new Int32Array(64);
let SCRATCH_CHASER_COMPACT_MARK = new Uint8Array(64);
let SCRATCH_CHASER_COMPACT_BACKUP = new Float64Array(64);

/**
 * [R75-Play-7] Zero-GC deterministic vertical de-overlap for visible explore
 * chaser / boss status badges.
 *
 * - Mutates `badges[0..count-1].y` in place (and sanitizes non-finite fields so
 *   malformed entries never propagate `NaN` or corrupt valid badges).
 * - Preserves exact `(x, y)` (0px drift) for single or already disjoint badges
 *   within `[safeMinY, safeMaxY]`.
 * - Processes badges in strict deterministic order `(y, x, id, origIndex)` via
 *   in-place insertion sort over a reusable `Int32Array` (zero per-frame GC).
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
  if (badges == null) {
    return 0;
  }
  const rawLen =
    typeof badges.length === 'number' && Number.isFinite(badges.length)
      ? Math.max(0, Math.floor(badges.length))
      : 0;
  const requestedCount =
    count === undefined
      ? rawLen
      : Number.isFinite(count)
        ? Math.max(0, Math.min(rawLen, Math.floor(count)))
        : 0;
  if (requestedCount <= 0) {
    return 0;
  }

  const safeMinY = Number.isFinite(topHudSafeY)
    ? Math.max(0, Math.ceil(topHudSafeY))
    : ENCOUNTER_STATUS_PILL_TOP_SAFE_Y;
  const fallbackMaxY = Math.max(
    safeMinY,
    VIEWPORT.height - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN,
  );
  const safeMaxY = Number.isFinite(maxTopY)
    ? Math.max(safeMinY, Math.floor(maxTopY))
    : fallbackMaxY;
  const safeGap =
    Number.isFinite(verticalGap) && verticalGap >= 0
      ? Math.round(verticalGap)
      : ENCOUNTER_STATUS_PILL_VERTICAL_GAP;

  if (requestedCount > SCRATCH_CHASER_BADGE_ORDER.length) {
    let nextCap = SCRATCH_CHASER_BADGE_ORDER.length;
    while (nextCap < requestedCount) {
      nextCap *= 2;
    }
    SCRATCH_CHASER_BADGE_ORDER = new Int32Array(nextCap);
    SCRATCH_CHASER_COMPACT_CLUSTER = new Int32Array(nextCap);
    SCRATCH_CHASER_COMPACT_MARK = new Uint8Array(nextCap);
    SCRATCH_CHASER_COMPACT_BACKUP = new Float64Array(nextCap);
  }

  let validCount = 0;
  for (let i = 0; i < requestedCount; i += 1) {
    const slot = badges[i];
    if (slot == null) {
      continue;
    }
    if (!Number.isFinite(slot.x)) {
      slot.x = VIEWPORT.safePadding;
    }
    if (!Number.isFinite(slot.width) || slot.width < 0) {
      slot.width = 0;
    }
    if (!Number.isFinite(slot.height) || slot.height <= 0) {
      slot.height = ENCOUNTER_STATUS_PILL_HEIGHT;
    }
    if (!Number.isFinite(slot.y)) {
      slot.y = safeMinY;
    } else if (slot.y < safeMinY) {
      slot.y = safeMinY;
    } else if (slot.y > safeMaxY) {
      slot.y = safeMaxY;
    }
    SCRATCH_CHASER_BADGE_ORDER[validCount] = i;
    validCount += 1;
  }

  if (validCount <= 1) {
    return validCount;
  }

  const order = SCRATCH_CHASER_BADGE_ORDER;
  for (let i = 1; i < validCount; i += 1) {
    const keyIdx = order[i]!;
    const keySlot = badges[keyIdx]!;
    const keyY = keySlot.y;
    const keyX = keySlot.x;
    const keyId = typeof keySlot.id === 'string' ? keySlot.id : '';
    let j = i - 1;
    while (j >= 0) {
      const cmpIdx = order[j]!;
      const cmpSlot = badges[cmpIdx]!;
      let cmp = cmpSlot.y - keyY;
      if (cmp === 0) {
        cmp = cmpSlot.x - keyX;
        if (cmp === 0) {
          const cmpId = typeof cmpSlot.id === 'string' ? cmpSlot.id : '';
          if (cmpId !== keyId) {
            cmp = cmpId < keyId ? -1 : 1;
          } else {
            cmp = cmpIdx - keyIdx;
          }
        }
      }
      if (cmp <= 0) {
        break;
      }
      order[j + 1] = cmpIdx;
      j -= 1;
    }
    order[j + 1] = keyIdx;
  }

  for (let i = 1; i < validCount; i += 1) {
    const cur = badges[order[i]!]!;
    const curX = cur.x;
    const curW = cur.width;
    const curH = cur.height;
    const curRight = curX + curW;
    const desiredY = cur.y;

    if (curW <= 0) {
      continue;
    }

    let hasCollision = false;
    for (let j = 0; j < i; j += 1) {
      const prev = badges[order[j]!]!;
      if (
        prev.width > 0 &&
        curX < prev.x + prev.width &&
        prev.x < curRight &&
        desiredY < prev.y + prev.height &&
        prev.y < desiredY + curH
      ) {
        hasCollision = true;
        break;
      }
    }
    if (!hasCollision) {
      continue;
    }

    let resolvedY = desiredY;
    let found = false;
    for (let pass = 0; pass < 2; pass += 1) {
      const gap = pass === 0 ? safeGap : 0;
      if (pass === 1 && safeGap === 0) {
        break;
      }

      let upY = desiredY;
      let upMoved = true;
      let upIter = 0;
      while (upMoved && upIter <= i + 1) {
        upMoved = false;
        upIter += 1;
        for (let j = 0; j < i; j += 1) {
          const prev = badges[order[j]!]!;
          if (
            prev.width > 0 &&
            curX < prev.x + prev.width &&
            prev.x < curRight &&
            upY < prev.y + prev.height &&
            prev.y < upY + curH
          ) {
            const candidate = prev.y - curH - gap;
            if (candidate < upY) {
              upY = candidate;
              upMoved = true;
            }
          }
        }
        if (upY < safeMinY) {
          break;
        }
      }
      const upValid = !upMoved && upY >= safeMinY && upY <= safeMaxY;

      let downY = desiredY;
      let downMoved = true;
      let downIter = 0;
      while (downMoved && downIter <= i + 1) {
        downMoved = false;
        downIter += 1;
        for (let j = 0; j < i; j += 1) {
          const prev = badges[order[j]!]!;
          if (
            prev.width > 0 &&
            curX < prev.x + prev.width &&
            prev.x < curRight &&
            downY < prev.y + prev.height &&
            prev.y < downY + curH
          ) {
            const candidate = prev.y + prev.height + gap;
            if (candidate > downY) {
              downY = candidate;
              downMoved = true;
            }
          }
        }
        if (downY > safeMaxY) {
          break;
        }
      }
      const downValid = !downMoved && downY >= safeMinY && downY <= safeMaxY;

      if (upValid && downValid) {
        const upDist = desiredY - upY;
        const downDist = downY - desiredY;
        resolvedY = upDist <= downDist ? upY : downY;
        found = true;
        break;
      }
      if (upValid) {
        resolvedY = upY;
        found = true;
        break;
      }
      if (downValid) {
        resolvedY = downY;
        found = true;
        break;
      }
    }

    if (found) {
      cur.y = resolvedY;
    } else {
      // Compact-viewport fallback: re-pack only the horizontal connected component of `cur`
      // inside [safeMinY, safeMaxY] via zero-GC top-down push + bottom-up clamp (safeGap, then 0px gap).
      const cluster = SCRATCH_CHASER_COMPACT_CLUSTER;
      const mark = SCRATCH_CHASER_COMPACT_MARK;
      const backup = SCRATCH_CHASER_COMPACT_BACKUP;
      for (let m = 0; m <= i; m += 1) {
        mark[m] = 0;
      }
      mark[i] = 1;
      cluster[0] = order[i]!;
      let clusterCount = 1;
      for (let head = 0; head < clusterCount; head += 1) {
        const ref = badges[cluster[head]!]!;
        const refX = ref.x;
        const refRight = refX + ref.width;
        if (ref.width <= 0) {
          continue;
        }
        for (let m = 0; m <= i; m += 1) {
          if (mark[m] !== 0) {
            continue;
          }
          const candIdx = order[m]!;
          const cand = badges[candIdx]!;
          if (cand.width > 0 && refX < cand.x + cand.width && cand.x < refRight) {
            mark[m] = 1;
            cluster[clusterCount] = candIdx;
            clusterCount += 1;
          }
        }
      }

      // Deterministic in-place insertion sort of cluster by current (y, x, id, origIndex)
      for (let a = 1; a < clusterCount; a += 1) {
        const keyIdx = cluster[a]!;
        const keySlot = badges[keyIdx]!;
        const keyY = keySlot.y;
        const keyX = keySlot.x;
        const keyId = typeof keySlot.id === 'string' ? keySlot.id : '';
        let b = a - 1;
        while (b >= 0) {
          const cmpIdx = cluster[b]!;
          const cmpSlot = badges[cmpIdx]!;
          let cmp = cmpSlot.y - keyY;
          if (cmp === 0) {
            cmp = cmpSlot.x - keyX;
            if (cmp === 0) {
              const cmpId = typeof cmpSlot.id === 'string' ? cmpSlot.id : '';
              if (cmpId !== keyId) {
                cmp = cmpId < keyId ? -1 : 1;
              } else {
                cmp = cmpIdx - keyIdx;
              }
            }
          }
          if (cmp <= 0) {
            break;
          }
          cluster[b + 1] = cmpIdx;
          b -= 1;
        }
        cluster[b + 1] = keyIdx;
      }

      for (let k = 0; k < clusterCount; k += 1) {
        backup[k] = badges[cluster[k]!]!.y;
      }

      let compacted = false;
      for (let pass = 0; pass < 2; pass += 1) {
        const gap = pass === 0 ? safeGap : 0;
        if (pass === 1) {
          if (safeGap === 0) {
            break;
          }
          for (let k = 0; k < clusterCount; k += 1) {
            badges[cluster[k]!]!.y = backup[k]!;
          }
        }

        // Sweep 1: top-down push
        for (let k = 0; k < clusterCount; k += 1) {
          const slot = badges[cluster[k]!]!;
          let y = slot.y < safeMinY ? safeMinY : slot.y;
          const sx = slot.x;
          const sRight = sx + slot.width;
          for (let p = 0; p < k; p += 1) {
            const prev = badges[cluster[p]!]!;
            if (sx < prev.x + prev.width && prev.x < sRight) {
              const minAllowed = prev.y + prev.height + gap;
              if (y < minAllowed) {
                y = minAllowed;
              }
            }
          }
          slot.y = y;
        }

        // Sweep 2: bottom-up clamp from safeMaxY
        for (let k = clusterCount - 1; k >= 0; k -= 1) {
          const slot = badges[cluster[k]!]!;
          let y = slot.y > safeMaxY ? safeMaxY : slot.y;
          const sx = slot.x;
          const sRight = sx + slot.width;
          for (let p = k + 1; p < clusterCount; p += 1) {
            const next = badges[cluster[p]!]!;
            if (sx < next.x + next.width && next.x < sRight) {
              const maxAllowed = next.y - slot.height - gap;
              if (y > maxAllowed) {
                y = maxAllowed;
              }
            }
          }
          slot.y = y;
        }

        let valid = true;
        for (let k = 0; k < clusterCount; k += 1) {
          const a = badges[cluster[k]!]!;
          if (a.y < safeMinY || a.y > safeMaxY) {
            valid = false;
            break;
          }
          for (let p = k + 1; p < clusterCount; p += 1) {
            const b = badges[cluster[p]!]!;
            if (
              a.x < b.x + b.width &&
              b.x < a.x + a.width &&
              a.y < b.y + b.height &&
              b.y < a.y + a.height
            ) {
              valid = false;
              break;
            }
          }
          if (!valid) {
            break;
          }
        }
        if (valid) {
          compacted = true;
          break;
        }
      }

      if (!compacted) {
        // Restore previously placed badges in the cluster from backup so already-valid
        // non-overlapping placements are preserved, and clamp the unplaceable badge `cur`
        // safely within [safeMinY, safeMaxY] with zero NaN leakage.
        for (let k = 0; k < clusterCount; k += 1) {
          const slot = badges[cluster[k]!]!;
          const restoredY = backup[k]!;
          slot.y = Number.isFinite(restoredY)
            ? clamp(restoredY, safeMinY, safeMaxY)
            : safeMinY;
        }
      }
    }
  }

  return validCount;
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
const SKILL_DEF_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((sk) => [sk.id, sk]),
);
const ACTIVE_BACK_SNIPE_SKILL_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.skills
    .filter(
      (sk) =>
        sk.trigger === 'active' &&
        sk.target === 'enemy_active' &&
        sk.rowTarget === 'back',
    )
    .map((sk) => sk.id),
);

interface BackSnipeUnitCastCheckLike {
  readonly uid?: string;
  readonly hp?: number;
  readonly maxHp?: number;
  readonly charge?: number;
  readonly weakness?: number;
  readonly statuses?: ReadonlyArray<
    { readonly id?: string; readonly stacks?: number } | null | undefined
  >;
}

function readStatusStacksForBackSnipeCastCheck(
  unit: BackSnipeUnitCastCheckLike | null | undefined,
  statusId: string,
): number {
  if (unit == null) {
    return 0;
  }
  if (statusId === 'weakness') {
    return typeof unit.weakness === 'number' && Number.isFinite(unit.weakness) && unit.weakness > 0
      ? Math.min(5, Math.floor(unit.weakness))
      : 0;
  }
  if (!Array.isArray(unit.statuses)) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const st = unit.statuses[i];
    if (
      st != null &&
      st.id === statusId &&
      typeof st.stacks === 'number' &&
      Number.isFinite(st.stacks) &&
      st.stacks > 0
    ) {
      total = Math.min(99, total + Math.floor(st.stacks));
    }
  }
  return total;
}

function isActiveBackSnipeSkillCastableNow(
  activeMember: BackSnipeUnitCastCheckLike,
  def: SkillDef,
  skillCooldowns: Readonly<Record<string, number>> | null | undefined,
  firstLivingBackEnemy: BackSnipeUnitCastCheckLike | null,
): boolean {
  if (def.trigger !== 'active') {
    return false;
  }
  if (
    skillCooldowns != null &&
    typeof skillCooldowns === 'object' &&
    !Array.isArray(skillCooldowns) &&
    typeof activeMember.uid === 'string' &&
    activeMember.uid.length > 0
  ) {
    const cdKey = `${activeMember.uid}:${def.id}`;
    if (Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)) {
      const rawCd = skillCooldowns[cdKey];
      if (
        rawCd !== undefined &&
        rawCd !== null &&
        (typeof rawCd !== 'number' || !Number.isFinite(rawCd) || Math.floor(rawCd) > 0)
      ) {
        return false;
      }
    }
  }

  const cost = def.cost != null && typeof def.cost === 'object' ? def.cost : undefined;
  if (cost === undefined || cost.type === 'none') {
    return true;
  }
  if (typeof cost.amount !== 'number' || !Number.isFinite(cost.amount)) {
    return false;
  }
  if (cost.type === 'cooldown') {
    return true;
  }
  const costAmount = cost.amount > 0 ? Math.floor(cost.amount) : 0;
  if (costAmount <= 0) {
    return true;
  }
  switch (cost.type) {
    case 'charge':
      return (
        typeof activeMember.charge === 'number' &&
        Number.isFinite(activeMember.charge) &&
        activeMember.charge >= costAmount
      );
    case 'stacks': {
      const statusId = typeof cost.statusId === 'string' ? cost.statusId.trim() : '';
      if (statusId.length > 0 && cost.from !== undefined) {
        const holder = cost.from === 'self' ? activeMember : firstLivingBackEnemy;
        return readStatusStacksForBackSnipeCastCheck(holder, statusId) >= costAmount;
      }
      return (
        typeof activeMember.charge === 'number' &&
        Number.isFinite(activeMember.charge) &&
        activeMember.charge >= costAmount
      );
    }
    case 'hp_pct': {
      if (
        typeof activeMember.maxHp !== 'number' ||
        !Number.isFinite(activeMember.maxHp) ||
        activeMember.maxHp <= 0 ||
        typeof activeMember.hp !== 'number' ||
        !Number.isFinite(activeMember.hp) ||
        activeMember.hp <= 0
      ) {
        return false;
      }
      const clampedBp = Math.min(10000, costAmount);
      const hpCost = Math.max(1, Math.floor((activeMember.maxHp * clampedBp) / 10000));
      return activeMember.hp > hpCost;
    }
    default:
      return true;
  }
}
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
const HOVER_PATH_DOT_INK_FULL = withAlpha(PALETTE.inkDeep, 0.92);
const HOVER_PATH_DOT_INK_CALM = withAlpha(PALETTE.inkDeep, 0.9);
const HOVER_PATH_DOT_SAFE_FULL = withAlpha(PALETTE.amberPrimary, 0.94);
const HOVER_PATH_DOT_SAFE_CALM = withAlpha(PALETTE.amberPrimary, 0.86);
const HOVER_PATH_DOT_SAFE_HALO = withAlpha(PALETTE.amberPrimary, 0.24);
const HOVER_PATH_DOT_INTERACT_FULL = withAlpha(PALETTE.amberBright, 0.96);
const HOVER_PATH_DOT_INTERACT_CALM = withAlpha(PALETTE.amberBright, 0.88);
const HOVER_PATH_DOT_INTERACT_HALO = withAlpha(PALETTE.amberBright, 0.24);
const HOVER_PATH_DOT_HAZARD_FULL = withAlpha(PALETTE.dangerCoral, 0.98);
const HOVER_PATH_DOT_HAZARD_CALM = withAlpha(PALETTE.dangerCoral, 0.94);
const HOVER_PATH_DOT_HAZARD_HALO = withAlpha(PALETTE.dangerCoral, 0.24);
const HOVER_RETICLE_INK_FULL = withAlpha(PALETTE.inkDeep, 0.92);
const HOVER_RETICLE_INK_CALM = withAlpha(PALETTE.inkDeep, 0.88);
const HOVER_RETICLE_SAFE_FULL = withAlpha(PALETTE.amberPrimary, 0.94);
const HOVER_RETICLE_SAFE_CALM = withAlpha(PALETTE.amberPrimary, 0.86);
const HOVER_RETICLE_SAFE_FILL = withAlpha(PALETTE.amberPrimary, 0.12);
const HOVER_RETICLE_INTERACT_FULL = withAlpha(PALETTE.amberBright, 0.96);
const HOVER_RETICLE_INTERACT_CALM = withAlpha(PALETTE.amberBright, 0.88);
const HOVER_RETICLE_INTERACT_FILL = withAlpha(PALETTE.amberBright, 0.14);
const HOVER_RETICLE_HAZARD_FULL = withAlpha(PALETTE.dangerCoral, 0.98);
const HOVER_RETICLE_HAZARD_CALM = withAlpha(PALETTE.dangerCoral, 0.94);
const HOVER_RETICLE_HAZARD_FILL = withAlpha(PALETTE.dangerCoral, 0.14);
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

export interface BootSaveNoticeOptions {
  readonly metaMigratedFromVersion?: 1;
  readonly metaBoundCount?: number;
  readonly metaTotalCount?: number;
}

export function resolveBootSaveNotice(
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

  if (metaDegraded && notice === 'resumed') {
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
    return {
      tone: 'warn',
      text: `▲ 局内存档异常已清理 · 保留兽谱 ${boundCount}/${totalCount} 重开`,
    };
  }
  if (notice === 'resumed') {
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
  return null;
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
export const BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC = 0.032;
export const BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_REDUCED_SEC = 0.03;
export const BATTLE_ENTRANCE_NON_BOSS_CONFIRM_BUFFER_MS = 250;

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
  'encounters_dispersed',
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
  'stele_brazier_ignited',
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

const PLAYER_REJECTED_ACTION_REASONS: ReadonlySet<string> = new Set([
  'insufficient_charge',
  'insufficient_stacks',
  'insufficient_hp',
  'skill_on_cooldown',
  'passive_skill_not_castable',
  'boss_locks_stairs',
  'target_fainted',
  'member_fainted',
  'member_already_active',
  'cannot_flee_encounter',
  'stacks_lost_mid_turn',
  'pact_condition_invalidated_mid_turn',
]);

const STALE_COMBAT_WHISPER_RE =
  /护盾碎裂|破绽大开|破绽叠加|削减护盾|蚀渊侵蚀发作|残薪燃血消耗|首领开始蓄力|首领倾泻(?:绝技|大招)|打断成功！|打断「|五行转相|五行连转|五行转为|唤出增援|召唤「|镇守转入第|转入[二三]阶段|连破二\/三阶段?|并开始蓄力|层镇守现身|施加「/;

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

function resolveExploreCorrodeTideCurrentTurn(
  corrodeTide: ExploreAutoWalkCorrodeTideLike | null | undefined,
  floorThemeTurn?: number,
): number | null {
  if (typeof floorThemeTurn === 'number' && Number.isFinite(floorThemeTurn)) {
    const clamped = Math.max(0, Math.floor(floorThemeTurn));
    return Number.isSafeInteger(clamped) ? clamped : null;
  }
  if (
    corrodeTide != null &&
    typeof corrodeTide === 'object' &&
    typeof corrodeTide.turn === 'number' &&
    Number.isFinite(corrodeTide.turn)
  ) {
    const clamped = Math.max(0, Math.floor(corrodeTide.turn));
    return Number.isSafeInteger(clamped) ? clamped : null;
  }
  return null;
}

function countValidRelics(relics: unknown): number {
  if (!Array.isArray(relics)) {
    return 0;
  }
  let count = 0;
  for (let i = 0; i < relics.length; i += 1) {
    const relic = relics[i];
    if (
      relic != null &&
      typeof relic === 'object' &&
      typeof (relic as { id?: unknown }).id === 'string' &&
      (relic as { id: string }).id.trim().length > 0
    ) {
      count += 1;
    }
  }
  return count;
}

function findLastValidRelicId(relics: unknown): string | undefined {
  if (!Array.isArray(relics)) {
    return undefined;
  }
  for (let i = relics.length - 1; i >= 0; i -= 1) {
    const relic = relics[i];
    if (
      relic != null &&
      typeof relic === 'object' &&
      typeof (relic as { id?: unknown }).id === 'string' &&
      (relic as { id: string }).id.trim().length > 0
    ) {
      return (relic as { id: string }).id.trim();
    }
  }
  return undefined;
}

function isCodexChangeSeenOnly(prev: CodexSnapshot, next: CodexSnapshot): boolean {
  if (prev === next || prev == null || next == null || typeof prev !== 'object' || typeof next !== 'object') {
    return false;
  }
  if (
    prev.pactedSpeciesCount !== next.pactedSpeciesCount ||
    prev.totalSpeciesCount !== next.totalSpeciesCount ||
    prev.globalBonusBp !== next.globalBonusBp
  ) {
    return false;
  }
  const prevEntries = prev.entries;
  const nextEntries = next.entries;
  if (
    prevEntries == null ||
    nextEntries == null ||
    typeof prevEntries !== 'object' ||
    typeof nextEntries !== 'object'
  ) {
    return false;
  }
  const prevKeys = Object.keys(prevEntries);
  for (let i = 0; i < prevKeys.length; i += 1) {
    const key = prevKeys[i]!;
    if (!Object.prototype.hasOwnProperty.call(nextEntries, key)) {
      return false;
    }
  }
  const nextKeys = Object.keys(nextEntries);
  let anySeenDiff = false;
  for (let i = 0; i < nextKeys.length; i += 1) {
    const key = nextKeys[i]!;
    const p = Object.prototype.hasOwnProperty.call(prevEntries, key) ? prevEntries[key] : undefined;
    const n = nextEntries[key];
    if (p === n) {
      continue;
    }
    if (n == null || typeof n !== 'object') {
      return false;
    }
    if (p != null && typeof p !== 'object') {
      return false;
    }
    const pPacted = p != null ? p.pactedCount : 0;
    if (pPacted !== n.pactedCount) {
      return false;
    }
    const pAff = p != null && Array.isArray(p.discoveredAffixes) ? p.discoveredAffixes : EMPTY_STRING_ARRAY;
    const nAff = Array.isArray(n.discoveredAffixes) ? n.discoveredAffixes : null;
    if (nAff === null || pAff.length !== nAff.length) {
      return false;
    }
    for (let j = 0; j < nAff.length; j += 1) {
      if (pAff[j] !== nAff[j]) {
        return false;
      }
    }
    const pSeen = p != null ? p.seenCount : 0;
    if (pSeen !== n.seenCount) {
      anySeenDiff = true;
    }
  }
  return anySeenDiff;
}

function hasNewRelicsSafe(meta: MetaProgress | null, state: RunState): boolean {
  const rawRelics = state?.relics;
  if (!Array.isArray(rawRelics) || rawRelics.length === 0) {
    return false;
  }
  let hasMalformed = false;
  for (let i = 0; i < rawRelics.length; i += 1) {
    const relic = rawRelics[i];
    if (
      relic == null ||
      typeof relic !== 'object' ||
      typeof relic.id !== 'string' ||
      relic.id.trim().length === 0
    ) {
      hasMalformed = true;
      break;
    }
  }
  if (!hasMalformed) {
    return hasNewRelics(meta, state);
  }
  const unlocked = Array.isArray(meta?.unlockedRelicIds) ? meta.unlockedRelicIds : null;
  for (let i = 0; i < rawRelics.length; i += 1) {
    const relic = rawRelics[i];
    if (
      relic == null ||
      typeof relic !== 'object' ||
      typeof relic.id !== 'string'
    ) {
      continue;
    }
    const trimmedId = relic.id.trim();
    if (trimmedId.length === 0) {
      continue;
    }
    if (unlocked === null || !unlocked.includes(trimmedId)) {
      return true;
    }
  }
  return false;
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
const MAX_EXPLORE_DISENGAGE_GRACE_STEPS = 3;

function getExploreEncounterDisengageGraceSteps(enc: EncounterNode): number {
  const raw = enc.disengageGraceSteps;
  if (
    enc.resolved === false &&
    enc.tier !== 'boss' &&
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw > 0
  ) {
    return raw > MAX_EXPLORE_DISENGAGE_GRACE_STEPS ? MAX_EXPLORE_DISENGAGE_GRACE_STEPS : raw;
  }
  return 0;
}

let autoWalkBfsVisitedStamp = new Uint32Array(autoWalkBfsCapacity);
let autoWalkBfsHazardStamp = new Uint32Array(autoWalkBfsCapacity);
let autoWalkBfsGraceStamp = new Uint32Array(autoWalkBfsCapacity);
let autoWalkBfsGraceMaxStep = new Uint8Array(autoWalkBfsCapacity);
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
    // Allocate all 8 buffers into locals first so a thrown RangeError never corrupts static state.
    const nextVisitedStamp = new Uint32Array(nextCap);
    const nextHazardStamp = new Uint32Array(nextCap);
    const nextGraceStamp = new Uint32Array(nextCap);
    const nextGraceMaxStep = new Uint8Array(nextCap);
    const nextQueue = new Int32Array(nextCap);
    const nextParentIdx = new Int32Array(nextCap);
    const nextParentDir = new Uint8Array(nextCap);
    const nextDist = new Uint16Array(nextCap);
    autoWalkBfsVisitedStamp = nextVisitedStamp;
    autoWalkBfsHazardStamp = nextHazardStamp;
    autoWalkBfsGraceStamp = nextGraceStamp;
    autoWalkBfsGraceMaxStep = nextGraceMaxStep;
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
  trapMode = true,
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
    autoWalkBfsGraceStamp.fill(0);
    autoWalkBfsHazardToken = 1;
  }
  const hazardToken = autoWalkBfsHazardToken;

  // Mark intermediate active visible traps as impassable (destination tile remains allowed)
  const trapEnabled = trapMode !== false;
  const traps = trapEnabled ? dungeon.traps : null;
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
          const graceSteps = getExploreEncounterDisengageGraceSteps(enc);
          if (graceSteps >= 2) {
            if (autoWalkBfsHazardStamp[idx] !== hazardToken) {
              const maxStep = graceSteps - 1;
              if (autoWalkBfsGraceStamp[idx] !== hazardToken) {
                autoWalkBfsGraceStamp[idx] = hazardToken;
                autoWalkBfsGraceMaxStep[idx] = maxStep;
              } else if (maxStep < autoWalkBfsGraceMaxStep[idx]!) {
                autoWalkBfsGraceMaxStep[idx] = maxStep;
              }
            }
          } else {
            autoWalkBfsHazardStamp[idx] = hazardToken;
          }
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
      if (
        autoWalkBfsGraceStamp[nIdx] === hazardToken &&
        nextDist > autoWalkBfsGraceMaxStep[nIdx]!
      ) {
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
  readonly trapMode?: boolean;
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
  trapMode: boolean;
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
  trapMode: false,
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
  const trapEnabled = params.trapMode !== false;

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
        trapEnabled,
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
        const graceSteps = getExploreEncounterDisengageGraceSteps(enc);
        if (graceSteps < 2 || effectiveSteps > graceSteps - 1) {
          return 'hazard';
        }
      }
    }
  }

  if (trapEnabled && Array.isArray(dungeon.traps)) {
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
    willCorrodeTideSurgeAfterSteps(corrodeTide, effectiveSteps, params.floorThemeTurn)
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

function resolveSteleBrazierRenderItems(
  rawBraziers: FloorThemeRuntimeState['steleBraziers'],
  fallbackViewBraziers: DungeonView['steleBraziers'],
  hasFloorTheme: boolean,
): readonly SteleBrazierRenderItem[] | undefined {
  if (hasFloorTheme) {
    if (!Array.isArray(rawBraziers) || rawBraziers.length === 0) {
      return undefined;
    }
    const items: SteleBrazierRenderItem[] = [];
    for (let i = 0; i < rawBraziers.length; i += 1) {
      const brazier = rawBraziers[i];
      if (!brazier || typeof brazier !== 'object') {
        continue;
      }
      const pos = brazier.pos;
      const bState = brazier.state;
      if (
        !pos ||
        typeof pos.x !== 'number' ||
        typeof pos.y !== 'number' ||
        !Number.isInteger(pos.x) ||
        !Number.isInteger(pos.y) ||
        (bState !== 'unlit' && bState !== 'lit' && bState !== 'spent')
      ) {
        continue;
      }
      const turnsRemaining =
        typeof brazier.turnsRemaining === 'number' && Number.isFinite(brazier.turnsRemaining)
          ? Math.max(0, Math.floor(brazier.turnsRemaining))
          : 0;
      const hasValidRadius =
        typeof brazier.lightRadius === 'number' &&
        Number.isFinite(brazier.lightRadius) &&
        brazier.lightRadius > 0;
      items.push({
        x: pos.x,
        y: pos.y,
        state: bState,
        turnsRemaining: bState === 'lit' ? turnsRemaining : 0,
        ...(hasValidRadius ? { lightRadius: brazier.lightRadius } : {}),
      });
    }
    return items.length > 0 ? items : undefined;
  }

  if (!Array.isArray(fallbackViewBraziers) || fallbackViewBraziers.length === 0) {
    return undefined;
  }
  const items: SteleBrazierRenderItem[] = [];
  for (let i = 0; i < fallbackViewBraziers.length; i += 1) {
    const item = fallbackViewBraziers[i];
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.x !== 'number' ||
      typeof item.y !== 'number' ||
      !Number.isInteger(item.x) ||
      !Number.isInteger(item.y) ||
      (item.state !== 'unlit' && item.state !== 'lit' && item.state !== 'spent')
    ) {
      continue;
    }
    const turnsRemaining =
      typeof item.turnsRemaining === 'number' && Number.isFinite(item.turnsRemaining)
        ? Math.max(0, Math.floor(item.turnsRemaining))
        : 0;
    const hasValidRadius =
      typeof item.lightRadius === 'number' &&
      Number.isFinite(item.lightRadius) &&
      item.lightRadius > 0;
    items.push({
      x: item.x,
      y: item.y,
      state: item.state,
      turnsRemaining: item.state === 'lit' ? turnsRemaining : 0,
      ...(hasValidRadius ? { lightRadius: item.lightRadius } : {}),
    });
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
  const steleBraziers = resolveSteleBrazierRenderItems(
    floorTheme?.ruleId === 'stele_mist' ? floorTheme.steleBraziers : undefined,
    dungeon.steleBraziers,
    floorTheme !== undefined,
  );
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
    ...(steleBraziers !== undefined ? { steleBraziers } : {}),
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
  const warningStripH = 42;
  const warningTop =
    safeH <= 650
      ? clamp(
          Math.min(Math.round(safeH * 0.42) + 73, safeH - 256 - warningStripH),
          safePad,
          Math.max(safePad, safeH - 256 - warningStripH),
        )
      : clamp(
          Math.round(safeH * 0.42) + 52,
          safePad,
          Math.max(safePad, safeH - 324 - warningStripH),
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
  // Compact box trims lateral flanking bars & width so allyFront, allyBack, foeBack stay 100% clear
  // and foeFront's boss silhouette stays cleanly readable even during pre-unlock arrive hold.
  const maxAvailBoxW = Math.max(160, safeW - safePad * 2);
  const boxWidth = Math.min(maxAvailBoxW, 296 * scale);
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

const BOSS_ARRIVE_WIPE_END_MS = 880;
const BOSS_ARRIVE_OVERLAY_FADE_START_MS = 200; // elapsed = 1080ms (preserves 0.89s & 1.08s arrive holds at 1.0)
const BOSS_ARRIVE_OVERLAY_FADE_END_MS = 320; // elapsed = 1200ms (0.0 at Turn-1 inputLocked===false unlock)

export function computeBossArriveOverlayAlphaScale(
  entSnap: BattleEntranceSnapshot | null | undefined,
): number {
  if (entSnap == null || !entSnap.active || entSnap.phase !== 'arrive') {
    return 1;
  }
  // Once Turn-1 interactive input unlocks (`inputLocked === false`, e.g. boss @ 1200ms
  // or reduced @ 340ms), keep boss entrance overlays completely clear so the boss silhouette
  // has 0% occlusion at the first interactive frame. Strict `=== false` preserves partial
  // synthetic test snapshots that omit `inputLocked`.
  if (entSnap.inputLocked === false) {
    return 0;
  }
  if (
    entSnap.mode === 'boss' &&
    typeof entSnap.elapsedMs === 'number' &&
    Number.isFinite(entSnap.elapsedMs)
  ) {
    const arriveElapsed = entSnap.elapsedMs - BOSS_ARRIVE_WIPE_END_MS;
    if (arriveElapsed <= BOSS_ARRIVE_OVERLAY_FADE_START_MS) {
      return 1;
    }
    if (arriveElapsed >= BOSS_ARRIVE_OVERLAY_FADE_END_MS) {
      return 0;
    }
    const t =
      (arriveElapsed - BOSS_ARRIVE_OVERLAY_FADE_START_MS) /
      (BOSS_ARRIVE_OVERLAY_FADE_END_MS - BOSS_ARRIVE_OVERLAY_FADE_START_MS);
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) * (-2 * t + 2) * 0.5;
    return clamp(1 - eased, 0, 1);
  }
  return 1;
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
  if (typeof ctx.quadraticCurveTo === 'function') {
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
  } else {
    ctx.lineTo(x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.lineTo(x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.lineTo(x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x + r, y);
  }
  ctx.closePath();
}

let activeHaloTextAtlas: HaloTextAtlas | null = null;
let activeHaloTextAtlasCtx: CanvasRenderingContext2D | null = null;

function tryDrawHaloTextViaActiveAtlas(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth: number,
  maxWidth: number | undefined,
): boolean {
  const atlas = activeHaloTextAtlas;
  if (atlas === null || activeHaloTextAtlasCtx !== ctx) {
    return false;
  }
  let font: string;
  let textAlign: CanvasTextAlign;
  let textBaseline: CanvasTextBaseline;
  try {
    const rawFont: unknown = ctx.font;
    if (typeof rawFont !== 'string' || rawFont.length === 0) {
      return false;
    }
    font = rawFont;
    textAlign = ctx.textAlign;
    textBaseline = ctx.textBaseline;
  } catch {
    return false;
  }
  try {
    return atlas.tryDrawHaloText(ctx, {
      text,
      x,
      y,
      font,
      fillColor,
      strokeColor: PALETTE.inkDeep,
      strokeWidth,
      textAlign,
      textBaseline,
      ...(maxWidth !== undefined ? { maxWidth } : {}),
    });
  } catch {
    return false;
  }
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
  if (ctx == null || typeof ctx !== 'object' || typeof ctx.fillText !== 'function') {
    return;
  }
  if (tryDrawHaloTextViaActiveAtlas(ctx, text, x, y, fillColor, strokeWidth, maxWidth)) {
    return;
  }
  const hasSaveRestore =
    typeof ctx.save === 'function' && typeof ctx.restore === 'function';
  const hasStrokeText = typeof ctx.strokeText === 'function';
  let didSave = false;
  if (hasSaveRestore) {
    ctx.save();
    didSave = true;
  }
  try {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.miterLimit = 2;
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = strokeWidth;
    if (maxWidth !== undefined) {
      if (hasStrokeText) {
        ctx.strokeText(text, x, y, maxWidth);
      }
      ctx.fillStyle = fillColor;
      ctx.fillText(text, x, y, maxWidth);
    } else {
      if (hasStrokeText) {
        ctx.strokeText(text, x, y);
      }
      ctx.fillStyle = fillColor;
      ctx.fillText(text, x, y);
    }
  } finally {
    if (didSave) {
      ctx.restore();
    }
  }
}

/**
 * Caller-guarded variant of `drawHaloText` for hot-path methods already wrapped in
 * `ctx.save()` / `ctx.restore()` with no subsequent geometric strokes relying on
 * default lineCap/lineJoin. Eliminates redundant nested save/restore pairs on the stage canvas.
 */
function drawHaloTextInPlace(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth = 3,
  maxWidth?: number,
): void {
  if (ctx == null || typeof ctx !== 'object' || typeof ctx.fillText !== 'function') {
    return;
  }
  if (tryDrawHaloTextViaActiveAtlas(ctx, text, x, y, fillColor, strokeWidth, maxWidth)) {
    return;
  }
  const hasStrokeText = typeof ctx.strokeText === 'function';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = PALETTE.inkDeep;
  ctx.lineWidth = strokeWidth;
  if (maxWidth !== undefined) {
    if (hasStrokeText) {
      ctx.strokeText(text, x, y, maxWidth);
    }
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y, maxWidth);
  } else {
    if (hasStrokeText) {
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y);
  }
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
  try {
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
  } finally {
    ctx.restore();
  }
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

function getCachedAffixIds(affixes: readonly AffixView[] | null | undefined): readonly string[] {
  if (!Array.isArray(affixes) || affixes.length === 0) {
    return EMPTY_STRING_ARRAY;
  }
  const cached = AFFIX_IDS_CACHE.get(affixes);
  if (cached !== undefined) {
    return cached;
  }
  const ids: string[] = [];
  for (let i = 0; i < affixes.length; i += 1) {
    const a = affixes[i];
    if (a != null && typeof a.id === 'string') {
      ids.push(a.id);
    }
  }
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

const BACKDROP_VIEWPORT_OPTS = Object.freeze({ skipPlayerToken: true });

// Pre-computed battle stage depth veil, dueling dais, plinth, faction rim & roamer cushion styles
// (all derived once from registered PALETTE tokens for zero per-frame withAlpha() or cache churn).
const BATTLE_VEIL_SKY_TOP = withAlpha(PALETTE.bgAbyss, 0.88);
const BATTLE_VEIL_SKY_UPPER = withAlpha(PALETTE.bgAbyss, 0.84);
const BATTLE_VEIL_HORIZON_MID = withAlpha(PALETTE.bgAbyss, 0.76);
const BATTLE_VEIL_FOREGROUND_BOT = withAlpha(PALETTE.bgAbyss, 0.85);
const BATTLE_VEIL_CLEAR = withAlpha(PALETTE.bgAbyss, 0);
const BATTLE_VEIL_VIGNETTE_MID = withAlpha(PALETTE.bgAbyss, 0.22);
const BATTLE_VEIL_VIGNETTE_EDGE = withAlpha(PALETTE.bgAbyss, 0.68);
const BATTLE_VEIL_FALLBACK = withAlpha(PALETTE.bgAbyss, 0.82);
const SETTLEMENT_VEIL_FILL = withAlpha(PALETTE.bgAbyss, 0.78);

const BATTLE_COURT_TRAY_OUTER = withAlpha(PALETTE.inkDeep, 0.54);
const BATTLE_COURT_TRAY_MID = withAlpha(PALETTE.bgIndigo, 0.30);
const BATTLE_COURT_TRAY_INNER = withAlpha(PALETTE.inkDeep, 0.28);
const BATTLE_COURT_TRAY_RIM = withAlpha(PALETTE.borderSubtle, 0.24);

const BATTLE_DAIS_FLOOR_FILL = withAlpha(PALETTE.inkDeep, 0.24);
const BATTLE_DAIS_OUTER_RING = withAlpha(PALETTE.borderSubtle, 0.44);
const BATTLE_DAIS_INNER_RING = withAlpha(PALETTE.borderSubtle, 0.26);
const BATTLE_DAIS_NOTCH_STROKE = withAlpha(PALETTE.borderStrong, 0.34);
const BATTLE_DAIS_ALLY_RIM = withAlpha(PALETTE.allyTeal, 0.12);
const BATTLE_DAIS_FOE_RIM = withAlpha(PALETTE.foeOchre, 0.12);

type MutableBattleStageAtmosphereParams = {
  -readonly [K in keyof BattleStageAtmosphereParams]: BattleStageAtmosphereParams[K];
};

const BATTLE_DAIS_ATMOSPHERE_SCRATCH: MutableBattleStageAtmosphereParams = {
  floor: 1,
  width: VIEWPORT.width,
  height: VIEWPORT.height,
  daisCx: 605,
  daisCy: 356,
  outerRx: 330,
  outerRy: 62,
  innerRx: 278,
  innerRy: 49,
  elapsedSec: 0,
  reducedMotion: false,
  reducedStimulus: false,
  isBoss: false,
};

const BATTLE_BOSS_ALTAR_CREST = withAlpha(PALETTE.amberMuted, 0.28);
const BATTLE_BOSS_ALTAR_PHASE2 = withAlpha(PALETTE.amberPrimary, 0.22);
const BATTLE_BOSS_ALTAR_PHASE2_INNER = withAlpha(PALETTE.amberPrimary, 0.14);
const BATTLE_BOSS_ALTAR_CHARGE_HALO = withAlpha(PALETTE.dangerCoral, 0.14);

const PLINTH_FRONT_CONTACT_SHADOW = withAlpha(PALETTE.inkDeep, 0.42);
const PLINTH_SHADOW_FRONT = withAlpha(PALETTE.bgAbyss, 0.76);
const PLINTH_SHADOW_BACK = withAlpha(PALETTE.bgAbyss, 0.58);
const PLINTH_SHADOW_FAINTED = withAlpha(PALETTE.bgAbyss, 0.54);
const PLINTH_FACE_FRONT = withAlpha(PALETTE.bgPanel, 0.95);
const PLINTH_FACE_BACK = withAlpha(PALETTE.bgPanel, 0.80);
const PLINTH_FACE_FAINTED = withAlpha(PALETTE.bgIndigo, 0.80);
const PLINTH_BORDER_FAINTED = withAlpha(PALETTE.borderSubtle, 0.55);
const PLINTH_CRACK_INK = withAlpha(PALETTE.inkDeep, 0.55);
const PLINTH_CRACK_HIGHLIGHT = withAlpha(PALETTE.borderStrong, 0.35);

const PLINTH_ALLY_BORDER_FRONT = withAlpha(PALETTE.allyTeal, 0.94);
const PLINTH_ALLY_BORDER_BACK = withAlpha(PALETTE.allyTeal, 0.54);
const PLINTH_ALLY_INNER_FRONT = withAlpha(PALETTE.jadeMid, 0.66);
const PLINTH_ALLY_INNER_BACK = withAlpha(PALETTE.jadeMid, 0.36);
const PLINTH_ALLY_CHEVRON = withAlpha(PALETTE.allyTeal, 0.90);

const PLINTH_BOSS_AURA = withAlpha(PALETTE.amberPrimary, 0.42);
const PLINTH_BOSS_BORDER_FRONT = withAlpha(PALETTE.amberBright, 0.95);
const PLINTH_BOSS_BORDER_BACK = withAlpha(PALETTE.amberBright, 0.56);
const PLINTH_FOE_BORDER_FRONT = withAlpha(PALETTE.foeOchre, 0.94);
const PLINTH_FOE_BORDER_BACK = withAlpha(PALETTE.foeOchre, 0.52);
const PLINTH_FOE_INNER_FRONT = withAlpha(PALETTE.foeOchre, 0.58);
const PLINTH_FOE_INNER_BACK = withAlpha(PALETTE.foeOchre, 0.30);

const FACTION_RIM_ALLY_OUTER_FRONT = withAlpha(PALETTE.allyTeal, 0.13);
const FACTION_RIM_ALLY_OUTER_BACK = withAlpha(PALETTE.allyTeal, 0.09);
const FACTION_RIM_ALLY_CORE_FRONT = withAlpha(PALETTE.jadeBright, 0.08);
const FACTION_RIM_ALLY_CORE_BACK = withAlpha(PALETTE.jadeBright, 0.05);
const FACTION_RIM_FOE_OUTER_FRONT = withAlpha(PALETTE.foeOchre, 0.14);
const FACTION_RIM_FOE_OUTER_BACK = withAlpha(PALETTE.foeOchre, 0.09);
const FACTION_RIM_FOE_CORE_FRONT = withAlpha(PALETTE.amberPrimary, 0.09);
const FACTION_RIM_FOE_CORE_BACK = withAlpha(PALETTE.amberPrimary, 0.05);

const ENCOUNTER_FLOOR_RING_NORMAL_CUSHION = withAlpha(PALETTE.foeOchre, 0.12);
const ENCOUNTER_FLOOR_RING_NORMAL_STROKE = withAlpha(PALETTE.foeOchre, 0.78);

function safeSetLineDash(
  ctx: CanvasRenderingContext2D | null | undefined,
  segments: number[],
): void {
  if (ctx == null) {
    return;
  }
  try {
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash(segments);
    }
  } catch {
    // Degrade cleanly on minimal or throwing canvas mocks so finally blocks always restore ctx.
  }
}

export function traceEllipseSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  ctx.beginPath();
  if (
    rx <= 0 ||
    ry <= 0 ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(rx) ||
    !Number.isFinite(ry)
  ) {
    return;
  }
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    return;
  }
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
  } finally {
    ctx.restore();
  }
}

export function traceEllipticalArcSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngle: number,
  endAngle: number,
): void {
  ctx.beginPath();
  if (
    rx <= 0 ||
    ry <= 0 ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(rx) ||
    !Number.isFinite(ry) ||
    !Number.isFinite(startAngle) ||
    !Number.isFinite(endAngle)
  ) {
    return;
  }
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, rx, ry, 0, startAngle, endAngle);
    return;
  }
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.arc(0, 0, 1, startAngle, endAngle);
  } finally {
    ctx.restore();
  }
}

function isBattleUnitObject(u: unknown): u is UnitView {
  return u != null && typeof u === 'object' && !Array.isArray(u);
}

function normalizeBossStage(
  bossStage: BattleView['bossStage'] | null | undefined,
): NonNullable<BattleView['bossStage']> | null {
  return bossStage != null && typeof bossStage === 'object' && !Array.isArray(bossStage)
    ? bossStage
    : null;
}

function getFiniteGlobalAlpha(ctx: CanvasRenderingContext2D): number {
  return typeof ctx.globalAlpha === 'number' && Number.isFinite(ctx.globalAlpha)
    ? clamp(ctx.globalAlpha, 0, 1)
    : 1;
}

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

function resolveBattleUnits(battle: BattleView, cacheResult = true): ResolvedBattleUnits {
  if (lastResolvedBattleRef === battle && lastResolvedBattleUnits !== null) {
    return lastResolvedBattleUnits;
  }
  const battleAllies = Array.isArray(battle.allies) ? battle.allies : EMPTY_UNIT_VIEW_ARRAY;
  const battleFoes = Array.isArray(battle.foes) ? battle.foes : EMPTY_UNIT_VIEW_ARRAY;
  const allies: PositionedBattleUnit[] = [];
  const frontAllyIdx = resolveBattleFrontAllyIndex(battleAllies);

  let allyBackIdx = 0;
  for (let i = 0; i < battleAllies.length; i += 1) {
    const unit = battleAllies[i];
    if (!isBattleUnitObject(unit)) {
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
  const activeLivingFoeIdx = battleFoes.findIndex(
    (u) => isBattleUnitObject(u) && u.isActive === true && Number.isFinite(u.hp) && u.hp > 0,
  );
  const frontLivingFoeIdx = battleFoes.findIndex(
    (u) => isBattleUnitObject(u) && u.row === 'front' && Number.isFinite(u.hp) && u.hp > 0,
  );
  const anyLivingFoeIdx = battleFoes.findIndex(
    (u) => isBattleUnitObject(u) && Number.isFinite(u.hp) && u.hp > 0,
  );
  const activeFoeIdx = battleFoes.findIndex((u) => isBattleUnitObject(u) && u.isActive === true);
  const frontFoeIdx =
    activeLivingFoeIdx >= 0
      ? activeLivingFoeIdx
      : frontLivingFoeIdx >= 0
        ? frontLivingFoeIdx
        : anyLivingFoeIdx >= 0
          ? anyLivingFoeIdx
          : activeFoeIdx >= 0
            ? activeFoeIdx
            : battleFoes.findIndex((u) => isBattleUnitObject(u));

  let primaryFoe: UnitView | null = null;
  let foeBackIdx = 0;
  for (let i = 0; i < battleFoes.length; i += 1) {
    const unit = battleFoes[i];
    if (!isBattleUnitObject(unit)) {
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

function drawFaintedPlinthCrackSeal(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  isFront: boolean,
): void {
  const x0 = cx - rx * 0.46;
  const y0 = cy - ry * 0.42;
  const x1 = cx - rx * 0.08;
  const y1 = cy + ry * 0.05;
  const x2 = cx + rx * 0.14;
  const y2 = cy - ry * 0.06;
  const x3 = cx + rx * 0.48;
  const y3 = cy + ry * 0.42;
  const bx = cx - rx * 0.24;
  const by = cy + ry * 0.40;

  // Weathered moonlit bevel along the upper lip of the fissure
  ctx.strokeStyle = PLINTH_CRACK_HIGHLIGHT;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0, y0 - 1);
  ctx.lineTo(x1, y1 - 1);
  ctx.lineTo(x2, y2 - 1);
  ctx.lineTo(x3, y3 - 1);
  ctx.moveTo(x1, y1 - 1);
  ctx.lineTo(bx, by - 1);
  ctx.stroke();

  // Deep cracked-ink diagonal seal across the extinguished stele face
  ctx.strokeStyle = PLINTH_CRACK_INK;
  ctx.lineWidth = isFront ? 1.9 : 1.5;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.moveTo(x1, y1);
  ctx.lineTo(bx, by);
  ctx.stroke();
}

function drawOctagonalPlinth(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  isFront: boolean,
  isFainted = false,
): void {
  const chamferX = rx * 0.56;
  const chamferY = ry * 0.56;

  ctx.save();
  try {
    // Deeper grounded ink contact shadow ellipse anchors living foreground units
    if (isFront && !isFainted) {
      traceEllipseSafe(ctx, cx, cy + 7, rx * 1.16, ry * 1.24);
      ctx.fillStyle = PLINTH_FRONT_CONTACT_SHADOW;
      ctx.fill();
    }

    // Cast stone shadow (tighter for back-row & fainted steles to reinforce front/back depth)
    if (isFainted) {
      traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 1.04, 1.06, 4);
      ctx.fillStyle = PLINTH_SHADOW_FAINTED;
    } else if (isFront) {
      traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 1.09, 1.14, 6);
      ctx.fillStyle = PLINTH_SHADOW_FRONT;
    } else {
      traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 1.03, 1.06, 4);
      ctx.fillStyle = PLINTH_SHADOW_BACK;
    }
    ctx.fill();

    // Carved stone base thickness
    traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 1, 1, isFainted ? 3 : isFront ? 4.5 : 3.5);
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();

    // Top face
    traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 1, 1, 0);
    ctx.fillStyle = isFainted
      ? PLINTH_FACE_FAINTED
      : isFront
        ? PLINTH_FACE_FRONT
        : PLINTH_FACE_BACK;
    ctx.fill();
    ctx.strokeStyle = isFainted
      ? PLINTH_BORDER_FAINTED
      : isFront
        ? PLINTH_ALLY_BORDER_FRONT
        : PLINTH_ALLY_BORDER_BACK;
    ctx.lineWidth = isFainted ? (isFront ? 1.5 : 1.15) : isFront ? 2.1 : 1.3;
    ctx.stroke();

    if (isFainted) {
      // Lights-out weathered stele: omit active jade ring & chevron, carve cracked-ink seal
      drawFaintedPlinthCrackSeal(ctx, cx, cy, rx, ry, isFront);
    } else {
      // Inner carved jade ring
      traceOctagon(ctx, cx, cy, rx, ry, chamferX, chamferY, 0.76, 0.74, 0);
      ctx.strokeStyle = isFront ? PLINTH_ALLY_INNER_FRONT : PLINTH_ALLY_INNER_BACK;
      ctx.lineWidth = isFront ? 1.1 : 0.9;
      ctx.stroke();

      // Subtle ally chevron marker on front rim for shape redundancy
      if (isFront) {
        ctx.fillStyle = PLINTH_ALLY_CHEVRON;
        ctx.beginPath();
        ctx.moveTo(cx, cy + ry - 2);
        ctx.lineTo(cx + 6, cy + ry - 8);
        ctx.lineTo(cx - 6, cy + ry - 8);
        ctx.closePath();
        ctx.fill();
      }
    }
  } finally {
    ctx.restore();
  }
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
  isFainted = false,
): void {
  ctx.save();
  try {
    // Deeper grounded ink contact shadow ellipse anchors living foreground units
    if (isFront && !isFainted) {
      traceEllipseSafe(ctx, cx, cy + 7, rx * 1.12, ry * 1.24);
      ctx.fillStyle = PLINTH_FRONT_CONTACT_SHADOW;
      ctx.fill();
    }

    // Cast stone shadow (tighter for back-row & fainted steles to reinforce front/back depth)
    if (isFainted) {
      traceDiamond(ctx, cx, cy, rx, ry, 1.05, 1.07, 4);
      ctx.fillStyle = PLINTH_SHADOW_FAINTED;
    } else if (isFront) {
      traceDiamond(ctx, cx, cy, rx, ry, 1.11, 1.16, 6);
      ctx.fillStyle = PLINTH_SHADOW_FRONT;
    } else {
      traceDiamond(ctx, cx, cy, rx, ry, 1.04, 1.07, 4);
      ctx.fillStyle = PLINTH_SHADOW_BACK;
    }
    ctx.fill();

    // Boss aura ring (living boss only; omitted when fainted)
    if (isBoss && !isFainted) {
      traceDiamond(ctx, cx, cy, rx, ry, 1.16, 1.18, 0);
      ctx.strokeStyle = PLINTH_BOSS_AURA;
      ctx.lineWidth = 1.5;
      safeSetLineDash(ctx, DASH_RETICLE_WIDE);
      try {
        ctx.stroke();
      } finally {
        safeSetLineDash(ctx, DASH_EMPTY);
      }
    }

    // Stone base thickness
    traceDiamond(ctx, cx, cy, rx, ry, 1, 1, isFainted ? 3 : isFront ? 4.5 : 3.5);
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();

    // Top face
    traceDiamond(ctx, cx, cy, rx, ry, 1, 1, 0);
    ctx.fillStyle = isFainted
      ? PLINTH_FACE_FAINTED
      : isFront
        ? PLINTH_FACE_FRONT
        : PLINTH_FACE_BACK;
    ctx.fill();
    ctx.strokeStyle = isFainted
      ? PLINTH_BORDER_FAINTED
      : isFront
        ? isBoss
          ? PLINTH_BOSS_BORDER_FRONT
          : PLINTH_FOE_BORDER_FRONT
        : isBoss
          ? PLINTH_BOSS_BORDER_BACK
          : PLINTH_FOE_BORDER_BACK;
    ctx.lineWidth = isFainted ? (isFront ? 1.5 : 1.15) : isFront ? 2.1 : 1.3;
    ctx.stroke();

    if (isFainted) {
      // Lights-out weathered stele: omit active facet ring, carve cracked-ink diagonal seal
      drawFaintedPlinthCrackSeal(ctx, cx, cy, rx, ry, isFront);
    } else {
      // Inner carved facet
      traceDiamond(ctx, cx, cy, rx, ry, 0.72, 0.7, 0);
      ctx.strokeStyle = isFront ? PLINTH_FOE_INNER_FRONT : PLINTH_FOE_INNER_BACK;
      ctx.lineWidth = isFront ? 1.1 : 0.9;
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }
}

function drawBattleDuelingDais(
  ctx: CanvasRenderingContext2D,
  battle: BattleView,
  animTimeSec: number,
  floor: number,
  stageWidth: number,
  stageHeight: number,
  reducedMotion: boolean,
  reducedStimulus: boolean,
): void {
  const cx = 605;
  const cy = 356;
  const rx = 330;
  const ry = 62;
  const innerRx = 278;
  const innerRy = 49;
  const calmMode = reducedMotion || reducedStimulus;
  const bossStage = normalizeBossStage(battle.bossStage);

  ctx.save();
  try {
    // 1. Twin-ring carved stone dueling dais grounded on the mid-ground horizon tray
    traceEllipseSafe(ctx, cx, cy, rx, ry);
    ctx.fillStyle = BATTLE_DAIS_FLOOR_FILL;
    ctx.fill();

    // 1b. Floor-specific procedural architectural atmosphere & ambient rim depth (strictly beneath twin stone rings & units)
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.floor = floor;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.width = stageWidth;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.height = stageHeight;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.daisCx = cx;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.daisCy = cy;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.outerRx = rx;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.outerRy = ry;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.innerRx = innerRx;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.innerRy = innerRy;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.elapsedSec = animTimeSec;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.reducedMotion = reducedMotion;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.reducedStimulus = reducedStimulus;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.isBoss = bossStage !== null;
    const preAtmoAlpha = getFiniteGlobalAlpha(ctx);
    try {
      drawFloorBattleDaisAtmosphere(ctx, BATTLE_DAIS_ATMOSPHERE_SCRATCH);
    } finally {
      try {
        ctx.globalAlpha = preAtmoAlpha;
      } catch {
        // Degrade cleanly on read-only/throwing canvas mocks.
      }
    }

    traceEllipseSafe(ctx, cx, cy, rx, ry);
    ctx.strokeStyle = BATTLE_DAIS_OUTER_RING;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    traceEllipseSafe(ctx, cx, cy, innerRx, innerRy);
    ctx.strokeStyle = BATTLE_DAIS_INNER_RING;
    ctx.lineWidth = 1;
    ctx.stroke();

    // 4 cardinal architectural stone notch ticks linking outer & inner court rings
    ctx.strokeStyle = BATTLE_DAIS_NOTCH_STROKE;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry - 4);
    ctx.lineTo(cx, cy - innerRy + 2);
    ctx.moveTo(cx, cy + innerRy - 2);
    ctx.lineTo(cx, cy + ry + 4);
    ctx.moveTo(cx - rx - 7, cy);
    ctx.lineTo(cx - innerRx + 4, cy);
    ctx.moveTo(cx + innerRx - 4, cy);
    ctx.lineTo(cx + rx + 7, cy);
    ctx.stroke();

    // Restrained left-ally (allyTeal@0.12) & right-foe (foeOchre@0.12) side-rim floor accents
    traceEllipticalArcSafe(ctx, cx, cy, rx - 4, ry - 1.5, Math.PI * 0.72, Math.PI * 1.28);
    ctx.strokeStyle = BATTLE_DAIS_ALLY_RIM;
    ctx.lineWidth = 3.2;
    ctx.stroke();

    traceEllipticalArcSafe(ctx, cx, cy, rx - 4, ry - 1.5, -Math.PI * 0.28, Math.PI * 0.28);
    ctx.strokeStyle = BATTLE_DAIS_FOE_RIM;
    ctx.lineWidth = 3.2;
    ctx.stroke();

    // 2. Boss ancient-altar outer diamond-crest floor inscription beneath units
    if (bossStage !== null) {
      // Phase I calm base ancient-altar diamond crest
      traceDiamond(ctx, cx, cy, 368, 76, 1, 1, 0);
      ctx.strokeStyle = BATTLE_BOSS_ALTAR_CREST;
      ctx.lineWidth = 1.35;
      ctx.stroke();

      // Subtle cardinal altar vertex brackets
      ctx.beginPath();
      ctx.moveTo(cx - 8, cy - 76);
      ctx.lineTo(cx + 8, cy - 76);
      ctx.moveTo(cx - 8, cy + 76);
      ctx.lineTo(cx + 8, cy + 76);
      ctx.moveTo(cx - 374, cy);
      ctx.lineTo(cx - 362, cy);
      ctx.moveTo(cx + 362, cy);
      ctx.lineTo(cx + 374, cy);
      ctx.stroke();

      // Phase II+ outer double-diamond altar engraving
      if ((bossStage.phase ?? 1) >= 2) {
        traceDiamond(ctx, cx, cy, 396, 84, 1, 1, 0);
        ctx.strokeStyle = BATTLE_BOSS_ALTAR_PHASE2;
        ctx.lineWidth = 1.3;
        ctx.stroke();

        traceDiamond(ctx, cx, cy, 344, 69, 1, 1, 0);
        ctx.strokeStyle = BATTLE_BOSS_ALTAR_PHASE2_INNER;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Active boss charge: low-frequency dangerCoral outer warning halo (<= 0.14 alpha; static in calm mode)
      const bossAlive =
        bossStage.hp === undefined ||
        (typeof bossStage.hp === 'number' && Number.isFinite(bossStage.hp) && bossStage.hp > 0);
      if (bossAlive && bossStage.charge != null) {
        const safeTime = Number.isFinite(animTimeSec) ? animTimeSec : 0;
        const chargeAlphaScale = calmMode
          ? 1
          : 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(safeTime * 2.2));
        const baseAlpha = getFiniteGlobalAlpha(ctx);
        ctx.save();
        try {
          ctx.globalAlpha = baseAlpha * chargeAlphaScale;
          traceDiamond(ctx, cx, cy, 412, 88, 1, 1, 0);
          ctx.strokeStyle = BATTLE_BOSS_ALTAR_CHARGE_HALO;
          ctx.lineWidth = 3.6;
          ctx.stroke();

          traceEllipseSafe(ctx, cx, cy, rx + 12, ry + 4);
          ctx.strokeStyle = BATTLE_BOSS_ALTAR_CHARGE_HALO;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        } finally {
          ctx.globalAlpha = baseAlpha;
          ctx.restore();
        }
      }
    }
  } finally {
    ctx.restore();
  }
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
  private readonly haloTextAtlas = new HaloTextAtlas();
  private bufferedBattleEntranceAction: BufferedBattleEntranceAction | null = null;
  private battleEntranceSameFrameSkipMode: 'none' | 'normal' | 'boss' = 'none';
  private battleTurnCadenceRemainingSec = 0;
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
  private readonly vmSource: UiViewModelSource;

  private runState: RunState | null;
  private currentVm: UiViewModel;
  private lastDungeonSource: UiViewModel['dungeon'] | null = null;
  private lastFloorThemeSource: FloorThemeRuntimeState | undefined = undefined;
  private lastSecretRoomsSource: readonly SecretRoomNode[] | undefined = undefined;
  private stageDungeonView: DungeonRenderView;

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
  private readonly scratchLastActorDelayMsByUid = new Map<string, number>();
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
  private battleTargetLockWhisper: string | null = null;
  private readonly foeTrailHpByUid = new Map<string, number>();
  private battleOutroView: BattleView | null = null;
  private battleOutroRemainingSec = 0;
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
  private preRunBestFloor: number | null = null;
  private preRunUnlockedRelicIds: readonly string[] | null = null;
  private preRunUnboundStarterIds: readonly string[] = [];
  private saveNotice: SaveNoticeView | null = null;
  private hasSavedProgress = false;
  private saveWriteFailed = false;
  private runSaveDirty = false;
  private pendingRunSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private metaSaveDirty = false;
  private pendingMetaSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private audioPrefsDirty = false;
  private pendingAudioPrefsTimer: ReturnType<typeof setTimeout> | null = null;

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
  private gpuWarmupBlitCompleted = false;
  private battleVfxPrewarmed = false;
  private battleSurfacePrewarmAttempted = false;
  private lastFlushedBattleCombatantSig = '';
  private prewarmedFloorTag = '';
  private fontAtlasPrewarmed = false;
  private deferredFloorPrewarmRafId: number | null = null;
  private deferredFloorPrewarmRafGen = 0;
  private pendingGpuWarmupStage = 0;
  private pendingCodexButtonPosResolve = false;
  private deferredWarmupStarveTicks = 0;
  private deferredWarmupPauseFrames = 0;
  private settlementBackdropCanvas: HTMLCanvasElement | null = null;
  private settlementBackdropKey = '';
  private hasActiveFoeTrail = false;
  private readonly foeTrailToneByUid = new Map<string, 'corrode' | 'hit'>();
  private readonly railSpriteCache = new Map<string, HTMLCanvasElement>();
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
  }

  private clearBufferedAndArmBossSkipGuard(): void {
    this.bufferedBattleEntranceAction = null;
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

  private getBattleTurnSameActionBufferTailSec(): number {
    return this.reducedMotion === true
      ? BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_REDUCED_SEC
      : BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC;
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
      (this.battleTurnCadenceStateKey !== null && currentKey !== this.battleTurnCadenceStateKey)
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
    this.battleTurnCadenceRemainingSec = this.getBattleTurnCadenceSec();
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
    if (resetCadence) {
      this.battleTurnCadenceRemainingSec = 0;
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
    this.dismissActiveBattleEntranceOnAction(false);
    this.syncBattleTurnCadenceStateValidity();
    this.hud?.clearSkillInspect?.();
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
      const inSameActionBufferTail =
        this.battleTurnCadenceRemainingSec <=
        this.getBattleTurnSameActionBufferTailSec() + 1e-6;
      if (
        this.deferredBattleTurnAction == null &&
        isSameBattleTurnAction(action, this.lastDispatchedBattleTurnAction) &&
        (isDuplicateSwitchBounce ||
          (!inSameActionBufferTail && (!actorSubstituted || isConsumedPactBounce)))
      ) {
        // Absorb accidental duplicate bounce inside the guard window so double-tap / double-click
        // never auto-replays a surprise 2nd attack or burns a 2nd scarce pact attempt, while still
        // buffering intentional follow-up presses in the final pre-ready tail before cadence unlock.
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
        this.persistRun === true &&
        this.cleanedUp !== true &&
        this.runState != null &&
        this.runState.phase === 'explore' &&
        typeof this.scheduleDebouncedRunSave === 'function'
      ) {
        this.scheduleDebouncedRunSave();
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
    if (trapMode !== false && Array.isArray(dungeon.traps)) {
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
      const allowedDestEncounterId =
        typeof this.exploreAutoWalkDestEncounterId === 'string' &&
        this.exploreAutoWalkDestEncounterId.length > 0
          ? this.exploreAutoWalkDestEncounterId
          : null;
      for (let i = 0; i < dungeon.encounters.length; i += 1) {
        const enc = dungeon.encounters[i];
        if (
          enc != null &&
          enc.resolved !== true &&
          enc.pos != null &&
          enc.pos.x === nextX &&
          enc.pos.y === nextY &&
          hasVisibleMask &&
          dungeon.visible[idx] === true
        ) {
          if (getExploreEncounterDisengageGraceSteps(enc) >= 2) {
            continue;
          }
          if (
            !isFinalStep ||
            allowedDestEncounterId === null ||
            typeof enc.id !== 'string' ||
            enc.id !== allowedDestEncounterId
          ) {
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
      const currentCorrodeTurn = resolveExploreCorrodeTideCurrentTurn(corrodeTide, floorThemeTurn);
      const nextArrivalTurn =
        currentCorrodeTurn !== null && Number.isSafeInteger(currentCorrodeTurn + 1)
          ? currentCorrodeTurn + 1
          : null;
      const allowedSurgeTurn =
        typeof this.exploreAutoWalkAllowedSurgeTurn === 'number' &&
        Number.isSafeInteger(this.exploreAutoWalkAllowedSurgeTurn) &&
        this.exploreAutoWalkAllowedSurgeTurn >= 0
          ? this.exploreAutoWalkAllowedSurgeTurn
          : null;
      if (!isFinalStep || allowedSurgeTurn === null || nextArrivalTurn !== allowedSurgeTurn) {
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
      this.clearBufferedAndArmBossSkipGuard();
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
      this.currentVm.battle,
    );
    if (clickedFoeSlotIdx !== null) {
      this.selectBattleTarget(clickedFoeSlotIdx);
    }
  };

  private readonly handlePageHide = (): void => {
    this.flushPendingAudioPreferences();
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
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
      this.clearHeldMovement();
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
      this.clearBattleStageHover();
      this.stageSwitchLockRemainingSec = 0;
      if (!this.isPreview) {
        this.flushPendingAudioPreferences();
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
          this.battleOutroHideFoePlate ? (this.battleOutroNonStagedPact ? 0.46 : 0.62) : 0.42,
        );
      }
    } else if (
      this.reducedStimulus &&
      Number.isFinite(this.battleOutroRemainingSec) &&
      this.battleOutroRemainingSec > 0
    ) {
      this.battleOutroRemainingSec = Math.min(
        this.battleOutroRemainingSec,
        this.battleOutroHideFoePlate ? (this.battleOutroNonStagedPact ? 0.64 : 0.96) : 0.56,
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

      this.vmSource = createLiveViewModelSource(
        () => {
          if (this.runState === null) {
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

    this.seedKnownChasingEncountersFromState(this.runState);
    this.seedKnownRelicSynergyThresholdsFromState(this.runState);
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
      this.stageTexture !== null ||
      this.stageCtx !== null ||
      this.usingDirectGameCanvas === true ||
      this.rendererClearsBeforeRender === false ||
      this.directCanvasTarget !== null
    ) {
      this.handleSceneShutdown();
    }
    this.cleanedUp = false;
    this.sceneCreated = true;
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
    this.pendingGpuWarmupStage = 0;
    this.gpuWarmupBlitCompleted = false;
    this.battleVfxPrewarmed = false;
    this.battleSurfacePrewarmAttempted = false;
    this.lastFlushedBattleCombatantSig = '';
    this.pendingCodexButtonPosResolve = false;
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
          if (this.isBaseCampBlocking()) {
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
          if (this.isBaseCampBlocking()) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.handleLockedBattleEntranceBufferedAction({ kind: 'skill', skillIndex });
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
            const skillAction: BufferedBattleEntranceAction = { kind: 'skill', skillIndex };
            if (this.tryHandleSameFrameEntranceBattleAction(skillAction)) {
              return;
            }
            this.dispatchOrDeferInteractiveBattleAction(skillAction);
          }
        },
        onCycleTarget: () => {
          this.unlockAudioIfNeeded();
          if (this.isBaseCampBlocking()) {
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
            if (!wasEntranceLocked && this.tryHandleSameFrameEntranceBattleAction({ kind: 'tab' })) {
              return;
            }
            this.cycleBattleTarget(wasEntranceLocked);
          }
        },
        onAttemptPact: () => {
          this.unlockAudioIfNeeded();
          if (this.isBaseCampBlocking()) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.handleLockedBattleEntranceBufferedAction({ kind: 'pact' });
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
            if (this.tryHandleSameFrameEntranceBattleAction({ kind: 'pact' })) {
              return;
            }
            this.dispatchOrDeferInteractiveBattleAction({ kind: 'pact' });
          }
        },
        onFlee: () => {
          this.unlockAudioIfNeeded();
          if (this.isBaseCampBlocking()) {
            return;
          }
          if (this.isBattleEntranceInputLocked()) {
            this.handleLockedBattleEntranceBufferedAction({ kind: 'flee' });
            return;
          }
          if (!this.isPreview && !this.isAnyModalOrPendingChoiceOpen()) {
            if (this.tryHandleSameFrameEntranceBattleAction({ kind: 'flee' })) {
              return;
            }
            this.dismissActiveBattleEntranceOnAction(false);
            this.clearDeferredBattleTurnAction(true);
            this.dispatch({ type: 'flee' });
          }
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
          }
        },
        onCancel: () => {
          this.audio?.playCue?.('ui-click', { variant: 'focus' });
          this.stageDirty = true;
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
    this.cachedCodexButtonPos = null;
    if (this.shouldSliceBootPrewarm()) {
      this.pendingCodexButtonPosResolve = true;
    } else {
      this.pendingCodexButtonPosResolve = false;
      this.resolveCodexButtonCanvasPos();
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
    const railKey = `${spec.speciesId}|${spec.clan}|${spec.element}|${railFacing}`;
    if (this.railSpriteCache.has(railKey) || this.railSpriteCache.size >= 32) {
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
          this.railSpriteCache.set(railKey, badgeCanvas);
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
    while (index < total && processed < maxSpecs) {
      const spec = specs[index];
      index += 1;
      if (!spec) {
        continue;
      }
      processed += 1;
      const key = this.buildStageCreaturePrewarmKey(spec);
      if (this.stageCtx == null || !hasStageKeys || !this.prewarmedStageCreatureKeys.has(key)) {
        uncachedForCtx.push(spec);
      }
      this.prewarmSingleRailSprite(spec);
    }
    this.pendingFloorPrewarmIndex = index;
    if (uncachedForCtx.length > 0) {
      prewarmCreatureRenderer(uncachedForCtx, [42, 64, 84, 128], this.stageCtx ?? undefined);
      this.recordPrewarmedStageCreatureKeys(uncachedForCtx);
    }
    if (index >= total) {
      this.pendingFloorPrewarmSpecs = [];
      this.pendingFloorPrewarmIndex = 0;
    }
    return processed;
  }

  private buildBattleCombatantPrewarmSig(state: RunState): string {
    const battle = state?.battle;
    if (battle == null || !Array.isArray(battle.enemies)) {
      return '';
    }
    let sig = '';
    if (Array.isArray(state.party?.members)) {
      const members = state.party.members;
      for (let i = 0; i < members.length; i += 1) {
        const member = members[i];
        if (member != null && typeof member.speciesId === 'string') {
          sig += member.speciesId;
        }
        sig += ',';
      }
    }
    sig += '|';
    const bossUid =
      typeof battle.bossState?.bossUid === 'string' ? battle.bossState.bossUid : null;
    const enemies = battle.enemies;
    for (let i = 0; i < enemies.length; i += 1) {
      const enemy = enemies[i];
      if (enemy != null) {
        const sp = typeof enemy.speciesId === 'string' ? enemy.speciesId : '';
        const el =
          typeof enemy.element === 'string' && isValidElementId(enemy.element)
            ? enemy.element
            : '';
        const isBoss =
          Boolean((enemy as { isBoss?: unknown }).isBoss) ||
          (battle.isBoss === true && (bossUid !== null ? enemy.uid === bossUid : i === 0));
        sig += `${sp}@${el}:${isBoss ? 1 : 0}`;
      }
      sig += ',';
    }
    return sig;
  }

  private flushPendingPrewarmForBattle(state: RunState): void {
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
    if (state?.battle == null || !Array.isArray(state.battle.enemies)) {
      return;
    }
    if (this.stageCtx != null) {
      this.lastFlushedBattleCombatantSig = this.buildBattleCombatantPrewarmSig(state);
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
    if (Array.isArray(state.party?.members)) {
      for (const member of state.party.members) {
        if (member != null) {
          addUrgent(member.speciesId, 'right', false);
        }
      }
    }
    const battle = state.battle;
    const bossUid = typeof battle.bossState?.bossUid === 'string' ? battle.bossState.bossUid : null;
    for (let i = 0; i < battle.enemies.length; i += 1) {
      const enemy = battle.enemies[i];
      if (enemy == null) {
        continue;
      }
      const isBoss =
        Boolean((enemy as { isBoss?: unknown }).isBoss) ||
        (battle.isBoss === true && (bossUid !== null ? enemy.uid === bossUid : i === 0));
      const el =
        typeof enemy.element === 'string' && isValidElementId(enemy.element)
          ? enemy.element
          : undefined;
      addUrgent(enemy.speciesId, 'left', isBoss, el);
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
      if (!this.fontAtlasPrewarmed && this.pendingGpuWarmupStage === 0) {
        this.pendingGpuWarmupStage = 1;
      }
      return;
    }

    this.pendingFloorPrewarmSpecs = [];
    this.pendingFloorPrewarmIndex = 0;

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
      if (this.hasActiveFoeTrail || this.foeTrailHpByUid.size > 0 || this.foeTrailToneByUid.size > 0) {
        this.foeTrailHpByUid.clear();
        this.foeTrailToneByUid.clear();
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
    if (entranceUpdated || Boolean(this.lastHudBattleEntranceSkipHintVisible)) {
      this.syncBattleEntranceSkipHint();
    }

    if (
      this.battleTurnCadenceRemainingSec > 0 ||
      this.deferredBattleTurnAction != null ||
      this.lastDispatchedBattleTurnAction != null ||
      this.lastDispatchedBattleActorUid != null ||
      this.lastDispatchedPactAttemptConsumed === true ||
      this.lastHudBattleCadenceLocked === true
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
          this.lastDispatchedBattleActorUid = null;
          this.lastDispatchedPactAttemptConsumed = false;
          if (
            this.deferredBattleTurnAction !== null &&
            !this.isBattleEntranceInputLocked()
          ) {
            this.flushDeferredBattleTurnAction();
          } else if (this.deferredBattleTurnAction === null) {
            this.battleTurnCadenceStateKey = null;
          }
          this.syncBattleCadenceVisual();
        } else {
          this.syncBattleCadenceVisual();
        }
      }
    }

    this.battleEntranceSameFrameSkipMode = 'none';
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
    if (shouldIdleRedrawStage(this.scratchIdleRedrawArgs)) {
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

    if (inBattleTransition || hasActiveVfx) {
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
    const hasPendingWarmup = pendingGpuStage > 0 || hasPendingRailSpecs;

    if (!hasPendingWarmup) {
      this.deferredWarmupStarveTicks = 0;
      const rawPauseFrames = this.deferredWarmupPauseFrames;
      if (typeof rawPauseFrames === 'number' && Number.isFinite(rawPauseFrames) && rawPauseFrames > 0) {
        this.deferredWarmupPauseFrames = Math.max(0, Math.floor(rawPauseFrames) - 1);
      } else {
        this.deferredWarmupPauseFrames = 0;
      }
      return;
    }

    if (this.shouldPauseDeferredWarmup(wasStageDirty, hasActiveVfx, entranceUpdated)) {
      this.deferredWarmupStarveTicks = 0;
      return;
    }

    if (!didRedraw) {
      this.deferredWarmupStarveTicks = 0;
      if (pendingGpuStage > 0) {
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
        if (pendingGpuStage > 0) {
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

  private scheduleDebouncedMetaSave(): void {
    this.metaSaveDirty = true;
    this.cancelPendingMetaSave();
    this.pendingMetaSaveTimer = setTimeout(() => {
      this.pendingMetaSaveTimer = null;
      if (!this.metaSaveDirty || this.cleanedUp || !this.persistMeta || this.metaProgress === null) {
        return;
      }
      this.metaSaveDirty = false;
      const metaWrite = saveMetaProgress(this.metaProgress, undefined, undefined, {
        content: CONTENT_PACK,
      });
      if (metaWrite.ok) {
        const wasFailed = this.saveWriteFailed;
        this.hasSavedProgress = true;
        this.saveWriteFailed = false;
        if (wasFailed) {
          this.saveNotice = null;
          this.refreshViewModel();
        }
      } else {
        this.saveWriteFailed = true;
        this.saveNotice = {
          tone: 'warn',
          text: SAVE_WRITE_FAILED_NOTICE_TEXT,
        };
        this.refreshViewModel();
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
          this.saveWriteFailed = true;
          this.saveNotice = {
            tone: 'warn',
            text: SAVE_WRITE_FAILED_NOTICE_TEXT,
          };
          this.refreshViewModel();
        }
        return;
      }
      const write = saveRunState(state, undefined, undefined, {
        preRunBaseline: this.getRunPreRunBaseline(),
      });
      if (write.ok) {
        const wasFailed = this.saveWriteFailed;
        this.hasSavedProgress = true;
        this.saveWriteFailed = false;
        if (wasFailed) {
          this.saveNotice = null;
          this.refreshViewModel();
        }
      } else {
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
    this.runSaveDirty = false;
    this.cancelPendingMetaSave();
    this.metaSaveDirty = false;
    if (this.isPreview || this.runState === null || (!this.persistRun && !this.persistMeta)) {
      return;
    }
    if (this.isBaseCampBlocking() || this.openBaseCampOnCreate) {
      return;
    }
    const state = this.runState;
    const isTerminal = state.phase === 'victory' || state.phase === 'gameover';
    let anyFailed = false;
    if (this.persistRun) {
      if (isTerminal) {
        if (!this.tryClearRunSave()) {
          anyFailed = true;
        }
      } else if (
        saveRunState(state, undefined, undefined, {
          preRunBaseline: this.getRunPreRunBaseline(),
        }).ok
      ) {
        this.hasSavedProgress = true;
      } else {
        anyFailed = true;
      }
    }
    if (this.persistMeta) {
      this.metaProgress = mergeMetaFromRun(this.metaProgress, state, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      if (saveMetaProgress(this.metaProgress, undefined, undefined, { content: CONTENT_PACK }).ok) {
        this.hasSavedProgress = true;
      } else {
        anyFailed = true;
      }
    }
    this.saveWriteFailed = anyFailed;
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
    this.runSaveDirty = false;
    this.cancelPendingMetaSave();
    this.metaSaveDirty = false;
    if (this.isPreview || this.runState === null) {
      return;
    }
    if (!this.persistRun && !this.persistMeta) {
      if (this.metaProtected || this.runProtected) {
        this.saveNotice = {
          tone: 'warn',
          text: this.metaProtected
            ? '▲ 原兽谱与局内原槽已保护 · 临时记录无法覆写本地存档'
            : '▲ 无法读取兽谱（局内原槽已保护）· 临时记录无法覆写',
        };
      } else {
        this.saveNotice = {
          tone: 'saved',
          text: '隔离试玩模式（?seed=/?fresh=1，不写本地存档）',
        };
      }
      this.refreshViewModel();
      return;
    }
    if (this.isBaseCampBlocking() || this.openBaseCampOnCreate) {
      if (this.persistMeta && this.metaProgress !== null) {
        const write = saveMetaProgress(this.metaProgress, undefined, undefined, {
          content: CONTENT_PACK,
        });
        if (write.ok) {
          this.hasSavedProgress = true;
          this.saveWriteFailed = false;
        } else {
          this.saveWriteFailed = true;
        }
      }
      this.refreshViewModel();
      return;
    }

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
    }
    if (this.persistMeta) {
      metaAttempted = true;
      this.metaProgress = mergeMetaFromRun(this.metaProgress, state, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      metaOk = saveMetaProgress(this.metaProgress, undefined, undefined, {
        content: CONTENT_PACK,
      }).ok;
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
    } else {
      this.saveWriteFailed = true;
      this.saveNotice = {
        tone: 'warn',
        text: SAVE_WRITE_FAILED_NOTICE_TEXT,
      };
    }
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
    const battleHudAlpha = entSnap != null && entSnap.active ? entSnap.hudAlpha : 1;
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
    const clearCachedOnExit = hudVm.phase !== 'battle' && this.cachedSynergyHudInBattle;
    const layoutChanged = this.markSynergyHudBoundsDirtyIfLayoutChanged(
      hudVm,
      battleHudAlpha,
      clearCachedOnExit,
    );
    if (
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
    if (typeof this.vfx?.skipBossIntro === 'function') {
      this.vfx.skipBossIntro();
    }
    this.syncBattleEntranceSkipHint();
    this.armDeferredWarmupPauseFrames(1);
    if (redrawNow || this.lastSyncedBattleHudAlpha < 1) {
      this.syncHudPresentation();
    }
    this.flushPendingBattleStartFeedback();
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
    this.currentVm = this.readSnapshot();
    if (this.currentVm.phase !== 'battle') {
      this.pactConditionBlockedBinding = null;
      this.pactConditionBlockedTargetUid = null;
      this.pactFailedWhisperMode = 'none';
      this.battleTargetLockWhisper = null;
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
      const entSnap =
        typeof this.battleEntrance?.getSnapshot === 'function'
          ? this.battleEntrance.getSnapshot()
          : null;
      const deferDuringExploreEntrance =
        this.isLiveRafLoopRunning() &&
        this.currentVm?.phase === 'battle' &&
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
    if (this.currentVm.phase !== 'battle' || this.isAnyModalOrPendingChoiceOpen()) {
      this.clearBufferedBattleEntranceAction();
      this.clearDeferredBattleTurnAction(true);
    }
    this.syncBattleCadenceVisual();
    if (!this.canInteractWithExploreStage()) {
      this.clearExploreAutoWalkPath();
      this.clearExploreHoverPreview();
    }
    const forceInitialModalSync = !this.modalsInitialSynced;
    const nextShrineOffer = this.currentVm.shrineOffer ?? null;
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
    const rawSanctuaryPrompt = this.currentVm.sanctuaryPrompt ?? null;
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
    const rawPendingVault = this.currentVm.pendingVault ?? null;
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
    const rawAltarOffer = this.currentVm.altarOffer ?? null;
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
      if (
        this.settlementOverlay != null &&
        (forceInitialModalSync ||
          typeof this.settlementOverlay.isOpen !== 'function' ||
          this.settlementOverlay.isOpen())
      ) {
        this.settlementOverlay.update(null, this.currentVm.codex, this.isPreview, {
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
      const nextSettlement = this.currentVm.settlement;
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
          this.currentVm.codex,
          this.isPreview,
          {
            reducedMotion: this.reducedMotion,
            ...(unlockNoticeTitles !== undefined ? { unlockNoticeTitles } : {}),
          },
        );
      }
    }
    this.modalsInitialSynced = true;
    if (this.codexModal?.isOpen()) {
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
        this.saveWriteFailed = false;
      } else {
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
    this.hud?.clearSkillInspect?.();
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
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
    const nextEliteTrialOffer = this.currentVm.eliteTrialOffer ?? null;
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
      this.eliteTrialModal?.update(effectiveEliteOffer);
    }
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
      this.saveWriteFailed = false;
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

  private commitOnboardingFunnel(next: OnboardingFunnelState): void {
    if (!this.canTrackOnboardingFunnel()) {
      return;
    }
    if (next !== this.onboardingFunnel) {
      this.onboardingFunnel = next;
      // Optional local telemetry: never set `this.saveWriteFailed` on funnel storage failure.
      saveOnboardingFunnel(next);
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
    this.clearBattleBackdropCache();
    this.pendingBattleBackdropPrebake = false;
    this.cancelPendingMetaSave();
    this.metaSaveDirty = false;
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

    if (
      !wasAwaitingBaseCampEmbark &&
      !wasTerminal &&
      prevState !== null &&
      this.persistMeta &&
      this.metaProgress !== null
    ) {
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
        this.saveWriteFailed = false;
      } else {
        this.saveWriteFailed = true;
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
    this.bossCoachDismissed = false;
    this.pactReplaceModal?.close();
    this.pactReplacedMemberName = null;
    this.pactConditionBlockedBinding = null;
    this.pactConditionBlockedTargetUid = null;
    this.pactFailedWhisperMode = 'none';
    this.exploreLeadSwapWhisper = null;
    this.battleTargetLockWhisper = null;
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
    this.cancelPendingMetaSave();
    this.metaSaveDirty = false;
    this.releaseSettlementBackdropCanvas();
    this.invalidateSynergyHudBoundsCache(true);
    this.cancelDeferredFloorPrewarm();
    lastResolvedBattleRef = null;
    lastResolvedBattleUnits = null;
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
        this.saveWriteFailed = false;
        this.saveNotice = null;
      } else {
        this.saveWriteFailed = true;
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
    this.hud?.clearSkillInspect?.();
    this.hud?.closeMixer?.();
    this.clearExploreAutoWalkPath();
    this.clearExploreHoverPreview();
    this.clearHeldMovement();
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(true);
    this.clearBattleStageHover();
    this.stageSwitchLockRemainingSec = 0;
    this.codexModal.open(this.currentVm.codex);
    this.syncEliteTrialOverlay();
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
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
    this.hud?.closeMixer?.();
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
    this.audio?.playCue?.('ui-click', { variant: 'confirm' });
  }

  private clearHeldMovement(): void {
    if (Array.isArray(this.heldMoveDirs)) {
      this.heldMoveDirs.length = 0;
    }
    this.heldMoveCooldownSec = 0;
    this.clearExploreAutoWalkPath();
    this.clearExploreHoverPreview();
    if (
      this.runSaveDirty === true &&
      this.persistRun === true &&
      this.cleanedUp !== true &&
      this.runState != null &&
      this.runState.phase === 'explore' &&
      typeof this.scheduleDebouncedRunSave === 'function'
    ) {
      this.scheduleDebouncedRunSave();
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
    if (KEY_TO_DIR[event.code] === undefined) {
      return;
    }
    const idx = this.heldMoveDirs.findIndex((entry) => entry.code === event.code);
    if (idx >= 0) {
      this.heldMoveDirs.splice(idx, 1);
    }
    if (
      this.heldMoveDirs.length === 0 &&
      this.runSaveDirty &&
      this.persistRun &&
      !this.cleanedUp &&
      this.runState !== null &&
      this.runState.phase === 'explore'
    ) {
      this.scheduleDebouncedRunSave();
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
        if (event.repeat && KEY_TO_DIR[event.code] !== undefined) {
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
      if (KEY_TO_DIR[event.code] !== undefined) {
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
      this.dismissActiveBattleEntranceOnAction();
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
          selectedTargetIndex: this.resolveSelectedTargetIndex(this.currentVm.battle),
          hasManualTargetSelection: this.hasManualTargetSelection,
        });
        return {
          type: 'use_skill',
          skillIndex: slot?.skillIndex ?? fallbackIndex,
          ...(targetIndex !== undefined ? { targetIndex } : {}),
        };
      };
      if (code === 'Space' || code === 'Enter' || code === 'NumpadEnter' || code === 'KeyJ') {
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
    this.boundOutroConvergeRemainingSec = 0;
    this.battleOutroHideFoePlate = false;
    this.battleOutroNonStagedPact = false;
    this.boundOutroUnitIds.clear();
    this.foeTrailHpByUid.clear();
    this.foeTrailToneByUid.clear();
    this.hasActiveFoeTrail = false;
  }

  private dispatch(input: Input, isRepeat = false, glideCarryoverSec = 0): void {
    this.clearBufferedBattleEntranceAction();
    this.clearDeferredBattleTurnAction(false);
    if (this.isPreview || this.runState == null) {
      return;
    }
    this.hud?.clearSkillInspect?.();

    const prevState = this.runState;
    const prevBattleView = this.currentVm?.battle ?? null;
    const hadOutro = this.battleOutroRemainingSec > 0;
    if (hadOutro) {
      this.boundOutroUnitIds.clear();
      const preserveBossVictoryOutro =
        input.type !== 'restart' &&
        (this.pendingBossCeremonies.some((entry) => entry.isVictoryCeremony) ||
          (Array.isArray(prevState.lastEvents) &&
            prevState.lastEvents.some((ev) => ev != null && ev.type === 'boss_defeated')) ||
          normalizeBossStage(this.battleOutroView?.bossStage) !== null);
      this.clearBattleOutroState(input.type === 'restart' ? 'clear' : 'preserve');
      if (!preserveBossVictoryOutro) {
        this.bossStageDirector?.reset();
        this.audio?.stopAllSfx?.();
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

    const prevActiveBattleActorUid = this.getActiveLivingBattleActorUid(prevState);
    const nextState = step(prevState, input, CONTENT_PACK);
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
      this.lastSyncedBattleHudAlpha = 1;
      this.hud?.setBattleHudAlpha?.(1);
      this.syncBattleEntranceSkipHint();
      this.pendingBattleStartFeedback = null;
      if (typeof this.vfx?.skipBossIntro === 'function') {
        this.vfx.skipBossIntro();
      }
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
    this.observeFunnelStep(
      prevState,
      nextState,
      input,
      nextState.phase === 'gameover' ? (this.currentVm?.settlement?.deathCauseName ?? null) : null,
    );
    this.triggerFeedbackForStep(nextState, this.currentVm, prevBattleView);
    this.syncAmbience();
    this.requestStageRedraw(isRepeat);
  }

  private isLiveRafLoopRunning(): boolean {
    const loop = (
      this.game as { readonly loop?: { readonly running?: unknown } } | null | undefined
    )?.loop;
    return loop?.running === true;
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

  private persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void {
    const isTerminal = nextState.phase === 'victory' || nextState.phase === 'gameover';
    const wasTerminal = prevState.phase === 'victory' || prevState.phase === 'gameover';
    const nextEvents = Array.isArray(nextState.lastEvents) ? nextState.lastEvents : null;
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

    let anyWriteFailed = false;
    let anyWriteSucceeded = false;

    if (this.persistRun) {
      if (isTerminal) {
        this.cancelPendingRunSave();
        this.runSaveDirty = false;
        if (!wasTerminal) {
          if (!this.tryClearRunSave()) {
            anyWriteFailed = true;
          }
        }
      } else {
        const isCriticalRunTransition =
          nextState.phase !== prevState.phase ||
          nextState.floor !== prevState.floor ||
          input.type === 'restart' ||
          input.type === 'choose_reward' ||
          input.type === 'choose_sanctuary' ||
          input.type === 'choose_vault' ||
          input.type === 'choose_altar' ||
          input.type === 'choose_elite_trial' ||
          nextState.phase === 'battle' ||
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
                  ev.type === 'pact_resolved'),
            ));
        if (isCriticalRunTransition) {
          this.cancelPendingRunSave();
          this.runSaveDirty = false;
          const runWrite = saveRunState(nextState, undefined, undefined, {
            preRunBaseline: this.getRunPreRunBaseline(),
          });
          if (runWrite.ok) {
            this.hasSavedProgress = true;
            anyWriteSucceeded = true;
          } else {
            anyWriteFailed = true;
          }
        } else {
          this.scheduleDebouncedRunSave();
        }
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
      this.lastRunRelicsCollected = countValidRelics(nextState.relics);
    }

    if (this.persistMeta) {
      if (justTerminated) {
        this.cancelPendingMetaSave();
        this.metaSaveDirty = false;
        const committed = commitSettledRunToStorage(settlementBaseline, nextState, CONTENT_PACK);
        this.metaProgress = committed.meta;
        this.lastRunPrevCodexCount =
          committed.meta.lastRunSummary?.codexBoundBefore ??
          (settlementBaseline !== null
            ? settlementBaseline.codex.pactedSpeciesCount
            : 0);
        this.preRunUnboundStarterIds = [];
        if (committed.metaWrite.ok) {
          this.hasSavedProgress = true;
          anyWriteSucceeded = true;
        } else {
          anyWriteFailed = true;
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
              anyWriteSucceeded = true;
            } else {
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
      this.bossStageDirector.reset();
      this.clearPendingBossCeremonies();
      this.battleEntranceExploreVm = null;
      this.battleEntranceExploreDungeonView = null;
      this.battleEntranceExploreSprites = [];
      this.lastSyncedBattleHudAlpha = 1;
      this.pendingBattleStartFeedback = null;
      this.vfx.clear();
      this.cancelDeferredFloorPrewarm();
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
      this.foeTrailHpByUid.clear();
      this.foeTrailToneByUid.clear();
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
      this.battleEntranceExploreVm = this.currentVm;
      this.battleEntranceExploreDungeonView = this.stageDungeonView;
      this.battleEntranceExploreSprites = exploreSprites;
      this.pendingBattleStartFeedback = null;
      this.clearBattleStageHover(false);
      this.clearDeferredBattleTurnAction(true);
      this.stageSwitchLockRemainingSec = 0;
      this.bossStageDirector.reset();
      this.vfx.clearPendingExternalFlashes?.();
      this.hud?.closeMixer?.();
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
      this.pendingBattleBackdropPrebake = false;
      this.bossCoachDismissed = false;
      this.battleEntrance.reset();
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
    this.scratchLastActorDelayMsByUid.clear();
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
      let playedBossGong = false;
      let playedShieldBreakInStep = false;
      let playedUnlockChimeInStep = false;
      let playedVictoryFanfare = false;
      let playedDefeatStinger = false;
      let clearedPendingBossCeremoniesInStep = false;
      let maxDefeatDelayMs = 0;
      let bindSuccessDelayMs = 0;
      let maxStepMotionDelayMs = 0;
      const lastEvents: readonly SimEvent[] = Array.isArray(state.lastEvents)
        ? state.lastEvents
        : EMPTY_SIM_EVENTS;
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

            const simIdx = resolveSimEventIndex(battleEv.id, lastEvents);
            const skillId = resolveSimEventSkillId(battleEv.id, lastEvents, simIdx);
            const skillProfile = skillId !== null ? SKILL_VFX_CATALOG.get(skillId) : undefined;
            const isBossUltChildAudio =
              skillId !== null && this.scratchBossUltSkillIds.has(skillId);

            const baseMotionDelayMs = computeBeatBaseDelayMs(exchangeBeat);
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
              const weaknessDedupKind =
                battleEv.kind === 'weakness_add' &&
                typeof battleEv.label === 'string' &&
                battleEv.label.trimStart().startsWith('印')
                  ? 'clan_seal'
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
              for (let j = simIdx + 1; j < lastEvents.length; j += 1) {
                const laterEv = lastEvents[j];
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
              const prevFoeHitDelayMs =
                this.scratchLastHitDelayMsByUid.get(prevPrimaryFoe.instanceId) ?? 0;
              const hitPromoteDelayMs =
                prevFoeHitDelayMs > 0
                  ? (this.scratchDefeatDelayByUid.get(prevPrimaryFoe.instanceId) ??
                    prevFoeHitDelayMs)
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
                (e) =>
                  e != null &&
                  (e.type === 'boss_phase_changed' || e.type === 'boss_charge_started') &&
                  e.bossUid === uid,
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
            if (playedAllyShieldGain && playedFoeShieldGain) {
              break;
            }
          }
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
        const firstPhaseChangedEv =
          firstPhaseChangedIdx >= 0 ? lastEvents[firstPhaseChangedIdx] : undefined;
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
              const existingPhaseVisualDelayMs = firstPhaseVisualDelayMsByBossUid.get(ev.bossUid);
              const phaseVisualDelayMs =
                existingPhaseVisualDelayMs !== undefined ? existingPhaseVisualDelayMs : bossPhaseDelayMs;
              if (existingPhaseVisualDelayMs === undefined) {
                firstPhaseVisualDelayMsByBossUid.set(ev.bossUid, phaseVisualDelayMs);
              }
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
              let precedingPhase:
                | Extract<SimEvent, { readonly type: 'boss_phase_changed' }>
                | undefined;
              let followingPhase:
                | Extract<SimEvent, { readonly type: 'boss_phase_changed' }>
                | undefined;
              let prePhaseCount = 0;
              let chargeStartedSincePrePhase = false;
              for (let i = 0; i < lastEvents.length; i += 1) {
                const candidate = lastEvents[i];
                if (candidate == null) continue;
                if (candidate.type === 'boss_phase_changed') {
                  if (i < evIdx) {
                    precedingPhase = candidate;
                    prePhaseCount += 1;
                    chargeStartedSincePrePhase = false;
                  } else if (i > evIdx && followingPhase === undefined) {
                    followingPhase = candidate;
                  }
                } else if (
                  candidate.type === 'boss_charge_started' &&
                  i < evIdx &&
                  prePhaseCount > 0
                ) {
                  chargeStartedSincePrePhase = true;
                }
              }
              const archId =
                state.battle?.bossState?.archetypeId ??
                precedingPhase?.archetypeId ??
                followingPhase?.archetypeId ??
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
              const interruptUsePreToPhase =
                precedingPhase !== undefined &&
                (chargeStartedSincePrePhase || prePhaseCount >= 2 || followingPhase !== undefined);
              const phase =
                ev.phase ??
                (interruptUsePreToPhase ? precedingPhase?.toPhase : precedingPhase?.fromPhase) ??
                followingPhase?.fromPhase ??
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
              const interruptPayload = {
                ultimateName: meta.ultimateName,
                selfDamage: ev.selfDamage,
                vulnerableApplied: ev.vulnerableApplied,
                bossPos: BATTLE_STAGE_SLOTS.foeFront,
                seed: (state.seed ^ state.tick) >>> 0,
              };
              const rawInterruptBossElem =
                this.scratchMergedElem.get(ev.bossUid) ??
                (Array.isArray(state.battle?.enemies)
                  ? state.battle.enemies.find((e) => e != null && e.uid === ev.bossUid)?.element
                  : undefined) ??
                (Array.isArray(feedbackBattle?.foes)
                  ? feedbackBattle.foes.find((f) => f != null && f.instanceId === ev.bossUid)?.element
                  : undefined) ??
                (Array.isArray(prevBattleView?.foes)
                  ? prevBattleView.foes.find((f) => f != null && f.instanceId === ev.bossUid)?.element
                  : undefined) ??
                vm.battle?.bossStage?.element ??
                prevBattleView?.bossStage?.element;
              const interruptBossElem = isValidElementId(rawInterruptBossElem)
                ? rawInterruptBossElem
                : undefined;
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
              const matchedPhaseDelayMs =
                nearestShiftPhase !== null
                  ? (firstPhaseVisualDelayMsByBossUid.get(nearestShiftPhase.ev.bossUid) ??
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
          case 'moved':
            this.audio?.playCue?.('footstep');
            break;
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
    const prevAtlas = activeHaloTextAtlas;
    const prevAtlasCtx = activeHaloTextAtlasCtx;
    const useAtlas =
      this.isLiveRafLoopRunning() &&
      this.haloTextAtlas != null &&
      canUseRealCanvasHaloAtlas(ctx);
    activeHaloTextAtlas = useAtlas ? this.haloTextAtlas : null;
    activeHaloTextAtlasCtx = useAtlas ? ctx : null;
    try {
      this.drawStageFrameBody(ctx, vm, w, h);
    } finally {
      activeHaloTextAtlas = prevAtlas;
      activeHaloTextAtlasCtx = prevAtlasCtx;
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
      readonly dungeonView?: DungeonRenderView;
      readonly cameraOverride: Point2D;
      readonly spritesOverride: readonly StageEncounterSprite[];
    },
  ): void {
    if (ctx == null || typeof ctx !== 'object') {
      return;
    }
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
      const visual = resolveVisualClanForSpecies(enc.speciesId, CONTENT_PACK);
      this.drawEncounterFloorRing(ctx, cx, cy, tileSize, enc.tier, enc.chasing);

      if (hasStageOverlayCtx) {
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

      const isTriggeredEntranceFoe =
        triggeredEnemyPos !== null && samePoint(enc.pos, triggeredEnemyPos);
      if ((enc.chasing || enc.tier === 'boss') && !isTriggeredEntranceFoe) {
        const label = getEncounterStatusPillLabel(enc.chasing, dist);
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
        slot.chasing = enc.chasing;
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
      try {
        this.drawEncounterStatusPill(ctx, only.cx, only.y, only.label, only.chasing, width, height);
      } finally {
        only.id = '';
        only.label = '';
      }
    } else if (statusBadgeCount > 1) {
      const safeViewportW =
        Number.isFinite(width) && width > 0 ? width : VIEWPORT.width;
      const safeViewportH =
        Number.isFinite(height) && height > 0 ? height : VIEWPORT.height;
      const maxPillY = Math.max(
        ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
        safeViewportH - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN,
      );
      try {
        const hasSaveRestore =
          typeof ctx.save === 'function' && typeof ctx.restore === 'function';
        let didSave = false;
        if (hasSaveRestore) {
          ctx.save();
          didSave = true;
        }
        try {
          ctx.font = FONT_MONO_12;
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
          );
        }
      } finally {
        for (let i = 0; i < statusBadgeCount; i += 1) {
          const slot = this.encounterStatusBadgeScratch[i]!;
          slot.id = '';
          slot.label = '';
        }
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
    }

    // Pass E: Nearby visible roamer threat scout pill (memoized per (vm, playerX, playerY, modalOpen), anti-spoiler, HUD-safe)
    if (hasStageOverlayCtx && entranceOpts === undefined && this.runState !== null && vm.phase === 'explore') {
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
    if (this.runState?.sanctuaryMode !== true) {
      return;
    }
    const sanctuaries = dungeon.sanctuaries;
    if (!Array.isArray(sanctuaries) || sanctuaries.length === 0) {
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
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.8);

    ctx.save();
    try {
      for (const sanctuary of sanctuaries) {
        if (
          sanctuary == null ||
          !isInBoundsGridPoint(sanctuary.pos, dungeon.width, dungeon.height)
        ) {
          continue;
        }
        const idx = sanctuary.pos.y * dungeon.width + sanctuary.pos.x;
        const vis = visibleArr !== null && visibleArr[idx] === true;
        const exp = exploredArr !== null && exploredArr[idx] === true;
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
          safeSetLineDash(ctx, DASH_SANCTUARY_SPENT);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.3, 0, Math.PI * 2);
          ctx.stroke();
          safeSetLineDash(ctx, DASH_EMPTY);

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
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.restore();
    }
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
    if (this.runState?.vaultMode !== true) {
      return;
    }
    const vaults = dungeon.vaults;
    if (!Array.isArray(vaults) || vaults.length === 0) {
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
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.6);

    ctx.save();
    try {
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      safeSetLineDash(ctx, DASH_EMPTY);

      for (const vault of vaults) {
        if (vault == null || !isInBoundsGridPoint(vault.pos, dungeon.width, dungeon.height)) {
          continue;
        }
        const idx = vault.pos.y * dungeon.width + vault.pos.x;
        const vis = visibleArr !== null && visibleArr[idx] === true;
        const exp = exploredArr !== null && exploredArr[idx] === true;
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
          safeSetLineDash(ctx, DASH_VAULT_OPENED);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.34, 0, Math.PI * 2);
          ctx.stroke();
          safeSetLineDash(ctx, DASH_EMPTY);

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
      safeSetLineDash(ctx, DASH_EMPTY);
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
    if (this.runState?.eliteTrialMode !== true) {
      return;
    }
    const trials = dungeon.eliteTrials;
    if (!Array.isArray(trials) || trials.length === 0) {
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
    const calm = this.reducedMotion || this.reducedStimulus;
    const safeTime = Number.isFinite(animTime) ? animTime : 0;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.5);

    ctx.save();
    try {
      safeSetLineDash(ctx, DASH_EMPTY);
      for (let i = 0; i < trials.length; i += 1) {
        const trial: EliteTrialNode | undefined = trials[i];
        if (trial == null || !isInBoundsGridPoint(trial.pos, dungeon.width, dungeon.height)) {
          continue;
        }
        const tx: number = trial.pos.x;
        const ty: number = trial.pos.y;
        const idx = ty * dungeon.width + tx;
        const vis = visibleArr !== null && visibleArr[idx] === true;
        const exp = exploredArr !== null && exploredArr[idx] === true;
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
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.restore();
    }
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
    if (this.runState?.trapMode !== true) {
      return;
    }
    const traps = dungeon.traps;
    if (!Array.isArray(traps) || traps.length === 0) {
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
    const calm = this.reducedMotion || this.reducedStimulus;
    const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 3.1);

    ctx.save();
    try {
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      safeSetLineDash(ctx, DASH_EMPTY);

      for (let i = 0; i < traps.length; i += 1) {
        const trap: TrapNode | null | undefined = traps[i];
        if (
          trap == null ||
          trap.visible === false ||
          !isInBoundsGridPoint(trap.pos, dungeon.width, dungeon.height)
        ) {
          continue;
        }
        const tx: number = trap.pos.x;
        const ty: number = trap.pos.y;
        const idx = ty * dungeon.width + tx;
        const vis = visibleArr !== null && visibleArr[idx] === true;
        const exp = exploredArr !== null && exploredArr[idx] === true;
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
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.restore();
    }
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
    if (!Array.isArray(dungeon.encounters) || dungeon.encounters.length === 0) {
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
    ctx.save();
    try {
      for (const enc of dungeon.encounters) {
        if (
          enc == null ||
          !enc.resolved ||
          !isInBoundsGridPoint(enc.pos, dungeon.width, dungeon.height)
        ) {
          continue;
        }
        const idx = enc.pos.y * dungeon.width + enc.pos.x;
        const vis = visibleArr !== null && visibleArr[idx] === true;
        const exp = exploredArr !== null && exploredArr[idx] === true;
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
    } finally {
      ctx.restore();
    }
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
          safeSetLineDash(ctx, DASH_EMPTY);
          ctx.strokeStyle = inkBacking;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();

          // Warm amber-ochre dashed trajectory segment
          safeSetLineDash(ctx, DASH_RETICLE_WIDE);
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
          safeSetLineDash(ctx, DASH_EMPTY);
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
        safeSetLineDash(ctx, DASH_EMPTY);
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
      safeSetLineDash(ctx, DASH_EMPTY);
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
    if (hasSaveRestore) {
      ctx.save();
      didSave = true;
    }
    try {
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
      ctx.fillStyle = 'rgba(11, 15, 26, 0.92)';
      ctx.fill();
      ctx.strokeStyle = chasing ? PALETTE.foeOchre : PALETTE.amberPrimary;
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
  ): void {
    ctx.save();
    try {
      this.setCtxFont(ctx, FONT_MONO_12);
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
      drawHaloTextInPlace(
        ctx,
        scout.label,
        rect.x + emblemPadLeft,
        midY + 0.5,
        textColor,
        2.4,
        rect.width - emblemPadLeft - padRight + 2,
      );
    } finally {
      ctx.restore();
    }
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
      if (!hasStaticTileOffscreenPrimitives(cacheCtx)) {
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
    drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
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
        drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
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
    if (!isWarmup && !this.isPreview && this.currentVm.phase === 'battle' && !hidePrimaryFoePlate) {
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
      this.currentVm.phase === 'battle' &&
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
        this.currentVm.phase === 'battle' &&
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
          drawBossHudBar(ctx, bossStage, this.elapsedSec, calm, width);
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
      if (allowImmediateRedraw && inBattleOrOutro) {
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
      drawHaloTextInPlace(
        ctx,
        label,
        badgeX + badgeW * 0.5,
        badgeY + badgeH * 0.5 + 0.5,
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
        ctx.strokeStyle = PALETTE.borderStrong;
        ctx.lineWidth = 1.1;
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
    this.suppressNextEliteTrialLeaveClick = false;
    this.suppressNextRewardSkipClick = false;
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
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.92);
      ctx.lineWidth = 1;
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
    ctx.strokeStyle = isSelectedTarget
      ? PALETTE.amberBright
      : withAlpha(PALETTE.foeOchre, 0.82);
    ctx.lineWidth = isSelectedTarget ? 1.75 : 1.1;
    ctx.stroke();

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
    ctx.strokeStyle = withAlpha(elemColor, 0.72);
    ctx.lineWidth = 0.9;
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
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.9);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pillX + 8, nextRowY);
      ctx.lineTo(pillX + pillW - 6, nextRowY);
      ctx.stroke();
    } else if (intentVisual !== null) {
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.9);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pillX + 8, nextRowY);
      ctx.lineTo(pillX + pillW - 6, nextRowY);
      ctx.stroke();

      const intentMaxW = pillW - elemSlotPad;
      drawHaloText(
        ctx,
        intentVisual.miniText,
        pillX + elemSlotOffset + intentMaxW * 0.5,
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
      ctx.strokeStyle = enrageStacks > 0 || isBoss ? PALETTE.dangerCoral : PALETTE.borderStrong;
      ctx.lineWidth = 1.4;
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
        const railCache = this.railSpriteCache;
        if (!isWarmup && railCache != null && typeof ctx.drawImage === 'function') {
          const railKey = `${slot.speciesId}|${slot.clan}|${slot.element}|${railFacing}`;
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
                        false,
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
                    if (railCache.size >= 32) {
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
              false,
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
        } finally {
          ctx.restore();
        }
      }

      ctx.strokeStyle = PALETTE.borderStrong;
      ctx.lineWidth = 1;
      ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

      // Row 3: Compact status badges (虚弱 W/5 in weaknessViolet, 敌意 H in foeOchre, 12px)
      const row3Y = plateY + 62;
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
      if (intent !== null && safeHp > 0) {
        const intentY = plateY + 78;
        const visual = this.resolveIntentVisual(intent, isEnraged);
        ctx.lineJoin = 'miter';
        ctx.lineCap = 'butt';
        ctx.fillStyle = visual.fill;
        ctx.fillRect(barX, plateY + 70, barW, 18);
        ctx.strokeStyle = visual.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(barX + 0.5, plateY + 70.5, barW - 1, 17);

        this.setCtxFont(ctx, FONT_MONO_12);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        drawHaloTextInPlace(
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
        ctx.lineJoin = 'miter';
        ctx.lineCap = 'butt';
        ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.85);
        ctx.fillRect(barX, plateY + 70, barW, 18);
        ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.86);
        ctx.lineWidth = 1;
        ctx.strokeRect(barX + 0.5, plateY + 70.5, barW - 1, 17);

        this.setCtxFont(ctx, FONT_MONO_12);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        drawHaloTextInPlace(
          ctx,
          '已退场',
          plateAnchor.cx,
          intentY + 1,
          PALETTE.textMuted,
          2,
          barW - 8,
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
        drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
        ctx.fillStyle = SETTLEMENT_VEIL_FILL;
        ctx.fillRect(0, 0, width, height);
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
              if (hasStaticTileOffscreenPrimitives(cacheCtx)) {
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
      drawDungeonViewport(ctx, this.stageDungeonView, width, height, 0, BACKDROP_VIEWPORT_OPTS);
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
    safeRun(() => this.invalidateSynergyHudBoundsCache(true));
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
    this.cachedCodexButtonPos = null;
    if (typeof document !== 'undefined' && document !== null) {
      safeRun(() => document.removeEventListener('visibilitychange', this.handleVisibilityChange));
    }
    safeRun(() => this.clearHeldMovement());
    safeRun(() => this.clearBufferedBattleEntranceAction());
    safeRun(() => this.clearDeferredBattleTurnAction(true));
    this.stageSwitchLockRemainingSec = 0;
    this.suppressNextEliteTrialLeaveClick = false;
    this.suppressNextRewardSkipClick = false;
    safeRun(() => this.encounterGlides?.clear?.());
    this.pactReplacedMemberName = null;
    this.pactConditionBlockedBinding = null;
    this.pactConditionBlockedTargetUid = null;
    this.pactFailedWhisperMode = 'none';
    this.exploreLeadSwapWhisper = null;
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
    this.pendingGpuWarmupStage = 0;
    this.gpuWarmupBlitCompleted = false;
    this.battleVfxPrewarmed = false;
    this.battleSurfacePrewarmAttempted = false;
    this.lastFlushedBattleCombatantSig = '';
    this.pendingCodexButtonPosResolve = false;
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
  }
}
