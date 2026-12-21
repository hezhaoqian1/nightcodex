/**
 * Locked color palette and WCAG 2.1 contrast utilities for Nightcodex (夜谱).
 * Single source of truth shared across procedural Canvas/Phaser renderers and DOM HUD.
 * Aesthetic: Eastern fantasy nocturnal ruins — deep indigo grounds + warm amber lantern accents,
 * ink-and-jade creature layers, colorblind-safe luminance and shape redundancy.
 */

import type { Clan, Element } from '../sim/index';

export type ElementId = Element;
export type ClanId = Clan;

export const ELEMENT_LABELS: Readonly<Record<ElementId, string>> = Object.freeze({
  metal: '金',
  wood: '木',
  water: '水',
  fire: '火',
  earth: '土',
});

export const CLAN_LABELS: Readonly<
  Record<ClanId, { readonly name: string; readonly short: string; readonly motif: string }>
> = Object.freeze({
  corrode: Object.freeze({ name: '蚀渊族', short: '蚀', motif: '裂缺双弧与侵蚀浮珠' }),
  seal: Object.freeze({ name: '刻印族', short: '印', motif: '方印重框与悬矩玉符' }),
  echo: Object.freeze({ name: '幽鸣族', short: '鸣', motif: '双弦月环与共鸣音片' }),
  ember: Object.freeze({ name: '残薪族', short: '烬', motif: '三棱残炬与升腾火星' }),
});

/**
 * Foreground text/label tokens below (excluding decorative/non-text `amberMuted` `#A97434`)
 * are verified >= 4.5:1 (WCAG AA) against bgAbyss, bgIndigo, bgPanel, and bgElevated.
 * `amberMuted` is strictly decorative/non-text (bronze patina rings, subtle altar/floor inlays);
 * use `amberBright` or `textPrimary` for 13-model >= 4.5:1 text on `bgElevated`.
 * Structural borderStrong is verified >= 3.0:1 against all four dark surfaces.
 */
export const PALETTE = Object.freeze({
  // Deep indigo nocturnal surfaces
  bgAbyss: '#0B0F1A',
  bgIndigo: '#12192B',
  bgPanel: '#192238',
  bgElevated: '#222E4A',
  borderSubtle: '#324264',
  borderStrong: '#657BA8',

  // Layered ink-and-jade material ramp (creatures & carved ruins)
  inkDeep: '#0E1422',
  inkMid: '#1F2B44',
  inkWash: '#2B3A5C',
  jadeDark: '#234E52',
  jadeMid: '#3C7E7B',
  jadeBright: '#7AD4C8',

  // Restrained parchment & moonlit typography
  textPrimary: '#EDE6D6',
  textSecondary: '#B9C4D8',
  textMuted: '#8F9EB8',
  textOnAmber: '#101522',

  // Warm amber focal accents & colorblind-safe semantic colors
  amberPrimary: '#E2A44F',
  amberBright: '#F2C57C',
  amberMuted: '#A97434',
  allyTeal: '#68C3B7',
  foeOchre: '#DF8466',
  dangerCoral: '#E68D80',
  weaknessViolet: '#B79AE8',

  // WuXing (五行) nocturnal mineral pigments
  elMetal: '#D6DCE8',
  elWood: '#88C999',
  elWater: '#6DBAE0',
  elFire: '#EB955B',
  elEarth: '#CBB27A',

  // Four-clan trim accents (paired with distinct structural silhouettes)
  clanCorrode: '#8AC7A4',
  clanSeal: '#E2A44F',
  clanEcho: '#8CB4EC',
  clanEmber: '#E68C67',
} as const);

export type PaletteKey = keyof typeof PALETTE;

export const ELEMENT_COLORS: Readonly<Record<ElementId, string>> = Object.freeze({
  metal: PALETTE.elMetal,
  wood: PALETTE.elWood,
  water: PALETTE.elWater,
  fire: PALETTE.elFire,
  earth: PALETTE.elEarth,
});

