/**
 * Five-floor procedural dungeon visual theme specifications and surface motif
 * renderers for Nightcodex (夜谱).
 *
 * Pure presentation layer:
 * - Strictly deterministic visual hashing (zero simulation logic, zero gameplay RNG).
 * - Zero external assets (100% Canvas2D procedural stone, reliefs, moss, and mineral veins).
 * - Zero per-frame heap allocations inside draw routines.
 * - Floor 1 (`courtyard`) locks 100% to existing `PALETTE` tokens for full baseline parity;
 *   Floors 2-5 shift both hue/material palette AND grayscale-distinguishable stone geometry
 *   while maintaining WCAG 2.1 AA contrast against all foreground HUD/creature/marker tokens.
 */

import { PALETTE, withAlpha } from './palette';
import { TILE_METRICS, hashVisualSeed } from './coords';

export type FloorNumber = 1 | 2 | 3 | 4 | 5;

export type FloorThemeId =
  | 'courtyard'
  | 'cloister'
  | 'seal_court'
  | 'aqueduct'
  | 'bell_gallery';

export type FloorSurfaceMotif =
  | 'flagstone'
  | 'stele_slab'
  | 'seal_grid'
  | 'aqueduct_grate'
  | 'bell_arc';

export interface FloorThemePalette {
  /** Unexplored void, viewport backdrop, vignette edge, and cast shadow ink. */
  readonly abyssBg: string;
  /** Subtle micro-glint dust tone used by single-tile `drawHiddenTile` rendering (skipped in batched viewport static caches where hidden tiles inherit solid `abyssBg`). */
  readonly abyssGlint: string;
  /** Primary walkable floor stone base (strictly dark L < 0.015). */
  readonly floorBase: string;
  /** Secondary tonal wash blended across individual stone slabs (strictly dark L <= 0.022). */
  readonly floorWash: string;
  /** South-facing 2.5D masonry wall face (strictly dark L <= 0.022, L >= floorWash). */
  readonly wallFace: string;
  /** Raised non-walkable top stone coping cap of wall tiles (2.5D step L ≈ 0.041–0.044). */
  readonly wallCap: string;
  /** Deep shadow/mortar ink inside wall joints and carved reliefs. */
  readonly wallShadowInk: string;
  /** Subtle interior bevels, mortar lips, and recessed relief highlights. */
  readonly wallTrimSubtle: string;
  /** Crisp upper/overhang coping highlights (WCAG 1.4.11 >= 3.0:1 on dark grounds). */
  readonly wallTrimStrong: string;
  /** High-contrast moonlit border rim where walls meet walkable corridors. */
  readonly wallRimColor: string;
  /** Deep organic moss, bronze patina, or damp conduit shadow flecks. */
  readonly accentDark: string;
  /** Mid-tone lichen, weathered patina, or mineral runoff flecks. */
  readonly accentMid: string;
  /** Subtle hairline mineral vein / ceremonial inlay glint (drawn at low alpha). */
  readonly accentBright: string;
  /** Sharp stone fracture & mortar groove ink. */
  readonly crackInk: string;
  /** Warm lantern sconce outer core (consistent lantern readability across all floors). */
  readonly lanternCorePrimary: string;
  /** Warm lantern sconce bright inner core. */
  readonly lanternCoreBright: string;
  /** Dimmed lantern core under explored fog memory. */
  readonly lanternCoreMuted: string;
}

export interface FloorMinimapPalette {
  /** Unexplored fog backdrop matching the floor's abyss ink. */
  readonly bg: string;
  /** Currently visible wall cells on the minimap. */
  readonly wallVisible: string;
  /** Explored-fog memory wall cells on the minimap. */
  readonly wallExplored: string;
  /** Currently visible walkable floor cells on the minimap. */
  readonly floorVisible: string;
  /** Explored-fog memory walkable floor cells on the minimap. */
  readonly floorExplored: string;
  /** High-contrast visible wall-to-floor perimeter outline color. */
  readonly wallRim: string;
  /** Precomputed explored-fog wall-to-floor perimeter outline color (`0.88` on 1F, `0.72` on 2F–5F). */
  readonly wallRimExplored: string;
  /** Precomputed warm lantern tint for lit walkable minimap cells. */
  readonly floorLantern: string;
}

export interface FloorThemeSpec {
  readonly floor: FloorNumber;
  readonly id: FloorThemeId;
  /** Canonical Chinese floor title aligned with `FLOOR_TITLES` in `src/ui/liveAdapter.ts`. */
  readonly title: string;
  readonly englishTitle: string;
  readonly motif: FloorSurfaceMotif;
  readonly palette: FloorThemePalette;
}

const SLAB_WASH_ALPHAS = [0, 0.28, 0.56] as const;

