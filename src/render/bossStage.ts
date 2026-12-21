/**
 * Procedural Canvas2D Boss Stage Presentation for Nightcodex (夜谱).
 * Floor 3 bosses: `f3_abyss` (渊蚀守坛 · 渊蚀兽), `f3_kiln` (古窑残主 · 窑烬兽), & `f3_fume` (赤瘴荆坛 · 瘴蚀兽).
 * Floor 5 climax 3-phase bosses: `f5_warden_brazier` (镇渊古炉 · 炉烬兽) & `f5_abyss_fume` (双瘴渊主 · 瘴蚀兽).
 * `docs/ART.md` compliant: locked PALETTE tokens (zero `#000000`/`#FFFFFF`),
 * fonts >= 12px, zero animated `withAlpha()`, bounded LRU `measureText` cache (`<= 256`),
 * `reducedMotion` & `reducedStimulus` safe, responsive at `1280×720` & `1024×640`.
 */

import type { BattleRow, BossArchetypeId, BossInterruptKind, Element } from '../sim/index';
import { BATTLE_STAGE_SLOTS, HUD_BANDS, VIEWPORT, createVisualRng, hashVisualSeed, type Point2D } from './coords';
import { drawClanEmblem, drawElementEmblem } from './emblems';
import { CLAN_COLORS, ELEMENT_COLORS, ELEMENT_LABELS, PALETTE, withAlpha, type ClanId, type ElementId } from './palette';

export type { BossArchetypeId, BossInterruptKind };
export type BossStageArchetypeId = BossArchetypeId | 'f5_warden_brazier' | 'f5_abyss_fume';
export type BossStageUltimateId = 'abyss_deluge' | 'kiln_inferno' | 'fume_blight' | 'brazier_cataclysm' | 'abyss_fume_cataclysm' | (string & {});

// --- 1. Presentation Contracts ---

export interface BossStageStatusView {
  readonly id: string; readonly label: string; readonly stacks: number;
}
export interface BossStageChargeView {
  readonly ultimateId: BossStageUltimateId; readonly ultimateName: string; readonly element: ElementId;
  readonly remainingTurns: number; readonly interruptLabel: string; readonly targetSummary: string;
  readonly targetRow?: BattleRow | 'all';
  readonly estimatedPower?: number; readonly pierceShield?: boolean;
}
export interface BossStageHudView {
  readonly archetypeId: BossStageArchetypeId; readonly bossName: string; readonly bossTitle: string;
  readonly clan: ClanId; readonly element: ElementId;
  readonly hp: number; readonly maxHp: number; readonly shield: number;
  readonly phase: 1 | 2 | 3; readonly maxPhases: 2 | 3; readonly phaseTitle: string;
  readonly phaseThresholdsBp: readonly number[];
  readonly weakness: number; readonly enrageStacks: number; readonly effectiveHostility: number;
  readonly statuses?: readonly BossStageStatusView[];
  readonly isSelectedTarget?: boolean;
  readonly hasLivingAdds?: boolean;
  readonly charge: BossStageChargeView | null; readonly intentSummary: string | null;
  readonly resolvedOutcome?: 'slain' | 'pacted';
}
export interface BossPresentationMeta {
  readonly archetypeId: BossStageArchetypeId; readonly floor: 3 | 5;
  readonly bossName: string; readonly bossTitle: string;
  readonly warningSummary: string; readonly entranceSubtitleTag: string;
  readonly defeatTitle: string;
  readonly phase: 1 | 2 | 3; readonly maxPhases: 2 | 3; readonly phaseTitle: string;
  readonly phaseThresholdsBp: readonly number[];
  readonly ultimateName: string; readonly elementCounterLabel: string | null;
}
export interface BossHudLayout {
  readonly x: number; readonly y: number; readonly width: number;
  readonly barHeight: number; readonly chargeHeight: number;
  readonly chargeStripY: number; readonly totalHeightWithCharge: number;
}
export interface BossHudHpTrail {
  readonly hp: number;
  readonly tone?: 'hit' | 'corrode';
}
export interface BossStageDirectorOptions { readonly reducedMotion?: boolean; readonly reducedStimulus?: boolean }

// --- 2. Responsive Layout (`1280×720` & `1024×640`) & Boss Presentation Catalog ---

const PHASE_SEAL_SIZE = 38;
const BOSS_HUD_Y = 102;
const BOSS_HUD_BAR_H = 54;
const BOSS_HUD_CHARGE_H = 28;
const BOSS_HUD_CHARGE_STRIP_Y = 158;
const BOSS_HUD_TOTAL_H_WITH_CHARGE = 84;
const BOSS_HUD_SAFE_TOP_Y = Math.max(VIEWPORT.safePadding, BOSS_HUD_CHARGE_STRIP_Y + BOSS_HUD_CHARGE_H + 6);
const BANNER_STACK_GAP = 10;
const INTERRUPT_HALF_H = 33;
const INTERRUPT_PEAK_HALF_H = Math.ceil(INTERRUPT_HALF_H * 1.12);
const UNLEASH_HALF_H = 33;
const PHASE_HALF_H = 39;
const PHASE_PEAK_HALF_H = Math.ceil(PHASE_HALF_H * 1.1);
const DEFEAT_HALF_H = 51;
const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v);
const MAX_BOSS_TRIM_SCAN = 1024;
const MAX_BOSS_TRIM_LEN = 256;
const MAX_PHASE_DETAIL_SEGS = 16;

function isBossWsCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 12 ||
    code === 11 ||
    code === 0xa0 ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

// R69-B9P ([R170-2]): Pre-bounded O(1) trim avoiding unbounded full-string scan/copy on 1MB adversarial inputs.
const trimStr = (v: unknown, maxLen = MAX_BOSS_TRIM_LEN): string => {
  if (typeof v !== 'string' || v.length === 0) return '';
  const limit = maxLen > 0 ? Math.min(maxLen, MAX_BOSS_TRIM_LEN) : MAX_BOSS_TRIM_LEN;
  const scanLimit = Math.min(v.length, MAX_BOSS_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isBossWsCode(v.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(v.length, start + limit);
  while (end > start && isBossWsCode(v.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? v.slice(start, end) : '';
};
const nonNegInt = (v: number, fb: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : fb);
// R69-B9L (Core [R163-5] + [R166-R2-2]): Single-read finite Point2D snapshot preventing null/Proxy/TOCTOU double-read crashes
const readFinitePt = (p: Point2D | null | undefined, fallback: Point2D): Point2D => {
  if (p == null || typeof p !== 'object') return fallback;
  try {
    const x = p.x;
    const y = p.y;
    return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
      ? { x, y }
      : fallback;
  } catch {
    return fallback;
  }
};

interface MutableBossHudLayout {
  x: number;
  y: number;
  width: number;
  barHeight: number;
  chargeHeight: number;
  chargeStripY: number;
  totalHeightWithCharge: number;
}

const HUD_LAYOUT_SCRATCH: MutableBossHudLayout = {
  x: 0,
  y: BOSS_HUD_Y,
  width: 0,
  barHeight: BOSS_HUD_BAR_H,
  chargeHeight: BOSS_HUD_CHARGE_H,
  chargeStripY: BOSS_HUD_CHARGE_STRIP_Y,
  totalHeightWithCharge: BOSS_HUD_TOTAL_H_WITH_CHARGE,
};

function computeBossHudLayoutInto(viewportWidth: number, out: MutableBossHudLayout): BossHudLayout {
  const vw = typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0 ? Math.floor(viewportWidth) : VIEWPORT.width;
  const desktop = vw > 1100;
  const maxRight = desktop ? Math.max(540, vw - 236) : Math.max(320, vw - 204);
  const baseX = desktop ? 240 : 220;
  const width = desktop ? Math.min(700, Math.max(360, maxRight - baseX)) : clamp(maxRight - baseX, 280, 600);
  const x = Math.max(VIEWPORT.safePadding, Math.min(baseX, maxRight - width));
  out.x = x;
  out.y = BOSS_HUD_Y;
  out.width = width;
  out.barHeight = BOSS_HUD_BAR_H;
  out.chargeHeight = BOSS_HUD_CHARGE_H;
  out.chargeStripY = BOSS_HUD_CHARGE_STRIP_Y;
  out.totalHeightWithCharge = BOSS_HUD_TOTAL_H_WITH_CHARGE;
  return out;
}

export function resolveBossHudLayout(viewportWidth: number = VIEWPORT.width): BossHudLayout {
  const computed = computeBossHudLayoutInto(viewportWidth, HUD_LAYOUT_SCRATCH);
  return {
    x: computed.x,
    y: computed.y,
    width: computed.width,
    barHeight: computed.barHeight,
    chargeHeight: computed.chargeHeight,
    chargeStripY: computed.chargeStripY,
    totalHeightWithCharge: computed.totalHeightWithCharge,
  };
}

function hasCanvasDrawCtx(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx == null || typeof ctx !== 'object') return false;
  const c = ctx as Record<string, unknown>;
  try {
    return (
      typeof c['save'] === 'function' &&
      typeof c['restore'] === 'function' &&
      typeof c['beginPath'] === 'function' &&
      typeof c['moveTo'] === 'function' &&
      typeof c['lineTo'] === 'function' &&
      typeof c['closePath'] === 'function' &&
      typeof c['fill'] === 'function' &&
      typeof c['stroke'] === 'function' &&
      typeof c['fillRect'] === 'function' &&
      typeof c['strokeRect'] === 'function'
    );
  } catch {
    return false;
  }
}

function hasCanvasMetricsCtx(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx == null || typeof ctx !== 'object') return false;
  const c = ctx as Record<string, unknown>;
  try {
    return (
      typeof c['save'] === 'function' &&
      typeof c['restore'] === 'function' &&
      typeof c['measureText'] === 'function'
    );
  } catch {
    return false;
  }
}

function hasEmblemCtx(ctx: CanvasRenderingContext2D): boolean {
  try {
    return (
      typeof ctx.translate === 'function' &&
      typeof ctx.scale === 'function' &&
      typeof ctx.rotate === 'function' &&
      typeof ctx.arc === 'function'
    );
  } catch {
    return false;
  }
}

const COUNTER_BY_DEFENDER: Readonly<Record<ElementId, ElementId>> = { metal: 'fire', wood: 'metal', water: 'earth', fire: 'water', earth: 'wood' };
const COUNTER_LABEL: Readonly<Record<ElementId, string>> = { metal: '惧火', wood: '惧金', water: '惧土', fire: '惧水', earth: '惧木' };
const PHASE_NUMERALS: readonly ['Ⅰ', 'Ⅱ', 'Ⅲ'] = ['Ⅰ', 'Ⅱ', 'Ⅲ'];

interface BossPresentationCatalogEntry {
  readonly archetypeId: BossStageArchetypeId;
  readonly floor: 3 | 5;
  readonly bossName: string;
  readonly bossTitle: string;
  readonly warningSummary: string;
  readonly entranceSubtitleTag: string;
  readonly defeatTitle: string;
  readonly maxPhases: 2 | 3;
  readonly phaseThresholdsBp: readonly number[];
  readonly phaseTitles: Readonly<Record<1 | 2, string> & Partial<Record<3, string>>>;
  readonly ultimates: Readonly<Record<string, string>>;
  readonly phaseUltimates?: Readonly<Partial<Record<1 | 2 | 3, Readonly<Record<string, string>>>>>;
  readonly phaseDefaultUltimates?: Readonly<Partial<Record<1 | 2 | 3, string>>>;
  readonly defaultUltimate: string;
}

export const BOSS_PRESENTATION_CATALOG = {
  f3_abyss: {
    archetypeId: 'f3_abyss' as BossStageArchetypeId, floor: 3 as const, bossName: '渊蚀兽', bossTitle: '渊蚀守坛',
    warningSummary: '一阶破盾打断「渊潮覆坛」，半血唤淤蚀兽并增土克/封能打断',
    entranceSubtitleTag: '第 3 层 · 渊蚀守坛', defeatTitle: '镇守伏诛 · 古庭解封',
    maxPhases: 2 as const, phaseThresholdsBp: [5000] as readonly number[],
    phaseTitles: { 1: '渊潮凝盾', 2: '浊渊唤潮' } as Readonly<Record<1 | 2, string> & Partial<Record<3, string>>>,
    ultimates: { abyss_deluge: '渊潮覆坛' } as Readonly<Record<string, string>>, defaultUltimate: '渊潮覆坛',
  },
  f3_kiln: {
    archetypeId: 'f3_kiln' as BossStageArchetypeId, floor: 3 as const, bossName: '窑烬兽', bossTitle: '古窑残主',
    warningSummary: '半血转火 · 穿盾蓄力「窑烬焚坛」，依五行克制/虚弱/封能打断',
    entranceSubtitleTag: '第 3 层 · 古窑残主', defeatTitle: '镇守伏诛 · 古庭解封',
    maxPhases: 2 as const, phaseThresholdsBp: [5000] as readonly number[],
    phaseTitles: { 1: '古窑封土', 2: '开窑焚火' } as Readonly<Record<1 | 2, string> & Partial<Record<3, string>>>,
    ultimates: { kiln_inferno: '窑烬焚坛' } as Readonly<Record<string, string>>, defaultUltimate: '窑烬焚坛',
  },
  f3_fume: {
    archetypeId: 'f3_fume' as BossStageArchetypeId, floor: 3 as const, bossName: '瘴蚀兽', bossTitle: '赤瘴荆坛',
    warningSummary: '越排狙后 · 清护卫/施弱/封能打断「赤瘴狙阵」，半血唤援合围',
    entranceSubtitleTag: '第 3 层 · 赤瘴荆坛', defeatTitle: '镇守伏诛 · 古庭解封',
    maxPhases: 2 as const, phaseThresholdsBp: [5000] as readonly number[],
    phaseTitles: { 1: '赤瘴布阵', 2: '焦瘴合围' } as Readonly<Record<1 | 2, string> & Partial<Record<3, string>>>,
    ultimates: { fume_blight: '赤瘴狙阵' } as Readonly<Record<string, string>>,
    phaseUltimates: {
      1: { fume_blight: '赤瘴狙阵' },
      2: { fume_blight: '焦瘴覆阵' },
    } as Readonly<Partial<Record<1 | 2 | 3, Readonly<Record<string, string>>>>>,
    phaseDefaultUltimates: { 1: '赤瘴狙阵', 2: '焦瘴覆阵' } as Readonly<Partial<Record<1 | 2 | 3, string>>>,
    defaultUltimate: '赤瘴狙阵',
  },
  f5_warden_brazier: {
    archetypeId: 'f5_warden_brazier' as BossStageArchetypeId, floor: 5 as const, bossName: '炉烬兽', bossTitle: '镇渊古炉 · 炉烬兽',
    warningSummary: '金→火→土三阶熔变 · 二阶起穿盾焚阵，随相变切克打断',
    entranceSubtitleTag: '第 5 层 · 镇渊古炉', defeatTitle: '终夜伏诛 · 破晓归亭',
    maxPhases: 3 as const, phaseThresholdsBp: [6500, 3000] as readonly number[],
    phaseTitles: { 1: '铸铜镇殿', 2: '赤炉焚渊', 3: '终夜融炉' } as Readonly<Record<1 | 2, string> & Partial<Record<3, string>>>,
    ultimates: { brazier_cataclysm: '熔铜镇压' } as Readonly<Record<string, string>>,
    phaseUltimates: {
      1: { brazier_cataclysm: '熔铜镇压' },
      2: { brazier_cataclysm: '焚渊赤炉' },
      3: { brazier_cataclysm: '破晓熔灾' },
    } as Readonly<Partial<Record<1 | 2 | 3, Readonly<Record<string, string>>>>>,
    phaseDefaultUltimates: { 1: '熔铜镇压', 2: '焚渊赤炉', 3: '破晓熔灾' } as Readonly<Partial<Record<1 | 2 | 3, string>>>,
    defaultUltimate: '熔铜镇压',
  },
  f5_abyss_fume: {
    archetypeId: 'f5_abyss_fume' as BossStageArchetypeId, floor: 5 as const, bossName: '瘴蚀兽', bossTitle: '双瘴渊主 · 瘴蚀兽',
    warningSummary: '火→水→木三阶双瘴 · 先狙后排，终阶穿盾切金打断',
    entranceSubtitleTag: '第 5 层 · 双瘴渊主', defeatTitle: '终夜伏诛 · 破晓归亭',
    maxPhases: 3 as const, phaseThresholdsBp: [7000, 4500] as readonly number[],
    phaseTitles: { 1: '赤瘴狙渊', 2: '浊潮返噬', 3: '终夜归瘴' } as Readonly<Record<1 | 2, string> & Partial<Record<3, string>>>,
    ultimates: { abyss_fume_cataclysm: '双瘴狙渊' } as Readonly<Record<string, string>>,
    phaseUltimates: {
      1: { abyss_fume_cataclysm: '双瘴狙渊' },
      2: { abyss_fume_cataclysm: '冥渊覆潮' },
      3: { abyss_fume_cataclysm: '破晓毒渊' },
    } as Readonly<Partial<Record<1 | 2 | 3, Readonly<Record<string, string>>>>>,
    phaseDefaultUltimates: { 1: '双瘴狙渊', 2: '冥渊覆潮', 3: '破晓毒渊' } as Readonly<Partial<Record<1 | 2 | 3, string>>>,
    defaultUltimate: '双瘴狙渊',
  },
} as const satisfies Readonly<Record<string, BossPresentationCatalogEntry>>;

const FALLBACK_ENTRY: BossPresentationCatalogEntry = {
  archetypeId: 'f3_abyss' as BossStageArchetypeId, floor: 3 as const, bossName: '夜墟镇守', bossTitle: '古庭镇守',
  warningSummary: '蓄力蓄势 · 留心机制打断镇守绝技', entranceSubtitleTag: '镇守首领', defeatTitle: '镇守伏诛 · 古庭解封',
  maxPhases: 2 as const, phaseThresholdsBp: [5000] as readonly number[],
  phaseTitles: { 1: '一阶守坛', 2: '二阶狂潮', 3: '终阶狂潮' } as Readonly<Record<1 | 2, string> & Partial<Record<3, string>>>,
  ultimates: {} as Readonly<Record<string, string>>, defaultUltimate: '镇守绝技',
};

// R69-B9L (Core [R163-4a]): Deep-freeze BOSS_PRESENTATION_CATALOG & FALLBACK_ENTRY (including phaseThresholdsBp & nested maps)
function deepFreezeCatalogEntry(entry: BossPresentationCatalogEntry): void {
  Object.freeze(entry.phaseThresholdsBp);
  Object.freeze(entry.phaseTitles);
  Object.freeze(entry.ultimates);
  if (entry.phaseUltimates !== undefined) {
    for (const sub of Object.values(entry.phaseUltimates)) {
      if (sub !== undefined) Object.freeze(sub);
    }
    Object.freeze(entry.phaseUltimates);
  }
  if (entry.phaseDefaultUltimates !== undefined) {
    Object.freeze(entry.phaseDefaultUltimates);
  }
  Object.freeze(entry);
}
for (const catalogEntry of Object.values(BOSS_PRESENTATION_CATALOG)) {
  deepFreezeCatalogEntry(catalogEntry);
}
Object.freeze(BOSS_PRESENTATION_CATALOG);
deepFreezeCatalogEntry(FALLBACK_ENTRY);

const isOwnElement = (el: unknown): el is ElementId =>
  typeof el === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, el);
const isOwnClan = (clan: unknown): clan is ClanId =>
  typeof clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_COLORS, clan);
const normalizeElement = (el: unknown, fallback: ElementId = 'water'): ElementId =>
  (isOwnElement(el) ? el : fallback);
const normalizeClan = (clan: unknown, fallback: ClanId = 'corrode'): ClanId =>
  (isOwnClan(clan) ? clan : fallback);
const safeElementLabel = (el: unknown, fallback = '水'): string =>
  (isOwnElement(el) ? ELEMENT_LABELS[el] : fallback);
const safeElementColor = (el: unknown, fallback: string = PALETTE.textPrimary): string =>
  (isOwnElement(el) ? ELEMENT_COLORS[el] : fallback);
const safeWaveFill = (el: unknown, fallback: string | null): string | null =>
  (isOwnElement(el) ? WAVE_FILLS[el] : fallback);

export const getCounterElement = (el: ElementId): ElementId =>
  (isOwnElement(el) ? COUNTER_BY_DEFENDER[el] : 'water');
export const getElementCounterLabel = (el: ElementId): string =>
  (isOwnElement(el) ? COUNTER_LABEL[el] : '惧水');
export const formatChargeTargetSummary = (row: BattleRow | 'all'): string => (row === 'all' ? '全阵' : row === 'back' ? '后排' : '前排');

const MAX_INTERRUPT_KINDS_SCAN = 16;

export function formatInterruptInstruction(
  kinds: readonly BossInterruptKind[],
  currentElement: ElementId,
  minWeakness?: number,
  hasLivingAdds = true,
): string {
  const safeKinds = isSafeBossArray(kinds) ? kinds : null;
  if (safeKinds === null) return '打断：按机制反制';
  const scanLimit = safeBoundedLength(safeKinds, MAX_INTERRUPT_KINDS_SCAN);
  if (scanLimit === 0) return '打断：按机制反制';
  const weak = minWeakness !== undefined && Number.isFinite(minWeakness) ? Math.min(5, Math.max(1, Math.floor(minWeakness))) : 2;
  const labels: Readonly<Record<BossInterruptKind, string>> = {
    shield_break: '击破护盾', counter_element: `${safeElementLabel(getCounterElement(currentElement), '水')}行命中`,
    min_weakness: `施弱至≥${weak}`, charge_lock: '施加封能', clear_adds: '清除护卫',
  };
  const hasOwnLabel = (k: unknown): k is BossInterruptKind =>
    typeof k === 'string' && Object.prototype.hasOwnProperty.call(labels, k);
  let hasNonAddInterrupt = false;
  if (hasLivingAdds === false) {
    for (let i = 0; i < scanLimit; i += 1) {
      if (!safeBossHasIndex(safeKinds, i)) continue;
      const k = readBossPropStrict(safeKinds, String(i));
      if (k !== BOSS_PROP_THREW && k !== 'clear_adds' && hasOwnLabel(k)) {
        hasNonAddInterrupt = true;
        break;
      }
    }
  }
  const clauses: string[] = [];
  for (let i = 0; i < scanLimit; i += 1) {
    if (!safeBossHasIndex(safeKinds, i)) continue;
    const k = readBossPropStrict(safeKinds, String(i));
    if (k === BOSS_PROP_THREW) continue;
    if (k === 'clear_adds' && hasLivingAdds === false && hasNonAddInterrupt) continue;
    const t = hasOwnLabel(k) ? labels[k] : undefined;
    if (t !== undefined && !clauses.includes(t)) clauses.push(t);
  }
  return clauses.length === 0 ? '打断：按机制反制' : clauses.length === 1 ? `打断：${clauses[0]}` : `任一打断：${clauses.join(' 或 ')}`;
}

export function resolveBossUltimateDisplayName(ultimateId: BossStageUltimateId, phase?: 1 | 2 | 3): string | undefined {
  const id = trimStr(ultimateId);
  if (id.length === 0) return undefined;
  const normPhase: 1 | 2 | 3 | undefined =
    phase !== undefined && Number.isFinite(phase)
      ? (Math.floor(phase) <= 1 ? 1 : Math.floor(phase) >= 3 ? 3 : 2)
      : undefined;
  const catalogEntries: readonly BossPresentationCatalogEntry[] = Object.values(BOSS_PRESENTATION_CATALOG);
  for (let i = 0; i < catalogEntries.length; i += 1) {
    const entry = catalogEntries[i];
    if (entry === undefined) continue;
    if (normPhase !== undefined && entry.phaseUltimates !== undefined) {
      const phasedMap = entry.phaseUltimates[normPhase] ?? (normPhase > 2 ? entry.phaseUltimates[2] : undefined);
      if (phasedMap !== undefined && Object.prototype.hasOwnProperty.call(phasedMap, id)) {
        return phasedMap[id];
      }
    }
    if (Object.prototype.hasOwnProperty.call(entry.ultimates, id)) {
      return entry.ultimates[id];
    }
  }
  return undefined;
}

export function getBossPresentationMeta(
  archetypeId: BossStageArchetypeId | string, phase: 1 | 2 | 3, ultimateId?: BossStageUltimateId, currentElement?: ElementId,
): BossPresentationMeta {
  const e: BossPresentationCatalogEntry =
    typeof archetypeId === 'string' && Object.prototype.hasOwnProperty.call(BOSS_PRESENTATION_CATALOG, archetypeId)
      ? BOSS_PRESENTATION_CATALOG[archetypeId as keyof typeof BOSS_PRESENTATION_CATALOG]
      : FALLBACK_ENTRY;
  const raw = Number.isFinite(phase) ? Math.floor(phase) : 1;
  const p: 1 | 2 | 3 = raw <= 1 ? 1 : raw >= e.maxPhases ? e.maxPhases : 2;
  const uId = trimStr(ultimateId);
  const phasedUltMap = e.phaseUltimates?.[p];
  const phaseFallbackUlt = e.phaseDefaultUltimates?.[p] ?? e.defaultUltimate;
  const ultimateName = uId.length > 0
    ? ((phasedUltMap !== undefined && Object.prototype.hasOwnProperty.call(phasedUltMap, uId)
        ? phasedUltMap[uId]
        : Object.prototype.hasOwnProperty.call(e.ultimates, uId)
          ? e.ultimates[uId]
          : resolveBossUltimateDisplayName(uId, p)) ?? phaseFallbackUlt)
    : phaseFallbackUlt;
  const phaseTitle =
    p === 1 ? e.phaseTitles[1] : p === 3 ? (e.phaseTitles[3] ?? e.phaseTitles[2]) : e.phaseTitles[2];
  return {
    archetypeId: e.archetypeId, floor: e.floor, bossName: e.bossName, bossTitle: e.bossTitle,
    warningSummary: e.warningSummary, entranceSubtitleTag: e.entranceSubtitleTag, defeatTitle: e.defeatTitle,
    phase: p, maxPhases: e.maxPhases,
    phaseTitle, phaseThresholdsBp: e.phaseThresholdsBp,
    ultimateName, elementCounterLabel: currentElement !== undefined ? getElementCounterLabel(currentElement) : null,
  };
}

// --- 3. Static Tokens, Bounded Measure Cache & Draw Primitives ---

const SERIF = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "Microsoft YaHei", serif';
const SANS = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
const MONO = '"JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace';
const FONT_SERIF_12 = `700 12px ${SERIF}`; const FONT_SERIF_14 = `700 14px ${SERIF}`; const FONT_SERIF_22 = `700 22px ${SERIF}`; const FONT_SERIF_24 = `700 24px ${SERIF}`;
const FONT_SANS_12_B = `700 12px ${SANS}`; const FONT_SANS_12_M = `500 12px ${SANS}`;
const FONT_SANS_13_B = `700 13px ${SANS}`; const FONT_SANS_14_B = `700 14px ${SANS}`; const FONT_MONO_12 = `600 12px ${MONO}`;
const ALLY_UNLEASH_SLOTS: readonly Point2D[] = [BATTLE_STAGE_SLOTS.allyFront, BATTLE_STAGE_SLOTS.allyBackSlots[0], BATTLE_STAGE_SLOTS.allyBackSlots[1]];

const PANEL_BG = withAlpha(PALETTE.bgPanel, 0.94); const CHIP_BG = withAlpha(PALETTE.bgIndigo, 0.94);
// R69-B8T (16781 R134 Ugliest #1): Lifted blue-slate pill border surviving 1.5x bilinear scaling over charge strip (#26273B) & Boss HUD panel at >=3.5:1 across all 13 vision models
const CHARGE_PILL_BORDER = '#8CA4D4';
// R69-B8W (16781 R138 09-boss-battle@1080p): Bright cool moonlight-slate target pill border stroked at 2.0px over crimson charge strip (#26273B) so 1.5x bilinear edges stay >=4.6:1 across all 13 vision models
const CHARGE_TARGET_PILL_BORDER = '#BACFF2';
const BANNER_BG = withAlpha(PALETTE.bgAbyss, 0.90); const SHADOW_BG = withAlpha(PALETTE.bgAbyss, 0.72);
// R69-B9N ([R168-3]): Lift Boss shield bar hatch alpha 0.42 -> 0.56 so diagonal CVD stripes clear >= 3.31:1 across all 13 models over PALETTE.jadeBright (#7AD4C8)
const SHIELD_HATCH = withAlpha(PALETTE.inkDeep, 0.56);
const THRESHOLD_PILL_BG = withAlpha(PALETTE.inkDeep, 0.88);
/** Matches DOM `.nc-status-badge--weakness` (`#D8C2FA`) for >= 9.7:1 WCAG AAA + CVD contrast on Boss HUD panel/inkDeep. */
const BOSS_WEAKNESS_TEXT = '#D8C2FA';
const SEAL_INSET = withAlpha(PALETTE.inkDeep, 0.55); const AMBER_INNER = withAlpha(PALETTE.amberPrimary, 0.60);
const CORAL_INNER = withAlpha(PALETTE.dangerCoral, 0.68); const CHARGE_TINT = withAlpha(PALETTE.dangerCoral, 0.10);
const SUMMON_FILL = withAlpha(PALETTE.foeOchre, 0.18); const JADE_GLOW = withAlpha(PALETTE.jadeBright, 0.16);
const WAVE_FILLS: Readonly<Record<ElementId, string>> = {
  metal: withAlpha(ELEMENT_COLORS.metal, 0.24), wood: withAlpha(ELEMENT_COLORS.wood, 0.24),
  water: withAlpha(ELEMENT_COLORS.water, 0.24), fire: withAlpha(ELEMENT_COLORS.fire, 0.24), earth: withAlpha(ELEMENT_COLORS.earth, 0.24),
};
const DASH_EMPTY: number[] = []; const DASH_SUMMON: number[] = [5, 4];
const PHASE_SEAL_BG: readonly [string, string, string] = [PALETTE.amberPrimary, PALETTE.foeOchre, PALETTE.dangerCoral];
const PHASE_SEAL_LABELS_MAX2: readonly [string, string, string] = ['Ⅰ/Ⅱ', 'Ⅱ/Ⅱ', 'Ⅱ/Ⅱ'];
const PHASE_SEAL_LABELS_MAX3: readonly [string, string, string] = ['Ⅰ/Ⅲ', 'Ⅱ/Ⅲ', 'Ⅲ/Ⅲ'];
const OVERFLOW_PLUS_LABELS: readonly string[] = [
  '+0', '+1', '+2', '+3', '+4', '+5', '+6', '+7', '+8',
  '+9', '+10', '+11', '+12', '+13', '+14', '+15', '+16',
];
const PCT_LABELS: readonly string[] = Array.from({ length: 101 }, (_, i) => `${i}%`);
interface CtxWidthCache {
  readonly byFont: Map<string, Map<string, number>>;
  size: number;
}
const MAX_TEXT_WIDTH_CACHE = 256;
let WIDTH_CACHE = new WeakMap<CanvasRenderingContext2D, CtxWidthCache>();

