/**
 * Procedural Layered Ink-and-Jade Geometric Creature Renderer for Nightcodex (夜谱).
 *
 * Art direction:
 * - Eastern fantasy nocturnal ruins — abstract carved sumi-ink stone plates,
 *   luminous celadon-jade reliefs, restrained warm amber & WuXing mineral inlays,
 *   and smoothly bobbing floating geometric runes.
 * - Four structurally unmistakable clan silhouettes even at 32x32 pixels:
 *   1. corrode (蚀渊族): Asymmetrical fractured C-crescent arc + exiting erosion beads
 *   2. seal    (刻印族): Chamfered square stamp monolith + flanking hanging jade tablets
 *   3. echo    (幽鸣族): Concentric twin lunar chime rings + floating vertical spindle
 *   4. ember   (残薪族): Three-pointed upward spire crown over flat brazier + rising sparks
 *
 * Pure presentation layer: deterministic visual variation via FNV-1a + Mulberry32,
 * zero gameplay logic, zero external assets.
 */

import { CLAN_COLORS, ELEMENT_COLORS, PALETTE, registerAlphaTableHex, withAlpha } from './palette';
import type { ClanId, ElementId } from './palette';
import { SPRITE_NORMALIZED, createVisualRng, hashVisualSeed } from './coords';
import { drawElementEmblem } from './emblems';

export interface CreatureRenderSpec {
  readonly speciesId: string;
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly affixes?: readonly string[];
  readonly isBoss?: boolean;
  readonly undiscovered?: boolean;
  readonly facing?: 'right' | 'left';
  readonly hitFlash?: number;
}

type StyleIndex4 = 0 | 1 | 2 | 3;
type RenderPass = 'full' | 'undiscovered' | 'flash';
type Vec2 = readonly [number, number];

interface SpeciesVisualGenome {
  readonly phase: number;
  readonly aspectX: number;
  readonly aspectY: number;
  readonly bodyForm: StyleIndex4;
  readonly coreStyle: StyleIndex4;
  readonly crownStyle: StyleIndex4;
  readonly apertureStyle: StyleIndex4;
  readonly runeStyle: StyleIndex4;
  readonly flankVariant: StyleIndex4;
  readonly poiseTilt: number;
}

interface MutableRenderMetrics {
  size: number;
  r: number;
  isTiny: boolean;
  isLarge: boolean;
  rimWidth: number;
  fineStroke: number;
  timeSec: number;
  breathY: number;
  breathScale: number;
  clan: ClanId;
  element: ElementId;
  clanColor: string;
  elementColor: string;
  isBoss: boolean;
  undiscovered: boolean;
  flash: number;
}

type RenderMetrics = Readonly<MutableRenderMetrics>;

const DEFAULT_CLAN: ClanId = 'corrode';
const DEFAULT_ELEMENT: ElementId = 'metal';

function resolveSafeClan(clan: unknown): ClanId {
  return typeof clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_COLORS, clan)
    ? (clan as ClanId)
    : DEFAULT_CLAN;
}

function resolveSafeElement(element: unknown): ElementId {
  return typeof element === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_COLORS, element)
    ? (element as ElementId)
    : DEFAULT_ELEMENT;
}

function createMutableMetrics(): MutableRenderMetrics {
  return {
    size: 0,
    r: 0,
    isTiny: false,
    isLarge: false,
    rimWidth: 0,
    fineStroke: 0,
    timeSec: 0,
    breathY: 0,
    breathScale: 1,
    clan: DEFAULT_CLAN,
    element: DEFAULT_ELEMENT,
    clanColor: CLAN_COLORS.corrode,
    elementColor: ELEMENT_COLORS.metal,
    isBoss: false,
    undiscovered: false,
    flash: 0,
  };
}

const SCRATCH_METRICS: MutableRenderMetrics = createMutableMetrics();
let scratchMetricsInUse = false;

function toStyleIndex4(val: number): StyleIndex4 {
  const idx = Math.floor(val * 4) % 4;
  if (idx === 1) return 1;
  if (idx === 2) return 2;
  if (idx === 3) return 3;
  return 0;
}

const SPECIES_GENOME_CACHE = new Map<string, SpeciesVisualGenome>();
const MAX_SPECIES_GENOME_CACHE = 512;

/**
 * Deterministic silhouette disambiguation overrides for same-clan species pairs whose
 * raw FNV-1a hashes collided onto the same macro bodyForm/crownStyle archetypes:
 * - ember_shrine (龛烬兽) vs ember_candle (烛烬兽): broad architectural shrine-eaves + bronze
 *   shrine brazier with chained pendants vs tall slender taper-candle spire on footed chalice.
 * - echo_cresset (燎鸣兽) vs echo_flint (燧鸣兽): wide split-crescent winged gong + horned crown +
 *   chime pendants vs tall vertical temple-bell arch + hanging clapper.
 * - ember_hearth (灶烬兽) & ember_mound (墩烬兽) vs ember_kiln (窑烬兽): broad clay cooking-hearth
 *   with eave-horns & curved basin, and tall stepped rammed-earth beacon tower with pagoda cap &
 *   altar plinth, separating the Earth-Ember triplet from ember_kiln's kiln chimney and from
 *   ember_spring/ember_beacon across elements.
 * - ember_incense (香烬兽) vs ember_lamp (盏烬兽) & ember_candle (烛烬兽): compact winged incense
 *   censer crown (飞翼香炉冠) over curved incense-boat tray (弯月香舟) with sweeping smoke-horns,
 *   distinct from both ember_candle's tall narrow taper spire and ember_lamp's forked hanging lamp.
 * - ember_locust (槐烬兽) & ember_mulberry (桑烬兽) vs ember_shrine (龛烬兽) & ember_candle (烛烬兽):
 *   compact twin-horn forked charred locust crown on stepped plinth and halo-crowned mulberry spire
 *   with chained pendants, cleanly separating Wood-Ember from both ember_shrine and ember_candle.
 * - corrode_ash (灰蚀兽) vs corrode_fume (瘴蚀兽): slender sweeping ash-sickle with kiln-eave cap
 *   and trailing ash tendrils vs broad serrated jaw-crescent with twin horns.
 * - seal_gouge (凿印兽) vs seal_nail (钉印兽) & seal_script (篆印兽): wide notched heavy bronze
 *   block with twin pointed chisel-blades & horned crest vs tall carved bronze-stud stele.
 * - echo_conch (螺鸣兽) vs echo_well (井鸣兽) & echo_tide (汐鸣兽): tall tapered temple-conch bell
 *   dome with sweeping conch horns & hanging sea-chime pendants vs wide winged gong & octagonal tide.
 * - echo_anvil (砧鸣兽) & echo_ocarina (埙鸣兽) vs echo_chime (磬鸣兽) & echo_conch (螺鸣兽):
 *   tall bell-finial iron-bar anvil chime and resonant circular clay ocarina ring with horned crest
 *   & pendants, separating Earth-Echo from echo_chime and breaking cross-element echo_conch parity.
 * - echo_torch (炬鸣兽) & echo_string (弦鸣兽) vs echo_cresset (燎鸣兽): compact winged fire-torch
 *   with pagoda cap & spark-studs and compact finial-crowned harp-ring with lute bridge arcs.
 * - echo_cymbal (钹鸣兽) vs echo_cresset (燎鸣兽) & Metal-Echo siblings: compact circular bronze
 *   cymbal ring with stepped eaves cap & lute arcs, eliminating cross-element echo_cresset overlap.
 * - Stage 7 R16B residual twin/triplet eliminations across all 4 clans:
 *   - seal_vermilion (朱印兽): tall sleek horned cinnabar stele with curved guard slips, separating
 *     the Fire-Seal triplet from stepped seal_lacquer & compact twin-scroll seal_wax while clearing
 *     its cross-element 2:1:0 tuple overlap with seal_mirror/seal_peach.
 *   - echo_xiao (箫鸣兽), echo_zither (琴鸣兽), echo_drum (鼓鸣兽): compact halo-crowned flute ring
 *     with wind-chime pendants, compact winged zither gong with lute bridge arcs, and broad ceremonial
 *     war-drum with hanging chime bars, separating all 5 Wood-Echo siblings cleanly.
 *   - ember_phosphor (磷烬兽): tall slender ghost-flame pagoda spire with floating halo jewel,
 *     distinct from all Water-Ember vessels.
 *   - ember_chain (链烬兽): twin-horn forked forge-chain spire with dangling linked ember-chain
 *     pendants, separating Metal-Ember from ember_forge/ember_brazier/ember_hook.
 *   - seal_inscribe (铭印兽): compact twin-scroll bronze inscription plaque with pagoda eaves cap &
 *     curved guard slips, cleanly separated from all 4 Metal-Seal partners.
 *   - echo_vessel (瓮鸣兽), corrode_bronze (铜蚀兽), corrode_thorn (棘蚀兽): eliminate residual
 *     < 0.045 Earth-Echo, Metal-Corrode, and Wood-Corrode pairs across the full 136-pair roster.
 */
const SPECIES_GENOME_OVERRIDES: Readonly<Record<string, Partial<SpeciesVisualGenome>>> = {
  ember_shrine: {
    bodyForm: 0,
    coreStyle: 0,
    crownStyle: 2,
    flankVariant: 3,
    aspectX: 1.08,
    aspectY: 0.91,
  },
  ember_candle: {
    bodyForm: 1,
    coreStyle: 1,
    crownStyle: 1,
    flankVariant: 0,
    aspectX: 0.91,
    aspectY: 1.06,
  },
  echo_cresset: {
    bodyForm: 1,
    coreStyle: 1,
    crownStyle: 0,
    flankVariant: 2,
    aspectX: 1.08,
    aspectY: 0.94,
  },
  ember_hearth: {
    bodyForm: 0,
    coreStyle: 2,
    crownStyle: 0,
    flankVariant: 0,
    aspectX: 1.04,
    aspectY: 0.91,
  },
  ember_mound: {
    bodyForm: 1,
    coreStyle: 3,
    crownStyle: 2,
    flankVariant: 0,
    aspectX: 0.91,
    aspectY: 1.0,
  },
  ember_incense: {
    bodyForm: 3,
    coreStyle: 2,
    crownStyle: 0,
    flankVariant: 0,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  ember_locust: {
    bodyForm: 2,
    coreStyle: 3,
    crownStyle: 0,
    flankVariant: 0,
    aspectX: 0.91,
    aspectY: 1.0,
  },
  ember_mulberry: {
    bodyForm: 1,
    coreStyle: 3,
    crownStyle: 3,
    flankVariant: 3,
    aspectX: 0.91,
    aspectY: 1.08,
  },
  corrode_ash: {
    bodyForm: 1,
    coreStyle: 1,
    crownStyle: 2,
    flankVariant: 3,
    aspectX: 0.92,
    aspectY: 1.07,
  },
  seal_gouge: {
    bodyForm: 1,
    coreStyle: 3,
    crownStyle: 0,
    flankVariant: 1,
    aspectX: 1.09,
    aspectY: 0.91,
  },
  echo_conch: {
    bodyForm: 0,
    coreStyle: 2,
    crownStyle: 0,
    flankVariant: 2,
    aspectX: 1.02,
    aspectY: 1.09,
  },
  echo_anvil: {
    bodyForm: 0,
    coreStyle: 2,
    crownStyle: 1,
    flankVariant: 2,
    aspectX: 0.91,
    aspectY: 1.09,
  },
  echo_ocarina: {
    bodyForm: 3,
    coreStyle: 0,
    crownStyle: 0,
    flankVariant: 2,
    aspectX: 0.91,
    aspectY: 1.09,
  },
  echo_torch: {
    bodyForm: 1,
    coreStyle: 0,
    crownStyle: 2,
    flankVariant: 1,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  echo_string: {
    bodyForm: 3,
    coreStyle: 0,
    crownStyle: 1,
    flankVariant: 3,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  echo_cymbal: {
    bodyForm: 3,
    coreStyle: 0,
    crownStyle: 2,
    flankVariant: 3,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  seal_vermilion: {
    bodyForm: 0,
    coreStyle: 3,
    crownStyle: 0,
    flankVariant: 3,
    aspectX: 0.91,
    aspectY: 1.09,
  },
  echo_xiao: {
    bodyForm: 3,
    coreStyle: 0,
    crownStyle: 3,
    flankVariant: 2,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  echo_zither: {
    bodyForm: 1,
    coreStyle: 0,
    crownStyle: 3,
    flankVariant: 3,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  echo_drum: {
    bodyForm: 1,
    coreStyle: 1,
    crownStyle: 3,
    flankVariant: 2,
    aspectX: 1.09,
    aspectY: 1.09,
  },
  ember_phosphor: {
    bodyForm: 1,
    coreStyle: 1,
    crownStyle: 3,
    flankVariant: 0,
    aspectX: 0.91,
    aspectY: 1.09,
  },
  ember_chain: {
    bodyForm: 2,
    coreStyle: 1,
    crownStyle: 0,
    flankVariant: 3,
    aspectX: 1.09,
    aspectY: 1.09,
  },
  seal_inscribe: {
    bodyForm: 3,
    coreStyle: 2,
    crownStyle: 2,
    flankVariant: 3,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  echo_vessel: {
    bodyForm: 1,
    coreStyle: 0,
    crownStyle: 0,
    flankVariant: 3,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  corrode_bronze: {
    bodyForm: 3,
    coreStyle: 3,
    crownStyle: 1,
    flankVariant: 2,
    aspectX: 0.91,
    aspectY: 0.91,
  },
  corrode_thorn: {
    bodyForm: 2,
    coreStyle: 1,
    crownStyle: 1,
    flankVariant: 3,
    aspectX: 1.09,
    aspectY: 0.91,
  },
};

const MAX_CREATURE_AFFIXES = 16;
const MAX_PREWARM_SPECS = 256;
const MAX_PREWARM_SIZES = 16;
const MAX_SPECIES_CACHE_KEY_LEN = 128;
const MAX_RENDER_CANVAS_SIZE = 1024;

function isSafeCreatureRecord(val: unknown): val is Record<string, unknown> {
  if (val == null || typeof val !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(val);
  } catch {
    return false;
  }
}

function isSafeCreatureArray(val: unknown): val is readonly unknown[] {
  if (val == null || typeof val !== 'object') {
    return false;
  }
  try {
    return Array.isArray(val);
  } catch {
    return false;
  }
}

function safeCreatureBoundedLength(arr: readonly unknown[], cap: number): number {
  try {
    const len = arr.length;
    if (typeof len !== 'number' || !Number.isFinite(len) || len <= 0) {
      return 0;
    }
    return len > cap ? cap : Math.floor(len);
  } catch {
    return 0;
  }
}

function safeCreatureHasIndex(arr: readonly unknown[], idx: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, idx);
  } catch {
    return false;
  }
}

function safeCreatureProp<T>(obj: unknown, key: string, fallback: T): T {
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return fallback;
  }
}

function deriveSpeciesGenome(speciesId: string): SpeciesVisualGenome {
  const safeSpeciesId = typeof speciesId === 'string' ? speciesId : '';
  const cacheableKey = safeSpeciesId.length <= MAX_SPECIES_CACHE_KEY_LEN;
  if (cacheableKey) {
    const cached = SPECIES_GENOME_CACHE.get(safeSpeciesId);
    if (cached !== undefined) {
      return cached;
    }
  }
  // Core [R156-3][P1]: Truncate oversized speciesId before hashing so >128-char inputs stay O(1).
  const hashKey = cacheableKey
    ? safeSpeciesId
    : safeSpeciesId.slice(0, MAX_SPECIES_CACHE_KEY_LEN);
  const seed = hashVisualSeed(hashKey);
  const rng = createVisualRng(seed);
  const archRng = createVisualRng(hashVisualSeed(`${hashKey}:arch`));
  const phase = rng() * Math.PI * 2;
  // Constrain base aspect shift to +/-9% so clan silhouettes stay anchored; bodyForm adds deliberate macro variety.
  const baseAspectX = 0.91 + rng() * 0.18;
  const baseAspectY = 0.91 + rng() * 0.18;
  const baseCrownStyle = toStyleIndex4(rng());
  const baseApertureStyle = toStyleIndex4(rng());
  const baseRuneStyle = toStyleIndex4(rng());
  const baseBodyForm = toStyleIndex4(archRng());
  const baseCoreStyle = toStyleIndex4(archRng());
  const baseFlankVariant = toStyleIndex4(archRng());
  const basePoiseTilt = (rng() - 0.5) * 0.08;

  const override =
    cacheableKey && Object.prototype.hasOwnProperty.call(SPECIES_GENOME_OVERRIDES, safeSpeciesId)
      ? SPECIES_GENOME_OVERRIDES[safeSpeciesId]
      : undefined;

  const genome: SpeciesVisualGenome = {
    phase,
    aspectX: override !== undefined && override.aspectX !== undefined ? override.aspectX : baseAspectX,
    aspectY: override !== undefined && override.aspectY !== undefined ? override.aspectY : baseAspectY,
    bodyForm: override !== undefined && override.bodyForm !== undefined ? override.bodyForm : baseBodyForm,
    coreStyle: override !== undefined && override.coreStyle !== undefined ? override.coreStyle : baseCoreStyle,
    crownStyle: override !== undefined && override.crownStyle !== undefined ? override.crownStyle : baseCrownStyle,
    apertureStyle:
      override !== undefined && override.apertureStyle !== undefined ? override.apertureStyle : baseApertureStyle,
    runeStyle: override !== undefined && override.runeStyle !== undefined ? override.runeStyle : baseRuneStyle,
    flankVariant:
      override !== undefined && override.flankVariant !== undefined ? override.flankVariant : baseFlankVariant,
    poiseTilt: override !== undefined && override.poiseTilt !== undefined ? override.poiseTilt : basePoiseTilt,
  };
  if (cacheableKey) {
    if (SPECIES_GENOME_CACHE.size >= MAX_SPECIES_GENOME_CACHE) {
      const oldestKey = SPECIES_GENOME_CACHE.keys().next().value;
      if (oldestKey !== undefined) {
        SPECIES_GENOME_CACHE.delete(oldestKey);
      }
    }
    SPECIES_GENOME_CACHE.set(safeSpeciesId, genome);
  }
  return genome;
}

function fillMetrics(
  out: MutableRenderMetrics,
  spec: CreatureRenderSpec,
  size: number,
  timeSec: number,
  genome: SpeciesVisualGenome,
): RenderMetrics {
  const r = size * SPRITE_NORMALIZED.radiusFactor;
  const isTiny = size <= 40;
  const isLarge = size >= 96;
  const rimWidth = isTiny
    ? Math.max(1.6, size * 0.052)
    : isLarge
      ? Math.max(1.5, size * 0.025)
      : Math.max(1.75, size * 0.03);
  const fineStroke = isTiny ? Math.max(1.2, size * 0.038) : Math.max(1.0, size * 0.015);
  const breathWave = Math.sin(timeSec * 2.1 + genome.phase);
  const breathY = breathWave * 0.03 * r;
  const breathScale = 1 + breathWave * 0.014;
  const flash =
    typeof spec.hitFlash === 'number' && Number.isFinite(spec.hitFlash)
      ? Math.max(0, Math.min(1, spec.hitFlash))
      : 0;

  const safeClan = resolveSafeClan(spec.clan);
  const safeElement = resolveSafeElement(spec.element);

  out.size = size;
  out.r = r;
  out.isTiny = isTiny;
  out.isLarge = isLarge;
  out.rimWidth = rimWidth;
  out.fineStroke = fineStroke;
  out.timeSec = timeSec;
  out.breathY = breathY;
  out.breathScale = breathScale;
  out.clan = safeClan;
  out.element = safeElement;
  out.clanColor = CLAN_COLORS[safeClan];
  out.elementColor = ELEMENT_COLORS[safeElement];
  out.isBoss = Boolean(spec.isBoss);
  out.undiscovered = Boolean(spec.undiscovered);
  out.flash = flash;
  return out;
}

const TWO_PI = Math.PI * 2;
const SIGN_PAIR: readonly [-1, 1] = [-1, 1];
const QUADRANT_CORNERS: readonly Vec2[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];
const CORRODE_SPORE_Y_OFFSETS: readonly number[] = [-0.3, 0.02, 0.34];
const CORRODE_TINY_SPORE_Y_OFFSETS: readonly number[] = [-0.32, 0.34];
const ECHO_CARDINAL_TICKS: readonly number[] = [0, Math.PI, -Math.PI * 0.5];
const ECHO_WAVE_ANGLES: readonly number[] = [0, Math.PI];
const BOSS_ARCH_HALF_SPAN = 0.33 * Math.PI; // ~59 deg each side (wide twin ceremonial arches)
const BOSS_ECHO_ARCH_HALF_SPAN = 0.35 * Math.PI; // ~63 deg enveloping resonant chime twin rings
const BOSS_ECHO_BEAD_DIRS: readonly [Vec2, Vec2, Vec2, Vec2] = [
  [Math.cos(-BOSS_ECHO_ARCH_HALF_SPAN), Math.sin(-BOSS_ECHO_ARCH_HALF_SPAN)],
  [Math.cos(BOSS_ECHO_ARCH_HALF_SPAN), Math.sin(BOSS_ECHO_ARCH_HALF_SPAN)],
  [Math.cos(Math.PI - BOSS_ECHO_ARCH_HALF_SPAN), Math.sin(Math.PI - BOSS_ECHO_ARCH_HALF_SPAN)],
  [Math.cos(Math.PI + BOSS_ECHO_ARCH_HALF_SPAN), Math.sin(Math.PI + BOSS_ECHO_ARCH_HALF_SPAN)],
];
type FangTrig6 = readonly [number, number, number, number, number, number];
const BOSS_CORRODE_FANG_TRIG: readonly [FangTrig6, FangTrig6, FangTrig6, FangTrig6, FangTrig6, FangTrig6] = [
  [
    Math.cos(-0.28 * Math.PI),
    Math.sin(-0.28 * Math.PI),
    Math.cos(-0.28 * Math.PI - 0.065),
    Math.sin(-0.28 * Math.PI - 0.065),
    Math.cos(-0.28 * Math.PI + 0.065),
    Math.sin(-0.28 * Math.PI + 0.065),
  ],
  [1, 0, Math.cos(-0.065), Math.sin(-0.065), Math.cos(0.065), Math.sin(0.065)],
  [
    Math.cos(0.28 * Math.PI),
    Math.sin(0.28 * Math.PI),
    Math.cos(0.28 * Math.PI - 0.065),
    Math.sin(0.28 * Math.PI - 0.065),
    Math.cos(0.28 * Math.PI + 0.065),
    Math.sin(0.28 * Math.PI + 0.065),
  ],
  [
    Math.cos(Math.PI - 0.28 * Math.PI),
    Math.sin(Math.PI - 0.28 * Math.PI),
    Math.cos(Math.PI - 0.28 * Math.PI - 0.065),
    Math.sin(Math.PI - 0.28 * Math.PI - 0.065),
    Math.cos(Math.PI - 0.28 * Math.PI + 0.065),
    Math.sin(Math.PI - 0.28 * Math.PI + 0.065),
  ],
  [-1, 0, Math.cos(Math.PI - 0.065), Math.sin(Math.PI - 0.065), Math.cos(Math.PI + 0.065), Math.sin(Math.PI + 0.065)],
  [
    Math.cos(Math.PI + 0.28 * Math.PI),
    Math.sin(Math.PI + 0.28 * Math.PI),
    Math.cos(Math.PI + 0.28 * Math.PI - 0.065),
    Math.sin(Math.PI + 0.28 * Math.PI - 0.065),
    Math.cos(Math.PI + 0.28 * Math.PI + 0.065),
    Math.sin(Math.PI + 0.28 * Math.PI + 0.065),
  ],
];
const EMBER_CHAIN_Y_OFFSETS: readonly number[] = [0.06, 0.22];

function traceChamferedRect(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  chamfer: number,
): void {
  const c = Math.max(0, Math.min(chamfer, halfW * 0.65, halfH * 0.65));
  const left = cx - halfW;
  const right = cx + halfW;
  const top = cy - halfH;
  const bottom = cy + halfH;

  ctx.beginPath();
  ctx.moveTo(left + c, top);
  ctx.lineTo(right - c, top);
  ctx.lineTo(right, top + c);
  ctx.lineTo(right, bottom - c);
  ctx.lineTo(right - c, bottom);
  ctx.lineTo(left + c, bottom);
  ctx.lineTo(left, bottom - c);
  ctx.lineTo(left, top + c);
  ctx.closePath();
}

function traceDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy);
  ctx.closePath();
}

function traceHexagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  const shoulderY = halfH * 0.48;
  ctx.beginPath();
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy - shoulderY);
  ctx.lineTo(cx + halfW, cy + shoulderY);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy + shoulderY);
  ctx.lineTo(cx - halfW, cy - shoulderY);
  ctx.closePath();
}

const MAX_CACHED_GRADIENTS_PER_CTX = 512;
const GRADIENT_LRU_TOUCH_THRESHOLD = Math.floor(MAX_CACHED_GRADIENTS_PER_CTX * 0.75);
let gradientCacheByCtx = new WeakMap<CanvasRenderingContext2D, Map<number, CanvasGradient>>();
let activeGradCacheDepth = 0;
let activeGradCacheCtx: CanvasRenderingContext2D | null = null;
let activeGradCache: Map<number, CanvasGradient> | null = null;

// Gradient kind tags packed into 30-bit positive V8 Smi keys (zero heap/string allocation).
// Bit layout (normal coords q1,q2 in [-2048, +2047], covers creatures up to ~2,300px):
//   bits 27..29: kind (0..5)
//   bits 24..26: colorId (0..5)
//   bits 12..23: q1 + 2048 (0..4095)
//   bits  0..11: q2 + 2048 (0..4095)
// Overflow fallback (>= 0x40000000) preserves collision-free exact 53-bit integer keys
// for coordinates in [-65536, 65535]; extreme out-of-range or non-finite inputs return NaN
// so lookupCachedGradient/storeCachedGradient bypass the cache without collisions or pollution.
const GRAD_KIND_INK = 0;
const GRAD_KIND_JADE = 1;
const GRAD_KIND_FLASH = 2;
const GRAD_KIND_RUNE = 3;
const GRAD_KIND_BOSS = 4;
const GRAD_KIND_EMBER_RIM = 5;

const GRAD_COORD_BIAS = 2048;
const GRAD_OVERFLOW_BASE = 0x40000000;
const GRAD_OVERFLOW_BIAS = 65536;
const GRAD_OVERFLOW_MIN = -65536;
const GRAD_OVERFLOW_MAX = 65535;
const GRAD_OVERFLOW_STRIDE_1 = 131072; // 2^17
const GRAD_OVERFLOW_STRIDE_KIND = 17179869184; // 2^34

function resolveGradientColorId(color: string): number {
  if (color === PALETTE.clanCorrode) return 0;
  if (color === PALETTE.clanSeal) return 1;
  if (color === PALETTE.clanEcho) return 2;
  if (color === PALETTE.clanEmber) return 3;
  if (color === PALETTE.jadeBright) return 4;
  return 5;
}

function packGradientKey1(kind: number, colorId: number, q1: number): number {
  const u1 = q1 + GRAD_COORD_BIAS;
  if (u1 >= 0 && u1 <= 0xfff) {
    return (kind << 27) | (colorId << 24) | (u1 << 12);
  }
  if (q1 >= GRAD_OVERFLOW_MIN && q1 <= GRAD_OVERFLOW_MAX) {
    return (
      GRAD_OVERFLOW_BASE +
      ((kind << 3) | colorId) * GRAD_OVERFLOW_STRIDE_KIND +
      (q1 + GRAD_OVERFLOW_BIAS) * GRAD_OVERFLOW_STRIDE_1
    );
  }
  return Number.NaN;
}

function packGradientKey2(kind: number, colorId: number, q1: number, q2: number): number {
  const u1 = q1 + GRAD_COORD_BIAS;
  const u2 = q2 + GRAD_COORD_BIAS;
  if (u1 >= 0 && u1 <= 0xfff && u2 >= 0 && u2 <= 0xfff) {
    return (kind << 27) | (colorId << 24) | (u1 << 12) | u2;
  }
  if (
    q1 >= GRAD_OVERFLOW_MIN &&
    q1 <= GRAD_OVERFLOW_MAX &&
    q2 >= GRAD_OVERFLOW_MIN &&
    q2 <= GRAD_OVERFLOW_MAX
  ) {
    return (
      GRAD_OVERFLOW_BASE +
      ((kind << 3) | colorId) * GRAD_OVERFLOW_STRIDE_KIND +
      (q1 + GRAD_OVERFLOW_BIAS) * GRAD_OVERFLOW_STRIDE_1 +
      (q2 + GRAD_OVERFLOW_BIAS)
    );
  }
  return Number.NaN;
}

function getOrCreateGradientCache(ctx: CanvasRenderingContext2D): Map<number, CanvasGradient> {
  if (ctx === activeGradCacheCtx && activeGradCache !== null) {
    return activeGradCache;
  }
  let cache = gradientCacheByCtx.get(ctx);
  if (cache === undefined) {
    cache = new Map<number, CanvasGradient>();
    gradientCacheByCtx.set(ctx, cache);
  }
  if (activeGradCacheDepth > 0) {
    activeGradCacheCtx = ctx;
    activeGradCache = cache;
  }
  return cache;
}

function lookupCachedGradient(
  cache: Map<number, CanvasGradient>,
  key: number,
): CanvasGradient | undefined {
  if (Number.isNaN(key)) {
    return undefined;
  }
  const existing = cache.get(key);
  if (existing !== undefined && cache.size >= GRADIENT_LRU_TOUCH_THRESHOLD) {
    // Refresh recency (LRU) only once approaching capacity so steady-state combat hits avoid Map churn.
    cache.delete(key);
    cache.set(key, existing);
  }
  return existing;
}

function storeCachedGradient(
  cache: Map<number, CanvasGradient>,
  key: number,
  grad: CanvasGradient,
): CanvasGradient {
  if (Number.isNaN(key)) {
    return grad;
  }
  if (cache.size >= MAX_CACHED_GRADIENTS_PER_CTX) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, grad);
  return grad;
}

function safeCreateLinearGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): CanvasGradient | null {
  try {
    const createFn = ctx.createLinearGradient;
    if (typeof createFn !== 'function') {
      return null;
    }
    const grad = createFn.call(ctx, x0, y0, x1, y1);
    if (grad == null || typeof grad.addColorStop !== 'function') {
      return null;
    }
    return grad;
  } catch {
    return null;
  }
}

function safeCreateRadialGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
): CanvasGradient | null {
  try {
    const createFn = ctx.createRadialGradient;
    if (typeof createFn !== 'function') {
      return null;
    }
    const grad = createFn.call(ctx, x0, y0, r0, x1, y1, r1);
    if (grad == null || typeof grad.addColorStop !== 'function') {
      return null;
    }
    return grad;
  } catch {
    return null;
  }
}

function makeInkGradient(
  ctx: CanvasRenderingContext2D,
  topY: number,
  botY: number,
): CanvasGradient | string {
  const cache = getOrCreateGradientCache(ctx);
  const qTopY2 = Math.round(topY * 2) + 0;
  const rawQBotY2 = Math.round(botY * 2) + 0;
  const qBotY2 = rawQBotY2 === qTopY2 ? qTopY2 + 1 : rawQBotY2;
  const key = packGradientKey2(GRAD_KIND_INK, 0, qTopY2, qBotY2);
  const existing = lookupCachedGradient(cache, key);
  if (existing !== undefined) {
    return existing;
  }
  const qTopY = qTopY2 * 0.5;
  const qBotY = qBotY2 * 0.5;
  const grad = safeCreateLinearGradient(ctx, 0, qTopY, 0, qBotY);
  if (grad === null) {
    return PALETTE.inkDeep;
  }
  try {
    grad.addColorStop(0, PALETTE.inkMid);
    grad.addColorStop(0.42, PALETTE.inkDeep);
    grad.addColorStop(1, PALETTE.bgAbyss);
  } catch {
    return PALETTE.inkDeep;
  }
  return storeCachedGradient(cache, key, grad);
}

function makeJadeGradient(
  ctx: CanvasRenderingContext2D,
  topY: number,
  botY: number,
): CanvasGradient | string {
  const cache = getOrCreateGradientCache(ctx);
  const qTopY2 = Math.round(topY * 2) + 0;
  const rawQBotY2 = Math.round(botY * 2) + 0;
  const qBotY2 = rawQBotY2 === qTopY2 ? qTopY2 + 1 : rawQBotY2;
  const key = packGradientKey2(GRAD_KIND_JADE, 0, qTopY2, qBotY2);
  const existing = lookupCachedGradient(cache, key);
  if (existing !== undefined) {
    return existing;
  }
  const qTopY = qTopY2 * 0.5;
  const qBotY = qBotY2 * 0.5;
  const grad = safeCreateLinearGradient(ctx, 0, qTopY, 0, qBotY);
  if (grad === null) {
    return PALETTE.jadeMid;
  }
  try {
    grad.addColorStop(0, PALETTE.jadeBright);
    grad.addColorStop(0.32, PALETTE.jadeMid);
    grad.addColorStop(1, PALETTE.jadeDark);
  } catch {
    return PALETTE.jadeMid;
  }
  return storeCachedGradient(cache, key, grad);
}

const WARM_IVORY_FLASH = '#FFF6DF';
registerAlphaTableHex(WARM_IVORY_FLASH);
const DASH_EMPTY: number[] = [];
const SCRATCH_DASH_PAIR: [number, number] = [3, 2];
const SCRATCH_ELEMENT_EMBLEM_OPTS: {
  color: string;
  lineWidth: number;
  bypassCache: boolean;
} = {
  color: PALETTE.textPrimary,
  lineWidth: 1.5,
  bypassCache: false,
};

// Precomputed invariant withAlpha() strings (computed once at module load for exact 3-decimal parity)
const RGBA_TEXT_PRIMARY_94 = withAlpha(PALETTE.textPrimary, 0.94);
const RGBA_WARM_IVORY_88 = withAlpha(WARM_IVORY_FLASH, 0.88);
const RGBA_AMBER_BRIGHT_92 = withAlpha(PALETTE.amberBright, 0.92);
const RGBA_AMBER_BRIGHT_90 = withAlpha(PALETTE.amberBright, 0.9);
const RGBA_AMBER_BRIGHT_76 = withAlpha(PALETTE.amberBright, 0.76);
const RGBA_AMBER_BRIGHT_68 = withAlpha(PALETTE.amberBright, 0.68);
const RGBA_AMBER_BRIGHT_34 = withAlpha(PALETTE.amberBright, 0.34);
const RGBA_AMBER_PRIMARY_94 = withAlpha(PALETTE.amberPrimary, 0.94);
const RGBA_AMBER_PRIMARY_14 = withAlpha(PALETTE.amberPrimary, 0.14);
const RGBA_AMBER_PRIMARY_00 = withAlpha(PALETTE.amberPrimary, 0);