export const FLOOR_THEMES: Readonly<Record<FloorNumber, FloorThemeSpec>> = Object.freeze({
  1: Object.freeze({
    floor: 1,
    id: 'courtyard',
    title: '残灯外庭',
    englishTitle: 'Outer Lantern Courtyard',
    motif: 'flagstone',
    palette: Object.freeze({
      abyssBg: PALETTE.bgAbyss,
      abyssGlint: PALETTE.inkMid,
      floorBase: PALETTE.bgIndigo,
      floorWash: PALETTE.bgPanel,
      wallFace: PALETTE.bgPanel,
      wallCap: PALETTE.inkWash,
      wallShadowInk: PALETTE.inkDeep,
      wallTrimSubtle: PALETTE.borderSubtle,
      wallTrimStrong: PALETTE.borderStrong,
      wallRimColor: PALETTE.textMuted,
      accentDark: PALETTE.jadeDark,
      accentMid: PALETTE.jadeMid,
      accentBright: PALETTE.jadeBright,
      crackInk: PALETTE.bgAbyss,
      lanternCorePrimary: PALETTE.amberPrimary,
      lanternCoreBright: PALETTE.amberBright,
      lanternCoreMuted: PALETTE.amberMuted,
    }),
  }),
  2: Object.freeze({
    floor: 2,
    id: 'cloister',
    title: '残碑回廊',
    englishTitle: 'Broken Stele Cloister',
    motif: 'stele_slab',
    palette: Object.freeze({
      abyssBg: '#08090B',
      abyssGlint: '#2A2C30',
      floorBase: '#141414',
      floorWash: '#1E2023',
      wallFace: '#202225',
      wallCap: '#383A3E',
      wallShadowInk: '#101113',
      wallTrimSubtle: '#4A4F56',
      wallTrimStrong: '#7E8791',
      wallRimColor: '#BCC3CA',
      accentDark: '#2C423B',
      accentMid: '#587A6D',
      accentBright: '#8CB5A4',
      crackInk: '#0A0B0C',
      lanternCorePrimary: PALETTE.amberPrimary,
      lanternCoreBright: PALETTE.amberBright,
      lanternCoreMuted: PALETTE.amberMuted,
    }),
  }),
  3: Object.freeze({
    floor: 3,
    id: 'seal_court',
    title: '镇碑古庭',
    englishTitle: "Warden's Seal Court",
    motif: 'seal_grid',
    palette: Object.freeze({
      abyssBg: '#120C08',
      abyssGlint: '#37291E',
      floorBase: '#1F150E',
      floorWash: '#291E15',
      wallFace: '#2B2017',
      wallCap: '#48372A',
      wallShadowInk: '#16100B',
      wallTrimSubtle: '#5B4635',
      wallTrimStrong: '#A89072',
      wallRimColor: '#C8B59B',
      accentDark: '#4D3722',
      accentMid: '#94785A',
      accentBright: PALETTE.amberPrimary,
      crackInk: '#0F0A07',
      lanternCorePrimary: PALETTE.amberPrimary,
      lanternCoreBright: PALETTE.amberBright,
      lanternCoreMuted: PALETTE.amberMuted,
    }),
  }),
  4: Object.freeze({
    floor: 4,
    id: 'aqueduct',
    title: '蚀渊暗渠',
    englishTitle: 'Corroding Abyss Aqueduct',
    motif: 'aqueduct_grate',
    palette: Object.freeze({
      abyssBg: '#071212',
      abyssGlint: '#17302E',
      floorBase: '#0C1B1A',
      floorWash: '#112523',
      wallFace: '#122725',
      wallCap: '#21403C',
      wallShadowInk: '#091716',
      wallTrimSubtle: '#2A4F4A',
      wallTrimStrong: '#528F82',
      wallRimColor: '#86BFA8',
      accentDark: '#1F4B43',
      accentMid: PALETTE.jadeMid,
      accentBright: PALETTE.clanCorrode,
      crackInk: '#071110',
      lanternCorePrimary: PALETTE.amberPrimary,
      lanternCoreBright: PALETTE.amberBright,
      lanternCoreMuted: PALETTE.amberMuted,
    }),
  }),
  5: Object.freeze({
    floor: 5,
    id: 'bell_gallery',
    title: '幽鸣钟廊',
    englishTitle: 'Resonant Bell Gallery',
    motif: 'bell_arc',
    palette: Object.freeze({
      abyssBg: '#0E0A16',
      abyssGlint: '#332546',
      floorBase: '#181222',
      floorWash: '#241B32',
      wallFace: '#251C34',
      wallCap: '#423257',
      wallShadowInk: '#120D1B',
      wallTrimSubtle: '#4E3B63',
      wallTrimStrong: '#8E73AB',
      wallRimColor: '#B8A6CC',
      accentDark: '#4B2F4A',
      accentMid: '#7A5B8F',
      accentBright: PALETTE.clanEcho,
      crackInk: '#0C0813',
      lanternCorePrimary: PALETTE.amberPrimary,
      lanternCoreBright: PALETTE.amberBright,
      lanternCoreMuted: PALETTE.amberMuted,
    }),
  }),
});

function buildMinimapPalette(floor: FloorNumber, p: FloorThemePalette): FloorMinimapPalette {
  return Object.freeze({
    bg: p.abyssBg,
    wallVisible: p.wallCap,
    wallExplored: p.abyssGlint,
    floorVisible: p.floorWash,
    floorExplored: p.floorBase,
    wallRim: p.wallRimColor,
    wallRimExplored: withAlpha(p.wallRimColor, floor === 1 ? 0.88 : 0.72),
    floorLantern: withAlpha(p.lanternCorePrimary, 0.24),
  });
}

const FLOOR_MINIMAP_PALETTES: Readonly<Record<FloorNumber, FloorMinimapPalette>> = Object.freeze({
  1: buildMinimapPalette(1, FLOOR_THEMES[1].palette),
  2: buildMinimapPalette(2, FLOOR_THEMES[2].palette),
  3: buildMinimapPalette(3, FLOOR_THEMES[3].palette),
  4: buildMinimapPalette(4, FLOOR_THEMES[4].palette),
  5: buildMinimapPalette(5, FLOOR_THEMES[5].palette),
});

/**
 * Normalizes any raw floor index into the canonical 5-floor campaign range `1..5`.
 * Degenerate or non-finite values (`undefined`, `NaN`, `0`, negatives) safely fall back to `1`;
 * deep floors above `5` clamp cleanly to `5`.
 */
export function resolveFloorNumber(floor?: number): FloorNumber {
  if (typeof floor !== 'number' || !Number.isFinite(floor)) {
    return 1;
  }
  const n = Math.floor(floor);
  if (n <= 1) {
    return 1;
  }
  if (n >= 5) {
    return 5;
  }
  return n as FloorNumber;
}

/**
 * Returns the frozen theme specification for a given dungeon floor (defaulting to Floor 1).
 */
export function getFloorTheme(floor?: number): FloorThemeSpec {
  return FLOOR_THEMES[resolveFloorNumber(floor)];
}

/**
 * Returns the pre-frozen, zero-allocation minimap color palette for a given dungeon floor
 * (defaulting to Floor 1, whose tokens match `PALETTE` minimap colors 1:1).
 */
export function getFloorMinimapPalette(floor?: number): FloorMinimapPalette {
  return FLOOR_MINIMAP_PALETTES[resolveFloorNumber(floor)];
}

const SEED_PREFIX_FLOOR_1 = hashVisualSeed('floor:f1:');
const SEED_PREFIX_FLOOR_2 = hashVisualSeed('floor:f2:');
const SEED_PREFIX_FLOOR_3 = hashVisualSeed('floor:f3:');
const SEED_PREFIX_FLOOR_4 = hashVisualSeed('floor:f4:');
const SEED_PREFIX_FLOOR_5 = hashVisualSeed('floor:f5:');
const SEED_PREFIX_BELL_RING = hashVisualSeed('bell_ring:');