const easeOutCubic = (t: number): number => 1 - (1 - clamp(t, 0, 1)) ** 3;
const envelopeAlpha = (age: number, dur: number, inMs: number, outStart: number): number => {
  if (age < inMs && inMs > 0) return clamp(easeOutCubic(age / inMs), 0, 1);
  if (age <= outStart) return 1;
  const t = clamp((age - outStart) / Math.max(1, dur - outStart), 0, 1);
  return clamp(1 - (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 * 0.5), 0, 1);
};
const hasBasicCanvasContext = (ctx: CanvasRenderingContext2D | null | undefined): ctx is CanvasRenderingContext2D => {
  if (!hasCanvasDrawCtx(ctx)) return false;
  try {
    return typeof ctx.fillText === 'function';
  } catch {
    return false;
  }
};
const hasOverlayCanvasContext = (ctx: CanvasRenderingContext2D | null | undefined): ctx is CanvasRenderingContext2D =>
  hasBasicCanvasContext(ctx) && hasEmblemCtx(ctx);
function readBaseAlpha(ctx: CanvasRenderingContext2D): number {
  try {
    const raw = ctx.globalAlpha;
    return typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, 0, 1) : 1;
  } catch {
    return 1;
  }
}

function writeBaseAlphaSafe(ctx: CanvasRenderingContext2D, alpha: number): void {
  try {
    ctx.globalAlpha = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
  } catch {
    // Degrade cleanly on read-only/restricted Canvas2D mock contexts without leaking ctx.save().
  }
}

const setDash = (ctx: CanvasRenderingContext2D, segs: number[]): void => {
  try {
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash(segs);
    }
  } catch {
    /* degrade cleanly on minimal/strict mocks */
  }
};
const setFontSafe = (ctx: CanvasRenderingContext2D, font: string): boolean => {
  try {
    ctx.font = font;
    return true;
  } catch {
    /* degrade cleanly on read-only/minimal mock contexts */
    return false;
  }
};
const paint = (ctx: CanvasRenderingContext2D, fill: string | null, stroke?: string | null, lw = 1): void => {
  if (fill !== null) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke !== undefined && stroke !== null) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
};
const BATTLE_BANNER_BOTTOM_RESERVE_COMPACT = 252;
const BATTLE_BANNER_BOTTOM_RESERVE_DESKTOP = 280;
const BATTLE_BANNER_BOTTOM_RESERVE_TALL = 356;
const resolveBattleBannerBottomY = (h: number): number => {
  const reserve =
    h <= 680
      ? BATTLE_BANNER_BOTTOM_RESERVE_COMPACT
      : h <= 780
        ? BATTLE_BANNER_BOTTOM_RESERVE_DESKTOP
        : BATTLE_BANNER_BOTTOM_RESERVE_TALL;
  return h - reserve;
};
const clampCenter = (pos: number, half: number, limit: number): number =>
  clamp(pos, VIEWPORT.safePadding + half, Math.max(VIEWPORT.safePadding + half, limit - VIEWPORT.safePadding - half));
const clampBannerCenterY = (pos: number, halfH: number, minTopY: number, maxBotY: number): number => {
  const hardMinCy = BOSS_HUD_SAFE_TOP_Y + halfH;
  const hardMaxCy = Math.max(hardMinCy, maxBotY - halfH);
  const effMinCy = clamp(minTopY + halfH, hardMinCy, hardMaxCy);
  return clamp(pos, effMinCy, hardMaxCy);
};
const resolveBannerSafeBottomY = (h: number, halfH: number): number =>
  Math.max(BOSS_HUD_SAFE_TOP_Y + halfH * 2, resolveBattleBannerBottomY(h));

const MAX_BOSS_TEXT_CACHE_LEN = 128;

function measurePx(ctx: CanvasRenderingContext2D, font: string, text: string, fontPx: number): number {
  if (text.length === 0) return 0;
  const cacheableText = text.length <= MAX_BOSS_TEXT_CACHE_LEN;
  // Core [R159-1][P1]: Cap string length BEFORE ctx.measureText & fallback loop so oversized strings never DoS 60Hz frames.
  const measureTextStr = cacheableText ? text : text.slice(0, MAX_BOSS_TEXT_CACHE_LEN);
  let cache = cacheableText ? WIDTH_CACHE.get(ctx) : undefined;
  if (cache !== undefined) {
    const fontMap = cache.byFont.get(font);
    if (fontMap !== undefined) {
      const hit = fontMap.get(measureTextStr);
      if (hit !== undefined) {
        if (cache.size >= 128) {
          fontMap.delete(measureTextStr);
          fontMap.set(measureTextStr, hit);
          cache.byFont.delete(font);
          cache.byFont.set(font, fontMap);
        }
        return hit;
      }
    }
  }
  let width = -1;
  let measureTextFn: ((text: string) => TextMetrics) | null = null;
  try {
    measureTextFn = typeof ctx.measureText === 'function' ? ctx.measureText : null;
  } catch {
    measureTextFn = null;
  }
  if (measureTextFn !== null) {
    let fontReady = setFontSafe(ctx, font);
    if (!fontReady) {
      try {
        fontReady = ctx.font === font;
      } catch {
        fontReady = false;
      }
    }
    if (fontReady) {
      try {
        const m = measureTextFn.call(ctx, measureTextStr) as { readonly width?: unknown } | null | undefined;
        if (m != null && typeof m.width === 'number' && Number.isFinite(m.width) && m.width > 0) {
          width = m.width;
        }
      } catch {
        width = -1;
      }
    }
  }
  if (width < 0) {
    let u = 0; for (let i = 0; i < measureTextStr.length; i += 1) u += measureTextStr.charCodeAt(i) > 0x2e7f ? 1 : 0.62;
    return Math.ceil(u * Math.max(VIEWPORT.minFontPx, fontPx));
  }
  const ceiled = Math.ceil(width);
  if (!cacheableText) {
    return ceiled;
  }
  if (cache === undefined) {
    cache = { byFont: new Map(), size: 0 };
    WIDTH_CACHE.set(ctx, cache);
  } else if (cache.size >= MAX_TEXT_WIDTH_CACHE) {
    for (const [evictFont, evictMap] of cache.byFont) {
      const oldest = evictMap.keys().next().value;
      if (oldest !== undefined) {
        evictMap.delete(oldest);
        cache.size -= 1;
        if (evictMap.size === 0) cache.byFont.delete(evictFont);
        break;
      }
    }
  }
  let targetMap = cache.byFont.get(font);
  if (targetMap === undefined) {
    targetMap = new Map();
    cache.byFont.set(font, targetMap);
  }
  if (!targetMap.has(text)) {
    cache.size += 1;
  }
  targetMap.set(text, ceiled);
  return ceiled;
}

function traceChamfer(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const c = clamp(r, 0, Math.min(w * 0.25, h * 0.45));
  ctx.beginPath();
  ctx.moveTo(x + c, y); ctx.lineTo(x + w - c, y); ctx.lineTo(x + w, y + c); ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h); ctx.lineTo(x + c, y + h); ctx.lineTo(x, y + h - c); ctx.lineTo(x, y + c);
  ctx.closePath();
}
function traceDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, hw: number, hh: number): void {
  ctx.beginPath(); ctx.moveTo(cx, cy - hh); ctx.lineTo(cx + hw, cy); ctx.lineTo(cx, cy + hh); ctx.lineTo(cx - hw, cy); ctx.closePath();
}
function drawText(ctx: CanvasRenderingContext2D, font: string, text: string, x: number, y: number, fill: string, align: CanvasTextAlign, sw: number, maxW?: number): void {
  if (text.length === 0) return;
  setFontSafe(ctx, font); ctx.textAlign = align; ctx.textBaseline = 'middle';
  const bounded = maxW !== undefined && Number.isFinite(maxW) && maxW > 0;
  if (sw > 0) {
    try {
      const strokeTextFn = ctx.strokeText;
      if (typeof strokeTextFn === 'function') {
        ctx.strokeStyle = PALETTE.inkDeep; ctx.lineWidth = sw; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.miterLimit = 2;
        if (bounded) strokeTextFn.call(ctx, text, x, y, maxW); else strokeTextFn.call(ctx, text, x, y);
      }
    } catch {
      // Ignore throwing strokeText getter/implementation on hostile ctx
    }
  }
  try {
    const fillTextFn = ctx.fillText;
    if (typeof fillTextFn === 'function') {
      ctx.fillStyle = fill;
      if (bounded) fillTextFn.call(ctx, text, x, y, maxW); else fillTextFn.call(ctx, text, x, y);
    }
  } catch {
    // Ignore throwing fillText getter/implementation on hostile ctx
  }
}
function computeCardBoxWidth(
  ctx: CanvasRenderingContext2D,
  viewportWidth: number,
  minW: number,
  head: string,
  headFont: string,
  headPx: number,
  sub: string,
  hasSeal: boolean,
  thirdText: string,
  peakScale = 1,
): number {
  const hasSub = sub.length > 0;
  const has3 = thirdText.length > 0;
  const safeScale = Number.isFinite(peakScale) && peakScale > 1 ? peakScale : 1;
  const maxW = safeScale > 1
    ? Math.max(220, Math.floor((viewportWidth - VIEWPORT.safePadding * 2 - 24) / safeScale))
    : Math.max(220, viewportWidth - VIEWPORT.safePadding * 2 - 24);
  const subFont = hasSeal ? FONT_SANS_14_B : FONT_SANS_13_B;
  const subPx = hasSeal ? 14 : 13;
  const contentW = Math.max(
    measurePx(ctx, headFont, head, headPx),
    hasSub ? measurePx(ctx, subFont, sub, subPx) : 0,
    has3 ? measurePx(ctx, FONT_SANS_14_B, thirdText, 14) : 0,
  );
  return clamp(contentW + (hasSeal ? 108 : has3 ? 92 : 64), Math.min(minW, maxW), maxW);
}

function computeCardBoxHeight(hasSub: boolean, has3: boolean, hasSeal: boolean): number {
  return hasSub && has3 ? 102 : hasSub || has3 ? (hasSeal ? 78 : 66) : 52;
}

function drawPill(
  ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number,
  bg: string, border: string | null, text: string, fg: string, font: string, halo: boolean, dashed = false, strokeWidth = 1.5,
): void {
  traceChamfer(ctx, x, y, w, h, 2);
  paint(ctx, bg, null);
  if (border !== null) {
    // Pixel-align 1px chamfer border (+0.5px inset) so Canvas2D does not 50%-smear
    // borderStrong (#657BA8, 3.81:1 on #182036) into #3E4D6F (1.92:1).
    const finiteBox = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h);
    const rx0 = finiteBox ? Math.round(x) : x;
    const ry0 = finiteBox ? Math.round(y) : y;
    const rw = finiteBox ? Math.max(0, Math.round(x + w) - rx0 - 1) : w;
    const rh = finiteBox ? Math.max(0, Math.round(y + h) - ry0 - 1) : h;
    if (!finiteBox || (rw > 0 && rh > 0)) {
      traceChamfer(ctx, finiteBox ? rx0 + 0.5 : x, finiteBox ? ry0 + 0.5 : y, rw, rh, 2);
      // R69-B8T (16781 R134 Ugliest #1): Stroke at >=1.5px on .5 centers (2.5px for contract-locked borderStrong pills) so 1920x1080 1.5x bilinear scaling retains >=3.0:1..>=3.5:1 across all 13 vision models
      const safeStrokeWidth = Number.isFinite(strokeWidth) && strokeWidth > 0 ? strokeWidth : 1.5;
      if (dashed) {
        setDash(ctx, DASH_SUMMON);
        try {
          paint(ctx, null, border, safeStrokeWidth);
        } finally {
          setDash(ctx, DASH_EMPTY);
        }
      } else {
        paint(ctx, null, border, safeStrokeWidth);
      }
    }
  }
  drawText(ctx, font, text, x + w * 0.5, y + h * 0.5 + 0.5, fg, 'center', halo ? 1.8 : 0, Math.max(8, w - 6));
}
function drawShieldBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, dividerW: number): void {
  if (!(w > 0 && h > 0)) return;
  ctx.save();
  try {
    try {
      if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
      }
    } catch {
      // Ignore throwing rect/clip getter on hostile ctx
    }
    ctx.fillStyle = PALETTE.jadeBright; ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = SHIELD_HATCH; ctx.lineWidth = 2; ctx.beginPath();
    for (let d = -h; d < w; d += 6) { ctx.moveTo(x + d, y); ctx.lineTo(x + d + h, y + h); }
    ctx.stroke();
    const capW = w - dividerW;
    if (capW > 0 && h >= 4) {
      ctx.fillStyle = PALETTE.jadeBright;
      ctx.fillRect(x + dividerW, y + 1, capW, 1);
      ctx.fillRect(x + dividerW, y + h - 2, capW, 1);
    }
    if (dividerW > 0) { ctx.fillStyle = PALETTE.inkDeep; ctx.fillRect(x, y, dividerW, h); }
  } finally { ctx.restore(); }
}

const MAX_BOSS_STATUSES = 32;
const MAX_BOSS_PHASE_THRESHOLDS = 16;

function safeBoundedLength(arr: readonly unknown[], cap: number): number {
  try {
    const rawLen = arr.length;
    return typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
      ? Math.min(cap, Math.floor(rawLen))
      : 0;
  } catch {
    return 0;
  }
}

const THRESHOLD_LABEL_SPANS = new Float64Array(8);
const STATUS_DRAW_WIDTHS = new Int32Array(3);
const STATUS_DRAW_IDS: string[] = ['', '', ''];
const STATUS_DRAW_BASE_LABELS: string[] = ['', '', ''];
const STATUS_DRAW_STACKS = new Float64Array(3);
const STATUS_DRAW_LABELS: string[] = ['', '', ''];
const STATUS_DRAW_TONES: string[] = ['', '', ''];
const STATUS_DRAW_DEBUFF = new Uint8Array(3);
const STATUS_SNAP_IDS: string[] = [];
const STATUS_SNAP_LABELS: string[] = [];
const STATUS_SNAP_STACKS: number[] = [];
const STATUS_SNAP_PRIORITY: number[] = [];

function clearBossStatusSnapScratch(): void {
  STATUS_SNAP_IDS.length = 0;
  STATUS_SNAP_LABELS.length = 0;
  STATUS_SNAP_STACKS.length = 0;
  STATUS_SNAP_PRIORITY.length = 0;
}

function clearBossStatusDrawScratch(): void {
  for (let i = 0; i < STATUS_DRAW_IDS.length; i += 1) {
    STATUS_DRAW_IDS[i] = '';
    STATUS_DRAW_BASE_LABELS[i] = '';
    STATUS_DRAW_LABELS[i] = '';
    STATUS_DRAW_TONES[i] = '';
    STATUS_DRAW_STACKS[i] = 0;
    STATUS_DRAW_WIDTHS[i] = 0;
    STATUS_DRAW_DEBUFF[i] = 0;
  }
}

function resolveStatusPillLabelFromRaw(rawLabel: unknown, normalizedId: string): string {
  const explicit = trimStr(rawLabel);
  if (explicit.length > 0) return explicit;
  switch (normalizedId) {
    case 'vulnerable': return '易伤';
    case 'charge_lock': return '封能';
    case 'corrode': return '蚀';
    case 'seal': return '印';
    case 'echo': return '鸣';
    case 'pending_echo': return '余响';
    case 'ember': return '烬';
    case 'weakness': return '虚弱';
    default: return normalizedId;
  }
}

function resolveStatusPillTone(statusId: string): string {
  switch (statusId) {
    case 'vulnerable': return PALETTE.dangerCoral;
    case 'charge_lock': return PALETTE.weaknessViolet;
    case 'corrode': return CLAN_COLORS.corrode;
    case 'seal': return CLAN_COLORS.seal;
    case 'echo':
    case 'pending_echo': return CLAN_COLORS.echo;
    case 'ember': return CLAN_COLORS.ember;
    case 'weakness': return PALETTE.weaknessViolet;
    default: return PALETTE.amberBright;
  }
}

function isDebuffStatusId(statusId: string): boolean {
  switch (statusId) {
    case 'vulnerable':
    case 'charge_lock':
    case 'corrode':
    case 'seal':
      return true;
    default:
      return false;
  }
}
const SHIELD_REM_RE = /击破护盾\s*[（(]余/;
const CHARGE_MIN_HEADLINE_RESERVE = 120;
const CHARGE_MIN_TEXT_SCALE = 0.78;

interface TruncCacheEntry {
  font: string;
  src: string;
  maxW: number;
  text: string;
  width: number;
}
let TRUNC_CACHE = new WeakMap<CanvasRenderingContext2D, TruncCacheEntry>();
let PREWARMED_CTX = new WeakSet<CanvasRenderingContext2D>();
let METRICS_PREWARMED_CTX = new WeakSet<CanvasRenderingContext2D>();
const EMPTY_TRUNC: { readonly text: string; readonly width: number } = { text: '', width: 0 };

function truncateToWidthCached(
  ctx: CanvasRenderingContext2D,
  font: string,
  text: string,
  fontPx: number,
  maxW: number,
): { readonly text: string; readonly width: number } {
  if (!Number.isFinite(maxW) || maxW <= 0 || text.length === 0) return EMPTY_TRUNC;
  const limit = Math.floor(maxW);
  if (limit <= 0) return EMPTY_TRUNC;
  const cacheableText = text.length <= MAX_BOSS_TEXT_CACHE_LEN;
  let entry = cacheableText ? TRUNC_CACHE.get(ctx) : undefined;
  if (entry !== undefined && entry.font === font && entry.src === text && entry.maxW === limit) {
    return entry;
  }
  const ellipsis = '…';
  const ellW = measurePx(ctx, font, ellipsis, fontPx);
  let bestText = '';
  let bestW = 0;
  if (ellW <= limit) {
    bestText = ellipsis;
    bestW = ellW;
    // Cap binary search prefix on oversized inputs so O(log N) never allocates huge slices.
    let lo = 0;
    let hi = Math.min(text.length - 1, MAX_BOSS_TEXT_CACHE_LEN * 2);
    while (lo <= hi) {
      const origMid = (lo + hi) >> 1;
      let end = origMid;
      if (end > 0) {
        const code = text.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) end -= 1;
      }
      const cand = `${text.slice(0, end)}${ellipsis}`;
      const cw = measurePx(ctx, font, cand, fontPx);
      if (cw <= limit) {
        bestText = cand;
        bestW = cw;
        lo = origMid + 1;
      } else {
        hi = origMid - 1;
      }
    }
  }
  if (!cacheableText) {
    return { text: bestText, width: bestW };
  }
  if (entry === undefined) {
    entry = { font, src: text, maxW: limit, text: bestText, width: bestW };
    TRUNC_CACHE.set(ctx, entry);
  } else {
    entry.font = font; entry.src = text; entry.maxW = limit; entry.text = bestText; entry.width = bestW;
  }
  return entry;
}

/**
 * Evicts per-context Canvas2D boss-stage text measurement and truncation caches
 * (`WIDTH_CACHE` and `TRUNC_CACHE`) on `contextrestored`, warmup canvas release,
 * or scene teardown.
 *
 * Passing `null` or `undefined` performs a global reset across all contexts; passing a specific
 * `CanvasRenderingContext2D` evicts only that context while preserving sibling contexts.
 */
export function releaseBossStageContextCaches(ctx?: CanvasRenderingContext2D | null): void {
  if (ctx === undefined || ctx === null) {
    WIDTH_CACHE = new WeakMap<CanvasRenderingContext2D, CtxWidthCache>();
    TRUNC_CACHE = new WeakMap<CanvasRenderingContext2D, TruncCacheEntry>();
    PREWARMED_CTX = new WeakSet<CanvasRenderingContext2D>();
    METRICS_PREWARMED_CTX = new WeakSet<CanvasRenderingContext2D>();
    clearBossStatusSnapScratch();
    clearBossStatusDrawScratch();
    resetBossStrCache();
    return;
  }
  if (typeof ctx !== 'object' && typeof ctx !== 'function') {
    return;
  }
  clearBossStatusSnapScratch();
  resetBossStrCache();
  try {
    const widthCache = WIDTH_CACHE.get(ctx);
    if (widthCache !== undefined) {
      for (const fontMap of widthCache.byFont.values()) {
        fontMap.clear();
      }
      widthCache.byFont.clear();
      widthCache.size = 0;
    }
    WIDTH_CACHE.delete(ctx);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakMap keys.
  }
  try {
    TRUNC_CACHE.delete(ctx);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakMap keys.
  }
  try {
    PREWARMED_CTX.delete(ctx);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakSet keys.
  }
  try {
    METRICS_PREWARMED_CTX.delete(ctx);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakSet keys.
  }
}

const strCache = {
  hp: -1, maxHp: -1, shield: -1, weak: -1, host: -1, enrage: -1, title: '', name: '', sel: false,
  rawPh: null as string | null, rawIn: null as string | null, hpT: '', shT: '', wkT: '', hsT: '', enT: '', nmL: '', phT: '', inT: '',
  ultName: '', rem: -1, pow: -1, powTgtRow: '', chgL: '', chgCompactL: '', chgShortL: '', rawTgt: null as string | null, tgtT: '',
  rawInt: null as string | null, intShield: -1, intHasAdds: true, intT: '打断：按机制反制', intCompactT: '打断：按机制反制', intUltraCompactT: '打断：按机制反制',
  entArch: null as string | null, entTag: '', entWarn: '',
};

function resetBossStrCache(): void {
  strCache.hp = -1;
  strCache.maxHp = -1;
  strCache.shield = -1;
  strCache.weak = -1;
  strCache.host = -1;
  strCache.enrage = -1;
  strCache.title = '';
  strCache.name = '';
  strCache.sel = false;
  strCache.rawPh = null;
  strCache.rawIn = null;
  strCache.hpT = '';
  strCache.shT = '';
  strCache.wkT = '';
  strCache.hsT = '';
  strCache.enT = '';
  strCache.nmL = '';
  strCache.phT = '';
  strCache.inT = '';
  strCache.ultName = '';
  strCache.rem = -1;
  strCache.pow = -1;
  strCache.powTgtRow = '';
  strCache.chgL = '';
  strCache.chgCompactL = '';
  strCache.chgShortL = '';
  strCache.rawTgt = null;
  strCache.tgtT = '';
  strCache.rawInt = null;
  strCache.intShield = -1;
  strCache.intHasAdds = true;
  strCache.intT = '打断：按机制反制';
  strCache.intCompactT = '打断：按机制反制';
  strCache.intUltraCompactT = '打断：按机制反制';
  strCache.entArch = null;
  strCache.entTag = '';
  strCache.entWarn = '';
}

const COMPACT_ALREADY_WEAK_RE = /蓄力期再施弱即破[(（]已有(\d+)层[)）]/g;
const ULTRA_COMPACT_ALREADY_WEAK_RE = /(?:蓄力期)?再施弱(?:即破|触发)[(（](?:已有\d+层|已\d+\/\d+)[)）]/g;
// R69-B9K ([R165-2]): Cap boss interrupt labels <= 256 chars before caching/compaction & eliminate O(N^2) /\s*或\s*/ backtracking
const MAX_BOSS_INTERRUPT_LABEL_LEN = 256;

function boundInterruptLabel(raw: string): string {
  return raw.length > MAX_BOSS_INTERRUPT_LABEL_LEN
    ? raw.slice(0, MAX_BOSS_INTERRUPT_LABEL_LEN)
    : raw;
}

function compactMultiRouteInterruptLabel(label: string): string {
  const bounded = boundInterruptLabel(label);
  if (!bounded.includes(' 或 ')) return bounded;
  const shortened = bounded
    .replace(/^任一打断：/, '任一断：')
    .replace(/击破护盾\s*[（(]余\s*(\d+)[）)]/g, '破盾($1)')
    .replace(/击破护盾/g, '破盾')
    .replace(/([金木水火土])行命中/g, '$1克')
    .replace(/命中/g, '克')
    .replace(/施加封能/g, '封能')
    .replace(COMPACT_ALREADY_WEAK_RE, '再施弱即破(已有$1层)')
    .replace(/施弱至/g, '弱')
    .replace(/清除护卫/g, '清卫')
    .replace(/清护卫/g, '清卫');
  const parts = shortened.split('或');
  for (let i = 0; i < parts.length; i += 1) {
    parts[i] = parts[i]!.trim();
  }
  return parts.join('/');
}

function stripDeadClearAddsClause(label: string): string {
  if (!label.includes('清除护卫')) return label;
  let stripped = label.replace('清除护卫 或 ', '').replace(' 或 清除护卫', '');
  if (stripped === label) return label;
  if (stripped.startsWith('任一打断：') && !stripped.includes(' 或 ')) {
    stripped = `打断：${stripped.slice(5)}`;
  }
  return stripped;
}

function isSafeBossRecord(val: unknown): val is Record<string, unknown> {
  if (val == null || typeof val !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(val);
  } catch {
    return false;
  }
}

function isSafeBossArray(val: unknown): val is readonly unknown[] {
  if (val == null || typeof val !== 'object') {
    return false;
  }
  try {
    return Array.isArray(val);
  } catch {
    return false;
  }
}

function safeBossHasIndex(arr: readonly unknown[], idx: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, idx);
  } catch {
    return false;
  }
}

const BOSS_PROP_THREW = Symbol('BOSS_PROP_THREW');

function readBossPropStrict(obj: unknown, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return BOSS_PROP_THREW;
  }
}

function safeBossProp<T>(obj: unknown, key: string, fallback: T): T {
  const val = readBossPropStrict(obj, key);
  return val === BOSS_PROP_THREW ? fallback : (val as T);
}

// --- 4. Boss HUD Bar & Charge Strip (`drawBossHudBar`) ---