const RGBA_BORDER_STRONG_92 = withAlpha(PALETTE.borderStrong, 0.92);
const RGBA_BORDER_STRONG_90 = withAlpha(PALETTE.borderStrong, 0.9);
const RGBA_BORDER_STRONG_88 = withAlpha(PALETTE.borderStrong, 0.88);
const RGBA_BORDER_STRONG_86 = withAlpha(PALETTE.borderStrong, 0.86);
const RGBA_BORDER_STRONG_85 = withAlpha(PALETTE.borderStrong, 0.85);
const RGBA_BORDER_STRONG_84 = withAlpha(PALETTE.borderStrong, 0.84);
const RGBA_BORDER_STRONG_82 = withAlpha(PALETTE.borderStrong, 0.82);
const RGBA_BORDER_STRONG_62 = withAlpha(PALETTE.borderStrong, 0.62);
const RGBA_BORDER_STRONG_45 = withAlpha(PALETTE.borderStrong, 0.45);
const RGBA_BORDER_STRONG_42 = withAlpha(PALETTE.borderStrong, 0.42);

const RGBA_BG_ABYSS_28 = withAlpha(PALETTE.bgAbyss, 0.28);
const RGBA_BG_ABYSS_36 = withAlpha(PALETTE.bgAbyss, 0.36);
const RGBA_BG_ABYSS_42 = withAlpha(PALETTE.bgAbyss, 0.42);
const RGBA_BG_ABYSS_54 = withAlpha(PALETTE.bgAbyss, 0.54);

const RGBA_INK_DEEP_88 = withAlpha(PALETTE.inkDeep, 0.88);
const RGBA_INK_WASH_88 = withAlpha(PALETTE.inkWash, 0.88);
const RGBA_INK_WASH_54 = withAlpha(PALETTE.inkWash, 0.54);
const RGBA_INK_WASH_52 = withAlpha(PALETTE.inkWash, 0.52);
const RGBA_INK_WASH_48 = withAlpha(PALETTE.inkWash, 0.48);

const RGBA_JADE_DARK_72 = withAlpha(PALETTE.jadeDark, 0.72);
const RGBA_JADE_BRIGHT_94 = withAlpha(PALETTE.jadeBright, 0.94);
const RGBA_JADE_BRIGHT_92 = withAlpha(PALETTE.jadeBright, 0.92);
const RGBA_JADE_BRIGHT_90 = withAlpha(PALETTE.jadeBright, 0.9);
const RGBA_JADE_BRIGHT_88 = withAlpha(PALETTE.jadeBright, 0.88);
const RGBA_JADE_BRIGHT_86 = withAlpha(PALETTE.jadeBright, 0.86);
const RGBA_JADE_BRIGHT_84 = withAlpha(PALETTE.jadeBright, 0.84);
const RGBA_JADE_BRIGHT_80 = withAlpha(PALETTE.jadeBright, 0.8);
const RGBA_JADE_BRIGHT_78 = withAlpha(PALETTE.jadeBright, 0.78);
const RGBA_JADE_BRIGHT_72 = withAlpha(PALETTE.jadeBright, 0.72);

const RGBA_CLAN_CORRODE_92 = withAlpha(PALETTE.clanCorrode, 0.92);
const RGBA_CLAN_CORRODE_88 = withAlpha(PALETTE.clanCorrode, 0.88);
const RGBA_CLAN_SEAL_92 = withAlpha(PALETTE.clanSeal, 0.92);
const RGBA_CLAN_SEAL_78 = withAlpha(PALETTE.clanSeal, 0.78);
const RGBA_CLAN_SEAL_74 = withAlpha(PALETTE.clanSeal, 0.74);
const RGBA_CLAN_SEAL_72 = withAlpha(PALETTE.clanSeal, 0.72);
const RGBA_CLAN_ECHO_92 = withAlpha(PALETTE.clanEcho, 0.92);
const RGBA_CLAN_ECHO_86 = withAlpha(PALETTE.clanEcho, 0.86);
const RGBA_CLAN_ECHO_32 = withAlpha(PALETTE.clanEcho, 0.32);
const RGBA_CLAN_ECHO_24 = withAlpha(PALETTE.clanEcho, 0.24);
const RGBA_CLAN_EMBER_92 = withAlpha(PALETTE.clanEmber, 0.92);

const CLAN_RIM_BACKER_TINY_RGBA: Readonly<Record<ClanId, string>> = {
  corrode: withAlpha(PALETTE.clanCorrode, 0.44),
  seal: withAlpha(PALETTE.clanSeal, 0.44),
  echo: withAlpha(PALETTE.clanEcho, 0.44),
  ember: withAlpha(PALETTE.clanEmber, 0.42),
};

const CLAN_RIM_BACKER_MED_RGBA: Readonly<Record<ClanId, string>> = {
  corrode: withAlpha(PALETTE.clanCorrode, 0.34),
  seal: withAlpha(PALETTE.clanSeal, 0.34),
  echo: withAlpha(PALETTE.clanEcho, 0.34),
  ember: withAlpha(PALETTE.clanEmber, 0.32),
};

const CLAN_SHADOW_RGBA: Readonly<Record<ClanId, string>> = {
  corrode: withAlpha(PALETTE.clanCorrode, 0.14),
  seal: withAlpha(PALETTE.clanSeal, 0.14),
  echo: withAlpha(PALETTE.clanEcho, 0.11),
  ember: withAlpha(PALETTE.clanEmber, 0.14),
};

const CLAN_RGBA_88: Readonly<Record<ClanId, string>> = {
  corrode: RGBA_CLAN_CORRODE_88,
  seal: withAlpha(PALETTE.clanSeal, 0.88),
  echo: withAlpha(PALETTE.clanEcho, 0.88),
  ember: withAlpha(PALETTE.clanEmber, 0.88),
};

const ELEMENT_RGBA_90: Readonly<Record<ElementId, string>> = {
  metal: withAlpha(PALETTE.elMetal, 0.9),
  wood: withAlpha(PALETTE.elWood, 0.9),
  water: withAlpha(PALETTE.elWater, 0.9),
  fire: withAlpha(PALETTE.elFire, 0.9),
  earth: withAlpha(PALETTE.elEarth, 0.9),
};

const ELEMENT_RGBA_85: Readonly<Record<ElementId, string>> = {
  metal: withAlpha(PALETTE.elMetal, 0.85),
  wood: withAlpha(PALETTE.elWood, 0.85),
  water: withAlpha(PALETTE.elWater, 0.85),
  fire: withAlpha(PALETTE.elFire, 0.85),
  earth: withAlpha(PALETTE.elEarth, 0.85),
};

const RUNE_GLOW_STOP0_BY_ID: readonly [string, string, string, string, string] = [
  withAlpha(PALETTE.clanCorrode, 0.3),
  withAlpha(PALETTE.clanSeal, 0.3),
  withAlpha(PALETTE.clanEcho, 0.3),
  withAlpha(PALETTE.clanEmber, 0.3),
  withAlpha(PALETTE.jadeBright, 0.3),
];

const RUNE_GLOW_STOP1_BY_ID: readonly [string, string, string, string, string] = [
  withAlpha(PALETTE.clanCorrode, 0),
  withAlpha(PALETTE.clanSeal, 0),
  withAlpha(PALETTE.clanEcho, 0),
  withAlpha(PALETTE.clanEmber, 0),
  withAlpha(PALETTE.jadeBright, 0),
];

function resolveApertureStroke92(color: string): string {
  if (color === PALETTE.clanCorrode) return RGBA_CLAN_CORRODE_92;
  if (color === PALETTE.clanSeal) return RGBA_CLAN_SEAL_92;
  if (color === PALETTE.clanEcho) return RGBA_CLAN_ECHO_92;
  if (color === PALETTE.clanEmber) return RGBA_CLAN_EMBER_92;
  if (color === PALETTE.amberBright) return RGBA_AMBER_BRIGHT_92;
  if (color === PALETTE.jadeBright) return RGBA_JADE_BRIGHT_92;
  return withAlpha(color, 0.92);
}

const AFFIX_HASH_CACHE = new Map<string, number>();
const MAX_AFFIX_HASH_CACHE = 256;

const AFFIX_ROLE_CACHE = new Map<string, StyleIndex4>();
const MAX_AFFIX_ROLE_CACHE = 256;

interface AffixVisualMeta {
  readonly hash: number;
  readonly role: StyleIndex4;
}

interface MutableAffixVisualMeta {
  hash: number;
  role: StyleIndex4;
}

const AFFIX_VISUAL_META_CACHE = new Map<string, AffixVisualMeta>();
const MAX_AFFIX_VISUAL_META_CACHE = 256;
const MAX_AFFIX_CACHE_KEY_LEN = 128;
const UNCACHEABLE_AFFIX_META_SCRATCH: MutableAffixVisualMeta = {
  hash: 0,
  role: 0,
};

// Precompiled module-level semantic keyword matchers (pure presentation layer, zero src/data import)
const AFFIX_ROLE_GUARD_RE =
  /shell|ward|bulwark|guard|armor|hide|plate|wall|bastion|moss|porcelain|stubborn|crust/i;
const AFFIX_ROLE_CONTROL_PRIMARY_RE =
  /seal|mute|lock|miasma|corrode|blight|edict|glyph|halt/i;
const AFFIX_ROLE_STRIKE_RE =
  /riven|fang|claw|edge|pierce|horn|bane|smolder|cinder|flame|ember|blade|spike|thorn|razor|sharp|heavy|siege|strike|burn|scorch|ash|breaker|berserk|brawl|coal|kiln|char|barb|spine/i;
const AFFIX_ROLE_SWIFT_RE =
  /stride|swift|dart|gale|pulse|echo|resonance|wind|wing|chime|hollow|tempo|agile|skirmish|quick|feather|bell|flute|string|plume|step|rhythm/i;
const AFFIX_ROLE_CONTROL_RE =
  /wither|frost|calm|bond|aura|tame|vein|ink|dew|alkali|shadow|haunt|spirit|quiet|carve|gentle|weak|curse|hush|still|mist|haze|incense|verdigris|waning/i;
const AFFIX_ROLE_GUARD_MATERIAL_RE = /stone|iron|bronze|scale|vital/i;

function getAffixHash(affixId: string): number {
  const safeId = typeof affixId === 'string' ? affixId : '';
  const cacheable = safeId.length <= MAX_AFFIX_CACHE_KEY_LEN;
  if (cacheable) {
    const cached = AFFIX_HASH_CACHE.get(safeId);
    if (cached !== undefined) {
      return cached;
    }
  }
  const probe = cacheable ? safeId : safeId.slice(0, MAX_AFFIX_CACHE_KEY_LEN);
  const hash = hashVisualSeed(probe);
  if (cacheable) {
    if (AFFIX_HASH_CACHE.size >= MAX_AFFIX_HASH_CACHE) {
      const oldest = AFFIX_HASH_CACHE.keys().next().value;
      if (oldest !== undefined) {
        AFFIX_HASH_CACHE.delete(oldest);
      }
    }
    AFFIX_HASH_CACHE.set(safeId, hash);
  }
  return hash;
}

function classifyAffixRoleFromProbe(probe: string, precomputedHash: number): StyleIndex4 {
  if (AFFIX_ROLE_GUARD_RE.test(probe)) {
    return 0;
  }
  if (AFFIX_ROLE_CONTROL_PRIMARY_RE.test(probe)) {
    return 3;
  }
  if (AFFIX_ROLE_STRIKE_RE.test(probe)) {
    return 1;
  }
  if (AFFIX_ROLE_SWIFT_RE.test(probe)) {
    return 2;
  }
  if (AFFIX_ROLE_CONTROL_RE.test(probe)) {
    return 3;
  }
  if (AFFIX_ROLE_GUARD_MATERIAL_RE.test(probe)) {
    return 0;
  }
  const hash = precomputedHash >= 0 ? precomputedHash : hashVisualSeed(probe);
  const fallback = hash % 4;
  return fallback === 1 ? 1 : fallback === 2 ? 2 : fallback === 3 ? 3 : 0;
}

/**
 * Classifies an elite affix ID into one of 4 deterministic visual semantic roles:
 * - `0` (guard):   shield / armor / fortification -> Shield Crest (`PALETTE.allyTeal` core)
 * - `1` (strike):  fang / pierce / flame / assault -> Barbed Spear (`PALETTE.dangerCoral` core)
 * - `2` (swift):   stride / wind / chime / echo -> Wing Chevron (`PALETTE.jadeBright` core)
 * - `3` (control): seal / miasma / frost / bond -> Inscribed Sigil (`PALETTE.weaknessViolet` core)
 *
 * Unknown future affixes deterministically degrade to `hashVisualSeed(probe) % 4`.
 */
export function classifyAffixVisualRole(affixId: string): 0 | 1 | 2 | 3 {
  if (typeof affixId !== 'string') {
    return 0;
  }
  const cacheable = affixId.length <= MAX_AFFIX_CACHE_KEY_LEN;
  if (cacheable) {
    const cached = AFFIX_ROLE_CACHE.get(affixId);
    if (cached !== undefined) {
      return cached;
    }
  }
  const probe = cacheable ? affixId : affixId.slice(0, MAX_AFFIX_CACHE_KEY_LEN);
  const role = classifyAffixRoleFromProbe(probe, -1);
  if (cacheable) {
    if (AFFIX_ROLE_CACHE.size >= MAX_AFFIX_ROLE_CACHE) {
      const oldest = AFFIX_ROLE_CACHE.keys().next().value;
      if (oldest !== undefined) {
        AFFIX_ROLE_CACHE.delete(oldest);
      }
    }
    AFFIX_ROLE_CACHE.set(affixId, role);
  }
  return role;
}

function getAffixVisualMeta(affixId: string): AffixVisualMeta {
  const cacheable = affixId.length <= MAX_AFFIX_CACHE_KEY_LEN;
  if (cacheable) {
    const cached = AFFIX_VISUAL_META_CACHE.get(affixId);
    if (cached !== undefined) {
      return cached;
    }
    const meta: AffixVisualMeta = {
      hash: getAffixHash(affixId),
      role: classifyAffixVisualRole(affixId),
    };
    if (AFFIX_VISUAL_META_CACHE.size >= MAX_AFFIX_VISUAL_META_CACHE) {
      const oldest = AFFIX_VISUAL_META_CACHE.keys().next().value;
      if (oldest !== undefined) {
        AFFIX_VISUAL_META_CACHE.delete(oldest);
      }
    }
    AFFIX_VISUAL_META_CACHE.set(affixId, meta);
    return meta;
  }
  // Uncacheable (>128 chars): slice & hash once and reuse module-level scratch (callers read synchronously).
  const probe = affixId.slice(0, MAX_AFFIX_CACHE_KEY_LEN);
  const hash = hashVisualSeed(probe);
  UNCACHEABLE_AFFIX_META_SCRATCH.hash = hash;
  UNCACHEABLE_AFFIX_META_SCRATCH.role = classifyAffixRoleFromProbe(probe, hash);
  return UNCACHEABLE_AFFIX_META_SCRATCH;
}

function safeSetLineDash(ctx: CanvasRenderingContext2D, segments: number[]): void {
  try {
    const setDashFn = ctx.setLineDash;
    if (typeof setDashFn === 'function') {
      setDashFn.call(ctx, segments);
    }
  } catch {
    // Ignore minimal or hostile Canvas2D mocks whose setLineDash getter or method throws.
  }
}

function safeReadGlobalAlpha(ctx: CanvasRenderingContext2D): number | null {
  try {
    const cur = ctx.globalAlpha;
    return typeof cur === 'number' && Number.isFinite(cur) ? cur : 1;
  } catch {
    return null;
  }
}

function safeSetGlobalAlpha(ctx: CanvasRenderingContext2D, value: number): void {
  try {
    ctx.globalAlpha = value;
  } catch {
    // Degrade cleanly on read-only or throwing Canvas2D mocks.
  }
}

function safeReadLineCap(ctx: CanvasRenderingContext2D): CanvasLineCap | null {
  try {
    const cur = ctx.lineCap;
    return typeof cur === 'string' ? (cur as CanvasLineCap) : null;
  } catch {
    return null;
  }
}

function safeSetLineCap(ctx: CanvasRenderingContext2D, value: CanvasLineCap): void {
  try {
    ctx.lineCap = value;
  } catch {
    // Degrade cleanly on read-only or throwing Canvas2D mocks.
  }
}

function safeReadLineJoin(ctx: CanvasRenderingContext2D): CanvasLineJoin | null {
  try {
    const cur = ctx.lineJoin;
    return typeof cur === 'string' ? (cur as CanvasLineJoin) : null;
  } catch {
    return null;
  }
}

function safeSetLineJoin(ctx: CanvasRenderingContext2D, value: CanvasLineJoin): void {
  try {
    ctx.lineJoin = value;
  } catch {
    // Degrade cleanly on read-only or throwing Canvas2D mocks.
  }
}

function safeReadMiterLimit(ctx: CanvasRenderingContext2D): number | null {
  try {
    const cur = ctx.miterLimit;
    return typeof cur === 'number' && Number.isFinite(cur) ? cur : null;
  } catch {
    return null;
  }
}

function safeSetMiterLimit(ctx: CanvasRenderingContext2D, value: number): void {
  try {
    ctx.miterLimit = value;
  } catch {
    // Degrade cleanly on read-only or throwing Canvas2D mocks.
  }
}

function safeMultiplyGlobalAlpha(ctx: CanvasRenderingContext2D, factor: number): void {
  const clamped = Number.isFinite(factor) ? Math.max(0, Math.min(1, factor)) : 1;
  if (clamped >= 1) {
    return;
  }
  try {
    const cur = ctx.globalAlpha;
    const base = typeof cur === 'number' && Number.isFinite(cur) ? cur : 1;
    ctx.globalAlpha = base * clamped;
  } catch {
    // Degrade cleanly on read-only or throwing Canvas2D mocks.
  }
}

function traceEllipseSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot = 0,
  start = 0,
  end = Math.PI * 2,
): void {
  let ellipseFn: CanvasRenderingContext2D['ellipse'] | undefined;
  try {
    const candidate = ctx.ellipse;
    if (typeof candidate === 'function') {
      ellipseFn = candidate;
    }
  } catch {
    ellipseFn = undefined;
  }
  if (ellipseFn !== undefined) {
    try {
      ellipseFn.call(ctx, cx, cy, rx, ry, rot, start, end);
      return;
    } catch {
      ctx.beginPath();
    }
  }
  const safeRx = Math.max(0.001, Math.abs(rx));
  const safeRy = Math.max(0.001, Math.abs(ry));
  ctx.save();
  try {
    ctx.translate(cx, cy);
    if (rot !== 0) {
      ctx.rotate(rot);
    }
    ctx.scale(1, safeRy / safeRx);
    ctx.arc(0, 0, safeRx, start, end);
  } finally {
    ctx.restore();
  }
}

function safeQuadTo(
  ctx: CanvasRenderingContext2D,
  cpx: number,
  cpy: number,
  x: number,
  y: number,
): void {
  let quadFn: CanvasRenderingContext2D['quadraticCurveTo'] | undefined;
  try {
    const candidate = ctx.quadraticCurveTo;
    if (typeof candidate === 'function') {
      quadFn = candidate;
    }
  } catch {
    quadFn = undefined;
  }
  if (quadFn !== undefined) {
    try {
      quadFn.call(ctx, cpx, cpy, x, y);
      return;
    } catch {
      // Fall through to linear segment fallback on throwing quadraticCurveTo stubs.
    }
  }
  ctx.lineTo(x, y);
}

function makeFlashGradient(ctx: CanvasRenderingContext2D, r: number): CanvasGradient | string {
  const cache = getOrCreateGradientCache(ctx);
  const qR2 = Math.max(1, Math.round(r * 2));
  const key = packGradientKey1(GRAD_KIND_FLASH, 0, qR2);
  const existing = lookupCachedGradient(cache, key);
  if (existing !== undefined) {
    return existing;
  }
  const qr = qR2 * 0.5;
  const grad = safeCreateRadialGradient(ctx, 0, -qr * 0.1, qr * 0.05, 0, 0, qr * 1.08);
  if (grad === null) {
    return RGBA_WARM_IVORY_88;
  }
  try {
    grad.addColorStop(0, RGBA_TEXT_PRIMARY_94);
    grad.addColorStop(0.52, RGBA_WARM_IVORY_88);
    grad.addColorStop(1, RGBA_AMBER_BRIGHT_76);
  } catch {
    return RGBA_WARM_IVORY_88;
  }
  return storeCachedGradient(cache, key, grad);
}

function strokeSilhouetteRimBacker(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  lineJoin: CanvasLineJoin,
  miterLimit = 3.5,
): void {
  if (m.isLarge || m.undiscovered) {
    return;
  }
  const prevLineJoin = safeReadLineJoin(ctx);
  const prevMiterLimit = lineJoin === 'miter' ? safeReadMiterLimit(ctx) : null;
  let prevStrokeStyle: string | CanvasGradient | CanvasPattern | undefined;
  let hasPrevStrokeStyle = false;
  try {
    prevStrokeStyle = ctx.strokeStyle;
    hasPrevStrokeStyle = true;
  } catch {
    hasPrevStrokeStyle = false;
  }
  let prevLineWidth: number | null = null;
  try {
    const curW = ctx.lineWidth;
    if (typeof curW === 'number' && Number.isFinite(curW) && curW > 0) {
      prevLineWidth = curW;
    }
  } catch {
    prevLineWidth = null;
  }
  try {
    ctx.strokeStyle = m.isTiny ? CLAN_RIM_BACKER_TINY_RGBA[m.clan] : CLAN_RIM_BACKER_MED_RGBA[m.clan];
    ctx.lineWidth = m.rimWidth + (m.isTiny ? 2.4 : 2.2);
    safeSetLineJoin(ctx, lineJoin);
    if (lineJoin === 'miter') {
      safeSetMiterLimit(ctx, miterLimit);
    }
    ctx.stroke();
  } finally {
    if (prevLineJoin !== null) {
      safeSetLineJoin(ctx, prevLineJoin);
    }
    if (prevMiterLimit !== null) {
      safeSetMiterLimit(ctx, prevMiterLimit);
    }
    if (prevLineWidth !== null) {
      try {
        ctx.lineWidth = prevLineWidth;
      } catch {
        // Degrade cleanly on read-only or throwing Canvas2D mocks.
      }
    }
    if (hasPrevStrokeStyle && prevStrokeStyle !== undefined && prevStrokeStyle !== '') {
      try {
        ctx.strokeStyle = prevStrokeStyle;
      } catch {
        // Degrade cleanly on read-only or throwing Canvas2D mocks.
      }
    }
  }
}

function strokeUndiscoveredHull(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  strokeWidthOverride?: number,
): void {
  ctx.fillStyle = PALETTE.inkDeep;
  ctx.fill();
  const prevLineJoin = safeReadLineJoin(ctx);
  let prevStrokeStyle: string | CanvasGradient | CanvasPattern | undefined;
  let hasPrevStrokeStyle = false;
  try {
    prevStrokeStyle = ctx.strokeStyle;
    hasPrevStrokeStyle = true;
  } catch {
    hasPrevStrokeStyle = false;
  }
  let prevLineWidth: number | null = null;
  try {
    const curW = ctx.lineWidth;
    if (typeof curW === 'number' && Number.isFinite(curW) && curW > 0) {
      prevLineWidth = curW;
    }
  } catch {
    prevLineWidth = null;
  }
  safeSetLineDash(ctx, DASH_EMPTY);
  try {
    ctx.strokeStyle = PALETTE.borderStrong;
    ctx.lineWidth =
      strokeWidthOverride !== undefined
        ? strokeWidthOverride
        : m.isTiny
          ? Math.max(1.5, m.rimWidth * 0.92)
          : Math.max(1.4, m.rimWidth * 0.92);
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();
  } finally {
    if (prevLineJoin !== null) {
      safeSetLineJoin(ctx, prevLineJoin);
    }
    if (prevLineWidth !== null) {
      try {
        ctx.lineWidth = prevLineWidth;
      } catch {
        // Degrade cleanly on read-only or throwing Canvas2D mocks.
      }
    }
    if (hasPrevStrokeStyle && prevStrokeStyle !== undefined && prevStrokeStyle !== '') {
      try {
        ctx.strokeStyle = prevStrokeStyle;
      } catch {
        // Degrade cleanly on read-only or throwing Canvas2D mocks.
      }
    }
  }
}

function strokeUndiscoveredInnerContour(ctx: CanvasRenderingContext2D, m: RenderMetrics): void {
  if (m.isTiny) return;
  SCRATCH_DASH_PAIR[0] = Math.max(2.5, m.r * 0.1);
  SCRATCH_DASH_PAIR[1] = Math.max(2, m.r * 0.07);
  safeSetLineDash(ctx, SCRATCH_DASH_PAIR);
  ctx.strokeStyle = RGBA_BORDER_STRONG_45;
  ctx.lineWidth = Math.max(1.0, m.fineStroke);
  ctx.stroke();
  safeSetLineDash(ctx, DASH_EMPTY);
}

function fillAndStrokeFlash(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  strokeWidthOverride?: number,
): void {
  const prevAlpha = safeReadGlobalAlpha(ctx);
  safeMultiplyGlobalAlpha(ctx, m.flash);
  try {
    ctx.fillStyle = makeFlashGradient(ctx, m.r);
    ctx.fill();
  } finally {
    if (prevAlpha !== null) {
      safeSetGlobalAlpha(ctx, prevAlpha);
    }
  }
  ctx.strokeStyle = withAlpha(WARM_IVORY_FLASH, m.flash * 0.88);
  ctx.lineWidth =
    strokeWidthOverride !== undefined ? strokeWidthOverride : Math.max(1.5, m.rimWidth * 1.0);
  ctx.stroke();
}

function drawGroundShadow(ctx: CanvasRenderingContext2D, m: RenderMetrics, clan: ClanId): void {
  if (m.isTiny) return;
  const isLevitating = clan === 'echo';
  const shadowY = SPRITE_NORMALIZED.groundY * m.r;
  const rx = m.r * (isLevitating ? 0.44 : 0.62);
  const ry = m.r * (isLevitating ? 0.08 : 0.11);

  ctx.beginPath();
  traceEllipseSafe(ctx, 0, shadowY, rx, ry, 0, 0, TWO_PI);
  ctx.fillStyle = m.undiscovered
    ? isLevitating
      ? RGBA_BG_ABYSS_28
      : RGBA_BG_ABYSS_42
    : isLevitating
      ? RGBA_BG_ABYSS_36
      : RGBA_BG_ABYSS_54;
  ctx.fill();

  if (!m.undiscovered) {
    ctx.beginPath();
    traceEllipseSafe(ctx, 0, shadowY, rx * 0.56, ry * 0.42, 0, 0, TWO_PI);
    ctx.fillStyle = CLAN_SHADOW_RGBA[clan];
    ctx.fill();
  }
}

function drawApertureGlyph(
  ctx: CanvasRenderingContext2D,
  style: StyleIndex4,
  cx: number,
  cy: number,
  scale: number,
  elementColor: string,
  clanColor: string,
  m: RenderMetrics,
): void {
  if (style === 0) {
    traceDiamond(ctx, cx, cy, scale * 0.72, scale);
  } else if (style === 1) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - scale * 1.05);
    ctx.lineTo(cx + scale * 0.34, cy - scale * 0.3);
    ctx.lineTo(cx + scale * 0.24, cy + scale * 0.45);
    ctx.lineTo(cx, cy + scale * 1.05);
    ctx.lineTo(cx - scale * 0.24, cy + scale * 0.45);
    ctx.lineTo(cx - scale * 0.34, cy - scale * 0.3);
    ctx.closePath();
  } else if (style === 2) {
    traceChamferedRect(ctx, cx, cy, scale * 0.48, scale * 0.88, scale * 0.18);
  } else {
    traceHexagon(ctx, cx, cy, scale * 0.68, scale * 0.96);
  }

  ctx.fillStyle = PALETTE.inkDeep;
  ctx.fill();
  ctx.strokeStyle = resolveApertureStroke92(clanColor);
  ctx.lineWidth = Math.max(1.0, m.fineStroke);
  ctx.stroke();

  // Inner mineral spark core
  traceDiamond(ctx, cx, cy, scale * 0.34, scale * 0.46);
  ctx.fillStyle = elementColor;
  ctx.fill();
}

function drawElementMineralMark(
  ctx: CanvasRenderingContext2D,
  element: ElementId,
  cx: number,
  cy: number,
  scale: number,
  color: string,
  m: RenderMetrics,
): void {
  if (m.isTiny) {
    // At <= 40px keep mineral inlay to a single crisp focal crystal point.
    traceDiamond(ctx, cx, cy, Math.max(1.5, scale * 0.62), Math.max(1.7, scale * 0.78));
    ctx.fillStyle = color;
    ctx.fill();
    return;
  }

  // Single source of truth: reuse canonical 1-bit WuXing emblems from ./emblems.
  SCRATCH_ELEMENT_EMBLEM_OPTS.color = color;
  SCRATCH_ELEMENT_EMBLEM_OPTS.lineWidth = Math.max(1.15, m.fineStroke * 1.05);
  try {
    drawElementEmblem(ctx, element, cx, cy, Math.max(6, scale * 2.15), SCRATCH_ELEMENT_EMBLEM_OPTS);
  } catch {
    traceDiamond(ctx, cx, cy, Math.max(1.5, scale * 0.62), Math.max(1.7, scale * 0.78));
    ctx.fillStyle = color;
    ctx.fill();
  }
}

function drawCompactCoreEmblem(
  ctx: CanvasRenderingContext2D,
  style: StyleIndex4,
  cx: number,
  cy: number,
  scale: number,
  elementColor: string,
  m: RenderMetrics,
  drawBackingDisc = true,
  maxBackingRadius?: number,
): void {
  const s = Math.max(1.25, scale);
  ctx.save();
  try {
    if (drawBackingDisc) {
      // Crisp dark-ink backing disc so elemental mineral motif pops against jade/clan plates at 22-40px
      const backingR =
        maxBackingRadius !== undefined
          ? Math.min(s * 0.85, maxBackingRadius)
          : s * 1.08;
      if (backingR > 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, backingR, 0, Math.PI * 2);
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fill();
      }
    }

    if (style === 0) {
      // Bold 4-point mineral crystal diamond
      traceDiamond(ctx, cx, cy, s * 0.82, s * 0.94);
      ctx.fillStyle = elementColor;
      ctx.fill();
    } else if (style === 1) {
      // Vertical carved pillar bar with horizontal crossbar accent
      traceChamferedRect(ctx, cx, cy, s * 0.42, s * 0.92, s * 0.14);
      ctx.fillStyle = elementColor;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.74, cy);
      ctx.lineTo(cx + s * 0.74, cy);
      ctx.strokeStyle = elementColor;
      ctx.lineWidth = Math.max(1.0, m.fineStroke * 0.88);
      safeSetLineCap(ctx, 'round');
      ctx.stroke();
    } else if (style === 2) {
      // Twin vertically stacked focal mineral beads
      const beadR = Math.max(0.78, s * 0.42);
      const beadOff = s * 0.45;
      ctx.beginPath();
      ctx.arc(cx, cy - beadOff, beadR, 0, Math.PI * 2);
      ctx.fillStyle = elementColor;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy + beadOff, beadR, 0, Math.PI * 2);
      ctx.fillStyle = elementColor;
      ctx.fill();
    } else {
      // Hollow resonance ring with crisp apex chevron
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(0.95, s * 0.64), 0, Math.PI * 2);
      ctx.strokeStyle = elementColor;
      ctx.lineWidth = Math.max(1.2, m.fineStroke);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.54, cy - s * 0.52);
      ctx.lineTo(cx, cy - s * 0.98);
      ctx.lineTo(cx + s * 0.54, cy - s * 0.52);
      ctx.strokeStyle = elementColor;
      ctx.lineWidth = Math.max(1.05, m.fineStroke * 0.9);
      safeSetLineCap(ctx, 'round');
      safeSetLineJoin(ctx, 'round');
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }
}

function traceFloatingRuneShape(
  ctx: CanvasRenderingContext2D,
  style: StyleIndex4,
  effectiveRad: number,
): void {
  switch (style) {
    case 0: {
      // Carved seal square
      traceChamferedRect(ctx, 0, 0, effectiveRad * 0.86, effectiveRad * 0.86, effectiveRad * 0.22);
      break;
    }
    case 1: {
      // Sharp crescent glyph
      ctx.beginPath();
      ctx.moveTo(effectiveRad * 0.48, -effectiveRad * 0.92);
      ctx.lineTo(-effectiveRad * 0.26, -effectiveRad * 0.68);
      ctx.lineTo(-effectiveRad * 0.72, 0);
      ctx.lineTo(-effectiveRad * 0.26, effectiveRad * 0.68);
      ctx.lineTo(effectiveRad * 0.48, effectiveRad * 0.92);
      ctx.lineTo(-effectiveRad * 0.04, effectiveRad * 0.34);
      ctx.lineTo(-effectiveRad * 0.18, 0);
      ctx.lineTo(-effectiveRad * 0.04, -effectiveRad * 0.34);
      ctx.closePath();
      break;
    }
    case 2: {
      // Vertical calligraphy brush stroke bar
      ctx.beginPath();
      ctx.moveTo(0, -effectiveRad * 1.15);
      ctx.lineTo(effectiveRad * 0.42, -effectiveRad * 0.56);
      ctx.lineTo(effectiveRad * 0.32, effectiveRad * 0.72);
      ctx.lineTo(0, effectiveRad * 1.12);
      ctx.lineTo(-effectiveRad * 0.32, effectiveRad * 0.72);
      ctx.lineTo(-effectiveRad * 0.42, -effectiveRad * 0.56);
      ctx.closePath();
      break;
    }
    case 3: {
      // Sharp diamond spark
      traceDiamond(ctx, 0, 0, effectiveRad * 0.76, effectiveRad * 1.08);
      break;
    }
  }
}