/** Module-level synchronous Mulberry32 state for zero-allocation tile visual RNG. */
let tileRngState = 0;

function seedTileRng(seed: number): void {
  tileRngState = seed >>> 0;
}

function nextTileRng(): number {
  tileRngState = (tileRngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(tileRngState ^ (tileRngState >>> 15), 1 | tileRngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function hashFnvInt(hash: number, value: number): number {
  let h = hash;
  let n = value;
  if (n < 0) {
    h ^= 45; // '-'
    h = Math.imul(h, 0x01000193);
    n = -n;
  }
  if (n === 0) {
    h ^= 48; // '0'
    return Math.imul(h, 0x01000193) >>> 0;
  }
  let div = 1;
  const limit = Math.floor(n / 10);
  while (div <= limit) {
    div *= 10;
  }
  while (div >= 1) {
    const digit = Math.floor(n / div);
    h ^= 48 + digit;
    h = Math.imul(h, 0x01000193);
    n -= digit * div;
    div = Math.floor(div / 10);
  }
  return h >>> 0;
}

/**
 * Computes the bit-exact FNV-1a 32-bit hash of `${prefixStr}${a}:${b}` with zero
 * string allocations for safe integer grid coordinates.
 */
export function hashGridSeed(prefixSeed: number, prefixStr: string, a: number, b: number): number {
  if (Number.isSafeInteger(a) && Number.isSafeInteger(b)) {
    let h = hashFnvInt(prefixSeed, a);
    h ^= 58; // ':'
    h = Math.imul(h, 0x01000193);
    return hashFnvInt(h, b);
  }
  return hashVisualSeed(`${prefixStr}${a}:${b}`);
}

function pickWashAlpha(): number {
  const idx = Math.floor(nextTileRng() * SLAB_WASH_ALPHAS.length);
  return SLAB_WASH_ALPHAS[idx] ?? 0;
}

function fillLocalEllipse(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  if (rx <= 0 || ry <= 0) {
    return;
  }
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawSlabBevel(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  inset: number,
): void {
  if (sw <= inset * 2.4 || sh <= inset * 2.4) {
    return;
  }
  ctx.beginPath();
  ctx.moveTo(sx + inset, sy + sh - inset * 0.6);
  ctx.lineTo(sx + inset, sy + inset);
  ctx.lineTo(sx + sw - inset * 0.6, sy + inset);
  ctx.stroke();
}

/**
 * 2F · 残碑回廊 (Broken Stele Cloister):
 * Elongated 3-course ashlar stele-plinth limestone slabs, carved vertical epitaph ticks,
 * crisp angular limestone cleavage fractures with faint verdigris veins, and creeping jade lichen.
 */
function drawSteleCloisterFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_2, 'floor:f2:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  // Three elongated horizontal stele-plinth courses (distinct from 1F's 2 chunky running-bond rows).
  const row1Y = y + size * (0.29 + nextTileRng() * 0.06);
  const row2Y = y + size * (0.64 + nextTileRng() * 0.06);
  const parity = (gridX + gridY) & 1;

  // Staggered transverse joints producing long rectangular plinth slabs.
  const topJointX = x + size * (parity === 0 ? 0.66 + nextTileRng() * 0.14 : 0.20 + nextTileRng() * 0.14);
  const midJointX = x + size * (parity === 0 ? 0.18 + nextTileRng() * 0.14 : 0.68 + nextTileRng() * 0.14);
  const botJointX = x + size * (parity === 0 ? 0.44 + nextTileRng() * 0.16 : 0.36 + nextTileRng() * 0.16);

  const row1H = row1Y - y;
  const row2H = row2Y - row1Y;
  const row3H = y + size - row2Y;

  // Tonal limestone washes per slab (scalar loops, zero array allocations).
  let wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(x, y, topJointX - x, row1H);
  }
  wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(topJointX, y, x + size - topJointX, row1H);
  }
  wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(x, row1Y, midJointX - x, row2H);
  }
  wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(midJointX, row1Y, x + size - midJointX, row2H);
  }
  wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(x, row2Y, botJointX - x, row3H);
  }
  wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(botJointX, row2Y, x + size - botJointX, row3H);
  }

  // Crisp weathered ash-limestone bevel hairlines along the long horizontal plinth courses.
  const bevelInset = mortarW * 0.85;
  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.44);
  ctx.lineWidth = Math.max(0.75, 0.9 * scale);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  drawSlabBevel(ctx, x, y, topJointX - x, row1H, bevelInset);
  drawSlabBevel(ctx, topJointX, y, x + size - topJointX, row1H, bevelInset);
  drawSlabBevel(ctx, x, row1Y, midJointX - x, row2H, bevelInset);
  drawSlabBevel(ctx, midJointX, row1Y, x + size - midJointX, row2H, bevelInset);
  drawSlabBevel(ctx, x, row2Y, botJointX - x, row3H, bevelInset);
  drawSlabBevel(ctx, botJointX, row2Y, x + size - botJointX, row3H, bevelInset);

  // Crisp weathered limestone highlight lips beneath horizontal courses & beside vertical slab splits
  // (keeps 3-course stele slab topology immediately legible even under 50% explored-fog dimming;
  // gated at size >= 8 so offset + half-stroke strictly stays inside [x, x + size] x [y, y + size]).
  if (size >= 8) {
    const seamLipOffset = Math.max(0.8, 0.95 * scale);
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.16);
    ctx.lineWidth = Math.max(0.75, 0.9 * scale);
    ctx.beginPath();
    ctx.moveTo(x + mortarW, row1Y + seamLipOffset);
    ctx.lineTo(x + size - mortarW, row1Y + seamLipOffset);
    ctx.moveTo(x + mortarW, row2Y + seamLipOffset);
    ctx.lineTo(x + size - mortarW, row2Y + seamLipOffset);
    if (row1H > mortarW * 2) {
      ctx.moveTo(topJointX + seamLipOffset, y + mortarW);
      ctx.lineTo(topJointX + seamLipOffset, row1Y - mortarW * 0.5);
    }
    if (row2H > mortarW * 2) {
      ctx.moveTo(midJointX + seamLipOffset, row1Y + mortarW * 0.5);
      ctx.lineTo(midJointX + seamLipOffset, row2Y - mortarW * 0.5);
    }
    if (row3H > mortarW * 2) {
      ctx.moveTo(botJointX + seamLipOffset, row2Y + mortarW * 0.5);
      ctx.lineTo(botJointX + seamLipOffset, y + size - mortarW);
    }
    ctx.stroke();
  }

  // Clean deeply incised horizontal & transverse mortar grooves.
  const halfMortar = mortarW * 0.5;
  ctx.strokeStyle = withAlpha(p.crackInk, 0.74);
  ctx.lineWidth = mortarW;
  ctx.beginPath();
  ctx.moveTo(x, y + halfMortar);
  ctx.lineTo(x + size, y + halfMortar);
  ctx.moveTo(x + halfMortar, y);
  ctx.lineTo(x + halfMortar, y + size);
  ctx.moveTo(x, row1Y);
  ctx.lineTo(x + size, row1Y);
  ctx.moveTo(x, row2Y);
  ctx.lineTo(x + size, row2Y);
  ctx.moveTo(topJointX, y);
  ctx.lineTo(topJointX, row1Y);
  ctx.moveTo(midJointX, row1Y);
  ctx.lineTo(midJointX, row2Y);
  ctx.moveTo(botJointX, row2Y);
  ctx.lineTo(botJointX, y + size);
  ctx.stroke();

  // Deterministic cloister details: incised epitaph ticks (~52%), cleavage crack (~28%), pale moss-lichen (~38%).
  const epitaphRoll = nextTileRng();
  const crackRoll = nextTileRng();
  const lichenRoll = nextTileRng();

  if (epitaphRoll < 0.52) {
    // Carve a stele header bar + 2-3 vertical broken-stele inscription ticks into the widest central plinth slab.
    const wideLeft = parity === 0 ? midJointX + size * 0.08 : x + size * 0.08;
    const wideSpan = parity === 0 ? x + size - midJointX - size * 0.16 : midJointX - x - size * 0.16;
    if (wideSpan > size * 0.24) {
      const tickCount = nextTileRng() < 0.5 ? 2 : 3;
      const tickTop = row1Y + row2H * 0.22;
      const tickBot = row1Y + row2H * 0.78;
      const stepX = wideSpan / (tickCount + 1);
      const firstTickX = wideLeft + stepX;
      const lastTickX = wideLeft + stepX * tickCount;

      // Crisp pale limestone highlight lip beside carved stele header & vertical epitaph strokes.
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.3);
      ctx.lineWidth = Math.max(0.85, 1.0 * scale);
      ctx.beginPath();
      ctx.moveTo(firstTickX - stepX * 0.25 + 0.85 * scale, tickTop + 0.85 * scale);
      ctx.lineTo(lastTickX + stepX * 0.25 + 0.85 * scale, tickTop + 0.85 * scale);
      for (let i = 1; i <= tickCount; i += 1) {
        const tx = wideLeft + stepX * i + 0.85 * scale;
        ctx.moveTo(tx, tickTop);
        ctx.lineTo(tx, tickBot);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.abyssBg, 0.76);
      ctx.lineWidth = Math.max(0.95, 1.15 * scale);
      ctx.beginPath();
      ctx.moveTo(firstTickX - stepX * 0.25, tickTop);
      ctx.lineTo(lastTickX + stepX * 0.25, tickTop);
      for (let i = 1; i <= tickCount; i += 1) {
        const tx = wideLeft + stepX * i;
        ctx.moveTo(tx, tickTop);
        ctx.lineTo(tx, tickBot);
      }
      ctx.stroke();
    }
  }

  if (crackRoll < 0.28) {
    // Crisp angular limestone cleavage line + subtle pale mineral vein sheen.
    const startX = nextTileRng() < 0.5 ? topJointX : botJointX;
    const startY = nextTileRng() < 0.5 ? row1Y : row2Y;
    const dirX = startX > x + size * 0.5 ? -1 : 1;
    const dirY = startY > y + size * 0.5 ? -1 : 1;
    const midX = Math.max(x + mortarW, Math.min(x + size - mortarW, startX + dirX * size * (0.14 + nextTileRng() * 0.1)));
    const midY = Math.max(y + mortarW, Math.min(y + size - mortarW, startY + dirY * size * (0.08 + nextTileRng() * 0.08)));
    const endX = Math.max(x + mortarW, Math.min(x + size - mortarW, midX + dirX * size * (0.11 + nextTileRng() * 0.09)));
    const endY = Math.max(y + mortarW, Math.min(y + size - mortarW, midY + dirY * size * (0.10 + nextTileRng() * 0.08)));

    ctx.strokeStyle = withAlpha(p.accentBright, 0.22);
    ctx.lineWidth = Math.max(0.75, 0.9 * scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    ctx.moveTo(startX + 0.75 * scale, startY + 0.75 * scale);
    ctx.lineTo(midX + 0.75 * scale, midY + 0.75 * scale);
    ctx.lineTo(endX + 0.75 * scale, endY + 0.75 * scale);
    ctx.stroke();

    ctx.strokeStyle = withAlpha(p.abyssBg, 0.68);
    ctx.lineWidth = Math.max(0.85, 1.05 * scale);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(midX, midY);
    ctx.lineTo(endX, endY);
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  if (lichenRoll < 0.38) {
    // Layered pale moss-lichen clusters tucked into horizontal limestone slab seams.
    const anchorPick = Math.floor(nextTileRng() * 3);
    const lx = anchorPick === 0 ? topJointX : anchorPick === 1 ? midJointX : botJointX;
    const ly = anchorPick === 0 ? row1Y : anchorPick === 1 ? row1Y : row2Y;
    const fleckCount = 4 + Math.floor(nextTileRng() * 3);
    for (let i = 0; i < fleckCount; i += 1) {
      const fx = lx + (nextTileRng() - 0.5) * size * 0.22;
      const fy = ly + (nextTileRng() - 0.5) * size * 0.11;
      const rx = Math.max(0.95, size * (0.026 + nextTileRng() * 0.028));
      const ry = Math.max(0.75, size * (0.017 + nextTileRng() * 0.02));
      if (i === fleckCount - 1) {
        ctx.fillStyle = withAlpha(p.accentBright, 0.22);
        fillLocalEllipse(ctx, fx, fy, rx * 0.78, ry * 0.78);
      } else if (i >= fleckCount - 3) {
        ctx.fillStyle = withAlpha(p.accentMid, 0.36);
        fillLocalEllipse(ctx, fx, fy, rx * 0.88, ry * 0.88);
      } else {
        ctx.fillStyle = withAlpha(p.accentDark, 0.5);
        fillLocalEllipse(ctx, fx, fy, rx, ry);
      }
    }
  }
}

/**
 * 3F · 镇碑古庭 (Warden's Seal Court — Mid Boss Floor):
 * Calm concentric square ceremonial seal-grid flagstones with restrained checkerboard bronze
 * corner brackets (keeping warm accents well within the <=10% focal budget).
 */
function drawSealCourtFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_3, 'floor:f3:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  const checker = (gridX + gridY) & 1;
  const wash = checker === 0 ? 0.34 : pickWashAlpha() * 0.5;
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(x, y, size, size);
  }

  // Concentric recessed ceremonial seal square.
  const inset = size * 0.16;
  const innerX = x + inset;
  const innerY = y + inset;
  const innerS = size - inset * 2;
  const innerWash = checker === 1 ? 0.38 : 0.18;
  ctx.fillStyle = withAlpha(p.floorWash, innerWash);
  ctx.fillRect(innerX, innerY, innerS, innerS);

  // Subtle charred basalt-umber inner bevel inside the concentric seal frame.
  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
  ctx.lineWidth = Math.max(0.75, 0.85 * scale);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  drawSlabBevel(ctx, innerX, innerY, innerS, innerS, mortarW * 0.8);

  // Clean outer border mortar + concentric square groove (no cluttered diagonal X seams).
  const halfMortar = mortarW * 0.5;
  ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
  ctx.lineWidth = mortarW;
  ctx.beginPath();
  ctx.moveTo(x, y + halfMortar);
  ctx.lineTo(x + size, y + halfMortar);
  ctx.moveTo(x + halfMortar, y);
  ctx.lineTo(x + halfMortar, y + size);
  ctx.rect(innerX, innerY, innerS, innerS);
  ctx.stroke();

  // Restrained antique bronze ritual corner brackets on alternating checkerboard ceremony stones only.
  if (checker === 0) {
    const tick = size * 0.1;
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.26);
    ctx.lineWidth = Math.max(0.85, 1.0 * scale);
    ctx.beginPath();
    ctx.moveTo(innerX + tick, innerY);
    ctx.lineTo(innerX, innerY);
    ctx.lineTo(innerX, innerY + tick);
    ctx.moveTo(innerX + innerS - tick, innerY);
    ctx.lineTo(innerX + innerS, innerY);
    ctx.lineTo(innerX + innerS, innerY + tick);
    ctx.moveTo(innerX + tick, innerY + innerS);
    ctx.lineTo(innerX, innerY + innerS);
    ctx.lineTo(innerX, innerY + innerS - tick);
    ctx.moveTo(innerX + innerS - tick, innerY + innerS);
    ctx.lineTo(innerX + innerS, innerY + innerS);
    ctx.lineTo(innerX + innerS, innerY + innerS - tick);
    ctx.stroke();
  }

  // Subtle center seal pin on alternating stones (~30%).
  if (nextTileRng() < 0.3) {
    const pinR = Math.max(1.1, size * 0.036);
    ctx.fillStyle = withAlpha(p.accentMid, 0.32);
    ctx.fillRect(x + size * 0.5 - pinR, y + size * 0.5 - pinR, pinR * 2, pinR * 2);
  }
}