export function drawBossHudBar(
  ctx: CanvasRenderingContext2D, view: BossStageHudView, timeSec: number, reducedMotion: boolean, viewportWidth: number = VIEWPORT.width,
  trail?: BossHudHpTrail,
): void {
  if (
    !hasBasicCanvasContext(ctx) ||
    !isSafeBossRecord(view)
  ) {
    return;
  }
  const probedHp = readBossPropStrict(view, 'hp');
  if (probedHp === BOSS_PROP_THREW) {
    return;
  }
  const safeTime = Number.isFinite(timeSec) ? timeSec : 0;
  const layout = computeBossHudLayoutInto(viewportWidth, HUD_LAYOUT_SCRATCH);
  const rawMaxHp = nonNegInt(safeBossProp<number>(view, 'maxHp', 0), 0);
  const maxHp = Math.max(1, rawMaxHp || 1);
  const hp = clamp(nonNegInt(probedHp as number, 0), 0, maxHp);
  const resolvedOutcome = safeBossProp<BossStageHudView['resolvedOutcome']>(view, 'resolvedOutcome', undefined);
  const isResolved = hp <= 0 || resolvedOutcome !== undefined;
  const isPacted = resolvedOutcome === 'pacted';
  const resolvedBadgeText = isPacted ? '已结契' : '已伏诛';
  const displayHp = isResolved ? 0 : hp;
  const shield = isResolved ? 0 : nonNegInt(safeBossProp<number>(view, 'shield', 0), 0);
  const weak = isResolved ? 0 : nonNegInt(safeBossProp<number>(view, 'weakness', 0), 0);
  const enrage = isResolved ? 0 : nonNegInt(safeBossProp<number>(view, 'enrageStacks', 0), 0);
  const host = nonNegInt(safeBossProp<number>(view, 'effectiveHostility', 0), 0);
  const maxPh: 2 | 3 = safeBossProp<unknown>(view, 'maxPhases', 2) === 3 ? 3 : 2;
  const rawPhaseVal = safeBossProp<unknown>(view, 'phase', 1);
  const rawPh = typeof rawPhaseVal === 'number' && Number.isFinite(rawPhaseVal) ? Math.floor(rawPhaseVal) : 1;
  const phase: 1 | 2 | 3 = rawPh <= 1 ? 1 : rawPh >= maxPh ? maxPh : 2;
  const isPhase3Climax = !isResolved && phase === 3;
  const sel = !isResolved && safeBossProp<unknown>(view, 'isSelectedTarget', false) === true;
  const hasLivingAdds = safeBossProp<unknown>(view, 'hasLivingAdds', true) !== false;
  const rawChargeCandidate = safeBossProp<unknown>(view, 'charge', null);
  const rawCharge = isSafeBossRecord(rawChargeCandidate)
    ? (rawChargeCandidate as unknown as BossStageChargeView)
    : null;
  const hasCharge = !isResolved && rawCharge !== null;
  const alert = !isResolved && (hasCharge || enrage > 0 || isPhase3Climax);
  const { x, y, width: w, barHeight: h } = layout;

  if (strCache.hp !== displayHp || strCache.maxHp !== maxHp) { strCache.hp = displayHp; strCache.maxHp = maxHp; strCache.hpT = `气血 ${displayHp}/${maxHp}`; }
  if (strCache.shield !== shield) { strCache.shield = shield; strCache.shT = shield > 0 ? `盾 +${shield}` : ''; }
  if (strCache.weak !== weak) { strCache.weak = weak; strCache.wkT = weak > 0 ? `虚弱 ${weak}/5` : ''; }
  if (strCache.host !== host) { strCache.host = host; strCache.hsT = `敌意 ${host}`; }
  if (strCache.enrage !== enrage) { strCache.enrage = enrage; strCache.enT = enrage > 0 ? `激怒×${enrage}` : ''; }
  const rawBossTitle = safeBossProp<string>(view, 'bossTitle', '');
  const rawBossName = safeBossProp<string>(view, 'bossName', '');
  if (strCache.title !== rawBossTitle || strCache.name !== rawBossName || strCache.sel !== sel) {
    strCache.title = rawBossTitle; strCache.name = rawBossName; strCache.sel = sel;
    const t = trimStr(rawBossTitle); const n = trimStr(rawBossName);
    const baseName = t.length > 0 && n.length > 0 && t !== n && !t.includes(n) ? `${t} · ${n}` : t || n;
    strCache.nmL = sel && baseName.length > 0 ? `◎ ${baseName}` : baseName;
  }
  const rawPhaseTitle = safeBossProp<string>(view, 'phaseTitle', '');
  if (strCache.rawPh !== rawPhaseTitle) { strCache.rawPh = rawPhaseTitle; strCache.phT = trimStr(rawPhaseTitle); }
  const rawIntentSummary = safeBossProp<string | null>(view, 'intentSummary', null);
  if (strCache.rawIn !== rawIntentSummary) { strCache.rawIn = rawIntentSummary; strCache.inT = trimStr(rawIntentSummary); }

  ctx.save();
  try {
    setDash(ctx, DASH_EMPTY);
    traceChamfer(ctx, x, y, w, h, 4); ctx.lineJoin = 'miter';
    const outerStroke = isResolved
      ? (isPacted ? PALETTE.jadeBright : CHARGE_PILL_BORDER)
      : isPhase3Climax ? PALETTE.dangerCoral : alert ? PALETTE.amberPrimary : CHARGE_PILL_BORDER;
    paint(ctx, PANEL_BG, null);
    traceChamfer(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
    paint(ctx, null, outerStroke, isPhase3Climax ? 2.0 : 1.5);
    ctx.strokeStyle = isResolved ? PALETTE.borderSubtle : isPhase3Climax ? PALETTE.amberBright : alert ? CORAL_INNER : AMBER_INNER;
    ctx.lineWidth = 1; ctx.strokeRect(x + 2.5, y + 2.5, w - 5, h - 5);
    ctx.fillStyle = isResolved ? (isPacted ? PALETTE.jadeBright : PALETTE.textMuted) : alert ? PALETTE.dangerCoral : PALETTE.amberPrimary;
    ctx.fillRect(x + 1, y + 1, 3, h - 2);
    if (isPhase3Climax) {
      ctx.fillStyle = PALETTE.amberBright;
      ctx.fillRect(x + 1, y + 1, 3, 7);
      ctx.fillRect(x + 1, y + h - 8, 3, 7);
    }

    const sealX = x + 9; const sealY = y + Math.round((h - PHASE_SEAL_SIZE) * 0.5);
    traceChamfer(ctx, sealX, sealY, PHASE_SEAL_SIZE, PHASE_SEAL_SIZE, 4);
    const sealFill = isResolved ? (isPacted ? PALETTE.jadeDark : PALETTE.inkWash) : (PHASE_SEAL_BG[phase - 1] ?? PALETTE.amberPrimary);
    const sealStroke = isResolved ? (isPacted ? PALETTE.jadeBright : CHARGE_PILL_BORDER) : (isPhase3Climax ? PALETTE.amberBright : null);
    paint(ctx, sealFill, null);
    if (sealStroke !== null) {
      traceChamfer(ctx, sealX + 0.5, sealY + 0.5, PHASE_SEAL_SIZE - 1, PHASE_SEAL_SIZE - 1, 4);
      paint(ctx, null, sealStroke, 1.5);
    }
    ctx.strokeStyle = isResolved ? PALETTE.borderSubtle : isPhase3Climax ? PALETTE.amberBright : SEAL_INSET; ctx.lineWidth = 1; ctx.strokeRect(sealX + 3, sealY + 3, PHASE_SEAL_SIZE - 6, PHASE_SEAL_SIZE - 6);
    const phaseSealText = (maxPh === 3 ? PHASE_SEAL_LABELS_MAX3 : PHASE_SEAL_LABELS_MAX2)[phase - 1] ?? 'Ⅰ/Ⅱ';
    drawText(ctx, FONT_SERIF_12, phaseSealText, sealX + PHASE_SEAL_SIZE * 0.5, sealY + PHASE_SEAL_SIZE * 0.5 + 0.5, isResolved ? (isPacted ? PALETTE.jadeBright : PALETTE.textSecondary) : PALETTE.textOnAmber, 'center', 0, PHASE_SEAL_SIZE - 4);

    const row1Y = y + 16; const leftBase = x + 56; const contentRight = x + w - 12;
    const rawElement = safeBossProp<BossStageHudView['element']>(view, 'element', 'water');
    const safeHudEl = normalizeElement(rawElement, 'water');
    if (hasEmblemCtx(ctx)) {
      const rawClan = safeBossProp<BossStageHudView['clan']>(view, 'clan', 'corrode');
      drawClanEmblem(ctx, normalizeClan(rawClan, 'corrode'), leftBase + 8, row1Y, 16);
      drawElementEmblem(ctx, safeHudEl, leftBase + 30, row1Y, 18);
    }
    drawText(ctx, FONT_SANS_12_B, safeElementLabel(rawElement, '水'), leftBase + 43, row1Y + 0.5, isResolved ? PALETTE.textSecondary : safeElementColor(rawElement, PALETTE.textPrimary), 'left', 2.0, 18);

    let leftX = leftBase + 62; let rightX = contentRight;
    const counterTag = isResolved ? '' : getElementCounterLabel(rawElement);
    const counterW = isResolved ? 0 : measurePx(ctx, FONT_SANS_12_B, counterTag, 12) + 12;
    const nmW = strCache.nmL.length > 0 ? measurePx(ctx, FONT_SERIF_14, strCache.nmL, 14) : 0;
    const phW = strCache.phT.length > 0 ? measurePx(ctx, FONT_SANS_12_M, strCache.phT, 12) : 0;
    const hasRegularIntent = !isResolved && !hasCharge && strCache.inT.length > 0;
    const idealIntentW = hasRegularIntent
      ? Math.min(168, Math.max(52, measurePx(ctx, FONT_SANS_12_M, strCache.inT, 12) + 14))
      : 0;
    const minIntentW = hasRegularIntent ? Math.min(idealIntentW, 84) : 0;
    const minLeftFloor = nmW > 0 ? Math.min(nmW, 72) : 0;
    if (!isResolved) {
      if (enrage > 0) {
        const cw = Math.min(72, measurePx(ctx, FONT_SANS_12_B, strCache.enT, 12) + 12);
        drawPill(ctx, rightX - cw, row1Y - 9, cw, 18, PALETTE.dangerCoral, null, strCache.enT, PALETTE.textOnAmber, FONT_SANS_12_B, false); rightX -= cw + 6;
      }
      let statusOverflowed = false;
      const rawStatuses = safeBossProp<unknown>(view, 'statuses', null);
      const statusLimit = isSafeBossArray(rawStatuses)
        ? safeBoundedLength(rawStatuses, MAX_BOSS_STATUSES)
        : 0;
      if (statusLimit > 0 && isSafeBossArray(rawStatuses)) {
        const baseLeftReserve = Math.min(184, Math.max(132, Math.min(nmW, 148) + (phW > 0 ? Math.min(phW, 48) + 6 : 0)));
        const narrowCap = Math.floor(Math.max(0, contentRight - leftX - counterW) * 0.62);
        const minStatusLeft = hasRegularIntent
          ? leftX + counterW + 12 + minIntentW + minLeftFloor + 5
          : leftX + counterW + Math.min(baseLeftReserve, narrowCap);
        let validCount = 0;
        let candCount = 0;
        try {
          let snapCount = 0;
          for (let i = 0; i < statusLimit; i += 1) {
            if (!safeBossHasIndex(rawStatuses, i)) continue;
            const st = safeBossProp<unknown>(rawStatuses, String(i), null);
            if (!isSafeBossRecord(st)) continue;
            const stObj = st as unknown as NonNullable<BossStageHudView['statuses']>[number];
            let rawStacks: unknown;
            try {
              rawStacks = stObj.stacks;
            } catch (err) {
              // R69-B9E ([R159-2]): Fail closed if st was revoked mid-read; rethrow live throwing getters to preserve AUD-12A-4 finally cleanup contract
              if (!isSafeBossRecord(st)) continue;
              throw err;
            }
            if (typeof rawStacks !== 'number' || !Number.isFinite(rawStacks)) continue;
            const stacks = Math.floor(rawStacks);
            if (stacks <= 0) continue;
            const id = trimStr(safeBossProp<string | undefined>(stObj, 'id', ''), 64);
            const label = resolveStatusPillLabelFromRaw(
              safeBossProp<string | undefined>(stObj, 'label', undefined),
              id,
            );
            if (label.length === 0) continue;
            STATUS_SNAP_IDS[snapCount] = id;
            STATUS_SNAP_LABELS[snapCount] = label;
            STATUS_SNAP_STACKS[snapCount] = stacks;
            STATUS_SNAP_PRIORITY[snapCount] = id === 'vulnerable' || id === 'charge_lock' ? 1 : 0;
            snapCount += 1;
          }
          for (let pass = 0; pass < 2; pass += 1) {
            const wantPriority = pass === 0 ? 1 : 0;
            for (let i = 0; i < snapCount; i += 1) {
              if (STATUS_SNAP_PRIORITY[i] !== wantPriority) continue;
              const id = STATUS_SNAP_IDS[i]!;
              const label = STATUS_SNAP_LABELS[i]!;
              const stacks = STATUS_SNAP_STACKS[i]!;
              if (candCount < 3) {
                let text: string;
                if (
                  STATUS_DRAW_BASE_LABELS[candCount] === label &&
                  STATUS_DRAW_STACKS[candCount] === stacks &&
                  STATUS_DRAW_LABELS[candCount]!.length > 0
                ) {
                  text = STATUS_DRAW_LABELS[candCount]!;
                } else {
                  text = `${label}×${stacks}`;
                  STATUS_DRAW_BASE_LABELS[candCount] = label;
                  STATUS_DRAW_STACKS[candCount] = stacks;
                  STATUS_DRAW_LABELS[candCount] = text;
                }
                if (STATUS_DRAW_IDS[candCount] !== id || STATUS_DRAW_TONES[candCount]!.length === 0) {
                  STATUS_DRAW_IDS[candCount] = id;
                  STATUS_DRAW_TONES[candCount] = resolveStatusPillTone(id);
                  STATUS_DRAW_DEBUFF[candCount] = isDebuffStatusId(id) ? 1 : 0;
                }
                const cw = Math.min(74, measurePx(ctx, FONT_SANS_12_B, text, 12) + 12);
                STATUS_DRAW_WIDTHS[candCount] = cw;
                candCount += 1;
              }
              validCount += 1;
            }
          }
        } finally {
          STATUS_SNAP_IDS.length = 0;
          STATUS_SNAP_LABELS.length = 0;
          STATUS_SNAP_STACKS.length = 0;
          STATUS_SNAP_PRIORITY.length = 0;
        }
        if (validCount > 0) {
          let drawCount = 0;
          let overflowCount = 0;
          let overflowW = 0;
          let overflowText = '';
          let fullCandW = 0;
          for (let c = 0; c < candCount; c += 1) {
            fullCandW += STATUS_DRAW_WIDTHS[c]! + (c > 0 ? 5 : 0);
          }
          if (validCount === candCount && rightX - fullCandW - 5 >= minStatusLeft) {
            drawCount = candCount;
          } else {
            const startK = validCount === candCount ? candCount - 1 : candCount;
            for (let k = startK; k >= 0; k -= 1) {
              const rem = validCount - k;
              const ovText = rem >= 0 && rem < OVERFLOW_PLUS_LABELS.length ? OVERFLOW_PLUS_LABELS[rem]! : `+${rem}`;
              const ovW = Math.min(44, measurePx(ctx, FONT_SANS_12_B, ovText, 12) + 10);
              let neededW = ovW;
              for (let c = 0; c < k; c += 1) {
                neededW += STATUS_DRAW_WIDTHS[c]! + 5;
              }
              if (rightX - neededW - 5 >= minStatusLeft) {
                drawCount = k;
                overflowCount = rem;
                overflowW = ovW;
                overflowText = ovText;
                break;
              }
            }
          }
          if (overflowCount > 0) {
            statusOverflowed = true;
            drawPill(
              ctx, rightX - overflowW, row1Y - 9, overflowW, 18,
              CHIP_BG, PALETTE.borderStrong, overflowText, PALETTE.textPrimary, FONT_SANS_12_B, true, false, 2.5,
            );
            rightX -= overflowW + 5;
          }
          for (let c = 0; c < drawCount; c += 1) {
            const text = STATUS_DRAW_LABELS[c]!;
            const cw = STATUS_DRAW_WIDTHS[c]!;
            const tone = STATUS_DRAW_TONES[c]!;
            drawPill(
              ctx, rightX - cw, row1Y - 9, cw, 18,
              CHIP_BG, tone, text, tone, FONT_SANS_12_B, true, STATUS_DRAW_DEBUFF[c] === 1,
            );
            rightX -= cw + 5;
          }
        }
      }
      if (hasRegularIntent) {
        const sharedAvail = rightX - leftX - counterW - 12;
        const comfortNmW = Math.min(nmW, 180);
        const fullLeftNeed = comfortNmW + (comfortNmW > 0 && phW > 0 ? 6 + phW : phW);
        const minFloorIntentW = Math.min(idealIntentW, 52);
        const preferredIntentMin = Math.min(idealIntentW, 96);
        const maxIntentAllowed = sharedAvail - minLeftFloor;
        if (maxIntentAllowed >= minFloorIntentW) {
          let cw = idealIntentW;
          if (sharedAvail < fullLeftNeed + cw) {
            const availKeepingFullLeft = sharedAvail - fullLeftNeed;
            if (availKeepingFullLeft >= preferredIntentMin) {
              cw = availKeepingFullLeft;
            } else if (availKeepingFullLeft < 0 || statusOverflowed) {
              cw = Math.min(idealIntentW, maxIntentAllowed);
            } else {
              cw = sharedAvail - preferredIntentMin >= minLeftFloor ? preferredIntentMin : maxIntentAllowed;
            }
          }
          cw = clamp(Math.floor(cw), minFloorIntentW, idealIntentW);
          if (rightX - cw - 6 >= leftX + counterW + 6 + minLeftFloor) {
            drawPill(ctx, rightX - cw, row1Y - 9, cw, 18, CHIP_BG, PALETTE.borderStrong, strCache.inT, PALETTE.textSecondary, FONT_SANS_12_M, true, false, 2.5);
            rightX -= cw + 6;
          }
        }
      }
    }
    const maxLeftEnd = isResolved ? rightX : rightX - counterW - 6; const availLeft = maxLeftEnd - leftX;
    if (nmW > 0 && availLeft > 20) {
      const nmBudget = phW > 0 && availLeft > 110
        ? Math.max(Math.floor(availLeft * 0.62), availLeft - Math.max(phW, 36) - 6)
        : nmW;
      const drawW = Math.min(nmW, nmBudget, availLeft);
      if (drawW > 16) {
        drawText(ctx, FONT_SERIF_14, strCache.nmL, leftX, row1Y + 0.5, isResolved ? PALETTE.textSecondary : sel ? PALETTE.amberBright : PALETTE.textPrimary, 'left', 2.4, drawW);
        leftX += drawW + 6;
      }
    }
    if (phW > 0 && maxLeftEnd - leftX >= Math.min(36, phW)) {
      const pw = Math.min(phW, maxLeftEnd - leftX);
      drawText(ctx, FONT_SANS_12_M, strCache.phT, leftX, row1Y + 0.5, isResolved ? PALETTE.textMuted : isPhase3Climax ? PALETTE.amberBright : PALETTE.textSecondary, 'left', 2.0, pw); leftX += pw + 6;
    }
    if (!isResolved && leftX + counterW <= rightX + 1) drawPill(ctx, leftX, row1Y - 9, counterW, 18, CHIP_BG, isPhase3Climax ? PALETTE.amberPrimary : CHARGE_PILL_BORDER, counterTag, PALETTE.amberBright, FONT_SANS_12_B, true);

    const barX = leftBase; const barY = y + 33; const barH = 14; const gap = w <= 620 ? 6 : 8;
    const hpTW = measurePx(ctx, FONT_MONO_12, strCache.hpT, 12);
    const resolvedBadgeW = isResolved ? measurePx(ctx, FONT_SANS_12_B, resolvedBadgeText, 12) + 14 : 0;
    const shTW = shield > 0 ? measurePx(ctx, FONT_MONO_12, strCache.shT, 12) : 0;
    const wkTW = weak > 0 ? measurePx(ctx, FONT_MONO_12, strCache.wkT, 12) : 0;
    const hsTW = isResolved ? 0 : measurePx(ctx, FONT_MONO_12, strCache.hsT, 12);
    const rightStatsReserve = isResolved
      ? hpTW + gap + resolvedBadgeW
      : hpTW + (shield > 0 ? shTW + gap : 0) + (weak > 0 ? wkTW + gap : 0) + hsTW + gap;
    const barW = clamp(contentRight - barX - rightStatsReserve - 10, Math.min(180, Math.floor((contentRight - barX) * 0.34)), 372);
    ctx.fillStyle = PALETTE.inkDeep; ctx.fillRect(barX, barY, barW, barH);

    const hpPx = displayHp > 0 ? Math.max(1, Math.round(barW * clamp(displayHp / maxHp, 0, 1))) : 0;
    const safeTrail = isSafeBossRecord(trail) ? trail : null;
    const rawTrailHp = safeTrail !== null ? safeBossProp<unknown>(safeTrail, 'hp', undefined) : undefined;
    const safeTrailHp = typeof rawTrailHp === 'number' && Number.isFinite(rawTrailHp) ? rawTrailHp : null;
    if (!reducedMotion && !isPacted && safeTrailHp !== null && safeTrailHp > displayHp && rawMaxHp > 0) {
      const trailPx = Math.min(barW, Math.max(displayHp < maxHp ? hpPx + 1 : hpPx, Math.round(barW * clamp(safeTrailHp / maxHp, 0, 1))));
      if (trailPx > hpPx) {
        const safeTrailTone = safeBossProp<unknown>(safeTrail, 'tone', 'hit');
        ctx.fillStyle = safeTrailTone === 'corrode' ? PALETTE.jadeBright : PALETTE.textPrimary;
        ctx.fillRect(barX + hpPx, barY, trailPx - hpPx, barH);
      }
    }
    if (hpPx > 0) {
      ctx.save();
      try {
        try {
          if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
            ctx.beginPath();
            ctx.rect(barX, barY, hpPx, barH);
            ctx.clip();
          }
        } catch {
          // Ignore throwing rect/clip getter on hostile ctx
        }
        ctx.fillStyle = isPhase3Climax ? PALETTE.dangerCoral : PALETTE.foeOchre;
        ctx.fillRect(barX, barY, hpPx, barH);
      } finally {
        ctx.restore();
      }
    }
    if (shield > 0) {
      const natW = Math.max(2, Math.round(barW * clamp(shield / maxHp, 0, 1)));
      const fits = hpPx + natW < barW;
      const minOverlayCap = Math.max(6, Math.floor(barW * 0.35));
      const shPx = fits
        ? natW
        : Math.max(barW - hpPx, clamp(natW, 6, minOverlayCap));
      const shX = fits ? barX + hpPx : barX + barW - shPx;
      const dividerW = hpPx > 0 ? (shPx >= 4 ? 2 : shPx >= 2 ? 1 : 0) : 0;
      drawShieldBar(ctx, shX, barY, shPx, barH, dividerW);
    }
    ctx.strokeStyle = isResolved ? (isPacted ? PALETTE.jadeBright : CHARGE_PILL_BORDER) : isPhase3Climax ? PALETTE.amberBright : CHARGE_PILL_BORDER; ctx.lineWidth = 1.5; ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

    const rawPhaseThresholds = safeBossProp<unknown>(view, 'phaseThresholdsBp', null);
    const thresholdLimit = isSafeBossArray(rawPhaseThresholds)
      ? safeBoundedLength(rawPhaseThresholds, MAX_BOSS_PHASE_THRESHOLDS)
      : 0;
    if (thresholdLimit > 0 && isSafeBossArray(rawPhaseThresholds)) {
      let spanCount = 0;
      for (let i = 0; i < thresholdLimit; i += 1) {
        if (!safeBossHasIndex(rawPhaseThresholds, i)) continue;
        const bp = safeBossProp<unknown>(rawPhaseThresholds, String(i), undefined);
        if (typeof bp !== 'number' || !Number.isFinite(bp) || bp <= 0 || bp >= 10000) continue;
        const nx = clamp(Math.round(barX + barW * (bp / 10000)) - 1, barX + 2, barX + barW - 4);
        const crossed = isResolved || phase >= i + 2 || displayHp * 10000 <= maxHp * bp;
        if (!crossed) { ctx.fillStyle = PALETTE.inkDeep; ctx.fillRect(nx - 1, barY - 1, 4, barH + 2); }
        ctx.fillStyle = crossed ? PALETTE.borderSubtle : PALETTE.amberBright; ctx.fillRect(nx, barY - 1, 2, barH + 2);
        if (!crossed && barW >= 140) {
          const pct = Math.round(bp / 100);
          const pctText = pct >= 0 && pct <= 100 ? PCT_LABELS[pct]! : `${pct}%`;
          const pctW = measurePx(ctx, FONT_MONO_12, pctText, 12);
          let lx = nx + 5;
          if (lx + pctW + 2 > barX + barW - 4) {
            lx = nx - 4 - pctW;
          }
          const pillX = lx - 2;
          const pillW = pctW + 4;
          const pillR = pillX + pillW;
          let overlaps = pillX < barX + 2 || pillR > barX + barW - 4;
          for (let s = 0; !overlaps && s < spanCount; s += 1) {
            const sL = THRESHOLD_LABEL_SPANS[s * 2]!;
            const sR = THRESHOLD_LABEL_SPANS[s * 2 + 1]!;
            if (pillX < sR + 4 && pillR + 4 > sL) overlaps = true;
          }
          if (!overlaps) {
            ctx.fillStyle = THRESHOLD_PILL_BG;
            ctx.fillRect(pillX, barY + 1, pillW, Math.max(8, barH - 2));
            drawText(ctx, FONT_MONO_12, pctText, lx, barY + barH * 0.5 + 0.5, PALETTE.amberBright, 'left', 1.2, pctW);
            if (spanCount < 4) {
              THRESHOLD_LABEL_SPANS[spanCount * 2] = pillX;
              THRESHOLD_LABEL_SPANS[spanCount * 2 + 1] = pillR;
              spanCount += 1;
            }
          }
        }
      }
    }

    // Strict stat priority: 气血 -> 盾 +N -> 虚弱 N/5 -> 敌意 (drop 敌意 first if narrow, NEVER drop 盾 +N)
    const statY = barY + barH * 0.5 + 0.5; const minStatX = barX + barW + 8;
    if (isResolved) {
      drawPill(
        ctx,
        contentRight - resolvedBadgeW,
        barY - 1,
        resolvedBadgeW,
        16,
        CHIP_BG,
        isPacted ? PALETTE.jadeBright : CHARGE_PILL_BORDER,
        resolvedBadgeText,
        isPacted ? PALETTE.jadeBright : PALETTE.textSecondary,
        FONT_SANS_12_B,
        true,
      );
      const statR = contentRight - resolvedBadgeW - gap;
      drawText(ctx, FONT_MONO_12, strCache.hpT, statR, statY, PALETTE.textMuted, 'right', 2.0, Math.min(hpTW, Math.max(48, statR - minStatX)));
    } else {
      const availStatW = Math.max(48, contentRight - minStatX);
      const showSh = shield > 0 && hpTW + gap + shTW <= availStatW;
      const usedAfterSh = hpTW + (showSh ? gap + shTW : 0);
      const showWk = weak > 0 && usedAfterSh + gap + wkTW <= availStatW;
      const usedAfterWk = usedAfterSh + (showWk ? gap + wkTW : 0);
      const showHs = usedAfterWk + gap + hsTW <= availStatW;
      let statR = contentRight;
      if (showHs) { drawText(ctx, FONT_MONO_12, strCache.hsT, statR, statY, PALETTE.textSecondary, 'right', 2.0, hsTW); statR -= hsTW + gap; }
      if (showWk) { drawText(ctx, FONT_MONO_12, strCache.wkT, statR, statY, BOSS_WEAKNESS_TEXT, 'right', 2.0, wkTW); statR -= wkTW + gap; }
      if (showSh) { drawText(ctx, FONT_MONO_12, strCache.shT, statR, statY, PALETTE.jadeBright, 'right', 2.0, shTW); statR -= shTW + gap; }
      drawText(ctx, FONT_MONO_12, strCache.hpT, statR, statY, PALETTE.textPrimary, 'right', 2.2, Math.min(hpTW, Math.max(48, statR - minStatX)));
    }

    if (hasCharge && rawCharge != null) drawBossChargeStrip(ctx, rawCharge, layout, safeTime, reducedMotion === true, shield, hasLivingAdds);
  } finally { ctx.restore(); }
}