function drawFloatingRune(
  ctx: CanvasRenderingContext2D,
  style: StyleIndex4,
  x: number,
  y: number,
  rad: number,
  primaryColor: string,
  highlightColor: string,
  m: RenderMetrics,
  pass: RenderPass,
  alphaScale = 1,
): void {
  const clampedAlpha = Number.isFinite(alphaScale) ? Math.max(0, Math.min(1, alphaScale)) : 1;
  const prevAlpha = clampedAlpha < 1 ? safeReadGlobalAlpha(ctx) : null;
  ctx.translate(x, y);
  if (clampedAlpha < 1) {
    safeMultiplyGlobalAlpha(ctx, clampedAlpha);
  }
  try {
    const effectiveRad = m.isTiny ? Math.max(2.0, rad) : rad;

    if (pass === 'flash') {
      traceFloatingRuneShape(ctx, style, effectiveRad);
      ctx.fillStyle = withAlpha(WARM_IVORY_FLASH, m.flash * 0.92);
      ctx.fill();
      return;
    }

    if (pass === 'undiscovered') {
      traceFloatingRuneShape(ctx, style, effectiveRad);
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = m.isTiny ? RGBA_BORDER_STRONG_88 : RGBA_BORDER_STRONG_84;
      ctx.lineWidth = Math.max(1.1, m.fineStroke);
      ctx.stroke();
      return;
    }

    // Soft outer luminous glow halo on medium/large
    if (!m.isTiny) {
      const qRad4 = Math.max(1, Math.floor(effectiveRad * 4));
      const qRad = qRad4 * 0.25;
      const qGlowR = qRad * 1.52;
      const cache = getOrCreateGradientCache(ctx);
      const colorId = resolveGradientColorId(primaryColor);
      const key = packGradientKey1(GRAD_KIND_RUNE, colorId, qRad4);
      let glow: CanvasGradient | string | undefined = lookupCachedGradient(cache, key);
      if (glow === undefined) {
        const stop0 = colorId < 5 ? RUNE_GLOW_STOP0_BY_ID[colorId]! : withAlpha(primaryColor, 0.3);
        const stop1 = colorId < 5 ? RUNE_GLOW_STOP1_BY_ID[colorId]! : withAlpha(primaryColor, 0);
        const g = safeCreateRadialGradient(ctx, 0, 0, qRad * 0.15, 0, 0, qGlowR);
        if (g !== null) {
          try {
            g.addColorStop(0, stop0);
            g.addColorStop(1, stop1);
            glow = storeCachedGradient(cache, key, g);
          } catch {
            glow = stop0;
          }
        } else {
          glow = stop0;
        }
      }
      ctx.beginPath();
      ctx.arc(0, 0, qGlowR, 0, TWO_PI);
      ctx.fillStyle = glow;
      ctx.fill();
    }

    // Ink framing backing + luminous jade/clan core
    traceFloatingRuneShape(ctx, style, effectiveRad);
    ctx.fillStyle = primaryColor;
    ctx.fill();
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = m.isTiny ? 0.9 : Math.max(1.1, m.fineStroke);
    ctx.stroke();

    if (!m.isTiny) {
      traceDiamond(ctx, 0, -effectiveRad * 0.12, effectiveRad * 0.32, effectiveRad * 0.38);
      ctx.fillStyle = highlightColor;
      ctx.fill();
    }
  } finally {
    ctx.translate(-x, -y);
    if (prevAlpha !== null) {
      safeSetGlobalAlpha(ctx, prevAlpha);
    }
  }
}

function finishCrownShape(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  pass: RenderPass,
  accentColor: string,
): void {
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
    return;
  }
  if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
    return;
  }
  ctx.fillStyle = PALETTE.inkMid;
  ctx.fill();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = Math.max(1.2, m.isTiny ? m.rimWidth * 0.8 : m.fineStroke * 1.15);
  safeSetLineJoin(ctx, 'round');
  ctx.stroke();
}

function strokeCrownAccentArc(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  pass: RenderPass,
  ax: number,
  ay: number,
  ar: number,
  sa: number,
  ea: number,
  accentColor: string,
): void {
  ctx.beginPath();
  ctx.arc(ax, ay, Math.max(0.5, ar), sa, ea, false);
  if (pass === 'flash') {
    ctx.strokeStyle = withAlpha(WARM_IVORY_FLASH, m.flash * 0.88);
    ctx.lineWidth = Math.max(1.5, m.rimWidth * 0.9);
  } else if (pass === 'undiscovered') {
    ctx.strokeStyle = m.isTiny ? RGBA_BORDER_STRONG_92 : RGBA_BORDER_STRONG_88;
    ctx.lineWidth = Math.max(1.3, m.fineStroke * 1.15);
  } else {
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = Math.max(1.35, m.isTiny ? m.rimWidth * 0.78 : m.fineStroke * 1.25);
  }
  safeSetLineCap(ctx, 'round');
  ctx.stroke();
}

function drawCrownMod(
  ctx: CanvasRenderingContext2D,
  style: StyleIndex4,
  cx: number,
  baseY: number,
  scale: number,
  phase: number,
  m: RenderMetrics,
  pass: RenderPass,
): void {
  const prevLineJoin = safeReadLineJoin(ctx);
  const touchesCap = style === 1 || style === 3;
  const prevLineCap = touchesCap ? safeReadLineCap(ctx) : null;
  ctx.translate(cx, baseY);
  try {
    if (style === 0) {
      // Sweeping curved pagoda-eave twin horns (双飞檐角)
      for (const side of SIGN_PAIR) {
        ctx.beginPath();
        ctx.moveTo(side * scale * 0.2, 0);
        safeQuadTo(
          ctx,
          side * scale * 0.78,
          -scale * 0.16,
          side * scale * 1.14,
          -scale * 0.88,
        );
        safeQuadTo(
          ctx,
          side * scale * 0.56,
          -scale * 0.54,
          side * scale * 0.42,
          -scale * 0.18,
        );
        ctx.lineTo(side * scale * 0.14, 0);
        ctx.closePath();
        finishCrownShape(ctx, m, pass, m.isTiny ? m.elementColor : PALETTE.jadeBright);
      }
    } else if (style === 1) {
      // Temple bell finial loop & trident crest (古钟蒲牢钮)
      strokeCrownAccentArc(ctx, m, pass, 0, -scale * 0.52, scale * 0.34, Math.PI * 0.95, Math.PI * 2.05, m.isTiny ? m.elementColor : m.clanColor);
      ctx.beginPath();
      ctx.moveTo(-scale * 0.58, 0);
      ctx.lineTo(-scale * 0.44, -scale * 0.34);
      ctx.lineTo(-scale * 0.2, -scale * 0.42);
      ctx.lineTo(0, -scale * 0.92);
      ctx.lineTo(scale * 0.2, -scale * 0.42);
      ctx.lineTo(scale * 0.44, -scale * 0.34);
      ctx.lineTo(scale * 0.58, 0);
      ctx.closePath();
      finishCrownShape(ctx, m, pass, m.isTiny ? PALETTE.jadeBright : m.clanColor);
    } else if (style === 2) {
      // Broad 3-tier stepped pagoda eaves cap with upturned corners (重檐斗拱冠)
      ctx.beginPath();
      ctx.moveTo(-scale * 1.06, -scale * 0.16);
      ctx.lineTo(-scale * 0.86, 0);
      ctx.lineTo(scale * 0.86, 0);
      ctx.lineTo(scale * 1.06, -scale * 0.16);
      ctx.lineTo(scale * 0.8, -scale * 0.36);
      ctx.lineTo(scale * 0.5, -scale * 0.38);
      ctx.lineTo(scale * 0.36, -scale * 0.78);
      ctx.lineTo(-scale * 0.36, -scale * 0.78);
      ctx.lineTo(-scale * 0.5, -scale * 0.38);
      ctx.lineTo(-scale * 0.8, -scale * 0.36);
      ctx.closePath();
      finishCrownShape(ctx, m, pass, m.isTiny ? m.elementColor : PALETTE.jadeBright);
    } else {
      // Crescent-cradled floating halo jewel (悬璧灵环)
      const floatY = -scale * 0.62 + Math.sin(m.timeSec * 2.6 + phase) * scale * 0.08;
      strokeCrownAccentArc(ctx, m, pass, 0, -scale * 0.52, scale * 0.54, 0.18 * Math.PI, 0.82 * Math.PI, m.isTiny ? m.clanColor : PALETTE.jadeBright);
      traceDiamond(ctx, 0, floatY, scale * 0.4, scale * 0.48);
      finishCrownShape(ctx, m, pass, m.isTiny ? m.elementColor : m.clanColor);
    }
  } finally {
    ctx.translate(-cx, -baseY);
    if (prevLineJoin !== null) {
      safeSetLineJoin(ctx, prevLineJoin);
    }
    if (prevLineCap !== null) {
      safeSetLineCap(ctx, prevLineCap);
    }
  }
}

function drawBossArchPair(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  archHalfSpan: number,
  radius: number,
  width: number,
  stroke: string,
  dashed = false,
): void {
  if (dashed) {
    SCRATCH_DASH_PAIR[0] = Math.max(3, m.r * 0.12);
    SCRATCH_DASH_PAIR[1] = Math.max(2, m.r * 0.08);
    safeSetLineDash(ctx, SCRATCH_DASH_PAIR);
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;

  if (m.clan === 'seal') {
    // Chamfered octagonal imperial stele brackets (切角八角敕碑双括弧)
    for (const s of SIGN_PAIR) {
      ctx.beginPath();
      ctx.moveTo(s * radius * 0.46, -radius * 0.86);
      ctx.lineTo(s * radius * 0.78, -radius * 0.86);
      ctx.lineTo(s * radius * 0.96, -radius * 0.56);
      ctx.lineTo(s * radius * 0.96, radius * 0.56);
      ctx.lineTo(s * radius * 0.78, radius * 0.86);
      ctx.lineTo(s * radius * 0.46, radius * 0.86);
      ctx.stroke();
    }
  } else if (m.clan === 'ember') {
    // Upward-soaring imperial brazier flame-wing arches (飞翼御炉双焰弧)
    for (const s of SIGN_PAIR) {
      ctx.beginPath();
      ctx.moveTo(s * radius * 0.5, radius * 0.78);
      safeQuadTo(ctx, s * radius * 0.96, radius * 0.46, s * radius * 0.97, -radius * 0.06);
      safeQuadTo(ctx, s * radius * 0.98, -radius * 0.56, s * radius * 0.62, -radius * 0.88);
      ctx.stroke();
    }
  } else {
    // Right ceremonial circular arch (corrode / echo)
    ctx.beginPath();
    ctx.arc(0, 0, radius, -archHalfSpan, archHalfSpan, false);
    ctx.stroke();

    // Left ceremonial circular arch
    ctx.beginPath();
    ctx.arc(0, 0, radius, Math.PI - archHalfSpan, Math.PI + archHalfSpan, false);
    ctx.stroke();
  }

  if (dashed) {
    safeSetLineDash(ctx, DASH_EMPTY);
  }
}

function drawBossCorrodeFangs(
  ctx: CanvasRenderingContext2D,
  baseR: number,
  tipR: number,
  fill: string,
  stroke: string | null,
  strokeW: number,
): void {
  for (let i = 0; i < 6; i++) {
    const f = BOSS_CORRODE_FANG_TRIG[i]!;
    ctx.beginPath();
    ctx.moveTo(f[2] * baseR, f[3] * baseR);
    ctx.lineTo(f[0] * tipR, f[1] * tipR);
    ctx.lineTo(f[4] * baseR, f[5] * baseR);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke !== null) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = strokeW;
      ctx.stroke();
    }
  }
}

function drawBossEmberWingSpurs(
  ctx: CanvasRenderingContext2D,
  radius: number,
  width: number,
  stroke: string,
): void {
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  for (const s of SIGN_PAIR) {
    ctx.beginPath();
    ctx.moveTo(s * radius * 0.95, -radius * 0.16);
    safeQuadTo(ctx, s * radius * 0.98, -radius * 0.52, s * radius * 0.82, -radius * 0.78);
    ctx.stroke();
  }
}

function drawBossEchoInnerPearls(
  ctx: CanvasRenderingContext2D,
  rInner: number,
  innerPearlR: number,
  fill: string,
): void {
  ctx.fillStyle = fill;
  for (let i = 0; i < 4; i++) {
    const dir = BOSS_ECHO_BEAD_DIRS[i]!;
    ctx.beginPath();
    ctx.arc(dir[0] * rInner, dir[1] * rInner, innerPearlR, 0, TWO_PI);
    ctx.fill();
  }
}

function drawBossClanFinials(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  pass: RenderPass,
  rOuter: number,
  flashColor: string,
): void {
  const isUndisc = pass === 'undiscovered';
  const isFlash = pass === 'flash';
  const outlineW = Math.max(0.95, m.fineStroke * 0.88);

  if (m.clan === 'corrode') {
    // 6 sharp outward-flaring erosion fangs/barbs along upper/mid/lower left & right arches
    const baseR = m.isTiny ? m.r * 0.855 : rOuter - m.r * 0.015;
    const tipR = m.isTiny ? m.r * 0.995 : rOuter + m.r * 0.052;
    if (isFlash) {
      drawBossCorrodeFangs(ctx, baseR, tipR, flashColor, null, 0);
    } else if (isUndisc) {
      drawBossCorrodeFangs(
        ctx,
        baseR,
        tipR,
        m.isTiny ? RGBA_BORDER_STRONG_84 : PALETTE.inkDeep,
        m.isTiny ? null : RGBA_BORDER_STRONG_84,
        outlineW,
      );
    } else {
      drawBossCorrodeFangs(
        ctx,
        baseR,
        tipR,
        PALETTE.amberBright,
        m.isTiny ? null : PALETTE.inkDeep,
        outlineW,
      );
    }
    return;
  }

  if (m.clan === 'ember') {
    // Symmetric upturned warm-gold fire-wing feathers (present at all sizes)
    const spurW = m.isTiny ? Math.max(1.15, m.fineStroke * 0.9) : Math.max(1.3, m.fineStroke * 1.15);
    const spurColor = isFlash
      ? flashColor
      : isUndisc
        ? RGBA_BORDER_STRONG_84
        : PALETTE.amberBright;
    drawBossEmberWingSpurs(ctx, rOuter, spurW, spurColor);

    // Non-tiny: 4 tall slender vertical diamond flames terminating the winged brazier tips
    if (!m.isTiny) {
      const fHalfW = m.r * 0.036;
      const fHalfH = m.r * 0.082;
      for (const s of SIGN_PAIR) {
        for (let k = 0; k < 2; k++) {
          const fx = s * rOuter * (k === 0 ? 0.62 : 0.5);
          const fy = rOuter * (k === 0 ? -0.88 : 0.78);
          traceDiamond(ctx, fx, fy, fHalfW, fHalfH);
          ctx.fillStyle = isFlash ? flashColor : isUndisc ? PALETTE.inkDeep : PALETTE.amberBright;
          ctx.fill();
          if (!isFlash) {
            ctx.strokeStyle = isUndisc ? RGBA_BORDER_STRONG_84 : PALETTE.inkDeep;
            ctx.lineWidth = outlineW;
            ctx.stroke();
          }
        }
      }
    }
    return;
  }

  if (m.isTiny) return;

  if (m.clan === 'seal') {
    // 4 vertical carved jade-amber seal-tablet knobs at bracket terminals (竖向小玉符碑钮)
    const tabW = m.r * 0.036;
    const tabH = m.r * 0.068;
    const tabC = m.r * 0.014;
    for (const s of SIGN_PAIR) {
      for (const sy of SIGN_PAIR) {
        traceChamferedRect(ctx, s * rOuter * 0.46, sy * rOuter * 0.86, tabW, tabH, tabC);
        ctx.fillStyle = isFlash ? flashColor : isUndisc ? PALETTE.inkDeep : PALETTE.amberBright;
        ctx.fill();
        if (!isFlash) {
          ctx.strokeStyle = isUndisc ? RGBA_BORDER_STRONG_84 : PALETTE.inkDeep;
          ctx.lineWidth = outlineW;
          ctx.stroke();
        }
      }
    }
    return;
  }

  // echo: 4 outer hanging chime-beads (rotated inner pearls are drawn inside drawBossBackHalo)
  const outerBeadR = Math.max(1.6, m.r * 0.044);
  for (let i = 0; i < 4; i++) {
    const dir = BOSS_ECHO_BEAD_DIRS[i]!;
    ctx.beginPath();
    ctx.arc(dir[0] * rOuter, dir[1] * rOuter, outerBeadR, 0, TWO_PI);
    ctx.fillStyle = isFlash ? flashColor : isUndisc ? PALETTE.inkDeep : PALETTE.amberBright;
    ctx.fill();
    if (!isFlash) {
      ctx.strokeStyle = isUndisc ? RGBA_BORDER_STRONG_84 : PALETTE.inkDeep;
      ctx.lineWidth = outlineW;
      ctx.stroke();
    }
  }
}

function drawBossBackHalo(ctx: CanvasRenderingContext2D, m: RenderMetrics, pass: RenderPass): void {
  if (!m.isBoss) return;

  const rOuter = m.r * (m.isTiny ? 0.96 : 0.97);
  const rInner = m.r * (m.isTiny ? (m.clan === 'echo' ? 0.84 : 0.88) : 0.86);
  const rMainArch = m.isTiny && m.clan === 'corrode' ? m.r * 0.865 : rOuter;
  const archHalfSpan = m.clan === 'echo' ? BOSS_ECHO_ARCH_HALF_SPAN : BOSS_ARCH_HALF_SPAN;

  const prevLineCap = safeReadLineCap(ctx);
  const prevLineJoin = safeReadLineJoin(ctx);
  const prevMiterLimit = m.clan === 'seal' ? safeReadMiterLimit(ctx) : null;
  safeSetLineCap(ctx, m.clan === 'ember' ? 'round' : 'butt');
  safeSetLineJoin(ctx, m.clan === 'seal' ? 'miter' : 'round');
  if (m.clan === 'seal') {
    safeSetMiterLimit(ctx, 3);
  }
  try {
    if (pass === 'flash') {
      const flashColor = withAlpha(PALETTE.amberBright, m.flash * 0.84);
      drawBossArchPair(
        ctx,
        m,
        archHalfSpan,
        m.isTiny ? rMainArch : (rOuter + rInner) * 0.5,
        m.isTiny ? Math.max(1.8, m.r * 0.095) : Math.max(2.0, m.r * 0.11),
        flashColor,
      );
      if (m.clan === 'echo') {
        if (!m.isTiny) {
          ctx.save();
          try {
            ctx.rotate(Math.sin(m.timeSec * 0.55) * 0.05);
            drawBossArchPair(
              ctx,
              m,
              archHalfSpan,
              rInner,
              Math.max(1.0, m.fineStroke),
              flashColor,
              false,
            );
            drawBossEchoInnerPearls(ctx, rInner, Math.max(1.1, m.r * 0.027), flashColor);
          } finally {
            ctx.restore();
          }
        } else {
          drawBossArchPair(
            ctx,
            m,
            archHalfSpan,
            rInner,
            Math.max(1.0, m.fineStroke),
            flashColor,
            false,
          );
        }
      }
      drawBossClanFinials(ctx, m, pass, rOuter, flashColor);
      return;
    }

    if (pass === 'undiscovered') {
      drawBossArchPair(
        ctx,
        m,
        archHalfSpan,
        rMainArch,
        Math.max(1.4, m.rimWidth * 0.86),
        RGBA_BORDER_STRONG_84,
        false,
      );
      if (m.isTiny) {
        if (m.clan === 'echo') {
          drawBossArchPair(
            ctx,
            m,
            archHalfSpan,
            rInner,
            Math.max(1.0, m.fineStroke),
            RGBA_BORDER_STRONG_42,
            false,
          );
        }
      } else if (m.clan === 'seal') {
        drawBossArchPair(
          ctx,
          m,
          archHalfSpan,
          rInner,
          Math.max(1.0, m.fineStroke),
          RGBA_BORDER_STRONG_42,
          true,
        );
      } else {
        ctx.save();
        try {
          ctx.rotate(Math.sin(m.timeSec * 0.55) * (m.clan === 'ember' ? 0.03 : 0.05));
          drawBossArchPair(
            ctx,
            m,
            archHalfSpan,
            rInner,
            Math.max(1.0, m.fineStroke),
            RGBA_BORDER_STRONG_42,
            m.clan !== 'echo',
          );
          if (m.clan === 'echo') {
            drawBossEchoInnerPearls(
              ctx,
              rInner,
              Math.max(1.1, m.r * 0.027),
              RGBA_BORDER_STRONG_84,
            );
          }
        } finally {
          ctx.restore();
        }
      }
      drawBossClanFinials(ctx, m, pass, rOuter, '');
      return;
    }

    // Deep sumi-ink backing twin-arch band (kept slim at <= 40px so moat around creature stays crisp)
    drawBossArchPair(
      ctx,
      m,
      archHalfSpan,
      m.isTiny ? rMainArch - m.r * 0.03 : (rOuter + rInner) * 0.5,
      m.isTiny ? Math.max(1.8, m.r * 0.095) : Math.max(2.4, m.r * 0.11),
      RGBA_INK_DEEP_88,
    );

    // Outer warm amber ceremonial rim
    drawBossArchPair(
      ctx,
      m,
      archHalfSpan,
      rMainArch,
      Math.max(1.5, m.rimWidth * 0.88),
      RGBA_AMBER_PRIMARY_94,
    );

    // Echo keeps its concentric inner resonant chime ring visible even at 28x28
    if (m.isTiny && m.clan === 'echo') {
      drawBossArchPair(
        ctx,
        m,
        archHalfSpan,
        rInner,
        Math.max(1.0, m.fineStroke * 0.85),
        RGBA_AMBER_BRIGHT_68,
        false,
      );
    }

    // Inner bright amber astrolabe / stele / chime filigree arch
    if (!m.isTiny) {
      if (m.clan === 'seal') {
        drawBossArchPair(
          ctx,
          m,
          archHalfSpan,
          rInner,
          Math.max(1.1, m.fineStroke * 1.1),
          RGBA_AMBER_BRIGHT_68,
          true,
        );
      } else {
        ctx.save();
        try {
          ctx.rotate(Math.sin(m.timeSec * 0.55) * (m.clan === 'ember' ? 0.03 : 0.05));
          drawBossArchPair(
            ctx,
            m,
            archHalfSpan,
            rInner,
            Math.max(1.1, m.fineStroke * 1.1),
            RGBA_AMBER_BRIGHT_68,
            m.clan !== 'echo',
          );
          if (m.clan === 'echo') {
            drawBossEchoInnerPearls(ctx, rInner, Math.max(1.1, m.r * 0.027), PALETTE.amberPrimary);
          }
        } finally {
          ctx.restore();
        }
      }
    }

    // Clan-specific ceremonial finials (fangs / stele knobs / chime beads / flame wings)
    drawBossClanFinials(ctx, m, pass, rOuter, '');
  } finally {
    if (prevLineCap !== null) {
      safeSetLineCap(ctx, prevLineCap);
    }
    if (prevLineJoin !== null) {
      safeSetLineJoin(ctx, prevLineJoin);
    }
    if (prevMiterLimit !== null) {
      safeSetMiterLimit(ctx, prevMiterLimit);
    }
  }
}

function traceBossCrownShape(
  ctx: CanvasRenderingContext2D,
  clan: ClanId,
  s: number,
  isTiny = false,
): void {
  if (clan === 'corrode') {
    // Twin-Fang Split-Crescent Crown (双牙裂月冠): central crescent cleft + inward-hooked twin fangs
    if (isTiny) {
      // Slightly fuller central bridge & twin-fang base at <= 40px so bright amber core stays legible at 22px
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.16);
      safeQuadTo(ctx, s * 0.26, -s * 0.26, s * 0.42, -s * 0.64);
      ctx.lineTo(s * 0.82, -s * 0.88);
      ctx.lineTo(s * 1.12, -s * 0.24);
      ctx.lineTo(s * 1.5, -s * 0.44);
      ctx.lineTo(s * 1.22, s * 0.56);
      ctx.lineTo(s * 0.62, s * 0.62);
      ctx.lineTo(0, s * 0.78);
      ctx.lineTo(-s * 0.62, s * 0.62);
      ctx.lineTo(-s * 1.22, s * 0.56);
      ctx.lineTo(-s * 1.5, -s * 0.44);
      ctx.lineTo(-s * 1.12, -s * 0.24);
      ctx.lineTo(-s * 0.82, -s * 0.88);
      ctx.lineTo(-s * 0.42, -s * 0.64);
      safeQuadTo(ctx, -s * 0.26, -s * 0.26, 0, -s * 0.16);
      ctx.closePath();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.06);
    safeQuadTo(ctx, s * 0.32, -s * 0.14, s * 0.48, -s * 0.58);
    ctx.lineTo(s * 0.82, -s * 0.88);
    ctx.lineTo(s * 1.04, -s * 0.24);
    ctx.lineTo(s * 1.48, -s * 0.42);
    ctx.lineTo(s * 1.12, s * 0.38);
    ctx.lineTo(s * 0.48, s * 0.36);
    ctx.lineTo(0, s * 0.72);
    ctx.lineTo(-s * 0.48, s * 0.36);
    ctx.lineTo(-s * 1.12, s * 0.38);
    ctx.lineTo(-s * 1.48, -s * 0.42);
    ctx.lineTo(-s * 1.04, -s * 0.24);
    ctx.lineTo(-s * 0.82, -s * 0.88);
    ctx.lineTo(-s * 0.48, -s * 0.58);
    safeQuadTo(ctx, -s * 0.32, -s * 0.14, 0, -s * 0.06);
    ctx.closePath();
    return;
  }

  if (clan === 'seal') {
    // Three-Tier Stepped Imperial Stele Crown (三阶敕碑冠): flat-topped stepped chamfered jade stamp
    ctx.beginPath();
    ctx.moveTo(-s * 0.44, -s * 0.88);
    ctx.lineTo(s * 0.44, -s * 0.88);
    ctx.lineTo(s * 0.56, -s * 0.76);
    ctx.lineTo(s * 0.56, -s * 0.44);
    ctx.lineTo(s * 0.94, -s * 0.44);
    ctx.lineTo(s * 1.06, -s * 0.32);
    ctx.lineTo(s * 1.06, -s * 0.02);
    ctx.lineTo(s * 1.36, -s * 0.02);
    ctx.lineTo(s * 1.48, s * 0.1);
    ctx.lineTo(s * 1.48, s * 0.4);
    ctx.lineTo(s * 1.34, s * 0.54);
    ctx.lineTo(s * 0.64, s * 0.54);
    ctx.lineTo(s * 0.52, s * 0.74);
    ctx.lineTo(-s * 0.52, s * 0.74);
    ctx.lineTo(-s * 0.64, s * 0.54);
    ctx.lineTo(-s * 1.34, s * 0.54);
    ctx.lineTo(-s * 1.48, s * 0.4);
    ctx.lineTo(-s * 1.48, s * 0.1);
    ctx.lineTo(-s * 1.36, -s * 0.02);
    ctx.lineTo(-s * 1.06, -s * 0.02);
    ctx.lineTo(-s * 1.06, -s * 0.32);
    ctx.lineTo(-s * 0.94, -s * 0.44);
    ctx.lineTo(-s * 0.56, -s * 0.44);
    ctx.lineTo(-s * 0.56, -s * 0.76);
    ctx.closePath();
    return;
  }

  if (clan === 'echo') {
    // Hanging-Chime Bell Crown (悬磬鸣钟冠): arched bell dome + bilateral upturned chime-horns + clapper
    if (isTiny) {
      // Slightly fuller bell dome & skirt at <= 40px so bright golden bell core stays luminous inside dark outline
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.88);
      safeQuadTo(ctx, s * 0.74, -s * 0.88, s * 0.86, -s * 0.16);
      safeQuadTo(ctx, s * 1.22, -s * 0.24, s * 1.5, -s * 0.56);
      safeQuadTo(ctx, s * 1.42, s * 0.16, s * 1.1, s * 0.44);
      ctx.lineTo(s * 0.46, s * 0.44);
      ctx.lineTo(s * 0.32, s * 0.62);
      ctx.lineTo(0, s * 0.78);
      ctx.lineTo(-s * 0.32, s * 0.62);
      ctx.lineTo(-s * 0.46, s * 0.44);
      ctx.lineTo(-s * 1.1, s * 0.44);
      safeQuadTo(ctx, -s * 1.42, s * 0.16, -s * 1.5, -s * 0.56);
      safeQuadTo(ctx, -s * 1.22, -s * 0.24, -s * 0.86, -s * 0.16);
      safeQuadTo(ctx, -s * 0.74, -s * 0.88, 0, -s * 0.88);
      ctx.closePath();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.88);
    safeQuadTo(ctx, s * 0.62, -s * 0.88, s * 0.78, -s * 0.2);
    safeQuadTo(ctx, s * 1.18, -s * 0.28, s * 1.48, -s * 0.6);
    safeQuadTo(ctx, s * 1.38, s * 0.08, s * 1.06, s * 0.34);
    ctx.lineTo(s * 0.34, s * 0.32);
    ctx.lineTo(s * 0.24, s * 0.56);
    ctx.lineTo(0, s * 0.78);
    ctx.lineTo(-s * 0.24, s * 0.56);
    ctx.lineTo(-s * 0.34, s * 0.32);
    ctx.lineTo(-s * 1.06, s * 0.34);
    safeQuadTo(ctx, -s * 1.38, s * 0.08, -s * 1.48, -s * 0.6);
    safeQuadTo(ctx, -s * 1.18, -s * 0.28, -s * 0.78, -s * 0.2);
    safeQuadTo(ctx, -s * 0.62, -s * 0.88, 0, -s * 0.88);
    ctx.closePath();
    return;
  }

  // ember: Three-Pointed Imperial Brazier Crown (三尖御炉冠)
  if (isTiny) {
    // Slightly fuller central spire & brazier basin at <= 40px so golden crown heart stays gleaming at 22px
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.9);
    ctx.lineTo(s * 0.68, -s * 0.28);
    ctx.lineTo(s * 1.5, -s * 0.46);
    ctx.lineTo(s * 1.24, s * 0.56);
    ctx.lineTo(s * 0.66, s * 0.62);
    ctx.lineTo(0, s * 0.78);
    ctx.lineTo(-s * 0.66, s * 0.62);
    ctx.lineTo(-s * 1.24, s * 0.56);
    ctx.lineTo(-s * 1.5, -s * 0.46);
    ctx.lineTo(-s * 0.68, -s * 0.28);
    ctx.closePath();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.9);
  ctx.lineTo(s * 0.58, -s * 0.14);
  ctx.lineTo(s * 1.48, -s * 0.44);
  ctx.lineTo(s * 1.14, s * 0.36);
  ctx.lineTo(s * 0.5, s * 0.32);
  ctx.lineTo(0, s * 0.78);
  ctx.lineTo(-s * 0.5, s * 0.32);
  ctx.lineTo(-s * 1.14, s * 0.36);
  ctx.lineTo(-s * 1.48, -s * 0.44);
  ctx.lineTo(-s * 0.58, -s * 0.14);
  ctx.closePath();
}

function drawBossCrownSeal(ctx: CanvasRenderingContext2D, m: RenderMetrics, pass: RenderPass): void {
  if (!m.isBoss) return;

  const crownY = -m.r * (m.isTiny ? 0.83 : 0.9) + m.breathY * 0.35;
  const s = m.r * 0.12;
  const prevLineJoin = safeReadLineJoin(ctx);
  const prevMiterLimit = m.clan === 'seal' ? safeReadMiterLimit(ctx) : null;

  ctx.translate(0, crownY);
  safeSetLineJoin(ctx, m.clan === 'seal' ? 'miter' : 'round');
  if (m.clan === 'seal') {
    safeSetMiterLimit(ctx, 3);
  }
  try {
    if (pass === 'flash') {
      traceBossCrownShape(ctx, m.clan, s, m.isTiny);
      fillAndStrokeFlash(ctx, m, m.isTiny ? 0.72 : undefined);
      return;
    }

    if (pass === 'undiscovered') {
      traceBossCrownShape(ctx, m.clan, s, m.isTiny);
      strokeUndiscoveredHull(ctx, m, m.isTiny ? 0.72 : undefined);
      return;
    }

    if (!m.isTiny) {
      // Floor-quantize to 0.25px steps so qGlowR never rounds above s * 1.85 (preserving [0, size] top clearance at 64px peak breath).
      const qS4 = Math.max(1, Math.floor(s * 4));
      const qs = qS4 * 0.25;
      const qGlowR = qs * 1.85;
      const cache = getOrCreateGradientCache(ctx);
      const key = packGradientKey1(GRAD_KIND_BOSS, 0, qS4);
      let glow: CanvasGradient | string | undefined = lookupCachedGradient(cache, key);
      if (glow === undefined) {
        const g = safeCreateRadialGradient(ctx, 0, 0, qs * 0.2, 0, 0, qGlowR);
        if (g !== null) {
          try {
            g.addColorStop(0, RGBA_AMBER_BRIGHT_34);
            g.addColorStop(0.55, RGBA_AMBER_PRIMARY_14);
            g.addColorStop(1, RGBA_AMBER_PRIMARY_00);
            glow = storeCachedGradient(cache, key, g);
          } catch {
            glow = RGBA_AMBER_PRIMARY_14;
          }
        } else {
          glow = RGBA_AMBER_PRIMARY_14;
        }
      }
      ctx.beginPath();
      ctx.arc(0, 0, qGlowR, 0, TWO_PI);
      ctx.fillStyle = glow;
      ctx.fill();
    }

    traceBossCrownShape(ctx, m.clan, s, m.isTiny);
    if (m.isTiny) {
      // Stroke-under-fill at <= 40px: outer half of 0.72px inkDeep frames the crown
      // cleanly with zero extra outer expansion while amberPrimary overwrites the inner
      // half-stroke so 1x Skia rasterization preserves luminous warm-amber crown hearts.
      ctx.strokeStyle = PALETTE.inkDeep;
      ctx.lineWidth = 0.72;
      ctx.stroke();
      ctx.fillStyle = PALETTE.amberPrimary;
      ctx.fill();
    } else {
      ctx.fillStyle = PALETTE.amberPrimary;
      ctx.fill();
      ctx.strokeStyle = PALETTE.inkDeep;
      ctx.lineWidth = Math.max(1.0, m.fineStroke);
      ctx.stroke();
    }

    if (m.clan === 'corrode') {
      if (m.isTiny) {
        traceDiamond(ctx, 0, s * 0.28, s * 0.56, s * 0.4);
      } else {
        traceDiamond(ctx, 0, s * 0.26, s * 0.34, s * 0.28);
      }
    } else if (m.clan === 'seal') {
      if (m.isTiny) {
        traceChamferedRect(ctx, 0, -s * 0.04, s * 0.48, s * 0.38, s * 0.12);
      } else {
        traceChamferedRect(ctx, 0, -s * 0.06, s * 0.42, s * 0.34, s * 0.12);
      }
    } else if (m.clan === 'echo') {
      ctx.beginPath();
      if (m.isTiny) {
        ctx.arc(0, -s * 0.1, s * 0.44, 0, TWO_PI);
      } else {
        ctx.arc(0, -s * 0.14, s * 0.32, 0, TWO_PI);
      }
    } else if (m.isTiny) {
      traceDiamond(ctx, 0, s * 0.08, s * 0.64, s * 0.58);
    } else {
      traceDiamond(ctx, 0, 0, s * 0.44, s * 0.5);
    }
    ctx.fillStyle = PALETTE.amberBright;
    ctx.fill();
  } finally {
    ctx.translate(0, -crownY);
    if (prevLineJoin !== null) {
      safeSetLineJoin(ctx, prevLineJoin);
    }
    if (prevMiterLimit !== null) {
      safeSetMiterLimit(ctx, prevMiterLimit);
    }
  }
}