/**
 * 4F · 蚀渊暗渠 (Corroding Abyss Aqueduct):
 * Broad damp deep-teal slate flagstones with crisp mortar seams and subtle top-left wet glint,
 * punctuated sparsely (~34%, strictly non-adjacent orthogonally) by recessed 3-bar iron drainage
 * grate frames with verdigris mineral seepage.
 */
function drawAqueductFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  const halfMortar = mortarW * 0.5;
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_4, 'floor:f4:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  // Sparse checkerboard-gated deterministic roll (~34% coverage, zero orthogonal clumping).
  const grateRoll = nextTileRng();
  const hasGrate = ((gridX + gridY) & 1) === 0 && grateRoll < 0.68;

  // Damp slate tonal wash across broad stone slabs.
  const baseWash = pickWashAlpha();
  if (baseWash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, baseWash);
    ctx.fillRect(x, y, size, size);
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  if (hasGrate) {
    // Broad wet slate collar around a centered recessed 3-bar iron drainage basin.
    const bevelInset = mortarW * 0.9;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
    ctx.lineWidth = Math.max(0.75, 0.85 * scale);
    drawSlabBevel(ctx, x, y, size, size, bevelInset);

    // Outer broad slate perimeter mortar.
    ctx.strokeStyle = withAlpha(p.crackInk, 0.64);
    ctx.lineWidth = mortarW;
    ctx.beginPath();
    ctx.moveTo(x, y + halfMortar);
    ctx.lineTo(x + size, y + halfMortar);
    ctx.moveTo(x + halfMortar, y);
    ctx.lineTo(x + halfMortar, y + size);
    ctx.stroke();

    const padX = size * 0.17;
    const padY = size * 0.2;
    const fx = x + padX;
    const fy = y + padY;
    const fw = size - padX * 2;
    const fh = size - padY * 2;

    // Recessed dark drainage basin bed.
    ctx.fillStyle = withAlpha(p.crackInk, 0.62);
    ctx.fillRect(fx, fy, fw, fh);

    // Subtle damp stone inner lip along the lower-right rim of the recessed drainage frame.
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.34);
    ctx.lineWidth = Math.max(0.8, 0.95 * scale);
    ctx.beginPath();
    ctx.moveTo(fx + scale, fy + fh + scale * 0.5);
    ctx.lineTo(fx + fw + scale * 0.5, fy + fh + scale * 0.5);
    ctx.lineTo(fx + fw + scale * 0.5, fy + scale);
    ctx.stroke();

    // Three parallel vertical iron drainage grate bars inside the recessed basin.
    if (fw > 2 && fh > scale * 2) {
      const barCount = 3;
      const barStep = fw / (barCount + 1);
      ctx.strokeStyle = withAlpha(p.abyssBg, 0.72);
      ctx.lineWidth = Math.max(1.0, 1.2 * scale);
      ctx.beginPath();
      for (let i = 1; i <= barCount; i += 1) {
        const bx = fx + barStep * i + 0.8 * scale;
        ctx.moveTo(bx, fy + scale);
        ctx.lineTo(bx, fy + fh - scale);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.56);
      ctx.lineWidth = Math.max(1.1, 1.35 * scale);
      ctx.beginPath();
      for (let i = 1; i <= barCount; i += 1) {
        const bx = fx + barStep * i;
        ctx.moveTo(bx, fy + scale);
        ctx.lineTo(bx, fy + fh - scale);
      }
      ctx.stroke();
    }

    // Crisp incised stone drainage frame border.
    ctx.strokeStyle = withAlpha(p.crackInk, 0.78);
    ctx.lineWidth = mortarW;
    ctx.strokeRect(fx, fy, fw, fh);

    // Subtle verdigris mineral seepage along the wet frame edge.
    const seepOnTop = nextTileRng() < 0.5;
    const sx = fx + fw * (0.2 + nextTileRng() * 0.6);
    const sy = seepOnTop ? fy : fy + fh;
    ctx.fillStyle = withAlpha(p.accentDark, 0.48);
    fillLocalEllipse(ctx, sx, sy, Math.max(1.4, size * 0.068), Math.max(0.8, size * 0.026));
    ctx.fillStyle = withAlpha(p.accentBright, 0.22);
    fillLocalEllipse(ctx, sx + scale * 0.8, sy, Math.max(0.85, size * 0.03), Math.max(0.55, size * 0.015));
    return;
  }

  // Calm broad wet-slate flagstone paver with balanced horizontal/vertical cross-joints & top-left water sheen.
  // Drawn from nextTileRng() (strictly independent of the checkerboard parity used for sparse grates).
  const horizontalSplit = nextTileRng() < 0.5;
  const splitRatio = 0.42 + nextTileRng() * 0.16;
  const subWash = pickWashAlpha();

  if (horizontalSplit) {
    const splitY = y + size * splitRatio;
    if (subWash > 0) {
      ctx.fillStyle = withAlpha(p.floorWash, subWash * 0.7);
      ctx.fillRect(x, splitY, size, y + size - splitY);
    }
    const bevelInset = mortarW * 0.9;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
    ctx.lineWidth = Math.max(0.75, 0.85 * scale);
    drawSlabBevel(ctx, x, y, size, splitY - y, bevelInset);
    drawSlabBevel(ctx, x, splitY, size, y + size - splitY, bevelInset);

    ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
    ctx.lineWidth = mortarW;
    ctx.beginPath();
    ctx.moveTo(x, y + halfMortar);
    ctx.lineTo(x + size, y + halfMortar);
    ctx.moveTo(x + halfMortar, y);
    ctx.lineTo(x + halfMortar, y + size);
    ctx.moveTo(x, splitY);
    ctx.lineTo(x + size, splitY);
    ctx.stroke();
  } else {
    const splitX = x + size * splitRatio;
    if (subWash > 0) {
      ctx.fillStyle = withAlpha(p.floorWash, subWash * 0.7);
      ctx.fillRect(splitX, y, x + size - splitX, size);
    }
    const bevelInset = mortarW * 0.9;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
    ctx.lineWidth = Math.max(0.75, 0.85 * scale);
    drawSlabBevel(ctx, x, y, splitX - x, size, bevelInset);
    drawSlabBevel(ctx, splitX, y, x + size - splitX, size, bevelInset);

    ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
    ctx.lineWidth = mortarW;
    ctx.beginPath();
    ctx.moveTo(x, y + halfMortar);
    ctx.lineTo(x + size, y + halfMortar);
    ctx.moveTo(x + halfMortar, y);
    ctx.lineTo(x + halfMortar, y + size);
    ctx.moveTo(splitX, y);
    ctx.lineTo(splitX, y + size);
    ctx.stroke();
  }

  // Subtle top-left diagonal wet slate sheen glint (~45%).
  if (nextTileRng() < 0.45) {
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.14);
    ctx.lineWidth = Math.max(0.7, 0.8 * scale);
    ctx.beginPath();
    ctx.moveTo(x + size * 0.12, y + size * 0.24);
    ctx.lineTo(x + size * 0.24, y + size * 0.12);
    ctx.stroke();
  }

  // Occasional quiet verdigris dampness tucked cleanly along the active interior slate mortar seam (~24%).
  if (nextTileRng() < 0.24) {
    const seamPos = 0.2 + nextTileRng() * 0.6;
    const mx = horizontalSplit ? x + size * seamPos : x + size * splitRatio;
    const my = horizontalSplit ? y + size * splitRatio : y + size * seamPos;
    const majorR = Math.max(1.1, size * 0.045);
    const minorR = Math.max(0.75, size * 0.022);
    const hiMajorR = Math.max(0.75, size * 0.022);
    const hiMinorR = Math.max(0.55, size * 0.014);
    ctx.fillStyle = withAlpha(p.accentDark, 0.4);
    fillLocalEllipse(ctx, mx, my, horizontalSplit ? majorR : minorR, horizontalSplit ? minorR : majorR);
    ctx.fillStyle = withAlpha(p.accentMid, 0.22);
    fillLocalEllipse(
      ctx,
      horizontalSplit ? mx + scale * 0.7 : mx,
      horizontalSplit ? my : my + scale * 0.7,
      horizontalSplit ? hiMajorR : hiMinorR,
      horizontalSplit ? hiMinorR : hiMajorR,
    );
  }
}

