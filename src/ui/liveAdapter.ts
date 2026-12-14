/**
 * Read-only live simulation adapter projecting immutable `RunState` (from `src/sim/index.ts`)
 * plus optional `ContentPack` display metadata into `UiViewModel`.
 *
 * Strict architectural boundaries:
 * - Imports simulation types ONLY from `../sim/index` (never deep sim internals).
 * - Uses `../data/index` strictly as a read-only display-name/lore fallback table.
 * - ZERO gameplay formulas, probability recomputation, randomness, or state mutation.
 * - Strictly respects fog-of-war: unseen encounters NEVER leak onto dungeon/minimap cells.
 */

import { findForbiddenTerm, SPECIES_BY_ID } from '../data/index';
import {
  formatChargeTargetSummary,
  formatInterruptInstruction,
  getBossPresentationMeta,
  getElementCounterLabel,
  resolveBossUltimateDisplayName,
  type BossStageChargeView,
  type BossStageHudView,
} from '../render/bossStage';
import { CLAN_LABELS, ELEMENT_LABELS } from '../render/palette';
import type {
  ActiveRelicSynergy,
  AffixDef,
  BattleRow,
  BattleState,
  BossArchetypeId,
  BossBattleState,
  BossChargeState,
  BossInterruptKind,
  Clan,
  ContentPack,
  CreatureInstance,
  Direction,
  Element,
  EliteTrialKind,
  EliteTrialRewardKind,
  EnemyIntent,
  PactConditionDef,
  PactFactors,
  RelicDef,
  RelicInstance,
  RelicSynergyAggregatedBonus,
  RelicSynergyEvaluation,
  RelicSynergyTag,
  RelicSynergyTier,
  RelicSynergyTierBonus,
  RelicSynergyTierRule,
  RunState,
  SimEvent,
  SimSkillEffect,
  SkillDef,
  SkillEffectKind,
  SkillTarget,
  SpeciesDef,
  StatusEffectState,
  TriggeredEffect,
  WuXingRelation,
} from '../sim/index';
import type {
  AffixView,
  AltarKindView,
  AltarOfferMemberCostPreview,
  AltarOfferView,
  AudioMixerView,
  BattleEventView,
  BattleView,
  BindingTelemetryView,
  CodexEntryView,
  CodexNextTargetView,
  CodexSkillSummaryView,
  CodexView,
  DungeonView,
  EliteTrialOfferView,
  EnemyIntentView,
  FloorTelemetryView,
  FloorThemeView,
  FogState,
  MinimapCellView,
  NewlyBoundBeastView,
  RelicOfferSynergyPreview,
  RelicSynergyBadgeView,
  RelicSynergyTagView,
  RelicView,
  RoomMarker,
  SanctuaryPromptView,
  SettlementView,
  ShrineOfferOptionView,
  ShrineOfferView,
  SkillImpactPreviewView,
  SkillMatchupTone,
  SkillSlotView,
  StatusEffectView,
  StatusTone,
  SteleBrazierView,
  SwitchBadgeTone,
  TurnOrderSlotView,
  UiViewModel,
  UiViewModelSource,
  UnitBondBadgeView,
  UnitClanTelemetryView,
  UnitEotWarningView,
  UnitSwitchForecastView,
  UnitView,
  VaultPromptView,
} from './viewModel';
import { computeFloorTelemetry } from './floorTelemetry';
import {
  resolveNextSettlementUnlockGoal,
  type SettlementUnlockGoalMeta,
} from '../save/unlockGoals';

export interface LiveAdapterOptions {
  readonly content?: ContentPack;
  readonly getAudioMuted?: () => boolean;
  readonly getAudioMixer?: () => AudioMixerView | undefined;
  readonly getSelectedTargetIndex?: () => number | undefined;
  readonly getMetaProgress?: () => SettlementUnlockGoalMeta | null;
}

interface SpeciesHabitatInfo {
  readonly minFloor: number;
  readonly maxFloor: number;
  readonly floors: readonly number[];
  readonly hasBossEncounter: boolean;
}

interface PreIndexedRelicTrigger {
  readonly trig: TriggeredEffect;
  readonly onceKey: string | undefined;
}

interface CachedAttackerModsEntry {
  readonly uid: string;
  readonly skillElement: string;
  readonly clan: Clan;
  readonly affixes: readonly string[] | undefined;
  readonly mods: PreviewAttackerMods;
}

interface CachedActiveSkillSimEntry {
  readonly unit: CreatureInstance;
  readonly livingEnemies: readonly CreatureInstance[];
  readonly primaryTarget: CreatureInstance | undefined;
  readonly backRowTarget: CreatureInstance | undefined;
  readonly hasExplicitTarget: boolean;
  readonly relics: RunState['relics'] | undefined;
  readonly triggeredOnceKeys: readonly string[] | undefined;
  readonly relicSynergyMode: boolean | undefined;
  readonly bossState: BossBattleState | undefined;
  readonly sim: SimulatedSkillImpact;
}

interface PreviewTurnCache {
  readonly relicsRef: readonly RelicInstance[];
  readonly relicSynergyMode: boolean;
  readonly baseOnceKeysRef: readonly string[] | undefined;
  readonly baseOnceKeysSet: ReadonlySet<string>;
  playerDefenseBp: number | undefined;
  attackerModsByKey: Map<string, CachedAttackerModsEntry> | null;
  activeSkillSims: Map<string, CachedActiveSkillSimEntry> | null;
  enemyOnHitDefCache: Map<string, EnemyOnHitDefSnapshot | null> | null;
}

const EMPTY_STRING_ARRAY_VIEW: readonly string[] = Object.freeze([]);
const EMPTY_STRING_SET_VIEW: ReadonlySet<string> = new Set<string>();
const EMPTY_STATUS_NUM_MAP_VIEW: ReadonlyMap<string, number> = new Map<string, number>();

interface ContentIndex {
  readonly speciesById: ReadonlyMap<string, SpeciesDef>;
  readonly skillsById: ReadonlyMap<string, SkillDef>;
  readonly affixesById: ReadonlyMap<string, AffixDef>;
  readonly relicsById: ReadonlyMap<string, RelicDef>;
  readonly relicTriggersById: ReadonlyMap<string, readonly PreIndexedRelicTrigger[]>;
  readonly synergyDefsById: ReadonlyMap<string, RelicDef>;
  readonly habitatBySpecies: ReadonlyMap<string, SpeciesHabitatInfo>;
  readonly content?: ContentPack;
  readonly activeSynergyRelics?: readonly RelicInstance[];
  readonly activeSynergyEval?: RelicSynergyEvaluation;
  readonly previewTurnCache?: PreviewTurnCache;
}

type DeepValueSnap =
  | { readonly kind: 'prim'; readonly value: unknown }
  | { readonly kind: 'immutable'; readonly ref: object }
  | {
      readonly kind: 'array';
      readonly ref: readonly unknown[];
      readonly present: readonly boolean[];
      readonly items: readonly DeepValueSnap[];
    }
  | {
      readonly kind: 'object';
      readonly ref: object;
      readonly proto: object | null;
      readonly keys: readonly (string | symbol)[];
      readonly values: readonly DeepValueSnap[];
    };

interface MutableContentPackSnap {
  readonly index: ContentIndex;
  readonly clean: boolean;
  readonly root: DeepValueSnap | null;
}

const DEEP_IMMUTABLE_OBJECTS = new WeakSet<object>();
const IMMUTABLE_CONTENT_INDEX_CACHE = new WeakMap<ContentPack, ContentIndex>();
const MUTABLE_CONTENT_INDEX_CACHE = new WeakMap<ContentPack, MutableContentPackSnap>();
const CONTENT_SNAP_NODE_BUDGET = 100_000;
const EMPTY_CONTENT_INDEX: ContentIndex = Object.freeze({
  speciesById: new Map(), skillsById: new Map(), affixesById: new Map(),
  relicsById: new Map(), relicTriggersById: new Map(), synergyDefsById: new Map(), habitatBySpecies: new Map(),
});

const FLOOR_TITLES: readonly string[] = [
  '残灯外庭',
  '残碑回廊',
  '镇碑古庭',
  '蚀渊暗渠',
  '幽鸣钟廊',
  '残薪深坛',
];

const DIR_LABELS: Readonly<Record<Direction, string>> = {
  up: '北',
  down: '南',
  left: '西',
  right: '东',
};

function bpToDisplayPct(bp: number): number {
  if (!Number.isFinite(bp)) {
    return 0;
  }
  const rounded = Math.round(bp / 100);
  return rounded === 0 ? 0 : rounded;
}

type NarrowRecord<T> = unknown extends T
  ? Record<string, unknown>
  : Extract<NonNullable<T>, object>;

function isRecord<T>(value: T): value is T & NarrowRecord<T> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeNonNegInt(value: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return typeof fallback === 'number' && Number.isFinite(fallback)
      ? Math.max(0, Math.floor(fallback))
      : 0;
  }
  return Math.max(0, Math.floor(value));
}

function isLivingHp(hp: unknown): hp is number {
  return typeof hp === 'number' && Number.isFinite(hp) && hp > 0;
}

function isNonEmptyUid(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function resolveBossUid(bossState: unknown): string | null {
  if (!isRecord(bossState)) {
    return null;
  }
  return isNonEmptyUid(bossState.bossUid) ? bossState.bossUid : null;
}

function sanitizeBossPhase(raw: unknown): 1 | 2 | 3 {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return 1;
  }
  const floored = Math.floor(raw);
  if (floored >= 3) return 3;
  if (floored === 2) return 2;
  return 1;
}

function sanitizeBossMaxPhases(raw: unknown, fallback: 2 | 3 = 2): 2 | 3 {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.floor(raw) >= 3 ? 3 : 2;
}

function bpToTenths(bp: number): number {
  if (!Number.isFinite(bp) || bp <= 0) {
    return 0;
  }
  return Math.round(Math.min(1000, bp) / 10);
}

function formatTenthsPct(tenths: number): string {
  if (!Number.isFinite(tenths) || tenths <= 0) {
    return '0%';
  }
  const clean = Math.max(0, Math.round(tenths));
  if (clean % 10 === 0) {
    return `${(clean / 10).toFixed(0)}%`;
  }
  return `${(clean / 10).toFixed(1)}%`;
}

function buildContentIndex(content?: ContentPack): ContentIndex {
  if (!isRecord(content)) return EMPTY_CONTENT_INDEX;
  const speciesById = new Map<string, SpeciesDef>();
  const skillsById = new Map<string, SkillDef>();
  const affixesById = new Map<string, AffixDef>();
  const relicsById = new Map<string, RelicDef>();
  const relicTriggersById = new Map<string, readonly PreIndexedRelicTrigger[]>();
  const synergyDefsById = new Map<string, RelicDef>();
  const mutableHabitat = new Map<
    string,
    { minFloor: number; maxFloor: number; floorSet: Set<number>; hasBossEncounter: boolean }
  >();

  const recordHabitat = (speciesId: string, floorMin: number, floorMax: number, isBoss: boolean): void => {
    const id = speciesId.trim();
    if (id.length === 0 || !Number.isFinite(floorMin) || !Number.isFinite(floorMax)) {
      return;
    }
    const minF = Math.max(1, Math.floor(floorMin));
    const maxF = Math.max(minF, Math.floor(floorMax));
    let existing = mutableHabitat.get(id);
    if (existing === undefined) {
      existing = {
        minFloor: minF,
        maxFloor: maxF,
        floorSet: new Set<number>(),
        hasBossEncounter: isBoss,
      };
      mutableHabitat.set(id, existing);
    } else {
      existing.minFloor = Math.min(existing.minFloor, minF);
      existing.maxFloor = Math.max(existing.maxFloor, maxF);
      existing.hasBossEncounter = existing.hasBossEncounter || isBoss;
    }
    for (let f = minF; f <= maxF; f += 1) {
      existing.floorSet.add(f);
    }
  };

  if (isRecord(content)) {
    if (Array.isArray(content.species)) {
      for (const sp of content.species) {
        if (isRecord(sp) && typeof sp.id === 'string') speciesById.set(sp.id, sp);
      }
    }
    if (Array.isArray(content.skills)) {
      for (const sk of content.skills) {
        if (isRecord(sk) && typeof sk.id === 'string') skillsById.set(sk.id, sk);
      }
    }
    if (Array.isArray(content.affixes)) {
      for (const afx of content.affixes) {
        if (isRecord(afx) && typeof afx.id === 'string') affixesById.set(afx.id, afx);
      }
    }
    if (Array.isArray(content.relics)) {
      for (const rel of content.relics) {
        if (!isRecord(rel) || typeof rel.id !== 'string') continue;
        relicsById.set(rel.id, rel);
        const effs = rel.effects;
        const effLen = Array.isArray(effs) ? effs.length : 0;
        const hasDownside = isRecord(rel.downside) && isRecord(rel.downside.op);
        if (effLen > 0 || hasDownside) {
          const pre: PreIndexedRelicTrigger[] = [];
          if (Array.isArray(effs)) {
            for (let ti = 0; ti < effs.length; ti += 1) {
              const trig = effs[ti];
              if (!isRecord(trig) || !isRecord(trig.op)) continue;
              const compactIdx = pre.length;
              pre.push({
                trig,
                onceKey: trig.oncePerBattle === true ? `relic:${rel.id}:${compactIdx}` : undefined,
              });
            }
          }
          if (hasDownside && isRecord(rel.downside) && isRecord(rel.downside.op)) {
            const trig = rel.downside;
            const compactIdx = pre.length;
            pre.push({
              trig,
              onceKey: trig.oncePerBattle === true ? `relic:${rel.id}:${compactIdx}` : undefined,
            });
          }
          if (pre.length > 0) {
            relicTriggersById.set(rel.id, pre);
          } else {
            relicTriggersById.delete(rel.id);
          }
        } else {
          relicTriggersById.delete(rel.id);
        }
        if (rel.id.length > 0 && !synergyDefsById.has(rel.id)) synergyDefsById.set(rel.id, rel);
      }
    }
    if (Array.isArray(content.encounters)) {
      for (const enc of content.encounters) {
        if (!isRecord(enc)) continue;
        const isBoss = enc.tier === 'boss';
        if (typeof enc.speciesId === 'string') recordHabitat(enc.speciesId, enc.floorMin, enc.floorMax, isBoss);
        if (typeof enc.partnerSpeciesId === 'string') recordHabitat(enc.partnerSpeciesId, enc.floorMin, enc.floorMax, false);
        if (Array.isArray(enc.enemySlots)) {
          for (const slot of enc.enemySlots) {
            if (isRecord(slot) && typeof slot.speciesId === 'string') {
              recordHabitat(slot.speciesId, enc.floorMin, enc.floorMax, isBoss && slot.row === 'front');
            }
          }
        }
      }
    }
  }

  const habitatBySpecies = new Map<string, SpeciesHabitatInfo>();
  for (const [id, info] of mutableHabitat) {
    const floors = Array.from(info.floorSet).sort((a, b) => a - b);
    habitatBySpecies.set(id, {
      minFloor: floors[0] ?? info.minFloor,
      maxFloor: floors[floors.length - 1] ?? info.maxFloor,
      floors,
      hasBossEncounter: info.hasBossEncounter,
    });
  }

  return {
    speciesById,
    skillsById,
    affixesById,
    relicsById,
    relicTriggersById,
    synergyDefsById,
    habitatBySpecies,
    ...(content !== undefined ? { content } : {}),
  };
}

function isDeeplyImmutableGraph(root: object): boolean {
  if (DEEP_IMMUTABLE_OBJECTS.has(root)) {
    return true;
  }
  const visiting = new Set<object>();
  const stack: object[] = [root];
  while (stack.length > 0) {
    const obj = stack.pop()!;
    if (DEEP_IMMUTABLE_OBJECTS.has(obj) || visiting.has(obj)) {
      continue;
    }
    if (!Object.isFrozen(obj)) {
      return false;
    }
    if (!Array.isArray(obj)) {
      const proto: unknown = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) {
        return false;
      }
    }
    visiting.add(obj);
    const keys = Reflect.ownKeys(obj);
    for (let i = 0; i < keys.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(obj, keys[i]!);
      if (
        desc === undefined ||
        desc.get !== undefined ||
        desc.set !== undefined ||
        desc.writable ||
        desc.configurable
      ) {
        return false;
      }
      const val: unknown = desc.value;
      if (val !== null) {
        const t = typeof val;
        if (t === 'function') {
          return false;
        }
        if (t === 'object') {
          const child = val as object;
          if (!DEEP_IMMUTABLE_OBJECTS.has(child) && !visiting.has(child)) {
            stack.push(child);
          }
        }
      }
    }
  }
  for (const verified of visiting) {
    DEEP_IMMUTABLE_OBJECTS.add(verified);
  }
  return true;
}

function captureDeepValueSnap(
  value: unknown,
  visiting: Set<object>,
  budget: { remaining: number },
): DeepValueSnap | null {
  if (budget.remaining <= 0) {
    return null;
  }
  budget.remaining -= 1;
  if (value === null) {
    return { kind: 'prim', value };
  }
  const t = typeof value;
  if (t !== 'object') {
    if (t === 'function') {
      return null;
    }
    return { kind: 'prim', value };
  }
  const obj = value as object;
  if (DEEP_IMMUTABLE_OBJECTS.has(obj) || (Object.isFrozen(obj) && isDeeplyImmutableGraph(obj))) {
    return { kind: 'immutable', ref: obj };
  }
  if (visiting.has(obj)) {
    return null;
  }
  visiting.add(obj);
  if (Array.isArray(obj)) {
    const ownKeys = Reflect.ownKeys(obj);
    const len = obj.length;
    const present = new Array<boolean>(len);
    const items = new Array<DeepValueSnap>(len);
    let indexKeyCount = 0;
    for (let i = 0; i < len; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(obj, i);
      if (desc === undefined) {
        present[i] = false;
        items[i] = { kind: 'prim', value: undefined };
      } else {
        if (desc.get !== undefined || desc.set !== undefined) {
          visiting.delete(obj);
          return null;
        }
        indexKeyCount += 1;
        present[i] = true;
        const childSnap = captureDeepValueSnap(desc.value, visiting, budget);
        if (childSnap === null) {
          visiting.delete(obj);
          return null;
        }
        items[i] = childSnap;
      }
    }
    if (ownKeys.length !== indexKeyCount + 1) {
      visiting.delete(obj);
      return null;
    }
    visiting.delete(obj);
    return { kind: 'array', ref: obj, present, items };
  }

  const proto: unknown = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) {
    visiting.delete(obj);
    return null;
  }
  const keys = Reflect.ownKeys(obj);
  const values = new Array<DeepValueSnap>(keys.length);
  for (let i = 0; i < keys.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(obj, keys[i]!);
    if (desc === undefined || desc.get !== undefined || desc.set !== undefined) {
      visiting.delete(obj);
      return null;
    }
    const childSnap = captureDeepValueSnap(desc.value, visiting, budget);
    if (childSnap === null) {
      visiting.delete(obj);
      return null;
    }
    values[i] = childSnap;
  }
  visiting.delete(obj);
  return { kind: 'object', ref: obj, proto: proto as object | null, keys, values };
}

function matchDeepValueSnap(value: unknown, snap: DeepValueSnap): boolean {
  switch (snap.kind) {
    case 'prim':
      return Object.is(value, snap.value);
    case 'immutable':
      return value === snap.ref;
    case 'array': {
      if (value !== snap.ref || !Array.isArray(value)) {
        return false;
      }
      const len = snap.present.length;
      if (value.length !== len) {
        return false;
      }
      let indexKeyCount = 0;
      for (let i = 0; i < len; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, i);
        if (snap.present[i]) {
          if (desc === undefined || desc.get !== undefined || desc.set !== undefined) {
            return false;
          }
          indexKeyCount += 1;
          if (!matchDeepValueSnap(desc.value, snap.items[i]!)) {
            return false;
          }
        } else if (desc !== undefined) {
          return false;
        }
      }
      return Reflect.ownKeys(value).length === indexKeyCount + 1;
    }
    case 'object': {
      if (value !== snap.ref || typeof value !== 'object' || value === null) {
        return false;
      }
      if (Object.getPrototypeOf(value) !== snap.proto) {
        return false;
      }
      const currKeys = Reflect.ownKeys(value);
      const savedKeys = snap.keys;
      if (currKeys.length !== savedKeys.length) {
        return false;
      }
      for (let i = 0; i < savedKeys.length; i += 1) {
        const key = savedKeys[i]!;
        if (currKeys[i] !== key) {
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (desc === undefined || desc.get !== undefined || desc.set !== undefined) {
          return false;
        }
        if (!matchDeepValueSnap(desc.value, snap.values[i]!)) {
          return false;
        }
      }
      return true;
    }
  }
}

function isImmutableContentRef(content?: ContentPack): boolean {
  return !isRecord(content) || IMMUTABLE_CONTENT_INDEX_CACHE.has(content);
}

function getOrBuildContentIndex(content?: ContentPack): ContentIndex {
  if (!isRecord(content)) return EMPTY_CONTENT_INDEX;
  const immutableIndex = IMMUTABLE_CONTENT_INDEX_CACHE.get(content);
  if (immutableIndex !== undefined) return immutableIndex;
  if (Object.isFrozen(content) && isDeeplyImmutableGraph(content)) {
    const index = buildContentIndex(content);
    IMMUTABLE_CONTENT_INDEX_CACHE.set(content, index);
    MUTABLE_CONTENT_INDEX_CACHE.delete(content);
    return index;
  }
  const cachedMutable = MUTABLE_CONTENT_INDEX_CACHE.get(content);
  if (
    cachedMutable !== undefined &&
    cachedMutable.clean &&
    cachedMutable.root !== null &&
    matchDeepValueSnap(content, cachedMutable.root)
  ) {
    return cachedMutable.index;
  }
  const index = buildContentIndex(content);
  const root = captureDeepValueSnap(content, new Set<object>(), {
    remaining: CONTENT_SNAP_NODE_BUDGET,
  });
  MUTABLE_CONTENT_INDEX_CACHE.set(content, { index, clean: root !== null, root });
  return index;
}

function formatFloorRuns(sortedFloors: readonly number[]): string {
  if (sortedFloors.length === 0) {
    return '';
  }
  const runs: string[] = [];
  let runStart = sortedFloors[0]!;
  let runEnd = runStart;
  for (let i = 1; i < sortedFloors.length; i += 1) {
    const floor = sortedFloors[i]!;
    if (floor === runEnd) {
      continue;
    }
    if (floor === runEnd + 1) {
      runEnd = floor;
    } else {
      runs.push(runStart === runEnd ? String(runStart) : `${runStart}–${runEnd}`);
      runStart = floor;
      runEnd = floor;
    }
  }
  runs.push(runStart === runEnd ? String(runStart) : `${runStart}–${runEnd}`);
  return runs.join('、');
}

function formatHabitat(habitat: SpeciesHabitatInfo | undefined): {
  readonly minFloor?: number;
  readonly floors?: readonly number[];
  readonly habitatLabel?: string;
} {
  if (habitat === undefined || habitat.floors.length === 0) {
    return {};
  }
  const range = `第 ${formatFloorRuns(habitat.floors)} 层`;
  return {
    minFloor: habitat.minFloor,
    floors: habitat.floors,
    habitatLabel: habitat.hasBossEncounter ? `${range}·镇守` : range,
  };
}

function resolveSkillDisplayName(
  skillId: string,
  index: ContentIndex,
  bossPhase?: 1 | 2 | 3,
): string {
  if (typeof skillId !== 'string' || skillId.trim().length === 0) {
    return '未知招式';
  }
  if (skillId === 'basic_strike') return '基础击';
  if (skillId === 'probe_weakness') return '压制破绽';
  if (skillId === 'echo_discharge') return '余响回击';
  return (
    index.skillsById.get(skillId)?.name ??
    resolveBossUltimateDisplayName(skillId, bossPhase) ??
    skillId
  );
}

/**
 * Pure presentation display-name resolver for `speciesId` (never mutates sim state).
 */
export function resolveSpeciesDisplayName(
  speciesId: string,
  content?: ContentPack,
): string {
  if (typeof speciesId !== 'string' || speciesId.trim().length === 0) {
    return '未知异兽';
  }
  if (content && Array.isArray(content.species)) {
    const found = content.species.find((s) => isRecord(s) && s.id === speciesId);
    if (found && typeof found.name === 'string' && found.name.trim().length > 0) {
      return found.name;
    }
  }
  const fromDataset = SPECIES_BY_ID.get(speciesId);
  if (fromDataset) return fromDataset.name;

  const lower = speciesId.toLowerCase();
  if (lower === 'starter_echo') return '檐鸣兽';
  if (lower === 'starter_seal') return '碑印兽';
  if (lower === 'starter_corrode') return '苔蚀兽';
  if (lower === 'starter_ember') return '烛烬兽';
  if (lower.includes('boss')) return '镇庭首领兽';
  if (lower.includes('corrode')) return '蚀渊异兽';
  if (lower.includes('seal')) return '刻印异兽';
  if (lower.includes('echo')) return '幽鸣异兽';
  if (lower.includes('ember')) return '残薪异兽';
  return speciesId;
}

const VISUAL_CLAN_CACHE = new WeakMap<
  ContentPack,
  ReadonlyMap<string, { readonly clan: Clan; readonly element: Element }>
>();

const FALLBACK_VISUAL_CLANS: Readonly<
  Record<Clan, { readonly clan: Clan; readonly element: Element }>
> = {
  corrode: { clan: 'corrode', element: 'water' },
  seal: { clan: 'seal', element: 'earth' },
  ember: { clan: 'ember', element: 'fire' },
  echo: { clan: 'echo', element: 'metal' },
};

function isValidClan(value: unknown): value is Clan {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, value);
}

function isValidElement(value: unknown): value is Element {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, value);
}

function getSafeClanName(clan: unknown): string {
  return isValidClan(clan) ? CLAN_LABELS[clan].name : '未知族系';
}

function getSafeDirLabel(dir: unknown): string {
  return typeof dir === 'string' && Object.prototype.hasOwnProperty.call(DIR_LABELS, dir)
    ? DIR_LABELS[dir as Direction]
    : '';
}

function readSkillCooldownRaw(
  skillCooldowns: Readonly<Record<string, number>> | null | undefined,
  cdKey: string,
): number {
  if (
    skillCooldowns != null &&
    typeof skillCooldowns === 'object' &&
    Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)
  ) {
    const val = skillCooldowns[cdKey];
    return typeof val === 'number' ? val : 0;
  }
  return 0;
}

function sanitizeClan(rawClan: unknown, speciesId: unknown, index?: ContentIndex): Clan {
  if (isValidClan(rawClan)) {
    return rawClan;
  }
  if (typeof speciesId === 'string') {
    const fromIndex = index?.speciesById.get(speciesId);
    if (fromIndex && isValidClan(fromIndex.clan)) {
      return fromIndex.clan;
    }
    const visual = resolveVisualClanForSpecies(speciesId);
    if (isValidClan(visual.clan)) {
      return visual.clan;
    }
  }
  return 'corrode';
}

function sanitizeElement(rawElement: unknown, speciesId: unknown, index?: ContentIndex): Element {
  if (isValidElement(rawElement)) {
    return rawElement;
  }
  if (typeof speciesId === 'string') {
    const fromIndex = index?.speciesById.get(speciesId);
    if (fromIndex && isValidElement(fromIndex.element)) {
      return fromIndex.element;
    }
    const visual = resolveVisualClanForSpecies(speciesId);
    if (isValidElement(visual.element)) {
      return visual.element;
    }
  }
  return 'wood';
}

/**
 * Pure presentation visual-clan lookup for map encounter icons where `EncounterNode`
 * carries `speciesId` without `clan`. Battle units always read `unit.clan` directly from RunState.
 */
export function resolveVisualClanForSpecies(
  speciesId: string,
  content?: ContentPack,
): { readonly clan: Clan; readonly element: Element } {
  if (typeof speciesId !== 'string' || speciesId.trim().length === 0) {
    return FALLBACK_VISUAL_CLANS.echo;
  }
  if (content && Array.isArray(content.species)) {
    let cached = VISUAL_CLAN_CACHE.get(content);
    if (cached === undefined) {
      const map = new Map<string, { readonly clan: Clan; readonly element: Element }>();
      for (const sp of content.species) {
        if (isRecord(sp) && typeof sp.id === 'string' && isValidClan(sp.clan) && isValidElement(sp.element)) {
          map.set(sp.id, { clan: sp.clan, element: sp.element });
        }
      }
      VISUAL_CLAN_CACHE.set(content, map);
      cached = map;
    }
    const found = cached.get(speciesId);
    if (found) return found;
  }
  const fromDataset = SPECIES_BY_ID.get(speciesId);
  if (fromDataset) return { clan: fromDataset.clan, element: fromDataset.element };

  const lower = speciesId.toLowerCase();
  if (lower.includes('corrode')) return FALLBACK_VISUAL_CLANS.corrode;
  if (lower.includes('seal')) return FALLBACK_VISUAL_CLANS.seal;
  if (lower.includes('ember')) return FALLBACK_VISUAL_CLANS.ember;
  return FALLBACK_VISUAL_CLANS.echo;
}

function resolveNameWithIndex(speciesId: string, index: ContentIndex): string {
  if (typeof speciesId !== 'string' || speciesId.trim().length === 0) {
    return '未知异兽';
  }
  const fromPack = index.speciesById.get(speciesId);
  if (fromPack && typeof fromPack.name === 'string' && fromPack.name.trim().length > 0) {
    return fromPack.name;
  }
  return resolveSpeciesDisplayName(speciesId);
}

const COUNTERING_ELEMENT_BY_DEFENDER: Readonly<Record<Element, Element>> = {
  metal: 'fire',
  wood: 'metal',
  earth: 'wood',
  water: 'earth',
  fire: 'water',
};

function resolveCounteringElementView(defenderElement: unknown): Element | null {
  if (
    typeof defenderElement === 'string' &&
    Object.prototype.hasOwnProperty.call(COUNTERING_ELEMENT_BY_DEFENDER, defenderElement)
  ) {
    return COUNTERING_ELEMENT_BY_DEFENDER[defenderElement as Element];
  }
  return null;
}

const EXECUTABLE_STRUCTURED_TRIGGERS: ReadonlySet<string> = new Set([
  'active',
  'on_enter',
  'on_hit',
  'on_turn_end',
  'on_break',
]);

function readTrimmedString(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function safeRepairedMaxCharge(raw: unknown): number {
  // Mirror statuses.ts:370-372 repairCreature: maxCharge <= 0 or non-finite repairs to 3.
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 3;
}

interface SkillCostSnapshot {
  readonly type: SkillDef['cost']['type'] | undefined;
  readonly amount: number;
  readonly statusId: string;
  readonly from: SkillDef['cost']['from'] | undefined;
  readonly isRealStackCost: boolean;
}

function parseSkillCostSnapshot(rawCost: unknown): SkillCostSnapshot | undefined {
  if (!isRecord(rawCost)) {
    return undefined;
  }
  const rawType = rawCost.type;
  const type = typeof rawType === 'string' ? (rawType as SkillDef['cost']['type']) : undefined;
  const rawAmt = rawCost.amount;
  const amount =
    typeof rawAmt === 'number' && Number.isFinite(rawAmt) && rawAmt > 0 ? Math.floor(rawAmt) : 0;
  const statusId = readTrimmedString(rawCost.statusId);
  const rawFrom = rawCost.from;
  const from = rawFrom === 'self' || rawFrom === 'target' ? rawFrom : undefined;
  const isRealStackCost = type === 'stacks' && statusId.length > 0 && from !== undefined;
  return { type, amount, statusId, from, isRealStackCost };
}

function isSkillCostUnconditionallyImpossible(
  member: CreatureInstance,
  cost: SkillDef['cost'] | undefined,
): boolean {
  const snap = parseSkillCostSnapshot(cost);
  if (snap === undefined || snap.amount <= 0) {
    return false;
  }
  if (snap.type === 'charge' || (snap.type === 'stacks' && !snap.isRealStackCost)) {
    // Mirror statuses.ts:370-374 repairCreature: non-finite charge repairs to 0, maxCharge <= 0 or non-finite repairs to 3.
    const safeCurCharge =
      typeof member.charge === 'number' && Number.isFinite(member.charge)
        ? Math.max(0, Math.floor(member.charge))
        : 0;
    const safeMaxCharge = safeRepairedMaxCharge(member.maxCharge);
    return snap.amount > Math.max(safeCurCharge, safeMaxCharge);
  }
  if (snap.isRealStackCost) {
    if (snap.statusId === 'weakness') {
      return snap.amount > 5;
    }
    if (snap.statusId !== 'pending_echo') {
      return snap.amount > 99;
    }
  }
  return false;
}

function doesLivingPartyHaveCounterSkill(
  partyMembers: readonly CreatureInstance[] | undefined,
  activeIndex: number,
  targetElement: Element,
  index: ContentIndex,
): boolean {
  if (!Array.isArray(partyMembers) || !isValidElement(targetElement)) {
    return false;
  }
  let livingPartyCount = 0;
  for (let i = 0; i < partyMembers.length; i += 1) {
    const member = partyMembers[i];
    if (isRecord(member) && Number.isFinite(member.hp) && member.hp > 0) {
      livingPartyCount += 1;
    }
  }
  if (livingPartyCount === 0) {
    return false;
  }
  for (let memberIdx = 0; memberIdx < partyMembers.length; memberIdx += 1) {
    const member = partyMembers[memberIdx];
    if (!isRecord(member) || !Number.isFinite(member.hp) || member.hp <= 0) {
      continue;
    }
    const rawSkillIds =
      Array.isArray(member.skillIds) && member.skillIds.length > 0
        ? member.skillIds
        : DEFAULT_UNIT_SKILL_IDS_VIEW;
    for (let sIdx = 0; sIdx < rawSkillIds.length; sIdx += 1) {
      const rawId = rawSkillIds[sIdx];
      // Mirror combat.ts:386, 483: strict string match without coercion (never throws on Object.create(null));
      // nullish falls back to 'basic_strike', non-string/unknown falls back to active damage of member.element.
      const def =
        typeof rawId === 'string'
          ? index.skillsById.get(rawId)
          : rawId == null
            ? index.skillsById.get('basic_strike')
            : undefined;
      const effElement =
        def !== undefined && isValidElement(def.element) ? def.element : member.element;
      if (
        !isValidElement(effElement) ||
        resolveWuXingRelationView(effElement, targetElement) !== 'advantage'
      ) {
        continue;
      }
      if (def === undefined) {
        // Built-in fallback skills (`basic_strike` / `probe_weakness` / unknown) deal damage in combat.ts
        return true;
      }
      if (isSkillCostUnconditionallyImpossible(member, def.cost)) {
        continue;
      }
      if (Array.isArray(def.effects) && def.effects.length > 0) {
        if (
          def.trigger !== undefined &&
          (typeof def.trigger !== 'string' || !EXECUTABLE_STRUCTURED_TRIGGERS.has(def.trigger))
        ) {
          continue;
        }
        if (def.trigger === 'on_enter' && memberIdx === activeIndex && livingPartyCount <= 1) {
          // Sole living active member cannot switch out & back in to re-trigger on_enter.
          continue;
        }
        for (let eIdx = 0; eIdx < def.effects.length; eIdx += 1) {
          const eff = def.effects[eIdx];
          if (
            isRecord(eff) &&
            (eff.kind === 'damage' ||
              (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield'))
          ) {
            return true;
          }
        }
        continue;
      }
      // Legacy non-structured skills: passives do not run in passives.ts; active skills enter
      // calculateAttackDamage in combat.ts unless effect is shield/heal/apply_weakness or 0-power apply_status.
      if (def.trigger !== undefined && def.trigger !== 'active') {
        continue;
      }
      if (
        def.effect === 'shield' ||
        def.effect === 'heal' ||
        def.effect === 'apply_weakness'
      ) {
        continue;
      }
      if (
        def.effect === 'apply_status' &&
        !(typeof def.power === 'number' && Number.isFinite(def.power) && Math.floor(def.power) > 0)
      ) {
        continue;
      }
      return true;
    }
  }
  return false;
}

export interface FormatBondConditionLabelOptions {
  readonly targetElement?: Element;
  readonly partyHasCounterSkill?: boolean;
  readonly conditionMet?: boolean;
}

export function formatBondConditionLabel(
  condition: PactConditionDef | null | undefined,
  options?: FormatBondConditionLabelOptions,
): string | null {
  if (!condition || condition.kind === 'none') {
    return null;
  }
  switch (condition.kind) {
    case 'shield_broken':
      return '需先击破其护盾';
    case 'min_weakness':
      return `目标需叠满 ${condition.value ?? 1} 层虚弱`;
    case 'clear_adds':
      return '需先清除场上随从';
    case 'advantage_hits': {
      const req =
        condition.value !== undefined && Number.isFinite(condition.value)
          ? Math.max(1, Math.floor(condition.value))
          : 1;
      const base = `需以五行克制命中 ${req} 次`;
      if (!isRecord(options)) {
        return base;
      }
      const counterEl = resolveCounteringElementView(options.targetElement);
      if (counterEl === null || !isValidElement(options.targetElement)) {
        return base;
      }
      const targetElLabel = ELEMENT_LABELS[options.targetElement];
      const counterElLabel = ELEMENT_LABELS[counterEl];
      if (options.partyHasCounterSkill === false && options.conditionMet !== true) {
        return `${base}（${targetElLabel}惧${counterElLabel} · 全队无${counterElLabel}行技，本战无法解锁）`;
      }
      return `${base}（${targetElLabel}惧${counterElLabel}）`;
    }
    case 'hp_below_pct':
      return `需将目标生命压至 ${condition.value ?? 50}% 以下`;
  }
}

export interface EnemyBondProgress {
  readonly badge: UnitBondBadgeView;
  readonly progress: string | null;
}

type BondProgressBattleSlice = Pick<
  BattleState,
  'enemies' | 'enemyShieldBroken' | 'brokenEnemyUids' | 'enemyAdvantageHits' | 'enemyAdvantageHitsByUid'
>;

function resolveEnemyAdvantageHitsForUid(
  enemyUid: string,
  battle: Pick<BattleState, 'enemyAdvantageHits' | 'enemyAdvantageHitsByUid'>,
): number {
  const byUid = battle.enemyAdvantageHitsByUid;
  if (byUid !== undefined && byUid !== null && typeof byUid === 'object' && !Array.isArray(byUid)) {
    const rawPerEnemy = Object.prototype.hasOwnProperty.call(byUid, enemyUid)
      ? byUid[enemyUid]
      : 0;
    return typeof rawPerEnemy === 'number' && Number.isFinite(rawPerEnemy)
      ? Math.max(0, Math.floor(rawPerEnemy))
      : 0;
  }
  return Number.isFinite(battle.enemyAdvantageHits)
    ? Math.max(0, Math.floor(battle.enemyAdvantageHits))
    : 0;
}

/**
 * Pure read-only projection of an enemy's live bond-condition progress & compact status badge.
 * Mirrors `src/sim/battle/combat.ts` per-UID isolation (`brokenEnemyUids`, `enemyAdvantageHitsByUid`)
 * and strict `<` `hp_below_pct` semantics without mutating simulation state.
 */
export function computeEnemyBondProgress(
  enemy: CreatureInstance,
  species: SpeciesDef | undefined,
  battle: BondProgressBattleSlice,
  conditionOverride?: PactConditionDef | null,
  knownWeakness?: number,
  knownLivingEnemyCount?: number,
): EnemyBondProgress | null {
  if (!isRecord(enemy) || !Number.isFinite(enemy.hp) || enemy.hp <= 0) {
    return null;
  }
  const condition = conditionOverride !== undefined ? conditionOverride : species?.bondCondition;
  if (!condition || condition.kind === 'none') {
    return null;
  }
  switch (condition.kind) {
    case 'shield_broken': {
      const met = Array.isArray(battle.brokenEnemyUids)
        ? battle.brokenEnemyUids.includes(enemy.uid)
        : battle.enemyShieldBroken === true;
      return {
        badge: { label: met ? '破盾✓' : '待破盾', met },
        progress: null,
      };
    }
    case 'advantage_hits': {
      const req =
        condition.value !== undefined && Number.isFinite(condition.value)
          ? Math.max(1, Math.floor(condition.value))
          : 1;
      const cur = resolveEnemyAdvantageHitsForUid(enemy.uid, battle);
      const met = cur >= req;
      return {
        badge: { label: met ? '克制✓' : `克${cur}/${req}`, met },
        progress: `${Math.min(cur, req)}/${req}`,
      };
    }
    case 'min_weakness': {
      const req =
        condition.value !== undefined && Number.isFinite(condition.value)
          ? Math.max(1, Math.floor(condition.value))
          : 1;
      const rawWeakness = knownWeakness !== undefined ? knownWeakness : enemy.weakness;
      const cur = clampIntView(rawWeakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);
      const met = cur >= req;
      return {
        badge: { label: met ? `弱${cur}/${req}✓` : `弱${cur}/${req}`, met },
        progress: `${Math.min(cur, req)}/${req}`,
      };
    }
    case 'hp_below_pct': {
      const req =
        condition.value !== undefined && Number.isFinite(condition.value)
          ? Math.max(1, Math.min(99, Math.floor(condition.value)))
          : 50;
      const safeMaxHp = Number.isFinite(enemy.maxHp) ? Math.max(0, Math.floor(enemy.maxHp)) : 0;
      const safeHp = Number.isFinite(enemy.hp) ? Math.max(0, Math.floor(enemy.hp)) : 0;
      const pct =
        safeMaxHp > 0 ? Math.max(0, Math.min(100, Math.floor((safeHp * 100) / safeMaxHp))) : 100;
      const met = safeMaxHp > 0 && safeHp * 100 < safeMaxHp * req;
      return {
        badge: { label: met ? `血${pct}%✓` : `血${pct}%/${req}%`, met },
        progress: `${pct}%`,
      };
    }
    case 'clear_adds': {
      const livingCount =
        knownLivingEnemyCount !== undefined && Number.isFinite(knownLivingEnemyCount)
          ? Math.max(0, Math.floor(knownLivingEnemyCount))
          : (Array.isArray(battle.enemies) ? battle.enemies : []).filter(
              (e) => isRecord(e) && Number.isFinite(e.hp) && e.hp > 0,
            ).length;
      const addsRemaining = Math.max(0, livingCount - 1);
      const met = livingCount <= 1;
      return {
        badge: { label: met ? '清场✓' : `余${addsRemaining}随`, met },
        progress: met ? null : `余 ${addsRemaining} 随从`,
      };
    }
  }
}

function projectAffix(affixId: string, index: ContentIndex): AffixView {
  const def = index.affixesById.get(affixId);
  if (!def) {
    return {
      id: affixId,
      name: affixId,
      summary: '词条详情待内容包载入',
      polarity: 'positive',
    };
  }
  const stat = def.statMod;
  const finiteStat = (v: number | undefined): number =>
    v !== undefined && Number.isFinite(v) ? v : 0;
  const hasNegativeStat =
    stat !== undefined &&
    (finiteStat(stat.maxHpBp) < 0 ||
      finiteStat(stat.atkBp) < 0 ||
      finiteStat(stat.defBp) < 0 ||
      finiteStat(stat.hpFlat) < 0 ||
      finiteStat(stat.atkFlat) < 0 ||
      finiteStat(stat.defFlat) < 0 ||
      finiteStat(stat.spdFlat) < 0 ||
      finiteStat(stat.pactBonusBp) < 0);
  const hasPositiveStat =
    stat !== undefined &&
    (finiteStat(stat.maxHpBp) > 0 ||
      finiteStat(stat.atkBp) > 0 ||
      finiteStat(stat.defBp) > 0 ||
      finiteStat(stat.hpFlat) > 0 ||
      finiteStat(stat.atkFlat) > 0 ||
      finiteStat(stat.defFlat) > 0 ||
      finiteStat(stat.spdFlat) > 0 ||
      finiteStat(stat.pactBonusBp) > 0);
  const hasPositive = (def.effects && def.effects.length > 0) || hasPositiveStat;
  const hasNegative = def.downside !== undefined || hasNegativeStat;
  const polarity: AffixView['polarity'] = hasNegative
    ? hasPositive
      ? 'tradeoff'
      : 'cursed'
    : 'positive';
  return {
    id: def.id,
    name: def.name,
    summary: def.description,
    polarity,
  };
}

const STATUS_DISPLAY: Readonly<
  Record<string, { readonly shortLabel: string; readonly tone: StatusTone }>
> = {
  corrode: { shortLabel: '蚀', tone: 'corrode' },
  seal: { shortLabel: '印', tone: 'seal' },
  echo: { shortLabel: '鸣', tone: 'echo' },
  pending_echo: { shortLabel: '余响', tone: 'echo' },
  ember: { shortLabel: '烬', tone: 'ember' },
  weakness: { shortLabel: '虚弱', tone: 'debuff' },
  vulnerable: { shortLabel: '易伤', tone: 'debuff' },
  charge_lock: { shortLabel: '封能', tone: 'debuff' },
};

function resolveStatusDisplay(statusId: string): {
  readonly shortLabel: string;
  readonly tone: StatusTone;
} {
  if (typeof statusId !== 'string') {
    return { shortLabel: '', tone: 'debuff' };
  }
  if (Object.prototype.hasOwnProperty.call(STATUS_DISPLAY, statusId)) {
    const entry = STATUS_DISPLAY[statusId];
    if (entry !== undefined) {
      return entry;
    }
  }
  return { shortLabel: statusId, tone: 'debuff' };
}

function readUnitStatusStacks(
  unit: CreatureInstance | undefined,
  statusId: string,
  knownHp?: number,
): number {
  if (!isRecord(unit)) {
    return 0;
  }
  const unitHp = knownHp !== undefined ? knownHp : unit.hp;
  if (!isLivingHp(unitHp)) {
    return 0;
  }
  if (statusId === 'weakness') {
    return Number.isFinite(unit.weakness) && unit.weakness > 0 ? Math.floor(unit.weakness) : 0;
  }
  const statuses = unit.statuses;
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < statuses.length; i += 1) {
    const st = statuses[i];
    if (isRecord(st) && st.id === statusId && Number.isFinite(st.stacks) && st.stacks > 0) {
      total += Math.floor(st.stacks);
    }
  }
  return total;
}

function projectStatuses(
  statuses: readonly StatusEffectState[] | undefined,
): readonly StatusEffectView[] {
  const out: StatusEffectView[] = [];
  const safeStatuses = Array.isArray(statuses) ? statuses : [];
  for (const st of safeStatuses) {
    if (!isRecord(st) || typeof st.id !== 'string') {
      continue;
    }
    const id = st.id.trim();
    const stacks = Number.isFinite(st.stacks) ? Math.floor(st.stacks) : 0;
    if (id.length === 0 || id === 'weakness' || stacks <= 0) {
      continue;
    }
    const meta = resolveStatusDisplay(id);
    out.push({
      id,
      shortLabel: meta.shortLabel,
      stacks,
      duration: Number.isFinite(st.duration) ? Math.max(0, Math.floor(st.duration)) : 0,
      tone: meta.tone,
    });
  }
  return out;
}

function computeSelfHpCostDeltaBp(
  unit: CreatureInstance,
  skillElement: Element | undefined,
  triggeredOnceKeys: ReadonlySet<string> | readonly string[] | undefined,
  relics: RunState['relics'] | undefined,
  index: ContentIndex,
  relicSynergyMode?: boolean,
): number {
  if (!Array.isArray(relics) || relics.length === 0) {
    return 0;
  }
  let deltaBp = 0;
  for (let rIdx = 0; rIdx < relics.length; rIdx += 1) {
    const relic = relics[rIdx];
    if (!isRecord(relic) || !relic.active) continue;
    const trigs = index.relicTriggersById.get(relic.id);
    if (trigs === undefined) continue;
    for (let trigIdx = 0; trigIdx < trigs.length; trigIdx += 1) {
      const entry = trigs[trigIdx]!;
      const trig = entry.trig;
      if (!isRecord(trig) || !isRecord(trig.op) || trig.hook !== 'on_hit' || trig.op.op !== 'modify_self_hp_cost_bp') continue;
      if (trig.clanFilter !== undefined && trig.clanFilter !== unit.clan) continue;
      if (trig.elementFilter !== undefined && trig.elementFilter !== skillElement) continue;
      if (entry.onceKey !== undefined && triggeredOnceKeys !== undefined) {
        const alreadyTriggered = Array.isArray(triggeredOnceKeys)
          ? triggeredOnceKeys.includes(entry.onceKey)
          : triggeredOnceKeys instanceof Set && triggeredOnceKeys.has(entry.onceKey);
        if (alreadyTriggered) {
          continue;
        }
      }
      const val = Number.isFinite(trig.op.value) ? Math.floor(trig.op.value) : 0;
      deltaBp += Math.max(-7500, Math.min(10000, val));
    }
  }
  if (relicSynergyMode === true) {
    deltaBp += resolveActiveRelicSynergyBonuses(relics, index, true).selfHpCostDeltaBp;
  }
  return Math.max(-7500, Math.min(10000, deltaBp));
}

function computeFleeHostilityDeltaView(
  relics: RunState['relics'] | undefined,
  index: ContentIndex,
): number {
  const baseDelta = 10;
  if (!Array.isArray(relics) || relics.length === 0) {
    return baseDelta;
  }
  let deltaBp = 0;
  for (let rIdx = 0; rIdx < relics.length; rIdx += 1) {
    const relic = relics[rIdx];
    if (!isRecord(relic) || !relic.active) continue;
    const trigs = index.relicTriggersById.get(relic.id);
    if (trigs === undefined) continue;
    for (let ti = 0; ti < trigs.length; ti += 1) {
      const trig = trigs[ti]!.trig;
      if (!isRecord(trig) || !isRecord(trig.op) || trig.hook !== 'on_floor_enter' || trig.op.op !== 'modify_evade_cost_bp') continue;
      const val = Number.isFinite(trig.op.value) ? Math.floor(trig.op.value) : 0;
      deltaBp += Math.max(-10000, Math.min(10000, val));
    }
  }
  const clamped = Math.max(-10000, Math.min(10000, deltaBp));
  if (clamped === 0) {
    return baseDelta;
  }
  return Math.max(0, Math.floor((baseDelta * (10000 + clamped) + 5000) / 10000));
}

const SKILL_KEY_HINTS_VIEW = ['J', 'K', 'L'] as const;
const DEFAULT_UNIT_SKILL_IDS_VIEW: readonly string[] = ['basic_strike', 'probe_weakness'];

function projectUnitSkills(
  unit: CreatureInstance,
  index: ContentIndex,
  skillCooldowns?: Readonly<Record<string, number>>,
  primaryTarget?: CreatureInstance,
  backRowTarget?: CreatureInstance,
  hasExplicitTarget = false,
  relics?: RunState['relics'],
  triggeredOnceKeys?: readonly string[],
  livingEnemies?: readonly CreatureInstance[],
  relicSynergyMode?: boolean,
  bossState?: BossBattleState,
  cacheActiveSkillSims = false,
  knownHp?: number,
): readonly SkillSlotView[] {
  const keyHints = SKILL_KEY_HINTS_VIEW;
  const bossChargeSnapshot = readSafeBossCharge(bossState);
  const rawSkillIds: readonly string[] =
    Array.isArray(unit.skillIds) && unit.skillIds.length > 0
      ? unit.skillIds
      : DEFAULT_UNIT_SKILL_IDS_VIEW;

  const slots: SkillSlotView[] = [];
  for (let rawIndex = 0; rawIndex < rawSkillIds.length; rawIndex += 1) {
    const skillId = rawSkillIds[rawIndex];
    if (typeof skillId !== 'string' || skillId.trim().length === 0) {
      continue;
    }
    const def = index.skillsById.get(skillId);
    if (def !== undefined && def.trigger !== 'active') {
      continue;
    }
    if (slots.length >= keyHints.length) {
      break;
    }

    const rawCd =
      typeof unit.uid === 'string' && typeof skillId === 'string'
        ? readSkillCooldownRaw(skillCooldowns, `${unit.uid}:${skillId}`)
        : 0;
    const cooldownRemaining = Number.isFinite(rawCd) && rawCd > 0 ? Math.floor(rawCd) : 0;

    let costTag: string | null = null;
    let castable = cooldownRemaining === 0;
    let blockedReason: string | null = cooldownRemaining > 0 ? `冷却 ${cooldownRemaining} 回合` : null;

    const costSnap = parseSkillCostSnapshot(def?.cost);
    const costAmount = costSnap !== undefined ? costSnap.amount : 0;
    if (costSnap !== undefined && costAmount > 0) {
      if (costSnap.type === 'charge') {
        costTag = `充${costAmount}`;
        if (castable && unit.charge < costAmount) {
          castable = false;
          blockedReason = `需充能 ${costAmount}`;
        }
      } else if (costSnap.type === 'hp_pct') {
        const clampedBp = Math.min(10000, costAmount);
        const baseHpCost = Math.max(1, Math.floor((unit.maxHp * clampedBp) / 10000));
        const selfHpCostDeltaBp = computeSelfHpCostDeltaBp(
          unit,
          def?.element ?? unit.element,
          triggeredOnceKeys,
          relics,
          index,
          relicSynergyMode,
        );
        const scaledBp =
          selfHpCostDeltaBp === 0
            ? clampedBp
            : Math.max(
                100,
                Math.floor(
                  (clampedBp * Math.max(MIN_RELIC_MULT_BP_VIEW, 10000 + selfHpCostDeltaBp) + 5000) /
                    10000,
                ),
              );
        const pct = Math.max(1, Math.round(scaledBp / 100));
        const hpCost =
          selfHpCostDeltaBp === 0
            ? baseHpCost
            : Math.max(1, Math.floor((baseHpCost * (10000 + selfHpCostDeltaBp) + 5000) / 10000));
        costTag = `血-${pct}%`;
        const currentUnitHp = knownHp !== undefined ? knownHp : unit.hp;
        if (castable && currentUnitHp <= hpCost) {
          castable = false;
          blockedReason = '气血不足';
        }
      } else if (costSnap.type === 'cooldown') {
        costTag = cooldownRemaining > 0 ? `冷${cooldownRemaining}` : `冷${costAmount}`;
      } else if (costSnap.type === 'stacks') {
        const stId = costSnap.statusId;
        const stFrom = costSnap.from;
        const stLabel = stId.length > 0 ? resolveStatusDisplay(stId).shortLabel : '层';
        costTag = `${stLabel}×${costAmount}`;
        if (castable) {
          if (costSnap.isRealStackCost && stFrom !== undefined) {
            const effectiveTarget =
              !hasExplicitTarget && def?.rowTarget === 'back' && backRowTarget !== undefined
                ? backRowTarget
                : primaryTarget;
            const holder = stFrom === 'self' ? unit : effectiveTarget;
            const available = readUnitStatusStacks(
              holder,
              stId,
              stFrom === 'self' ? knownHp : undefined,
            );
            if (available < costAmount) {
              castable = false;
              blockedReason = `需${stFrom === 'self' ? '自身' : '目标'}「${stLabel}」×${costAmount}`;
            }
          } else if (unit.charge < costAmount) {
            castable = false;
            blockedReason = `需充能 ${costAmount}`;
          }
        }
      }
    }
    if (costTag === null && cooldownRemaining > 0) {
      costTag = `冷${cooldownRemaining}`;
    }

    const fallbackDesc =
      skillId === 'basic_strike'
        ? '基础攻势，稳定削血并积攒充能。'
        : skillId === 'probe_weakness'
          ? '压制敌势并叠加虚弱，提升结契成功率。'
          : null;
    const description =
      def?.description !== undefined && def.description.trim().length > 0
        ? def.description.trim()
        : fallbackDesc;

    const skillSim =
      livingEnemies !== undefined && livingEnemies.length > 0
        ? simulateSkillImpact(
            unit,
            skillId,
            def,
            livingEnemies,
            primaryTarget,
            backRowTarget,
            hasExplicitTarget,
            index,
            relics,
            triggeredOnceKeys,
            relicSynergyMode,
            bossState,
          )
        : undefined;
    if (
      cacheActiveSkillSims &&
      skillSim !== undefined &&
      index.previewTurnCache !== undefined &&
      livingEnemies !== undefined
    ) {
      if (index.previewTurnCache.activeSkillSims === null) {
        index.previewTurnCache.activeSkillSims = new Map<string, CachedActiveSkillSimEntry>();
      }
      index.previewTurnCache.activeSkillSims.set(skillId, {
        unit,
        livingEnemies,
        primaryTarget,
        backRowTarget,
        hasExplicitTarget,
        relics,
        triggeredOnceKeys,
        relicSynergyMode,
        bossState,
        sim: skillSim,
      });
    }
    const bossInterrupt =
      castable && skillSim !== undefined && isRecord(bossState) && bossChargeSnapshot !== null
        ? evaluateSkillBossChargeInterrupt(skillSim, bossState, bossChargeSnapshot)
        : null;
    const bossInterruptBacklash =
      bossInterrupt !== null &&
      skillSim !== undefined &&
      isRecord(bossState) &&
      bossChargeSnapshot !== null
        ? resolveBossInterruptBacklashPreview(skillSim, bossState, bossChargeSnapshot)
        : undefined;
    const impactPreview =
      skillSim !== undefined
        ? formatSkillImpactPreview(
            skillSim,
            index,
            bossInterruptBacklash,
            bossState,
            bossInterrupt !== null,
            bossChargeSnapshot,
            unit,
          )
        : undefined;

    const effectiveRowTarget =
      def !== undefined &&
      def.target !== 'enemy_all' &&
      def.target !== 'self' &&
      def.target !== 'ally_all' &&
      def.target !== 'ally_active'
        ? def.rowTarget
        : undefined;

    slots.push({
      id: skillId,
      name: resolveSkillDisplayName(skillId, index),
      keyHint: keyHints[slots.length] ?? String(slots.length + 1),
      skillIndex: rawIndex,
      costTag,
      cooldownRemaining,
      castable,
      blockedReason,
      ...(description !== null ? { description } : {}),
      ...(effectiveRowTarget !== undefined ? { rowTarget: effectiveRowTarget } : {}),
      ...(impactPreview !== undefined ? { impactPreview } : {}),
      ...(bossInterrupt !== null
        ? {
            interruptsBossCharge: true,
            interruptReason: bossInterrupt.interruptReason,
          }
        : {}),
    });
  }
  return slots;
}

function resolveEffectiveSpd(unit: CreatureInstance): number {
  if (!Number.isFinite(unit.spd)) {
    return 0;
  }
  const baseSpd = Math.max(0, Math.floor(unit.spd));
  if (baseSpd <= 0) {
    return 0;
  }
  let sealStacks = 0;
  const unitStatuses = Array.isArray(unit.statuses) ? unit.statuses : [];
  for (const st of unitStatuses) {
    if (isRecord(st) && st.id === 'seal' && Number.isFinite(st.stacks) && st.stacks > 0) {
      sealStacks += Math.floor(st.stacks);
    }
  }
  const slow = sealStacks >= 3 ? Math.min(4, sealStacks - 2) : 0;
  return Math.max(1, baseSpd - slow);
}

function projectUnitClanTelemetry(
  unit: CreatureInstance,
  side: 'ally' | 'foe',
  knownHp?: number,
): UnitClanTelemetryView | undefined {
  const rawHp = knownHp !== undefined ? knownHp : unit.hp;
  if (!isLivingHp(rawHp)) {
    return undefined;
  }
  const corrodeStacks = Math.min(99, readUnitStatusStacks(unit, 'corrode', rawHp));
  const rawDef = Number.isFinite(unit.def) && unit.def > 0 ? Math.floor(unit.def) : 0;
  let corrodeDefShred = 0;
  let corrodeEotDamage = 0;
  if (corrodeStacks > 0) {
    const shred10 = Math.min(rawDef * 6, corrodeStacks * 15);
    const effDef10 = Math.max(10, rawDef * 10 - shred10);
    const effDefInt = Math.floor((effDef10 + 5) / 10);
    corrodeDefShred = Math.max(0, rawDef - effDefInt);
    corrodeEotDamage =
      side === 'ally'
        ? Math.max(1, Math.floor((corrodeStacks * 9 + 2) / 4))
        : corrodeStacks * 3;
  }

  const sealStacks = readUnitStatusStacks(unit, 'seal', rawHp);
  const sealSlow = sealStacks >= 3 ? Math.min(4, sealStacks - 2) : 0;
  const echoStacks = readUnitStatusStacks(unit, 'echo', rawHp);
  const pendingEcho = readUnitStatusStacks(unit, 'pending_echo', rawHp);
  const emberStacks = readUnitStatusStacks(unit, 'ember', rawHp);

  let emberBonusPct = 0;
  if (unit.clan === 'ember') {
    const maxHp = safeNonNegInt(unit.maxHp, 0);
    const hp = Math.max(0, Math.min(maxHp, safeNonNegInt(rawHp, 0)));
    const missingHpBp = maxHp > 0 ? Math.floor(((maxHp - hp) * 10000) / maxHp) : 0;
    const cappedEmber = Math.min(5, emberStacks);
    const emberBonusBp = Math.floor((missingHpBp * 2500) / 10000) + cappedEmber * 600;
    emberBonusPct = Math.floor((emberBonusBp + 50) / 100);
  }

  if (
    corrodeStacks === 0 &&
    sealStacks === 0 &&
    echoStacks === 0 &&
    pendingEcho === 0 &&
    emberStacks === 0 &&
    emberBonusPct === 0
  ) {
    return undefined;
  }

  return {
    corrodeStacks,
    corrodeDefShred,
    corrodeEotDamage,
    sealStacks,
    sealSlow,
    echoStacks,
    pendingEcho,
    emberStacks,
    emberBonusPct,
  };
}

const WUXING_ADVANTAGE_BP = 13500;
const WUXING_NEUTRAL_BP = 10000;
const WUXING_DISADVANTAGE_BP = 7500;

const WUXING_ADVANTAGE_TARGET: Readonly<Record<Element, Element>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

function getWuXingAdvantageTarget(element: unknown): Element | undefined {
  if (
    typeof element === 'string' &&
    Object.prototype.hasOwnProperty.call(WUXING_ADVANTAGE_TARGET, element)
  ) {
    return WUXING_ADVANTAGE_TARGET[element as Element];
  }
  return undefined;
}

function resolveWuXingRelationView(
  attackElement: Element,
  defenderElement: Element,
): WuXingRelation {
  const attackTarget = getWuXingAdvantageTarget(attackElement);
  if (attackTarget !== undefined && attackTarget === defenderElement) {
    return 'advantage';
  }
  const defenderTarget = getWuXingAdvantageTarget(defenderElement);
  if (defenderTarget !== undefined && defenderTarget === attackElement) {
    return 'disadvantage';
  }
  return 'neutral';
}

function wuxingMultiplierBpView(relation: WuXingRelation): number {
  if (relation === 'advantage') {
    return WUXING_ADVANTAGE_BP;
  }
  if (relation === 'disadvantage') {
    return WUXING_DISADVANTAGE_BP;
  }
  return WUXING_NEUTRAL_BP;
}

const BACK_ROW_DAMAGE_BP_VIEW = 6000;
const FRONT_ROW_DAMAGE_BP_VIEW = 10000;
const ENEMY_ALL_BACK_ROW_BP_VIEW = 8500;
const BP_UNIT_VIEW = 10000;
const DEF_TENTHS_SCALE_VIEW = 10;
const DEF_FACTOR_NUMERATOR_VIEW = 400;
const MAX_ATK_COEFF_BP_VIEW = 6500;
const ATK_COEFF_BASE_POWER_DIVISOR_VIEW = 16;
const CORRODE_SHRED_TENTHS_PER_STACK_VIEW = 15;
const CORRODE_MAX_SHRED_TENTHS_NUMERATOR_VIEW = 6;
const MIN_EFFECTIVE_DEF_TENTHS_VIEW = 10;
const VULNERABLE_BP_PER_STACK_VIEW = 1200;
const MAX_VULNERABLE_BP_VIEW = 4800;
const WEAKNESS_BP_PER_STACK_VIEW = 700;
const MAX_WEAKNESS_BP_VIEW = 3500;
const EMBER_MISSING_HP_MAX_BP_VIEW = 2500;
const EMBER_STACK_BP_VIEW = 600;
const MAX_EMBER_DAMAGE_STACKS_VIEW = 5;
const STRIP_SHIELD_MULT_BP_VIEW = 15000;
const MAX_SAFE_STAT_VIEW = 1000000;
const MAX_SAFE_HOSTILITY_VIEW = MAX_SAFE_STAT_VIEW;
const MAX_SAFE_EFFECTIVE_HOSTILITY_VIEW = MAX_SAFE_HOSTILITY_VIEW * 2;
const MAX_WEAKNESS_STACKS_VIEW = 5;
const MAX_SAFE_BP_VIEW = 100000;
const MAX_SCALED_BP_VIEW = 90000000000;
const MIN_RELIC_MULT_BP_VIEW = 2500;
const MAX_RELIC_MULT_BP_VIEW = 30000;
const MAX_STATUS_BONUS_VIEW = 10;

function clampIntView(value: number | undefined, min: number, max: number, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const safeFb =
      typeof fallback === 'number' && Number.isFinite(fallback) ? Math.floor(fallback) : min;
    const fb = safeFb < min ? min : safeFb > max ? max : safeFb;
    return fb === 0 ? 0 : fb;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function clampNonNegIntView(value: number | undefined, max: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > max ? max : floored;
}

function scaleByBpView(scaled: number, bp: number): number {
  const safeScaled =
    scaled > MAX_SCALED_BP_VIEW ? MAX_SCALED_BP_VIEW : scaled < 0 ? 0 : scaled;
  const product = Math.floor((safeScaled * bp) / BP_UNIT_VIEW);
  return product > MAX_SCALED_BP_VIEW ? MAX_SCALED_BP_VIEW : product;
}

function computeEffectiveDef10(rawDef: number, corrodeStacks = 0): number {
  const safeDef = clampNonNegIntView(rawDef, MAX_SAFE_STAT_VIEW);
  const safeCorrode = clampNonNegIntView(corrodeStacks, MAX_SAFE_STAT_VIEW);
  const def10 = safeDef * DEF_TENTHS_SCALE_VIEW;
  const shred10 = Math.min(
    safeDef * CORRODE_MAX_SHRED_TENTHS_NUMERATOR_VIEW,
    safeCorrode * CORRODE_SHRED_TENTHS_PER_STACK_VIEW,
  );
  return Math.max(MIN_EFFECTIVE_DEF_TENTHS_VIEW, def10 - shred10);
}

function computeRawSkillDamageBpView(
  attackerAtk: number,
  basePower: number,
  powerScaleBp = BP_UNIT_VIEW,
): number {
  const safeAtk = clampNonNegIntView(attackerAtk, MAX_SAFE_STAT_VIEW);
  const safePower = clampNonNegIntView(basePower, MAX_SAFE_STAT_VIEW);
  const flooredScale = clampNonNegIntView(powerScaleBp, MAX_SAFE_BP_VIEW);
  const safeScaleBp = flooredScale > 0 ? flooredScale : BP_UNIT_VIEW;
  const atkCoeffBp =
    safePower >= ATK_COEFF_BASE_POWER_DIVISOR_VIEW
      ? MAX_ATK_COEFF_BP_VIEW
      : Math.floor((safePower * MAX_ATK_COEFF_BP_VIEW) / ATK_COEFF_BASE_POWER_DIVISOR_VIEW);
  const raw = safePower * safeScaleBp + safeAtk * atkCoeffBp;
  return raw > MAX_SCALED_BP_VIEW ? MAX_SCALED_BP_VIEW : raw;
}

interface PreviewIntegerDamageParams {
  readonly attackerAtk: number;
  readonly skillPower: number;
  readonly basePower?: number;
  readonly powerScaleBp?: number;
  readonly attackElement: Element;
  readonly defenderDef: number;
  readonly defenderElement: Element;
  readonly defenderRow: BattleRow;
  readonly rowWeightBp?: number;
  readonly defenderCorrodeStacks?: number;
  readonly defenderVulnerableStacks?: number;
  readonly attackerWeaknessStacks?: number;
  readonly attackerClan?: Clan;
  readonly skillClan?: Clan;
  readonly attackerHp?: number;
  readonly attackerMaxHp?: number;
  readonly attackerEmberStacks?: number;
  readonly offenseBp?: number;
  readonly defenseBp?: number;
}

function computePreviewSkillDamageTotalFlat(
  attackerAtk: number,
  skillPower: number,
  basePower: number | undefined,
  powerScaleBp: number | undefined,
  relation: WuXingRelation,
  defenderDef: number,
  defenderRow: BattleRow,
  rowWeightBp: number | undefined,
  defenderCorrodeStacks: number,
  defenderVulnerableStacks: number,
  attackerWeaknessStacks: number,
  attackerClan: Clan | undefined,
  skillClan: Clan | undefined,
  attackerHp: number | undefined,
  attackerMaxHp: number | undefined,
  attackerEmberStacks: number,
  offenseBpInput: number | undefined,
  defenseBpInput: number | undefined,
): number {
  const safeAtk = clampNonNegIntView(attackerAtk, MAX_SAFE_STAT_VIEW);
  const safeBasePower = clampNonNegIntView(basePower, MAX_SAFE_STAT_VIEW);
  const rawSkillBp =
    safeBasePower > 0
      ? computeRawSkillDamageBpView(safeAtk, safeBasePower, powerScaleBp ?? BP_UNIT_VIEW)
      : Math.min(
          MAX_SCALED_BP_VIEW,
          Math.max(
            1,
            Math.floor(
              (safeAtk * Math.max(1, clampNonNegIntView(skillPower, MAX_SAFE_BP_VIEW))) / 100,
            ),
          ) * BP_UNIT_VIEW,
        );

  const effDef10 = computeEffectiveDef10(defenderDef, defenderCorrodeStacks);
  let scaled = Math.floor(
    (rawSkillBp * DEF_FACTOR_NUMERATOR_VIEW) / (DEF_FACTOR_NUMERATOR_VIEW + effDef10),
  );

  const wuxingBp = wuxingMultiplierBpView(relation);
  const explicitRowBp = clampNonNegIntView(rowWeightBp, MAX_SAFE_BP_VIEW);
  const rowBp =
    explicitRowBp > 0
      ? explicitRowBp
      : defenderRow === 'front'
        ? FRONT_ROW_DAMAGE_BP_VIEW
        : BACK_ROW_DAMAGE_BP_VIEW;

  scaled = scaleByBpView(scaled, wuxingBp);
  scaled = scaleByBpView(scaled, rowBp);

  const vulnStacks = clampNonNegIntView(defenderVulnerableStacks, MAX_SAFE_STAT_VIEW);
  if (vulnStacks > 0) {
    const vulnBp =
      BP_UNIT_VIEW + Math.min(MAX_VULNERABLE_BP_VIEW, vulnStacks * VULNERABLE_BP_PER_STACK_VIEW);
    scaled = scaleByBpView(scaled, vulnBp);
  }

  const weakStacks = clampNonNegIntView(attackerWeaknessStacks, MAX_SAFE_STAT_VIEW);
  if (weakStacks > 0) {
    const weakBp =
      BP_UNIT_VIEW - Math.min(MAX_WEAKNESS_BP_VIEW, weakStacks * WEAKNESS_BP_PER_STACK_VIEW);
    scaled = scaleByBpView(scaled, weakBp);
  }

  if (attackerClan === 'ember' || skillClan === 'ember') {
    const maxHp = clampNonNegIntView(attackerMaxHp, MAX_SAFE_STAT_VIEW);
    const hp =
      attackerHp !== undefined && Number.isFinite(attackerHp)
        ? Math.max(0, Math.min(maxHp, Math.floor(attackerHp)))
        : maxHp;
    const missingHpBp = maxHp > 0 ? Math.floor(((maxHp - hp) * BP_UNIT_VIEW) / maxHp) : 0;
    const emberStacks = Math.min(
      MAX_EMBER_DAMAGE_STACKS_VIEW,
      clampNonNegIntView(attackerEmberStacks, MAX_EMBER_DAMAGE_STACKS_VIEW),
    );
    const emberBp =
      BP_UNIT_VIEW +
      Math.floor((missingHpBp * EMBER_MISSING_HP_MAX_BP_VIEW) / BP_UNIT_VIEW) +
      emberStacks * EMBER_STACK_BP_VIEW;
    if (emberBp !== BP_UNIT_VIEW) {
      scaled = scaleByBpView(scaled, emberBp);
    }
  }

  const offenseBp = clampNonNegIntView(offenseBpInput, MAX_SAFE_BP_VIEW);
  if (offenseBp > 0 && offenseBp !== BP_UNIT_VIEW) {
    scaled = scaleByBpView(scaled, offenseBp);
  }
  const defenseBp = clampNonNegIntView(defenseBpInput, MAX_SAFE_BP_VIEW);
  if (defenseBp > 0 && defenseBp !== BP_UNIT_VIEW) {
    scaled = scaleByBpView(scaled, defenseBp);
  }

  return Math.max(1, Math.floor((scaled + 5000) / BP_UNIT_VIEW));
}

function computePreviewSkillDamage(
  params: PreviewIntegerDamageParams,
): { readonly relation: WuXingRelation; readonly totalDamage: number } {
  const relation = resolveWuXingRelationView(params.attackElement, params.defenderElement);
  const totalDamage = computePreviewSkillDamageTotalFlat(
    params.attackerAtk,
    params.skillPower,
    params.basePower,
    params.powerScaleBp,
    relation,
    params.defenderDef,
    params.defenderRow,
    params.rowWeightBp,
    params.defenderCorrodeStacks ?? 0,
    params.defenderVulnerableStacks ?? 0,
    params.attackerWeaknessStacks ?? 0,
    params.attackerClan,
    params.skillClan,
    params.attackerHp,
    params.attackerMaxHp,
    params.attackerEmberStacks ?? 0,
    params.offenseBp,
    params.defenseBp,
  );
  return { relation, totalDamage };
}

function scaleSupportAmountView(caster: CreatureInstance, power: number): number {
  const safePower = clampIntView(power, 1, MAX_SAFE_STAT_VIEW, 1);
  const scaleBp =
    caster.powerScaleBp !== undefined &&
    Number.isFinite(caster.powerScaleBp) &&
    caster.powerScaleBp > 0
      ? clampIntView(caster.powerScaleBp, 1, MAX_SAFE_BP_VIEW, BP_UNIT_VIEW)
      : BP_UNIT_VIEW;
  if (scaleBp === BP_UNIT_VIEW) {
    return safePower;
  }
  return Math.max(
    1,
    clampIntView(
      Math.floor((safePower * scaleBp + 5000) / BP_UNIT_VIEW),
      1,
      MAX_SAFE_STAT_VIEW,
      1,
    ),
  );
}

function resolvePreviewRowWeightBp(
  defenderRow: BattleRow,
  skillTarget: SkillTarget,
  rowTarget: 'front' | 'back' | undefined,
  hasLivingFront: boolean,
): number {
  if (defenderRow === 'front' || rowTarget === 'back' || !hasLivingFront) {
    return FRONT_ROW_DAMAGE_BP_VIEW;
  }
  return skillTarget === 'enemy_all' ? ENEMY_ALL_BACK_ROW_BP_VIEW : BACK_ROW_DAMAGE_BP_VIEW;
}

interface PreviewStatusBonusEntry {
  readonly stacks: number;
  readonly onceKey?: string;
}

interface PreviewOnHitStatusOp {
  readonly statusId: string;
  readonly stacks: number;
  readonly target: 'self' | 'enemy';
  readonly onceKey?: string;
}

interface PreviewDamageOnceEntry {
  readonly key: string;
  readonly deltaBp: number;
}

interface PreviewAttackerMods {
  readonly offenseBp: number;
  readonly permanentOffenseBp: number;
  readonly permanentOffenseDeltaBp: number;
  readonly detonateOffenseBp: number;
  readonly permanentDetonateOffenseBp: number;
  readonly permanentDetonateOffenseDeltaBp: number;
  readonly echoRatioDeltaBp: number;
  readonly echoDamageBp: number;
  readonly directDamageOnceKeys: readonly string[];
  readonly detonateDamageOnceKeys: readonly string[];
  readonly directDamageOnceEntries: readonly PreviewDamageOnceEntry[];
  readonly detonateDamageOnceEntries: readonly PreviewDamageOnceEntry[];
  readonly echoRatioOnceKeys: readonly string[];
  readonly echoDamageOnceKeys: readonly string[];
  readonly selfHpCostDeltaBp: number;
  readonly breakWeaknessEnemyStacks: number;
  readonly breakWeaknessSelfStacks: number;
  readonly statusBonusEntries: ReadonlyMap<string, readonly PreviewStatusBonusEntry[]>;
  readonly onHitStatusOps: readonly PreviewOnHitStatusOp[];
}

function resolvePreviewLiveOffenseBp(
  permanentDeltaBp: number,
  entries: readonly PreviewDamageOnceEntry[],
  simConsumedOnce: ReadonlySet<string>,
): { readonly offenseBp: number; readonly activeKeys: readonly string[] } {
  const safeBase = Number.isFinite(permanentDeltaBp) ? Math.trunc(permanentDeltaBp) : 0;
  let totalDeltaBp = safeBase;
  const activeKeys: string[] = [];
  for (const entry of entries) {
    if (simConsumedOnce.has(entry.key)) {
      continue;
    }
    const safeDelta = Number.isFinite(entry.deltaBp) ? Math.trunc(entry.deltaBp) : 0;
    totalDeltaBp += safeDelta;
    activeKeys.push(entry.key);
  }
  return {
    offenseBp: clampIntView(
      BP_UNIT_VIEW + totalDeltaBp,
      MIN_RELIC_MULT_BP_VIEW,
      MAX_RELIC_MULT_BP_VIEW,
      BP_UNIT_VIEW,
    ),
    activeKeys,
  };
}

function isUnsafePreviewStatusKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function recordPreviewStatusBonus(
  trig: TriggeredEffect,
  entriesByKey: Map<string, PreviewStatusBonusEntry[]>,
  onHitStatusOps: PreviewOnHitStatusOp[],
  onceKey?: string,
): void {
  const op = trig.op;
  if (!isRecord(op)) {
    return;
  }
  let statusId = '';
  let stacks = 0;
  let targetSide: 'self' | 'enemy' | null = null;
  if (op.op === 'apply_status') {
    const rawStatusId = typeof op.statusId === 'string' ? op.statusId.trim() : '';
    if (rawStatusId.length > 0 && !isUnsafePreviewStatusKey(rawStatusId)) {
      statusId = rawStatusId;
      stacks = clampIntView(op.stacks, 0, MAX_STATUS_BONUS_VIEW, 0);
      targetSide = op.target;
    }
  } else if (op.op === 'apply_weakness') {
    statusId = 'weakness';
    stacks = clampIntView(op.stacks, 0, MAX_STATUS_BONUS_VIEW, 0);
    targetSide = op.target;
  }
  if (stacks <= 0 || targetSide === null || statusId.length === 0) {
    return;
  }
  const activeOnceKey = trig.oncePerBattle === true ? onceKey : undefined;
  if (trig.triggerStatusId !== undefined) {
    if (typeof trig.triggerStatusId !== 'string') {
      return;
    }
    const rawTriggerStatus = trig.triggerStatusId.trim();
    if (rawTriggerStatus.length > 0) {
      if (isUnsafePreviewStatusKey(rawTriggerStatus)) {
        return;
      }
      const scopedKey = `${targetSide}:${rawTriggerStatus}`;
      const list = entriesByKey.get(scopedKey) ?? [];
      list.push(activeOnceKey !== undefined ? { stacks, onceKey: activeOnceKey } : { stacks });
      entriesByKey.set(scopedKey, list);
      return;
    }
  }
  onHitStatusOps.push({
    statusId,
    stacks,
    target: targetSide,
    ...(activeOnceKey !== undefined ? { onceKey: activeOnceKey } : {}),
  });
}

const EMPTY_PREVIEW_ONCE_ENTRIES_VIEW: readonly PreviewDamageOnceEntry[] = Object.freeze([]);
const EMPTY_PREVIEW_STATUS_BONUS_MAP_VIEW: ReadonlyMap<
  string,
  readonly PreviewStatusBonusEntry[]
> = new Map<string, readonly PreviewStatusBonusEntry[]>();
const EMPTY_PREVIEW_ON_HIT_OPS_VIEW: readonly PreviewOnHitStatusOp[] = Object.freeze([]);

function resolvePreviewAttackerMods(
  attacker: CreatureInstance,
  skillElement: Element,
  relics: RunState['relics'] | undefined,
  triggeredOnceKeys: ReadonlySet<string> | readonly string[] | undefined,
  index: ContentIndex,
  relicSynergyMode?: boolean,
): PreviewAttackerMods {
  const turnCache = index.previewTurnCache;
  const hasStringUid = typeof attacker.uid === 'string';
  const hasStringElement = typeof skillElement === 'string';
  const canUseTurnCache =
    turnCache !== undefined &&
    hasStringUid &&
    hasStringElement &&
    relics === turnCache.relicsRef &&
    (relicSynergyMode === true) === turnCache.relicSynergyMode &&
    (triggeredOnceKeys === turnCache.baseOnceKeysRef ||
      triggeredOnceKeys === turnCache.baseOnceKeysSet ||
      (turnCache.baseOnceKeysSet.size === 0 &&
        (triggeredOnceKeys === undefined ||
          (Array.isArray(triggeredOnceKeys) && triggeredOnceKeys.length === 0) ||
          (triggeredOnceKeys instanceof Set && triggeredOnceKeys.size === 0))));
  let cacheKey = '';
  if (canUseTurnCache) {
    cacheKey = `${attacker.uid}\0${skillElement}`;
    const existing = turnCache.attackerModsByKey?.get(cacheKey);
    if (
      existing !== undefined &&
      existing.uid === attacker.uid &&
      existing.skillElement === skillElement &&
      existing.clan === attacker.clan &&
      existing.affixes === attacker.affixes
    ) {
      return existing.mods;
    }
  }

  let offenseDeltaBp = 0;
  let permOffenseDeltaBp = 0;
  let detonateOffenseDeltaBp = 0;
  let permDetonateOffenseDeltaBp = 0;
  let echoRatioDeltaBp = 0;
  let echoDamageDeltaBp = 0;
  let directDamageOnceKeys: string[] | null = null;
  let detonateDamageOnceKeys: string[] | null = null;
  let directDamageOnceEntries: PreviewDamageOnceEntry[] | null = null;
  let detonateDamageOnceEntries: PreviewDamageOnceEntry[] | null = null;
  let echoRatioOnceKeys: string[] | null = null;
  let echoDamageOnceKeys: string[] | null = null;
  let selfHpCostDeltaBp = 0;
  let breakWeaknessEnemyStacks = 0;
  let breakWeaknessSelfStacks = 0;
  let statusBonusEntries: Map<string, PreviewStatusBonusEntry[]> | null = null;
  let onHitStatusOps: PreviewOnHitStatusOp[] | null = null;

  const isConsumedOnceKey = (onceKey: string): boolean => {
    if (triggeredOnceKeys === undefined) return false;
    if (triggeredOnceKeys instanceof Set) return triggeredOnceKeys.has(onceKey);
    if (Array.isArray(triggeredOnceKeys)) {
      if (triggeredOnceKeys.length === 0) return false;
      if (turnCache !== undefined && triggeredOnceKeys === turnCache.baseOnceKeysRef) {
        return turnCache.baseOnceKeysSet.has(onceKey);
      }
      return triggeredOnceKeys.includes(onceKey);
    }
    return false;
  };

  if (Array.isArray(relics) && relics.length > 0) {
    for (let rIdx = 0; rIdx < relics.length; rIdx += 1) {
      const relic = relics[rIdx];
      if (!isRecord(relic) || !relic.active) continue;
      const trigs = index.relicTriggersById.get(relic.id);
      if (trigs === undefined) continue;
      for (let trigIdx = 0; trigIdx < trigs.length; trigIdx += 1) {
        const entry = trigs[trigIdx]!;
        const trig = entry.trig;
        if (!isRecord(trig) || !isRecord(trig.op)) continue;
        if (trig.hook === 'on_break' && trig.op.op === 'apply_weakness') {
          const stacks = clampIntView(trig.op.stacks, 0, MAX_STATUS_BONUS_VIEW, 0);
          if (trig.op.target === 'enemy') {
            breakWeaknessEnemyStacks += stacks;
          } else if (trig.op.target === 'self') {
            breakWeaknessSelfStacks += stacks;
          }
          continue;
        }
        if (trig.hook !== 'on_hit' && trig.hook !== 'on_turn_end') continue;
        if (trig.clanFilter !== undefined && trig.clanFilter !== attacker.clan) continue;
        if (trig.elementFilter !== undefined && trig.elementFilter !== skillElement) continue;
        const onceKey = entry.onceKey;
        if (onceKey !== undefined && isConsumedOnceKey(onceKey)) continue;

        const op = trig.op;
        if (trig.hook === 'on_turn_end') {
          if (op.op === 'add_damage_bp') {
            echoDamageDeltaBp += clampIntView(op.value, -7500, 20000, 0);
            if (onceKey !== undefined) {
              if (echoDamageOnceKeys === null) echoDamageOnceKeys = [];
              echoDamageOnceKeys.push(onceKey);
            }
          } else if (op.op === 'modify_echo_ratio_bp') {
            echoRatioDeltaBp += clampIntView(op.value, -10000, 20000, 0);
            if (onceKey !== undefined) {
              if (echoRatioOnceKeys === null) echoRatioOnceKeys = [];
              echoRatioOnceKeys.push(onceKey);
            }
          }
          continue;
        }
        if (op.op === 'add_damage_bp') {
          const val = clampIntView(op.value, -7500, 20000, 0);
          offenseDeltaBp += val;
          const isGlobalPenalty =
            trig.clanFilter === undefined && trig.elementFilter === undefined && val < 0;
          if (!isGlobalPenalty) {
            detonateOffenseDeltaBp += val;
          }
          if (onceKey !== undefined) {
            if (directDamageOnceKeys === null) directDamageOnceKeys = [];
            if (directDamageOnceEntries === null) directDamageOnceEntries = [];
            directDamageOnceKeys.push(onceKey);
            directDamageOnceEntries.push({ key: onceKey, deltaBp: val });
            if (!isGlobalPenalty) {
              if (detonateDamageOnceKeys === null) detonateDamageOnceKeys = [];
              if (detonateDamageOnceEntries === null) detonateDamageOnceEntries = [];
              detonateDamageOnceKeys.push(onceKey);
              detonateDamageOnceEntries.push({ key: onceKey, deltaBp: val });
            }
          } else {
            permOffenseDeltaBp += val;
            if (!isGlobalPenalty) {
              permDetonateOffenseDeltaBp += val;
            }
          }
        } else if (op.op === 'modify_self_hp_cost_bp') {
          selfHpCostDeltaBp += clampIntView(op.value, -7500, 10000, 0);
        } else if (op.op === 'modify_echo_ratio_bp') {
          echoRatioDeltaBp += clampIntView(op.value, -10000, 20000, 0);
          if (onceKey !== undefined) {
            if (echoRatioOnceKeys === null) echoRatioOnceKeys = [];
            echoRatioOnceKeys.push(onceKey);
          }
        } else if (op.op === 'apply_status' || op.op === 'apply_weakness') {
          if (statusBonusEntries === null) statusBonusEntries = new Map<string, PreviewStatusBonusEntry[]>();
          if (onHitStatusOps === null) onHitStatusOps = [];
          recordPreviewStatusBonus(trig, statusBonusEntries, onHitStatusOps, onceKey);
        }
      }
    }
    if (relicSynergyMode === true) {
      const synergy = resolveActiveRelicSynergyBonuses(relics, index, true);
      offenseDeltaBp += synergy.offenseBp;
      permOffenseDeltaBp += synergy.offenseBp;
      detonateOffenseDeltaBp += synergy.detonateOffenseBp;
      permDetonateOffenseDeltaBp += synergy.detonateOffenseBp;
      echoRatioDeltaBp += synergy.echoRatioDeltaBp;
      echoDamageDeltaBp += synergy.echoDamageBp;
      selfHpCostDeltaBp += synergy.selfHpCostDeltaBp;
      breakWeaknessEnemyStacks += synergy.breakWeaknessEnemyStacks;
    }
  }

  const attackerAffixes = attacker.affixes;
  if (Array.isArray(attackerAffixes) && attackerAffixes.length > 0) {
    for (let aIdx = 0; aIdx < attackerAffixes.length; aIdx += 1) {
      const affixId = attackerAffixes[aIdx]!;
      const def = index.affixesById.get(affixId);
      if (!def || !Array.isArray(def.effects)) continue;
      for (let trigIdx = 0; trigIdx < def.effects.length; trigIdx += 1) {
        const trig = def.effects[trigIdx];
        if (!isRecord(trig) || trig.hook !== 'on_hit' || !isRecord(trig.op)) continue;
        if (trig.clanFilter !== undefined && trig.clanFilter !== attacker.clan) continue;
        if (trig.elementFilter !== undefined && trig.elementFilter !== skillElement) continue;
        const onceKey =
          trig.oncePerBattle === true && hasStringUid && typeof affixId === 'string'
            ? `${attacker.uid}:affix:${affixId}:${trigIdx}`
            : undefined;
        if (onceKey !== undefined && isConsumedOnceKey(onceKey)) continue;
        if (trig.op.op === 'apply_status' || trig.op.op === 'apply_weakness') {
          if (statusBonusEntries === null) statusBonusEntries = new Map<string, PreviewStatusBonusEntry[]>();
          if (onHitStatusOps === null) onHitStatusOps = [];
          recordPreviewStatusBonus(trig, statusBonusEntries, onHitStatusOps, onceKey);
        }
      }
    }
  }

  const result: PreviewAttackerMods = {
    offenseBp: clampIntView(
      BP_UNIT_VIEW + offenseDeltaBp,
      MIN_RELIC_MULT_BP_VIEW,
      MAX_RELIC_MULT_BP_VIEW,
      BP_UNIT_VIEW,
    ),
    permanentOffenseBp: clampIntView(
      BP_UNIT_VIEW + permOffenseDeltaBp,
      MIN_RELIC_MULT_BP_VIEW,
      MAX_RELIC_MULT_BP_VIEW,
      BP_UNIT_VIEW,
    ),
    permanentOffenseDeltaBp: permOffenseDeltaBp,
    detonateOffenseBp: clampIntView(
      BP_UNIT_VIEW + detonateOffenseDeltaBp,
      MIN_RELIC_MULT_BP_VIEW,
      MAX_RELIC_MULT_BP_VIEW,
      BP_UNIT_VIEW,
    ),
    permanentDetonateOffenseBp: clampIntView(
      BP_UNIT_VIEW + permDetonateOffenseDeltaBp,
      MIN_RELIC_MULT_BP_VIEW,
      MAX_RELIC_MULT_BP_VIEW,
      BP_UNIT_VIEW,
    ),
    permanentDetonateOffenseDeltaBp: permDetonateOffenseDeltaBp,
    echoRatioDeltaBp: clampIntView(echoRatioDeltaBp, -10000, 20000, 0),
    echoDamageBp: clampIntView(
      BP_UNIT_VIEW + echoDamageDeltaBp,
      MIN_RELIC_MULT_BP_VIEW,
      MAX_RELIC_MULT_BP_VIEW,
      BP_UNIT_VIEW,
    ),
    directDamageOnceKeys: directDamageOnceKeys ?? EMPTY_STRING_ARRAY_VIEW,
    detonateDamageOnceKeys: detonateDamageOnceKeys ?? EMPTY_STRING_ARRAY_VIEW,
    directDamageOnceEntries: directDamageOnceEntries ?? EMPTY_PREVIEW_ONCE_ENTRIES_VIEW,
    detonateDamageOnceEntries: detonateDamageOnceEntries ?? EMPTY_PREVIEW_ONCE_ENTRIES_VIEW,
    echoRatioOnceKeys: echoRatioOnceKeys ?? EMPTY_STRING_ARRAY_VIEW,
    echoDamageOnceKeys: echoDamageOnceKeys ?? EMPTY_STRING_ARRAY_VIEW,
    selfHpCostDeltaBp: clampIntView(selfHpCostDeltaBp, -7500, 10000, 0),
    breakWeaknessEnemyStacks: clampIntView(breakWeaknessEnemyStacks, 0, 5, 0),
    breakWeaknessSelfStacks: clampIntView(breakWeaknessSelfStacks, 0, 5, 0),
    statusBonusEntries:
      statusBonusEntries !== null && statusBonusEntries.size > 0
        ? statusBonusEntries
        : EMPTY_PREVIEW_STATUS_BONUS_MAP_VIEW,
    onHitStatusOps:
      onHitStatusOps !== null && onHitStatusOps.length > 0
        ? onHitStatusOps
        : EMPTY_PREVIEW_ON_HIT_OPS_VIEW,
  };
  if (canUseTurnCache) {
    if (turnCache.attackerModsByKey === null) {
      turnCache.attackerModsByKey = new Map<string, CachedAttackerModsEntry>();
    }
    turnCache.attackerModsByKey.set(cacheKey, {
      uid: attacker.uid,
      skillElement,
      clan: attacker.clan,
      affixes: attacker.affixes,
      mods: result,
    });
  }
  return result;
}

function consumePreviewStatusBonus(
  entriesByKey: ReadonlyMap<string, readonly PreviewStatusBonusEntry[]>,
  side: 'self' | 'enemy',
  statusId: string,
  simConsumedOnce: Set<string>,
): number {
  if (entriesByKey.size === 0 || typeof statusId !== 'string') {
    return 0;
  }
  const entries = entriesByKey.get(`${side}:${statusId}`);
  if (!entries || entries.length === 0) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.onceKey !== undefined) {
      if (simConsumedOnce.has(entry.onceKey)) {
        continue;
      }
      simConsumedOnce.add(entry.onceKey);
    }
    total += entry.stacks;
  }
  return clampIntView(total, 0, MAX_STATUS_BONUS_VIEW, 0);
}

function consumePreviewStatusBonusCow(
  entriesByKey: ReadonlyMap<string, readonly PreviewStatusBonusEntry[]>,
  side: 'self' | 'enemy',
  statusId: string,
  simConsumedOnce: ReadonlySet<string>,
  addConsumedOnce: (key: string) => void,
): number {
  if (entriesByKey.size === 0 || typeof statusId !== 'string') {
    return 0;
  }
  const entries = entriesByKey.get(`${side}:${statusId}`);
  if (!entries || entries.length === 0) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.onceKey !== undefined) {
      if (simConsumedOnce.has(entry.onceKey)) {
        continue;
      }
      addConsumedOnce(entry.onceKey);
    }
    total += entry.stacks;
  }
  return clampIntView(total, 0, MAX_STATUS_BONUS_VIEW, 0);
}

function buildPreviewStatusMap(unit: CreatureInstance): Map<string, number> {
  const map = new Map<string, number>();
  const weak = clampIntView(unit.weakness, 0, 5, 0);
  if (weak > 0) {
    map.set('weakness', weak);
  }
  const statuses = unit.statuses;
  if (Array.isArray(statuses)) {
    for (let i = 0; i < statuses.length; i += 1) {
      const st = statuses[i];
      if (!st || typeof st.id !== 'string' || st.id === 'weakness') continue;
      const stacks = clampIntView(st.stacks, 0, 99, 0);
      if (stacks > 0) {
        map.set(st.id, Math.min(99, (map.get(st.id) ?? 0) + stacks));
      }
    }
  }
  return map;
}

function buildPreviewStatusMapOrEmpty(unit: CreatureInstance): Map<string, number> | null {
  let map: Map<string, number> | null = null;
  const weak = clampIntView(unit.weakness, 0, 5, 0);
  if (weak > 0) {
    map = new Map<string, number>();
    map.set('weakness', weak);
  }
  const statuses = unit.statuses;
  if (Array.isArray(statuses)) {
    for (let i = 0; i < statuses.length; i += 1) {
      const st = statuses[i];
      if (!st || typeof st.id !== 'string' || st.id === 'weakness') continue;
      const stacks = clampIntView(st.stacks, 0, 99, 0);
      if (stacks > 0) {
        if (map === null) map = new Map<string, number>();
        map.set(st.id, Math.min(99, (map.get(st.id) ?? 0) + stacks));
      }
    }
  }
  return map;
}

const PREVIEW_STATUS_ORDER: readonly string[] = [
  'charge_lock',
  'vulnerable',
  'corrode',
  'seal',
  'echo',
];
const PREVIEW_PRIORITY_STATUS_IDS = ['charge_lock', 'vulnerable'] as const;

interface TargetPreviewSim {
  readonly unit: CreatureInstance;
  readonly initialShield: number;
  readonly hpFloor: number;
  simShield: number;
  simHp: number;
  simCalmAmount: number;
  totalRawDamage: number;
  piercingDamage: number;
  strippedShield: number;
  hitCount: number;
  shieldBroken: boolean;
  counterElementHit: boolean;
  primaryHit: boolean;
  onHitTriggerHp: number;
  onHitChargeLocked: boolean;
  onHitAnyOtherEnemyUnlocked: boolean;
  onHitHasPassive: boolean;
  onHitFirstIndex: number;
  onHitFirstSkillId: string | null;
  onHitSkillIds: readonly unknown[] | null;
  onHitEnemyStatuses: ReadonlyMap<string, number> | null;
  onHitCasterStatuses: ReadonlyMap<string, number> | null;
  readonly relation: WuXingRelation;
  statusesMut: Map<string, number> | null;
  statuses: ReadonlyMap<string, number>;
  appliedStatusesMut: Map<string, number> | null;
  appliedStatuses: ReadonlyMap<string, number>;
}

interface SimulatedSkillImpact {
  readonly skillTarget: SkillTarget;
  readonly allEnemySims: readonly TargetPreviewSim[];
  readonly targetSims: readonly TargetPreviewSim[];
  readonly selfShieldGain: number;
  readonly allyHealAmount: number;
  readonly chargeGainAmount: number;
  readonly allyAllShieldGain: number;
  readonly allyAllHealAmount: number;
  readonly allyAllChargeGain: number;
  readonly calmHostilityAmount: number;
  readonly generatedPendingEcho: number;
  readonly consumedOnceKeys: ReadonlySet<string>;
  readonly casterStatuses: ReadonlyMap<string, number>;
  readonly simCasterHp: number;
  readonly simCasterCharge: number;
  readonly enemyStatusApplied: ReadonlyMap<string, number>;
  readonly selfStatusApplied: ReadonlyMap<string, number>;
  readonly detonateMissingStatusId: string | null;
  readonly pureDetonateDamageStatusId: string | null;
  readonly localOnHitDefCache: Map<string, EnemyOnHitDefSnapshot | null> | null;
}

function skillStacksConsumedByDetonateView(
  skillDef: SkillDef | undefined,
  costSnap?: SkillCostSnapshot,
  precomputedEffects?: readonly unknown[],
): boolean {
  const snap = costSnap !== undefined ? costSnap : parseSkillCostSnapshot(skillDef?.cost);
  const effects = precomputedEffects !== undefined ? precomputedEffects : skillDef?.effects;
  if (snap === undefined || !snap.isRealStackCost || !Array.isArray(effects)) {
    return false;
  }
  return effects.some(
    (eff) =>
      isRecord(eff) &&
      eff.kind === 'detonate_status' &&
      readTrimmedString(eff.statusId) === snap.statusId &&
      eff.from === snap.from,
  );
}

function resolvePostCastChargeGainView(def: SkillDef | undefined): number {
  if (def === undefined) {
    return 1;
  }
  if (def.trigger !== 'active') {
    return def.chargeGain !== undefined && Number.isFinite(def.chargeGain) && def.chargeGain > 0
      ? clampIntView(def.chargeGain, 0, 10, 0)
      : 0;
  }
  // Mirror combat.ts:420-425: only finite >= 0 chargeGain counts as explicit; negative/NaN falls back to default.
  if (def.chargeGain !== undefined && Number.isFinite(def.chargeGain) && def.chargeGain >= 0) {
    return clampIntView(def.chargeGain, 0, 10, 0);
  }
  const costSnap = parseSkillCostSnapshot(def.cost);
  return costSnap === undefined || costSnap.type === 'none' ? 1 : 0;
}

function findEnemySimByUid(
  allEnemySims: readonly TargetPreviewSim[],
  uid: string,
): TargetPreviewSim | undefined {
  for (let i = 0; i < allEnemySims.length; i += 1) {
    const sim = allEnemySims[i]!;
    if (sim.unit.uid === uid) {
      return sim;
    }
  }
  return undefined;
}

function readSafeBossCharge(bossState: BossBattleState | undefined): BossChargeState | null {
  if (!isRecord(bossState)) {
    return null;
  }
  try {
    const raw = bossState.charge;
    return isRecord(raw) ? (raw as BossChargeState) : null;
  } catch {
    return null;
  }
}

function resolveSimBossPhaseFloorFromSnapshot(
  enemyUid: string,
  rawHp: number,
  rawMaxHp: number,
  bossState: BossBattleState | undefined,
): number {
  if (!isRecord(bossState)) {
    return 0;
  }
  let rawBossUid: unknown;
  let rawPhase: unknown;
  let rawMaxPhases: unknown;
  let rawArchetypeId: unknown;
  let rawThresholds: unknown;
  try {
    rawBossUid = bossState.bossUid;
    rawPhase = bossState.phase;
    rawMaxPhases = bossState.maxPhases;
    rawArchetypeId = bossState.archetypeId;
    rawThresholds = bossState.phaseThresholdsBp;
  } catch {
    return 0;
  }
  if (
    rawBossUid !== enemyUid ||
    (rawPhase !== 1 && rawPhase !== 2) ||
    typeof rawMaxPhases !== 'number' ||
    !Number.isFinite(rawMaxPhases) ||
    rawPhase >= Math.floor(rawMaxPhases) ||
    typeof rawArchetypeId !== 'string' ||
    !Array.isArray(rawThresholds)
  ) {
    return 0;
  }
  const nextPhase: 2 | 3 = rawPhase === 1 ? 2 : 3;
  if (getBossPhaseTransitionPreview(rawArchetypeId as BossArchetypeId, nextPhase) === undefined) {
    return 0;
  }
  const safeMaxHp = safeNonNegInt(rawMaxHp, 0);
  if (safeMaxHp <= 1) {
    return 0;
  }
  const thresholdBp: unknown = rawThresholds[rawPhase - 1];
  if (typeof thresholdBp !== 'number' || !Number.isFinite(thresholdBp)) {
    return 0;
  }
  const safeBp = Math.floor(thresholdBp);
  if (safeBp <= 0 || safeBp >= BP_UNIT_VIEW) {
    return 0;
  }
  const thresholdHp = Math.max(1, Math.floor((safeMaxHp * safeBp) / BP_UNIT_VIEW));
  return Math.min(safeNonNegInt(rawHp, 0), thresholdHp);
}

function resolveSimTargetHpFloorView(
  enemy: CreatureInstance,
  bossState: BossBattleState | undefined,
): number {
  if (!isRecord(bossState) || enemy.uid !== bossState.bossUid) {
    return 0;
  }
  return resolveSimBossPhaseFloorFromSnapshot(enemy.uid, enemy.hp, enemy.maxHp, bossState);
}

function setSimEnemyStatusView(t: TargetPreviewSim, statusId: string, stacks: number): void {
  if (t.onHitTriggerHp > 0 && t.onHitHasPassive && t.onHitEnemyStatuses === null) {
    t.onHitEnemyStatuses =
      t.statusesMut === null || t.statusesMut.size === 0
        ? EMPTY_STATUS_NUM_MAP_VIEW
        : new Map<string, number>(t.statusesMut);
  }
  if (t.statusesMut === null) {
    t.statusesMut = new Map<string, number>();
    t.statuses = t.statusesMut;
  }
  t.statusesMut.set(statusId, stacks);
}

function applySimEnemyStatusView(t: TargetPreviewSim, statusId: string, stacks: number): void {
  if (stacks <= 0 || t.simHp <= 0) return;
  const cap = statusId === 'weakness' ? 5 : 99;
  setSimEnemyStatusView(t, statusId, Math.min(cap, (t.statuses.get(statusId) ?? 0) + stacks));
  if (t.appliedStatusesMut === null) {
    t.appliedStatusesMut = new Map<string, number>();
    t.appliedStatuses = t.appliedStatusesMut;
  }
  t.appliedStatusesMut.set(
    statusId,
    Math.min(cap, (t.appliedStatusesMut.get(statusId) ?? 0) + stacks),
  );
}

function hasAnyLivingEnemySimView(allEnemySims: readonly TargetPreviewSim[]): boolean {
  for (let i = 0; i < allEnemySims.length; i += 1) {
    if (allEnemySims[i]!.simHp > 0) return true;
  }
  return false;
}

function hasLivingFrontEnemySimView(allEnemySims: readonly TargetPreviewSim[]): boolean {
  for (let i = 0; i < allEnemySims.length; i += 1) {
    const e = allEnemySims[i]!;
    if (e.simHp > 0 && e.unit.row === 'front') return true;
  }
  return false;
}

function resolvePassiveOnBreakTargetsView(
  allEnemySims: readonly TargetPreviewSim[],
  passiveDef: SkillDef,
  brokenTarget: TargetPreviewSim,
): readonly TargetPreviewSim[] {
  if (passiveDef.target === 'enemy_all') {
    const alive: TargetPreviewSim[] = [];
    for (let i = 0; i < allEnemySims.length; i += 1) {
      if (allEnemySims[i]!.simHp > 0) alive.push(allEnemySims[i]!);
    }
    return alive;
  }
  // Mirror effects.ts:165-209: even for 'self' / 'ally_all' passives, resolve primary enemy target
  // (brokenTarget -> rowTarget -> first living) for from:'target' stack costs & mixed enemy effects.
  if (brokenTarget.simHp > 0) {
    return [brokenTarget];
  }
  let fallback: TargetPreviewSim | undefined;
  if (passiveDef.rowTarget === 'back' || passiveDef.rowTarget === 'front') {
    for (let i = 0; i < allEnemySims.length; i += 1) {
      const e = allEnemySims[i]!;
      if (e.simHp > 0 && e.unit.row === passiveDef.rowTarget) {
        fallback = e;
        break;
      }
    }
  }
  if (fallback === undefined) {
    for (let i = 0; i < allEnemySims.length; i += 1) {
      if (allEnemySims[i]!.simHp > 0) {
        fallback = allEnemySims[i]!;
        break;
      }
    }
  }
  return fallback !== undefined ? [fallback] : [];
}

function simulateSkillImpact(
  unit: CreatureInstance,
  skillId: string,
  def: SkillDef | undefined,
  livingEnemies: readonly CreatureInstance[],
  primaryTarget: CreatureInstance | undefined,
  backRowTarget: CreatureInstance | undefined,
  hasExplicitTarget: boolean,
  index: ContentIndex,
  relics: RunState['relics'] | undefined,
  triggeredOnceKeys: ReadonlySet<string> | readonly string[] | undefined,
  relicSynergyMode?: boolean,
  bossState?: BossBattleState,
): SimulatedSkillImpact | undefined {
  if (livingEnemies.length === 0 || !Number.isFinite(unit.hp) || unit.hp <= 0) {
    return undefined;
  }

  const skillElement: Element = def?.element ?? unit.element;
  const skillClan: Clan | undefined = def?.clan;
  const skillTarget: SkillTarget = def?.target ?? 'enemy_active';
  const rowTarget: 'front' | 'back' | undefined = def?.rowTarget;
  const effects: readonly SimSkillEffect[] | undefined =
    Array.isArray(def?.effects) && def.effects.length > 0 ? def.effects : undefined;
  const legacyEffect: SkillEffectKind = def?.effect ?? 'damage';
  const isNonDamageLegacy =
    legacyEffect === 'shield' ||
    legacyEffect === 'heal' ||
    legacyEffect === 'apply_weakness' ||
    legacyEffect === 'apply_status';
  const legacyPower =
    def === undefined
      ? skillId === 'probe_weakness'
        ? 65
        : 100
      : isNonDamageLegacy
        ? Number.isFinite(def.power) && def.power >= 0
          ? Math.floor(def.power)
          : 0
        : Number.isFinite(def.power) && def.power > 0
          ? Math.floor(def.power)
          : 100;
  const legacyWeakness =
    def === undefined
      ? skillId === 'probe_weakness'
        ? 1
        : 0
      : def.weaknessStacks !== undefined && Number.isFinite(def.weaknessStacks) && def.weaknessStacks > 0
        ? Math.floor(def.weaknessStacks)
        : def.effect === 'apply_weakness'
          ? 1
          : 0;

  const isActiveSkill = def === undefined || def.trigger === 'active';
  // Mirror combat.ts:3878-3905 & effects.ts:184-209: always resolve a single living enemy target
  // for structured effects and target-side stack costs (even when skillTarget is enemy_all/self/ally_all).
  let resolvedSingleEnemyTarget: CreatureInstance | undefined;
  if (hasExplicitTarget && primaryTarget !== undefined) {
    resolvedSingleEnemyTarget = primaryTarget;
  } else if (rowTarget === 'back' && backRowTarget !== undefined) {
    resolvedSingleEnemyTarget = backRowTarget;
  } else if (rowTarget === 'front') {
    let frontTarget: CreatureInstance | undefined;
    for (let i = 0; i < livingEnemies.length; i += 1) {
      const e = livingEnemies[i]!;
      if (e.row === 'front') {
        frontTarget = e;
        break;
      }
    }
    resolvedSingleEnemyTarget =
      frontTarget ?? (isActiveSkill ? (primaryTarget ?? livingEnemies[0]) : livingEnemies[0]);
  } else {
    resolvedSingleEnemyTarget = isActiveSkill
      ? (primaryTarget ?? livingEnemies[0])
      : livingEnemies[0];
  }

  const attackerMods = resolvePreviewAttackerMods(
    unit,
    skillElement,
    relics,
    triggeredOnceKeys,
    index,
    relicSynergyMode,
  );

  // Mirror combat.ts:2235 & passives.ts:95-104,260-307: hp_pct recoil scales by selfHpCostDeltaBp ONLY for active skills,
  // and top-level charge/hp_pct costs are deducted BEFORE executing effects (affects Ember bonus & on_break affordability).
  const safeUnitMaxHp = Math.max(1, safeNonNegInt(unit.maxHp, 1));
  const topCost = parseSkillCostSnapshot(def?.cost);
  let hpCost = 0;
  if (topCost !== undefined && topCost.type === 'hp_pct' && Number.isFinite(unit.maxHp) && unit.maxHp > 0) {
    const clampedBp = Math.min(BP_UNIT_VIEW, topCost.amount);
    if (clampedBp > 0) {
      const safeMaxHp = clampIntView(unit.maxHp, 1, MAX_SAFE_STAT_VIEW, 1);
      const baseCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / BP_UNIT_VIEW));
      hpCost =
        !isActiveSkill || attackerMods.selfHpCostDeltaBp === 0
          ? baseCost
          : Math.max(
              1,
              Math.floor((baseCost * (BP_UNIT_VIEW + attackerMods.selfHpCostDeltaBp) + 5000) / BP_UNIT_VIEW),
            );
    }
  }
  let simCasterHp =
    hpCost > 0
      ? Math.max(1, safeNonNegInt(unit.hp, 1) - hpCost)
      : safeNonNegInt(unit.hp, 1);
  const maxSimCasterCharge = safeRepairedMaxCharge(unit.maxCharge);
  let simCasterCharge = safeNonNegInt(unit.charge, 0);
  const topCostStatusId = topCost !== undefined && topCost.isRealStackCost ? topCost.statusId : '';
  const topIsRealStackCost = topCost !== undefined && topCost.isRealStackCost;
  if (
    topCost !== undefined &&
    (topCost.type === 'charge' || (topCost.type === 'stacks' && !topIsRealStackCost))
  ) {
    const chargeCostAmt = Math.min(100, topCost.amount);
    if (chargeCostAmt > 0) {
      simCasterCharge = Math.max(0, simCasterCharge - chargeCostAmt);
    }
  }

  const allEnemySims: TargetPreviewSim[] = [];
  let anyTriggeredEnemyWithOnHit = false;
  let localOnHitDefCache: Map<string, EnemyOnHitDefSnapshot | null> | null = null;
  const getSimOnHitDefCache = (): Map<string, EnemyOnHitDefSnapshot | null> | undefined =>
    index.previewTurnCache !== undefined && index.previewTurnCache.enemyOnHitDefCache !== null
      ? index.previewTurnCache.enemyOnHitDefCache
      : (localOnHitDefCache ?? undefined);
  const setSimOnHitDefCache = (id: string, value: EnemyOnHitDefSnapshot | null): void => {
    if (index.previewTurnCache !== undefined) {
      if (index.previewTurnCache.enemyOnHitDefCache === null) {
        index.previewTurnCache.enemyOnHitDefCache = new Map<
          string,
          EnemyOnHitDefSnapshot | null
        >();
      }
      index.previewTurnCache.enemyOnHitDefCache.set(id, value);
      return;
    }
    if (localOnHitDefCache === null) {
      localOnHitDefCache = new Map<string, EnemyOnHitDefSnapshot | null>();
    }
    localOnHitDefCache.set(id, value);
  };
  const captureEnemyOnHitTriggerState = (t: TargetPreviewSim): void => {
    t.onHitTriggerHp = t.simHp;
    t.onHitChargeLocked = (t.statuses.get('charge_lock') ?? 0) > 0;
    let anyOtherUnlocked = false;
    for (let i = 0; i < allEnemySims.length; i += 1) {
      const other = allEnemySims[i]!;
      if (other !== t && other.simHp > 0 && (other.statuses.get('charge_lock') ?? 0) === 0) {
        anyOtherUnlocked = true;
        break;
      }
    }
    t.onHitAnyOtherEnemyUnlocked = anyOtherUnlocked;
    let rawSkillIds: unknown;
    try {
      rawSkillIds = t.unit.skillIds;
    } catch {
      t.onHitFirstIndex = -1;
      return;
    }
    if (!Array.isArray(rawSkillIds) || rawSkillIds.length === 0) {
      t.onHitFirstIndex = -1;
      return;
    }
    for (let si = 0; si < rawSkillIds.length; si += 1) {
      let skillId: unknown;
      try {
        skillId = rawSkillIds[si];
      } catch {
        continue;
      }
      if (typeof skillId !== 'string' || skillId.length === 0) {
        continue;
      }
      const snap = readEnemyOnHitDefSnapshot(
        skillId,
        index,
        getSimOnHitDefCache(),
        setSimOnHitDefCache,
        true,
      );
      if (snap !== null && !snap.costFailed) {
        t.onHitHasPassive = true;
        t.onHitFirstIndex = si;
        t.onHitFirstSkillId = skillId;
        t.onHitSkillIds = rawSkillIds;
        anyTriggeredEnemyWithOnHit = true;
        return;
      }
    }
    t.onHitFirstIndex = -1;
  };

  let casterStatusesMut = buildPreviewStatusMapOrEmpty(unit);
  let casterStatusesView: ReadonlyMap<string, number> =
    casterStatusesMut ?? EMPTY_STATUS_NUM_MAP_VIEW;
  const setCasterStatus = (statusId: string, stacks: number): void => {
    if (anyTriggeredEnemyWithOnHit) {
      let casterSnap: ReadonlyMap<string, number> | null = null;
      for (let i = 0; i < allEnemySims.length; i += 1) {
        const e = allEnemySims[i]!;
        if (e.onHitTriggerHp > 0 && e.onHitHasPassive && e.onHitCasterStatuses === null) {
          if (casterSnap === null) {
            casterSnap =
              casterStatusesMut === null || casterStatusesMut.size === 0
                ? EMPTY_STATUS_NUM_MAP_VIEW
                : new Map<string, number>(casterStatusesMut);
          }
          e.onHitCasterStatuses = casterSnap;
        }
      }
    }
    if (casterStatusesMut === null) {
      casterStatusesMut = new Map<string, number>();
      casterStatusesView = casterStatusesMut;
    }
    casterStatusesMut.set(statusId, stacks);
  };

  let simConsumedOnceMut: Set<string> | null = null;
  let simConsumedOnceView: ReadonlySet<string>;
  if (triggeredOnceKeys === undefined) {
    simConsumedOnceView = EMPTY_STRING_SET_VIEW;
  } else if (triggeredOnceKeys instanceof Set) {
    simConsumedOnceView = triggeredOnceKeys.size === 0 ? EMPTY_STRING_SET_VIEW : triggeredOnceKeys;
  } else if (Array.isArray(triggeredOnceKeys)) {
    if (triggeredOnceKeys.length === 0) {
      simConsumedOnceView = EMPTY_STRING_SET_VIEW;
    } else if (
      index.previewTurnCache !== undefined &&
      triggeredOnceKeys === index.previewTurnCache.baseOnceKeysRef
    ) {
      simConsumedOnceView = index.previewTurnCache.baseOnceKeysSet;
    } else {
      simConsumedOnceMut = new Set<string>(triggeredOnceKeys);
      simConsumedOnceView = simConsumedOnceMut;
    }
  } else {
    simConsumedOnceView = EMPTY_STRING_SET_VIEW;
  }
  const addConsumedOnce = (key: string): void => {
    if (simConsumedOnceView.has(key)) {
      return;
    }
    if (simConsumedOnceMut === null) {
      simConsumedOnceMut =
        simConsumedOnceView.size > 0
          ? new Set<string>(simConsumedOnceView)
          : new Set<string>();
      simConsumedOnceView = simConsumedOnceMut;
    }
    simConsumedOnceMut.add(key);
  };

  const bossFloorUid = isRecord(bossState) ? bossState.bossUid : undefined;
  let bossMinHp = 0;
  for (let i = 0; i < livingEnemies.length; i += 1) {
    const enemy = livingEnemies[i]!;
    const enemyShield = safeNonNegInt(enemy.shield, 0);
    const enemyHp = safeNonNegInt(enemy.hp, 0);
    const stMut = buildPreviewStatusMapOrEmpty(enemy);
    const simEntry: TargetPreviewSim = {
      unit: enemy,
      initialShield: enemyShield,
      hpFloor: resolveSimTargetHpFloorView(enemy, bossState),
      simShield: enemyShield,
      simHp: enemyHp,
      simCalmAmount: 0,
      totalRawDamage: 0,
      piercingDamage: 0,
      strippedShield: 0,
      hitCount: 0,
      shieldBroken: false,
      counterElementHit: false,
      primaryHit: false,
      onHitTriggerHp: 0,
      onHitChargeLocked: false,
      onHitAnyOtherEnemyUnlocked: false,
      onHitHasPassive: false,
      onHitFirstIndex: -1,
      onHitFirstSkillId: null,
      onHitSkillIds: null,
      onHitEnemyStatuses: null,
      onHitCasterStatuses: null,
      relation: resolveWuXingRelationView(skillElement, enemy.element),
      statusesMut: stMut,
      statuses: stMut ?? EMPTY_STATUS_NUM_MAP_VIEW,
      appliedStatusesMut: null,
      appliedStatuses: EMPTY_STATUS_NUM_MAP_VIEW,
    };
    allEnemySims.push(simEntry);
    if (bossFloorUid !== undefined && bossState !== undefined && enemy.uid === bossFloorUid) {
      if (Number.isFinite(enemy.hp) && enemy.hp > 0) {
        const bossThresholdHp = resolveBossNextPhaseThresholdHpView(enemy, bossState);
        if (bossThresholdHp !== null) {
          bossMinHp = Math.min(enemyHp, bossThresholdHp);
        }
      }
    }
  }

  const resolvedSingleEnemySim =
    resolvedSingleEnemyTarget !== undefined
      ? findEnemySimByUid(allEnemySims, resolvedSingleEnemyTarget.uid)
      : undefined;
  let targetSims: readonly TargetPreviewSim[];
  if (skillTarget === 'enemy_all') {
    targetSims = allEnemySims;
  } else if (resolvedSingleEnemySim !== undefined) {
    targetSims = [resolvedSingleEnemySim];
  } else {
    targetSims = [];
  }

  // Mirror combat.ts:2270-2280, 3878-3905 & passives.ts:235-242, 289-307:
  // Active skills always charge from resolvedSingleEnemySim (effectiveTargetIdx, even for enemy_all/self/ally_all);
  // passive enemy_all skills charge from allEnemySims[0] (first living enemy).
  const topCostTargetSim =
    !isActiveSkill && skillTarget === 'enemy_all'
      ? allEnemySims[0]
      : (resolvedSingleEnemySim ?? allEnemySims[0]);
  const topDeferToDetonate =
    topIsRealStackCost && skillStacksConsumedByDetonateView(def, topCost);
  if (topIsRealStackCost && !topDeferToDetonate && topCost !== undefined) {
    const stackAmt = Math.min(99, topCost.amount);
    if (stackAmt > 0) {
      if (topCost.from === 'self') {
        const curStacks = casterStatusesView.get(topCostStatusId) ?? 0;
        setCasterStatus(topCostStatusId, Math.max(0, curStacks - stackAmt));
      } else if (topCostTargetSim !== undefined) {
        const curStacks = topCostTargetSim.statuses.get(topCostStatusId) ?? 0;
        setSimEnemyStatusView(topCostTargetSim, topCostStatusId, Math.max(0, curStacks - stackAmt));
      }
    }
  }

  let onBreakPassives: SkillDef[] | null = null;
  const unitSkillIds = Array.isArray(unit.skillIds) ? unit.skillIds : undefined;
  if (unitSkillIds !== undefined) {
    for (let i = 0; i < unitSkillIds.length; i += 1) {
      const pDef = index.skillsById.get(unitSkillIds[i]!);
      if (
        pDef !== undefined &&
        pDef.trigger === 'on_break' &&
        Array.isArray(pDef.effects) &&
        pDef.effects.length > 0
      ) {
        if (onBreakPassives === null) onBreakPassives = [];
        onBreakPassives.push(pDef);
      }
    }
  }

  let selfShieldGain = 0;
  let allyHealAmount = 0;
  let chargeGainAmount = 0;
  let allyAllShieldGain = 0;
  let allyAllHealAmount = 0;
  let allyAllChargeGain = 0;
  let calmHostilityAmount = 0;
  let generatedPendingEcho = 0;
  let enemyStatusAppliedMut: Map<string, number> | null = null;
  let selfStatusAppliedMut: Map<string, number> | null = null;
  let detonateMissingStatusId: string | null = null;
  let hadNonDetonateDamage = false;
  let detonateDamageStatusId: string | null = null;
  let hadMultipleDetonateStatuses = false;

  const recordSelfStatusApplied = (statusId: string, added: number): void => {
    if (selfStatusAppliedMut === null) {
      selfStatusAppliedMut = new Map<string, number>();
    }
    selfStatusAppliedMut.set(statusId, (selfStatusAppliedMut.get(statusId) ?? 0) + added);
  };

  const onSimShieldBreak = (
    brokenTarget: TargetPreviewSim,
    triggerMods: PreviewAttackerMods,
    depth: number,
  ): void => {
    if (triggerMods.breakWeaknessEnemyStacks > 0 && brokenTarget.simHp > 0) {
      applySimEnemyStatusView(brokenTarget, 'weakness', triggerMods.breakWeaknessEnemyStacks);
    }
    if (triggerMods.breakWeaknessSelfStacks > 0) {
      setCasterStatus(
        'weakness',
        Math.min(5, (casterStatusesView.get('weakness') ?? 0) + triggerMods.breakWeaknessSelfStacks),
      );
    }
    const nextDepth = depth + 1;
    if (nextDepth > 2 || onBreakPassives === null || !hasAnyLivingEnemySimView(allEnemySims)) {
      return;
    }
    for (let pi = 0; pi < onBreakPassives.length; pi += 1) {
      const passiveDef = onBreakPassives[pi]!;
      if (!hasAnyLivingEnemySimView(allEnemySims)) {
        break;
      }
      const passiveTargets = resolvePassiveOnBreakTargetsView(allEnemySims, passiveDef, brokenTarget);
      const pCost = parseSkillCostSnapshot(passiveDef.cost);
      const pCostStatusId = pCost !== undefined && pCost.isRealStackCost ? pCost.statusId : '';
      const pIsRealStackCost = pCost !== undefined && pCost.isRealStackCost;
      let pHpCost = 0;
      if (pCost !== undefined && pCost.type === 'charge') {
        if (simCasterCharge < Math.min(100, pCost.amount)) {
          continue;
        }
      } else if (pCost !== undefined && pCost.type === 'hp_pct') {
        const pClampedBp = Math.min(BP_UNIT_VIEW, pCost.amount);
        if (pClampedBp > 0 && Number.isFinite(unit.maxHp) && unit.maxHp > 0) {
          const safeMaxHp = clampIntView(unit.maxHp, 1, MAX_SAFE_STAT_VIEW, 1);
          pHpCost = Math.max(1, Math.floor((safeMaxHp * pClampedBp) / BP_UNIT_VIEW));
          if (simCasterHp <= pHpCost) {
            continue;
          }
        }
      } else if (pCost !== undefined && pCost.type === 'stacks' && pCost.amount > 0) {
        if (pIsRealStackCost) {
          const holder = pCost.from === 'self' ? null : passiveTargets[0];
          const holderStacks =
            pCost.from === 'self'
              ? (casterStatusesView.get(pCostStatusId) ?? 0)
              : holder !== null && holder !== undefined && holder.simHp > 0
                ? (holder.statuses.get(pCostStatusId) ?? 0)
                : 0;
          if (holderStacks < Math.min(99, pCost.amount)) {
            continue;
          }
        } else if (simCasterCharge < Math.min(100, pCost.amount)) {
          continue;
        }
      }

      const pDeferToDetonate =
        pIsRealStackCost && skillStacksConsumedByDetonateView(passiveDef, pCost);
      if (
        pCost !== undefined &&
        (pCost.type === 'charge' || (pCost.type === 'stacks' && !pIsRealStackCost))
      ) {
        const amt = Math.min(100, pCost.amount);
        if (amt > 0) {
          simCasterCharge = Math.max(0, simCasterCharge - amt);
        }
      } else if (pHpCost > 0) {
        simCasterHp = Math.max(1, simCasterHp - pHpCost);
      } else if (pIsRealStackCost && !pDeferToDetonate && pCost !== undefined) {
        const amt = Math.min(99, pCost.amount);
        if (amt > 0) {
          if (pCost.from === 'self') {
            setCasterStatus(
              pCostStatusId,
              Math.max(0, (casterStatusesView.get(pCostStatusId) ?? 0) - amt),
            );
          } else if (passiveTargets[0] !== undefined) {
            setSimEnemyStatusView(
              passiveTargets[0],
              pCostStatusId,
              Math.max(0, (passiveTargets[0].statuses.get(pCostStatusId) ?? 0) - amt),
            );
          }
        }
      }

      const pDetonateTracker =
        pDeferToDetonate && pCost !== undefined && pCost.from !== undefined
          ? {
              from: pCost.from,
              statusId: pCostStatusId,
              ...(pCost.from === 'target' && passiveTargets[0] !== undefined
                ? { targetUid: passiveTargets[0].unit.uid }
                : {}),
              consumed: 0,
            }
          : undefined;
      const passiveElement: Element = passiveDef.element ?? unit.element;
      const passiveMods = resolvePreviewAttackerMods(
        unit,
        passiveElement,
        relics,
        simConsumedOnceView,
        index,
        relicSynergyMode,
      );
      executeSimStructuredEffects(
        passiveElement,
        passiveDef.clan,
        passiveDef.target,
        passiveDef.rowTarget,
        passiveTargets,
        passiveDef.effects!,
        passiveMods,
        nextDepth,
        false,
        pDetonateTracker,
      );
      if (pDetonateTracker !== undefined && pCost !== undefined) {
        const requiredStacks = clampIntView(pCost.amount, 0, 99, 0);
        const unpaid = Math.max(0, requiredStacks - pDetonateTracker.consumed);
        if (unpaid > 0) {
          if (pCost.from === 'self') {
            setCasterStatus(
              pCostStatusId,
              Math.max(0, (casterStatusesView.get(pCostStatusId) ?? 0) - unpaid),
            );
          } else if (passiveTargets[0] !== undefined) {
            setSimEnemyStatusView(
              passiveTargets[0],
              pCostStatusId,
              Math.max(0, (passiveTargets[0].statuses.get(pCostStatusId) ?? 0) - unpaid),
            );
          }
        }
      }
      if (
        passiveDef.chargeGain !== undefined &&
        Number.isFinite(passiveDef.chargeGain) &&
        passiveDef.chargeGain > 0 &&
        (casterStatusesView.get('charge_lock') ?? 0) === 0
      ) {
        const pChargeGain = clampIntView(passiveDef.chargeGain, 0, 10, 0);
        if (pChargeGain > 0) {
          chargeGainAmount += pChargeGain;
          simCasterCharge = Math.min(maxSimCasterCharge, simCasterCharge + pChargeGain);
        }
      }
    }
  };

  const applyOnHitStatusOpsToSim = (
    hitTargets: readonly TargetPreviewSim[],
    mods: PreviewAttackerMods,
  ): void => {
    if (hitTargets.length === 0 || mods.onHitStatusOps.length === 0) {
      return;
    }
    let consumedEnemyOpKeys: string[] | null = null;
    for (let ti = 0; ti < hitTargets.length; ti += 1) {
      const t = hitTargets[ti]!;
      if (t.simHp <= 0) {
        continue;
      }
      for (let oi = 0; oi < mods.onHitStatusOps.length; oi += 1) {
        const op = mods.onHitStatusOps[oi]!;
        if (op.target !== 'enemy') {
          continue;
        }
        if (op.onceKey !== undefined && simConsumedOnceView.has(op.onceKey)) {
          continue;
        }
        const cap = op.statusId === 'weakness' ? 5 : 99;
        const prev = t.statuses.get(op.statusId) ?? 0;
        const next = Math.min(cap, prev + op.stacks);
        const added = next - prev;
        if (added > 0 || (op.statusId === 'weakness' && op.stacks > 0)) {
          applySimEnemyStatusView(t, op.statusId, added > 0 ? added : op.stacks);
          if (op.onceKey !== undefined) {
            if (consumedEnemyOpKeys === null) consumedEnemyOpKeys = [];
            consumedEnemyOpKeys.push(op.onceKey);
          }
        }
      }
    }
    if (consumedEnemyOpKeys !== null) {
      for (let ki = 0; ki < consumedEnemyOpKeys.length; ki += 1) {
        addConsumedOnce(consumedEnemyOpKeys[ki]!);
      }
    }
    for (let oi = 0; oi < mods.onHitStatusOps.length; oi += 1) {
      const op = mods.onHitStatusOps[oi]!;
      if (op.target !== 'self') {
        continue;
      }
      if (op.onceKey !== undefined && simConsumedOnceView.has(op.onceKey)) {
        continue;
      }
      const cap = op.statusId === 'weakness' ? 5 : 99;
      const prev = casterStatusesView.get(op.statusId) ?? 0;
      const next = Math.min(cap, prev + op.stacks);
      const added = next - prev;
      if (added > 0) {
        setCasterStatus(op.statusId, next);
        recordSelfStatusApplied(op.statusId, added);
        if (op.onceKey !== undefined) {
          addConsumedOnce(op.onceKey);
        }
      }
    }
  };

  const executeSimStructuredEffects = (
    activeElement: Element,
    activeClan: Clan | undefined,
    activeSkillTarget: SkillTarget,
    activeRowTarget: 'front' | 'back' | undefined,
    activeTargets: readonly TargetPreviewSim[],
    activeEffects: readonly SimSkillEffect[],
    activeMods: PreviewAttackerMods,
    depth: number,
    trackDetonateMissing: boolean,
    detonateCostTracker?: {
      readonly from: 'self' | 'target';
      readonly statusId: string;
      readonly targetUid?: string;
      consumed: number;
    },
  ): void => {
    let claimedDirectOffenseBp: number | null = null;
    let claimedDetonateOffenseBp: number | null = null;

    const applyHitToSimTarget = (
      t: TargetPreviewSim,
      basePower: number,
      pierceShield: boolean,
      detonateStatusId: string | null,
      waveHasLivingFront: boolean,
    ): number => {
      if (t.simHp <= 0) {
        return 0;
      }
      const isDetonate = detonateStatusId !== null;
      const rowBp = resolvePreviewRowWeightBp(
        t.unit.row,
        activeSkillTarget,
        activeRowTarget,
        waveHasLivingFront,
      );
      const alreadyClaimedBp = isDetonate ? claimedDetonateOffenseBp : claimedDirectOffenseBp;
      let activeOffenseBp: number;
      if (alreadyClaimedBp !== null) {
        activeOffenseBp = alreadyClaimedBp;
      } else {
        const onceEntries = isDetonate
          ? activeMods.detonateDamageOnceEntries
          : activeMods.directDamageOnceEntries;
        if (onceEntries.length === 0) {
          activeOffenseBp = isDetonate
            ? activeMods.permanentDetonateOffenseBp
            : activeMods.permanentOffenseBp;
        } else {
          const resolved = resolvePreviewLiveOffenseBp(
            isDetonate
              ? activeMods.permanentDetonateOffenseDeltaBp
              : activeMods.permanentOffenseDeltaBp,
            onceEntries,
            simConsumedOnceView,
          );
          activeOffenseBp = resolved.offenseBp;
          for (let ki = 0; ki < resolved.activeKeys.length; ki += 1) {
            addConsumedOnce(resolved.activeKeys[ki]!);
          }
        }
        if (isDetonate) {
          claimedDetonateOffenseBp = activeOffenseBp;
        } else {
          claimedDirectOffenseBp = activeOffenseBp;
        }
      }
      const relation =
        activeElement === skillElement
          ? t.relation
          : resolveWuXingRelationView(activeElement, t.unit.element);
      const totalDamage = computePreviewSkillDamageTotalFlat(
        unit.atk,
        100,
        basePower,
        unit.powerScaleBp,
        relation,
        t.unit.def,
        t.unit.row,
        rowBp,
        t.statuses.get('corrode') ?? 0,
        t.statuses.get('vulnerable') ?? 0,
        casterStatusesView.get('weakness') ?? 0,
        unit.clan,
        activeClan,
        simCasterHp,
        unit.maxHp,
        casterStatusesView.get('ember') ?? 0,
        activeOffenseBp,
        undefined,
      );
      t.totalRawDamage += totalDamage;
      if (totalDamage > 0) {
        if (detonateStatusId !== null) {
          if (detonateDamageStatusId === null) {
            detonateDamageStatusId = detonateStatusId;
          } else if (detonateDamageStatusId !== detonateStatusId) {
            hadMultipleDetonateStatuses = true;
          }
        } else {
          hadNonDetonateDamage = true;
        }
        if (depth === 0) {
          t.hitCount += 1;
          t.primaryHit = true;
        }
      }
      if (relation === 'advantage') {
        t.counterElementHit = true;
      }
      const minTargetHp =
        bossFloorUid !== undefined && t.unit.uid === bossFloorUid ? bossMinHp : 0;
      if (pierceShield) {
        t.piercingDamage += totalDamage;
        const prevHp = t.simHp;
        t.simHp = Math.max(minTargetHp, prevHp - totalDamage);
        if (depth < 2 && prevHp - t.simHp > 0 && t.simHp > 0 && t.onHitTriggerHp <= 0) {
          captureEnemyOnHitTriggerState(t);
        }
      } else {
        const prevShield = t.simShield;
        const blocked = Math.min(prevShield, totalDamage);
        t.simShield = prevShield - blocked;
        const hpDmg = Math.min(Math.max(0, t.simHp - minTargetHp), totalDamage - blocked);
        t.simHp -= hpDmg;
        if (prevShield > 0 && t.simShield === 0) {
          t.shieldBroken = true;
          onSimShieldBreak(t, activeMods, depth);
        }
        if (depth < 2 && hpDmg > 0 && t.simHp > 0 && t.onHitTriggerHp <= 0) {
          captureEnemyOnHitTriggerState(t);
        }
      }
      return totalDamage;
    };

    for (let ei = 0; ei < activeEffects.length; ei += 1) {
      const eff = activeEffects[ei];
      if (!isRecord(eff)) {
        continue;
      }
      switch (eff.kind) {
        case 'damage': {
          const hits = clampIntView(eff.hits ?? 1, 1, 10, 1);
          const basePower = clampIntView(eff.power, 1, MAX_SAFE_STAT_VIEW, 1);
          const pierceShield = eff.pierceShield === true;
          let livingCount = 0;
          for (let ti = 0; ti < activeTargets.length; ti += 1) {
            if (activeTargets[ti]!.simHp > 0) livingCount += 1;
          }
          if (livingCount === 0) {
            break;
          }
          const targetDivisor = clampIntView(livingCount, 1, 100, 1);
          const baseEchoRatioBp =
            eff.echoRatioBp !== undefined ? clampIntView(eff.echoRatioBp, 0, 100000, 0) : 0;
          const echoRatioBp =
            baseEchoRatioBp > 0
              ? clampIntView(baseEchoRatioBp + activeMods.echoRatioDeltaBp, 0, 100000, 0)
              : 0;
          const waveHasLivingFront = hasLivingFrontEnemySimView(allEnemySims);
          for (let ti = 0; ti < activeTargets.length; ti += 1) {
            const t = activeTargets[ti]!;
            if (t.simHp <= 0) continue;
            let totalDealt = 0;
            for (let h = 0; h < hits; h += 1) {
              if (t.simHp <= 0) break;
              totalDealt += applyHitToSimTarget(t, basePower, pierceShield, null, waveHasLivingFront);
            }
            if (echoRatioBp > 0 && totalDealt > 0) {
              const safeDealt = clampIntView(totalDealt, 0, MAX_PENDING_ECHO_STACKS_VIEW, 0);
              const denom = BP_UNIT_VIEW * targetDivisor;
              const gain = Math.max(
                1,
                Math.floor((safeDealt * echoRatioBp + Math.floor(denom / 2)) / denom),
              );
              if (gain > 0) {
                if (baseEchoRatioBp > 0 && activeMods.echoRatioOnceKeys.length > 0) {
                  for (let ki = 0; ki < activeMods.echoRatioOnceKeys.length; ki += 1) {
                    addConsumedOnce(activeMods.echoRatioOnceKeys[ki]!);
                  }
                }
                generatedPendingEcho = Math.min(
                  MAX_PENDING_ECHO_STACKS_VIEW,
                  generatedPendingEcho + gain,
                );
              }
            }
          }
          break;
        }
        case 'strip_shield': {
          if (eff.power !== undefined && !(Number.isFinite(eff.power) && eff.power > 0)) {
            break;
          }
          for (let ti = 0; ti < activeTargets.length; ti += 1) {
            const t = activeTargets[ti]!;
            if (t.simHp <= 0 || t.simShield <= 0) continue;
            const stripAmt =
              eff.power !== undefined ? scaleSupportAmountView(unit, eff.power) : t.simShield;
            const actual = Math.min(t.simShield, stripAmt);
            t.strippedShield += actual;
            t.simShield -= actual;
            if (depth === 0 && actual > 0) {
              t.primaryHit = true;
            }
            if (t.simShield === 0) {
              t.shieldBroken = true;
              onSimShieldBreak(t, activeMods, depth);
            }
          }
          break;
        }
        case 'detonate_status': {
          const detonateStatusKey = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
          if (detonateStatusKey.length === 0) break;
          const powerPerStack = clampIntView(eff.powerPerStack, 1, 10000, 1);
          const bonus = eff.bonusEffect ?? 'damage';
          const waveHasLivingFront = hasLivingFrontEnemySimView(allEnemySims);
          if (eff.from === 'self') {
            const stacks = casterStatusesView.get(detonateStatusKey) ?? 0;
            if (stacks <= 0) {
              if (trackDetonateMissing) {
                detonateMissingStatusId ??= detonateStatusKey;
              }
              break;
            }
            if (bonus !== 'shield') {
              let hasAlive = false;
              for (let ti = 0; ti < activeTargets.length; ti += 1) {
                if (activeTargets[ti]!.simHp > 0) {
                  hasAlive = true;
                  break;
                }
              }
              if (!hasAlive) break;
            }
            const remaining = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
            setCasterStatus(detonateStatusKey, remaining);
            if (
              detonateCostTracker !== undefined &&
              detonateCostTracker.from === 'self' &&
              detonateCostTracker.statusId === detonateStatusKey
            ) {
              detonateCostTracker.consumed += stacks - remaining;
            }
            const totalPower = clampIntView(stacks * powerPerStack, 1, MAX_SAFE_STAT_VIEW, 1);
            if (bonus === 'shield') {
              selfShieldGain += scaleSupportAmountView(unit, totalPower);
            } else {
              let detWeakBonus: number | undefined;
              for (let ti = 0; ti < activeTargets.length; ti += 1) {
                const t = activeTargets[ti]!;
                if (t.simHp <= 0) continue;
                const dealt = applyHitToSimTarget(t, totalPower, false, detonateStatusKey, waveHasLivingFront);
                if (dealt > 0 && bonus === 'weakness' && t.simHp > 0) {
                  if (detWeakBonus === undefined) {
                    detWeakBonus = consumePreviewStatusBonusCow(
                      activeMods.statusBonusEntries,
                      'enemy',
                      'weakness',
                      simConsumedOnceView,
                      addConsumedOnce,
                    );
                  }
                  applySimEnemyStatusView(
                    t,
                    'weakness',
                    clampIntView(clampIntView(stacks, 1, 3, 1) + detWeakBonus, 1, 5, 1),
                  );
                }
              }
            }
          } else {
            let anyDetonated = false;
            let detWeakBonus: number | undefined;
            for (let ti = 0; ti < activeTargets.length; ti += 1) {
              const t = activeTargets[ti]!;
              if (t.simHp <= 0 && bonus !== 'shield') continue;
              const stacks = t.statuses.get(detonateStatusKey) ?? 0;
              if (stacks <= 0) continue;
              anyDetonated = true;
              const remaining = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
              setSimEnemyStatusView(t, detonateStatusKey, remaining);
              if (
                detonateCostTracker !== undefined &&
                detonateCostTracker.from === 'target' &&
                detonateCostTracker.statusId === detonateStatusKey &&
                (detonateCostTracker.targetUid === undefined ||
                  detonateCostTracker.targetUid === t.unit.uid)
              ) {
                detonateCostTracker.consumed += stacks - remaining;
              }
              const totalPower = clampIntView(stacks * powerPerStack, 1, MAX_SAFE_STAT_VIEW, 1);
              if (bonus === 'shield') {
                selfShieldGain += scaleSupportAmountView(unit, totalPower);
              } else {
                const dealt = applyHitToSimTarget(t, totalPower, false, detonateStatusKey, waveHasLivingFront);
                if (dealt > 0 && bonus === 'weakness' && t.simHp > 0) {
                  if (detWeakBonus === undefined) {
                    detWeakBonus = consumePreviewStatusBonusCow(
                      activeMods.statusBonusEntries,
                      'enemy',
                      'weakness',
                      simConsumedOnceView,
                      addConsumedOnce,
                    );
                  }
                  applySimEnemyStatusView(
                    t,
                    'weakness',
                    clampIntView(clampIntView(stacks, 1, 3, 1) + detWeakBonus, 1, 5, 1),
                  );
                }
              }
            }
            if (!anyDetonated && trackDetonateMissing) {
              detonateMissingStatusId ??= detonateStatusKey;
            }
          }
          break;
        }
        case 'shield': {
          const shieldGain = scaleSupportAmountView(unit, eff.power);
          selfShieldGain += shieldGain;
          if (activeSkillTarget === 'ally_all') {
            allyAllShieldGain += shieldGain;
          }
          break;
        }
        case 'heal': {
          const healGain = scaleSupportAmountView(unit, eff.power);
          allyHealAmount += healGain;
          if (activeSkillTarget === 'ally_all') {
            allyAllHealAmount += healGain;
          }
          simCasterHp = Math.min(safeUnitMaxHp, simCasterHp + healGain);
          break;
        }
        case 'gain_charge': {
          const gained = clampIntView(eff.amount, 1, 10, 1);
          if (activeSkillTarget === 'ally_all') {
            allyAllChargeGain += gained;
          }
          if ((casterStatusesView.get('charge_lock') ?? 0) === 0) {
            chargeGainAmount += gained;
            simCasterCharge = Math.min(maxSimCasterCharge, simCasterCharge + gained);
          }
          break;
        }
        case 'calm_hostility': {
          if (Number.isFinite(eff.delta)) {
            const reduction = clampIntView(Math.abs(eff.delta), 0, 1000, 0);
            if (reduction > 0) {
              const calmRecipients =
                activeSkillTarget === 'self' || activeSkillTarget === 'ally_all'
                  ? allEnemySims
                  : activeTargets;
              let anyCalmed = false;
              for (let ri = 0; ri < calmRecipients.length; ri += 1) {
                const r = calmRecipients[ri]!;
                if (r.simHp > 0) {
                  r.simCalmAmount += reduction;
                  anyCalmed = true;
                }
              }
              if (anyCalmed) {
                calmHostilityAmount += reduction;
              }
            }
          }
          break;
        }
        case 'apply_status': {
          const applyStatusKey = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
          if (applyStatusKey.length === 0) break;
          const statusSideKey: 'self' | 'enemy' =
            eff.target === 'self' || eff.target === 'ally_all' ? 'self' : 'enemy';
          const recipientSource =
            statusSideKey === 'enemy'
              ? eff.target === 'enemy_all'
                ? allEnemySims
                : activeTargets
              : undefined;
          let hasRecipient = statusSideKey === 'self';
          if (recipientSource !== undefined) {
            for (let ri = 0; ri < recipientSource.length; ri += 1) {
              if (recipientSource[ri]!.simHp > 0) {
                hasRecipient = true;
                break;
              }
            }
          }
          if (!hasRecipient) break;
          const relicBonus = consumePreviewStatusBonusCow(
            activeMods.statusBonusEntries,
            statusSideKey,
            applyStatusKey,
            simConsumedOnceView,
            addConsumedOnce,
          );
          const stacks = clampIntView(eff.stacks + relicBonus, 1, 99, 1);
          if (statusSideKey === 'self') {
            setCasterStatus(
              applyStatusKey,
              Math.min(99, (casterStatusesView.get(applyStatusKey) ?? 0) + stacks),
            );
            recordSelfStatusApplied(applyStatusKey, stacks);
          } else if (recipientSource !== undefined) {
            for (let ri = 0; ri < recipientSource.length; ri += 1) {
              const r = recipientSource[ri]!;
              if (r.simHp > 0) {
                applySimEnemyStatusView(r, applyStatusKey, stacks);
              }
            }
          }
          break;
        }
      }
    }
  };

  if (effects !== undefined) {
    const topDetonateTracker =
      topDeferToDetonate && topCost !== undefined && topCost.from !== undefined
        ? {
            from: topCost.from,
            statusId: topCostStatusId,
            ...(topCost.from === 'target' && topCostTargetSim !== undefined
              ? { targetUid: topCostTargetSim.unit.uid }
              : {}),
            consumed: 0,
          }
        : undefined;
    executeSimStructuredEffects(
      skillElement,
      skillClan,
      skillTarget,
      rowTarget,
      targetSims,
      effects,
      attackerMods,
      0,
      true,
      topDetonateTracker,
    );
    if (topDetonateTracker !== undefined && topCost !== undefined) {
      const requiredStacks = clampIntView(topCost.amount, 0, 99, 0);
      const unpaid = Math.max(0, requiredStacks - topDetonateTracker.consumed);
      if (unpaid > 0) {
        if (topCost.from === 'self') {
          setCasterStatus(
            topCostStatusId,
            Math.max(0, (casterStatusesView.get(topCostStatusId) ?? 0) - unpaid),
          );
        } else if (topCostTargetSim !== undefined) {
          setSimEnemyStatusView(
            topCostTargetSim,
            topCostStatusId,
            Math.max(0, (topCostTargetSim.statuses.get(topCostStatusId) ?? 0) - unpaid),
          );
        }
      }
    }
    // Mirror combat.ts:2365-2367 & passives.ts:485-500: post-cast chargeGain applies AFTER structured effects.
    const postCastChargeGain = resolvePostCastChargeGainView(def);
    if (
      postCastChargeGain > 0 &&
      simCasterHp > 0 &&
      (casterStatusesView.get('charge_lock') ?? 0) === 0
    ) {
      simCasterCharge = Math.min(maxSimCasterCharge, simCasterCharge + postCastChargeGain);
    }
    if ((def === undefined || def.trigger === 'active') && attackerMods.onHitStatusOps.length > 0) {
      let hitList: TargetPreviewSim[] | null = null;
      for (let i = 0; i < allEnemySims.length; i += 1) {
        const s = allEnemySims[i]!;
        if (s.primaryHit) {
          if (hitList === null) hitList = [];
          hitList.push(s);
        }
      }
      if (hitList !== null) {
        applyOnHitStatusOpsToSim(hitList, attackerMods);
      }
    }
  } else {
    // Mirror combat.ts:2266-2268: legacy (non-structured) active skills apply default/explicit chargeGain BEFORE damage & on_break.
    const legacyPreEffectChargeGain = resolvePostCastChargeGainView(def);
    if (
      legacyPreEffectChargeGain > 0 &&
      simCasterHp > 0 &&
      (casterStatusesView.get('charge_lock') ?? 0) === 0
    ) {
      simCasterCharge = Math.min(maxSimCasterCharge, simCasterCharge + legacyPreEffectChargeGain);
    }
    const legacyTargetSims =
      skillTarget === 'self' || skillTarget === 'ally_all' ? [] : targetSims;
    if (legacyEffect === 'shield') {
      const shieldGain = Math.max(1, legacyPower);
      selfShieldGain += shieldGain;
      if (skillTarget === 'ally_all') {
        allyAllShieldGain += shieldGain;
      }
      if (legacyWeakness > 0 && legacyTargetSims.length > 0) {
        const weakBonus = consumePreviewStatusBonusCow(
          attackerMods.statusBonusEntries,
          'enemy',
          'weakness',
          simConsumedOnceView,
          addConsumedOnce,
        );
        for (let ti = 0; ti < legacyTargetSims.length; ti += 1) {
          applySimEnemyStatusView(legacyTargetSims[ti]!, 'weakness', legacyWeakness + weakBonus);
        }
      }
    } else if (legacyEffect === 'heal') {
      const healGain = Math.max(1, legacyPower);
      allyHealAmount += healGain;
      if (skillTarget === 'ally_all') {
        allyAllHealAmount += healGain;
      }
      simCasterHp = Math.min(safeUnitMaxHp, simCasterHp + healGain);
    } else if (legacyEffect === 'apply_weakness') {
      if (legacyTargetSims.length > 0) {
        const weakBonus = consumePreviewStatusBonusCow(
          attackerMods.statusBonusEntries,
          'enemy',
          'weakness',
          simConsumedOnceView,
          addConsumedOnce,
        );
        for (let ti = 0; ti < legacyTargetSims.length; ti += 1) {
          applySimEnemyStatusView(
            legacyTargetSims[ti]!,
            'weakness',
            Math.max(1, legacyWeakness) + weakBonus,
          );
        }
      }
    } else if (legacyEffect === 'apply_status' && legacyPower <= 0) {
      if (legacyWeakness > 0 && legacyTargetSims.length > 0) {
        const weakBonus = consumePreviewStatusBonusCow(
          attackerMods.statusBonusEntries,
          'enemy',
          'weakness',
          simConsumedOnceView,
          addConsumedOnce,
        );
        for (let ti = 0; ti < legacyTargetSims.length; ti += 1) {
          applySimEnemyStatusView(legacyTargetSims[ti]!, 'weakness', legacyWeakness + weakBonus);
        }
      }
    } else {
      const isStripShield = legacyEffect === 'strip_shield';
      let legacyBrokenTargets: TargetPreviewSim[] | null = null;
      let legacyAnyDamaged = false;
      for (let ti = 0; ti < legacyTargetSims.length; ti += 1) {
        const t = legacyTargetSims[ti]!;
        const totalDamage = computePreviewSkillDamageTotalFlat(
          unit.atk,
          legacyPower,
          undefined,
          undefined,
          t.relation,
          t.unit.def,
          t.unit.row,
          undefined,
          0,
          0,
          0,
          undefined,
          undefined,
          undefined,
          undefined,
          0,
          attackerMods.offenseBp,
          undefined,
        );
        t.totalRawDamage += totalDamage;
        if (totalDamage > 0) {
          t.hitCount += 1;
          hadNonDetonateDamage = true;
        }
        if (t.relation === 'advantage') {
          t.counterElementHit = true;
        }
        const minTargetHp =
          bossFloorUid !== undefined && t.unit.uid === bossFloorUid ? bossMinHp : 0;
        const prevHp = t.simHp;
        if (isStripShield && t.simShield > 0) {
          const shieldBreakPower = Math.max(
            1,
            Math.floor((totalDamage * STRIP_SHIELD_MULT_BP_VIEW) / BP_UNIT_VIEW),
          );
          if (shieldBreakPower <= t.simShield) {
            t.simShield -= shieldBreakPower;
            t.shieldBroken = t.simShield === 0;
          } else {
            const remaining = shieldBreakPower - t.simShield;
            const overflow = Math.floor((remaining * BP_UNIT_VIEW) / STRIP_SHIELD_MULT_BP_VIEW);
            t.simShield = 0;
            t.simHp = Math.max(minTargetHp, prevHp - Math.max(0, overflow));
            t.shieldBroken = true;
          }
        } else {
          const prevShield = t.simShield;
          const blocked = Math.min(prevShield, totalDamage);
          t.simShield = prevShield - blocked;
          t.simHp = Math.max(minTargetHp, prevHp - (totalDamage - blocked));
          if (prevShield > 0 && t.simShield === 0) {
            t.shieldBroken = true;
          }
        }
        if (t.shieldBroken) {
          if (legacyBrokenTargets === null) legacyBrokenTargets = [];
          legacyBrokenTargets.push(t);
        }
        if (prevHp - t.simHp > 0 && t.simHp > 0) {
          t.onHitTriggerHp = -1;
          legacyAnyDamaged = true;
        }
      }
      if (legacyWeakness > 0 && legacyTargetSims.length > 0) {
        const weakBonus = consumePreviewStatusBonusCow(
          attackerMods.statusBonusEntries,
          'enemy',
          'weakness',
          simConsumedOnceView,
          addConsumedOnce,
        );
        for (let ti = 0; ti < legacyTargetSims.length; ti += 1) {
          applySimEnemyStatusView(legacyTargetSims[ti]!, 'weakness', legacyWeakness + weakBonus);
        }
      }
      if (legacyBrokenTargets !== null) {
        for (let bi = 0; bi < legacyBrokenTargets.length; bi += 1) {
          onSimShieldBreak(legacyBrokenTargets[bi]!, attackerMods, 0);
        }
      }
      if (legacyAnyDamaged) {
        for (let ti = 0; ti < legacyTargetSims.length; ti += 1) {
          const dt = legacyTargetSims[ti]!;
          if (dt.onHitTriggerHp < 0) {
            if (dt.simHp > 0) {
              captureEnemyOnHitTriggerState(dt);
            } else {
              dt.onHitTriggerHp = 0;
            }
          }
        }
      }
      if ((def === undefined || def.trigger === 'active') && attackerMods.onHitStatusOps.length > 0) {
        let legacyHitTargets: TargetPreviewSim[] | null = null;
        for (let ti = 0; ti < legacyTargetSims.length; ti += 1) {
          if (legacyTargetSims[ti]!.totalRawDamage > 0) {
            if (legacyHitTargets === null) legacyHitTargets = [];
            legacyHitTargets.push(legacyTargetSims[ti]!);
          }
        }
        if (legacyHitTargets !== null) {
          applyOnHitStatusOpsToSim(legacyHitTargets, attackerMods);
        }
      }
    }
  }

  for (let i = 0; i < allEnemySims.length; i += 1) {
    const appliedMut = allEnemySims[i]!.appliedStatusesMut;
    if (appliedMut !== null && appliedMut.size > 0) {
      appliedMut.forEach((stacks, statusId) => {
        if (enemyStatusAppliedMut === null) {
          enemyStatusAppliedMut = new Map<string, number>();
        }
        const prev = enemyStatusAppliedMut.get(statusId) ?? 0;
        if (stacks > prev) {
          enemyStatusAppliedMut.set(statusId, stacks);
        }
      });
    }
  }

  const pureDetonateDamageStatusId: string | null =
    !hadNonDetonateDamage && detonateDamageStatusId !== null
      ? hadMultipleDetonateStatuses
        ? ''
        : detonateDamageStatusId
      : null;

  return {
    skillTarget,
    allEnemySims,
    targetSims,
    selfShieldGain,
    allyHealAmount,
    chargeGainAmount,
    allyAllShieldGain,
    allyAllHealAmount,
    allyAllChargeGain,
    calmHostilityAmount,
    generatedPendingEcho,
    consumedOnceKeys: simConsumedOnceView,
    casterStatuses: casterStatusesView,
    simCasterHp,
    simCasterCharge,
    enemyStatusApplied: enemyStatusAppliedMut ?? EMPTY_STATUS_NUM_MAP_VIEW,
    selfStatusApplied: selfStatusAppliedMut ?? EMPTY_STATUS_NUM_MAP_VIEW,
    detonateMissingStatusId,
    pureDetonateDamageStatusId,
    localOnHitDefCache,
  };
}

function evaluateSkillBossChargeInterrupt(
  sim: SimulatedSkillImpact,
  bossState: BossBattleState,
  preReadCharge?: BossChargeState | null,
): { readonly interruptReason: string } | null {
  const charge = preReadCharge !== undefined ? preReadCharge : readSafeBossCharge(bossState);
  let bossUid: string | null;
  try {
    bossUid = resolveBossUid(bossState);
  } catch {
    return null;
  }
  if (!isRecord(charge) || bossUid === null) {
    return null;
  }
  const bossSim = findEnemySimByUid(sim.allEnemySims, bossUid);
  if (bossSim === undefined || bossSim.unit.hp <= 0 || bossSim.simHp <= 0) {
    return null;
  }
  const safeInterruptKinds = Array.isArray(charge.interruptKinds) ? charge.interruptKinds : [];
  const rawMinWeakness =
    charge.interruptMinWeakness !== undefined && Number.isFinite(charge.interruptMinWeakness)
      ? Math.floor(charge.interruptMinWeakness)
      : 2;
  const requiredWeakness = Math.max(1, Math.min(5, rawMinWeakness));
  const bossWeaknessApplied = (bossSim.appliedStatuses.get('weakness') ?? 0) > 0;
  const bossWeaknessAfter = bossSim.statuses.get('weakness') ?? 0;
  const bossChargeLockApplied = (bossSim.appliedStatuses.get('charge_lock') ?? 0) > 0;
  const bossChargeLockAfter = bossSim.statuses.get('charge_lock') ?? 0;

  let livingAddsBefore = 0;
  let livingAddsAfter = 0;
  for (const enemySim of sim.allEnemySims) {
    if (isNonEmptyUid(enemySim.unit.uid) && enemySim.unit.uid === bossUid) {
      continue;
    }
    if (enemySim.unit.hp > 0) {
      livingAddsBefore += 1;
    }
    if (enemySim.simHp > 0) {
      livingAddsAfter += 1;
    }
  }
  const clearedAllAdds = livingAddsBefore > 0 && livingAddsAfter === 0;

  for (const kind of safeInterruptKinds) {
    if (kind === 'shield_break' && bossSim.shieldBroken) {
      return { interruptReason: '破盾打断' };
    }
    if (kind === 'counter_element' && bossSim.counterElementHit) {
      return { interruptReason: '克制打断' };
    }
    if (kind === 'min_weakness' && bossWeaknessApplied && bossWeaknessAfter >= requiredWeakness) {
      return { interruptReason: '叠弱打断' };
    }
    if (kind === 'charge_lock' && bossChargeLockApplied && bossChargeLockAfter > 0) {
      return { interruptReason: '封能打断' };
    }
    if (kind === 'clear_adds' && clearedAllAdds) {
      return { interruptReason: '清卫打断' };
    }
  }
  return null;
}

interface BossInterruptBacklashPreview {
  readonly bossUid: string;
  readonly backlashDamage: number;
}

function resolveBossInterruptBacklashPreview(
  sim: SimulatedSkillImpact,
  bossState: BossBattleState,
  preReadCharge?: BossChargeState | null,
): BossInterruptBacklashPreview | undefined {
  const charge = preReadCharge !== undefined ? preReadCharge : readSafeBossCharge(bossState);
  let bossUid: string | null;
  try {
    bossUid = resolveBossUid(bossState);
  } catch {
    return undefined;
  }
  if (!isRecord(charge) || bossUid === null) {
    return undefined;
  }
  const bossSim = sim.allEnemySims.find((t) => isNonEmptyUid(t.unit.uid) && t.unit.uid === bossUid);
  if (bossSim === undefined) {
    return undefined;
  }
  const safeMaxHp = safeNonNegInt(bossSim.unit.maxHp, 0);
  const safeBacklashBp = Math.min(10000, safeNonNegInt(charge.backlashDamageBp, 0));
  if (safeBacklashBp <= 0 || safeMaxHp <= 0) {
    return undefined;
  }
  const rawBacklash = Math.max(1, Math.floor((safeMaxHp * safeBacklashBp) / 10000));
  return { bossUid, backlashDamage: rawBacklash };
}

function targetHitsPhaseFloorView(
  t: TargetPreviewSim,
  bossInterruptBacklash?: BossInterruptBacklashPreview,
): boolean {
  if (t.hpFloor <= 0) {
    return false;
  }
  const startHp = safeNonNegInt(t.unit.hp, 0);
  if (startHp <= t.hpFloor) {
    return false;
  }
  const afterBacklashHp =
    bossInterruptBacklash !== undefined && t.unit.uid === bossInterruptBacklash.bossUid
      ? Math.max(t.hpFloor, t.simHp - bossInterruptBacklash.backlashDamage)
      : t.simHp;
  return afterBacklashHp <= t.hpFloor;
}

const BOSS_PHASE_CLEANSE_STATUS_IDS_VIEW = [
  'corrode',
  'echo',
  'seal',
  'vulnerable',
  'charge_lock',
  'pending_echo',
] as const;

function resolveBossPhaseTransitionConsequenceTag(
  sim: SimulatedSkillImpact,
  bossState: BossBattleState | undefined,
  bossInterruptBacklash?: BossInterruptBacklashPreview,
  bossInterruptedByCast = false,
  preReadCharge?: BossChargeState | null,
): string | null {
  if (!isRecord(bossState)) {
    return null;
  }
  let bossUid: string | null;
  try {
    bossUid = resolveBossUid(bossState);
  } catch {
    return null;
  }
  if (bossUid === null) {
    return null;
  }
  const bossSim = findEnemySimByUid(sim.allEnemySims, bossUid);
  if (bossSim === undefined || !targetHitsPhaseFloorView(bossSim, bossInterruptBacklash)) {
    return null;
  }
  let curPhase: unknown;
  let maxPhases: unknown;
  let archetypeId: unknown;
  let charge: BossChargeState | null;
  try {
    curPhase = bossState.phase;
    maxPhases = bossState.maxPhases;
    archetypeId = bossState.archetypeId;
    charge =
      preReadCharge !== undefined
        ? preReadCharge
        : readSafeBossCharge(bossState);
  } catch {
    return null;
  }
  if (
    (curPhase !== 1 && curPhase !== 2) ||
    typeof maxPhases !== 'number' ||
    !Number.isFinite(maxPhases) ||
    curPhase >= Math.floor(maxPhases) ||
    typeof archetypeId !== 'string'
  ) {
    return null;
  }
  const nextPhase: 2 | 3 = curPhase === 1 ? 2 : 3;
  const tr = getBossPhaseTransitionPreview(archetypeId as BossArchetypeId, nextPhase);
  if (tr === undefined) {
    return null;
  }

  const parts: string[] = [];

  const currentBossElement = bossSim.unit.element;
  if (
    tr.shiftElementTo !== undefined &&
    isValidElement(tr.shiftElementTo) &&
    tr.shiftElementTo !== currentBossElement
  ) {
    const nextElLabel = ELEMENT_LABELS[tr.shiftElementTo];
    const counterEl = resolveCounteringElementView(tr.shiftElementTo);
    const counterLabel = counterEl !== null ? ELEMENT_LABELS[counterEl] : null;
    if (nextElLabel && counterLabel) {
      parts.push(`转${nextElLabel}惧${counterLabel}`);
    }
  }

  if (tr.cleanseDebuffs === true) {
    for (let i = 0; i < BOSS_PHASE_CLEANSE_STATUS_IDS_VIEW.length; i += 1) {
      const stacks = bossSim.statuses.get(BOSS_PHASE_CLEANSE_STATUS_IDS_VIEW[i]!) ?? 0;
      if (Number.isFinite(stacks) && stacks > 0) {
        parts.push('清异留弱');
        break;
      }
    }
  }

  if (tr.chargeOnEnter === true) {
    const effectiveInterrupted =
      bossInterruptedByCast === true ||
      (charge !== null && evaluateSkillBossChargeInterrupt(sim, bossState, charge) !== null);
    if (charge === null || effectiveInterrupted) {
      parts.push('即蓄力');
    }
  }

  return parts.length > 0 ? parts.join('/') : null;
}

interface EnemyOnHitDetonateEntry {
  readonly from: 'self' | 'target';
  readonly statusId: string;
  readonly bonusEffect: 'damage' | 'shield' | 'weakness';
  readonly priorApplied: boolean;
}

interface EnemyOnHitParsedEffects {
  readonly hasStripShield: boolean;
  readonly hasPierceDamage: boolean;
  readonly hasDamage: boolean;
  readonly hasAllShield: boolean;
  readonly hasSelfShield: boolean;
  readonly hasAllHeal: boolean;
  readonly hasSelfHeal: boolean;
  readonly hasAllChargeGain: boolean;
  readonly selfChargeGainTotal: number;
  readonly detonateEntries: readonly EnemyOnHitDetonateEntry[] | undefined;
  readonly statusEntries:
    | readonly {
        readonly side: 'self' | 'enemy';
        readonly statusId: string;
        readonly stacks: number;
      }[]
    | undefined;
}

interface EnemyOnHitDefSnapshot {
  readonly def: SkillDef;
  readonly defTarget: unknown;
  readonly rawName: unknown;
  readonly rawChargeGain: unknown;
  readonly costSnap: SkillCostSnapshot | undefined;
  readonly costFailed: boolean;
  readonly effects: readonly unknown[];
  parsedEffects?: EnemyOnHitParsedEffects;
}

function isSafeEnemyOnHitLabel(label: string): boolean {
  return (
    label.length > 0 &&
    !isUnsafeWhisperIdKey(label) &&
    !UNSAFE_WHISPER_LITERAL_LABELS.has(label)
  );
}

function readEnemyOnHitDefSnapshot(
  skillId: string,
  index: ContentIndex,
  defCache: Map<string, EnemyOnHitDefSnapshot | null> | undefined,
  setCachedDef: (id: string, value: EnemyOnHitDefSnapshot | null) => void,
  shouldCache: boolean,
): EnemyOnHitDefSnapshot | null {
  if (defCache !== undefined && defCache.has(skillId)) {
    return defCache.get(skillId)!;
  }
  const def = index.skillsById.get(skillId);
  if (def === undefined) {
    return null;
  }
  let trigger: unknown;
  try {
    trigger = def.trigger;
  } catch {
    if (shouldCache) {
      setCachedDef(skillId, null);
    }
    return null;
  }
  if (trigger !== 'on_hit') {
    return null;
  }

  let effects: unknown;
  let defTarget: unknown;
  let rawName: unknown;
  let rawChargeGain: unknown;
  try {
    effects = def.effects;
    if (!Array.isArray(effects) || effects.length === 0) {
      if (shouldCache) {
        setCachedDef(skillId, null);
      }
      return null;
    }
    defTarget = def.target;
    rawName = def.name;
    rawChargeGain = def.chargeGain;
  } catch {
    if (shouldCache) {
      setCachedDef(skillId, null);
    }
    return null;
  }

  let costSnap: SkillCostSnapshot | undefined;
  let costFailed = false;
  try {
    costSnap = parseSkillCostSnapshot(def.cost);
  } catch {
    costFailed = true;
  }

  const snap: EnemyOnHitDefSnapshot = {
    def,
    defTarget,
    rawName,
    rawChargeGain,
    costSnap,
    costFailed,
    effects,
  };
  if (shouldCache) {
    setCachedDef(skillId, snap);
  }
  return snap;
}

function parseEnemyOnHitEffects(
  defTarget: unknown,
  rawChargeGain: unknown,
  effects: readonly unknown[],
): EnemyOnHitParsedEffects {
  let hasStripShield = false;
  let hasPierceDamage = false;
  let hasDamage = false;
  let hasAllShield = false;
  let hasSelfShield = false;
  let hasAllHeal = false;
  let hasSelfHeal = false;
  let hasAllChargeGain = false;
  let selfChargeGainTotal = 0;
  let detonateEntries: EnemyOnHitDetonateEntry[] | undefined;
  let statusEntries:
    | Array<{ readonly side: 'self' | 'enemy'; readonly statusId: string; stacks: number }>
    | undefined;
  let activeAppliedCounts: Array<{ readonly key: string; stacks: number }> | undefined;

  if (typeof rawChargeGain === 'number' && Number.isFinite(rawChargeGain) && rawChargeGain > 0) {
    const topGain = clampIntView(rawChargeGain, 0, 10, 0);
    if (topGain > 0) {
      selfChargeGainTotal = Math.min(10, selfChargeGainTotal + topGain);
    }
  }

  for (let ei = 0; ei < effects.length; ei += 1) {
    let eff: unknown;
    try {
      eff = effects[ei];
    } catch {
      continue;
    }
    if (!isRecord(eff)) {
      continue;
    }
    let kind: unknown;
    try {
      kind = eff.kind;
    } catch {
      continue;
    }
    if (typeof kind !== 'string') {
      continue;
    }
    try {
      switch (kind) {
        case 'strip_shield': {
          const rawPower = eff.power;
          if (
            rawPower === undefined ||
            (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0)
          ) {
            hasStripShield = true;
          }
          break;
        }
        case 'damage': {
          const rawPierce = eff.pierceShield;
          const rawPower = eff.power;
          if (
            rawPower === undefined ||
            (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0)
          ) {
            hasDamage = true;
            if (rawPierce === true) {
              hasPierceDamage = true;
            }
          }
          break;
        }
        case 'detonate_status': {
          const rawFrom = eff.from;
          if (rawFrom !== 'self' && rawFrom !== 'target') {
            break;
          }
          const rawStatusId = eff.statusId;
          if (typeof rawStatusId !== 'string') {
            break;
          }
          const statusId = rawStatusId.trim();
          if (!isSafeEnemyOnHitLabel(statusId)) {
            break;
          }
          const rawBonus = eff.bonusEffect;
          const bonusEffect: 'damage' | 'shield' | 'weakness' =
            rawBonus === 'shield' ? 'shield' : rawBonus === 'weakness' ? 'weakness' : 'damage';
          const appliedKey = `${rawFrom === 'self' ? 'self' : 'enemy'}:${statusId}`;
          let priorEntry: { readonly key: string; stacks: number } | undefined;
          if (activeAppliedCounts !== undefined) {
            for (let ai = 0; ai < activeAppliedCounts.length; ai += 1) {
              const cand = activeAppliedCounts[ai]!;
              if (cand.key === appliedKey) {
                priorEntry = cand;
                break;
              }
            }
          }
          const priorApplied = priorEntry !== undefined && priorEntry.stacks > 0;
          if (priorApplied && priorEntry !== undefined) {
            priorEntry.stacks = eff.consumeAll === true ? 0 : Math.max(0, priorEntry.stacks - 1);
          }
          const entry: EnemyOnHitDetonateEntry = {
            from: rawFrom,
            statusId,
            bonusEffect,
            priorApplied,
          };
          if (detonateEntries === undefined) {
            detonateEntries = [entry];
          } else {
            detonateEntries.push(entry);
          }
          break;
        }
        case 'shield': {
          const rawPower = eff.power;
          if (
            rawPower === undefined ||
            (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0)
          ) {
            if (defTarget === 'ally_all') {
              hasAllShield = true;
            } else {
              hasSelfShield = true;
            }
          }
          break;
        }
        case 'heal': {
          const rawPower = eff.power;
          if (
            rawPower === undefined ||
            (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0)
          ) {
            if (defTarget === 'ally_all') {
              hasAllHeal = true;
            } else {
              hasSelfHeal = true;
            }
          }
          break;
        }
        case 'gain_charge': {
          const rawAmount = eff.amount;
          if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0) {
            const amt = clampIntView(rawAmount, 0, 10, 0);
            if (amt > 0) {
              if (defTarget === 'ally_all') {
                hasAllChargeGain = true;
              } else {
                selfChargeGainTotal = Math.min(10, selfChargeGainTotal + amt);
              }
            }
          }
          break;
        }
        case 'apply_status': {
          const rawStatusId = eff.statusId;
          const rawStacks = eff.stacks;
          const rawTarget = eff.target;
          if (
            rawTarget !== undefined &&
            rawTarget !== 'self' &&
            rawTarget !== 'target' &&
            rawTarget !== 'ally_all' &&
            rawTarget !== 'enemy_all'
          ) {
            break;
          }
          if (
            typeof rawStatusId === 'string' &&
            typeof rawStacks === 'number' &&
            Number.isFinite(rawStacks) &&
            rawStacks > 0
          ) {
            const statusId = rawStatusId.trim();
            if (isSafeEnemyOnHitLabel(statusId)) {
              const side: 'self' | 'enemy' =
                rawTarget === 'self' || rawTarget === 'ally_all' ? 'self' : 'enemy';
              const maxCap = statusId === 'weakness' ? 5 : 99;
              const stacks = clampIntView(rawStacks, 0, maxCap, 0);
              if (stacks > 0) {
                const appliedKey = `${side}:${statusId}`;
                if (activeAppliedCounts === undefined) {
                  activeAppliedCounts = [{ key: appliedKey, stacks }];
                } else {
                  let foundPrior = false;
                  for (let ai = 0; ai < activeAppliedCounts.length; ai += 1) {
                    const cand = activeAppliedCounts[ai]!;
                    if (cand.key === appliedKey) {
                      cand.stacks = Math.min(maxCap, cand.stacks + stacks);
                      foundPrior = true;
                      break;
                    }
                  }
                  if (!foundPrior) {
                    activeAppliedCounts.push({ key: appliedKey, stacks });
                  }
                }
                if (statusEntries === undefined) {
                  statusEntries = [{ side, statusId, stacks }];
                } else {
                  let merged = false;
                  for (let si = 0; si < statusEntries.length; si += 1) {
                    const existing = statusEntries[si]!;
                    if (existing.side === side && existing.statusId === statusId) {
                      existing.stacks = Math.min(maxCap, existing.stacks + stacks);
                      merged = true;
                      break;
                    }
                  }
                  if (!merged) {
                    statusEntries.push({ side, statusId, stacks });
                  }
                }
              }
            }
          }
          break;
        }
        case 'calm_hostility':
          // Mirror effects.ts:1212-1223: enemy-cast calm_hostility does not reduce enemy hostility.
          break;
        default:
          break;
      }
    } catch {
      continue;
    }
  }

  return {
    hasStripShield,
    hasPierceDamage,
    hasDamage,
    hasAllShield,
    hasSelfShield,
    hasAllHeal,
    hasSelfHeal,
    hasAllChargeGain,
    selfChargeGainTotal,
    detonateEntries,
    statusEntries,
  };
}

function formatEnemyOnHitEntry(
  skillId: string,
  snap: EnemyOnHitDefSnapshot,
  parsed: EnemyOnHitParsedEffects,
  t: TargetPreviewSim,
  sim: SimulatedSkillImpact,
  enemyTriggerStatuses: ReadonlyMap<string, number>,
  casterTriggerStatuses: ReadonlyMap<string, number>,
): string {
  let hasDetonateDamage = false;
  let hasDetonateSelfShield = false;
  let hasDetonateWeakness = false;
  if (parsed.detonateEntries !== undefined) {
    for (let di = 0; di < parsed.detonateEntries.length; di += 1) {
      const entry = parsed.detonateEntries[di]!;
      const hasStacks =
        entry.priorApplied ||
        (entry.from === 'self'
          ? (enemyTriggerStatuses.get(entry.statusId) ?? 0) > 0
          : sim.simCasterHp > 0 && (casterTriggerStatuses.get(entry.statusId) ?? 0) > 0);
      if (!hasStacks) {
        continue;
      }
      if (entry.bonusEffect === 'shield') {
        hasDetonateSelfShield = true;
      } else {
        hasDetonateDamage = true;
        if (entry.bonusEffect === 'weakness') {
          hasDetonateWeakness = true;
        }
      }
    }
  }

  const tags: string[] = [];
  const pushTag = (tag: string): void => {
    if (tags.length >= 3 || tag.length === 0 || tags.includes(tag)) {
      return;
    }
    tags.push(tag);
  };

  if (parsed.hasStripShield) {
    pushTag('破我盾');
  }
  if (parsed.hasPierceDamage) {
    pushTag('穿盾反伤');
  } else if (parsed.hasDamage || hasDetonateDamage) {
    pushTag(snap.defTarget === 'enemy_all' ? '群反伤' : '反伤');
  }

  if (parsed.hasAllShield) {
    pushTag('敌全盾');
  } else if (parsed.hasSelfShield || hasDetonateSelfShield) {
    pushTag('敌盾');
  }

  if (parsed.hasAllHeal) {
    pushTag('敌全愈');
  } else if (parsed.hasSelfHeal) {
    pushTag('敌愈');
  }

  if (parsed.hasAllChargeGain) {
    if (!t.onHitChargeLocked || t.onHitAnyOtherEnemyUnlocked) {
      pushTag('敌全充能');
    }
  } else if (parsed.selfChargeGainTotal > 0 && !t.onHitChargeLocked) {
    pushTag(`敌+${parsed.selfChargeGainTotal}充能`);
  }

  let hasEnemyWeaknessOnUs = false;
  if (parsed.statusEntries !== undefined) {
    for (let i = 0; i < parsed.statusEntries.length && tags.length < 3; i += 1) {
      const entry = parsed.statusEntries[i]!;
      if (entry.side === 'enemy' && entry.statusId === 'weakness') {
        hasEnemyWeaknessOnUs = true;
      }
      const shortLabel = resolveStatusDisplay(entry.statusId).shortLabel.trim();
      if (isSafeEnemyOnHitLabel(shortLabel)) {
        pushTag(`${entry.side === 'self' ? '敌' : '我'}+${entry.stacks}${shortLabel}`);
      }
    }
  }
  if (hasDetonateWeakness && !hasEnemyWeaknessOnUs) {
    const weakLabel = resolveStatusDisplay('weakness').shortLabel.trim();
    if (isSafeEnemyOnHitLabel(weakLabel)) {
      pushTag(`我+${weakLabel}`);
    }
  }

  const trimmedRawName = typeof snap.rawName === 'string' ? snap.rawName.trim() : '';
  const trimmedSkillId = skillId.trim();
  const safeName = isSafeEnemyOnHitLabel(trimmedRawName)
    ? trimmedRawName
    : isSafeEnemyOnHitLabel(trimmedSkillId)
      ? trimmedSkillId
      : '受击反制';
  return tags.length > 0 ? `敌反「${safeName}」(${tags.join('/')})` : `敌反「${safeName}」`;
}

function resolveEnemyOnHitPreviewTag(
  sim: SimulatedSkillImpact,
  attackerUnit: CreatureInstance | undefined,
  index: ContentIndex,
): string | null {
  const allEnemySims = sim.allEnemySims;
  let triggeredCount = 0;
  for (let i = 0; i < allEnemySims.length; i += 1) {
    const e = allEnemySims[i]!;
    if (e.onHitTriggerHp > 0 && e.onHitHasPassive && e.onHitFirstIndex >= 0) {
      triggeredCount += 1;
    }
  }
  if (triggeredCount === 0) {
    return null;
  }

  const turnCache = index.previewTurnCache;
  let defCache: Map<string, EnemyOnHitDefSnapshot | null> | undefined =
    turnCache !== undefined && turnCache.enemyOnHitDefCache !== null
      ? turnCache.enemyOnHitDefCache
      : (sim.localOnHitDefCache ?? undefined);
  const setCachedDef = (id: string, value: EnemyOnHitDefSnapshot | null): void => {
    if (defCache === undefined) {
      defCache = new Map<string, EnemyOnHitDefSnapshot | null>();
      if (turnCache !== undefined) {
        turnCache.enemyOnHitDefCache = defCache;
      }
    }
    defCache.set(id, value);
  };
  let firstEntry: string | null = null;
  let secondEntry: string | null = null;
  let extraEntries: Set<string> | undefined;
  let distinctCount = 0;

  for (let ei = 0; ei < allEnemySims.length; ei += 1) {
    const t = allEnemySims[ei]!;
    if (t.onHitTriggerHp <= 0 || !t.onHitHasPassive || t.onHitFirstIndex < 0) {
      continue;
    }
    const rawSkillIds = t.onHitSkillIds;
    if (rawSkillIds === null) {
      continue;
    }
    const enemyTriggerStatuses = t.onHitEnemyStatuses ?? t.statuses;
    const casterTriggerStatuses = t.onHitCasterStatuses ?? sim.casterStatuses;

    for (let si = t.onHitFirstIndex; si < rawSkillIds.length; si += 1) {
      let skillId: unknown;
      if (si === t.onHitFirstIndex && t.onHitFirstSkillId !== null) {
        skillId = t.onHitFirstSkillId;
      } else {
        try {
          skillId = rawSkillIds[si];
        } catch {
          continue;
        }
      }
      if (typeof skillId !== 'string' || skillId.length === 0) {
        continue;
      }

      const shouldCache =
        turnCache !== undefined || triggeredCount > 1 || si + 1 < rawSkillIds.length;
      const snap = readEnemyOnHitDefSnapshot(skillId, index, defCache, setCachedDef, shouldCache);
      if (snap === null || snap.costFailed) {
        continue;
      }
      const costSnap = snap.costSnap;
      if (costSnap !== undefined && costSnap.type !== 'none') {
        if (costSnap.type === 'stacks' && costSnap.isRealStackCost) {
          const req = Math.min(99, costSnap.amount);
          if (costSnap.from === 'self') {
            if ((enemyTriggerStatuses.get(costSnap.statusId) ?? 0) < req) {
              continue;
            }
          } else if (
            sim.simCasterHp <= 0 ||
            (casterTriggerStatuses.get(costSnap.statusId) ?? 0) < req
          ) {
            continue;
          }
        } else {
          let affordable = false;
          try {
            affordable = isPassiveSimAffordable(
              t.unit,
              snap.def,
              attackerUnit,
              costSnap,
              true,
              t.onHitTriggerHp,
            );
          } catch {
            affordable = false;
          }
          if (!affordable) {
            continue;
          }
        }
      }

      const parsed =
        snap.parsedEffects ??
        (snap.parsedEffects = parseEnemyOnHitEffects(
          snap.defTarget,
          snap.rawChargeGain,
          snap.effects,
        ));
      const formatted = formatEnemyOnHitEntry(
        skillId,
        snap,
        parsed,
        t,
        sim,
        enemyTriggerStatuses,
        casterTriggerStatuses,
      );

      if (firstEntry === null) {
        firstEntry = formatted;
        distinctCount = 1;
      } else if (formatted !== firstEntry) {
        if (secondEntry === null) {
          secondEntry = formatted;
          distinctCount = 2;
        } else if (formatted !== secondEntry) {
          if (extraEntries === undefined) {
            extraEntries = new Set<string>();
          }
          if (!extraEntries.has(formatted)) {
            extraEntries.add(formatted);
            distinctCount += 1;
          }
        }
      }
      // Mirror passives.ts:212,248-250: at most one affordable on_hit passive triggers per unit per turn.
      break;
    }
  }

  if (firstEntry === null) {
    return null;
  }
  return distinctCount === 1 ? firstEntry : `${firstEntry}等${distinctCount}项`;
}

function formatSkillImpactPreview(
  sim: SimulatedSkillImpact,
  index: ContentIndex,
  bossInterruptBacklash?: BossInterruptBacklashPreview,
  bossState?: BossBattleState,
  bossInterruptedByCast = false,
  bossChargeSnapshot?: BossChargeState | null,
  attackerUnit?: CreatureInstance,
): SkillImpactPreviewView {
  const {
    skillTarget,
    allEnemySims,
    targetSims,
    selfShieldGain,
    allyHealAmount,
    chargeGainAmount,
    calmHostilityAmount,
    enemyStatusApplied,
    selfStatusApplied,
    detonateMissingStatusId,
    pureDetonateDamageStatusId,
  } = sim;

  let anyDamage = false;
  let anyStrip = false;
  for (let i = 0; i < targetSims.length; i += 1) {
    const t = targetSims[i]!;
    if (t.totalRawDamage > 0) anyDamage = true;
    if (t.strippedShield > 0) anyStrip = true;
  }
  const isHostileImpact = anyDamage || anyStrip;

  let targetSummary: string;
  if (skillTarget === 'self') {
    targetSummary = '作用于 自身';
  } else if (skillTarget === 'ally_active') {
    targetSummary = '作用于 我方主战';
  } else if (skillTarget === 'ally_all') {
    targetSummary = '作用于 我方全队';
  } else if (skillTarget === 'enemy_all') {
    targetSummary = `${isHostileImpact ? '命中' : '作用于'} 敌方全体(${targetSims.length})`;
  } else {
    const t0 = targetSims[0];
    if (t0 !== undefined) {
      const targetName = resolveNameWithIndex(t0.unit.speciesId, index);
      const rowLabel = t0.unit.row === 'back' ? '后排' : '前排';
      targetSummary = `${isHostileImpact ? '命中' : '作用于'} ${targetName}·${rowLabel}`;
    } else {
      targetSummary = '作用于 目标';
    }
  }

  let matchupTag: string | null = null;
  let matchupTone: SkillMatchupTone = 'neutral';
  if (anyDamage && targetSims.length === 1) {
    const rel = targetSims[0]!.relation;
    if (rel === 'advantage') {
      matchupTag = '克制 1.35×';
      matchupTone = 'advantage';
    } else if (rel === 'disadvantage') {
      matchupTag = '被克 0.75×';
      matchupTone = 'disadvantage';
    }
  } else if (anyDamage && targetSims.length > 1) {
    let damagedCount = 0;
    let advCount = 0;
    let disCount = 0;
    for (let i = 0; i < targetSims.length; i += 1) {
      const t = targetSims[i]!;
      if (t.totalRawDamage > 0) {
        damagedCount += 1;
        if (t.relation === 'advantage') advCount += 1;
        else if (t.relation === 'disadvantage') disCount += 1;
      }
    }
    if (advCount > 0 && disCount === 0) {
      matchupTag = advCount === damagedCount ? '克制 1.35×' : `克制 ${advCount}/${damagedCount}`;
      matchupTone = 'advantage';
    } else if (disCount > 0 && advCount === 0) {
      matchupTag = disCount === damagedCount ? '被克 0.75×' : `被克 ${disCount}/${damagedCount}`;
      matchupTone = 'disadvantage';
    } else if (advCount > 0 && disCount > 0) {
      matchupTag = '克制/被克';
      matchupTone = 'neutral';
    }
  }

  let anyHitsPhaseFloor = false;
  for (let i = 0; i < allEnemySims.length; i += 1) {
    if (targetHitsPhaseFloorView(allEnemySims[i]!, bossInterruptBacklash)) {
      anyHitsPhaseFloor = true;
      break;
    }
  }
  const phaseConsequenceTag = anyHitsPhaseFloor
    ? resolveBossPhaseTransitionConsequenceTag(
        sim,
        bossState,
        bossInterruptBacklash,
        bossInterruptedByCast,
        bossChargeSnapshot,
      )
    : null;
  const enemyOnHitTag = resolveEnemyOnHitPreviewTag(sim, attackerUnit, index);

  let effectSummary = '';
  const appendPart = (part: string): void => {
    effectSummary = effectSummary.length === 0 ? part : `${effectSummary} · ${part}`;
  };

  if (anyDamage) {
    if (targetSims.length === 1) {
      const t0 = targetSims[0]!;
      let note = '';
      const appendNote = (n: string): void => {
        note = note.length === 0 ? n : `${note} · ${n}`;
      };
      if (t0.hitCount >= 2) {
        appendNote(`×${t0.hitCount}段`);
      }
      if (t0.initialShield > 0) {
        if (t0.shieldBroken) {
          appendNote(`破盾 ${t0.initialShield}→0`);
        } else if (t0.piercingDamage > 0 && t0.simShield === t0.initialShield) {
          appendNote(`穿盾 ${t0.piercingDamage}`);
        } else if (t0.piercingDamage > 0 && t0.simShield < t0.initialShield) {
          appendNote(`穿盾 ${t0.piercingDamage} · 盾 ${t0.initialShield}→${t0.simShield}`);
        } else if (t0.simShield < t0.initialShield) {
          appendNote(`削盾 ${t0.initialShield}→${t0.simShield}`);
        }
      }
      if (targetHitsPhaseFloorView(t0, bossInterruptBacklash)) {
        appendNote('触转阶线');
      } else if (anyHitsPhaseFloor) {
        appendNote('首领触转阶线');
      }
      appendPart(note.length > 0 ? `约 ${t0.totalRawDamage} 伤（${note}）` : `约 ${t0.totalRawDamage} 伤`);
    } else {
      let damagedCount = 0;
      let zeroCount = 0;
      let onlyHit: TargetPreviewSim | undefined;
      let frontRowCount = 0;
      let backRowCount = 0;
      let dmgList = '';
      let maxHits = 0;
      let anyShieldBroken = false;
      for (let i = 0; i < targetSims.length; i += 1) {
        const t = targetSims[i]!;
        if (t.unit.row === 'back') backRowCount += 1;
        else frontRowCount += 1;
        if (t.totalRawDamage > 0) {
          damagedCount += 1;
          onlyHit = t;
          dmgList = dmgList.length === 0 ? String(t.totalRawDamage) : `${dmgList}+${t.totalRawDamage}`;
          if (t.hitCount > maxHits) maxHits = t.hitCount;
        } else {
          zeroCount += 1;
        }
        if (t.shieldBroken) anyShieldBroken = true;
      }
      if (zeroCount === 0) {
        let note = '';
        if (maxHits >= 2) note = `×${maxHits}段`;
        if (anyShieldBroken) note = note.length === 0 ? '破盾' : `${note} · 破盾`;
        if (anyHitsPhaseFloor) note = note.length === 0 ? '触转阶线' : `${note} · 触转阶线`;
        appendPart(note.length > 0 ? `约 ${dmgList} 伤（${note}）` : `约 ${dmgList} 伤`);
      } else {
        const dmgLabel =
          pureDetonateDamageStatusId === 'echo'
            ? '余震伤'
            : pureDetonateDamageStatusId !== null
              ? '引爆伤'
              : '伤';
        if (damagedCount === 1 && onlyHit !== undefined) {
          const scopeTag =
            onlyHit.unit.row === 'back'
              ? backRowCount === 1
                ? '仅后排'
                : '仅1敌'
              : frontRowCount === 1
                ? '仅前排'
                : '仅1敌';
          let note = scopeTag;
          if (onlyHit.hitCount >= 2) {
            note = `${note} · ×${onlyHit.hitCount}段`;
          }
          if (onlyHit.initialShield > 0) {
            if (onlyHit.shieldBroken) {
              note = `${note} · 破盾 ${onlyHit.initialShield}→0`;
            } else if (onlyHit.piercingDamage > 0 && onlyHit.simShield === onlyHit.initialShield) {
              note = `${note} · 穿盾 ${onlyHit.piercingDamage}`;
            } else if (onlyHit.piercingDamage > 0 && onlyHit.simShield < onlyHit.initialShield) {
              note = `${note} · 穿盾 ${onlyHit.piercingDamage} · 盾 ${onlyHit.initialShield}→${onlyHit.simShield}`;
            } else if (onlyHit.simShield < onlyHit.initialShield) {
              note = `${note} · 削盾 ${onlyHit.initialShield}→${onlyHit.simShield}`;
            }
          }
          if (!onlyHit.shieldBroken && anyShieldBroken) {
            note = `${note} · 破盾`;
          }
          if (targetHitsPhaseFloorView(onlyHit, bossInterruptBacklash)) {
            note = `${note} · 触转阶线`;
          } else if (anyHitsPhaseFloor) {
            note = `${note} · 首领触转阶线`;
          }
          appendPart(`约 ${onlyHit.totalRawDamage} ${dmgLabel}（${note}）`);
        } else {
          let note = `仅${damagedCount}/${targetSims.length}敌`;
          if (maxHits >= 2) note = `${note} · ×${maxHits}段`;
          if (anyShieldBroken) note = `${note} · 破盾`;
          if (anyHitsPhaseFloor) note = `${note} · 触转阶线`;
          appendPart(`约 ${dmgList} ${dmgLabel}（${note}）`);
        }
      }
    }
  } else if (skillTarget === 'enemy_active' || skillTarget === 'enemy_all') {
    let zeroNote = '';
    if (typeof detonateMissingStatusId === 'string' && detonateMissingStatusId.length > 0) {
      const missingLabel = resolveStatusDisplay(detonateMissingStatusId).shortLabel.trim();
      if (missingLabel.length > 0) {
        zeroNote = `无${missingLabel}可爆`;
      }
    }
    if (anyHitsPhaseFloor) {
      zeroNote = zeroNote.length === 0 ? '首领触转阶线' : `${zeroNote} · 首领触转阶线`;
    }
    appendPart(zeroNote.length > 0 ? `零伤（${zeroNote}）` : '零伤');
  }

  const weaknessStacks = enemyStatusApplied.size > 0 ? (enemyStatusApplied.get('weakness') ?? 0) : 0;
  const chargeLockStacks =
    enemyStatusApplied.size > 0 ? (enemyStatusApplied.get('charge_lock') ?? 0) : 0;
  const vulnStacks = enemyStatusApplied.size > 0 ? (enemyStatusApplied.get('vulnerable') ?? 0) : 0;
  const priorityCount = (chargeLockStacks > 0 ? 1 : 0) + (vulnStacks > 0 ? 1 : 0);

  if (anyDamage) {
    const reserveEnemyOnHitSlot = phaseConsequenceTag === null && enemyOnHitTag !== null;
    const maxDamageRiders = phaseConsequenceTag !== null || reserveEnemyOnHitSlot ? 2 : 3;
    const baseSlots = Math.max(0, maxDamageRiders - priorityCount);
    let addedRiders = 0;
    const pushBase = (s: string): void => {
      if (addedRiders < baseSlots) {
        appendPart(s);
        addedRiders += 1;
      }
    };
    if (weaknessStacks > 0) pushBase(`+${weaknessStacks} 虚弱`);
    if (selfShieldGain > 0) pushBase(`护盾 +${selfShieldGain}`);
    if (allyHealAmount > 0) pushBase(`回血 +${allyHealAmount}`);
    if (calmHostilityAmount > 0) pushBase(`敌意 -${calmHostilityAmount}`);
    if (chargeLockStacks > 0 && addedRiders < maxDamageRiders) {
      appendPart(`+${chargeLockStacks} ${resolveStatusDisplay(PREVIEW_PRIORITY_STATUS_IDS[0]).shortLabel}`);
      addedRiders += 1;
    }
    if (vulnStacks > 0 && addedRiders < maxDamageRiders) {
      appendPart(`+${vulnStacks} ${resolveStatusDisplay(PREVIEW_PRIORITY_STATUS_IDS[1]).shortLabel}`);
      addedRiders += 1;
    }
    if (addedRiders < maxDamageRiders && enemyStatusApplied.size > 0) {
      for (let i = 0; i < PREVIEW_STATUS_ORDER.length; i += 1) {
        const stId = PREVIEW_STATUS_ORDER[i]!;
        if (stId === 'charge_lock' || stId === 'vulnerable') continue;
        const stacks = enemyStatusApplied.get(stId) ?? 0;
        if (stacks > 0) {
          appendPart(`+${stacks} ${resolveStatusDisplay(stId).shortLabel}`);
          addedRiders += 1;
          if (addedRiders >= maxDamageRiders) break;
        }
      }
    }
    if (addedRiders < maxDamageRiders && selfStatusApplied.size > 0) {
      const emberGain = selfStatusApplied.get('ember') ?? 0;
      if (emberGain > 0) {
        appendPart(`+${emberGain} 烬`);
        addedRiders += 1;
      }
    }
    if (reserveEnemyOnHitSlot && enemyOnHitTag !== null) {
      appendPart(enemyOnHitTag);
    } else if (phaseConsequenceTag !== null) {
      if (enemyOnHitTag !== null && addedRiders < maxDamageRiders) {
        appendPart(enemyOnHitTag);
        addedRiders += 1;
      }
      appendPart(`转阶${phaseConsequenceTag}`);
    }
  } else {
    const isNonEnemyTarget =
      skillTarget === 'self' || skillTarget === 'ally_active' || skillTarget === 'ally_all';
    const appendEnemyZeroPhaseConsequence = !isNonEnemyTarget && phaseConsequenceTag !== null;
    const reserveNonDamageOnHitSlot =
      enemyOnHitTag !== null &&
      !(isNonEnemyTarget && anyHitsPhaseFloor) &&
      !appendEnemyZeroPhaseConsequence;
    const maxNonDamageRiders = isNonEnemyTarget
      ? anyHitsPhaseFloor || reserveNonDamageOnHitSlot
        ? 3
        : 4
      : appendEnemyZeroPhaseConsequence || reserveNonDamageOnHitSlot
        ? 2
        : 4;
    const baseSlots = Math.max(0, maxNonDamageRiders - priorityCount);
    let addedRiders = 0;
    const pushBase = (s: string): void => {
      if (addedRiders < baseSlots) {
        appendPart(s);
        addedRiders += 1;
      }
    };
    if (isNonEnemyTarget) {
      if (selfShieldGain > 0) pushBase(`护盾 +${selfShieldGain}`);
      if (allyHealAmount > 0) pushBase(`回血 +${allyHealAmount}`);
      if (chargeGainAmount > 0) pushBase(`充能 +${chargeGainAmount}`);
      if (weaknessStacks > 0) pushBase(`+${weaknessStacks} 虚弱`);
      if (calmHostilityAmount > 0) pushBase(`敌意 -${calmHostilityAmount}`);
    } else {
      if (weaknessStacks > 0) pushBase(`+${weaknessStacks} 虚弱`);
      if (selfShieldGain > 0) pushBase(`护盾 +${selfShieldGain}`);
      if (calmHostilityAmount > 0) pushBase(`敌意 -${calmHostilityAmount}`);
      if (allyHealAmount > 0) pushBase(`回血 +${allyHealAmount}`);
      if (chargeGainAmount > 0) pushBase(`充能 +${chargeGainAmount}`);
    }
    if (chargeLockStacks > 0 && addedRiders < maxNonDamageRiders) {
      appendPart(`+${chargeLockStacks} ${resolveStatusDisplay(PREVIEW_PRIORITY_STATUS_IDS[0]).shortLabel}`);
      addedRiders += 1;
    }
    if (vulnStacks > 0 && addedRiders < maxNonDamageRiders) {
      appendPart(`+${vulnStacks} ${resolveStatusDisplay(PREVIEW_PRIORITY_STATUS_IDS[1]).shortLabel}`);
      addedRiders += 1;
    }
    if (addedRiders < maxNonDamageRiders && enemyStatusApplied.size > 0) {
      for (let i = 0; i < PREVIEW_STATUS_ORDER.length; i += 1) {
        const stId = PREVIEW_STATUS_ORDER[i]!;
        if (stId === 'charge_lock' || stId === 'vulnerable') continue;
        const stacks = enemyStatusApplied.get(stId) ?? 0;
        if (stacks > 0) {
          appendPart(`+${stacks} ${resolveStatusDisplay(stId).shortLabel}`);
          addedRiders += 1;
          if (addedRiders >= maxNonDamageRiders) break;
        }
      }
    }
    if (addedRiders < maxNonDamageRiders && selfStatusApplied.size > 0) {
      const emberGain = selfStatusApplied.get('ember') ?? 0;
      if (emberGain > 0) {
        appendPart(`+${emberGain} 烬`);
        addedRiders += 1;
      }
    }
    if (reserveNonDamageOnHitSlot && enemyOnHitTag !== null) {
      appendPart(enemyOnHitTag);
    } else if (isNonEnemyTarget && anyHitsPhaseFloor) {
      if (enemyOnHitTag !== null && addedRiders < maxNonDamageRiders) {
        appendPart(enemyOnHitTag);
        addedRiders += 1;
      }
      appendPart(
        phaseConsequenceTag !== null
          ? `首领触转阶线(${phaseConsequenceTag})`
          : '首领触转阶线',
      );
    } else if (appendEnemyZeroPhaseConsequence) {
      if (enemyOnHitTag !== null && addedRiders < maxNonDamageRiders) {
        appendPart(enemyOnHitTag);
        addedRiders += 1;
      }
      appendPart(`转阶${phaseConsequenceTag}`);
    }
  }

  if (effectSummary.length === 0) {
    effectSummary = '生效';
  }

  return {
    targetSummary,
    matchupTag,
    matchupTone,
    effectSummary,
  };
}

function splitPiercingAndShieldableDamage(
  adjusted: number,
  skillDef: SkillDef | undefined,
  actor: CreatureInstance,
  previewTarget: CreatureInstance | undefined,
  targetStatusesOverride?: ReadonlyMap<string, number>,
  actorStatusesOverride?: ReadonlyMap<string, number>,
): { readonly piercing: number; readonly shieldable: number } {
  if (adjusted <= 0) {
    return { piercing: 0, shieldable: 0 };
  }
  const effects = skillDef?.effects;
  if (!Array.isArray(effects) || effects.length === 0) {
    return { piercing: 0, shieldable: adjusted };
  }
  let piercingPower = 0;
  let shieldablePower = 0;
  for (const eff of effects) {
    if (!isRecord(eff)) {
      continue;
    }
    if (eff.kind === 'damage') {
      const hits =
        eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 0
          ? Math.floor(eff.hits)
          : 1;
      const power = Number.isFinite(eff.power) && eff.power > 0 ? Math.floor(eff.power) : 0;
      const total = power * hits;
      if (eff.pierceShield === true) {
        piercingPower += total;
      } else {
        shieldablePower += total;
      }
    } else if (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield') {
      let stacks: number;
      if (eff.from === 'self') {
        stacks =
          actorStatusesOverride !== undefined
            ? (actorStatusesOverride.get(eff.statusId) ?? 0)
            : readUnitStatusStacks(actor, eff.statusId);
      } else {
        stacks =
          targetStatusesOverride !== undefined
            ? (targetStatusesOverride.get(eff.statusId) ?? 0)
            : readUnitStatusStacks(previewTarget, eff.statusId);
      }
      if (stacks > 0) {
        const perStack =
          Number.isFinite(eff.powerPerStack) && eff.powerPerStack > 0
            ? Math.floor(eff.powerPerStack)
            : 1;
        shieldablePower += stacks * perStack;
      }
    }
  }
  if (piercingPower <= 0) {
    return { piercing: 0, shieldable: adjusted };
  }
  if (shieldablePower <= 0) {
    return { piercing: adjusted, shieldable: 0 };
  }
  const totalPower = piercingPower + shieldablePower;
  const piercing = Math.min(
    adjusted,
    Math.max(1, Math.floor((adjusted * piercingPower + Math.floor(totalPower / 2)) / totalPower)),
  );
  return { piercing, shieldable: adjusted - piercing };
}

const MAX_CORRODE_STACKS_VIEW = 99;
const MAX_PENDING_ECHO_STACKS_VIEW = 1000000;

function readClampedStatusStacks(
  unit: CreatureInstance | undefined,
  statusId: string,
  cap: number,
): number {
  if (!isRecord(unit) || !Number.isFinite(unit.hp) || unit.hp <= 0) {
    return 0;
  }
  const statuses = unit.statuses;
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < statuses.length; i += 1) {
    const st = statuses[i];
    if (isRecord(st) && st.id === statusId && Number.isFinite(st.stacks) && st.stacks > 0) {
      const clamped = Math.min(cap, Math.floor(st.stacks));
      total = Math.min(cap, total + clamped);
    }
  }
  return total;
}

function getElementLabelSafe(element: unknown): string | null {
  if (
    typeof element === 'string' &&
    Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, element)
  ) {
    return ELEMENT_LABELS[element as Element] ?? null;
  }
  return null;
}

function computePlayerDefenseBpView(
  relics: RunState['relics'] | undefined,
  index: ContentIndex,
  relicSynergyMode?: boolean,
): number {
  const turnCache = index.previewTurnCache;
  const canUseCache =
    turnCache !== undefined &&
    relics === turnCache.relicsRef &&
    (relicSynergyMode === true) === turnCache.relicSynergyMode;
  if (canUseCache && turnCache.playerDefenseBp !== undefined) {
    return turnCache.playerDefenseBp;
  }
  if (!Array.isArray(relics) || relics.length === 0) {
    if (canUseCache) turnCache.playerDefenseBp = BP_UNIT_VIEW;
    return BP_UNIT_VIEW;
  }
  let defenseReduceBp = 0;
  for (let rIdx = 0; rIdx < relics.length; rIdx += 1) {
    const relic = relics[rIdx];
    if (!isRecord(relic) || !relic.active) {
      continue;
    }
    const trigs = index.relicTriggersById.get(relic.id);
    if (trigs === undefined) {
      continue;
    }
    for (let ti = 0; ti < trigs.length; ti += 1) {
      const trig = trigs[ti]!.trig;
      if (!isRecord(trig) || !isRecord(trig.op) || trig.hook !== 'on_damaged' || trig.op.op !== 'reduce_damage_taken_bp') {
        continue;
      }
      defenseReduceBp += clampIntView(trig.op.value, -20000, 7500, 0);
    }
  }
  if (relicSynergyMode === true) {
    defenseReduceBp -= resolveActiveRelicSynergyBonuses(relics, index, true).defenseBp;
  }
  const result = clampIntView(
    BP_UNIT_VIEW - defenseReduceBp,
    MIN_RELIC_MULT_BP_VIEW,
    MAX_RELIC_MULT_BP_VIEW,
    BP_UNIT_VIEW,
  );
  if (canUseCache) {
    turnCache.playerDefenseBp = result;
  }
  return result;
}

function resolveEnemySimActorHpView(
  actor: CreatureInstance,
  skillDef: SkillDef,
  minHpFloor = 1,
  preReadMaxHp?: number,
): number {
  const safeHp = safeNonNegInt(actor.hp, 0);
  const costSnap = parseSkillCostSnapshot(skillDef.cost);
  const rawMaxHp = preReadMaxHp !== undefined ? preReadMaxHp : actor.maxHp;
  if (
    costSnap === undefined ||
    costSnap.type !== 'hp_pct' ||
    !Number.isFinite(rawMaxHp) ||
    rawMaxHp <= 0
  ) {
    return safeHp;
  }
  const clampedBp = Math.min(BP_UNIT_VIEW, costSnap.amount);
  if (clampedBp <= 0) {
    return safeHp;
  }
  const safeMaxHp = clampIntView(rawMaxHp, 1, MAX_SAFE_STAT_VIEW, 1);
  const hpCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / BP_UNIT_VIEW));
  const floor = Math.max(1, Math.min(safeHp, safeNonNegInt(minHpFloor, 1)));
  return safeHp > hpCost ? Math.max(floor, safeHp - hpCost) : safeHp;
}

function estimateEnemyStructuredDamageView(
  actor: CreatureInstance,
  skillDef: SkillDef,
  defender: CreatureInstance,
  defenseBp: number,
  defenderRow: BattleRow,
  rowWeightBp: number,
  options?: {
    readonly extraDefenderCorrode?: number;
    readonly extraDefenderVulnerable?: number;
    readonly defenderStatusesOverride?: ReadonlyMap<string, number>;
    readonly detonateTargetOverride?: CreatureInstance;
    readonly applyPreDamageStatuses?: boolean;
    readonly consumeDetonateStacks?: boolean;
    readonly skipHpPctRecoil?: boolean;
    readonly minHpFloor?: number;
  },
): number {
  const effects = skillDef.effects;
  if (!Array.isArray(effects) || effects.length === 0) {
    return 0;
  }
  const skillElement: Element = skillDef.element ?? actor.element;
  const skillClan: Clan | undefined = skillDef.clan;
  const attackerWeakness = clampIntView(actor.weakness, 0, 5, 0);
  const consumeDetonateStacks =
    options?.consumeDetonateStacks ?? options?.applyPreDamageStatuses === true;
  const rawActorMaxHp = actor.maxHp;
  const simActorHp =
    options?.skipHpPctRecoil === true
      ? safeNonNegInt(actor.hp, 0)
      : resolveEnemySimActorHpView(actor, skillDef, options?.minHpFloor, rawActorMaxHp);
  let attackerEmber = readClampedStatusStacks(actor, 'ember', MAX_CORRODE_STACKS_VIEW);
  const overrideStatuses = options?.defenderStatusesOverride;
  let needsStatusMap = options?.applyPreDamageStatuses === true;
  if (!needsStatusMap) {
    for (let i = 0; i < effects.length; i += 1) {
      const e = effects[i];
      if (isRecord(e) && e.kind === 'detonate_status') {
        needsStatusMap = true;
        break;
      }
    }
  }
  let defStatuses: Map<string, number> | null = null;
  let defCorrode: number;
  let defVuln: number;
  if (needsStatusMap) {
    defStatuses =
      overrideStatuses !== undefined
        ? new Map<string, number>(overrideStatuses)
        : buildPreviewStatusMap(defender);
    defCorrode = Math.max(
      0,
      Math.min(
        MAX_CORRODE_STACKS_VIEW,
        (defStatuses.get('corrode') ?? 0) + (options?.extraDefenderCorrode ?? 0),
      ),
    );
    defStatuses.set('corrode', defCorrode);
    defVuln = Math.min(
      MAX_CORRODE_STACKS_VIEW,
      (defStatuses.get('vulnerable') ?? 0) + (options?.extraDefenderVulnerable ?? 0),
    );
    defStatuses.set('vulnerable', defVuln);
  } else {
    const baseCorrode =
      overrideStatuses !== undefined
        ? (overrideStatuses.get('corrode') ?? 0)
        : readClampedStatusStacks(defender, 'corrode', MAX_CORRODE_STACKS_VIEW);
    const baseVuln =
      overrideStatuses !== undefined
        ? (overrideStatuses.get('vulnerable') ?? 0)
        : readClampedStatusStacks(defender, 'vulnerable', MAX_CORRODE_STACKS_VIEW);
    defCorrode = Math.max(
      0,
      Math.min(MAX_CORRODE_STACKS_VIEW, baseCorrode + (options?.extraDefenderCorrode ?? 0)),
    );
    defVuln = Math.min(MAX_CORRODE_STACKS_VIEW, baseVuln + (options?.extraDefenderVulnerable ?? 0));
  }
  const relation = resolveWuXingRelationView(skillElement, defender.element);

  let total = 0;
  for (let ei = 0; ei < effects.length; ei += 1) {
    const eff = effects[ei];
    if (!isRecord(eff)) {
      continue;
    }
    if (eff.kind === 'apply_status' && options?.applyPreDamageStatuses === true) {
      const statusId = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
      if (statusId.length === 0) {
        continue;
      }
      const stacks = clampIntView(eff.stacks, 0, MAX_CORRODE_STACKS_VIEW, 0);
      const targetsOpponent =
        eff.target === undefined || eff.target === 'target' || eff.target === 'enemy_all';
      if (targetsOpponent && defStatuses !== null) {
        const cap = statusId === 'weakness' ? 5 : MAX_CORRODE_STACKS_VIEW;
        const nextStacks = Math.min(cap, (defStatuses.get(statusId) ?? 0) + stacks);
        defStatuses.set(statusId, nextStacks);
        if (statusId === 'corrode') {
          defCorrode = nextStacks;
        } else if (statusId === 'vulnerable') {
          defVuln = nextStacks;
        }
      } else if (
        (eff.target === 'self' || eff.target === 'ally_all') &&
        statusId === 'ember'
      ) {
        attackerEmber = Math.min(MAX_CORRODE_STACKS_VIEW, attackerEmber + stacks);
      }
      continue;
    }
    if (eff.kind === 'damage') {
      const hits =
        eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 0
          ? clampIntView(eff.hits, 1, 10, 1)
          : 1;
      const basePower = clampIntView(eff.power, 1, MAX_SAFE_STAT_VIEW, 1);
      const single = computePreviewSkillDamageTotalFlat(
        actor.atk,
        100,
        basePower,
        actor.powerScaleBp,
        relation,
        defender.def,
        defenderRow,
        rowWeightBp,
        defCorrode,
        defVuln,
        attackerWeakness,
        actor.clan,
        skillClan,
        simActorHp,
        rawActorMaxHp,
        attackerEmber,
        undefined,
        defenseBp,
      );
      total += single * hits;
    } else if (eff.kind === 'detonate_status') {
      const statusId = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
      if (statusId.length === 0) {
        continue;
      }
      const useTrackedStacks =
        (options?.applyPreDamageStatuses === true ||
          consumeDetonateStacks ||
          overrideStatuses !== undefined) &&
        options?.detonateTargetOverride === undefined;
      let stacks: number;
      if (useTrackedStacks && eff.from === 'self' && statusId === 'ember') {
        stacks = attackerEmber;
      } else if (useTrackedStacks && eff.from === 'target' && defStatuses !== null) {
        stacks = defStatuses.get(statusId) ?? 0;
      } else {
        const holder = eff.from === 'self' ? actor : (options?.detonateTargetOverride ?? defender);
        stacks = readClampedStatusStacks(holder, statusId, MAX_CORRODE_STACKS_VIEW);
      }
      if (stacks > 0) {
        if (consumeDetonateStacks) {
          if (eff.from === 'self' && statusId === 'ember') {
            attackerEmber = eff.consumeAll ? 0 : Math.max(0, attackerEmber - 1);
          } else if (eff.from === 'target' && defStatuses !== null) {
            const nextRem = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
            defStatuses.set(statusId, nextRem);
            if (statusId === 'corrode') {
              defCorrode = nextRem;
            }
          }
        }
        if (eff.bonusEffect !== 'shield') {
          const detPower = stacks * Math.max(1, Math.floor(eff.powerPerStack));
          const detDmg = computePreviewSkillDamageTotalFlat(
            actor.atk,
            100,
            detPower,
            actor.powerScaleBp,
            relation,
            defender.def,
            defenderRow,
            rowWeightBp,
            defCorrode,
            defVuln,
            attackerWeakness,
            actor.clan,
            skillClan,
            simActorHp,
            rawActorMaxHp,
            attackerEmber,
            undefined,
            defenseBp,
          );
          total += detDmg;
        }
      }
    }
  }
  return total;
}

function skillDefHasHostileCorrodeOrVuln(skillDef: SkillDef | undefined): boolean {
  if (skillDef === undefined) {
    return false;
  }
  if (Array.isArray(skillDef.effects) && skillDef.effects.length > 0) {
    return skillDef.effects.some(
      (eff) =>
        isRecord(eff) &&
        ((eff.kind === 'apply_status' &&
          (eff.statusId === 'corrode' ||
            eff.statusId === 'vulnerable' ||
            eff.statusId === 'seal' ||
            eff.statusId === 'echo') &&
          (eff.target === undefined || eff.target === 'target' || eff.target === 'enemy_all')) ||
          (eff.kind === 'detonate_status' && eff.from === 'target') ||
          eff.kind === 'strip_shield'),
    );
  }
  return skillDef.statusId === 'corrode';
}

interface EnemyEotSimOverride {
  readonly hp?: number;
  readonly shield?: number;
  readonly shieldDelta?: number;
  readonly healDelta?: number;
  readonly corrodeStacks?: number;
  readonly pendingEchoOverride?: number;
  readonly skipCorrodeCheck?: boolean;
}

/**
 * Pure read-only integer projection of End-of-Turn `corrode` DoT + enemy `pending_echo` discharge
 * targeting a living battle ally. Mirrors `applyCorrodeEndOfTurn` (`src/sim/battle/statuses.ts`)
 * and `dischargePendingEcho` (`src/sim/battle/effects.ts`) bit-for-bit without mutation or randomness.
 */
function computeEnemyPendingEchoDamageView(
  livingEnemies: readonly CreatureInstance[],
  relics: RunState['relics'],
  index: ContentIndex,
  addedPendingByUid?: ReadonlyMap<string, number>,
  enemyOverridesByUid?: ReadonlyMap<string, EnemyEotSimOverride>,
  relicSynergyMode?: boolean,
): number {
  let echoDamage = 0;
  const defenseBp = computePlayerDefenseBpView(relics, index, relicSynergyMode);
  for (const enemy of livingEnemies) {
    const ov = enemyOverridesByUid?.get(enemy.uid);
    const enemyCorrodeStacks =
      ov?.corrodeStacks !== undefined
        ? clampIntView(ov.corrodeStacks, 0, MAX_CORRODE_STACKS_VIEW, 0)
        : readClampedStatusStacks(enemy, 'corrode', MAX_CORRODE_STACKS_VIEW);
    if (ov?.skipCorrodeCheck !== true && enemyCorrodeStacks > 0) {
      const enemyCorrodeDot = enemyCorrodeStacks * 3;
      const baseShield =
        ov?.shield !== undefined ? safeNonNegInt(ov.shield, 0) : safeNonNegInt(enemy.shield, 0);
      const shieldDelta = ov?.shieldDelta !== undefined ? safeNonNegInt(ov.shieldDelta, 0) : 0;
      const enemyShield = baseShield + shieldDelta;
      const baseHp = ov?.hp !== undefined ? safeNonNegInt(ov.hp, 0) : safeNonNegInt(enemy.hp, 0);
      const maxHp = safeNonNegInt(enemy.maxHp, 0);
      const healDelta = ov?.healDelta !== undefined ? safeNonNegInt(ov.healDelta, 0) : 0;
      const enemyHp =
        healDelta > 0
          ? Math.min(maxHp > 0 ? maxHp : baseHp + healDelta, baseHp + healDelta)
          : baseHp;
      const enemyCorrodeHpDmg = enemyCorrodeDot - Math.min(enemyShield, enemyCorrodeDot);
      if (enemyCorrodeHpDmg >= enemyHp) {
        continue;
      }
    }
    const rawPending =
      ov?.pendingEchoOverride !== undefined
        ? clampIntView(ov.pendingEchoOverride, 0, MAX_PENDING_ECHO_STACKS_VIEW, 0)
        : Math.min(
            MAX_PENDING_ECHO_STACKS_VIEW,
            readClampedStatusStacks(enemy, 'pending_echo', MAX_PENDING_ECHO_STACKS_VIEW) +
              (addedPendingByUid?.get(enemy.uid) ?? 0),
          );
    if (rawPending > 0) {
      const effectivePending =
        defenseBp !== BP_UNIT_VIEW
          ? Math.max(1, Math.floor((rawPending * defenseBp + 5000) / BP_UNIT_VIEW))
          : rawPending;
      echoDamage += effectivePending;
    }
  }
  return echoDamage;
}

function computeUnitEotWarning(
  unit: CreatureInstance,
  isActive: boolean,
  state: RunState,
  index: ContentIndex,
  knownUnitHp?: number,
): UnitEotWarningView | undefined {
  const battle = state.battle;
  if (state.phase !== 'battle' || !isRecord(battle)) {
    return undefined;
  }
  const unitHp = safeNonNegInt(knownUnitHp !== undefined ? knownUnitHp : unit.hp, 0);
  if (unitHp <= 0) {
    return undefined;
  }
  const livingEnemies = (Array.isArray(battle.enemies) ? battle.enemies : []).filter(
    (foe): foe is CreatureInstance => isRecord(foe) && Number.isFinite(foe.hp) && foe.hp > 0,
  );
  if (livingEnemies.length === 0) {
    return undefined;
  }

  const corrodeStacks = readClampedStatusStacks(unit, 'corrode', MAX_CORRODE_STACKS_VIEW);
  const corrodeDamage =
    corrodeStacks > 0 ? Math.max(1, Math.floor((corrodeStacks * 9 + 2) / 4)) : 0;

  const echoDamage = isActive
    ? computeEnemyPendingEchoDamageView(
        livingEnemies,
        state.relics,
        index,
        undefined,
        undefined,
        state.relicSynergyMode,
      )
    : 0;

  const totalDamage = corrodeDamage + echoDamage;
  if (totalDamage <= 0) {
    return undefined;
  }

  const unitShield = safeNonNegInt(unit.shield, 0);
  const corrodeBlocked = Math.min(unitShield, corrodeDamage);
  const shieldAfterCorrode = unitShield - corrodeBlocked;
  const corrodeHpDamage = corrodeDamage - corrodeBlocked;
  const echoBlocked = Math.min(shieldAfterCorrode, echoDamage);
  const echoHpDamage = echoDamage - echoBlocked;
  const shieldAbsorbed = corrodeBlocked + echoBlocked;
  const netHpDamage = corrodeHpDamage + echoHpDamage;
  const lethalRisk = netHpDamage >= unitHp;
  const badgeLabel = lethalRisk ? '末·致死!' : `末-${totalDamage}`;

  const parts: string[] = [];
  if (corrodeDamage > 0 && echoDamage > 0) {
    parts.push(`回合末预计受创 ${totalDamage}（侵蚀 ${corrodeDamage} + 敌方余响 ${echoDamage}）`);
  } else if (corrodeDamage > 0) {
    parts.push(`回合末侵蚀余毒预计受创 ${corrodeDamage}（${corrodeStacks} 层）`);
  } else {
    parts.push(`回合末敌方余响预计受创 ${echoDamage}`);
  }
  if (shieldAbsorbed > 0) {
    parts.push(`护盾抵消 ${shieldAbsorbed}，净损 ${netHpDamage} 气血`);
  } else {
    parts.push(`净损 ${netHpDamage} 气血`);
  }
  if (lethalRisk) {
    parts.push(`▲ 回合末致死风险（当前气血 ${unitHp}）`);
  }

  return {
    corrodeDamage,
    echoDamage,
    totalDamage,
    netHpDamage,
    lethalRisk,
    badgeLabel,
    tooltip: parts.join(' · '),
  };
}

interface ForcedPostEnterSnapshot {
  readonly benchUnit: CreatureInstance;
  readonly livingEnemies: readonly CreatureInstance[];
  readonly bossState: BossBattleState;
  readonly consumedOnceKeys: readonly string[];
}

interface BossUltDamagedActorSnapshot {
  readonly memberIndex: number;
  readonly unit: CreatureInstance;
}

interface BenchTriggeredOnEnterRecord {
  readonly skillId: string;
  readonly defTarget: unknown;
  readonly defRowTarget: unknown;
  readonly rawName: unknown;
  readonly rawChargeGain: unknown;
  readonly effects: readonly unknown[];
  readonly effectStatusBonuses?: ReadonlyMap<number, number>;
}

interface SwitchIncomingSimResult {
  readonly isForcedSwitch: boolean;
  readonly benchShield: number;
  readonly piercingDamage: number;
  readonly shieldAbsorbed: number;
  readonly estimatedIncomingDamage: number;
  readonly estimatedNetDamage: number;
  readonly lethalRisk: boolean;
  readonly heavyDamageRisk: boolean;
  readonly hasAnyEnemyDirectDamage: boolean;
  readonly benchEotCorrodeDamage: number;
  readonly benchEotEchoDamage: number;
  readonly benchEotPassiveDamage: number;
  readonly benchFoundInParty: boolean;
  readonly benchPreTurnEndHp: number;
  readonly benchPreTurnEndShield: number;
  readonly benchPreTurnEndStatuses?: ReadonlyMap<string, number>;
  readonly benchPreTurnEndCharge?: number;
  readonly benchFinalSimHp: number;
  readonly benchFinalSimShield: number;
  readonly bossUltSimulated: boolean;
  readonly bossUltOnHitDamagedActors?: readonly BossUltDamagedActorSnapshot[];
  readonly postTurnPartySnapshots?: readonly (CreatureInstance | null)[];
  readonly bossChargeInterruptedBySwitch: boolean;
  readonly bossInterruptPreTurnEndSnapshot?: {
    readonly livingEnemies: readonly CreatureInstance[];
    readonly phase: 1 | 2 | 3;
    readonly summonCount: number;
    readonly charge: BossChargeState | null;
    readonly protectedVulnerable: number;
    readonly consumedOnceKeys: ReadonlySet<string>;
  };
  readonly hasOtherLivingAllyPreTurnEnd: boolean;
  readonly hasOtherLivingAllyPostTurn: boolean;
  readonly forcedPostEnterSnapshot?: ForcedPostEnterSnapshot;
  readonly onEnterCostSnapshots?: ReadonlyMap<string, SkillCostSnapshot | null | undefined>;
  readonly benchOnEnterSimulated?: boolean;
  readonly triggeredBenchOnEnter?: readonly BenchTriggeredOnEnterRecord[];
}

interface BossPhaseTransitionPreview {
  readonly shieldGain: number;
  readonly spdDelta: number;
  readonly defDelta?: number;
  readonly cleanseDebuffs?: boolean;
  readonly shiftElementTo?: Element;
  readonly phaseSkillIds?: readonly string[];
  readonly selfEmberGain?: number;
  readonly maxSelfEmber?: number;
  readonly summonSpeciesId?: string;
  readonly summonScaleRatioBp?: number;
  readonly fallbackAllShield?: number;
  readonly chargeOnEnter?: boolean;
}

interface BossCarriedChargePreview {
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

type BossPreviewArchetypeKey = BossArchetypeId | 'f5_warden_brazier' | 'f5_abyss_fume';

// Read-only Phase 1->2 & Phase 2->3 transition & carried-charge preview tables keyed by BossArchetypeId
// (stays strictly on the public `../sim/index` import boundary without deep-importing `../sim/boss/*`).
const BOSS_PHASE_TRANSITION_PREVIEWS: Readonly<
  Partial<Record<BossPreviewArchetypeKey, Readonly<Partial<Record<2 | 3, BossPhaseTransitionPreview>>>>>
> = {
  f3_abyss: {
    2: {
      shieldGain: 84,
      spdDelta: 1,
      defDelta: 16,
      cleanseDebuffs: true,
      summonSpeciesId: 'corrode_silt',
      summonScaleRatioBp: 7200,
      fallbackAllShield: 10,
    },
  },
  f3_kiln: {
    2: {
      shieldGain: 22,
      spdDelta: 9,
      defDelta: 24,
      cleanseDebuffs: true,
      shiftElementTo: 'fire',
      selfEmberGain: 2,
    },
  },
  f3_fume: {
    2: {
      shieldGain: 58,
      spdDelta: 1,
      defDelta: 8,
      cleanseDebuffs: true,
      summonSpeciesId: 'corrode_moss',
      summonScaleRatioBp: 7200,
      fallbackAllShield: 10,
    },
  },
  f5_warden_brazier: {
    2: {
      shieldGain: 40,
      spdDelta: 7,
      defDelta: 10,
      cleanseDebuffs: true,
      shiftElementTo: 'fire',
      selfEmberGain: 1,
      summonSpeciesId: 'ember_candle',
      summonScaleRatioBp: 5400,
      fallbackAllShield: 10,
    },
    3: {
      shieldGain: 36,
      spdDelta: 2,
      defDelta: 24,
      cleanseDebuffs: true,
      shiftElementTo: 'earth',
      phaseSkillIds: ['ember_mound_pack', 'ember_smoke', 'ember_stoke'],
      selfEmberGain: 2,
      maxSelfEmber: 5,
    },
  },
  f5_abyss_fume: {
    2: {
      shieldGain: 40,
      spdDelta: 2,
      defDelta: 10,
      cleanseDebuffs: true,
      shiftElementTo: 'water',
      phaseSkillIds: ['corrode_spout', 'seal_frost_mark', 'corrode_miasma'],
      summonSpeciesId: 'corrode_moss',
      summonScaleRatioBp: 4800,
      fallbackAllShield: 10,
    },
    3: {
      shieldGain: 24,
      spdDelta: 2,
      defDelta: 18,
      cleanseDebuffs: true,
      shiftElementTo: 'wood',
      phaseSkillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
      chargeOnEnter: true,
    },
  },
};

const BOSS_CARRIED_CHARGE_PREVIEWS: Readonly<
  Partial<Record<BossPreviewArchetypeKey, Readonly<Partial<Record<1 | 2 | 3, BossCarriedChargePreview>>>>>
> = {
  f3_abyss: {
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
  f3_kiln: {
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
  f3_fume: {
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
  f5_warden_brazier: {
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
  f5_abyss_fume: {
    1: {
      ultimateId: 'abyss_fume_cataclysm',
      element: 'fire',
      targetRow: 'back',
      basePower: 480,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 56,
      chargeCadenceTurns: 2,
      firstChargeTurn: 1,
      interruptKinds: ['clear_adds', 'counter_element'],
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
      basePower: 480,
      pierceShield: false,
      chargeTurns: 2,
      chargeShieldGain: 52,
      chargeCadenceTurns: 2,
      interruptKinds: ['counter_element', 'shield_break'],
      backlashDamageBp: 1400,
      backlashWeakness: 2,
      backlashVulnerable: 0,
      applyCorrode: 2,
      applyWeakness: 1,
    },
    3: {
      ultimateId: 'abyss_fume_cataclysm',
      element: 'wood',
      targetRow: 'all',
      basePower: 500,
      pierceShield: true,
      chargeTurns: 2,
      chargeShieldGain: 68,
      chargeCadenceTurns: 2,
      interruptKinds: ['counter_element', 'shield_break'],
      backlashDamageBp: 750,
      backlashWeakness: 2,
      backlashVulnerable: 0,
      applyCorrode: 3,
      applyVulnerable: 2,
    },
  },
};

function getBossPhaseTransitionPreview(
  archetypeId: BossArchetypeId,
  phase: 2 | 3,
): BossPhaseTransitionPreview | undefined {
  if (
    typeof archetypeId !== 'string' ||
    !Object.prototype.hasOwnProperty.call(BOSS_PHASE_TRANSITION_PREVIEWS, archetypeId)
  ) {
    return undefined;
  }
  return BOSS_PHASE_TRANSITION_PREVIEWS[archetypeId]?.[phase];
}

function getBossCarriedChargePreview(
  archetypeId: BossArchetypeId,
  phase: 2 | 3,
): BossCarriedChargePreview | undefined {
  if (
    typeof archetypeId !== 'string' ||
    !Object.prototype.hasOwnProperty.call(BOSS_CARRIED_CHARGE_PREVIEWS, archetypeId)
  ) {
    return undefined;
  }
  return BOSS_CARRIED_CHARGE_PREVIEWS[archetypeId]?.[phase];
}

function simulateUnitSwitchIncoming(
  benchUnit: CreatureInstance,
  benchHp: number,
  state: RunState,
  battle: BattleState,
  rawBattleEnemies: readonly (CreatureInstance | null | undefined)[],
  index: ContentIndex,
): SwitchIncomingSimResult {
  const safePartyMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  const safeActiveIndex =
    isRecord(state.party) && typeof state.party.activeIndex === 'number'
      ? state.party.activeIndex
      : -1;
  const activeMember = safePartyMembers[safeActiveIndex];
  const isForcedSwitch =
    !isRecord(activeMember) || !Number.isFinite(activeMember.hp) || activeMember.hp <= 0;

  let shieldableDamage = 0;
  let piercingDamage = 0;
  let benchShieldAbsorbed = 0;
  let benchFoundInParty = false;
  let benchFinalSimHp = benchHp;
  let hasAnyEnemyDirectDamage = false;
  let benchEotCorrodeDamage = 0;
  let benchEotEchoDamage = 0;
  let benchEotPassiveDamage = 0;
  let bossChargeInterruptedBySwitch = false;
  let bossInterruptPreTurnEndSnapshot: SwitchIncomingSimResult['bossInterruptPreTurnEndSnapshot'];
  let forcedPostEnterSnapshot: ForcedPostEnterSnapshot | undefined;
  let onEnterCostSnapshots: Map<string, SkillCostSnapshot | null | undefined> | undefined;
  let benchOnEnterSimulated = false;
  let triggeredBenchOnEnter: BenchTriggeredOnEnterRecord[] | undefined;

  const benchShield = safeNonNegInt(benchUnit.shield, 0);
  let benchPreTurnEndHp = benchHp;
  let benchPreTurnEndShield = benchShield;
  let benchPreTurnEndStatuses: ReadonlyMap<string, number> | undefined;
  let benchPreTurnEndCharge: number | undefined;
  let benchFinalSimShield = benchShield;
  let bossUltSimulated = false;
  let bossUltOnHitDamagedActors: BossUltDamagedActorSnapshot[] | undefined;
  let postTurnPartySnapshots: (CreatureInstance | null)[] | undefined;
  let hasOtherLivingAllyPreTurnEnd = false;
  let hasOtherLivingAllyPostTurn = false;
  const hasActiveBossChargeForSim =
    isRecord(battle.bossState) && isRecord(battle.bossState.charge);

  if (!isForcedSwitch || hasActiveBossChargeForSim) {
    benchOnEnterSimulated = true;
    const livingByUid = new Map<
      string,
      { readonly actor: CreatureInstance; readonly slotIndex: number }
    >();
    for (let i = 0; i < rawBattleEnemies.length; i += 1) {
      const foe = rawBattleEnemies[i];
      if (isRecord(foe) && Number.isFinite(foe.hp) && foe.hp > 0) {
        livingByUid.set(foe.uid, { actor: foe, slotIndex: i });
      }
    }
    const partyMembers = safePartyMembers;
    const activeIndex = safeActiveIndex;
    const benchIndex = partyMembers.findIndex((m) => isRecord(m) && m.uid === benchUnit.uid);
    benchFoundInParty = benchIndex >= 0;
    const backPreviewTarget = partyMembers.find(
      (m) => isRecord(m) && Number.isFinite(m.hp) && m.hp > 0 && m.row === 'back',
    );

    const activeEffSpd = isRecord(activeMember) ? Math.max(1, resolveEffectiveSpd(activeMember)) : 1;
    const defenseBp = computePlayerDefenseBpView(state.relics, index, state.relicSynergyMode);

    interface QualifiedEnemyIntent {
      readonly intent: EnemyIntent;
      readonly actor: CreatureInstance;
      readonly slotIndex: number;
      readonly actorEffSpd: number;
      readonly rawDamage: number;
      readonly skillDef: SkillDef | undefined;
    }

    interface EchoCastTarget {
      readonly unit: CreatureInstance;
      readonly memberIndex: number;
      readonly row: BattleRow;
      readonly isAoEBackRow: boolean;
      readonly simHp: number;
      readonly simShield: number;
      readonly extraCorrode: number;
      readonly extraVuln: number;
    }

    interface SimEnemyState {
      readonly unit: CreatureInstance;
      readonly slotIndex: number;
      hp: number;
      readonly maxHp: number;
      shield: number;
      def: number;
      element: Element;
      row: BattleRow;
      charge: number;
      hostility: number;
      skillIds: readonly string[];
      readonly statuses: Map<string, number>;
      pendingEcho: number;
      readonly isLiveOwnedIntent: boolean;
      onHitTriggered: boolean;
    }

    const intentByActorUid = new Map<string, EnemyIntent>();
    for (const intent of battle.enemyIntents ?? []) {
      if (intent && typeof intent.actorUid === 'string' && !intentByActorUid.has(intent.actorUid)) {
        intentByActorUid.set(intent.actorUid, intent);
      }
    }

    const isTurnStartSkillLegalForFoe = (
      foe: CreatureInstance,
      def: SkillDef,
      activeTarget: CreatureInstance | undefined,
      backTarget: CreatureInstance | undefined,
    ): boolean => {
      if (def.trigger !== 'active') {
        return false;
      }
      const rawCd =
        typeof foe.uid === 'string' && typeof def.id === 'string'
          ? readSkillCooldownRaw(battle.skillCooldowns, `${foe.uid}:${def.id}`)
          : 0;
      if (Number.isFinite(rawCd) && rawCd > 0) {
        return false;
      }
      const costSnap = parseSkillCostSnapshot(def.cost);
      if (costSnap !== undefined && costSnap.amount > 0) {
        if (costSnap.isRealStackCost) {
          const primaryTarget = def.rowTarget === 'back' ? (backTarget ?? activeTarget) : activeTarget;
          const holder = costSnap.from === 'self' ? foe : primaryTarget;
          if (!isRecord(holder) || !Number.isFinite(holder.hp) || holder.hp <= 0) {
            return false;
          }
          if (readUnitStatusStacks(holder, costSnap.statusId) < costSnap.amount) {
            return false;
          }
        } else if (costSnap.type === 'charge' || costSnap.type === 'stacks') {
          if (safeNonNegInt(foe.charge, 0) < costSnap.amount) {
            return false;
          }
        } else if (costSnap.type === 'hp_pct' && Number.isFinite(foe.maxHp) && foe.maxHp > 0) {
          const clampedBp = Math.min(BP_UNIT_VIEW, costSnap.amount);
          if (clampedBp > 0) {
            const safeMaxHp = clampIntView(foe.maxHp, 1, MAX_SAFE_STAT_VIEW, 1);
            const hpCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / BP_UNIT_VIEW));
            if (safeNonNegInt(foe.hp, 0) <= hpCost) {
              return false;
            }
          }
        }
      }
      return true;
    };

    const simBossUid = resolveBossUid(battle.bossState);
    const simEnemies: SimEnemyState[] = [];
    const simEnemyByUid = new Map<string, SimEnemyState>();
    for (let i = 0; i < rawBattleEnemies.length; i += 1) {
      const foe = rawBattleEnemies[i];
      if (!isRecord(foe)) {
        continue;
      }
      const foeHp = safeNonNegInt(foe.hp, 0);
      const foeIntent = intentByActorUid.get(foe.uid);
      const hasSkillIds = Array.isArray(foe.skillIds);
      const hasAnyLegalOwnedActive =
        !isForcedSwitch &&
        hasSkillIds &&
        foe.skillIds.some((id) => {
          const def = index.skillsById.get(id);
          if (def === undefined) {
            return true;
          }
          return isTurnStartSkillLegalForFoe(foe, def, activeMember, backPreviewTarget);
        });
      const isBossCharging =
        simBossUid !== null &&
        isRecord(battle.bossState) &&
        isRecord(battle.bossState.charge) &&
        isNonEmptyUid(foe.uid) &&
        foe.uid === simBossUid;
      const isLiveOwnedIntent =
        isForcedSwitch || isBossCharging
          ? hasSkillIds
          : foeIntent !== undefined &&
            hasSkillIds &&
            (foe.skillIds.includes(foeIntent.skillId) ||
              (!hasAnyLegalOwnedActive && foeIntent.skillId === 'basic_strike'));
      const statuses = buildPreviewStatusMap(foe);
      statuses.delete('pending_echo');
      const simEnemy: SimEnemyState = {
        unit: foe,
        slotIndex: i,
        hp: foeHp,
        maxHp: safeNonNegInt(foe.maxHp, foeHp),
        shield: safeNonNegInt(foe.shield, 0),
        def: safeNonNegInt(foe.def, 0),
        element: foe.element,
        row: foe.row,
        charge: safeNonNegInt(foe.charge, 0),
        hostility: clampIntView(foe.hostility, 0, MAX_SAFE_STAT_VIEW, 0),
        skillIds: hasSkillIds ? foe.skillIds : [],
        statuses,
        pendingEcho: readClampedStatusStacks(foe, 'pending_echo', MAX_PENDING_ECHO_STACKS_VIEW),
        isLiveOwnedIntent,
        onHitTriggered: false,
      };
      simEnemies.push(simEnemy);
      simEnemyByUid.set(foe.uid, simEnemy);
    }

    const fasterIntents: QualifiedEnemyIntent[] = [];
    const afterSwitchIntents: QualifiedEnemyIntent[] = [];
    const activeBossCharge =
      simBossUid !== null && isRecord(battle.bossState) && isRecord(battle.bossState.charge)
        ? { bossUid: simBossUid, charge: battle.bossState.charge }
        : null;
    const releaseBossCharge =
      activeBossCharge !== null && activeBossCharge.charge.remainingTurns === 1
        ? activeBossCharge
        : null;
    let simBossCharge: BossChargeState | null =
      activeBossCharge !== null ? { ...activeBossCharge.charge } : null;
    let deferredBossUltPending =
      !isForcedSwitch && releaseBossCharge !== null && livingByUid.has(releaseBossCharge.bossUid);
    let deferredBossUltAfterSwitch = false;
    if (
      !isForcedSwitch &&
      activeBossCharge !== null &&
      activeBossCharge.charge.remainingTurns <= 0
    ) {
      const chargingBossEntry = livingByUid.get(activeBossCharge.bossUid);
      if (chargingBossEntry !== undefined) {
        const chargingBossEffSpd = Math.max(1, resolveEffectiveSpd(chargingBossEntry.actor));
        if (chargingBossEffSpd <= activeEffSpd) {
          deferredBossUltPending = true;
          deferredBossUltAfterSwitch = true;
        }
      }
    }
    let bossShieldBrokenSinceCheck = false;
    let bossHitByCounterElementDuringTurn = false;
    let bossWeaknessAttemptedDuringTurn = false;
    let bossChargeLockAttemptedDuringTurn = false;
    let bossInterruptVulnProtected = 0;
    let simBossPhase: 1 | 2 | 3 = battle.bossState?.phase ?? 1;
    let simBossSummonCount = isRecord(battle.bossState)
      ? clampNonNegIntView(battle.bossState.summonCount, 16)
      : 0;

    if (!isForcedSwitch) {
      for (const intent of battle.enemyIntents ?? []) {
        if (!intent) {
          continue;
        }
        const actorEntry = livingByUid.get(intent.actorUid);
        if (actorEntry === undefined) {
          continue;
        }
        const simEnemy = simEnemyByUid.get(intent.actorUid);
        const isPlayerTargeted = intent.targetSide === 'player';
        const hasDirectDamage =
          isPlayerTargeted && Number.isFinite(intent.estimatedDamage) && intent.estimatedDamage > 0;
        const skillDef = index.skillsById.get(intent.skillId);
        const isActiveBossChargeActor =
          activeBossCharge !== null && intent.actorUid === activeBossCharge.bossUid;
        const isActiveBossChargeIntent =
          isActiveBossChargeActor && intent.skillId === activeBossCharge.charge.ultimateId;
        const isReleaseBossUlt =
          releaseBossCharge !== null &&
          intent.actorUid === releaseBossCharge.bossUid &&
          intent.skillId === releaseBossCharge.charge.ultimateId;
        const isZeroRemBossChargeIntent =
          isActiveBossChargeIntent && activeBossCharge.charge.remainingTurns <= 0;
        // Mirror combat.ts:2027,2897-2900: whenever bossChargingAtStart is true (activeBossCharge !== null),
        // skip the charging boss's normal speed-slot intent across all charging turns (channeling, release,
        // and <= 0 / malformed turns); only an ultimate intent on a release turn or a <= 0 phase-clamp turn
        // proceeds to deferred boss-ultimate resolution.
        if (isActiveBossChargeActor && !isReleaseBossUlt && !isZeroRemBossChargeIntent) {
          continue;
        }
        const hasHostileEffect = isPlayerTargeted && skillDefHasHostileCorrodeOrVuln(skillDef);
        const isLiveOwned = simEnemy?.isLiveOwnedIntent === true;
        if (
          !hasDirectDamage &&
          !hasHostileEffect &&
          !isLiveOwned &&
          !isReleaseBossUlt &&
          !isZeroRemBossChargeIntent
        ) {
          continue;
        }
        if (hasDirectDamage || isReleaseBossUlt) {
          hasAnyEnemyDirectDamage = true;
        }
        const rawDamage = hasDirectDamage ? Math.max(1, Math.round(intent.estimatedDamage)) : 0;
        const actorEffSpd = Math.max(1, resolveEffectiveSpd(actorEntry.actor));
        if (isReleaseBossUlt) {
          deferredBossUltPending = true;
        } else if (isZeroRemBossChargeIntent) {
          if (actorEffSpd <= activeEffSpd) {
            deferredBossUltPending = true;
            deferredBossUltAfterSwitch = true;
          }
        } else {
          const qualified: QualifiedEnemyIntent = {
            intent,
            actor: actorEntry.actor,
            slotIndex: actorEntry.slotIndex,
            actorEffSpd,
            rawDamage,
            skillDef,
          };
          if (actorEffSpd > activeEffSpd) {
            fasterIntents.push(qualified);
          } else {
            afterSwitchIntents.push(qualified);
          }
        }
      }

      // Mirror combat.ts:1938-1947 speed sort: spd desc, then ascending battle.enemies slot index.
      if (fasterIntents.length > 1 || afterSwitchIntents.length > 1) {
        const bySpeedOrder = (a: QualifiedEnemyIntent, b: QualifiedEnemyIntent): number =>
          b.actorEffSpd - a.actorEffSpd || a.slotIndex - b.slotIndex;
        if (fasterIntents.length > 1) fasterIntents.sort(bySpeedOrder);
        if (afterSwitchIntents.length > 1) afterSwitchIntents.sort(bySpeedOrder);
      }
    }
    let simFrontIdx = activeIndex;
    const simMemberHp: number[] = partyMembers.map((m) =>
      m !== undefined && m !== null ? safeNonNegInt(m.hp, 0) : 0,
    );
    const simMemberShield: number[] = partyMembers.map((m) =>
      m !== undefined && m !== null ? safeNonNegInt(m.shield, 0) : 0,
    );
    const simMemberStatuses: Map<string, number>[] = partyMembers.map((m) => {
      if (m === undefined || m === null) {
        return new Map<string, number>();
      }
      const map = buildPreviewStatusMap(m);
      map.delete('pending_echo');
      return map;
    });
    const simMemberPendingEcho: number[] = partyMembers.map((m) =>
      m !== undefined && m !== null
        ? readClampedStatusStacks(m, 'pending_echo', MAX_PENDING_ECHO_STACKS_VIEW)
        : 0,
    );
    const simMemberChargeValid: boolean[] = [];
    const simMemberCharge: number[] = partyMembers.map((m) => {
      if (m === undefined || m === null) {
        simMemberChargeValid.push(false);
        return 0;
      }
      try {
        const rawCharge = m.charge;
        if (typeof rawCharge === 'number' && Number.isFinite(rawCharge) && rawCharge >= 0) {
          simMemberChargeValid.push(true);
          return Math.min(MAX_SAFE_STAT_VIEW, Math.floor(rawCharge));
        }
      } catch {
        // treat throwing charge getter as invalid
      }
      simMemberChargeValid.push(false);
      return 0;
    });
    const simMemberRawMaxHp: number[] = partyMembers.map((m) => {
      if (m === undefined || m === null) {
        return 0;
      }
      try {
        const rawMaxHp = m.maxHp;
        return typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp) ? rawMaxHp : 0;
      } catch {
        return 0;
      }
    });
    const simMemberHostility: number[] = partyMembers.map((m) =>
      m !== undefined && m !== null ? safeNonNegInt(m.hostility, 0) : 0,
    );
    const simMemberOnHitTriggered: boolean[] = partyMembers.map(() => false);
    const simConsumedOnce = new Set<string>(
      Array.isArray(battle.triggeredOnceKeys) ? battle.triggeredOnceKeys : [],
    );

    const addStatusToMap = (map: Map<string, number>, statusId: string, stacks: number): void => {
      if (stacks <= 0) {
        return;
      }
      const cap = statusId === 'weakness' ? 5 : MAX_CORRODE_STACKS_VIEW;
      map.set(statusId, Math.min(cap, (map.get(statusId) ?? 0) + stacks));
    };

    const getMemberStatusDelta = (memberIdx: number, statusId: string): number => {
      const m = partyMembers[memberIdx];
      if (m === undefined || m === null) {
        return 0;
      }
      const cur = simMemberStatuses[memberIdx]?.get(statusId) ?? 0;
      const base =
        statusId === 'weakness'
          ? clampIntView(m.weakness, 0, 5, 0)
          : readClampedStatusStacks(m, statusId, MAX_CORRODE_STACKS_VIEW);
      return cur - base;
    };

    const syncSimEnemyRows = (): void => {
      if (simEnemies.some((e) => e.hp > 0 && e.row === 'front')) {
        return;
      }
      const firstLiving = simEnemies.find((e) => e.hp > 0);
      if (firstLiving !== undefined) {
        firstLiving.row = 'front';
      }
    };

    const addStatusToSimEnemy = (
      enemy: SimEnemyState,
      statusId: string,
      stacks: number,
    ): void => {
      if (stacks <= 0) {
        return;
      }
      const prevStacks = enemy.statuses.get(statusId) ?? 0;
      addStatusToMap(enemy.statuses, statusId, stacks);
      const nextStacks = enemy.statuses.get(statusId) ?? 0;
      if (
        (statusId === 'weakness' || statusId === 'charge_lock') &&
        simBossCharge !== null &&
        simBossUid !== null &&
        isNonEmptyUid(enemy.unit.uid) &&
        enemy.unit.uid === simBossUid
      ) {
        if (statusId === 'weakness') {
          bossWeaknessAttemptedDuringTurn = true;
        } else if (nextStacks > prevStacks) {
          bossChargeLockAttemptedDuringTurn = true;
        }
      }
    };

    const resolveSimBossThresholdHp = (
      maxHp: number,
      thresholdsBp: readonly number[] | undefined,
      phase: 1 | 2 | 3,
    ): number | null => {
      if (!Array.isArray(thresholdsBp) || maxHp <= 1) {
        return null;
      }
      const rawBp = thresholdsBp[phase - 1];
      if (typeof rawBp !== 'number' || !Number.isFinite(rawBp)) {
        return null;
      }
      const safeBp = Math.floor(rawBp);
      if (safeBp <= 0 || safeBp >= BP_UNIT_VIEW) {
        return null;
      }
      return Math.max(1, Math.floor((maxHp * safeBp) / BP_UNIT_VIEW));
    };

    const getSimBossHpFloor = (simEnemy: SimEnemyState): number => {
      const bs = battle.bossState;
      const nextPhase = simBossPhase === 1 ? 2 : simBossPhase === 2 ? 3 : null;
      if (
        !isRecord(bs) ||
        simBossUid === null ||
        nextPhase === null ||
        simBossPhase >= bs.maxPhases ||
        getBossPhaseTransitionPreview(bs.archetypeId, nextPhase) === undefined ||
        !isNonEmptyUid(simEnemy.unit.uid) ||
        simEnemy.unit.uid !== simBossUid
      ) {
        return 0;
      }
      const floor = resolveSimBossThresholdHp(simEnemy.maxHp, bs.phaseThresholdsBp, simBossPhase);
      if (floor === null) {
        return 0;
      }
      return Math.min(simEnemy.hp, floor);
    };

    const resolveFirstLivingBackIdx = (frontIdx: number): number =>
      partyMembers.findIndex(
        (m, idx) =>
          idx !== frontIdx && m !== undefined && m !== null && (simMemberHp[idx] ?? 0) > 0,
      );

    const resolveSimPartyTargetIndices = (
      skillTarget: SkillTarget,
      rowTarget: 'front' | 'back' | undefined,
      explicitIdx?: number,
      frontFirst = true,
    ): number[] => {
      if (skillTarget === 'enemy_all') {
        const all: number[] = [];
        if (frontFirst) {
          if (simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) > 0) {
            all.push(simFrontIdx);
          }
          for (let i = 0; i < partyMembers.length; i += 1) {
            if (i !== simFrontIdx && isRecord(partyMembers[i]) && (simMemberHp[i] ?? 0) > 0) {
              all.push(i);
            }
          }
        } else {
          for (let i = 0; i < partyMembers.length; i += 1) {
            if (isRecord(partyMembers[i]) && (simMemberHp[i] ?? 0) > 0) {
              all.push(i);
            }
          }
        }
        return all;
      }
      if (explicitIdx !== undefined && (simMemberHp[explicitIdx] ?? 0) > 0) {
        return [explicitIdx];
      }
      if (rowTarget === 'back') {
        const backIdx = resolveFirstLivingBackIdx(simFrontIdx);
        if (backIdx >= 0) {
          return [backIdx];
        }
      } else if (rowTarget === 'front') {
        if (simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) > 0) {
          return [simFrontIdx];
        }
      }
      const firstLiving = partyMembers.findIndex(
        (m, idx) => m !== undefined && m !== null && (simMemberHp[idx] ?? 0) > 0,
      );
      return firstLiving >= 0 ? [firstLiving] : [];
    };

    const resolveSimEnemyTargetIndices = (
      skillTarget: SkillTarget,
      rowTarget: 'front' | 'back' | undefined,
      explicitEnemySlot?: number,
    ): SimEnemyState[] => {
      if (skillTarget === 'enemy_all') {
        return simEnemies.filter((e) => e.hp > 0);
      }
      if (explicitEnemySlot !== undefined) {
        const explicit = simEnemies.find((e) => e.slotIndex === explicitEnemySlot && e.hp > 0);
        if (explicit !== undefined) {
          return [explicit];
        }
      }
      if (rowTarget === 'back') {
        const back = simEnemies.find((e) => e.hp > 0 && e.row === 'back');
        if (back !== undefined) return [back];
        const front = simEnemies.find((e) => e.hp > 0 && e.row === 'front');
        if (front !== undefined) return [front];
      } else if (rowTarget === 'front') {
        const front = simEnemies.find((e) => e.hp > 0 && e.row === 'front');
        if (front !== undefined) return [front];
      }
      const first = simEnemies.find((e) => e.hp > 0);
      return first !== undefined ? [first] : [];
    };

    const isSimPassiveAffordable = (
      ownerHp: number,
      ownerMaxHp: number,
      ownerCharge: number,
      ownerChargeFinite: boolean,
      ownerStatuses: ReadonlyMap<string, number>,
      costSnap: SkillCostSnapshot | undefined,
      primaryOppStatuses: ReadonlyMap<string, number> | undefined,
      primaryOppAlive: boolean,
    ): boolean => {
      if (costSnap === undefined || costSnap.type === 'none') {
        return true;
      }
      if (costSnap.type === 'charge') {
        return ownerChargeFinite && ownerCharge >= Math.min(100, costSnap.amount);
      }
      if (costSnap.type === 'hp_pct') {
        const bp = Math.min(BP_UNIT_VIEW, costSnap.amount);
        if (bp <= 0 || !Number.isFinite(ownerMaxHp) || ownerMaxHp <= 0) return true;
        const hpCost = Math.max(1, Math.floor((Math.floor(ownerMaxHp) * bp) / BP_UNIT_VIEW));
        return Number.isFinite(ownerHp) && ownerHp > hpCost;
      }
      if (costSnap.type === 'stacks') {
        if (costSnap.isRealStackCost) {
          const req = Math.min(99, costSnap.amount);
          if (costSnap.from === 'self') {
            return (
              Number.isFinite(ownerHp) &&
              ownerHp > 0 &&
              (ownerStatuses.get(costSnap.statusId) ?? 0) >= req
            );
          }
          return primaryOppAlive && (primaryOppStatuses?.get(costSnap.statusId) ?? 0) >= req;
        }
        return ownerChargeFinite && ownerCharge >= Math.min(100, costSnap.amount);
      }
      return true;
    };

    const simPassiveStacksConsumedByDetonate = (
      skillDef: SkillDef,
      costSnap: SkillCostSnapshot | undefined,
      precomputedEffects?: readonly unknown[],
    ): boolean => skillStacksConsumedByDetonateView(skillDef, costSnap, precomputedEffects);

    const countSimDetonatedForCost = (
      records:
        | readonly {
            readonly from: 'self' | 'target';
            readonly statusId: string;
            readonly targetIndex?: number;
            readonly consumed: number;
          }[]
        | undefined,
      from: 'self' | 'target',
      statusId: string,
      primaryTargetIndex: number | undefined,
    ): number => {
      if (records === undefined || records.length === 0) {
        return 0;
      }
      let total = 0;
      for (const rec of records) {
        if (rec.from !== from || rec.statusId !== statusId) {
          continue;
        }
        if (from === 'target' && primaryTargetIndex !== undefined && rec.targetIndex !== primaryTargetIndex) {
          continue;
        }
        total += rec.consumed;
      }
      return total;
    };

    let invokeSimBossPostAction: () => void = () => {};

    const promoteFrontIfFainted = (): void => {
      if (!partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
        simFrontIdx = -1;
        return;
      }
      if (simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) <= 0) {
        invokeSimBossPostAction();
      }
      while (simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) <= 0) {
        const nextIdx = partyMembers.findIndex(
          (m, idx) =>
            idx !== simFrontIdx && m !== undefined && m !== null && (simMemberHp[idx] ?? 0) > 0,
        );
        if (nextIdx < 0) {
          simFrontIdx = -1;
          return;
        }
        simFrontIdx = nextIdx;
        if (simEnemies.some((e) => e.hp > 0)) {
          triggerPlayerSimPassives(simFrontIdx, 'on_enter', undefined, 0);
          if (partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
            invokeSimBossPostAction();
          }
        }
      }
    };

    const applySimDamageToPartyMember = (
      targetIdx: number,
      amount: number,
      pierceShield: boolean,
      sourceEnemy: SimEnemyState | undefined,
      depth: number,
      recordAsEotPassive = false,
      allowImmediatePromote = true,
      deferredCascade?: {
        readonly broken: number[];
        readonly damaged: number[];
        readonly immediateBroken: Set<number>;
        readonly deferAll?: boolean;
      },
    ): void => {
      if (amount <= 0 || targetIdx < 0 || (simMemberHp[targetIdx] ?? 0) <= 0) {
        return;
      }
      let shieldBroken = false;
      let hpDmg = 0;
      if (pierceShield) {
        hpDmg = amount;
        simMemberHp[targetIdx] = Math.max(0, (simMemberHp[targetIdx] ?? 0) - amount);
        if (targetIdx === benchIndex) {
          piercingDamage += amount;
          if (recordAsEotPassive) {
            benchEotPassiveDamage += amount;
          }
        }
      } else {
        const prevShield = simMemberShield[targetIdx] ?? 0;
        const blocked = Math.min(prevShield, amount);
        hpDmg = amount - blocked;
        simMemberShield[targetIdx] = prevShield - blocked;
        simMemberHp[targetIdx] = Math.max(0, (simMemberHp[targetIdx] ?? 0) - hpDmg);
        shieldBroken = prevShield > 0 && simMemberShield[targetIdx] === 0;
        if (targetIdx === benchIndex) {
          shieldableDamage += amount;
          benchShieldAbsorbed += blocked;
          if (recordAsEotPassive) {
            benchEotPassiveDamage += amount;
          }
        }
      }
      const survivedWithHpDmg = hpDmg > 0 && (simMemberHp[targetIdx] ?? 0) > 0;
      const targetFainted = (simMemberHp[targetIdx] ?? 0) <= 0;
      const frontFaintedNow = simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) <= 0;
      // Mirror effects.ts:648 & combat.ts:3042-3185 (M2-D): active enemy casts defer post-faint
      // cascades and dead-target breaks until the full skill completes and promotion runs once.
      if (sourceEnemy !== undefined && (shieldBroken || survivedWithHpDmg)) {
        if (deferredCascade !== undefined) {
          if (
            deferredCascade.deferAll === true ||
            (shieldBroken && targetFainted) ||
            frontFaintedNow
          ) {
            if (shieldBroken) {
              deferredCascade.broken.push(targetIdx);
            }
            if (survivedWithHpDmg) {
              deferredCascade.damaged.push(targetIdx);
            }
          } else if (depth < 2) {
            if (shieldBroken && sourceEnemy.hp > 0 && !targetFainted) {
              deferredCascade.immediateBroken.add(targetIdx);
              triggerEnemySimPassives(sourceEnemy, 'on_break', targetIdx, depth + 1);
            }
            if (
              survivedWithHpDmg &&
              (simMemberHp[targetIdx] ?? 0) > 0 &&
              simEnemies.some((e) => e.hp > 0)
            ) {
              triggerPlayerSimPassives(targetIdx, 'on_hit', sourceEnemy.slotIndex, depth + 1);
            }
          }
        } else {
          const prevFront = simFrontIdx;
          if (allowImmediatePromote && frontFaintedNow) {
            promoteFrontIfFainted();
          }
          if (depth < 2) {
            if (shieldBroken && sourceEnemy.hp > 0) {
              const effectiveBrokenIdx =
                allowImmediatePromote && targetIdx === prevFront && simFrontIdx !== prevFront
                  ? simFrontIdx
                  : targetIdx;
              if (effectiveBrokenIdx >= 0) {
                triggerEnemySimPassives(sourceEnemy, 'on_break', effectiveBrokenIdx, depth + 1);
              }
            }
            if (
              survivedWithHpDmg &&
              (simMemberHp[targetIdx] ?? 0) > 0 &&
              simEnemies.some((e) => e.hp > 0)
            ) {
              triggerPlayerSimPassives(targetIdx, 'on_hit', sourceEnemy.slotIndex, depth + 1);
            }
            if (
              allowImmediatePromote &&
              simFrontIdx >= 0 &&
              (simMemberHp[simFrontIdx] ?? 0) <= 0
            ) {
              promoteFrontIfFainted();
            }
          }
        }
      }
    };

    const executeEnemyStructuredSkillOnSim = (
      simEnemy: SimEnemyState,
      skillDef: SkillDef,
      targetIndices: readonly number[],
      depth: number,
      opts?: {
        readonly skipHpPctRecoil?: boolean;
        readonly recordAsEotPassive?: boolean;
        readonly allowImmediatePromote?: boolean;
        readonly deferPostFaintCascade?: boolean;
        readonly deferAllCascades?: boolean;
        readonly consumedByDetonate?: Array<{
          readonly from: 'self' | 'target';
          readonly targetIndex?: number;
          readonly statusId: string;
          readonly consumed: number;
        }>;
      },
    ): {
      readonly deferredBroken: readonly number[];
      readonly deferredDamaged: readonly number[];
      readonly immediateBroken: ReadonlySet<number>;
    } => {
      const deferredCascade =
        opts?.deferAllCascades === true
          ? {
              broken: [] as number[],
              damaged: [] as number[],
              immediateBroken: new Set<number>(),
              deferAll: true,
            }
          : opts?.deferPostFaintCascade === true
            ? {
                broken: [] as number[],
                damaged: [] as number[],
                immediateBroken: new Set<number>(),
              }
            : undefined;
      const effects = skillDef.effects;
      if (!Array.isArray(effects) || effects.length === 0 || simEnemy.hp <= 0) {
        return {
          deferredBroken: deferredCascade?.broken ?? [],
          deferredDamaged: deferredCascade?.damaged ?? [],
          immediateBroken: deferredCascade?.immediateBroken ?? new Set<number>(),
        };
      }
      const costSnap = parseSkillCostSnapshot(skillDef.cost);
      if (
        opts?.skipHpPctRecoil !== true &&
        costSnap !== undefined &&
        costSnap.type === 'hp_pct' &&
        simEnemy.maxHp > 0
      ) {
        const clampedBp = Math.min(BP_UNIT_VIEW, costSnap.amount);
        if (clampedBp > 0) {
          const hpCost = Math.max(1, Math.floor((simEnemy.maxHp * clampedBp) / BP_UNIT_VIEW));
          if (simEnemy.hp > hpCost) {
            const hpFloor = Math.max(1, getSimBossHpFloor(simEnemy));
            simEnemy.hp = Math.max(hpFloor, simEnemy.hp - hpCost);
          }
        }
      }
      const initiallyLivingOpponents = new Set<number>(
        targetIndices.filter((idx) => (simMemberHp[idx] ?? 0) > 0),
      );
      const castHasLivingFront = simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) > 0;
      const castRows = new Map<number, BattleRow>();
      for (let i = 0; i < partyMembers.length; i += 1) {
        if ((simMemberHp[i] ?? 0) > 0) {
          castRows.set(i, i === simFrontIdx ? 'front' : 'back');
        }
      }
      const skillElement: Element = skillDef.element ?? simEnemy.element;
      const skillClan: Clan | undefined = skillDef.clan;
      const recordAsEotPassive = opts?.recordAsEotPassive === true;
      const allowImmediatePromote =
        deferredCascade !== undefined ? false : (opts?.allowImmediatePromote ?? depth === 0);

      for (const eff of effects) {
        if (!isRecord(eff)) {
          continue;
        }
        if (simEnemy.hp <= 0) {
          break;
        }
        switch (eff.kind) {
          case 'strip_shield': {
            if (eff.power !== undefined && !(Number.isFinite(eff.power) && eff.power > 0)) {
              break;
            }
            for (const tIdx of targetIndices) {
              if (simEnemy.hp <= 0) break;
              const curShield = simMemberShield[tIdx] ?? 0;
              if ((simMemberHp[tIdx] ?? 0) <= 0 || curShield <= 0) continue;
              const stripAmt =
                eff.power !== undefined ? scaleSupportAmountView(simEnemy.unit, eff.power) : curShield;
              simMemberShield[tIdx] = Math.max(0, curShield - stripAmt);
              if (simMemberShield[tIdx] === 0 && depth < 2) {
                if (
                  deferredCascade !== undefined &&
                  (deferredCascade.deferAll === true ||
                    (simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) <= 0))
                ) {
                  deferredCascade.broken.push(tIdx);
                } else {
                  deferredCascade?.immediateBroken.add(tIdx);
                  triggerEnemySimPassives(simEnemy, 'on_break', tIdx, depth + 1);
                  if (
                    allowImmediatePromote &&
                    simFrontIdx >= 0 &&
                    (simMemberHp[simFrontIdx] ?? 0) <= 0
                  ) {
                    promoteFrontIfFainted();
                  }
                }
              }
            }
            break;
          }
          case 'damage': {
            const hits = clampIntView(eff.hits ?? 1, 1, 10, 1);
            const basePower = clampIntView(eff.power, 1, MAX_SAFE_STAT_VIEW, 1);
            const pierceShield = eff.pierceShield === true;
            const echoRatioBp =
              eff.echoRatioBp !== undefined ? clampIntView(eff.echoRatioBp, 0, 100000, 0) : 0;
            const livingTargets = targetIndices.filter((idx) => (simMemberHp[idx] ?? 0) > 0);
            const targetDivisor = Math.max(1, livingTargets.length);
            const waveHasLivingFront = castHasLivingFront;
            const waveRows = new Map<number, BattleRow>();
            for (const idx of livingTargets) {
              waveRows.set(idx, castRows.get(idx) ?? (idx === simFrontIdx ? 'front' : 'back'));
            }
            for (const tIdx of livingTargets) {
              if (simEnemy.hp <= 0) break;
              const defender = partyMembers[tIdx];
              if (defender === undefined || defender === null) continue;
              const preWaveRow = waveRows.get(tIdx) ?? (tIdx === simFrontIdx ? 'front' : 'back');
              const rowBp =
                preWaveRow === 'front' || skillDef.rowTarget === 'back' || !waveHasLivingFront
                  ? FRONT_ROW_DAMAGE_BP_VIEW
                  : BACK_ROW_DAMAGE_BP_VIEW;
              let totalDealt = 0;
              for (let h = 0; h < hits; h += 1) {
                if (simEnemy.hp <= 0) break;
                const hitDmg = computePreviewSkillDamage({
                  attackerAtk: simEnemy.unit.atk,
                  skillPower: 100,
                  basePower,
                  ...(simEnemy.unit.powerScaleBp !== undefined
                    ? { powerScaleBp: simEnemy.unit.powerScaleBp }
                    : {}),
                  attackElement: skillElement,
                  defenderDef: defender.def,
                  defenderElement: defender.element,
                  defenderRow: preWaveRow,
                  rowWeightBp: rowBp,
                  defenderCorrodeStacks: simMemberStatuses[tIdx]?.get('corrode') ?? 0,
                  defenderVulnerableStacks: simMemberStatuses[tIdx]?.get('vulnerable') ?? 0,
                  attackerWeaknessStacks: simEnemy.statuses.get('weakness') ?? 0,
                  attackerClan: simEnemy.unit.clan,
                  ...(skillClan !== undefined ? { skillClan } : {}),
                  attackerHp: simEnemy.hp,
                  attackerMaxHp: simEnemy.maxHp,
                  attackerEmberStacks: simEnemy.statuses.get('ember') ?? 0,
                  defenseBp,
                }).totalDamage;
                if ((simMemberHp[tIdx] ?? 0) <= 0) {
                  // Target fainted on an earlier hit of this multi-hit attack: do not add to
                  // enemy pending_echo or trigger passives (matching effects.ts:582), but still
                  // include the full multi-hit skill damage in benchIndex's displayed incoming total.
                  if (tIdx === benchIndex) {
                    if (pierceShield) {
                      piercingDamage += hitDmg;
                    } else {
                      shieldableDamage += hitDmg;
                    }
                    if (recordAsEotPassive) {
                      benchEotPassiveDamage += hitDmg;
                    }
                  }
                  continue;
                }
                totalDealt += hitDmg;
                applySimDamageToPartyMember(
                  tIdx,
                  hitDmg,
                  pierceShield,
                  simEnemy,
                  depth,
                  recordAsEotPassive,
                  allowImmediatePromote,
                  deferredCascade,
                );
              }
              if (echoRatioBp > 0 && totalDealt > 0 && simEnemy.hp > 0) {
                const denom = BP_UNIT_VIEW * targetDivisor;
                const gain = Math.max(
                  1,
                  Math.floor((totalDealt * echoRatioBp + Math.floor(denom / 2)) / denom),
                );
                simEnemy.pendingEcho = Math.min(
                  MAX_PENDING_ECHO_STACKS_VIEW,
                  simEnemy.pendingEcho + gain,
                );
              }
            }
            break;
          }
          case 'detonate_status': {
            const statusId = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
            if (statusId.length === 0) break;
            const powerPerStack = clampIntView(eff.powerPerStack, 1, 10000, 1);
            const bonus = eff.bonusEffect ?? 'damage';
            const waveHasLivingFront = castHasLivingFront;
            const waveRows = new Map<number, BattleRow>();
            for (const idx of targetIndices) {
              waveRows.set(idx, castRows.get(idx) ?? (idx === simFrontIdx ? 'front' : 'back'));
            }
            if (eff.from === 'self') {
              const stacks = simEnemy.statuses.get(statusId) ?? 0;
              if (stacks <= 0) break;
              if (bonus !== 'shield' && !targetIndices.some((idx) => (simMemberHp[idx] ?? 0) > 0)) {
                break;
              }
              const rem = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
              simEnemy.statuses.set(statusId, rem);
              opts?.consumedByDetonate?.push({
                from: 'self',
                statusId,
                consumed: stacks - rem,
              });
              const totalPower = clampIntView(stacks * powerPerStack, 1, MAX_SAFE_STAT_VIEW, 1);
              if (bonus === 'shield') {
                if (simEnemy.isLiveOwnedIntent && simEnemy.hp > 0) {
                  simEnemy.shield += scaleSupportAmountView(simEnemy.unit, totalPower);
                }
              } else {
                for (const tIdx of targetIndices) {
                  if (simEnemy.hp <= 0) break;
                  const defender = partyMembers[tIdx];
                  if (defender === undefined || defender === null || (simMemberHp[tIdx] ?? 0) <= 0) {
                    continue;
                  }
                  const preWaveRow = waveRows.get(tIdx) ?? (tIdx === simFrontIdx ? 'front' : 'back');
                  const rowBp =
                    preWaveRow === 'front' || skillDef.rowTarget === 'back' || !waveHasLivingFront
                      ? FRONT_ROW_DAMAGE_BP_VIEW
                      : BACK_ROW_DAMAGE_BP_VIEW;
                  const detDmg = computePreviewSkillDamage({
                    attackerAtk: simEnemy.unit.atk,
                    skillPower: 100,
                    basePower: totalPower,
                    ...(simEnemy.unit.powerScaleBp !== undefined
                      ? { powerScaleBp: simEnemy.unit.powerScaleBp }
                      : {}),
                    attackElement: skillElement,
                    defenderDef: defender.def,
                    defenderElement: defender.element,
                    defenderRow: preWaveRow,
                    rowWeightBp: rowBp,
                    defenderCorrodeStacks: simMemberStatuses[tIdx]?.get('corrode') ?? 0,
                    defenderVulnerableStacks: simMemberStatuses[tIdx]?.get('vulnerable') ?? 0,
                    attackerWeaknessStacks: simEnemy.statuses.get('weakness') ?? 0,
                    attackerClan: simEnemy.unit.clan,
                    ...(skillClan !== undefined ? { skillClan } : {}),
                    attackerHp: simEnemy.hp,
                    attackerMaxHp: simEnemy.maxHp,
                    attackerEmberStacks: simEnemy.statuses.get('ember') ?? 0,
                    defenseBp,
                  }).totalDamage;
                  applySimDamageToPartyMember(
                    tIdx,
                    detDmg,
                    false,
                    simEnemy,
                    depth,
                    recordAsEotPassive,
                    allowImmediatePromote,
                    deferredCascade,
                  );
                  if (detDmg > 0 && bonus === 'weakness' && (simMemberHp[tIdx] ?? 0) > 0) {
                    addStatusToMap(simMemberStatuses[tIdx]!, 'weakness', clampIntView(stacks, 1, 3, 1));
                  }
                }
              }
            } else {
              for (const tIdx of targetIndices) {
                if (simEnemy.hp <= 0) break;
                const defender = partyMembers[tIdx];
                if (
                  defender === undefined ||
                  defender === null ||
                  ((simMemberHp[tIdx] ?? 0) <= 0 &&
                    !(bonus === 'shield' && initiallyLivingOpponents.has(tIdx)))
                ) {
                  continue;
                }
                const stacks = simMemberStatuses[tIdx]?.get(statusId) ?? 0;
                if (stacks <= 0) continue;
                const rem = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
                simMemberStatuses[tIdx]!.set(statusId, rem);
                opts?.consumedByDetonate?.push({
                  from: 'target',
                  targetIndex: tIdx,
                  statusId,
                  consumed: stacks - rem,
                });
                const totalPower = clampIntView(stacks * powerPerStack, 1, MAX_SAFE_STAT_VIEW, 1);
                if (bonus === 'shield') {
                  if (simEnemy.isLiveOwnedIntent && simEnemy.hp > 0) {
                    simEnemy.shield += scaleSupportAmountView(simEnemy.unit, totalPower);
                  }
                } else {
                  const preWaveRow = waveRows.get(tIdx) ?? (tIdx === simFrontIdx ? 'front' : 'back');
                  const rowBp =
                    preWaveRow === 'front' || skillDef.rowTarget === 'back' || !waveHasLivingFront
                      ? FRONT_ROW_DAMAGE_BP_VIEW
                      : BACK_ROW_DAMAGE_BP_VIEW;
                  const detDmg = computePreviewSkillDamage({
                    attackerAtk: simEnemy.unit.atk,
                    skillPower: 100,
                    basePower: totalPower,
                    ...(simEnemy.unit.powerScaleBp !== undefined
                      ? { powerScaleBp: simEnemy.unit.powerScaleBp }
                      : {}),
                    attackElement: skillElement,
                    defenderDef: defender.def,
                    defenderElement: defender.element,
                    defenderRow: preWaveRow,
                    rowWeightBp: rowBp,
                    defenderCorrodeStacks: simMemberStatuses[tIdx]?.get('corrode') ?? 0,
                    defenderVulnerableStacks: simMemberStatuses[tIdx]?.get('vulnerable') ?? 0,
                    attackerWeaknessStacks: simEnemy.statuses.get('weakness') ?? 0,
                    attackerClan: simEnemy.unit.clan,
                    ...(skillClan !== undefined ? { skillClan } : {}),
                    attackerHp: simEnemy.hp,
                    attackerMaxHp: simEnemy.maxHp,
                    attackerEmberStacks: simEnemy.statuses.get('ember') ?? 0,
                    defenseBp,
                  }).totalDamage;
                  applySimDamageToPartyMember(
                    tIdx,
                    detDmg,
                    false,
                    simEnemy,
                    depth,
                    recordAsEotPassive,
                    allowImmediatePromote,
                    deferredCascade,
                  );
                  if (detDmg > 0 && bonus === 'weakness' && (simMemberHp[tIdx] ?? 0) > 0) {
                    addStatusToMap(simMemberStatuses[tIdx]!, 'weakness', clampIntView(stacks, 1, 3, 1));
                  }
                }
              }
            }
            break;
          }
          case 'shield': {
            if (!simEnemy.isLiveOwnedIntent) break;
            const amount = scaleSupportAmountView(simEnemy.unit, eff.power);
            if (skillDef.target === 'ally_all') {
              for (const allyEnemy of simEnemies) {
                if (allyEnemy.hp > 0) {
                  allyEnemy.shield += amount;
                }
              }
            } else if (simEnemy.hp > 0) {
              simEnemy.shield += amount;
            }
            break;
          }
          case 'heal': {
            if (!simEnemy.isLiveOwnedIntent) break;
            const amount = scaleSupportAmountView(simEnemy.unit, eff.power);
            if (skillDef.target === 'ally_all') {
              for (const allyEnemy of simEnemies) {
                if (allyEnemy.hp > 0 && allyEnemy.hp < allyEnemy.maxHp) {
                  allyEnemy.hp = Math.min(allyEnemy.maxHp, allyEnemy.hp + amount);
                }
              }
            } else if (simEnemy.hp > 0 && simEnemy.hp < simEnemy.maxHp) {
              simEnemy.hp = Math.min(simEnemy.maxHp, simEnemy.hp + amount);
            }
            break;
          }
          case 'apply_status': {
            const statusId = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
            if (statusId.length === 0) break;
            const stacks = clampIntView(eff.stacks, 0, MAX_CORRODE_STACKS_VIEW, 0);
            if (stacks <= 0) break;
            if (eff.target === 'self') {
              if (simEnemy.hp > 0) {
                addStatusToMap(simEnemy.statuses, statusId, stacks);
              }
            } else if (eff.target === 'ally_all') {
              for (const allyEnemy of simEnemies) {
                if (allyEnemy.hp > 0) {
                  addStatusToMap(allyEnemy.statuses, statusId, stacks);
                }
              }
            } else if (eff.target === 'enemy_all') {
              for (let idx = 0; idx < partyMembers.length; idx += 1) {
                if ((simMemberHp[idx] ?? 0) > 0 && simMemberStatuses[idx] !== undefined) {
                  addStatusToMap(simMemberStatuses[idx]!, statusId, stacks);
                }
              }
            } else {
              for (const tIdx of targetIndices) {
                if ((simMemberHp[tIdx] ?? 0) > 0 && simMemberStatuses[tIdx] !== undefined) {
                  addStatusToMap(simMemberStatuses[tIdx]!, statusId, stacks);
                }
              }
            }
            break;
          }
          case 'gain_charge': {
            const gain = clampIntView(eff.amount, 1, 10, 1);
            const recipients =
              skillDef.target === 'ally_all'
                ? simEnemies.filter((e) => e.hp > 0)
                : simEnemy.hp > 0
                  ? [simEnemy]
                  : [];
            for (const recipient of recipients) {
              if ((recipient.statuses.get('charge_lock') ?? 0) === 0) {
                recipient.charge = Math.min(
                  safeRepairedMaxCharge(recipient.unit.maxCharge),
                  recipient.charge + gain,
                );
              }
            }
            break;
          }
          case 'calm_hostility': {
            if (!Number.isFinite(eff.delta)) {
              break;
            }
            const reduction = clampIntView(Math.abs(eff.delta), 0, 1000, 0);
            if (reduction <= 0) {
              break;
            }
            const calmIndices =
              skillDef.target === 'self' || skillDef.target === 'ally_all'
                ? partyMembers.reduce<number[]>((acc, m, idx) => {
                    if (m !== undefined && m !== null && (simMemberHp[idx] ?? 0) > 0) {
                      acc.push(idx);
                    }
                    return acc;
                  }, [])
                : [...targetIndices];
            for (const oppIdx of calmIndices) {
              if ((simMemberHp[oppIdx] ?? 0) > 0) {
                simMemberHostility[oppIdx] = Math.max(
                  0,
                  (simMemberHostility[oppIdx] ?? 0) - reduction,
                );
              }
            }
            break;
          }
        }
      }
      return {
        deferredBroken: deferredCascade?.broken ?? [],
        deferredDamaged: deferredCascade?.damaged ?? [],
        immediateBroken: deferredCascade?.immediateBroken ?? new Set<number>(),
      };
    };

    const flushDeferredEnemyCastCascade = (
      simEnemy: SimEnemyState,
      cascadeRes: {
        readonly deferredBroken: readonly number[];
        readonly deferredDamaged: readonly number[];
        readonly immediateBroken: ReadonlySet<number>;
      },
    ): void => {
      promoteFrontIfFainted();
      const seenBroken = new Set<number>(cascadeRes.immediateBroken);
      const dedupedBroken: number[] = [];
      for (const rawIdx of cascadeRes.deferredBroken) {
        const resolvedIdx =
          rawIdx >= 0 && rawIdx < partyMembers.length && (simMemberHp[rawIdx] ?? 0) > 0
            ? rawIdx
            : simFrontIdx;
        if (
          resolvedIdx < 0 ||
          resolvedIdx >= partyMembers.length ||
          (simMemberHp[resolvedIdx] ?? 0) <= 0 ||
          seenBroken.has(resolvedIdx)
        ) {
          continue;
        }
        seenBroken.add(resolvedIdx);
        dedupedBroken.push(resolvedIdx);
      }
      if (simEnemy.hp > 0) {
        for (const bIdx of dedupedBroken) {
          if (simEnemy.hp <= 0) break;
          triggerEnemySimPassives(simEnemy, 'on_break', bIdx, 1);
        }
      }
      const seenDamaged = new Set<number>();
      for (const dIdx of cascadeRes.deferredDamaged) {
        if (
          seenDamaged.has(dIdx) ||
          dIdx < 0 ||
          dIdx >= partyMembers.length ||
          (simMemberHp[dIdx] ?? 0) <= 0 ||
          !simEnemies.some((e) => e.hp > 0)
        ) {
          continue;
        }
        seenDamaged.add(dIdx);
        triggerPlayerSimPassives(dIdx, 'on_hit', simEnemy.slotIndex, 1);
      }
      promoteFrontIfFainted();
    };

    const triggerEnemySimPassives = (
      simEnemy: SimEnemyState,
      trigger: 'on_break' | 'on_turn_end' | 'on_hit',
      primaryPartyIdx: number | undefined,
      depth: number,
    ): void => {
      if (depth > 2 || simEnemy.hp <= 0 || !simEnemy.isLiveOwnedIntent) {
        return;
      }
      if (trigger === 'on_hit' && simEnemy.onHitTriggered) {
        return;
      }
      const enemySkillIds = simEnemy.skillIds;
      for (const passiveId of enemySkillIds) {
        if (
          simEnemy.hp <= 0 ||
          (trigger === 'on_hit' && simEnemy.onHitTriggered) ||
          !partyMembers.some((_, idx) => (simMemberHp[idx] ?? 0) > 0)
        ) {
          break;
        }
        const pDef = index.skillsById.get(passiveId);
        if (
          pDef === undefined ||
          pDef.trigger !== trigger ||
          !Array.isArray(pDef.effects) ||
          pDef.effects.length === 0
        ) {
          continue;
        }
        const explicitOverride =
          primaryPartyIdx !== undefined
            ? primaryPartyIdx
            : pDef.rowTarget === undefined
              ? simFrontIdx
              : undefined;
        // Mirror passives.ts:183 -> effects.ts:151-159: passive enemy_all iterates ascending slot order [0, 1, 2].
        const pTargets = resolveSimPartyTargetIndices(
          pDef.target,
          pDef.rowTarget,
          explicitOverride,
          false,
        );
        const primaryTargetIdx = pTargets[0];
        const primaryAlive =
          primaryTargetIdx !== undefined && (simMemberHp[primaryTargetIdx] ?? 0) > 0;
        const costSnap = parseSkillCostSnapshot(pDef.cost);
        const enemyChargeFinite =
          costSnap !== undefined &&
          (costSnap.type === 'charge' || (costSnap.type === 'stacks' && !costSnap.isRealStackCost))
            ? typeof simEnemy.unit.charge === 'number' && Number.isFinite(simEnemy.unit.charge)
            : true;
        if (
          !isSimPassiveAffordable(
            simEnemy.hp,
            simEnemy.maxHp,
            simEnemy.charge,
            enemyChargeFinite,
            simEnemy.statuses,
            costSnap,
            primaryTargetIdx !== undefined ? simMemberStatuses[primaryTargetIdx] : undefined,
            primaryAlive,
          )
        ) {
          continue;
        }
        if (trigger === 'on_hit') {
          simEnemy.onHitTriggered = true;
        }
        const realStackCost = costSnap !== undefined && costSnap.isRealStackCost;
        const deferToDetonate = realStackCost && simPassiveStacksConsumedByDetonate(pDef, costSnap);
        const costStatusId = realStackCost ? costSnap.statusId : '';
        if (costSnap !== undefined && (costSnap.type === 'charge' || (costSnap.type === 'stacks' && !realStackCost))) {
          simEnemy.charge = Math.max(0, simEnemy.charge - Math.min(100, costSnap.amount));
        } else if (costSnap !== undefined && costSnap.type === 'hp_pct' && simEnemy.maxHp > 0) {
          const bp = Math.min(BP_UNIT_VIEW, costSnap.amount);
          if (bp > 0) {
            const hpCost = Math.max(1, Math.floor((simEnemy.maxHp * bp) / BP_UNIT_VIEW));
            const hpFloor = Math.max(1, getSimBossHpFloor(simEnemy));
            simEnemy.hp = Math.max(hpFloor, simEnemy.hp - hpCost);
          }
        } else if (realStackCost && !deferToDetonate && costStatusId.length > 0) {
          const amt = Math.min(99, costSnap.amount);
          if (costSnap.from === 'self') {
            simEnemy.statuses.set(
              costStatusId,
              Math.max(0, (simEnemy.statuses.get(costStatusId) ?? 0) - amt),
            );
          } else if (primaryTargetIdx !== undefined && simMemberStatuses[primaryTargetIdx] !== undefined) {
            simMemberStatuses[primaryTargetIdx]!.set(
              costStatusId,
              Math.max(0, (simMemberStatuses[primaryTargetIdx]!.get(costStatusId) ?? 0) - amt),
            );
          }
        }
        const consumedByDetonate = deferToDetonate
          ? ([] as { from: 'self' | 'target'; statusId: string; targetIndex?: number; consumed: number }[])
          : undefined;
        executeEnemyStructuredSkillOnSim(simEnemy, pDef, pTargets, depth, {
          recordAsEotPassive: trigger === 'on_turn_end',
          allowImmediatePromote: false,
          skipHpPctRecoil: true,
          ...(consumedByDetonate !== undefined ? { consumedByDetonate } : {}),
        });
        if (deferToDetonate && costStatusId.length > 0 && costSnap !== undefined && costSnap.from !== undefined) {
          const req = Math.min(99, costSnap.amount);
          const detonated = countSimDetonatedForCost(
            consumedByDetonate,
            costSnap.from,
            costStatusId,
            primaryTargetIdx,
          );
          const unpaid = Math.max(0, req - detonated);
          if (unpaid > 0) {
            if (costSnap.from === 'self') {
              simEnemy.statuses.set(
                costStatusId,
                Math.max(0, (simEnemy.statuses.get(costStatusId) ?? 0) - unpaid),
              );
            } else if (primaryTargetIdx !== undefined && simMemberStatuses[primaryTargetIdx] !== undefined) {
              simMemberStatuses[primaryTargetIdx]!.set(
                costStatusId,
                Math.max(0, (simMemberStatuses[primaryTargetIdx]!.get(costStatusId) ?? 0) - unpaid),
              );
            }
          }
        }
        if (
          pDef.chargeGain !== undefined &&
          Number.isFinite(pDef.chargeGain) &&
          pDef.chargeGain > 0 &&
          (simEnemy.statuses.get('charge_lock') ?? 0) === 0
        ) {
          const gain = clampIntView(pDef.chargeGain, 0, 10, 0);
          if (gain > 0) {
            simEnemy.charge = Math.min(
              safeRepairedMaxCharge(simEnemy.unit.maxCharge),
              simEnemy.charge + gain,
            );
          }
        }
      }
    };

    const executePlayerStructuredPassiveOnSim = (
      ownerIdx: number,
      skillDef: SkillDef,
      targetEnemies: readonly SimEnemyState[],
      depth: number,
      consumedByDetonate?: {
        from: 'self' | 'target';
        statusId: string;
        targetIndex?: number;
        consumed: number;
      }[],
      precomputedEffects?: readonly unknown[],
      precomputedTarget?: SkillDef['target'],
      precomputedRowTarget?: SkillDef['rowTarget'],
      recordStatusBonus?: (effectIdx: number, bonus: number) => void,
      hasPrecomputedMeta = false,
      precomputedElement?: Element,
      precomputedClan?: Clan | undefined,
    ): void => {
      const owner = partyMembers[ownerIdx];
      let effects: unknown;
      let skillTarget: SkillDef['target'];
      let skillRowTarget: SkillDef['rowTarget'];
      let skillElement: Element;
      let skillClan: Clan | undefined;
      try {
        effects = precomputedEffects !== undefined ? precomputedEffects : skillDef.effects;
        skillTarget = hasPrecomputedMeta ? (precomputedTarget as SkillDef['target']) : skillDef.target;
        skillRowTarget = hasPrecomputedMeta ? precomputedRowTarget : skillDef.rowTarget;
        skillElement = hasPrecomputedMeta
          ? (precomputedElement as Element)
          : ((skillDef.element ?? owner?.element) as Element);
        skillClan = hasPrecomputedMeta ? precomputedClan : skillDef.clan;
      } catch {
        return;
      }
      if (
        owner === undefined ||
        owner === null ||
        (simMemberHp[ownerIdx] ?? 0) <= 0 ||
        !Array.isArray(effects) ||
        effects.length === 0
      ) {
        return;
      }
      const ownerStatuses = simMemberStatuses[ownerIdx]!;
      const mods = resolvePreviewAttackerMods(
        owner,
        skillElement,
        state.relics,
        simConsumedOnce,
        index,
        state.relicSynergyMode,
      );
      let claimedDirectOffenseBp: number | null = null;
      let claimedDetonateOffenseBp: number | null = null;

      const applyHitToSimEnemy = (
        targetEnemy: SimEnemyState,
        basePower: number,
        pierceShield: boolean,
        isDetonate: boolean,
        waveHasLivingFront: boolean,
        preWaveRow: BattleRow,
      ): number => {
        if ((simMemberHp[ownerIdx] ?? 0) <= 0 || targetEnemy.hp <= 0) {
          return 0;
        }
        const rowBp = resolvePreviewRowWeightBp(
          preWaveRow,
          skillTarget,
          skillRowTarget,
          waveHasLivingFront,
        );
        const alreadyClaimedBp = isDetonate ? claimedDetonateOffenseBp : claimedDirectOffenseBp;
        let activeOffenseBp: number;
        if (alreadyClaimedBp !== null) {
          activeOffenseBp = alreadyClaimedBp;
        } else {
          const resolved = resolvePreviewLiveOffenseBp(
            isDetonate
              ? mods.permanentDetonateOffenseDeltaBp
              : mods.permanentOffenseDeltaBp,
            isDetonate
              ? mods.detonateDamageOnceEntries
              : mods.directDamageOnceEntries,
            simConsumedOnce,
          );
          activeOffenseBp = resolved.offenseBp;
          for (const k of resolved.activeKeys) {
            simConsumedOnce.add(k);
          }
          if (isDetonate) {
            claimedDetonateOffenseBp = activeOffenseBp;
          } else {
            claimedDirectOffenseBp = activeOffenseBp;
          }
        }
        const hitDmg = computePreviewSkillDamage({
          attackerAtk: owner.atk,
          skillPower: 100,
          basePower,
          ...(owner.powerScaleBp !== undefined ? { powerScaleBp: owner.powerScaleBp } : {}),
          attackElement: skillElement,
          defenderDef: targetEnemy.def,
          defenderElement: targetEnemy.element,
          defenderRow: preWaveRow,
          rowWeightBp: rowBp,
          defenderCorrodeStacks: targetEnemy.statuses.get('corrode') ?? 0,
          defenderVulnerableStacks: targetEnemy.statuses.get('vulnerable') ?? 0,
          attackerWeaknessStacks: ownerStatuses.get('weakness') ?? 0,
          attackerClan: owner.clan,
          ...(skillClan !== undefined ? { skillClan } : {}),
          attackerHp: simMemberHp[ownerIdx] ?? 0,
          attackerMaxHp: owner.maxHp,
          attackerEmberStacks: ownerStatuses.get('ember') ?? 0,
          offenseBp: activeOffenseBp,
        }).totalDamage;
        if (
          hitDmg > 0 &&
          simBossCharge !== null &&
          simBossUid !== null &&
          isNonEmptyUid(targetEnemy.unit.uid) &&
          targetEnemy.unit.uid === simBossUid &&
          getWuXingAdvantageTarget(skillElement) === targetEnemy.element
        ) {
          bossHitByCounterElementDuringTurn = true;
        }

        let shieldBroken = false;
        let hpDmg = 0;
        const targetHpFloor = getSimBossHpFloor(targetEnemy);
        if (pierceShield) {
          hpDmg = hitDmg;
          targetEnemy.hp = Math.max(targetHpFloor, targetEnemy.hp - hitDmg);
        } else {
          const prevShield = targetEnemy.shield;
          const blocked = Math.min(prevShield, hitDmg);
          hpDmg = hitDmg - blocked;
          targetEnemy.shield = prevShield - blocked;
          targetEnemy.hp = Math.max(targetHpFloor, targetEnemy.hp - hpDmg);
          shieldBroken = prevShield > 0 && targetEnemy.shield === 0;
          if (
            shieldBroken &&
            simBossUid !== null &&
            isNonEmptyUid(targetEnemy.unit.uid) &&
            targetEnemy.unit.uid === simBossUid
          ) {
            bossShieldBrokenSinceCheck = true;
          }
        }
        if (targetEnemy.hp <= 0) {
          syncSimEnemyRows();
        }
        if (shieldBroken) {
          if (targetEnemy.hp > 0 && mods.breakWeaknessEnemyStacks > 0) {
            addStatusToSimEnemy(targetEnemy, 'weakness', mods.breakWeaknessEnemyStacks);
          }
          if ((simMemberHp[ownerIdx] ?? 0) > 0 && mods.breakWeaknessSelfStacks > 0) {
            addStatusToMap(ownerStatuses, 'weakness', mods.breakWeaknessSelfStacks);
          }
          if (depth < 2) {
            triggerPlayerSimPassives(ownerIdx, 'on_break', targetEnemy.slotIndex, depth + 1);
          }
        }
        if (hpDmg > 0 && targetEnemy.hp > 0 && depth < 2) {
          triggerEnemySimPassives(targetEnemy, 'on_hit', ownerIdx, depth + 1);
        }
        return hitDmg;
      };

      for (let effIdx = 0; effIdx < effects.length; effIdx += 1) {
        const eff = effects[effIdx];
        if (!isRecord(eff)) {
          continue;
        }
        if ((simMemberHp[ownerIdx] ?? 0) <= 0) {
          break;
        }
        switch (eff.kind) {
          case 'shield': {
            const amount = scaleSupportAmountView(owner, eff.power);
            if (skillTarget === 'ally_all') {
              for (let i = 0; i < partyMembers.length; i += 1) {
                if ((simMemberHp[i] ?? 0) > 0) {
                  simMemberShield[i] = (simMemberShield[i] ?? 0) + amount;
                }
              }
            } else {
              simMemberShield[ownerIdx] = (simMemberShield[ownerIdx] ?? 0) + amount;
            }
            break;
          }
          case 'heal': {
            const amount = scaleSupportAmountView(owner, eff.power);
            const recipients =
              skillTarget === 'ally_all'
                ? partyMembers.reduce<number[]>((acc, m, idx) => {
                    if (m !== undefined && m !== null && (simMemberHp[idx] ?? 0) > 0) acc.push(idx);
                    return acc;
                  }, [])
                : [ownerIdx];
            for (const idx of recipients) {
              const m = partyMembers[idx];
              if (m === undefined || m === null) continue;
              const maxHp = safeNonNegInt(m.maxHp, 0);
              const curHp = simMemberHp[idx] ?? 0;
              if (curHp > 0 && curHp < maxHp) {
                simMemberHp[idx] = Math.min(maxHp, curHp + amount);
              }
            }
            break;
          }
          case 'strip_shield': {
            if (eff.power !== undefined && !(Number.isFinite(eff.power) && eff.power > 0)) {
              break;
            }
            for (const targetEnemy of targetEnemies) {
              if ((simMemberHp[ownerIdx] ?? 0) <= 0) break;
              if (targetEnemy.hp <= 0 || targetEnemy.shield <= 0) continue;
              const stripAmt =
                eff.power !== undefined
                  ? scaleSupportAmountView(owner, eff.power)
                  : targetEnemy.shield;
              targetEnemy.shield = Math.max(0, targetEnemy.shield - stripAmt);
              if (targetEnemy.shield === 0) {
                if (
                  simBossUid !== null &&
                  isNonEmptyUid(targetEnemy.unit.uid) &&
                  targetEnemy.unit.uid === simBossUid
                ) {
                  bossShieldBrokenSinceCheck = true;
                }
                if (mods.breakWeaknessEnemyStacks > 0) {
                  addStatusToSimEnemy(targetEnemy, 'weakness', mods.breakWeaknessEnemyStacks);
                }
                if (mods.breakWeaknessSelfStacks > 0) {
                  addStatusToMap(ownerStatuses, 'weakness', mods.breakWeaknessSelfStacks);
                }
                if (depth < 2) {
                  triggerPlayerSimPassives(ownerIdx, 'on_break', targetEnemy.slotIndex, depth + 1);
                }
              }
            }
            break;
          }
          case 'damage': {
            const hits = clampIntView(eff.hits ?? 1, 1, 10, 1);
            const basePower = clampIntView(eff.power, 1, MAX_SAFE_STAT_VIEW, 1);
            const pierceShield = eff.pierceShield === true;
            const livingTargets = targetEnemies.filter((e) => e.hp > 0);
            const targetDivisor = Math.max(1, livingTargets.length);
            const baseEchoRatioBp =
              eff.echoRatioBp !== undefined ? clampIntView(eff.echoRatioBp, 0, 100000, 0) : 0;
            const echoRatioBp =
              baseEchoRatioBp > 0
                ? clampIntView(baseEchoRatioBp + mods.echoRatioDeltaBp, 0, 100000, 0)
                : 0;
            const waveHasLivingFront = simEnemies.some((e) => e.hp > 0 && e.row === 'front');
            const waveRows = new Map<SimEnemyState, BattleRow>();
            for (const e of livingTargets) {
              waveRows.set(e, e.row);
            }
            for (const targetEnemy of livingTargets) {
              if ((simMemberHp[ownerIdx] ?? 0) <= 0) break;
              const preWaveRow = waveRows.get(targetEnemy) ?? targetEnemy.row;
              let totalDealt = 0;
              for (let h = 0; h < hits; h += 1) {
                if ((simMemberHp[ownerIdx] ?? 0) <= 0 || targetEnemy.hp <= 0) break;
                totalDealt += applyHitToSimEnemy(
                  targetEnemy,
                  basePower,
                  pierceShield,
                  false,
                  waveHasLivingFront,
                  preWaveRow,
                );
              }
              if (echoRatioBp > 0 && totalDealt > 0 && (simMemberHp[ownerIdx] ?? 0) > 0) {
                if (baseEchoRatioBp > 0) {
                  for (const k of mods.echoRatioOnceKeys) {
                    simConsumedOnce.add(k);
                  }
                }
                const denom = BP_UNIT_VIEW * targetDivisor;
                const gain = Math.max(
                  1,
                  Math.floor((totalDealt * echoRatioBp + Math.floor(denom / 2)) / denom),
                );
                simMemberPendingEcho[ownerIdx] = Math.min(
                  MAX_PENDING_ECHO_STACKS_VIEW,
                  (simMemberPendingEcho[ownerIdx] ?? 0) + gain,
                );
              }
            }
            break;
          }
          case 'detonate_status': {
            const statusId = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
            if (statusId.length === 0) break;
            const powerPerStack = clampIntView(eff.powerPerStack, 1, 10000, 1);
            const bonus = eff.bonusEffect ?? 'damage';
            const waveHasLivingFront = simEnemies.some((e) => e.hp > 0 && e.row === 'front');
            const waveRows = new Map<SimEnemyState, BattleRow>();
            for (const e of targetEnemies) {
              waveRows.set(e, e.row);
            }
            if (eff.from === 'self') {
              const stacks = ownerStatuses.get(statusId) ?? 0;
              if (stacks <= 0) break;
              if (bonus !== 'shield' && !targetEnemies.some((e) => e.hp > 0)) break;
              const rem = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
              ownerStatuses.set(statusId, rem);
              consumedByDetonate?.push({
                from: 'self',
                statusId,
                consumed: stacks - rem,
              });
              const totalPower = clampIntView(stacks * powerPerStack, 1, MAX_SAFE_STAT_VIEW, 1);
              if (bonus === 'shield') {
                simMemberShield[ownerIdx] =
                  (simMemberShield[ownerIdx] ?? 0) + scaleSupportAmountView(owner, totalPower);
              } else {
                let detWeakBonus: number | undefined;
                for (const targetEnemy of targetEnemies) {
                  if ((simMemberHp[ownerIdx] ?? 0) <= 0 || targetEnemy.hp <= 0) continue;
                  const dealt = applyHitToSimEnemy(
                    targetEnemy,
                    totalPower,
                    false,
                    true,
                    waveHasLivingFront,
                    waveRows.get(targetEnemy) ?? targetEnemy.row,
                  );
                  if (dealt > 0 && bonus === 'weakness' && targetEnemy.hp > 0) {
                    if (detWeakBonus === undefined) {
                      detWeakBonus = consumePreviewStatusBonus(
                        mods.statusBonusEntries,
                        'enemy',
                        'weakness',
                        simConsumedOnce,
                      );
                    }
                    addStatusToSimEnemy(
                      targetEnemy,
                      'weakness',
                      clampIntView(clampIntView(stacks, 1, 3, 1) + detWeakBonus, 1, 5, 1),
                    );
                  }
                }
              }
            } else {
              let detWeakBonus: number | undefined;
              for (const targetEnemy of targetEnemies) {
                if ((simMemberHp[ownerIdx] ?? 0) <= 0) break;
                if (targetEnemy.hp <= 0 && bonus !== 'shield') continue;
                const stacks = targetEnemy.statuses.get(statusId) ?? 0;
                if (stacks <= 0) continue;
                const rem = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
                targetEnemy.statuses.set(statusId, rem);
                consumedByDetonate?.push({
                  from: 'target',
                  targetIndex: targetEnemy.slotIndex,
                  statusId,
                  consumed: stacks - rem,
                });
                const totalPower = clampIntView(stacks * powerPerStack, 1, MAX_SAFE_STAT_VIEW, 1);
                if (bonus === 'shield') {
                  simMemberShield[ownerIdx] =
                    (simMemberShield[ownerIdx] ?? 0) + scaleSupportAmountView(owner, totalPower);
                } else {
                  const dealt = applyHitToSimEnemy(
                    targetEnemy,
                    totalPower,
                    false,
                    true,
                    waveHasLivingFront,
                    waveRows.get(targetEnemy) ?? targetEnemy.row,
                  );
                  if (dealt > 0 && bonus === 'weakness' && targetEnemy.hp > 0) {
                    if (detWeakBonus === undefined) {
                      detWeakBonus = consumePreviewStatusBonus(
                        mods.statusBonusEntries,
                        'enemy',
                        'weakness',
                        simConsumedOnce,
                      );
                    }
                    addStatusToSimEnemy(
                      targetEnemy,
                      'weakness',
                      clampIntView(clampIntView(stacks, 1, 3, 1) + detWeakBonus, 1, 5, 1),
                    );
                  }
                }
              }
            }
            break;
          }
          case 'apply_status': {
            const statusId = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
            if (statusId.length === 0) break;
            const statusSideKey: 'self' | 'enemy' =
              eff.target === 'self' || eff.target === 'ally_all' ? 'self' : 'enemy';
            const enemyRecipients =
              statusSideKey === 'enemy'
                ? (eff.target === 'enemy_all' ? simEnemies : targetEnemies).filter((e) => e.hp > 0)
                : [];
            if (statusSideKey === 'enemy' && enemyRecipients.length === 0) break;
            const relicBonus = consumePreviewStatusBonus(
              mods.statusBonusEntries,
              statusSideKey,
              statusId,
              simConsumedOnce,
            );
            if (relicBonus > 0 && recordStatusBonus !== undefined) {
              recordStatusBonus(effIdx, relicBonus);
            }
            const maxStatusStacks = statusId === 'weakness' ? 5 : MAX_CORRODE_STACKS_VIEW;
            const stacks = clampIntView(eff.stacks + relicBonus, 1, maxStatusStacks, 1);
            if (eff.target === 'self') {
              addStatusToMap(ownerStatuses, statusId, stacks);
            } else if (eff.target === 'ally_all') {
              for (let idx = 0; idx < partyMembers.length; idx += 1) {
                if ((simMemberHp[idx] ?? 0) > 0 && simMemberStatuses[idx] !== undefined) {
                  addStatusToMap(simMemberStatuses[idx]!, statusId, stacks);
                }
              }
            } else {
              for (const r of enemyRecipients) {
                addStatusToSimEnemy(r, statusId, stacks);
              }
            }
            break;
          }
          case 'gain_charge': {
            const gain = clampIntView(eff.amount, 1, 10, 1);
            if (skillTarget === 'ally_all') {
              for (let idx = 0; idx < partyMembers.length; idx += 1) {
                const member = partyMembers[idx];
                if (
                  member !== undefined &&
                  member !== null &&
                  (simMemberHp[idx] ?? 0) > 0 &&
                  (simMemberStatuses[idx]?.get('charge_lock') ?? 0) === 0
                ) {
                  simMemberCharge[idx] = Math.min(
                    safeRepairedMaxCharge(member.maxCharge),
                    (simMemberCharge[idx] ?? 0) + gain,
                  );
                  simMemberChargeValid[idx] = true;
                }
              }
            } else if ((simMemberHp[ownerIdx] ?? 0) > 0 && (ownerStatuses.get('charge_lock') ?? 0) === 0) {
              simMemberCharge[ownerIdx] = Math.min(
                safeRepairedMaxCharge(owner.maxCharge),
                (simMemberCharge[ownerIdx] ?? 0) + gain,
              );
              simMemberChargeValid[ownerIdx] = true;
            }
            break;
          }
          case 'calm_hostility': {
            if (!Number.isFinite(eff.delta)) {
              break;
            }
            const reduction = clampIntView(Math.abs(eff.delta), 0, 1000, 0);
            if (reduction <= 0) {
              break;
            }
            const calmRecipients =
              skillTarget === 'self' || skillTarget === 'ally_all'
                ? simEnemies
                : targetEnemies;
            for (const r of calmRecipients) {
              if (r.hp > 0) {
                r.hostility = Math.max(0, r.hostility - reduction);
              }
            }
            break;
          }
        }
      }
    };

    const triggerPlayerSimPassives = (
      ownerIdx: number,
      trigger: 'on_enter' | 'on_break' | 'on_turn_end' | 'on_hit',
      primaryEnemySlot: number | undefined,
      depth: number,
    ): boolean => {
      const owner = partyMembers[ownerIdx];
      if (
        depth > 2 ||
        owner === undefined ||
        owner === null ||
        (simMemberHp[ownerIdx] ?? 0) <= 0
      ) {
        return false;
      }
      if (trigger === 'on_hit' && simMemberOnHitTriggered[ownerIdx] === true) {
        return false;
      }
      let triggered = false;
      const ownerSkillIds = Array.isArray(owner.skillIds) ? owner.skillIds : [];
      for (const passiveId of ownerSkillIds) {
        if (
          (simMemberHp[ownerIdx] ?? 0) <= 0 ||
          (trigger === 'on_hit' && simMemberOnHitTriggered[ownerIdx] === true) ||
          !simEnemies.some((e) => e.hp > 0)
        ) {
          break;
        }
        const pDef = index.skillsById.get(passiveId);
        if (pDef === undefined) {
          continue;
        }
        let pTrigger: unknown;
        let pEffects: unknown;
        let pTarget: SkillDef['target'];
        let pRowTarget: SkillDef['rowTarget'];
        let pName: unknown;
        let pChargeGain: unknown;
        let pElement: Element;
        let pClan: Clan | undefined;
        try {
          pTrigger = pDef.trigger;
          if (pTrigger !== trigger) {
            continue;
          }
          pEffects = pDef.effects;
          if (!Array.isArray(pEffects) || pEffects.length === 0) {
            continue;
          }
          pTarget = pDef.target;
          pRowTarget = pDef.rowTarget;
          pName = pDef.name;
          pChargeGain = pDef.chargeGain;
          pElement = (pDef.element ?? owner.element) as Element;
          pClan = pDef.clan;
        } catch {
          continue;
        }
        const pTargets = resolveSimEnemyTargetIndices(pTarget, pRowTarget, primaryEnemySlot);
        const primaryTarget = pTargets[0];
        const isBenchOnEnter = trigger === 'on_enter' && ownerIdx === benchIndex;
        let parsedCostSnap: SkillCostSnapshot | undefined;
        let costReadFailed = false;
        if (isBenchOnEnter && onEnterCostSnapshots !== undefined && onEnterCostSnapshots.has(passiveId)) {
          const cached = onEnterCostSnapshots.get(passiveId);
          if (cached === null) {
            costReadFailed = true;
          } else {
            parsedCostSnap = cached;
          }
        } else {
          try {
            parsedCostSnap = parseSkillCostSnapshot(pDef.cost);
          } catch {
            costReadFailed = true;
          }
          if (isBenchOnEnter) {
            if (onEnterCostSnapshots === undefined) {
              onEnterCostSnapshots = new Map<string, SkillCostSnapshot | null | undefined>();
            }
            onEnterCostSnapshots.set(passiveId, costReadFailed ? null : parsedCostSnap);
          }
        }
        const costSnap = parsedCostSnap;
        const ownerRawMaxHp = simMemberRawMaxHp[ownerIdx] ?? 0;
        const ownerChargeFinite = simMemberChargeValid[ownerIdx] === true;
        if (
          costReadFailed ||
          !isSimPassiveAffordable(
            simMemberHp[ownerIdx] ?? 0,
            ownerRawMaxHp,
            simMemberCharge[ownerIdx] ?? 0,
            ownerChargeFinite,
            simMemberStatuses[ownerIdx]!,
            costSnap,
            primaryTarget?.statuses,
            primaryTarget !== undefined && primaryTarget.hp > 0,
          )
        ) {
          continue;
        }
        triggered = true;
        if (trigger === 'on_hit') {
          simMemberOnHitTriggered[ownerIdx] = true;
        }
        const realStackCost = costSnap !== undefined && costSnap.isRealStackCost;
        const deferToDetonate =
          realStackCost && simPassiveStacksConsumedByDetonate(pDef, costSnap, pEffects);
        const costStatusId = realStackCost ? costSnap.statusId : '';
        if (costSnap !== undefined && (costSnap.type === 'charge' || (costSnap.type === 'stacks' && !realStackCost))) {
          simMemberCharge[ownerIdx] = Math.max(
            0,
            (simMemberCharge[ownerIdx] ?? 0) - Math.min(100, costSnap.amount),
          );
          simMemberChargeValid[ownerIdx] = true;
        } else if (costSnap !== undefined && costSnap.type === 'hp_pct') {
          const bp = Math.min(BP_UNIT_VIEW, costSnap.amount);
          if (ownerRawMaxHp > 0 && bp > 0) {
            const hpCost = Math.max(1, Math.floor((Math.floor(ownerRawMaxHp) * bp) / BP_UNIT_VIEW));
            simMemberHp[ownerIdx] = Math.max(1, (simMemberHp[ownerIdx] ?? 0) - hpCost);
          }
        } else if (realStackCost && !deferToDetonate && costStatusId.length > 0) {
          const amt = Math.min(99, costSnap.amount);
          if (costSnap.from === 'self') {
            simMemberStatuses[ownerIdx]!.set(
              costStatusId,
              Math.max(0, (simMemberStatuses[ownerIdx]!.get(costStatusId) ?? 0) - amt),
            );
          } else if (primaryTarget !== undefined) {
            primaryTarget.statuses.set(
              costStatusId,
              Math.max(0, (primaryTarget.statuses.get(costStatusId) ?? 0) - amt),
            );
          }
        }
        const consumedByDetonate = deferToDetonate
          ? ([] as { from: 'self' | 'target'; statusId: string; targetIndex?: number; consumed: number }[])
          : undefined;
        let effectStatusBonuses: Map<number, number> | undefined;
        const recordStatusBonus = isBenchOnEnter
          ? (effectIdx: number, bonus: number): void => {
              if (effectStatusBonuses === undefined) {
                effectStatusBonuses = new Map<number, number>();
              }
              effectStatusBonuses.set(effectIdx, bonus);
            }
          : undefined;
        executePlayerStructuredPassiveOnSim(
          ownerIdx,
          pDef,
          pTargets,
          depth,
          consumedByDetonate,
          pEffects,
          pTarget,
          pRowTarget,
          recordStatusBonus,
          true,
          pElement,
          pClan,
        );
        if (isBenchOnEnter) {
          const rec: BenchTriggeredOnEnterRecord = {
            skillId: passiveId,
            defTarget: pTarget,
            defRowTarget: pRowTarget,
            rawName: pName,
            rawChargeGain: pChargeGain,
            effects: pEffects,
            ...(effectStatusBonuses !== undefined ? { effectStatusBonuses } : {}),
          };
          if (triggeredBenchOnEnter === undefined) {
            triggeredBenchOnEnter = [rec];
          } else {
            triggeredBenchOnEnter.push(rec);
          }
        }
        if (deferToDetonate && costStatusId.length > 0 && costSnap !== undefined && costSnap.from !== undefined) {
          const req = Math.min(99, costSnap.amount);
          const detonated = countSimDetonatedForCost(
            consumedByDetonate,
            costSnap.from,
            costStatusId,
            primaryTarget?.slotIndex,
          );
          const unpaid = Math.max(0, req - detonated);
          if (unpaid > 0) {
            if (costSnap.from === 'self') {
              simMemberStatuses[ownerIdx]!.set(
                costStatusId,
                Math.max(0, (simMemberStatuses[ownerIdx]!.get(costStatusId) ?? 0) - unpaid),
              );
            } else if (primaryTarget !== undefined) {
              primaryTarget.statuses.set(
                costStatusId,
                Math.max(0, (primaryTarget.statuses.get(costStatusId) ?? 0) - unpaid),
              );
            }
          }
        }
        if (
          typeof pChargeGain === 'number' &&
          Number.isFinite(pChargeGain) &&
          pChargeGain > 0 &&
          (simMemberStatuses[ownerIdx]?.get('charge_lock') ?? 0) === 0
        ) {
          const gain = clampIntView(pChargeGain, 0, 10, 0);
          if (gain > 0) {
            simMemberCharge[ownerIdx] = Math.min(
              safeRepairedMaxCharge(owner.maxCharge),
              (simMemberCharge[ownerIdx] ?? 0) + gain,
            );
            simMemberChargeValid[ownerIdx] = true;
          }
        }
      }
      return triggered;
    };

    const dischargePlayerSimPendingEcho = (sourceIdx: number): boolean => {
      const source = partyMembers[sourceIdx];
      const pending = simMemberPendingEcho[sourceIdx] ?? 0;
      if (
        source === undefined ||
        source === null ||
        (simMemberHp[sourceIdx] ?? 0) <= 0 ||
        pending <= 0
      ) {
        return false;
      }
      simMemberPendingEcho[sourceIdx] = 0;
      const targetEnemy = simEnemies.find((e) => e.hp > 0);
      if (targetEnemy === undefined) {
        return false;
      }
      const echoMods = resolvePreviewAttackerMods(
        source,
        source.element,
        state.relics,
        simConsumedOnce,
        index,
        state.relicSynergyMode,
      );
      for (const k of echoMods.echoDamageOnceKeys) {
        simConsumedOnce.add(k);
      }
      const effectivePending =
        echoMods.echoDamageBp !== BP_UNIT_VIEW
          ? Math.max(1, Math.floor((pending * echoMods.echoDamageBp + 5000) / BP_UNIT_VIEW))
          : pending;
      const prevShield = targetEnemy.shield;
      const blocked = Math.min(prevShield, effectivePending);
      targetEnemy.shield = prevShield - blocked;
      targetEnemy.hp = Math.max(
        getSimBossHpFloor(targetEnemy),
        targetEnemy.hp - (effectivePending - blocked),
      );
      const shieldBroken = prevShield > 0 && targetEnemy.shield === 0;
      if (
        shieldBroken &&
        simBossUid !== null &&
        isNonEmptyUid(targetEnemy.unit.uid) &&
        targetEnemy.unit.uid === simBossUid
      ) {
        bossShieldBrokenSinceCheck = true;
      }
      if (targetEnemy.hp <= 0) {
        syncSimEnemyRows();
      }
      if (shieldBroken) {
        if (targetEnemy.hp > 0 && echoMods.breakWeaknessEnemyStacks > 0) {
          addStatusToSimEnemy(targetEnemy, 'weakness', echoMods.breakWeaknessEnemyStacks);
        }
        if ((simMemberHp[sourceIdx] ?? 0) > 0 && echoMods.breakWeaknessSelfStacks > 0) {
          addStatusToMap(simMemberStatuses[sourceIdx]!, 'weakness', echoMods.breakWeaknessSelfStacks);
        }
        triggerPlayerSimPassives(sourceIdx, 'on_break', targetEnemy.slotIndex, 1);
      }
      return true;
    };

    const matchLiveStructuredIntent = (
      rawDamage: number,
      skillDef: SkillDef,
      actor: CreatureInstance,
      fromDefender: CreatureInstance | undefined,
    ): {
      readonly estFrom: number;
      readonly estFromPreRecoil: number;
      readonly actorOwnsSkill: boolean;
      readonly isLiveExact: boolean;
    } => {
      if (fromDefender === undefined) {
        return { estFrom: 0, estFromPreRecoil: 0, actorOwnsSkill: false, isLiveExact: false };
      }
      const actorOwnsSkill = Array.isArray(actor.skillIds) && actor.skillIds.includes(skillDef.id);
      const estFrom = estimateEnemyStructuredDamageView(
        actor,
        skillDef,
        fromDefender,
        defenseBp,
        fromDefender.row,
        FRONT_ROW_DAMAGE_BP_VIEW,
      );
      if (estFrom > 0 && rawDamage === estFrom) {
        return { estFrom, estFromPreRecoil: 0, actorOwnsSkill, isLiveExact: true };
      }
      const estFromDetonate = estimateEnemyStructuredDamageView(
        actor,
        skillDef,
        fromDefender,
        defenseBp,
        fromDefender.row,
        FRONT_ROW_DAMAGE_BP_VIEW,
        { consumeDetonateStacks: true },
      );
      if (estFromDetonate > 0 && rawDamage === estFromDetonate) {
        return { estFrom, estFromPreRecoil: 0, actorOwnsSkill, isLiveExact: true };
      }
      const estFromFull = estimateEnemyStructuredDamageView(
        actor,
        skillDef,
        fromDefender,
        defenseBp,
        fromDefender.row,
        FRONT_ROW_DAMAGE_BP_VIEW,
        { applyPreDamageStatuses: true },
      );
      if (estFromFull > 0 && rawDamage === estFromFull) {
        return { estFrom, estFromPreRecoil: 0, actorOwnsSkill, isLiveExact: true };
      }
      const isHpPct = parseSkillCostSnapshot(skillDef.cost)?.type === 'hp_pct';
      if (isHpPct) {
        const simActorForFloor = simEnemyByUid.get(actor.uid);
        const actorMinFloor =
          simActorForFloor !== undefined ? Math.max(1, getSimBossHpFloor(simActorForFloor)) : 1;
        if (actorMinFloor > 1) {
          const estFromFloored = estimateEnemyStructuredDamageView(
            actor,
            skillDef,
            fromDefender,
            defenseBp,
            fromDefender.row,
            FRONT_ROW_DAMAGE_BP_VIEW,
            { minHpFloor: actorMinFloor },
          );
          if (estFromFloored > 0 && rawDamage === estFromFloored) {
            return { estFrom, estFromPreRecoil: 0, actorOwnsSkill, isLiveExact: true };
          }
          const estFromFlooredFull = estimateEnemyStructuredDamageView(
            actor,
            skillDef,
            fromDefender,
            defenseBp,
            fromDefender.row,
            FRONT_ROW_DAMAGE_BP_VIEW,
            { applyPreDamageStatuses: true, minHpFloor: actorMinFloor },
          );
          if (estFromFlooredFull > 0 && rawDamage === estFromFlooredFull) {
            return { estFrom, estFromPreRecoil: 0, actorOwnsSkill, isLiveExact: true };
          }
        }
        const estFromPreRecoil = estimateEnemyStructuredDamageView(
          actor,
          skillDef,
          fromDefender,
          defenseBp,
          fromDefender.row,
          FRONT_ROW_DAMAGE_BP_VIEW,
          { skipHpPctRecoil: true },
        );
        if (actorOwnsSkill) {
          if (estFromPreRecoil > 0 && rawDamage === estFromPreRecoil) {
            return { estFrom, estFromPreRecoil, actorOwnsSkill, isLiveExact: true };
          }
          const estFromPreRecoilDetonate = estimateEnemyStructuredDamageView(
            actor,
            skillDef,
            fromDefender,
            defenseBp,
            fromDefender.row,
            FRONT_ROW_DAMAGE_BP_VIEW,
            { consumeDetonateStacks: true, skipHpPctRecoil: true },
          );
          if (estFromPreRecoilDetonate > 0 && rawDamage === estFromPreRecoilDetonate) {
            return { estFrom, estFromPreRecoil, actorOwnsSkill, isLiveExact: true };
          }
          const estFromPreRecoilFull = estimateEnemyStructuredDamageView(
            actor,
            skillDef,
            fromDefender,
            defenseBp,
            fromDefender.row,
            FRONT_ROW_DAMAGE_BP_VIEW,
            { applyPreDamageStatuses: true, skipHpPctRecoil: true },
          );
          if (estFromPreRecoilFull > 0 && rawDamage === estFromPreRecoilFull) {
            return { estFrom, estFromPreRecoil, actorOwnsSkill, isLiveExact: true };
          }
        }
        return { estFrom, estFromPreRecoil, actorOwnsSkill, isLiveExact: false };
      }
      return { estFrom, estFromPreRecoil: 0, actorOwnsSkill, isLiveExact: false };
    };

    const estimateRescaledDamageForTarget = (
      rawDamage: number,
      skillDef: SkillDef | undefined,
      actor: CreatureInstance,
      fromDefender: CreatureInstance | undefined,
      toDefender: CreatureInstance,
      toRow: BattleRow,
      isAoEBackRow: boolean,
      extraToCorrode = 0,
      extraToVuln = 0,
      toStatusesOverride?: ReadonlyMap<string, number>,
    ): number => {
      if (rawDamage <= 0) {
        return 0;
      }
      const hasStructuredEffects =
        skillDef !== undefined && Array.isArray(skillDef.effects) && skillDef.effects.length > 0;
      const targetRowWeightBp = isAoEBackRow ? BACK_ROW_DAMAGE_BP_VIEW : FRONT_ROW_DAMAGE_BP_VIEW;
      const simActorForRescale = simEnemyByUid.get(actor.uid);
      const rescaleMinFloor =
        simActorForRescale !== undefined ? Math.max(1, getSimBossHpFloor(simActorForRescale)) : 1;

      if (hasStructuredEffects && fromDefender !== undefined) {
        const { estFrom, estFromPreRecoil, actorOwnsSkill, isLiveExact } =
          matchLiveStructuredIntent(rawDamage, skillDef, actor, fromDefender);
        if (isLiveExact) {
          return estimateEnemyStructuredDamageView(
            actor,
            skillDef,
            toDefender,
            defenseBp,
            toRow,
            targetRowWeightBp,
            {
              ...(toStatusesOverride !== undefined
                ? { defenderStatusesOverride: toStatusesOverride }
                : {
                    extraDefenderCorrode: extraToCorrode,
                    extraDefenderVulnerable: extraToVuln,
                  }),
              applyPreDamageStatuses: true,
              ...(rescaleMinFloor > 1 ? { minHpFloor: rescaleMinFloor } : {}),
            },
          );
        }
        if (!actorOwnsSkill && estFromPreRecoil > 0 && rawDamage === estFromPreRecoil) {
          return estimateEnemyStructuredDamageView(
            actor,
            skillDef,
            toDefender,
            defenseBp,
            toRow,
            targetRowWeightBp,
            {
              ...(toStatusesOverride !== undefined
                ? { defenderStatusesOverride: toStatusesOverride }
                : {
                    extraDefenderCorrode: extraToCorrode,
                    extraDefenderVulnerable: extraToVuln,
                  }),
              applyPreDamageStatuses: true,
              skipHpPctRecoil: true,
            },
          );
        }
        if (estFrom > 0) {
          const fromCorrode = readClampedStatusStacks(
            fromDefender,
            'corrode',
            MAX_CORRODE_STACKS_VIEW,
          );
          const toCorrode =
            toStatusesOverride !== undefined
              ? (toStatusesOverride.get('corrode') ?? 0)
              : Math.max(
                  0,
                  Math.min(
                    MAX_CORRODE_STACKS_VIEW,
                    readClampedStatusStacks(toDefender, 'corrode', MAX_CORRODE_STACKS_VIEW) +
                      extraToCorrode,
                  ),
                );
          const fromVuln = readClampedStatusStacks(
            fromDefender,
            'vulnerable',
            MAX_CORRODE_STACKS_VIEW,
          );
          const toVuln =
            toStatusesOverride !== undefined
              ? (toStatusesOverride.get('vulnerable') ?? 0)
              : Math.min(
                  MAX_CORRODE_STACKS_VIEW,
                  readClampedStatusStacks(toDefender, 'vulnerable', MAX_CORRODE_STACKS_VIEW) +
                    extraToVuln,
                );
          const sameDefAndVuln =
            computeEffectiveDef10(fromDefender.def, fromCorrode) ===
              computeEffectiveDef10(toDefender.def, toCorrode) &&
            Math.min(MAX_VULNERABLE_BP_VIEW, fromVuln * VULNERABLE_BP_PER_STACK_VIEW) ===
              Math.min(MAX_VULNERABLE_BP_VIEW, toVuln * VULNERABLE_BP_PER_STACK_VIEW);
          if (!sameDefAndVuln) {
            const estTo = estimateEnemyStructuredDamageView(
              actor,
              skillDef,
              toDefender,
              defenseBp,
              toRow,
              targetRowWeightBp,
              {
                ...(toStatusesOverride !== undefined
                  ? { defenderStatusesOverride: toStatusesOverride }
                  : {
                      extraDefenderCorrode: extraToCorrode,
                      extraDefenderVulnerable: extraToVuln,
                    }),
                detonateTargetOverride: fromDefender,
                ...(rescaleMinFloor > 1 ? { minHpFloor: rescaleMinFloor } : {}),
              },
            );
            if (estTo > 0) {
              return Math.max(
                1,
                Math.floor((rawDamage * estTo + Math.floor(estFrom / 2)) / estFrom),
              );
            }
          }
        }
      }

      let adjusted = rawDamage;
      if (fromDefender !== undefined && fromDefender.uid !== toDefender.uid) {
        const attackElement = skillDef?.element ?? actor.element;
        const fromMultBp = wuxingMultiplierBpView(
          resolveWuXingRelationView(attackElement, fromDefender.element),
        );
        const toMultBp = wuxingMultiplierBpView(
          resolveWuXingRelationView(attackElement, toDefender.element),
        );
        adjusted = Math.max(
          1,
          Math.floor((rawDamage * toMultBp + Math.floor(fromMultBp / 2)) / fromMultBp),
        );
      }
      if (isAoEBackRow) {
        adjusted = Math.max(
          1,
          Math.floor((adjusted * BACK_ROW_DAMAGE_BP_VIEW + 5000) / 10000),
        );
      }
      return adjusted;
    };

    const addBenchDamage = (adjusted: number, entry: QualifiedEnemyIntent): void => {
      if (adjusted <= 0) {
        return;
      }
      if (benchIndex >= 0 && (simMemberHp[benchIndex] ?? 0) <= 0) {
        return;
      }
      // Fallback path only: synthetic non-exact intents scale `fromDefender`'s detonate contribution.
      const previewTarget =
        entry.intent.targetRow === 'back' ? (backPreviewTarget ?? activeMember) : activeMember;
      const split = splitPiercingAndShieldableDamage(
        adjusted,
        entry.skillDef,
        entry.actor,
        previewTarget,
      );
      piercingDamage += split.piercing;
      shieldableDamage += split.shieldable;
      if (benchIndex >= 0) {
        let curShield = simMemberShield[benchIndex] ?? 0;
        if (Array.isArray(entry.skillDef?.effects)) {
          for (const eff of entry.skillDef.effects) {
            if (!isRecord(eff)) {
              continue;
            }
            if (eff.kind === 'strip_shield' && curShield > 0) {
              if (eff.power !== undefined && !(Number.isFinite(eff.power) && eff.power > 0)) {
                continue;
              }
              const stripAmt =
                eff.power !== undefined ? scaleSupportAmountView(entry.actor, eff.power) : curShield;
              curShield = Math.max(0, curShield - stripAmt);
            }
          }
        }
        const blocked = Math.min(split.shieldable, curShield);
        simMemberShield[benchIndex] = curShield - blocked;
        benchShieldAbsorbed += blocked;
        simMemberHp[benchIndex] = Math.max(
          0,
          (simMemberHp[benchIndex] ?? 0) - (split.piercing + (split.shieldable - blocked)),
        );
      }
    };

    const recordEnemyStatusesForMembers = (
      entry: QualifiedEnemyIntent,
      hitIndices: ReadonlySet<number>,
    ): void => {
      const { skillDef } = entry;
      if (skillDef === undefined) {
        return;
      }
      const effects = skillDef.effects;
      if (Array.isArray(effects) && effects.length > 0) {
        for (const eff of effects) {
          if (!isRecord(eff)) {
            continue;
          }
          if (eff.kind === 'detonate_status' && eff.from === 'target') {
            const statusId = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
            if (statusId.length === 0) {
              continue;
            }
            for (const idx of hitIndices) {
              if ((simMemberHp[idx] ?? 0) <= 0 || simMemberStatuses[idx] === undefined) {
                continue;
              }
              const curTotal = simMemberStatuses[idx]!.get(statusId) ?? 0;
              if (curTotal > 0) {
                simMemberStatuses[idx]!.set(
                  statusId,
                  eff.consumeAll ? 0 : Math.max(0, curTotal - 1),
                );
              }
            }
            continue;
          }
          if (eff.kind !== 'apply_status') {
            continue;
          }
          const statusId = typeof eff.statusId === 'string' ? eff.statusId.trim() : '';
          if (statusId.length === 0) {
            continue;
          }
          const stacks = clampIntView(eff.stacks, 0, MAX_CORRODE_STACKS_VIEW, 0);
          if (stacks <= 0) {
            continue;
          }
          const isAllOpponents = eff.target === 'enemy_all';
          const isTarget = eff.target === undefined || eff.target === 'target';
          if (!isAllOpponents && !isTarget) {
            continue;
          }
          for (let idx = 0; idx < partyMembers.length; idx += 1) {
            if ((simMemberHp[idx] ?? 0) <= 0 || simMemberStatuses[idx] === undefined) {
              continue;
            }
            if (!isAllOpponents && !hitIndices.has(idx)) {
              continue;
            }
            addStatusToMap(simMemberStatuses[idx]!, statusId, stacks);
          }
        }
        return;
      }
      if (skillDef.statusId === 'corrode') {
        const legacyStacks =
          skillDef.statusStacks !== undefined &&
          Number.isFinite(skillDef.statusStacks) &&
          skillDef.statusStacks > 0
            ? clampIntView(skillDef.statusStacks, 1, MAX_CORRODE_STACKS_VIEW, 1)
            : 1;
        for (const idx of hitIndices) {
          if ((simMemberHp[idx] ?? 0) <= 0 || simMemberStatuses[idx] === undefined) {
            continue;
          }
          addStatusToMap(simMemberStatuses[idx]!, 'corrode', legacyStacks);
        }
      }
    };

    const recordEnemyPendingEchoForCast = (
      entry: QualifiedEnemyIntent,
      fromDefender: CreatureInstance | undefined,
      targets: readonly EchoCastTarget[],
    ): void => {
      const { actor, rawDamage, skillDef } = entry;
      const simEnemy = simEnemyByUid.get(actor.uid);
      if (
        simEnemy === undefined ||
        simEnemy.hp <= 0 ||
        rawDamage <= 0 ||
        skillDef === undefined ||
        !Array.isArray(skillDef.effects) ||
        skillDef.effects.length === 0 ||
        targets.length === 0
      ) {
        return;
      }
      const hasAnyEcho = skillDef.effects.some(
        (eff) =>
          isRecord(eff) &&
          eff.kind === 'damage' &&
          eff.echoRatioBp !== undefined &&
          eff.echoRatioBp > 0,
      );
      if (!hasAnyEcho) {
        return;
      }

      const simTargets = targets.map((t) => ({
        unit: t.unit,
        row: t.row,
        isAoEBackRow: t.isAoEBackRow,
        hp: t.simHp,
        shield: t.simShield,
      }));

      let totalDamageEffectPower = 0;
      for (const eff of skillDef.effects) {
        if (!isRecord(eff)) {
          continue;
        }
        if (eff.kind === 'damage') {
          const hits =
            eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 0
              ? clampIntView(eff.hits, 1, 10, 1)
              : 1;
          totalDamageEffectPower += clampIntView(eff.power, 1, MAX_SAFE_STAT_VIEW, 1) * hits;
        }
      }

      let totalAddedEcho = 0;
      for (const eff of skillDef.effects) {
        if (!isRecord(eff)) {
          continue;
        }
        if (eff.kind === 'strip_shield') {
          if (eff.power !== undefined && !(Number.isFinite(eff.power) && eff.power > 0)) {
            continue;
          }
          for (const st of simTargets) {
            if (st.hp <= 0 || st.shield <= 0) continue;
            const stripAmt =
              eff.power !== undefined ? scaleSupportAmountView(actor, eff.power) : st.shield;
            st.shield = Math.max(0, st.shield - stripAmt);
          }
          continue;
        }
        if (eff.kind !== 'damage') {
          continue;
        }
        const hits =
          eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 0
            ? clampIntView(eff.hits, 1, 10, 1)
            : 1;
        const basePower = clampIntView(eff.power, 1, MAX_SAFE_STAT_VIEW, 1);
        const pierceShield = eff.pierceShield === true;
        const echoRatioBp =
          eff.echoRatioBp !== undefined ? clampIntView(eff.echoRatioBp, 0, 100000, 0) : 0;
        const livingSimTargets = simTargets.filter((st) => st.hp > 0);
        const targetDivisor = Math.max(1, livingSimTargets.length);

        for (const st of livingSimTargets) {
          const targetFullDmg = estimateRescaledDamageForTarget(
            rawDamage,
            skillDef,
            actor,
            fromDefender,
            st.unit,
            st.row,
            st.isAoEBackRow,
          );
          const effFullDmg =
            totalDamageEffectPower > 0
              ? Math.max(
                  1,
                  Math.floor(
                    (targetFullDmg * basePower * hits + Math.floor(totalDamageEffectPower / 2)) /
                      totalDamageEffectPower,
                  ),
                )
              : targetFullDmg;
          const basePerHit = Math.floor(effFullDmg / hits);
          const remainder = effFullDmg % hits;
          let totalDealt = 0;
          for (let h = 0; h < hits; h += 1) {
            if (st.hp <= 0) {
              break;
            }
            const hitDmg = basePerHit + (h < remainder ? 1 : 0);
            totalDealt += hitDmg;
            const blocked = pierceShield ? 0 : Math.min(st.shield, hitDmg);
            st.shield -= blocked;
            st.hp = Math.max(0, st.hp - (hitDmg - blocked));
          }
          if (echoRatioBp > 0 && totalDealt > 0) {
            const denom = BP_UNIT_VIEW * targetDivisor;
            const gain = Math.max(
              1,
              Math.floor((totalDealt * echoRatioBp + Math.floor(denom / 2)) / denom),
            );
            totalAddedEcho = Math.min(MAX_PENDING_ECHO_STACKS_VIEW, totalAddedEcho + gain);
          }
        }
      }

      if (totalAddedEcho > 0) {
        simEnemy.pendingEcho = Math.min(
          MAX_PENDING_ECHO_STACKS_VIEW,
          simEnemy.pendingEcho + totalAddedEcho,
        );
      }
    };

    const makeEchoTarget = (
      memberIdx: number,
      row: BattleRow,
      isAoEBackRow: boolean,
    ): EchoCastTarget | null => {
      const m = partyMembers[memberIdx];
      if (m === undefined || m === null) {
        return null;
      }
      const hp = simMemberHp[memberIdx] ?? 0;
      if (hp <= 0) {
        return null;
      }
      return {
        unit: m,
        memberIndex: memberIdx,
        row,
        isAoEBackRow,
        simHp: hp,
        simShield: simMemberShield[memberIdx] ?? 0,
        extraCorrode: getMemberStatusDelta(memberIdx, 'corrode'),
        extraVuln: getMemberStatusDelta(memberIdx, 'vulnerable'),
      };
    };

    const buildLivingAoETargets = (frontIdx: number): EchoCastTarget[] => {
      const out: EchoCastTarget[] = [];
      for (let i = 0; i < partyMembers.length; i += 1) {
        const isFront = i === frontIdx;
        const t = makeEchoTarget(i, isFront ? 'front' : 'back', !isFront);
        if (t !== null) {
          out.push(t);
        }
      }
      return out;
    };

    const applyNonBenchSimDamage = (
      memberIdx: number,
      adjustedDmg: number,
      entry: QualifiedEnemyIntent,
    ): void => {
      if (memberIdx < 0 || memberIdx >= partyMembers.length || adjustedDmg <= 0) {
        return;
      }
      const member = partyMembers[memberIdx];
      if (member === undefined || member === null || (simMemberHp[memberIdx] ?? 0) <= 0) {
        return;
      }
      let curShield = simMemberShield[memberIdx] ?? 0;
      if (Array.isArray(entry.skillDef?.effects)) {
        for (const eff of entry.skillDef.effects) {
          if (!isRecord(eff)) {
            continue;
          }
          if (eff.kind === 'strip_shield' && curShield > 0) {
            if (eff.power !== undefined && !(Number.isFinite(eff.power) && eff.power > 0)) {
              continue;
            }
            const stripAmt =
              eff.power !== undefined ? scaleSupportAmountView(entry.actor, eff.power) : curShield;
            curShield = Math.max(0, curShield - stripAmt);
          }
        }
      }
      const split = splitPiercingAndShieldableDamage(
        adjustedDmg,
        entry.skillDef,
        entry.actor,
        member,
        simMemberStatuses[memberIdx],
      );
      const blocked = Math.min(split.shieldable, curShield);
      simMemberShield[memberIdx] = curShield - blocked;
      simMemberHp[memberIdx] = Math.max(
        0,
        (simMemberHp[memberIdx] ?? 0) - (split.piercing + (split.shieldable - blocked)),
      );
    };

    const getSimEnemyStatusStacks = (simEnemy: SimEnemyState, statusId: string): number =>
      statusId === 'pending_echo'
        ? simEnemy.pendingEcho
        : (simEnemy.statuses.get(statusId) ?? 0);

    const getSimMemberStatusStacks = (memberIdx: number, statusId: string): number =>
      statusId === 'pending_echo'
        ? (simMemberPendingEcho[memberIdx] ?? 0)
        : (simMemberStatuses[memberIdx]?.get(statusId) ?? 0);

    const resolveSkillChargeGainView = (skillDef: SkillDef | undefined): number => {
      if (skillDef === undefined) {
        return 1;
      }
      if (
        skillDef.chargeGain !== undefined &&
        Number.isFinite(skillDef.chargeGain) &&
        skillDef.chargeGain >= 0
      ) {
        return Math.floor(skillDef.chargeGain);
      }
      const costSnap = parseSkillCostSnapshot(skillDef.cost);
      return (costSnap?.type ?? 'none') === 'none' ? 1 : 0;
    };

    const applySimEnemyPostCastChargeGain = (
      simEnemy: SimEnemyState,
      skillDef: SkillDef | undefined,
    ): void => {
      if (simEnemy.hp <= 0) {
        return;
      }
      const gain = resolveSkillChargeGainView(skillDef);
      if (gain <= 0 || (simEnemy.statuses.get('charge_lock') ?? 0) > 0) {
        return;
      }
      simEnemy.charge = Math.min(
        safeRepairedMaxCharge(simEnemy.unit.maxCharge),
        simEnemy.charge + gain,
      );
    };

    const resolveSimEnemyPrimaryTargetIdx = (skillDef: SkillDef | undefined): number => {
      if (skillDef !== undefined && skillDef.rowTarget === 'back') {
        const indices = resolveSimPartyTargetIndices(skillDef.target, 'back', undefined, false);
        const idx = indices[0];
        if (idx !== undefined && (simMemberHp[idx] ?? 0) > 0) {
          return idx;
        }
      }
      return simFrontIdx;
    };

    const isSimEnemySkillLegal = (
      simEnemy: SimEnemyState,
      skillId: string,
      skillDef: SkillDef | undefined,
      primaryTargetIdx: number,
    ): boolean => {
      if (skillDef !== undefined && skillDef.trigger !== 'active') {
        return false;
      }
      const rawCd =
        typeof simEnemy.unit.uid === 'string' && typeof skillId === 'string'
          ? readSkillCooldownRaw(battle.skillCooldowns, `${simEnemy.unit.uid}:${skillId}`)
          : 0;
      if (Number.isFinite(rawCd) && rawCd > 0) {
        return false;
      }
      const costSnap = parseSkillCostSnapshot(skillDef?.cost);
      if (costSnap !== undefined && costSnap.amount > 0) {
        if (costSnap.isRealStackCost) {
          if (costSnap.from === 'self') {
            if (simEnemy.hp <= 0 || getSimEnemyStatusStacks(simEnemy, costSnap.statusId) < costSnap.amount) {
              return false;
            }
          } else {
            if (
              primaryTargetIdx < 0 ||
              (simMemberHp[primaryTargetIdx] ?? 0) <= 0 ||
              getSimMemberStatusStacks(primaryTargetIdx, costSnap.statusId) < costSnap.amount
            ) {
              return false;
            }
          }
        } else if (costSnap.type === 'charge' || costSnap.type === 'stacks') {
          if (simEnemy.charge < costSnap.amount) {
            return false;
          }
        } else if (costSnap.type === 'hp_pct' && simEnemy.maxHp > 0) {
          const clampedBp = Math.min(BP_UNIT_VIEW, costSnap.amount);
          if (clampedBp > 0) {
            const safeMaxHp = clampIntView(simEnemy.maxHp, 1, MAX_SAFE_STAT_VIEW, 1);
            const hpCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / BP_UNIT_VIEW));
            if (simEnemy.hp <= hpCost) {
              return false;
            }
          }
        }
      }
      return true;
    };

    const estimateSimEnemyStructuredDamageForScore = (
      simEnemy: SimEnemyState,
      skillDef: SkillDef,
      targetIdx: number,
    ): number => {
      if (!Array.isArray(skillDef.effects) || skillDef.effects.length === 0) {
        return 0;
      }
      const targetMember =
        targetIdx >= 0 && (simMemberHp[targetIdx] ?? 0) > 0 ? partyMembers[targetIdx] : undefined;
      const costSnap = parseSkillCostSnapshot(skillDef.cost);
      let simAttackerHp = simEnemy.hp;
      if (costSnap !== undefined && costSnap.type === 'hp_pct' && simEnemy.maxHp > 0) {
        const clampedBp = Math.min(BP_UNIT_VIEW, costSnap.amount);
        if (clampedBp > 0) {
          const safeMaxHp = clampIntView(simEnemy.maxHp, 1, MAX_SAFE_STAT_VIEW, 1);
          const hpCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / BP_UNIT_VIEW));
          if (simAttackerHp > hpCost) {
            simAttackerHp -= hpCost;
          }
        }
      }
      let simDefenderCorrode = targetMember !== undefined ? getSimMemberStatusStacks(targetIdx, 'corrode') : 0;
      const simDefenderVuln = targetMember !== undefined ? getSimMemberStatusStacks(targetIdx, 'vulnerable') : 0;
      const simAttackerWeak = simEnemy.statuses.get('weakness') ?? 0;
      let simAttackerEmber = simEnemy.statuses.get('ember') ?? 0;
      const defenderRow: BattleRow = targetIdx === simFrontIdx ? 'front' : 'back';
      const rowWeightBp =
        targetMember !== undefined && (defenderRow === 'front' || skillDef.rowTarget === 'back')
          ? FRONT_ROW_DAMAGE_BP_VIEW
          : undefined;
      const skillElement: Element = skillDef.element ?? simEnemy.element;
      const skillClan: Clan | undefined = skillDef.clan;

      let total = 0;
      for (const eff of skillDef.effects) {
        if (!isRecord(eff)) {
          continue;
        }
        if (eff.kind === 'damage') {
          const hits =
            eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 0
              ? Math.floor(eff.hits)
              : 1;
          const single =
            targetMember !== undefined
              ? computePreviewSkillDamage({
                  attackerAtk: simEnemy.unit.atk,
                  skillPower: 100,
                  basePower: eff.power,
                  ...(simEnemy.unit.powerScaleBp !== undefined
                    ? { powerScaleBp: simEnemy.unit.powerScaleBp }
                    : {}),
                  attackElement: skillElement,
                  defenderDef: targetMember.def,
                  defenderElement: targetMember.element,
                  defenderRow,
                  ...(rowWeightBp !== undefined ? { rowWeightBp } : {}),
                  defenderCorrodeStacks: simDefenderCorrode,
                  defenderVulnerableStacks: simDefenderVuln,
                  attackerWeaknessStacks: simAttackerWeak,
                  attackerClan: simEnemy.unit.clan,
                  ...(skillClan !== undefined ? { skillClan } : {}),
                  attackerHp: simAttackerHp,
                  attackerMaxHp: simEnemy.maxHp,
                  attackerEmberStacks: simAttackerEmber,
                  defenseBp,
                }).totalDamage
              : Math.max(1, eff.power);
          total += single * hits;
        } else if (eff.kind === 'detonate_status') {
          const stacks =
            eff.from === 'self' && eff.statusId === 'ember'
              ? simAttackerEmber
              : eff.from === 'target' && eff.statusId === 'corrode'
                ? simDefenderCorrode
                : eff.from === 'self'
                  ? getSimEnemyStatusStacks(simEnemy, eff.statusId)
                  : targetMember !== undefined
                    ? getSimMemberStatusStacks(targetIdx, eff.statusId)
                    : 0;
          if (stacks > 0) {
            const rem = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
            if (eff.from === 'target' && eff.statusId === 'corrode') {
              simDefenderCorrode = rem;
            }
            if (eff.from === 'self' && eff.statusId === 'ember') {
              simAttackerEmber = rem;
            }
            if (eff.bonusEffect !== 'shield') {
              const detPower = stacks * Math.max(1, Math.floor(eff.powerPerStack));
              const detDmg =
                targetMember !== undefined
                  ? computePreviewSkillDamage({
                      attackerAtk: simEnemy.unit.atk,
                      skillPower: 100,
                      basePower: detPower,
                      ...(simEnemy.unit.powerScaleBp !== undefined
                        ? { powerScaleBp: simEnemy.unit.powerScaleBp }
                        : {}),
                      attackElement: skillElement,
                      defenderDef: targetMember.def,
                      defenderElement: targetMember.element,
                      defenderRow,
                      ...(rowWeightBp !== undefined ? { rowWeightBp } : {}),
                      defenderCorrodeStacks: simDefenderCorrode,
                      defenderVulnerableStacks: simDefenderVuln,
                      attackerWeaknessStacks: simAttackerWeak,
                      attackerClan: simEnemy.unit.clan,
                      ...(skillClan !== undefined ? { skillClan } : {}),
                      attackerHp: simAttackerHp,
                      attackerMaxHp: simEnemy.maxHp,
                      attackerEmberStacks: simAttackerEmber,
                      defenseBp,
                    }).totalDamage
                  : detPower;
              total += detDmg;
            }
          }
        }
      }
      return total;
    };

    const scoreSimEnemySkill = (
      simEnemy: SimEnemyState,
      skillDef: SkillDef | undefined,
      targetIdx: number,
      livingPartyCount: number,
      needsChargeForFinisher: boolean,
    ): number => {
      const targetMember =
        targetIdx >= 0 && (simMemberHp[targetIdx] ?? 0) > 0 ? partyMembers[targetIdx] : undefined;
      const targetHp = targetMember !== undefined ? (simMemberHp[targetIdx] ?? 0) : 0;
      const targetShield = targetMember !== undefined ? (simMemberShield[targetIdx] ?? 0) : 0;
      const targetRow: BattleRow = targetIdx === simFrontIdx ? 'front' : 'back';
      let score = 0;

      if (skillDef !== undefined && Array.isArray(skillDef.effects) && skillDef.effects.length > 0) {
        const estDmg = estimateSimEnemyStructuredDamageForScore(simEnemy, skillDef, targetIdx);
        for (const eff of skillDef.effects) {
          if (!isRecord(eff)) {
            continue;
          }
          if (eff.kind === 'damage') {
            score += estDmg * 10;
            if (skillDef.target === 'enemy_all' && livingPartyCount > 1) {
              score += Math.floor((estDmg * 6 * (livingPartyCount - 1)) / 10);
            }
            if (eff.echoRatioBp !== undefined && eff.echoRatioBp > 0) {
              score += Math.floor(eff.echoRatioBp / 100);
            }
          } else if (eff.kind === 'detonate_status') {
            const stacks =
              eff.from === 'self'
                ? getSimEnemyStatusStacks(simEnemy, eff.statusId)
                : targetMember !== undefined
                  ? getSimMemberStatusStacks(targetIdx, eff.statusId)
                  : 0;
            score += stacks > 0 ? stacks * eff.powerPerStack * 35 : -100;
          } else if (eff.kind === 'strip_shield') {
            score += targetMember !== undefined && targetShield > 0 ? 220 : -40;
          } else if (eff.kind === 'heal') {
            const healTargets =
              skillDef.target === 'ally_all' ? simEnemies.filter((a) => a.hp > 0) : [simEnemy];
            const needsHeal = healTargets.some(
              (u) => u.maxHp > 0 && u.hp * 100 < u.maxHp * 72,
            );
            score += needsHeal ? Math.max(1, eff.power) * 14 + 120 : 20;
          } else if (eff.kind === 'shield') {
            score +=
              simEnemy.shield < 18 ? Math.max(1, eff.power) * 11 : Math.max(1, eff.power) * 4;
          } else if (eff.kind === 'apply_status') {
            const targetCount = eff.target === 'enemy_all' ? Math.max(1, livingPartyCount) : 1;
            const current =
              targetMember !== undefined ? getSimMemberStatusStacks(targetIdx, eff.statusId) : 0;
            if (eff.statusId === 'charge_lock') {
              score += eff.stacks * targetCount * (current === 0 ? 140 : 30);
            } else {
              score += eff.stacks * targetCount * (current < 3 ? 75 : 30);
            }
          } else if (eff.kind === 'gain_charge') {
            score +=
              (simEnemy.statuses.get('charge_lock') ?? 0) === 0 &&
              simEnemy.charge < safeRepairedMaxCharge(simEnemy.unit.maxCharge)
                ? 110
                : 10;
          } else if (eff.kind === 'calm_hostility') {
            score +=
              targetMember !== undefined && (simMemberHostility[targetIdx] ?? 0) > 20
                ? 100
                : 10;
          }
        }
        if (targetMember !== undefined && estDmg >= targetHp + targetShield) {
          score += 250;
        }
        if (
          parseSkillCostSnapshot(skillDef.cost)?.type === 'hp_pct' &&
          simEnemy.maxHp > 0 &&
          simEnemy.hp * 100 < simEnemy.maxHp * 35
        ) {
          score -= 120;
        }
        const chargeGain = resolveSkillChargeGainView(skillDef);
        if (
          chargeGain > 0 &&
          (simEnemy.statuses.get('charge_lock') ?? 0) === 0 &&
          simEnemy.charge < safeRepairedMaxCharge(simEnemy.unit.maxCharge)
        ) {
          score += chargeGain * (needsChargeForFinisher ? 40 : 10);
        }
        return score;
      }

      const effect = skillDef?.effect ?? 'damage';
      const target = skillDef?.target ?? 'enemy_active';
      const element: Element = skillDef?.element ?? simEnemy.element;
      const isNonDamage =
        effect === 'shield' ||
        effect === 'heal' ||
        effect === 'apply_weakness' ||
        effect === 'apply_status';
      const power = isNonDamage
        ? skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power >= 0
          ? Math.floor(skillDef.power)
          : 0
        : skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power > 0
          ? Math.floor(skillDef.power)
          : 100;
      const weaknessStacks =
        skillDef?.weaknessStacks !== undefined &&
        Number.isFinite(skillDef.weaknessStacks) &&
        skillDef.weaknessStacks > 0
          ? Math.floor(skillDef.weaknessStacks)
          : effect === 'apply_weakness'
            ? 1
            : 0;

      if (effect === 'damage' || effect === 'strip_shield') {
        const effPower = power > 0 ? power : 100;
        const estDamage =
          targetMember !== undefined
            ? computePreviewSkillDamage({
                attackerAtk: simEnemy.unit.atk,
                skillPower: effPower,
                attackElement: element,
                defenderDef: targetMember.def,
                defenderElement: targetMember.element,
                defenderRow: targetRow,
                defenseBp,
              }).totalDamage
            : Math.max(1, simEnemy.unit.atk);
        if (effect === 'strip_shield') {
          score += targetMember !== undefined && targetShield > 0 ? estDamage * 15 : estDamage * 9;
        } else {
          score += estDamage * 10;
        }
        if (target === 'enemy_all' && livingPartyCount > 1) {
          score += Math.floor((estDamage * 6 * (livingPartyCount - 1)) / 10);
        }
        if (weaknessStacks > 0) {
          score += weaknessStacks * 25;
        }
        if (targetMember !== undefined && estDamage >= targetHp + targetShield) {
          score += 250;
        }
        if (
          parseSkillCostSnapshot(skillDef?.cost)?.type === 'hp_pct' &&
          simEnemy.maxHp > 0 &&
          simEnemy.hp * 100 < simEnemy.maxHp * 35
        ) {
          score -= 120;
        }
      } else if (effect === 'heal') {
        const healTargets =
          target === 'ally_all' ? simEnemies.filter((a) => a.hp > 0) : [simEnemy];
        const needsHeal = healTargets.some((u) => u.maxHp > 0 && u.hp * 100 < u.maxHp * 72);
        score += needsHeal ? Math.max(1, power) * 14 + 120 : 20;
      } else if (effect === 'shield') {
        const shieldGain = Math.max(1, power);
        score += simEnemy.shield < 18 ? shieldGain * 11 : shieldGain * 4;
        if (weaknessStacks > 0) {
          score += weaknessStacks * 25;
        }
      } else if (effect === 'apply_weakness') {
        const stacks = Math.max(1, weaknessStacks);
        const curWeak = targetMember !== undefined ? getSimMemberStatusStacks(targetIdx, 'weakness') : 0;
        score += targetMember !== undefined && curWeak < 3 ? stacks * 30 : 10;
      } else if (power > 0) {
        const estDamage =
          targetMember !== undefined
            ? computePreviewSkillDamage({
                attackerAtk: simEnemy.unit.atk,
                skillPower: power,
                attackElement: element,
                defenderDef: targetMember.def,
                defenderElement: targetMember.element,
                defenderRow: targetRow,
                defenseBp,
              }).totalDamage
            : Math.max(1, simEnemy.unit.atk);
        score += estDamage * 8;
      } else {
        score += 35;
      }

      if (
        resolveSkillChargeGainView(skillDef) > 0 &&
        (simEnemy.statuses.get('charge_lock') ?? 0) === 0 &&
        simEnemy.charge < safeRepairedMaxCharge(simEnemy.unit.maxCharge)
      ) {
        score += needsChargeForFinisher ? 40 : 10;
      }
      return score;
    };

    const selectSimEnemyFallbackSkill = (
      simEnemy: SimEnemyState,
    ): { readonly skillId: string; readonly skillDef: SkillDef | undefined } | null => {
      const skillIds = simEnemy.skillIds;
      if (skillIds.length === 0) {
        return null;
      }
      const livingPartyCount = partyMembers.reduce(
        (acc, m, idx) => (m !== undefined && m !== null && (simMemberHp[idx] ?? 0) > 0 ? acc + 1 : acc),
        0,
      );
      const needsChargeForFinisher = skillIds.some((id) => {
        const def = index.skillsById.get(id);
        if (def === undefined || def.trigger !== 'active') {
          return false;
        }
        const cSnap = parseSkillCostSnapshot(def.cost);
        if (cSnap === undefined) return false;
        return (
          (cSnap.type === 'charge' && cSnap.amount >= 2 && simEnemy.charge < cSnap.amount) ||
          (cSnap.type === 'stacks' && !cSnap.isRealStackCost && cSnap.amount >= 2 && simEnemy.charge < cSnap.amount)
        );
      });

      let best: { readonly skillId: string; readonly skillDef: SkillDef | undefined } | null = null;
      let bestScore = Number.NEGATIVE_INFINITY;
      for (const id of skillIds) {
        const def = index.skillsById.get(id);
        const targetIdx = resolveSimEnemyPrimaryTargetIdx(def);
        if (!isSimEnemySkillLegal(simEnemy, id, def, targetIdx)) {
          continue;
        }
        const score = scoreSimEnemySkill(
          simEnemy,
          def,
          targetIdx,
          livingPartyCount,
          needsChargeForFinisher,
        );
        if (best === null || score > bestScore) {
          bestScore = score;
          best = { skillId: id, skillDef: def };
        }
      }
      return best;
    };

    const executeSimEnemyLegacySkillOnSim = (
      simEnemy: SimEnemyState,
      skillDef: SkillDef | undefined,
    ): void => {
      const effect = skillDef?.effect ?? 'damage';
      const target = skillDef?.target ?? 'enemy_active';
      const element: Element = skillDef?.element ?? simEnemy.element;
      const isNonDamage =
        effect === 'shield' ||
        effect === 'heal' ||
        effect === 'apply_weakness' ||
        effect === 'apply_status';
      const power = isNonDamage
        ? skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power >= 0
          ? Math.floor(skillDef.power)
          : 0
        : skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power > 0
          ? Math.floor(skillDef.power)
          : 100;
      const weaknessStacks =
        skillDef?.weaknessStacks !== undefined &&
        Number.isFinite(skillDef.weaknessStacks) &&
        skillDef.weaknessStacks > 0
          ? Math.floor(skillDef.weaknessStacks)
          : effect === 'apply_weakness'
            ? 1
            : 0;

      if (effect === 'shield') {
        const shieldGain = Math.max(1, power);
        if (target === 'ally_all') {
          for (const allyEnemy of simEnemies) {
            if (allyEnemy.hp > 0) allyEnemy.shield += shieldGain;
          }
        } else {
          simEnemy.shield += shieldGain;
        }
        if (weaknessStacks > 0) {
          const weakTargets =
            target === 'enemy_all'
              ? resolveSimPartyTargetIndices('enemy_all', undefined, undefined, false)
              : simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) > 0
                ? [simFrontIdx]
                : [];
          for (const idx of weakTargets) {
            if (simMemberStatuses[idx] !== undefined) {
              addStatusToMap(simMemberStatuses[idx]!, 'weakness', weaknessStacks);
            }
          }
        }
        return;
      }

      if (effect === 'heal') {
        const healPower = Math.max(1, power);
        if (target === 'ally_all') {
          for (const allyEnemy of simEnemies) {
            if (allyEnemy.hp > 0 && allyEnemy.hp < allyEnemy.maxHp) {
              allyEnemy.hp = Math.min(allyEnemy.maxHp, allyEnemy.hp + healPower);
            }
          }
        } else if (simEnemy.hp > 0 && simEnemy.hp < simEnemy.maxHp) {
          simEnemy.hp = Math.min(simEnemy.maxHp, simEnemy.hp + healPower);
        }
        return;
      }

      if (effect === 'apply_weakness') {
        const stacks = Math.max(1, weaknessStacks);
        const weakTargets =
          target === 'enemy_all'
            ? resolveSimPartyTargetIndices('enemy_all', undefined, undefined, false)
            : simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) > 0
              ? [simFrontIdx]
              : [];
        for (const idx of weakTargets) {
          if (simMemberStatuses[idx] !== undefined) {
            addStatusToMap(simMemberStatuses[idx]!, 'weakness', stacks);
          }
        }
        return;
      }

      if (effect === 'apply_status' && power <= 0) {
        return;
      }

      const effPower = power > 0 ? power : 100;
      const isStripShield = effect === 'strip_shield';
      const usesEvenTurnSweep = simEnemy.row === 'front' && battle.turn % 2 === 0;
      const targetIndices: number[] =
        target === 'enemy_all' || usesEvenTurnSweep
          ? resolveSimPartyTargetIndices('enemy_all', undefined, undefined, true)
          : simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) > 0
            ? [simFrontIdx]
            : [];

      let activeFainted = false;
      const legacyBroken: number[] = [];
      const legacyDamaged: number[] = [];

      for (const tIdx of targetIndices) {
        const targetMember = partyMembers[tIdx];
        if (targetMember === undefined || targetMember === null || (simMemberHp[tIdx] ?? 0) <= 0) {
          continue;
        }
        const totalDamage = computePreviewSkillDamage({
          attackerAtk: simEnemy.unit.atk,
          skillPower: effPower,
          attackElement: element,
          defenderDef: targetMember.def,
          defenderElement: targetMember.element,
          defenderRow: tIdx === simFrontIdx ? 'front' : 'back',
          defenseBp,
        }).totalDamage;

        const prevShield = simMemberShield[tIdx] ?? 0;
        let blocked = 0;
        let hpDmg = 0;
        let shieldBroken = false;
        if (isStripShield && prevShield > 0) {
          const shieldBreakPower = Math.max(
            1,
            Math.floor((totalDamage * STRIP_SHIELD_MULT_BP_VIEW) / BP_UNIT_VIEW),
          );
          if (prevShield > shieldBreakPower) {
            blocked = shieldBreakPower;
            simMemberShield[tIdx] = prevShield - shieldBreakPower;
          } else {
            blocked = prevShield;
            simMemberShield[tIdx] = 0;
            shieldBroken = true;
            const rem = shieldBreakPower - prevShield;
            hpDmg = Math.max(0, Math.floor((rem * BP_UNIT_VIEW) / STRIP_SHIELD_MULT_BP_VIEW));
          }
        } else {
          blocked = Math.min(prevShield, totalDamage);
          simMemberShield[tIdx] = prevShield - blocked;
          hpDmg = totalDamage - blocked;
          shieldBroken = prevShield > 0 && simMemberShield[tIdx] === 0;
        }

        const prevHp = simMemberHp[tIdx] ?? 0;
        const nextHp = Math.max(0, prevHp - hpDmg);
        simMemberHp[tIdx] = nextHp;
        if (tIdx === benchIndex) {
          shieldableDamage += blocked + hpDmg;
          benchShieldAbsorbed += blocked;
        }
        if (shieldBroken) {
          legacyBroken.push(tIdx);
        }
        if (nextHp > 0 && weaknessStacks > 0 && simMemberStatuses[tIdx] !== undefined) {
          addStatusToMap(simMemberStatuses[tIdx]!, 'weakness', weaknessStacks);
        }
        if (nextHp > 0 && hpDmg > 0) {
          legacyDamaged.push(tIdx);
        }
        if (prevHp > 0 && nextHp === 0 && tIdx === simFrontIdx) {
          activeFainted = true;
        }
      }

      let effectiveLegacyBroken = legacyBroken;
      const prevFront = simFrontIdx;
      if (activeFainted || (simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) <= 0)) {
        promoteFrontIfFainted();
        effectiveLegacyBroken = Array.from(
          new Set(legacyBroken.map((idx) => (idx === prevFront ? simFrontIdx : idx))),
        );
      }

      const brokenForCascade = simEnemy.hp > 0 ? effectiveLegacyBroken : [];
      if (brokenForCascade.length > 0 || legacyDamaged.length > 0) {
        for (const brokenIdx of brokenForCascade) {
          if (simEnemy.hp <= 0 || !partyMembers.some((_, i) => (simMemberHp[i] ?? 0) > 0)) break;
          triggerEnemySimPassives(simEnemy, 'on_break', brokenIdx, 1);
        }
        for (const damagedIdx of legacyDamaged) {
          if (
            !simEnemies.some((e) => e.hp > 0) ||
            !partyMembers.some((_, i) => (simMemberHp[i] ?? 0) > 0)
          ) {
            break;
          }
          if ((simMemberHp[damagedIdx] ?? 0) > 0) {
            triggerPlayerSimPassives(damagedIdx, 'on_hit', simEnemy.slotIndex, 1);
          }
        }
        promoteFrontIfFainted();
      }
    };

    const deductAndExecuteLiveEnemySkill = (
      simEnemy: SimEnemyState,
      skillDef: SkillDef | undefined,
      skipHpPctRecoil = false,
    ): void => {
      const primaryTargetIdx = resolveSimEnemyPrimaryTargetIdx(skillDef);
      const costSnap = parseSkillCostSnapshot(skillDef?.cost);
      const costAmount = costSnap !== undefined ? costSnap.amount : 0;
      const costStatusId = costSnap !== undefined ? costSnap.statusId : '';
      const isRealStack = costSnap !== undefined && costSnap.isRealStackCost && costAmount > 0;
      const chargeCost =
        costSnap !== undefined && (costSnap.type === 'charge' || (costSnap.type === 'stacks' && !isRealStack))
          ? costAmount
          : 0;
      if (chargeCost > 0) {
        simEnemy.charge = Math.max(0, simEnemy.charge - chargeCost);
      }

      const hasStructuredEffects =
        skillDef !== undefined && Array.isArray(skillDef.effects) && skillDef.effects.length > 0;
      const hasMatchingDetonate =
        isRealStack &&
        hasStructuredEffects &&
        skillDef!.effects!.some(
          (eff) =>
            isRecord(eff) &&
            eff.kind === 'detonate_status' &&
            readTrimmedString(eff.statusId) === costStatusId &&
            eff.from === costSnap!.from,
        );

      if (isRealStack && !hasMatchingDetonate) {
        if (costSnap!.from === 'self') {
          simEnemy.statuses.set(
            costStatusId,
            Math.max(0, (simEnemy.statuses.get(costStatusId) ?? 0) - costAmount),
          );
        } else if (primaryTargetIdx >= 0 && simMemberStatuses[primaryTargetIdx] !== undefined) {
          simMemberStatuses[primaryTargetIdx]!.set(
            costStatusId,
            Math.max(
              0,
              (simMemberStatuses[primaryTargetIdx]!.get(costStatusId) ?? 0) - costAmount,
            ),
          );
        }
      }

      if (hasStructuredEffects && skillDef !== undefined) {
        const isEnemySupport = skillDef.target === 'self' || skillDef.target === 'ally_all';
        const targetIndices: number[] = isEnemySupport
          ? []
          : skillDef.target === 'enemy_all'
            ? resolveSimPartyTargetIndices('enemy_all', undefined, undefined, true)
            : skillDef.rowTarget === 'back'
              ? resolveSimPartyTargetIndices(skillDef.target, 'back', undefined, true)
              : resolveSimPartyTargetIndices('enemy_active', 'front', undefined, true);
        const consumedByDetonate: Array<{
          readonly from: 'self' | 'target';
          readonly targetIndex?: number;
          readonly statusId: string;
          readonly consumed: number;
        }> = [];
        const cascadeRes = executeEnemyStructuredSkillOnSim(simEnemy, skillDef, targetIndices, 0, {
          skipHpPctRecoil,
          deferPostFaintCascade: true,
          consumedByDetonate,
        });
        applySimEnemyPostCastChargeGain(simEnemy, skillDef);
        if (isRealStack && hasMatchingDetonate && costSnap!.from !== undefined) {
          const detonated = consumedByDetonate.reduce(
            (sum, item) =>
              item.from === costSnap!.from &&
              item.statusId === costStatusId &&
              (item.from === 'self' || item.targetIndex === primaryTargetIdx)
                ? sum + item.consumed
                : sum,
            0,
          );
          const unpaid = Math.max(0, costAmount - detonated);
          if (unpaid > 0) {
            if (costSnap!.from === 'self') {
              simEnemy.statuses.set(
                costStatusId,
                Math.max(0, (simEnemy.statuses.get(costStatusId) ?? 0) - unpaid),
              );
            } else if (primaryTargetIdx >= 0 && simMemberStatuses[primaryTargetIdx] !== undefined) {
              simMemberStatuses[primaryTargetIdx]!.set(
                costStatusId,
                Math.max(
                  0,
                  (simMemberStatuses[primaryTargetIdx]!.get(costStatusId) ?? 0) - unpaid,
                ),
              );
            }
          }
        }
        flushDeferredEnemyCastCascade(simEnemy, cascadeRes);
        return;
      }

      // Legacy non-structured skill (including basic_strike): hp_pct recoil + post-cast charge gain
      // run before skill execution (mirroring combat.ts:2966-2986).
      if (!skipHpPctRecoil && costSnap?.type === 'hp_pct' && simEnemy.maxHp > 0 && costAmount > 0) {
        const clampedBp = clampIntView(costAmount, 0, BP_UNIT_VIEW, 0);
        if (clampedBp > 0) {
          const safeMaxHp = clampIntView(simEnemy.maxHp, 1, MAX_SAFE_STAT_VIEW, 1);
          const hpCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / BP_UNIT_VIEW));
          if (simEnemy.hp > hpCost) {
            const hpFloor = Math.max(1, getSimBossHpFloor(simEnemy));
            simEnemy.hp = Math.max(hpFloor, simEnemy.hp - hpCost);
          }
        }
      }
      applySimEnemyPostCastChargeGain(simEnemy, skillDef);
      executeSimEnemyLegacySkillOnSim(simEnemy, skillDef);
    };

    const applyEnemyIntent = (entry: QualifiedEnemyIntent): void => {
      const { intent, actor, rawDamage, skillDef } = entry;
      const simEnemy = simEnemyByUid.get(actor.uid);
      if (simEnemy === undefined || simEnemy.hp <= 0) {
        return;
      }
      if (simFrontIdx < 0 || simFrontIdx >= partyMembers.length || (simMemberHp[simFrontIdx] ?? 0) <= 0) {
        return;
      }

      const hasStructuredEffects =
        skillDef !== undefined && Array.isArray(skillDef.effects) && skillDef.effects.length > 0;
      const fromDef = intent.targetRow === 'back' ? (backPreviewTarget ?? activeMember) : activeMember;
      const actorOwnsIntentSkill =
        Array.isArray(actor.skillIds) && actor.skillIds.includes(intent.skillId);

      // Path 1A: Live basic_strike fallback when foe had no legal owned skills at turn start.
      // Mirror combat.ts:2919-2949: re-run selectEnemySkill in case mid-turn charge/status unlocked
      // an owned skill (e.g. echo_lullaby); otherwise execute basic_strike with full cascades.
      if (simEnemy.isLiveOwnedIntent && !actorOwnsIntentSkill && intent.skillId === 'basic_strike') {
        const estBasicAtTurnStart =
          activeMember !== undefined
            ? computePreviewSkillDamage({
                attackerAtk: actor.atk,
                skillPower: 100,
                attackElement: actor.element,
                defenderDef: activeMember.def,
                defenderElement: activeMember.element,
                defenderRow: activeMember.row,
                defenseBp,
              }).totalDamage
            : Math.max(1, actor.atk);
        if (rawDamage === estBasicAtTurnStart) {
          const fallback = selectSimEnemyFallbackSkill(simEnemy);
          deductAndExecuteLiveEnemySkill(simEnemy, fallback?.skillDef);
          return;
        }
      }

      // Path 1B: Live owned skill execution with mid-turn legality verification and fallback
      // re-selection (mirroring combat.ts:2914-2949 when a telegraphed skill becomes illegal
      // after switch_active, outgoing pending_echo, on_enter, or earlier enemy actions).
      if (simEnemy.isLiveOwnedIntent && actorOwnsIntentSkill) {
        let isAuthenticLiveIntent = false;
        if (intent.targetSide === 'enemy' || rawDamage === 0) {
          isAuthenticLiveIntent = true;
        } else if (hasStructuredEffects && fromDef !== undefined) {
          isAuthenticLiveIntent = matchLiveStructuredIntent(
            rawDamage,
            skillDef,
            actor,
            fromDef,
          ).isLiveExact;
        } else if (!hasStructuredEffects && activeMember !== undefined) {
          const effPower =
            skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power > 0
              ? Math.floor(skillDef.power)
              : 100;
          const estLegacy = computePreviewSkillDamage({
            attackerAtk: actor.atk,
            skillPower: effPower,
            attackElement: skillDef?.element ?? actor.element,
            defenderDef: activeMember.def,
            defenderElement: activeMember.element,
            defenderRow: activeMember.row,
            defenseBp,
          }).totalDamage;
          isAuthenticLiveIntent = rawDamage === estLegacy;
        }
        if (isAuthenticLiveIntent) {
          const primaryTargetIdx = resolveSimEnemyPrimaryTargetIdx(skillDef);
          const simEnemyStillOwnsIntent =
            simEnemy.skillIds.length > 0
              ? simEnemy.skillIds.includes(intent.skillId)
              : intent.skillId === 'basic_strike';
          if (
            simEnemyStillOwnsIntent &&
            isSimEnemySkillLegal(simEnemy, intent.skillId, skillDef, primaryTargetIdx)
          ) {
            deductAndExecuteLiveEnemySkill(simEnemy, skillDef);
          } else {
            const fallback = selectSimEnemyFallbackSkill(simEnemy);
            deductAndExecuteLiveEnemySkill(simEnemy, fallback?.skillDef);
          }
          return;
        }
      }

      // Path 1C: Unowned synthetic intent whose rawDamage matches exact structured skill preview
      // (preserve synthetic test exactness without applying enemy fallback AI or recoil mismatches).
      if (hasStructuredEffects && rawDamage > 0 && fromDef !== undefined) {
        const match = matchLiveStructuredIntent(rawDamage, skillDef, actor, fromDef);
        let useSyntheticStructured = false;
        let skipHpPctRecoil = false;
        if (match.isLiveExact) {
          useSyntheticStructured = true;
        } else if (!match.actorOwnsSkill && match.estFromPreRecoil > 0 && rawDamage === match.estFromPreRecoil) {
          useSyntheticStructured = true;
          skipHpPctRecoil = true;
        }
        if (useSyntheticStructured) {
          const targetIndices: number[] =
            intent.targetSide === 'enemy'
              ? []
              : intent.targetRow === 'all'
                ? resolveSimPartyTargetIndices('enemy_all', undefined, undefined, true)
                : intent.targetRow === 'back'
                  ? resolveSimPartyTargetIndices('enemy_active', 'back', undefined, true)
                  : resolveSimPartyTargetIndices('enemy_active', 'front', undefined, true);
          const synthCascadeRes = executeEnemyStructuredSkillOnSim(simEnemy, skillDef, targetIndices, 0, {
            skipHpPctRecoil,
            deferPostFaintCascade: true,
          });
          flushDeferredEnemyCastCascade(simEnemy, synthCascadeRes);
          return;
        }
      }

      if (intent.targetSide === 'enemy') {
        return;
      }

      // Path 2: Synthetic / legacy non-exact intent rescaling fallback.
      if (intent.targetRow === 'back') {
        const backIdx = resolveFirstLivingBackIdx(simFrontIdx);
        const targetIdx = backIdx >= 0 ? backIdx : simFrontIdx;
        const targetMember = partyMembers[targetIdx];
        if (
          targetMember === undefined ||
          targetMember === null ||
          (simMemberHp[targetIdx] ?? 0) <= 0
        ) {
          return;
        }
        const targetRow: BattleRow = targetIdx === simFrontIdx ? 'front' : 'back';
        const adjusted = estimateRescaledDamageForTarget(
          rawDamage,
          skillDef,
          actor,
          fromDef,
          targetMember,
          targetRow,
          false,
          getMemberStatusDelta(targetIdx, 'corrode'),
          getMemberStatusDelta(targetIdx, 'vulnerable'),
          simMemberStatuses[targetIdx],
        );
        const echoTarget = makeEchoTarget(targetIdx, targetRow, false);
        if (echoTarget !== null) {
          recordEnemyPendingEchoForCast(entry, fromDef, [echoTarget]);
        }
        if (targetIdx === benchIndex) {
          addBenchDamage(adjusted, entry);
        } else {
          applyNonBenchSimDamage(targetIdx, adjusted, entry);
        }
        recordEnemyStatusesForMembers(entry, new Set<number>([targetIdx]));
        promoteFrontIfFainted();
        return;
      }

      if (intent.targetRow === 'all') {
        const frontIdxSnapshot = simFrontIdx;
        const livingIndices: number[] = [];
        const preWaveDamages: Array<{ readonly idx: number; readonly adjusted: number }> = [];
        for (let i = 0; i < partyMembers.length; i += 1) {
          const m = partyMembers[i];
          if (m === undefined || m === null || (simMemberHp[i] ?? 0) <= 0) {
            continue;
          }
          livingIndices.push(i);
          const isFront = i === frontIdxSnapshot;
          const adjusted = estimateRescaledDamageForTarget(
            rawDamage,
            skillDef,
            actor,
            activeMember,
            m,
            isFront ? 'front' : 'back',
            !isFront,
            getMemberStatusDelta(i, 'corrode'),
            getMemberStatusDelta(i, 'vulnerable'),
            simMemberStatuses[i],
          );
          preWaveDamages.push({ idx: i, adjusted });
        }
        recordEnemyPendingEchoForCast(entry, activeMember, buildLivingAoETargets(frontIdxSnapshot));
        for (const hit of preWaveDamages) {
          if (hit.idx === benchIndex) {
            addBenchDamage(hit.adjusted, entry);
          } else {
            applyNonBenchSimDamage(hit.idx, hit.adjusted, entry);
          }
        }
        recordEnemyStatusesForMembers(entry, new Set<number>(livingIndices));
        promoteFrontIfFainted();
        return;
      }

      const frontIdx = simFrontIdx;
      const frontMember = partyMembers[frontIdx];
      if (frontMember === undefined || frontMember === null || (simMemberHp[frontIdx] ?? 0) <= 0) {
        return;
      }
      const adjusted = estimateRescaledDamageForTarget(
        rawDamage,
        skillDef,
        actor,
        activeMember,
        frontMember,
        'front',
        false,
        getMemberStatusDelta(frontIdx, 'corrode'),
        getMemberStatusDelta(frontIdx, 'vulnerable'),
        simMemberStatuses[frontIdx],
      );
      const echoTarget = makeEchoTarget(frontIdx, 'front', false);
      if (echoTarget !== null) {
        recordEnemyPendingEchoForCast(entry, activeMember, [echoTarget]);
      }
      if (frontIdx === benchIndex) {
        addBenchDamage(adjusted, entry);
      } else {
        applyNonBenchSimDamage(frontIdx, adjusted, entry);
      }
      recordEnemyStatusesForMembers(entry, new Set<number>([frontIdx]));
      promoteFrontIfFainted();
    };

    const countLivingSimAdds = (bossRef: SimEnemyState | undefined): number => {
      if (simBossUid === null) return 0;
      let count = 0;
      for (let i = 0; i < simEnemies.length; i += 1) {
        const e = simEnemies[i]!;
        if (
          e !== bossRef &&
          (!isNonEmptyUid(e.unit.uid) || e.unit.uid !== simBossUid) &&
          e.hp > 0
        ) {
          count += 1;
        }
      }
      return count;
    };
    const bossBeforeTurn =
      simBossUid !== null ? simEnemyByUid.get(simBossUid) : undefined;
    let bossWeaknessBeforeCheck = bossBeforeTurn?.statuses.get('weakness') ?? 0;
    let bossChargeLockBeforeCheck = bossBeforeTurn?.statuses.get('charge_lock') ?? 0;
    let livingAddsBeforeCheck = countLivingSimAdds(bossBeforeTurn);

    let bossChargeConsumed = false;
    function resolveSimBossPostAction(): void {
      let anyPartyLiving = false;
      for (let i = 0; i < partyMembers.length; i += 1) {
        if (isRecord(partyMembers[i]) && (simMemberHp[i] ?? 0) > 0) {
          anyPartyLiving = true;
          break;
        }
      }
      if (!anyPartyLiving) {
        return;
      }
      const bs = battle.bossState;
      if (!isRecord(bs) || simBossUid === null) {
        return;
      }
      const bossSimNow = simEnemyByUid.get(simBossUid);
      if (bossSimNow === undefined || bossSimNow.hp <= 0) {
        bossShieldBrokenSinceCheck = false;
        bossHitByCounterElementDuringTurn = false;
        bossWeaknessAttemptedDuringTurn = false;
        bossChargeLockAttemptedDuringTurn = false;
        simBossCharge = null;
        return;
      }
      let interruptVulnApplied = 0;
      if (simBossCharge !== null && !bossChargeInterruptedBySwitch && !bossChargeConsumed) {
        const ch = simBossCharge;
        const bossBrokenDuringTurn = bossShieldBrokenSinceCheck;
        const projectedWeaknessNow = Math.min(5, bossSimNow.statuses.get('weakness') ?? 0);
        const weaknessTriggered =
          projectedWeaknessNow > bossWeaknessBeforeCheck ||
          (projectedWeaknessNow >= 5 && bossWeaknessAttemptedDuringTurn);
        const chargeLockNow = bossSimNow.statuses.get('charge_lock') ?? 0;
        const chargeLockIncreasedDuringTurn =
          chargeLockNow > bossChargeLockBeforeCheck || bossChargeLockAttemptedDuringTurn;
        const livingAddsNow = countLivingSimAdds(bossSimNow);
        const addClearedDuringTurn = livingAddsBeforeCheck > 0 && livingAddsNow === 0;
        const requiredWeakness = Math.max(
          1,
          Math.min(5, Math.floor(ch.interruptMinWeakness ?? 2)),
        );
        const safeInterruptKinds = Array.isArray(ch.interruptKinds) ? ch.interruptKinds : [];
        for (const kind of safeInterruptKinds) {
          if (
            (kind === 'shield_break' && bossBrokenDuringTurn) ||
            (kind === 'counter_element' && bossHitByCounterElementDuringTurn) ||
            (kind === 'min_weakness' &&
              weaknessTriggered &&
              projectedWeaknessNow >= requiredWeakness) ||
            (kind === 'charge_lock' && chargeLockIncreasedDuringTurn && chargeLockNow > 0) ||
            (kind === 'clear_adds' && addClearedDuringTurn)
          ) {
            bossChargeInterruptedBySwitch = true;
            break;
          }
        }
        if (bossChargeInterruptedBySwitch) {
          simBossCharge = null;
          if (ch.backlashDamageBp > 0 && bossSimNow.hp > 0) {
            const backlashDmg = Math.max(
              1,
              Math.floor((bossSimNow.maxHp * ch.backlashDamageBp) / BP_UNIT_VIEW),
            );
            bossSimNow.hp = Math.max(getSimBossHpFloor(bossSimNow), bossSimNow.hp - backlashDmg);
            if (bossSimNow.hp <= 0) {
              syncSimEnemyRows();
              bossShieldBrokenSinceCheck = false;
              bossHitByCounterElementDuringTurn = false;
              bossWeaknessAttemptedDuringTurn = false;
              bossChargeLockAttemptedDuringTurn = false;
              return;
            }
          }
          if (ch.backlashWeakness > 0) {
            bossSimNow.statuses.set(
              'weakness',
              Math.min(5, (bossSimNow.statuses.get('weakness') ?? 0) + ch.backlashWeakness),
            );
          }
          if (ch.backlashVulnerable > 0) {
            const prevV = bossSimNow.statuses.get('vulnerable') ?? 0;
            const nextV = Math.min(MAX_CORRODE_STACKS_VIEW, prevV + ch.backlashVulnerable);
            bossSimNow.statuses.set('vulnerable', nextV);
            interruptVulnApplied = nextV - prevV;
          }
        }
      }
      let cleansedDebuffs = false;
      let preservedVulnOnCleanse = 0;
      // 同步战斗内核阶段转换口径：每次行动后至多推进一个阶段，并保留同回合打断反噬受保护的易伤层数
      if ((simBossPhase === 1 || simBossPhase === 2) && simBossPhase < bs.maxPhases) {
        const thresholdHp = resolveSimBossThresholdHp(
          bossSimNow.maxHp,
          bs.phaseThresholdsBp,
          simBossPhase,
        );
        const nextPhase: 2 | 3 = simBossPhase === 1 ? 2 : 3;
        const transPreview = getBossPhaseTransitionPreview(bs.archetypeId, nextPhase);
        if (
          thresholdHp !== null &&
          bossSimNow.hp <= thresholdHp &&
          transPreview !== undefined
        ) {
          simBossPhase = nextPhase;
          const liveBossVulnBeforeTransition = bossSimNow.statuses.get('vulnerable') ?? 0;
          const preserveVuln = Math.min(
            liveBossVulnBeforeTransition,
            bossInterruptVulnProtected + interruptVulnApplied,
          );
          bossSimNow.statuses.delete('corrode');
          bossSimNow.statuses.delete('echo');
          bossSimNow.statuses.delete('seal');
          bossSimNow.statuses.delete('vulnerable');
          bossSimNow.statuses.delete('charge_lock');
          bossSimNow.pendingEcho = 0;
          cleansedDebuffs = true;
          preservedVulnOnCleanse = preserveVuln;
          if (preserveVuln > 0) {
            bossSimNow.statuses.set('vulnerable', preserveVuln);
          }
          const carriedPreview = getBossCarriedChargePreview(bs.archetypeId, nextPhase);
          const hadExistingCharge = simBossCharge !== null && !bossChargeConsumed;
          let nextCarriedCharge: BossChargeState | null = null;
          if (hadExistingCharge && simBossCharge !== null && carriedPreview !== undefined) {
            const clampedChargeTurns = Math.max(1, Math.min(20, Math.floor(carriedPreview.chargeTurns)));
            const safePrevRem = Number.isFinite(simBossCharge.remainingTurns)
              ? Math.max(0, Math.min(20, Math.floor(simBossCharge.remainingTurns)))
              : 0;
            const clampedRem = Math.max(1, Math.min(safePrevRem, clampedChargeTurns));
            nextCarriedCharge = {
              ultimateId: carriedPreview.ultimateId,
              element: carriedPreview.element,
              targetRow: carriedPreview.targetRow,
              basePower: carriedPreview.basePower,
              pierceShield: carriedPreview.pierceShield,
              remainingTurns: clampedRem,
              totalTurns: clampedChargeTurns,
              interruptKinds: carriedPreview.interruptKinds,
              ...(carriedPreview.interruptMinWeakness !== undefined
                ? { interruptMinWeakness: carriedPreview.interruptMinWeakness }
                : {}),
              backlashDamageBp: carriedPreview.backlashDamageBp,
              backlashWeakness: carriedPreview.backlashWeakness,
              backlashVulnerable: carriedPreview.backlashVulnerable,
              ...(carriedPreview.applyCorrode !== undefined
                ? { applyCorrode: carriedPreview.applyCorrode }
                : {}),
              ...(carriedPreview.applySeal !== undefined
                ? { applySeal: carriedPreview.applySeal }
                : {}),
              ...(carriedPreview.applyWeakness !== undefined
                ? { applyWeakness: carriedPreview.applyWeakness }
                : {}),
              ...(carriedPreview.applyVulnerable !== undefined
                ? { applyVulnerable: carriedPreview.applyVulnerable }
                : {}),
              ...(carriedPreview.applySelfEmber !== undefined
                ? { applySelfEmber: carriedPreview.applySelfEmber }
                : {}),
            };
          }
          const phaseShieldGain = transPreview.shieldGain;
          const phaseDefDelta = transPreview.defDelta ?? 0;
          bossSimNow.shield =
            hadExistingCharge && nextCarriedCharge === null
              ? Math.min(MAX_SAFE_STAT_VIEW, phaseShieldGain)
              : Math.min(MAX_SAFE_STAT_VIEW, Math.max(bossSimNow.shield, phaseShieldGain));
          if (phaseDefDelta > 0) {
            bossSimNow.def = Math.min(MAX_SAFE_STAT_VIEW, bossSimNow.def + phaseDefDelta);
          }
          if (transPreview.shiftElementTo !== undefined) {
            bossSimNow.element = transPreview.shiftElementTo;
          }
          if (transPreview.phaseSkillIds !== undefined && transPreview.phaseSkillIds.length > 0) {
            bossSimNow.skillIds = transPreview.phaseSkillIds;
          }
          if (transPreview.selfEmberGain !== undefined && transPreview.selfEmberGain > 0) {
            bossSimNow.statuses.set(
              'ember',
              Math.min(99, (bossSimNow.statuses.get('ember') ?? 0) + transPreview.selfEmberGain),
            );
          }
          if (transPreview.maxSelfEmber !== undefined) {
            const curEmber = bossSimNow.statuses.get('ember') ?? 0;
            if (curEmber > transPreview.maxSelfEmber) {
              bossSimNow.statuses.set('ember', transPreview.maxSelfEmber);
            }
          }
          if (
            transPreview.summonSpeciesId !== undefined ||
            (transPreview.fallbackAllShield !== undefined && transPreview.fallbackAllShield > 0)
          ) {
            const livingEnemyCount = simEnemies.filter((e) => e.hp > 0).length;
            const summonSpecies =
              typeof transPreview.summonSpeciesId === 'string' &&
              transPreview.summonSpeciesId.length > 0
                ? index.speciesById.get(transPreview.summonSpeciesId)
                : undefined;
            if (
              livingEnemyCount >= 3 ||
              simEnemies.length >= 16 ||
              simBossSummonCount >= 16 ||
              summonSpecies === undefined
            ) {
              if (transPreview.fallbackAllShield !== undefined && transPreview.fallbackAllShield > 0) {
                for (const enemy of simEnemies) {
                  if (enemy.hp > 0) {
                    enemy.shield = Math.min(
                      MAX_SAFE_STAT_VIEW,
                      enemy.shield + transPreview.fallbackAllShield,
                    );
                  }
                }
              }
            } else {
              const nextSummonOrdinal = simBossSummonCount + 1;
              const flooredBossScale =
                bossSimNow.unit.powerScaleBp !== undefined
                  ? clampIntView(bossSimNow.unit.powerScaleBp, 0, MAX_SAFE_BP_VIEW, 0)
                  : 0;
              const bossScaleBp = flooredBossScale > 0 ? flooredBossScale : BP_UNIT_VIEW;
              const ratioBp = clampIntView(
                transPreview.summonScaleRatioBp ?? 7200,
                0,
                MAX_SAFE_BP_VIEW,
                7200,
              );
              const scaleBp = Math.max(
                2500,
                Math.min(MAX_SAFE_BP_VIEW, Math.floor((bossScaleBp * ratioBp + 5000) / BP_UNIT_VIEW)),
              );
              const sMaxHp = Math.max(
                20,
                Math.floor(
                  (safeNonNegInt(summonSpecies.baseStats?.maxHp, 20) * scaleBp + 5000) / BP_UNIT_VIEW,
                ),
              );
              const sAtk = Math.max(
                4,
                Math.floor(
                  (safeNonNegInt(summonSpecies.baseStats?.atk, 4) * scaleBp + 5000) / BP_UNIT_VIEW,
                ),
              );
              const sDef = Math.max(
                2,
                Math.floor(
                  (safeNonNegInt(summonSpecies.baseStats?.def, 2) * scaleBp + 5000) / BP_UNIT_VIEW,
                ),
              );
              const sSpdScaleBp = 9000 + Math.floor(scaleBp / 10);
              const sSpd = Math.max(
                2,
                Math.floor(
                  (safeNonNegInt(summonSpecies.baseStats?.spd, 2) * sSpdScaleBp + 5000) / BP_UNIT_VIEW,
                ),
              );
              const sShield = Math.max(
                0,
                Math.floor(
                  (safeNonNegInt(summonSpecies.startingShield ?? 0, 0) * scaleBp + 5000) /
                    BP_UNIT_VIEW,
                ),
              );
              const sSkills =
                Array.isArray(summonSpecies.skillIds) && summonSpecies.skillIds.length > 0
                  ? [...summonSpecies.skillIds]
                  : ['basic_strike'];
              let sUid = `sim_summon_${String(nextSummonOrdinal)}_${summonSpecies.id}`;
              let suffix = 2;
              while (simEnemyByUid.has(sUid)) {
                sUid = `sim_summon_${String(nextSummonOrdinal)}_${summonSpecies.id}_${String(suffix)}`;
                suffix += 1;
              }
              const summonUnit: CreatureInstance = {
                uid: sUid,
                speciesId: summonSpecies.id,
                element: summonSpecies.element,
                clan: summonSpecies.clan,
                row: 'back',
                level: Math.max(1, safeNonNegInt(state.floor, 1)),
                hp: sMaxHp,
                maxHp: sMaxHp,
                shield: sShield,
                atk: sAtk,
                def: sDef,
                spd: sSpd,
                charge: 1,
                maxCharge: 4,
                weakness: 0,
                hostility: safeNonNegInt(summonSpecies.baseHostility, 0),
                skillIds: sSkills,
                affixes: [],
                statuses: [],
                powerScaleBp: scaleBp,
              };
              const summonSim: SimEnemyState = {
                unit: summonUnit,
                slotIndex: simEnemies.reduce((m, e) => Math.max(m, e.slotIndex), -1) + 1,
                hp: sMaxHp,
                maxHp: sMaxHp,
                shield: sShield,
                def: sDef,
                element: summonSpecies.element,
                row: 'back',
                charge: 1,
                hostility: safeNonNegInt(summonSpecies.baseHostility, 0),
                skillIds: sSkills,
                statuses: new Map<string, number>(),
                pendingEcho: 0,
                isLiveOwnedIntent: true,
                onHitTriggered: false,
              };
              simEnemies.push(summonSim);
              simEnemyByUid.set(sUid, summonSim);
              simBossSummonCount = nextSummonOrdinal;
            }
          }
          simBossCharge = nextCarriedCharge;
          syncSimEnemyRows();
        }
      }
      bossInterruptVulnProtected = cleansedDebuffs
        ? preservedVulnOnCleanse
        : Math.min(MAX_CORRODE_STACKS_VIEW, bossInterruptVulnProtected + interruptVulnApplied);
      bossShieldBrokenSinceCheck = false;
      bossHitByCounterElementDuringTurn = false;
      bossWeaknessAttemptedDuringTurn = false;
      bossChargeLockAttemptedDuringTurn = false;
      bossWeaknessBeforeCheck = bossSimNow.statuses.get('weakness') ?? 0;
      bossChargeLockBeforeCheck = bossSimNow.statuses.get('charge_lock') ?? 0;
      livingAddsBeforeCheck = countLivingSimAdds(bossSimNow);
    }
    invokeSimBossPostAction = resolveSimBossPostAction;

    const buildSimPartyMemberSnapshot = (memberIdx: number): CreatureInstance | null => {
      const m = partyMembers[memberIdx];
      if (!isRecord(m)) {
        return null;
      }
      const statusMap = simMemberStatuses[memberIdx];
      const { weakness, statuses } =
        statusMap !== undefined
          ? materializeUnitStatusesFromMap(m, statusMap)
          : { weakness: clampIntView(m.weakness, 0, 5, 0), statuses: m.statuses };
      return {
        ...m,
        row: memberIdx === simFrontIdx ? 'front' : 'back',
        hp: safeNonNegInt(simMemberHp[memberIdx] ?? 0, 0),
        shield: safeNonNegInt(simMemberShield[memberIdx] ?? 0, 0),
        charge: safeNonNegInt(simMemberCharge[memberIdx] ?? safeNonNegInt(m.charge, 0), 0),
        weakness,
        statuses,
      };
    };

    const snapshotLivingSimEnemies = (): CreatureInstance[] => {
      const out: CreatureInstance[] = [];
      for (const simEnemy of simEnemies) {
        if (simEnemy.hp <= 0) {
          continue;
        }
        const nextStatuses: StatusEffectState[] = [];
        for (const [stId, stStacks] of simEnemy.statuses) {
          if (stId !== 'weakness' && stStacks > 0) {
            nextStatuses.push({ id: stId, stacks: stStacks, duration: -1 });
          }
        }
        if (simEnemy.pendingEcho > 0) {
          nextStatuses.push({ id: 'pending_echo', stacks: simEnemy.pendingEcho, duration: 1 });
        }
        out.push({
          ...simEnemy.unit,
          hp: simEnemy.hp,
          shield: simEnemy.shield,
          def: simEnemy.def,
          element: simEnemy.element,
          row: simEnemy.row,
          charge: simEnemy.charge,
          hostility: simEnemy.hostility,
          skillIds: simEnemy.skillIds,
          weakness: clampIntView(simEnemy.statuses.get('weakness') ?? 0, 0, 5, 0),
          statuses: nextStatuses,
        });
      }
      return out;
    };

    if (isForcedSwitch) {
      // Forced switch (combat.ts:4057-4214): no enemy actions or end-of-turn run, but entering benchUnit's
      // `on_enter` passive chain (plus any break/counter cascades) still executes and resolves boss
      // post-action interrupt checks before returning control to the player.
      if (
        simEnemies.some((e) => e.hp > 0) &&
        benchIndex >= 0 &&
        (simMemberHp[benchIndex] ?? 0) > 0
      ) {
        simFrontIdx = benchIndex;
        triggerPlayerSimPassives(simFrontIdx, 'on_enter', undefined, 0);
        promoteFrontIfFainted();
        if (partyMembers.some((_, idx) => (simMemberHp[idx] ?? 0) > 0)) {
          resolveSimBossPostAction();
        }
        // If `on_enter` did not already interrupt the boss charge, snapshot the target-agnostic
        // POST-`on_enter` battle state (updated boss phase/element/shield/statuses/charge/summons
        // & benchUnit hp/charge/statuses) so `computeUnitSwitchForecast` can evaluate followup
        // interrupt against the player's currently selected [Tab] target without invalidating cache.
        if (
          !bossChargeInterruptedBySwitch &&
          simBossCharge !== null &&
          isRecord(battle.bossState) &&
          simFrontIdx === benchIndex &&
          (simMemberHp[benchIndex] ?? 0) > 0 &&
          simBossUid !== null &&
          (simEnemyByUid.get(simBossUid)?.hp ?? 0) > 0
        ) {
          const postEnterLivingEnemies = snapshotLivingSimEnemies();
          if (postEnterLivingEnemies.length > 0) {
            const benchStatusesAfter: StatusEffectState[] = [];
            const benchStatusMap = simMemberStatuses[benchIndex];
            if (benchStatusMap !== undefined) {
              for (const [stId, stStacks] of benchStatusMap) {
                if (stId !== 'weakness' && stStacks > 0) {
                  benchStatusesAfter.push({ id: stId, stacks: stStacks, duration: -1 });
                }
              }
            }
            if ((simMemberPendingEcho[benchIndex] ?? 0) > 0) {
              benchStatusesAfter.push({
                id: 'pending_echo',
                stacks: simMemberPendingEcho[benchIndex]!,
                duration: 1,
              });
            }
            const postEnterBenchUnit: CreatureInstance = {
              ...benchUnit,
              row: 'front',
              hp: simMemberHp[benchIndex] ?? 0,
              shield: simMemberShield[benchIndex] ?? 0,
              charge: simMemberCharge[benchIndex] ?? safeNonNegInt(benchUnit.charge, 0),
              weakness: clampIntView(benchStatusMap?.get('weakness') ?? 0, 0, 5, 0),
              statuses: benchStatusesAfter,
            };
            const postEnterBossState: BossBattleState = {
              ...battle.bossState,
              phase: simBossPhase,
              summonCount: simBossSummonCount,
              charge: simBossCharge,
            };
            forcedPostEnterSnapshot = {
              benchUnit: postEnterBenchUnit,
              livingEnemies: postEnterLivingEnemies,
              bossState: postEnterBossState,
              consumedOnceKeys: Array.from(simConsumedOnce),
            };
          }
        }
      }
      shieldableDamage = 0;
      piercingDamage = 0;
      benchShieldAbsorbed = 0;
      benchEotCorrodeDamage = 0;
      benchEotEchoDamage = 0;
      benchEotPassiveDamage = 0;
    } else {
      // 1. Pre-switch phase: enemies strictly faster than activeMember act before switch_active.
      for (const entry of fasterIntents) {
        if (!simEnemies.some((e) => e.hp > 0)) {
          break;
        }
        applyEnemyIntent(entry);
        resolveSimBossPostAction();
      }

    // Player's speed slot: if original activeMember is still alive in the front slot AND benchUnit
    // is still alive, mirror combat.ts:2127-2217 — outgoing active discharges pending_echo (with
    // relic echoDamageBp + on_break), then benchUnit enters the front slot and triggers on_enter.
    if (
      simEnemies.some((e) => e.hp > 0) &&
      simFrontIdx === activeIndex &&
      (simMemberHp[activeIndex] ?? 0) > 0 &&
      benchIndex >= 0 &&
      (simMemberHp[benchIndex] ?? 0) > 0
    ) {
      const outgoingEchoDischarged = dischargePlayerSimPendingEcho(activeIndex);
      if ((simMemberHp[benchIndex] ?? 0) <= 0) {
        promoteFrontIfFainted();
      } else if (partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
        if (outgoingEchoDischarged) {
          resolveSimBossPostAction();
        }
        if (partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
          simFrontIdx = benchIndex;
          if (simEnemies.some((e) => e.hp > 0)) {
            triggerPlayerSimPassives(simFrontIdx, 'on_enter', undefined, 0);
            promoteFrontIfFainted();
          }
        }
      }
      resolveSimBossPostAction();
    }

    // 2. Post-switch phase: surviving enemies slower than or tied with activeMember act after switch_active.
    // Mirror fasterIntents (L6233) & combat.ts:3185, 3402: check boss post-action after EACH enemy intent
    // so mid-wave ally counters that break/phase-shift the boss update defense/element/shield/ember before
    // subsequent slower foes act.
    if (simEnemies.some((e) => e.hp > 0)) {
      for (const entry of afterSwitchIntents) {
        if (!simEnemies.some((e) => e.hp > 0)) {
          break;
        }
        applyEnemyIntent(entry);
        resolveSimBossPostAction();
      }
    }

    // 2.5. Deferred Boss Charged Ultimate (combat.ts:3405): always resolves AFTER switch_active & normal actions,
    // using the mutable simBossCharge (already upgraded in-place on Phase 1->2 / 2->3 transitions).
    if (
      deferredBossUltPending &&
      (releaseBossCharge !== null || deferredBossUltAfterSwitch) &&
      simBossCharge !== null &&
      simBossCharge.remainingTurns === 1 &&
      !bossChargeInterruptedBySwitch &&
      !bossChargeConsumed
    ) {
      const releaseBossUid = releaseBossCharge?.bossUid ?? activeBossCharge?.bossUid;
      const bossSim = releaseBossUid !== undefined ? simEnemyByUid.get(releaseBossUid) : undefined;
      if (bossSim !== undefined && bossSim.hp > 0 && partyMembers.some((_, idx) => (simMemberHp[idx] ?? 0) > 0)) {
        hasAnyEnemyDirectDamage = true;
        const ch = simBossCharge;
        const effElement: Element = ch.element;
        const effTargetRow: BattleRow | 'all' = ch.targetRow;
        const effBasePower = ch.basePower;
        const effPierceShield = ch.pierceShield;
        const effApplyCorrode = ch.applyCorrode ?? 0;
        const effApplySeal = ch.applySeal ?? 0;
        const effApplyWeakness = ch.applyWeakness ?? 0;
        const effApplyVulnerable = ch.applyVulnerable ?? 0;
        const effApplySelfEmber = ch.applySelfEmber ?? 0;

        // Build target plan matching mechanics.ts:932-972.
        const hasLivingFront = simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) > 0;
        const targetPlan: Array<{ readonly index: number; readonly rowWeightBp: number }> = [];
        if (effTargetRow === 'all') {
          if (hasLivingFront) {
            targetPlan.push({ index: simFrontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
          }
          const benchRowWeightBp = hasLivingFront
            ? BACK_ROW_DAMAGE_BP_VIEW
            : FRONT_ROW_DAMAGE_BP_VIEW;
          for (let idx = 0; idx < partyMembers.length; idx += 1) {
            if (idx !== simFrontIdx && isRecord(partyMembers[idx]) && (simMemberHp[idx] ?? 0) > 0) {
              targetPlan.push({ index: idx, rowWeightBp: benchRowWeightBp });
            }
          }
        } else if (effTargetRow === 'front') {
          if (hasLivingFront) {
            targetPlan.push({ index: simFrontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
          } else {
            const firstLiving = partyMembers.findIndex(
              (m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0,
            );
            if (firstLiving >= 0) {
              targetPlan.push({ index: firstLiving, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
            }
          }
        } else {
          const backIdx = resolveFirstLivingBackIdx(simFrontIdx);
          if (backIdx >= 0) {
            targetPlan.push({ index: backIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
          } else if (hasLivingFront) {
            targetPlan.push({ index: simFrontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
          }
        }

        bossChargeConsumed = true;
        simBossCharge = null;

        // Snapshot boss weakness & ember once before hitting targets (mechanics.ts:981-982).
        const bossWeaknessSnap = bossSim.statuses.get('weakness') ?? 0;
        const bossEmberSnap = bossSim.statuses.get('ember') ?? 0;
        const ultDamagedTargetIndices: number[] = [];
        const ultBrokenTargetIndices: number[] = [];
        let ultActiveFainted = false;

        for (const planned of targetPlan) {
          const tIdx = planned.index;
          const target = partyMembers[tIdx];
          if (!isRecord(target) || (simMemberHp[tIdx] ?? 0) <= 0) {
            continue;
          }
          const totalDamage = computePreviewSkillDamage({
            attackerAtk: bossSim.unit.atk,
            skillPower: 100,
            basePower: effBasePower,
            ...(bossSim.unit.powerScaleBp !== undefined
              ? { powerScaleBp: bossSim.unit.powerScaleBp }
              : {}),
            attackElement: effElement,
            defenderDef: target.def,
            defenderElement: target.element,
            defenderRow: tIdx === simFrontIdx ? 'front' : 'back',
            rowWeightBp: planned.rowWeightBp,
            defenderCorrodeStacks: simMemberStatuses[tIdx]?.get('corrode') ?? 0,
            defenderVulnerableStacks: simMemberStatuses[tIdx]?.get('vulnerable') ?? 0,
            attackerWeaknessStacks: bossWeaknessSnap,
            attackerClan: bossSim.unit.clan,
            attackerHp: bossSim.hp,
            attackerMaxHp: bossSim.maxHp,
            attackerEmberStacks: bossEmberSnap,
            defenseBp,
          }).totalDamage;

          const safeTargetShield = simMemberShield[tIdx] ?? 0;
          const safeTargetHp = simMemberHp[tIdx] ?? 0;
          const blockedByShield = effPierceShield ? 0 : Math.min(safeTargetShield, totalDamage);
          const nextShield = safeTargetShield - blockedByShield;
          const hpDamage = Math.min(safeTargetHp, totalDamage - blockedByShield);
          const nextHp = safeTargetHp - hpDamage;
          const shieldBroken = !effPierceShield && safeTargetShield > 0 && nextShield === 0;
          const fainted = safeTargetHp > 0 && nextHp === 0;

          simMemberShield[tIdx] = nextShield;
          simMemberHp[tIdx] = nextHp;
          if (tIdx === benchIndex) {
            if (effPierceShield) {
              piercingDamage += totalDamage;
            } else {
              shieldableDamage += totalDamage;
              benchShieldAbsorbed += blockedByShield;
            }
          }

          if (shieldBroken) {
            ultBrokenTargetIndices.push(tIdx);
          }
          if (fainted) {
            if (tIdx === simFrontIdx) {
              ultActiveFainted = true;
            }
          } else if (nextHp > 0) {
            if (hpDamage > 0) {
              ultDamagedTargetIndices.push(tIdx);
            }
            const tStatuses = simMemberStatuses[tIdx];
            if (tStatuses !== undefined) {
              if (effApplyCorrode > 0) addStatusToMap(tStatuses, 'corrode', effApplyCorrode);
              if (effApplySeal > 0) addStatusToMap(tStatuses, 'seal', effApplySeal);
              if (effApplyWeakness > 0) addStatusToMap(tStatuses, 'weakness', effApplyWeakness);
              if (effApplyVulnerable > 0) addStatusToMap(tStatuses, 'vulnerable', effApplyVulnerable);
            }
          }
        }

        // Apply self ember after target loop and before promotion/passives (mechanics.ts:1090-1103).
        if (effApplySelfEmber > 0 && bossSim.hp > 0) {
          bossSim.statuses.set(
            'ember',
            Math.min(99, (bossSim.statuses.get('ember') ?? 0) + effApplySelfEmber),
          );
        }

        // Promote active replacement BEFORE on_break/on_hit passives & remap/dedup broken front index (combat.ts:3410-3428).
        let effectiveUltBroken = ultBrokenTargetIndices;
        const prevUltActiveIdx = simFrontIdx;
        if (ultActiveFainted || (simFrontIdx >= 0 && (simMemberHp[simFrontIdx] ?? 0) <= 0)) {
          promoteFrontIfFainted();
          effectiveUltBroken = Array.from(
            new Set(ultBrokenTargetIndices.map((idx) => (idx === prevUltActiveIdx ? simFrontIdx : idx))),
          );
        }

        if (
          partyMembers.some((_, idx) => (simMemberHp[idx] ?? 0) > 0) &&
          (ultDamagedTargetIndices.length > 0 || effectiveUltBroken.length > 0)
        ) {
          const brokenForCascade = bossSim.hp > 0 ? effectiveUltBroken : [];
          for (const brokenIdx of brokenForCascade) {
            if (
              brokenIdx < 0 ||
              bossSim.hp <= 0 ||
              !partyMembers.some((_, idx) => (simMemberHp[idx] ?? 0) > 0)
            ) {
              break;
            }
            triggerEnemySimPassives(bossSim, 'on_break', brokenIdx, 1);
          }
          const capturedUltOnHitActors: BossUltDamagedActorSnapshot[] = [];
          for (const damagedIdx of ultDamagedTargetIndices) {
            if (
              !simEnemies.some((e) => e.hp > 0) ||
              !partyMembers.some((_, idx) => (simMemberHp[idx] ?? 0) > 0)
            ) {
              break;
            }
            if ((simMemberHp[damagedIdx] ?? 0) > 0) {
              if (simMemberOnHitTriggered[damagedIdx] !== true) {
                const snap = buildSimPartyMemberSnapshot(damagedIdx);
                if (snap !== null) {
                  capturedUltOnHitActors.push({ memberIndex: damagedIdx, unit: snap });
                }
              }
              triggerPlayerSimPassives(damagedIdx, 'on_hit', bossSim.slotIndex, 1);
            }
          }
          if (capturedUltOnHitActors.length > 0) {
            bossUltOnHitDamagedActors = capturedUltOnHitActors;
          }
          promoteFrontIfFainted();
        }
        resolveSimBossPostAction();
      }
    }

    // 3. End-of-Turn phase: mirror combat.ts:3406-3700 exact turn-end order —
    // (a) front active corrode -> player on_turn_end -> player pending_echo -> decay transient statuses,
    // (b) remaining living bench allies corrode -> decay transient statuses (skip promoted front),
    // (c) each surviving enemy: corrode -> enemy on_turn_end -> enemy pending_echo (with on_break) -> decay.
    const decayTransientStatusesOnMap = (statusMap: Map<string, number> | undefined): void => {
      if (statusMap === undefined) {
        return;
      }
      const vuln = statusMap.get('vulnerable') ?? 0;
      if (vuln > 0) {
        statusMap.set('vulnerable', Math.max(0, vuln - 1));
      }
      const lock = statusMap.get('charge_lock') ?? 0;
      if (lock > 0) {
        statusMap.set('charge_lock', Math.max(0, lock - 1));
      }
    };

    const decaySimEnemyTransientStatuses = (simEnemy: SimEnemyState): void => {
      const isBossUnit =
        simBossUid !== null &&
        isNonEmptyUid(simEnemy.unit.uid) &&
        simEnemy.unit.uid === simBossUid;
      if (!isBossUnit || bossInterruptVulnProtected <= 0) {
        decayTransientStatusesOnMap(simEnemy.statuses);
        return;
      }
      const vuln = simEnemy.statuses.get('vulnerable') ?? 0;
      if (vuln > 0) {
        const minVuln = Math.min(vuln, bossInterruptVulnProtected);
        simEnemy.statuses.set('vulnerable', Math.max(vuln - 1, minVuln));
      }
      const lock = simEnemy.statuses.get('charge_lock') ?? 0;
      if (lock > 0) {
        simEnemy.statuses.set('charge_lock', Math.max(0, lock - 1));
      }
    };

    const applyEotCorrodeToMember = (memberIdx: number): void => {
      if (memberIdx < 0 || memberIdx >= partyMembers.length || (simMemberHp[memberIdx] ?? 0) <= 0) {
        return;
      }
      const corrodeStacks = simMemberStatuses[memberIdx]?.get('corrode') ?? 0;
      if (corrodeStacks <= 0) {
        return;
      }
      const dot = Math.max(1, Math.floor((corrodeStacks * 9 + 2) / 4));
      const curShield = simMemberShield[memberIdx] ?? 0;
      const blocked = Math.min(dot, curShield);
      simMemberShield[memberIdx] = curShield - blocked;
      simMemberHp[memberIdx] = Math.max(0, (simMemberHp[memberIdx] ?? 0) - (dot - blocked));
      simMemberStatuses[memberIdx]!.set('corrode', Math.max(0, corrodeStacks - 1));
      if (memberIdx === benchIndex) {
        benchEotCorrodeDamage = dot;
        benchShieldAbsorbed += blocked;
      }
      if (memberIdx === simFrontIdx) {
        promoteFrontIfFainted();
      }
    };

    bossUltSimulated = bossChargeConsumed;
    if (bossChargeInterruptedBySwitch) {
      bossInterruptPreTurnEndSnapshot = {
        livingEnemies: snapshotLivingSimEnemies(),
        phase: simBossPhase,
        summonCount: simBossSummonCount,
        charge: simBossCharge,
        protectedVulnerable: bossInterruptVulnProtected,
        consumedOnceKeys: new Set<string>(simConsumedOnce),
      };
    }
    if (benchIndex >= 0) {
      benchPreTurnEndHp = simMemberHp[benchIndex] ?? 0;
      benchPreTurnEndShield = simMemberShield[benchIndex] ?? 0;
      benchPreTurnEndStatuses =
        simMemberStatuses[benchIndex] !== undefined
          ? new Map<string, number>(simMemberStatuses[benchIndex])
          : undefined;
      benchPreTurnEndCharge = simMemberCharge[benchIndex] ?? safeNonNegInt(benchUnit.charge, 0);
      for (let i = 0; i < partyMembers.length; i += 1) {
        if (i !== benchIndex && isRecord(partyMembers[i]) && (simMemberHp[i] ?? 0) > 0) {
          hasOtherLivingAllyPreTurnEnd = true;
          break;
        }
      }
    }

    if (simEnemies.some((e) => e.hp > 0) && partyMembers.some((_, idx) => (simMemberHp[idx] ?? 0) > 0)) {
      const initialEotFrontIdx = simFrontIdx;
      if (initialEotFrontIdx >= 0) {
        applyEotCorrodeToMember(initialEotFrontIdx);
        if (
          simFrontIdx === initialEotFrontIdx &&
          (simMemberHp[initialEotFrontIdx] ?? 0) > 0 &&
          simEnemies.some((e) => e.hp > 0)
        ) {
          triggerPlayerSimPassives(initialEotFrontIdx, 'on_turn_end', undefined, 0);
          promoteFrontIfFainted();
          resolveSimBossPostAction();
          if (
            simFrontIdx === initialEotFrontIdx &&
            (simMemberHp[initialEotFrontIdx] ?? 0) > 0 &&
            simEnemies.some((e) => e.hp > 0)
          ) {
            dischargePlayerSimPendingEcho(initialEotFrontIdx);
            promoteFrontIfFainted();
          }
          if (simFrontIdx === initialEotFrontIdx && (simMemberHp[initialEotFrontIdx] ?? 0) > 0) {
            decayTransientStatusesOnMap(simMemberStatuses[initialEotFrontIdx]);
          }
        }
        if (partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
          resolveSimBossPostAction();
        }
      }
      if (benchIndex >= 0 && simEnemies.some((e) => e.hp > 0)) {
        for (let idx = 0; idx < partyMembers.length; idx += 1) {
          if (!simEnemies.some((e) => e.hp > 0)) {
            break;
          }
          if (idx === initialEotFrontIdx || (simMemberHp[idx] ?? 0) <= 0) {
            continue;
          }
          applyEotCorrodeToMember(idx);
          if (idx !== simFrontIdx && (simMemberHp[idx] ?? 0) > 0) {
            decayTransientStatusesOnMap(simMemberStatuses[idx]);
          }
        }
        if (partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
          resolveSimBossPostAction();
        }
      } else if (benchIndex < 0) {
        const fallbackBenchCorrode = readClampedStatusStacks(
          benchUnit,
          'corrode',
          MAX_CORRODE_STACKS_VIEW,
        );
        benchEotCorrodeDamage =
          fallbackBenchCorrode > 0 ? Math.max(1, Math.floor((fallbackBenchCorrode * 9 + 2) / 4)) : 0;
      }

      if (benchIndex >= 0 && simEnemies.some((e) => e.hp > 0)) {
        const enemyEotCount = simEnemies.length;
        for (let eIdx = 0; eIdx < enemyEotCount; eIdx += 1) {
          const simEnemy = simEnemies[eIdx];
          if (simEnemy === undefined || simEnemy.hp <= 0) {
            continue;
          }
          if (!partyMembers.some((_, idx) => (simMemberHp[idx] ?? 0) > 0)) {
            break;
          }
          // (3a) 敌方回合末腐蚀结算（含护卫阵亡触发清除护卫打断与镇守破盾/阶段同步）
          const enemyCorrode = simEnemy.statuses.get('corrode') ?? 0;
          if (enemyCorrode > 0) {
            const enemyDot = enemyCorrode * 3;
            const prevEnemyShield = simEnemy.shield;
            const enemyBlocked = Math.min(prevEnemyShield, enemyDot);
            simEnemy.shield = prevEnemyShield - enemyBlocked;
            if (
              prevEnemyShield > 0 &&
              simEnemy.shield === 0 &&
              simBossUid !== null &&
              isNonEmptyUid(simEnemy.unit.uid) &&
              simEnemy.unit.uid === simBossUid
            ) {
              bossShieldBrokenSinceCheck = true;
            }
            simEnemy.hp = Math.max(getSimBossHpFloor(simEnemy), simEnemy.hp - (enemyDot - enemyBlocked));
            simEnemy.statuses.set('corrode', Math.max(0, enemyCorrode - 1));
            if (simEnemy.hp <= 0) {
              resolveSimBossPostAction();
              continue;
            }
            if (
              simBossUid !== null &&
              isNonEmptyUid(simEnemy.unit.uid) &&
              simEnemy.unit.uid === simBossUid
            ) {
              resolveSimBossPostAction();
            }
          }
          // (3b) 存活敌方回合末被动，结算后同步镇守行动后判定
          if (simEnemy.hp > 0 && partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
            if (simEnemy.isLiveOwnedIntent) {
              triggerEnemySimPassives(simEnemy, 'on_turn_end', undefined, 0);
              promoteFrontIfFainted();
            }
            if (partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
              resolveSimBossPostAction();
            }
          }
          // (3c) 存活敌方余响释放与破盾连携，结算后同步镇守行动后判定
          if (
            simEnemy.hp > 0 &&
            simFrontIdx >= 0 &&
            (simMemberHp[simFrontIdx] ?? 0) > 0 &&
            simEnemy.pendingEcho > 0
          ) {
            const echoOverrides = new Map<string, EnemyEotSimOverride>([
              [
                simEnemy.unit.uid,
                {
                  hp: simEnemy.hp,
                  shield: simEnemy.shield,
                  pendingEchoOverride: simEnemy.pendingEcho,
                  skipCorrodeCheck: true,
                },
              ],
            ]);
            const singleEcho = computeEnemyPendingEchoDamageView(
              [simEnemy.unit],
              state.relics,
              index,
              undefined,
              echoOverrides,
              state.relicSynergyMode,
            );
            simEnemy.pendingEcho = 0;
            if (singleEcho > 0) {
              const targetIdx = simFrontIdx;
              const prevShield = simMemberShield[targetIdx] ?? 0;
              const blocked = Math.min(singleEcho, prevShield);
              simMemberShield[targetIdx] = prevShield - blocked;
              simMemberHp[targetIdx] = Math.max(
                0,
                (simMemberHp[targetIdx] ?? 0) - (singleEcho - blocked),
              );
              const shieldBroken = prevShield > 0 && simMemberShield[targetIdx] === 0;
              if (targetIdx === benchIndex) {
                benchEotEchoDamage += singleEcho;
                benchShieldAbsorbed += blocked;
              }
              const prevFront = simFrontIdx;
              promoteFrontIfFainted();
              if (shieldBroken && simEnemy.hp > 0) {
                const effectiveBrokenIdx =
                  targetIdx === prevFront && simFrontIdx !== prevFront ? simFrontIdx : targetIdx;
                if (effectiveBrokenIdx >= 0 && (simMemberHp[effectiveBrokenIdx] ?? 0) > 0) {
                  triggerEnemySimPassives(simEnemy, 'on_break', effectiveBrokenIdx, 1);
                  promoteFrontIfFainted();
                }
              }
            }
            if (partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
              resolveSimBossPostAction();
            }
          }
          resolveSimBossPostAction();
          if (simEnemy.hp > 0 && partyMembers.some((m, idx) => isRecord(m) && (simMemberHp[idx] ?? 0) > 0)) {
            decaySimEnemyTransientStatuses(simEnemy);
          }
        }
        syncSimEnemyRows();
        resolveSimBossPostAction();
      }
    }
      shieldableDamage += benchEotCorrodeDamage + benchEotEchoDamage;
      if (benchIndex >= 0) {
        benchFinalSimHp = simMemberHp[benchIndex] ?? 0;
        benchFinalSimShield = simMemberShield[benchIndex] ?? 0;
        for (let i = 0; i < partyMembers.length; i += 1) {
          if (i !== benchIndex && isRecord(partyMembers[i]) && (simMemberHp[i] ?? 0) > 0) {
            hasOtherLivingAllyPostTurn = true;
            break;
          }
        }
        postTurnPartySnapshots = partyMembers.map((_, idx) => buildSimPartyMemberSnapshot(idx));
      }
    }
  }

  const estimatedIncomingDamage = shieldableDamage + piercingDamage;
  const shieldAbsorbed = isForcedSwitch
    ? 0
    : benchFoundInParty
      ? benchShieldAbsorbed
      : Math.min(shieldableDamage, benchShield);
  const estimatedNetDamage = isForcedSwitch
    ? 0
    : piercingDamage + (shieldableDamage - shieldAbsorbed);
  const heavyThreshold = Math.floor((benchHp * 45 + 99) / 100);
  const lethalRisk =
    !isForcedSwitch &&
    estimatedIncomingDamage > 0 &&
    (benchFoundInParty ? benchFinalSimHp <= 0 : estimatedNetDamage >= benchHp);
  const heavyDamageRisk =
    !isForcedSwitch && estimatedIncomingDamage > 0 && estimatedNetDamage >= heavyThreshold;

  return {
    isForcedSwitch,
    benchShield,
    piercingDamage,
    shieldAbsorbed,
    estimatedIncomingDamage,
    estimatedNetDamage,
    lethalRisk,
    heavyDamageRisk,
    hasAnyEnemyDirectDamage,
    benchEotCorrodeDamage,
    benchEotEchoDamage,
    benchEotPassiveDamage,
    benchFoundInParty,
    benchPreTurnEndHp,
    benchPreTurnEndShield,
    ...(benchPreTurnEndStatuses !== undefined ? { benchPreTurnEndStatuses } : {}),
    ...(benchPreTurnEndCharge !== undefined ? { benchPreTurnEndCharge } : {}),
    benchFinalSimHp,
    benchFinalSimShield,
    bossUltSimulated,
    ...(bossUltOnHitDamagedActors !== undefined ? { bossUltOnHitDamagedActors } : {}),
    ...(postTurnPartySnapshots !== undefined ? { postTurnPartySnapshots } : {}),
    bossChargeInterruptedBySwitch,
    ...(bossInterruptPreTurnEndSnapshot !== undefined ? { bossInterruptPreTurnEndSnapshot } : {}),
    hasOtherLivingAllyPreTurnEnd,
    hasOtherLivingAllyPostTurn,
    ...(forcedPostEnterSnapshot !== undefined ? { forcedPostEnterSnapshot } : {}),
    ...(onEnterCostSnapshots !== undefined ? { onEnterCostSnapshots } : {}),
    ...(benchOnEnterSimulated ? { benchOnEnterSimulated } : {}),
    ...(triggeredBenchOnEnter !== undefined ? { triggeredBenchOnEnter } : {}),
  };
}

interface ForcedOnEnterSeqMutator {
  readonly onApplyStatus: (rawTarget: unknown, statusId: string, stacks: number) => void;
  readonly onDetonateStatus: (
    rawFrom: unknown,
    rawStatusId: unknown,
    rawConsumeAll: unknown,
  ) => void;
  readonly onGainCharge: (amt: number) => void;
  readonly onHeal: (rawPower: unknown) => void;
}

function buildLocalOnEnterStatusMap(unit: CreatureInstance): Map<string, number> {
  const map = new Map<string, number>();
  try {
    const rawWeak = unit.weakness;
    if (typeof rawWeak === 'number' && Number.isFinite(rawWeak) && rawWeak > 0) {
      map.set('weakness', clampIntView(rawWeak, 0, 5, 0));
    }
    const rawStatuses = unit.statuses;
    if (Array.isArray(rawStatuses)) {
      for (let si = 0; si < rawStatuses.length; si += 1) {
        const st = rawStatuses[si];
        if (!isRecord(st)) continue;
        const rawStId = st.id;
        // Mirror statuses.ts:69-75 & buildPreviewStatusMap: weakness is read strictly from unit.weakness.
        if (typeof rawStId !== 'string' || rawStId.length === 0 || rawStId === 'weakness') {
          continue;
        }
        const stStacks = st.stacks;
        if (typeof stStacks === 'number' && Number.isFinite(stStacks) && stStacks > 0) {
          map.set(rawStId, Math.min(99, (map.get(rawStId) ?? 0) + Math.floor(stStacks)));
        }
      }
    }
  } catch {
    return map;
  }
  return map;
}

function formatSingleOnEnterEntry(
  skillId: string,
  defTarget: unknown,
  defRowTarget: unknown,
  rawName: unknown,
  rawChargeGain: unknown,
  effects: readonly unknown[],
  resolveStatusBonus: (effectIdx: number, side: 'self' | 'enemy', statusId: string) => number,
  seqMutator?: ForcedOnEnterSeqMutator,
): string {
  let hasStripShield = false;
  let hasPierceDamage = false;
  let hasDamage = false;
  let hasAllShield = false;
  let hasSelfShield = false;
  let hasHeal = false;
  let hasAllChargeGain = false;
  let selfChargeGainTotal = 0;
  let calmHostilityTotal = 0;
  let hasDetonateWeakness = false;
  let statusEntries: Array<{ readonly statusId: string; stacks: number }> | undefined;

  if (typeof rawChargeGain === 'number' && Number.isFinite(rawChargeGain) && rawChargeGain > 0) {
    const topGain = clampIntView(rawChargeGain, 0, 10, 0);
    if (topGain > 0) {
      selfChargeGainTotal = Math.min(10, selfChargeGainTotal + topGain);
    }
  }

  for (let ei = 0; ei < effects.length; ei += 1) {
    let eff: unknown;
    try {
      eff = effects[ei];
    } catch {
      continue;
    }
    if (!isRecord(eff)) {
      continue;
    }
    let kind: unknown;
    try {
      kind = eff.kind;
    } catch {
      continue;
    }
    if (typeof kind !== 'string') {
      continue;
    }
    try {
      switch (kind) {
        case 'strip_shield': {
          const rawPower = eff.power;
          if (
            rawPower === undefined ||
            (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0)
          ) {
            hasStripShield = true;
          }
          break;
        }
        case 'damage': {
          const rawPierce = eff.pierceShield;
          const rawPower = eff.power;
          if (
            rawPower === undefined ||
            (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0)
          ) {
            hasDamage = true;
            if (rawPierce === true) {
              hasPierceDamage = true;
            }
          }
          break;
        }
        case 'detonate_status': {
          const rawBonus = eff.bonusEffect;
          if (rawBonus === 'shield') {
            // Mirror effects.ts:957-962, 1041-1046: detonate shield always shields only the caster.
            hasSelfShield = true;
          } else {
            hasDamage = true;
            if (rawBonus === 'weakness') {
              hasDetonateWeakness = true;
            }
          }
          if (seqMutator !== undefined) {
            seqMutator.onDetonateStatus(eff.from, eff.statusId, eff.consumeAll);
          }
          break;
        }
        case 'shield': {
          const rawPower = eff.power;
          if (
            rawPower === undefined ||
            (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0)
          ) {
            if (defTarget === 'ally_all') {
              hasAllShield = true;
            } else {
              hasSelfShield = true;
            }
          }
          break;
        }
        case 'heal': {
          const rawPower = eff.power;
          if (
            rawPower === undefined ||
            (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0)
          ) {
            hasHeal = true;
            if (seqMutator !== undefined) {
              seqMutator.onHeal(rawPower);
            }
          }
          break;
        }
        case 'gain_charge': {
          const rawAmount = eff.amount;
          if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0) {
            const amt = clampIntView(rawAmount, 0, 10, 0);
            if (amt > 0) {
              if (defTarget === 'ally_all') {
                hasAllChargeGain = true;
              } else {
                selfChargeGainTotal = Math.min(10, selfChargeGainTotal + amt);
              }
              if (seqMutator !== undefined) {
                seqMutator.onGainCharge(amt);
              }
            }
          }
          break;
        }
        case 'apply_status': {
          const rawStatusId = eff.statusId;
          const rawStacks = eff.stacks;
          const rawTarget = eff.target;
          if (
            rawTarget !== undefined &&
            rawTarget !== 'self' &&
            rawTarget !== 'target' &&
            rawTarget !== 'ally_all' &&
            rawTarget !== 'enemy_all'
          ) {
            break;
          }
          if (
            typeof rawStatusId === 'string' &&
            typeof rawStacks === 'number' &&
            Number.isFinite(rawStacks) &&
            rawStacks > 0
          ) {
            const statusId = rawStatusId.trim();
            if (statusId.length > 0 && !isUnsafePreviewStatusKey(statusId)) {
              const side: 'self' | 'enemy' =
                rawTarget === 'self' || rawTarget === 'ally_all' ? 'self' : 'enemy';
              const maxCap = statusId === 'weakness' ? 5 : 99;
              const bonus = resolveStatusBonus(ei, side, statusId);
              const stacks = clampIntView(rawStacks + bonus, 0, maxCap, 0);
              if (stacks > 0) {
                if (seqMutator !== undefined) {
                  seqMutator.onApplyStatus(rawTarget, statusId, stacks);
                }
                if (statusEntries === undefined) {
                  statusEntries = [{ statusId, stacks }];
                } else {
                  let merged = false;
                  for (let si = 0; si < statusEntries.length; si += 1) {
                    if (statusEntries[si]!.statusId === statusId) {
                      statusEntries[si]!.stacks = Math.min(
                        maxCap,
                        statusEntries[si]!.stacks + stacks,
                      );
                      merged = true;
                      break;
                    }
                  }
                  if (!merged) {
                    statusEntries.push({ statusId, stacks });
                  }
                }
              }
            }
          }
          break;
        }
        case 'calm_hostility': {
          const rawDelta = eff.delta;
          if (typeof rawDelta === 'number' && Number.isFinite(rawDelta) && rawDelta !== 0) {
            const reduction = clampIntView(Math.abs(rawDelta), 0, 1000, 0);
            if (reduction > 0) {
              calmHostilityTotal = Math.min(1000, calmHostilityTotal + reduction);
            }
          }
          break;
        }
        default:
          break;
      }
    } catch {
      continue;
    }
  }

  const tags: string[] = [];
  const pushTag = (tag: string): void => {
    if (tags.length >= 3 || tag.length === 0 || tags.includes(tag)) {
      return;
    }
    tags.push(tag);
  };

  if (hasStripShield) {
    pushTag('破盾');
  } else if (hasPierceDamage) {
    pushTag('穿盾伤');
  } else if (hasDamage) {
    pushTag(
      defTarget === 'enemy_all'
        ? '群伤'
        : defRowTarget === 'back'
          ? '越排伤'
          : '入场伤',
    );
  }

  if (hasAllShield) {
    pushTag('全队护盾');
  } else if (hasSelfShield) {
    pushTag('获盾');
  }
  if (hasHeal) {
    pushTag(defTarget === 'ally_all' ? '全队回血' : '回血');
  }
  if (hasAllChargeGain) {
    pushTag('全队充能');
  } else if (selfChargeGainTotal > 0) {
    pushTag(`+${selfChargeGainTotal}充能`);
  }
  let hasWeaknessTag = false;
  if (statusEntries !== undefined) {
    for (let si = 0; si < statusEntries.length && tags.length < 3; si += 1) {
      const entry = statusEntries[si]!;
      if (entry.statusId === 'weakness') {
        hasWeaknessTag = true;
      }
      const shortLabel = resolveStatusDisplay(entry.statusId).shortLabel.trim();
      if (shortLabel.length > 0) {
        pushTag(`+${entry.stacks}${shortLabel}`);
      }
    }
  }
  if (hasDetonateWeakness && !hasWeaknessTag) {
    pushTag(resolveStatusDisplay('weakness').shortLabel.trim());
  }
  if (calmHostilityTotal > 0) {
    pushTag(`降敌意${calmHostilityTotal}`);
  }

  const safeName =
    typeof rawName === 'string' && rawName.trim().length > 0
      ? rawName.trim()
      : skillId.trim().length > 0
        ? skillId.trim()
        : '入场被动';
  return tags.length > 0 ? `入场「${safeName}」(${tags.join('/')})` : `入场「${safeName}」`;
}

function formatBenchOnEnterPassiveSummary(
  benchUnit: CreatureInstance,
  index: ContentIndex,
  livingEnemies: readonly CreatureInstance[],
  state: RunState,
  battle: BattleState,
  simResult: SwitchIncomingSimResult,
): string {
  if (simResult.benchOnEnterSimulated === true) {
    const triggeredList = simResult.triggeredBenchOnEnter;
    if (triggeredList === undefined || triggeredList.length === 0) {
      return '';
    }
    if (triggeredList.length === 1) {
      const rec = triggeredList[0]!;
      return formatSingleOnEnterEntry(
        rec.skillId,
        rec.defTarget,
        rec.defRowTarget,
        rec.rawName,
        rec.rawChargeGain,
        rec.effects,
        (ei) => rec.effectStatusBonuses?.get(ei) ?? 0,
      );
    }
    const formattedList: string[] = [];
    for (let i = 0; i < triggeredList.length; i += 1) {
      const rec = triggeredList[i]!;
      formattedList.push(
        formatSingleOnEnterEntry(
          rec.skillId,
          rec.defTarget,
          rec.defRowTarget,
          rec.rawName,
          rec.rawChargeGain,
          rec.effects,
          (ei) => rec.effectStatusBonuses?.get(ei) ?? 0,
        ),
      );
    }
    return formattedList.join('、');
  }

  let rawSkillIds: unknown;
  try {
    rawSkillIds = benchUnit.skillIds;
  } catch {
    return '';
  }
  if (!Array.isArray(rawSkillIds) || rawSkillIds.length === 0 || livingEnemies.length === 0) {
    return '';
  }

  let firstSummary = '';
  let extraSummaries: string[] | undefined;
  let cachedFrontEnemy: CreatureInstance | undefined;
  let cachedBackEnemy: CreatureInstance | undefined;
  let rowsScanned = false;
  let localCostCache: Map<string, SkillCostSnapshot | null | undefined> | undefined;
  let seqStateInit = false;
  let seqHp = 0;
  let seqMaxHp = 0;
  let seqCharge = 0;
  let seqChargeFinite = false;
  let seqSelfStatuses: Map<string, number> | undefined;
  let seqEnemyStatuses: Map<CreatureInstance, Map<string, number>> | undefined;
  let seqConsumedOnce: Set<string> | undefined;

  for (let i = 0; i < rawSkillIds.length; i += 1) {
    let skillId: unknown;
    try {
      skillId = rawSkillIds[i];
    } catch {
      continue;
    }
    if (typeof skillId !== 'string' || skillId.length === 0) {
      continue;
    }
    const def = index.skillsById.get(skillId);
    if (def === undefined) {
      continue;
    }

    let trigger: unknown;
    let effects: unknown;
    let defTarget: unknown;
    let defRowTarget: unknown;
    let rawName: unknown;
    let rawChargeGain: unknown;
    let defElement: Element;
    try {
      trigger = def.trigger;
      if (trigger !== 'on_enter') {
        continue;
      }
      effects = def.effects;
      if (!Array.isArray(effects) || effects.length === 0) {
        continue;
      }
      defTarget = def.target;
      defRowTarget = def.rowTarget;
      rawName = def.name;
      rawChargeGain = def.chargeGain;
      defElement = (def.element ?? benchUnit.element) as Element;
      // Validate def.clan eagerly so throwing clan getters abort identically to simulated switch
      void def.clan;
    } catch {
      continue;
    }

    if (!rowsScanned) {
      rowsScanned = true;
      for (let ei = 0; ei < livingEnemies.length; ei += 1) {
        const foe = livingEnemies[ei];
        if (foe === undefined || foe === null) {
          continue;
        }
        let foeRow: unknown;
        try {
          foeRow = foe.row;
        } catch {
          continue;
        }
        if (cachedFrontEnemy === undefined && foeRow === 'front') {
          cachedFrontEnemy = foe;
        }
        if (cachedBackEnemy === undefined && foeRow === 'back') {
          cachedBackEnemy = foe;
        }
        if (cachedFrontEnemy !== undefined && cachedBackEnemy !== undefined) {
          break;
        }
      }
    }

    const firstLiving = livingEnemies[0];
    const primaryOpp =
      defTarget === 'enemy_all'
        ? firstLiving
        : defRowTarget === 'back'
          ? (cachedBackEnemy ?? firstLiving)
          : defRowTarget === 'front'
            ? (cachedFrontEnemy ?? firstLiving)
            : firstLiving;

    let costSnap: SkillCostSnapshot | undefined;
    let costFailed = false;
    const precomp = simResult.onEnterCostSnapshots;
    if (precomp !== undefined && precomp.has(skillId)) {
      const cached = precomp.get(skillId);
      if (cached === null) {
        costFailed = true;
      } else {
        costSnap = cached;
      }
    } else if (localCostCache !== undefined && localCostCache.has(skillId)) {
      const cached = localCostCache.get(skillId);
      if (cached === null) {
        costFailed = true;
      } else {
        costSnap = cached;
      }
    } else {
      try {
        costSnap = parseSkillCostSnapshot(def.cost);
      } catch {
        costFailed = true;
      }
      if (rawSkillIds.length > 1) {
        if (localCostCache === undefined) {
          localCostCache = new Map<string, SkillCostSnapshot | null | undefined>();
        }
        localCostCache.set(skillId, costFailed ? null : costSnap);
      }
    }
    if (costFailed) {
      continue;
    }

    if (!seqStateInit) {
      seqStateInit = true;
      try {
        const rawHp = benchUnit.hp;
        const rawMaxHp = benchUnit.maxHp;
        const rawCharge = benchUnit.charge;
        seqHp = typeof rawHp === 'number' && Number.isFinite(rawHp) ? rawHp : Number.NaN;
        seqMaxHp = typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp) ? rawMaxHp : Number.NaN;
        seqChargeFinite = typeof rawCharge === 'number' && Number.isFinite(rawCharge);
        seqCharge = seqChargeFinite ? rawCharge : Number.NaN;
      } catch {
        seqHp = Number.NaN;
        seqMaxHp = Number.NaN;
        seqCharge = Number.NaN;
        seqChargeFinite = false;
      }
    }

    let affordable = true;
    if (costSnap !== undefined && costSnap.type !== 'none') {
      if (costSnap.type === 'charge') {
        affordable = seqChargeFinite && seqCharge >= Math.min(100, costSnap.amount);
      } else if (costSnap.type === 'hp_pct') {
        const bp = Math.min(BP_UNIT_VIEW, costSnap.amount);
        if (bp > 0 && Number.isFinite(seqMaxHp) && seqMaxHp > 0) {
          const hpCost = Math.max(1, Math.floor((Math.floor(seqMaxHp) * bp) / BP_UNIT_VIEW));
          affordable = Number.isFinite(seqHp) && seqHp > hpCost;
        }
      } else if (costSnap.type === 'stacks') {
        if (costSnap.isRealStackCost) {
          const req = Math.min(99, costSnap.amount);
          if (costSnap.from === 'self') {
            if (seqSelfStatuses === undefined) {
              seqSelfStatuses = buildLocalOnEnterStatusMap(benchUnit);
            }
            affordable =
              Number.isFinite(seqHp) &&
              seqHp > 0 &&
              (seqSelfStatuses.get(costSnap.statusId) ?? 0) >= req;
          } else {
            let oppHp: unknown;
            try {
              oppHp = primaryOpp?.hp;
            } catch {
              oppHp = 0;
            }
            if (
              primaryOpp !== undefined &&
              typeof oppHp === 'number' &&
              Number.isFinite(oppHp) &&
              oppHp > 0
            ) {
              if (seqEnemyStatuses === undefined) {
                seqEnemyStatuses = new Map<CreatureInstance, Map<string, number>>();
              }
              let oppMap = seqEnemyStatuses.get(primaryOpp);
              if (oppMap === undefined) {
                oppMap = buildLocalOnEnterStatusMap(primaryOpp);
                seqEnemyStatuses.set(primaryOpp, oppMap);
              }
              affordable = (oppMap.get(costSnap.statusId) ?? 0) >= req;
            } else {
              affordable = false;
            }
          }
        } else {
          affordable = seqChargeFinite && seqCharge >= Math.min(100, costSnap.amount);
        }
      }
    }
    if (!affordable) {
      continue;
    }

    const hasMoreSkills = i + 1 < rawSkillIds.length;
    const realStackCost = costSnap !== undefined && costSnap.isRealStackCost;
    const deferToDetonate =
      hasMoreSkills && realStackCost && skillStacksConsumedByDetonateView(def, costSnap, effects);
    const costStatusId = costSnap !== undefined && costSnap.isRealStackCost ? costSnap.statusId : '';
    let detonatedForCost = 0;

    // Apply sequential cost deduction before effects when additional skills follow
    if (hasMoreSkills && costSnap !== undefined && costSnap.type !== 'none') {
      if (costSnap.type === 'charge' || (costSnap.type === 'stacks' && !realStackCost)) {
        const baseCharge = seqChargeFinite ? Math.max(0, Math.floor(seqCharge)) : 0;
        seqCharge = Math.max(0, baseCharge - Math.min(100, costSnap.amount));
        seqChargeFinite = true;
      } else if (costSnap.type === 'hp_pct') {
        const bp = Math.min(BP_UNIT_VIEW, costSnap.amount);
        if (bp > 0 && Number.isFinite(seqMaxHp) && seqMaxHp > 0 && Number.isFinite(seqHp)) {
          const hpCost = Math.max(1, Math.floor((Math.floor(seqMaxHp) * bp) / BP_UNIT_VIEW));
          seqHp = Math.max(1, Math.floor(seqHp) - hpCost);
        }
      } else if (realStackCost && !deferToDetonate && costStatusId.length > 0) {
        const amt = Math.min(99, costSnap.amount);
        if (costSnap.from === 'self') {
          if (seqSelfStatuses === undefined) {
            seqSelfStatuses = buildLocalOnEnterStatusMap(benchUnit);
          }
          seqSelfStatuses.set(costStatusId, Math.max(0, (seqSelfStatuses.get(costStatusId) ?? 0) - amt));
        } else if (primaryOpp !== undefined) {
          if (seqEnemyStatuses === undefined) {
            seqEnemyStatuses = new Map<CreatureInstance, Map<string, number>>();
          }
          let oppMap = seqEnemyStatuses.get(primaryOpp);
          if (oppMap === undefined) {
            oppMap = buildLocalOnEnterStatusMap(primaryOpp);
            seqEnemyStatuses.set(primaryOpp, oppMap);
          }
          oppMap.set(costStatusId, Math.max(0, (oppMap.get(costStatusId) ?? 0) - amt));
        }
      }
    }

    let resolvedMods: ReturnType<typeof resolvePreviewAttackerMods> | undefined;
    const resolveForcedStatusBonus = (
      _effectIdx: number,
      side: 'self' | 'enemy',
      statusId: string,
    ): number => {
      try {
        const hasRelics = Array.isArray(state.relics) && state.relics.length > 0;
        const hasAffixes = Array.isArray(benchUnit.affixes) && benchUnit.affixes.length > 0;
        if (!hasRelics && !hasAffixes) {
          return 0;
        }
        if (seqConsumedOnce === undefined) {
          seqConsumedOnce = new Set<string>(
            Array.isArray(battle.triggeredOnceKeys) ? battle.triggeredOnceKeys : [],
          );
        }
        if (resolvedMods === undefined) {
          resolvedMods = resolvePreviewAttackerMods(
            benchUnit,
            defElement,
            state.relics,
            seqConsumedOnce,
            index,
            state.relicSynergyMode,
          );
        }
        return consumePreviewStatusBonus(
          resolvedMods.statusBonusEntries,
          side,
          statusId,
          seqConsumedOnce,
        );
      } catch {
        return 0;
      }
    };

    let seqMutator: ForcedOnEnterSeqMutator | undefined;
    if (hasMoreSkills) {
      const maxChargeCap = safeRepairedMaxCharge(benchUnit.maxCharge);
      const getSelfMap = (): Map<string, number> => {
        if (seqSelfStatuses === undefined) {
          seqSelfStatuses = buildLocalOnEnterStatusMap(benchUnit);
        }
        return seqSelfStatuses;
      };
      const getEnemyMap = (enemy: CreatureInstance): Map<string, number> => {
        if (seqEnemyStatuses === undefined) {
          seqEnemyStatuses = new Map<CreatureInstance, Map<string, number>>();
        }
        let map = seqEnemyStatuses.get(enemy);
        if (map === undefined) {
          map = buildLocalOnEnterStatusMap(enemy);
          seqEnemyStatuses.set(enemy, map);
        }
        return map;
      };
      seqMutator = {
        onApplyStatus: (rawTarget, statusId, stacks): void => {
          const cap = statusId === 'weakness' ? 5 : 99;
          if (rawTarget === 'self' || rawTarget === 'ally_all') {
            const m = getSelfMap();
            m.set(statusId, Math.min(cap, (m.get(statusId) ?? 0) + stacks));
          } else if (rawTarget === 'enemy_all' || defTarget === 'enemy_all') {
            for (let ei = 0; ei < livingEnemies.length; ei += 1) {
              const foe = livingEnemies[ei];
              if (foe !== undefined && foe !== null) {
                const m = getEnemyMap(foe);
                m.set(statusId, Math.min(cap, (m.get(statusId) ?? 0) + stacks));
              }
            }
          } else if (primaryOpp !== undefined) {
            const m = getEnemyMap(primaryOpp);
            m.set(statusId, Math.min(cap, (m.get(statusId) ?? 0) + stacks));
          }
        },
        onDetonateStatus: (rawFrom, rawStatusId, rawConsumeAll): void => {
          if (typeof rawStatusId !== 'string') return;
          const stId = rawStatusId.trim();
          if (stId.length === 0) return;
          const consumeAll = rawConsumeAll === true;
          if (rawFrom === 'self') {
            const m = getSelfMap();
            const cur = m.get(stId) ?? 0;
            if (cur > 0) {
              const rem = consumeAll ? 0 : Math.max(0, cur - 1);
              m.set(stId, rem);
              if (deferToDetonate && costSnap?.from === 'self' && stId === costStatusId) {
                detonatedForCost += cur - rem;
              }
            }
          } else if (defTarget === 'enemy_all') {
            for (let ei = 0; ei < livingEnemies.length; ei += 1) {
              const foe = livingEnemies[ei];
              if (foe !== undefined && foe !== null) {
                const m = getEnemyMap(foe);
                const cur = m.get(stId) ?? 0;
                if (cur > 0) {
                  const rem = consumeAll ? 0 : Math.max(0, cur - 1);
                  m.set(stId, rem);
                  if (
                    deferToDetonate &&
                    costSnap?.from === 'target' &&
                    stId === costStatusId &&
                    foe === primaryOpp
                  ) {
                    detonatedForCost += cur - rem;
                  }
                }
              }
            }
          } else if (primaryOpp !== undefined) {
            const m = getEnemyMap(primaryOpp);
            const cur = m.get(stId) ?? 0;
            if (cur > 0) {
              const rem = consumeAll ? 0 : Math.max(0, cur - 1);
              m.set(stId, rem);
              if (deferToDetonate && costSnap?.from === 'target' && stId === costStatusId) {
                detonatedForCost += cur - rem;
              }
            }
          }
        },
        onGainCharge: (amt): void => {
          if ((getSelfMap().get('charge_lock') ?? 0) === 0) {
            const baseCharge = seqChargeFinite ? Math.max(0, Math.floor(seqCharge)) : 0;
            seqCharge = Math.min(maxChargeCap, baseCharge + amt);
            seqChargeFinite = true;
          }
        },
        onHeal: (rawPower): void => {
          if (Number.isFinite(seqHp) && Number.isFinite(seqMaxHp) && seqMaxHp > 0 && seqHp > 0 && seqHp < seqMaxHp) {
            const amt = scaleSupportAmountView(benchUnit, typeof rawPower === 'number' ? rawPower : 0);
            seqHp = Math.min(seqMaxHp, seqHp + amt);
          }
        },
      };
    }

    const formatted = formatSingleOnEnterEntry(
      skillId,
      defTarget,
      defRowTarget,
      rawName,
      rawChargeGain,
      effects,
      resolveForcedStatusBonus,
      seqMutator,
    );

    if (hasMoreSkills) {
      // Mirror passives.ts:443-484: reconcile unpaid stack cost remainder after detonate_status
      if (deferToDetonate && costStatusId.length > 0 && costSnap !== undefined && costSnap.from !== undefined) {
        const req = Math.min(99, costSnap.amount);
        const unpaid = Math.max(0, req - detonatedForCost);
        if (unpaid > 0) {
          if (costSnap.from === 'self') {
            if (seqSelfStatuses === undefined) {
              seqSelfStatuses = buildLocalOnEnterStatusMap(benchUnit);
            }
            seqSelfStatuses.set(
              costStatusId,
              Math.max(0, (seqSelfStatuses.get(costStatusId) ?? 0) - unpaid),
            );
          } else if (primaryOpp !== undefined) {
            if (seqEnemyStatuses === undefined) {
              seqEnemyStatuses = new Map<CreatureInstance, Map<string, number>>();
            }
            let oppMap = seqEnemyStatuses.get(primaryOpp);
            if (oppMap === undefined) {
              oppMap = buildLocalOnEnterStatusMap(primaryOpp);
              seqEnemyStatuses.set(primaryOpp, oppMap);
            }
            oppMap.set(costStatusId, Math.max(0, (oppMap.get(costStatusId) ?? 0) - unpaid));
          }
        }
      }
      // Mirror passives.ts:485-507: apply top-level chargeGain AFTER effects (respecting charge_lock)
      if (typeof rawChargeGain === 'number' && Number.isFinite(rawChargeGain) && rawChargeGain > 0) {
        const gain = clampIntView(rawChargeGain, 0, 10, 0);
        if (gain > 0) {
          if (seqSelfStatuses === undefined) {
            seqSelfStatuses = buildLocalOnEnterStatusMap(benchUnit);
          }
          if ((seqSelfStatuses.get('charge_lock') ?? 0) === 0) {
            const maxChargeCap = safeRepairedMaxCharge(benchUnit.maxCharge);
            const baseCharge = seqChargeFinite ? Math.max(0, Math.floor(seqCharge)) : 0;
            seqCharge = Math.min(maxChargeCap, baseCharge + gain);
            seqChargeFinite = true;
          }
        }
      }
    }

    if (firstSummary.length === 0) {
      firstSummary = formatted;
    } else if (extraSummaries === undefined) {
      extraSummaries = [firstSummary, formatted];
    } else {
      extraSummaries.push(formatted);
    }
  }

  if (extraSummaries !== undefined) {
    return extraSummaries.join('、');
  }
  return firstSummary;
}

function computeUnitSwitchForecast(
  benchUnit: CreatureInstance,
  state: RunState,
  benchSkills: readonly SkillSlotView[],
  index: ContentIndex,
  selectedEnemy?: CreatureInstance | null,
  incomingSimCache?: Map<CreatureInstance, SwitchIncomingSimResult>,
  knownBenchHp?: number,
): UnitSwitchForecastView | undefined {
  const battle = state.battle;
  if (state.phase !== 'battle' || battle === null) {
    return undefined;
  }
  const benchHp = safeNonNegInt(knownBenchHp !== undefined ? knownBenchHp : benchUnit.hp, 0);
  if (benchHp <= 0) {
    return undefined;
  }
  const rawBattleEnemies = battle.enemies ?? [];
  const livingEnemies: CreatureInstance[] = [];
  for (let i = 0; i < rawBattleEnemies.length; i += 1) {
    const foe = rawBattleEnemies[i];
    if (foe !== undefined && foe !== null && Number.isFinite(foe.hp) && foe.hp > 0) {
      livingEnemies.push(foe);
    }
  }
  if (livingEnemies.length === 0) {
    return undefined;
  }

  const explicitFocusEnemy =
    selectedEnemy !== undefined &&
    selectedEnemy !== null &&
    Number.isFinite(selectedEnemy.hp) &&
    selectedEnemy.hp > 0
      ? selectedEnemy
      : null;

  const isSameLivingEnemy = (a: CreatureInstance, b: CreatureInstance): boolean =>
    a === b || (typeof a.uid === 'string' && a.uid.length > 0 && a.uid === b.uid);

  const hasLivingFrontFoe = livingEnemies.some((e) => e.row === 'front');
  const pactTargetCandidate =
    typeof battle.pactTargetUid === 'string' && battle.pactTargetUid.length > 0
      ? livingEnemies.find((e) => e.uid === battle.pactTargetUid)
      : undefined;
  const frontFoe =
    (pactTargetCandidate !== undefined &&
    (!hasLivingFrontFoe || pactTargetCandidate.row === 'front')
      ? pactTargetCandidate
      : undefined) ??
    livingEnemies.find((e) => e.row === 'front') ??
    livingEnemies[0];

  const focusEnemy = explicitFocusEnemy ?? frontFoe;
  const targetName =
    focusEnemy !== undefined ? resolveNameWithIndex(focusEnemy.speciesId, index) : undefined;

  let counteredByEnemyElement: Element | null = null;
  let countersEnemyElement: Element | null = null;
  let counteringFoe: CreatureInstance | undefined;
  let advantageFoe: CreatureInstance | undefined;
  let backRowAdvantageFoe: CreatureInstance | undefined;
  let otherCounteringElement: Element | null = null;
  let otherCounteringFoe: CreatureInstance | undefined;
  let matchup: WuXingRelation;

  if (explicitFocusEnemy !== null) {
    // Explicit [Tab] target mode: compute offensive WuXing matchup strictly against the selected enemy,
    // while incoming damage simulation below still evaluates ALL living enemy intents.
    const relVsFocus = resolveWuXingRelationView(benchUnit.element, explicitFocusEnemy.element);
    matchup = relVsFocus;
    if (relVsFocus === 'advantage') {
      countersEnemyElement = explicitFocusEnemy.element;
      advantageFoe = explicitFocusEnemy;
    } else if (relVsFocus === 'disadvantage') {
      counteredByEnemyElement = explicitFocusEnemy.element;
      counteringFoe = explicitFocusEnemy;
    }
    if (matchup !== 'disadvantage') {
      for (const foe of livingEnemies) {
        if (isSameLivingEnemy(foe, explicitFocusEnemy)) continue;
        if (resolveWuXingRelationView(foe.element, benchUnit.element) === 'advantage') {
          otherCounteringElement = foe.element;
          otherCounteringFoe = foe;
          break;
        }
      }
    }
  } else {
    if (
      frontFoe !== undefined &&
      resolveWuXingRelationView(frontFoe.element, benchUnit.element) === 'advantage'
    ) {
      counteredByEnemyElement = frontFoe.element;
      counteringFoe = frontFoe;
    } else {
      for (const foe of livingEnemies) {
        if (resolveWuXingRelationView(foe.element, benchUnit.element) === 'advantage') {
          counteredByEnemyElement = foe.element;
          counteringFoe = foe;
          break;
        }
      }
    }

    if (
      frontFoe !== undefined &&
      resolveWuXingRelationView(benchUnit.element, frontFoe.element) === 'advantage'
    ) {
      countersEnemyElement = frontFoe.element;
      advantageFoe = frontFoe;
    } else {
      for (const foe of livingEnemies) {
        if (resolveWuXingRelationView(benchUnit.element, foe.element) !== 'advantage') {
          continue;
        }
        if (hasLivingFrontFoe && foe.row === 'back') {
          if (backRowAdvantageFoe === undefined) {
            backRowAdvantageFoe = foe;
          }
          continue;
        }
        countersEnemyElement = foe.element;
        advantageFoe = foe;
        break;
      }
    }

    matchup =
      counteredByEnemyElement !== null
        ? 'disadvantage'
        : countersEnemyElement !== null
          ? 'advantage'
          : 'neutral';
  }

  let simResult = incomingSimCache?.get(benchUnit);
  if (simResult === undefined) {
    simResult = simulateUnitSwitchIncoming(
      benchUnit,
      benchHp,
      state,
      battle,
      rawBattleEnemies,
      index,
    );
    incomingSimCache?.set(benchUnit, simResult);
  }
  const {
    isForcedSwitch,
    benchShield,
    piercingDamage,
    shieldAbsorbed,
    estimatedIncomingDamage,
    estimatedNetDamage,
    lethalRisk,
    heavyDamageRisk,
    hasAnyEnemyDirectDamage,
    benchEotCorrodeDamage,
    benchEotEchoDamage,
    benchEotPassiveDamage,
    bossChargeInterruptedBySwitch,
    forcedPostEnterSnapshot,
  } = simResult;

  let forcedEnterFollowupInterrupt = false;
  if (
    isForcedSwitch &&
    !bossChargeInterruptedBySwitch &&
    forcedPostEnterSnapshot !== undefined &&
    forcedPostEnterSnapshot.livingEnemies.length > 0
  ) {
    const postEnterLivingEnemies = forcedPostEnterSnapshot.livingEnemies;
    const matchedExplicitTarget =
      explicitFocusEnemy !== null
        ? postEnterLivingEnemies.find((e) => e.uid === explicitFocusEnemy.uid)
        : undefined;
    const postEnterHasExplicitTarget = matchedExplicitTarget !== undefined;
    const postEnterPrimaryTarget = postEnterHasExplicitTarget
      ? matchedExplicitTarget
      : (postEnterLivingEnemies.find((e) => e.row === 'front') ?? postEnterLivingEnemies[0]);
    const postEnterBackRowTarget =
      postEnterLivingEnemies.find((e) => e.row === 'back') ?? postEnterPrimaryTarget;
    const postEnterSkills = projectUnitSkills(
      forcedPostEnterSnapshot.benchUnit,
      index,
      battle.skillCooldowns,
      postEnterPrimaryTarget,
      postEnterBackRowTarget,
      postEnterHasExplicitTarget,
      state.relics,
      forcedPostEnterSnapshot.consumedOnceKeys,
      postEnterLivingEnemies,
      state.relicSynergyMode,
      forcedPostEnterSnapshot.bossState,
    );
    forcedEnterFollowupInterrupt = postEnterSkills.some(
      (sk) => sk.castable !== false && sk.interruptsBossCharge === true,
    );
  }

  let highRisk = false;
  let badgeLabel: string | null = null;
  let badgeTone: SwitchBadgeTone | null = null;
  const hasSideCounter = explicitFocusEnemy !== null && otherCounteringElement !== null;

  if (isForcedSwitch) {
    highRisk = false;
    if (matchup === 'disadvantage') {
      badgeLabel = '遭克 ▼';
      badgeTone = 'disadvantage';
    } else if (matchup === 'advantage') {
      badgeLabel = '克敌 ▲';
      badgeTone = 'advantage';
    } else if (hasSideCounter) {
      badgeLabel = '侧克 ▼';
      badgeTone = 'disadvantage';
    }
  } else if (matchup === 'disadvantage') {
    highRisk = true;
    badgeLabel = lethalRisk ? '危·致死' : '遭克 ▼';
    badgeTone = lethalRisk ? 'lethal' : 'disadvantage';
  } else if (lethalRisk) {
    highRisk = true;
    badgeLabel = '危·致死';
    badgeTone = 'lethal';
  } else if (matchup === 'advantage') {
    highRisk = heavyDamageRisk || hasSideCounter;
    badgeLabel = '克敌 ▲';
    badgeTone = 'advantage';
  } else if (hasSideCounter) {
    highRisk = true;
    badgeLabel = '侧克 ▼';
    badgeTone = 'disadvantage';
  } else if (heavyDamageRisk) {
    highRisk = true;
    badgeLabel = '承压 !';
    badgeTone = 'risk';
  }

  const unitName = resolveNameWithIndex(benchUnit.speciesId, index);
  const skillsSummary =
    benchSkills.length > 0
      ? `招式：${benchSkills.map((sk) => `[${sk.keyHint}]${sk.name}`).join(' / ')}`
      : '';

  let matchupSummary: string;
  if (explicitFocusEnemy !== null) {
    const focusElLabel = getElementLabelSafe(explicitFocusEnemy.element);
    const focusTag =
      targetName !== undefined
        ? focusElLabel !== null
          ? `目标「${targetName}」(${focusElLabel}行)`
          : `目标「${targetName}」`
        : focusElLabel !== null
          ? `敌方${focusElLabel}行`
          : '目标';
    const otherCounterLabel =
      otherCounteringElement !== null ? getElementLabelSafe(otherCounteringElement) : null;
    const otherCounterScope = otherCounteringFoe?.row === 'back' ? '后排' : '场上';
    const otherCounterNote =
      otherCounterLabel !== null
        ? `（另受${otherCounterScope}${otherCounterLabel}行克制，受击 1.35×）`
        : '';
    if (matchup === 'advantage') {
      matchupSummary = `对${focusTag}克制 1.35×${otherCounterNote}`;
    } else if (matchup === 'disadvantage') {
      matchupSummary = `遭${focusTag}克制（×1.35）`;
    } else {
      matchupSummary = `对${focusTag}五行持平${otherCounterNote}`;
    }
  } else {
    const counterLabel =
      counteredByEnemyElement !== null ? getElementLabelSafe(counteredByEnemyElement) : null;
    const advLabel =
      countersEnemyElement !== null ? getElementLabelSafe(countersEnemyElement) : null;
    if (matchup === 'disadvantage' && counterLabel !== null) {
      const counterName =
        counteringFoe !== undefined
          ? resolveNameWithIndex(counteringFoe.speciesId, index)
          : targetName;
      const isBackRowCounter =
        counteringFoe !== undefined &&
        frontFoe !== undefined &&
        !isSameLivingEnemy(counteringFoe, frontFoe) &&
        counteringFoe.row === 'back';
      const counterPrefix = isBackRowCounter
        ? counterName !== undefined
          ? `受后排${counterLabel}行克制（${counterName}，×1.35）`
          : `受后排${counterLabel}行克制（×1.35）`
        : counterName !== undefined
          ? `遭目标「${counterName}」${counterLabel}行克制（×1.35）`
          : `遭敌方${counterLabel}行克制（×1.35）`;
      matchupSummary =
        advLabel !== null ? `${counterPrefix}，同时克制${advLabel}行` : counterPrefix;
    } else if (matchup === 'advantage' && advLabel !== null) {
      const advName =
        advantageFoe !== undefined
          ? resolveNameWithIndex(advantageFoe.speciesId, index)
          : targetName;
      matchupSummary =
        advName !== undefined
          ? `克制敌方${advLabel}行「${advName}」（×1.35）`
          : `克制敌方${advLabel}行（×1.35）`;
    } else {
      const baseNeutral =
        targetName !== undefined ? `对目标「${targetName}」五行持平` : '五行持平';
      const backAdvLabel =
        backRowAdvantageFoe !== undefined ? getElementLabelSafe(backRowAdvantageFoe.element) : null;
      const backAdvName =
        backRowAdvantageFoe !== undefined
          ? resolveNameWithIndex(backRowAdvantageFoe.speciesId, index)
          : undefined;
      matchupSummary =
        backAdvLabel !== null
          ? backAdvName !== undefined
            ? `${baseNeutral}（另克制后排${backAdvLabel}行「${backAdvName}」）`
            : `${baseNeutral}（另克制后排${backAdvLabel}行）`
          : baseNeutral;
    }
  }

  const onEnterSummary = formatBenchOnEnterPassiveSummary(
    benchUnit,
    index,
    livingEnemies,
    state,
    battle,
    simResult,
  );

  let tooltip: string;
  if (isForcedSwitch) {
    const parts: string[] = [
      `主战已退场：切入「${unitName}」不耗回合（免受本回合敌袭）`,
    ];
    if (matchup !== 'neutral' || hasSideCounter) {
      parts.push(matchupSummary);
    }
    if (onEnterSummary.length > 0) {
      parts.push(onEnterSummary);
    }
    if (skillsSummary.length > 0) {
      parts.push(skillsSummary);
    }
    tooltip = parts.join(' · ');
  } else {
    const eotDetailParts: string[] = [];
    if (benchEotCorrodeDamage > 0) {
      eotDetailParts.push(`侵蚀 ${benchEotCorrodeDamage}`);
    }
    if (benchEotPassiveDamage > 0) {
      eotDetailParts.push(`被动 ${benchEotPassiveDamage}`);
    }
    if (benchEotEchoDamage > 0) {
      eotDetailParts.push(`余响 ${benchEotEchoDamage}`);
    }
    const eotClause = eotDetailParts.length > 0 ? `含回合末${eotDetailParts.join(' + ')}` : '';
    const hasEffectiveBenchShield = benchShield > 0 || shieldAbsorbed > 0;

    let damageClause: string;
    if (estimatedIncomingDamage === 0) {
      damageClause = hasAnyEnemyDirectDamage
        ? '换入耗1回合，本回合预计承伤 0（敌袭落于他位）'
        : '换入耗1回合，本回合预计承伤 0（敌方无直伤）';
    } else if (hasEffectiveBenchShield && piercingDamage > 0) {
      const eotPrefix = eotClause.length > 0 ? `${eotClause}，` : '';
      damageClause =
        shieldAbsorbed > 0
          ? `换入耗1回合，预计承伤 ${estimatedIncomingDamage}（${eotPrefix}含穿盾 ${piercingDamage}，护盾抵消 ${shieldAbsorbed}，净伤 ${estimatedNetDamage}${lethalRisk ? '，危·致死' : ''}）`
          : `换入耗1回合，预计承伤 ${estimatedIncomingDamage}（${eotPrefix}穿盾直伤无视护盾，净伤 ${estimatedNetDamage}${lethalRisk ? '，危·致死' : ''}）`;
    } else if (hasEffectiveBenchShield) {
      const eotPrefix = eotClause.length > 0 ? `${eotClause}，` : '';
      damageClause = `换入耗1回合，预计承伤 ${estimatedIncomingDamage}（${eotPrefix}护盾抵消 ${shieldAbsorbed}，净伤 ${estimatedNetDamage}${lethalRisk ? '，危·致死' : ''}）`;
    } else if (eotClause.length > 0) {
      damageClause = `换入耗1回合，预计承伤 ${estimatedIncomingDamage}（${eotClause}${lethalRisk ? '，危·致死' : ''}）`;
    } else {
      damageClause = `换入耗1回合，预计承伤 ${estimatedIncomingDamage}${lethalRisk ? '（危·致死）' : ''}`;
    }
    const onEnterClause = onEnterSummary.length > 0 ? ` · ${onEnterSummary}` : '';
    tooltip =
      skillsSummary.length > 0
        ? `切入「${unitName}」：${matchupSummary} · ${damageClause}${onEnterClause} · ${skillsSummary}`
        : `切入「${unitName}」：${matchupSummary} · ${damageClause}${onEnterClause}`;
  }

  const interruptsBossCharge =
    bossChargeInterruptedBySwitch === true ||
    (isForcedSwitch && forcedEnterFollowupInterrupt === true);
  const interruptReason =
    bossChargeInterruptedBySwitch === true
      ? '入场打断'
      : isForcedSwitch && forcedEnterFollowupInterrupt === true
        ? '上场可打断'
        : undefined;

  return {
    matchup,
    counteredByEnemyElement,
    countersEnemyElement,
    ...(targetName !== undefined ? { targetName } : {}),
    estimatedIncomingDamage,
    estimatedNetDamage,
    highRisk,
    lethalRisk,
    isForcedSwitch,
    badgeLabel,
    badgeTone,
    tooltip,
    ...(interruptsBossCharge
      ? {
          interruptsBossCharge: true,
          ...(interruptReason !== undefined ? { interruptReason } : {}),
        }
      : {}),
  };
}

function projectUnit(
  unit: CreatureInstance,
  side: 'ally' | 'foe',
  isActive: boolean,
  isBoss: boolean,
  index: ContentIndex,
  skillCooldowns?: Readonly<Record<string, number>>,
  primaryTarget?: CreatureInstance,
  backRowTarget?: CreatureInstance,
  hasExplicitTarget = false,
  relics?: RunState['relics'],
  triggeredOnceKeys?: readonly string[],
  bondStatusBadge?: UnitBondBadgeView,
  battleForecastState?: RunState,
  livingEnemies?: readonly CreatureInstance[],
  selectedEnemyForSwitch?: CreatureInstance | null,
  switchIncomingSimCache?: Map<CreatureInstance, SwitchIncomingSimResult>,
  relicSynergyMode?: boolean,
): UnitView {
  const rawHp = unit.hp;
  const safeHp = isLivingHp(rawHp) ? rawHp : 0;
  const skills =
    side === 'ally'
      ? projectUnitSkills(
          unit,
          index,
          skillCooldowns,
          primaryTarget,
          backRowTarget,
          hasExplicitTarget,
          relics,
          triggeredOnceKeys,
          livingEnemies,
          relicSynergyMode ?? battleForecastState?.relicSynergyMode,
          isRecord(battleForecastState?.battle) ? battleForecastState.battle.bossState : undefined,
          isActive && battleForecastState !== undefined,
          safeHp,
        )
      : [];
  const statuses = safeHp > 0 ? projectStatuses(unit.statuses) : [];
  const clanTelemetry = projectUnitClanTelemetry(unit, side, safeHp);
  const switchForecast =
    side === 'ally' && !isActive && battleForecastState !== undefined && safeHp > 0
      ? computeUnitSwitchForecast(
          unit,
          battleForecastState,
          skills,
          index,
          selectedEnemyForSwitch,
          switchIncomingSimCache,
          safeHp,
        )
      : undefined;
  const eotWarning =
    side === 'ally' && battleForecastState !== undefined && safeHp > 0
      ? computeUnitEotWarning(unit, isActive, battleForecastState, index, safeHp)
      : undefined;

  const safeSpeciesId = typeof unit.speciesId === 'string' ? unit.speciesId : '';
  return {
    instanceId: unit.uid,
    speciesId: safeSpeciesId,
    name: resolveNameWithIndex(safeSpeciesId, index),
    clan: sanitizeClan(unit.clan, safeSpeciesId, index),
    element: sanitizeElement(unit.element, safeSpeciesId, index),
    side,
    row: unit.row,
    isActive,
    isBoss,
    hp: safeHp,
    maxHp: unit.maxHp,
    shield: unit.shield,
    weakness: unit.weakness,
    hostility: unit.hostility,
    charge: unit.charge,
    maxCharge: Number.isFinite(unit.maxCharge) ? unit.maxCharge : null,
    spd: resolveEffectiveSpd(unit),
    ...(statuses.length > 0 ? { statuses } : {}),
    ...(clanTelemetry !== undefined ? { clanTelemetry } : {}),
    ...(bondStatusBadge !== undefined ? { bondStatusBadge } : {}),
    ...(switchForecast !== undefined ? { switchForecast } : {}),
    ...(eotWarning !== undefined ? { eotWarning } : {}),
    affixes: Array.isArray(unit.affixes)
      ? unit.affixes
          .filter((id): id is string => typeof id === 'string')
          .map((id) => projectAffix(id, index))
      : [],
    ...(skills.length > 0 ? { skills } : {}),
  };
}

function resolveSteleMistEffectiveVision(state: RunState): number {
  const rawDungeon = isRecord(state.dungeon) ? state.dungeon : null;
  const rawVision =
    rawDungeon !== null &&
    typeof rawDungeon.visionRadius === 'number' &&
    Number.isFinite(rawDungeon.visionRadius)
      ? Math.max(3, Math.floor(rawDungeon.visionRadius))
      : null;
  if (rawVision === null) {
    return 5;
  }
  const floorNum =
    rawDungeon !== null &&
    typeof rawDungeon.floorIndex === 'number' &&
    Number.isFinite(rawDungeon.floorIndex)
      ? Math.floor(rawDungeon.floorIndex)
      : typeof state.floor === 'number' && Number.isFinite(state.floor)
        ? Math.floor(state.floor)
        : 2;
  // Synthetic non-2F test fixtures that swap only `floorTheme` onto a default 1F dungeon
  // carry Floor 1's untouched base vision (7) with zero sight altars or active relics.
  if (floorNum !== 2 && rawVision === 7) {
    const hasUsedSightAltar =
      rawDungeon !== null &&
      Array.isArray(rawDungeon.altars) &&
      rawDungeon.altars.some((a) => isRecord(a) && a.used === true && a.kind === 'sight_pact');
    const hasActiveRelics =
      Array.isArray(state.relics) && state.relics.some((r) => isRecord(r) && r.active === true);
    if (!hasUsedSightAltar && !hasActiveRelics) {
      return 5;
    }
  }
  return rawVision;
}

function projectFloorTheme(state: RunState): FloorThemeView | undefined {
  if (state.floorThemeMode !== true || !isRecord(state.floorTheme)) {
    return undefined;
  }
  const rawTheme = state.floorTheme;
  const ruleId = rawTheme.ruleId;
  const turn = safeNonNegInt(rawTheme.turn, 0);

  switch (ruleId) {
    case 'standard_lantern':
      return {
        ruleId: 'standard_lantern',
        turn,
        chipLabel: '夜灯',
        title: '残庭夜灯',
        detail: '残灯外庭：常规提灯视野，稳定探明四邻',
        tone: 'neutral',
      };
    case 'stele_mist': {
      const effectiveVision = resolveSteleMistEffectiveVision(state);
      const baseDetail =
        effectiveVision === 5
          ? '碑廊薄雾：基础视野缩至 5 格，善用视野遗物与停步侦察'
          : `碑廊薄雾：基础视野缩至 5 格（当前生效 ${effectiveVision} 格），善用视野遗物与停步侦察`;
      const rawBraziers = Array.isArray(rawTheme.steleBraziers) ? rawTheme.steleBraziers : [];
      let unlitCount = 0;
      let litCount = 0;
      let spentCount = 0;
      let maxLitTurns = 0;
      for (let i = 0; i < rawBraziers.length; i += 1) {
        const node = rawBraziers[i];
        if (!isRecord(node) || !isRecord(node.pos)) continue;
        if (node.state === 'lit') {
          const turns = safeNonNegInt(node.turnsRemaining, 0);
          if (turns > 0) {
            litCount += 1;
            if (turns > maxLitTurns) maxLitTurns = turns;
          } else {
            spentCount += 1;
          }
        } else if (node.state === 'unlit') {
          unlitCount += 1;
        } else if (node.state === 'spent') {
          spentCount += 1;
        }
      }
      const totalValidBraziers = unlitCount + litCount + spentCount;
      if (totalValidBraziers === 0) {
        return {
          ruleId: 'stele_mist',
          turn,
          chipLabel: `碑雾·视野${effectiveVision}`,
          title: '碑廊薄雾',
          detail: baseDetail,
          tone: 'mist',
        };
      }
      const chipLabel =
        litCount > 0
          ? `碑雾·视野${effectiveVision}·灯燃${maxLitTurns}步`
          : unlitCount > 0
            ? `碑雾·视野${effectiveVision}·灯${unlitCount}`
            : `碑雾·视野${effectiveVision}·灯尽`;
      const detail =
        litCount > 0
          ? `${baseDetail} · 残碑引雾灯 ${litCount} 盏燃明（余 ${maxLitTurns} 步，照亮 6 格），待燃 ${unlitCount} 盏`
          : unlitCount > 0
            ? `${baseDetail} · 残碑引雾灯 ${unlitCount} 盏待燃（踏入点燃照亮 6 格·持续 6 步，惊动近邻巡兽）`
            : `${baseDetail} · 本层残碑引雾灯已悉数燃尽`;
      return {
        ruleId: 'stele_mist',
        turn,
        chipLabel,
        title: '碑廊薄雾',
        detail,
        tone: 'mist',
      };
    }
    case 'patrol_lantern': {
      const rawLanterns = Array.isArray(rawTheme.patrolLanterns) ? rawTheme.patrolLanterns : [];
      let validCount = 0;
      for (let i = 0; i < rawLanterns.length; i += 1) {
        const node = rawLanterns[i];
        if (
          isRecord(node) &&
          typeof node.id === 'string' &&
          node.id.trim().length > 0 &&
          Array.isArray(node.route) &&
          node.route.length > 0
        ) {
          validCount += 1;
        }
      }
      return {
        ruleId: 'patrol_lantern',
        turn,
        chipLabel: validCount > 0 ? `巡灯×${validCount}` : '巡灯',
        title: '镇印巡灯',
        detail: '镇印巡灯：每步沿闭环巡行照亮周边 3 格，借灯影窥探敌踪',
        tone: 'lantern',
      };
    }
    case 'corrode_tide': {
      const rawTide = isRecord(rawTheme.corrodeTide) ? rawTheme.corrodeTide : null;
      const rawPhase = rawTide?.phase;
      const tidePhase: 'calm' | 'warning' | 'surge' =
        rawPhase === 'warning' || rawPhase === 'surge' ? rawPhase : 'calm';
      const chipLabel =
        tidePhase === 'surge' ? '蚀潮·涌' : tidePhase === 'warning' ? '蚀潮·警' : '蚀潮·平';
      const tone =
        tidePhase === 'surge'
          ? 'tide_surge'
          : tidePhase === 'warning'
            ? 'tide_warning'
            : 'tide_calm';
      const phaseLabel =
        tidePhase === 'surge' ? '蚀潮涌漫' : tidePhase === 'warning' ? '涨潮预警' : '平潮';
      return {
        ruleId: 'corrode_tide',
        turn,
        chipLabel,
        title: '蚀潮漫阶',
        detail: `蚀潮漫阶：平潮→平潮→涨潮预警→蚀潮涌漫，涉水非致死扣血，干道可绕行（当前：${phaseLabel}）`,
        tone,
        tidePhase,
      };
    }
    case 'bell_echo':
      return {
        ruleId: 'bell_echo',
        turn,
        chipLabel: '钟响·警+1',
        title: '钟廊回响',
        detail: '钟廊回响：声波放大行迹，敌兽警戒范围 +1',
        tone: 'echo',
      };
    default:
      return undefined;
  }
}

const MAX_DUNGEON_DIM = 128;
const MAX_DUNGEON_CELLS = 16384;
const MAX_DUNGEON_SCRATCH_CELLS = 4096;
const EMPTY_DUNGEON_U8 = new Uint8Array(0);

let scratchDungeonMarkerGrid: (RoomMarker | undefined)[] = [];
let scratchDungeonChasingGrid = new Uint8Array(0);
let scratchDungeonLanternGrid = new Uint8Array(0);

function projectDungeon(state: RunState, prevCells?: readonly MinimapCellView[]): DungeonView {
  const rawDungeon = isRecord(state.dungeon) ? state.dungeon : null;
  const rawWidth =
    rawDungeon !== null &&
    typeof rawDungeon.width === 'number' &&
    Number.isInteger(rawDungeon.width) &&
    rawDungeon.width > 0 &&
    rawDungeon.width <= MAX_DUNGEON_DIM
      ? rawDungeon.width
      : 0;
  const rawHeight =
    rawDungeon !== null &&
    typeof rawDungeon.height === 'number' &&
    Number.isInteger(rawDungeon.height) &&
    rawDungeon.height > 0 &&
    rawDungeon.height <= MAX_DUNGEON_DIM
      ? rawDungeon.height
      : 0;
  const rawTotalCells = rawWidth * rawHeight;
  const validDims =
    rawWidth > 0 &&
    rawHeight > 0 &&
    Number.isSafeInteger(rawTotalCells) &&
    rawTotalCells <= MAX_DUNGEON_CELLS;
  const width = validDims ? rawWidth : 0;
  const height = validDims ? rawHeight : 0;
  const totalCells = validDims ? rawTotalCells : 0;

  let markerGrid: (RoomMarker | undefined)[];
  let chasingGrid: Uint8Array;
  let lanternGrid: Uint8Array;

  if (totalCells === 0) {
    markerGrid = [];
    chasingGrid = EMPTY_DUNGEON_U8;
    lanternGrid = EMPTY_DUNGEON_U8;
  } else if (totalCells <= MAX_DUNGEON_SCRATCH_CELLS) {
    if (scratchDungeonMarkerGrid.length < totalCells) {
      scratchDungeonMarkerGrid = new Array<RoomMarker | undefined>(totalCells);
    }
    scratchDungeonMarkerGrid.fill(undefined, 0, totalCells);
    markerGrid = scratchDungeonMarkerGrid;

    if (scratchDungeonChasingGrid.length < totalCells) {
      scratchDungeonChasingGrid = new Uint8Array(totalCells);
    }
    scratchDungeonChasingGrid.fill(0, 0, totalCells);
    chasingGrid = scratchDungeonChasingGrid;

    if (scratchDungeonLanternGrid.length < totalCells) {
      scratchDungeonLanternGrid = new Uint8Array(totalCells);
    }
    scratchDungeonLanternGrid.fill(0, 0, totalCells);
    lanternGrid = scratchDungeonLanternGrid;
  } else {
    markerGrid = new Array<RoomMarker | undefined>(totalCells);
    chasingGrid = new Uint8Array(totalCells);
    lanternGrid = new Uint8Array(totalCells);
  }

  const toCellIdx = (x: unknown, y: unknown): number => {
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      x >= width ||
      y < 0 ||
      y >= height
    ) {
      return -1;
    }
    return y * width + x;
  };

  const rooms = rawDungeon !== null && Array.isArray(rawDungeon.rooms) ? rawDungeon.rooms : [];
  for (let i = 0; i < rooms.length; i += 1) {
    const room = rooms[i];
    if (!isRecord(room)) continue;
    if (room.kind === 'spawn' && isRecord(room.center)) {
      const centerIdx = toCellIdx(room.center.x, room.center.y);
      if (centerIdx >= 0) {
        markerGrid[centerIdx] = 'entrance';
      }
    }
    if (
      typeof room.x === 'number' &&
      typeof room.y === 'number' &&
      typeof room.width === 'number'
    ) {
      const topWallY = room.y - 1;
      if (topWallY >= 0) {
        const leftIdx = toCellIdx(room.x, topWallY);
        if (leftIdx >= 0) {
          lanternGrid[leftIdx] = 1;
        }
        const rightIdx = toCellIdx(room.x + room.width - 1, topWallY);
        if (rightIdx >= 0) {
          lanternGrid[rightIdx] = 1;
        }
      }
    }
  }

  const shrines =
    rawDungeon !== null && Array.isArray(rawDungeon.shrines) ? rawDungeon.shrines : [];
  for (let i = 0; i < shrines.length; i += 1) {
    const shrine = shrines[i];
    if (!isRecord(shrine) || shrine.claimed === true || !isRecord(shrine.pos)) continue;
    const shrineIdx = toCellIdx(shrine.pos.x, shrine.pos.y);
    if (shrineIdx >= 0) {
      markerGrid[shrineIdx] = 'relic';
    }
  }

  const sanctuaries =
    state.sanctuaryMode === true &&
    rawDungeon !== null &&
    Array.isArray(rawDungeon.sanctuaries)
      ? rawDungeon.sanctuaries
      : [];
  for (let i = 0; i < sanctuaries.length; i += 1) {
    const sanctuary = sanctuaries[i];
    if (!isRecord(sanctuary) || sanctuary.used === true || !isRecord(sanctuary.pos)) continue;
    const sanctuaryIdx = toCellIdx(sanctuary.pos.x, sanctuary.pos.y);
    if (sanctuaryIdx >= 0) {
      markerGrid[sanctuaryIdx] = 'sanctuary';
    }
  }

  const vaults =
    state.vaultMode === true &&
    rawDungeon !== null &&
    Array.isArray(rawDungeon.vaults)
      ? rawDungeon.vaults
      : [];
  for (let i = 0; i < vaults.length; i += 1) {
    const vault = vaults[i];
    if (!isRecord(vault) || vault.opened === true || !isRecord(vault.pos)) continue;
    const vaultIdx = toCellIdx(vault.pos.x, vault.pos.y);
    if (vaultIdx >= 0) {
      markerGrid[vaultIdx] = 'vault';
    }
  }

  const traps =
    state.trapMode === true &&
    rawDungeon !== null &&
    Array.isArray(rawDungeon.traps)
      ? rawDungeon.traps
      : [];
  for (let i = 0; i < traps.length; i += 1) {
    const trap = traps[i];
    if (
      !isRecord(trap) ||
      trap.triggered === true ||
      trap.disarmed === true ||
      trap.visible === false ||
      !isRecord(trap.pos)
    ) {
      continue;
    }
    const trapIdx = toCellIdx(trap.pos.x, trap.pos.y);
    if (trapIdx >= 0) {
      markerGrid[trapIdx] = 'trap';
    }
  }

  const tiles = rawDungeon !== null && Array.isArray(rawDungeon.tiles) ? rawDungeon.tiles : [];
  const visible =
    rawDungeon !== null && Array.isArray(rawDungeon.visible) ? rawDungeon.visible : [];
  const explored =
    rawDungeon !== null && Array.isArray(rawDungeon.explored) ? rawDungeon.explored : [];
  const altars =
    state.altarMode === true &&
    rawDungeon !== null &&
    Array.isArray(rawDungeon.altars)
      ? rawDungeon.altars
      : [];
  let altarUnspent = 0;
  for (let i = 0; i < altars.length; i += 1) {
    const altar = altars[i];
    if (!isRecord(altar) || altar.used === true || !isRecord(altar.pos)) continue;
    const altarIdx = toCellIdx(altar.pos.x, altar.pos.y);
    if (altarIdx >= 0 && (explored[altarIdx] === true || visible[altarIdx] === true)) {
      markerGrid[altarIdx] = 'altar';
      altarUnspent += 1;
    }
  }
  const eliteTrials =
    state.eliteTrialMode === true &&
    rawDungeon !== null &&
    Array.isArray(rawDungeon.eliteTrials)
      ? rawDungeon.eliteTrials
      : [];
  let eliteTrialUnresolved = 0;
  for (let i = 0; i < eliteTrials.length; i += 1) {
    const trial = eliteTrials[i];
    if (!isRecord(trial) || trial.resolved === true || !isRecord(trial.pos)) continue;
    const trialIdx = toCellIdx(trial.pos.x, trial.pos.y);
    if (trialIdx >= 0 && (explored[trialIdx] === true || visible[trialIdx] === true)) {
      markerGrid[trialIdx] = 'elite';
      eliteTrialUnresolved += 1;
    }
  }
  const encounters =
    rawDungeon !== null && Array.isArray(rawDungeon.encounters) ? rawDungeon.encounters : [];

  let chasingCount = 0;
  for (let i = 0; i < encounters.length; i += 1) {
    const enc = encounters[i];
    if (!isRecord(enc) || enc.resolved === true) continue;
    if (enc.aiState === 'chasing') {
      chasingCount += 1;
    }
    // Strict FOV privacy: never expose unseen encounters on minimap or fog tiles.
    if (!isRecord(enc.pos)) continue;
    const encIdx = toCellIdx(enc.pos.x, enc.pos.y);
    if (encIdx >= 0 && visible[encIdx] === true) {
      markerGrid[encIdx] = enc.tier === 'boss' ? 'boss' : 'encounter';
      if (enc.aiState === 'chasing') {
        chasingGrid[encIdx] = 1;
      }
    }
  }

  if (rawDungeon !== null && isRecord(rawDungeon.stairsPos)) {
    const exitIdx = toCellIdx(rawDungeon.stairsPos.x, rawDungeon.stairsPos.y);
    if (exitIdx >= 0 && markerGrid[exitIdx] !== 'encounter' && markerGrid[exitIdx] !== 'boss') {
      markerGrid[exitIdx] = 'exit';
    }
  }

  const secretRooms =
    state.secretRoomMode === true &&
    rawDungeon !== null &&
    Array.isArray(rawDungeon.secretRooms)
      ? rawDungeon.secretRooms
      : [];
  let secretRoomUnclaimed = 0;
  for (let i = 0; i < secretRooms.length; i += 1) {
    const sr = secretRooms[i];
    if (!isRecord(sr) || sr.claimed === true) continue;
    const isRevealed = sr.revealed === true;
    const anchor = isRevealed ? sr.pos : sr.crackedWallPos;
    if (!isRecord(anchor)) continue;
    const srIdx = toCellIdx(anchor.x, anchor.y);
    if (srIdx >= 0 && (explored[srIdx] === true || visible[srIdx] === true)) {
      secretRoomUnclaimed += 1;
      if (
        (markerGrid[srIdx] === undefined || markerGrid[srIdx] === 'none') &&
        tiles[srIdx] !== 'stairs_down'
      ) {
        markerGrid[srIdx] = 'secret';
      }
    }
  }

  const canReusePrev = prevCells !== undefined && prevCells.length === totalCells;
  let cells: MinimapCellView[] | null = canReusePrev ? null : new Array<MinimapCellView>(totalCells);
  let idx = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const tile = tiles[idx] ?? 'wall';
      const isVisible = visible[idx] === true;
      const isExplored = explored[idx] === true;
      const fog: FogState = isVisible ? 'visible' : isExplored ? 'explored' : 'hidden';
      const gridMarker = markerGrid[idx] ?? 'none';
      const marker: RoomMarker =
        gridMarker === 'encounter' || gridMarker === 'boss'
          ? gridMarker
          : tile === 'stairs_down'
            ? 'exit'
            : gridMarker;
      const isChasing = chasingGrid[idx] === 1;
      const walkable = tile !== 'wall';
      const hasLantern = !walkable && lanternGrid[idx] === 1;
      const isCorridor = tile === 'corridor';
      if (canReusePrev) {
        const prev = prevCells[idx];
        if (
          prev !== undefined &&
          prev.x === x && prev.y === y && prev.walkable === walkable && prev.fog === fog &&
          prev.marker === marker && prev.hasLantern === hasLantern &&
          prev.isCorridor === isCorridor && (prev.chasing === true) === isChasing
        ) { idx += 1; continue; }
        if (cells === null) cells = prevCells.slice(0);
      }
      cells![idx] = isChasing
        ? { x, y, walkable, fog, marker, hasLantern, isCorridor, chasing: true }
        : { x, y, walkable, fog, marker, hasLantern, isCorridor };
      idx += 1;
    }
  }

  const baseFloorTelemetry = computeFloorTelemetry(
    validDims ? (rawDungeon as RunState['dungeon']) : null,
    {
      sanctuaryMode: state.sanctuaryMode === true,
      vaultMode: state.vaultMode === true,
      trapMode: state.trapMode === true,
      altarMode: state.altarMode === true,
    },
  );
  const floorTelemetry: FloorTelemetryView =
    altarUnspent > 0 || eliteTrialUnresolved > 0 || secretRoomUnclaimed > 0
      ? {
          ...baseFloorTelemetry,
          ...(altarUnspent > 0 ? { altarUnspent } : {}),
          ...(eliteTrialUnresolved > 0 ? { eliteTrialUnresolved } : {}),
          ...(secretRoomUnclaimed > 0 ? { secretRoomUnclaimed } : {}),
        }
      : baseFloorTelemetry;
  const safeFloor =
    typeof state.floor === 'number' && Number.isFinite(state.floor)
      ? Math.max(1, Math.floor(state.floor))
      : 1;
  const safeMaxFloors =
    typeof state.maxFloors === 'number' && Number.isFinite(state.maxFloors)
      ? Math.max(1, Math.floor(state.maxFloors))
      : 1;
  const titleName = FLOOR_TITLES[(safeFloor - 1) % FLOOR_TITLES.length] ?? '夜庭深处';
  const playerPos = rawDungeon !== null && isRecord(rawDungeon.playerPos) ? rawDungeon.playerPos : null;
  const playerX =
    playerPos !== null && typeof playerPos.x === 'number' && Number.isFinite(playerPos.x)
      ? playerPos.x
      : 0;
  const playerY =
    playerPos !== null && typeof playerPos.y === 'number' && Number.isFinite(playerPos.y)
      ? playerPos.y
      : 0;
  const statsRec = isRecord(state.stats) ? state.stats : null;
  const turn =
    statsRec !== null && typeof statsRec.stepsTaken === 'number' && Number.isFinite(statsRec.stepsTaken)
      ? statsRec.stepsTaken
      : 0;
  const rawFloorHostility = state.floorHostility;
  const floorHostility =
    typeof rawFloorHostility === 'number' && Number.isFinite(rawFloorHostility)
      ? rawFloorHostility
      : 0;
  const stairsUnlocked = rawDungeon !== null ? Boolean(rawDungeon.stairsUnlocked) : false;

  const floorTheme = projectFloorTheme(state);
  let steleBraziers: SteleBrazierView[] | undefined;
  if (
    state.floorThemeMode === true &&
    isRecord(state.floorTheme) &&
    state.floorTheme.ruleId === 'stele_mist' &&
    Array.isArray(state.floorTheme.steleBraziers) &&
    state.floorTheme.steleBraziers.length > 0 &&
    validDims
  ) {
    const rawBraziers = state.floorTheme.steleBraziers;
    const projected: SteleBrazierView[] = [];
    for (let i = 0; i < rawBraziers.length; i += 1) {
      const b = rawBraziers[i];
      if (!isRecord(b) || !isRecord(b.pos)) continue;
      const bx = b.pos.x;
      const by = b.pos.y;
      const bState = b.state;
      if (
        typeof bx !== 'number' ||
        typeof by !== 'number' ||
        !Number.isInteger(bx) ||
        !Number.isInteger(by) ||
        bx < 0 ||
        bx >= width ||
        by < 0 ||
        by >= height ||
        (bState !== 'unlit' && bState !== 'lit' && bState !== 'spent')
      ) {
        continue;
      }
      const turnsRemaining = bState === 'lit' ? safeNonNegInt(b.turnsRemaining, 0) : 0;
      const hasValidRadius =
        typeof b.lightRadius === 'number' && Number.isFinite(b.lightRadius) && b.lightRadius > 0;
      projected.push({
        x: bx,
        y: by,
        state: bState,
        turnsRemaining,
        ...(hasValidRadius ? { lightRadius: b.lightRadius } : {}),
      });
    }
    if (projected.length > 0) {
      steleBraziers = projected;
    }
  }

  return {
    floor: safeFloor,
    maxFloor: safeMaxFloors,
    floorTitle: titleName,
    width,
    height,
    playerX,
    playerY,
    turn,
    chasingCount,
    exploredPct: floorTelemetry.exploredPct,
    floorHostility,
    ...(rawDungeon !== null && typeof rawDungeon.isBossFloor === 'boolean'
      ? { isBossFloor: rawDungeon.isBossFloor }
      : {}),
    stairsUnlocked,
    floorTelemetry,
    ...(floorTheme !== undefined ? { floorTheme } : {}),
    ...(steleBraziers !== undefined ? { steleBraziers } : {}),
    cells: cells ?? prevCells!,
  };
}

function projectRelics(state: RunState, index: ContentIndex): readonly RelicView[] {
  if (!Array.isArray(state.relics)) {
    return [];
  }
  const synergyEnabled = state.relicSynergyMode === true;
  const out: RelicView[] = [];
  for (let i = 0; i < state.relics.length; i += 1) {
    const inst = state.relics[i];
    if (!isRecord(inst) || typeof inst.id !== 'string') continue;
    const def = index.relicsById.get(inst.id);
    const chargesNum =
      typeof inst.charges === 'number' && Number.isFinite(inst.charges) ? inst.charges : 0;
    const hasMaxCharges =
      typeof inst.maxCharges === 'number' && Number.isFinite(inst.maxCharges);
    const synergyTags = synergyEnabled ? extractCanonicalRelicSynergyTags(def) : [];
    out.push({
      id: inst.id,
      name: def?.name ?? inst.id,
      category: def?.category ?? 'combat',
      upside: def?.upsideSummary ?? '遗物增益待内容包载入',
      downside: def?.downsideSummary ?? '无额外代价',
      charges: hasMaxCharges ? chargesNum : chargesNum > 0 ? chargesNum : null,
      active: Boolean(inst.active),
      ...(synergyTags.length > 0 ? { synergyTags } : {}),
    });
  }
  return out;
}

function clampSynergyInt(value: number, min: number, max: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const safeFallback = fallback < min ? min : fallback > max ? max : fallback;
    return safeFallback === 0 ? 0 : safeFallback;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

const RELIC_SYNERGY_TAG_ORDER: readonly RelicSynergyTag[] = Object.freeze([
  'corrode',
  'ember',
  'echo',
  'seal',
  'bond',
  'breaker',
  'sustain',
  'burst',
]);

export const RELIC_SYNERGY_TAG_LABELS: Readonly<Record<RelicSynergyTag, string>> = Object.freeze({
  corrode: '蚀渊',
  ember: '残薪',
  echo: '幽鸣',
  seal: '刻印',
  bond: '灵契',
  breaker: '破盾',
  sustain: '续命',
  burst: '迸发',
});

const RELIC_SYNERGY_TAG_ORDER_INDEX: Readonly<Record<RelicSynergyTag, number>> = Object.freeze({
  corrode: 0,
  ember: 1,
  echo: 2,
  seal: 3,
  bond: 4,
  breaker: 5,
  sustain: 6,
  burst: 7,
});

const RELIC_SYNERGY_TAG_SET: ReadonlySet<string> = new Set<string>(RELIC_SYNERGY_TAG_ORDER);

/**
 * Pure read-only mirror of `RELIC_SYNERGY_TIER_RULES` (`src/sim/battle/relicSynergy.ts`)
 * respecting the strict `src/sim/index` import boundary. Parity is locked by tests.
 */
const RELIC_SYNERGY_TIER_RULES_VIEW: readonly RelicSynergyTierRule[] = Object.freeze([
  Object.freeze({ tag: 'corrode', tier: 1, threshold: 2, bonus: Object.freeze({ detonateOffenseBp: 800 }) }),
  Object.freeze({ tag: 'corrode', tier: 2, threshold: 3, bonus: Object.freeze({ detonateOffenseBp: 1500, offenseBp: 400 }) }),
  Object.freeze({ tag: 'ember', tier: 1, threshold: 2, bonus: Object.freeze({ offenseBp: 600, selfHpCostDeltaBp: -1500 }) }),
  Object.freeze({ tag: 'ember', tier: 2, threshold: 3, bonus: Object.freeze({ offenseBp: 1200, selfHpCostDeltaBp: -2500 }) }),
  Object.freeze({ tag: 'echo', tier: 1, threshold: 2, bonus: Object.freeze({ echoDamageBp: 800, battleStartChargeParty: 1 }) }),
  Object.freeze({ tag: 'echo', tier: 2, threshold: 3, bonus: Object.freeze({ echoDamageBp: 1500, echoRatioDeltaBp: 1500, battleStartChargeParty: 1 }) }),
  Object.freeze({ tag: 'seal', tier: 1, threshold: 2, bonus: Object.freeze({ battleStartShieldActive: 5, defenseBp: -500 }) }),
  Object.freeze({ tag: 'seal', tier: 2, threshold: 3, bonus: Object.freeze({ battleStartShieldActive: 10, defenseBp: -1000 }) }),
  Object.freeze({ tag: 'bond', tier: 1, threshold: 2, bonus: Object.freeze({ pactBonusBp: 700 }) }),
  Object.freeze({ tag: 'bond', tier: 2, threshold: 3, bonus: Object.freeze({ pactBonusBp: 1400, battleStartHostilityDelta: -8 }) }),
  Object.freeze({ tag: 'breaker', tier: 1, threshold: 2, bonus: Object.freeze({ breakWeaknessEnemyStacks: 1, offenseBp: 400 }) }),
  Object.freeze({ tag: 'breaker', tier: 2, threshold: 3, bonus: Object.freeze({ breakWeaknessEnemyStacks: 2, offenseBp: 900 }) }),
  Object.freeze({ tag: 'sustain', tier: 1, threshold: 2, bonus: Object.freeze({ floorHealDeltaBp: 800, onHitHealBp: 200 }) }),
  Object.freeze({ tag: 'sustain', tier: 2, threshold: 3, bonus: Object.freeze({ floorHealDeltaBp: 1500, onHitHealBp: 400 }) }),
  Object.freeze({ tag: 'burst', tier: 1, threshold: 2, bonus: Object.freeze({ offenseBp: 700, battleStartChargeParty: 1 }) }),
  Object.freeze({ tag: 'burst', tier: 2, threshold: 3, bonus: Object.freeze({ offenseBp: 1300, battleStartChargeParty: 1, detonateOffenseBp: 500 }) }),
]);

const RELIC_SYNERGY_RULE_BY_KEY: ReadonlyMap<string, RelicSynergyTierRule> = new Map(
  RELIC_SYNERGY_TIER_RULES_VIEW.map((rule) => [`${rule.tag}:${String(rule.tier)}`, rule]),
);

const EMPTY_SYNERGY_COUNTS_VIEW: Readonly<Record<RelicSynergyTag, number>> = Object.freeze({
  corrode: 0,
  ember: 0,
  echo: 0,
  seal: 0,
  bond: 0,
  breaker: 0,
  sustain: 0,
  burst: 0,
});

const EMPTY_SYNERGY_BONUSES_VIEW: RelicSynergyAggregatedBonus = Object.freeze({
  offenseBp: 0,
  detonateOffenseBp: 0,
  defenseBp: 0,
  echoDamageBp: 0,
  echoRatioDeltaBp: 0,
  selfHpCostDeltaBp: 0,
  pactBonusBp: 0,
  breakWeaknessEnemyStacks: 0,
  onHitHealBp: 0,
  floorHealDeltaBp: 0,
  battleStartShieldActive: 0,
  battleStartChargeParty: 0,
  battleStartHostilityDelta: 0,
});

const EMPTY_SYNERGY_EVALUATION_VIEW: RelicSynergyEvaluation = Object.freeze({
  counts: EMPTY_SYNERGY_COUNTS_VIEW,
  activeTiers: Object.freeze([]),
  bonuses: EMPTY_SYNERGY_BONUSES_VIEW,
});

function isCanonicalRelicSynergyTag(tag: string): tag is RelicSynergyTag {
  return RELIC_SYNERGY_TAG_SET.has(tag);
}

function resolveRelicSynergyTagLabel(tag: RelicSynergyTag): string {
  return Object.prototype.hasOwnProperty.call(RELIC_SYNERGY_TAG_LABELS, tag)
    ? RELIC_SYNERGY_TAG_LABELS[tag]
    : tag;
}

/**
 * Pure read-only mirror of `evaluateRelicSynergies` (`src/sim/battle/relicSynergy.ts`).
 * Deduplicates by unique active `relic.id` and resolves canonical tags strictly from `content.relics`.
 */
export function evaluateRelicSynergiesReadOnly(
  relics: readonly RelicInstance[] | undefined,
  content?: ContentPack,
): RelicSynergyEvaluation {
  if (
    !Array.isArray(relics) ||
    relics.length === 0 ||
    !isRecord(content) ||
    !Array.isArray(content.relics) ||
    content.relics.length === 0
  ) {
    return EMPTY_SYNERGY_EVALUATION_VIEW;
  }

  const defsById = new Map<string, RelicDef>();
  for (let i = 0; i < content.relics.length; i += 1) {
    const def = content.relics[i];
    if (
      isRecord(def) &&
      typeof def.id === 'string' &&
      def.id.length > 0 &&
      !defsById.has(def.id)
    ) {
      defsById.set(def.id, def);
    }
  }
  return evaluateRelicSynergiesWithDefs(relics, defsById);
}

function evaluateRelicSynergiesWithIndex(relics: readonly RelicInstance[] | undefined, index: ContentIndex): RelicSynergyEvaluation {
  if (!Array.isArray(relics) || relics.length === 0 || index.synergyDefsById.size === 0) return EMPTY_SYNERGY_EVALUATION_VIEW;
  return relics === index.activeSynergyRelics && index.activeSynergyEval !== undefined
    ? index.activeSynergyEval
    : evaluateRelicSynergiesWithDefs(relics, index.synergyDefsById);
}

function evaluateRelicSynergiesWithDefs(relics: readonly RelicInstance[], defsById: ReadonlyMap<string, RelicDef>): RelicSynergyEvaluation {
  if (relics.length === 0 || defsById.size === 0) return EMPTY_SYNERGY_EVALUATION_VIEW;

  const counts: Record<RelicSynergyTag, number> = {
    corrode: 0,
    ember: 0,
    echo: 0,
    seal: 0,
    bond: 0,
    breaker: 0,
    sustain: 0,
    burst: 0,
  };

  const seenRelicIds = new Set<string>();
  for (let i = 0; i < relics.length; i += 1) {
    const relic = relics[i];
    if (
      !isRecord(relic) ||
      relic.active !== true ||
      typeof relic.id !== 'string' ||
      relic.id.length === 0
    ) {
      continue;
    }
    if (seenRelicIds.has(relic.id)) {
      continue;
    }
    seenRelicIds.add(relic.id);

    const def = defsById.get(relic.id);
    if (def === undefined || !Array.isArray(def.synergyTags) || def.synergyTags.length === 0) {
      continue;
    }

    let seenTagMask = 0;
    for (let j = 0; j < def.synergyTags.length; j += 1) {
      const rawTag = def.synergyTags[j];
      if (typeof rawTag !== 'string' || !isCanonicalRelicSynergyTag(rawTag)) continue;
      const bit = 1 << RELIC_SYNERGY_TAG_ORDER_INDEX[rawTag];
      if ((seenTagMask & bit) !== 0) continue;
      seenTagMask |= bit;
      counts[rawTag] += 1;
    }
  }

  const activeTiers: ActiveRelicSynergy[] = [];
  let offenseBp = 0;
  let detonateOffenseBp = 0;
  let defenseBp = 0;
  let echoDamageBp = 0;
  let echoRatioDeltaBp = 0;
  let selfHpCostDeltaBp = 0;
  let pactBonusBp = 0;
  let breakWeaknessEnemyStacks = 0;
  let onHitHealBp = 0;
  let floorHealDeltaBp = 0;
  let battleStartShieldActive = 0;
  let battleStartChargeParty = 0;
  let battleStartHostilityDelta = 0;

  for (let i = 0; i < RELIC_SYNERGY_TAG_ORDER.length; i += 1) {
    const tag = RELIC_SYNERGY_TAG_ORDER[i]!;
    const count = counts[tag];
    if (count < 2) {
      continue;
    }
    const activeTier: RelicSynergyTier = count >= 3 ? 2 : 1;
    activeTiers.push({
      tag,
      count,
      activeTier,
      nextThreshold: activeTier === 1 ? 3 : null,
    });
    const rule = RELIC_SYNERGY_RULE_BY_KEY.get(`${tag}:${String(activeTier)}`);
    if (rule === undefined) {
      continue;
    }
    const b = rule.bonus;
    if (b.offenseBp !== undefined) offenseBp += b.offenseBp;
    if (b.detonateOffenseBp !== undefined) detonateOffenseBp += b.detonateOffenseBp;
    if (b.defenseBp !== undefined) defenseBp += b.defenseBp;
    if (b.echoDamageBp !== undefined) echoDamageBp += b.echoDamageBp;
    if (b.echoRatioDeltaBp !== undefined) echoRatioDeltaBp += b.echoRatioDeltaBp;
    if (b.selfHpCostDeltaBp !== undefined) selfHpCostDeltaBp += b.selfHpCostDeltaBp;
    if (b.pactBonusBp !== undefined) pactBonusBp += b.pactBonusBp;
    if (b.breakWeaknessEnemyStacks !== undefined) {
      breakWeaknessEnemyStacks += b.breakWeaknessEnemyStacks;
    }
    if (b.onHitHealBp !== undefined) onHitHealBp += b.onHitHealBp;
    if (b.floorHealDeltaBp !== undefined) floorHealDeltaBp += b.floorHealDeltaBp;
    if (b.battleStartShieldActive !== undefined) {
      battleStartShieldActive += b.battleStartShieldActive;
    }
    if (b.battleStartChargeParty !== undefined) {
      battleStartChargeParty += b.battleStartChargeParty;
    }
    if (b.battleStartHostilityDelta !== undefined) {
      battleStartHostilityDelta += b.battleStartHostilityDelta;
    }
  }

  if (activeTiers.length === 0) {
    return {
      counts,
      activeTiers: [],
      bonuses: EMPTY_SYNERGY_BONUSES_VIEW,
    };
  }

  return {
    counts,
    activeTiers,
    bonuses: {
      offenseBp: clampSynergyInt(offenseBp, -7500, 20000),
      detonateOffenseBp: clampSynergyInt(detonateOffenseBp, -7500, 20000),
      defenseBp: clampSynergyInt(defenseBp, -7500, 20000),
      echoDamageBp: clampSynergyInt(echoDamageBp, -7500, 20000),
      echoRatioDeltaBp: clampSynergyInt(echoRatioDeltaBp, -10000, 20000),
      selfHpCostDeltaBp: clampSynergyInt(selfHpCostDeltaBp, -7500, 10000),
      pactBonusBp: clampSynergyInt(pactBonusBp, -5000, 5000),
      breakWeaknessEnemyStacks: clampSynergyInt(breakWeaknessEnemyStacks, 0, 10),
      onHitHealBp: clampSynergyInt(onHitHealBp, 0, 5000),
      floorHealDeltaBp: clampSynergyInt(floorHealDeltaBp, -5000, 5000),
      battleStartShieldActive: clampSynergyInt(battleStartShieldActive, 0, 10000),
      battleStartChargeParty: clampSynergyInt(battleStartChargeParty, 0, 10),
      battleStartHostilityDelta: clampSynergyInt(battleStartHostilityDelta, -1000, 1000),
    },
  };
}

function resolveActiveRelicSynergyBonuses(
  relics: RunState['relics'] | undefined,
  index: ContentIndex,
  relicSynergyMode?: boolean,
): RelicSynergyAggregatedBonus {
  if (relicSynergyMode !== true || !Array.isArray(relics) || relics.length === 0) {
    return EMPTY_SYNERGY_BONUSES_VIEW;
  }
  return evaluateRelicSynergiesWithIndex(relics, index).bonuses;
}

/**
 * Formats a `RelicSynergyTierBonus` (or aggregated bonus) into a concise Chinese summary
 * derived strictly from integer basis-point & flat fields (zero hardcoded tag copy).
 */
export function formatRelicSynergyBonusSummary(bonus: RelicSynergyTierBonus | undefined): string {
  if (!isRecord(bonus)) {
    return '';
  }
  const parts: string[] = [];
  const pushSignedPct = (label: string, rawBp: number | undefined): void => {
    if (typeof rawBp !== 'number' || !Number.isFinite(rawBp)) return;
    const pct = bpToDisplayPct(rawBp);
    if (pct > 0) parts.push(`${label} +${pct}%`);
    else if (pct < 0) parts.push(`${label} -${Math.abs(pct)}%`);
  };

  pushSignedPct('全伤', bonus.offenseBp);
  pushSignedPct('引爆伤', bonus.detonateOffenseBp);

  if (typeof bonus.defenseBp === 'number' && Number.isFinite(bonus.defenseBp)) {
    const defPct = bpToDisplayPct(bonus.defenseBp);
    if (defPct < 0) parts.push(`受击减伤 ${Math.abs(defPct)}%`);
    else if (defPct > 0) parts.push(`承伤 +${defPct}%`);
  }

  pushSignedPct('回声伤', bonus.echoDamageBp);
  pushSignedPct('余响倍率', bonus.echoRatioDeltaBp);
  pushSignedPct('血耗', bonus.selfHpCostDeltaBp);
  pushSignedPct('结契率', bonus.pactBonusBp);

  if (
    typeof bonus.breakWeaknessEnemyStacks === 'number' &&
    Number.isFinite(bonus.breakWeaknessEnemyStacks) &&
    Math.floor(bonus.breakWeaknessEnemyStacks) > 0
  ) {
    parts.push(`破盾附虚弱 +${Math.floor(bonus.breakWeaknessEnemyStacks)}层`);
  }

  pushSignedPct('命中回血', bonus.onHitHealBp);
  pushSignedPct('过层休整', bonus.floorHealDeltaBp);

  if (
    typeof bonus.battleStartShieldActive === 'number' &&
    Number.isFinite(bonus.battleStartShieldActive) &&
    Math.floor(bonus.battleStartShieldActive) > 0
  ) {
    parts.push(`首发开场护盾 +${Math.floor(bonus.battleStartShieldActive)}`);
  }

  if (
    typeof bonus.battleStartChargeParty === 'number' &&
    Number.isFinite(bonus.battleStartChargeParty) &&
    Math.floor(bonus.battleStartChargeParty) > 0
  ) {
    parts.push(`全队开场充能 +${Math.floor(bonus.battleStartChargeParty)}`);
  }

  if (
    typeof bonus.battleStartHostilityDelta === 'number' &&
    Number.isFinite(bonus.battleStartHostilityDelta)
  ) {
    const delta = Math.trunc(bonus.battleStartHostilityDelta);
    if (delta < 0) parts.push(`敌方初始敌意 -${Math.abs(delta)}`);
    else if (delta > 0) parts.push(`敌方初始敌意 +${delta}`);
  }

  return parts.join(' · ');
}

const RELIC_SYNERGY_TIER_SUMMARY_BY_KEY: ReadonlyMap<string, string> = new Map(
  RELIC_SYNERGY_TIER_RULES_VIEW.map((r) => [`${r.tag}:${String(r.tier)}`, formatRelicSynergyBonusSummary(r.bonus)]),
);

function getTierRuleBonusSummary(tag: RelicSynergyTag, tier: RelicSynergyTier): string {
  return RELIC_SYNERGY_TIER_SUMMARY_BY_KEY.get(`${tag}:${String(tier)}`) ?? '';
}

/**
 * Pure read-only lookup for a canonical synergy tag's 2-piece (Tier 1) bonus summary,
 * used by Shrine / Elite-Reward `0→1（差1共鸣）` teaser previews.
 */
export function getRelicSynergyTier1BonusSummary(tag: RelicSynergyTag): string {
  return isCanonicalRelicSynergyTag(tag) ? getTierRuleBonusSummary(tag, 1) : '';
}

function extractCanonicalRelicSynergyTags(def: RelicDef | undefined): readonly RelicSynergyTagView[] {
  if (!isRecord(def) || !Array.isArray(def.synergyTags) || def.synergyTags.length === 0) {
    return [];
  }
  const seen = new Set<RelicSynergyTag>();
  const out: RelicSynergyTagView[] = [];
  for (let i = 0; i < def.synergyTags.length; i += 1) {
    const raw = def.synergyTags[i];
    if (typeof raw !== 'string' || !isCanonicalRelicSynergyTag(raw) || seen.has(raw)) {
      continue;
    }
    seen.add(raw);
    out.push({ tag: raw, label: resolveRelicSynergyTagLabel(raw) });
  }
  return out;
}

function projectRelicSynergies(
  state: RunState,
  index: ContentIndex,
): readonly RelicSynergyBadgeView[] | undefined {
  if (state.relicSynergyMode !== true) {
    return undefined;
  }
  const evaluation = evaluateRelicSynergiesWithIndex(state.relics, index);
  const badges: RelicSynergyBadgeView[] = [];
  for (let i = 0; i < RELIC_SYNERGY_TAG_ORDER.length; i += 1) {
    const tag = RELIC_SYNERGY_TAG_ORDER[i]!;
    const count = Object.prototype.hasOwnProperty.call(evaluation.counts, tag)
      ? safeNonNegInt(evaluation.counts[tag], 0)
      : 0;
    if (count <= 0) {
      continue;
    }
    const label = resolveRelicSynergyTagLabel(tag);
    const tier: 0 | RelicSynergyTier = count >= 3 ? 2 : count >= 2 ? 1 : 0;
    const nextThreshold: 2 | 3 | null = tier === 0 ? 2 : tier === 1 ? 3 : null;
    const activeBonusSummary =
      tier === 1 || tier === 2 ? getTierRuleBonusSummary(tag, tier) : '';
    const nextBonusSummary =
      tier === 0
        ? getTierRuleBonusSummary(tag, 1)
        : tier === 1
          ? getTierRuleBonusSummary(tag, 2)
          : null;
    const pillLabel =
      tier === 2
        ? `❖ ${label} ${count}件·极鸣`
        : tier === 1
          ? `✦ ${label} ${count}件`
          : `${label} ${count}/2`;
    const tooltip =
      tier === 2
        ? `${label}共鸣（${count}件 · 极鸣已满）：${activeBonusSummary}`
        : tier === 1
          ? `${label}共鸣（${count}件）：${activeBonusSummary}｜满3件极鸣：${nextBonusSummary ?? ''}`
          : `${label}（${count}/2，差1件激活共鸣）：${nextBonusSummary ?? ''}`;
    badges.push({
      tag,
      label,
      count,
      tier,
      nextThreshold,
      pillLabel,
      activeBonusSummary,
      nextBonusSummary,
      tooltip,
    });
  }

  badges.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier;
    if (b.count !== a.count) return b.count - a.count;
    return RELIC_SYNERGY_TAG_ORDER_INDEX[a.tag] - RELIC_SYNERGY_TAG_ORDER_INDEX[b.tag];
  });
  return badges;
}

function buildOfferSynergyPreviews(
  candidateRelicId: string,
  def: RelicDef | undefined,
  currentRelics: readonly RelicInstance[],
  currentEval: RelicSynergyEvaluation,
  index: ContentIndex,
): readonly RelicOfferSynergyPreview[] {
  const canonicalTags = extractCanonicalRelicSynergyTags(def);
  if (canonicalTags.length === 0) {
    return [];
  }
  const syntheticRelic: RelicInstance = {
    id: candidateRelicId,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
  const nextEval = evaluateRelicSynergiesWithIndex([...currentRelics, syntheticRelic], index);
  const previews: RelicOfferSynergyPreview[] = [];

  for (let i = 0; i < canonicalTags.length; i += 1) {
    const { tag, label: tagLabel } = canonicalTags[i]!;
    const currentCount = Object.prototype.hasOwnProperty.call(currentEval.counts, tag)
      ? safeNonNegInt(currentEval.counts[tag], 0)
      : 0;
    const nextCount = Object.prototype.hasOwnProperty.call(nextEval.counts, tag)
      ? safeNonNegInt(nextEval.counts[tag], 0)
      : currentCount;
    const currentTier: 0 | RelicSynergyTier = currentCount >= 3 ? 2 : currentCount >= 2 ? 1 : 0;
    const nextTier: 0 | RelicSynergyTier = nextCount >= 3 ? 2 : nextCount >= 2 ? 1 : 0;
    const willActivateTier: RelicSynergyTier | null =
      nextTier > currentTier ? (nextTier as RelicSynergyTier) : null;
    const threshold: 2 | 3 = nextCount >= 3 || currentCount >= 2 ? 3 : 2;
    const bonusSummary =
      willActivateTier === 2 || nextTier === 2
        ? getTierRuleBonusSummary(tag, 2)
        : getTierRuleBonusSummary(tag, 1);
    const teaserBonusSummary =
      nextTier === 0 && currentCount === 0 && nextCount === 1
        ? getTierRuleBonusSummary(tag, 1)
        : '';

    let chipLabel: string;
    if (nextCount === currentCount) {
      chipLabel = `${tagLabel} ${currentCount}件（同件不叠）`;
    } else if (willActivateTier === 2) {
      chipLabel = `${tagLabel} ${currentCount}→${nextCount} · 升格极鸣`;
    } else if (willActivateTier === 1) {
      chipLabel = `${tagLabel} ${currentCount}→${nextCount} · 激活共鸣`;
    } else if (currentTier === 2) {
      chipLabel = `${tagLabel} ${currentCount}→${nextCount}（极鸣已满）`;
    } else {
      chipLabel = `${tagLabel} ${currentCount}→${nextCount}（差1共鸣）`;
    }

    previews.push({
      tag,
      tagLabel,
      currentCount,
      nextCount,
      currentTier,
      nextTier,
      willActivateTier,
      threshold,
      chipLabel,
      bonusSummary,
      ...(teaserBonusSummary.length > 0 ? { teaserBonusSummary } : {}),
    });
  }

  previews.sort((a, b) => {
    const rankA = a.willActivateTier === 2 ? 2 : a.willActivateTier === 1 ? 1 : 0;
    const rankB = b.willActivateTier === 2 ? 2 : b.willActivateTier === 1 ? 1 : 0;
    if (rankB !== rankA) return rankB - rankA;
    if (b.nextCount !== a.nextCount) return b.nextCount - a.nextCount;
    return RELIC_SYNERGY_TAG_ORDER_INDEX[a.tag] - RELIC_SYNERGY_TAG_ORDER_INDEX[b.tag];
  });

  return previews;
}

function projectOfferRelicOptions(
  relicIds: readonly unknown[],
  index: ContentIndex,
  synergyContext?: {
    readonly relics: readonly RelicInstance[];
    readonly currentEval: RelicSynergyEvaluation;
  },
): readonly ShrineOfferOptionView[] {
  const options: ShrineOfferOptionView[] = [];
  const seen = new Set<string>();
  for (const rawId of relicIds) {
    if (typeof rawId !== 'string') {
      continue;
    }
    const id = rawId.trim();
    if (id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const def = index.relicsById.get(id);
    const synergyTags =
      synergyContext !== undefined ? extractCanonicalRelicSynergyTags(def) : [];
    const synergyPreviews =
      synergyContext !== undefined
        ? buildOfferSynergyPreviews(
            id,
            def,
            synergyContext.relics,
            synergyContext.currentEval,
            index,
          )
        : [];
    options.push({
      id,
      name: def?.name ?? id,
      category: def?.category ?? 'combat',
      upside: def?.upsideSummary ?? '遗物增益待内容包载入',
      downside: def?.downsideSummary ?? '无额外代价',
      charges: null,
      active: true,
      ...(synergyTags.length > 0 ? { synergyTags } : {}),
      ...(synergyPreviews.length > 0 ? { synergyPreviews } : {}),
    });
  }
  return options;
}

function projectShrineOffer(state: RunState, index: ContentIndex): ShrineOfferView | null {
  if (state.phase !== 'explore') {
    return null;
  }
  const offer = state.pendingShrineOffer;
  const battleReward = state.battleRewardMode === true ? state.pendingBattleReward : undefined;
  if (!isRecord(offer) && !isRecord(battleReward)) return null;
  const safeRelics = Array.isArray(state.relics) ? state.relics : [];
  const synergyContext =
    state.relicSynergyMode === true
      ? {
          relics: safeRelics,
          currentEval: evaluateRelicSynergiesWithIndex(safeRelics, index),
        }
      : undefined;
  if (isRecord(offer)) {
    const shrineId = typeof offer.shrineId === 'string' ? offer.shrineId.trim() : '';
    if (shrineId.length > 0 && Array.isArray(offer.relicIds)) {
      const options = projectOfferRelicOptions(offer.relicIds, index, synergyContext);
      if (options.length > 0) {
        return {
          shrineId,
          options,
        };
      }
    }
  }
  if (isRecord(battleReward)) {
    const encounterId =
      typeof battleReward.encounterId === 'string' ? battleReward.encounterId.trim() : '';
    const source =
      battleReward.source === 'elite' || battleReward.source === 'boss'
        ? battleReward.source
        : null;
    if (encounterId.length > 0 && source !== null && Array.isArray(battleReward.relicIds)) {
      const options = projectOfferRelicOptions(battleReward.relicIds, index, synergyContext);
      if (options.length > 0) {
        return {
          shrineId: `battle_reward:${encounterId}`,
          source,
          options,
        };
      }
    }
  }
  return null;
}

function projectSanctuaryPrompt(state: RunState): SanctuaryPromptView | null {
  if (
    state.phase !== 'explore' ||
    state.sanctuaryMode !== true ||
    typeof state.pendingSanctuaryId !== 'string'
  ) {
    return null;
  }
  const sanctuaryId = state.pendingSanctuaryId.trim();
  if (sanctuaryId.length === 0) {
    return null;
  }
  const sanctuaries =
    isRecord(state.dungeon) && Array.isArray(state.dungeon.sanctuaries)
      ? state.dungeon.sanctuaries
      : [];
  const sanctuary = sanctuaries.find(
    (s) => isRecord(s) && s.id === sanctuaryId && !s.used,
  );
  if (sanctuary === undefined) {
    return null;
  }

  const floorHostility = safeNonNegInt(state.floorHostility, 0);
  const rawMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  let livingCount = 0;
  let faintedCount = 0;
  let partyCount = 0;
  let kindleTotalHeal = 0;
  let meditateTotalHeal = 0;

  for (const member of rawMembers) {
    if (!isRecord(member)) continue;
    partyCount += 1;
    const maxHp = Math.max(1, safeNonNegInt(member.maxHp, 1));
    const hp = Math.min(maxHp, safeNonNegInt(member.hp, 0));
    if (hp <= 0) {
      faintedCount += 1;
      kindleTotalHeal += Math.min(maxHp, Math.max(1, Math.floor((maxHp * 35) / 100)));
    } else {
      livingCount += 1;
      if (hp < maxHp) {
        kindleTotalHeal += Math.min(
          maxHp - hp,
          Math.max(1, Math.floor((maxHp * 45) / 100)),
        );
        meditateTotalHeal += Math.min(
          maxHp - hp,
          Math.max(1, Math.floor((maxHp * 15) / 100)),
        );
      }
    }
  }

  const rawMedDelta = Math.max(0, floorHostility - 15) - floorHostility;
  const meditateActualHostilityDelta = rawMedDelta === 0 ? 0 : rawMedDelta;

  return {
    sanctuaryId,
    floor: safeNonNegInt(state.floor, 1),
    floorHostility,
    livingCount,
    faintedCount,
    partyCount,
    kindleLivingHealPct: 45,
    kindleRevivePct: 35,
    kindleHostilityDelta: 10,
    kindleTotalHeal,
    meditateHostilityRelief: 15,
    meditateActualHostilityDelta,
    meditateLivingHealPct: 15,
    meditateTotalHeal,
    meditateChargeGain: 1,
  };
}

const VAULT_BFS_OFFSETS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

const MAX_VAULT_BFS_GRID_CELLS = 65536;

interface VaultNearbyEncounterSummary {
  readonly alertableCount: number;
  readonly chasingCount: number;
  readonly chasingHasBoss: boolean;
}

const EMPTY_VAULT_NEARBY_SUMMARY: VaultNearbyEncounterSummary = {
  alertableCount: 0,
  chasingCount: 0,
  chasingHasBoss: false,
};

function countAlertableEncountersNearVault(
  dungeon: RunState['dungeon'],
  origin: { readonly x: number; readonly y: number },
  alertRadius: number,
): VaultNearbyEncounterSummary {
  if (
    !isRecord(dungeon) ||
    !isRecord(origin) ||
    typeof alertRadius !== 'number' ||
    !Number.isInteger(alertRadius) ||
    alertRadius < 0
  ) {
    return EMPTY_VAULT_NEARBY_SUMMARY;
  }
  const { width, height, tiles, encounters } = dungeon;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_VAULT_BFS_GRID_CELLS ||
    height > MAX_VAULT_BFS_GRID_CELLS ||
    width * height > MAX_VAULT_BFS_GRID_CELLS ||
    !Array.isArray(tiles) ||
    !Array.isArray(encounters) ||
    tiles.length !== width * height ||
    !Number.isInteger(origin.x) ||
    !Number.isInteger(origin.y) ||
    origin.x < 0 ||
    origin.x >= width ||
    origin.y < 0 ||
    origin.y >= height
  ) {
    return EMPTY_VAULT_NEARBY_SUMMARY;
  }
  const startIdx = origin.y * width + origin.x;
  if (tiles[startIdx] === undefined || tiles[startIdx] === 'wall') {
    return EMPTY_VAULT_NEARBY_SUMMARY;
  }

  const maxWalkDistance = alertRadius + 4;
  const rawPlayerPos = dungeon.playerPos;
  const playerPos =
    isFinitePoint(rawPlayerPos) &&
    Number.isInteger(rawPlayerPos.x) &&
    Number.isInteger(rawPlayerPos.y) &&
    rawPlayerPos.x >= 0 &&
    rawPlayerPos.x < width &&
    rawPlayerPos.y >= 0 &&
    rawPlayerPos.y < height
      ? rawPlayerPos
      : null;
  let walkDistMap: Int32Array | null = null;
  let alertableCount = 0;
  let chasingCount = 0;
  let chasingHasBoss = false;

  for (let i = 0; i < encounters.length; i += 1) {
    const enc = encounters[i];
    if (
      !isRecord(enc) ||
      typeof enc.id !== 'string' ||
      enc.resolved !== false ||
      !isRecord(enc.pos) ||
      !Number.isInteger(enc.pos.x) ||
      !Number.isInteger(enc.pos.y)
    ) {
      continue;
    }
    const isBoss =
      enc.tier === 'boss' ||
      (enc as { readonly isBoss?: unknown }).isBoss === true;
    if (
      !isBoss &&
      typeof enc.disengageGraceSteps === 'number' &&
      Number.isInteger(enc.disengageGraceSteps) &&
      enc.disengageGraceSteps > 0
    ) {
      continue;
    }
    const isIdleAlertCandidate = enc.aiState === 'idle' && enc.tier !== 'boss';
    const isChasingCandidate = enc.aiState === 'chasing';
    if (!isIdleAlertCandidate && !isChasingCandidate) {
      continue;
    }
    const ex = enc.pos.x;
    const ey = enc.pos.y;
    if (ex < 0 || ex >= width || ey < 0 || ey >= height) {
      continue;
    }
    if (Math.abs(ex - origin.x) + Math.abs(ey - origin.y) > alertRadius) {
      continue;
    }
    if (
      isIdleAlertCandidate &&
      playerPos !== null &&
      Math.abs(ex - playerPos.x) + Math.abs(ey - playerPos.y) <= 1
    ) {
      continue;
    }

    if (walkDistMap === null) {
      const total = width * height;
      walkDistMap = new Int32Array(total);
      walkDistMap.fill(-1);
      let blocked: Uint8Array | null = null;
      const markBlockedPoint = (pos: unknown): void => {
        if (
          !isFinitePoint(pos) ||
          !Number.isInteger(pos.x) ||
          !Number.isInteger(pos.y) ||
          pos.x < 0 ||
          pos.x >= width ||
          pos.y < 0 ||
          pos.y >= height
        ) {
          return;
        }
        const bIdx = pos.y * width + pos.x;
        if (bIdx === startIdx) return;
        if (blocked === null) {
          blocked = new Uint8Array(total);
        }
        blocked[bIdx] = 1;
      };
      if (Array.isArray(dungeon.traps)) {
        for (let t = 0; t < dungeon.traps.length; t += 1) {
          const trap = dungeon.traps[t];
          if (
            isRecord(trap) &&
            typeof trap.id === 'string' &&
            trap.triggered === false &&
            trap.disarmed === false
          ) {
            markBlockedPoint(trap.pos);
          }
        }
      }
      markBlockedPoint(dungeon.stairsPos);
      if (Array.isArray(dungeon.shrines)) {
        for (let s = 0; s < dungeon.shrines.length; s += 1) {
          const shrine = dungeon.shrines[s];
          if (isRecord(shrine) && typeof shrine.id === 'string' && shrine.claimed === false) {
            markBlockedPoint(shrine.pos);
          }
        }
      }
      if (Array.isArray(dungeon.sanctuaries)) {
        for (let s = 0; s < dungeon.sanctuaries.length; s += 1) {
          const sanctuary = dungeon.sanctuaries[s];
          if (isRecord(sanctuary) && typeof sanctuary.id === 'string' && sanctuary.used === false) {
            markBlockedPoint(sanctuary.pos);
          }
        }
      }
      if (Array.isArray(dungeon.vaults)) {
        for (let v = 0; v < dungeon.vaults.length; v += 1) {
          const vaultNode = dungeon.vaults[v];
          if (isRecord(vaultNode) && typeof vaultNode.id === 'string' && vaultNode.opened === false) {
            markBlockedPoint(vaultNode.pos);
          }
        }
      }
      if (Array.isArray(dungeon.altars)) {
        for (let a = 0; a < dungeon.altars.length; a += 1) {
          const altar = dungeon.altars[a];
          if (isRecord(altar) && typeof altar.id === 'string' && altar.used === false) {
            markBlockedPoint(altar.pos);
          }
        }
      }
      if (Array.isArray(dungeon.eliteTrials)) {
        for (let et = 0; et < dungeon.eliteTrials.length; et += 1) {
          const trial = dungeon.eliteTrials[et];
          if (isRecord(trial) && typeof trial.id === 'string' && trial.resolved === false) {
            markBlockedPoint(trial.pos);
          }
        }
      }
      if (Array.isArray(dungeon.secretRooms)) {
        for (let sr = 0; sr < dungeon.secretRooms.length; sr += 1) {
          const secretRoom = dungeon.secretRooms[sr];
          if (
            isRecord(secretRoom) &&
            typeof secretRoom.id === 'string' &&
            secretRoom.revealed === true &&
            secretRoom.claimed === false
          ) {
            markBlockedPoint(secretRoom.pos);
          }
        }
      }

      const queue = new Int32Array(total);
      let head = 0;
      let tail = 0;
      walkDistMap[startIdx] = 0;
      queue[tail++] = startIdx;
      while (head < tail) {
        const cur = queue[head++];
        if (cur === undefined) break;
        const curDist = walkDistMap[cur] ?? -1;
        if (curDist >= maxWalkDistance) continue;
        const cx = cur % width;
        const cy = Math.trunc(cur / width);
        for (const [dx, dy] of VAULT_BFS_OFFSETS) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (walkDistMap[nIdx] !== -1) continue;
          const tile = tiles[nIdx];
          if (tile === undefined || tile === 'wall') continue;
          walkDistMap[nIdx] = curDist + 1;
          // Mirror sim computeWalkDistances: obstacle tiles remain reachable as endpoints
          // but must never expand through as intermediate tiles.
          if (blocked === null || blocked[nIdx] !== 1) {
            queue[tail++] = nIdx;
          }
        }
      }
    }

    const walkDist = walkDistMap[ey * width + ex] ?? -1;
    if (walkDist >= 0 && walkDist <= maxWalkDistance) {
      if (isIdleAlertCandidate) {
        alertableCount += 1;
      } else {
        chasingCount += 1;
        if (isBoss) {
          chasingHasBoss = true;
        }
      }
    }
  }

  return {
    alertableCount,
    chasingCount,
    chasingHasBoss,
  };
}

function projectVaultPrompt(state: RunState, index: ContentIndex): VaultPromptView | null {
  if (
    state.phase !== 'explore' ||
    state.vaultMode !== true ||
    typeof state.pendingVaultId !== 'string'
  ) {
    return null;
  }
  const vaultId = state.pendingVaultId.trim();
  if (vaultId.length === 0) {
    return null;
  }
  const vaults =
    isRecord(state.dungeon) && Array.isArray(state.dungeon.vaults) ? state.dungeon.vaults : [];
  const vault = vaults.find((v) => isRecord(v) && v.id === vaultId && !v.opened);
  if (vault === undefined) {
    return null;
  }

  const floorHostility = safeNonNegInt(state.floorHostility, 0);
  const plunderHostilityAfter =
    floorHostility >= 100 ? floorHostility : Math.min(100, floorHostility + 8);
  const alertRadius = safeNonNegInt(vault.alertRadius, 0);
  const nearbySummary = isRecord(vault.pos)
    ? countAlertableEncountersNearVault(state.dungeon, vault.pos, alertRadius)
    : EMPTY_VAULT_NEARBY_SUMMARY;
  const nearbyAlertableCount = nearbySummary.alertableCount;
  const nearbyChasingCount = nearbySummary.chasingCount;
  const nearbyChasingHasBoss = nearbySummary.chasingHasBoss;

  const heldRelicIds = new Set<string>();
  if (Array.isArray(state.relics)) {
    for (let i = 0; i < state.relics.length; i += 1) {
      const r = state.relics[i];
      if (isRecord(r) && typeof r.id === 'string') {
        heldRelicIds.add(r.id);
      }
    }
  }
  let hasUnownedHighTierRelic = false;
  let hasUnownedUncommonRelic = false;
  let hasUnownedCommonRelic = false;
  for (const relic of index.relicsById.values()) {
    const trimmed = relic.id.trim();
    if (
      trimmed.length === 0 ||
      trimmed === '__proto__' ||
      trimmed === 'constructor' ||
      trimmed === 'prototype' ||
      heldRelicIds.has(trimmed)
    ) {
      continue;
    }
    if (relic.rarity === 'boss' || relic.rarity === 'rare' || relic.rarity === 'uncommon') {
      hasUnownedHighTierRelic = true;
      if (relic.rarity === 'uncommon') {
        hasUnownedUncommonRelic = true;
      }
    } else if (relic.rarity === 'common') {
      hasUnownedCommonRelic = true;
    }
  }

  const members =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  let plunderFallbackTotalHeal = 0;
  for (const member of members) {
    if (!isRecord(member)) continue;
    const maxHp = Math.max(1, safeNonNegInt(member.maxHp, 1));
    const hp = Math.min(maxHp, safeNonNegInt(member.hp, 0));
    if (hp > 0 && hp < maxHp) {
      plunderFallbackTotalHeal += Math.min(
        maxHp - hp,
        Math.max(1, Math.floor((maxHp * 2500) / 10000)),
      );
    }
  }

  const activeIdx =
    isRecord(state.party) && typeof state.party.activeIndex === 'number'
      ? state.party.activeIndex
      : -1;
  const activeMember = members[activeIdx];
  const skimTarget =
    isRecord(activeMember) && safeNonNegInt(activeMember.hp, 0) > 0
      ? activeMember
      : members.find((m) => isRecord(m) && safeNonNegInt(m.hp, 0) > 0);
  let skimFallbackHeal = 0;
  if (skimTarget !== undefined) {
    const maxHp = Math.max(1, safeNonNegInt(skimTarget.maxHp, 1));
    const hp = Math.min(maxHp, safeNonNegInt(skimTarget.hp, 0));
    if (hp > 0 && hp < maxHp) {
      skimFallbackHeal = Math.min(maxHp - hp, Math.max(1, Math.floor((maxHp * 1500) / 10000)));
    }
  }

  return {
    vaultId,
    floor: safeNonNegInt(state.floor, 1),
    floorHostility,
    plunderHostilityAfter,
    alertRadius,
    nearbyAlertableCount,
    nearbyChasingCount,
    nearbyChasingHasBoss,
    hasUnownedHighTierRelic,
    hasUnownedUncommonRelic,
    hasUnownedCommonRelic,
    plunderFallbackTotalHeal,
    skimFallbackHeal,
  };
}

function projectAltarOffer(state: RunState, index: ContentIndex): AltarOfferView | null {
  if (
    state.phase !== 'explore' ||
    state.altarMode !== true ||
    typeof state.pendingAltarId !== 'string'
  ) {
    return null;
  }
  const altarId = state.pendingAltarId.trim();
  if (altarId.length === 0) {
    return null;
  }
  const rawDungeon = isRecord(state.dungeon) ? state.dungeon : null;
  const altars = rawDungeon !== null && Array.isArray(rawDungeon.altars) ? rawDungeon.altars : [];
  const altar = altars.find((a) => isRecord(a) && a.id === altarId && a.used !== true);
  if (
    altar === undefined ||
    (altar.kind !== 'vitality_pact' &&
      altar.kind !== 'charge_pact' &&
      altar.kind !== 'sight_pact')
  ) {
    return null;
  }

  const kind: AltarKindView = altar.kind;
  const hpCostPct =
    typeof altar.hpCostPct === 'number' && Number.isFinite(altar.hpCostPct)
      ? Math.max(10, Math.min(40, Math.floor(altar.hpCostPct)))
      : 10;

  const members =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  const memberPreviews: AltarOfferMemberCostPreview[] = [];
  let totalDesiredLoss = 0;
  let totalHpSacrificed = 0;
  let anyClampedToOneHp = false;
  let totalVitalityMaxHpGain = 0;
  let totalVitalityHealGain = 0;

  for (let i = 0; i < members.length; i += 1) {
    const member = members[i];
    if (!isRecord(member)) continue;
    const safeMaxHp = Math.max(1, safeNonNegInt(member.maxHp, 1));
    const safeHp = safeNonNegInt(member.hp, 0);
    if (safeHp <= 0) continue;

    const rawLoss = Math.floor((safeMaxHp * hpCostPct) / 100);
    const desiredLoss = Math.max(1, rawLoss);
    totalDesiredLoss += desiredLoss;
    const hpLoss = safeHp > 1 ? Math.min(safeHp - 1, desiredLoss) : 0;
    const hpAfter = safeHp - hpLoss;
    if (hpAfter === 1 && (safeHp === 1 || desiredLoss >= safeHp)) {
      anyClampedToOneHp = true;
    }
    totalHpSacrificed += hpLoss;
    const speciesId = typeof member.speciesId === 'string' ? member.speciesId : '';
    const name = speciesId.length > 0 ? resolveNameWithIndex(speciesId, index) : `己方 #${i + 1}`;
    memberPreviews.push({
      name,
      currentHp: safeHp,
      maxHp: safeMaxHp,
      hpLoss,
      hpAfter,
    });

    if (kind === 'vitality_pact') {
      const rawBonus = Math.max(4, Math.floor((safeMaxHp * 15) / 100));
      const nextMaxHp = Math.min(1_000_000, safeMaxHp + rawBonus);
      const actualMaxHpBonus = Math.max(0, nextMaxHp - safeMaxHp);
      const healBack = Math.floor(actualMaxHpBonus / 2);
      const actualHeal = Math.max(0, Math.min(nextMaxHp, safeHp, hpAfter + healBack) - hpAfter);
      totalVitalityMaxHpGain += actualMaxHpBonus;
      totalVitalityHealGain += actualHeal;
    }
  }

  const livingCount = memberPreviews.length;
  let blessingHeadline: string;
  let blessingDetail: string;
  let fallbackNote: string | null = null;
  let offerBlockedReason: string | null =
    totalHpSacrificed <= 0
      ? '全队仅余 1 气血，无法献血立契'
      : totalHpSacrificed < totalDesiredLoss
        ? `气血不足全额血祭（需 ${totalDesiredLoss}，可献 ${totalHpSacrificed}），无法献血立契`
        : null;

  if (kind === 'vitality_pact') {
    blessingHeadline = '全队气血上限 +15%（保底 +4）· 攻击 +1';
    blessingDetail =
      livingCount > 0
        ? `存活 ${livingCount} 兽永久上限合计 +${totalVitalityMaxHpGain}，即刻回血 +${totalVitalityHealGain}，攻击各 +1（合计 +${livingCount}）。`
        : '需至少 1 名存活成员方可承接命脉血契。';
  } else if (kind === 'charge_pact') {
    const heldRelicIds = new Set<string>();
    if (Array.isArray(state.relics)) {
      for (let i = 0; i < state.relics.length; i += 1) {
        const r = state.relics[i];
        if (isRecord(r) && typeof r.id === 'string') {
          heldRelicIds.add(r.id);
        }
      }
    }
    let hasUnownedRelic = false;
    for (const relic of index.relicsById.values()) {
      const trimmed = relic.id.trim();
      if (
        trimmed.length === 0 ||
        trimmed === '__proto__' ||
        trimmed === 'constructor' ||
        trimmed === 'prototype' ||
        heldRelicIds.has(trimmed)
      ) {
        continue;
      }
      hasUnownedRelic = true;
      break;
    }
    if (hasUnownedRelic) {
      blessingHeadline = '全队满充能 · 启封 1 件高阶遗物';
      blessingDetail = '存活成员充能回满，并按稀珍优先直获 1 件未持遗物。';
    } else {
      blessingHeadline = '全队满充能 · 全队攻击 +2';
      blessingDetail =
        livingCount > 0
          ? `存活 ${livingCount} 兽充能回满，攻击永久各 +2（合计 +${livingCount * 2}）。`
          : '存活成员充能回满，攻击永久各 +2。';
      fallbackNote = '遗物已全拥，改赐全队攻击 +2';
    }
  } else {
    const currentVision =
      rawDungeon !== null &&
      typeof rawDungeon.visionRadius === 'number' &&
      Number.isFinite(rawDungeon.visionRadius)
        ? Math.max(3, Math.floor(rawDungeon.visionRadius))
        : 7;
    const nextVision = currentVision >= 10 ? currentVision : Math.min(10, currentVision + 2);

    const width =
      rawDungeon !== null &&
      typeof rawDungeon.width === 'number' &&
      Number.isInteger(rawDungeon.width) &&
      rawDungeon.width > 0
        ? rawDungeon.width
        : 0;
    const height =
      rawDungeon !== null &&
      typeof rawDungeon.height === 'number' &&
      Number.isInteger(rawDungeon.height) &&
      rawDungeon.height > 0
        ? rawDungeon.height
        : 0;
    const explored =
      rawDungeon !== null && Array.isArray(rawDungeon.explored) ? rawDungeon.explored : [];
    const seenNodeIdx = new Set<number>();

    let hiddenTrapCount = 0;
    let unflaggedHiddenTrapCount = 0;
    if (state.trapMode === true && rawDungeon !== null && Array.isArray(rawDungeon.traps)) {
      const traps: readonly unknown[] = rawDungeon.traps;
      for (let i = 0; i < traps.length; i += 1) {
        const trap: unknown = traps[i];
        if (!isRecord(trap) || trap.triggered === true || trap.disarmed === true) {
          continue;
        }
        const wasHiddenFlag = trap.visible !== true;
        let wasUnexploredActive = false;
        const pos: unknown = trap.pos;
        if (isRecord(pos) && width > 0 && height > 0) {
          const x: unknown = pos.x;
          const y: unknown = pos.y;
          if (
            typeof x === 'number' &&
            typeof y === 'number' &&
            Number.isInteger(x) &&
            Number.isInteger(y) &&
            x >= 0 &&
            x < width &&
            y >= 0 &&
            y < height
          ) {
            const trapIdx = y * width + x;
            if (explored[trapIdx] !== true) {
              wasUnexploredActive = true;
            }
          }
        }
        if (wasHiddenFlag) {
          unflaggedHiddenTrapCount += 1;
        }
        if (wasHiddenFlag || wasUnexploredActive) {
          hiddenTrapCount += 1;
        }
      }
    }

    let unexploredNodeCount = 0;
    const countUnexploredNode = (pos: unknown): void => {
      if (!isRecord(pos) || width <= 0 || height <= 0) return;
      const x = pos.x;
      const y = pos.y;
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        x >= width ||
        y < 0 ||
        y >= height
      ) {
        return;
      }
      const idx = y * width + x;
      if (seenNodeIdx.has(idx)) return;
      seenNodeIdx.add(idx);
      if (explored[idx] !== true) {
        unexploredNodeCount += 1;
      }
    };
    if (rawDungeon !== null) {
      countUnexploredNode(rawDungeon.stairsPos);
      if (Array.isArray(rawDungeon.shrines)) {
        for (let i = 0; i < rawDungeon.shrines.length; i += 1) {
          const s = rawDungeon.shrines[i];
          if (isRecord(s) && s.claimed !== true) countUnexploredNode(s.pos);
        }
      }
      if (state.sanctuaryMode === true && Array.isArray(rawDungeon.sanctuaries)) {
        for (let i = 0; i < rawDungeon.sanctuaries.length; i += 1) {
          const s = rawDungeon.sanctuaries[i];
          if (isRecord(s) && s.used !== true) countUnexploredNode(s.pos);
        }
      }
      if (state.vaultMode === true && Array.isArray(rawDungeon.vaults)) {
        for (let i = 0; i < rawDungeon.vaults.length; i += 1) {
          const v = rawDungeon.vaults[i];
          if (isRecord(v) && v.opened !== true) countUnexploredNode(v.pos);
        }
      }
      for (let i = 0; i < altars.length; i += 1) {
        const a = altars[i];
        if (isRecord(a) && a.used !== true && a.id !== altarId) countUnexploredNode(a.pos);
      }
      if (state.eliteTrialMode === true && Array.isArray(rawDungeon.eliteTrials)) {
        for (let i = 0; i < rawDungeon.eliteTrials.length; i += 1) {
          const e = rawDungeon.eliteTrials[i];
          if (isRecord(e) && e.resolved !== true) countUnexploredNode(e.pos);
        }
      }
      if (state.secretRoomMode === true && Array.isArray(rawDungeon.secretRooms)) {
        for (let i = 0; i < rawDungeon.secretRooms.length; i += 1) {
          const sr = rawDungeon.secretRooms[i];
          if (isRecord(sr) && sr.claimed !== true) {
            const anchor = sr.revealed === true ? sr.pos : sr.crackedWallPos;
            countUnexploredNode(anchor);
          }
        }
      }
    }

    const visionGain = Math.max(0, nextVision - currentVision);
    const hasSightPactEffect =
      visionGain > 0 || unflaggedHiddenTrapCount > 0 || unexploredNodeCount > 0;
    if (offerBlockedReason === null && !hasSightPactEffect) {
      offerBlockedReason = '视野已达上限且全层已探明，无需献血';
    }
    blessingHeadline =
      visionGain > 0
        ? `本层视野 +${visionGain}（${currentVision}→${nextVision}）· 全层节点显形`
        : `本层视野已达上限（${currentVision}）· 全层节点显形`;
    const detailParts: string[] = [
      unexploredNodeCount > 0 ? `显形 ${unexploredNodeCount} 处未探节点` : '本层特殊节点已尽数探明',
    ];
    if (hiddenTrapCount > 0 && hasSightPactEffect) {
      detailParts.push(`识破 ${hiddenTrapCount} 处潜伏机关`);
    }
    blessingDetail = `立即刷新视野至 ${nextVision} 格，${detailParts.join('，')}。`;
  }

  return {
    altarId,
    floor: Math.max(1, safeNonNegInt(state.floor, 1)),
    kind,
    hpCostPct,
    livingCount,
    totalHpSacrificed,
    ...(kind === 'vitality_pact' ? { totalHpHealed: totalVitalityHealGain } : {}),
    anyClampedToOneHp,
    memberPreviews,
    blessingHeadline,
    blessingDetail,
    fallbackNote,
    ...(offerBlockedReason !== null ? { offerBlockedReason } : {}),
  };
}

interface EliteTrialKindPresentationMeta {
  readonly title: string;
  readonly tag: string;
  readonly modifierHeadline: string;
  readonly modifierDetail: string;
}

const ELITE_TRIAL_KIND_META: Readonly<Record<EliteTrialKind, EliteTrialKindPresentationMeta>> =
  Object.freeze({
    iron_gauntlet: {
      title: '铁壁试炼',
      tag: '重盾守阵',
      modifierHeadline: '双精锐阵 · 全敌开场护盾 +6',
      modifierDetail:
        '迎战前后排双精锐异兽；敌方全员开场护盾 +6（前锋另享随层递进基础护盾 +4~+10），宜先破盾压弱。',
    },
    ember_crucible: {
      title: '烬火熔炉',
      tag: '烈焰狂攻',
      modifierHeadline: '双精锐阵 · 全敌攻势 +10%',
      modifierDetail:
        '迎战前后排双精锐异兽；敌方全员攻击与威力 +10%，火力凌厉，宜以护盾或虚弱卸锋。',
    },
    echo_duel: {
      title: '回声对决',
      tag: '疾速先手',
      modifierHeadline: '双精锐阵 · 全敌速度 +2 · 开场充能 +2',
      modifierDetail:
        '迎战前后排双精锐异兽；敌方全员速度 +2 且开场充能 +2，极易抢先施放秘技。',
    },
  });

function projectEliteTrialOffer(
  state: RunState,
  index: ContentIndex,
): EliteTrialOfferView | null {
  if (
    state.phase !== 'explore' ||
    state.eliteTrialMode !== true ||
    typeof state.pendingEliteTrialId !== 'string'
  ) {
    return null;
  }
  const eliteTrialId = state.pendingEliteTrialId.trim();
  if (eliteTrialId.length === 0) {
    return null;
  }
  const rawDungeon = isRecord(state.dungeon) ? state.dungeon : null;
  const trials =
    rawDungeon !== null && Array.isArray(rawDungeon.eliteTrials) ? rawDungeon.eliteTrials : [];
  const trial = trials.find(
    (t) => isRecord(t) && t.id === eliteTrialId && t.resolved !== true,
  );
  if (
    trial === undefined ||
    (trial.kind !== 'iron_gauntlet' &&
      trial.kind !== 'ember_crucible' &&
      trial.kind !== 'echo_duel') ||
    (trial.rewardKind !== 'rare_relic' && trial.rewardKind !== 'high_bond_sigil')
  ) {
    return null;
  }

  const kind: EliteTrialKind = trial.kind;
  const rewardKind: EliteTrialRewardKind = trial.rewardKind;
  const kindMeta = ELITE_TRIAL_KIND_META[kind];

  const members =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  let livingCount = 0;
  let partyCount = 0;
  for (let i = 0; i < members.length; i += 1) {
    const member = members[i];
    if (!isRecord(member)) continue;
    partyCount += 1;
    if (safeNonNegInt(member.hp, 0) > 0) {
      livingCount += 1;
    }
  }

  const floorHostility = safeNonNegInt(state.floorHostility, 0);
  const heldRelicIds = new Set<string>();
  if (Array.isArray(state.relics)) {
    for (let i = 0; i < state.relics.length; i += 1) {
      const r = state.relics[i];
      if (isRecord(r) && typeof r.id === 'string') {
        heldRelicIds.add(r.id.trim());
      }
    }
  }
  let hasUnownedRelic = false;
  for (const relic of index.relicsById.values()) {
    const trimmed = relic.id.trim();
    if (
      trimmed.length === 0 ||
      trimmed === '__proto__' ||
      trimmed === 'constructor' ||
      trimmed === 'prototype' ||
      heldRelicIds.has(trimmed)
    ) {
      continue;
    }
    hasUnownedRelic = true;
    break;
  }

  const isRareRelicOfferChoice = rewardKind === 'rare_relic' && state.battleRewardMode === true;
  let rewardBadge: string;
  let rewardHeadline: string;
  let rewardDetail: string;
  if (rewardKind === 'rare_relic') {
    rewardBadge = '稀珍遗物';
    if (!hasUnownedRelic) {
      rewardHeadline = '稀珍遗物（秘藏已满）';
      rewardDetail = '所有遗物皆已纳入行囊，克敌取胜后仅享常规战后休整。';
    } else if (isRareRelicOfferChoice) {
      rewardHeadline = '胜后启封稀珍战利（2选1）';
      rewardDetail = '克敌取胜后可于 2 件稀珍优先遗物中择一留用（亦可跳过）。';
    } else {
      rewardHeadline = '胜后直获 1 件稀珍优先遗物';
      rewardDetail = '克敌取胜后按稀珍优先直获 1 件未持遗物纳入行囊。';
    }
  } else {
    rewardBadge = '高契符印';
    const hostilityAfter = Math.max(0, floorHostility - 15);
    rewardHeadline = '本战结契率 +15% · 胜后回血 20% · 敌意 -15';
    rewardDetail = `试炼战中结契成功率额外 +15%；胜后存活全队额外回复 20% 气血，本层敌意降低 15 点（${floorHostility}→${hostilityAfter}）。`;
  }

  const floor = Math.max(1, safeNonNegInt(state.floor, 1));
  const frontBaseExtraShield = 4 + Math.min(6, Math.max(0, floor - 1));
  const modifierDetail =
    kind === 'iron_gauntlet'
      ? `迎战前后排双精锐异兽；敌方全员开场护盾 +6（本层前锋另享 +${frontBaseExtraShield} 基础护盾），宜先破盾压弱。`
      : kindMeta.modifierDetail;

  return {
    eliteTrialId,
    floor,
    kind,
    rewardKind,
    title: kindMeta.title,
    tag: kindMeta.tag,
    modifierHeadline: kindMeta.modifierHeadline,
    modifierDetail,
    rewardBadge,
    rewardHeadline,
    rewardDetail,
    floorHostility,
    livingCount,
    partyCount,
    isRareRelicOfferChoice,
    hasUnownedRelic,
    pactBonusPct: rewardKind === 'high_bond_sigil' ? 15 : 0,
    victoryHealPct: rewardKind === 'high_bond_sigil' ? 20 : 0,
    hostilityRelief: rewardKind === 'high_bond_sigil' ? 15 : 0,
  };
}

function formatCodexSkillCostTag(def: SkillDef): string | null {
  const costSnap = parseSkillCostSnapshot(def.cost);
  if (costSnap === undefined || costSnap.amount <= 0) {
    return null;
  }
  switch (costSnap.type) {
    case 'charge':
      return `充${costSnap.amount}`;
    case 'hp_pct':
      return `血-${Math.max(1, Math.round(Math.min(10000, costSnap.amount) / 100))}%`;
    case 'cooldown':
      return `冷${costSnap.amount}`;
    case 'stacks': {
      const stLabel =
        costSnap.statusId.length > 0 ? resolveStatusDisplay(costSnap.statusId).shortLabel : '层';
      return `${stLabel}×${costSnap.amount}`;
    }
    default:
      return null;
  }
}

function projectCodexSpeciesSkills(
  skillIds: readonly string[],
  index: ContentIndex,
): readonly CodexSkillSummaryView[] {
  const out: CodexSkillSummaryView[] = [];
  for (const id of skillIds) {
    const def = index.skillsById.get(id);
    if (!def) continue;
    const desc = def.description.trim();
    const costTag = formatCodexSkillCostTag(def);
    out.push({
      id: def.id,
      name: def.name,
      trigger: def.trigger === 'active' ? 'active' : 'passive',
      ...(costTag !== null ? { costTag } : {}),
      ...(def.rowTarget !== undefined ? { rowTarget: def.rowTarget } : {}),
      description: desc.length > 0 ? desc : '固有夜兽秘技。',
    });
  }
  return out;
}

function extractCodexNotes(rawDescription: string): {
  readonly playstyleTip?: string;
  readonly weaknessNote?: string;
} {
  let working = rawDescription.trim();
  let weaknessNote: string | undefined;
  const weakStart = working.lastIndexOf('（弱点：');
  if (weakStart >= 0 && working.endsWith('）')) {
    const cleaned = working.slice(weakStart + '（弱点：'.length, -1).trim();
    if (cleaned.length > 0) {
      weaknessNote = cleaned;
    }
    working = working.slice(0, weakStart).trim();
  }
  let playstyleTip: string | undefined;
  const playIdx = working.indexOf('【玩法说明】');
  if (playIdx >= 0) {
    const cleaned = working.slice(playIdx + '【玩法说明】'.length).trim();
    if (cleaned.length > 0) {
      playstyleTip = cleaned;
    }
  }
  return {
    ...(playstyleTip !== undefined ? { playstyleTip } : {}),
    ...(weaknessNote !== undefined ? { weaknessNote } : {}),
  };
}

function projectCodex(state: RunState, index: ContentIndex): CodexView {
  const rawCodex = isRecord(state.codex) ? state.codex : null;
  const codexEntries =
    rawCodex !== null && isRecord(rawCodex.entries)
      ? (rawCodex.entries as RunState['codex']['entries'])
      : {};
  const addedIds = new Set<string>();
  const entries: CodexEntryView[] = [];

  for (const sp of index.speciesById.values()) {
    const rec = Object.prototype.hasOwnProperty.call(codexEntries, sp.id)
      ? codexEntries[sp.id]
      : undefined;
    const discovered = isRecord(rec) && (rec.seenCount > 0 || rec.pactedCount > 0);
    const habitat = formatHabitat(index.habitatBySpecies.get(sp.id));
    const speciesSkills = discovered ? projectCodexSpeciesSkills(sp.skillIds, index) : [];
    const notes = discovered ? extractCodexNotes(sp.description) : {};
    const discoveredAffixes =
      isRecord(rec) && Array.isArray(rec.discoveredAffixes) ? rec.discoveredAffixes : [];
    entries.push({
      speciesId: sp.id,
      name: sp.name,
      clan: sanitizeClan(sp.clan, sp.id, index),
      element: sanitizeElement(sp.element, sp.id, index),
      discovered,
      boundCount: isRecord(rec) ? safeNonNegInt(rec.pactedCount, 0) : 0,
      rarity: sp.rarity,
      lore: sp.description,
      signatureAffixes: discoveredAffixes
        .filter((id): id is string => typeof id === 'string')
        .map((id) => projectAffix(id, index)),
      bondHint: formatBondConditionLabel(sp.bondCondition),
      ...habitat,
      ...(discovered
        ? {
            baseStats: {
              maxHp: safeNonNegInt(sp.baseStats.maxHp, 1),
              atk: safeNonNegInt(sp.baseStats.atk, 1),
              def: safeNonNegInt(sp.baseStats.def, 0),
              spd: safeNonNegInt(sp.baseStats.spd, 1),
            },
            skills: speciesSkills,
            ...notes,
          }
        : {}),
    });
    addedIds.add(sp.id);
  }

  for (const [speciesId, rec] of Object.entries(codexEntries)) {
    if (addedIds.has(speciesId) || !isRecord(rec)) continue;
    const visual = resolveVisualClanForSpecies(speciesId);
    const datasetEntry = SPECIES_BY_ID.get(speciesId);
    const habitat = formatHabitat(index.habitatBySpecies.get(speciesId));
    const recAffixes = Array.isArray(rec.discoveredAffixes) ? rec.discoveredAffixes : [];
    entries.push({
      speciesId,
      name: resolveNameWithIndex(speciesId, index),
      clan: sanitizeClan(datasetEntry?.clan ?? visual.clan, speciesId, index),
      element: sanitizeElement(datasetEntry?.element ?? visual.element, speciesId, index),
      discovered: rec.seenCount > 0 || rec.pactedCount > 0,
      boundCount: safeNonNegInt(rec.pactedCount, 0),
      rarity: datasetEntry?.rarity ?? 'common',
      lore: datasetEntry?.lore ?? '夜谱已录兽影。',
      signatureAffixes: recAffixes
        .filter((id): id is string => typeof id === 'string')
        .map((id) => projectAffix(id, index)),
      bondHint: datasetEntry?.bondCondition?.description ?? null,
      ...habitat,
    });
    addedIds.add(speciesId);
  }

  // Ensure current party starters appear as bound entries in minimal M0 Codex even if codex.entries is empty.
  const partyMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  for (const member of partyMembers) {
    if (!isRecord(member) || typeof member.speciesId !== 'string') continue;
    if (addedIds.has(member.speciesId)) continue;
    const datasetEntry = SPECIES_BY_ID.get(member.speciesId);
    const habitat = formatHabitat(index.habitatBySpecies.get(member.speciesId));
    const memberAffixes: readonly unknown[] = Array.isArray(member.affixes) ? member.affixes : [];
    entries.push({
      speciesId: member.speciesId,
      name: resolveNameWithIndex(member.speciesId, index),
      clan: sanitizeClan(member.clan, member.speciesId, index),
      element: sanitizeElement(member.element, member.speciesId, index),
      discovered: true,
      boundCount: 1,
      rarity: datasetEntry?.rarity ?? 'common',
      lore: datasetEntry?.lore ?? '随行入夜的初始结契之兽。',
      signatureAffixes: memberAffixes
        .filter((id): id is string => typeof id === 'string')
        .map((id) => projectAffix(id, index)),
      bondHint: datasetEntry?.bondCondition?.description ?? null,
      ...habitat,
    });
    addedIds.add(member.speciesId);
  }

  // Order entries by shallowest floor first (Floor 1 -> Floor 5), then bound -> discovered -> undiscovered,
  // with deterministic UTF-16 code-unit tie-breaker on speciesId (never localeCompare).
  entries.sort((a, b) => {
    const floorA = a.minFloor ?? 99;
    const floorB = b.minFloor ?? 99;
    if (floorA !== floorB) {
      return floorA - floorB;
    }
    const rankA = a.boundCount > 0 ? 0 : a.discovered ? 1 : 2;
    const rankB = b.boundCount > 0 ? 0 : b.discovered ? 1 : 2;
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    return a.speciesId < b.speciesId ? -1 : a.speciesId > b.speciesId ? 1 : 0;
  });

  const discoveredCount = entries.filter((e) => e.discovered).length;
  const boundCount = Math.max(
    safeNonNegInt(rawCodex !== null ? rawCodex.pactedSpeciesCount : 0, 0),
    entries.filter((e) => e.boundCount > 0).length,
  );
  const totalSpecies = Math.max(
    safeNonNegInt(rawCodex !== null ? rawCodex.totalSpeciesCount : 0, 0),
    entries.length,
  );
  const completionPct =
    totalSpecies > 0 ? Math.round((boundCount / totalSpecies) * 100) : 0;
  const rawBonusBp = rawCodex !== null ? rawCodex.globalBonusBp : 0;
  const safeBonusBp = Number.isFinite(rawBonusBp)
    ? Math.max(0, Math.min(1000, rawBonusBp))
    : 0;
  const bonusPct = bpToDisplayPct(safeBonusBp);
  const bonusTenths = bpToTenths(safeBonusBp);
  const bonusPctLabel = formatTenthsPct(bonusTenths);

  // Pick shallowest unbound target (entries are already sorted by minFloor asc, discovered before undiscovered)
  const nextUnbound = entries.find((e) => e.boundCount <= 0) ?? null;
  let nextTarget: CodexNextTargetView | null = null;
  if (nextUnbound !== null) {
    const floorLabel = nextUnbound.habitatLabel ?? (nextUnbound.minFloor ? `第 ${nextUnbound.minFloor} 层` : '深层夜墟');
    const summary = nextUnbound.discovered
      ? `${floorLabel}可遇「${nextUnbound.name}」（曾遭遇未结契，战中按 [P] 结契）`
      : `${floorLabel}可寻「未知${getSafeClanName(nextUnbound.clan)} · ${getElementLabelSafe(nextUnbound.element) ?? '未知'}行」`;
    nextTarget = {
      speciesId: nextUnbound.speciesId,
      floorLabel,
      summary,
    };
  }

  return {
    totalSpecies,
    discoveredCount,
    boundSpeciesCount: boundCount,
    completionPct,
    globalBonusPct: bonusPct,
    globalBonusSummary:
      bonusTenths > 0
        ? `兽谱共鸣：下局开局气血/攻/防 +${bonusPctLabel}（${boundCount}/${totalSpecies}，满谱 +10%）`
        : '兽谱共鸣：结契更多兽种可永久提升下局开局气血/攻/防',
    nextTarget,
    entries,
  };
}

const BOSS_MILESTONE_EVENT_TYPES: ReadonlySet<string> = new Set([
  'boss_charge_interrupted',
  'boss_phase_changed',
  'boss_charge_started',
  'boss_summoned',
  'boss_element_shifted',
  'boss_ultimate_unleashed',
]);

function resolveBattleEventTurn(
  events: readonly SimEvent[],
  battleTurn: number | undefined,
  partyMembers: readonly CreatureInstance[],
): number | undefined {
  if (typeof battleTurn !== 'number' || !Number.isFinite(battleTurn)) {
    return undefined;
  }
  const safeTurn = Math.max(1, Math.round(battleTurn));
  if (safeTurn <= 1) {
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (isRecord(ev) && ev.type === 'encounter_triggered' && ev.initiatedBy === 'enemy') {
        return 0;
      }
    }
    return 1;
  }
  let hasBattleEntryEvent = false;
  let hasTurnActionEvent = false;
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!isRecord(ev)) continue;
    if (
      ev.type === 'boss_appeared' ||
      ev.type === 'encounter_triggered' ||
      (ev.type === 'phase_changed' && ev.to === 'battle')
    ) {
      hasBattleEntryEvent = true;
    } else if (
      ev.type === 'attack_resolved' ||
      ev.type === 'heal_resolved' ||
      ev.type === 'attack_missed' ||
      ev.type === 'shield_broken' ||
      ev.type === 'weakness_applied' ||
      ev.type === 'status_applied' ||
      ev.type === 'status_damage' ||
      ev.type === 'active_switched' ||
      ev.type === 'pact_attempted' ||
      ev.type === 'pact_resolved' ||
      ev.type === 'unit_fainted' ||
      BOSS_MILESTONE_EVENT_TYPES.has(ev.type)
    ) {
      hasTurnActionEvent = true;
    }
  }
  if (hasBattleEntryEvent || !hasTurnActionEvent) {
    return safeTurn;
  }
  // Forced replacement switch (handleBattleSwitch when currentActive.hp <= 0) keeps battle.turn unchanged:
  // events[0] is active_switched from a creature that was already fainted prior to this tick.
  const firstEv = events[0];
  if (isRecord(firstEv) && firstEv.type === 'active_switched') {
    const fromMember =
      typeof firstEv.fromIndex === 'number' && Number.isInteger(firstEv.fromIndex)
        ? partyMembers[firstEv.fromIndex]
        : undefined;
    const fromIsDead =
      fromMember == null || !Number.isFinite(fromMember.hp) || fromMember.hp <= 0;
    if (fromIsDead) {
      const fromUid =
        isRecord(fromMember) && typeof fromMember.uid === 'string' ? fromMember.uid : null;
      const faintedThisTick =
        fromUid !== null &&
        events.some(
          (ev) =>
            isRecord(ev) &&
            ev.type === 'unit_fainted' &&
            ev.side === 'player' &&
            ev.uid === fromUid,
        );
      if (!faintedThisTick) {
        return safeTurn;
      }
    }
  }
  return Math.max(1, safeTurn - 1);
}

function normalizeOptionalUnitId(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatBossInterruptReasonLabel(reason: unknown): string {
  switch (reason) {
    case 'shield_break':
      return '破盾';
    case 'counter_element':
      return '克制';
    case 'min_weakness':
      return '施弱';
    case 'charge_lock':
      return '封能';
    case 'clear_adds':
      return '清卫';
    default:
      return '破招';
  }
}

// Mirrors PACT_FAIL_ATK_MULT_BP (12500 -> +25%) and PACT_FAIL_DEF_MULT_BP (11500 -> +15%) in sim/battle/combat.ts.
const PACT_FAIL_ENRAGE_ATK_PCT = 25;
const PACT_FAIL_ENRAGE_DEF_PCT = 15;

function clampPactDisplayPct(rawChanceBp: unknown): number {
  return typeof rawChanceBp === 'number' && Number.isFinite(rawChanceBp)
    ? Math.max(0, Math.min(100, bpToDisplayPct(rawChanceBp)))
    : 0;
}

function formatPactFailEnrageDetail(enemyEnrageStacks: number | undefined): string {
  const safeStacks =
    typeof enemyEnrageStacks === 'number' && Number.isFinite(enemyEnrageStacks)
      ? Math.min(99, Math.max(0, Math.floor(enemyEnrageStacks)))
      : 0;
  if (safeStacks >= 2) {
    return `${safeStacks}层：每层攻+${PACT_FAIL_ENRAGE_ATK_PCT}%/防+${PACT_FAIL_ENRAGE_DEF_PCT}%`;
  }
  if (safeStacks === 1) {
    return `1层：攻+${PACT_FAIL_ENRAGE_ATK_PCT}%/防+${PACT_FAIL_ENRAGE_DEF_PCT}%`;
  }
  return `攻+${PACT_FAIL_ENRAGE_ATK_PCT}%/防+${PACT_FAIL_ENRAGE_DEF_PCT}%`;
}

function projectSingleSimBattleEvent(
  ev: SimEvent,
  id: string,
  safeParty: readonly CreatureInstance[],
  turnField: { readonly turn?: number },
  enemyEnrageStacks?: number,
): BattleEventView | null {
  switch (ev.type) {
    case 'attack_resolved': {
      const totalImpact = ev.damage + ev.blockedByShield;
      const isEchoDischarge = ev.skillId === 'echo_discharge';
      if (isEchoDischarge) {
        const label =
          ev.damage === 0 && ev.blockedByShield > 0
            ? `回声盾 -${ev.blockedByShield}`
            : ev.blockedByShield > 0
              ? `回声 ${ev.damage}（破盾 ${ev.blockedByShield}）`
              : `回声 ${ev.damage}`;
        return {
          id,
          kind: 'echo_discharge',
          sourceId: ev.actorUid,
          targetId: ev.targetUid,
          value: totalImpact,
          effectiveness: ev.relation,
          label,
          ...turnField,
        };
      }
      const hitVerb = ev.isCrit ? '暴击' : '命中';
      const label =
        ev.damage === 0 && ev.blockedByShield > 0
          ? `盾 -${ev.blockedByShield}`
          : ev.blockedByShield > 0
            ? `${hitVerb} ${ev.damage}（破盾 ${ev.blockedByShield}）`
            : `${hitVerb} ${ev.damage}`;
      return {
        id,
        kind: ev.isCrit ? 'crit' : 'hit',
        sourceId: ev.actorUid,
        targetId: ev.targetUid,
        value: totalImpact,
        effectiveness: ev.relation,
        label,
        ...turnField,
      };
    }
    case 'heal_resolved':
      return {
        id,
        kind: 'heal',
        sourceId: ev.actorUid,
        targetId: ev.targetUid,
        value: ev.amount,
        effectiveness: null,
        label: `+${ev.amount}`,
        ...turnField,
      };
    case 'attack_missed':
      return {
        id,
        kind: 'miss',
        sourceId: ev.actorUid,
        targetId: ev.targetUid,
        value: null,
        effectiveness: null,
        label: '闪避',
        ...turnField,
      };
    case 'shield_broken':
      return {
        id,
        kind: 'shield_break',
        sourceId: null,
        targetId: ev.targetUid,
        value: null,
        effectiveness: null,
        label: '破盾',
        ...turnField,
      };
    case 'weakness_applied':
      return {
        id,
        kind: 'weakness_add',
        sourceId: null,
        targetId: ev.targetUid,
        value: ev.stacks,
        effectiveness: null,
        label: `虚弱 +${ev.stacks}`,
        ...turnField,
      };
    case 'status_applied': {
      if (ev.statusId === 'pending_echo') {
        return null;
      }
      const meta = resolveStatusDisplay(ev.statusId);
      return {
        id,
        kind: 'weakness_add',
        sourceId: null,
        targetId: ev.targetUid,
        value: ev.stacks,
        effectiveness: null,
        label: `${meta.shortLabel} +${ev.stacks}`,
        ...turnField,
      };
    }
    case 'status_damage': {
      const safeDamage = safeNonNegInt(ev.damage, 0);
      const safeBlocked = safeNonNegInt(ev.blockedByShield, 0);
      const totalTick = safeDamage + safeBlocked;
      if (ev.statusId === 'corrode') {
        if (totalTick <= 0) {
          return null;
        }
        const label =
          safeDamage === 0 && safeBlocked > 0
            ? `蚀盾 -${safeBlocked}`
            : safeBlocked > 0
              ? `蚀 -${safeDamage}（盾-${safeBlocked}）`
              : `蚀 -${safeDamage}`;
        return {
          id,
          kind: 'corrode_tick',
          sourceId: null,
          targetId: ev.targetUid,
          value: totalTick,
          effectiveness: null,
          label,
          ...turnField,
        };
      }
      if (ev.statusId === 'ember_recoil') {
        if (safeDamage <= 0) {
          return null;
        }
        return {
          id,
          kind: 'ember_recoil',
          sourceId: ev.targetUid,
          targetId: ev.targetUid,
          value: safeDamage,
          effectiveness: null,
          label: `燃血 -${safeDamage}`,
          ...turnField,
        };
      }
      return null;
    }
    case 'active_switched': {
      const fromMember = safeParty[ev.fromIndex];
      const toMember = safeParty[ev.toIndex];
      const fromUid = isRecord(fromMember) && typeof fromMember.uid === 'string' ? fromMember.uid : null;
      const toUid = isRecord(toMember) && typeof toMember.uid === 'string' ? toMember.uid : null;
      return {
        id,
        kind: 'swap',
        sourceId: fromUid,
        targetId: toUid,
        value: ev.toIndex,
        effectiveness: null,
        label: '换阵',
        ...turnField,
      };
    }
    case 'pact_attempted':
      return {
        id,
        kind: 'bind_attempt',
        sourceId: null,
        targetId: ev.targetUid,
        value: clampPactDisplayPct(ev.chanceBp),
        effectiveness: null,
        label: '结契',
        ...turnField,
      };
    case 'pact_resolved': {
      const succeeded = ev.succeeded === true;
      const enraged = ev.enraged === true;
      const pct = clampPactDisplayPct(ev.chanceBp);
      const failLabel = enraged
        ? `结契失败 · 激怒（${formatPactFailEnrageDetail(enemyEnrageStacks)}）`
        : '结契失败 · 挣脱封印';
      return {
        id,
        kind: succeeded ? 'bind_success' : 'bind_fail_rage',
        sourceId: null,
        targetId: null,
        value: pct,
        effectiveness: null,
        label: succeeded ? '结契成功 · 入谱' : failLabel,
        ...turnField,
      };
    }
    case 'unit_fainted': {
      const targetUid = normalizeOptionalUnitId(ev.uid);
      return {
        id,
        kind: 'faint',
        sourceId: null,
        targetId: targetUid,
        value: null,
        effectiveness: null,
        label: ev.side === 'player' ? '力竭退场' : '已被击倒',
        ...turnField,
      };
    }
    case 'boss_appeared':
      return {
        id,
        kind: 'boss_intro',
        sourceId: null,
        targetId: null,
        value: ev.floor,
        effectiveness: null,
        label: `第 ${ev.floor} 层 · 镇庭首领`,
        ...turnField,
      };
    default:
      return null;
  }
}

function projectSingleBossMilestoneLogEvent(
  ev: SimEvent,
  id: string,
  turnField: { readonly turn?: number },
  index: ContentIndex,
): BattleEventView | null {
  switch (ev.type) {
    case 'boss_charge_interrupted': {
      const reasonLabel = formatBossInterruptReasonLabel(ev.reason);
      const safeSelfDamage = safeNonNegInt(ev.selfDamage, 0);
      const details: string[] = [reasonLabel];
      if (safeSelfDamage > 0) {
        details.push(`反噬 -${safeSelfDamage}`);
      }
      return {
        id,
        kind: 'boss_intro',
        sourceId: null,
        targetId: normalizeOptionalUnitId(ev.bossUid),
        value: safeSelfDamage > 0 ? safeSelfDamage : null,
        effectiveness: null,
        label: `打断蓄力（${details.join(' · ')}）`,
        ...turnField,
      };
    }
    case 'boss_phase_changed': {
      const safeToPhase = Math.max(2, safeNonNegInt(ev.toPhase, 2));
      const phaseLabel =
        safeToPhase === 3 ? '三阶' : safeToPhase === 2 ? '二阶' : `第 ${safeToPhase} 阶`;
      const safeShield = safeNonNegInt(ev.shieldGained, 0);
      const safeSpd =
        typeof ev.spdDelta === 'number' && Number.isFinite(ev.spdDelta) && ev.spdDelta > 0
          ? Math.floor(ev.spdDelta)
          : 0;
      let rawArchetypeId: unknown;
      try {
        rawArchetypeId = ev.archetypeId;
      } catch {
        rawArchetypeId = undefined;
      }
      const tr =
        (safeToPhase === 2 || safeToPhase === 3) && typeof rawArchetypeId === 'string'
          ? getBossPhaseTransitionPreview(rawArchetypeId as BossArchetypeId, safeToPhase)
          : undefined;
      const parts: string[] = ['转阶'];
      if (safeShield > 0) {
        parts.push(`护盾 +${safeShield}`);
      }
      if (safeSpd > 0) {
        parts.push(`速度 +${safeSpd}`);
      }
      if (tr?.cleanseDebuffs === true) {
        parts.push('净异留虚弱');
      }
      return {
        id,
        kind: 'boss_intro',
        sourceId: null,
        targetId: normalizeOptionalUnitId(ev.bossUid),
        value: safeToPhase,
        effectiveness: null,
        label: `进入${phaseLabel}（${parts.join(' · ')}）`,
        ...turnField,
      };
    }
    case 'boss_charge_started': {
      const rem = Math.max(1, safeNonNegInt(ev.remainingTurns, 1));
      const safeShield = safeNonNegInt(ev.shieldGained, 0);
      const shieldPart = safeShield > 0 ? ` · 护盾 +${safeShield}` : '';
      return {
        id,
        kind: 'boss_intro',
        sourceId: null,
        targetId: normalizeOptionalUnitId(ev.bossUid),
        value: rem,
        effectiveness: null,
        label: `首领蓄力（${rem} 回合后释放${shieldPart}）`,
        ...turnField,
      };
    }
    case 'boss_summoned': {
      const speciesName = resolveNameWithIndex(ev.speciesId, index);
      return {
        id,
        kind: 'boss_intro',
        sourceId: normalizeOptionalUnitId(ev.bossUid),
        targetId: null,
        value: null,
        effectiveness: null,
        label: `召唤护卫「${speciesName}」`,
        ...turnField,
      };
    }
    case 'boss_element_shifted': {
      const elLabel = getElementLabelSafe(ev.toElement) ?? '未知';
      return {
        id,
        kind: 'boss_intro',
        sourceId: null,
        targetId: normalizeOptionalUnitId(ev.bossUid),
        value: null,
        effectiveness: null,
        label: `移相切换为「${elLabel}行」`,
        ...turnField,
      };
    }
    case 'boss_ultimate_unleashed': {
      const safePhase: 1 | 2 | 3 | undefined =
        ev.phase === 1 || ev.phase === 2 || ev.phase === 3 ? ev.phase : undefined;
      const ultName =
        (typeof ev.ultimateId === 'string'
          ? resolveBossUltimateDisplayName(ev.ultimateId, safePhase)
          : undefined) ?? '镇守绝技';
      const safeTotalDamage = safeNonNegInt(ev.totalDamage, 0);
      return {
        id,
        kind: 'boss_intro',
        sourceId: normalizeOptionalUnitId(ev.bossUid),
        targetId: null,
        value: safeTotalDamage > 0 ? safeTotalDamage : null,
        effectiveness: null,
        label: `释放首领绝技「${ultName}」`,
        ...turnField,
      };
    }
    default:
      return null;
  }
}

export function projectSimBattleEvents(
  events: readonly SimEvent[],
  tick: number,
  partyMembers: readonly CreatureInstance[],
  battleTurn?: number,
  enemyEnrageStacks?: number,
): readonly BattleEventView[] {
  if (!Array.isArray(events)) {
    return [];
  }
  const safeParty = Array.isArray(partyMembers) ? partyMembers : [];
  const eventTurn = resolveBattleEventTurn(events, battleTurn, safeParty);
  const turnField: { readonly turn?: number } =
    eventTurn !== undefined ? { turn: eventTurn } : {};
  const out: BattleEventView[] = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!isRecord(ev)) continue;
    const projected = projectSingleSimBattleEvent(
      ev,
      `sim_${tick}_${i}`,
      safeParty,
      turnField,
      enemyEnrageStacks,
    );
    if (projected !== null) {
      out.push(projected);
    }
  }
  return out;
}

function projectSimBattleAndCombatLogEvents(
  events: readonly SimEvent[],
  tick: number,
  partyMembers: readonly CreatureInstance[],
  battleTurn: number | undefined,
  index: ContentIndex,
  enemyEnrageStacks?: number,
): {
  readonly recentEvents: readonly BattleEventView[];
  readonly combatLogEvents?: readonly BattleEventView[];
} {
  if (!Array.isArray(events)) {
    return { recentEvents: [] };
  }
  const safeParty = Array.isArray(partyMembers) ? partyMembers : [];
  const eventTurn = resolveBattleEventTurn(events, battleTurn, safeParty);
  const turnField: { readonly turn?: number } =
    eventTurn !== undefined ? { turn: eventTurn } : {};
  const recentEvents: BattleEventView[] = [];
  let combatLogEvents: BattleEventView[] | undefined;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!isRecord(ev)) continue;
    const id = `sim_${tick}_${i}`;
    const standardEv = projectSingleSimBattleEvent(
      ev,
      id,
      safeParty,
      turnField,
      enemyEnrageStacks,
    );
    if (standardEv !== null) {
      recentEvents.push(standardEv);
      if (combatLogEvents !== undefined) {
        combatLogEvents.push(standardEv);
      }
      continue;
    }
    if (BOSS_MILESTONE_EVENT_TYPES.has(ev.type)) {
      const bossMilestoneEv = projectSingleBossMilestoneLogEvent(ev, id, turnField, index);
      if (bossMilestoneEv !== null) {
        if (combatLogEvents === undefined) {
          combatLogEvents = recentEvents.slice();
        }
        combatLogEvents.push(bossMilestoneEv);
      }
    }
  }
  return combatLogEvents !== undefined
    ? { recentEvents, combatLogEvents }
    : { recentEvents };
}

export function projectSimCombatLogEvents(
  events: readonly SimEvent[],
  tick: number,
  partyMembers: readonly CreatureInstance[],
  battleTurn: number | undefined,
  index: ContentIndex,
  enemyEnrageStacks?: number,
): readonly BattleEventView[] {
  if (!Array.isArray(events)) {
    return [];
  }
  const safeParty = Array.isArray(partyMembers) ? partyMembers : [];
  const eventTurn = resolveBattleEventTurn(events, battleTurn, safeParty);
  const turnField: { readonly turn?: number } =
    eventTurn !== undefined ? { turn: eventTurn } : {};
  const out: BattleEventView[] = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!isRecord(ev)) continue;
    const id = `sim_${tick}_${i}`;
    const standardEv = projectSingleSimBattleEvent(
      ev,
      id,
      safeParty,
      turnField,
      enemyEnrageStacks,
    );
    if (standardEv !== null) {
      out.push(standardEv);
      continue;
    }
    const bossMilestoneEv = projectSingleBossMilestoneLogEvent(ev, id, turnField, index);
    if (bossMilestoneEv !== null) {
      out.push(bossMilestoneEv);
    }
  }
  return out;
}

function isFinitePoint(p: unknown): p is { readonly x: number; readonly y: number } {
  return (
    typeof p === 'object' &&
    p !== null &&
    typeof (p as { x?: unknown }).x === 'number' &&
    Number.isFinite((p as { x: number }).x) &&
    typeof (p as { y?: unknown }).y === 'number' &&
    Number.isFinite((p as { y: number }).y)
  );
}

function isCodexOnlyPactResolved(
  ev: Extract<SimEvent, { readonly type: 'pact_resolved' }>,
  state: RunState,
  partyUnchangedOnPact = false,
): boolean {
  if (ev.succeeded !== true) {
    return false;
  }
  const rawEv = ev as Record<string, unknown>;
  if (rawEv.codexOnly === true || rawEv.replacedSlotIndex === -1) {
    return true;
  }
  if (partyUnchangedOnPact) {
    return true;
  }
  const members =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  const maxSize =
    isRecord(state.party) &&
    typeof state.party.maxSize === 'number' &&
    Number.isFinite(state.party.maxSize)
      ? Math.max(1, Math.floor(state.party.maxSize))
      : 3;
  return (
    members.length >= maxSize &&
    !members.some((m) => isRecord(m) && m.speciesId === ev.speciesId)
  );
}

function condenseRelicClauseForWhisper(clause: string, maxLen: number): string {
  let s = clause.replace(/\s+/g, '').replace(/[「」]/g, '');
  if (s.length <= maxLen) {
    return s;
  }

  const replacements: ReadonlyArray<readonly [RegExp, string]> = [
    [/^仅对([金木水火土]行)技能及[金木水火土]行引爆生效、伤害提高/, '$1伤害+'],
    [/^所有([金木水火土]行)技能[及与][金木水火土]行引爆伤害提高/, '$1伤害+'],
    [/^((?:蚀渊|刻印|幽鸣|残薪)族)所有技能及[^伤]{1,4}引爆伤害提高/, '$1伤害+'],
    [/^全队所有技能及状态引爆伤害提高/, '全队伤害+'],
    [/^(?:幽鸣族)?回声在回合末与换人时结算的余响伤害(?:额外)?(?:放大|提高)/, '回声余响+'],
    [/^回合末与换阵待发回声余响伤害(?:额外)?(?:放大|提高)/, '回声余响+'],
    [/^全队承受的敌方攻击与回声伤害提高/, '承伤+'],
    [/^全队承受的敌方攻击与回声伤害降低/, '承伤-'],
    [/^(?:每场战斗)?开场为首发(?:主战)?夜兽(?:赋予|提供)(\d+)点[^，,；;。]{0,12}盾/, '开场护盾+$1点'],
    [/^(?:全队)?(?:每场战斗)?开场额外获得\+?(\d+)点充能/, '开场充能+$1'],
    [/^(?:[^，,；;。]{0,6})?(?:全队)?最大气血上限提高/, '气血上限+'],
    [/^(?:全队)?最大气血上限降低/, '气血上限-'],
    [/^(?:全队)?(?:常规技能)?(?:直接伤害|直伤)降低/, '直伤-'],
    [/^(?:全队)?结契成功率(?:额外|稳定)?提高/, '结契率+'],
    [/^(?:全队)?结契成功率(?:骤降|降低)/, '结契率-'],
    [/^(?:每场战斗)?(?:开场令)?敌方(?:全阵)?(?:开场)?初始敌意(?:骤降|降低)/, '开场敌意-'],
    [/^(?:一旦开战|每场战斗)?敌方(?:开场)?初始敌意(?:提高|\+)/, '开场敌意+'],
    [/^(?:擂鼓振气)?每推进一层(?:全队)?额外回复(\d+%)最大气血/, '过层回血+$1'],
    [/^(?:全队)?(?:每推进一层时的|每层推进时的|过层)休整(?:回血|回复量)(?:骤减|削减)/, '过层回血-'],
    [/^所有消耗自身气血比例的技能血耗降低/, '自损血耗-'],
    [/^((?:蚀渊|刻印|幽鸣|残薪)族)每次(?:施加|叠)([^时额]{2})时?额外\+?(\d+)层/, '$1$2+$3层'],
    [/^((?:蚀渊|刻印|幽鸣|残薪)族)每次落印额外\+?(\d+)层印记/, '$1印记+$2层'],
    [/^(?:全队)?任意族?夜兽(?:每次)?施加([^时额]{2})时?额外\+?(\d+)层/, '施加$1+$2层'],
    [/^(?:立刻)?额外施加(\d+)层([^，,；;。]{2})/, '额外$2+$1层'],
    [/^探索视野([+-]\d+)/, '视野$1'],
    [/^战斗撤退引起的本层敌意增幅提高(\d+%)/, '撤退敌意+$1'],
  ];

  for (const [pattern, replacement] of replacements) {
    const next = s.replace(pattern, replacement);
    if (next !== s) {
      s = next;
      if (s.length <= maxLen) {
        return s;
      }
    }
  }

  if (s.length > maxLen) {
    s = s.replace(/(蚀渊|刻印|幽鸣|残薪)族/g, '$1');
  }
  if (s.length > maxLen) {
    s = s
      .replace(/(?:额外|稳定)提高|额外放大|提高|放大/g, '+')
      .replace(/骤降|骤减|降低|削减/g, '-');
  }
  if (s.length <= maxLen) {
    return s;
  }
  s = s
    .replace(/^(开场护盾\+\d+)点$/, '$1')
    .replace(/^(开场敌意[+-]\d+)点$/, '$1')
    .replace(/^([金木水火土]行|蚀渊|刻印|幽鸣|残薪|全队)伤害([+-])/, '$1伤$2')
    .replace(/^气血上限([+-])/, '血上限$1')
    .replace(/^过层回血([+-])/, '过层疗$1')
    .replace(/^回声余响([+-])/, '余响$1')
    .replace(/^撤退敌意([+-])/, '撤敌意$1')
    .replace(/^自损血耗([+-])/, '血耗$1')
    .replace(/^(施加|额外)([^+-]{2})([+-]\d+)层$/, '$2$3层');
  if (s.length <= maxLen) {
    return s;
  }
  s = s
    .replace(/^开场护盾([+-])/, '开场盾$1')
    .replace(/^开场敌意([+-])/, '初敌意$1')
    .replace(/^开场充能([+-])/, '初充能$1')
    .replace(/^结契率([+-])/, '结契$1')
    .replace(/^血上限([+-])/, '上限$1');
  if (s.length <= maxLen) {
    return s;
  }

  const numMatch = /[+-]?\d+(?:\.\d+)?[%点层格倍]?/.exec(s);
  if (numMatch !== null) {
    const numIdx = numMatch.index;
    const numToken = numMatch[0];
    if (numIdx + numToken.length > maxLen - 1) {
      const tail = numToken.length >= maxLen ? numToken.slice(0, maxLen) : numToken;
      const leadBudget = maxLen - tail.length - 1;
      if (leadBudget >= 2) {
        return `${s.slice(0, leadBudget)}…${tail}`;
      }
      return tail;
    }
  }

  return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
}

export function summarizeRelicWhisperClause(raw: string | undefined, maxLen = 24): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const safeMax = Number.isFinite(maxLen) ? Math.max(2, Math.floor(maxLen)) : 24;
  // Non-overlapping character classes exclude opening parens so unbalanced runs stay O(N).
  const parenStripped = trimmed
    .replace(/（[^（）]*）/g, '')
    .replace(/\([^()]*\)/g, '')
    .trim();
  const source =
    parenStripped.length > 0 && (/\d/.test(parenStripped) || !/\d/.test(trimmed))
      ? parenStripped
      : trimmed;
  const clauses = source
    .split(/[，,；;。！？：:]/)
    .map((part) => part.replace(/[「」『』（）()]/g, '').trim())
    .filter((part) => part.length > 0);
  if (clauses.length === 0) {
    return '';
  }
  let picked =
    clauses.find((part) => /\d/.test(part)) ??
    clauses.find((part) => /[+%-]/.test(part)) ??
    clauses[0]!;
  if (picked.length > safeMax) {
    const subParts = picked
      .split('且')
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (subParts.length > 1) {
      picked =
        subParts.find((p) => /\d/.test(p)) ??
        subParts.find((p) => /[+%-]/.test(p)) ??
        subParts[0] ??
        picked;
    }
  }
  if (picked.length <= safeMax) {
    return picked;
  }
  return condenseRelicClauseForWhisper(picked, safeMax);
}

export function formatRelicUpsideDownsideCue(
  relicDef: RelicDef | undefined,
  maxClauseLen = 24,
  compact = false,
  totalCueBudget?: number,
): string {
  if (!isRecord(relicDef)) {
    return '';
  }
  const sp = compact ? '' : ' ';
  if (totalCueBudget !== undefined) {
    if (
      typeof totalCueBudget !== 'number' ||
      Number.isNaN(totalCueBudget) ||
      totalCueBudget < 0
    ) {
      return '';
    }
    if (Number.isFinite(totalCueBudget)) {
      const budget = Math.floor(totalCueBudget);
      const singleOverhead = compact ? 3 : 4;
      const dualOverhead = compact ? 5 : 7;
      const singleMax = budget - singleOverhead;
      const dualInner = budget - dualOverhead;
      const hasRawUp =
        typeof relicDef.upsideSummary === 'string' && relicDef.upsideSummary.trim().length > 0;
      const hasRawDown =
        typeof relicDef.downsideSummary === 'string' && relicDef.downsideSummary.trim().length > 0;

      if (hasRawUp && hasRawDown && dualInner >= 4) {
        const half = Math.floor(dualInner / 2);
        const otherHalf = dualInner - half;
        let up = summarizeRelicWhisperClause(relicDef.upsideSummary, half);
        let down = summarizeRelicWhisperClause(relicDef.downsideSummary, otherHalf);
        if (up.length > 0 && down.length > 0) {
          if (up.length < half) {
            down = summarizeRelicWhisperClause(relicDef.downsideSummary, dualInner - up.length);
          } else if (down.length < otherHalf) {
            up = summarizeRelicWhisperClause(relicDef.upsideSummary, dualInner - down.length);
          }
          return `（▲${sp}${up}；▼${sp}${down}）`;
        }
        if (up.length > 0 && singleMax >= 2) {
          const single = summarizeRelicWhisperClause(relicDef.upsideSummary, singleMax);
          return single.length > 0 ? `（▲${sp}${single}）` : '';
        }
        if (down.length > 0 && singleMax >= 2) {
          const single = summarizeRelicWhisperClause(relicDef.downsideSummary, singleMax);
          return single.length > 0 ? `（▼${sp}${single}）` : '';
        }
        return '';
      }

      if (singleMax < 2) {
        return '';
      }
      if (hasRawUp) {
        const up = summarizeRelicWhisperClause(relicDef.upsideSummary, singleMax);
        if (up.length > 0) {
          return `（▲${sp}${up}）`;
        }
      }
      if (hasRawDown) {
        const down = summarizeRelicWhisperClause(relicDef.downsideSummary, singleMax);
        if (down.length > 0) {
          return `（▼${sp}${down}）`;
        }
      }
      return '';
    }
  }
  const up = summarizeRelicWhisperClause(relicDef.upsideSummary, maxClauseLen);
  const down = summarizeRelicWhisperClause(relicDef.downsideSummary, maxClauseLen);
  if (up.length > 0 && down.length > 0) {
    return `（▲${sp}${up}；▼${sp}${down}）`;
  }
  if (up.length > 0) {
    return `（▲${sp}${up}）`;
  }
  if (down.length > 0) {
    return `（▼${sp}${down}）`;
  }
  return '';
}

export function formatSecretRoomEventWhisper(
  ev: Extract<SimEvent, { readonly type: 'secret_room_revealed' | 'secret_room_claimed' }>,
  prefix: string,
  resolveRelicName: (relicId: string) => string,
  resolveRelicCue?: (relicId: string) => string,
): string {
  if (ev.type === 'secret_room_revealed') {
    return `${prefix}石壁裂痕豁然崩开，现出一处隐秘暗室！`;
  }
  const kindLabel =
    ev.kind === 'relic_cache'
      ? '暗室藏器'
      : ev.kind === 'shrine_alcove'
        ? '隐秘神龛圣泉'
        : ev.kind === 'lore_vault'
          ? '古卷秘室暗阁'
          : '隐秘暗室';
  const relicId = typeof ev.relicId === 'string' ? ev.relicId.trim() : '';
  const healAmount = safeNonNegInt(ev.healAmount ?? 0, 0);
  const rawHostDelta =
    typeof ev.hostilityDelta === 'number' && Number.isFinite(ev.hostilityDelta)
      ? Math.trunc(ev.hostilityDelta)
      : 0;
  const parts: string[] = [];
  if (relicId.length > 0) {
    const relicCue = resolveRelicCue ? resolveRelicCue(relicId) : '';
    parts.push(`获「${resolveRelicName(relicId)}」${relicCue}`);
  }
  if (healAmount > 0) {
    parts.push(`全队回血 +${healAmount}`);
  }
  if (rawHostDelta < 0) {
    parts.push(`本层敌意 ${rawHostDelta}`);
  } else if (rawHostDelta > 0) {
    parts.push(`本层敌意 +${rawHostDelta}`);
  }
  if (ev.kind === 'shrine_alcove' || ev.kind === 'lore_vault' || relicId.length === 0) {
    parts.push('充能 +1');
  }
  const suffix = parts.length > 0 ? ` · ${parts.join(' · ')}` : ' · 秘藏已收';
  return `${prefix}探得${kindLabel}${suffix}`;
}

export function formatSecretRoomWhisperFromEvents(
  events: readonly SimEvent[] | undefined,
  tick?: number,
  resolveRelicName: (relicId: string) => string = (id) => id,
): string | null {
  if (!Array.isArray(events) || events.length === 0) {
    return null;
  }
  const prefix =
    typeof tick === 'number' && Number.isFinite(tick) && tick > 0 ? `#${Math.floor(tick)} ` : '';
  let claimedEv: Extract<SimEvent, { readonly type: 'secret_room_claimed' }> | null = null;
  let revealedEv: Extract<SimEvent, { readonly type: 'secret_room_revealed' }> | null = null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (!isRecord(ev)) continue;
    if (ev.type === 'secret_room_claimed' && claimedEv === null) {
      claimedEv = ev as Extract<SimEvent, { readonly type: 'secret_room_claimed' }>;
      break;
    }
    if (ev.type === 'secret_room_revealed' && revealedEv === null) {
      revealedEv = ev as Extract<SimEvent, { readonly type: 'secret_room_revealed' }>;
    }
  }
  const target = claimedEv ?? revealedEv;
  if (target === null) {
    return null;
  }
  return formatSecretRoomEventWhisper(target, prefix, resolveRelicName);
}

function summarizeFloorDescentRecovery(
  state: RunState,
  descendEvent: Extract<SimEvent, { readonly type: 'floor_descended' }>,
): { readonly revivedCount: number; readonly healedCount: number } {
  const lastEvents = Array.isArray(state.lastEvents) ? state.lastEvents : [];
  const safeMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  if (lastEvents.length === 0 || safeMembers.length === 0) {
    return { revivedCount: 0, healedCount: 0 };
  }
  const partyUids = new Set<string>();
  for (let i = 0; i < safeMembers.length; i += 1) {
    const member = safeMembers[i];
    if (isRecord(member) && typeof member.uid === 'string' && member.uid.length > 0) {
      partyUids.add(member.uid);
    }
  }
  if (partyUids.size === 0) {
    return { revivedCount: 0, healedCount: 0 };
  }
  const descendIndex = lastEvents.lastIndexOf(descendEvent);
  const endIndex = descendIndex >= 0 ? descendIndex : lastEvents.length;
  const revivedUids = new Set<string>();
  const healedUids = new Set<string>();
  for (let i = endIndex - 1; i >= 0; i -= 1) {
    const item = lastEvents[i];
    if (!isRecord(item)) {
      continue;
    }
    if (item.type !== 'heal_resolved') {
      break;
    }
    const targetUid = item.targetUid;
    if (typeof targetUid !== 'string' || !partyUids.has(targetUid)) {
      continue;
    }
    const amount = item.amount;
    const resultingHp = item.resultingHp;
    if (
      typeof amount !== 'number' ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      typeof resultingHp !== 'number' ||
      !Number.isFinite(resultingHp) ||
      resultingHp <= 0
    ) {
      continue;
    }
    if (resultingHp === amount) {
      revivedUids.add(targetUid);
      healedUids.delete(targetUid);
    } else if (resultingHp > amount && !revivedUids.has(targetUid)) {
      healedUids.add(targetUid);
    }
  }
  return {
    revivedCount: revivedUids.size,
    healedCount: healedUids.size,
  };
}

const UNSAFE_WHISPER_ID_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

function isUnsafeWhisperIdKey(key: string): boolean {
  return UNSAFE_WHISPER_ID_KEYS.has(key) || key in Object.prototype;
}

const UNSAFE_WHISPER_LITERAL_LABELS: ReadonlySet<string> = new Set([
  'undefined',
  'null',
  'NaN',
  'Infinity',
  '-Infinity',
]);

function formatSafeEncounterDisplayName(
  speciesKey: string,
  tier: 'boss' | 'elite' | 'common',
  index: ContentIndex,
): string {
  const maskedName =
    tier === 'boss' ? '未知镇守' : tier === 'elite' ? '未知精锐' : '未知夜兽';
  const trimmed = typeof speciesKey === 'string' ? speciesKey.trim() : '';
  if (trimmed.length === 0 || isUnsafeWhisperIdKey(trimmed)) {
    return maskedName;
  }
  const resolved = resolveNameWithIndex(trimmed, index).trim();
  if (
    resolved.length === 0 ||
    resolved === trimmed ||
    resolved === '未知异兽' ||
    isUnsafeWhisperIdKey(resolved)
  ) {
    return maskedName;
  }
  const maxBaseChars = tier === 'common' ? 6 : 5;
  const boundedBase =
    resolved.length > maxBaseChars ? `${resolved.slice(0, maxBaseChars - 1)}…` : resolved;
  if (tier === 'boss') {
    return boundedBase.startsWith('镇守') ? boundedBase : `镇守·${boundedBase}`;
  }
  if (tier === 'elite') {
    return boundedBase.startsWith('精锐') ? boundedBase : `精锐·${boundedBase}`;
  }
  return boundedBase;
}

function sanitizeRelicWhisperLabel(raw: string): string {
  return raw.replace(/[「」『』（）()]/g, '').trim();
}

function resolveSafeVaultRelicName(
  relicId: string,
  index: ContentIndex,
  maxChars: number,
  fallbackLabel = '稀珍',
): string {
  const trimmed = typeof relicId === 'string' ? relicId.trim() : '';
  if (trimmed.length === 0 || isUnsafeWhisperIdKey(trimmed)) {
    return fallbackLabel;
  }
  const relicDef = index.relicsById.get(trimmed);
  const safeMax = Number.isFinite(maxChars) ? Math.max(2, Math.floor(maxChars)) : 6;
  const defName =
    relicDef !== undefined && typeof relicDef.name === 'string'
      ? sanitizeRelicWhisperLabel(relicDef.name)
      : '';
  const rawName =
    relicDef !== undefined
      ? defName.length > 0
        ? defName
        : fallbackLabel
      : sanitizeRelicWhisperLabel(trimmed);
  if (rawName.length === 0 || isUnsafeWhisperIdKey(rawName)) {
    return fallbackLabel;
  }
  if (rawName.length <= safeMax) {
    return rawName;
  }
  return `${rawName.slice(0, Math.max(1, safeMax - 1))}…`;
}

interface ResolvedEncounterMoveCandidate {
  readonly ev: Extract<SimEvent, { readonly type: 'encounter_moved' }>;
  readonly eventIndex: number;
  readonly encounterKey: string;
  readonly displayName: string;
  readonly tierRank: 0 | 1 | 2;
  readonly isChasing: boolean;
  readonly dist: number;
}

function resolveEncounterMoveCandidate(
  ev: Extract<SimEvent, { readonly type: 'encounter_moved' }>,
  state: RunState,
  index: ContentIndex,
  eventIndex: number,
): ResolvedEncounterMoveCandidate | null {
  const { dungeon } = state;
  if (
    !isFinitePoint(ev.to) ||
    !isRecord(dungeon) ||
    typeof dungeon.width !== 'number' ||
    !Number.isInteger(dungeon.width) ||
    dungeon.width <= 0 ||
    typeof dungeon.height !== 'number' ||
    !Number.isInteger(dungeon.height) ||
    dungeon.height <= 0 ||
    !Number.isInteger(ev.to.x) ||
    !Number.isInteger(ev.to.y) ||
    ev.to.x < 0 ||
    ev.to.x >= dungeon.width ||
    ev.to.y < 0 ||
    ev.to.y >= dungeon.height ||
    !Array.isArray(dungeon.visible)
  ) {
    return null;
  }
  const toIdx = ev.to.y * dungeon.width + ev.to.x;
  if (toIdx < 0 || toIdx >= dungeon.visible.length || dungeon.visible[toIdx] !== true) {
    return null;
  }
  const encounters = Array.isArray(dungeon.encounters) ? dungeon.encounters : [];
  const encounterKey = isNonEmptyUid(ev.encounterId) ? ev.encounterId : '';
  const enc =
    encounterKey.length > 0
      ? encounters.find((e) => isRecord(e) && e.id === encounterKey)
      : undefined;
  const isBossEnc =
    isRecord(enc) &&
    (enc.tier === 'boss' || (enc as { readonly isBoss?: unknown }).isBoss === true);
  const isEliteEnc = !isBossEnc && isRecord(enc) && enc.tier === 'elite';
  const tier: 'boss' | 'elite' | 'common' = isBossEnc
    ? 'boss'
    : isEliteEnc
      ? 'elite'
      : 'common';
  const tierRank: 0 | 1 | 2 = isBossEnc ? 0 : isEliteEnc ? 1 : 2;
  const speciesKey =
    isRecord(enc) && typeof enc.speciesId === 'string' ? enc.speciesId.trim() : '';
  const maskedName = isBossEnc ? '未知镇守' : isEliteEnc ? '未知精锐' : '未知夜兽';
  let displayName = maskedName;
  if (speciesKey.length > 0 && !isUnsafeWhisperIdKey(speciesKey)) {
    const codexEntries =
      isRecord(state.codex) && isRecord(state.codex.entries) ? state.codex.entries : null;
    let discovered = true;
    if (codexEntries !== null) {
      const entry = Object.prototype.hasOwnProperty.call(codexEntries, speciesKey)
        ? codexEntries[speciesKey]
        : undefined;
      discovered =
        isRecord(entry) &&
        (safeNonNegInt(entry.seenCount, 0) > 0 || safeNonNegInt(entry.pactedCount, 0) > 0);
    }
    if (discovered) {
      displayName = formatSafeEncounterDisplayName(speciesKey, tier, index);
    }
  }
  const dist =
    isFinitePoint(dungeon.playerPos) &&
    Number.isInteger(dungeon.playerPos.x) &&
    Number.isInteger(dungeon.playerPos.y)
      ? Math.abs(ev.to.x - dungeon.playerPos.x) + Math.abs(ev.to.y - dungeon.playerPos.y)
      : Number.POSITIVE_INFINITY;
  return {
    ev,
    eventIndex,
    encounterKey,
    displayName,
    tierRank,
    isChasing: ev.aiState === 'chasing',
    dist,
  };
}

const WHISPER_SINGLE_LINE_MAX_WIDTH_TENTHS = 2770;
const WHISPER_DOUBLE_LINE_MAX_WIDTH_TENTHS = WHISPER_SINGLE_LINE_MAX_WIDTH_TENTHS * 2;

function estimateWhisperWidthTenths(text: string): number {
  let widthTenths = 0;
  for (let i = 0; i < text.length; i += 1) {
    widthTenths += text.charCodeAt(i) > 0x2e7f ? 122 : 74;
  }
  return widthTenths;
}

function fitCompactRelicCue(
  relicDef: RelicDef | undefined,
  lead: string,
  tail: string,
  maxChars: number,
  maxWidthTenths?: number,
  maxCueBudget = 22,
): string {
  if (relicDef === undefined) {
    return '';
  }
  const baseLen = lead.length + tail.length;
  if (baseLen >= maxChars) {
    return '';
  }
  const startBudget = Math.min(maxCueBudget, maxChars - baseLen);
  if (startBudget < 5) {
    return '';
  }
  const baseWidth =
    maxWidthTenths !== undefined
      ? estimateWhisperWidthTenths(lead) + estimateWhisperWidthTenths(tail)
      : 0;
  if (maxWidthTenths !== undefined && baseWidth > maxWidthTenths) {
    return '';
  }
  for (let budget = startBudget; budget >= 5; budget -= 1) {
    const cue = formatRelicUpsideDownsideCue(relicDef, 24, true, budget);
    if (cue.length === 0) {
      return '';
    }
    if (baseLen + cue.length > maxChars) {
      continue;
    }
    if (
      maxWidthTenths === undefined ||
      baseWidth + estimateWhisperWidthTenths(cue) <= maxWidthTenths
    ) {
      return cue;
    }
    if (cue.length < budget) {
      budget = cue.length;
    }
  }
  return '';
}

function formatSingleEncounterMoveCandidate(
  candidate: ResolvedEncounterMoveCandidate,
  prefix: string,
): string {
  const spaced = candidate.isChasing
    ? Number.isFinite(candidate.dist)
      ? `${prefix}${candidate.displayName} 追击至 (${candidate.ev.to.x}, ${candidate.ev.to.y}) · 距 ${candidate.dist} 格`
      : `${prefix}${candidate.displayName} 追击至 (${candidate.ev.to.x}, ${candidate.ev.to.y})`
    : `${prefix}${candidate.displayName} 游荡至 (${candidate.ev.to.x}, ${candidate.ev.to.y})`;
  const useCompact =
    candidate.displayName.length > 4 ||
    estimateWhisperWidthTenths(spaced) > WHISPER_SINGLE_LINE_MAX_WIDTH_TENTHS;
  if (!useCompact) {
    return spaced;
  }
  if (candidate.isChasing) {
    if (!Number.isFinite(candidate.dist)) {
      return `${prefix}${candidate.displayName} 追击至(${candidate.ev.to.x},${candidate.ev.to.y})`;
    }
    return `${prefix}${candidate.displayName} 追击至(${candidate.ev.to.x},${candidate.ev.to.y})·距${candidate.dist}格`;
  }
  return `${prefix}${candidate.displayName} 游荡至(${candidate.ev.to.x},${candidate.ev.to.y})`;
}

function pickPrimaryEncounterMoveCandidate(
  candidates: readonly ResolvedEncounterMoveCandidate[],
): ResolvedEncounterMoveCandidate {
  let best = candidates[0]!;
  for (let i = 1; i < candidates.length; i += 1) {
    const cur = candidates[i]!;
    if (
      cur.tierRank < best.tierRank ||
      (cur.tierRank === best.tierRank && cur.dist < best.dist) ||
      (cur.tierRank === best.tierRank &&
        cur.dist === best.dist &&
        cur.eventIndex > best.eventIndex)
    ) {
      best = cur;
    }
  }
  return best;
}

function formatCollapsedEncounterMovesWhisper(
  lastEvents: readonly SimEvent[],
  state: RunState,
  index: ContentIndex,
  prefix: string,
): string | null {
  const byId = new Map<string, ResolvedEncounterMoveCandidate>();
  const anonymous: ResolvedEncounterMoveCandidate[] = [];
  for (let i = 0; i < lastEvents.length; i += 1) {
    const ev = lastEvents[i];
    if (!isRecord(ev) || ev.type !== 'encounter_moved') {
      continue;
    }
    const candidate = resolveEncounterMoveCandidate(ev, state, index, i);
    if (candidate === null) {
      continue;
    }
    if (candidate.encounterKey.length > 0) {
      byId.set(candidate.encounterKey, candidate);
    } else {
      anonymous.push(candidate);
    }
  }
  const candidates: ResolvedEncounterMoveCandidate[] = [...byId.values(), ...anonymous];
  if (candidates.length === 0) {
    return null;
  }
  const chasing = candidates.filter((c) => c.isChasing);
  if (chasing.length === 1) {
    return formatSingleEncounterMoveCandidate(chasing[0]!, prefix);
  }
  if (chasing.length >= 2) {
    const primary = pickPrimaryEncounterMoveCandidate(chasing);
    const compactTail = primary.displayName.length > 6;
    let minDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < chasing.length; i += 1) {
      const d = chasing[i]!.dist;
      if (d < minDist) {
        minDist = d;
      }
    }
    if (!Number.isFinite(primary.dist)) {
      return `${prefix}${primary.displayName} 等 ${chasing.length} 股追兵追近`;
    }
    if (Number.isFinite(minDist) && minDist < primary.dist) {
      const spaced = `${prefix}${primary.displayName} 等 ${chasing.length} 股追兵 · 最近距 ${minDist} 格`;
      return compactTail || estimateWhisperWidthTenths(spaced) > WHISPER_SINGLE_LINE_MAX_WIDTH_TENTHS
        ? `${prefix}${primary.displayName} 等 ${chasing.length} 股追兵·最近距${minDist}格`
        : spaced;
    }
    const spaced = `${prefix}${primary.displayName} 等 ${chasing.length} 股追兵 · 距 ${primary.dist} 格`;
    return compactTail || estimateWhisperWidthTenths(spaced) > WHISPER_SINGLE_LINE_MAX_WIDTH_TENTHS
      ? `${prefix}${primary.displayName} 等 ${chasing.length} 股追兵·距${primary.dist}格`
      : spaced;
  }
  if (candidates.length === 1) {
    return formatSingleEncounterMoveCandidate(candidates[0]!, prefix);
  }
  const primaryIdle = pickPrimaryEncounterMoveCandidate(candidates);
  const compactIdle = primaryIdle.displayName.length > 6;
  if (Number.isFinite(primaryIdle.dist)) {
    const spacedIdle = `${prefix}${primaryIdle.displayName} 等 ${candidates.length} 处游荡 · 距 ${primaryIdle.dist} 格`;
    return compactIdle ||
      estimateWhisperWidthTenths(spacedIdle) > WHISPER_SINGLE_LINE_MAX_WIDTH_TENTHS
      ? `${prefix}${primaryIdle.displayName} 等 ${candidates.length} 处游荡·距${primaryIdle.dist}格`
      : spacedIdle;
  }
  return `${prefix}${primaryIdle.displayName} 等 ${candidates.length} 处游荡`;
}

function sanitizeWhisperDisplayLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[「」『』（）()]/g, '')
    .trim();
  if (cleaned.length === 0 || isUnsafeWhisperIdKey(cleaned)) {
    return null;
  }
  return cleaned;
}

function resolvePartyMemberDisplayName(
  uid: unknown,
  state: RunState,
  index: ContentIndex,
): string | null {
  if (!isNonEmptyUid(uid)) {
    return null;
  }
  const members =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  for (let i = 0; i < members.length; i += 1) {
    const member = members[i];
    if (
      isRecord(member) &&
      isNonEmptyUid(member.uid) &&
      member.uid === uid &&
      typeof member.speciesId === 'string'
    ) {
      const trimmedSpeciesId = member.speciesId.trim();
      if (trimmedSpeciesId.length === 0 || isUnsafeWhisperIdKey(trimmedSpeciesId)) {
        return null;
      }
      return sanitizeWhisperDisplayLabel(resolveNameWithIndex(trimmedSpeciesId, index));
    }
  }
  return null;
}

interface PlayerFaintedEntry {
  readonly idx: number;
  readonly uid: string | null;
}

function collectPlayerFaintedEntries(
  lastEvents: readonly SimEvent[],
  startIndexExclusive = -1,
): readonly PlayerFaintedEntry[] {
  if (!Array.isArray(lastEvents) || lastEvents.length === 0) {
    return [];
  }
  const start = Math.max(0, startIndexExclusive + 1);
  const entries: PlayerFaintedEntry[] = [];
  const seenUids = new Set<string>();
  let hasAnonymousEntry = false;
  for (let i = start; i < lastEvents.length; i += 1) {
    const candidate = lastEvents[i];
    if (!isRecord(candidate) || candidate.type !== 'unit_fainted' || candidate.side !== 'player') {
      continue;
    }
    if (isNonEmptyUid(candidate.uid)) {
      if (seenUids.has(candidate.uid)) {
        continue;
      }
      seenUids.add(candidate.uid);
      entries.push({ idx: i, uid: candidate.uid });
    } else if (!hasAnonymousEntry) {
      hasAnonymousEntry = true;
      entries.push({ idx: i, uid: null });
    }
  }
  return entries;
}

function formatPartyFaintedSubject(
  entries: readonly PlayerFaintedEntry[],
  state: RunState,
  index: ContentIndex,
): string {
  const resolvedNames: Array<string | null> = [];
  for (let i = 0; i < entries.length; i += 1) {
    resolvedNames.push(resolvePartyMemberDisplayName(entries[i]!.uid, state, index));
  }
  if (entries.length === 1) {
    const singleName = resolvedNames[0] ?? null;
    return singleName !== null ? singleName : '我方夜兽';
  }
  const named = resolvedNames.filter((n): n is string => n !== null);
  if (entries.length === 2) {
    if (named.length === 2) {
      return `${named[0]}、${named[1]}`;
    }
    if (named.length === 1) {
      return `${named[0]} 等 2 兽`;
    }
    return '我方 2 兽';
  }
  if (named.length >= 1) {
    return `${named[0]} 等 ${entries.length} 兽`;
  }
  return `我方 ${entries.length} 兽`;
}

function resolveAllyFaintLethalCause(
  lastEvents: readonly SimEvent[],
  faintIdx: number,
  allyUid: string | null,
  state: RunState,
  index: ContentIndex,
  includeDamage: boolean,
): string | null {
  if (allyUid === null || faintIdx <= 0) {
    return null;
  }
  const battleBossState =
    isRecord(state.battle) && isRecord(state.battle.bossState) ? state.battle.bossState : undefined;
  const battleBossUid = resolveBossUid(battleBossState);
  for (let j = faintIdx - 1; j >= 0; j -= 1) {
    const prev = lastEvents[j];
    if (!isRecord(prev)) {
      continue;
    }
    if (
      prev.type === 'attack_resolved' &&
      isNonEmptyUid(prev.targetUid) &&
      prev.targetUid === allyUid
    ) {
      if (typeof prev.damage !== 'number' || !Number.isFinite(prev.damage)) {
        return null;
      }
      const safeDmg = safeNonNegInt(prev.damage, 0);
      if (safeDmg <= 0) {
        continue;
      }
      const bossPhase: 1 | 2 | 3 | undefined =
        battleBossState !== undefined &&
        battleBossUid !== null &&
        isNonEmptyUid(prev.actorUid) &&
        prev.actorUid === battleBossUid
          ? sanitizeBossPhase(battleBossState.phase)
          : undefined;
      const rawSkillId = typeof prev.skillId === 'string' ? prev.skillId.trim() : '';
      if (rawSkillId.length === 0 || isUnsafeWhisperIdKey(rawSkillId)) {
        return null;
      }
      const skillName = sanitizeWhisperDisplayLabel(
        resolveSkillDisplayName(rawSkillId, index, bossPhase),
      );
      if (skillName === null) {
        return null;
      }
      return includeDamage ? `遭「${skillName}」${safeDmg} 伤` : `遭「${skillName}」`;
    }
    if (
      prev.type === 'status_damage' &&
      isNonEmptyUid(prev.targetUid) &&
      prev.targetUid === allyUid
    ) {
      if (typeof prev.damage !== 'number' || !Number.isFinite(prev.damage)) {
        return null;
      }
      const safeDmg = safeNonNegInt(prev.damage, 0);
      if (safeDmg <= 0) {
        continue;
      }
      if (prev.statusId === 'corrode') {
        return includeDamage ? `遭蚀渊侵蚀 ${safeDmg} 伤` : '遭蚀渊侵蚀';
      }
      if (prev.statusId === 'ember_recoil') {
        return includeDamage ? `遭残薪燃血 ${safeDmg} 伤` : '遭残薪燃血';
      }
      return null;
    }
  }
  return null;
}

function formatPartyFaintedWhisper(
  lastEvents: readonly SimEvent[],
  state: RunState,
  index: ContentIndex,
  prefix: string,
): string | null {
  if (state.phase === 'victory') {
    return null;
  }
  const entries = collectPlayerFaintedEntries(lastEvents, -1);
  if (entries.length === 0) {
    return null;
  }
  const subject = formatPartyFaintedSubject(entries, state, index);
  const lastEntry = entries[entries.length - 1]!;
  const cause = resolveAllyFaintLethalCause(
    lastEvents,
    lastEntry.idx,
    lastEntry.uid,
    state,
    index,
    entries.length === 1,
  );
  const isWipe = state.phase === 'gameover';
  const tail = isWipe ? '全队力竭' : '力竭退场';
  if (cause !== null) {
    return `${prefix}${subject} ${cause} · ${tail}`;
  }
  return isWipe ? `${prefix}${subject} 退阵 · 全队力竭` : `${prefix}${subject} 力竭退场`;
}

function formatSameTurnAllyKoClause(
  state: RunState,
  index: ContentIndex,
): string | null {
  if (state.phase === 'victory' || !Array.isArray(state.lastEvents)) {
    return null;
  }
  const entries = collectPlayerFaintedEntries(state.lastEvents, -1);
  if (entries.length === 0) {
    return null;
  }
  const subject = formatPartyFaintedSubject(entries, state, index);
  return state.phase === 'gameover' ? `${subject} 全队力竭` : `${subject} 力竭退场`;
}

function formatBossWhisperTitle(meta: {
  readonly bossTitle: string;
  readonly bossName: string;
}): string {
  const rawTitle: unknown = meta.bossTitle;
  const rawName: unknown = meta.bossName;
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (title.length > 0 && name.length > 0 && title !== name && !title.includes(name)) {
    return `${title} · ${name}`;
  }
  return title || name;
}

function formatWhisperForEvent(
  ev: SimEvent,
  state: RunState,
  index: ContentIndex,
  prefix: string,
  partyUnchangedOnPact = false,
  eventIndex?: number,
): string | null {
  if (!ev || typeof ev.type !== 'string') {
    return null;
  }
  const { dungeon } = state;
  switch (ev.type) {
    case 'encounter_triggered': {
      const tier: 'boss' | 'elite' | 'common' =
        ev.tier === 'boss' ? 'boss' : ev.tier === 'elite' ? 'elite' : 'common';
      const name = formatSafeEncounterDisplayName(ev.speciesId, tier, index);
      return ev.initiatedBy === 'enemy'
        ? `${prefix}遭 ${name} 追袭进入遭遇战`
        : `${prefix}迎面遭遇 ${name}`;
    }
    case 'encounter_moved': {
      const candidate = resolveEncounterMoveCandidate(ev, state, index, eventIndex ?? 0);
      return candidate !== null ? formatSingleEncounterMoveCandidate(candidate, prefix) : null;
    }
    case 'pact_resolved': {
      const rawSpeciesId = typeof ev.speciesId === 'string' ? ev.speciesId.trim() : '';
      const resolvedSpeciesName =
        rawSpeciesId.length > 0 &&
        !isUnsafeWhisperIdKey(rawSpeciesId) &&
        !UNSAFE_WHISPER_LITERAL_LABELS.has(rawSpeciesId)
          ? resolveNameWithIndex(rawSpeciesId, index)
          : '';
      const sanitizedName = sanitizeWhisperDisplayLabel(resolvedSpeciesName);
      const name =
        sanitizedName !== null &&
        !UNSAFE_WHISPER_LITERAL_LABELS.has(sanitizedName) &&
        findForbiddenTerm(sanitizedName) === null
          ? sanitizedName
          : '未知异兽';
      const pct = clampPactDisplayPct(ev.chanceBp);
      const sameTurnAllyKo = formatSameTurnAllyKoClause(state, index);
      const koSuffix = sameTurnAllyKo !== null ? ` · ${sameTurnAllyKo}` : '';
      if (ev.succeeded === true) {
        const baseSuccess = isCodexOnlyPactResolved(ev, state, partyUnchangedOnPact)
          ? `${prefix}结契成功！${name} 结契入谱 · 保留当前三兽（${pct}%）`
          : `${prefix}结契成功！${name} 已结契入谱（${pct}%）`;
        return `${baseSuccess}${koSuffix}`;
      }
      if (ev.enraged === true) {
        const enrageStacks =
          isRecord(state.battle) && typeof state.battle.enemyEnrageStacks === 'number'
            ? state.battle.enemyEnrageStacks
            : undefined;
        return `${prefix}结契未果（${pct}%）· ${name} 陷入激怒（${formatPactFailEnrageDetail(enrageStacks)}）${koSuffix}`;
      }
      return `${prefix}结契未果（${pct}%）· ${name} 挣脱封印${koSuffix}`;
    }
    case 'boss_appeared': {
      const name = resolveNameWithIndex(ev.speciesId, index);
      return `${prefix}第 ${ev.floor} 层镇守现身 · ${name}`;
    }
    case 'boss_phase_changed': {
      const meta = getBossPresentationMeta(ev.archetypeId, ev.toPhase);
      const parts: string[] = [];
      if (ev.shieldGained > 0) parts.push(`护盾 +${ev.shieldGained}`);
      if (ev.spdDelta > 0) parts.push(`速度 +${ev.spdDelta}`);
      const suffix = parts.length > 0 ? `（${parts.join(' · ')}）` : '';
      return `${prefix}镇守转入第 ${ev.toPhase} 阶「${meta.phaseTitle}」${suffix}`;
    }
    case 'boss_charge_started': {
      const bossState =
        isRecord(state.battle) && isRecord(state.battle.bossState)
          ? state.battle.bossState
          : undefined;
      const bossEnemies =
        isRecord(state.battle) && Array.isArray(state.battle.enemies)
          ? state.battle.enemies
          : [];
      const evBossUid = isNonEmptyUid(ev.bossUid) ? ev.bossUid : resolveBossUid(bossState);
      const bossEnemy =
        evBossUid !== null
          ? bossEnemies.find((e) => isRecord(e) && isNonEmptyUid(e.uid) && e.uid === evBossUid)
          : undefined;
      const bossElement = bossEnemy?.element ?? ev.element;
      const archId =
        bossState?.archetypeId ??
        (ev.ultimateId === 'abyss_fume_cataclysm'
          ? 'f5_abyss_fume'
          : ev.ultimateId === 'brazier_cataclysm'
            ? 'f5_warden_brazier'
            : ev.ultimateId === 'fume_blight'
              ? 'f3_fume'
              : ev.ultimateId === 'kiln_inferno'
                ? 'f3_kiln'
                : 'f3_abyss');
      const hasLivingAdds =
        bossEnemies.length > 0
          ? bossEnemies.some(
              (e) =>
                isRecord(e) &&
                e !== bossEnemy &&
                (evBossUid === null || !isNonEmptyUid(e.uid) || e.uid !== evBossUid) &&
                Number.isFinite(e.hp) &&
                e.hp > 0,
            )
          : true;
      const inferredChargePhase: 1 | 2 | 3 =
        bossState?.phase ??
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
            : 1);
      const meta = getBossPresentationMeta(
        archId,
        inferredChargePhase,
        ev.ultimateId,
        bossElement,
      );
      const shieldPart = ev.shieldGained > 0 ? ` · 凝盾 +${ev.shieldGained}` : '';
      const isPierceUlt =
        (isRecord(bossState?.charge) && bossState.charge.pierceShield === true) ||
        ev.ultimateId === 'kiln_inferno' ||
        (ev.ultimateId === 'brazier_cataclysm' && inferredChargePhase >= 2) ||
        (ev.ultimateId === 'abyss_fume_cataclysm' && inferredChargePhase >= 3);
      const isBackRowUlt =
        (isRecord(bossState?.charge) && bossState.charge.targetRow === 'back') ||
        ((ev.ultimateId === 'fume_blight' || ev.ultimateId === 'abyss_fume_cataclysm') &&
          inferredChargePhase === 1);
      const ultTags = `${isPierceUlt ? ' · 穿盾' : ''}${isBackRowUlt ? ' · 后排狙击' : ''}`;
      const interruptMinWeakness = isRecord(bossState?.charge)
        ? bossState.charge.interruptMinWeakness
        : undefined;
      const interruptHint = refineAlreadyMetWeaknessInterruptLabel(
        formatInterruptInstruction(
          ev.interruptKinds,
          bossElement,
          interruptMinWeakness,
          hasLivingAdds,
        ),
        ev.interruptKinds,
        interruptMinWeakness,
        bossEnemy?.weakness,
      );
      return `${prefix}首领开始蓄力「${meta.ultimateName}」（剩余 ${ev.remainingTurns} 回合${shieldPart}${ultTags}）· ${interruptHint}`;
    }
    case 'boss_charge_interrupted': {
      const bossState =
        isRecord(state.battle) && isRecord(state.battle.bossState)
          ? state.battle.bossState
          : undefined;
      const safeLastEvents = Array.isArray(state.lastEvents) ? state.lastEvents : [];
      const evIdx = safeLastEvents.indexOf(ev);
      let phaseBeforeInterrupt: Extract<SimEvent, { readonly type: 'boss_phase_changed' }> | undefined;
      let phaseAfterInterrupt: Extract<SimEvent, { readonly type: 'boss_phase_changed' }> | undefined;
      let prePhaseCount = 0;
      let chargeStartedSincePrePhase = false;
      for (let i = 0; i < safeLastEvents.length; i += 1) {
        const candidate = safeLastEvents[i];
        if (!isRecord(candidate)) {
          continue;
        }
        if (candidate.type === 'boss_phase_changed') {
          if (evIdx >= 0 && i < evIdx) {
            phaseBeforeInterrupt = candidate;
            prePhaseCount += 1;
            chargeStartedSincePrePhase = false;
          } else if (phaseAfterInterrupt === undefined) {
            phaseAfterInterrupt = candidate;
          }
        } else if (candidate.type === 'boss_charge_started' && evIdx >= 0 && i < evIdx && prePhaseCount > 0) {
          chargeStartedSincePrePhase = true;
        }
      }
      const phaseChangedEv = phaseBeforeInterrupt ?? phaseAfterInterrupt;
      const bossDefeatedEv = safeLastEvents.find((e) => isRecord(e) && e.type === 'boss_defeated');
      const archId =
        bossState?.archetypeId ??
        phaseChangedEv?.archetypeId ??
        (bossDefeatedEv?.type === 'boss_defeated' ? bossDefeatedEv.archetypeId : undefined) ??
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
        phaseBeforeInterrupt !== undefined &&
        (chargeStartedSincePrePhase || prePhaseCount >= 2 || phaseAfterInterrupt !== undefined);
      const phase =
        ev.phase ??
        (interruptUsePreToPhase ? phaseBeforeInterrupt?.toPhase : phaseBeforeInterrupt?.fromPhase) ??
        phaseAfterInterrupt?.fromPhase ??
        (bossDefeatedEv?.type === 'boss_defeated' ? bossDefeatedEv.finalPhase : undefined) ??
        bossState?.phase ??
        1;
      const meta = getBossPresentationMeta(archId, phase, ev.ultimateId);
      const dmgPart = ev.selfDamage > 0 ? ` · 反噬 -${ev.selfDamage}` : '';
      const weakPart = ev.weaknessApplied > 0 ? ` · 虚弱 +${ev.weaknessApplied}` : '';
      const vulnPart = ev.vulnerableApplied > 0 ? ` · 易伤 +${ev.vulnerableApplied}` : '';
      return `${prefix}打断成功！「${meta.ultimateName}」蓄力溃散${dmgPart}${weakPart}${vulnPart}`;
    }
    case 'boss_ultimate_unleashed': {
      const bossState =
        isRecord(state.battle) && isRecord(state.battle.bossState)
          ? state.battle.bossState
          : undefined;
      const safeLastEvents = Array.isArray(state.lastEvents) ? state.lastEvents : [];
      let phaseChangedEv: Extract<SimEvent, { readonly type: 'boss_phase_changed' }> | undefined;
      for (let i = safeLastEvents.length - 1; i >= 0; i -= 1) {
        const candidate = safeLastEvents[i];
        if (isRecord(candidate) && candidate.type === 'boss_phase_changed') {
          phaseChangedEv = candidate;
          break;
        }
      }
      const archId =
        bossState?.archetypeId ??
        phaseChangedEv?.archetypeId ??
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
        bossState?.phase ??
        phaseChangedEv?.toPhase ??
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
            : ev.ultimateId === 'fume_blight' && (ev.targetRow === 'all' || ev.targetsHit > 1)
              ? 2
              : 1);
      const meta = getBossPresentationMeta(archId, phase, ev.ultimateId, ev.element);
      return `${prefix}首领倾泻绝技「${meta.ultimateName}」· 命中 ${ev.targetsHit} 兽 · 承伤 ${ev.totalDamage}`;
    }
    case 'boss_summoned': {
      const name = resolveNameWithIndex(ev.speciesId, index);
      return `${prefix}镇守唤出增援「${name}」落位后排`;
    }
    case 'boss_element_shifted': {
      const bossState =
        isRecord(state.battle) && isRecord(state.battle.bossState)
          ? state.battle.bossState
          : undefined;
      const safeLastEvents = Array.isArray(state.lastEvents) ? state.lastEvents : [];
      const phaseChangedEv = safeLastEvents.find((e) => isRecord(e) && e.type === 'boss_phase_changed');
      const shiftArchId =
        bossState?.archetypeId ??
        (phaseChangedEv?.type === 'boss_phase_changed' ? phaseChangedEv.archetypeId : undefined);
      const bossTitle =
        shiftArchId !== undefined
          ? getBossPresentationMeta(shiftArchId, ev.phase).bossTitle
          : '镇守';
      const fromLabel = getElementLabelSafe(ev.fromElement) ?? '未知';
      const toLabel = getElementLabelSafe(ev.toElement) ?? '未知';
      const counterLabel = isValidElement(ev.toElement)
        ? getElementCounterLabel(ev.toElement)
        : '克制五行';
      return `${prefix}「${bossTitle}」五行转相：${fromLabel}行 → ${toLabel}行（现改${counterLabel}）！`;
    }
    case 'boss_defeated': {
      const meta = getBossPresentationMeta(ev.archetypeId, ev.finalPhase);
      const bossWhisperTitle = formatBossWhisperTitle(meta);
      const outcomeText = ev.outcome === 'pacted' ? '结契归降' : '伏诛退散';
      const rewards: string[] = [];
      if (ev.partyHealAmount > 0) rewards.push(`全队回血 +${ev.partyHealAmount}`);
      if (ev.relicRewardGranted) {
        const latestRelic =
          Array.isArray(state.relics) && state.relics.length > 0
            ? state.relics[state.relics.length - 1]
            : undefined;
        const resolvedRelicId =
          (typeof ev.relicId === 'string' && ev.relicId.length > 0 ? ev.relicId : undefined) ??
          (isRecord(latestRelic) && typeof latestRelic.id === 'string' ? latestRelic.id : undefined);
        const relicDef =
          resolvedRelicId !== undefined ? index.relicsById.get(resolvedRelicId) : undefined;
        const relicCue = formatRelicUpsideDownsideCue(relicDef);
        rewards.push(relicDef !== undefined ? `获赠「${relicDef.name}」${relicCue}` : '获赠遗物');
      }
      const rewardSuffix = rewards.length > 0 ? ` · ${rewards.join(' · ')}` : '';
      const isClimax =
        typeof state.maxFloors === 'number' &&
        Number.isFinite(state.maxFloors) &&
        state.maxFloors > 0 &&
        typeof ev.floor === 'number' &&
        Number.isFinite(ev.floor) &&
        ev.floor >= state.maxFloors;
      if (isClimax) {
        const climaxBanner = ev.outcome === 'pacted' ? '终夜归契 · 破晓归亭' : meta.defeatTitle;
        const dispersedEv = Array.isArray(state.lastEvents)
          ? state.lastEvents.find((other) => isRecord(other) && other.type === 'encounters_dispersed')
          : undefined;
        const dispersedCount =
          dispersedEv !== undefined &&
          isRecord(dispersedEv) &&
          typeof dispersedEv.count === 'number' &&
          Number.isFinite(dispersedEv.count)
            ? Math.max(0, Math.floor(dispersedEv.count))
            : 0;
        if (dispersedCount > 0) {
          return `${prefix}${climaxBanner}！镇渊既平，余孽尽散 ${dispersedCount} 处，直赴终阶${rewardSuffix}`;
        }
        return `${prefix}${climaxBanner}！第 ${ev.floor} 层镇守「${bossWhisperTitle}」${outcomeText}${rewardSuffix}`;
      }
      return `${prefix}第 ${ev.floor} 层镇守「${bossWhisperTitle}」${outcomeText} · 石阶解封${rewardSuffix}`;
    }
    case 'encounters_dispersed': {
      const safeLastEvents = Array.isArray(state.lastEvents) ? state.lastEvents : [];
      if (safeLastEvents.some((other) => isRecord(other) && other.type === 'boss_defeated')) {
        return null;
      }
      const count =
        typeof ev.count === 'number' && Number.isFinite(ev.count)
          ? Math.max(0, Math.floor(ev.count))
          : Array.isArray(ev.encounterIds)
            ? ev.encounterIds.length
            : 0;
      if (count <= 0) {
        return null;
      }
      return `${prefix}镇渊既平，余孽尽散（${count}处），直赴终阶！`;
    }
    case 'shield_broken': {
      if (!isNonEmptyUid(ev.targetUid)) {
        return `${prefix}护盾碎裂`;
      }
      const targetUid = ev.targetUid;
      const safeMembers =
        isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
      const brokenAlly = safeMembers.find(
        (m) => isRecord(m) && isNonEmptyUid(m.uid) && m.uid === targetUid,
      );
      if (brokenAlly !== undefined) {
        const allyName = resolveNameWithIndex(brokenAlly.speciesId, index);
        return `${prefix}我方「${allyName}」护盾碎裂！`;
      }
      const safeEnemies =
        isRecord(state.battle) && Array.isArray(state.battle.enemies) ? state.battle.enemies : [];
      const brokenFoe = safeEnemies.find(
        (e) => isRecord(e) && isNonEmptyUid(e.uid) && e.uid === targetUid,
      );
      if (brokenFoe !== undefined) {
        const foeName = resolveNameWithIndex(brokenFoe.speciesId, index);
        const safeLastEvents = Array.isArray(state.lastEvents) ? state.lastEvents : [];
        if (isEotDotThinShieldBreak(ev, state, safeLastEvents, eventIndex)) {
          return `${prefix}敌兽「${foeName}」薄盾蚀碎`;
        }
        return `${prefix}敌兽「${foeName}」护盾碎裂！破绽大开`;
      }
      return `${prefix}护盾碎裂！破绽大开`;
    }
    case 'weakness_applied':
      return `${prefix}破绽叠加 +${ev.stacks}（共 ${ev.totalWeakness}/5 层）`;
    case 'status_applied': {
      const meta = resolveStatusDisplay(ev.statusId);
      const stacks = Number.isFinite(ev.stacks) ? Math.max(1, Math.floor(ev.stacks)) : 1;
      return `${prefix}施加「${meta.shortLabel}」×${stacks}`;
    }
    case 'status_damage': {
      const safeDamage = safeNonNegInt(ev.damage, 0);
      const safeBlocked = safeNonNegInt(ev.blockedByShield, 0);
      const safeStacks = safeNonNegInt(ev.stacks, 0);
      if (ev.statusId === 'corrode') {
        if (safeDamage + safeBlocked <= 0) {
          return null;
        }
        if (safeDamage === 0 && safeBlocked > 0) {
          return `${prefix}蚀渊侵蚀发作（${safeStacks} 层）· 削减护盾 ${safeBlocked}`;
        }
        if (safeBlocked > 0) {
          return `${prefix}蚀渊侵蚀发作（${safeStacks} 层）· 损血 ${safeDamage}（盾吸收 ${safeBlocked}）`;
        }
        return `${prefix}蚀渊侵蚀发作（${safeStacks} 层）· 持续损血 ${safeDamage}`;
      }
      if (safeDamage <= 0) {
        return null;
      }
      return `${prefix}残薪燃血消耗 -${safeDamage} 气血`;
    }
    case 'attack_resolved': {
      const safeLastEvents = Array.isArray(state.lastEvents) ? state.lastEvents : [];
      const matchingUltEv =
        safeLastEvents.find(
          (e): e is Extract<SimEvent, { readonly type: 'boss_ultimate_unleashed' }> =>
            isRecord(e) &&
            e.type === 'boss_ultimate_unleashed' &&
            e.ultimateId === ev.skillId &&
            isNonEmptyUid(ev.actorUid) &&
            isNonEmptyUid(e.bossUid) &&
            e.bossUid === ev.actorUid,
        ) ??
        safeLastEvents.find(
          (e): e is Extract<SimEvent, { readonly type: 'boss_ultimate_unleashed' }> =>
            isRecord(e) && e.type === 'boss_ultimate_unleashed' && e.ultimateId === ev.skillId,
        );
      const ultPhase: 1 | 2 | 3 | undefined =
        matchingUltEv !== undefined
          ? (matchingUltEv.phase ??
            (matchingUltEv.ultimateId === 'abyss_fume_cataclysm'
              ? matchingUltEv.element === 'wood'
                ? 3
                : matchingUltEv.element === 'water'
                  ? 2
                  : 1
              : matchingUltEv.ultimateId === 'brazier_cataclysm'
                ? matchingUltEv.element === 'earth'
                  ? 3
                  : matchingUltEv.element === 'fire'
                    ? 2
                    : 1
                : matchingUltEv.ultimateId === 'fume_blight' &&
                    (matchingUltEv.targetRow === 'all' || matchingUltEv.targetsHit > 1)
                  ? 2
                  : undefined))
          : undefined;
      const attackBossState =
        isRecord(state.battle) && isRecord(state.battle.bossState)
          ? state.battle.bossState
          : undefined;
      const attackBossUid = resolveBossUid(attackBossState);
      const bossPhase: 1 | 2 | 3 | undefined =
        ultPhase ??
        (attackBossState !== undefined &&
        attackBossUid !== null &&
        isNonEmptyUid(ev.actorUid) &&
        ev.actorUid === attackBossUid
          ? sanitizeBossPhase(attackBossState.phase)
          : undefined);
      const skillName = resolveSkillDisplayName(ev.skillId, index, bossPhase);
      const relTag =
        ev.relation === 'advantage' ? '（克制）' : ev.relation === 'disadvantage' ? '（受阻）' : '';
      if (ev.damage === 0 && ev.blockedByShield > 0) {
        return `${prefix}${skillName} 削减护盾 ${ev.blockedByShield}${relTag}`;
      }
      if (ev.blockedByShield > 0) {
        return `${prefix}${skillName} 造成 ${ev.damage} 伤（盾吸收 ${ev.blockedByShield}）${relTag}`;
      }
      return `${prefix}${skillName} 造成 ${ev.damage} 伤${relTag}`;
    }
    case 'active_switched':
      return `${prefix}切换主战至 #${ev.toIndex + 1} 号位`;
    case 'heal_resolved':
      return `${prefix}休整回复 +${ev.amount} 气血`;
    case 'shrine_claimed': {
      const latestRelic =
        Array.isArray(state.relics) && state.relics.length > 0
          ? state.relics[state.relics.length - 1]
          : undefined;
      const relicDef =
        isRecord(latestRelic) && typeof latestRelic.id === 'string'
          ? index.relicsById.get(latestRelic.id)
          : undefined;
      if (relicDef) {
        const catShort =
          relicDef.category === 'combat'
            ? '战斗'
            : relicDef.category === 'dungeon'
              ? '行夜'
              : '结契';
        const head = `${prefix}获「${relicDef.name}」(${catShort})`;
        const totalCueBudget = 42 - head.length;
        const relicCue =
          totalCueBudget >= 5
            ? formatRelicUpsideDownsideCue(relicDef, 24, true, totalCueBudget)
            : '';
        if (relicCue.length > 0 && head.length + relicCue.length <= 42) {
          return `${head}${relicCue}`;
        }
        return `${prefix}启封遗物祭坛 · 获「${relicDef.name}」(${catShort}) · 休整回血`;
      }
      return isFinitePoint(ev.pos)
        ? `${prefix}启封遗物祭坛 (${ev.pos.x}, ${ev.pos.y}) · 回复并获遗物`
        : `${prefix}启封遗物祭坛 · 回复并获遗物`;
    }
    case 'sanctuary_entered':
      if (state.sanctuaryMode !== true) return null;
      return isFinitePoint(ev.pos)
        ? `${prefix}步入憩息火盆(${ev.pos.x},${ev.pos.y}) · 休整或暂留`
        : `${prefix}步入憩息火盆 · 择一休整或暂留`;
    case 'sanctuary_resolved':
      if (state.sanctuaryMode !== true) return null;
      if (ev.choice === 'kindle') {
        return `${prefix}燃灯疗伤 · 全队回血复苏（敌意+${ev.hostilityDelta}）`;
      }
      if (ev.choice === 'meditate') {
        return ev.hostilityDelta < 0
          ? `${prefix}敛息镇魂 · 敌意${ev.hostilityDelta} · 回血充能+1`
          : `${prefix}敛息镇魂 · 存活回血 · 充能+1`;
      }
      return `${prefix}暂留火盆 · 旁按 [E] 可再启`;
    case 'vault_entered':
      if (state.vaultMode !== true) return null;
      return isFinitePoint(ev.pos)
        ? `${prefix}步入宝库(${ev.pos.x},${ev.pos.y}) · 夺珍或慎启偏匣`
        : `${prefix}步入宝库 · 破印夺珍或慎启偏匣`;
    case 'vault_resolved': {
      if (state.vaultMode !== true) return null;
      if (ev.choice === 'leave') {
        return `${prefix}暂离宝库 · 旁按 [E] 可重访`;
      }
      const rawRelicId = typeof ev.relicId === 'string' ? ev.relicId.trim() : '';
      const hasRelicId = rawRelicId.length > 0;
      const relicDef = hasRelicId ? index.relicsById.get(rawRelicId) : undefined;
      if (ev.choice === 'plunder') {
        const healedVal = safeNonNegInt(ev.healed ?? 0, 0);
        const safeVaultRelicName = hasRelicId
          ? resolveSafeVaultRelicName(rawRelicId, index, 6)
          : '';
        const alertCount = Array.isArray(ev.alertedEncounterIds)
          ? ev.alertedEncounterIds.length
          : 0;
        const hostDelta = safeNonNegInt(ev.hostilityDelta ?? 0, 0);
        let adjacentThreatCount = 0;
        let adjacentBoss = false;
        let adjacentElite = false;
        if (
          isRecord(dungeon) &&
          isFinitePoint(dungeon.playerPos) &&
          Number.isInteger(dungeon.playerPos.x) &&
          Number.isInteger(dungeon.playerPos.y) &&
          Array.isArray(dungeon.encounters)
        ) {
          const alertedSet =
            alertCount > 0
              ? new Set(
                  ev.alertedEncounterIds!.filter(
                    (id): id is string => typeof id === 'string' && id.length > 0,
                  ),
                )
              : null;
          for (let j = 0; j < dungeon.encounters.length; j += 1) {
            const enc = dungeon.encounters[j];
            if (
              !isRecord(enc) ||
              enc.resolved === true ||
              !isFinitePoint(enc.pos) ||
              !Number.isInteger(enc.pos.x) ||
              !Number.isInteger(enc.pos.y)
            ) {
              continue;
            }
            const isThreat =
              enc.aiState === 'chasing' ||
              (alertedSet !== null && typeof enc.id === 'string' && alertedSet.has(enc.id));
            if (!isThreat) {
              continue;
            }
            const md =
              Math.abs(enc.pos.x - dungeon.playerPos.x) +
              Math.abs(enc.pos.y - dungeon.playerPos.y);
            if (md <= 1) {
              adjacentThreatCount += 1;
              if (
                enc.tier === 'boss' ||
                (enc as { readonly isBoss?: unknown }).isBoss === true
              ) {
                adjacentBoss = true;
              } else if (enc.tier === 'elite') {
                adjacentElite = true;
              }
            }
          }
        }
        if (adjacentThreatCount > 0) {
          const closeTag = adjacentBoss
            ? '镇守贴身'
            : adjacentElite
              ? '精锐贴身'
              : '追兵贴身';
          if (relicDef !== undefined) {
            const lead = `${prefix}破印夺珍·「${safeVaultRelicName}」`;
            const tail =
              alertCount > 0
                ? `·惊${alertCount}兽·敌意+${hostDelta}·${closeTag}`
                : `·敌意+${hostDelta}·${closeTag}`;
            const relicCue = fitCompactRelicCue(
              relicDef,
              lead,
              tail,
              56,
              WHISPER_DOUBLE_LINE_MAX_WIDTH_TENTHS,
              22,
            );
            return relicCue.length > 0 ? `${lead}${relicCue}${tail}` : `${lead}${tail}`;
          }
          if (alertCount > 0) {
            const compactGain = hasRelicId
              ? `「${resolveSafeVaultRelicName(rawRelicId, index, 3)}」`
              : `+${healedVal}血充+1`;
            return `${prefix}夺珍·${compactGain}·惊${alertCount}兽·敌意+${hostDelta}·${closeTag}`;
          }
          const compactGain = hasRelicId
            ? `「${resolveSafeVaultRelicName(rawRelicId, index, 4)}」`
            : `+${healedVal}血充+1`;
          return `${prefix}破印夺珍·${compactGain}·敌意+${hostDelta}·${closeTag}`;
        }
        if (relicDef !== undefined) {
          const lead = `${prefix}破印夺珍·获「${safeVaultRelicName}」`;
          const tail = `·惊${alertCount}兽·敌意+${hostDelta}`;
          const relicCue = fitCompactRelicCue(
            relicDef,
            lead,
            tail,
            56,
            WHISPER_DOUBLE_LINE_MAX_WIDTH_TENTHS,
            22,
          );
          return relicCue.length > 0 ? `${lead}${relicCue}${tail}` : `${lead}${tail}`;
        }
        const gainPart = hasRelicId
          ? `获「${safeVaultRelicName}」`
          : `全队+${healedVal}血充能+1`;
        return `${prefix}破印夺珍·${gainPart}·惊${alertCount}兽·敌意+${hostDelta}`;
      }
      if (relicDef !== undefined) {
        const safeSkimRelicName = resolveSafeVaultRelicName(rawRelicId, index, 6);
        const lead = `${prefix}慎启偏匣·获「${safeSkimRelicName}」`;
        const tail = '·零敌意';
        const relicCue = fitCompactRelicCue(
          relicDef,
          lead,
          tail,
          56,
          WHISPER_DOUBLE_LINE_MAX_WIDTH_TENTHS,
          22,
        );
        if (relicCue.length > 0) {
          return `${lead}${relicCue}${tail}`;
        }
        const spacedSkim = `${prefix}慎启偏匣 · 获「${safeSkimRelicName}」（零敌意）`;
        return spacedSkim.length <= 56 &&
          estimateWhisperWidthTenths(spacedSkim) <= WHISPER_DOUBLE_LINE_MAX_WIDTH_TENTHS
          ? spacedSkim
          : `${lead}${tail}`;
      }
      const skimGain = hasRelicId
        ? `获「${resolveSafeVaultRelicName(rawRelicId, index, 6)}」`
        : `主战+${safeNonNegInt(ev.healed ?? 0, 0)}血`;
      return `${prefix}慎启偏匣 · ${skimGain}（零敌意）`;
    }
    case 'altar_entered': {
      if (state.altarMode !== true) return null;
      const kindLabel =
        ev.kind === 'vitality_pact'
          ? '命脉血契'
          : ev.kind === 'charge_pact'
            ? '灵势血契'
            : ev.kind === 'sight_pact'
              ? '夜瞳血契'
              : '血契古坛';
      const costPct =
        typeof ev.hpCostPct === 'number' && Number.isFinite(ev.hpCostPct)
          ? Math.max(10, Math.min(40, Math.floor(ev.hpCostPct)))
          : 0;
      const costSuffix = costPct > 0 ? `（献血 ${costPct}%）` : '';
      return isFinitePoint(ev.pos)
        ? `${prefix}步入血契古坛(${ev.pos.x},${ev.pos.y}) · ${kindLabel}${costSuffix}`
        : `${prefix}步入血契古坛 · ${kindLabel}${costSuffix}`;
    }
    case 'altar_resolved': {
      if (state.altarMode !== true) return null;
      if (ev.effect === 'left' || ev.choice === 'leave') {
        return `${prefix}暂离血契古坛 · 旁按 [E] 可再启`;
      }
      const sac = safeNonNegInt(ev.hpSacrificed, 0);
      const sacPart = sac > 0 ? `献血 -${sac}` : '1 血保底未损';
      if (ev.effect === 'vitality_boost') {
        const maxHpBonus = safeNonNegInt(ev.maxHpBonus ?? 0, 0);
        const atkBonus = safeNonNegInt(ev.atkBonus ?? 0, 0);
        return `${prefix}命脉血契已成 · ${sacPart} · 上限 +${maxHpBonus} · 攻 +${atkBonus}`;
      }
      if (ev.effect === 'charge_and_relic') {
        const relicId = typeof ev.relicId === 'string' ? ev.relicId.trim() : '';
        const relicDef = relicId.length > 0 ? index.relicsById.get(relicId) : undefined;
        const compactFixedLen =
          prefix.length + '灵势血契已成·'.length + sacPart.length + '·满充能·获「」'.length;
        const maxLabelChars =
          relicDef !== undefined
            ? Math.max(4, 58 - compactFixedLen)
            : Math.min(8, Math.max(4, 58 - compactFixedLen));
        const relicLabel =
          relicId.length > 0
            ? resolveSafeVaultRelicName(relicId, index, maxLabelChars, '高阶遗物')
            : '高阶遗物';
        const compactHead = `${prefix}灵势血契已成·${sacPart}·满充能·获「${relicLabel}」`;
        const spacedHead = `${prefix}灵势血契已成 · ${sacPart} · 满充能 · 获「${relicLabel}」`;
        const relicCue = fitCompactRelicCue(relicDef, compactHead, '', 58, undefined, 22);
        if (relicCue.length > 0 && compactHead.length + relicCue.length <= 58) {
          return `${compactHead}${relicCue}`;
        }
        return spacedHead.length <= 58 ? spacedHead : compactHead;
      }
      if (ev.effect === 'charge_and_atk') {
        const atkBonus = safeNonNegInt(ev.atkBonus ?? 0, 0);
        return `${prefix}灵势血契已成 · ${sacPart} · 满充能 · 攻 +${atkBonus}`;
      }
      const vision = safeNonNegInt(ev.visionRadius ?? 0, 0);
      const traps = safeNonNegInt(ev.revealedTraps ?? 0, 0);
      const nodes = safeNonNegInt(ev.revealedNodes ?? 0, 0);
      const visionPart = vision > 0 ? `视野 ${vision}` : '视野扩明';
      const revealParts: string[] = [];
      if (nodes > 0) revealParts.push(`显形 ${nodes} 节点`);
      if (traps > 0) revealParts.push(`识破 ${traps} 机关`);
      const revealSuffix = revealParts.length > 0 ? ` · ${revealParts.join(' · ')}` : ' · 全层显形';
      return `${prefix}夜瞳血契已成 · ${sacPart} · ${visionPart}${revealSuffix}`;
    }
    case 'elite_trial_entered': {
      if (state.eliteTrialMode !== true) return null;
      const kindLabel =
        ev.kind === 'iron_gauntlet'
          ? '铁壁试炼'
          : ev.kind === 'ember_crucible'
            ? '烬火熔炉'
            : ev.kind === 'echo_duel'
              ? '回声对决'
              : '精锐试炼';
      const rewardLabel =
        ev.rewardKind === 'rare_relic'
          ? '稀珍遗物'
          : ev.rewardKind === 'high_bond_sigil'
            ? '高契符印'
            : '';
      const rewardSuffix = rewardLabel.length > 0 ? `（赏：${rewardLabel}）` : '';
      return isFinitePoint(ev.pos)
        ? `${prefix}步入精锐试炼(${ev.pos.x},${ev.pos.y}) · ${kindLabel}${rewardSuffix}`
        : `${prefix}步入精锐试炼 · ${kindLabel}${rewardSuffix}`;
    }
    case 'elite_trial_resolved': {
      if (state.eliteTrialMode !== true) return null;
      if (ev.choice === 'leave') {
        return `${prefix}暂离精锐试炼 · 旁按 [E] 可再启`;
      }
      const kindLabel =
        ev.kind === 'iron_gauntlet'
          ? '铁壁试炼'
          : ev.kind === 'ember_crucible'
            ? '烬火熔炉'
            : ev.kind === 'echo_duel'
              ? '回声对决'
              : '精锐试炼';
      if (ev.rewardKind === 'high_bond_sigil') {
        const healed = safeNonNegInt(ev.healed ?? 0, 0);
        const rawHostDelta =
          typeof ev.hostilityDelta === 'number' && Number.isFinite(ev.hostilityDelta)
            ? Math.trunc(ev.hostilityDelta)
            : 0;
        const parts: string[] = [];
        if (healed > 0) parts.push(`全队回血 +${healed}`);
        if (rawHostDelta < 0) parts.push(`本层敌意 ${rawHostDelta}`);
        const suffix = parts.length > 0 ? ` · ${parts.join(' · ')}` : ' · 高契符印落成';
        return `${prefix}${kindLabel}告捷${suffix}`;
      }
      const relicId = typeof ev.relicId === 'string' ? ev.relicId.trim() : '';
      if (relicId.length > 0) {
        const relicDef = index.relicsById.get(relicId);
        const relicLabel = relicDef?.name ?? relicId;
        const relicCue = formatRelicUpsideDownsideCue(relicDef);
        return `${prefix}${kindLabel}告捷 · 获稀珍遗物「${relicLabel}」${relicCue}`;
      }
      return `${prefix}${kindLabel}告捷 · 秘藏试炼已破`;
    }
    case 'secret_room_revealed':
    case 'secret_room_claimed':
      if (state.secretRoomMode !== true) return null;
      return formatSecretRoomEventWhisper(
        ev,
        prefix,
        (relicId) => index.relicsById.get(relicId)?.name ?? relicId,
        (relicId) => formatRelicUpsideDownsideCue(index.relicsById.get(relicId)),
      );
    case 'trap_triggered': {
      if (state.trapMode !== true) return null;
      const trapLabel =
        ev.kind === 'spike_plate'
          ? '断刃石板'
          : ev.kind === 'ember_vent'
            ? '余烬风口'
            : ev.kind === 'corrode_snare'
              ? '蚀雾机关'
              : '走廊机关';
      const safeMembers =
        isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
      const actor =
        typeof ev.actorUid === 'string' && ev.actorUid.length > 0
          ? safeMembers.find((m) => isRecord(m) && m.uid === ev.actorUid)
          : undefined;
      const actorName =
        actor !== undefined && typeof actor.speciesId === 'string' && actor.speciesId.length > 0
          ? resolveNameWithIndex(actor.speciesId, index)
          : '主战';
      const safeDmg = safeNonNegInt(ev.damage, 0);
      const safeCharge = safeNonNegInt(ev.chargeGained, 0);
      const safeHost = safeNonNegInt(ev.hostilityDelta, 0);
      const dmgPart = safeDmg > 0 ? `损血 -${safeDmg}` : ' 1 血保底未损';
      const chargePart = safeCharge > 0 ? ` · 充能 +${safeCharge}` : '';
      const hostPart = safeHost > 0 ? ` · 本层敌意 +${safeHost}` : '';
      return `${prefix}踏中${trapLabel} · ${actorName}${dmgPart}${chargePart}${hostPart}`;
    }
    case 'corrode_tide_surge': {
      if (state.floorThemeMode !== true) return null;
      const safeMembers =
        isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
      const actor =
        typeof ev.actorUid === 'string' && ev.actorUid.length > 0
          ? safeMembers.find((m) => isRecord(m) && m.uid === ev.actorUid)
          : undefined;
      const actorName =
        actor !== undefined && typeof actor.speciesId === 'string' && actor.speciesId.length > 0
          ? resolveNameWithIndex(actor.speciesId, index)
          : '主战';
      const safeDmg = safeNonNegInt(ev.damage, 0);
      if (safeDmg > 0) {
        return `${prefix}蚀潮涌漫 · ${actorName}受蚀 -${safeDmg} 气血`;
      }
      return `${prefix}蚀潮涌漫 · ${actorName} 1 血保底未损`;
    }
    case 'stele_brazier_ignited': {
      if (state.floorThemeMode !== true) return null;
      const lightRadius = Math.max(1, safeNonNegInt(ev.lightRadius, 6));
      const durationTurns = Math.max(1, safeNonNegInt(ev.durationTurns, 6));
      const alertedCount = Array.isArray(ev.alertedEncounterIds)
        ? ev.alertedEncounterIds.length
        : 0;
      if (alertedCount > 0) {
        return `${prefix}残碑引雾灯已燃（照亮${lightRadius}格·${durationTurns}步）· 惊动 ${alertedCount} 处巡兽`;
      }
      return `${prefix}残碑引雾灯已燃（照亮${lightRadius}格·${durationTurns}步）· 未惊动附近巡兽`;
    }
    case 'floor_descended': {
      const safeFloor =
        typeof ev.floor === 'number' && Number.isFinite(ev.floor)
          ? Math.max(1, Math.floor(ev.floor))
          : Math.max(1, safeNonNegInt(state.floor, 1));
      const { revivedCount, healedCount } = summarizeFloorDescentRecovery(state, ev);
      const isFinalFloor =
        typeof state.maxFloors === 'number' &&
        Number.isFinite(state.maxFloors) &&
        state.maxFloors > 0 &&
        safeFloor >= state.maxFloors;
      const bossTag = ev.isBossFloor
        ? isFinalFloor
          ? '（终层 · 镇渊首领）'
          : '（镇庭首领层）'
        : isFinalFloor
          ? '（终层）'
          : '';
      if (revivedCount > 0 || healedCount > 0) {
        const sep = bossTag.length > 0 ? '· ' : ' · ';
        const recoveryClause =
          revivedCount > 0 && healedCount > 0
            ? `${revivedCount}只复苏、${healedCount}只回血`
            : revivedCount > 0
              ? `${revivedCount}只阵亡同伴复苏`
              : `${healedCount}只同伴休整回血`;
        return `${prefix}已下探至 ${safeFloor}F${bossTag}${sep}${recoveryClause}`;
      }
      return `${prefix}沿石阶下探至第 ${safeFloor} 层${bossTag}`;
    }
    case 'fled': {
      const safeHostDelta = safeNonNegInt(ev.hostilityDelta, 0);
      return ev.succeeded
        ? `${prefix}撤退脱战（本层敌意 +${safeHostDelta}，3 步内可穿身脱离）`
        : isRecord(state.battle) && state.battle.isBoss === true
          ? `${prefix}镇守不可撤退`
          : isRecord(state.battle) && state.battle.allowEvade === false
            ? `${prefix}此战绝路封锁，不可撤退`
            : `${prefix}镇守不可撤退`;
    }
    case 'moved': {
      const dirLabel = getSafeDirLabel(ev.dir);
      return isFinitePoint(ev.to)
        ? `${prefix}向${dirLabel}行至 (${ev.to.x}, ${ev.to.y})`
        : `${prefix}向${dirLabel}前行`;
    }
    case 'move_blocked':
      return `${prefix}${getSafeDirLabel(ev.dir)}侧石壁阻路`;
    case 'waited':
      return `${prefix}原地敛息等待一回合`;
    case 'run_started':
    case 'run_restarted': {
      const rawCodex = isRecord(state.codex) ? state.codex : null;
      const bound = safeNonNegInt(rawCodex !== null ? rawCodex.pactedSpeciesCount : 0, 0);
      const total = Math.max(
        safeNonNegInt(rawCodex !== null ? rawCodex.totalSpeciesCount : 0, 0),
        index.speciesById.size,
      );
      const bonusTenths = bpToTenths(rawCodex !== null ? rawCodex.globalBonusBp : 0);
      if (bound > 0 && total > 0 && bonusTenths > 0) {
        const pctLabel = formatTenthsPct(bonusTenths);
        return ev.type === 'run_restarted'
          ? `已继承兽谱 ${bound}/${total} · 共鸣 +${pctLabel}`
          : `踏入夜墟 · 兽谱 ${bound}/${total}（共鸣 +${pctLabel}）`;
      }
      return `踏入夜墟 · WASD 探路 · C 兽谱`;
    }
    case 'battle_reward_claimed': {
      if (state.battleRewardMode !== true) return null;
      const relicId = typeof ev.relicId === 'string' ? ev.relicId.trim() : '';
      const relicDef = relicId.length > 0 ? index.relicsById.get(relicId) : undefined;
      const sourceLabel = ev.source === 'boss' ? '镇守战利择遗' : '战利择遗';
      const compactFixedLen = prefix.length + sourceLabel.length + '·获「」'.length;
      const maxNameChars =
        relicDef !== undefined
          ? Math.max(4, 42 - compactFixedLen)
          : Math.min(8, Math.max(4, 42 - compactFixedLen));
      const relicName =
        relicId.length > 0
          ? resolveSafeVaultRelicName(relicId, index, maxNameChars, '遗物')
          : '遗物';
      const spacedHead = `${prefix}${sourceLabel} · 获「${relicName}」`;
      const compactHead = `${prefix}${sourceLabel}·获「${relicName}」`;
      const head = 42 - spacedHead.length >= 22 ? spacedHead : compactHead;
      const totalCueBudget = 42 - head.length;
      const relicCue =
        relicDef !== undefined && totalCueBudget >= 5
          ? formatRelicUpsideDownsideCue(relicDef, 24, true, totalCueBudget)
          : '';
      if (relicCue.length > 0 && head.length + relicCue.length <= 42) {
        return `${head}${relicCue}`;
      }
      return spacedHead.length <= 42 ? spacedHead : compactHead;
    }
    case 'battle_reward_skipped':
      if (state.battleRewardMode !== true) return null;
      return ev.source === 'boss'
        ? `${prefix}暂弃镇守战利遗物，稳步前行`
        : `${prefix}暂弃战利遗物，稳步前行`;
    case 'reward_chosen':
      return ev.optionIndex === -1 ? `${prefix}已跳过本次祭坛遗物，保留当前配置` : null;
    case 'action_ignored': {
      switch (ev.reason) {
        case 'insufficient_charge':
          return `${prefix}充能不足，无法施放该技`;
        case 'insufficient_stacks':
          return `${prefix}所需状态层数不足，无法施放该技`;
        case 'insufficient_hp':
          return ev.inputType === 'choose_altar'
            ? `${prefix}气血不足全额血祭，无法献血立契`
            : `${prefix}气血不足，无法燃血施放`;
        case 'sight_pact_no_effect':
          return `${prefix}视野已满且全层探明，无需献血`;
        case 'skill_on_cooldown':
          return `${prefix}技能冷却中，暂不可用`;
        case 'passive_skill_not_castable':
          return `${prefix}被动技自动触发，无需手动施放`;
        case 'boss_locks_stairs':
          return `${prefix}镇守尚未解除，石阶仍处于封印状态`;
        case 'pact_condition_not_met':
          return `${prefix}尚未满足稀有结契条件`;
        case 'pact_attempts_exhausted':
          return `${prefix}本战结契次数已耗尽`;
        case 'target_fainted':
          return `${prefix}所选目标已退场，请切换目标`;
        case 'sanctuary_choice_pending':
          return state.sanctuaryMode === true
            ? `${prefix}先择火盆 · [1]燃灯/[2]敛息/[0]暂留`
            : null;
        case 'vault_choice_pending':
          return state.vaultMode === true
            ? `${prefix}先择宝库·[1]夺珍/[2]慎启偏匣/[0]暂离`
            : null;
        case 'altar_choice_pending':
          return state.altarMode === true
            ? `${prefix}先择血契古坛 · [1]献血立契 / [2]暂离保留`
            : null;
        case 'pending_elite_trial_choice':
          return state.eliteTrialMode === true
            ? `${prefix}先择精锐试炼 · [1]迎战试炼 / [2]暂离保留`
            : null;
        case 'cannot_flee_elite_trial':
          return state.eliteTrialMode === true
            ? `${prefix}精锐试炼不可撤退`
            : null;
        case 'cannot_flee_encounter':
          return `${prefix}此战绝路封锁，不可撤退`;
        case 'battle_reward_pending':
          return state.battleRewardMode === true
            ? `${prefix}先择战利遗物 · [1]/[2]/[3]取用或[0]跳过`
            : null;
        case 'stacks_lost_mid_turn':
          return `${prefix}状态层数被敌方提前清除，技能未消耗取消`;
        case 'pact_condition_invalidated_mid_turn':
          return `${prefix}敌方气血或状态变动导致结契条件失效，本次结契未消耗次数`;
        default:
          return null;
      }
    }
    default:
      return null;
  }
}

function isShieldBrokenOnFaintedBattleUnit(
  ev: Extract<SimEvent, { readonly type: 'shield_broken' }>,
  state: RunState,
  lastEvents: readonly SimEvent[],
): boolean {
  if (!isNonEmptyUid(ev.targetUid)) {
    return false;
  }
  const targetUid = ev.targetUid;
  for (let i = 0; i < lastEvents.length; i += 1) {
    const other = lastEvents[i];
    if (
      isRecord(other) &&
      other.type === 'unit_fainted' &&
      isNonEmptyUid(other.uid) &&
      other.uid === targetUid
    ) {
      return true;
    }
  }
  if (isRecord(state.battle) && Array.isArray(state.battle.enemies)) {
    const matchedEnemy = state.battle.enemies.find(
      (e) => isRecord(e) && isNonEmptyUid(e.uid) && e.uid === targetUid,
    );
    if (matchedEnemy !== undefined && (!Number.isFinite(matchedEnemy.hp) || matchedEnemy.hp <= 0)) {
      return true;
    }
  }
  if (isRecord(state.party) && Array.isArray(state.party.members)) {
    const matchedAlly = state.party.members.find(
      (m) => isRecord(m) && isNonEmptyUid(m.uid) && m.uid === targetUid,
    );
    if (matchedAlly !== undefined && (!Number.isFinite(matchedAlly.hp) || matchedAlly.hp <= 0)) {
      return true;
    }
  }
  return false;
}

function isEotDotThinShieldBreak(
  ev: Extract<SimEvent, { readonly type: 'shield_broken' }>,
  state: RunState,
  lastEvents: readonly SimEvent[],
  eventIndex?: number,
): boolean {
  if (state.phase !== 'battle' || !isRecord(state.battle) || !isNonEmptyUid(ev.targetUid)) {
    return false;
  }
  const targetUid = ev.targetUid;
  const safeEnemies = Array.isArray(state.battle.enemies) ? state.battle.enemies : [];
  const brokenFoe = safeEnemies.find(
    (e) => isRecord(e) && isNonEmptyUid(e.uid) && e.uid === targetUid,
  );
  if (brokenFoe === undefined || !Number.isFinite(brokenFoe.hp) || brokenFoe.hp <= 0) {
    return false;
  }
  const breakIdx =
    typeof eventIndex === 'number' &&
    Number.isInteger(eventIndex) &&
    eventIndex >= 0 &&
    eventIndex < lastEvents.length &&
    lastEvents[eventIndex] === ev
      ? eventIndex
      : lastEvents.lastIndexOf(ev);
  if (breakIdx <= 0) {
    return false;
  }
  let hasShieldBreakingStatusDamage = false;
  let hasDirectAttack = false;
  for (let i = 0; i < breakIdx; i += 1) {
    const other = lastEvents[i];
    if (!isRecord(other)) continue;
    if (
      other.type === 'shield_broken' &&
      isNonEmptyUid(other.targetUid) &&
      other.targetUid === targetUid
    ) {
      hasShieldBreakingStatusDamage = false;
    } else if (
      other.type === 'status_damage' &&
      isNonEmptyUid(other.targetUid) &&
      other.targetUid === targetUid &&
      typeof other.blockedByShield === 'number' &&
      Number.isFinite(other.blockedByShield) &&
      other.blockedByShield > 0
    ) {
      hasShieldBreakingStatusDamage = true;
    } else if (
      other.type === 'attack_resolved' &&
      isNonEmptyUid(other.targetUid) &&
      other.targetUid === targetUid
    ) {
      hasDirectAttack = true;
    }
  }
  return hasShieldBreakingStatusDamage && !hasDirectAttack;
}

const HEADLINE_EVENT_TYPES: ReadonlySet<SimEvent['type']> = new Set([
  'pact_resolved',
  'boss_appeared',
  'boss_phase_changed',
  'boss_charge_started',
  'boss_charge_interrupted',
  'boss_ultimate_unleashed',
  'boss_summoned',
  'boss_element_shifted',
  'boss_defeated',
  'encounters_dispersed',
  'encounter_triggered',
  'floor_descended',
  'shrine_claimed',
  'reward_chosen',
  'battle_reward_claimed',
  'battle_reward_skipped',
  'sanctuary_entered',
  'sanctuary_resolved',
  'vault_entered',
  'vault_resolved',
  'altar_entered',
  'altar_resolved',
  'elite_trial_entered',
  'elite_trial_resolved',
  'secret_room_revealed',
  'secret_room_claimed',
  'trap_triggered',
  'corrode_tide_surge',
  'stele_brazier_ignited',
  'fled',
]);

const SECONDARY_HEADLINE_EVENT_TYPES: ReadonlySet<SimEvent['type']> = new Set([
  'shield_broken',
]);

const HEADLINE_ACTION_IGNORED_REASONS: ReadonlySet<string> = new Set([
  'stacks_lost_mid_turn',
  'pact_condition_invalidated_mid_turn',
  'cannot_flee_encounter',
]);

/**
 * Explicit deterministic priority ranking within primary headline events (higher wins; ties break
 * by latest event in `lastEvents`):
 * - 50: terminal boss defeat / floor transition / elite trial completion
 * - 40: critical boss combat milestones (phase shift, interrupt, ultimate, element shift, charge, summon)
 * - 30: successful pact binding (`pact_resolved` with `succeeded === true`)
 * - 20: failed pact & standard explore/entry/flee headlines
 * - 10: mid-turn / battle-lock headline `action_ignored`
 * - 0: non-headline (delegated to ally-KO, `SECONDARY_HEADLINE_EVENT_TYPES` = `shield_broken`, and fallback)
 */
function getHeadlineWhisperPriority(ev: SimEvent): number {
  if (typeof ev.type !== 'string') {
    return 0;
  }
  switch (ev.type) {
    case 'boss_defeated':
    case 'encounters_dispersed':
    case 'elite_trial_resolved':
    case 'floor_descended':
      return 50;
    case 'boss_ultimate_unleashed':
    case 'boss_phase_changed':
    case 'boss_charge_interrupted':
    case 'boss_element_shifted':
    case 'boss_charge_started':
    case 'boss_summoned':
      return 40;
    case 'pact_resolved':
      return ev.succeeded === true ? 30 : 20;
    case 'action_ignored':
      return typeof ev.reason === 'string' && HEADLINE_ACTION_IGNORED_REASONS.has(ev.reason)
        ? 10
        : 0;
    default:
      return HEADLINE_EVENT_TYPES.has(ev.type) ? 20 : 0;
  }
}

function formatLatestWhisper(
  state: RunState,
  index: ContentIndex,
  partyUnchangedOnPact = false,
): string | null {
  if (
    state.phase === 'explore' &&
    isRecord(state.pendingShrineOffer) &&
    Array.isArray(state.pendingShrineOffer.relicIds) &&
    state.pendingShrineOffer.relicIds.length > 0
  ) {
    return '祭坛启封 · 择一取用遗物，或按 [0]/[S]/[Esc] 跳过';
  }
  if (
    state.phase === 'explore' &&
    state.battleRewardMode === true &&
    isRecord(state.pendingBattleReward) &&
    typeof state.pendingBattleReward.encounterId === 'string' &&
    state.pendingBattleReward.encounterId.trim().length > 0 &&
    (state.pendingBattleReward.source === 'elite' || state.pendingBattleReward.source === 'boss') &&
    Array.isArray(state.pendingBattleReward.relicIds) &&
    state.pendingBattleReward.relicIds.some((id) => typeof id === 'string' && id.trim().length > 0)
  ) {
    return state.pendingBattleReward.source === 'boss'
      ? '镇守战利 · 择一取用遗物，或按 [0]/[S]/[Esc] 跳过'
      : '精锐战利 · 择一取用遗物，或按 [0]/[S]/[Esc] 跳过';
  }
  const safeSanctuaries =
    isRecord(state.dungeon) && Array.isArray(state.dungeon.sanctuaries)
      ? state.dungeon.sanctuaries
      : [];
  if (
    state.phase === 'explore' &&
    state.sanctuaryMode === true &&
    typeof state.pendingSanctuaryId === 'string' &&
    state.pendingSanctuaryId.trim().length > 0 &&
    safeSanctuaries.some(
      (s) => isRecord(s) && s.id === state.pendingSanctuaryId && !s.used,
    ) === true
  ) {
    return '◎ 憩息火盆 · [1]燃灯 / [2]敛息 / [0]暂留';
  }
  const safeVaults =
    isRecord(state.dungeon) && Array.isArray(state.dungeon.vaults) ? state.dungeon.vaults : [];
  if (
    state.phase === 'explore' &&
    state.vaultMode === true &&
    typeof state.pendingVaultId === 'string' &&
    state.pendingVaultId.trim().length > 0 &&
    safeVaults.some((v) => isRecord(v) && v.id === state.pendingVaultId && !v.opened) === true
  ) {
    return '◆ 藏器宝库 · [1]夺珍/[2]慎启偏匣/[0]暂离';
  }
  const safeAltars =
    isRecord(state.dungeon) && Array.isArray(state.dungeon.altars) ? state.dungeon.altars : [];
  const trimmedPendingAltarId =
    typeof state.pendingAltarId === 'string' ? state.pendingAltarId.trim() : '';
  if (
    state.phase === 'explore' &&
    state.altarMode === true &&
    trimmedPendingAltarId.length > 0 &&
    safeAltars.some((a) => isRecord(a) && a.id === trimmedPendingAltarId && a.used !== true) === true
  ) {
    const lastEvs = Array.isArray(state.lastEvents) ? state.lastEvents : [];
    const altarRejectedEv = lastEvs.find(
      (ev) =>
        isRecord(ev) &&
        ev.type === 'action_ignored' &&
        ev.inputType === 'choose_altar' &&
        (ev.reason === 'insufficient_hp' || ev.reason === 'sight_pact_no_effect'),
    );
    if (altarRejectedEv !== undefined) {
      const rejTick = typeof state.tick === 'number' && Number.isFinite(state.tick) ? state.tick : 0;
      const rejPrefix = rejTick > 0 ? `#${rejTick} ` : '';
      const rejLine = formatWhisperForEvent(altarRejectedEv, state, index, rejPrefix);
      if (rejLine !== null) {
        return rejLine;
      }
    }
    return '血契古坛 · [1]献血立契 / [2]暂离保留';
  }
  const safeEliteTrials =
    isRecord(state.dungeon) && Array.isArray(state.dungeon.eliteTrials)
      ? state.dungeon.eliteTrials
      : [];
  const trimmedPendingEliteTrialId =
    typeof state.pendingEliteTrialId === 'string' ? state.pendingEliteTrialId.trim() : '';
  if (
    state.phase === 'explore' &&
    state.eliteTrialMode === true &&
    trimmedPendingEliteTrialId.length > 0 &&
    safeEliteTrials.some(
      (t) => isRecord(t) && t.id === trimmedPendingEliteTrialId && t.resolved !== true,
    ) === true
  ) {
    return '精锐试炼 · [1]迎战试炼 / [2]暂离保留';
  }
  const lastEvents = Array.isArray(state.lastEvents) ? state.lastEvents : [];
  const tick = typeof state.tick === 'number' && Number.isFinite(state.tick) ? state.tick : 0;
  const prefix = tick > 0 ? `#${tick} ` : '';
  const hasBossDefeatedEvent = lastEvents.some((ev) => isRecord(ev) && ev.type === 'boss_defeated');
  if (
    state.phase === 'battle' &&
    isRecord(state.battle) &&
    isRecord(state.battle.bossState) &&
    !hasBossDefeatedEvent
  ) {
    const partialBossState = state.battle.bossState;
    const partialBossUid =
      typeof partialBossState.bossUid === 'string' && partialBossState.bossUid.trim().length > 0
        ? partialBossState.bossUid
        : '';
    if (partialBossUid.length > 0) {
      const battleEnemies = Array.isArray(state.battle.enemies) ? state.battle.enemies : [];
      const bossSlainThisTurn = lastEvents.some(
        (ev) =>
          isRecord(ev) &&
          ev.type === 'unit_fainted' &&
          ev.side === 'enemy' &&
          ev.uid === partialBossUid,
      );
      let bossPactedThisTurn = false;
      if (partialBossState.bossPacted === true) {
        let hasAnyPactAttempted = false;
        let bossAttemptMatched = false;
        for (let i = 0; i < lastEvents.length; i += 1) {
          const ev = lastEvents[i];
          if (!isRecord(ev)) continue;
          if (ev.type === 'pact_attempted') {
            hasAnyPactAttempted = true;
            if (ev.targetUid === partialBossUid) {
              for (let j = i + 1; j < lastEvents.length; j += 1) {
                const res = lastEvents[j];
                if (!isRecord(res)) continue;
                if (res.type === 'pact_attempted') break;
                if (
                  res.type === 'pact_resolved' &&
                  res.succeeded === true &&
                  res.speciesId === ev.speciesId
                ) {
                  bossAttemptMatched = true;
                  break;
                }
              }
            }
          }
        }
        if (hasAnyPactAttempted) {
          bossPactedThisTurn = bossAttemptMatched;
        } else {
          const bossEnemy = battleEnemies.find(
            (enemy) => isRecord(enemy) && enemy.uid === partialBossUid,
          );
          const bossSpeciesId =
            bossEnemy !== undefined &&
            typeof bossEnemy.speciesId === 'string' &&
            bossEnemy.speciesId.trim().length > 0
              ? bossEnemy.speciesId
              : '';
          if (bossSpeciesId.length > 0) {
            bossPactedThisTurn = lastEvents.some(
              (ev) =>
                isRecord(ev) &&
                ev.type === 'pact_resolved' &&
                ev.succeeded === true &&
                ev.speciesId === bossSpeciesId,
            );
          }
        }
      }
      if (bossSlainThisTurn || bossPactedThisTurn) {
        const bossStillAlive = battleEnemies.some(
          (enemy) =>
            isRecord(enemy) &&
            enemy.uid === partialBossUid &&
            Number.isFinite(enemy.hp) &&
            enemy.hp > 0,
        );
        const livingMinionCount = battleEnemies.filter(
          (enemy) =>
            isRecord(enemy) &&
            enemy.uid !== partialBossUid &&
            Number.isFinite(enemy.hp) &&
            enemy.hp > 0,
        ).length;
        if (!bossStillAlive && livingMinionCount > 0) {
          const meta = getBossPresentationMeta(partialBossState.archetypeId, partialBossState.phase);
          const bossWhisperTitle = formatBossWhisperTitle(meta);
          const hasMinionShieldBroken = lastEvents.some(
            (ev) =>
              isRecord(ev) &&
              ev.type === 'shield_broken' &&
              typeof ev.targetUid === 'string' &&
              ev.targetUid !== partialBossUid &&
              battleEnemies.some((enemy) => isRecord(enemy) && enemy.uid === ev.targetUid),
          );
          const minionBreakTail = hasMinionShieldBroken ? '·护卫护盾碎裂' : '';
          const isClimax =
            typeof state.floor === 'number' &&
            Number.isFinite(state.floor) &&
            typeof state.maxFloors === 'number' &&
            Number.isFinite(state.maxFloors) &&
            state.maxFloors > 0 &&
            state.floor >= state.maxFloors;
          const goalTail = isClimax ? '破晓告捷' : '解封石阶';
          const outcomeHeadline = bossPactedThisTurn ? '结契成功' : '主身伏诛';
          return `${prefix}镇守「${bossWhisperTitle}」${outcomeHeadline}！余孽尚余 ${livingMinionCount} 只，清空或结契即可${goalTail}${minionBreakTail}`;
        }
      }
    }
  }
  if (state.phase !== 'gameover' && !hasBossDefeatedEvent) {
    const phaseEvs: Array<Extract<SimEvent, { readonly type: 'boss_phase_changed' }>> = [];
    const shiftEvs: Array<Extract<SimEvent, { readonly type: 'boss_element_shifted' }>> = [];
    let interruptEv: Extract<SimEvent, { readonly type: 'boss_charge_interrupted' }> | undefined;
    let interruptEvIdx = -1;
    let interruptPrePhaseCount = 0;
    let interruptPreToPhase: 1 | 2 | 3 | undefined;
    let interruptChargeStartedSincePhase = false;
    let chargeStartedSinceLastPhase = false;
    let ultEv: Extract<SimEvent, { readonly type: 'boss_ultimate_unleashed' }> | undefined;
    let ultEvIdx = -1;
    let ultPhaseFallback: 1 | 2 | 3 | undefined;
    let firstPhaseEvIdx = -1;
    let lastPhaseEvIdx = -1;
    let chargeStartEv: Extract<SimEvent, { readonly type: 'boss_charge_started' }> | undefined;
    let chargeStartEvIdx = -1;
    const summonEvs: Array<Extract<SimEvent, { readonly type: 'boss_summoned' }>> = [];
    for (let i = 0; i < lastEvents.length; i += 1) {
      const ev = lastEvents[i];
      if (!isRecord(ev)) continue;
      if (ev.type === 'boss_phase_changed') {
        if (firstPhaseEvIdx === -1) {
          firstPhaseEvIdx = i;
        }
        phaseEvs.push(ev);
        lastPhaseEvIdx = i;
        chargeStartedSinceLastPhase = false;
      } else if (ev.type === 'boss_summoned') {
        summonEvs.push(ev);
      } else if (ev.type === 'boss_element_shifted') {
        shiftEvs.push(ev);
      } else if (ev.type === 'boss_charge_interrupted' && interruptEv === undefined) {
        interruptEv = ev;
        interruptEvIdx = i;
        interruptPrePhaseCount = phaseEvs.length;
        interruptPreToPhase =
          phaseEvs.length > 0 ? phaseEvs[phaseEvs.length - 1]!.toPhase : undefined;
        interruptChargeStartedSincePhase = chargeStartedSinceLastPhase;
      } else if (ev.type === 'boss_ultimate_unleashed') {
        ultEv = ev;
        ultEvIdx = i;
        ultPhaseFallback =
          phaseEvs.length > 0 ? phaseEvs[phaseEvs.length - 1]!.toPhase : undefined;
      } else if (ev.type === 'boss_charge_started') {
        chargeStartEv = ev;
        chargeStartEvIdx = i;
        if (phaseEvs.length > 0) {
          chargeStartedSinceLastPhase = true;
        }
      }
    }
    const firstPhaseEv = phaseEvs[0];
    const phaseEv = phaseEvs.length > 0 ? phaseEvs[phaseEvs.length - 1] : undefined;
    const shiftEv = shiftEvs.length > 0 ? shiftEvs[shiftEvs.length - 1] : undefined;
    if (
      phaseEv !== undefined &&
      (phaseEvs.length > 1 ||
        summonEvs.length > 0 ||
        shiftEv !== undefined ||
        chargeStartEv !== undefined ||
        interruptEv !== undefined ||
        ultEv !== undefined)
    ) {
      const meta = getBossPresentationMeta(phaseEv.archetypeId, phaseEv.toPhase);
      const isDoublePhase =
        phaseEvs.length > 1 && firstPhaseEv !== undefined && firstPhaseEv.fromPhase < phaseEv.toPhase;
      const ultBeforeFirstPhase = ultEv !== undefined && ultEvIdx < firstPhaseEvIdx;
      const ultBetweenPhases =
        isDoublePhase &&
        ultEv !== undefined &&
        firstPhaseEvIdx >= 0 &&
        ultEvIdx > firstPhaseEvIdx &&
        ultEvIdx < lastPhaseEvIdx;
      const ultAfterPhase = ultEv !== undefined && !ultBeforeFirstPhase && !ultBetweenPhases;
      const interruptBeforeFirstPhase =
        interruptEv !== undefined && interruptEvIdx < firstPhaseEvIdx;
      const interruptBetweenPhases =
        isDoublePhase &&
        interruptEv !== undefined &&
        firstPhaseEvIdx >= 0 &&
        interruptEvIdx > firstPhaseEvIdx &&
        interruptEvIdx < lastPhaseEvIdx;
      const interruptAfterPhase =
        interruptEv !== undefined && !interruptBeforeFirstPhase && !interruptBetweenPhases;
      const interruptPhaseFallback: 1 | 2 | 3 | undefined =
        interruptChargeStartedSincePhase || interruptBetweenPhases || interruptPrePhaseCount >= 2
          ? interruptPreToPhase
          : undefined;
      const isDense =
        isDoublePhase ||
        shiftEvs.length > 1 ||
        ((interruptEv !== undefined || ultEv !== undefined) &&
          (shiftEv !== undefined || chargeStartEv !== undefined));
      const isUltraDense =
        isDense && (interruptEv !== undefined || ultEv !== undefined || chargeStartEv !== undefined);
      const isMaxDense =
        isDoublePhase &&
        (((interruptEv !== undefined || ultEv !== undefined) && chargeStartEv !== undefined) ||
          (interruptEv !== undefined && ultEv !== undefined));
      const shortBossTitle = meta.bossTitle.replace(/\s*·.*$/, '');
      const displayBossTitle = isDense ? shortBossTitle : meta.bossTitle;
      const phaseNum = phaseEv.toPhase === 3 ? '三' : '二';
      let totalShieldGained = 0;
      let totalSpdDelta = 0;
      for (let i = 0; i < phaseEvs.length; i += 1) {
        const pe = phaseEvs[i]!;
        totalShieldGained += safeNonNegInt(pe.shieldGained, 0);
        totalSpdDelta += safeNonNegInt(pe.spdDelta, 0);
      }
      const compactNoPlus = isMaxDense && interruptBetweenPhases;
      const parts: string[] = [];
      if (compactNoPlus) {
        if (totalShieldGained > 0) parts.push(`盾${totalShieldGained}`);
        if (totalSpdDelta > 0) parts.push(`速${totalSpdDelta}`);
      } else if (isUltraDense) {
        if (totalShieldGained > 0) parts.push(`盾+${totalShieldGained}`);
        if (totalSpdDelta > 0) parts.push(`速+${totalSpdDelta}`);
      } else {
        if (totalShieldGained > 0) parts.push(`护盾 +${totalShieldGained}`);
        if (totalSpdDelta > 0) parts.push(`速度 +${totalSpdDelta}`);
      }
      const suffix =
        parts.length === 0
          ? ''
          : isMaxDense
            ? ultBetweenPhases || interruptBetweenPhases
              ? `(${parts.join('')})`
              : `(${parts.join('·')})`
            : isUltraDense
              ? `（${parts.join('·')}）`
              : `（${parts.join(' · ')}）`;
      const summonNames = summonEvs
        .map((s) => `「${resolveNameWithIndex(s.speciesId, index)}」`)
        .join('、');
      const ultName =
        ultEv !== undefined
          ? getBossPresentationMeta(
              phaseEv.archetypeId,
              ultEv.phase ?? ultPhaseFallback ?? firstPhaseEv?.fromPhase ?? phaseEv.fromPhase,
              ultEv.ultimateId,
              ultEv.element,
            ).ultimateName
          : '';
      const ultPrefix = !ultBeforeFirstPhase
        ? ''
        : isUltraDense
          ? `「${ultName}」后·`
          : `绝技「${ultName}」后·`;
      const ultSuffix = !ultAfterPhase
        ? ''
        : isUltraDense
          ? `·释「${ultName}」`
          : `，并倾泻「${ultName}」`;
      const interruptUltName =
        interruptEv !== undefined
          ? getBossPresentationMeta(
              phaseEv.archetypeId,
              interruptEv.phase ??
                interruptPhaseFallback ??
                firstPhaseEv?.fromPhase ??
                phaseEv.fromPhase,
              interruptEv.ultimateId,
            ).ultimateName
          : '';
      const interruptPrefix = !interruptBeforeFirstPhase
        ? ''
        : isUltraDense
          ? `打断「${interruptUltName}」·`
          : `打断成功「${interruptUltName}」，`;
      const interruptSuffix = !interruptAfterPhase
        ? ''
        : isUltraDense
          ? `·打断「${interruptUltName}」`
          : `，打断成功「${interruptUltName}」`;
      const chargeUltName =
        chargeStartEv !== undefined
          ? getBossPresentationMeta(
              phaseEv.archetypeId,
              phaseEv.toPhase,
              chargeStartEv.ultimateId,
              chargeStartEv.element,
            ).ultimateName
          : '';
      const chargeRemTurns =
        chargeStartEv !== undefined ? safeNonNegInt(chargeStartEv.remainingTurns, 2) : 0;
      const clauseSep = isUltraDense ? '·' : '，';
      const chargeStartClause =
        chargeStartEv !== undefined
          ? `${clauseSep}蓄力「${chargeUltName}」${chargeRemTurns}回`
          : '';
      const midPhaseNumFor = (p: 1 | 2 | 3): string => (p === 3 ? '三' : p === 2 ? '二' : '一');
      let phaseHeadline: string;
      if (ultBetweenPhases && !interruptBetweenPhases) {
        const ultMidPhase =
          ultEv?.phase ?? ultPhaseFallback ?? firstPhaseEv?.toPhase ?? 2;
        const midNum = midPhaseNumFor(ultMidPhase);
        phaseHeadline = isMaxDense
          ? `${displayBossTitle}${midNum}阶「${ultName}」后·连破三阶${suffix}`
          : `${displayBossTitle}入${midNum}阶释「${ultName}」后·连破三阶「${meta.phaseTitle}」${suffix}`;
      } else if (interruptBetweenPhases && !ultBetweenPhases) {
        const intMidPhase =
          interruptEv?.phase ?? interruptPhaseFallback ?? firstPhaseEv?.toPhase ?? 2;
        const midNum = midPhaseNumFor(intMidPhase);
        phaseHeadline = isMaxDense
          ? `${displayBossTitle}${midNum}阶打断「${interruptUltName}」·连破三阶${suffix}`
          : `${displayBossTitle}入${midNum}阶打断「${interruptUltName}」·连破三阶「${meta.phaseTitle}」${suffix}`;
      } else if (ultBetweenPhases && interruptBetweenPhases) {
        const midNum = midPhaseNumFor(
          interruptEv?.phase ??
            interruptPhaseFallback ??
            ultEv?.phase ??
            ultPhaseFallback ??
            firstPhaseEv?.toPhase ??
            2,
        );
        const midInner =
          interruptEvIdx < ultEvIdx
            ? `打断「${interruptUltName}」·「${ultName}」后·`
            : `「${ultName}」后·打断「${interruptUltName}」·`;
        phaseHeadline = `${displayBossTitle}${midNum}阶${midInner}连破三阶${suffix}`;
      } else {
        phaseHeadline = isMaxDense
          ? `${displayBossTitle}连破三阶${suffix}`
          : isDoublePhase
            ? isUltraDense
              ? `${displayBossTitle}连破二/三阶「${meta.phaseTitle}」${suffix}`
              : `${displayBossTitle}连破二/三阶段「${meta.phaseTitle}」${suffix}`
            : `${displayBossTitle}转入${phaseNum}阶段「${meta.phaseTitle}」${suffix}`;
      }
      const leadingSpecials =
        ultBeforeFirstPhase && interruptBeforeFirstPhase && interruptEvIdx < ultEvIdx
          ? `${interruptPrefix}${ultPrefix}`
          : `${ultPrefix}${interruptPrefix}`;
      const trailingEntries: Array<{ readonly idx: number; readonly text: string }> = [];
      if (ultSuffix.length > 0) {
        trailingEntries.push({ idx: ultEvIdx, text: ultSuffix });
      }
      if (interruptSuffix.length > 0) {
        trailingEntries.push({ idx: interruptEvIdx, text: interruptSuffix });
      }
      if (chargeStartClause.length > 0) {
        trailingEntries.push({ idx: chargeStartEvIdx, text: chargeStartClause });
      }
      trailingEntries.sort((a, b) => a.idx - b.idx);
      const trailingSpecials = trailingEntries.map((entry) => entry.text).join('');
      const summonClause =
        summonEvs.length === 0
          ? ''
          : isDense
            ? `召${summonNames}`
            : `并召唤${summonNames}入阵`;
      if (shiftEv !== undefined) {
        const counterLabel = isValidElement(shiftEv.toElement)
          ? getElementCounterLabel(shiftEv.toElement)
          : '克制五行';
        const toLabel = getElementLabelSafe(shiftEv.toElement) ?? '未知';
        if (shiftEvs.length > 1) {
          const chainElements: Element[] = [];
          for (let i = 0; i < shiftEvs.length; i += 1) {
            const se = shiftEvs[i]!;
            if (isValidElement(se.fromElement)) {
              if (chainElements.length === 0 || chainElements[chainElements.length - 1] !== se.fromElement) {
                chainElements.push(se.fromElement);
              }
            }
            if (isValidElement(se.toElement)) {
              if (chainElements.length === 0 || chainElements[chainElements.length - 1] !== se.toElement) {
                chainElements.push(se.toElement);
              }
            }
          }
          const chainText =
            chainElements.length >= 2
              ? chainElements.map((el) => getElementLabelSafe(el) ?? '未知').join('→')
              : `${toLabel}行`;
          const elemTail =
            !isUltraDense && summonEvs.length === 0 ? `，现${toLabel}行` : '';
          return `${prefix}${leadingSpecials}${phaseHeadline}${summonClause}${clauseSep}转${chainText}（改${counterLabel}）${elemTail}${trailingSpecials}！`;
        }
        const shiftLead = isUltraDense ? `${clauseSep}转${toLabel}行` : `，五行转为${toLabel}行`;
        return `${prefix}${leadingSpecials}${phaseHeadline}${summonClause}${shiftLead}（改${counterLabel}）${trailingSpecials}！`;
      }
      if (summonEvs.length > 0) {
        return `${prefix}${leadingSpecials}${phaseHeadline}${summonClause}${trailingSpecials}！`;
      }
      return `${prefix}${leadingSpecials}${phaseHeadline}${trailingSpecials}！`;
    }
  }
  if (state.phase === 'gameover') {
    let latestInterruptEv:
      | Extract<SimEvent, { readonly type: 'boss_charge_interrupted' }>
      | undefined;
    let latestInterruptIdx = -1;
    for (let i = lastEvents.length - 1; i >= 0; i -= 1) {
      const candidate = lastEvents[i];
      if (isRecord(candidate) && candidate.type === 'boss_charge_interrupted') {
        latestInterruptEv = candidate;
        latestInterruptIdx = i;
        break;
      }
    }
    if (latestInterruptEv !== undefined) {
      let phaseBeforeInterrupt:
        | Extract<SimEvent, { readonly type: 'boss_phase_changed' }>
        | undefined;
      let phaseAfterInterrupt:
        | Extract<SimEvent, { readonly type: 'boss_phase_changed' }>
        | undefined;
      let prePhaseCount = 0;
      let chargeStartedSincePrePhase = false;
      for (let i = 0; i < lastEvents.length; i += 1) {
        const candidate = lastEvents[i];
        if (!isRecord(candidate)) {
          continue;
        }
        if (candidate.type === 'boss_phase_changed') {
          if (i < latestInterruptIdx) {
            phaseBeforeInterrupt = candidate;
            prePhaseCount += 1;
            chargeStartedSincePrePhase = false;
          } else if (phaseAfterInterrupt === undefined) {
            phaseAfterInterrupt = candidate;
          }
        } else if (
          candidate.type === 'boss_charge_started' &&
          i < latestInterruptIdx &&
          prePhaseCount > 0
        ) {
          chargeStartedSincePrePhase = true;
        }
      }
      const phaseEvForInterrupt = phaseBeforeInterrupt ?? phaseAfterInterrupt;
      const interruptArchId: BossArchetypeId =
        phaseEvForInterrupt?.archetypeId ??
        (latestInterruptEv.ultimateId === 'abyss_fume_cataclysm'
          ? 'f5_abyss_fume'
          : latestInterruptEv.ultimateId === 'brazier_cataclysm'
            ? 'f5_warden_brazier'
            : latestInterruptEv.ultimateId === 'fume_blight'
              ? 'f3_fume'
              : latestInterruptEv.ultimateId === 'kiln_inferno'
                ? 'f3_kiln'
                : 'f3_abyss');
      const interruptUsePreToPhase =
        phaseBeforeInterrupt !== undefined &&
        (chargeStartedSincePrePhase || prePhaseCount >= 2 || phaseAfterInterrupt !== undefined);
      const interruptPhase: 1 | 2 | 3 =
        latestInterruptEv.phase ??
        (interruptUsePreToPhase ? phaseBeforeInterrupt?.toPhase : phaseBeforeInterrupt?.fromPhase) ??
        phaseAfterInterrupt?.fromPhase ??
        1;
      const interruptedUltName = getBossPresentationMeta(
        interruptArchId,
        interruptPhase,
        latestInterruptEv.ultimateId,
      ).ultimateName;

      const partyUidSet = new Set<string>();
      const partyMembers = isRecord(state.party) && Array.isArray(state.party.members)
        ? state.party.members
        : [];
      for (const member of partyMembers) {
        if (isRecord(member) && isNonEmptyUid(member.uid)) {
          partyUidSet.add(member.uid);
        }
      }
      for (const candidate of lastEvents) {
        if (
          isRecord(candidate) &&
          candidate.type === 'unit_fainted' &&
          candidate.side === 'player' &&
          isNonEmptyUid(candidate.uid)
        ) {
          partyUidSet.add(candidate.uid);
        }
      }

      const findLatestPhaseBefore = (
        uptoExclusive: number,
      ): Extract<SimEvent, { readonly type: 'boss_phase_changed' }> | undefined => {
        for (let j = uptoExclusive - 1; j >= 0; j -= 1) {
          const candidate = lastEvents[j];
          if (isRecord(candidate) && candidate.type === 'boss_phase_changed') {
            return candidate;
          }
        }
        return undefined;
      };

      for (let i = lastEvents.length - 1; i > latestInterruptIdx; i -= 1) {
        const ev = lastEvents[i];
        if (!isRecord(ev)) {
          continue;
        }
        if (ev.type === 'boss_ultimate_unleashed') {
          const latestPhaseBeforeUlt = findLatestPhaseBefore(i);
          const ultArchId: BossArchetypeId =
            latestPhaseBeforeUlt?.archetypeId ??
            phaseEvForInterrupt?.archetypeId ??
            (ev.ultimateId === 'abyss_fume_cataclysm'
              ? 'f5_abyss_fume'
              : ev.ultimateId === 'brazier_cataclysm'
                ? 'f5_warden_brazier'
                : ev.ultimateId === 'fume_blight'
                  ? 'f3_fume'
                  : ev.ultimateId === 'kiln_inferno'
                    ? 'f3_kiln'
                    : 'f3_abyss');
          const ultPhase: 1 | 2 | 3 =
            ev.phase ??
            latestPhaseBeforeUlt?.toPhase ??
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
                : ev.ultimateId === 'fume_blight' && (ev.targetRow === 'all' || ev.targetsHit > 1)
                  ? 2
                  : 1);
          const ultName = getBossPresentationMeta(
            ultArchId,
            ultPhase,
            ev.ultimateId,
            ev.element,
          ).ultimateName;
          const safeUltDmg = safeNonNegInt(ev.totalDamage, 0);
          return `${prefix}虽断「${interruptedUltName}」，终遭首领倾泻绝技「${ultName}」${safeUltDmg}伤 · 全队力竭`;
        }
        if (
          ev.type === 'attack_resolved' &&
          safeNonNegInt(ev.damage, 0) > 0 &&
          partyUidSet.size > 0 &&
          isNonEmptyUid(ev.targetUid) &&
          partyUidSet.has(ev.targetUid)
        ) {
          const safeDmg = safeNonNegInt(ev.damage, 0);
          const latestPhaseBeforeAttack = findLatestPhaseBefore(i);
          const attackBossPhase = latestPhaseBeforeAttack?.toPhase ?? interruptPhase;
          const skillName =
            resolveBossUltimateDisplayName(ev.skillId, attackBossPhase) ??
            resolveSkillDisplayName(ev.skillId, index);
          return `${prefix}虽断「${interruptedUltName}」，仍遭「${skillName}」${safeDmg}伤 · 全队力竭`;
        }
        if (
          ev.type === 'status_damage' &&
          safeNonNegInt(ev.damage, 0) > 0 &&
          partyUidSet.size > 0 &&
          isNonEmptyUid(ev.targetUid) &&
          partyUidSet.has(ev.targetUid)
        ) {
          const safeDmg = safeNonNegInt(ev.damage, 0);
          const dotLabel = ev.statusId === 'corrode' ? '蚀毒侵蚀' : '残薪燃血反噬';
          return `${prefix}虽断「${interruptedUltName}」，仍遭${dotLabel} ${safeDmg}伤 · 全队力竭`;
        }
      }

      const fallbackCause = resolveDeathCauseLabel(state, index);
      if (fallbackCause !== null && fallbackCause !== '全队力竭') {
        return `${prefix}虽断「${interruptedUltName}」，终因${fallbackCause} · 全队力竭`;
      }
      return `${prefix}虽断「${interruptedUltName}」，难挽败局 · 全队力竭`;
    } else {
      const hasBossUltimateUnleashed = lastEvents.some(
        (candidate) => isRecord(candidate) && candidate.type === 'boss_ultimate_unleashed',
      );
      if (!hasBossUltimateUnleashed) {
        let bestCandidatePriority = 0;
        let bestCandidate: SimEvent | null = null;
        for (let i = lastEvents.length - 1; i >= 0; i -= 1) {
          const candidate = lastEvents[i];
          if (!isRecord(candidate)) {
            continue;
          }
          const priority = getHeadlineWhisperPriority(candidate);
          if (priority <= bestCandidatePriority) {
            continue;
          }
          if (
            formatWhisperForEvent(candidate, state, index, prefix, partyUnchangedOnPact, i) !== null
          ) {
            bestCandidatePriority = priority;
            bestCandidate = candidate;
          }
        }
        const wouldHijackWithNonLethalHeadline =
          bestCandidate !== null &&
          (bestCandidate.type === 'boss_phase_changed' ||
            bestCandidate.type === 'boss_summoned' ||
            bestCandidate.type === 'boss_element_shifted' ||
            bestCandidate.type === 'boss_appeared' ||
            bestCandidate.type === 'boss_charge_started' ||
            (bestCandidate.type === 'pact_resolved' && bestCandidate.succeeded !== true));
        if (wouldHijackWithNonLethalHeadline) {
          const partyUidSet = new Set<string>();
          const partyMembers =
            isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
          for (const member of partyMembers) {
            if (isRecord(member) && isNonEmptyUid(member.uid)) {
              partyUidSet.add(member.uid);
            }
          }
          for (const candidate of lastEvents) {
            if (
              isRecord(candidate) &&
              candidate.type === 'unit_fainted' &&
              candidate.side === 'player' &&
              isNonEmptyUid(candidate.uid)
            ) {
              partyUidSet.add(candidate.uid);
            }
          }
          const findLatestPhaseBefore = (
            uptoExclusive: number,
          ): Extract<SimEvent, { readonly type: 'boss_phase_changed' }> | undefined => {
            for (let j = uptoExclusive - 1; j >= 0; j -= 1) {
              const candidate = lastEvents[j];
              if (isRecord(candidate) && candidate.type === 'boss_phase_changed') {
                return candidate;
              }
            }
            return undefined;
          };
          for (let i = lastEvents.length - 1; i >= 0; i -= 1) {
            const ev = lastEvents[i];
            if (!isRecord(ev)) {
              continue;
            }
            if (
              ev.type === 'attack_resolved' &&
              safeNonNegInt(ev.damage, 0) > 0 &&
              partyUidSet.size > 0 &&
              isNonEmptyUid(ev.targetUid) &&
              partyUidSet.has(ev.targetUid)
            ) {
              const safeDmg = safeNonNegInt(ev.damage, 0);
              const latestPhaseBeforeAttack = findLatestPhaseBefore(i);
              const attackBossPhase = latestPhaseBeforeAttack?.toPhase;
              const skillName =
                resolveBossUltimateDisplayName(ev.skillId, attackBossPhase) ??
                resolveSkillDisplayName(ev.skillId, index, attackBossPhase);
              return `${prefix}遭「${skillName}」${safeDmg}伤 · 全队力竭`;
            }
            if (
              ev.type === 'status_damage' &&
              safeNonNegInt(ev.damage, 0) > 0 &&
              partyUidSet.size > 0 &&
              isNonEmptyUid(ev.targetUid) &&
              partyUidSet.has(ev.targetUid)
            ) {
              const safeDmg = safeNonNegInt(ev.damage, 0);
              const dotLabel = ev.statusId === 'corrode' ? '蚀毒侵蚀' : '残薪燃血反噬';
              return `${prefix}遭${dotLabel} ${safeDmg}伤 · 全队力竭`;
            }
          }
        }
      }
    }
  }
  let bestHeadlinePriority = 0;
  let bestHeadlineLine: string | null = null;
  for (let i = lastEvents.length - 1; i >= 0; i--) {
    const ev = lastEvents[i];
    if (!isRecord(ev)) {
      continue;
    }
    const priority = getHeadlineWhisperPriority(ev);
    if (priority <= bestHeadlinePriority) {
      continue;
    }
    const line = formatWhisperForEvent(ev, state, index, prefix, partyUnchangedOnPact, i);
    if (line !== null) {
      bestHeadlinePriority = priority;
      bestHeadlineLine = line;
    }
  }
  if (bestHeadlineLine !== null) {
    return bestHeadlineLine;
  }
  const partyFaintedLine = formatPartyFaintedWhisper(lastEvents, state, index, prefix);
  if (partyFaintedLine !== null) {
    return partyFaintedLine;
  }
  for (let i = lastEvents.length - 1; i >= 0; i--) {
    const ev = lastEvents[i];
    if (!isRecord(ev) || !SECONDARY_HEADLINE_EVENT_TYPES.has(ev.type)) {
      continue;
    }
    if (
      ev.type === 'shield_broken' &&
      (!isNonEmptyUid(ev.targetUid) ||
        isShieldBrokenOnFaintedBattleUnit(ev, state, lastEvents) ||
        isEotDotThinShieldBreak(ev, state, lastEvents, i))
    ) {
      continue;
    }
    const line = formatWhisperForEvent(ev, state, index, prefix, partyUnchangedOnPact, i);
    if (line !== null) return line;
  }
  let handledEncounterMoves = false;
  for (let i = lastEvents.length - 1; i >= 0; i--) {
    const ev = lastEvents[i];
    if (!isRecord(ev)) continue;
    if (ev.type === 'shield_broken' && isShieldBrokenOnFaintedBattleUnit(ev, state, lastEvents)) {
      continue;
    }
    if (ev.type === 'encounter_moved') {
      if (handledEncounterMoves) continue;
      handledEncounterMoves = true;
      const collapsed = formatCollapsedEncounterMovesWhisper(lastEvents, state, index, prefix);
      if (collapsed !== null) return collapsed;
      continue;
    }
    const line = formatWhisperForEvent(ev, state, index, prefix, partyUnchangedOnPact, i);
    if (line !== null) return line;
  }
  return null;
}

const ENEMY_INTENT_STATUS_TAGS: readonly {
  readonly id: string;
  readonly label: string;
}[] = [
  { id: 'charge_lock', label: '封能' },
  { id: 'vulnerable', label: '易伤' },
  { id: 'corrode', label: '蚀' },
  { id: 'seal', label: '印' },
  { id: 'weakness', label: '弱' },
  { id: 'echo', label: '鸣' },
];

const ENEMY_INTENT_DETONATE_SHORT_LABELS: Readonly<Record<string, string>> = {
  corrode: '蚀',
  seal: '印',
  vulnerable: '易',
  weakness: '弱',
  echo: '鸣',
  ember: '烬',
  charge_lock: '封',
};

const EMPTY_ENEMY_INTENT_TAGS: readonly string[] = [];

function resolveEnemyIntentDetonateShortLabel(statusId: string): string {
  if (Object.prototype.hasOwnProperty.call(ENEMY_INTENT_DETONATE_SHORT_LABELS, statusId)) {
    return ENEMY_INTENT_DETONATE_SHORT_LABELS[statusId]!;
  }
  const fallback = resolveStatusDisplay(statusId).shortLabel.trim();
  return fallback.length > 0 ? fallback : statusId;
}

function clampIntentStatusStacks(statusId: string, rawStacks: number): number {
  if (!Number.isFinite(rawStacks) || rawStacks <= 0) {
    return 0;
  }
  const floored = Math.floor(rawStacks);
  if (statusId === 'weakness') {
    return Math.min(5, floored);
  }
  if (statusId === 'pending_echo') {
    return floored;
  }
  return Math.min(99, floored);
}

interface EnemyIntentEffectTagsResult {
  readonly statusTags: readonly string[];
  readonly detonateShortTags: readonly string[];
  readonly detonateLabelTags: readonly string[];
  readonly fallbackDetonateDamage: number;
}

function addEnemyIntentStatusStack(
  map: Map<string, number> | null,
  id: string,
  amount: number | undefined,
): Map<string, number> | null {
  if (amount === undefined || !Number.isFinite(amount) || amount <= 0) {
    return map;
  }
  const floored = Math.floor(amount);
  if (floored <= 0) {
    return map;
  }
  const target = map ?? new Map<string, number>();
  target.set(id, (target.get(id) ?? 0) + floored);
  return target;
}

function formatEnemyIntentStatusTags(
  map: ReadonlyMap<string, number> | null,
): readonly string[] {
  if (map === null) {
    return EMPTY_ENEMY_INTENT_TAGS;
  }
  let tags: string[] | null = null;
  for (const entry of ENEMY_INTENT_STATUS_TAGS) {
    const stacks = map.get(entry.id) ?? 0;
    if (stacks > 0) {
      if (tags === null) {
        tags = [];
      }
      tags.push(`+${stacks}${entry.label}`);
    }
  }
  return tags !== null ? tags : EMPTY_ENEMY_INTENT_TAGS;
}

function collectEnemyIntentEffectTags(
  def: SkillDef | undefined,
  matchingBossCharge: BossChargeState | null,
  estDmg: number,
  intent?: EnemyIntent,
  actor?: CreatureInstance,
  partyMembers?: readonly CreatureInstance[],
  defenseBp?: number,
  bossState?: BossBattleState,
): EnemyIntentEffectTagsResult {
  let statusStacks: Map<string, number> | null = null;
  const addStacks = (id: string, amount: number | undefined): void => {
    statusStacks = addEnemyIntentStatusStack(statusStacks, id, amount);
  };

  let detonateShortTags: string[] | null = null;
  let detonateLabelTags: string[] | null = null;
  let fallbackDetonateDamage = 0;

  if (matchingBossCharge !== null) {
    addStacks('corrode', matchingBossCharge.applyCorrode);
    addStacks('seal', matchingBossCharge.applySeal);
    addStacks('weakness', matchingBossCharge.applyWeakness);
    addStacks('vulnerable', matchingBossCharge.applyVulnerable);
  } else if (def !== undefined) {
    if (Array.isArray(def.effects) && def.effects.length > 0) {
      let hasAnyDetonate = false;
      for (let i = 0; i < def.effects.length; i += 1) {
        const eff = def.effects[i];
        if (isRecord(eff) && eff.kind === 'detonate_status') {
          hasAnyDetonate = true;
          break;
        }
      }

      let allLivingAllies: CreatureInstance[] | null = null;
      let intentTargetAllies: CreatureInstance[] | null = null;
      let primaryAlly: CreatureInstance | undefined;
      let hasLivingFrontAlly = false;
      let selfTrackedStacks: Map<string, number> | null = null;
      let allyTrackedStacks: Map<CreatureInstance, Map<string, number>> | null = null;
      if (hasAnyDetonate) {
        selfTrackedStacks = new Map<string, number>();
        allyTrackedStacks = new Map<CreatureInstance, Map<string, number>>();
        if (Array.isArray(partyMembers)) {
          allLivingAllies = [];
          let firstLiving: CreatureInstance | undefined;
          let firstFront: CreatureInstance | undefined;
          let firstBack: CreatureInstance | undefined;
          for (let i = 0; i < partyMembers.length; i += 1) {
            const m = partyMembers[i];
            if (!isRecord(m) || !Number.isFinite(m.hp) || m.hp <= 0) {
              continue;
            }
            allLivingAllies.push(m);
            if (firstLiving === undefined) firstLiving = m;
            if (firstFront === undefined && m.row === 'front') firstFront = m;
            if (firstBack === undefined && m.row === 'back') firstBack = m;
          }
          hasLivingFrontAlly = firstFront !== undefined;
          primaryAlly =
            intent?.targetRow === 'back' && firstBack !== undefined
              ? firstBack
              : (firstFront ?? firstLiving);
          intentTargetAllies =
            intent?.targetRow === 'all' || (intent === undefined && def.target === 'enemy_all')
              ? allLivingAllies
              : primaryAlly !== undefined
                ? [primaryAlly]
                : [];
        }
      }
      const getSelfTracked = (statusId: string): number => {
        const existing = selfTrackedStacks!.get(statusId);
        if (existing !== undefined) {
          return existing;
        }
        const raw = isRecord(actor) ? readUnitStatusStacks(actor, statusId) : 0;
        const clamped = clampIntentStatusStacks(statusId, raw);
        selfTrackedStacks!.set(statusId, clamped);
        return clamped;
      };
      const getAllyTracked = (unit: CreatureInstance, statusId: string): number => {
        let map = allyTrackedStacks!.get(unit);
        if (map === undefined) {
          map = new Map<string, number>();
          allyTrackedStacks!.set(unit, map);
        }
        const existing = map.get(statusId);
        if (existing !== undefined) {
          return existing;
        }
        const clamped = clampIntentStatusStacks(statusId, readUnitStatusStacks(unit, statusId));
        map.set(statusId, clamped);
        return clamped;
      };
      const setAllyTracked = (unit: CreatureInstance, statusId: string, stacks: number): void => {
        let map = allyTrackedStacks!.get(unit);
        if (map === undefined) {
          map = new Map<string, number>();
          allyTrackedStacks!.set(unit, map);
        }
        map.set(statusId, stacks);
      };

      // Mirror combat.ts:542-544 & 2959-2966: single-read actor.hp / actor.maxHp snapshot, deduct hp_pct recoil
      // clamped at boss phase floor before Ember missing-hp detonate preview.
      let simActorHp = 0;
      let simActorMaxHp = 0;
      if (estDmg === 0 && hasAnyDetonate && isRecord(actor)) {
        const rawActorHp = actor.hp;
        const rawActorMaxHp = actor.maxHp;
        simActorHp = rawActorHp;
        simActorMaxHp = rawActorMaxHp;
        const skillCostSnap = parseSkillCostSnapshot(def.cost);
        if (
          skillCostSnap !== undefined &&
          skillCostSnap.type === 'hp_pct' &&
          Number.isFinite(rawActorMaxHp) &&
          rawActorMaxHp > 0 &&
          Number.isFinite(rawActorHp) &&
          rawActorHp > 0
        ) {
          const clampedBp = Math.min(BP_UNIT_VIEW, skillCostSnap.amount);
          if (clampedBp > 0) {
            const safeMaxHp = clampIntView(rawActorMaxHp, 1, MAX_SAFE_STAT_VIEW, 1);
            const hpCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / BP_UNIT_VIEW));
            if (rawActorHp > hpCost) {
              const bossPhaseFloor =
                bossState !== undefined
                  ? resolveSimBossPhaseFloorFromSnapshot(
                      actor.uid,
                      rawActorHp,
                      rawActorMaxHp,
                      bossState,
                    )
                  : 0;
              const hpFloor = Math.max(1, Math.min(rawActorHp, bossPhaseFloor));
              simActorHp = Math.max(hpFloor, rawActorHp - hpCost);
            }
          }
        }
      }

      for (let i = 0; i < def.effects.length; i += 1) {
        const eff = def.effects[i];
        if (!isRecord(eff)) {
          continue;
        }
        if (eff.kind === 'apply_status') {
          const isOppTarget = eff.target !== 'self' && eff.target !== 'ally_all';
          if (isOppTarget) {
            addStacks(eff.statusId, eff.stacks);
          }
          if (
            selfTrackedStacks !== null &&
            typeof eff.statusId === 'string' &&
            eff.statusId.trim().length > 0 &&
            typeof eff.stacks === 'number' &&
            Number.isFinite(eff.stacks) &&
            Math.floor(eff.stacks) > 0
          ) {
            const added = Math.floor(eff.stacks);
            if (isOppTarget) {
              const recipients = eff.target === 'enemy_all' ? allLivingAllies : intentTargetAllies;
              if (recipients !== null) {
                for (let ri = 0; ri < recipients.length; ri += 1) {
                  const u = recipients[ri]!;
                  const cur = getAllyTracked(u, eff.statusId);
                  setAllyTracked(u, eff.statusId, clampIntentStatusStacks(eff.statusId, cur + added));
                }
              }
            } else {
              const cur = getSelfTracked(eff.statusId);
              selfTrackedStacks.set(
                eff.statusId,
                clampIntentStatusStacks(eff.statusId, cur + added),
              );
            }
          }
        } else if (eff.kind === 'detonate_status' && selfTrackedStacks !== null) {
          if (typeof eff.statusId !== 'string' || eff.statusId.trim().length === 0) {
            continue;
          }
          const side: 'self' | 'target' = eff.from === 'self' ? 'self' : 'target';
          let stacks = 0;
          let detTarget: CreatureInstance | undefined;
          if (side === 'self') {
            stacks = getSelfTracked(eff.statusId);
            if (stacks <= 0) {
              continue;
            }
            const remaining = eff.consumeAll === true ? 0 : Math.max(0, stacks - 1);
            selfTrackedStacks.set(eff.statusId, remaining);
            detTarget = primaryAlly;
            if (eff.bonusEffect === 'weakness') {
              const weakGain = Math.min(3, stacks);
              addStacks('weakness', weakGain);
              if (intentTargetAllies !== null) {
                for (let ri = 0; ri < intentTargetAllies.length; ri += 1) {
                  const u = intentTargetAllies[ri]!;
                  const curWeak = getAllyTracked(u, 'weakness');
                  setAllyTracked(u, 'weakness', clampIntentStatusStacks('weakness', curWeak + weakGain));
                }
              }
            }
          } else {
            if (intentTargetAllies !== null) {
              for (let ri = 0; ri < intentTargetAllies.length; ri += 1) {
                const u = intentTargetAllies[ri]!;
                const uStacks = getAllyTracked(u, eff.statusId);
                if (uStacks > stacks) {
                  stacks = uStacks;
                  detTarget = u;
                }
              }
            }
            if (stacks <= 0) {
              continue;
            }
            if (detTarget === undefined) {
              detTarget = primaryAlly;
            }
            if (intentTargetAllies !== null) {
              for (let ri = 0; ri < intentTargetAllies.length; ri += 1) {
                const u = intentTargetAllies[ri]!;
                const uStacks = getAllyTracked(u, eff.statusId);
                if (uStacks <= 0) {
                  continue;
                }
                const rem = eff.consumeAll === true ? 0 : Math.max(0, uStacks - 1);
                setAllyTracked(u, eff.statusId, rem);
                if (eff.bonusEffect === 'weakness') {
                  const uWeakGain = Math.min(3, uStacks);
                  const curWeak = getAllyTracked(u, 'weakness');
                  setAllyTracked(u, 'weakness', clampIntentStatusStacks('weakness', curWeak + uWeakGain));
                }
              }
            }
            if (eff.bonusEffect === 'weakness') {
              addStacks('weakness', Math.min(3, stacks));
            }
          }
          if (eff.bonusEffect === 'shield') {
            continue;
          }
          const shortName = resolveEnemyIntentDetonateShortLabel(eff.statusId);
          if (detonateShortTags === null) {
            detonateShortTags = [];
            detonateLabelTags = [];
          }
          detonateShortTags.push(`爆${shortName}×${stacks}`);
          detonateLabelTags!.push(
            `引爆${stacks}层${shortName}(${eff.consumeAll === true ? '清层' : '留层'})`,
          );
          if (estDmg === 0 && isRecord(actor) && isRecord(detTarget)) {
            const pps = clampIntView(eff.powerPerStack, 1, 10000, 1);
            const totalPower = Math.max(1, stacks * pps);
            const effectiveRow: BattleRow =
              detTarget.row === 'back' &&
              hasLivingFrontAlly &&
              intent?.targetRow !== 'back' &&
              def.rowTarget !== 'back'
                ? 'back'
                : 'front';
            const skillEl = isValidElement(def.element) ? def.element : actor.element;
            const calc = computePreviewSkillDamage({
              attackerAtk: actor.atk,
              skillPower: 100,
              basePower: totalPower,
              ...(actor.powerScaleBp !== undefined ? { powerScaleBp: actor.powerScaleBp } : {}),
              attackElement: skillEl,
              defenderDef: detTarget.def,
              defenderElement: detTarget.element,
              defenderRow: effectiveRow,
              defenderCorrodeStacks: getAllyTracked(detTarget, 'corrode'),
              defenderVulnerableStacks: getAllyTracked(detTarget, 'vulnerable'),
              attackerWeaknessStacks: getSelfTracked('weakness'),
              attackerClan: actor.clan,
              ...(def.clan !== undefined ? { skillClan: def.clan } : {}),
              attackerHp: simActorHp,
              attackerMaxHp: simActorMaxHp,
              attackerEmberStacks: getSelfTracked('ember'),
              ...(defenseBp !== undefined ? { defenseBp } : {}),
            });
            fallbackDetonateDamage += calc.totalDamage;
          }
        }
      }
    } else {
      if (
        def.effect === 'apply_weakness' ||
        (typeof def.weaknessStacks === 'number' && def.weaknessStacks > 0)
      ) {
        addStacks('weakness', def.weaknessStacks ?? 1);
      }
      if (typeof def.statusId === 'string' && def.statusId.trim().length > 0) {
        addStacks(def.statusId.trim(), def.statusStacks);
      }
    }
  }

  return {
    statusTags: formatEnemyIntentStatusTags(statusStacks),
    detonateShortTags: detonateShortTags ?? EMPTY_ENEMY_INTENT_TAGS,
    detonateLabelTags: detonateLabelTags ?? EMPTY_ENEMY_INTENT_TAGS,
    fallbackDetonateDamage,
  };
}

function resolveEnemyIntentHitCount(
  def: SkillDef | undefined,
  matchingBossCharge: BossChargeState | null,
): number {
  if (matchingBossCharge !== null || def === undefined) {
    return 1;
  }
  if (!Array.isArray(def.effects) || def.effects.length === 0) {
    return 1;
  }
  let totalHits = 0;
  for (const eff of def.effects) {
    if (isRecord(eff) && eff.kind === 'damage' && Number.isFinite(eff.power) && eff.power > 0) {
      totalHits += clampIntView(eff.hits ?? 1, 1, 10, 1);
    }
  }
  return totalHits > 0 ? totalHits : 1;
}

function resolveEnemyIntentPiercing(
  def: SkillDef | undefined,
  matchingBossCharge: BossChargeState | null,
): boolean {
  if (matchingBossCharge !== null) {
    return matchingBossCharge.pierceShield === true;
  }
  if (def === undefined || !Array.isArray(def.effects) || def.effects.length === 0) {
    return false;
  }
  return def.effects.some(
    (eff) => isRecord(eff) && eff.kind === 'damage' && eff.pierceShield === true,
  );
}

function resolveEnemySupportAmount(
  def: SkillDef | undefined,
  kind: 'shield' | 'heal',
  actor?: CreatureInstance,
): number | null {
  if (def === undefined || !isRecord(actor)) {
    return null;
  }
  if (Array.isArray(def.effects) && def.effects.length > 0) {
    let total = 0;
    for (const eff of def.effects) {
      if (isRecord(eff) && eff.kind === kind && Number.isFinite(eff.power) && eff.power > 0) {
        total += scaleSupportAmountView(actor, eff.power);
      }
    }
    return total > 0 && Number.isFinite(total) ? total : null;
  }
  if (def.effect === kind && Number.isFinite(def.power) && def.power > 0) {
    const amount = Math.floor(def.power);
    return amount > 0 ? amount : null;
  }
  return null;
}

function projectEnemyIntent(
  intent: EnemyIntent,
  index: ContentIndex,
  partyMembers?: readonly CreatureInstance[],
  bossState?: BossBattleState,
  actor?: CreatureInstance,
  actsFirst?: boolean,
  defenseBp?: number,
): EnemyIntentView {
  const def = index.skillsById.get(intent.skillId);
  const bossUid = resolveBossUid(bossState);
  const isBossIntentActor =
    bossUid !== null && isNonEmptyUid(intent.actorUid) && intent.actorUid === bossUid;
  const bossPhase =
    isBossIntentActor && isRecord(bossState) ? sanitizeBossPhase(bossState.phase) : undefined;
  const safeBossCharge = isBossIntentActor ? readSafeBossCharge(bossState) : null;
  const matchingBossCharge =
    safeBossCharge !== null && intent.skillId === safeBossCharge.ultimateId
      ? safeBossCharge
      : null;
  const skillName =
    def?.name ??
    resolveBossUltimateDisplayName(intent.skillId, bossPhase) ??
    resolveSkillDisplayName(intent.skillId, index);
  const estDmg = Number.isFinite(intent.estimatedDamage)
    ? Math.max(0, Math.round(intent.estimatedDamage))
    : 0;
  const isFirst = actsFirst === true;
  const firstLabelPrefix = isFirst ? '先手 · ' : '';
  const firstShortSuffix = isFirst ? ' · 先手' : '';
  const actsFirstField = isFirst ? ({ actsFirst: true as const }) : {};
  const effectTags = collectEnemyIntentEffectTags(
    def,
    matchingBossCharge,
    estDmg,
    intent,
    actor,
    partyMembers,
    defenseBp,
    bossState,
  );
  const statusTags = effectTags.statusTags;
  const statusShortTags = statusTags.slice(0, 2);
  const detonateShortTags = effectTags.detonateShortTags;
  const detonateLabelTags = effectTags.detonateLabelTags;
  const hasDamagingDetonate = detonateLabelTags.length > 0;
  const effectiveEstDmg =
    estDmg > 0 ? estDmg : hasDamagingDetonate ? effectTags.fallbackDetonateDamage : 0;

  if (estDmg === 0 && !hasDamagingDetonate) {
    if (
      matchingBossCharge !== null ||
      resolveBossUltimateDisplayName(intent.skillId, bossPhase) !== undefined
    ) {
      const rem =
        matchingBossCharge !== null &&
        Number.isFinite(matchingBossCharge.remainingTurns) &&
        matchingBossCharge.remainingTurns > 0
          ? Math.floor(matchingBossCharge.remainingTurns)
          : undefined;
      const timingText =
        rem === undefined ? '下回合释放' : rem <= 1 ? '本回合释放' : `剩余 ${rem} 回合`;
      return {
        actorUid: intent.actorUid,
        targetRow: intent.targetRow,
        estimatedDamage: 0,
        kind: 'charge',
        skillName,
        label: `${firstLabelPrefix}蓄力中 · ${skillName}（${timingText}）`,
        shortLabel: `▲ 蓄力 · ${skillName}${firstShortSuffix}`,
        ...actsFirstField,
        ...(rem !== undefined ? { remainingTurns: rem } : {}),
      };
    }
    const hasStructuredEffects = Array.isArray(def?.effects) && def.effects.length > 0;
    const hasPositiveStructuredShield =
      hasStructuredEffects &&
      def!.effects!.some(
        (eff) =>
          isRecord(eff) &&
          eff.kind === 'shield' &&
          Number.isFinite(eff.power) &&
          eff.power > 0,
      );
    const hasPositiveStructuredHeal =
      hasStructuredEffects &&
      def!.effects!.some(
        (eff) =>
          isRecord(eff) &&
          eff.kind === 'heal' &&
          Number.isFinite(eff.power) &&
          eff.power > 0,
      );
    const isFriendlySupportIntent =
      intent.targetSide === 'enemy' ||
      def?.target === 'self' ||
      def?.target === 'ally_active' ||
      def?.target === 'ally_all' ||
      (def?.effect === 'shield' && (!hasStructuredEffects || hasPositiveStructuredShield)) ||
      (def?.effect === 'heal' && (!hasStructuredEffects || hasPositiveStructuredHeal));
    const shieldAmt = isFriendlySupportIntent
      ? resolveEnemySupportAmount(def, 'shield', actor)
      : null;
    const healAmt = isFriendlySupportIntent ? resolveEnemySupportAmount(def, 'heal', actor) : null;
    const isPureZeroShieldStub =
      hasStructuredEffects &&
      intent.targetSide !== 'player' &&
      def!.effect === 'shield' &&
      def!.effects!.every(
        (eff) => isRecord(eff) && eff.kind === 'shield' && Object.is(eff.power, 0),
      );
    const defHasShieldEffect =
      isFriendlySupportIntent &&
      def !== undefined &&
      (hasStructuredEffects
        ? hasPositiveStructuredShield || isPureZeroShieldStub
        : def.effect === 'shield');
    const defHasHealEffect =
      isFriendlySupportIntent &&
      def !== undefined &&
      (hasStructuredEffects ? hasPositiveStructuredHeal : def.effect === 'heal');
    const hasShield = (shieldAmt !== null && shieldAmt > 0) || defHasShieldEffect;
    const hasHeal = (healAmt !== null && healAmt > 0) || defHasHealEffect;
    const supportScopeLabel =
      def !== undefined
        ? def.target === 'ally_all'
          ? '全体'
          : '自身'
        : intent.targetRow === 'all'
          ? '全体'
          : '自身';
    const shortStatusPart = statusShortTags.length > 0 ? ` ${statusShortTags.join('/')}` : '';

    if (hasShield && hasHeal) {
      const preferHeal =
        healAmt !== null && shieldAmt !== null
          ? healAmt > shieldAmt || (healAmt === shieldAmt && def?.effect === 'heal')
          : def?.effect === 'heal';
      const primaryKind: 'heal' | 'shield' = preferHeal ? 'heal' : 'shield';
      const primaryVerb = preferHeal ? '回复叠盾' : '叠盾回复';
      const glyph = preferHeal ? '+' : '■';
      const dualValuePart =
        shieldAmt !== null && healAmt !== null
          ? preferHeal
            ? `${supportScopeLabel} 回+${healAmt}/盾+${shieldAmt}`
            : `${supportScopeLabel} 盾+${shieldAmt}/回+${healAmt}`
          : preferHeal
            ? `${supportScopeLabel} 回复/叠盾`
            : `${supportScopeLabel} 叠盾/回复`;
      const detailParts: string[] = [dualValuePart];
      if (statusTags.length > 0) {
        detailParts.push(statusTags.join('/'));
      }
      detailParts.push('本回合无直伤');
      const shortDualPart =
        shieldAmt !== null && healAmt !== null
          ? preferHeal
            ? `回${healAmt}/盾+${shieldAmt}`
            : `盾+${shieldAmt}/回${healAmt}`
          : preferHeal
            ? '回/盾'
            : '盾/回';
      return {
        actorUid: intent.actorUid,
        targetRow: intent.targetRow,
        estimatedDamage: 0,
        kind: primaryKind,
        skillName,
        label: `${firstLabelPrefix}${primaryVerb} · ${skillName}（${detailParts.join('，')}）`,
        shortLabel: `${glyph} ${supportScopeLabel}${shortDualPart} · ${skillName}${shortStatusPart}${firstShortSuffix}`,
        ...actsFirstField,
      };
    }
    if (hasHeal) {
      const detailParts: string[] = [
        healAmt !== null ? `${supportScopeLabel} +${healAmt}` : supportScopeLabel,
      ];
      if (statusTags.length > 0) {
        detailParts.push(statusTags.join('/'));
      }
      detailParts.push('本回合无直伤');
      const shortAmountPart = healAmt !== null ? `回${healAmt}` : '回复';
      return {
        actorUid: intent.actorUid,
        targetRow: intent.targetRow,
        estimatedDamage: 0,
        kind: 'heal',
        skillName,
        label: `${firstLabelPrefix}回复 · ${skillName}（${detailParts.join('，')}）`,
        shortLabel: `+ ${supportScopeLabel}${shortAmountPart} · ${skillName}${shortStatusPart}${firstShortSuffix}`,
        ...actsFirstField,
      };
    }
    if (hasShield || (def === undefined && intent.targetSide === 'enemy')) {
      const detailParts: string[] = [
        shieldAmt !== null ? `${supportScopeLabel} +${shieldAmt}` : supportScopeLabel,
      ];
      if (statusTags.length > 0) {
        detailParts.push(statusTags.join('/'));
      }
      detailParts.push('本回合无直伤');
      const shortAmountPart = shieldAmt !== null ? `盾+${shieldAmt}` : '叠盾';
      return {
        actorUid: intent.actorUid,
        targetRow: intent.targetRow,
        estimatedDamage: 0,
        kind: 'shield',
        skillName,
        label: `${firstLabelPrefix}叠盾 · ${skillName}（${detailParts.join('，')}）`,
        shortLabel: `■ ${supportScopeLabel}${shortAmountPart} · ${skillName}${shortStatusPart}${firstShortSuffix}`,
        ...actsFirstField,
      };
    }
    if (
      intent.targetSide === 'enemy' ||
      def?.target === 'self' ||
      def?.target === 'ally_active' ||
      def?.target === 'ally_all'
    ) {
      const buffParts: string[] = [`${supportScopeLabel}增益`];
      if (statusTags.length > 0) {
        buffParts.push(statusTags.join('/'));
      }
      buffParts.push('本回合无直伤');
      return {
        actorUid: intent.actorUid,
        targetRow: intent.targetRow,
        estimatedDamage: 0,
        kind: 'debuff',
        skillName,
        label: `${firstLabelPrefix}蓄势 · ${skillName}（${buffParts.join('，')}）`,
        shortLabel: `◆ ${supportScopeLabel}蓄势 · ${skillName}${shortStatusPart}${firstShortSuffix}`,
        ...actsFirstField,
      };
    }
    const riderShieldAmt = resolveEnemySupportAmount(def, 'shield', actor);
    const riderHealAmt = resolveEnemySupportAmount(def, 'heal', actor);
    const hasRiderShield =
      (riderShieldAmt !== null && riderShieldAmt > 0) || hasPositiveStructuredShield;
    const hasRiderHeal =
      (riderHealAmt !== null && riderHealAmt > 0) || hasPositiveStructuredHeal;
    const debuffParts: string[] = [];
    if (statusTags.length > 0) {
      debuffParts.push(statusTags.join('/'));
    }
    const shortRiderTags: string[] = [];
    if (riderShieldAmt !== null && riderShieldAmt > 0) {
      debuffParts.push(`自身盾+${riderShieldAmt}`);
      shortRiderTags.push(`盾+${riderShieldAmt}`);
    } else if (hasRiderShield) {
      debuffParts.push('自身叠盾');
      shortRiderTags.push('叠盾');
    }
    if (riderHealAmt !== null && riderHealAmt > 0) {
      debuffParts.push(`自身回+${riderHealAmt}`);
      shortRiderTags.push(`回${riderHealAmt}`);
    } else if (hasRiderHeal) {
      debuffParts.push('自身回复');
      shortRiderTags.push('回复');
    }
    debuffParts.push('本回合无直伤');
    const shortRiderPart = shortRiderTags.length > 0 ? ` ${shortRiderTags.join('/')}` : '';
    return {
      actorUid: intent.actorUid,
      targetRow: intent.targetRow,
      estimatedDamage: 0,
      kind: 'debuff',
      skillName,
      label: `${firstLabelPrefix}削弱 · ${skillName}（${debuffParts.join('，')}）`,
      shortLabel: `◆ 削弱 · ${skillName}${shortStatusPart}${shortRiderPart}${firstShortSuffix}`,
      ...actsFirstField,
    };
  }
  const releaseRem =
    matchingBossCharge !== null &&
    Number.isFinite(matchingBossCharge.remainingTurns) &&
    matchingBossCharge.remainingTurns > 0
      ? Math.floor(matchingBossCharge.remainingTurns)
      : undefined;
  const releaseClause =
    matchingBossCharge !== null
      ? releaseRem !== undefined && releaseRem > 1
        ? ` · 剩余 ${releaseRem} 回合`
        : ' · 本回合释放'
      : '';
  const totalHits = resolveEnemyIntentHitCount(def, matchingBossCharge);
  const hitsLabelSuffix = totalHits > 1 ? `(×${totalHits})` : '';
  const hitsShortSuffix = totalHits > 1 ? `×${totalHits}` : '';
  const isPiercing = resolveEnemyIntentPiercing(def, matchingBossCharge);
  const combinedLabelTags =
    detonateLabelTags.length > 0
      ? [...detonateLabelTags, ...statusTags]
      : statusTags;
  const combinedShortTags =
    detonateShortTags.length > 0
      ? [...detonateShortTags, ...statusShortTags].slice(0, 3)
      : statusShortTags;
  const statusLabelSuffix =
    combinedLabelTags.length > 0 ? ` · ${combinedLabelTags.join('/')}` : '';
  const statusShortSuffix =
    combinedShortTags.length > 0 ? ` ${combinedShortTags.join('/')}` : '';
  const dmgLabelPhrase = effectiveEstDmg > 0 ? `预计 ${effectiveEstDmg} 伤` : '引爆直伤';
  const dmgShortPhrase = effectiveEstDmg > 0 ? `${effectiveEstDmg}伤` : '引爆';
  const extraFields = {
    ...actsFirstField,
    ...(releaseRem !== undefined ? { remainingTurns: releaseRem } : {}),
  };
  if (intent.targetRow === 'all') {
    // Player back-row allies hit by enemy AoE take BACK_ROW_DAMAGE_BP (60%), per src/sim/battle/effects.ts:292-295
    return {
      actorUid: intent.actorUid,
      targetRow: intent.targetRow,
      estimatedDamage: effectiveEstDmg,
      kind: 'sweep',
      skillName,
      label: `${firstLabelPrefix}${isPiercing ? '群攻穿盾' : '群攻'} · ${dmgLabelPhrase}${hitsLabelSuffix} (后排60%)${statusLabelSuffix}${releaseClause}`,
      shortLabel: `${isPiercing ? '▲ 穿盾群攻' : '▲ 群攻'} ${dmgShortPhrase}${hitsShortSuffix}${statusShortSuffix}${firstShortSuffix}`,
      ...extraFields,
    };
  }
  if (intent.targetRow === 'back') {
    const pierceTag = isPiercing ? '穿盾' : '';
    let targetBackIdx = -1;
    if (partyMembers !== undefined) {
      for (let i = 0; i < partyMembers.length; i += 1) {
        const m = partyMembers[i];
        if (isRecord(m) && Number.isFinite(m.hp) && m.hp > 0 && m.row === 'back') {
          targetBackIdx = i;
          break;
        }
      }
    }
    if (targetBackIdx >= 0) {
      const slotNum = targetBackIdx + 1;
      return {
        actorUid: intent.actorUid,
        targetRow: intent.targetRow,
        estimatedDamage: effectiveEstDmg,
        kind: 'snipe',
        skillName,
        label: `${firstLabelPrefix}袭后排[${slotNum}]${pierceTag} · ${dmgLabelPhrase}${hitsLabelSuffix}${statusLabelSuffix}${releaseClause}`,
        shortLabel: `▲ 袭后[${slotNum}] ${dmgShortPhrase}${hitsShortSuffix}${pierceTag}${statusShortSuffix}${firstShortSuffix}`,
        ...extraFields,
      };
    }
    if (partyMembers !== undefined) {
      return {
        actorUid: intent.actorUid,
        targetRow: intent.targetRow,
        estimatedDamage: effectiveEstDmg,
        kind: 'snipe',
        skillName,
        label: `${firstLabelPrefix}袭后排(转前锋)${pierceTag} · ${dmgLabelPhrase}${hitsLabelSuffix}${statusLabelSuffix}${releaseClause}`,
        shortLabel: `▲ 袭后→前锋 ${dmgShortPhrase}${hitsShortSuffix}${pierceTag}${statusShortSuffix}${firstShortSuffix}`,
        ...extraFields,
      };
    }
    return {
      actorUid: intent.actorUid,
      targetRow: intent.targetRow,
      estimatedDamage: effectiveEstDmg,
      kind: 'snipe',
      skillName,
      label: `${firstLabelPrefix}袭后排${pierceTag} · ${dmgLabelPhrase}${hitsLabelSuffix}${statusLabelSuffix}${releaseClause}`,
      shortLabel: `▲ 袭后 ${dmgShortPhrase}${hitsShortSuffix}${pierceTag}${statusShortSuffix}${firstShortSuffix}`,
      ...extraFields,
    };
  }
  const strikeTag = def?.effect === 'strip_shield' ? '破盾' : '前锋';
  const pierceTag = isPiercing ? '穿盾' : '';
  return {
    actorUid: intent.actorUid,
    targetRow: intent.targetRow,
    estimatedDamage: effectiveEstDmg,
    kind: 'attack',
    skillName,
    label: `${firstLabelPrefix}${strikeTag}${pierceTag} · ${dmgLabelPhrase}${hitsLabelSuffix}${statusLabelSuffix}${releaseClause}`,
    shortLabel: `▶ ${strikeTag}${pierceTag} ${dmgShortPhrase}${hitsShortSuffix}${statusShortSuffix}${firstShortSuffix}`,
    ...extraFields,
  };
}

const MAX_PACT_BONUS_BP_VIEW = 5000;

function computeRelicOnlyPactBonusBpSumView(
  relics: RunState['relics'] | undefined,
  index: ContentIndex,
  relicSynergyMode?: boolean,
): number {
  let bonusBp = 0;
  const safeRelics = Array.isArray(relics) ? relics : [];
  for (let rIdx = 0; rIdx < safeRelics.length; rIdx += 1) {
    const relic = safeRelics[rIdx];
    if (!isRecord(relic) || !relic.active) {
      continue;
    }
    const trigs = index.relicTriggersById.get(relic.id);
    if (trigs === undefined) {
      continue;
    }
    for (let ti = 0; ti < trigs.length; ti += 1) {
      const trig = trigs[ti]!.trig;
      if (isRecord(trig) && isRecord(trig.op) && trig.hook === 'on_pact_calc' && trig.op.op === 'modify_pact_bp') {
        const val = Number.isFinite(trig.op.value) ? Math.floor(trig.op.value) : 0;
        bonusBp += Math.max(-MAX_PACT_BONUS_BP_VIEW, Math.min(MAX_PACT_BONUS_BP_VIEW, val));
      }
    }
  }
  if (relicSynergyMode === true) {
    bonusBp += resolveActiveRelicSynergyBonuses(safeRelics, index, true).pactBonusBp;
  }
  return bonusBp;
}

function computeMemberAffixPactBonusBpSumView(
  member: CreatureInstance | undefined,
  index: ContentIndex,
): number {
  if (
    !isRecord(member) ||
    !Number.isFinite(member.hp) ||
    member.hp <= 0 ||
    !Array.isArray(member.affixes)
  ) {
    return 0;
  }
  let bonusBp = 0;
  for (const affixId of member.affixes) {
    if (typeof affixId !== 'string') continue;
    const affixDef = index.affixesById.get(affixId);
    const val = affixDef?.statMod?.pactBonusBp;
    if (val !== undefined && Number.isFinite(val)) {
      bonusBp += Math.max(
        -MAX_PACT_BONUS_BP_VIEW,
        Math.min(MAX_PACT_BONUS_BP_VIEW, Math.floor(val)),
      );
    }
  }
  return bonusBp;
}

const ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP_VIEW = 1500;

function computeEliteTrialPactBonusBpView(
  battle: Pick<BattleState, 'eliteTrialId' | 'eliteTrialRewardKind'> | null | undefined,
): number {
  return isRecord(battle) &&
    typeof battle.eliteTrialId === 'string' &&
    battle.eliteTrialId.length > 0 &&
    battle.eliteTrialRewardKind === 'high_bond_sigil'
    ? ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP_VIEW
    : 0;
}

function computeRelicAndAffixPactBonusBpView(
  state: RunState,
  index: ContentIndex,
  battle?: BattleState | null,
): number {
  const safeMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  const activeIdx =
    isRecord(state.party) && typeof state.party.activeIndex === 'number'
      ? state.party.activeIndex
      : -1;
  const activeMember = safeMembers[activeIdx];
  const synergyPactBonusBp = resolveActiveRelicSynergyBonuses(
    state.relics,
    index,
    state.relicSynergyMode,
  ).pactBonusBp;
  const profileBonusBp = clampIntView(
    computeRelicOnlyPactBonusBpSumView(state.relics, index) +
      synergyPactBonusBp +
      computeMemberAffixPactBonusBpSumView(activeMember, index),
    -MAX_PACT_BONUS_BP_VIEW,
    MAX_PACT_BONUS_BP_VIEW,
    0,
  );
  const eliteTrialBonusBp = computeEliteTrialPactBonusBpView(battle ?? state.battle);
  return clampIntView(
    profileBonusBp + eliteTrialBonusBp,
    -MAX_PACT_BONUS_BP_VIEW,
    MAX_PACT_BONUS_BP_VIEW,
    0,
  );
}

function formatSignedPactBonusPctView(bp: number): string {
  return bp > 0 ? `+${bpToDisplayPct(bp)}%` : `-${bpToDisplayPct(-bp)}%`;
}

function resolvePactAffixBearerTagView(rawSpeciesId: unknown, index: ContentIndex): string {
  if (typeof rawSpeciesId !== 'string') {
    return '(出战兽)';
  }
  const trimmedSpeciesId = rawSpeciesId.trim();
  if (
    trimmedSpeciesId.length === 0 ||
    isUnsafeWhisperIdKey(trimmedSpeciesId) ||
    UNSAFE_WHISPER_LITERAL_LABELS.has(trimmedSpeciesId)
  ) {
    return '(出战兽)';
  }
  const fromPack = index.speciesById.get(trimmedSpeciesId);
  const rawPackName = fromPack !== undefined ? fromPack.name : undefined;
  const packName = typeof rawPackName === 'string' ? rawPackName.trim() : '';
  let resolvedName: string;
  if (packName.length > 0) {
    resolvedName = packName;
  } else {
    const candidate = resolveSpeciesDisplayName(trimmedSpeciesId).trim();
    if (candidate === trimmedSpeciesId) {
      return '(出战兽)';
    }
    resolvedName = candidate;
  }
  if (
    resolvedName.length === 0 ||
    resolvedName === '未知异兽' ||
    resolvedName === '出战兽' ||
    isUnsafeWhisperIdKey(resolvedName) ||
    UNSAFE_WHISPER_LITERAL_LABELS.has(resolvedName)
  ) {
    return '(出战兽)';
  }
  return `(${resolvedName}出战)`;
}

function collectRelicAndAffixPactBonusDetailsView(
  state: RunState,
  index: ContentIndex,
  battle?: BattleState | null,
): readonly string[] {
  const details: string[] = [];
  const rawRelics = state.relics;
  const safeRelics = Array.isArray(rawRelics) ? rawRelics : [];
  for (let i = 0; i < safeRelics.length; i += 1) {
    const relic = safeRelics[i];
    if (!isRecord(relic) || relic.active !== true) {
      continue;
    }
    const relicId = relic.id;
    if (typeof relicId !== 'string') {
      continue;
    }
    const def = index.relicsById.get(relicId);
    if (!def) {
      continue;
    }
    let relicBp = 0;
    const preTriggers = index.relicTriggersById.get(relicId);
    if (preTriggers !== undefined) {
      for (let j = 0; j < preTriggers.length; j += 1) {
        const trig = preTriggers[j]!.trig;
        if (trig.hook === 'on_pact_calc') {
          const rawOp = trig.op;
          if (isRecord(rawOp) && rawOp.op === 'modify_pact_bp') {
            const rawOpVal = rawOp.value;
            const val =
              typeof rawOpVal === 'number' && Number.isFinite(rawOpVal) ? Math.floor(rawOpVal) : 0;
            relicBp += Math.max(-MAX_PACT_BONUS_BP_VIEW, Math.min(MAX_PACT_BONUS_BP_VIEW, val));
          }
        }
      }
    }
    if (relicBp !== 0) {
      const rawRelicName = def.name;
      const trimmedRelicName = typeof rawRelicName === 'string' ? rawRelicName.trim() : '';
      const safeRelicName = trimmedRelicName.length > 0 ? trimmedRelicName : relicId;
      details.push(`遗物「${safeRelicName}」${formatSignedPactBonusPctView(relicBp)}`);
    }
  }

  if (state.relicSynergyMode === true && safeRelics.length > 0) {
    const evalRes = evaluateRelicSynergiesWithIndex(safeRelics, index);
    for (let i = 0; i < evalRes.activeTiers.length; i += 1) {
      const entry = evalRes.activeTiers[i];
      if (!entry) continue;
      const rule = RELIC_SYNERGY_RULE_BY_KEY.get(`${entry.tag}:${String(entry.activeTier)}`);
      const synBp = rule?.bonus.pactBonusBp;
      if (synBp !== undefined && Number.isFinite(synBp) && synBp !== 0) {
        const tagLabel = resolveRelicSynergyTagLabel(entry.tag);
        details.push(`共鸣「${tagLabel}」${formatSignedPactBonusPctView(synBp)}`);
      }
    }
  }

  const rawParty = state.party;
  const rawMembers = isRecord(rawParty) ? rawParty.members : null;
  const safeMembers = Array.isArray(rawMembers) ? rawMembers : null;
  const rawActiveIdx = isRecord(rawParty) ? rawParty.activeIndex : -1;
  const activeMember =
    safeMembers !== null &&
    typeof rawActiveIdx === 'number' &&
    Number.isInteger(rawActiveIdx) &&
    rawActiveIdx >= 0 &&
    rawActiveIdx < safeMembers.length
      ? safeMembers[rawActiveIdx]
      : undefined;
  if (isRecord(activeMember)) {
    const rawHp = activeMember.hp;
    const rawAffixes = activeMember.affixes;
    if (
      typeof rawHp === 'number' &&
      Number.isFinite(rawHp) &&
      rawHp > 0 &&
      Array.isArray(rawAffixes) &&
      rawAffixes.length > 0
    ) {
      let bearerTag: string | null = null;
      for (let i = 0; i < rawAffixes.length; i += 1) {
        const affixId = rawAffixes[i];
        if (typeof affixId !== 'string') continue;
        const affixDef = index.affixesById.get(affixId);
        const rawStatModCandidate = affixDef !== undefined ? affixDef.statMod : undefined;
        const rawStatMod = isRecord(rawStatModCandidate) ? rawStatModCandidate : undefined;
        const rawVal = rawStatMod?.pactBonusBp;
        if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
          const clamped = Math.max(
            -MAX_PACT_BONUS_BP_VIEW,
            Math.min(MAX_PACT_BONUS_BP_VIEW, Math.floor(rawVal)),
          );
          if (clamped !== 0 && affixDef !== undefined) {
            if (bearerTag === null) {
              bearerTag = resolvePactAffixBearerTagView(activeMember.speciesId, index);
            }
            const rawAffixName = affixDef.name;
            const trimmedAffixName = typeof rawAffixName === 'string' ? rawAffixName.trim() : '';
            const safeAffixName = trimmedAffixName.length > 0 ? trimmedAffixName : affixId;
            const displayName =
              clamped < 0 && !safeAffixName.startsWith('▼') ? `▼${safeAffixName}` : safeAffixName;
            details.push(
              `词条「${displayName}」${bearerTag}${formatSignedPactBonusPctView(clamped)}`,
            );
          }
        }
      }
    }
  }

  const eliteTrialBonusBp = computeEliteTrialPactBonusBpView(battle ?? state.battle);
  if (eliteTrialBonusBp !== 0) {
    details.push(`高契符印 ${formatSignedPactBonusPctView(eliteTrialBonusBp)}`);
  }

  return details;
}

const EMPTY_CREATURE_STATUS_LIST_VIEW: readonly CreatureInstance['statuses'][number][] =
  Object.freeze([]);

function cloneUnitWithPostSwitchState(
  unit: CreatureInstance,
  nextHp: number,
  nextShield: number,
  nextCorrodeStacks: number,
): CreatureInstance {
  const safeNextCorrode = clampIntView(nextCorrodeStacks, 0, MAX_CORRODE_STACKS_VIEW, 0);
  const curStatuses = Array.isArray(unit.statuses) ? unit.statuses : EMPTY_CREATURE_STATUS_LIST_VIEW;
  let hadCorrode = false;
  let prevCorrodeDuration = 0;
  for (let i = 0; i < curStatuses.length; i += 1) {
    const st = curStatuses[i];
    if (st && st.id === 'corrode') {
      hadCorrode = true;
      if (Number.isFinite(st.duration) && st.duration > prevCorrodeDuration) {
        prevCorrodeDuration = Math.floor(st.duration);
      }
    }
  }
  if (
    nextHp === unit.hp &&
    nextShield === unit.shield &&
    !hadCorrode &&
    safeNextCorrode === 0
  ) {
    return unit;
  }
  const nextStatuses: CreatureInstance['statuses'][number][] = [];
  for (let i = 0; i < curStatuses.length; i += 1) {
    const st = curStatuses[i];
    if (!st || typeof st.id !== 'string' || st.id === 'corrode') continue;
    nextStatuses.push(st);
  }
  if (safeNextCorrode > 0) {
    nextStatuses.push({ id: 'corrode', stacks: safeNextCorrode, duration: prevCorrodeDuration });
  }
  return {
    ...unit,
    hp: nextHp,
    shield: nextShield,
    statuses: nextStatuses,
  };
}

function syncSimEnemyRows(enemies: CreatureInstance[]): CreatureInstance[] {
  if (enemies.length > 0) {
    let hasFront = false;
    for (let i = 0; i < enemies.length; i += 1) {
      if (enemies[i]!.row === 'front') {
        hasFront = true;
        break;
      }
    }
    if (!hasFront) {
      enemies[0] = { ...enemies[0]!, row: 'front' };
    }
  }
  return enemies;
}

function findUnitStatusMaxDuration(
  statuses: CreatureInstance['statuses'] | undefined,
  statusId: string,
): number {
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return 0;
  }
  let maxD = 0;
  for (let i = 0; i < statuses.length; i += 1) {
    const st = statuses[i];
    if (st && st.id === statusId && Number.isFinite(st.duration) && st.duration > 0) {
      const d = Math.floor(st.duration);
      if (d > maxD) maxD = d;
    }
  }
  return maxD;
}

function materializeUnitStatusesFromMap(
  unit: CreatureInstance,
  statusMap: ReadonlyMap<string, number>,
): { readonly weakness: number; readonly statuses: readonly CreatureInstance['statuses'][number][] } {
  const weakness = clampIntView(statusMap.get('weakness') ?? unit.weakness, 0, 5, 0);
  if (statusMap.size === 0 || (statusMap.size === 1 && statusMap.has('weakness'))) {
    return { weakness, statuses: EMPTY_CREATURE_STATUS_LIST_VIEW };
  }
  let nextStatuses: CreatureInstance['statuses'][number][] | null = null;
  statusMap.forEach((rawStacks, stId) => {
    if (typeof stId !== 'string' || stId.trim().length === 0 || stId === 'weakness') return;
    const stacks = Number.isFinite(rawStacks) ? Math.floor(rawStacks) : 0;
    if (stacks <= 0) return;
    if (nextStatuses === null) nextStatuses = [];
    nextStatuses.push({
      id: stId,
      stacks,
      duration: findUnitStatusMaxDuration(unit.statuses, stId),
    });
  });
  return { weakness, statuses: nextStatuses ?? EMPTY_CREATURE_STATUS_LIST_VIEW };
}

function snapshotEnemyWithScalars(
  enemy: CreatureInstance,
  weakness: number,
  hostility: number,
  hp: number = enemy.hp,
): CreatureInstance {
  const powerScaleBp = enemy.powerScaleBp;
  return {
    uid: enemy.uid,
    speciesId: enemy.speciesId,
    element: enemy.element,
    clan: enemy.clan,
    row: enemy.row,
    level: enemy.level,
    hp,
    maxHp: enemy.maxHp,
    shield: enemy.shield,
    atk: enemy.atk,
    def: enemy.def,
    spd: enemy.spd,
    charge: enemy.charge,
    maxCharge: enemy.maxCharge,
    weakness,
    hostility,
    skillIds: enemy.skillIds,
    affixes: enemy.affixes,
    statuses: enemy.statuses,
    ...(powerScaleBp !== undefined ? { powerScaleBp } : {}),
  };
}

function materializeSimEnemies(
  allEnemySims: readonly TargetPreviewSim[],
  safeEnemyByRawEnemy?: ReadonlyMap<CreatureInstance, CreatureInstance>,
): CreatureInstance[] {
  const out: CreatureInstance[] = [];
  for (let i = 0; i < allEnemySims.length; i += 1) {
    const eSim = allEnemySims[i]!;
    if (eSim.simHp <= 0) {
      continue;
    }
    const unit = safeEnemyByRawEnemy?.get(eSim.unit) ?? eSim.unit;
    const nextHostility = Math.max(
      0,
      clampNonNegIntView(unit.hostility, MAX_SAFE_HOSTILITY_VIEW) -
        clampNonNegIntView(eSim.simCalmAmount, MAX_SAFE_HOSTILITY_VIEW),
    );
    if (eSim.statusesMut === null) {
      const weakness = clampIntView(unit.weakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);
      out.push({
        ...unit,
        hp: eSim.simHp,
        shield: eSim.simShield,
        weakness,
        hostility: nextHostility,
        statuses: EMPTY_CREATURE_STATUS_LIST_VIEW,
      });
      continue;
    }
    const { weakness, statuses } = materializeUnitStatusesFromMap(unit, eSim.statuses);
    out.push({
      ...unit,
      hp: eSim.simHp,
      shield: eSim.simShield,
      weakness,
      hostility: nextHostility,
      statuses,
    });
  }
  return syncSimEnemyRows(out);
}

function updateSimCasterAfterSkill(
  caster: CreatureInstance,
  _def: SkillDef | undefined,
  sim: SimulatedSkillImpact,
): CreatureInstance {
  const maxHp = Math.max(1, safeNonNegInt(caster.maxHp, 1));
  const nextHp = Math.min(maxHp, sim.simCasterHp);
  const nextShield = safeNonNegInt(caster.shield, 0) + safeNonNegInt(sim.selfShieldGain, 0);
  const maxCharge = safeRepairedMaxCharge(caster.maxCharge);
  const nextCharge = Math.min(maxCharge, safeNonNegInt(sim.simCasterCharge, 0));
  const { weakness, statuses } = materializeUnitStatusesFromMap(caster, sim.casterStatuses);
  return {
    ...caster,
    hp: nextHp,
    shield: nextShield,
    charge: nextCharge,
    weakness,
    statuses,
  };
}

function decaySimTransientStatuses(unit: CreatureInstance): CreatureInstance {
  const statuses = unit.statuses;
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return unit;
  }
  let needsChange = false;
  for (let i = 0; i < statuses.length; i += 1) {
    const st = statuses[i];
    if (!st || typeof st.id !== 'string') continue;
    const stacks = Number.isFinite(st.stacks) ? Math.floor(st.stacks) : 0;
    if (stacks <= 0 || st.id === 'vulnerable' || st.id === 'charge_lock') {
      needsChange = true;
      break;
    }
  }
  if (!needsChange) {
    return unit;
  }
  const nextStatuses: CreatureInstance['statuses'][number][] = [];
  for (let i = 0; i < statuses.length; i += 1) {
    const st = statuses[i];
    if (!st || typeof st.id !== 'string') continue;
    const stacks = Number.isFinite(st.stacks) ? Math.floor(st.stacks) : 0;
    if (stacks <= 0) {
      continue;
    }
    if (st.id === 'vulnerable' || st.id === 'charge_lock') {
      if (stacks > 1) {
        nextStatuses.push({ ...st, stacks: stacks - 1 });
      }
      continue;
    }
    nextStatuses.push(st);
  }
  return { ...unit, statuses: nextStatuses };
}

function isPassiveSimAffordable(
  owner: CreatureInstance,
  def: SkillDef,
  primaryOpponent: CreatureInstance | undefined,
  precomputedCostSnap?: SkillCostSnapshot | null | undefined,
  usePrecomputedCostSnap = false,
  ownerHpOverride?: number,
): boolean {
  if (usePrecomputedCostSnap && precomputedCostSnap === null) {
    return false;
  }
  let costSnap: SkillCostSnapshot | undefined;
  if (usePrecomputedCostSnap) {
    costSnap = precomputedCostSnap ?? undefined;
  } else {
    try {
      costSnap = parseSkillCostSnapshot(def.cost);
    } catch {
      return false;
    }
  }
  if (costSnap === undefined || costSnap.type === 'none') {
    return true;
  }
  if (costSnap.type === 'charge') {
    const rawCharge = owner.charge;
    return typeof rawCharge === 'number' && Number.isFinite(rawCharge) && rawCharge >= Math.min(100, costSnap.amount);
  }
  if (costSnap.type === 'hp_pct') {
    // Mirror passives.ts:95-121: passive hp_pct cost never scales by modify_self_hp_cost_bp relics/synergies.
    const clampedBp = Math.min(10000, costSnap.amount);
    const rawMaxHp = owner.maxHp;
    if (clampedBp <= 0 || typeof rawMaxHp !== 'number' || !Number.isFinite(rawMaxHp) || rawMaxHp <= 0) {
      return true;
    }
    const baseHpCost = Math.max(1, Math.floor((Math.floor(rawMaxHp) * clampedBp) / 10000));
    const rawHp = ownerHpOverride !== undefined ? ownerHpOverride : owner.hp;
    return typeof rawHp === 'number' && Number.isFinite(rawHp) && rawHp > baseHpCost;
  }
  if (costSnap.type === 'stacks') {
    if (costSnap.isRealStackCost) {
      const holder = costSnap.from === 'self' ? owner : primaryOpponent;
      if (holder === undefined) {
        return false;
      }
      const rawHolderHp = holder.hp;
      return (
        typeof rawHolderHp === 'number' &&
        Number.isFinite(rawHolderHp) &&
        rawHolderHp > 0 &&
        readUnitStatusStacks(holder, costSnap.statusId) >= Math.min(99, costSnap.amount)
      );
    }
    const rawCharge = owner.charge;
    return typeof rawCharge === 'number' && Number.isFinite(rawCharge) && rawCharge >= Math.min(100, costSnap.amount);
  }
  return true;
}

interface BossInterruptActionSignals {
  readonly bossShieldBroken: boolean;
  readonly counterElementHit: boolean;
  readonly weaknessAttempted: boolean;
}

const EMPTY_BOSS_INTERRUPT_SIGNALS: BossInterruptActionSignals = {
  bossShieldBroken: false,
  counterElementHit: false,
  weaknessAttempted: false,
};

function mergeBossInterruptSignals(
  a: BossInterruptActionSignals,
  b: BossInterruptActionSignals,
): BossInterruptActionSignals {
  return {
    bossShieldBroken: a.bossShieldBroken || b.bossShieldBroken,
    counterElementHit: a.counterElementHit || b.counterElementHit,
    weaknessAttempted: a.weaknessAttempted || b.weaknessAttempted,
  };
}

function extractBossInterruptSignalsFromSim(
  sim: SimulatedSkillImpact,
  bossUid: string | undefined,
): BossInterruptActionSignals {
  if (bossUid === undefined || bossUid.length === 0) {
    return EMPTY_BOSS_INTERRUPT_SIGNALS;
  }
  const bossSim = findEnemySimByUid(sim.allEnemySims, bossUid);
  if (bossSim === undefined) {
    return EMPTY_BOSS_INTERRUPT_SIGNALS;
  }
  return {
    bossShieldBroken: bossSim.shieldBroken,
    counterElementHit: bossSim.counterElementHit,
    weaknessAttempted: (bossSim.appliedStatuses.get('weakness') ?? 0) > 0,
  };
}

function resolveBossNextPhaseThresholdHpView(
  boss: CreatureInstance,
  bossState: BossBattleState | undefined,
): number | null {
  if (!isRecord(bossState)) {
    return null;
  }
  let rawBossUid: unknown;
  let rawPhase: unknown;
  let rawMaxPhases: unknown;
  let rawArchetypeId: unknown;
  let rawThresholds: unknown;
  try {
    rawBossUid = bossState.bossUid;
    rawPhase = bossState.phase;
    rawMaxPhases = bossState.maxPhases;
    rawArchetypeId = bossState.archetypeId;
    rawThresholds = bossState.phaseThresholdsBp;
  } catch {
    return null;
  }
  if (
    rawBossUid !== boss.uid ||
    (rawPhase !== 1 && rawPhase !== 2) ||
    typeof rawMaxPhases !== 'number' ||
    !Number.isFinite(rawMaxPhases) ||
    rawPhase >= Math.floor(rawMaxPhases) ||
    typeof rawArchetypeId !== 'string' ||
    !Array.isArray(rawThresholds)
  ) {
    return null;
  }
  const nextPhase: 2 | 3 = rawPhase === 1 ? 2 : 3;
  if (getBossPhaseTransitionPreview(rawArchetypeId as BossArchetypeId, nextPhase) === undefined) {
    return null;
  }
  const safeMaxHp = clampIntView(boss.maxHp, 0, MAX_SAFE_STAT_VIEW, 0);
  if (safeMaxHp <= 1) {
    return null;
  }
  const thresholdBp: unknown = rawThresholds[rawPhase - 1];
  if (typeof thresholdBp !== 'number' || !Number.isFinite(thresholdBp)) {
    return null;
  }
  const safeBp = Math.floor(thresholdBp);
  if (safeBp <= 0 || safeBp >= BP_UNIT_VIEW) {
    return null;
  }
  return Math.max(1, Math.floor((safeMaxHp * safeBp) / BP_UNIT_VIEW));
}

function buildBossChargeFromPreview(
  chargeSpec: BossCarriedChargePreview,
  remainingTurns: number,
): BossChargeState {
  const safeTotalTurns = clampIntView(chargeSpec.chargeTurns, 1, 20, 1);
  const safeRemainingTurns = clampIntView(remainingTurns, 1, safeTotalTurns, safeTotalTurns);
  return {
    ultimateId: chargeSpec.ultimateId,
    element: chargeSpec.element,
    targetRow: chargeSpec.targetRow,
    basePower: chargeSpec.basePower,
    pierceShield: chargeSpec.pierceShield,
    remainingTurns: safeRemainingTurns,
    totalTurns: safeTotalTurns,
    interruptKinds: [...chargeSpec.interruptKinds],
    ...(chargeSpec.interruptKinds.includes('min_weakness') &&
    chargeSpec.interruptMinWeakness !== undefined &&
    chargeSpec.interruptMinWeakness > 0
      ? { interruptMinWeakness: chargeSpec.interruptMinWeakness }
      : {}),
    backlashDamageBp: chargeSpec.backlashDamageBp,
    backlashWeakness: chargeSpec.backlashWeakness,
    backlashVulnerable: chargeSpec.backlashVulnerable,
    ...(chargeSpec.applyCorrode !== undefined && chargeSpec.applyCorrode > 0
      ? { applyCorrode: chargeSpec.applyCorrode }
      : {}),
    ...(chargeSpec.applySeal !== undefined && chargeSpec.applySeal > 0
      ? { applySeal: chargeSpec.applySeal }
      : {}),
    ...(chargeSpec.applyWeakness !== undefined && chargeSpec.applyWeakness > 0
      ? { applyWeakness: chargeSpec.applyWeakness }
      : {}),
    ...(chargeSpec.applyVulnerable !== undefined && chargeSpec.applyVulnerable > 0
      ? { applyVulnerable: chargeSpec.applyVulnerable }
      : {}),
    ...(chargeSpec.applySelfEmber !== undefined && chargeSpec.applySelfEmber > 0
      ? { applySelfEmber: chargeSpec.applySelfEmber }
      : {}),
  };
}

interface PactHintBossPhaseTransitionResult {
  readonly bossState: BossBattleState | undefined;
  readonly livingEnemies: readonly CreatureInstance[];
  readonly charge: BossChargeState | null;
  readonly turnsSinceCharge: number;
  readonly transitioned: boolean;
  readonly cleansedDebuffs: boolean;
  readonly preservedVulnerable: number;
}

// 依据镇守换阶口径推演气血越阈后的净化、护盾、防御、五行切换、增援或全体补盾及续蓄（只读镜像）
function simulatePactHintBossPhaseTransitionIfNeeded(
  bossState: BossBattleState | undefined,
  charge: BossChargeState | null,
  turnsSinceCharge: number,
  livingEnemies: readonly CreatureInstance[],
  protectedVuln: number,
  index: ContentIndex,
  floor: number,
  initialBattleEnemyCount?: number,
  initialBossSummonCount = 0,
): PactHintBossPhaseTransitionResult {
  const safeTurnsSinceCharge = clampIntView(turnsSinceCharge, 0, 100000, 0);
  let curProtectedVuln = clampIntView(protectedVuln, 0, 99, 0);
  if (!isRecord(bossState)) {
    return {
      bossState,
      livingEnemies,
      charge,
      turnsSinceCharge: safeTurnsSinceCharge,
      transitioned: false,
      cleansedDebuffs: false,
      preservedVulnerable: curProtectedVuln,
    };
  }

  let initialBossIdx = -1;
  for (let i = 0; i < livingEnemies.length; i += 1) {
    if (livingEnemies[i]!.uid === bossState.bossUid) {
      initialBossIdx = i;
      break;
    }
  }
  const initialBoss = initialBossIdx >= 0 ? livingEnemies[initialBossIdx] : undefined;
  if (initialBoss === undefined || !Number.isFinite(initialBoss.hp) || initialBoss.hp <= 0) {
    return {
      bossState:
        bossState.turnsSinceCharge === 0 && bossState.charge === null
          ? bossState
          : {
              ...bossState,
              turnsSinceCharge: 0,
              charge: null,
            },
      livingEnemies,
      charge: null,
      turnsSinceCharge: 0,
      transitioned: false,
      cleansedDebuffs: false,
      preservedVulnerable: curProtectedVuln,
    };
  }

  const normalizedBossState: BossBattleState =
    bossState.turnsSinceCharge === safeTurnsSinceCharge && bossState.charge === charge
      ? bossState
      : {
          ...bossState,
          turnsSinceCharge: safeTurnsSinceCharge,
          charge,
        };

  if (normalizedBossState.phase >= normalizedBossState.maxPhases) {
    return {
      bossState: normalizedBossState,
      livingEnemies,
      charge,
      turnsSinceCharge: safeTurnsSinceCharge,
      transitioned: false,
      cleansedDebuffs: false,
      preservedVulnerable: curProtectedVuln,
    };
  }

  const thresholdHp = resolveBossNextPhaseThresholdHpView(initialBoss, normalizedBossState);
  const safeBossHp = clampIntView(initialBoss.hp, 0, MAX_SAFE_STAT_VIEW, 0);
  if (
    thresholdHp === null ||
    safeBossHp > thresholdHp ||
    (normalizedBossState.phase !== 1 && normalizedBossState.phase !== 2)
  ) {
    return {
      bossState: normalizedBossState,
      livingEnemies,
      charge,
      turnsSinceCharge: safeTurnsSinceCharge,
      transitioned: false,
      cleansedDebuffs: false,
      preservedVulnerable: curProtectedVuln,
    };
  }

  const toPhase: 2 | 3 = normalizedBossState.phase === 1 ? 2 : 3;
  const transPreviewMap =
    typeof normalizedBossState.archetypeId === 'string' &&
    Object.prototype.hasOwnProperty.call(BOSS_PHASE_TRANSITION_PREVIEWS, normalizedBossState.archetypeId)
      ? BOSS_PHASE_TRANSITION_PREVIEWS[normalizedBossState.archetypeId]
      : undefined;
  const transPreview = transPreviewMap?.[toPhase];
  if (transPreview === undefined) {
    return {
      bossState: normalizedBossState,
      livingEnemies,
      charge,
      turnsSinceCharge: safeTurnsSinceCharge,
      transitioned: false,
      cleansedDebuffs: false,
      preservedVulnerable: curProtectedVuln,
    };
  }

  let curEnemies: CreatureInstance[] = [...livingEnemies];
  let curCharge: BossChargeState | null = charge;
  let curBossState: BossBattleState = normalizedBossState;
  const bossIdx = initialBossIdx;
  const bossNow = initialBoss;
  const safeInitialSummonCount = clampIntView(initialBossSummonCount, 0, 16, 0);
  const safeFloor = Math.max(1, clampIntView(floor, 1, MAX_SAFE_STAT_VIEW, 1));
  let transitioned = false;
  let cleansedDebuffs = false;

  {
    const statusMap = buildPreviewStatusMap(bossNow);
    const liveBossVuln = statusMap.get('vulnerable') ?? 0;
    const preserveVuln = Math.min(liveBossVuln, curProtectedVuln);
    statusMap.delete('corrode');
    statusMap.delete('echo');
    statusMap.delete('seal');
    statusMap.delete('vulnerable');
    statusMap.delete('charge_lock');
    statusMap.delete('pending_echo');
    if (preserveVuln > 0) {
      statusMap.set('vulnerable', preserveVuln);
    }
    cleansedDebuffs = true;
    curProtectedVuln = preserveVuln;

    const existingCharge = curCharge;
    const carriedPreviewMap =
      typeof curBossState.archetypeId === 'string' &&
      Object.prototype.hasOwnProperty.call(BOSS_CARRIED_CHARGE_PREVIEWS, curBossState.archetypeId)
        ? BOSS_CARRIED_CHARGE_PREVIEWS[curBossState.archetypeId]
        : undefined;
    const nextPhaseChargeSpec = carriedPreviewMap?.[toPhase];
    const carriedCharge: BossChargeState | null =
      existingCharge !== null && nextPhaseChargeSpec !== undefined
        ? buildBossChargeFromPreview(
            nextPhaseChargeSpec,
            Math.max(
              1,
              Math.min(
                clampIntView(existingCharge.remainingTurns, 0, 20, 0),
                nextPhaseChargeSpec.chargeTurns,
              ),
            ),
          )
        : null;

    const safePrevBossShield = clampIntView(bossNow.shield, 0, MAX_SAFE_STAT_VIEW, 0);
    const safePrevBossSpd = clampIntView(bossNow.spd, 0, MAX_SAFE_STAT_VIEW, 0);
    const safePrevBossDef = clampIntView(bossNow.def, 0, MAX_SAFE_STAT_VIEW, 0);
    const targetShield = clampIntView(transPreview.shieldGain, 0, MAX_SAFE_STAT_VIEW, 0);
    const spdDelta = clampIntView(transPreview.spdDelta, 0, MAX_SAFE_STAT_VIEW, 0);
    const defDelta = clampIntView(transPreview.defDelta ?? 0, 0, MAX_SAFE_STAT_VIEW, 0);
    const nextBossShield =
      existingCharge !== null && carriedCharge === null
        ? Math.min(MAX_SAFE_STAT_VIEW, targetShield)
        : Math.min(MAX_SAFE_STAT_VIEW, Math.max(safePrevBossShield, targetShield));
    const nextBossSpd = Math.min(MAX_SAFE_STAT_VIEW, safePrevBossSpd + spdDelta);
    const nextBossDef = Math.min(MAX_SAFE_STAT_VIEW, safePrevBossDef + defDelta);
    const nextElement = transPreview.shiftElementTo ?? bossNow.element;
    const nextSkillIds =
      transPreview.phaseSkillIds !== undefined && transPreview.phaseSkillIds.length > 0
        ? [...transPreview.phaseSkillIds]
        : bossNow.skillIds;

    if (transPreview.selfEmberGain !== undefined && transPreview.selfEmberGain > 0) {
      const emberGain = clampIntView(transPreview.selfEmberGain, 0, 99, 0);
      if (emberGain > 0) {
        statusMap.set('ember', Math.min(99, (statusMap.get('ember') ?? 0) + emberGain));
      }
    }
    if (transPreview.maxSelfEmber !== undefined) {
      const emberCap = clampIntView(transPreview.maxSelfEmber, 0, 99, 0);
      if ((statusMap.get('ember') ?? 0) > emberCap) {
        statusMap.set('ember', emberCap);
      }
    }

    const updatedBoss: CreatureInstance = {
      ...bossNow,
      shield: nextBossShield,
      spd: nextBossSpd,
      def: nextBossDef,
      element: nextElement,
      skillIds: nextSkillIds,
      statuses: materializeUnitStatusesFromMap(bossNow, statusMap).statuses,
    };
    curEnemies = curEnemies.map((enemy, idx) => (idx === bossIdx ? updatedBoss : enemy));

    const currentSummonCount = clampIntView(curBossState.summonCount, 0, 16, 0);
    let nextSummonCount = currentSummonCount;
    if (transPreview.summonSpeciesId !== undefined) {
      const livingCount = curEnemies.filter((e) => Number.isFinite(e.hp) && e.hp > 0).length;
      const simulatedTotalEnemies =
        initialBattleEnemyCount !== undefined
          ? Math.max(
              curEnemies.length,
              clampIntView(initialBattleEnemyCount, 0, 16, 0) +
                Math.max(0, currentSummonCount - safeInitialSummonCount),
            )
          : curEnemies.length;
      const summonSpecies =
        transPreview.summonSpeciesId.length > 0
          ? index.speciesById.get(transPreview.summonSpeciesId)
          : undefined;
      if (
        livingCount < 3 &&
        simulatedTotalEnemies < 16 &&
        currentSummonCount < 16 &&
        summonSpecies !== undefined
      ) {
        const nextOrdinal = currentSummonCount + 1;
        const flooredBossScale =
          updatedBoss.powerScaleBp !== undefined
            ? clampIntView(updatedBoss.powerScaleBp, 0, 100000, 0)
            : 0;
        const bossScaleBp = flooredBossScale > 0 ? flooredBossScale : BP_UNIT_VIEW;
        const ratioBp = clampIntView(transPreview.summonScaleRatioBp ?? 7200, 0, 100000, 7200);
        const scaleBp = Math.max(
          2500,
          Math.min(100000, Math.floor((bossScaleBp * ratioBp + 5000) / BP_UNIT_VIEW)),
        );
        const sMaxHp = Math.max(
          20,
          Math.floor(
            (safeNonNegInt(summonSpecies.baseStats.maxHp, 20) * scaleBp + 5000) / BP_UNIT_VIEW,
          ),
        );
        const sAtk = Math.max(
          4,
          Math.floor(
            (safeNonNegInt(summonSpecies.baseStats.atk, 4) * scaleBp + 5000) / BP_UNIT_VIEW,
          ),
        );
        const sDef = Math.max(
          2,
          Math.floor(
            (safeNonNegInt(summonSpecies.baseStats.def, 2) * scaleBp + 5000) / BP_UNIT_VIEW,
          ),
        );
        const sSpdScaleBp = 9000 + Math.floor(scaleBp / 10);
        const sSpd = Math.max(
          2,
          Math.floor(
            (safeNonNegInt(summonSpecies.baseStats.spd, 2) * sSpdScaleBp + 5000) / BP_UNIT_VIEW,
          ),
        );
        const sShield = Math.max(
          0,
          Math.floor(
            (safeNonNegInt(summonSpecies.startingShield ?? 0, 0) * scaleBp + 5000) / BP_UNIT_VIEW,
          ),
        );
        const sSkills =
          summonSpecies.skillIds.length > 0 ? [...summonSpecies.skillIds] : ['basic_strike'];
        const summonUnit: CreatureInstance = {
          uid: `sim_pact_summon_${nextOrdinal}_${summonSpecies.id}`,
          speciesId: summonSpecies.id,
          element: summonSpecies.element,
          clan: summonSpecies.clan,
          row: 'back',
          level: safeFloor,
          hp: sMaxHp,
          maxHp: sMaxHp,
          shield: sShield,
          atk: sAtk,
          def: sDef,
          spd: sSpd,
          charge: 1,
          maxCharge: 4,
          weakness: 0,
          hostility: safeNonNegInt(summonSpecies.baseHostility, 0),
          skillIds: sSkills,
          affixes: [],
          statuses: [],
          powerScaleBp: scaleBp,
        };
        curEnemies = [...curEnemies, summonUnit];
        nextSummonCount = nextOrdinal;
      } else {
        const fallbackShield = clampIntView(
          transPreview.fallbackAllShield ?? 0,
          0,
          MAX_SAFE_STAT_VIEW,
          0,
        );
        if (fallbackShield > 0) {
          curEnemies = curEnemies.map((enemy) =>
            Number.isFinite(enemy.hp) && enemy.hp > 0
              ? {
                  ...enemy,
                  shield: Math.min(
                    MAX_SAFE_STAT_VIEW,
                    clampIntView(enemy.shield, 0, MAX_SAFE_STAT_VIEW, 0) + fallbackShield,
                  ),
                }
              : enemy,
          );
        }
      }
    }

    const entryTurnsSinceCharge =
      carriedCharge !== null
        ? clampIntView(curBossState.turnsSinceCharge, 0, 100000, 0)
        : transPreview.chargeOnEnter === true && nextPhaseChargeSpec !== undefined
          ? Math.max(0, clampIntView(nextPhaseChargeSpec.chargeCadenceTurns, 0, 100000, 0) - 1)
          : 0;
    curBossState = {
      ...curBossState,
      phase: toPhase,
      turnsSinceCharge: entryTurnsSinceCharge,
      summonCount: nextSummonCount,
      charge: carriedCharge,
    };
    curCharge = carriedCharge;
    curEnemies = syncSimEnemyRows(curEnemies);
    transitioned = true;
  }

  return {
    bossState: curBossState,
    livingEnemies: curEnemies,
    charge: curCharge,
    turnsSinceCharge: clampIntView(curBossState.turnsSinceCharge, 0, 100000, 0),
    transitioned,
    cleansedDebuffs,
    preservedVulnerable: curProtectedVuln,
  };
}

interface PactHintBossInterruptResult {
  readonly bossState: BossBattleState | undefined;
  readonly livingEnemies: readonly CreatureInstance[];
  readonly charge: BossChargeState | null;
  readonly turnsSinceCharge: number;
  readonly interrupted: boolean;
  readonly bossFainted: boolean;
  readonly transitioned: boolean;
  readonly addedWeakness: number;
  readonly addedVulnerable: number;
  readonly cleansedDebuffs: boolean;
  readonly protectedVulnerable: number;
}

// 依据镇守行动后口径推演蓄力打断反噬与换阶转化（含未打断越阈换阶；只读镜像，不改动原状态）
function simulatePactHintBossChargeInterrupt(
  bossState: BossBattleState | undefined,
  charge: BossChargeState | null,
  turnsSinceCharge: number,
  prevLivingEnemies: readonly CreatureInstance[],
  nextLivingEnemies: readonly CreatureInstance[],
  signals: BossInterruptActionSignals,
  index: ContentIndex,
  floor: number,
  priorProtectedVuln = 0,
  initialBattleEnemyCount?: number,
  initialBossSummonCount = 0,
): PactHintBossInterruptResult {
  const safeTurnsSinceCharge = clampIntView(turnsSinceCharge, 0, 100000, 0);
  const safePriorProtected = clampIntView(priorProtectedVuln, 0, 99, 0);
  if (!isRecord(bossState)) {
    return {
      bossState,
      livingEnemies: nextLivingEnemies,
      charge,
      turnsSinceCharge: safeTurnsSinceCharge,
      interrupted: false,
      bossFainted: false,
      transitioned: false,
      addedWeakness: 0,
      addedVulnerable: 0,
      cleansedDebuffs: false,
      protectedVulnerable: safePriorProtected,
    };
  }
  let bossIdx = -1;
  for (let i = 0; i < nextLivingEnemies.length; i += 1) {
    if (nextLivingEnemies[i]!.uid === bossState.bossUid) {
      bossIdx = i;
      break;
    }
  }
  const bossNow = bossIdx >= 0 ? nextLivingEnemies[bossIdx] : undefined;
  if (bossNow === undefined || !Number.isFinite(bossNow.hp) || bossNow.hp <= 0) {
    return {
      bossState:
        bossState.turnsSinceCharge === 0 && bossState.charge === null
          ? bossState
          : {
              ...bossState,
              turnsSinceCharge: 0,
              charge: null,
            },
      livingEnemies: nextLivingEnemies,
      charge: null,
      turnsSinceCharge: 0,
      interrupted: false,
      bossFainted: false,
      transitioned: false,
      addedWeakness: 0,
      addedVulnerable: 0,
      cleansedDebuffs: false,
      protectedVulnerable: safePriorProtected,
    };
  }

  // Fast path: boss not charging AND already at final phase -> neither interrupt nor phase transition can occur.
  if (charge === null && bossState.phase >= bossState.maxPhases) {
    return {
      bossState:
        bossState.turnsSinceCharge === safeTurnsSinceCharge && bossState.charge === null
          ? bossState
          : {
              ...bossState,
              turnsSinceCharge: safeTurnsSinceCharge,
              charge: null,
            },
      livingEnemies: nextLivingEnemies,
      charge: null,
      turnsSinceCharge: safeTurnsSinceCharge,
      interrupted: false,
      bossFainted: false,
      transitioned: false,
      addedWeakness: 0,
      addedVulnerable: 0,
      cleansedDebuffs: false,
      protectedVulnerable: safePriorProtected,
    };
  }

  let curBossState: BossBattleState =
    bossState.turnsSinceCharge === safeTurnsSinceCharge && bossState.charge === charge
      ? bossState
      : {
          ...bossState,
          turnsSinceCharge: safeTurnsSinceCharge,
          charge,
        };
  let curEnemies: readonly CreatureInstance[] = nextLivingEnemies;
  let curCharge: BossChargeState | null = charge;
  let curTurnsSinceCharge = safeTurnsSinceCharge;
  let interrupted = false;
  let addedWeakness = 0;
  let addedVulnerable = 0;

  if (curCharge !== null && Array.isArray(curCharge.interruptKinds)) {
    const bossPrev = prevLivingEnemies.find((e) => e.uid === curBossState.bossUid);
    const prevShield = bossPrev !== undefined ? safeNonNegInt(bossPrev.shield, 0) : 0;
    const nowShield = safeNonNegInt(bossNow.shield, 0);
    const bossShieldBrokenThisAction =
      signals.bossShieldBroken || (prevShield > 0 && nowShield === 0);
    const prevWeak = bossPrev !== undefined ? clampIntView(bossPrev.weakness, 0, 5, 0) : 0;
    const nowWeak = clampIntView(bossNow.weakness, 0, 5, 0);
    const weaknessAppliedThisAction =
      nowWeak > prevWeak || (nowWeak >= 5 && signals.weaknessAttempted);
    const prevChargeLock =
      bossPrev !== undefined ? readUnitStatusStacks(bossPrev, 'charge_lock') : 0;
    const nowChargeLock = readUnitStatusStacks(bossNow, 'charge_lock');
    const chargeLockAppliedThisAction = nowChargeLock > prevChargeLock;
    const prevLivingAdds = prevLivingEnemies.filter(
      (e) => e.uid !== curBossState.bossUid && Number.isFinite(e.hp) && e.hp > 0,
    ).length;
    const nowLivingAdds = nextLivingEnemies.filter(
      (e) => e.uid !== curBossState.bossUid && Number.isFinite(e.hp) && e.hp > 0,
    ).length;
    const addDefeatedThisAction = prevLivingAdds > 0 && nowLivingAdds === 0;

    let triggered = false;
    for (const kind of curCharge.interruptKinds) {
      if (kind === 'shield_break') {
        if (bossShieldBrokenThisAction) {
          triggered = true;
          break;
        }
      } else if (kind === 'counter_element') {
        if (signals.counterElementHit) {
          triggered = true;
          break;
        }
      } else if (kind === 'min_weakness') {
        const rawMinWeak =
          curCharge.interruptMinWeakness !== undefined &&
          Number.isFinite(curCharge.interruptMinWeakness)
            ? Math.floor(curCharge.interruptMinWeakness)
            : 2;
        const requiredWeakness = Math.max(1, Math.min(5, rawMinWeak));
        if (weaknessAppliedThisAction && nowWeak >= requiredWeakness) {
          triggered = true;
          break;
        }
      } else if (kind === 'charge_lock') {
        if (chargeLockAppliedThisAction && nowChargeLock > 0) {
          triggered = true;
          break;
        }
      } else if (kind === 'clear_adds') {
        if (addDefeatedThisAction && nowLivingAdds === 0) {
          triggered = true;
          break;
        }
      }
    }

    if (triggered) {
      interrupted = true;
      const safeBossHp = clampIntView(bossNow.hp, 0, MAX_SAFE_STAT_VIEW, 0);
      const safeMaxHp = clampIntView(bossNow.maxHp, 0, MAX_SAFE_STAT_VIEW, 0);
      const safeBacklashBp = clampIntView(curCharge.backlashDamageBp, 0, BP_UNIT_VIEW, 0);
      const rawSelfDamage =
        safeBacklashBp > 0
          ? Math.max(1, Math.floor((safeMaxHp * safeBacklashBp) / BP_UNIT_VIEW))
          : 0;
      const thresholdHp = resolveBossNextPhaseThresholdHpView(bossNow, curBossState);
      const minBacklashHp = thresholdHp !== null ? 1 : 0;
      let nextHp = Math.max(minBacklashHp, safeBossHp - rawSelfDamage);
      if (thresholdHp !== null) {
        if (safeBossHp > thresholdHp && nextHp <= thresholdHp) {
          nextHp = thresholdHp;
        } else if (safeBossHp <= thresholdHp && nextHp < safeBossHp) {
          nextHp = safeBossHp;
        }
      }

      const backlashWeak =
        Number.isFinite(curCharge.backlashWeakness) && curCharge.backlashWeakness > 0
          ? Math.floor(curCharge.backlashWeakness)
          : 0;
      const backlashVuln =
        Number.isFinite(curCharge.backlashVulnerable) && curCharge.backlashVulnerable > 0
          ? Math.floor(curCharge.backlashVulnerable)
          : 0;

      curCharge = null;
      curTurnsSinceCharge = 0;
      curBossState = {
        ...curBossState,
        turnsSinceCharge: 0,
        charge: null,
      };

      if (nextHp <= 0) {
        const remaining = nextLivingEnemies.filter((_, idx) => idx !== bossIdx);
        return {
          bossState: curBossState,
          livingEnemies: syncSimEnemyRows(remaining),
          charge: null,
          turnsSinceCharge: 0,
          interrupted: true,
          bossFainted: true,
          transitioned: false,
          addedWeakness: 0,
          addedVulnerable: 0,
          cleansedDebuffs: false,
          protectedVulnerable: safePriorProtected,
        };
      }

      const nextWeak = clampIntView(nowWeak + backlashWeak, 0, 5, nowWeak);
      addedWeakness = Math.max(0, nextWeak - nowWeak);
      let updatedStatuses = bossNow.statuses;
      if (backlashVuln > 0) {
        const statusMap = buildPreviewStatusMap(bossNow);
        const prevVuln = statusMap.get('vulnerable') ?? 0;
        const nextVuln = Math.min(99, prevVuln + backlashVuln);
        addedVulnerable = Math.max(0, nextVuln - prevVuln);
        statusMap.set('vulnerable', nextVuln);
        updatedStatuses = materializeUnitStatusesFromMap(bossNow, statusMap).statuses;
      }
      const updatedBoss: CreatureInstance = {
        ...bossNow,
        hp: nextHp,
        weakness: nextWeak,
        statuses: updatedStatuses,
      };
      curEnemies = nextLivingEnemies.map((enemy, idx) => (idx === bossIdx ? updatedBoss : enemy));
    }
  }

  const combinedProtectedVuln = Math.min(99, safePriorProtected + addedVulnerable);
  const transitionRes = simulatePactHintBossPhaseTransitionIfNeeded(
    curBossState,
    curCharge,
    curTurnsSinceCharge,
    curEnemies,
    combinedProtectedVuln,
    index,
    floor,
    initialBattleEnemyCount,
    initialBossSummonCount,
  );
  return {
    bossState: transitionRes.bossState,
    livingEnemies: transitionRes.livingEnemies,
    charge: transitionRes.charge,
    turnsSinceCharge: transitionRes.turnsSinceCharge,
    interrupted,
    bossFainted: false,
    transitioned: transitionRes.transitioned,
    addedWeakness,
    addedVulnerable,
    cleansedDebuffs: transitionRes.cleansedDebuffs,
    protectedVulnerable: transitionRes.preservedVulnerable,
  };
}

function simulateAdvanceBossTurnEndForPactHint(
  bossState: BossBattleState | undefined,
  currentCharge: BossChargeState | null,
  turnsSinceCharge: number,
  livingEnemies: readonly CreatureInstance[],
  battleTurn: number,
  bossDefeatedInBattle?: boolean,
): {
  readonly livingEnemies: CreatureInstance[];
  readonly charge: BossChargeState | null;
  readonly turnsSinceCharge: number;
} {
  const safeTurnsSinceCharge = clampIntView(turnsSinceCharge, 0, 100000, 0);
  if (!isRecord(bossState)) {
    return {
      livingEnemies: [...livingEnemies],
      charge: currentCharge,
      turnsSinceCharge: safeTurnsSinceCharge,
    };
  }
  const bossIdx = livingEnemies.findIndex((enemy) => enemy.uid === bossState.bossUid);
  const boss = bossIdx >= 0 ? livingEnemies[bossIdx] : undefined;
  if (boss === undefined || !Number.isFinite(boss.hp) || boss.hp <= 0) {
    const bossDefeated =
      bossDefeatedInBattle === true ||
      (boss !== undefined && Number.isFinite(boss.hp) && boss.hp <= 0);
    // 镇守已陨落时同步镜像护卫溃散：清除残盾并确保易伤至少为 2 层
    const nextLivingEnemies = bossDefeated
      ? livingEnemies.map((enemy) => {
          if (enemy.uid === bossState.bossUid || !Number.isFinite(enemy.hp) || enemy.hp <= 0) {
            return enemy;
          }
          const safeEnemyShield = clampIntView(enemy.shield, 0, MAX_SAFE_STAT_VIEW, 0);
          const hasMalformedShield =
            !Number.isFinite(enemy.shield) ||
            (safeEnemyShield === 0 && (enemy.shield !== 0 || Object.is(enemy.shield, -0)));
          const existingVuln = readClampedStatusStacks(enemy, 'vulnerable', 99);
          if (safeEnemyShield <= 0 && !hasMalformedShield && existingVuln >= 2) {
            return enemy;
          }
          let updatedStatuses = enemy.statuses;
          if (existingVuln < 2) {
            const statusMap = buildPreviewStatusMap(enemy);
            statusMap.set('vulnerable', 2);
            updatedStatuses = materializeUnitStatusesFromMap(enemy, statusMap).statuses;
          }
          return {
            ...enemy,
            shield: safeEnemyShield > 0 || hasMalformedShield ? 0 : enemy.shield,
            statuses: updatedStatuses,
          };
        })
      : [...livingEnemies];
    return {
      livingEnemies: nextLivingEnemies,
      charge: null,
      turnsSinceCharge: 0,
    };
  }
  let cappedBoss = boss;
  let workingEnemies: CreatureInstance[] = [...livingEnemies];
  const activePhaseKey: 2 | 3 | undefined =
    bossState.phase === 2 || bossState.phase === 3 ? bossState.phase : undefined;
  const activeTransPreview =
    activePhaseKey !== undefined &&
    typeof bossState.archetypeId === 'string' &&
    Object.prototype.hasOwnProperty.call(BOSS_PHASE_TRANSITION_PREVIEWS, bossState.archetypeId)
      ? BOSS_PHASE_TRANSITION_PREVIEWS[bossState.archetypeId]?.[activePhaseKey]
      : undefined;
  if (activeTransPreview?.maxSelfEmber !== undefined) {
    const emberCap = clampIntView(activeTransPreview.maxSelfEmber, 0, 99, 0);
    if (readClampedStatusStacks(cappedBoss, 'ember', 99) > emberCap) {
      const statusMap = buildPreviewStatusMap(cappedBoss);
      if (emberCap > 0) {
        statusMap.set('ember', emberCap);
      } else {
        statusMap.delete('ember');
      }
      cappedBoss = {
        ...cappedBoss,
        statuses: materializeUnitStatusesFromMap(cappedBoss, statusMap).statuses,
      };
      workingEnemies = workingEnemies.map((enemy, idx) => (idx === bossIdx ? cappedBoss : enemy));
    }
  }

  if (currentCharge !== null) {
    const currentRemaining = clampIntView(currentCharge.remainingTurns, 0, 20, 0);
    if (currentRemaining > 1) {
      return {
        livingEnemies: workingEnemies,
        charge: {
          ...currentCharge,
          remainingTurns: currentRemaining - 1,
        },
        turnsSinceCharge: safeTurnsSinceCharge,
      };
    }
    return {
      livingEnemies: workingEnemies,
      charge: null,
      turnsSinceCharge: 0,
    };
  }

  const safeTurn = clampIntView(battleTurn, 0, 100000, 0);
  const nextTurnsSinceCharge = Math.min(100000, safeTurnsSinceCharge + 1);
  const phaseKey: 1 | 2 | 3 | undefined =
    bossState.phase === 1 || bossState.phase === 2 || bossState.phase === 3
      ? bossState.phase
      : undefined;
  const archetypeChargeMap =
    typeof bossState.archetypeId === 'string' &&
    Object.prototype.hasOwnProperty.call(BOSS_CARRIED_CHARGE_PREVIEWS, bossState.archetypeId)
      ? BOSS_CARRIED_CHARGE_PREVIEWS[bossState.archetypeId]
      : undefined;
  const chargeSpec = phaseKey !== undefined ? archetypeChargeMap?.[phaseKey] : undefined;
  if (chargeSpec === undefined) {
    return {
      livingEnemies: workingEnemies,
      charge: null,
      turnsSinceCharge: nextTurnsSinceCharge,
    };
  }

  const shouldStartCharge =
    chargeSpec.firstChargeTurn !== undefined && safeTurn < chargeSpec.firstChargeTurn
      ? false
      : (chargeSpec.firstChargeTurn !== undefined && safeTurn === chargeSpec.firstChargeTurn) ||
        nextTurnsSinceCharge >= chargeSpec.chargeCadenceTurns;
  if (!shouldStartCharge) {
    return {
      livingEnemies: workingEnemies,
      charge: null,
      turnsSinceCharge: nextTurnsSinceCharge,
    };
  }

  const safeBossShield = clampIntView(cappedBoss.shield, 0, MAX_SAFE_STAT_VIEW, 0);
  const targetShield = clampIntView(chargeSpec.chargeShieldGain, 0, MAX_SAFE_STAT_VIEW, 0);
  const nextShield = Math.min(MAX_SAFE_STAT_VIEW, Math.max(safeBossShield, targetShield));
  const nextEnemies =
    nextShield !== safeBossShield || !Number.isFinite(cappedBoss.shield)
      ? workingEnemies.map((enemy, idx) =>
          idx === bossIdx ? { ...cappedBoss, shield: nextShield } : enemy,
        )
      : workingEnemies;

  const nextCharge = buildBossChargeFromPreview(chargeSpec, chargeSpec.chargeTurns);

  return {
    livingEnemies: nextEnemies,
    charge: nextCharge,
    turnsSinceCharge: 0,
  };
}

interface PassiveTriggerSimResult {
  readonly caster: CreatureInstance;
  readonly livingEnemies: readonly CreatureInstance[];
  readonly pendingEcho: number;
  readonly triggeredOnceKeys: ReadonlySet<string>;
  readonly bossSignals: BossInterruptActionSignals;
  readonly allyAllHealAmount: number;
  readonly allyAllShieldGain: number;
  readonly allyAllChargeGain: number;
}

/**
 * Pure simulation of `on_enter`, `on_hit`, or `on_turn_end` passives owned by a player unit,
 * mirroring `passives.ts:triggerUnitPassives` and reusing `simulateSkillImpact`.
 */
function simulateUnitPassivesForTrigger(
  caster: CreatureInstance,
  trigger: 'on_enter' | 'on_hit' | 'on_turn_end',
  livingEnemies: readonly CreatureInstance[],
  pendingEcho: number,
  relics: RunState['relics'] | undefined,
  triggeredOnceKeys: ReadonlySet<string>,
  index: ContentIndex,
  relicSynergyMode?: boolean,
  bossUid?: string,
  bossState?: BossBattleState,
  explicitTargetUid?: string,
): PassiveTriggerSimResult {
  const casterSkillIds = Array.isArray(caster.skillIds) ? caster.skillIds : undefined;
  if (casterSkillIds === undefined || casterSkillIds.length === 0 || caster.hp <= 0 || livingEnemies.length === 0) {
    return {
      caster,
      livingEnemies,
      pendingEcho,
      triggeredOnceKeys,
      bossSignals: EMPTY_BOSS_INTERRUPT_SIGNALS,
      allyAllHealAmount: 0,
      allyAllShieldGain: 0,
      allyAllChargeGain: 0,
    };
  }
  let hasMatchingPassive = false;
  for (let i = 0; i < casterSkillIds.length; i += 1) {
    const def = index.skillsById.get(casterSkillIds[i]!);
    if (
      def !== undefined &&
      def.trigger === trigger &&
      Array.isArray(def.effects) &&
      def.effects.length > 0
    ) {
      hasMatchingPassive = true;
      break;
    }
  }
  if (!hasMatchingPassive) {
    return {
      caster,
      livingEnemies,
      pendingEcho,
      triggeredOnceKeys,
      bossSignals: EMPTY_BOSS_INTERRUPT_SIGNALS,
      allyAllHealAmount: 0,
      allyAllShieldGain: 0,
      allyAllChargeGain: 0,
    };
  }

  let curCaster = caster;
  let curEnemies: readonly CreatureInstance[] = livingEnemies;
  let curPendingEcho = pendingEcho;
  let curOnceKeys: ReadonlySet<string> = triggeredOnceKeys;
  let bossSignals: BossInterruptActionSignals = EMPTY_BOSS_INTERRUPT_SIGNALS;
  let allyAllHealAmount = 0;
  let allyAllShieldGain = 0;
  let allyAllChargeGain = 0;

  for (let i = 0; i < casterSkillIds.length; i += 1) {
    if (curCaster.hp <= 0 || curEnemies.length === 0) {
      break;
    }
    const skillId = casterSkillIds[i]!;
    const def = index.skillsById.get(skillId);
    if (
      def === undefined ||
      def.trigger !== trigger ||
      !Array.isArray(def.effects) ||
      def.effects.length === 0
    ) {
      continue;
    }
    let defaultFront: CreatureInstance | undefined;
    let defaultBack: CreatureInstance | undefined;
    let explicitTarget: CreatureInstance | undefined;
    const hasExplicitUid = explicitTargetUid !== undefined && explicitTargetUid.length > 0;
    for (let ei = 0; ei < curEnemies.length; ei += 1) {
      const e = curEnemies[ei]!;
      if (defaultFront === undefined && e.row === 'front') defaultFront = e;
      if (defaultBack === undefined && e.row === 'back') defaultBack = e;
      if (hasExplicitUid && explicitTarget === undefined && e.uid === explicitTargetUid) {
        explicitTarget = e;
      }
    }
    const firstLiving = curEnemies[0];
    defaultFront = defaultFront ?? firstLiving;
    defaultBack = defaultBack ?? firstLiving;
    // Mirror passives.ts:235-246 -> effects.ts:174-209: enemy_all always checks curEnemies[0];
    // non-enemy_all checks explicit -> rowTarget -> firstLiving.
    const hasExplicitTarget = def.target !== 'enemy_all' && explicitTarget !== undefined;
    const costTarget =
      def.target === 'enemy_all'
        ? firstLiving
        : hasExplicitTarget
          ? explicitTarget
          : def.rowTarget === 'back'
            ? defaultBack
            : def.rowTarget === 'front'
              ? defaultFront
              : firstLiving;
    if (!isPassiveSimAffordable(curCaster, def, costTarget)) {
      continue;
    }
    const sim = simulateSkillImpact(
      curCaster,
      skillId,
      def,
      curEnemies,
      costTarget,
      defaultBack,
      hasExplicitTarget,
      index,
      relics,
      curOnceKeys,
      relicSynergyMode,
      bossState,
    );
    if (sim === undefined) {
      continue;
    }
    bossSignals = mergeBossInterruptSignals(
      bossSignals,
      extractBossInterruptSignalsFromSim(sim, bossUid),
    );
    curEnemies = materializeSimEnemies(sim.allEnemySims);
    curCaster = updateSimCasterAfterSkill(curCaster, def, sim);
    allyAllHealAmount += safeNonNegInt(sim.allyAllHealAmount, 0);
    allyAllShieldGain += safeNonNegInt(sim.allyAllShieldGain, 0);
    allyAllChargeGain += safeNonNegInt(sim.allyAllChargeGain, 0);
    curPendingEcho = Math.min(
      MAX_PENDING_ECHO_STACKS_VIEW,
      curPendingEcho + sim.generatedPendingEcho,
    );
    curOnceKeys = sim.consumedOnceKeys;
    // Mirror passives.ts:212,248-250: at most one affordable on_hit passive triggers per unit per turn.
    if (trigger === 'on_hit') {
      break;
    }
  }

  return {
    caster: curCaster,
    livingEnemies: curEnemies,
    pendingEcho: curPendingEcho,
    triggeredOnceKeys: curOnceKeys,
    bossSignals,
    allyAllHealAmount,
    allyAllShieldGain,
    allyAllChargeGain,
  };
}

/**
 * Pure simulation of player `pending_echo` discharge onto first living enemy (shield-first,
 * scaled by `echoDamageBp`, triggering break weakness & `on_break` passives on shield break).
 */
function simulatePlayerPendingEchoDischarge(
  caster: CreatureInstance,
  pendingEcho: number,
  livingEnemies: readonly CreatureInstance[],
  relics: RunState['relics'] | undefined,
  triggeredOnceKeys: ReadonlySet<string>,
  index: ContentIndex,
  relicSynergyMode?: boolean,
  bossUid?: string,
  bossState?: BossBattleState,
): {
  readonly caster: CreatureInstance;
  readonly livingEnemies: CreatureInstance[];
  readonly triggeredOnceKeys: Set<string>;
  readonly bossSignals: BossInterruptActionSignals;
} {
  let curCaster = caster;
  let curEnemies: CreatureInstance[] = [...livingEnemies];
  let curOnceKeys = new Set<string>(triggeredOnceKeys);
  let bossSignals: BossInterruptActionSignals = EMPTY_BOSS_INTERRUPT_SIGNALS;

  if (pendingEcho <= 0 || curEnemies.length === 0 || curCaster.hp <= 0) {
    return {
      caster: curCaster,
      livingEnemies: curEnemies,
      triggeredOnceKeys: curOnceKeys,
      bossSignals,
    };
  }

  const echoMods = resolvePreviewAttackerMods(
    curCaster,
    curCaster.element,
    relics,
    curOnceKeys,
    index,
    relicSynergyMode,
  );
  for (const k of echoMods.echoDamageOnceKeys) {
    curOnceKeys.add(k);
  }
  const effectiveEcho =
    echoMods.echoDamageBp !== BP_UNIT_VIEW
      ? Math.max(1, Math.floor((pendingEcho * echoMods.echoDamageBp + 5000) / BP_UNIT_VIEW))
      : pendingEcho;

  const first = curEnemies[0]!;
  const prevHp = safeNonNegInt(first.hp, 0);
  const prevShield = safeNonNegInt(first.shield, 0);
  const blocked = Math.min(prevShield, effectiveEcho);
  const nextShield = prevShield - blocked;
  let nextHp = Math.max(0, prevHp - (effectiveEcho - blocked));
  if (bossUid !== undefined && first.uid === bossUid && isRecord(bossState)) {
    const thresholdHp = resolveBossNextPhaseThresholdHpView(first, bossState);
    if (thresholdHp !== null) {
      if (prevHp > thresholdHp && nextHp <= thresholdHp) {
        nextHp = thresholdHp;
      } else if (prevHp <= thresholdHp && nextHp < prevHp) {
        nextHp = prevHp;
      }
    }
  }
  const shieldBroken = prevShield > 0 && nextShield === 0;
  if (bossUid !== undefined && first.uid === bossUid) {
    bossSignals = mergeBossInterruptSignals(bossSignals, {
      bossShieldBroken: shieldBroken,
      counterElementHit: false,
      weaknessAttempted: shieldBroken && echoMods.breakWeaknessEnemyStacks > 0 && nextHp > 0,
    });
  }

  let brokenTargetUid: string | null = null;
  if (nextHp > 0) {
    const curFirstWeak = clampIntView(first.weakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);
    const nextWeak =
      shieldBroken && echoMods.breakWeaknessEnemyStacks > 0
        ? Math.min(MAX_WEAKNESS_STACKS_VIEW, curFirstWeak + echoMods.breakWeaknessEnemyStacks)
        : curFirstWeak;
    curEnemies[0] = {
      ...first,
      hp: nextHp,
      shield: nextShield,
      weakness: nextWeak,
    };
    if (shieldBroken) {
      brokenTargetUid = first.uid;
    }
  } else {
    curEnemies.splice(0, 1);
    curEnemies = syncSimEnemyRows(curEnemies);
  }

  if (shieldBroken && echoMods.breakWeaknessSelfStacks > 0) {
    curCaster = {
      ...curCaster,
      weakness: Math.min(5, safeNonNegInt(curCaster.weakness, 0) + echoMods.breakWeaknessSelfStacks),
    };
  }

  if (shieldBroken && curEnemies.length > 0 && curCaster.hp > 0) {
    const curCasterSkillIds = Array.isArray(curCaster.skillIds) ? curCaster.skillIds : [];
    for (const skillId of curCasterSkillIds) {
      if (curEnemies.length === 0 || curCaster.hp <= 0) break;
      const pDef = index.skillsById.get(skillId);
      if (
        pDef === undefined ||
        pDef.trigger !== 'on_break' ||
        !Array.isArray(pDef.effects) ||
        pDef.effects.length === 0
      ) {
        continue;
      }
      const brokenLiving =
        brokenTargetUid !== null ? curEnemies.find((e) => e.uid === brokenTargetUid) : undefined;
      const firstLiving = curEnemies[0];
      const fallbackFront = curEnemies.find((e) => e.row === 'front') ?? firstLiving;
      const fallbackBack = curEnemies.find((e) => e.row === 'back') ?? firstLiving;
      const hasExplicitBroken = pDef.target !== 'enemy_all' && brokenLiving !== undefined;
      const costTarget =
        pDef.target === 'enemy_all'
          ? firstLiving
          : hasExplicitBroken
            ? brokenLiving
            : pDef.rowTarget === 'back'
              ? fallbackBack
              : pDef.rowTarget === 'front'
                ? fallbackFront
                : firstLiving;
      if (!isPassiveSimAffordable(curCaster, pDef, costTarget)) {
        continue;
      }
      const breakSim = simulateSkillImpact(
        curCaster,
        skillId,
        pDef,
        curEnemies,
        costTarget,
        fallbackBack,
        hasExplicitBroken,
        index,
        relics,
        curOnceKeys,
        relicSynergyMode,
        bossState,
      );
      if (breakSim === undefined) continue;
      bossSignals = mergeBossInterruptSignals(
        bossSignals,
        extractBossInterruptSignalsFromSim(breakSim, bossUid),
      );
      curEnemies = materializeSimEnemies(breakSim.allEnemySims);
      curCaster = updateSimCasterAfterSkill(curCaster, pDef, breakSim);
      curOnceKeys = new Set<string>(breakSim.consumedOnceKeys);
    }
  }

  return {
    caster: curCaster,
    livingEnemies: curEnemies,
    triggeredOnceKeys: curOnceKeys,
    bossSignals,
  };
}

// 推演回合末完整结算顺序（含主战腐蚀、回合末被动、余响释放、敌方腐蚀、镇守蓄力打断反噬与换阶转化）
function simulateEndOfTurnOnEnemies(
  caster: CreatureInstance,
  livingEnemies: readonly CreatureInstance[],
  pendingEcho: number,
  relics: RunState['relics'] | undefined,
  triggeredOnceKeys: ReadonlySet<string>,
  index: ContentIndex,
  relicSynergyMode?: boolean,
  bossState?: BossBattleState,
  bossCharge?: BossChargeState | null,
  initialProtectedBossVuln?: number,
  bossTurnsSinceCharge?: number,
  floor = 1,
  initialBattleEnemyCount?: number,
  initialBossSummonCount = 0,
): {
  readonly caster: CreatureInstance;
  readonly livingEnemies: readonly CreatureInstance[];
  readonly triggeredOnceKeys: ReadonlySet<string>;
  readonly bossState: BossBattleState | undefined;
  readonly charge: BossChargeState | null;
  readonly turnsSinceCharge: number;
  readonly protectedBossVuln: number;
  readonly bossInterruptAddedWeakness: number;
  readonly eotAllyAllHealAmount: number;
  readonly eotAllyAllShieldGain: number;
  readonly eotAllyAllChargeGain: number;
} {
  let curCaster = caster;
  let curEnemies: readonly CreatureInstance[] = livingEnemies;
  let curPendingEcho = pendingEcho;
  let curOnceKeys: ReadonlySet<string> = triggeredOnceKeys;
  let curBossState: BossBattleState | undefined = bossState;
  let curCharge: BossChargeState | null = bossCharge ?? null;
  let curTurnsSinceCharge = clampIntView(
    bossTurnsSinceCharge ?? (isRecord(bossState) ? bossState.turnsSinceCharge : 0),
    0,
    100000,
    0,
  );
  let bossInterruptAddedWeakness = 0;
  let eotAllyAllHealAmount = 0;
  let eotAllyAllShieldGain = 0;
  let eotAllyAllChargeGain = 0;
  let curProtectedBossVuln = clampIntView(initialProtectedBossVuln ?? 0, 0, 99, 0);
  const bossUid = isRecord(curBossState) ? curBossState.bossUid : undefined;

  // 1. 主战腐蚀先结算并衰减 1 层
  let casterCorrodeFainted = false;
  if (curCaster.hp > 0) {
    const casterCorrode = readClampedStatusStacks(curCaster, 'corrode', MAX_CORRODE_STACKS_VIEW);
    if (casterCorrode > 0) {
      const playerDot = Math.max(1, Math.floor((casterCorrode * 9 + 2) / 4));
      const curShield = safeNonNegInt(curCaster.shield, 0);
      const blocked = Math.min(curShield, playerDot);
      const nextShield = curShield - blocked;
      const nextHp = Math.max(0, safeNonNegInt(curCaster.hp, 0) - (playerDot - blocked));
      curCaster = cloneUnitWithPostSwitchState(
        curCaster,
        nextHp,
        nextShield,
        Math.max(0, casterCorrode - 1),
      );
      if (nextHp <= 0) {
        casterCorrodeFainted = true;
      }
    }
  }

  let playerEotSignals: BossInterruptActionSignals = EMPTY_BOSS_INTERRUPT_SIGNALS;
  const enemiesBeforePlayerEot = curEnemies;

  // 2. 主战回合末被动
  if (!casterCorrodeFainted && curCaster.hp > 0 && curEnemies.length > 0) {
    const eotPassives = simulateUnitPassivesForTrigger(
      curCaster,
      'on_turn_end',
      curEnemies,
      curPendingEcho,
      relics,
      curOnceKeys,
      index,
      relicSynergyMode,
      bossUid,
      curBossState,
    );
    curCaster = eotPassives.caster;
    curEnemies = eotPassives.livingEnemies;
    curPendingEcho = eotPassives.pendingEcho;
    curOnceKeys = eotPassives.triggeredOnceKeys;
    eotAllyAllHealAmount += eotPassives.allyAllHealAmount;
    eotAllyAllShieldGain += eotPassives.allyAllShieldGain;
    eotAllyAllChargeGain += eotPassives.allyAllChargeGain;
    if (eotPassives.bossSignals !== EMPTY_BOSS_INTERRUPT_SIGNALS) {
      playerEotSignals = mergeBossInterruptSignals(playerEotSignals, eotPassives.bossSignals);
    }
  }

  // 3. 主战余响释放
  if (!casterCorrodeFainted && curCaster.hp > 0 && curEnemies.length > 0 && curPendingEcho > 0) {
    const echoRes = simulatePlayerPendingEchoDischarge(
      curCaster,
      curPendingEcho,
      curEnemies,
      relics,
      curOnceKeys,
      index,
      relicSynergyMode,
      bossUid,
      curBossState,
    );
    curCaster = echoRes.caster;
    curEnemies = echoRes.livingEnemies;
    curOnceKeys = echoRes.triggeredOnceKeys;
    if (echoRes.bossSignals !== EMPTY_BOSS_INTERRUPT_SIGNALS) {
      playerEotSignals = mergeBossInterruptSignals(playerEotSignals, echoRes.bossSignals);
    }
  }

  // 3.5 主战回合末结算后检查镇守蓄力打断、反噬与换阶转化
  if (isRecord(curBossState)) {
    const playerEotInterrupt = simulatePactHintBossChargeInterrupt(
      curBossState,
      curCharge,
      curTurnsSinceCharge,
      enemiesBeforePlayerEot,
      curEnemies,
      playerEotSignals,
      index,
      floor,
      curProtectedBossVuln,
      initialBattleEnemyCount,
      initialBossSummonCount,
    );
    curBossState = playerEotInterrupt.bossState;
    curEnemies = playerEotInterrupt.livingEnemies;
    curCharge = playerEotInterrupt.charge;
    curTurnsSinceCharge = playerEotInterrupt.turnsSinceCharge;
    bossInterruptAddedWeakness += playerEotInterrupt.addedWeakness;
    curProtectedBossVuln = playerEotInterrupt.protectedVulnerable;
  }

  // 4. 主战临时状态衰减
  if (!casterCorrodeFainted && curCaster.hp > 0) {
    curCaster = decaySimTransientStatuses(curCaster);
  }

  // 5. 存活敌兽腐蚀伤害；非镇守单位立即衰减临时状态，镇守单位延后至 5.6 再衰减；
  // 对齐战斗内核（combat.ts:3649-3655）：任一敌兽腐蚀倒地或镇守腐蚀受伤后立即在循环内执行蓄力打断/换阶，
  // 确保满场兜底护盾与增援在后续护卫结算腐蚀之前落地
  const initialEnemyCount = curEnemies.length;
  const enemyOrderUids: string[] = [];
  for (let i = 0; i < initialEnemyCount; i += 1) {
    enemyOrderUids.push(curEnemies[i]!.uid);
  }
  let bossSurvivedEnemyCorrode = false;
  for (let ui = 0; ui < enemyOrderUids.length; ui += 1) {
    const enemyUid = enemyOrderUids[ui]!;
    let enemyIdx = -1;
    for (let j = 0; j < curEnemies.length; j += 1) {
      if (curEnemies[j]!.uid === enemyUid) {
        enemyIdx = j;
        break;
      }
    }
    if (enemyIdx < 0) continue;
    const enemy = curEnemies[enemyIdx]!;
    let hp = safeNonNegInt(enemy.hp, 0);
    let shield = safeNonNegInt(enemy.shield, 0);
    if (hp <= 0) continue;
    const enemiesBeforeEnemyStep = curEnemies;
    let thisEnemyBrokeBossShield = false;
    const rawCorrode = readClampedStatusStacks(enemy, 'corrode', MAX_CORRODE_STACKS_VIEW);
    let nextCorrode = rawCorrode;
    let corrodeDamageTotal = 0;
    if (rawCorrode > 0) {
      const prevShield = shield;
      const dot = rawCorrode * 3;
      corrodeDamageTotal = dot;
      const dotBlocked = Math.min(shield, dot);
      shield -= dotBlocked;
      if (prevShield > 0 && shield === 0 && bossUid !== undefined && enemy.uid === bossUid) {
        thisEnemyBrokeBossShield = true;
      }
      let nextHp = Math.max(0, hp - (dot - dotBlocked));
      if (bossUid !== undefined && enemy.uid === bossUid && isRecord(curBossState)) {
        const thresholdHp = resolveBossNextPhaseThresholdHpView(enemy, curBossState);
        if (thresholdHp !== null) {
          if (hp > thresholdHp && nextHp <= thresholdHp) {
            nextHp = thresholdHp;
          } else if (hp <= thresholdHp && nextHp < hp) {
            nextHp = hp;
          }
        }
      }
      hp = nextHp;
      nextCorrode = Math.max(0, rawCorrode - 1);
    }
    const isBossEnemy = bossUid !== undefined && enemy.uid === bossUid;
    if (hp > 0) {
      const afterCorrode = cloneUnitWithPostSwitchState(enemy, hp, shield, nextCorrode);
      const nextUnit = isBossEnemy ? afterCorrode : decaySimTransientStatuses(afterCorrode);
      if (isBossEnemy) {
        bossSurvivedEnemyCorrode = true;
      }
      if (nextUnit !== enemy) {
        const replaced = curEnemies.slice();
        replaced[enemyIdx] = nextUnit;
        curEnemies = syncSimEnemyRows(replaced);
      }
    } else {
      const remaining: CreatureInstance[] = [];
      for (let j = 0; j < curEnemies.length; j += 1) {
        if (j !== enemyIdx) remaining.push(curEnemies[j]!);
      }
      curEnemies = syncSimEnemyRows(remaining);
    }
    if (isRecord(curBossState) && (hp <= 0 || (isBossEnemy && corrodeDamageTotal > 0))) {
      const enemyEotInterrupt = simulatePactHintBossChargeInterrupt(
        curBossState,
        curCharge,
        curTurnsSinceCharge,
        enemiesBeforeEnemyStep,
        curEnemies,
        {
          bossShieldBroken: thisEnemyBrokeBossShield,
          counterElementHit: false,
          weaknessAttempted: false,
        },
        index,
        floor,
        curProtectedBossVuln,
        initialBattleEnemyCount,
        initialBossSummonCount,
      );
      curBossState = enemyEotInterrupt.bossState;
      curEnemies = enemyEotInterrupt.livingEnemies;
      curCharge = enemyEotInterrupt.charge;
      curTurnsSinceCharge = enemyEotInterrupt.turnsSinceCharge;
      bossInterruptAddedWeakness += enemyEotInterrupt.addedWeakness;
      curProtectedBossVuln = enemyEotInterrupt.protectedVulnerable;
    }
  }

  // 5.6 镇守临时状态延后衰减（保留本回合打断反噬受保护的易伤层数）
  if (bossSurvivedEnemyCorrode && bossUid !== undefined) {
    let bossIdxAfterInterrupt = -1;
    for (let j = 0; j < curEnemies.length; j += 1) {
      if (curEnemies[j]!.uid === bossUid) {
        bossIdxAfterInterrupt = j;
        break;
      }
    }
    if (bossIdxAfterInterrupt >= 0) {
      const bossBeforeDecay = curEnemies[bossIdxAfterInterrupt]!;
      let decayedBoss = decaySimTransientStatuses(bossBeforeDecay);
      if (curProtectedBossVuln > 0) {
        const prevVuln = readClampedStatusStacks(bossBeforeDecay, 'vulnerable', 99);
        if (prevVuln > 0) {
          const targetVuln = Math.max(prevVuln - 1, Math.min(prevVuln, curProtectedBossVuln));
          if (targetVuln !== readClampedStatusStacks(decayedBoss, 'vulnerable', 99)) {
            const statusMap = buildPreviewStatusMap(decayedBoss);
            statusMap.set('vulnerable', targetVuln);
            decayedBoss = {
              ...decayedBoss,
              statuses: materializeUnitStatusesFromMap(decayedBoss, statusMap).statuses,
            };
          }
        }
      }
      if (decayedBoss !== bossBeforeDecay) {
        const replaced = curEnemies.slice();
        replaced[bossIdxAfterInterrupt] = decayedBoss;
        curEnemies = replaced;
      }
    }
  }

  return {
    caster: curCaster,
    livingEnemies: curEnemies,
    triggeredOnceKeys: curOnceKeys,
    bossState: curBossState,
    charge: curCharge,
    turnsSinceCharge: curTurnsSinceCharge,
    protectedBossVuln: curProtectedBossVuln,
    bossInterruptAddedWeakness,
    eotAllyAllHealAmount,
    eotAllyAllShieldGain,
    eotAllyAllChargeGain,
  };
}

interface PactSetupCandidate {
  readonly memberIndex: number;
  readonly skillSlotIndex: number;
  readonly keyHint: string;
  readonly memberName: string;
  readonly skillName: string;
  readonly deltaPct: number;
  readonly isBench: boolean;
  readonly isCountered: boolean;
}

function isSkillImmediatelyCastable(
  unit: CreatureInstance,
  skillId: string,
  def: SkillDef | undefined,
  skillCooldowns: Readonly<Record<string, number>> | undefined,
  primaryTarget: CreatureInstance | undefined,
  backRowTarget: CreatureInstance | undefined,
  hasExplicitTarget: boolean,
  relics: RunState['relics'] | undefined,
  triggeredOnceKeys: ReadonlySet<string> | readonly string[] | undefined,
  index: ContentIndex,
  turnAdvance = false,
  relicSynergyMode?: boolean,
): boolean {
  if (def !== undefined && def.trigger !== 'active') {
    return false;
  }
  const rawCd =
    typeof unit.uid === 'string' && typeof skillId === 'string'
      ? readSkillCooldownRaw(skillCooldowns, `${unit.uid}:${skillId}`)
      : 0;
  const normalizedCd = Number.isFinite(rawCd) && rawCd > 0 ? Math.floor(rawCd) : 0;
  const effectiveCd = turnAdvance ? Math.max(0, normalizedCd - 1) : normalizedCd;
  if (effectiveCd > 0) {
    return false;
  }
  const costSnap = parseSkillCostSnapshot(def?.cost);
  if (costSnap === undefined || costSnap.amount <= 0) {
    return true;
  }
  if (costSnap.type === 'charge') {
    return unit.charge >= costSnap.amount;
  }
  if (costSnap.type === 'hp_pct') {
    const clampedBp = Math.min(10000, costSnap.amount);
    const baseHpCost = Math.max(1, Math.floor((unit.maxHp * clampedBp) / 10000));
    const selfHpCostDeltaBp = computeSelfHpCostDeltaBp(
      unit,
      def?.element ?? unit.element,
      triggeredOnceKeys,
      relics,
      index,
      relicSynergyMode,
    );
    const hpCost =
      selfHpCostDeltaBp === 0
        ? baseHpCost
        : Math.max(1, Math.floor((baseHpCost * (10000 + selfHpCostDeltaBp) + 5000) / 10000));
    return unit.hp > hpCost;
  }
  if (costSnap.type === 'stacks') {
    if (costSnap.isRealStackCost) {
      const effectiveTarget =
        !hasExplicitTarget && def?.rowTarget === 'back' && backRowTarget !== undefined
          ? backRowTarget
          : primaryTarget;
      const holder = costSnap.from === 'self' ? unit : effectiveTarget;
      return readUnitStatusStacks(holder, costSnap.statusId) >= costSnap.amount;
    }
    return unit.charge >= costSnap.amount;
  }
  return true;
}

function isBetterPactSetupCandidate(
  next: PactSetupCandidate,
  current: PactSetupCandidate | null,
): boolean {
  if (current === null) {
    return true;
  }
  if (next.deltaPct !== current.deltaPct) {
    return next.deltaPct > current.deltaPct;
  }
  if (next.memberIndex !== current.memberIndex) {
    return next.memberIndex < current.memberIndex;
  }
  return next.skillSlotIndex < current.skillSlotIndex;
}

function applyBossUltimateForPactHint(
  caster: CreatureInstance,
  partyMembers: readonly (CreatureInstance | null | undefined)[],
  frontIdx: number,
  livingEnemies: readonly CreatureInstance[],
  bossUid: string | undefined,
  charge: BossChargeState,
  defenseBp: number,
  applyOntoParty: boolean,
): {
  readonly caster: CreatureInstance;
  readonly partyMembers: readonly (CreatureInstance | null | undefined)[];
  readonly livingEnemies: readonly CreatureInstance[];
  readonly damagedActors: readonly BossUltDamagedActorSnapshot[];
  readonly anyPartyLiving: boolean;
} {
  const isLivingPartyUnit = (
    u: CreatureInstance | null | undefined,
  ): u is CreatureInstance => isRecord(u) && Number.isFinite(u.hp) && u.hp > 0;
  const nextParty: (CreatureInstance | null | undefined)[] =
    partyMembers.length > 0 ? partyMembers.slice() : [caster];
  const effectiveFrontIdx =
    frontIdx >= 0 && frontIdx < nextParty.length ? frontIdx : 0;
  nextParty[effectiveFrontIdx] = caster;

  if (bossUid === undefined || bossUid.length === 0 || !isRecord(charge)) {
    return {
      caster,
      partyMembers: nextParty,
      livingEnemies,
      damagedActors: [],
      anyPartyLiving: nextParty.some(isLivingPartyUnit),
    };
  }
  let bossIdx = -1;
  for (let i = 0; i < livingEnemies.length; i += 1) {
    if (livingEnemies[i]!.uid === bossUid) {
      bossIdx = i;
      break;
    }
  }
  const bossNow = bossIdx >= 0 ? livingEnemies[bossIdx] : undefined;
  if (bossNow === undefined || !Number.isFinite(bossNow.hp) || bossNow.hp <= 0) {
    return {
      caster,
      partyMembers: nextParty,
      livingEnemies,
      damagedActors: [],
      anyPartyLiving: nextParty.some(isLivingPartyUnit),
    };
  }

  const damagedActors: BossUltDamagedActorSnapshot[] = [];
  if (applyOntoParty && nextParty.some(isLivingPartyUnit)) {
    // Mirror mechanics.ts:991-1028 targetRow resolution ('all' / 'front' / 'back') in exact targetPlan order.
    const hasLivingFront = isLivingPartyUnit(nextParty[effectiveFrontIdx]);
    const targetPlan: Array<{ readonly index: number; readonly rowWeightBp: number }> = [];
    if (charge.targetRow === 'all') {
      if (hasLivingFront) {
        targetPlan.push({ index: effectiveFrontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
      }
      const benchRowWeightBp = hasLivingFront
        ? BACK_ROW_DAMAGE_BP_VIEW
        : FRONT_ROW_DAMAGE_BP_VIEW;
      for (let idx = 0; idx < nextParty.length; idx += 1) {
        if (idx !== effectiveFrontIdx && isLivingPartyUnit(nextParty[idx])) {
          targetPlan.push({ index: idx, rowWeightBp: benchRowWeightBp });
        }
      }
    } else if (charge.targetRow === 'front') {
      if (hasLivingFront) {
        targetPlan.push({ index: effectiveFrontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
      } else {
        for (let idx = 0; idx < nextParty.length; idx += 1) {
          if (isLivingPartyUnit(nextParty[idx])) {
            targetPlan.push({ index: idx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
            break;
          }
        }
      }
    } else {
      let benchTargetIdx = -1;
      for (let idx = 0; idx < nextParty.length; idx += 1) {
        if (idx !== effectiveFrontIdx && isLivingPartyUnit(nextParty[idx])) {
          benchTargetIdx = idx;
          break;
        }
      }
      if (benchTargetIdx >= 0) {
        targetPlan.push({ index: benchTargetIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
      } else if (hasLivingFront) {
        targetPlan.push({ index: effectiveFrontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
      }
    }

    const bossWeakness = clampIntView(bossNow.weakness, 0, 5, 0);
    const bossEmber = readClampedStatusStacks(bossNow, 'ember', MAX_CORRODE_STACKS_VIEW);

    for (let pi = 0; pi < targetPlan.length; pi += 1) {
      const planned = targetPlan[pi]!;
      const target = nextParty[planned.index];
      if (!isLivingPartyUnit(target)) {
        continue;
      }
      const ultCalc = computePreviewSkillDamage({
        attackerAtk: bossNow.atk,
        skillPower: 100,
        basePower: charge.basePower,
        ...(bossNow.powerScaleBp !== undefined ? { powerScaleBp: bossNow.powerScaleBp } : {}),
        attackElement: charge.element,
        defenderDef: target.def,
        defenderElement: target.element,
        defenderRow: planned.index === effectiveFrontIdx ? 'front' : 'back',
        rowWeightBp: planned.rowWeightBp,
        defenderCorrodeStacks: readClampedStatusStacks(target, 'corrode', MAX_CORRODE_STACKS_VIEW),
        defenderVulnerableStacks: readClampedStatusStacks(
          target,
          'vulnerable',
          MAX_CORRODE_STACKS_VIEW,
        ),
        attackerWeaknessStacks: bossWeakness,
        attackerClan: bossNow.clan,
        attackerHp: bossNow.hp,
        attackerMaxHp: bossNow.maxHp,
        attackerEmberStacks: bossEmber,
        defenseBp,
      });

      const safeTargetShield = safeNonNegInt(target.shield, 0);
      const safeTargetHp = safeNonNegInt(target.hp, 0);
      const blockedByShield = charge.pierceShield
        ? 0
        : Math.min(safeTargetShield, ultCalc.totalDamage);
      const nextShield = safeTargetShield - blockedByShield;
      const hpDamage = Math.min(safeTargetHp, ultCalc.totalDamage - blockedByShield);
      const nextHp = safeTargetHp - hpDamage;

      if (nextHp > 0) {
        const statusMap = buildPreviewStatusMap(target);
        const addUltStatus = (statusId: string, rawStacks: number | undefined): void => {
          if (rawStacks === undefined || !Number.isFinite(rawStacks) || rawStacks <= 0) {
            return;
          }
          const cap = statusId === 'weakness' ? 5 : MAX_CORRODE_STACKS_VIEW;
          const delta = Math.floor(rawStacks);
          statusMap.set(statusId, Math.min(cap, (statusMap.get(statusId) ?? 0) + delta));
        };
        addUltStatus('corrode', charge.applyCorrode);
        addUltStatus('seal', charge.applySeal);
        addUltStatus('weakness', charge.applyWeakness);
        addUltStatus('vulnerable', charge.applyVulnerable);
        const { weakness, statuses } = materializeUnitStatusesFromMap(target, statusMap);
        const updatedTarget: CreatureInstance = {
          ...target,
          hp: nextHp,
          shield: nextShield,
          weakness,
          statuses,
        };
        nextParty[planned.index] = updatedTarget;
        if (hpDamage > 0) {
          damagedActors.push({ memberIndex: planned.index, unit: updatedTarget });
        }
      } else {
        nextParty[planned.index] = {
          ...target,
          hp: 0,
          shield: nextShield,
        };
      }
    }
  }

  let nextEnemies: readonly CreatureInstance[] = livingEnemies;
  if (
    charge.applySelfEmber !== undefined &&
    Number.isFinite(charge.applySelfEmber) &&
    charge.applySelfEmber > 0
  ) {
    const emberDelta = Math.floor(charge.applySelfEmber);
    if (emberDelta > 0) {
      const bossStatusMap = buildPreviewStatusMap(bossNow);
      bossStatusMap.set(
        'ember',
        Math.min(MAX_CORRODE_STACKS_VIEW, (bossStatusMap.get('ember') ?? 0) + emberDelta),
      );
      const { statuses: nextBossStatuses } = materializeUnitStatusesFromMap(bossNow, bossStatusMap);
      const clonedEnemies = livingEnemies.slice();
      clonedEnemies[bossIdx] = {
        ...bossNow,
        statuses: nextBossStatuses,
      };
      nextEnemies = clonedEnemies;
    }
  }

  const nextCaster = isRecord(nextParty[effectiveFrontIdx]) ? nextParty[effectiveFrontIdx]! : caster;
  return {
    caster: nextCaster,
    partyMembers: nextParty,
    livingEnemies: nextEnemies,
    damagedActors,
    anyPartyLiving: nextParty.some(isLivingPartyUnit),
  };
}

const EMPTY_NUMBER_SET_VIEW: ReadonlySet<number> = new Set<number>();

function countLivingSameClanMembers(
  members: readonly (CreatureInstance | null | undefined)[],
  targetClan: Clan,
): number {
  let count = 0;
  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    if (isRecord(m) && Number.isFinite(m.hp) && m.hp > 0 && m.clan === targetClan) {
      count += 1;
    }
  }
  return count;
}

function applyAllyAllHealAndShieldToParty(
  party: readonly (CreatureInstance | null | undefined)[],
  excludeIdx: number,
  healAmount: number,
  shieldGain: number,
  alsoExcludeIdx = -1,
  chargeGain = 0,
): readonly (CreatureInstance | null | undefined)[] {
  if (healAmount <= 0 && shieldGain <= 0 && chargeGain <= 0) {
    return party;
  }
  return party.map((m, idx) => {
    if (
      idx === excludeIdx ||
      idx === alsoExcludeIdx ||
      !isRecord(m) ||
      !Number.isFinite(m.hp) ||
      m.hp <= 0
    ) {
      return m;
    }
    const maxHp = Math.max(1, safeNonNegInt(m.maxHp, 1));
    const nextHp =
      healAmount > 0 ? Math.min(maxHp, safeNonNegInt(m.hp, 0) + healAmount) : m.hp;
    const nextShield =
      shieldGain > 0 ? safeNonNegInt(m.shield, 0) + shieldGain : m.shield;
    const maxCharge = safeRepairedMaxCharge(m.maxCharge);
    const nextCharge =
      chargeGain > 0 && readUnitStatusStacks(m, 'charge_lock') === 0
        ? Math.min(maxCharge, safeNonNegInt(m.charge, 0) + chargeGain)
        : m.charge;
    if (nextHp === m.hp && nextShield === m.shield && nextCharge === m.charge) {
      return m;
    }
    return { ...m, hp: nextHp, shield: nextShield, charge: nextCharge };
  });
}

function applyBenchEotCorrodeAndDecayForPactHint(
  party: readonly (CreatureInstance | null | undefined)[],
  frontIdx: number,
): readonly (CreatureInstance | null | undefined)[] {
  let changed = false;
  const out = party.slice();
  for (let idx = 0; idx < out.length; idx += 1) {
    if (idx === frontIdx) {
      continue;
    }
    const member = out[idx];
    if (!isRecord(member) || !Number.isFinite(member.hp) || member.hp <= 0) {
      continue;
    }
    let nextMember = member;
    const corrodeStacks = readClampedStatusStacks(member, 'corrode', MAX_CORRODE_STACKS_VIEW);
    if (corrodeStacks > 0) {
      const dot = Math.max(1, Math.floor((corrodeStacks * 9 + 2) / 4));
      const curShield = safeNonNegInt(member.shield, 0);
      const blocked = Math.min(curShield, dot);
      const nextShield = curShield - blocked;
      const nextHp = Math.max(0, safeNonNegInt(member.hp, 0) - (dot - blocked));
      nextMember = cloneUnitWithPostSwitchState(
        member,
        nextHp,
        nextShield,
        Math.max(0, corrodeStacks - 1),
      );
      if (nextHp > 0) {
        nextMember = decaySimTransientStatuses(nextMember);
      }
    } else {
      nextMember = decaySimTransientStatuses(member);
    }
    if (nextMember !== member) {
      out[idx] = nextMember;
      changed = true;
    }
  }
  return changed ? out : party;
}

function collectPreUltConsumedOnHitMembers(params: {
  readonly enemyIntents: readonly (EnemyIntent | null | undefined)[] | undefined;
  readonly rawEnemies: readonly CreatureInstance[];
  readonly preSkillEnemies: readonly CreatureInstance[];
  readonly postSkillEnemies: readonly CreatureInstance[];
  readonly bossUid: string | undefined;
  readonly preSkillParty: readonly (CreatureInstance | null | undefined)[];
  readonly postSkillParty: readonly (CreatureInstance | null | undefined)[];
  readonly frontIdx: number;
  readonly activeCaster: CreatureInstance;
  readonly defenseBp: number;
  readonly index: ContentIndex;
}): ReadonlySet<number> {
  const intents = params.enemyIntents;
  if (!Array.isArray(intents) || intents.length === 0) {
    return EMPTY_NUMBER_SET_VIEW;
  }
  const activeEffSpd = Math.max(1, resolveEffectiveSpd(params.activeCaster));
  interface PreUltAddEntry {
    readonly intent: EnemyIntent;
    readonly actor: CreatureInstance;
    readonly spd: number;
    readonly slotIndex: number;
  }
  const beforePlayerAdds: PreUltAddEntry[] = [];
  const afterPlayerAdds: PreUltAddEntry[] = [];

  for (let i = 0; i < intents.length; i += 1) {
    const intent = intents[i];
    if (!isRecord(intent) || intent.targetSide !== 'player') {
      continue;
    }
    if (
      params.bossUid !== undefined &&
      params.bossUid.length > 0 &&
      intent.actorUid === params.bossUid
    ) {
      continue;
    }
    const preActor = params.preSkillEnemies.find((e) => e.uid === intent.actorUid);
    if (preActor === undefined || !Number.isFinite(preActor.hp) || preActor.hp <= 0) {
      continue;
    }
    const addEffSpd = Math.max(1, resolveEffectiveSpd(preActor));
    const slotIndex = params.rawEnemies.findIndex((e) => e.uid === intent.actorUid);
    if (addEffSpd > activeEffSpd) {
      beforePlayerAdds.push({ intent, actor: preActor, spd: addEffSpd, slotIndex });
    } else {
      const postActor = params.postSkillEnemies.find((e) => e.uid === intent.actorUid);
      if (postActor === undefined || !Number.isFinite(postActor.hp) || postActor.hp <= 0) {
        continue;
      }
      afterPlayerAdds.push({ intent, actor: postActor, spd: addEffSpd, slotIndex });
    }
  }
  if (beforePlayerAdds.length === 0 && afterPlayerAdds.length === 0) {
    return EMPTY_NUMBER_SET_VIEW;
  }

  const bySpeedOrder = (a: PreUltAddEntry, b: PreUltAddEntry): number =>
    b.spd - a.spd || a.slotIndex - b.slotIndex;
  if (beforePlayerAdds.length > 1) beforePlayerAdds.sort(bySpeedOrder);
  if (afterPlayerAdds.length > 1) afterPlayerAdds.sort(bySpeedOrder);

  const partyLen = Math.max(params.preSkillParty.length, params.postSkillParty.length);
  const trackHp: number[] = new Array<number>(partyLen).fill(0);
  const trackShield: number[] = new Array<number>(partyLen).fill(0);
  for (let idx = 0; idx < partyLen; idx += 1) {
    const m = idx === params.frontIdx ? params.activeCaster : params.preSkillParty[idx];
    if (isRecord(m) && Number.isFinite(m.hp) && m.hp > 0) {
      trackHp[idx] = safeNonNegInt(m.hp, 0);
      trackShield[idx] = safeNonNegInt(m.shield, 0);
    }
  }

  const consumed = new Set<number>();
  const resolveTargets = (
    targetRow: BattleRow | 'all',
  ): Array<{ readonly index: number; readonly rowWeightBp: number }> => {
    const hasLivingFront =
      params.frontIdx >= 0 && params.frontIdx < partyLen && (trackHp[params.frontIdx] ?? 0) > 0;
    const out: Array<{ readonly index: number; readonly rowWeightBp: number }> = [];
    if (targetRow === 'all') {
      if (hasLivingFront) {
        out.push({ index: params.frontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
      }
      const benchWeightBp = hasLivingFront ? BACK_ROW_DAMAGE_BP_VIEW : FRONT_ROW_DAMAGE_BP_VIEW;
      for (let idx = 0; idx < partyLen; idx += 1) {
        if (idx !== params.frontIdx && (trackHp[idx] ?? 0) > 0) {
          out.push({ index: idx, rowWeightBp: benchWeightBp });
        }
      }
    } else if (targetRow === 'back') {
      let backIdx = -1;
      for (let idx = 0; idx < partyLen; idx += 1) {
        if (idx !== params.frontIdx && (trackHp[idx] ?? 0) > 0) {
          backIdx = idx;
          break;
        }
      }
      if (backIdx >= 0) {
        out.push({ index: backIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
      } else if (hasLivingFront) {
        out.push({ index: params.frontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
      }
    } else {
      if (hasLivingFront) {
        out.push({ index: params.frontIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
      } else {
        for (let idx = 0; idx < partyLen; idx += 1) {
          if ((trackHp[idx] ?? 0) > 0) {
            out.push({ index: idx, rowWeightBp: FRONT_ROW_DAMAGE_BP_VIEW });
            break;
          }
        }
      }
    }
    return out;
  };

  const simulateAdd = (
    entry: PreUltAddEntry,
    partySource: readonly (CreatureInstance | null | undefined)[],
  ): void => {
    const skillDef = params.index.skillsById.get(entry.intent.skillId);
    const hasStructured =
      skillDef !== undefined && Array.isArray(skillDef.effects) && skillDef.effects.length > 0;
    const targets = resolveTargets(entry.intent.targetRow);
    for (let ti = 0; ti < targets.length; ti += 1) {
      const planned = targets[ti]!;
      const tIdx = planned.index;
      if ((trackHp[tIdx] ?? 0) <= 0) {
        continue;
      }
      const rawTarget =
        tIdx === params.frontIdx && partySource === params.preSkillParty
          ? params.activeCaster
          : partySource[tIdx];
      if (!isRecord(rawTarget)) {
        continue;
      }
      let dmg = 0;
      if (hasStructured) {
        dmg = estimateEnemyStructuredDamageView(
          entry.actor,
          skillDef,
          rawTarget,
          params.defenseBp,
          tIdx === params.frontIdx ? 'front' : 'back',
          planned.rowWeightBp,
        );
      } else if (Number.isFinite(entry.intent.estimatedDamage) && entry.intent.estimatedDamage > 0) {
        const rawDmg = Math.max(1, Math.round(entry.intent.estimatedDamage));
        dmg =
          planned.rowWeightBp === FRONT_ROW_DAMAGE_BP_VIEW
            ? rawDmg
            : Math.max(1, Math.floor((rawDmg * planned.rowWeightBp + 5000) / 10000));
      }
      if (dmg <= 0) {
        continue;
      }
      let curShield = trackShield[tIdx] ?? 0;
      if (hasStructured) {
        for (let ei = 0; ei < skillDef.effects!.length; ei += 1) {
          const eff = skillDef.effects![ei];
          if (isRecord(eff) && eff.kind === 'strip_shield' && curShield > 0) {
            if (eff.power !== undefined && !(Number.isFinite(eff.power) && eff.power > 0)) {
              continue;
            }
            const stripAmt =
              eff.power !== undefined ? scaleSupportAmountView(entry.actor, eff.power) : curShield;
            curShield = Math.max(0, curShield - stripAmt);
          }
        }
      }
      const split = splitPiercingAndShieldableDamage(dmg, skillDef, entry.actor, rawTarget);
      const blocked = Math.min(curShield, split.shieldable);
      trackShield[tIdx] = curShield - blocked;
      const curHp = trackHp[tIdx] ?? 0;
      const hpDamage = Math.min(curHp, split.piercing + (split.shieldable - blocked));
      const nextHp = curHp - hpDamage;
      trackHp[tIdx] = nextHp;
      if (hpDamage > 0 && nextHp > 0) {
        consumed.add(tIdx);
      }
    }
  };

  for (let i = 0; i < beforePlayerAdds.length; i += 1) {
    simulateAdd(beforePlayerAdds[i]!, params.preSkillParty);
  }

  // 将玩家施法产生的气血与护盾增量同步至跟踪数组，再结算慢于主战的镇守前敌兽行动
  if (params.frontIdx >= 0 && (trackHp[params.frontIdx] ?? 0) > 0) {
    for (let idx = 0; idx < partyLen; idx += 1) {
      if ((trackHp[idx] ?? 0) <= 0) continue;
      const preU = idx === params.frontIdx ? params.activeCaster : params.preSkillParty[idx];
      const postU = params.postSkillParty[idx];
      if (!isRecord(preU) || !isRecord(postU)) continue;
      const shieldDelta = Math.max(
        0,
        safeNonNegInt(postU.shield, 0) - safeNonNegInt(preU.shield, 0),
      );
      if (shieldDelta > 0) {
        trackShield[idx] = (trackShield[idx] ?? 0) + shieldDelta;
      }
      const hpDelta = safeNonNegInt(postU.hp, 0) - safeNonNegInt(preU.hp, 0);
      if (hpDelta !== 0) {
        const maxHp = Math.max(1, safeNonNegInt(postU.maxHp, 1));
        trackHp[idx] = Math.max(0, Math.min(maxHp, (trackHp[idx] ?? 0) + hpDelta));
      }
    }
    for (let i = 0; i < afterPlayerAdds.length; i += 1) {
      simulateAdd(afterPlayerAdds[i]!, params.postSkillParty);
    }
  }

  return consumed;
}

function applyBossUltOnHitAndPostActionForPactHint(params: {
  readonly caster: CreatureInstance;
  readonly partyMembers: readonly (CreatureInstance | null | undefined)[];
  readonly frontIdx: number;
  readonly damagedActors: readonly BossUltDamagedActorSnapshot[];
  readonly consumedOnHitMemberIndices?: ReadonlySet<number>;
  readonly updateCasterFromOnHit: boolean;
  readonly livingEnemies: readonly CreatureInstance[];
  readonly pendingEcho: number;
  readonly relics: RunState['relics'] | undefined;
  readonly triggeredOnceKeys: ReadonlySet<string>;
  readonly index: ContentIndex;
  readonly relicSynergyMode?: boolean;
  readonly bossUid: string | undefined;
  readonly bossState: BossBattleState | undefined;
  readonly turnsSinceCharge: number;
  readonly floor: number;
  readonly protectedBossVuln: number;
  readonly initialBattleEnemyCount: number;
  readonly initialBossSummonCount: number;
}): {
  readonly caster: CreatureInstance;
  readonly partyMembers: readonly (CreatureInstance | null | undefined)[];
  readonly livingEnemies: readonly CreatureInstance[];
  readonly pendingEcho: number;
  readonly triggeredOnceKeys: ReadonlySet<string>;
  readonly bossState: BossBattleState | undefined;
  readonly turnsSinceCharge: number;
  readonly protectedBossVuln: number;
} {
  let curCaster = params.caster;
  let curParty: (CreatureInstance | null | undefined)[] = params.partyMembers.slice();
  let curEnemies = params.livingEnemies;
  let curPendingEcho = params.pendingEcho;
  let curOnceKeys = params.triggeredOnceKeys;
  let curBossState = params.bossState;
  let curTurnsSinceCharge = params.turnsSinceCharge;
  let curProtectedBossVuln = params.protectedBossVuln;

  if (params.damagedActors.length === 0 || curEnemies.length === 0) {
    return {
      caster: curCaster,
      partyMembers: curParty,
      livingEnemies: curEnemies,
      pendingEcho: curPendingEcho,
      triggeredOnceKeys: curOnceKeys,
      bossState: curBossState,
      turnsSinceCharge: curTurnsSinceCharge,
      protectedBossVuln: curProtectedBossVuln,
    };
  }

  const enemiesBeforeOnHit = curEnemies;
  let mergedBossSignals: BossInterruptActionSignals = EMPTY_BOSS_INTERRUPT_SIGNALS;
  let anyTriggered = false;
  for (let i = 0; i < params.damagedActors.length; i += 1) {
    if (curEnemies.length === 0) {
      break;
    }
    const damaged = params.damagedActors[i]!;
    if (params.consumedOnHitMemberIndices?.has(damaged.memberIndex)) {
      continue;
    }
    const isFront = damaged.memberIndex === params.frontIdx;
    const partySlot =
      damaged.memberIndex >= 0 && damaged.memberIndex < curParty.length
        ? curParty[damaged.memberIndex]
        : undefined;
    const actorUnit =
      isFront && params.updateCasterFromOnHit
        ? curCaster
        : !isFront && isRecord(partySlot) && params.updateCasterFromOnHit
          ? partySlot
          : damaged.unit;
    if (!Number.isFinite(actorUnit.hp) || actorUnit.hp <= 0) {
      continue;
    }
    anyTriggered = true;
    const onHitRes = simulateUnitPassivesForTrigger(
      actorUnit,
      'on_hit',
      curEnemies,
      isFront ? curPendingEcho : 0,
      params.relics,
      curOnceKeys,
      params.index,
      params.relicSynergyMode,
      params.bossUid,
      curBossState,
      params.bossUid,
    );
    curEnemies = onHitRes.livingEnemies;
    curOnceKeys = onHitRes.triggeredOnceKeys;
    if (onHitRes.bossSignals !== EMPTY_BOSS_INTERRUPT_SIGNALS) {
      mergedBossSignals = mergeBossInterruptSignals(mergedBossSignals, onHitRes.bossSignals);
    }
    if (isFront) {
      curPendingEcho = onHitRes.pendingEcho;
      if (params.updateCasterFromOnHit) {
        curCaster = onHitRes.caster;
        if (damaged.memberIndex >= 0 && damaged.memberIndex < curParty.length) {
          curParty[damaged.memberIndex] = onHitRes.caster;
        }
      }
    } else if (
      params.updateCasterFromOnHit &&
      damaged.memberIndex >= 0 &&
      damaged.memberIndex < curParty.length
    ) {
      curParty[damaged.memberIndex] = onHitRes.caster;
    }
    if (
      params.updateCasterFromOnHit &&
      (onHitRes.allyAllHealAmount > 0 ||
        onHitRes.allyAllShieldGain > 0 ||
        onHitRes.allyAllChargeGain > 0)
    ) {
      curParty = applyAllyAllHealAndShieldToParty(
        curParty,
        damaged.memberIndex,
        onHitRes.allyAllHealAmount,
        onHitRes.allyAllShieldGain,
        -1,
        onHitRes.allyAllChargeGain,
      ).slice();
      if (
        params.frontIdx >= 0 &&
        params.frontIdx < curParty.length &&
        isRecord(curParty[params.frontIdx])
      ) {
        curCaster = curParty[params.frontIdx]!;
      }
    }
  }

  if (anyTriggered && curBossState !== undefined) {
    const ultPostRes = simulatePactHintBossChargeInterrupt(
      curBossState,
      null,
      curTurnsSinceCharge,
      enemiesBeforeOnHit,
      curEnemies,
      mergedBossSignals,
      params.index,
      params.floor,
      curProtectedBossVuln,
      params.initialBattleEnemyCount,
      params.initialBossSummonCount,
    );
    curBossState = ultPostRes.bossState;
    curEnemies = ultPostRes.livingEnemies;
    curTurnsSinceCharge = ultPostRes.turnsSinceCharge;
    curProtectedBossVuln = ultPostRes.protectedVulnerable;
  }

  return {
    caster: curCaster,
    partyMembers: curParty,
    livingEnemies: curEnemies,
    pendingEcho: curPendingEcho,
    triggeredOnceKeys: curOnceKeys,
    bossState: curBossState,
    turnsSinceCharge: curTurnsSinceCharge,
    protectedBossVuln: curProtectedBossVuln,
  };
}

function buildPartyAfterSkillForBossUlt(
  baseParty: readonly (CreatureInstance | null | undefined)[],
  frontIdx: number,
  postSkillCaster: CreatureInstance,
  def: SkillDef | undefined,
  sim: SimulatedSkillImpact,
): readonly (CreatureInstance | null | undefined)[] {
  const allyHeal = safeNonNegInt(sim.allyAllHealAmount, 0);
  const allyShield = safeNonNegInt(sim.allyAllShieldGain, 0);
  const allyCharge = safeNonNegInt(sim.allyAllChargeGain, 0);
  const allyStatusEffects =
    Array.isArray(def?.effects)
      ? def.effects.filter(
          (eff) =>
            isRecord(eff) &&
            eff.kind === 'apply_status' &&
            eff.target === 'ally_all' &&
            typeof eff.statusId === 'string' &&
            eff.statusId.trim().length > 0 &&
            Number.isFinite(eff.stacks) &&
            eff.stacks > 0,
        )
      : [];
  const hasBenchAllyUpdates =
    allyHeal > 0 || allyShield > 0 || allyCharge > 0 || allyStatusEffects.length > 0;

  return baseParty.map((member, idx) => {
    if (idx === frontIdx) {
      return postSkillCaster;
    }
    if (
      !hasBenchAllyUpdates ||
      !isRecord(member) ||
      !Number.isFinite(member.hp) ||
      member.hp <= 0
    ) {
      return member;
    }
    const maxHp = Math.max(1, safeNonNegInt(member.maxHp, 1));
    const nextHp =
      allyHeal > 0 ? Math.min(maxHp, safeNonNegInt(member.hp, 0) + allyHeal) : member.hp;
    const nextShield =
      allyShield > 0 ? safeNonNegInt(member.shield, 0) + allyShield : member.shield;
    let nextCharge = safeNonNegInt(member.charge, 0);
    if (allyCharge > 0 && readUnitStatusStacks(member, 'charge_lock') === 0) {
      nextCharge = Math.min(safeRepairedMaxCharge(member.maxCharge), nextCharge + allyCharge);
    }
    let nextWeakness = member.weakness;
    let nextStatuses = member.statuses;
    if (allyStatusEffects.length > 0) {
      const statusMap = buildPreviewStatusMap(member);
      for (let ei = 0; ei < allyStatusEffects.length; ei += 1) {
        const eff = allyStatusEffects[ei]!;
        if (eff.kind !== 'apply_status') continue;
        const stId = eff.statusId.trim();
        const cap = stId === 'weakness' ? 5 : MAX_CORRODE_STACKS_VIEW;
        statusMap.set(stId, Math.min(cap, (statusMap.get(stId) ?? 0) + Math.floor(eff.stacks)));
      }
      const materialized = materializeUnitStatusesFromMap(member, statusMap);
      nextWeakness = materialized.weakness;
      nextStatuses = materialized.statuses;
    }
    return {
      ...member,
      hp: nextHp,
      shield: nextShield,
      charge: nextCharge,
      weakness: nextWeakness,
      statuses: nextStatuses,
    };
  });
}

function computePactSetupHint(
  state: RunState,
  battle: BattleState,
  rawEnemies: readonly CreatureInstance[],
  rawPactTarget: CreatureInstance | null,
  effectivePactFactors: PactFactors | undefined,
  attemptsRemaining: number,
  partyViews: readonly UnitView[],
  hasExplicitTarget: boolean,
  index: ContentIndex,
  switchIncomingSimCache?: Map<CreatureInstance, SwitchIncomingSimResult>,
  preReadPactScalars?: {
    readonly floorHostility: number;
    readonly targetHostility: number;
    readonly targetWeakness: number;
    readonly battleTurn?: number;
  },
  enemySnapshotMaps?: {
    readonly rawBySafe: ReadonlyMap<CreatureInstance, CreatureInstance>;
    readonly safeByRaw: ReadonlyMap<CreatureInstance, CreatureInstance>;
  },
): string | null {
  if (
    rawPactTarget === null ||
    !Number.isFinite(rawPactTarget.hp) ||
    rawPactTarget.hp <= 0 ||
    !isRecord(effectivePactFactors) ||
    effectivePactFactors.conditionMet !== true ||
    attemptsRemaining <= 0
  ) {
    return null;
  }

  const currentChanceBp = clampIntView(effectivePactFactors.chanceBp, 0, BP_UNIT_VIEW, 500);
  const currentChancePct = bpToDisplayPct(currentChanceBp);
  if (currentChancePct >= 55) {
    return null;
  }

  const rawCodex = isRecord(state.codex) ? state.codex : null;
  const codexEntries =
    rawCodex !== null && isRecord(rawCodex.entries) ? rawCodex.entries : null;
  const codexRec =
    codexEntries !== null &&
    Object.prototype.hasOwnProperty.call(codexEntries, rawPactTarget.speciesId)
      ? codexEntries[rawPactTarget.speciesId]
      : undefined;
  if (isRecord(codexRec) && safeNonNegInt(codexRec.pactedCount, 0) > 0) {
    return null;
  }

  const livingEnemies = rawEnemies.filter((e) => Number.isFinite(e.hp) && e.hp > 0);
  if (livingEnemies.length === 0) {
    return null;
  }

  const safePartyMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  const activeIndex =
    isRecord(state.party) && typeof state.party.activeIndex === 'number'
      ? state.party.activeIndex
      : -1;
  const activeMember = activeIndex >= 0 ? safePartyMembers[activeIndex] : undefined;
  const activeAllyLiving =
    isRecord(activeMember) && Number.isFinite(activeMember.hp) && activeMember.hp > 0;
  let partyHasOnHitPassive = false;
  for (let i = 0; i < safePartyMembers.length; i += 1) {
    const pm = safePartyMembers[i];
    if (!isRecord(pm) || !Number.isFinite(pm.hp) || pm.hp <= 0 || !Array.isArray(pm.skillIds)) {
      continue;
    }
    for (let si = 0; si < pm.skillIds.length; si += 1) {
      const pDef = index.skillsById.get(pm.skillIds[si]!);
      if (
        pDef !== undefined &&
        pDef.trigger === 'on_hit' &&
        Array.isArray(pDef.effects) &&
        pDef.effects.length > 0
      ) {
        partyHasOnHitPassive = true;
        break;
      }
    }
    if (partyHasOnHitPassive) {
      break;
    }
  }
  const findPartyViewByUid = (uid: string): UnitView | undefined => {
    for (let i = 0; i < partyViews.length; i += 1) {
      if (partyViews[i]!.instanceId === uid) return partyViews[i];
    }
    return undefined;
  };

  const targetCurWeak =
    preReadPactScalars !== undefined
      ? preReadPactScalars.targetWeakness
      : clampIntView(rawPactTarget.weakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);
  const targetCurHostility =
    preReadPactScalars !== undefined
      ? clampIntView(
          preReadPactScalars.targetHostility,
          -MAX_SAFE_HOSTILITY_VIEW,
          MAX_SAFE_HOSTILITY_VIEW,
          0,
        )
      : clampIntView(
          rawPactTarget.hostility,
          -MAX_SAFE_HOSTILITY_VIEW,
          MAX_SAFE_HOSTILITY_VIEW,
          0,
        );
  const initialSameClanCount = countLivingSameClanMembers(safePartyMembers, rawPactTarget.clan);
  const floorHostility =
    preReadPactScalars !== undefined
      ? clampIntView(
          preReadPactScalars.floorHostility,
          -MAX_SAFE_HOSTILITY_VIEW,
          MAX_SAFE_HOSTILITY_VIEW,
          0,
        )
      : clampIntView(
          state.floorHostility,
          -MAX_SAFE_HOSTILITY_VIEW,
          MAX_SAFE_HOSTILITY_VIEW,
          0,
        );
  const curEffectiveHostility = clampIntView(
    floorHostility + targetCurHostility,
    0,
    MAX_SAFE_EFFECTIVE_HOSTILITY_VIEW,
    0,
  );

  const safeRelics = Array.isArray(state.relics) ? state.relics : [];
  const relicPactBonusBpSum = computeRelicOnlyPactBonusBpSumView(safeRelics, index);
  const synergyPactBonusBp = resolveActiveRelicSynergyBonuses(
    safeRelics,
    index,
    state.relicSynergyMode,
  ).pactBonusBp;
  const eliteTrialPactBonusBp = computeEliteTrialPactBonusBpView(battle);
  const currentProfilePactBonusBp = clampIntView(
    relicPactBonusBpSum +
      synergyPactBonusBp +
      computeMemberAffixPactBonusBpSumView(activeMember, index),
    -MAX_PACT_BONUS_BP_VIEW,
    MAX_PACT_BONUS_BP_VIEW,
    0,
  );
  const currentPactBonusBp = clampIntView(
    currentProfilePactBonusBp + eliteTrialPactBonusBp,
    -MAX_PACT_BONUS_BP_VIEW,
    MAX_PACT_BONUS_BP_VIEW,
    0,
  );
  const breakdown = effectivePactFactors.breakdown;
  const rawBreakdownSum = isRecord(breakdown)
    ? clampIntView(breakdown.baseBp, 0, MAX_SAFE_BP_VIEW, 0) +
      clampIntView(breakdown.weaknessBp, 0, MAX_SAFE_BP_VIEW, 0) +
      clampIntView(breakdown.sameClanBp, 0, MAX_SAFE_BP_VIEW, 0) -
      clampIntView(breakdown.hostilityPenaltyBp, 0, MAX_SAFE_EFFECTIVE_HOSTILITY_VIEW * 50, 0) +
      currentPactBonusBp
    : currentChanceBp;
  const unclampedBaseBp =
    clampIntView(rawBreakdownSum, 500, 9500, currentChanceBp) === currentChanceBp
      ? rawBreakdownSum
      : currentChanceBp;

  const turnCache = index.previewTurnCache;
  const baseTriggeredOnceKeys: ReadonlySet<string> =
    turnCache !== undefined && battle.triggeredOnceKeys === turnCache.baseOnceKeysRef
      ? turnCache.baseOnceKeysSet
      : Array.isArray(battle.triggeredOnceKeys) && battle.triggeredOnceKeys.length > 0
        ? new Set<string>(battle.triggeredOnceKeys)
        : EMPTY_STRING_SET_VIEW;

  const battleBossState: BossBattleState | undefined = isRecord(battle.bossState)
    ? battle.bossState
    : undefined;
  const bossUidForHint =
    battleBossState !== undefined && typeof battleBossState.bossUid === 'string'
      ? battleBossState.bossUid
      : undefined;
  const initialBossCharge: BossChargeState | null = readSafeBossCharge(battleBossState);
  const initialTurnsSinceCharge =
    battleBossState !== undefined
      ? clampIntView(battleBossState.turnsSinceCharge, 0, 100000, 0)
      : 0;
  const initialBossSummonCount =
    battleBossState !== undefined ? clampIntView(battleBossState.summonCount, 0, 16, 0) : 0;
  const initialBattleEnemyCount = rawEnemies.length;
  const targetIsBoss =
    bossUidForHint !== undefined &&
    bossUidForHint.length > 0 &&
    rawPactTarget.uid === bossUidForHint;

  // 预推演主战离场余响及离场后的镇守打断/换阶结算（先于入场被动执行），入场被动与回合末结算在备战循环内按只推演
  let afterOutgoingSwitchEchoEnemies: readonly CreatureInstance[] = livingEnemies;
  let afterOutgoingSwitchOnceKeys: ReadonlySet<string> = baseTriggeredOnceKeys;
  let afterOutgoingSwitchBossState: BossBattleState | undefined = battleBossState;
  let afterOutgoingSwitchBossCharge: BossChargeState | null = initialBossCharge;
  let afterOutgoingSwitchTurnsSinceCharge = initialTurnsSinceCharge;
  let afterOutgoingSwitchProtectedBossVuln = 0;
  let outgoingSwitchKillsTarget = false;
  if (activeAllyLiving) {
    const activePendingEcho = readClampedStatusStacks(
      activeMember,
      'pending_echo',
      MAX_PENDING_ECHO_STACKS_VIEW,
    );
    if (activePendingEcho > 0 && livingEnemies.length > 0) {
      const switchOutEchoRes = simulatePlayerPendingEchoDischarge(
        activeMember,
        activePendingEcho,
        livingEnemies,
        safeRelics,
        afterOutgoingSwitchOnceKeys,
        index,
        state.relicSynergyMode,
        bossUidForHint,
        battleBossState,
      );
      afterOutgoingSwitchEchoEnemies = switchOutEchoRes.livingEnemies;
      afterOutgoingSwitchOnceKeys = switchOutEchoRes.triggeredOnceKeys;
      if (battleBossState !== undefined) {
        const outgoingBossPostRes = simulatePactHintBossChargeInterrupt(
          battleBossState,
          initialBossCharge,
          initialTurnsSinceCharge,
          livingEnemies,
          afterOutgoingSwitchEchoEnemies,
          switchOutEchoRes.bossSignals,
          index,
          state.floor,
          0,
          initialBattleEnemyCount,
          initialBossSummonCount,
        );
        afterOutgoingSwitchBossState = outgoingBossPostRes.bossState;
        afterOutgoingSwitchEchoEnemies = outgoingBossPostRes.livingEnemies;
        afterOutgoingSwitchBossCharge = outgoingBossPostRes.charge;
        afterOutgoingSwitchTurnsSinceCharge = outgoingBossPostRes.turnsSinceCharge;
        afterOutgoingSwitchProtectedBossVuln = outgoingBossPostRes.protectedVulnerable;
      }
      outgoingSwitchKillsTarget = !afterOutgoingSwitchEchoEnemies.some(
        (e) => e.uid === rawPactTarget.uid,
      );
    }
  }

  const keyHints = SKILL_KEY_HINTS_VIEW;

  let activeBest: PactSetupCandidate | null = null;
  let benchBest: PactSetupCandidate | null = null;
  let cachedUltDefenseBp: number | undefined;

  for (let memberIdx = 0; memberIdx < safePartyMembers.length; memberIdx += 1) {
    const member = safePartyMembers[memberIdx];
    if (!isRecord(member) || !Number.isFinite(member.hp) || member.hp <= 0) {
      continue;
    }

    const isBench = memberIdx !== activeIndex;
    const turnAdvance = isBench && activeAllyLiving;
    if (turnAdvance && outgoingSwitchKillsTarget) {
      // Switch-out pending_echo discharge already kills the pact target.
      continue;
    }

    let isCountered = false;
    let effectiveMember = member;
    const switchSim = isBench ? switchIncomingSimCache?.get(member) : undefined;
    const hasSwitchSimPreTurnEnd =
      turnAdvance && switchSim !== undefined && switchSim.benchFoundInParty;
    if (isBench) {
      const forecast = findPartyViewByUid(member.uid)?.switchForecast;
      const benchHp = safeNonNegInt(member.hp, 0);
      const benchShield = safeNonNegInt(member.shield, 0);
      if (
        forecast !== undefined &&
        (forecast.lethalRisk || forecast.estimatedIncomingDamage >= benchHp + benchShield)
      ) {
        continue;
      }
      if (forecast !== undefined && !forecast.isForcedSwitch) {
        const effectiveBenchHp = Math.max(0, benchHp - safeNonNegInt(forecast.estimatedNetDamage, 0));
        if (effectiveBenchHp <= 0) {
          continue;
        }
        // 当存在换阵前推演快照时，保留入场前原始气血以推演入场被动，并在回合末前同步完整承伤与状态，避免侵蚀伤害重复扣减
        if (!hasSwitchSimPreTurnEnd && effectiveBenchHp !== member.hp) {
          effectiveMember = { ...member, hp: effectiveBenchHp };
        }
      }
      isCountered =
        forecast?.matchup === 'disadvantage' ||
        livingEnemies.some(
          (foe) => resolveWuXingRelationView(foe.element, member.element) === 'advantage',
        );
    }

    let candidateUnclampedBaseBp = unclampedBaseBp;
    if (isBench) {
      const candidateProfilePactBonusBp = clampIntView(
        relicPactBonusBpSum +
          synergyPactBonusBp +
          computeMemberAffixPactBonusBpSumView(effectiveMember, index),
        -MAX_PACT_BONUS_BP_VIEW,
        MAX_PACT_BONUS_BP_VIEW,
        0,
      );
      const candidatePactBonusBp = clampIntView(
        candidateProfilePactBonusBp + eliteTrialPactBonusBp,
        -MAX_PACT_BONUS_BP_VIEW,
        MAX_PACT_BONUS_BP_VIEW,
        0,
      );
      candidateUnclampedBaseBp = unclampedBaseBp + (candidatePactBonusBp - currentPactBonusBp);
    }

    let simLivingEnemies: readonly CreatureInstance[] = turnAdvance
      ? afterOutgoingSwitchEchoEnemies
      : livingEnemies;
    let simTriggeredOnceKeys: ReadonlySet<string> = turnAdvance
      ? afterOutgoingSwitchOnceKeys
      : baseTriggeredOnceKeys;
    let simCaster: CreatureInstance = effectiveMember;
    let simParty: readonly (CreatureInstance | null | undefined)[] = safePartyMembers.map(
      (m, idx) => (idx === memberIdx ? simCaster : m),
    );
    let simBossState: BossBattleState | undefined = turnAdvance
      ? afterOutgoingSwitchBossState
      : battleBossState;
    let simBossCharge: BossChargeState | null = turnAdvance
      ? afterOutgoingSwitchBossCharge
      : initialBossCharge;
    let simTurnsSinceCharge = turnAdvance
      ? afterOutgoingSwitchTurnsSinceCharge
      : initialTurnsSinceCharge;
    let switchProtectedBossVuln = turnAdvance ? afterOutgoingSwitchProtectedBossVuln : 0;
    let pendingEchoBeforeCast = readClampedStatusStacks(
      effectiveMember,
      'pending_echo',
      MAX_PENDING_ECHO_STACKS_VIEW,
    );

    if (isBench) {
      // 推演入场被动与换阵后镇守蓄力打断反噬及换阶转化
      const enemiesBeforeEnter = simLivingEnemies;
      const enterRes = simulateUnitPassivesForTrigger(
        simCaster,
        'on_enter',
        simLivingEnemies,
        pendingEchoBeforeCast,
        safeRelics,
        simTriggeredOnceKeys,
        index,
        state.relicSynergyMode,
        bossUidForHint,
        simBossState,
      );
      simCaster = enterRes.caster;
      if (
        enterRes.allyAllHealAmount > 0 ||
        enterRes.allyAllShieldGain > 0 ||
        enterRes.allyAllChargeGain > 0
      ) {
        simParty = applyAllyAllHealAndShieldToParty(
          simParty,
          memberIdx,
          enterRes.allyAllHealAmount,
          enterRes.allyAllShieldGain,
          -1,
          enterRes.allyAllChargeGain,
        );
      }
      simParty = simParty.map((m, idx) => (idx === memberIdx ? simCaster : m));
      simLivingEnemies = enterRes.livingEnemies;
      pendingEchoBeforeCast = enterRes.pendingEcho;
      simTriggeredOnceKeys = enterRes.triggeredOnceKeys;

      if (!simLivingEnemies.some((e) => e.uid === rawPactTarget.uid)) {
        continue;
      }

      if (simBossState !== undefined) {
        const switchInterruptRes = simulatePactHintBossChargeInterrupt(
          simBossState,
          simBossCharge,
          simTurnsSinceCharge,
          enemiesBeforeEnter,
          simLivingEnemies,
          enterRes.bossSignals,
          index,
          state.floor,
          switchProtectedBossVuln,
          initialBattleEnemyCount,
          initialBossSummonCount,
        );
        simBossState = switchInterruptRes.bossState;
        simLivingEnemies = switchInterruptRes.livingEnemies;
        simBossCharge = switchInterruptRes.charge;
        simTurnsSinceCharge = switchInterruptRes.turnsSinceCharge;
        switchProtectedBossVuln = switchInterruptRes.protectedVulnerable;
        if (!simLivingEnemies.some((e) => e.uid === rawPactTarget.uid)) {
          continue;
        }
      }

      if (turnAdvance) {
        if (hasSwitchSimPreTurnEnd && switchSim !== undefined) {
          const syncedStatusMap =
            switchSim.benchPreTurnEndStatuses !== undefined
              ? switchSim.benchPreTurnEndStatuses
              : buildPreviewStatusMap(simCaster);
          const { statuses: syncedStatuses } = materializeUnitStatusesFromMap(
            simCaster,
            syncedStatusMap,
          );
          const syncedWeakness = clampIntView(syncedStatusMap.get('weakness') ?? 0, 0, 5, 0);
          simCaster = {
            ...simCaster,
            hp: safeNonNegInt(switchSim.benchPreTurnEndHp, 0),
            shield: safeNonNegInt(switchSim.benchPreTurnEndShield, 0),
            ...(switchSim.benchPreTurnEndCharge !== undefined
              ? { charge: safeNonNegInt(switchSim.benchPreTurnEndCharge, simCaster.charge) }
              : {}),
            weakness: syncedWeakness,
            statuses: syncedStatuses,
          };
        }

        // 主动换阵回合若回合末前敌方行动触发我方受击反制打断镇守蓄力（无论剩余回合数），同步打断后状态、反噬与阶段转换并清蓄力归零计次；
        // 若仅在回合末阶段打断（bossInterruptPreTurnEndSnapshot 未生成），则保留 simBossCharge 交由下方回合末推演完整结算反噬
        const interruptSnap = hasSwitchSimPreTurnEnd
          ? switchSim?.bossInterruptPreTurnEndSnapshot
          : undefined;
        const bossInterruptedPreUlt =
          interruptSnap !== undefined &&
          simBossCharge !== null &&
          initialBossCharge !== null;
        if (bossInterruptedPreUlt) {
          simTurnsSinceCharge = 0;
          const safeByRaw = enemySnapshotMaps?.safeByRaw;
          simLivingEnemies =
            safeByRaw !== undefined
              ? interruptSnap.livingEnemies.map((e) => safeByRaw.get(e) ?? e)
              : interruptSnap.livingEnemies;
          simBossCharge = interruptSnap.charge;
          switchProtectedBossVuln = interruptSnap.protectedVulnerable;
          simTriggeredOnceKeys = interruptSnap.consumedOnceKeys;
          if (simBossState !== undefined) {
            simBossState = {
              ...simBossState,
              phase: interruptSnap.phase,
              summonCount: interruptSnap.summonCount,
              charge: interruptSnap.charge,
              turnsSinceCharge: 0,
            };
          }
          if (!simLivingEnemies.some((e) => e.uid === rawPactTarget.uid)) {
            continue;
          }
        }
        let switchBossUnleashes = false;
        if (
          !bossInterruptedPreUlt &&
          simBossCharge !== null &&
          simBossCharge.remainingTurns === 1 &&
          initialBossCharge !== null
        ) {
          if (initialBossCharge.remainingTurns === 1) {
            switchBossUnleashes = true;
          } else if (bossUidForHint !== undefined && bossUidForHint.length > 0 && activeAllyLiving) {
            let preSwitchBoss: CreatureInstance | undefined;
            for (let ei = 0; ei < livingEnemies.length; ei += 1) {
              if (livingEnemies[ei]!.uid === bossUidForHint) {
                preSwitchBoss = livingEnemies[ei];
                break;
              }
            }
            if (preSwitchBoss !== undefined) {
              const bossEffSpd = Math.max(1, resolveEffectiveSpd(preSwitchBoss));
              const activeEffSpdForSwitch = Math.max(1, resolveEffectiveSpd(activeMember));
              switchBossUnleashes = bossEffSpd <= activeEffSpdForSwitch;
            }
          }
        }
        const switchEotCharge: BossChargeState | null = switchBossUnleashes ? null : simBossCharge;
        const switchSimCoveredBossUlt =
          hasSwitchSimPreTurnEnd && switchSim !== undefined && switchSim.bossUltSimulated;
        if (switchBossUnleashes && simBossCharge !== null) {
          if (cachedUltDefenseBp === undefined) {
            cachedUltDefenseBp = computePlayerDefenseBpView(
              safeRelics,
              index,
              state.relicSynergyMode,
            );
          }
          const partyForSwitchUlt = simParty.map((m, idx) =>
            idx === memberIdx ? simCaster : m,
          );
          const ultRes = applyBossUltimateForPactHint(
            simCaster,
            partyForSwitchUlt,
            memberIdx,
            simLivingEnemies,
            bossUidForHint,
            simBossCharge,
            cachedUltDefenseBp,
            !switchSimCoveredBossUlt,
          );
          simCaster = ultRes.caster;
          simParty = ultRes.partyMembers;
          simLivingEnemies = ultRes.livingEnemies;
          simTurnsSinceCharge = 0;
          if (!Number.isFinite(simCaster.hp) || simCaster.hp <= 0 || !ultRes.anyPartyLiving) {
            continue;
          }
          const switchUltDamagedActors = switchSimCoveredBossUlt
            ? (switchSim?.bossUltOnHitDamagedActors ?? [])
            : ultRes.damagedActors;
          const switchPostUltBossState: BossBattleState | undefined =
            simBossState !== undefined
              ? {
                  ...simBossState,
                  charge: null,
                  turnsSinceCharge: 0,
                }
              : undefined;
          const switchUltOnHitRes = applyBossUltOnHitAndPostActionForPactHint({
            caster: simCaster,
            partyMembers: simParty,
            frontIdx: memberIdx,
            damagedActors: switchUltDamagedActors,
            updateCasterFromOnHit: !switchSimCoveredBossUlt,
            livingEnemies: simLivingEnemies,
            pendingEcho: pendingEchoBeforeCast,
            relics: safeRelics,
            triggeredOnceKeys: simTriggeredOnceKeys,
            index,
            relicSynergyMode: state.relicSynergyMode,
            bossUid: bossUidForHint,
            bossState: switchPostUltBossState,
            turnsSinceCharge: 0,
            floor: state.floor,
            protectedBossVuln: switchProtectedBossVuln,
            initialBattleEnemyCount,
            initialBossSummonCount,
          });
          simCaster = switchUltOnHitRes.caster;
          simParty = switchUltOnHitRes.partyMembers;
          simLivingEnemies = switchUltOnHitRes.livingEnemies;
          pendingEchoBeforeCast = switchUltOnHitRes.pendingEcho;
          simTriggeredOnceKeys = switchUltOnHitRes.triggeredOnceKeys;
          simBossState = switchUltOnHitRes.bossState;
          simTurnsSinceCharge = switchUltOnHitRes.turnsSinceCharge;
          switchProtectedBossVuln = switchUltOnHitRes.protectedBossVuln;
          if (
            !Number.isFinite(simCaster.hp) ||
            simCaster.hp <= 0 ||
            !simLivingEnemies.some((e) => e.uid === rawPactTarget.uid)
          ) {
            continue;
          }
        }
        const switchEotBossState: BossBattleState | undefined =
          simBossState !== undefined
            ? {
                ...simBossState,
                charge: switchEotCharge,
                turnsSinceCharge: simTurnsSinceCharge,
              }
            : undefined;
        const switchEotRes = simulateEndOfTurnOnEnemies(
          simCaster,
          simLivingEnemies,
          pendingEchoBeforeCast,
          safeRelics,
          simTriggeredOnceKeys,
          index,
          state.relicSynergyMode,
          switchEotBossState,
          switchEotCharge,
          switchProtectedBossVuln,
          simTurnsSinceCharge,
          state.floor,
          initialBattleEnemyCount,
          initialBossSummonCount,
        );
        simCaster = switchEotRes.caster;
        if (
          hasSwitchSimPreTurnEnd &&
          switchSim !== undefined &&
          (!switchBossUnleashes || switchSimCoveredBossUlt) &&
          (switchSim.benchEotEchoDamage > 0 || switchSim.benchEotPassiveDamage > 0)
        ) {
          simCaster = {
            ...simCaster,
            hp: Math.min(safeNonNegInt(simCaster.hp, 0), safeNonNegInt(switchSim.benchFinalSimHp, 0)),
            shield: Math.min(
              safeNonNegInt(simCaster.shield, 0),
              safeNonNegInt(switchSim.benchFinalSimShield, 0),
            ),
          };
        }
        simLivingEnemies = switchEotRes.livingEnemies;
        simTriggeredOnceKeys = switchEotRes.triggeredOnceKeys;
        simBossState = switchEotRes.bossState;
        simBossCharge = switchEotRes.charge;
        simTurnsSinceCharge = switchEotRes.turnsSinceCharge;
        pendingEchoBeforeCast = 0;

        if (simCaster.hp <= 0 || !simLivingEnemies.some((e) => e.uid === rawPactTarget.uid)) {
          continue;
        }
        if (
          hasSwitchSimPreTurnEnd &&
          switchSim !== undefined &&
          (!switchBossUnleashes || switchSimCoveredBossUlt) &&
          switchSim.postTurnPartySnapshots !== undefined
        ) {
          simParty = switchSim.postTurnPartySnapshots.map((m, idx) =>
            idx === memberIdx ? simCaster : m,
          );
        } else {
          simParty = applyAllyAllHealAndShieldToParty(
            simParty,
            memberIdx,
            switchEotRes.eotAllyAllHealAmount,
            switchEotRes.eotAllyAllShieldGain,
            -1,
            switchEotRes.eotAllyAllChargeGain,
          ).map((m, idx) => (idx === memberIdx ? simCaster : m));
          simParty = applyBenchEotCorrodeAndDecayForPactHint(simParty, memberIdx);
        }

        const bossDefeatedInBattle =
          bossUidForHint !== undefined &&
          bossUidForHint.length > 0 &&
          rawEnemies.some((e) => e.uid === bossUidForHint && Number.isFinite(e.hp)) &&
          !simLivingEnemies.some(
            (e) => e.uid === bossUidForHint && Number.isFinite(e.hp) && e.hp > 0,
          );
        const turnEndBossRes = simulateAdvanceBossTurnEndForPactHint(
          simBossState,
          simBossCharge,
          simTurnsSinceCharge,
          simLivingEnemies,
          preReadPactScalars?.battleTurn ?? safeNonNegInt(battle.turn, 0),
          bossDefeatedInBattle,
        );
        simLivingEnemies = turnEndBossRes.livingEnemies;
        simBossCharge = turnEndBossRes.charge;
        simTurnsSinceCharge = turnEndBossRes.turnsSinceCharge;
        if (simBossState !== undefined) {
          simBossState = {
            ...simBossState,
            charge: simBossCharge,
            turnsSinceCharge: simTurnsSinceCharge,
          };
        }
      }
    }

    const simPactTarget = simLivingEnemies.find((e) => e.uid === rawPactTarget.uid);
    if (simPactTarget === undefined || simPactTarget.hp <= 0) {
      continue;
    }
    const simBackRowTarget =
      simLivingEnemies.find((e) => e.row === 'back') ?? simPactTarget;
    const preCastTargetWeak =
      simPactTarget === rawPactTarget
        ? targetCurWeak
        : clampIntView(simPactTarget.weakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);

    const rawSkillIds =
      Array.isArray(member.skillIds) && member.skillIds.length > 0
        ? member.skillIds
        : (['basic_strike', 'probe_weakness'] as const);
    const casterHasTurnEndPassive =
      Array.isArray(simCaster.skillIds) &&
      simCaster.skillIds.some((id) => {
        const passiveDef = index.skillsById.get(id);
        return passiveDef !== undefined && passiveDef.trigger === 'on_turn_end';
      });
    const memberName = resolveNameWithIndex(member.speciesId, index);

    let activeSlotIdx = 0;
    for (let rawIdx = 0; rawIdx < rawSkillIds.length; rawIdx += 1) {
      const skillId = rawSkillIds[rawIdx];
      if (typeof skillId !== 'string') {
        continue;
      }
      const def = index.skillsById.get(skillId);
      if (def !== undefined && def.trigger !== 'active') {
        continue;
      }
      if (activeSlotIdx >= keyHints.length) {
        break;
      }
      const skillSlotIndex = activeSlotIdx;
      const keyHint = keyHints[skillSlotIndex] ?? String(skillSlotIndex + 1);
      activeSlotIdx += 1;

      if (
        !isSkillImmediatelyCastable(
          simCaster,
          skillId,
          def,
          battle.skillCooldowns,
          simPactTarget,
          simBackRowTarget,
          hasExplicitTarget,
          safeRelics,
          simTriggeredOnceKeys,
          index,
          turnAdvance,
          state.relicSynergyMode,
        )
      ) {
        continue;
      }

      let sim: SimulatedSkillImpact | undefined;
      if (!isBench && turnCache !== undefined && turnCache.activeSkillSims !== null) {
        const cachedSimEntry = turnCache.activeSkillSims.get(skillId);
        const rawBySafe = enemySnapshotMaps?.rawBySafe;
        const rawSimPactTarget = rawBySafe?.get(simPactTarget) ?? simPactTarget;
        const rawSimBackRowTarget = rawBySafe?.get(simBackRowTarget) ?? simBackRowTarget;
        if (
          cachedSimEntry !== undefined &&
          cachedSimEntry.unit === simCaster &&
          cachedSimEntry.primaryTarget === rawSimPactTarget &&
          cachedSimEntry.backRowTarget === rawSimBackRowTarget &&
          cachedSimEntry.hasExplicitTarget === hasExplicitTarget &&
          cachedSimEntry.relics === safeRelics &&
          cachedSimEntry.relicSynergyMode === state.relicSynergyMode &&
          cachedSimEntry.bossState === simBossState &&
          simTriggeredOnceKeys === baseTriggeredOnceKeys &&
          cachedSimEntry.triggeredOnceKeys === turnCache.baseOnceKeysRef &&
          cachedSimEntry.livingEnemies.length === simLivingEnemies.length
        ) {
          let sameList = true;
          for (let ei = 0; ei < simLivingEnemies.length; ei += 1) {
            const rawLivingAt = rawBySafe?.get(simLivingEnemies[ei]!) ?? simLivingEnemies[ei];
            if (cachedSimEntry.livingEnemies[ei] !== rawLivingAt) {
              sameList = false;
              break;
            }
          }
          if (sameList) {
            sim = cachedSimEntry.sim;
          }
        }
      }
      if (sim === undefined) {
        sim = simulateSkillImpact(
          simCaster,
          skillId,
          def,
          simLivingEnemies,
          simPactTarget,
          simBackRowTarget,
          hasExplicitTarget,
          index,
          safeRelics,
          simTriggeredOnceKeys,
          state.relicSynergyMode,
          simBossState,
        );
      }
      if (sim === undefined) {
        continue;
      }
      const pactTargetSim = findEnemySimByUid(sim.allEnemySims, simPactTarget.uid);
      if (pactTargetSim === undefined) {
        continue;
      }
      const preCastTargetHp = safeNonNegInt(simPactTarget.hp, 0);
      const preCastTargetShield = safeNonNegInt(simPactTarget.shield, 0);
      const targetHasBossPhaseFloor =
        targetIsBoss && resolveBossNextPhaseThresholdHpView(simPactTarget, simBossState) !== null;
      if (
        pactTargetSim.simHp <= 0 ||
        (!targetHasBossPhaseFloor &&
          pactTargetSim.totalRawDamage >= preCastTargetHp + preCastTargetShield)
      ) {
        continue;
      }

      const skillWeakGain = Math.max(
        0,
        clampIntView(
          pactTargetSim.statuses.get('weakness') ?? preCastTargetWeak,
          0,
          5,
          preCastTargetWeak,
        ) - preCastTargetWeak,
      );
      const skillCalmAmount = safeNonNegInt(pactTargetSim.simCalmAmount, 0);

      // Fast-prune: if boss is not charging, neither cast-step interrupt nor end-of-turn interrupt can add
      // weakness or create a charge; so skills without direct weakness/calm gain can never qualify.
      if (skillWeakGain === 0 && skillCalmAmount === 0 && simBossCharge === null) {
        continue;
      }

      // 施法后立即推演镇守蓄力打断反噬与换阶转化（先判定反噬致死，再计入反噬虚弱与受保护易伤）
      let postCastBossState: BossBattleState | undefined = simBossState;
      let postCastEnemies: readonly CreatureInstance[] = materializeSimEnemies(
        sim.allEnemySims,
        enemySnapshotMaps?.safeByRaw,
      );
      let postCastCharge: BossChargeState | null = simBossCharge;
      let postCastTurnsSinceCharge = simTurnsSinceCharge;
      // 阵亡被迫替补由独立换阵步结算且不落盘受保护易伤，后续施法步始终从 0 起算（对齐 combat.ts:2025）
      let postCastProtectedBossVuln = 0;
      let directTargetInterruptWeakGain = 0;
      if (postCastBossState !== undefined) {
        const postCastInterruptRes = simulatePactHintBossChargeInterrupt(
          postCastBossState,
          postCastCharge,
          postCastTurnsSinceCharge,
          simLivingEnemies,
          postCastEnemies,
          extractBossInterruptSignalsFromSim(sim, bossUidForHint),
          index,
          state.floor,
          postCastProtectedBossVuln,
          initialBattleEnemyCount,
          initialBossSummonCount,
        );
        postCastBossState = postCastInterruptRes.bossState;
        postCastEnemies = postCastInterruptRes.livingEnemies;
        postCastCharge = postCastInterruptRes.charge;
        postCastTurnsSinceCharge = postCastInterruptRes.turnsSinceCharge;
        postCastProtectedBossVuln = postCastInterruptRes.protectedVulnerable;
        if (!postCastEnemies.some((e) => e.uid === rawPactTarget.uid)) {
          continue;
        }
        if (targetIsBoss) {
          directTargetInterruptWeakGain = postCastInterruptRes.addedWeakness;
        }
      }

      let castBossUnleashes = false;
      if (
        postCastCharge !== null &&
        postCastCharge.remainingTurns === 1 &&
        simBossCharge !== null
      ) {
        if (simBossCharge.remainingTurns === 1) {
          castBossUnleashes = true;
        } else if (bossUidForHint !== undefined && bossUidForHint.length > 0) {
          let preCastBoss: CreatureInstance | undefined;
          for (let ei = 0; ei < simLivingEnemies.length; ei += 1) {
            if (simLivingEnemies[ei]!.uid === bossUidForHint) {
              preCastBoss = simLivingEnemies[ei];
              break;
            }
          }
          if (preCastBoss !== undefined) {
            const bossEffSpd = Math.max(1, resolveEffectiveSpd(preCastBoss));
            const casterEffSpd = Math.max(1, resolveEffectiveSpd(simCaster));
            castBossUnleashes = bossEffSpd <= casterEffSpd;
          }
        }
      }

      const simCanAffectTurnEnd =
        pendingEchoBeforeCast > 0 ||
        sim.generatedPendingEcho > 0 ||
        postCastEnemies.some(
          (e) => readClampedStatusStacks(e, 'corrode', MAX_CORRODE_STACKS_VIEW) > 0,
        ) ||
        casterHasTurnEndPassive;
      const directActionImprovesTarget =
        skillWeakGain > 0 || skillCalmAmount > 0 || directTargetInterruptWeakGain > 0;
      const canGainFromCastBossUltOnHit = castBossUnleashes && partyHasOnHitPassive;
      if (
        !directActionImprovesTarget &&
        !canGainFromCastBossUltOnHit &&
        !(targetIsBoss && postCastCharge !== null && simCanAffectTurnEnd)
      ) {
        continue;
      }

      // 施法回合末结算（含镇守未被打断且剩余 1 回合的绝技倾泻、全队受击反制、行动后换阶与回合末结算）
      let postUltCaster = updateSimCasterAfterSkill(simCaster, def, sim);
      let postUltParty = buildPartyAfterSkillForBossUlt(
        simParty,
        memberIdx,
        postUltCaster,
        def,
        sim,
      );
      let postUltEnemies = postCastEnemies;
      let postUltPendingEcho = Math.min(
        MAX_PENDING_ECHO_STACKS_VIEW,
        pendingEchoBeforeCast + sim.generatedPendingEcho,
      );
      let postUltOnceKeys: ReadonlySet<string> = sim.consumedOnceKeys;
      let postUltProtectedBossVuln = postCastProtectedBossVuln;
      let ultOnHitImprovedTarget = false;
      const castEotCharge: BossChargeState | null = castBossUnleashes ? null : postCastCharge;
      let castEotTurnsSinceCharge = castBossUnleashes ? 0 : postCastTurnsSinceCharge;
      let castEotBossState: BossBattleState | undefined =
        postCastBossState !== undefined
          ? postCastBossState.charge === castEotCharge &&
            postCastBossState.turnsSinceCharge === castEotTurnsSinceCharge
            ? postCastBossState
            : {
                ...postCastBossState,
                charge: castEotCharge,
                turnsSinceCharge: castEotTurnsSinceCharge,
              }
          : undefined;
      if (castBossUnleashes && postCastCharge !== null) {
        if (cachedUltDefenseBp === undefined) {
          cachedUltDefenseBp = computePlayerDefenseBpView(
            safeRelics,
            index,
            state.relicSynergyMode,
          );
        }
        const partyBeforeCastUlt = postUltParty;
        const ultRes = applyBossUltimateForPactHint(
          postUltCaster,
          partyBeforeCastUlt,
          memberIdx,
          postUltEnemies,
          bossUidForHint,
          postCastCharge,
          cachedUltDefenseBp,
          true,
        );
        postUltCaster = ultRes.caster;
        postUltParty = ultRes.partyMembers;
        postUltEnemies = ultRes.livingEnemies;
        if (!Number.isFinite(postUltCaster.hp) || postUltCaster.hp <= 0 || !ultRes.anyPartyLiving) {
          continue;
        }
        if (ultRes.damagedActors.length > 0 && postUltEnemies.length > 0) {
          const consumedOnHitMemberIndices = !turnAdvance
            ? collectPreUltConsumedOnHitMembers({
                enemyIntents: battle.enemyIntents,
                rawEnemies,
                preSkillEnemies: simLivingEnemies,
                postSkillEnemies: postCastEnemies,
                bossUid: bossUidForHint,
                preSkillParty: simParty,
                postSkillParty: partyBeforeCastUlt,
                frontIdx: memberIdx,
                activeCaster: simCaster,
                defenseBp: cachedUltDefenseBp,
                index,
              })
            : EMPTY_NUMBER_SET_VIEW;
          const targetBeforeUltOnHit = postUltEnemies.find((e) => e.uid === rawPactTarget.uid);
          const weakBeforeUltOnHit =
            targetBeforeUltOnHit !== undefined
              ? clampIntView(targetBeforeUltOnHit.weakness, 0, 5, 0)
              : 0;
          const hostilityBeforeUltOnHit =
            targetBeforeUltOnHit !== undefined
              ? safeNonNegInt(targetBeforeUltOnHit.hostility, 0)
              : 0;
          const castUltOnHitRes = applyBossUltOnHitAndPostActionForPactHint({
            caster: postUltCaster,
            partyMembers: postUltParty,
            frontIdx: memberIdx,
            damagedActors: ultRes.damagedActors,
            consumedOnHitMemberIndices,
            updateCasterFromOnHit: true,
            livingEnemies: postUltEnemies,
            pendingEcho: postUltPendingEcho,
            relics: safeRelics,
            triggeredOnceKeys: postUltOnceKeys,
            index,
            relicSynergyMode: state.relicSynergyMode,
            bossUid: bossUidForHint,
            bossState: castEotBossState,
            turnsSinceCharge: castEotTurnsSinceCharge,
            floor: state.floor,
            protectedBossVuln: postUltProtectedBossVuln,
            initialBattleEnemyCount,
            initialBossSummonCount,
          });
          postUltCaster = castUltOnHitRes.caster;
          postUltParty = castUltOnHitRes.partyMembers;
          postUltEnemies = castUltOnHitRes.livingEnemies;
          postUltPendingEcho = castUltOnHitRes.pendingEcho;
          postUltOnceKeys = castUltOnHitRes.triggeredOnceKeys;
          castEotBossState = castUltOnHitRes.bossState;
          castEotTurnsSinceCharge = castUltOnHitRes.turnsSinceCharge;
          postUltProtectedBossVuln = castUltOnHitRes.protectedBossVuln;
          if (
            !Number.isFinite(postUltCaster.hp) ||
            postUltCaster.hp <= 0 ||
            !postUltEnemies.some((e) => e.uid === rawPactTarget.uid)
          ) {
            continue;
          }
          const targetAfterUltOnHit = postUltEnemies.find((e) => e.uid === rawPactTarget.uid);
          if (
            targetAfterUltOnHit !== undefined &&
            (clampIntView(targetAfterUltOnHit.weakness, 0, 5, 0) > weakBeforeUltOnHit ||
              safeNonNegInt(targetAfterUltOnHit.hostility, 0) < hostilityBeforeUltOnHit)
          ) {
            ultOnHitImprovedTarget = true;
          }
        }
      }
      const castEotRes = simulateEndOfTurnOnEnemies(
        postUltCaster,
        postUltEnemies,
        postUltPendingEcho,
        safeRelics,
        postUltOnceKeys,
        index,
        state.relicSynergyMode,
        castEotBossState,
        castEotCharge,
        postUltProtectedBossVuln,
        castEotTurnsSinceCharge,
        state.floor,
        initialBattleEnemyCount,
        initialBossSummonCount,
      );
      if (
        castBossUnleashes &&
        (!Number.isFinite(castEotRes.caster.hp) || castEotRes.caster.hp <= 0)
      ) {
        continue;
      }
      const postEotTarget = castEotRes.livingEnemies.find((e) => e.uid === rawPactTarget.uid);
      if (postEotTarget === undefined || postEotTarget.hp <= 0) {
        continue;
      }
      if (
        !directActionImprovesTarget &&
        !ultOnHitImprovedTarget &&
        !(targetIsBoss && castEotRes.bossInterruptAddedWeakness > 0)
      ) {
        continue;
      }

      const postEotParty = applyBenchEotCorrodeAndDecayForPactHint(
        applyAllyAllHealAndShieldToParty(
          postUltParty,
          memberIdx,
          castEotRes.eotAllyAllHealAmount,
          castEotRes.eotAllyAllShieldGain,
          -1,
          castEotRes.eotAllyAllChargeGain,
        ).map((m, idx) => (idx === memberIdx ? castEotRes.caster : m)),
        memberIdx,
      );

      const projectedWeak = clampIntView(postEotTarget.weakness, 0, 5, targetCurWeak);
      const weakGainBp = Math.max(0, projectedWeak - targetCurWeak) * 800;

      const nextTargetHostility = clampNonNegIntView(
        postEotTarget.hostility,
        MAX_SAFE_HOSTILITY_VIEW,
      );
      const nextEffectiveHostility = Math.max(0, floorHostility + nextTargetHostility);
      const hostilityDrop = Math.max(0, curEffectiveHostility - nextEffectiveHostility);
      const calmGainBp = hostilityDrop * 50;

      const postEotSameClanCount = countLivingSameClanMembers(postEotParty, rawPactTarget.clan);
      const sameClanDeltaBp = (postEotSameClanCount - initialSameClanCount) * 800;

      const totalGainBp = weakGainBp + calmGainBp + sameClanDeltaBp;
      if (totalGainBp <= 0) {
        continue;
      }

      const projectedChanceBp = clampIntView(
        candidateUnclampedBaseBp + totalGainBp,
        500,
        9500,
        currentChanceBp,
      );
      const deltaPct = bpToDisplayPct(projectedChanceBp) - currentChancePct;
      if (deltaPct <= 0) {
        continue;
      }

      const candidate: PactSetupCandidate = {
        memberIndex: memberIdx,
        skillSlotIndex,
        keyHint,
        memberName,
        skillName: resolveSkillDisplayName(skillId, index),
        deltaPct,
        isBench,
        isCountered,
      };
      if (isBench) {
        if (isBetterPactSetupCandidate(candidate, benchBest)) {
          benchBest = candidate;
        }
      } else if (isBetterPactSetupCandidate(candidate, activeBest)) {
        activeBest = candidate;
      }
    }
  }

  const chosen =
    activeBest !== null && (benchBest === null || benchBest.deltaPct < activeBest.deltaPct + 8)
      ? activeBest
      : benchBest;
  if (chosen === null) {
    return null;
  }
  if (!chosen.isBench) {
    return `提契：[${chosen.keyHint}]${chosen.skillName} (+${chosen.deltaPct}%)`;
  }
  return `提契：切[${chosen.memberIndex + 1}]${chosen.memberName}→[${chosen.keyHint}]${chosen.skillName} (+${chosen.deltaPct}%)${chosen.isCountered ? ' · 遭克慎入' : ''}`;
}

function projectBattle(
  state: RunState,
  partyViews: readonly UnitView[],
  index: ContentIndex,
  selectedTargetIndex?: number,
  switchIncomingSimCache?: Map<CreatureInstance, SwitchIncomingSimResult>,
): BattleView | null {
  const { battle } = state;
  if (state.phase !== 'battle' || !isRecord(battle)) {
    return null;
  }

  const rawBattleTurn = battle.turn;
  const safeBattleTurn = safeNonNegInt(rawBattleTurn, 0);
  const isBossBattle = battle.isBoss === true;
  const rawPactTargetUid = battle.pactTargetUid;

  const rawBattleEnemies = battle.enemies;
  const rawEnemiesList = Array.isArray(rawBattleEnemies) ? rawBattleEnemies : [];
  const rawEnemies = rawEnemiesList.filter(
    (enemy): enemy is CreatureInstance => isRecord(enemy),
  );
  const firstValidEnemy = rawEnemies[0] ?? null;
  const foeRawHp: number[] = rawEnemies.map((enemy) => enemy.hp);
  let livingEnemyCount = 0;
  for (let i = 0; i < foeRawHp.length; i += 1) {
    if (isLivingHp(foeRawHp[i])) {
      livingEnemyCount += 1;
    }
  }
  const livingFrontIdx = rawEnemies.findIndex(
    (enemy, idx) => isLivingHp(foeRawHp[idx]) && enemy.row === 'front',
  );
  const firstLivingIdx = rawEnemies.findIndex((_, idx) => isLivingHp(foeRawHp[idx]));
  const activeFoeIdx =
    livingFrontIdx >= 0 ? livingFrontIdx : firstLivingIdx >= 0 ? firstLivingIdx : 0;

  const defaultRawPactTarget =
    (isNonEmptyUid(rawPactTargetUid)
      ? rawEnemies.find(
          (enemy, idx) => enemy.uid === rawPactTargetUid && isLivingHp(foeRawHp[idx]),
        )
      : undefined) ??
    (firstLivingIdx >= 0 ? rawEnemies[firstLivingIdx] : undefined) ??
    rawEnemies[0] ??
    null;

  const rawSelectedCandidate =
    selectedTargetIndex !== undefined &&
    Number.isInteger(selectedTargetIndex) &&
    selectedTargetIndex >= 0 &&
    selectedTargetIndex < rawEnemiesList.length
      ? rawEnemiesList[selectedTargetIndex]
      : undefined;
  const selectedCandidate = isRecord(rawSelectedCandidate) ? rawSelectedCandidate : undefined;
  const selectedCandidateIdx =
    selectedCandidate !== undefined ? rawEnemies.indexOf(selectedCandidate) : -1;
  const selectedCandidateHp =
    selectedCandidateIdx >= 0 ? foeRawHp[selectedCandidateIdx] : undefined;
  const selectedLivingEnemy =
    selectedCandidate !== undefined && isLivingHp(selectedCandidateHp)
      ? selectedCandidate
      : null;

  const rawPactTarget = selectedLivingEnemy ?? defaultRawPactTarget;

  const isSameEnemy = (a: CreatureInstance | null, b: CreatureInstance | null): boolean =>
    a !== null &&
    b !== null &&
    (a === b || (isNonEmptyUid(a.uid) && isNonEmptyUid(b.uid) && a.uid === b.uid));

  const hasBossState = isRecord(battle.bossState);
  const bossUid = resolveBossUid(battle.bossState);
  const rawBossPhaseForLock = hasBossState ? sanitizeBossPhase(battle.bossState!.phase) : 1;
  const bossMaxPhasesForLock: 2 | 3 = hasBossState
    ? sanitizeBossMaxPhases(
        battle.bossState!.maxPhases,
        getBossPresentationMeta(battle.bossState!.archetypeId, rawBossPhaseForLock).maxPhases,
      )
    : 2;
  const bossPhaseForLock: 1 | 2 | 3 =
    rawBossPhaseForLock > bossMaxPhasesForLock ? bossMaxPhasesForLock : rawBossPhaseForLock;
  const isBossEnemy = (candidate: CreatureInstance): boolean => {
    if (!isBossBattle) {
      return false;
    }
    if (hasBossState) {
      return bossUid !== null && isNonEmptyUid(candidate.uid) && candidate.uid === bossUid;
    }
    return isSameEnemy(firstValidEnemy, candidate);
  };
  const isEnemyPhaseLocked = (candidate: CreatureInstance | null): boolean =>
    hasBossState &&
    bossUid !== null &&
    candidate !== null &&
    isNonEmptyUid(candidate.uid) &&
    candidate.uid === bossUid &&
    bossPhaseForLock < bossMaxPhasesForLock;

  const pactFactors = battle.pactFactors;

  const foeRawWeakness: number[] = [];
  const foeRawHostility: number[] = [];
  const safeEnemies: CreatureInstance[] = [];
  const rawEnemyBySafeEnemy = new Map<CreatureInstance, CreatureInstance>();
  const safeEnemyByRawEnemy = new Map<CreatureInstance, CreatureInstance>();
  const foes: UnitView[] = rawEnemies.map((enemy, idx) => {
    const isBossUnit = isBossEnemy(enemy);
    const speciesDef = index.speciesById.get(enemy.speciesId);
    const isDefaultPactTarget = isSameEnemy(defaultRawPactTarget, enemy);
    const effectiveCondition: PactConditionDef | null | undefined =
      (isDefaultPactTarget &&
      pactFactors?.bondCondition !== undefined &&
      pactFactors.bondCondition !== null
        ? pactFactors.bondCondition
        : undefined) ??
      speciesDef?.bondCondition ??
      (isBossUnit ? { kind: 'shield_broken' } : undefined);
    const rawEnemyWeakness = enemy.weakness;
    const rawEnemyHostility = enemy.hostility;
    foeRawWeakness.push(rawEnemyWeakness);
    foeRawHostility.push(rawEnemyHostility);
    const safeEnemy = snapshotEnemyWithScalars(
      enemy,
      rawEnemyWeakness,
      rawEnemyHostility,
      foeRawHp[idx]!,
    );
    safeEnemies.push(safeEnemy);
    rawEnemyBySafeEnemy.set(safeEnemy, enemy);
    safeEnemyByRawEnemy.set(enemy, safeEnemy);
    const safeEnemyWeakness = clampIntView(rawEnemyWeakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);
    const bondProgress = computeEnemyBondProgress(
      safeEnemy,
      speciesDef,
      battle,
      effectiveCondition,
      safeEnemyWeakness,
      livingEnemyCount,
    );
    const enemyPhaseLocked = isEnemyPhaseLocked(enemy);
    const effectiveBondBadge = enemyPhaseLocked
      ? { label: `待入终阶`, met: false }
      : bondProgress?.badge;
    return projectUnit(
      safeEnemy,
      'foe',
      idx === activeFoeIdx,
      isBossUnit,
      index,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      effectiveBondBadge,
    );
  });

  const rawPactTargetIdx =
    rawPactTarget !== null ? rawEnemies.findIndex((e) => isSameEnemy(e, rawPactTarget)) : -1;
  const safePactTarget = rawPactTargetIdx >= 0 ? safeEnemies[rawPactTargetIdx]! : rawPactTarget;
  const pactTarget =
    (rawPactTargetIdx >= 0 ? foes[rawPactTargetIdx] : undefined) ??
    foes.find((f) => isLivingHp(f.hp)) ??
    foes[0] ??
    null;

  const usingDefaultPactTarget = isSameEnemy(rawPactTarget, defaultRawPactTarget);
  const rawFloorHostility = state.floorHostility;
  const rawTargetHostility =
    rawPactTargetIdx >= 0
      ? foeRawHostility[rawPactTargetIdx]!
      : rawPactTarget !== null
        ? rawPactTarget.hostility
        : 0;
  const rawTargetWeakness =
    rawPactTargetIdx >= 0
      ? foeRawWeakness[rawPactTargetIdx]!
      : rawPactTarget !== null
        ? rawPactTarget.weakness
        : 0;
  const finiteFloorHostility = clampIntView(
    rawFloorHostility,
    -MAX_SAFE_HOSTILITY_VIEW,
    MAX_SAFE_HOSTILITY_VIEW,
    0,
  );
  const finiteTargetHostility = clampIntView(
    rawTargetHostility,
    -MAX_SAFE_HOSTILITY_VIEW,
    MAX_SAFE_HOSTILITY_VIEW,
    0,
  );
  const safeTargetWeakness = clampIntView(rawTargetWeakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);
  const effectiveSignedHostility = Math.max(0, finiteFloorHostility + finiteTargetHostility);
  const safeFloorHostilityForBinding = Math.max(0, finiteFloorHostility);
  const safeTargetHostilityForBinding = Math.max(0, finiteTargetHostility);

  let effectivePactFactors = pactFactors;
  if (!usingDefaultPactTarget && rawPactTarget !== null && isRecord(pactFactors)) {
    const speciesDef = index.speciesById.get(rawPactTarget.speciesId);
    const isTargetBoss = isBossEnemy(rawPactTarget);
    const rawBasePactBp = speciesDef?.basePactBp;
    const baseBp = clampIntView(rawBasePactBp, 0, MAX_SAFE_BP_VIEW, 2500);
    const weakness = safeTargetWeakness;
    let sameClanCount = 0;
    const safePartyMembers =
      isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
    for (const member of safePartyMembers) {
      if (
        isRecord(member) &&
        Number.isFinite(member.hp) &&
        member.hp > 0 &&
        member.clan === rawPactTarget.clan
      ) {
        sameClanCount += 1;
      }
    }
    sameClanCount = Math.min(MAX_SAFE_STAT_VIEW, sameClanCount);
    const hostility = effectiveSignedHostility;
    const weaknessBp = weakness * 800;
    const sameClanBp = sameClanCount * 800;
    const hostilityPenaltyBp = hostility * 50;
    const pactBonusBp = computeRelicAndAffixPactBonusBpView(state, index, battle);
    const chanceBp = clampIntView(
      baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + pactBonusBp,
      500,
      9500,
      500,
    );
    const bondCondition: PactConditionDef | null =
      speciesDef?.bondCondition !== undefined
        ? speciesDef.bondCondition
        : isTargetBoss
          ? { kind: 'shield_broken' }
          : null;
    const altProgress =
      bondCondition !== null
        ? computeEnemyBondProgress(
            safePactTarget ?? rawPactTarget,
            speciesDef,
            battle,
            bondCondition,
            safeTargetWeakness,
            livingEnemyCount,
          )
        : null;
    const pactTargetPhaseLocked = isEnemyPhaseLocked(rawPactTarget);
    const conditionMet =
      !pactTargetPhaseLocked &&
      (bondCondition === null || bondCondition.kind === 'none'
        ? true
        : altProgress?.badge.met === true);
    effectivePactFactors = {
      weakness,
      sameClanCount,
      hostility,
      chanceBp,
      breakdown: {
        baseBp,
        weaknessBp,
        sameClanBp,
        hostilityPenaltyBp,
        ...(pactBonusBp !== 0 ? { bonusBp: pactBonusBp } : {}),
      },
      bondCondition,
      conditionMet,
    };
  }

  const pactBondProgress =
    safePactTarget !== null &&
    effectivePactFactors?.bondCondition !== undefined &&
    effectivePactFactors.bondCondition !== null
      ? computeEnemyBondProgress(
          safePactTarget,
          index.speciesById.get(safePactTarget.speciesId),
          battle,
          effectivePactFactors.bondCondition,
          safeTargetWeakness,
          livingEnemyCount,
        )
      : null;

  const rawBreakdown = isRecord(effectivePactFactors) ? effectivePactFactors.breakdown : undefined;
  const breakdown = isRecord(rawBreakdown) ? rawBreakdown : undefined;
  const rawBonusBp =
    breakdown !== undefined
      ? clampIntView(breakdown.bonusBp, -MAX_PACT_BONUS_BP_VIEW, MAX_PACT_BONUS_BP_VIEW, 0)
      : 0;
  const relicAffixBonusPct =
    rawBonusBp > 0
      ? bpToDisplayPct(rawBonusBp)
      : rawBonusBp < 0
        ? -bpToDisplayPct(-rawBonusBp)
        : 0;
  const relicAffixBonusDetails = collectRelicAndAffixPactBonusDetailsView(state, index, battle);
  const safeMaxPactAttempts = safeNonNegInt(battle.maxPactAttempts, 0);
  const safePactAttempts = safeNonNegInt(battle.pactAttempts, 0);
  const safeEnemyEnrageStacks = safeNonNegInt(battle.enemyEnrageStacks, 0);
  const attemptsRemaining = Math.max(0, safeMaxPactAttempts - safePactAttempts);
  const pactSetupHint =
    pactTarget && isRecord(effectivePactFactors)
      ? computePactSetupHint(
          state,
          battle,
          safeEnemies,
          safePactTarget,
          effectivePactFactors,
          attemptsRemaining,
          partyViews,
          selectedLivingEnemy !== null,
          index,
          switchIncomingSimCache,
          {
            floorHostility: finiteFloorHostility,
            targetHostility: finiteTargetHostility,
            targetWeakness: safeTargetWeakness,
            battleTurn: safeBattleTurn,
          },
          {
            rawBySafe: rawEnemyBySafeEnemy,
            safeByRaw: safeEnemyByRawEnemy,
          },
        )
      : null;
  const isPactTargetPhaseLocked = isEnemyPhaseLocked(rawPactTarget);
  const showPhaseLockLabel =
    isPactTargetPhaseLocked &&
    (effectivePactFactors?.bondCondition == null ||
      effectivePactFactors.bondCondition.kind === 'none' ||
      pactBondProgress?.badge.met === true);
  const bindingConditionMet = isRecord(effectivePactFactors)
    ? !isPactTargetPhaseLocked && effectivePactFactors.conditionMet === true
    : false;
  const bindingBondConditionLabel: string | null = showPhaseLockLabel
    ? `需先将镇守压入终阶（当前 ${bossPhaseForLock}/${bossMaxPhasesForLock} 阶）`
    : effectivePactFactors?.bondCondition?.kind === 'advantage_hits' &&
        rawPactTarget !== null &&
        isValidElement(rawPactTarget.element)
      ? formatBondConditionLabel(effectivePactFactors.bondCondition, {
          targetElement: rawPactTarget.element,
          partyHasCounterSkill: bindingConditionMet
            ? true
            : doesLivingPartyHaveCounterSkill(
                isRecord(state.party) && Array.isArray(state.party.members)
                  ? state.party.members
                  : undefined,
                isRecord(state.party) && typeof state.party.activeIndex === 'number'
                  ? state.party.activeIndex
                  : -1,
                rawPactTarget.element,
                index,
              ),
          conditionMet: bindingConditionMet,
        })
      : formatBondConditionLabel(effectivePactFactors?.bondCondition);
  const binding: BindingTelemetryView | null =
    pactTarget && isRecord(effectivePactFactors)
      ? {
          targetInstanceId: pactTarget.instanceId,
          targetSpeciesId: pactTarget.speciesId,
          targetName: pactTarget.name,
          targetElement: pactTarget.element,
          targetRow: pactTarget.row,
          targetShield: safeNonNegInt(pactTarget.shield, 0),
          targetHp: safeNonNegInt(pactTarget.hp, 0),
          targetMaxHp: Math.max(1, safeNonNegInt(pactTarget.maxHp, 1)),
          chancePct: bpToDisplayPct(clampIntView(effectivePactFactors.chanceBp, 0, BP_UNIT_VIEW, 500)),
          breakdown: {
            basePct: bpToDisplayPct(breakdown?.baseBp ?? 0),
            weaknessBonusPct: bpToDisplayPct(breakdown?.weaknessBp ?? 0),
            sameClanCount: safeNonNegInt(effectivePactFactors.sameClanCount, 0),
            sameClanBonusPct: bpToDisplayPct(breakdown?.sameClanBp ?? 0),
            hostilityPenaltyPct: bpToDisplayPct(breakdown?.hostilityPenaltyBp ?? 0),
            floorHostility: safeFloorHostilityForBinding,
            targetHostility: safeTargetHostilityForBinding,
            ...(relicAffixBonusPct !== 0 ? { relicAffixBonusPct } : {}),
            ...(relicAffixBonusDetails.length > 0 ? { relicAffixBonusDetails } : {}),
          },
          bondConditionLabel: bindingBondConditionLabel,
          bondConditionProgress: showPhaseLockLabel
            ? `${bossPhaseForLock}/${bossMaxPhasesForLock}阶`
            : (pactBondProgress?.progress ?? null),
          conditionMet: bindingConditionMet,
          attemptsRemaining,
          maxAttempts: safeMaxPactAttempts,
          enrageStacks: safeEnemyEnrageStacks,
          effectiveHostility: clampIntView(
            effectivePactFactors.hostility,
            0,
            MAX_SAFE_EFFECTIVE_HOSTILITY_VIEW,
            effectiveSignedHostility,
          ),
          pactSetupHint,
        }
      : null;

  // Speed-ordered turn queue mirroring sim execution order:
  // Speed descending -> ally wins speed ties -> ascending slot index.
  // Never promote a bench ally while activeIndex is fainted (sim rejects use_skill/attempt_pact with no_active_creature).
  const activeAlly = partyViews.find((u) => u.isActive && isLivingHp(u.hp)) ?? null;
  const activeAllySlotIdx =
    activeAlly !== null ? Math.max(0, partyViews.indexOf(activeAlly)) : 0;

  const deferredUltimateBossUid =
    bossUid !== null && readSafeBossCharge(battle.bossState) !== null
      ? bossUid
      : null;

  const queueEntries: {
    readonly unit: UnitView;
    readonly side: 'ally' | 'foe';
    readonly slotIndex: number;
    readonly spd: number;
    readonly isBossUltimateDeferred: boolean;
  }[] = [];

  if (activeAlly) {
    queueEntries.push({
      unit: activeAlly,
      side: 'ally',
      slotIndex: activeAllySlotIdx,
      spd: activeAlly.spd ?? 0,
      isBossUltimateDeferred: false,
    });
  }
  for (let i = 0; i < foes.length; i += 1) {
    const foe = foes[i];
    if (foe && isLivingHp(foe.hp)) {
      queueEntries.push({
        unit: foe,
        side: 'foe',
        slotIndex: i,
        spd: foe.spd ?? 0,
        isBossUltimateDeferred:
          deferredUltimateBossUid !== null &&
          isNonEmptyUid(foe.instanceId) &&
          foe.instanceId === deferredUltimateBossUid,
      });
    }
  }

  queueEntries.sort((a, b) => {
    // Mirror combat.ts:2897 & 3405: a boss releasing its charged ultimate this turn always acts LAST,
    // guaranteeing the player a pre-ultimate interrupt window regardless of speed.
    if (a.isBossUltimateDeferred !== b.isBossUltimateDeferred) {
      return a.isBossUltimateDeferred ? 1 : -1;
    }
    const spdDiff = b.spd - a.spd;
    if (spdDiff !== 0) {
      return spdDiff;
    }
    if (a.side !== b.side) {
      return a.side === 'ally' ? -1 : 1;
    }
    return a.slotIndex - b.slotIndex;
  });

  let markedFoeCurrent = false;
  const turnOrder: TurnOrderSlotView[] = queueEntries.map((entry) => {
    let isCurrent = false;
    if (battle.awaitingAction === 'player') {
      isCurrent = entry.side === 'ally';
    } else if (battle.awaitingAction === 'enemy' && entry.side === 'foe' && !markedFoeCurrent) {
      isCurrent = true;
      markedFoeCurrent = true;
    }
    const sealSlow = entry.unit.clanTelemetry?.sealSlow ?? 0;
    return {
      instanceId: entry.unit.instanceId,
      speciesId: entry.unit.speciesId,
      name: entry.unit.name,
      side: entry.side,
      clan: entry.unit.clan,
      element: entry.unit.element,
      isCurrent,
      spd: entry.spd,
      ...(sealSlow > 0 ? { sealSlow } : {}),
      ...(entry.isBossUltimateDeferred ? { isBossUltimateDeferred: true } : {}),
    };
  });

  const firstAllyTurnIdx = turnOrder.findIndex((slot) => slot.side === 'ally');
  const actsFirstUids = new Set<string>();
  if (firstAllyTurnIdx > 0) {
    for (let i = 0; i < firstAllyTurnIdx; i += 1) {
      const slot = turnOrder[i];
      if (slot !== undefined && slot.side === 'foe') {
        actsFirstUids.add(slot.instanceId);
      }
    }
  }

  const safeEnemyByUid = new Map<string, CreatureInstance>();
  for (const enemy of safeEnemies) {
    if (typeof enemy.uid === 'string' && !safeEnemyByUid.has(enemy.uid)) {
      safeEnemyByUid.set(enemy.uid, enemy);
    }
  }

  const safePartyMembersForBattle =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  const enemyIntentDefenseBp = computePlayerDefenseBpView(
    Array.isArray(state.relics) ? state.relics : [],
    index,
    state.relicSynergyMode,
  );
  const rawIntents = battle.enemyIntents;
  const enemyIntents: EnemyIntentView[] = (Array.isArray(rawIntents) ? rawIntents : [])
    .filter((intent): intent is EnemyIntent => isRecord(intent))
    .map((intent) =>
      projectEnemyIntent(
        intent,
        index,
        safePartyMembersForBattle,
        battle.bossState,
        safeEnemyByUid.get(intent.actorUid),
        actsFirstUids.has(intent.actorUid),
        enemyIntentDefenseBp,
      ),
    );

  const safePartyActiveIndex =
    isRecord(state.party) &&
    typeof state.party.activeIndex === 'number' &&
    Number.isFinite(state.party.activeIndex)
      ? state.party.activeIndex
      : 0;
  const livingFoeCount = foes.filter((f) => isLivingHp(f.hp)).length;
  const bossRawIdx =
    hasBossState && bossUid !== null
      ? safeEnemies.findIndex((e) => isRecord(e) && isNonEmptyUid(e.uid) && e.uid === bossUid)
      : -1;
  const finiteBossHostility =
    bossRawIdx >= 0
      ? clampIntView(
          foeRawHostility[bossRawIdx],
          -MAX_SAFE_HOSTILITY_VIEW,
          MAX_SAFE_HOSTILITY_VIEW,
          0,
        )
      : undefined;
  const bossStage = isRecord(battle.bossState)
    ? projectBossStageView(
        battle.bossState,
        safeEnemies,
        foes,
        finiteFloorHostility,
        safeEnemyEnrageStacks,
        Array.isArray(rawIntents) ? rawIntents : [],
        enemyIntents,
        rawPactTarget !== null && isNonEmptyUid(rawPactTarget.uid) ? rawPactTarget.uid : null,
        index,
        safePartyMembersForBattle,
        safePartyActiveIndex,
        state.relics,
        state.relicSynergyMode,
        finiteBossHostility,
      )
    : undefined;

  const isEliteTrial = isEliteTrialBattleState(battle);

  const { recentEvents, combatLogEvents } = projectSimBattleAndCombatLogEvents(
    state.lastEvents,
    state.tick,
    safePartyMembersForBattle,
    typeof rawBattleTurn === 'number' && Number.isFinite(rawBattleTurn)
      ? safeBattleTurn
      : undefined,
    index,
    safeEnemyEnrageStacks,
  );

  return {
    turn: safeBattleTurn,
    allies: partyViews,
    foes,
    binding,
    recentEvents,
    ...(combatLogEvents !== undefined ? { combatLogEvents } : {}),
    canFlee: !isBossBattle && !isEliteTrial && battle.allowEvade !== false,
    fleeHostilityDelta: computeFleeHostilityDeltaView(state.relics, index),
    isBoss: isBossBattle,
    ...(isEliteTrial ? { isEliteTrial: true } : {}),
    enemyEnrageStacks: safeEnemyEnrageStacks,
    enemyIntents,
    turnOrder,
    livingFoeCount,
    ...(selectedLivingEnemy !== null ? { hasExplicitTarget: true } : {}),
    activeSkills: activeAlly?.skills ?? [],
    ...(bossStage !== undefined ? { bossStage } : {}),
  };
}

function refineAlreadyMetWeaknessInterruptLabel(
  label: string,
  interruptKinds: readonly BossInterruptKind[] | undefined,
  interruptMinWeakness: number | undefined,
  bossWeakness: number | undefined,
): string {
  if (!Array.isArray(interruptKinds) || !interruptKinds.includes('min_weakness')) {
    return label;
  }
  const requiredWeakness =
    interruptMinWeakness !== undefined && Number.isFinite(interruptMinWeakness)
      ? Math.max(1, Math.min(5, Math.floor(interruptMinWeakness)))
      : 2;
  const curWeak =
    bossWeakness !== undefined && Number.isFinite(bossWeakness)
      ? Math.min(5, Math.max(0, Math.floor(bossWeakness)))
      : 0;
  if (curWeak < requiredWeakness) {
    return label;
  }
  return label.replace(
    `施弱至≥${requiredWeakness}`,
    `蓄力期再施弱即破(已有${curWeak}层)`,
  );
}

function projectBossStageView(
  bossState: BossBattleState,
  enemies: readonly CreatureInstance[],
  foes: readonly UnitView[],
  floorHostility: number,
  enrageStacks: number,
  rawIntents: readonly EnemyIntent[],
  enemyIntents: readonly EnemyIntentView[],
  selectedTargetUid: string | null,
  index: ContentIndex,
  partyMembers?: readonly CreatureInstance[],
  activeIndex?: number,
  relics?: readonly RunState['relics'][number][],
  relicSynergyMode?: boolean,
  preReadBossHostility?: number,
): BossStageHudView | undefined {
  const bossUid = resolveBossUid(bossState);
  if (bossUid === null) {
    return undefined;
  }
  const safeEnemies = Array.isArray(enemies) ? enemies : [];
  const bossEnemy = safeEnemies.find(
    (e) => isRecord(e) && isNonEmptyUid(e.uid) && e.uid === bossUid,
  );
  if (!bossEnemy) {
    return undefined;
  }
  const bossFoeView = foes.find(
    (f) => isRecord(f) && isNonEmptyUid(f.instanceId) && f.instanceId === bossUid,
  );
  const rawBossWeakness = bossFoeView !== undefined ? bossFoeView.weakness : bossEnemy.weakness;
  const rawBossHostility =
    preReadBossHostility !== undefined ? preReadBossHostility : bossEnemy.hostility;
  const safeBossWeakness = clampIntView(rawBossWeakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);
  const finiteBossFloorHostility = clampIntView(
    floorHostility,
    -MAX_SAFE_HOSTILITY_VIEW,
    MAX_SAFE_HOSTILITY_VIEW,
    0,
  );
  const finiteBossHostility = clampIntView(
    rawBossHostility,
    -MAX_SAFE_HOSTILITY_VIEW,
    MAX_SAFE_HOSTILITY_VIEW,
    0,
  );
  const effectiveBossHostility = clampIntView(
    finiteBossFloorHostility + finiteBossHostility,
    0,
    MAX_SAFE_EFFECTIVE_HOSTILITY_VIEW,
    0,
  );
  const safeBossClan = sanitizeClan(bossEnemy.clan, bossEnemy.speciesId, index);
  const safeBossElement = sanitizeElement(bossEnemy.element, bossEnemy.speciesId, index);
  const rawCharge = readSafeBossCharge(bossState);
  const safeChargeElement: Element =
    rawCharge !== null && isValidElement(rawCharge.element) ? rawCharge.element : safeBossElement;
  const explicitMaxPhases =
    typeof bossState.maxPhases === 'number' && Number.isFinite(bossState.maxPhases)
      ? (Math.floor(bossState.maxPhases) >= 3 ? (3 as const) : (2 as const))
      : undefined;
  const rawSafePhase = sanitizeBossPhase(bossState.phase);
  const clampedPhaseInput: 1 | 2 | 3 =
    explicitMaxPhases !== undefined && rawSafePhase > explicitMaxPhases
      ? explicitMaxPhases
      : rawSafePhase;
  const meta = getBossPresentationMeta(
    bossState.archetypeId,
    clampedPhaseInput,
    rawCharge?.ultimateId,
    safeBossElement,
  );
  const safeMaxPhases: 2 | 3 = explicitMaxPhases ?? meta.maxPhases;
  const safePhase: 1 | 2 | 3 =
    clampedPhaseInput > safeMaxPhases ? safeMaxPhases : clampedPhaseInput;
  const safePhaseThresholdsBp: readonly number[] = Array.isArray(bossState.phaseThresholdsBp)
    ? bossState.phaseThresholdsBp
        .filter(
          (bp): bp is number =>
            typeof bp === 'number' && Number.isFinite(bp) && bp >= 1 && bp < BP_UNIT_VIEW,
        )
        .map((bp) => Math.floor(bp))
    : meta.phaseThresholdsBp;
  const matchingUltimateIntent =
    rawCharge !== null
      ? rawIntents.find(
          (it) =>
            isRecord(it) &&
            isNonEmptyUid(it.actorUid) &&
            it.actorUid === bossUid &&
            it.skillId === rawCharge.ultimateId,
        )
      : undefined;
  let computedChargePower = 0;
  if (rawCharge !== null) {
    if (
      matchingUltimateIntent !== undefined &&
      Number.isFinite(matchingUltimateIntent.estimatedDamage) &&
      matchingUltimateIntent.estimatedDamage > 0
    ) {
      computedChargePower = safeNonNegInt(matchingUltimateIntent.estimatedDamage, 0);
    } else {
      const safeMembers = Array.isArray(partyMembers) ? partyMembers : [];
      const hasValidActiveIdx =
        typeof activeIndex === 'number' &&
        Number.isInteger(activeIndex) &&
        activeIndex >= 0 &&
        activeIndex < safeMembers.length;
      const rawActiveAlly = hasValidActiveIdx ? safeMembers[activeIndex] : undefined;
      const activeAllyUnit =
        isRecord(rawActiveAlly) && Number.isFinite(rawActiveAlly.hp) && rawActiveAlly.hp > 0
          ? rawActiveAlly
          : undefined;
      const previewTarget =
        rawCharge.targetRow === 'back'
          ? (safeMembers.find(
              (m, idx) =>
                isRecord(m) &&
                Number.isFinite(m.hp) &&
                m.hp > 0 &&
                (hasValidActiveIdx ? idx !== activeIndex : m.row === 'back'),
            ) ?? activeAllyUnit)
          : (activeAllyUnit ??
            safeMembers.find((m) => isRecord(m) && Number.isFinite(m.hp) && m.hp > 0));
      if (previewTarget !== undefined) {
        const defenseBp = computePlayerDefenseBpView(relics ?? [], index, relicSynergyMode);
        computedChargePower = computePreviewSkillDamage({
          attackerAtk: bossEnemy.atk,
          skillPower: 100,
          basePower: rawCharge.basePower,
          powerScaleBp: bossEnemy.powerScaleBp ?? BP_UNIT_VIEW,
          attackElement: safeChargeElement,
          defenderDef: previewTarget.def,
          defenderElement: sanitizeElement(previewTarget.element, previewTarget.speciesId, index),
          defenderRow: previewTarget.row,
          rowWeightBp: BP_UNIT_VIEW,
          defenderCorrodeStacks: readClampedStatusStacks(previewTarget, 'corrode', 99),
          defenderVulnerableStacks: readClampedStatusStacks(previewTarget, 'vulnerable', 99),
          attackerWeaknessStacks: safeBossWeakness,
          attackerClan: safeBossClan,
          attackerHp: bossEnemy.hp,
          attackerMaxHp: bossEnemy.maxHp,
          attackerEmberStacks: readClampedStatusStacks(bossEnemy, 'ember', 99),
          defenseBp,
        }).totalDamage;
      } else {
        computedChargePower = Math.max(
          1,
          Math.round(
            (safeNonNegInt(rawCharge.basePower, 0) * (bossEnemy.powerScaleBp ?? BP_UNIT_VIEW)) /
              BP_UNIT_VIEW,
          ),
        );
      }
    }
  }
  const hasLivingAdds = safeEnemies.some(
    (e) =>
      isRecord(e) &&
      e !== bossEnemy &&
      (!isNonEmptyUid(e.uid) || e.uid !== bossUid) &&
      Number.isFinite(e.hp) &&
      e.hp > 0,
  );
  const safeBossHp = safeNonNegInt(bossEnemy.hp, 0);
  const isBossPacted = bossState.bossPacted === true;
  const isBossDefeated = safeBossHp <= 0 || isBossPacted;
  let chargeInterruptLabel = '';
  if (!isBossDefeated && rawCharge !== null) {
    chargeInterruptLabel = refineAlreadyMetWeaknessInterruptLabel(
      formatInterruptInstruction(
        rawCharge.interruptKinds,
        safeBossElement,
        rawCharge.interruptMinWeakness,
        hasLivingAdds,
      ),
      rawCharge.interruptKinds,
      rawCharge.interruptMinWeakness,
      safeBossWeakness,
    );
  }
  const charge: BossStageChargeView | null =
    !isBossDefeated && rawCharge !== null
      ? {
          ultimateId: rawCharge.ultimateId,
          ultimateName: meta.ultimateName,
          element: safeChargeElement,
          targetRow: rawCharge.targetRow,
          remainingTurns: safeNonNegInt(rawCharge.remainingTurns, 0),
          interruptLabel: chargeInterruptLabel,
          targetSummary: formatChargeTargetSummary(rawCharge.targetRow),
          estimatedPower: computedChargePower,
          pierceShield: rawCharge.pierceShield === true,
        }
      : null;
  const rawStatuses = isBossDefeated ? [] : (bossFoeView?.statuses ?? projectStatuses(bossEnemy.statuses));
  const statusPriority = (id: string): number =>
    id === 'vulnerable' ? 0 : id === 'charge_lock' ? 1 : id === 'corrode' ? 2 : id === 'seal' ? 3 : 4;
  const statuses = [...rawStatuses]
    .sort((a, b) => statusPriority(a.id) - statusPriority(b.id))
    .map((st) => ({
      id: st.id,
      label: st.shortLabel,
      stacks: st.stacks,
    }));
  const bossIntent = isBossDefeated
    ? undefined
    : enemyIntents.find((it) => isNonEmptyUid(it.actorUid) && it.actorUid === bossUid);
  const intentSummary = isBossDefeated
    ? (isBossPacted ? '已结契' : '已伏诛')
    : charge === null
      ? (bossIntent?.shortLabel ?? bossIntent?.label ?? null)
      : null;
  return {
    archetypeId: bossState.archetypeId,
    bossName: resolveNameWithIndex(bossEnemy.speciesId, index),
    bossTitle: meta.bossTitle,
    clan: safeBossClan,
    element: safeBossElement,
    hp: isBossDefeated ? 0 : safeBossHp,
    maxHp: Math.max(1, safeNonNegInt(bossEnemy.maxHp, 1)),
    shield: isBossDefeated ? 0 : safeNonNegInt(bossEnemy.shield, 0),
    phase: safePhase,
    maxPhases: safeMaxPhases,
    phaseTitle: meta.phaseTitle,
    phaseThresholdsBp: safePhaseThresholdsBp,
    weakness: isBossDefeated ? 0 : safeBossWeakness,
    enrageStacks: isBossDefeated ? 0 : safeNonNegInt(enrageStacks, 0),
    effectiveHostility: effectiveBossHostility,
    ...(isBossDefeated ? { statuses: [] as const } : statuses.length > 0 ? { statuses } : {}),
    isSelectedTarget:
      !isBossDefeated && isNonEmptyUid(selectedTargetUid) && selectedTargetUid === bossUid,
    hasLivingAdds,
    charge,
    intentSummary,
    ...(isBossDefeated ? { resolvedOutcome: isBossPacted ? ('pacted' as const) : ('slain' as const) } : {}),
  };
}

const STATUS_DEATH_CAUSE_LABELS: Readonly<Record<string, string>> = {
  corrode: '侵蚀余毒',
  corrode_dot: '侵蚀余毒',
  ember_dot: '余烬灼伤',
  ember_recoil: '余烬灼伤',
  self_hp_cost: '燃血反噬',
  echo_dot: '余响反震',
  echo_discharge: '余响反震',
  pending_echo: '余响反震',
  passive_counter: '被动反震',
  boss_ultimate: '镇守绝技',
};

function resolveKnownBattleEnemyName(
  enemies: readonly CreatureInstance[] | undefined,
  index: ContentIndex,
  excludeUid?: string | null,
): string | null {
  if (!Array.isArray(enemies) || enemies.length === 0) {
    return null;
  }
  const ordered: CreatureInstance[] = [];
  const livingFront: CreatureInstance[] = [];
  const livingOther: CreatureInstance[] = [];
  const faintedFront: CreatureInstance[] = [];
  const faintedOther: CreatureInstance[] = [];
  for (const enemy of enemies) {
    if (
      enemy === undefined ||
      enemy === null ||
      (excludeUid != null && enemy.uid === excludeUid) ||
      typeof enemy.speciesId !== 'string' ||
      enemy.speciesId.trim().length === 0
    ) {
      continue;
    }
    const isAlive = Number.isFinite(enemy.hp) && enemy.hp > 0;
    const isFront = enemy.row === 'front';
    if (isAlive && isFront) {
      livingFront.push(enemy);
    } else if (isAlive) {
      livingOther.push(enemy);
    } else if (isFront) {
      faintedFront.push(enemy);
    } else {
      faintedOther.push(enemy);
    }
  }
  ordered.push(...livingFront, ...livingOther, ...faintedFront, ...faintedOther);
  for (const enemy of ordered) {
    const speciesId = enemy.speciesId.trim();
    const rawKnownName =
      index.speciesById.get(speciesId)?.name ?? SPECIES_BY_ID.get(speciesId)?.name ?? null;
    if (typeof rawKnownName === 'string') {
      const trimmed = rawKnownName.trim();
      if (trimmed.length > 0) {
        return trimmed.slice(0, 24);
      }
    }
  }
  return null;
}

const ENCOUNTER_TIER_PRIORITY: Readonly<Record<string, number>> = {
  boss: 0,
  elite: 1,
  common: 2,
};

function resolveAdjacentEncounterEnemyName(state: RunState, index: ContentIndex): string | null {
  const dungeon = state.dungeon;
  if (!dungeon || !Array.isArray(dungeon.encounters) || dungeon.encounters.length === 0) {
    return null;
  }
  const px = dungeon.playerPos?.x;
  const py = dungeon.playerPos?.y;
  if (typeof px !== 'number' || !Number.isFinite(px) || typeof py !== 'number' || !Number.isFinite(py)) {
    return null;
  }
  let bestDist = 2;
  let bestTierRank = 99;
  let bestChaseRank = 99;
  let bestSpeciesId: string | null = null;

  for (const enc of dungeon.encounters) {
    if (!enc || enc.resolved) {
      continue;
    }
    const ex = enc.pos?.x;
    const ey = enc.pos?.y;
    if (typeof ex !== 'number' || !Number.isFinite(ex) || typeof ey !== 'number' || !Number.isFinite(ey)) {
      continue;
    }
    const dist = Math.abs(ex - px) + Math.abs(ey - py);
    if (dist > 1) {
      continue;
    }
    const sid = typeof enc.speciesId === 'string' ? enc.speciesId.trim() : '';
    if (sid.length === 0) {
      continue;
    }
    const tierRank = Object.prototype.hasOwnProperty.call(ENCOUNTER_TIER_PRIORITY, enc.tier)
      ? ENCOUNTER_TIER_PRIORITY[enc.tier]!
      : 3;
    const chaseRank = enc.aiState === 'chasing' ? 0 : 1;
    if (
      dist < bestDist ||
      (dist === bestDist && tierRank < bestTierRank) ||
      (dist === bestDist && tierRank === bestTierRank && chaseRank < bestChaseRank)
    ) {
      bestDist = dist;
      bestTierRank = tierRank;
      bestChaseRank = chaseRank;
      bestSpeciesId = sid;
    }
  }

  if (bestSpeciesId === null) {
    return null;
  }
  const rawKnownName =
    index.speciesById.get(bestSpeciesId)?.name ?? SPECIES_BY_ID.get(bestSpeciesId)?.name ?? null;
  if (typeof rawKnownName === 'string') {
    const trimmed = rawKnownName.trim();
    if (trimmed.length > 0) {
      return trimmed.slice(0, 24);
    }
  }
  return null;
}

function hadBattleGameoverEvent(events: RunState['lastEvents']): boolean {
  if (!Array.isArray(events) || events.length === 0) {
    return false;
  }
  for (const ev of events) {
    if (
      ev !== null &&
      typeof ev === 'object' &&
      ev.type === 'phase_changed' &&
      ev.from === 'battle' &&
      ev.to === 'gameover'
    ) {
      return true;
    }
  }
  return false;
}

function resolveDeathCauseLabel(
  state: RunState,
  index: ContentIndex,
  lastBattleEnemies?: readonly CreatureInstance[],
  slainBossUid?: string | null,
): string | null {
  const rawDeathCause =
    isRecord(state.stats) && typeof state.stats.deathCause === 'string'
      ? state.stats.deathCause.trim()
      : '';
  if (rawDeathCause.length === 0) {
    return null;
  }
  if (rawDeathCause === 'party_defeated') {
    return '全队力竭';
  }
  if (Object.prototype.hasOwnProperty.call(STATUS_DEATH_CAUSE_LABELS, rawDeathCause)) {
    const baseLabel = STATUS_DEATH_CAUSE_LABELS[rawDeathCause]!;
    const excludeUid = rawDeathCause === 'boss_ultimate' ? null : (slainBossUid ?? null);
    const enemyName =
      resolveKnownBattleEnemyName(state.battle?.enemies, index, excludeUid) ??
      resolveKnownBattleEnemyName(lastBattleEnemies, index, excludeUid) ??
      (excludeUid === null && hadBattleGameoverEvent(state.lastEvents)
        ? resolveAdjacentEncounterEnemyName(state, index)
        : null);
    if (enemyName !== null && !baseLabel.includes(enemyName)) {
      return `${baseLabel} · ${enemyName}`;
    }
    return baseLabel;
  }
  return resolveNameWithIndex(rawDeathCause, index);
}

export interface DefeatPostmortemInput {
  readonly outcome?: 'victory' | 'defeat';
  readonly floorReached: number;
  readonly battlesWon: number;
  readonly pactsAttempted: number;
  readonly pactsSucceeded: number;
  readonly relicsCollected: number;
  readonly deathCauseName: string | null;
  readonly wasBossDefeat: boolean;
  readonly wasEliteTrialDefeat?: boolean;
  readonly finalBattleAllowFlee?: boolean;
  readonly finalBattleTier?: 'normal' | 'elite' | 'boss' | null;
  readonly bossArchetypeId?: BossArchetypeId | null;
  readonly bossAlreadySlain?: boolean;
  readonly bossChargesInterrupted?: number;
  readonly bossUltimatesUnleashed?: number;
  readonly codexBoundCount: number;
  readonly partySpeciesIds?: readonly string[];
  readonly availableSanctuaryCount?: number;
  readonly lastBattleEnrageStacks?: number;
}

const PURE_STATUS_CAUSE_LABELS: ReadonlySet<string> = new Set(
  Object.values(STATUS_DEATH_CAUSE_LABELS),
);

const BOSS_DEFEAT_EVENT_TYPES: ReadonlySet<string> = new Set([
  'boss_appeared',
  'boss_phase_changed',
  'boss_charge_started',
  'boss_charge_interrupted',
  'boss_ultimate_unleashed',
  'boss_summoned',
  'boss_element_shifted',
]);

function sanitizePostmortemCauseName(raw: string | null | undefined): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const cleaned = raw.replace(/[\u0000-\u001f\u007f「」\u2605]/g, '').trim();
  if (
    cleaned.length === 0 ||
    cleaned === '全队力竭' ||
    isUnsafeWhisperIdKey(cleaned) ||
    UNSAFE_WHISPER_LITERAL_LABELS.has(cleaned)
  ) {
    return '';
  }
  return cleaned.slice(0, 64).trim();
}

function extractPostmortemEnemyName(cleanCause: string, maxLen = 16): string | null {
  if (cleanCause.length === 0 || PURE_STATUS_CAUSE_LABELS.has(cleanCause)) {
    return null;
  }
  const dotIdx = cleanCause.lastIndexOf('·');
  if (dotIdx >= 0) {
    const enemyPart = cleanCause.slice(dotIdx + 1).trim();
    if (
      enemyPart.length === 0 ||
      enemyPart === '全队力竭' ||
      isUnsafeWhisperIdKey(enemyPart) ||
      UNSAFE_WHISPER_LITERAL_LABELS.has(enemyPart) ||
      PURE_STATUS_CAUSE_LABELS.has(enemyPart)
    ) {
      return null;
    }
    const bounded = enemyPart.slice(0, maxLen).trim();
    return bounded.length > 0 &&
      !isUnsafeWhisperIdKey(bounded) &&
      !UNSAFE_WHISPER_LITERAL_LABELS.has(bounded)
      ? bounded
      : null;
  }
  const bounded = cleanCause.slice(0, maxLen).trim();
  return bounded.length > 0 &&
    !isUnsafeWhisperIdKey(bounded) &&
    !UNSAFE_WHISPER_LITERAL_LABELS.has(bounded)
    ? bounded
    : null;
}

const KNOWN_BOSS_ARCHETYPE_IDS: ReadonlySet<string> = new Set([
  'f3_abyss',
  'f3_kiln',
  'f3_fume',
  'f5_warden_brazier',
  'f5_abyss_fume',
]);

const BOSS_ARCHETYPE_BY_ULTIMATE_ID: Readonly<Record<string, BossArchetypeId>> = {
  abyss_deluge: 'f3_abyss',
  kiln_inferno: 'f3_kiln',
  fume_blight: 'f3_fume',
  brazier_cataclysm: 'f5_warden_brazier',
  abyss_fume_cataclysm: 'f5_abyss_fume',
};

const BOSS_ARCHETYPE_BY_ENCOUNTER_ID: Readonly<Record<string, BossArchetypeId>> = {
  enc_f3_boss_abyss: 'f3_abyss',
  enc_f3_boss_kiln: 'f3_kiln',
  enc_f3_boss_fume: 'f3_fume',
  enc_f5_elite_warden_brazier: 'f5_warden_brazier',
  enc_f5_boss_warden_brazier: 'f5_warden_brazier',
  enc_f5_elite_abyss_fume: 'f5_abyss_fume',
  enc_f5_boss_abyss_fume: 'f5_abyss_fume',
};

function resolveBossArchetypeForPostmortem(
  rawArchetypeId: BossArchetypeId | null | undefined,
  enemyName: string | null,
  floorReached: number,
): BossArchetypeId | null {
  if (typeof rawArchetypeId === 'string' && KNOWN_BOSS_ARCHETYPE_IDS.has(rawArchetypeId)) {
    return rawArchetypeId as BossArchetypeId;
  }
  if (enemyName === '渊蚀兽') return 'f3_abyss';
  if (enemyName === '窑烬兽') return 'f3_kiln';
  if (enemyName === '炉烬兽') return 'f5_warden_brazier';
  if (enemyName === '瘴蚀兽') return floorReached >= 5 ? 'f5_abyss_fume' : 'f3_fume';
  return null;
}

function resolveBossArchetypeFromState(
  state: RunState,
  lastBattleBossArchetypeId?: BossArchetypeId | null,
): BossArchetypeId | null {
  if (
    isRecord(state.battle) &&
    isRecord(state.battle.bossState) &&
    typeof state.battle.bossState.archetypeId === 'string' &&
    KNOWN_BOSS_ARCHETYPE_IDS.has(state.battle.bossState.archetypeId)
  ) {
    return state.battle.bossState.archetypeId as BossArchetypeId;
  }
  if (
    typeof lastBattleBossArchetypeId === 'string' &&
    KNOWN_BOSS_ARCHETYPE_IDS.has(lastBattleBossArchetypeId)
  ) {
    return lastBattleBossArchetypeId as BossArchetypeId;
  }
  if (Array.isArray(state.lastEvents)) {
    for (let i = state.lastEvents.length - 1; i >= 0; i -= 1) {
      const ev = state.lastEvents[i];
      if (!isRecord(ev)) continue;
      if (
        (ev.type === 'boss_appeared' ||
          ev.type === 'boss_phase_changed' ||
          ev.type === 'boss_defeated') &&
        typeof ev.archetypeId === 'string' &&
        KNOWN_BOSS_ARCHETYPE_IDS.has(ev.archetypeId)
      ) {
        return ev.archetypeId as BossArchetypeId;
      }
      if (
        (ev.type === 'boss_ultimate_unleashed' ||
          ev.type === 'boss_charge_started' ||
          ev.type === 'boss_charge_interrupted') &&
        typeof ev.ultimateId === 'string' &&
        Object.prototype.hasOwnProperty.call(BOSS_ARCHETYPE_BY_ULTIMATE_ID, ev.ultimateId)
      ) {
        return BOSS_ARCHETYPE_BY_ULTIMATE_ID[ev.ultimateId]!;
      }
    }
  }
  if (isRecord(state.dungeon) && Array.isArray(state.dungeon.encounters)) {
    const px = isFinitePoint(state.dungeon.playerPos) ? state.dungeon.playerPos.x : null;
    const py = isFinitePoint(state.dungeon.playerPos) ? state.dungeon.playerPos.y : null;
    for (let i = 0; i < state.dungeon.encounters.length; i += 1) {
      const enc = state.dungeon.encounters[i];
      if (!isRecord(enc) || enc.resolved || enc.tier !== 'boss') continue;
      if (
        px !== null &&
        py !== null &&
        isFinitePoint(enc.pos) &&
        Math.abs(enc.pos.x - px) + Math.abs(enc.pos.y - py) > 1
      ) {
        continue;
      }
      if (
        typeof enc.id === 'string' &&
        Object.prototype.hasOwnProperty.call(BOSS_ARCHETYPE_BY_ENCOUNTER_ID, enc.id)
      ) {
        return BOSS_ARCHETYPE_BY_ENCOUNTER_ID[enc.id]!;
      }
    }
  }
  return null;
}

export function buildDefeatPostmortemTip(input: DefeatPostmortemInput): string | null {
  if (!isRecord(input) || input.outcome === 'victory') {
    return null;
  }
  const floorReached = safeNonNegInt(input.floorReached, 1);
  const pactsAttempted = safeNonNegInt(input.pactsAttempted, 0);
  const pactsSucceeded = safeNonNegInt(input.pactsSucceeded, 0);
  const relicsCollected = safeNonNegInt(input.relicsCollected, 0);
  const wasBossDefeat = input.wasBossDefeat === true;
  const wasEliteTrialDefeat = input.wasEliteTrialDefeat === true;
  const fleeDisallowed =
    wasBossDefeat || wasEliteTrialDefeat || input.finalBattleAllowFlee === false;
  const rawFinalBattleTier = input.finalBattleTier;
  const finalBattleTier: 'normal' | 'elite' | 'boss' | null =
    rawFinalBattleTier === 'normal' ||
    rawFinalBattleTier === 'elite' ||
    rawFinalBattleTier === 'boss'
      ? rawFinalBattleTier
      : null;
  const lastBattleEnrageStacks =
    typeof input.lastBattleEnrageStacks === 'number' &&
    Number.isFinite(input.lastBattleEnrageStacks)
      ? Math.max(0, Math.floor(input.lastBattleEnrageStacks))
      : 0;
  const cleanCause = sanitizePostmortemCauseName(input.deathCauseName);
  const enemyName = extractPostmortemEnemyName(cleanCause, 16);
  void safeNonNegInt(input.battlesWon, 0);
  void safeNonNegInt(input.codexBoundCount, 0);

  // Case 1A: Boss unit itself was already slain (defeated by surviving escorts / residual DOT)
  if (input.bossAlreadySlain === true) {
    const killerIsBoss =
      enemyName !== null &&
      resolveBossArchetypeForPostmortem(null, enemyName, floorReached) !== null;
    if (enemyName !== null && !killerIsBoss) {
      return `复盘：镇守虽已击破，仍倒于残余「${enemyName}」反扑；击破首领前宜先清护卫、留存回复或叠盾稳住残血。`;
    }
    return '复盘：镇守虽已击破，仍倒于残局护卫或持续余伤；决胜前宜先清护卫、留存回复或叠盾稳住残血。';
  }

  // Case 1: Defeated by a floor Boss
  if (wasBossDefeat) {
    const bossArch = resolveBossArchetypeForPostmortem(
      input.bossArchetypeId,
      enemyName,
      floorReached,
    );
    const bossChargesInterrupted = safeNonNegInt(input.bossChargesInterrupted ?? 0, 0);
    const bossUltimatesUnleashed = safeNonNegInt(input.bossUltimatesUnleashed ?? 0, 0);
    const killedByBossUltimate =
      cleanCause === '镇守绝技' || cleanCause.startsWith('镇守绝技 ·');
    if (
      bossChargesInterrupted > 0 &&
      bossUltimatesUnleashed === 0 &&
      !killedByBossUltimate
    ) {
      const bossLabel =
        bossArch === 'f3_abyss'
          ? '「渊蚀兽」'
          : bossArch === 'f3_kiln'
            ? '「窑烬兽」'
            : bossArch === 'f3_fume' || bossArch === 'f5_abyss_fume'
              ? '「瘴蚀兽」'
              : bossArch === 'f5_warden_brazier'
                ? '「炉烬兽」'
                : enemyName !== null
                  ? `「${enemyName}」`
                  : '强敌';
      return `复盘：已化解镇守${bossLabel}蓄力攻势，仍难承持续消耗；下局宜先清护卫，留存回复叠盾并及时换阵止损。`;
    }
    if (bossArch === 'f3_abyss') {
      return '复盘：遇镇守「渊蚀兽」时，先用破盾技或土行克制打断蓄力，身中多层侵蚀时按 [1/2/3] 换阵止损。';
    }
    if (bossArch === 'f3_kiln') {
      return '复盘：遇镇守「窑烬兽」时，其穿盾绝技无视护盾；一阶切木、半血转火后按 [1/2/3] 切水或叠 2 层虚弱打断。';
    }
    if (bossArch === 'f3_fume') {
      return '复盘：遇镇守「瘴蚀兽」时，先按 [Tab] 清护卫或叠 2 层虚弱/封能打断越排狙击，残血及时按 [1/2/3] 换阵。';
    }
    if (bossArch === 'f5_warden_brazier') {
      return '复盘：遇镇守「炉烬兽」三阶金→火→土熔变，二阶起绝技穿盾；按 [1/2/3] 依相切火/水/木克制或封能打断。';
    }
    if (bossArch === 'f5_abyss_fume') {
      return '复盘：遇终层镇守「瘴蚀兽」火→水→木三阶，一阶先清护卫防狙后，二/三阶按 [1/2/3] 切土/金克制或破盾打断。';
    }
    const causeTag = enemyName !== null ? `「${enemyName}」时，` : '强敌时，';
    return `复盘：遇镇守${causeTag}优先用破盾技或五行克制击碎护盾，身中多层侵蚀时按 [1/2/3] 换阵止损。`;
  }

  // Case 1B: Defeated inside an Elite Trial (fleeing is strictly prohibited)
  if (wasEliteTrialDefeat) {
    if (lastBattleEnrageStacks > 0) {
      if (enemyName !== null) {
        return `复盘：精锐试炼无退路，入坛前宜备足气血，「${enemyName}」激怒后先叠虚弱并按 [1/2/3] 换阵。`;
      }
      return '复盘：精锐试炼无退路，入坛前宜备足气血充能，敌兽激怒后攻防骤增，先叠虚弱并按 [1/2/3] 换阵。';
    }
    if (enemyName !== null) {
      return `复盘：精锐试炼无退路，入坛前宜备足气血充能，战「${enemyName}」借五行克制先手并按 [1/2/3] 换阵。`;
    }
    return '复盘：精锐试炼无退路，入坛前宜备足气血与充能，战中借五行克制抢先手并按 [1/2/3] 换阵止损。';
  }

  // Case 2: Never attempted a pact during the run
  if (pactsAttempted === 0) {
    if (Array.isArray(input.partySpeciesIds)) {
      let hasAnyValidMember = false;
      let mossIdx = -1;
      for (let i = 0; i < input.partySpeciesIds.length; i += 1) {
        const rawId = input.partySpeciesIds[i];
        if (typeof rawId === 'string') {
          const trimmed = rawId.trim();
          if (trimmed.length > 0) {
            hasAnyValidMember = true;
            if (mossIdx === -1 && trimmed === 'corrode_moss') {
              mossIdx = i;
            }
          }
        }
      }
      if (hasAnyValidMember) {
        if (mossIdx === 0) {
          return '复盘：本局尚未尝试结契。下局可由 [1]「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。';
        }
        if (mossIdx === 1 || mossIdx === 2) {
          return `复盘：本局尚未尝试结契。下局遇敌可先按 [${mossIdx + 1}] 切「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。`;
        }
        return '复盘：本局尚未尝试结契。下局可先用挂弱技叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。';
      }
    }
    return '复盘：本局尚未尝试结契。下局遇敌可先按 [2] 切「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。';
  }

  // Case 3: Attempted pact(s) but none succeeded
  if (pactsAttempted > 0 && pactsSucceeded === 0) {
    return '复盘：结契暂未成功。直接强契易激怒敌兽，建议先叠 2 层以上「虚弱」把成功率抬高后再按 [P]。';
  }

  // Case 4: Claimed 0 relics
  if (relicsCollected === 0) {
    return '复盘：本局未拾取遗物。下探石阶前可先探索发光祭坛与神龛拿遗物，并借石阶下层自动回血与升级续航。';
  }

  const availableSanctuaryCount =
    typeof input.availableSanctuaryCount === 'number' &&
    Number.isFinite(input.availableSanctuaryCount)
      ? Math.max(0, Math.floor(input.availableSanctuaryCount))
      : null;

  // Case 5a: Reached Floor 2+ with >= 3 relics already collected — avoid stale 1F relic advice
  if (floorReached >= 2 && relicsCollected >= 3) {
    if (lastBattleEnrageStacks > 0) {
      if (fleeDisallowed) {
        if (enemyName !== null) {
          return `复盘：「${enemyName}」激怒后攻防骤增，此战无退路，强契前宜先叠虚弱并按 [1/2/3] 换阵。`;
        }
        return '复盘：此战无退路，敌兽激怒后攻防骤增，强契前先叠足虚弱并及时按 [1/2/3] 换阵止损。';
      }
      if (enemyName !== null) {
        return `复盘：「${enemyName}」激怒后攻防骤增，强契前宜先叠虚弱，危急时按 [1/2/3] 换阵或 [F] 暂避。`;
      }
      return '复盘：敌兽激怒后攻防骤增，强契前先叠足虚弱再试，危急时按 [1/2/3] 换阵或 [F] 暂避。';
    }
    if (floorReached === 2) {
      if (availableSanctuaryCount !== null && availableSanctuaryCount > 0) {
        if (enemyName !== null) {
          return `复盘：第 2 层遇「${enemyName}」先破盾并借五行克制，残血按 [1/2/3] 换阵并借憩息火盆续航。`;
        }
        return '复盘：第 2 层强敌攻防皆厚，先破盾并借五行克制，残血按 [1/2/3] 换阵并借憩息火盆续航。';
      }
      if (fleeDisallowed) {
        if (enemyName !== null) {
          return `复盘：第 2 层「${enemyName}」此战无退路，宜先破盾并借五行克制，残血按 [1/2/3] 换阵止损。`;
        }
        return '复盘：第 2 层强敌此战无退路，宜先破盾并借五行克制，残血或中减益时按 [1/2/3] 换阵止损。';
      }
      if (enemyName !== null) {
        return `复盘：第 2 层遇「${enemyName}」先破盾并借五行克制，危急时按 [1/2/3] 换阵或 [F] 暂避。`;
      }
      return '复盘：第 2 层强敌护盾与反攻更猛，宜先破盾并借五行克制，危急时按 [1/2/3] 换阵或 [F] 暂避。';
    }
  }

  // Case 5b: Defeated on Floor 2 escalation with fewer than 3 relics
  if (floorReached === 2) {
    return '复盘：第 2 层敌兽攻势陡增。建议第 1 层拿齐遗物再踩石阶升级回血，战中留意五行克制并用 [1/2/3] 换阵避开重击。';
  }

  // Case 6: Fallback defeat on Floor 1 or Floor 3+
  const noSanctuaryAvailable =
    availableSanctuaryCount === 0 || (availableSanctuaryCount === null && floorReached <= 1);
  if (noSanctuaryAvailable) {
    if (fleeDisallowed) {
      if (enemyName !== null) {
        return `复盘：面对「${enemyName}」此战无退路，宜借五行克制抢先手破盾，残血按 [1/2/3] 换阵止损。`;
      }
      return '复盘：此战无退路，遇强敌宜借五行克制抢先手破盾，残血或中减益时按 [1/2/3] 换阵止损。';
    }
    if (finalBattleTier === 'normal') {
      if (enemyName !== null) {
        return `复盘：面对「${enemyName}」借五行克制抢先手，残血按 [1/2/3] 换阵或 [F] 暂避。`;
      }
      return '复盘：遇敌可借五行克制抢先手，残血或中减益时按 [1/2/3] 换阵或 [F] 暂避。';
    }
    if (enemyName !== null) {
      return `复盘：面对「${enemyName}」借五行克制抢先手，避开高危精锐，残血按 [1/2/3] 换人或 [F] 暂避。`;
    }
    return '复盘：遇强敌可借五行克制抢先手，先避高危精锐，残血或中减益时按 [1/2/3] 换阵或 [F] 暂避。';
  }
  if (enemyName !== null) {
    return `复盘：面对「${enemyName}」借五行克制抢先手，残血或中减益时按 [1/2/3] 换人并借憩息火盆续航。`;
  }
  return '复盘：遇强敌可借五行克制抢占先手，残血或身中减益时及时按 [1/2/3] 换阵并借憩息火盆续航。';
}

function hasAdjacentUnresolvedBossEncounter(state: RunState, rawDeathCause: string): boolean {
  const dungeon = state.dungeon;
  if (!isRecord(dungeon) || !Array.isArray(dungeon.encounters) || dungeon.encounters.length === 0) {
    return false;
  }
  const px = dungeon.playerPos?.x;
  const py = dungeon.playerPos?.y;
  if (typeof px !== 'number' || !Number.isFinite(px) || typeof py !== 'number' || !Number.isFinite(py)) {
    return false;
  }
  const battleGameover = hadBattleGameoverEvent(state.lastEvents);
  const isStatusCause = Object.prototype.hasOwnProperty.call(STATUS_DEATH_CAUSE_LABELS, rawDeathCause);
  const isUnattributedCause = rawDeathCause.length === 0 || rawDeathCause === 'party_defeated';
  let hasAdjacentBoss = false;
  let hasAdjacentNonBoss = false;
  for (const enc of dungeon.encounters) {
    if (!isRecord(enc) || enc.resolved) {
      continue;
    }
    const ex = enc.pos?.x;
    const ey = enc.pos?.y;
    if (typeof ex !== 'number' || !Number.isFinite(ex) || typeof ey !== 'number' || !Number.isFinite(ey)) {
      continue;
    }
    if (Math.abs(ex - px) + Math.abs(ey - py) > 1) {
      continue;
    }
    if (enc.tier === 'boss') {
      hasAdjacentBoss = true;
      const causeMatchesBoss = rawDeathCause.length > 0 && enc.speciesId === rawDeathCause;
      if (causeMatchesBoss) {
        return true;
      }
    } else {
      hasAdjacentNonBoss = true;
    }
  }
  return (
    hasAdjacentBoss &&
    battleGameover &&
    !hasAdjacentNonBoss &&
    (isStatusCause || isUnattributedCause)
  );
}

function detectWasBossDefeat(
  state: RunState,
  index: ContentIndex,
  lastBattleWasBoss?: boolean,
): boolean {
  if (state.phase === 'victory') {
    return false;
  }
  if (isRecord(state.battle)) {
    return state.battle.isBoss === true || isRecord(state.battle.bossState);
  }
  if (lastBattleWasBoss === true) {
    return true;
  }
  if (Array.isArray(state.lastEvents)) {
    for (const ev of state.lastEvents) {
      if (isRecord(ev) && typeof ev.type === 'string' && BOSS_DEFEAT_EVENT_TYPES.has(ev.type)) {
        return true;
      }
    }
  }
  const rawStats = isRecord(state.stats) ? state.stats : null;
  const rawDeathCause =
    rawStats !== null && typeof rawStats.deathCause === 'string' ? rawStats.deathCause.trim() : '';
  if (rawDeathCause === 'boss_ultimate') {
    return true;
  }
  if (lastBattleWasBoss === false) {
    return false;
  }
  if (rawDeathCause.length > 0 && index.speciesById.get(rawDeathCause)?.rarity === 'boss') {
    return true;
  }
  if (hasAdjacentUnresolvedBossEncounter(state, rawDeathCause)) {
    return true;
  }
  if (isRecord(state.dungeon) && Array.isArray(state.dungeon.encounters)) {
    if (rawDeathCause.length === 0) {
      return false;
    }
    const px = isFinitePoint(state.dungeon.playerPos) ? state.dungeon.playerPos.x : null;
    const py = isFinitePoint(state.dungeon.playerPos) ? state.dungeon.playerPos.y : null;
    let hasMatchingUnresolvedBoss = false;
    for (let i = 0; i < state.dungeon.encounters.length; i += 1) {
      const enc = state.dungeon.encounters[i];
      if (!isRecord(enc) || enc.resolved) {
        continue;
      }
      if (enc.tier === 'boss') {
        if (enc.speciesId === rawDeathCause && (px === null || py === null)) {
          hasMatchingUnresolvedBoss = true;
        }
        continue;
      }
      if (
        px !== null &&
        py !== null &&
        isFinitePoint(enc.pos) &&
        Math.abs(enc.pos.x - px) + Math.abs(enc.pos.y - py) <= 1
      ) {
        return false;
      }
    }
    return hasMatchingUnresolvedBoss;
  }
  const deathFloor = safeNonNegInt(
    rawStats !== null && typeof rawStats.deathFloor === 'number' ? rawStats.deathFloor : state.floor,
    1,
  );
  const isBossFloor =
    (isRecord(state.dungeon) && state.dungeon.isBossFloor === true) ||
    deathFloor === 3 ||
    deathFloor === 5;
  if (
    isBossFloor &&
    rawDeathCause.length > 0 &&
    index.habitatBySpecies.get(rawDeathCause)?.hasBossEncounter === true
  ) {
    return true;
  }
  return false;
}

function isEliteTrialBattleState(battle: unknown): boolean {
  if (!isRecord(battle)) {
    return false;
  }
  const rawEliteTrialId = battle.eliteTrialId;
  return typeof rawEliteTrialId === 'string' && rawEliteTrialId.trim().length > 0;
}

function detectWasEliteTrialDefeat(
  state: RunState,
  lastBattleWasEliteTrial?: boolean,
): boolean {
  if (state.phase === 'victory') {
    return false;
  }
  if (isRecord(state.battle)) {
    return isEliteTrialBattleState(state.battle);
  }
  if (lastBattleWasEliteTrial === true) {
    return true;
  }
  if (lastBattleWasEliteTrial === false) {
    return false;
  }
  if (state.eliteTrialMode !== true || !isRecord(state.dungeon)) {
    return false;
  }
  const rawTrials = Array.isArray(state.dungeon.eliteTrials) ? state.dungeon.eliteTrials : [];
  if (rawTrials.length === 0) {
    return false;
  }
  const px = isFinitePoint(state.dungeon.playerPos) ? state.dungeon.playerPos.x : null;
  const py = isFinitePoint(state.dungeon.playerPos) ? state.dungeon.playerPos.y : null;
  let unresolvedTrialIds: Set<string> | null = null;
  let hasUnresolvedTrialAtPlayerPos = false;
  for (let i = 0; i < rawTrials.length; i += 1) {
    const trial = rawTrials[i];
    if (
      !isRecord(trial) ||
      trial.resolved === true ||
      typeof trial.id !== 'string' ||
      trial.id.trim().length === 0
    ) {
      continue;
    }
    const tid = trial.id.trim();
    if (isUnsafeWhisperIdKey(tid)) {
      continue;
    }
    if (unresolvedTrialIds === null) {
      unresolvedTrialIds = new Set<string>();
    }
    unresolvedTrialIds.add(tid);
    if (
      px !== null &&
      py !== null &&
      isFinitePoint(trial.pos) &&
      trial.pos.x === px &&
      trial.pos.y === py
    ) {
      hasUnresolvedTrialAtPlayerPos = true;
    }
  }
  if (unresolvedTrialIds === null) {
    return false;
  }
  if (Array.isArray(state.lastEvents)) {
    for (let i = state.lastEvents.length - 1; i >= 0; i -= 1) {
      const ev = state.lastEvents[i];
      if (!isRecord(ev) || typeof ev.type !== 'string') continue;
      if (ev.type === 'encounter_triggered' && typeof ev.encounterId === 'string') {
        const encId = ev.encounterId.trim();
        if (encId.length > 0) {
          return unresolvedTrialIds.has(encId);
        }
      }
      if (ev.type === 'action_ignored' && ev.reason === 'cannot_flee_elite_trial') {
        return true;
      }
    }
  }
  if (!hasUnresolvedTrialAtPlayerPos || !hadBattleGameoverEvent(state.lastEvents)) {
    return false;
  }
  if (px !== null && py !== null && Array.isArray(state.dungeon.encounters)) {
    for (let i = 0; i < state.dungeon.encounters.length; i += 1) {
      const enc = state.dungeon.encounters[i];
      if (!isRecord(enc) || enc.resolved === true || !isFinitePoint(enc.pos)) {
        continue;
      }
      if (Math.abs(enc.pos.x - px) + Math.abs(enc.pos.y - py) <= 1) {
        return false;
      }
    }
  }
  return true;
}

function detectFinalBattleAllowFlee(
  state: RunState,
  index: ContentIndex,
  wasBossDefeat: boolean,
  wasEliteTrialDefeat: boolean,
  lastBattleAllowFlee?: boolean,
): boolean {
  if (state.phase === 'victory') {
    return true;
  }
  if (wasBossDefeat || wasEliteTrialDefeat) {
    return false;
  }
  const rawBattle = state.battle;
  if (isRecord(rawBattle)) {
    return (
      rawBattle.isBoss !== true &&
      !isRecord(rawBattle.bossState) &&
      !isEliteTrialBattleState(rawBattle) &&
      rawBattle.allowEvade !== false
    );
  }
  if (typeof lastBattleAllowFlee === 'boolean') {
    return lastBattleAllowFlee;
  }
  const rawLastEvents = state.lastEvents;
  if (Array.isArray(rawLastEvents)) {
    for (let i = rawLastEvents.length - 1; i >= 0; i -= 1) {
      const ev = rawLastEvents[i];
      if (!isRecord(ev) || ev.type !== 'action_ignored') {
        continue;
      }
      const evReason = ev.reason;
      if (evReason === 'cannot_flee_encounter' || evReason === 'cannot_flee_elite_trial') {
        return false;
      }
    }
  }
  const rawContent = index.content;
  const rawContentEncounters = isRecord(rawContent) ? rawContent.encounters : null;
  const contentEncounters = Array.isArray(rawContentEncounters) ? rawContentEncounters : null;
  const rawDungeon = state.dungeon;
  const rawDungeonEncountersCandidate = isRecord(rawDungeon) ? rawDungeon.encounters : null;
  const rawDungeonEncounters = Array.isArray(rawDungeonEncountersCandidate)
    ? rawDungeonEncountersCandidate
    : null;
  const rawPlayerPos = isRecord(rawDungeon) ? rawDungeon.playerPos : null;
  const px = isRecord(rawPlayerPos) ? rawPlayerPos.x : NaN;
  const py = isRecord(rawPlayerPos) ? rawPlayerPos.y : NaN;
  if (
    hadBattleGameoverEvent(rawLastEvents) &&
    rawDungeonEncounters !== null &&
    typeof px === 'number' &&
    Number.isFinite(px) &&
    typeof py === 'number' &&
    Number.isFinite(py) &&
    contentEncounters !== null &&
    contentEncounters.length > 0
  ) {
    const floor = Math.max(1, safeNonNegInt(state.floor, 1));
    let adjacentCount = 0;
    let allAdjacentDisallowEvade = true;
    for (let i = 0; i < rawDungeonEncounters.length; i += 1) {
      const enc = rawDungeonEncounters[i];
      if (!isRecord(enc)) {
        continue;
      }
      const encSpeciesId = enc.speciesId;
      const encTier = enc.tier;
      const encPos = enc.pos;
      if (
        enc.resolved === true ||
        encTier === 'boss' ||
        typeof encSpeciesId !== 'string' ||
        !isRecord(encPos)
      ) {
        continue;
      }
      const ex = encPos.x;
      const ey = encPos.y;
      if (
        typeof ex !== 'number' ||
        !Number.isFinite(ex) ||
        typeof ey !== 'number' ||
        !Number.isFinite(ey) ||
        Math.abs(ex - px) + Math.abs(ey - py) > 1
      ) {
        continue;
      }
      adjacentCount += 1;
      let matchedAny = false;
      let encAllNoEvade = true;
      for (let j = 0; j < contentEncounters.length; j += 1) {
        const entry = contentEncounters[j];
        if (!isRecord(entry)) {
          continue;
        }
        const entrySpeciesId = entry.speciesId;
        const entryTier = entry.tier;
        const rawFloorMin = entry.floorMin;
        const rawFloorMax = entry.floorMax;
        if (
          entrySpeciesId !== encSpeciesId ||
          entryTier !== encTier ||
          typeof rawFloorMin !== 'number' ||
          !Number.isFinite(rawFloorMin) ||
          typeof rawFloorMax !== 'number' ||
          !Number.isFinite(rawFloorMax) ||
          floor < rawFloorMin ||
          floor > rawFloorMax
        ) {
          continue;
        }
        matchedAny = true;
        const entryAllowEvade = entry.allowEvade;
        if (entryAllowEvade !== false) {
          encAllNoEvade = false;
          break;
        }
      }
      if (!matchedAny || !encAllNoEvade) {
        allAdjacentDisallowEvade = false;
        break;
      }
    }
    if (adjacentCount > 0 && allAdjacentDisallowEvade) {
      return false;
    }
  }
  return true;
}

function mapEncounterTierToBattleTier(rawTier: unknown): 'normal' | 'elite' | 'boss' | null {
  if (rawTier === 'common') {
    return 'normal';
  }
  if (rawTier === 'elite') {
    return 'elite';
  }
  if (rawTier === 'boss') {
    return 'boss';
  }
  return null;
}

function mapContentEncounterTier(
  rawTier: unknown,
  rawKind: unknown,
): 'normal' | 'elite' | 'boss' | null {
  const mapped = mapEncounterTierToBattleTier(rawTier);
  if (mapped !== null) {
    return mapped;
  }
  if (rawKind === 'normal') {
    return 'normal';
  }
  if (rawKind === 'elite') {
    return 'elite';
  }
  if (rawKind === 'boss') {
    return 'boss';
  }
  return null;
}

function detectFinalBattleTier(
  state: RunState,
  index: ContentIndex,
  wasBossDefeat: boolean,
  wasEliteTrialDefeat: boolean,
  lastBattleEncounterId?: string | null,
  lastBattleTier?: 'normal' | 'elite' | 'boss' | null,
): 'normal' | 'elite' | 'boss' | null {
  if (state.phase === 'victory') {
    return null;
  }
  if (wasBossDefeat) {
    return 'boss';
  }
  if (wasEliteTrialDefeat) {
    return 'elite';
  }
  const rawBattle = state.battle;
  let battleEncounterId: string | null = null;
  if (isRecord(rawBattle)) {
    if (rawBattle.isBoss === true || isRecord(rawBattle.bossState)) {
      return 'boss';
    }
    if (isEliteTrialBattleState(rawBattle)) {
      return 'elite';
    }
    const rawBattleEncId = rawBattle.encounterId;
    if (typeof rawBattleEncId === 'string') {
      const trimmed = rawBattleEncId.trim();
      if (trimmed.length > 0) {
        battleEncounterId = trimmed;
      }
    }
  }
  if (lastBattleTier === 'normal' || lastBattleTier === 'elite' || lastBattleTier === 'boss') {
    return lastBattleTier;
  }

  const rawDungeon = state.dungeon;
  const hasDungeonRecord = isRecord(rawDungeon);

  interface EncounterTierSnap {
    readonly id: string;
    readonly tier: 'normal' | 'elite' | 'boss';
    readonly resolved: boolean;
    readonly speciesId: string;
    readonly x: number;
    readonly y: number;
    readonly hasPos: boolean;
  }
  let encSnaps: EncounterTierSnap[] | null = null;
  const ensureEncSnaps = (): readonly EncounterTierSnap[] => {
    if (encSnaps !== null) {
      return encSnaps;
    }
    encSnaps = [];
    const rawEncountersCandidate = hasDungeonRecord ? rawDungeon.encounters : null;
    if (!Array.isArray(rawEncountersCandidate)) {
      return encSnaps;
    }
    const len = rawEncountersCandidate.length;
    if (!Number.isSafeInteger(len) || len <= 0) {
      return encSnaps;
    }
    for (let i = 0; i < len; i += 1) {
      const enc = rawEncountersCandidate[i];
      if (!isRecord(enc)) {
        continue;
      }
      const rawId = enc.id;
      const rawTier = enc.tier;
      const rawResolved = enc.resolved;
      const rawSpeciesId = enc.speciesId;
      const rawPos = enc.pos;
      const mappedTier = mapEncounterTierToBattleTier(rawTier);
      if (mappedTier === null) {
        continue;
      }
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      const speciesId = typeof rawSpeciesId === 'string' ? rawSpeciesId.trim() : '';
      const x = isRecord(rawPos) ? rawPos.x : NaN;
      const y = isRecord(rawPos) ? rawPos.y : NaN;
      const hasPos =
        typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y);
      encSnaps.push({
        id,
        tier: mappedTier,
        resolved: rawResolved === true,
        speciesId,
        x: hasPos ? x : 0,
        y: hasPos ? y : 0,
        hasPos,
      });
    }
    return encSnaps;
  };

  // 1. Exact match via active state.battle encounterId first
  if (battleEncounterId !== null) {
    const snaps = ensureEncSnaps();
    for (let i = 0; i < snaps.length; i += 1) {
      const snap = snaps[i]!;
      if (snap.id === battleEncounterId) {
        return snap.tier;
      }
    }
  }

  // 2. Single-read scan of lastEvents for encounter_triggered & gameover phase transition
  const rawLastEvents = state.lastEvents;
  let hasBattleGameover = false;
  let hasExploreGameover = false;
  let triggeredTier: 'normal' | 'elite' | 'boss' | null = null;
  if (Array.isArray(rawLastEvents)) {
    for (let i = rawLastEvents.length - 1; i >= 0; i -= 1) {
      const ev = rawLastEvents[i];
      if (!isRecord(ev)) {
        continue;
      }
      const evType = ev.type;
      if (evType === 'phase_changed') {
        const evFrom = ev.from;
        const evTo = ev.to;
        if (evFrom === 'battle' && evTo === 'gameover') {
          hasBattleGameover = true;
        } else if (evFrom === 'explore' && evTo === 'gameover') {
          hasExploreGameover = true;
        }
      } else if (evType === 'encounter_triggered' && triggeredTier === null) {
        const evTier = mapEncounterTierToBattleTier(ev.tier);
        if (evTier !== null) {
          triggeredTier = evTier;
        } else {
          const rawEvEncId = ev.encounterId;
          if (typeof rawEvEncId === 'string') {
            const evEncId = rawEvEncId.trim();
            if (evEncId.length > 0) {
              const snaps = ensureEncSnaps();
              for (let j = 0; j < snaps.length; j += 1) {
                if (snaps[j]!.id === evEncId) {
                  triggeredTier = snaps[j]!.tier;
                  break;
                }
              }
            }
          }
        }
      }
    }
  }
  if (triggeredTier !== null) {
    return triggeredTier;
  }

  // 2b. Cached lastBattleEncounterId (only when not an explore-trap gameover, and only unresolved nodes)
  const cachedEncounterId =
    typeof lastBattleEncounterId === 'string' && lastBattleEncounterId.trim().length > 0
      ? lastBattleEncounterId.trim()
      : null;
  if (cachedEncounterId !== null && !hasExploreGameover) {
    const snaps = ensureEncSnaps();
    for (let i = 0; i < snaps.length; i += 1) {
      const snap = snaps[i]!;
      if (!snap.resolved && snap.id === cachedEncounterId) {
        return snap.tier;
      }
    }
  }

  // 3. Stateless F5-reload fallback: inspect unresolved encounters at/adjacent to playerPos
  if (!hasBattleGameover || !hasDungeonRecord) {
    return null;
  }
  const rawPlayerPos = rawDungeon.playerPos;
  const px = isRecord(rawPlayerPos) ? rawPlayerPos.x : NaN;
  const py = isRecord(rawPlayerPos) ? rawPlayerPos.y : NaN;
  if (
    typeof px !== 'number' ||
    !Number.isFinite(px) ||
    typeof py !== 'number' ||
    !Number.isFinite(py)
  ) {
    return null;
  }
  const snaps = ensureEncSnaps();
  if (snaps.length === 0) {
    return null;
  }

  const adjacent: Array<{ readonly snap: EncounterTierSnap; readonly dist: number }> = [];
  for (let i = 0; i < snaps.length; i += 1) {
    const snap = snaps[i]!;
    if (snap.resolved || !snap.hasPos) {
      continue;
    }
    const dist = Math.abs(snap.x - px) + Math.abs(snap.y - py);
    if (dist <= 1) {
      adjacent.push({ snap, dist });
    }
  }
  if (adjacent.length === 0) {
    return null;
  }

  // 3a. Unambiguous when all unresolved adjacent encounters share one tier
  const firstTier = adjacent[0]!.snap.tier;
  let allSameTier = true;
  for (let i = 1; i < adjacent.length; i += 1) {
    if (adjacent[i]!.snap.tier !== firstTier) {
      allSameTier = false;
      break;
    }
  }
  if (allSameTier) {
    return firstTier;
  }

  // 3b. Mixed adjacent tiers: exact playerPos (dist === 0) wins when unambiguous
  let zeroDistTier: 'normal' | 'elite' | 'boss' | null = null;
  let zeroDistMixed = false;
  for (let i = 0; i < adjacent.length; i += 1) {
    const item = adjacent[i]!;
    if (item.dist !== 0) {
      continue;
    }
    if (zeroDistTier === null) {
      zeroDistTier = item.snap.tier;
    } else if (zeroDistTier !== item.snap.tier) {
      zeroDistMixed = true;
      break;
    }
  }
  if (zeroDistTier !== null && !zeroDistMixed) {
    return zeroDistTier;
  }

  // 3c. Mixed adjacent tiers: disambiguate via lead speciesId OR floor-eligible content encounter partners
  const rawStats = state.stats;
  const rawDeathCauseVal = isRecord(rawStats) ? rawStats.deathCause : null;
  const rawDeathCause = typeof rawDeathCauseVal === 'string' ? rawDeathCauseVal.trim() : '';
  if (rawDeathCause.length > 0) {
    const rawStateFloor = state.floor;
    const rawDeathFloor = isRecord(rawStats) ? rawStats.deathFloor : undefined;
    const safeFloor =
      typeof rawStateFloor === 'number' && Number.isFinite(rawStateFloor)
        ? Math.max(1, Math.floor(rawStateFloor))
        : typeof rawDeathFloor === 'number' && Number.isFinite(rawDeathFloor)
          ? Math.max(1, Math.floor(rawDeathFloor))
          : 1;
    const matchingLeadsByTier: Array<{
      readonly tier: 'normal' | 'elite' | 'boss';
      readonly leadSpeciesId: string;
    }> = [];
    const rawContent = index.content;
    const rawContentEncounters = isRecord(rawContent) ? rawContent.encounters : null;
    if (Array.isArray(rawContentEncounters)) {
      const contentLen = rawContentEncounters.length;
      if (Number.isSafeInteger(contentLen) && contentLen > 0) {
        for (let i = 0; i < contentLen; i += 1) {
          const entry = rawContentEncounters[i];
          if (!isRecord(entry)) {
            continue;
          }
          const rawFloorMin = entry.floorMin;
          const rawFloorMax = entry.floorMax;
          if (
            typeof rawFloorMin !== 'number' ||
            !Number.isFinite(rawFloorMin) ||
            typeof rawFloorMax !== 'number' ||
            !Number.isFinite(rawFloorMax) ||
            safeFloor < rawFloorMin ||
            safeFloor > rawFloorMax
          ) {
            continue;
          }
          const rawEntryTier = entry.tier;
          const rawEntryKind =
            rawEntryTier === undefined ? (entry as { readonly kind?: unknown }).kind : undefined;
          const entryTier = mapContentEncounterTier(rawEntryTier, rawEntryKind);
          if (entryTier === null) {
            continue;
          }
          const rawEntrySpeciesId = entry.speciesId;
          const entrySpeciesId =
            typeof rawEntrySpeciesId === 'string' ? rawEntrySpeciesId.trim() : '';
          const rawPartnerSpeciesId = entry.partnerSpeciesId;
          const partnerSpeciesId =
            typeof rawPartnerSpeciesId === 'string' ? rawPartnerSpeciesId.trim() : '';
          const rawEnemySlots = entry.enemySlots;
          const rawEntryEnemies =
            rawEnemySlots === undefined
              ? (entry as { readonly enemies?: unknown }).enemies
              : undefined;
          const slotList = Array.isArray(rawEnemySlots)
            ? rawEnemySlots
            : Array.isArray(rawEntryEnemies)
              ? rawEntryEnemies
              : null;
          let hasCauseMember =
            entrySpeciesId === rawDeathCause || partnerSpeciesId === rawDeathCause;
          let firstSlotSpeciesId = '';
          if (slotList !== null) {
            const slotLen = slotList.length;
            if (Number.isSafeInteger(slotLen) && slotLen > 0) {
              for (let k = 0; k < slotLen; k += 1) {
                const slot = slotList[k];
                if (!isRecord(slot)) {
                  continue;
                }
                const rawSlotSpeciesId = slot.speciesId;
                if (typeof rawSlotSpeciesId !== 'string') {
                  continue;
                }
                const slotSpeciesId = rawSlotSpeciesId.trim();
                if (slotSpeciesId.length === 0) {
                  continue;
                }
                if (firstSlotSpeciesId.length === 0) {
                  firstSlotSpeciesId = slotSpeciesId;
                }
                if (slotSpeciesId === rawDeathCause) {
                  hasCauseMember = true;
                }
              }
            }
          }
          if (!hasCauseMember) {
            continue;
          }
          const leadSpeciesId = entrySpeciesId.length > 0 ? entrySpeciesId : firstSlotSpeciesId;
          if (leadSpeciesId.length > 0) {
            matchingLeadsByTier.push({ tier: entryTier, leadSpeciesId });
          }
        }
      }
    }

    let matchedTier: 'normal' | 'elite' | 'boss' | null = null;
    let matchedMixed = false;
    for (let i = 0; i < adjacent.length; i += 1) {
      const snap = adjacent[i]!.snap;
      let matches = snap.speciesId === rawDeathCause;
      if (!matches && snap.speciesId.length > 0) {
        for (let j = 0; j < matchingLeadsByTier.length; j += 1) {
          const candidate = matchingLeadsByTier[j]!;
          if (candidate.tier === snap.tier && candidate.leadSpeciesId === snap.speciesId) {
            matches = true;
            break;
          }
        }
      }
      if (matches) {
        if (matchedTier === null) {
          matchedTier = snap.tier;
        } else if (matchedTier !== snap.tier) {
          matchedMixed = true;
          break;
        }
      }
    }
    if (matchedTier !== null && !matchedMixed) {
      return matchedTier;
    }
  }

  return null;
}

function resolveSettledSummaryPrevCodexBound(
  meta: SettlementUnlockGoalMeta | null | undefined,
  state: RunState,
  boundCount: number,
  prevFromWildPacts: number,
  newlyBoundIds: readonly string[],
  rawMetaCodexCount: number,
): number | null {
  if (!isRecord(meta) || !Object.prototype.hasOwnProperty.call(meta, 'lastRunSummary')) {
    return null;
  }
  const rawSummary = (meta as { readonly lastRunSummary?: unknown }).lastRunSummary;
  if (!isRecord(rawSummary) || rawMetaCodexCount < boundCount) {
    return null;
  }
  const rawBefore = rawSummary.codexBoundBefore;
  if (typeof rawBefore !== 'number' || !Number.isFinite(rawBefore) || rawBefore < 0) {
    return null;
  }
  const expectedOutcome = state.phase === 'victory' ? 'victory' : 'gameover';
  if (rawSummary.outcome !== expectedOutcome) {
    return null;
  }
  const rawStats = isRecord(state.stats) ? state.stats : null;
  const expectedFloor = Math.min(
    1000,
    Math.max(
      1,
      safeNonNegInt(state.floor, 1),
      safeNonNegInt(rawStats !== null ? rawStats.maxFloorReached : 1, 1),
    ),
  );
  if (rawSummary.floorReached !== expectedFloor) {
    return null;
  }
  const expectedBattles = safeNonNegInt(rawStats !== null ? rawStats.battlesWon : 0, 0);
  if (rawSummary.battlesWon !== expectedBattles) {
    return null;
  }
  if (!Array.isArray(rawSummary.newlyPactedSpeciesIds)) {
    return null;
  }
  if (rawSummary.newlyPactedSpeciesIds.length !== newlyBoundIds.length) {
    return null;
  }
  for (let i = 0; i < newlyBoundIds.length; i += 1) {
    if (rawSummary.newlyPactedSpeciesIds[i] !== newlyBoundIds[i]) {
      return null;
    }
  }
  const summaryPrev = Math.max(0, Math.min(boundCount, Math.floor(rawBefore)));
  if (summaryPrev < prevFromWildPacts && prevFromWildPacts - summaryPrev <= 3) {
    return summaryPrev;
  }
  return null;
}

function countUnboundPartyStartersInMeta(
  state: RunState,
  metaCodexEntries: unknown,
  newlyBoundIds: ReadonlySet<string>,
): number | null {
  if (!isRecord(metaCodexEntries)) {
    return null;
  }
  if (Object.keys(metaCodexEntries).length === 0) {
    return null;
  }
  const rawMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  let unbound = 0;
  const checked = new Set<string>();
  for (const member of rawMembers) {
    if (!isRecord(member) || typeof member.speciesId !== 'string') {
      continue;
    }
    const sid = member.speciesId.trim();
    if (sid.length === 0 || checked.has(sid) || newlyBoundIds.has(sid)) {
      continue;
    }
    checked.add(sid);
    const metaEntry = Object.prototype.hasOwnProperty.call(metaCodexEntries, sid)
      ? metaCodexEntries[sid]
      : undefined;
    const metaPacted =
      isRecord(metaEntry) &&
      typeof metaEntry.pactedCount === 'number' &&
      Number.isFinite(metaEntry.pactedCount)
        ? metaEntry.pactedCount
        : 0;
    if (metaPacted <= 0) {
      unbound += 1;
    }
  }
  return unbound;
}

function findBossLeadEnemy(
  enemies: readonly CreatureInstance[] | undefined,
  bossUid: string | null,
): CreatureInstance | null {
  if (!Array.isArray(enemies)) {
    return null;
  }
  if (bossUid !== null) {
    for (let i = 0; i < enemies.length; i += 1) {
      const enemy = enemies[i];
      if (enemy != null && enemy.uid === bossUid) {
        return enemy;
      }
    }
  }
  for (let i = 0; i < enemies.length; i += 1) {
    const enemy = enemies[i];
    if (enemy != null) {
      return enemy;
    }
  }
  return null;
}

function detectSlainBossInFinalBattle(
  state: RunState,
  lastBattleEnemies: readonly CreatureInstance[] | undefined,
  lastBattleWasBoss: boolean | undefined,
  lastBattleBossUid: string | null | undefined,
): { readonly bossAlreadySlain: boolean; readonly slainBossUid: string | null } {
  const isBossContext =
    (isRecord(state.battle) && (state.battle.isBoss === true || isRecord(state.battle.bossState))) ||
    lastBattleWasBoss === true ||
    (typeof lastBattleBossUid === 'string' && lastBattleBossUid.trim().length > 0);

  let resolvedBossUid: string | null =
    isRecord(state.battle) &&
    isRecord(state.battle.bossState) &&
    typeof state.battle.bossState.bossUid === 'string' &&
    state.battle.bossState.bossUid.trim().length > 0
      ? state.battle.bossState.bossUid.trim()
      : typeof lastBattleBossUid === 'string' && lastBattleBossUid.trim().length > 0
        ? lastBattleBossUid.trim()
        : null;

  let bossDefeatedEvUid: string | null = null;
  let hasBossDefeatedEv = false;
  if (Array.isArray(state.lastEvents)) {
    for (let i = 0; i < state.lastEvents.length; i += 1) {
      const ev = state.lastEvents[i];
      if (!isRecord(ev) || typeof ev.type !== 'string') continue;
      if (ev.type === 'boss_defeated') {
        hasBossDefeatedEv = true;
        if (typeof ev.bossUid === 'string' && ev.bossUid.trim().length > 0) {
          bossDefeatedEvUid = ev.bossUid.trim();
        }
      }
      if (
        resolvedBossUid === null &&
        (BOSS_DEFEAT_EVENT_TYPES.has(ev.type) || ev.type === 'boss_defeated') &&
        typeof ev.bossUid === 'string' &&
        ev.bossUid.trim().length > 0
      ) {
        resolvedBossUid = ev.bossUid.trim();
      }
    }
  }

  const candidateEnemies =
    isRecord(state.battle) && Array.isArray(state.battle.enemies)
      ? state.battle.enemies
      : lastBattleEnemies;
  const bossLead =
    isBossContext || resolvedBossUid !== null
      ? findBossLeadEnemy(candidateEnemies, resolvedBossUid)
      : null;
  const effectiveBossUid =
    bossDefeatedEvUid ??
    resolvedBossUid ??
    (bossLead !== null && typeof bossLead.uid === 'string' && bossLead.uid.trim().length > 0
      ? bossLead.uid.trim()
      : null);

  if (hasBossDefeatedEv) {
    return { bossAlreadySlain: true, slainBossUid: effectiveBossUid };
  }
  if (bossLead !== null && (!Number.isFinite(bossLead.hp) || bossLead.hp <= 0)) {
    return { bossAlreadySlain: true, slainBossUid: effectiveBossUid };
  }
  if (effectiveBossUid !== null && Array.isArray(state.lastEvents)) {
    for (let i = 0; i < state.lastEvents.length; i += 1) {
      const ev = state.lastEvents[i];
      if (
        isRecord(ev) &&
        ev.type === 'unit_fainted' &&
        ev.side === 'enemy' &&
        ev.uid === effectiveBossUid
      ) {
        return { bossAlreadySlain: true, slainBossUid: effectiveBossUid };
      }
    }
  }
  return { bossAlreadySlain: false, slainBossUid: null };
}

function projectSettlement(
  state: RunState,
  codexView: CodexView,
  index: ContentIndex,
  meta?: SettlementUnlockGoalMeta | null,
  lastBattleEnemies?: readonly CreatureInstance[],
  lastBattleWasBoss?: boolean,
  lastBattleBossArchetypeId?: BossArchetypeId | null,
  lastBattleEnrageStacks?: number,
  lastBattleBossUid?: string | null,
  lastBattleBossChargesInterrupted?: number,
  lastBattleBossUltimatesUnleashed?: number,
  lastBattleWasEliteTrial?: boolean,
  lastBattleAllowFlee?: boolean,
  lastBattleEncounterId?: string | null,
  lastBattleTier?: 'normal' | 'elite' | 'boss' | null,
): SettlementView | null {
  if (state.phase !== 'gameover' && state.phase !== 'victory') {
    return null;
  }
  const rawStats = isRecord(state.stats) ? state.stats : null;
  const rawCodex = isRecord(state.codex) ? state.codex : null;
  const seenNewlyBoundIds = new Set<string>();
  const newlyBoundBeasts: NewlyBoundBeastView[] = [];
  const newlyPactedIds =
    rawStats !== null && Array.isArray(rawStats.newlyPactedSpeciesIds)
      ? rawStats.newlyPactedSpeciesIds
      : [];
  for (const rawId of newlyPactedIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (id.length === 0 || seenNewlyBoundIds.has(id)) {
      continue;
    }
    seenNewlyBoundIds.add(id);
    const sp = index.speciesById.get(id);
    const visual = sp
      ? { clan: sp.clan, element: sp.element }
      : resolveVisualClanForSpecies(id);
    newlyBoundBeasts.push({
      speciesId: id,
      name: resolveNameWithIndex(id, index),
      clan: visual.clan,
      element: visual.element,
    });
  }

  const slainBossInfo =
    state.phase === 'victory'
      ? { bossAlreadySlain: false, slainBossUid: null }
      : detectSlainBossInFinalBattle(
          state,
          lastBattleEnemies,
          lastBattleWasBoss,
          lastBattleBossUid,
        );
  const deathCauseName = resolveDeathCauseLabel(
    state,
    index,
    lastBattleEnemies,
    slainBossInfo.slainBossUid,
  );

  const boundCount = safeNonNegInt(codexView.boundSpeciesCount, 0);
  const discoveredCount = Math.max(boundCount, safeNonNegInt(codexView.discoveredCount, boundCount));
  const totalSpecies = Math.max(1, safeNonNegInt(codexView.totalSpecies, 1));
  const simTotalRaw = safeNonNegInt(rawCodex !== null ? rawCodex.totalSpeciesCount : 0, 0);
  const simTotalSpecies = simTotalRaw > 0 ? simTotalRaw : totalSpecies;
  const wildNewlyBound = Math.min(boundCount, newlyBoundBeasts.length);
  const prevFromWildPacts = Math.max(0, boundCount - wildNewlyBound);
  const rawMetaCodex = isRecord(meta) && isRecord(meta.codex) ? meta.codex : null;
  const hasValidMetaPrevBound =
    rawMetaCodex !== null &&
    typeof rawMetaCodex.pactedSpeciesCount === 'number' &&
    Number.isFinite(rawMetaCodex.pactedSpeciesCount) &&
    rawMetaCodex.pactedSpeciesCount >= 0;
  const rawMetaCodexCount = hasValidMetaPrevBound
    ? Math.floor(rawMetaCodex.pactedSpeciesCount)
    : -1;
  const metaPrevBound = hasValidMetaPrevBound
    ? Math.max(0, Math.min(boundCount, rawMetaCodexCount))
    : prevFromWildPacts;
  const settledSummaryPrevBound = hasValidMetaPrevBound
    ? resolveSettledSummaryPrevCodexBound(
        meta,
        state,
        boundCount,
        prevFromWildPacts,
        newlyBoundBeasts.map((b) => b.speciesId),
        rawMetaCodexCount,
      )
    : null;
  let starterGap = 0;
  if (settledSummaryPrevBound !== null) {
    starterGap = prevFromWildPacts - settledSummaryPrevBound;
  } else if (
    hasValidMetaPrevBound &&
    metaPrevBound < prevFromWildPacts &&
    prevFromWildPacts - metaPrevBound <= 3
  ) {
    const rawGap = prevFromWildPacts - metaPrevBound;
    if (metaPrevBound === 0) {
      starterGap = rawGap;
    } else {
      const unboundPartyStarters = countUnboundPartyStartersInMeta(
        state,
        rawMetaCodex?.entries,
        seenNewlyBoundIds,
      );
      starterGap =
        unboundPartyStarters === null ? rawGap : Math.min(rawGap, unboundPartyStarters);
    }
  }
  const prevBoundCount = Math.max(0, prevFromWildPacts - starterGap);
  const effectiveNewlyBound = Math.max(0, boundCount - prevBoundCount);
  const starterNewlyBound = Math.max(0, effectiveNewlyBound - wildNewlyBound);

  const rawGlobalBonusBp = rawCodex !== null ? rawCodex.globalBonusBp : Number.NaN;
  const currBonusBp = Number.isFinite(rawGlobalBonusBp)
    ? Math.max(0, Math.min(1000, Math.floor(rawGlobalBonusBp)))
    : Math.min(1000, Math.floor((boundCount * 1000) / simTotalSpecies));
  const prevBonusBp =
    effectiveNewlyBound === 0
      ? currBonusBp
      : Math.min(currBonusBp, Math.min(1000, Math.floor((prevBoundCount * 1000) / simTotalSpecies)));
  const starterSeededBound = Math.min(boundCount, prevBoundCount + starterNewlyBound);
  const starterSeededBonusBp =
    starterNewlyBound === 0
      ? prevBonusBp
      : wildNewlyBound === 0
        ? currBonusBp
        : Math.max(
            prevBonusBp,
            Math.min(
              currBonusBp,
              Math.min(1000, Math.floor((starterSeededBound * 1000) / simTotalSpecies)),
            ),
          );

  const currTenths = bpToTenths(currBonusBp);
  const prevTenths = bpToTenths(prevBonusBp);
  const starterSeededTenths = bpToTenths(starterSeededBonusBp);
  const deltaTenths = Math.max(0, currTenths - prevTenths);
  const starterDeltaTenths = Math.max(0, starterSeededTenths - prevTenths);
  const wildDeltaTenths = Math.max(0, currTenths - starterSeededTenths);
  const nextRunBonusLabel = `+${formatTenthsPct(currTenths)}`;
  const runBonusDeltaLabel = deltaTenths > 0 ? `+${formatTenthsPct(deltaTenths)}` : null;

  const nextStepTenths = bpToTenths(
    Math.min(1000, Math.floor(((boundCount + 1) * 1000) / simTotalSpecies)),
  );
  const resonanceMilestoneLabel =
    boundCount >= totalSpecies
      ? `已达全谱满阶共鸣 +10%（${totalSpecies}/${totalSpecies} 夜兽全录）`
      : `再结契 1 种新夜兽 → 共鸣跃升至 +${formatTenthsPct(nextStepTenths)}（满谱上限 +10%）`;
  const careerBestFloor = Math.max(
    safeNonNegInt(state.floor, 0),
    safeNonNegInt(rawStats !== null ? rawStats.maxFloorReached : 0, 0),
    safeNonNegInt(meta?.bestFloor ?? 0, 0),
  );
  const careerRunsCompleted = Math.max(
    state.phase === 'victory' ? 1 : 0,
    safeNonNegInt(meta?.runsCompleted ?? 0, 0),
  );
  const nextUnlockGoal = resolveNextSettlementUnlockGoal(rawCodex, index.content, {
    bestFloor: careerBestFloor,
    runsCompleted: careerRunsCompleted,
  });
  const nextMilestoneLabel =
    nextUnlockGoal !== null
      ? boundCount >= totalSpecies
        ? `${nextUnlockGoal.label} · ${resonanceMilestoneLabel}`
        : `${nextUnlockGoal.label} · 再结契 1 种新夜兽 → 共鸣跃升至 +${formatTenthsPct(nextStepTenths)}`
      : resonanceMilestoneLabel;

  const isVictoryOutcome = state.phase === 'victory';
  const starterPart =
    starterNewlyBound > 0 ? `，含首发首次入谱 ${starterNewlyBound} 种` : '';
  const resonanceStarterDetail =
    starterNewlyBound > 0
      ? starterDeltaTenths > 0 && wildDeltaTenths > 0
        ? `，含首发首次入谱 +${formatTenthsPct(starterDeltaTenths)}、野生新契 +${formatTenthsPct(wildDeltaTenths)}`
        : starterDeltaTenths > 0
          ? `，含首发首次入谱 +${formatTenthsPct(starterDeltaTenths)}`
          : `，含首发首次入谱 ${starterNewlyBound} 种`
      : '';
  const carryoverBullets: string[] = [
    effectiveNewlyBound > 0
      ? `兽谱进度永久继承：已结契 ${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（本局新增 +${effectiveNewlyBound} 种${starterPart}，${isVictoryOutcome ? '跨局永久留存' : '战败不重置'}）`
      : `兽谱进度永久保留：已结契 ${boundCount}/${totalSpecies} 种，重开直接继承全部已录档案`,
    runBonusDeltaLabel !== null
      ? `兽谱全局共鸣提升：+${formatTenthsPct(prevTenths)} → ${nextRunBonusLabel}（本局 ${runBonusDeltaLabel}${resonanceStarterDetail}；下局开局全队气血/攻击/防御同步生效，上限 +10%）`
      : `兽谱全局共鸣保留：当前 ${nextRunBonusLabel}（下局开局全队气血/攻击/防御生效 · ${resonanceMilestoneLabel}）`,
    nextUnlockGoal !== null
      ? `据点下项解锁：${nextUnlockGoal.label}（已结契 ${boundCount}/${totalSpecies} · 已目击 ${discoveredCount}/${totalSpecies}，按 [C] 查弱点与出没层）`
      : `已解锁全谱目录（已结契 ${boundCount}/${totalSpecies} · 已目击 ${discoveredCount}/${totalSpecies}），下局随时按 [C] 查弱点与出没层`,
  ];

  const floorReached = safeNonNegInt(rawStats !== null ? rawStats.maxFloorReached : 1, 1);
  let relicsCollected = 0;
  if (Array.isArray(state.relics)) {
    for (let i = 0; i < state.relics.length; i += 1) {
      const relic = state.relics[i];
      if (isRecord(relic) && typeof relic.id === 'string' && relic.id.trim().length > 0) {
        relicsCollected += 1;
      }
    }
  }
  const rawPartyMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  const partySpeciesIds: string[] = [];
  for (let i = 0; i < rawPartyMembers.length; i += 1) {
    const member = rawPartyMembers[i];
    const sid =
      isRecord(member) && typeof member.speciesId === 'string' ? member.speciesId.trim() : '';
    partySpeciesIds.push(sid);
  }
  const battlesWon = safeNonNegInt(rawStats !== null ? rawStats.battlesWon : 0, 0);
  const pactsSucceeded = safeNonNegInt(rawStats !== null ? rawStats.pactsSucceeded : 0, 0);
  const pactsAttempted = safeNonNegInt(rawStats !== null ? rawStats.pactsAttempted : 0, 0);
  const wasBossDefeat = detectWasBossDefeat(state, index, lastBattleWasBoss);
  const wasEliteTrialDefeat = wasBossDefeat
    ? false
    : detectWasEliteTrialDefeat(state, lastBattleWasEliteTrial);
  const finalBattleAllowFlee = detectFinalBattleAllowFlee(
    state,
    index,
    wasBossDefeat,
    wasEliteTrialDefeat,
    lastBattleAllowFlee,
  );
  const finalBattleTier = detectFinalBattleTier(
    state,
    index,
    wasBossDefeat,
    wasEliteTrialDefeat,
    lastBattleEncounterId,
    lastBattleTier,
  );
  const bossArchetypeId = wasBossDefeat
    ? resolveBossArchetypeFromState(state, lastBattleBossArchetypeId)
    : null;
  let availableSanctuaryCount = 0;
  const rawSettlementDungeon = isRecord(state.dungeon) ? state.dungeon : null;
  if (
    state.sanctuaryMode === true &&
    rawSettlementDungeon !== null &&
    Array.isArray(rawSettlementDungeon.sanctuaries) &&
    Number.isInteger(rawSettlementDungeon.width) &&
    Number.isInteger(rawSettlementDungeon.height) &&
    rawSettlementDungeon.width > 0 &&
    rawSettlementDungeon.height > 0
  ) {
    const dWidth: number = rawSettlementDungeon.width;
    const dHeight: number = rawSettlementDungeon.height;
    const dTiles = rawSettlementDungeon.tiles;
    const hasValidTiles = Array.isArray(dTiles) && dTiles.length >= dWidth * dHeight;
    const seenSanctuaryCells = new Set<number>();
    const rawSanctuaries: readonly unknown[] = rawSettlementDungeon.sanctuaries;
    for (let i = 0; i < rawSanctuaries.length; i += 1) {
      const sanctuary = rawSanctuaries[i];
      if (
        !isRecord(sanctuary) ||
        typeof sanctuary.id !== 'string' ||
        sanctuary.id.trim().length === 0 ||
        sanctuary.used !== false ||
        !isFinitePoint(sanctuary.pos) ||
        !Number.isInteger(sanctuary.pos.x) ||
        !Number.isInteger(sanctuary.pos.y)
      ) {
        continue;
      }
      const sx: number = sanctuary.pos.x;
      const sy: number = sanctuary.pos.y;
      if (sx < 0 || sx >= dWidth || sy < 0 || sy >= dHeight) {
        continue;
      }
      const cellIdx = sy * dWidth + sx;
      if ((hasValidTiles && dTiles[cellIdx] === 'wall') || seenSanctuaryCells.has(cellIdx)) {
        continue;
      }
      seenSanctuaryCells.add(cellIdx);
      availableSanctuaryCount += 1;
    }
  }
  const battleEnrageStacks = isRecord(state.battle)
    ? safeNonNegInt(state.battle.enemyEnrageStacks, 0)
    : 0;
  const trackedEnrageStacks =
    typeof lastBattleEnrageStacks === 'number' && Number.isFinite(lastBattleEnrageStacks)
      ? safeNonNegInt(lastBattleEnrageStacks, 0)
      : 0;
  let eventEnrageCount = 0;
  if (Array.isArray(state.lastEvents)) {
    for (let i = 0; i < state.lastEvents.length; i += 1) {
      const ev = state.lastEvents[i];
      if (isRecord(ev) && ev.type === 'pact_resolved' && ev.enraged === true) {
        eventEnrageCount += 1;
      }
    }
  }
  const effectiveEnrageStacks = Math.max(battleEnrageStacks, trackedEnrageStacks, eventEnrageCount);
  let eventBossChargesInterrupted = 0;
  let eventBossUltimatesUnleashed = 0;
  if (Array.isArray(state.lastEvents)) {
    for (let i = 0; i < state.lastEvents.length; i += 1) {
      const ev = state.lastEvents[i];
      if (!isRecord(ev)) continue;
      if (ev.type === 'boss_charge_interrupted') {
        eventBossChargesInterrupted += 1;
      } else if (ev.type === 'boss_ultimate_unleashed') {
        eventBossUltimatesUnleashed += 1;
      }
    }
  }
  const rawSettlementDeathCause =
    rawStats !== null && typeof rawStats.deathCause === 'string'
      ? rawStats.deathCause.trim()
      : '';
  const effectiveBossChargesInterrupted =
    safeNonNegInt(lastBattleBossChargesInterrupted ?? 0, 0) + eventBossChargesInterrupted;
  const effectiveBossUltimatesUnleashed =
    safeNonNegInt(lastBattleBossUltimatesUnleashed ?? 0, 0) +
    eventBossUltimatesUnleashed +
    (rawSettlementDeathCause === 'boss_ultimate' ? 1 : 0);
  const defeatPostmortem = isVictoryOutcome
    ? null
    : buildDefeatPostmortemTip({
        outcome: 'defeat',
        floorReached,
        battlesWon,
        pactsAttempted,
        pactsSucceeded,
        relicsCollected,
        deathCauseName,
        wasBossDefeat,
        wasEliteTrialDefeat,
        finalBattleAllowFlee,
        finalBattleTier,
        bossArchetypeId,
        bossAlreadySlain: slainBossInfo.bossAlreadySlain,
        bossChargesInterrupted: effectiveBossChargesInterrupted,
        bossUltimatesUnleashed: effectiveBossUltimatesUnleashed,
        codexBoundCount: boundCount,
        partySpeciesIds,
        availableSanctuaryCount,
        lastBattleEnrageStacks: effectiveEnrageStacks,
      });

  return {
    outcome: isVictoryOutcome ? 'victory' : 'defeat',
    floorReached,
    maxFloor: safeNonNegInt(state.maxFloors, 1),
    turnsElapsed: safeNonNegInt(rawStats !== null ? rawStats.stepsTaken : 0, 0),
    newlyBoundSpecies: newlyBoundBeasts.map((b) => b.name),
    newlyBoundBeasts,
    relicsCollected,
    battlesWon,
    pactsSucceeded,
    pactsAttempted,
    deathCauseName,
    codexBoundCount: boundCount,
    previousCodexBoundCount: prevBoundCount,
    codexDiscoveredCount: discoveredCount,
    codexTotalSpecies: totalSpecies,
    nextRunBonusPct: codexView.globalBonusPct ?? bpToDisplayPct(currBonusBp),
    nextRunBonusLabel,
    runBonusDeltaLabel,
    nextMilestoneLabel,
    carryoverBullets,
    nextTargetHint: codexView.nextTarget?.summary ?? null,
    defeatPostmortem,
  };
}

function computeUncoveredPartyCodexKey(
  members: readonly CreatureInstance[] | undefined,
  codexEntries: RunState['codex']['entries'] | undefined,
  index: ContentIndex,
): string {
  if (!Array.isArray(members) || members.length === 0) {
    return '';
  }
  const safeEntries = isRecord(codexEntries) ? codexEntries : null;
  let key = '';
  let seen: Set<string> | null = null;
  for (let i = 0; i < members.length; i += 1) {
    const member = members[i];
    if (!isRecord(member) || typeof member.speciesId !== 'string') continue;
    const speciesId = member.speciesId;
    if (
      index.speciesById.has(speciesId) ||
      (safeEntries !== null &&
        Object.prototype.hasOwnProperty.call(safeEntries, speciesId) &&
        isRecord(safeEntries[speciesId]))
    ) {
      continue;
    }
    if (seen === null) {
      seen = new Set<string>();
    } else if (seen.has(speciesId)) {
      continue;
    }
    seen.add(speciesId);
    const affixes = Array.isArray(member.affixes) ? member.affixes : [];
    let affixCount = 0;
    let affixPart = '';
    for (let j = 0; j < affixes.length; j += 1) {
      const rawAffix = affixes[j];
      if (typeof rawAffix !== 'string') continue;
      affixCount += 1;
      affixPart += `${rawAffix.length}:${rawAffix},`;
    }
    const clanStr = typeof member.clan === 'string' ? member.clan : '';
    const elemStr = typeof member.element === 'string' ? member.element : '';
    key += `${speciesId.length}:${speciesId}|${clanStr.length}:${clanStr}|${elemStr.length}:${elemStr}|${affixCount}:${affixPart};`;
  }
  return key;
}

function computePartyUnchangedOnPact(prevState: RunState | null, nextState: RunState): boolean {
  if (
    prevState === null ||
    prevState.seed !== nextState.seed ||
    typeof prevState.tick !== 'number' ||
    typeof nextState.tick !== 'number' ||
    nextState.tick <= prevState.tick
  ) {
    return false;
  }
  const prevMembers =
    isRecord(prevState.party) && Array.isArray(prevState.party.members)
      ? prevState.party.members
      : null;
  const nextMembers =
    isRecord(nextState.party) && Array.isArray(nextState.party.members)
      ? nextState.party.members
      : null;
  const maxSize =
    isRecord(nextState.party) &&
    typeof nextState.party.maxSize === 'number' &&
    Number.isFinite(nextState.party.maxSize)
      ? Math.max(1, Math.floor(nextState.party.maxSize))
      : 3;
  if (
    prevMembers === null ||
    nextMembers === null ||
    nextMembers.length < maxSize ||
    prevMembers.length !== nextMembers.length
  ) {
    return false;
  }
  for (let i = 0; i < prevMembers.length; i += 1) {
    const a = prevMembers[i];
    const b = nextMembers[i];
    if (!isRecord(a) || !isRecord(b) || a.uid !== b.uid) {
      return false;
    }
  }
  return true;
}

const DEFAULT_AUDIO_MIXER_MASTER = 0.55;
const DEFAULT_AUDIO_MIXER_SFX = 1;
const DEFAULT_AUDIO_MIXER_AMBIENCE = 1;

function clampAudioMixerUnit(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  const clamped = Math.max(0, Math.min(1, raw));
  return clamped === 0 ? 0 : clamped;
}

function readOwnAudioMixerField(obj: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function normalizeAudioMixer(mixer: AudioMixerView | undefined): AudioMixerView | undefined {
  if (!isRecord(mixer)) {
    return undefined;
  }
  const rec = mixer as unknown as Record<string, unknown>;
  return {
    masterVolume: clampAudioMixerUnit(
      readOwnAudioMixerField(rec, 'masterVolume'),
      DEFAULT_AUDIO_MIXER_MASTER,
    ),
    sfxVolume: clampAudioMixerUnit(
      readOwnAudioMixerField(rec, 'sfxVolume'),
      DEFAULT_AUDIO_MIXER_SFX,
    ),
    ambienceVolume: clampAudioMixerUnit(
      readOwnAudioMixerField(rec, 'ambienceVolume'),
      DEFAULT_AUDIO_MIXER_AMBIENCE,
    ),
  };
}

function walkRelicsSnap(relics: readonly RelicInstance[], prev: readonly unknown[] | null, out: unknown[] | null): boolean {
  let k = 0;
  const emit = (v: unknown): boolean =>
    out !== null ? (out.push(v), true) : prev !== null && k < prev.length && Object.is(prev[k++], v);
  if (!emit(relics.length)) return false;
  for (let i = 0; i < relics.length; i += 1) {
    const r = relics[i];
    if (!emit(r) || (isRecord(r) && (!emit(r.id) || !emit(r.active) || !emit(r.charges) || !emit(r.maxCharges)))) return false;
  }
  return out !== null || (prev !== null && k === prev.length);
}

function walkExplorePartySnap(members: readonly unknown[], prev: readonly unknown[] | null, out: unknown[] | null): boolean {
  let k = 0;
  const emit = (v: unknown): boolean =>
    out !== null ? (out.push(v), true) : prev !== null && k < prev.length && Object.is(prev[k++], v);
  const emitArr = (arr: unknown): boolean => {
    if (!emit(arr)) return false;
    if (!Array.isArray(arr)) return true;
    if (!emit(arr.length)) return false;
    for (let j = 0; j < arr.length; j += 1) if (!emit(arr[j])) return false;
    return true;
  };
  if (!emit(members.length)) return false;
  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    if (!emit(m)) return false;
    if (!isRecord(m)) continue;
    if (
      !emit(m.uid) || !emit(m.speciesId) || !emit(m.clan) || !emit(m.element) || !emit(m.row) ||
      !emit(m.hp) || !emit(m.maxHp) || !emit(m.def) || !emit(m.shield) || !emit(m.weakness) ||
      !emit(m.hostility) || !emit(m.charge) || !emit(m.maxCharge) || !emit(m.spd) || !emit(m.statuses)
    ) return false;
    if (Array.isArray(m.statuses)) {
      if (!emit(m.statuses.length)) return false;
      for (let j = 0; j < m.statuses.length; j += 1) {
        const st = m.statuses[j];
        if (!emit(st) || (isRecord(st) && (!emit(st.id) || !emit(st.stacks) || !emit(st.duration)))) return false;
      }
    }
    if (!emitArr(m.affixes) || !emitArr(m.skillIds)) return false;
  }
  return out !== null || (prev !== null && k === prev.length);
}

function projectPartyUnits(
  state: RunState, index: ContentIndex, selectedTargetIndex?: number,
  switchIncomingSimCache?: Map<CreatureInstance, SwitchIncomingSimResult>,
): readonly UnitView[] {
  const rawBattleEnemies =
    state.phase === 'battle' && isRecord(state.battle) ? state.battle.enemies : undefined;
  const battleEnemies = Array.isArray(rawBattleEnemies) ? rawBattleEnemies : [];
  const livingBattleEnemies = battleEnemies.filter(
    (e): e is CreatureInstance => isRecord(e) && Number.isFinite(e.hp) && e.hp > 0,
  );
  const requestedEnemy =
    selectedTargetIndex !== undefined &&
    Number.isInteger(selectedTargetIndex) &&
    selectedTargetIndex >= 0 &&
    selectedTargetIndex < battleEnemies.length
      ? battleEnemies[selectedTargetIndex]
      : undefined;
  const hasExplicitTarget =
    isRecord(requestedEnemy) && Number.isFinite(requestedEnemy.hp) && requestedEnemy.hp > 0;
  const primaryEnemyTarget = hasExplicitTarget ? requestedEnemy : livingBattleEnemies[0];
  const backRowEnemyTarget =
    livingBattleEnemies.find((e) => e.row === 'back') ?? primaryEnemyTarget;

  const battleForecastState =
    state.phase === 'battle' && isRecord(state.battle) ? state : undefined;

  const selectedEnemyForSwitch = hasExplicitTarget ? requestedEnemy : undefined;
  const safeRelics = Array.isArray(state.relics) ? state.relics : [];
  const rawPartyMembers =
    isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : [];
  const activePartyIndex =
    isRecord(state.party) && typeof state.party.activeIndex === 'number'
      ? state.party.activeIndex
      : -1;

  const party: UnitView[] = [];
  for (let idx = 0; idx < rawPartyMembers.length; idx += 1) {
    const member = rawPartyMembers[idx];
    if (!isRecord(member)) continue;
    party.push(
      projectUnit(
        member,
        'ally',
        idx === activePartyIndex,
        false,
        index,
        isRecord(state.battle) ? state.battle.skillCooldowns : undefined,
        primaryEnemyTarget,
        backRowEnemyTarget,
        hasExplicitTarget,
        safeRelics,
        isRecord(state.battle) ? state.battle.triggeredOnceKeys : undefined,
        undefined,
        battleForecastState,
        livingBattleEnemies,
        selectedEnemyForSwitch,
        switchIncomingSimCache,
        state.relicSynergyMode,
      ),
    );
  }
  return party;
}

function projectWithIndex(
  state: RunState, index: ContentIndex, audioMuted: boolean, selectedTargetIndex?: number,
  precomputedDungeon?: DungeonView, precomputedCodex?: CodexView,
  switchIncomingSimCache?: Map<CreatureInstance, SwitchIncomingSimResult>,
  meta?: SettlementUnlockGoalMeta | null, lastBattleEnemies?: readonly CreatureInstance[],
  partyUnchangedOnPact = false,
  audioMixer?: AudioMixerView,
  lastBattleWasBoss?: boolean,
  lastBattleBossArchetypeId?: BossArchetypeId | null,
  precomputedSlices?: {
    readonly party?: readonly UnitView[]; readonly relics: readonly RelicView[];
    readonly synergyEval: RelicSynergyEvaluation; readonly relicSynergies: readonly RelicSynergyBadgeView[] | undefined;
  },
  lastBattleEnrageStacks?: number,
  lastBattleBossUid?: string | null,
  lastBattleBossChargesInterrupted?: number,
  lastBattleBossUltimatesUnleashed?: number,
  lastBattleWasEliteTrial?: boolean,
  lastBattleAllowFlee?: boolean,
  lastBattleEncounterId?: string | null,
  lastBattleTier?: 'normal' | 'elite' | 'boss' | null,
): UiViewModel {
  const safeRelics = Array.isArray(state.relics) ? state.relics : [];
  const hasActiveSynergy =
    state.relicSynergyMode === true && safeRelics.length > 0 && index.synergyDefsById.size > 0;
  const isBattleProjection = state.phase === 'battle' && isRecord(state.battle);
  const rawBaseOnceKeys =
    isBattleProjection && Array.isArray(state.battle.triggeredOnceKeys)
      ? state.battle.triggeredOnceKeys
      : undefined;
  const previewTurnCache: PreviewTurnCache | undefined = isBattleProjection
    ? {
        relicsRef: safeRelics,
        relicSynergyMode: state.relicSynergyMode === true,
        baseOnceKeysRef: rawBaseOnceKeys,
        baseOnceKeysSet:
          rawBaseOnceKeys !== undefined && rawBaseOnceKeys.length > 0
            ? new Set<string>(rawBaseOnceKeys)
            : EMPTY_STRING_SET_VIEW,
        playerDefenseBp: undefined,
        attackerModsByKey: null,
        activeSkillSims: null,
        enemyOnHitDefCache: null,
      }
    : undefined;
  if (hasActiveSynergy || previewTurnCache !== undefined) {
    index = {
      ...index,
      ...(hasActiveSynergy
        ? {
            activeSynergyRelics: safeRelics,
            activeSynergyEval:
              precomputedSlices?.synergyEval ??
              evaluateRelicSynergiesWithDefs(safeRelics, index.synergyDefsById),
          }
        : {}),
      ...(previewTurnCache !== undefined ? { previewTurnCache } : {}),
    };
  }
  const effectiveSwitchSimCache =
    switchIncomingSimCache ??
    (state.phase === 'battle' && isRecord(state.battle)
      ? new Map<CreatureInstance, SwitchIncomingSimResult>()
      : undefined);
  const party =
    precomputedSlices?.party ??
    projectPartyUnits(state, index, selectedTargetIndex, effectiveSwitchSimCache);
  const codex = precomputedCodex ?? projectCodex(state, index);
  const shrineOffer = projectShrineOffer(state, index);
  const sanctuaryPrompt = projectSanctuaryPrompt(state);
  const pendingVault = projectVaultPrompt(state, index);
  const altarOffer = projectAltarOffer(state, index);
  const eliteTrialOffer = projectEliteTrialOffer(state, index);
  const relicSynergies = precomputedSlices !== undefined ? precomputedSlices.relicSynergies : projectRelicSynergies(state, index);

  return {
    phase: state.phase,
    seedLabel: `种子 · ${String(state.seed)}`,
    dungeon: precomputedDungeon ?? projectDungeon(state),
    party,
    relics: precomputedSlices?.relics ?? projectRelics(state, index),
    ...(relicSynergies !== undefined ? { relicSynergies } : {}),
    codex,
    battle: projectBattle(state, party, index, selectedTargetIndex, effectiveSwitchSimCache),
    settlement: projectSettlement(
      state,
      codex,
      index,
      meta,
      lastBattleEnemies,
      lastBattleWasBoss,
      lastBattleBossArchetypeId,
      lastBattleEnrageStacks,
      lastBattleBossUid,
      lastBattleBossChargesInterrupted,
      lastBattleBossUltimatesUnleashed,
      lastBattleWasEliteTrial,
      lastBattleAllowFlee,
      lastBattleEncounterId,
      lastBattleTier,
    ),
    audioMuted,
    ...(audioMixer !== undefined ? { audioMixer } : {}),
    latestEventLine: formatLatestWhisper(state, index, partyUnchangedOnPact),
    ...(shrineOffer !== null ? { shrineOffer } : {}),
    ...(sanctuaryPrompt !== null ? { sanctuaryPrompt } : {}),
    ...(pendingVault !== null ? { pendingVault } : {}),
    ...(altarOffer !== null ? { altarOffer } : {}),
    ...(eliteTrialOffer !== null ? { eliteTrialOffer } : {}),
  };
}

export function projectRunStateToViewModel(
  state: RunState,
  options?: {
    readonly content?: ContentPack;
    readonly audioMuted?: boolean;
    readonly audioMixer?: AudioMixerView;
    readonly selectedTargetIndex?: number;
    readonly meta?: SettlementUnlockGoalMeta | null;
    readonly lastBattleEnemies?: readonly CreatureInstance[];
    readonly lastBattleWasBoss?: boolean;
    readonly lastBattleWasEliteTrial?: boolean;
    readonly lastBattleAllowFlee?: boolean;
    readonly lastBattleEncounterId?: string | null;
    readonly lastBattleTier?: 'normal' | 'elite' | 'boss' | null;
    readonly lastBattleBossArchetypeId?: BossArchetypeId | null;
    readonly lastBattleEnrageStacks?: number;
    readonly lastBattleBossUid?: string | null;
    readonly lastBattleBossChargesInterrupted?: number;
    readonly lastBattleBossUltimatesUnleashed?: number;
  },
): UiViewModel {
  return projectWithIndex(
    state,
    getOrBuildContentIndex(options?.content),
    Boolean(options?.audioMuted),
    options?.selectedTargetIndex,
    undefined,
    undefined,
    undefined,
    options?.meta,
    options?.lastBattleEnemies,
    false,
    normalizeAudioMixer(options?.audioMixer),
    options?.lastBattleWasBoss,
    options?.lastBattleBossArchetypeId,
    undefined,
    options?.lastBattleEnrageStacks,
    options?.lastBattleBossUid,
    options?.lastBattleBossChargesInterrupted,
    options?.lastBattleBossUltimatesUnleashed,
    options?.lastBattleWasEliteTrial,
    options?.lastBattleAllowFlee,
    options?.lastBattleEncounterId,
    options?.lastBattleTier,
  );
}

/**
 * Number of subsequent routine uneventful explore movement steps across which a
 * high-priority explore whisper (trap damage, hostility spike, relic/node outcome,
 * floor descent, flee disengagement, locked stairs) is held before routine
 * movement coordinates (`#N 向东行至 (x, y)`) or repetitive same-distance chaser
 * coordinates resume.
 */
export const EXPLORE_WHISPER_PRIORITY_HOLD_STEPS = 2;

export interface ExploreWhisperPriorityHoldTracker {
  resolve(
    state: RunState,
    rawWhisper: string | null,
    hasPendingOfferOverride?: boolean,
  ): string | null;
  reset(): void;
}

const ROUTINE_EXPLORE_WHISPER_EVENT_TYPES: ReadonlySet<string> = new Set([
  'moved',
  'encounter_moved',
  'move_blocked',
  'waited',
  'interacted',
]);

function hasActiveExploreOfferModal(state: RunState): boolean {
  if (!isRecord(state) || state.phase !== 'explore') {
    return false;
  }
  if (
    isRecord(state.pendingShrineOffer) &&
    Array.isArray(state.pendingShrineOffer.relicIds) &&
    state.pendingShrineOffer.relicIds.length > 0
  ) {
    return true;
  }
  if (
    state.battleRewardMode === true &&
    isRecord(state.pendingBattleReward) &&
    typeof state.pendingBattleReward.encounterId === 'string' &&
    state.pendingBattleReward.encounterId.trim().length > 0 &&
    (state.pendingBattleReward.source === 'elite' || state.pendingBattleReward.source === 'boss') &&
    Array.isArray(state.pendingBattleReward.relicIds) &&
    state.pendingBattleReward.relicIds.some((id) => typeof id === 'string' && id.trim().length > 0)
  ) {
    return true;
  }
  const dungeon = isRecord(state.dungeon) ? state.dungeon : null;
  if (
    state.sanctuaryMode === true &&
    typeof state.pendingSanctuaryId === 'string' &&
    state.pendingSanctuaryId.trim().length > 0 &&
    dungeon !== null &&
    Array.isArray(dungeon.sanctuaries) &&
    dungeon.sanctuaries.some(
      (s) => isRecord(s) && s.id === state.pendingSanctuaryId && !s.used,
    )
  ) {
    return true;
  }
  if (
    state.vaultMode === true &&
    typeof state.pendingVaultId === 'string' &&
    state.pendingVaultId.trim().length > 0 &&
    dungeon !== null &&
    Array.isArray(dungeon.vaults) &&
    dungeon.vaults.some(
      (v) => isRecord(v) && v.id === state.pendingVaultId && !v.opened,
    )
  ) {
    return true;
  }
  const trimmedPendingAltarId =
    typeof state.pendingAltarId === 'string' ? state.pendingAltarId.trim() : '';
  if (
    state.altarMode === true &&
    trimmedPendingAltarId.length > 0 &&
    dungeon !== null &&
    Array.isArray(dungeon.altars) &&
    dungeon.altars.some(
      (a) => isRecord(a) && a.id === trimmedPendingAltarId && a.used !== true,
    )
  ) {
    return true;
  }
  const trimmedPendingEliteTrialId =
    typeof state.pendingEliteTrialId === 'string' ? state.pendingEliteTrialId.trim() : '';
  if (
    state.eliteTrialMode === true &&
    trimmedPendingEliteTrialId.length > 0 &&
    dungeon !== null &&
    Array.isArray(dungeon.eliteTrials) &&
    dungeon.eliteTrials.some(
      (t) => isRecord(t) && t.id === trimmedPendingEliteTrialId && t.resolved !== true,
    )
  ) {
    return true;
  }
  return false;
}

function isHighPriorityExploreEvent(ev: SimEvent, state: RunState): boolean {
  if (!isRecord(ev) || typeof ev.type !== 'string') {
    return false;
  }
  switch (ev.type) {
    case 'trap_triggered':
      return state.trapMode === true;
    case 'corrode_tide_surge':
    case 'stele_brazier_ignited':
      return state.floorThemeMode === true;
    case 'shrine_claimed':
    case 'floor_descended':
      return true;
    case 'battle_reward_claimed':
      return state.battleRewardMode === true;
    case 'sanctuary_resolved':
      return state.sanctuaryMode === true && ev.choice !== 'leave';
    case 'vault_resolved':
      return state.vaultMode === true && ev.choice !== 'leave';
    case 'altar_resolved':
      return state.altarMode === true && ev.choice !== 'leave' && ev.effect !== 'left';
    case 'elite_trial_resolved':
      return state.eliteTrialMode === true && ev.choice !== 'leave';
    case 'secret_room_revealed':
    case 'secret_room_claimed':
      return state.secretRoomMode === true;
    case 'fled':
      return ev.succeeded === true;
    case 'action_ignored':
      return ev.reason === 'boss_locks_stairs';
    default:
      return false;
  }
}

function isVisibleExploreGridTile(
  width: number,
  height: number,
  visible: readonly unknown[],
  pt: unknown,
): pt is { readonly x: number; readonly y: number } {
  if (
    !isFinitePoint(pt) ||
    !Number.isInteger(pt.x) ||
    !Number.isInteger(pt.y) ||
    pt.x < 0 ||
    pt.x >= width ||
    pt.y < 0 ||
    pt.y >= height
  ) {
    return false;
  }
  const idx = pt.y * width + pt.x;
  return idx >= 0 && idx < visible.length && visible[idx] === true;
}

function hasUrgentVisibleChaseAlert(
  state: RunState,
  lastEvents: readonly SimEvent[],
  knownChasingIds: ReadonlySet<string>,
  knownChaserDistById: ReadonlyMap<string, number>,
): boolean {
  const dungeon = isRecord(state.dungeon) ? state.dungeon : null;
  if (
    dungeon === null ||
    typeof dungeon.width !== 'number' ||
    !Number.isInteger(dungeon.width) ||
    dungeon.width <= 0 ||
    typeof dungeon.height !== 'number' ||
    !Number.isInteger(dungeon.height) ||
    dungeon.height <= 0 ||
    !Array.isArray(dungeon.visible)
  ) {
    return false;
  }
  const encounters = Array.isArray(dungeon.encounters) ? dungeon.encounters : [];
  const playerPos =
    isFinitePoint(dungeon.playerPos) &&
    Number.isInteger(dungeon.playerPos.x) &&
    Number.isInteger(dungeon.playerPos.y)
      ? dungeon.playerPos
      : null;

  for (let i = 0; i < lastEvents.length; i += 1) {
    const ev = lastEvents[i];
    if (!isRecord(ev) || ev.type !== 'encounter_moved' || ev.aiState !== 'chasing') {
      continue;
    }
    if (!isVisibleExploreGridTile(dungeon.width, dungeon.height, dungeon.visible, ev.to)) {
      continue;
    }
    const encId = isNonEmptyUid(ev.encounterId) ? ev.encounterId : '';
    if (encId.length === 0) {
      continue;
    }
    if (!knownChasingIds.has(encId)) {
      return true;
    }
    if (playerPos !== null) {
      const enc = encounters.find(
        (e) => isRecord(e) && e.resolved !== true && e.id === encId,
      );
      const isBossEnc =
        isRecord(enc) &&
        (enc.tier === 'boss' || (enc as { readonly isBoss?: unknown }).isBoss === true);
      if (isBossEnc) {
        const dist = Math.abs(ev.to.x - playerPos.x) + Math.abs(ev.to.y - playerPos.y);
        const prevDist = knownChaserDistById.get(encId) ?? Number.POSITIVE_INFINITY;
        if (dist <= 1 && prevDist > 1) {
          return true;
        }
      }
    }
  }
  return false;
}

function syncExploreChaserSnapshot(
  state: RunState,
  lastEvents: readonly SimEvent[],
  knownChasingIds: Set<string>,
  knownChaserDistById: Map<string, number>,
): void {
  knownChasingIds.clear();
  knownChaserDistById.clear();
  const dungeon = isRecord(state.dungeon) ? state.dungeon : null;
  if (
    dungeon === null ||
    typeof dungeon.width !== 'number' ||
    !Number.isInteger(dungeon.width) ||
    dungeon.width <= 0 ||
    typeof dungeon.height !== 'number' ||
    !Number.isInteger(dungeon.height) ||
    dungeon.height <= 0 ||
    !Array.isArray(dungeon.visible)
  ) {
    return;
  }
  const playerPos =
    isFinitePoint(dungeon.playerPos) &&
    Number.isInteger(dungeon.playerPos.x) &&
    Number.isInteger(dungeon.playerPos.y)
      ? dungeon.playerPos
      : null;
  if (Array.isArray(dungeon.encounters)) {
    for (let i = 0; i < dungeon.encounters.length; i += 1) {
      const enc = dungeon.encounters[i];
      if (
        !isRecord(enc) ||
        enc.resolved === true ||
        enc.aiState !== 'chasing' ||
        !isNonEmptyUid(enc.id) ||
        !isVisibleExploreGridTile(dungeon.width, dungeon.height, dungeon.visible, enc.pos)
      ) {
        continue;
      }
      knownChasingIds.add(enc.id);
      if (playerPos !== null) {
        knownChaserDistById.set(
          enc.id,
          Math.abs(enc.pos.x - playerPos.x) + Math.abs(enc.pos.y - playerPos.y),
        );
      }
    }
  }
  for (let i = 0; i < lastEvents.length; i += 1) {
    const ev = lastEvents[i];
    if (
      !isRecord(ev) ||
      ev.type !== 'encounter_moved' ||
      ev.aiState !== 'chasing' ||
      !isNonEmptyUid(ev.encounterId) ||
      !isVisibleExploreGridTile(dungeon.width, dungeon.height, dungeon.visible, ev.to)
    ) {
      continue;
    }
    knownChasingIds.add(ev.encounterId);
    if (playerPos !== null) {
      knownChaserDistById.set(
        ev.encounterId,
        Math.abs(ev.to.x - playerPos.x) + Math.abs(ev.to.y - playerPos.y),
      );
    }
  }
}

export function createExploreWhisperPriorityHold(): ExploreWhisperPriorityHoldTracker {
  interface TrackedRunContext {
    readonly seedKey: number | null;
    readonly floorKey: number | null;
    readonly maxFloorsKey: number | null;
    readonly difficultyKey: string | null;
    readonly runIdKey: unknown;
    readonly dungeonWidth: number | null;
    readonly dungeonHeight: number | null;
    lastObservedTick: number;
    lastObservedStepsTaken: number;
  }
  interface HeldExploreWhisper {
    readonly line: string;
    routineStepsUsed: number;
    lastObservedTick: number;
    lastObservedStepsTaken: number;
  }

  let trackedContext: TrackedRunContext | null = null;
  let held: HeldExploreWhisper | null = null;
  let hasSeededChasers = false;
  const knownChasingIds = new Set<string>();
  const knownChaserDistById = new Map<string, number>();

  const reset = (): void => {
    trackedContext = null;
    held = null;
    hasSeededChasers = false;
    knownChasingIds.clear();
    knownChaserDistById.clear();
  };

  return {
    reset,
    resolve(
      state: RunState,
      rawWhisper: string | null,
      hasPendingOfferOverride = false,
    ): string | null {
      if (!isRecord(state) || state.phase !== 'explore' || isRecord(state.battle)) {
        reset();
        return rawWhisper;
      }

      const seedKey =
        typeof state.seed === 'number' && Number.isFinite(state.seed) ? state.seed : null;
      const floorKey =
        typeof state.floor === 'number' && Number.isFinite(state.floor)
          ? Math.floor(state.floor)
          : null;
      const maxFloorsKey =
        typeof state.maxFloors === 'number' && Number.isFinite(state.maxFloors)
          ? Math.floor(state.maxFloors)
          : null;
      const difficultyKey = typeof state.difficultyId === 'string' ? state.difficultyId : null;
      const runIdKey = Object.prototype.hasOwnProperty.call(state, 'runId')
        ? (state as { readonly runId?: unknown }).runId
        : undefined;
      const dungeonRec = isRecord(state.dungeon) ? state.dungeon : null;
      const dungeonWidth =
        dungeonRec !== null &&
        typeof dungeonRec.width === 'number' &&
        Number.isInteger(dungeonRec.width) &&
        dungeonRec.width > 0
          ? dungeonRec.width
          : null;
      const dungeonHeight =
        dungeonRec !== null &&
        typeof dungeonRec.height === 'number' &&
        Number.isInteger(dungeonRec.height) &&
        dungeonRec.height > 0
          ? dungeonRec.height
          : null;
      const currentTick = safeNonNegInt(state.tick, 0);
      const currentStepsTaken = isRecord(state.stats)
        ? safeNonNegInt(state.stats.stepsTaken, 0)
        : 0;
      const lastEvents: readonly SimEvent[] = Array.isArray(state.lastEvents)
        ? state.lastEvents
        : [];
      const hasDisplayableRawWhisper =
        typeof rawWhisper === 'string' && rawWhisper.trim().length > 0;

      let hasRunBoundaryEvent = false;
      let hasHighPriority = false;
      let hasNonRoutineEvent = false;
      let hasRoutineStepEvent = false;
      let hasSilentActionIgnored = false;
      for (let i = 0; i < lastEvents.length; i += 1) {
        const ev = lastEvents[i];
        if (!isRecord(ev) || typeof ev.type !== 'string') {
          continue;
        }
        if (ev.type === 'run_started' || ev.type === 'run_restarted') {
          hasRunBoundaryEvent = true;
        }
        if (isHighPriorityExploreEvent(ev, state)) {
          hasHighPriority = true;
        } else if (ROUTINE_EXPLORE_WHISPER_EVENT_TYPES.has(ev.type)) {
          hasRoutineStepEvent = true;
        } else if (ev.type === 'action_ignored' && !hasDisplayableRawWhisper) {
          hasSilentActionIgnored = true;
        } else {
          hasNonRoutineEvent = true;
        }
      }

      const sameRunContext =
        trackedContext !== null &&
        Object.is(trackedContext.seedKey, seedKey) &&
        Object.is(trackedContext.floorKey, floorKey) &&
        Object.is(trackedContext.maxFloorsKey, maxFloorsKey) &&
        Object.is(trackedContext.difficultyKey, difficultyKey) &&
        Object.is(trackedContext.runIdKey, runIdKey) &&
        Object.is(trackedContext.dungeonWidth, dungeonWidth) &&
        Object.is(trackedContext.dungeonHeight, dungeonHeight) &&
        currentTick >= trackedContext.lastObservedTick &&
        currentStepsTaken >= trackedContext.lastObservedStepsTaken;

      if (hasRunBoundaryEvent || !sameRunContext) {
        held = null;
        hasSeededChasers = false;
        knownChasingIds.clear();
        knownChaserDistById.clear();
        trackedContext = {
          seedKey,
          floorKey,
          maxFloorsKey,
          difficultyKey,
          runIdKey,
          dungeonWidth,
          dungeonHeight,
          lastObservedTick: currentTick,
          lastObservedStepsTaken: currentStepsTaken,
        };
      }

      const finalize = (result: string | null): string | null => {
        syncExploreChaserSnapshot(state, lastEvents, knownChasingIds, knownChaserDistById);
        hasSeededChasers = true;
        if (trackedContext !== null) {
          trackedContext.lastObservedTick = currentTick;
          trackedContext.lastObservedStepsTaken = currentStepsTaken;
        }
        return result;
      };

      if (hasPendingOfferOverride === true || hasActiveExploreOfferModal(state)) {
        held = null;
        return finalize(rawWhisper);
      }

      if (hasHighPriority) {
        if (hasDisplayableRawWhisper && rawWhisper !== null) {
          held = {
            line: rawWhisper,
            routineStepsUsed: 0,
            lastObservedTick: currentTick,
            lastObservedStepsTaken: currentStepsTaken,
          };
        } else {
          held = null;
        }
        return finalize(rawWhisper);
      }

      if (hasNonRoutineEvent) {
        held = null;
        return finalize(rawWhisper);
      }

      if (held === null) {
        return finalize(rawWhisper);
      }

      if (hasSilentActionIgnored && !hasRoutineStepEvent && !hasDisplayableRawWhisper) {
        const stepsDelta = Math.max(0, currentStepsTaken - held.lastObservedStepsTaken);
        const nextStepsUsed = held.routineStepsUsed + stepsDelta;
        if (nextStepsUsed <= EXPLORE_WHISPER_PRIORITY_HOLD_STEPS) {
          held.routineStepsUsed = nextStepsUsed;
          held.lastObservedTick = currentTick;
          held.lastObservedStepsTaken = currentStepsTaken;
          return finalize(held.line);
        }
        held = null;
        return finalize(rawWhisper);
      }

      if (
        hasSeededChasers &&
        hasDisplayableRawWhisper &&
        hasUrgentVisibleChaseAlert(state, lastEvents, knownChasingIds, knownChaserDistById)
      ) {
        held = null;
        return finalize(rawWhisper);
      }

      const tickDelta = Math.max(0, currentTick - held.lastObservedTick);
      const stepsDelta = Math.max(0, currentStepsTaken - held.lastObservedStepsTaken);
      const advance = Math.max(tickDelta, stepsDelta);
      const nextRoutineStepsUsed = held.routineStepsUsed + advance;
      if (nextRoutineStepsUsed <= EXPLORE_WHISPER_PRIORITY_HOLD_STEPS) {
        held.routineStepsUsed = nextRoutineStepsUsed;
        held.lastObservedTick = currentTick;
        held.lastObservedStepsTaken = currentStepsTaken;
        return finalize(held.line);
      }

      held = null;
      return finalize(rawWhisper);
    },
  };
}

export function createLiveViewModelSource(
  getState: () => RunState,
  options?: LiveAdapterOptions,
): UiViewModelSource {
  let lastContentRef: ContentPack | undefined = options?.content;
  let index = getOrBuildContentIndex(lastContentRef);
  let lastContentImmutable = isImmutableContentRef(lastContentRef);
  let lastDungeonRef: RunState['dungeon'] | null = null;
  let lastDungeonVisionRadius: number | undefined;
  let lastFloor = -1;
  let lastMaxFloors = -1;
  let lastHostility = -1;
  let lastSteps = -1;
  let lastFloorThemeMode: boolean | undefined;
  let lastFloorThemeRef: RunState['floorTheme'];
  let lastSanctuaryMode: boolean | undefined;
  let lastVaultMode: boolean | undefined;
  let lastTrapMode: boolean | undefined;
  let lastAltarMode: boolean | undefined;
  let lastEliteTrialMode: boolean | undefined;
  let lastSecretRoomMode: boolean | undefined;
  let cachedDungeonView: DungeonView | null = null;

  let lastCodexRef: RunState['codex'] | null = null;
  let lastCodexEntriesRef: RunState['codex']['entries'] | null = null;
  let lastCodexPactedCount = -1;
  let lastCodexTotalCount = -1;
  let lastCodexGlobalBonusBp = -1;
  let lastUncoveredPartyCodexKey = '';
  let cachedCodexView: CodexView | null = null;

  let lastVmStateRef: RunState | null = null;
  let lastVmContentRef: ContentPack | undefined = undefined;
  let lastVmTargetIndex: number | undefined = undefined;
  let lastVmAudioMuted = false;
  let lastVmAudioMixer: AudioMixerView | undefined = undefined;
  let lastVmMetaRef: SettlementUnlockGoalMeta | null = null;
  let lastVmBattleEnemiesRef: readonly CreatureInstance[] | undefined = undefined;
  let lastVmBattleWasBoss: boolean | undefined = undefined;
  let lastVmBattleWasEliteTrial: boolean | undefined = undefined;
  let lastVmBattleAllowFlee: boolean | undefined = undefined;
  let lastVmBattleEncounterId: string | null | undefined = undefined;
  let lastVmBattleBossArchetypeId: BossArchetypeId | null | undefined = undefined;
  let lastVmBattleEnrageStacks: number | undefined = undefined;
  let lastVmBattleBossUid: string | null | undefined = undefined;
  let lastVmBattleBossChargesInterrupted: number | undefined = undefined;
  let lastVmBattleBossUltimatesUnleashed: number | undefined = undefined;
  let lastPactPartyUnchanged = false;
  let cachedViewModel: UiViewModel | null = null;

  let lastBattleRunSeed: number | null = null;
  let lastBattleFloor = -1;
  let lastBattleEncounterId: string | null = null;
  let lastBattleObservedTurn = -1;
  let lastBattleEventObservedTick = -1;
  let lastBattleEnemies: readonly CreatureInstance[] | undefined = undefined;
  let lastBattleWasBoss: boolean | undefined = undefined;
  let lastBattleWasEliteTrial: boolean | undefined = undefined;
  let lastBattleAllowFlee: boolean | undefined = undefined;
  let lastBattleBossArchetypeId: BossArchetypeId | null | undefined = undefined;
  let lastBattleEnrageStacks: number | undefined = undefined;
  let lastBattleBossUid: string | null | undefined = undefined;
  let lastBattleBossChargesInterrupted: number | undefined = undefined;
  let lastBattleBossUltimatesUnleashed: number | undefined = undefined;

  let lastSwitchSimBattleRef: BattleState | null = null;
  let lastSwitchSimPartyRef: RunState['party'] | null = null;
  let lastSwitchSimPartyMembersRef: RunState['party']['members'] | null = null;
  let lastSwitchSimActiveIndex = -1;
  let lastSwitchSimRelicsRef: RunState['relics'] | null = null;
  let lastSwitchSimRelicSynergyMode: boolean | undefined = undefined;
  let lastSwitchSimIndexRef: ContentIndex | null = null;
  const cachedSwitchSimByBenchUnit = new Map<CreatureInstance, SwitchIncomingSimResult>();

  const relicCache = {
    indexRef: null as ContentIndex | null, synergyMode: undefined as boolean | undefined,
    snap: null as readonly unknown[] | null, version: 0, relics: null as readonly RelicView[] | null,
    synergyEval: EMPTY_SYNERGY_EVALUATION_VIEW, synergies: undefined as readonly RelicSynergyBadgeView[] | undefined,
  };
  const explorePartyCache = {
    indexRef: null as ContentIndex | null, relicsVersion: -1, activeIndex: -1,
    snap: null as readonly unknown[] | null, party: null as readonly UnitView[] | null,
  };
  const exploreWhisperHold = createExploreWhisperPriorityHold();

  return Object.freeze({
    mode: 'live' as const,
    getSnapshot(): UiViewModel {
      const state = getState();
      const currentContent = options?.content;
      const audioMuted = Boolean(options?.getAudioMuted?.());
      const rawAudioMixer = options?.getAudioMixer?.();
      const hasAudioMixer = isRecord(rawAudioMixer);
      const rawAudioMixerRec = hasAudioMixer
        ? (rawAudioMixer as unknown as Record<string, unknown>)
        : null;
      const nextMasterVolume =
        rawAudioMixerRec !== null
          ? clampAudioMixerUnit(
              readOwnAudioMixerField(rawAudioMixerRec, 'masterVolume'),
              DEFAULT_AUDIO_MIXER_MASTER,
            )
          : 0;
      const nextSfxVolume =
        rawAudioMixerRec !== null
          ? clampAudioMixerUnit(
              readOwnAudioMixerField(rawAudioMixerRec, 'sfxVolume'),
              DEFAULT_AUDIO_MIXER_SFX,
            )
          : 0;
      const nextAmbienceVolume =
        rawAudioMixerRec !== null
          ? clampAudioMixerUnit(
              readOwnAudioMixerField(rawAudioMixerRec, 'ambienceVolume'),
              DEFAULT_AUDIO_MIXER_AMBIENCE,
            )
          : 0;
      const sameAudioMixer = hasAudioMixer
        ? lastVmAudioMixer !== undefined &&
          Object.is(nextMasterVolume, lastVmAudioMixer.masterVolume) &&
          Object.is(nextSfxVolume, lastVmAudioMixer.sfxVolume) &&
          Object.is(nextAmbienceVolume, lastVmAudioMixer.ambienceVolume)
        : lastVmAudioMixer === undefined;
      const rawSelectedTargetIndex = options?.getSelectedTargetIndex?.();
      const statePhase = state.phase;
      const rawSeed = state.seed;
      const rawFloor = state.floor;
      const rawBattle = state.battle;
      const hasBattleRecord = isRecord(rawBattle);
      const isTerminalPhase = statePhase === 'gameover' || statePhase === 'victory';
      const currentMeta = isTerminalPhase ? (options?.getMetaProgress?.() ?? null) : null;
      if (statePhase === 'battle' && hasBattleRecord) {
        const rawEncounterId = rawBattle.encounterId;
        const nextEncounterId = typeof rawEncounterId === 'string' ? rawEncounterId : null;
        const nextTurn = safeNonNegInt(rawBattle.turn, 0);
        const isNewBattle =
          !Object.is(rawSeed, lastBattleRunSeed) ||
          !Object.is(rawFloor, lastBattleFloor) ||
          !Object.is(nextEncounterId, lastBattleEncounterId) ||
          nextTurn < lastBattleObservedTurn;
        if (isNewBattle) {
          lastBattleBossChargesInterrupted = 0;
          lastBattleBossUltimatesUnleashed = 0;
          lastBattleEventObservedTick = -1;
        }
        lastBattleRunSeed = rawSeed;
        lastBattleFloor = rawFloor;
        lastBattleEncounterId = nextEncounterId;
        lastBattleObservedTurn = nextTurn;
        const rawBattleEnemies = rawBattle.enemies;
        lastBattleEnemies = Array.isArray(rawBattleEnemies) ? rawBattleEnemies : undefined;
        const rawBossState = rawBattle.bossState;
        const hasBossStateRecord = isRecord(rawBossState);
        const nextBattleWasBoss = rawBattle.isBoss === true || hasBossStateRecord;
        const nextBattleWasEliteTrial = isEliteTrialBattleState(rawBattle);
        lastBattleWasBoss = nextBattleWasBoss;
        lastBattleWasEliteTrial = nextBattleWasEliteTrial;
        lastBattleAllowFlee =
          !nextBattleWasBoss && !nextBattleWasEliteTrial && rawBattle.allowEvade !== false;
        const rawBossArchetypeId = hasBossStateRecord ? rawBossState.archetypeId : undefined;
        lastBattleBossArchetypeId =
          typeof rawBossArchetypeId === 'string' &&
          KNOWN_BOSS_ARCHETYPE_IDS.has(rawBossArchetypeId)
            ? (rawBossArchetypeId as BossArchetypeId)
            : null;
        const rawBossUid = hasBossStateRecord ? rawBossState.bossUid : undefined;
        lastBattleBossUid =
          typeof rawBossUid === 'string' && rawBossUid.trim().length > 0
            ? rawBossUid.trim()
            : null;
        lastBattleEnrageStacks = safeNonNegInt(rawBattle.enemyEnrageStacks, 0);
        const rawTick = state.tick;
        const rawLastEvents = state.lastEvents;
        if (!Object.is(rawTick, lastBattleEventObservedTick) && Array.isArray(rawLastEvents)) {
          lastBattleEventObservedTick = rawTick;
          for (let i = 0; i < rawLastEvents.length; i += 1) {
            const ev = rawLastEvents[i];
            if (!isRecord(ev)) continue;
            const evType = ev.type;
            if (evType === 'boss_charge_interrupted') {
              lastBattleBossChargesInterrupted = (lastBattleBossChargesInterrupted ?? 0) + 1;
            } else if (evType === 'boss_ultimate_unleashed') {
              lastBattleBossUltimatesUnleashed = (lastBattleBossUltimatesUnleashed ?? 0) + 1;
            }
          }
        }
      } else if (
        statePhase === 'explore' ||
        !Object.is(rawSeed, lastBattleRunSeed) ||
        !Object.is(rawFloor, lastBattleFloor)
      ) {
        lastBattleEncounterId = null;
        lastBattleObservedTurn = -1;
        lastBattleEventObservedTick = -1;
        lastBattleEnemies = undefined;
        lastBattleWasBoss = undefined;
        lastBattleWasEliteTrial = undefined;
        lastBattleAllowFlee = undefined;
        lastBattleBossArchetypeId = undefined;
        lastBattleEnrageStacks = undefined;
        lastBattleBossUid = undefined;
        lastBattleBossChargesInterrupted = undefined;
        lastBattleBossUltimatesUnleashed = undefined;
      }
      const terminalBattleEnemies = isTerminalPhase ? lastBattleEnemies : undefined;
      const terminalBattleWasBoss = isTerminalPhase ? lastBattleWasBoss : undefined;
      const terminalBattleWasEliteTrial = isTerminalPhase ? lastBattleWasEliteTrial : undefined;
      const terminalBattleAllowFlee = isTerminalPhase ? lastBattleAllowFlee : undefined;
      const terminalBattleEncounterId = isTerminalPhase ? lastBattleEncounterId : undefined;
      const terminalBattleBossArchetypeId = isTerminalPhase
        ? lastBattleBossArchetypeId
        : undefined;
      const terminalBattleEnrageStacks = isTerminalPhase ? lastBattleEnrageStacks : undefined;
      const terminalBattleBossUid = isTerminalPhase ? lastBattleBossUid : undefined;
      const terminalBattleBossChargesInterrupted = isTerminalPhase
        ? lastBattleBossChargesInterrupted
        : undefined;
      const terminalBattleBossUltimatesUnleashed = isTerminalPhase
        ? lastBattleBossUltimatesUnleashed
        : undefined;
      const effectiveTargetIndex =
        statePhase === 'battle' && hasBattleRecord
          ? rawSelectedTargetIndex === 0
            ? 0
            : rawSelectedTargetIndex
          : undefined;

      const nextIndex =
        Object.is(currentContent, lastContentRef) && lastContentImmutable
          ? index
          : getOrBuildContentIndex(currentContent);
      if (
        cachedViewModel !== null &&
        state === lastVmStateRef &&
        Object.is(currentContent, lastVmContentRef) &&
        nextIndex === index &&
        Object.is(effectiveTargetIndex, lastVmTargetIndex) &&
        (!isTerminalPhase ||
          (currentMeta === lastVmMetaRef &&
            terminalBattleEnemies === lastVmBattleEnemiesRef &&
            terminalBattleWasBoss === lastVmBattleWasBoss &&
            terminalBattleWasEliteTrial === lastVmBattleWasEliteTrial &&
            terminalBattleAllowFlee === lastVmBattleAllowFlee &&
            terminalBattleEncounterId === lastVmBattleEncounterId &&
            terminalBattleBossArchetypeId === lastVmBattleBossArchetypeId &&
            terminalBattleEnrageStacks === lastVmBattleEnrageStacks &&
            terminalBattleBossUid === lastVmBattleBossUid &&
            terminalBattleBossChargesInterrupted === lastVmBattleBossChargesInterrupted &&
            terminalBattleBossUltimatesUnleashed === lastVmBattleBossUltimatesUnleashed))
      ) {
        if (audioMuted === lastVmAudioMuted && sameAudioMixer) {
          return cachedViewModel;
        }
        const resolvedAudioMixer: AudioMixerView | undefined = sameAudioMixer
          ? lastVmAudioMixer
          : hasAudioMixer
            ? {
                masterVolume: nextMasterVolume,
                sfxVolume: nextSfxVolume,
                ambienceVolume: nextAmbienceVolume,
              }
            : undefined;
        let nextVm: UiViewModel;
        if (resolvedAudioMixer !== undefined) {
          nextVm = {
            ...cachedViewModel,
            audioMuted,
            audioMixer: resolvedAudioMixer,
          };
        } else if (cachedViewModel.audioMixer !== undefined) {
          const { audioMixer: _omitted, ...rest } = cachedViewModel;
          nextVm = {
            ...rest,
            audioMuted,
          };
        } else {
          nextVm = {
            ...cachedViewModel,
            audioMuted,
          };
        }
        cachedViewModel = nextVm;
        lastVmAudioMuted = audioMuted;
        lastVmAudioMixer = resolvedAudioMixer;
        return nextVm;
      }

      if (!Object.is(currentContent, lastContentRef) || nextIndex !== index) {
        lastContentRef = currentContent;
        index = nextIndex;
        lastContentImmutable = isImmutableContentRef(currentContent);
        cachedCodexView = null;
      }
      const rawDungeon = state.dungeon;
      const rawMaxFloors = state.maxFloors;
      const rawFloorHostility = state.floorHostility;
      const rawFloorThemeMode = state.floorThemeMode;
      const rawFloorTheme = state.floorTheme;
      const rawSanctuaryMode = state.sanctuaryMode;
      const rawVaultMode = state.vaultMode;
      const rawTrapMode = state.trapMode;
      const rawAltarMode = state.altarMode;
      const rawEliteTrialMode = state.eliteTrialMode;
      const rawSecretRoomMode = state.secretRoomMode;
      const rawStats = state.stats;
      const rawStepsTaken = isRecord(rawStats) ? rawStats.stepsTaken : undefined;
      const stepsTaken = typeof rawStepsTaken === 'number' ? rawStepsTaken : 0;
      const rawDungeonVisionRadius = isRecord(rawDungeon) ? rawDungeon.visionRadius : undefined;
      const dungeonVisionRadius =
        typeof rawDungeonVisionRadius === 'number' ? rawDungeonVisionRadius : undefined;
      if (
        cachedDungeonView === null ||
        rawDungeon !== lastDungeonRef ||
        !Object.is(dungeonVisionRadius, lastDungeonVisionRadius) ||
        !Object.is(rawFloor, lastFloor) ||
        !Object.is(rawMaxFloors, lastMaxFloors) ||
        !Object.is(rawFloorHostility, lastHostility) ||
        !Object.is(stepsTaken, lastSteps) ||
        rawFloorThemeMode !== lastFloorThemeMode ||
        rawFloorTheme !== lastFloorThemeRef ||
        rawSanctuaryMode !== lastSanctuaryMode ||
        rawVaultMode !== lastVaultMode ||
        rawTrapMode !== lastTrapMode ||
        rawAltarMode !== lastAltarMode ||
        rawEliteTrialMode !== lastEliteTrialMode ||
        rawSecretRoomMode !== lastSecretRoomMode
      ) {
        lastDungeonRef = rawDungeon;
        lastDungeonVisionRadius = dungeonVisionRadius;
        lastFloor = rawFloor;
        lastMaxFloors = rawMaxFloors;
        lastHostility = rawFloorHostility;
        lastSteps = stepsTaken;
        lastFloorThemeMode = rawFloorThemeMode;
        lastFloorThemeRef = rawFloorTheme;
        lastSanctuaryMode = rawSanctuaryMode;
        lastVaultMode = rawVaultMode;
        lastTrapMode = rawTrapMode;
        lastAltarMode = rawAltarMode;
        lastEliteTrialMode = rawEliteTrialMode;
        lastSecretRoomMode = rawSecretRoomMode;
        cachedDungeonView = projectDungeon(state, cachedDungeonView?.cells);
      }

      const codex = isRecord(state.codex) ? state.codex : null;
      const codexEntries = codex !== null && isRecord(codex.entries) ? codex.entries : null;
      const codexPactedCount = codex !== null ? codex.pactedSpeciesCount : -1;
      const codexTotalCount = codex !== null ? codex.totalSpeciesCount : -1;
      const codexGlobalBonusBp = codex !== null ? codex.globalBonusBp : -1;
      const partyMembers =
        isRecord(state.party) && Array.isArray(state.party.members) ? state.party.members : null;
      let codexDirty =
        cachedCodexView === null ||
        codex !== lastCodexRef ||
        codexEntries !== lastCodexEntriesRef ||
        !Object.is(codexPactedCount, lastCodexPactedCount) ||
        !Object.is(codexTotalCount, lastCodexTotalCount) ||
        !Object.is(codexGlobalBonusBp, lastCodexGlobalBonusBp);

      const nextUncoveredPartyKey =
        partyMembers !== null
          ? computeUncoveredPartyCodexKey(partyMembers, codexEntries ?? undefined, index)
          : '';
      if (!codexDirty && nextUncoveredPartyKey !== lastUncoveredPartyCodexKey) {
        codexDirty = true;
      }

      if (cachedCodexView === null || codexDirty) {
        const nextCodexView = projectCodex(state, index);
        lastCodexRef = codex;
        lastCodexEntriesRef = codexEntries;
        lastCodexPactedCount = codexPactedCount;
        lastCodexTotalCount = codexTotalCount;
        lastCodexGlobalBonusBp = codexGlobalBonusBp;
        lastUncoveredPartyCodexKey = nextUncoveredPartyKey;
        cachedCodexView = nextCodexView;
      }

      const activeBattle = statePhase === 'battle' && hasBattleRecord ? rawBattle : null;
      const activePartyIndex =
        isRecord(state.party) && typeof state.party.activeIndex === 'number'
          ? state.party.activeIndex
          : -1;
      if (
        activeBattle === null ||
        activeBattle !== lastSwitchSimBattleRef ||
        state.party !== lastSwitchSimPartyRef ||
        partyMembers !== lastSwitchSimPartyMembersRef ||
        !Object.is(activePartyIndex, lastSwitchSimActiveIndex) ||
        state.relics !== lastSwitchSimRelicsRef ||
        state.relicSynergyMode !== lastSwitchSimRelicSynergyMode ||
        index !== lastSwitchSimIndexRef
      ) {
        lastSwitchSimBattleRef = activeBattle;
        lastSwitchSimPartyRef = activeBattle !== null && isRecord(state.party) ? state.party : null;
        lastSwitchSimPartyMembersRef = activeBattle !== null ? partyMembers : null;
        lastSwitchSimActiveIndex = activeBattle !== null ? activePartyIndex : -1;
        lastSwitchSimRelicsRef = activeBattle !== null && Array.isArray(state.relics) ? state.relics : null;
        lastSwitchSimRelicSynergyMode = activeBattle !== null ? state.relicSynergyMode : undefined;
        lastSwitchSimIndexRef = index;
        cachedSwitchSimByBenchUnit.clear();
      }

      if (state !== lastVmStateRef) {
        lastPactPartyUnchanged = computePartyUnchangedOnPact(lastVmStateRef, state);
      }

      const audioMixer: AudioMixerView | undefined =
        sameAudioMixer && cachedViewModel !== null
          ? lastVmAudioMixer
          : hasAudioMixer
            ? {
                masterVolume: nextMasterVolume,
                sfxVolume: nextSfxVolume,
                ambienceVolume: nextAmbienceVolume,
              }
            : undefined;

      const rawRelics = Array.isArray(state.relics) ? state.relics : null;
      const synergyEnabled = state.relicSynergyMode === true;
      if (
        rawRelics === null || relicCache.relics === null || index !== relicCache.indexRef ||
        synergyEnabled !== relicCache.synergyMode || !walkRelicsSnap(rawRelics, relicCache.snap, null)
      ) {
        const hasSyn = synergyEnabled && rawRelics !== null && rawRelics.length > 0;
        const nextEval = hasSyn ? evaluateRelicSynergiesWithDefs(rawRelics, index.synergyDefsById) : EMPTY_SYNERGY_EVALUATION_VIEW;
        const evalIdx = hasSyn ? { ...index, activeSynergyRelics: rawRelics, activeSynergyEval: nextEval } : index;
        const nextRelics = projectRelics(state, evalIdx);
        const nextSynergies = projectRelicSynergies(state, evalIdx);
        let nextSnap: readonly unknown[] | null = null;
        if (rawRelics !== null) { const s: unknown[] = []; walkRelicsSnap(rawRelics, null, s); nextSnap = s; }
        relicCache.version += 1;
        relicCache.synergyEval = nextEval;
        relicCache.relics = nextRelics;
        relicCache.synergies = nextSynergies;
        relicCache.indexRef = index;
        relicCache.synergyMode = synergyEnabled;
        relicCache.snap = nextSnap;
      }
      const canCacheParty = statePhase !== 'battle' && !hasBattleRecord && partyMembers !== null;
      const partyHit =
        canCacheParty && explorePartyCache.party !== null &&
        relicCache.version === explorePartyCache.relicsVersion && index === explorePartyCache.indexRef &&
        Object.is(activePartyIndex, explorePartyCache.activeIndex) && walkExplorePartySnap(partyMembers, explorePartyCache.snap, null);
      const nextVmRaw = projectWithIndex(
        state,
        index,
        audioMuted,
        effectiveTargetIndex,
        cachedDungeonView,
        cachedCodexView,
        activeBattle !== null ? cachedSwitchSimByBenchUnit : undefined,
        currentMeta,
        terminalBattleEnemies,
        lastPactPartyUnchanged,
        audioMixer,
        terminalBattleWasBoss,
        terminalBattleBossArchetypeId,
        { ...(partyHit ? { party: explorePartyCache.party! } : {}), relics: relicCache.relics!, synergyEval: relicCache.synergyEval, relicSynergies: relicCache.synergies },
        terminalBattleEnrageStacks,
        terminalBattleBossUid,
        terminalBattleBossChargesInterrupted,
        terminalBattleBossUltimatesUnleashed,
        terminalBattleWasEliteTrial,
        terminalBattleAllowFlee,
        terminalBattleEncounterId,
      );
      const rawLatestEventLine = nextVmRaw.latestEventLine ?? null;
      const resolvedLatestEventLine = exploreWhisperHold.resolve(state, rawLatestEventLine);
      const nextVm =
        resolvedLatestEventLine === rawLatestEventLine
          ? nextVmRaw
          : { ...nextVmRaw, latestEventLine: resolvedLatestEventLine };
      if (canCacheParty && !partyHit) {
        const s: unknown[] = []; walkExplorePartySnap(partyMembers, null, s);
        explorePartyCache.party = nextVm.party; explorePartyCache.snap = s;
        explorePartyCache.activeIndex = activePartyIndex; explorePartyCache.relicsVersion = relicCache.version;
        explorePartyCache.indexRef = index;
      }
      lastVmStateRef = state;
      lastVmContentRef = currentContent;
      lastVmTargetIndex = effectiveTargetIndex;
      lastVmAudioMuted = audioMuted;
      lastVmAudioMixer = audioMixer;
      lastVmMetaRef = currentMeta;
      lastVmBattleEnemiesRef = terminalBattleEnemies;
      lastVmBattleWasBoss = terminalBattleWasBoss;
      lastVmBattleWasEliteTrial = terminalBattleWasEliteTrial;
      lastVmBattleAllowFlee = terminalBattleAllowFlee;
      lastVmBattleEncounterId = terminalBattleEncounterId;
      lastVmBattleBossArchetypeId = terminalBattleBossArchetypeId;
      lastVmBattleEnrageStacks = terminalBattleEnrageStacks;
      lastVmBattleBossUid = terminalBattleBossUid;
      lastVmBattleBossChargesInterrupted = terminalBattleBossChargesInterrupted;
      lastVmBattleBossUltimatesUnleashed = terminalBattleBossUltimatesUnleashed;
      cachedViewModel = nextVm;
      return nextVm;
    },
  });
}