function drawBossChargeStrip(
  ctx: CanvasRenderingContext2D,
  charge: BossStageChargeView,
  layout: BossHudLayout,
  safeTime: number,
  reducedMotion: boolean,
  bossShield: number,
  hasLivingAdds: boolean,
): void {
  const { x: sx, chargeStripY: sy, width: sw, chargeHeight: sh } = layout; const cy = sy + sh * 0.5;
  const rawRemVal = safeBossProp<unknown>(charge, 'remainingTurns', 1);
  const rawRem = typeof rawRemVal === 'number' && Number.isFinite(rawRemVal) ? Math.floor(rawRemVal) : 1;
  const remKey = rawRem <= 0 ? 0 : Math.max(1, rawRem);
  const rawEstPower = safeBossProp<unknown>(charge, 'estimatedPower', undefined);
  const power = rawEstPower !== undefined ? nonNegInt(rawEstPower as number, 0) : 0;
  const powTgtRow = safeBossProp<unknown>(charge, 'targetRow', 'front') === 'back' ? 'back' : 'front';
  const fullSubject = powTgtRow === 'back' ? '后排' : '对主战';
  const compactSubject = powTgtRow === 'back' ? '后排' : '主战';
  const rawUltName = safeBossProp<string>(charge, 'ultimateName', '');
  const safeUltName = typeof rawUltName === 'string' ? rawUltName : '';
  if (
    strCache.ultName !== safeUltName ||
    strCache.rem !== remKey ||
    strCache.pow !== power ||
    strCache.powTgtRow !== powTgtRow
  ) {
    strCache.ultName = safeUltName;
    strCache.rem = remKey;
    strCache.pow = power;
    strCache.powTgtRow = powTgtRow;
    const cleanUlt = trimStr(safeUltName);
    const turnPart = remKey <= 1 ? '本回合释放' : `剩余 ${remKey} 回合`;
    const compactLead = remKey <= 1 ? '⚠ 本回合释放' : `⚠ 蓄力(余${remKey})`;
    strCache.chgL = `⚠ 蓄力中（${turnPart}）${cleanUlt.length > 0 ? `·「${cleanUlt}」` : ''}${power > 0 ? `· ${fullSubject}预计 ${power} 伤` : ''}`;
    strCache.chgCompactL = `${compactLead}${cleanUlt.length > 0 ? `·「${cleanUlt}」` : ''}${power > 0 ? `·${compactSubject}${power}伤` : ''}`;
    strCache.chgShortL = remKey <= 1
      ? `⚠ 本回合释放${power > 0 ? `·${compactSubject}${power}伤` : '·蓄力'}`
      : `⚠ 余${remKey}回${power > 0 ? `·${compactSubject}${power}伤` : '·蓄力'}`;
  }
  const rawTargetSummary = safeBossProp<string>(charge, 'targetSummary', '');
  const safeTargetSummary = typeof rawTargetSummary === 'string' ? rawTargetSummary : '';
  if (strCache.rawTgt !== safeTargetSummary) { strCache.rawTgt = safeTargetSummary; strCache.tgtT = trimStr(safeTargetSummary); }
  const rawInterruptLabel = safeBossProp<string>(charge, 'interruptLabel', '');
  const safeInterruptLabel =
    typeof rawInterruptLabel === 'string' ? boundInterruptLabel(rawInterruptLabel) : '';
  if (strCache.rawInt !== safeInterruptLabel || strCache.intShield !== bossShield || strCache.intHasAdds !== hasLivingAdds) {
    strCache.rawInt = safeInterruptLabel; strCache.intShield = bossShield; strCache.intHasAdds = hasLivingAdds;
    const rawInt = trimStr(safeInterruptLabel) || '打断：按机制反制';
    const baseInt = hasLivingAdds ? rawInt : stripDeadClearAddsClause(rawInt);
    strCache.intT = bossShield > 0 && baseInt.includes('击破护盾') && !SHIELD_REM_RE.test(baseInt)
      ? baseInt.replace('击破护盾', `击破护盾（余 ${bossShield}）`)
      : baseInt;
    strCache.intCompactT = strCache.intT.includes(' 或 ')
      ? compactMultiRouteInterruptLabel(strCache.intT)
      : strCache.intT.replace(COMPACT_ALREADY_WEAK_RE, '再施弱即破(已有$1层)');
    strCache.intUltraCompactT = strCache.intCompactT.replace(ULTRA_COMPACT_ALREADY_WEAK_RE, '再施弱');
  }

  const pulse = reducedMotion ? 0.92 : clamp(0.70 + 0.30 * (0.5 + 0.5 * Math.sin(safeTime * 4.5)), 0, 1);
  const baseAlpha = readBaseAlpha(ctx);
  ctx.save();
  try {
    setDash(ctx, DASH_EMPTY);
    traceChamfer(ctx, sx, sy, sw, sh, 3); paint(ctx, PANEL_BG);
    writeBaseAlphaSafe(ctx, baseAlpha * pulse); traceChamfer(ctx, sx, sy, sw, sh, 3); paint(ctx, CHARGE_TINT, null); writeBaseAlphaSafe(ctx, baseAlpha);
    // R69-B8U (16781 R135 Top #2): Stroke outer dangerCoral frame on .5 centers at full baseAlpha so pulse=0.70 never dilutes 1080p bilinear contrast below 3.0:1
    traceChamfer(ctx, sx + 0.5, sy + 0.5, sw - 1, sh - 1, 3); paint(ctx, null, PALETTE.dangerCoral, 1.5);
    ctx.beginPath(); ctx.moveTo(sx + 1, sy + 1); ctx.lineTo(sx + 6, sy + 1); ctx.lineTo(sx + 10, cy); ctx.lineTo(sx + 6, sy + sh - 1); ctx.lineTo(sx + 1, sy + sh - 1); ctx.closePath();
    paint(ctx, PALETTE.dangerCoral);

    const maxPillW = Math.max(88, Math.min(280, Math.floor(sw * 0.45)));
    const rawIntW = measurePx(ctx, FONT_SANS_12_B, strCache.intT, 12);
    const pierceW = safeBossProp<unknown>(charge, 'pierceShield', false) === true ? measurePx(ctx, FONT_SANS_12_B, '穿盾', 12) + 12 : 0;
    const backSnipeW = powTgtRow === 'back' ? measurePx(ctx, FONT_SANS_12_B, '后排狙击', 12) + 12 : 0;
    const suppressTgtPreview = powTgtRow === 'back' && strCache.tgtT === '后排';
    const preTgtW = !suppressTgtPreview && strCache.tgtT.length > 0 ? measurePx(ctx, FONT_SANS_12_B, strCache.tgtT, 12) + 12 : 0;
    const preChgW = measurePx(ctx, FONT_SANS_13_B, strCache.chgL, 13);
    const preLeftNeeded =
      sx + 14 + 22 + (pierceW > 0 ? pierceW + 6 : 0) + (backSnipeW > 0 ? backSnipeW + 6 : 0) +
      preChgW + (preTgtW > 0 ? preTgtW + 8 : 0);
    const rawPillW = clamp(rawIntW + 18, 88, maxPillW);
    const rawLeftLimit = sx + sw - 8 - rawPillW - 8;
    const useCompactInt =
      strCache.intCompactT !== strCache.intT &&
      (rawIntW > maxPillW - 6 || preLeftNeeded > rawLeftLimit);
    let intText = useCompactInt ? strCache.intCompactT : strCache.intT;
    let intTextW = useCompactInt ? measurePx(ctx, FONT_SANS_12_B, intText, 12) : rawIntW;
    if (strCache.intUltraCompactT !== strCache.intCompactT && strCache.intUltraCompactT !== intText) {
      let curLeftLimit = sx + sw - 8 - clamp(intTextW + 18, 88, maxPillW) - 8;
      if (intTextW > maxPillW - 14 || preLeftNeeded > curLeftLimit) {
        if (!useCompactInt && strCache.intCompactT !== strCache.intT) {
          intText = strCache.intCompactT;
          intTextW = measurePx(ctx, FONT_SANS_12_B, intText, 12);
          curLeftLimit = sx + sw - 8 - clamp(intTextW + 18, 88, maxPillW) - 8;
        }
        const compactStepSlack = strCache.intCompactT !== strCache.intT ? 16 : 0;
        if (intTextW > maxPillW - 14 || preLeftNeeded > curLeftLimit + compactStepSlack) {
          intText = strCache.intUltraCompactT;
          intTextW = measurePx(ctx, FONT_SANS_12_B, intText, 12);
        }
      }
    }
    const pillW = clamp(intTextW + 18, 88, maxPillW);
    const pillX = sx + sw - 8 - pillW;
    drawPill(ctx, pillX, sy + Math.round((sh - 20) * 0.5), pillW, 20, PALETTE.amberBright, PALETTE.inkDeep, intText, PALETTE.textOnAmber, FONT_SANS_12_B, false);

    const leftLimit = pillX - 8; let cx = sx + 14;
    if (cx + 18 <= leftLimit) { if (hasEmblemCtx(ctx)) drawElementEmblem(ctx, normalizeElement(safeBossProp<BossStageHudView['element']>(charge, 'element', 'water'), 'water'), cx + 8, cy, 16); cx += 22; }
    if (pierceW > 0 && cx + pierceW + 6 + CHARGE_MIN_HEADLINE_RESERVE <= leftLimit) {
      drawPill(ctx, cx, cy - 9, pierceW, 18, PALETTE.dangerCoral, PALETTE.inkDeep, '穿盾', PALETTE.textOnAmber, FONT_SANS_12_B, false);
      cx += pierceW + 6;
    }
    let drewBackSnipePill = false;
    if (backSnipeW > 0 && cx + backSnipeW + 6 + CHARGE_MIN_HEADLINE_RESERVE <= leftLimit) {
      drawPill(ctx, cx, cy - 9, backSnipeW, 18, PALETTE.amberPrimary, PALETTE.inkDeep, '后排狙击', PALETTE.textOnAmber, FONT_SANS_12_B, false);
      cx += backSnipeW + 6;
      drewBackSnipePill = true;
    }
    const suppressRedundantTarget = drewBackSnipePill && strCache.tgtT === '后排';
    const tW = !suppressRedundantTarget && strCache.tgtT.length > 0 ? measurePx(ctx, FONT_SANS_12_B, strCache.tgtT, 12) + 12 : 0;
    const hasTarget = tW > 0;
    const plainAvail = Math.max(0, leftLimit - cx);
    const targetAvail = hasTarget ? Math.max(0, leftLimit - cx - (tW + 8)) : plainAvail;

    let showT = hasTarget;
    let availW = targetAvail;
    let chgText = strCache.chgL;
    let cW = preChgW;

    if (cW > availW) {
      const compactW = measurePx(ctx, FONT_SANS_13_B, strCache.chgCompactL, 13);
      if (compactW <= availW || (availW > 0 && availW >= compactW * CHARGE_MIN_TEXT_SCALE)) {
        chgText = strCache.chgCompactL;
        cW = compactW;
      } else {
        const shortW = measurePx(ctx, FONT_SANS_13_B, strCache.chgShortL, 13);
        if (shortW <= availW || (availW > 0 && availW >= shortW * CHARGE_MIN_TEXT_SCALE)) {
          chgText = strCache.chgShortL;
          cW = shortW;
        } else if (hasTarget) {
          showT = false;
          availW = plainAvail;
          if (compactW <= availW || (availW > 0 && availW >= compactW * CHARGE_MIN_TEXT_SCALE)) {
            chgText = strCache.chgCompactL;
            cW = compactW;
          } else if (shortW <= availW || (availW > 0 && availW >= shortW * CHARGE_MIN_TEXT_SCALE)) {
            chgText = strCache.chgShortL;
            cW = shortW;
          } else {
            const trunc = truncateToWidthCached(ctx, FONT_SANS_13_B, strCache.chgShortL, 13, availW);
            chgText = trunc.text;
            cW = trunc.width;
          }
        } else {
          const trunc = truncateToWidthCached(ctx, FONT_SANS_13_B, strCache.chgShortL, 13, availW);
          chgText = trunc.text;
          cW = trunc.width;
        }
      }
    }

    const drawW = Math.min(cW, availW);
    if (chgText.length > 0 && drawW > 0) {
      drawText(ctx, FONT_SANS_13_B, chgText, cx, cy + 0.5, PALETTE.dangerCoral, 'left', 2.2, drawW);
    }
    if (showT && cx + drawW + 8 + tW <= leftLimit) {
      drawPill(ctx, cx + drawW + 8, cy - 9, tW, 18, CHIP_BG, CHARGE_TARGET_PILL_BORDER, strCache.tgtT, PALETTE.textPrimary, FONT_SANS_12_B, true, false, 2.0);
    }
  } finally { ctx.restore(); writeBaseAlphaSafe(ctx, baseAlpha); }
}

// --- 5. Entrance Warning Banner (`drawBossEntranceWarning`) ---