function resolveBellRingStrokeStyle(
  palette: FloorThemePalette,
  vx: number,
  vy: number,
): string {
  // Deterministic shared-vertex hash mixed via Mulberry32 avalanche (zero string or closure allocations).
  let s = (hashGridSeed(SEED_PREFIX_BELL_RING, 'bell_ring:', vx, vy) + 0x6d2b79f5) >>> 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const ringRoll = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  if (ringRoll < 0.34) {
    s = (s + 0x6d2b79f5) >>> 0;
    let t2 = Math.imul(s ^ (s >>> 15), 1 | s);
    t2 = (t2 + Math.imul(t2 ^ (t2 >>> 7), 61 | t2)) ^ t2;
    const colorRoll = ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296;
    return withAlpha(colorRoll < 0.65 ? palette.accentBright : PALETTE.clanEmber, 0.2);
  }
  return withAlpha(palette.wallTrimSubtle, 0.36);
}

/**
 * 1F · 残灯外庭 fallback surface (`flagstone`):
 * Two-course staggered running-bond courtyard flagstones driven strictly by `theme.palette`.
 * (Live Floor 1 viewport rendering still executes the locked baseline `drawFlagstoneFloor`
 * in `src/render/tiles.ts`; this fallback ensures direct calls to
 * `drawThemedFloorSurface(ctx, FLOOR_THEMES[1], ...)` never accidentally render Floor 2 steles.)
 */