export const CLAN_COLORS: Readonly<Record<ClanId, string>> = Object.freeze({
  corrode: PALETTE.clanCorrode,
  seal: PALETTE.clanSeal,
  echo: PALETTE.clanEcho,
  ember: PALETTE.clanEmber,
});

export interface RgbTuple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const MAX_HEX_TO_RGB_CACHE = 256;
const HEX_TO_RGB_CACHE = new Map<string, Readonly<RgbTuple>>();

const ALPHA_QUANT_STEPS = 1000;
const ALPHA_FIXED_STRINGS: (string | undefined)[] = new Array(ALPHA_QUANT_STEPS + 1);

interface PaletteAlphaTable {
  readonly rgbPrefix: string;
  readonly slots: (string | undefined)[];
}

interface AlphaTableEntry {
  readonly table: PaletteAlphaTable;
  readonly upper: string;
  readonly lower: string;
  readonly exactAliases: string[];
}

const MAX_DYNAMIC_ALPHA_TABLES = 256;
const MAX_EXACT_ALIASES_PER_ALPHA_TABLE = 4;
const MAX_REGISTER_ALPHA_HEXES = 1024;
const HAS_OWN = Object.prototype.hasOwnProperty;

const PALETTE_ALPHA_TABLES = new Map<string, PaletteAlphaTable>();
const PINNED_ALPHA_TABLES = new Map<string, AlphaTableEntry>();
const DYNAMIC_ALPHA_TABLES = new Map<string, AlphaTableEntry>();

const MAX_WITH_ALPHA_CACHE = 1024;
const WITH_ALPHA_CACHE = new Map<string, string>();

function formatQuantizedAlpha(q: number): string {
  const cached = ALPHA_FIXED_STRINGS[q];
  if (cached !== undefined) {
    return cached;
  }
  const formatted = (q / ALPHA_QUANT_STEPS).toFixed(3);
  ALPHA_FIXED_STRINGS[q] = formatted;
  return formatted;
}

const FALLBACK_INK_RGB: Readonly<RgbTuple> = Object.freeze({ r: 14, g: 20, b: 34 });
const FALLBACK_INK_NUM = 0x0e1422;
const MAX_HEX_INPUT_LEN = 64;
const VALID_BARE_HEX6_RE = /^[0-9A-Fa-f]{6}$/;

export function hexToRgb(hex: string): RgbTuple {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length > MAX_HEX_INPUT_LEN) {
    return FALLBACK_INK_RGB;
  }
  const direct = HEX_TO_RGB_CACHE.get(hex);
  if (direct !== undefined) {
    return direct;
  }
  const trimmed = hex.trim();
  const clean = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (!VALID_BARE_HEX6_RE.test(clean)) {
    return FALLBACK_INK_RGB;
  }
  const canonical = `#${clean.toUpperCase()}`;
  const canonicalHit = HEX_TO_RGB_CACHE.get(canonical);
  if (canonicalHit !== undefined) {
    return canonicalHit;
  }
  const num = Number.parseInt(clean, 16);
  const rgb: Readonly<RgbTuple> = Object.freeze({
    r: (num >> 16) & 0xff,
    g: (num >> 8) & 0xff,
    b: num & 0xff,
  });
  if (HEX_TO_RGB_CACHE.size >= MAX_HEX_TO_RGB_CACHE) {
    const oldestKey = HEX_TO_RGB_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      HEX_TO_RGB_CACHE.delete(oldestKey);
    }
  }
  HEX_TO_RGB_CACHE.set(canonical, rgb);
  return rgb;
}

const VALID_HEX6_RE = /^#[0-9A-Fa-f]{6}$/;