export function drawBossEntranceWarning(
  ctx: CanvasRenderingContext2D, archetypeId: BossStageArchetypeId | string, timeSec: number,
  reducedMotion: boolean, width: number = VIEWPORT.width, height: number = VIEWPORT.height, alpha = 1,
): void {
  if (!hasBasicCanvasContext(ctx) || !Number.isFinite(alpha) || alpha <= 0.005 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  const safeTime = Number.isFinite(timeSec) ? timeSec : 0;
  const archKey = typeof archetypeId === 'string' ? archetypeId : '';
  if (strCache.entArch !== archKey || strCache.entWarn.length === 0) {
    const meta = getBossPresentationMeta(archKey, 1);
    strCache.entArch = archKey; strCache.entTag = meta.entranceSubtitleTag;
    strCache.entWarn = meta.warningSummary.startsWith('⚠') ? meta.warningSummary : `⚠ ${meta.warningSummary}`;
  }
  const pulse = reducedMotion ? 1 : 0.90 + 0.10 * (0.5 + 0.5 * Math.sin(safeTime * 4.2));
  const baseAlpha = readBaseAlpha(ctx);
  ctx.save();
  try {
    writeBaseAlphaSafe(ctx, baseAlpha * alpha * pulse); setDash(ctx, DASH_EMPTY);
    const pad = VIEWPORT.safePadding; const maxW = Math.max(160, width - pad * 2);
    const stripW = clamp(Math.max(measurePx(ctx, FONT_SANS_13_B, strCache.entTag, 13), measurePx(ctx, FONT_SANS_14_B, strCache.entWarn, 14)) + 64, Math.min(340, maxW), maxW);
    const stripH = 42; const stripX = Math.round((width - stripW) * 0.5);
    const stripY = height <= 650
      ? clamp(Math.min(Math.round(height * 0.42) + 73, height - 256 - stripH), pad, Math.max(pad, height - 256 - stripH))
      : clamp(Math.round(height * 0.42) + 52, pad, Math.max(pad, height - 324 - stripH));
    traceChamfer(ctx, stripX, stripY, stripW, stripH, 5); paint(ctx, BANNER_BG);
    ctx.fillStyle = PALETTE.amberPrimary; ctx.fillRect(stripX + 4, stripY, stripW - 8, 1); ctx.fillRect(stripX + 4, stripY + stripH - 1, stripW - 8, 1);
    traceDiamond(ctx, stripX + 12, stripY + stripH * 0.5, 4, 4); paint(ctx, PALETTE.dangerCoral);
    traceDiamond(ctx, stripX + stripW - 12, stripY + stripH * 0.5, 4, 4); paint(ctx, PALETTE.dangerCoral);
    const maxTW = Math.max(60, stripW - 44);
    drawText(ctx, FONT_SANS_13_B, strCache.entTag, width * 0.5, stripY + 13, PALETTE.dangerCoral, 'center', 2.4, maxTW);
    drawText(ctx, FONT_SANS_14_B, strCache.entWarn, width * 0.5, stripY + 30, PALETTE.amberBright, 'center', 2.6, maxTW);
  } finally { ctx.restore(); writeBaseAlphaSafe(ctx, baseAlpha); }
}

// --- 6. Ceremonial Director (`BossStageDirector`, 6 Live Ceremonies) ---

const SHARD_POOL_CAP = 24;
const UNLEASH_FLASH_MIN_INTERVAL_MS = 334;
const UNLEASH_REDUCED_MOTION_DELAY_CAP_MS = 160;
const UNLEASH_REDUCED_STIMULUS_DELAY_CAP_MS = 280;
const PHASE_MS = 900; const ELEM_SHIFT_MS = 820; const SUMMON_MS = 480; const INTERRUPT_MS = 680; const UNLEASH_MS = 760; const DEFEAT_MS = 1250;
interface Shard { active: boolean; ageMs: number; durMs: number; x: number; y: number; vx: number; vy: number; size: number; angle: number; spin: number; color: string }
interface Slot { active: boolean; ageMs: number; durMs: number; delayMs?: number; gen: number }

function mergePhaseDetailTag(prevDetail: string, nextDetail: string): string {
  let shieldSum = 0;
  let spdSum = 0;
  const extras: string[] = [];
  const seenExtras = new Set<string>();
  // R69-B9P ([R170-2]): Cap input scan <= MAX_BOSS_TRIM_LEN, split <= 16 segments, and O(1) Set dedup (eliminating O(N^2) includes DoS).
  const ingest = (raw: string): void => {
    const bounded = trimStr(raw, MAX_BOSS_TRIM_LEN);
    if (bounded.length === 0) return;
    const segs = bounded.split('·', MAX_PHASE_DETAIL_SEGS + 1);
    const segLimit = Math.min(segs.length, MAX_PHASE_DETAIL_SEGS);
    for (let i = 0; i < segLimit; i += 1) {
      const seg = trimStr(segs[i], 64);
      if (seg.length === 0) continue;
      const shM = seg.match(/^护盾\s*\+(\d{1,6})$/);
      if (shM !== null) { shieldSum += Number(shM[1]); continue; }
      const spM = seg.match(/^速度\s*\+(\d{1,6})$/);
      if (spM !== null) { spdSum += Number(spM[1]); continue; }
      if (!seenExtras.has(seg) && extras.length < MAX_PHASE_DETAIL_SEGS) {
        seenExtras.add(seg);
        extras.push(seg);
      }
    }
  };
  ingest(prevDetail);
  ingest(nextDetail);
  const out: string[] = [];
  if (shieldSum > 0) out.push(`护盾 +${shieldSum}`);
  if (spdSum > 0) out.push(`速度 +${spdSum}`);
  for (let i = 0; i < extras.length; i += 1) out.push(extras[i]!);
  return out.join(' · ');
}

export class BossStageDirector {
  private reducedMotion: boolean;
  private reducedStimulus: boolean;
  private elapsedMs = 0;
  private lastUnleashFlashMs = -1e9;
  private stepGen = 0;
  private readonly shards: Shard[];
  private shardCursor = 0;
  private activeShards = 0;
  private readonly shakeSt = { active: false, ageMs: 0, durMs: 1, amp: 0, px: 0, py: 0 };
  private readonly shakeOut = { x: 0, y: 0 };

  private readonly phase = { active: false, ageMs: 0, durMs: PHASE_MS, gen: 0, fromPhase: 1 as 1 | 2, toPhase: 2 as 2 | 3, coalesced: false, numeral: 'Ⅱ' as 'Ⅰ' | 'Ⅱ' | 'Ⅲ', sealBg: PALETTE.foeOchre as string, title: '', detail: '' };
  private readonly elemShift = { active: false, ageMs: 0, durMs: ELEM_SHIFT_MS, gen: 0, fromElement: 'earth' as ElementId, toElement: 'fire' as ElementId, chain: ['earth', 'fire', 'wood', 'metal'] as ElementId[], chainLen: 0, badge: '', x: BATTLE_STAGE_SLOTS.foeFront.x, y: BATTLE_STAGE_SLOTS.foeFront.y };
  private readonly summon = { active: false, ageMs: 0, durMs: SUMMON_MS, gen: 0, badge: '', x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x, y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y };
  private readonly interrupt = { active: false, ageMs: 0, durMs: INTERRUPT_MS, gen: 0, head: '', sub: '', x: BATTLE_STAGE_SLOTS.foeFront.x, y: BATTLE_STAGE_SLOTS.foeFront.y };
  private readonly unleash = { active: false, ageMs: 0, durMs: UNLEASH_MS, delayMs: 0, gen: 0, shakePending: false, shakeSeed: 0, suppressFlash: false, flashPending: false, targetRow: 'all' as BattleRow | 'all', element: 'water' as ElementId, head: '', sub: '' };
  private readonly defeat = { active: false, ageMs: 0, durMs: DEFEAT_MS, gen: 0, outcome: 'slain' as 'slain' | 'pacted', head: '', name: '', reward: '' };
  private readonly slots: readonly Slot[];
  private readonly shiftBlockerLeft = new Float64Array(3);
  private readonly shiftBlockerRight = new Float64Array(3);
  private readonly shiftBlockerTop = new Float64Array(3);
  private readonly shiftBlockerBot = new Float64Array(3);
  private readonly shiftCandidates = new Float64Array(6);
  private readonly shiftYFallbackCandidates = new Float64Array(9);
  private readonly shiftXCandidates = new Float64Array(9);
  private readonly interruptRect = { active: false, x1: 0, y1: 0, x2: 0, y2: 0 };
  private readonly unleashRect = { active: false, x1: 0, y1: 0, x2: 0, y2: 0 };
  private readonly elemShiftRect = { active: false, x1: 0, y1: 0, x2: 0, y2: 0 };
  private readonly phaseRect = { active: false, x1: 0, y1: 0, x2: 0, y2: 0 };
  private readonly defeatRect = { active: false, x1: 0, y1: 0, x2: 0, y2: 0 };
  private readonly summonBlockerLeft = new Float64Array(5);
  private readonly summonBlockerRight = new Float64Array(5);
  private readonly summonBlockerTop = new Float64Array(5);
  private readonly summonBlockerBot = new Float64Array(5);
  private readonly summonCandidates = new Float64Array(10);
  private readonly summonYBandCandidates = new Float64Array(13);
  private readonly summonXCandidates = new Float64Array(15);
  private readonly summonPosOut = { x: 0, y: 0 };
  private readonly phaseSealRef = { numeral: 'Ⅱ' as string, bg: PALETTE.foeOchre as string };
  private readonly defeatThirdRef = { text: '', color: PALETTE.jadeBright as string };

  constructor(options?: BossStageDirectorOptions) {
    this.reducedMotion = safeBossProp<unknown>(options, 'reducedMotion', false) === true;
    this.reducedStimulus = safeBossProp<unknown>(options, 'reducedStimulus', false) === true;
    this.shards = Array.from({ length: SHARD_POOL_CAP }, () => ({ active: false, ageMs: 0, durMs: 1, x: 0, y: 0, vx: 0, vy: 0, size: 5, angle: 0, spin: 0, color: PALETTE.amberBright }));
    this.slots = [this.phase, this.elemShift, this.summon, this.interrupt, this.unleash, this.defeat];
  }

  private clampPendingUnleashDelay(): void {
    if (this.unleash.active && this.unleash.ageMs < this.unleash.delayMs) {
      const maxRemainingMs = this.reducedMotion
        ? UNLEASH_REDUCED_MOTION_DELAY_CAP_MS
        : UNLEASH_REDUCED_STIMULUS_DELAY_CAP_MS;
      this.unleash.delayMs = Math.min(this.unleash.delayMs, this.unleash.ageMs + maxRemainingMs);
    }
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced === true;
    if (this.reducedMotion) {
      this.shakeSt.active = false; this.shakeOut.x = 0; this.shakeOut.y = 0;
      for (const s of this.shards) s.active = false; this.activeShards = 0;
      this.unleash.suppressFlash = true; this.unleash.flashPending = false; this.unleash.shakePending = false;
      this.clampPendingUnleashDelay();
    }
  }

  public setReducedStimulus(enabled: boolean): void {
    this.reducedStimulus = enabled === true;
    if (this.reducedStimulus) {
      this.shakeSt.amp = Math.min(this.shakeSt.amp, 1); this.shakeOut.x = clamp(this.shakeOut.x, -1, 1); this.shakeOut.y = clamp(this.shakeOut.y, -1, 1);
      this.trimShards(this.shardCap());
      this.unleash.suppressFlash = true; this.unleash.flashPending = false;
      this.clampPendingUnleashDelay();
    }
  }

  public beginStep(): void {
    this.stepGen += 1;
  }

  public clearStalePriorTurnBanners(): void {
    if (this.isStaleBanner(this.interrupt)) this.interrupt.active = false;
    if (this.isStaleBanner(this.unleash)) {
      this.unleash.active = false; this.unleash.flashPending = false; this.unleash.shakePending = false;
    }
    if (this.isStaleBanner(this.phase)) this.phase.active = false;
    if (this.isStaleBanner(this.elemShift)) this.elemShift.active = false;
    if (this.isStaleBanner(this.summon)) this.summon.active = false;
  }

  public clearStaleInterruptBanner(): void {
    if (this.isStaleBanner(this.interrupt)) this.interrupt.active = false;
  }

  private isStaleBanner(sl: Slot): boolean {
    return sl.active && (sl.gen < this.stepGen || (this.stepGen === 0 && sl.ageMs > (sl.delayMs ?? 0)));
  }

  public reset(): void {
    this.elapsedMs = 0;
    this.lastUnleashFlashMs = -1e9;
    this.stepGen = 0;
    for (const s of this.shards) s.active = false;
    this.activeShards = 0; Object.assign(this.shakeSt, { active: false, ageMs: 0, durMs: 1, amp: 0 }); this.shakeOut.x = 0; this.shakeOut.y = 0;
    for (const sl of this.slots) { sl.active = false; sl.ageMs = 0; sl.gen = 0; }
    this.phase.fromPhase = 1; this.phase.toPhase = 2; this.phase.coalesced = false; this.phase.title = ''; this.phase.detail = '';
    this.elemShift.chainLen = 0; this.elemShift.badge = '';
    this.interruptRect.active = false; this.unleashRect.active = false; this.elemShiftRect.active = false; this.phaseRect.active = false; this.defeatRect.active = false;
    this.unleash.delayMs = 0; this.unleash.shakePending = false;
    this.unleash.suppressFlash = false; this.unleash.flashPending = false; this.unleash.targetRow = 'all';
  }

  public getActiveShardCount(): number { return this.activeShards; }
  public getShakeOffset(): Point2D { if (this.reducedMotion || !this.shakeSt.active) { this.shakeOut.x = 0; this.shakeOut.y = 0; } return this.shakeOut; }
  public isActive(): boolean {
    if (this.shakeSt.active || this.activeShards > 0) return true;
    for (let i = 0; i < this.slots.length; i += 1) {
      if (this.slots[i]?.active) return true;
    }
    return false;
  }

  public triggerPhaseChange(p: { readonly fromPhase: 1 | 2; readonly toPhase: 2 | 3; readonly phaseTitle: string; readonly detailTag: string; readonly bossPos?: Point2D; readonly viewportWidth?: number; readonly viewportHeight?: number; readonly seed?: number }): void {
    // Clear stale prior-turn interrupt/unleash banners so phase ceremony never stacks over an old turn's banner,
    // while preserving same-turn simultaneous or still-pending (ageMs <= delayMs) ceremonies.
    if (this.isStaleBanner(this.interrupt)) this.interrupt.active = false;
    if (this.isStaleBanner(this.unleash)) {
      this.unleash.active = false; this.unleash.flashPending = false; this.unleash.shakePending = false;
    }
    const rawFromPhase = safeBossProp<unknown>(p, 'fromPhase', 1);
    const rawToPhase = safeBossProp<unknown>(p, 'toPhase', 2);
    const from: 1 | 2 = rawFromPhase === 2 ? 2 : 1;
    const to: 2 | 3 = rawToPhase === 3 ? 3 : 2;
    const num = PHASE_NUMERALS[to - 1] ?? 'Ⅱ';
    const raw = trimStr(safeBossProp<unknown>(p, 'phaseTitle', ''));
    const rawDetail = trimStr(safeBossProp<unknown>(p, 'detailTag', ''));
    const hasNum = raw.startsWith('Ⅰ') || raw.startsWith('Ⅱ') || raw.startsWith('Ⅲ');
    const isCoalesce =
      this.phase.active &&
      this.phase.gen === this.stepGen &&
      this.phase.toPhase === from &&
      to > this.phase.fromPhase;
    this.phase.active = true; this.phase.ageMs = 0; this.phase.durMs = PHASE_MS; this.phase.gen = this.stepGen; this.phase.numeral = num;
    this.phase.sealBg = PHASE_SEAL_BG[to - 1] ?? PALETTE.foeOchre;
    if (isCoalesce) {
      this.phase.toPhase = to;
      this.phase.coalesced = true;
      const cleanRaw = raw.replace(/^[ⅠⅡⅢ]\s*·\s*/, '');
      this.phase.title = cleanRaw.length === 0 ? '连破二/三阶 · 镇守转阶' : `连破二/三阶 · ${cleanRaw}`;
      this.phase.detail = mergePhaseDetailTag(this.phase.detail, rawDetail);
    } else {
      this.phase.fromPhase = from;
      this.phase.toPhase = to;
      this.phase.coalesced = false;
      this.phase.title = raw.length === 0 ? `${num} · 镇守转阶` : hasNum ? raw : `${num} · ${raw}`;
      this.phase.detail = rawDetail;
    }
    if (!this.reducedMotion) {
      const rawVw = safeBossProp<unknown>(p, 'viewportWidth', undefined);
      const rawVh = safeBossProp<unknown>(p, 'viewportHeight', undefined);
      const vw = typeof rawVw === 'number' && Number.isFinite(rawVw) && rawVw > 0 ? rawVw : VIEWPORT.width;
      const vh = typeof rawVh === 'number' && Number.isFinite(rawVh) && rawVh > 0 ? rawVh : VIEWPORT.height;
      const rawBossPos = safeBossProp<Point2D | null | undefined>(p, 'bossPos', undefined);
      const pos = readFinitePt(rawBossPos, { x: BATTLE_STAGE_SLOTS.foeFront.x * (vw / VIEWPORT.width), y: BATTLE_STAGE_SLOTS.foeFront.y * (vh / VIEWPORT.height) });
      const rawSeed = safeBossProp<unknown>(p, 'seed', undefined);
      const seed = typeof rawSeed === 'number' && Number.isFinite(rawSeed) ? rawSeed >>> 0 : hashVisualSeed(`ph:${to}:${this.phase.title}`);
      const hud = resolveBossHudLayout(vw);
      this.burst(hud.x + 9 + PHASE_SEAL_SIZE * 0.5, hud.y + hud.barHeight * 0.5, 6, PALETTE.amberBright, PALETTE.dangerCoral, seed, 95, 215, 520);
      this.burst(pos.x, pos.y, 8, PALETTE.dangerCoral, PALETTE.amberPrimary, (seed ^ 0x9e3779b9) >>> 0, 115, 245, 620);
      this.shake(5, 180, seed);
    }
  }

  public triggerElementShift(p: { readonly fromElement: Element; readonly toElement: Element; readonly bossPos?: Point2D; readonly seed?: number }): void {
    const rawBossPos = safeBossProp<Point2D | null | undefined>(p, 'bossPos', undefined);
    const pos = readFinitePt(rawBossPos, BATTLE_STAGE_SLOTS.foeFront);
    const rawFromEl = safeBossProp<unknown>(p, 'fromElement', 'earth');
    const rawToEl = safeBossProp<unknown>(p, 'toElement', 'fire');
    const safeFrom = normalizeElement(rawFromEl, 'earth');
    const safeTo = normalizeElement(rawToEl, 'fire');
    const isCoalesce =
      this.elemShift.active &&
      this.elemShift.gen === this.stepGen &&
      this.elemShift.toElement === safeFrom &&
      safeTo !== safeFrom;
    const counterLabel = getElementCounterLabel(safeTo);
    this.elemShift.active = true; this.elemShift.ageMs = 0; this.elemShift.durMs = ELEM_SHIFT_MS; this.elemShift.gen = this.stepGen;
    if (isCoalesce) {
      if (this.elemShift.chainLen < 2) {
        this.elemShift.chain[0] = this.elemShift.fromElement;
        this.elemShift.chain[1] = this.elemShift.toElement;
        this.elemShift.chainLen = 2;
      }
      if (this.elemShift.chainLen < 4) {
        this.elemShift.chain[this.elemShift.chainLen] = safeTo;
        this.elemShift.chainLen += 1;
      } else {
        this.elemShift.chain[3] = safeTo;
      }
      this.elemShift.toElement = safeTo;
      let chainText = '';
      for (let i = 0; i < this.elemShift.chainLen; i += 1) {
        const el = this.elemShift.chain[i]!;
        chainText += (i > 0 ? '→' : '') + safeElementLabel(el, '火');
      }
      this.elemShift.badge = `五行转相 · ${chainText}（改${counterLabel}）`;
    } else {
      const fromLabel = safeElementLabel(rawFromEl, '土');
      const toLabel = safeElementLabel(rawToEl, '火');
      this.elemShift.fromElement = safeFrom;
      this.elemShift.toElement = safeTo;
      this.elemShift.chain[0] = safeFrom;
      this.elemShift.chain[1] = safeTo;
      this.elemShift.chainLen = 2;
      this.elemShift.badge = `五行转相 · ${fromLabel}→${toLabel}（改${counterLabel}）`;
    }
    this.elemShift.x = pos.x; this.elemShift.y = pos.y;
    if (!this.reducedMotion) {
      const toColor = safeElementColor(safeTo, PALETTE.amberPrimary);
      const rawSeed = safeBossProp<unknown>(p, 'seed', undefined);
      const seed = typeof rawSeed === 'number' && Number.isFinite(rawSeed) ? rawSeed >>> 0 : hashVisualSeed(`el:${safeFrom}:${safeTo}`);
      this.burst(pos.x, pos.y, 10, toColor, PALETTE.amberBright, seed, 105, 225, 560);
      this.shake(4, 160, seed);
    }
  }

  public triggerSummonArrival(p: { readonly speciesName: string; readonly slotPos: Point2D }): void {
    const rawSlotPos = safeBossProp<Point2D | null | undefined>(p, 'slotPos', undefined);
    const pos = readFinitePt(rawSlotPos, BATTLE_STAGE_SLOTS.foeBackSlots[1]);
    const sp = trimStr(safeBossProp<unknown>(p, 'speciesName', ''));
    this.summon.active = true; this.summon.ageMs = 0; this.summon.durMs = SUMMON_MS; this.summon.gen = this.stepGen;
    this.summon.badge = sp.length > 0 ? `增援入阵 · ${sp}` : '增援入阵'; this.summon.x = pos.x; this.summon.y = pos.y;
  }

  public triggerChargeInterrupt(p: { readonly ultimateName: string; readonly selfDamage: number; readonly vulnerableApplied?: number; readonly bossPos: Point2D; readonly seed?: number }): void {
    // Clear stale prior-turn banners (including any pending delayed unleash shake/flash) while preserving same-turn simultaneous ceremonies.
    if (this.isStaleBanner(this.unleash)) {
      this.unleash.active = false; this.unleash.flashPending = false; this.unleash.shakePending = false;
    }
    if (this.isStaleBanner(this.phase)) this.phase.active = false;
    if (this.isStaleBanner(this.elemShift)) this.elemShift.active = false;
    if (this.isStaleBanner(this.summon)) this.summon.active = false;
    const dmg = nonNegInt(safeBossProp<number>(p, 'selfDamage', 0), 0);
    const rawVuln = safeBossProp<unknown>(p, 'vulnerableApplied', undefined);
    const vuln = typeof rawVuln === 'number' ? nonNegInt(rawVuln, 0) : 0;
    const rawBossPos = safeBossProp<Point2D | null | undefined>(p, 'bossPos', undefined);
    const pos = readFinitePt(rawBossPos, BATTLE_STAGE_SLOTS.foeFront);
    const ult = trimStr(safeBossProp<unknown>(p, 'ultimateName', ''));
    this.interrupt.active = true; this.interrupt.ageMs = 0; this.interrupt.durMs = INTERRUPT_MS; this.interrupt.gen = this.stepGen;
    this.interrupt.head = `打断成功${dmg > 0 ? ` · 反噬 -${dmg}` : ''}${vuln > 0 ? ` · 易伤 +${vuln}` : ''}`;
    this.interrupt.sub = ult.length > 0 ? `「${ult}」蓄力已破` : '首领蓄力已破';
    this.interrupt.x = pos.x; this.interrupt.y = pos.y;
    if (!this.reducedMotion) {
      const rawSeed = safeBossProp<unknown>(p, 'seed', undefined);
      const seed = typeof rawSeed === 'number' && Number.isFinite(rawSeed) ? rawSeed >>> 0 : hashVisualSeed(`int:${ult}:${dmg}`);
      this.burst(pos.x, pos.y, 12, PALETTE.jadeBright, PALETTE.amberBright, seed, 110, 240, 540); this.shake(4, 160, seed);
    }
  }

  public triggerUltimateUnleashed(p: { readonly ultimateName?: string; readonly ultimateId?: BossStageUltimateId; readonly archetypeId: BossStageArchetypeId; readonly phase?: 1 | 2 | 3; readonly element: Element; readonly totalDamage: number; readonly targetsHit: number; readonly delayMs?: number; readonly targetRow?: BattleRow | 'all'; readonly suppressFlash?: boolean }): void {
    if (this.isStaleBanner(this.interrupt)) this.interrupt.active = false;
    if (this.isStaleBanner(this.phase)) this.phase.active = false;
    if (this.isStaleBanner(this.elemShift)) this.elemShift.active = false;
    if (this.isStaleBanner(this.summon)) this.summon.active = false;
    if (this.isStaleBanner(this.defeat)) this.defeat.active = false;
    if (this.defeat.active) return;
    const dmg = nonNegInt(safeBossProp<number>(p, 'totalDamage', 0), 0);
    const hits = nonNegInt(safeBossProp<number>(p, 'targetsHit', 0), 0);
    const maxDelayMs = this.reducedStimulus ? UNLEASH_REDUCED_STIMULUS_DELAY_CAP_MS : 800;
    const rawDelayMs = safeBossProp<unknown>(p, 'delayMs', undefined);
    const delayMs = this.reducedMotion
      ? 0
      : clamp(typeof rawDelayMs === 'number' && Number.isFinite(rawDelayMs) ? rawDelayMs : 0, 0, maxDelayMs);
    const safeEl = normalizeElement(safeBossProp<unknown>(p, 'element', 'water'), 'water');
    const rawArch = safeBossProp<unknown>(p, 'archetypeId', 'f3_abyss');
    const safeArch = typeof rawArch === 'string' ? (rawArch as BossStageArchetypeId) : 'f3_abyss';
    const rawPhase = safeBossProp<unknown>(p, 'phase', undefined);
    const resolvedPhase: 1 | 2 | 3 =
      rawPhase === 1 || rawPhase === 2 || rawPhase === 3
        ? rawPhase
        : safeArch === 'f5_abyss_fume'
          ? safeEl === 'wood'
            ? 3
            : safeEl === 'water'
              ? 2
              : 1
          : safeArch === 'f5_warden_brazier'
            ? safeEl === 'earth'
              ? 3
              : safeEl === 'fire'
                ? 2
                : 1
            : safeArch === 'f3_kiln' && safeEl === 'fire'
              ? 2
              : 1;
    const rawUltId = safeBossProp<unknown>(p, 'ultimateId', undefined);
    const safeUltId = typeof rawUltId === 'string' ? (rawUltId as BossStageUltimateId) : undefined;
    const name = trimStr(safeBossProp<unknown>(p, 'ultimateName', '')) || getBossPresentationMeta(safeArch, resolvedPhase, safeUltId, safeEl).ultimateName;
    const seed = hashVisualSeed(`ult:${safeArch}:${name}:${dmg}`);
    this.unleash.active = true; this.unleash.ageMs = 0; this.unleash.durMs = UNLEASH_MS; this.unleash.delayMs = delayMs; this.unleash.gen = this.stepGen;
    this.unleash.element = safeEl; this.unleash.head = `绝技倾泻 · 承伤 ${dmg}`;
    this.unleash.sub = hits > 0 ? `「${name}」· 命中 ${hits} 兽` : `「${name}」`;
    this.unleash.shakeSeed = seed;
    const rawTargetRow = safeBossProp<unknown>(p, 'targetRow', undefined);
    const explicitTargetRow: BattleRow | 'all' | undefined =
      rawTargetRow === 'front' || rawTargetRow === 'back' || rawTargetRow === 'all' ? rawTargetRow : undefined;
    this.unleash.targetRow =
      explicitTargetRow ??
      (resolvedPhase === 1 &&
      ((safeArch === 'f3_fume' && safeUltId === 'fume_blight') ||
        (safeArch === 'f5_abyss_fume' && safeUltId === 'abyss_fume_cataclysm')) &&
      hits === 1
        ? 'back'
        : 'all');
    const suppressFlash = safeBossProp<unknown>(p, 'suppressFlash', false) === true;
    if (this.reducedMotion || this.reducedStimulus || suppressFlash) {
      this.unleash.suppressFlash = true;
      this.unleash.flashPending = false;
    } else if (delayMs > 0) {
      this.unleash.suppressFlash = false;
      this.unleash.flashPending = true;
    } else {
      this.unleash.flashPending = false;
      if (this.elapsedMs - this.lastUnleashFlashMs < UNLEASH_FLASH_MIN_INTERVAL_MS) {
        this.unleash.suppressFlash = true;
      } else {
        this.unleash.suppressFlash = false;
        this.lastUnleashFlashMs = this.elapsedMs;
      }
    }
    if (!this.reducedMotion) {
      if (delayMs > 0) this.unleash.shakePending = true;
      else { this.unleash.shakePending = false; this.shake(6, 280, seed); }
    } else {
      this.unleash.shakePending = false;
    }
  }

  public triggerBossDefeated(p: { readonly isFinalBoss?: boolean; readonly archetypeId?: BossStageArchetypeId | string; readonly maxPhases?: 2 | 3; readonly outcome: 'slain' | 'pacted'; readonly bossName: string; readonly rewardSummary: string; readonly viewportWidth?: number; readonly viewportHeight?: number }): void {
    // Always clear phase, element-shift & unleash ceremonies on boss defeat — a lethal hit must never
    // render a phase plaque, 五行转相 badge/rings, or unleash banner alongside the victory banner.
    this.phase.active = false;
    this.phase.coalesced = false;
    this.elemShift.active = false;
    this.elemShift.chainLen = 0;
    this.unleash.active = false;
    this.unleash.flashPending = false;
    this.unleash.shakePending = false;
    // Clear stale prior-turn banners while preserving same-turn simultaneous ceremonies (e.g., lethal backlash interrupt).
    if (this.isStaleBanner(this.interrupt)) this.interrupt.active = false;
    if (this.isStaleBanner(this.summon)) this.summon.active = false;
    const outcome: 'slain' | 'pacted' = safeBossProp<unknown>(p, 'outcome', 'slain') === 'pacted' ? 'pacted' : 'slain';
    const name = trimStr(safeBossProp<unknown>(p, 'bossName', ''));
    const rawIsFinal = safeBossProp<unknown>(p, 'isFinalBoss', undefined);
    const rawMaxPhases = safeBossProp<unknown>(p, 'maxPhases', undefined);
    const rawArch = safeBossProp<unknown>(p, 'archetypeId', undefined);
    const isClimax =
      typeof rawIsFinal === 'boolean'
        ? rawIsFinal
        : rawMaxPhases === 3 || rawArch === 'f5_warden_brazier' || rawArch === 'f5_abyss_fume';
    this.defeat.active = true; this.defeat.ageMs = 0; this.defeat.durMs = DEFEAT_MS; this.defeat.gen = this.stepGen; this.defeat.outcome = outcome;
    this.defeat.head = isClimax ? (outcome === 'pacted' ? '终夜归契 · 破晓归亭' : '终夜伏诛 · 破晓归亭') : (outcome === 'pacted' ? '镇守归契 · 古庭解封' : '镇守伏诛 · 古庭解封');
    this.defeat.name = name; this.defeat.reward = trimStr(safeBossProp<unknown>(p, 'rewardSummary', ''));
    if (!this.reducedMotion) {
      const rawVw = safeBossProp<unknown>(p, 'viewportWidth', undefined);
      const rawVh = safeBossProp<unknown>(p, 'viewportHeight', undefined);
      const vw = typeof rawVw === 'number' && Number.isFinite(rawVw) && rawVw > 0 ? rawVw : VIEWPORT.width;
      const vh = typeof rawVh === 'number' && Number.isFinite(rawVh) && rawVh > 0 ? rawVh : VIEWPORT.height;
      this.burst(vw * 0.5, vh * 0.44, 16, PALETTE.amberBright, PALETTE.jadeBright, hashVisualSeed(`def:${outcome}:${name}`), 90, 260, 780);
    }
  }

  public update(dtMs: number): void {
    if (!Number.isFinite(dtMs) || dtMs <= 0) return;
    this.elapsedMs += dtMs;
    const dtSec = dtMs * 0.001;
    for (const s of this.slots) if (s.active && (s.ageMs += dtMs) >= (s.delayMs ?? 0) + s.durMs) s.active = false;
    if (this.unleash.active && this.unleash.flashPending && this.unleash.ageMs >= this.unleash.delayMs) {
      this.unleash.flashPending = false;
      const triggerTimeMs = this.elapsedMs - Math.max(0, this.unleash.ageMs - this.unleash.delayMs);
      if (this.reducedMotion || this.reducedStimulus || triggerTimeMs - this.lastUnleashFlashMs < UNLEASH_FLASH_MIN_INTERVAL_MS) {
        this.unleash.suppressFlash = true;
      } else {
        this.unleash.suppressFlash = false;
        this.lastUnleashFlashMs = triggerTimeMs;
      }
    }
    let delayedShakeJustStarted = false;
    if (this.unleash.active && this.unleash.shakePending && this.unleash.ageMs >= this.unleash.delayMs) {
      this.unleash.shakePending = false;
      if (!this.reducedMotion) {
        this.shake(6, 280, this.unleash.shakeSeed);
        this.shakeSt.ageMs = Math.max(0, this.unleash.ageMs - this.unleash.delayMs);
        delayedShakeJustStarted = true;
      }
    }
    const sk = this.shakeSt;
    if (sk.active) {
      if (!delayedShakeJustStarted) sk.ageMs += dtMs;
      if (this.reducedMotion || sk.ageMs >= sk.durMs) { sk.active = false; this.shakeOut.x = 0; this.shakeOut.y = 0; }
      else {
        const decay = (1 - clamp(sk.ageMs / sk.durMs, 0, 1)) ** 2; const maxA = this.reducedStimulus ? 1 : 6; const amp = Math.min(sk.amp, maxA);
        if (this.reducedStimulus) {
          const dirX = Math.cos(sk.px) >= 0 ? 1 : -1;
          const dirY = Math.sin(sk.py) >= 0 ? 1 : -1;
          const rx = clamp(dirX * amp * decay, -1, 1);
          const ry = clamp(dirY * amp * 0.72 * decay, -1, 1);
          this.shakeOut.x = rx === 0 ? 0 : rx;
          this.shakeOut.y = ry === 0 ? 0 : ry;
        } else {
          this.shakeOut.x = clamp(Math.sin(sk.ageMs * 0.058 + sk.px) * amp * decay, -maxA, maxA);
          this.shakeOut.y = clamp(Math.cos(sk.ageMs * 0.071 + sk.py) * amp * 0.72 * decay, -maxA, maxA);
        }
      }
    } else { this.shakeOut.x = 0; this.shakeOut.y = 0; }
    if (this.activeShards > 0) {
      let alive = 0; const damp = Math.pow(0.24, dtSec);
      const allowSpin = !this.reducedMotion && !this.reducedStimulus;
      for (const sh of this.shards) {
        if (!sh.active) continue;
        if ((sh.ageMs += dtMs) >= sh.durMs) { sh.active = false; continue; }
        sh.x += sh.vx * dtSec; sh.y += sh.vy * dtSec; sh.vx *= damp; sh.vy *= damp;
        if (allowSpin) sh.angle += sh.spin * dtSec;
        alive += 1;
      }
      this.activeShards = alive;
    }
  }

  public drawOverlay(ctx: CanvasRenderingContext2D, width: number = VIEWPORT.width, height: number = VIEWPORT.height): void {
    if (!hasOverlayCanvasContext(ctx) || !this.isActive() || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    ctx.save();
    try {
      setDash(ctx, DASH_EMPTY);
      const calmMotion = this.reducedMotion || this.reducedStimulus;
      this.interruptRect.active = false;
      this.unleashRect.active = false;
      this.elemShiftRect.active = false;
      this.phaseRect.active = false;
      this.defeatRect.active = false;
      let unleashBoxW = 0;
      let unleashBoxH = 0;
      if (this.unleash.active && !this.defeat.active) {
        const s = this.unleash;
        const effAge = s.ageMs - s.delayMs;
        if (effAge >= 0) {
          const a = envelopeAlpha(effAge, s.durMs, 55, 540);
          if (a > 0.02) {
            const unleashCy = this.resolveUnleashCenterY(height);
            unleashBoxW = computeCardBoxWidth(ctx, width, 260, s.head, FONT_SERIF_22, 22, s.sub, false, '');
            unleashBoxH = computeCardBoxHeight(s.sub.length > 0, false, false);
            const halfW = unleashBoxW * 0.5;
            const halfH = unleashBoxH * 0.5;
            const cx = clampCenter(width * 0.5, Math.ceil(halfW + 3), width);
            this.unleashRect.active = true;
            this.unleashRect.x1 = cx - halfW;
            this.unleashRect.y1 = unleashCy - halfH;
            this.unleashRect.x2 = cx + halfW;
            this.unleashRect.y2 = unleashCy + halfH;
          }
        }
      }
      let interruptTopY: number | null = null;
      let interruptCy = 0;
      let interruptScale = 1;
      let interruptAlpha = 0;
      let interruptBoxW = 0;
      let interruptBoxH = 0;
      if (this.interrupt.active) {
        const s = this.interrupt;
        const t = clamp(s.ageMs / Math.max(1, s.durMs), 0, 1);
        interruptAlpha = envelopeAlpha(s.ageMs, s.durMs, s.durMs * 0.16, s.durMs * 0.74);
        if (interruptAlpha > 0.02) {
          interruptScale = calmMotion ? 1 : t < 0.18 ? 1.12 - 0.12 * easeOutCubic(t / 0.18) : 1;
          interruptCy = this.resolveInterruptCenterY(height);
          interruptBoxW = computeCardBoxWidth(ctx, width, 280, s.head, FONT_SERIF_22, 22, s.sub, false, '', calmMotion ? 1 : 1.12);
          interruptBoxH = computeCardBoxHeight(s.sub.length > 0, false, false);
          const effHalfH = Math.ceil(interruptBoxH * 0.5 * interruptScale);
          interruptTopY = interruptCy - effHalfH;
          const hw = interruptBoxW * 0.5;
          const cx = clampCenter(s.x, Math.ceil((hw + 3) * interruptScale), width);
          const halfW = hw * interruptScale;
          this.interruptRect.active = true;
          this.interruptRect.x1 = cx - halfW;
          this.interruptRect.y1 = interruptCy - effHalfH;
          this.interruptRect.x2 = cx + halfW;
          this.interruptRect.y2 = interruptCy + effHalfH;
        }
      }
      let phaseAlpha = 0;
      let phaseScale = 1;
      let phaseCenterY = 0;
      let phaseBoxW = 0;
      let phaseBoxH = 0;
      if (this.phase.active && !this.defeat.active) {
        const s = this.phase;
        phaseAlpha = envelopeAlpha(s.ageMs, s.durMs, 180, 680);
        if (phaseAlpha > 0.02) {
          phaseScale = calmMotion ? 1 : s.ageMs < 180 ? 1.10 - 0.10 * easeOutCubic(clamp(s.ageMs / 180, 0, 1)) : 1;
          phaseCenterY = this.resolvePhaseCenterY(height, interruptTopY);
          phaseBoxW = computeCardBoxWidth(ctx, width, 340, s.title, FONT_SERIF_24, 24, s.detail, true, '', calmMotion ? 1 : 1.1);
          phaseBoxH = computeCardBoxHeight(s.detail.length > 0, false, true);
          const hw = phaseBoxW * 0.5;
          const cx = clampCenter(width * 0.5, Math.ceil((hw + 3) * phaseScale), width);
          const halfW = hw * phaseScale;
          const halfH = Math.ceil(phaseBoxH * 0.5 * phaseScale);
          this.phaseRect.active = true;
          this.phaseRect.x1 = cx - halfW;
          this.phaseRect.y1 = phaseCenterY - halfH;
          this.phaseRect.x2 = cx + halfW;
          this.phaseRect.y2 = phaseCenterY + halfH;
        }
      }
      let defeatAlpha = 0;
      let defeatCenterY = 0;
      let defeatBoxW = 0;
      let defeatBoxH = 0;
      if (this.defeat.active) {
        const s = this.defeat;
        defeatAlpha = envelopeAlpha(s.ageMs, s.durMs, 220, 960);
        if (defeatAlpha > 0.02) {
          defeatCenterY = this.resolveDefeatCenterY(height, interruptTopY);
          defeatBoxW = computeCardBoxWidth(ctx, width, 380, s.head, FONT_SERIF_24, 24, s.name, false, s.reward);
          defeatBoxH = computeCardBoxHeight(s.name.length > 0, s.reward.length > 0, false);
          const halfW = defeatBoxW * 0.5;
          const halfH = defeatBoxH * 0.5;
          const cx = clampCenter(width * 0.5, Math.ceil(halfW + 3), width);
          this.defeatRect.active = true;
          this.defeatRect.x1 = cx - halfW;
          this.defeatRect.y1 = defeatCenterY - halfH;
          this.defeatRect.x2 = cx + halfW;
          this.defeatRect.y2 = defeatCenterY + halfH;
        }
      }
      if (this.elemShift.active && !this.defeat.active) {
        this.computeElementShiftBadgeRect(ctx, width, height);
      }
      if (this.elemShift.active && !this.defeat.active) this.drawElementShiftRings(ctx, width, height);
      if (!this.reducedMotion && this.activeShards > 0) this.drawShards(ctx);
      if (this.unleash.active && !this.defeat.active) this.drawUnleash(ctx, width, height, unleashBoxW > 0 ? unleashBoxW : undefined, unleashBoxH > 0 ? unleashBoxH : undefined);
      if (this.summon.active) this.drawSummon(ctx, width, height);
      if (this.interrupt.active && interruptAlpha > 0.02) {
        const s = this.interrupt;
        this.drawCard(ctx, width, s.x, interruptCy, interruptScale, interruptAlpha, 280, s.head, FONT_SERIF_22, 22, s.sub, PALETTE.jadeBright, PALETTE.jadeBright, AMBER_INNER, JADE_GLOW, undefined, undefined, undefined, false, interruptBoxW, interruptBoxH);
      }
      if (this.phase.active && !this.defeat.active && phaseAlpha > 0.02) {
        const s = this.phase;
        this.phaseSealRef.numeral = s.numeral;
        this.phaseSealRef.bg = s.sealBg;
        this.drawCard(ctx, width, width * 0.5, phaseCenterY, phaseScale, phaseAlpha, 340, s.title, FONT_SERIF_24, 24, s.detail, PALETTE.textPrimary, PALETTE.amberPrimary, AMBER_INNER, undefined, undefined, this.phaseSealRef, undefined, true, phaseBoxW, phaseBoxH);
      }
      if (this.elemShift.active && !this.defeat.active) this.drawElementShiftBadge(ctx, width, height);
      if (this.defeat.active && defeatAlpha > 0.02) {
        const s = this.defeat;
        const acc = s.outcome === 'pacted' ? PALETTE.jadeBright : PALETTE.amberPrimary;
        let third: { readonly text: string; readonly color: string } | undefined;
        if (s.reward.length > 0) {
          this.defeatThirdRef.text = s.reward;
          this.defeatThirdRef.color = PALETTE.jadeBright;
          third = this.defeatThirdRef;
        }
        this.drawCard(ctx, width, width * 0.5, defeatCenterY, 1, defeatAlpha, 380, s.head, FONT_SERIF_24, 24, s.name, PALETTE.textSecondary, acc, AMBER_INNER, undefined, s.outcome === 'pacted' ? PALETTE.jadeBright : PALETTE.amberBright, undefined, third, false, defeatBoxW, defeatBoxH);
      }
    } finally { ctx.restore(); }
  }

  private resolveInterruptCenterY(h: number): number {
    const calmMotion = this.reducedMotion || this.reducedStimulus;
    const topHalfH = calmMotion ? INTERRUPT_HALF_H : INTERRUPT_PEAK_HALF_H;
    const safeBottom = resolveBannerSafeBottomY(h, topHalfH);
    let minTop = BOSS_HUD_SAFE_TOP_Y;
    const unleashVisible = this.unleash.active && !this.defeat.active && this.unleash.ageMs >= this.unleash.delayMs;
    if (unleashVisible) {
      const unleashBot = this.resolveUnleashCenterY(h) + UNLEASH_HALF_H;
      if (unleashBot + BANNER_STACK_GAP > minTop) minTop = unleashBot + BANNER_STACK_GAP;
    }
    let cy = clampBannerCenterY(this.interrupt.y - 118, topHalfH, minTop, safeBottom);
    if (this.phase.active && !this.defeat.active && !unleashVisible) {
      const phaseHalfH = calmMotion ? PHASE_HALF_H : PHASE_PEAK_HALF_H;
      const phasePrefY = h * 0.49;
      const minSep = topHalfH + phaseHalfH + BANNER_STACK_GAP;
      if (Math.abs(cy - phasePrefY) < minSep) {
        cy = clampBannerCenterY(phasePrefY - minSep, topHalfH, minTop, safeBottom);
      }
    } else if (this.defeat.active) {
      const defeatMaxTop = resolveBannerSafeBottomY(h, DEFEAT_HALF_H) - DEFEAT_HALF_H * 2;
      const maxInterruptCy = defeatMaxTop - BANNER_STACK_GAP - topHalfH;
      if (cy > maxInterruptCy) {
        cy = clampBannerCenterY(maxInterruptCy, topHalfH, minTop, safeBottom);
      }
    }
    return cy;
  }

  private resolveUnleashCenterY(h: number): number {
    const hasLowerCard = this.phase.active || this.interrupt.active;
    const safeBottom = resolveBannerSafeBottomY(h, UNLEASH_HALF_H);
    return clampBannerCenterY(hasLowerCard ? h * 0.27 : h * 0.34, UNLEASH_HALF_H, BOSS_HUD_SAFE_TOP_Y, safeBottom);
  }

  private resolvePhaseCenterY(h: number, interruptTopY: number | null): number {
    const phaseHalfH = this.reducedMotion || this.reducedStimulus ? PHASE_HALF_H : PHASE_PEAK_HALF_H;
    const safeBottom = resolveBannerSafeBottomY(h, phaseHalfH);
    const unleashVisible = this.unleash.active && !this.defeat.active && this.unleash.ageMs >= this.unleash.delayMs;
    const hasUpperBanner = interruptTopY !== null || unleashVisible;
    const preferred = hasUpperBanner ? h * 0.49 : h * 0.43;
    let minTop = BOSS_HUD_SAFE_TOP_Y;
    if (unleashVisible) {
      const unleashBot = this.resolveUnleashCenterY(h) + UNLEASH_HALF_H;
      if (unleashBot + BANNER_STACK_GAP > minTop) minTop = unleashBot + BANNER_STACK_GAP;
    }
    if (interruptTopY !== null) {
      const interruptBot = this.interruptRect.active
        ? this.interruptRect.y2
        : interruptTopY + INTERRUPT_HALF_H * 2;
      if (interruptTopY < preferred + phaseHalfH && interruptBot + BANNER_STACK_GAP > minTop) {
        minTop = interruptBot + BANNER_STACK_GAP;
      }
    }
    return clampBannerCenterY(preferred, phaseHalfH, minTop, safeBottom);
  }

  private resolveDefeatCenterY(h: number, interruptTopY: number | null): number {
    const safeBottom = resolveBannerSafeBottomY(h, DEFEAT_HALF_H);
    let minTop = BOSS_HUD_SAFE_TOP_Y;
    if (interruptTopY !== null) {
      const interruptBot = this.interruptRect.active
        ? this.interruptRect.y2
        : interruptTopY + INTERRUPT_HALF_H * 2;
      if (interruptBot + BANNER_STACK_GAP > minTop) minTop = interruptBot + BANNER_STACK_GAP;
    }
    return clampBannerCenterY(h * 0.44, DEFEAT_HALF_H, minTop, safeBottom);
  }

  private shardCap(): number { return this.reducedMotion ? 0 : this.reducedStimulus ? 6 : 16; }
  private trimShards(cap: number): void {
    const safeCap = Math.max(0, Math.min(SHARD_POOL_CAP, Math.floor(cap)));
    // Pass 1: evict out-of-cap slots (>= safeCap) downward so fresh reduced-stimulus shards in 0..safeCap-1 survive.
    for (let i = SHARD_POOL_CAP - 1; i >= safeCap && this.activeShards > safeCap; i -= 1) {
      const s = this.shards[i];
      if (s !== undefined && s.active) {
        s.active = false;
        this.activeShards -= 1;
      }
    }
    // Pass 2: if still over cap, evict remaining excess from 0..safeCap-1.
    for (let i = 0; i < safeCap && this.activeShards > safeCap; i += 1) {
      const s = this.shards[i];
      if (s !== undefined && s.active) {
        s.active = false;
        this.activeShards -= 1;
      }
    }
  }
  private shake(amp: number, durMs: number, seed: number): void {
    if (this.reducedMotion) return;
    const rng = createVisualRng(seed ^ 0x51a7c0de);
    Object.assign(this.shakeSt, { active: true, ageMs: 0, durMs: Math.max(1, durMs), amp: clamp(amp, 0, this.reducedStimulus ? 1 : 6), px: rng() * Math.PI * 2, py: rng() * Math.PI * 2 });
  }
  private burst(ox: number, oy: number, count: number, c1: string, c2: string, seed: number, vMin: number, vMax: number, durMs: number): void {
    const cap = this.shardCap(); if (cap <= 0 || count <= 0) return;
    const rng = createVisualRng(seed); const n = Math.min(count, cap);
    for (let i = 0; i < n; i += 1) {
      const idx = this.shardCursor % cap; this.shardCursor = (idx + 1) % cap;
      const sh = this.shards[idx]; if (sh === undefined) continue;
      if (!sh.active) this.activeShards += 1;
      const a = (Math.PI * 2 * i) / n + (rng() - 0.5) * 0.42; const v = vMin + rng() * Math.max(1, vMax - vMin);
      Object.assign(sh, { active: true, ageMs: 0, durMs: durMs * (0.82 + rng() * 0.36), x: ox + (rng() - 0.5) * 8, y: oy + (rng() - 0.5) * 8, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: 4.2 + rng() * 3.8, angle: rng() * Math.PI * 2, spin: (rng() - 0.5) * 9, color: i % 2 === 0 ? c1 : c2 });
    }
    this.trimShards(cap);
  }
  private drawShards(ctx: CanvasRenderingContext2D): void {
    if (typeof ctx.translate !== 'function' || typeof ctx.rotate !== 'function') return;
    const baseAlpha = readBaseAlpha(ctx);
    const stimulusAlpha = this.reducedStimulus ? 0.65 : 1;
    for (const sh of this.shards) {
      if (!sh.active) continue;
      const t = clamp(sh.ageMs / Math.max(1, sh.durMs), 0, 1); const alpha = clamp((1 - t) * (1 - t * 0.35) * stimulusAlpha, 0, 1); const s = sh.size * (1 - t * 0.35);
      if (alpha <= 0.02 || s <= 0.5) continue;
      ctx.save();
      try { writeBaseAlphaSafe(ctx, baseAlpha * alpha); ctx.translate(sh.x, sh.y); ctx.rotate(sh.angle); traceDiamond(ctx, 0, 0, s * 1.25, s * 0.65); paint(ctx, sh.color, PALETTE.inkDeep, 1); }
      finally { ctx.restore(); writeBaseAlphaSafe(ctx, baseAlpha); }
    }
  }

  private drawCard(
    ctx: CanvasRenderingContext2D, w: number, ax: number, cy: number, scale: number, alpha: number, minW: number,
    head: string, headFont: string, headPx: number, sub: string, subColor: string,
    outer: string, inner: string, glow?: string, stud?: string,
    seal?: { readonly numeral: string; readonly bg: string }, third?: { readonly text: string; readonly color: string }, flank = false,
    preBoxW?: number, preBoxH?: number,
  ): void {
    const hasSub = sub.length > 0; const has3 = third !== undefined && third.text.length > 0;
    const hasSeal = seal !== undefined;
    const subFont = hasSeal ? FONT_SANS_14_B : FONT_SANS_13_B;
    const boxW = preBoxW !== undefined && Number.isFinite(preBoxW) && preBoxW > 0
      ? preBoxW
      : computeCardBoxWidth(ctx, w, minW, head, headFont, headPx, sub, hasSeal, has3 ? third.text : '', scale > 1 ? scale : 1);
    const boxH = preBoxH !== undefined && Number.isFinite(preBoxH) && preBoxH > 0
      ? preBoxH
      : computeCardBoxHeight(hasSub, has3, hasSeal);
    const hw = boxW * 0.5; const hh = boxH * 0.5; const ch = hasSeal || stud ? 9 : 7;
    if (typeof ctx.translate !== 'function') return;
    const baseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      writeBaseAlphaSafe(ctx, baseAlpha * alpha); ctx.translate(clampCenter(ax, Math.ceil((hw + 3) * scale), w), cy); if (scale !== 1 && typeof ctx.scale === 'function') ctx.scale(scale, scale);
      if (flank) {
        const fLen = Math.min(Math.max(0, (w * 0.5 - VIEWPORT.safePadding) / scale - hw - 14), clamp(w * 0.10, 24, 110));
        if (fLen > 8) { ctx.beginPath(); ctx.moveTo(-hw - 10, 0); ctx.lineTo(-hw - 10 - fLen, 0); ctx.moveTo(hw + 10, 0); ctx.lineTo(hw + 10 + fLen, 0); paint(ctx, null, PALETTE.amberPrimary, 2); }
      }
      traceChamfer(ctx, -hw - 3, -hh + 2, boxW + 6, boxH + 4, ch + 1); paint(ctx, SHADOW_BG);
      traceChamfer(ctx, -hw, -hh, boxW, boxH, ch); paint(ctx, BANNER_BG, outer, 2.2);
      if (glow !== undefined) paint(ctx, glow);
      traceChamfer(ctx, -hw + 4, -hh + 4, boxW - 8, boxH - 8, Math.max(3, ch - 3)); paint(ctx, null, inner, 1);
      if (stud !== undefined) { traceDiamond(ctx, -hw + 14, 0, 5, 5); paint(ctx, stud); traceDiamond(ctx, hw - 14, 0, 5, 5); paint(ctx, stud); }
      if (seal) { traceDiamond(ctx, -hw + 30, 0, 16, 16); paint(ctx, seal.bg, PALETTE.inkDeep, 1.2); drawText(ctx, FONT_SERIF_14, seal.numeral, -hw + 30, 0.5, PALETTE.textOnAmber, 'center', 0, 24); }
      const tx = hasSeal ? 12 : 0; const maxTW = Math.max(90, boxW - (hasSeal ? 76 : 40));
      drawText(ctx, headFont, head, tx, hasSub && has3 ? -22 : hasSub || has3 ? (hasSeal ? -13 : -10) : 0.5, PALETTE.amberBright, 'center', 3.6, maxTW);
      if (hasSub) {
        if (hasSeal) { ctx.fillStyle = PALETTE.amberPrimary; ctx.fillRect(tx - Math.min(maxTW * 0.42, 110), 4, Math.min(maxTW * 0.84, 220), 1); }
        drawText(ctx, subFont, sub, tx, has3 ? 5 : (hasSeal ? 20 : 15.5), subColor, 'center', 2.4, maxTW);
      }
      if (has3) { const rh = Math.min(maxTW * 0.45, 160); ctx.fillStyle = PALETTE.amberPrimary; ctx.fillRect(-rh, hasSub ? 17 : 6, rh * 2, 1); drawText(ctx, FONT_SANS_14_B, third.text, 0, hasSub ? 31 : 22, third.color, 'center', 2.6, maxTW); }
    } finally { ctx.restore(); writeBaseAlphaSafe(ctx, baseAlpha); }
  }

  private resolveElementShiftAlpha(): number {
    const s = this.elemShift;
    return this.reducedMotion
      ? (s.ageMs <= s.durMs * 0.8 ? 1 : envelopeAlpha(s.ageMs, s.durMs, 0, s.durMs * 0.8))
      : envelopeAlpha(s.ageMs, s.durMs, 110, 620);
  }

  private drawElementShiftRings(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const s = this.elemShift; const t = clamp(s.ageMs / Math.max(1, s.durMs), 0, 1);
    const alpha = this.resolveElementShiftAlpha();
    if (alpha <= 0.02 || this.reducedMotion || typeof ctx.arc !== 'function') return;
    const cx = clamp(s.x, 40, Math.max(40, w - 40)); const cy = clamp(s.y, 40, Math.max(40, h - 40));
    const fromColor = safeElementColor(s.fromElement, PALETTE.amberPrimary);
    const toColor = safeElementColor(s.toElement, PALETTE.amberBright);
    const baseAlpha = readBaseAlpha(ctx);
    let dashed = false;
    ctx.save();
    try {
      if (this.reducedStimulus) {
        writeBaseAlphaSafe(ctx, baseAlpha * alpha * 0.45);
        ctx.beginPath(); ctx.arc(cx, cy, 48, 0, Math.PI * 2);
        paint(ctx, null, toColor, 2);
      } else {
        if (t < 0.48) {
          const ft = easeOutCubic(clamp(t / 0.48, 0, 1));
          writeBaseAlphaSafe(ctx, baseAlpha * alpha * (1 - ft * 0.55) * 0.78);
          ctx.beginPath(); ctx.arc(cx, cy, 26 + 34 * ft, 0, Math.PI * 2);
          paint(ctx, safeWaveFill(s.fromElement, null), fromColor, 2.4);
        }
        const tt = easeOutCubic(clamp((t - 0.16) / 0.84, 0, 1));
        if (tt > 0.01) {
          const r = 24 + 52 * tt;
          writeBaseAlphaSafe(ctx, baseAlpha * alpha * 0.86);
          ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
          paint(ctx, safeWaveFill(s.toElement, null), toColor, 2.6);
          dashed = true;
          setDash(ctx, DASH_SUMMON);
          ctx.beginPath(); ctx.arc(cx, cy, r * 0.74, 0, Math.PI * 2);
          paint(ctx, null, PALETTE.amberBright, 1.4);
        }
      }
    } finally {
      ctx.restore();
      if (dashed) setDash(ctx, DASH_EMPTY);
      writeBaseAlphaSafe(ctx, baseAlpha);
    }
  }

  private shiftBadgeOverlapsBlocker(candY: number, badgeH: number, blockerCount: number, margin = 6): boolean {
    for (let i = 0; i < blockerCount; i += 1) {
      if (candY + badgeH > this.shiftBlockerTop[i]! - margin && candY < this.shiftBlockerBot[i]! + margin) {
        return true;
      }
    }
    return false;
  }

  private shiftBadgeOverlapsBlocker2D(
    candX: number,
    candY: number,
    badgeW: number,
    badgeH: number,
    blockerCount: number,
    marginX: number,
    marginY: number,
  ): boolean {
    const candR = candX + badgeW;
    const candB = candY + badgeH;
    for (let i = 0; i < blockerCount; i += 1) {
      if (
        candR > this.shiftBlockerLeft[i]! - marginX &&
        candX < this.shiftBlockerRight[i]! + marginX &&
        candB > this.shiftBlockerTop[i]! - marginY &&
        candY < this.shiftBlockerBot[i]! + marginY
      ) {
        return true;
      }
    }
    return false;
  }

  private findElementShiftSidestep(
    preferredX: number,
    preferredY: number,
    bw: number,
    badgeH: number,
    minSafeX: number,
    maxSafeX: number,
    minSafeY: number,
    maxSafeY: number,
    blockerCount: number,
    preferRight: boolean,
    marginX: number,
    marginY: number,
  ): boolean {
    let yCandCount = 0;
    this.shiftYFallbackCandidates[yCandCount] = preferredY; yCandCount += 1;
    this.shiftYFallbackCandidates[yCandCount] = minSafeY; yCandCount += 1;
    this.shiftYFallbackCandidates[yCandCount] = maxSafeY; yCandCount += 1;
    for (let i = 0; i < blockerCount; i += 1) {
      this.shiftYFallbackCandidates[yCandCount] = clamp(Math.round(this.shiftBlockerTop[i]!), minSafeY, maxSafeY); yCandCount += 1;
      this.shiftYFallbackCandidates[yCandCount] = clamp(Math.round(this.shiftBlockerBot[i]! - badgeH), minSafeY, maxSafeY); yCandCount += 1;
    }

    let found = false;
    let bestX = preferredX;
    let bestY = preferredY;
    let bestYDist = Number.POSITIVE_INFINITY;
    let bestXDist = Number.POSITIVE_INFINITY;
    let bestOnBossSide = false;

    for (let yi = 0; yi < yCandCount; yi += 1) {
      const cyCand = clamp(this.shiftYFallbackCandidates[yi]!, minSafeY, maxSafeY);
      let xCandCount = 0;
      this.shiftXCandidates[xCandCount] = preferredX; xCandCount += 1;
      for (let i = 0; i < blockerCount; i += 1) {
        if (cyCand + badgeH > this.shiftBlockerTop[i]! - marginY && cyCand < this.shiftBlockerBot[i]! + marginY) {
          this.shiftXCandidates[xCandCount] = Math.ceil(this.shiftBlockerRight[i]! + marginX); xCandCount += 1;
          this.shiftXCandidates[xCandCount] = Math.floor(this.shiftBlockerLeft[i]! - marginX - bw); xCandCount += 1;
        }
      }
      this.shiftXCandidates[xCandCount] = maxSafeX; xCandCount += 1;
      this.shiftXCandidates[xCandCount] = minSafeX; xCandCount += 1;

      for (let xi = 0; xi < xCandCount; xi += 1) {
        const cxCand = clamp(this.shiftXCandidates[xi]!, minSafeX, maxSafeX);
        if (this.shiftBadgeOverlapsBlocker2D(cxCand, cyCand, bw, badgeH, blockerCount, marginX, marginY)) {
          continue;
        }
        const yDist = Math.abs(cyCand - preferredY);
        const xDist = Math.abs(cxCand - preferredX);
        const onBossSide = preferRight ? cxCand >= preferredX : cxCand <= preferredX;
        const isBetter =
          !found ||
          yDist < bestYDist - 0.5 ||
          (Math.abs(yDist - bestYDist) <= 0.5 &&
            (xDist < bestXDist - 0.5 ||
              (Math.abs(xDist - bestXDist) <= 0.5 && onBossSide && !bestOnBossSide)));
        if (isBetter) {
          found = true;
          bestX = cxCand;
          bestY = cyCand;
          bestYDist = yDist;
          bestXDist = xDist;
          bestOnBossSide = onBossSide;
        }
      }
    }

    if (found) {
      this.elemShiftRect.active = true;
      this.elemShiftRect.x1 = bestX;
      this.elemShiftRect.y1 = bestY;
      this.elemShiftRect.x2 = bestX + bw;
      this.elemShiftRect.y2 = bestY + badgeH;
    }
    return found;
  }

  private calcShiftOverlapArea(
    candX: number,
    candY: number,
    badgeW: number,
    badgeH: number,
    blockerCount: number,
  ): number {
    const candR = candX + badgeW;
    const candB = candY + badgeH;
    let area = 0;
    for (let i = 0; i < blockerCount; i += 1) {
      const ox = Math.min(candR, this.shiftBlockerRight[i]!) - Math.max(candX, this.shiftBlockerLeft[i]!);
      if (ox <= 0) continue;
      const oy = Math.min(candB, this.shiftBlockerBot[i]!) - Math.max(candY, this.shiftBlockerTop[i]!);
      if (oy <= 0) continue;
      area += ox * oy;
    }
    return area;
  }

  private findElementShiftNarrowedFlank(
    preferredY: number,
    bw: number,
    badgeH: number,
    minSafeX: number,
    maxRightX: number,
    minSafeY: number,
    maxSafeY: number,
    blockerCount: number,
    preferRight: boolean,
    marginX: number,
    marginY: number,
  ): boolean {
    const MIN_FLANK_W = 120;
    let yCandCount = 0;
    this.shiftYFallbackCandidates[yCandCount] = preferredY; yCandCount += 1;
    this.shiftYFallbackCandidates[yCandCount] = minSafeY; yCandCount += 1;
    this.shiftYFallbackCandidates[yCandCount] = maxSafeY; yCandCount += 1;
    for (let i = 0; i < blockerCount; i += 1) {
      this.shiftYFallbackCandidates[yCandCount] = clamp(Math.round(this.shiftBlockerTop[i]!), minSafeY, maxSafeY); yCandCount += 1;
      this.shiftYFallbackCandidates[yCandCount] = clamp(Math.round(this.shiftBlockerBot[i]! - badgeH), minSafeY, maxSafeY); yCandCount += 1;
    }

    let found = false;
    let bestX = minSafeX;
    let bestY = preferredY;
    let bestW = 0;
    let bestAvailW = 0;
    let bestYDist = Number.POSITIVE_INFINITY;
    let bestOnBossSide = false;

    for (let yi = 0; yi < yCandCount; yi += 1) {
      const cyCand = clamp(this.shiftYFallbackCandidates[yi]!, minSafeY, maxSafeY);
      let minLeft = maxRightX;
      let maxRight = minSafeX;
      let anyVert = false;
      for (let i = 0; i < blockerCount; i += 1) {
        if (cyCand + badgeH > this.shiftBlockerTop[i]! - marginY && cyCand < this.shiftBlockerBot[i]! + marginY) {
          if (this.shiftBlockerLeft[i]! < minLeft) minLeft = this.shiftBlockerLeft[i]!;
          if (this.shiftBlockerRight[i]! > maxRight) maxRight = this.shiftBlockerRight[i]!;
          anyVert = true;
        }
      }
      if (!anyVert) continue;

      const leftAvailW = Math.floor(minLeft - marginX - minSafeX);
      if (leftAvailW >= MIN_FLANK_W) {
        const fitW = Math.min(bw, leftAvailW);
        const candX = Math.max(minSafeX, Math.floor(minLeft - marginX - fitW));
        if (!this.shiftBadgeOverlapsBlocker2D(candX, cyCand, fitW, badgeH, blockerCount, marginX, marginY)) {
          const yDist = Math.abs(cyCand - preferredY);
          const onBossSide = !preferRight;
          const isBetter =
            !found ||
            fitW > bestW ||
            (fitW === bestW &&
              (leftAvailW > bestAvailW ||
                (leftAvailW === bestAvailW &&
                  (yDist < bestYDist - 0.5 ||
                    (Math.abs(yDist - bestYDist) <= 0.5 && onBossSide && !bestOnBossSide)))));
          if (isBetter) {
            found = true;
            bestX = candX;
            bestY = cyCand;
            bestW = fitW;
            bestAvailW = leftAvailW;
            bestYDist = yDist;
            bestOnBossSide = onBossSide;
          }
        }
      }

      const rightStartX = Math.ceil(maxRight + marginX);
      const rightAvailW = Math.floor(maxRightX - rightStartX);
      if (rightAvailW >= MIN_FLANK_W) {
        const fitW = Math.min(bw, rightAvailW);
        const candX = rightStartX;
        if (
          candX + fitW <= maxRightX &&
          !this.shiftBadgeOverlapsBlocker2D(candX, cyCand, fitW, badgeH, blockerCount, marginX, marginY)
        ) {
          const yDist = Math.abs(cyCand - preferredY);
          const onBossSide = preferRight;
          const isBetter =
            !found ||
            fitW > bestW ||
            (fitW === bestW &&
              (rightAvailW > bestAvailW ||
                (rightAvailW === bestAvailW &&
                  (yDist < bestYDist - 0.5 ||
                    (Math.abs(yDist - bestYDist) <= 0.5 && onBossSide && !bestOnBossSide)))));
          if (isBetter) {
            found = true;
            bestX = candX;
            bestY = cyCand;
            bestW = fitW;
            bestAvailW = rightAvailW;
            bestYDist = yDist;
            bestOnBossSide = onBossSide;
          }
        }
      }
    }

    if (found) {
      this.elemShiftRect.active = true;
      this.elemShiftRect.x1 = bestX;
      this.elemShiftRect.y1 = bestY;
      this.elemShiftRect.x2 = bestX + bestW;
      this.elemShiftRect.y2 = bestY + badgeH;
    }
    return found;
  }

  private computeElementShiftBadgeRect(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const s = this.elemShift; const t = clamp(s.ageMs / Math.max(1, s.durMs), 0, 1);
    const alpha = this.resolveElementShiftAlpha();
    if (alpha <= 0.02) { this.elemShiftRect.active = false; return; }
    const cx = clamp(s.x, 40, Math.max(40, w - 40)); const cy = clamp(s.y, 40, Math.max(40, h - 40));
    const badgeH = 28; const emblemPad = 24;
    const bw = clamp(measurePx(ctx, FONT_SANS_14_B, s.badge, 14) + 24 + emblemPad, 140, Math.max(140, w - VIEWPORT.safePadding * 2));
    const minSafeX = VIEWPORT.safePadding;
    const maxRightX = Math.max(minSafeX, w - VIEWPORT.safePadding);
    const maxSafeX = Math.max(minSafeX, maxRightX - bw);
    const bx = clamp(Math.round(cx - bw * 0.5), minSafeX, maxSafeX);
    const floatY = this.reducedMotion || this.reducedStimulus ? 0 : -4 * easeOutCubic(t);
    const minSafeY = BOSS_HUD_SAFE_TOP_Y;
    const maxSafeY = Math.max(minSafeY, resolveBattleBannerBottomY(h) - badgeH);
    let blockerCount = 0;
    if (this.unleashRect.active) {
      this.shiftBlockerLeft[blockerCount] = this.unleashRect.x1;
      this.shiftBlockerRight[blockerCount] = this.unleashRect.x2;
      this.shiftBlockerTop[blockerCount] = this.unleashRect.y1;
      this.shiftBlockerBot[blockerCount] = this.unleashRect.y2;
      blockerCount += 1;
    }
    if (this.interruptRect.active) {
      this.shiftBlockerLeft[blockerCount] = this.interruptRect.x1;
      this.shiftBlockerRight[blockerCount] = this.interruptRect.x2;
      this.shiftBlockerTop[blockerCount] = this.interruptRect.y1;
      this.shiftBlockerBot[blockerCount] = this.interruptRect.y2;
      blockerCount += 1;
    }
    if (this.phaseRect.active) {
      this.shiftBlockerLeft[blockerCount] = this.phaseRect.x1;
      this.shiftBlockerRight[blockerCount] = this.phaseRect.x2;
      this.shiftBlockerTop[blockerCount] = this.phaseRect.y1;
      this.shiftBlockerBot[blockerCount] = this.phaseRect.y2;
      blockerCount += 1;
    }
    const preferredY = clamp(Math.round(cy - 104 - badgeH * 0.5 + floatY), minSafeY, maxSafeY);
    let by = preferredY;
    if (this.shiftBadgeOverlapsBlocker(by, badgeH, blockerCount, 6)) {
      let candCount = 0;
      for (let i = 0; i < blockerCount; i += 1) {
        this.shiftCandidates[candCount] = Math.round(this.shiftBlockerTop[i]! - 8 - badgeH);
        candCount += 1;
        this.shiftCandidates[candCount] = Math.round(this.shiftBlockerBot[i]! + 8);
        candCount += 1;
      }
      let bestY = -1;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < candCount; i += 1) {
        const c = clamp(this.shiftCandidates[i]!, minSafeY, maxSafeY);
        if (this.shiftBadgeOverlapsBlocker(c, badgeH, blockerCount, 6)) {
          continue;
        }
        const dist = Math.abs(c - preferredY);
        if (dist < bestDist) {
          bestDist = dist;
          bestY = c;
        }
      }
      if (bestY < 0) {
        for (let i = 0; i < blockerCount; i += 1) {
          const above = clamp(Math.floor(this.shiftBlockerTop[i]! - badgeH), minSafeY, maxSafeY);
          if (!this.shiftBadgeOverlapsBlocker(above, badgeH, blockerCount, 0)) {
            const d = Math.abs(above - preferredY);
            if (d < bestDist) { bestDist = d; bestY = above; }
          }
          const below = clamp(Math.ceil(this.shiftBlockerBot[i]!), minSafeY, maxSafeY);
          if (!this.shiftBadgeOverlapsBlocker(below, badgeH, blockerCount, 0)) {
            const d = Math.abs(below - preferredY);
            if (d < bestDist) { bestDist = d; bestY = below; }
          }
        }
      }
      if (bestY >= 0) {
        by = bestY;
      } else {
        const preferRight = cx >= w * 0.5;
        if (
          this.findElementShiftSidestep(bx, preferredY, bw, badgeH, minSafeX, maxSafeX, minSafeY, maxSafeY, blockerCount, preferRight, 8, 6) ||
          this.findElementShiftSidestep(bx, preferredY, bw, badgeH, minSafeX, maxSafeX, minSafeY, maxSafeY, blockerCount, preferRight, 0, 0) ||
          this.findElementShiftNarrowedFlank(preferredY, bw, badgeH, minSafeX, maxRightX, minSafeY, maxSafeY, blockerCount, preferRight, 6, 4) ||
          this.findElementShiftNarrowedFlank(preferredY, bw, badgeH, minSafeX, maxRightX, minSafeY, maxSafeY, blockerCount, preferRight, 0, 0)
        ) {
          return;
        }
        let yFallbackCount = 0;
        this.shiftYFallbackCandidates[yFallbackCount] = maxSafeY; yFallbackCount += 1;
        this.shiftYFallbackCandidates[yFallbackCount] = minSafeY; yFallbackCount += 1;
        for (let i = 0; i < blockerCount; i += 1) {
          this.shiftYFallbackCandidates[yFallbackCount] = clamp(Math.ceil(this.shiftBlockerBot[i]!), minSafeY, maxSafeY); yFallbackCount += 1;
          this.shiftYFallbackCandidates[yFallbackCount] = clamp(Math.floor(this.shiftBlockerTop[i]! - badgeH), minSafeY, maxSafeY); yFallbackCount += 1;
        }
        let xFallbackCount = 0;
        this.shiftXCandidates[xFallbackCount] = bx; xFallbackCount += 1;
        this.shiftXCandidates[xFallbackCount] = maxSafeX; xFallbackCount += 1;
        this.shiftXCandidates[xFallbackCount] = minSafeX; xFallbackCount += 1;

        let bestArea = Number.POSITIVE_INFINITY;
        let bestX = bx;
        let bestFallbackY = maxSafeY;
        let bestBotDist = Number.POSITIVE_INFINITY;
        let bestXDist = Number.POSITIVE_INFINITY;
        for (let yi = 0; yi < yFallbackCount; yi += 1) {
          const cyCand = clamp(this.shiftYFallbackCandidates[yi]!, minSafeY, maxSafeY);
          const botDist = Math.abs(maxSafeY - cyCand);
          for (let xi = 0; xi < xFallbackCount; xi += 1) {
            const cxCand = clamp(this.shiftXCandidates[xi]!, minSafeX, maxSafeX);
            const area = this.calcShiftOverlapArea(cxCand, cyCand, bw, badgeH, blockerCount);
            const xDist = Math.abs(cxCand - bx);
            const isBetter =
              area < bestArea - 0.5 ||
              (Math.abs(area - bestArea) <= 0.5 &&
                (botDist < bestBotDist - 0.5 ||
                  (Math.abs(botDist - bestBotDist) <= 0.5 && xDist < bestXDist - 0.5)));
            if (isBetter) {
              bestArea = area;
              bestX = cxCand;
              bestFallbackY = cyCand;
              bestBotDist = botDist;
              bestXDist = xDist;
            }
          }
        }
        this.elemShiftRect.active = true;
        this.elemShiftRect.x1 = bestX;
        this.elemShiftRect.y1 = bestFallbackY;
        this.elemShiftRect.x2 = bestX + bw;
        this.elemShiftRect.y2 = bestFallbackY + badgeH;
        return;
      }
    }
    by = clamp(by, minSafeY, maxSafeY);
    this.elemShiftRect.active = true;
    this.elemShiftRect.x1 = bx;
    this.elemShiftRect.y1 = by;
    this.elemShiftRect.x2 = bx + bw;
    this.elemShiftRect.y2 = by + badgeH;
  }

  private drawElementShiftBadge(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const s = this.elemShift;
    const alpha = this.resolveElementShiftAlpha();
    if (alpha <= 0.02) return;
    if (!this.elemShiftRect.active) {
      this.computeElementShiftBadgeRect(ctx, w, h);
    }
    if (!this.elemShiftRect.active) return;
    const bx = this.elemShiftRect.x1;
    const by = this.elemShiftRect.y1;
    const bw = this.elemShiftRect.x2 - bx;
    const badgeH = this.elemShiftRect.y2 - by;
    const emblemPad = 24;
    const toColor = safeElementColor(s.toElement, PALETTE.amberBright);
    const baseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      writeBaseAlphaSafe(ctx, baseAlpha * alpha);
      traceChamfer(ctx, bx, by, bw, badgeH, 4); paint(ctx, BANNER_BG, toColor, 1.6);
      if (hasEmblemCtx(ctx)) {
        drawElementEmblem(ctx, normalizeElement(s.toElement, 'fire'), bx + 15, by + badgeH * 0.5, 16);
      }
      drawText(ctx, FONT_SANS_14_B, s.badge, bx + emblemPad + (bw - emblemPad) * 0.5, by + badgeH * 0.5 + 0.5, PALETTE.amberBright, 'center', 2.4, Math.max(60, bw - emblemPad - 10));
    } finally { ctx.restore(); writeBaseAlphaSafe(ctx, baseAlpha); }
  }

  private summonBadgeOverlapsBlocker(topY: number, badgeH: number, count: number, margin = 6): boolean {
    const botY = topY + badgeH;
    for (let i = 0; i < count; i += 1) {
      if (topY < this.summonBlockerBot[i]! + margin && botY > this.summonBlockerTop[i]! - margin) {
        return true;
      }
    }
    return false;
  }

  private drawSummon(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const s = this.summon; const t = clamp(s.ageMs / Math.max(1, s.durMs), 0, 1);
    const alpha = envelopeAlpha(s.ageMs, s.durMs, s.durMs * 0.22, s.durMs * 0.75); if (alpha <= 0.02) return;
    const cx = clamp(s.x, 48, Math.max(48, w - 48)); const cy = clamp(s.y, 40, Math.max(40, h - 40));
    const calmMotion = this.reducedMotion || this.reducedStimulus;
    const grow = calmMotion ? 1 : 0.65 + 0.35 * easeOutCubic(clamp(t / 0.55, 0, 1));
    const baseAlpha = readBaseAlpha(ctx);
    let dashed = false;
    ctx.save();
    try {
      writeBaseAlphaSafe(ctx, baseAlpha * alpha);
      traceDiamond(ctx, cx, cy + 24, 44 * grow, 20 * grow); paint(ctx, SUMMON_FILL, PALETTE.foeOchre, 2);
      dashed = true;
      setDash(ctx, DASH_SUMMON); traceDiamond(ctx, cx, cy + 24, 32 * grow, 14 * grow); paint(ctx, null, PALETTE.amberPrimary, 1.25); setDash(ctx, DASH_EMPTY);
      dashed = false;
      const badgeH = 26;
      const bw = clamp(measurePx(ctx, FONT_SANS_14_B, s.badge, 14) + 24, 104, Math.max(104, w - VIEWPORT.safePadding * 2));
      const minSafeX = VIEWPORT.safePadding;
      const maxSafeX = Math.max(minSafeX, w - VIEWPORT.safePadding - bw);
      let bx = clamp(Math.round(cx - bw * 0.5), minSafeX, maxSafeX);
      const minSafeY = BOSS_HUD_SAFE_TOP_Y;
      const maxSafeY = Math.max(minSafeY, resolveBattleBannerBottomY(h) - badgeH);
      // Raised cleanly above the back-row `[J] 越排满伤` unit pill (top = cy - 72 = 262 for canonical foeBackSlots)
      // while clearing Boss HUD (>= 192), .nc-binding-bar, and active ceremony overlays.
      const preferredY = clamp(Math.round(cy - 102 + (calmMotion ? 0 : -8 * easeOutCubic(t))), minSafeY, maxSafeY);
      const backPillTopY = Math.round(cy - 72);
      const maxAbovePillY = Math.min(maxSafeY, backPillTopY - badgeH - 2);
      let blockerCount = 0;
      if (this.interruptRect.active) {
        this.summonBlockerLeft[blockerCount] = this.interruptRect.x1;
        this.summonBlockerRight[blockerCount] = this.interruptRect.x2;
        this.summonBlockerTop[blockerCount] = this.interruptRect.y1;
        this.summonBlockerBot[blockerCount] = this.interruptRect.y2;
        blockerCount += 1;
      }
      if (this.unleashRect.active) {
        this.summonBlockerLeft[blockerCount] = this.unleashRect.x1;
        this.summonBlockerRight[blockerCount] = this.unleashRect.x2;
        this.summonBlockerTop[blockerCount] = this.unleashRect.y1;
        this.summonBlockerBot[blockerCount] = this.unleashRect.y2;
        blockerCount += 1;
      }
      if (this.elemShiftRect.active) {
        this.summonBlockerLeft[blockerCount] = this.elemShiftRect.x1;
        this.summonBlockerRight[blockerCount] = this.elemShiftRect.x2;
        this.summonBlockerTop[blockerCount] = this.elemShiftRect.y1;
        this.summonBlockerBot[blockerCount] = this.elemShiftRect.y2;
        blockerCount += 1;
      }
      if (this.phaseRect.active) {
        this.summonBlockerLeft[blockerCount] = this.phaseRect.x1;
        this.summonBlockerRight[blockerCount] = this.phaseRect.x2;
        this.summonBlockerTop[blockerCount] = this.phaseRect.y1;
        this.summonBlockerBot[blockerCount] = this.phaseRect.y2;
        blockerCount += 1;
      }
      if (this.defeatRect.active) {
        this.summonBlockerLeft[blockerCount] = this.defeatRect.x1;
        this.summonBlockerRight[blockerCount] = this.defeatRect.x2;
        this.summonBlockerTop[blockerCount] = this.defeatRect.y1;
        this.summonBlockerBot[blockerCount] = this.defeatRect.y2;
        blockerCount += 1;
      }
      let by = preferredY;
      const overlapsBackPill = by + badgeH > backPillTopY - 2 && bx + bw > cx - 64 && bx < cx + 64;
      if (overlapsBackPill || (blockerCount > 0 && this.summonBadgeOverlapsBlocker2D(bx, by, bw, badgeH, blockerCount, 6, 6))) {
        if (
          this.findSummonSafePosition(bx, preferredY, bw, badgeH, minSafeX, maxSafeX, minSafeY, maxAbovePillY, blockerCount, 8, 6, cx, backPillTopY, false) ||
          this.findSummonSafePosition(bx, preferredY, bw, badgeH, minSafeX, maxSafeX, minSafeY, maxAbovePillY, blockerCount, 4, 4, cx, backPillTopY, false) ||
          this.findSummonSafePosition(bx, preferredY, bw, badgeH, minSafeX, maxSafeX, minSafeY, maxAbovePillY, blockerCount, 0, 0, cx, backPillTopY, false) ||
          this.findSummonSafePosition(bx, preferredY, bw, badgeH, minSafeX, maxSafeX, minSafeY, maxSafeY, blockerCount, 8, 6, cx, backPillTopY, true) ||
          this.findSummonSafePosition(bx, preferredY, bw, badgeH, minSafeX, maxSafeX, minSafeY, maxSafeY, blockerCount, 0, 0, cx, backPillTopY, true)
        ) {
          bx = this.summonPosOut.x;
          by = this.summonPosOut.y;
        } else {
          let vCount = 0;
          for (let i = 0; i < blockerCount; i += 1) {
            if (bx < this.summonBlockerRight[i]! + 6 && bx + bw > this.summonBlockerLeft[i]! - 6) {
              this.summonBlockerTop[vCount] = this.summonBlockerTop[i]!;
              this.summonBlockerBot[vCount] = this.summonBlockerBot[i]!;
              vCount += 1;
            }
          }
          if (vCount > 0 && this.summonBadgeOverlapsBlocker(by, badgeH, vCount, 6)) {
            let candCount = 0;
            for (let i = 0; i < vCount; i += 1) {
              this.summonCandidates[candCount] = Math.ceil(this.summonBlockerBot[i]! + 8);
              candCount += 1;
              this.summonCandidates[candCount] = Math.floor(this.summonBlockerTop[i]! - 8 - badgeH);
              candCount += 1;
            }
            let bestY = -1;
            let bestDist = Number.POSITIVE_INFINITY;
            for (let i = 0; i < candCount; i += 1) {
              const c = clamp(this.summonCandidates[i]!, minSafeY, maxSafeY);
              if (this.summonBadgeOverlapsBlocker(c, badgeH, vCount, 6)) {
                continue;
              }
              const dist = Math.abs(c - preferredY);
              if (dist < bestDist) {
                bestDist = dist;
                bestY = c;
              }
            }
            if (bestY < 0) {
              for (let i = 0; i < vCount; i += 1) {
                const below = clamp(Math.ceil(this.summonBlockerBot[i]!), minSafeY, maxSafeY);
                if (!this.summonBadgeOverlapsBlocker(below, badgeH, vCount, 0)) {
                  const d = Math.abs(below - preferredY);
                  if (d < bestDist) { bestDist = d; bestY = below; }
                }
                const above = clamp(Math.floor(this.summonBlockerTop[i]! - badgeH), minSafeY, maxSafeY);
                if (!this.summonBadgeOverlapsBlocker(above, badgeH, vCount, 0)) {
                  const d = Math.abs(above - preferredY);
                  if (d < bestDist) { bestDist = d; bestY = above; }
                }
              }
            }
            if (bestY >= 0) {
              by = bestY;
            } else {
              let maxBot = minSafeY;
              for (let i = 0; i < vCount; i += 1) {
                if (this.summonBlockerBot[i]! > maxBot) maxBot = this.summonBlockerBot[i]!;
              }
              by = clamp(Math.ceil(maxBot + 8), minSafeY, maxSafeY);
            }
          }
        }
      }
      traceChamfer(ctx, bx, by, bw, badgeH, 3); paint(ctx, BANNER_BG, PALETTE.amberPrimary, 1.4);
      drawText(ctx, FONT_SANS_14_B, s.badge, bx + bw * 0.5, by + 13.5, PALETTE.amberBright, 'center', 2.4, bw - 12);
    } finally {
      ctx.restore();
      if (dashed) setDash(ctx, DASH_EMPTY);
      writeBaseAlphaSafe(ctx, baseAlpha);
    }
  }

  private summonBadgeOverlapsBlocker2D(
    candX: number,
    candY: number,
    badgeW: number,
    badgeH: number,
    blockerCount: number,
    marginX: number,
    marginY: number,
  ): boolean {
    const candR = candX + badgeW;
    const candB = candY + badgeH;
    for (let i = 0; i < blockerCount; i += 1) {
      if (
        candR > this.summonBlockerLeft[i]! - marginX &&
        candX < this.summonBlockerRight[i]! + marginX &&
        candB > this.summonBlockerTop[i]! - marginY &&
        candY < this.summonBlockerBot[i]! + marginY
      ) {
        return true;
      }
    }
    return false;
  }

  private findSummonSafePosition(
    preferredX: number,
    preferredY: number,
    bw: number,
    badgeH: number,
    minSafeX: number,
    maxSafeX: number,
    bandMinY: number,
    bandMaxY: number,
    blockerCount: number,
    marginX: number,
    marginY: number,
    avoidPillCenterX: number,
    avoidPillTopY: number,
    avoidPillZone: boolean,
  ): boolean {
    if (bandMaxY < bandMinY) return false;
    let yCandCount = 0;
    this.summonYBandCandidates[yCandCount] = clamp(preferredY, bandMinY, bandMaxY); yCandCount += 1;
    this.summonYBandCandidates[yCandCount] = bandMinY; yCandCount += 1;
    this.summonYBandCandidates[yCandCount] = bandMaxY; yCandCount += 1;
    for (let i = 0; i < blockerCount; i += 1) {
      const above = Math.floor(this.summonBlockerTop[i]! - marginY - badgeH);
      if (above >= bandMinY && above <= bandMaxY) {
        this.summonYBandCandidates[yCandCount] = above; yCandCount += 1;
      }
      const below = Math.ceil(this.summonBlockerBot[i]! + marginY);
      if (below >= bandMinY && below <= bandMaxY) {
        this.summonYBandCandidates[yCandCount] = below; yCandCount += 1;
      }
    }

    const pillGuardLeft = avoidPillCenterX - 64;
    const pillGuardRight = avoidPillCenterX + 64;

    let found = false;
    let bestX = preferredX;
    let bestY = preferredY;
    let bestCost = Number.POSITIVE_INFINITY;
    let bestYDist = Number.POSITIVE_INFINITY;
    let bestOnRight = false;

    for (let yi = 0; yi < yCandCount; yi += 1) {
      const cyCand = this.summonYBandCandidates[yi]!;
      const hitsPillBandY = avoidPillZone && cyCand + badgeH > avoidPillTopY - 2;
      let xCandCount = 0;
      this.summonXCandidates[xCandCount] = preferredX; xCandCount += 1;
      for (let i = 0; i < blockerCount; i += 1) {
        if (cyCand + badgeH > this.summonBlockerTop[i]! - marginY && cyCand < this.summonBlockerBot[i]! + marginY) {
          this.summonXCandidates[xCandCount] = Math.ceil(this.summonBlockerRight[i]! + marginX); xCandCount += 1;
          this.summonXCandidates[xCandCount] = Math.floor(this.summonBlockerLeft[i]! - marginX - bw); xCandCount += 1;
        }
      }
      if (hitsPillBandY) {
        this.summonXCandidates[xCandCount] = Math.ceil(pillGuardRight + marginX); xCandCount += 1;
        this.summonXCandidates[xCandCount] = Math.floor(pillGuardLeft - marginX - bw); xCandCount += 1;
      }
      this.summonXCandidates[xCandCount] = maxSafeX; xCandCount += 1;
      this.summonXCandidates[xCandCount] = minSafeX; xCandCount += 1;

      for (let xi = 0; xi < xCandCount; xi += 1) {
        const cxCand = clamp(this.summonXCandidates[xi]!, minSafeX, maxSafeX);
        if (hitsPillBandY && cxCand + bw > pillGuardLeft && cxCand < pillGuardRight) {
          continue;
        }
        if (this.summonBadgeOverlapsBlocker2D(cxCand, cyCand, bw, badgeH, blockerCount, marginX, marginY)) {
          continue;
        }
        const xDist = Math.abs(cxCand - preferredX);
        const yDist = Math.abs(cyCand - preferredY);
        const cost = xDist + yDist;
        const onRight = cxCand >= preferredX;
        const isBetter =
          !found ||
          cost < bestCost - 0.5 ||
          (Math.abs(cost - bestCost) <= 0.5 &&
            (yDist < bestYDist - 0.5 || (Math.abs(yDist - bestYDist) <= 0.5 && onRight && !bestOnRight)));
        if (isBetter) {
          found = true;
          bestX = cxCand;
          bestY = cyCand;
          bestCost = cost;
          bestYDist = yDist;
          bestOnRight = onRight;
        }
      }
    }

    if (found) {
      this.summonPosOut.x = bestX;
      this.summonPosOut.y = bestY;
    }
    return found;
  }

  private drawUnleash(ctx: CanvasRenderingContext2D, w: number, h: number, preBoxW?: number, preBoxH?: number): void {
    const s = this.unleash; const effAge = s.ageMs - s.delayMs; if (effAge < 0) return;
    const t = clamp(effAge / Math.max(1, s.durMs), 0, 1);
    const alpha = envelopeAlpha(effAge, s.durMs, 55, 540); if (alpha <= 0.02) return;
    const elColor = safeElementColor(s.element, PALETTE.dangerCoral); const sx = w / VIEWPORT.width; const sy = h / VIEWPORT.height;
    const calmRing = this.reducedStimulus || s.suppressFlash;
    const isBackSnipe = s.targetRow === 'back';
    const baseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      if (this.reducedMotion) {
        const frameTop = HUD_BANDS.topBarHeight + 8;
        const frameBottom = resolveBattleBannerBottomY(h);
        writeBaseAlphaSafe(ctx, baseAlpha * alpha); ctx.strokeStyle = PALETTE.foeOchre; ctx.lineWidth = 3;
        ctx.strokeRect(VIEWPORT.safePadding + 2, frameTop, Math.max(40, w - (VIEWPORT.safePadding + 2) * 2), Math.max(40, frameBottom - frameTop));
      } else if (calmRing) {
        if (typeof ctx.arc === 'function') {
          writeBaseAlphaSafe(ctx, baseAlpha * alpha * 0.45);
          const anchor = isBackSnipe ? BATTLE_STAGE_SLOTS.allyBackSlots[0] : BATTLE_STAGE_SLOTS.allyFront;
          const radius = this.reducedStimulus ? 56 : 34 + 38 * easeOutCubic(t);
          ctx.beginPath(); ctx.arc(anchor.x * sx, anchor.y * sy, radius, 0, Math.PI * 2); paint(ctx, null, elColor, 2);
        }
      } else {
        const waveX = w * (0.58 - 0.46 * easeOutCubic(t)); const topY = Math.max(HUD_BANDS.topBarHeight + 48, h * 0.22); const botY = Math.min(h - HUD_BANDS.bottomDockHeight - 12, h * 0.64); const bw = clamp(w * 0.09, 64, 118);
        writeBaseAlphaSafe(ctx, baseAlpha * alpha * 0.88);
        ctx.beginPath(); ctx.moveTo(waveX + bw, topY); ctx.lineTo(waveX, (topY + botY) * 0.5); ctx.lineTo(waveX + bw, botY); ctx.lineTo(waveX + bw * 0.48, botY); ctx.lineTo(waveX - bw * 0.42, (topY + botY) * 0.5); ctx.lineTo(waveX + bw * 0.48, topY); ctx.closePath();
        paint(ctx, safeWaveFill(s.element, CHARGE_TINT), elColor, 2.4);
        const r = 0.7 + 0.55 * easeOutCubic(t);
        if (isBackSnipe) {
          const backPrimary = BATTLE_STAGE_SLOTS.allyBackSlots[0];
          const backSecondary = BATTLE_STAGE_SLOTS.allyBackSlots[1];
          traceDiamond(ctx, backPrimary.x * sx, backPrimary.y * sy + 18, 38 * r, 17 * r);
          paint(ctx, null, PALETTE.dangerCoral, 2.0);
          traceDiamond(ctx, backPrimary.x * sx, backPrimary.y * sy + 18, 25 * r, 11 * r);
          paint(ctx, null, PALETTE.amberBright, 1.4);
          traceDiamond(ctx, backSecondary.x * sx, backSecondary.y * sy + 18, 26 * r, 12 * r);
          paint(ctx, null, PALETTE.foeOchre, 1.2);
        } else {
          for (const p of ALLY_UNLEASH_SLOTS) { traceDiamond(ctx, p.x * sx, p.y * sy + 18, 36 * r, 16 * r); paint(ctx, null, PALETTE.dangerCoral, 1.6); }
        }
      }
    } finally { ctx.restore(); writeBaseAlphaSafe(ctx, baseAlpha); }
    const unleashCenterY = this.resolveUnleashCenterY(h);
    this.drawCard(ctx, w, w * 0.5, unleashCenterY, 1, alpha, 260, s.head, FONT_SERIF_22, 22, s.sub, PALETTE.dangerCoral, this.reducedMotion ? PALETTE.foeOchre : elColor, CORAL_INNER, calmRing ? undefined : CHARGE_TINT, undefined, undefined, undefined, false, preBoxW, preBoxH);
  }
}