function drawCourtyardFlagstoneFallback(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_1, 'floor:f1:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  const splitY = y + size * (0.44 + nextTileRng() * 0.14);
  const parity = (gridX + gridY) & 1;
  const topSplitX = x + size * (parity === 0 ? 0.24 + nextTileRng() * 0.22 : 0.54 + nextTileRng() * 0.22);
  const botSplitX = x + size * (parity === 0 ? 0.56 + nextTileRng() * 0.22 : 0.22 + nextTileRng() * 0.22);

  const topH = splitY - y;
  const botH = y + size - splitY;

  let wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(x, y, topSplitX - x, topH);
  }
  wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(topSplitX, y, x + size - topSplitX, topH);
  }
  wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(x, splitY, botSplitX - x, botH);
  }
  wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(botSplitX, splitY, x + size - botSplitX, botH);
  }

  const bevelInset = mortarW * 0.9;
  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.25);
  ctx.lineWidth = Math.max(0.75, 0.9 * scale);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  drawSlabBevel(ctx, x, y, topSplitX - x, topH, bevelInset);
  drawSlabBevel(ctx, topSplitX, y, x + size - topSplitX, topH, bevelInset);
  drawSlabBevel(ctx, x, splitY, botSplitX - x, botH, bevelInset);
  drawSlabBevel(ctx, botSplitX, splitY, x + size - botSplitX, botH, bevelInset);

  const halfMortar = mortarW * 0.5;
  ctx.strokeStyle = withAlpha(p.crackInk, 0.55);
  ctx.lineWidth = mortarW;
  ctx.beginPath();
  ctx.moveTo(x, y + halfMortar);
  ctx.lineTo(x + size, y + halfMortar);
  ctx.moveTo(x + halfMortar, y);
  ctx.lineTo(x + halfMortar, y + size);
  ctx.moveTo(x, splitY);
  ctx.lineTo(x + size, splitY);
  ctx.moveTo(topSplitX, y);
  ctx.lineTo(topSplitX, splitY);
  ctx.moveTo(botSplitX, splitY);
  ctx.lineTo(botSplitX, y + size);
  ctx.stroke();
}