function drawAffixPips(
  ctx: CanvasRenderingContext2D,
  affixes: readonly string[] | undefined,
  m: RenderMetrics,
): void {
  if (m.undiscovered || m.size < 64 || !isSafeCreatureArray(affixes)) return;
  const affixLimit = safeCreatureBoundedLength(affixes, MAX_CREATURE_AFFIXES);
  if (affixLimit === 0) return;

  const pipRadius = Math.max(3.4, m.r * 0.098);
  const borderWidth = Math.max(1.05, m.fineStroke * 0.92);
  const prevLineJoin = safeReadLineJoin(ctx);
  safeSetLineJoin(ctx, 'round');
  try {
    let drawn = 0;
    for (let i = 0; i < affixLimit && drawn < 2; i++) {
      if (!safeCreatureHasIndex(affixes, i)) continue;
      const affixId = safeCreatureProp<unknown>(affixes, String(i), undefined);
      if (typeof affixId !== 'string') continue;

      const meta = getAffixVisualMeta(affixId);
      const role = meta.role;
      const bob = Math.sin(m.timeSec * 2.3 + drawn * 2.1 + (meta.hash % 17)) * m.r * 0.018;
      const px = drawn === 0 ? -m.r * 0.9 : m.r * 0.9;
      const py = m.r * 0.85 + bob;

      if (role === 0) {
        // Guard / Shield: Hexagonal Shield Crest (六角盾徽符印)
        ctx.beginPath();
        ctx.moveTo(px, py - pipRadius * 1.12);
        ctx.lineTo(px + pipRadius * 0.98, py - pipRadius * 0.62);
        ctx.lineTo(px + pipRadius * 0.88, py + pipRadius * 0.34);
        ctx.lineTo(px, py + pipRadius * 1.14);
        ctx.lineTo(px - pipRadius * 0.88, py + pipRadius * 0.34);
        ctx.lineTo(px - pipRadius * 0.98, py - pipRadius * 0.62);
        ctx.closePath();
      } else if (role === 1) {
        // Strike / Break / Flame: Upward Barbed Spear / Fang (上指双倒刺锐矛符印)
        ctx.beginPath();
        ctx.moveTo(px, py - pipRadius * 1.24);
        ctx.lineTo(px + pipRadius * 0.58, py - pipRadius * 0.26);
        ctx.lineTo(px + pipRadius * 1.08, py + pipRadius * 0.52);
        ctx.lineTo(px + pipRadius * 0.5, py + pipRadius * 0.34);
        ctx.lineTo(px, py + pipRadius * 1.08);
        ctx.lineTo(px - pipRadius * 0.5, py + pipRadius * 0.34);
        ctx.lineTo(px - pipRadius * 1.08, py + pipRadius * 0.52);
        ctx.lineTo(px - pipRadius * 0.58, py - pipRadius * 0.26);
        ctx.closePath();
      } else if (role === 2) {
        // Swift / Echo / Initiative: Swept Wing Chevron (双掠飞翼折箭符印)
        ctx.beginPath();
        ctx.moveTo(px, py - pipRadius * 1.18);
        ctx.lineTo(px + pipRadius * 1.12, py + pipRadius * 0.12);
        ctx.lineTo(px + pipRadius * 0.68, py + pipRadius * 0.92);
        ctx.lineTo(px, py + pipRadius * 0.44);
        ctx.lineTo(px - pipRadius * 0.68, py + pipRadius * 0.92);
        ctx.lineTo(px - pipRadius * 1.12, py + pipRadius * 0.12);
        ctx.closePath();
      } else {
        // Control / Seal / Corrode / Bond: Chamfered Inscribed Sigil (切角篆印双环符印)
        traceChamferedRect(ctx, px, py, pipRadius * 0.94, pipRadius * 0.94, pipRadius * 0.28);
      }

      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = drawn === 0 ? RGBA_AMBER_BRIGHT_90 : ELEMENT_RGBA_90[m.element];
      ctx.lineWidth = borderWidth;
      ctx.stroke();

      // Semantic inner sigil core (color + geometry redundancy, zero runtime withAlpha)
      if (role === 0) {
        traceHexagon(ctx, px, py - pipRadius * 0.02, pipRadius * 0.54, pipRadius * 0.62);
        ctx.fillStyle = PALETTE.allyTeal;
        ctx.fill();
      } else if (role === 1) {
        traceDiamond(ctx, px, py - pipRadius * 0.06, pipRadius * 0.44, pipRadius * 0.7);
        ctx.fillStyle = PALETTE.dangerCoral;
        ctx.fill();
      } else if (role === 2) {
        ctx.beginPath();
        ctx.moveTo(px, py - pipRadius * 0.66);
        ctx.lineTo(px + pipRadius * 0.64, py + pipRadius * 0.18);
        ctx.lineTo(px + pipRadius * 0.34, py + pipRadius * 0.36);
        ctx.lineTo(px, py + pipRadius * 0.02);
        ctx.lineTo(px - pipRadius * 0.34, py + pipRadius * 0.36);
        ctx.lineTo(px - pipRadius * 0.64, py + pipRadius * 0.18);
        ctx.closePath();
        ctx.fillStyle = PALETTE.jadeBright;
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(px, py, Math.max(1.45, pipRadius * 0.56), 0, TWO_PI);
        ctx.strokeStyle = PALETTE.weaknessViolet;
        ctx.lineWidth = Math.max(1.0, m.fineStroke * 0.92);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(px, py, Math.max(0.95, pipRadius * 0.28), 0, TWO_PI);
        ctx.fillStyle = PALETTE.weaknessViolet;
        ctx.fill();
      }
      drawn += 1;
    }
  } finally {
    if (prevLineJoin !== null) {
      safeSetLineJoin(ctx, prevLineJoin);
    }
  }
}

// ============================================================================
// CLAN 1: CORRODE (蚀渊族) — Split Crescent / Hollowed Ink Arc + Erosion Beads
// ============================================================================
function traceCorrodeHullPath(
  ctx: CanvasRenderingContext2D,
  bodyForm: StyleIndex4,
  ax: number,
  ay: number,
  r: number,
): void {
  if (bodyForm === 0) {
    // Notched jaw-crescent (锯齿蚀颚弧): serrated dorsal spine + fang-toothed +X void bite
    ctx.beginPath();
    ctx.moveTo(0.58 * ax * r, -0.72 * ay * r);
    ctx.lineTo(0.14 * ax * r, -0.82 * ay * r);
    ctx.lineTo(-0.24 * ax * r, -0.76 * ay * r);
    ctx.lineTo(-0.48 * ax * r, -0.82 * ay * r);
    ctx.lineTo(-0.72 * ax * r, -0.46 * ay * r);
    ctx.lineTo(-0.9 * ax * r, -0.18 * ay * r);
    ctx.lineTo(-0.84 * ax * r, 0.14 * ay * r);
    ctx.lineTo(-0.9 * ax * r, 0.36 * ay * r);
    ctx.lineTo(-0.54 * ax * r, 0.72 * ay * r);
    ctx.lineTo(0.06 * ax * r, 0.8 * ay * r);
    ctx.lineTo(0.52 * ax * r, 0.7 * ay * r);
    // Fang-notched inner void bite:
    ctx.lineTo(0.24 * ax * r, 0.48 * ay * r);
    ctx.lineTo(0.06 * ax * r, 0.34 * ay * r);
    ctx.lineTo(-0.14 * ax * r, 0.24 * ay * r);
    ctx.lineTo(-0.3 * ax * r, 0.02 * ay * r);
    ctx.lineTo(-0.12 * ax * r, -0.26 * ay * r);
    ctx.lineTo(0.18 * ax * r, -0.44 * ay * r);
    ctx.closePath();
  } else if (bodyForm === 1) {
    // Sweeping smooth sickle-crescent (镰月蚀弧): razor-curved lunar sickle with extended tips
    ctx.beginPath();
    ctx.moveTo(0.64 * ax * r, -0.76 * ay * r);
    safeQuadTo(ctx, -0.18 * ax * r, -0.94 * ay * r, -0.76 * ax * r, -0.34 * ay * r);
    safeQuadTo(ctx, -0.96 * ax * r, 0.14 * ay * r, -0.58 * ax * r, 0.66 * ay * r);
    safeQuadTo(ctx, -0.08 * ax * r, 0.9 * ay * r, 0.56 * ax * r, 0.76 * ay * r);
    safeQuadTo(ctx, -0.06 * ax * r, 0.46 * ay * r, -0.26 * ax * r, 0.02 * ay * r);
    safeQuadTo(ctx, -0.08 * ax * r, -0.44 * ay * r, 0.64 * ax * r, -0.76 * ay * r);
    ctx.closePath();
  } else if (bodyForm === 2) {
    // Twin-horned broad caliper lunette (双角蚀钳): wide horseshoe pincer with sweeping back horns
    ctx.beginPath();
    ctx.moveTo(0.62 * ax * r, -0.62 * ay * r);
    ctx.lineTo(0.12 * ax * r, -0.72 * ay * r);
    ctx.lineTo(-0.44 * ax * r, -0.64 * ay * r);
    ctx.lineTo(-0.92 * ax * r, -0.52 * ay * r); // upper rear horn tip
    ctx.lineTo(-0.78 * ax * r, -0.14 * ay * r);
    ctx.lineTo(-0.78 * ax * r, 0.16 * ay * r);
    ctx.lineTo(-0.9 * ax * r, 0.5 * ay * r); // lower rear horn tip
    ctx.lineTo(-0.42 * ax * r, 0.66 * ay * r);
    ctx.lineTo(0.14 * ax * r, 0.72 * ay * r);
    ctx.lineTo(0.58 * ax * r, 0.6 * ay * r);
    // Squared caliper inner void channel:
    ctx.lineTo(0.2 * ax * r, 0.36 * ay * r);
    ctx.lineTo(-0.2 * ax * r, 0.32 * ay * r);
    ctx.lineTo(-0.28 * ax * r, 0);
    ctx.lineTo(-0.2 * ax * r, -0.32 * ay * r);
    ctx.lineTo(0.22 * ax * r, -0.36 * ay * r);
    ctx.closePath();
  } else {
    // Ringed spore-arc shell (环孢裂蚀弧): rounded thick organic back shell + stepped concave bite
    ctx.beginPath();
    ctx.moveTo(0.48 * ax * r, -0.66 * ay * r);
    safeQuadTo(ctx, -0.22 * ax * r, -0.82 * ay * r, -0.68 * ax * r, -0.36 * ay * r);
    safeQuadTo(ctx, -0.82 * ax * r, 0.02 * ay * r, -0.64 * ax * r, 0.42 * ay * r);
    safeQuadTo(ctx, -0.22 * ax * r, 0.8 * ay * r, 0.44 * ax * r, 0.64 * ay * r);
    ctx.lineTo(0.16 * ax * r, 0.42 * ay * r);
    ctx.lineTo(-0.08 * ax * r, 0.28 * ay * r);
    ctx.lineTo(-0.22 * ax * r, 0.02 * ay * r);
    ctx.lineTo(-0.08 * ax * r, -0.28 * ay * r);
    ctx.lineTo(0.18 * ax * r, -0.42 * ay * r);
    ctx.closePath();
  }
}

function traceCorrodeFractureLip(
  ctx: CanvasRenderingContext2D,
  bodyForm: StyleIndex4,
  ax: number,
  ay: number,
  r: number,
): void {
  ctx.beginPath();
  if (bodyForm === 1) {
    ctx.moveTo(0.64 * ax * r, -0.76 * ay * r);
    safeQuadTo(ctx, -0.08 * ax * r, -0.44 * ay * r, -0.26 * ax * r, 0.02 * ay * r);
    safeQuadTo(ctx, -0.06 * ax * r, 0.46 * ay * r, 0.56 * ax * r, 0.76 * ay * r);
  } else if (bodyForm === 2) {
    ctx.moveTo(0.62 * ax * r, -0.62 * ay * r);
    ctx.lineTo(0.22 * ax * r, -0.36 * ay * r);
    ctx.lineTo(-0.2 * ax * r, -0.32 * ay * r);
    ctx.lineTo(-0.28 * ax * r, 0);
    ctx.lineTo(-0.2 * ax * r, 0.32 * ay * r);
    ctx.lineTo(0.2 * ax * r, 0.36 * ay * r);
    ctx.lineTo(0.58 * ax * r, 0.6 * ay * r);
  } else {
    ctx.moveTo(0.52 * ax * r, -0.68 * ay * r);
    ctx.lineTo(0.18 * ax * r, -0.42 * ay * r);
    ctx.lineTo(-0.12 * ax * r, -0.28 * ay * r);
    ctx.lineTo(-0.26 * ax * r, 0.02 * ay * r);
    ctx.lineTo(-0.12 * ax * r, 0.28 * ay * r);
    ctx.lineTo(0.16 * ax * r, 0.44 * ay * r);
    ctx.lineTo(0.48 * ax * r, 0.66 * ay * r);
  }
}

function traceCorrodeCoreRib(
  ctx: CanvasRenderingContext2D,
  coreStyle: StyleIndex4,
  ax: number,
  ay: number,
  r: number,
): void {
  if (coreStyle === 0) {
    // Continuous carved jade inner spine rib
    ctx.beginPath();
    ctx.moveTo(0.06 * ax * r, -0.58 * ay * r);
    ctx.lineTo(-0.36 * ax * r, -0.5 * ay * r);
    ctx.lineTo(-0.64 * ax * r, -0.18 * ay * r);
    ctx.lineTo(-0.66 * ax * r, 0.2 * ay * r);
    ctx.lineTo(-0.4 * ax * r, 0.48 * ay * r);
    ctx.lineTo(0.02 * ax * r, 0.54 * ay * r);
    ctx.lineTo(-0.18 * ax * r, 0.34 * ay * r);
    ctx.lineTo(-0.36 * ax * r, 0.02 * ay * r);
    ctx.lineTo(-0.18 * ax * r, -0.32 * ay * r);
    ctx.closePath();
  } else if (coreStyle === 1) {
    // Segmented 3-plate vertebrae (primary center plate; upper/lower plates drawn separately)
    traceChamferedRect(ctx, -0.5 * ax * r, 0.02 * ay * r, 0.14 * ax * r, 0.16 * ay * r, 0.04 * r);
  } else if (coreStyle === 2) {
    // Twin fang-vein rib upper blade (lower blade + central ring drawn alongside)
    ctx.beginPath();
    ctx.moveTo(0.08 * ax * r, -0.58 * ay * r);
    ctx.lineTo(-0.36 * ax * r, -0.52 * ay * r);
    ctx.lineTo(-0.62 * ax * r, -0.18 * ay * r);
    ctx.lineTo(-0.34 * ax * r, -0.14 * ay * r);
    ctx.lineTo(-0.14 * ax * r, -0.34 * ay * r);
    ctx.closePath();
  } else {
    // Broad perforated spore-cell inner plate
    ctx.beginPath();
    ctx.moveTo(0.02 * ax * r, -0.56 * ay * r);
    ctx.lineTo(-0.42 * ax * r, -0.46 * ay * r);
    ctx.lineTo(-0.64 * ax * r, -0.02 * ay * r);
    ctx.lineTo(-0.42 * ax * r, 0.46 * ay * r);
    ctx.lineTo(0.02 * ax * r, 0.54 * ay * r);
    ctx.lineTo(-0.22 * ax * r, 0.26 * ay * r);
    ctx.lineTo(-0.32 * ax * r, 0.02 * ay * r);
    ctx.lineTo(-0.22 * ax * r, -0.26 * ay * r);
    ctx.closePath();
  }
}

function fillAndStrokeCorrodeFlank(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  pass: RenderPass,
  fill: string,
  stroke: string,
): void {
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
  } else {
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1.1, m.fineStroke);
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();
  }
}

function fillCorrodeJadePart(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  jadeGrad: CanvasGradient | string,
): void {
  ctx.fillStyle = jadeGrad;
  ctx.fill();
  ctx.strokeStyle = m.isTiny ? RGBA_JADE_BRIGHT_92 : RGBA_JADE_BRIGHT_86;
  ctx.lineWidth = Math.max(1.0, m.fineStroke);
  ctx.stroke();
}

function drawCorrodeClan(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  element: ElementId,
  pass: RenderPass,
): void {
  const r = m.r;
  const bodyForm = g.bodyForm;
  const coreStyle = g.coreStyle;
  // Deliberate proportional silhouette shift per bodyForm while preserving unmistakable C-crescent archetype
  const formScaleX =
    bodyForm === 1 ? 0.9 : bodyForm === 2 ? 1.06 : bodyForm === 3 ? 0.94 : 0.98;
  const formScaleY =
    bodyForm === 1 ? 1.05 : bodyForm === 2 ? 0.87 : bodyForm === 3 ? 0.95 : 1.0;
  const ax = Math.min(
    m.isTiny ? (bodyForm === 2 ? 0.95 : bodyForm === 0 ? 0.97 : 1.04) : 1.04,
    g.aspectX * formScaleX,
  );
  const ay = Math.min(
    m.isTiny ? (bodyForm === 1 ? 0.94 : bodyForm === 0 ? 0.96 : 1.04) : 1.04,
    g.aspectY * formScaleY,
  );

  // Floating erosion beads drifting out of the right-side void bite
  const bob1 = Math.sin(m.timeSec * 2.5 + g.phase) * 0.05 * r;
  const bob2 = Math.sin(m.timeSec * 2.2 + g.phase + 2.1) * 0.055 * r;
  const drift1 = Math.cos(m.timeSec * 1.9 + g.phase) * 0.022 * r;
  const bead1X = Math.min(m.isTiny ? 0.68 * r : 0.82 * r, (g.flankVariant === 1 ? 0.42 : 0.36) * ax * r + drift1);
  const bead1Y = -0.02 * ay * r + bob1;
  const bead2X = Math.min(m.isTiny ? 0.7 * r : 0.86 * r, (g.flankVariant === 3 ? 0.76 : 0.7) * ax * r) - drift1 * 0.8;
  const tinyBead2Sign = g.crownStyle % 2 === 0 ? -1 : 1;
  const bead2Y = m.isTiny
    ? Math.max(-0.56 * r, Math.min(0.56 * r, tinyBead2Sign * 0.32 * ay * r + tinyBead2Sign * bob2))
    : -0.26 * ay * r + bob2;
  const bead3X = Math.min(0.84 * r, 0.68 * ax * r) + drift1 * 0.6;
  const bead3Y = 0.32 * ay * r - bob1 * 0.85;

  // Species crown mounted on upper-back spine (all 4 crownStyles enabled at compact & full sizes, strictly clamped)
  const crownBaseY = m.isTiny
    ? Math.max(-0.68 * r, -0.64 * ay * r)
    : Math.max(-0.72 * r, -0.66 * ay * r);
  drawCrownMod(
    ctx,
    g.crownStyle,
    -0.22 * ax * r,
    crownBaseY,
    r * (m.isTiny ? 0.18 : 0.2),
    g.phase,
    m,
    pass,
  );

  // Ringed spore-arc (bodyForm === 3) detached curved dorsal fracture-sliver behind the back spine
  if (bodyForm === 3) {
    ctx.beginPath();
    ctx.arc(-0.18 * ax * r, 0.02 * ay * r, Math.max(2, 0.74 * ax * r), 0.76 * Math.PI, 1.24 * Math.PI, false);
    if (pass === 'flash') {
      ctx.strokeStyle = withAlpha(WARM_IVORY_FLASH, m.flash * 0.86);
      ctx.lineWidth = Math.max(1.8, m.rimWidth * 1.15);
    } else if (pass === 'undiscovered') {
      ctx.strokeStyle = RGBA_BORDER_STRONG_92;
      ctx.lineWidth = Math.max(1.6, m.rimWidth * 1.05);
    } else {
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.8, m.rimWidth * 1.2);
    }
    safeSetLineCap(ctx, 'round');
    ctx.stroke();
  }

  // Species flank appendages (all 4 structural silhouettes rendered cleanly at compact & medium/large sizes)
  if (g.flankVariant === 0) {
    // Compact dorsal notch stud crest
    const tipX = m.isTiny ? Math.max(-0.9 * r, -0.88 * ax * r) : -0.86 * ax * r;
    ctx.beginPath();
    ctx.moveTo(-0.68 * ax * r, -0.24 * ay * r);
    ctx.lineTo(tipX, -0.04 * ay * r);
    ctx.lineTo(-0.7 * ax * r, 0.16 * ay * r);
    ctx.closePath();
    fillAndStrokeCorrodeFlank(
      ctx,
      m,
      pass,
      PALETTE.inkMid,
      m.isTiny ? m.elementColor : RGBA_JADE_BRIGHT_80,
    );
  } else if (g.flankVariant === 1) {
    // Bold jagged lower-back tail shard
    const tailTipX = m.isTiny ? Math.max(-0.91 * r, -0.94 * ax * r) : -0.95 * ax * r;
    const tailTipY = Math.min(0.72 * r, 0.56 * ay * r);
    const tailBotY = Math.min(0.76 * r, 0.66 * ay * r);
    ctx.beginPath();
    ctx.moveTo(-0.66 * ax * r, 0.28 * ay * r);
    ctx.lineTo(tailTipX, tailTipY);
    ctx.lineTo(Math.max(-0.88 * r, -0.74 * ax * r), tailBotY);
    ctx.lineTo(-0.48 * ax * r, Math.min(0.74 * r, 0.64 * ay * r));
    ctx.closePath();
    fillAndStrokeCorrodeFlank(
      ctx,
      m,
      pass,
      PALETTE.inkMid,
      m.isTiny ? m.elementColor : RGBA_CLAN_CORRODE_88,
    );
  } else if (g.flankVariant === 2) {
    // Swept multi-notch dorsal fin-crest
    const midFinX = m.isTiny ? Math.max(-0.91 * r, -0.94 * ax * r) : -0.96 * ax * r;
    const topFinX = m.isTiny ? Math.max(-0.88 * r, -0.86 * ax * r) : -0.86 * ax * r;
    ctx.beginPath();
    ctx.moveTo(-0.56 * ax * r, -0.66 * ay * r);
    ctx.lineTo(topFinX, -0.52 * ay * r);
    ctx.lineTo(-0.78 * ax * r, -0.28 * ay * r);
    ctx.lineTo(midFinX, -0.06 * ay * r);
    ctx.lineTo(-0.74 * ax * r, 0.18 * ay * r);
    ctx.closePath();
    fillAndStrokeCorrodeFlank(
      ctx,
      m,
      pass,
      PALETTE.jadeDark,
      m.isTiny ? m.elementColor : RGBA_JADE_BRIGHT_88,
    );
  } else {
    // Trailing curved spore tendril arcs extending from upper/lower crescent tips
    const maxEndX = m.isTiny ? 0.89 * r : 0.92 * r;
    const maxLowX = m.isTiny ? 0.87 * r : 0.9 * r;
    const prevLineCap = safeReadLineCap(ctx);
    safeSetLineCap(ctx, 'round');
    try {
      ctx.lineWidth = Math.max(1.4, m.fineStroke * 1.25);
      ctx.strokeStyle =
        pass === 'flash'
          ? withAlpha(WARM_IVORY_FLASH, m.flash * 0.86)
          : pass === 'undiscovered'
            ? RGBA_BORDER_STRONG_86
            : m.isTiny
              ? m.elementColor
              : CLAN_RGBA_88[m.clan];
      ctx.beginPath();
      ctx.moveTo(0.46 * ax * r, -0.62 * ay * r);
      safeQuadTo(ctx, Math.min(maxEndX, 0.84 * ax * r), -0.56 * ay * r, Math.min(maxEndX, 0.88 * ax * r), -0.24 * ay * r);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0.42 * ax * r, 0.62 * ay * r);
      safeQuadTo(ctx, Math.min(maxLowX, 0.82 * ax * r), 0.54 * ay * r, Math.min(maxLowX, 0.84 * ax * r), 0.24 * ay * r);
      ctx.stroke();
    } finally {
      if (prevLineCap !== null) {
        safeSetLineCap(ctx, prevLineCap);
      }
    }
  }

  // Main fractured ink crescent hull
  traceCorrodeHullPath(ctx, bodyForm, ax, ay, r);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
    if (!m.isTiny) {
      traceCorrodeCoreRib(ctx, coreStyle, ax, ay, r);
      strokeUndiscoveredInnerContour(ctx, m);
      if (coreStyle === 1) {
        traceChamferedRect(ctx, -0.34 * ax * r, -0.36 * ay * r, 0.12 * ax * r, 0.12 * ay * r, 0.03 * r);
        strokeUndiscoveredInnerContour(ctx, m);
        traceChamferedRect(ctx, -0.34 * ax * r, 0.38 * ay * r, 0.12 * ax * r, 0.12 * ay * r, 0.03 * r);
        strokeUndiscoveredInnerContour(ctx, m);
      } else if (coreStyle === 2) {
        ctx.beginPath();
        ctx.moveTo(0.06 * ax * r, 0.56 * ay * r);
        ctx.lineTo(-0.36 * ax * r, 0.5 * ay * r);
        ctx.lineTo(-0.62 * ax * r, 0.18 * ay * r);
        ctx.lineTo(-0.34 * ax * r, 0.14 * ay * r);
        ctx.lineTo(-0.14 * ax * r, 0.34 * ay * r);
        ctx.closePath();
        strokeUndiscoveredInnerContour(ctx, m);
        ctx.beginPath();
        ctx.arc(-0.46 * ax * r, 0.02 * ay * r, Math.max(1.5, 0.1 * r), 0, Math.PI * 2);
        strokeUndiscoveredInnerContour(ctx, m);
      } else if (coreStyle === 3) {
        for (const sy of CORRODE_SPORE_Y_OFFSETS) {
          ctx.beginPath();
          ctx.arc(-0.44 * ax * r, sy * ay * r, Math.max(1.2, 0.065 * r), 0, Math.PI * 2);
          strokeUndiscoveredInnerContour(ctx, m);
        }
      }
    }
  } else {
    strokeSilhouetteRimBacker(ctx, m, 'round');
    ctx.fillStyle = makeInkGradient(ctx, -0.82 * ay * r, 0.8 * ay * r);
    ctx.fill();

    // Sculptural upper-left stone bevel plane (medium/large)
    if (!m.isTiny) {
      ctx.beginPath();
      ctx.moveTo(0.08 * ax * r, -0.76 * ay * r);
      ctx.lineTo(-0.42 * ax * r, -0.64 * ay * r);
      ctx.lineTo(-0.78 * ax * r, -0.22 * ay * r);
      ctx.lineTo(-0.6 * ax * r, -0.16 * ay * r);
      ctx.lineTo(-0.34 * ax * r, -0.48 * ay * r);
      ctx.lineTo(0.04 * ax * r, -0.56 * ay * r);
      ctx.closePath();
      ctx.fillStyle = RGBA_INK_WASH_54;
      ctx.fill();
    }

    // Crisp outer jade rim so dark ink hull pops cleanly off dark indigo
    traceCorrodeHullPath(ctx, bodyForm, ax, ay, r);
    ctx.strokeStyle = m.isTiny ? RGBA_JADE_BRIGHT_94 : RGBA_JADE_BRIGHT_90;
    ctx.lineWidth = m.rimWidth;
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();

    // High-contrast oxidized jade fracture lip lining the concave void bite
    traceCorrodeFractureLip(ctx, bodyForm, ax, ay, r);
    ctx.strokeStyle = m.clanColor;
    ctx.lineWidth = m.isTiny ? Math.max(1.8, m.rimWidth * 1.08) : Math.max(1.8, m.rimWidth * 1.15);
    safeSetLineCap(ctx, 'round');
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();

    // Carved celadon-jade inner spine architecture (4 distinct coreStyles at all sizes)
    const jadeGrad = makeJadeGradient(ctx, -0.58 * ay * r, 0.56 * ay * r);
    traceCorrodeCoreRib(ctx, coreStyle, ax, ay, r);
    fillCorrodeJadePart(ctx, m, jadeGrad);

    if (coreStyle === 0) {
      if (!m.isTiny) {
        ctx.strokeStyle = RGBA_JADE_DARK_72;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        ctx.beginPath();
        ctx.moveTo(-0.36 * ax * r, -0.5 * ay * r);
        ctx.lineTo(-0.18 * ax * r, -0.32 * ay * r);
        ctx.moveTo(-0.4 * ax * r, 0.48 * ay * r);
        ctx.lineTo(-0.18 * ax * r, 0.34 * ay * r);
        ctx.stroke();
      }
    } else if (coreStyle === 1) {
      traceChamferedRect(ctx, -0.34 * ax * r, -0.36 * ay * r, 0.12 * ax * r, 0.12 * ay * r, 0.03 * r);
      fillCorrodeJadePart(ctx, m, jadeGrad);
      traceChamferedRect(ctx, -0.34 * ax * r, 0.38 * ay * r, 0.12 * ax * r, 0.12 * ay * r, 0.03 * r);
      fillCorrodeJadePart(ctx, m, jadeGrad);
    } else if (coreStyle === 2) {
      ctx.beginPath();
      ctx.moveTo(0.06 * ax * r, 0.56 * ay * r);
      ctx.lineTo(-0.36 * ax * r, 0.5 * ay * r);
      ctx.lineTo(-0.62 * ax * r, 0.18 * ay * r);
      ctx.lineTo(-0.34 * ax * r, 0.14 * ay * r);
      ctx.lineTo(-0.14 * ax * r, 0.34 * ay * r);
      ctx.closePath();
      fillCorrodeJadePart(ctx, m, jadeGrad);
      if (!m.isTiny) {
        ctx.beginPath();
        ctx.arc(-0.46 * ax * r, 0.02 * ay * r, Math.max(1.5, 0.11 * r), 0, Math.PI * 2);
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fill();
        ctx.strokeStyle = m.clanColor;
        ctx.lineWidth = Math.max(1.1, m.fineStroke);
        ctx.stroke();
      }
    } else {
      const sporeOffsets = m.isTiny ? CORRODE_TINY_SPORE_Y_OFFSETS : CORRODE_SPORE_Y_OFFSETS;
      for (const sy of sporeOffsets) {
        ctx.beginPath();
        ctx.arc(-0.44 * ax * r, sy * ay * r, Math.max(1.2, (m.isTiny ? 0.08 : 0.065) * r), 0, TWO_PI);
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fill();
        ctx.strokeStyle = RGBA_CLAN_CORRODE_88;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        ctx.stroke();
      }
    }

    // Inner fracture core + WuXing mineral inlay
    const coreX = -0.46 * ax * r;
    const coreY = 0.02 * ay * r;
    if (m.isTiny) {
      drawCompactCoreEmblem(ctx, coreStyle, coreX, coreY, r * 0.17, m.elementColor, m);
    } else {
      drawApertureGlyph(ctx, g.apertureStyle, coreX, coreY, r * 0.16, m.elementColor, m.clanColor, m);

      // Luminous mineral vein linking spine core to fracture bite apex
      ctx.beginPath();
      ctx.moveTo(coreX + r * 0.11, coreY);
      ctx.lineTo(-0.26 * ax * r, 0.02 * ay * r);
      ctx.strokeStyle = ELEMENT_RGBA_85[m.element];
      ctx.lineWidth = Math.max(1.2, m.fineStroke);
      ctx.stroke();

      if (m.isLarge) {
        drawElementMineralMark(ctx, element, -0.28 * ax * r, -0.44 * ay * r, r * 0.1, m.elementColor, m);
      }
    }
  }

  // Detached floating erosion beads exiting the void fracture
  drawFloatingRune(
    ctx,
    g.runeStyle,
    bead1X,
    bead1Y,
    r * (m.isTiny ? 0.185 : 0.16),
    m.clanColor,
    PALETTE.jadeBright,
    m,
    pass,
  );
  drawFloatingRune(
    ctx,
    m.isTiny ? (((g.runeStyle + 2) % 4) as StyleIndex4) : g.runeStyle,
    bead2X,
    bead2Y,
    r * (m.isTiny ? 0.16 : 0.115),
    m.isTiny ? m.elementColor : PALETTE.jadeBright,
    m.elementColor,
    m,
    pass,
  );
  if (m.isLarge) {
    drawFloatingRune(
      ctx,
      ((g.runeStyle + 2) % 4) as StyleIndex4,
      bead3X,
      bead3Y,
      r * 0.095,
      m.clanColor,
      PALETTE.textPrimary,
      m,
      pass,
      0.88,
    );
  }
}