let cachedBossCeremonyWarmupChunks: readonly string[] | null = null;

function getBossCeremonyWarmupChunks(): readonly string[] {
  if (cachedBossCeremonyWarmupChunks !== null) {
    return cachedBossCeremonyWarmupChunks;
  }
  const parts: string[] = [
    '五行转相改惧金木水火土阶段一二三连破召蓄力打断成功反噬自伤易伤绝技倾泻增援入阵镇守伏诛归契破晓归亭古庭解封穿盾后排狙击全阵气血护盾虚弱激怒敌意已结契已伏诛净异→·：（）',
    '⚠「」剩余回合中本释放对主战预计伤前任击命中施加封能清除卫至≥或按机制已有层再触发期即◎ⅠⅡⅢ×…0123456789/%+-()蚀印鸣响烬苔淤烛速度队获赠遗物兽承领克',
    FALLBACK_ENTRY.bossName,
    FALLBACK_ENTRY.bossTitle,
    FALLBACK_ENTRY.warningSummary,
    FALLBACK_ENTRY.entranceSubtitleTag,
    FALLBACK_ENTRY.defeatTitle,
    FALLBACK_ENTRY.phaseTitles[1],
    FALLBACK_ENTRY.phaseTitles[2],
    FALLBACK_ENTRY.phaseTitles[3] ?? '',
    FALLBACK_ENTRY.defaultUltimate,
  ];
  const catalogEntries: readonly BossPresentationCatalogEntry[] = Object.values(BOSS_PRESENTATION_CATALOG);
  for (const entry of catalogEntries) {
    parts.push(
      entry.bossName,
      entry.bossTitle,
      entry.warningSummary,
      entry.entranceSubtitleTag,
      entry.defeatTitle,
      entry.phaseTitles[1],
      entry.phaseTitles[2],
      entry.phaseTitles[3] ?? '',
      entry.defaultUltimate,
    );
    for (const u of Object.values(entry.ultimates)) parts.push(u);
    if (entry.phaseUltimates !== undefined) {
      for (const phaseMap of Object.values(entry.phaseUltimates)) {
        if (phaseMap !== undefined) {
          for (const u of Object.values(phaseMap)) parts.push(u);
        }
      }
    }
    if (entry.phaseDefaultUltimates !== undefined) {
      for (const u of Object.values(entry.phaseDefaultUltimates)) {
        if (typeof u === 'string') parts.push(u);
      }
    }
  }
  const seen = new Set<string>();
  let out = '';
  for (const part of parts) {
    for (const ch of part) {
      if (!seen.has(ch)) {
        seen.add(ch);
        out += ch;
      }
    }
  }
  const chunks: string[] = [];
  for (let off = 0; off < out.length; off += 18) {
    chunks.push(out.slice(off, off + 18));
  }
  cachedBossCeremonyWarmupChunks = chunks;
  return chunks;
}