function registerAlphaTableAlias(entry: AlphaTableEntry, hex: string): void {
  if (hex === entry.upper || hex === entry.lower) {
    return;
  }
  if (entry.exactAliases.length >= MAX_EXACT_ALIASES_PER_ALPHA_TABLE) {
    const evictedAlias = entry.exactAliases.shift();
    if (evictedAlias !== undefined) {
      PALETTE_ALPHA_TABLES.delete(evictedAlias);
    }
  }
  entry.exactAliases.push(hex);
  PALETTE_ALPHA_TABLES.set(hex, entry.table);
}

function evictOldestDynamicAlphaTable(): void {
  const oldest = DYNAMIC_ALPHA_TABLES.entries().next().value;
  if (oldest === undefined) {
    return;
  }
  const [canonical, entry] = oldest;
  DYNAMIC_ALPHA_TABLES.delete(canonical);
  PALETTE_ALPHA_TABLES.delete(entry.upper);
  if (entry.lower !== entry.upper) {
    PALETTE_ALPHA_TABLES.delete(entry.lower);
  }
  for (let i = 0; i < entry.exactAliases.length; i += 1) {
    const alias = entry.exactAliases[i];
    if (alias !== undefined) {
      PALETTE_ALPHA_TABLES.delete(alias);
    }
  }
}

function registerAlphaTableHexInternal(hex: string, pinned: boolean): void {
  if (typeof hex !== 'string' || hex.length !== 7 || !VALID_HEX6_RE.test(hex)) {
    return;
  }
  // Fast idempotent path: whenever `hex` is present, its canonical upper & lower keys are too.
  if (PALETTE_ALPHA_TABLES.has(hex)) {
    return;
  }
  const upper = hex.toUpperCase();
  const existing = PINNED_ALPHA_TABLES.get(upper) ?? DYNAMIC_ALPHA_TABLES.get(upper);
  if (existing !== undefined) {
    registerAlphaTableAlias(existing, hex);
    return;
  }
  if (!pinned && DYNAMIC_ALPHA_TABLES.size >= MAX_DYNAMIC_ALPHA_TABLES) {
    evictOldestDynamicAlphaTable();
  }
  const lower = hex.toLowerCase();
  const { r, g, b } = hexToRgb(upper);
  const table: PaletteAlphaTable = {
    rgbPrefix: `rgba(${r}, ${g}, ${b}, `,
    slots: new Array<string | undefined>(ALPHA_QUANT_STEPS + 1),
  };
  const entry: AlphaTableEntry = {
    table,
    upper,
    lower,
    exactAliases: [],
  };
  if (pinned) {
    PINNED_ALPHA_TABLES.set(upper, entry);
  } else {
    DYNAMIC_ALPHA_TABLES.set(upper, entry);
  }
  PALETTE_ALPHA_TABLES.set(upper, table);
  if (lower !== upper) {
    PALETTE_ALPHA_TABLES.set(lower, table);
  }
  if (hex !== upper && hex !== lower) {
    entry.exactAliases.push(hex);
    PALETTE_ALPHA_TABLES.set(hex, table);
  }
}

/**
 * Registers any valid `#RRGGBB` color into Tier-1 `PALETTE_ALPHA_TABLES` for
 * zero-churn `withAlpha()` lookups across uppercase, lowercase, and bounded exact casing aliases.
 * Built-in `PALETTE` tokens are permanently pinned; dynamic tables are bounded FIFO at
 * `MAX_DYNAMIC_ALPHA_TABLES` (256) so memory stays strictly bounded while evicted colors
 * fall through seamlessly to Tier-2 `WITH_ALPHA_CACHE`.
 * Safe and idempotent; ignores invalid or non-string inputs without throwing.
 */
export function registerAlphaTableHex(hex: string): void {
  registerAlphaTableHexInternal(hex, false);
}

/**
 * Batch-registers valid `#RRGGBB` colors into Tier-1 `PALETTE_ALPHA_TABLES`.
 * Fails closed against revoked Proxies, throwing getters, and huge sparse arrays
 * by bounding own-index scans to `MAX_REGISTER_ALPHA_HEXES` (1024).
 */