// ============================================================================
// CLAN 2: SEAL (刻印族) — Stepped Square Monolith + Flanking Hanging Tablets
// ============================================================================
function traceSealMonolithPath(
  ctx: CanvasRenderingContext2D,
  bodyForm: StyleIndex4,
  halfW: number,
  halfH: number,
  chamfer: number,
  r: number,
): void {
  if (bodyForm === 0) {
    // Tall carved stone stele on flared plinth base (高矗古碑)
    const plinthW = Math.min(0.56 * r, halfW * 1.32);
    const plinthTopY = halfH * 0.68;
    ctx.beginPath();
    ctx.moveTo(-halfW + chamfer, -halfH);
    ctx.lineTo(halfW - chamfer, -halfH);
    ctx.lineTo(halfW, -halfH + chamfer);
    ctx.lineTo(halfW, plinthTopY);
    ctx.lineTo(plinthW, plinthTopY + chamfer * 0.45);
    ctx.lineTo(plinthW, halfH - chamfer * 0.4);
    ctx.lineTo(plinthW - chamfer * 0.5, halfH);
    ctx.lineTo(-plinthW + chamfer * 0.5, halfH);
    ctx.lineTo(-plinthW, halfH - chamfer * 0.4);
    ctx.lineTo(-plinthW, plinthTopY + chamfer * 0.45);
    ctx.lineTo(-halfW, plinthTopY);
    ctx.lineTo(-halfW, -halfH + chamfer);
    ctx.closePath();
  } else if (bodyForm === 1) {
    // Wide notched imperial stamp block (阔方玉玺)
    const notchIn = halfW * 0.14;
    const notchH = halfH * 0.26;
    ctx.beginPath();
    ctx.moveTo(-halfW + chamfer, -halfH);
    ctx.lineTo(halfW - chamfer, -halfH);
    ctx.lineTo(halfW, -halfH + chamfer);
    ctx.lineTo(halfW, -notchH);
    ctx.lineTo(halfW - notchIn, -notchH * 0.55);
    ctx.lineTo(halfW - notchIn, notchH * 0.55);
    ctx.lineTo(halfW, notchH);
    ctx.lineTo(halfW, halfH - chamfer);
    ctx.lineTo(halfW - chamfer, halfH);
    ctx.lineTo(-halfW + chamfer, halfH);
    ctx.lineTo(-halfW, halfH - chamfer);
    ctx.lineTo(-halfW, notchH);
    ctx.lineTo(-halfW + notchIn, notchH * 0.55);
    ctx.lineTo(-halfW + notchIn, -notchH * 0.55);
    ctx.lineTo(-halfW, -notchH);
    ctx.lineTo(-halfW, -halfH + chamfer);
    ctx.closePath();
  } else if (bodyForm === 2) {
    // 3-tier stepped pagoda tablet (重台阶印)
    const topW = halfW * 0.78;
    const baseW = Math.min(0.56 * r, halfW * 1.08);
    const upperStepY = -halfH * 0.54;
    const lowerStepY = halfH * 0.56;
    ctx.beginPath();
    ctx.moveTo(-topW + chamfer * 0.5, -halfH);
    ctx.lineTo(topW - chamfer * 0.5, -halfH);
    ctx.lineTo(topW, upperStepY);
    ctx.lineTo(halfW, upperStepY + chamfer * 0.35);
    ctx.lineTo(halfW, lowerStepY);
    ctx.lineTo(baseW, lowerStepY + chamfer * 0.35);
    ctx.lineTo(baseW, halfH - chamfer * 0.4);
    ctx.lineTo(baseW - chamfer * 0.5, halfH);
    ctx.lineTo(-baseW + chamfer * 0.5, halfH);
    ctx.lineTo(-baseW, halfH - chamfer * 0.4);
    ctx.lineTo(-baseW, lowerStepY + chamfer * 0.35);
    ctx.lineTo(-halfW, lowerStepY);
    ctx.lineTo(-halfW, upperStepY + chamfer * 0.35);
    ctx.lineTo(-topW, upperStepY);
    ctx.closePath();
  } else {
    // Split twin-scroll monolith core body (双卷合印 — scroll endcaps drawn alongside)
    traceChamferedRect(ctx, 0, 0, halfW, halfH, chamfer * 0.7);
  }
}

function traceSealFlankTabletPath(
  ctx: CanvasRenderingContext2D,
  _isTiny: boolean,
  flankVariant: StyleIndex4,
  side: -1 | 1,
  tabletHalfW: number,
  tabletHalfH: number,
): void {
  if (flankVariant === 1) {
    // Pointed ritual gui-blade tally (玉圭双符)
    ctx.beginPath();
    ctx.moveTo(0, -tabletHalfH * 1.16);
    ctx.lineTo(tabletHalfW, -tabletHalfH * 0.56);
    ctx.lineTo(tabletHalfW, tabletHalfH * 0.64);
    ctx.lineTo(0, tabletHalfH * 1.14);
    ctx.lineTo(-tabletHalfW, tabletHalfH * 0.64);
    ctx.lineTo(-tabletHalfW, -tabletHalfH * 0.56);
    ctx.closePath();
  } else if (flankVariant === 3) {
    // Curved crescent guard tablet bracketing the monolith (双弧护简)
    const bowIn = -side * tabletHalfW * 1.35;
    ctx.beginPath();
    ctx.moveTo(bowIn * 0.5, -tabletHalfH);
    safeQuadTo(ctx, side * tabletHalfW * 1.35, 0, bowIn * 0.5, tabletHalfH);
    safeQuadTo(ctx, bowIn * 0.3, 0, bowIn * 0.5, -tabletHalfH);
    ctx.closePath();
  } else {
    traceChamferedRect(ctx, 0, 0, tabletHalfW, tabletHalfH, tabletHalfW * 0.38);
  }
}

function drawSealFlankTablet(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  pass: RenderPass,
  side: -1 | 1,
  halfW: number,
  tabletX: number,
  tabletHalfW: number,
  tabletHalfH: number,
  tabletBob: number,
): void {
  const r = m.r;
  const tx = side * tabletX;
  const ty = side === -1 ? tabletBob : -tabletBob;
  const useRoundJoin = g.flankVariant === 3 && pass !== 'undiscovered';
  const prevLineJoin = useRoundJoin ? safeReadLineJoin(ctx) : null;

  ctx.translate(tx, ty);
  try {
    if (useRoundJoin) {
      safeSetLineJoin(ctx, 'round');
    }
    traceSealFlankTabletPath(ctx, m.isTiny, g.flankVariant, side, tabletHalfW, tabletHalfH);
    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
    } else if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
    } else {
      // Static local gradient bounds prevent animated tabletBob from churning gradient cache keys
      ctx.fillStyle = m.isTiny ? PALETTE.jadeMid : makeJadeGradient(ctx, -tabletHalfH, tabletHalfH);
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = m.isTiny ? Math.max(1.3, m.rimWidth * 0.8) : Math.max(1.3, m.rimWidth * 0.82);
      ctx.stroke();

      // Carved bronze horizontal tally notches inside hanging tablets
      if (!m.isTiny && g.flankVariant !== 3) {
        ctx.strokeStyle = PALETTE.amberBright;
        ctx.lineWidth = Math.max(1.1, m.fineStroke);
        const notchStep = tabletHalfH * 0.4;
        ctx.beginPath();
        ctx.moveTo(-tabletHalfW * 0.52, -notchStep);
        ctx.lineTo(tabletHalfW * 0.52, -notchStep);
        ctx.moveTo(-tabletHalfW * 0.52, notchStep);
        ctx.lineTo(tabletHalfW * 0.52, notchStep);
        ctx.stroke();
      }
    }

    // Chained twin-bead scroll pendant extras for flankVariant === 2 (rendered in all passes & sizes)
    if (g.flankVariant === 2) {
      const linkX = side * (halfW - tabletX) * 0.5;
      traceDiamond(ctx, linkX, 0, r * 0.055, r * 0.055);
      if (pass === 'flash') {
        fillAndStrokeFlash(ctx, m);
      } else if (pass === 'undiscovered') {
        strokeUndiscoveredHull(ctx, m);
      } else {
        ctx.fillStyle = RGBA_AMBER_BRIGHT_92;
        ctx.fill();
      }
      // Dangling lower tassel diamond
      const tasselY = Math.min(0.76 * r, tabletHalfH + r * 0.12);
      traceDiamond(ctx, 0, tasselY, tabletHalfW * 0.85, r * 0.095);
      if (pass === 'flash') {
        fillAndStrokeFlash(ctx, m);
      } else if (pass === 'undiscovered') {
        strokeUndiscoveredHull(ctx, m);
      } else {
        ctx.fillStyle = m.isTiny ? m.elementColor : m.clanColor;
        ctx.fill();
        ctx.strokeStyle = PALETTE.inkDeep;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        ctx.stroke();
      }
    }
  } finally {
    if (prevLineJoin !== null) {
      safeSetLineJoin(ctx, prevLineJoin);
    }
    ctx.translate(-tx, -ty);
  }
}

function drawSealClan(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  element: ElementId,
  pass: RenderPass,
): void {
  const r = m.r;
  const ax = g.aspectX;
  const ay = g.aspectY;
  const bodyForm = g.bodyForm;
  const coreStyle = g.coreStyle;

  // Deliberate architectural proportions per bodyForm while keeping unmistakable square-monolith + tablets read
  const halfW = Math.min(
    0.58 * r,
    (bodyForm === 0
      ? m.isTiny ? 0.36 : 0.39
      : bodyForm === 1
        ? m.isTiny ? 0.48 : 0.56
        : bodyForm === 3
          ? m.isTiny ? 0.36 : 0.4
          : m.isTiny ? 0.43 : 0.49) * ax * r,
  );
  const halfH = Math.min(
    0.72 * r,
    (bodyForm === 0
      ? m.isTiny ? 0.57 : 0.68
      : bodyForm === 1
        ? m.isTiny ? 0.43 : 0.47
        : bodyForm === 3
          ? m.isTiny ? 0.34 : 0.38
          : m.isTiny ? 0.52 : 0.6) * ay * r,
  );
  const chamfer = (m.isTiny ? 0.09 : 0.13) * r;

  const jadeHalfW = halfW * 0.7;
  const jadeHalfH = halfH * 0.68;
  const apertureHalfW = halfW * 0.37;
  const apertureHalfH = halfH * 0.37;

  // Symmetrical floating vertical hanging jade tablets (悬矩玉符) flanking left & right
  const baseTabletX =
    bodyForm === 0
      ? 0.73 * r
      : bodyForm === 1
        ? 0.9 * r
        : bodyForm === 3
          ? (m.isTiny ? 0.64 : 0.68) * r
          : 0.86 * r;
  const tabletHalfW = m.isTiny
    ? Math.min(0.11 * r, Math.max(1.15, r * 0.088))
    : r * (g.flankVariant === 3 ? 0.085 : 0.092);
  const tabletX = m.isTiny
    ? Math.min(0.9 * r - tabletHalfW, Math.max(halfW + (bodyForm === 3 ? 0.16 : 0.2) * r, baseTabletX * 0.92))
    : Math.min(0.91 * r, Math.max(halfW + (bodyForm === 3 ? 0.25 : 0.24) * r, baseTabletX));
  const tabletHalfH =
    r *
    (m.isTiny
      ? g.flankVariant === 2
        ? 0.24
        : g.flankVariant === 3
          ? 0.36
          : 0.31
      : g.flankVariant === 2
        ? 0.26
        : g.flankVariant === 3
          ? 0.39
          : 0.34);
  const tabletBob = Math.sin(m.timeSec * 2.1 + g.phase) * 0.045 * r;

  // Architectural crown atop monolith (clamped cleanly above monolith or top scroll bar)
  const sealCrownY = Math.max(
    m.isTiny ? -0.68 * r : -0.74 * r,
    bodyForm === 3 ? -halfH - 0.1 * r : -halfH,
  );
  drawCrownMod(
    ctx,
    g.crownStyle,
    0,
    sealCrownY,
    r * (m.isTiny ? 0.17 : 0.19),
    g.phase,
    m,
    pass,
  );

  // Twin horizontal scroll-roller endcaps for bodyForm === 3 (双卷合印)
  if (bodyForm === 3) {
    const scrollStrokeHalf =
      pass === 'flash'
        ? Math.max(1.6, m.rimWidth) * 0.5
        : pass === 'undiscovered'
          ? Math.max(1.5, m.rimWidth * 0.96) * 0.5
          : Math.max(1.2, m.rimWidth * 0.85) * 0.5;
    const tabletStrokeHalf =
      pass === 'flash'
        ? Math.max(1.6, m.rimWidth) * 0.5
        : pass === 'undiscovered'
          ? Math.max(1.5, m.rimWidth * 0.96) * 0.5
          : Math.max(1.3, m.rimWidth * (m.isTiny ? 0.8 : 0.82)) * 0.5;
    const tabletInnerBound =
      tabletX -
      tabletHalfW * (g.flankVariant === 3 ? 0.675 : 1) -
      scrollStrokeHalf -
      tabletStrokeHalf -
      (m.isTiny ? 0.025 : 0.045) * r;
    const desiredScrollHalfW = Math.max(halfW + 0.04 * r, Math.min(0.64 * r, halfW + 0.14 * r));
    const scrollHalfW = Math.min(
      desiredScrollHalfW,
      Math.max(0.25 * r, tabletInnerBound),
    );
    const scrollHalfH = (m.isTiny ? 0.055 : 0.068) * r;
    for (const signY of SIGN_PAIR) {
      const sy = signY * (halfH + scrollHalfH * 0.65);
      traceChamferedRect(ctx, 0, sy, scrollHalfW, scrollHalfH, scrollHalfH * 0.45);
      if (pass === 'flash') {
        fillAndStrokeFlash(ctx, m);
      } else if (pass === 'undiscovered') {
        strokeUndiscoveredHull(ctx, m);
      } else {
        ctx.fillStyle = PALETTE.inkMid;
        ctx.fill();
        ctx.strokeStyle = m.clanColor;
        ctx.lineWidth = Math.max(1.2, m.rimWidth * 0.85);
        ctx.stroke();
      }
    }
  }

  // Central stone monolith
  traceSealMonolithPath(ctx, bodyForm, halfW, halfH, chamfer, r);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
    if (!m.isTiny) {
      if (coreStyle === 3) {
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(1.5, Math.min(jadeHalfW, jadeHalfH) * 0.94), 0, Math.PI * 2);
        strokeUndiscoveredInnerContour(ctx, m);
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(1.2, Math.min(apertureHalfW, apertureHalfH) * 0.96), 0, Math.PI * 2);
        ctx.strokeStyle = RGBA_BORDER_STRONG_62;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        ctx.stroke();
      } else if (coreStyle === 1) {
        traceChamferedRect(ctx, 0, 0, jadeHalfW, jadeHalfH, Math.min(jadeHalfW, jadeHalfH) * 0.56);
        strokeUndiscoveredInnerContour(ctx, m);
        traceDiamond(ctx, 0, 0, apertureHalfW * 1.12, apertureHalfH * 1.12);
        ctx.strokeStyle = RGBA_BORDER_STRONG_62;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        ctx.stroke();
      } else if (coreStyle === 2) {
        traceChamferedRect(ctx, 0, 0, jadeHalfW, jadeHalfH, chamfer * 0.4);
        strokeUndiscoveredInnerContour(ctx, m);
        traceChamferedRect(ctx, 0, 0, apertureHalfW * 0.72, apertureHalfH * 1.25, chamfer * 0.15);
        ctx.strokeStyle = RGBA_BORDER_STRONG_62;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        ctx.stroke();
      } else {
        traceChamferedRect(ctx, 0, 0, jadeHalfW, jadeHalfH, chamfer * 0.6);
        strokeUndiscoveredInnerContour(ctx, m);
        traceChamferedRect(ctx, 0, 0, apertureHalfW, apertureHalfH, chamfer * 0.25);
        ctx.strokeStyle = RGBA_BORDER_STRONG_62;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        ctx.stroke();
      }
    }
  } else {
    strokeSilhouetteRimBacker(ctx, m, 'miter', 3.5);
    ctx.fillStyle = makeInkGradient(ctx, -halfH, halfH);
    ctx.fill();

    // Carved upper stone lintel bevel plane
    if (!m.isTiny) {
      ctx.beginPath();
      ctx.moveTo(-halfW * 0.72, -halfH);
      ctx.lineTo(halfW * 0.72, -halfH);
      ctx.lineTo(jadeHalfW, -jadeHalfH);
      ctx.lineTo(-jadeHalfW, -jadeHalfH);
      ctx.closePath();
      ctx.fillStyle = RGBA_INK_WASH_52;
      ctx.fill();
    }

    // Bold crisp outer rim stroke so monolith stands out against dark indigo
    traceSealMonolithPath(ctx, bodyForm, halfW, halfH, chamfer, r);
    ctx.strokeStyle = m.isTiny ? RGBA_JADE_BRIGHT_94 : RGBA_JADE_BRIGHT_90;
    ctx.lineWidth = m.rimWidth;
    safeSetLineJoin(ctx, 'miter');
    ctx.stroke();

    // Bronze-amber architectural corner brackets (medium/large)
    if (!m.isTiny) {
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.4, m.rimWidth * 0.95);
      const bw = bodyForm === 2 ? halfW * 0.78 : halfW;
      for (const corner of QUADRANT_CORNERS) {
        const sx = corner[0];
        const sy = corner[1];
        const cxEdge = sy < 0 ? bw : halfW;
        ctx.beginPath();
        ctx.moveTo(sx * (cxEdge - chamfer * 1.25), sy * halfH);
        ctx.lineTo(sx * (cxEdge - chamfer * 0.7), sy * halfH);
        ctx.lineTo(sx * cxEdge, sy * (halfH - chamfer * 0.7));
        ctx.lineTo(sx * cxEdge, sy * (halfH - chamfer * 1.25));
        ctx.stroke();
      }
    }

    // Layered carved celadon-jade inner seal architecture (4 distinct coreStyles)
    const jadeGrad = makeJadeGradient(ctx, -jadeHalfH, jadeHalfH);
    if (coreStyle === 3) {
      // Circular moon-gate bi-jade seal (天圆地方)
      const biOuter = Math.max(2, Math.min(jadeHalfW, jadeHalfH) * 0.94);
      const biInner = Math.max(1.5, Math.min(apertureHalfW, apertureHalfH) * 0.98);
      ctx.beginPath();
      ctx.arc(0, 0, biOuter, 0, Math.PI * 2);
      ctx.fillStyle = jadeGrad;
      ctx.fill();
      ctx.strokeStyle = RGBA_JADE_BRIGHT_92;
      ctx.lineWidth = Math.max(1.1, m.fineStroke * 1.1);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, biInner, 0, Math.PI * 2);
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = m.isTiny ? Math.max(1.5, m.rimWidth * 0.9) : Math.max(1.6, m.rimWidth);
      ctx.stroke();
    } else if (coreStyle === 1) {
      // Octagonal compass medallion + rotated diamond recess
      traceChamferedRect(ctx, 0, 0, jadeHalfW, jadeHalfH, Math.min(jadeHalfW, jadeHalfH) * 0.56);
      ctx.fillStyle = jadeGrad;
      ctx.fill();
      ctx.strokeStyle = RGBA_JADE_BRIGHT_90;
      ctx.lineWidth = Math.max(1.1, m.fineStroke * 1.1);
      ctx.stroke();

      if (!m.isTiny) {
        ctx.strokeStyle = RGBA_CLAN_SEAL_74;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        for (const corner of QUADRANT_CORNERS) {
          const dx = corner[0];
          const dy = corner[1];
          ctx.beginPath();
          ctx.moveTo(dx * apertureHalfW * 0.7, dy * apertureHalfH * 0.7);
          ctx.lineTo(dx * jadeHalfW * 0.85, dy * jadeHalfH * 0.85);
          ctx.stroke();
        }
      }

      traceDiamond(ctx, 0, 0, apertureHalfW * 1.14, apertureHalfH * 1.14);
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = m.isTiny ? Math.max(1.5, m.rimWidth * 0.9) : Math.max(1.6, m.rimWidth);
      ctx.stroke();
    } else if (coreStyle === 2) {
      // Twin-bar imperial seal grid framing a tall vertical calligraphy recess
      traceChamferedRect(ctx, 0, 0, jadeHalfW, jadeHalfH, chamfer * 0.35);
      ctx.fillStyle = jadeGrad;
      ctx.fill();
      ctx.strokeStyle = RGBA_JADE_BRIGHT_90;
      ctx.lineWidth = Math.max(1.1, m.fineStroke * 1.1);
      ctx.stroke();

      if (!m.isTiny) {
        ctx.strokeStyle = RGBA_CLAN_SEAL_78;
        ctx.lineWidth = Math.max(1.15, m.fineStroke);
        ctx.beginPath();
        ctx.moveTo(-jadeHalfW * 0.9, -apertureHalfH * 0.65);
        ctx.lineTo(jadeHalfW * 0.9, -apertureHalfH * 0.65);
        ctx.moveTo(-jadeHalfW * 0.9, apertureHalfH * 0.65);
        ctx.lineTo(jadeHalfW * 0.9, apertureHalfH * 0.65);
        ctx.stroke();
      }

      traceChamferedRect(ctx, 0, 0, apertureHalfW * 0.72, apertureHalfH * 1.24, chamfer * 0.14);
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = m.isTiny ? Math.max(1.5, m.rimWidth * 0.9) : Math.max(1.6, m.rimWidth);
      ctx.stroke();
    } else {
      // Classic concentric square stamp aperture (回)
      traceChamferedRect(ctx, 0, 0, jadeHalfW, jadeHalfH, chamfer * 0.55);
      ctx.fillStyle = jadeGrad;
      ctx.fill();
      ctx.strokeStyle = RGBA_JADE_BRIGHT_90;
      ctx.lineWidth = Math.max(1.1, m.fineStroke * 1.1);
      ctx.stroke();

      if (!m.isTiny) {
        ctx.strokeStyle = RGBA_CLAN_SEAL_72;
        ctx.lineWidth = Math.max(1.1, m.fineStroke);
        ctx.beginPath();
        ctx.moveTo(-halfW * 0.92, 0);
        ctx.lineTo(-jadeHalfW, 0);
        ctx.moveTo(jadeHalfW, 0);
        ctx.lineTo(halfW * 0.92, 0);
        ctx.moveTo(0, -halfH * 0.92);
        ctx.lineTo(0, -jadeHalfH);
        ctx.moveTo(0, jadeHalfH);
        ctx.lineTo(0, halfH * 0.92);
        ctx.stroke();
      }

      traceChamferedRect(ctx, 0, 0, apertureHalfW, apertureHalfH, chamfer * 0.2);
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = m.isTiny ? Math.max(1.5, m.rimWidth * 0.92) : Math.max(1.6, m.rimWidth);
      ctx.stroke();
    }

    // Species-seeded inner seal motif + WuXing mineral inlay
    if (m.isTiny) {
      drawCompactCoreEmblem(
        ctx,
        g.apertureStyle,
        0,
        0,
        Math.min(apertureHalfW, apertureHalfH) * 0.82,
        m.elementColor,
        m,
        false,
      );
    } else {
      drawApertureGlyph(ctx, g.apertureStyle, 0, 0, Math.min(apertureHalfW, apertureHalfH) * 0.66, m.elementColor, PALETTE.amberBright, m);
      if (m.isLarge) {
        drawElementMineralMark(ctx, element, 0, jadeHalfH * 0.8, r * 0.085, m.elementColor, m);
      }
    }
  }

  // Symmetrical flanking hanging jade tablets (悬矩玉符) with 4 structural flankVariants
  drawSealFlankTablet(ctx, g, m, pass, -1, halfW, tabletX, tabletHalfW, tabletHalfH, tabletBob);
  drawSealFlankTablet(ctx, g, m, pass, 1, halfW, tabletX, tabletHalfW, tabletHalfH, tabletBob);

  // Subtle 3rd floating keystone rune below monolith plinth on large portrait (avoids crown collision)
  if (m.isLarge) {
    const botRuneY = Math.min(0.84 * r, (bodyForm === 3 ? halfH + 0.18 * r : halfH + 0.14 * r)) + Math.sin(m.timeSec * 2.4 + g.phase + 1.2) * 0.025 * r;
    drawFloatingRune(
      ctx,
      g.runeStyle,
      0,
      botRuneY,
      r * 0.08,
      m.clanColor,
      PALETTE.amberBright,
      m,
      pass,
      0.9,
    );
  }
}

// ============================================================================
// CLAN 3: ECHO (幽鸣族) — Lunar Chime Frame + Inner Ring + Vertical Spindle
// ============================================================================
function traceEchoOuterFrame(
  ctx: CanvasRenderingContext2D,
  ringForm: StyleIndex4,
  r: number,
  outerR: number,
  startAng: number,
  endAng: number,
  bellDomeY: number,
  bellRimY: number,
  bellHalfW: number,
  ringScaleY: number,
  octW: number,
  octH: number,
  octCh: number,
  octGapX: number,
): void {
  if (ringForm === 0) {
    // Tiered hanging temple-bell arch curving down to flared bronze rim lip
    ctx.beginPath();
    ctx.moveTo(-bellHalfW * 1.12, bellRimY + 0.07 * r);
    ctx.lineTo(-bellHalfW * 0.98, bellRimY - 0.02 * r);
    safeQuadTo(ctx, -bellHalfW * 0.88, -0.34 * ringScaleY * r, -bellHalfW * 0.54, -0.62 * ringScaleY * r);
    safeQuadTo(ctx, 0, bellDomeY - 0.12 * r, bellHalfW * 0.54, -0.62 * ringScaleY * r);
    safeQuadTo(ctx, bellHalfW * 0.88, -0.34 * ringScaleY * r, bellHalfW * 0.98, bellRimY - 0.02 * r);
    ctx.lineTo(bellHalfW * 1.12, bellRimY + 0.07 * r);
  } else if (ringForm === 1) {
    // Twin split crescent gong-arcs (open at both zenith & nadir)
    const splitOffset = 0.04 * r;
    ctx.beginPath();
    ctx.arc(splitOffset, 0, outerR, -0.34 * Math.PI, 0.34 * Math.PI, false);
    ctx.moveTo(-splitOffset + Math.cos(0.66 * Math.PI) * outerR, Math.sin(0.66 * Math.PI) * outerR);
    ctx.arc(-splitOffset, 0, outerR, 0.66 * Math.PI, 1.34 * Math.PI, false);
  } else if (ringForm === 2) {
    // Chamfered architectural octagonal stone-chime frame with open bottom tuning break
    ctx.beginPath();
    ctx.moveTo(-octGapX, octH);
    ctx.lineTo(-octW + octCh, octH);
    ctx.lineTo(-octW, octH - octCh);
    ctx.lineTo(-octW, -octH + octCh);
    ctx.lineTo(-octW + octCh, -octH);
    ctx.lineTo(octW - octCh, -octH);
    ctx.lineTo(octW, -octH + octCh);
    ctx.lineTo(octW, octH - octCh);
    ctx.lineTo(octW - octCh, octH);
    ctx.lineTo(octGapX, octH);
  } else {
    // Classic open-bottom circular lunar chime ring
    ctx.beginPath();
    ctx.arc(0, 0, outerR, startAng, endAng, false);
  }
}

function drawEchoWaveArc(
  ctx: CanvasRenderingContext2D,
  m: RenderMetrics,
  pass: RenderPass,
  baseWaveRadius: number,
  waveSpan: number,
  waveCenterY: number,
  centerAngle: number,
  radiusOffset: number,
  spanScale = 1,
  alphaScale = 1,
): void {
  const rad = Math.max(2, baseWaveRadius + radiusOffset);
  const span = waveSpan * spanScale;
  const clampedAlpha = Number.isFinite(alphaScale) ? Math.max(0, Math.min(1, alphaScale)) : 1;
  const prevAlpha = clampedAlpha < 1 ? safeReadGlobalAlpha(ctx) : null;
  const prevLineCap = safeReadLineCap(ctx);
  if (clampedAlpha < 1) {
    safeMultiplyGlobalAlpha(ctx, clampedAlpha);
  }
  try {
    ctx.beginPath();
    ctx.arc(0, waveCenterY, rad, centerAngle - span, centerAngle + span, false);
    if (pass === 'flash') {
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, m.flash * 0.74);
      ctx.lineWidth = Math.max(1.6, m.rimWidth * 0.92);
    } else if (pass === 'undiscovered') {
      ctx.strokeStyle = m.isTiny ? RGBA_BORDER_STRONG_88 : RGBA_BORDER_STRONG_84;
      ctx.lineWidth = Math.max(1.3, m.fineStroke * 1.1);
    } else {
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.5, m.rimWidth * 0.9);
    }
    safeSetLineCap(ctx, 'round');
    ctx.stroke();
  } finally {
    if (prevLineCap !== null) {
      safeSetLineCap(ctx, prevLineCap);
    }
    if (prevAlpha !== null) {
      safeSetGlobalAlpha(ctx, prevAlpha);
    }
  }
}