let cachedBossSans12MWarmupChunks: readonly string[] | null = null;

function getBossSans12MWarmupChunks(): readonly string[] {
  if (cachedBossSans12MWarmupChunks !== null) {
    return cachedBossSans12MWarmupChunks;
  }
  const parts: string[] = [
    '下次·蓄力护盾弱点回血群攻狙击增援破易伤封能侵蚀灼烧减速攻击防御全阵前后排…()+-/%0123456789',
    FALLBACK_ENTRY.phaseTitles[1],
    FALLBACK_ENTRY.phaseTitles[2],
    FALLBACK_ENTRY.phaseTitles[3] ?? '',
  ];
  const catalogEntries: readonly BossPresentationCatalogEntry[] = Object.values(BOSS_PRESENTATION_CATALOG);
  for (const entry of catalogEntries) {
    parts.push(entry.phaseTitles[1], entry.phaseTitles[2], entry.phaseTitles[3] ?? '');
  }
  const seen = new Set<string>();
  let out = '';
  for (const part of parts) {
    for (const ch of part) {
      if (!seen.has(ch)) {
        seen.add(ch);
        out += ch;
      }
    }
  }
  const chunks: string[] = [];
  for (let off = 0; off < out.length; off += 18) {
    chunks.push(out.slice(off, off + 18));
  }
  cachedBossSans12MWarmupChunks = chunks;
  return chunks;
}

export const BOSS_STAGE_PREWARM_SLICE_COUNT = 6;

interface BossCeremonyWarmupFontSpec {
  readonly font: string;
  readonly color: string;
  readonly sw: number;
  readonly y: number;
  readonly customChunks?: readonly string[];
  readonly useCompactSans12M?: boolean;
}

const PREWARM_SERIF_12_CHUNKS: readonly string[] = ['ⅠⅡⅢ/123'];
const PREWARM_MONO_12_CHUNKS: readonly string[] = ['气血盾虚弱敌意0123456789', '/+% -'];

const BOSS_CEREMONY_WARMUP_FONTS: readonly BossCeremonyWarmupFontSpec[] = [
  { font: FONT_SERIF_24, color: PALETTE.textPrimary, sw: 2.4, y: 24 },
  { font: FONT_SERIF_22, color: PALETTE.amberBright, sw: 2.2, y: 56 },
  { font: FONT_SERIF_14, color: PALETTE.textPrimary, sw: 2.0, y: 84 },
  { font: FONT_SANS_14_B, color: PALETTE.amberBright, sw: 2.0, y: 108 },
  { font: FONT_SERIF_12, color: PALETTE.textOnAmber, sw: 0, y: 126, customChunks: PREWARM_SERIF_12_CHUNKS },
  { font: FONT_SANS_13_B, color: PALETTE.textSecondary, sw: 1.8, y: 144 },
  { font: FONT_SANS_12_B, color: PALETTE.textSecondary, sw: 1.6, y: 166 },
  { font: FONT_SANS_12_M, color: PALETTE.textSecondary, sw: 2.0, y: 188, useCompactSans12M: true },
  { font: FONT_MONO_12, color: PALETTE.textPrimary, sw: 2.0, y: 210, customChunks: PREWARM_MONO_12_CHUNKS },
];

function drawBossCeremonyFontSlice(
  ctx: CanvasRenderingContext2D,
  startIdx: number,
  endExclusive: number,
): void {
  const defaultChunks = getBossCeremonyWarmupChunks();
  const clampedStart = Math.max(0, startIdx);
  const clampedEnd = Math.min(BOSS_CEREMONY_WARMUP_FONTS.length, endExclusive);
  ctx.save();
  try {
    for (let i = clampedStart; i < clampedEnd; i += 1) {
      const spec = BOSS_CEREMONY_WARMUP_FONTS[i]!;
      const chunks =
        spec.customChunks ??
        (spec.useCompactSans12M === true ? getBossSans12MWarmupChunks() : defaultChunks);
      for (let j = 0; j < chunks.length; j += 1) {
        drawText(ctx, spec.font, chunks[j]!, 8, spec.y, spec.color, 'left', spec.sw);
      }
    }
  } finally {
    ctx.restore();
  }
}

const PREWARM_STATUS_VULN: readonly BossStageStatusView[] = [
  { id: 'vulnerable', label: '易伤', stacks: 1 },
];
const PREWARM_STATUS_VULN_LOCK: readonly BossStageStatusView[] = [
  { id: 'vulnerable', label: '易伤', stacks: 1 },
  { id: 'charge_lock', label: '封能', stacks: 1 },
];
const PREWARM_THRESHOLDS_F3: readonly number[] = [5000];
const PREWARM_THRESHOLDS_BRAZIER: readonly number[] = [6500, 3000];
const PREWARM_THRESHOLDS_ABYSS_FUME: readonly number[] = [7000, 4500];

const PREWARM_BOSS_HUD_VIEWS: readonly BossStageHudView[] = [
  // Floor 3 — f3_abyss (Phases 1-2)
  {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 100,
    maxHp: 100,
    shield: 46,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '渊潮凝盾',
    phaseThresholdsBp: PREWARM_THRESHOLDS_F3,
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN_LOCK,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_deluge',
      ultimateName: '渊潮覆坛',
      element: 'water',
      remainingTurns: 2,
      interruptLabel: '打断：击破护盾',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: false,
    },
    intentSummary: null,
  },
  {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 50,
    maxHp: 100,
    shield: 30,
    phase: 2,
    maxPhases: 2,
    phaseTitle: '浊渊唤潮',
    phaseThresholdsBp: PREWARM_THRESHOLDS_F3,
    weakness: 1,
    enrageStacks: 1,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_deluge',
      ultimateName: '渊潮覆坛',
      element: 'water',
      remainingTurns: 1,
      interruptLabel: '任一打断：击破护盾 或 土行命中 或 施加封能',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: false,
    },
    intentSummary: null,
  },
  // Floor 3 — f3_kiln (Phases 1-2, pierceShield)
  {
    archetypeId: 'f3_kiln',
    bossName: '窑烬兽',
    bossTitle: '古窑残主',
    clan: 'ember',
    element: 'earth',
    hp: 100,
    maxHp: 100,
    shield: 46,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '古窑封土',
    phaseThresholdsBp: PREWARM_THRESHOLDS_F3,
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'kiln_inferno',
      ultimateName: '窑烬焚坛',
      element: 'earth',
      remainingTurns: 2,
      interruptLabel: '任一打断：木行命中 或 施弱至≥2 或 施加封能',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: true,
    },
    intentSummary: null,
  },
  {
    archetypeId: 'f3_kiln',
    bossName: '窑烬兽',
    bossTitle: '古窑残主',
    clan: 'ember',
    element: 'fire',
    hp: 50,
    maxHp: 100,
    shield: 36,
    phase: 2,
    maxPhases: 2,
    phaseTitle: '开窑焚火',
    phaseThresholdsBp: PREWARM_THRESHOLDS_F3,
    weakness: 1,
    enrageStacks: 1,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'kiln_inferno',
      ultimateName: '窑烬焚坛',
      element: 'fire',
      remainingTurns: 1,
      interruptLabel: '任一打断：水行命中 或 施弱至≥2 或 施加封能',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: true,
    },
    intentSummary: null,
  },
  // Floor 3 — f3_fume (Phases 1-2, P1 back-row snipe)
  {
    archetypeId: 'f3_fume',
    bossName: '瘴蚀兽',
    bossTitle: '赤瘴荆坛',
    clan: 'corrode',
    element: 'fire',
    hp: 100,
    maxHp: 100,
    shield: 30,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '赤瘴布阵',
    phaseThresholdsBp: PREWARM_THRESHOLDS_F3,
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'fume_blight',
      ultimateName: '赤瘴狙阵',
      element: 'fire',
      remainingTurns: 2,
      interruptLabel: '任一打断：清除护卫 或 施弱至≥2 或 施加封能',
      targetSummary: '后排',
      targetRow: 'back',
      pierceShield: false,
    },
    intentSummary: null,
  },
  {
    archetypeId: 'f3_fume',
    bossName: '瘴蚀兽',
    bossTitle: '赤瘴荆坛',
    clan: 'corrode',
    element: 'fire',
    hp: 50,
    maxHp: 100,
    shield: 32,
    phase: 2,
    maxPhases: 2,
    phaseTitle: '焦瘴合围',
    phaseThresholdsBp: PREWARM_THRESHOLDS_F3,
    weakness: 1,
    enrageStacks: 1,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'fume_blight',
      ultimateName: '焦瘴覆阵',
      element: 'fire',
      remainingTurns: 1,
      interruptLabel: '任一打断：清除护卫 或 施弱至≥2 或 施加封能',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: false,
    },
    intentSummary: null,
  },
  // Floor 5 — f5_warden_brazier (Phases 1-3: 熔铜镇压 / 焚渊赤炉 / 破晓熔灾 + 穿盾)
  {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉 · 炉烬兽',
    clan: 'ember',
    element: 'metal',
    hp: 100,
    maxHp: 100,
    shield: 56,
    phase: 1,
    maxPhases: 3,
    phaseTitle: '铸铜镇殿',
    phaseThresholdsBp: PREWARM_THRESHOLDS_BRAZIER,
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'brazier_cataclysm',
      ultimateName: '熔铜镇压',
      element: 'metal',
      remainingTurns: 2,
      interruptLabel: '任一打断：击破护盾 或 火行命中 或 施加封能',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: false,
    },
    intentSummary: null,
  },
  {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉 · 炉烬兽',
    clan: 'ember',
    element: 'fire',
    hp: 50,
    maxHp: 100,
    shield: 36,
    phase: 2,
    maxPhases: 3,
    phaseTitle: '赤炉焚渊',
    phaseThresholdsBp: PREWARM_THRESHOLDS_BRAZIER,
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'brazier_cataclysm',
      ultimateName: '焚渊赤炉',
      element: 'fire',
      remainingTurns: 2,
      interruptLabel: '任一打断：水行命中 或 施弱至≥2 或 施加封能',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: true,
    },
    intentSummary: null,
  },
  {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉 · 炉烬兽',
    clan: 'ember',
    element: 'earth',
    hp: 25,
    maxHp: 100,
    shield: 90,
    phase: 3,
    maxPhases: 3,
    phaseTitle: '终夜融炉',
    phaseThresholdsBp: PREWARM_THRESHOLDS_BRAZIER,
    weakness: 1,
    enrageStacks: 1,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: false,
    charge: {
      ultimateId: 'brazier_cataclysm',
      ultimateName: '破晓熔灾',
      element: 'earth',
      remainingTurns: 2,
      interruptLabel: '任一打断：木行命中 或 击破护盾 或 施加封能',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: true,
    },
    intentSummary: null,
  },
  // Floor 5 — f5_abyss_fume (Phases 1-3: 双瘴狙渊 / 冥渊覆潮 / 破晓毒渊 + 穿盾)
  {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'fire',
    hp: 100,
    maxHp: 100,
    shield: 56,
    phase: 1,
    maxPhases: 3,
    phaseTitle: '赤瘴狙渊',
    phaseThresholdsBp: PREWARM_THRESHOLDS_ABYSS_FUME,
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_fume_cataclysm',
      ultimateName: '双瘴狙渊',
      element: 'fire',
      remainingTurns: 2,
      interruptLabel: '任一打断：清除护卫 或 水行命中',
      targetSummary: '后排',
      targetRow: 'back',
      pierceShield: false,
    },
    intentSummary: null,
  },
  {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'water',
    hp: 50,
    maxHp: 100,
    shield: 52,
    phase: 2,
    maxPhases: 3,
    phaseTitle: '浊潮返噬',
    phaseThresholdsBp: PREWARM_THRESHOLDS_ABYSS_FUME,
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_fume_cataclysm',
      ultimateName: '冥渊覆潮',
      element: 'water',
      remainingTurns: 2,
      interruptLabel: '任一打断：土行命中 或 击破护盾',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: false,
    },
    intentSummary: null,
  },
  {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'wood',
    hp: 25,
    maxHp: 100,
    shield: 68,
    phase: 3,
    maxPhases: 3,
    phaseTitle: '终夜归瘴',
    phaseThresholdsBp: PREWARM_THRESHOLDS_ABYSS_FUME,
    weakness: 1,
    enrageStacks: 1,
    effectiveHostility: 15,
    statuses: PREWARM_STATUS_VULN,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_fume_cataclysm',
      ultimateName: '破晓毒渊',
      element: 'wood',
      remainingTurns: 2,
      interruptLabel: '任一打断：金行命中 或 击破护盾',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: true,
    },
    intentSummary: null,
  },
];

const PREWARM_ENTRANCE_ARCHETYPES: readonly BossStageArchetypeId[] = [
  'f3_abyss',
  'f3_kiln',
  'f3_fume',
  'f5_warden_brazier',
  'f5_abyss_fume',
];