/**
 * 5F · 幽鸣钟廊 (Resonant Bell Gallery — Final Boss Floor):
 * Interlocking quarter-arc acoustic stone inlays echoing giant temple bells, accented by
 * faint chime-blue and ember-brass resonant veins continuous across all 4 shared-vertex tiles.
 */
function drawBellGalleryFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_5, 'floor:f5:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  const wash = pickWashAlpha();
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    ctx.fillRect(x, y, size, size);
  }

  // Alternating corner-anchored concentric sound-wave arcs (Truchet-like acoustic gallery tiling).
  const parity = (gridX + gridY) & 1;
  const rOuter = size * 0.56;
  const rInner = size * 0.32;

  ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
  ctx.lineWidth = mortarW;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  ctx.moveTo(x, y + mortarW * 0.5);
  ctx.lineTo(x + size, y + mortarW * 0.5);
  ctx.moveTo(x + mortarW * 0.5, y);
  ctx.lineTo(x + mortarW * 0.5, y + size);
  if (parity === 0) {
    ctx.moveTo(x + rOuter, y);
    ctx.arc(x, y, rOuter, 0, Math.PI * 0.5);
    ctx.moveTo(x + size - rOuter, y + size);
    ctx.arc(x + size, y + size, rOuter, Math.PI, Math.PI * 1.5);
  } else {
    ctx.moveTo(x + size, y + rOuter);
    ctx.arc(x + size, y, rOuter, Math.PI * 0.5, Math.PI);
    ctx.moveTo(x, y + size - rOuter);
    ctx.arc(x, y + size, rOuter, Math.PI * 1.5, Math.PI * 2);
  }
  ctx.stroke();

  // Inner resonant arc hairline inlays keyed by shared ring center vertex (vx, vy)
  // so all 4 quadrants spanning adjacent tiles meet seamlessly with identical vein style.
  ctx.lineWidth = Math.max(0.85, 1.0 * scale);
  if (parity === 0) {
    const styleA = resolveBellRingStrokeStyle(p, gridX, gridY);
    const styleB = resolveBellRingStrokeStyle(p, gridX + 1, gridY + 1);
    if (styleA === styleB) {
      ctx.strokeStyle = styleA;
      ctx.beginPath();
      ctx.moveTo(x + rInner, y);
      ctx.arc(x, y, rInner, 0, Math.PI * 0.5);
      ctx.moveTo(x + size - rInner, y + size);
      ctx.arc(x + size, y + size, rInner, Math.PI, Math.PI * 1.5);
      ctx.stroke();
    } else {
      ctx.strokeStyle = styleA;
      ctx.beginPath();
      ctx.moveTo(x + rInner, y);
      ctx.arc(x, y, rInner, 0, Math.PI * 0.5);
      ctx.stroke();

      ctx.strokeStyle = styleB;
      ctx.beginPath();
      ctx.moveTo(x + size - rInner, y + size);
      ctx.arc(x + size, y + size, rInner, Math.PI, Math.PI * 1.5);
      ctx.stroke();
    }
  } else {
    const styleA = resolveBellRingStrokeStyle(p, gridX + 1, gridY);
    const styleB = resolveBellRingStrokeStyle(p, gridX, gridY + 1);
    if (styleA === styleB) {
      ctx.strokeStyle = styleA;
      ctx.beginPath();
      ctx.moveTo(x + size, y + rInner);
      ctx.arc(x + size, y, rInner, Math.PI * 0.5, Math.PI);
      ctx.moveTo(x, y + size - rInner);
      ctx.arc(x, y + size, rInner, Math.PI * 1.5, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeStyle = styleA;
      ctx.beginPath();
      ctx.moveTo(x + size, y + rInner);
      ctx.arc(x + size, y, rInner, Math.PI * 0.5, Math.PI);
      ctx.stroke();

      ctx.strokeStyle = styleB;
      ctx.beginPath();
      ctx.moveTo(x, y + size - rInner);
      ctx.arc(x, y + size, rInner, Math.PI * 1.5, Math.PI * 2);
      ctx.stroke();
    }
  }
}

