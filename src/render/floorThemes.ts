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

import { PALETTE, registerAlphaTableHexes, withAlpha } from './palette';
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

/** Cardinal corridor orientation inferred from walkable tile's 4 cardinal neighbors. */
export type CorridorAxis = 'none' | 'horizontal' | 'vertical';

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
  /** Crisp upper/overhang coping highlights (WCAG 1.4.11 >= 3.0:1 against wallCap on 2F-5F and dark grounds on all 5 floors; Floor 1 locked to PALETTE.borderStrong). */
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
const STELE_ROOM_WASH_ALPHAS = [0, 0.56, 0.98] as const;
/**
 * Discrete 2F 2x2 moonlit sanctuary tablet superblock border band proportions
 * (`topBandFrac ∈ [0.202, 0.238]`, `botBandFrac ∈ [0.762, 0.798]`, `sideBandFrac ∈ [0.202, 0.228]`).
 * Calibrated to avoid `.xx5` centipixel scroll-shift ties across `48..64px` on every derived
 * border seam, bevel, chamfer lip, and recessed sanctuary court edge.
 */
const STELE_TOP_BAND_FRACS: readonly number[] = Object.freeze([
  0.202, 0.204, 0.206, 0.208, 0.212, 0.214, 0.216, 0.218,
  0.222, 0.224, 0.226, 0.228, 0.232, 0.234, 0.236, 0.238,
]);
const STELE_BOT_BAND_FRACS: readonly number[] = Object.freeze([
  0.762, 0.764, 0.766, 0.768, 0.772, 0.774, 0.776, 0.778,
  0.782, 0.784, 0.786, 0.788, 0.792, 0.794, 0.796, 0.798,
]);
const STELE_SIDE_BAND_FRACS: readonly number[] = Object.freeze([
  0.202, 0.204, 0.206, 0.208, 0.212, 0.214, 0.216, 0.218,
  0.222, 0.224, 0.226, 0.228,
]);
/**
 * Subdued moss-celadon stone-lichen pigment ramp (H ≈ 139°–140°) dedicated to 2F static
 * stone terrain (corridor curbs/veins/lichen, room plaque/seam moss/veins/lichen, and
 * wall-cap pediment patina), isolating static 2F stone from the high-chroma frost-aqua
 * accents (`#194045`/`#277580`/`#5CD6E4`) reserved exclusively for 2F braziers & inlays.
 */
const STELE_STONE_MOSS = Object.freeze({
  dark: '#1C2C21',
  mid: '#314939',
  bright: '#506E5A',
});
/**
 * Moonlit weathered-limestone coping highlight pigment (H ≈ 88.4°, S ≈ 22.6%, G > R > B,
 * 97.8° separated from 2F frost-aqua `#5CD6E4`), lifting 2F wall coping caps & carved south
 * stele-colonnade relief above dark cloister flagstones while keeping `FLOOR_THEMES[2].palette` locked.
 */
export const STELE_LIMESTONE_COPING_LIGHT = '#96A882';
const BELL_CORRIDOR_WAVE_SWEEP = Math.PI * 0.4;
const BELL_CORRIDOR_WAVE_COS = Math.cos(BELL_CORRIDOR_WAVE_SWEEP);
const BELL_CORRIDOR_WAVE_SIN = Math.sin(BELL_CORRIDOR_WAVE_SWEEP);
const BELL_CORRIDOR_CENTER_SWEEP = Math.PI * 0.35;
const BELL_CORRIDOR_CENTER_COS = Math.cos(BELL_CORRIDOR_CENTER_SWEEP);
const BELL_CORRIDOR_CENTER_SIN = Math.sin(BELL_CORRIDOR_CENTER_SWEEP);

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
    // Ancient moss-celadon weathered lichen limestone (古苔青碑石 + 幽微月华):
    // H ≈ 83°–107° stone ramp paired with cool silver-sage moonlit trim/rim,
    // occupying the color-wheel arc between 3F umber (~26°) and 4F abyss-teal (~171°).
    palette: Object.freeze({
      abyssBg: '#040603',
      abyssGlint: '#242F21',
      floorBase: '#0C130A',
      floorWash: '#151F12',
      wallFace: '#1C2618',
      wallCap: '#343E24',
      wallShadowInk: '#090F07',
      wallTrimSubtle: '#455341',
      wallTrimStrong: '#80937E',
      wallRimColor: '#B8C6B6',
      accentDark: '#194045',
      accentMid: '#277580',
      accentBright: '#5CD6E4',
      crackInk: '#060A05',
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
      abyssBg: '#0E0906',
      abyssGlint: '#37291E',
      floorBase: '#180F08',
      floorWash: '#251911',
      wallFace: '#2D2117',
      wallCap: '#48372A',
      wallShadowInk: '#120C08',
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
      abyssBg: '#030A09',
      abyssGlint: '#17302E',
      floorBase: '#061615',
      floorWash: '#0F2220',
      wallFace: '#132827',
      wallCap: '#1F413C',
      wallShadowInk: '#051110',
      wallTrimSubtle: '#2A4F4A',
      wallTrimStrong: '#599789',
      wallRimColor: '#86BFA8',
      accentDark: '#1F4B43',
      accentMid: PALETTE.jadeMid,
      accentBright: PALETTE.clanCorrode,
      crackInk: '#020908',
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
      abyssBg: '#0B0812',
      abyssGlint: '#332546',
      floorBase: '#130D1F',
      floorWash: '#20172D',
      wallFace: '#281E38',
      wallCap: '#433358',
      wallShadowInk: '#0E0A16',
      wallTrimSubtle: '#4E3B63',
      wallTrimStrong: '#9C80BB',
      wallRimColor: '#C2B0D6',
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

const THEMED_MINIMAP_CELL_COLORS: Readonly<
  Record<
    Exclude<FloorNumber, 1>,
    {
      readonly floorExplored: string;
      readonly floorVisible: string;
      readonly wallVisible: string;
      readonly wallExplored: string;
    }
  >
> = Object.freeze({
  2: Object.freeze({
    floorExplored: '#182115',
    floorVisible: '#222D1D',
    wallExplored: '#35432E',
    wallVisible: '#415338',
  }),
  3: Object.freeze({
    floorExplored: '#281D13',
    floorVisible: '#34261A',
    wallExplored: '#4C392B',
    wallVisible: '#5F4837',
  }),
  4: Object.freeze({
    floorExplored: '#0F2421',
    floorVisible: '#16302D',
    wallExplored: '#234440',
    wallVisible: '#2C544E',
  }),
  5: Object.freeze({
    floorExplored: '#231932',
    floorVisible: '#2F2242',
    wallExplored: '#46355E',
    wallVisible: '#594475',
  }),
});

/**
 * Deep high-chroma 1F-only pigments for 6-room 3x3 special-room architectural inlays
 * ([WORLD-VIS-1F-COURTYARD-ELEVATION] Part A): uses subtractive high-alpha tinting
 * (mirroring 3F's deep oxidized verdigris strategy) so inlays pop cleanly over 1F's
 * brighter indigo floorWash (#192238, L = 0.01636) and Pass 3 warm lantern pools
 * while staying strictly L <= 0.022 < L(wallCap) and WCAG 2.1 AA >= 4.5:1 across
 * all 19 foreground tokens in Normal + Machado 2009 P/D/T vision.
 */
export const COURTYARD_SPECIAL_ROOM_PIGMENTS = Object.freeze({
  vaultPrimary: '#482000',
  vaultSecondary: '#3C2609',
  altarPrimary: '#470B5F',
  altarSecondary: '#482100',
  sanctuaryPrimary: '#002E27',
  sanctuarySecondary: '#002E21',
  relicPrimary: '#402505',
  relicSecondary: '#002D2E',
  elitePrimary: '#521705',
  eliteSecondary: '#432407',
  bossPrimary: '#510000',
  bossSecondary: '#422200',
});

export interface FloorSpecialRoomPigmentSpec {
  readonly vaultPrimary: string;
  readonly vaultSecondary: string;
  readonly altarPrimary: string;
  readonly altarSecondary: string;
  readonly sanctuaryPrimary: string;
  readonly sanctuarySecondary: string;
  readonly relicPrimary: string;
  readonly relicSecondary: string;
  readonly elitePrimary: string;
  readonly eliteSecondary: string;
  readonly bossPrimary: string;
  readonly bossSecondary: string;
}

/**
 * Deep high-chroma subtractive pigments for Floors 2-5 6-room 3x3 special-room architectural inlays
 * ([WORLD-VIS-SPECIAL-ROOM-LANDMARKS-AND-SUBTRACTIVE-2F5F-INLAYS], closing latent [WORLD-AUD-55.3]):
 * replaces faint additive bright PALETTE.* overlays with calibrated high-alpha subtractive pigments
 * so every room centerpiece clears L <= 0.022 < L(wallCap) and WCAG 2.1 AA >= 4.5:1 across all
 * 19 foreground tokens (Normal + Machado P/D/T) over both base/wash and elevated architectural bay
 * pigments while preserving 2F's frost-aqua accentDark lock (#194045) and 3F's verdigris separation.
 */
export const SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS: Readonly<
  Record<Exclude<FloorNumber, 1>, FloorSpecialRoomPigmentSpec>
> = Object.freeze({
  2: Object.freeze({
    vaultPrimary: '#431C00',
    vaultSecondary: '#382206',
    altarPrimary: '#44095B',
    altarSecondary: '#461C03',
    sanctuaryPrimary: '#071E42',
    sanctuarySecondary: '#194045',
    relicPrimary: '#00283E',
    relicSecondary: '#194045',
    elitePrimary: '#3C0600',
    eliteSecondary: '#3E1F05',
    bossPrimary: '#510026',
    bossSecondary: '#3E1E00',
  }),
  3: Object.freeze({
    vaultPrimary: '#431C00',
    vaultSecondary: '#382206',
    altarPrimary: '#44095B',
    altarSecondary: '#461C03',
    sanctuaryPrimary: '#072044',
    sanctuarySecondary: '#091E4E',
    relicPrimary: '#002D22',
    relicSecondary: '#072044',
    elitePrimary: '#3C0600',
    eliteSecondary: '#3E1F05',
    bossPrimary: '#510026',
    bossSecondary: '#3E1E00',
  }),
  4: Object.freeze({
    vaultPrimary: '#411B00',
    vaultSecondary: '#382206',
    altarPrimary: '#44095B',
    altarSecondary: '#401802',
    sanctuaryPrimary: '#08214A',
    sanctuarySecondary: '#141B4D',
    relicPrimary: '#1A1650',
    relicSecondary: '#17164C',
    elitePrimary: '#3C0600',
    eliteSecondary: '#3E1F05',
    bossPrimary: '#4F0025',
    bossSecondary: '#3E1E00',
  }),
  5: Object.freeze({
    vaultPrimary: '#431C00',
    vaultSecondary: '#382206',
    altarPrimary: '#4A094E',
    altarSecondary: '#461C03',
    sanctuaryPrimary: '#002B25',
    sanctuarySecondary: '#04291E',
    relicPrimary: '#072044',
    relicSecondary: '#002B25',
    elitePrimary: '#3C0600',
    eliteSecondary: '#3E1F05',
    bossPrimary: '#510026',
    bossSecondary: '#3E1E00',
  }),
});

/**
 * Architectural pigments exclusively for 1F Outer Lantern Courtyard static terrain
 * ([WORLD-VIS-1F-OPENING-DUAL-TONE-ELEVATION]): 2x2 bay border molding & corridor runner
 * fillets (`brazierBorder`, `mossBorder`), deepened curb-shoulder underbed (`causewayUnderbed`),
 * warm weathered lantern-hearth ochre bay aprons & hub chevrons (`lanternStone`), sunken
 * rain-well & corridor walkway slate (`courtyardBasin`), and gilded lantern-brass cresset
 * parapet plaques (`eaveTimber`). All walkable pigments stay strictly L <= 0.022 < L(wallCap)
 * and >= 4.5:1 across 20 FGs in Normal + Machado P/D/T; `eaveTimber` clears `wallRimColor`
 * >= 3.0:1 across Normal + Machado P/D/T.
 */
export const COURTYARD_ARCHITECTURE_PIGMENTS = Object.freeze({
  brazierBorder: '#2A1704', // UNCHANGED (R55 [55.3] lock, L=0.01114<=0.015)
  mossBorder: '#0B1C19', // Coordinated w/ Commit 208J R58 [58.2], L=0.00972
  causewayUnderbed: '#111829', // Deepened curb-shoulder underbed (> abyssBg R/G/B), L=0.00933
  lanternStone: '#291802', // Warm weathered lantern-hearth ochre (L=0.01129, H=33.8°, S=95.1%)
  courtyardBasin: '#0C101C', // Sunken rain-well & corridor walkway slate (L=0.00533, > abyssBg R/G/B)
  eaveTimber: '#6A3D08', // Gilded lantern-brass cresset parapet plaque (L=0.06419, R-B=+98, minCR(wallRim)=3.14)
});

/**
 * Architectural pigments exclusively for 3F Imperial Seal Court static terrain
 * ([WORLD-VIS-3F-SEAL-COURT-DUAL-TONE-AND-CORRIDOR-SEPARATION], R55 [WORLD-AUD-55.3]): raised 2x2
 * imperial sandstone dais (`sandstoneSlab`), oxidized verdigris seal-channel & corridor fillet
 * (`verdigrisInlay`), sunken shadow-slate corridor shoulder lane (`corridorSlate`), and wall-cap v1
 * oxidized-verdigris seal-tablet backplate (`wallVerdigris`). All walkable pigments stay strictly
 * L <= 0.022 < L(wallCap) and >= 4.5:1 across 19 FGs in Normal + Machado P/D/T (with stacked static
 * motifs & Pass 2a-seal embers also clearing >= 4.5:1 & zero wall/floor inversion); `wallVerdigris`
 * clears `wallRimColor` >= 4.5:1.
 */
export const SEAL_COURT_ARCHITECTURE_PIGMENTS = Object.freeze({
  sandstoneSlab: '#2A1A0C', // L=0.01258<=0.016, warm imperial sandstone dais, minCR=5.38(bare), 5.08(+embF), 4.64(+bev28), 4.53(+seal32), 4.54(+brk12)
  verdigrisInlay: '#041D22', // L=0.01020<=0.011, H=190.0deg S=88%, oxidized verdigris seal-channel ([WORLD-AUD-58.2])
  corridorSlate: '#0B0F13', // L=0.00460<=0.022, cool sunken shadow-slate corridor shoulder, minCR=5.99
  wallVerdigris: '#1E4A4D', // L=0.05709, wall-cap v1 oxidized-verdigris seal-tablet backplate, minCR=4.54 vs wallRim
});

/**
 * Architectural pigments exclusively for 4F Corroding Abyss Aqueduct static terrain
 * ([WORLD-VIS-4F-AQUEDUCT-DUAL-TONE-ELEVATION], [WORLD-VIS-4F-DRY-FLOOR-CHROMA-POP]):
 * raised 2x2 deep abyssal sea-teal causeway platform (`causewayStone`), burnished sluice-brass
 * coping curb, tie-rail, cross-brace & corridor shoulder fillets (`sluiceBrass`), deep sunken
 * 2x2 indigo-slate storm-drain sump bed & corridor outer gutters (`sumpSlate`), and wall-cap v1
 * cast burnished sluice-brass octagonal weir keystone plaque (`wallBrass`). All walkable pigments
 * stay strictly L <= 0.0165 < L(wallCap) so stacked wet-bevel/seepage/glint layers preserve
 * maxL4 <= 0.022 & L < L(wallCap) while clearing >= 5.0:1 bare across 20 FGs in Normal +
 * Machado P/D/T; `wallBrass` clears `wallRimColor` >= 4.0:1 across N/P/D/T.
 */
export const AQUEDUCT_ARCHITECTURE_PIGMENTS = Object.freeze({
  causewayStone: '#00201F', // L=0.01132, maxL4=0.01272[P], H=178.1deg S=100%, deep abyssal sea-teal causeway
  sluiceBrass: '#321800', // L=0.01331, maxL4=0.01495[D], H=28.8deg S=100%, burnished sluice-brass coping & cross-brace (4F special-room inlay safe)
  sumpSlate: '#040B1B', // L=0.00344, maxL4=0.00389[P], H=221.7deg S=85%, deep sunken indigo-slate sump (> 4F abyssBg)
  wallBrass: '#693B00', // L=0.06131, H=33.7deg S=100%, wall-cap v1 burnished brass weir keystone, > wallCap across N/P/D/T & minCR=4.10 vs wallRim
});

/**
 * Architectural pigments exclusively for 5F Resonant Bell Gallery static terrain
 * ([WORLD-VIS-5F-BELL-GALLERY-FINALE-DUAL-TONE-ELEVATION]): tarnished antique bell-gold 2x2
 * sanctum framing band, hub resonator chevron & corridor harmonic runner rails (`bellGoldInlay`),
 * lifted moon-amethyst raised sanctum bay stone & recessed-well curb (`sanctumSlate`), and
 * wall-cap v1 cast bell-gold medallion & twin acoustic cheek plaques (`belfryGoldCrest`).
 * All walkable pigments stay strictly L <= 0.016 << 0.022 < L(wallCap) so both bare surfaces
 * and stacked static/dynamic overlays clear 19-FG Normal + Machado P/D/T >= 4.5:1 and
 * anti-inversion; `belfryGoldCrest` clears `wallRimColor` >= 4.0:1 across Normal + Machado P/D/T.
 */
export const BELL_GALLERY_ARCHITECTURE_PIGMENTS = Object.freeze({
  bellGoldInlay: '#281D07', // L=0.01345<=0.016, tarnished antique bell-gold (40.0°/83%, 135.5° opp), bare minCR=5.28
  sanctumSlate: '#281C2F', // L=0.01487<=0.016, lifted moon-amethyst raised bay stone (277.9°/40%), bare minCR=5.10
  belfryGoldCrest: '#5A4918', // L=0.07005, wall-cap v1 cast bell-gold medallion & cheek plaques, minCR=4.27 vs wallRim
});

/**
 * Architectural pigments exclusively for 2F Broken Stele Cloister static terrain
 * ([WORLD-VIS-2F-CLOISTER-ELEVATION], [WORLD-AUD-61.1]): raised 2x2 weathered celadon
 * stele-tablet bay stone (`steleBayCeladon`), aged nephrite-jade outer coping fillets
 * (`steleJadeFillet`), deep sunken obsidian-jade rain-cloister bay & corridor gutter
 * (`sunkenInkSlate`), and wall-cap v1 sculpted celadon pediment slab (`wallCeladonPlaque`)
 * with inset dark obsidian broken-stele core (`wallObsidianCore`). Every pigment stays
 * strictly H in [130°, 166°] (< 170°, zero frost-aqua bleed); all walkable pigments stay
 * L <= 0.012 bare and L <= 0.022 / >= 4.5:1 across 20 FGs (Normal + Machado P/D/T) under
 * mist, jade veil, special-room inlays, 8-stack lichen, and stroke crossings.
 */
export const STELE_CLOISTER_ARCHITECTURE_PIGMENTS = Object.freeze({
  steleBayCeladon: '#131E15', // Y=27.01, L=0.01121, H=130.9°, S=36.7%, R-B=-2 (+ATMO3 maxL=0.02139, +Veil+ATMO3 maxL=0.02191 N/P/D/T)
  steleJadeFillet: '#0F1D18', // Y=25.63, L=0.01036, H=158.6°, S=48.3%, R-B=-9 (+ATMO3 maxL=0.02082, +Veil+ATMO3 maxL=0.02181 N/P/D/T)
  sunkenInkSlate: '#050A06', // Y=8.65, L=0.00262, H=132.0°, S=50.0%, R-B=-1 (> abyssBg #040603)
  wallCeladonPlaque: '#135243', // Y=67.52, L=0.06578, H=165.7°, S=76.8%, R-B=-48, rimCR=4.85 Protan / 5.09 Normal
  wallObsidianCore: '#0D352B', // Y=43.77, L=0.02806, H=165.0°, S=75.5%, R-B=-30, rimCR=7.36 Protan / 7.55 Normal
});

// Pre-register every unique Floor 2-5 palette, minimap, and 1F/2F/3F/4F/5F inlay/architecture pigment hex into Tier-1
// PALETTE_ALPHA_TABLES before buildMinimapPalette/buildFloorSpecialRoomInlayStyles run so
// all withAlpha() lookups bypass Tier-2 LRU churn.
{
  const uniqueThemeHexes = new Set<string>();
  for (const floor of [2, 3, 4, 5] as const) {
    const paletteValues = Object.values(FLOOR_THEMES[floor].palette);
    for (let i = 0; i < paletteValues.length; i += 1) {
      const hex = paletteValues[i];
      if (hex !== undefined) {
        uniqueThemeHexes.add(hex);
      }
    }
    const cellOverride = THEMED_MINIMAP_CELL_COLORS[floor];
    uniqueThemeHexes.add(cellOverride.floorExplored);
    uniqueThemeHexes.add(cellOverride.floorVisible);
    uniqueThemeHexes.add(cellOverride.wallVisible);
    uniqueThemeHexes.add(cellOverride.wallExplored);
  }
  uniqueThemeHexes.add(STELE_STONE_MOSS.dark);
  uniqueThemeHexes.add(STELE_STONE_MOSS.mid);
  uniqueThemeHexes.add(STELE_STONE_MOSS.bright);
  uniqueThemeHexes.add(STELE_LIMESTONE_COPING_LIGHT);
  const courtyardInlayHexes = Object.values(COURTYARD_SPECIAL_ROOM_PIGMENTS);
  for (let i = 0; i < courtyardInlayHexes.length; i += 1) {
    const hex = courtyardInlayHexes[i];
    if (hex !== undefined) {
      uniqueThemeHexes.add(hex);
    }
  }
  for (const floor of [2, 3, 4, 5] as const) {
    const subtractiveInlayHexes = Object.values(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor]);
    for (let i = 0; i < subtractiveInlayHexes.length; i += 1) {
      const hex = subtractiveInlayHexes[i];
      if (hex !== undefined) {
        uniqueThemeHexes.add(hex);
      }
    }
  }
  const courtyardArchHexes = Object.values(COURTYARD_ARCHITECTURE_PIGMENTS);
  for (let i = 0; i < courtyardArchHexes.length; i += 1) {
    const hex = courtyardArchHexes[i];
    if (hex !== undefined) {
      uniqueThemeHexes.add(hex);
    }
  }
  const sealCourtArchHexes = Object.values(SEAL_COURT_ARCHITECTURE_PIGMENTS);
  for (let i = 0; i < sealCourtArchHexes.length; i += 1) {
    const hex = sealCourtArchHexes[i];
    if (hex !== undefined) {
      uniqueThemeHexes.add(hex);
    }
  }
  const aqueductArchHexes = Object.values(AQUEDUCT_ARCHITECTURE_PIGMENTS);
  for (let i = 0; i < aqueductArchHexes.length; i += 1) {
    const hex = aqueductArchHexes[i];
    if (hex !== undefined) {
      uniqueThemeHexes.add(hex);
    }
  }
  const bellGalleryArchHexes = Object.values(BELL_GALLERY_ARCHITECTURE_PIGMENTS);
  for (let i = 0; i < bellGalleryArchHexes.length; i += 1) {
    const hex = bellGalleryArchHexes[i];
    if (hex !== undefined) {
      uniqueThemeHexes.add(hex);
    }
  }
  const steleCloisterArchHexes = Object.values(STELE_CLOISTER_ARCHITECTURE_PIGMENTS);
  for (let i = 0; i < steleCloisterArchHexes.length; i += 1) {
    const hex = steleCloisterArchHexes[i];
    if (hex !== undefined) {
      uniqueThemeHexes.add(hex);
    }
  }
  registerAlphaTableHexes(Array.from(uniqueThemeHexes));
}

const STELE_MOSS_STYLES = Object.freeze({
  dark12: withAlpha(STELE_STONE_MOSS.dark, 0.01),
  dark16: withAlpha(STELE_STONE_MOSS.dark, 0.014),
  dark18: withAlpha(STELE_STONE_MOSS.dark, 0.018),
  mid04: withAlpha(STELE_STONE_MOSS.mid, 0.004),
  mid06: withAlpha(STELE_STONE_MOSS.mid, 0.005),
  mid08: withAlpha(STELE_STONE_MOSS.mid, 0.006),
  mid10: withAlpha(STELE_STONE_MOSS.mid, 0.008),
  bright04: withAlpha(STELE_STONE_MOSS.bright, 0.002),
  bright08: withAlpha(STELE_STONE_MOSS.bright, 0.001),
  pedimentWash: withAlpha(STELE_STONE_MOSS.dark, 0.38),
  pedimentMid: withAlpha(STELE_STONE_MOSS.mid, 0.34),
  pedimentBright: withAlpha(STELE_STONE_MOSS.bright, 0.28),
});

function buildMinimapPalette(floor: FloorNumber, p: FloorThemePalette): FloorMinimapPalette {
  const cellOverride = floor === 1 ? undefined : THEMED_MINIMAP_CELL_COLORS[floor];
  return Object.freeze({
    bg: p.abyssBg,
    wallVisible: cellOverride !== undefined ? cellOverride.wallVisible : p.wallCap,
    wallExplored: cellOverride !== undefined ? cellOverride.wallExplored : p.abyssGlint,
    floorVisible: cellOverride !== undefined ? cellOverride.floorVisible : p.floorWash,
    floorExplored: cellOverride !== undefined ? cellOverride.floorExplored : p.floorBase,
    wallRim: p.wallRimColor,
    wallRimExplored: withAlpha(p.wallRimColor, floor === 1 ? 0.88 : 0.72),
    floorLantern: withAlpha(p.lanternCorePrimary, floor === 1 ? 0.09 : 0.14),
  });
}

const FLOOR_MINIMAP_PALETTES: Readonly<Record<FloorNumber, FloorMinimapPalette>> = Object.freeze({
  1: buildMinimapPalette(1, FLOOR_THEMES[1].palette),
  2: buildMinimapPalette(2, FLOOR_THEMES[2].palette),
  3: buildMinimapPalette(3, FLOOR_THEMES[3].palette),
  4: buildMinimapPalette(4, FLOOR_THEMES[4].palette),
  5: buildMinimapPalette(5, FLOOR_THEMES[5].palette),
});

for (const floor of [2, 3, 4, 5] as const) {
  registerAlphaTableHexes(Object.values(FLOOR_MINIMAP_PALETTES[floor]));
}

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
const SEED_PREFIX_COURTYARD_PLINTH = hashVisualSeed('floor:f1:plinth:');
const SEED_PREFIX_COURTYARD_CORRIDOR = hashVisualSeed('floor:f1:corridor:');
const SEED_PREFIX_STELE_PLAQUE = hashVisualSeed('floor:f2:plaque:');
const SEED_PREFIX_STELE_CORRIDOR = hashVisualSeed('floor:f2:corridor:');
const SEED_PREFIX_STELE_BLOCK = hashVisualSeed('floor:f2:block:');
const SEED_PREFIX_SEAL_COURT_CORRIDOR = hashVisualSeed('floor:f3:corridor:');
const SEED_PREFIX_SEAL_COURT_PLINTH = hashVisualSeed('floor:f3:plinth:');
const SEED_PREFIX_AQUEDUCT_CORRIDOR = hashVisualSeed('floor:f4:corridor:');
const SEED_PREFIX_AQUEDUCT_VALVE = hashVisualSeed('floor:f4:valve:');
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

function safeGridSeedToken(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    return 'undefined';
  }
  return '';
}

/**
 * Computes the bit-exact FNV-1a 32-bit hash of `${prefixStr}${a}:${b}` with zero
 * string allocations for safe integer grid coordinates.
 */
export function hashGridSeed(prefixSeed: number, prefixStr: string, a: number, b: number): number {
  if (
    Number.isInteger(prefixSeed) &&
    prefixSeed >= 0 &&
    prefixSeed <= 0xffffffff &&
    Number.isSafeInteger(a) &&
    Number.isSafeInteger(b)
  ) {
    let h = hashFnvInt(prefixSeed, a);
    h ^= 58; // ':'
    h = Math.imul(h, 0x01000193);
    return hashFnvInt(h, b);
  }
  return hashVisualSeed(
    `${safeGridSeedToken(prefixStr)}${safeGridSeedToken(a)}:${safeGridSeedToken(b)}`,
  );
}

function pickWashAlpha(): number {
  const idx = Math.floor(nextTileRng() * SLAB_WASH_ALPHAS.length);
  return SLAB_WASH_ALPHAS[idx] ?? 0;
}

function clampCoord(val: number, minVal: number, maxVal: number): number {
  if (maxVal <= minVal) {
    return (minVal + maxVal) * 0.5;
  }
  return val < minVal ? minVal : val > maxVal ? maxVal : val;
}

function traceStelePedestalCornerGrooves(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  pad: number,
  arm: number,
  step: number,
  parity: number,
  offX: number,
  offY: number,
): void {
  const x0 = x + pad + offX;
  const y0 = y + pad + offY;
  const x1 = x + size - pad + offX;
  const y1 = y + size - pad + offY;
  const notchArm = step * 2.1;

  ctx.beginPath();
  // Top-left carved stele pedestal corner groove + recessed inner notch.
  ctx.moveTo(x0, y0 + arm);
  ctx.lineTo(x0, y0);
  ctx.lineTo(x0 + arm, y0);
  ctx.moveTo(x0 + step, y0 + notchArm);
  ctx.lineTo(x0 + step, y0 + step);
  ctx.lineTo(x0 + notchArm, y0 + step);

  // Bottom-right carved stele pedestal corner groove + recessed inner notch.
  ctx.moveTo(x1, y1 - arm);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x1 - arm, y1);
  ctx.moveTo(x1 - step, y1 - notchArm);
  ctx.lineTo(x1 - step, y1 - step);
  ctx.lineTo(x1 - notchArm, y1 - step);

  if (parity === 0) {
    // Top-right corner groove on even gallery flagstones.
    ctx.moveTo(x1 - arm, y0);
    ctx.lineTo(x1, y0);
    ctx.lineTo(x1, y0 + arm);
    ctx.moveTo(x1 - notchArm, y0 + step);
    ctx.lineTo(x1 - step, y0 + step);
    ctx.lineTo(x1 - step, y0 + notchArm);

    // Bottom-left corner groove on even gallery flagstones.
    ctx.moveTo(x0, y1 - arm);
    ctx.lineTo(x0, y1);
    ctx.lineTo(x0 + arm, y1);
    ctx.moveTo(x0 + step, y1 - notchArm);
    ctx.lineTo(x0 + step, y1 - step);
    ctx.lineTo(x0 + notchArm, y1 - step);
  }
  ctx.stroke();
}

function traceSteleCorridorCartouche(
  ctx: CanvasRenderingContext2D,
  horiz: boolean,
  x: number,
  y: number,
  a0: number,
  a1: number,
  c0: number,
  c1: number,
  notchA: number,
  notchC: number,
): void {
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x + a0 + notchA, y + c0);
    ctx.lineTo(x + a1 - notchA, y + c0);
    ctx.lineTo(x + a1 - notchA, y + c0 + notchC);
    ctx.lineTo(x + a1, y + c0 + notchC);
    ctx.lineTo(x + a1, y + c1 - notchC);
    ctx.lineTo(x + a1 - notchA, y + c1 - notchC);
    ctx.lineTo(x + a1 - notchA, y + c1);
    ctx.lineTo(x + a0 + notchA, y + c1);
    ctx.lineTo(x + a0 + notchA, y + c1 - notchC);
    ctx.lineTo(x + a0, y + c1 - notchC);
    ctx.lineTo(x + a0, y + c0 + notchC);
    ctx.lineTo(x + a0 + notchA, y + c0 + notchC);
  } else {
    ctx.moveTo(x + c0, y + a0 + notchA);
    ctx.lineTo(x + c0, y + a1 - notchA);
    ctx.lineTo(x + c0 + notchC, y + a1 - notchA);
    ctx.lineTo(x + c0 + notchC, y + a1);
    ctx.lineTo(x + c1 - notchC, y + a1);
    ctx.lineTo(x + c1 - notchC, y + a1 - notchA);
    ctx.lineTo(x + c1, y + a1 - notchA);
    ctx.lineTo(x + c1, y + a0 + notchA);
    ctx.lineTo(x + c1 - notchC, y + a0 + notchA);
    ctx.lineTo(x + c1 - notchC, y + a0);
    ctx.lineTo(x + c0 + notchC, y + a0);
    ctx.lineTo(x + c0 + notchC, y + a0 + notchA);
  }
  ctx.closePath();
}

/**
 * 2F · 残碑回廊 corridor gallery (`stele_slab` with `corridorAxis !== 'none'`):
 * Continuous seamless double-bordered limestone runner track (`0.17..0.83` outer,
 * `0.24..0.76` inner cloister fillets) flanked by staggered cloister border masonry
 * (`jointA ∈ [0.20..0.42]`, `jointB ∈ [0.58..0.80]`), varied deterministically per
 * `(gridX, gridY, horiz)` across 3 architectural stele-gallery variants (gated at `size >= 16`):
 * - Variant 0 (~38%, plus <16px fallback): Cleaved Fractured Stele Runner with staggered
 *   2-slab split, jagged broken-stele cleavage crack + verdigris mineral vein & shoulder bevel.
 * - Variant 1 (~34%): Twin-Course Inscribed Ashlar Gallery with 3-course staggered limestone
 *   plinth slabs, chiseled transverse bevels, and central ashlar registration groove.
 * - Variant 2 (~28%): Recessed Carved Epitaph Medallion / Notched Stele Cartouche inset
 *   strictly clear of inner rails & doorway sill bands `[0, 0.14]` / `[0.86, 1]` with 2-3
 *   incised epitaph strokes.
 * Paired with restrained side-border lichen flecks and hairline limestone micro-cracks.
 */
function drawSteleCloisterCorridor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  scale: number,
  mortarW: number,
  horiz: boolean,
): void {
  const p = theme.palette;
  const corrMortarW = Math.min(mortarW, size * 0.24);
  const halfMortar = corrMortarW * 0.5;
  const runnerStart = size * 0.17;
  const runnerSpan = size * 0.66;
  const runnerEnd = size - runnerStart;
  const innerA = size * 0.24;
  const innerB = size * 0.76;
  const curbSpan = innerA - runnerStart;
  const innerSpan = innerB - innerA;

  // Independent zero-allocation deterministic seed over (gridX, gridY, horiz).
  let corrSeed = hashGridSeed(SEED_PREFIX_STELE_CORRIDOR, 'floor:f2:corridor:', gridX, gridY);
  if (!horiz) {
    corrSeed = Math.imul(corrSeed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  }
  seedTileRng(corrSeed);

  // Draw ALL per-tile RNG rolls upfront before any size LOD branch (zero cross-size RNG drift).
  const variantRoll = nextTileRng();
  const jointARatio = 0.2 + nextTileRng() * 0.22;
  const jointBRatio = 0.58 + nextTileRng() * 0.22;
  const v0WashFlip = nextTileRng() < 0.5;
  const splitRatio = 0.38 + nextTileRng() * 0.24;
  const zigAFactor = (nextTileRng() - 0.5) * 0.12;
  const zigBFactor = (nextTileRng() - 0.5) * 0.12;
  const course1Ratio = 0.29 + nextTileRng() * 0.07;
  const course2Ratio = 0.64 + nextTileRng() * 0.07;
  const courseWashFlip = nextTileRng() < 0.5;
  const tickCountRoll = nextTileRng();
  const lichenRoll = nextTileRng();
  const lichenSideRoll: 0 | 1 = nextTileRng() < 0.5 ? 0 : 1;
  const lichenPosT = nextTileRng();
  const lichenCountRoll = nextTileRng();
  const lichenOffA0 = nextTileRng() - 0.5;
  const lichenOffC0 = nextTileRng() - 0.5;
  const lichenRadA0 = 0.02 + nextTileRng() * 0.018;
  const lichenRadC0 = 0.013 + nextTileRng() * 0.013;
  const lichenOffA1 = nextTileRng() - 0.5;
  const lichenOffC1 = nextTileRng() - 0.5;
  const lichenRadA1 = 0.02 + nextTileRng() * 0.018;
  const lichenRadC1 = 0.013 + nextTileRng() * 0.013;
  const lichenOffA2 = nextTileRng() - 0.5;
  const lichenOffC2 = nextTileRng() - 0.5;
  const lichenRadA2 = 0.02 + nextTileRng() * 0.018;
  const lichenRadC2 = 0.013 + nextTileRng() * 0.013;
  const crackRoll = nextTileRng();
  const crackSubBand: 0 | 1 = nextTileRng() < 0.5 ? 0 : 1;
  const crackAxisT = nextTileRng();
  const crackCrossT = nextTileRng();
  const crackStepDir = nextTileRng() < 0.5 ? -1 : 1;

  const runnerVariant: 0 | 1 | 2 = variantRoll < 0.38 ? 0 : variantRoll < 0.72 ? 1 : 2;
  const activeVariant: 0 | 1 | 2 = size >= 16 ? runnerVariant : 0;
  const jointA = size * jointARatio;
  const jointB = size * jointBRatio;
  const splitPos = size * splitRatio;
  const course1 = size * course1Ratio;
  const course2 = size * course2Ratio;
  const tickCount = tickCountRoll < 0.5 ? 2 : 3;

  const minFracA = size * 0.24;
  const maxFracA = size * 0.76;
  const a0 = clampCoord(splitPos, minFracA, maxFracA);
  const a1 = clampCoord(splitPos + zigAFactor * size, minFracA, maxFracA);
  const a2 = clampCoord(splitPos + zigBFactor * size, minFracA, maxFracA);
  const a3 = clampCoord(splitPos - zigAFactor * 0.5 * size, minFracA, maxFracA);
  const c0 = runnerStart;
  const c1 = size * 0.38;
  const c2 = size * 0.62;
  const c3 = runnerEnd;

  const lipOff = Math.min(Math.max(0.8, 0.95 * scale), size * 0.03);
  const railStrongLW = Math.min(Math.max(0.85, 1.0 * scale), size * 0.06);
  const filletLW = Math.max(0.75, 0.9 * scale);
  const innerGrooveOff = Math.min(Math.max(0.65, 0.75 * scale), size * 0.025);
  const innerGrooveLW = Math.max(0.8, 0.95 * scale);
  const sideCatchLW = Math.max(0.65, 0.8 * scale);
  const sideCatchOff = Math.max(halfMortar + sideCatchLW * 0.5 + 0.15, 0.85 * scale);

  const tabOutlineLW = Math.max(0.7, 0.95 * scale);
  const tabBevelLW = Math.max(0.6, 0.8 * scale);
  const tabA0 = size * 0.2;
  const tabA1 = size * 0.8;
  const tabCrossPad = filletLW * 0.5 + tabOutlineLW * 0.5 + Math.max(0.45, size * 0.032);
  const tabC0 = innerA + tabCrossPad;
  const tabC1 = innerB - tabCrossPad;
  const tabNotchA = (tabA1 - tabA0) * 0.14;
  const tabNotchC = (tabC1 - tabC0) * 0.16;

  // 0. Sunken flanking cloister side gutters [0..0.17] & [0.83..1.0] (solid wallShadowInk under
  //    re-grounded floorBase runner track: 0 extra rgba tokens, avoids outer-edge .x5 rounding
  //    overshoot at odd compact sizes like 15px, and lifts corridor arcade silhouette vs rooms).
  ctx.fillStyle = p.wallShadowInk;
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = p.floorBase;
  if (horiz) {
    ctx.fillRect(x, y + runnerStart, size, runnerSpan);
  } else {
    ctx.fillRect(x + runnerStart, y, runnerSpan, size);
  }

  // 1. Layer A substrate wash inside the centered carved runner track [0.17..0.83] (all L <= 0.022).
  if (activeVariant === 0) {
    // Variant 0 (~38%, plus graceful <16px fallback): Cleaved Fractured Stele Runner.
    const v0BaseWash = v0WashFlip ? 0.68 : 0.48;
    ctx.fillStyle = withAlpha(p.floorWash, v0BaseWash);
    if (horiz) {
      ctx.fillRect(x, y + runnerStart, size, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y, runnerSpan, size);
    }
    ctx.fillStyle = withAlpha(p.floorWash, 0.28);
    if (size >= 8) {
      // Follow the exact jagged transverse cleavage so the two broken halves have clean distinct tone.
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + a0, y + c0);
        ctx.lineTo(x + a1, y + c1);
        ctx.lineTo(x + a2, y + c2);
        ctx.lineTo(x + a3, y + c3);
        ctx.lineTo(x + size, y + c3);
        ctx.lineTo(x + size, y + c0);
      } else {
        ctx.moveTo(x + c0, y + a0);
        ctx.lineTo(x + c1, y + a1);
        ctx.lineTo(x + c2, y + a2);
        ctx.lineTo(x + c3, y + a3);
        ctx.lineTo(x + c3, y + size);
        ctx.lineTo(x + c0, y + size);
      }
      ctx.closePath();
      ctx.fill();
    } else if (horiz) {
      ctx.fillRect(x + a0, y + runnerStart, size - a0, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y + a0, runnerSpan, size - a0);
    }
  } else if (activeVariant === 1) {
    // Variant 1 (~34%, size >= 16): Twin-Course Inscribed Ashlar Gallery (3 staggered courses).
    const washA = courseWashFlip ? 0.68 : 0.48;
    const washC = courseWashFlip ? 0.48 : 0.68;
    ctx.fillStyle = withAlpha(p.floorWash, washA);
    if (horiz) {
      ctx.fillRect(x, y + runnerStart, course1, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y, runnerSpan, course1);
    }
    ctx.fillStyle = withAlpha(p.floorWash, 0.78);
    if (horiz) {
      ctx.fillRect(x + course1, y + runnerStart, course2 - course1, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y + course1, runnerSpan, course2 - course1);
    }
    ctx.fillStyle = withAlpha(p.floorWash, washC);
    if (horiz) {
      ctx.fillRect(x + course2, y + runnerStart, size - course2, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y + course2, runnerSpan, size - course2);
    }
  } else {
    // Variant 2 (~28%, size >= 16): Recessed Carved Epitaph Medallion / Notched Stele Cartouche.
    ctx.fillStyle = withAlpha(p.floorWash, 0.62);
    if (horiz) {
      ctx.fillRect(x, y + runnerStart, size, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y, runnerSpan, size);
    }
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 1a. Deepened flanking obsidian rain-gutters & sunken central cloister channel (size >= 24,
  //     pure butt-capped strokes, 0 extra rgba tokens, 0 .xx5 centipixel ties across 48..64px).
  if (size >= 24) {
    const gutterW = size * 0.168;
    const g0 = size * 0.084;
    const g1 = size * 0.916;
    ctx.strokeStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate;
    ctx.lineWidth = gutterW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + g0);
      ctx.lineTo(x + size, y + g0);
      ctx.moveTo(x, y + g1);
      ctx.lineTo(x + size, y + g1);
    } else {
      ctx.moveTo(x + g0, y);
      ctx.lineTo(x + g0, y + size);
      ctx.moveTo(x + g1, y);
      ctx.lineTo(x + g1, y + size);
    }
    ctx.stroke();

    const midC = size * 0.5;
    ctx.strokeStyle =
      activeVariant === 1 ? p.floorBase : STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate;
    ctx.lineWidth = innerSpan;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + midC);
      ctx.lineTo(x + size, y + midC);
    } else {
      ctx.moveTo(x + midC, y);
      ctx.lineTo(x + midC, y + size);
    }
    ctx.stroke();

    if (activeVariant === 1) {
      ctx.strokeStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate;
      ctx.lineWidth = size * 0.32;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x, y + midC);
        ctx.lineTo(x + size, y + midC);
      } else {
        ctx.moveTo(x + midC, y);
        ctx.lineTo(x + midC, y + size);
      }
      ctx.stroke();
    }
  }

  if (activeVariant === 2) {
    ctx.fillStyle = withAlpha(p.crackInk, 0.42);
    traceSteleCorridorCartouche(ctx, horiz, x, y, tabA0, tabA1, tabC0, tabC1, tabNotchA, tabNotchC);
    ctx.fill();
  }

  // 1b. Raised parallel moonlit limestone runner curbs [0.17..0.24] & [0.76..0.83] (solid floorWash,
  //     L = 0.01183 <= 0.022 < L(wallCap), >= 4.67:1 even under 3-layer mist stack, 0 extra rgba tokens)
  //     paired with spaced transverse broken-stele threshold sleeper bars (size >= 16, strictly inside [0.155..0.845]).
  ctx.fillStyle = p.floorWash;
  if (horiz) {
    ctx.fillRect(x, y + runnerStart, size, curbSpan);
    ctx.fillRect(x, y + innerB, size, runnerEnd - innerB);
  } else {
    ctx.fillRect(x + runnerStart, y, curbSpan, size);
    ctx.fillRect(x + innerB, y, runnerEnd - innerB, size);
  }

  // Raised pale-celadon curb caps strictly inset inside [0.172..0.240] & [0.760..0.828] (size >= 24).
  if (size >= 24) {
    const cap0 = size * 0.206;
    const cap1 = size * 0.794;
    ctx.strokeStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon;
    ctx.lineWidth = size * 0.068;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + cap0);
      ctx.lineTo(x + size, y + cap0);
      ctx.moveTo(x, y + cap1);
      ctx.lineTo(x + size, y + cap1);
    } else {
      ctx.moveTo(x + cap0, y);
      ctx.lineTo(x + cap0, y + size);
      ctx.moveTo(x + cap1, y);
      ctx.lineTo(x + cap1, y + size);
    }
    ctx.stroke();
  }

  if (size >= 16) {
    const sleeperW = Math.max(1.4, size * 0.042);
    const undercutW = Math.max(0.9, size * 0.022);
    const barC0 = innerA + Math.max(0.4, size * 0.014);
    const barCSpan = innerSpan - Math.max(0.8, size * 0.028);
    if (barCSpan > 1) {
      if (activeVariant === 0) {
        const barA = splitPos > size * 0.5 ? size * 0.164 : size * 0.836 - sleeperW - undercutW;
        ctx.fillStyle = p.floorWash;
        if (horiz) {
          ctx.fillRect(x + barA, y + barC0, sleeperW, barCSpan);
        } else {
          ctx.fillRect(x + barC0, y + barA, barCSpan, sleeperW);
        }
        ctx.fillStyle = p.wallShadowInk;
        if (horiz) {
          ctx.fillRect(x + barA + sleeperW, y + barC0, undercutW, barCSpan);
        } else {
          ctx.fillRect(x + barC0, y + barA + sleeperW, barCSpan, undercutW);
        }
      } else if (activeVariant === 1) {
        const s1A = Math.max(size * 0.16, course1 - sleeperW - undercutW);
        const s2A = Math.min(size * 0.84 - sleeperW - undercutW, course2 + halfMortar);
        ctx.fillStyle = p.wallShadowInk;
        if (horiz) {
          ctx.fillRect(x + s1A, y + barC0, undercutW, barCSpan);
          ctx.fillRect(x + s2A + sleeperW, y + barC0, undercutW, barCSpan);
        } else {
          ctx.fillRect(x + barC0, y + s1A, barCSpan, undercutW);
          ctx.fillRect(x + barC0, y + s2A + sleeperW, barCSpan, undercutW);
        }
        ctx.fillStyle = p.floorWash;
        if (horiz) {
          ctx.fillRect(x + s1A + undercutW, y + barC0, sleeperW, barCSpan);
          ctx.fillRect(x + s2A, y + barC0, sleeperW, barCSpan);
        } else {
          ctx.fillRect(x + barC0, y + s1A + undercutW, barCSpan, sleeperW);
          ctx.fillRect(x + barC0, y + s2A, barCSpan, sleeperW);
        }
      } else {
        const v2TabOutlineLW = Math.max(0.7, 0.95 * scale);
        const leftSillA = size * 0.158;
        const maxSillW = tabA0 - v2TabOutlineLW * 0.5 - leftSillA - 0.1;
        const sillW = Math.min(Math.max(1.2, Math.min(sleeperW * 0.8, size * 0.03)), maxSillW);
        if (sillW >= 0.4) {
          const rightSillA = size * 0.842 - sillW;
          ctx.fillStyle = p.floorWash;
          if (horiz) {
            ctx.fillRect(x + leftSillA, y + barC0, sillW, barCSpan);
            ctx.fillRect(x + rightSillA, y + barC0, sillW, barCSpan);
          } else {
            ctx.fillRect(x + barC0, y + leftSillA, barCSpan, sillW);
            ctx.fillRect(x + barC0, y + rightSillA, barCSpan, sillW);
          }
        }
      }
    }
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 2. Continuous pale ash-limestone runner track rails & inner recessed cloister slab borders
  //    drawn unbroken 0..size across every corridor tile for seamless tile-to-tile connection.
  if (size >= 8) {
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.018);
    ctx.lineWidth = railStrongLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + runnerStart + lipOff);
      ctx.lineTo(x + size, y + runnerStart + lipOff);
      ctx.moveTo(x, y + runnerEnd + lipOff);
      ctx.lineTo(x + size, y + runnerEnd + lipOff);
    } else {
      ctx.moveTo(x + runnerStart + lipOff, y);
      ctx.lineTo(x + runnerStart + lipOff, y + size);
      ctx.moveTo(x + runnerEnd + lipOff, y);
      ctx.lineTo(x + runnerEnd + lipOff, y + size);
    }
    ctx.stroke();

    // Inner recessed cloister slab framing fillet + paired dark incised channel.
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.037);
    ctx.lineWidth = filletLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + innerA);
      ctx.lineTo(x + size, y + innerA);
      ctx.moveTo(x, y + innerB);
      ctx.lineTo(x + size, y + innerB);
    } else {
      ctx.moveTo(x + innerA, y);
      ctx.lineTo(x + innerA, y + size);
      ctx.moveTo(x + innerB, y);
      ctx.lineTo(x + innerB, y + size);
    }
    ctx.stroke();

    ctx.strokeStyle = withAlpha(p.abyssBg, 0.76);
    ctx.lineWidth = innerGrooveLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + innerA - innerGrooveOff);
      ctx.lineTo(x + size, y + innerA - innerGrooveOff);
      ctx.moveTo(x, y + innerB + innerGrooveOff);
      ctx.lineTo(x + size, y + innerB + innerGrooveOff);
    } else {
      ctx.moveTo(x + innerA - innerGrooveOff, y);
      ctx.lineTo(x + innerA - innerGrooveOff, y + size);
      ctx.moveTo(x + innerB + innerGrooveOff, y);
      ctx.lineTo(x + innerB + innerGrooveOff, y + size);
    }
    ctx.stroke();

    // Layer B: Subtle staggered side-border masonry cross-seam bevel catchlights (deltaL <= 0.022),
    // placed inward from jointA/jointB and strictly clearing borders, curb seams & outer rail lip.
    const borderPad = Math.max(0.25, halfMortar * 0.6);
    const side0C0 = borderPad;
    const side0C1 = runnerStart - halfMortar - 0.25;
    const side1C0 = runnerEnd + lipOff + railStrongLW * 0.5 + 0.25;
    const side1C1 = size - borderPad;
    if (side0C1 > side0C0 + 0.2 && side1C1 > side1C0 + 0.2) {
      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.008);
      ctx.lineWidth = sideCatchLW;
      ctx.beginPath();
      const catchA = jointA + sideCatchOff;
      const catchB = jointB - sideCatchOff;
      if (horiz) {
        ctx.moveTo(x + catchA, y + side0C0);
        ctx.lineTo(x + catchA, y + side0C1);
        ctx.moveTo(x + catchB, y + side1C0);
        ctx.lineTo(x + catchB, y + side1C1);
      } else {
        ctx.moveTo(x + side0C0, y + catchA);
        ctx.lineTo(x + side0C1, y + catchA);
        ctx.moveTo(x + side1C0, y + catchB);
        ctx.lineTo(x + side1C1, y + catchB);
      }
      ctx.stroke();
    }
  }

  // 3. Outer incised runner border grooves, leading tile seam, staggered flanking cloister
  //    masonry cross-seams (jointA ∈ [0.20..0.42], jointB ∈ [0.58..0.80]), & V1 ashlar joints.
  ctx.strokeStyle = withAlpha(p.crackInk, 0.78);
  ctx.lineWidth = corrMortarW;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x, y + runnerStart);
    ctx.lineTo(x + size, y + runnerStart);
    ctx.moveTo(x, y + runnerEnd);
    ctx.lineTo(x + size, y + runnerEnd);
    ctx.moveTo(x + halfMortar, y);
    ctx.lineTo(x + halfMortar, y + size);
    ctx.moveTo(x + jointA, y);
    ctx.lineTo(x + jointA, y + runnerStart);
    ctx.moveTo(x + jointB, y + runnerEnd);
    ctx.lineTo(x + jointB, y + size);
    if (activeVariant === 1) {
      ctx.moveTo(x + course1, y + runnerStart);
      ctx.lineTo(x + course1, y + runnerEnd);
      ctx.moveTo(x + course2, y + runnerStart);
      ctx.lineTo(x + course2, y + runnerEnd);
    }
  } else {
    ctx.moveTo(x + runnerStart, y);
    ctx.lineTo(x + runnerStart, y + size);
    ctx.moveTo(x + runnerEnd, y);
    ctx.lineTo(x + runnerEnd, y + size);
    ctx.moveTo(x, y + halfMortar);
    ctx.lineTo(x + size, y + halfMortar);
    ctx.moveTo(x, y + jointA);
    ctx.lineTo(x + runnerStart, y + jointA);
    ctx.moveTo(x + runnerEnd, y + jointB);
    ctx.lineTo(x + size, y + jointB);
    if (activeVariant === 1) {
      ctx.moveTo(x + runnerStart, y + course1);
      ctx.lineTo(x + runnerEnd, y + course1);
      ctx.moveTo(x + runnerStart, y + course2);
      ctx.lineTo(x + runnerEnd, y + course2);
    }
  }
  ctx.stroke();

  // 3b. Restrained moss-celadon mortar patina ticks tucked along the recessed curb seams
  //     (size >= 12; reuses corridor dark18 + mid06 so unique corridor rgba stays <= 24;
  //     stacked floorWash -> dark18 -> mid06 stays strictly L = 0.01499 <= 0.022
  //     < L(wallCap) with worst Machado CVD foeOchre/Protan = 5.012:1 >= 4.5:1;
  //     clears (0.14, 0.86) doorway sills and gates inner ticks clear of railStrong & fillet).
  if (size >= 12) {
    const curbDarkLW = Math.min(0.88 * scale, size * 0.04);
    const curbMidLW = Math.min(0.72 * scale, size * 0.03);
    const patinaMinA = Math.max(size * 0.17, size * 0.14 + curbDarkLW * 0.5 + 0.34);
    const patinaMaxA = Math.min(size * 0.83, size * 0.86 - curbDarkLW * 0.5 - 0.34);
    const darkHalf = size * 0.04;
    const midHalf = size * 0.02;
    const curbInner0 = size * 0.22;
    const curbInner1 = size * 0.78;
    const drawInnerCurb =
      curbInner0 - curbDarkLW * 0.5 > runnerStart + lipOff + railStrongLW * 0.5 &&
      curbInner0 + curbDarkLW * 0.5 < innerA - filletLW * 0.5;
    const oppJointA = size - jointA;
    const oppJointB = size - jointB;

    const dA0 = clampCoord(jointA - darkHalf, patinaMinA, patinaMaxA);
    const dA1 = clampCoord(jointA + darkHalf, patinaMinA, patinaMaxA);
    const dB0 = clampCoord(jointB - darkHalf, patinaMinA, patinaMaxA);
    const dB1 = clampCoord(jointB + darkHalf, patinaMinA, patinaMaxA);
    const dIA0 = clampCoord(oppJointA - darkHalf, patinaMinA, patinaMaxA);
    const dIA1 = clampCoord(oppJointA + darkHalf, patinaMinA, patinaMaxA);
    const dIB0 = clampCoord(oppJointB - darkHalf, patinaMinA, patinaMaxA);
    const dIB1 = clampCoord(oppJointB + darkHalf, patinaMinA, patinaMaxA);

    if (dA1 > dA0 + 0.25 && dB1 > dB0 + 0.25) {
      ctx.strokeStyle = STELE_MOSS_STYLES.dark18;
      ctx.lineWidth = curbDarkLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + dA0, y + runnerStart);
        ctx.lineTo(x + dA1, y + runnerStart);
        ctx.moveTo(x + dB0, y + runnerEnd);
        ctx.lineTo(x + dB1, y + runnerEnd);
        if (drawInnerCurb) {
          ctx.moveTo(x + dIA0, y + curbInner0);
          ctx.lineTo(x + dIA1, y + curbInner0);
          ctx.moveTo(x + dIB0, y + curbInner1);
          ctx.lineTo(x + dIB1, y + curbInner1);
        }
      } else {
        ctx.moveTo(x + runnerStart, y + dA0);
        ctx.lineTo(x + runnerStart, y + dA1);
        ctx.moveTo(x + runnerEnd, y + dB0);
        ctx.lineTo(x + runnerEnd, y + dB1);
        if (drawInnerCurb) {
          ctx.moveTo(x + curbInner0, y + dIA0);
          ctx.lineTo(x + curbInner0, y + dIA1);
          ctx.moveTo(x + curbInner1, y + dIB0);
          ctx.lineTo(x + curbInner1, y + dIB1);
        }
      }
      ctx.stroke();

      const mA0 = clampCoord(jointA - midHalf, patinaMinA, patinaMaxA);
      const mA1 = clampCoord(jointA + midHalf, patinaMinA, patinaMaxA);
      const mB0 = clampCoord(jointB - midHalf, patinaMinA, patinaMaxA);
      const mB1 = clampCoord(jointB + midHalf, patinaMinA, patinaMaxA);
      const mIA0 = clampCoord(oppJointA - midHalf, patinaMinA, patinaMaxA);
      const mIA1 = clampCoord(oppJointA + midHalf, patinaMinA, patinaMaxA);
      const mIB0 = clampCoord(oppJointB - midHalf, patinaMinA, patinaMaxA);
      const mIB1 = clampCoord(oppJointB + midHalf, patinaMinA, patinaMaxA);

      ctx.strokeStyle = STELE_MOSS_STYLES.mid06;
      ctx.lineWidth = curbMidLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + mA0, y + runnerStart);
        ctx.lineTo(x + mA1, y + runnerStart);
        ctx.moveTo(x + mB0, y + runnerEnd);
        ctx.lineTo(x + mB1, y + runnerEnd);
        if (drawInnerCurb) {
          ctx.moveTo(x + mIA0, y + curbInner0);
          ctx.lineTo(x + mIA1, y + curbInner0);
          ctx.moveTo(x + mIB0, y + curbInner1);
          ctx.lineTo(x + mIB1, y + curbInner1);
        }
      } else {
        ctx.moveTo(x + runnerStart, y + mA0);
        ctx.lineTo(x + runnerStart, y + mA1);
        ctx.moveTo(x + runnerEnd, y + mB0);
        ctx.lineTo(x + runnerEnd, y + mB1);
        if (drawInnerCurb) {
          ctx.moveTo(x + curbInner0, y + mIA0);
          ctx.lineTo(x + curbInner0, y + mIA1);
          ctx.moveTo(x + curbInner1, y + mIB0);
          ctx.lineTo(x + curbInner1, y + mIB1);
        }
      }
      ctx.stroke();
    }
  }

  // 4. Layer A Architectural Details per Variant (all non-continuous ornaments strictly inside [0.14..0.86]).
  const hiOff = Math.min(Math.max(0.65, 0.85 * scale), size * 0.03);
  const veinOff = Math.min(Math.max(0.42, 0.55 * scale), size * 0.02);
  const fracHiLW = Math.max(0.85, 1.0 * scale);
  const fracVeinLW = Math.max(0.7, 0.8 * scale);
  const fracDarkLW = Math.max(0.95, 1.15 * scale);
  const fracMinA = Math.min(a0, a1, a2, a3) - veinOff - fracVeinLW * 0.5;
  const fracMaxA = Math.max(a0, a1, a2, a3) + hiOff + fracHiLW * 0.5;
  const shoulderLW = Math.max(0.65, 0.8 * scale);
  const shoulderC = innerA + filletLW * 0.5 + shoulderLW * 0.5 + Math.max(0.45, size * 0.03);
  const v1BevelLW = Math.max(0.75, 0.9 * scale);
  const v1BevelOff = Math.max(halfMortar + v1BevelLW * 0.5 + 0.2, 0.9 * scale);
  const regDarkLW = Math.max(0.65, 0.85 * scale);
  const regLightLW = Math.max(0.55, 0.75 * scale);
  const regOff = Math.min(Math.max(0.32, 0.5 * scale), size * 0.018);

  if (size >= 8 && activeVariant === 0) {
    // Variant 0: Asymmetric stepped broken-stele cleavage crack + verdigris mineral vein + obsidian cleft.
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.001);
    ctx.lineWidth = fracHiLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x + a0 + hiOff, y + c0);
      ctx.lineTo(x + a1 + hiOff, y + c1);
      ctx.lineTo(x + a2 + hiOff, y + c2);
      ctx.lineTo(x + a3 + hiOff, y + c3);
    } else {
      ctx.moveTo(x + c0, y + a0 + hiOff);
      ctx.lineTo(x + c1, y + a1 + hiOff);
      ctx.lineTo(x + c2, y + a2 + hiOff);
      ctx.lineTo(x + c3, y + a3 + hiOff);
    }
    ctx.stroke();

    ctx.strokeStyle = STELE_MOSS_STYLES.bright08;
    ctx.lineWidth = fracVeinLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x + a0 - veinOff, y + c0);
      ctx.lineTo(x + a1 - veinOff, y + c1);
      ctx.lineTo(x + a2 - veinOff, y + c2);
      ctx.lineTo(x + a3 - veinOff, y + c3);
    } else {
      ctx.moveTo(x + c0, y + a0 - veinOff);
      ctx.lineTo(x + c1, y + a1 - veinOff);
      ctx.lineTo(x + c2, y + a2 - veinOff);
      ctx.lineTo(x + c3, y + a3 - veinOff);
    }
    ctx.stroke();

    ctx.strokeStyle = withAlpha(p.abyssBg, 0.8);
    ctx.lineWidth = fracDarkLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x + a0, y + c0);
      ctx.lineTo(x + a1, y + c1);
      ctx.lineTo(x + a2, y + c2);
      ctx.lineTo(x + a3, y + c3);
    } else {
      ctx.moveTo(x + c0, y + a0);
      ctx.lineTo(x + c1, y + a1);
      ctx.lineTo(x + c2, y + a2);
      ctx.lineTo(x + c3, y + a3);
    }
    ctx.stroke();

    // Subtle limestone shoulder highlight on the wider unbroken slab half (size >= 16, deltaL <= 0.022).
    if (size >= 16) {
      const leftAvail = fracMinA - size * 0.18;
      const rightAvail = size * 0.82 - fracMaxA;
      const shA0 = leftAvail >= rightAvail ? size * 0.18 : fracMaxA + 0.55;
      const shA1 = leftAvail >= rightAvail ? fracMinA - 0.55 : size * 0.82;
      if (shA1 > shA0 + 0.5) {
        ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.035);
        ctx.lineWidth = shoulderLW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + shA0, y + shoulderC);
          ctx.lineTo(x + shA1, y + shoulderC);
        } else {
          ctx.moveTo(x + shoulderC, y + shA0);
          ctx.lineTo(x + shoulderC, y + shA1);
        }
        ctx.stroke();
      }
    }
  } else if (activeVariant === 1) {
    // Variant 1 (size >= 16): Crisp chiseled transverse bevels (wallTrimStrong@0.014, L <= 0.022)
    // strictly clearing both inner cloister framing fillets & outer curb rails across 16..64px.
    const bevelCrossPad = Math.max(0.45, 0.75 * scale);
    const bevC0 = innerA + filletLW * 0.5 + bevelCrossPad;
    const bevC1 = innerB - filletLW * 0.5 - bevelCrossPad;
    if (bevC1 > bevC0 + 0.5) {
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.014);
      ctx.lineWidth = v1BevelLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + course1 + v1BevelOff, y + bevC0);
        ctx.lineTo(x + course1 + v1BevelOff, y + bevC1);
        ctx.moveTo(x + course2 + v1BevelOff, y + bevC0);
        ctx.lineTo(x + course2 + v1BevelOff, y + bevC1);
      } else {
        ctx.moveTo(x + bevC0, y + course1 + v1BevelOff);
        ctx.lineTo(x + bevC1, y + course1 + v1BevelOff);
        ctx.moveTo(x + bevC0, y + course2 + v1BevelOff);
        ctx.lineTo(x + bevC1, y + course2 + v1BevelOff);
      }
      ctx.stroke();
    }

    // Quiet centered twin-course ashlar registration groove inside the middle plinth slab.
    const regPad = Math.max(0.45, size * 0.035);
    const regA0 = course1 + v1BevelOff + v1BevelLW * 0.5 + regPad;
    const regA1 = course2 - halfMortar - regPad;
    const midC = size * 0.5;
    if (regA1 > regA0 + 0.5) {
      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.035);
      ctx.lineWidth = regLightLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + regA0, y + midC + regOff);
        ctx.lineTo(x + regA1, y + midC + regOff);
      } else {
        ctx.moveTo(x + midC + regOff, y + regA0);
        ctx.lineTo(x + midC + regOff, y + regA1);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.abyssBg, 0.72);
      ctx.lineWidth = regDarkLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + regA0, y + midC);
        ctx.lineTo(x + regA1, y + midC);
      } else {
        ctx.moveTo(x + midC, y + regA0);
        ctx.lineTo(x + midC, y + regA1);
      }
      ctx.stroke();
    }
  } else if (activeVariant === 2) {
    // Variant 2 (size >= 16): Recessed notched-shoulder stele cartouche strictly inside
    // [0.20..0.80] axial x [0.24..0.76] cross with recessed shoulder bevel & 2-3 incised epitaph strokes.
    const bevInset = Math.max((tabOutlineLW + tabBevelLW) * 0.5 + 0.25, 0.85 * scale);
    const botA0 = tabA0 + tabNotchA + bevInset;
    const botA1 = tabA1 - tabNotchA - bevInset;
    const rightC0 = tabC0 + tabNotchC + bevInset;
    const rightC1 = tabC1 - tabNotchC - bevInset;
    if (botA1 > botA0 + 0.5 && rightC1 > rightC0 + 0.5) {
      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.035);
      ctx.lineWidth = tabBevelLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + botA0, y + tabC1 - bevInset);
        ctx.lineTo(x + botA1, y + tabC1 - bevInset);
        ctx.moveTo(x + tabA1 - bevInset, y + rightC0);
        ctx.lineTo(x + tabA1 - bevInset, y + rightC1);
      } else {
        ctx.moveTo(x + tabC1 - bevInset, y + botA0);
        ctx.lineTo(x + tabC1 - bevInset, y + botA1);
        ctx.moveTo(x + rightC0, y + tabA1 - bevInset);
        ctx.lineTo(x + rightC1, y + tabA1 - bevInset);
      }
      ctx.stroke();
    }

    // Crisp incised 12-segment notched-shoulder stele cartouche outline.
    ctx.strokeStyle = withAlpha(p.abyssBg, 0.78);
    ctx.lineWidth = tabOutlineLW;
    traceSteleCorridorCartouche(ctx, horiz, x, y, tabA0, tabA1, tabC0, tabC1, tabNotchA, tabNotchC);
    ctx.stroke();

    // 2-3 restrained incised epitaph strokes strictly clearing outline, inner bevel, neighbors & rails.
    const epiDarkLW = Math.max(0.65, 0.9 * scale);
    const epiLightLW = Math.max(0.55, 0.75 * scale);
    const epiOff = Math.min(Math.max(0.28, 0.55 * scale), size * 0.018);
    const epiA0 = tabA0 + tabNotchA + Math.max(0.55, size * 0.035);
    const epiA1 = tabA1 - tabNotchA - Math.max(0.55, size * 0.035) - epiOff;
    const epiC0 = tabC0 + tabOutlineLW * 0.5 + Math.max(0.45, size * 0.035);
    const epiC1 = tabC1 - bevInset - tabBevelLW * 0.5 - epiOff - Math.max(0.35, size * 0.025);
    if (epiA1 > epiA0 + 0.5 && epiC1 > epiC0 + 0.5) {
      const epiStep = (epiA1 - epiA0) / (tickCount + 1);
      for (let pass = 0; pass < 2; pass += 1) {
        const off = pass === 0 ? epiOff : 0;
        ctx.strokeStyle = pass === 0 ? withAlpha(p.wallTrimStrong, 0.014) : withAlpha(p.abyssBg, 0.78);
        ctx.lineWidth = pass === 0 ? epiLightLW : epiDarkLW;
        ctx.beginPath();
        for (let i = 1; i <= tickCount; i += 1) {
          const ta = epiA0 + epiStep * i + off;
          const shorten = i === 2 && tickCount === 3 ? (epiC1 - epiC0) * 0.2 : 0;
          if (horiz) {
            ctx.moveTo(x + ta, y + epiC0 + off);
            ctx.lineTo(x + ta, y + epiC1 - shorten + off);
          } else {
            ctx.moveTo(x + epiC0 + off, y + ta);
            ctx.lineTo(x + epiC1 - shorten + off, y + ta);
          }
        }
        ctx.stroke();
      }
    }
  }

  // 5. Layer C Part 1 (size >= 10, ~34%): Restrained verdigris lichen/mineral patina flecks
  //    clamped strictly into the joint-free side-border zone axis ∈ [0.16*size, 0.84*size],
  //    clearing jointA/jointB + catchlight, tile borders, curb seams/rails & doorway bands,
  //    with 2-3 flecks stacked strictly <= 0.022 deltaL and < L(wallCap).
  const hasCrack = crackRoll < 0.34;
  if (size >= 10 && lichenRoll < 0.34) {
    const fleckCount = lichenCountRoll < 0.5 ? 2 : 3;
    // On Variant 2 cracked tiles (which crack Side 0), place lichen on Side 1 (invariant across all sizes).
    const effSide: 0 | 1 = runnerVariant === 2 && hasCrack ? 1 : lichenSideRoll;
    const jointClearPad = Math.max(0.35, size * 0.03);
    const licAxisLo =
      effSide === 0
        ? Math.max(size * 0.16, jointA + sideCatchOff + sideCatchLW * 0.5 + jointClearPad)
        : size * 0.16;
    const licAxisHi =
      effSide === 0
        ? size * 0.84
        : Math.min(size * 0.84, jointB - sideCatchOff - sideCatchLW * 0.5 - jointClearPad);
    const licBorderPad = Math.min(0.25, size * 0.015);
    const licCurbPad = Math.min(0.25, size * 0.015);
    const side1RailOuter = runnerEnd + lipOff + railStrongLW * 0.5;
    const licCrossLo = effSide === 0 ? licBorderPad : side1RailOuter + licCurbPad;
    const licCrossHi = effSide === 0 ? runnerStart - halfMortar - licCurbPad : size - licBorderPad;
    const crossAvail = licCrossHi - licCrossLo;
    const axisAvail = licAxisHi - licAxisLo;
    if (crossAvail > 0.2 && axisAvail > 0.6) {
      const maxRCross = crossAvail * 0.45;
      const maxRAxis = axisAvail * 0.36;
      const baseAxis = licAxisLo + maxRAxis + lichenPosT * Math.max(0, axisAvail - maxRAxis * 2);
      const baseCross = (licCrossLo + licCrossHi) * 0.5;
      for (let i = 0; i < fleckCount; i += 1) {
        const offA = i === 0 ? lichenOffA0 : i === 1 ? lichenOffA1 : lichenOffA2;
        const offC = i === 0 ? lichenOffC0 : i === 1 ? lichenOffC1 : lichenOffC2;
        const radAF = i === 0 ? lichenRadA0 : i === 1 ? lichenRadA1 : lichenRadA2;
        const radCF = i === 0 ? lichenRadC0 : i === 1 ? lichenRadC1 : lichenRadC2;
        const rAxis = Math.min(Math.max(0.65, size * radAF), maxRAxis);
        const rCross = Math.min(Math.max(0.45, size * radCF), maxRCross);
        const faMin = licAxisLo + rAxis;
        const faMax = Math.max(faMin, licAxisHi - rAxis);
        const fcMin = licCrossLo + rCross;
        const fcMax = Math.max(fcMin, licCrossHi - rCross);
        const fa = clampCoord(baseAxis + offA * size * 0.1, faMin, faMax);
        const fc = clampCoord(baseCross + offC * crossAvail * 0.45, fcMin, fcMax);
        ctx.fillStyle = i === fleckCount - 1 ? STELE_MOSS_STYLES.mid10 : STELE_MOSS_STYLES.dark18;
        if (horiz) {
          fillLocalEllipse(ctx, x + fa, y + fc, rAxis, rCross);
        } else {
          fillLocalEllipse(ctx, x + fc, y + fa, rCross, rAxis);
        }
      }
    }
  }

  // 6. Layer C Part 2 (size >= 16, ~34%): Subtle hairline limestone micro-crack strictly clearing
  //    doorway sill bands [0, 0.14] / [0.86, 1], curb rails, transverse joints/bevels & V2 cartouche.
  if (size >= 16 && hasCrack) {
    const crackLipLW = Math.max(0.55, 0.7 * scale);
    const crackInkLW = Math.max(0.65, 0.85 * scale);
    const crackPad = Math.max(crackLipLW, crackInkLW) * 0.5;
    const crackLipOff = Math.min(Math.max(0.35, 0.55 * scale), size * 0.016);
    const cSafeMin = innerA + filletLW * 0.5 + crackPad + Math.max(0.45, size * 0.03);
    const cSafeMax = innerB - filletLW * 0.5 - crackPad - crackLipOff - Math.max(0.45, size * 0.03);

    let aMin = 0;
    let aMax = 0;
    let cMin = cSafeMin;
    let cMax = cSafeMax;

    if (activeVariant === 0) {
      // Variant 0: Wider unbroken runner half, lower cross sub-band clearing fracture & shoulder bevel.
      const leftAvail = fracMinA - size * 0.16;
      const rightAvail = size * 0.84 - fracMaxA;
      if (leftAvail >= rightAvail) {
        aMin = size * 0.16 + crackPad + 0.2;
        aMax = fracMinA - crackPad - crackLipOff - 0.35;
      } else {
        aMin = fracMaxA + crackPad + 0.35;
        aMax = size * 0.84 - crackPad - crackLipOff - 0.2;
      }
      cMin = Math.max(size * 0.52, shoulderC + shoulderLW * 0.5 + crackPad + 0.35);
      cMax = cSafeMax;
    } else if (activeVariant === 1) {
      // Variant 1: Middle ashlar slab strictly clearing transverse joints/bevels & centered registration groove.
      aMin = course1 + v1BevelOff + v1BevelLW * 0.5 + crackPad + 0.35;
      aMax = course2 - halfMortar - crackPad - crackLipOff - 0.35;
      if (crackSubBand === 0) {
        cMin = cSafeMin;
        cMax = size * 0.5 - regDarkLW * 0.5 - crackPad - crackLipOff - 0.35;
      } else {
        cMin = size * 0.5 + regOff + regLightLW * 0.5 + crackPad + 0.35;
        cMax = cSafeMax;
      }
    } else {
      // Variant 2: Joint-free Side-0 flanking cloister border stone (opposite lichen when both occur).
      aMin = jointA + sideCatchOff + sideCatchLW * 0.5 + crackPad + Math.max(0.35, size * 0.03);
      aMax = size * 0.84 - crackPad - crackLipOff - 0.2;
      cMin = 0.15 + crackInkLW * 0.5;
      cMax = runnerStart - halfMortar - 0.15 - crackLipOff - crackLipLW * 0.5;
    }

    if (aMax > aMin + 0.45 && cMax > cMin + 0.25) {
      const availA = aMax - aMin;
      const aSpan = Math.min(size * 0.14, availA * 0.72);
      const ka0 = aMin + crackAxisT * (availA - aSpan);
      const ka1 = ka0 + aSpan * 0.5;
      const ka2 = ka0 + aSpan;
      const availC = cMax - cMin;
      const cStep = Math.min(size * (activeVariant === 2 ? 0.018 : 0.035), availC * 0.38);
      const cMid = cMin + cStep + crackCrossT * Math.max(0, availC - cStep * 2);
      const kc0 = crackStepDir > 0 ? cMid - cStep : cMid + cStep;
      const kc1 = crackStepDir > 0 ? cMid + cStep : cMid - cStep;

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.011);
      ctx.lineWidth = crackLipLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + ka0 + crackLipOff, y + kc0 + crackLipOff);
        ctx.lineTo(x + ka1 + crackLipOff, y + kc0 + crackLipOff);
        ctx.lineTo(x + ka1 + crackLipOff, y + kc1 + crackLipOff);
        ctx.lineTo(x + ka2 + crackLipOff, y + kc1 + crackLipOff);
      } else {
        ctx.moveTo(x + kc0 + crackLipOff, y + ka0 + crackLipOff);
        ctx.lineTo(x + kc0 + crackLipOff, y + ka1 + crackLipOff);
        ctx.lineTo(x + kc1 + crackLipOff, y + ka1 + crackLipOff);
        ctx.lineTo(x + kc1 + crackLipOff, y + ka2 + crackLipOff);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.crackInk, 0.66);
      ctx.lineWidth = crackInkLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + ka0, y + kc0);
        ctx.lineTo(x + ka1, y + kc0);
        ctx.lineTo(x + ka1, y + kc1);
        ctx.lineTo(x + ka2, y + kc1);
      } else {
        ctx.moveTo(x + kc0, y + ka0);
        ctx.lineTo(x + kc0, y + ka1);
        ctx.lineTo(x + kc1, y + ka1);
        ctx.lineTo(x + kc1, y + ka2);
      }
      ctx.stroke();
    }
  }
}

function hasCtxMethod(
  ctx: CanvasRenderingContext2D,
  method: 'translate' | 'scale' | 'arc' | 'closePath' | 'strokeRect' | 'fill',
): boolean {
  try {
    return typeof ctx[method] === 'function';
  } catch {
    return false;
  }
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
  if (!hasCtxMethod(ctx, 'translate') || !hasCtxMethod(ctx, 'scale')) {
    const r = Math.min(rx, ry);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
  } finally {
    ctx.restore();
  }
}

function traceUpperSemiArch(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
): void {
  if (hasCtxMethod(ctx, 'arc')) {
    ctx.arc(cx, cy, r, Math.PI, 0, false);
    return;
  }
  const diag = r * Math.SQRT1_2;
  ctx.lineTo(cx - diag, cy - diag);
  ctx.lineTo(cx, cy - r);
  ctx.lineTo(cx + diag, cy - diag);
  ctx.lineTo(cx + r, cy);
}

function closeSubpathOrLineTo(
  ctx: CanvasRenderingContext2D,
  startX: number,
  startY: number,
): void {
  if (hasCtxMethod(ctx, 'closePath')) {
    ctx.closePath();
  } else {
    ctx.lineTo(startX, startY);
  }
}

function traceRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  let hasRect = false;
  try {
    hasRect = typeof ctx.rect === 'function';
  } catch {
    hasRect = false;
  }
  if (hasRect) {
    ctx.rect(x, y, w, h);
    return;
  }
  let hasLines = false;
  try {
    hasLines = typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function';
  } catch {
    hasLines = false;
  }
  const hasClosePath = hasLines && hasCtxMethod(ctx, 'closePath');
  if (hasLines) {
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    if (hasClosePath) {
      ctx.closePath();
    } else {
      ctx.lineTo(x, y);
    }
  }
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

function traceNotchedSteleCrown(
  ctx: CanvasRenderingContext2D,
  tabX: number,
  tabY: number,
  tabW: number,
  tabH: number,
  shX: number,
  crH: number,
): void {
  ctx.beginPath();
  ctx.moveTo(tabX + shX, tabY);
  ctx.lineTo(tabX + tabW - shX, tabY);
  ctx.lineTo(tabX + tabW - shX, tabY + crH);
  ctx.lineTo(tabX + tabW, tabY + crH);
  ctx.lineTo(tabX + tabW, tabY + tabH);
  ctx.lineTo(tabX, tabY + tabH);
  ctx.lineTo(tabX, tabY + crH);
  ctx.lineTo(tabX + shX, tabY + crH);
  ctx.closePath();
}

function traceCleavedSteleLeft(
  ctx: CanvasRenderingContext2D,
  tabX: number,
  tabY: number,
  tabW: number,
  tabH: number,
): void {
  ctx.beginPath();
  ctx.moveTo(tabX, tabY);
  ctx.lineTo(tabX + tabW * 0.68, tabY);
  ctx.lineTo(tabX + tabW * 0.57, tabY + tabH * 0.44);
  ctx.lineTo(tabX + tabW * 0.62, tabY + tabH * 0.54);
  ctx.lineTo(tabX + tabW * 0.47, tabY + tabH);
  ctx.lineTo(tabX, tabY + tabH);
  ctx.closePath();
}

function traceCleavedSteleRight(
  ctx: CanvasRenderingContext2D,
  tabX: number,
  tabY: number,
  tabW: number,
  tabH: number,
  cGap: number,
): void {
  ctx.beginPath();
  ctx.moveTo(tabX + tabW * 0.68 + cGap, tabY + tabH * 0.06);
  ctx.lineTo(tabX + tabW, tabY + tabH * 0.06);
  ctx.lineTo(tabX + tabW, tabY + tabH);
  ctx.lineTo(tabX + tabW * 0.47 + cGap, tabY + tabH);
  ctx.lineTo(tabX + tabW * 0.62 + cGap, tabY + tabH * 0.54);
  ctx.lineTo(tabX + tabW * 0.57 + cGap, tabY + tabH * 0.44);
  ctx.closePath();
}

/**
 * Draws a recessed inlaid ancient stele-tablet anchor (`残碑嵌板`) inside a 2F room tile.
 * Strictly zero-allocation, palette-bound (worst fill <= L(floorWash)@0.84 <= 0.022), and bounded
 * strictly inside the interior clear of the tile's pedestal corner grooves across all sizes >= 8px.
 */
function drawSteleInlaidPlaque(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  x: number,
  y: number,
  size: number,
  scale: number,
  variant: 0 | 1,
): void {
  const isUpright = variant === 0;
  const bedX = x + size * (isUpright ? 0.235 : 0.215);
  const bedY = y + size * (isUpright ? 0.175 : 0.22);
  const bedW = size * (isUpright ? 0.53 : 0.57);
  const bedH = size * (isUpright ? 0.65 : 0.56);
  const rimLW = Math.max(0.45, 0.9 * scale);
  const borderLW = Math.max(0.45, 1.0 * scale);
  const outlineLW = Math.max(0.45, 1.0 * scale);
  const bevelLW = Math.max(0.45, 0.85 * scale);
  const insLightLW = Math.max(0.45, 0.85 * scale);
  const insDarkLW = Math.max(0.5, 0.95 * scale);
  const rimLip = Math.min(0.75 * scale, size * 0.02);

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 1. Grounded recessed mortise pit bed (masks underlying brick seams & recesses socket below floorBase).
  ctx.fillStyle = p.floorBase;
  ctx.fillRect(bedX, bedY, bedW, bedH);
  ctx.fillStyle = withAlpha(p.abyssBg, 0.74);
  ctx.fillRect(bedX, bedY, bedW, bedH);

  // 2. +x/+y lower-right limestone catchlight along the recessed mortise rim.
  ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.005);
  ctx.lineWidth = rimLW;
  ctx.beginPath();
  ctx.moveTo(bedX + rimLip, bedY + bedH + rimLip);
  ctx.lineTo(bedX + bedW + rimLip, bedY + bedH + rimLip);
  ctx.lineTo(bedX + bedW + rimLip, bedY + rimLip);
  ctx.stroke();

  // 3. Crisp incised mortise border groove.
  ctx.strokeStyle = withAlpha(p.crackInk, 0.78);
  ctx.lineWidth = borderLW;
  ctx.beginPath();
  traceRectPath(ctx, bedX, bedY, bedW, bedH);
  ctx.stroke();

  const gap = Math.min(bedW * 0.17, Math.max(size * 0.05, (borderLW + outlineLW) * 0.5 + 0.2));
  const tabX = bedX + gap;
  const tabY = bedY + gap;
  const tabW = bedW - gap * 2;
  const tabH = bedH - gap * 2;
  const bev = Math.max((outlineLW + bevelLW) * 0.5 + 0.12, 0.9 * scale);

  // 3b. Restrained moss-celadon corner moss crevices & recessed mortise bezel groove (size >= 12;
  //     stacked floorWash -> dark16 -> mid08 stays strictly L = 0.01539 <= 0.022
  //     < L(wallCap) with worst Machado CVD foeOchre/Protan = 4.980:1 >= 4.5:1 across all 19 foregrounds).
  if (size >= 12) {
    const moatX = gap * 0.5;
    const moatY = isUpright || size < 40 ? gap * 0.5 : gap * 0.4;
    const mX0 = bedX + moatX;
    const mY0 = bedY + moatY;
    const mX1 = bedX + bedW - moatX;
    const mY1 = bedY + bedH - moatY;
    const mSpanX = mX1 - mX0;
    const mSpanY = mY1 - mY0;
    if (mSpanX > 1 && mSpanY > 1) {
      const mossW = Math.min(mSpanX * 0.5, size * 0.16);
      const mossH = Math.min(mSpanY * 0.5, size * 0.16);
      ctx.fillStyle = STELE_MOSS_STYLES.dark16;
      ctx.fillRect(mX0, mY0, mossW, mossH);
      ctx.fillRect(mX1 - mossW, mY1 - mossH, mossW, mossH);
      if (!isUpright) {
        const chasmX = Math.max(mX0 + mossW, x + size * 0.46);
        const chasmW = Math.min(mX1 - mossW - chasmX, size * 0.16);
        if (chasmW > 0) {
          ctx.fillRect(chasmX, mY0, chasmW, mSpanY);
        }
      }

      const openMoat = gap - (borderLW + outlineLW) * 0.5 - 0.04;
      if (openMoat >= 0.16) {
        const bezelMossLW = Math.min(Math.max(0.45, 0.72 * scale), openMoat);
        const armX = mSpanX * 0.25;
        const armY = mSpanY * 0.25;
        ctx.strokeStyle = STELE_MOSS_STYLES.mid08;
        ctx.lineWidth = bezelMossLW;
        ctx.beginPath();
        ctx.moveTo(mX0, mY0 + armY);
        ctx.lineTo(mX0, mY0);
        ctx.lineTo(mX0 + armX, mY0);
        ctx.moveTo(mX1 - armX, mY1);
        ctx.lineTo(mX1, mY1);
        ctx.lineTo(mX1, mY1 - armY);
        ctx.stroke();
      }
    }
  }

  if (isUpright) {
    // Variant A: Upright notched-crown ancient stele plaque (碑首嵌板).
    const shX = tabW * 0.18;
    const crH = tabH * 0.16;

    // Grounded inlaid limestone tablet face (strictly <= L(floorWash)@0.84 over floorBase).
    ctx.fillStyle = p.floorBase;
    traceNotchedSteleCrown(ctx, tabX, tabY, tabW, tabH, shX, crH);
    ctx.fill();
    ctx.fillStyle = withAlpha(p.floorWash, 0.84);
    ctx.fill();

    // Continuous mitered top-left limestone bevel + upward-facing right shoulder catchlight (size >= 16).
    if (size >= 16 && shX > bev * 1.9 && crH > bev * 1.9) {
      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.045);
      ctx.lineWidth = bevelLW;
      ctx.beginPath();
      ctx.moveTo(tabX + bev, tabY + tabH - bev);
      ctx.lineTo(tabX + bev, tabY + crH + bev);
      ctx.lineTo(tabX + shX + bev, tabY + crH + bev);
      ctx.lineTo(tabX + shX + bev, tabY + bev);
      ctx.lineTo(tabX + tabW - shX - bev, tabY + bev);
      if (shX > bev * 2.2) {
        ctx.moveTo(tabX + tabW - shX + bev * 0.65, tabY + crH + bev);
        ctx.lineTo(tabX + tabW - bev, tabY + crH + bev);
      }
      ctx.stroke();
    }

    // Crisp incised notched-crown stele perimeter.
    ctx.strokeStyle = withAlpha(p.abyssBg, 0.8);
    ctx.lineWidth = outlineLW;
    traceNotchedSteleCrown(ctx, tabX, tabY, tabW, tabH, shX, crH);
    ctx.stroke();

    // Carved interior lintel header bar + 2 vertical inscription columns (size >= 12) + crown bar (size >= 24).
    if (size >= 12) {
      const bodyTop = tabY + crH;
      const bodyH = tabH - crH;
      const lintelY = bodyTop + bodyH * 0.18;
      const lintelX0 = tabX + tabW * 0.22;
      const lintelX1 = tabX + tabW * 0.78;
      const col1X = tabX + tabW * 0.36;
      const col2X = tabX + tabW * 0.64;
      const insTop = bodyTop + bodyH * 0.36;
      const insBot1 = tabY + tabH - bodyH * 0.16;
      const insBot2 = tabY + tabH - bodyH * 0.28;
      const lip = Math.min(Math.max(0.28, 0.75 * scale), tabW * 0.045);

      for (let pass = 0; pass < 2; pass += 1) {
        const off = pass === 0 ? lip : 0;
        ctx.strokeStyle = pass === 0 ? withAlpha(p.wallTrimStrong, 0.019) : withAlpha(p.abyssBg, 0.78);
        ctx.lineWidth = pass === 0 ? insLightLW : insDarkLW;
        ctx.beginPath();
        ctx.moveTo(lintelX0 + off, lintelY + off);
        ctx.lineTo(lintelX1 + off, lintelY + off);
        ctx.moveTo(col1X + off, insTop + off);
        ctx.lineTo(col1X + off, insBot1 + off);
        ctx.moveTo(col2X + off, insTop + off);
        ctx.lineTo(col2X + off, insBot2 + off);
        if (size >= 24) {
          const crownY = tabY + crH * 0.56 + off;
          ctx.moveTo(tabX + shX + tabW * 0.16 + off, crownY);
          ctx.lineTo(tabX + tabW - shX - tabW * 0.16 + off, crownY);
        }
        ctx.stroke();
      }
    }
    return;
  }

  // Variant B: Halved / cleaved fallen stele tablet fragment (断碑嵌板).
  const cGap = Math.min(tabW * 0.185, Math.max(tabW * 0.105, outlineLW * 1.25 + 0.25));

  // Grounded left main stele fragment (floorWash@0.84) & sunken offset right shard (floorWash@0.64).
  ctx.fillStyle = p.floorBase;
  traceCleavedSteleLeft(ctx, tabX, tabY, tabW, tabH);
  ctx.fill();
  ctx.fillStyle = withAlpha(p.floorWash, 0.84);
  ctx.fill();

  ctx.fillStyle = p.floorBase;
  traceCleavedSteleRight(ctx, tabX, tabY, tabW, tabH, cGap);
  ctx.fill();
  ctx.fillStyle = withAlpha(p.floorWash, 0.64);
  ctx.fill();

  // Raised top-left limestone bevel strictly inside the main cleaved slab (size >= 16).
  if (size >= 16) {
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.045);
    ctx.lineWidth = bevelLW;
    ctx.beginPath();
    ctx.moveTo(tabX + bev, tabY + tabH - bev);
    ctx.lineTo(tabX + bev, tabY + bev);
    ctx.lineTo(tabX + tabW * 0.68 - bev * 1.25, tabY + bev);
    ctx.stroke();
  }

  // Crisp incised perimeters around both cleaved tablet halves.
  ctx.strokeStyle = withAlpha(p.abyssBg, 0.8);
  ctx.lineWidth = outlineLW;
  traceCleavedSteleLeft(ctx, tabX, tabY, tabW, tabH);
  ctx.stroke();
  traceCleavedSteleRight(ctx, tabX, tabY, tabW, tabH, cGap);
  ctx.stroke();

  // Broken vertical inscription ticks (size >= 12) + inset cleavage catchlight (size >= 16) + shard tick (size >= 24).
  if (size >= 12) {
    const lip = Math.min(Math.max(0.22, 0.75 * scale), tabW * 0.04);
    const tTop = tabY + tabH * 0.22;

    for (let pass = 0; pass < 2; pass += 1) {
      const off = pass === 0 ? lip : 0;
      ctx.strokeStyle = pass === 0 ? withAlpha(p.wallTrimStrong, 0.019) : withAlpha(p.abyssBg, 0.78);
      ctx.lineWidth = pass === 0 ? insLightLW : insDarkLW;
      ctx.beginPath();
      if (pass === 0 && size >= 16) {
        // Strictly inward-inset limestone cleavage catchlight along the right shard's fractured face.
        const cleaveInset = ((outlineLW + insLightLW) * 0.5 + 0.14) / 0.89;
        const cTopY = tabY + tabH * 0.06 + cleaveInset * 0.85;
        const cBotY = tabY + tabH - cleaveInset * 0.85;
        const xAtTop =
          tabX + tabW * (0.68 + (0.57 - 0.68) * ((cTopY - (tabY + tabH * 0.06)) / (tabH * 0.38))) + cGap + cleaveInset;
        const xAtBot =
          tabX + tabW * (0.62 + (0.47 - 0.62) * ((cBotY - (tabY + tabH * 0.54)) / (tabH * 0.46))) + cGap + cleaveInset;
        ctx.moveTo(xAtTop, cTopY);
        ctx.lineTo(tabX + tabW * 0.57 + cGap + cleaveInset, tabY + tabH * 0.44);
        ctx.lineTo(tabX + tabW * 0.62 + cGap + cleaveInset, tabY + tabH * 0.54);
        ctx.lineTo(xAtBot, cBotY);
      }
      if (size < 16) {
        const t1X = tabX + tabW * 0.18 + off;
        const t2X = tabX + tabW * 0.36 + off;
        ctx.moveTo(t1X, tTop + off);
        ctx.lineTo(t1X, tabY + tabH * 0.78 + off);
        ctx.moveTo(t2X, tTop + off);
        ctx.lineTo(t2X, tabY + tabH * 0.62 + off);
      } else {
        const t1X = tabX + tabW * 0.16 + off;
        const t2X = tabX + tabW * 0.295 + off;
        const t3X = tabX + tabW * 0.43 + off;
        ctx.moveTo(t1X, tTop + off);
        ctx.lineTo(t1X, tabY + tabH * 0.78 + off);
        ctx.moveTo(t2X, tTop + off);
        ctx.lineTo(t2X, tabY + tabH * 0.68 + off);
        ctx.moveTo(t3X, tTop + off);
        ctx.lineTo(t3X, tabY + tabH * 0.4 + off);
      }
      if (size >= 24) {
        const shardTickX = tabX + tabW * 0.87 + off;
        ctx.moveTo(shardTickX, tabY + tabH * 0.44 + off);
        ctx.lineTo(shardTickX, tabY + tabH * 0.78 + off);
      }
      ctx.stroke();
    }
  }
}

/**
 * 2F · 残碑回廊 2x2 dual-tone bay architectural base (gated `size >= 24`, pure butt-capped strokes,
 * 0 fillRects, 0 extra rgba tokens, 0 .xx5 centipixel ties across 48..64px):
 * - `blockBias === 0`: Raised weathered pale-celadon stele-tablet bay (`steleBayCeladon`)
 *   framed by non-overlapping aged nephrite-jade outer coping fillets (`steleJadeFillet`).
 * - `blockBias === 1`: Deep sunken obsidian-jade rain-cloister bay (`sunkenInkSlate`)
 *   framed by stepped weathered-basalt outer terrace curb ribs (`p.floorBase`).
 */
function drawSteleCloisterRoomBayBase(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  x: number,
  y: number,
  size: number,
  qx: number,
  qy: number,
  blockBias: number,
): void {
  if (size < 24) {
    return;
  }
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    if (blockBias === 0) {
      ctx.strokeStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon;
      ctx.lineWidth = size;
      ctx.beginPath();
      ctx.moveTo(x, y + size * 0.5);
      ctx.lineTo(x + size, y + size * 0.5);
      ctx.stroke();

      const fH = qy === 0 ? y + size * 0.088 : y + size * 0.912;
      const fV = qx === 0 ? x + size * 0.088 : x + size * 0.912;
      const vY0 = qy === 0 ? y + size * 0.124 : y;
      const vY1 = qy === 0 ? y + size : y + size * 0.876;
      ctx.strokeStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet;
      ctx.lineWidth = size * 0.072;
      ctx.beginPath();
      ctx.moveTo(x, fH);
      ctx.lineTo(x + size, fH);
      ctx.moveTo(fV, vY0);
      ctx.lineTo(fV, vY1);
      ctx.stroke();
    } else {
      ctx.strokeStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate;
      ctx.lineWidth = size;
      ctx.beginPath();
      ctx.moveTo(x, y + size * 0.5);
      ctx.lineTo(x + size, y + size * 0.5);
      ctx.stroke();

      const rH = qy === 0 ? y + size * 0.088 : y + size * 0.912;
      const rV = qx === 0 ? x + size * 0.088 : x + size * 0.912;
      const vY0 = qy === 0 ? y + size * 0.128 : y;
      const vY1 = qy === 0 ? y + size : y + size * 0.872;
      ctx.strokeStyle = p.floorBase;
      ctx.lineWidth = size * 0.08;
      ctx.beginPath();
      ctx.moveTo(x, rH);
      ctx.lineTo(x + size, rH);
      ctx.moveTo(rV, vY0);
      ctx.lineTo(rV, vY1);
      ctx.stroke();
    }
  } finally {
    ctx.lineCap = prevLineCap;
    ctx.lineJoin = prevLineJoin;
    ctx.lineWidth = prevLineWidth;
    ctx.strokeStyle = prevStrokeStyle;
  }
}

/**
 * 2F · 残碑回廊 (Broken Stele Cloister):
 * - Rooms (`corridorAxis === 'none'`): Monumental 2x2 moonlit limestone sanctuary tablets
 *   with raised outer framing borders, recessed dark inner court centers, carved stele
 *   pedestal corner grooves, sparse (~29%, parity-gated) recessed inlaid ancient stele-tablet
 *   anchors, restrained outer-border epitaph ticks, border-anchored cleavage cracks, and
 *   corner-tucked pale moss-lichen.
 * - Corridors (`horizontal` | `vertical`): Sunken flanking outer cloister gutters paired with
 *   raised parallel moonlit limestone runner curbs and spaced transverse broken-stele threshold
 *   sleeper bars across 3 deterministic architectural gallery variants.
 */
function drawSteleCloisterFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  corridorAxis: CorridorAxis = 'none',
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_2, 'floor:f2:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  if (corridorAxis === 'horizontal' || corridorAxis === 'vertical') {
    drawSteleCloisterCorridor(
      ctx,
      theme,
      gridX,
      gridY,
      x,
      y,
      size,
      scale,
      mortarW,
      corridorAxis === 'horizontal',
    );
    return;
  }

  // Monumental 2x2 Grand Moonlit Sanctuary Tablet paving (de-clutters repetitive small-brick
  // grid noise into serene 96x96px carved limestone tablets with raised outer coping borders,
  // crisp NW moonlit chamfer lips, and calm deep dark slate-olive inner sanctuary courts).
  const gxInt = Math.floor(gridX);
  const gyInt = Math.floor(gridY);
  const qx = ((gxInt % 2) + 2) % 2;
  const qy = ((gyInt % 2) + 2) % 2;
  const bx = Math.floor(gxInt / 2);
  const by = Math.floor(gyInt / 2);
  const parity = (((gxInt + gyInt) % 2) + 2) % 2;
  const blockBias = (((bx + by) % 2) + 2) % 2;

  // Derive 2x2 superblock border band proportions from a pure zero-alloc integer hash over (bx, by)
  // so adjacent quadrants share identical internal midline seams (0.000px jump, zero .xx5 drift).
  let blockHash = (hashGridSeed(SEED_PREFIX_STELE_BLOCK, 'floor:f2:block:', bx, by) + 0x6d2b79f5) >>> 0;
  blockHash = Math.imul(blockHash ^ (blockHash >>> 15), 1 | blockHash);
  blockHash = (blockHash + Math.imul(blockHash ^ (blockHash >>> 7), 61 | blockHash)) ^ blockHash;
  blockHash = (blockHash ^ (blockHash >>> 14)) >>> 0;

  // Preserve exact downstream nextTileRng() call count so topJointX/botJointX & plain-tile details stay bit-stable.
  nextTileRng();
  nextTileRng();
  nextTileRng();

  const topBandFrac = STELE_TOP_BAND_FRACS[blockHash & 15] ?? 0.222;
  const botBandFrac = STELE_BOT_BAND_FRACS[(blockHash >>> 4) & 15] ?? 0.778;
  const sideBandFrac = STELE_SIDE_BAND_FRACS[(blockHash >>> 8) % STELE_SIDE_BAND_FRACS.length] ?? 0.214;
  const topBandY = y + size * topBandFrac;
  const botBandY = y + size * botBandFrac;
  const sideBandW = size * sideBandFrac;
  const topJointX = x + size * (parity === 0 ? 0.66 + nextTileRng() * 0.12 : 0.22 + nextTileRng() * 0.12);
  const botJointX = x + size * (parity === 0 ? 0.34 + nextTileRng() * 0.14 : 0.52 + nextTileRng() * 0.14);

  const topBandH = topBandY - y;
  const botBandH = y + size - botBandY;
  const sideBandX = qx === 0 ? x : x + size - sideBandW;
  const sideBandTop = qy === 0 ? topBandY : y;
  const sideBandBot = qy === 1 ? botBandY : y + size;
  const sideBandH = sideBandBot - sideBandTop;

  // Raised weathered limestone washes ONLY on the outer framing border of each 2x2 grand tablet,
  // keeping the broad inner sanctuary court serene dark floorBase (L <= 0.012, zero brick clutter).
  const midWashAlpha = STELE_ROOM_WASH_ALPHAS[1];
  const highWashAlpha = STELE_ROOM_WASH_ALPHAS[2];
  const borderWashA = blockBias === 0 ? highWashAlpha : midWashAlpha;
  const borderWashB = blockBias === 0 ? midWashAlpha : highWashAlpha;
  if (qy === 0) {
    ctx.fillStyle = withAlpha(p.floorWash, borderWashA);
    ctx.fillRect(x, y, topJointX - x, topBandH);
    ctx.fillStyle = withAlpha(p.floorWash, borderWashB);
    ctx.fillRect(topJointX, y, x + size - topJointX, topBandH);
  } else {
    ctx.fillStyle = withAlpha(p.floorWash, borderWashB);
    ctx.fillRect(x, botBandY, botJointX - x, botBandH);
    ctx.fillStyle = withAlpha(p.floorWash, borderWashA);
    ctx.fillRect(botJointX, botBandY, x + size - botJointX, botBandH);
  }
  ctx.fillStyle = withAlpha(p.floorWash, parity === 0 ? midWashAlpha : highWashAlpha);
  ctx.fillRect(sideBandX, sideBandTop, sideBandW, sideBandH);

  drawSteleCloisterRoomBayBase(ctx, p, x, y, size, qx, qy, blockBias);

  // Crisp weathered ash-limestone bevel hairlines ONLY along the grand 2x2 tablet border stones
  // (replaces 6 noisy per-tile brick boxes with clean architectural sanctuary framing).
  const bevelInset = Math.min(mortarW * 0.85, size * 0.14);
  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.006);
  ctx.lineWidth = Math.max(0.85, 1.08 * scale);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  if (qy === 0) {
    drawSlabBevel(ctx, x, y, topJointX - x, topBandH, bevelInset);
    drawSlabBevel(ctx, topJointX, y, x + size - topJointX, topBandH, bevelInset);
  } else {
    drawSlabBevel(ctx, x, botBandY, botJointX - x, botBandH, bevelInset);
    drawSlabBevel(ctx, botJointX, botBandY, x + size - botJointX, botBandH, bevelInset);
  }
  drawSlabBevel(ctx, sideBandX, sideBandTop, sideBandW, sideBandH, bevelInset);

  // Crisp moonlit northwest chamfer lip on the 2x2 grand tablet outer north/west edges +
  // subtle inner sanctuary step lip (legible even under 50% explored-fog dimming; gated >= 8px).
  if (size >= 8) {
    const seamLipOffset = Math.max(0.8, 0.95 * scale);
    if (qy === 0 || qx === 0) {
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.007);
      ctx.lineWidth = Math.max(0.75, 0.9 * scale);
      ctx.beginPath();
      if (qy === 0) {
        ctx.moveTo(x + mortarW, y + mortarW + seamLipOffset);
        ctx.lineTo(x + size - mortarW, y + mortarW + seamLipOffset);
      }
      if (qx === 0) {
        ctx.moveTo(x + mortarW + seamLipOffset, y + mortarW);
        ctx.lineTo(x + mortarW + seamLipOffset, y + size - mortarW);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.006);
    ctx.lineWidth = Math.max(0.75, 0.9 * scale);
    ctx.beginPath();
    if (qy === 0) {
      ctx.moveTo(x + mortarW, topBandY + seamLipOffset);
      ctx.lineTo(x + size - mortarW, topBandY + seamLipOffset);
      if (topBandH > mortarW * 2) {
        ctx.moveTo(topJointX + seamLipOffset, y + mortarW);
        ctx.lineTo(topJointX + seamLipOffset, topBandY - mortarW * 0.5);
      }
    } else {
      ctx.moveTo(x + mortarW, botBandY - seamLipOffset);
      ctx.lineTo(x + size - mortarW, botBandY - seamLipOffset);
      if (botBandH > mortarW * 2) {
        ctx.moveTo(botJointX + seamLipOffset, botBandY + mortarW * 0.5);
        ctx.lineTo(botJointX + seamLipOffset, y + size - mortarW);
      }
    }
    const innerEdgeX = qx === 0 ? x + sideBandW + seamLipOffset : x + size - sideBandW - seamLipOffset;
    if (sideBandH > mortarW * 2) {
      ctx.moveTo(innerEdgeX, sideBandTop + mortarW * 0.5);
      ctx.lineTo(innerEdgeX, sideBandBot - mortarW * 0.5);
    }
    ctx.stroke();
  }

  // Deep recessed shadow mortar grooves on the 2x2 grand tablet perimeter & border stone joints.
  const roomMortarW = Math.min(mortarW, size * 0.38);
  const halfMortar = roomMortarW * 0.5;
  ctx.strokeStyle = withAlpha(p.crackInk, 0.76);
  ctx.lineWidth = roomMortarW;
  ctx.beginPath();
  if (qy === 0) {
    ctx.moveTo(x, y + halfMortar);
    ctx.lineTo(x + size, y + halfMortar);
    ctx.moveTo(x, topBandY);
    ctx.lineTo(x + size, topBandY);
    ctx.moveTo(topJointX, y);
    ctx.lineTo(topJointX, topBandY);
  } else {
    ctx.moveTo(x, botBandY);
    ctx.lineTo(x + size, botBandY);
    ctx.moveTo(botJointX, botBandY);
    ctx.lineTo(botJointX, y + size);
  }
  if (qx === 0) {
    ctx.moveTo(x + halfMortar, y);
    ctx.lineTo(x + halfMortar, y + size);
    ctx.moveTo(x + sideBandW, sideBandTop);
    ctx.lineTo(x + sideBandW, sideBandBot);
  } else {
    ctx.moveTo(x + size - sideBandW, sideBandTop);
    ctx.lineTo(x + size - sideBandW, sideBandBot);
  }
  ctx.stroke();

  // Carved stele pedestal corner grooves anchoring 2x2 sanctuary corners & shared center keystones.
  // Kept strictly inside [0.075, 0.175] and [0.825, 0.925] so grooves never cross topJointX ([0.22, 0.78]).
  if (size >= 10) {
    const cornerPad = size * 0.075;
    const cornerArm = size * 0.1;
    const cornerStep = size * 0.036;
    const lipOff = 0.75 * scale;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.008);
    ctx.lineWidth = Math.max(0.8, 0.95 * scale);
    traceStelePedestalCornerGrooves(ctx, x, y, size, cornerPad, cornerArm, cornerStep, parity, lipOff, lipOff);

    ctx.strokeStyle = withAlpha(p.abyssBg, 0.76);
    ctx.lineWidth = Math.max(0.85, 1.05 * scale);
    traceStelePedestalCornerGrooves(ctx, x, y, size, cornerPad, cornerArm, cornerStep, parity, 0, 0);
  }

  // Sparse parity-gated recessed inlaid stele-tablet anchor (~29%, zero cardinal adjacency),
  // derived from an independent zero-allocation hash so plain-flagstone nextTileRng() streams stay untouched.
  if (parity === 0) {
    let plaqueHash = (hashGridSeed(SEED_PREFIX_STELE_PLAQUE, 'floor:f2:plaque:', gridX, gridY) + 0x6d2b79f5) >>> 0;
    plaqueHash = Math.imul(plaqueHash ^ (plaqueHash >>> 15), 1 | plaqueHash);
    plaqueHash = (plaqueHash + Math.imul(plaqueHash ^ (plaqueHash >>> 7), 61 | plaqueHash)) ^ plaqueHash;
    plaqueHash = (plaqueHash ^ (plaqueHash >>> 14)) >>> 0;
    if ((plaqueHash & 0xff) < 150) {
      if (size >= 8) {
        drawSteleInlaidPlaque(ctx, p, x, y, size, scale, ((plaqueHash >>> 8) & 1) === 0 ? 0 : 1);
      }
      return;
    }
  }

  // Plain 2F flagstones (size >= 16): expansive calm dark recessed sanctuary tablet center well
  // aligned to the 2x2 superblock interior + corner-tucked outer-seam celadon-lichen patina
  // (strictly <= 0.022 L, deltaL <= 0.022, and >= 4.5:1 Normal + Machado P/D/T CVD across all tokens).
  const borderSeamY = qy === 0 ? topBandY : botBandY;
  const borderSeamJointX = qy === 0 ? topJointX : botJointX;
  const innerCornerX = qx === 0 ? x + sideBandW : x + size - sideBandW;
  if (size >= 16) {
    const outerInset = Math.max(mortarW * 1.16, size * 0.038);
    const midInset = Math.max(mortarW * 1.16, size * 0.06);
    const bx0 = qx === 0 ? x + sideBandW + outerInset : x + midInset;
    const bx1 = qx === 0 ? x + size - midInset : x + size - sideBandW - outerInset;
    const by0 = qy === 0 ? topBandY + outerInset : y + Math.max(mortarW * 1.16, size * 0.084);
    const by1 = qy === 0 ? y + size - midInset : botBandY - outerInset;
    if (bx1 > bx0 + 2 && by1 > by0 + 1.4) {
      // Expansive recessed dark slate-olive sanctuary court (solid floorBase adds 0 rgba() strings),
      // keeping room interiors calm so players, enemies, braziers & 3x3 special inlays pop cleanly.
      ctx.fillStyle = p.floorBase;
      ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);

      const bezelLipOff = Math.min(size * 0.016, (by1 - by0) * 0.25);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.01);
      ctx.lineWidth = Math.max(0.7, 0.85 * scale);
      ctx.beginPath();
      ctx.moveTo(bx0 + bezelLipOff, by1 + bezelLipOff);
      ctx.lineTo(bx1 + bezelLipOff, by1 + bezelLipOff);
      ctx.lineTo(bx1 + bezelLipOff, by0 + bezelLipOff);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.abyssBg, 0.72);
      ctx.lineWidth = Math.max(0.75, 0.9 * scale);
      ctx.beginPath();
      traceRectPath(ctx, bx0, by0, bx1 - bx0, by1 - by0);
      ctx.stroke();

      if (size >= 24) {
        const ix0 = qx === 0 ? x + size * 0.296 : x + size * 0.088;
        const ix1 = qx === 0 ? x + size * 0.912 : x + size * 0.704;
        const iy0 = qy === 0 ? y + size * 0.304 : y + size * 0.112;
        const iy1 = qy === 0 ? y + size * 0.912 : y + size * 0.696;
        ctx.fillStyle =
          blockBias === 0
            ? STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon
            : STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate;
        ctx.beginPath();
        ctx.moveTo(ix0, iy0);
        ctx.lineTo(ix1, iy0);
        ctx.lineTo(ix1, iy1);
        ctx.lineTo(ix0, iy1);
        closeSubpathOrLineTo(ctx, ix0, iy0);
        ctx.fill();
      }
    }

    const seamMossH = Math.min(Math.max(1.2, 2.0 * scale), size * 0.045);
    const seamMossHalfW = size * 0.1;
    const smMinX = x + size * 0.12 + seamMossHalfW;
    const smMaxX = x + size * 0.88 - seamMossHalfW;
    if (smMaxX >= smMinX) {
      const smX = clampCoord(borderSeamJointX, smMinX, smMaxX);
      ctx.fillStyle = STELE_MOSS_STYLES.dark16;
      ctx.fillRect(smX - seamMossHalfW, borderSeamY - seamMossH * 0.5, seamMossHalfW * 2, seamMossH);

      const smFilHalfW = size * 0.06;
      ctx.strokeStyle = STELE_MOSS_STYLES.mid08;
      ctx.lineWidth = Math.max(0.7, 0.85 * scale);
      ctx.beginPath();
      ctx.moveTo(smX - smFilHalfW, borderSeamY);
      ctx.lineTo(smX + smFilHalfW, borderSeamY);
      ctx.stroke();
    }
  }

  // Curated, restrained cloister details leaving calm sanctuary tablet centers clean:
  // sparse incised border epitaphs (~26%), outer-seam cleavage cracks (~28%), corner-tucked lichen (~38%).
  const epitaphRoll = nextTileRng();
  const crackRoll = nextTileRng();
  const lichenRoll = nextTileRng();

  if (epitaphRoll < 0.26) {
    const tickCount = nextTileRng() < 0.5 ? 2 : 3;
    if (size >= 4) {
      // Carve a restrained stele header bar + 2-3 vertical epitaph ticks near the outer border edge
      // of the recessed sanctuary tablet (keeps the open tablet core calm and readable).
      const wideLeft = qx === 0 ? x + sideBandW + size * 0.1 : x + size * 0.14;
      const wideSpan = size * 0.44;
      const tickTop = qy === 0 ? topBandY + size * 0.12 : botBandY - size * 0.32;
      const tickBot = tickTop + size * 0.2;
      const stepX = wideSpan / (tickCount + 1);
      const firstTickX = wideLeft + stepX;
      const lastTickX = wideLeft + stepX * tickCount;

      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.008);
      ctx.lineWidth = Math.max(0.9, 1.15 * scale);
      ctx.beginPath();
      ctx.moveTo(firstTickX - stepX * 0.22 + 0.85 * scale, tickTop + 0.85 * scale);
      ctx.lineTo(lastTickX + stepX * 0.22 + 0.85 * scale, tickTop + 0.85 * scale);
      for (let i = 1; i <= tickCount; i += 1) {
        const tx = wideLeft + stepX * i + 0.85 * scale;
        ctx.moveTo(tx, tickTop);
        ctx.lineTo(tx, tickBot);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.abyssBg, 0.76);
      ctx.lineWidth = Math.max(1.0, 1.3 * scale);
      ctx.beginPath();
      ctx.moveTo(firstTickX - stepX * 0.22, tickTop);
      ctx.lineTo(lastTickX + stepX * 0.22, tickTop);
      for (let i = 1; i <= tickCount; i += 1) {
        const tx = wideLeft + stepX * i;
        ctx.moveTo(tx, tickTop);
        ctx.lineTo(tx, tickBot);
      }
      ctx.stroke();
    }
  }

  if (crackRoll < 0.28) {
    // Crisp weathered limestone fracture anchored strictly at the outer 2x2 tablet border joint.
    const startX = clampCoord(borderSeamJointX, x + mortarW, x + size - mortarW);
    const startY = clampCoord(borderSeamY, y + mortarW, y + size - mortarW);
    const dirX = startX > x + size * 0.5 ? -1 : 1;
    const dirY = qy === 0 ? 1 : -1;
    const midX = clampCoord(startX + dirX * size * (0.11 + nextTileRng() * 0.08), x + mortarW, x + size - mortarW);
    const midY = clampCoord(startY + dirY * size * (0.06 + nextTileRng() * 0.06), y + mortarW, y + size - mortarW);
    const endX = clampCoord(midX + dirX * size * (0.09 + nextTileRng() * 0.07), x + mortarW, x + size - mortarW);
    const endY = clampCoord(midY + dirY * size * (0.07 + nextTileRng() * 0.06), y + mortarW, y + size - mortarW);
    const hasFork = nextTileRng() < 0.4;
    const forkX = clampCoord(midX - dirX * size * (0.05 + nextTileRng() * 0.04), x + mortarW, x + size - mortarW);
    const forkY = clampCoord(midY + dirY * size * (0.06 + nextTileRng() * 0.05), y + mortarW, y + size - mortarW);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'miter';

    if (size >= 8) {
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.006);
      ctx.lineWidth = Math.max(0.75, 0.9 * scale);
      ctx.beginPath();
      ctx.moveTo(startX + 0.8 * scale, startY + 0.8 * scale);
      ctx.lineTo(midX + 0.8 * scale, midY + 0.8 * scale);
      ctx.lineTo(endX + 0.8 * scale, endY + 0.8 * scale);
      ctx.stroke();
    }

    ctx.strokeStyle = STELE_MOSS_STYLES.bright04;
    ctx.lineWidth = Math.max(0.7, 0.85 * scale);
    ctx.beginPath();
    ctx.moveTo(startX - 0.5 * scale, startY - 0.5 * scale);
    ctx.lineTo(midX - 0.5 * scale, midY - 0.5 * scale);
    ctx.lineTo(endX - 0.5 * scale, endY - 0.5 * scale);
    ctx.stroke();

    ctx.strokeStyle = withAlpha(p.abyssBg, 0.72);
    ctx.lineWidth = Math.max(0.85, 1.05 * scale);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(midX, midY);
    ctx.lineTo(endX, endY);
    if (hasFork) {
      ctx.moveTo(midX, midY);
      ctx.lineTo(forkX, forkY);
    }
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  if (size >= 10 && lichenRoll < 0.38) {
    // Sparse weathered lichen tufts tucked ONLY at the outer 2x2 tablet border corners/joints.
    const lx = nextTileRng() < 0.6 ? innerCornerX : borderSeamJointX;
    const ly = borderSeamY;
    const fleckCount = 4 + Math.floor(nextTileRng() * 3);
    for (let i = 0; i < fleckCount; i += 1) {
      const rawFx = lx + (nextTileRng() - 0.5) * size * 0.16;
      const rawFy = ly + (nextTileRng() - 0.5) * size * 0.09;
      const rx = Math.min(Math.max(0.9, size * (0.022 + nextTileRng() * 0.022)), size * 0.1);
      const ry = Math.min(Math.max(0.7, size * (0.015 + nextTileRng() * 0.016)), size * 0.08);
      const fx = clampCoord(rawFx, x + rx + 0.1, x + size - rx - 0.1);
      const fy = clampCoord(rawFy, y + ry + 0.1, y + size - ry - 0.1);
      if (i === fleckCount - 1) {
        ctx.fillStyle = STELE_MOSS_STYLES.bright04;
        fillLocalEllipse(ctx, fx, fy, rx * 0.78, ry * 0.78);
      } else if (i >= fleckCount - 3) {
        ctx.fillStyle = STELE_MOSS_STYLES.mid04;
        fillLocalEllipse(ctx, fx, fy, rx * 0.88, ry * 0.88);
      } else {
        ctx.fillStyle = STELE_MOSS_STYLES.dark12;
        fillLocalEllipse(ctx, fx, fy, rx, ry);
      }
    }
  }
}

/**
 * 3F · 镇碑古庭 processional corridor (`seal_grid` with `corridorAxis !== 'none'`):
 * Ceremonial bronze-seal processional causeway with continuous recessed flanking side channels
 * (`0..0.14` & `0.86..1.0`), continuous outer bronze-bordered rails (`0.15`/`0.85`), continuous
 * double-grooved central ritual track (`0.42..0.58`), staggered curbstone cross-joints & patina,
 * and 3 deterministic per-tile causeway variants inside the lit central walkway (`size >= 16`,
 * graceful `<16px` Variant 0 fallback):
 * - Variant 0 (~38%): Staggered twin ceremonial basalt slabs (`split ∈ [0.36..0.64]`) + inset bronze corner brackets.
 * - Variant 1 (~34%): Three-course ashlar plinth causeway (`course1 ∈ [0.28..0.36]`, `course2 ∈ [0.64..0.72]`) + quiet chiseled shoulder bevels.
 * - Variant 2 (~28%): Recessed indented-corner bronze seal-cartouche collar + bronze corner ticks + central seal stud.
 * Plus restrained orthogonal hairline basalt micro-cracks (`size >= 16`, ~34%) strictly clearing
 * all joints, bevels, cartouche, rails, central track, and `(0.14*size, 0.86*size)` doorway sill bands.
 */
function drawSealCourtCorridor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  scale: number,
  mortarW: number,
  horiz: boolean,
): void {
  const p = theme.palette;
  const corrMortarW = Math.min(mortarW, size * 0.28);
  const halfMortar = corrMortarW * 0.5;
  const sideW = size * 0.14;
  const border0 = size * 0.15;
  const border1 = size * 0.85;
  const runnerStart = size * 0.16;
  const runnerSpan = size * 0.68;
  const track0 = size * 0.42;
  const track1 = size * 0.58;
  const trackSpan = track1 - track0;
  const mid = size * 0.5;

  // Dedicated zero-allocation coordinate + axis-mixed deterministic seed over (gridX, gridY, horiz).
  let corrSeed = hashGridSeed(SEED_PREFIX_SEAL_COURT_CORRIDOR, 'floor:f3:corridor:', gridX, gridY);
  if (!horiz) {
    corrSeed = Math.imul(corrSeed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  }
  seedTileRng(corrSeed);

  // Draw ALL per-tile RNG rolls upfront before any size LOD branch (zero cross-size RNG drift).
  const variantRoll = nextTileRng();
  const splitRatio = 0.36 + nextTileRng() * 0.28;
  const v0WashFlip = nextTileRng() < 0.5;
  const course1Ratio = 0.28 + nextTileRng() * 0.08;
  const course2Ratio = 0.64 + nextTileRng() * 0.08;
  const v1WashFlip = nextTileRng() < 0.5;
  const curbJointRatioA = 0.54 + nextTileRng() * 0.27;
  const curbJointRatioB = 0.19 + nextTileRng() * 0.27;
  const curbSeamRoll = nextTileRng();
  const curbSeamSide: 0 | 1 = nextTileRng() < 0.5 ? 0 : 1;
  const patinaRoll = nextTileRng();
  const patinaSide: 0 | 1 = nextTileRng() < 0.5 ? 0 : 1;
  const patinaAxisRatio = 0.18 + nextTileRng() * 0.64;
  const patinaCrossRatio = 0.045 + nextTileRng() * 0.055;
  const patinaCountRoll = nextTileRng();
  const patinaOffA0 = nextTileRng() - 0.5;
  const patinaOffC0 = nextTileRng() - 0.5;
  const patinaMaj0 = 0.018 + nextTileRng() * 0.014;
  const patinaMin0 = 0.01 + nextTileRng() * 0.006;
  const patinaOffA1 = nextTileRng() - 0.5;
  const patinaOffC1 = nextTileRng() - 0.5;
  const patinaMaj1 = 0.018 + nextTileRng() * 0.014;
  const patinaMin1 = 0.01 + nextTileRng() * 0.006;
  const patinaOffA2 = nextTileRng() - 0.5;
  const patinaOffC2 = nextTileRng() - 0.5;
  const patinaMaj2 = 0.018 + nextTileRng() * 0.014;
  const patinaMin2 = 0.01 + nextTileRng() * 0.006;
  const crackRoll = nextTileRng();
  const crackSideRoll: 0 | 1 = nextTileRng() < 0.5 ? 0 : 1;
  const crackAxisT = nextTileRng();
  const crackCrossT = nextTileRng();
  const crackStepDir = nextTileRng() < 0.5 ? -1 : 1;
  const v2CrackWingFlip = nextTileRng() < 0.5;

  const causewayVariant: 0 | 1 | 2 = variantRoll < 0.38 ? 0 : variantRoll < 0.72 ? 1 : 2;
  const activeVariant: 0 | 1 | 2 = size >= 16 ? causewayVariant : 0;
  const splitPos = size * splitRatio;
  const course1 = size * course1Ratio;
  const course2 = size * course2Ratio;

  const lipOff = Math.min(Math.max(0.8, 0.9 * scale), size * 0.05);
  const trackLip = lipOff * 0.85;
  const railHiLW = Math.max(0.8, 0.95 * scale);
  const railSubLW = Math.max(0.75, 0.9 * scale);
  const railOuterInner = border0 + lipOff + railHiLW * 0.5;
  const trackOuterEdge = track0 - trackLip - railHiLW * 0.5;
  const upperClearLo = railOuterInner;
  const upperClearHi = track0 - trackLip - railSubLW * 0.5;
  const lowerClearLo = track1 + trackLip + railHiLW * 0.5;
  const lowerClearHi = border1 - lipOff - railSubLW * 0.5;

  // Variant 2 recessed bronze seal-cartouche collar dimensions (strictly inside [0.24..0.76]).
  const cartOutlineLW = Math.max(0.7, 0.9 * scale);
  const cartA0 = size * 0.27;
  const cartA1 = size * 0.73;
  const cartC0 = Math.max(size * 0.255, railOuterInner + cartOutlineLW * 0.5 + Math.max(0.26, 0.45 * scale));
  const cartC1 = size - cartC0;
  const cartStep = Math.min(
    (cartA1 - cartA0) * 0.13,
    (cartC1 - cartC0) * 0.13,
    Math.max(0.4, trackOuterEdge - cartC0 - cartOutlineLW * 0.5 - 0.25),
  );

  // 1. Continuous recessed flanking side channels along both corridor walls (0..0.14 & 0.86..1.0).
  ctx.fillStyle = withAlpha(p.crackInk, 0.48);
  if (horiz) {
    ctx.fillRect(x, y, size, sideW);
    ctx.fillRect(x, y + size - sideW, size, sideW);
  } else {
    ctx.fillRect(x, y, sideW, size);
    ctx.fillRect(x + size - sideW, y, sideW, size);
  }

  // 1b. Deep sunken basalt drainage troughs strictly inside the outer flanking channels
  //     [0.02..0.10] & [0.90..0.98] (solid abyssBg: 0 extra rgba tokens, 0 room-anchor bleed,
  //     unbroken 0..size, strictly clearing border0/border1 mortar across 8..64px, zero .xx5 drift).
  if (size >= 8) {
    const trough0 = size * 0.06;
    const trough1 = size * 0.94;
    const maxTroughW = Math.min(trough0 * 2, (border0 - halfMortar - trough0 - 0.06) * 2);
    const troughW = Math.min(size * 0.08, maxTroughW);
    if (troughW > 0.2) {
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.strokeStyle = p.abyssBg;
      ctx.lineWidth = troughW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x, y + trough0);
        ctx.lineTo(x + size, y + trough0);
        ctx.moveTo(x, y + trough1);
        ctx.lineTo(x + size, y + trough1);
      } else {
        ctx.moveTo(x + trough0, y);
        ctx.lineTo(x + trough0, y + size);
        ctx.moveTo(x + trough1, y);
        ctx.lineTo(x + trough1, y + size);
      }
      ctx.stroke();
    }
  }

  // 2. Elevated central ceremonial basalt runner (0.16..0.84) with lifted bronze-stone slabs
  //    per activeVariant (preserving f3RunnerWashStyles span sum === size while lifting raised
  //    processional blocks to full floorWash L = 0.01129 <= 0.022).
  if (activeVariant === 0) {
    ctx.fillStyle = withAlpha(p.floorWash, 0.54);
    if (horiz) {
      ctx.fillRect(x, y + runnerStart, splitPos, runnerSpan);
      ctx.fillRect(x + splitPos, y + runnerStart, size - splitPos, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y, runnerSpan, splitPos);
      ctx.fillRect(x + runnerStart, y + splitPos, runnerSpan, size - splitPos);
    }
    ctx.fillStyle = withAlpha(p.floorWash, 1);
    if (v0WashFlip) {
      if (horiz) {
        ctx.fillRect(x, y + runnerStart, splitPos, runnerSpan);
      } else {
        ctx.fillRect(x + runnerStart, y, runnerSpan, splitPos);
      }
    } else if (horiz) {
      ctx.fillRect(x + splitPos, y + runnerStart, size - splitPos, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y + splitPos, runnerSpan, size - splitPos);
    }
  } else if (activeVariant === 1) {
    ctx.fillStyle = withAlpha(p.floorWash, 0.54);
    if (horiz) {
      ctx.fillRect(x, y + runnerStart, course1, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y, runnerSpan, course1);
    }
    ctx.fillStyle = withAlpha(p.floorWash, 0.38);
    if (horiz) {
      ctx.fillRect(x + course1, y + runnerStart, course2 - course1, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y + course1, runnerSpan, course2 - course1);
    }
    ctx.fillStyle = withAlpha(p.floorWash, 0.54);
    if (horiz) {
      ctx.fillRect(x + course2, y + runnerStart, size - course2, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y + course2, runnerSpan, size - course2);
    }
    ctx.fillStyle = withAlpha(p.floorWash, 1);
    if (v1WashFlip) {
      if (horiz) {
        ctx.fillRect(x, y + runnerStart, course1, runnerSpan);
      } else {
        ctx.fillRect(x + runnerStart, y, runnerSpan, course1);
      }
    } else if (horiz) {
      ctx.fillRect(x + course2, y + runnerStart, size - course2, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y + course2, runnerSpan, size - course2);
    }
  } else {
    // Variant 2: Subdued bronze-basalt runner (0.28 base, no full floorWash lift) for tonal separation
    // against rooms before stamping the recessed indented-corner seal-cartouche bed below.
    ctx.fillStyle = withAlpha(p.floorWash, 0.28);
    if (horiz) {
      ctx.fillRect(x, y + runnerStart, size, runnerSpan);
    } else {
      ctx.fillRect(x + runnerStart, y, runnerSpan, size);
    }
  }

  // 2b. Sunken cool shadow-slate twin shoulder lanes [0.232..0.372] & [0.628..0.768] +
  //     oxidized-verdigris hairline shoulder fillets [0.209..0.227] & [0.773..0.791] (full 0..size,
  //     size >= 24, strictly butt-capped, clearing curb photometry, rail/track bevels, and cleats).
  if (size >= 24) {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    const slate0 = size * 0.302;
    const slate1 = size * 0.698;
    ctx.strokeStyle = SEAL_COURT_ARCHITECTURE_PIGMENTS.corridorSlate;
    ctx.lineWidth = size * 0.14;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + slate0);
      ctx.lineTo(x + size, y + slate0);
      ctx.moveTo(x, y + slate1);
      ctx.lineTo(x + size, y + slate1);
    } else {
      ctx.moveTo(x + slate0, y);
      ctx.lineTo(x + slate0, y + size);
      ctx.moveTo(x + slate1, y);
      ctx.lineTo(x + slate1, y + size);
    }
    ctx.stroke();

    const fillet0 = size * 0.218;
    const fillet1 = size * 0.782;
    ctx.strokeStyle = SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay;
    ctx.lineWidth = size * 0.018;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + fillet0);
      ctx.lineTo(x + size, y + fillet0);
      ctx.moveTo(x, y + fillet1);
      ctx.lineTo(x + size, y + fillet1);
    } else {
      ctx.moveTo(x + fillet0, y);
      ctx.lineTo(x + fillet0, y + size);
      ctx.moveTo(x + fillet1, y);
      ctx.lineTo(x + fillet1, y + size);
    }
    ctx.stroke();
  }

  // 2c. Variant 2: 3 strictly disjoint fillRects forming the recessed indented-corner seal-cartouche bed (0 ctx.fill()).
  if (activeVariant === 2) {
    const coreA0 = cartA0 + cartStep;
    const coreASpan = cartA1 - cartA0 - cartStep * 2;
    const wingCSpan = cartC1 - cartC0 - cartStep * 2;
    ctx.fillStyle = withAlpha(p.crackInk, 0.52);
    if (horiz) {
      ctx.fillRect(x + coreA0, y + cartC0, coreASpan, cartC1 - cartC0);
      ctx.fillRect(x + cartA0, y + cartC0 + cartStep, cartStep, wingCSpan);
      ctx.fillRect(x + cartA1 - cartStep, y + cartC0 + cartStep, cartStep, wingCSpan);
    } else {
      ctx.fillRect(x + cartC0, y + coreA0, cartC1 - cartC0, coreASpan);
      ctx.fillRect(x + cartC0 + cartStep, y + cartA0, wingCSpan, cartStep);
      ctx.fillRect(x + cartC0 + cartStep, y + cartA1 - cartStep, wingCSpan, cartStep);
    }
  }

  // 3. Continuous recessed central ritual track bed (0.42..0.58, full 0..size).
  ctx.fillStyle = withAlpha(p.crackInk, 0.38);
  if (horiz) {
    ctx.fillRect(x, y + track0, size, trackSpan);
  } else {
    ctx.fillRect(x + track0, y, trackSpan, size);
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 4. Continuous warm antique-bronze lip bevels along outer causeway rails & central ritual track.
  if (size >= 8) {
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.1);
    ctx.lineWidth = railHiLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + border0 + lipOff);
      ctx.lineTo(x + size, y + border0 + lipOff);
      ctx.moveTo(x, y + track1 + trackLip);
      ctx.lineTo(x + size, y + track1 + trackLip);
    } else {
      ctx.moveTo(x + border0 + lipOff, y);
      ctx.lineTo(x + border0 + lipOff, y + size);
      ctx.moveTo(x + track1 + trackLip, y);
      ctx.lineTo(x + track1 + trackLip, y + size);
    }
    ctx.stroke();

    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.26);
    ctx.lineWidth = railSubLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + border1 - lipOff);
      ctx.lineTo(x + size, y + border1 - lipOff);
      ctx.moveTo(x, y + track0 - trackLip);
      ctx.lineTo(x + size, y + track0 - trackLip);
    } else {
      ctx.moveTo(x + border1 - lipOff, y);
      ctx.lineTo(x + border1 - lipOff, y + size);
      ctx.moveTo(x + track0 - trackLip, y);
      ctx.lineTo(x + track0 - trackLip, y + size);
    }
    ctx.stroke();
  }

  // 5. Crisp continuous border mortar grooves (0.15 & 0.85), double-grooved central ritual track
  //    (0.42 & 0.58), leading tile seam, variant-specific transverse basalt joints, and flanking seams.
  ctx.strokeStyle = withAlpha(p.crackInk, 0.74);
  ctx.lineWidth = corrMortarW;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x, y + border0);
    ctx.lineTo(x + size, y + border0);
    ctx.moveTo(x, y + border1);
    ctx.lineTo(x + size, y + border1);
    ctx.moveTo(x, y + track0);
    ctx.lineTo(x + size, y + track0);
    ctx.moveTo(x, y + track1);
    ctx.lineTo(x + size, y + track1);
    ctx.moveTo(x + halfMortar, y + border0);
    ctx.lineTo(x + halfMortar, y + border1);
    if (activeVariant === 0) {
      ctx.moveTo(x + splitPos, y + border0);
      ctx.lineTo(x + splitPos, y + border1);
    } else if (activeVariant === 1) {
      ctx.moveTo(x + course1, y + border0);
      ctx.lineTo(x + course1, y + track0);
      ctx.moveTo(x + course1, y + track1);
      ctx.lineTo(x + course1, y + border1);
      ctx.moveTo(x + course2, y + border0);
      ctx.lineTo(x + course2, y + track0);
      ctx.moveTo(x + course2, y + track1);
      ctx.lineTo(x + course2, y + border1);
    }
    ctx.moveTo(x + size * 0.25, y);
    ctx.lineTo(x + size * 0.25, y + border0);
    ctx.moveTo(x + size * 0.75, y + border1);
    ctx.lineTo(x + size * 0.75, y + size);
  } else {
    ctx.moveTo(x + border0, y);
    ctx.lineTo(x + border0, y + size);
    ctx.moveTo(x + border1, y);
    ctx.lineTo(x + border1, y + size);
    ctx.moveTo(x + track0, y);
    ctx.lineTo(x + track0, y + size);
    ctx.moveTo(x + track1, y);
    ctx.lineTo(x + track1, y + size);
    ctx.moveTo(x + border0, y + halfMortar);
    ctx.lineTo(x + border1, y + halfMortar);
    if (activeVariant === 0) {
      ctx.moveTo(x + border0, y + splitPos);
      ctx.lineTo(x + border1, y + splitPos);
    } else if (activeVariant === 1) {
      ctx.moveTo(x + border0, y + course1);
      ctx.lineTo(x + track0, y + course1);
      ctx.moveTo(x + track1, y + course1);
      ctx.lineTo(x + border1, y + course1);
      ctx.moveTo(x + border0, y + course2);
      ctx.lineTo(x + track0, y + course2);
      ctx.moveTo(x + track1, y + course2);
      ctx.lineTo(x + border1, y + course2);
    }
    ctx.moveTo(x, y + size * 0.25);
    ctx.lineTo(x + border0, y + size * 0.25);
    ctx.moveTo(x + border1, y + size * 0.75);
    ctx.lineTo(x + size, y + size * 0.75);
  }
  ctx.stroke();

  // 5b. Staggered dark basalt curbstone cross-joints & occasional curb ledge seam strictly bounded
  //     within the recessed outer side channels (0..0.14 & 0.86..1.0), strictly axis-aligned.
  if (size >= 8) {
    const curbJointA = size * curbJointRatioA;
    const curbJointB = size * curbJointRatioB;
    const curbLedgeA = sideW * 0.52;
    const curbLedgeB = size - curbLedgeA;
    ctx.strokeStyle = withAlpha(p.crackInk, 0.6);
    ctx.lineWidth = Math.max(0.85, corrMortarW * 0.85);
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x + curbJointA, y);
      ctx.lineTo(x + curbJointA, y + sideW);
      ctx.moveTo(x + curbJointB, y + size - sideW);
      ctx.lineTo(x + curbJointB, y + size);
      if (curbSeamRoll < 0.45) {
        if (curbSeamSide === 0) {
          ctx.moveTo(x + size * 0.25, y + curbLedgeA);
          ctx.lineTo(x + curbJointA, y + curbLedgeA);
        } else {
          ctx.moveTo(x + curbJointB, y + curbLedgeB);
          ctx.lineTo(x + size * 0.75, y + curbLedgeB);
        }
      }
    } else {
      ctx.moveTo(x, y + curbJointA);
      ctx.lineTo(x + sideW, y + curbJointA);
      ctx.moveTo(x + size - sideW, y + curbJointB);
      ctx.lineTo(x + size, y + curbJointB);
      if (curbSeamRoll < 0.45) {
        if (curbSeamSide === 0) {
          ctx.moveTo(x + curbLedgeA, y + size * 0.25);
          ctx.lineTo(x + curbLedgeA, y + curbJointA);
        } else {
          ctx.moveTo(x + curbLedgeB, y + curbJointB);
          ctx.lineTo(x + curbLedgeB, y + size * 0.75);
        }
      }
    }
    ctx.stroke();
  }

  // 5c. Restrained aged-bronze patina flecks tucked cleanly inside the dark outer side channels
  //     (<= 0.13 or >= 0.87 cross-axis, strictly inside [0.15..0.85] axial clear of doorway sills).
  if (size >= 10 && patinaRoll < 0.32) {
    const baseAxis = size * patinaAxisRatio;
    const baseCross = patinaSide === 0 ? size * patinaCrossRatio : size * (1 - patinaCrossRatio);
    const minCross = patinaSide === 0 ? size * 0.04 : size * 0.895;
    const maxCross = patinaSide === 0 ? size * 0.105 : size * 0.96;
    const fleckCount = patinaCountRoll < 0.45 ? 3 : 2;
    for (let i = 0; i < fleckCount; i += 1) {
      const offA = i === 0 ? patinaOffA0 : i === 1 ? patinaOffA1 : patinaOffA2;
      const offC = i === 0 ? patinaOffC0 : i === 1 ? patinaOffC1 : patinaOffC2;
      const majF = i === 0 ? patinaMaj0 : i === 1 ? patinaMaj1 : patinaMaj2;
      const minF = i === 0 ? patinaMin0 : i === 1 ? patinaMin1 : patinaMin2;
      const rawAxis = baseAxis + offA * size * 0.12;
      const fCross = clampCoord(baseCross + offC * size * 0.03, minCross, maxCross);
      const majorR = Math.max(0.7, size * majF);
      const minorR = Math.min(Math.max(0.45, size * minF), size * 0.022);
      const isHighlight = i === fleckCount - 1;
      const axisR = majorR * (isHighlight ? 0.78 : 1);
      const fAxis = clampCoord(rawAxis, size * 0.15 + axisR, size * 0.85 - axisR);
      const rx = (horiz ? majorR : minorR) * (isHighlight ? 0.78 : 1);
      const ry = (horiz ? minorR : majorR) * (isHighlight ? 0.78 : 1);
      ctx.fillStyle = isHighlight ? withAlpha(p.accentMid, 0.22) : withAlpha(p.accentDark, 0.4);
      fillLocalEllipse(ctx, horiz ? x + fAxis : x + fCross, horiz ? y + fCross : y + fAxis, rx, ry);
    }
  }

  // 6. Variant-specific ceremonial causeway architectural relief (size >= 16).
  const bLineW = Math.max(0.8, 0.95 * scale);
  const bPad = Math.max(size * 0.15 + bLineW * 0.5, corrMortarW + bLineW * 0.5 + 0.3);
  const bMinShoulder = railOuterInner + bLineW * 0.5 + 0.15;
  const bMaxShoulderEnd = trackOuterEdge - bLineW * 0.5 - 0.15;
  const bShoulder0 = Math.max(size * 0.21, bMinShoulder);
  const bShoulder1 = size - bShoulder0;
  const bMaxSplitArm = Math.min(splitPos, size - splitPos) - halfMortar - bLineW * 0.5 - 0.25 - bPad;
  const bArm = Math.min(size * 0.085, bMaxShoulderEnd - bShoulder0, bMaxSplitArm);

  const v1BevelLW = Math.max(0.65, 0.8 * scale);
  const v1BevelOff = Math.max(halfMortar + v1BevelLW * 0.5 + 0.25, 0.9 * scale);

  if (size >= 16) {
    if (activeVariant === 0) {
      // Variant 0: Inset antique-bronze corner brackets strictly clearing rails, track, doorway sills & splitPos.
      if (bArm >= 0.9) {
        ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.26);
        ctx.lineWidth = bLineW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + bPad, y + bShoulder0 + bArm);
          ctx.lineTo(x + bPad, y + bShoulder0);
          ctx.lineTo(x + bPad + bArm, y + bShoulder0);
          ctx.moveTo(x + size - bPad - bArm, y + bShoulder0);
          ctx.lineTo(x + size - bPad, y + bShoulder0);
          ctx.lineTo(x + size - bPad, y + bShoulder0 + bArm);
          ctx.moveTo(x + bPad, y + bShoulder1 - bArm);
          ctx.lineTo(x + bPad, y + bShoulder1);
          ctx.lineTo(x + bPad + bArm, y + bShoulder1);
          ctx.moveTo(x + size - bPad - bArm, y + bShoulder1);
          ctx.lineTo(x + size - bPad, y + bShoulder1);
          ctx.lineTo(x + size - bPad, y + bShoulder1 - bArm);
        } else {
          ctx.moveTo(x + bShoulder0 + bArm, y + bPad);
          ctx.lineTo(x + bShoulder0, y + bPad);
          ctx.lineTo(x + bShoulder0, y + bPad + bArm);
          ctx.moveTo(x + bShoulder0, y + size - bPad - bArm);
          ctx.lineTo(x + bShoulder0, y + size - bPad);
          ctx.lineTo(x + bShoulder0 + bArm, y + size - bPad);
          ctx.moveTo(x + bShoulder1 - bArm, y + bPad);
          ctx.lineTo(x + bShoulder1, y + bPad);
          ctx.lineTo(x + bShoulder1, y + bPad + bArm);
          ctx.moveTo(x + bShoulder1, y + size - bPad - bArm);
          ctx.lineTo(x + bShoulder1, y + size - bPad);
          ctx.lineTo(x + bShoulder1 - bArm, y + size - bPad);
        }
        ctx.stroke();
      }
    } else if (activeVariant === 1) {
      // Variant 1: Quiet chiseled shoulder bevels (wallTrimSubtle@0.32, deltaL <= 0.022 < L(wallCap))
      // clearing outer rail bevels, central track bevels & course mortar joints by > 0.2px across [16..64]px.
      const v1CrossClear = Math.max(0.28, 0.45 * scale);
      const v1UpC0 = upperClearLo + v1CrossClear;
      const v1UpC1 = upperClearHi - v1CrossClear;
      const v1LoC0 = lowerClearLo + v1CrossClear;
      const v1LoC1 = lowerClearHi - v1CrossClear;
      if (v1UpC1 > v1UpC0 + 0.4 && v1LoC1 > v1LoC0 + 0.4) {
        const bevA1 = course1 + v1BevelOff;
        const bevA2 = course2 + v1BevelOff;
        ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.32);
        ctx.lineWidth = v1BevelLW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + bevA1, y + v1UpC0);
          ctx.lineTo(x + bevA1, y + v1UpC1);
          ctx.moveTo(x + bevA1, y + v1LoC0);
          ctx.lineTo(x + bevA1, y + v1LoC1);
          ctx.moveTo(x + bevA2, y + v1UpC0);
          ctx.lineTo(x + bevA2, y + v1UpC1);
          ctx.moveTo(x + bevA2, y + v1LoC0);
          ctx.lineTo(x + bevA2, y + v1LoC1);
        } else {
          ctx.moveTo(x + v1UpC0, y + bevA1);
          ctx.lineTo(x + v1UpC1, y + bevA1);
          ctx.moveTo(x + v1LoC0, y + bevA1);
          ctx.lineTo(x + v1LoC1, y + bevA1);
          ctx.moveTo(x + v1UpC0, y + bevA2);
          ctx.lineTo(x + v1UpC1, y + bevA2);
          ctx.moveTo(x + v1LoC0, y + bevA2);
          ctx.lineTo(x + v1LoC1, y + bevA2);
        }
        ctx.stroke();
      }
    } else {
      // Variant 2: Recessed bronze seal-cartouche collar (12-segment indented-corner orthogonal outline,
      // recessed inner catchlight bevel, 4 symmetric antique-bronze corner ticks, and central seal stud).
      ctx.strokeStyle = withAlpha(p.crackInk, 0.56);
      ctx.lineWidth = cartOutlineLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + cartA0 + cartStep, y + cartC0);
        ctx.lineTo(x + cartA1 - cartStep, y + cartC0);
        ctx.lineTo(x + cartA1 - cartStep, y + cartC0 + cartStep);
        ctx.lineTo(x + cartA1, y + cartC0 + cartStep);
        ctx.lineTo(x + cartA1, y + cartC1 - cartStep);
        ctx.lineTo(x + cartA1 - cartStep, y + cartC1 - cartStep);
        ctx.lineTo(x + cartA1 - cartStep, y + cartC1);
        ctx.lineTo(x + cartA0 + cartStep, y + cartC1);
        ctx.lineTo(x + cartA0 + cartStep, y + cartC1 - cartStep);
        ctx.lineTo(x + cartA0, y + cartC1 - cartStep);
        ctx.lineTo(x + cartA0, y + cartC0 + cartStep);
        ctx.lineTo(x + cartA0 + cartStep, y + cartC0 + cartStep);
        ctx.closePath();
      } else {
        ctx.moveTo(x + cartC0, y + cartA0 + cartStep);
        ctx.lineTo(x + cartC0, y + cartA1 - cartStep);
        ctx.lineTo(x + cartC0 + cartStep, y + cartA1 - cartStep);
        ctx.lineTo(x + cartC0 + cartStep, y + cartA1);
        ctx.lineTo(x + cartC1 - cartStep, y + cartA1);
        ctx.lineTo(x + cartC1 - cartStep, y + cartA1 - cartStep);
        ctx.lineTo(x + cartC1, y + cartA1 - cartStep);
        ctx.lineTo(x + cartC1, y + cartA0 + cartStep);
        ctx.lineTo(x + cartC1 - cartStep, y + cartA0 + cartStep);
        ctx.lineTo(x + cartC1 - cartStep, y + cartA0);
        ctx.lineTo(x + cartC0 + cartStep, y + cartA0);
        ctx.lineTo(x + cartC0 + cartStep, y + cartA0 + cartStep);
        ctx.closePath();
      }
      ctx.stroke();

      // 4 subtle symmetric antique-bronze corner ticks nestled between cartouche rim & track bevels.
      const tickLW = Math.max(0.55, 0.75 * scale);
      const tickUpC = (cartC0 + cartOutlineLW * 0.5 + trackOuterEdge) * 0.5;
      const tickLoC = size - tickUpC;
      const tickGap = Math.max(0.28, 0.5 * scale);
      const tickLeftA0 = cartA0 + cartStep + cartOutlineLW * 0.5 + tickGap;
      const tickLen = Math.min(size * 0.06, Math.max(0.5, (mid - tickLeftA0) * 0.42));
      const tickLeftA1 = tickLeftA0 + tickLen;
      const tickRightA0 = size - tickLeftA1;
      const tickRightA1 = size - tickLeftA0;
      if (tickLen >= 0.45 && tickRightA0 > tickLeftA1 + 0.5) {
        ctx.strokeStyle = withAlpha(p.accentMid, 0.22);
        ctx.lineWidth = tickLW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + tickLeftA0, y + tickUpC);
          ctx.lineTo(x + tickLeftA1, y + tickUpC);
          ctx.moveTo(x + tickRightA0, y + tickUpC);
          ctx.lineTo(x + tickRightA1, y + tickUpC);
          ctx.moveTo(x + tickLeftA0, y + tickLoC);
          ctx.lineTo(x + tickLeftA1, y + tickLoC);
          ctx.moveTo(x + tickRightA0, y + tickLoC);
          ctx.lineTo(x + tickRightA1, y + tickLoC);
        } else {
          ctx.moveTo(x + tickUpC, y + tickLeftA0);
          ctx.lineTo(x + tickUpC, y + tickLeftA1);
          ctx.moveTo(x + tickUpC, y + tickRightA0);
          ctx.lineTo(x + tickUpC, y + tickRightA1);
          ctx.moveTo(x + tickLoC, y + tickLeftA0);
          ctx.lineTo(x + tickLoC, y + tickLeftA1);
          ctx.moveTo(x + tickLoC, y + tickRightA0);
          ctx.lineTo(x + tickLoC, y + tickRightA1);
        }
        ctx.stroke();

        // Recessed lower-inner lip catchlight centered cleanly between the lower bronze corner ticks.
        const bevA0 = tickLeftA1 + tickGap;
        const bevA1 = tickRightA0 - tickGap;
        if (bevA1 > bevA0 + 0.45) {
          ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.3);
          ctx.lineWidth = tickLW;
          ctx.beginPath();
          if (horiz) {
            ctx.moveTo(x + bevA0, y + tickLoC);
            ctx.lineTo(x + bevA1, y + tickLoC);
          } else {
            ctx.moveTo(x + tickLoC, y + bevA0);
            ctx.lineTo(x + tickLoC, y + bevA1);
          }
          ctx.stroke();
        }
      }

      // Central antique-bronze seal stud anchored inside the [0.42..0.58] central ritual track.
      const pinR = Math.min(Math.max(1.1, size * 0.036), trackSpan * 0.38);
      ctx.fillStyle = withAlpha(p.accentMid, 0.32);
      ctx.fillRect(x + mid - pinR, y + mid - pinR, pinR * 2, pinR * 2);
    }

    // 6b. Crisp stepped inner bronze causeway cleats inside the central ritual track [0.42..0.58]
    //     at axial [0.18..0.24] & [0.76..0.82] (strictly axis-aligned, strictly clear of doorway
    //     sills (0.14, 0.86), track mortar grooves, V0 split/brackets, V1 courses/bevels, V2
    //     cartouche/ticks/center stud, and hairline cracks across 16..64px; zero .xx5 drift).
    const cleatA0 = size * 0.18;
    const cleatA1 = size * 0.24;
    const cleatB0 = size * 0.76;
    const cleatB1 = size * 0.82;
    const cleatLW = size * 0.018;
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.12);
    ctx.lineWidth = cleatLW;
    ctx.beginPath();
    if (size >= 24) {
      const cleatC0 = size * 0.47;
      const cleatC1 = size * 0.53;
      if (horiz) {
        ctx.moveTo(x + cleatA0, y + cleatC0);
        ctx.lineTo(x + cleatA1, y + cleatC0);
        ctx.moveTo(x + cleatA0, y + cleatC1);
        ctx.lineTo(x + cleatA1, y + cleatC1);
        ctx.moveTo(x + cleatB0, y + cleatC0);
        ctx.lineTo(x + cleatB1, y + cleatC0);
        ctx.moveTo(x + cleatB0, y + cleatC1);
        ctx.lineTo(x + cleatB1, y + cleatC1);
      } else {
        ctx.moveTo(x + cleatC0, y + cleatA0);
        ctx.lineTo(x + cleatC0, y + cleatA1);
        ctx.moveTo(x + cleatC1, y + cleatA0);
        ctx.lineTo(x + cleatC1, y + cleatA1);
        ctx.moveTo(x + cleatC0, y + cleatB0);
        ctx.lineTo(x + cleatC0, y + cleatB1);
        ctx.moveTo(x + cleatC1, y + cleatB0);
        ctx.lineTo(x + cleatC1, y + cleatB1);
      }
    } else if (horiz) {
      ctx.moveTo(x + cleatA0, y + mid);
      ctx.lineTo(x + cleatA1, y + mid);
      ctx.moveTo(x + cleatB0, y + mid);
      ctx.lineTo(x + cleatB1, y + mid);
    } else {
      ctx.moveTo(x + mid, y + cleatA0);
      ctx.lineTo(x + mid, y + cleatA1);
      ctx.moveTo(x + mid, y + cleatB0);
      ctx.lineTo(x + mid, y + cleatB1);
    }
    ctx.stroke();
  }

  // 7. Restrained orthogonal hairline basalt micro-crack (size >= 16, ~34%) strictly inside
  //    [0.16*size, 0.84*size] and strictly clearing all rails, track bevels, variant joints,
  //    bevels, corner brackets, cartouche collar, and doorway sill bands.
  if (size >= 16 && crackRoll < 0.34) {
    const crackLipLW = Math.max(0.55, 0.7 * scale);
    const crackInkLW = Math.max(0.65, 0.85 * scale);
    const crackLipOff = Math.min(Math.max(0.35, 0.55 * scale), size * 0.016);
    const clearMargin = Math.max(0.24, 0.45 * scale);

    const cLo = (crackSideRoll === 0 ? upperClearLo : lowerClearLo) + clearMargin + crackInkLW * 0.5;
    const cHi = (crackSideRoll === 0 ? upperClearHi : lowerClearHi) - clearMargin - crackLipOff - crackLipLW * 0.5;

    let aLo = 0;
    let aHi = 0;
    if (activeVariant === 0) {
      const leftBound = bPad + Math.max(0, bArm) + bLineW * 0.5 + clearMargin + crackInkLW * 0.5;
      const rightBound = size - bPad - Math.max(0, bArm) - bLineW * 0.5 - clearMargin - crackLipOff - crackLipLW * 0.5;
      if (splitPos >= mid) {
        aLo = Math.max(size * 0.16 + crackInkLW * 0.5, leftBound);
        aHi = splitPos - halfMortar - clearMargin - crackLipOff - crackLipLW * 0.5;
      } else {
        aLo = splitPos + halfMortar + clearMargin + crackInkLW * 0.5;
        aHi = Math.min(size * 0.84 - crackLipOff - crackLipLW * 0.5, rightBound);
      }
    } else if (activeVariant === 1) {
      aLo = course1 + v1BevelOff + v1BevelLW * 0.5 + clearMargin + crackInkLW * 0.5;
      aHi = course2 - halfMortar - clearMargin - crackLipOff - crackLipLW * 0.5;
    } else if (v2CrackWingFlip) {
      aLo = size * 0.16 + crackInkLW * 0.5;
      aHi = cartA0 - cartOutlineLW * 0.5 - clearMargin - crackLipOff - crackLipLW * 0.5;
    } else {
      aLo = cartA1 + cartOutlineLW * 0.5 + clearMargin + crackInkLW * 0.5;
      aHi = size * 0.84 - crackLipOff - crackLipLW * 0.5;
    }

    if (aHi > aLo + 0.1 && cHi > cLo + 0.1) {
      const cSpan = Math.min(size * 0.09, cHi - cLo);
      const c0 = cLo + crackCrossT * Math.max(0, cHi - cLo - cSpan);
      const c1 = c0 + cSpan * 0.5;
      const c2 = c0 + cSpan;
      const aStep = Math.min(size * 0.035, (aHi - aLo) * 0.45);
      const aCenter = aLo + aStep + crackAxisT * Math.max(0, aHi - aLo - aStep * 2);
      const aStart = crackStepDir > 0 ? aCenter - aStep : aCenter + aStep;
      const aEnd = crackStepDir > 0 ? aCenter + aStep : aCenter - aStep;

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.22);
      ctx.lineWidth = crackLipLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + aStart + crackLipOff, y + c0 + crackLipOff);
        ctx.lineTo(x + aStart + crackLipOff, y + c1 + crackLipOff);
        ctx.lineTo(x + aEnd + crackLipOff, y + c1 + crackLipOff);
        ctx.lineTo(x + aEnd + crackLipOff, y + c2 + crackLipOff);
      } else {
        ctx.moveTo(x + c0 + crackLipOff, y + aStart + crackLipOff);
        ctx.lineTo(x + c1 + crackLipOff, y + aStart + crackLipOff);
        ctx.lineTo(x + c1 + crackLipOff, y + aEnd + crackLipOff);
        ctx.lineTo(x + c2 + crackLipOff, y + aEnd + crackLipOff);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.crackInk, 0.54);
      ctx.lineWidth = crackInkLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + aStart, y + c0);
        ctx.lineTo(x + aStart, y + c1);
        ctx.lineTo(x + aEnd, y + c1);
        ctx.lineTo(x + aEnd, y + c2);
      } else {
        ctx.moveTo(x + c0, y + aStart);
        ctx.lineTo(x + c1, y + aStart);
        ctx.lineTo(x + c1, y + aEnd);
        ctx.lineTo(x + c2, y + aEnd);
      }
      ctx.stroke();
    }
  }
}

function traceSealCourtChamferRect(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  ch: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x0 + ch, y0);
  ctx.lineTo(x1 - ch, y0);
  ctx.lineTo(x1, y0 + ch);
  ctx.lineTo(x1, y1 - ch);
  ctx.lineTo(x1 - ch, y1);
  ctx.lineTo(x0 + ch, y1);
  ctx.lineTo(x0, y1 - ch);
  ctx.lineTo(x0, y0 + ch);
  closeSubpathOrLineTo(ctx, x0 + ch, y0);
}

/**
 * Draws a sparse parity-gated recessed antique-bronze ceremonial anchor inside a 3F room tile.
 * Pure stroke-only geometry (zero extra fillRect/strokeRect/path fill ops, zero new WITH_ALPHA_CACHE keys,
 * zero heap allocations, worst-case composited L <= 0.0210 <= 0.022 and WCAG AA + Machado CVD >= 4.72:1):
 * - Variant 0 (`下凹古铜方印石座`): Recessed basalt square well, 4 inlaid notched bronze corner clasps,
 *   lower-right recessed catchlight bevels, centered double-frame carved ancient seal core & 4 diagonal bronze rivets.
 * - Variant 1 (`阴刻镇碑仪轨铭砖`): Chamfered rectangular basalt stone seat with recessed lower-right bevel,
 *   flanking vertical antique-bronze ceremonial flutes, and centered carved twin-column seal inscription grid.
 */
function drawSealCourtPlinthAnchor(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  x: number,
  y: number,
  size: number,
  scale: number,
  mortarW: number,
  variant: 0 | 1,
): void {
  const cx = x + size * 0.5;
  const cy = y + size * 0.5;
  const inset = size * 0.16;
  const bracketLW = Math.max(0.85, 1.0 * scale);
  const outerBound = inset + Math.max(mortarW * 0.5, bracketLW * 0.5);
  const rimLW = Math.max(0.45, 1.0 * scale);
  const bevLW = Math.max(0.42, 0.8 * scale);

  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  const prevFillStyle = ctx.fillStyle;
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    if (variant === 0) {
    // Variant A: Recessed Bronze Seal-Plinth (下凹古铜方印石座).
    const wellPad = Math.max(size * 0.22, outerBound + rimLW * 0.5 + Math.max(0.28, 0.55 * scale));
    const wellX0 = x + wellPad;
    const wellY0 = y + wellPad;
    const wellS = size - wellPad * 2;
    const claspLW = Math.max(0.45, 1.05 * scale);
    const claspPad = wellPad + Math.max(size * 0.032, (rimLW + claspLW) * 0.5 + 0.24);
    const cX0 = x + claspPad;
    const cY0 = y + claspPad;
    const cX1 = x + size - claspPad;
    const cY1 = y + size - claspPad;
    const cSpan = size - claspPad * 2;
    const arm = cSpan * 0.22;
    const step = Math.min(size * 0.022, arm * 0.42);

    // 1. Opaque deep basalt recessed well bed (solid wallShadowInk -> L = 0.00409, zero extra rgba keys).
    ctx.strokeStyle = p.wallShadowInk;
    ctx.lineWidth = wellS;
    ctx.beginPath();
    ctx.moveTo(wellX0, cy);
    ctx.lineTo(wellX0 + wellS, cy);
    ctx.stroke();

    // 2. Crisp incised basalt square well rim groove (solid crackInk -> L = 0.00334).
    ctx.strokeStyle = p.crackInk;
    ctx.lineWidth = rimLW;
    ctx.beginPath();
    traceRectPath(ctx, wellX0, wellY0, wellS, wellS);
    ctx.stroke();

    // 3. Four inlaid notched antique-bronze corner clasps strictly inside the recessed well (accentMid@0.22).
    ctx.strokeStyle = withAlpha(p.accentMid, 0.22);
    ctx.lineWidth = claspLW;
    ctx.beginPath();
    // Top-left stepped bronze clasp
    ctx.moveTo(cX0, cY0 + arm);
    ctx.lineTo(cX0, cY0 + step);
    ctx.lineTo(cX0 + step, cY0 + step);
    ctx.lineTo(cX0 + step, cY0);
    ctx.lineTo(cX0 + arm, cY0);
    // Top-right stepped bronze clasp
    ctx.moveTo(cX1 - arm, cY0);
    ctx.lineTo(cX1 - step, cY0);
    ctx.lineTo(cX1 - step, cY0 + step);
    ctx.lineTo(cX1, cY0 + step);
    ctx.lineTo(cX1, cY0 + arm);
    // Bottom-right stepped bronze clasp
    ctx.moveTo(cX1, cY1 - arm);
    ctx.lineTo(cX1, cY1 - step);
    ctx.lineTo(cX1 - step, cY1 - step);
    ctx.lineTo(cX1 - step, cY1);
    ctx.lineTo(cX1 - arm, cY1);
    // Bottom-left stepped bronze clasp
    ctx.moveTo(cX0 + arm, cY1);
    ctx.lineTo(cX0 + step, cY1);
    ctx.lineTo(cX0 + step, cY1 - step);
    ctx.lineTo(cX0, cY1 - step);
    ctx.lineTo(cX0, cY1 - arm);
    ctx.stroke();

    // 4. Lower-right recessed basalt wall catchlights centered strictly in the open clasp gaps (wallTrimSubtle@0.28).
    const bevGap = Math.max(0.32, (claspLW + bevLW) * 0.5 + 0.28);
    if (cSpan - (arm + bevGap) * 2 > 0.25) {
      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
      ctx.lineWidth = bevLW;
      ctx.beginPath();
      ctx.moveTo(cX0 + arm + bevGap, cY1);
      ctx.lineTo(cX1 - arm - bevGap, cY1);
      ctx.moveTo(cX1, cY0 + arm + bevGap);
      ctx.lineTo(cX1, cY1 - arm - bevGap);
      ctx.stroke();
    }

    // 5. Centered double-frame carved ancient seal core & 4 diagonal bronze rivets (strictly gated at size >= 16).
    if (size >= 16) {
      const coreOuterLW = Math.max(0.42, 0.9 * scale);
      const coreInnerLW = Math.max(0.42, 0.85 * scale);
      const outerCoreR = size * 0.128;
      const innerCoreR = size * 0.062;

      // Subtle proud dark-basalt seal stamp block (floorWash@0.18 over wallShadowInk -> L = 0.00508).
      ctx.strokeStyle = withAlpha(p.floorWash, 0.18);
      ctx.lineWidth = outerCoreR * 2;
      ctx.beginPath();
      ctx.moveTo(cx - outerCoreR, cy);
      ctx.lineTo(cx + outerCoreR, cy);
      ctx.stroke();

      // Outer aged-bronze seal core frame (accentDark@0.40 over core face -> L = 0.01536).
      ctx.strokeStyle = withAlpha(p.accentDark, 0.4);
      ctx.lineWidth = coreOuterLW;
      ctx.beginPath();
      traceRectPath(ctx, cx - outerCoreR, cy - outerCoreR, outerCoreR * 2, outerCoreR * 2);
      ctx.stroke();

      // Inner antique-bronze seal core frame (accentMid@0.22 over core face -> L = 0.02100 <= 0.022).
      ctx.strokeStyle = withAlpha(p.accentMid, 0.22);
      ctx.lineWidth = coreInnerLW;
      ctx.beginPath();
      traceRectPath(ctx, cx - innerCoreR, cy - innerCoreR, innerCoreR * 2, innerCoreR * 2);
      ctx.stroke();

      // Four tiny antique-bronze rivets in the 4 diagonal corners clearing both clasps & outer seal core.
      const claspNotchInner = claspPad + step + claspLW * 0.5;
      const coreOuterEdge = size * 0.5 - outerCoreR - coreOuterLW * 0.5;
      const rivetOff = (claspNotchInner + coreOuterEdge) * 0.5;
      const rivetR = Math.min(Math.max(0.26, size * 0.017), (coreOuterEdge - claspNotchInner) * 0.3);
      const rx0 = x + rivetOff;
      const rx1 = x + size - rivetOff;
      const ry0 = y + rivetOff;
      const ry1 = y + size - rivetOff;

      ctx.strokeStyle = withAlpha(p.accentMid, 0.22);
      ctx.lineWidth = rivetR * 2;
      ctx.beginPath();
      ctx.moveTo(rx0 - rivetR, ry0);
      ctx.lineTo(rx0 + rivetR, ry0);
      ctx.moveTo(rx1 - rivetR, ry0);
      ctx.lineTo(rx1 + rivetR, ry0);
      ctx.moveTo(rx0 - rivetR, ry1);
      ctx.lineTo(rx0 + rivetR, ry1);
      ctx.moveTo(rx1 - rivetR, ry1);
      ctx.lineTo(rx1 + rivetR, ry1);
      ctx.stroke();

      // Crisp incised central seal cross-bar inside the inner bronze core (size >= 24).
      if (size >= 24) {
        const barLW = Math.max(0.42, 0.78 * scale);
        const barArm = innerCoreR * 0.42;
        ctx.strokeStyle = p.crackInk;
        ctx.lineWidth = barLW;
        ctx.beginPath();
        ctx.moveTo(cx - barArm, cy);
        ctx.lineTo(cx + barArm, cy);
        ctx.moveTo(cx, cy - barArm);
        ctx.lineTo(cx, cy + barArm);
        ctx.stroke();
      }
    }
    return;
  }

  // Variant B: Carved Ceremonial Seal-Tablet (阴刻镇碑仪轨铭砖) — landscape chamfered basalt seat,
  // twin flanking vertical antique-bronze ceremonial flutes, and centered carved twin-column seal grid.
  const padX = Math.max(size * 0.21, outerBound + rimLW * 0.5 + Math.max(0.28, 0.55 * scale));
  const padY = Math.max(size * 0.255, padX + size * 0.042);
  const tx0 = x + padX;
  const tx1 = x + size - padX;
  const ty0 = y + padY;
  const ty1 = y + size - padY;
  const tabW = size - padX * 2;
  const tabH = size - padY * 2;
  const ch = Math.min(tabW, tabH) * 0.19;

  // 1. Opaque chamfered basalt recessed seat bed (2 orthogonal bands + 4 batched 45-degree chamfer-aligned
  //    diagonal fill strokes for 100% solid zero-hole, zero-protrusion coverage of the 8-vertex octagon).
  const diagHalf = ch * 0.25;
  ctx.strokeStyle = p.wallShadowInk;
  ctx.lineWidth = tabH - ch * 2;
  ctx.beginPath();
  ctx.moveTo(tx0, cy);
  ctx.lineTo(tx1, cy);
  ctx.stroke();

  ctx.lineWidth = tabW - ch * 2;
  ctx.beginPath();
  ctx.moveTo(cx, ty0);
  ctx.lineTo(cx, ty1);
  ctx.stroke();

  ctx.lineWidth = ch * Math.SQRT1_2;
  ctx.beginPath();
  // Top-left 45-degree chamfer fill
  ctx.moveTo(tx0 + diagHalf, ty0 + ch + diagHalf);
  ctx.lineTo(tx0 + ch + diagHalf, ty0 + diagHalf);
  // Top-right 45-degree chamfer fill
  ctx.moveTo(tx1 - ch - diagHalf, ty0 + diagHalf);
  ctx.lineTo(tx1 - diagHalf, ty0 + ch + diagHalf);
  // Bottom-right 45-degree chamfer fill
  ctx.moveTo(tx1 - diagHalf, ty1 - ch - diagHalf);
  ctx.lineTo(tx1 - ch - diagHalf, ty1 - diagHalf);
  // Bottom-left 45-degree chamfer fill
  ctx.moveTo(tx0 + ch + diagHalf, ty1 - diagHalf);
  ctx.lineTo(tx0 + diagHalf, ty1 - ch - diagHalf);
  ctx.stroke();

  // 2. Crisp incised 8-vertex chamfered rectangular basalt tablet perimeter (solid crackInk).
  ctx.strokeStyle = p.crackInk;
  ctx.lineWidth = rimLW;
  traceSealCourtChamferRect(ctx, tx0, ty0, tx1, ty1, ch);
  ctx.stroke();

  // 3. Lower-right recessed basalt seat catchlight bevel strictly inside the chamfered rim (wallTrimSubtle@0.28).
  const bBevInset = Math.max(size * 0.028, (rimLW + bevLW) * 0.5 + 0.24);
  const bBevCh = ch + bBevInset * 0.41421356;
  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
  ctx.lineWidth = bevLW;
  ctx.beginPath();
  ctx.moveTo(tx1 - bBevInset, ty0 + bBevCh);
  ctx.lineTo(tx1 - bBevInset, ty1 - bBevCh);
  ctx.lineTo(tx1 - bBevCh, ty1 - bBevInset);
  ctx.lineTo(tx0 + bBevCh, ty1 - bBevInset);
  ctx.stroke();

  // 4. Flanking twin vertical antique-bronze ceremonial groove flutes (accentMid@0.22 over wallShadowInk).
  const fluteLW = Math.max(0.45, 1.0 * scale);
  const fluteInsetX = bBevInset + (bevLW + fluteLW) * 0.5 + Math.max(0.24, size * 0.022);
  const fluteL = tx0 + fluteInsetX;
  const fluteR = tx1 - fluteInsetX;
  const fluteYPad = Math.max(
    ch,
    bBevInset + (bevLW + fluteLW) * 0.5 + 0.24,
    bBevInset + bBevCh + ((bevLW + fluteLW) * 0.5 + 0.26) * Math.SQRT2 - fluteInsetX,
  );
  const fluteSpanY = tabH - fluteYPad * 2;
  const fluteY0 = ty0 + fluteYPad;
  const fluteY1 = ty1 - fluteYPad;
  if (fluteSpanY > 0.4) {
    ctx.strokeStyle = withAlpha(p.accentMid, 0.22);
    ctx.lineWidth = fluteLW;
    ctx.beginPath();
    ctx.moveTo(fluteL, fluteY0);
    ctx.lineTo(fluteL, fluteY1);
    ctx.moveTo(fluteR, fluteY0);
    ctx.lineTo(fluteR, fluteY1);
    ctx.stroke();
  }

  // 5. Centered carved twin-column ceremonial seal inscription register (strictly gated at size >= 16).
  if (size >= 16) {
    const gridLW = Math.max(0.42, 0.85 * scale);
    const gridPadX = (fluteLW + gridLW) * 0.5 + Math.max(0.28, size * 0.032);
    const gridPadY = bBevInset + (bevLW + gridLW) * 0.5 + Math.max(0.28, size * 0.03);
    const gridW = tabW - (fluteInsetX + gridPadX) * 2;
    const gridH = tabH - gridPadY * 2;
    const gX0 = fluteL + gridPadX;
    const gX1 = fluteR - gridPadX;
    const gY0 = ty0 + gridPadY;
    const gY1 = ty1 - gridPadY;
    if (gridW > 1.2 && gridH > 1.2) {
      const gHeadY = gY0 + gridH * 0.34;
      ctx.strokeStyle = withAlpha(p.accentDark, 0.4);
      ctx.lineWidth = gridLW;
      ctx.beginPath();
      traceRectPath(ctx, gX0, gY0, gridW, gridH);
      ctx.moveTo(cx, gY0);
      ctx.lineTo(cx, gY1);
      ctx.moveTo(gX0, gHeadY);
      ctx.lineTo(gX1, gHeadY);
      ctx.stroke();

      // Twin carved vertical seal inscription column ticks inside the lower bays (size >= 24).
      if (size >= 24) {
        const colLW = Math.max(0.42, 0.78 * scale);
        const colL = (gX0 + cx) * 0.5;
        const colR = (cx + gX1) * 0.5;
        const colPadY = (gridLW + colLW) * 0.5 + Math.max(0.32, size * 0.025);
        const colY0 = gHeadY + colPadY;
        const colY1 = gY1 - colPadY;
        const colSpanY = gridH * 0.66 - colPadY * 2;
        if (colSpanY > 0.4) {
          ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
          ctx.lineWidth = colLW;
          ctx.beginPath();
          ctx.moveTo(colL, colY0);
          ctx.lineTo(colL, colY1);
          ctx.moveTo(colR, colY0);
          ctx.lineTo(colR, colY1);
          ctx.stroke();
        }
      }
    }
  }
  } finally {
    ctx.lineCap = prevLineCap;
    ctx.lineJoin = prevLineJoin;
    ctx.lineWidth = prevLineWidth;
    ctx.strokeStyle = prevStrokeStyle;
    ctx.fillStyle = prevFillStyle;
  }
}

/**
 * 3F · 镇碑古庭 (Warden's Seal Court — Mid Boss Floor):
 * - Rooms (`corridorAxis === 'none'`): Solemn concentric basalt-umber seal-grid flagstones with
 *   restrained checkerboard bronze corner brackets, sparse parity-gated (~26%, zero cardinal adjacency)
 *   recessed antique-bronze seal-plinth & carved ceremonial seal-tablet architectural anchors,
 *   deterministic stepped Eastern seal-stamp cartouche borders, ancient incised center seal glyphs /
 *   collared antique-bronze boss studs, weathered outer-margin basalt hairline cracks, and quiet
 *   patina flecks (keeping warm accents strictly <= 10% and worst-case luminance L <= 0.022).
 * - Corridors (`horizontal` | `vertical`): Ceremonial bronze processional causeway with flanking
 *   recessed channels (with staggered curbstone cross-joints and quiet patina flecks), continuous
 *   bronze-bordered rails and double-grooved central ritual track, three deterministic per-tile
 *   causeway variants (staggered twin basalt slabs + inset bronze corner brackets, 3-course ashlar
 *   plinth + chiseled shoulder bevels, and recessed stepped bronze seal-cartouche collar + corner
 *   ticks + central seal stud), plus restrained orthogonal hairline basalt micro-cracks.
 */
function drawSealCourtFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  corridorAxis: CorridorAxis = 'none',
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_3, 'floor:f3:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  if (corridorAxis === 'horizontal' || corridorAxis === 'vertical') {
    drawSealCourtCorridor(ctx, theme, gridX, gridY, x, y, size, scale, mortarW, corridorAxis === 'horizontal');
    return;
  }

  const gxInt = Math.floor(gridX);
  const gyInt = Math.floor(gridY);
  const checker = (gxInt + gyInt) & 1;
  const qx = ((gxInt % 2) + 2) % 2;
  const qy = ((gyInt % 2) + 2) % 2;
  const bx = Math.floor(gxInt / 2);
  const by = Math.floor(gyInt / 2);
  const blockBias = (((bx + by) % 2) + 2) % 2;

  // Sparse parity-gated recessed antique-bronze room anchor (~26%, zero cardinal adjacency),
  // derived from an independent zero-allocation hash so plain-stone nextTileRng() streams stay untouched.
  let plinthVariant: -1 | 0 | 1 = -1;
  if (checker === 0) {
    let plinthHash =
      (hashGridSeed(SEED_PREFIX_SEAL_COURT_PLINTH, 'floor:f3:plinth:', gridX, gridY) + 0x6d2b79f5) >>> 0;
    plinthHash = Math.imul(plinthHash ^ (plinthHash >>> 15), 1 | plinthHash);
    plinthHash = (plinthHash + Math.imul(plinthHash ^ (plinthHash >>> 7), 61 | plinthHash)) ^ plinthHash;
    plinthHash = (plinthHash ^ (plinthHash >>> 14)) >>> 0;
    if ((plinthHash & 0xff) < 136) {
      plinthVariant = ((plinthHash >>> 8) & 1) === 0 ? 0 : 1;
    }
  }

  // Keep pickWashAlpha() in its exact RNG slot so plain-tile nextTileRng() streams remain invariant.
  const rawOddWash = checker === 0 ? 0.34 : pickWashAlpha();
  const cartoucheRoll = nextTileRng();
  const cartoucheVariant = nextTileRng();
  const centerMotifRoll = nextTileRng();
  const centerGlyphVariant = nextTileRng();
  const crackRoll = nextTileRng();
  const crackEdge = Math.floor(nextTileRng() * 4);
  const crackPosRatio = 0.3 + nextTileRng() * 0.4;
  const crackDir = nextTileRng() < 0.5 ? -1 : 1;
  const patinaRoll = nextTileRng();

  // Monumental 2x2 Imperial Seal-Court raised vs recessed slab wash (solid floorWash L = 0.01129 <= 0.015,
  // 0 extra rgba tokens while eliminating obsolete 0.34/0.14 room-only wash keys).
  if (blockBias === 0) {
    ctx.fillStyle = p.floorWash;
    ctx.fillRect(x, y, size, size);
  } else {
    const recessedWash = checker === 0 || rawOddWash > 0 ? 0.54 : 0.38;
    ctx.fillStyle = withAlpha(p.floorWash, recessedWash);
    ctx.fillRect(x, y, size, size);
  }

  // Concentric recessed ceremonial seal square.
  const inset = size * 0.16;
  const innerX = x + inset;
  const innerY = y + inset;
  const innerS = size - inset * 2;
  ctx.fillStyle = checker === 1 ? p.floorWash : withAlpha(p.floorWash, 0.54);
  ctx.fillRect(innerX, innerY, innerS, innerS);

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // Dual-tone 2x2 Imperial Sandstone Dais (blockBias === 0) vs Oxidized-Verdigris Seal-Well
  // (blockBias === 1), rendered via pure butt-capped strokes (0 extra fillRects, 0 path fills,
  // 0 extra rgba tokens, strict [x, x+size] x [y, y+size] bounds, 0 .xx5 centipixel ties).
  if (size >= 24) {
    const h0 = x + size * 0.186;
    const h1 = x + size * 0.814;
    if (blockBias === 0) {
      const slabX0 = qx === 0 ? x + size * 0.112 : x;
      const slabX1 = qx === 0 ? x + size : x + size * 0.888;
      const slabMidY = y + size * (qy === 0 ? 0.556 : 0.444);
      ctx.strokeStyle = SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab;
      ctx.lineWidth = size * 0.888;
      ctx.beginPath();
      ctx.moveTo(slabX0, slabMidY);
      ctx.lineTo(slabX1, slabMidY);
      ctx.stroke();

      const colLo = size * 0.212;
      const colHi = size * 0.788;
      const colV0 = y + size * 0.238;
      const colV1 = y + size * 0.762;
      ctx.strokeStyle = SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay;
      ctx.lineWidth = size * 0.052;
      ctx.beginPath();
      ctx.moveTo(h0, y + colLo);
      ctx.lineTo(h1, y + colLo);
      ctx.moveTo(h0, y + colHi);
      ctx.lineTo(h1, y + colHi);
      ctx.moveTo(x + colLo, colV0);
      ctx.lineTo(x + colLo, colV1);
      ctx.moveTo(x + colHi, colV0);
      ctx.lineTo(x + colHi, colV1);
      ctx.stroke();
    } else {
      ctx.strokeStyle = p.abyssBg;
      ctx.lineWidth = size;
      ctx.beginPath();
      ctx.moveTo(x, y + size * 0.5);
      ctx.lineTo(x + size, y + size * 0.5);
      ctx.stroke();

      const ringLo = size * 0.242;
      const ringHi = size * 0.758;
      const ringV0 = y + size * 0.298;
      const ringV1 = y + size * 0.702;
      ctx.strokeStyle = SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay;
      ctx.lineWidth = size * 0.112;
      ctx.beginPath();
      ctx.moveTo(h0, y + ringLo);
      ctx.lineTo(h1, y + ringLo);
      ctx.moveTo(h0, y + ringHi);
      ctx.lineTo(h1, y + ringHi);
      ctx.moveTo(x + ringLo, ringV0);
      ctx.lineTo(x + ringLo, ringV1);
      ctx.moveTo(x + ringHi, ringV0);
      ctx.lineTo(x + ringHi, ringV1);
      ctx.stroke();

      const rimY = qy === 0 ? y + size * 0.924 : y + size * 0.076;
      const rimX = qx === 0 ? x + size * 0.924 : x + size * 0.076;
      ctx.strokeStyle = p.floorWash;
      ctx.lineWidth = size * 0.072;
      ctx.beginPath();
      ctx.moveTo(x, rimY);
      ctx.lineTo(x + size, rimY);
      ctx.moveTo(rimX, y);
      ctx.lineTo(rimX, y + size);
      ctx.stroke();
    }
  }

  const roomMortarW = Math.min(mortarW, inset * 2);
  const halfMortar = roomMortarW * 0.5;
  const bracketLW = Math.min(Math.max(0.85, 1.0 * scale), inset * 2);

  // Subtle charred basalt-umber inner bevel inside plain concentric seal frames (replaced by recessed well on active anchors).
  if (plinthVariant === -1 || size < 12) {
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
    ctx.lineWidth = Math.min(Math.max(0.75, 0.85 * scale), inset * 2);
    drawSlabBevel(ctx, innerX, innerY, innerS, innerS, roomMortarW * 0.8);
  }

  // Clean outer border mortar + concentric square groove (no cluttered diagonal X seams).
  ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
  ctx.lineWidth = roomMortarW;
  ctx.beginPath();
  ctx.moveTo(x, y + halfMortar);
  ctx.lineTo(x + size, y + halfMortar);
  ctx.moveTo(x + halfMortar, y);
  ctx.lineTo(x + halfMortar, y + size);
  traceRectPath(ctx, innerX, innerY, innerS, innerS);
  ctx.stroke();

  // Monumental 2x2 Imperial Seal-Court outer slab recessed step groove + NW parchment-bronze chamfer bevel
  // (size >= 24, strictly orthogonal inside outer margin [0.042..0.11] & [0.89..0.958], strictly clear of
  // perimeter mortar, inner square inset=0.16, and plinth anchors; zero .xx5 centipixel drift across 48..64px).
  if (size >= 24) {
    const slabLW = size * 0.022;
    const nwOff = size * 0.062;
    const nwGrooveOff = size * 0.098;
    const seGrooveOff = size * 0.938;
    const nwBevelEnd = size * 0.946;

    ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
    ctx.lineWidth = slabLW;
    ctx.beginPath();
    if (qy === 0) {
      if (qx === 0) {
        ctx.moveTo(x + size, y + nwGrooveOff);
        ctx.lineTo(x + nwGrooveOff, y + nwGrooveOff);
        ctx.lineTo(x + nwGrooveOff, y + size);
      } else {
        ctx.moveTo(x, y + nwGrooveOff);
        ctx.lineTo(x + seGrooveOff, y + nwGrooveOff);
        ctx.lineTo(x + seGrooveOff, y + size);
      }
    } else if (qx === 0) {
      ctx.moveTo(x + nwGrooveOff, y);
      ctx.lineTo(x + nwGrooveOff, y + seGrooveOff);
      ctx.lineTo(x + size, y + seGrooveOff);
    } else {
      ctx.moveTo(x, y + seGrooveOff);
      ctx.lineTo(x + seGrooveOff, y + seGrooveOff);
      ctx.lineTo(x + seGrooveOff, y);
    }
    ctx.stroke();

    if (qx === 0 || qy === 0) {
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.12);
      ctx.lineWidth = slabLW;
      ctx.beginPath();
      if (qy === 0 && qx === 0) {
        ctx.moveTo(x + size, y + nwOff);
        ctx.lineTo(x + nwOff, y + nwOff);
        ctx.lineTo(x + nwOff, y + size);
      } else if (qy === 0) {
        ctx.moveTo(x, y + nwOff);
        ctx.lineTo(x + nwBevelEnd, y + nwOff);
      } else {
        ctx.moveTo(x + nwOff, y);
        ctx.lineTo(x + nwOff, y + nwBevelEnd);
      }
      ctx.stroke();
    }
  }

  // Raised sandstone dais (blockBias === 0) tightens ritual corner bracket alpha to 0.12 so
  // sandstoneSlab + plinthBracket stays L = 0.02469 < L(wallCap) = 0.04277 with >= 4.5:1 AA+CVD
  // across all 19 FGs ([WORLD-AUD-55.3]), while recessed abyssBg wells (blockBias === 1) keep 0.26.
  const ritualBracketAlpha = blockBias === 0 ? 0.12 : 0.26;

  if (plinthVariant !== -1) {
    // Restrained antique bronze ritual corner brackets on alternating checkerboard ceremony stones.
    const tick = size * 0.1;
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, ritualBracketAlpha);
    ctx.lineWidth = bracketLW;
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

    if (size >= 12) {
      drawSealCourtPlinthAnchor(ctx, p, x, y, size, scale, roomMortarW, plinthVariant);
    }
    return;
  }

  // 1. Stepped Eastern seal-stamp cartouche frame variation (~42% of room stones, strictly axis-aligned).
  if (size >= 12 && cartoucheRoll < 0.42) {
    const framePad = innerS * 0.115;
    const cX0 = innerX + framePad;
    const cY0 = innerY + framePad;
    const cX1 = innerX + innerS - framePad;
    const cY1 = innerY + innerS - framePad;
    const endPad = innerS * 0.135;
    const step = innerS * 0.085;
    const notch = innerS * 0.055;
    const n0 = size * 0.4;
    const n1 = size * 0.6;
    const bevelOff = Math.min(Math.max(0.55, 0.75 * scale), framePad * 0.45);

    for (let pass = 0; pass < 2; pass += 1) {
      const off = pass === 0 ? bevelOff : 0;
      ctx.strokeStyle = pass === 0 ? withAlpha(p.wallTrimSubtle, 0.32) : withAlpha(p.crackInk, 0.54);
      ctx.lineWidth = pass === 0 ? Math.max(0.7, 0.8 * scale) : Math.max(0.8, 0.95 * scale);
      ctx.beginPath();
      if (cartoucheVariant < 0.36) {
        // Horizontal stepped key-notch seal brackets along top & bottom of innerS.
        const sx0 = innerX + endPad + off;
        const sx1 = innerX + innerS - endPad + off;
        const nyTop = cY0 + off;
        const nyBot = cY1 + off;
        ctx.moveTo(sx0, nyTop + step);
        ctx.lineTo(sx0, nyTop);
        ctx.lineTo(x + n0 + off, nyTop);
        ctx.lineTo(x + n0 + off, nyTop + notch);
        ctx.lineTo(x + n1 + off, nyTop + notch);
        ctx.lineTo(x + n1 + off, nyTop);
        ctx.lineTo(sx1, nyTop);
        ctx.lineTo(sx1, nyTop + step);

        ctx.moveTo(sx0, nyBot - step);
        ctx.lineTo(sx0, nyBot);
        ctx.lineTo(x + n0 + off, nyBot);
        ctx.lineTo(x + n0 + off, nyBot - notch);
        ctx.lineTo(x + n1 + off, nyBot - notch);
        ctx.lineTo(x + n1 + off, nyBot);
        ctx.lineTo(sx1, nyBot);
        ctx.lineTo(sx1, nyBot - step);
      } else if (cartoucheVariant < 0.72) {
        // Vertical stepped key-notch seal brackets along left & right of innerS.
        const sy0 = innerY + endPad + off;
        const sy1 = innerY + innerS - endPad + off;
        const nxLeft = cX0 + off;
        const nxRight = cX1 + off;
        ctx.moveTo(nxLeft + step, sy0);
        ctx.lineTo(nxLeft, sy0);
        ctx.lineTo(nxLeft, y + n0 + off);
        ctx.lineTo(nxLeft + notch, y + n0 + off);
        ctx.lineTo(nxLeft + notch, y + n1 + off);
        ctx.lineTo(nxLeft, y + n1 + off);
        ctx.lineTo(nxLeft, sy1);
        ctx.lineTo(nxLeft + step, sy1);

        ctx.moveTo(nxRight - step, sy0);
        ctx.lineTo(nxRight, sy0);
        ctx.lineTo(nxRight, y + n0 + off);
        ctx.lineTo(nxRight - notch, y + n0 + off);
        ctx.lineTo(nxRight - notch, y + n1 + off);
        ctx.lineTo(nxRight, y + n1 + off);
        ctx.lineTo(nxRight, sy1);
        ctx.lineTo(nxRight - step, sy1);
      } else {
        // Full indented-corner orthogonal Eastern seal cartouche frame.
        const lx = cX0 + off;
        const rx = cX1 + off;
        const ty = cY0 + off;
        const by = cY1 + off;
        ctx.moveTo(lx + step, ty);
        ctx.lineTo(rx - step, ty);
        ctx.lineTo(rx - step, ty + step);
        ctx.lineTo(rx, ty + step);
        ctx.lineTo(rx, by - step);
        ctx.lineTo(rx - step, by - step);
        ctx.lineTo(rx - step, by);
        ctx.lineTo(lx + step, by);
        ctx.lineTo(lx + step, by - step);
        ctx.lineTo(lx, by - step);
        ctx.lineTo(lx, ty + step);
        ctx.lineTo(lx + step, ty + step);
        ctx.closePath();
      }
      ctx.stroke();
    }
  }

  // Restrained antique bronze ritual corner brackets on alternating checkerboard ceremony stones only.
  if (checker === 0) {
    const tick = size * 0.1;
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, ritualBracketAlpha);
    ctx.lineWidth = bracketLW;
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

  // 2. Deterministic ancient seal-glyph (~26%) / collared antique-bronze boss stud (~28%) / calm stone (~46%).
  if (size >= 16) {
    const cx = x + size * 0.5;
    const cy = y + size * 0.5;
    if (centerMotifRoll < 0.26) {
      // Crisp symmetric incised mini seal-mark strictly inside [0.34..0.66].
      const r = size * 0.105;
      const gOff = Math.min(Math.max(0.5, 0.7 * scale), size * 0.018);
      for (let pass = 0; pass < 2; pass += 1) {
        const off = pass === 0 ? gOff : 0;
        ctx.strokeStyle = pass === 0 ? withAlpha(p.wallTrimSubtle, 0.3) : withAlpha(p.crackInk, 0.56);
        ctx.lineWidth = pass === 0 ? Math.max(0.7, 0.8 * scale) : Math.max(0.8, 0.95 * scale);
        ctx.beginPath();
        if (centerGlyphVariant < 0.36) {
          // Warden ceremonial cross-bar seal mark.
          ctx.moveTo(cx + off, cy - r + off);
          ctx.lineTo(cx + off, cy + r + off);
          ctx.moveTo(cx - r + off, cy + off);
          ctx.lineTo(cx + r + off, cy + off);
          ctx.moveTo(cx - r * 0.55 + off, cy - r + off);
          ctx.lineTo(cx + r * 0.55 + off, cy - r + off);
          ctx.moveTo(cx - r * 0.55 + off, cy + r + off);
          ctx.lineTo(cx + r * 0.55 + off, cy + r + off);
        } else if (centerGlyphVariant < 0.7) {
          // Twin-pillar gate seal mark.
          const barY = r * 0.65;
          const colX = r * 0.55;
          ctx.moveTo(cx - r + off, cy - barY + off);
          ctx.lineTo(cx + r + off, cy - barY + off);
          ctx.moveTo(cx - r + off, cy + barY + off);
          ctx.lineTo(cx + r + off, cy + barY + off);
          ctx.moveTo(cx - colX + off, cy - barY + off);
          ctx.lineTo(cx - colX + off, cy + barY + off);
          ctx.moveTo(cx + colX + off, cy - barY + off);
          ctx.lineTo(cx + colX + off, cy + barY + off);
        } else {
          // Nested opposing clamp seal mark around a central horizontal bar.
          const clampY = r * 0.85;
          const legY = r * 0.35;
          ctx.moveTo(cx - r * 0.55 + off, cy + off);
          ctx.lineTo(cx + r * 0.55 + off, cy + off);
          ctx.moveTo(cx - r + off, cy - legY + off);
          ctx.lineTo(cx - r + off, cy - clampY + off);
          ctx.lineTo(cx + r + off, cy - clampY + off);
          ctx.lineTo(cx + r + off, cy - legY + off);
          ctx.moveTo(cx - r + off, cy + legY + off);
          ctx.lineTo(cx - r + off, cy + clampY + off);
          ctx.lineTo(cx + r + off, cy + clampY + off);
          ctx.lineTo(cx + r + off, cy + legY + off);
        }
        ctx.stroke();
      }
    } else if (centerMotifRoll < 0.54) {
      // Antique bronze boss pin set inside a recessed basalt collar.
      const pinR = Math.max(1.1, size * 0.036);
      const collarR = pinR + Math.max(1.0, size * 0.032);
      ctx.fillStyle = withAlpha(p.crackInk, 0.52);
      ctx.fillRect(cx - collarR, cy - collarR, collarR * 2, collarR * 2);

      ctx.strokeStyle = withAlpha(p.crackInk, 0.52);
      ctx.lineWidth = Math.max(0.75, 0.85 * scale);
      ctx.beginPath();
      ctx.moveTo(cx - collarR, cy - collarR);
      ctx.lineTo(cx + collarR, cy - collarR);
      ctx.lineTo(cx + collarR, cy + collarR);
      ctx.lineTo(cx - collarR, cy + collarR);
      ctx.closePath();
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.3);
      ctx.lineWidth = Math.max(0.7, 0.8 * scale);
      ctx.beginPath();
      ctx.moveTo(cx - collarR, cy + collarR);
      ctx.lineTo(cx + collarR, cy + collarR);
      ctx.lineTo(cx + collarR, cy - collarR);
      ctx.stroke();

      ctx.fillStyle = withAlpha(p.accentMid, 0.32);
      ctx.fillRect(cx - pinR, cy - pinR, pinR * 2, pinR * 2);
    }
  }

  // 3a. Quiet weathered basalt hairline fracture along one outer margin seam (~20%),
  //     strictly avoiding (0, 0) and tile corners so no diagonal X look ever appears.
  if (size >= 12 && crackRoll < 0.2) {
    const startIn = halfMortar;
    const endIn = inset - halfMortar;
    if (endIn > startIn + 0.4) {
      const midIn = (startIn + endIn) * 0.5;
      const pos = size * crackPosRatio;
      const kinkA = crackDir * size * 0.032;
      const kinkB = crackDir * size * 0.014;
      const lipOff = Math.min(Math.max(0.5, 0.65 * scale), size * 0.02);

      let p0x = 0;
      let p0y = 0;
      let p1x = 0;
      let p1y = 0;
      let p2x = 0;
      let p2y = 0;
      let lipX = 0;
      let lipY = 0;

      if (crackEdge === 0) {
        p0x = x + pos;
        p0y = y + startIn;
        p1x = x + pos + kinkA;
        p1y = y + midIn;
        p2x = x + pos + kinkB;
        p2y = y + endIn;
        lipX = lipOff;
      } else if (crackEdge === 1) {
        p0x = x + pos;
        p0y = y + size - startIn;
        p1x = x + pos + kinkA;
        p1y = y + size - midIn;
        p2x = x + pos + kinkB;
        p2y = y + size - endIn;
        lipX = lipOff;
      } else if (crackEdge === 2) {
        p0x = x + startIn;
        p0y = y + pos;
        p1x = x + midIn;
        p1y = y + pos + kinkA;
        p2x = x + endIn;
        p2y = y + pos + kinkB;
        lipY = lipOff;
      } else {
        p0x = x + size - startIn;
        p0y = y + pos;
        p1x = x + size - midIn;
        p1y = y + pos + kinkA;
        p2x = x + size - endIn;
        p2y = y + pos + kinkB;
        lipY = lipOff;
      }

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.22);
      ctx.lineWidth = Math.max(0.7, 0.8 * scale);
      ctx.beginPath();
      ctx.moveTo(p0x + lipX, p0y + lipY);
      ctx.lineTo(p1x + lipX, p1y + lipY);
      ctx.lineTo(p2x + lipX, p2y + lipY);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.crackInk, 0.54);
      ctx.lineWidth = Math.max(0.8, 0.95 * scale);
      ctx.beginPath();
      ctx.moveTo(p0x, p0y);
      ctx.lineTo(p1x, p1y);
      ctx.lineTo(p2x, p2y);
      ctx.stroke();
    }
  }

  // 3b. Quiet muted antique-patina / temple-dust flecks tucked along the concentric mortar groove (~26%).
  if (size >= 12 && patinaRoll < 0.26) {
    const patinaEdge = Math.floor(nextTileRng() * 4);
    const anchorT = 0.24 + nextTileRng() * 0.52;
    const fleckCount = 2 + (nextTileRng() < 0.5 ? 1 : 0);
    const edgeHoriz = patinaEdge < 2;
    const anchorX = edgeHoriz
      ? innerX + innerS * anchorT
      : patinaEdge === 2
        ? innerX
        : innerX + innerS;
    const anchorY = edgeHoriz
      ? patinaEdge === 0
        ? innerY
        : innerY + innerS
      : innerY + innerS * anchorT;

    for (let i = 0; i < fleckCount; i += 1) {
      const alongJitter = (nextTileRng() - 0.5) * size * 0.1;
      const crossJitter = (nextTileRng() - 0.5) * size * 0.025;
      const fx = edgeHoriz
        ? clampCoord(anchorX + alongJitter, innerX + innerS * 0.18, innerX + innerS * 0.82)
        : clampCoord(anchorX + crossJitter, x + halfMortar, x + size - halfMortar);
      const fy = edgeHoriz
        ? clampCoord(anchorY + crossJitter, y + halfMortar, y + size - halfMortar)
        : clampCoord(anchorY + alongJitter, innerY + innerS * 0.18, innerY + innerS * 0.82);
      const majorR = Math.max(0.75, size * (0.018 + nextTileRng() * 0.015));
      const minorR = Math.max(0.55, size * (0.012 + nextTileRng() * 0.011));
      const isHighlight = i === fleckCount - 1;
      const rx = (edgeHoriz ? majorR : minorR) * (isHighlight ? 0.78 : 1);
      const ry = (edgeHoriz ? minorR : majorR) * (isHighlight ? 0.78 : 1);
      ctx.fillStyle = isHighlight ? withAlpha(p.accentMid, 0.05) : withAlpha(p.accentDark, 0.09);
      fillLocalEllipse(ctx, fx, fy, rx, ry);
    }
  }
}

function drawAqueductCurbWeepSlot(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  x: number,
  y: number,
  size: number,
  scale: number,
  horiz: boolean,
  side: 0 | 1,
  curbPos: number,
  sideJoint: number,
  corrMortarW: number,
  axisT: number,
): void {
  const weepW = Math.max(2.0, size * 0.085);
  const weepD = Math.max(1.1, size * 0.052);
  const halfW = weepW * 0.5;
  const jointClear = corrMortarW * 0.5 + halfW + size * 0.045;
  const minAxis = sideJoint < size * 0.5 ? Math.max(sideJoint + jointClear, size * 0.26 + halfW) : size * 0.26 + halfW;
  const maxAxis = sideJoint < size * 0.5 ? size * 0.74 - halfW : Math.min(sideJoint - jointClear, size * 0.74 - halfW);
  if (maxAxis < minAxis) {
    return;
  }

  const centerAxis = minAxis + axisT * (maxAxis - minAxis);
  const notchStart = centerAxis - halfW;
  const notchCross = side === 0 ? curbPos - weepD : curbPos;

  ctx.fillStyle = withAlpha(p.abyssBg, 0.82);
  if (horiz) {
    ctx.fillRect(x + notchStart, y + notchCross, weepW, weepD);
  } else {
    ctx.fillRect(x + notchCross, y + notchStart, weepD, weepW);
  }

  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.05);
  ctx.lineWidth = Math.max(0.6, 0.75 * scale);
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x + notchStart, y + notchCross);
    ctx.lineTo(x + notchStart, y + notchCross + weepD);
    ctx.moveTo(x + notchStart + weepW, y + notchCross);
    ctx.lineTo(x + notchStart + weepW, y + notchCross + weepD);
  } else {
    ctx.moveTo(x + notchCross, y + notchStart);
    ctx.lineTo(x + notchCross + weepD, y + notchStart);
    ctx.moveTo(x + notchCross, y + notchStart + weepW);
    ctx.lineTo(x + notchCross + weepD, y + notchStart + weepW);
  }
  ctx.stroke();
}

/**
 * 4F · 蚀渊暗渠 corridor sluice (`aqueduct_grate` with `corridorAxis !== 'none'`):
 * Continuous calm wet-slate flanking catwalks (0..0.28 & 0.72..1.0) bordering a deeply recessed
 * central subterranean aqueduct culvert trough (0.28..0.72), varied deterministically per tile
 * across three orthogonal layers (gated at `size >= 16`):
 * - Layer A (center channel): 3-bar transverse iron drainage grates, staggered stone weir-baffles
 *   with calm water specular shimmer, or twin stepped drainage sluice collar plates with center gap.
 * - Layer B (flanking curb stonework): staggered transverse catwalk slab seams & drainage weep-slots.
 * - Layer C (weathering): restrained verdigris mineral seepage streaks & flanking-curb hairline cracks.
 * Outer catwalk margins stay dark & uncluttered so 4F `drawCorrodeTideOverlay` reads cleanly.
 */
function drawAqueductCorridor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  scale: number,
  mortarW: number,
  horiz: boolean,
): void {
  const p = theme.palette;
  const corrMortarW = Math.min(mortarW, size * 0.28);
  const halfMortar = corrMortarW * 0.5;
  const curb0 = size * 0.28;
  const curb1 = size * 0.72;
  const troughSpan = curb1 - curb0;
  const outerSpan = size - curb1;

  // Independent zero-allocation per-tile deterministic hash over (gridX, gridY, horiz).
  let corrSeed = hashGridSeed(SEED_PREFIX_AQUEDUCT_CORRIDOR, 'floor:f4:corridor:', gridX, gridY);
  if (!horiz) {
    corrSeed = Math.imul(corrSeed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  }
  seedTileRng(corrSeed);

  // Draw all per-tile RNG rolls upfront so feature selection is strictly invariant across tile sizes.
  const wash0A = pickWashAlpha();
  const wash0B = pickWashAlpha();
  const wash1A = pickWashAlpha();
  const wash1B = pickWashAlpha();
  const jointFlip = nextTileRng() < 0.5;
  const jointLowRatio = 0.2 + nextTileRng() * 0.24;
  const jointHighRatio = 0.56 + nextTileRng() * 0.24;
  const centerRoll = nextTileRng();
  const weirFlip = nextTileRng() < 0.5;
  const weirShimmerT = nextTileRng();
  const weepRoll = nextTileRng();
  const weepSideFlip = nextTileRng() < 0.5;
  const weepAxisT0 = nextTileRng();
  const weepAxisT1 = nextTileRng();
  const seepRoll = nextTileRng();
  const seepSide = nextTileRng() < 0.5 ? 0 : 1;
  const seepAxisRatio = 0.24 + nextTileRng() * 0.52;
  const seepSizeT = nextTileRng();
  const seepTrailDir = nextTileRng() < 0.5 ? -1 : 1;
  const crackRoll = nextTileRng();
  const crackSideRoll = nextTileRng() < 0.5 ? 0 : 1;
  const crackAxisT = nextTileRng();
  const crackStepDir = nextTileRng() < 0.5 ? -1 : 1;

  const jointA = size * (jointFlip ? jointHighRatio : jointLowRatio);
  const jointB = size * (jointFlip ? jointLowRatio : jointHighRatio);
  const centerVariant: 0 | 1 | 2 = centerRoll < 0.36 ? 0 : centerRoll < 0.7 ? 1 : 2;

  // 1. Continuous wet-slate flanking catwalks (0..0.28 & 0.72..1.0) with single-layer dark wash
  //    (strictly <= L(floorWash) <= 0.022 so 4F corrodeTide overlays separate crisply).
  if (wash0A > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash0A);
    if (horiz) {
      ctx.fillRect(x, y, jointA, curb0);
    } else {
      ctx.fillRect(x, y, curb0, jointA);
    }
  }
  if (wash0B > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash0B);
    if (horiz) {
      ctx.fillRect(x + jointA, y, size - jointA, curb0);
    } else {
      ctx.fillRect(x, y + jointA, curb0, size - jointA);
    }
  }
  if (wash1A > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash1A);
    if (horiz) {
      ctx.fillRect(x, y + curb1, jointB, outerSpan);
    } else {
      ctx.fillRect(x + curb1, y, outerSpan, jointB);
    }
  }
  if (wash1B > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash1B);
    if (horiz) {
      ctx.fillRect(x + jointB, y + curb1, size - jointB, outerSpan);
    } else {
      ctx.fillRect(x + curb1, y + jointB, outerSpan, size - jointB);
    }
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 1b. Deep sunken storm-drain flanking gutters [0..0.276] & [0.724..1.0] + hairline tarnished
  //     sluice-brass shoulder guide fillets [0.204..0.220] & [0.780..0.796] (full 0..size,
  //     size >= 24, strictly butt-capped, clearing central trough, curb lips, weep-slots & cracks).
  if (size >= 24) {
    const gutter0 = size * 0.138;
    const gutter1 = size * 0.862;
    ctx.strokeStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate;
    ctx.lineWidth = size * 0.276;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + gutter0);
      ctx.lineTo(x + size, y + gutter0);
      ctx.moveTo(x, y + gutter1);
      ctx.lineTo(x + size, y + gutter1);
    } else {
      ctx.moveTo(x + gutter0, y);
      ctx.lineTo(x + gutter0, y + size);
      ctx.moveTo(x + gutter1, y);
      ctx.lineTo(x + gutter1, y + size);
    }
    ctx.stroke();

    const fillet0 = size * 0.212;
    const fillet1 = size * 0.788;
    ctx.strokeStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass;
    ctx.lineWidth = size * 0.016;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + fillet0);
      ctx.lineTo(x + size, y + fillet0);
      ctx.moveTo(x, y + fillet1);
      ctx.lineTo(x + size, y + fillet1);
    } else {
      ctx.moveTo(x + fillet0, y);
      ctx.lineTo(x + fillet0, y + size);
      ctx.moveTo(x + fillet1, y);
      ctx.lineTo(x + fillet1, y + size);
    }
    ctx.stroke();
  }

  // 2. Continuous deeply recessed central drainage culvert trough (0.28..0.72, full 0..size).
  ctx.fillStyle = withAlpha(p.crackInk, 0.62);
  if (horiz) {
    ctx.fillRect(x, y + curb0, size, troughSpan);
  } else {
    ctx.fillRect(x + curb0, y, troughSpan, size);
  }

  // 3. Raised damp-stone curb lips along both trough edges (0.28 & 0.72), clamped inside the
  //    [0.22..0.28] / [0.72..0.78] shoulder band so 4F calm tide ticks (0.08..0.22 / 0.78..0.92) stay clear.
  if (size >= 8) {
    const curbLineW = Math.max(0.8, 0.95 * scale);
    const glintLineW = Math.max(0.7, 0.85 * scale);
    const lipOff = Math.min(Math.max(0.8, 0.9 * scale), Math.max(0, size * 0.06 - curbLineW * 0.5));
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.07);
    ctx.lineWidth = curbLineW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + curb0 - lipOff);
      ctx.lineTo(x + size, y + curb0 - lipOff);
      ctx.moveTo(x, y + curb1 + lipOff);
      ctx.lineTo(x + size, y + curb1 + lipOff);
    } else {
      ctx.moveTo(x + curb0 - lipOff, y);
      ctx.lineTo(x + curb0 - lipOff, y + size);
      ctx.moveTo(x + curb1 + lipOff, y);
      ctx.lineTo(x + curb1 + lipOff, y + size);
    }
    ctx.stroke();

    const glintOff = Math.min(lipOff * 1.4, Math.max(0, size * 0.06 - glintLineW * 0.5));
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.02);
    ctx.lineWidth = glintLineW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + curb1 + glintOff);
      ctx.lineTo(x + size, y + curb1 + glintOff);
    } else {
      ctx.moveTo(x + curb1 + glintOff, y);
      ctx.lineTo(x + curb1 + glintOff, y + size);
    }
    ctx.stroke();
  }

  // 4. Layer A (size >= 16): Deterministic 3-variant center channel architecture inside [0.28..0.72].
  if (size >= 16 && troughSpan > 2) {
    if (centerVariant === 0) {
      // Variant 0: Recessed 3-bar transverse iron drainage grate rungs spanning strictly inside the trough.
      const barInset = Math.min(Math.max(0.8, 1.4 * scale), troughSpan * 0.14);
      const barStart = curb0 + barInset;
      const barEnd = curb1 - barInset;
      const bridgePad = size * 0.18;
      const bridgeSpan = size - bridgePad * 2;
      const barStep = bridgeSpan * 0.25;
      const shadowOff = 0.85 * scale;

      ctx.strokeStyle = withAlpha(p.abyssBg, 0.72);
      ctx.lineWidth = Math.max(1.0, 1.2 * scale);
      ctx.beginPath();
      for (let i = 1; i <= 3; i += 1) {
        const pos = bridgePad + barStep * i + shadowOff;
        if (horiz) {
          ctx.moveTo(x + pos, y + barStart);
          ctx.lineTo(x + pos, y + barEnd);
        } else {
          ctx.moveTo(x + barStart, y + pos);
          ctx.lineTo(x + barEnd, y + pos);
        }
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.36);
      ctx.lineWidth = Math.max(1.1, 1.35 * scale);
      ctx.beginPath();
      for (let i = 1; i <= 3; i += 1) {
        const pos = bridgePad + barStep * i;
        if (horiz) {
          ctx.moveTo(x + pos, y + barStart);
          ctx.lineTo(x + pos, y + barEnd);
        } else {
          ctx.moveTo(x + barStart, y + pos);
          ctx.lineTo(x + barEnd, y + pos);
        }
      }
      ctx.stroke();
    } else if (centerVariant === 1) {
      // Variant 1: Staggered opposing stone weir-baffle lips + restrained central calm water specular streak.
      const baffleThick = Math.max(1.8, size * 0.075);
      const edgeClear = Math.max(halfMortar + 0.45 * scale, 0.85 * scale);
      const baffleDepth = Math.max(1.6, troughSpan * 0.34 - edgeClear);
      const axis1 = size * (weirFlip ? 0.24 : 0.3);
      const axis2 = size * (weirFlip ? 0.68 : 0.62) - baffleThick;
      const cross1Start = curb0 + edgeClear;
      const cross2Start = curb1 - edgeClear - baffleDepth;

      ctx.fillStyle = p.floorBase;
      if (horiz) {
        ctx.fillRect(x + axis1, y + cross1Start, baffleThick, baffleDepth);
        ctx.fillRect(x + axis2, y + cross2Start, baffleThick, baffleDepth);
      } else {
        ctx.fillRect(x + cross1Start, y + axis1, baffleDepth, baffleThick);
        ctx.fillRect(x + cross2Start, y + axis2, baffleDepth, baffleThick);
      }
      ctx.fillStyle = withAlpha(p.floorWash, 0.42);
      if (horiz) {
        ctx.fillRect(x + axis1, y + cross1Start, baffleThick, baffleDepth);
        ctx.fillRect(x + axis2, y + cross2Start, baffleThick, baffleDepth);
      } else {
        ctx.fillRect(x + cross1Start, y + axis1, baffleDepth, baffleThick);
        ctx.fillRect(x + cross2Start, y + axis2, baffleDepth, baffleThick);
      }

      // Downstream shadow lip along each recessed stone weir-baffle.
      ctx.strokeStyle = withAlpha(p.abyssBg, 0.76);
      ctx.lineWidth = Math.max(0.8, 1.0 * scale);
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + axis1 + baffleThick, y + cross1Start);
        ctx.lineTo(x + axis1 + baffleThick, y + cross1Start + baffleDepth);
        ctx.lineTo(x + axis1, y + cross1Start + baffleDepth);
        ctx.moveTo(x + axis2, y + cross2Start);
        ctx.lineTo(x + axis2 + baffleThick, y + cross2Start);
        ctx.lineTo(x + axis2 + baffleThick, y + cross2Start + baffleDepth);
      } else {
        ctx.moveTo(x + cross1Start, y + axis1 + baffleThick);
        ctx.lineTo(x + cross1Start + baffleDepth, y + axis1 + baffleThick);
        ctx.lineTo(x + cross1Start + baffleDepth, y + axis1);
        ctx.moveTo(x + cross2Start, y + axis2);
        ctx.lineTo(x + cross2Start, y + axis2 + baffleThick);
        ctx.lineTo(x + cross2Start + baffleDepth, y + axis2 + baffleThick);
      }
      ctx.stroke();

      // Damp upstream stone bevel catchlight on each weir-baffle lip.
      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.26);
      ctx.lineWidth = Math.max(0.7, 0.85 * scale);
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + axis1, y + cross1Start);
        ctx.lineTo(x + axis1, y + cross1Start + baffleDepth);
        ctx.moveTo(x + axis2, y + cross2Start);
        ctx.lineTo(x + axis2, y + cross2Start + baffleDepth);
      } else {
        ctx.moveTo(x + cross1Start, y + axis1);
        ctx.lineTo(x + cross1Start + baffleDepth, y + axis1);
        ctx.moveTo(x + cross2Start, y + axis2);
        ctx.lineTo(x + cross2Start + baffleDepth, y + axis2);
      }
      ctx.stroke();

      // Restrained central calm water specular streak & opposite-side micro-glint (L <= 0.020),
      // keeping both strokes strictly disjoint and clear of both weir-baffle shadows for all size >= 24.
      const shimmerLW = Math.max(0.75, 0.95 * scale);
      const glintLW = Math.max(0.6, 0.75 * scale);
      const shimmerCross = size * (0.485 + weirShimmerT * 0.03);
      const glintDir = weirShimmerT < 0.5 ? 1 : -1;
      const glintSep = Math.max(size * 0.032, (shimmerLW + glintLW) * 0.5 + 0.18);
      const glintCross = shimmerCross + glintDir * glintSep;
      ctx.strokeStyle = withAlpha(p.accentMid, 0.18);
      ctx.lineWidth = shimmerLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + size * 0.18, y + shimmerCross);
        ctx.lineTo(x + size * 0.82, y + shimmerCross);
      } else {
        ctx.moveTo(x + shimmerCross, y + size * 0.18);
        ctx.lineTo(x + shimmerCross, y + size * 0.82);
      }
      ctx.stroke();

      if (size >= 24) {
        ctx.strokeStyle = withAlpha(p.accentBright, 0.12);
        ctx.lineWidth = glintLW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + size * 0.34, y + glintCross);
          ctx.lineTo(x + size * 0.64, y + glintCross);
        } else {
          ctx.moveTo(x + glintCross, y + size * 0.34);
          ctx.lineTo(x + glintCross, y + size * 0.64);
        }
        ctx.stroke();
      }
    } else {
      // Variant 2: Twin stepped drainage sluice collar plates framing a recessed open center gap,
      // inset strictly clear of [0, 0.14*size] / [0.86*size, size] doorway sill bands across [16..64]px.
      const outlineLW = Math.max(0.75, 0.95 * scale);
      const plateInset = Math.min(Math.max(0.85, 1.45 * scale), troughSpan * 0.14);
      const plateCross0 = curb0 + plateInset;
      const plateCrossSpan = troughSpan - plateInset * 2;
      const plate1Start = Math.max(size * 0.155, size * 0.145 + outlineLW * 0.5);
      const plateLen = size * 0.42 - plate1Start;
      const plate2Start = size * 0.58;
      const stepInset = Math.min(Math.max(0.85, size * 0.042), plateLen * 0.28, plateCrossSpan * 0.26);
      const innerLen = plateLen - stepInset * 2;
      const innerCrossSpan = plateCrossSpan - stepInset * 2;

      // Grounded dark wet-slate outer collar flanges (L <= 0.012).
      ctx.fillStyle = p.floorBase;
      if (horiz) {
        ctx.fillRect(x + plate1Start, y + plateCross0, plateLen, plateCrossSpan);
        ctx.fillRect(x + plate2Start, y + plateCross0, plateLen, plateCrossSpan);
      } else {
        ctx.fillRect(x + plateCross0, y + plate1Start, plateCrossSpan, plateLen);
        ctx.fillRect(x + plateCross0, y + plate2Start, plateCrossSpan, plateLen);
      }
      ctx.fillStyle = withAlpha(p.floorWash, 0.44);
      if (horiz) {
        ctx.fillRect(x + plate1Start, y + plateCross0, plateLen, plateCrossSpan);
        ctx.fillRect(x + plate2Start, y + plateCross0, plateLen, plateCrossSpan);
      } else {
        ctx.fillRect(x + plateCross0, y + plate1Start, plateCrossSpan, plateLen);
        ctx.fillRect(x + plateCross0, y + plate2Start, plateCrossSpan, plateLen);
      }

      // Recessed inner stepped sluice collar saddles.
      if (innerLen > 0.5 && innerCrossSpan > 0.5) {
        ctx.fillStyle = withAlpha(p.abyssBg, 0.48);
        if (horiz) {
          ctx.fillRect(x + plate1Start + stepInset, y + plateCross0 + stepInset, innerLen, innerCrossSpan);
          ctx.fillRect(x + plate2Start + stepInset, y + plateCross0 + stepInset, innerLen, innerCrossSpan);
        } else {
          ctx.fillRect(x + plateCross0 + stepInset, y + plate1Start + stepInset, innerCrossSpan, innerLen);
          ctx.fillRect(x + plateCross0 + stepInset, y + plate2Start + stepInset, innerCrossSpan, innerLen);
        }
      }

      // Crisp incised plate outlines around both stepped collar plates.
      ctx.strokeStyle = withAlpha(p.abyssBg, 0.76);
      ctx.lineWidth = outlineLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + plate1Start, y + plateCross0);
        ctx.lineTo(x + plate1Start + plateLen, y + plateCross0);
        ctx.lineTo(x + plate1Start + plateLen, y + plateCross0 + plateCrossSpan);
        ctx.lineTo(x + plate1Start, y + plateCross0 + plateCrossSpan);
        ctx.closePath();

        ctx.moveTo(x + plate2Start, y + plateCross0);
        ctx.lineTo(x + plate2Start + plateLen, y + plateCross0);
        ctx.lineTo(x + plate2Start + plateLen, y + plateCross0 + plateCrossSpan);
        ctx.lineTo(x + plate2Start, y + plateCross0 + plateCrossSpan);
        ctx.closePath();
      } else {
        ctx.moveTo(x + plateCross0, y + plate1Start);
        ctx.lineTo(x + plateCross0 + plateCrossSpan, y + plate1Start);
        ctx.lineTo(x + plateCross0 + plateCrossSpan, y + plate1Start + plateLen);
        ctx.lineTo(x + plateCross0, y + plate1Start + plateLen);
        ctx.closePath();

        ctx.moveTo(x + plateCross0, y + plate2Start);
        ctx.lineTo(x + plateCross0 + plateCrossSpan, y + plate2Start);
        ctx.lineTo(x + plateCross0 + plateCrossSpan, y + plate2Start + plateLen);
        ctx.lineTo(x + plateCross0, y + plate2Start + plateLen);
        ctx.closePath();
      }
      ctx.stroke();

      // Damp top-left metallic stone bevel strictly inside each collar plate.
      const bevPad = Math.max(0.6, 0.85 * scale);
      if (plateLen > bevPad * 2.4 && plateCrossSpan > bevPad * 2.4) {
        ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.16);
        ctx.lineWidth = Math.max(0.65, 0.85 * scale);
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + plate1Start + bevPad, y + plateCross0 + plateCrossSpan - bevPad);
          ctx.lineTo(x + plate1Start + bevPad, y + plateCross0 + bevPad);
          ctx.lineTo(x + plate1Start + plateLen - bevPad, y + plateCross0 + bevPad);

          ctx.moveTo(x + plate2Start + bevPad, y + plateCross0 + plateCrossSpan - bevPad);
          ctx.lineTo(x + plate2Start + bevPad, y + plateCross0 + bevPad);
          ctx.lineTo(x + plate2Start + plateLen - bevPad, y + plateCross0 + bevPad);
        } else {
          ctx.moveTo(x + plateCross0 + plateCrossSpan - bevPad, y + plate1Start + bevPad);
          ctx.lineTo(x + plateCross0 + bevPad, y + plate1Start + bevPad);
          ctx.lineTo(x + plateCross0 + bevPad, y + plate1Start + plateLen - bevPad);

          ctx.moveTo(x + plateCross0 + plateCrossSpan - bevPad, y + plate2Start + bevPad);
          ctx.lineTo(x + plateCross0 + bevPad, y + plate2Start + bevPad);
          ctx.lineTo(x + plateCross0 + bevPad, y + plate2Start + plateLen - bevPad);
        }
        ctx.stroke();
      }

      // Quiet recessed water-flow glint inside the open center drainage gap [0.40..0.60].
      ctx.strokeStyle = withAlpha(p.accentMid, 0.18);
      ctx.lineWidth = Math.max(0.65, 0.8 * scale);
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + size * 0.46, y + size * 0.5);
        ctx.lineTo(x + size * 0.54, y + size * 0.5);
      } else {
        ctx.moveTo(x + size * 0.5, y + size * 0.46);
        ctx.lineTo(x + size * 0.5, y + size * 0.54);
      }
      ctx.stroke();
    }
  }

  // 5. Crisp incised trough curb grooves (0.28 & 0.72) & staggered transverse catwalk flagstone joints.
  ctx.strokeStyle = withAlpha(p.crackInk, 0.78);
  ctx.lineWidth = corrMortarW;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x, y + curb0);
    ctx.lineTo(x + size, y + curb0);
    ctx.moveTo(x, y + curb1);
    ctx.lineTo(x + size, y + curb1);
    ctx.moveTo(x + halfMortar, y);
    ctx.lineTo(x + halfMortar, y + curb0);
    ctx.moveTo(x + halfMortar, y + curb1);
    ctx.lineTo(x + halfMortar, y + size);
    ctx.moveTo(x + jointA, y);
    ctx.lineTo(x + jointA, y + curb0);
    ctx.moveTo(x + jointB, y + curb1);
    ctx.lineTo(x + jointB, y + size);
  } else {
    ctx.moveTo(x + curb0, y);
    ctx.lineTo(x + curb0, y + size);
    ctx.moveTo(x + curb1, y);
    ctx.lineTo(x + curb1, y + size);
    ctx.moveTo(x, y + halfMortar);
    ctx.lineTo(x + curb0, y + halfMortar);
    ctx.moveTo(x + curb1, y + halfMortar);
    ctx.lineTo(x + size, y + halfMortar);
    ctx.moveTo(x, y + jointA);
    ctx.lineTo(x + curb0, y + jointA);
    ctx.moveTo(x + curb1, y + jointB);
    ctx.lineTo(x + size, y + jointB);
  }
  ctx.stroke();

  // 6. Layer B (size >= 16): Staggered side drainage weep-notches on alternating flanking masonry curbs.
  if (size >= 16 && weepRoll < 0.84) {
    const primaryWeepSide: 0 | 1 = (((gridX + gridY) & 1) ^ (weepSideFlip ? 1 : 0)) === 0 ? 0 : 1;
    drawAqueductCurbWeepSlot(
      ctx,
      p,
      x,
      y,
      size,
      scale,
      horiz,
      primaryWeepSide,
      primaryWeepSide === 0 ? curb0 : curb1,
      primaryWeepSide === 0 ? jointA : jointB,
      corrMortarW,
      weepAxisT0,
    );
    if (weepRoll < 0.34) {
      const secondaryWeepSide: 0 | 1 = primaryWeepSide === 0 ? 1 : 0;
      drawAqueductCurbWeepSlot(
        ctx,
        p,
        x,
        y,
        size,
        scale,
        horiz,
        secondaryWeepSide,
        secondaryWeepSide === 0 ? curb0 : curb1,
        secondaryWeepSide === 0 ? jointA : jointB,
        corrMortarW,
        weepAxisT1,
      );
    }
  }

  // 7. Layer C Part 1 (size >= 16): Restrained verdigris mineral seepage streaks anchored along trough curbs
  //    (0.28 / 0.72), keeping luminance deltas strictly <= 0.022 over every floor substrate.
  const hasSeep = size >= 16 && seepRoll < 0.58;
  if (hasSeep) {
    const seepAxis = size * seepAxisRatio;
    const seepCross = seepSide === 0 ? curb0 : curb1;
    const sx = horiz ? x + seepAxis : x + seepCross;
    const sy = horiz ? y + seepCross : y + seepAxis;
    const majorR = Math.max(1.3, size * (0.052 + seepSizeT * 0.022));
    const minorR = Math.max(0.75, size * 0.022);
    const midMajorR = majorR * 0.72;
    const midMinorR = minorR * 0.72;
    const hiMajorR = Math.max(0.8, size * 0.026);
    const hiMinorR = Math.max(0.5, size * 0.013);
    const midShiftAxis = seepTrailDir * size * 0.032;
    const midShiftCross = seepSide === 0 ? -size * 0.012 : size * 0.012;

    ctx.fillStyle = withAlpha(p.accentDark, 0.04);
    fillLocalEllipse(ctx, sx, sy, horiz ? majorR : minorR, horiz ? minorR : majorR);
    ctx.fillStyle = withAlpha(p.accentMid, 0.02);
    fillLocalEllipse(
      ctx,
      horiz ? sx + midShiftAxis : sx + midShiftCross,
      horiz ? sy + midShiftCross : sy + midShiftAxis,
      horiz ? midMajorR : midMinorR,
      horiz ? midMinorR : midMajorR,
    );
    ctx.fillStyle = withAlpha(p.accentBright, 0.01);
    fillLocalEllipse(
      ctx,
      horiz ? sx + scale * 0.75 : sx,
      horiz ? sy : sy + scale * 0.75,
      horiz ? hiMajorR : hiMinorR,
      horiz ? hiMinorR : hiMajorR,
    );
  }

  // 8. Layer C Part 2 (size >= 16): Sparse crisp hairline masonry fractures tucked along flanking curbs
  //    (strictly inside [0.05..0.19] or [0.81..0.95], clear of tile borders, slab joints & trough lips).
  if (size >= 16 && crackRoll < 0.4) {
    const effCrackSide: 0 | 1 = hasSeep ? (seepSide === 0 ? 1 : 0) : crackSideRoll === 0 ? 0 : 1;
    const sideJoint = effCrackSide === 0 ? jointA : jointB;
    const lipW = Math.max(0.6, 0.75 * scale);
    const inkW = Math.max(0.7, 0.9 * scale);
    const strokePad = Math.max(lipW, inkW) * 0.5;
    const lipOff = Math.min(Math.max(0.4, 0.6 * scale), size * 0.018);
    const bandMin = Math.max(size * 0.05, strokePad + 0.3);
    const bandMax = Math.min(size * 0.19, curb0 - lipOff - strokePad - 0.5);
    const aSpan = size * 0.15;
    const jointClear = corrMortarW * 0.5 + strokePad + size * 0.05;
    const minA = sideJoint < size * 0.5 ? sideJoint + jointClear : size * 0.15 + strokePad;
    const maxA =
      sideJoint < size * 0.5
        ? size * 0.85 - strokePad - aSpan - lipOff
        : sideJoint - jointClear - aSpan - lipOff;

    if (bandMax > bandMin && maxA >= minA) {
      const stripMin = effCrackSide === 0 ? bandMin : size - bandMax;
      const stripMax = effCrackSide === 0 ? bandMax : size - bandMin;
      const inkMax = stripMax - lipOff > stripMin ? stripMax - lipOff : stripMax;
      const bandMid = (stripMin + inkMax) * 0.5;
      const bandSpan = Math.min(size * 0.032, (inkMax - stripMin) * 0.42);
      const c0 = clampCoord(bandMid - bandSpan, stripMin, inkMax);
      const c1 = clampCoord(bandMid + bandSpan, stripMin, inkMax);
      const startCross = crackStepDir > 0 ? c0 : c1;
      const endCross = crackStepDir > 0 ? c1 : c0;
      const a0 = minA + crackAxisT * (maxA - minA);
      const a1 = a0 + aSpan * 0.5;
      const a2 = a0 + aSpan;
      const lipStartCross = clampCoord(startCross + lipOff, stripMin, stripMax);
      const lipEndCross = clampCoord(endCross + lipOff, stripMin, stripMax);

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.07);
      ctx.lineWidth = lipW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + a0 + lipOff, y + lipStartCross);
        ctx.lineTo(x + a1 + lipOff, y + lipStartCross);
        ctx.lineTo(x + a1 + lipOff, y + lipEndCross);
        ctx.lineTo(x + a2 + lipOff, y + lipEndCross);
      } else {
        ctx.moveTo(x + lipStartCross, y + a0 + lipOff);
        ctx.lineTo(x + lipStartCross, y + a1 + lipOff);
        ctx.lineTo(x + lipEndCross, y + a1 + lipOff);
        ctx.lineTo(x + lipEndCross, y + a2 + lipOff);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.crackInk, 0.66);
      ctx.lineWidth = inkW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + a0, y + startCross);
        ctx.lineTo(x + a1, y + startCross);
        ctx.lineTo(x + a1, y + endCross);
        ctx.lineTo(x + a2, y + endCross);
      } else {
        ctx.moveTo(x + startCross, y + a0);
        ctx.lineTo(x + startCross, y + a1);
        ctx.lineTo(x + endCross, y + a1);
        ctx.lineTo(x + endCross, y + a2);
      }
      ctx.stroke();
    }
  }
}

/**
 * Sparse recessed circular sluice-valve catch-basin (`锁水涵盘`) room anchor for 4F rooms:
 * centered sunken circular culvert well (`rOuter = 0.27*size`), inner verdigris-patina ring,
 * 4 orthogonal wheel-valve iron ribs with drop shadow, center hub boss (`rHub = 0.085*size`),
 * and carved wet-stone coping ring with subtle lower-right damp catchlight.
 * Never calls `strokeRect`, keeping 4F iron-grate detection 100% disjoint.
 */
function drawAqueductValveCatchBasin(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  x: number,
  y: number,
  size: number,
  scale: number,
): void {
  const cx = x + size * 0.5;
  const cy = y + size * 0.5;
  const rOuter = size * 0.27;
  const rPatina = size * 0.205;
  const rHub = size * 0.085;
  const grooveLW = Math.max(0.85, 1.15 * scale);
  const catchLW = Math.max(0.7, 0.85 * scale);
  const patinaLW = Math.max(0.9, 1.45 * scale);
  const ribShadowLW = Math.max(0.9, 1.15 * scale);
  const ribLW = Math.max(0.95, 1.25 * scale);
  const ribOff = Math.min(0.75 * scale, size * 0.018);
  const hubRimLW = Math.max(0.7, 0.9 * scale);
  const rRibEnd = rOuter - grooveLW * 0.45;
  const rCatchlight = rOuter + Math.max(1.15 * scale, (grooveLW + catchLW) * 0.5 + 0.14);

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 1. Opaque recessed culvert well base (masks underlying flagstone split seam) + dark sunken well bed.
  ctx.fillStyle = p.floorBase;
  ctx.beginPath();
  ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = withAlpha(p.crackInk, 0.56);
  ctx.beginPath();
  ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
  ctx.fill();

  // 2. Subtle concentric inner verdigris-patina ring (strictly deltaL <= 0.022 & < L(wallCap)).
  ctx.strokeStyle = withAlpha(p.accentDark, 0.22);
  ctx.lineWidth = patinaLW;
  ctx.beginPath();
  ctx.arc(cx, cy, rPatina, 0, Math.PI * 2);
  ctx.stroke();

  // 3. Four orthogonal N/S/E/W radial sluice-valve iron ribs with offset recessed drop shadow.
  ctx.strokeStyle = withAlpha(p.abyssBg, 0.68);
  ctx.lineWidth = ribShadowLW;
  ctx.beginPath();
  ctx.moveTo(cx + ribOff, cy - rRibEnd);
  ctx.lineTo(cx + ribOff, cy - rHub);
  ctx.moveTo(cx + ribOff, cy + rHub);
  ctx.lineTo(cx + ribOff, cy + rRibEnd);
  ctx.moveTo(cx - rRibEnd, cy + ribOff);
  ctx.lineTo(cx - rHub, cy + ribOff);
  ctx.moveTo(cx + rHub, cy + ribOff);
  ctx.lineTo(cx + rRibEnd, cy + ribOff);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
  ctx.lineWidth = ribLW;
  ctx.beginPath();
  ctx.moveTo(cx, cy - rRibEnd);
  ctx.lineTo(cx, cy - rHub);
  ctx.moveTo(cx, cy + rHub);
  ctx.lineTo(cx, cy + rRibEnd);
  ctx.moveTo(cx - rRibEnd, cy);
  ctx.lineTo(cx - rHub, cy);
  ctx.moveTo(cx + rHub, cy);
  ctx.lineTo(cx + rRibEnd, cy);
  ctx.stroke();

  // 4. Center valve hub boss (floorBase cap + incised collar groove).
  ctx.fillStyle = p.floorBase;
  ctx.beginPath();
  ctx.arc(cx, cy, rHub, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = withAlpha(p.crackInk, 0.76);
  ctx.lineWidth = hubRimLW;
  ctx.beginPath();
  ctx.arc(cx, cy, rHub, 0, Math.PI * 2);
  ctx.stroke();

  // 5. Carved wet-stone outer coping ring: lower-right damp catchlight arc + incised perimeter groove.
  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.11);
  ctx.lineWidth = catchLW;
  ctx.beginPath();
  ctx.arc(cx, cy, rCatchlight, 0, Math.PI * 0.5);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(p.crackInk, 0.76);
  ctx.lineWidth = grooveLW;
  ctx.beginPath();
  ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * 4F · 蚀渊暗渠 2x2 dual-tone bay architectural base (gated `size >= 24`, pure butt-capped strokes):
 * - `blockBias === 0`: Raised deep abyssal sea-teal causeway platform (`causewayStone`) framed by
 *   burnished sluice-brass outer coping curbs (`0.112`), interior horizontal tie-rail (`0.056`),
 *   and interior vertical cross-brace (`0.056`) (`sluiceBrass`).
 * - `blockBias === 1`: Deep sunken indigo-slate storm-drain sump basin (`sumpSlate`) with stepped
 *   `causewayStone` divider ribs and a horizontal `floorBase` culvert baffle shelf.
 */
function drawAqueductRoomBayBase(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  x: number,
  y: number,
  size: number,
  qx: number,
  qy: number,
  blockBias: number,
): void {
  if (size < 24) {
    return;
  }
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    if (blockBias === 0) {
      const slabX0 = qx === 0 ? x + size * 0.036 : x;
      const slabX1 = qx === 0 ? x + size : x + size * 0.964;
      const slabMidY = y + size * (qy === 0 ? 0.518 : 0.482);
      ctx.strokeStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone;
      ctx.lineWidth = size * 0.964;
      ctx.beginPath();
      ctx.moveTo(slabX0, slabMidY);
      ctx.lineTo(slabX1, slabMidY);
      ctx.stroke();

      const curbH = qy === 0 ? y + size * 0.092 : y + size * 0.908;
      const curbV = qx === 0 ? x + size * 0.092 : x + size * 0.908;
      const curbVY0 = qy === 0 ? y + size * 0.148 : y;
      const curbVY1 = qy === 0 ? y + size : y + size * 0.852;
      ctx.strokeStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass;
      ctx.lineWidth = size * 0.112;
      ctx.beginPath();
      ctx.moveTo(slabX0, curbH);
      ctx.lineTo(slabX1, curbH);
      ctx.moveTo(curbV, curbVY0);
      ctx.lineTo(curbV, curbVY1);
      ctx.stroke();

      const tieY = qy === 0 ? y + size * 0.936 : y + size * 0.064;
      const braceX = qx === 0 ? x + size * 0.972 : x + size * 0.028;
      const braceY0 = qy === 0 ? y + size * 0.148 : y + size * 0.092;
      const braceY1 = qy === 0 ? y + size * 0.908 : y + size * 0.852;
      ctx.strokeStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass;
      ctx.lineWidth = size * 0.056;
      ctx.beginPath();
      ctx.moveTo(slabX0, tieY);
      ctx.lineTo(slabX1, tieY);
      ctx.moveTo(braceX, braceY0);
      ctx.lineTo(braceX, braceY1);
      ctx.stroke();
    } else {
      ctx.strokeStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate;
      ctx.lineWidth = size;
      ctx.beginPath();
      ctx.moveTo(x, y + size * 0.5);
      ctx.lineTo(x + size, y + size * 0.5);
      ctx.stroke();

      const rimY = qy === 0 ? y + size * 0.916 : y + size * 0.084;
      const rimX = qx === 0 ? x + size * 0.944 : x + size * 0.056;
      ctx.strokeStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone;
      ctx.lineWidth = size * 0.112;
      ctx.beginPath();
      ctx.moveTo(x, rimY);
      ctx.lineTo(x + size, rimY);
      ctx.stroke();

      ctx.strokeStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone;
      ctx.lineWidth = size * 0.064;
      ctx.beginPath();
      ctx.moveTo(rimX, y);
      ctx.lineTo(rimX, y + size);
      ctx.stroke();

      const shelfY = qy === 0 ? y + size * 0.448 : y + size * 0.552;
      ctx.strokeStyle = p.floorBase;
      ctx.lineWidth = size * 0.092;
      ctx.beginPath();
      ctx.moveTo(x + size * 0.064, shelfY);
      ctx.lineTo(x + size * 0.936, shelfY);
      ctx.stroke();
    }
  } finally {
    ctx.lineCap = prevLineCap;
    ctx.lineJoin = prevLineJoin;
    ctx.lineWidth = prevLineWidth;
    ctx.strokeStyle = prevStrokeStyle;
  }
}

/**
 * 4F · 蚀渊暗渠 (Corroding Abyss Aqueduct):
 * - Rooms (`corridorAxis === 'none'`): Broad damp deep-teal slate flagstones with crisp mortar seams
 *   and subtle top-left wet glint, punctuated on even parity (zero cardinal adjacency) by recessed
 *   3-bar iron drainage grate frames (~34%, with corner collar rivets, basin water sheen & restrained
 *   verdigris seepage) and sparse recessed circular sluice-valve catch-basins (~11%).
 * - Corridors (`horizontal` | `vertical`): Calm wet-slate flanking catwalks bordering a continuous
 *   recessed central subterranean aqueduct sluice trough with 3-variant center channel features,
 *   staggered curb stonework & drainage weep-slots, and restrained mineral weathering.
 */
function drawAqueductFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  corridorAxis: CorridorAxis = 'none',
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  const halfMortar = mortarW * 0.5;
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_4, 'floor:f4:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  if (corridorAxis === 'horizontal' || corridorAxis === 'vertical') {
    drawAqueductCorridor(ctx, theme, gridX, gridY, x, y, size, scale, mortarW, corridorAxis === 'horizontal');
    return;
  }

  // Sparse checkerboard-gated deterministic roll (~34% coverage, zero orthogonal clumping).
  const isEvenParity = ((gridX + gridY) & 1) === 0;
  const grateRoll = nextTileRng();
  const hasGrate = isEvenParity && grateRoll < 0.68;

  // Damp slate tonal wash across broad stone slabs.
  const baseWash = pickWashAlpha();
  if (baseWash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, baseWash);
    ctx.fillRect(x, y, size, size);
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  const gxInt = Math.floor(gridX);
  const gyInt = Math.floor(gridY);
  const qx = ((gxInt % 2) + 2) % 2;
  const qy = ((gyInt % 2) + 2) % 2;
  const bx = Math.floor(gxInt / 2);
  const by = Math.floor(gyInt / 2);
  const blockBias = (((bx + by) % 2) + 2) % 2;

  if (hasGrate) {
    drawAqueductRoomBayBase(ctx, p, x, y, size, qx, qy, blockBias);

    // Broad wet slate collar around a centered recessed 3-bar iron drainage basin.
    const bevelInset = mortarW * 0.9;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.14);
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

    // Crisp restrained recessed water specular streaks strictly inside inter-bar Bays 1 & 2 (size >= 16),
    // keeping positive X-clearance from strokeRect, all 3 iron bars, and all 3 bar drop shadows.
    if (size >= 16 && fw > 2 && fh > scale * 2) {
      const barStep = fw * 0.25;
      const barHalf = Math.max(1.1, 1.35 * scale) * 0.5;
      const shadowRight = 0.8 * scale + Math.max(1.0, 1.2 * scale) * 0.5;
      const gap = Math.max(0.25, 0.4 * scale);
      const bay1Start = fx + barStep + shadowRight + gap;
      const bay1End = fx + barStep * 2 - barHalf - gap;
      const bay2Start = fx + barStep * 2 + shadowRight + gap;
      const bay2End = fx + barStep * 3 - barHalf - gap;
      if (bay1End > bay1Start && bay2End > bay2Start) {
        ctx.strokeStyle = withAlpha(p.accentMid, 0.18);
        ctx.lineWidth = Math.max(0.65, 0.75 * scale);
        ctx.beginPath();
        ctx.moveTo(bay1Start, fy + fh * 0.36);
        ctx.lineTo(bay1End, fy + fh * 0.36);
        ctx.moveTo(bay2Start, fy + fh * 0.66);
        ctx.lineTo(bay2End, fy + fh * 0.66);
        ctx.stroke();
      }
    }

    // Subtle damp stone inner lip along the lower-right rim of the recessed drainage frame.
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.17);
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

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.36);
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
    if (hasCtxMethod(ctx, 'strokeRect')) {
      ctx.strokeRect(fx, fy, fw, fh);
    } else {
      ctx.beginPath();
      traceRectPath(ctx, fx, fy, fw, fh);
      ctx.stroke();
    }

    // Four subtle corner collar anchor rivets centered in the clear collar band between
    // 4F corrodeTide warning corner L-brackets (0.08*size) and the recessed grate frame + lip (size >= 24).
    if (size >= 24) {
      const tideWarnInner = size * 0.08 + Math.max(1.3, 1.6 * scale) * 0.5;
      const lipOuterOffset = padX - scale * 0.5 - Math.max(0.8, 0.95 * scale) * 0.5;
      const rxOff = (tideWarnInner + lipOuterOffset) * 0.5;
      const halfBandX = (lipOuterOffset - tideWarnInner) * 0.5;
      const rx0 = x + rxOff;
      const rx1 = x + size - rxOff;
      const ry0 = y + size * 0.142;
      const ry1 = y + size * 0.858;
      const socketR = Math.min(size * 0.018, halfBandX - 0.12);
      const capR = socketR * 0.6;

      ctx.fillStyle = withAlpha(p.crackInk, 0.72);
      ctx.beginPath();
      ctx.moveTo(rx0 + socketR, ry0);
      ctx.arc(rx0, ry0, socketR, 0, Math.PI * 2);
      ctx.moveTo(rx1 + socketR, ry0);
      ctx.arc(rx1, ry0, socketR, 0, Math.PI * 2);
      ctx.moveTo(rx0 + socketR, ry1);
      ctx.arc(rx0, ry1, socketR, 0, Math.PI * 2);
      ctx.moveTo(rx1 + socketR, ry1);
      ctx.arc(rx1, ry1, socketR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = withAlpha(p.wallTrimStrong, 0.2);
      ctx.beginPath();
      ctx.moveTo(rx0 + capR, ry0);
      ctx.arc(rx0, ry0, capR, 0, Math.PI * 2);
      ctx.moveTo(rx1 + capR, ry0);
      ctx.arc(rx1, ry0, capR, 0, Math.PI * 2);
      ctx.moveTo(rx0 + capR, ry1);
      ctx.arc(rx0, ry1, capR, 0, Math.PI * 2);
      ctx.moveTo(rx1 + capR, ry1);
      ctx.arc(rx1, ry1, capR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle verdigris mineral seepage along the wet frame edge (stacked deltaL <= 0.022 & < L(wallCap)).
    const seepOnTop = nextTileRng() < 0.5;
    const sx = fx + fw * (0.2 + nextTileRng() * 0.6);
    const sy = seepOnTop ? fy : fy + fh;
    ctx.fillStyle = withAlpha(p.accentDark, 0.04);
    fillLocalEllipse(ctx, sx, sy, Math.max(1.4, size * 0.068), Math.max(0.8, size * 0.026));
    ctx.fillStyle = withAlpha(p.accentBright, 0.01);
    fillLocalEllipse(ctx, sx + scale * 0.8, sy, Math.max(0.85, size * 0.03), Math.max(0.55, size * 0.015));
    return;
  }

  // Independent zero-alloc hash for sparse even-parity sluice-valve catch-basins (~11% of room grid,
  // zero cardinal adjacency with any grate or other valve ring, zero nextTileRng() drift on plain slabs).
  let hasValve = false;
  if (isEvenParity) {
    let valveHash =
      (hashGridSeed(SEED_PREFIX_AQUEDUCT_VALVE, 'floor:f4:valve:', gridX, gridY) + 0x6d2b79f5) >>> 0;
    valveHash = Math.imul(valveHash ^ (valveHash >>> 15), 1 | valveHash);
    valveHash = (valveHash + Math.imul(valveHash ^ (valveHash >>> 7), 61 | valveHash)) ^ valveHash;
    valveHash = (valveHash ^ (valveHash >>> 14)) >>> 0;
    hasValve = (valveHash & 0xff) < 176;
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
    drawAqueductRoomBayBase(ctx, p, x, y, size, qx, qy, blockBias);
    const bevelInset = mortarW * 0.9;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.14);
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
    drawAqueductRoomBayBase(ctx, p, x, y, size, qx, qy, blockBias);
    const bevelInset = mortarW * 0.9;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.14);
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
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.06);
    ctx.lineWidth = Math.max(0.7, 0.8 * scale);
    ctx.beginPath();
    ctx.moveTo(x + size * 0.12, y + size * 0.24);
    ctx.lineTo(x + size * 0.24, y + size * 0.12);
    ctx.stroke();
  }

  // Occasional quiet verdigris dampness tucked cleanly along the active interior slate mortar seam (~24%).
  if (!hasValve && nextTileRng() < 0.24) {
    const seamPos = 0.2 + nextTileRng() * 0.6;
    const mx = horizontalSplit ? x + size * seamPos : x + size * splitRatio;
    const my = horizontalSplit ? y + size * splitRatio : y + size * seamPos;
    const majorR = Math.max(1.1, size * 0.045);
    const minorR = Math.max(0.75, size * 0.022);
    const hiMajorR = Math.max(0.75, size * 0.022);
    const hiMinorR = Math.max(0.55, size * 0.014);
    ctx.fillStyle = withAlpha(p.accentDark, 0.04);
    fillLocalEllipse(ctx, mx, my, horizontalSplit ? majorR : minorR, horizontalSplit ? minorR : majorR);
    ctx.fillStyle = withAlpha(p.accentMid, 0.03);
    fillLocalEllipse(
      ctx,
      horizontalSplit ? mx + scale * 0.7 : mx,
      horizontalSplit ? my : my + scale * 0.7,
      horizontalSplit ? hiMajorR : hiMinorR,
      horizontalSplit ? hiMinorR : hiMajorR,
    );
  }

  // Sparse recessed sluice-valve catch-basin (锁水涵盘) room anchor, gated cleanly at size >= 16.
  if (hasValve && size >= 16) {
    drawAqueductValveCatchBasin(ctx, p, x, y, size, scale);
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
    return withAlpha(colorRoll < 0.65 ? palette.accentBright : PALETTE.clanEmber, 0.03);
  }
  return withAlpha(palette.wallTrimSubtle, 0.13);
}

function traceCourtyardOctagon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  pad: number,
  ch: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + ch, y + pad);
  ctx.lineTo(x + size - ch, y + pad);
  ctx.lineTo(x + size - pad, y + ch);
  ctx.lineTo(x + size - pad, y + size - ch);
  ctx.lineTo(x + size - ch, y + size - pad);
  ctx.lineTo(x + ch, y + size - pad);
  ctx.lineTo(x + pad, y + size - ch);
  ctx.lineTo(x + pad, y + ch);
  ctx.closePath();
}

function drawCourtyardCorridor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  scale: number,
  mortarW: number,
  horiz: boolean,
): void {
  const p = theme.palette;
  const corrMortarW = Math.min(mortarW, size * 0.28);
  const halfMortar = corrMortarW * 0.5;
  const gutterW = size * 0.14;
  const curbLine0 = size * 0.15;
  const curbLine1 = size * 0.85;
  const walkStart = size * 0.16;
  const walkSpan = size * 0.68;
  const walkEnd = walkStart + walkSpan;
  const notch = size * 0.045;

  // Independent zero-allocation per-tile deterministic hash over (gridX, gridY, horiz).
  let corrSeed = hashGridSeed(SEED_PREFIX_COURTYARD_CORRIDOR, 'floor:f1:corridor:', gridX, gridY);
  if (!horiz) {
    corrSeed = Math.imul(corrSeed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  }
  seedTileRng(corrSeed);

  // Draw all per-tile RNG rolls upfront so feature selection is strictly invariant across tile sizes.
  const variantRoll = nextTileRng();
  const ribSplitRatio = 0.42 + nextTileRng() * 0.16;
  const wash0A = nextTileRng() < 0.5 ? 0.3 : 0.52;
  const wash0B = nextTileRng() < 0.5 ? 0.3 : 0.52;
  const course1Ratio = 0.27 + nextTileRng() * 0.1;
  const course2Ratio = 0.63 + nextTileRng() * 0.1;
  const courseWashFlip = nextTileRng() < 0.5;
  const jointFlip = nextTileRng() < 0.5;
  const jointLowRatio = 0.2 + nextTileRng() * 0.2;
  const jointHighRatio = 0.6 + nextTileRng() * 0.2;
  const drainRoll = nextTileRng();
  const drainSide: 0 | 1 = nextTileRng() < 0.5 ? 0 : 1;
  const drainAxisT = nextTileRng();
  const mossRoll = nextTileRng();
  const mossPosRatio = 0.2 + nextTileRng() * 0.6;
  const mossSide: 0 | 1 = nextTileRng() < 0.5 ? 0 : 1;
  const mossCountRoll = nextTileRng();
  const mossOffA0 = nextTileRng() - 0.5;
  const mossOffC0 = nextTileRng() - 0.5;
  const mossRadA0 = 0.022 + nextTileRng() * 0.02;
  const mossRadC0 = 0.015 + nextTileRng() * 0.016;
  const mossOffA1 = nextTileRng() - 0.5;
  const mossOffC1 = nextTileRng() - 0.5;
  const mossRadA1 = 0.022 + nextTileRng() * 0.02;
  const mossRadC1 = 0.015 + nextTileRng() * 0.016;
  const mossOffA2 = nextTileRng() - 0.5;
  const mossOffC2 = nextTileRng() - 0.5;
  const mossRadA2 = 0.022 + nextTileRng() * 0.02;
  const mossRadC2 = 0.015 + nextTileRng() * 0.016;
  const crackRoll = nextTileRng();
  const crackZoneRoll: 0 | 1 = nextTileRng() < 0.5 ? 0 : 1;
  const crackAxisT = nextTileRng();
  const crackCrossT = nextTileRng();
  const crackStepDir = nextTileRng() < 0.5 ? -1 : 1;

  const causewayVariant: 0 | 1 | 2 = variantRoll < 0.38 ? 0 : variantRoll < 0.7 ? 1 : 2;
  const activeVariant: 0 | 1 | 2 = size >= 16 ? causewayVariant : 0;
  const ribSplit = size * ribSplitRatio;
  const course1 = size * course1Ratio;
  const course2 = size * course2Ratio;
  const jointA = size * (jointFlip ? jointHighRatio : jointLowRatio);
  const jointB = size * (jointFlip ? jointLowRatio : jointHighRatio);
  const lipOff = Math.max(0.8, 0.9 * scale);
  const bevelStrongLW = Math.max(0.8, 0.95 * scale);
  const bevelSubLW = Math.max(0.75, 0.9 * scale);
  const bevelV1LW = Math.max(0.75, 0.9 * scale);
  const bevelV1Off = Math.max(halfMortar + bevelV1LW * 0.5 + 0.15, lipOff);
  const ksA0 = size * 0.26;
  const ksA1 = size * 0.74;
  const ksC0 = size * 0.32;
  const ksC1 = size * 0.68;
  const ksPerimLW = Math.max(0.75, 0.95 * scale);
  const ksLipLW = Math.max(0.65, 0.85 * scale);
  const ksLipOff = (ksPerimLW + ksLipLW) * 0.5 + Math.max(0.35, 0.55 * scale);

  // 1. Continuous sunken flanking stone-curb drainage gutters along both corridor walls (0..0.14 & 0.86..1.0):
  //    Polygon-filled solid abyssBg depth trough beneath existing gutterStyle fillRects, framed by wall-hugging
  //    moss-stone gutter rim bands (0..0.022 & 0.978..1.0) so gutterRects.length === 2 & rgba budget stay intact.
  ctx.fillStyle = p.abyssBg;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x, y);
    ctx.lineTo(x + size, y);
    ctx.lineTo(x + size, y + gutterW);
    ctx.lineTo(x, y + gutterW);
    ctx.closePath();
    ctx.moveTo(x, y + size - gutterW);
    ctx.lineTo(x + size, y + size - gutterW);
    ctx.lineTo(x + size, y + size);
    ctx.lineTo(x, y + size);
    ctx.closePath();
  } else {
    ctx.moveTo(x, y);
    ctx.lineTo(x + gutterW, y);
    ctx.lineTo(x + gutterW, y + size);
    ctx.lineTo(x, y + size);
    ctx.closePath();
    ctx.moveTo(x + size - gutterW, y);
    ctx.lineTo(x + size, y);
    ctx.lineTo(x + size, y + size);
    ctx.lineTo(x + size - gutterW, y + size);
    ctx.closePath();
  }
  ctx.fill();

  ctx.fillStyle = withAlpha(p.crackInk, 0.46);
  if (horiz) {
    ctx.fillRect(x, y, size, gutterW);
    ctx.fillRect(x, y + size - gutterW, size, gutterW);
  } else {
    ctx.fillRect(x, y, gutterW, size);
    ctx.fillRect(x + size - gutterW, y, gutterW, size);
  }

  const mossRimW = size * 0.022;
  ctx.fillStyle = COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x, y);
    ctx.lineTo(x + size, y);
    ctx.lineTo(x + size, y + mossRimW);
    ctx.lineTo(x, y + mossRimW);
    ctx.closePath();
    ctx.moveTo(x, y + size - mossRimW);
    ctx.lineTo(x + size, y + size - mossRimW);
    ctx.lineTo(x + size, y + size);
    ctx.lineTo(x, y + size);
    ctx.closePath();
  } else {
    ctx.moveTo(x, y);
    ctx.lineTo(x + mossRimW, y);
    ctx.lineTo(x + mossRimW, y + size);
    ctx.lineTo(x, y + size);
    ctx.closePath();
    ctx.moveTo(x + size - mossRimW, y);
    ctx.lineTo(x + size, y);
    ctx.lineTo(x + size, y + size);
    ctx.lineTo(x + size - mossRimW, y + size);
    ctx.closePath();
  }
  ctx.fill();

  // 2. Layer A: 3-band lifted stone causeway underbed + 3 architectural courtyard causeway variants inside [0.16..0.84].
  ctx.fillStyle =
    activeVariant === 2 ? p.floorWash : COURTYARD_ARCHITECTURE_PIGMENTS.causewayUnderbed;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x, y + walkStart);
    ctx.lineTo(x + size, y + walkStart);
    ctx.lineTo(x + size, y + walkEnd);
    ctx.lineTo(x, y + walkEnd);
    ctx.closePath();
  } else {
    ctx.moveTo(x + walkStart, y);
    ctx.lineTo(x + walkEnd, y);
    ctx.lineTo(x + walkEnd, y + size);
    ctx.lineTo(x + walkStart, y + size);
    ctx.closePath();
  }
  ctx.fill();

  if (activeVariant === 0) {
    // Variant 0 (~38%, plus graceful <16px fallback): classic paired notched stepping stones.
    ctx.fillStyle = withAlpha(p.floorWash, wash0A);
    if (horiz) {
      ctx.fillRect(x, y + walkStart, ribSplit, walkSpan);
    } else {
      ctx.fillRect(x + walkStart, y, walkSpan, ribSplit);
    }
    ctx.fillStyle = withAlpha(p.floorWash, wash0B);
    if (horiz) {
      ctx.fillRect(x + ribSplit, y + walkStart, size - ribSplit, walkSpan);
    } else {
      ctx.fillRect(x + walkStart, y + ribSplit, walkSpan, size - ribSplit);
    }
  } else if (activeVariant === 1) {
    // Variant 1 (~32%, size >= 16): 3-course staggered courtyard flagstone runner (single-layer L <= 0.022).
    const cWash0 = courseWashFlip ? 0.34 : 0.26;
    const cWash2 = courseWashFlip ? 0.26 : 0.34;
    ctx.fillStyle = withAlpha(p.floorWash, cWash0);
    if (horiz) {
      ctx.fillRect(x, y + walkStart, course1, walkSpan);
    } else {
      ctx.fillRect(x + walkStart, y, walkSpan, course1);
    }
    ctx.fillStyle = withAlpha(p.floorWash, 0.48);
    if (horiz) {
      ctx.fillRect(x + course1, y + walkStart, course2 - course1, walkSpan);
    } else {
      ctx.fillRect(x + walkStart, y + course1, walkSpan, course2 - course1);
    }
    ctx.fillStyle = withAlpha(p.floorWash, cWash2);
    if (horiz) {
      ctx.fillRect(x + course2, y + walkStart, size - course2, walkSpan);
    } else {
      ctx.fillRect(x + walkStart, y + course2, walkSpan, size - course2);
    }
  }

  // 2b. Full-span shadowed central walkway lane [0.216..0.784] (size >= 24) in courtyardBasin,
  //     framing raised outer moonlit-indigo curb shoulders [0.16..0.216] & [0.784..0.84] while
  //     preserving gutterRects===2, abyssBg/mossBorder/underbed polys, runner fillets, and 0 .xx5 drift.
  if (size >= 24) {
    const lane0 = size * 0.216;
    const lane1 = size * 0.784;
    ctx.fillStyle = COURTYARD_ARCHITECTURE_PIGMENTS.courtyardBasin;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + lane0);
      ctx.lineTo(x + size, y + lane0);
      ctx.lineTo(x + size, y + lane1);
      ctx.lineTo(x, y + lane1);
      closeSubpathOrLineTo(ctx, x, y + lane0);
    } else {
      ctx.moveTo(x + lane0, y);
      ctx.lineTo(x + lane1, y);
      ctx.lineTo(x + lane1, y + size);
      ctx.lineTo(x + lane0, y + size);
      closeSubpathOrLineTo(ctx, x + lane0, y);
    }
    ctx.fill();
  }

  // 2c. Variant 2 (~30%, size >= 16): Gently recessed rectangular guide-stone interior bed (L <= 0.010),
  //     painted strictly AFTER step 2b courtyardBasin walkway so it is never overpainted at size >= 24.
  if (activeVariant === 2) {
    ctx.fillStyle = withAlpha(p.crackInk, 0.28);
    if (horiz) {
      ctx.fillRect(x + ksA0, y + ksC0, ksA1 - ksA0, ksC1 - ksC0);
    } else {
      ctx.fillRect(x + ksC0, y + ksA0, ksC1 - ksC0, ksA1 - ksA0);
    }
  }

  // Symmetric recessed mortar corner-notches at tile seams across all variants (stitching adjacent
  // corridor tiles cleanly into full corner pockets) plus mid-tile rib notches on Variant 0.
  if (size >= 8) {
    ctx.fillStyle = withAlpha(p.crackInk, 0.54);
    ctx.beginPath();
    if (horiz) {
      if (activeVariant === 0) {
        ctx.moveTo(x + ribSplit - notch, y + walkStart);
        ctx.lineTo(x + ribSplit + notch, y + walkStart);
        ctx.lineTo(x + ribSplit, y + walkStart + notch);
        ctx.closePath();
        ctx.moveTo(x + ribSplit - notch, y + walkEnd);
        ctx.lineTo(x + ribSplit + notch, y + walkEnd);
        ctx.lineTo(x + ribSplit, y + walkEnd - notch);
        ctx.closePath();
      }
      // Tile-seam half-notches stitching adjacent corridor stones cleanly across boundaries.
      ctx.moveTo(x, y + walkStart);
      ctx.lineTo(x + notch, y + walkStart);
      ctx.lineTo(x, y + walkStart + notch);
      ctx.closePath();
      ctx.moveTo(x, y + walkEnd);
      ctx.lineTo(x + notch, y + walkEnd);
      ctx.lineTo(x, y + walkEnd - notch);
      ctx.closePath();
      ctx.moveTo(x + size, y + walkStart);
      ctx.lineTo(x + size - notch, y + walkStart);
      ctx.lineTo(x + size, y + walkStart + notch);
      ctx.closePath();
      ctx.moveTo(x + size, y + walkEnd);
      ctx.lineTo(x + size - notch, y + walkEnd);
      ctx.lineTo(x + size, y + walkEnd - notch);
      ctx.closePath();
    } else {
      if (activeVariant === 0) {
        ctx.moveTo(x + walkStart, y + ribSplit - notch);
        ctx.lineTo(x + walkStart, y + ribSplit + notch);
        ctx.lineTo(x + walkStart + notch, y + ribSplit);
        ctx.closePath();
        ctx.moveTo(x + walkEnd, y + ribSplit - notch);
        ctx.lineTo(x + walkEnd, y + ribSplit + notch);
        ctx.lineTo(x + walkEnd - notch, y + ribSplit);
        ctx.closePath();
      }
      ctx.moveTo(x + walkStart, y);
      ctx.lineTo(x + walkStart, y + notch);
      ctx.lineTo(x + walkStart + notch, y);
      ctx.closePath();
      ctx.moveTo(x + walkEnd, y);
      ctx.lineTo(x + walkEnd, y + notch);
      ctx.lineTo(x + walkEnd - notch, y);
      ctx.closePath();
      ctx.moveTo(x + walkStart, y + size);
      ctx.lineTo(x + walkStart, y + size - notch);
      ctx.lineTo(x + walkStart + notch, y + size);
      ctx.closePath();
      ctx.moveTo(x + walkEnd, y + size);
      ctx.lineTo(x + walkEnd, y + size - notch);
      ctx.lineTo(x + walkEnd - notch, y + size);
      ctx.closePath();
    }
    ctx.fill();
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 3. Continuous moonlit stone-curb rails, variant-specific bevels & staggered curb cross-joint catchlights.
  if (size >= 8) {
    const ribCrossPad = Math.max(notch, curbLine0 + lipOff + bevelStrongLW * 0.5 - walkStart + 0.25);
    const ribC0 = walkStart + ribCrossPad;
    const ribC1 = walkEnd - ribCrossPad;
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.05);
    ctx.lineWidth = bevelStrongLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + curbLine0 + lipOff);
      ctx.lineTo(x + size, y + curbLine0 + lipOff);
      if (activeVariant === 0 && ribC1 > ribC0) {
        ctx.moveTo(x + halfMortar + lipOff, y + ribC0);
        ctx.lineTo(x + halfMortar + lipOff, y + ribC1);
        ctx.moveTo(x + ribSplit + lipOff, y + ribC0);
        ctx.lineTo(x + ribSplit + lipOff, y + ribC1);
      }
    } else {
      ctx.moveTo(x + curbLine0 + lipOff, y);
      ctx.lineTo(x + curbLine0 + lipOff, y + size);
      if (activeVariant === 0 && ribC1 > ribC0) {
        ctx.moveTo(x + ribC0, y + halfMortar + lipOff);
        ctx.lineTo(x + ribC1, y + halfMortar + lipOff);
        ctx.moveTo(x + ribC0, y + ribSplit + lipOff);
        ctx.lineTo(x + ribC1, y + ribSplit + lipOff);
      }
    }
    ctx.stroke();

    if (activeVariant === 1 && ribC1 > ribC0) {
      // Crisp 3-course transverse flagstone bevels (wallTrimStrong@0.04, deltaL <= 0.022 & Protan >= 4.5:1).
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.04);
      ctx.lineWidth = bevelV1LW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + halfMortar + bevelV1Off, y + ribC0);
        ctx.lineTo(x + halfMortar + bevelV1Off, y + ribC1);
        ctx.moveTo(x + course1 + bevelV1Off, y + ribC0);
        ctx.lineTo(x + course1 + bevelV1Off, y + ribC1);
        ctx.moveTo(x + course2 + bevelV1Off, y + ribC0);
        ctx.lineTo(x + course2 + bevelV1Off, y + ribC1);
      } else {
        ctx.moveTo(x + ribC0, y + halfMortar + bevelV1Off);
        ctx.lineTo(x + ribC1, y + halfMortar + bevelV1Off);
        ctx.moveTo(x + ribC0, y + course1 + bevelV1Off);
        ctx.lineTo(x + ribC1, y + course1 + bevelV1Off);
        ctx.moveTo(x + ribC0, y + course2 + bevelV1Off);
        ctx.lineTo(x + ribC1, y + course2 + bevelV1Off);
      }
      ctx.stroke();
    }

    // Opposing continuous stone-curb bevel & staggered flanking curbstone cross-joint catchlights
    // placed inward toward tile center so cross-joints & catchlights clear doorway sill bands [0,0.14] / [0.86,1].
    const gutterInset = Math.min(halfMortar, gutterW * 0.35);
    const catchA = jointA < size * 0.5 ? jointA + lipOff : jointA - lipOff;
    const catchB = jointB < size * 0.5 ? jointB + lipOff : jointB - lipOff;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.14);
    ctx.lineWidth = bevelSubLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + curbLine1 - lipOff);
      ctx.lineTo(x + size, y + curbLine1 - lipOff);
      ctx.moveTo(x + catchA, y + gutterInset);
      ctx.lineTo(x + catchA, y + gutterW);
      ctx.moveTo(x + catchB, y + size - gutterW);
      ctx.lineTo(x + catchB, y + size - gutterInset);
    } else {
      ctx.moveTo(x + curbLine1 - lipOff, y);
      ctx.lineTo(x + curbLine1 - lipOff, y + size);
      ctx.moveTo(x + gutterInset, y + catchA);
      ctx.lineTo(x + gutterW, y + catchA);
      ctx.moveTo(x + size - gutterW, y + catchB);
      ctx.lineTo(x + size - gutterInset, y + catchB);
    }
    ctx.stroke();
  }

  // 4. Deeply incised continuous flanking curb seams (0.15 & 0.85), variant transverse joints
  //    & staggered flanking curbstone cross-joints (Layer B).
  ctx.strokeStyle = withAlpha(p.crackInk, 0.76);
  ctx.lineWidth = corrMortarW;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x, y + curbLine0);
    ctx.lineTo(x + size, y + curbLine0);
    ctx.moveTo(x, y + curbLine1);
    ctx.lineTo(x + size, y + curbLine1);
    ctx.moveTo(x + halfMortar, y + curbLine0);
    ctx.lineTo(x + halfMortar, y + curbLine1);
    if (activeVariant === 0) {
      ctx.moveTo(x + ribSplit, y + curbLine0);
      ctx.lineTo(x + ribSplit, y + curbLine1);
    } else if (activeVariant === 1) {
      ctx.moveTo(x + course1, y + curbLine0);
      ctx.lineTo(x + course1, y + curbLine1);
      ctx.moveTo(x + course2, y + curbLine0);
      ctx.lineTo(x + course2, y + curbLine1);
    }
    // Staggered flanking curbstone cross-joints inside outer gutters.
    ctx.moveTo(x + jointA, y);
    ctx.lineTo(x + jointA, y + curbLine0);
    ctx.moveTo(x + jointB, y + curbLine1);
    ctx.lineTo(x + jointB, y + size);
  } else {
    ctx.moveTo(x + curbLine0, y);
    ctx.lineTo(x + curbLine0, y + size);
    ctx.moveTo(x + curbLine1, y);
    ctx.lineTo(x + curbLine1, y + size);
    ctx.moveTo(x + curbLine0, y + halfMortar);
    ctx.lineTo(x + curbLine1, y + halfMortar);
    if (activeVariant === 0) {
      ctx.moveTo(x + curbLine0, y + ribSplit);
      ctx.lineTo(x + curbLine1, y + ribSplit);
    } else if (activeVariant === 1) {
      ctx.moveTo(x + curbLine0, y + course1);
      ctx.lineTo(x + curbLine1, y + course1);
      ctx.moveTo(x + curbLine0, y + course2);
      ctx.lineTo(x + curbLine1, y + course2);
    }
    ctx.moveTo(x, y + jointA);
    ctx.lineTo(x + curbLine0, y + jointA);
    ctx.moveTo(x + curbLine1, y + jointB);
    ctx.lineTo(x + size, y + jointB);
  }
  ctx.stroke();

  // 4b. Weathered courtyard lantern-gutter patina ticks (size >= 12):
  //     Grounded dark trough tick (crackInk@0.48) + restrained tarnished-amber over-tick
  //     (lanternCoreMuted@0.07), strictly staying within 1F corridor rgba budget (<= 24),
  //     keeping single & stacked L <= 0.022 < L(wallCap) & Normal + Machado P/D/T >= 4.5:1,
  //     clearing doorway sills (0.14, 0.86) and ALL curb seams, rails, joints, drains, moss & V2 key-stone.
  if (size >= 12) {
    const patDarkLW = Math.min(0.84 * scale, size * 0.036);
    const patAmberLW = Math.min(0.68 * scale, size * 0.028);
    const patMinA = Math.max(size * 0.156, size * 0.14 + patDarkLW * 0.5 + 0.16);
    const patMaxA = Math.min(size * 0.844, size * 0.86 - patDarkLW * 0.5 - 0.16);
    const jointPad = halfMortar + patDarkLW * 0.5 + Math.max(0.18, size * 0.012);
    const cGutter0 = size * 0.062;
    const cGutter1 = size * 0.938;

    let gA0 = 0;
    let gA1 = 0;
    if (jointA < size * 0.5) {
      gA1 = jointA - jointPad;
      gA0 = Math.max(patMinA, gA1 - size * 0.068);
    } else {
      gA0 = jointA + jointPad;
      gA1 = Math.min(patMaxA, gA0 + size * 0.068);
    }
    const hasGutter0 = gA1 > gA0 + 0.2;

    let gB0 = 0;
    let gB1 = 0;
    if (jointB < size * 0.5) {
      gB1 = jointB - jointPad;
      gB0 = Math.max(patMinA, gB1 - size * 0.068);
    } else {
      gB0 = jointB + jointPad;
      gB1 = Math.min(patMaxA, gB0 + size * 0.068);
    }
    const hasGutter1 = gB1 > gB0 + 0.2;

    const railStrongInner = curbLine0 + lipOff + bevelStrongLW * 0.5;
    const railSubtleInner = curbLine1 - lipOff - bevelSubLW * 0.5;
    const ksLipOuterC = ksC1 + ksLipOff + ksLipLW * 0.5;
    const crackInkHalf = size >= 16 ? Math.max(0.65, 0.85 * scale) * 0.5 : 0;
    const cInner0 = size >= 24 ? size * 0.212 : railStrongInner + patDarkLW * 0.5 + 0.2;
    const cInner1 = size >= 24 ? size * 0.788 : railSubtleInner - patDarkLW * 0.5 - 0.28;
    const hasInner0 =
      cInner0 - patDarkLW * 0.5 > railStrongInner + 0.04 &&
      cInner0 + patDarkLW * 0.5 < size * 0.28 - crackInkHalf - 0.04;
    const iA0 = size * 0.168;
    const iA1 = size * 0.224;
    const mIA0 = size * 0.178;
    const mIA1 = size * 0.214;
    let iB0 = size * 0.776;
    const iB1 = size * 0.832;
    let mIB0 = size * 0.786;
    let mIB1 = size * 0.822;
    if (activeVariant === 1) {
      const v1BevelClear = course2 + bevelV1Off + bevelV1LW * 0.5 + 0.08;
      if (v1BevelClear > iB0) {
        iB0 = v1BevelClear;
        const clampedSpan = iB1 - iB0;
        mIB0 = iB0 + clampedSpan * 0.18;
        mIB1 = iB1 - clampedSpan * 0.18;
      }
    }
    const hasInner1 =
      cInner1 + patDarkLW * 0.5 < railSubtleInner - 0.04 &&
      (size < 16 || cInner1 - patDarkLW * 0.5 > ksLipOuterC + 0.1) &&
      iB1 > iB0 + 0.25 &&
      mIB1 > mIB0 + 0.08;

    if (hasGutter0 || hasGutter1 || hasInner0 || hasInner1) {
      ctx.strokeStyle = withAlpha(p.crackInk, 0.48);
      ctx.lineWidth = patDarkLW;
      ctx.beginPath();
      if (horiz) {
        if (hasGutter0) {
          ctx.moveTo(x + gA0, y + cGutter0);
          ctx.lineTo(x + gA1, y + cGutter0);
        }
        if (hasGutter1) {
          ctx.moveTo(x + gB0, y + cGutter1);
          ctx.lineTo(x + gB1, y + cGutter1);
        }
        if (hasInner0) {
          ctx.moveTo(x + iA0, y + cInner0);
          ctx.lineTo(x + iA1, y + cInner0);
        }
        if (hasInner1) {
          ctx.moveTo(x + iB0, y + cInner1);
          ctx.lineTo(x + iB1, y + cInner1);
        }
      } else {
        if (hasGutter0) {
          ctx.moveTo(x + cGutter0, y + gA0);
          ctx.lineTo(x + cGutter0, y + gA1);
        }
        if (hasGutter1) {
          ctx.moveTo(x + cGutter1, y + gB0);
          ctx.lineTo(x + cGutter1, y + gB1);
        }
        if (hasInner0) {
          ctx.moveTo(x + cInner0, y + iA0);
          ctx.lineTo(x + cInner0, y + iA1);
        }
        if (hasInner1) {
          ctx.moveTo(x + cInner1, y + iB0);
          ctx.lineTo(x + cInner1, y + iB1);
        }
      }
      ctx.stroke();

      const trimG0 = (gA1 - gA0) * 0.18;
      const trimG1 = (gB1 - gB0) * 0.18;
      ctx.strokeStyle = withAlpha(p.lanternCoreMuted, 0.07);
      ctx.lineWidth = patAmberLW;
      ctx.beginPath();
      if (horiz) {
        if (hasGutter0) {
          ctx.moveTo(x + gA0 + trimG0, y + cGutter0);
          ctx.lineTo(x + gA1 - trimG0, y + cGutter0);
        }
        if (hasGutter1) {
          ctx.moveTo(x + gB0 + trimG1, y + cGutter1);
          ctx.lineTo(x + gB1 - trimG1, y + cGutter1);
        }
        if (hasInner0) {
          ctx.moveTo(x + mIA0, y + cInner0);
          ctx.lineTo(x + mIA1, y + cInner0);
        }
        if (hasInner1) {
          ctx.moveTo(x + mIB0, y + cInner1);
          ctx.lineTo(x + mIB1, y + cInner1);
        }
      } else {
        if (hasGutter0) {
          ctx.moveTo(x + cGutter0, y + gA0 + trimG0);
          ctx.lineTo(x + cGutter0, y + gA1 - trimG0);
        }
        if (hasGutter1) {
          ctx.moveTo(x + cGutter1, y + gB0 + trimG1);
          ctx.lineTo(x + cGutter1, y + gB1 - trimG1);
        }
        if (hasInner0) {
          ctx.moveTo(x + cInner0, y + mIA0);
          ctx.lineTo(x + cInner0, y + mIA1);
        }
        if (hasInner1) {
          ctx.moveTo(x + cInner1, y + mIB0);
          ctx.lineTo(x + cInner1, y + mIB1);
        }
      }
      ctx.stroke();
    }
  }

  // 4c. Twin continuous warm brazier-bronze causeway runner fillets (size >= 24) at 0.244 & 0.756,
  //     framing the central lantern walkway clear of patina ticks (0.212/0.788), corner notches
  //     (0.205/0.795), V2 damp lip, and hairline cracks (0.28..0.72), with zero .xx5 centipixel drift.
  if (size >= 24) {
    const fillet0 = size * 0.244;
    const fillet1 = size * 0.756;
    ctx.strokeStyle = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    ctx.lineWidth = size * 0.02;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + fillet0);
      ctx.lineTo(x + size, y + fillet0);
      ctx.moveTo(x, y + fillet1);
      ctx.lineTo(x + size, y + fillet1);
    } else {
      ctx.moveTo(x + fillet0, y);
      ctx.lineTo(x + fillet0, y + size);
      ctx.moveTo(x + fillet1, y);
      ctx.lineTo(x + fillet1, y + size);
    }
    ctx.stroke();
  }

  // 5. Variant 2 inlaid lantern-guide key-stone (引灯中砖) relief: incised perimeter, strictly
  //    disjoint lower-right damp stone lip, and quiet centered axial guide tick (size >= 16).
  if (activeVariant === 2) {
    // 5a. Dark incised rectangular perimeter groove.
    ctx.strokeStyle = withAlpha(p.crackInk, 0.72);
    ctx.lineWidth = ksPerimLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x + ksA0, y + ksC0);
      ctx.lineTo(x + ksA1, y + ksC0);
      ctx.lineTo(x + ksA1, y + ksC1);
      ctx.lineTo(x + ksA0, y + ksC1);
      ctx.closePath();
    } else {
      ctx.moveTo(x + ksC0, y + ksA0);
      ctx.lineTo(x + ksC1, y + ksA0);
      ctx.lineTo(x + ksC1, y + ksA1);
      ctx.lineTo(x + ksC0, y + ksA1);
      ctx.closePath();
    }
    ctx.stroke();

    // 5b. Subtle lower-right damp stone lip strictly disjoint from perimeter groove across 16..64px.
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.42);
    ctx.lineWidth = ksLipLW;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x + ksA0 + ksLipOff, y + ksC1 + ksLipOff);
      ctx.lineTo(x + ksA1 + ksLipOff, y + ksC1 + ksLipOff);
      ctx.lineTo(x + ksA1 + ksLipOff, y + ksC0 + ksLipOff);
    } else {
      ctx.moveTo(x + ksC0 + ksLipOff, y + ksA1 + ksLipOff);
      ctx.lineTo(x + ksC1 + ksLipOff, y + ksA1 + ksLipOff);
      ctx.lineTo(x + ksC1 + ksLipOff, y + ksA0 + ksLipOff);
    }
    ctx.stroke();

    // 5c. Tiny centered directional guide tick (deltaL <= 0.022 & L < L(wallCap), distinct from room plinths).
    const tickHalf = size * 0.1;
    const center = size * 0.5;
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.2);
    ctx.lineWidth = Math.max(0.75, 0.95 * scale);
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x + center - tickHalf, y + center);
      ctx.lineTo(x + center + tickHalf, y + center);
    } else {
      ctx.moveTo(x + center, y + center - tickHalf);
      ctx.lineTo(x + center, y + center + tickHalf);
    }
    ctx.stroke();
  }

  // 6. Layer B (size >= 16, ~42%): Recessed stone gutter drain notch tucked cleanly inside one
  //    outer gutter, strictly clear of that side's curb cross-joint, curb seam, and tile borders.
  if (size >= 16 && drainRoll < 0.42) {
    const sideJoint = drainSide === 0 ? jointA : jointB;
    const drainBorderPad = Math.max(0.4, size * 0.025);
    const drainCurbPad = Math.max(0.5, size * 0.025);
    const drainDepth = gutterW - drainBorderPad - drainCurbPad;
    const drainW = Math.max(2.2, size * 0.09);
    const halfDrainW = drainW * 0.5;
    const cheekLW = Math.max(0.6, 0.75 * scale);
    const drainEdgePad = Math.max(size * 0.16, size * 0.145 + cheekLW * 0.5);
    const minAxis =
      sideJoint < size * 0.5
        ? Math.max(sideJoint + lipOff + bevelSubLW * 0.5 + cheekLW * 0.5 + size * 0.06, size * 0.56) + halfDrainW
        : drainEdgePad + halfDrainW;
    const maxAxis =
      sideJoint < size * 0.5
        ? size - drainEdgePad - halfDrainW
        : Math.min(sideJoint - lipOff - bevelSubLW * 0.5 - cheekLW * 0.5 - size * 0.06, size * 0.44) - halfDrainW;

    if (drainDepth > 0.5 && maxAxis >= minAxis) {
      const drainCenterAxis = minAxis + drainAxisT * (maxAxis - minAxis);
      const drainStart = drainCenterAxis - halfDrainW;
      const drainCross = drainSide === 0 ? drainBorderPad : size - gutterW + drainCurbPad;

      ctx.fillStyle = withAlpha(p.abyssBg, 0.78);
      if (horiz) {
        ctx.fillRect(x + drainStart, y + drainCross, drainW, drainDepth);
      } else {
        ctx.fillRect(x + drainCross, y + drainStart, drainDepth, drainW);
      }

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.38);
      ctx.lineWidth = cheekLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + drainStart, y + drainCross);
        ctx.lineTo(x + drainStart, y + drainCross + drainDepth);
        ctx.moveTo(x + drainStart + drainW, y + drainCross);
        ctx.lineTo(x + drainStart + drainW, y + drainCross + drainDepth);
      } else {
        ctx.moveTo(x + drainCross, y + drainStart);
        ctx.lineTo(x + drainCross + drainDepth, y + drainStart);
        ctx.moveTo(x + drainCross, y + drainStart + drainW);
        ctx.lineTo(x + drainCross + drainDepth, y + drainStart + drainW);
      }
      ctx.stroke();
    }
  }

  // 7. Layer C Part 1 (size >= 10, ~32%): Restrained jade-moss tufts tucked inside the flanking
  //    gutter, clamped to accentDark@0.18 + accentMid@0.10 so even 3-layer sequential stacking
  //    strictly satisfies deltaL <= 0.022 and L < L(wallCap) over every floor substrate.
  if (size >= 10 && mossRoll < 0.32) {
    const fleckCount = mossCountRoll < 0.5 ? 2 : 3;
    const effMossSide: 0 | 1 = drainRoll < 0.42 ? (drainSide === 0 ? 1 : 0) : mossSide;
    const mossJoint = effMossSide === 0 ? jointA : jointB;
    const mossAxisLo =
      mossJoint < size * 0.5
        ? mossJoint + lipOff + bevelSubLW * 0.5 + size * 0.04
        : size * 0.15;
    const mossAxisHi =
      mossJoint < size * 0.5
        ? size * 0.85
        : mossJoint - lipOff - bevelSubLW * 0.5 - size * 0.04;
    const maxRAxis = Math.max(0.85, size * 0.042);
    const baseFaMin = mossAxisLo + maxRAxis;
    const baseFaMax = Math.max(baseFaMin, mossAxisHi - maxRAxis);
    const baseAxis = baseFaMin + ((mossPosRatio - 0.2) / 0.6) * (baseFaMax - baseFaMin);
    const mossBorderPad = Math.min(0.25, size * 0.015);
    const mossCurbPad = Math.min(0.25, size * 0.015);
    const maxRCross = Math.max(0.2, (curbLine0 - halfMortar - mossBorderPad - mossCurbPad) * 0.48);
    const baseCross = effMossSide === 0 ? size * 0.085 : size * 0.915;
    for (let i = 0; i < fleckCount; i += 1) {
      const offA = i === 0 ? mossOffA0 : i === 1 ? mossOffA1 : mossOffA2;
      const offC = i === 0 ? mossOffC0 : i === 1 ? mossOffC1 : mossOffC2;
      const radAFactor = i === 0 ? mossRadA0 : i === 1 ? mossRadA1 : mossRadA2;
      const radCFactor = i === 0 ? mossRadC0 : i === 1 ? mossRadC1 : mossRadC2;
      const rAxis = Math.max(0.85, size * radAFactor);
      const rCross = Math.min(Math.max(0.6, size * radCFactor), maxRCross);
      const faMin = mossAxisLo + rAxis;
      const faMax = Math.max(faMin, mossAxisHi - rAxis);
      const fa = clampCoord(baseAxis + offA * size * 0.12, faMin, faMax);
      const fcMin =
        effMossSide === 0
          ? mossBorderPad + rCross
          : curbLine1 + halfMortar + mossCurbPad + rCross;
      const fcMax =
        effMossSide === 0
          ? curbLine0 - halfMortar - mossCurbPad - rCross
          : size - mossBorderPad - rCross;
      const fc = clampCoord(baseCross + offC * size * 0.05, fcMin, Math.max(fcMin, fcMax));
      ctx.fillStyle = i === fleckCount - 1 ? withAlpha(p.accentMid, 0.1) : withAlpha(p.accentDark, 0.18);
      if (horiz) {
        fillLocalEllipse(ctx, x + fa, y + fc, rAxis, rCross);
      } else {
        fillLocalEllipse(ctx, x + fc, y + fa, rCross, rAxis);
      }
    }
  }

  // 8. Layer C Part 2 (size >= 16, ~34%): Subtle hairline slate fracture tucked cleanly on a
  //    causeway stone clear of joints, corner notches, curb rails, and Variant 2 key-stone frame.
  if (size >= 16 && crackRoll < 0.34) {
    const crackLipLW = Math.max(0.55, 0.7 * scale);
    const crackInkLW = Math.max(0.65, 0.85 * scale);
    const crackPad = Math.max(crackLipLW, crackInkLW) * 0.5;
    const crackLipOff = Math.min(Math.max(0.35, 0.55 * scale), size * 0.016);
    const cBandMin = size * 0.28;
    const cBandMax = size * 0.72;

    if (activeVariant === 2) {
      // Variant 2: Tuck fracture cleanly on the leading runner shoulder clear of doorway sill [0, 0.14*size],
      // tile-seam groove, notches, curb rails, and key-stone frame/lip.
      const aMin = Math.max(corrMortarW, size * 0.145) + crackInkLW * 0.5 + 0.12;
      const aMax = Math.min(ksA0 - ksPerimLW * 0.5 - 0.2, size * 0.212) - crackLipLW * 0.5 - crackLipOff;
      if (aMax > aMin) {
        const cSpan = size * 0.14;
        const c0 = cBandMin + crackCrossT * (cBandMax - cBandMin - cSpan - crackLipOff);
        const c1 = c0 + cSpan * 0.5;
        const c2 = c0 + cSpan;
        const aMid = (aMin + aMax) * 0.5;
        const aStep = Math.min(size * 0.032, (aMax - aMin) * 0.42);
        const aStart = crackStepDir > 0 ? aMid - aStep : aMid + aStep;
        const aEnd = crackStepDir > 0 ? aMid + aStep : aMid - aStep;

        ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.2);
        ctx.lineWidth = crackLipLW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + aStart + crackLipOff, y + c0 + crackLipOff);
          ctx.lineTo(x + aStart + crackLipOff, y + c1 + crackLipOff);
          ctx.lineTo(x + aEnd + crackLipOff, y + c1 + crackLipOff);
          ctx.lineTo(x + aEnd + crackLipOff, y + c2 + crackLipOff);
        } else {
          ctx.moveTo(x + c0 + crackLipOff, y + aStart + crackLipOff);
          ctx.lineTo(x + c1 + crackLipOff, y + aStart + crackLipOff);
          ctx.lineTo(x + c1 + crackLipOff, y + aEnd + crackLipOff);
          ctx.lineTo(x + c2 + crackLipOff, y + aEnd + crackLipOff);
        }
        ctx.stroke();

        ctx.strokeStyle = withAlpha(p.crackInk, 0.64);
        ctx.lineWidth = crackInkLW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + aStart, y + c0);
          ctx.lineTo(x + aStart, y + c1);
          ctx.lineTo(x + aEnd, y + c1);
          ctx.lineTo(x + aEnd, y + c2);
        } else {
          ctx.moveTo(x + c0, y + aStart);
          ctx.lineTo(x + c1, y + aStart);
          ctx.lineTo(x + c1, y + aEnd);
          ctx.lineTo(x + c2, y + aEnd);
        }
        ctx.stroke();
      }
    } else {
      // Variant 0 & Variant 1: Tuck fracture inside a stepping stone clear of all transverse joints & bevels.
      let aMin = 0;
      let aMax = 0;
      if (activeVariant === 0) {
        if (crackZoneRoll === 0) {
          aMin = Math.max(size * 0.15 + crackPad, halfMortar + lipOff + bevelStrongLW * 0.5 + crackPad + 0.35);
          aMax = ribSplit - Math.max(size * 0.08, halfMortar + crackPad + crackLipOff + 0.35);
        } else {
          aMin = ribSplit + Math.max(size * 0.09, lipOff + bevelStrongLW * 0.5 + crackPad + 0.35);
          aMax = size * 0.85 - crackPad - crackLipOff;
        }
      } else {
        aMin = course1 + bevelV1Off + bevelV1LW * 0.5 + crackPad + 0.3;
        aMax = course2 - halfMortar - crackPad - crackLipOff - 0.3;
      }

      if (aMax > aMin + 0.6) {
        const availA = aMax - aMin;
        const aSpan = Math.min(size * 0.14, availA * 0.72);
        const a0 = aMin + crackAxisT * (availA - aSpan);
        const a1 = a0 + aSpan * 0.5;
        const a2 = a0 + aSpan;
        const cStep = size * 0.045;
        const cCenter = cBandMin + cStep + crackCrossT * (cBandMax - cBandMin - cStep * 2 - crackLipOff);
        const cStart = crackStepDir > 0 ? cCenter - cStep : cCenter + cStep;
        const cEnd = crackStepDir > 0 ? cCenter + cStep : cCenter - cStep;

        ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.2);
        ctx.lineWidth = crackLipLW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + a0 + crackLipOff, y + cStart + crackLipOff);
          ctx.lineTo(x + a1 + crackLipOff, y + cStart + crackLipOff);
          ctx.lineTo(x + a1 + crackLipOff, y + cEnd + crackLipOff);
          ctx.lineTo(x + a2 + crackLipOff, y + cEnd + crackLipOff);
        } else {
          ctx.moveTo(x + cStart + crackLipOff, y + a0 + crackLipOff);
          ctx.lineTo(x + cStart + crackLipOff, y + a1 + crackLipOff);
          ctx.lineTo(x + cEnd + crackLipOff, y + a1 + crackLipOff);
          ctx.lineTo(x + cEnd + crackLipOff, y + a2 + crackLipOff);
        }
        ctx.stroke();

        ctx.strokeStyle = withAlpha(p.crackInk, 0.64);
        ctx.lineWidth = crackInkLW;
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x + a0, y + cStart);
          ctx.lineTo(x + a1, y + cStart);
          ctx.lineTo(x + a1, y + cEnd);
          ctx.lineTo(x + a2, y + cEnd);
        } else {
          ctx.moveTo(x + cStart, y + a0);
          ctx.lineTo(x + cStart, y + a1);
          ctx.lineTo(x + cEnd, y + a1);
          ctx.lineTo(x + cEnd, y + a2);
        }
        ctx.stroke();
      }
    }
  }
}

/**
 * Draws a sparse recessed courtyard floor anchor inside a 1F room flagstone (`corridorAxis === 'none'`).
 * Strictly zero-allocation, locked to `PALETTE` tokens via `FLOOR_THEMES[1].palette`, gated at
 * `size >= 12` (fine interior details at `size >= 16`), with positive painted clearances at all sizes:
 * - Variant 0 (`灯座石盘`): Recessed octagonal lantern-plinth socket with lower-right moonlit rim bevel,
 *   4 restrained cardinal tie notches (`inkDeep`/`borderSubtle`), and a faint dark-amber bronze ring.
 * - Variant 1 (`庭心矩砖`): Recessed octagonal mortise framing a sunken chamfered square compass-stone
 *   plaque (`inkDeep@0.42`), top-left moonlit bevel (`borderStrong@0.24`), central cross, and 4 corner pins.
 */
function drawCourtyardPlinthAnchor(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  x: number,
  y: number,
  size: number,
  scale: number,
  mortarW: number,
  variant: 0 | 1,
): void {
  const cx = x + size * 0.5;
  const cy = y + size * 0.5;
  const rimLW = Math.max(0.45, 0.9 * scale);
  const bevelLW = Math.max(0.45, 0.85 * scale);

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  if (variant === 0) {
    // Variant A: Recessed octagonal lantern-plinth socket (灯座石盘).
    const sockPad = size * 0.2;
    const sockCh = size * 0.375;
    const stepInset = Math.max(size * 0.048, (rimLW + bevelLW) * 0.5 + 0.35);
    const stepPad = sockPad + stepInset;
    const stepCh = sockCh + stepInset * 0.41421356;

    // 1. Sunken octagonal socket pit bed (grounded floorBase + inkDeep@0.72 -> L = 0.0080).
    traceCourtyardOctagon(ctx, x, y, size, sockPad, sockCh);
    ctx.fillStyle = p.floorBase;
    ctx.fill();
    ctx.fillStyle = withAlpha(p.wallShadowInk, 0.72);
    ctx.fill();

    // 2. Crisp incised outer octagonal socket rim groove.
    ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.86);
    ctx.lineWidth = rimLW;
    ctx.stroke();

    // 3. Recessed inner octagonal plinth seat terrace (grounded floorBase + inkDeep@0.52 -> L = 0.0086).
    traceCourtyardOctagon(ctx, x, y, size, stepPad, stepCh);
    ctx.fillStyle = p.floorBase;
    ctx.fill();
    ctx.fillStyle = withAlpha(p.wallShadowInk, 0.52);
    ctx.fill();

    // 4. Lower-right recessed socket moonlit bevel catchlight strictly inside the outer rim.
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.32);
    ctx.lineWidth = bevelLW;
    ctx.beginPath();
    ctx.moveTo(x + size - stepPad, y + stepCh);
    ctx.lineTo(x + size - stepPad, y + size - stepCh);
    ctx.lineTo(x + size - stepCh, y + size - stepPad);
    ctx.lineTo(x + stepCh, y + size - stepPad);
    ctx.stroke();

    // 4b. Upper-left tarnished-amber brazier terrace inlay opposite the moonlit bevel (lanternCoreMuted@0.07).
    const inlayLW = Math.max(0.42, 0.78 * scale);
    const trimA = Math.max(0.42, size * 0.022);
    ctx.strokeStyle = withAlpha(p.lanternCoreMuted, 0.07);
    ctx.lineWidth = inlayLW;
    ctx.beginPath();
    ctx.moveTo(x + stepPad, y + size - stepCh - trimA);
    ctx.lineTo(x + stepPad, y + stepCh);
    ctx.lineTo(x + stepCh, y + stepPad);
    ctx.lineTo(x + size - stepCh - trimA, y + stepPad);
    ctx.stroke();

    // 5. Fine interior detail gated strictly at size >= 16: 4 cardinal tie notches + weathered bronze ring.
    if (size >= 16) {
      const bIn = Math.min(mortarW * 0.9, size * 0.12);
      const outerBevelHalf = Math.max(0.8, 0.95 * scale) * 0.5;
      const rSock = size * 0.5 - sockPad;
      const rStart = rSock + rimLW * 0.5 + Math.max(0.35, 0.6 * scale);
      const rEnd = Math.min(rSock + size * 0.09, size * 0.5 - bIn - outerBevelHalf - 0.35);

      if (rEnd > rStart + 0.3) {
        const notchDarkLW = Math.max(0.45, 0.9 * scale);
        const notchLightLW = Math.max(0.45, 0.8 * scale);
        const notchLip = Math.max((notchDarkLW + notchLightLW) * 0.5 + 0.28, 0.95 * scale);

        // Subtle lower/right catchlight lip alongside the 4 cardinal masonry tie notches.
        ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.44);
        ctx.lineWidth = notchLightLW;
        ctx.beginPath();
        ctx.moveTo(cx + notchLip, cy - rEnd);
        ctx.lineTo(cx + notchLip, cy - rStart);
        ctx.moveTo(cx + notchLip, cy + rStart);
        ctx.lineTo(cx + notchLip, cy + rEnd);
        ctx.moveTo(cx - rEnd, cy + notchLip);
        ctx.lineTo(cx - rStart, cy + notchLip);
        ctx.moveTo(cx + rStart, cy + notchLip);
        ctx.lineTo(cx + rEnd, cy + notchLip);
        ctx.stroke();

        // Carved dark cardinal tie notches anchoring the octagonal lantern-plinth into the flagstone.
        ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.84);
        ctx.lineWidth = notchDarkLW;
        ctx.beginPath();
        ctx.moveTo(cx, cy - rEnd);
        ctx.lineTo(cx, cy - rStart);
        ctx.moveTo(cx, cy + rStart);
        ctx.lineTo(cx, cy + rEnd);
        ctx.moveTo(cx - rEnd, cy);
        ctx.lineTo(cx - rStart, cy);
        ctx.moveTo(cx + rStart, cy);
        ctx.lineTo(cx + rEnd, cy);
        ctx.stroke();
      }

      // Faint weathered dark-amber bronze lantern-seat ring (withAlpha(PALETTE.amberMuted, 0.24)).
      const ringLW = Math.max(0.5, 1.0 * scale);
      const rRing = size * 0.165;
      ctx.strokeStyle = withAlpha(p.lanternCoreMuted, 0.24);
      ctx.lineWidth = ringLW;
      ctx.beginPath();
      ctx.arc(cx, cy, rRing, 0, Math.PI * 2);
      ctx.stroke();

      // 4 tarnished-amber inner brazier lugs strictly between dowel well & bronze ring (lanternCoreMuted@0.07).
      const lugR0 = size * 0.078;
      const lugR1 = size * 0.128;
      ctx.strokeStyle = withAlpha(p.lanternCoreMuted, 0.07);
      ctx.lineWidth = inlayLW;
      ctx.beginPath();
      ctx.moveTo(cx, cy - lugR1);
      ctx.lineTo(cx, cy - lugR0);
      ctx.moveTo(cx, cy + lugR0);
      ctx.lineTo(cx, cy + lugR1);
      ctx.moveTo(cx - lugR1, cy);
      ctx.lineTo(cx - lugR0, cy);
      ctx.moveTo(cx + lugR0, cy);
      ctx.lineTo(cx + lugR1, cy);
      ctx.stroke();

      // Recessed central lantern-post dowel well strictly clear of the bronze ring.
      const rWell = size * 0.055;
      ctx.fillStyle = withAlpha(p.wallShadowInk, 0.88);
      ctx.beginPath();
      ctx.arc(cx, cy, rWell, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  // Variant B: Chiseled courtyard compass-stone (庭心矩砖) — sunken chamfered square-in-octagon plaque.
  const mortPad = size * 0.19;
  const mortCh = size * 0.345;
  const plaqueLW = Math.max(0.45, 0.9 * scale);
  const sqPad = size * 0.285;
  const sqCh = sqPad + size * 0.048;
  const bevInset = Math.max(size * 0.028, (plaqueLW + bevelLW) * 0.5 + 0.28);
  const bevPad = sqPad + bevInset;
  const bevCh = sqCh + bevInset * 0.41421356;

  // 1. Sunken outer octagonal mortise bed (grounded floorBase + inkDeep@0.72 -> L = 0.0080).
  traceCourtyardOctagon(ctx, x, y, size, mortPad, mortCh);
  ctx.fillStyle = p.floorBase;
  ctx.fill();
  ctx.fillStyle = withAlpha(p.wallShadowInk, 0.72);
  ctx.fill();

  // 2. Crisp incised outer octagonal mortise rim groove.
  ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.86);
  ctx.lineWidth = rimLW;
  ctx.stroke();

  // 3. Sunken chamfered square compass-stone plaque face (grounded floorBase + inkDeep@0.42 -> L = 0.0088).
  traceCourtyardOctagon(ctx, x, y, size, sqPad, sqCh);
  ctx.fillStyle = p.floorBase;
  ctx.fill();
  ctx.fillStyle = withAlpha(p.wallShadowInk, 0.42);
  ctx.fill();

  // 4. Crisp incised chamfered square plaque perimeter groove.
  ctx.strokeStyle = withAlpha(p.crackInk, 0.78);
  ctx.lineWidth = plaqueLW;
  ctx.stroke();

  // 5. Top-left moonlit bevel catchlight strictly inside the chamfered square plaque (borderStrong@0.16).
  ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.16);
  ctx.lineWidth = bevelLW;
  ctx.beginPath();
  ctx.moveTo(x + bevPad, y + size - bevCh);
  ctx.lineTo(x + bevPad, y + bevCh);
  ctx.lineTo(x + bevCh, y + bevPad);
  ctx.lineTo(x + size - bevCh, y + bevPad);
  ctx.stroke();

  // 5b. Lower-right tarnished-amber bezel inlay strictly inside the plaque clear of outline & pins (lanternCoreMuted@0.07).
  const inlayLWB = Math.max(0.42, 0.78 * scale);
  const inlayInsetB = Math.max(size * 0.031, (plaqueLW + inlayLWB) * 0.5 + 0.34);
  const inPadB = sqPad + inlayInsetB;
  const inChB = sqCh + inlayInsetB * 0.41421356;
  const trimB = Math.max(0.38, size * 0.018);
  ctx.strokeStyle = withAlpha(p.lanternCoreMuted, 0.07);
  ctx.lineWidth = inlayLWB;
  ctx.beginPath();
  ctx.moveTo(x + size - inPadB, y + inChB + trimB);
  ctx.lineTo(x + size - inPadB, y + size - inChB);
  ctx.lineTo(x + size - inChB, y + size - inPadB);
  ctx.lineTo(x + inChB + trimB, y + size - inPadB);
  ctx.stroke();

  // 6. Fine interior detail gated strictly at size >= 16: incised center compass cross, 4 corner pins & 4 mortise-moat ticks.
  if (size >= 16) {
    // 4 diagonal tarnished-amber mortise-moat corner ticks strictly clearing mortise rim & square plaque outline.
    const mA = size * 0.258;
    const mB = size * 0.318;
    ctx.strokeStyle = withAlpha(p.lanternCoreMuted, 0.07);
    ctx.lineWidth = inlayLWB;
    ctx.beginPath();
    ctx.moveTo(x + mA, y + mB);
    ctx.lineTo(x + mB, y + mA);
    ctx.moveTo(x + size - mB, y + mA);
    ctx.lineTo(x + size - mA, y + mB);
    ctx.moveTo(x + mA, y + size - mB);
    ctx.lineTo(x + mB, y + size - mA);
    ctx.moveTo(x + size - mB, y + size - mA);
    ctx.lineTo(x + size - mA, y + size - mB);
    ctx.stroke();
    const crossArm = size * 0.095;
    const crossLW = Math.max(0.45, 0.85 * scale);
    ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.82);
    ctx.lineWidth = crossLW;
    ctx.beginPath();
    ctx.moveTo(cx - crossArm, cy);
    ctx.lineTo(cx + crossArm, cy);
    ctx.moveTo(cx, cy - crossArm);
    ctx.lineTo(cx, cy + crossArm);
    ctx.stroke();

    const pinOff = size * 0.1;
    const pinR = Math.max(0.5, size * 0.021);
    const pinHeadR = pinR * 0.58;
    const px0 = cx - pinOff;
    const px1 = cx + pinOff;
    const py0 = cy - pinOff;
    const py1 = cy + pinOff;

    // Batched 4 recessed corner pin collars (zero-allocation scalar diamond paths).
    ctx.fillStyle = withAlpha(p.wallShadowInk, 0.84);
    ctx.beginPath();
    ctx.moveTo(px0, py0 - pinR);
    ctx.lineTo(px0 + pinR, py0);
    ctx.lineTo(px0, py0 + pinR);
    ctx.lineTo(px0 - pinR, py0);
    ctx.closePath();

    ctx.moveTo(px1, py0 - pinR);
    ctx.lineTo(px1 + pinR, py0);
    ctx.lineTo(px1, py0 + pinR);
    ctx.lineTo(px1 - pinR, py0);
    ctx.closePath();

    ctx.moveTo(px0, py1 - pinR);
    ctx.lineTo(px0 + pinR, py1);
    ctx.lineTo(px0, py1 + pinR);
    ctx.lineTo(px0 - pinR, py1);
    ctx.closePath();

    ctx.moveTo(px1, py1 - pinR);
    ctx.lineTo(px1 + pinR, py1);
    ctx.lineTo(px1, py1 + pinR);
    ctx.lineTo(px1 - pinR, py1);
    ctx.closePath();
    ctx.fill();

    // Batched 4 subtle moonlit corner pin stud heads.
    ctx.fillStyle = withAlpha(p.wallTrimSubtle, 0.36);
    ctx.beginPath();
    ctx.moveTo(px0, py0 - pinHeadR);
    ctx.lineTo(px0 + pinHeadR, py0);
    ctx.lineTo(px0, py0 + pinHeadR);
    ctx.lineTo(px0 - pinHeadR, py0);
    ctx.closePath();

    ctx.moveTo(px1, py0 - pinHeadR);
    ctx.lineTo(px1 + pinHeadR, py0);
    ctx.lineTo(px1, py0 + pinHeadR);
    ctx.lineTo(px1 - pinHeadR, py0);
    ctx.closePath();

    ctx.moveTo(px0, py1 - pinHeadR);
    ctx.lineTo(px0 + pinHeadR, py1);
    ctx.lineTo(px0, py1 + pinHeadR);
    ctx.lineTo(px0 - pinHeadR, py1);
    ctx.closePath();

    ctx.moveTo(px1, py1 - pinHeadR);
    ctx.lineTo(px1 + pinHeadR, py1);
    ctx.lineTo(px1, py1 + pinHeadR);
    ctx.lineTo(px1 - pinHeadR, py1);
    ctx.closePath();
    ctx.fill();
  }
}

/**
 * 1F · 残灯外庭 (Outer Lantern Courtyard — `flagstone`):
 * - Rooms (`corridorAxis === 'none'`): Octagonal / chamfered moonlit courtyard stone paving slabs
 *   with recessed corner lozenge inlays (`±0.42` tile inset corners), sparse (~27%, parity-gated)
 *   recessed octagonal lantern-plinth & compass-stone room anchors, and subtle deterministic
 *   courtyard moss/slate variation, driven strictly by locked `PALETTE` tokens.
 * - Corridors (`horizontal` | `vertical`): Flanking stone-curb gutter seams along corridor walls
 *   paired with spaced chamfered stepping-stone joint ribs ("stone garden walk / outer causeway").
 */
function drawCourtyardFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  corridorAxis: CorridorAxis = 'none',
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  const halfMortar = mortarW * 0.5;
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_1, 'floor:f1:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  if (corridorAxis === 'horizontal' || corridorAxis === 'vertical') {
    drawCourtyardCorridor(
      ctx,
      theme,
      gridX,
      gridY,
      x,
      y,
      size,
      scale,
      mortarW,
      corridorAxis === 'horizontal',
    );
    return;
  }

  const parity = (gridX + gridY) & 1;
  const washRoll = pickWashAlpha();
  const slateTintRoll = nextTileRng();
  const lozengeMossRoll = nextTileRng();
  const innerFrameRoll = nextTileRng();
  const crackRoll = nextTileRng();
  const mossRoll = nextTileRng();

  // Sparse parity-gated recessed courtyard anchor (~27%, zero cardinal adjacency),
  // derived from an independent zero-allocation hash so plain-flagstone nextTileRng() streams stay untouched.
  let plinthVariant: -1 | 0 | 1 = -1;
  if (parity === 0) {
    let plinthHash =
      (hashGridSeed(SEED_PREFIX_COURTYARD_PLINTH, 'floor:f1:plinth:', gridX, gridY) + 0x6d2b79f5) >>> 0;
    plinthHash = Math.imul(plinthHash ^ (plinthHash >>> 15), 1 | plinthHash);
    plinthHash = (plinthHash + Math.imul(plinthHash ^ (plinthHash >>> 7), 61 | plinthHash)) ^ plinthHash;
    plinthHash = (plinthHash ^ (plinthHash >>> 14)) >>> 0;
    if ((plinthHash & 0xff) < 136) {
      plinthVariant = ((plinthHash >>> 8) & 1) === 0 ? 0 : 1;
    }
  }

  const pad = Math.min(halfMortar, size * 0.1);
  const ch = Math.min(size * 0.49, Math.max(pad + size * 0.01, size * 0.235));
  const bedLeg = Math.min(size * 0.5, ch + pad);
  const gxInt = Math.floor(gridX);
  const gyInt = Math.floor(gridY);
  const qx = ((gxInt % 2) + 2) % 2;
  const qy = ((gyInt % 2) + 2) % 2;
  const courtBias = (((Math.floor(gxInt / 2) + Math.floor(gyInt / 2)) % 2) + 2) % 2;

  // 1. Recessed corner keystone mortar beds seamlessly meeting the 4 chamfered corners of the octagonal slab.
  //    Recessed 2x2 bays (courtBias === 1) deepen the 4 corner triangles first with solid abyssBg;
  //    raised 2x2 bays (courtBias === 0, size >= 24) lift corner beds with solid floorWash before crackInk@0.42.
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + bedLeg, y);
  ctx.lineTo(x, y + bedLeg);
  ctx.closePath();
  ctx.moveTo(x + size, y);
  ctx.lineTo(x + size - bedLeg, y);
  ctx.lineTo(x + size, y + bedLeg);
  ctx.closePath();
  ctx.moveTo(x, y + size);
  ctx.lineTo(x + bedLeg, y + size);
  ctx.lineTo(x, y + size - bedLeg);
  ctx.closePath();
  ctx.moveTo(x + size, y + size);
  ctx.lineTo(x + size - bedLeg, y + size);
  ctx.lineTo(x + size, y + size - bedLeg);
  ctx.closePath();
  if (courtBias === 1) {
    ctx.fillStyle = p.abyssBg;
    ctx.fill();
  } else if (size >= 24) {
    ctx.fillStyle = p.floorWash;
    ctx.fill();
  }
  ctx.fillStyle = withAlpha(p.crackInk, 0.42);
  ctx.fill();

  // 2. Raised vs recessed 2x2 octagonal courtyard stone paving slab with dual-tone opening elevation (size >= 24).
  if (courtBias === 0) {
    traceCourtyardOctagon(ctx, x, y, size, pad, ch);
    ctx.fillStyle = p.floorWash;
    ctx.fill();
    if (size >= 24) {
      const apronMin = size * 0.24;
      const apronMax = size * 0.76;
      const hY0 = qy === 0 ? y + size * 0.06 : y + size * 0.82;
      const hY1 = qy === 0 ? y + size * 0.18 : y + size * 0.94;
      const vX0 = qx === 0 ? x + size * 0.06 : x + size * 0.82;
      const vX1 = qx === 0 ? x + size * 0.18 : x + size * 0.94;
      const hx = qx === 0 ? x + size : x;
      const hy = qy === 0 ? y + size : y;
      const sx = qx === 0 ? -1 : 1;
      const sy = qy === 0 ? -1 : 1;
      const chA = size * 0.04;
      const chB = size * 0.24;
      const chC = size * 0.5;

      // Single batched warm weathered lantern-hearth ochre pass: outer coping aprons + inner 2x2 hub chevron.
      ctx.fillStyle = COURTYARD_ARCHITECTURE_PIGMENTS.lanternStone;
      ctx.beginPath();
      ctx.moveTo(x + apronMin, hY0);
      ctx.lineTo(x + apronMax, hY0);
      ctx.lineTo(x + apronMax, hY1);
      ctx.lineTo(x + apronMin, hY1);
      closeSubpathOrLineTo(ctx, x + apronMin, hY0);

      ctx.moveTo(vX0, y + apronMin);
      ctx.lineTo(vX1, y + apronMin);
      ctx.lineTo(vX1, y + apronMax);
      ctx.lineTo(vX0, y + apronMax);
      closeSubpathOrLineTo(ctx, vX0, y + apronMin);

      ctx.moveTo(hx + sx * chB, hy + sy * chA);
      ctx.lineTo(hx + sx * chC, hy + sy * chA);
      ctx.lineTo(hx + sx * chA, hy + sy * chC);
      ctx.lineTo(hx + sx * chA, hy + sy * chB);
      closeSubpathOrLineTo(ctx, hx + sx * chB, hy + sy * chA);
      ctx.fill();
    }
  } else if (size >= 24) {
    // Recessed 2x2 stepped nocturnal rain-well basin: outer floorBase step rim + sunken courtyardBasin well + hub chevron.
    traceCourtyardOctagon(ctx, x, y, size, pad, ch);
    ctx.fillStyle = p.floorBase;
    ctx.fill();

    traceCourtyardOctagon(ctx, x, y, size, size * 0.14, size * 0.28);
    ctx.fillStyle = COURTYARD_ARCHITECTURE_PIGMENTS.courtyardBasin;
    ctx.fill();

    const hx = qx === 0 ? x + size : x;
    const hy = qy === 0 ? y + size : y;
    const sx = qx === 0 ? -1 : 1;
    const sy = qy === 0 ? -1 : 1;
    const chA = size * 0.04;
    const chB = size * 0.24;
    const chC = size * 0.36;
    ctx.fillStyle = COURTYARD_ARCHITECTURE_PIGMENTS.lanternStone;
    ctx.beginPath();
    ctx.moveTo(hx + sx * chB, hy + sy * chA);
    ctx.lineTo(hx + sx * chC, hy + sy * chA);
    ctx.lineTo(hx + sx * chA, hy + sy * chC);
    ctx.lineTo(hx + sx * chA, hy + sy * chB);
    closeSubpathOrLineTo(ctx, hx + sx * chB, hy + sy * chA);
    ctx.fill();
  } else {
    const slabWash = washRoll > 0 ? washRoll : parity === 0 ? 0.28 : 0;
    if (slabWash > 0) {
      traceCourtyardOctagon(ctx, x, y, size, pad, ch);
      ctx.fillStyle = withAlpha(p.floorWash, slabWash);
      ctx.fill();
    }
  }
  // Subtle moonlit weathered-slate tint on ~24% of slabs (stacked over floorWash stays L <= 0.0202 <= 0.022).
  if (slateTintRoll < 0.24) {
    traceCourtyardOctagon(ctx, x, y, size, pad, ch);
    ctx.fillStyle = withAlpha(p.wallCap, 0.14);
    ctx.fill();
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 3. Upper-left moonlit bevel along the octagonal courtyard chamfer shoulders.
  if (size >= 8) {
    const bIn = Math.min(mortarW * 0.9, size * 0.12);
    const bCh = ch + bIn * 0.4;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.015);
    ctx.lineWidth = Math.max(0.8, 0.95 * scale);
    ctx.beginPath();
    ctx.moveTo(x + bIn, y + size - bCh);
    ctx.lineTo(x + bIn, y + bCh);
    ctx.lineTo(x + bCh, y + bIn);
    ctx.lineTo(x + size - bCh, y + bIn);
    ctx.lineTo(x + size - bIn, y + bCh);
    ctx.stroke();

    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.008);
    ctx.lineWidth = Math.max(0.75, 0.9 * scale);
    ctx.beginPath();
    ctx.moveTo(x + bIn, y + bCh);
    ctx.lineTo(x + bCh, y + bIn);
    ctx.lineTo(x + size - bCh, y + bIn);
    ctx.stroke();
  }

  // 3b. 2x2 Stepped Courtyard Bay Border Molding + Inner Center-Rosette Brazier Chamfer (size >= 24):
  //     Twin stepped outer bay segments [0.252..0.412] & [0.588..0.748] leave a centered spout gap
  //     clearing Variant A cardinal tie notches, while the 45-degree hub shoulder bar completes an
  //     octagonal courtyard brazier rosette across every 2x2 bay center with zero extra rgba() tokens.
  if (size >= 24) {
    const segA0 = size * 0.252;
    const segA1 = size * 0.412;
    const segB0 = size * 0.588;
    const segB1 = size * 0.748;
    const bayGrooveOff = size * 0.132;
    const bayTrimOff = size * 0.096;
    const bayEdgeYGroove = qy === 0 ? y + bayGrooveOff : y + size - bayGrooveOff;
    const bayEdgeXGroove = qx === 0 ? x + bayGrooveOff : x + size - bayGrooveOff;
    const bayEdgeYTrim = qy === 0 ? y + bayTrimOff : y + size - bayTrimOff;
    const bayEdgeXTrim = qx === 0 ? x + bayTrimOff : x + size - bayTrimOff;

    // Recessed outer 2x2 bay drainage step groove (solid abyssBg).
    ctx.strokeStyle = p.abyssBg;
    ctx.lineWidth = size * 0.022;
    ctx.beginPath();
    ctx.moveTo(x + segA0, bayEdgeYGroove);
    ctx.lineTo(x + segA1, bayEdgeYGroove);
    ctx.moveTo(x + segB0, bayEdgeYGroove);
    ctx.lineTo(x + segB1, bayEdgeYGroove);
    ctx.moveTo(bayEdgeXGroove, y + segA0);
    ctx.lineTo(bayEdgeXGroove, y + segA1);
    ctx.moveTo(bayEdgeXGroove, y + segB0);
    ctx.lineTo(bayEdgeXGroove, y + segB1);
    ctx.stroke();

    // Outer 2x2 bay courtyard trim fillet (warm brazier-charcoal on raised bays, mossy slate on recessed).
    ctx.strokeStyle =
      courtBias === 0
        ? COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder
        : COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder;
    ctx.lineWidth = size * 0.024;
    ctx.beginPath();
    ctx.moveTo(x + segA0, bayEdgeYTrim);
    ctx.lineTo(x + segA1, bayEdgeYTrim);
    ctx.moveTo(x + segB0, bayEdgeYTrim);
    ctx.lineTo(x + segB1, bayEdgeYTrim);
    ctx.moveTo(bayEdgeXTrim, y + segA0);
    ctx.lineTo(bayEdgeXTrim, y + segA1);
    ctx.moveTo(bayEdgeXTrim, y + segB0);
    ctx.lineTo(bayEdgeXTrim, y + segB1);
    ctx.stroke();

    // Inner 2x2 bay hub 45-degree center-rosette brazier chamfer bar.
    const roA = size * 0.104;
    const roB = size * 0.276;
    const roX0 = qx === 0 ? x + size - roA : x + roA;
    const roY0 = qy === 0 ? y + size - roB : y + roB;
    const roX1 = qx === 0 ? x + size - roB : x + roB;
    const roY1 = qy === 0 ? y + size - roA : y + roA;
    ctx.strokeStyle = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    ctx.lineWidth = size * 0.022;
    ctx.beginPath();
    ctx.moveTo(roX0, roY0);
    ctx.lineTo(roX1, roY1);
    ctx.stroke();
  }

  // 4. Quiet secondary inner octagonal courtyard framing hairline (~44% of plain room slabs).
  if (plinthVariant === -1 && size >= 16 && innerFrameRoll < 0.44) {
    const inPad = size * 0.2;
    const inCh = size * 0.32;
    traceCourtyardOctagon(ctx, x, y, size, inPad, inCh);
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.34);
    ctx.lineWidth = Math.max(0.7, 0.8 * scale);
    ctx.stroke();
  }

  // 5. Crisp incised octagonal perimeter mortar groove.
  traceCourtyardOctagon(ctx, x, y, size, pad, ch);
  ctx.strokeStyle = withAlpha(p.crackInk, 0.72);
  ctx.lineWidth = Math.min(mortarW, size * 0.2);
  ctx.stroke();

  // 6. Recessed corner lozenge inlays centered at ±0.42 tile inset corners (0.08 & 0.92),
  //    sized (lozR = 0.048) to clear the ch = 0.235 chamfer mortar groove cleanly with zero collision.
  if (size >= 8) {
    const cx = x + size * 0.5;
    const cy = y + size * 0.5;
    const lozOff = size * 0.42;
    const lozR = size * 0.048;
    const lx0 = cx - lozOff;
    const lx1 = cx + lozOff;
    const ly0 = cy - lozOff;
    const ly1 = cy + lozOff;

    // Single batched diamond lozenge fill across all 4 inset corners.
    ctx.fillStyle =
      lozengeMossRoll < 0.36 ? withAlpha(p.accentDark, 0.07) : withAlpha(p.wallTrimSubtle, 0.09);
    ctx.beginPath();
    ctx.moveTo(lx0, ly0 - lozR);
    ctx.lineTo(lx0 + lozR, ly0);
    ctx.lineTo(lx0, ly0 + lozR);
    ctx.lineTo(lx0 - lozR, ly0);
    ctx.closePath();

    ctx.moveTo(lx1, ly0 - lozR);
    ctx.lineTo(lx1 + lozR, ly0);
    ctx.lineTo(lx1, ly0 + lozR);
    ctx.lineTo(lx1 - lozR, ly0);
    ctx.closePath();

    ctx.moveTo(lx0, ly1 - lozR);
    ctx.lineTo(lx0 + lozR, ly1);
    ctx.lineTo(lx0, ly1 + lozR);
    ctx.lineTo(lx0 - lozR, ly1);
    ctx.closePath();

    ctx.moveTo(lx1, ly1 - lozR);
    ctx.lineTo(lx1 + lozR, ly1);
    ctx.lineTo(lx1, ly1 + lozR);
    ctx.lineTo(lx1 - lozR, ly1);
    ctx.closePath();
    ctx.fill();

    // Moonlit upper-left lozenge bevel highlight (0.03 keeps 1F room/corridor wallTrimStrong tokens disjoint & Protan AA >= 4.5:1).
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.03);
    ctx.lineWidth = Math.max(0.7, 0.8 * scale);
    ctx.beginPath();
    ctx.moveTo(lx0 - lozR, ly0);
    ctx.lineTo(lx0, ly0 - lozR);
    ctx.lineTo(lx0 + lozR, ly0);
    ctx.moveTo(lx1 - lozR, ly0);
    ctx.lineTo(lx1, ly0 - lozR);
    ctx.lineTo(lx1 + lozR, ly0);
    ctx.moveTo(lx0 - lozR, ly1);
    ctx.lineTo(lx0, ly1 - lozR);
    ctx.lineTo(lx0 + lozR, ly1);
    ctx.moveTo(lx1 - lozR, ly1);
    ctx.lineTo(lx1, ly1 - lozR);
    ctx.lineTo(lx1 + lozR, ly1);
    ctx.stroke();

    // Recessed lower-right lozenge shadow edge.
    ctx.strokeStyle = withAlpha(p.crackInk, 0.68);
    ctx.lineWidth = Math.max(0.7, 0.8 * scale);
    ctx.beginPath();
    ctx.moveTo(lx0 - lozR, ly0);
    ctx.lineTo(lx0, ly0 + lozR);
    ctx.lineTo(lx0 + lozR, ly0);
    ctx.moveTo(lx1 - lozR, ly0);
    ctx.lineTo(lx1, ly0 + lozR);
    ctx.lineTo(lx1 + lozR, ly0);
    ctx.moveTo(lx0 - lozR, ly1);
    ctx.lineTo(lx0, ly1 + lozR);
    ctx.lineTo(lx0 + lozR, ly1);
    ctx.moveTo(lx1 - lozR, ly1);
    ctx.lineTo(lx1, ly1 + lozR);
    ctx.lineTo(lx1 + lozR, ly1);
    ctx.stroke();
  }

  // Sparse recessed courtyard room anchor (skips anchor below 12px; returns to avoid crack/moss collisions).
  if (plinthVariant !== -1) {
    if (size >= 12) {
      drawCourtyardPlinthAnchor(ctx, p, x, y, size, scale, mortarW, plinthVariant);
    }
    return;
  }

  // 7. Subtle weathered stone hairline crack (~22%, zero-allocation scalar path).
  if (size >= 12 && crackRoll < 0.22) {
    const cornerPick = Math.floor(nextTileRng() * 4);
    const p0x = cornerPick === 0 || cornerPick === 2 ? x + ch * 0.55 : x + size - ch * 0.55;
    const p0y = cornerPick === 0 || cornerPick === 1 ? y + ch * 0.55 : y + size - ch * 0.55;
    const dirX = cornerPick === 0 || cornerPick === 2 ? 1 : -1;
    const dirY = cornerPick === 0 || cornerPick === 1 ? 1 : -1;
    const p1x = clampCoord(p0x + dirX * size * (0.09 + nextTileRng() * 0.06), x + mortarW, x + size - mortarW);
    const p1y = clampCoord(p0y + dirY * size * (0.06 + nextTileRng() * 0.06), y + mortarW, y + size - mortarW);
    const p2x = clampCoord(p1x + dirX * size * (0.08 + nextTileRng() * 0.07), x + mortarW, x + size - mortarW);
    const p2y = clampCoord(p1y + dirY * size * (0.07 + nextTileRng() * 0.06), y + mortarW, y + size - mortarW);
    const hasFork = nextTileRng() < 0.45;
    const fkX = clampCoord(p1x + dirX * size * 0.06, x + mortarW, x + size - mortarW);
    const fkY = clampCoord(p1y - dirY * size * 0.05, y + mortarW, y + size - mortarW);

    const lipOff = 0.65 * scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.22);
    ctx.lineWidth = Math.max(0.7, 0.8 * scale);
    ctx.beginPath();
    ctx.moveTo(p0x + lipOff, p0y + lipOff);
    ctx.lineTo(p1x + lipOff, p1y + lipOff);
    ctx.lineTo(p2x + lipOff, p2y + lipOff);
    ctx.stroke();

    ctx.strokeStyle = withAlpha(p.crackInk, 0.56);
    ctx.lineWidth = Math.max(0.75, 0.95 * scale);
    ctx.beginPath();
    ctx.moveTo(p0x, p0y);
    ctx.lineTo(p1x, p1y);
    ctx.lineTo(p2x, p2y);
    if (hasFork) {
      ctx.moveTo(p1x, p1y);
      ctx.lineTo(fkX, fkY);
    }
    ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
  }

  // 8. Subtle courtyard jade-moss flecks tucked along octagonal chamfer mortar seams (~26%).
  if (size >= 12 && mossRoll < 0.26) {
    const seamPick = Math.floor(nextTileRng() * 4);
    const seamMid = bedLeg * 0.5;
    const mx = seamPick === 0 || seamPick === 2 ? x + seamMid : x + size - seamMid;
    const my = seamPick === 0 || seamPick === 1 ? y + seamMid : y + size - seamMid;
    const fleckCount = 3 + Math.floor(nextTileRng() * 2);
    for (let i = 0; i < fleckCount; i += 1) {
      const fx = clampCoord(mx + (nextTileRng() - 0.5) * size * 0.14, x + size * 0.08, x + size * 0.92);
      const fy = clampCoord(my + (nextTileRng() - 0.5) * size * 0.14, y + size * 0.08, y + size * 0.92);
      const rx = Math.max(0.8, size * (0.02 + nextTileRng() * 0.022));
      const ry = Math.max(0.7, size * (0.015 + nextTileRng() * 0.018));
      ctx.fillStyle =
        i === fleckCount - 1 ? withAlpha(p.accentMid, 0.02) : withAlpha(p.accentDark, 0.04);
      fillLocalEllipse(ctx, fx, fy, rx, ry);
    }
  }
}

function traceBellCorridorStandingArc(
  ctx: CanvasRenderingContext2D,
  horiz: boolean,
  edge: 0 | 1,
  x: number,
  y: number,
  size: number,
  half: number,
  r: number,
): void {
  if (horiz) {
    const cy = y + half;
    if (edge === 0) {
      ctx.moveTo(x + r * BELL_CORRIDOR_WAVE_COS, cy - r * BELL_CORRIDOR_WAVE_SIN);
      ctx.arc(x, cy, r, -BELL_CORRIDOR_WAVE_SWEEP, BELL_CORRIDOR_WAVE_SWEEP);
    } else {
      ctx.moveTo(x + size - r * BELL_CORRIDOR_WAVE_COS, cy + r * BELL_CORRIDOR_WAVE_SIN);
      ctx.arc(x + size, cy, r, Math.PI - BELL_CORRIDOR_WAVE_SWEEP, Math.PI + BELL_CORRIDOR_WAVE_SWEEP);
    }
  } else {
    const cx = x + half;
    if (edge === 0) {
      ctx.moveTo(cx + r * BELL_CORRIDOR_WAVE_SIN, y + r * BELL_CORRIDOR_WAVE_COS);
      ctx.arc(cx, y, r, Math.PI * 0.5 - BELL_CORRIDOR_WAVE_SWEEP, Math.PI * 0.5 + BELL_CORRIDOR_WAVE_SWEEP);
    } else {
      ctx.moveTo(cx - r * BELL_CORRIDOR_WAVE_SIN, y + size - r * BELL_CORRIDOR_WAVE_COS);
      ctx.arc(cx, y + size, r, Math.PI * 1.5 - BELL_CORRIDOR_WAVE_SWEEP, Math.PI * 1.5 + BELL_CORRIDOR_WAVE_SWEEP);
    }
  }
}

/**
 * 5F · 幽鸣钟廊 acoustic corridor (`bell_arc` with `corridorAxis !== 'none'`):
 * Flanking recessed sound-chambers bordered by continuous parallel bronze-amethyst acoustic
 * guide rails framing a dark obsidian-amethyst nave inscribed with directional standing-wave
 * bell-harmonic arcs (strictly bounded inside the tile and nave [0.18..0.82]) and restrained
 * chime-blue / ember-brass harmonic filament highlights continuous across adjacent corridor seams.
 */
function drawBellGalleryCorridor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  scale: number,
  mortarW: number,
  horiz: boolean,
): void {
  const p = theme.palette;
  const chamberW = size * 0.15;
  const rail0 = size * 0.15;
  const rail1 = size * 0.85;
  const guide0 = size * 0.16;
  const guide1 = size * 0.84;
  const naveStart = size * 0.16;
  const naveSpan = size * 0.68;
  const half = size * 0.5;
  const corrMortarW = Math.min(mortarW, size * 0.3);

  // Draw all per-tile RNG rolls upfront so tile feature selection is invariant across tile sizes.
  const washRoll = nextTileRng();
  const wash = washRoll < 0.4 ? 0.28 : 0.56;
  const baffleLowRatio = 0.2 + nextTileRng() * 0.24;
  const baffleHighRatio = 0.56 + nextTileRng() * 0.24;
  const baffleFlip = nextTileRng() < 0.5;
  const fractureRoll = nextTileRng();
  const fractureSide = nextTileRng() < 0.5 ? 0 : 1;
  const fractureAxisT = nextTileRng();
  const fractureStepDir = nextTileRng() < 0.5 ? -1 : 1;
  const patinaRoll = nextTileRng();
  const patinaSide = nextTileRng() < 0.5 ? 0 : 1;
  const patinaCount = nextTileRng() < 0.5 ? 1 : 2;
  const patinaAxisT = nextTileRng();
  const patinaAlongB = (nextTileRng() - 0.5) * size * 0.12;
  const patinaScaleA = nextTileRng();
  const patinaScaleB = nextTileRng();
  const centerMotifRoll = nextTileRng();

  // 1. Continuous flanking recessed sound-chambers along both corridor walls (0..0.15 & 0.85..1.0).
  ctx.fillStyle = withAlpha(p.crackInk, 0.48);
  if (horiz) {
    ctx.fillRect(x, y, size, chamberW);
    ctx.fillRect(x, y + size - chamberW, size, chamberW);
  } else {
    ctx.fillRect(x, y, chamberW, size);
    ctx.fillRect(x + size - chamberW, y, chamberW, size);
  }

  // 2. Central dark obsidian-amethyst nave (0.16..0.84, single-layer floorWash keeping L <= 0.022).
  if (wash > 0) {
    ctx.fillStyle = withAlpha(p.floorWash, wash);
    if (horiz) {
      ctx.fillRect(x, y + naveStart, size, naveSpan);
    } else {
      ctx.fillRect(x + naveStart, y, naveSpan, size);
    }
  }

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  // 2b. Deep sunken flanking acoustic sound-trough channels spanning outer sound-chambers
  //     [0.00..0.14] & [0.86..1.00] (solid abyssBg: 0 rgba tokens, zero .xx5 drift, continuous 0..size).
  if (size >= 8) {
    const trough0 = size * 0.07;
    const trough1 = size * 0.93;
    ctx.strokeStyle = p.abyssBg;
    ctx.lineWidth = size * 0.14;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + trough0);
      ctx.lineTo(x + size, y + trough0);
      ctx.moveTo(x, y + trough1);
      ctx.lineTo(x + size, y + trough1);
    } else {
      ctx.moveTo(x + trough0, y);
      ctx.lineTo(x + trough0, y + size);
      ctx.moveTo(x + trough1, y);
      ctx.lineTo(x + trough1, y + size);
    }
    ctx.stroke();
  }

  // 2c. Twin sunken obsidian runner-bay channels ([0.19..0.31] & [0.69..0.81]) + deepened central
  //     velvet-obsidian nave channel ([0.38..0.62], size >= 16) for crisp room-vs-corridor tonal separation.
  if (size >= 16) {
    const bayChan0 = size * 0.25;
    const bayChan1 = size * 0.75;
    ctx.strokeStyle = p.abyssBg;
    ctx.lineWidth = size * 0.12;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + bayChan0);
      ctx.lineTo(x + size, y + bayChan0);
      ctx.moveTo(x, y + bayChan1);
      ctx.lineTo(x + size, y + bayChan1);
    } else {
      ctx.moveTo(x + bayChan0, y);
      ctx.lineTo(x + bayChan0, y + size);
      ctx.moveTo(x + bayChan1, y);
      ctx.lineTo(x + bayChan1, y + size);
    }
    ctx.stroke();

    ctx.strokeStyle = p.abyssBg;
    ctx.lineWidth = size * 0.24;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + half);
      ctx.lineTo(x + size, y + half);
    } else {
      ctx.moveTo(x + half, y);
      ctx.lineTo(x + half, y + size);
    }
    ctx.stroke();
  }

  // 2d. Twin continuous tarnished bell-gold harmonic runner rails ([0.30..0.32] & [0.68..0.70], size >= 24),
  //     strictly clearing transverse sleeper ribs ([0.20..0.30] & [0.70..0.80]) and spine grooves (0.33/0.67).
  if (size >= 24) {
    const goldRail0 = size * 0.31;
    const goldRail1 = size * 0.69;
    ctx.strokeStyle = BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay;
    ctx.lineWidth = size * 0.02;
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + goldRail0);
      ctx.lineTo(x + size, y + goldRail0);
      ctx.moveTo(x, y + goldRail1);
      ctx.lineTo(x + size, y + goldRail1);
    } else {
      ctx.moveTo(x + goldRail0, y);
      ctx.lineTo(x + goldRail0, y + size);
      ctx.moveTo(x + goldRail1, y);
      ctx.lineTo(x + goldRail1, y + size);
    }
    ctx.stroke();
  }

  // 3. Continuous dark mortar grooves (0.15 & 0.85) + deterministically staggered sound-chamber baffle seams
  //    strictly bounded within outer strips [0..0.15] & [0.85..1.0] (never entering the [0.16..0.84] nave).
  const baffleA = size * (baffleFlip ? baffleHighRatio : baffleLowRatio);
  const baffleB = size * (baffleFlip ? baffleLowRatio : baffleHighRatio);
  ctx.strokeStyle = withAlpha(p.crackInk, 0.72);
  ctx.lineWidth = corrMortarW;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(x, y + rail0);
    ctx.lineTo(x + size, y + rail0);
    ctx.moveTo(x, y + rail1);
    ctx.lineTo(x + size, y + rail1);
    ctx.moveTo(x + baffleA, y);
    ctx.lineTo(x + baffleA, y + rail0);
    ctx.moveTo(x + baffleB, y + rail1);
    ctx.lineTo(x + baffleB, y + size);
  } else {
    ctx.moveTo(x + rail0, y);
    ctx.lineTo(x + rail0, y + size);
    ctx.moveTo(x + rail1, y);
    ctx.lineTo(x + rail1, y + size);
    ctx.moveTo(x, y + baffleA);
    ctx.lineTo(x + rail0, y + baffleA);
    ctx.moveTo(x + rail1, y + baffleB);
    ctx.lineTo(x + size, y + baffleB);
  }
  ctx.stroke();

  // 3b. Subtle outer sound-chamber stepped hairline fracture (~28%, size >= 12),
  //     strictly confined to [0..0.15*size] or [0.85*size..size] (clear of rail & baffle mortar seams)
  //     with consistent global lower-right (+x, +y) catchlight lip on both strips.
  const hasFracture = size >= 12 && fractureRoll < 0.28;
  if (hasFracture) {
    const lipW = Math.max(0.6, 0.75 * scale);
    const inkW = Math.max(0.7, 0.85 * scale);
    const strokePad = Math.max(inkW, lipW) * 0.5;
    const minBand = strokePad + 0.15;
    const maxBand = rail0 - corrMortarW * 0.5 - strokePad - 0.15;
    const lipOffAxis = Math.min(Math.max(0.35, 0.55 * scale), size * 0.016);
    const aSpan = size * 0.14;
    const fractureBaffle = fractureSide === 0 ? baffleA : baffleB;
    const baffleClear = corrMortarW * 0.5 + strokePad + size * 0.04;
    const minA = fractureBaffle < half ? fractureBaffle + baffleClear : size * 0.15 + strokePad;
    const maxA =
      fractureBaffle < half
        ? size * 0.85 - strokePad - aSpan - lipOffAxis
        : fractureBaffle - baffleClear - aSpan - lipOffAxis;
    if (maxBand >= minBand && maxA >= minA) {
      const stripMin = fractureSide === 0 ? minBand : size - maxBand;
      const stripMax = fractureSide === 0 ? maxBand : size - minBand;
      const inkMax = stripMax - lipOffAxis > stripMin ? stripMax - lipOffAxis : stripMax;
      const bandMid = (stripMin + inkMax) * 0.5;
      const bandSpan = Math.min(size * 0.025, (inkMax - stripMin) * 0.42);
      const c0 = clampCoord(bandMid - bandSpan, stripMin, inkMax);
      const c1 = clampCoord(bandMid + bandSpan, stripMin, inkMax);
      const startCross = fractureStepDir > 0 ? c0 : c1;
      const stepCross = fractureStepDir > 0 ? c1 : c0;
      const a0 = minA + fractureAxisT * (maxA - minA);
      const a1 = a0 + aSpan * 0.5;
      const a2 = a0 + aSpan;
      const lipStartCross = clampCoord(startCross + lipOffAxis, stripMin, stripMax);
      const lipStepCross = clampCoord(stepCross + lipOffAxis, stripMin, stripMax);

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.04);
      ctx.lineWidth = lipW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + a0 + lipOffAxis, y + lipStartCross);
        ctx.lineTo(x + a1 + lipOffAxis, y + lipStartCross);
        ctx.lineTo(x + a1 + lipOffAxis, y + lipStepCross);
        ctx.lineTo(x + a2 + lipOffAxis, y + lipStepCross);
      } else {
        ctx.moveTo(x + lipStartCross, y + a0 + lipOffAxis);
        ctx.lineTo(x + lipStartCross, y + a1 + lipOffAxis);
        ctx.lineTo(x + lipStepCross, y + a1 + lipOffAxis);
        ctx.lineTo(x + lipStepCross, y + a2 + lipOffAxis);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.crackInk, 0.54);
      ctx.lineWidth = inkW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + a0, y + startCross);
        ctx.lineTo(x + a1, y + startCross);
        ctx.lineTo(x + a1, y + stepCross);
        ctx.lineTo(x + a2, y + stepCross);
      } else {
        ctx.moveTo(x + startCross, y + a0);
        ctx.lineTo(x + startCross, y + a1);
        ctx.lineTo(x + stepCross, y + a1);
        ctx.lineTo(x + stepCross, y + a2);
      }
      ctx.stroke();
    }
  }

  // 3c. Restrained outer sound-chamber amethyst-slate patina flecks (~30%, size >= 12),
  //     strictly bounded inside the baffle-free masonry panel of [0..0.14*size] or [0.86*size..size]
  //     cross-axis and [0.15*size..0.85*size] axial clear of doorway sill bands.
  if (size >= 12 && patinaRoll < 0.3) {
    const effPatinaSide = hasFracture ? (fractureSide === 0 ? 1 : 0) : patinaSide;
    const patinaBaffle = effPatinaSide === 0 ? baffleA : baffleB;
    const strip0OuterMax = Math.min(size * 0.14, rail0 - corrMortarW * 0.5);
    const strip1OuterMin = Math.max(size * 0.86, rail1 + corrMortarW * 0.5);
    const doorMinA = size * 0.15;
    const doorMaxA = size * 0.85;
    const hiOff = Math.min(Math.max(0.35, 0.55 * scale), size * 0.018);

    const majorRA = Math.max(0.7, size * (0.02 + patinaScaleA * 0.015));
    const minorRA = Math.min(Math.max(0.4, size * (0.012 + patinaScaleA * 0.008)), size * 0.032);
    const rxA = horiz ? majorRA : minorRA;
    const ryA = horiz ? minorRA : majorRA;
    const minCrossA = effPatinaSide === 0 ? minorRA + 0.15 : strip1OuterMin + minorRA + 0.15;
    const maxCrossA = effPatinaSide === 0 ? strip0OuterMax - minorRA - 0.15 : size - minorRA - 0.15;
    const baffleClearA = corrMortarW * 0.5 + majorRA + size * 0.03;
    const minAxisA = patinaBaffle < half ? patinaBaffle + baffleClearA : doorMinA + majorRA;
    const maxAxisA = patinaBaffle < half ? doorMaxA - majorRA - hiOff : patinaBaffle - baffleClearA - hiOff;
    const fAxisA = clampCoord(minAxisA + patinaAxisT * (maxAxisA - minAxisA), minAxisA, maxAxisA);
    const fCrossA = clampCoord(
      effPatinaSide === 0 ? size * 0.072 : size * 0.928,
      minCrossA,
      maxCrossA,
    );

    ctx.fillStyle = withAlpha(p.crackInk, 0.28);
    fillLocalEllipse(ctx, horiz ? x + fAxisA : x + fCrossA, horiz ? y + fCrossA : y + fAxisA, rxA, ryA);

    if (patinaCount === 2) {
      const majorRB = Math.max(0.65, size * (0.016 + patinaScaleB * 0.013));
      const minorRB = Math.min(Math.max(0.38, size * (0.01 + patinaScaleB * 0.007)), size * 0.028);
      const rxB = horiz ? majorRB : minorRB;
      const ryB = horiz ? minorRB : majorRB;
      const minCrossB = effPatinaSide === 0 ? minorRB + 0.15 : strip1OuterMin + minorRB + 0.15;
      const maxCrossB = effPatinaSide === 0 ? strip0OuterMax - minorRB - 0.15 : size - minorRB - 0.15;
      const baffleClearB = corrMortarW * 0.5 + majorRB + size * 0.03;
      const minAxisB = patinaBaffle < half ? patinaBaffle + baffleClearB : doorMinA + majorRB;
      const maxAxisB = patinaBaffle < half ? doorMaxA - majorRB : patinaBaffle - baffleClearB;
      const fAxisB = clampCoord(fAxisA + patinaAlongB, minAxisB, maxAxisB);
      const fCrossB = clampCoord(
        effPatinaSide === 0 ? size * 0.068 : size * 0.932,
        minCrossB,
        maxCrossB,
      );
      fillLocalEllipse(ctx, horiz ? x + fAxisB : x + fCrossB, horiz ? y + fCrossB : y + fAxisB, rxB, ryB);
    }

    const hiRx = rxA * 0.72;
    const hiRy = ryA * 0.72;
    const hiCrossR = horiz ? hiRy : hiRx;
    const hiAxisR = horiz ? hiRx : hiRy;
    const hiMinCross = effPatinaSide === 0 ? hiCrossR + 0.15 : strip1OuterMin + hiCrossR + 0.15;
    const hiMaxCross = effPatinaSide === 0 ? strip0OuterMax - hiCrossR - 0.15 : size - hiCrossR - 0.15;
    const baffleClearHi = corrMortarW * 0.5 + hiAxisR + size * 0.025;
    const minAxisHi = patinaBaffle < half ? patinaBaffle + baffleClearHi : doorMinA + hiAxisR;
    const maxAxisHi = patinaBaffle < half ? doorMaxA - hiAxisR : patinaBaffle - baffleClearHi;
    const hAxis = clampCoord(fAxisA + hiOff, minAxisHi, maxAxisHi);
    const hCross = clampCoord(fCrossA + hiOff * 0.5, hiMinCross, hiMaxCross);
    ctx.fillStyle = withAlpha(p.wallTrimSubtle, 0.06);
    fillLocalEllipse(ctx, horiz ? x + hAxis : x + hCross, horiz ? y + hCross : y + hAxis, hiRx, hiRy);
  }

  // 4. Continuous parallel bronze-amethyst acoustic guide rails (0.16 & 0.84) + directional
  //    standing-wave bell-harmonic arcs strictly bounded within [x..x+size, y..y+size] and nave [0.18..0.82].
  if (size >= 8) {
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.18);
    ctx.lineWidth = Math.max(0.85, 1.0 * scale);
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(x, y + guide0);
      ctx.lineTo(x + size, y + guide0);
      ctx.moveTo(x, y + guide1);
      ctx.lineTo(x + size, y + guide1);
    } else {
      ctx.moveTo(x + guide0, y);
      ctx.lineTo(x + guide0, y + size);
      ctx.moveTo(x + guide1, y);
      ctx.lineTo(x + guide1, y + size);
    }
    ctx.stroke();

    // 4b. Raised silver-violet acoustic runner curbs (0.17 & 0.83, continuous 0..size, strictly clear of
    //     standing-wave nave [0.18..0.82] across all 16..64px and zero .xx5 drift across 48..64px).
    if (size >= 16) {
      const curb0 = size * 0.17;
      const curb1 = size * 0.83;
      const curbLW = size * 0.018;
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.07);
      ctx.lineWidth = curbLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x, y + curb0);
        ctx.lineTo(x + size, y + curb0);
        ctx.moveTo(x, y + curb1);
        ctx.lineTo(x + size, y + curb1);
      } else {
        ctx.moveTo(x + curb0, y);
        ctx.lineTo(x + curb0, y + size);
        ctx.moveTo(x + curb1, y);
        ctx.lineTo(x + curb1, y + size);
      }
      ctx.stroke();
    }

    // 4c. Twin continuous central resonator spine channels (0.33/0.67 groove + 0.35/0.65 silver-violet
    //     crown rail + 0.37/0.63 inner stepped bevel, size >= 24), with positive inter-rail separation
    //     and strict clearance from center crescents [0.405..0.595] and center tuning stud [0.425..0.575].
    if (size >= 24) {
      const spineGroove0 = size * 0.33;
      const spineGroove1 = size * 0.67;
      const spineRail0 = size * 0.35;
      const spineRail1 = size * 0.65;
      const spineInner0 = size * 0.37;
      const spineInner1 = size * 0.63;
      const spineLW = size * 0.018;

      ctx.strokeStyle = withAlpha(p.crackInk, 0.6);
      ctx.lineWidth = spineLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x, y + spineGroove0);
        ctx.lineTo(x + size, y + spineGroove0);
        ctx.moveTo(x, y + spineGroove1);
        ctx.lineTo(x + size, y + spineGroove1);
      } else {
        ctx.moveTo(x + spineGroove0, y);
        ctx.lineTo(x + spineGroove0, y + size);
        ctx.moveTo(x + spineGroove1, y);
        ctx.lineTo(x + spineGroove1, y + size);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.07);
      ctx.lineWidth = spineLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x, y + spineRail0);
        ctx.lineTo(x + size, y + spineRail0);
        ctx.moveTo(x, y + spineRail1);
        ctx.lineTo(x + size, y + spineRail1);
      } else {
        ctx.moveTo(x + spineRail0, y);
        ctx.lineTo(x + spineRail0, y + size);
        ctx.moveTo(x + spineRail1, y);
        ctx.lineTo(x + spineRail1, y + size);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.05);
      ctx.lineWidth = spineLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x, y + spineInner0);
        ctx.lineTo(x + size, y + spineInner0);
        ctx.moveTo(x, y + spineInner1);
        ctx.lineTo(x + size, y + spineInner1);
      } else {
        ctx.moveTo(x + spineInner0, y);
        ctx.lineTo(x + spineInner0, y + size);
        ctx.moveTo(x + spineInner1, y);
        ctx.lineTo(x + spineInner1, y + size);
      }
      ctx.stroke();
    }

    // 4d. Rhythmic spaced bronze-plum transverse acoustic sleeper ribs across the flanking runner bays
    //     [0.20..0.30] & [0.70..0.80] at axial [0.34, 0.36, 0.38] & [0.62, 0.64, 0.66] (even hundredths:
    //     zero .xx5 drift across 48..64px, strictly clearing outer standing-wave arcs, curbs, spine
    //     grooves, and doorway sill bands [0..0.14] & [0.86..1.0] across all 16..64px).
    if (size >= 16) {
      const ribCrestA = size * 0.34;
      const ribA = size * 0.36;
      const ribShadowA = size * 0.38;
      const ribCrestB = size * 0.62;
      const ribB = size * 0.64;
      const ribShadowB = size * 0.66;
      const bay0Start = size * 0.2;
      const bay0End = size * 0.3;
      const bay1Start = size * 0.7;
      const bay1End = size * 0.8;
      const ribShadowLW = Math.max(1.0, size * 0.04);
      const ribCrestLW = Math.max(0.8, size * 0.02);

      ctx.strokeStyle = p.wallShadowInk;
      ctx.lineWidth = ribShadowLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + ribShadowA, y + bay0Start);
        ctx.lineTo(x + ribShadowA, y + bay0End);
        ctx.moveTo(x + ribShadowA, y + bay1Start);
        ctx.lineTo(x + ribShadowA, y + bay1End);
        ctx.moveTo(x + ribShadowB, y + bay0Start);
        ctx.lineTo(x + ribShadowB, y + bay0End);
        ctx.moveTo(x + ribShadowB, y + bay1Start);
        ctx.lineTo(x + ribShadowB, y + bay1End);
      } else {
        ctx.moveTo(x + bay0Start, y + ribShadowA);
        ctx.lineTo(x + bay0End, y + ribShadowA);
        ctx.moveTo(x + bay1Start, y + ribShadowA);
        ctx.lineTo(x + bay1End, y + ribShadowA);
        ctx.moveTo(x + bay0Start, y + ribShadowB);
        ctx.lineTo(x + bay0End, y + ribShadowB);
        ctx.moveTo(x + bay1Start, y + ribShadowB);
        ctx.lineTo(x + bay1End, y + ribShadowB);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.accentMid, 0.18);
      ctx.lineWidth = ribCrestLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + ribA, y + bay0Start);
        ctx.lineTo(x + ribA, y + bay0End);
        ctx.moveTo(x + ribA, y + bay1Start);
        ctx.lineTo(x + ribA, y + bay1End);
        ctx.moveTo(x + ribB, y + bay0Start);
        ctx.lineTo(x + ribB, y + bay0End);
        ctx.moveTo(x + ribB, y + bay1Start);
        ctx.lineTo(x + ribB, y + bay1End);
      } else {
        ctx.moveTo(x + bay0Start, y + ribA);
        ctx.lineTo(x + bay0End, y + ribA);
        ctx.moveTo(x + bay1Start, y + ribA);
        ctx.lineTo(x + bay1End, y + ribA);
        ctx.moveTo(x + bay0Start, y + ribB);
        ctx.lineTo(x + bay0End, y + ribB);
        ctx.moveTo(x + bay1Start, y + ribB);
        ctx.lineTo(x + bay1End, y + ribB);
      }
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.05);
      ctx.lineWidth = ribCrestLW;
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x + ribCrestA, y + bay0Start);
        ctx.lineTo(x + ribCrestA, y + bay0End);
        ctx.moveTo(x + ribCrestA, y + bay1Start);
        ctx.lineTo(x + ribCrestA, y + bay1End);
        ctx.moveTo(x + ribCrestB, y + bay0Start);
        ctx.lineTo(x + ribCrestB, y + bay0End);
        ctx.moveTo(x + ribCrestB, y + bay1Start);
        ctx.lineTo(x + ribCrestB, y + bay1End);
      } else {
        ctx.moveTo(x + bay0Start, y + ribCrestA);
        ctx.lineTo(x + bay0End, y + ribCrestA);
        ctx.moveTo(x + bay1Start, y + ribCrestA);
        ctx.lineTo(x + bay1End, y + ribCrestA);
        ctx.moveTo(x + bay0Start, y + ribCrestB);
        ctx.lineTo(x + bay0End, y + ribCrestB);
        ctx.moveTo(x + bay1Start, y + ribCrestB);
        ctx.lineTo(x + bay1End, y + ribCrestB);
      }
      ctx.stroke();
    }

    const innerLineW = Math.max(0.85, 1.0 * scale);
    const maxOuterCross = half - size * 0.18 - corrMortarW * 0.5;
    const maxInnerCross = half - size * 0.18 - innerLineW * 0.5;
    const rOuter = Math.min(size * 0.3, Math.max(0, maxOuterCross / BELL_CORRIDOR_WAVE_SIN));
    const rInner = Math.min(size * 0.19, Math.max(0, maxInnerCross / BELL_CORRIDOR_WAVE_SIN));

    // Carved dark acoustic standing-wave grooves: shared-edge ripples on every tile (locking seamlessly
    // across adjacent corridor tiles) + deterministic central nave motif variation on size >= 12:
    // ~40% paired standing-wave crescents, ~32% collared acoustic tuning lozenge stud, ~28% quiet open nave.
    const drawCenterCrescents = size >= 12 && centerMotifRoll < 0.4;
    const drawCenterStud = size >= 12 && centerMotifRoll >= 0.4 && centerMotifRoll < 0.72;

    ctx.strokeStyle = withAlpha(p.crackInk, 0.6);
    ctx.lineWidth = corrMortarW;
    ctx.beginPath();
    if (rOuter > 0) {
      traceBellCorridorStandingArc(ctx, horiz, 0, x, y, size, half, rOuter);
      traceBellCorridorStandingArc(ctx, horiz, 1, x, y, size, half, rOuter);
    }
    if (drawCenterCrescents) {
      const rCenter = size * 0.095;
      const cx = x + half;
      const cy = y + half;
      if (horiz) {
        ctx.moveTo(cx + rCenter * BELL_CORRIDOR_CENTER_COS, cy - rCenter * BELL_CORRIDOR_CENTER_SIN);
        ctx.arc(cx, cy, rCenter, -BELL_CORRIDOR_CENTER_SWEEP, BELL_CORRIDOR_CENTER_SWEEP);
        ctx.moveTo(cx - rCenter * BELL_CORRIDOR_CENTER_COS, cy + rCenter * BELL_CORRIDOR_CENTER_SIN);
        ctx.arc(cx, cy, rCenter, Math.PI - BELL_CORRIDOR_CENTER_SWEEP, Math.PI + BELL_CORRIDOR_CENTER_SWEEP);
      } else {
        ctx.moveTo(cx + rCenter * BELL_CORRIDOR_CENTER_SIN, cy + rCenter * BELL_CORRIDOR_CENTER_COS);
        ctx.arc(cx, cy, rCenter, Math.PI * 0.5 - BELL_CORRIDOR_CENTER_SWEEP, Math.PI * 0.5 + BELL_CORRIDOR_CENTER_SWEEP);
        ctx.moveTo(cx - rCenter * BELL_CORRIDOR_CENTER_SIN, cy - rCenter * BELL_CORRIDOR_CENTER_COS);
        ctx.arc(cx, cy, rCenter, Math.PI * 1.5 - BELL_CORRIDOR_CENTER_SWEEP, Math.PI * 1.5 + BELL_CORRIDOR_CENTER_SWEEP);
      }
    }
    ctx.stroke();

    // Compact collared acoustic tuning lozenge stud matching 5F room tuning-stud language (exact 4-step order).
    if (drawCenterStud) {
      const cx = x + half;
      const cy = y + half;
      const collarLineW = Math.max(0.7, 0.85 * scale);
      const bevelLineW = Math.max(0.65, 0.8 * scale);
      const maxSafeCollarR = half - rOuter - corrMortarW * 0.5 - Math.max(collarLineW, bevelLineW) * 0.5 * Math.SQRT2 - 0.35;
      const collarR = Math.min(size * 0.075, Math.max(0.75, maxSafeCollarR));
      const coreR = collarR * (0.038 / 0.075);

      ctx.fillStyle = withAlpha(p.crackInk, 0.5);
      ctx.beginPath();
      ctx.moveTo(cx, cy - collarR);
      ctx.lineTo(cx + collarR, cy);
      ctx.lineTo(cx, cy + collarR);
      ctx.lineTo(cx - collarR, cy);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = withAlpha(p.crackInk, 0.5);
      ctx.lineWidth = collarLineW;
      ctx.beginPath();
      ctx.moveTo(cx, cy - collarR);
      ctx.lineTo(cx + collarR, cy);
      ctx.lineTo(cx, cy + collarR);
      ctx.lineTo(cx - collarR, cy);
      ctx.closePath();
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
      ctx.lineWidth = bevelLineW;
      ctx.beginPath();
      ctx.moveTo(cx - collarR, cy);
      ctx.lineTo(cx, cy + collarR);
      ctx.lineTo(cx + collarR, cy);
      ctx.stroke();

      ctx.fillStyle = withAlpha(p.accentMid, 0.18);
      ctx.beginPath();
      ctx.moveTo(cx, cy - coreR);
      ctx.lineTo(cx + coreR, cy);
      ctx.lineTo(cx, cy + coreR);
      ctx.lineTo(cx - coreR, cy);
      ctx.closePath();
      ctx.fill();
    }

    // Restrained inner harmonic chime-blue / ember-brass / amethyst filament highlights keyed by
    // shared corridor edge coordinates so adjacent corridor tiles resonate seamlessly.
    if (rInner > 0) {
      const styleA = resolveBellRingStrokeStyle(p, gridX, gridY);
      const styleB = resolveBellRingStrokeStyle(p, horiz ? gridX + 1 : gridX, horiz ? gridY : gridY + 1);
      ctx.lineWidth = innerLineW;
      if (styleA === styleB) {
        ctx.strokeStyle = styleA;
        ctx.beginPath();
        traceBellCorridorStandingArc(ctx, horiz, 0, x, y, size, half, rInner);
        traceBellCorridorStandingArc(ctx, horiz, 1, x, y, size, half, rInner);
        ctx.stroke();
      } else {
        ctx.strokeStyle = styleA;
        ctx.beginPath();
        traceBellCorridorStandingArc(ctx, horiz, 0, x, y, size, half, rInner);
        ctx.stroke();

        ctx.strokeStyle = styleB;
        ctx.beginPath();
        traceBellCorridorStandingArc(ctx, horiz, 1, x, y, size, half, rInner);
        ctx.stroke();
      }
    }
  }
}

export type BellVertexTier = 'major' | 'minor' | 'quiet';

const SEED_PREFIX_BELL_VERTEX_TIER = hashVisualSeed('bell_vtier:');
const BELL_DIAL_TICK_COS = Math.cos(Math.PI / 6);
const BELL_DIAL_TICK_SIN = 0.5;

/**
 * Classifies each shared 5F bell-gallery ring vertex `(vx, vy)` into one of three deterministic
 * architectural tiers (~45% `'major'` monumental bell-dial medallion, ~35% `'minor'` recessed
 * acoustic groove, ~20% `'quiet'` open basalt negative space). Because the result depends strictly
 * on `(vx, vy)`, all 4 incident tiles sharing a vertex meet seamlessly with zero broken arcs.
 */
export function resolveBellVertexTier(vx: number, vy: number): BellVertexTier {
  const s = (hashGridSeed(SEED_PREFIX_BELL_VERTEX_TIER, 'bell_vtier:', vx, vy) + 0x6d2b79f5) >>> 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const roll = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  if (roll < 0.45) {
    return 'major';
  }
  if (roll < 0.8) {
    return 'minor';
  }
  return 'quiet';
}

function traceBellCornerArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  quadIndex: 0 | 1 | 2 | 3,
): void {
  if (quadIndex === 0) {
    ctx.moveTo(cx + r, cy);
    ctx.arc(cx, cy, r, 0, Math.PI * 0.5);
  } else if (quadIndex === 1) {
    ctx.moveTo(cx, cy + r);
    ctx.arc(cx, cy, r, Math.PI * 0.5, Math.PI);
  } else if (quadIndex === 2) {
    ctx.moveTo(cx - r, cy);
    ctx.arc(cx, cy, r, Math.PI, Math.PI * 1.5);
  } else {
    ctx.moveTo(cx, cy - r);
    ctx.arc(cx, cy, r, Math.PI * 1.5, Math.PI * 2);
  }
}

function traceBellMajorDialTicks(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r0: number,
  r1: number,
  quadIndex: 0 | 1 | 2 | 3,
): void {
  if (quadIndex === 0) {
    ctx.moveTo(cx + r0 * BELL_DIAL_TICK_COS, cy + r0 * BELL_DIAL_TICK_SIN);
    ctx.lineTo(cx + r1 * BELL_DIAL_TICK_COS, cy + r1 * BELL_DIAL_TICK_SIN);
    ctx.moveTo(cx + r0 * BELL_DIAL_TICK_SIN, cy + r0 * BELL_DIAL_TICK_COS);
    ctx.lineTo(cx + r1 * BELL_DIAL_TICK_SIN, cy + r1 * BELL_DIAL_TICK_COS);
  } else if (quadIndex === 1) {
    ctx.moveTo(cx - r0 * BELL_DIAL_TICK_SIN, cy + r0 * BELL_DIAL_TICK_COS);
    ctx.lineTo(cx - r1 * BELL_DIAL_TICK_SIN, cy + r1 * BELL_DIAL_TICK_COS);
    ctx.moveTo(cx - r0 * BELL_DIAL_TICK_COS, cy + r0 * BELL_DIAL_TICK_SIN);
    ctx.lineTo(cx - r1 * BELL_DIAL_TICK_COS, cy + r1 * BELL_DIAL_TICK_SIN);
  } else if (quadIndex === 2) {
    ctx.moveTo(cx - r0 * BELL_DIAL_TICK_COS, cy - r0 * BELL_DIAL_TICK_SIN);
    ctx.lineTo(cx - r1 * BELL_DIAL_TICK_COS, cy - r1 * BELL_DIAL_TICK_SIN);
    ctx.moveTo(cx - r0 * BELL_DIAL_TICK_SIN, cy - r0 * BELL_DIAL_TICK_COS);
    ctx.lineTo(cx - r1 * BELL_DIAL_TICK_SIN, cy - r1 * BELL_DIAL_TICK_COS);
  } else {
    ctx.moveTo(cx + r0 * BELL_DIAL_TICK_SIN, cy - r0 * BELL_DIAL_TICK_COS);
    ctx.lineTo(cx + r1 * BELL_DIAL_TICK_SIN, cy - r1 * BELL_DIAL_TICK_COS);
    ctx.moveTo(cx + r0 * BELL_DIAL_TICK_COS, cy - r0 * BELL_DIAL_TICK_SIN);
    ctx.lineTo(cx + r1 * BELL_DIAL_TICK_COS, cy - r1 * BELL_DIAL_TICK_SIN);
  }
}

/**
 * 5F · 幽鸣钟廊 (Resonant Bell Gallery — Final Boss Floor):
 * - Rooms (`corridorAxis === 'none'`): Three-tier shared-vertex acoustic bell inlays (`major`
 *   twelve-pitch dial medallions with chime-blue / ember-brass / amethyst resonant veins, `minor`
 *   recessed harmonic grooves, and `quiet` open obsidian-amethyst corners) paired with deterministic
 *   per-tile edge fractures, low-alpha slate patina scuffs, and collared center tuning lozenges.
 * - Corridors (`horizontal` | `vertical`): Flanking recessed sound-chambers with continuous parallel
 *   bronze-amethyst acoustic guide rails and directional standing-wave bell-harmonic arcs.
 */
function drawBellGalleryFloor(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  corridorAxis: CorridorAxis = 'none',
): void {
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const mortarW = Math.max(1, TILE_METRICS.mortarWidth * scale);
  seedTileRng(hashGridSeed(SEED_PREFIX_FLOOR_5, 'floor:f5:', gridX, gridY));

  ctx.fillStyle = p.floorBase;
  ctx.fillRect(x, y, size, size);

  if (corridorAxis === 'horizontal' || corridorAxis === 'vertical') {
    drawBellGalleryCorridor(ctx, theme, gridX, gridY, x, y, size, scale, mortarW, corridorAxis === 'horizontal');
    return;
  }

  // Draw all per-tile RNG rolls upfront so tile feature selection is invariant across tile sizes.
  const gxInt = Math.floor(gridX);
  const gyInt = Math.floor(gridY);
  const qx = ((gxInt % 2) + 2) % 2;
  const qy = ((gyInt % 2) + 2) % 2;
  const blockBias = (((Math.floor(gxInt / 2) + Math.floor(gyInt / 2)) % 2) + 2) % 2;
  const washRoll = nextTileRng();
  const crackRoll = nextTileRng();
  const crackEdge = Math.floor(nextTileRng() * 4);
  const crackPosRatio = 0.3 + nextTileRng() * 0.4;
  const crackDir = nextTileRng() < 0.5 ? -1 : 1;
  const patinaRoll = nextTileRng();
  const patinaCount = nextTileRng() < 0.5 ? 1 : 2;
  const patinaEdge = Math.floor(nextTileRng() * 4);
  const patinaAnchorT = 0.24 + nextTileRng() * 0.52;
  const patinaAlongA = (nextTileRng() - 0.5) * size * 0.1;
  const patinaCrossA = (nextTileRng() - 0.5) * size * 0.03;
  const patinaAlongB = (nextTileRng() - 0.5) * size * 0.12;
  const patinaCrossB = (nextTileRng() - 0.5) * size * 0.03;
  const patinaScaleA = nextTileRng();
  const patinaScaleB = nextTileRng();
  const studRoll = nextTileRng();

  // Monumental 2x2 bell-pavilion slab-modulated wash: alternates lifted plum-amethyst slabs
  // against deeper recessed pavilion quads (solid floorWash L = 0.01109 <= 0.015, 0 extra rgba tokens).
  const useSolidSlabWash = blockBias === 0 ? washRoll >= 0.16 : washRoll >= 0.45;
  if (useSolidSlabWash) {
    ctx.fillStyle = p.floorWash;
    ctx.fillRect(x, y, size, size);
  } else {
    ctx.fillStyle = withAlpha(p.floorWash, blockBias === 0 ? 0.56 : washRoll < 0.25 ? 0.28 : 0.56);
    ctx.fillRect(x, y, size, size);
  }

  // Dual-tone 2x2 Resonant Bell-Sanctum bays (size >= 24, zero-alloc polygon fill() passes):
  // - blockBias === 0: raised moon-amethyst sanctum bay (sanctumSlate) + stepped antique bell-gold
  //   outer 2x2 framing L-band (bellGoldInlay, non-overlapping 6-vertex simple polygon).
  // - blockBias === 1: raised moon-amethyst outer 2x2 curb (sanctumSlate, non-overlapping 6-vertex
  //   L-frame [0.04..0.20]) framing a recessed obsidian acoustic well (abyssBg [0.20..1.00]) +
  //   2x2 hub octagonal bell-gold resonator chevron (bellGoldInlay) inside the sunken well.
  if (size >= 24) {
    const pad = size * 0.04;
    if (blockBias === 0) {
      const bx0 = qx === 0 ? x + pad : x;
      const bx1 = qx === 1 ? x + size - pad : x + size;
      const by0 = qy === 0 ? y + pad : y;
      const by1 = qy === 1 ? y + size - pad : y + size;
      ctx.fillStyle = BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate;
      ctx.beginPath();
      ctx.moveTo(bx0, by0);
      ctx.lineTo(bx1, by0);
      ctx.lineTo(bx1, by1);
      ctx.lineTo(bx0, by1);
      closeSubpathOrLineTo(ctx, bx0, by0);
      ctx.fill();

      const b0 = size * 0.1;
      const b1 = size * 0.16;
      const ox0 = qx === 0 ? x + b0 : x + size - b0;
      const ox1 = qx === 0 ? x + b1 : x + size - b1;
      const ix = qx === 0 ? x + size : x;
      const oy0 = qy === 0 ? y + b0 : y + size - b0;
      const oy1 = qy === 0 ? y + b1 : y + size - b1;
      const iy = qy === 0 ? y + size : y;
      ctx.fillStyle = BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay;
      ctx.beginPath();
      ctx.moveTo(ox0, oy0);
      ctx.lineTo(ix, oy0);
      ctx.lineTo(ix, oy1);
      ctx.lineTo(ox1, oy1);
      ctx.lineTo(ox1, iy);
      ctx.lineTo(ox0, iy);
      closeSubpathOrLineTo(ctx, ox0, oy0);
      ctx.fill();
    } else {
      const wPad = size * 0.2;
      const cx0 = qx === 0 ? x + pad : x + size - pad;
      const cx1 = qx === 0 ? x + wPad : x + size - wPad;
      const ix = qx === 0 ? x + size : x;
      const cy0 = qy === 0 ? y + pad : y + size - pad;
      const cy1 = qy === 0 ? y + wPad : y + size - wPad;
      const iy = qy === 0 ? y + size : y;
      ctx.fillStyle = BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate;
      ctx.beginPath();
      ctx.moveTo(cx0, cy0);
      ctx.lineTo(ix, cy0);
      ctx.lineTo(ix, cy1);
      ctx.lineTo(cx1, cy1);
      ctx.lineTo(cx1, iy);
      ctx.lineTo(cx0, iy);
      closeSubpathOrLineTo(ctx, cx0, cy0);
      ctx.fill();

      const wx0 = qx === 0 ? x + wPad : x;
      const wx1 = qx === 1 ? x + size - wPad : x + size;
      const wy0 = qy === 0 ? y + wPad : y;
      const wy1 = qy === 1 ? y + size - wPad : y + size;
      ctx.fillStyle = p.abyssBg;
      ctx.beginPath();
      ctx.moveTo(wx0, wy0);
      ctx.lineTo(wx1, wy0);
      ctx.lineTo(wx1, wy1);
      ctx.lineTo(wx0, wy1);
      closeSubpathOrLineTo(ctx, wx0, wy0);
      ctx.fill();

      const hx = qx === 0 ? x + size : x;
      const hy = qy === 0 ? y + size : y;
      const sx = qx === 0 ? -1 : 1;
      const sy = qy === 0 ? -1 : 1;
      const hA = size * 0.14;
      const hB = size * 0.36;
      const hW = size * 0.06;
      const hInnerA = hA - hW * 0.5;
      const hInnerB = hB - hW;
      ctx.fillStyle = BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay;
      ctx.beginPath();
      ctx.moveTo(hx + sx * hB, hy);
      ctx.lineTo(hx + sx * hB, hy + sy * hA);
      ctx.lineTo(hx + sx * hA, hy + sy * hB);
      ctx.lineTo(hx, hy + sy * hB);
      ctx.lineTo(hx, hy + sy * hInnerB);
      ctx.lineTo(hx + sx * hInnerA, hy + sy * hInnerB);
      ctx.lineTo(hx + sx * hInnerB, hy + sy * hInnerA);
      ctx.lineTo(hx + sx * hInnerB, hy);
      closeSubpathOrLineTo(ctx, hx + sx * hB, hy);
      ctx.fill();
    }
  }

  // Classify both alternating shared corner vertices so all 4 tiles around any (vx, vy)
  // render matching 360-degree 'major' / 'minor' acoustic rings or 'quiet' negative space.
  const parity = (gxInt + gyInt) & 1;
  const vxA = parity === 0 ? gxInt : gxInt + 1;
  const vyA = gyInt;
  const cxA = parity === 0 ? x : x + size;
  const cyA = y;
  const quadA: 0 | 1 | 2 | 3 = parity === 0 ? 0 : 1;

  const vxB = parity === 0 ? gxInt + 1 : gxInt;
  const vyB = gyInt + 1;
  const cxB = parity === 0 ? x + size : x;
  const cyB = y + size;
  const quadB: 0 | 1 | 2 | 3 = parity === 0 ? 2 : 3;

  const tierA = resolveBellVertexTier(vxA, vyA);
  const tierB = resolveBellVertexTier(vxB, vyB);

  const rMajorOuter = size * 0.52;
  const rMajorRim = size * 0.48;
  const rMajorInner = size * 0.3;
  const rMinorOuter = size * 0.4;
  const rMinorInner = size * 0.22;
  const roomMortarW = Math.min(mortarW, size);
  const halfMortar = roomMortarW * 0.5;
  const canDrawMajorOuter = rMajorOuter > halfMortar && rMajorOuter + halfMortar <= size;

  // 1. Tile perimeter mortar seams + 'major' outer recessed bell-dial grooves.
  ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
  ctx.lineWidth = roomMortarW;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  ctx.moveTo(x, y + halfMortar);
  ctx.lineTo(x + size, y + halfMortar);
  ctx.moveTo(x + halfMortar, y);
  ctx.lineTo(x + halfMortar, y + size);
  if (canDrawMajorOuter) {
    if (tierA === 'major') {
      traceBellCornerArc(ctx, cxA, cyA, rMajorOuter, quadA);
    }
    if (tierB === 'major') {
      traceBellCornerArc(ctx, cxB, cyB, rMajorOuter, quadB);
    }
  }
  ctx.stroke();

  // 1b. Monumental 2x2 Resonant Bell-Pavilion slab framing bevels (size >= 24):
  //     Outer NW silver-amethyst chamfer bevels + recessed plum-slate shadow step grooves that
  //     clear perimeter mortar, corner bell-medallion painted radii, and Section 2b tuning-node
  //     clasps with strictly positive separation across all 24..64px (zero .xx5 drift across 48..64px).
  if (size >= 24) {
    const slabLW = size * 0.017;
    const nwOff = Math.max(size * 0.05, roomMortarW + slabLW * 0.5 + 0.16);
    const nwGrooveOff = Math.max(size * 0.07, nwOff + slabLW + 0.12);
    const seGrooveOff = size * 0.96;
    const majorClear = Math.max(size * 0.55, rMajorOuter + halfMortar + 0.25);
    const minorClear = Math.max(size * 0.44, rMinorOuter + Math.max(0.85, 0.95 * scale) * 0.5 + 0.25);
    const quietClear = Math.max(size * 0.09, nwGrooveOff + slabLW * 0.5 + 0.15);
    const arcClearA = tierA === 'major' ? majorClear : tierA === 'minor' ? minorClear : quietClear;
    const arcClearB = tierB === 'major' ? majorClear : tierB === 'minor' ? minorClear : quietClear;

    // Recessed 2x2 slab step grooves (crackInk@0.62 -> 0 extra rgba tokens, 0 non-ink focal area).
    ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
    ctx.lineWidth = slabLW;
    ctx.beginPath();
    if (qy === 0) {
      const gx0 = qx === 0 ? x + arcClearA : x;
      const gx1 = qx === 0 ? x + size : x + size - arcClearA;
      if (gx1 > gx0 + 1) {
        ctx.moveTo(gx0, y + nwGrooveOff);
        ctx.lineTo(gx1, y + nwGrooveOff);
      }
    } else {
      const gx0 = qx === 0 ? x + arcClearB : x;
      const gx1 = qx === 0 ? x + size : x + size - arcClearB;
      if (gx1 > gx0 + 1) {
        ctx.moveTo(gx0, y + seGrooveOff);
        ctx.lineTo(gx1, y + seGrooveOff);
      }
    }
    if (qx === 0) {
      const gy0 = qy === 0 ? y + arcClearA : y;
      const gy1 = qy === 0 ? y + size : y + size - arcClearB;
      if (gy1 > gy0 + 1) {
        ctx.moveTo(x + nwGrooveOff, gy0);
        ctx.lineTo(x + nwGrooveOff, gy1);
      }
    } else {
      const gy0 = qy === 0 ? y + arcClearA : y;
      const gy1 = qy === 0 ? y + size : y + size - arcClearB;
      if (gy1 > gy0 + 1) {
        ctx.moveTo(x + seGrooveOff, gy0);
        ctx.lineTo(x + seGrooveOff, gy1);
      }
    }
    ctx.stroke();

    // Moonlit silver-amethyst NW chamfer bevel on 2x2 pavilion outer N/W edges (qx===0 || qy===0).
    if (qx === 0 || qy === 0) {
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.06);
      ctx.lineWidth = slabLW;
      ctx.beginPath();
      if (qy === 0) {
        const bx0 = qx === 0 ? x + arcClearA : x;
        const bx1 = qx === 0 ? x + size : x + size - arcClearA;
        if (bx1 > bx0 + 1) {
          ctx.moveTo(bx0, y + nwOff);
          ctx.lineTo(bx1, y + nwOff);
        }
      }
      if (qx === 0) {
        const by0 = qy === 0 ? y + arcClearA : y;
        const by1 = qy === 0 ? y + size : y + size - arcClearB;
        if (by1 > by0 + 1) {
          ctx.moveTo(x + nwOff, by0);
          ctx.lineTo(x + nwOff, by1);
        }
      }
      ctx.stroke();
    }
  }

  // 2. 'major' concentric inner-rim shadow + symmetric 12-pitch radial bell-tuning ticks (size >= 16).
  if (size >= 16 && (tierA === 'major' || tierB === 'major')) {
    const rTick0 = size * 0.37;
    const rTick1 = size * 0.45;
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.11);
    ctx.lineWidth = Math.max(0.7, 0.8 * scale);
    ctx.beginPath();
    if (tierA === 'major') {
      traceBellCornerArc(ctx, cxA, cyA, rMajorRim, quadA);
      traceBellMajorDialTicks(ctx, cxA, cyA, rTick0, rTick1, quadA);
    }
    if (tierB === 'major') {
      traceBellCornerArc(ctx, cxB, cyB, rMajorRim, quadB);
      traceBellMajorDialTicks(ctx, cxB, cyB, rTick0, rTick1, quadB);
    }
    ctx.stroke();
  }

  // 2b. Inlaid silver-amethyst acoustic tuning-node corner brackets at both arc-free corners +
  //     45-degree moonlight-amethyst keystone ticks on 'major' bell-echo medallions (size >= 16).
  if (size >= 16) {
    const claspLW = size * 0.017;
    const inNear = size * 0.1;
    const inFar = size * 0.18;
    const outFar = size * 0.82;
    const outNear = size * 0.9;
    const shNear = size * 0.12;
    const shFar = size * 0.18;
    const shOutFar = size * 0.82;
    const shOutNear = size * 0.88;

    // Recessed shadow bracket backing (crackInk@0.62 -> 0 extra rgba tokens, 0 non-ink area).
    ctx.strokeStyle = withAlpha(p.crackInk, 0.62);
    ctx.lineWidth = claspLW;
    ctx.beginPath();
    if (parity === 0) {
      // Arc-free corners: TR & BL (lock across adjacent tiles into 2x2 mid-edge tuning clasps).
      ctx.moveTo(x + shOutFar, y + shNear);
      ctx.lineTo(x + shOutNear, y + shNear);
      ctx.lineTo(x + shOutNear, y + shFar);
      ctx.moveTo(x + shNear, y + shOutFar);
      ctx.lineTo(x + shNear, y + shOutNear);
      ctx.lineTo(x + shFar, y + shOutNear);
    } else {
      // Arc-free corners: TL & BR.
      ctx.moveTo(x + shFar, y + shNear);
      ctx.lineTo(x + shNear, y + shNear);
      ctx.lineTo(x + shNear, y + shFar);
      ctx.moveTo(x + shOutNear, y + shOutFar);
      ctx.lineTo(x + shOutNear, y + shOutNear);
      ctx.lineTo(x + shOutFar, y + shOutNear);
    }
    ctx.stroke();

    // Crisp silver-amethyst tuning-node corner clasps + 45-degree major medallion keystone ticks.
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.07);
    ctx.lineWidth = claspLW;
    ctx.beginPath();
    if (parity === 0) {
      ctx.moveTo(x + outFar, y + inNear);
      ctx.lineTo(x + outNear, y + inNear);
      ctx.lineTo(x + outNear, y + inFar);
      ctx.moveTo(x + inNear, y + outFar);
      ctx.lineTo(x + inNear, y + outNear);
      ctx.lineTo(x + inFar, y + outNear);
    } else {
      ctx.moveTo(x + inFar, y + inNear);
      ctx.lineTo(x + inNear, y + inNear);
      ctx.lineTo(x + inNear, y + inFar);
      ctx.moveTo(x + outNear, y + outFar);
      ctx.lineTo(x + outNear, y + outNear);
      ctx.lineTo(x + outFar, y + outNear);
    }
    if (tierA === 'major') {
      const k0 = size * 0.34 * Math.SQRT1_2;
      const k1 = size * 0.46 * Math.SQRT1_2;
      const sxA = quadA === 0 ? 1 : -1;
      ctx.moveTo(cxA + sxA * k0, cyA + k0);
      ctx.lineTo(cxA + sxA * k1, cyA + k1);
    }
    if (tierB === 'major') {
      const k0 = size * 0.34 * Math.SQRT1_2;
      const k1 = size * 0.46 * Math.SQRT1_2;
      const sxB = quadB === 2 ? -1 : 1;
      ctx.moveTo(cxB + sxB * k0, cyB - k0);
      ctx.lineTo(cxB + sxB * k1, cyB - k1);
    }
    ctx.stroke();
  }

  // 3. 'major' inner resonant hairline veins keyed strictly by shared vertex (vx, vy).
  const majorInnerLineW = Math.max(0.85, 1.0 * scale);
  if (
    (tierA === 'major' || tierB === 'major') &&
    rMajorInner > majorInnerLineW * 0.5 &&
    rMajorInner + majorInnerLineW * 0.5 <= size
  ) {
    ctx.lineWidth = majorInnerLineW;
    if (tierA === 'major' && tierB === 'major') {
      const styleA = resolveBellRingStrokeStyle(p, vxA, vyA);
      const styleB = resolveBellRingStrokeStyle(p, vxB, vyB);
      if (styleA === styleB) {
        ctx.strokeStyle = styleA;
        ctx.beginPath();
        traceBellCornerArc(ctx, cxA, cyA, rMajorInner, quadA);
        traceBellCornerArc(ctx, cxB, cyB, rMajorInner, quadB);
        ctx.stroke();
      } else {
        ctx.strokeStyle = styleA;
        ctx.beginPath();
        traceBellCornerArc(ctx, cxA, cyA, rMajorInner, quadA);
        ctx.stroke();

        ctx.strokeStyle = styleB;
        ctx.beginPath();
        traceBellCornerArc(ctx, cxB, cyB, rMajorInner, quadB);
        ctx.stroke();
      }
    } else if (tierA === 'major') {
      ctx.strokeStyle = resolveBellRingStrokeStyle(p, vxA, vyA);
      ctx.beginPath();
      traceBellCornerArc(ctx, cxA, cyA, rMajorInner, quadA);
      ctx.stroke();
    } else {
      ctx.strokeStyle = resolveBellRingStrokeStyle(p, vxB, vyB);
      ctx.beginPath();
      traceBellCornerArc(ctx, cxB, cyB, rMajorInner, quadB);
      ctx.stroke();
    }
  }

  // 4. 'minor' quieter recessed acoustic grooves + faint inner chime thread (size >= 12).
  const minorOuterLineW = Math.max(0.85, 0.95 * scale);
  if (
    (tierA === 'minor' || tierB === 'minor') &&
    rMinorOuter > minorOuterLineW * 0.5 &&
    rMinorOuter + minorOuterLineW * 0.5 <= size
  ) {
    ctx.strokeStyle = withAlpha(p.crackInk, 0.54);
    ctx.lineWidth = minorOuterLineW;
    ctx.beginPath();
    if (tierA === 'minor') {
      traceBellCornerArc(ctx, cxA, cyA, rMinorOuter, quadA);
    }
    if (tierB === 'minor') {
      traceBellCornerArc(ctx, cxB, cyB, rMinorOuter, quadB);
    }
    ctx.stroke();

    if (size >= 12) {
      ctx.strokeStyle = withAlpha(p.accentMid, 0.1);
      ctx.lineWidth = Math.max(0.75, 0.85 * scale);
      ctx.beginPath();
      if (tierA === 'minor') {
        traceBellCornerArc(ctx, cxA, cyA, rMinorInner, quadA);
      }
      if (tierB === 'minor') {
        traceBellCornerArc(ctx, cxB, cyB, rMinorInner, quadB);
      }
      ctx.stroke();
    }
  }

  // 5. Per-tile weathered orthogonal/stepped outer-margin stone fracture (~22%, size >= 12).
  if (size >= 12 && crackRoll < 0.22) {
    const startIn = halfMortar;
    const endIn = size * 0.13;
    if (endIn > startIn + 0.4) {
      const midIn = (startIn + endIn) * 0.5;
      const pos = size * crackPosRatio;
      const stepAlong = crackDir * size * 0.045;
      const lipOff = Math.min(Math.max(0.45, 0.65 * scale), size * 0.02, startIn * 0.85);

      let p0x = 0;
      let p0y = 0;
      let p1x = 0;
      let p1y = 0;
      let p2x = 0;
      let p2y = 0;
      let p3x = 0;
      let p3y = 0;

      if (crackEdge === 0) {
        p0x = x + pos;
        p0y = y + startIn;
        p1x = x + pos;
        p1y = y + midIn;
        p2x = x + pos + stepAlong;
        p2y = y + midIn;
        p3x = x + pos + stepAlong;
        p3y = y + endIn;
      } else if (crackEdge === 1) {
        p0x = x + pos;
        p0y = y + size - startIn;
        p1x = x + pos;
        p1y = y + size - midIn;
        p2x = x + pos + stepAlong;
        p2y = y + size - midIn;
        p3x = x + pos + stepAlong;
        p3y = y + size - endIn;
      } else if (crackEdge === 2) {
        p0x = x + startIn;
        p0y = y + pos;
        p1x = x + midIn;
        p1y = y + pos;
        p2x = x + midIn;
        p2y = y + pos + stepAlong;
        p3x = x + endIn;
        p3y = y + pos + stepAlong;
      } else {
        p0x = x + size - startIn;
        p0y = y + pos;
        p1x = x + size - midIn;
        p1y = y + pos;
        p2x = x + size - midIn;
        p2y = y + pos + stepAlong;
        p3x = x + size - endIn;
        p3y = y + pos + stepAlong;
      }

      const p0LipX = crackEdge === 3 ? p0x : p0x + lipOff;
      const p0LipY = crackEdge === 1 ? p0y : p0y + lipOff;
      ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.04);
      ctx.lineWidth = Math.max(0.7, 0.8 * scale);
      ctx.beginPath();
      ctx.moveTo(p0LipX, p0LipY);
      ctx.lineTo(p1x + lipOff, p1y + lipOff);
      ctx.lineTo(p2x + lipOff, p2y + lipOff);
      ctx.lineTo(p3x + lipOff, p3y + lipOff);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(p.crackInk, 0.54);
      ctx.lineWidth = Math.max(0.8, 0.95 * scale);
      ctx.beginPath();
      ctx.moveTo(p0x, p0y);
      ctx.lineTo(p1x, p1y);
      ctx.lineTo(p2x, p2y);
      ctx.lineTo(p3x, p3y);
      ctx.stroke();
    }
  }

  // 6. Per-tile subtle amethyst-slate patina / wear flecks (~26%, size >= 12).
  if (size >= 12 && patinaRoll < 0.26) {
    const edgeHoriz = patinaEdge < 2;
    const anchorX = edgeHoriz
      ? x + size * patinaAnchorT
      : patinaEdge === 2
        ? x + size * 0.13
        : x + size * 0.87;
    const anchorY = edgeHoriz
      ? patinaEdge === 0
        ? y + size * 0.13
        : y + size * 0.87
      : y + size * patinaAnchorT;

    const majorRA = Math.max(0.85, size * (0.022 + patinaScaleA * 0.016));
    const minorRA = Math.max(0.6, size * (0.013 + patinaScaleA * 0.01));
    const rxA = edgeHoriz ? majorRA : minorRA;
    const ryA = edgeHoriz ? minorRA : majorRA;
    const padXA = rxA + Math.max(0.35, size * 0.02);
    const padYA = ryA + Math.max(0.35, size * 0.02);
    const fxA = clampCoord(anchorX + (edgeHoriz ? patinaAlongA : patinaCrossA), x + padXA, x + size - padXA);
    const fyA = clampCoord(anchorY + (edgeHoriz ? patinaCrossA : patinaAlongA), y + padYA, y + size - padYA);

    ctx.fillStyle = withAlpha(p.crackInk, 0.28);
    fillLocalEllipse(ctx, fxA, fyA, rxA, ryA);

    if (patinaCount === 2) {
      const majorRB = Math.max(0.75, size * (0.018 + patinaScaleB * 0.014));
      const minorRB = Math.max(0.55, size * (0.011 + patinaScaleB * 0.009));
      const rxB = edgeHoriz ? majorRB : minorRB;
      const ryB = edgeHoriz ? minorRB : majorRB;
      const padXB = rxB + Math.max(0.35, size * 0.02);
      const padYB = ryB + Math.max(0.35, size * 0.02);
      const fxB = clampCoord(anchorX + (edgeHoriz ? patinaAlongB : patinaCrossB), x + padXB, x + size - padXB);
      const fyB = clampCoord(anchorY + (edgeHoriz ? patinaCrossB : patinaAlongB), y + padYB, y + size - padYB);
      fillLocalEllipse(ctx, fxB, fyB, rxB, ryB);
    }

    const hiRx = rxA * 0.72;
    const hiRy = ryA * 0.72;
    const hiOff = Math.min(Math.max(0.4, 0.65 * scale), size * 0.018);
    const hfx = clampCoord(fxA + hiOff, x + hiRx + 0.2, x + size - hiRx - 0.2);
    const hfy = clampCoord(fyA + hiOff, y + hiRy + 0.2, y + size - hiRy - 0.2);
    ctx.fillStyle = withAlpha(p.wallTrimSubtle, 0.06);
    fillLocalEllipse(ctx, hfx, hfy, hiRx, hiRy);
  }

  // 7. Per-tile center acoustic tuning pin / resonant lozenge stud (~28%, size >= 16).
  //    Strictly inside [0.38*size..0.62*size] with >= 1.5px painted-edge-to-painted-edge clearance
  //    to all corner arcs at 16px while preserving full 0.075*size stud geometry at 20px..48px+.
  if (size >= 16 && studRoll < 0.28) {
    const cx = x + size * 0.5;
    const cy = y + size * 0.5;
    const collarLineW = Math.max(0.7, 0.85 * scale);
    const bevelLineW = Math.max(0.65, 0.8 * scale);
    const maxSafeCollarR =
      (size * (Math.SQRT1_2 - 0.52) - roomMortarW * 0.5 - Math.max(collarLineW, bevelLineW) * 0.5 - 1.56) *
      Math.SQRT2;
    const collarR = Math.min(size * 0.075, Math.max(0.75, maxSafeCollarR));
    const coreR = collarR * (0.038 / 0.075);

    // 7a. Recessed collar fill (FIRST)
    ctx.fillStyle = withAlpha(p.crackInk, 0.5);
    ctx.beginPath();
    ctx.moveTo(cx, cy - collarR);
    ctx.lineTo(cx + collarR, cy);
    ctx.lineTo(cx, cy + collarR);
    ctx.lineTo(cx - collarR, cy);
    ctx.closePath();
    ctx.fill();

    // 7b. Recessed collar border stroke (SECOND)
    ctx.strokeStyle = withAlpha(p.crackInk, 0.5);
    ctx.lineWidth = collarLineW;
    ctx.beginPath();
    ctx.moveTo(cx, cy - collarR);
    ctx.lineTo(cx + collarR, cy);
    ctx.lineTo(cx, cy + collarR);
    ctx.lineTo(cx - collarR, cy);
    ctx.closePath();
    ctx.stroke();

    // 7c. Lower catchlight bevel lip (THIRD)
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
    ctx.lineWidth = bevelLineW;
    ctx.beginPath();
    ctx.moveTo(cx - collarR, cy);
    ctx.lineTo(cx, cy + collarR);
    ctx.lineTo(cx + collarR, cy);
    ctx.stroke();

    // 7d. Tiny muted chime-bronze inner lozenge core (FOURTH)
    ctx.fillStyle = withAlpha(p.accentMid, 0.18);
    ctx.beginPath();
    ctx.moveTo(cx, cy - coreR);
    ctx.lineTo(cx + coreR, cy);
    ctx.lineTo(cx, cy + coreR);
    ctx.lineTo(cx - coreR, cy);
    ctx.closePath();
    ctx.fill();
  }
}

function isValidFloorThemePalette(palette: unknown): palette is FloorThemePalette {
  if (palette === null || palette === undefined || typeof palette !== 'object') {
    return false;
  }
  try {
    const p = palette as Partial<FloorThemePalette>;
    return (
      typeof p.abyssBg === 'string' &&
      p.abyssBg.length > 0 &&
      typeof p.abyssGlint === 'string' &&
      p.abyssGlint.length > 0 &&
      typeof p.floorBase === 'string' &&
      p.floorBase.length > 0 &&
      typeof p.floorWash === 'string' &&
      p.floorWash.length > 0 &&
      typeof p.wallFace === 'string' &&
      p.wallFace.length > 0 &&
      typeof p.wallCap === 'string' &&
      p.wallCap.length > 0 &&
      typeof p.wallShadowInk === 'string' &&
      p.wallShadowInk.length > 0 &&
      typeof p.wallTrimSubtle === 'string' &&
      p.wallTrimSubtle.length > 0 &&
      typeof p.wallTrimStrong === 'string' &&
      p.wallTrimStrong.length > 0 &&
      typeof p.wallRimColor === 'string' &&
      p.wallRimColor.length > 0 &&
      typeof p.accentDark === 'string' &&
      p.accentDark.length > 0 &&
      typeof p.accentMid === 'string' &&
      p.accentMid.length > 0 &&
      typeof p.accentBright === 'string' &&
      p.accentBright.length > 0 &&
      typeof p.crackInk === 'string' &&
      p.crackInk.length > 0 &&
      typeof p.lanternCorePrimary === 'string' &&
      p.lanternCorePrimary.length > 0 &&
      typeof p.lanternCoreBright === 'string' &&
      p.lanternCoreBright.length > 0 &&
      typeof p.lanternCoreMuted === 'string' &&
      p.lanternCoreMuted.length > 0
    );
  } catch {
    return false;
  }
}

function isValidFloorTheme(theme: unknown): theme is FloorThemeSpec {
  if (
    theme === FLOOR_THEMES[1] ||
    theme === FLOOR_THEMES[2] ||
    theme === FLOOR_THEMES[3] ||
    theme === FLOOR_THEMES[4] ||
    theme === FLOOR_THEMES[5]
  ) {
    return true;
  }
  if (theme === null || theme === undefined || typeof theme !== 'object') {
    return false;
  }
  try {
    const candidate = theme as Partial<FloorThemeSpec>;
    return typeof candidate.motif === 'string' && isValidFloorThemePalette(candidate.palette);
  } catch {
    return false;
  }
}

function hasBasicFloorCanvasCtx(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    return false;
  }
  try {
    const c = ctx as Partial<CanvasRenderingContext2D>;
    return (
      typeof c.save === 'function' &&
      typeof c.restore === 'function' &&
      typeof c.fillRect === 'function' &&
      typeof c.beginPath === 'function' &&
      typeof c.moveTo === 'function' &&
      typeof c.lineTo === 'function' &&
      typeof c.closePath === 'function' &&
      typeof c.arc === 'function' &&
      typeof c.fill === 'function' &&
      typeof c.stroke === 'function'
    );
  } catch {
    return false;
  }
}

function hasBasicWallCapCanvasCtx(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    return false;
  }
  try {
    const c = ctx as Partial<CanvasRenderingContext2D>;
    return (
      typeof c.beginPath === 'function' &&
      typeof c.stroke === 'function' &&
      typeof c.fill === 'function' &&
      typeof c.moveTo === 'function' &&
      typeof c.lineTo === 'function'
    );
  } catch {
    return false;
  }
}

const SCRATCH_CUSTOM_FLOOR_PALETTE: { -readonly [K in keyof FloorThemePalette]: string } = {
  abyssBg: '',
  abyssGlint: '',
  floorBase: '',
  floorWash: '',
  wallFace: '',
  wallCap: '',
  wallShadowInk: '',
  wallTrimSubtle: '',
  wallTrimStrong: '',
  wallRimColor: '',
  accentDark: '',
  accentMid: '',
  accentBright: '',
  crackInk: '',
  lanternCorePrimary: '',
  lanternCoreBright: '',
  lanternCoreMuted: '',
};

const SCRATCH_CUSTOM_FLOOR_THEME: { -readonly [K in keyof FloorThemeSpec]: FloorThemeSpec[K] } = {
  floor: 1,
  id: 'courtyard',
  title: '',
  englishTitle: '',
  motif: 'flagstone',
  palette: SCRATCH_CUSTOM_FLOOR_PALETTE,
};

let customFloorThemeScratchInUse = false;

/**
 * Validates and single-reads `theme.motif`, `theme.palette`, and every palette token once
 * inside `try/catch` into a zero-allocation scratch snapshot when non-reentrant (with O(1)
 * identity fast path for canonical frozen `FLOOR_THEMES[1..5]`, and an isolated plain object
 * snapshot under nested re-entrancy), eliminating throwing-getter crashes, TOCTOU drift, and
 * re-entrant scratch corruption across `drawThemedFloorSurface` and `drawThemedWallCapRelief`.
 */
function resolveSafeFloorThemeSnapshot(theme: unknown): FloorThemeSpec | null {
  if (theme === FLOOR_THEMES[1]) return FLOOR_THEMES[1];
  if (theme === FLOOR_THEMES[2]) return FLOOR_THEMES[2];
  if (theme === FLOOR_THEMES[3]) return FLOOR_THEMES[3];
  if (theme === FLOOR_THEMES[4]) return FLOOR_THEMES[4];
  if (theme === FLOOR_THEMES[5]) return FLOOR_THEMES[5];
  if (theme === null || theme === undefined || typeof theme !== 'object') {
    return null;
  }
  try {
    const candidate = theme as Partial<FloorThemeSpec>;
    const motif: unknown = candidate.motif;
    if (typeof motif !== 'string') {
      return null;
    }
    const palette: unknown = candidate.palette;
    if (palette === null || palette === undefined || typeof palette !== 'object') {
      return null;
    }
    const p = palette as Partial<FloorThemePalette>;
    const abyssBg: unknown = p.abyssBg;
    const abyssGlint: unknown = p.abyssGlint;
    const floorBase: unknown = p.floorBase;
    const floorWash: unknown = p.floorWash;
    const wallFace: unknown = p.wallFace;
    const wallCap: unknown = p.wallCap;
    const wallShadowInk: unknown = p.wallShadowInk;
    const wallTrimSubtle: unknown = p.wallTrimSubtle;
    const wallTrimStrong: unknown = p.wallTrimStrong;
    const wallRimColor: unknown = p.wallRimColor;
    const accentDark: unknown = p.accentDark;
    const accentMid: unknown = p.accentMid;
    const accentBright: unknown = p.accentBright;
    const crackInk: unknown = p.crackInk;
    const lanternCorePrimary: unknown = p.lanternCorePrimary;
    const lanternCoreBright: unknown = p.lanternCoreBright;
    const lanternCoreMuted: unknown = p.lanternCoreMuted;
    if (
      typeof abyssBg !== 'string' ||
      abyssBg.length === 0 ||
      typeof abyssGlint !== 'string' ||
      abyssGlint.length === 0 ||
      typeof floorBase !== 'string' ||
      floorBase.length === 0 ||
      typeof floorWash !== 'string' ||
      floorWash.length === 0 ||
      typeof wallFace !== 'string' ||
      wallFace.length === 0 ||
      typeof wallCap !== 'string' ||
      wallCap.length === 0 ||
      typeof wallShadowInk !== 'string' ||
      wallShadowInk.length === 0 ||
      typeof wallTrimSubtle !== 'string' ||
      wallTrimSubtle.length === 0 ||
      typeof wallTrimStrong !== 'string' ||
      wallTrimStrong.length === 0 ||
      typeof wallRimColor !== 'string' ||
      wallRimColor.length === 0 ||
      typeof accentDark !== 'string' ||
      accentDark.length === 0 ||
      typeof accentMid !== 'string' ||
      accentMid.length === 0 ||
      typeof accentBright !== 'string' ||
      accentBright.length === 0 ||
      typeof crackInk !== 'string' ||
      crackInk.length === 0 ||
      typeof lanternCorePrimary !== 'string' ||
      lanternCorePrimary.length === 0 ||
      typeof lanternCoreBright !== 'string' ||
      lanternCoreBright.length === 0 ||
      typeof lanternCoreMuted !== 'string' ||
      lanternCoreMuted.length === 0
    ) {
      return null;
    }
    if (!customFloorThemeScratchInUse) {
      customFloorThemeScratchInUse = true;
      SCRATCH_CUSTOM_FLOOR_PALETTE.abyssBg = abyssBg;
      SCRATCH_CUSTOM_FLOOR_PALETTE.abyssGlint = abyssGlint;
      SCRATCH_CUSTOM_FLOOR_PALETTE.floorBase = floorBase;
      SCRATCH_CUSTOM_FLOOR_PALETTE.floorWash = floorWash;
      SCRATCH_CUSTOM_FLOOR_PALETTE.wallFace = wallFace;
      SCRATCH_CUSTOM_FLOOR_PALETTE.wallCap = wallCap;
      SCRATCH_CUSTOM_FLOOR_PALETTE.wallShadowInk = wallShadowInk;
      SCRATCH_CUSTOM_FLOOR_PALETTE.wallTrimSubtle = wallTrimSubtle;
      SCRATCH_CUSTOM_FLOOR_PALETTE.wallTrimStrong = wallTrimStrong;
      SCRATCH_CUSTOM_FLOOR_PALETTE.wallRimColor = wallRimColor;
      SCRATCH_CUSTOM_FLOOR_PALETTE.accentDark = accentDark;
      SCRATCH_CUSTOM_FLOOR_PALETTE.accentMid = accentMid;
      SCRATCH_CUSTOM_FLOOR_PALETTE.accentBright = accentBright;
      SCRATCH_CUSTOM_FLOOR_PALETTE.crackInk = crackInk;
      SCRATCH_CUSTOM_FLOOR_PALETTE.lanternCorePrimary = lanternCorePrimary;
      SCRATCH_CUSTOM_FLOOR_PALETTE.lanternCoreBright = lanternCoreBright;
      SCRATCH_CUSTOM_FLOOR_PALETTE.lanternCoreMuted = lanternCoreMuted;
      SCRATCH_CUSTOM_FLOOR_THEME.motif = motif as FloorSurfaceMotif;
      return SCRATCH_CUSTOM_FLOOR_THEME;
    }
    return {
      floor: 1,
      id: 'courtyard',
      title: '',
      englishTitle: '',
      motif: motif as FloorSurfaceMotif,
      palette: {
        abyssBg,
        abyssGlint,
        floorBase,
        floorWash,
        wallFace,
        wallCap,
        wallShadowInk,
        wallTrimSubtle,
        wallTrimStrong,
        wallRimColor,
        accentDark,
        accentMid,
        accentBright,
        crackInk,
        lanternCorePrimary,
        lanternCoreBright,
        lanternCoreMuted,
      },
    };
  } catch {
    return null;
  }
}

const EMPTY_SURFACE_LINE_DASH: number[] = [];

function clearActiveStrokeDash(ctx: CanvasRenderingContext2D): readonly number[] | null {
  let getFn: CanvasRenderingContext2D['getLineDash'] | undefined;
  let setFn: CanvasRenderingContext2D['setLineDash'] | undefined;
  try {
    getFn = ctx.getLineDash;
    setFn = ctx.setLineDash;
  } catch {
    return null;
  }
  if (typeof getFn !== 'function' || typeof setFn !== 'function') {
    return null;
  }
  try {
    const current = getFn.call(ctx);
    if (Array.isArray(current)) {
      if (current.length === 0) {
        return null;
      }
      setFn.call(ctx, EMPTY_SURFACE_LINE_DASH);
      return current;
    }
  } catch {
    // Fall through to fail-closed dash reset below when getLineDash throws or returns a non-array.
  }
  try {
    setFn.call(ctx, EMPTY_SURFACE_LINE_DASH);
  } catch {
    // Ignore minimal or hostile canvas mocks whose setLineDash throws.
  }
  return null;
}

function restoreActiveStrokeDash(ctx: CanvasRenderingContext2D, segments: readonly number[]): void {
  try {
    const setFn = ctx.setLineDash;
    if (typeof setFn === 'function') {
      setFn.call(ctx, segments);
    }
  } catch {
    // Ignore minimal or hostile canvas mocks whose setLineDash throws during unwind.
  }
}

/**
 * Draws the floor-themed walkable surface for Floors 1–5.
 * Optional `corridorAxis` switches all 5 floors between open room paving (`'none'`)
 * and dedicated directional 1-tile corridor paving (`'horizontal'` | `'vertical'`).
 */
export function drawThemedFloorSurface(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  gridX: number,
  gridY: number,
  x: number,
  y: number,
  size: number,
  corridorAxis: CorridorAxis = 'none',
): void {
  if (
    !hasBasicFloorCanvasCtx(ctx) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(size) ||
    !Number.isFinite(gridX) ||
    !Number.isFinite(gridY) ||
    size <= 0
  ) {
    return;
  }
  const scale = size / TILE_METRICS.size;
  if (
    !Number.isFinite(x * 2) ||
    !Number.isFinite(y * 2) ||
    !Number.isFinite(size * 2) ||
    !Number.isFinite(x + size) ||
    !Number.isFinite(y + size) ||
    !Number.isFinite(x - size) ||
    !Number.isFinite(y - size) ||
    !Number.isFinite((x + size) * 2) ||
    !Number.isFinite((y + size) * 2) ||
    !Number.isFinite(scale) ||
    !Number.isFinite(scale * 2)
  ) {
    return;
  }
  const safeTheme = resolveSafeFloorThemeSnapshot(theme);
  if (safeTheme === null) {
    return;
  }
  const prevTileRngState = tileRngState;
  try {
    const prevDash = clearActiveStrokeDash(ctx);
    try {
      switch (safeTheme.motif) {
        case 'stele_slab':
          drawSteleCloisterFloor(ctx, safeTheme, gridX, gridY, x, y, size, corridorAxis);
          return;
        case 'seal_grid':
          drawSealCourtFloor(ctx, safeTheme, gridX, gridY, x, y, size, corridorAxis);
          return;
        case 'aqueduct_grate':
          drawAqueductFloor(ctx, safeTheme, gridX, gridY, x, y, size, corridorAxis);
          return;
        case 'bell_arc':
          drawBellGalleryFloor(ctx, safeTheme, gridX, gridY, x, y, size, corridorAxis);
          return;
        case 'flagstone':
        default:
          drawCourtyardFloor(ctx, safeTheme, gridX, gridY, x, y, size, corridorAxis);
      }
    } finally {
      if (prevDash !== null) {
        restoreActiveStrokeDash(ctx, prevDash);
      }
    }
  } finally {
    tileRngState = prevTileRngState;
    if (safeTheme === SCRATCH_CUSTOM_FLOOR_THEME) {
      customFloorThemeScratchInUse = false;
    }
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
      // Sculptural stepped-shoulder arched stele tablet + horizontal cornice lintel +
      // 3 weathered asymmetric vertical epitaph inscription columns (distinct in 1-bit grayscale;
      // variant !== 0 is dispatched to drawSteleCloisterWallCapPedimentRelief below).
      const x0 = rx + dx;
      const y0 = ry + dy;
      const x1 = x0 + rw;
      const y1 = y0 + rh;
      const cx = x0 + rw * 0.5;
      const crownR = Math.min(rw * 0.22, rh * 0.34);
      const springY = y0 + crownR;
      const shL = x0 + rw * 0.14;
      const shR = x1 - rw * 0.14;
      const plinthY = y1 - rh * 0.16;

      ctx.moveTo(x0, y1);
      ctx.lineTo(x0, plinthY);
      ctx.lineTo(shL, plinthY);
      ctx.lineTo(shL, springY);
      ctx.lineTo(cx - crownR, springY);
      traceUpperSemiArch(ctx, cx, springY, crownR);
      ctx.lineTo(shR, springY);
      ctx.lineTo(shR, plinthY);
      ctx.lineTo(x1, plinthY);
      ctx.lineTo(x1, y1);
      closeSubpathOrLineTo(ctx, x0, y1);

      const lintelY = springY + (plinthY - springY) * 0.24;
      const colTop = lintelY + (plinthY - lintelY) * 0.22;
      const colBot = plinthY - (plinthY - lintelY) * 0.14;
      const innerSpanW = shR - shL;
      const col1 = shL + innerSpanW * 0.24;
      const col3 = shL + innerSpanW * 0.76;
      ctx.moveTo(shL + innerSpanW * 0.14, lintelY);
      ctx.lineTo(shR - innerSpanW * 0.14, lintelY);
      ctx.moveTo(col1, colTop);
      ctx.lineTo(col1, colBot);
      ctx.moveTo(cx, colTop);
      ctx.lineTo(cx, colBot - (colBot - colTop) * 0.24);
      ctx.moveTo(col3, colTop);
      ctx.lineTo(col3, colBot - (colBot - colTop) * 0.1);
      break;
    }

    case 'seal_grid': {
      // Concentric double-square bronze seal impression (variant !== 0 is dispatched to
      // drawSealCourtWallCapCofferRelief below).
      const innerPad = Math.min(rw, rh) * 0.24;
      traceRectPath(ctx, rx + dx, ry + dy, rw, rh);
      traceRectPath(
        ctx,
        rx + innerPad + dx,
        ry + innerPad + dy,
        rw - innerPad * 2,
        rh - innerPad * 2,
      );
      break;
    }

    case 'aqueduct_grate': {
      if (variant === 0) {
        // 4 parallel vertical drip-fluted drainage channels (bit-identical baseline).
        const cols = 4;
        const step = rw / (cols - 1);
        for (let i = 0; i < cols; i += 1) {
          const cx = rx + step * i + dx;
          ctx.moveTo(cx, ry + dy);
          ctx.lineTo(cx, ry + rh + dy);
        }
      } else {
        // Carved arched sluice-culvert gate + horizontal weir crossbar + twin outer vertical sluice-guide flutes.
        const cx = rx + rw * 0.5 + dx;
        const archBaseY = ry + rh * 0.78 + dy;
        const archR = Math.min(rw * 0.24, rh * 0.52);

        // Twin outer vertical sluice-guide flutes.
        ctx.moveTo(rx + dx, ry + dy);
        ctx.lineTo(rx + dx, ry + rh + dy);
        ctx.moveTo(rx + rw + dx, ry + dy);
        ctx.lineTo(rx + rw + dx, ry + rh + dy);

        // Centered vaulted sluice-gate arch + horizontal weir crossbar spanning the sluice opening.
        ctx.moveTo(cx - archR, archBaseY);
        traceUpperSemiArch(ctx, cx, archBaseY, archR);
        ctx.moveTo(cx - archR, archBaseY);
        ctx.lineTo(cx + archR, archBaseY);
      }
      break;
    }

    case 'bell_arc': {
      // Vaulted bell-arch dome + hanging central clapper tick kept strictly inside the arch dome
      // (variant !== 0 is dispatched to drawBellGalleryWallCapArchitraveRelief below).
      const cx = rx + rw * 0.5 + dx;
      const baseY = ry + rh + dy;
      const archR = Math.min(rw * 0.44, rh * 0.78);
      const clapperBotOffset = Math.min(rh * 0.1, archR * 0.14);
      ctx.moveTo(cx - archR, baseY);
      traceUpperSemiArch(ctx, cx, baseY, archR);
      ctx.moveTo(cx, baseY - archR * 0.72);
      ctx.lineTo(cx, baseY - clapperBotOffset);
      break;
    }

    case 'flagstone':
    default:
      traceRectPath(ctx, rx + dx, ry + dy, rw, rh);
      break;
  }
  ctx.stroke();
}

/**
 * 1F · 残灯外庭 wall-cap `variant !== 0` carved architectural relief:
 * "残灯壁龛拱券" (Recessed Courtyard Lantern-Niche Parapet Arch) — a quiet dark recessed
 * arched lantern-niche backing framed by twin stepped stone jamb piers with mid-course
 * mortar notches and a subtle nested inner coping catchlight (vault + hearth-sill ledge).
 * Strictly zero-allocation, reuses locked Floor 1 tokens, insulates `lineCap='butt'` /
 * `lineJoin='miter'`, and keeps every painted pixel (including `lineWidth * 0.5`) inside
 * `[rx, rx + rw] x [ry, ry + rh]` with positive internal clearances across all aspect ratios.
 */
function drawCourtyardWallCapNicheRelief(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  scale: number,
  grooveW: number,
): void {
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  const prevFillStyle = ctx.fillStyle;

  try {
    const strokeW = Math.min(grooveW, rw * 0.11, rh * 0.16);
    const catchW = Math.min(Math.max(0.65, 0.8 * scale), strokeW * 0.85);
    const halfS = strokeW * 0.5;
    const halfC = catchW * 0.5;

    // Inset outer centerlines by halfS so all mitered/butt painted strokes stay strictly inside [rx..rx+rw] x [ry..ry+rh].
    const x0 = rx + halfS;
    const x1 = rx + rw - halfS;
    const y0 = ry + halfS;
    const y1 = ry + rh - halfS;
    const innerW = rw - strokeW;
    const innerH = rh - strokeW;
    const cx = rx + rw * 0.5;
    const midY = (y0 + y1) * 0.5;

    // Centered recessed D-arch lantern niche (semicircular vault + vertical cheek walls + flat stone sill).
    const archR = Math.min(innerW * 0.23, innerH * 0.62);
    const cheekH = Math.min(innerH - archR, archR * 1.4);
    const nicheH = archR + cheekH;
    const nicheTopY = y0 + (innerH - nicheH) * 0.5;
    const springY = nicheTopY + archR;
    const sillY = nicheTopY + nicheH;

    // Flanking stepped stone parapet jamb shoulders & mid-course mortar notch teeth.
    const jambArm = innerW * 0.14;
    const jambMidArm = jambArm * 0.72;
    const hasArc = hasCtxMethod(ctx, 'arc');

    ctx.lineCap = 'butt';
    ctx.lineJoin = hasArc ? 'miter' : 'bevel';

    // 1. Quiet dark recessed arched lantern-niche cavity backing (reuses locked 1F wallShadowInk@0.42).
    ctx.fillStyle = withAlpha(p.wallShadowInk, 0.42);
    ctx.beginPath();
    ctx.moveTo(cx - archR, sillY);
    ctx.lineTo(cx - archR, springY);
    traceUpperSemiArch(ctx, cx, springY, archR);
    ctx.lineTo(cx + archR, sillY);
    closeSubpathOrLineTo(ctx, cx - archR, sillY);
    ctx.fill();

    // 1b. Stepped moonlit courtyard parapet eave cornice (wallTrimStrong@0.64) + 4 symmetrical
    //     upper+lower gilded lantern-cresset parapet plaques (eaveTimber) nested inside flanking
    //     jamb bays using strictly translation-invariant local guards in innerW/innerH.
    const eaveCorniceW = Math.min(Math.max(0.62, 0.78 * scale), strokeW * 0.82);
    const halfE = eaveCorniceW * 0.5;
    const eaveIn =
      halfS + halfE + Math.max(0.18, Math.min(0.24 * scale, innerW * 0.03, innerH * 0.05));
    const eaveSidePad = Math.max(0.26, Math.min(0.43 * scale, innerW * 0.028));
    const eaveNichePad = Math.max(0.32, innerW * 0.036);
    const eaveL0Off = halfS + eaveSidePad;
    const eaveL1Off = innerW * 0.5 - archR - halfS - eaveNichePad;
    const eaveSpanX = eaveL1Off - eaveL0Off;
    if (eaveSpanX > 0.35 && eaveIn + halfE < innerH * 0.5 - halfS - 0.12) {
      const eaveL0 = x0 + eaveL0Off;
      const eaveL1 = x0 + eaveL1Off;
      const eaveR0 = x1 - eaveL1Off;
      const eaveR1 = x1 - eaveL0Off;
      const eaveTopY = y0 + eaveIn;
      const eaveBotY = y1 - eaveIn;

      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.64);
      ctx.lineWidth = eaveCorniceW;
      ctx.beginPath();
      ctx.moveTo(eaveL0, eaveTopY);
      ctx.lineTo(eaveL1, eaveTopY);
      ctx.moveTo(eaveL0, eaveBotY);
      ctx.lineTo(eaveL1, eaveBotY);
      ctx.moveTo(eaveR0, eaveTopY);
      ctx.lineTo(eaveR1, eaveTopY);
      ctx.moveTo(eaveR0, eaveBotY);
      ctx.lineTo(eaveR1, eaveBotY);
      ctx.stroke();

      // 4 symmetrical upper+lower gilded lantern-cresset parapet plaques tucked strictly between
      // eave cornice bars and midY jamb notches in a single batched eaveTimber fill() pass.
      const fasciaPadY = Math.max(0.24, Math.min(0.42 * scale, innerH * 0.03));
      const fasciaTopOff = eaveIn + halfE + fasciaPadY;
      const fasciaBotLimitOff = innerH * 0.5 - halfS - fasciaPadY;
      const fasciaH = fasciaBotLimitOff - fasciaTopOff;
      const fasciaL1Off = eaveL1Off;
      const fasciaW = fasciaL1Off - eaveL0Off;
      if (fasciaW >= 0.45 && fasciaH >= 0.55) {
        const fasciaTopY = y0 + fasciaTopOff;
        const fasciaEndY = fasciaTopY + fasciaH;
        const botY1 = y1 - fasciaTopOff;
        const botY0 = botY1 - fasciaH;
        const fasciaL1 = x0 + fasciaL1Off;
        const fasciaR0 = x1 - fasciaL1Off;

        ctx.fillStyle = COURTYARD_ARCHITECTURE_PIGMENTS.eaveTimber;
        ctx.beginPath();
        ctx.moveTo(eaveL0, fasciaTopY);
        ctx.lineTo(fasciaL1, fasciaTopY);
        ctx.lineTo(fasciaL1, fasciaEndY);
        ctx.lineTo(eaveL0, fasciaEndY);
        closeSubpathOrLineTo(ctx, eaveL0, fasciaTopY);
        ctx.moveTo(fasciaR0, fasciaTopY);
        ctx.lineTo(eaveR1, fasciaTopY);
        ctx.lineTo(eaveR1, fasciaEndY);
        ctx.lineTo(fasciaR0, fasciaEndY);
        closeSubpathOrLineTo(ctx, fasciaR0, fasciaTopY);
        ctx.moveTo(eaveL0, botY0);
        ctx.lineTo(fasciaL1, botY0);
        ctx.lineTo(fasciaL1, botY1);
        ctx.lineTo(eaveL0, botY1);
        closeSubpathOrLineTo(ctx, eaveL0, botY0);
        ctx.moveTo(fasciaR0, botY0);
        ctx.lineTo(eaveR1, botY0);
        ctx.lineTo(eaveR1, botY1);
        ctx.lineTo(fasciaR0, botY1);
        closeSubpathOrLineTo(ctx, fasciaR0, botY0);
        ctx.fill();
      }
    }

    // 2. Subtle inner coping catchlight strictly nested inside the recessed niche (wallTrimStrong@0.30),
    //    paired with a deepened 6-vertex chamfered inner hearth recess (wallShadowInk@0.72), a warm
    //    antique-bronze lamp-bowl pedestal (lanternCoreMuted@0.34), and a disjoint sleeping-ember
    //    glow diamond (lanternCorePrimary@0.26) inside the dark niche cavity.
    const minArchSep = Math.max(0.16, archR * 0.12);
    const innerArchR = archR - halfS - halfC - minArchSep;
    const sillAvail = cheekH - halfS;
    if (innerArchR > halfC + 0.1) {
      const hasSillCatch = sillAvail >= catchW + 0.36;
      const sillGap = hasSillCatch ? Math.min(0.45, (sillAvail - catchW) * 0.45) : 0;
      const sillCatchY = sillY - halfS - halfC - sillGap;

      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.3);
      ctx.lineWidth = catchW;
      ctx.beginPath();
      ctx.moveTo(cx - innerArchR, springY);
      traceUpperSemiArch(ctx, cx, springY, innerArchR);
      if (hasSillCatch) {
        ctx.moveTo(cx - innerArchR, sillCatchY);
        ctx.lineTo(cx + innerArchR, sillCatchY);
      }
      ctx.stroke();

      if (hasSillCatch) {
        // Compute cavity interior (bronze lamp-bowl & sleeping ember) in translation-invariant
        // springY-relative offsets before emitting the deepened 6-vertex hearth recess so the
        // hearth strictly encloses both bowl and ember across compact & elevated-scale boxes
        // while staying strictly clear of innerArc (and 4-segment polyline arch) and sillBar.
        const sillCatchFromSpring = cheekH - halfS - halfC - sillGap;
        const cavBotOff = sillCatchFromSpring - halfC - Math.max(0.24, cheekH * 0.07);
        const cavTopOff = -innerArchR + halfC + Math.max(0.32, innerArchR * 0.16);
        const cavH = cavBotOff - cavTopOff;
        const bowlRimHalf = Math.min(innerArchR * 0.62, innerArchR - halfC - 0.35);
        const bowlH = Math.min(cavH * 0.36, innerArchR * 0.52);
        const bowlTopOff = cavBotOff - bowlH;
        const bowlFootHalf = bowlRimHalf * 0.56;
        const hasBowl = bowlRimHalf >= 0.45 && bowlH >= 0.45 && bowlTopOff > cavTopOff;

        const emberGap = Math.max(0.32, cavH * 0.09);
        const emberBotOff = bowlTopOff - emberGap;
        const emberTopOff = Math.max(
          cavTopOff,
          emberBotOff - Math.min(cavH * 0.38, bowlRimHalf * 0.92),
        );
        const emberMidOff = (emberTopOff + emberBotOff) * 0.5;
        const emberHalfW = Math.min(bowlRimHalf * 0.44, (emberBotOff - emberTopOff) * 0.48);
        const hasEmber = hasBowl && emberBotOff - emberTopOff >= 0.5 && emberHalfW >= 0.24;

        // Deepened 6-vertex chamfered inner hearth recess strictly inside innerArchR & above sillCatchY (0 extra arcs).
        const hearthPad = Math.max(0.18, innerArchR * 0.08);
        const hearthAvailR = innerArchR - halfC - hearthPad;
        const hearthCrownHalf = hearthAvailR * 0.36;
        const hearthShoulderOff = hearthAvailR * 0.42;
        const hearthTopOff = hearthAvailR * 0.92;
        const hearthBotFromSpring =
          cheekH - halfS - catchW - sillGap - Math.max(0.16, cheekH * 0.04);
        let hearthHalfW = hearthAvailR * 0.84;
        if (hasBowl && hearthHalfW < bowlRimHalf + 0.08) {
          // Compact / elevated-scale widening clamped strictly inside both circular innerArc and
          // 4-segment polyline arch (cos(pi/8) = 0.9238795325, sin(pi/8) = 0.3826834324).
          const innerSafeR = innerArchR - halfC - 0.08;
          const arcMaxW =
            innerSafeR > hearthShoulderOff
              ? Math.sqrt(innerSafeR * innerSafeR - hearthShoulderOff * hearthShoulderOff)
              : 0;
          const polyMaxW =
            (innerArchR * 0.9238795325112867 - halfC - 0.04 - 0.3826834323650898 * hearthShoulderOff) /
            0.9238795325112867;
          const maxSafeHalfW = Math.min(innerArchR - halfC - 0.14, arcMaxW, polyMaxW);
          if (maxSafeHalfW > hearthHalfW) {
            hearthHalfW = Math.min(bowlRimHalf + 0.08, maxSafeHalfW);
          }
        }
        const hearthShoulderSpanY = hearthTopOff - hearthShoulderOff;
        const hearthSlopeX = hearthHalfW - hearthCrownHalf;
        const hearthClearPad = 0.02;
        const bowlRimHearthW =
          bowlTopOff >= -hearthShoulderOff
            ? hearthHalfW
            : hearthShoulderSpanY > 1e-6
              ? hearthCrownHalf + ((bowlTopOff + hearthTopOff) / hearthShoulderSpanY) * hearthSlopeX
              : 0;
        const bowlFootHearthW =
          cavBotOff >= -hearthShoulderOff
            ? hearthHalfW
            : hearthShoulderSpanY > 1e-6
              ? hearthCrownHalf + ((cavBotOff + hearthTopOff) / hearthShoulderSpanY) * hearthSlopeX
              : 0;
        const emberMidHearthW =
          emberMidOff >= -hearthShoulderOff
            ? hearthHalfW
            : hearthShoulderSpanY > 1e-6
              ? hearthCrownHalf + ((emberMidOff + hearthTopOff) / hearthShoulderSpanY) * hearthSlopeX
              : 0;
        const bowlFitsHearth =
          !hasBowl ||
          (bowlTopOff > -hearthTopOff + hearthClearPad &&
            cavBotOff < hearthBotFromSpring - hearthClearPad &&
            bowlRimHalf < bowlRimHearthW - hearthClearPad &&
            bowlFootHalf < bowlFootHearthW - hearthClearPad);
        const emberFitsHearth =
          !hasEmber ||
          (emberTopOff > -hearthTopOff + hearthClearPad &&
            emberBotOff < hearthBotFromSpring - hearthClearPad &&
            emberHalfW < emberMidHearthW - hearthClearPad);
        if (
          hearthAvailR >= 0.45 &&
          hearthCrownHalf >= 0.16 &&
          hearthHalfW > hearthCrownHalf + 0.12 &&
          hearthShoulderSpanY > 0.12 &&
          hearthBotFromSpring + hearthShoulderOff > 0.12 &&
          bowlFitsHearth &&
          emberFitsHearth
        ) {
          const hearthShoulderY = springY - hearthShoulderOff;
          const hearthTopY = springY - hearthTopOff;
          const hearthBotY = springY + hearthBotFromSpring;
          ctx.fillStyle = withAlpha(p.wallShadowInk, 0.72);
          ctx.beginPath();
          ctx.moveTo(cx - hearthHalfW, hearthBotY);
          ctx.lineTo(cx - hearthHalfW, hearthShoulderY);
          ctx.lineTo(cx - hearthCrownHalf, hearthTopY);
          ctx.lineTo(cx + hearthCrownHalf, hearthTopY);
          ctx.lineTo(cx + hearthHalfW, hearthShoulderY);
          ctx.lineTo(cx + hearthHalfW, hearthBotY);
          closeSubpathOrLineTo(ctx, cx - hearthHalfW, hearthBotY);
          ctx.fill();
        }

        if (hasBowl) {
          const cavBot = springY + cavBotOff;
          const bowlTopY = springY + bowlTopOff;
          // Warm antique-bronze lamp-bowl pedestal (CR vs wallRimColor = 3.52:1 Normal / 3.42:1 Deutan).
          ctx.fillStyle = withAlpha(p.lanternCoreMuted, 0.34);
          ctx.beginPath();
          ctx.moveTo(cx - bowlRimHalf, bowlTopY);
          ctx.lineTo(cx + bowlRimHalf, bowlTopY);
          ctx.lineTo(cx + bowlFootHalf, cavBot);
          ctx.lineTo(cx - bowlFootHalf, cavBot);
          closeSubpathOrLineTo(ctx, cx - bowlRimHalf, bowlTopY);
          ctx.fill();

          // Subtle sleeping-ember glow diamond strictly above the bowl rim inside the dark vault cavity
          // (CR vs wallRimColor = 3.21:1 Normal / 3.12:1 Deutan; never competes with active sconces).
          if (hasEmber) {
            const emberTopY = springY + emberTopOff;
            const emberMidY = springY + emberMidOff;
            const emberBotY = springY + emberBotOff;
            ctx.fillStyle = withAlpha(p.lanternCorePrimary, 0.26);
            ctx.beginPath();
            ctx.moveTo(cx, emberTopY);
            ctx.lineTo(cx + emberHalfW, emberMidY);
            ctx.lineTo(cx, emberBotY);
            ctx.lineTo(cx - emberHalfW, emberMidY);
            closeSubpathOrLineTo(ctx, cx, emberTopY);
            ctx.fill();
          }
        }
      }
    }

    // 3. Carved dark arched lantern-niche frame + flanking stepped stone jamb notches (wallShadowInk@0.72).
    ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.72);
    ctx.lineWidth = strokeW;
    ctx.beginPath();

    // Left stepped stone jamb pier + mid-course stone notch.
    ctx.moveTo(x0 + jambArm, y0);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0, y1);
    ctx.lineTo(x0 + jambArm, y1);
    ctx.moveTo(x0, midY);
    ctx.lineTo(x0 + jambMidArm, midY);

    // Right stepped stone jamb pier + mid-course stone notch.
    ctx.moveTo(x1 - jambArm, y0);
    ctx.lineTo(x1, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x1 - jambArm, y1);
    ctx.moveTo(x1, midY);
    ctx.lineTo(x1 - jambMidArm, midY);

    // Central carved recessed arched lantern-niche frame.
    ctx.moveTo(cx - archR, sillY);
    ctx.lineTo(cx - archR, springY);
    traceUpperSemiArch(ctx, cx, springY, archR);
    ctx.lineTo(cx + archR, sillY);
    closeSubpathOrLineTo(ctx, cx - archR, sillY);
    ctx.stroke();
  } finally {
    ctx.lineCap = prevLineCap;
    ctx.lineJoin = prevLineJoin;
    ctx.lineWidth = prevLineWidth;
    ctx.strokeStyle = prevStrokeStyle;
    ctx.fillStyle = prevFillStyle;
  }
}

/**
 * 2F · 残碑回廊 wall-cap `variant !== 0` carved architectural relief:
 * "残碑青苔碑首" (Carved Celadon-Lichen Broken-Stele Pediment) — a recessed dark arched
 * stele-crown pediment backing (`wallShadowInk@0.42`) with stepped tablet ears/shoulders,
 * weathered celadon-lichen patina wash & inscribed horizontal crown bar (`accentDark@0.38`,
 * `accentMid@0.34`, subtle `accentBright@0.28` catchlight), and a crisp diagonal cleavage
 * notch across the upper-right shoulder (`crackInk@0.52` + subtle `wallTrimSubtle` bevel).
 * Strictly zero-allocation, restores all mutated Canvas2D state in `try/finally` with
 * `saveDepth === 0`, and keeps every painted pixel strictly inside `[rx, rx+rw] x [ry, ry+rh]`.
 */
function drawSteleCloisterWallCapPedimentRelief(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  scale: number,
): void {
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  const prevFillStyle = ctx.fillStyle;

  try {
    const grooveW = Math.max(0.9, 1.06 * scale);
    const strokeW = Math.min(grooveW, rw * 0.11, rh * 0.16);
    const patinaW = Math.min(Math.max(0.68, 0.86 * scale), strokeW * 0.86);
    const catchW = Math.min(Math.max(0.6, 0.76 * scale), strokeW * 0.78);
    const cleaveW = Math.min(Math.max(0.74, 0.94 * scale), strokeW * 0.92);
    const bevelW = Math.min(Math.max(0.58, 0.72 * scale), strokeW * 0.72);
    const halfS = strokeW * 0.5;

    const x0 = rx + halfS;
    const x1 = rx + rw - halfS;
    const y0 = ry + halfS;
    const y1 = ry + rh - halfS;
    const innerW = x1 - x0;
    const innerH = y1 - y0;
    if (innerW <= 1 || innerH <= 1) {
      return;
    }

    const cx = rx + rw * 0.5;
    const crownR = Math.min(innerW * 0.24, innerH * 0.42);
    const springY = y0 + crownR;
    const earL = x0 + innerW * 0.13;
    const earR = x1 - innerW * 0.13;
    const plinthY = y1 - innerH * 0.23;
    const shoulderSpan = Math.max(0, earR - (cx + crownR));
    const bodySpan = Math.max(0, plinthY - springY);
    const chipX = shoulderSpan * 0.56;
    const chipY = bodySpan * 0.54;

    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    // 1. Sculpted celadon-nephrite stepped pediment slab (solid hex: 0 extra rgba tokens,
    //    H=165.7° < 170° zero frost-aqua, clears 2F wallRimColor >= 4.85:1 Normal + Machado P/D/T;
    //    replaces redundant wallShadowInk@0.42 underfill directly with zero dead overdraw).
    ctx.fillStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallCeladonPlaque;
    ctx.beginPath();
    ctx.moveTo(x0, y1);
    ctx.lineTo(x0, plinthY);
    ctx.lineTo(earL, plinthY);
    ctx.lineTo(earL, springY);
    ctx.lineTo(cx - crownR, springY);
    traceUpperSemiArch(ctx, cx, springY, crownR);
    ctx.lineTo(earR - chipX, springY);
    ctx.lineTo(earR, springY + chipY);
    ctx.lineTo(earR, plinthY);
    ctx.lineTo(x1, plinthY);
    ctx.lineTo(x1, y1);
    closeSubpathOrLineTo(ctx, x0, y1);
    ctx.fill();

    // 1c. Inset dark jade-obsidian broken-stele core plaque (5-vertex chipped tablet polygon).
    const coreL = earL + innerW * 0.092;
    const coreR = earR - innerW * 0.092;
    const coreT = springY + innerH * 0.072;
    const coreB = plinthY - innerH * 0.044;
    if (coreR > coreL + 0.5 && coreB > coreT + 0.5) {
      const coreSX = Math.min(coreR, cx + crownR * 0.64);
      const coreSY = Math.max(coreT, Math.min(coreB, springY + chipY + innerH * 0.036));
      ctx.fillStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallObsidianCore;
      ctx.beginPath();
      ctx.moveTo(coreL, coreB);
      ctx.lineTo(coreL, coreT);
      ctx.lineTo(coreSX, coreT);
      ctx.lineTo(coreR, coreSY);
      ctx.lineTo(coreR, coreB);
      closeSubpathOrLineTo(ctx, coreL, coreB);
      ctx.fill();
    }

    // 2. Weathered moss-celadon patina wash nested inside the stepped pediment basin (dark@0.38).
    const washInset = halfS * 0.72;
    const washLeft = earL + washInset;
    const washRight = earR - washInset;
    const washTop = springY + washInset;
    const washBot = y1 - washInset;
    if (washRight > washLeft + 0.6 && washBot > washTop + 0.6) {
      const washMidX = washLeft + (washRight - washLeft) * 0.64;
      const washSlopeY = washTop + (washBot - washTop) * 0.34;
      ctx.fillStyle = STELE_MOSS_STYLES.pedimentWash;
      ctx.beginPath();
      ctx.moveTo(washLeft, washBot);
      ctx.lineTo(washLeft, washTop);
      ctx.lineTo(washMidX, washTop);
      ctx.lineTo(washRight, washSlopeY);
      ctx.lineTo(washRight, washBot);
      closeSubpathOrLineTo(ctx, washLeft, washBot);
      ctx.fill();
    }

    // 3. Inscribed moss-celadon crown bar & nested pediment vault accent (mid@0.34).
    const barPadX = halfS + patinaW * 0.5 + innerW * 0.04;
    const barX0 = earL + barPadX;
    const barX1 = earR - Math.max(barPadX, chipX * 0.92 + patinaW * 0.5);
    const barY = springY + bodySpan * 0.44;
    const innerCrownR = crownR - halfS - patinaW * 0.5 - Math.max(0.22, crownR * 0.14);
    const canDrawCrown = innerCrownR > patinaW * 0.5 + 0.2;
    const canDrawBar = barX1 > barX0 + 0.6 && barY - patinaW * 0.5 > y0 && barY + patinaW * 0.5 < y1;
    if (canDrawCrown || canDrawBar) {
      ctx.strokeStyle = STELE_MOSS_STYLES.pedimentMid;
      ctx.lineWidth = patinaW;
      ctx.beginPath();
      if (canDrawCrown) {
        ctx.moveTo(cx - innerCrownR, springY);
        traceUpperSemiArch(ctx, cx, springY, innerCrownR);
      }
      if (canDrawBar) {
        ctx.moveTo(barX0, barY);
        ctx.lineTo(barX1, barY);
      }
      ctx.stroke();
    }

    // 4. Subtle moss-celadon mineral catchlight along the recessed pediment ledge & left ear plinth (bright@0.28).
    const glX0 = earL + halfS + catchW * 0.5 + innerW * 0.06;
    const glX1 = cx + crownR * 0.46;
    const glY = plinthY - Math.max(catchW * 0.72, bodySpan * 0.18);
    const earGlX0 = x0 + halfS + catchW * 0.5 + innerW * 0.02;
    const earGlX1 = earL - halfS * 0.4;
    const earGlY = plinthY + (y1 - plinthY) * 0.46;
    if (glX1 > glX0 + 0.5 && glY - catchW * 0.5 > y0 && glY + catchW * 0.5 < y1) {
      ctx.strokeStyle = STELE_MOSS_STYLES.pedimentBright;
      ctx.lineWidth = catchW;
      ctx.beginPath();
      ctx.moveTo(glX0, glY);
      ctx.lineTo(glX1, glY);
      if (earGlX1 > earGlX0 + 0.4 && earGlY - catchW * 0.5 > y0 && earGlY + catchW * 0.5 < y1) {
        ctx.moveTo(earGlX0, earGlY);
        ctx.lineTo(earGlX1, earGlY);
      }
      ctx.stroke();
    }

    // 4b. Crisp moonlit limestone stepped-cornice bevel & vaulted pediment crest highlight
    //     (wallTrimStrong@0.40 — capped over wallCeladonPlaque so wallRimColor CR
    //     clears >= 3.23:1 across Normal + Machado P/D/T while preserving sculptural relief).
    const moonInset = halfS + catchW * 0.53;
    const moonCrownR = crownR - moonInset - Math.max(0.14, crownR * 0.06);
    const moonShoulderY = springY + moonInset;
    const moonLeftX = earL + moonInset;
    const moonLeftShX1 = cx - crownR - halfS * 0.38;
    const moonRightShX0 = cx + crownR + halfS * 0.38;
    const moonRightShX1 = earR - chipX - halfS * 0.62;
    const moonPlinthY = plinthY + moonInset;
    const moonEarX0 = x0 + moonInset;
    const moonEarX1 = earL - halfS * 0.34;
    const moonCheekBot = plinthY - halfS - catchW * 0.44;
    const hasMoonCrown = moonCrownR > catchW * 0.5 + 0.22 && springY - moonCrownR - catchW * 0.5 >= y0;
    const hasMoonLeftSh = moonLeftShX1 > moonLeftX + 0.35 && moonShoulderY + catchW * 0.5 <= y1;
    const hasMoonRightSh = moonRightShX1 > moonRightShX0 + 0.35 && moonShoulderY + catchW * 0.5 <= y1;
    const hasMoonCheek = moonCheekBot > moonShoulderY + 0.35 && moonLeftX - catchW * 0.5 >= x0 && moonLeftX + catchW * 0.5 <= x1;
    const hasMoonPlinth = moonEarX1 > moonEarX0 + 0.35 && moonPlinthY + catchW * 0.5 <= y1;
    if (hasMoonCrown || hasMoonLeftSh || hasMoonRightSh || hasMoonCheek || hasMoonPlinth) {
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.4);
      ctx.lineWidth = catchW;
      ctx.beginPath();
      if (hasMoonCrown) {
        ctx.moveTo(cx - moonCrownR, springY);
        traceUpperSemiArch(ctx, cx, springY, moonCrownR);
      }
      if (hasMoonLeftSh) {
        ctx.moveTo(moonLeftX, moonShoulderY);
        ctx.lineTo(moonLeftShX1, moonShoulderY);
      }
      if (hasMoonRightSh) {
        ctx.moveTo(moonRightShX0, moonShoulderY);
        ctx.lineTo(moonRightShX1, moonShoulderY);
      }
      if (hasMoonCheek) {
        ctx.moveTo(moonLeftX, moonShoulderY);
        ctx.lineTo(moonLeftX, moonCheekBot);
      }
      if (hasMoonPlinth) {
        ctx.moveTo(moonEarX0, moonPlinthY);
        ctx.lineTo(moonEarX1, moonPlinthY);
      }
      ctx.stroke();
    }

    // 5. Carved outer stepped-shoulder broken-stele pediment frame (wallShadowInk@0.72).
    ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.72);
    ctx.lineWidth = strokeW;
    ctx.beginPath();
    ctx.moveTo(x0, y1);
    ctx.lineTo(x0, plinthY);
    ctx.lineTo(earL, plinthY);
    ctx.lineTo(earL, springY);
    ctx.lineTo(cx - crownR, springY);
    traceUpperSemiArch(ctx, cx, springY, crownR);
    ctx.lineTo(earR - chipX, springY);
    ctx.lineTo(earR, springY + chipY);
    ctx.lineTo(earR, plinthY);
    ctx.lineTo(x1, plinthY);
    ctx.lineTo(x1, y1);
    closeSubpathOrLineTo(ctx, x0, y1);
    ctx.stroke();

    // 6. Crisp diagonal cleavage notch across the upper-right shoulder (crackInk@0.52 + subtle wallTrimSubtle bevel).
    const clInset = Math.max(cleaveW, bevelW) * 0.65;
    const clX0 = Math.min(x1 - clInset, earR - chipX * 0.38);
    const clY0 = Math.max(y0 + clInset, springY + chipY * 0.38);
    const clX1 = Math.max(cx + crownR * 0.36, clX0 - innerW * 0.14);
    const clY1 = Math.min(plinthY - clInset, clY0 + Math.max(chipY * 0.92, bodySpan * 0.42));
    if (clX0 > clX1 + 0.45 && clY1 > clY0 + 0.45) {
      const bevOff = Math.min(0.68 * scale, Math.max(0.28, clX0 - clX1) * 0.34);
      const bevHalf = bevelW * 0.5;
      if (
        clX0 + bevOff * 0.5 + bevHalf <= x1 &&
        clX1 + bevOff * 0.5 - bevHalf >= x0 &&
        clY0 + bevOff - bevHalf >= y0 &&
        clY1 + bevOff + bevHalf <= y1
      ) {
        ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.44);
        ctx.lineWidth = bevelW;
        ctx.beginPath();
        ctx.moveTo(clX0 + bevOff * 0.5, clY0 + bevOff);
        ctx.lineTo(clX1 + bevOff * 0.5, clY1 + bevOff);
        ctx.stroke();
      }

      ctx.strokeStyle = withAlpha(p.crackInk, 0.52);
      ctx.lineWidth = cleaveW;
      ctx.beginPath();
      ctx.moveTo(clX0, clY0);
      ctx.lineTo(clX1, clY1);
      ctx.stroke();
    }
  } finally {
    ctx.lineCap = prevLineCap;
    ctx.lineJoin = prevLineJoin;
    ctx.lineWidth = prevLineWidth;
    ctx.strokeStyle = prevStrokeStyle;
    ctx.fillStyle = prevFillStyle;
  }
}

/**
 * 3F · 镇碑古庭 wall-cap `variant !== 0` carved architectural relief:
 * "镇碑古庭青铜印藻井" (Imperial Sculpted Notched-Corner Bronze-Seal Coffer & Warden Cross-Seal) —
 * a strictly orthogonal (0 arcs, 0 diagonals) recessed 12-vertex notched-corner basalt seal coffer
 * (`wallShadowInk@0.42`), nested aged-bronze inner seal field (`accentDark@0.38`), crisp stepped
 * parchment-bronze cornice highlight (`wallTrimStrong@0.68`, >= 2.8:1 grayscale CR vs coffer &
 * >= 3.4:1 CR vs groove), centered carved imperial warden cross-seal + 4 corner tenon clasps
 * (`accentMid@0.44`), and bold carved outer 12-vertex notched-corner seal frame (`wallShadowInk@0.72`).
 * Strictly zero-allocation, hostile-alpha-proof, compatible with 5-method minimal canvas stubs,
 * restores all mutated pen state in `try/finally` with `saveDepth === 0`, keeps every painted
 * pixel strictly inside `[rx, rx+rw] x [ry, ry+rh]`, and avoids `.xx5` centipixel drift across `48..64px`.
 */
function drawSealCourtWallCapCofferRelief(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  scale: number,
): void {
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  const prevFillStyle = ctx.fillStyle;

  try {
    const grooveW = Math.max(0.9, 1.06 * scale);
    const strokeW = Math.min(grooveW, rw * 0.11, rh * 0.16);
    const catchW = Math.min(Math.max(0.62, 0.78 * scale), strokeW * 0.8);
    const accentW = Math.min(Math.max(0.66, 0.84 * scale), strokeW * 0.86);
    const halfS = strokeW * 0.5;
    const catchHalf = catchW * 0.5;
    const accentHalf = accentW * 0.5;

    const x0 = rx + halfS;
    const x1 = rx + rw - halfS;
    const y0 = ry + halfS;
    const y1 = ry + rh - halfS;
    const innerW = rw - strokeW;
    const innerH = rh - strokeW;
    if (innerW <= 1 || innerH <= 1) {
      return;
    }

    const cx = rx + rw * 0.5;
    const cy = ry + rh * 0.5;
    const notchX = Math.min(innerW * 0.16, innerH * 0.28);
    const notchY = Math.min(innerH * 0.24, innerW * 0.18);

    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    // 1. Recessed 12-vertex notched-corner basalt seal-coffer backing (wallShadowInk@0.42).
    ctx.fillStyle = withAlpha(p.wallShadowInk, 0.42);
    ctx.beginPath();
    ctx.moveTo(x0 + notchX, y0);
    ctx.lineTo(x1 - notchX, y0);
    ctx.lineTo(x1 - notchX, y0 + notchY);
    ctx.lineTo(x1, y0 + notchY);
    ctx.lineTo(x1, y1 - notchY);
    ctx.lineTo(x1 - notchX, y1 - notchY);
    ctx.lineTo(x1 - notchX, y1);
    ctx.lineTo(x0 + notchX, y1);
    ctx.lineTo(x0 + notchX, y1 - notchY);
    ctx.lineTo(x0, y1 - notchY);
    ctx.lineTo(x0, y0 + notchY);
    ctx.lineTo(x0 + notchX, y0 + notchY);
    closeSubpathOrLineTo(ctx, x0 + notchX, y0);
    ctx.fill();

    // 2. Nested aged-bronze inner seal field wash strictly inside the notched coffer (accentDark@0.38).
    const washInset = halfS * 0.74;
    const fieldSpanW = innerW - (notchX + washInset) * 2;
    const fieldSpanH = innerH - washInset * 2;
    if (fieldSpanW > 0.5 && fieldSpanH > 0.5) {
      const fieldL = x0 + notchX + washInset;
      const fieldR = x1 - notchX - washInset;
      const fieldT = y0 + washInset;
      const fieldB = y1 - washInset;
      ctx.fillStyle = withAlpha(p.accentDark, 0.38);
      ctx.beginPath();
      ctx.moveTo(fieldL, fieldT);
      ctx.lineTo(fieldR, fieldT);
      ctx.lineTo(fieldR, fieldB);
      ctx.lineTo(fieldL, fieldB);
      closeSubpathOrLineTo(ctx, fieldL, fieldT);
      ctx.fill();

      // 2b. Oxidized-verdigris central imperial seal-tablet backplate strictly inside the inner seal field.
      const tabHalfW = Math.min(innerW * 0.22, fieldSpanW * 0.44);
      const tabHalfH = Math.min(innerH * 0.28, fieldSpanH * 0.44);
      if (tabHalfW >= 0.4 && tabHalfH >= 0.4) {
        ctx.fillStyle = SEAL_COURT_ARCHITECTURE_PIGMENTS.wallVerdigris;
        ctx.beginPath();
        ctx.moveTo(cx - tabHalfW, cy - tabHalfH);
        ctx.lineTo(cx + tabHalfW, cy - tabHalfH);
        ctx.lineTo(cx + tabHalfW, cy + tabHalfH);
        ctx.lineTo(cx - tabHalfW, cy + tabHalfH);
        closeSubpathOrLineTo(ctx, cx - tabHalfW, cy - tabHalfH);
        ctx.fill();
      }
    }

    // 3. Crisp stepped parchment-bronze cornice highlight (wallTrimStrong@0.68):
    //    top lintel bar + symmetric left & right cheek bars strictly clear of outer frame & notches.
    //    All guard inequalities are computed purely in translation-invariant local dimensions so
    //    geometry never flips under arbitrary (rx, ry) canvas offsets.
    const corniceGap = Math.max(0.18, Math.min(0.24 * scale, innerW * 0.04, innerH * 0.06));
    const corniceInset = halfS + catchHalf + corniceGap;
    const topSpanW = innerW - (notchX + corniceInset) * 2;
    const sideSpanH = innerH - (notchY + corniceInset) * 2;
    const hasTopCornice =
      topSpanW > 0.4 &&
      corniceInset + catchHalf <= innerH - halfS - corniceGap;
    const hasSideCornice =
      sideSpanH > 0.4 &&
      corniceInset + catchHalf < notchX - halfS - 0.05 &&
      innerW - (corniceInset + catchHalf) * 2 > 0.4;

    const cTopY = y0 + corniceInset;
    const cTopL = x0 + notchX + corniceInset;
    const cTopR = x1 - notchX - corniceInset;
    const cLeftX = x0 + corniceInset;
    const cRightX = x1 - corniceInset;
    const cSideT = y0 + notchY + corniceInset;
    const cSideB = y1 - notchY - corniceInset;

    if (hasTopCornice || hasSideCornice) {
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.68);
      ctx.lineWidth = catchW;
      ctx.beginPath();
      if (hasTopCornice) {
        ctx.moveTo(cTopL, cTopY);
        ctx.lineTo(cTopR, cTopY);
      }
      if (hasSideCornice) {
        ctx.moveTo(cLeftX, cSideT);
        ctx.lineTo(cLeftX, cSideB);
        ctx.moveTo(cRightX, cSideT);
        ctx.lineTo(cRightX, cSideB);
      }
      ctx.stroke();
    }

    // 4. Centered carved imperial warden cross-seal + 4 corner tenon clasps (accentMid@0.44),
    //    strictly clearing outer frame, corner notch steps, cornice bars, and each other.
    const clearGap = Math.max(0.24, Math.min(0.36 * scale, innerW * 0.04, innerH * 0.06));
    const safeInsetX = (hasSideCornice ? corniceInset + catchHalf : halfS) + clearGap;
    const safeInsetT = (hasTopCornice ? corniceInset + catchHalf : halfS) + clearGap;
    const safeInsetB = halfS + clearGap;
    const halfInnerW = innerW * 0.5;
    const halfInnerH = innerH * 0.5;

    const crossMaxHalfX = halfInnerW - safeInsetX - accentHalf;
    const crossMaxHalfY = Math.min(halfInnerH - safeInsetT, halfInnerH - safeInsetB) - accentHalf;
    const crossHalfX = Math.min(innerW * 0.16, crossMaxHalfX * 0.72);
    const crossHalfY = Math.min(innerH * 0.22, crossMaxHalfY * 0.76);
    const horizNotchClear = halfInnerH - accentHalf >= notchY + halfS + clearGap;
    const vertNotchClear = halfInnerW - accentHalf >= notchX + halfS + clearGap;
    const hasCrossH =
      crossHalfX >= 0.45 &&
      horizNotchClear &&
      halfInnerH - accentHalf >= safeInsetT &&
      halfInnerH - accentHalf >= safeInsetB;
    const hasCrossV = crossHalfY >= 0.45 && vertNotchClear && halfInnerW - accentHalf >= safeInsetX;

    const claspInsetX = Math.max(safeInsetX, notchX + halfS + clearGap) + accentHalf;
    const claspInsetT = Math.max(safeInsetT, notchY + halfS + clearGap) + accentHalf;
    const claspInsetB = Math.max(safeInsetB, notchY + halfS + clearGap) + accentHalf;
    const maxTenonX = halfInnerW - claspInsetX - accentW - clearGap;
    const maxTenonY = Math.min(halfInnerH - claspInsetT, halfInnerH - claspInsetB) - accentW - clearGap;
    const tenonX = Math.min(innerW * 0.08, maxTenonX * 0.75);
    const tenonY = Math.min(innerH * 0.12, maxTenonY * 0.75);
    const hasClasps =
      tenonX >= 0.42 &&
      tenonY >= 0.42 &&
      innerW - (claspInsetX + tenonX) * 2 > accentW + clearGap &&
      innerH - claspInsetT - claspInsetB - tenonY * 2 > accentW + clearGap;

    const claspL = x0 + claspInsetX;
    const claspR = x1 - claspInsetX;
    const claspT = y0 + claspInsetT;
    const claspB = y1 - claspInsetB;

    if (hasCrossH || hasCrossV || hasClasps) {
      ctx.strokeStyle = withAlpha(p.accentMid, 0.44);
      ctx.lineWidth = accentW;
      ctx.beginPath();
      if (hasCrossH) {
        ctx.moveTo(cx - crossHalfX, cy);
        ctx.lineTo(cx + crossHalfX, cy);
      }
      if (hasCrossV) {
        ctx.moveTo(cx, cy - crossHalfY);
        ctx.lineTo(cx, cy + crossHalfY);
      }
      if (hasClasps) {
        ctx.moveTo(claspL, claspT + tenonY);
        ctx.lineTo(claspL, claspT);
        ctx.lineTo(claspL + tenonX, claspT);
        ctx.moveTo(claspR - tenonX, claspT);
        ctx.lineTo(claspR, claspT);
        ctx.lineTo(claspR, claspT + tenonY);
        ctx.moveTo(claspR, claspB - tenonY);
        ctx.lineTo(claspR, claspB);
        ctx.lineTo(claspR - tenonX, claspB);
        ctx.moveTo(claspL + tenonX, claspB);
        ctx.lineTo(claspL, claspB);
        ctx.lineTo(claspL, claspB - tenonY);
      }
      ctx.stroke();
    }

    // 5. Bold carved outer 12-vertex notched-corner seal frame (wallShadowInk@0.72).
    ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.72);
    ctx.lineWidth = strokeW;
    ctx.beginPath();
    ctx.moveTo(x0 + notchX, y0);
    ctx.lineTo(x1 - notchX, y0);
    ctx.lineTo(x1 - notchX, y0 + notchY);
    ctx.lineTo(x1, y0 + notchY);
    ctx.lineTo(x1, y1 - notchY);
    ctx.lineTo(x1 - notchX, y1 - notchY);
    ctx.lineTo(x1 - notchX, y1);
    ctx.lineTo(x0 + notchX, y1);
    ctx.lineTo(x0 + notchX, y1 - notchY);
    ctx.lineTo(x0, y1 - notchY);
    ctx.lineTo(x0, y0 + notchY);
    ctx.lineTo(x0 + notchX, y0 + notchY);
    closeSubpathOrLineTo(ctx, x0 + notchX, y0);
    ctx.stroke();
  } finally {
    ctx.lineCap = prevLineCap;
    ctx.lineJoin = prevLineJoin;
    ctx.lineWidth = prevLineWidth;
    ctx.strokeStyle = prevStrokeStyle;
    ctx.fillStyle = prevFillStyle;
  }
}

/**
 * 5F · 幽鸣钟廊 wall-cap `variant !== 0` carved architectural relief:
 * "幽鸣钟楼藻井" (Sculpted Tiered Bell-Belfry Architrave & Hanging-Bell Crest) — a recessed
 * dark-plum tiered belfry coffer panel (`wallShadowInk@0.42`) with tarnished amethyst-bronze
 * chamber backing (`accentDark@0.36`), crisp stepped moonlight-amethyst cornice bevel & vaulted
 * architrave crest (`wallTrimStrong@0.68`, >= 3.0:1 grayscale CR vs carved groove), centered
 * hanging-bell silhouette & twin vertical acoustic cheek flutes (`accentMid@0.44`), and a bold
 * carved outer tiered belfry frame (`wallShadowInk@0.72`).
 * Strictly zero-allocation, hostile-alpha-proof, compatible with 5-method minimal canvas stubs,
 * restores all mutated pen state in `try/finally` with `saveDepth === 0`, keeps every painted
 * pixel inside `[rx, rx+rw] x [ry, ry+rh]`, and avoids `.xx5` centipixel drift across `48..64px`.
 */
function drawBellGalleryWallCapArchitraveRelief(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  scale: number,
): void {
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  const prevFillStyle = ctx.fillStyle;

  try {
    const grooveW = Math.max(0.9, 1.06 * scale);
    const strokeW = Math.min(grooveW, rw * 0.11, rh * 0.16);
    const catchW = Math.min(Math.max(0.62, 0.78 * scale), strokeW * 0.8);
    const fluteW = Math.min(Math.max(0.66, 0.84 * scale), strokeW * 0.86);
    const halfS = strokeW * 0.5;

    const hasArc = hasCtxMethod(ctx, 'arc');
    const innerW = rw - strokeW;
    const innerH = rh - strokeW;
    if (innerW <= 1 || innerH <= 1) {
      return;
    }

    const x0 = rx + halfS;
    const x1 = rx + rw - halfS;
    const y0 = ry + halfS;
    const y1 = ry + rh - halfS;
    const cx = rx + rw * 0.5;
    const archR = Math.min(innerW * 0.26, innerH * 0.44);
    const tierOff = innerW * 0.14;
    const plinthOff = innerH * 0.22;
    const bodySpan = Math.max(0, innerH - archR - plinthOff);
    const springY = y0 + archR;
    const tierL = x0 + tierOff;
    const tierR = x1 - tierOff;
    const plinthY = y1 - plinthOff;

    ctx.lineCap = 'butt';
    ctx.lineJoin = hasArc ? 'miter' : 'bevel';

    // 1. Recessed dark-plum tiered belfry coffer panel (wallShadowInk@0.42).
    ctx.fillStyle = withAlpha(p.wallShadowInk, 0.42);
    ctx.beginPath();
    ctx.moveTo(x0, y1);
    ctx.lineTo(x0, plinthY);
    ctx.lineTo(tierL, plinthY);
    ctx.lineTo(tierL, springY);
    ctx.lineTo(cx - archR, springY);
    traceUpperSemiArch(ctx, cx, springY, archR);
    ctx.lineTo(tierR, springY);
    ctx.lineTo(tierR, plinthY);
    ctx.lineTo(x1, plinthY);
    ctx.lineTo(x1, y1);
    closeSubpathOrLineTo(ctx, x0, y1);
    ctx.fill();

    // 2. Tarnished amethyst-bronze acoustic chamber backing wash nested inside coffer cheeks (accentDark@0.36).
    const washInset = halfS * 0.74;
    const washW = innerW - tierOff * 2 - washInset * 2;
    const washH = innerH - archR - washInset * 2;
    if (washW > 0.6 && washH > 0.6) {
      const washL = tierL + washInset;
      const washR = tierR - washInset;
      const washT = springY + washInset;
      const washB = y1 - washInset;
      ctx.fillStyle = withAlpha(p.accentDark, 0.36);
      ctx.beginPath();
      ctx.moveTo(washL, washB);
      ctx.lineTo(washL, washT);
      ctx.lineTo(washR, washT);
      ctx.lineTo(washR, washB);
      closeSubpathOrLineTo(ctx, washL, washB);
      ctx.fill();
    }

    // 3. Stepped moonlight-amethyst architrave cornice bevel & vaulted crest highlight (wallTrimStrong@0.68).
    const moonInset = halfS + catchW * 0.54;
    const moonArchR = archR - moonInset - Math.max(0.14, archR * 0.06);
    const moonShYOff = archR + moonInset;
    const moonLeftXOff = tierOff + moonInset;
    const moonShY = y0 + moonShYOff;
    const moonLeftX = x0 + moonLeftXOff;
    const moonRightX = x1 - moonLeftXOff;
    const moonLeftShSpan = innerW * 0.5 - archR - halfS * 0.38 - moonLeftXOff;
    const moonLeftShX1 = cx - archR - halfS * 0.38;
    const moonRightShX0 = cx + archR + halfS * 0.38;
    const moonPlinthYOff = innerH - plinthOff + moonInset;
    const moonPlinthY = y0 + moonPlinthYOff;
    const moonEarSpan = tierOff - halfS * 0.34 - moonInset;
    const moonEarL0 = x0 + moonInset;
    const moonEarL1 = tierL - halfS * 0.34;
    const moonEarR0 = tierR + halfS * 0.34;
    const moonEarR1 = x1 - moonInset;
    const moonCheekBotOff = innerH - plinthOff - halfS - catchW * 0.44;
    const moonCheekBot = y0 + moonCheekBotOff;

    const botFrameLimitOff = innerH - halfS - 0.1;
    const hasMoonArch = moonArchR > catchW * 0.5 + 0.22 && archR - moonArchR - catchW * 0.5 >= 0;
    const hasMoonLeftSh = moonLeftShSpan > 0.35 && moonShYOff + catchW * 0.5 <= botFrameLimitOff;
    const hasMoonRightSh = hasMoonLeftSh;
    const hasMoonCheekL =
      moonCheekBotOff > moonShYOff + 0.35 &&
      moonInset - catchW * 0.5 >= halfS &&
      moonLeftXOff + catchW * 0.5 <= innerW - tierOff - halfS - 0.1;
    const hasMoonPlinthL = moonEarSpan > 0.35 && moonPlinthYOff + catchW * 0.5 <= botFrameLimitOff;
    const hasMoonPlinthR = hasMoonPlinthL;

    if (hasMoonArch || hasMoonLeftSh || hasMoonRightSh || hasMoonCheekL || hasMoonPlinthL || hasMoonPlinthR) {
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.68);
      ctx.lineWidth = catchW;
      ctx.beginPath();
      if (hasMoonArch) {
        ctx.moveTo(cx - moonArchR, springY);
        traceUpperSemiArch(ctx, cx, springY, moonArchR);
      }
      if (hasMoonLeftSh) {
        ctx.moveTo(moonLeftX, moonShY);
        ctx.lineTo(moonLeftShX1, moonShY);
      }
      if (hasMoonRightSh) {
        ctx.moveTo(moonRightShX0, moonShY);
        ctx.lineTo(moonRightX, moonShY);
      }
      if (hasMoonCheekL) {
        ctx.moveTo(moonLeftX, moonShY);
        ctx.lineTo(moonLeftX, moonCheekBot);
      }
      if (hasMoonPlinthL) {
        ctx.moveTo(moonEarL0, moonPlinthY);
        ctx.lineTo(moonEarL1, moonPlinthY);
      }
      if (hasMoonPlinthR) {
        ctx.moveTo(moonEarR0, moonPlinthY);
        ctx.lineTo(moonEarR1, moonPlinthY);
      }
      ctx.stroke();
    }

    // 4. Centered hanging-bell silhouette crest & twin vertical acoustic cheek flutes (accentMid@0.44).
    const safeArchR = hasMoonArch ? Math.max(0, moonArchR - catchW * 0.5 - 0.15) : 0;
    const bellBotOff = innerH - plinthOff - Math.max(halfS * 0.72, bodySpan * 0.12);
    const maxBellRise = hasMoonArch
      ? Math.min(moonArchR * 0.58, safeArchR * 0.72, Math.max(0, bellBotOff - archR) * 1.75)
      : 0;
    const bellTopOff = archR - maxBellRise;
    const bellH = bellBotOff - bellTopOff;
    const bellTopY = y0 + bellTopOff;
    const bellBotY = y0 + bellBotOff;
    const bellLipHalf = Math.min(archR * 0.58, innerW * 0.14);
    const maxCrownAtTop = hasMoonArch
      ? Math.sqrt(Math.max(0, safeArchR * safeArchR - maxBellRise * maxBellRise))
      : bellLipHalf * 0.48;
    const bellCrownHalf = hasMoonArch
      ? Math.min(bellLipHalf * 0.48, maxCrownAtTop, safeArchR / 1.18)
      : bellLipHalf * 0.48;
    const hasBell =
      bellH >= 1.1 &&
      bellLipHalf >= 0.7 &&
      bellCrownHalf >= 0.25 &&
      bellTopOff >= halfS &&
      bellBotOff <= innerH - halfS &&
      (!hasMoonArch || safeArchR >= 0.35);

    const bellWaistOff = bellTopOff + bellH * 0.64;
    if (hasBell) {
      const bellWaistY = y0 + bellWaistOff;
      ctx.fillStyle = withAlpha(p.accentMid, 0.44);
      ctx.beginPath();
      ctx.moveTo(cx - bellCrownHalf, bellTopY);
      ctx.lineTo(cx + bellCrownHalf, bellTopY);
      ctx.lineTo(cx + bellCrownHalf * 1.18, bellWaistY);
      ctx.lineTo(cx + bellLipHalf, bellBotY);
      ctx.lineTo(cx - bellLipHalf, bellBotY);
      ctx.lineTo(cx - bellCrownHalf * 1.18, bellWaistY);
      closeSubpathOrLineTo(ctx, cx - bellCrownHalf, bellTopY);
      ctx.fill();
    }

    // Twin vertical acoustic flutes along the left & right cheek pilasters + hanging bell clapper stem.
    const flutePad = halfS + fluteW * 0.5 + innerW * 0.035;
    const fluteOffX = tierOff + flutePad;
    const fluteLX = x0 + fluteOffX;
    const fluteRX = x1 - fluteOffX;
    const baseFluteTopOff = archR + halfS + fluteW * 0.6;
    const fluteTopOff =
      hasMoonLeftSh || hasMoonRightSh
        ? Math.max(baseFluteTopOff, moonShYOff + catchW * 0.5 + 0.25)
        : baseFluteTopOff;
    const fluteBotOff = innerH - plinthOff - halfS - fluteW * 0.4;
    const fluteTop = y0 + fluteTopOff;
    const fluteBot = y0 + fluteBotOff;
    const fluteMinOffX = hasMoonCheekL ? moonLeftXOff + catchW * 0.5 + 0.2 : tierOff + halfS + 0.2;
    const hasFlutes =
      fluteBotOff > fluteTopOff + 0.5 &&
      fluteOffX - fluteW * 0.5 >= fluteMinOffX &&
      fluteOffX + fluteW * 0.5 < innerW * 0.5 - bellLipHalf - 0.35;

    // 4b. Cast bell-gold inner medallion & twin acoustic cheek plaques (single fill() pass, 5-method stub safe).
    const gTopOff = bellTopOff + bellH * 0.14;
    const gWaistOff = bellTopOff + bellH * 0.62;
    const gBotOff = bellBotOff - Math.max(0.28, halfS + 0.16);
    const gCrownHalf = bellCrownHalf * 0.74;
    const gWaistHalf = bellCrownHalf * 0.94;
    const outerAtGBot =
      bellH > 0
        ? gBotOff > bellWaistOff
          ? bellCrownHalf * 1.18 +
            (bellLipHalf - bellCrownHalf * 1.18) * ((gBotOff - bellWaistOff) / (bellH * 0.36))
          : bellCrownHalf * (1 + 0.18 * ((gBotOff - bellTopOff) / (bellH * 0.64)))
        : 0;
    const gLipHalf = Math.min(bellLipHalf * 0.84, outerAtGBot * 0.9);
    const hasGoldBell =
      hasBell &&
      gBotOff > gTopOff + 0.6 &&
      gBotOff > gWaistOff + 0.2 &&
      gCrownHalf >= 0.2 &&
      gLipHalf >= 0.35;

    const plaqueGap = Math.max(0.28, innerW * 0.018);
    const plaqueOuterOff = fluteOffX + fluteW * 0.5 + plaqueGap;
    const plaqueInnerOff = innerW * 0.5 - bellLipHalf - plaqueGap;
    const plaqueVPad = Math.max(0.22, innerH * 0.025);
    const plaqueTopOff = fluteTopOff + plaqueVPad;
    const plaqueBotOff = fluteBotOff - plaqueVPad;
    const hasCheekPlaques =
      hasFlutes &&
      plaqueInnerOff - plaqueOuterOff >= 0.6 &&
      plaqueBotOff - plaqueTopOff >= 0.6;

    if (hasGoldBell || hasCheekPlaques) {
      ctx.fillStyle = BELL_GALLERY_ARCHITECTURE_PIGMENTS.belfryGoldCrest;
      ctx.beginPath();
      if (hasGoldBell) {
        const gTopY = y0 + gTopOff;
        const gWaistY = y0 + gWaistOff;
        const gBotY = y0 + gBotOff;
        ctx.moveTo(cx - gCrownHalf, gTopY);
        ctx.lineTo(cx + gCrownHalf, gTopY);
        ctx.lineTo(cx + gWaistHalf, gWaistY);
        ctx.lineTo(cx + gLipHalf, gBotY);
        ctx.lineTo(cx - gLipHalf, gBotY);
        ctx.lineTo(cx - gWaistHalf, gWaistY);
        closeSubpathOrLineTo(ctx, cx - gCrownHalf, gTopY);
      }
      if (hasCheekPlaques) {
        const pL0 = x0 + plaqueOuterOff;
        const pL1 = x0 + plaqueInnerOff;
        const pR0 = x1 - plaqueInnerOff;
        const pR1 = x1 - plaqueOuterOff;
        const pT = y0 + plaqueTopOff;
        const pB = y0 + plaqueBotOff;
        ctx.moveTo(pL0, pT);
        ctx.lineTo(pL1, pT);
        ctx.lineTo(pL1, pB);
        ctx.lineTo(pL0, pB);
        closeSubpathOrLineTo(ctx, pL0, pT);
        ctx.moveTo(pR0, pT);
        ctx.lineTo(pR1, pT);
        ctx.lineTo(pR1, pB);
        ctx.lineTo(pR0, pB);
        closeSubpathOrLineTo(ctx, pR0, pT);
      }
      ctx.fill();
    }

    const clapperTopOff = hasBell ? bellTopOff + bellH * 0.24 : archR;
    const clapperBotOff = Math.min(innerH - halfS - fluteW * 0.5, bellBotOff + Math.max(0.4, innerH * 0.08));
    const clapperTop = y0 + clapperTopOff;
    const clapperBot = y0 + clapperBotOff;
    const hasClapper = hasBell && clapperBotOff > clapperTopOff + 0.5;

    if (hasFlutes || hasClapper) {
      ctx.strokeStyle = withAlpha(p.accentMid, 0.44);
      ctx.lineWidth = fluteW;
      ctx.beginPath();
      if (hasFlutes) {
        ctx.moveTo(fluteLX, fluteTop);
        ctx.lineTo(fluteLX, fluteBot);
        ctx.moveTo(fluteRX, fluteTop);
        ctx.lineTo(fluteRX, fluteBot);
      }
      if (hasClapper) {
        ctx.moveTo(cx, clapperTop);
        ctx.lineTo(cx, clapperBot);
      }
      ctx.stroke();
    }

    // 5. Carved outer stepped tiered belfry architrave frame + bell rim groove (wallShadowInk@0.72).
    ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.72);
    ctx.lineWidth = strokeW;
    ctx.beginPath();
    ctx.moveTo(x0, y1);
    ctx.lineTo(x0, plinthY);
    ctx.lineTo(tierL, plinthY);
    ctx.lineTo(tierL, springY);
    ctx.lineTo(cx - archR, springY);
    traceUpperSemiArch(ctx, cx, springY, archR);
    ctx.lineTo(tierR, springY);
    ctx.lineTo(tierR, plinthY);
    ctx.lineTo(x1, plinthY);
    ctx.lineTo(x1, y1);
    closeSubpathOrLineTo(ctx, x0, y1);
    if (hasBell && bellLipHalf - halfS > 0.35) {
      ctx.moveTo(cx - bellLipHalf, bellBotY);
      ctx.lineTo(cx + bellLipHalf, bellBotY);
    }
    ctx.stroke();
  } finally {
    ctx.lineCap = prevLineCap;
    ctx.lineJoin = prevLineJoin;
    ctx.lineWidth = prevLineWidth;
    ctx.strokeStyle = prevStrokeStyle;
    ctx.fillStyle = prevFillStyle;
  }
}

/**
 * 4F · 蚀渊暗渠 wall-cap `variant !== 0` carved architectural relief:
 * Recessed culvert niche backing (`wallShadowInk@0.42`) + convex 8-vertex chamfered octagonal
 * cast tarnished sluice-brass weir keystone plaque (`wallBrass`) beneath the preserved arched
 * sluice-culvert gate, horizontal weir crossbar & twin outer guide flutes.
 * Strictly zero-allocation, origin-free translation-invariant, 5-method stub safe (0 rect(),
 * 0 direct closePath()), restores all mutated pen state in `try/finally` with `saveDepth === 0`,
 * and avoids `.xx5` centipixel drift across `48..64px`.
 */
function drawAqueductWallCapWeirRelief(
  ctx: CanvasRenderingContext2D,
  p: FloorThemePalette,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  scale: number,
  padX: number,
  padY: number,
): void {
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  const prevFillStyle = ctx.fillStyle;

  try {
    // 1. Recessed culvert niche backing polygon inset strictly inside [rx, rx+rw] x [ry, ry+rh].
    const bInX = rw * 0.06;
    const bInY = rh * 0.06;
    const backSpanW = rw - bInX * 2;
    const backSpanH = rh - bInY * 2;
    if (backSpanW > 0.5 && backSpanH > 0.5) {
      const bx0 = rx + bInX;
      const by0 = ry + bInY;
      const bx1 = rx + rw - bInX;
      const by1 = ry + rh - bInY;
      ctx.fillStyle = withAlpha(p.wallShadowInk, 0.42);
      ctx.beginPath();
      ctx.moveTo(bx0, by0);
      ctx.lineTo(bx1, by0);
      ctx.lineTo(bx1, by1);
      ctx.lineTo(bx0, by1);
      closeSubpathOrLineTo(ctx, bx0, by0);
      ctx.fill();

      // 2. Convex 8-vertex chamfered octagonal cast tarnished sluice-brass weir keystone plaque.
      const cx = rx + rw * 0.5;
      const cy = ry + rh * 0.5;
      const tHW = Math.min(rw * 0.32, backSpanW * 0.44);
      const tHH = Math.min(rh * 0.36, backSpanH * 0.44);
      if (tHW >= 0.4 && tHH >= 0.4) {
        const ch = Math.min(tHW * 0.26, tHH * 0.32);
        const oL = cx - tHW;
        const oR = cx + tHW;
        const oT = cy - tHH;
        const oB = cy + tHH;
        ctx.fillStyle = AQUEDUCT_ARCHITECTURE_PIGMENTS.wallBrass;
        ctx.beginPath();
        ctx.moveTo(oL + ch, oT);
        ctx.lineTo(oR - ch, oT);
        ctx.lineTo(oR, oT + ch);
        ctx.lineTo(oR, oB - ch);
        ctx.lineTo(oR - ch, oB);
        ctx.lineTo(oL + ch, oB);
        ctx.lineTo(oL, oB - ch);
        ctx.lineTo(oL, oT + ch);
        closeSubpathOrLineTo(ctx, oL + ch, oT);
        ctx.fill();
      }
    }

    // 3 & 4. Preserved arched sluice-culvert gate, weir crossbar & twin outer vertical guide flutes.
    const padMin = Math.min(padX, padY);
    const maxGrooveW = Math.min(padMin * 1.15, rw * 0.24, rh * 0.32);
    const grooveW = Math.min(Math.max(0.9, 1.05 * scale), maxGrooveW);
    const halfGrooveW = grooveW * 0.5;
    const maxOffset = Math.max(0, Math.min(padX * 0.9999 - halfGrooveW, padY * 0.9999 - halfGrooveW * 1.31));
    const offset = Math.min(0.8 * scale, maxOffset);

    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = grooveW;
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.3);
    traceThemedWallCapReliefPath(ctx, 'aqueduct_grate', rx, ry, rw, rh, 1, offset, offset);

    ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.72);
    traceThemedWallCapReliefPath(ctx, 'aqueduct_grate', rx, ry, rw, rh, 1, 0, 0);
  } finally {
    ctx.lineCap = prevLineCap;
    ctx.lineJoin = prevLineJoin;
    ctx.lineWidth = prevLineWidth;
    ctx.strokeStyle = prevStrokeStyle;
    ctx.fillStyle = prevFillStyle;
  }
}

/**
 * Draws floor-specific carved architectural relief onto the top wall coping cap across all 5 floors.
 * All 10 variants (Floors 1–5 x variant 0 | 1) are mutually distinct even in pure 1-bit grayscale.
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
    !hasBasicWallCapCanvasCtx(ctx) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(size) ||
    !Number.isFinite(capH) ||
    !Number.isFinite(scale) ||
    size <= 0 ||
    capH <= 0 ||
    scale <= 0 ||
    !Number.isFinite(x * 2) ||
    !Number.isFinite(y * 2) ||
    !Number.isFinite(size * 2) ||
    !Number.isFinite(capH * 2) ||
    !Number.isFinite(scale * 2) ||
    !Number.isFinite(x + size) ||
    !Number.isFinite(y + capH) ||
    !Number.isFinite(x - size) ||
    !Number.isFinite(y - capH) ||
    !Number.isFinite((x + size) * 2) ||
    !Number.isFinite((y + capH) * 2) ||
    !Number.isFinite(x + size + scale) ||
    !Number.isFinite(y + capH + scale) ||
    !Number.isFinite(x - size - scale) ||
    !Number.isFinite(y - capH - scale)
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
  const safeTheme = resolveSafeFloorThemeSnapshot(theme);
  if (safeTheme === null) {
    return;
  }

  try {
    const motif = safeTheme.motif;
    const p = safeTheme.palette;
    const prevLineCap = ctx.lineCap;
    const prevLineJoin = ctx.lineJoin;
    const prevLineWidth = ctx.lineWidth;
    const prevStrokeStyle = ctx.strokeStyle;
    const prevDash = clearActiveStrokeDash(ctx);
    try {
      if (motif === 'flagstone' && variant !== 0) {
        // 1.06*scale (vs 1.05*scale) keeps rx + halfS clear of exact .xx5 centipixel ties across 48..64px,
        // preserving bit-for-bit StaticDungeonCache scroll-shift parity regardless of canvas origin offset.
        drawCourtyardWallCapNicheRelief(ctx, p, rx, ry, rw, rh, scale, Math.max(0.9, 1.06 * scale));
        return;
      }
      if (motif === 'stele_slab' && variant !== 0) {
        drawSteleCloisterWallCapPedimentRelief(ctx, p, rx, ry, rw, rh, scale);
        return;
      }
      if (motif === 'seal_grid' && variant !== 0) {
        drawSealCourtWallCapCofferRelief(ctx, p, rx, ry, rw, rh, scale);
        return;
      }
      if (motif === 'aqueduct_grate' && variant !== 0) {
        drawAqueductWallCapWeirRelief(ctx, p, rx, ry, rw, rh, scale, padX, padY);
        return;
      }
      if (motif === 'bell_arc' && variant !== 0) {
        drawBellGalleryWallCapArchitraveRelief(ctx, p, rx, ry, rw, rh, scale);
        return;
      }

      // Clamp grooveW and relief offset relative to padX/padY/rw/rh so extreme caller scales
      // never push painted strokes (+-0.5*lineWidth square/miter caps) outside [x, x+size] x [y, y+capH],
      // while leaving normal 12..64px (scale = size/48) & aspect-ratio baseline geometry 100% unchanged.
      const padMin = Math.min(padX, padY);
      const maxGrooveW = Math.min(padMin * 1.15, rw * 0.24, rh * 0.32);
      const grooveW = Math.min(Math.max(0.9, 1.05 * scale), maxGrooveW);
      const halfGrooveW = grooveW * 0.5;
      // Account for both orthogonal +-0.5*lineWidth square/miter caps (padX) and rotated
      // 67.5deg polyline arch-base square caps (<= 1.307*halfGrooveW along padY when ctx.arc is absent).
      const maxOffset = Math.max(0, Math.min(padX * 0.9999 - halfGrooveW, padY * 0.9999 - halfGrooveW * 1.31));
      const offset = Math.min(0.8 * scale, maxOffset);

      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      ctx.lineWidth = grooveW;
      ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.3);
      traceThemedWallCapReliefPath(ctx, motif, rx, ry, rw, rh, variant, offset, offset);

      ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.72);
      traceThemedWallCapReliefPath(ctx, motif, rx, ry, rw, rh, variant, 0, 0);
    } finally {
      ctx.lineCap = prevLineCap;
      ctx.lineJoin = prevLineJoin;
      ctx.lineWidth = prevLineWidth;
      ctx.strokeStyle = prevStrokeStyle;
      if (prevDash !== null) {
        restoreActiveStrokeDash(ctx, prevDash);
      }
    }
  } finally {
    if (safeTheme === SCRATCH_CUSTOM_FLOOR_THEME) {
      customFloorThemeScratchInUse = false;
    }
  }
}

// =============================================================================
// Special-Room 3x3 Surrounding-Tile Architectural Framing Inlays
// =============================================================================

/** Signature special rooms that project floor-coupled 3x3 surrounding-tile inlays. */
export type FramedSpecialRoomMarker =
  | 'vault'
  | 'altar'
  | 'sanctuary'
  | 'relic'
  | 'elite'
  | 'boss';

/**
 * Prototype-safe type guard identifying the 6 canonical framed special-room markers.
 * Uses strict literal comparison (`switch`) rather than object/property lookup.
 */
export function isFramedSpecialRoomMarker(marker: unknown): marker is FramedSpecialRoomMarker {
  switch (marker) {
    case 'vault':
    case 'altar':
    case 'sanctuary':
    case 'relic':
    case 'elite':
    case 'boss':
      return true;
    default:
      return false;
  }
}

interface SpecialRoomInlayColorSet {
  readonly groove: string;
  readonly primary: string;
  readonly secondary: string;
  readonly recess: string;
}

interface FloorSpecialRoomInlayStyles {
  readonly vault: SpecialRoomInlayColorSet;
  readonly altar: SpecialRoomInlayColorSet;
  readonly sanctuary: SpecialRoomInlayColorSet;
  readonly relic: SpecialRoomInlayColorSet;
  readonly elite: SpecialRoomInlayColorSet;
  readonly boss: SpecialRoomInlayColorSet;
}

interface FloorSpecialRoomAlphaSpec {
  readonly vaultPrimary: number;
  readonly vaultSecondary: number;
  readonly altarPrimary: number;
  readonly altarSecondary: number;
  readonly sanctuaryPrimary: number;
  readonly sanctuarySecondary: number;
  readonly relicPrimary: number;
  readonly relicSecondary: number;
  readonly elitePrimary: number;
  readonly eliteSecondary: number;
  readonly bossPrimary: number;
  readonly bossSecondary: number;
}

/**
 * Per-floor calibrated inlay accent alphas.
 * Every single style composited over its floor's `floorBase` and `floorWash`
 * stays strictly `L <= 0.022 < L(wallCap)` and clears WCAG 2.1 AA `>= 4.5:1`
 * across all 19 foreground tokens in Normal + Machado Protanopia/Deuteranopia/Tritanopia.
 */
const SPECIAL_ROOM_INLAY_ALPHAS: Readonly<Record<FloorNumber, FloorSpecialRoomAlphaSpec>> =
  Object.freeze({
    1: Object.freeze({
      vaultPrimary: 0.84,
      vaultSecondary: 0.76,
      altarPrimary: 0.84,
      altarSecondary: 0.78,
      sanctuaryPrimary: 0.84,
      sanctuarySecondary: 0.82,
      relicPrimary: 0.78,
      relicSecondary: 0.82,
      elitePrimary: 0.86,
      eliteSecondary: 0.76,
      bossPrimary: 0.86,
      bossSecondary: 0.84,
    }),
    2: Object.freeze({
      vaultPrimary: 0.84,
      vaultSecondary: 0.78,
      altarPrimary: 0.84,
      altarSecondary: 0.78,
      sanctuaryPrimary: 0.84,
      sanctuarySecondary: 0.36,
      relicPrimary: 0.8,
      relicSecondary: 0.36,
      elitePrimary: 0.86,
      eliteSecondary: 0.78,
      bossPrimary: 0.86,
      bossSecondary: 0.82,
    }),
    3: Object.freeze({
      vaultPrimary: 0.84,
      vaultSecondary: 0.78,
      altarPrimary: 0.84,
      altarSecondary: 0.78,
      sanctuaryPrimary: 0.84,
      sanctuarySecondary: 0.8,
      relicPrimary: 0.82,
      relicSecondary: 0.8,
      elitePrimary: 0.86,
      eliteSecondary: 0.78,
      bossPrimary: 0.86,
      bossSecondary: 0.82,
    }),
    4: Object.freeze({
      vaultPrimary: 0.84,
      vaultSecondary: 0.78,
      altarPrimary: 0.84,
      altarSecondary: 0.78,
      sanctuaryPrimary: 0.84,
      sanctuarySecondary: 0.8,
      relicPrimary: 0.8,
      relicSecondary: 0.8,
      elitePrimary: 0.86,
      eliteSecondary: 0.78,
      bossPrimary: 0.86,
      bossSecondary: 0.82,
    }),
    5: Object.freeze({
      vaultPrimary: 0.84,
      vaultSecondary: 0.78,
      altarPrimary: 0.84,
      altarSecondary: 0.78,
      sanctuaryPrimary: 0.84,
      sanctuarySecondary: 0.82,
      relicPrimary: 0.82,
      relicSecondary: 0.8,
      elitePrimary: 0.86,
      eliteSecondary: 0.78,
      bossPrimary: 0.86,
      bossSecondary: 0.82,
    }),
  });

function buildFloorSpecialRoomInlayStyles(
  floor: FloorNumber,
  p: FloorThemePalette,
): FloorSpecialRoomInlayStyles {
  const a = SPECIAL_ROOM_INLAY_ALPHAS[floor];
  if (floor === 1) {
    const grooveDeep = withAlpha(p.abyssBg, 0.64);
    const grooveMid = withAlpha(p.abyssBg, 0.6);
    const grooveStone = withAlpha(p.abyssBg, 0.58);
    const grooveSoft = withAlpha(p.abyssBg, 0.54);
    const recessChannel = withAlpha(p.abyssBg, 0.44);

    return Object.freeze({
      vault: Object.freeze({
        groove: grooveMid,
        primary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.vaultPrimary, a.vaultPrimary),
        secondary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.vaultSecondary, a.vaultSecondary),
        recess: recessChannel,
      }),
      altar: Object.freeze({
        groove: grooveMid,
        primary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.altarPrimary, a.altarPrimary),
        secondary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.altarSecondary, a.altarSecondary),
        recess: recessChannel,
      }),
      sanctuary: Object.freeze({
        groove: grooveSoft,
        primary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.sanctuaryPrimary, a.sanctuaryPrimary),
        secondary: withAlpha(
          COURTYARD_SPECIAL_ROOM_PIGMENTS.sanctuarySecondary,
          a.sanctuarySecondary,
        ),
        recess: recessChannel,
      }),
      relic: Object.freeze({
        groove: grooveStone,
        primary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.relicPrimary, a.relicPrimary),
        secondary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.relicSecondary, a.relicSecondary),
        recess: recessChannel,
      }),
      elite: Object.freeze({
        groove: grooveDeep,
        primary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.elitePrimary, a.elitePrimary),
        secondary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.eliteSecondary, a.eliteSecondary),
        recess: recessChannel,
      }),
      boss: Object.freeze({
        groove: grooveDeep,
        primary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.bossPrimary, a.bossPrimary),
        secondary: withAlpha(COURTYARD_SPECIAL_ROOM_PIGMENTS.bossSecondary, a.bossSecondary),
        recess: recessChannel,
      }),
    });
  }

  const sp = SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor];
  const grooveDeep = withAlpha(p.abyssBg, 0.6);
  const grooveMid = withAlpha(p.abyssBg, 0.56);
  const grooveStone = withAlpha(p.abyssBg, 0.54);
  const grooveSoft = withAlpha(p.abyssBg, 0.5);
  const recessChannel = withAlpha(p.abyssBg, 0.42);

  return Object.freeze({
    vault: Object.freeze({
      groove: grooveMid,
      primary: withAlpha(sp.vaultPrimary, a.vaultPrimary),
      secondary: withAlpha(sp.vaultSecondary, a.vaultSecondary),
      recess: recessChannel,
    }),
    altar: Object.freeze({
      groove: grooveMid,
      primary: withAlpha(sp.altarPrimary, a.altarPrimary),
      secondary: withAlpha(sp.altarSecondary, a.altarSecondary),
      recess: recessChannel,
    }),
    sanctuary: Object.freeze({
      groove: grooveSoft,
      primary: withAlpha(sp.sanctuaryPrimary, a.sanctuaryPrimary),
      secondary: withAlpha(sp.sanctuarySecondary, a.sanctuarySecondary),
      recess: recessChannel,
    }),
    relic: Object.freeze({
      groove: grooveStone,
      primary: withAlpha(sp.relicPrimary, a.relicPrimary),
      secondary: withAlpha(sp.relicSecondary, a.relicSecondary),
      recess: recessChannel,
    }),
    elite: Object.freeze({
      groove: grooveDeep,
      primary: withAlpha(sp.elitePrimary, a.elitePrimary),
      secondary: withAlpha(sp.eliteSecondary, a.eliteSecondary),
      recess: recessChannel,
    }),
    boss: Object.freeze({
      groove: grooveDeep,
      primary: withAlpha(sp.bossPrimary, a.bossPrimary),
      secondary: withAlpha(sp.bossSecondary, a.bossSecondary),
      recess: recessChannel,
    }),
  });
}

const SPECIAL_ROOM_INLAY_STYLES: Readonly<Record<FloorNumber, FloorSpecialRoomInlayStyles>> =
  Object.freeze({
    1: buildFloorSpecialRoomInlayStyles(1, FLOOR_THEMES[1].palette),
    2: buildFloorSpecialRoomInlayStyles(2, FLOOR_THEMES[2].palette),
    3: buildFloorSpecialRoomInlayStyles(3, FLOOR_THEMES[3].palette),
    4: buildFloorSpecialRoomInlayStyles(4, FLOOR_THEMES[4].palette),
    5: buildFloorSpecialRoomInlayStyles(5, FLOOR_THEMES[5].palette),
  });

const EMPTY_INLAY_LINE_DASH: readonly number[] = Object.freeze<number[]>([]);

function isValidSpecialRoomFloorNumber(floor: unknown): floor is FloorNumber {
  return floor === 1 || floor === 2 || floor === 3 || floor === 4 || floor === 5;
}

function hasSpecialRoomInlayCanvasCtx(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    return false;
  }
  try {
    const c = ctx as Partial<CanvasRenderingContext2D>;
    return (
      typeof c.save === 'function' &&
      typeof c.restore === 'function' &&
      typeof c.beginPath === 'function' &&
      typeof c.moveTo === 'function' &&
      typeof c.lineTo === 'function' &&
      typeof c.stroke === 'function' &&
      typeof c.fillRect === 'function'
    );
  } catch {
    return false;
  }
}

function safeResetInlayLineDash(ctx: CanvasRenderingContext2D): void {
  try {
    const fn = ctx.setLineDash;
    if (typeof fn === 'function') {
      fn.call(ctx, EMPTY_INLAY_LINE_DASH);
    }
  } catch {
    // Ignore minimal or hostile canvas mocks whose setLineDash getter or method throws.
  }
}

function moveToCardinal(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  t: number,
  d: number,
): void {
  if (relDy === -1) {
    ctx.moveTo(x + t * size, y + (1 - d) * size);
  } else if (relDy === 1) {
    ctx.moveTo(x + t * size, y + d * size);
  } else if (relDx === -1) {
    ctx.moveTo(x + (1 - d) * size, y + t * size);
  } else {
    ctx.moveTo(x + d * size, y + t * size);
  }
}

function lineToCardinal(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  t: number,
  d: number,
): void {
  if (relDy === -1) {
    ctx.lineTo(x + t * size, y + (1 - d) * size);
  } else if (relDy === 1) {
    ctx.lineTo(x + t * size, y + d * size);
  } else if (relDx === -1) {
    ctx.lineTo(x + (1 - d) * size, y + t * size);
  } else {
    ctx.lineTo(x + d * size, y + t * size);
  }
}

function moveToCorner(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  u: number,
  v: number,
): void {
  const px = relDx < 0 ? x + (1 - u) * size : x + u * size;
  const py = relDy < 0 ? y + (1 - v) * size : y + v * size;
  ctx.moveTo(px, py);
}

function lineToCorner(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  u: number,
  v: number,
): void {
  const px = relDx < 0 ? x + (1 - u) * size : x + u * size;
  const py = relDy < 0 ? y + (1 - v) * size : y + v * size;
  ctx.lineTo(px, py);
}

function fillSquareCardinal(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  t: number,
  d: number,
  side: number,
): void {
  let cx: number;
  let cy: number;
  if (relDy === -1) {
    cx = x + t * size;
    cy = y + (1 - d) * size;
  } else if (relDy === 1) {
    cx = x + t * size;
    cy = y + d * size;
  } else if (relDx === -1) {
    cx = x + (1 - d) * size;
    cy = y + t * size;
  } else {
    cx = x + d * size;
    cy = y + t * size;
  }
  const half = side * 0.5;
  ctx.fillRect(cx - half, cy - half, side, side);
}

function fillBandCardinal(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  t0: number,
  t1: number,
  d0: number,
  d1: number,
): void {
  const tSpan = (t1 - t0) * size;
  const dSpan = (d1 - d0) * size;
  if (relDy === -1) {
    ctx.fillRect(x + t0 * size, y + (1 - d1) * size, tSpan, dSpan);
  } else if (relDy === 1) {
    ctx.fillRect(x + t0 * size, y + d0 * size, tSpan, dSpan);
  } else if (relDx === -1) {
    ctx.fillRect(x + (1 - d1) * size, y + t0 * size, dSpan, tSpan);
  } else {
    ctx.fillRect(x + d0 * size, y + t0 * size, dSpan, tSpan);
  }
}

function fillRectCorner(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
): void {
  const rx = relDx < 0 ? x + (1 - u1) * size : x + u0 * size;
  const ry = relDy < 0 ? y + (1 - v1) * size : y + v0 * size;
  ctx.fillRect(rx, ry, (u1 - u0) * size, (v1 - v0) * size);
}

function fillDiamondCardinal(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  t: number,
  d: number,
  halfSpan: number,
): void {
  let cx: number;
  let cy: number;
  if (relDy === -1) {
    cx = x + t * size;
    cy = y + (1 - d) * size;
  } else if (relDy === 1) {
    cx = x + t * size;
    cy = y + d * size;
  } else if (relDx === -1) {
    cx = x + (1 - d) * size;
    cy = y + t * size;
  } else {
    cx = x + d * size;
    cy = y + t * size;
  }
  if (hasCtxMethod(ctx, 'fill')) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - halfSpan);
    ctx.lineTo(cx + halfSpan, cy);
    ctx.lineTo(cx, cy + halfSpan);
    ctx.lineTo(cx - halfSpan, cy);
    closeSubpathOrLineTo(ctx, cx, cy - halfSpan);
    ctx.fill();
  } else {
    const sq = halfSpan * 1.4;
    ctx.fillRect(cx - sq * 0.5, cy - sq * 0.5, sq, sq);
  }
}

function fillSquareCorner(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  u: number,
  v: number,
  side: number,
): void {
  const cx = relDx < 0 ? x + (1 - u) * size : x + u * size;
  const cy = relDy < 0 ? y + (1 - v) * size : y + v * size;
  const half = side * 0.5;
  ctx.fillRect(cx - half, cy - half, side, side);
}

function fillDiamondCorner(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  u: number,
  v: number,
  halfSpan: number,
): void {
  const cx = relDx < 0 ? x + (1 - u) * size : x + u * size;
  const cy = relDy < 0 ? y + (1 - v) * size : y + v * size;
  if (hasCtxMethod(ctx, 'fill')) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - halfSpan);
    ctx.lineTo(cx + halfSpan, cy);
    ctx.lineTo(cx, cy + halfSpan);
    ctx.lineTo(cx - halfSpan, cy);
    closeSubpathOrLineTo(ctx, cx, cy - halfSpan);
    ctx.fill();
  } else {
    const sq = halfSpan * 1.4;
    ctx.fillRect(cx - sq * 0.5, cy - sq * 0.5, sq, sq);
  }
}

function traceSanctuaryCornerArc(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  radius: number,
  padAngle: number,
): void {
  const cx = relDx < 0 ? x + size : x;
  const cy = relDy < 0 ? y + size : y;
  let startAngle: number;
  let endAngle: number;
  if (relDx < 0 && relDy < 0) {
    startAngle = Math.PI + padAngle;
    endAngle = Math.PI * 1.5 - padAngle;
  } else if (relDx > 0 && relDy < 0) {
    startAngle = Math.PI * 1.5 + padAngle;
    endAngle = Math.PI * 2 - padAngle;
  } else if (relDx < 0 && relDy > 0) {
    startAngle = Math.PI * 0.5 + padAngle;
    endAngle = Math.PI - padAngle;
  } else {
    startAngle = padAngle;
    endAngle = Math.PI * 0.5 - padAngle;
  }

  if (hasCtxMethod(ctx, 'arc')) {
    ctx.moveTo(cx + Math.cos(startAngle) * radius, cy + Math.sin(startAngle) * radius);
    ctx.arc(cx, cy, radius, startAngle, endAngle, false);
    return;
  }

  const steps = 4;
  const span = endAngle - startAngle;
  for (let i = 0; i <= steps; i += 1) {
    const ang = startAngle + (span * i) / steps;
    const px = cx + Math.cos(ang) * radius;
    const py = cy + Math.sin(ang) * radius;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
}

function traceNotchedRelicTabletCorner(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  lo: number,
  hi: number,
  notch: number,
): void {
  const startU = lo + notch;
  const startV = lo;
  moveToCorner(ctx, relDx, relDy, x, y, size, startU, startV);
  lineToCorner(ctx, relDx, relDy, x, y, size, hi - notch, lo);
  lineToCorner(ctx, relDx, relDy, x, y, size, hi - notch, lo + notch);
  lineToCorner(ctx, relDx, relDy, x, y, size, hi, lo + notch);
  lineToCorner(ctx, relDx, relDy, x, y, size, hi, hi - notch);
  lineToCorner(ctx, relDx, relDy, x, y, size, hi - notch, hi - notch);
  lineToCorner(ctx, relDx, relDy, x, y, size, hi - notch, hi);
  lineToCorner(ctx, relDx, relDy, x, y, size, lo + notch, hi);
  lineToCorner(ctx, relDx, relDy, x, y, size, lo + notch, hi - notch);
  lineToCorner(ctx, relDx, relDy, x, y, size, lo, hi - notch);
  lineToCorner(ctx, relDx, relDy, x, y, size, lo, lo + notch);
  lineToCorner(ctx, relDx, relDy, x, y, size, lo + notch, lo + notch);
  const closeX = relDx < 0 ? x + (1 - startU) * size : x + startU * size;
  const closeY = relDy < 0 ? y + (1 - startV) * size : y + startV * size;
  closeSubpathOrLineTo(ctx, closeX, closeY);
}

function drawVaultSurroundingInlay(
  ctx: CanvasRenderingContext2D,
  s: SpecialRoomInlayColorSet,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  grooveW: number,
  accentW: number,
  hairW: number,
): void {
  const isCardinal = relDx === 0 || relDy === 0;
  if (isCardinal) {
    // Stepped treasury coffer-lock apron + central lock tongue + bronze threshold clasps + twin bullion studs.
    ctx.fillStyle = s.recess;
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.9, 0.22, 0.46);
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.34, 0.66, 0.11, 0.22);

    ctx.strokeStyle = s.groove;
    ctx.lineWidth = grooveW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.44);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.9, 0.44);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.22);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.9, 0.22);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.36, 0.44);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.36, 0.34);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.64, 0.34);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.64, 0.44);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.38, 0.14);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.62, 0.14);
    ctx.stroke();

    ctx.strokeStyle = s.primary;
    ctx.lineWidth = accentW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.42);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.36, 0.42);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.36, 0.34);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.64, 0.34);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.64, 0.42);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.9, 0.42);
    ctx.stroke();

    const studSide = Math.min(Math.max(1.14, size * 0.052), size * 0.068);
    ctx.fillStyle = s.primary;
    fillSquareCardinal(ctx, relDx, relDy, x, y, size, 0.24, 0.32, studSide);
    fillSquareCardinal(ctx, relDx, relDy, x, y, size, 0.76, 0.32, studSide);

    ctx.strokeStyle = s.secondary;
    ctx.lineWidth = hairW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.21);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.9, 0.21);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.38, 0.13);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.62, 0.13);
    ctx.stroke();
    return;
  }

  // Carved 3-part corner coffer recess + mitered double bronze L-clasps + beveled diamond rivet + inner bezel.
  ctx.fillStyle = s.recess;
  fillRectCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.46, 0.1, 0.46);
  fillRectCorner(ctx, relDx, relDy, x, y, size, 0.3, 0.54, 0.46, 0.54);
  fillRectCorner(ctx, relDx, relDy, x, y, size, 0.46, 0.54, 0.3, 0.46);

  ctx.strokeStyle = s.groove;
  ctx.lineWidth = grooveW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.44);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.44, 0.44);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.44, 0.1);
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.22);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.22, 0.22);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.22, 0.1);
  ctx.stroke();

  ctx.strokeStyle = s.primary;
  ctx.lineWidth = accentW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.42);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.42, 0.42);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.42, 0.1);
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.32, 0.52);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.52, 0.52);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.52, 0.32);
  ctx.stroke();

  const rivetHalf = Math.min(Math.max(0.85, size * 0.052), size * 0.056);
  ctx.fillStyle = s.primary;
  fillDiamondCorner(ctx, relDx, relDy, x, y, size, 0.32, 0.32, rivetHalf);

  ctx.strokeStyle = s.secondary;
  ctx.lineWidth = hairW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.21);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.21, 0.21);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.21, 0.1);
  ctx.stroke();
}

function drawAltarSurroundingInlay(
  ctx: CanvasRenderingContext2D,
  s: SpecialRoomInlayColorSet,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  grooveW: number,
  accentW: number,
  hairW: number,
): void {
  const isCardinal = relDx === 0 || relDy === 0;
  if (isCardinal) {
    // Sacrificial trapezoidal funnel basin + converging conduits + ritual chevron + offering diamond + rune ticks.
    ctx.fillStyle = s.recess;
    if (hasCtxMethod(ctx, 'fill')) {
      ctx.beginPath();
      moveToCardinal(ctx, relDx, relDy, x, y, size, 0.14, 0.58);
      lineToCardinal(ctx, relDx, relDy, x, y, size, 0.86, 0.58);
      lineToCardinal(ctx, relDx, relDy, x, y, size, 0.68, 0.14);
      lineToCardinal(ctx, relDx, relDy, x, y, size, 0.32, 0.14);
      let startX: number;
      let startY: number;
      if (relDy === -1) {
        startX = x + 0.14 * size;
        startY = y + 0.42 * size;
      } else if (relDy === 1) {
        startX = x + 0.14 * size;
        startY = y + 0.58 * size;
      } else if (relDx === -1) {
        startX = x + 0.42 * size;
        startY = y + 0.14 * size;
      } else {
        startX = x + 0.58 * size;
        startY = y + 0.14 * size;
      }
      closeSubpathOrLineTo(ctx, startX, startY);
      ctx.fill();
    } else {
      fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.22, 0.78, 0.16, 0.58);
    }

    ctx.strokeStyle = s.groove;
    ctx.lineWidth = grooveW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.22, 0.58);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.38, 0.2);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.78, 0.58);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.62, 0.2);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.12, 0.44);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.88, 0.44);
    ctx.stroke();

    ctx.strokeStyle = s.primary;
    ctx.lineWidth = accentW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.22, 0.56);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.38, 0.18);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.78, 0.56);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.62, 0.18);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.42, 0.36);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.5, 0.2);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.58, 0.36);
    ctx.stroke();

    const offeringHalf = Math.min(Math.max(0.8, size * 0.048), size * 0.052);
    ctx.fillStyle = s.primary;
    fillDiamondCardinal(ctx, relDx, relDy, x, y, size, 0.5, 0.49, offeringHalf);

    ctx.strokeStyle = s.secondary;
    ctx.lineWidth = hairW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.38);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.22, 0.38);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.78, 0.38);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.9, 0.38);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.14, 0.22);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.27, 0.22);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.73, 0.22);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.86, 0.22);
    ctx.stroke();
    return;
  }

  // Recessed 45-degree chamfered octagonal corner basin + inward sacrificial chevron + spine + outer ritual bracket.
  ctx.fillStyle = s.recess;
  if (hasCtxMethod(ctx, 'fill')) {
    ctx.beginPath();
    moveToCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.1);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.56, 0.1);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.56, 0.18);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.18, 0.56);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.56);
    closeSubpathOrLineTo(
      ctx,
      relDx < 0 ? x + 0.9 * size : x + 0.1 * size,
      relDy < 0 ? y + 0.9 * size : y + 0.1 * size,
    );
    ctx.fill();
  } else {
    fillRectCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.42, 0.1, 0.42);
  }

  ctx.strokeStyle = s.groove;
  ctx.lineWidth = grooveW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.14, 0.54);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.36, 0.36);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.54, 0.14);
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.12, 0.32);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.22, 0.22);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.32, 0.12);
  ctx.stroke();

  ctx.strokeStyle = s.primary;
  ctx.lineWidth = accentW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.14, 0.52);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.34, 0.34);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.52, 0.14);
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.5, 0.5);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.36, 0.36);
  ctx.stroke();

  ctx.strokeStyle = s.secondary;
  ctx.lineWidth = hairW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.12, 0.3);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.2, 0.2);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.3, 0.12);
  ctx.stroke();
}

function drawSanctuarySurroundingInlay(
  ctx: CanvasRenderingContext2D,
  s: SpecialRoomInlayColorSet,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  grooveW: number,
  accentW: number,
  hairW: number,
): void {
  const isCardinal = relDx === 0 || relDy === 0;
  if (isCardinal) {
    // Cruciform hearth-pavilion apron (strictly clearing 1F mossBorder [0.084..0.108]) + twin rails + hearth-diamond.
    ctx.fillStyle = s.recess;
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.112, 0.888, 0.22, 0.45);
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.36, 0.64, 0.1, 0.22);

    ctx.strokeStyle = s.groove;
    ctx.lineWidth = grooveW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.112, 0.44);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.888, 0.44);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.112, 0.25);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.888, 0.25);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.4, 0.15);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.6, 0.15);
    ctx.stroke();

    ctx.strokeStyle = s.primary;
    ctx.lineWidth = accentW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.112, 0.42);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.888, 0.42);
    ctx.stroke();

    const hearthHalf = Math.min(Math.max(0.8, size * 0.048), size * 0.052);
    ctx.fillStyle = s.primary;
    fillDiamondCardinal(ctx, relDx, relDy, x, y, size, 0.5, 0.33, hearthHalf);

    ctx.strokeStyle = s.secondary;
    ctx.lineWidth = hairW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.112, 0.24);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.888, 0.24);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.4, 0.14);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.6, 0.14);
    ctx.stroke();
    return;
  }

  // Curved pavilion stone sector underpinning full r=0.42 healing arc tips + dual concentric arcs + lotus diamond.
  ctx.fillStyle = s.recess;
  if (hasCtxMethod(ctx, 'fill')) {
    ctx.beginPath();
    moveToCorner(ctx, relDx, relDy, x, y, size, 0.44, 0.082);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.4, 0.26);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.26, 0.4);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.082, 0.44);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.082, 0.22);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.22, 0.082);
    closeSubpathOrLineTo(
      ctx,
      relDx < 0 ? x + 0.56 * size : x + 0.44 * size,
      relDy < 0 ? y + 0.918 * size : y + 0.082 * size,
    );
    ctx.fill();
  } else {
    fillRectCorner(ctx, relDx, relDy, x, y, size, 0.082, 0.44, 0.082, 0.24);
    fillRectCorner(ctx, relDx, relDy, x, y, size, 0.082, 0.24, 0.24, 0.44);
    fillRectCorner(ctx, relDx, relDy, x, y, size, 0.24, 0.36, 0.24, 0.36);
  }

  ctx.strokeStyle = s.groove;
  ctx.lineWidth = grooveW;
  ctx.beginPath();
  traceSanctuaryCornerArc(ctx, relDx, relDy, x, y, size, size * 0.44, 0.24);
  traceSanctuaryCornerArc(ctx, relDx, relDy, x, y, size, size * 0.26, 0.38);
  ctx.stroke();

  ctx.strokeStyle = s.primary;
  ctx.lineWidth = accentW;
  ctx.beginPath();
  traceSanctuaryCornerArc(ctx, relDx, relDy, x, y, size, size * 0.42, 0.24);
  ctx.stroke();

  const lotusHalf = Math.min(Math.max(0.72, size * 0.044), size * 0.046);
  ctx.fillStyle = s.primary;
  fillDiamondCorner(ctx, relDx, relDy, x, y, size, 0.48, 0.48, lotusHalf);

  ctx.strokeStyle = s.secondary;
  ctx.lineWidth = hairW;
  ctx.beginPath();
  traceSanctuaryCornerArc(ctx, relDx, relDy, x, y, size, size * 0.24, 0.38);
  ctx.stroke();
}

function drawRelicSurroundingInlay(
  ctx: CanvasRenderingContext2D,
  s: SpecialRoomInlayColorSet,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  grooveW: number,
  accentW: number,
  hairW: number,
): void {
  const isCardinal = relDx === 0 || relDy === 0;
  if (isCardinal) {
    // 3-tier narrowing stepped offering dais + triple stepped primary bars + inner rule + inner offering diamond.
    ctx.fillStyle = s.recess;
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.9, 0.37, 0.53);
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.18, 0.82, 0.24, 0.37);
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.28, 0.72, 0.076, 0.24);

    ctx.strokeStyle = s.groove;
    ctx.lineWidth = grooveW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.52);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.9, 0.52);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.18, 0.37);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.82, 0.37);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.28, 0.22);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.72, 0.22);
    ctx.stroke();

    ctx.strokeStyle = s.primary;
    ctx.lineWidth = accentW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.5);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.9, 0.5);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.18, 0.32);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.18, 0.35);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.82, 0.35);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.82, 0.32);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.28, 0.2);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.72, 0.2);
    ctx.stroke();

    ctx.strokeStyle = s.secondary;
    ctx.lineWidth = hairW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.22, 0.276);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.78, 0.276);
    ctx.stroke();

    const offeringHalf = Math.min(Math.max(0.64, size * 0.04), size * 0.042);
    ctx.fillStyle = s.secondary;
    fillDiamondCardinal(ctx, relDx, relDy, x, y, size, 0.5, 0.12, offeringHalf);
    return;
  }

  // Recessed notched corner shrine tablet fill + notched outline + seam stubs + inner rule + centered relic bead.
  ctx.fillStyle = s.recess;
  if (hasCtxMethod(ctx, 'fill')) {
    ctx.beginPath();
    traceNotchedRelicTabletCorner(ctx, relDx, relDy, x, y, size, 0.14, 0.56, 0.07);
    ctx.fill();
  } else {
    fillRectCorner(ctx, relDx, relDy, x, y, size, 0.16, 0.54, 0.16, 0.54);
  }

  ctx.strokeStyle = s.groove;
  ctx.lineWidth = grooveW;
  ctx.beginPath();
  traceNotchedRelicTabletCorner(ctx, relDx, relDy, x, y, size, 0.16, 0.56, 0.07);
  ctx.stroke();

  ctx.strokeStyle = s.primary;
  ctx.lineWidth = accentW;
  ctx.beginPath();
  traceNotchedRelicTabletCorner(ctx, relDx, relDy, x, y, size, 0.14, 0.54, 0.07);
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.5);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.16, 0.5);
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.5, 0.1);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.5, 0.16);
  ctx.stroke();

  ctx.strokeStyle = s.secondary;
  ctx.lineWidth = hairW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.27, 0.27);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.41, 0.27);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.41, 0.41);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.27, 0.41);
  const closeX = relDx < 0 ? x + 0.73 * size : x + 0.27 * size;
  const closeY = relDy < 0 ? y + 0.73 * size : y + 0.27 * size;
  closeSubpathOrLineTo(ctx, closeX, closeY);
  ctx.stroke();

  const beadSide = Math.min(Math.max(0.84, size * 0.052), size * 0.054);
  ctx.fillStyle = s.secondary;
  fillSquareCorner(ctx, relDx, relDy, x, y, size, 0.34, 0.34, beadSide);
}

function drawEliteSurroundingInlay(
  ctx: CanvasRenderingContext2D,
  s: SpecialRoomInlayColorSet,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  heavyW: number,
  heavyAccentW: number,
  accentW: number,
  hairW: number,
): void {
  const isCardinal = relDx === 0 || relDy === 0;
  if (isCardinal) {
    // Heavy battle-prow boundary apron + chamfered outer bevel rail + dual tallies + flanking rails & spear-chevron.
    ctx.fillStyle = s.recess;
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.09, 0.91, 0.22, 0.46);
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.24, 0.76, 0.46, 0.54);

    ctx.strokeStyle = s.groove;
    ctx.lineWidth = heavyW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.09, 0.46);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.22, 0.46);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.28, 0.52);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.72, 0.52);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.78, 0.46);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.91, 0.46);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.41, 0.2);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.41, 0.42);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.59, 0.2);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.59, 0.42);
    ctx.stroke();

    ctx.strokeStyle = s.primary;
    ctx.lineWidth = heavyAccentW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.09, 0.44);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.22, 0.44);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.28, 0.5);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.72, 0.5);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.78, 0.44);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.91, 0.44);
    ctx.stroke();

    ctx.lineWidth = accentW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.41, 0.22);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.41, 0.4);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.59, 0.22);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.59, 0.4);
    ctx.stroke();

    ctx.strokeStyle = s.secondary;
    ctx.lineWidth = hairW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.12, 0.26);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.33, 0.26);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.67, 0.26);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.88, 0.26);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.46, 0.36);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.5, 0.26);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.54, 0.36);
    ctx.stroke();
    return;
  }

  // Recessed 45-degree chamfered bastion armor plate + heavy corner guard rail + double secondary battle fangs.
  ctx.fillStyle = s.recess;
  if (hasCtxMethod(ctx, 'fill')) {
    ctx.beginPath();
    moveToCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.09);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.47, 0.09);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.47, 0.22);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.22, 0.47);
    lineToCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.47);
    closeSubpathOrLineTo(
      ctx,
      relDx < 0 ? x + 0.91 * size : x + 0.09 * size,
      relDy < 0 ? y + 0.91 * size : y + 0.09 * size,
    );
    ctx.fill();
  } else {
    fillRectCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.36, 0.09, 0.36);
  }

  ctx.strokeStyle = s.groove;
  ctx.lineWidth = heavyW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.46);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.22, 0.46);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.46, 0.22);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.46, 0.09);
  ctx.stroke();

  ctx.strokeStyle = s.primary;
  ctx.lineWidth = heavyAccentW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.44);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.2, 0.44);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.44, 0.2);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.44, 0.09);
  ctx.stroke();

  ctx.strokeStyle = s.secondary;
  ctx.lineWidth = hairW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.1, 0.3);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.3, 0.1);
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.38, 0.46);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.46, 0.38);
  ctx.stroke();
}

function drawBossSurroundingInlay(
  ctx: CanvasRenderingContext2D,
  s: SpecialRoomInlayColorSet,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  heavyW: number,
  accentW: number,
  hairW: number,
): void {
  const isCardinal = relDx === 0 || relDy === 0;
  if (isCardinal) {
    // Sovereign imperial throne-channel (preserved ops[0]) + inner royal step + runners + crest ticks + crown-guards.
    ctx.fillStyle = s.recess;
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.1, 0.9, 0.24, 0.46);
    fillBandCardinal(ctx, relDx, relDy, x, y, size, 0.24, 0.76, 0.11, 0.19);

    ctx.strokeStyle = s.groove;
    ctx.lineWidth = heavyW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.09, 0.5);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.91, 0.5);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.09, 0.24);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.91, 0.24);
    ctx.stroke();

    ctx.strokeStyle = s.primary;
    ctx.lineWidth = accentW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.09, 0.48);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.91, 0.48);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.09, 0.22);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.91, 0.22);
    ctx.stroke();

    ctx.strokeStyle = s.secondary;
    ctx.lineWidth = accentW;
    ctx.beginPath();
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.4, 0.28);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.4, 0.42);
    moveToCardinal(ctx, relDx, relDy, x, y, size, 0.6, 0.28);
    lineToCardinal(ctx, relDx, relDy, x, y, size, 0.6, 0.42);
    ctx.stroke();

    const crestStud = Math.max(1.2, size * 0.052);
    const guardHalf = Math.min(Math.max(0.76, size * 0.046), size * 0.048);
    ctx.fillStyle = s.secondary;
    fillSquareCardinal(ctx, relDx, relDy, x, y, size, 0.5, 0.35, crestStud);
    fillDiamondCardinal(ctx, relDx, relDy, x, y, size, 0.25, 0.35, guardHalf);
    fillDiamondCardinal(ctx, relDx, relDy, x, y, size, 0.75, 0.35, guardHalf);
    return;
  }

  // 3 disjoint stepped royal corner plinth rects + double-stepped outer/inner royal miters + corner crest stud.
  ctx.fillStyle = s.recess;
  fillRectCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.49, 0.09, 0.49);
  fillRectCorner(ctx, relDx, relDy, x, y, size, 0.36, 0.57, 0.49, 0.57);
  fillRectCorner(ctx, relDx, relDy, x, y, size, 0.49, 0.57, 0.36, 0.49);

  ctx.strokeStyle = s.groove;
  ctx.lineWidth = heavyW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.5);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.38, 0.5);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.38, 0.58);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.58, 0.58);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.58, 0.38);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.5, 0.38);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.5, 0.09);
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.24);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.24, 0.24);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.24, 0.09);
  ctx.stroke();

  ctx.strokeStyle = s.primary;
  ctx.lineWidth = accentW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.48);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.36, 0.48);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.36, 0.56);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.56, 0.56);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.56, 0.36);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.48, 0.36);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.48, 0.09);
  ctx.stroke();

  ctx.strokeStyle = s.secondary;
  ctx.lineWidth = hairW;
  ctx.beginPath();
  moveToCorner(ctx, relDx, relDy, x, y, size, 0.09, 0.22);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.22, 0.22);
  lineToCorner(ctx, relDx, relDy, x, y, size, 0.22, 0.09);
  ctx.stroke();

  const cornerStud = Math.max(1.2, size * 0.052);
  ctx.fillStyle = s.secondary;
  fillSquareCorner(ctx, relDx, relDy, x, y, size, 0.46, 0.46, cornerStud);
}

/**
 * Draws floor-coupled architectural surrounding-tile inlays around the 6 signature
 * special rooms (`vault`, `altar`, `sanctuary`, `relic`, `elite`, `boss`), forming
 * a continuous 3x3 chamber frame across all 8 neighbors `(relDx, relDy) in {-1,0,1}^2 \ {(0,0)}`.
 *
 * Pure zero-allocation hot path:
 * - Precomputed module-scope RGBA lookup tables (zero runtime `withAlpha()` or string allocations).
 * - Guaranteed `L <= 0.022 < L(wallCap)` and `CR >= 4.5:1` across all 19 foreground tokens
 *   under Normal and Machado Protanopia/Deuteranopia/Tritanopia vision, with zero light-on-light
 *   double-compositing overlap across all `size >= 16`.
 * - Strict tile-interior bounds and LOD gate (`size < 16` early no-op).
 */
export function drawSpecialRoomSurroundingInlay(
  ctx: CanvasRenderingContext2D,
  theme: FloorThemeSpec,
  marker: FramedSpecialRoomMarker,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
): void {
  if (
    !hasSpecialRoomInlayCanvasCtx(ctx) ||
    !isFramedSpecialRoomMarker(marker) ||
    !Number.isInteger(relDx) ||
    !Number.isInteger(relDy) ||
    relDx < -1 ||
    relDx > 1 ||
    relDy < -1 ||
    relDy > 1 ||
    (relDx === 0 && relDy === 0) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(size) ||
    size < 16
  ) {
    return;
  }

  let floorNum: unknown;
  try {
    if (!isValidFloorTheme(theme)) {
      return;
    }
    floorNum = theme.floor;
  } catch {
    return;
  }
  if (!isValidSpecialRoomFloorNumber(floorNum)) {
    return;
  }

  const scale = size / TILE_METRICS.size;
  if (
    !Number.isFinite(x * 2) ||
    !Number.isFinite(y * 2) ||
    !Number.isFinite(x * x) ||
    !Number.isFinite(y * y) ||
    !Number.isFinite(size * 2) ||
    !Number.isFinite(size * size) ||
    !Number.isFinite(size * 100) ||
    !Number.isFinite(x + size) ||
    !Number.isFinite(y + size) ||
    !Number.isFinite(x - size) ||
    !Number.isFinite(y - size) ||
    !Number.isFinite((x + size) * 2) ||
    !Number.isFinite((y + size) * 2) ||
    x + size <= x ||
    y + size <= y ||
    x + size * 0.01 <= x ||
    y + size * 0.01 <= y ||
    !Number.isFinite(scale) ||
    !Number.isFinite(scale * 2)
  ) {
    return;
  }

  const floorStyles = SPECIAL_ROOM_INLAY_STYLES[floorNum];
  const grooveW = Math.min(Math.max(0.9, 1.8 * scale), size * 0.06);
  const heavyW = Math.min(Math.max(1.1, 2.2 * scale), size * 0.075);
  const accentW = Math.min(Math.max(0.72, 1.25 * scale), size * 0.045);
  const heavyAccentW = Math.min(Math.max(0.85, 1.55 * scale), size * 0.055);
  const hairW = Math.min(Math.max(0.6, 0.95 * scale), size * 0.038);

  ctx.save();
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    safeResetInlayLineDash(ctx);

    switch (marker) {
      case 'vault':
        drawVaultSurroundingInlay(
          ctx,
          floorStyles.vault,
          relDx,
          relDy,
          x,
          y,
          size,
          grooveW,
          accentW,
          hairW,
        );
        return;
      case 'altar':
        drawAltarSurroundingInlay(
          ctx,
          floorStyles.altar,
          relDx,
          relDy,
          x,
          y,
          size,
          grooveW,
          accentW,
          hairW,
        );
        return;
      case 'sanctuary':
        drawSanctuarySurroundingInlay(
          ctx,
          floorStyles.sanctuary,
          relDx,
          relDy,
          x,
          y,
          size,
          grooveW,
          accentW,
          hairW,
        );
        return;
      case 'relic':
        drawRelicSurroundingInlay(
          ctx,
          floorStyles.relic,
          relDx,
          relDy,
          x,
          y,
          size,
          grooveW,
          accentW,
          hairW,
        );
        return;
      case 'elite':
        drawEliteSurroundingInlay(
          ctx,
          floorStyles.elite,
          relDx,
          relDy,
          x,
          y,
          size,
          heavyW,
          heavyAccentW,
          accentW,
          hairW,
        );
        return;
      case 'boss':
        drawBossSurroundingInlay(
          ctx,
          floorStyles.boss,
          relDx,
          relDy,
          x,
          y,
          size,
          heavyW,
          accentW,
          hairW,
        );
        return;
    }
  } finally {
    ctx.restore();
  }
}