interface PrewarmWidthEntry {
  readonly font: string;
  readonly fontPx: number;
  readonly text: string;
}

const PREWARM_WIDTH_ENTRIES: readonly PrewarmWidthEntry[] = [
  // Unselected boss titles (selected `◎ ...` forms are warmed by PREWARM_BOSS_HUD_VIEWS)
  { font: FONT_SERIF_14, fontPx: 14, text: '渊蚀守坛 · 渊蚀兽' },
  { font: FONT_SERIF_14, fontPx: 14, text: '古窑残主 · 窑烬兽' },
  { font: FONT_SERIF_14, fontPx: 14, text: '赤瘴荆坛 · 瘴蚀兽' },
  { font: FONT_SERIF_14, fontPx: 14, text: '镇渊古炉 · 炉烬兽' },
  { font: FONT_SERIF_14, fontPx: 14, text: '双瘴渊主 · 瘴蚀兽' },
  // Static charge-strip tags & resolved badges
  { font: FONT_SANS_12_B, fontPx: 12, text: '穿盾' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '后排狙击' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '全阵' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '后排' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '前排' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '已伏诛' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '已结契' },
  // All 5 bosses × Phases 1-3 base (shield=0), no-adds, and compact interrupt pills
  { font: FONT_SANS_12_B, fontPx: 12, text: '打断：击破护盾' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一打断：击破护盾 或 土行命中 或 施加封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：破盾/土克/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：破盾(30)/土克/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：木克/弱≥2/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：水克/弱≥2/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：清卫/弱≥2/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一打断：施弱至≥2 或 施加封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：弱≥2/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一打断：击破护盾 或 火行命中 或 施加封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：破盾/火克/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：破盾(56)/火克/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一打断：木行命中 或 击破护盾 或 施加封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：木克/破盾/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：木克/破盾(90)/封能' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：清卫/水克' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '打断：水行命中' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一打断：土行命中 或 击破护盾' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：土克/破盾' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：土克/破盾(52)' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一打断：金行命中 或 击破护盾' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：金克/破盾' },
  { font: FONT_SANS_12_B, fontPx: 12, text: '任一断：金克/破盾(68)' },
  // All 10 ultimate charge headlines across rem=2 & rem=1 (full, compact & short fallback)
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「渊潮覆坛」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「渊潮覆坛」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「窑烬焚坛」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「窑烬焚坛」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力中（本回合释放）·「赤瘴狙阵」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「赤瘴狙阵」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「赤瘴狙阵」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力中（剩余 2 回合）·「焦瘴覆阵」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「焦瘴覆阵」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「焦瘴覆阵」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力中（本回合释放）·「熔铜镇压」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「熔铜镇压」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「熔铜镇压」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力中（本回合释放）·「焚渊赤炉」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「焚渊赤炉」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「焚渊赤炉」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力中（本回合释放）·「破晓熔灾」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「破晓熔灾」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「破晓熔灾」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力中（本回合释放）·「双瘴狙渊」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「双瘴狙渊」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「双瘴狙渊」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力中（本回合释放）·「冥渊覆潮」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「冥渊覆潮」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「冥渊覆潮」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力中（本回合释放）·「破晓毒渊」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 蓄力(余2)·「破晓毒渊」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·「破晓毒渊」' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 本回合释放·蓄力' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '⚠ 余2回·蓄力' },
  // Threshold percentage badges & F5 P1->P2 initial shield badge
  { font: FONT_MONO_12, fontPx: 12, text: '盾 +40' },
  { font: FONT_MONO_12, fontPx: 12, text: '50%' },
  { font: FONT_MONO_12, fontPx: 12, text: '65%' },
  { font: FONT_MONO_12, fontPx: 12, text: '30%' },
  { font: FONT_MONO_12, fontPx: 12, text: '70%' },
  { font: FONT_MONO_12, fontPx: 12, text: '45%' },
  // All 5 bosses Phase 2/3 ceremony card titles, cleanse detail tags, summons, element shifts, interrupts & defeat headlines
  { font: FONT_SERIF_24, fontPx: 24, text: 'Ⅱ · 浊渊唤潮' },
  { font: FONT_SERIF_24, fontPx: 24, text: 'Ⅱ · 开窑焚火' },
  { font: FONT_SERIF_24, fontPx: 24, text: 'Ⅱ · 焦瘴合围' },
  { font: FONT_SERIF_24, fontPx: 24, text: 'Ⅱ · 赤炉焚渊' },
  { font: FONT_SERIF_24, fontPx: 24, text: 'Ⅲ · 终夜融炉' },
  { font: FONT_SERIF_24, fontPx: 24, text: '连破二/三阶 · 终夜融炉' },
  { font: FONT_SERIF_24, fontPx: 24, text: 'Ⅱ · 浊潮返噬' },
  { font: FONT_SERIF_24, fontPx: 24, text: 'Ⅲ · 终夜归瘴' },
  { font: FONT_SERIF_24, fontPx: 24, text: '连破二/三阶 · 终夜归瘴' },
  { font: FONT_SERIF_24, fontPx: 24, text: '终夜伏诛 · 破晓归亭' },
  { font: FONT_SERIF_24, fontPx: 24, text: '终夜归契 · 破晓归亭' },
  { font: FONT_SERIF_24, fontPx: 24, text: '镇守伏诛 · 古庭解封' },
  { font: FONT_SERIF_24, fontPx: 24, text: '镇守归契 · 古庭解封' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +84 · 速度 +1 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +22 · 速度 +9 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +58 · 速度 +1 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +40 · 速度 +7 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +36 · 速度 +2 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +76 · 速度 +9 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +40 · 速度 +2 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +24 · 速度 +2 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '护盾 +64 · 速度 +4 · 净异留虚弱' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '增援入阵 · 淤蚀兽' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '增援入阵 · 苔蚀兽' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '增援入阵 · 烛烬兽' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '五行转相 · 土→火（改惧水）' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '五行转相 · 金→火（改惧水）' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '五行转相 · 火→土（改惧木）' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '五行转相 · 金→火→土（改惧木）' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '五行转相 · 火→水（改惧土）' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '五行转相 · 水→木（改惧金）' },
  { font: FONT_SANS_14_B, fontPx: 14, text: '五行转相 · 火→水→木（改惧金）' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「渊潮覆坛」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「窑烬焚坛」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「赤瘴狙阵」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「焦瘴覆阵」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「熔铜镇压」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「焚渊赤炉」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「破晓熔灾」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「双瘴狙渊」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「冥渊覆潮」蓄力已破' },
  { font: FONT_SANS_13_B, fontPx: 13, text: '「破晓毒渊」蓄力已破' },
];

const PREWARM_SLICE0_HUD_INDICES: readonly number[] = [0, 8, 9];
const PREWARM_SLICE0_ENTRANCE_ARCHETYPES: readonly BossStageArchetypeId[] = [
  'f3_abyss',
  'f5_warden_brazier',
];

function prewarmBossChargeMeasureCache(ctx: CanvasRenderingContext2D): void {
  for (let i = 0; i < PREWARM_WIDTH_ENTRIES.length; i += 1) {
    const item = PREWARM_WIDTH_ENTRIES[i]!;
    measurePx(ctx, item.font, item.text, item.fontPx);
  }
}

function prewarmBossHudViewMetrics(ctx: CanvasRenderingContext2D, view: BossStageHudView): void {
  const rawMaxHp = nonNegInt(view.maxHp, 0);
  const maxHp = Math.max(1, rawMaxHp || 1);
  const hp = clamp(nonNegInt(view.hp, 0), 0, maxHp);
  const isResolved = hp <= 0 || view.resolvedOutcome !== undefined;
  const displayHp = isResolved ? 0 : hp;
  const shield = isResolved ? 0 : nonNegInt(view.shield, 0);
  const weak = isResolved ? 0 : nonNegInt(view.weakness, 0);
  const enrage = isResolved ? 0 : nonNegInt(view.enrageStacks, 0);
  const host = nonNegInt(view.effectiveHostility, 0);
  const sel = !isResolved && view.isSelectedTarget === true;
  const hasLivingAdds = view.hasLivingAdds !== false;

  const t = trimStr(view.bossTitle);
  const n = trimStr(view.bossName);
  const baseName = t.length > 0 && n.length > 0 && t !== n && !t.includes(n) ? `${t} · ${n}` : t || n;
  const nmL = sel && baseName.length > 0 ? `◎ ${baseName}` : baseName;
  const phT = trimStr(view.phaseTitle);
  const inT = trimStr(view.intentSummary);

  if (!isResolved) {
    measurePx(ctx, FONT_SANS_12_B, getElementCounterLabel(view.element), 12);
    if (enrage > 0) {
      measurePx(ctx, FONT_SANS_12_B, `激怒×${enrage}`, 12);
    }
    const rawPrewarmStatuses = view.statuses;
    const prewarmStatusLimit = isSafeBossArray(rawPrewarmStatuses)
      ? safeBoundedLength(rawPrewarmStatuses, MAX_BOSS_STATUSES)
      : 0;
    if (prewarmStatusLimit > 0 && isSafeBossArray(rawPrewarmStatuses)) {
      for (let i = 0; i < prewarmStatusLimit; i += 1) {
        if (!safeBossHasIndex(rawPrewarmStatuses, i)) continue;
        const st = readBossPropStrict(rawPrewarmStatuses, String(i));
        if (st === BOSS_PROP_THREW || !isSafeBossRecord(st)) continue;
        const rawStacks = readBossPropStrict(st, 'stacks');
        if (rawStacks === BOSS_PROP_THREW || typeof rawStacks !== 'number' || !Number.isFinite(rawStacks)) continue;
        const stacks = Math.floor(rawStacks);
        if (stacks <= 0) continue;
        const rawId = readBossPropStrict(st, 'id');
        const rawLabel = readBossPropStrict(st, 'label');
        const id = trimStr(rawId === BOSS_PROP_THREW ? undefined : rawId);
        const label = resolveStatusPillLabelFromRaw(rawLabel === BOSS_PROP_THREW ? undefined : rawLabel, id);
        if (label.length > 0) {
          measurePx(ctx, FONT_SANS_12_B, `${label}×${stacks}`, 12);
        }
      }
    }
  }
  if (nmL.length > 0) measurePx(ctx, FONT_SERIF_14, nmL, 14);
  if (baseName.length > 0 && baseName !== nmL) measurePx(ctx, FONT_SERIF_14, baseName, 14);
  if (phT.length > 0) measurePx(ctx, FONT_SANS_12_M, phT, 12);
  if (inT.length > 0) measurePx(ctx, FONT_SANS_12_M, inT, 12);

  measurePx(ctx, FONT_MONO_12, `气血 ${displayHp}/${maxHp}`, 12);
  if (shield > 0) measurePx(ctx, FONT_MONO_12, `盾 +${shield}`, 12);
  if (weak > 0) measurePx(ctx, FONT_MONO_12, `虚弱 ${weak}/5`, 12);
  if (!isResolved) measurePx(ctx, FONT_MONO_12, `敌意 ${host}`, 12);

  const rawPrewarmThresholds = view.phaseThresholdsBp;
  const prewarmThresholdLimit = isSafeBossArray(rawPrewarmThresholds)
    ? safeBoundedLength(rawPrewarmThresholds, MAX_BOSS_PHASE_THRESHOLDS)
    : 0;
  if (prewarmThresholdLimit > 0 && isSafeBossArray(rawPrewarmThresholds)) {
    for (let i = 0; i < prewarmThresholdLimit; i += 1) {
      if (!safeBossHasIndex(rawPrewarmThresholds, i)) continue;
      const bp = readBossPropStrict(rawPrewarmThresholds, String(i));
      if (bp === BOSS_PROP_THREW || typeof bp !== 'number' || !Number.isFinite(bp) || bp <= 0 || bp >= 10000) continue;
      const pct = Math.round(bp / 100);
      const pctText = pct >= 0 && pct <= 100 ? PCT_LABELS[pct]! : `${pct}%`;
      measurePx(ctx, FONT_MONO_12, pctText, 12);
    }
  }

  const charge = !isResolved ? view.charge : null;
  if (charge != null) {
    const rawRem = Number.isFinite(charge.remainingTurns) ? Math.floor(charge.remainingTurns) : 1;
    const remKey = rawRem <= 0 ? 0 : Math.max(1, rawRem);
    const power = charge.estimatedPower !== undefined ? nonNegInt(charge.estimatedPower, 0) : 0;
    const powTgtRow = charge.targetRow === 'back' ? 'back' : 'front';
    const fullSubject = powTgtRow === 'back' ? '后排' : '对主战';
    const compactSubject = powTgtRow === 'back' ? '后排' : '主战';
    const cleanUlt = trimStr(charge.ultimateName);
    const turnPart = remKey <= 1 ? '本回合释放' : `剩余 ${remKey} 回合`;
    const compactLead = remKey <= 1 ? '⚠ 本回合释放' : `⚠ 蓄力(余${remKey})`;
    const chgL = `⚠ 蓄力中（${turnPart}）${cleanUlt.length > 0 ? `·「${cleanUlt}」` : ''}${power > 0 ? `· ${fullSubject}预计 ${power} 伤` : ''}`;
    const chgCompactL = `${compactLead}${cleanUlt.length > 0 ? `·「${cleanUlt}」` : ''}${power > 0 ? `·${compactSubject}${power}伤` : ''}`;
    const chgShortL = remKey <= 1
      ? `⚠ 本回合释放${power > 0 ? `·${compactSubject}${power}伤` : '·蓄力'}`
      : `⚠ 余${remKey}回${power > 0 ? `·${compactSubject}${power}伤` : '·蓄力'}`;
    measurePx(ctx, FONT_SANS_13_B, chgL, 13);
    measurePx(ctx, FONT_SANS_13_B, chgCompactL, 13);
    measurePx(ctx, FONT_SANS_13_B, chgShortL, 13);

    const tgtT = trimStr(charge.targetSummary);
    if (tgtT.length > 0) measurePx(ctx, FONT_SANS_12_B, tgtT, 12);

    const rawInt = trimStr(boundInterruptLabel(typeof charge.interruptLabel === 'string' ? charge.interruptLabel : '')) || '打断：按机制反制';
    const baseInt = hasLivingAdds ? rawInt : stripDeadClearAddsClause(rawInt);
    const intT = shield > 0 && baseInt.includes('击破护盾') && !SHIELD_REM_RE.test(baseInt)
      ? baseInt.replace('击破护盾', `击破护盾（余 ${shield}）`)
      : baseInt;
    const intCompactT = intT.includes(' 或 ')
      ? compactMultiRouteInterruptLabel(intT)
      : intT.replace(COMPACT_ALREADY_WEAK_RE, '再施弱即破(已有$1层)');
    const intUltraCompactT = intCompactT.replace(ULTRA_COMPACT_ALREADY_WEAK_RE, '再施弱');
    measurePx(ctx, FONT_SANS_12_B, intT, 12);
    if (intCompactT !== intT) measurePx(ctx, FONT_SANS_12_B, intCompactT, 12);
    if (intUltraCompactT !== intCompactT && intUltraCompactT !== intT) {
      measurePx(ctx, FONT_SANS_12_B, intUltraCompactT, 12);
    }
  }
}

/**
 * Pure `measureText`-only width-cache warmup safe to execute directly on the live battle
 * stage `CanvasRenderingContext2D` (zero pixel draws, preserves caller `ctx` state via
 * `save()`/`restore()`, idempotent via `METRICS_PREWARMED_CTX`, and resets cleanly on
 * `releaseBossStageContextCaches(ctx)`).
 */
export function prewarmBossStageMetrics(ctx: CanvasRenderingContext2D): void {
  let hasMetrics = false;
  try {
    hasMetrics = hasCanvasMetricsCtx(ctx);
  } catch {
    hasMetrics = false;
  }
  if (!hasMetrics) {
    return;
  }
  let alreadyWarm = false;
  try {
    alreadyWarm = METRICS_PREWARMED_CTX.has(ctx);
  } catch {
    alreadyWarm = false;
  }
  if (alreadyWarm) {
    return;
  }
  let saved = false;
  try {
    ctx.save();
    saved = true;
  } catch {
    return;
  }
  let completed = false;
  try {
    prewarmBossChargeMeasureCache(ctx);
    for (let i = 0; i < PREWARM_BOSS_HUD_VIEWS.length; i += 1) {
      prewarmBossHudViewMetrics(ctx, PREWARM_BOSS_HUD_VIEWS[i]!);
    }
    for (let i = 0; i < PREWARM_ENTRANCE_ARCHETYPES.length; i += 1) {
      const meta = getBossPresentationMeta(PREWARM_ENTRANCE_ARCHETYPES[i]!, 1);
      const entTag = meta.entranceSubtitleTag;
      const entWarn = meta.warningSummary.startsWith('⚠')
        ? meta.warningSummary
        : `⚠ ${meta.warningSummary}`;
      measurePx(ctx, FONT_SANS_13_B, entTag, 13);
      measurePx(ctx, FONT_SANS_14_B, entWarn, 14);
    }
    measurePx(ctx, FONT_SANS_13_B, '…', 13);
    completed = true;
  } catch {
    // Degrade cleanly on hostile/restricted Canvas2D mocks without escaping exceptions.
  } finally {
    if (saved) {
      try {
        ctx.restore();
      } catch {
        // Degrade cleanly on hostile/restricted Canvas2D mocks.
      }
    }
  }
  if (completed) {
    try {
      const warmedCache = WIDTH_CACHE.get(ctx);
      if (warmedCache !== undefined && warmedCache.size > 0) {
        METRICS_PREWARMED_CTX.add(ctx);
      }
    } catch {
      // Degrade cleanly on hostile/revoked proxies or invalid WeakSet keys.
    }
  }
}

let reusableWarmBossDir: BossStageDirector | null = null;
const WARM_PHASE1_ARG = {
  fromPhase: 1 as const,
  toPhase: 2 as const,
  phaseTitle: '浊潮返噬',
  detailTag: '护盾 +40 · 速度 +2',
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  viewportWidth: VIEWPORT.width as number,
  viewportHeight: VIEWPORT.height as number,
  seed: 1,
};
const WARM_PHASE2_ARG = {
  fromPhase: 2 as const,
  toPhase: 3 as const,
  phaseTitle: '终夜归瘴',
  detailTag: '护盾 +24 · 速度 +2',
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  viewportWidth: VIEWPORT.width as number,
  viewportHeight: VIEWPORT.height as number,
  seed: 4,
};
const WARM_BRAZIER_PHASE2_ARG = {
  fromPhase: 1 as const,
  toPhase: 2 as const,
  phaseTitle: '赤炉焚渊',
  detailTag: '护盾 +40 · 速度 +7 · 净异留虚弱',
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  viewportWidth: VIEWPORT.width as number,
  viewportHeight: VIEWPORT.height as number,
  seed: 6,
};
const WARM_BRAZIER_PHASE3_ARG = {
  fromPhase: 2 as const,
  toPhase: 3 as const,
  phaseTitle: '终夜融炉',
  detailTag: '护盾 +36 · 速度 +2 · 净异留虚弱',
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  viewportWidth: VIEWPORT.width as number,
  viewportHeight: VIEWPORT.height as number,
  seed: 7,
};
const WARM_SUMMON_ARG = {
  speciesName: '苔蚀兽',
  slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
} as const;
const WARM_BRAZIER_SUMMON_ARG = {
  speciesName: '烛烬兽',
  slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
} as const;
const WARM_SHIFT1_ARG = {
  fromElement: 'fire' as const,
  toElement: 'water' as const,
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  seed: 3,
} as const;
const WARM_SHIFT2_ARG = {
  fromElement: 'water' as const,
  toElement: 'wood' as const,
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  seed: 5,
} as const;
const WARM_BRAZIER_SHIFT1_ARG = {
  fromElement: 'metal' as const,
  toElement: 'fire' as const,
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  seed: 8,
} as const;
const WARM_BRAZIER_SHIFT2_ARG = {
  fromElement: 'fire' as const,
  toElement: 'earth' as const,
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  seed: 9,
} as const;
const WARM_INTERRUPT_ARG = {
  ultimateName: '破晓毒渊',
  selfDamage: 12,
  vulnerableApplied: 1,
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  seed: 2,
} as const;
const WARM_BRAZIER_INTERRUPT_ARG = {
  ultimateName: '熔铜镇压',
  selfDamage: 14,
  vulnerableApplied: 1,
  bossPos: BATTLE_STAGE_SLOTS.foeFront,
  seed: 10,
} as const;
const WARM_UNLEASH_ARG = {
  archetypeId: 'f5_abyss_fume' as const,
  ultimateId: 'abyss_fume_cataclysm' as const,
  element: 'wood' as const,
  totalDamage: 38,
  targetsHit: 3,
  targetRow: 'all' as const,
} as const;
const WARM_BRAZIER_UNLEASH_ARG = {
  archetypeId: 'f5_warden_brazier' as const,
  ultimateId: 'brazier_cataclysm' as const,
  phase: 2 as const,
  element: 'fire' as const,
  totalDamage: 42,
  targetsHit: 3,
  targetRow: 'all' as const,
} as const;
const WARM_DEFEAT_CLIMAX_ARG = {
  isFinalBoss: true,
  archetypeId: 'f5_abyss_fume' as const,
  maxPhases: 3 as const,
  outcome: 'slain' as const,
  bossName: '双瘴渊主 · 瘴蚀兽',
  rewardSummary: '全队回血 +24 · 获赠遗物',
  viewportWidth: VIEWPORT.width as number,
  viewportHeight: VIEWPORT.height as number,
};
const WARM_DEFEAT_F3_ARG = {
  isFinalBoss: false,
  archetypeId: 'f3_abyss' as const,
  maxPhases: 2 as const,
  outcome: 'pacted' as const,
  bossName: '渊蚀守坛 · 渊蚀兽',
  rewardSummary: '全队回血 +24 · 获赠遗物',
  viewportWidth: VIEWPORT.width as number,
  viewportHeight: VIEWPORT.height as number,
};

/**
 * Frame-0 offscreen GPU/font-atlas warmup for all 5 boss archetypes across Phases 1-3,
 * entrance warnings, charge-strip width metrics, and BossStageDirector ceremonies.
 * Uses two explicit passes so Pass 1 renders phase plaque + 五行转相 rings/badge BEFORE
 * Pass 2 triggers boss defeat (which clears them).
 * When `slice` (`0..BOSS_STAGE_PREWARM_SLICE_COUNT - 1`) is supplied, executes only
 * that micro-slice on the detached warmup context and releases per-context width/truncation
 * caches in `finally`. When called unsliced (`slice === undefined`), warms all slices and
 * retains `WIDTH_CACHE` on `ctx` (while clearing `TRUNC_CACHE`) so subsequent live HUD/charge
 * frames incur zero cold `measureText` misses.
 */
export function prewarmBossStageGraphics(
  ctx: CanvasRenderingContext2D,
  width: number = VIEWPORT.width,
  height: number = VIEWPORT.height,
  slice?: number,
): void {
  if (!hasCanvasDrawCtx(ctx) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return;
  }
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0) {
    return;
  }
  const runAll = slice === undefined;
  if (!runAll && !Number.isFinite(slice)) {
    return;
  }
  const resolvedSlice = runAll ? -1 : Math.floor(slice);
  if (!runAll && (resolvedSlice < 0 || resolvedSlice >= BOSS_STAGE_PREWARM_SLICE_COUNT)) {
    return;
  }

  if (runAll) {
    let alreadyWarm = false;
    try {
      alreadyWarm = PREWARMED_CTX.has(ctx);
    } catch {
      alreadyWarm = false;
    }
    if (alreadyWarm) {
      return;
    }
  }

  try {
    if (runAll) {
      prewarmBossStageMetrics(ctx);
      for (let i = 0; i < PREWARM_BOSS_HUD_VIEWS.length; i += 1) {
        drawBossHudBar(ctx, PREWARM_BOSS_HUD_VIEWS[i]!, 0, false, w);
      }
      for (let i = 0; i < PREWARM_ENTRANCE_ARCHETYPES.length; i += 1) {
        drawBossEntranceWarning(ctx, PREWARM_ENTRANCE_ARCHETYPES[i]!, 0, false, w, h, 1);
      }
    } else if (resolvedSlice === 0) {
      for (let i = 0; i < PREWARM_SLICE0_HUD_INDICES.length; i += 1) {
        drawBossHudBar(ctx, PREWARM_BOSS_HUD_VIEWS[PREWARM_SLICE0_HUD_INDICES[i]!]!, 0, false, w);
      }
      for (let i = 0; i < PREWARM_SLICE0_ENTRANCE_ARCHETYPES.length; i += 1) {
        drawBossEntranceWarning(ctx, PREWARM_SLICE0_ENTRANCE_ARCHETYPES[i]!, 0, false, w, h, 1);
      }
    }

    if (runAll || resolvedSlice === 1) {
      if (reusableWarmBossDir === null) {
        reusableWarmBossDir = new BossStageDirector({ reducedMotion: false });
      }
      const warmBossDir = reusableWarmBossDir;
      try {
        // Pass 1a: f5_abyss_fume phase plaque, coalesced phase, summon arrival, chained fire->water->wood shift, interrupt, unleash
        WARM_PHASE1_ARG.viewportWidth = w;
        WARM_PHASE1_ARG.viewportHeight = h;
        WARM_PHASE2_ARG.viewportWidth = w;
        WARM_PHASE2_ARG.viewportHeight = h;
        warmBossDir.reset();
        warmBossDir.beginStep();
        warmBossDir.triggerPhaseChange(WARM_PHASE1_ARG);
        warmBossDir.triggerPhaseChange(WARM_PHASE2_ARG);
        warmBossDir.triggerSummonArrival(WARM_SUMMON_ARG);
        warmBossDir.triggerElementShift(WARM_SHIFT1_ARG);
        warmBossDir.triggerElementShift(WARM_SHIFT2_ARG);
        warmBossDir.triggerChargeInterrupt(WARM_INTERRUPT_ARG);
        warmBossDir.triggerUltimateUnleashed(WARM_UNLEASH_ARG);
        warmBossDir.update(60);
        warmBossDir.drawOverlay(ctx, w, h);

        // Pass 1b: f5_warden_brazier Phase 2 & 3 ceremonies (赤炉焚渊 + 净异留虚弱 + 烛烬兽 + metal->fire / fire->earth + 熔铜镇压)
        WARM_BRAZIER_PHASE2_ARG.viewportWidth = w;
        WARM_BRAZIER_PHASE2_ARG.viewportHeight = h;
        warmBossDir.reset();
        warmBossDir.beginStep();
        warmBossDir.triggerPhaseChange(WARM_BRAZIER_PHASE2_ARG);
        warmBossDir.triggerSummonArrival(WARM_BRAZIER_SUMMON_ARG);
        warmBossDir.triggerElementShift(WARM_BRAZIER_SHIFT1_ARG);
        warmBossDir.triggerChargeInterrupt(WARM_BRAZIER_INTERRUPT_ARG);
        warmBossDir.triggerUltimateUnleashed(WARM_BRAZIER_UNLEASH_ARG);
        warmBossDir.update(60);
        warmBossDir.drawOverlay(ctx, w, h);

        WARM_BRAZIER_PHASE3_ARG.viewportWidth = w;
        WARM_BRAZIER_PHASE3_ARG.viewportHeight = h;
        warmBossDir.reset();
        warmBossDir.beginStep();
        warmBossDir.triggerPhaseChange(WARM_BRAZIER_PHASE3_ARG);
        warmBossDir.triggerElementShift(WARM_BRAZIER_SHIFT2_ARG);
        warmBossDir.update(60);
        warmBossDir.drawOverlay(ctx, w, h);

        // Pass 2: defeat ceremonies (F5 climax slain + F3 pacted) — rendered after Pass 1 so they never clobber phase/elemShift warmup
        WARM_DEFEAT_CLIMAX_ARG.viewportWidth = w;
        WARM_DEFEAT_CLIMAX_ARG.viewportHeight = h;
        warmBossDir.beginStep();
        warmBossDir.triggerBossDefeated(WARM_DEFEAT_CLIMAX_ARG);
        warmBossDir.update(60);
        warmBossDir.drawOverlay(ctx, w, h);

        WARM_DEFEAT_F3_ARG.viewportWidth = w;
        WARM_DEFEAT_F3_ARG.viewportHeight = h;
        warmBossDir.beginStep();
        warmBossDir.triggerBossDefeated(WARM_DEFEAT_F3_ARG);
        warmBossDir.update(60);
        warmBossDir.drawOverlay(ctx, w, h);
      } finally {
        warmBossDir.reset();
      }
    }

    // Pre-rasterize deduplicated CJK ceremony & HUD/charge glyph atlas across all 5 live bosses & 9 fonts.
    // Chunk at 18 chars without maxW so Skia caches native 1:1 glyph strikes (matching ExploreScene warmup).
    if (runAll) {
      drawBossCeremonyFontSlice(ctx, 0, BOSS_CEREMONY_WARMUP_FONTS.length);
      try {
        PREWARMED_CTX.add(ctx);
      } catch {
        // Degrade cleanly on hostile/revoked proxies or invalid WeakSet keys.
      }
    } else if (resolvedSlice === 2) {
      drawBossCeremonyFontSlice(ctx, 0, 1);
    } else if (resolvedSlice === 3) {
      drawBossCeremonyFontSlice(ctx, 1, 2);
    } else if (resolvedSlice === 4) {
      drawBossCeremonyFontSlice(ctx, 2, 5);
    } else if (resolvedSlice === 5) {
      drawBossCeremonyFontSlice(ctx, 5, BOSS_CEREMONY_WARMUP_FONTS.length);
    }
  } finally {
    if (!runAll) {
      releaseBossStageContextCaches(ctx);
    } else {
      try {
        TRUNC_CACHE.delete(ctx);
      } catch {
        // Degrade cleanly on hostile/revoked proxies or invalid WeakMap keys.
      }
    }
  }
}