function drawEchoClan(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  element: ElementId,
  pass: RenderPass,
): void {
  const r = m.r;
  const ringForm = g.bodyForm;
  const spindleStyle = g.coreStyle;

  const echoFormScaleY = ringForm === 0 ? 1.04 : 1;
  const ringScale = m.isTiny ? 0.87 + (g.aspectX - 0.91) * 0.68 : 0.86 + (g.aspectX - 0.91) * 0.8;
  const ringScaleY = Math.min(1.06, Math.max(0.88, g.aspectY * echoFormScaleY));
  const ringRadialScale =
    ringForm === 3 ? ringScale * (0.96 + (g.aspectY - 0.91) * 0.45) : ringScale;
  const outerR = (m.isTiny ? 0.65 : 0.68) * ringRadialScale * r;
  const outerBand = (m.isTiny ? 0.092 : 0.128) * r;
  const outerRimExtra = m.isTiny ? Math.max(1.4, m.rimWidth * 0.9) : m.rimWidth * 1.35;
  const outerTotalWidth = outerBand + outerRimExtra;

  const innerR =
    (ringForm === 0
      ? m.isTiny ? 0.31 : 0.34
      : ringForm === 1
        ? m.isTiny ? 0.36 : 0.39
        : m.isTiny ? 0.37 : 0.4) *
    ringScale *
    r;
  const innerBand = (m.isTiny ? 0.074 : 0.088) * r;
  const innerBaseY = ringForm === 0 ? -0.07 * ringScaleY * r : -0.015 * ringScaleY * r;

  // Subtle harmonic drift on inner jade ring (compact at <= 40px so concentric moats stay crisp)
  const driftAmp = m.isTiny ? 0.01 : 0.022;
  const innerOffX = Math.cos(m.timeSec * 1.8 + g.phase) * driftAmp * r;
  const innerOffY = innerBaseY + Math.sin(m.timeSec * 2.2 + g.phase) * driftAmp * r;

  // Suspended central vertical spindle bob
  const spindleBob = innerBaseY + Math.sin(m.timeSec * 2.6 + g.phase + 0.8) * (m.isTiny ? 0.02 : 0.038) * r;
  const spindleW = (m.isTiny ? 0.1 : 0.12) * r;
  const spindleH = (m.isTiny ? 0.2 : 0.31) * ringScaleY * r;

  // Crisp open resonant tuning break angles
  const gapHalfAngle = m.isTiny ? 0.22 * Math.PI : 0.15 * Math.PI;
  const startAng = Math.PI * 0.5 + gapHalfAngle;
  const endAng = Math.PI * 2.5 - gapHalfAngle;

  // Bell-arch dimensions for ringForm === 0 (悬钟鸣拱), scaled vertically by clamped g.aspectY
  const bellDomeY = Math.max(m.isTiny ? -0.78 * r : -0.82 * r, -0.74 * ringScaleY * r);
  const bellRimY = Math.min(0.49 * r, 0.44 * ringScaleY * r);
  const bellHalfW = 0.58 * ringScale * r;

  // Octagonal chime-frame vertices for ringForm === 2 (八角悬磬框)
  const octW = 0.72 * ringScale * r;
  const octH = Math.min(m.isTiny ? 0.66 * r : 0.7 * r, 0.64 * ringScaleY * r);
  const octCh = Math.min(octW * 0.45, octH * 0.45, 0.25 * ringScale * r);
  const octGapX = 0.3 * ringScale * r;

  // Delayed translucent echo ghost ring (medium/large full render only)
  if (pass === 'full' && !m.isTiny) {
    const ghostShiftX = Math.sin(m.timeSec * 1.9 + g.phase - 0.55) * 0.055 * r;
    const ghostShiftY = Math.cos(m.timeSec * 1.9 + g.phase - 0.55) * 0.035 * r;
    const prevLineCap = safeReadLineCap(ctx);
    const prevLineJoin = safeReadLineJoin(ctx);
    ctx.translate(ghostShiftX, ghostShiftY);
    try {
      traceEchoOuterFrame(ctx, ringForm, r, outerR, startAng, endAng, bellDomeY, bellRimY, bellHalfW, ringScaleY, octW, octH, octCh, octGapX);
      ctx.strokeStyle = RGBA_CLAN_ECHO_24;
      ctx.lineWidth = Math.max(1.5, outerBand * 0.52);
      safeSetLineCap(ctx, 'round');
      safeSetLineJoin(ctx, 'round');
      ctx.stroke();
    } finally {
      ctx.translate(-ghostShiftX, -ghostShiftY);
      if (prevLineCap !== null) {
        safeSetLineCap(ctx, prevLineCap);
      }
      if (prevLineJoin !== null) {
        safeSetLineJoin(ctx, prevLineJoin);
      }
    }
  }

  // Species tuning crown node atop chime zenith (all 4 crownStyles enabled at compact & full sizes)
  const echoCrownY =
    ringForm === 0
      ? Math.max(m.isTiny ? -0.72 * r : -0.82 * r, bellDomeY - outerTotalWidth * 0.35)
      : ringForm === 1
        ? Math.max(m.isTiny ? -0.68 * r : -0.74 * r, -0.52 * ringScaleY * r)
        : ringForm === 2
          ? Math.max(m.isTiny ? -0.72 * r : -0.78 * r, -octH - outerTotalWidth * 0.32)
          : Math.max(m.isTiny ? -0.72 * r : -0.78 * r, -outerR - outerTotalWidth * 0.36);
  drawCrownMod(
    ctx,
    g.crownStyle,
    0,
    echoCrownY,
    r * (m.isTiny ? 0.165 : ringForm === 1 ? 0.2 : 0.17),
    g.phase,
    m,
    pass,
  );

  // ringForm === 1 flared eave wing-fins (飞檐鸣翼) projecting dramatically from upper/lower gong shoulders
  if (ringForm === 1) {
    for (const side of SIGN_PAIR) {
      const wingReachX = Math.min(0.96 * r, (m.isTiny ? 0.86 : 0.94) * ringScale * r);
      ctx.beginPath();
      ctx.moveTo(side * (outerR * 0.88), -0.34 * ringScaleY * r);
      ctx.lineTo(side * wingReachX, -0.44 * ringScaleY * r);
      ctx.lineTo(side * (wingReachX * 0.93), -0.1 * ringScaleY * r);
      ctx.lineTo(side * (wingReachX * 0.96), 0.22 * ringScaleY * r);
      ctx.lineTo(side * (outerR * 0.84), 0.3 * ringScaleY * r);
      ctx.lineTo(side * (outerR * 0.96), 0.02 * ringScaleY * r);
      ctx.closePath();
      if (pass === 'flash') {
        fillAndStrokeFlash(ctx, m);
      } else if (pass === 'undiscovered') {
        strokeUndiscoveredHull(ctx, m);
      } else {
        ctx.fillStyle = PALETTE.inkMid;
        ctx.fill();
        ctx.strokeStyle = PALETTE.jadeBright;
        ctx.lineWidth = Math.max(1.2, m.isTiny ? m.rimWidth * 0.78 : m.fineStroke * 1.2);
        safeSetLineJoin(ctx, 'round');
        ctx.stroke();
      }
    }
  }

  // Outer chime frame + inner circular celadon-jade resonance ring
  if (pass === 'flash') {
    traceEchoOuterFrame(ctx, ringForm, r, outerR, startAng, endAng, bellDomeY, bellRimY, bellHalfW, ringScaleY, octW, octH, octCh, octGapX);
    ctx.strokeStyle = withAlpha(WARM_IVORY_FLASH, m.flash * 0.78);
    ctx.lineWidth = outerTotalWidth;
    safeSetLineCap(ctx, 'round');
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(innerOffX, innerOffY, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, m.flash * 0.76);
    ctx.lineWidth = innerBand + Math.max(0.8, m.fineStroke * 0.6);
    ctx.stroke();
  } else if (pass === 'undiscovered') {
    traceEchoOuterFrame(ctx, ringForm, r, outerR, startAng, endAng, bellDomeY, bellRimY, bellHalfW, ringScaleY, octW, octH, octCh, octGapX);
    ctx.strokeStyle = PALETTE.borderStrong;
    ctx.lineWidth = outerBand + (m.isTiny ? Math.max(1.4, m.rimWidth * 0.88) : Math.max(1.4, m.rimWidth * 1.1));
    safeSetLineCap(ctx, 'round');
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();

    traceEchoOuterFrame(ctx, ringForm, r, outerR, startAng, endAng, bellDomeY, bellRimY, bellHalfW, ringScaleY, octW, octH, octCh, octGapX);
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = outerBand;
    safeSetLineCap(ctx, 'round');
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();

    // Inner circular lunar ring contour preserved at all LOD sizes so Echo identity reads immediately
    ctx.beginPath();
    ctx.arc(innerOffX, innerOffY, innerR, 0, TWO_PI);
    if (m.isTiny) {
      ctx.strokeStyle = RGBA_BORDER_STRONG_62;
      ctx.lineWidth = Math.max(1.0, innerBand);
      ctx.stroke();
    } else {
      strokeUndiscoveredInnerContour(ctx, m);
    }
  } else {
    // Crisp bright outer halo rim behind dark ink chime frame
    traceEchoOuterFrame(ctx, ringForm, r, outerR, startAng, endAng, bellDomeY, bellRimY, bellHalfW, ringScaleY, octW, octH, octCh, octGapX);
    if (!m.isLarge) {
      ctx.strokeStyle = m.isTiny ? RGBA_CLAN_ECHO_32 : RGBA_CLAN_ECHO_24;
      ctx.lineWidth = outerTotalWidth + (m.isTiny ? 2.0 : 1.8);
      safeSetLineCap(ctx, 'round');
      safeSetLineJoin(ctx, 'round');
      ctx.stroke();
    }
    ctx.strokeStyle = m.isTiny ? RGBA_CLAN_ECHO_92 : RGBA_CLAN_ECHO_86;
    ctx.lineWidth = outerTotalWidth;
    safeSetLineCap(ctx, 'round');
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();

    // Deep sumi-ink chime frame body
    traceEchoOuterFrame(ctx, ringForm, r, outerR, startAng, endAng, bellDomeY, bellRimY, bellHalfW, ringScaleY, octW, octH, octCh, octGapX);
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = outerBand;
    safeSetLineCap(ctx, 'round');
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();

    // Sculptural ink-wash specular highlight along upper chime crest
    if (!m.isTiny) {
      if (ringForm === 3) {
        ctx.beginPath();
        ctx.arc(0, 0, outerR, Math.PI * 1.08, Math.PI * 1.92, false);
        ctx.strokeStyle = RGBA_INK_WASH_88;
        ctx.lineWidth = outerBand * 0.45;
        safeSetLineCap(ctx, 'round');
        ctx.stroke();
      } else if (ringForm === 2) {
        ctx.beginPath();
        ctx.moveTo(-octW + octCh, -octH);
        ctx.lineTo(octW - octCh, -octH);
        ctx.strokeStyle = RGBA_JADE_BRIGHT_72;
        ctx.lineWidth = Math.max(1.2, outerBand * 0.34);
        ctx.stroke();
      } else if (ringForm === 0) {
        // Horizontal bronze bell waist-band chevrons on left & right bell walls
        ctx.strokeStyle = RGBA_JADE_BRIGHT_78;
        ctx.lineWidth = Math.max(1.2, m.fineStroke * 1.15);
        for (const side of SIGN_PAIR) {
          ctx.beginPath();
          ctx.moveTo(side * bellHalfW * 0.74, 0.2 * ringScaleY * r);
          ctx.lineTo(side * bellHalfW * 1.02, 0.2 * ringScaleY * r);
          ctx.stroke();
        }
      }
    }

    // Inner offset carved celadon-jade circular resonance ring (core Echo hallmark across all 4 ringForms)
    ctx.beginPath();
    ctx.arc(innerOffX, innerOffY, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = m.isTiny ? PALETTE.jadeBright : PALETTE.jadeMid;
    ctx.lineWidth = Math.max(1.15, innerBand);
    ctx.stroke();

    // Bright jade specular crescent highlight along top-left of inner ring
    if (!m.isTiny) {
      ctx.beginPath();
      ctx.arc(innerOffX, innerOffY, innerR, Math.PI * 1.02, Math.PI * 1.88, false);
      ctx.strokeStyle = PALETTE.jadeBright;
      ctx.lineWidth = Math.max(1.2, innerBand * 0.56);
      safeSetLineCap(ctx, 'round');
      ctx.stroke();
    }

    // Architectural ornament inlays per ringForm (medium/large)
    if (!m.isTiny) {
      if (ringForm === 2) {
        // Corner acoustic brass rivets on octagonal chime frame
        const rivetX = octW - octCh * 0.45;
        const rivetY = octH - octCh * 0.45;
        for (const corner of QUADRANT_CORNERS) {
          traceDiamond(ctx, corner[0] * rivetX, corner[1] * rivetY, r * 0.048, r * 0.048);
          ctx.fillStyle = PALETTE.jadeBright;
          ctx.fill();
        }
      } else if (ringForm === 3) {
        // Cardinal resonance ticks + crescent moon-horn endcaps flanking bottom break
        ctx.strokeStyle = RGBA_JADE_BRIGHT_84;
        ctx.lineWidth = Math.max(1.2, m.fineStroke);
        for (const ang of ECHO_CARDINAL_TICKS) {
          const r1 = outerR - outerBand * 0.42;
          const r2 = outerR + outerBand * 0.42;
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
          ctx.lineTo(Math.cos(ang) * r2, Math.sin(ang) * r2);
          ctx.stroke();
        }
      }
    }
  }

  // ringForm === 0 suspended lower temple-bell clapper pendulum (悬钟钟舌) in all passes
  if (ringForm === 0) {
    const clapperSwing = Math.sin(m.timeSec * 2.4 + g.phase) * (m.isTiny ? 0.025 : 0.05) * r;
    const clapperTopY = innerOffY + innerR * 0.92;
    const clapperBobY = Math.min(
      m.isTiny ? 0.77 * r : 0.83 * r,
      (m.isTiny ? 0.72 : 0.77) * ringScaleY * r,
    );
    const clapperR = (m.isTiny ? 0.08 : 0.105) * r;

    ctx.beginPath();
    ctx.moveTo(0, clapperTopY);
    ctx.lineTo(clapperSwing, clapperBobY - clapperR * 0.8);
    ctx.strokeStyle =
      pass === 'flash'
        ? withAlpha(WARM_IVORY_FLASH, m.flash * 0.86)
        : pass === 'undiscovered'
          ? RGBA_BORDER_STRONG_90
          : PALETTE.jadeBright;
    ctx.lineWidth = Math.max(1.3, m.fineStroke * 1.2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(clapperSwing, clapperBobY, Math.max(1.4, clapperR), 0, Math.PI * 2);
    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
    } else if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
    } else {
      ctx.fillStyle = PALETTE.inkMid;
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.2, m.rimWidth * 0.82);
      ctx.stroke();
      traceDiamond(ctx, clapperSwing, clapperBobY, clapperR * 0.46, clapperR * 0.46);
      ctx.fillStyle = PALETTE.amberBright;
      ctx.fill();
    }
  }

  // ringForm === 3 twin crescent horn terminal caps flanking the bottom tuning break (all passes, !isTiny)
  if (ringForm === 3 && !m.isTiny) {
    for (let i = 0; i < 2; i++) {
      const endAngle = i === 0 ? startAng : endAng;
      const ex = Math.cos(endAngle) * outerR;
      const ey = Math.sin(endAngle) * outerR;
      traceDiamond(ctx, ex, ey, r * 0.068, r * 0.085);
      if (pass === 'flash') {
        fillAndStrokeFlash(ctx, m);
      } else if (pass === 'undiscovered') {
        strokeUndiscoveredHull(ctx, m);
      } else {
        ctx.fillStyle = PALETTE.jadeMid;
        ctx.fill();
        ctx.strokeStyle = PALETTE.jadeBright;
        ctx.lineWidth = Math.max(1.0, m.fineStroke);
        ctx.stroke();
      }
    }
  }

  // Suspended central vertical spindle core (4 distinct spindleStyles across all passes)
  if (spindleStyle === 1) {
    // Forked two-tine tuning-prong (双叉音叉)
    const fw = spindleW * 1.15;
    const fh = spindleH * 0.96;
    const prongW = fw * 0.34;
    ctx.beginPath();
    ctx.moveTo(-fw, spindleBob - fh);
    ctx.lineTo(-fw + prongW, spindleBob - fh);
    ctx.lineTo(-fw + prongW, spindleBob - fh * 0.08);
    ctx.lineTo(fw - prongW, spindleBob - fh * 0.08);
    ctx.lineTo(fw - prongW, spindleBob - fh);
    ctx.lineTo(fw, spindleBob - fh);
    ctx.lineTo(fw, spindleBob + fh * 0.14);
    ctx.lineTo(fw * 0.3, spindleBob + fh * 0.32);
    ctx.lineTo(fw * 0.24, spindleBob + fh);
    ctx.lineTo(-fw * 0.24, spindleBob + fh);
    ctx.lineTo(-fw * 0.3, spindleBob + fh * 0.32);
    ctx.lineTo(-fw, spindleBob + fh * 0.14);
    ctx.closePath();
    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
    } else if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
    } else {
      ctx.fillStyle = PALETTE.inkMid;
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.15, m.isTiny ? m.rimWidth * 0.72 : m.rimWidth * 0.86);
      safeSetLineJoin(ctx, 'round');
      ctx.stroke();
      // Suspended harmonic jewel between the two tuning tines
      if (m.isTiny) {
        drawCompactCoreEmblem(ctx, g.apertureStyle, 0, spindleBob - fh * 0.42, Math.min(fw * 0.72, fh * 0.45), m.elementColor, m, false);
      } else {
        traceDiamond(ctx, 0, spindleBob - fh * 0.56, fw * 0.34, fh * 0.28);
        ctx.fillStyle = m.elementColor;
        ctx.fill();
      }
    }
  } else if (spindleStyle === 2) {
    // Faceted hexagonal lantern-prism with top/bottom bronze finial caps (六棱灯柱)
    const pw = spindleW * 1.28;
    const ph = spindleH * 0.86;
    traceHexagon(ctx, 0, spindleBob, pw, ph);
    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
    } else if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
    } else {
      ctx.fillStyle = PALETTE.inkMid;
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.15, m.isTiny ? m.rimWidth * 0.74 : m.rimWidth * 0.9);
      ctx.stroke();
      if (m.isTiny) {
        drawCompactCoreEmblem(ctx, g.apertureStyle, 0, spindleBob, Math.min(pw * 0.78, ph * 0.62), m.elementColor, m, false);
      } else {
        drawApertureGlyph(ctx, g.apertureStyle, 0, spindleBob, pw * 0.76, m.elementColor, PALETTE.jadeBright, m);
      }
    }
    if (!m.isTiny) {
      for (const capSign of SIGN_PAIR) {
        const capY = spindleBob + capSign * (ph + r * 0.032);
        traceChamferedRect(ctx, 0, capY, pw * 0.62, r * 0.028, r * 0.01);
        if (pass === 'flash') {
          fillAndStrokeFlash(ctx, m);
        } else if (pass === 'undiscovered') {
          strokeUndiscoveredHull(ctx, m);
        } else {
          ctx.fillStyle = PALETTE.jadeBright;
          ctx.fill();
        }
      }
    }
  } else if (spindleStyle === 3) {
    // Twin stacked resonance beads along a central vertical acoustic axis (双联共鸣珠)
    const topBeadY = spindleBob - spindleH * 0.44;
    const botBeadY = spindleBob + spindleH * 0.38;
    const topBeadR = Math.max(1.4, spindleW * 0.74);
    const botBeadR = Math.max(1.7, spindleW * 0.98);

    ctx.beginPath();
    ctx.moveTo(0, topBeadY - topBeadR);
    ctx.lineTo(0, botBeadY + botBeadR);
    ctx.strokeStyle =
      pass === 'flash'
        ? withAlpha(WARM_IVORY_FLASH, m.flash * 0.85)
        : pass === 'undiscovered'
          ? RGBA_BORDER_STRONG_85
          : PALETTE.jadeBright;
    ctx.lineWidth = Math.max(1.1, m.fineStroke);
    ctx.stroke();

    for (let i = 0; i < 2; i++) {
      const isLower = i === 1;
      const by = isLower ? botBeadY : topBeadY;
      const br = isLower ? botBeadR : topBeadR;
      ctx.beginPath();
      ctx.arc(0, by, br, 0, Math.PI * 2);
      if (pass === 'flash') {
        fillAndStrokeFlash(ctx, m);
      } else if (pass === 'undiscovered') {
        strokeUndiscoveredHull(ctx, m);
      } else {
        ctx.fillStyle = isLower ? PALETTE.inkMid : PALETTE.jadeDark;
        ctx.fill();
        ctx.strokeStyle = isLower ? m.clanColor : PALETTE.jadeBright;
        ctx.lineWidth = Math.max(1.1, m.isTiny ? m.rimWidth * 0.7 : m.fineStroke * 1.15);
        ctx.stroke();
        if (isLower) {
          if (m.isTiny) {
            drawCompactCoreEmblem(ctx, g.apertureStyle, 0, by, br * 0.72, m.elementColor, m, false);
          } else {
            traceDiamond(ctx, 0, by, br * 0.54, br * 0.54);
            ctx.fillStyle = m.elementColor;
            ctx.fill();
          }
        }
      }
    }
  } else {
    // Slender vertical harmonic needle + crossbar tick (细弦音针)
    const nw = spindleW * 0.8;
    const nh = spindleH * 1.06;
    traceDiamond(ctx, 0, spindleBob, nw, nh);
    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
    } else if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
    } else {
      ctx.fillStyle = PALETTE.inkMid;
      ctx.fill();
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.15, m.isTiny ? m.rimWidth * 0.74 : m.rimWidth * 0.9);
      ctx.stroke();

      if (m.isTiny) {
        drawCompactCoreEmblem(ctx, g.apertureStyle, 0, spindleBob, Math.min(nw * 0.95, nh * 0.48), m.elementColor, m, false);
      } else {
        drawApertureGlyph(ctx, g.apertureStyle, 0, spindleBob, nw * 1.05, m.elementColor, PALETTE.jadeBright, m);
      }
    }
    if (!m.isTiny) {
      ctx.beginPath();
      ctx.moveTo(-nw * 1.65, spindleBob);
      ctx.lineTo(nw * 1.65, spindleBob);
      ctx.strokeStyle =
        pass === 'flash'
          ? withAlpha(WARM_IVORY_FLASH, m.flash * 0.85)
          : pass === 'undiscovered'
            ? RGBA_BORDER_STRONG_82
            : RGBA_JADE_BRIGHT_88;
      ctx.lineWidth = Math.max(1.1, m.fineStroke);
      ctx.stroke();
    }
  }

  if (pass === 'full' && m.isLarge) {
    drawElementMineralMark(ctx, element, 0, innerOffY - innerR * 0.62, r * 0.08, m.elementColor, m);
  }

  // Floating curved sound-wave glyphs + 4 distinct acoustic flankVariants (enabled at compact & full sizes)
  const baseWaveRadius =
    ringForm === 0
      ? Math.min(0.74 * r, bellHalfW + outerTotalWidth * 0.45 + r * 0.075)
      : ringForm === 1
        ? Math.min(m.isTiny ? 0.83 * r : 0.95 * r, outerR + outerTotalWidth * 0.5 + r * (m.isTiny ? 0.1 : 0.14))
        : Math.min(m.isTiny ? 0.83 * r : 0.92 * r, outerR + outerTotalWidth * 0.5 + r * (m.isTiny ? 0.1 : 0.115));
  const wavePulse = Math.sin(m.timeSec * 2.8 + g.phase) * 0.02 * r;
  const waveSpan =
    ringForm === 0
      ? m.isTiny ? 0.13 * Math.PI : 0.12 * Math.PI
      : m.isTiny ? 0.17 * Math.PI : 0.16 * Math.PI;
  const waveCenterY = ringForm === 0 ? -0.02 * r : 0;

  drawEchoWaveArc(ctx, m, pass, baseWaveRadius, waveSpan, waveCenterY, 0, wavePulse);
  drawEchoWaveArc(ctx, m, pass, baseWaveRadius, waveSpan, waveCenterY, Math.PI, -wavePulse);

  if (g.flankVariant === 0) {
    // Twin concentric double-layer ripple waves (双层声浪弧)
    const maxOuterR = m.isTiny ? 0.89 * r : 0.97 * r;
    const secondOff = Math.max(0.045 * r, Math.min(maxOuterR - baseWaveRadius, 0.08 * r));
    const cappedPosOff = Math.min(maxOuterR - baseWaveRadius, wavePulse + secondOff);
    const cappedNegOff = Math.min(maxOuterR - baseWaveRadius, -wavePulse + secondOff);
    drawEchoWaveArc(ctx, m, pass, baseWaveRadius, waveSpan, waveCenterY, 0, cappedPosOff, 0.72, 0.76);
    drawEchoWaveArc(ctx, m, pass, baseWaveRadius, waveSpan, waveCenterY, Math.PI, cappedNegOff, 0.72, 0.76);
  } else if (g.flankVariant === 1) {
    // Drum-stud resonance brackets: bold diamond studs terminating wave tips (鼓钉共鸣括弧)
    const studR = r * (m.isTiny ? 0.068 : 0.058);
    const maxStudRad = m.isTiny ? 0.84 * r : 0.95 * r;
    for (const baseAng of ECHO_WAVE_ANGLES) {
      const rad = Math.min(maxStudRad, baseWaveRadius + (baseAng === 0 ? wavePulse : -wavePulse));
      for (const tipSign of SIGN_PAIR) {
        const ang = baseAng + tipSign * waveSpan;
        const sx = Math.cos(ang) * rad;
        const sy = waveCenterY + Math.sin(ang) * rad;
        traceDiamond(ctx, sx, sy, studR, studR);
        if (pass === 'flash') {
          fillAndStrokeFlash(ctx, m);
        } else if (pass === 'undiscovered') {
          strokeUndiscoveredHull(ctx, m);
        } else {
          ctx.fillStyle = m.isTiny ? m.elementColor : PALETTE.amberBright;
          ctx.fill();
          ctx.strokeStyle = PALETTE.inkDeep;
          ctx.lineWidth = Math.max(1.0, m.fineStroke);
          ctx.stroke();
        }
      }
    }
  } else if (g.flankVariant === 2) {
    // Hanging vertical wind-chime bar pendants suspended beneath wave flanks (悬垂风铃片)
    const pendBob = Math.sin(m.timeSec * 2.5 + g.phase) * 0.03 * r;
    for (const side of SIGN_PAIR) {
      const px = side * Math.min(m.isTiny ? 0.82 * r : 0.86 * r, baseWaveRadius * 0.94);
      const py = Math.min(m.isTiny ? 0.52 * r : 0.56 * r, 0.44 * ringScaleY * r) + side * pendBob;
      ctx.beginPath();
      ctx.moveTo(px, py - 0.14 * r);
      ctx.lineTo(px + 0.055 * r, py - 0.06 * r);
      ctx.lineTo(px + 0.045 * r, py + 0.15 * r);
      ctx.lineTo(px, py + 0.2 * r);
      ctx.lineTo(px - 0.045 * r, py + 0.15 * r);
      ctx.lineTo(px - 0.055 * r, py - 0.06 * r);
      ctx.closePath();
      if (pass === 'flash') {
        fillAndStrokeFlash(ctx, m);
      } else if (pass === 'undiscovered') {
        strokeUndiscoveredHull(ctx, m);
      } else {
        ctx.fillStyle = PALETTE.jadeMid;
        ctx.fill();
        ctx.strokeStyle = m.isTiny ? m.elementColor : m.clanColor;
        ctx.lineWidth = Math.max(1.1, m.fineStroke);
        ctx.stroke();
      }
    }
  } else {
    // Lute bridge resonance arcs spanning upper/lower lateral flanks (琴码弧翼)
    const prevLineCap = safeReadLineCap(ctx);
    try {
      safeSetLineCap(ctx, 'round');
      ctx.lineWidth = Math.max(1.35, m.fineStroke * 1.2);
      ctx.strokeStyle =
        pass === 'flash'
          ? withAlpha(WARM_IVORY_FLASH, m.flash * 0.85)
          : pass === 'undiscovered'
            ? RGBA_BORDER_STRONG_86
            : m.isTiny
              ? m.elementColor
              : PALETTE.jadeBright;
      const bx = Math.min(m.isTiny ? 0.89 * r : 0.95 * r, baseWaveRadius * 1.02);
      for (const side of SIGN_PAIR) {
        ctx.beginPath();
        ctx.moveTo(side * (bx * 0.68), -0.56 * ringScaleY * r);
        safeQuadTo(ctx, side * bx, -0.34 * ringScaleY * r, side * (bx * 0.92), -0.14 * ringScaleY * r);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(side * (bx * 0.68), 0.54 * ringScaleY * r);
        safeQuadTo(ctx, side * bx, 0.32 * ringScaleY * r, side * (bx * 0.92), 0.14 * ringScaleY * r);
        ctx.stroke();
      }
    } finally {
      if (prevLineCap !== null) {
        safeSetLineCap(ctx, prevLineCap);
      }
    }
  }

  // Floating chime bar rune (rendered at compact & medium/large sizes so runeStyle differentiates all species)
  const chimeAngle =
    g.flankVariant === 0
      ? -Math.PI * 0.24
      : g.flankVariant === 1
        ? Math.PI * 0.24
        : g.flankVariant === 2
          ? -Math.PI * 0.32
          : -Math.PI * 0.18;
  const chimeOrbit =
    (m.isTiny ? (ringForm === 0 ? 0.68 : 0.72) : ringForm === 0 ? 0.78 : SPRITE_NORMALIZED.runeOrbitRadius) *
    r;
  const cxRune = Math.cos(chimeAngle) * chimeOrbit;
  const cyRune = Math.max(
    -0.82 * r,
    Math.min(0.82 * r, Math.sin(chimeAngle) * chimeOrbit * ringScaleY + Math.sin(m.timeSec * 2.5 + g.phase) * 0.032 * r),
  );
  drawFloatingRune(
    ctx,
    g.runeStyle,
    cxRune,
    cyRune,
    r * (m.isTiny ? 0.125 : 0.092),
    m.isTiny ? m.elementColor : m.clanColor,
    PALETTE.jadeBright,
    m,
    pass,
    0.92,
  );
  if (m.isLarge) {
    const mirrorAngle = Math.PI - chimeAngle;
    const mirrorCyRune = Math.max(
      -0.82 * r,
      Math.min(0.82 * r, Math.sin(mirrorAngle) * chimeOrbit * ringScaleY - Math.sin(m.timeSec * 2.5 + g.phase) * 0.032 * r),
    );
    drawFloatingRune(
      ctx,
      ((g.runeStyle + 1) % 4) as StyleIndex4,
      Math.cos(mirrorAngle) * chimeOrbit,
      mirrorCyRune,
      r * 0.082,
      PALETTE.jadeBright,
      m.elementColor,
      m,
      pass,
      0.85,
    );
  }
}

// ============================================================================
// CLAN 4: EMBER (残薪族) — Tri-Spire Brazier + Diamond Hearth + Rising Sparks
// ============================================================================
function traceEmberBrazierVessel(
  ctx: CanvasRenderingContext2D,
  coreStyle: StyleIndex4,
  ax: number,
  r: number,
  brazierTopY: number,
  brazierBotY: number,
  isTiny = false,
): void {
  if (coreStyle === 1) {
    // Three-legged bronze tripod ding cauldron with flared ears (三足铜鼎)
    const legBotY = Math.min(isTiny ? 0.76 * r : 0.86 * r, brazierBotY + 0.08 * r);
    ctx.beginPath();
    ctx.moveTo(-0.72 * ax * r, brazierTopY - 0.06 * r);
    ctx.lineTo(-0.58 * ax * r, brazierTopY + 0.03 * r);
    ctx.lineTo(0.58 * ax * r, brazierTopY + 0.03 * r);
    ctx.lineTo(0.72 * ax * r, brazierTopY - 0.06 * r);
    ctx.lineTo(0.62 * ax * r, brazierBotY - 0.06 * r);
    ctx.lineTo(0.52 * ax * r, legBotY);
    ctx.lineTo(0.36 * ax * r, legBotY);
    ctx.lineTo(0.3 * ax * r, brazierBotY - 0.02 * r);
    ctx.lineTo(-0.3 * ax * r, brazierBotY - 0.02 * r);
    ctx.lineTo(-0.36 * ax * r, legBotY);
    ctx.lineTo(-0.52 * ax * r, legBotY);
    ctx.lineTo(-0.62 * ax * r, brazierBotY - 0.06 * r);
    ctx.closePath();
  } else if (coreStyle === 2) {
    // Curved concave moon-boat censer pedestal (弯月香舟)
    ctx.beginPath();
    ctx.moveTo(-0.76 * ax * r, brazierTopY - 0.06 * r);
    safeQuadTo(ctx, 0, brazierTopY + 0.1 * r, 0.76 * ax * r, brazierTopY - 0.06 * r);
    safeQuadTo(ctx, 0.46 * ax * r, brazierBotY + 0.06 * r, 0, brazierBotY + 0.02 * r);
    safeQuadTo(ctx, -0.46 * ax * r, brazierBotY + 0.06 * r, -0.76 * ax * r, brazierTopY - 0.06 * r);
    ctx.closePath();
  } else if (coreStyle === 3) {
    // Double-stepped heavy altar plinth (阶坛重座)
    const midY = (brazierTopY + brazierBotY) * 0.5;
    const plinthFootY = brazierBotY + (isTiny ? 0.03 : 0.04) * r;
    ctx.beginPath();
    ctx.moveTo(-0.58 * ax * r, brazierTopY - 0.03 * r);
    ctx.lineTo(0.58 * ax * r, brazierTopY - 0.03 * r);
    ctx.lineTo(0.54 * ax * r, midY);
    ctx.lineTo(0.74 * ax * r, midY);
    ctx.lineTo(0.7 * ax * r, brazierBotY);
    ctx.lineTo(0.44 * ax * r, plinthFootY);
    ctx.lineTo(-0.44 * ax * r, plinthFootY);
    ctx.lineTo(-0.7 * ax * r, brazierBotY);
    ctx.lineTo(-0.74 * ax * r, midY);
    ctx.lineTo(-0.54 * ax * r, midY);
    ctx.closePath();
  } else {
    // Classic flat carved trapeze brazier pedestal (平鼎底座)
    ctx.beginPath();
    ctx.moveTo(-0.7 * ax * r, brazierTopY - 0.04 * r);
    ctx.lineTo(-0.54 * ax * r, brazierTopY + 0.04 * r);
    ctx.lineTo(0.54 * ax * r, brazierTopY + 0.04 * r);
    ctx.lineTo(0.7 * ax * r, brazierTopY - 0.04 * r);
    ctx.lineTo(0.59 * ax * r, brazierBotY - 0.05 * r);
    ctx.lineTo(0.42 * ax * r, brazierBotY);
    ctx.lineTo(-0.42 * ax * r, brazierBotY);
    ctx.lineTo(-0.59 * ax * r, brazierBotY - 0.05 * r);
    ctx.closePath();
  }
}

function traceEmberSpireCrown(
  ctx: CanvasRenderingContext2D,
  bodyForm: StyleIndex4,
  ax: number,
  ay: number,
  r: number,
  peakY: number,
  crownLift: number,
  isTiny: boolean,
): void {
  const apexY = peakY + crownLift;
  // Subpixel (~0.3px) top-crest bevel on compact portraits prevents Canvas2D miter-limit spikes from kissing y=0 while preserving miter joins.
  const apexCap = isTiny ? 0.025 * r : 0;
  if (bodyForm === 0) {
    // Wide curved tri-flame crown with sweeping flared flame wings (阔翼三峰焰)
    const sideX = Math.min(0.88 * r, 0.8 * ax * r);
    const sideY = -0.34 * ay * r + crownLift;
    const wingCap = isTiny ? 0.02 * r : 0;
    ctx.beginPath();
    if (isTiny) {
      ctx.moveTo(-apexCap, apexY);
      ctx.lineTo(apexCap, apexY);
    } else {
      ctx.moveTo(0, apexY);
    }
    safeQuadTo(ctx, 0.18 * ax * r, -0.34 * ay * r + crownLift, 0.28 * ax * r, -0.14 * ay * r + crownLift);
    if (isTiny) {
      safeQuadTo(ctx, 0.56 * ax * r, -0.26 * ay * r + crownLift, sideX - wingCap, sideY - wingCap);
      ctx.lineTo(sideX, sideY + wingCap);
    } else {
      safeQuadTo(ctx, 0.56 * ax * r, -0.26 * ay * r + crownLift, sideX, sideY);
    }
    safeQuadTo(ctx, 0.68 * ax * r, 0.08 * ay * r + crownLift, 0.44 * ax * r, 0.2 * ay * r + crownLift);
    ctx.lineTo(0, 0.26 * ay * r + crownLift);
    ctx.lineTo(-0.44 * ax * r, 0.2 * ay * r + crownLift);
    if (isTiny) {
      safeQuadTo(ctx, -0.68 * ax * r, 0.08 * ay * r + crownLift, -sideX, sideY + wingCap);
      ctx.lineTo(-sideX + wingCap, sideY - wingCap);
    } else {
      safeQuadTo(ctx, -0.68 * ax * r, 0.08 * ay * r + crownLift, -sideX, sideY);
    }
    safeQuadTo(ctx, -0.56 * ax * r, -0.26 * ay * r + crownLift, -0.28 * ax * r, -0.14 * ay * r + crownLift);
    safeQuadTo(ctx, -0.18 * ax * r, -0.34 * ay * r + crownLift, isTiny ? -apexCap : 0, apexY);
    ctx.closePath();
  } else if (bodyForm === 1) {
    // Tall narrow stepped lantern-pagoda tri-spire (高塔灯峰)
    ctx.beginPath();
    if (isTiny) {
      ctx.moveTo(-apexCap, apexY);
      ctx.lineTo(apexCap, apexY);
    } else {
      ctx.moveTo(0, apexY);
    }
    ctx.lineTo(0.16 * ax * r, -0.48 * ay * r + crownLift);
    ctx.lineTo(0.32 * ax * r, -0.44 * ay * r + crownLift);
    ctx.lineTo(0.24 * ax * r, -0.22 * ay * r + crownLift);
    ctx.lineTo(0.54 * ax * r, -0.26 * ay * r + crownLift);
    ctx.lineTo(0.44 * ax * r, 0.16 * ay * r + crownLift);
    ctx.lineTo(0.2 * ax * r, 0.22 * ay * r + crownLift);
    ctx.lineTo(0, 0.27 * ay * r + crownLift);
    ctx.lineTo(-0.2 * ax * r, 0.22 * ay * r + crownLift);
    ctx.lineTo(-0.44 * ax * r, 0.16 * ay * r + crownLift);
    ctx.lineTo(-0.54 * ax * r, -0.26 * ay * r + crownLift);
    ctx.lineTo(-0.24 * ax * r, -0.22 * ay * r + crownLift);
    ctx.lineTo(-0.32 * ax * r, -0.44 * ay * r + crownLift);
    ctx.lineTo(-0.16 * ax * r, -0.48 * ay * r + crownLift);
    ctx.closePath();
  } else if (bodyForm === 2) {
    // Twin-horn forked trident flame spire (双角分叉炬)
    const hornX = Math.min(0.76 * r, 0.68 * ax * r);
    const hornY = Math.max(isTiny ? -0.62 * r : -0.76 * r, -0.62 * ay * r) + crownLift;
    const hornCap = isTiny ? 0.02 * r : 0;
    ctx.beginPath();
    if (isTiny) {
      ctx.moveTo(-apexCap, apexY);
      ctx.lineTo(apexCap, apexY);
    } else {
      ctx.moveTo(0, apexY);
    }
    ctx.lineTo(0.18 * ax * r, -0.24 * ay * r + crownLift);
    ctx.lineTo(0.36 * ax * r, -0.26 * ay * r + crownLift);
    if (isTiny) {
      ctx.lineTo(hornX - hornCap, hornY);
      ctx.lineTo(hornX + hornCap, hornY);
    } else {
      ctx.lineTo(hornX, hornY);
    }
    ctx.lineTo(0.58 * ax * r, 0.14 * ay * r + crownLift);
    ctx.lineTo(0.26 * ax * r, 0.22 * ay * r + crownLift);
    ctx.lineTo(0, 0.26 * ay * r + crownLift);
    ctx.lineTo(-0.26 * ax * r, 0.22 * ay * r + crownLift);
    ctx.lineTo(-0.58 * ax * r, 0.14 * ay * r + crownLift);
    if (isTiny) {
      ctx.lineTo(-hornX - hornCap, hornY);
      ctx.lineTo(-hornX + hornCap, hornY);
    } else {
      ctx.lineTo(-hornX, hornY);
    }
    ctx.lineTo(-0.36 * ax * r, -0.26 * ay * r + crownLift);
    ctx.lineTo(-0.18 * ax * r, -0.24 * ay * r + crownLift);
    ctx.closePath();
  } else {
    // Classic faceted tri-spire body (飞翼香炉冠 — detached wing-fins drawn alongside)
    ctx.beginPath();
    if (isTiny) {
      ctx.moveTo(-apexCap, apexY);
      ctx.lineTo(apexCap, apexY);
    } else {
      ctx.moveTo(0, apexY);
    }
    ctx.lineTo(0.22 * ax * r, -0.18 * ay * r + crownLift);
    ctx.lineTo(0.62 * ax * r, -0.32 * ay * r + crownLift);
    ctx.lineTo(0.46 * ax * r, 0.18 * ay * r + crownLift);
    ctx.lineTo(0.22 * ax * r, 0.22 * ay * r + crownLift);
    ctx.lineTo(0, 0.25 * ay * r + crownLift);
    ctx.lineTo(-0.22 * ax * r, 0.22 * ay * r + crownLift);
    ctx.lineTo(-0.46 * ax * r, 0.18 * ay * r + crownLift);
    ctx.lineTo(-0.62 * ax * r, -0.32 * ay * r + crownLift);
    ctx.lineTo(-0.22 * ax * r, -0.18 * ay * r + crownLift);
    ctx.closePath();
  }
}