/**
 * Draws the floor-themed walkable surface for Floors 2–5 (and provides a clean
 * 2-course courtyard flagstone fallback when invoked directly with Floor 1).
 * (Live Floor 1 rendering executes the locked baseline `drawFlagstoneFloor` in `src/render/tiles.ts`.)
 */
export function drawThemedFloorSurface(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
): void {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(size) ||
    !Number.isFinite(gridX) ||
    !Number.isFinite(gridY) ||
    size <= 0
  ) {
    return;
  }
  switch (theme.motif) {
    case 'stele_slab':
      drawSteleCloisterFloor(ctx, theme, gridX, gridY, x, y, size);
      return;
    case 'seal_grid':
      drawSealCourtFloor(ctx, theme, gridX, gridY, x, y, size);
      return;
    case 'aqueduct_grate':
      drawAqueductFloor(ctx, theme, gridX, gridY, x, y, size);
      return;
    case 'bell_arc':
      drawBellGalleryFloor(ctx, theme, gridX, gridY, x, y, size);
      return;
    case 'flagstone':
    default:
      drawCourtyardFlagstoneFallback(ctx, theme, gridX, gridY, x, y, size);
  }
}

function traceThemedWallCapReliefPath(
  ctx: CanvasRenderingContext2D,
  motif: FloorSurfaceMotif,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  variant: number,
  dx: number,
  dy: number,
): void {
  ctx.beginPath();
  switch (motif) {
    case 'stele_slab': {
      if (variant === 0) {
        // Carved memorial stele tablet frame + 3 vertical epitaph inscription columns.
        ctx.rect(rx + dx, ry + dy, rw, rh);
        const col1 = rx + rw * 0.28 + dx;
        const col2 = rx + rw * 0.5 + dx;
        const col3 = rx + rw * 0.72 + dx;
        const top = ry + rh * 0.2 + dy;
        const bot = ry + rh * 0.82 + dy;
        ctx.moveTo(col1, top);
        ctx.lineTo(col1, bot);
        ctx.moveTo(col2, top);
        ctx.lineTo(col2, bot - rh * 0.14);
        ctx.moveTo(col3, top);
        ctx.lineTo(col3, bot);
      } else {
        // Twin flanking stele plinth pillars framing a recessed central diamond notch.
        const cx = rx + rw * 0.5 + dx;
        const cy = ry + rh * 0.5 + dy;
        const dr = Math.min(rw, rh) * 0.28;
        ctx.moveTo(rx + dx, ry + dy);
        ctx.lineTo(rx + dx, ry + rh + dy);
        ctx.moveTo(rx + rw + dx, ry + dy);
        ctx.lineTo(rx + rw + dx, ry + rh + dy);
        ctx.moveTo(cx, cy - dr);
        ctx.lineTo(cx + dr, cy);
        ctx.lineTo(cx, cy + dr);
        ctx.lineTo(cx - dr, cy);
        ctx.closePath();
      }
      break;
    }

    case 'seal_grid': {
      // Concentric double-square bronze seal impression.
      const innerPad = Math.min(rw, rh) * 0.24;
      ctx.rect(rx + dx, ry + dy, rw, rh);
      ctx.rect(rx + innerPad + dx, ry + innerPad + dy, rw - innerPad * 2, rh - innerPad * 2);
      break;
    }

    case 'aqueduct_grate': {
      // Parallel vertical drip-fluted drainage channels.
      const cols = variant === 0 ? 4 : 3;
      const step = rw / (cols - 1);
      for (let i = 0; i < cols; i += 1) {
        const cx = rx + step * i + dx;
        ctx.moveTo(cx, ry + dy);
        ctx.lineTo(cx, ry + rh + dy);
      }
      break;
    }

    case 'bell_arc': {
      // Vaulted bell-arch dome + hanging central clapper tick kept strictly inside the arch dome.
      const cx = rx + rw * 0.5 + dx;
      const archR = Math.min(rw * 0.44, rh * 0.78);
      const baseY = ry + rh + dy;
      const clapperBotOffset = Math.min(rh * 0.1, archR * 0.14);
      ctx.moveTo(cx - archR, baseY);
      ctx.arc(cx, baseY, archR, Math.PI, 0, false);
      ctx.moveTo(cx, baseY - archR * 0.72);
      ctx.lineTo(cx, baseY - clapperBotOffset);
      break;
    }

    case 'flagstone':
    default:
      ctx.rect(rx + dx, ry + dy, rw, rh);
      break;
  }
  ctx.stroke();
}

/**
 * Draws floor-specific carved architectural relief onto the top wall coping cap for Floors 2–5.
 * Distinct from Floor 1's notched Eastern cartouche even in pure 1-bit grayscale.
 */
export function drawThemedWallCapRelief(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  x: number,
  y: number,
  size: number,
  capH: number,
  scale: number,
  variant: number,
): void {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(size) ||
    !Number.isFinite(capH) ||
    !Number.isFinite(scale) ||
    size <= 0 ||
    capH <= 0 ||
    scale <= 0
  ) {
    return;
  }
  const padX = size * 0.16;
  const padY = capH * 0.22;
  const rx = x + padX;
  const ry = y + padY;
  const rw = size - padX * 2;
  const rh = capH - padY * 2;
  if (rw < 6 || rh < 4) {
    return;
  }

  const p = theme.palette;
  const grooveW = Math.max(0.9, 1.05 * scale);
  const offset = 0.8 * scale;
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;

  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  ctx.lineWidth = grooveW;
  ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.3);
  traceThemedWallCapReliefPath(ctx, theme.motif, rx, ry, rw, rh, variant, offset, offset);

  ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.72);
  traceThemedWallCapReliefPath(ctx, theme.motif, rx, ry, rw, rh, variant, 0, 0);

  ctx.lineCap = prevLineCap;
  ctx.lineJoin = prevLineJoin;
}