export function registerAlphaTableHexes(hexes: readonly string[]): void {
  let isArr = false;
  try {
    isArr = Array.isArray(hexes);
  } catch {
    return;
  }
  if (!isArr) {
    return;
  }
  let rawLength: unknown;
  try {
    rawLength = hexes.length;
  } catch {
    return;
  }
  if (typeof rawLength !== 'number' || !Number.isFinite(rawLength) || rawLength <= 0) {
    return;
  }
  const limit = Math.min(Math.floor(rawLength), MAX_REGISTER_ALPHA_HEXES);
  for (let i = 0; i < limit; i += 1) {
    let hasOwn = false;
    try {
      hasOwn = HAS_OWN.call(hexes, i);
    } catch {
      continue;
    }
    if (!hasOwn) {
      continue;
    }
    let hex: unknown;
    try {
      hex = hexes[i];
    } catch {
      continue;
    }
    if (typeof hex === 'string') {
      registerAlphaTableHexInternal(hex, false);
    }
  }
}

for (const hex of Object.values(PALETTE)) {
  registerAlphaTableHexInternal(hex, true);
}

function formatInkDeepWithQuantizedAlpha(q: number): string {
  const table = PALETTE_ALPHA_TABLES.get(PALETTE.inkDeep);
  if (table !== undefined) {
    const cached = table.slots[q];
    if (cached !== undefined) {
      return cached;
    }
    const rgba = `${table.rgbPrefix}${formatQuantizedAlpha(q)})`;
    table.slots[q] = rgba;
    return rgba;
  }
  return `rgba(${FALLBACK_INK_RGB.r}, ${FALLBACK_INK_RGB.g}, ${FALLBACK_INK_RGB.b}, ${formatQuantizedAlpha(q)})`;
}

export function hexToNumber(hex: string): number {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length > MAX_HEX_INPUT_LEN) {
    return FALLBACK_INK_NUM;
  }
  const trimmed = hex.trim();
  const clean = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (!VALID_BARE_HEX6_RE.test(clean)) {
    return FALLBACK_INK_NUM;
  }
  return Number.parseInt(clean, 16);
}

export function withAlpha(hex: string, alpha: number): string {
  const clamped = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 0;
  const scaled = clamped * ALPHA_QUANT_STEPS;
  const rounded = Math.round(scaled);
  // Preserve 100% IEEE-754 parity with clamped.toFixed(3) on exact half-millesimal ties (e.g. 0.1455 -> 0.145)
  const q =
    rounded - scaled === 0.5
      ? Math.round(Number(clamped.toFixed(3)) * ALPHA_QUANT_STEPS)
      : rounded;

  if (typeof hex !== 'string' || hex.length === 0 || hex.length > MAX_HEX_INPUT_LEN) {
    return formatInkDeepWithQuantizedAlpha(q);
  }

  // Tier 1: Zero-churn per-hex quantized lookup table for all locked PALETTE tokens
  // (0 Map.delete, 0 Map.set, 0 toFixed() after warm-up, 0 evictions under VFX alpha floods)
  const paletteTable = PALETTE_ALPHA_TABLES.get(hex);
  if (paletteTable !== undefined) {
    const cached = paletteTable.slots[q];
    if (cached !== undefined) {
      return cached;
    }
    const rgba = `${paletteTable.rgbPrefix}${formatQuantizedAlpha(q)})`;
    paletteTable.slots[q] = rgba;
    return rgba;
  }

  // Validate & canonicalize BEFORE building cacheKey so invalid inputs never allocate keys
  // and whitespace/casing variants share one entry (or hit Tier 1 after trimming).
  const trimmed = hex.trim();
  const clean = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (!VALID_BARE_HEX6_RE.test(clean)) {
    return formatInkDeepWithQuantizedAlpha(q);
  }
  const canonical = `#${clean.toUpperCase()}`;
  const trimmedPaletteTable = PALETTE_ALPHA_TABLES.get(canonical);
  if (trimmedPaletteTable !== undefined) {
    const slotCached = trimmedPaletteTable.slots[q];
    if (slotCached !== undefined) {
      return slotCached;
    }
    const rgba = `${trimmedPaletteTable.rgbPrefix}${formatQuantizedAlpha(q)})`;
    trimmedPaletteTable.slots[q] = rgba;
    return rgba;
  }

  // Tier 2: Bounded 1024-entry LRU cache for arbitrary non-PALETTE hex colors
  const clampedFixed = formatQuantizedAlpha(q);
  const cacheKey = `${canonical}|${clampedFixed}`;
  const cached = WITH_ALPHA_CACHE.get(cacheKey);
  if (cached !== undefined) {
    if (WITH_ALPHA_CACHE.size > 1) {
      WITH_ALPHA_CACHE.delete(cacheKey);
      WITH_ALPHA_CACHE.set(cacheKey, cached);
    }
    return cached;
  }
  const { r, g, b } = hexToRgb(canonical);
  const rgba = `rgba(${r}, ${g}, ${b}, ${clampedFixed})`;
  if (WITH_ALPHA_CACHE.size >= MAX_WITH_ALPHA_CACHE) {
    const oldestKey = WITH_ALPHA_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      WITH_ALPHA_CACHE.delete(oldestKey);
    }
  }
  WITH_ALPHA_CACHE.set(cacheKey, rgba);
  return rgba;
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (
    0.2126 * channelToLinear(r) +
    0.7152 * channelToLinear(g) +
    0.0722 * channelToLinear(b)
  );
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