function traceEmberLocalHearth(
  ctx: CanvasRenderingContext2D,
  coreStyle: StyleIndex4,
  hearthW: number,
  hearthH: number,
): void {
  if (coreStyle === 1) {
    // Elongated 6-vertex vertical crystal hearth
    ctx.beginPath();
    ctx.moveTo(0, -hearthH * 1.16);
    ctx.lineTo(hearthW * 0.72, -hearthH * 0.42);
    ctx.lineTo(hearthW * 0.72, hearthH * 0.42);
    ctx.lineTo(0, hearthH * 1.12);
    ctx.lineTo(-hearthW * 0.72, hearthH * 0.42);
    ctx.lineTo(-hearthW * 0.72, -hearthH * 0.42);
    ctx.closePath();
  } else if (coreStyle === 2) {
    traceHexagon(ctx, 0, 0, hearthW * 0.96, hearthH * 0.96);
  } else if (coreStyle === 3) {
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1.5, Math.min(hearthW, hearthH) * 0.94), 0, Math.PI * 2);
  } else {
    traceDiamond(ctx, 0, 0, hearthW, hearthH);
  }
}

function drawEmberSpark(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  pass: RenderPass,
  baseX: number,
  baseY: number,
  phaseOffset: number,
  sizeFactor: number,
  style: StyleIndex4,
  primaryColor?: string,
): void {
  const r = m.r;
  let sx = baseX;
  let sy = baseY;
  let alpha = 1;

  if (m.isTiny) {
    // Keep tiny sparks perpetually bold with gentle bobbing
    sy += Math.sin(m.timeSec * 2.4 + g.phase + phaseOffset * Math.PI * 2) * 0.04 * r;
  } else {
    // Smooth cyclic ascent with soft fade at top/bottom bounds; bright at t=0
    const baseCycle = ((m.timeSec * 0.38) % 1 + 1) % 1;
    const cycle = (baseCycle + phaseOffset) % 1;
    sy -= (cycle - 0.5) * 0.16 * r;
    sx += Math.sin(cycle * Math.PI * 2 + g.phase) * 0.024 * r;
    alpha = 0.32 + 0.68 * Math.sin(cycle * Math.PI);
  }

  drawFloatingRune(
    ctx,
    style,
    sx,
    sy,
    r * sizeFactor,
    primaryColor !== undefined ? primaryColor : m.clanColor,
    PALETTE.amberBright,
    m,
    pass,
    alpha,
  );
}

function drawEmberClan(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  element: ElementId,
  pass: RenderPass,
): void {
  const r = m.r;
  const bodyForm = g.bodyForm;
  const coreStyle = g.coreStyle;
  // Deliberate vertical/horizontal silhouette shift per bodyForm while preserving 3-peak crown + brazier
  const formScaleX =
    bodyForm === 0 ? 1.06 : bodyForm === 1 ? 0.86 : bodyForm === 2 ? 0.98 : 0.94;
  const formScaleY =
    bodyForm === 0 ? 0.94 : bodyForm === 1 ? 1.06 : bodyForm === 2 ? 1.02 : 0.98;
  const ax = Math.min(1.06, g.aspectX * formScaleX);
  const ay = Math.min(1.06, g.aspectY * formScaleY);

  // Carved horizontal ink brazier base (4 distinct vessel architectures via coreStyle)
  const brazierTopY = 0.52 * ay * r;
  const brazierBotY = Math.min(m.isTiny ? 0.72 * r : 0.8 * r, 0.74 * ay * r);

  // Three-pointed upward obsidian spire crown (4 distinct bodyForm silhouettes)
  const rawCenterPeakY =
    bodyForm === 1 ? -0.84 : bodyForm === 2 ? -0.78 : bodyForm === 0 ? -0.72 : -0.76;
  // Clamp extreme top spire apex on compact portraits so >= 1.5px top margin remains inside [cy - r, cy + r] with zero y=0 kiss.
  const peakY = Math.max((m.isTiny ? -0.78 : -0.86) * r, rawCenterPeakY * ay * r);
  const crownLift = -0.02 * r + Math.sin(m.timeSec * 2.4 + g.phase) * 0.02 * r;

  // Carved inner hearth dimensions & shape (4 distinct coreStyles)
  const hearthY = -0.04 * ay * r + crownLift;
  const hearthW = 0.24 * ax * r;
  const hearthH = 0.27 * ay * r;

  // Species crown variation: projects cleanly & visibly across all 4 crownStyles at compact & full sizes
  if (g.crownStyle === 3) {
    const zenithBaseY =
      Math.max(m.isTiny ? -0.64 * r : -0.82 * r, peakY + (m.isTiny ? 0.1 : 0.02) * r) + crownLift;
    drawCrownMod(ctx, 3, 0, zenithBaseY, r * (m.isTiny ? 0.12 : 0.135), g.phase, m, pass);
  } else {
    const rawCollarY =
      (g.crownStyle === 1 ? -0.56 : g.crownStyle === 2 ? -0.46 : -0.48) * ay * r;
    const collarY = (m.isTiny ? Math.max(-0.56 * r, rawCollarY) : rawCollarY) + crownLift;
    drawCrownMod(ctx, g.crownStyle, 0, collarY, r * (m.isTiny ? 0.2 : 0.23), g.phase, m, pass);
  }

  // bodyForm === 3 detached hovering censer wing-fins (飞翼香炉冠) in all passes
  if (bodyForm === 3) {
    ctx.save();
    try {
      for (const side of SIGN_PAIR) {
        const innerX = side * Math.min(0.74 * r, 0.68 * ax * r);
        const outerX = side * Math.min(m.isTiny ? 0.9 * r : 0.95 * r, 0.9 * ax * r);
        ctx.beginPath();
        ctx.moveTo(innerX, -0.06 * ay * r + crownLift);
        ctx.lineTo(outerX, -0.34 * ay * r + crownLift);
        ctx.lineTo(side * Math.min(m.isTiny ? 0.88 * r : 0.92 * r, 0.84 * ax * r), 0.14 * ay * r + crownLift);
        ctx.lineTo(innerX, 0.22 * ay * r + crownLift);
        ctx.closePath();
        if (pass === 'flash') {
          fillAndStrokeFlash(ctx, m);
        } else if (pass === 'undiscovered') {
          strokeUndiscoveredHull(ctx, m);
        } else {
          ctx.fillStyle = PALETTE.inkMid;
          ctx.fill();
          ctx.strokeStyle = m.clanColor;
          ctx.lineWidth = Math.max(1.15, m.isTiny ? m.rimWidth * 0.76 : m.fineStroke * 1.15);
          safeSetLineJoin(ctx, 'round');
          ctx.stroke();
        }
      }
    } finally {
      ctx.restore();
    }
  }

  // Flanking ember appendages per flankVariant (enabled at compact & medium/large, rendered in all passes)
  if (g.flankVariant === 1) {
    // Outward-pointing angular bronze brazier ear-spurs (鼎耳侧突)
    // Cap acute ear-tip miter spikes on compact portraits while preserving angular miter lineJoin.
    const clampEarMiter = m.isTiny && pass !== 'undiscovered';
    const prevEarMiter = clampEarMiter ? safeReadMiterLimit(ctx) : null;
    if (clampEarMiter) {
      safeSetMiterLimit(ctx, 2.5);
    }
    try {
      for (const side of SIGN_PAIR) {
        const earBaseX = side * Math.min(0.7 * r, 0.66 * ax * r);
        const earTipX = side * Math.min(m.isTiny ? 0.9 * r : 0.92 * r, 0.86 * ax * r);
        ctx.beginPath();
        ctx.moveTo(earBaseX, brazierTopY - 0.04 * r);
        ctx.lineTo(earTipX, brazierTopY - 0.14 * r);
        ctx.lineTo(earBaseX * 0.96, Math.min(0.84 * r, brazierTopY + 0.12 * r));
        ctx.closePath();
        if (pass === 'flash') {
          fillAndStrokeFlash(ctx, m);
        } else if (pass === 'undiscovered') {
          strokeUndiscoveredHull(ctx, m);
        } else {
          ctx.fillStyle = PALETTE.inkMid;
          ctx.fill();
          ctx.strokeStyle = m.isTiny ? m.elementColor : PALETTE.amberBright;
          ctx.lineWidth = Math.max(1.1, m.fineStroke);
          ctx.stroke();
        }
      }
    } finally {
      if (prevEarMiter !== null) {
        safeSetMiterLimit(ctx, prevEarMiter);
      }
    }
  } else if (g.flankVariant === 2) {
    // Levitating curved ember flame-petals outside spire shoulders (浮焰双瓣)
    const petalBob = Math.sin(m.timeSec * 2.7 + g.phase) * 0.03 * r;
    for (const side of SIGN_PAIR) {
      const px = side * Math.min(m.isTiny ? 0.84 * r : 0.88 * r, 0.82 * ax * r);
      const py = -0.02 * ay * r + side * petalBob;
      ctx.beginPath();
      ctx.moveTo(px, py - 0.2 * r);
      safeQuadTo(ctx, px + side * 0.1 * r, py, px, py + 0.18 * r);
      safeQuadTo(ctx, px - side * 0.09 * r, py, px, py - 0.2 * r);
      ctx.closePath();
      if (pass === 'flash') {
        fillAndStrokeFlash(ctx, m);
      } else if (pass === 'undiscovered') {
        strokeUndiscoveredHull(ctx, m);
      } else {
        ctx.fillStyle = PALETTE.jadeDark;
        ctx.fill();
        ctx.strokeStyle = m.isTiny ? m.elementColor : m.clanColor;
        ctx.lineWidth = Math.max(1.1, m.fineStroke);
        ctx.stroke();
      }
    }
  } else if (g.flankVariant === 3) {
    // Dangling linked ember-chain diamond pendants below brazier corners (灼链浮环)
    for (const side of SIGN_PAIR) {
      const cxChain = side * Math.min(0.74 * r, 0.68 * ax * r);
      if (m.isTiny) {
        traceDiamond(ctx, cxChain, Math.min(0.79 * r, brazierTopY + 0.14 * r), r * 0.068, r * 0.075);
        if (pass === 'flash') {
          fillAndStrokeFlash(ctx, m);
        } else if (pass === 'undiscovered') {
          strokeUndiscoveredHull(ctx, m);
        } else {
          ctx.fillStyle = PALETTE.inkMid;
          ctx.fill();
          ctx.strokeStyle = m.elementColor;
          ctx.lineWidth = Math.max(1.05, m.fineStroke);
          ctx.stroke();
        }
      } else {
        for (const cyOff of EMBER_CHAIN_Y_OFFSETS) {
          traceDiamond(ctx, cxChain, Math.min(0.86 * r, brazierTopY + cyOff * r), r * 0.055, r * 0.068);
          if (pass === 'flash') {
            fillAndStrokeFlash(ctx, m);
          } else if (pass === 'undiscovered') {
            strokeUndiscoveredHull(ctx, m);
          } else {
            ctx.fillStyle = PALETTE.inkMid;
            ctx.fill();
            ctx.strokeStyle = PALETTE.amberBright;
            ctx.lineWidth = Math.max(1.0, m.fineStroke);
            ctx.stroke();
          }
        }
      }
    }
  }

  // 1. Carved Ink Brazier Pedestal
  traceEmberBrazierVessel(ctx, coreStyle, ax, r, brazierTopY, brazierBotY, m.isTiny);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
  } else {
    strokeSilhouetteRimBacker(ctx, m, 'round');
    ctx.fillStyle = makeInkGradient(ctx, brazierTopY, brazierBotY);
    ctx.fill();
    ctx.strokeStyle = RGBA_JADE_BRIGHT_72;
    ctx.lineWidth = Math.max(1.3, m.rimWidth * 0.88);
    safeSetLineJoin(ctx, 'round');
    ctx.stroke();

    // Warm ember reflection strip along upper lip of brazier
    ctx.beginPath();
    ctx.moveTo(-0.56 * ax * r, brazierTopY - 0.01 * r);
    ctx.lineTo(-0.44 * ax * r, brazierTopY + 0.035 * r);
    ctx.lineTo(0.44 * ax * r, brazierTopY + 0.035 * r);
    ctx.lineTo(0.56 * ax * r, brazierTopY - 0.01 * r);
    ctx.strokeStyle = PALETTE.amberBright;
    ctx.lineWidth = m.isTiny ? Math.max(1.5, m.rimWidth * 0.9) : Math.max(1.5, m.fineStroke * 1.35);
    safeSetLineCap(ctx, 'round');
    ctx.stroke();
  }

  // 2. Tri-Spire Obsidian Crown
  traceEmberSpireCrown(ctx, bodyForm, ax, ay, r, peakY, crownLift, m.isTiny);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
    if (!m.isTiny) {
      ctx.translate(0, hearthY);
      try {
        traceEmberLocalHearth(ctx, coreStyle, hearthW, hearthH);
        strokeUndiscoveredInnerContour(ctx, m);
      } finally {
        ctx.translate(0, -hearthY);
      }
    }
  } else {
    strokeSilhouetteRimBacker(ctx, m, 'miter', 4);
    ctx.fillStyle = makeInkGradient(ctx, peakY, 0.25 * ay * r);
    ctx.fill();

    // Angular crystal facet plane along right side of central prism (medium/large)
    if (!m.isTiny) {
      ctx.beginPath();
      ctx.moveTo(0, peakY + 0.02 * r + crownLift);
      ctx.lineTo(0.21 * ax * r, -0.17 * ay * r + crownLift);
      ctx.lineTo(0.42 * ax * r, 0.18 * ay * r + crownLift);
      ctx.lineTo(0, 0.23 * ay * r + crownLift);
      ctx.closePath();
      ctx.fillStyle = RGBA_INK_WASH_48;
      ctx.fill();
      // Rebuild spire crown path only after the facet subpath replaced it above.
      traceEmberSpireCrown(ctx, bodyForm, ax, ay, r, peakY, crownLift, m.isTiny);
    }

    // Crisp ember-amber rim outlining the sharp three-pointed spire silhouette
    const rimBotY = 0.25 * ay * r;
    const qPeakY2 = Math.round(peakY * 2) + 0;
    const rawQRimBotY2 = Math.round(rimBotY * 2) + 0;
    const qRimBotY2 = rawQRimBotY2 === qPeakY2 ? qPeakY2 + 1 : rawQRimBotY2;
    const rimCache = getOrCreateGradientCache(ctx);
    const rimKey = packGradientKey2(
      GRAD_KIND_EMBER_RIM,
      resolveGradientColorId(m.clanColor),
      qPeakY2,
      qRimBotY2,
    );
    let rimGrad: CanvasGradient | string | undefined = lookupCachedGradient(rimCache, rimKey);
    if (rimGrad === undefined) {
      const qPeakY = qPeakY2 * 0.5;
      const qRimBotY = qRimBotY2 * 0.5;
      const gr = safeCreateLinearGradient(ctx, 0, qPeakY, 0, qRimBotY);
      if (gr !== null) {
        try {
          gr.addColorStop(0, PALETTE.amberBright);
          gr.addColorStop(0.52, m.clanColor);
          gr.addColorStop(1, PALETTE.jadeBright);
          rimGrad = storeCachedGradient(rimCache, rimKey, gr);
        } catch {
          rimGrad = m.clanColor;
        }
      } else {
        rimGrad = m.clanColor;
      }
    }
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = m.rimWidth;
    safeSetLineJoin(ctx, 'miter');
    safeSetMiterLimit(ctx, 4);
    ctx.stroke();

    // 3. Carved Jade-and-Bronze Inner Hearth (translate to hearthY so gradient bounds stay static in cache)
    ctx.translate(0, hearthY);
    try {
      traceEmberLocalHearth(ctx, coreStyle, hearthW, hearthH);
      ctx.fillStyle = makeJadeGradient(ctx, -hearthH, hearthH);
      ctx.fill();
      ctx.strokeStyle = RGBA_JADE_BRIGHT_92;
      ctx.lineWidth = Math.max(1.1, m.fineStroke);
      ctx.stroke();
    } finally {
      ctx.translate(0, -hearthY);
    }

    // Calm breathing warm ember core inside the jade bezel
    const emberPulse = 0.84 + 0.16 * Math.sin(m.timeSec * 3.1 + g.phase);
    traceDiamond(ctx, 0, hearthY, hearthW * 0.62, hearthH * 0.64);
    const prevAlpha = emberPulse < 1 ? safeReadGlobalAlpha(ctx) : null;
    if (emberPulse < 1) {
      safeMultiplyGlobalAlpha(ctx, emberPulse);
    }
    try {
      ctx.fillStyle = m.clanColor;
      ctx.fill();
    } finally {
      if (prevAlpha !== null) {
        safeSetGlobalAlpha(ctx, prevAlpha);
      }
    }

    if (m.isTiny) {
      drawCompactCoreEmblem(
        ctx,
        g.apertureStyle,
        0,
        hearthY,
        Math.min(hearthW * 0.58, hearthH * 0.58),
        m.elementColor,
        m,
        true,
        Math.min(hearthW * 0.44, hearthH * 0.45),
      );
    } else {
      drawApertureGlyph(ctx, g.apertureStyle, 0, hearthY, hearthW * 0.56, m.elementColor, PALETTE.amberBright, m);
      if (m.isLarge) {
        drawElementMineralMark(
          ctx,
          element,
          0,
          brazierTopY + (brazierBotY - brazierTopY) * 0.54,
          r * 0.085,
          m.elementColor,
          m,
        );
      }
    }
  }

  // 4. Upward-Drifting Angular Diamond Spark Runes
  drawEmberSpark(
    ctx,
    g,
    m,
    pass,
    -0.44 * ax * r,
    Math.max(m.isTiny ? -0.6 * r : -0.64 * r, -0.58 * ay * r),
    0.38,
    m.isTiny ? 0.155 : 0.13,
    m.isTiny ? (((g.runeStyle + 2) % 4) as StyleIndex4) : 3,
    m.clanColor,
  );
  drawEmberSpark(
    ctx,
    g,
    m,
    pass,
    0.45 * ax * r,
    Math.max(m.isTiny ? -0.58 * r : -0.61 * r, -0.55 * ay * r),
    0.62,
    m.isTiny ? 0.145 : 0.115,
    g.runeStyle,
    m.isTiny ? m.elementColor : m.clanColor,
  );
  if (m.isLarge) {
    drawEmberSpark(
      ctx,
      g,
      m,
      pass,
      (g.flankVariant === 1 ? -0.76 : 0.76) * ax * r,
      -0.04 * ay * r,
      0.5,
      0.09,
      ((g.runeStyle + 3) % 4) as StyleIndex4,
    );
  }
}

function dispatchClanPass(
  ctx: CanvasRenderingContext2D,
  _spec: CreatureRenderSpec,
  genome: SpeciesVisualGenome,
  m: RenderMetrics,
  pass: RenderPass,
): void {
  switch (m.clan) {
    case 'corrode':
      drawCorrodeClan(ctx, genome, m, m.element, pass);
      break;
    case 'seal':
      drawSealClan(ctx, genome, m, m.element, pass);
      break;
    case 'echo':
      drawEchoClan(ctx, genome, m, m.element, pass);
      break;
    case 'ember':
      drawEmberClan(ctx, genome, m, m.element, pass);
      break;
  }
}

const MAX_FLASH_SCRATCH_DIM = 1024;

/** Upper bound on cached offscreen creature sprite bitmaps. */
export const MAX_CREATURE_CACHE_ENTRIES = 192;

/** Hard RGBA backing-store byte budget (< 4 MB) across all cached offscreen creature bitmaps. */
export const MAX_CREATURE_CACHE_BYTES = Math.floor(3.8 * 1024 * 1024);

/** Maximum logical sprite size eligible for static offscreen bitmap caching. */
export const MAX_CREATURE_CACHE_SIZE = 84;

/** Maximum logical sprite size eligible for quantized animated ping-pong bitmap caching. */
export const MAX_CREATURE_ANIM_CACHE_SIZE = 48;

const MAX_CREATURE_LOGICAL_BOX = 128;
const MAX_CREATURE_PIXEL_BOX = 384;
const CREATURE_ANIM_HALF_PERIOD_SEC = 1.5;
const CREATURE_ANIM_STEPS = 6;

export interface CreatureCacheStats {
  readonly size: number;
  readonly maxEntries: number;
  readonly bytes: number;
  readonly maxBytes: number;
  readonly hits: number;
  readonly misses: number;
}

type CreatureCacheSurface = OffscreenCanvas;

interface CachedCreatureEntry {
  readonly canvas: CreatureCacheSurface;
  readonly ctor: typeof OffscreenCanvas;
  readonly logicalBox: number;
  readonly halfBox: number;
  readonly pixelBox: number;
  readonly byteSize: number;
  lastUsed: number;
}

const CREATURE_BITMAP_CACHE = new Map<string, CachedCreatureEntry>();
let creatureCacheBytes = 0;
let creatureCacheHits = 0;
let creatureCacheMisses = 0;
let creatureCacheAccessTick = 0;
let creatureCacheEpoch = 0;

const MAX_CONSECUTIVE_OFFSCREEN_FAILURES = 5;
const MAX_CONSECUTIVE_CTX_DRAW_IMAGE_FAILURES = 5;
let creatureOffscreenInitFailures = new WeakMap<typeof OffscreenCanvas, number>();
let creatureGlobalDrawImageFailures = new WeakMap<typeof OffscreenCanvas, number>();
let creatureCtxDrawImageFailures = new WeakMap<CanvasRenderingContext2D, number>();
let creatureCtxGlobalDrawImageStrikes = new WeakMap<
  typeof OffscreenCanvas,
  WeakSet<CanvasRenderingContext2D>
>();

function recordCreatureOffscreenInitFailure(ctor: typeof OffscreenCanvas): void {
  const next = (creatureOffscreenInitFailures.get(ctor) ?? 0) + 1;
  creatureOffscreenInitFailures.set(ctor, next);
}

function resetCreatureOffscreenInitFailures(ctor: typeof OffscreenCanvas): void {
  if (creatureOffscreenInitFailures.has(ctor)) {
    creatureOffscreenInitFailures.delete(ctor);
  }
}

function recordCreatureGlobalDrawImageFailure(
  ctor: typeof OffscreenCanvas,
  ctx: CanvasRenderingContext2D,
): void {
  let strikes = creatureCtxGlobalDrawImageStrikes.get(ctor);
  if (strikes === undefined) {
    strikes = new WeakSet<CanvasRenderingContext2D>();
    creatureCtxGlobalDrawImageStrikes.set(ctor, strikes);
  }
  if (strikes.has(ctx)) {
    return;
  }
  strikes.add(ctx);
  const next = (creatureGlobalDrawImageFailures.get(ctor) ?? 0) + 1;
  creatureGlobalDrawImageFailures.set(ctor, next);
}

function resetCreatureGlobalDrawImageFailures(ctor: typeof OffscreenCanvas): void {
  if (creatureGlobalDrawImageFailures.has(ctor)) {
    creatureGlobalDrawImageFailures.delete(ctor);
  }
  if (creatureCtxGlobalDrawImageStrikes.has(ctor)) {
    creatureCtxGlobalDrawImageStrikes.delete(ctor);
  }
}

function recordCreatureCtxDrawImageFailure(ctx: CanvasRenderingContext2D): void {
  const next = (creatureCtxDrawImageFailures.get(ctx) ?? 0) + 1;
  creatureCtxDrawImageFailures.set(ctx, next);
}

function resetCreatureCtxDrawImageFailures(ctx: CanvasRenderingContext2D): void {
  if (creatureCtxDrawImageFailures.has(ctx)) {
    creatureCtxDrawImageFailures.delete(ctx);
  }
}

function releaseOffscreenCanvas(canvas: CreatureCacheSurface | HTMLCanvasElement): void {
  try {
    canvas.width = 0;
  } catch {
    // Ignore cleanup errors on hostile canvas stubs.
  }
  try {
    canvas.height = 0;
  } catch {
    // Ignore cleanup errors on hostile canvas stubs.
  }
}

/**
 * Returns current offscreen creature sprite bitmap cache occupancy, byte usage, and hit/miss telemetry.
 */
export function getCreatureCacheStats(): CreatureCacheStats {
  return {
    size: CREATURE_BITMAP_CACHE.size,
    maxEntries: MAX_CREATURE_CACHE_ENTRIES,
    bytes: creatureCacheBytes,
    maxBytes: MAX_CREATURE_CACHE_BYTES,
    hits: creatureCacheHits,
    misses: creatureCacheMisses,
  };
}

function hasCreatureDrawPrimitives(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    return false;
  }
  const c = ctx as Partial<CanvasRenderingContext2D>;
  try {
    return (
      typeof c.save === 'function' &&
      typeof c.restore === 'function' &&
      typeof c.translate === 'function' &&
      typeof c.scale === 'function' &&
      typeof c.rotate === 'function' &&
      typeof c.beginPath === 'function' &&
      typeof c.moveTo === 'function' &&
      typeof c.lineTo === 'function' &&
      typeof c.closePath === 'function' &&
      typeof c.fill === 'function' &&
      typeof c.stroke === 'function' &&
      typeof c.arc === 'function'
    );
  } catch {
    return false;
  }
}

function resolveCreatureCacheScaleFactor(
  ctx: CanvasRenderingContext2D,
  offscreenCtor: typeof OffscreenCanvas,
): number {
  const totalGlobalFailures =
    (creatureOffscreenInitFailures.get(offscreenCtor) ?? 0) +
    (creatureGlobalDrawImageFailures.get(offscreenCtor) ?? 0);
  if (
    totalGlobalFailures >= MAX_CONSECUTIVE_OFFSCREEN_FAILURES ||
    (creatureCtxDrawImageFailures.get(ctx) ?? 0) >= MAX_CONSECUTIVE_CTX_DRAW_IMAGE_FAILURES
  ) {
    return 0;
  }
  let m: DOMMatrix | null | undefined = null;
  try {
    if (typeof ctx.drawImage !== 'function') {
      return 0;
    }
    const getTransformFn = ctx.getTransform;
    if (typeof getTransformFn === 'function') {
      m = getTransformFn.call(ctx);
    }
    if (m === null || m === undefined) {
      return 1;
    }
    if (
      !Number.isFinite(m.a) ||
      !Number.isFinite(m.b) ||
      !Number.isFinite(m.c) ||
      !Number.isFinite(m.d) ||
      Math.abs(m.b) >= 1e-4 ||
      Math.abs(m.c) >= 1e-4 ||
      m.a <= 1e-3 ||
      m.d <= 1e-3 ||
      Math.abs(m.a - m.d) >= 1e-3
    ) {
      return 0;
    }
    return Math.min(4, Math.max(1, Math.ceil(m.a - 1e-4)));
  } catch {
    return 0;
  }
}

function buildCreatureAffixKey(
  affixes: readonly string[] | undefined,
  undiscovered: boolean,
  size: number,
): string {
  // R69-B9G ([R161-9]): Caller always passes clean snapshotted affixes (<= 2 validated strings).
  if (undiscovered || size < 64 || affixes === undefined || affixes.length === 0) {
    return '0';
  }
  const first = affixes[0];
  if (typeof first !== 'string') {
    return '0';
  }
  const second = affixes.length > 1 && typeof affixes[1] === 'string' ? affixes[1] : undefined;
  const meta1 = getAffixVisualMeta(first);
  const slot1 = `${meta1.role}:${meta1.hash % 17}`;
  if (second === undefined) {
    return `1:${slot1}`;
  }
  const meta2 = getAffixVisualMeta(second);
  return `2:${slot1}|${meta2.role}:${meta2.hash % 17}`;
}

let sharedFlashScratch: HTMLCanvasElement | null = null;
let sharedFlashScratchCtx: CanvasRenderingContext2D | null = null;
let flashScratchInUse = false;
const MAX_CONSECUTIVE_FLASH_SCRATCH_FAILURES = 5;
let flashScratchInitFailures = new WeakMap<object, number>();

function recordFlashScratchInitFailure(createElement: object): void {
  const next = (flashScratchInitFailures.get(createElement) ?? 0) + 1;
  flashScratchInitFailures.set(createElement, next);
}

function resetFlashScratchInitFailures(createElement: object): void {
  if (flashScratchInitFailures.has(createElement)) {
    flashScratchInitFailures.delete(createElement);
  }
}

function releaseSharedFlashScratch(): void {
  if (sharedFlashScratchCtx !== null) {
    releaseCreatureContextCache(sharedFlashScratchCtx);
    sharedFlashScratchCtx = null;
  }
  const prev = sharedFlashScratch;
  sharedFlashScratch = null;
  if (prev !== null) {
    try {
      prev.width = 0;
    } catch {
      // Ignore cleanup errors on hostile canvas stubs.
    }
    try {
      prev.height = 0;
    } catch {
      // Ignore cleanup errors on hostile canvas stubs.
    }
  }
}

/**
 * Drops cached Canvas2D gradients associated with a single rendering context
 * (for example, after one-shot static portrait rendering or before floor re-prewarming).
 */
export function releaseCreatureContextCache(
  ctx: CanvasRenderingContext2D | null | undefined,
): void {
  if (ctx != null) {
    if (activeGradCacheCtx === ctx) {
      activeGradCacheCtx = null;
      activeGradCache = null;
    }
    gradientCacheByCtx.delete(ctx);
    creatureCtxDrawImageFailures.delete(ctx);
  }
}

/**
 * Releases transient offscreen creature hit-flash scratch buffers (e.g., on floor
 * transitions or run restarts) while retaining deterministic species genomes.
 */
export function releaseCreatureTransientCaches(): void {
  releaseSharedFlashScratch();
}

/**
 * Releases all cached offscreen creature sprite bitmaps, species genomes,
 * per-context gradients, and hit-flash scratch buffers on scene teardown.
 */
export function disposeCreatureCaches(): void {
  creatureCacheEpoch += 1;
  const entries =
    CREATURE_BITMAP_CACHE.size > 0 ? Array.from(CREATURE_BITMAP_CACHE.values()) : null;
  CREATURE_BITMAP_CACHE.clear();
  creatureCacheBytes = 0;
  creatureCacheHits = 0;
  creatureCacheMisses = 0;
  creatureCacheAccessTick = 0;
  SPECIES_GENOME_CACHE.clear();
  SCRATCH_DRAW_SPEC.speciesId = '';
  SCRATCH_DRAW_SPEC.affixes = undefined;
  SCRATCH_DRAW_SPEC_AFFIXES.length = 0;
  AFFIX_HASH_CACHE.clear();
  AFFIX_ROLE_CACHE.clear();
  AFFIX_VISUAL_META_CACHE.clear();
  creatureOffscreenInitFailures = new WeakMap<typeof OffscreenCanvas, number>();
  creatureGlobalDrawImageFailures = new WeakMap<typeof OffscreenCanvas, number>();
  creatureCtxDrawImageFailures = new WeakMap<CanvasRenderingContext2D, number>();
  creatureCtxGlobalDrawImageStrikes = new WeakMap<
    typeof OffscreenCanvas,
    WeakSet<CanvasRenderingContext2D>
  >();
  flashScratchInitFailures = new WeakMap<object, number>();
  activeGradCacheCtx = null;
  activeGradCache = null;
  gradientCacheByCtx = new WeakMap<CanvasRenderingContext2D, Map<number, CanvasGradient>>();
  releaseSharedFlashScratch();
  if (entries !== null) {
    for (const entry of entries) {
      releaseOffscreenCanvas(entry.canvas);
    }
  }
}

function renderCreatureLayers(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  genome: SpeciesVisualGenome,
  m: RenderMetrics,
  bodyScale: number,
  bodyOffsetY: number,
  pass: RenderPass,
  withVectorFlash = false,
  isolateBodyTransform = true,
): void {
  if (m.isBoss) {
    drawBossBackHalo(ctx, m, pass);
    if (withVectorFlash) {
      drawBossBackHalo(ctx, m, 'flash');
    }
  }

  if (isolateBodyTransform) {
    ctx.save();
  }
  try {
    ctx.translate(0, bodyOffsetY);
    if (!m.isTiny) {
      ctx.rotate(genome.poiseTilt * 0.5);
    }
    ctx.scale(bodyScale, bodyScale);
    dispatchClanPass(ctx, spec, genome, m, pass);
    if (withVectorFlash) {
      dispatchClanPass(ctx, spec, genome, m, 'flash');
    }
  } finally {
    if (isolateBodyTransform) {
      ctx.restore();
    }
  }

  if (m.isBoss) {
    drawBossCrownSeal(ctx, m, pass);
    if (withVectorFlash) {
      drawBossCrownSeal(ctx, m, 'flash');
    }
  }

  if (
    !m.undiscovered &&
    m.size >= 64 &&
    isSafeCreatureArray(spec.affixes) &&
    spec.affixes.length > 0
  ) {
    drawAffixPips(ctx, spec.affixes, m);
  }
}

function tryDrawWithSourceAtopFlash(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  genome: SpeciesVisualGenome,
  m: RenderMetrics,
  bodyScale: number,
  bodyOffsetY: number,
  basePass: RenderPass,
): boolean {
  if (flashScratchInUse) {
    return false;
  }
  flashScratchInUse = true;
  try {
    const epoch = creatureCacheEpoch;
    if (
      typeof document !== 'object' ||
      document === null ||
      typeof document.createElement !== 'function'
    ) {
      return false;
    }
    let scaleFactor = 1;
    try {
      if (typeof ctx.drawImage !== 'function') {
        return false;
      }
      const getTransformFn = ctx.getTransform;
      if (typeof getTransformFn === 'function') {
        const tr = getTransformFn.call(ctx);
        if (tr != null) {
          const sx = Math.hypot(tr.a, tr.b);
          const sy = Math.hypot(tr.c, tr.d);
          const maxScale = Math.max(sx, sy);
          if (Number.isFinite(maxScale) && maxScale > 0) {
            scaleFactor = Math.max(1, Math.min(4, Math.ceil(maxScale)));
          }
        }
      }
    } catch {
      return false;
    }
    if (epoch !== creatureCacheEpoch) {
      return false;
    }
    const createElement = document.createElement;
    if (
      (flashScratchInitFailures.get(createElement) ?? 0) >= MAX_CONSECUTIVE_FLASH_SCRATCH_FAILURES
    ) {
      return false;
    }

    const rimPad = Math.ceil(Math.max(3, m.size * 0.05) + m.rimWidth * 1.15);
    const logicalDim = Math.max(
      2,
      Math.ceil((m.size * 1.08) / 2) * 2,
      (Math.ceil(m.size * 0.5) + rimPad) * 2,
    );
    const pixelDim = Math.max(2, Math.ceil(logicalDim * scaleFactor));
    if (pixelDim > MAX_FLASH_SCRATCH_DIM) {
      return false;
    }

    if (!sharedFlashScratch) {
      let created: HTMLCanvasElement | null = null;
      try {
        created = document.createElement('canvas');
      } catch {
        if (epoch === creatureCacheEpoch) {
          recordFlashScratchInitFailure(createElement);
        }
        return false;
      }
      if (epoch !== creatureCacheEpoch) {
        if (created != null && typeof created === 'object') {
          releaseOffscreenCanvas(created);
        }
        return false;
      }
      let createdHasGetContext = false;
      if (created != null && typeof created === 'object') {
        try {
          createdHasGetContext = typeof created.getContext === 'function';
        } catch {
          createdHasGetContext = false;
        }
      }
      if (created == null || !createdHasGetContext) {
        if (created != null && typeof created === 'object') {
          releaseOffscreenCanvas(created);
        }
        if (epoch === creatureCacheEpoch) {
          recordFlashScratchInitFailure(createElement);
        }
        return false;
      }
      if (epoch !== creatureCacheEpoch) {
        releaseOffscreenCanvas(created);
        return false;
      }
      if (sharedFlashScratch !== null) {
        releaseSharedFlashScratch();
      }
      sharedFlashScratch = created;
    }
    const scratch = sharedFlashScratch;
    let scratchHasGetContext = false;
    try {
      scratchHasGetContext = typeof scratch.getContext === 'function';
    } catch {
      scratchHasGetContext = false;
    }
    if (!scratchHasGetContext) {
      if (epoch === creatureCacheEpoch) {
        recordFlashScratchInitFailure(createElement);
        if (sharedFlashScratch === scratch) {
          releaseSharedFlashScratch();
        }
      }
      return false;
    }
    if (epoch !== creatureCacheEpoch || sharedFlashScratch !== scratch) {
      return false;
    }
    // High-water mark prevents backing-store reallocation when alternating 84px & 128px hit-flashes
    let clearW = pixelDim;
    let clearH = pixelDim;
    try {
      const curW =
        typeof scratch.width === 'number' && Number.isFinite(scratch.width) ? scratch.width : 0;
      const curH =
        typeof scratch.height === 'number' && Number.isFinite(scratch.height) ? scratch.height : 0;
      if (curW < pixelDim || curH < pixelDim) {
        scratch.width = Math.max(curW, pixelDim);
        scratch.height = Math.max(curH, pixelDim);
      }
      clearW = Math.max(curW, pixelDim);
      clearH = Math.max(curH, pixelDim);
    } catch {
      if (epoch === creatureCacheEpoch) {
        recordFlashScratchInitFailure(createElement);
        if (sharedFlashScratch === scratch) {
          releaseSharedFlashScratch();
        } else {
          releaseOffscreenCanvas(scratch);
        }
      } else {
        releaseOffscreenCanvas(scratch);
      }
      return false;
    }
    if (epoch !== creatureCacheEpoch || sharedFlashScratch !== scratch) {
      releaseOffscreenCanvas(scratch);
      return false;
    }

    let sCtx: CanvasRenderingContext2D | null = null;
    try {
      sCtx = scratch.getContext('2d');
    } catch {
      sCtx = null;
    }
    if (epoch !== creatureCacheEpoch || sharedFlashScratch !== scratch) {
      if (sCtx != null) {
        releaseCreatureContextCache(sCtx);
      }
      return false;
    }
    let hasScratchPrimitives = false;
    try {
      hasScratchPrimitives =
        sCtx != null &&
        typeof sCtx === 'object' &&
        typeof sCtx.save === 'function' &&
        typeof sCtx.restore === 'function' &&
        typeof sCtx.clearRect === 'function' &&
        typeof sCtx.fillRect === 'function' &&
        typeof sCtx.translate === 'function' &&
        typeof sCtx.setTransform === 'function';
    } catch {
      hasScratchPrimitives = false;
    }
    if (!hasScratchPrimitives || sCtx == null) {
      if (epoch === creatureCacheEpoch) {
        recordFlashScratchInitFailure(createElement);
        if (sharedFlashScratch === scratch) {
          releaseSharedFlashScratch();
        }
      }
      if (sCtx != null) {
        releaseCreatureContextCache(sCtx);
      }
      return false;
    }
    if (epoch !== creatureCacheEpoch || sharedFlashScratch !== scratch) {
      releaseCreatureContextCache(sCtx);
      return false;
    }
    sharedFlashScratchCtx = sCtx;

    let scratchInvalidated = false;
    try {
      sCtx.save();
      try {
        sCtx.setTransform(1, 0, 0, 1, 0, 0);
        sCtx.clearRect(0, 0, clearW, clearH);
        sCtx.setTransform(scaleFactor, 0, 0, scaleFactor, 0, 0);
        sCtx.translate(logicalDim / 2, logicalDim / 2);
        sCtx.globalCompositeOperation = 'source-over';
        sCtx.globalAlpha = 1;
        safeSetLineDash(sCtx, DASH_EMPTY);

        renderCreatureLayers(sCtx, spec, genome, m, bodyScale, bodyOffsetY, basePass, false, true);

        if (
          epoch !== creatureCacheEpoch ||
          sharedFlashScratch !== scratch ||
          sharedFlashScratchCtx !== sCtx ||
          !(scratch.width >= pixelDim && scratch.height >= pixelDim)
        ) {
          scratchInvalidated = true;
        } else {
          sCtx.globalCompositeOperation = 'source-atop';
          safeMultiplyGlobalAlpha(sCtx, m.flash);
          sCtx.fillStyle = makeFlashGradient(sCtx, m.r);
          sCtx.fillRect(-logicalDim / 2, -logicalDim / 2, logicalDim, logicalDim);
        }
      } finally {
        sCtx.restore();
        try {
          sCtx.globalCompositeOperation = 'source-over';
        } catch {
          // Ignore read-only/throwing mocks; sCtx.restore() already restored saved state.
        }
        try {
          sCtx.globalAlpha = 1;
        } catch {
          // Ignore read-only/throwing mocks; sCtx.restore() already restored saved state.
        }
      }
    } catch {
      if (epoch === creatureCacheEpoch) {
        recordFlashScratchInitFailure(createElement);
        if (sharedFlashScratch === scratch) {
          releaseSharedFlashScratch();
        } else {
          releaseCreatureContextCache(sCtx);
        }
      } else {
        releaseCreatureContextCache(sCtx);
      }
      return false;
    }

    let scratchStillValid = !scratchInvalidated;
    if (scratchStillValid) {
      try {
        scratchStillValid =
          epoch === creatureCacheEpoch &&
          sharedFlashScratch === scratch &&
          sharedFlashScratchCtx === sCtx &&
          scratch.width >= pixelDim &&
          scratch.height >= pixelDim;
      } catch {
        scratchStillValid = false;
      }
    }
    if (!scratchStillValid) {
      releaseCreatureContextCache(sCtx);
      return false;
    }

    try {
      ctx.drawImage(
        scratch,
        0,
        0,
        pixelDim,
        pixelDim,
        -logicalDim / 2,
        -logicalDim / 2,
        logicalDim,
        logicalDim,
      );
    } catch {
      if (epoch === creatureCacheEpoch) {
        recordFlashScratchInitFailure(createElement);
        if (sharedFlashScratch === scratch) {
          releaseSharedFlashScratch();
        } else {
          releaseCreatureContextCache(sCtx);
        }
      } else {
        releaseCreatureContextCache(sCtx);
      }
      return false;
    }
    if (epoch === creatureCacheEpoch) {
      resetFlashScratchInitFailures(createElement);
    }
    return true;
  } finally {
    flashScratchInUse = false;
  }
}

function drawCreatureDirect(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  safeTime: number,
): void {
  const genome = deriveSpeciesGenome(spec.speciesId);
  // Reuse zero-allocation SCRATCH_METRICS for the outermost call, and isolate any nested
  // re-entrant draw (even across ctx.save() or mid-draw disposeCreatureCaches()) cleanly.
  const ownsScratchMetrics = !scratchMetricsInUse;
  if (ownsScratchMetrics) {
    scratchMetricsInUse = true;
  }
  try {
    const m = fillMetrics(
      ownsScratchMetrics ? SCRATCH_METRICS : createMutableMetrics(),
      spec,
      size,
      safeTime,
      genome,
    );
    const basePass: RenderPass = m.undiscovered ? 'undiscovered' : 'full';
    // Frame boss bodies cleanly inside the ceremonial twin-arch back halo & below the amber crown seal.
    const bossBodyFactor = m.isTiny ? 0.7 : 0.74;
    const bodyScale = m.breathScale * (m.isBoss ? bossBodyFactor : 1);
    const bodyOffsetY =
      (SPRITE_NORMALIZED.bodyCenterY + (m.isBoss ? 0.02 : 0)) * m.r +
      m.breathY * (m.isBoss ? 0.65 : 1);

    ctx.save();
    activeGradCacheDepth += 1;
    try {
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.translate(cx, cy);
      if (spec.facing === 'left') {
        ctx.scale(-1, 1);
      }

      // 1. Subtle ground contact shadow beneath hull (omitted at <= 40px for crispness; never flashed)
      drawGroundShadow(ctx, m, m.clan);

      // 2. Main creature layers with clean silhouette-conforming warm ivory-amber hit flash
      if (
        m.flash > 0 &&
        tryDrawWithSourceAtopFlash(ctx, spec, genome, m, bodyScale, bodyOffsetY, basePass)
      ) {
        return;
      }

      // Standard render path (or fallback vector flash path if offscreen canvas is unavailable)
      const needsBodyIsolation =
        m.isBoss ||
        (!m.undiscovered &&
          m.size >= 64 &&
          isSafeCreatureArray(spec.affixes) &&
          safeCreatureBoundedLength(spec.affixes, MAX_CREATURE_AFFIXES) > 0);
      renderCreatureLayers(
        ctx,
        spec,
        genome,
        m,
        bodyScale,
        bodyOffsetY,
        basePass,
        m.flash > 0,
        needsBodyIsolation,
      );
    } finally {
      activeGradCacheDepth = Math.max(0, activeGradCacheDepth - 1);
      if (activeGradCacheDepth === 0) {
        activeGradCacheCtx = null;
        activeGradCache = null;
      }
      ctx.restore();
    }
  } finally {
    if (ownsScratchMetrics) {
      scratchMetricsInUse = false;
    }
  }
}

interface MutableCreatureSpecSnapshot {
  speciesId: string;
  clan: CreatureRenderSpec['clan'];
  element: CreatureRenderSpec['element'];
  isBoss: boolean;
  facing: 'left' | 'right';
  undiscovered: boolean;
  hitFlash: number;
  affixes: readonly string[] | undefined;
}

const SCRATCH_DRAW_SPEC_AFFIXES: string[] = [];
const SCRATCH_DRAW_SPEC: MutableCreatureSpecSnapshot = {
  speciesId: '',
  clan: 'corrode',
  element: 'metal',
  isBoss: false,
  facing: 'right',
  undiscovered: false,
  hitFlash: 0,
  affixes: undefined,
};
let scratchDrawSpecInUse = false;

/**
 * Draws a procedural layered ink-and-jade creature centered at `(cx, cy)` inside a `size x size` box.
 * Uses a bounded OffscreenCanvas LRU bitmap cache for eligible static (<= 84px) and quantized
 * ping-pong animated (<= 48px) sprites, falling back seamlessly to direct vector rendering.
 * Leaves caller CanvasRenderingContext2D state completely untouched.
 */
export function drawCreature(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  timeSec = 0,
): void {
  if (
    !hasCreatureDrawPrimitives(ctx) ||
    !isSafeCreatureRecord(spec) ||
    !Number.isFinite(size) ||
    size <= 0 ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy)
  ) {
    return;
  }
  const reach = size * 2;
  if (
    !Number.isFinite(reach) ||
    !Number.isFinite(cx + reach) ||
    !Number.isFinite(cx - reach) ||
    !Number.isFinite(cy + reach) ||
    !Number.isFinite(cy - reach)
  ) {
    return;
  }

  const safeTime =
    typeof timeSec === 'number' && Number.isFinite(timeSec) && Number.isFinite(timeSec * 4)
      ? timeSec
      : 0;
  // R69-B9D (Audit R158-P50-1): Single-read snapshot of all spec fields into zero-alloc scratch
  // (or fresh object on re-entrancy) so cache hits, cache misses, and direct draws never re-read
  // hostile getters or revoked Proxies.
  const rawHitFlash = safeCreatureProp<unknown>(spec, 'hitFlash', 0);
  const flash =
    typeof rawHitFlash === 'number' && Number.isFinite(rawHitFlash)
      ? Math.max(0, Math.min(1, rawHitFlash))
      : 0;
  const rawSpeciesId = safeCreatureProp<unknown>(spec, 'speciesId', '');
  const safeSpeciesId = typeof rawSpeciesId === 'string' ? rawSpeciesId : '';
  const safeClan = resolveSafeClan(safeCreatureProp<CreatureRenderSpec['clan']>(spec, 'clan', 'corrode'));
  const safeElement = resolveSafeElement(safeCreatureProp<CreatureRenderSpec['element']>(spec, 'element', 'metal'));
  const isBossBool = Boolean(safeCreatureProp<unknown>(spec, 'isBoss', false));
  const facingVal: 'left' | 'right' =
    safeCreatureProp<unknown>(spec, 'facing', 'right') === 'left' ? 'left' : 'right';
  const undiscovered = Boolean(safeCreatureProp<unknown>(spec, 'undiscovered', false));
  const rawAffixes = safeCreatureProp<unknown>(spec, 'affixes', undefined);

  const ownsScratchSpec = !scratchDrawSpecInUse;
  if (ownsScratchSpec) {
    scratchDrawSpecInUse = true;
    SCRATCH_DRAW_SPEC_AFFIXES.length = 0;
  }
  const affixSink = ownsScratchSpec ? SCRATCH_DRAW_SPEC_AFFIXES : [];
  try {
    if (!undiscovered && size >= 64 && isSafeCreatureArray(rawAffixes)) {
      const aLimit = safeCreatureBoundedLength(rawAffixes, MAX_CREATURE_AFFIXES);
      for (let i = 0; i < aLimit && affixSink.length < 2; i += 1) {
        if (!safeCreatureHasIndex(rawAffixes, i)) continue;
        const item = safeCreatureProp<unknown>(rawAffixes, String(i), undefined);
        if (typeof item === 'string') {
          affixSink.push(item);
        }
      }
    }
    const safeSpec: CreatureRenderSpec = ownsScratchSpec
      ? ((SCRATCH_DRAW_SPEC.speciesId = safeSpeciesId),
        (SCRATCH_DRAW_SPEC.clan = safeClan),
        (SCRATCH_DRAW_SPEC.element = safeElement),
        (SCRATCH_DRAW_SPEC.isBoss = isBossBool),
        (SCRATCH_DRAW_SPEC.facing = facingVal),
        (SCRATCH_DRAW_SPEC.undiscovered = undiscovered),
        (SCRATCH_DRAW_SPEC.hitFlash = flash),
        (SCRATCH_DRAW_SPEC.affixes = affixSink.length > 0 ? affixSink : undefined),
        SCRATCH_DRAW_SPEC)
      : {
          speciesId: safeSpeciesId,
          clan: safeClan,
          element: safeElement,
          isBoss: isBossBool,
          facing: facingVal,
          undiscovered,
          hitFlash: flash,
          affixes: affixSink.length > 0 ? affixSink : undefined,
        };
    drawCreatureWithSnapshot(ctx, safeSpec, cx, cy, size, safeTime, flash, safeSpeciesId);
  } finally {
    if (ownsScratchSpec) {
      SCRATCH_DRAW_SPEC_AFFIXES.length = 0;
      SCRATCH_DRAW_SPEC.speciesId = '';
      SCRATCH_DRAW_SPEC.affixes = undefined;
      scratchDrawSpecInUse = false;
    }
  }
}

function drawCreatureWithSnapshot(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  safeTime: number,
  flash: number,
  safeSpeciesId: string,
): void {
  if (
    flash > 0 ||
    safeSpeciesId.length > MAX_SPECIES_CACHE_KEY_LEN ||
    size > MAX_CREATURE_CACHE_SIZE ||
    (safeTime !== 0 && size > MAX_CREATURE_ANIM_CACHE_SIZE) ||
    typeof OffscreenCanvas !== 'function'
  ) {
    drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
    return;
  }

  const offscreenCtor = OffscreenCanvas;
  const epoch = creatureCacheEpoch;
  const scaleFactor = resolveCreatureCacheScaleFactor(ctx, offscreenCtor);
  if (scaleFactor === 0 || epoch !== creatureCacheEpoch) {
    drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
    return;
  }

  const sizeBucket = Math.round(size * 2);
  const lodTier = size <= 40 ? 0 : size < 64 ? 1 : 2;
  const rawBucketSize = Math.max(0.5, sizeBucket * 0.5);
  const renderSize =
    lodTier === 0
      ? Math.min(40, rawBucketSize)
      : lodTier === 1
        ? Math.min(63.5, Math.max(40.5, rawBucketSize))
        : Math.max(64, rawBucketSize);

  const rimEst =
    renderSize <= 40 ? Math.max(1.6, renderSize * 0.052) : Math.max(1.75, renderSize * 0.03);
  const pad = Math.ceil(Math.max(3, renderSize * 0.05) + rimEst * 1.15);
  const halfBox = Math.ceil(renderSize * 0.5) + pad;
  const logicalBox = halfBox * 2;
  const pixelBox = Math.ceil(logicalBox * scaleFactor);
  const entryBytes = pixelBox * pixelBox * 4;
  if (
    !Number.isFinite(logicalBox) ||
    !Number.isFinite(pixelBox) ||
    !Number.isFinite(entryBytes) ||
    logicalBox <= 0 ||
    pixelBox <= 0 ||
    entryBytes <= 0 ||
    logicalBox > MAX_CREATURE_LOGICAL_BOX ||
    pixelBox > MAX_CREATURE_PIXEL_BOX ||
    entryBytes > MAX_CREATURE_CACHE_BYTES
  ) {
    drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
    return;
  }

  let animBucket = 0;
  let renderTime = 0;
  if (safeTime !== 0) {
    const animPeriod = CREATURE_ANIM_HALF_PERIOD_SEC * 2;
    const cyclePos =
      (((safeTime % animPeriod) + animPeriod) % animPeriod) / CREATURE_ANIM_HALF_PERIOD_SEC;
    const tri = cyclePos <= 1 ? cyclePos : 2 - cyclePos;
    animBucket = Math.round(tri * CREATURE_ANIM_STEPS);
    renderTime = (animBucket / CREATURE_ANIM_STEPS) * CREATURE_ANIM_HALF_PERIOD_SEC;
  }

  // R69-B9G ([R161-9]): `spec` is already validated and snapshotted by drawCreature() into
  // SCRATCH_DRAW_SPEC (or a fresh clean snapshot on re-entrancy), so read fields directly.
  const safeClan = spec.clan;
  const safeElement = spec.element;
  const isBoss = spec.isBoss ? 1 : 0;
  const isLeft = spec.facing === 'left' ? 1 : 0;
  const undiscovered = Boolean(spec.undiscovered);
  const renderSizeKey = Math.round(renderSize * 2);
  const affixKey = buildCreatureAffixKey(spec.affixes, undiscovered, renderSize);
  const key = `${safeSpeciesId.length}:${safeSpeciesId}|${safeClan}|${safeElement}|${isBoss}|${isLeft}|${undiscovered ? 1 : 0}|${renderSizeKey}|${lodTier}|${animBucket}|${scaleFactor}|${affixKey}`;

  const cached = CREATURE_BITMAP_CACHE.get(key);
  if (cached !== undefined) {
    try {
      ctx.drawImage(
        cached.canvas,
        0,
        0,
        cached.pixelBox,
        cached.pixelBox,
        cx - cached.halfBox,
        cy - cached.halfBox,
        cached.logicalBox,
        cached.logicalBox,
      );
    } catch {
      if (epoch === creatureCacheEpoch) {
        recordCreatureCtxDrawImageFailure(ctx);
      }
      drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
      return;
    }
    if (epoch === creatureCacheEpoch) {
      resetCreatureCtxDrawImageFailures(ctx);
      resetCreatureGlobalDrawImageFailures(cached.ctor);
      if (CREATURE_BITMAP_CACHE.get(key) === cached) {
        cached.lastUsed = ++creatureCacheAccessTick;
      }
      creatureCacheHits += 1;
    }
    return;
  }

  let offCanvas: CreatureCacheSurface | null = null;
  let offCtx: OffscreenCanvasRenderingContext2D | null = null;
  try {
    offCanvas = new offscreenCtor(pixelBox, pixelBox);
    if (offCanvas && typeof offCanvas.getContext === 'function') {
      offCtx = offCanvas.getContext('2d');
    }
  } catch {
    offCtx = null;
  }

  if (!offCanvas || !offCtx || !hasCreatureDrawPrimitives(offCtx)) {
    if (epoch === creatureCacheEpoch) {
      recordCreatureOffscreenInitFailure(offscreenCtor);
    }
    if (offCanvas !== null) {
      releaseOffscreenCanvas(offCanvas);
    }
    drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
    return;
  }
  if (epoch !== creatureCacheEpoch) {
    releaseOffscreenCanvas(offCanvas);
    drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
    return;
  }

  const offDrawCtx = offCtx as unknown as CanvasRenderingContext2D;
  let rendered = false;
  try {
    offDrawCtx.save();
    try {
      try {
        offDrawCtx.globalAlpha = 1;
      } catch {
        // Degrade cleanly on read-only or throwing offscreen mocks.
      }
      if (scaleFactor !== 1) {
        offDrawCtx.scale(scaleFactor, scaleFactor);
      }
      drawCreatureDirect(offDrawCtx, spec, halfBox, halfBox, renderSize, renderTime);
      rendered = true;
    } finally {
      offDrawCtx.restore();
    }
  } catch {
    rendered = false;
  } finally {
    releaseCreatureContextCache(offDrawCtx);
  }
  if (!rendered) {
    if (epoch === creatureCacheEpoch) {
      recordCreatureOffscreenInitFailure(offscreenCtor);
    }
    releaseOffscreenCanvas(offCanvas);
    drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
    return;
  }
  if (epoch !== creatureCacheEpoch) {
    releaseOffscreenCanvas(offCanvas);
    drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
    return;
  }

  try {
    ctx.drawImage(
      offCanvas,
      0,
      0,
      pixelBox,
      pixelBox,
      cx - halfBox,
      cy - halfBox,
      logicalBox,
      logicalBox,
    );
  } catch {
    if (epoch === creatureCacheEpoch) {
      recordCreatureCtxDrawImageFailure(ctx);
      recordCreatureGlobalDrawImageFailure(offscreenCtor, ctx);
    }
    releaseOffscreenCanvas(offCanvas);
    drawCreatureDirect(ctx, spec, cx, cy, size, safeTime);
    return;
  }
  if (epoch !== creatureCacheEpoch) {
    releaseOffscreenCanvas(offCanvas);
    return;
  }
  resetCreatureCtxDrawImageFailures(ctx);
  resetCreatureGlobalDrawImageFailures(offscreenCtor);
  resetCreatureOffscreenInitFailures(offscreenCtor);

  while (
    CREATURE_BITMAP_CACHE.has(key) ||
    CREATURE_BITMAP_CACHE.size >= MAX_CREATURE_CACHE_ENTRIES ||
    (CREATURE_BITMAP_CACHE.size > 0 && creatureCacheBytes + entryBytes > MAX_CREATURE_CACHE_BYTES)
  ) {
    let evictKey: string | undefined;
    let evictEntry: CachedCreatureEntry | undefined;
    const existing = CREATURE_BITMAP_CACHE.get(key);
    if (existing !== undefined) {
      evictKey = key;
      evictEntry = existing;
    } else {
      let oldestTick = Number.POSITIVE_INFINITY;
      for (const [candidateKey, candidateEntry] of CREATURE_BITMAP_CACHE) {
        if (candidateEntry.lastUsed < oldestTick) {
          oldestTick = candidateEntry.lastUsed;
          evictKey = candidateKey;
          evictEntry = candidateEntry;
        }
      }
    }
    if (evictKey === undefined || evictEntry === undefined) {
      break;
    }
    CREATURE_BITMAP_CACHE.delete(evictKey);
    creatureCacheBytes = Math.max(0, creatureCacheBytes - evictEntry.byteSize);
    releaseOffscreenCanvas(evictEntry.canvas);
    if (epoch !== creatureCacheEpoch) {
      releaseOffscreenCanvas(offCanvas);
      return;
    }
  }
  if (CREATURE_BITMAP_CACHE.size === 0) {
    creatureCacheBytes = 0;
  }

  const entry: CachedCreatureEntry = {
    canvas: offCanvas,
    ctor: offscreenCtor,
    logicalBox,
    halfBox,
    pixelBox,
    byteSize: entryBytes,
    lastUsed: ++creatureCacheAccessTick,
  };
  CREATURE_BITMAP_CACHE.set(key, entry);
  creatureCacheBytes += entryBytes;
  creatureCacheMisses += 1;
}

/**
 * Renders a creature into a fresh `size x size` HTMLCanvasElement.
 * Throws an explicit Error if a 2D rendering context cannot be acquired.
 */
export function renderCreatureToCanvas(
  spec: CreatureRenderSpec,
  size: number,
  timeSec = 0,
): HTMLCanvasElement {
  const pixelSize =
    Number.isFinite(size) && size > 0
      ? Math.min(MAX_RENDER_CANVAS_SIZE, Math.max(1, Math.round(size)))
      : 0;
  const canvas = document.createElement('canvas');
  canvas.width = pixelSize;
  canvas.height = pixelSize;

  const ctx = typeof canvas.getContext === 'function' ? (canvas.getContext('2d') ?? null) : null;
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('Failed to acquire 2D rendering context for creature canvas.');
  }

  if (pixelSize > 0 && isSafeCreatureRecord(spec)) {
    try {
      drawCreature(ctx, spec, pixelSize / 2, pixelSize / 2, pixelSize, timeSec);
    } finally {
      releaseCreatureContextCache(ctx);
    }
  }
  return canvas;
}

/**
 * Pre-warms deterministic species genomes (once per unique speciesId) and cached
 * Canvas2D gradients for an upcoming floor's creatures so first-sight roamers and
 * battle entry never stall mid-frame.
 *
 * When `targetCtx` is provided, gradients are warmed directly into `targetCtx`'s
 * cache under a zero-area clip (leaving its visible bitmap untouched) with zero
 * throwaway canvas allocations. Without `targetCtx` (legacy 1-arg / 2-arg callers),
 * genomes are warmed once and only a single minimal-size offscreen pass is executed
 * before releasing the temporary scratch buffer and its transient gradient entries.
 */
export function prewarmCreatureRenderer(
  specs: readonly CreatureRenderSpec[],
  sizes: readonly number[] = [64],
  targetCtx?: CanvasRenderingContext2D | null,
): number {
  if (!isSafeCreatureArray(specs) || !isSafeCreatureArray(sizes)) {
    return 0;
  }
  const specsLimit = safeCreatureBoundedLength(specs, MAX_PREWARM_SPECS);
  const sizesLimit = safeCreatureBoundedLength(sizes, MAX_PREWARM_SIZES);
  if (specsLimit === 0 || sizesLimit === 0) {
    return 0;
  }

  const validSizes: number[] = [];
  for (let i = 0; i < sizesLimit; i += 1) {
    if (!safeCreatureHasIndex(sizes, i)) continue;
    const s = safeCreatureProp<unknown>(sizes, String(i), Number.NaN);
    if (typeof s === 'number' && Number.isFinite(s) && s > 0 && Number.isFinite(s * 2)) {
      validSizes.push(s);
    }
  }
  if (validSizes.length === 0) {
    return 0;
  }

  // Snapshot bounded valid specs once so downstream passes never re-read sparse/revoked inputs.
  const validSpecs: CreatureRenderSpec[] = [];
  const seenSpecies = new Set<string>();
  for (let i = 0; i < specsLimit; i += 1) {
    if (!safeCreatureHasIndex(specs, i)) continue;
    const rawSpec = safeCreatureProp<unknown>(specs, String(i), null);
    if (!isSafeCreatureRecord(rawSpec)) {
      continue;
    }
    const rawId = safeCreatureProp<unknown>(rawSpec, 'speciesId', '');
    // R69-B9J ([R164-5]): Truncate oversized speciesId <= 128 before storing in validSpecs/seen Set to prevent 800MB key amplification
    const safeId =
      typeof rawId === 'string'
        ? rawId.length <= MAX_SPECIES_CACHE_KEY_LEN
          ? rawId
          : rawId.slice(0, MAX_SPECIES_CACHE_KEY_LEN)
        : '';
    const safeClan = resolveSafeClan(safeCreatureProp<CreatureRenderSpec['clan']>(rawSpec, 'clan', 'corrode'));
    const safeElement = resolveSafeElement(safeCreatureProp<CreatureRenderSpec['element']>(rawSpec, 'element', 'metal'));
    const safeBoss = Boolean(safeCreatureProp<unknown>(rawSpec, 'isBoss', false));
    const safeFacing = safeCreatureProp<unknown>(rawSpec, 'facing', 'right') === 'left' ? 'left' : 'right';
    const rawAffixes = safeCreatureProp<unknown>(rawSpec, 'affixes', undefined);
    let safeAffixes: string[] | undefined;
    if (isSafeCreatureArray(rawAffixes)) {
      const aLimit = safeCreatureBoundedLength(rawAffixes, MAX_CREATURE_AFFIXES);
      const list: string[] = [];
      for (let j = 0; j < aLimit; j += 1) {
        if (!safeCreatureHasIndex(rawAffixes, j)) continue;
        const a = safeCreatureProp<unknown>(rawAffixes, String(j), undefined);
        if (typeof a === 'string') list.push(a);
      }
      if (list.length > 0) safeAffixes = list;
    }
    validSpecs.push({
      speciesId: safeId,
      clan: safeClan,
      element: safeElement,
      isBoss: safeBoss,
      facing: safeFacing,
      hitFlash: 0,
      undiscovered: false,
      ...(safeAffixes !== undefined ? { affixes: safeAffixes } : {}),
    });
    if (safeId.length <= MAX_SPECIES_CACHE_KEY_LEN && !seenSpecies.has(safeId)) {
      seenSpecies.add(safeId);
      deriveSpeciesGenome(safeId);
    }
  }
  if (validSpecs.length === 0) {
    return 0;
  }

  // Direct targetCtx prewarm: populate gradientCacheByCtx on the live context without
  // mutating visible pixels (0x0 clip inside save/restore) and without throwaway canvases.
  // Require full save/restore + beginPath/rect/clip support; if targetCtx is a minimal stub
  // lacking clipping primitives, NEVER draw unclipped onto the visible context—fall back to
  // an isolated offscreen scratch canvas (or skip safely if offscreen 2D is unavailable).
  let canClipTargetCtx = false;
  if (targetCtx != null && hasCreatureDrawPrimitives(targetCtx)) {
    try {
      canClipTargetCtx =
        typeof targetCtx.rect === 'function' && typeof targetCtx.clip === 'function';
    } catch {
      canClipTargetCtx = false;
    }
  }

  if (canClipTargetCtx && targetCtx != null) {
    let warmed = 0;
    const seen = new Set<string>();
    const prevBypass = SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache;
    let saved = false;
    try {
      targetCtx.save();
      saved = true;
      SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache = true;
      targetCtx.beginPath();
      targetCtx.rect(0, 0, 0, 0);
      targetCtx.clip();
      for (const spec of validSpecs) {
        const safeId = spec.speciesId;
        const safeClan = spec.clan;
        const safeElement = spec.element;
        for (const size of validSizes) {
          const key = `${safeId.length}:${safeId}|${safeClan}|${safeElement}|${spec.isBoss ? 1 : 0}|${size}`;
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          drawCreatureDirect(targetCtx, spec, 0, 0, size, 0);
          warmed += 1;
        }
      }
    } catch {
      return warmed;
    } finally {
      SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache = prevBypass;
      if (saved) {
        try {
          targetCtx.restore();
        } catch {
          // Degrade cleanly if targetCtx.restore() throws on a hostile or lost context.
        }
      }
    }
    return warmed;
  }

  if (
    typeof document !== 'object' ||
    document === null ||
    typeof document.createElement !== 'function'
  ) {
    return 0;
  }

  // Fallback without clip-capable targetCtx: run ONLY a single minimal-size offscreen pass per
  // unique spec (avoiding redundant multi-size draws onto a throwaway canvas), then release.
  let minimalSize = validSizes[0]!;
  for (let i = 1; i < validSizes.length; i += 1) {
    if (validSizes[i]! < minimalSize) {
      minimalSize = validSizes[i]!;
    }
  }
  const safeMinimalSize = Math.min(MAX_RENDER_CANVAS_SIZE, minimalSize);
  const dim = Math.min(MAX_RENDER_CANVAS_SIZE, Math.max(32, Math.ceil(safeMinimalSize * 1.15)));
  if (!Number.isFinite(dim) || dim <= 0) {
    return 0;
  }
  let scratch: HTMLCanvasElement | null = null;
  try {
    scratch = document.createElement('canvas');
  } catch {
    return 0;
  }
  if (scratch == null || typeof scratch !== 'object') {
    return 0;
  }
  let getContextFn: HTMLCanvasElement['getContext'] | undefined;
  try {
    const candidate = scratch.getContext;
    if (typeof candidate === 'function') {
      getContextFn = candidate;
    }
  } catch {
    getContextFn = undefined;
  }
  if (getContextFn === undefined) {
    releaseOffscreenCanvas(scratch);
    return 0;
  }

  let ctx: CanvasRenderingContext2D | null = null;
  let warmed = 0;
  const seen = new Set<string>();
  const prevBypass = SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache;
  try {
    scratch.width = dim;
    scratch.height = dim;
    const rawCtx = getContextFn.call(scratch, '2d');
    if (!hasCreatureDrawPrimitives(rawCtx)) {
      return 0;
    }
    ctx = rawCtx;
    SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache = true;
    for (const spec of validSpecs) {
      const safeId = spec.speciesId;
      const safeClan = spec.clan;
      const safeElement = spec.element;
      const key = `${safeId.length}:${safeId}|${safeClan}|${safeElement}|${spec.isBoss ? 1 : 0}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const warmSpec = spec;
      const clearRectFn = ctx.clearRect;
      if (typeof clearRectFn === 'function') {
        clearRectFn.call(ctx, 0, 0, dim, dim);
      }
      drawCreatureDirect(ctx, warmSpec, dim / 2, dim / 2, safeMinimalSize, 0);
      warmed += 1;
    }
  } catch {
    return warmed;
  } finally {
    SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache = prevBypass;
    if (ctx) {
      releaseCreatureContextCache(ctx);
    }
    releaseOffscreenCanvas(scratch);
  }
  return warmed;
}