export const PALETTE_NUM: Readonly<Record<PaletteKey, number>> = Object.freeze({
  bgAbyss: hexToNumber(PALETTE.bgAbyss),
  bgIndigo: hexToNumber(PALETTE.bgIndigo),
  bgPanel: hexToNumber(PALETTE.bgPanel),
  bgElevated: hexToNumber(PALETTE.bgElevated),
  borderSubtle: hexToNumber(PALETTE.borderSubtle),
  borderStrong: hexToNumber(PALETTE.borderStrong),
  inkDeep: hexToNumber(PALETTE.inkDeep),
  inkMid: hexToNumber(PALETTE.inkMid),
  inkWash: hexToNumber(PALETTE.inkWash),
  jadeDark: hexToNumber(PALETTE.jadeDark),
  jadeMid: hexToNumber(PALETTE.jadeMid),
  jadeBright: hexToNumber(PALETTE.jadeBright),
  textPrimary: hexToNumber(PALETTE.textPrimary),
  textSecondary: hexToNumber(PALETTE.textSecondary),
  textMuted: hexToNumber(PALETTE.textMuted),
  textOnAmber: hexToNumber(PALETTE.textOnAmber),
  amberPrimary: hexToNumber(PALETTE.amberPrimary),
  amberBright: hexToNumber(PALETTE.amberBright),
  amberMuted: hexToNumber(PALETTE.amberMuted),
  allyTeal: hexToNumber(PALETTE.allyTeal),
  foeOchre: hexToNumber(PALETTE.foeOchre),
  dangerCoral: hexToNumber(PALETTE.dangerCoral),
  weaknessViolet: hexToNumber(PALETTE.weaknessViolet),
  elMetal: hexToNumber(PALETTE.elMetal),
  elWood: hexToNumber(PALETTE.elWood),
  elWater: hexToNumber(PALETTE.elWater),
  elFire: hexToNumber(PALETTE.elFire),
  elEarth: hexToNumber(PALETTE.elEarth),
  clanCorrode: hexToNumber(PALETTE.clanCorrode),
  clanSeal: hexToNumber(PALETTE.clanSeal),
  clanEcho: hexToNumber(PALETTE.clanEcho),
  clanEmber: hexToNumber(PALETTE.clanEmber),
});
