/**
 * Procedural Eastern-fantasy nocturnal ruin dungeon tiles, architectural depth,
 * lantern illumination, diegetic room seals, fog-of-war, and player token renderer
 * for Nightcodex (夜谱).
 *
 * Pure presentation layer: strictly deterministic visual hashing (no gameplay RNG,
 * no simulation logic, zero external assets).
 */

import { PALETTE, hexToRgb, registerAlphaTableHexes, withAlpha } from './palette';
import {
  TILE_METRICS,
  hashVisualSeed,
  type FogState,
  type RoomMarker,
} from './coords';
import { drawRoomMarker } from './emblems';
import {
  STELE_LIMESTONE_COPING_LIGHT,
  drawSpecialRoomSurroundingInlay,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  getFloorTheme,
  hashGridSeed,
  isFramedSpecialRoomMarker,
  resolveBellVertexTier,
  resolveFloorNumber,
  type CorridorAxis,
  type FloorNumber,
  type FloorThemeSpec,
  type FramedSpecialRoomMarker,
} from './floorThemes';

/** Explored-fog veil opacity for non-walkable wall tiles (lighter than floor veil so wall-vs-floor contrast stays >= 1.34:1). */
export const EXPLORED_WALL_FOG_ALPHA = 0.3;

/** Explored-fog veil opacity for walkable floor tiles (locked at 0.50 to match doorway threshold substrates). */
export const EXPLORED_FLOOR_FOG_ALPHA = 0.5;

/** Minimum tile size (px) required to render floor-coupled special-room seal pedestals on Floors 2–5. */
export const FLOOR_SEAL_PEDESTAL_MIN_TILE_SIZE = 24;

export interface DungeonRenderCell {
  readonly x: number;
  readonly y: number;
  readonly walkable: boolean;
  readonly fog: FogState;
  readonly marker: RoomMarker;
  readonly hasLantern: boolean;
  /**
   * Optional explicit corridor hint (`false` = room/stairs forced to `'none'`,
   * `true` = explicit corridor axis from known cardinal walls or known cardinal corridor neighbors,
   * `undefined` = infer with 8-neighbor + distance-2 cardinal isolated-pillar exclusion).
   */
  readonly isCorridor?: boolean;
  /**
   * Optional unstripped special-room anchor marker for 3×3 architectural framing & 1F hearth glow
   * when `marker` is scrubbed to `'none'` for dynamic Pass A0 sprites (e.g. `'vault'` / `'boss'`).
   */
  readonly framingMarker?: FramedSpecialRoomMarker;
}

export interface PatrolLanternRenderItem {
  readonly x: number;
  readonly y: number;
  readonly lightRadius?: number;
}

export type SteleBrazierRenderState = 'unlit' | 'lit' | 'spent';

export interface SteleBrazierRenderItem {
  readonly x: number;
  readonly y: number;
  readonly state: SteleBrazierRenderState;
  readonly turnsRemaining?: number;
  readonly lightRadius?: number;
}

export interface CorrodeTideRenderState {
  readonly phase: 'calm' | 'warning' | 'surge';
  readonly floodedMask: readonly boolean[];
}

export interface DungeonRenderView {
  readonly floor?: number;
  readonly width: number;
  readonly height: number;
  readonly playerX: number;
  readonly playerY: number;
  readonly cells: readonly DungeonRenderCell[];
  readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
  readonly steleBraziers?: readonly SteleBrazierRenderItem[];
  readonly corrodeTide?: CorrodeTideRenderState;
}

export interface TileRenderInput {
  readonly floor?: number;
  readonly gridX: number;
  readonly gridY: number;
  readonly walkable: boolean;
  readonly fog: FogState;
  readonly marker: RoomMarker;
  readonly hasLantern: boolean;
  /** Optional cardinal corridor orientation used by static viewport rendering across Floors 1–5 (defaults to `'none'`). */
  readonly corridorAxis?: CorridorAxis;
}

type ActiveRoomMarker = Exclude<RoomMarker, 'none'>;

interface MarkerSealStyle {
  readonly ringAccent: string;
  /** Present only on seals that emit a pulsing nocturnal floor aura (`exit`, `boss`). */
  readonly glowColor?: string;
}

interface Anchor2D {
  readonly x: number;
  readonly y: number;
}

interface MutableAnchor2D {
  x: number;
  y: number;
}

interface MutableTileRenderInput {
  floor: FloorNumber;
  gridX: number;
  gridY: number;
  walkable: boolean;
  fog: FogState;
  marker: RoomMarker;
  hasLantern: boolean;
  corridorAxis: CorridorAxis;
}

/** Shared empty dash array to avoid per-frame [] allocations in setLineDash resets. */
const EMPTY_LINE_DASH: number[] = [];

function safeSetLineDash(ctx: CanvasRenderingContext2D, segments: number[]): void {
  try {
    const fn = ctx.setLineDash;
    if (typeof fn === 'function') {
      fn.call(ctx, segments);
    }
  } catch {
    // Degrade cleanly on minimal/strict canvas mocks whose setLineDash getter or method throws.
  }
}

/** Reusable mutable lantern anchor scratch record (consumed synchronously by callers). */
const SCRATCH_LANTERN_ANCHOR: MutableAnchor2D = { x: 0, y: 0 };

/** Reusable mutable room marker emblem options (consumed synchronously by drawRoomMarker). */
const SCRATCH_ROOM_MARKER_OPTS: { lineWidth: number } = { lineWidth: 1.7 };

/** Reusable mutable TileRenderInput scratch record for synchronous single-tile draw passes. */
const SCRATCH_TILE_INPUT: MutableTileRenderInput = {
  floor: 1,
  gridX: 0,
  gridY: 0,
  walkable: false,
  fog: 'hidden',
  marker: 'none',
  hasLantern: false,
  corridorAxis: 'none',
};

/** Reusable mutable TileRenderInput snapshot populated inside drawDungeonTileInternal to prevent TOCTOU multi-reads without clobbering SCRATCH_TILE_INPUT. */
const SCRATCH_NORMALIZED_TILE: MutableTileRenderInput = {
  floor: 1,
  gridX: 0,
  gridY: 0,
  walkable: false,
  fog: 'hidden',
  marker: 'none',
  hasLantern: false,
  corridorAxis: 'none',
};

interface MutableSurroundingRoomInlay {
  marker: FramedSpecialRoomMarker | null;
  relDx: number;
  relDy: number;
}

/** Reusable mutable surrounding special-room inlay scratch record (consumed synchronously in Pass 1). */
const SCRATCH_SURROUNDING_INLAY: MutableSurroundingRoomInlay = {
  marker: null,
  relDx: 0,
  relDy: 0,
};

interface ResolvedPatrolLantern {
  lightRadius: number;
  phaseIndex: number;
  renderX: number;
  renderY: number;
  renderScale: number;
}

/**
 * Compact upper-right (or sconce-mirrored upper-left) hover placement over marked room-seal or player-occupied tiles.
 * Clears standard stone medallion rims (0.3608), pulsing 'boss' outer crest arcs
 * (outerR = 0.4080 + half-stroke at pulse = 1), and the centered player lantern-bearer token
 * while staying strictly inside [0, 1]^2 for tileSize >= 24px.
 */
const PATROL_LANTERN_MARKER_OFFSET_X = 0.885;
const PATROL_LANTERN_MARKER_OFFSET_Y = 0.135;
const PATROL_LANTERN_MARKER_SCALE = 0.29;
const PATROL_LANTERN_HOVER_OUTER_DIST = 0.5;
const PATROL_LANTERN_HOVER_INNER_DIST = 0.15;

/** Reusable scratch pool and active list for 3F visible patrol lanterns (zero per-frame heap allocations). */
const MAX_PATROL_LANTERN_POOL = 64;
const SCRATCH_PATROL_LANTERN_POOL: ResolvedPatrolLantern[] = [];
const SCRATCH_VISIBLE_PATROL_LANTERNS: ResolvedPatrolLantern[] = [];

interface ResolvedSteleBrazier {
  x: number;
  y: number;
  state: SteleBrazierRenderState;
  fog: 'visible' | 'explored';
  lightRadius: number;
  phaseIndex: number;
}

/** Reusable scratch pool and active lists for 2F stele mist-braziers (zero per-frame heap allocations). */
const MAX_STELE_BRAZIER_POOL = 64;
const SCRATCH_STELE_BRAZIER_POOL: ResolvedSteleBrazier[] = [];
const SCRATCH_RENDER_STELE_BRAZIERS: ResolvedSteleBrazier[] = [];
const SCRATCH_LIT_BRAZIER_LIGHTS: ResolvedSteleBrazier[] = [];
/** Reusable flat numeric scratch storage for Pass 2c patrol-lantern & stele-brazier clip-rect filtering and horizontal run-merging (`[cellY, cellX, rx, ry]`). */
const SCRATCH_BEACON_CLIP_CELLS: number[] = [];

/** Shared empty cell list fallback when callers pass nullish cells. */
const EMPTY_RENDER_CELLS: readonly DungeonRenderCell[] = Object.freeze([]);

/** Private module-scoped brand symbol so external callers can never spoof internal PackedCellLookup views. */
const PACKED_CELL_LOOKUP_BRAND: unique symbol = Symbol('PackedCellLookup');

/** Tagged numeric-packed coordinate lookup for irregular (!hasValidGrid) dungeon views (zero steady-state string keys). */
interface PackedCellLookup {
  readonly [PACKED_CELL_LOOKUP_BRAND]: true;
  readonly packed: Map<number | string, DungeonRenderCell>;
}

type AnyCellLookup = ReadonlyMap<string, DungeonRenderCell> | PackedCellLookup;

/** Reusable scratch list of currently visible walkable tiles flooded by 4F corrosive tide. */
const SCRATCH_FLOODED_VISIBLE_CELLS: DungeonRenderCell[] = [];
/** Reusable scratch list of mapped explored walkable tiles flooded by 4F corrosive tide. */
const SCRATCH_FLOODED_EXPLORED_CELLS: DungeonRenderCell[] = [];
/** Parallel reusable scratch bitmask of active doorway threshold sill edges per flooded visible tile. */
const SCRATCH_FLOODED_DOORWAY_MASKS: number[] = [];
/** Parallel reusable scratch bitmask per flooded visible tile: bits 0..3 = orthogonal visible-flooded neighbors (DOORWAY_EDGE_*), bits 4..7 = concave inner corners (CORRODE_CONCAVE_CORNER_*). */
const SCRATCH_FLOODED_CONNECTED_MASKS: number[] = [];
/** Parallel reusable scratch bitmask of active doorway threshold sill edges per flooded explored tile. */
const SCRATCH_FLOODED_EXPLORED_DOORWAY_MASKS: number[] = [];
/** Reusable zero-allocation scratch index list for marked doorway tiles needing corner wedge fallback. */
const SCRATCH_CORRODE_FALLBACK_INDICES: number[] = [];
/** Reusable fallback cell lookup for degenerate non-grid views during 4F corrosive tide rendering. */
const SCRATCH_CORRODE_CELL_LOOKUP = new Map<number | string, DungeonRenderCell>();
const SCRATCH_CORRODE_CELL_LOOKUP_VIEW: PackedCellLookup = {
  [PACKED_CELL_LOOKUP_BRAND]: true,
  packed: SCRATCH_CORRODE_CELL_LOOKUP,
};
/** Reusable last-wins coordinate dedup map for standalone drawCorrodeTideOverlay calls. */
const SCRATCH_STANDALONE_TIDE_CELLS = new Map<number | string, DungeonRenderCell>();
const SCRATCH_STANDALONE_TIDE_CELLS_VIEW: PackedCellLookup = {
  [PACKED_CELL_LOOKUP_BRAND]: true,
  packed: SCRATCH_STANDALONE_TIDE_CELLS,
};
/**
 * Reusable zero-alloc last-wins coordinate lookup for 2F/5F `allCells` apron scans and
 * `cellLookup.values()` fallback recovery ([WORLD-AUD-29.1]); always cleared in `finally`.
 */
const SCRATCH_APRON_ALL_CELLS_LOOKUP = new Map<number | string, DungeonRenderCell>();
/**
 * Reusable zero-alloc last-wins coordinate dedup scratch for standalone overlays
 * (`drawCourtyardHearthGlowOverlay`, `drawCourtyardLanternMotesOverlay`,
 * `drawSteleCloisterMistDriftOverlay`, `drawSealCourtAmbientOverlay`, and
 * `drawBellGalleryResonanceOverlay`); always cleared in `finally` and `releaseTileFloorCache()`
 * so zero cell references are retained across frames.
 */
const SCRATCH_COURTYARD_DEDUP_MAP = new Map<number | string, number>();
const SCRATCH_COURTYARD_DEDUP_SLOTS: (DungeonRenderCell | null)[] = [];
const SCRATCH_COURTYARD_DEDUP_CELLS: DungeonRenderCell[] = [];
const SCRATCH_COURTYARD_DEDUP_XY: number[] = [];
const SCRATCH_COURTYARD_LANTERN_DEDUP_MAP = new Map<number | string, DungeonRenderCell | null>();
const SCRATCH_COURTYARD_DEDUP_LANTERNS: DungeonRenderCell[] = [];

function normalizeFogState(rawFog: unknown): FogState {
  return rawFog === 'visible' ? 'visible' : rawFog === 'explored' ? 'explored' : 'hidden';
}

function isRevealedFog(fog: unknown): fog is 'visible' | 'explored' {
  return fog === 'visible' || fog === 'explored';
}

/** Reusable scratch indices of changed cells during incremental static cache patching. */
const SCRATCH_CHANGED_INDICES: number[] = [];
/** Reusable scratch pixel coordinates (x0, y0, x1, y1, ...) of dirty clip tiles during incremental patching. */
const SCRATCH_DIRTY_CLIP_XY: number[] = [];

/** Shared flat stride per filtered & sorted clip tile across 1F/2F/3F ambient overlays: [cellY, cellX, rx, ry]. */
const FLAT_CLIP_CELL_STRIDE = 4;

/** Maximum simultaneous 2F stele-cloister mist-drift emitters per frame. */
const MAX_STELE_MIST_EMITTERS = 8;
/** Minimum squared grid distance between Loop 4 spatially spread mist emitters so distant rooms & corridors share mist coverage. */
const STELE_MIST_SPREAD_MIN_DIST_SQ = 13;
/** Flat stride per stashed Loop 4 backfill candidate in SCRATCH_STELE_MIST_CLIP_CELLS: [cx, cy, seedFrac, gx, gy]. */
const STELE_MIST_STASH_STRIDE = 5;
/** Flat stride per emitter in SCRATCH_STELE_MIST_EMITTERS: [cx, cy, seedFrac, peakMidAlpha, peakFilamentAlpha, gx, gy]. */
const STELE_MIST_EMITTER_STRIDE = 7;
/** Reusable flat numeric scratch storage for 2F silver-jade mist emitters (zero per-frame heap allocations). */
const SCRATCH_STELE_MIST_EMITTERS: number[] = [];
/** Flat stride per precomputed wisp in SCRATCH_STELE_MIST_WISPS: [wx, wy, rx, ry, waveY, midAlpha, filamentAlpha]. */
const STELE_MIST_WISP_STRIDE = 7;
/** Reusable flat numeric scratch storage for precomputed active 2F mist ribbons (zero per-frame heap allocations). */
const SCRATCH_STELE_MIST_WISPS: number[] = [];
/** Reusable flat numeric scratch storage for 2F stele-mist clip-rect filtering & horizontal run-merging. */
const SCRATCH_STELE_MIST_CLIP_CELLS: number[] = [];

/** Maximum simultaneous 3F seal-court ambient emitters per frame. */
const MAX_SEAL_COURT_EMITTERS = 8;
/** Maximum patrol-lantern cardinal neighbor emitters claimed in Loop 1 before reserving far-hall plinth slots. */
const MAX_SEAL_COURT_PATROL_EMITTERS = 4;
/** Pre-plinth focal/player budget when patrol lanterns are active so distant unlit bronze plinths always reserve >= 2 slots. */
const MAX_SEAL_COURT_PRE_PLINTH_EMITTERS = 6;
/** Flat stride per emitter in SCRATCH_SEAL_COURT_EMITTERS: [cx, cy, seedFrac, peakRuneAlpha, peakEmberAlpha, gx, gy]. */
const SEAL_COURT_EMITTER_STRIDE = 7;
/** Reusable flat numeric scratch storage for 3F seal-court emitters (zero per-frame heap allocations). */
const SCRATCH_SEAL_COURT_EMITTERS: number[] = [];
/** Flat stride per precomputed chamfered verdigris rune in SCRATCH_SEAL_COURT_RUNES: [cx, cy, halfExtent, runeAlpha]. */
const SEAL_COURT_RUNE_STRIDE = 4;
/** Reusable flat numeric scratch storage for Pass A 3F verdigris seal contours (zero per-frame heap allocations). */
const SCRATCH_SEAL_COURT_RUNES: number[] = [];
/** Flat stride per precomputed incense ember in SCRATCH_SEAL_COURT_EMBERS: [ex, ey, drx, dry, emberAlpha]. */
const SEAL_COURT_EMBER_STRIDE = 5;
/** Reusable flat numeric scratch storage for Pass B 3F antique-gold diamond incense embers (zero per-frame heap allocations). */
const SCRATCH_SEAL_COURT_EMBERS: number[] = [];
/** Reusable flat numeric scratch storage for 3F seal-court clip-rect filtering & horizontal run-merging. */
const SCRATCH_SEAL_COURT_CLIP_CELLS: number[] = [];
/** Flat stride per confirmed-visible walkable 3F patrol lantern in SCRATCH_SEAL_COURT_VISIBLE_LANTERNS: [lgx, lgy, effectiveLightR, lightX, lightY, hoverFlags]. */
const SEAL_COURT_VISIBLE_LANTERN_STRIDE = 6;
/** Reusable flat numeric scratch storage for confirmed-visible walkable 3F patrol lanterns (prevents fog-of-war leaks). */
const SCRATCH_SEAL_COURT_VISIBLE_LANTERNS: number[] = [];
/** Flat stride per cached cardinal patrol neighbor slot in SCRATCH_SEAL_COURT_PATROL_NEIGHBORS: [cellX, cellY, gx, gy] (4 directional slots W,E,N,S per visible lantern). */
const SEAL_COURT_PATROL_NEIGHBOR_STRIDE = 4;
/** Reusable flat numeric scratch storage for single-pass pre-collected cardinal flank neighbors of visible 3F patrol lanterns. */
const SCRATCH_SEAL_COURT_PATROL_NEIGHBORS: number[] = [];
/** Maximum player warm lantern light pool radius in tiles (`drawLightPoolsForClip`: `TILE_METRICS.lanternRadiusTiles * 1.04`). */
const PLAYER_LANTERN_LIGHT_RADIUS_TILES = TILE_METRICS.lanternRadiusTiles * 1.04;
const PLAYER_LANTERN_LIGHT_RADIUS_SQ =
  PLAYER_LANTERN_LIGHT_RADIUS_TILES * PLAYER_LANTERN_LIGHT_RADIUS_TILES;

const SEAL_COURT_PERIOD_SEC = 4.8;
const SEAL_COURT_EMBERS_PER_EMITTER = 2;
/**
 * High-alpha deep oxidized bronze-verdigris (`#002730`, L = 0.01664, H = 191.3°) for 3F Pass A
 * seal contours & corner tenons ([WORLD-VIS-3F-DEEP-VERDIGRIS / QA-Vis-3FSealAmbientTooDim]):
 * uses subtractive red attenuation (70–90% peak alpha, R = 0) to survive Pass 3 warm player
 * lantern pools (`G - R >= +15` at `lit14`, `>= +12.5` at `lit18`, `H ∈ [125°, 174°]` across
 * focal/player/ambient tiers) and lift dark-corridor `floorBase` separation (`G - R >= +24.6`,
 * `maxD >= 28`, CIELAB DeltaE 15.47–18.78 — ambient `15.47`, player `17.17`, focal `18.78`)
 * while strictly lowering worst-case 6-surface Pass A+B luminance (`0.02051` peak / `0.02171`
 * trough `<= 0.024`; Pass A alone worst-case `0.01794` at ambient trough `0.392`) and raising
 * 19-token contrast (`>= 4.52:1`, Normal + P/D/T).
 */
export const SEAL_COURT_VERDIGRIS_PATINA = '#002730';
/**
 * Decoupled Pass A (deep oxidized verdigris seal contour) and Pass B (ceremonial gold incense ember)
 * peak alphas calibrated over all 6 3F surfaces — floorWash (#251911, L=0.01129), floorBase
 * (#180F08, L=0.00553), recessed plinth wells (#120C08, L=0.00409), plinth bevels (L=0.01315),
 * plinth bronze clasps (L=0.01917), and plinth Variant A inner bronze cores (L=0.02100) — with
 * SEAL_COURT_VERDIGRIS_PATINA (#002730) + FLOOR_THEMES[3].palette.accentBright (#E2A44F) + 3F
 * vignette (abyssBg #0E0906): Pass A+B worst-case L = 0.02051 peak / 0.02171 trough <= 0.024
 * (Pass A alone worst-case L = 0.01794 at ambient trough 0.392; overall L = 0.02392 <= 0.024,
 * strictly below 3F wallCap L=0.0428) and worst-case 19-token contrast >= 4.52:1 (Normal + Machado P/D/T).
 */
const SEAL_COURT_FOCAL_RUNE_PEAK_ALPHA = 0.9;
const SEAL_COURT_PLAYER_RUNE_PEAK_ALPHA = 0.8;
const SEAL_COURT_AMBIENT_RUNE_PEAK_ALPHA = 0.7;
const SEAL_COURT_FOCAL_EMBER_PEAK_ALPHA = 0.0365;
const SEAL_COURT_PLAYER_EMBER_PEAK_ALPHA = 0.0295;
const SEAL_COURT_AMBIENT_EMBER_PEAK_ALPHA = 0.022;
const PHASE_SEED_SEAL_COURT_AMBIENT_STR = 'seal_court_amb:f3:';
const PHASE_SEED_SEAL_COURT_AMBIENT = hashVisualSeed(PHASE_SEED_SEAL_COURT_AMBIENT_STR);
const PHASE_SEED_SEAL_COURT_PLINTH_STR = 'floor:f3:plinth:';
const PHASE_SEED_SEAL_COURT_PLINTH = hashVisualSeed(PHASE_SEED_SEAL_COURT_PLINTH_STR);
/** Precomputed per-ember phase staggering and outer horizontal lane fractions clearing plinth ±0.062*ts inner core. */
const SEAL_COURT_EMBER_PHASE_OFFSETS: readonly number[] = Object.freeze([0.12, 0.62]);
const SEAL_COURT_EMBER_LANE_X_FRAC: readonly number[] = Object.freeze([-0.28, 0.28]);

const STELE_MIST_PERIOD_SEC = 5.4;
const STELE_MIST_WISPS_PER_EMITTER = 2;
/**
 * High-chroma glacial silver-jade mist ribbon pigment (`#0066E0`, zero-red cool moonlight-jade)
 * and luminous frost-celadon core filament pigment (`#34CCF6`) for 2F「残碑回廊」([WORLD-VIS-2F-MIST-POP]).
 * Eliminating warm red in the mist body unlocks ~3.1x higher 1x chromatic pop (dMax >= 12.5 on floorWash,
 * >= 13.4 on floorBase; CIELAB DeltaE >= 6.34; S >= 43%) while keeping worst-case 3-layer stacks
 * (mist ribbon + core filament + unlit brazier halo <= 0.024 + 2F vignette stops 0.035 / 0.12)
 * strictly L <= 0.02140 <= 0.024 (< 0.50 * L(wallCap)) and all 19 foreground tokens >= 4.515:1
 * across Normal + Machado 2009 Protanopia / Deuteranopia / Tritanopia.
 */
export const STELE_MIST_RIBBON_PIGMENT = '#0066E0';
export const STELE_MIST_FILAMENT_PIGMENT = '#34CCF6';
/**
 * Decoupled Pass A (glacial silver-jade ribbon) and Pass B (frost-celadon spine filament) peak alphas
 * co-budgeted across all 2F surfaces, unlit brazier outer halo (<= 0.024), and 2F vignette stops ([WORLD-AUD-16.1]).
 */
const STELE_MIST_FOCAL_MID_PEAK_ALPHA = 0.065;
const STELE_MIST_PLAYER_MID_PEAK_ALPHA = 0.061;
const STELE_MIST_AMBIENT_MID_PEAK_ALPHA = 0.057;
const STELE_MIST_FOCAL_FILAMENT_PEAK_ALPHA = 0.016;
const STELE_MIST_PLAYER_FILAMENT_PEAK_ALPHA = 0.015;
const STELE_MIST_AMBIENT_FILAMENT_PEAK_ALPHA = 0.014;
const PHASE_SEED_STELE_MIST_STR = 'stele_mist:f2:';
const PHASE_SEED_STELE_MIST = hashVisualSeed(PHASE_SEED_STELE_MIST_STR);

/** Precomputed per-wisp phase staggering and vertical lane separation fractions so twin ribbons glide cleanly without overlapping. */
const STELE_MIST_PHASE_OFFSETS: readonly number[] = Object.freeze([0, 0.5]);
const STELE_MIST_LANE_Y_FRAC: readonly number[] = Object.freeze([-0.22, 0.22]);

/** Maximum simultaneous 5F bell-gallery acoustic standing-wave emitters per frame. */
const MAX_BELL_RESONANCE_EMITTERS = 6;
/** Flat stride per emitter in SCRATCH_BELL_RESONANCE_XY: [cx, cy, phaseOffset, peakAlpha, gx, gy]. */
const BELL_RESONANCE_STRIDE = 6;
/** Reusable flat numeric scratch storage for 5F acoustic standing-wave emitters (zero per-frame heap allocations). */
const SCRATCH_BELL_RESONANCE_XY: number[] = [];
/** Flat stride per precomputed active wave in SCRATCH_BELL_RESONANCE_WAVES: [cx, cy, r, waveAlpha, echoR, echoAlpha]. */
const BELL_RESONANCE_WAVE_STRIDE = 6;
/** Reusable flat numeric scratch storage for precomputed active 5F standing-wave pulses (zero per-frame heap allocations). */
const SCRATCH_BELL_RESONANCE_WAVES: number[] = [];
/** Reusable flat numeric scratch storage for 5F bell-resonance clip-rect filtering & horizontal run-merging. */
const SCRATCH_BELL_RESONANCE_CLIP_CELLS: number[] = [];

const BELL_RESONANCE_PERIOD_SEC = 3.6;
/** Calibrated over 5F floorWash (#20172D) with accentBright (#8CB4EC) so blended luminance stays <= 0.032 and all foreground tokens clear >= 4.5:1 WCAG AA. */
const BELL_RESONANCE_FOCAL_PEAK_ALPHA = 0.15;
const BELL_RESONANCE_PLAYER_PEAK_ALPHA = 0.11;
const BELL_RESONANCE_HARMONIC_RATIO = 0.78;
const BELL_RESONANCE_HARMONIC_ALPHA_SCALE = 0.55;
const PHASE_SEED_BELL_RESONANCE_STR = 'bell_res:f5:';
const PHASE_SEED_BELL_RESONANCE = hashVisualSeed(PHASE_SEED_BELL_RESONANCE_STR);

/** Precomputed 4 symmetric cardinal quarter-arcs for 5F primary acoustic standing-wave rings. */
const BELL_PRIMARY_ARC_HALF = Math.PI * 0.175;
const BELL_PRIMARY_ARC_START: readonly number[] = Object.freeze(
  Array.from({ length: 4 }, (_, q) => q * (Math.PI * 0.5) - BELL_PRIMARY_ARC_HALF),
);
const BELL_PRIMARY_ARC_END: readonly number[] = Object.freeze(
  Array.from({ length: 4 }, (_, q) => q * (Math.PI * 0.5) + BELL_PRIMARY_ARC_HALF),
);
const BELL_PRIMARY_ARC_COS: readonly number[] = Object.freeze(
  BELL_PRIMARY_ARC_START.map((a) => Math.cos(a)),
);
const BELL_PRIMARY_ARC_SIN: readonly number[] = Object.freeze(
  BELL_PRIMARY_ARC_START.map((a) => Math.sin(a)),
);

/** Precomputed 4 symmetric diagonal quarter-arcs for 5F secondary harmonic echo rings (0.78 * r). */
const BELL_HARMONIC_ARC_HALF = Math.PI * 0.14;
const BELL_HARMONIC_ARC_START: readonly number[] = Object.freeze(
  Array.from({ length: 4 }, (_, q) => q * (Math.PI * 0.5) + Math.PI * 0.25 - BELL_HARMONIC_ARC_HALF),
);
const BELL_HARMONIC_ARC_END: readonly number[] = Object.freeze(
  Array.from({ length: 4 }, (_, q) => q * (Math.PI * 0.5) + Math.PI * 0.25 + BELL_HARMONIC_ARC_HALF),
);
const BELL_HARMONIC_ARC_COS: readonly number[] = Object.freeze(
  BELL_HARMONIC_ARC_START.map((a) => Math.cos(a)),
);
const BELL_HARMONIC_ARC_SIN: readonly number[] = Object.freeze(
  BELL_HARMONIC_ARC_START.map((a) => Math.sin(a)),
);

/** Maximum simultaneous 1F courtyard lantern-mote emitters per frame. */
const MAX_COURTYARD_MOTE_EMITTERS = 8;
/** Pre-ambient focal/sconce/player budget so genuinely unlit far-courtyard plinths always reserve >= 2 slots. */
const MAX_COURTYARD_PRE_AMBIENT_EMITTERS = 6;
/** Flat stride per emitter in SCRATCH_COURTYARD_MOTE_XY: [cx, cy, seedFrac, peakAlpha, gx, gy]. */
const COURTYARD_MOTE_STRIDE = 6;
/** Reusable flat numeric scratch storage for 1F warm lantern-mote emitters (zero per-frame heap allocations). */
const SCRATCH_COURTYARD_MOTE_XY: number[] = [];
/** Reusable flat numeric scratch storage for up to 2 overflow focal/sconce/player emitters backfilled when < 2 far dark plinths exist. */
const SCRATCH_COURTYARD_OVERFLOW_FOCAL: number[] = [];
/** Reusable flat numeric scratch storage for near/lit sparse courtyard plinth candidates backfilled after overflow focal emitters. */
const SCRATCH_COURTYARD_NEAR_PLINTHS: number[] = [];
/** Flat stride per visible 1F warm light source in SCRATCH_COURTYARD_LIGHT_SOURCES: [lx, ly, radiusTiles]. */
const COURTYARD_LIGHT_SOURCE_STRIDE = 3;
/** Reusable flat numeric scratch storage for visible 1F lantern & wall-sconce warm light pools (zero per-frame heap allocations). */
const SCRATCH_COURTYARD_LIGHT_SOURCES: number[] = [];
/** Flat stride per precomputed courtyard mote in SCRATCH_COURTYARD_MOTE_DRAWS: [mx, my, haloAlpha, coreAlpha]. */
const COURTYARD_MOTE_DRAW_STRIDE = 4;
/** Reusable flat numeric scratch storage for precomputed 1F courtyard mote draws (zero per-frame heap allocations). */
const SCRATCH_COURTYARD_MOTE_DRAWS: number[] = [];
/** Reusable flat numeric scratch storage for 1F courtyard clip-rect filtering & horizontal run-merging. */
const SCRATCH_COURTYARD_MOTE_CLIP_CELLS: number[] = [];

const COURTYARD_MOTE_PERIOD_SEC = 4.2;
const COURTYARD_MOTE_COUNT_PER_EMITTER = 3;
/**
 * Calibrated over 1F floorWash (PALETTE.bgPanel #192238) with lanternCorePrimary (PALETTE.amberPrimary #E2A44F)
 * so halo blended luminance stays <= 0.032 and all foreground HUD/creature/marker tokens clear >= 4.5:1 WCAG AA.
 */
const COURTYARD_MOTE_FOCAL_HALO_PEAK_ALPHA = 0.115;
const COURTYARD_MOTE_PLAYER_HALO_PEAK_ALPHA = 0.088;
/**
 * Calibrated over solid 1F floorWash (PALETTE.bgPanel #192238) + lanternCorePrimary (#E2A44F)
 * so peak ambient halo luminance stays L = 0.02182 (<= 0.022 <= 0.032) and all foreground
 * tokens (including foeOchre) clear >= 4.50:1 (4.505:1 rounded) WCAG 2.1 AA across Normal + Machado P/D/T,
 * while crisp inner ember cores peak at 0.048 * 3.2 = 0.1536.
 */
const COURTYARD_MOTE_AMBIENT_HALO_PEAK_ALPHA = 0.048;
/** Crisp micro-ember inner core scale (peak 0.368 focal, 0.2816 player, 0.1536 ambient). */
const COURTYARD_MOTE_CORE_ALPHA_SCALE = 3.2;
const PHASE_SEED_COURTYARD_MOTE_STR = 'courtyard_mote:f1:';
const PHASE_SEED_COURTYARD_MOTE = hashVisualSeed(PHASE_SEED_COURTYARD_MOTE_STR);
const PHASE_SEED_COURTYARD_PLINTH_STR = 'floor:f1:plinth:';
const PHASE_SEED_COURTYARD_PLINTH = hashVisualSeed(PHASE_SEED_COURTYARD_PLINTH_STR);

/**
 * 1F「残灯外庭」Pass 2a-courtyard subtractive warm amber hearth wash
 * (`#301600`, raw L = 0.01202 < L(floorWash) = 0.01636, B = 0).
 */
export const COURTYARD_HEARTH_AMBER_WASH = '#301600';
/**
 * 1F「残灯外庭」Pass 2a-courtyard warm bronze-fillet octagonal stone-lantern ring
 * (`#381900`, raw L = 0.01536).
 */
export const COURTYARD_HEARTH_BRONZE_FILLET = '#381900';

/** Maximum simultaneous 1F courtyard hearth-glow emitters per frame. */
const MAX_COURTYARD_HEARTH_EMITTERS = 16;
/** Pre-ambient focal/sconce/player budget so room-wide plinth anchors always reserve >= 6 slots. */
const MAX_COURTYARD_HEARTH_PRE_AMBIENT = 10;
/** Flat stride per emitter in SCRATCH_COURTYARD_HEARTH_EMITTERS / OVERFLOW: [gx, gy, tier] (0=focal/sconce, 1=player, 2=ambient plinth). */
const COURTYARD_HEARTH_EMITTER_STRIDE = 3;
/** Flat stride per precomputed hearth draw in SCRATCH_COURTYARD_HEARTH_DRAWS: [cx, cy, alphaA, alphaB]. */
const COURTYARD_HEARTH_DRAW_STRIDE = 4;
/** Reusable flat numeric scratch buffers for 1F Pass 2a-courtyard hearth glow (zero per-frame heap allocations). */
const SCRATCH_COURTYARD_HEARTH_EMITTERS: number[] = [];
const SCRATCH_COURTYARD_HEARTH_OVERFLOW: number[] = [];
const SCRATCH_COURTYARD_HEARTH_DRAWS: number[] = [];
const SCRATCH_COURTYARD_HEARTH_CLIP_CELLS: number[] = [];

const COURTYARD_HEARTH_PERIOD_SEC = 4.6;
const COURTYARD_HEARTH_TWO_PI_OVER_PERIOD = (Math.PI * 2) / COURTYARD_HEARTH_PERIOD_SEC;
const COURTYARD_HEARTH_FOCAL_PEAK_A = 0.8;
const COURTYARD_HEARTH_PLAYER_PEAK_A = 0.7;
const COURTYARD_HEARTH_AMBIENT_PEAK_A = 0.62;
const COURTYARD_HEARTH_FOCAL_PEAK_B = 0.86;
const COURTYARD_HEARTH_PLAYER_PEAK_B = 0.76;
const COURTYARD_HEARTH_AMBIENT_PEAK_B = 0.68;
const PHASE_SEED_COURTYARD_HEARTH_STR = 'courtyard_hearth:f1:';
const PHASE_SEED_COURTYARD_HEARTH = hashVisualSeed(PHASE_SEED_COURTYARD_HEARTH_STR);

/**
 * 5F「幽鸣钟廊」Pass 2a-bell subtractive deep amethyst acoustic nodal pool
 * (`#29004D`, H = 271.9°, G = 0, raw L = 0.01007 < L(5F floorWash) = 0.01109).
 */
export const BELL_NODAL_AMETHYST_POOL = '#29004D';
/**
 * 5F「幽鸣钟廊」Pass 2a-bell chime-violet octagonal bezel & nodal tuning filigree
 * (`#330060`, H = 271.9°, G = 0, raw L = 0.01548 <= 0.022).
 */
export const BELL_NODAL_CHIME_FILIGREE = '#330060';

registerAlphaTableHexes([BELL_NODAL_AMETHYST_POOL, BELL_NODAL_CHIME_FILIGREE]);

/** Maximum simultaneous 5F acoustic nodal pulse emitters per frame. */
const MAX_BELL_NODAL_EMITTERS = 28;
/** Pre-ambient focal/sconce/player budget so room & corridor ambient anchors always reserve >= 18 slots. */
const MAX_BELL_NODAL_PRE_AMBIENT = 10;
/** Flat stride per snapshotted cell in SCRATCH_BELL_NODAL_CELLS: [gx, gy, cellX, cellY, flags, effCode, hasBakedStaticSeal]. */
const BELL_NODAL_CELL_STRIDE = 7;
/** Flat stride per emitter in SCRATCH_BELL_NODAL_EMITTERS / OVERFLOW: [gx, gy, cellX, cellY, tier, hasBakedStaticSeal]. */
const BELL_NODAL_EMITTER_STRIDE = 6;
/** Flat stride per precomputed draw in SCRATCH_BELL_NODAL_DRAWS: [cx, cy, alphaA, alphaB, hasBakedStaticSeal]. */
const BELL_NODAL_DRAW_STRIDE = 5;
/** Flat stride per deduped standalone wall sconce in temporary SCRATCH_BELL_NODAL_CLIP_CELLS: [gx, gy, isValid]. */
const BELL_NODAL_SCONCE_STRIDE = 3;

const BELL_NODAL_FLAG_VISIBLE_WALKABLE = 1;
const BELL_NODAL_FLAG_LANTERN = 2;

const BELL_NODAL_EFF_NONE = 0;
const BELL_NODAL_EFF_FOCAL = 1;
const BELL_NODAL_EFF_BOSS = 2;
const BELL_NODAL_EFF_OTHER_MARKER = 3;

/** Reusable flat numeric & standalone-dedup scratch buffers for 5F Pass 2a-bell acoustic nodal pulse. */
const SCRATCH_BELL_NODAL_CELLS: number[] = [];
const SCRATCH_BELL_NODAL_DEDUP_INDEX = new Map<number | string, number>();
const SCRATCH_BELL_NODAL_EMITTERS: number[] = [];
const SCRATCH_BELL_NODAL_OVERFLOW: number[] = [];
const SCRATCH_BELL_NODAL_DRAWS: number[] = [];
const SCRATCH_BELL_NODAL_CLIP_CELLS: number[] = [];

const BELL_NODAL_PERIOD_SEC = 4.2;
const BELL_NODAL_TWO_PI_OVER_PERIOD = (Math.PI * 2) / BELL_NODAL_PERIOD_SEC;
const BELL_NODAL_FOCAL_PEAK_A = 0.76;
const BELL_NODAL_PLAYER_PEAK_A = 0.68;
const BELL_NODAL_AMBIENT_PEAK_A = 0.62;
const BELL_NODAL_FOCAL_PEAK_B = 0.84;
const BELL_NODAL_PLAYER_PEAK_B = 0.76;
const BELL_NODAL_AMBIENT_PEAK_B = 0.7;
const PHASE_SEED_BELL_NODAL_STR = 'bell_nodal:f5:';
const PHASE_SEED_BELL_NODAL = hashVisualSeed(PHASE_SEED_BELL_NODAL_STR);

/**
 * 3F「镇碑古庭」Pass 2a-seal-cadence subtractive warm-bronze seal plinth well
 * (`#2B1603`, raw L = 0.01094 < L(3F floorWash) = 0.01129, H = 28.5°, 0% verdigris).
 */
export const SEAL_COURT_CADENCE_WELL = '#2B1603';
/**
 * 3F「镇碑古庭」Pass 2a-seal-cadence warm-bronze outer bezel & inner stamp-corner fillet
 * (`#351B03`, raw L = 0.01547 <= 0.022, H = 29.1°, 0% verdigris).
 */
export const SEAL_COURT_CADENCE_FILLET = '#351B03';

export interface SealCourtInlayPigment {
  readonly apron: string;
  readonly rail: string;
}

/**
 * 3F「镇碑古庭」Pass 2a-seal-cadence 3x3 special-room framing apron & rail pigments
 * (all 6 framed special rooms, 0% verdigris, L <= 0.022, CR >= 4.5:1 across N/P/D/T).
 */
export const SEAL_COURT_INLAY_PIGMENTS: Readonly<
  Record<FramedSpecialRoomMarker, SealCourtInlayPigment>
> = Object.freeze({
  sanctuary: Object.freeze({ apron: '#04223C', rail: '#032346' }),
  vault: Object.freeze({ apron: '#401802', rail: '#431901' }),
  altar: Object.freeze({ apron: '#390B4E', rail: '#400E56' }),
  relic: Object.freeze({ apron: '#181A45', rail: '#1B1E4E' }),
  elite: Object.freeze({ apron: '#461304', rail: '#4A1403' }),
  boss: Object.freeze({ apron: '#4B0B08', rail: '#500C08' }),
});

registerAlphaTableHexes([
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron,
  SEAL_COURT_INLAY_PIGMENTS.sanctuary.rail,
  SEAL_COURT_INLAY_PIGMENTS.vault.apron,
  SEAL_COURT_INLAY_PIGMENTS.vault.rail,
  SEAL_COURT_INLAY_PIGMENTS.altar.apron,
  SEAL_COURT_INLAY_PIGMENTS.altar.rail,
  SEAL_COURT_INLAY_PIGMENTS.relic.apron,
  SEAL_COURT_INLAY_PIGMENTS.relic.rail,
  SEAL_COURT_INLAY_PIGMENTS.elite.apron,
  SEAL_COURT_INLAY_PIGMENTS.elite.rail,
  SEAL_COURT_INLAY_PIGMENTS.boss.apron,
  SEAL_COURT_INLAY_PIGMENTS.boss.rail,
]);

/** Maximum simultaneous 3F bronze seal-grid cadence emitters per frame (Sub-Pass 1). */
const MAX_SEAL_COURT_CADENCE_EMITTERS = 32;
/** Pre-ambient focal/sconce/player budget so Tier-2 ambient anchors reserve >= 24 slots. */
const MAX_SEAL_COURT_CADENCE_PRE_AMBIENT = 8;
/** Maximum simultaneous 3F 3x3 special-room framing inlay tiles per frame (Sub-Pass 2). */
const MAX_SEAL_COURT_INLAY_TILES = 48;

/** Flat stride per snapshotted cell in SCRATCH_SEAL_CADENCE_CELLS: [gx, gy, cellX, cellY, flags, effCode, framingCode]. */
const SEAL_CADENCE_CELL_STRIDE = 7;
/** Flat stride per Sub-Pass 2 inlay draw in SCRATCH_SEAL_CADENCE_INLAYS: [rx, ry, markerCode, relDx, relDy, apronAlpha, railAlpha]. */
const SEAL_CADENCE_INLAY_STRIDE = 7;
/** Flat stride per Sub-Pass 1 emitter in SCRATCH_SEAL_CADENCE_EMITTERS / OVERFLOW: [gx, gy, cellX, cellY, tier, hasSeal]. */
const SEAL_CADENCE_EMITTER_STRIDE = 6;
/** Flat stride per Sub-Pass 1 precomputed draw in SCRATCH_SEAL_CADENCE_DRAWS: [cx, cy, alphaA, alphaB, hasSeal]. */
const SEAL_CADENCE_DRAW_STRIDE = 5;
/** Flat stride per deduped standalone wall sconce in temporary SCRATCH_SEAL_CADENCE_CLIP_CELLS: [gx, gy, isValid]. */
const SEAL_CADENCE_SCONCE_STRIDE = 3;
/** Flat stride per confirmed-visible walkable patrol lantern center: [lgx, lgy]. */
const SEAL_CADENCE_PATROL_STRIDE = 2;

const SEAL_CADENCE_FLAG_VISIBLE_WALKABLE = 1;
const SEAL_CADENCE_FLAG_LANTERN = 2;
const SEAL_CADENCE_FLAG_HAS_SEAL = 4;
const SEAL_CADENCE_FLAG_INLAY_ELIGIBLE = 8;
const SEAL_CADENCE_FLAG_INLAY_CLAIMED = 16;
const SEAL_CADENCE_FLAG_CORRIDOR_FALSE = 32;
const SEAL_CADENCE_FLAG_REVEALED_WALKABLE = 64;
const SEAL_CADENCE_FLAG_KNOWN_WALL = 128;
const SEAL_CADENCE_FLAG_PRESENT_NON_WALL = 256;

const SEAL_CADENCE_NB_FRAMING_MASK = 7;
const SEAL_CADENCE_NB_REVEALED_WALKABLE = 8;
const SEAL_CADENCE_NB_KNOWN_WALL = 16;
const SEAL_CADENCE_NB_PRESENT_NON_WALL = 32;
const SEAL_CADENCE_NB_VISIBLE_WALKABLE = 64;

const SEAL_CADENCE_EFF_NONE = 0;
const SEAL_CADENCE_EFF_FOCAL = 1;
const SEAL_CADENCE_EFF_EXCLUDED = 2;
const SEAL_CADENCE_EFF_OTHER = 3;

const SEAL_CADENCE_INLAY_CODE_NONE = 0;
const SEAL_CADENCE_INLAY_CODE_RELIC = 1;
const SEAL_CADENCE_INLAY_CODE_SANCTUARY = 2;
const SEAL_CADENCE_INLAY_CODE_ALTAR = 3;
const SEAL_CADENCE_INLAY_CODE_VAULT = 4;
const SEAL_CADENCE_INLAY_CODE_ELITE = 5;
const SEAL_CADENCE_INLAY_CODE_BOSS = 6;

const SEAL_CADENCE_INLAY_APRON_HEXES: ReadonlyArray<string> = Object.freeze([
  '',
  SEAL_COURT_INLAY_PIGMENTS.relic.apron,
  SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron,
  SEAL_COURT_INLAY_PIGMENTS.altar.apron,
  SEAL_COURT_INLAY_PIGMENTS.vault.apron,
  SEAL_COURT_INLAY_PIGMENTS.elite.apron,
  SEAL_COURT_INLAY_PIGMENTS.boss.apron,
]);
const SEAL_CADENCE_INLAY_RAIL_HEXES: ReadonlyArray<string> = Object.freeze([
  '',
  SEAL_COURT_INLAY_PIGMENTS.relic.rail,
  SEAL_COURT_INLAY_PIGMENTS.sanctuary.rail,
  SEAL_COURT_INLAY_PIGMENTS.altar.rail,
  SEAL_COURT_INLAY_PIGMENTS.vault.rail,
  SEAL_COURT_INLAY_PIGMENTS.elite.rail,
  SEAL_COURT_INLAY_PIGMENTS.boss.rail,
]);
const SEAL_CADENCE_INLAY_APRON_PEAKS: ReadonlyArray<number> = Object.freeze([
  0, 0.84, 0.84, 0.84, 0.84, 0.84, 0.86,
]);
const SEAL_CADENCE_INLAY_RAIL_PEAKS: ReadonlyArray<number> = Object.freeze([
  0, 0.86, 0.86, 0.86, 0.86, 0.86, 0.88,
]);

/** Max grid cell count for zero-Map direct-indexed single-read neighbor caching (256x256). */
const MAX_SEAL_CADENCE_DIRECT_GRID_CELLS = 65536;

/** Reusable flat numeric & standalone-dedup scratch buffers for 3F Pass 2a-seal-cadence. */
const SCRATCH_SEAL_CADENCE_CELLS: number[] = [];
const SCRATCH_SEAL_CADENCE_DEDUP_INDEX = new Map<number | string, number>();
const SCRATCH_SEAL_CADENCE_GRID_NB_CACHE: number[] = [];
const SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED: number[] = [];
const SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS: number[] = [];
const SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX = new Map<number | string, number>();
const SCRATCH_SEAL_CADENCE_PATROL_CENTERS: number[] = [];
const SCRATCH_SEAL_CADENCE_INLAYS: number[] = [];
const SCRATCH_SEAL_CADENCE_EMITTERS: number[] = [];
const SCRATCH_SEAL_CADENCE_OVERFLOW: number[] = [];
const SCRATCH_SEAL_CADENCE_DRAWS: number[] = [];
const SCRATCH_SEAL_CADENCE_CLIP_CELLS: number[] = [];

const SEAL_COURT_CADENCE_PERIOD_SEC = 4.4;
const SEAL_COURT_CADENCE_TWO_PI_OVER_PERIOD = (Math.PI * 2) / SEAL_COURT_CADENCE_PERIOD_SEC;
const SEAL_COURT_CADENCE_FOCAL_PEAK_A = 0.72;
const SEAL_COURT_CADENCE_PLAYER_PEAK_A = 0.66;
const SEAL_COURT_CADENCE_AMBIENT_PEAK_A = 0.62;
const SEAL_COURT_CADENCE_FOCAL_PEAK_B = 0.78;
const SEAL_COURT_CADENCE_PLAYER_PEAK_B = 0.72;
const SEAL_COURT_CADENCE_AMBIENT_PEAK_B = 0.68;
const SEAL_COURT_INLAY_PERIOD_SEC = 5.2;
const SEAL_COURT_INLAY_TWO_PI_OVER_PERIOD = (Math.PI * 2) / SEAL_COURT_INLAY_PERIOD_SEC;
const PHASE_SEED_SEAL_COURT_CADENCE_STR = 'seal_cadence:f3:';
const PHASE_SEED_SEAL_COURT_CADENCE = hashVisualSeed(PHASE_SEED_SEAL_COURT_CADENCE_STR);

export type ChamberFramingFloor = 2 | 4 | 5;
export type ChamberFramingRoomMarker = FramedSpecialRoomMarker | 'secret';

export interface ChamberFramingPigment {
  readonly apron: string;
  readonly rail: string;
}

interface ChamberFramingCellWithAxis {
  readonly corridorAxis?: unknown;
}

/**
 * 2F/4F/5F Pass 2a-chamber-framing 3x3 special-room & revealed-secret framing pigments
 * (3 floors x 7 room types = 42 slots / 41 unique hexes; strict floor hue isolation,
 * L <= 0.024 on 2F & <= 0.022 on 4F/5F, WCAG AA CR >= 4.5:1 across N/P/D/T, dE76 >= 6.0).
 */
export const CHAMBER_FRAMING_PIGMENTS: Readonly<
  Record<ChamberFramingFloor, Readonly<Record<ChamberFramingRoomMarker, ChamberFramingPigment>>>
> = Object.freeze({
  2: Object.freeze({
    sanctuary: Object.freeze({ apron: '#06112E', rail: '#071436' }),
    vault: Object.freeze({ apron: '#301503', rail: '#351803' }),
    altar: Object.freeze({ apron: '#2C0840', rail: '#320A49' }),
    relic: Object.freeze({ apron: '#100D36', rail: '#13103F' }),
    elite: Object.freeze({ apron: '#421104', rail: '#481304' }),
    boss: Object.freeze({ apron: '#4A080A', rail: '#52090B' }),
    secret: Object.freeze({ apron: '#410929', rail: '#480B2E' }),
  }),
  4: Object.freeze({
    sanctuary: Object.freeze({ apron: '#071C40', rail: '#08214A' }),
    vault: Object.freeze({ apron: '#381D04', rail: '#3E2004' }),
    altar: Object.freeze({ apron: '#36094E', rail: '#3D0B58' }),
    relic: Object.freeze({ apron: '#171248', rail: '#1B1652' }),
    elite: Object.freeze({ apron: '#461304', rail: '#4C1505' }),
    boss: Object.freeze({ apron: '#4D0808', rail: '#540909' }),
    secret: Object.freeze({ apron: '#47092D', rail: '#4E0B32' }),
  }),
  5: Object.freeze({
    sanctuary: Object.freeze({ apron: '#04271D', rail: '#042D22' }),
    vault: Object.freeze({ apron: '#381E04', rail: '#3D2104' }),
    altar: Object.freeze({ apron: '#420945', rail: '#480B4B' }),
    relic: Object.freeze({ apron: '#061E41', rail: '#07234B' }),
    elite: Object.freeze({ apron: '#461304', rail: '#4C1504' }),
    boss: Object.freeze({ apron: '#4D080A', rail: '#54090B' }),
    secret: Object.freeze({ apron: '#490923', rail: '#500B27' }),
  }),
});

registerAlphaTableHexes([
  CHAMBER_FRAMING_PIGMENTS[2].sanctuary.apron,
  CHAMBER_FRAMING_PIGMENTS[2].sanctuary.rail,
  CHAMBER_FRAMING_PIGMENTS[2].vault.apron,
  CHAMBER_FRAMING_PIGMENTS[2].vault.rail,
  CHAMBER_FRAMING_PIGMENTS[2].altar.apron,
  CHAMBER_FRAMING_PIGMENTS[2].altar.rail,
  CHAMBER_FRAMING_PIGMENTS[2].relic.apron,
  CHAMBER_FRAMING_PIGMENTS[2].relic.rail,
  CHAMBER_FRAMING_PIGMENTS[2].elite.apron,
  CHAMBER_FRAMING_PIGMENTS[2].elite.rail,
  CHAMBER_FRAMING_PIGMENTS[2].boss.apron,
  CHAMBER_FRAMING_PIGMENTS[2].boss.rail,
  CHAMBER_FRAMING_PIGMENTS[2].secret.apron,
  CHAMBER_FRAMING_PIGMENTS[2].secret.rail,
  CHAMBER_FRAMING_PIGMENTS[4].sanctuary.apron,
  CHAMBER_FRAMING_PIGMENTS[4].sanctuary.rail,
  CHAMBER_FRAMING_PIGMENTS[4].vault.apron,
  CHAMBER_FRAMING_PIGMENTS[4].vault.rail,
  CHAMBER_FRAMING_PIGMENTS[4].altar.apron,
  CHAMBER_FRAMING_PIGMENTS[4].altar.rail,
  CHAMBER_FRAMING_PIGMENTS[4].relic.apron,
  CHAMBER_FRAMING_PIGMENTS[4].relic.rail,
  CHAMBER_FRAMING_PIGMENTS[4].elite.apron,
  CHAMBER_FRAMING_PIGMENTS[4].elite.rail,
  CHAMBER_FRAMING_PIGMENTS[4].boss.apron,
  CHAMBER_FRAMING_PIGMENTS[4].boss.rail,
  CHAMBER_FRAMING_PIGMENTS[4].secret.apron,
  CHAMBER_FRAMING_PIGMENTS[4].secret.rail,
  CHAMBER_FRAMING_PIGMENTS[5].sanctuary.apron,
  CHAMBER_FRAMING_PIGMENTS[5].sanctuary.rail,
  CHAMBER_FRAMING_PIGMENTS[5].vault.apron,
  CHAMBER_FRAMING_PIGMENTS[5].vault.rail,
  CHAMBER_FRAMING_PIGMENTS[5].altar.apron,
  CHAMBER_FRAMING_PIGMENTS[5].altar.rail,
  CHAMBER_FRAMING_PIGMENTS[5].relic.apron,
  CHAMBER_FRAMING_PIGMENTS[5].relic.rail,
  CHAMBER_FRAMING_PIGMENTS[5].elite.apron,
  CHAMBER_FRAMING_PIGMENTS[5].elite.rail,
  CHAMBER_FRAMING_PIGMENTS[5].boss.apron,
  CHAMBER_FRAMING_PIGMENTS[5].boss.rail,
  CHAMBER_FRAMING_PIGMENTS[5].secret.apron,
  CHAMBER_FRAMING_PIGMENTS[5].secret.rail,
]);

/** Maximum simultaneous 2F/4F/5F 3x3 special-room chamber framing tiles per frame. */
const MAX_CHAMBER_FRAMING_TILES = 48;
/** Max grid cell count for zero-Map direct-indexed single-read neighbor caching (256x256). */
const MAX_CHAMBER_FRAMING_DIRECT_GRID_CELLS = 65536;

/** Flat stride per snapshotted cell in SCRATCH_CHAMBER_FRAMING_CELLS: [gx, gy, cellX, cellY, flags, framingCode]. */
const CHAMBER_FRAMING_CELL_STRIDE = 6;
/** Flat stride per framing draw in SCRATCH_CHAMBER_FRAMING_DRAWS: [rx, ry, markerCode, relDx, relDy, apronAlpha, railAlpha]. */
const CHAMBER_FRAMING_DRAW_STRIDE = 7;

const CHAMBER_FRAMING_FLAG_VISIBLE_WALKABLE = 1;
const CHAMBER_FRAMING_FLAG_ELIGIBLE = 2;
const CHAMBER_FRAMING_FLAG_CORRIDOR_FALSE = 4;
const CHAMBER_FRAMING_FLAG_REVEALED_WALKABLE = 8;
const CHAMBER_FRAMING_FLAG_KNOWN_WALL = 16;
const CHAMBER_FRAMING_FLAG_PRESENT_NON_WALL = 32;

const CHAMBER_FRAMING_NB_CODE_MASK = 7;
const CHAMBER_FRAMING_NB_REVEALED_WALKABLE = 8;
const CHAMBER_FRAMING_NB_KNOWN_WALL = 16;
const CHAMBER_FRAMING_NB_PRESENT_NON_WALL = 32;
const CHAMBER_FRAMING_NB_VISIBLE_WALKABLE = 64;

/** Pass 1 priority parity + 7th anchor `secret` at bottom: boss(7) > elite(6) > vault(5) > altar(4) > sanctuary(3) > relic(2) > secret(1). */
const CHAMBER_FRAMING_CODE_NONE = 0;
const CHAMBER_FRAMING_CODE_SECRET = 1;
const CHAMBER_FRAMING_CODE_RELIC = 2;
const CHAMBER_FRAMING_CODE_SANCTUARY = 3;
const CHAMBER_FRAMING_CODE_ALTAR = 4;
const CHAMBER_FRAMING_CODE_VAULT = 5;
const CHAMBER_FRAMING_CODE_ELITE = 6;
const CHAMBER_FRAMING_CODE_BOSS = 7;

const CHAMBER_FRAMING_F2_APRON_HEXES: ReadonlyArray<string> = Object.freeze([
  '',
  CHAMBER_FRAMING_PIGMENTS[2].secret.apron,
  CHAMBER_FRAMING_PIGMENTS[2].relic.apron,
  CHAMBER_FRAMING_PIGMENTS[2].sanctuary.apron,
  CHAMBER_FRAMING_PIGMENTS[2].altar.apron,
  CHAMBER_FRAMING_PIGMENTS[2].vault.apron,
  CHAMBER_FRAMING_PIGMENTS[2].elite.apron,
  CHAMBER_FRAMING_PIGMENTS[2].boss.apron,
]);
const CHAMBER_FRAMING_F2_RAIL_HEXES: ReadonlyArray<string> = Object.freeze([
  '',
  CHAMBER_FRAMING_PIGMENTS[2].secret.rail,
  CHAMBER_FRAMING_PIGMENTS[2].relic.rail,
  CHAMBER_FRAMING_PIGMENTS[2].sanctuary.rail,
  CHAMBER_FRAMING_PIGMENTS[2].altar.rail,
  CHAMBER_FRAMING_PIGMENTS[2].vault.rail,
  CHAMBER_FRAMING_PIGMENTS[2].elite.rail,
  CHAMBER_FRAMING_PIGMENTS[2].boss.rail,
]);
const CHAMBER_FRAMING_F4_APRON_HEXES: ReadonlyArray<string> = Object.freeze([
  '',
  CHAMBER_FRAMING_PIGMENTS[4].secret.apron,
  CHAMBER_FRAMING_PIGMENTS[4].relic.apron,
  CHAMBER_FRAMING_PIGMENTS[4].sanctuary.apron,
  CHAMBER_FRAMING_PIGMENTS[4].altar.apron,
  CHAMBER_FRAMING_PIGMENTS[4].vault.apron,
  CHAMBER_FRAMING_PIGMENTS[4].elite.apron,
  CHAMBER_FRAMING_PIGMENTS[4].boss.apron,
]);
const CHAMBER_FRAMING_F4_RAIL_HEXES: ReadonlyArray<string> = Object.freeze([
  '',
  CHAMBER_FRAMING_PIGMENTS[4].secret.rail,
  CHAMBER_FRAMING_PIGMENTS[4].relic.rail,
  CHAMBER_FRAMING_PIGMENTS[4].sanctuary.rail,
  CHAMBER_FRAMING_PIGMENTS[4].altar.rail,
  CHAMBER_FRAMING_PIGMENTS[4].vault.rail,
  CHAMBER_FRAMING_PIGMENTS[4].elite.rail,
  CHAMBER_FRAMING_PIGMENTS[4].boss.rail,
]);
const CHAMBER_FRAMING_F5_APRON_HEXES: ReadonlyArray<string> = Object.freeze([
  '',
  CHAMBER_FRAMING_PIGMENTS[5].secret.apron,
  CHAMBER_FRAMING_PIGMENTS[5].relic.apron,
  CHAMBER_FRAMING_PIGMENTS[5].sanctuary.apron,
  CHAMBER_FRAMING_PIGMENTS[5].altar.apron,
  CHAMBER_FRAMING_PIGMENTS[5].vault.apron,
  CHAMBER_FRAMING_PIGMENTS[5].elite.apron,
  CHAMBER_FRAMING_PIGMENTS[5].boss.apron,
]);
const CHAMBER_FRAMING_F5_RAIL_HEXES: ReadonlyArray<string> = Object.freeze([
  '',
  CHAMBER_FRAMING_PIGMENTS[5].secret.rail,
  CHAMBER_FRAMING_PIGMENTS[5].relic.rail,
  CHAMBER_FRAMING_PIGMENTS[5].sanctuary.rail,
  CHAMBER_FRAMING_PIGMENTS[5].altar.rail,
  CHAMBER_FRAMING_PIGMENTS[5].vault.rail,
  CHAMBER_FRAMING_PIGMENTS[5].elite.rail,
  CHAMBER_FRAMING_PIGMENTS[5].boss.rail,
]);
const CHAMBER_FRAMING_APRON_PEAKS: ReadonlyArray<number> = Object.freeze([
  0, 0.84, 0.84, 0.84, 0.84, 0.84, 0.84, 0.86,
]);
const CHAMBER_FRAMING_RAIL_PEAKS: ReadonlyArray<number> = Object.freeze([
  0, 0.86, 0.86, 0.86, 0.86, 0.86, 0.86, 0.88,
]);

const CHAMBER_FRAMING_PERIOD_SEC = 5.2;
const CHAMBER_FRAMING_TWO_PI_OVER_PERIOD = (Math.PI * 2) / CHAMBER_FRAMING_PERIOD_SEC;
const PHASE_SEED_CHAMBER_FRAMING_F2_STR = 'chamber_frame:f2:';
const PHASE_SEED_CHAMBER_FRAMING_F2 = hashVisualSeed(PHASE_SEED_CHAMBER_FRAMING_F2_STR);
const PHASE_SEED_CHAMBER_FRAMING_F4_STR = 'chamber_frame:f4:';
const PHASE_SEED_CHAMBER_FRAMING_F4 = hashVisualSeed(PHASE_SEED_CHAMBER_FRAMING_F4_STR);
const PHASE_SEED_CHAMBER_FRAMING_F5_STR = 'chamber_frame:f5:';
const PHASE_SEED_CHAMBER_FRAMING_F5 = hashVisualSeed(PHASE_SEED_CHAMBER_FRAMING_F5_STR);

/** Reusable flat numeric & standalone-dedup scratch buffers for 2F/4F/5F Pass 2a-chamber-framing. */
const SCRATCH_CHAMBER_FRAMING_CELLS: number[] = [];
const SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX = new Map<number | string, number>();
const SCRATCH_CHAMBER_FRAMING_GRID_NB_CACHE: number[] = [];
const SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED: number[] = [];
const SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS: number[] = [];
const SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX = new Map<number | string, number>();
const SCRATCH_CHAMBER_FRAMING_DRAWS: number[] = [];
const SCRATCH_CHAMBER_FRAMING_CLIP_CELLS: number[] = [];

/** Precomputed per-mote phase, horizontal sway, and vertical rise fractions (strictly within [-1, 1] * maxDrift). */
const COURTYARD_MOTE_PHASE_OFFSETS: readonly number[] = Object.freeze([0, 1 / 3, 2 / 3]);
const COURTYARD_MOTE_BASE_X_FRAC: readonly number[] = Object.freeze([-0.34, 0.04, 0.36]);
const COURTYARD_MOTE_SWAY_AMP_FRAC: readonly number[] = Object.freeze([0.28, 0.32, 0.26]);
const COURTYARD_MOTE_SWAY_FREQ: readonly number[] = Object.freeze([1.0, 1.35, 0.85]);
const COURTYARD_MOTE_RISE_START_Y: readonly number[] = Object.freeze([0.62, 0.74, 0.54]);
const COURTYARD_MOTE_RISE_SPAN_Y: readonly number[] = Object.freeze([1.38, 1.52, 1.28]);

/** Precomputed unit vertices for an 8-sided chamfered antique-bronze hanging ritual lantern. */
const PATROL_LANTERN_OCT_X: readonly number[] = Object.freeze(
  Array.from({ length: 8 }, (_, k) => Math.cos(k * (Math.PI * 0.25) + Math.PI * 0.125)),
);
const PATROL_LANTERN_OCT_Y: readonly number[] = Object.freeze(
  Array.from({ length: 8 }, (_, k) => Math.sin(k * (Math.PI * 0.25) + Math.PI * 0.125)),
);
type ThemedWallFloor = 2 | 3 | 4 | 5;
type LinearGradientStops = readonly (readonly [number, string])[];

const WALL_SEED_PREFIX_FLOOR_1_STR = 'wall:f1:';
const WALL_SEED_PREFIX_FLOOR_1_HASH = hashVisualSeed(WALL_SEED_PREFIX_FLOOR_1_STR);

const FLOOR1_WALL_FACE_STOPS: LinearGradientStops = Object.freeze([
  Object.freeze([0, withAlpha(PALETTE.bgAbyss, 0.42)] as const),
  Object.freeze([0.28, withAlpha(PALETTE.bgPanel, 0)] as const),
  Object.freeze([0.7, withAlpha(PALETTE.inkDeep, 0.25)] as const),
  Object.freeze([1, withAlpha(PALETTE.bgAbyss, 0.72)] as const),
]);

const FLOOR1_WALL_CAP_STOPS: LinearGradientStops = Object.freeze([
  Object.freeze([0, withAlpha(PALETTE.borderStrong, 0.14)] as const),
  Object.freeze([0.45, withAlpha(PALETTE.inkWash, 0)] as const),
  Object.freeze([1, withAlpha(PALETTE.inkDeep, 0.22)] as const),
]);

const FLOOR1_WALL_DROP_STOPS: LinearGradientStops = Object.freeze([
  Object.freeze([0, withAlpha(PALETTE.bgAbyss, 0)] as const),
  Object.freeze([1, withAlpha(PALETTE.bgAbyss, 0.8)] as const),
]);

const FLOOR_KEY_PREFIXES: Readonly<Record<ThemedWallFloor, string>> = Object.freeze({
  2: 'f2',
  3: 'f3',
  4: 'f4',
  5: 'f5',
});
const WALL_SEED_PREFIX_STRS: Readonly<Record<ThemedWallFloor, string>> = Object.freeze({
  2: 'wall:f2:',
  3: 'wall:f3:',
  4: 'wall:f4:',
  5: 'wall:f5:',
});
const WALL_SEED_PREFIX_HASHES: Readonly<Record<ThemedWallFloor, number>> = Object.freeze({
  2: hashVisualSeed('wall:f2:'),
  3: hashVisualSeed('wall:f3:'),
  4: hashVisualSeed('wall:f4:'),
  5: hashVisualSeed('wall:f5:'),
});

function buildThemedWallFaceStops(floor: ThemedWallFloor): LinearGradientStops {
  const p = getFloorTheme(floor).palette;
  if (floor === 2) {
    return Object.freeze([
      Object.freeze([0, withAlpha(p.abyssBg, 0.38)] as const),
      Object.freeze([0.28, withAlpha(p.wallFace, 0)] as const),
      Object.freeze([0.72, withAlpha(p.wallShadowInk, 0.2)] as const),
      Object.freeze([1, withAlpha(p.abyssBg, 0.68)] as const),
    ]);
  }
  return Object.freeze([
    Object.freeze([0, withAlpha(p.abyssBg, 0.44)] as const),
    Object.freeze([0.28, withAlpha(p.wallFace, 0)] as const),
    Object.freeze([0.7, withAlpha(p.wallShadowInk, 0.28)] as const),
    Object.freeze([1, withAlpha(p.abyssBg, 0.74)] as const),
  ]);
}

function buildThemedWallCapStops(floor: ThemedWallFloor): LinearGradientStops {
  const p = getFloorTheme(floor).palette;
  if (floor === 2) {
    return Object.freeze([
      Object.freeze([0, withAlpha(STELE_LIMESTONE_COPING_LIGHT, 0.25)] as const),
      Object.freeze([0.62, withAlpha(STELE_LIMESTONE_COPING_LIGHT, 0.26)] as const),
      Object.freeze([0.88, withAlpha(STELE_LIMESTONE_COPING_LIGHT, 0.27)] as const),
      Object.freeze([1, withAlpha(p.wallShadowInk, 0.06)] as const),
    ]);
  }
  return Object.freeze([
    Object.freeze([0, withAlpha(p.wallTrimStrong, 0.16)] as const),
    Object.freeze([0.45, withAlpha(p.wallCap, 0)] as const),
    Object.freeze([1, withAlpha(p.wallShadowInk, 0.24)] as const),
  ]);
}

function buildThemedWallDropStops(floor: ThemedWallFloor): LinearGradientStops {
  const p = getFloorTheme(floor).palette;
  return Object.freeze([
    Object.freeze([0, withAlpha(p.abyssBg, 0)] as const),
    Object.freeze([1, withAlpha(p.abyssBg, 0.82)] as const),
  ]);
}

const THEMED_WALL_FACE_STOPS: Readonly<Record<ThemedWallFloor, LinearGradientStops>> = Object.freeze({
  2: buildThemedWallFaceStops(2),
  3: buildThemedWallFaceStops(3),
  4: buildThemedWallFaceStops(4),
  5: buildThemedWallFaceStops(5),
});

const THEMED_WALL_CAP_STOPS: Readonly<Record<ThemedWallFloor, LinearGradientStops>> = Object.freeze({
  2: buildThemedWallCapStops(2),
  3: buildThemedWallCapStops(3),
  4: buildThemedWallCapStops(4),
  5: buildThemedWallCapStops(5),
});

const THEMED_WALL_DROP_STOPS: Readonly<Record<ThemedWallFloor, LinearGradientStops>> = Object.freeze({
  2: buildThemedWallDropStops(2),
  3: buildThemedWallDropStops(3),
  4: buildThemedWallDropStops(4),
  5: buildThemedWallDropStops(5),
});

/** Dedicated synchronous Mulberry32 scalar state for `drawThemedRuinWall` (independent of `floorThemes.ts`). */
let wallRngState = 0;

function seedWallRng(seed: number): void {
  wallRngState = seed >>> 0;
}

function nextWallRng(): number {
  wallRngState = (wallRngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(wallRngState ^ (wallRngState >>> 15), 1 | wallRngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const MARKER_SEAL_STYLES: Readonly<Record<ActiveRoomMarker, MarkerSealStyle>> = {
  entrance: { ringAccent: PALETTE.borderStrong },
  encounter: { ringAccent: PALETTE.foeOchre },
  relic: { ringAccent: PALETTE.jadeBright },
  sanctuary: { ringAccent: PALETTE.jadeBright },
  exit: { ringAccent: PALETTE.amberBright, glowColor: PALETTE.amberPrimary },
  boss: { ringAccent: PALETTE.amberBright, glowColor: PALETTE.amberPrimary },
  vault: { ringAccent: PALETTE.amberBright },
  trap: { ringAccent: PALETTE.dangerCoral },
  altar: { ringAccent: PALETTE.weaknessViolet },
  elite: { ringAccent: PALETTE.foeOchre },
  secret: { ringAccent: PALETTE.jadeBright },
};

const MAX_SAFE_RENDER_TIME_SEC = 1e12;

function normalizeTime(timeSec?: number): number {
  if (
    typeof timeSec !== 'number' ||
    !Number.isFinite(timeSec) ||
    Math.abs(timeSec) > MAX_SAFE_RENDER_TIME_SEC ||
    timeSec === 0
  ) {
    return 0;
  }
  return timeSec;
}

function hasBasicCanvasCtx(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    return false;
  }
  const c = ctx as Partial<CanvasRenderingContext2D>;
  return (
    typeof c.save === 'function' &&
    typeof c.restore === 'function' &&
    typeof c.fillRect === 'function' &&
    typeof c.beginPath === 'function' &&
    typeof c.moveTo === 'function' &&
    typeof c.lineTo === 'function' &&
    typeof c.fill === 'function' &&
    typeof c.stroke === 'function'
  );
}

function hasPathArcCanvasCtx(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (!hasBasicCanvasCtx(ctx)) {
    return false;
  }
  const c = ctx as Partial<CanvasRenderingContext2D>;
  return typeof c.closePath === 'function' && typeof c.arc === 'function';
}

function hasSafeFiniteTileRect(x: number, y: number, size: number): boolean {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(size) &&
    size > 0 &&
    Number.isFinite(x * 2) &&
    Number.isFinite(y * 2) &&
    Number.isFinite(size * 100) &&
    Number.isFinite(x + size) &&
    Number.isFinite(y + size)
  );
}

function strokeRectOrPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (typeof ctx.strokeRect === 'function') {
    ctx.strokeRect(x, y, w, h);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
  ctx.stroke();
}

type VisualPhaseTag = 'marker' | 'lantern';

const PHASE_SEED_MARKER = hashVisualSeed('marker:');
const PHASE_SEED_LANTERN = hashVisualSeed('lantern:');

function getVisualPhase(tag: VisualPhaseTag, gridX: number, gridY: number): number {
  const seed =
    tag === 'lantern'
      ? hashGridSeed(PHASE_SEED_LANTERN, 'lantern:', gridX, gridY)
      : hashGridSeed(PHASE_SEED_MARKER, 'marker:', gridX, gridY);
  return (seed % 6283) / 1000;
}

function getLanternAnchor(
  walkable: boolean,
  x: number,
  y: number,
  size: number,
  hasMarker = false,
): Anchor2D {
  if (walkable) {
    SCRATCH_LANTERN_ANCHOR.x = x + size * (hasMarker ? 0.905 : 0.84);
    SCRATCH_LANTERN_ANCHOR.y = y + size * (hasMarker ? 0.095 : 0.17);
    return SCRATCH_LANTERN_ANCHOR;
  }
  SCRATCH_LANTERN_ANCHOR.x = x + size * 0.5;
  SCRATCH_LANTERN_ANCHOR.y = y + size * (hasMarker && size < 24 ? 0.7 : 0.66);
  return SCRATCH_LANTERN_ANCHOR;
}

function fillScaledEllipse(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  if (rx <= 0 || ry <= 0) {
    return;
  }
  if (typeof ctx.translate !== 'function' || typeof ctx.scale !== 'function') {
    ctx.beginPath();
    ctx.arc(cx, cy, Math.min(rx, ry), 0, Math.PI * 2);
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

function drawHiddenTile(
  ctx: CanvasRenderingContext2D,
  tile: TileRenderInput,
  x: number,
  y: number,
  size: number,
  theme: FloorThemeSpec,
): void {
  ctx.fillStyle = theme.palette.abyssBg;
  ctx.fillRect(x, y, size, size);

  // Zero-gradient deterministic ink-dust micro-glint so unexplored abyss stays atmospheric at 60 FPS.
  const h = hashVisualSeed(`fog:${tile.gridX}:${tile.gridY}`);
  if ((h & 3) === 0) {
    const gx = x + Math.round(((h >>> 2) % 60 + 20) * size * 0.01);
    const gy = y + Math.round(((h >>> 9) % 60 + 20) * size * 0.01);
    const r = Math.max(1, Math.round(size * 0.05));
    ctx.fillStyle = withAlpha(theme.palette.abyssGlint, 0.22);
    ctx.fillRect(gx, gy, r, r);
  }
}

function traceChamferedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
): void {
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + w - c, y);
  ctx.lineTo(x + w, y + c);
  ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h);
  ctx.lineTo(x + c, y + h);
  ctx.lineTo(x, y + h - c);
  ctx.lineTo(x, y + c);
  ctx.closePath();
}

/**
 * Traces the Floor 1 `variant === 0` double-bevel courtyard parapet relief path:
 * flanking parapet pilaster piers framing a central chamfered octagonal alcove.
 */
function traceCourtyardWallCapReliefPath(
  ctx: CanvasRenderingContext2D,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  offset: number,
): void {
  ctx.beginPath();
  // Double-bevel courtyard lantern-niche pilasters framing a central chamfered alcove.
  const pilW = Math.max(2, rw * 0.17);
  const gap = Math.max(1.2, rw * 0.08);
  const nx = rx + pilW + gap;
  const nw = rw - pilW * 2 - gap * 2;
  const ny = ry + rh * 0.08;
  const nh = rh * 0.84;

  // Left & right flanking parapet pilaster piers.
  traceRectOrFallbackEdges(ctx, rx + offset, ry + offset, pilW, rh);
  traceRectOrFallbackEdges(ctx, rx + rw - pilW + offset, ry + offset, pilW, rh);

  // Central chamfered courtyard lantern-niche cartouche.
  if (nw > 3 && nh > 3) {
    const nc = Math.min(nw, nh) * 0.26;
    traceChamferedRect(ctx, nx + offset, ny + offset, nw, nh, nc);
  }
  ctx.stroke();
}

/**
 * Draws the Floor 1 `variant === 0` courtyard wall-cap chamfered octagonal alcove & pilasters.
 * Floor 1 `variant === 1` routes directly through `drawThemedWallCapRelief(ctx, getFloorTheme(1), ..., 1)`
 * so live 1F walls render the recessed semicircular lantern-niche arch (`drawCourtyardWallCapNicheRelief`).
 */
function drawWallCapRelief(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  capH: number,
  scale: number,
): void {
  const padX = size * 0.14;
  const padY = capH * 0.2;
  const rx = x + padX;
  const ry = y + padY;
  const rw = size - padX * 2;
  const rh = capH - padY * 2;
  if (rw < 6 || rh < 4) {
    return;
  }

  // Recessed chamfered octagonal alcove fill strictly matching the variant-0 cartouche outline.
  const pilW = Math.max(2, rw * 0.17);
  const gap = Math.max(1.2, rw * 0.08);
  const nx = rx + pilW + gap;
  const nw = rw - pilW * 2 - gap * 2;
  const ny = ry + rh * 0.08;
  const nh = rh * 0.84;
  if (nw > 3 && nh > 3) {
    const nc = Math.min(nw, nh) * 0.26;
    ctx.fillStyle = withAlpha(PALETTE.bgElevated, 0.42);
    ctx.beginPath();
    traceChamferedRect(ctx, nx, ny, nw, nh, nc);
    ctx.fill();
  }

  const grooveWidth = Math.max(0.9, 1.05 * scale);
  const prevLineCap = ctx.lineCap;
  const prevLineJoin = ctx.lineJoin;
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  ctx.lineWidth = grooveWidth;

  // Double-bevel highlight shoulder (outer moonlit rim + secondary inner chamfer lip).
  ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.36);
  traceCourtyardWallCapReliefPath(ctx, rx, ry, rw, rh, 0.85 * scale);

  ctx.strokeStyle = withAlpha(PALETTE.borderSubtle, 0.46);
  traceCourtyardWallCapReliefPath(ctx, rx, ry, rw, rh, 0.4 * scale);

  // Deep incised parapet masonry groove.
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.68);
  traceCourtyardWallCapReliefPath(ctx, rx, ry, rw, rh, 0);

  ctx.lineCap = prevLineCap;
  ctx.lineJoin = prevLineJoin;
}

function drawCarvedRuinWall(
  ctx: CanvasRenderingContext2D,
  tile: TileRenderInput,
  x: number,
  y: number,
  size: number,
  suppressCapRelief = false,
): void {
  const scale = size / TILE_METRICS.size;
  const bevelH = TILE_METRICS.bevelHeight * scale;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  seedWallRng(
    hashGridSeed(
      WALL_SEED_PREFIX_FLOOR_1_HASH,
      WALL_SEED_PREFIX_FLOOR_1_STR,
      tile.gridX,
      tile.gridY,
    ),
  );

  const capH = size * 0.68;
  const faceY = y + capH;
  const faceH = size - capH;

  // 1. South-facing darker indigo masonry wall face.
  ctx.fillStyle = PALETTE.bgPanel;
  ctx.fillRect(x, faceY, size, faceH);

  // Subtle architectural vertical depth shading on the masonry face.
  const sizeKey = Math.round(size * 10);
  const faceShade = getCachedTileLinearGradient(
    ctx,
    `wallFace:${sizeKey}`,
    0,
    capH,
    0,
    size,
    FLOOR1_WALL_FACE_STOPS,
  );
  fillLocalLinearGradientRect(ctx, x, y, 0, capH, size, faceH, faceShade);

  // Recessed vertical masonry under-coping shading band separating the south wall face from adjacent floor slabs.
  const recessedBandH = Math.min(faceH * 0.4, Math.max(2, Math.round(faceH * 0.25)));
  ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.36);
  ctx.fillRect(x, faceY, size, recessedBandH);

  // Seeded carved brick seams across the wall face.
  const faceMidY = faceY + faceH * (0.46 + nextWallRng() * 0.1);
  const topBrickX = x + size * (0.28 + nextWallRng() * 0.44);
  const botBrickX1 = x + size * (0.18 + nextWallRng() * 0.2);
  const botBrickX2 = x + size * (0.62 + nextWallRng() * 0.2);

  ctx.strokeStyle = withAlpha(PALETTE.borderSubtle, 0.28);
  ctx.lineWidth = Math.max(0.75, 0.85 * scale);
  ctx.beginPath();
  ctx.moveTo(x + scale, faceMidY + scale);
  ctx.lineTo(x + size - scale, faceMidY + scale);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(PALETTE.bgAbyss, 0.66);
  ctx.lineWidth = Math.max(1, 1.15 * scale);
  ctx.beginPath();
  ctx.moveTo(x, faceMidY);
  ctx.lineTo(x + size, faceMidY);
  ctx.moveTo(topBrickX, faceY);
  ctx.lineTo(topBrickX, faceMidY);
  ctx.moveTo(botBrickX1, faceMidY);
  ctx.lineTo(botBrickX1, y + size);
  ctx.moveTo(botBrickX2, faceMidY);
  ctx.lineTo(botBrickX2, y + size);
  ctx.stroke();

  // 2. Raised top stone coping cap (sharpened courtyard parapet ashlar blocks).
  ctx.fillStyle = PALETTE.inkWash;
  ctx.fillRect(x, y, size, capH);

  const capShade = getCachedTileLinearGradient(
    ctx,
    `wallCap:${sizeKey}`,
    0,
    0,
    0,
    capH,
    FLOOR1_WALL_CAP_STOPS,
  );
  fillLocalLinearGradientRect(ctx, x, y, 0, 0, size, capH, capShade);

  // Seeded ashlar stone seams & parapet brow course on the wall coping cap.
  const capSplitX = x + size * (0.3 + nextWallRng() * 0.4);
  const hasSecondarySeam = nextWallRng() < 0.5;
  const secondarySeamY = y + capH * (0.4 + nextWallRng() * 0.22);
  const browY = y + capH * 0.15;

  ctx.strokeStyle = withAlpha(PALETTE.borderSubtle, 0.38);
  ctx.lineWidth = Math.max(0.75, 0.9 * scale);
  ctx.beginPath();
  ctx.moveTo(x + scale, browY);
  ctx.lineTo(x + size - scale, browY);
  ctx.stroke();

  // Double-bevel ashlar block joint highlight + incised seam.
  ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.3);
  ctx.lineWidth = Math.max(0.75, 0.9 * scale);
  ctx.beginPath();
  ctx.moveTo(capSplitX + scale, y + scale);
  ctx.lineTo(capSplitX + scale, faceY - scale);
  if (hasSecondarySeam) {
    ctx.moveTo(x + scale, secondarySeamY + scale);
    ctx.lineTo(capSplitX - scale, secondarySeamY + scale);
  }
  ctx.stroke();

  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.66);
  ctx.lineWidth = Math.max(1, 1.15 * scale);
  ctx.beginPath();
  ctx.moveTo(capSplitX, y);
  ctx.lineTo(capSplitX, faceY);
  if (hasSecondarySeam) {
    ctx.moveTo(x, secondarySeamY);
    ctx.lineTo(capSplitX, secondarySeamY);
  }
  ctx.stroke();

  // Deterministic 1F courtyard wall-cap relief on coping blocks (~62%):
  // variant 0 = double-bevel parapet pilasters + chamfered octagonal alcove;
  // variant 1 = recessed semicircular lantern-niche parapet arch via Floor 1 theme helper.
  const reliefRoll = nextWallRng();
  const reliefVariant = nextWallRng() < 0.58 ? 0 : 1;
  const hasPilaster =
    !suppressCapRelief && !hasKnownRoomMarkerStyle(tile.marker) && reliefRoll < 0.62;
  if (hasPilaster) {
    if (reliefVariant === 0) {
      drawWallCapRelief(ctx, x, y, size, capH, scale);
    } else {
      drawThemedWallCapRelief(ctx, getFloorTheme(1), x, y, size, capH, scale, 1);
    }
    // Subtle vertical pilaster drop-flutes tying the parapet piers down onto the south wall face.
    if (size >= 16) {
      const fluteL = x + size * 0.18;
      const fluteR = x + size * 0.82;
      const fluteTop = faceY + scale * 1.4;
      const fluteBot = y + size - scale * 1.6;
      if (fluteBot > fluteTop + 2) {
        ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.2);
        ctx.lineWidth = Math.max(0.75, 0.85 * scale);
        ctx.beginPath();
        ctx.moveTo(fluteL + scale * 0.75, fluteTop);
        ctx.lineTo(fluteL + scale * 0.75, fluteBot);
        ctx.moveTo(fluteR + scale * 0.75, fluteTop);
        ctx.lineTo(fluteR + scale * 0.75, fluteBot);
        ctx.stroke();

        ctx.strokeStyle = withAlpha(PALETTE.bgAbyss, 0.54);
        ctx.lineWidth = Math.max(0.85, 1.0 * scale);
        ctx.beginPath();
        ctx.moveTo(fluteL, fluteTop);
        ctx.lineTo(fluteL, fluteBot);
        ctx.moveTo(fluteR, fluteTop);
        ctx.lineTo(fluteR, fluteBot);
        ctx.stroke();
      }
    }
  }

  // Crisp upper & side moonlit stone highlight edges for unmistakable 2.5D depth.
  const edgeW = Math.max(1, 1.25 * scale);
  ctx.strokeStyle = withAlpha(PALETTE.borderSubtle, 0.55);
  ctx.lineWidth = edgeW;
  ctx.beginPath();
  ctx.moveTo(x + edgeW * 0.5, y);
  ctx.lineTo(x + edgeW * 0.5, faceY);
  ctx.moveTo(x + size - edgeW * 0.5, y);
  ctx.lineTo(x + size - edgeW * 0.5, faceY);
  ctx.stroke();

  const upperBaseLw = Math.min(capH * 0.45, Math.max(1.2, 1.6 * scale));
  const upperY = y + Math.max(upperBaseLw * 0.5 + Math.min(capH * 0.05, 0.04), 0.96 * scale);
  ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.72);
  ctx.lineWidth = upperBaseLw;
  ctx.beginPath();
  ctx.moveTo(x, upperY);
  ctx.lineTo(x + size, upperY);
  ctx.stroke();

  // High-contrast moonlit upper coping highlight accent (>= 2.8:1 over Floor 1 wallCap while preserving locked PALETTE tokens).
  const upperAccentLw = Math.min(upperBaseLw, Math.max(1.0, 1.28 * scale));
  ctx.strokeStyle = withAlpha(PALETTE.textMuted, 0.78);
  ctx.lineWidth = upperAccentLw;
  ctx.beginPath();
  ctx.moveTo(x, upperY);
  ctx.lineTo(x + size, upperY);
  ctx.stroke();

  // Front coping overhang highlight lip + crisp underside shadow line.
  ctx.strokeStyle = withAlpha(PALETTE.textMuted, 0.78);
  ctx.lineWidth = Math.max(1.1, 1.25 * scale);
  ctx.beginPath();
  ctx.moveTo(x, faceY - scale * 0.65);
  ctx.lineTo(x + size, faceY - scale * 0.65);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(PALETTE.bgAbyss, 0.78);
  ctx.lineWidth = Math.max(1.3, 1.75 * scale);
  ctx.beginPath();
  ctx.moveTo(x, faceY + scale * 0.8);
  ctx.lineTo(x + size, faceY + scale * 0.8);
  ctx.stroke();

  // Crisp south base plinth shadow bar + grounding drop shadow anchoring wallFace above walkable floor flagstones.
  const plinthH = Math.min(faceH * 0.4, Math.max(2, Math.round(scale * 2)));
  ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.78);
  ctx.fillRect(x, y + size - plinthH, size, plinthH);

  const shadowH = Math.max(2, Math.min(faceH * 0.55, bevelH * 0.75));
  const dropShadow = getCachedTileLinearGradient(
    ctx,
    `wallDrop:${sizeKey}`,
    0,
    size - shadowH,
    0,
    size,
    FLOOR1_WALL_DROP_STOPS,
  );
  fillLocalLinearGradientRect(ctx, x, y, 0, size - shadowH, size, shadowH, dropShadow);

  // Subtle weathered jade moss fleck tucked into brick mortar (~14%).
  if (nextWallRng() < 0.14) {
    ctx.fillStyle = withAlpha(PALETTE.jadeDark, 0.36);
    fillScaledEllipse(
      ctx,
      topBrickX + (nextWallRng() - 0.5) * size * 0.08,
      faceMidY,
      Math.max(0.9, size * 0.03),
      Math.max(0.7, size * 0.018),
    );
  }
}

function drawThemedRuinWall(
  ctx: CanvasRenderingContext2D,
  tile: TileRenderInput,
  theme: FloorThemeSpec,
  x: number,
  y: number,
  size: number,
  suppressCapRelief = false,
): void {
  const p = theme.palette;
  const themedFloor: ThemedWallFloor = theme.floor === 1 ? 2 : theme.floor;
  const scale = size / TILE_METRICS.size;
  const bevelH = TILE_METRICS.bevelHeight * scale;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  seedWallRng(
    hashGridSeed(
      WALL_SEED_PREFIX_HASHES[themedFloor],
      WALL_SEED_PREFIX_STRS[themedFloor],
      tile.gridX,
      tile.gridY,
    ),
  );

  const capH = size * 0.68;
  const faceY = y + capH;
  const faceH = size - capH;
  const sizeKey = Math.round(size * 10);
  const fKey = FLOOR_KEY_PREFIXES[themedFloor];

  // 1. South-facing floor-themed masonry wall face.
  ctx.fillStyle = p.wallFace;
  ctx.fillRect(x, faceY, size, faceH);

  const faceShade = getCachedTileLinearGradient(
    ctx,
    `wallFace:${fKey}:${sizeKey}`,
    0,
    capH,
    0,
    size,
    THEMED_WALL_FACE_STOPS[themedFloor],
  );
  fillLocalLinearGradientRect(ctx, x, y, 0, capH, size, faceH, faceShade);

  // Recessed vertical masonry under-coping shading band separating the south wall face from adjacent floor slabs.
  const recessedBandH = Math.min(faceH * 0.4, Math.max(2, Math.round(faceH * 0.25)));
  const plinthH = Math.min(faceH * 0.4, Math.max(2, Math.round(scale * 2)));
  ctx.fillStyle = withAlpha(p.wallShadowInk, 0.36);
  ctx.fillRect(x, faceY, size, recessedBandH);

  // Seeded masonry courses on the south wall face.
  const faceMidY = faceY + faceH * (0.44 + nextWallRng() * 0.12);
  const topBrickX = x + size * (0.24 + nextWallRng() * 0.52);
  const botBrickX1 = x + size * (0.16 + nextWallRng() * 0.22);
  const botBrickX2 = x + size * (0.62 + nextWallRng() * 0.22);

  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.28);
  ctx.lineWidth = Math.max(0.75, 0.85 * scale);
  ctx.beginPath();
  ctx.moveTo(x + scale, faceMidY + scale);
  ctx.lineTo(x + size - scale, faceMidY + scale);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(p.abyssBg, 0.66);
  ctx.lineWidth = Math.max(1, 1.15 * scale);
  ctx.beginPath();
  ctx.moveTo(x, faceMidY);
  ctx.lineTo(x + size, faceMidY);
  ctx.moveTo(topBrickX, faceY);
  ctx.lineTo(topBrickX, faceMidY);
  ctx.moveTo(botBrickX1, faceMidY);
  ctx.lineTo(botBrickX1, y + size);
  ctx.moveTo(botBrickX2, faceMidY);
  ctx.lineTo(botBrickX2, y + size);
  ctx.stroke();

  // Pass C (2F only, >= 24px): carved south wall-face stele-colonnade frieze lintel & twin fluted pilasters,
  // strictly framed between recessedBand@0.36 and plinth@0.78 with zero .xx5 centipixel ties across [48..64].
  if (themedFloor === 2 && size >= 24) {
    const pilTop = faceY + recessedBandH + scale * 0.55;
    const pilBot = y + size - plinthH - scale * 0.53;
    if (pilBot > pilTop + 0.5) {
      const lintelY = faceY + recessedBandH + scale * 0.83;
      const lintelInset = size * 0.02;
      ctx.strokeStyle = withAlpha(STELE_LIMESTONE_COPING_LIGHT, 0.22);
      ctx.lineWidth = Math.max(0.75, 0.84 * scale);
      ctx.beginPath();
      ctx.moveTo(x + lintelInset, lintelY);
      ctx.lineTo(x + size - lintelInset, lintelY);
      ctx.stroke();

      const pilL = x + size * 0.22;
      const pilR = x + size * 0.78;
      ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.56);
      ctx.lineWidth = Math.max(0.84, 1.06 * scale);
      ctx.beginPath();
      ctx.moveTo(pilL, pilTop);
      ctx.lineTo(pilL, pilBot);
      ctx.moveTo(pilR, pilTop);
      ctx.lineTo(pilR, pilBot);
      ctx.stroke();

      const lipOff = scale * 0.95;
      ctx.strokeStyle = withAlpha(STELE_LIMESTONE_COPING_LIGHT, 0.18);
      ctx.lineWidth = Math.max(0.7, 0.84 * scale);
      ctx.beginPath();
      ctx.moveTo(pilL + lipOff, pilTop);
      ctx.lineTo(pilL + lipOff, pilBot);
      ctx.moveTo(pilR + lipOff, pilTop);
      ctx.lineTo(pilR + lipOff, pilBot);
      ctx.stroke();
    }
  }

  // 2. Raised top stone coping cap.
  ctx.fillStyle = p.wallCap;
  ctx.fillRect(x, y, size, capH);

  const capShade = getCachedTileLinearGradient(
    ctx,
    `wallCap:${fKey}:${sizeKey}`,
    0,
    0,
    0,
    capH,
    THEMED_WALL_CAP_STOPS[themedFloor],
  );
  fillLocalLinearGradientRect(ctx, x, y, 0, 0, size, capH, capShade);

  // Floor-specific stone seams on the wall coping cap.
  const capSplitX = x + size * (0.26 + nextWallRng() * 0.48);
  const hasSecondarySeam = nextWallRng() < 0.5;
  const secondarySeamY = y + capH * (0.36 + nextWallRng() * 0.26);

  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.34);
  ctx.lineWidth = Math.max(0.75, 0.9 * scale);
  ctx.beginPath();
  ctx.moveTo(capSplitX + scale, y + scale);
  ctx.lineTo(capSplitX + scale, faceY - scale);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.58);
  ctx.lineWidth = Math.max(1, 1.15 * scale);
  ctx.beginPath();
  ctx.moveTo(capSplitX, y);
  ctx.lineTo(capSplitX, faceY);
  if (hasSecondarySeam) {
    ctx.moveTo(x, secondarySeamY);
    ctx.lineTo(capSplitX, secondarySeamY);
  }
  ctx.stroke();

  // Pass A (2F only, >= 24px, unmarked/non-deferred): stepped limestone parapet cornice frame
  // strictly outside drawThemedWallCapRelief's [0.16..0.84] x [0.22..0.78] relief panel and clear of upperY/edgeW.
  const hasWallMarker = hasKnownRoomMarkerStyle(tile.marker);
  if (themedFloor === 2 && size >= 24 && !suppressCapRelief && !hasWallMarker) {
    const cx0 = x + size * 0.08;
    const cx1 = x + size * 0.92;
    const cy0 = y + capH * 0.11;
    const cy1 = y + capH * 0.89;
    ctx.strokeStyle = withAlpha(p.wallRimColor, 0.28);
    ctx.lineWidth = Math.max(0.76, 0.96 * scale);
    ctx.beginPath();
    ctx.moveTo(cx0, cy1);
    ctx.lineTo(cx0, cy0);
    ctx.lineTo(cx1, cy0);
    ctx.stroke();

    ctx.strokeStyle = withAlpha(p.wallShadowInk, 0.44);
    ctx.lineWidth = Math.max(0.84, 1.06 * scale);
    ctx.beginPath();
    ctx.moveTo(cx0, cy1);
    ctx.lineTo(cx1, cy1);
    ctx.lineTo(cx1, cy0);
    ctx.stroke();
  }

  // Floor-specific carved architectural relief on coping caps (distinct from 1F's cartouche).
  const reliefRoll = nextWallRng();
  const reliefVariant = nextWallRng() < 0.55 ? 0 : 1;
  if (!suppressCapRelief && !hasWallMarker && reliefRoll < 0.58) {
    drawThemedWallCapRelief(ctx, theme, x, y, size, capH, scale, reliefVariant);
  }

  // Crisp upper & side stone highlight edges for 2.5D readability.
  const edgeW = Math.max(1, 1.25 * scale);
  ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.58);
  ctx.lineWidth = edgeW;
  ctx.beginPath();
  ctx.moveTo(x + edgeW * 0.5, y);
  ctx.lineTo(x + edgeW * 0.5, faceY);
  ctx.moveTo(x + size - edgeW * 0.5, y);
  ctx.lineTo(x + size - edgeW * 0.5, faceY);
  ctx.stroke();

  const upperLw = Math.min(capH * 0.45, Math.max(1.2, 1.6 * scale));
  const upperY = y + Math.max(upperLw * 0.5 + Math.min(capH * 0.05, 0.04), 0.96 * scale);
  ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.96);
  ctx.lineWidth = upperLw;
  ctx.beginPath();
  ctx.moveTo(x, upperY);
  ctx.lineTo(x + size, upperY);
  ctx.stroke();

  // Front coping overhang highlight lip + crisp underside shadow line.
  ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.94);
  ctx.lineWidth = Math.max(1.1, 1.25 * scale);
  ctx.beginPath();
  ctx.moveTo(x, faceY - scale * 0.65);
  ctx.lineTo(x + size, faceY - scale * 0.65);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(p.abyssBg, 0.8);
  ctx.lineWidth = Math.max(1.3, 1.75 * scale);
  ctx.beginPath();
  ctx.moveTo(x, faceY + scale * 0.8);
  ctx.lineTo(x + size, faceY + scale * 0.8);
  ctx.stroke();

  // Pass B (2F only, >= 40px): front cornice moonlit overhang glaze disjoint from Pass A cornice & front lip.
  if (themedFloor === 2 && size >= 40) {
    const glazeY = faceY - scale * 1.97;
    ctx.strokeStyle = withAlpha(p.wallRimColor, 0.42);
    ctx.lineWidth = Math.max(0.8, 0.96 * scale);
    ctx.beginPath();
    ctx.moveTo(x, glazeY);
    ctx.lineTo(x + size, glazeY);
    ctx.stroke();
  }

  // Crisp south base plinth shadow bar + grounding drop shadow anchoring wallFace above walkable floor slabs.
  ctx.fillStyle = withAlpha(p.wallShadowInk, 0.78);
  ctx.fillRect(x, y + size - plinthH, size, plinthH);

  const shadowH = Math.max(2, Math.min(faceH * 0.55, bevelH * 0.75));
  const dropShadow = getCachedTileLinearGradient(
    ctx,
    `wallDrop:${fKey}:${sizeKey}`,
    0,
    size - shadowH,
    0,
    size,
    THEMED_WALL_DROP_STOPS[themedFloor],
  );
  fillLocalLinearGradientRect(ctx, x, y, 0, size - shadowH, size, shadowH, dropShadow);

  // Floor-themed lichen / mineral patina tucked into wall mortar.
  const accentChance = themedFloor === 2 || themedFloor === 4 ? 0.22 : 0.14;
  if (nextWallRng() < accentChance) {
    ctx.fillStyle = withAlpha(themedFloor === 2 ? STELE_STONE_MOSS_DARK : p.accentDark, 0.38);
    fillScaledEllipse(
      ctx,
      topBrickX + (nextWallRng() - 0.5) * size * 0.08,
      faceMidY,
      Math.max(1.0, size * 0.034),
      Math.max(0.7, size * 0.019),
    );
    if (nextWallRng() < 0.5) {
      ctx.fillStyle = withAlpha(themedFloor === 2 ? STELE_PEDESTAL_MOSS_MID : p.accentMid, 0.24);
      fillScaledEllipse(
        ctx,
        topBrickX + size * 0.02,
        faceMidY - scale * 0.5,
        Math.max(0.7, size * 0.018),
        Math.max(0.6, size * 0.012),
      );
    }
  }
}

function hasKnownRoomMarkerStyle(marker: unknown): marker is ActiveRoomMarker {
  return (
    typeof marker === 'string' &&
    marker !== 'none' &&
    Object.prototype.hasOwnProperty.call(MARKER_SEAL_STYLES, marker)
  );
}

function isPedestalSpecialMarker(marker: ActiveRoomMarker): boolean {
  return (
    marker === 'relic' ||
    marker === 'sanctuary' ||
    marker === 'vault' ||
    marker === 'altar' ||
    marker === 'elite' ||
    marker === 'secret' ||
    marker === 'exit'
  );
}

const PEDESTAL_DEG_TO_RAD = Math.PI / 180;
const PEDESTAL_INV_COS6 = 1 / Math.cos(6 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_INV_COS7 = 1 / Math.cos(7 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_INV_COS8 = 1 / Math.cos(8 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C29 = Math.cos(29 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S29 = Math.sin(29 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C30 = Math.cos(30 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S30 = Math.sin(30 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C31 = Math.cos(31 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S31 = Math.sin(31 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C32 = Math.cos(32 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S32 = Math.sin(32 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C35 = Math.cos(35 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S35 = Math.sin(35 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C36 = Math.cos(36 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S36 = Math.sin(36 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C37 = Math.cos(37 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S37 = Math.sin(37 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C38 = Math.cos(38 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S38 = Math.sin(38 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C39 = Math.cos(39 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S39 = Math.sin(39 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C41 = Math.cos(41 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_S41 = Math.sin(41 * PEDESTAL_DEG_TO_RAD);
const PEDESTAL_C45 = Math.SQRT1_2;
const PEDESTAL_ARC_PAD = 0.48;
const PEDESTAL_ARC_C0 = Math.cos(PEDESTAL_ARC_PAD);
const PEDESTAL_ARC_S0 = Math.sin(PEDESTAL_ARC_PAD);
const PEDESTAL_ECHO_PAD = 0.54;
const PEDESTAL_ECHO_C0 = Math.cos(PEDESTAL_ECHO_PAD);
const PEDESTAL_ECHO_S0 = Math.sin(PEDESTAL_ECHO_PAD);
const PEDESTAL_ECHO_MIN_TILE_SIZE = 32;
/** Dedicated moss-celadon stone-lichen hexes for 2F static pedestals & wall mortar (isolates static stone from frost-aqua #277580). */
const STELE_STONE_MOSS_DARK = '#1C2C21';
const STELE_PEDESTAL_MOSS_MID = '#314939';

/**
 * Draws the floor-coupled architectural stone pedestal framing special-room floor seals on Floors 2–5.
 * Strictly 0-op on Floor 1 (including undefined/degenerate floors), `< 24px` tiles, zero globalAlpha,
 * or malformed canvas contexts. Every painted stone lug, bracket, spillway rib, and acoustic arc stays
 * strictly in the sweet-spot annulus `r ∈ (floorGrooveOuterRadius, 0.402*tileSize]` and axial box
 * `|dx|, |dy| <= 0.369*tileSize`, clearing the circular medallion groove, 4-way doorway threshold sills,
 * static floor sconces, 3F hover patrol lanterns, and 4F corrode-tide borders with zero heap allocations
 * and zero `WITH_ALPHA_CACHE` churn.
 */
export function drawFloorCoupledSealPedestal(
  ctx: CanvasRenderingContext2D,
  floor: number | undefined,
  cx: number,
  cy: number,
  tileSize: number,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(tileSize) ||
    tileSize < FLOOR_SEAL_PEDESTAL_MIN_TILE_SIZE ||
    !Number.isFinite(cx + tileSize) ||
    !Number.isFinite(cx - tileSize) ||
    !Number.isFinite(cy + tileSize) ||
    !Number.isFinite(cy - tileSize) ||
    !Number.isFinite(tileSize * tileSize)
  ) {
    return;
  }

  const resolvedFloor = resolveFloorNumber(floor);
  if (resolvedFloor === 1) {
    return;
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const p = getFloorTheme(resolvedFloor).palette;
  const scale = tileSize / TILE_METRICS.size;
  const grooveOuter = tileSize * 0.34 + Math.max(1.4, 2.0 * scale) * 0.5;
  const rMinSafe = grooveOuter + Math.max(0.08, 0.16 * scale);
  const rMaxSafe = tileSize * 0.401;
  const band = rMaxSafe - rMinSafe;
  if (band <= 0.08) {
    return;
  }

  ctx.save();
  try {
    safeSetLineDash(ctx, EMPTY_LINE_DASH);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'bevel';

    if (resolvedFloor === 2) {
      // 2F (Broken Stele Cloister): Stepped weathered ancient-stele square corner lugs with an
      // asymmetric chipped fracture notch in the NE corner (dx > 0, dy < 0) + celadon moss ticks.
      const rPolyIn = rMinSafe * PEDESTAL_INV_COS8 + 0.01;
      const rPolyInNe = rMinSafe * PEDESTAL_INV_COS6 + 0.01;
      const rShoulder = rPolyIn + (rMaxSafe - rPolyIn) * 0.54;
      const rChip = rPolyInNe + (rMaxSafe - rPolyInNe) * 0.34;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.72);
      ctx.fillStyle = p.wallShadowInk;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        if (q === 3) {
          // Asymmetric broken-stele NE corner lug (chipped along the upper bevel).
          ctx.moveTo(cx + sx * rPolyInNe * PEDESTAL_C29, cy + sy * rPolyInNe * PEDESTAL_S29);
          ctx.lineTo(cx + sx * rShoulder * PEDESTAL_C29, cy + sy * rShoulder * PEDESTAL_S29);
          ctx.lineTo(cx + sx * rMaxSafe * PEDESTAL_C36, cy + sy * rMaxSafe * PEDESTAL_S36);
          ctx.lineTo(cx + sx * rChip * PEDESTAL_S41, cy + sy * rChip * PEDESTAL_C41);
          ctx.lineTo(cx + sx * rPolyInNe * PEDESTAL_S38, cy + sy * rPolyInNe * PEDESTAL_C38);
          ctx.lineTo(cx + sx * rPolyInNe * PEDESTAL_C41, cy + sy * rPolyInNe * PEDESTAL_S41);
          ctx.closePath();
        } else {
          ctx.moveTo(cx + sx * rPolyIn * PEDESTAL_C29, cy + sy * rPolyIn * PEDESTAL_S29);
          ctx.lineTo(cx + sx * rShoulder * PEDESTAL_C29, cy + sy * rShoulder * PEDESTAL_S29);
          ctx.lineTo(cx + sx * rMaxSafe * PEDESTAL_C38, cy + sy * rMaxSafe * PEDESTAL_S38);
          ctx.lineTo(cx + sx * rMaxSafe * PEDESTAL_S38, cy + sy * rMaxSafe * PEDESTAL_C38);
          ctx.lineTo(cx + sx * rShoulder * PEDESTAL_S29, cy + sy * rShoulder * PEDESTAL_C29);
          ctx.lineTo(cx + sx * rPolyIn * PEDESTAL_S29, cy + sy * rPolyIn * PEDESTAL_C29);
          ctx.lineTo(cx + sx * rPolyIn * PEDESTAL_C45, cy + sy * rPolyIn * PEDESTAL_C45);
          ctx.closePath();
        }
      }
      ctx.fill();

      const rimLw = Math.min(band * 0.42, Math.max(0.55, 1.0 * scale));
      const rimHw = rimLw * 0.5;
      const rCrest = rMaxSafe - rimHw - 0.02;
      const rEdgeIn = (rMinSafe + rimHw + 0.02) * PEDESTAL_INV_COS7;
      const rShStroke = rEdgeIn + (rCrest - rEdgeIn) * 0.36;
      const rChipStroke = rEdgeIn + (rCrest - rEdgeIn) * 0.22;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.58);
      ctx.strokeStyle = p.wallTrimStrong;
      ctx.lineWidth = rimLw;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        if (q === 3) {
          ctx.moveTo(cx + sx * rShStroke * PEDESTAL_C29, cy + sy * rShStroke * PEDESTAL_S29);
          ctx.lineTo(cx + sx * rCrest * PEDESTAL_C36, cy + sy * rCrest * PEDESTAL_S36);
          ctx.lineTo(cx + sx * rChipStroke * PEDESTAL_S41, cy + sy * rChipStroke * PEDESTAL_C41);
        } else {
          ctx.moveTo(cx + sx * rShStroke * PEDESTAL_C29, cy + sy * rShStroke * PEDESTAL_S29);
          ctx.lineTo(cx + sx * rCrest * PEDESTAL_C38, cy + sy * rCrest * PEDESTAL_S38);
          ctx.lineTo(cx + sx * rCrest * PEDESTAL_S38, cy + sy * rCrest * PEDESTAL_C38);
          ctx.lineTo(cx + sx * rShStroke * PEDESTAL_S29, cy + sy * rShStroke * PEDESTAL_C29);
        }
      }
      ctx.stroke();

      const mossLw = Math.min(band * 0.26, Math.max(0.5, 0.78 * scale));
      const mossHw = mossLw * 0.5;
      const rMossIn = rMinSafe + mossHw + 0.05;
      const rMossOut = rMaxSafe - mossHw - 0.05;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.3);
      ctx.strokeStyle = STELE_PEDESTAL_MOSS_MID;
      ctx.lineWidth = mossLw;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        if (q === 3) {
          ctx.moveTo(cx + sx * rMossIn * PEDESTAL_S41, cy + sy * rMossIn * PEDESTAL_C41);
          ctx.lineTo(cx + sx * rMossOut * PEDESTAL_S38, cy + sy * rMossOut * PEDESTAL_C38);
        } else {
          ctx.moveTo(cx + sx * rMossIn * PEDESTAL_C32, cy + sy * rMossIn * PEDESTAL_S32);
          ctx.lineTo(cx + sx * rMossOut * PEDESTAL_C35, cy + sy * rMossOut * PEDESTAL_S35);
        }
      }
      ctx.stroke();
    } else if (resolvedFloor === 3) {
      // 3F (Warden's Seal Court): Chamfered antique-bronze L-bracket corner mounts + bronze rivets.
      const rPolyIn = rMinSafe * PEDESTAL_INV_COS7 + 0.01;
      const rWing = rPolyIn + (rMaxSafe - rPolyIn) * 0.44;
      const rMidOuter = rPolyIn + (rMaxSafe - rPolyIn) * 0.82;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.72);
      ctx.fillStyle = p.wallShadowInk;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        ctx.moveTo(cx + sx * rPolyIn * PEDESTAL_C31, cy + sy * rPolyIn * PEDESTAL_S31);
        ctx.lineTo(cx + sx * rWing * PEDESTAL_C31, cy + sy * rWing * PEDESTAL_S31);
        ctx.lineTo(cx + sx * rMidOuter * PEDESTAL_C41, cy + sy * rMidOuter * PEDESTAL_S41);
        ctx.lineTo(cx + sx * rMaxSafe * PEDESTAL_C45, cy + sy * rMaxSafe * PEDESTAL_C45);
        ctx.lineTo(cx + sx * rMidOuter * PEDESTAL_S41, cy + sy * rMidOuter * PEDESTAL_C41);
        ctx.lineTo(cx + sx * rWing * PEDESTAL_S31, cy + sy * rWing * PEDESTAL_C31);
        ctx.lineTo(cx + sx * rPolyIn * PEDESTAL_S31, cy + sy * rPolyIn * PEDESTAL_C31);
        ctx.lineTo(cx + sx * rPolyIn * PEDESTAL_C45, cy + sy * rPolyIn * PEDESTAL_C45);
        ctx.closePath();
      }
      ctx.fill();

      const bracketLw = Math.min(band * 0.42, Math.max(0.55, 1.05 * scale));
      const bhw = bracketLw * 0.5;
      const dCorner = 0.5 * (-bhw + Math.sqrt(2 * rMaxSafe * rMaxSafe - bhw * bhw)) - 0.02;
      const yIn = dCorner - bhw;
      const rInTarget = rMinSafe + 0.04;
      const xSafe = yIn >= rInTarget ? 0 : Math.sqrt(rInTarget * rInTarget - yIn * yIn);
      const arm = Math.max(0, (dCorner - xSafe) * 0.88);
      const rSideEdge = (rMinSafe + bhw + 0.02) * PEDESTAL_INV_COS6;
      const rSideOut = rMaxSafe - bhw - 0.02;
      const rSideMid = rSideEdge + (rSideOut - rSideEdge) * 0.52;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.68);
      ctx.strokeStyle = p.wallTrimStrong;
      ctx.lineWidth = bracketLw;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        if (arm > 0.05) {
          ctx.moveTo(cx + sx * (dCorner - arm), cy + sy * dCorner);
          ctx.lineTo(cx + sx * dCorner, cy + sy * dCorner);
          ctx.moveTo(cx + sx * dCorner, cy + sy * (dCorner - arm));
          ctx.lineTo(cx + sx * dCorner, cy + sy * dCorner);
        }
        ctx.moveTo(cx + sx * rSideMid * PEDESTAL_C32, cy + sy * rSideMid * PEDESTAL_S32);
        ctx.lineTo(cx + sx * rSideOut * PEDESTAL_C38, cy + sy * rSideOut * PEDESTAL_S38);
        ctx.moveTo(cx + sx * rSideMid * PEDESTAL_S32, cy + sy * rSideMid * PEDESTAL_C32);
        ctx.lineTo(cx + sx * rSideOut * PEDESTAL_S38, cy + sy * rSideOut * PEDESTAL_C38);
      }
      ctx.stroke();

      const studIn = rMinSafe + band * 0.16;
      const studOut = rMaxSafe - band * 0.16;
      const studMid = (studIn + studOut) * 0.5;
      const studTang = band * 0.42;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.74);
      ctx.fillStyle = p.accentMid;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        const ux = sx * PEDESTAL_C45;
        const uy = sy * PEDESTAL_C45;
        const tx = -uy;
        const ty = ux;
        ctx.moveTo(cx + ux * studOut, cy + uy * studOut);
        ctx.lineTo(cx + ux * studMid + tx * studTang, cy + uy * studMid + ty * studTang);
        ctx.lineTo(cx + ux * studIn, cy + uy * studIn);
        ctx.lineTo(cx + ux * studMid - tx * studTang, cy + uy * studMid - ty * studTang);
        ctx.closePath();
      }
      ctx.fill();
    } else if (resolvedFloor === 4) {
      // 4F (Corroding Abyss Aqueduct): Pure-stone bluestone chamfered spillway sluice lugs
      // (strictly stone hues only — never uses corrode-tide accentMid/accentBright).
      const rPolyIn = rMinSafe * PEDESTAL_INV_COS6 + 0.01;
      const rStep = rPolyIn + (rMaxSafe - rPolyIn) * 0.56;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.78);
      ctx.fillStyle = p.crackInk;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        ctx.moveTo(cx + sx * rPolyIn * PEDESTAL_C29, cy + sy * rPolyIn * PEDESTAL_S29);
        ctx.lineTo(cx + sx * rStep * PEDESTAL_C29, cy + sy * rStep * PEDESTAL_S29);
        ctx.lineTo(cx + sx * rMaxSafe * PEDESTAL_C37, cy + sy * rMaxSafe * PEDESTAL_S37);
        ctx.lineTo(cx + sx * rMaxSafe * PEDESTAL_S37, cy + sy * rMaxSafe * PEDESTAL_C37);
        ctx.lineTo(cx + sx * rStep * PEDESTAL_S29, cy + sy * rStep * PEDESTAL_C29);
        ctx.lineTo(cx + sx * rPolyIn * PEDESTAL_S29, cy + sy * rPolyIn * PEDESTAL_C29);
        ctx.lineTo(cx + sx * rPolyIn * PEDESTAL_S39, cy + sy * rPolyIn * PEDESTAL_C39);
        ctx.lineTo(cx + sx * rPolyIn * PEDESTAL_C39, cy + sy * rPolyIn * PEDESTAL_S39);
        ctx.closePath();
      }
      ctx.fill();

      const barLw = Math.min(band * 0.42, Math.max(0.55, 1.0 * scale));
      const barHw = barLw * 0.5;
      const rBarIn = rMinSafe + 0.03;
      const rBarOut = Math.sqrt(rMaxSafe * rMaxSafe - barHw * barHw) - 0.03;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.72);
      ctx.strokeStyle = p.wallTrimSubtle;
      ctx.lineWidth = barLw;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        ctx.moveTo(cx + sx * rBarIn * PEDESTAL_C36, cy + sy * rBarIn * PEDESTAL_S36);
        ctx.lineTo(cx + sx * rBarOut * PEDESTAL_C36, cy + sy * rBarOut * PEDESTAL_S36);
        ctx.moveTo(cx + sx * rBarIn * PEDESTAL_C45, cy + sy * rBarIn * PEDESTAL_C45);
        ctx.lineTo(cx + sx * rBarOut * PEDESTAL_C45, cy + sy * rBarOut * PEDESTAL_C45);
        ctx.moveTo(cx + sx * rBarIn * PEDESTAL_S36, cy + sy * rBarIn * PEDESTAL_C36);
        ctx.lineTo(cx + sx * rBarOut * PEDESTAL_S36, cy + sy * rBarOut * PEDESTAL_C36);
      }
      ctx.stroke();

      const lipLw = Math.min(band * 0.38, Math.max(0.5, 0.95 * scale));
      const lipHw = lipLw * 0.5;
      const rLipOuter = rMaxSafe - lipHw - 0.02;
      const rLipIn = (rMinSafe + lipHw + 0.02) * PEDESTAL_INV_COS7;
      const rLipSide = rLipIn + (rLipOuter - rLipIn) * 0.42;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.62);
      ctx.strokeStyle = p.wallTrimStrong;
      ctx.lineWidth = lipLw;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        ctx.moveTo(cx + sx * rLipSide * PEDESTAL_C30, cy + sy * rLipSide * PEDESTAL_S30);
        ctx.lineTo(cx + sx * rLipOuter * PEDESTAL_C38, cy + sy * rLipOuter * PEDESTAL_S38);
        ctx.lineTo(cx + sx * rLipOuter * PEDESTAL_S38, cy + sy * rLipOuter * PEDESTAL_C38);
        ctx.lineTo(cx + sx * rLipSide * PEDESTAL_S30, cy + sy * rLipSide * PEDESTAL_C30);
      }
      ctx.stroke();
    } else {
      // 5F (Resonant Bell Gallery): Amethyst-silver concentric acoustic arc wings + micro-diamond
      // tuning studs + >=32px LOD-gated companion amethyst echo arcs.
      const shadowArcLw = Math.min(band * 0.54, Math.max(0.65, 1.3 * scale));
      const rShadowArc = rMinSafe + shadowArcLw * 0.5 + band * 0.08;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.72);
      ctx.strokeStyle = p.wallShadowInk;
      ctx.lineWidth = shadowArcLw;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const qBase = q * (Math.PI * 0.5);
        const startX =
          q === 0
            ? PEDESTAL_ARC_C0
            : q === 1
              ? -PEDESTAL_ARC_S0
              : q === 2
                ? -PEDESTAL_ARC_C0
                : PEDESTAL_ARC_S0;
        const startY =
          q === 0
            ? PEDESTAL_ARC_S0
            : q === 1
              ? PEDESTAL_ARC_C0
              : q === 2
                ? -PEDESTAL_ARC_S0
                : -PEDESTAL_ARC_C0;
        ctx.moveTo(cx + rShadowArc * startX, cy + rShadowArc * startY);
        ctx.arc(cx, cy, rShadowArc, qBase + PEDESTAL_ARC_PAD, qBase + Math.PI * 0.5 - PEDESTAL_ARC_PAD);
      }
      ctx.stroke();

      const mainArcLw = Math.min(band * 0.38, Math.max(0.55, 1.0 * scale));
      const rMainArc = rMaxSafe - mainArcLw * 0.5 - band * 0.08;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.68);
      ctx.strokeStyle = p.wallTrimStrong;
      ctx.lineWidth = mainArcLw;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const qBase = q * (Math.PI * 0.5);
        const startX =
          q === 0
            ? PEDESTAL_ARC_C0
            : q === 1
              ? -PEDESTAL_ARC_S0
              : q === 2
                ? -PEDESTAL_ARC_C0
                : PEDESTAL_ARC_S0;
        const startY =
          q === 0
            ? PEDESTAL_ARC_S0
            : q === 1
              ? PEDESTAL_ARC_C0
              : q === 2
                ? -PEDESTAL_ARC_S0
                : -PEDESTAL_ARC_C0;
        ctx.moveTo(cx + rMainArc * startX, cy + rMainArc * startY);
        ctx.arc(cx, cy, rMainArc, qBase + PEDESTAL_ARC_PAD, qBase + Math.PI * 0.5 - PEDESTAL_ARC_PAD);
      }
      ctx.stroke();

      if (tileSize >= PEDESTAL_ECHO_MIN_TILE_SIZE) {
        const echoArcLw = Math.min(band * 0.28, Math.max(0.55, 0.8 * scale));
        const rEchoArc = rMinSafe + echoArcLw * 0.5 + band * 0.06;

        writeSafeGlobalAlpha(ctx, baseAlpha * 0.56);
        ctx.strokeStyle = p.accentMid;
        ctx.lineWidth = echoArcLw;
        ctx.beginPath();
        for (let q = 0; q < 4; q += 1) {
          const qBase = q * (Math.PI * 0.5);
          const startX =
            q === 0
              ? PEDESTAL_ECHO_C0
              : q === 1
                ? -PEDESTAL_ECHO_S0
                : q === 2
                  ? -PEDESTAL_ECHO_C0
                  : PEDESTAL_ECHO_S0;
          const startY =
            q === 0
              ? PEDESTAL_ECHO_S0
              : q === 1
                ? PEDESTAL_ECHO_C0
                : q === 2
                  ? -PEDESTAL_ECHO_S0
                  : -PEDESTAL_ECHO_C0;
          ctx.moveTo(cx + rEchoArc * startX, cy + rEchoArc * startY);
          ctx.arc(
            cx,
            cy,
            rEchoArc,
            qBase + PEDESTAL_ECHO_PAD,
            qBase + Math.PI * 0.5 - PEDESTAL_ECHO_PAD,
          );
        }
        ctx.stroke();
      }

      const studIn = rMinSafe + band * 0.14;
      const studOut = rMaxSafe - band * 0.14;
      const studMid = (studIn + studOut) * 0.5;
      const studTang = band * 0.45;

      writeSafeGlobalAlpha(ctx, baseAlpha * 0.82);
      ctx.fillStyle = p.wallTrimStrong;
      ctx.beginPath();
      for (let q = 0; q < 4; q += 1) {
        const sx = q === 0 || q === 3 ? 1 : -1;
        const sy = q === 0 || q === 1 ? 1 : -1;
        const ux = sx * PEDESTAL_C45;
        const uy = sy * PEDESTAL_C45;
        const tx = -uy;
        const ty = ux;
        ctx.moveTo(cx + ux * studOut, cy + uy * studOut);
        ctx.lineTo(cx + ux * studMid + tx * studTang, cy + uy * studMid + ty * studTang);
        ctx.lineTo(cx + ux * studIn, cy + uy * studIn);
        ctx.lineTo(cx + ux * studMid - tx * studTang, cy + uy * studMid - ty * studTang);
        ctx.closePath();
      }
      ctx.fill();
    }
  } finally {
    writeSafeGlobalAlpha(ctx, baseAlpha);
    ctx.restore();
  }
}

export function drawFloorRoomSeal(
  ctx: CanvasRenderingContext2D,
  tile: TileRenderInput,
  x: number,
  y: number,
  size: number,
  timeSec: number = 0,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    tile === null ||
    tile === undefined ||
    typeof tile !== 'object' ||
    !hasSafeFiniteTileRect(x, y, size)
  ) {
    return;
  }

  let marker: ActiveRoomMarker;
  let fog: unknown;
  let gridX: number;
  let gridY: number;
  let floor: number | undefined;
  try {
    const rawMarker: unknown = tile.marker;
    if (!hasKnownRoomMarkerStyle(rawMarker)) {
      return;
    }
    marker = rawMarker;
    fog = tile.fog;
    gridX = tile.gridX;
    gridY = tile.gridY;
    floor = tile.floor;
  } catch {
    return;
  }

  const style = MARKER_SEAL_STYLES[marker];
  if (style === undefined) {
    return;
  }
  const safeT = normalizeTime(timeSec);
  const scale = size / TILE_METRICS.size;
  const cx = x + size * 0.5;
  const cy = y + size * 0.5;
  const ringR = size * 0.34;
  const isVisible = fog === 'visible';
  const pulses = style.glowColor !== undefined;
  const isPulsing = pulses && isVisible;
  const phase = getVisualPhase('marker', gridX, gridY);
  const pulse = isPulsing ? 0.5 + 0.5 * Math.sin(safeT * 2.2 + phase) : 0;
  const theme = getFloorTheme(floor);

  const sealBaseAlpha = readSafeGlobalAlpha(ctx);
  ctx.save();
  try {
    safeSetLineDash(ctx, EMPTY_LINE_DASH);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    // Soft pulsing aura beneath exit and boss seals (reuses cached lantern glow for amber exit seals).
    if (style.glowColor !== undefined && isVisible) {
      const auraR = Math.max(1, size * (0.41 + 0.05 * pulse));
      const canDrawImage = typeof ctx.drawImage === 'function';
      const cachedGlow =
        style.glowColor === PALETTE.amberPrimary && canDrawImage ? getLanternGlowSprite() : null;
      let drewCachedGlow = false;
      if (cachedGlow !== null && canDrawImage) {
        writeSafeGlobalAlpha(ctx, sealBaseAlpha * (0.42 + 0.34 * pulse));
        try {
          ctx.drawImage(cachedGlow, cx - auraR, cy - auraR, auraR * 2, auraR * 2);
          drewCachedGlow = true;
        } catch {
          drewCachedGlow = false;
        } finally {
          writeSafeGlobalAlpha(ctx, sealBaseAlpha);
        }
      }
      if (!drewCachedGlow) {
        const aura = safeCreateRadialGradient(ctx, cx, cy, ringR * 0.25, cx, cy, auraR);
        if (aura !== null) {
          let stopsOk = false;
          try {
            aura.addColorStop(0, withAlpha(style.glowColor, 0.3));
            aura.addColorStop(0.65, withAlpha(style.glowColor, 0.12));
            aura.addColorStop(1, withAlpha(style.glowColor, 0));
            stopsOk = true;
          } catch {
            stopsOk = false;
          }
          if (stopsOk) {
            writeSafeGlobalAlpha(ctx, sealBaseAlpha * (0.52 + 0.48 * pulse));
            try {
              ctx.fillStyle = aura;
              ctx.beginPath();
              ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
              ctx.fill();
            } finally {
              writeSafeGlobalAlpha(ctx, sealBaseAlpha);
            }
          }
        }
      }
    }

    // Floor-coupled architectural stone pedestal framing special-room floor seals on Floors 2–5
    // (1F stays 0-ULP unchanged; boss/entrance/encounter/trap and <24px tiles are strictly 0-op).
    if (
      theme.floor !== 1 &&
      size >= FLOOR_SEAL_PEDESTAL_MIN_TILE_SIZE &&
      isPedestalSpecialMarker(marker)
    ) {
      drawFloorCoupledSealPedestal(ctx, theme.floor, cx, cy, size);
    }

    // Recessed circular stone medallion well carved into the flagstone.
    ctx.fillStyle = withAlpha(theme.palette.abyssBg, 0.34);
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.fill();

    // Engraved outer stone groove + subtle bevel rim.
    ctx.strokeStyle = withAlpha(theme.palette.abyssBg, 0.72);
    ctx.lineWidth = Math.max(1.4, 2.0 * scale);
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = withAlpha(theme.palette.wallTrimSubtle, 0.44);
    ctx.lineWidth = Math.max(0.85, 1.0 * scale);
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, ringR - 1.2 * scale), 0, Math.PI * 2);
    ctx.stroke();

    // Semantic inlaid ring inside the engraved stone groove.
    if (isPulsing) {
      writeSafeGlobalAlpha(ctx, sealBaseAlpha * (0.44 + 0.38 * pulse));
      ctx.strokeStyle = style.ringAccent;
    } else {
      ctx.strokeStyle = withAlpha(style.ringAccent, pulses ? 0.44 : 0.48);
    }
    ctx.lineWidth = Math.max(1, 1.15 * scale);
    ctx.beginPath();
    ctx.arc(cx, cy, ringR * 0.85, 0, Math.PI * 2);
    ctx.stroke();
    if (isPulsing) {
      writeSafeGlobalAlpha(ctx, sealBaseAlpha);
    }

    // Four subtle cardinal bronze astrolabe ticks.
    const tickInner = ringR * 0.84;
    const tickOuter = ringR * 1.04;
    if (isPulsing) {
      writeSafeGlobalAlpha(ctx, sealBaseAlpha * (0.56 + 0.32 * pulse));
      ctx.strokeStyle = style.ringAccent;
    } else {
      ctx.strokeStyle = withAlpha(style.ringAccent, pulses ? 0.56 : 0.42);
    }
    ctx.lineWidth = Math.max(1, 1.15 * scale);
    ctx.beginPath();
    ctx.moveTo(cx, cy - tickOuter);
    ctx.lineTo(cx, cy - tickInner);
    ctx.moveTo(cx, cy + tickInner);
    ctx.lineTo(cx, cy + tickOuter);
    ctx.moveTo(cx - tickOuter, cy);
    ctx.lineTo(cx - tickInner, cy);
    ctx.moveTo(cx + tickInner, cy);
    ctx.lineTo(cx + tickOuter, cy);
    ctx.stroke();
    if (isPulsing) {
      writeSafeGlobalAlpha(ctx, sealBaseAlpha);
    }

    // Boss seal gains an additional segmented amber outer crest ring.
    if (marker === 'boss') {
      const outerR = Math.min(size * 0.46, ringR * (1.16 + 0.04 * pulse));
      if (isPulsing) {
        writeSafeGlobalAlpha(ctx, sealBaseAlpha * (0.35 + 0.35 * pulse));
        ctx.strokeStyle = PALETTE.amberBright;
      } else {
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.35);
      }
      ctx.lineWidth = Math.max(1, 1.2 * scale);
      const segmentSpan = Math.PI * 0.28;
      for (let i = 0; i < 4; i++) {
        const start = i * (Math.PI * 0.5) + Math.PI * 0.11;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, start, start + segmentSpan);
        ctx.stroke();
      }
      if (isPulsing) {
        writeSafeGlobalAlpha(ctx, sealBaseAlpha);
      }
    }

    // Centered shared room emblem (omit color override so multi-tone emblems like boss keep their amber core).
    // Mirror drawWallRoomSeal's compact scaling guard when rawEmblemSize < 12 (emblems.ts expands coordinates
    // in compact mode) and relax the 1.35px stroke floor for small tiles (< 30px) while keeping >= 30px bit-identical.
    const rawEmblemSize = size * 0.48;
    const isCompactFloorEmblem = rawEmblemSize < 12;
    const emblemSize = isCompactFloorEmblem
      ? size < 16
        ? size * 0.31
        : size * 0.35
      : rawEmblemSize;
    SCRATCH_ROOM_MARKER_OPTS.lineWidth =
      size < 16
        ? Math.max(0.7, 1.7 * scale)
        : size < 30
          ? Math.max(0.9, 1.7 * scale)
          : Math.max(1.35, 1.7 * scale);
    if (
      typeof ctx.translate === 'function' &&
      (marker !== 'vault' || typeof ctx.strokeRect === 'function')
    ) {
      drawRoomMarker(ctx, marker, cx, cy, emblemSize, SCRATCH_ROOM_MARKER_OPTS);
    }
  } finally {
    writeSafeGlobalAlpha(ctx, sealBaseAlpha);
    ctx.restore();
  }
}

function traceWallSecretFissures(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  offX: number,
  offY: number,
): void {
  // Four radial masonry fracture forks radiating from the compact wall-cap bezel (0.50, 0.30, r=0.21)
  // strictly inside x in [0.12, 0.88] * size and y in [0.10, 0.50] * size (clear of the ~0.538..0.551
  // stroked sconce eaves miter peak — unstroked apex 0.5614 — and the 0.68 cliff face).
  ctx.beginPath();
  // Upper-left fracture + short mortar spur
  ctx.moveTo(x + size * 0.33 + offX, y + size * 0.19 + offY);
  ctx.lineTo(x + size * 0.21 + offX, y + size * 0.15 + offY);
  ctx.lineTo(x + size * 0.13 + offX, y + size * 0.1 + offY);
  ctx.moveTo(x + size * 0.21 + offX, y + size * 0.15 + offY);
  ctx.lineTo(x + size * 0.16 + offX, y + size * 0.23 + offY);

  // Upper-right fracture + short mortar spur
  ctx.moveTo(x + size * 0.68 + offX, y + size * 0.21 + offY);
  ctx.lineTo(x + size * 0.8 + offX, y + size * 0.14 + offY);
  ctx.lineTo(x + size * 0.88 + offX, y + size * 0.11 + offY);
  ctx.moveTo(x + size * 0.8 + offX, y + size * 0.14 + offY);
  ctx.lineTo(x + size * 0.85 + offX, y + size * 0.22 + offY);

  // Lower-left fracture (clamped strictly <= 0.50 * size)
  ctx.moveTo(x + size * 0.32 + offX, y + size * 0.39 + offY);
  ctx.lineTo(x + size * 0.21 + offX, y + size * 0.46 + offY);
  ctx.lineTo(x + size * 0.12 + offX, y + size * 0.5 + offY);

  // Lower-right fracture (clamped strictly <= 0.50 * size)
  ctx.moveTo(x + size * 0.67 + offX, y + size * 0.4 + offY);
  ctx.lineTo(x + size * 0.78 + offX, y + size * 0.45 + offY);
  ctx.lineTo(x + size * 0.87 + offX, y + size * 0.5 + offY);
  ctx.stroke();
}

export function drawWallRoomSeal(
  ctx: CanvasRenderingContext2D,
  tile: TileRenderInput,
  x: number,
  y: number,
  size: number,
  timeSec: number = 0,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    tile === null ||
    tile === undefined ||
    typeof tile !== 'object' ||
    !hasSafeFiniteTileRect(x, y, size)
  ) {
    return;
  }

  let marker: ActiveRoomMarker;
  let fog: unknown;
  let gridX: number;
  let gridY: number;
  let floor: number | undefined;
  try {
    const rawMarker: unknown = tile.marker;
    if (!hasKnownRoomMarkerStyle(rawMarker)) {
      return;
    }
    marker = rawMarker;
    fog = tile.fog;
    gridX = tile.gridX;
    gridY = tile.gridY;
    floor = tile.floor;
  } catch {
    return;
  }

  const style = MARKER_SEAL_STYLES[marker];
  if (style === undefined) {
    return;
  }

  const safeT = normalizeTime(timeSec);
  const scale = size / TILE_METRICS.size;
  const cx = x + size * 0.5;
  const cy = y + size * 0.3;
  const r = size * 0.21;
  const isVisible = fog === 'visible';
  const pulses = style.glowColor !== undefined;
  const phase = getVisualPhase('marker', gridX, gridY);
  const pulse = pulses && isVisible ? 0.5 + 0.5 * Math.sin(safeT * 2.2 + phase) : 0;
  const theme = getFloorTheme(floor);

  const baseAlpha = readSafeGlobalAlpha(ctx);
  ctx.save();
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    safeSetLineDash(ctx, EMPTY_LINE_DASH);

    // Soft compact pulsing aura strictly inside the raised wall cap for pulsing markers (`exit`, `boss`).
    // Modulates globalAlpha with constant color stops so continuous pulse floats never churn WITH_ALPHA_CACHE.
    if (style.glowColor !== undefined && isVisible) {
      const auraR = size * (0.21 + 0.02 * pulse);
      if (auraR > 0.5) {
        const canDrawImage = typeof ctx.drawImage === 'function';
        const cachedGlow =
          style.glowColor === PALETTE.amberPrimary && canDrawImage ? getLanternGlowSprite() : null;
        let drewCachedGlow = false;
        if (cachedGlow !== null && canDrawImage) {
          writeSafeGlobalAlpha(ctx, baseAlpha * (0.42 + 0.34 * pulse));
          try {
            ctx.drawImage(cachedGlow, cx - auraR, cy - auraR, auraR * 2, auraR * 2);
            drewCachedGlow = true;
          } catch {
            drewCachedGlow = false;
          } finally {
            writeSafeGlobalAlpha(ctx, baseAlpha);
          }
        }
        if (!drewCachedGlow) {
          const aura = safeCreateRadialGradient(ctx, cx, cy, r * 0.25, cx, cy, auraR);
          if (aura !== null) {
            let stopsOk = false;
            try {
              aura.addColorStop(0, withAlpha(style.glowColor, 0.3));
              aura.addColorStop(0.65, withAlpha(style.glowColor, 0.12));
              aura.addColorStop(1, withAlpha(style.glowColor, 0));
              stopsOk = true;
            } catch {
              stopsOk = false;
            }
            if (stopsOk) {
              writeSafeGlobalAlpha(ctx, baseAlpha * (0.52 + 0.48 * pulse));
              try {
                ctx.fillStyle = aura;
                ctx.beginPath();
                ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
                ctx.fill();
              } finally {
                writeSafeGlobalAlpha(ctx, baseAlpha);
              }
            }
          }
        }
      }
    }

    // Unrevealed cracked secret wall: widened dark masonry fracture cleft + luminous jade bevel glint
    // etched cleanly into the raised wall cap (strictly inside y <= 0.50*size, clearing sconce & cliff).
    if (marker === 'secret') {
      ctx.strokeStyle = withAlpha(theme.palette.crackInk, 0.94);
      ctx.lineWidth = Math.max(1.1, 1.65 * scale);
      traceWallSecretFissures(ctx, x, y, size, 0, 0);

      const glintOffY = -0.45 * scale;
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, isVisible ? 0.78 : 0.66);
      ctx.lineWidth = Math.max(0.7, 0.95 * scale);
      traceWallSecretFissures(ctx, x, y, size, 0, glintOffY);
    }

    // Deep recessed circular dark socket set into the raised stone cap for >= AA emblem contrast across 1F–5F.
    ctx.fillStyle = withAlpha(theme.palette.abyssBg, 0.56);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // Engraved outer stone bezel groove + inner moonlit bevel lip.
    ctx.strokeStyle = withAlpha(theme.palette.abyssBg, 0.78);
    ctx.lineWidth = Math.max(0.7, 1.6 * scale);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    const innerBevelR = r - 0.85 * scale;
    if (innerBevelR > 0.5) {
      ctx.strokeStyle = withAlpha(theme.palette.wallTrimSubtle, 0.48);
      ctx.lineWidth = Math.max(0.65, 0.9 * scale);
      ctx.beginPath();
      ctx.arc(cx, cy, innerBevelR, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Semantic inlaid ring inside the compact wall bezel (pulsing markers modulate globalAlpha for zero cache churn).
    const inlayR = r * 0.9;
    if (inlayR > 0.5) {
      ctx.lineWidth = Math.max(0.7, 1.05 * scale);
      if (pulses && isVisible) {
        ctx.strokeStyle = style.ringAccent;
        writeSafeGlobalAlpha(ctx, baseAlpha * (0.44 + 0.38 * pulse));
      } else {
        ctx.strokeStyle = withAlpha(style.ringAccent, pulses ? 0.44 : 0.56);
      }
      ctx.beginPath();
      ctx.arc(cx, cy, inlayR, 0, Math.PI * 2);
      ctx.stroke();
      if (pulses && isVisible) {
        writeSafeGlobalAlpha(ctx, baseAlpha);
      }
    }

    if (marker !== 'secret') {
      // Four compact cardinal ticks for non-secret wall markers (strictly within cy +/- r*1.04 <= 0.52*size).
      const tickInner = r * 0.88;
      const tickOuter = r * 1.04;
      ctx.lineWidth = Math.max(0.7, 1.0 * scale);
      if (pulses && isVisible) {
        ctx.strokeStyle = style.ringAccent;
        writeSafeGlobalAlpha(ctx, baseAlpha * (0.56 + 0.32 * pulse));
      } else {
        ctx.strokeStyle = withAlpha(style.ringAccent, pulses ? 0.56 : 0.44);
      }
      ctx.beginPath();
      ctx.moveTo(cx, cy - tickOuter);
      ctx.lineTo(cx, cy - tickInner);
      ctx.moveTo(cx, cy + tickInner);
      ctx.lineTo(cx, cy + tickOuter);
      ctx.moveTo(cx - tickOuter, cy);
      ctx.lineTo(cx - tickInner, cy);
      ctx.moveTo(cx + tickInner, cy);
      ctx.lineTo(cx + tickOuter, cy);
      ctx.stroke();
      if (pulses && isVisible) {
        writeSafeGlobalAlpha(ctx, baseAlpha);
      }
    }

    if (marker === 'boss') {
      const outerR = Math.min(size * 0.228, r * (1.06 + 0.02 * pulse));
      ctx.lineWidth = Math.max(0.65, 1.05 * scale);
      if (isVisible) {
        ctx.strokeStyle = PALETTE.amberBright;
        writeSafeGlobalAlpha(ctx, baseAlpha * (0.35 + 0.35 * pulse));
      } else {
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.35);
      }
      const segmentSpan = Math.PI * 0.28;
      for (let i = 0; i < 4; i += 1) {
        const start = i * (Math.PI * 0.5) + Math.PI * 0.11;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, start, start + segmentSpan);
        ctx.stroke();
      }
      if (isVisible) {
        writeSafeGlobalAlpha(ctx, baseAlpha);
      }
    }

    // Centered shared room emblem fitted strictly inside the circular bezel inlay ring.
    // When rawEmblemSize < 12, emblems.ts enables compact expanded coordinates (~1.01*r); tighten
    // diameter & stroke so every marker (including square 'vault' & 'secret') clears inlayR at 20..38px.
    const rawEmblemSize = r * 1.48;
    const isCompactWallEmblem = rawEmblemSize < 12;
    const emblemSize = isCompactWallEmblem
      ? size < 16
        ? r * 0.86
        : size < 20
          ? r * 0.98
          : r * 1.1
      : rawEmblemSize;
    SCRATCH_ROOM_MARKER_OPTS.lineWidth = isCompactWallEmblem
      ? size < 16
        ? Math.max(0.62, 1.4 * scale)
        : Math.max(0.85, 1.4 * scale)
      : Math.max(1.0, 1.4 * scale);
    if (
      typeof ctx.translate === 'function' &&
      (marker !== 'vault' || typeof ctx.strokeRect === 'function')
    ) {
      drawRoomMarker(ctx, marker, cx, cy, emblemSize, SCRATCH_ROOM_MARKER_OPTS);
    }
  } finally {
    writeSafeGlobalAlpha(ctx, baseAlpha);
    ctx.restore();
  }
}

export function drawLanternSconce(
  ctx: CanvasRenderingContext2D,
  tile: TileRenderInput,
  x: number,
  y: number,
  size: number,
  timeSec: number = 0,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    tile === null ||
    tile === undefined ||
    typeof tile !== 'object' ||
    !hasSafeFiniteTileRect(x, y, size)
  ) {
    return;
  }

  let rawFloor: number | undefined;
  let rawMarker: unknown;
  let walkable: boolean;
  let fog: unknown;
  let gridX: number;
  let gridY: number;
  try {
    rawFloor = tile.floor;
    rawMarker = tile.marker;
    walkable = Boolean(tile.walkable);
    fog = tile.fog;
    gridX = tile.gridX;
    gridY = tile.gridY;
  } catch {
    return;
  }

  const safeT = normalizeTime(timeSec);
  const floor = resolveFloorNumber(rawFloor);
  const theme = getFloorTheme(floor);
  const p = theme.palette;
  const scale = size / TILE_METRICS.size;
  const hasMarker = hasKnownRoomMarkerStyle(rawMarker);
  const compactMarkedFloor = walkable && hasMarker;
  const anchor = getLanternAnchor(walkable, x, y, size, hasMarker);
  const isVisible = fog === 'visible';
  const phase = getVisualPhase('lantern', gridX, gridY);
  const breath = isVisible ? Math.sin(safeT * 2.4 + phase) : 0;

  const lx = anchor.x;
  const ly = anchor.y;
  const halfW = size * (compactMarkedFloor ? 0.056 : 0.088);
  const halfH = size * (compactMarkedFloor ? 0.056 : 0.088);

  ctx.save();
  try {
    safeSetLineDash(ctx, EMPTY_LINE_DASH);

    // Compact local warm ember halo inside the tile (reuses cached glow sprite when available).
    if (isVisible) {
      let glowR = Math.max(
        1,
        size * (compactMarkedFloor ? 0.12 + 0.01 * breath : 0.24 + 0.025 * breath),
      );
      if (compactMarkedFloor && size < 15) {
        const distToCenter = Math.hypot(0.405, 0.405) * size;
        const bossMax =
          Math.min(size * 0.46, size * 0.34 * 1.2) + Math.max(1, 1.2 * scale) * 0.5;
        const maxGlowR = Math.max(1, distToCenter - bossMax - 0.05);
        if (glowR > maxGlowR) {
          glowR = maxGlowR;
        }
      }
      drawLanternLightPool(ctx, lx, ly, glowR, 0.36 + 0.05 * breath);
    }

    // Ground / sconce shadow.
    ctx.fillStyle = withAlpha(p.abyssBg, 0.62);
    fillScaledEllipse(ctx, lx, ly + halfH * 0.95, halfW * 1.12, halfH * 0.45);

    const housingLw = compactMarkedFloor
      ? Math.max(0.45, 0.65 * scale)
      : Math.max(0.8, 0.95 * scale);
    const roofLw = compactMarkedFloor
      ? Math.max(0.45, 0.6 * scale)
      : Math.max(0.8, 0.9 * scale);

    // Carved dark stone plinth base.
    ctx.fillStyle = p.wallShadowInk;
    ctx.fillRect(lx - halfW * 0.96, ly + halfH * 0.46, halfW * 1.92, halfH * 0.48);
    ctx.strokeStyle = withAlpha(p.wallTrimSubtle, 0.72);
    ctx.lineWidth = housingLw;
    strokeRectOrPath(ctx, lx - halfW * 0.96, ly + halfH * 0.46, halfW * 1.92, halfH * 0.48);

    // Carved stone lantern housing box (uses raised wallCap on Floors 2-5 for crisp relief against south wallFace).
    ctx.fillStyle = floor === 1 ? PALETTE.bgElevated : p.wallCap;
    ctx.fillRect(lx - halfW * 0.74, ly - halfH * 0.46, halfW * 1.48, halfH * 0.94);
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.75);
    ctx.lineWidth = housingLw;
    strokeRectOrPath(ctx, lx - halfW * 0.74, ly - halfH * 0.46, halfW * 1.48, halfH * 0.94);

    // Miniature upturned Eastern stone pavilion eaves cap.
    ctx.fillStyle = p.wallCap;
    ctx.beginPath();
    ctx.moveTo(lx, ly - halfH * 1.12);
    ctx.lineTo(lx + halfW * 1.16, ly - halfH * 0.42);
    ctx.lineTo(lx - halfW * 1.16, ly - halfH * 0.42);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = withAlpha(p.wallTrimStrong, 0.78);
    ctx.lineWidth = roofLw;
    if (compactMarkedFloor || size < 25) {
      const prevJoin = ctx.lineJoin;
      ctx.lineJoin = 'round';
      try {
        ctx.stroke();
      } finally {
        ctx.lineJoin = prevJoin;
      }
    } else {
      ctx.stroke();
    }

    // Glowing warm amber core: amberBright inside amberPrimary.
    const coreScale = 0.94 + 0.08 * breath;
    const outerCoreR = compactMarkedFloor
      ? Math.max(0.55, size * 0.036 * coreScale)
      : size < 20
        ? Math.max(0.65, size * 0.056 * coreScale)
        : Math.max(1.2, size * 0.056 * coreScale);
    const innerCoreR = compactMarkedFloor
      ? Math.max(0.35, size * 0.02 * coreScale)
      : size < 20
        ? Math.max(0.4, size * 0.03 * coreScale)
        : Math.max(0.8, size * 0.03 * coreScale);

    ctx.fillStyle = isVisible ? p.lanternCorePrimary : p.lanternCoreMuted;
    ctx.beginPath();
    ctx.arc(lx, ly, outerCoreR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isVisible ? p.lanternCoreBright : p.lanternCorePrimary;
    ctx.beginPath();
    ctx.arc(lx, ly, innerCoreR, 0, Math.PI * 2);
    ctx.fill();
  } finally {
    ctx.restore();
  }
}

function drawDungeonTileInternal(
  ctx: CanvasRenderingContext2D,
  tile: TileRenderInput,
  x: number,
  y: number,
  size: number,
  timeSec: number | undefined,
  deferWallSeal: boolean,
  deferFloorSeal = false,
  surroundingMarker: FramedSpecialRoomMarker | null = null,
  surroundingRelDx = 0,
  surroundingRelDy = 0,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    tile === null ||
    tile === undefined ||
    typeof tile !== 'object' ||
    !hasSafeFiniteTileRect(x, y, size)
  ) {
    return;
  }

  let rawFloor: number | undefined;
  let gridX: number;
  let gridY: number;
  let walkable: boolean;
  let fog: FogState;
  let rawMarker: unknown;
  let hasLantern: boolean;
  let corridorAxis: CorridorAxis;
  try {
    rawFloor = tile.floor;
    const rawGridX: unknown = tile.gridX;
    const rawGridY: unknown = tile.gridY;
    gridX = typeof rawGridX === 'number' && Number.isFinite(rawGridX) ? rawGridX : 0;
    gridY = typeof rawGridY === 'number' && Number.isFinite(rawGridY) ? rawGridY : 0;
    walkable = Boolean(tile.walkable);
    fog = normalizeFogState(tile.fog);
    rawMarker = tile.marker;
    hasLantern = Boolean(tile.hasLantern);
    const rawCorridorAxis: unknown = tile.corridorAxis;
    corridorAxis =
      rawCorridorAxis === 'horizontal' || rawCorridorAxis === 'vertical'
        ? rawCorridorAxis
        : 'none';
  } catch {
    return;
  }

  const t = normalizeTime(timeSec);
  const floor = resolveFloorNumber(rawFloor);
  const theme = getFloorTheme(floor);
  const marker: RoomMarker = hasKnownRoomMarkerStyle(rawMarker) ? rawMarker : 'none';
  const hasMarker = marker !== 'none';
  const suppressWallCapRelief = deferWallSeal || hasMarker;

  SCRATCH_NORMALIZED_TILE.floor = floor;
  SCRATCH_NORMALIZED_TILE.gridX = gridX;
  SCRATCH_NORMALIZED_TILE.gridY = gridY;
  SCRATCH_NORMALIZED_TILE.walkable = walkable;
  SCRATCH_NORMALIZED_TILE.fog = fog;
  SCRATCH_NORMALIZED_TILE.marker = marker;
  SCRATCH_NORMALIZED_TILE.hasLantern = hasLantern;
  SCRATCH_NORMALIZED_TILE.corridorAxis = corridorAxis;

  ctx.save();
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    safeSetLineDash(ctx, EMPTY_LINE_DASH);
    if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(x, y, size, size);
      ctx.clip();
    }

    if (fog === 'hidden') {
      drawHiddenTile(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, theme);
      return;
    }

    if (walkable) {
      drawThemedFloorSurface(ctx, theme, gridX, gridY, x, y, size, corridorAxis);
      if (surroundingMarker !== null) {
        drawSpecialRoomSurroundingInlay(
          ctx,
          theme,
          surroundingMarker,
          surroundingRelDx,
          surroundingRelDy,
          x,
          y,
          size,
        );
      }
    } else if (floor === 1) {
      drawCarvedRuinWall(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, suppressWallCapRelief);
    } else {
      drawThemedRuinWall(ctx, SCRATCH_NORMALIZED_TILE, theme, x, y, size, suppressWallCapRelief);
    }

    if (!walkable) {
      // Non-walkable wall tiles keep a consistent Z-order across both `visible` and `explored`:
      // wall terrain (with cap relief suppressed if marked) -> sconce (if any) -> fog veil (if explored) -> wall-mounted seal.
      if (hasLantern) {
        drawLanternSconce(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, t);
      }
      if (fog === 'explored') {
        ctx.fillStyle = withAlpha(theme.palette.abyssBg, EXPLORED_WALL_FOG_ALPHA);
        ctx.fillRect(x, y, size, size);
        if (hasMarker && !deferWallSeal) {
          const baseAlpha = readSafeGlobalAlpha(ctx);
          ctx.save();
          try {
            writeSafeGlobalAlpha(ctx, baseAlpha * 0.78);
            drawWallRoomSeal(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, t);
          } finally {
            writeSafeGlobalAlpha(ctx, baseAlpha);
            ctx.restore();
          }
        }
      } else if (hasMarker && !deferWallSeal) {
        drawWallRoomSeal(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, t);
      }
    } else if (fog === 'explored') {
      if (hasLantern) {
        drawLanternSconce(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, t);
      }
      ctx.fillStyle = withAlpha(theme.palette.abyssBg, EXPLORED_FLOOR_FOG_ALPHA);
      ctx.fillRect(x, y, size, size);
      if (hasMarker && !deferFloorSeal) {
        const baseAlpha = readSafeGlobalAlpha(ctx);
        ctx.save();
        try {
          writeSafeGlobalAlpha(ctx, baseAlpha * 0.78);
          drawFloorRoomSeal(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, t);
        } finally {
          writeSafeGlobalAlpha(ctx, baseAlpha);
          ctx.restore();
        }
      }
    } else {
      if (hasMarker && !deferFloorSeal) {
        drawFloorRoomSeal(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, t);
      }

      if (hasLantern) {
        drawLanternSconce(ctx, SCRATCH_NORMALIZED_TILE, x, y, size, t);
      }
    }
  } finally {
    ctx.restore();
  }
}

export function drawDungeonTile(
  ctx: CanvasRenderingContext2D,
  tile: TileRenderInput,
  x: number,
  y: number,
  size: number,
  timeSec?: number,
): void {
  drawDungeonTileInternal(ctx, tile, x, y, size, timeSec, false);
}

export function drawPlayerToken(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  timeSec?: number,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    typeof ctx.translate !== 'function' ||
    typeof ctx.scale !== 'function' ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(size) ||
    size <= 0 ||
    !Number.isFinite(size * 2) ||
    !Number.isFinite(cx + size) ||
    !Number.isFinite(cx - size) ||
    !Number.isFinite(cy + size) ||
    !Number.isFinite(cy - size)
  ) {
    return;
  }

  const t = normalizeTime(timeSec);
  const scale = size / TILE_METRICS.size;
  const radius = size * 0.42;
  const pulse = Math.sin(t * 2.4);
  const bobY = pulse * (size * 0.014);

  const tokenBaseAlpha = readSafeGlobalAlpha(ctx);
  ctx.save();
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    safeSetLineDash(ctx, EMPTY_LINE_DASH);

    // Soft immediate warm lantern aura grounding the bearer on the floor (reuses cached glow sprite when available).
    const auraR = Math.max(1, radius * (1.18 + 0.06 * pulse));
    const canDrawImage = typeof ctx.drawImage === 'function';
    const glowSprite = canDrawImage ? getLanternGlowSprite() : null;
    let drewAuraSprite = false;
    if (glowSprite !== null && canDrawImage) {
      writeSafeGlobalAlpha(ctx, tokenBaseAlpha * (0.62 + 0.1 * pulse));
      try {
        ctx.drawImage(glowSprite, cx - auraR, cy - auraR, auraR * 2, auraR * 2);
        drewAuraSprite = true;
      } catch {
        drewAuraSprite = false;
      } finally {
        writeSafeGlobalAlpha(ctx, tokenBaseAlpha);
      }
    }
    if (!drewAuraSprite) {
      const aura = safeCreateRadialGradient(ctx, cx, cy, radius * 0.14, cx, cy, auraR);
      if (aura !== null) {
        let stopsOk = false;
        try {
          aura.addColorStop(0, withAlpha(PALETTE.amberPrimary, 0.28));
          aura.addColorStop(0.58, withAlpha(PALETTE.amberMuted, 0.11));
          aura.addColorStop(1, withAlpha(PALETTE.amberMuted, 0));
          stopsOk = true;
        } catch {
          stopsOk = false;
        }
        if (stopsOk) {
          writeSafeGlobalAlpha(ctx, tokenBaseAlpha * (0.85 + 0.15 * pulse));
          try {
            ctx.fillStyle = aura;
            ctx.beginPath();
            ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
            ctx.fill();
          } finally {
            writeSafeGlobalAlpha(ctx, tokenBaseAlpha);
          }
        }
      }
    }

    // Ground contact shadow beneath the hooded silhouette.
    ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.66);
    fillScaledEllipse(ctx, cx, cy + radius * 0.72, radius * 0.58, radius * 0.22);

    // Subtle directional compass halo ring.
    const haloR = radius * (0.9 + 0.03 * pulse);
    writeSafeGlobalAlpha(ctx, tokenBaseAlpha * (0.48 + 0.08 * pulse));
    ctx.strokeStyle = PALETTE.amberPrimary;
    ctx.lineWidth = Math.max(1, 1.2 * scale);
    ctx.beginPath();
    ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
    ctx.stroke();
    writeSafeGlobalAlpha(ctx, tokenBaseAlpha);

    // North directional chevron + subtle E/S/W anchor ticks on the halo ring.
    const chevronTipY = cy - haloR - radius * 0.16;
    const chevronBaseY = cy - haloR + radius * 0.04;
    const chevronHalfW = radius * 0.15;
    ctx.fillStyle = PALETTE.amberBright;
    ctx.beginPath();
    ctx.moveTo(cx, chevronTipY);
    ctx.lineTo(cx + chevronHalfW, chevronBaseY);
    ctx.lineTo(cx, chevronBaseY - radius * 0.05);
    ctx.lineTo(cx - chevronHalfW, chevronBaseY);
    ctx.closePath();
    ctx.fill();

    const tickLen = radius * 0.1;
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.65);
    ctx.lineWidth = Math.max(1, 1.1 * scale);
    ctx.beginPath();
    ctx.moveTo(cx - haloR - tickLen * 0.4, cy);
    ctx.lineTo(cx - haloR + tickLen * 0.6, cy);
    ctx.moveTo(cx + haloR - tickLen * 0.6, cy);
    ctx.lineTo(cx + haloR + tickLen * 0.4, cy);
    ctx.moveTo(cx, cy + haloR - tickLen * 0.6);
    ctx.lineTo(cx, cy + haloR + tickLen * 0.4);
    ctx.stroke();

    // Deep indigo hooded Eastern diamond silhouette bordered in bright warm amber.
    // Translated to (cx, bodyCy) so cloak gradient stays static in local cache (zero per-frame alloc).
    const bodyCy = cy + bobY;
    const topRelY = -radius * 0.76;
    const shoulderRelY = -radius * 0.16;
    const waistRelY = radius * 0.18;
    const botRelY = radius * 0.7;

    const canTranslate = typeof ctx.translate === 'function';
    const ox = canTranslate ? 0 : cx;
    const oy = canTranslate ? 0 : bodyCy;

    ctx.save();
    try {
      if (canTranslate) {
        ctx.translate(cx, bodyCy);
      }
      const cloakGrad = canTranslate
        ? getCachedPlayerCloakGradient(ctx, topRelY, botRelY)
        : PALETTE.bgPanel;

      ctx.beginPath();
      ctx.moveTo(ox, oy + topRelY);
      ctx.lineTo(ox + radius * 0.42, oy + shoulderRelY);
      ctx.lineTo(ox + radius * 0.6, oy + waistRelY);
      ctx.lineTo(ox, oy + botRelY);
      ctx.lineTo(ox - radius * 0.6, oy + waistRelY);
      ctx.lineTo(ox - radius * 0.42, oy + shoulderRelY);
      ctx.closePath();
      ctx.fillStyle = cloakGrad ?? PALETTE.bgPanel;
      ctx.fill();

      // Inner hooded lapel facet for crisp geometric structure.
      ctx.beginPath();
      ctx.moveTo(ox, oy - radius * 0.56);
      ctx.lineTo(ox + radius * 0.34, oy + radius * 0.04);
      ctx.lineTo(ox, oy + radius * 0.48);
      ctx.lineTo(ox - radius * 0.34, oy + radius * 0.04);
      ctx.closePath();
      ctx.fillStyle = withAlpha(PALETTE.inkWash, 0.72);
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.5);
      ctx.lineWidth = Math.max(0.85, 0.95 * scale);
      ctx.stroke();

      // Bright warm amber outer silhouette border.
      ctx.beginPath();
      ctx.moveTo(ox, oy + topRelY);
      ctx.lineTo(ox + radius * 0.42, oy + shoulderRelY);
      ctx.lineTo(ox + radius * 0.6, oy + waistRelY);
      ctx.lineTo(ox, oy + botRelY);
      ctx.lineTo(ox - radius * 0.6, oy + waistRelY);
      ctx.lineTo(ox - radius * 0.42, oy + shoulderRelY);
      ctx.closePath();
      ctx.strokeStyle = PALETTE.amberBright;
      ctx.lineWidth = Math.max(1.5, 1.9 * scale);
      ctx.lineJoin = 'miter';
      ctx.stroke();
    } finally {
      ctx.restore();
    }

    // Glowing central amber lantern core held at chest center (reuses cached glow sprite when available).
    const coreY = bodyCy + radius * 0.05;
    const corePulse = 0.94 + 0.08 * pulse;
    const coreGlowR = Math.max(1, radius * 0.44 * corePulse);

    let drewCoreSprite = false;
    if (glowSprite !== null && typeof ctx.drawImage === 'function') {
      writeSafeGlobalAlpha(ctx, tokenBaseAlpha * 0.95);
      try {
        ctx.drawImage(glowSprite, cx - coreGlowR, coreY - coreGlowR, coreGlowR * 2, coreGlowR * 2);
        drewCoreSprite = true;
      } catch {
        drewCoreSprite = false;
      } finally {
        writeSafeGlobalAlpha(ctx, tokenBaseAlpha);
      }
    }
    if (!drewCoreSprite) {
      const coreGlow = safeCreateRadialGradient(ctx, cx, coreY, 0, cx, coreY, coreGlowR);
      if (coreGlow !== null) {
        let stopsOk = false;
        try {
          coreGlow.addColorStop(0, withAlpha(PALETTE.amberBright, 0.65));
          coreGlow.addColorStop(0.5, withAlpha(PALETTE.amberPrimary, 0.26));
          coreGlow.addColorStop(1, withAlpha(PALETTE.amberPrimary, 0));
          stopsOk = true;
        } catch {
          stopsOk = false;
        }
        if (stopsOk) {
          ctx.fillStyle = coreGlow;
          ctx.beginPath();
          ctx.arc(cx, coreY, coreGlowR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    const coreW = radius * 0.21 * corePulse;
    const coreH = radius * 0.27 * corePulse;
    ctx.beginPath();
    ctx.moveTo(cx, coreY - coreH);
    ctx.lineTo(cx + coreW, coreY);
    ctx.lineTo(cx, coreY + coreH);
    ctx.lineTo(cx - coreW, coreY);
    ctx.closePath();
    ctx.fillStyle = PALETTE.amberPrimary;
    ctx.fill();

    const innerW = coreW * 0.6;
    const innerH = coreH * 0.62;
    ctx.beginPath();
    ctx.moveTo(cx, coreY - innerH);
    ctx.lineTo(cx + innerW, coreY);
    ctx.lineTo(cx, coreY + innerH);
    ctx.lineTo(cx - innerW, coreY);
    ctx.closePath();
    ctx.fillStyle = PALETTE.amberBright;
    ctx.fill();

    // Warm parchment incandescent heart spark (never pure white).
    ctx.fillStyle = PALETTE.textPrimary;
    ctx.beginPath();
    ctx.arc(cx, coreY, Math.max(1, radius * 0.065), 0, Math.PI * 2);
    ctx.fill();

    // Tiny bronze lantern cap ticks above and below the core.
    ctx.strokeStyle = PALETTE.amberMuted;
    ctx.lineWidth = Math.max(1, 1.15 * scale);
    ctx.beginPath();
    ctx.moveTo(cx - coreW * 0.55, coreY - coreH - scale * 0.7);
    ctx.lineTo(cx + coreW * 0.55, coreY - coreH - scale * 0.7);
    ctx.moveTo(cx - coreW * 0.55, coreY + coreH + scale * 0.7);
    ctx.lineTo(cx + coreW * 0.55, coreY + coreH + scale * 0.7);
    ctx.stroke();
  } finally {
    writeSafeGlobalAlpha(ctx, tokenBaseAlpha);
    ctx.restore();
  }
}

const PACKED_COORD_BIAS = 0x1000000;
const PACKED_COORD_SPAN = 0x2000000;

function cellKey(x: number, y: number): string {
  return `${x},${y}`;
}

function packCellCoord(x: number, y: number): number | string {
  if (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= -PACKED_COORD_BIAS &&
    x < PACKED_COORD_BIAS &&
    y >= -PACKED_COORD_BIAS &&
    y < PACKED_COORD_BIAS
  ) {
    return (x + PACKED_COORD_BIAS) * PACKED_COORD_SPAN + (y + PACKED_COORD_BIAS);
  }
  return cellKey(x, y);
}

/** Cached intrinsic `Map.prototype.size` getter for O(1) zero-alloc `[[MapData]]` slot checks. */
const MAP_PROTOTYPE_SIZE_GET = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get;
const OBJECT_TO_STRING = Object.prototype.toString;
const OBJECT_HAS_OWN = Object.prototype.hasOwnProperty;
const FUNCTION_TO_STRING = Function.prototype.toString;
const MAP_GET_NATIVE_SOURCE = FUNCTION_TO_STRING.call(Map.prototype.get);
const MAP_VALUES_NATIVE_SOURCE = FUNCTION_TO_STRING.call(Map.prototype.values);

function isValidLookupMap(
  candidate: unknown,
): candidate is ReadonlyMap<string | number, DungeonRenderCell> {
  if (candidate === null || (typeof candidate !== 'object' && typeof candidate !== 'function')) {
    return false;
  }
  try {
    const getFn = (candidate as { readonly get?: unknown }).get;
    if (typeof getFn !== 'function') {
      return false;
    }
    if (
      typeof MAP_PROTOTYPE_SIZE_GET === 'function' &&
      (getFn === Map.prototype.get ||
        (OBJECT_TO_STRING.call(candidate) === '[object Map]' &&
          !OBJECT_HAS_OWN.call(candidate, 'get') &&
          getFn.name === 'get') ||
        FUNCTION_TO_STRING.call(getFn) === MAP_GET_NATIVE_SOURCE)
    ) {
      MAP_PROTOTYPE_SIZE_GET.call(candidate);
    }
    return true;
  } catch {
    return false;
  }
}

function isPackedCellLookup(lookup: AnyCellLookup | null | undefined): lookup is PackedCellLookup {
  if (lookup === null || lookup === undefined || typeof lookup !== 'object') {
    return false;
  }
  try {
    if (!(PACKED_CELL_LOOKUP_BRAND in lookup)) {
      return false;
    }
    const tagged = lookup as {
      readonly [PACKED_CELL_LOOKUP_BRAND]?: unknown;
      readonly packed?: unknown;
    };
    return tagged[PACKED_CELL_LOOKUP_BRAND] === true && isValidLookupMap(tagged.packed);
  } catch {
    return false;
  }
}

function sanitizePublicCellLookup(
  lookup: ReadonlyMap<string, DungeonRenderCell> | null | undefined,
): ReadonlyMap<string, DungeonRenderCell> | null {
  return isValidLookupMap(lookup) ? (lookup as ReadonlyMap<string, DungeonRenderCell>) : null;
}

function resolveSafeCellLookup(lookup: AnyCellLookup | null | undefined): AnyCellLookup | null {
  if (lookup === null || lookup === undefined) {
    return null;
  }
  if (isPackedCellLookup(lookup)) {
    return lookup;
  }
  return isValidLookupMap(lookup) ? (lookup as ReadonlyMap<string, DungeonRenderCell>) : null;
}

function resolveSafeIterableLookupMap(
  lookup: AnyCellLookup | null | undefined,
): ReadonlyMap<number | string, DungeonRenderCell> | null {
  if (lookup === null || lookup === undefined) {
    return null;
  }
  if (isPackedCellLookup(lookup)) {
    return lookup.packed;
  }
  if (!isValidLookupMap(lookup)) {
    return null;
  }
  try {
    const valuesFn = (lookup as { readonly values?: unknown }).values;
    if (typeof valuesFn !== 'function') {
      return null;
    }
    if (
      typeof MAP_PROTOTYPE_SIZE_GET === 'function' &&
      (valuesFn === Map.prototype.values ||
        (OBJECT_TO_STRING.call(lookup) === '[object Map]' &&
          !OBJECT_HAS_OWN.call(lookup, 'values') &&
          valuesFn.name === 'values') ||
        FUNCTION_TO_STRING.call(valuesFn) === MAP_VALUES_NATIVE_SOURCE)
    ) {
      MAP_PROTOTYPE_SIZE_GET.call(lookup);
    }
    return lookup;
  } catch {
    return null;
  }
}

function getSafeMapValuesIterable(
  map: ReadonlyMap<number | string, DungeonRenderCell>,
): Iterable<DungeonRenderCell> | null {
  try {
    const candidate: unknown = map.values();
    if (
      candidate !== null &&
      candidate !== undefined &&
      (typeof candidate === 'object' || typeof candidate === 'function') &&
      typeof (candidate as { readonly [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
    ) {
      return candidate as Iterable<DungeonRenderCell>;
    }
  } catch {
    return null;
  }
  return null;
}

function hasSafeGridCells(
  gridCells: readonly (DungeonRenderCell | undefined)[] | null | undefined,
  gridWidth: number,
  gridHeight: number,
): gridCells is readonly (DungeonRenderCell | undefined)[] {
  if (
    gridCells === null ||
    gridCells === undefined ||
    typeof gridCells !== 'object' ||
    !Number.isSafeInteger(gridWidth) ||
    !Number.isSafeInteger(gridHeight) ||
    gridWidth <= 0 ||
    gridHeight <= 0
  ) {
    return false;
  }
  const totalCells = gridWidth * gridHeight;
  if (!Number.isSafeInteger(totalCells) || totalCells <= 0) {
    return false;
  }
  try {
    const len: unknown = gridCells.length;
    return typeof len === 'number' && Number.isSafeInteger(len) && len >= totalCells;
  } catch {
    return false;
  }
}

function readSafeCellListLength(
  cells: readonly unknown[] | null | undefined,
): number {
  if (cells === null || cells === undefined || typeof cells !== 'object') {
    return 0;
  }
  try {
    const len: unknown = cells.length;
    return typeof len === 'number' && Number.isSafeInteger(len) && len > 0 ? len : 0;
  } catch {
    return 0;
  }
}

function getCellFromLookup(
  lookup: AnyCellLookup,
  x: number,
  y: number,
): DungeonRenderCell | undefined {
  try {
    if (isPackedCellLookup(lookup)) {
      return lookup.packed.get(packCellCoord(x, y));
    }
    if (
      lookup !== null &&
      lookup !== undefined &&
      (typeof lookup === 'object' || typeof lookup === 'function')
    ) {
      const directGet = (lookup as { readonly get?: unknown }).get;
      if (typeof directGet === 'function') {
        return (
          directGet as (this: unknown, key: string) => DungeonRenderCell | undefined
        ).call(lookup, cellKey(x, y));
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

interface CorridorDepthStops {
  readonly rimVisible: string;
  readonly rimExplored: string;
  readonly northVisible: LinearGradientStops;
  readonly northExplored: LinearGradientStops;
  readonly westVisible: LinearGradientStops;
  readonly westExplored: LinearGradientStops;
  readonly southFacadeVis: LinearGradientStops;
  readonly southFacadeExp: LinearGradientStops;
  readonly abyssMistVis: LinearGradientStops;
  readonly abyssMistExp: LinearGradientStops;
  readonly twilightMist: LinearGradientStops;
  readonly mistStrong: LinearGradientStops;
  readonly mistSoft: LinearGradientStops;
}

interface CorridorDepthGradKeys {
  readonly northVis: string;
  readonly northExp: string;
  readonly westVis: string;
  readonly westExp: string;
  readonly southFacadeVis: string;
  readonly southFacadeExp: string;
  readonly abyssNVis: string;
  readonly abyssNExp: string;
  readonly abyssSVis: string;
  readonly abyssSExp: string;
  readonly abyssWVis: string;
  readonly abyssWExp: string;
  readonly abyssEVis: string;
  readonly abyssEExp: string;
  readonly twilightN: string;
  readonly twilightS: string;
  readonly twilightW: string;
  readonly twilightE: string;
  readonly mistNStrong: string;
  readonly mistNSoft: string;
  readonly mistSStrong: string;
  readonly mistSSoft: string;
  readonly mistWStrong: string;
  readonly mistWSoft: string;
  readonly mistEStrong: string;
  readonly mistESoft: string;
}

function buildAbyssFadeStops(abyssBg: string, alpha: number): LinearGradientStops {
  return Object.freeze([
    Object.freeze([0, withAlpha(abyssBg, alpha)] as const),
    Object.freeze([1, withAlpha(abyssBg, 0)] as const),
  ]);
}

function resolveFloorRimStroke(floor: FloorNumber, isVisible: boolean): string {
  return floor === 1
    ? withAlpha(PALETTE.textMuted, isVisible ? 0.96 : 0.88)
    : withAlpha(getFloorTheme(floor).palette.wallRimColor, isVisible ? 0.96 : 0.56);
}

function buildCorridorDepthStops(floor: FloorNumber): CorridorDepthStops {
  const abyssBg = getFloorTheme(floor).palette.abyssBg;
  return Object.freeze({
    rimVisible: resolveFloorRimStroke(floor, true),
    rimExplored: resolveFloorRimStroke(floor, false),
    northVisible: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.72)] as const),
      Object.freeze([0.18, withAlpha(abyssBg, 0.48)] as const),
      Object.freeze([0.52, withAlpha(abyssBg, 0.2)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0)] as const),
    ]),
    northExplored: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.38)] as const),
      Object.freeze([0.42, withAlpha(abyssBg, 0.16)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0)] as const),
    ]),
    westVisible: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.42)] as const),
      Object.freeze([0.42, withAlpha(abyssBg, 0.16)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0)] as const),
    ]),
    westExplored: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.22)] as const),
      Object.freeze([0.42, withAlpha(abyssBg, 0.08)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0)] as const),
    ]),
    southFacadeVis: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.46)] as const),
      Object.freeze([0.3, withAlpha(abyssBg, 0.12)] as const),
      Object.freeze([0.72, withAlpha(abyssBg, 0.18)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0.54)] as const),
    ]),
    southFacadeExp: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.24)] as const),
      Object.freeze([0.35, withAlpha(abyssBg, 0.06)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0.3)] as const),
    ]),
    abyssMistVis: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.56)] as const),
      Object.freeze([0.44, withAlpha(abyssBg, 0.22)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0)] as const),
    ]),
    abyssMistExp: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.62)] as const),
      Object.freeze([0.44, withAlpha(abyssBg, 0.26)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0)] as const),
    ]),
    twilightMist: Object.freeze([
      Object.freeze([0, withAlpha(abyssBg, 0.22)] as const),
      Object.freeze([0.48, withAlpha(abyssBg, 0.07)] as const),
      Object.freeze([1, withAlpha(abyssBg, 0)] as const),
    ]),
    mistStrong: buildAbyssFadeStops(abyssBg, 0.34),
    mistSoft: buildAbyssFadeStops(abyssBg, 0.22),
  });
}

const CORRIDOR_DEPTH_STOPS: Readonly<Record<FloorNumber, CorridorDepthStops>> = Object.freeze({
  1: buildCorridorDepthStops(1),
  2: buildCorridorDepthStops(2),
  3: buildCorridorDepthStops(3),
  4: buildCorridorDepthStops(4),
  5: buildCorridorDepthStops(5),
});

type DoorwayThresholdEdge = 'east' | 'west' | 'north' | 'south';

const DOORWAY_EDGE_EAST = 1;
const DOORWAY_EDGE_WEST = 2;
const DOORWAY_EDGE_NORTH = 4;
const DOORWAY_EDGE_SOUTH = 8;

interface DoorwayThresholdStyleBase {
  readonly substrateVisible: string;
  readonly substrateExplored: string;
  readonly backing: string;
  readonly primary: string;
}

interface DoorwayThresholdStyleFull extends DoorwayThresholdStyleBase {
  readonly mortar: string;
  readonly secondary: string;
}

interface DoorwayThresholdStyleMortar extends DoorwayThresholdStyleBase {
  readonly mortar: string;
}

interface DoorwayThresholdStyleSecondary extends DoorwayThresholdStyleBase {
  readonly secondary: string;
}

interface DoorwayThresholdStyleMap {
  readonly 1: DoorwayThresholdStyleFull;
  readonly 2: DoorwayThresholdStyleMortar;
  readonly 3: DoorwayThresholdStyleFull;
  readonly 4: DoorwayThresholdStyleSecondary;
  readonly 5: DoorwayThresholdStyleSecondary;
}

const DOORWAY_THRESHOLD_MIN_TILE_SIZE = 16;
const DOORWAY_THRESHOLD_EXPLORED_ALPHA = 0.62;

function blendOpaqueHex(fgHex: string, bgHex: string, alpha: number): string {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  const inv = 1 - alpha;
  const r = Math.round(fg.r * alpha + bg.r * inv);
  const g = Math.round(fg.g * alpha + bg.g * inv);
  const b = Math.round(fg.b * alpha + bg.b * inv);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function buildDoorwayThresholdStyleMap(): DoorwayThresholdStyleMap {
  const p1 = getFloorTheme(1).palette;
  const p2 = getFloorTheme(2).palette;
  const p3 = getFloorTheme(3).palette;
  const p4 = getFloorTheme(4).palette;
  const p5 = getFloorTheme(5).palette;
  return Object.freeze({
    1: Object.freeze({
      substrateVisible: p1.floorBase,
      substrateExplored: blendOpaqueHex(p1.abyssBg, p1.floorBase, 0.5),
      backing: withAlpha(p1.wallShadowInk, 0.65),
      mortar: withAlpha(p1.crackInk, 0.72),
      primary: withAlpha(p1.wallTrimStrong, 0.38),
      secondary: withAlpha(p1.wallTrimSubtle, 0.52),
    }),
    2: Object.freeze({
      substrateVisible: p2.floorBase,
      substrateExplored: blendOpaqueHex(p2.abyssBg, p2.floorBase, 0.5),
      backing: withAlpha(p2.wallShadowInk, 0.62),
      mortar: withAlpha(p2.crackInk, 0.72),
      primary: withAlpha(p2.wallTrimStrong, 0.38),
    }),
    3: Object.freeze({
      substrateVisible: p3.floorBase,
      substrateExplored: blendOpaqueHex(p3.abyssBg, p3.floorBase, 0.5),
      backing: withAlpha(p3.wallShadowInk, 0.65),
      mortar: withAlpha(p3.crackInk, 0.68),
      primary: withAlpha(p3.wallTrimStrong, 0.44),
      secondary: withAlpha(p3.lanternCoreMuted, 0.44),
    }),
    4: Object.freeze({
      substrateVisible: p4.floorBase,
      substrateExplored: blendOpaqueHex(p4.abyssBg, p4.floorBase, 0.5),
      backing: withAlpha(p4.crackInk, 0.78),
      primary: withAlpha(p4.wallTrimStrong, 0.42),
      secondary: withAlpha(p4.accentMid, 0.34),
    }),
    5: Object.freeze({
      substrateVisible: p5.floorBase,
      substrateExplored: blendOpaqueHex(p5.abyssBg, p5.floorBase, 0.5),
      backing: withAlpha(p5.wallShadowInk, 0.65),
      primary: withAlpha(p5.wallTrimStrong, 0.38),
      secondary: withAlpha(p5.accentBright, 0.3),
    }),
  });
}

const DOORWAY_THRESHOLD_STYLES: DoorwayThresholdStyleMap = buildDoorwayThresholdStyleMap();

function thresholdFillLocalRect(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
  edge: DoorwayThresholdEdge,
  u0: number,
  v0: number,
  uSpan: number,
  vSpan: number,
): void {
  if (uSpan <= 0 || vSpan <= 0) {
    return;
  }
  if (edge === 'east') {
    ctx.fillRect(tx + tileSize - (v0 + vSpan), ty + u0, vSpan, uSpan);
  } else if (edge === 'west') {
    ctx.fillRect(tx + v0, ty + u0, vSpan, uSpan);
  } else if (edge === 'north') {
    ctx.fillRect(tx + u0, ty + v0, uSpan, vSpan);
  } else {
    ctx.fillRect(tx + u0, ty + tileSize - (v0 + vSpan), uSpan, vSpan);
  }
}

function thresholdMoveTo(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
  edge: DoorwayThresholdEdge,
  u: number,
  v: number,
): void {
  if (edge === 'east') {
    ctx.moveTo(tx + tileSize - v, ty + u);
  } else if (edge === 'west') {
    ctx.moveTo(tx + v, ty + u);
  } else if (edge === 'north') {
    ctx.moveTo(tx + u, ty + v);
  } else {
    ctx.moveTo(tx + u, ty + tileSize - v);
  }
}

function thresholdLineTo(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
  edge: DoorwayThresholdEdge,
  u: number,
  v: number,
): void {
  if (edge === 'east') {
    ctx.lineTo(tx + tileSize - v, ty + u);
  } else if (edge === 'west') {
    ctx.lineTo(tx + v, ty + u);
  } else if (edge === 'north') {
    ctx.lineTo(tx + u, ty + v);
  } else {
    ctx.lineTo(tx + u, ty + tileSize - v);
  }
}

function thresholdQuadCurveTo(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
  edge: DoorwayThresholdEdge,
  cu: number,
  cv: number,
  u: number,
  v: number,
): void {
  if (typeof ctx.quadraticCurveTo !== 'function') {
    thresholdLineTo(ctx, tx, ty, tileSize, edge, u, v);
    return;
  }
  if (edge === 'east') {
    ctx.quadraticCurveTo(tx + tileSize - cv, ty + cu, tx + tileSize - v, ty + u);
  } else if (edge === 'west') {
    ctx.quadraticCurveTo(tx + cv, ty + cu, tx + v, ty + u);
  } else if (edge === 'north') {
    ctx.quadraticCurveTo(tx + cu, ty + cv, tx + u, ty + v);
  } else {
    ctx.quadraticCurveTo(tx + cu, ty + tileSize - cv, tx + u, ty + tileSize - v);
  }
}

function traceChamferedThresholdPath(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
  edge: DoorwayThresholdEdge,
  u0: number,
  u1: number,
  depth: number,
  chamfer: number,
): void {
  ctx.beginPath();
  thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0, 0);
  thresholdLineTo(ctx, tx, ty, tileSize, edge, u1, 0);
  thresholdLineTo(ctx, tx, ty, tileSize, edge, u1, depth - chamfer);
  thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - chamfer, depth);
  thresholdLineTo(ctx, tx, ty, tileSize, edge, u0 + chamfer, depth);
  thresholdLineTo(ctx, tx, ty, tileSize, edge, u0, depth - chamfer);
  if (typeof ctx.closePath === 'function') {
    ctx.closePath();
  } else {
    thresholdLineTo(ctx, tx, ty, tileSize, edge, u0, 0);
  }
}

function drawDoorwayThresholdSill(
  ctx: CanvasRenderingContext2D,
  floor: FloorNumber,
  tx: number,
  ty: number,
  tileSize: number,
  edge: DoorwayThresholdEdge,
  isVisible: boolean,
): void {
  const inset = tileSize * 0.08;
  const u0 = inset;
  const u1 = tileSize - inset;
  const span = u1 - u0;
  const depth = tileSize * 0.13;
  const thinLw = Math.max(0.75, Math.min(1.35, tileSize * 0.024));
  const thinHalf = thinLw * 0.5;
  const medLw = Math.max(0.9, Math.min(1.8, tileSize * 0.032));
  const medHalf = medLw * 0.5;

  const baseAlpha = !isVisible ? readSafeGlobalAlpha(ctx) : 1;
  ctx.save();
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    // Opaque substrate under-bed strictly bounded to the sill silhouette, cleanly masking continuous
    // 0..tileSize corridor rails/grooves/seams/waves beneath the sill before semi-transparent relief.
    // Because Pass 2 runs after Pass 1's 0.50 abyssBg explored veil, explored sills use the exact
    // 50%-veiled opaque floorBase so zero corridor seams bleed and explored floor luminance matches 1:1.
    const baseStyles = DOORWAY_THRESHOLD_STYLES[floor];
    ctx.fillStyle = isVisible ? baseStyles.substrateVisible : baseStyles.substrateExplored;
    if (floor === 1) {
      const chamfer = Math.min(depth * 0.42, tileSize * 0.045);
      traceChamferedThresholdPath(ctx, tx, ty, tileSize, edge, u0, u1, depth, chamfer);
      ctx.fill();
    } else {
      thresholdFillLocalRect(ctx, tx, ty, tileSize, edge, u0, 0, span, depth);
    }

    if (!isVisible) {
      writeSafeGlobalAlpha(ctx, baseAlpha * DOORWAY_THRESHOLD_EXPLORED_ALPHA);
    }

    if (floor === 1) {
      const styles = DOORWAY_THRESHOLD_STYLES[1];
      // 1F (courtyard): Chamfered stone sill bar + recessed crackInk mortar + 2 chamfered bolster end-notches.
      const chamfer = Math.min(depth * 0.42, tileSize * 0.045);
      ctx.fillStyle = styles.backing;
      traceChamferedThresholdPath(ctx, tx, ty, tileSize, edge, u0, u1, depth, chamfer);
      ctx.fill();

      ctx.strokeStyle = styles.mortar;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + chamfer, depth - thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - chamfer, depth - thinHalf);
      ctx.stroke();

      const topInset = Math.max(thinHalf, chamfer * 0.5);
      ctx.strokeStyle = styles.primary;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + topInset, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - topInset, thinHalf);
      ctx.stroke();

      const chamferStartV = Math.max(thinHalf, depth - chamfer);
      ctx.strokeStyle = styles.secondary;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, chamferStartV);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u0 + chamfer, depth - thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + chamfer, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u0 + chamfer, depth - thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, chamferStartV);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - chamfer, depth - thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u1 - chamfer, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - chamfer, depth - thinHalf);
      ctx.stroke();
    } else if (floor === 2) {
      const styles = DOORWAY_THRESHOLD_STYLES[2];
      // 2F (cloister): Fractured stele-slab threshold bar split by centered transverse cleavage notch + silver-limestone lip.
      const uMid = tileSize * 0.5;
      const gapHalf = Math.max(1.0, tileSize * 0.036);
      const leftEnd = uMid - gapHalf;
      const rightStart = uMid + gapHalf;

      ctx.fillStyle = styles.backing;
      thresholdFillLocalRect(ctx, tx, ty, tileSize, edge, u0, 0, leftEnd - u0, depth);
      thresholdFillLocalRect(ctx, tx, ty, tileSize, edge, rightStart, 0, u1 - rightStart, depth);

      ctx.strokeStyle = styles.mortar;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, uMid - gapHalf * 0.35, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, uMid + gapHalf * 0.3, depth * 0.52);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, uMid + gapHalf * 0.3, depth * 0.52);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, uMid - gapHalf * 0.2, depth - thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, depth - thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, leftEnd - thinHalf, depth - thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, rightStart + thinHalf, depth - thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, depth - thinHalf);
      ctx.stroke();

      ctx.strokeStyle = styles.primary;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, leftEnd - thinHalf, thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, rightStart + thinHalf, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, leftEnd - thinHalf, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, leftEnd - thinHalf, depth - thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, rightStart + thinHalf, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, rightStart + thinHalf, depth - thinHalf);
      ctx.stroke();
    } else if (floor === 3) {
      const styles = DOORWAY_THRESHOLD_STYLES[3];
      // 3F (seal_court): Ceremonial antique-bronze sill bar + rim + 3 crisp centered bronze stud rivets.
      ctx.fillStyle = styles.backing;
      thresholdFillLocalRect(ctx, tx, ty, tileSize, edge, u0, 0, span, depth);

      ctx.strokeStyle = styles.mortar;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, depth - thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, depth - thinHalf);
      ctx.stroke();

      ctx.strokeStyle = styles.primary;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, depth - thinHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, depth - thinHalf);
      ctx.stroke();

      const studLw = Math.min(depth * 0.48, Math.max(1.0, tileSize * 0.04));
      const studHalfLen = Math.max(0.6, Math.min(1.4, tileSize * 0.025));
      const vMid = depth * 0.5;
      const uStud0 = tileSize * 0.28;
      const uStud1 = tileSize * 0.5;
      const uStud2 = tileSize * 0.72;
      ctx.strokeStyle = styles.secondary;
      ctx.lineWidth = studLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, uStud0 - studHalfLen, vMid);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, uStud0 + studHalfLen, vMid);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, uStud1 - studHalfLen, vMid);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, uStud1 + studHalfLen, vMid);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, uStud2 - studHalfLen, vMid);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, uStud2 + studHalfLen, vMid);
      ctx.stroke();
    } else if (floor === 4) {
      const styles = DOORWAY_THRESHOLD_STYLES[4];
      // 4F (aqueduct): Sluice drainage threshold grate (dark trough + 3 transverse iron curb bars + verdigris lip).
      ctx.fillStyle = styles.backing;
      thresholdFillLocalRect(ctx, tx, ty, tileSize, edge, u0, 0, span, depth);

      ctx.strokeStyle = styles.primary;
      ctx.lineWidth = medLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + medHalf, medHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u0 + medHalf, depth - medHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, tileSize * 0.28, medHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, tileSize * 0.28, depth - medHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, tileSize * 0.5, medHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, tileSize * 0.5, depth - medHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, tileSize * 0.72, medHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, tileSize * 0.72, depth - medHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u1 - medHalf, medHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - medHalf, depth - medHalf);
      ctx.stroke();

      ctx.strokeStyle = styles.secondary;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, thinHalf);
      ctx.stroke();
    } else {
      const styles = DOORWAY_THRESHOLD_STYLES[5];
      // 5F (bell_gallery): Acoustic resonance threshold sill (twin curved chime notches + moonlit resonance hairline + end-pins).
      ctx.fillStyle = styles.backing;
      thresholdFillLocalRect(ctx, tx, ty, tileSize, edge, u0, 0, span, depth);

      ctx.strokeStyle = styles.secondary;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + tileSize * 0.08, depth * 0.5);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - tileSize * 0.08, depth * 0.5);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, tileSize * 0.22, thinHalf);
      thresholdQuadCurveTo(
        ctx,
        tx,
        ty,
        tileSize,
        edge,
        tileSize * 0.32,
        depth - thinHalf,
        tileSize * 0.42,
        thinHalf,
      );
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, tileSize * 0.58, thinHalf);
      thresholdQuadCurveTo(
        ctx,
        tx,
        ty,
        tileSize,
        edge,
        tileSize * 0.68,
        depth - thinHalf,
        tileSize * 0.78,
        thinHalf,
      );
      ctx.stroke();

      ctx.strokeStyle = styles.primary;
      ctx.lineWidth = thinLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + thinHalf, depth - thinHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - thinHalf, depth - thinHalf);
      ctx.stroke();

      const pinOffset = medHalf + tileSize * 0.02;
      ctx.strokeStyle = styles.primary;
      ctx.lineWidth = medLw;
      ctx.beginPath();
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u0 + pinOffset, medHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u0 + pinOffset, depth - medHalf);
      thresholdMoveTo(ctx, tx, ty, tileSize, edge, u1 - pinOffset, medHalf);
      thresholdLineTo(ctx, tx, ty, tileSize, edge, u1 - pinOffset, depth - medHalf);
      ctx.stroke();
    }
  } finally {
    if (!isVisible) {
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }
    ctx.restore();
  }
}

function lookupNeighborCell(
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  x: number,
  y: number,
): DungeonRenderCell | undefined {
  if (gridCells !== null) {
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      !Number.isInteger(gridWidth) ||
      !Number.isInteger(gridHeight) ||
      gridWidth <= 0 ||
      gridHeight <= 0 ||
      x < 0 ||
      x >= gridWidth ||
      y < 0 ||
      y >= gridHeight
    ) {
      return undefined;
    }
    return gridCells[y * gridWidth + x];
  }
  return cellLookup !== null ? getCellFromLookup(cellLookup, x, y) : undefined;
}

function isRoomOpeningMouthState(
  mouthState: number,
  mouthFwdState: number,
  flankAState: number,
  flankAFwdState: number,
  flankBState: number,
  flankBFwdState: number,
): boolean {
  if (!isKnownWalkableState(mouthState)) {
    return false;
  }
  const mouthCorr = mouthState & CELL_STATE_CORRIDOR_MASK;
  if (mouthCorr === CELL_STATE_EXPLICIT_CORRIDOR_FLAG) {
    return false;
  }
  if (mouthCorr === CELL_STATE_EXPLICIT_ROOM_FLAG) {
    return true;
  }
  const aQuad = isKnownWalkableState(flankAState) && isKnownWalkableState(flankAFwdState);
  const bQuad = isKnownWalkableState(flankBState) && isKnownWalkableState(flankBFwdState);
  return (isKnownWalkableState(mouthFwdState) && (aQuad || bQuad)) || (aQuad && bQuad);
}

/**
 * Computes the bitmask of doorway threshold sill edges (`DOORWAY_EDGE_*`) active on `(cx, cy, cellState)`
 * using the exact zero-fog-leakage neighbor logic shared by `drawCorridorDepthPass` and
 * 4F `drawCorrodeTideOverlay`.
 */
function resolveDoorwayThresholdEdges(
  cx: number,
  cy: number,
  cellState: number,
  northState: number,
  southState: number,
  westState: number,
  eastState: number,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  useSnapshotCache: boolean,
  useGridNbCache: boolean,
): number {
  const nWall = isKnownWallState(northState);
  const sWall = isKnownWallState(southState);
  const wWall = isKnownWallState(westState);
  const eWall = isKnownWallState(eastState);
  const hasNS = nWall && sWall;
  const hasWE = wWall && eWall;
  let mask = 0;

  if (hasNS && !hasWE) {
    const checkEast =
      isKnownWalkableState(eastState) &&
      (eastState & CELL_STATE_CORRIDOR_MASK) !== CELL_STATE_EXPLICIT_CORRIDOR_FLAG;
    const checkWest =
      isKnownWalkableState(westState) &&
      (westState & CELL_STATE_CORRIDOR_MASK) !== CELL_STATE_EXPLICIT_CORRIDOR_FLAG;
    if (
      (checkEast || checkWest) &&
      resolveTileCorridorAxis(
        cx,
        cy,
        cellState,
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        useSnapshotCache,
        useGridNbCache,
      ) === 'horizontal'
    ) {
      if (checkEast) {
        const eastLegacy = (eastState & CELL_STATE_CORRIDOR_MASK) === 0;
        if (
          isRoomOpeningMouthState(
            eastState,
            eastLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 2,
                  cy,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            eastLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 1,
                  cy - 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            eastLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 2,
                  cy - 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            eastLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 1,
                  cy + 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            eastLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 2,
                  cy + 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
          )
        ) {
          mask |= DOORWAY_EDGE_EAST;
        }
      }
      if (checkWest) {
        const westLegacy = (westState & CELL_STATE_CORRIDOR_MASK) === 0;
        if (
          isRoomOpeningMouthState(
            westState,
            westLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            westLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 1,
                  cy - 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            westLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy - 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            westLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 1,
                  cy + 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            westLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy + 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
          )
        ) {
          mask |= DOORWAY_EDGE_WEST;
        }
      }
    }
  } else if (hasWE && !hasNS) {
    const checkNorth =
      isKnownWalkableState(northState) &&
      (northState & CELL_STATE_CORRIDOR_MASK) !== CELL_STATE_EXPLICIT_CORRIDOR_FLAG;
    const checkSouth =
      isKnownWalkableState(southState) &&
      (southState & CELL_STATE_CORRIDOR_MASK) !== CELL_STATE_EXPLICIT_CORRIDOR_FLAG;
    if (
      (checkNorth || checkSouth) &&
      resolveTileCorridorAxis(
        cx,
        cy,
        cellState,
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        useSnapshotCache,
        useGridNbCache,
      ) === 'vertical'
    ) {
      if (checkNorth) {
        const northLegacy = (northState & CELL_STATE_CORRIDOR_MASK) === 0;
        if (
          isRoomOpeningMouthState(
            northState,
            northLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            northLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 1,
                  cy - 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            northLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 1,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            northLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 1,
                  cy - 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            northLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 1,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
          )
        ) {
          mask |= DOORWAY_EDGE_NORTH;
        }
      }
      if (checkSouth) {
        const southLegacy = (southState & CELL_STATE_CORRIDOR_MASK) === 0;
        if (
          isRoomOpeningMouthState(
            southState,
            southLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx,
                  cy + 2,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            southLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 1,
                  cy + 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            southLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 1,
                  cy + 2,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            southLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 1,
                  cy + 1,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
            southLegacy
              ? lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 1,
                  cy + 2,
                  useSnapshotCache,
                  useGridNbCache,
                )
              : 0,
          )
        ) {
          mask |= DOORWAY_EDGE_SOUTH;
        }
      }
    }
  }

  return mask;
}

function resolveCellDoorwayThresholdEdges(
  cell: DungeonRenderCell,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  tileSize: number,
): number {
  if (
    !Number.isFinite(tileSize) ||
    tileSize < DOORWAY_THRESHOLD_MIN_TILE_SIZE ||
    (gridCells === null && cellLookup === null)
  ) {
    return 0;
  }
  let cx = Number.NaN;
  let cy = Number.NaN;
  let cellState = 0;
  try {
    cx = cell.x;
    cy = cell.y;
    cellState = readSafeNeighborPackedState(cell);
  } catch {
    return 0;
  }
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !isKnownWalkableState(cellState) ||
    (cellState & CELL_STATE_CORRIDOR_MASK) === CELL_STATE_EXPLICIT_ROOM_FLAG
  ) {
    return 0;
  }
  let northState = 0;
  let southState = 0;
  let westState = 0;
  let eastState = 0;
  if (gridCells !== null) {
    if (
      Number.isInteger(gridWidth) &&
      Number.isInteger(gridHeight) &&
      gridWidth > 0 &&
      gridHeight > 0 &&
      Number.isInteger(cx) &&
      Number.isInteger(cy) &&
      cx >= 0 &&
      cx < gridWidth &&
      cy >= 0 &&
      cy < gridHeight
    ) {
      northState = lookupNeighborState(gridCells, gridWidth, gridHeight, null, cx, cy - 1, false, false);
      southState = lookupNeighborState(gridCells, gridWidth, gridHeight, null, cx, cy + 1, false, false);
      westState = lookupNeighborState(gridCells, gridWidth, gridHeight, null, cx - 1, cy, false, false);
      eastState = lookupNeighborState(gridCells, gridWidth, gridHeight, null, cx + 1, cy, false, false);
    }
  } else if (cellLookup !== null) {
    northState = lookupNeighborState(null, 0, 0, cellLookup, cx, cy - 1, false, false);
    southState = lookupNeighborState(null, 0, 0, cellLookup, cx, cy + 1, false, false);
    westState = lookupNeighborState(null, 0, 0, cellLookup, cx - 1, cy, false, false);
    eastState = lookupNeighborState(null, 0, 0, cellLookup, cx + 1, cy, false, false);
  }
  return resolveDoorwayThresholdEdges(
    cx,
    cy,
    cellState,
    northState,
    southState,
    westState,
    eastState,
    gridCells,
    gridWidth,
    gridHeight,
    cellLookup,
    false,
    false,
  );
}

const CORRIDOR_GRAD_PREFIXES: Readonly<Record<FloorNumber, string>> = Object.freeze({
  1: '',
  2: 'f2:',
  3: 'f3:',
  4: 'f4:',
  5: 'f5:',
});

const MAX_CORRIDOR_KEY_CACHE_PER_FLOOR = 32;
const CORRIDOR_DEPTH_KEY_CACHES: Readonly<Record<FloorNumber, Map<number, CorridorDepthGradKeys>>> =
  Object.freeze({
    1: new Map<number, CorridorDepthGradKeys>(),
    2: new Map<number, CorridorDepthGradKeys>(),
    3: new Map<number, CorridorDepthGradKeys>(),
    4: new Map<number, CorridorDepthGradKeys>(),
    5: new Map<number, CorridorDepthGradKeys>(),
  });

function getCorridorDepthGradKeys(floor: FloorNumber, tsKey: number): CorridorDepthGradKeys {
  const cache = CORRIDOR_DEPTH_KEY_CACHES[floor];
  const existing = cache.get(tsKey);
  if (existing !== undefined) {
    return existing;
  }
  const gradPrefix = CORRIDOR_GRAD_PREFIXES[floor];
  const keys: CorridorDepthGradKeys = Object.freeze({
    northVis: `${gradPrefix}northShadow:${tsKey}:0.72`,
    northExp: `${gradPrefix}northShadow:${tsKey}:0.38`,
    westVis: `${gradPrefix}westShadow:${tsKey}:0.42`,
    westExp: `${gradPrefix}westShadow:${tsKey}:0.22`,
    southFacadeVis: `${gradPrefix}southFacade:${tsKey}:0.54`,
    southFacadeExp: `${gradPrefix}southFacade:${tsKey}:0.30`,
    abyssNVis: `${gradPrefix}abyssMistN:${tsKey}:0.56`,
    abyssNExp: `${gradPrefix}abyssMistN:${tsKey}:0.62`,
    abyssSVis: `${gradPrefix}abyssMistS:${tsKey}:0.56`,
    abyssSExp: `${gradPrefix}abyssMistS:${tsKey}:0.62`,
    abyssWVis: `${gradPrefix}abyssMistW:${tsKey}:0.56`,
    abyssWExp: `${gradPrefix}abyssMistW:${tsKey}:0.62`,
    abyssEVis: `${gradPrefix}abyssMistE:${tsKey}:0.56`,
    abyssEExp: `${gradPrefix}abyssMistE:${tsKey}:0.62`,
    twilightN: `${gradPrefix}twilightMistN:${tsKey}:0.22`,
    twilightS: `${gradPrefix}twilightMistS:${tsKey}:0.22`,
    twilightW: `${gradPrefix}twilightMistW:${tsKey}:0.22`,
    twilightE: `${gradPrefix}twilightMistE:${tsKey}:0.22`,
    mistNStrong: `${gradPrefix}mistN:${tsKey}:0.34`,
    mistNSoft: `${gradPrefix}mistN:${tsKey}:0.22`,
    mistSStrong: `${gradPrefix}mistS:${tsKey}:0.34`,
    mistSSoft: `${gradPrefix}mistS:${tsKey}:0.22`,
    mistWStrong: `${gradPrefix}mistW:${tsKey}:0.34`,
    mistWSoft: `${gradPrefix}mistW:${tsKey}:0.22`,
    mistEStrong: `${gradPrefix}mistE:${tsKey}:0.34`,
    mistESoft: `${gradPrefix}mistE:${tsKey}:0.22`,
  });
  if (cache.size >= MAX_CORRIDOR_KEY_CACHE_PER_FLOOR) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(tsKey, keys);
  return keys;
}

function resolveEdgeMistAlpha(
  neighborFog: FogState | null,
  isVisible: boolean,
): number {
  if (neighborFog === null) return 0;
  if (neighborFog === 'hidden') return isVisible ? 0.34 : 0.22;
  if (isVisible && neighborFog === 'explored') return 0.22;
  return 0;
}

export function drawCorridorDepthPass(
  ctx: CanvasRenderingContext2D,
  onScreenCells: readonly DungeonRenderCell[],
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: ReadonlyMap<string, DungeonRenderCell> | null,
  originX: number,
  originY: number,
  tileSize: number,
  floor: FloorNumber = 1,
): void {
  drawCorridorDepthPassInternal(
    ctx,
    onScreenCells,
    gridCells ?? null,
    gridWidth,
    gridHeight,
    sanitizePublicCellLookup(cellLookup),
    originX,
    originY,
    tileSize,
    floor,
  );
}

function drawCorridorDepthPassFromSnapshot(
  ctx: CanvasRenderingContext2D,
  snapshotCells: readonly number[],
  safeGridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  useSnapshotCache: boolean,
  useGridNbCache: boolean,
  originX: number,
  originY: number,
  tileSize: number,
  floor: FloorNumber,
): void {
  const snapLen = snapshotCells.length;
  if (
    !hasBasicCanvasCtx(ctx) ||
    typeof ctx.closePath !== 'function' ||
    typeof ctx.translate !== 'function' ||
    snapLen === 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(tileSize * 10) ||
    typeof floor !== 'number' ||
    !Number.isInteger(floor) ||
    floor < 1 ||
    floor > 5
  ) {
    return;
  }

  const depthStops = CORRIDOR_DEPTH_STOPS[floor];
  const gradKeys = getCorridorDepthGradKeys(floor, Math.round(tileSize * 10));
  const scale = tileSize / TILE_METRICS.size;
  const rimWidth = Math.max(1.2, 1.6 * scale);
  const northShadowH = tileSize * 0.28;
  const westShadowW = tileSize * 0.1;
  const capH = tileSize * 0.68;
  const faceH = tileSize - capH;
  const abyssFeather = tileSize * 0.34;
  const twilightFeather = tileSize * 0.28;
  const mistFeather = tileSize * 0.14;

  ctx.save();
  try {
    safeSetLineDash(ctx, EMPTY_LINE_DASH);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    for (let i = 0; i < snapLen; i += STATIC_SNAPSHOT_STRIDE) {
      const cx = snapshotCells[i];
      const cy = snapshotCells[i + 1];
      const state = snapshotCells[i + 2];
      if (cx === undefined || cy === undefined || state === undefined) {
        continue;
      }
      const cellFog = decodeFogFromState(state);
      if (cellFog === null || cellFog === 'hidden' || !Number.isFinite(cx) || !Number.isFinite(cy)) {
        continue;
      }

      const tx = originX + cx * tileSize;
      const ty = originY + cy * tileSize;
      if (
        !Number.isFinite(tx) ||
        !Number.isFinite(ty) ||
        !Number.isFinite(tx + tileSize) ||
        !Number.isFinite(ty + tileSize)
      ) {
        continue;
      }
      const isVisible = cellFog === 'visible';
      const walkable = (state & CELL_STATE_WALKABLE_MASK) !== 0;

      let northState = 0;
      let southState = 0;
      let westState = 0;
      let eastState = 0;
      if (safeGridCells !== null) {
        if (
          Number.isInteger(cx) &&
          Number.isInteger(cy) &&
          cx >= 0 &&
          cx < gridWidth &&
          cy >= 0 &&
          cy < gridHeight
        ) {
          northState = lookupNeighborState(
            safeGridCells,
            gridWidth,
            gridHeight,
            null,
            cx,
            cy - 1,
            useSnapshotCache,
            useGridNbCache,
          );
          southState = lookupNeighborState(
            safeGridCells,
            gridWidth,
            gridHeight,
            null,
            cx,
            cy + 1,
            useSnapshotCache,
            useGridNbCache,
          );
          westState = lookupNeighborState(
            safeGridCells,
            gridWidth,
            gridHeight,
            null,
            cx - 1,
            cy,
            useSnapshotCache,
            useGridNbCache,
          );
          eastState = lookupNeighborState(
            safeGridCells,
            gridWidth,
            gridHeight,
            null,
            cx + 1,
            cy,
            useSnapshotCache,
            useGridNbCache,
          );
        }
      } else if (cellLookup !== null) {
        northState = lookupNeighborState(
          null,
          0,
          0,
          cellLookup,
          cx,
          cy - 1,
          useSnapshotCache,
          false,
        );
        southState = lookupNeighborState(
          null,
          0,
          0,
          cellLookup,
          cx,
          cy + 1,
          useSnapshotCache,
          false,
        );
        westState = lookupNeighborState(
          null,
          0,
          0,
          cellLookup,
          cx - 1,
          cy,
          useSnapshotCache,
          false,
        );
        eastState = lookupNeighborState(
          null,
          0,
          0,
          cellLookup,
          cx + 1,
          cy,
          useSnapshotCache,
          false,
        );
      }

      if (!walkable) {
        // 2.5D south-facade vertical relief strictly on the exposed lower wall face (y >= 0.68 * tileSize)
        // when bordered on the south by a known walkable tile, leaving upper cap seals (y <= 0.55 * tileSize) clear.
        const hasNorthWalk = isKnownWalkableState(northState);
        const hasSouthWalk = isKnownWalkableState(southState);
        const hasWestWalk = isKnownWalkableState(westState);
        const hasEastWalk = isKnownWalkableState(eastState);
        if (hasSouthWalk) {
          const facadeGrad = getCachedTileLinearGradient(
            ctx,
            isVisible ? gradKeys.southFacadeVis : gradKeys.southFacadeExp,
            0,
            capH,
            0,
            tileSize,
            isVisible ? depthStops.southFacadeVis : depthStops.southFacadeExp,
          );
          fillLocalLinearGradientRect(ctx, tx, ty, 0, capH, tileSize, faceH, facadeGrad);
        }

        // Accentuate moonlit border edges where carved walls meet walkable corridors (>= 3.0:1 in both visible & explored states).
        // Floor 1 retains its locked 0.88 explored rim baseline; Floors 2-5 step explored rims down to 0.56
        // to keep visible-vs-explored FOV hierarchy unmistakable while still clearing >= 3.1:1 on 50% abyss-dimmed stone.
        if (hasNorthWalk || hasSouthWalk || hasWestWalk || hasEastWalk) {
          ctx.strokeStyle = isVisible ? depthStops.rimVisible : depthStops.rimExplored;
          ctx.lineWidth = rimWidth;
          ctx.beginPath();
          if (hasNorthWalk) {
            ctx.moveTo(tx, ty + rimWidth * 0.5);
            ctx.lineTo(tx + tileSize, ty + rimWidth * 0.5);
          }
          if (hasSouthWalk) {
            ctx.moveTo(tx, ty + tileSize - rimWidth * 0.5);
            ctx.lineTo(tx + tileSize, ty + tileSize - rimWidth * 0.5);
          }
          if (hasWestWalk) {
            ctx.moveTo(tx + rimWidth * 0.5, ty);
            ctx.lineTo(tx + rimWidth * 0.5, ty + tileSize);
          }
          if (hasEastWalk) {
            ctx.moveTo(tx + tileSize - rimWidth * 0.5, ty);
            ctx.lineTo(tx + tileSize - rimWidth * 0.5, ty + tileSize);
          }
          ctx.stroke();
        }
      } else {
        // Cast subtle architectural wall shadows onto adjacent walkable flagstones.
        if (isKnownWallState(northState)) {
          const shadow = getCachedTileLinearGradient(
            ctx,
            isVisible ? gradKeys.northVis : gradKeys.northExp,
            0,
            0,
            0,
            northShadowH,
            isVisible ? depthStops.northVisible : depthStops.northExplored,
          );
          fillLocalLinearGradientRect(ctx, tx, ty, 0, 0, tileSize, northShadowH, shadow);
        }
        if (isKnownWallState(westState)) {
          const shadow = getCachedTileLinearGradient(
            ctx,
            isVisible ? gradKeys.westVis : gradKeys.westExp,
            0,
            0,
            westShadowW,
            0,
            isVisible ? depthStops.westVisible : depthStops.westExplored,
          );
          fillLocalLinearGradientRect(ctx, tx, ty, 0, 0, westShadowW, tileSize, shadow);
        }
      }

      // Outer atmospheric fog-edge softening (0.34 abyss penumbra against hidden neighbors, 0.28 twilight
      // sight-boundary feather on visible tiles bordering explored neighbors), painted strictly BEFORE
      // the 0.14 inner mistFeather, doorway threshold sills, and Pass 2a wall seals.
      const northFog = decodeFogFromState(northState);
      const southFog = decodeFogFromState(southState);
      const westFog = decodeFogFromState(westState);
      const eastFog = decodeFogFromState(eastState);

      if (northFog !== null) {
        if (northFog === 'hidden') {
          const grad = getCachedTileLinearGradient(
            ctx,
            isVisible ? gradKeys.abyssNVis : gradKeys.abyssNExp,
            0,
            0,
            0,
            abyssFeather,
            isVisible ? depthStops.abyssMistVis : depthStops.abyssMistExp,
          );
          fillLocalLinearGradientRect(ctx, tx, ty, 0, 0, tileSize, abyssFeather, grad);
        } else if (isVisible && northFog === 'explored') {
          const grad = getCachedTileLinearGradient(
            ctx,
            gradKeys.twilightN,
            0,
            0,
            0,
            twilightFeather,
            depthStops.twilightMist,
          );
          fillLocalLinearGradientRect(ctx, tx, ty, 0, 0, tileSize, twilightFeather, grad);
        }
      }
      if (southFog !== null) {
        if (southFog === 'hidden') {
          const grad = getCachedTileLinearGradient(
            ctx,
            isVisible ? gradKeys.abyssSVis : gradKeys.abyssSExp,
            0,
            tileSize,
            0,
            tileSize - abyssFeather,
            isVisible ? depthStops.abyssMistVis : depthStops.abyssMistExp,
          );
          fillLocalLinearGradientRect(
            ctx,
            tx,
            ty,
            0,
            tileSize - abyssFeather,
            tileSize,
            abyssFeather,
            grad,
          );
        } else if (isVisible && southFog === 'explored') {
          const grad = getCachedTileLinearGradient(
            ctx,
            gradKeys.twilightS,
            0,
            tileSize,
            0,
            tileSize - twilightFeather,
            depthStops.twilightMist,
          );
          fillLocalLinearGradientRect(
            ctx,
            tx,
            ty,
            0,
            tileSize - twilightFeather,
            tileSize,
            twilightFeather,
            grad,
          );
        }
      }
      if (westFog !== null) {
        if (westFog === 'hidden') {
          const grad = getCachedTileLinearGradient(
            ctx,
            isVisible ? gradKeys.abyssWVis : gradKeys.abyssWExp,
            0,
            0,
            abyssFeather,
            0,
            isVisible ? depthStops.abyssMistVis : depthStops.abyssMistExp,
          );
          fillLocalLinearGradientRect(ctx, tx, ty, 0, 0, abyssFeather, tileSize, grad);
        } else if (isVisible && westFog === 'explored') {
          const grad = getCachedTileLinearGradient(
            ctx,
            gradKeys.twilightW,
            0,
            0,
            twilightFeather,
            0,
            depthStops.twilightMist,
          );
          fillLocalLinearGradientRect(ctx, tx, ty, 0, 0, twilightFeather, tileSize, grad);
        }
      }
      if (eastFog !== null) {
        if (eastFog === 'hidden') {
          const grad = getCachedTileLinearGradient(
            ctx,
            isVisible ? gradKeys.abyssEVis : gradKeys.abyssEExp,
            tileSize,
            0,
            tileSize - abyssFeather,
            0,
            isVisible ? depthStops.abyssMistVis : depthStops.abyssMistExp,
          );
          fillLocalLinearGradientRect(
            ctx,
            tx,
            ty,
            tileSize - abyssFeather,
            0,
            abyssFeather,
            tileSize,
            grad,
          );
        } else if (isVisible && eastFog === 'explored') {
          const grad = getCachedTileLinearGradient(
            ctx,
            gradKeys.twilightE,
            tileSize,
            0,
            tileSize - twilightFeather,
            0,
            depthStops.twilightMist,
          );
          fillLocalLinearGradientRect(
            ctx,
            tx,
            ty,
            tileSize - twilightFeather,
            0,
            twilightFeather,
            tileSize,
            grad,
          );
        }
      }

      // Soft nocturnal ink-mist feather along edges bordering hidden or explored fog.
      // Painted BEFORE doorway threshold sills so visible->explored doorways never veil carved sills.
      const northMist = resolveEdgeMistAlpha(northFog, isVisible);
      if (northMist > 0) {
        const grad = getCachedTileLinearGradient(
          ctx,
          northMist === 0.34 ? gradKeys.mistNStrong : gradKeys.mistNSoft,
          0,
          0,
          0,
          mistFeather,
          northMist === 0.34 ? depthStops.mistStrong : depthStops.mistSoft,
        );
        fillLocalLinearGradientRect(ctx, tx, ty, 0, 0, tileSize, mistFeather, grad);
      }
      const southMist = resolveEdgeMistAlpha(southFog, isVisible);
      if (southMist > 0) {
        const grad = getCachedTileLinearGradient(
          ctx,
          southMist === 0.34 ? gradKeys.mistSStrong : gradKeys.mistSSoft,
          0,
          tileSize,
          0,
          tileSize - mistFeather,
          southMist === 0.34 ? depthStops.mistStrong : depthStops.mistSoft,
        );
        fillLocalLinearGradientRect(ctx, tx, ty, 0, tileSize - mistFeather, tileSize, mistFeather, grad);
      }
      const westMist = resolveEdgeMistAlpha(westFog, isVisible);
      if (westMist > 0) {
        const grad = getCachedTileLinearGradient(
          ctx,
          westMist === 0.34 ? gradKeys.mistWStrong : gradKeys.mistWSoft,
          0,
          0,
          mistFeather,
          0,
          westMist === 0.34 ? depthStops.mistStrong : depthStops.mistSoft,
        );
        fillLocalLinearGradientRect(ctx, tx, ty, 0, 0, mistFeather, tileSize, grad);
      }
      const eastMist = resolveEdgeMistAlpha(eastFog, isVisible);
      if (eastMist > 0) {
        const grad = getCachedTileLinearGradient(
          ctx,
          eastMist === 0.34 ? gradKeys.mistEStrong : gradKeys.mistESoft,
          tileSize,
          0,
          tileSize - mistFeather,
          0,
          eastMist === 0.34 ? depthStops.mistStrong : depthStops.mistSoft,
        );
        fillLocalLinearGradientRect(ctx, tx, ty, tileSize - mistFeather, 0, mistFeather, tileSize, grad);
      }

      // Carved stone corridor-to-room doorway threshold sills (石槛), painted above corridor wall shadows
      // and mistFeather, strictly bounded within [tx, tx + tileSize] x [ty, ty + tileSize] with zero
      // hidden-tile leakage (legacy isCorridor === undefined requires a visible/explored 2x2 forward room quadrant).
      if (
        walkable &&
        tileSize >= DOORWAY_THRESHOLD_MIN_TILE_SIZE &&
        (state & CELL_STATE_CORRIDOR_MASK) !== CELL_STATE_EXPLICIT_ROOM_FLAG
      ) {
        const doorwayEdges = resolveDoorwayThresholdEdges(
          cx,
          cy,
          state,
          northState,
          southState,
          westState,
          eastState,
          safeGridCells,
          gridWidth,
          gridHeight,
          cellLookup,
          useSnapshotCache,
          useGridNbCache,
        );
        if ((doorwayEdges & DOORWAY_EDGE_EAST) !== 0) {
          drawDoorwayThresholdSill(ctx, floor, tx, ty, tileSize, 'east', isVisible);
        }
        if ((doorwayEdges & DOORWAY_EDGE_WEST) !== 0) {
          drawDoorwayThresholdSill(ctx, floor, tx, ty, tileSize, 'west', isVisible);
        }
        if ((doorwayEdges & DOORWAY_EDGE_NORTH) !== 0) {
          drawDoorwayThresholdSill(ctx, floor, tx, ty, tileSize, 'north', isVisible);
        }
        if ((doorwayEdges & DOORWAY_EDGE_SOUTH) !== 0) {
          drawDoorwayThresholdSill(ctx, floor, tx, ty, tileSize, 'south', isVisible);
        }
      }
    }
  } finally {
    ctx.restore();
  }
}

function drawCorridorDepthPassInternal(
  ctx: CanvasRenderingContext2D,
  onScreenCells: readonly DungeonRenderCell[],
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  originX: number,
  originY: number,
  tileSize: number,
  floor: FloorNumber,
  onScreenCellsLen?: number,
): void {
  const onScreenLen =
    onScreenCellsLen !== undefined ? onScreenCellsLen : readSafeCellListLength(onScreenCells);
  if (
    !hasBasicCanvasCtx(ctx) ||
    typeof ctx.closePath !== 'function' ||
    typeof ctx.translate !== 'function' ||
    onScreenLen === 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(tileSize * 10) ||
    typeof floor !== 'number' ||
    !Number.isInteger(floor) ||
    floor < 1 ||
    floor > 5
  ) {
    return;
  }

  const safeGridCells = hasSafeGridCells(gridCells, gridWidth, gridHeight) ? gridCells : null;
  const useGridNbCache =
    safeGridCells !== null && gridWidth * gridHeight <= MAX_CACHED_GRID_CELLS;
  const useLookupNbCache =
    cellLookup !== null || (safeGridCells !== null && !useGridNbCache);

  SCRATCH_STATIC_DRAW_CELLS.length = 0;
  if (SCRATCH_STATIC_GRID_NB_TOUCHED.length > 0) {
    resetStaticGridNeighborCache();
  }
  if (useLookupNbCache) {
    SCRATCH_STATIC_LOOKUP_NB_CACHE.clear();
  }

  try {
    for (let i = 0; i < onScreenLen; i += 1) {
      let cell: DungeonRenderCell | undefined;
      let cx = Number.NaN;
      let cy = Number.NaN;
      let fog: FogState = 'hidden';
      let walkable = false;
      let isCorridor: boolean | undefined;
      try {
        const raw = onScreenCells[i];
        if (raw === undefined || raw === null || typeof raw !== 'object') {
          continue;
        }
        cell = raw;
        cx = raw.x;
        cy = raw.y;
        fog = normalizeFogState(raw.fog);
        if (fog !== 'hidden') {
          walkable = Boolean(raw.walkable);
          if (walkable) {
            isCorridor = raw.isCorridor;
          }
        }
      } catch {
        continue;
      }
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        continue;
      }
      const state =
        fog === 'hidden'
          ? CELL_STATE_PRESENT
          : (encodeCorridorCode(isCorridor) << CELL_STATE_CORRIDOR_SHIFT) |
            CELL_STATE_PRESENT |
            ((encodeFogCode(fog) & 0x03) << 1) |
            (walkable ? CELL_STATE_WALKABLE_MASK : 0);
      preseedStaticNeighborCache(
        cx,
        cy,
        cell,
        state,
        safeGridCells,
        gridWidth,
        gridHeight,
        useGridNbCache,
        cellLookup,
      );
      if (fog === 'hidden') {
        continue;
      }
      const tx = originX + cx * tileSize;
      const ty = originY + cy * tileSize;
      if (
        !Number.isFinite(tx) ||
        !Number.isFinite(ty) ||
        !Number.isFinite(tx + tileSize) ||
        !Number.isFinite(ty + tileSize)
      ) {
        continue;
      }
      SCRATCH_STATIC_DRAW_CELLS.push(cx, cy, state);
    }

    drawCorridorDepthPassFromSnapshot(
      ctx,
      SCRATCH_STATIC_DRAW_CELLS,
      safeGridCells,
      gridWidth,
      gridHeight,
      cellLookup,
      true,
      useGridNbCache,
      originX,
      originY,
      tileSize,
      floor,
    );
  } finally {
    SCRATCH_STATIC_DRAW_CELLS.length = 0;
    if (SCRATCH_STATIC_GRID_NB_TOUCHED.length > 0) {
      resetStaticGridNeighborCache();
    }
    if (useLookupNbCache) {
      SCRATCH_STATIC_LOOKUP_NB_CACHE.clear();
    }
  }
}

let cachedLanternGlowSprite: HTMLCanvasElement | null = null;
let cachedViewportVignette: {
  width: number;
  height: number;
  floor: FloorNumber;
  canvas: HTMLCanvasElement;
} | null = null;
let reusableVignetteCanvas: HTMLCanvasElement | null = null;

const MAX_CONSECUTIVE_TILE_OFFSCREEN_FAILURES = 5;
let lanternGlowOffscreenFailures = new WeakMap<object, number>();
let vignetteOffscreenFailures = new WeakMap<object, number>();
let staticDungeonOffscreenFailures = new WeakMap<object, number>();
let activeViewportDepth = 0;
let activeViewportLanternGlowFailed = false;

function enterActiveViewport(): void {
  if (activeViewportDepth === 0) {
    activeViewportLanternGlowFailed = false;
  }
  activeViewportDepth += 1;
}

function exitActiveViewport(): void {
  activeViewportDepth = Math.max(0, activeViewportDepth - 1);
  if (activeViewportDepth === 0) {
    activeViewportLanternGlowFailed = false;
  }
}

function isTileOffscreenLatched(
  failures: WeakMap<object, number>,
  createElement: object,
): boolean {
  return (failures.get(createElement) ?? 0) >= MAX_CONSECUTIVE_TILE_OFFSCREEN_FAILURES;
}

function recordTileOffscreenFailure(
  failures: WeakMap<object, number>,
  createElement: object,
): void {
  const next = (failures.get(createElement) ?? 0) + 1;
  failures.set(createElement, next);
}

function resetTileOffscreenFailure(
  failures: WeakMap<object, number>,
  createElement: object,
): void {
  if (failures.has(createElement)) {
    failures.delete(createElement);
  }
}

function safeCreateLinearGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): CanvasGradient | null {
  if (typeof ctx.createLinearGradient !== 'function') {
    return null;
  }
  try {
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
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
  if (typeof ctx.createRadialGradient !== 'function') {
    return null;
  }
  try {
    const grad = ctx.createRadialGradient(x0, y0, r0, x1, y1, r1);
    if (grad == null || typeof grad.addColorStop !== 'function') {
      return null;
    }
    return grad;
  } catch {
    return null;
  }
}

function releaseCanvasBacking(canvas: HTMLCanvasElement): void {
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

function recordLanternGlowFailure(createElement: object): void {
  recordTileOffscreenFailure(lanternGlowOffscreenFailures, createElement);
  if (activeViewportDepth > 0) {
    activeViewportLanternGlowFailed = true;
  }
}

function getLanternGlowSprite(): HTMLCanvasElement | null {
  if (
    typeof document !== 'object' ||
    document === null ||
    typeof document.createElement !== 'function'
  ) {
    return null;
  }
  if (cachedLanternGlowSprite !== null) {
    return cachedLanternGlowSprite;
  }
  if (activeViewportDepth > 0 && activeViewportLanternGlowFailed) {
    return null;
  }
  const createElement = document.createElement;
  if (isTileOffscreenLatched(lanternGlowOffscreenFailures, createElement)) {
    return null;
  }
  const size = 128;
  const half = size * 0.5;
  let sprite: HTMLCanvasElement | null = null;
  try {
    sprite = document.createElement('canvas');
  } catch {
    recordLanternGlowFailure(createElement);
    return null;
  }
  if (sprite == null || typeof sprite.getContext !== 'function') {
    if (sprite != null && typeof sprite === 'object') {
      releaseCanvasBacking(sprite);
    }
    recordLanternGlowFailure(createElement);
    return null;
  }
  let sCtx: CanvasRenderingContext2D | null = null;
  try {
    sprite.width = size;
    sprite.height = size;
    sCtx = sprite.getContext('2d');
  } catch {
    sCtx = null;
  }
  if (
    sCtx == null ||
    typeof sCtx !== 'object' ||
    typeof sCtx.createRadialGradient !== 'function' ||
    typeof sCtx.fillRect !== 'function'
  ) {
    releaseCanvasBacking(sprite);
    recordLanternGlowFailure(createElement);
    return null;
  }
  try {
    const grad = sCtx.createRadialGradient(half, half, 0, half, half, half);
    if (grad == null || typeof grad.addColorStop !== 'function') {
      releaseCanvasBacking(sprite);
      recordLanternGlowFailure(createElement);
      return null;
    }
    grad.addColorStop(0, withAlpha(PALETTE.amberBright, 1));
    grad.addColorStop(0.28, withAlpha(PALETTE.amberPrimary, 0.68));
    grad.addColorStop(0.62, withAlpha(PALETTE.amberMuted, 0.28));
    grad.addColorStop(1, withAlpha(PALETTE.amberMuted, 0));
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, size, size);
  } catch {
    releaseCanvasBacking(sprite);
    recordLanternGlowFailure(createElement);
    return null;
  }
  resetTileOffscreenFailure(lanternGlowOffscreenFailures, createElement);
  cachedLanternGlowSprite = sprite;
  return sprite;
}

function drawLanternLightPool(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  peakAlpha: number,
): void {
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(radius) ||
    !Number.isFinite(peakAlpha) ||
    radius <= 0 ||
    peakAlpha <= 0 ||
    !Number.isFinite(radius * 2) ||
    !Number.isFinite(cx + radius) ||
    !Number.isFinite(cx - radius) ||
    !Number.isFinite(cy + radius) ||
    !Number.isFinite(cy - radius)
  ) {
    return;
  }
  const baseAlpha = readSafeGlobalAlpha(ctx);
  const clampedPeakAlpha = Math.min(1, peakAlpha);
  const sprite = typeof ctx.drawImage === 'function' ? getLanternGlowSprite() : null;
  if (sprite !== null) {
    let drewSprite = false;
    ctx.save();
    try {
      writeSafeGlobalAlpha(ctx, baseAlpha * clampedPeakAlpha);
      try {
        ctx.drawImage(sprite, cx - radius, cy - radius, radius * 2, radius * 2);
        drewSprite = true;
      } catch {
        drewSprite = false;
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
    if (drewSprite) {
      return;
    }
  }
  const grad = safeCreateRadialGradient(ctx, cx, cy, 0, cx, cy, radius);
  if (grad === null) {
    return;
  }
  try {
    grad.addColorStop(0, withAlpha(PALETTE.amberBright, 1));
    grad.addColorStop(0.28, withAlpha(PALETTE.amberPrimary, 0.68));
    grad.addColorStop(0.62, withAlpha(PALETTE.amberMuted, 0.28));
    grad.addColorStop(1, withAlpha(PALETTE.amberMuted, 0));
  } catch {
    return;
  }
  ctx.save();
  try {
    writeSafeGlobalAlpha(ctx, baseAlpha * clampedPeakAlpha);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  } finally {
    writeSafeGlobalAlpha(ctx, baseAlpha);
    ctx.restore();
  }
}

function fillViewportVignetteGradient(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  floor: FloorNumber,
): boolean {
  const palette = getFloorTheme(floor).palette;
  const abyssBg = palette.abyssBg;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const isCloisterMist = floor === 2;
  const isBellGallery = floor === 5;
  const innerRatio = isCloisterMist ? 0.3 : isBellGallery ? 0.34 : 0.36;
  const innerR = Math.max(1, Math.min(width, height) * innerRatio);
  const outerR = Math.max(innerR + 1, Math.hypot(cx, cy) * 1.04);

  const vignette = safeCreateRadialGradient(ctx, cx, cy, innerR, cx, cy, outerR);
  if (vignette === null) {
    return false;
  }
  try {
    if (isCloisterMist) {
      vignette.addColorStop(0, withAlpha(abyssBg, 0));
      vignette.addColorStop(0.46, withAlpha(palette.accentMid, 0.035));
      vignette.addColorStop(0.66, withAlpha(palette.accentDark, 0.12));
      vignette.addColorStop(0.84, withAlpha(abyssBg, 0.38));
      vignette.addColorStop(1, withAlpha(abyssBg, 0.62));
    } else if (isBellGallery) {
      vignette.addColorStop(0, withAlpha(abyssBg, 0));
      vignette.addColorStop(0.64, withAlpha(palette.wallFace, 0.14));
      vignette.addColorStop(0.86, withAlpha(abyssBg, 0.38));
      vignette.addColorStop(1, withAlpha(abyssBg, 0.66));
    } else {
      vignette.addColorStop(0, withAlpha(abyssBg, 0));
      vignette.addColorStop(0.62, withAlpha(abyssBg, 0.08));
      vignette.addColorStop(0.86, withAlpha(abyssBg, 0.34));
      vignette.addColorStop(1, withAlpha(abyssBg, 0.62));
    }
  } catch {
    return false;
  }
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);
  return true;
}

function drawViewportVignette(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  floor: FloorNumber = 1,
): void {
  if (
    typeof document === 'object' &&
    document !== null &&
    typeof document.createElement === 'function' &&
    typeof ctx.drawImage === 'function'
  ) {
    const createElement = document.createElement;
    const backingW = Math.max(1, Math.ceil(width));
    const backingH = Math.max(1, Math.ceil(height));
    if (
      cachedViewportVignette === null ||
      cachedViewportVignette.width !== backingW ||
      cachedViewportVignette.height !== backingH ||
      cachedViewportVignette.floor !== floor
    ) {
      const reusedPrev = cachedViewportVignette?.canvas ?? reusableVignetteCanvas;
      reusableVignetteCanvas = null;
      let canvas: HTMLCanvasElement | null = null;
      let attempted = false;
      if (reusedPrev !== null) {
        canvas = reusedPrev;
        attempted = true;
      } else if (!isTileOffscreenLatched(vignetteOffscreenFailures, createElement)) {
        attempted = true;
        try {
          canvas = document.createElement('canvas');
        } catch {
          canvas = null;
        }
      }
      cachedViewportVignette = null;
      if (attempted) {
        if (canvas != null && typeof canvas.getContext === 'function') {
          let vCtx: CanvasRenderingContext2D | null = null;
          let rasterized = false;
          try {
            if (canvas.width !== backingW) {
              canvas.width = backingW;
            }
            if (canvas.height !== backingH) {
              canvas.height = backingH;
            }
            vCtx = canvas.getContext('2d');
            if (
              vCtx != null &&
              typeof vCtx === 'object' &&
              typeof vCtx.createRadialGradient === 'function' &&
              typeof vCtx.fillRect === 'function'
            ) {
              if (typeof vCtx.clearRect === 'function') {
                vCtx.clearRect(0, 0, backingW, backingH);
              }
              rasterized = fillViewportVignetteGradient(vCtx, backingW, backingH, floor);
            }
          } catch {
            rasterized = false;
          }
          if (rasterized) {
            resetTileOffscreenFailure(vignetteOffscreenFailures, createElement);
            cachedViewportVignette = { width: backingW, height: backingH, floor, canvas };
          } else {
            recordTileOffscreenFailure(vignetteOffscreenFailures, createElement);
            releaseCanvasBacking(canvas);
            cachedViewportVignette = null;
          }
        } else {
          recordTileOffscreenFailure(vignetteOffscreenFailures, createElement);
          if (canvas != null && typeof canvas === 'object') {
            releaseCanvasBacking(canvas);
          }
          cachedViewportVignette = null;
        }
      }
    }
    if (
      cachedViewportVignette !== null &&
      cachedViewportVignette.width === backingW &&
      cachedViewportVignette.height === backingH &&
      cachedViewportVignette.floor === floor
    ) {
      try {
        ctx.drawImage(cachedViewportVignette.canvas, 0, 0);
        return;
      } catch {
        // Fall through to direct radial gradient vignette when offscreen drawImage throws.
      }
    }
  }

  fillViewportVignetteGradient(ctx, width, height, floor);
}

const MAX_PLAYER_CLOAK_GRADIENTS_PER_CTX = 16;
let playerCloakGradByCtx = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();

function getCachedPlayerCloakGradient(
  ctx: CanvasRenderingContext2D,
  topRelY: number,
  botRelY: number,
): CanvasGradient | null {
  if (typeof ctx.createLinearGradient !== 'function') {
    return null;
  }
  let cache = playerCloakGradByCtx.get(ctx);
  if (cache === undefined) {
    cache = new Map<string, CanvasGradient>();
    playerCloakGradByCtx.set(ctx, cache);
  }
  const key = `${Math.round(topRelY * 2)}:${Math.round(botRelY * 2)}`;
  const existing = cache.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const grad = safeCreateLinearGradient(ctx, 0, topRelY, 0, botRelY);
  if (grad === null) {
    return null;
  }
  try {
    grad.addColorStop(0, PALETTE.bgElevated);
    grad.addColorStop(0.45, PALETTE.bgPanel);
    grad.addColorStop(1, PALETTE.inkDeep);
  } catch {
    return null;
  }
  if (cache.size >= MAX_PLAYER_CLOAK_GRADIENTS_PER_CTX) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, grad);
  return grad;
}

const MAX_TILE_LINEAR_GRAD_CACHE = 256;
let tileLinearGradByCtx = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();

function getCachedTileLinearGradient(
  ctx: CanvasRenderingContext2D,
  key: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  stops: readonly (readonly [number, string])[],
): CanvasGradient | null {
  if (typeof ctx.createLinearGradient !== 'function') {
    return null;
  }
  let cache = tileLinearGradByCtx.get(ctx);
  if (cache === undefined) {
    cache = new Map<string, CanvasGradient>();
    tileLinearGradByCtx.set(ctx, cache);
  }
  const existing = cache.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const grad = safeCreateLinearGradient(ctx, x0, y0, x1, y1);
  if (grad === null) {
    return null;
  }
  try {
    for (const [offset, color] of stops) {
      grad.addColorStop(offset, color);
    }
  } catch {
    return null;
  }
  if (cache.size >= MAX_TILE_LINEAR_GRAD_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, grad);
  return grad;
}

function fillLocalLinearGradientRect(
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  grad: CanvasGradient | null,
): void {
  if (grad === null || typeof ctx.translate !== 'function') {
    return;
  }
  ctx.save();
  try {
    ctx.translate(originX, originY);
    ctx.fillStyle = grad;
    ctx.fillRect(rx, ry, rw, rh);
  } finally {
    ctx.restore();
  }
}

// Packed per-cell static-cache state (2 bytes per grid cell in Uint16Array):
//   bits 14..12 (0x7000): explicit framingMarker code (0 = none/invalid, 1..6 FramedSpecialRoomMarker)
//   bit 11 (0x800): deferred flooded static floor seal (active corrodeTide mask on visible static-marked tile)
//   bits 10..9 (0x600): isCorridor tri-state (0 = undefined, 1 = false, 2 = true)
//   bit 8 (0x100): cell present in dungeon.cells (1 = present, 0 = absent)
//   bit 7 (0x080): hasLantern (0 | 1)
//   bits 6..3 (0x078): marker code (0..15; 0..11 RoomMarker values, 15 fallback)
//   bits 2..1 (0x006): fog code (0 = hidden, 1 = explored, 2 = visible)
//   bit 0 (0x001): walkable (0 | 1)
const CELL_STATE_FRAMING_SHIFT = 12;
const CELL_STATE_FRAMING_MASK = 0x7000;
const CELL_STATE_DEFERRED_TIDE_SEAL = 0x800;
const CELL_STATE_CORRIDOR_SHIFT = 9;
const CELL_STATE_CORRIDOR_MASK = 0x600;
const CELL_STATE_PRESENT = 0x100;
const CELL_STATE_LANTERN_MASK = 0x80;
const CELL_STATE_MARKER_SHIFT = 3;
const CELL_STATE_MARKER_MASK = 0x78;
const CELL_STATE_FOG_MASK = 0x06;
const CELL_STATE_WALKABLE_MASK = 0x01;
const CELL_STATE_NEIGHBOR_MASK =
  CELL_STATE_PRESENT | CELL_STATE_FOG_MASK | CELL_STATE_WALKABLE_MASK; // 0x107: present | fog | walkable (Pass 1 walls/walkables & Pass 2 depth; cardinal isCorridor flips handled via CELL_STATE_CORRIDOR_MASK)
const CELL_STATE_PRESENT_WALKABLE = CELL_STATE_PRESENT | CELL_STATE_WALKABLE_MASK;
const CELL_STATE_IMPLICIT_WALKABLE_MASK =
  CELL_STATE_CORRIDOR_MASK | CELL_STATE_PRESENT | CELL_STATE_WALKABLE_MASK;
const CELL_STATE_EXPLICIT_ROOM_FLAG = 1 << CELL_STATE_CORRIDOR_SHIFT;
const CELL_STATE_EXPLICIT_CORRIDOR_FLAG = 2 << CELL_STATE_CORRIDOR_SHIFT;
const MAX_CACHED_GRID_CELLS = 65536;
const INCREMENTAL_DIRTY_FLOOR_RATIO = 0.4;
const INCREMENTAL_WALKABLE_DIFF_RATIO = 0.1;
const EMPTY_UINT8 = new Uint8Array(0);
const EMPTY_UINT16 = new Uint16Array(0);

function encodeCorridorCode(isCorridor: boolean | undefined): number {
  return isCorridor === true ? 2 : isCorridor === false ? 1 : 0;
}

function isKnownWalkableState(state: number): boolean {
  return (
    (state & CELL_STATE_PRESENT_WALKABLE) === CELL_STATE_PRESENT_WALKABLE &&
    (state & CELL_STATE_FOG_MASK) !== 0
  );
}

function isKnownWallState(state: number): boolean {
  return (
    (state & CELL_STATE_PRESENT_WALKABLE) === CELL_STATE_PRESENT &&
    (state & CELL_STATE_FOG_MASK) !== 0
  );
}

function isPresentNonWallState(state: number): boolean {
  return (state & CELL_STATE_PRESENT) !== 0 && !isKnownWallState(state);
}

function isImplicitWalkableState(state: number): boolean {
  return (
    (state & CELL_STATE_IMPLICIT_WALKABLE_MASK) === CELL_STATE_PRESENT_WALKABLE &&
    (state & CELL_STATE_FOG_MASK) !== 0
  );
}

function isCorridorEligibleWalkableState(state: number): boolean {
  return (
    isKnownWalkableState(state) &&
    (state & CELL_STATE_CORRIDOR_MASK) !== CELL_STATE_EXPLICIT_ROOM_FLAG
  );
}

function encodeFramingMarkerCode(framingMarker: unknown): number {
  switch (framingMarker) {
    case 'relic':
      return 1;
    case 'sanctuary':
      return 2;
    case 'boss':
      return 3;
    case 'vault':
      return 4;
    case 'altar':
      return 5;
    case 'elite':
      return 6;
    default:
      return 0;
  }
}

function readSafeCellFramingMarker(cell: DungeonRenderCell): FramedSpecialRoomMarker | undefined {
  let raw: unknown;
  try {
    raw = cell.framingMarker;
  } catch {
    return undefined;
  }
  return isFramedSpecialRoomMarker(raw) ? raw : undefined;
}

function isFramedSpecialRoomMarkerCode(markerCode: number): boolean {
  return (
    markerCode === 3 || // relic
    markerCode === 4 || // sanctuary
    markerCode === 6 || // boss
    markerCode === 7 || // vault
    markerCode === 9 || // altar
    markerCode === 10 // elite
  );
}

function resolveEffectiveFramingCodeFromState(state: number): number {
  const explicitCode = (state & CELL_STATE_FRAMING_MASK) >> CELL_STATE_FRAMING_SHIFT;
  if (explicitCode !== 0) {
    return explicitCode;
  }
  const markerCode = (state & CELL_STATE_MARKER_MASK) >> CELL_STATE_MARKER_SHIFT;
  if (!isFramedSpecialRoomMarkerCode(markerCode)) {
    return 0;
  }
  switch (markerCode) {
    case 3:
      return 1;
    case 4:
      return 2;
    case 6:
      return 3;
    case 7:
      return 4;
    case 9:
      return 5;
    case 10:
      return 6;
    default:
      return 0;
  }
}

function isKnownFramedSpecialRoomState(state: number): boolean {
  return isKnownWalkableState(state) && resolveEffectiveFramingCodeFromState(state) !== 0;
}

function isSurroundingInlayCandidateState(state: number): boolean {
  return (
    isKnownWalkableState(state) &&
    (state & CELL_STATE_MARKER_MASK) === 0 &&
    (state & CELL_STATE_FRAMING_MASK) === 0 &&
    (state & CELL_STATE_CORRIDOR_MASK) !== CELL_STATE_EXPLICIT_CORRIDOR_FLAG
  );
}

function encodeFogCode(fog: FogState): number {
  return fog === 'visible' ? 2 : fog === 'explored' ? 1 : 0;
}

function encodeMarkerCode(marker: RoomMarker): number {
  switch (marker) {
    case 'none':
      return 0;
    case 'entrance':
      return 1;
    case 'encounter':
      return 2;
    case 'relic':
      return 3;
    case 'sanctuary':
      return 4;
    case 'exit':
      return 5;
    case 'boss':
      return 6;
    case 'vault':
      return 7;
    case 'trap':
      return 8;
    case 'altar':
      return 9;
    case 'elite':
      return 10;
    case 'secret':
      return 11;
    default:
      return 15;
  }
}

type CorrodeTidePhase = CorrodeTideRenderState['phase'];

interface ActiveCorrodeTideSnapshot {
  phase: CorrodeTidePhase;
  mask: readonly boolean[] | null;
}

const SCRATCH_ACTIVE_CORRODE_TIDE: ActiveCorrodeTideSnapshot = {
  phase: 'calm',
  mask: null,
};

function readSafeFloodedMaskEntry(mask: readonly boolean[], idx: number): boolean {
  try {
    return mask[idx] === true;
  } catch {
    return false;
  }
}

function resolveActiveCorrodeTideSnapshot(
  dungeon: DungeonRenderView,
  gridWidth: number,
  gridHeight: number,
): boolean {
  SCRATCH_ACTIVE_CORRODE_TIDE.phase = 'calm';
  SCRATCH_ACTIVE_CORRODE_TIDE.mask = null;
  if (
    !Number.isSafeInteger(gridWidth) ||
    !Number.isSafeInteger(gridHeight) ||
    gridWidth <= 0 ||
    gridHeight <= 0
  ) {
    return false;
  }
  const totalCells = gridWidth * gridHeight;
  if (!Number.isSafeInteger(totalCells) || totalCells <= 0) {
    return false;
  }
  let corrodeTide: unknown;
  try {
    corrodeTide = dungeon.corrodeTide;
  } catch {
    return false;
  }
  if (corrodeTide === null || corrodeTide === undefined || typeof corrodeTide !== 'object') {
    return false;
  }
  let phase: unknown;
  let mask: unknown;
  try {
    const tide = corrodeTide as { readonly phase?: unknown; readonly floodedMask?: unknown };
    phase = tide.phase;
    mask = tide.floodedMask;
  } catch {
    return false;
  }
  if (phase !== 'calm' && phase !== 'warning' && phase !== 'surge') {
    return false;
  }
  if (mask === undefined || mask === null || typeof mask !== 'object') {
    return false;
  }
  try {
    const maskLen: unknown = (mask as { readonly length?: unknown }).length;
    if (typeof maskLen !== 'number' || !Number.isSafeInteger(maskLen) || maskLen < totalCells) {
      return false;
    }
  } catch {
    return false;
  }
  SCRATCH_ACTIVE_CORRODE_TIDE.phase = phase;
  SCRATCH_ACTIVE_CORRODE_TIDE.mask = mask as readonly boolean[];
  return true;
}

function tryReadCellFog(cell: DungeonRenderCell | undefined): FogState | null {
  if (cell === undefined || cell === null || typeof cell !== 'object') {
    return null;
  }
  try {
    return normalizeFogState(cell.fog);
  } catch {
    return null;
  }
}

function isKnownCorridorState(state: number): boolean {
  return (
    isKnownWalkableState(state) &&
    (state & CELL_STATE_CORRIDOR_MASK) === CELL_STATE_EXPLICIT_CORRIDOR_FLAG
  );
}

function decodeFogFromState(state: number): FogState | null {
  if ((state & CELL_STATE_PRESENT) === 0) {
    return null;
  }
  const fogCode = (state & CELL_STATE_FOG_MASK) >> 1;
  return fogCode === 2 ? 'visible' : fogCode === 1 ? 'explored' : 'hidden';
}

const DECODED_ROOM_MARKERS: readonly RoomMarker[] = Object.freeze([
  'none',
  'entrance',
  'encounter',
  'relic',
  'sanctuary',
  'exit',
  'boss',
  'vault',
  'trap',
  'altar',
  'elite',
  'secret',
]);

function decodeMarkerFromState(state: number): RoomMarker {
  const code = (state & CELL_STATE_MARKER_MASK) >> CELL_STATE_MARKER_SHIFT;
  return DECODED_ROOM_MARKERS[code] ?? 'none';
}

const DECODED_FRAMING_MARKERS: readonly (FramedSpecialRoomMarker | null)[] = Object.freeze([
  null,
  'relic',
  'sanctuary',
  'boss',
  'vault',
  'altar',
  'elite',
]);

function decodeEffectiveFramingMarkerFromState(state: number): FramedSpecialRoomMarker | null {
  return DECODED_FRAMING_MARKERS[resolveEffectiveFramingCodeFromState(state)] ?? null;
}

function readSafeNeighborPackedState(cell: DungeonRenderCell | undefined): number {
  if (cell === undefined || cell === null || typeof cell !== 'object') {
    return 0;
  }
  try {
    const fog = normalizeFogState(cell.fog);
    if (fog === 'hidden') {
      return CELL_STATE_PRESENT;
    }
    const walkable = Boolean(cell.walkable);
    let isCorridor: boolean | undefined;
    let marker: RoomMarker = 'none';
    let framingMarker: FramedSpecialRoomMarker | undefined;
    if (walkable) {
      isCorridor = cell.isCorridor;
      try {
        marker = cell.marker;
      } catch {
        marker = 'none';
      }
      framingMarker = readSafeCellFramingMarker(cell);
    }
    return (
      (encodeFramingMarkerCode(framingMarker) << CELL_STATE_FRAMING_SHIFT) |
      (encodeCorridorCode(isCorridor) << CELL_STATE_CORRIDOR_SHIFT) |
      CELL_STATE_PRESENT |
      ((encodeMarkerCode(marker) & 0x0f) << CELL_STATE_MARKER_SHIFT) |
      ((encodeFogCode(fog) & 0x03) << 1) |
      (walkable ? CELL_STATE_WALKABLE_MASK : 0)
    );
  } catch {
    return 0;
  }
}

function shouldDeferFloodedFloorSealFromFields(
  walkable: boolean,
  fog: FogState,
  marker: RoomMarker,
  cx: number,
  cy: number,
  deferredSealMask: readonly boolean[] | null,
  gridWidth: number,
  gridHeight: number,
): boolean {
  if (deferredSealMask === null) {
    return false;
  }
  if (!walkable || fog !== 'visible') {
    return false;
  }
  if (
    marker === 'none' ||
    marker === 'exit' ||
    marker === 'boss' ||
    !hasKnownRoomMarkerStyle(marker)
  ) {
    return false;
  }
  try {
    return (
      Number.isInteger(cx) &&
      Number.isInteger(cy) &&
      cx >= 0 &&
      cx < gridWidth &&
      cy >= 0 &&
      cy < gridHeight &&
      deferredSealMask[cy * gridWidth + cx] === true
    );
  } catch {
    return false;
  }
}

function shouldDeferFloodedFloorSeal(
  cell: DungeonRenderCell,
  deferredSealMask: readonly boolean[] | null,
  gridWidth: number,
  gridHeight: number,
): boolean {
  if (deferredSealMask === null) {
    return false;
  }
  try {
    return shouldDeferFloodedFloorSealFromFields(
      Boolean(cell.walkable),
      normalizeFogState(cell.fog),
      cell.marker,
      cell.x,
      cell.y,
      deferredSealMask,
      gridWidth,
      gridHeight,
    );
  } catch {
    return false;
  }
}

function packCellStateFromFields(
  walkable: boolean,
  fog: FogState,
  marker: RoomMarker,
  hasLantern: boolean,
  isCorridor: boolean | undefined,
  framingMarker: FramedSpecialRoomMarker | undefined,
  deferredTideSeal = false,
): number {
  return (
    (encodeFramingMarkerCode(framingMarker) << CELL_STATE_FRAMING_SHIFT) |
    (deferredTideSeal ? CELL_STATE_DEFERRED_TIDE_SEAL : 0) |
    (encodeCorridorCode(isCorridor) << CELL_STATE_CORRIDOR_SHIFT) |
    CELL_STATE_PRESENT |
    (hasLantern ? CELL_STATE_LANTERN_MASK : 0) |
    ((encodeMarkerCode(marker) & 0x0f) << 3) |
    ((encodeFogCode(fog) & 0x03) << 1) |
    (walkable ? CELL_STATE_WALKABLE_MASK : 0)
  );
}

function packCellState(cell: DungeonRenderCell, deferredTideSeal = false): number {
  return packCellStateFromFields(
    Boolean(cell.walkable),
    normalizeFogState(cell.fog),
    cell.marker,
    Boolean(cell.hasLantern),
    cell.isCorridor,
    readSafeCellFramingMarker(cell),
    deferredTideSeal,
  );
}

interface DungeonStaticSignature {
  floor: FloorNumber;
  h1: number;
  h2: number;
  width: number;
  height: number;
  cellCount: number;
  showPlayerLight: boolean;
}

const SCRATCH_STATIC_SIGNATURE: DungeonStaticSignature = {
  floor: 1,
  h1: 0,
  h2: 0,
  width: 0,
  height: 0,
  cellCount: 0,
  showPlayerLight: false,
};
const SCRATCH_COORD_F64 = new Float64Array(1);
const SCRATCH_COORD_U32 = new Uint32Array(SCRATCH_COORD_F64.buffer);

function computeDungeonStaticSignature(
  dungeon: DungeonRenderView,
  hasValidPlayer: boolean,
  deferredSealMask: readonly boolean[] | null = null,
): DungeonStaticSignature {
  const cells =
    dungeon.cells !== null &&
    dungeon.cells !== undefined &&
    typeof dungeon.cells.length === 'number'
      ? dungeon.cells
      : EMPTY_RENDER_CELLS;
  const resolvedFloor = resolveFloorNumber(dungeon.floor);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  h1 = Math.imul(h1 ^ resolvedFloor, 0x01000193);
  h2 = Math.imul(h2 ^ (resolvedFloor + 0x517cc1b7), 0x85ebca6b);
  h1 = Math.imul(h1 ^ dungeon.width, 0x01000193);
  h2 = Math.imul(h2 ^ (dungeon.width + 0x517cc1b7), 0x85ebca6b);
  h1 = Math.imul(h1 ^ dungeon.height, 0x01000193);
  h2 = Math.imul(h2 ^ (dungeon.height + 0x517cc1b7), 0x85ebca6b);
  h1 = Math.imul(h1 ^ cells.length, 0x01000193);
  h2 = Math.imul(h2 ^ (cells.length + 0x517cc1b7), 0x85ebca6b);

  const px = hasValidPlayer ? Math.round(dungeon.playerX) : -1;
  const py = hasValidPlayer ? Math.round(dungeon.playerY) : -1;
  let playerFogHidden = false;
  for (let i = 0; i < cells.length; i += 1) {
    let cx = Number.NaN;
    let cy = Number.NaN;
    let walkable = false;
    let fog: FogState = 'hidden';
    let marker: RoomMarker = 'none';
    let hasLantern = false;
    let isCorridor: boolean | undefined;
    let framingMarker: FramedSpecialRoomMarker | undefined;
    try {
      const cell = cells[i];
      if (cell === undefined || cell === null || typeof cell !== 'object') {
        continue;
      }
      cx = cell.x;
      cy = cell.y;
      walkable = Boolean(cell.walkable);
      fog = normalizeFogState(cell.fog);
      marker = cell.marker;
      hasLantern = Boolean(cell.hasLantern);
      isCorridor = cell.isCorridor;
      framingMarker = readSafeCellFramingMarker(cell);
    } catch {
      continue;
    }
    const deferSeal = shouldDeferFloodedFloorSealFromFields(
      walkable,
      fog,
      marker,
      cx,
      cy,
      deferredSealMask,
      dungeon.width,
      dungeon.height,
    );
    const packed =
      (encodeFramingMarkerCode(framingMarker) << 29) |
      (encodeCorridorCode(isCorridor) << 27) |
      ((cx & 0x1ff) << 18) |
      ((cy & 0x1ff) << 9) |
      ((walkable ? 1 : 0) << 8) |
      (encodeFogCode(fog) << 6) |
      ((encodeMarkerCode(marker) & 0x0f) << 2) |
      (deferSeal ? 2 : 0) |
      (hasLantern ? 1 : 0);
    h1 = Math.imul(h1 ^ packed, 0x01000193);
    h2 = Math.imul(h2 ^ (packed + 0x517cc1b7), 0x85ebca6b);
    if (
      (cx | 0) !== cx ||
      (cy | 0) !== cy ||
      cx < 0 ||
      cx > 0x1ff ||
      cy < 0 ||
      cy > 0x1ff
    ) {
      // Mix full IEEE-754 float64 coordinate bits + kind tag so negative, >511, fractional,
      // infinite, or NaN coordinates never collide under the 9-bit fast-path truncation.
      const xKind =
        typeof cx === 'number' ? (Number.isFinite(cx) ? 1 : Number.isNaN(cx) ? 2 : 3) : 4;
      const yKind =
        typeof cy === 'number' ? (Number.isFinite(cy) ? 1 : Number.isNaN(cy) ? 2 : 3) : 4;
      const extTag = 0x27d4eb2d ^ (xKind << 3) ^ yKind;
      h1 = Math.imul(h1 ^ extTag, 0x01000193);
      h2 = Math.imul(h2 ^ (extTag + 0x517cc1b7), 0x85ebca6b);

      SCRATCH_COORD_F64[0] =
        typeof cx === 'number' ? (Number.isNaN(cx) ? Number.NaN : cx === 0 ? 0 : cx) : Number.NaN;
      const xLo = SCRATCH_COORD_U32[0] ?? 0;
      const xHi = SCRATCH_COORD_U32[1] ?? 0;
      h1 = Math.imul(h1 ^ xLo, 0x01000193);
      h2 = Math.imul(h2 ^ (xLo + 0x517cc1b7), 0x85ebca6b);
      h1 = Math.imul(h1 ^ xHi, 0x01000193);
      h2 = Math.imul(h2 ^ (xHi + 0x517cc1b7), 0x85ebca6b);

      SCRATCH_COORD_F64[0] =
        typeof cy === 'number' ? (Number.isNaN(cy) ? Number.NaN : cy === 0 ? 0 : cy) : Number.NaN;
      const yLo = SCRATCH_COORD_U32[0] ?? 0;
      const yHi = SCRATCH_COORD_U32[1] ?? 0;
      h1 = Math.imul(h1 ^ yLo, 0x01000193);
      h2 = Math.imul(h2 ^ (yLo + 0x517cc1b7), 0x85ebca6b);
      h1 = Math.imul(h1 ^ yHi, 0x01000193);
      h2 = Math.imul(h2 ^ (yHi + 0x517cc1b7), 0x85ebca6b);
    }
    if (hasValidPlayer && cx === px && cy === py) {
      playerFogHidden = !isRevealedFog(fog);
    }
  }
  SCRATCH_STATIC_SIGNATURE.floor = resolvedFloor;
  SCRATCH_STATIC_SIGNATURE.h1 = h1 >>> 0;
  SCRATCH_STATIC_SIGNATURE.h2 = h2 >>> 0;
  SCRATCH_STATIC_SIGNATURE.width = dungeon.width;
  SCRATCH_STATIC_SIGNATURE.height = dungeon.height;
  SCRATCH_STATIC_SIGNATURE.cellCount = cells.length;
  SCRATCH_STATIC_SIGNATURE.showPlayerLight = hasValidPlayer && !playerFogHidden;
  return SCRATCH_STATIC_SIGNATURE;
}

interface StaticDungeonCache {
  dungeon: DungeonRenderView;
  floor: FloorNumber;
  corrodeTideMask: readonly boolean[] | null;
  sigH1: number;
  sigH2: number;
  sigWidth: number;
  sigHeight: number;
  sigCellCount: number;
  readonly width: number;
  readonly height: number;
  readonly pad: number;
  readonly tileSize: number;
  originX: number;
  originY: number;
  lastViewportOriginX: number;
  lastViewportOriginY: number;
  scrollStreakPxX: number;
  scrollStreakPxY: number;
  readonly gridWidth: number;
  readonly gridHeight: number;
  hasValidGrid: boolean;
  prevCellStates: Uint16Array;
  nextCellStates: Uint16Array;
  dirtyFlags: Uint8Array;
  gridCells: Array<DungeonRenderCell | undefined>;
  cellLookup: PackedCellLookup | null;
  readonly dirtyDrawCells: DungeonRenderCell[];
  readonly canvas: HTMLCanvasElement;
  readonly canvasCtx: CanvasRenderingContext2D | null;
  readonly visibleWalkableCells: DungeonRenderCell[];
  readonly exploredWalkableCells: DungeonRenderCell[];
  readonly visibleWallCells: DungeonRenderCell[];
  readonly activeLanternCells: DungeonRenderCell[];
  readonly animatedSealCells: DungeonRenderCell[];
  readonly animatedLanternSconceCells: DungeonRenderCell[];
  showPlayerLight: boolean;
}

export interface ReleaseTileFloorCacheOptions {
  readonly preserveCanvasBacking?: boolean;
  readonly keepVignetteFloor?: number;
}

interface ReusableStaticCanvasBacking {
  readonly canvas: HTMLCanvasElement;
  readonly canvasCtx: CanvasRenderingContext2D | null;
  floor: FloorNumber | null;
}

let cachedStaticDungeon: StaticDungeonCache | null = null;
let reusableStaticBacking: ReusableStaticCanvasBacking | null = null;

/**
 * Reusable zero-allocation single-read snapshot buffers for `renderStaticTilesToContext`
 * and `drawCorridorDepthPassInternal` (cleared in `finally` & `releaseTileFloorCache()`).
 */
const STATIC_SNAPSHOT_STRIDE = 3;
const SCRATCH_STATIC_DRAW_CELLS: number[] = [];
const SCRATCH_STATIC_GRID_NB_CACHE: number[] = [];
const SCRATCH_STATIC_GRID_NB_TOUCHED: number[] = [];
const SCRATCH_STATIC_GRID_ORDER: number[] = [];
const SCRATCH_STATIC_LOOKUP_NB_CACHE = new Map<number | string, number>();

function resetStaticGridNeighborCache(): void {
  for (let i = 0; i < SCRATCH_STATIC_GRID_NB_TOUCHED.length; i += 1) {
    const idx = SCRATCH_STATIC_GRID_NB_TOUCHED[i];
    if (idx !== undefined) {
      SCRATCH_STATIC_GRID_NB_CACHE[idx] = 0;
    }
  }
  SCRATCH_STATIC_GRID_NB_TOUCHED.length = 0;
}

function preseedStaticNeighborCache(
  cx: number,
  cy: number,
  cell: DungeonRenderCell,
  state: number,
  safeGridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  useGridNbCache: boolean,
  cellLookup: AnyCellLookup | null,
): void {
  if (safeGridCells !== null) {
    if (
      Number.isInteger(cx) &&
      Number.isInteger(cy) &&
      cx >= 0 &&
      cx < gridWidth &&
      cy >= 0 &&
      cy < gridHeight
    ) {
      const gridIdx = cy * gridWidth + cx;
      if (readSafeGridCell(safeGridCells, gridIdx) === cell) {
        if (useGridNbCache) {
          const prev = SCRATCH_STATIC_GRID_NB_CACHE[gridIdx];
          if (prev === undefined || prev === 0) {
            SCRATCH_STATIC_GRID_NB_TOUCHED.push(gridIdx);
          }
          SCRATCH_STATIC_GRID_NB_CACHE[gridIdx] = state + 1;
        } else {
          SCRATCH_STATIC_LOOKUP_NB_CACHE.set(packCellCoord(cx, cy), state);
        }
      }
    }
  } else if (cellLookup !== null) {
    if (getCellFromLookup(cellLookup, cx, cy) === cell) {
      SCRATCH_STATIC_LOOKUP_NB_CACHE.set(packCellCoord(cx, cy), state);
    }
  }
}

function lookupNeighborState(
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  x: number,
  y: number,
  useSnapshotCache: boolean,
  useGridNbCache: boolean,
): number {
  if (gridCells !== null) {
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      !Number.isInteger(gridWidth) ||
      !Number.isInteger(gridHeight) ||
      gridWidth <= 0 ||
      gridHeight <= 0 ||
      x < 0 ||
      x >= gridWidth ||
      y < 0 ||
      y >= gridHeight
    ) {
      return 0;
    }
    const gridIdx = y * gridWidth + x;
    if (useSnapshotCache) {
      if (useGridNbCache) {
        const cached = SCRATCH_STATIC_GRID_NB_CACHE[gridIdx];
        if (cached !== undefined && cached !== 0) {
          return cached - 1;
        }
        const packed = readSafeNeighborPackedState(readSafeGridCell(gridCells, gridIdx));
        SCRATCH_STATIC_GRID_NB_CACHE[gridIdx] = packed + 1;
        SCRATCH_STATIC_GRID_NB_TOUCHED.push(gridIdx);
        return packed;
      }
      const key = packCellCoord(x, y);
      const cached = SCRATCH_STATIC_LOOKUP_NB_CACHE.get(key);
      if (cached !== undefined) {
        return cached;
      }
      const packed = readSafeNeighborPackedState(readSafeGridCell(gridCells, gridIdx));
      SCRATCH_STATIC_LOOKUP_NB_CACHE.set(key, packed);
      return packed;
    }
    return readSafeNeighborPackedState(readSafeGridCell(gridCells, gridIdx));
  }
  if (cellLookup !== null) {
    if (useSnapshotCache) {
      const key = packCellCoord(x, y);
      const cached = SCRATCH_STATIC_LOOKUP_NB_CACHE.get(key);
      if (cached !== undefined) {
        return cached;
      }
      const packed = readSafeNeighborPackedState(getCellFromLookup(cellLookup, x, y));
      SCRATCH_STATIC_LOOKUP_NB_CACHE.set(key, packed);
      return packed;
    }
    return readSafeNeighborPackedState(getCellFromLookup(cellLookup, x, y));
  }
  return 0;
}

function releaseStaticDungeonCache(cache: StaticDungeonCache): void {
  releaseTileContextCaches(cache.canvasCtx);
  releaseCanvasBacking(cache.canvas);
  cache.gridCells.length = 0;
  if (cache.cellLookup !== null) {
    cache.cellLookup.packed.clear();
    cache.cellLookup = null;
  }
  cache.dirtyDrawCells.length = 0;
  cache.visibleWalkableCells.length = 0;
  cache.exploredWalkableCells.length = 0;
  cache.visibleWallCells.length = 0;
  cache.activeLanternCells.length = 0;
  cache.animatedSealCells.length = 0;
  cache.animatedLanternSconceCells.length = 0;
  cache.corrodeTideMask = null;
}

/**
 * Drops cached Canvas2D tile/player gradients associated with a single rendering context.
 */
export function releaseTileContextCaches(ctx: CanvasRenderingContext2D | null | undefined): void {
  if (ctx != null) {
    playerCloakGradByCtx.delete(ctx);
    tileLinearGradByCtx.delete(ctx);
  }
}

/**
 * Releases floor-specific static dungeon & viewport vignette caches and transient scratch pools
 * (e.g., on floor transitions or run restarts) while keeping the tiny 128x128 floor-independent
 * lantern glow sprite warm.
 *
 * When `options?.preserveCanvasBacking === true`, all detached dungeon/cell object references and
 * signature metadata are cleared so the next render always paints fresh floor terrain, while the
 * allocated static dungeon & vignette backing canvases are retained for same-size reuse (and if
 * `keepVignetteFloor` matches the cached vignette floor, the vignette is kept warm with zero redraw).
 * Calling `releaseTileFloorCache()` with no arguments (or `disposeTileCaches()`) always zeroes and
 * drops all active and pooled large canvases.
 */
export function releaseTileFloorCache(options?: ReleaseTileFloorCacheOptions): void {
  const preserveBacking = options?.preserveCanvasBacking === true;

  if (preserveBacking) {
    const keepFloor = options?.keepVignetteFloor;
    if (cachedViewportVignette !== null) {
      if (keepFloor !== undefined && cachedViewportVignette.floor === keepFloor) {
        const staleReusableVig = reusableVignetteCanvas;
        if (staleReusableVig !== null && staleReusableVig !== cachedViewportVignette.canvas) {
          reusableVignetteCanvas = null;
          releaseCanvasBacking(staleReusableVig);
        }
      } else {
        const vigCanvas = cachedViewportVignette.canvas;
        cachedViewportVignette = null;
        const staleReusableVig = reusableVignetteCanvas;
        reusableVignetteCanvas = vigCanvas.width > 0 && vigCanvas.height > 0 ? vigCanvas : null;
        if (staleReusableVig !== null && staleReusableVig !== vigCanvas) {
          releaseCanvasBacking(staleReusableVig);
        }
      }
    }

    if (cachedStaticDungeon !== null) {
      const prev = cachedStaticDungeon;
      cachedStaticDungeon = null;
      const prevCanvas = prev.canvas;
      const prevCtx = prev.canvasCtx;
      const prevFloor = prev.floor;
      const keepPrevGradients = keepFloor !== undefined && prevFloor === keepFloor;
      if (!keepPrevGradients) {
        releaseTileContextCaches(prevCtx);
      }
      prev.sigH1 = 0;
      prev.sigH2 = 0;
      prev.sigWidth = 0;
      prev.sigHeight = 0;
      prev.sigCellCount = 0;
      prev.floor = 1;
      prev.gridCells.length = 0;
      if (prev.cellLookup !== null) {
        prev.cellLookup.packed.clear();
        prev.cellLookup = null;
      }
      prev.dirtyDrawCells.length = 0;
      prev.visibleWalkableCells.length = 0;
      prev.exploredWalkableCells.length = 0;
      prev.visibleWallCells.length = 0;
      prev.activeLanternCells.length = 0;
      prev.animatedSealCells.length = 0;
      prev.animatedLanternSconceCells.length = 0;

      const staleReusableStatic = reusableStaticBacking;
      if (prevCanvas.width > 0 && prevCanvas.height > 0) {
        reusableStaticBacking = {
          canvas: prevCanvas,
          canvasCtx: prevCtx,
          floor: keepPrevGradients ? prevFloor : null,
        };
      } else {
        releaseTileContextCaches(prevCtx);
        reusableStaticBacking = null;
      }
      if (staleReusableStatic !== null && staleReusableStatic.canvas !== prevCanvas) {
        releaseTileContextCaches(staleReusableStatic.canvasCtx);
        releaseCanvasBacking(staleReusableStatic.canvas);
      }
    } else if (
      reusableStaticBacking !== null &&
      (keepFloor === undefined || reusableStaticBacking.floor !== keepFloor)
    ) {
      releaseTileContextCaches(reusableStaticBacking.canvasCtx);
      reusableStaticBacking.floor = null;
    }
  } else {
    const prevVignette = cachedViewportVignette;
    const prevReusableVignette = reusableVignetteCanvas;
    const prevStaticDungeon = cachedStaticDungeon;
    const prevReusableStatic = reusableStaticBacking;
    cachedViewportVignette = null;
    reusableVignetteCanvas = null;
    cachedStaticDungeon = null;
    reusableStaticBacking = null;

    if (prevVignette !== null) {
      releaseCanvasBacking(prevVignette.canvas);
    }
    if (prevReusableVignette !== null) {
      releaseCanvasBacking(prevReusableVignette);
    }
    if (prevStaticDungeon !== null) {
      releaseStaticDungeonCache(prevStaticDungeon);
    }
    if (prevReusableStatic !== null) {
      releaseTileContextCaches(prevReusableStatic.canvasCtx);
      releaseCanvasBacking(prevReusableStatic.canvas);
    }
  }

  SCRATCH_VISIBLE_PATROL_LANTERNS.length = 0;
  SCRATCH_PATROL_LANTERN_POOL.length = 0;
  SCRATCH_RENDER_STELE_BRAZIERS.length = 0;
  SCRATCH_LIT_BRAZIER_LIGHTS.length = 0;
  SCRATCH_STELE_BRAZIER_POOL.length = 0;
  SCRATCH_BEACON_CLIP_CELLS.length = 0;
  SCRATCH_FLOODED_VISIBLE_CELLS.length = 0;
  SCRATCH_FLOODED_EXPLORED_CELLS.length = 0;
  SCRATCH_FLOODED_DOORWAY_MASKS.length = 0;
  SCRATCH_FLOODED_CONNECTED_MASKS.length = 0;
  SCRATCH_FLOODED_EXPLORED_DOORWAY_MASKS.length = 0;
  SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
  SCRATCH_CORRODE_CELL_LOOKUP.clear();
  SCRATCH_STANDALONE_TIDE_CELLS.clear();
  SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
  SCRATCH_CHANGED_INDICES.length = 0;
  SCRATCH_DIRTY_CLIP_XY.length = 0;
  SCRATCH_STATIC_DRAW_CELLS.length = 0;
  SCRATCH_STATIC_GRID_NB_CACHE.length = 0;
  SCRATCH_STATIC_GRID_NB_TOUCHED.length = 0;
  SCRATCH_STATIC_GRID_ORDER.length = 0;
  SCRATCH_STATIC_LOOKUP_NB_CACHE.clear();
  SCRATCH_STELE_MIST_EMITTERS.length = 0;
  SCRATCH_STELE_MIST_WISPS.length = 0;
  SCRATCH_STELE_MIST_CLIP_CELLS.length = 0;
  SCRATCH_SEAL_COURT_EMITTERS.length = 0;
  SCRATCH_SEAL_COURT_RUNES.length = 0;
  SCRATCH_SEAL_COURT_EMBERS.length = 0;
  SCRATCH_SEAL_COURT_CLIP_CELLS.length = 0;
  SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length = 0;
  SCRATCH_SEAL_COURT_PATROL_NEIGHBORS.length = 0;
  SCRATCH_BELL_RESONANCE_XY.length = 0;
  SCRATCH_COURTYARD_MOTE_XY.length = 0;
  SCRATCH_COURTYARD_OVERFLOW_FOCAL.length = 0;
  SCRATCH_COURTYARD_NEAR_PLINTHS.length = 0;
  SCRATCH_COURTYARD_LIGHT_SOURCES.length = 0;
  SCRATCH_COURTYARD_MOTE_DRAWS.length = 0;
  SCRATCH_COURTYARD_MOTE_CLIP_CELLS.length = 0;
  SCRATCH_COURTYARD_HEARTH_EMITTERS.length = 0;
  SCRATCH_COURTYARD_HEARTH_OVERFLOW.length = 0;
  SCRATCH_COURTYARD_HEARTH_DRAWS.length = 0;
  SCRATCH_COURTYARD_HEARTH_CLIP_CELLS.length = 0;
  SCRATCH_COURTYARD_DEDUP_MAP.clear();
  SCRATCH_COURTYARD_DEDUP_SLOTS.length = 0;
  SCRATCH_COURTYARD_DEDUP_CELLS.length = 0;
  SCRATCH_COURTYARD_DEDUP_XY.length = 0;
  SCRATCH_COURTYARD_LANTERN_DEDUP_MAP.clear();
  SCRATCH_COURTYARD_DEDUP_LANTERNS.length = 0;
  SCRATCH_BELL_NODAL_CELLS.length = 0;
  SCRATCH_BELL_NODAL_DEDUP_INDEX.clear();
  SCRATCH_BELL_NODAL_EMITTERS.length = 0;
  SCRATCH_BELL_NODAL_OVERFLOW.length = 0;
  SCRATCH_BELL_NODAL_DRAWS.length = 0;
  SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0;
  SCRATCH_SEAL_CADENCE_CELLS.length = 0;
  SCRATCH_SEAL_CADENCE_DEDUP_INDEX.clear();
  SCRATCH_SEAL_CADENCE_GRID_NB_CACHE.length = 0;
  SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.length = 0;
  SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length = 0;
  SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.clear();
  SCRATCH_SEAL_CADENCE_PATROL_CENTERS.length = 0;
  SCRATCH_SEAL_CADENCE_INLAYS.length = 0;
  SCRATCH_SEAL_CADENCE_EMITTERS.length = 0;
  SCRATCH_SEAL_CADENCE_OVERFLOW.length = 0;
  SCRATCH_SEAL_CADENCE_DRAWS.length = 0;
  SCRATCH_SEAL_CADENCE_CLIP_CELLS.length = 0;
  SCRATCH_CHAMBER_FRAMING_CELLS.length = 0;
  SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.clear();
  SCRATCH_CHAMBER_FRAMING_GRID_NB_CACHE.length = 0;
  SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED.length = 0;
  SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length = 0;
  SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.clear();
  SCRATCH_CHAMBER_FRAMING_DRAWS.length = 0;
  SCRATCH_CHAMBER_FRAMING_CLIP_CELLS.length = 0;
}

/**
 * Releases module-level offscreen tile/vignette/static-dungeon canvases and compact
 * grid snapshot buffers to avoid retaining backing buffers and detached dungeon views after unmount.
 */
export function disposeTileCaches(): void {
  releaseTileFloorCache();
  playerCloakGradByCtx = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();
  tileLinearGradByCtx = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();
  lanternGlowOffscreenFailures = new WeakMap<object, number>();
  vignetteOffscreenFailures = new WeakMap<object, number>();
  staticDungeonOffscreenFailures = new WeakMap<object, number>();
  activeViewportLanternGlowFailed = false;
  CORRIDOR_DEPTH_KEY_CACHES[1].clear();
  CORRIDOR_DEPTH_KEY_CACHES[2].clear();
  CORRIDOR_DEPTH_KEY_CACHES[3].clear();
  CORRIDOR_DEPTH_KEY_CACHES[4].clear();
  CORRIDOR_DEPTH_KEY_CACHES[5].clear();
  const prevLanternGlow = cachedLanternGlowSprite;
  cachedLanternGlowSprite = null;
  if (prevLanternGlow !== null) {
    releaseCanvasBacking(prevLanternGlow);
  }
}

function resolveTileCorridorAxis(
  cx: number,
  cy: number,
  cellState: number,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  useSnapshotCache: boolean,
  useGridNbCache: boolean,
): CorridorAxis {
  const corridorCode = cellState & CELL_STATE_CORRIDOR_MASK;
  if (corridorCode === CELL_STATE_EXPLICIT_ROOM_FLAG) {
    return 'none';
  }
  const isExplicitCorridor = corridorCode === CELL_STATE_EXPLICIT_CORRIDOR_FLAG;
  let northState = 0;
  let southState = 0;
  let westState = 0;
  let eastState = 0;
  let inGridBounds = false;
  if (gridCells !== null) {
    if (
      Number.isInteger(gridWidth) &&
      Number.isInteger(gridHeight) &&
      gridWidth > 0 &&
      gridHeight > 0 &&
      Number.isInteger(cx) &&
      Number.isInteger(cy) &&
      cx >= 0 &&
      cx < gridWidth &&
      cy >= 0 &&
      cy < gridHeight
    ) {
      inGridBounds = true;
      northState = lookupNeighborState(
        gridCells,
        gridWidth,
        gridHeight,
        null,
        cx,
        cy - 1,
        useSnapshotCache,
        useGridNbCache,
      );
      southState = lookupNeighborState(
        gridCells,
        gridWidth,
        gridHeight,
        null,
        cx,
        cy + 1,
        useSnapshotCache,
        useGridNbCache,
      );
      westState = lookupNeighborState(
        gridCells,
        gridWidth,
        gridHeight,
        null,
        cx - 1,
        cy,
        useSnapshotCache,
        useGridNbCache,
      );
      eastState = lookupNeighborState(
        gridCells,
        gridWidth,
        gridHeight,
        null,
        cx + 1,
        cy,
        useSnapshotCache,
        useGridNbCache,
      );
    }
  } else if (cellLookup !== null) {
    northState = lookupNeighborState(
      null,
      0,
      0,
      cellLookup,
      cx,
      cy - 1,
      useSnapshotCache,
      false,
    );
    southState = lookupNeighborState(
      null,
      0,
      0,
      cellLookup,
      cx,
      cy + 1,
      useSnapshotCache,
      false,
    );
    westState = lookupNeighborState(
      null,
      0,
      0,
      cellLookup,
      cx - 1,
      cy,
      useSnapshotCache,
      false,
    );
    eastState = lookupNeighborState(
      null,
      0,
      0,
      cellLookup,
      cx + 1,
      cy,
      useSnapshotCache,
      false,
    );
  }
  let hasNS = isKnownWallState(northState) && isKnownWallState(southState);
  let hasWE = isKnownWallState(westState) && isKnownWallState(eastState);
  if (hasNS === hasWE) {
    if (isExplicitCorridor) {
      const knownN = isKnownCorridorState(northState);
      const knownS = isKnownCorridorState(southState);
      const knownW = isKnownCorridorState(westState);
      const knownE = isKnownCorridorState(eastState);
      const fullHoriz = knownW && knownE;
      const fullVert = knownN && knownS;
      if (fullHoriz && !fullVert) {
        return 'horizontal';
      }
      if (fullVert && !fullHoriz) {
        return 'vertical';
      }
      const hasHorizCorr = knownW || knownE;
      const hasVertCorr = knownN || knownS;
      if (
        hasHorizCorr &&
        !hasVertCorr &&
        !isKnownWalkableState(northState) &&
        !isKnownWalkableState(southState)
      ) {
        return 'horizontal';
      }
      if (
        hasVertCorr &&
        !hasHorizCorr &&
        !isKnownWalkableState(westState) &&
        !isKnownWalkableState(eastState)
      ) {
        return 'vertical';
      }
    }
    return 'none';
  }

  // Legacy callers (isCorridor === undefined): exclude true 1x1 interior room/colonnade pillars
  // across three zero-fog-leakage clauses:
  // 1) Front peek: both perpendicular flanks of the wall are known walkable and its far cardinal tile
  //    is present and not a known wall.
  // 2) Side peek: one flank is known walkable, the opposite flank is a present non-wall (e.g. FOV
  //    shadow), and its far cardinal tile is known walkable — guarded against padding=1 corridor
  //    doorways where the opposite corridor wall visibly opens into the same room while continuing
  //    as a solid wall on the corridor side, OR where the parallel padding=1 L-bend corridor
  //    walkway hits a known corner wall at (x±2,y)/(x,y±2) with the dividing wall continuing past
  //    the doorway and known walkable room floor behind it extending deeper into the room
  //    (`isPresentNonWallState` at (x±2,y±3)/(x±3,y±2), distinguishing a parallel room from a 1-wide
  //    ruined-pillar room doorway whose far flanking wall is a known wall or OOB; explicit
  //    isCorridor=true handles T-junctions).
  // 3) Flush-entry ruined-pillar peek: the opposite side is a continuous solid outer wall, both
  //    walkway neighbors along the wall are known walkable, one pillar flank opens into room floor
  //    while its opposite flank & far cardinal tile are shadowed non-walls, and an entry corridor
  //    mouth sits 2 tiles back along the outer wall bounded by the room's entry wall whose outer
  //    side away from the corridor (x±2, y±2) is not known walkable room floor.
  if (!isExplicitCorridor) {
    let nwState = 0;
    let neState = 0;
    let swState = 0;
    let seState = 0;
    let north2State = 0;
    let south2State = 0;
    let west2State = 0;
    let east2State = 0;
    if (gridCells !== null ? inGridBounds : cellLookup !== null) {
      nwState = lookupNeighborState(
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        cx - 1,
        cy - 1,
        useSnapshotCache,
        useGridNbCache,
      );
      neState = lookupNeighborState(
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        cx + 1,
        cy - 1,
        useSnapshotCache,
        useGridNbCache,
      );
      swState = lookupNeighborState(
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        cx - 1,
        cy + 1,
        useSnapshotCache,
        useGridNbCache,
      );
      seState = lookupNeighborState(
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        cx + 1,
        cy + 1,
        useSnapshotCache,
        useGridNbCache,
      );
      if (hasNS) {
        north2State = lookupNeighborState(
          gridCells,
          gridWidth,
          gridHeight,
          cellLookup,
          cx,
          cy - 2,
          useSnapshotCache,
          useGridNbCache,
        );
        south2State = lookupNeighborState(
          gridCells,
          gridWidth,
          gridHeight,
          cellLookup,
          cx,
          cy + 2,
          useSnapshotCache,
          useGridNbCache,
        );
      } else if (hasWE) {
        west2State = lookupNeighborState(
          gridCells,
          gridWidth,
          gridHeight,
          cellLookup,
          cx - 2,
          cy,
          useSnapshotCache,
          useGridNbCache,
        );
        east2State = lookupNeighborState(
          gridCells,
          gridWidth,
          gridHeight,
          cellLookup,
          cx + 2,
          cy,
          useSnapshotCache,
          useGridNbCache,
        );
      }
    }
    const nwWalk = isKnownWalkableState(nwState);
    const neWalk = isKnownWalkableState(neState);
    const swWalk = isKnownWalkableState(swState);
    const seWalk = isKnownWalkableState(seState);
    const nwWall = isKnownWallState(nwState);
    const neWall = isKnownWallState(neState);
    const swWall = isKnownWallState(swState);
    const seWall = isKnownWallState(seState);
    if (hasNS) {
      let northIsPillar =
        (nwWalk && neWalk && isPresentNonWallState(north2State)) ||
        (isKnownWalkableState(north2State) &&
          ((nwWalk &&
            isPresentNonWallState(neState) &&
            !(swWalk && seWall) &&
            !(
              isKnownWalkableState(westState) &&
              isKnownWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isKnownWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy - 1,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isKnownWalkableState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isPresentNonWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy - 3,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              )
            )) ||
            (neWalk &&
              isPresentNonWallState(nwState) &&
              !(seWalk && swWall) &&
              !(
                isKnownWalkableState(eastState) &&
                isKnownWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isKnownWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy - 1,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isKnownWalkableState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy - 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isPresentNonWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy - 3,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                )
              ))));
      let southIsPillar =
        (swWalk && seWalk && isPresentNonWallState(south2State)) ||
        (isKnownWalkableState(south2State) &&
          ((swWalk &&
            isPresentNonWallState(seState) &&
            !(nwWalk && neWall) &&
            !(
              isKnownWalkableState(westState) &&
              isKnownWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isKnownWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy + 1,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isKnownWalkableState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy + 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isPresentNonWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy + 3,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              )
            )) ||
            (seWalk &&
              isPresentNonWallState(swState) &&
              !(neWalk && nwWall) &&
              !(
                isKnownWalkableState(eastState) &&
                isKnownWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isKnownWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy + 1,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isKnownWalkableState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isPresentNonWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy + 3,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                )
              ))));
      if (!northIsPillar && !southIsPillar && isKnownWalkableState(westState) && isKnownWalkableState(eastState)) {
        if (swWall && seWall && isPresentNonWallState(north2State)) {
          if (
            nwWalk &&
            isPresentNonWallState(neState) &&
            isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 2,
                cy,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            isKnownWallState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 2,
                cy - 1,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            !isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 2,
                cy - 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            )
          ) {
            northIsPillar = true;
          } else if (
            neWalk &&
            isPresentNonWallState(nwState) &&
            isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 2,
                cy,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            isKnownWallState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 2,
                cy - 1,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            !isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 2,
                cy - 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            )
          ) {
            northIsPillar = true;
          }
        }
        if (!northIsPillar && nwWall && neWall && isPresentNonWallState(south2State)) {
          if (
            swWalk &&
            isPresentNonWallState(seState) &&
            isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 2,
                cy,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            isKnownWallState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 2,
                cy + 1,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            !isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 2,
                cy + 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            )
          ) {
            southIsPillar = true;
          } else if (
            seWalk &&
            isPresentNonWallState(swState) &&
            isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 2,
                cy,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            isKnownWallState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 2,
                cy + 1,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            !isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 2,
                cy + 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            )
          ) {
            southIsPillar = true;
          }
        }
      }
      if (northIsPillar || southIsPillar) {
        hasNS = false;
      }
    } else if (hasWE) {
      let westIsPillar =
        (nwWalk && swWalk && isPresentNonWallState(west2State)) ||
        (isKnownWalkableState(west2State) &&
          ((nwWalk &&
            isPresentNonWallState(swState) &&
            !(neWalk && seWall) &&
            !(
              isKnownWalkableState(northState) &&
              isKnownWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isKnownWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 1,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isKnownWalkableState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 2,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isPresentNonWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx - 3,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              )
            )) ||
            (swWalk &&
              isPresentNonWallState(nwState) &&
              !(seWalk && neWall) &&
              !(
                isKnownWalkableState(southState) &&
                isKnownWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isKnownWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx - 1,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isKnownWalkableState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx - 2,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isPresentNonWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx - 3,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                )
              ))));
      let eastIsPillar =
        (neWalk && seWalk && isPresentNonWallState(east2State)) ||
        (isKnownWalkableState(east2State) &&
          ((neWalk &&
            isPresentNonWallState(seState) &&
            !(nwWalk && swWall) &&
            !(
              isKnownWalkableState(northState) &&
              isKnownWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isKnownWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 1,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isKnownWalkableState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 2,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              ) &&
              isPresentNonWallState(
                lookupNeighborState(
                  gridCells,
                  gridWidth,
                  gridHeight,
                  cellLookup,
                  cx + 3,
                  cy - 2,
                  useSnapshotCache,
                  useGridNbCache,
                ),
              )
            )) ||
            (seWalk &&
              isPresentNonWallState(neState) &&
              !(swWalk && nwWall) &&
              !(
                isKnownWalkableState(southState) &&
                isKnownWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isKnownWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 1,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isKnownWalkableState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 2,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                ) &&
                isPresentNonWallState(
                  lookupNeighborState(
                    gridCells,
                    gridWidth,
                    gridHeight,
                    cellLookup,
                    cx + 3,
                    cy + 2,
                    useSnapshotCache,
                    useGridNbCache,
                  ),
                )
              ))));
      if (!westIsPillar && !eastIsPillar && isKnownWalkableState(northState) && isKnownWalkableState(southState)) {
        if (neWall && seWall && isPresentNonWallState(west2State)) {
          if (
            nwWalk &&
            isPresentNonWallState(swState) &&
            isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx,
                cy - 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            isKnownWallState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 1,
                cy - 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            !isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 2,
                cy - 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            )
          ) {
            westIsPillar = true;
          } else if (
            swWalk &&
            isPresentNonWallState(nwState) &&
            isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx,
                cy + 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            isKnownWallState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 1,
                cy + 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            !isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx - 2,
                cy + 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            )
          ) {
            westIsPillar = true;
          }
        }
        if (!westIsPillar && nwWall && swWall && isPresentNonWallState(east2State)) {
          if (
            neWalk &&
            isPresentNonWallState(seState) &&
            isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx,
                cy - 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            isKnownWallState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 1,
                cy - 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            !isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 2,
                cy - 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            )
          ) {
            eastIsPillar = true;
          } else if (
            seWalk &&
            isPresentNonWallState(neState) &&
            isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx,
                cy + 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            isKnownWallState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 1,
                cy + 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            ) &&
            !isKnownWalkableState(
              lookupNeighborState(
                gridCells,
                gridWidth,
                gridHeight,
                cellLookup,
                cx + 2,
                cy + 2,
                useSnapshotCache,
                useGridNbCache,
              ),
            )
          ) {
            eastIsPillar = true;
          }
        }
      }
      if (westIsPillar || eastIsPillar) {
        hasWE = false;
      }
    }
  }

  if (hasNS && !hasWE) {
    return 'horizontal';
  }
  if (hasWE && !hasNS) {
    return 'vertical';
  }
  return 'none';
}

function isRevealedWalkableCell(cell: DungeonRenderCell | undefined): cell is DungeonRenderCell {
  return (
    cell !== undefined &&
    cell !== null &&
    cell.walkable === true &&
    (cell.fog === 'visible' || cell.fog === 'explored')
  );
}

function resolveEffectiveFramingMarker(cell: DungeonRenderCell): FramedSpecialRoomMarker | null {
  const explicit = readSafeCellFramingMarker(cell);
  if (explicit !== undefined) {
    return explicit;
  }
  const fallback: unknown = cell.marker;
  return isFramedSpecialRoomMarker(fallback) ? fallback : null;
}

function resolveEffectiveOverlayMarker(
  marker: RoomMarker | undefined,
  framingMarker: FramedSpecialRoomMarker | undefined,
): RoomMarker {
  if (hasKnownRoomMarkerStyle(marker)) {
    return marker;
  }
  if (isFramedSpecialRoomMarker(framingMarker)) {
    return framingMarker;
  }
  return 'none';
}

function readSafeEffectiveOverlayMarkerOrNull(cell: DungeonRenderCell): RoomMarker | null {
  let marker: RoomMarker | undefined;
  try {
    marker = cell.marker;
  } catch {
    return null;
  }
  if (hasKnownRoomMarkerStyle(marker)) {
    return marker;
  }
  let framingMarker: FramedSpecialRoomMarker | undefined;
  try {
    framingMarker = cell.framingMarker;
  } catch {
    return null;
  }
  return resolveEffectiveOverlayMarker(marker, framingMarker);
}

function readSafeEffectiveOverlayMarker(cell: DungeonRenderCell): RoomMarker {
  return readSafeEffectiveOverlayMarkerOrNull(cell) ?? 'none';
}

function getFramedSpecialRoomPriority(marker: FramedSpecialRoomMarker): number {
  switch (marker) {
    case 'boss':
      return 6;
    case 'elite':
      return 5;
    case 'vault':
      return 4;
    case 'altar':
      return 3;
    case 'sanctuary':
      return 2;
    case 'relic':
      return 1;
  }
}

/**
 * Resolves the deterministic single surrounding special-room inlay (`<= 1` per tile)
 * for an unmarked, non-corridor, non-hidden walkable room floor tile adjacent to a
 * revealed framed special room (`vault`, `altar`, `sanctuary`, `relic`, `elite`, `boss`).
 *
 * Strictly enforces:
 * - Zero FoW leakage (ignores `'hidden'` special-room neighbors and `'hidden'` corner connectors).
 * - Diagonal wall-corner isolation (at least one shared orthogonal neighbor must be known walkable).
 * - Deterministic priority: cardinal over diagonal, `boss > elite > vault > altar > sanctuary > relic`,
 *   then ascending `(nb.y, nb.x)`.
 * - Zero heap allocations (writes result into caller-provided scratch record `out`).
 */
function resolveSurroundingSpecialRoomInlay(
  cx: number,
  cy: number,
  cellState: number,
  corridorAxis: CorridorAxis,
  tileSize: number,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  useSnapshotCache: boolean,
  useGridNbCache: boolean,
  out: MutableSurroundingRoomInlay,
): boolean {
  out.marker = null;
  out.relDx = 0;
  out.relDy = 0;

  if (
    !isSurroundingInlayCandidateState(cellState) ||
    corridorAxis !== 'none' ||
    tileSize < 16 ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    cx + 1 === cx ||
    cx - 1 === cx ||
    cy + 1 === cy ||
    cy - 1 === cy
  ) {
    return false;
  }

  let northState = 0;
  let westState = 0;
  let eastState = 0;
  let southState = 0;

  if (gridCells !== null) {
    if (
      !Number.isInteger(gridWidth) ||
      !Number.isInteger(gridHeight) ||
      gridWidth <= 0 ||
      gridHeight <= 0 ||
      !Number.isInteger(cx) ||
      !Number.isInteger(cy) ||
      cx < 0 ||
      cx >= gridWidth ||
      cy < 0 ||
      cy >= gridHeight
    ) {
      return false;
    }
    northState = lookupNeighborState(
      gridCells,
      gridWidth,
      gridHeight,
      null,
      cx,
      cy - 1,
      useSnapshotCache,
      useGridNbCache,
    );
    westState = lookupNeighborState(
      gridCells,
      gridWidth,
      gridHeight,
      null,
      cx - 1,
      cy,
      useSnapshotCache,
      useGridNbCache,
    );
    eastState = lookupNeighborState(
      gridCells,
      gridWidth,
      gridHeight,
      null,
      cx + 1,
      cy,
      useSnapshotCache,
      useGridNbCache,
    );
    southState = lookupNeighborState(
      gridCells,
      gridWidth,
      gridHeight,
      null,
      cx,
      cy + 1,
      useSnapshotCache,
      useGridNbCache,
    );
  } else if (cellLookup !== null) {
    northState = lookupNeighborState(
      null,
      0,
      0,
      cellLookup,
      cx,
      cy - 1,
      useSnapshotCache,
      false,
    );
    westState = lookupNeighborState(
      null,
      0,
      0,
      cellLookup,
      cx - 1,
      cy,
      useSnapshotCache,
      false,
    );
    eastState = lookupNeighborState(
      null,
      0,
      0,
      cellLookup,
      cx + 1,
      cy,
      useSnapshotCache,
      false,
    );
    southState = lookupNeighborState(
      null,
      0,
      0,
      cellLookup,
      cx,
      cy + 1,
      useSnapshotCache,
      false,
    );
  } else {
    return false;
  }

  let bestMarker: FramedSpecialRoomMarker | null = null;
  let bestPriority = 0;
  let bestRelDx = 0;
  let bestRelDy = 0;

  // Cardinal scan in ascending (nb.y, nb.x) order: North, West, East, South.
  const northWalk = isKnownWalkableState(northState);
  const northFramed = northWalk ? decodeEffectiveFramingMarkerFromState(northState) : null;
  if (northFramed !== null) {
    const prio = getFramedSpecialRoomPriority(northFramed);
    if (prio > bestPriority) {
      bestPriority = prio;
      bestMarker = northFramed;
      bestRelDx = 0;
      bestRelDy = 1;
    }
  }
  const westWalk = isKnownWalkableState(westState);
  const westFramed = westWalk ? decodeEffectiveFramingMarkerFromState(westState) : null;
  if (westFramed !== null) {
    const prio = getFramedSpecialRoomPriority(westFramed);
    if (prio > bestPriority) {
      bestPriority = prio;
      bestMarker = westFramed;
      bestRelDx = 1;
      bestRelDy = 0;
    }
  }
  const eastWalk = isKnownWalkableState(eastState);
  const eastFramed = eastWalk ? decodeEffectiveFramingMarkerFromState(eastState) : null;
  if (eastFramed !== null) {
    const prio = getFramedSpecialRoomPriority(eastFramed);
    if (prio > bestPriority) {
      bestPriority = prio;
      bestMarker = eastFramed;
      bestRelDx = -1;
      bestRelDy = 0;
    }
  }
  const southWalk = isKnownWalkableState(southState);
  const southFramed = southWalk ? decodeEffectiveFramingMarkerFromState(southState) : null;
  if (southFramed !== null) {
    const prio = getFramedSpecialRoomPriority(southFramed);
    if (prio > bestPriority) {
      bestPriority = prio;
      bestMarker = southFramed;
      bestRelDx = 0;
      bestRelDy = -1;
    }
  }

  if (bestMarker !== null) {
    out.marker = bestMarker;
    out.relDx = bestRelDx;
    out.relDy = bestRelDy;
    return true;
  }

  if (!northWalk && !westWalk && !eastWalk && !southWalk) {
    return false;
  }

  // Diagonal scan in ascending (nb.y, nb.x) order: NW, NE, SW, SE,
  // gated by orthogonal corner connectivity (at least one shared cardinal tile known walkable).
  if (northWalk || westWalk) {
    const nwState = lookupNeighborState(
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
      cx - 1,
      cy - 1,
      useSnapshotCache,
      useGridNbCache,
    );
    const nwFramed = isKnownWalkableState(nwState)
      ? decodeEffectiveFramingMarkerFromState(nwState)
      : null;
    if (nwFramed !== null) {
      const prio = getFramedSpecialRoomPriority(nwFramed);
      if (prio > bestPriority) {
        bestPriority = prio;
        bestMarker = nwFramed;
        bestRelDx = 1;
        bestRelDy = 1;
      }
    }
  }
  if (northWalk || eastWalk) {
    const neState = lookupNeighborState(
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
      cx + 1,
      cy - 1,
      useSnapshotCache,
      useGridNbCache,
    );
    const neFramed = isKnownWalkableState(neState)
      ? decodeEffectiveFramingMarkerFromState(neState)
      : null;
    if (neFramed !== null) {
      const prio = getFramedSpecialRoomPriority(neFramed);
      if (prio > bestPriority) {
        bestPriority = prio;
        bestMarker = neFramed;
        bestRelDx = -1;
        bestRelDy = 1;
      }
    }
  }
  if (southWalk || westWalk) {
    const swState = lookupNeighborState(
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
      cx - 1,
      cy + 1,
      useSnapshotCache,
      useGridNbCache,
    );
    const swFramed = isKnownWalkableState(swState)
      ? decodeEffectiveFramingMarkerFromState(swState)
      : null;
    if (swFramed !== null) {
      const prio = getFramedSpecialRoomPriority(swFramed);
      if (prio > bestPriority) {
        bestPriority = prio;
        bestMarker = swFramed;
        bestRelDx = 1;
        bestRelDy = -1;
      }
    }
  }
  if (southWalk || eastWalk) {
    const seState = lookupNeighborState(
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
      cx + 1,
      cy + 1,
      useSnapshotCache,
      useGridNbCache,
    );
    const seFramed = isKnownWalkableState(seState)
      ? decodeEffectiveFramingMarkerFromState(seState)
      : null;
    if (seFramed !== null) {
      const prio = getFramedSpecialRoomPriority(seFramed);
      if (prio > bestPriority) {
        bestPriority = prio;
        bestMarker = seFramed;
        bestRelDx = -1;
        bestRelDy = -1;
      }
    }
  }

  if (bestMarker !== null) {
    out.marker = bestMarker;
    out.relDx = bestRelDx;
    out.relDy = bestRelDy;
    return true;
  }
  return false;
}

function isDynamicWallSealFromFields(
  walkable: boolean,
  fog: FogState,
  marker: RoomMarker,
  hasLantern: boolean,
): boolean {
  return (
    !walkable &&
    fog === 'visible' &&
    hasKnownRoomMarkerStyle(marker) &&
    (hasLantern || marker === 'exit' || marker === 'boss')
  );
}

function isDynamicWallSealCell(cell: DungeonRenderCell): boolean {
  return isDynamicWallSealFromFields(
    Boolean(cell.walkable),
    normalizeFogState(cell.fog),
    cell.marker,
    Boolean(cell.hasLantern),
  );
}

function shouldDeferFloorAmbientStaticSeals(floor: FloorNumber): boolean {
  return floor === 1 || floor === 2 || floor === 3;
}

function isWalkableAnimatedFloorSealFromFields(
  walkable: boolean,
  fog: FogState,
  marker: RoomMarker,
  deferOverlayFloorSeals = false,
): boolean {
  return (
    walkable &&
    fog === 'visible' &&
    (marker === 'exit' ||
      marker === 'boss' ||
      (deferOverlayFloorSeals && hasKnownRoomMarkerStyle(marker)))
  );
}

function isWalkableAnimatedFloorSealCell(
  cell: DungeonRenderCell,
  deferOverlayFloorSeals = false,
): boolean {
  return isWalkableAnimatedFloorSealFromFields(
    Boolean(cell.walkable),
    normalizeFogState(cell.fog),
    cell.marker,
    deferOverlayFloorSeals,
  );
}

function isDeferredDynamicFloorSealCell(
  cell: DungeonRenderCell,
  corrodeTideMask: readonly boolean[] | null,
  gridWidth: number,
  gridHeight: number,
  deferOverlayFloorSeals = false,
): boolean {
  return (
    isWalkableAnimatedFloorSealCell(cell, deferOverlayFloorSeals) ||
    shouldDeferFloodedFloorSeal(cell, corrodeTideMask, gridWidth, gridHeight)
  );
}

export function drawStaticDungeonPass(
  ctx: CanvasRenderingContext2D,
  cellsToDraw: readonly DungeonRenderCell[],
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: ReadonlyMap<string, DungeonRenderCell> | null,
  drawOriginX: number,
  drawOriginY: number,
  tileSize: number,
  floor: FloorNumber = 1,
  corrodeTideMask: readonly boolean[] | null = null,
): void {
  const cellsLen = readSafeCellListLength(cellsToDraw);
  if (
    !hasPathArcCanvasCtx(ctx) ||
    cellsLen === 0 ||
    !Number.isFinite(drawOriginX) ||
    !Number.isFinite(drawOriginY) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(tileSize * 100)
  ) {
    return;
  }
  const hasValidDims =
    Number.isSafeInteger(gridWidth) &&
    Number.isSafeInteger(gridHeight) &&
    gridWidth > 0 &&
    gridHeight > 0 &&
    Number.isSafeInteger(gridWidth * gridHeight);
  const hasValidGrid = hasSafeGridCells(gridCells, gridWidth, gridHeight);
  const validCellLookup = sanitizePublicCellLookup(cellLookup);
  let validCorrodeTideMask: readonly boolean[] | null = null;
  if (
    hasValidDims &&
    corrodeTideMask !== null &&
    corrodeTideMask !== undefined &&
    typeof corrodeTideMask === 'object'
  ) {
    try {
      const maskLen: unknown = corrodeTideMask.length;
      if (
        typeof maskLen === 'number' &&
        Number.isSafeInteger(maskLen) &&
        maskLen >= gridWidth * gridHeight
      ) {
        validCorrodeTideMask = corrodeTideMask;
      }
    } catch {
      validCorrodeTideMask = null;
    }
  }
  renderStaticTilesToContext(
    ctx,
    cellsToDraw,
    hasValidGrid ? gridCells : null,
    hasValidDims ? gridWidth : 0,
    hasValidDims ? gridHeight : 0,
    hasValidGrid ? null : validCellLookup,
    drawOriginX,
    drawOriginY,
    tileSize,
    resolveFloorNumber(floor),
    validCorrodeTideMask,
    false,
    false,
    cellsLen,
  );
}

function renderStaticTilesToContext(
  targetCtx: CanvasRenderingContext2D,
  cellsToDraw: readonly DungeonRenderCell[],
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  drawOriginX: number,
  drawOriginY: number,
  tileSize: number,
  floor: FloorNumber,
  corrodeTideMask: readonly boolean[] | null = null,
  deferOverlayFloorSeals = false,
  singleTilePreClipped = false,
  cellsToDrawLen?: number,
): void {
  const cellsLen =
    cellsToDrawLen !== undefined ? cellsToDrawLen : readSafeCellListLength(cellsToDraw);
  if (cellsLen === 0) {
    return;
  }
  const safeGridCells = hasSafeGridCells(gridCells, gridWidth, gridHeight) ? gridCells : null;
  const useGridNbCache =
    safeGridCells !== null && gridWidth * gridHeight <= MAX_CACHED_GRID_CELLS;
  const useLookupNbCache =
    cellLookup !== null || (safeGridCells !== null && !useGridNbCache);

  SCRATCH_STATIC_DRAW_CELLS.length = 0;
  if (SCRATCH_STATIC_GRID_NB_TOUCHED.length > 0) {
    resetStaticGridNeighborCache();
  }
  if (useLookupNbCache) {
    SCRATCH_STATIC_LOOKUP_NB_CACHE.clear();
  }

  // Pass 1: Render static terrain & explored sconces (hidden tiles already backed by floor abyssBg).
  // All floor seals and non-walkable wall seals are deferred past Pass 2 (static floor & wall seals in
  // Pass 2a below; dynamic visible 'exit'/'boss', flooded visible static floor seals, 2F/3F visible
  // floor seals above Pass 2a-mist/Pass 2a-seal, and dynamic wall seals in viewport Pass 2a/2b) so
  // Pass 2 wall shadows, fog feathers, rims, 2F mist ribbons, and 3F verdigris contours never obscure
  // pedestals or seals.
  let hasStaticFloorSeal = false;
  let hasStaticWallSeal = false;
  try {
    // Step 0: Single-read TOCTOU-safe snapshot of cellsToDraw into SCRATCH_STATIC_DRAW_CELLS
    //         and exact-ref neighbor cache pre-seeding (strictly <= 1 read per cell across all passes).
    for (let i = 0; i < cellsLen; i += 1) {
      let cell: DungeonRenderCell | undefined;
      let cx = Number.NaN;
      let cy = Number.NaN;
      let walkable = false;
      let fog: FogState = 'hidden';
      let marker: RoomMarker = 'none';
      let hasLantern = false;
      let isCorridor: boolean | undefined;
      let framingMarker: FramedSpecialRoomMarker | undefined;
      try {
        const raw = cellsToDraw[i];
        if (raw === undefined || raw === null || typeof raw !== 'object') {
          continue;
        }
        cell = raw;
        cx = raw.x;
        cy = raw.y;
        fog = normalizeFogState(raw.fog);
        if (fog !== 'hidden') {
          walkable = Boolean(raw.walkable);
          marker = raw.marker;
          hasLantern = Boolean(raw.hasLantern);
          isCorridor = raw.isCorridor;
          framingMarker = readSafeCellFramingMarker(raw);
        }
      } catch {
        continue;
      }
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        continue;
      }
      if (fog === 'hidden') {
        preseedStaticNeighborCache(
          cx,
          cy,
          cell,
          CELL_STATE_PRESENT,
          safeGridCells,
          gridWidth,
          gridHeight,
          useGridNbCache,
          cellLookup,
        );
        continue;
      }
      const deferSeal = shouldDeferFloodedFloorSealFromFields(
        walkable,
        fog,
        marker,
        cx,
        cy,
        corrodeTideMask,
        gridWidth,
        gridHeight,
      );
      const state = packCellStateFromFields(
        walkable,
        fog,
        marker,
        hasLantern,
        isCorridor,
        framingMarker,
        deferSeal,
      );
      preseedStaticNeighborCache(
        cx,
        cy,
        cell,
        state,
        safeGridCells,
        gridWidth,
        gridHeight,
        useGridNbCache,
        cellLookup,
      );
      const tx = drawOriginX + cx * tileSize;
      const ty = drawOriginY + cy * tileSize;
      if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
        continue;
      }
      SCRATCH_STATIC_DRAW_CELLS.push(cx, cy, state);
    }

    const snapLen = SCRATCH_STATIC_DRAW_CELLS.length;
    if (snapLen === 0) {
      return;
    }

    try {
      for (let i = 0; i < snapLen; i += STATIC_SNAPSHOT_STRIDE) {
        const cx = SCRATCH_STATIC_DRAW_CELLS[i];
        const cy = SCRATCH_STATIC_DRAW_CELLS[i + 1];
        const state = SCRATCH_STATIC_DRAW_CELLS[i + 2];
        if (cx === undefined || cy === undefined || state === undefined) {
          continue;
        }
        const fog = decodeFogFromState(state);
        if (fog === null || fog === 'hidden') {
          continue;
        }
        const tx = drawOriginX + cx * tileSize;
        const ty = drawOriginY + cy * tileSize;
        const walkable = (state & CELL_STATE_WALKABLE_MASK) !== 0;
        const marker = decodeMarkerFromState(state);
        const hasLantern = (state & CELL_STATE_LANTERN_MASK) !== 0;
        const hasKnownMarker = hasKnownRoomMarkerStyle(marker);
        const hasWallSeal = !walkable && hasKnownMarker;
        if (hasWallSeal && !isDynamicWallSealFromFields(walkable, fog, marker, hasLantern)) {
          hasStaticWallSeal = true;
        }
        const hasFloorSeal = walkable && hasKnownMarker;
        if (
          hasFloorSeal &&
          (state & CELL_STATE_DEFERRED_TIDE_SEAL) === 0 &&
          !isWalkableAnimatedFloorSealFromFields(walkable, fog, marker, deferOverlayFloorSeals)
        ) {
          hasStaticFloorSeal = true;
        }
        const corridorAxis: CorridorAxis = walkable
          ? resolveTileCorridorAxis(
              cx,
              cy,
              state,
              safeGridCells,
              gridWidth,
              gridHeight,
              cellLookup,
              true,
              useGridNbCache,
            )
          : 'none';
        const hasSurroundingInlay = resolveSurroundingSpecialRoomInlay(
          cx,
          cy,
          state,
          corridorAxis,
          tileSize,
          safeGridCells,
          gridWidth,
          gridHeight,
          cellLookup,
          true,
          useGridNbCache,
          SCRATCH_SURROUNDING_INLAY,
        );
        SCRATCH_TILE_INPUT.floor = floor;
        SCRATCH_TILE_INPUT.gridX = cx;
        SCRATCH_TILE_INPUT.gridY = cy;
        SCRATCH_TILE_INPUT.walkable = walkable;
        SCRATCH_TILE_INPUT.fog = fog;
        SCRATCH_TILE_INPUT.marker = marker;
        SCRATCH_TILE_INPUT.hasLantern = fog === 'visible' ? false : hasLantern;
        SCRATCH_TILE_INPUT.corridorAxis = corridorAxis;
        drawDungeonTileInternal(
          targetCtx,
          SCRATCH_TILE_INPUT,
          tx,
          ty,
          tileSize,
          0,
          hasWallSeal,
          hasFloorSeal,
          hasSurroundingInlay ? SCRATCH_SURROUNDING_INLAY.marker : null,
          hasSurroundingInlay ? SCRATCH_SURROUNDING_INLAY.relDx : 0,
          hasSurroundingInlay ? SCRATCH_SURROUNDING_INLAY.relDy : 0,
        );
      }
    } finally {
      SCRATCH_TILE_INPUT.corridorAxis = 'none';
      SCRATCH_SURROUNDING_INLAY.marker = null;
      SCRATCH_SURROUNDING_INLAY.relDx = 0;
      SCRATCH_SURROUNDING_INLAY.relDy = 0;
    }

    // Pass 2: Wall-to-floor architectural rims, cast wall shadows, and soft fog edges.
    drawCorridorDepthPassFromSnapshot(
      targetCtx,
      SCRATCH_STATIC_DRAW_CELLS,
      safeGridCells,
      gridWidth,
      gridHeight,
      cellLookup,
      true,
      useGridNbCache,
      drawOriginX,
      drawOriginY,
      tileSize,
      floor,
    );

    // Pass 2a (floor): Static non-deferred walkable floor seals (dry visible static seals + all explored
    // floor seals including explored 'exit'/'boss') rendered cleanly ABOVE Pass 2 wall shadows & fog feathers
    // with zero per-frame allocations.
    if (hasStaticFloorSeal) {
      for (let i = 0; i < snapLen; i += STATIC_SNAPSHOT_STRIDE) {
        const cx = SCRATCH_STATIC_DRAW_CELLS[i];
        const cy = SCRATCH_STATIC_DRAW_CELLS[i + 1];
        const state = SCRATCH_STATIC_DRAW_CELLS[i + 2];
        if (cx === undefined || cy === undefined || state === undefined) {
          continue;
        }
        const walkable = (state & CELL_STATE_WALKABLE_MASK) !== 0;
        const fog = decodeFogFromState(state);
        const marker = decodeMarkerFromState(state);
        if (
          !walkable ||
          fog === null ||
          fog === 'hidden' ||
          !hasKnownRoomMarkerStyle(marker) ||
          (state & CELL_STATE_DEFERRED_TIDE_SEAL) !== 0 ||
          isWalkableAnimatedFloorSealFromFields(walkable, fog, marker, deferOverlayFloorSeals)
        ) {
          continue;
        }
        const tx = drawOriginX + cx * tileSize;
        const ty = drawOriginY + cy * tileSize;
        const hasLantern = (state & CELL_STATE_LANTERN_MASK) !== 0;
        const isExploredSeal = fog === 'explored';
        const baseAlpha = isExploredSeal ? readSafeGlobalAlpha(targetCtx) : 1;
        targetCtx.save();
        try {
          if (
            !singleTilePreClipped &&
            typeof targetCtx.rect === 'function' &&
            typeof targetCtx.clip === 'function'
          ) {
            targetCtx.beginPath();
            targetCtx.rect(tx, ty, tileSize, tileSize);
            targetCtx.clip();
          }
          safeSetLineDash(targetCtx, EMPTY_LINE_DASH);
          if (isExploredSeal) {
            writeSafeGlobalAlpha(targetCtx, baseAlpha * 0.78);
          }
          SCRATCH_TILE_INPUT.floor = floor;
          SCRATCH_TILE_INPUT.gridX = cx;
          SCRATCH_TILE_INPUT.gridY = cy;
          SCRATCH_TILE_INPUT.walkable = true;
          SCRATCH_TILE_INPUT.fog = fog;
          SCRATCH_TILE_INPUT.marker = marker;
          SCRATCH_TILE_INPUT.hasLantern = fog === 'visible' ? false : hasLantern;
          SCRATCH_TILE_INPUT.corridorAxis = 'none';
          drawFloorRoomSeal(targetCtx, SCRATCH_TILE_INPUT, tx, ty, tileSize, 0);
        } finally {
          if (isExploredSeal) {
            writeSafeGlobalAlpha(targetCtx, baseAlpha);
          }
          targetCtx.restore();
        }
      }
    }

    // Pass 2a (wall): Static non-deferred wall-mounted seals (e.g. lanternless visible & explored secret walls)
    // rendered cleanly ABOVE Pass 2 mistFeather/depth veils with zero per-frame allocations.
    if (hasStaticWallSeal) {
      for (let i = 0; i < snapLen; i += STATIC_SNAPSHOT_STRIDE) {
        const cx = SCRATCH_STATIC_DRAW_CELLS[i];
        const cy = SCRATCH_STATIC_DRAW_CELLS[i + 1];
        const state = SCRATCH_STATIC_DRAW_CELLS[i + 2];
        if (cx === undefined || cy === undefined || state === undefined) {
          continue;
        }
        const walkable = (state & CELL_STATE_WALKABLE_MASK) !== 0;
        const fog = decodeFogFromState(state);
        const marker = decodeMarkerFromState(state);
        const hasLantern = (state & CELL_STATE_LANTERN_MASK) !== 0;
        if (
          walkable ||
          fog === null ||
          fog === 'hidden' ||
          !hasKnownRoomMarkerStyle(marker) ||
          isDynamicWallSealFromFields(walkable, fog, marker, hasLantern)
        ) {
          continue;
        }
        const tx = drawOriginX + cx * tileSize;
        const ty = drawOriginY + cy * tileSize;
        const isExploredSeal = fog === 'explored';
        const baseAlpha = isExploredSeal ? readSafeGlobalAlpha(targetCtx) : 1;
        targetCtx.save();
        try {
          if (typeof targetCtx.rect === 'function' && typeof targetCtx.clip === 'function') {
            targetCtx.beginPath();
            targetCtx.rect(tx, ty, tileSize, tileSize);
            targetCtx.clip();
          }
          if (isExploredSeal) {
            writeSafeGlobalAlpha(targetCtx, baseAlpha * 0.78);
          }
          SCRATCH_TILE_INPUT.floor = floor;
          SCRATCH_TILE_INPUT.gridX = cx;
          SCRATCH_TILE_INPUT.gridY = cy;
          SCRATCH_TILE_INPUT.walkable = false;
          SCRATCH_TILE_INPUT.fog = fog;
          SCRATCH_TILE_INPUT.marker = marker;
          SCRATCH_TILE_INPUT.hasLantern = fog === 'visible' ? false : hasLantern;
          SCRATCH_TILE_INPUT.corridorAxis = 'none';
          drawWallRoomSeal(targetCtx, SCRATCH_TILE_INPUT, tx, ty, tileSize, 0);
        } finally {
          if (isExploredSeal) {
            writeSafeGlobalAlpha(targetCtx, baseAlpha);
          }
          targetCtx.restore();
        }
      }
    }
  } finally {
    SCRATCH_STATIC_DRAW_CELLS.length = 0;
    if (SCRATCH_STATIC_GRID_NB_TOUCHED.length > 0) {
      resetStaticGridNeighborCache();
    }
    if (useLookupNbCache) {
      SCRATCH_STATIC_LOOKUP_NB_CACHE.clear();
    }
  }
}

function advanceScrollStreak(prevStreak: number, delta: number, tileSize: number): number {
  if (delta === 0) {
    return prevStreak;
  }
  if (Math.abs(delta) > tileSize * 1.5) {
    return 0;
  }
  if ((prevStreak > 0 && delta > 0) || (prevStreak < 0 && delta < 0)) {
    return prevStreak + delta;
  }
  return delta;
}

/**
 * Attempts an incremental dirty-tile (and optional integer-pixel scroll-shift) update of the
 * cached offscreen static dungeon buffer. Returns `true` when the cache has been updated in place
 * with pixel-exact parity to a full redraw, or `false` when the caller should run a full redraw
 * (e.g., floor swap, >40% dirty cells, or irregular cell coordinates).
 */
type IncrementalStaticPatchResult = 'patched' | 'rebuild' | 'shift-failed';

function tryIncrementalStaticPatch(
  prevCache: StaticDungeonCache,
  staticCanvas: HTMLCanvasElement,
  staticCtx: CanvasRenderingContext2D,
  dungeon: DungeonRenderView,
  hasValidPlayer: boolean,
  effectiveOriginX: number,
  effectiveOriginY: number,
  shiftX: number,
  shiftY: number,
  pad: number,
  bufW: number,
  bufH: number,
  tileSize: number,
  sigInfo: DungeonStaticSignature | null,
  corrodeTideMask: readonly boolean[] | null,
  sameContentRef: boolean,
): IncrementalStaticPatchResult {
  const floor = prevCache.floor;
  const deferOverlayFloorSeals = shouldDeferFloorAmbientStaticSeals(floor);
  const gridWidth = prevCache.gridWidth;
  const gridHeight = prevCache.gridHeight;
  const totalGridCells = gridWidth * gridHeight;
  const effDrawOriginX = effectiveOriginX + pad;
  const effDrawOriginY = effectiveOriginY + pad;

  const prevStates = prevCache.prevCellStates;
  const nextStates = prevCache.nextCellStates;
  const dirtyFlags = prevCache.dirtyFlags;
  const gridCells = prevCache.gridCells;

  const visWalk = prevCache.visibleWalkableCells;
  const expWalk = prevCache.exploredWalkableCells;
  const visWall = prevCache.visibleWallCells;
  const actLantern = prevCache.activeLanternCells;
  const animSeals = prevCache.animatedSealCells;
  const animSconces = prevCache.animatedLanternSconceCells;
  visWalk.length = 0;
  expWalk.length = 0;
  visWall.length = 0;
  actLantern.length = 0;
  animSeals.length = 0;
  animSconces.length = 0;

  const hasShift = shiftX !== 0 || shiftY !== 0;
  const validX0 = shiftX > 0 ? shiftX : 0;
  const validX1 = shiftX < 0 ? bufW + shiftX : bufW;
  const validY0 = shiftY > 0 ? shiftY : 0;
  const validY1 = shiftY < 0 ? bufH + shiftY : bufH;
  const lightCullMargin = tileSize * (TILE_METRICS.lanternRadiusTiles + 1) + pad;

  const dirtyDrawCells = prevCache.dirtyDrawCells;
  dirtyDrawCells.length = 0;
  SCRATCH_CHANGED_INDICES.length = 0;
  SCRATCH_DIRTY_CLIP_XY.length = 0;

  const minGx = Math.max(0, Math.floor(-effDrawOriginX / tileSize));
  const maxGx = Math.min(gridWidth - 1, Math.ceil((bufW - effDrawOriginX) / tileSize) - 1);
  const minGy = Math.max(0, Math.floor(-effDrawOriginY / tileSize));
  const maxGy = Math.min(gridHeight - 1, Math.ceil((bufH - effDrawOriginY) / tileSize) - 1);

  try {
    // Pure scroll-shift fast path (e.g., smooth-glide frames on the exact same DungeonRenderView ref):
    // zero cell repacking, zero dungeon.cells reads, zero full-grid diff scan.
    if (sameContentRef && hasShift) {
      let onScreenNonHiddenCount = 0;
      let dirtyClipCount = 0;
      let dirtyMinX = bufW;
      let dirtyMinY = bufH;
      let dirtyMaxX = 0;
      let dirtyMaxY = 0;

      const minLightGx = Math.max(0, Math.floor((-effDrawOriginX - lightCullMargin) / tileSize));
      const maxLightGx = Math.min(
        gridWidth - 1,
        Math.ceil((bufW - effDrawOriginX + lightCullMargin) / tileSize) - 1,
      );
      const minLightGy = Math.max(0, Math.floor((-effDrawOriginY - lightCullMargin) / tileSize));
      const maxLightGy = Math.min(
        gridHeight - 1,
        Math.ceil((bufH - effDrawOriginY + lightCullMargin) / tileSize) - 1,
      );

      for (let gy = minLightGy; gy <= maxLightGy; gy += 1) {
        const rowOffset = gy * gridWidth;
        const ty = effDrawOriginY + gy * tileSize;
        const inBufY = ty + tileSize > 0 && ty < bufH;
        const visY0 = ty < 0 ? 0 : ty;
        const visY1 = ty + tileSize > bufH ? bufH : ty + tileSize;
        const inLightY = ty + tileSize + lightCullMargin > 0 && ty - lightCullMargin < bufH;

        for (let gx = minLightGx; gx <= maxLightGx; gx += 1) {
          const cell = gridCells[rowOffset + gx];
          if (cell === undefined || cell === null) {
            continue;
          }
          let fog: FogState = 'hidden';
          let walkable = false;
          let hasLantern = false;
          let marker: RoomMarker = 'none';
          try {
            fog = normalizeFogState(cell.fog);
            if (fog !== 'hidden') {
              walkable = Boolean(cell.walkable);
              hasLantern = Boolean(cell.hasLantern);
              marker = cell.marker;
            }
          } catch {
            continue;
          }
          const tx = effDrawOriginX + gx * tileSize;
          const inBuffer = inBufY && tx + tileSize > 0 && tx < bufW;
          if (inBuffer) {
            if (fog !== 'hidden') {
              onScreenNonHiddenCount += 1;
              const visX0 = tx < 0 ? 0 : tx;
              const visX1 = tx + tileSize > bufW ? bufW : tx + tileSize;
              if (
                visX1 > visX0 &&
                visY1 > visY0 &&
                (visX0 < validX0 || visX1 > validX1 || visY0 < validY0 || visY1 > validY1)
              ) {
                dirtyClipCount += 1;
                if (visX0 < dirtyMinX) dirtyMinX = visX0;
                if (visY0 < dirtyMinY) dirtyMinY = visY0;
                if (visX1 > dirtyMaxX) dirtyMaxX = visX1;
                if (visY1 > dirtyMaxY) dirtyMaxY = visY1;
                SCRATCH_DIRTY_CLIP_XY.push(tx, ty);
                dirtyDrawCells.push(cell);
              }
            }
            if (fog === 'visible') {
              if (walkable) {
                visWalk.push(cell);
                if (
                  isWalkableAnimatedFloorSealFromFields(
                    walkable,
                    fog,
                    marker,
                    deferOverlayFloorSeals,
                  )
                ) {
                  animSeals.push(cell);
                }
              } else {
                visWall.push(cell);
                if (isDynamicWallSealFromFields(walkable, fog, marker, hasLantern)) {
                  animSeals.push(cell);
                }
              }
              if (hasLantern) {
                animSconces.push(cell);
              }
            } else if (fog === 'explored' && walkable) {
              expWalk.push(cell);
            }
          }

          if (
            inLightY &&
            fog === 'visible' &&
            hasLantern &&
            tx + tileSize + lightCullMargin > 0 &&
            tx - lightCullMargin < bufW
          ) {
            actLantern.push(cell);
          }
        }
      }

      if (
        onScreenNonHiddenCount > 0 &&
        dirtyDrawCells.length > onScreenNonHiddenCount * 0.75 &&
        dirtyDrawCells.length > 16
      ) {
        return 'rebuild';
      }

      const abyssBg = getFloorTheme(floor).palette.abyssBg;

      let shiftBlitOk = false;
      staticCtx.save();
      try {
        try {
          staticCtx.drawImage(staticCanvas, shiftX, shiftY);
          shiftBlitOk = true;
        } catch {
          shiftBlitOk = false;
        }
        if (shiftBlitOk) {
          staticCtx.fillStyle = abyssBg;
          if (shiftX > 0) {
            staticCtx.fillRect(0, 0, shiftX, bufH);
          } else if (shiftX < 0) {
            staticCtx.fillRect(bufW + shiftX, 0, -shiftX, bufH);
          }
          if (shiftY > 0) {
            staticCtx.fillRect(validX0, 0, validX1 - validX0, shiftY);
          } else if (shiftY < 0) {
            staticCtx.fillRect(validX0, bufH + shiftY, validX1 - validX0, -shiftY);
          }
        }
      } finally {
        staticCtx.restore();
      }
      if (!shiftBlitOk) {
        return 'shift-failed';
      }

      if (dirtyClipCount > 0) {
        staticCtx.save();
        try {
          safeSetLineDash(staticCtx, EMPTY_LINE_DASH);
          let didApplyDirtyClip = false;
          if (typeof staticCtx.rect === 'function' && typeof staticCtx.clip === 'function') {
            staticCtx.beginPath();
            for (let i = 0; i < SCRATCH_DIRTY_CLIP_XY.length; i += 2) {
              const rx = SCRATCH_DIRTY_CLIP_XY[i];
              const ry = SCRATCH_DIRTY_CLIP_XY[i + 1];
              if (rx !== undefined && ry !== undefined) {
                staticCtx.rect(rx, ry, tileSize, tileSize);
              }
            }
            staticCtx.clip();
            didApplyDirtyClip = true;
            if (typeof staticCtx.clearRect === 'function') {
              staticCtx.clearRect(dirtyMinX, dirtyMinY, dirtyMaxX - dirtyMinX, dirtyMaxY - dirtyMinY);
            }
            staticCtx.fillStyle = abyssBg;
            staticCtx.fillRect(dirtyMinX, dirtyMinY, dirtyMaxX - dirtyMinX, dirtyMaxY - dirtyMinY);
          } else {
            staticCtx.fillStyle = abyssBg;
            const canClearRect = typeof staticCtx.clearRect === 'function';
            for (let i = 0; i < SCRATCH_DIRTY_CLIP_XY.length; i += 2) {
              const rx = SCRATCH_DIRTY_CLIP_XY[i];
              const ry = SCRATCH_DIRTY_CLIP_XY[i + 1];
              if (rx !== undefined && ry !== undefined) {
                if (canClearRect) {
                  staticCtx.clearRect(rx, ry, tileSize, tileSize);
                }
                staticCtx.fillRect(rx, ry, tileSize, tileSize);
              }
            }
          }

          if (dirtyDrawCells.length > 0) {
            renderStaticTilesToContext(
              staticCtx,
              dirtyDrawCells,
              gridCells,
              gridWidth,
              gridHeight,
              null,
              effDrawOriginX,
              effDrawOriginY,
              tileSize,
              floor,
              corrodeTideMask,
              deferOverlayFloorSeals,
              didApplyDirtyClip && dirtyClipCount === 1 && dirtyDrawCells.length === 1,
            );
          }
        } finally {
          staticCtx.restore();
        }
      }

      const px = hasValidPlayer ? Math.round(dungeon.playerX) : -1;
      const py = hasValidPlayer ? Math.round(dungeon.playerY) : -1;
      let patchPlayerFogRevealed = true;
      if (hasValidPlayer && px >= 0 && px < gridWidth && py >= 0 && py < gridHeight) {
        const pState = prevStates[py * gridWidth + px] ?? 0;
        if (pState !== 0) {
          patchPlayerFogRevealed = (pState & CELL_STATE_FOG_MASK) !== 0;
        }
      }
      prevCache.showPlayerLight = hasValidPlayer && patchPlayerFogRevealed;
      prevCache.corrodeTideMask = corrodeTideMask;
      prevCache.originX = effectiveOriginX;
      prevCache.originY = effectiveOriginY;
      return 'patched';
    }

    nextStates.fill(0);

    let onScreenNonHiddenCount = 0;
    const cells =
      dungeon.cells !== null &&
      dungeon.cells !== undefined &&
      typeof dungeon.cells.length === 'number'
        ? dungeon.cells
        : EMPTY_RENDER_CELLS;

    const computeSigInline = sigInfo === null;
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    if (computeSigInline) {
      h1 = Math.imul(h1 ^ floor, 0x01000193);
      h2 = Math.imul(h2 ^ (floor + 0x517cc1b7), 0x85ebca6b);
      h1 = Math.imul(h1 ^ gridWidth, 0x01000193);
      h2 = Math.imul(h2 ^ (gridWidth + 0x517cc1b7), 0x85ebca6b);
      h1 = Math.imul(h1 ^ gridHeight, 0x01000193);
      h2 = Math.imul(h2 ^ (gridHeight + 0x517cc1b7), 0x85ebca6b);
      h1 = Math.imul(h1 ^ cells.length, 0x01000193);
      h2 = Math.imul(h2 ^ (cells.length + 0x517cc1b7), 0x85ebca6b);
    }

    const px = hasValidPlayer ? Math.round(dungeon.playerX) : -1;
    const py = hasValidPlayer ? Math.round(dungeon.playerY) : -1;
    let playerFogHidden = false;
    let validCellCount = 0;

    for (let i = 0; i < cells.length; i += 1) {
      let cell: DungeonRenderCell | undefined;
      let cx = Number.NaN;
      let cy = Number.NaN;
      let walkable = false;
      let fog: FogState = 'hidden';
      let marker: RoomMarker = 'none';
      let hasLantern = false;
      let isCorridor: boolean | undefined;
      let framingMarker: FramedSpecialRoomMarker | undefined;
      try {
        const raw = cells[i];
        if (raw === undefined || raw === null || typeof raw !== 'object') {
          continue;
        }
        cell = raw;
        cx = raw.x;
        cy = raw.y;
        walkable = Boolean(raw.walkable);
        fog = normalizeFogState(raw.fog);
        marker = raw.marker;
        hasLantern = Boolean(raw.hasLantern);
        isCorridor = raw.isCorridor;
        framingMarker = readSafeCellFramingMarker(raw);
      } catch {
        continue;
      }
      if (
        !Number.isInteger(cx) ||
        !Number.isInteger(cy) ||
        cx < 0 ||
        cx >= gridWidth ||
        cy < 0 ||
        cy >= gridHeight
      ) {
        return 'rebuild';
      }
      const idx = cy * gridWidth + cx;
      if (nextStates[idx] !== 0) {
        // Duplicate coordinates require Map-based full redraw fallback.
        return 'rebuild';
      }
      const deferSeal = shouldDeferFloodedFloorSealFromFields(
        walkable,
        fog,
        marker,
        cx,
        cy,
        corrodeTideMask,
        gridWidth,
        gridHeight,
      );
      const framingCode = encodeFramingMarkerCode(framingMarker);
      const corridorCode = encodeCorridorCode(isCorridor);
      const fogCode = encodeFogCode(fog);
      const markerCode = encodeMarkerCode(marker) & 0x0f;
      const walkableBit = walkable ? CELL_STATE_WALKABLE_MASK : 0;
      const lanternBit = hasLantern ? 1 : 0;
      const state =
        (framingCode << CELL_STATE_FRAMING_SHIFT) |
        (deferSeal ? CELL_STATE_DEFERRED_TIDE_SEAL : 0) |
        (corridorCode << CELL_STATE_CORRIDOR_SHIFT) |
        CELL_STATE_PRESENT |
        (lanternBit !== 0 ? CELL_STATE_LANTERN_MASK : 0) |
        (markerCode << 3) |
        (fogCode << 1) |
        walkableBit;

      nextStates[idx] = state;
      gridCells[idx] = cell;
      validCellCount += 1;

      if (prevStates[idx] !== state) {
        SCRATCH_CHANGED_INDICES.push(idx);
      }

      if (computeSigInline) {
        const packed =
          (framingCode << 29) |
          (corridorCode << 27) |
          ((cx & 0x1ff) << 18) |
          ((cy & 0x1ff) << 9) |
          (walkableBit << 8) |
          (fogCode << 6) |
          (markerCode << 2) |
          (deferSeal ? 2 : 0) |
          lanternBit;
        h1 = Math.imul(h1 ^ packed, 0x01000193);
        h2 = Math.imul(h2 ^ (packed + 0x517cc1b7), 0x85ebca6b);
        if (cx > 0x1ff || cy > 0x1ff) {
          const extTag = 0x27d4eb2d ^ (1 << 3) ^ 1;
          h1 = Math.imul(h1 ^ extTag, 0x01000193);
          h2 = Math.imul(h2 ^ (extTag + 0x517cc1b7), 0x85ebca6b);
          SCRATCH_COORD_F64[0] = cx;
          const xLo = SCRATCH_COORD_U32[0] ?? 0;
          const xHi = SCRATCH_COORD_U32[1] ?? 0;
          h1 = Math.imul(h1 ^ xLo, 0x01000193);
          h2 = Math.imul(h2 ^ (xLo + 0x517cc1b7), 0x85ebca6b);
          h1 = Math.imul(h1 ^ xHi, 0x01000193);
          h2 = Math.imul(h2 ^ (xHi + 0x517cc1b7), 0x85ebca6b);
          SCRATCH_COORD_F64[0] = cy;
          const yLo = SCRATCH_COORD_U32[0] ?? 0;
          const yHi = SCRATCH_COORD_U32[1] ?? 0;
          h1 = Math.imul(h1 ^ yLo, 0x01000193);
          h2 = Math.imul(h2 ^ (yLo + 0x517cc1b7), 0x85ebca6b);
          h1 = Math.imul(h1 ^ yHi, 0x01000193);
          h2 = Math.imul(h2 ^ (yHi + 0x517cc1b7), 0x85ebca6b);
        }
      }
      if (hasValidPlayer && cx === px && cy === py) {
        playerFogHidden = fogCode === 0;
      }

      const tx = effDrawOriginX + cx * tileSize;
      const ty = effDrawOriginY + cy * tileSize;
      const inBuffer = tx + tileSize > 0 && tx < bufW && ty + tileSize > 0 && ty < bufH;
      if (inBuffer) {
        if (fogCode !== 0) {
          onScreenNonHiddenCount += 1;
        }
        if (fogCode === 2) {
          if (walkable) {
            visWalk.push(cell);
            if (
              isWalkableAnimatedFloorSealFromFields(walkable, fog, marker, deferOverlayFloorSeals)
            ) {
              animSeals.push(cell);
            }
          } else {
            visWall.push(cell);
            if (isDynamicWallSealFromFields(walkable, fog, marker, hasLantern)) {
              animSeals.push(cell);
            }
          }
          if (hasLantern) {
            animSconces.push(cell);
          }
        } else if (fogCode === 1 && walkable) {
          expWalk.push(cell);
        }
      }

      if (
        fogCode === 2 &&
        hasLantern &&
        tx + tileSize + lightCullMargin > 0 &&
        tx - lightCullMargin < bufW &&
        ty + tileSize + lightCullMargin > 0 &&
        ty - lightCullMargin < bufH
      ) {
        actLantern.push(cell);
      }
    }

    // Sparse dungeon handling: clear stale gridCells slots and record absent-cell transitions.
    if (validCellCount < totalGridCells) {
      for (let idx = 0; idx < totalGridCells; idx += 1) {
        if (nextStates[idx] === 0) {
          gridCells[idx] = undefined;
          if (prevStates[idx] !== 0) {
            SCRATCH_CHANGED_INDICES.push(idx);
          }
        }
      }
    }

    const showPlayerLight = hasValidPlayer && !playerFogHidden;

    // Zero-change fast exit (e.g., cloned DungeonRenderView with identical cells inside pad).
    if (SCRATCH_CHANGED_INDICES.length === 0 && !hasShift) {
      prevCache.prevCellStates = nextStates;
      prevCache.nextCellStates = prevStates;
      prevCache.dungeon = dungeon;
      prevCache.corrodeTideMask = corrodeTideMask;
      if (sigInfo !== null) {
        prevCache.sigH1 = sigInfo.h1;
        prevCache.sigH2 = sigInfo.h2;
        prevCache.sigWidth = sigInfo.width;
        prevCache.sigHeight = sigInfo.height;
        prevCache.sigCellCount = sigInfo.cellCount;
      } else {
        prevCache.sigH1 = h1 >>> 0;
        prevCache.sigH2 = h2 >>> 0;
        prevCache.sigWidth = gridWidth;
        prevCache.sigHeight = gridHeight;
        prevCache.sigCellCount = cells.length;
      }
      prevCache.originX = effectiveOriginX;
      prevCache.originY = effectiveOriginY;
      prevCache.showPlayerLight = showPlayerLight;
      return 'patched';
    }

    let changedCellCount = 0;
    let walkableDiffCount = 0;
    let changedMinGx = gridWidth;
    let changedMaxGx = -1;
    let changedMinGy = gridHeight;
    let changedMaxGy = -1;

    if (SCRATCH_CHANGED_INDICES.length > 0) {
      dirtyFlags.fill(0);
      for (let k = 0; k < SCRATCH_CHANGED_INDICES.length; k += 1) {
        const idx = SCRATCH_CHANGED_INDICES[k];
        if (idx === undefined) continue;
        const prev = prevStates[idx] ?? 0;
        const next = nextStates[idx] ?? 0;
        const diff = prev ^ next;
        if ((diff & CELL_STATE_WALKABLE_MASK) !== 0) {
          walkableDiffCount += 1;
        }
        const bothPresentHidden =
          (prev & CELL_STATE_PRESENT) !== 0 &&
          (next & CELL_STATE_PRESENT) !== 0 &&
          (prev & CELL_STATE_FOG_MASK) === 0 &&
          (next & CELL_STATE_FOG_MASK) === 0;
        if (!bothPresentHidden) {
          changedCellCount += 1;
          dirtyFlags[idx] = 1;
          const cy = Math.trunc(idx / gridWidth);
          const cx = idx - cy * gridWidth;
          if (cx < changedMinGx) changedMinGx = cx;
          if (cx > changedMaxGx) changedMaxGx = cx;
          if (cy < changedMinGy) changedMinGy = cy;
          if (cy > changedMaxGy) changedMaxGy = cy;
          if ((diff & CELL_STATE_NEIGHBOR_MASK) !== 0) {
            // Exact Pass 1 (resolveTileCorridorAxis cardinal walls + Clause 1/2/3 isolated-pillar exclusion)
            // & Pass 2 (drawCorridorDepthPass cardinal neighbors + legacy 2x2 room-quadrant mouthFwd/flankFwd) dependency ring:
            // - Always dirty the 4 cardinal neighbors (±1,0)/(0,±1) on any present/fog/walkable change.
            // - When `diagWalkChanged` (`isKnownWalkableState` flips):
            //   - Dirty distance-2 cardinal neighbors (±2,0)/(0,±2) across an implicit walkable mouth (legacy `mouthFwd`)
            //     OR across a known walkable neighbor (Clause 3 flush-entry mouth).
            //   - Dirty diagonal corridor-eligible neighbors (±1,±1) behind a known cardinal wall (pillar exclusion & legacy doorway flanks).
            //   - Dirty Knight's-move corridor-eligible neighbors (±2,±1)/(±1,±2) across a diagonal implicit walkable mouth (legacy `flankAFwd`/`flankBFwd`).
            //   - Dirty diagonal-distance-2 implicit walkable neighbors (±2,±2) across a known cardinal wall (Clause 2 parallel-corridor doorway guard & Clause 3 outer-entry-wall room-floor guard).
            // - When `dist2NonWallChanged || diagWallChanged` (without `diagWalkChanged`):
            //   - Dirty diagonal implicit walkable neighbors (±1,±1) behind a known cardinal wall (Clause 2 side-peek & opposite-wall guard, Clause 3 outer-wall check).
            // - When `diagWallChanged` (`isKnownWallState` flips):
            //   - Dirty distance-2 cardinal implicit walkable neighbors (±2,0)/(0,±2) across an adjacent known walkable cell (Clause 2 L-bend corner wall check, self-sufficient under simultaneous L+W+Q flips).
            //   - Dirty Knight's-move implicit walkable neighbors (±2,±1)/(±1,±2) across an adjacent known walkable flank (Clause 2 dividing-wall continuation & Clause 3 entry-wall check, self-sufficient under simultaneous (±2,±2) flips).
            // - When `diagWalkChanged || dist2NonWallChanged`:
            //   - Dirty distance-2 cardinal implicit walkable neighbors (±2,0)/(0,±2) behind a known cardinal wall (Clause 1/2/3 far-cardinal pillar checks).
            // - When `dist2NonWallChanged`:
            //   - Dirty (±2,±3)/(±3,±2) implicit walkable neighbors along a matching (walk, wall, wall) Clause 2 L-bend ray in `prev` or `next` (parallel-room depth Q2 check).
            const hasNorth = cy > 0;
            const hasSouth = cy + 1 < gridHeight;
            const hasWest = cx > 0;
            const hasEast = cx + 1 < gridWidth;
            const nIdx = idx - gridWidth;
            const sIdx = idx + gridWidth;
            const wIdx = idx - 1;
            const eIdx = idx + 1;
            if (hasNorth) dirtyFlags[nIdx] = 1;
            if (hasSouth) dirtyFlags[sIdx] = 1;
            if (hasWest) dirtyFlags[wIdx] = 1;
            if (hasEast) dirtyFlags[eIdx] = 1;

            const diagWalkChanged = isKnownWalkableState(prev) !== isKnownWalkableState(next);
            const dist2NonWallChanged = isPresentNonWallState(prev) !== isPresentNonWallState(next);
            const diagWallChanged = isKnownWallState(prev) !== isKnownWallState(next);
            if (diagWalkChanged || dist2NonWallChanged || diagWallChanged) {
              const nState = hasNorth ? (nextStates[nIdx] ?? 0) : 0;
              const sState = hasSouth ? (nextStates[sIdx] ?? 0) : 0;
              const wState = hasWest ? (nextStates[wIdx] ?? 0) : 0;
              const eState = hasEast ? (nextStates[eIdx] ?? 0) : 0;
              const nWall = hasNorth && isKnownWallState(nState);
              const sWall = hasSouth && isKnownWallState(sState);
              const wWall = hasWest && isKnownWallState(wState);
              const eWall = hasEast && isKnownWallState(eState);
              const hasNorth2 = cy >= 2;
              const hasSouth2 = cy + 2 < gridHeight;
              const hasWest2 = cx >= 2;
              const hasEast2 = cx + 2 < gridWidth;
              if (diagWalkChanged) {
                if (hasNorth2) {
                  const n2State = nextStates[nIdx - gridWidth] ?? 0;
                  if (
                    (isImplicitWalkableState(nState) && isCorridorEligibleWalkableState(n2State)) ||
                    (isKnownWalkableState(nState) && isImplicitWalkableState(n2State))
                  ) {
                    dirtyFlags[nIdx - gridWidth] = 1;
                  }
                }
                if (hasSouth2) {
                  const s2State = nextStates[sIdx + gridWidth] ?? 0;
                  if (
                    (isImplicitWalkableState(sState) && isCorridorEligibleWalkableState(s2State)) ||
                    (isKnownWalkableState(sState) && isImplicitWalkableState(s2State))
                  ) {
                    dirtyFlags[sIdx + gridWidth] = 1;
                  }
                }
                if (hasWest2) {
                  const w2State = nextStates[wIdx - 1] ?? 0;
                  if (
                    (isImplicitWalkableState(wState) && isCorridorEligibleWalkableState(w2State)) ||
                    (isKnownWalkableState(wState) && isImplicitWalkableState(w2State))
                  ) {
                    dirtyFlags[wIdx - 1] = 1;
                  }
                }
                if (hasEast2) {
                  const e2State = nextStates[eIdx + 1] ?? 0;
                  if (
                    (isImplicitWalkableState(eState) && isCorridorEligibleWalkableState(e2State)) ||
                    (isKnownWalkableState(eState) && isImplicitWalkableState(e2State))
                  ) {
                    dirtyFlags[eIdx + 1] = 1;
                  }
                }

                if (hasNorth) {
                  if (hasWest) {
                    const nwState = nextStates[nIdx - 1] ?? 0;
                    if ((nWall || wWall) && isCorridorEligibleWalkableState(nwState)) {
                      dirtyFlags[nIdx - 1] = 1;
                    }
                    if (isImplicitWalkableState(nwState)) {
                      if (hasWest2 && isCorridorEligibleWalkableState(nextStates[nIdx - 2] ?? 0)) {
                        dirtyFlags[nIdx - 2] = 1;
                      }
                      if (
                        hasNorth2 &&
                        isCorridorEligibleWalkableState(nextStates[nIdx - gridWidth - 1] ?? 0)
                      ) {
                        dirtyFlags[nIdx - gridWidth - 1] = 1;
                      }
                    }
                  }
                  if (hasEast) {
                    const neState = nextStates[nIdx + 1] ?? 0;
                    if ((nWall || eWall) && isCorridorEligibleWalkableState(neState)) {
                      dirtyFlags[nIdx + 1] = 1;
                    }
                    if (isImplicitWalkableState(neState)) {
                      if (hasEast2 && isCorridorEligibleWalkableState(nextStates[nIdx + 2] ?? 0)) {
                        dirtyFlags[nIdx + 2] = 1;
                      }
                      if (
                        hasNorth2 &&
                        isCorridorEligibleWalkableState(nextStates[nIdx - gridWidth + 1] ?? 0)
                      ) {
                        dirtyFlags[nIdx - gridWidth + 1] = 1;
                      }
                    }
                  }
                }
                if (hasSouth) {
                  if (hasWest) {
                    const swState = nextStates[sIdx - 1] ?? 0;
                    if ((sWall || wWall) && isCorridorEligibleWalkableState(swState)) {
                      dirtyFlags[sIdx - 1] = 1;
                    }
                    if (isImplicitWalkableState(swState)) {
                      if (hasWest2 && isCorridorEligibleWalkableState(nextStates[sIdx - 2] ?? 0)) {
                        dirtyFlags[sIdx - 2] = 1;
                      }
                      if (
                        hasSouth2 &&
                        isCorridorEligibleWalkableState(nextStates[sIdx + gridWidth - 1] ?? 0)
                      ) {
                        dirtyFlags[sIdx + gridWidth - 1] = 1;
                      }
                    }
                  }
                  if (hasEast) {
                    const seState = nextStates[sIdx + 1] ?? 0;
                    if ((sWall || eWall) && isCorridorEligibleWalkableState(seState)) {
                      dirtyFlags[sIdx + 1] = 1;
                    }
                    if (isImplicitWalkableState(seState)) {
                      if (hasEast2 && isCorridorEligibleWalkableState(nextStates[sIdx + 2] ?? 0)) {
                        dirtyFlags[sIdx + 2] = 1;
                      }
                      if (
                        hasSouth2 &&
                        isCorridorEligibleWalkableState(nextStates[sIdx + gridWidth + 1] ?? 0)
                      ) {
                        dirtyFlags[sIdx + gridWidth + 1] = 1;
                      }
                    }
                  }
                }
                if (
                  hasNorth2 &&
                  hasWest2 &&
                  (nWall || wWall) &&
                  isImplicitWalkableState(nextStates[nIdx - gridWidth - 2] ?? 0)
                ) {
                  dirtyFlags[nIdx - gridWidth - 2] = 1;
                }
                if (
                  hasNorth2 &&
                  hasEast2 &&
                  (nWall || eWall) &&
                  isImplicitWalkableState(nextStates[nIdx - gridWidth + 2] ?? 0)
                ) {
                  dirtyFlags[nIdx - gridWidth + 2] = 1;
                }
                if (
                  hasSouth2 &&
                  hasWest2 &&
                  (sWall || wWall) &&
                  isImplicitWalkableState(nextStates[sIdx + gridWidth - 2] ?? 0)
                ) {
                  dirtyFlags[sIdx + gridWidth - 2] = 1;
                }
                if (
                  hasSouth2 &&
                  hasEast2 &&
                  (sWall || eWall) &&
                  isImplicitWalkableState(nextStates[sIdx + gridWidth + 2] ?? 0)
                ) {
                  dirtyFlags[sIdx + gridWidth + 2] = 1;
                }
              } else if (dist2NonWallChanged || diagWallChanged) {
                if (hasNorth) {
                  if (hasWest && (nWall || wWall) && isImplicitWalkableState(nextStates[nIdx - 1] ?? 0)) {
                    dirtyFlags[nIdx - 1] = 1;
                  }
                  if (hasEast && (nWall || eWall) && isImplicitWalkableState(nextStates[nIdx + 1] ?? 0)) {
                    dirtyFlags[nIdx + 1] = 1;
                  }
                }
                if (hasSouth) {
                  if (hasWest && (sWall || wWall) && isImplicitWalkableState(nextStates[sIdx - 1] ?? 0)) {
                    dirtyFlags[sIdx - 1] = 1;
                  }
                  if (hasEast && (sWall || eWall) && isImplicitWalkableState(nextStates[sIdx + 1] ?? 0)) {
                    dirtyFlags[sIdx + 1] = 1;
                  }
                }
              }
              if (diagWallChanged) {
                if (hasNorth && isKnownWalkableState(nState) && hasNorth2) {
                  if (isImplicitWalkableState(nextStates[nIdx - gridWidth] ?? 0)) {
                    dirtyFlags[nIdx - gridWidth] = 1;
                  }
                  if (hasWest && isImplicitWalkableState(nextStates[nIdx - gridWidth - 1] ?? 0)) {
                    dirtyFlags[nIdx - gridWidth - 1] = 1;
                  }
                  if (hasEast && isImplicitWalkableState(nextStates[nIdx - gridWidth + 1] ?? 0)) {
                    dirtyFlags[nIdx - gridWidth + 1] = 1;
                  }
                }
                if (hasSouth && isKnownWalkableState(sState) && hasSouth2) {
                  if (isImplicitWalkableState(nextStates[sIdx + gridWidth] ?? 0)) {
                    dirtyFlags[sIdx + gridWidth] = 1;
                  }
                  if (hasWest && isImplicitWalkableState(nextStates[sIdx + gridWidth - 1] ?? 0)) {
                    dirtyFlags[sIdx + gridWidth - 1] = 1;
                  }
                  if (hasEast && isImplicitWalkableState(nextStates[sIdx + gridWidth + 1] ?? 0)) {
                    dirtyFlags[sIdx + gridWidth + 1] = 1;
                  }
                }
                if (hasWest && isKnownWalkableState(wState) && hasWest2) {
                  if (isImplicitWalkableState(nextStates[wIdx - 1] ?? 0)) {
                    dirtyFlags[wIdx - 1] = 1;
                  }
                  if (hasNorth && isImplicitWalkableState(nextStates[nIdx - 2] ?? 0)) {
                    dirtyFlags[nIdx - 2] = 1;
                  }
                  if (hasSouth && isImplicitWalkableState(nextStates[sIdx - 2] ?? 0)) {
                    dirtyFlags[sIdx - 2] = 1;
                  }
                }
                if (hasEast && isKnownWalkableState(eState) && hasEast2) {
                  if (isImplicitWalkableState(nextStates[eIdx + 1] ?? 0)) {
                    dirtyFlags[eIdx + 1] = 1;
                  }
                  if (hasNorth && isImplicitWalkableState(nextStates[nIdx + 2] ?? 0)) {
                    dirtyFlags[nIdx + 2] = 1;
                  }
                  if (hasSouth && isImplicitWalkableState(nextStates[sIdx + 2] ?? 0)) {
                    dirtyFlags[sIdx + 2] = 1;
                  }
                }
              }
              if (diagWalkChanged || dist2NonWallChanged) {
                if (hasNorth2 && nWall && isImplicitWalkableState(nextStates[nIdx - gridWidth] ?? 0)) {
                  dirtyFlags[nIdx - gridWidth] = 1;
                }
                if (hasSouth2 && sWall && isImplicitWalkableState(nextStates[sIdx + gridWidth] ?? 0)) {
                  dirtyFlags[sIdx + gridWidth] = 1;
                }
                if (hasWest2 && wWall && isImplicitWalkableState(nextStates[wIdx - 1] ?? 0)) {
                  dirtyFlags[wIdx - 1] = 1;
                }
                if (hasEast2 && eWall && isImplicitWalkableState(nextStates[eIdx + 1] ?? 0)) {
                  dirtyFlags[eIdx + 1] = 1;
                }
              }
              if (dist2NonWallChanged) {
                if (cy + 3 < gridHeight) {
                  const s2Idx = sIdx + gridWidth;
                  const s3Idx = s2Idx + gridWidth;
                  if (
                    (isKnownWalkableState(sState) &&
                      isKnownWallState(nextStates[s2Idx] ?? 0) &&
                      isKnownWallState(nextStates[s3Idx] ?? 0)) ||
                    (isKnownWalkableState(prevStates[sIdx] ?? 0) &&
                      isKnownWallState(prevStates[s2Idx] ?? 0) &&
                      isKnownWallState(prevStates[s3Idx] ?? 0))
                  ) {
                    if (hasWest2 && isImplicitWalkableState(nextStates[s3Idx - 2] ?? 0)) {
                      dirtyFlags[s3Idx - 2] = 1;
                    }
                    if (hasEast2 && isImplicitWalkableState(nextStates[s3Idx + 2] ?? 0)) {
                      dirtyFlags[s3Idx + 2] = 1;
                    }
                  }
                }
                if (cy >= 3) {
                  const n2Idx = nIdx - gridWidth;
                  const n3Idx = n2Idx - gridWidth;
                  if (
                    (isKnownWalkableState(nState) &&
                      isKnownWallState(nextStates[n2Idx] ?? 0) &&
                      isKnownWallState(nextStates[n3Idx] ?? 0)) ||
                    (isKnownWalkableState(prevStates[nIdx] ?? 0) &&
                      isKnownWallState(prevStates[n2Idx] ?? 0) &&
                      isKnownWallState(prevStates[n3Idx] ?? 0))
                  ) {
                    if (hasWest2 && isImplicitWalkableState(nextStates[n3Idx - 2] ?? 0)) {
                      dirtyFlags[n3Idx - 2] = 1;
                    }
                    if (hasEast2 && isImplicitWalkableState(nextStates[n3Idx + 2] ?? 0)) {
                      dirtyFlags[n3Idx + 2] = 1;
                    }
                  }
                }
                if (cx + 3 < gridWidth) {
                  const e2Idx = eIdx + 1;
                  const e3Idx = e2Idx + 1;
                  if (
                    (isKnownWalkableState(eState) &&
                      isKnownWallState(nextStates[e2Idx] ?? 0) &&
                      isKnownWallState(nextStates[e3Idx] ?? 0)) ||
                    (isKnownWalkableState(prevStates[eIdx] ?? 0) &&
                      isKnownWallState(prevStates[e2Idx] ?? 0) &&
                      isKnownWallState(prevStates[e3Idx] ?? 0))
                  ) {
                    if (hasNorth2 && isImplicitWalkableState(nextStates[e3Idx - gridWidth * 2] ?? 0)) {
                      dirtyFlags[e3Idx - gridWidth * 2] = 1;
                    }
                    if (hasSouth2 && isImplicitWalkableState(nextStates[e3Idx + gridWidth * 2] ?? 0)) {
                      dirtyFlags[e3Idx + gridWidth * 2] = 1;
                    }
                  }
                }
                if (cx >= 3) {
                  const w2Idx = wIdx - 1;
                  const w3Idx = w2Idx - 1;
                  if (
                    (isKnownWalkableState(wState) &&
                      isKnownWallState(nextStates[w2Idx] ?? 0) &&
                      isKnownWallState(nextStates[w3Idx] ?? 0)) ||
                    (isKnownWalkableState(prevStates[wIdx] ?? 0) &&
                      isKnownWallState(prevStates[w2Idx] ?? 0) &&
                      isKnownWallState(prevStates[w3Idx] ?? 0))
                  ) {
                    if (hasNorth2 && isImplicitWalkableState(nextStates[w3Idx - gridWidth * 2] ?? 0)) {
                      dirtyFlags[w3Idx - gridWidth * 2] = 1;
                    }
                    if (hasSouth2 && isImplicitWalkableState(nextStates[w3Idx + gridWidth * 2] ?? 0)) {
                      dirtyFlags[w3Idx + gridWidth * 2] = 1;
                    }
                  }
                }
              }
            }
          } else if ((diff & CELL_STATE_CORRIDOR_MASK) !== 0 && isKnownWalkableState(next)) {
            // Only `isCorridor` changed on a known walkable tile (`true <-> false <-> undefined`):
            // dirty any cardinal neighbor that is a known walkable corridor candidate (`isCorridor !== false`),
            // matching `resolveTileCorridorAxis` cardinal `isKnownCorridorCell` reads AND
            // `drawCorridorDepthPass` doorway threshold mouth checks with zero fog leakage.
            if (cy > 0 && isCorridorEligibleWalkableState(nextStates[idx - gridWidth] ?? 0)) {
              dirtyFlags[idx - gridWidth] = 1;
            }
            if (
              cy + 1 < gridHeight &&
              isCorridorEligibleWalkableState(nextStates[idx + gridWidth] ?? 0)
            ) {
              dirtyFlags[idx + gridWidth] = 1;
            }
            if (cx > 0 && isCorridorEligibleWalkableState(nextStates[idx - 1] ?? 0)) {
              dirtyFlags[idx - 1] = 1;
            }
            if (cx + 1 < gridWidth && isCorridorEligibleWalkableState(nextStates[idx + 1] ?? 0)) {
              dirtyFlags[idx + 1] = 1;
            }
          }
          const prevKnownFramed = isKnownFramedSpecialRoomState(prev);
          const nextKnownFramed = isKnownFramedSpecialRoomState(next);
          if (
            prevKnownFramed !== nextKnownFramed ||
            (prevKnownFramed &&
              nextKnownFramed &&
              resolveEffectiveFramingCodeFromState(prev) !==
                resolveEffectiveFramingCodeFromState(next))
          ) {
            // Special-room 3x3 surrounding inlay dependency:
            // Whenever a cell enters, exits, or swaps its known walkable framed special-room marker
            // (`vault`, `altar`, `sanctuary`, `relic`, `elite`, `boss`), dirty all 8 immediate
            // candidate neighbors (cardinals + diagonals) for bit-for-bit incremental parity.
            const hasNorth = cy > 0;
            const hasSouth = cy + 1 < gridHeight;
            const hasWest = cx > 0;
            const hasEast = cx + 1 < gridWidth;
            const nIdx = idx - gridWidth;
            const sIdx = idx + gridWidth;
            if (hasNorth) {
              if (isSurroundingInlayCandidateState(nextStates[nIdx] ?? 0)) {
                dirtyFlags[nIdx] = 1;
              }
              if (hasWest && isSurroundingInlayCandidateState(nextStates[nIdx - 1] ?? 0)) {
                dirtyFlags[nIdx - 1] = 1;
              }
              if (hasEast && isSurroundingInlayCandidateState(nextStates[nIdx + 1] ?? 0)) {
                dirtyFlags[nIdx + 1] = 1;
              }
            }
            if (hasSouth) {
              if (isSurroundingInlayCandidateState(nextStates[sIdx] ?? 0)) {
                dirtyFlags[sIdx] = 1;
              }
              if (hasWest && isSurroundingInlayCandidateState(nextStates[sIdx - 1] ?? 0)) {
                dirtyFlags[sIdx - 1] = 1;
              }
              if (hasEast && isSurroundingInlayCandidateState(nextStates[sIdx + 1] ?? 0)) {
                dirtyFlags[sIdx + 1] = 1;
              }
            }
            if (hasWest && isSurroundingInlayCandidateState(nextStates[idx - 1] ?? 0)) {
              dirtyFlags[idx - 1] = 1;
            }
            if (hasEast && isSurroundingInlayCandidateState(nextStates[idx + 1] ?? 0)) {
              dirtyFlags[idx + 1] = 1;
            }
          }
        }
      }
    }

    if (
      changedCellCount > totalGridCells * INCREMENTAL_DIRTY_FLOOR_RATIO ||
      walkableDiffCount > totalGridCells * INCREMENTAL_WALKABLE_DIFF_RATIO
    ) {
      return 'rebuild';
    }

    let dirtyClipCount = 0;
    let dirtyMinX = bufW;
    let dirtyMinY = bufH;
    let dirtyMaxX = 0;
    let dirtyMaxY = 0;

    const hasCellDirty = changedCellCount > 0;
    if (hasShift || hasCellDirty) {
      const scanMinGx = hasShift ? minGx : Math.max(minGx, changedMinGx - 3);
      const scanMaxGx = hasShift ? maxGx : Math.min(maxGx, changedMaxGx + 3);
      const scanMinGy = hasShift ? minGy : Math.max(minGy, changedMinGy - 3);
      const scanMaxGy = hasShift ? maxGy : Math.min(maxGy, changedMaxGy + 3);

      for (let gy = scanMinGy; gy <= scanMaxGy; gy += 1) {
        const rowOffset = gy * gridWidth;
        const ty = effDrawOriginY + gy * tileSize;
        const visY0 = ty < 0 ? 0 : ty;
        const visY1 = ty + tileSize > bufH ? bufH : ty + tileSize;
        if (visY1 <= visY0) continue;

        for (let gx = scanMinGx; gx <= scanMaxGx; gx += 1) {
          const idx = rowOffset + gx;
          const tx = effDrawOriginX + gx * tileSize;
          const visX0 = tx < 0 ? 0 : tx;
          const visX1 = tx + tileSize > bufW ? bufW : tx + tileSize;
          if (visX1 <= visX0) continue;

          const cell = gridCells[idx];
          const isNowNonHidden =
            cell !== undefined && cell !== null && ((nextStates[idx] ?? 0) & CELL_STATE_FOG_MASK) !== 0;
          const wasNonHidden = ((prevStates[idx] ?? 0) & CELL_STATE_FOG_MASK) !== 0;

          let isDirty = hasCellDirty && dirtyFlags[idx] !== 0;
          if (!isDirty && hasShift && isNowNonHidden) {
            if (visX0 < validX0 || visX1 > validX1 || visY0 < validY0 || visY1 > validY1) {
              isDirty = true;
            }
          }

          if (!isDirty || (!isNowNonHidden && !wasNonHidden)) {
            continue;
          }

          dirtyClipCount += 1;
          if (visX0 < dirtyMinX) dirtyMinX = visX0;
          if (visY0 < dirtyMinY) dirtyMinY = visY0;
          if (visX1 > dirtyMaxX) dirtyMaxX = visX1;
          if (visY1 > dirtyMaxY) dirtyMaxY = visY1;
          SCRATCH_DIRTY_CLIP_XY.push(tx, ty);
          if (isNowNonHidden) {
            dirtyDrawCells.push(cell);
          }
        }
      }
    }

    if (
      onScreenNonHiddenCount > 0 &&
      dirtyDrawCells.length > onScreenNonHiddenCount * 0.75 &&
      dirtyDrawCells.length > 16
    ) {
      return 'rebuild';
    }

    const abyssBg = getFloorTheme(floor).palette.abyssBg;

    if (hasShift) {
      let shiftBlitOk = false;
      staticCtx.save();
      try {
        try {
          staticCtx.drawImage(staticCanvas, shiftX, shiftY);
          shiftBlitOk = true;
        } catch {
          shiftBlitOk = false;
        }
        if (shiftBlitOk) {
          staticCtx.fillStyle = abyssBg;
          if (shiftX > 0) {
            staticCtx.fillRect(0, 0, shiftX, bufH);
          } else if (shiftX < 0) {
            staticCtx.fillRect(bufW + shiftX, 0, -shiftX, bufH);
          }
          if (shiftY > 0) {
            staticCtx.fillRect(validX0, 0, validX1 - validX0, shiftY);
          } else if (shiftY < 0) {
            staticCtx.fillRect(validX0, bufH + shiftY, validX1 - validX0, -shiftY);
          }
        }
      } finally {
        staticCtx.restore();
      }
      if (!shiftBlitOk) {
        return 'shift-failed';
      }
    }

    if (dirtyClipCount > 0) {
      staticCtx.save();
      try {
        safeSetLineDash(staticCtx, EMPTY_LINE_DASH);
        let didApplyDirtyClip = false;
        if (typeof staticCtx.rect === 'function' && typeof staticCtx.clip === 'function') {
          staticCtx.beginPath();
          for (let i = 0; i < SCRATCH_DIRTY_CLIP_XY.length; i += 2) {
            const rx = SCRATCH_DIRTY_CLIP_XY[i];
            const ry = SCRATCH_DIRTY_CLIP_XY[i + 1];
            if (rx !== undefined && ry !== undefined) {
              staticCtx.rect(rx, ry, tileSize, tileSize);
            }
          }
          staticCtx.clip();
          didApplyDirtyClip = true;
          if (typeof staticCtx.clearRect === 'function') {
            staticCtx.clearRect(dirtyMinX, dirtyMinY, dirtyMaxX - dirtyMinX, dirtyMaxY - dirtyMinY);
          }
          staticCtx.fillStyle = abyssBg;
          staticCtx.fillRect(dirtyMinX, dirtyMinY, dirtyMaxX - dirtyMinX, dirtyMaxY - dirtyMinY);
        } else {
          staticCtx.fillStyle = abyssBg;
          const canClearRect = typeof staticCtx.clearRect === 'function';
          for (let i = 0; i < SCRATCH_DIRTY_CLIP_XY.length; i += 2) {
            const rx = SCRATCH_DIRTY_CLIP_XY[i];
            const ry = SCRATCH_DIRTY_CLIP_XY[i + 1];
            if (rx !== undefined && ry !== undefined) {
              if (canClearRect) {
                staticCtx.clearRect(rx, ry, tileSize, tileSize);
              }
              staticCtx.fillRect(rx, ry, tileSize, tileSize);
            }
          }
        }

        if (dirtyDrawCells.length > 0) {
          renderStaticTilesToContext(
            staticCtx,
            dirtyDrawCells,
            gridCells,
            gridWidth,
            gridHeight,
            null,
            effDrawOriginX,
            effDrawOriginY,
            tileSize,
            floor,
            corrodeTideMask,
            deferOverlayFloorSeals,
            didApplyDirtyClip && dirtyClipCount === 1 && dirtyDrawCells.length === 1,
          );
        }
      } finally {
        staticCtx.restore();
      }
    }

    // Swap pre-allocated Uint16Array state snapshots in place (zero per-step allocations).
    prevCache.prevCellStates = nextStates;
    prevCache.nextCellStates = prevStates;
    prevCache.dungeon = dungeon;
    prevCache.corrodeTideMask = corrodeTideMask;
    if (sigInfo !== null) {
      prevCache.sigH1 = sigInfo.h1;
      prevCache.sigH2 = sigInfo.h2;
      prevCache.sigWidth = sigInfo.width;
      prevCache.sigHeight = sigInfo.height;
      prevCache.sigCellCount = sigInfo.cellCount;
    } else {
      prevCache.sigH1 = h1 >>> 0;
      prevCache.sigH2 = h2 >>> 0;
      prevCache.sigWidth = gridWidth;
      prevCache.sigHeight = gridHeight;
      prevCache.sigCellCount = cells.length;
    }
    prevCache.originX = effectiveOriginX;
    prevCache.originY = effectiveOriginY;
    prevCache.showPlayerLight = showPlayerLight;
    return 'patched';
  } finally {
    dirtyDrawCells.length = 0;
    SCRATCH_CHANGED_INDICES.length = 0;
    SCRATCH_DIRTY_CLIP_XY.length = 0;
  }
}

function hasStaticTileDrawPrimitives(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx == null || typeof ctx !== 'object') {
    return false;
  }
  const c = ctx as Partial<CanvasRenderingContext2D>;
  return (
    typeof c.save === 'function' &&
    typeof c.restore === 'function' &&
    typeof c.fillRect === 'function' &&
    typeof c.strokeRect === 'function' &&
    typeof c.translate === 'function' &&
    typeof c.scale === 'function' &&
    typeof c.beginPath === 'function' &&
    typeof c.moveTo === 'function' &&
    typeof c.lineTo === 'function' &&
    typeof c.closePath === 'function' &&
    typeof c.fill === 'function' &&
    typeof c.stroke === 'function' &&
    typeof c.arc === 'function'
  );
}

function canUseStaticViewportCache(ctx: CanvasRenderingContext2D): boolean {
  return (
    typeof document === 'object' &&
    document !== null &&
    typeof document.createElement === 'function' &&
    !isTileOffscreenLatched(staticDungeonOffscreenFailures, document.createElement) &&
    typeof ctx.drawImage === 'function'
  );
}

export interface DungeonViewportOptions {
  readonly skipPlayerToken?: boolean;
  /** Optional fractional tile-space camera center for smooth continuous scrolling during step glides. */
  readonly cameraX?: number;
  readonly cameraY?: number;
  /**
   * Optional fractional tile-space player render coordinates (e.g. `ExploreScene.ts` step-glide `renderPos.x/y`)
   * so Pass 3 player light pools and Pass 5 player token glide smoothly while `cameraX`/`cameraY` pan
   * independently (for example during battle-entrance framing or map inspection).
   */
  readonly playerRenderX?: number;
  readonly playerRenderY?: number;
}

/**
 * Minimum center-to-stroke clearance radius (fraction of tileSize) enforced on
 * 4F corrode-tide `explored`, `calm`, `warning`, and `surge` doorway-threshold strokes so
 * square-capped strokes stay strictly outside room seals (`<= 0.40 * tileSize`)
 * across all 15 non-zero doorway bitmasks (`1..15`) and all `tileSize >= 16`.
 */
const CORRODE_TICK_SEAL_CLEAR_RADIUS_FACTOR = 0.41;

/**
 * Small-tile (`tileSize < 20`) inner clearance radius factor for non-doorway 4F `'surge'` Layer 2
 * closed rims so painted strokes stay strictly outside `0.40 * tileSize` room seals while keeping
 * outer edges inside `[tx, tx + tileSize]` for `tileSize >= 16` and keeping `tileSize >= 20`
 * 100% bit-identical to `rimInset = 0.06 * tileSize` (`(10 - 1.20 - 0.75) / 20 === 0.4025`).
 */
const SURGE_RIM_SMALL_TILE_CLEAR_RADIUS_FACTOR = 0.4025;

/**
 * Computes the conservative clearance radius for a `'boss'` floor room seal, enclosing its peak
 * pulsing segmented amber outer crest arcs (`ringR * 1.20 + halfStroke`) plus a small positive pad.
 */
function computeCorrodeBossClearRadius(tileSize: number): number {
  const scale = tileSize / TILE_METRICS.size;
  const bossOuterR = Math.min(tileSize * 0.46, tileSize * 0.34 * 1.2);
  const bossArcHalfLw = Math.max(1, 1.2 * scale) * 0.5;
  const bossClear = bossOuterR + bossArcHalfLw + tileSize * 0.005;
  const baseClear = tileSize * CORRODE_TICK_SEAL_CLEAR_RADIUS_FACTOR;
  return bossClear > baseClear ? bossClear : baseClear;
}

function clampCorrodeTickArm(
  baseArm: number,
  distAlong: number,
  distPerp: number,
  halfLw: number,
  clearRadius: number,
): number {
  if (
    !Number.isFinite(baseArm) ||
    !Number.isFinite(distAlong) ||
    !Number.isFinite(distPerp) ||
    !Number.isFinite(halfLw) ||
    !Number.isFinite(clearRadius) ||
    baseArm <= 0
  ) {
    return 0;
  }
  const perp = distPerp - halfLw;
  if (clearRadius <= 0 || perp >= clearRadius) {
    return baseArm;
  }
  const safePerp = perp > 0 ? perp : 0;
  const clearSq = clearRadius * clearRadius;
  let minAlong = 0;
  if (Number.isFinite(clearSq)) {
    const radSq = clearSq - safePerp * safePerp;
    minAlong = radSq > 0 ? Math.sqrt(radSq) : 0;
  } else {
    const ratio = safePerp / clearRadius;
    const radTerm = 1 - ratio * ratio;
    minAlong = radTerm > 0 ? clearRadius * Math.sqrt(radTerm) : 0;
  }
  const maxArm = distAlong - halfLw - minAlong;
  if (!Number.isFinite(maxArm) || maxArm <= 0) {
    return 0;
  }
  return maxArm < baseArm ? maxArm : baseArm;
}

/**
 * Traces the four outer corner L-ticks/L-brackets of a single 4F corrode-tide `explored`, `calm`,
 * or `warning` tile onto `ctx`'s active path. When `edgeMask === 0` at `tileSize >= 16` with
 * standard in-bounds metrics (`inset >= halfLw`, clearance `>= 0.41 * tileSize`), emits exact
 * bit-identical `inset`/`tick` outer corner arms; on `tileSize < DOORWAY_THRESHOLD_MIN_TILE_SIZE`
 * or adversarial insets/widths/ticks, clamps `effInset = Math.max(inset, halfLw)` and arms via
 * `clampCorrodeTickArm` so square-capped strokes stay strictly inside `[tx, tx + tileSize]` x
 * `[ty, ty + tileSize]` and outside room seal bounds (`>= 0.41 * tileSize > 0.40 * tileSize`).
 * When `edgeMask !== 0` (`tileSize >= 16`), clamps both `effInset`/`effSillInset` and each
 * corner's horizontal and vertical arms independently across all 15 non-zero doorway bitmasks.
 */
export function traceCorrodeTideCornerTicks(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
  inset: number,
  tick: number,
  sillInset: number,
  halfLw: number,
  edgeMask: number,
  clearRadiusOverride?: number,
): boolean {
  if (
    ctx == null ||
    typeof ctx !== 'object' ||
    typeof ctx.moveTo !== 'function' ||
    typeof ctx.lineTo !== 'function' ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    !Number.isFinite(tileSize) ||
    !Number.isFinite(inset) ||
    !Number.isFinite(tick) ||
    !Number.isFinite(sillInset) ||
    !Number.isFinite(halfLw) ||
    !Number.isFinite(edgeMask) ||
    (clearRadiusOverride !== undefined &&
      (!Number.isFinite(clearRadiusOverride) || clearRadiusOverride < 0)) ||
    tileSize <= 0 ||
    inset < 0 ||
    sillInset < 0 ||
    tick <= 0 ||
    halfLw < 0
  ) {
    return false;
  }
  const xEnd = tx + tileSize;
  const yEnd = ty + tileSize;
  const halfTile = tileSize * 0.5;
  if (!Number.isFinite(xEnd) || !Number.isFinite(yEnd) || !Number.isFinite(halfTile)) {
    return false;
  }
  const baseClearRadius = tileSize * CORRODE_TICK_SEAL_CLEAR_RADIUS_FACTOR;
  const clearRadius =
    clearRadiusOverride === 0
      ? 0
      : clearRadiusOverride !== undefined && clearRadiusOverride > baseClearRadius
        ? clearRadiusOverride
        : baseClearRadius;
  const maskedEdges = edgeMask & 0x0f;
  const activeMask = tileSize >= DOORWAY_THRESHOLD_MIN_TILE_SIZE ? maskedEdges : 0;
  const effInset = inset >= halfLw ? inset : halfLw;
  if (activeMask === 0) {
    const x0 = tx + effInset;
    const y0 = ty + effInset;
    const x1 = xEnd - effInset;
    const y1 = yEnd - effInset;
    if (
      Number.isFinite(x0) &&
      Number.isFinite(y0) &&
      Number.isFinite(x1) &&
      Number.isFinite(y1) &&
      x1 > x0 &&
      y1 > y0
    ) {
      const span = x1 - x0;
      const spanY = y1 - y0;
      const dist = halfTile - effInset;
      if (!Number.isFinite(span) || !Number.isFinite(spanY) || !Number.isFinite(dist)) {
        return false;
      }
      const maxSpanTick = tick <= span ? tick : span;
      const arm = clampCorrodeTickArm(maxSpanTick, dist, dist, halfLw, clearRadius);
      if (
        arm > 0 &&
        Number.isFinite(x0 + arm) &&
        Number.isFinite(x1 - arm) &&
        Number.isFinite(y0 + arm) &&
        Number.isFinite(y1 - arm)
      ) {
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
        return true;
      }
    }
    return false;
  }
  const effSillInset = sillInset >= halfLw ? sillInset : halfLw;
  const insetW = (activeMask & DOORWAY_EDGE_WEST) !== 0 ? effSillInset : effInset;
  const insetN = (activeMask & DOORWAY_EDGE_NORTH) !== 0 ? effSillInset : effInset;
  const insetE = (activeMask & DOORWAY_EDGE_EAST) !== 0 ? effSillInset : effInset;
  const insetS = (activeMask & DOORWAY_EDGE_SOUTH) !== 0 ? effSillInset : effInset;
  const x0 = tx + insetW;
  const y0 = ty + insetN;
  const x1 = xEnd - insetE;
  const y1 = yEnd - insetS;
  if (
    Number.isFinite(x0) &&
    Number.isFinite(y0) &&
    Number.isFinite(x1) &&
    Number.isFinite(y1) &&
    x1 > x0 &&
    y1 > y0
  ) {
    const spanX = x1 - x0;
    const spanY = y1 - y0;
    if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) {
      return false;
    }
    const tickX = Math.min(tick, Math.max(0, spanX * 0.36));
    const tickY = Math.min(tick, Math.max(0, spanY * 0.36));
    const dxL = halfTile - insetW;
    const dxR = halfTile - insetE;
    const dyT = halfTile - insetN;
    const dyB = halfTile - insetS;

    const tlX = clampCorrodeTickArm(tickX, dxL, dyT, halfLw, clearRadius);
    const tlY = clampCorrodeTickArm(tickY, dyT, dxL, halfLw, clearRadius);
    const trX = clampCorrodeTickArm(tickX, dxR, dyT, halfLw, clearRadius);
    const trY = clampCorrodeTickArm(tickY, dyT, dxR, halfLw, clearRadius);
    const blX = clampCorrodeTickArm(tickX, dxL, dyB, halfLw, clearRadius);
    const blY = clampCorrodeTickArm(tickY, dyB, dxL, halfLw, clearRadius);
    const brX = clampCorrodeTickArm(tickX, dxR, dyB, halfLw, clearRadius);
    const brY = clampCorrodeTickArm(tickY, dyB, dxR, halfLw, clearRadius);

    const hasTlX = tlX > 0 && Number.isFinite(x0 + tlX);
    const hasTlY = tlY > 0 && Number.isFinite(y0 + tlY);
    const hasTrX = trX > 0 && Number.isFinite(x1 - trX);
    const hasTrY = trY > 0 && Number.isFinite(y0 + trY);
    const hasBlX = blX > 0 && Number.isFinite(x0 + blX);
    const hasBlY = blY > 0 && Number.isFinite(y1 - blY);
    const hasBrX = brX > 0 && Number.isFinite(x1 - brX);
    const hasBrY = brY > 0 && Number.isFinite(y1 - brY);

    let emitted = false;
    if (hasTlX && hasTlY) {
      ctx.moveTo(x0, y0 + tlY);
      ctx.lineTo(x0, y0);
      ctx.lineTo(x0 + tlX, y0);
      emitted = true;
    } else if (hasTlY) {
      ctx.moveTo(x0, y0 + tlY);
      ctx.lineTo(x0, y0);
      emitted = true;
    } else if (hasTlX) {
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + tlX, y0);
      emitted = true;
    }
    if (hasTrX && hasTrY) {
      ctx.moveTo(x1 - trX, y0);
      ctx.lineTo(x1, y0);
      ctx.lineTo(x1, y0 + trY);
      emitted = true;
    } else if (hasTrX) {
      ctx.moveTo(x1 - trX, y0);
      ctx.lineTo(x1, y0);
      emitted = true;
    } else if (hasTrY) {
      ctx.moveTo(x1, y0);
      ctx.lineTo(x1, y0 + trY);
      emitted = true;
    }
    if (hasBlX && hasBlY) {
      ctx.moveTo(x0, y1 - blY);
      ctx.lineTo(x0, y1);
      ctx.lineTo(x0 + blX, y1);
      emitted = true;
    } else if (hasBlY) {
      ctx.moveTo(x0, y1 - blY);
      ctx.lineTo(x0, y1);
      emitted = true;
    } else if (hasBlX) {
      ctx.moveTo(x0, y1);
      ctx.lineTo(x0 + blX, y1);
      emitted = true;
    }
    if (hasBrX && hasBrY) {
      ctx.moveTo(x1 - brX, y1);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1, y1 - brY);
      emitted = true;
    } else if (hasBrX) {
      ctx.moveTo(x1 - brX, y1);
      ctx.lineTo(x1, y1);
      emitted = true;
    } else if (hasBrY) {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1, y1 - brY);
      emitted = true;
    }
    return emitted;
  }
  return false;
}

function traceCorrodeSurgeHorizEdge(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  y: number,
  cx: number,
  cy: number,
  halfLw: number,
  clearRadius: number,
): boolean {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y) ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy)
  ) {
    return false;
  }
  const dy = Math.abs(y - cy);
  if (!Number.isFinite(dy)) {
    return false;
  }
  const perp = dy - halfLw;
  if (clearRadius <= 0 || perp >= clearRadius) {
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    return true;
  }
  const safePerp = perp > 0 ? perp : 0;
  const clearSq = clearRadius * clearRadius;
  let chordHalf = 0;
  if (Number.isFinite(clearSq)) {
    const radSq = clearSq - safePerp * safePerp;
    chordHalf = radSq > 0 ? Math.sqrt(radSq) : 0;
  } else {
    const ratio = safePerp / clearRadius;
    const radTerm = 1 - ratio * ratio;
    chordHalf = radTerm > 0 ? clearRadius * Math.sqrt(radTerm) : 0;
  }
  const gapHalf = chordHalf + halfLw;
  if (!Number.isFinite(gapHalf)) {
    return false;
  }
  let emitted = false;
  const leftLimit = cx - gapHalf;
  const leftEnd = x1 < leftLimit ? x1 : leftLimit;
  if (Number.isFinite(leftEnd) && leftEnd - x0 > 1e-6) {
    ctx.moveTo(x0, y);
    ctx.lineTo(leftEnd, y);
    emitted = true;
  }
  const rightLimit = cx + gapHalf;
  const rightStart = x0 > rightLimit ? x0 : rightLimit;
  if (Number.isFinite(rightStart) && x1 - rightStart > 1e-6) {
    ctx.moveTo(rightStart, y);
    ctx.lineTo(x1, y);
    emitted = true;
  }
  return emitted;
}

function traceCorrodeSurgeVertEdge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y0: number,
  y1: number,
  cx: number,
  cy: number,
  halfLw: number,
  clearRadius: number,
): boolean {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy)
  ) {
    return false;
  }
  const dx = Math.abs(x - cx);
  if (!Number.isFinite(dx)) {
    return false;
  }
  const perp = dx - halfLw;
  if (clearRadius <= 0 || perp >= clearRadius) {
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y1);
    return true;
  }
  const safePerp = perp > 0 ? perp : 0;
  const clearSq = clearRadius * clearRadius;
  let chordHalf = 0;
  if (Number.isFinite(clearSq)) {
    const radSq = clearSq - safePerp * safePerp;
    chordHalf = radSq > 0 ? Math.sqrt(radSq) : 0;
  } else {
    const ratio = safePerp / clearRadius;
    const radTerm = 1 - ratio * ratio;
    chordHalf = radTerm > 0 ? clearRadius * Math.sqrt(radTerm) : 0;
  }
  const gapHalf = chordHalf + halfLw;
  if (!Number.isFinite(gapHalf)) {
    return false;
  }
  let emitted = false;
  const topLimit = cy - gapHalf;
  const topEnd = y1 < topLimit ? y1 : topLimit;
  if (Number.isFinite(topEnd) && topEnd - y0 > 1e-6) {
    ctx.moveTo(x, y0);
    ctx.lineTo(x, topEnd);
    emitted = true;
  }
  const bottomLimit = cy + gapHalf;
  const bottomStart = y0 > bottomLimit ? y0 : bottomLimit;
  if (Number.isFinite(bottomStart) && y1 - bottomStart > 1e-6) {
    ctx.moveTo(x, bottomStart);
    ctx.lineTo(x, y1);
    emitted = true;
  }
  return emitted;
}

/**
 * Traces the 4F corrode-tide `'surge'` Layer 2 luminous rim of a single flooded visible tile onto
 * `ctx`'s active path.
 * - When `edgeMask === 0` (or `tileSize < DOORWAY_THRESHOLD_MIN_TILE_SIZE`), emits a closed solid
 *   `ctx.rect(...)` that is 100% bit-identical to `rimInset` at `tileSize >= 20`, while clamping
 *   `effInset` at `tileSize < 20` so painted inner edges stay strictly outside `0.40 * tileSize`.
 * - When `edgeMask !== 0` (`tileSize >= DOORWAY_THRESHOLD_MIN_TILE_SIZE`), traces each side of the
 *   sill-inset rim rectangle: sides clearing `CORRODE_TICK_SEAL_CLEAR_RADIUS_FACTOR * tileSize`
 *   emit full unbroken solid edges, while any intruding side splits into outer segments outside the
 *   clearance circle so 0 painted pixels enter `< 0.40 * tileSize` and all doorway sills stay clear.
 */
function traceRectOrFallbackEdges(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): boolean {
  const x1 = x + w;
  const y1 = y + h;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1)
  ) {
    return false;
  }
  if (typeof ctx.rect === 'function') {
    ctx.rect(x, y, w, h);
    return true;
  }
  if (typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
    ctx.moveTo(x, y);
    ctx.lineTo(x1, y);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x, y1);
    ctx.lineTo(x, y);
    return true;
  }
  return false;
}

/**
 * Corner wedge width fraction (`0.075 * tileSize < 0.08 * tileSize` sill inset) used by
 * `traceCorrodeTideCornerFallbackWedges` so filled corner anchors stay strictly inside the
 * four vacant `[0, 0.08 * tileSize]^2` pockets outside every 4F doorway sill and well beyond
 * `bossClearRadius` (`>= 0.601 * tileSize >> 0.444 * tileSize`) with zero stroke half-width inflation.
 */
const CORRODE_CORNER_FALLBACK_WEDGE_FACTOR = 0.075;

/**
 * Traces four zero-allocation filled corner anchor wedges strictly inside `[0, 0.075 * tileSize]^2`
 * at the four vacant pockets outside all 4F doorway threshold sills (`u in [0.08, 0.92] * tileSize`).
 * Used as a crisp fallback when a marked doorway tile (`edgeMask === 15` for explored/calm/warning
 * or any `edgeMask !== 0` for surge) clips its inset strokes to 0 segments at `tileSize = 16..27px`.
 */
export function traceCorrodeTideCornerFallbackWedges(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
): boolean {
  if (
    ctx == null ||
    typeof ctx !== 'object' ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0
  ) {
    return false;
  }
  const xEnd = tx + tileSize;
  const yEnd = ty + tileSize;
  const w = tileSize * CORRODE_CORNER_FALLBACK_WEDGE_FACTOR;
  const xLeftEnd = tx + w;
  const yTopEnd = ty + w;
  const xRight = xEnd - w;
  const yBot = yEnd - w;
  if (
    !Number.isFinite(xEnd) ||
    !Number.isFinite(yEnd) ||
    !Number.isFinite(w) ||
    w <= 0 ||
    !Number.isFinite(xLeftEnd) ||
    !Number.isFinite(yTopEnd) ||
    !Number.isFinite(xRight) ||
    !Number.isFinite(yBot)
  ) {
    return false;
  }
  if (typeof ctx.rect === 'function') {
    ctx.rect(tx, ty, w, w);
    ctx.rect(xRight, ty, w, w);
    ctx.rect(tx, yBot, w, w);
    ctx.rect(xRight, yBot, w, w);
    return true;
  }
  if (typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
    const canClose = typeof ctx.closePath === 'function';
    ctx.moveTo(tx, ty);
    ctx.lineTo(xLeftEnd, ty);
    ctx.lineTo(xLeftEnd, yTopEnd);
    ctx.lineTo(tx, yTopEnd);
    if (canClose) ctx.closePath();

    ctx.moveTo(xRight, ty);
    ctx.lineTo(xEnd, ty);
    ctx.lineTo(xEnd, yTopEnd);
    ctx.lineTo(xRight, yTopEnd);
    if (canClose) ctx.closePath();

    ctx.moveTo(tx, yBot);
    ctx.lineTo(xLeftEnd, yBot);
    ctx.lineTo(xLeftEnd, yEnd);
    ctx.lineTo(tx, yEnd);
    if (canClose) ctx.closePath();

    ctx.moveTo(xRight, yBot);
    ctx.lineTo(xEnd, yBot);
    ctx.lineTo(xEnd, yEnd);
    ctx.lineTo(xRight, yEnd);
    if (canClose) ctx.closePath();
    return true;
  }
  return false;
}

const CORRODE_CONCAVE_CORNER_NW = 1;
const CORRODE_CONCAVE_CORNER_NE = 2;
const CORRODE_CONCAVE_CORNER_SW = 4;
const CORRODE_CONCAVE_CORNER_SE = 8;

function lookupVisibleFloodedNeighbor(
  nx: number,
  ny: number,
  mask: readonly boolean[],
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
): DungeonRenderCell | undefined {
  if (nx < 0 || nx >= gridWidth || ny < 0 || ny >= gridHeight) {
    return undefined;
  }
  if (!readSafeFloodedMaskEntry(mask, ny * gridWidth + nx)) {
    return undefined;
  }
  try {
    const neighbor = lookupNeighborCell(gridCells, gridWidth, gridHeight, cellLookup, nx, ny);
    return neighbor !== undefined &&
      neighbor !== null &&
      typeof neighbor === 'object' &&
      neighbor.walkable === true &&
      neighbor.fog === 'visible'
      ? neighbor
      : undefined;
  } catch {
    return undefined;
  }
}

function resolveConnectedVisibleFloodedMask(
  cell: DungeonRenderCell,
  mask: readonly boolean[],
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  cellEdgeMask: number,
  tileSize: number,
): number {
  const hasSills = Number.isFinite(tileSize) && tileSize >= DOORWAY_THRESHOLD_MIN_TILE_SIZE;
  const eastCell =
    hasSills && (cellEdgeMask & DOORWAY_EDGE_EAST) !== 0
      ? undefined
      : lookupVisibleFloodedNeighbor(
          cell.x + 1,
          cell.y,
          mask,
          gridCells,
          gridWidth,
          gridHeight,
          cellLookup,
        );
  const hasEast =
    eastCell !== undefined &&
    (!hasSills ||
      (resolveCellDoorwayThresholdEdges(
        eastCell,
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        tileSize,
      ) &
        DOORWAY_EDGE_WEST) ===
        0);
  const westCell =
    hasSills && (cellEdgeMask & DOORWAY_EDGE_WEST) !== 0
      ? undefined
      : lookupVisibleFloodedNeighbor(
          cell.x - 1,
          cell.y,
          mask,
          gridCells,
          gridWidth,
          gridHeight,
          cellLookup,
        );
  const hasWest =
    westCell !== undefined &&
    (!hasSills ||
      (resolveCellDoorwayThresholdEdges(
        westCell,
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        tileSize,
      ) &
        DOORWAY_EDGE_EAST) ===
        0);
  const northCell =
    hasSills && (cellEdgeMask & DOORWAY_EDGE_NORTH) !== 0
      ? undefined
      : lookupVisibleFloodedNeighbor(
          cell.x,
          cell.y - 1,
          mask,
          gridCells,
          gridWidth,
          gridHeight,
          cellLookup,
        );
  const hasNorth =
    northCell !== undefined &&
    (!hasSills ||
      (resolveCellDoorwayThresholdEdges(
        northCell,
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        tileSize,
      ) &
        DOORWAY_EDGE_SOUTH) ===
        0);
  const southCell =
    hasSills && (cellEdgeMask & DOORWAY_EDGE_SOUTH) !== 0
      ? undefined
      : lookupVisibleFloodedNeighbor(
          cell.x,
          cell.y + 1,
          mask,
          gridCells,
          gridWidth,
          gridHeight,
          cellLookup,
        );
  const hasSouth =
    southCell !== undefined &&
    (!hasSills ||
      (resolveCellDoorwayThresholdEdges(
        southCell,
        gridCells,
        gridWidth,
        gridHeight,
        cellLookup,
        tileSize,
      ) &
        DOORWAY_EDGE_NORTH) ===
        0);
  let packed = 0;
  if (hasEast) {
    packed |= DOORWAY_EDGE_EAST;
  }
  if (hasWest) {
    packed |= DOORWAY_EDGE_WEST;
  }
  if (hasNorth) {
    packed |= DOORWAY_EDGE_NORTH;
  }
  if (hasSouth) {
    packed |= DOORWAY_EDGE_SOUTH;
  }
  if (
    hasWest &&
    hasNorth &&
    lookupVisibleFloodedNeighbor(
      cell.x - 1,
      cell.y - 1,
      mask,
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
    ) === undefined
  ) {
    packed |= CORRODE_CONCAVE_CORNER_NW << 4;
  }
  if (
    hasEast &&
    hasNorth &&
    lookupVisibleFloodedNeighbor(
      cell.x + 1,
      cell.y - 1,
      mask,
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
    ) === undefined
  ) {
    packed |= CORRODE_CONCAVE_CORNER_NE << 4;
  }
  if (
    hasWest &&
    hasSouth &&
    lookupVisibleFloodedNeighbor(
      cell.x - 1,
      cell.y + 1,
      mask,
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
    ) === undefined
  ) {
    packed |= CORRODE_CONCAVE_CORNER_SW << 4;
  }
  if (
    hasEast &&
    hasSouth &&
    lookupVisibleFloodedNeighbor(
      cell.x + 1,
      cell.y + 1,
      mask,
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
    ) === undefined
  ) {
    packed |= CORRODE_CONCAVE_CORNER_SE << 4;
  }
  return packed;
}

export function traceCorrodeTideSurgeRim(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
  rimInset: number,
  rimSillInset: number,
  halfLw: number,
  edgeMask: number,
  clearRadiusOverride?: number,
  connectedFloodMask: number = 0,
  concaveCornerMask: number = 0,
): boolean {
  if (
    ctx == null ||
    typeof ctx !== 'object' ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    !Number.isFinite(tileSize) ||
    !Number.isFinite(rimInset) ||
    !Number.isFinite(rimSillInset) ||
    !Number.isFinite(halfLw) ||
    !Number.isFinite(edgeMask) ||
    !Number.isFinite(connectedFloodMask) ||
    !Number.isFinite(concaveCornerMask) ||
    (clearRadiusOverride !== undefined &&
      (!Number.isFinite(clearRadiusOverride) || clearRadiusOverride < 0)) ||
    tileSize <= 0 ||
    rimInset < 0 ||
    rimSillInset < 0 ||
    halfLw < 0
  ) {
    return false;
  }
  const xEnd = tx + tileSize;
  const yEnd = ty + tileSize;
  const halfTile = tileSize * 0.5;
  const cx = tx + halfTile;
  const cy = ty + halfTile;
  if (
    !Number.isFinite(xEnd) ||
    !Number.isFinite(yEnd) ||
    !Number.isFinite(halfTile) ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy)
  ) {
    return false;
  }
  const hasLineOps =
    typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function';
  const baseClearRadius = tileSize * CORRODE_TICK_SEAL_CLEAR_RADIUS_FACTOR;
  const clearRadius =
    clearRadiusOverride === 0
      ? 0
      : clearRadiusOverride !== undefined && clearRadiusOverride > baseClearRadius
        ? clearRadiusOverride
        : baseClearRadius;
  const baseSmallClear = tileSize * SURGE_RIM_SMALL_TILE_CLEAR_RADIUS_FACTOR;
  const minClearDist =
    clearRadiusOverride === 0
      ? 0
      : clearRadiusOverride !== undefined && clearRadiusOverride > baseSmallClear
        ? clearRadiusOverride
        : baseSmallClear;
  const maskedEdges = edgeMask & 0x0f;
  const activeMask = tileSize >= DOORWAY_THRESHOLD_MIN_TILE_SIZE ? maskedEdges : 0;
  const connectedMask = connectedFloodMask & 0x0f;
  const concaveMask = concaveCornerMask & 0x0f;
  if (connectedMask !== 0) {
    const extW =
      (connectedMask & DOORWAY_EDGE_WEST) !== 0 && (activeMask & DOORWAY_EDGE_WEST) === 0;
    const extE =
      (connectedMask & DOORWAY_EDGE_EAST) !== 0 && (activeMask & DOORWAY_EDGE_EAST) === 0;
    const extN =
      (connectedMask & DOORWAY_EDGE_NORTH) !== 0 && (activeMask & DOORWAY_EDGE_NORTH) === 0;
    const extS =
      (connectedMask & DOORWAY_EDGE_SOUTH) !== 0 && (activeMask & DOORWAY_EDGE_SOUTH) === 0;
    if (!hasLineOps || (extW && extE && extN && extS && concaveMask === 0)) {
      return false;
    }
    if (activeMask === 0 && rimInset >= halfTile) {
      return false;
    }
    const baseInset = rimInset >= halfLw ? rimInset : halfLw;
    let edgeClearRadius = clearRadius;
    if (
      activeMask === 0 &&
      rimInset >= halfLw &&
      halfTile - rimInset - halfLw >= minClearDist - 1e-9
    ) {
      edgeClearRadius = 0;
    }
    const sillInset = rimSillInset >= halfLw ? rimSillInset : halfLw;
    const insetW = (activeMask & DOORWAY_EDGE_WEST) !== 0 ? sillInset : baseInset;
    const insetN = (activeMask & DOORWAY_EDGE_NORTH) !== 0 ? sillInset : baseInset;
    const insetE = (activeMask & DOORWAY_EDGE_EAST) !== 0 ? sillInset : baseInset;
    const insetS = (activeMask & DOORWAY_EDGE_SOUTH) !== 0 ? sillInset : baseInset;
    const rx0 = tx + insetW;
    const ry0 = ty + insetN;
    const rx1 = xEnd - insetE;
    const ry1 = yEnd - insetS;
    const boundW = tx + halfLw;
    const boundE = xEnd - halfLw;
    const boundN = ty + halfLw;
    const boundS = yEnd - halfLw;
    if (
      Number.isFinite(rx0) &&
      Number.isFinite(ry0) &&
      Number.isFinite(rx1) &&
      Number.isFinite(ry1) &&
      Number.isFinite(boundW) &&
      Number.isFinite(boundE) &&
      Number.isFinite(boundN) &&
      Number.isFinite(boundS) &&
      rx1 > rx0 &&
      ry1 > ry0
    ) {
      // Clamp square-capped connected endpoints to halfLw inside the tile boundary so painted
      // pixels butt flush at [tx, tx+tileSize] x [ty, ty+tileSize] with 0px gap and 0px bleed.
      const hx0 = extW ? boundW : rx0;
      const hx1 = extE ? boundE : rx1;
      const vy0 = extN ? boundN : ry0;
      const vy1 = extS ? boundS : ry1;
      let emitted = false;
      if (
        !extN &&
        hx1 > hx0 &&
        traceCorrodeSurgeHorizEdge(ctx, hx0, hx1, ry0, cx, cy, halfLw, edgeClearRadius)
      ) {
        emitted = true;
      }
      if (
        !extS &&
        hx1 > hx0 &&
        traceCorrodeSurgeHorizEdge(ctx, hx0, hx1, ry1, cx, cy, halfLw, edgeClearRadius)
      ) {
        emitted = true;
      }
      if (
        !extW &&
        vy1 > vy0 &&
        traceCorrodeSurgeVertEdge(ctx, rx0, vy0, vy1, cx, cy, halfLw, edgeClearRadius)
      ) {
        emitted = true;
      }
      if (
        !extE &&
        vy1 > vy0 &&
        traceCorrodeSurgeVertEdge(ctx, rx1, vy0, vy1, cx, cy, halfLw, edgeClearRadius)
      ) {
        emitted = true;
      }
      if (concaveMask !== 0) {
        if ((concaveMask & CORRODE_CONCAVE_CORNER_NW) !== 0 && extW && extN) {
          if (
            rx0 > boundW &&
            traceCorrodeSurgeHorizEdge(ctx, boundW, rx0, ry0, cx, cy, halfLw, edgeClearRadius)
          ) {
            emitted = true;
          }
          if (
            ry0 > boundN &&
            traceCorrodeSurgeVertEdge(ctx, rx0, boundN, ry0, cx, cy, halfLw, edgeClearRadius)
          ) {
            emitted = true;
          }
        }
        if ((concaveMask & CORRODE_CONCAVE_CORNER_NE) !== 0 && extE && extN) {
          if (
            boundE > rx1 &&
            traceCorrodeSurgeHorizEdge(ctx, rx1, boundE, ry0, cx, cy, halfLw, edgeClearRadius)
          ) {
            emitted = true;
          }
          if (
            ry0 > boundN &&
            traceCorrodeSurgeVertEdge(ctx, rx1, boundN, ry0, cx, cy, halfLw, edgeClearRadius)
          ) {
            emitted = true;
          }
        }
        if ((concaveMask & CORRODE_CONCAVE_CORNER_SW) !== 0 && extW && extS) {
          if (
            rx0 > boundW &&
            traceCorrodeSurgeHorizEdge(ctx, boundW, rx0, ry1, cx, cy, halfLw, edgeClearRadius)
          ) {
            emitted = true;
          }
          if (
            boundS > ry1 &&
            traceCorrodeSurgeVertEdge(ctx, rx0, ry1, boundS, cx, cy, halfLw, edgeClearRadius)
          ) {
            emitted = true;
          }
        }
        if ((concaveMask & CORRODE_CONCAVE_CORNER_SE) !== 0 && extE && extS) {
          if (
            boundE > rx1 &&
            traceCorrodeSurgeHorizEdge(ctx, rx1, boundE, ry1, cx, cy, halfLw, edgeClearRadius)
          ) {
            emitted = true;
          }
          if (
            boundS > ry1 &&
            traceCorrodeSurgeVertEdge(ctx, rx1, ry1, boundS, cx, cy, halfLw, edgeClearRadius)
          ) {
            emitted = true;
          }
        }
      }
      return emitted;
    }
    return false;
  }
  if (activeMask === 0) {
    if (rimInset >= halfTile) {
      return false;
    }
    if (
      tileSize >= 20 &&
      rimInset >= halfLw &&
      halfTile - rimInset - halfLw >= minClearDist - 1e-9
    ) {
      const rimSize = tileSize - rimInset * 2;
      if (Number.isFinite(rimSize) && rimSize > 0) {
        return traceRectOrFallbackEdges(ctx, tx + rimInset, ty + rimInset, rimSize, rimSize);
      }
      return false;
    }
    const effInset =
      tileSize < 20
        ? Math.min(rimInset, halfTile - minClearDist - halfLw)
        : rimInset;
    if (
      Number.isFinite(effInset) &&
      effInset >= halfLw &&
      halfTile - effInset - halfLw >= minClearDist - 1e-9
    ) {
      const rimSize = tileSize - effInset * 2;
      if (Number.isFinite(rimSize) && rimSize > 0) {
        return traceRectOrFallbackEdges(ctx, tx + effInset, ty + effInset, rimSize, rimSize);
      }
      return false;
    }
    if (!hasLineOps) {
      return false;
    }
    const safeInset = rimInset >= halfLw ? rimInset : halfLw;
    const sRx0 = tx + safeInset;
    const sRy0 = ty + safeInset;
    const sRx1 = xEnd - safeInset;
    const sRy1 = yEnd - safeInset;
    if (
      Number.isFinite(sRx0) &&
      Number.isFinite(sRy0) &&
      Number.isFinite(sRx1) &&
      Number.isFinite(sRy1) &&
      sRx1 > sRx0 &&
      sRy1 > sRy0
    ) {
      let emitted = false;
      if (traceCorrodeSurgeHorizEdge(ctx, sRx0, sRx1, sRy0, cx, cy, halfLw, clearRadius)) emitted = true;
      if (traceCorrodeSurgeHorizEdge(ctx, sRx0, sRx1, sRy1, cx, cy, halfLw, clearRadius)) emitted = true;
      if (traceCorrodeSurgeVertEdge(ctx, sRx0, sRy0, sRy1, cx, cy, halfLw, clearRadius)) emitted = true;
      if (traceCorrodeSurgeVertEdge(ctx, sRx1, sRy0, sRy1, cx, cy, halfLw, clearRadius)) emitted = true;
      return emitted;
    }
    return false;
  }
  if (!hasLineOps) {
    return false;
  }
  const baseInset = rimInset >= halfLw ? rimInset : halfLw;
  const sillInset = rimSillInset >= halfLw ? rimSillInset : halfLw;
  const insetW = (activeMask & DOORWAY_EDGE_WEST) !== 0 ? sillInset : baseInset;
  const insetN = (activeMask & DOORWAY_EDGE_NORTH) !== 0 ? sillInset : baseInset;
  const insetE = (activeMask & DOORWAY_EDGE_EAST) !== 0 ? sillInset : baseInset;
  const insetS = (activeMask & DOORWAY_EDGE_SOUTH) !== 0 ? sillInset : baseInset;
  const rx0 = tx + insetW;
  const ry0 = ty + insetN;
  const rx1 = xEnd - insetE;
  const ry1 = yEnd - insetS;
  if (
    Number.isFinite(rx0) &&
    Number.isFinite(ry0) &&
    Number.isFinite(rx1) &&
    Number.isFinite(ry1) &&
    rx1 > rx0 &&
    ry1 > ry0
  ) {
    let emitted = false;
    if (traceCorrodeSurgeHorizEdge(ctx, rx0, rx1, ry0, cx, cy, halfLw, clearRadius)) emitted = true;
    if (traceCorrodeSurgeHorizEdge(ctx, rx0, rx1, ry1, cx, cy, halfLw, clearRadius)) emitted = true;
    if (traceCorrodeSurgeVertEdge(ctx, rx0, ry0, ry1, cx, cy, halfLw, clearRadius)) emitted = true;
    if (traceCorrodeSurgeVertEdge(ctx, rx1, ry0, ry1, cx, cy, halfLw, clearRadius)) emitted = true;
    return emitted;
  }
  return false;
}

export function drawCorrodeTideOverlay(
  ctx: CanvasRenderingContext2D,
  corrodeTide: CorrodeTideRenderState,
  gridWidth: number,
  gridHeight: number,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null = null,
  cellLookup: ReadonlyMap<string, DungeonRenderCell> | null = null,
  allCells: readonly DungeonRenderCell[] | null = null,
): void {
  if (!hasBasicCanvasCtx(ctx)) {
    return;
  }
  try {
    drawCorrodeTideOverlayInternal(
      ctx,
      corrodeTide,
      gridWidth,
      gridHeight,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      gridCells ?? null,
      sanitizePublicCellLookup(cellLookup),
      allCells,
      null,
    );
  } finally {
    SCRATCH_FLOODED_VISIBLE_CELLS.length = 0;
    SCRATCH_FLOODED_EXPLORED_CELLS.length = 0;
    SCRATCH_FLOODED_DOORWAY_MASKS.length = 0;
    SCRATCH_FLOODED_CONNECTED_MASKS.length = 0;
    SCRATCH_FLOODED_EXPLORED_DOORWAY_MASKS.length = 0;
    SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
    SCRATCH_CORRODE_CELL_LOOKUP.clear();
    SCRATCH_STANDALONE_TIDE_CELLS.clear();
  }
}

function drawCorrodeTideOverlayInternal(
  ctx: CanvasRenderingContext2D,
  corrodeTide: CorrodeTideRenderState | null,
  gridWidth: number,
  gridHeight: number,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  cellLookup: AnyCellLookup | null,
  allCells: readonly DungeonRenderCell[] | null,
  exploredWalkableCells: readonly DungeonRenderCell[] | null,
  preResolvedPhase: CorrodeTidePhase | null = null,
  preResolvedMask: readonly boolean[] | null = null,
): void {
  if (!hasBasicCanvasCtx(ctx)) {
    return;
  }
  SCRATCH_FLOODED_VISIBLE_CELLS.length = 0;
  SCRATCH_FLOODED_EXPLORED_CELLS.length = 0;
  SCRATCH_FLOODED_DOORWAY_MASKS.length = 0;
  SCRATCH_FLOODED_CONNECTED_MASKS.length = 0;
  SCRATCH_FLOODED_EXPLORED_DOORWAY_MASKS.length = 0;
  SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
  SCRATCH_STANDALONE_TIDE_CELLS.clear();
  if (
    ctx === null ||
    ctx === undefined ||
    typeof ctx !== 'object' ||
    typeof ctx.save !== 'function' ||
    typeof ctx.restore !== 'function' ||
    typeof ctx.beginPath !== 'function' ||
    typeof ctx.moveTo !== 'function' ||
    typeof ctx.lineTo !== 'function' ||
    typeof ctx.stroke !== 'function' ||
    typeof ctx.fill !== 'function'
  ) {
    return;
  }
  let phase: unknown;
  let mask: unknown;
  if (preResolvedPhase !== null && preResolvedMask !== null) {
    phase = preResolvedPhase;
    mask = preResolvedMask;
  } else {
    if (corrodeTide === null || corrodeTide === undefined || typeof corrodeTide !== 'object') {
      return;
    }
    try {
      phase = corrodeTide.phase;
      mask = corrodeTide.floodedMask;
    } catch {
      return;
    }
  }
  if (phase !== 'calm' && phase !== 'warning' && phase !== 'surge') {
    return;
  }
  const visLen = readSafeCellListLength(visibleWalkableCells);
  const expLen = readSafeCellListLength(exploredWalkableCells);
  const totalCells =
    Number.isSafeInteger(gridWidth) &&
    Number.isSafeInteger(gridHeight) &&
    gridWidth > 0 &&
    gridHeight > 0
      ? gridWidth * gridHeight
      : 0;
  if (theme === null || theme === undefined || typeof theme !== 'object') {
    return;
  }
  let accentMid = '';
  let accentBright = '';
  try {
    const palette = theme.palette;
    if (palette === null || palette === undefined || typeof palette !== 'object') {
      return;
    }
    const rawAccentMid: unknown = palette.accentMid;
    const rawAccentBright: unknown = palette.accentBright;
    if (
      typeof rawAccentMid !== 'string' ||
      rawAccentMid.length === 0 ||
      typeof rawAccentBright !== 'string' ||
      rawAccentBright.length === 0
    ) {
      return;
    }
    accentMid = rawAccentMid;
    accentBright = rawAccentBright;
  } catch {
    return;
  }
  if (
    !Number.isSafeInteger(totalCells) ||
    totalCells <= 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    (visLen === 0 && expLen === 0)
  ) {
    return;
  }
  let validMask: readonly boolean[] | null = null;
  if (preResolvedPhase !== null && preResolvedMask !== null) {
    validMask = preResolvedMask;
  } else if (mask !== undefined && mask !== null && typeof mask === 'object') {
    try {
      const mLen: unknown = (mask as { readonly length?: unknown }).length;
      if (typeof mLen === 'number' && Number.isSafeInteger(mLen) && mLen >= totalCells) {
        validMask = mask as readonly boolean[];
      }
    } catch {
      return;
    }
  }
  if (validMask === null) {
    return;
  }
  const safeMask = validMask;

  const safeGridCells = hasSafeGridCells(gridCells, gridWidth, gridHeight) ? gridCells : null;
  let effectiveLookup: AnyCellLookup | null = cellLookup;
  let populatedScratchLookup = false;
  const allCellsLen =
    safeGridCells === null && effectiveLookup === null ? readSafeCellListLength(allCells) : 0;
  if (allCellsLen > 0 && allCells !== null && allCells !== undefined) {
    SCRATCH_CORRODE_CELL_LOOKUP.clear();
    for (let i = 0; i < allCellsLen; i += 1) {
      try {
        const c = allCells[i];
        if (c !== undefined && c !== null && typeof c === 'object') {
          const cx = c.x;
          const cy = c.y;
          if (Number.isFinite(cx) && Number.isFinite(cy)) {
            SCRATCH_CORRODE_CELL_LOOKUP.set(packCellCoord(cx, cy), c);
          }
        }
      } catch {
        continue;
      }
    }
    effectiveLookup = SCRATCH_CORRODE_CELL_LOOKUP_VIEW;
    populatedScratchLookup = true;
  }

  try {
    if (exploredWalkableCells === null) {
      // Standalone call: deduplicate coordinates last-wins so [visible, hidden] or [explored, hidden]
      // never leak hidden tiles and duplicate explored/visible entries never double-paint.
      if (visLen > 0) {
        for (let i = 0; i < visLen; i += 1) {
          try {
            const cell = visibleWalkableCells[i];
            if (cell !== undefined && cell !== null && typeof cell === 'object') {
              const cx = cell.x;
              const cy = cell.y;
              if (
                Number.isInteger(cx) &&
                Number.isInteger(cy) &&
                cx >= 0 &&
                cx < gridWidth &&
                cy >= 0 &&
                cy < gridHeight
              ) {
                SCRATCH_STANDALONE_TIDE_CELLS.set(packCellCoord(cx, cy), cell);
              }
            }
          } catch {
            continue;
          }
        }
        if (safeGridCells === null && effectiveLookup === null) {
          effectiveLookup = SCRATCH_STANDALONE_TIDE_CELLS_VIEW;
        }
        for (const cell of SCRATCH_STANDALONE_TIDE_CELLS.values()) {
          let walkable = false;
          let fog: unknown;
          let cx = -1;
          let cy = -1;
          try {
            walkable = Boolean(cell.walkable);
            fog = cell.fog;
            cx = cell.x;
            cy = cell.y;
          } catch {
            continue;
          }
          if (
            walkable &&
            Number.isInteger(cx) &&
            Number.isInteger(cy) &&
            cx >= 0 &&
            cx < gridWidth &&
            cy >= 0 &&
            cy < gridHeight &&
            readSafeFloodedMaskEntry(safeMask, cy * gridWidth + cx)
          ) {
            const tx = originX + cx * tileSize;
            const ty = originY + cy * tileSize;
            if (
              !Number.isFinite(tx) ||
              !Number.isFinite(ty) ||
              !Number.isFinite(tx + tileSize) ||
              !Number.isFinite(ty + tileSize)
            ) {
              continue;
            }
            if (fog === 'visible') {
              const cellEdgeMask = resolveCellDoorwayThresholdEdges(
                cell,
                safeGridCells,
                gridWidth,
                gridHeight,
                effectiveLookup,
                tileSize,
              );
              SCRATCH_FLOODED_VISIBLE_CELLS.push(cell);
              SCRATCH_FLOODED_DOORWAY_MASKS.push(cellEdgeMask);
              if (phase === 'surge') {
                SCRATCH_FLOODED_CONNECTED_MASKS.push(
                  resolveConnectedVisibleFloodedMask(
                    cell,
                    safeMask,
                    safeGridCells,
                    gridWidth,
                    gridHeight,
                    effectiveLookup,
                    cellEdgeMask,
                    tileSize,
                  ),
                );
              }
            } else if (fog === 'explored') {
              SCRATCH_FLOODED_EXPLORED_CELLS.push(cell);
              SCRATCH_FLOODED_EXPLORED_DOORWAY_MASKS.push(
                resolveCellDoorwayThresholdEdges(
                  cell,
                  safeGridCells,
                  gridWidth,
                  gridHeight,
                  effectiveLookup,
                  tileSize,
                ),
              );
            }
          }
        }
      }
    } else {
      if (visLen > 0) {
        for (let i = 0; i < visLen; i += 1) {
          let cell: DungeonRenderCell | undefined;
          let walkable = false;
          let fog: unknown;
          let cx = -1;
          let cy = -1;
          try {
            const raw = visibleWalkableCells[i];
            if (raw === undefined || raw === null || typeof raw !== 'object') {
              continue;
            }
            cell = raw;
            walkable = Boolean(raw.walkable);
            fog = raw.fog;
            cx = raw.x;
            cy = raw.y;
          } catch {
            continue;
          }
          if (
            cell !== undefined &&
            walkable &&
            fog === 'visible' &&
            Number.isInteger(cx) &&
            Number.isInteger(cy) &&
            cx >= 0 &&
            cx < gridWidth &&
            cy >= 0 &&
            cy < gridHeight &&
            readSafeFloodedMaskEntry(safeMask, cy * gridWidth + cx)
          ) {
            const tx = originX + cx * tileSize;
            const ty = originY + cy * tileSize;
            if (
              !Number.isFinite(tx) ||
              !Number.isFinite(ty) ||
              !Number.isFinite(tx + tileSize) ||
              !Number.isFinite(ty + tileSize)
            ) {
              continue;
            }
            const cellEdgeMask = resolveCellDoorwayThresholdEdges(
              cell,
              safeGridCells,
              gridWidth,
              gridHeight,
              effectiveLookup,
              tileSize,
            );
            SCRATCH_FLOODED_VISIBLE_CELLS.push(cell);
            SCRATCH_FLOODED_DOORWAY_MASKS.push(cellEdgeMask);
            if (phase === 'surge') {
              SCRATCH_FLOODED_CONNECTED_MASKS.push(
                resolveConnectedVisibleFloodedMask(
                  cell,
                  safeMask,
                  safeGridCells,
                  gridWidth,
                  gridHeight,
                  effectiveLookup,
                  cellEdgeMask,
                  tileSize,
                ),
              );
            }
          }
        }
      }
      if (expLen > 0 && exploredWalkableCells !== null) {
        for (let i = 0; i < expLen; i += 1) {
          let cell: DungeonRenderCell | undefined;
          let walkable = false;
          let fog: unknown;
          let cx = -1;
          let cy = -1;
          try {
            const raw = exploredWalkableCells[i];
            if (raw === undefined || raw === null || typeof raw !== 'object') {
              continue;
            }
            cell = raw;
            walkable = Boolean(raw.walkable);
            fog = raw.fog;
            cx = raw.x;
            cy = raw.y;
          } catch {
            continue;
          }
          if (
            cell !== undefined &&
            walkable &&
            fog === 'explored' &&
            Number.isInteger(cx) &&
            Number.isInteger(cy) &&
            cx >= 0 &&
            cx < gridWidth &&
            cy >= 0 &&
            cy < gridHeight &&
            readSafeFloodedMaskEntry(safeMask, cy * gridWidth + cx)
          ) {
            const tx = originX + cx * tileSize;
            const ty = originY + cy * tileSize;
            if (
              !Number.isFinite(tx) ||
              !Number.isFinite(ty) ||
              !Number.isFinite(tx + tileSize) ||
              !Number.isFinite(ty + tileSize)
            ) {
              continue;
            }
            SCRATCH_FLOODED_EXPLORED_CELLS.push(cell);
            SCRATCH_FLOODED_EXPLORED_DOORWAY_MASKS.push(
              resolveCellDoorwayThresholdEdges(
                cell,
                safeGridCells,
                gridWidth,
                gridHeight,
                effectiveLookup,
                tileSize,
              ),
            );
          }
        }
      }
    }
  } finally {
    if (populatedScratchLookup) {
      SCRATCH_CORRODE_CELL_LOOKUP.clear();
    }
    SCRATCH_STANDALONE_TIDE_CELLS.clear();
  }

  const floodedCount = SCRATCH_FLOODED_VISIBLE_CELLS.length;
  const exploredFloodedCount = SCRATCH_FLOODED_EXPLORED_CELLS.length;
  if (floodedCount === 0 && exploredFloodedCount === 0) {
    return;
  }

  const safeT = normalizeTime(t);
  const scale = tileSize / TILE_METRICS.size;
  const sillClearBase = tileSize * 0.14;
  const baseAlpha = readSafeGlobalAlpha(ctx);

  ctx.save();
  try {
    safeSetLineDash(ctx, EMPTY_LINE_DASH);

    // Quiet, static recessed channel corner ticks on mapped 'explored' flooded tiles:
    // permanent aqueduct layout remembered in fog-of-war (zero phase/timeSec animation,
    // clearing >= 3.0:1 across Normal + Machado P/D/T on veiled 4F floorWash/floorBase while staying strictly dimmer than visible 'calm').
    if (exploredFloodedCount > 0) {
      const inset = tileSize * 0.08;
      const tick = tileSize * 0.14;
      const exploredLw = Math.max(1.0, 1.28 * scale);
      const sillInset = sillClearBase + exploredLw * 0.5;
      ctx.strokeStyle = withAlpha(accentBright, 0.5);
      const bossClearRadius = computeCorrodeBossClearRadius(tileSize);
      ctx.lineWidth = exploredLw;
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
      ctx.beginPath();
      for (let i = 0; i < exploredFloodedCount; i += 1) {
        const cell = SCRATCH_FLOODED_EXPLORED_CELLS[i];
        if (cell === undefined) continue;
        const effectiveMarker = readSafeEffectiveOverlayMarker(cell);
        const edgeMask = SCRATCH_FLOODED_EXPLORED_DOORWAY_MASKS[i] ?? 0;
        const tx = originX + cell.x * tileSize;
        const ty = originY + cell.y * tileSize;
        const x0 = tx + ((edgeMask & DOORWAY_EDGE_WEST) !== 0 ? sillInset : inset);
        const y0 = ty + ((edgeMask & DOORWAY_EDGE_NORTH) !== 0 ? sillInset : inset);
        const x1 = tx + tileSize - ((edgeMask & DOORWAY_EDGE_EAST) !== 0 ? sillInset : inset);
        const y1 = ty + tileSize - ((edgeMask & DOORWAY_EDGE_SOUTH) !== 0 ? sillInset : inset);
        let traced = false;
        if (x1 > x0 && y1 > y0) {
          traced = traceCorrodeTideCornerTicks(
            ctx,
            tx,
            ty,
            tileSize,
            inset,
            tick,
            sillInset,
            exploredLw * 0.5,
            edgeMask,
            effectiveMarker === 'boss'
              ? bossClearRadius
              : edgeMask !== 0 && !hasKnownRoomMarkerStyle(effectiveMarker)
                ? 0
                : undefined,
          );
        }
        if (!traced && edgeMask === 15 && hasKnownRoomMarkerStyle(effectiveMarker)) {
          SCRATCH_CORRODE_FALLBACK_INDICES.push(i);
        }
      }
      ctx.stroke();
      if (SCRATCH_CORRODE_FALLBACK_INDICES.length > 0) {
        ctx.fillStyle = withAlpha(accentBright, 0.5);
        ctx.beginPath();
        for (let k = 0; k < SCRATCH_CORRODE_FALLBACK_INDICES.length; k += 1) {
          const fbIdx = SCRATCH_CORRODE_FALLBACK_INDICES[k];
          const fbCell = fbIdx !== undefined ? SCRATCH_FLOODED_EXPLORED_CELLS[fbIdx] : undefined;
          if (fbCell === undefined) continue;
          traceCorrodeTideCornerFallbackWedges(
            ctx,
            originX + fbCell.x * tileSize,
            originY + fbCell.y * tileSize,
            tileSize,
          );
        }
        ctx.fill();
        SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
      }
    }

    if (floodedCount === 0) {
      return;
    }

    const visibleBossClearRadius = computeCorrodeBossClearRadius(tileSize);
    if (phase === 'calm') {
      // Crisp outer corner L-ticks well outside dry grates (0.17/0.20), clearing WCAG 1.4.11 >= 3.0:1 (Normal + P/D/T CVD)
      // on both 4F floorBase & floorWash via accentBright @ 0.58 alpha.
      // On doorway threshold mouth edges, inset strictly clear of the [0, 0.13*tileSize] / [0.87*tileSize, tileSize] sill band.
      const inset = tileSize * 0.08;
      const tick = tileSize * 0.14;
      const calmLw = Math.max(1.1, 1.35 * scale);
      const sillInset = sillClearBase + calmLw * 0.5;
      ctx.save();
      try {
        writeSafeGlobalAlpha(ctx, baseAlpha * 0.58);
        ctx.strokeStyle = accentBright;
        ctx.lineWidth = calmLw;
        ctx.lineCap = 'square';
        ctx.lineJoin = 'miter';
        SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
        ctx.beginPath();
        for (let i = 0; i < floodedCount; i += 1) {
          const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
          if (cell === undefined) continue;
          const effectiveMarker = readSafeEffectiveOverlayMarker(cell);
          const edgeMask = SCRATCH_FLOODED_DOORWAY_MASKS[i] ?? 0;
          const tx = originX + cell.x * tileSize;
          const ty = originY + cell.y * tileSize;
          const x0 = tx + ((edgeMask & DOORWAY_EDGE_WEST) !== 0 ? sillInset : inset);
          const y0 = ty + ((edgeMask & DOORWAY_EDGE_NORTH) !== 0 ? sillInset : inset);
          const x1 = tx + tileSize - ((edgeMask & DOORWAY_EDGE_EAST) !== 0 ? sillInset : inset);
          const y1 = ty + tileSize - ((edgeMask & DOORWAY_EDGE_SOUTH) !== 0 ? sillInset : inset);
          let traced = false;
          if (x1 > x0 && y1 > y0) {
            traced = traceCorrodeTideCornerTicks(
              ctx,
              tx,
              ty,
              tileSize,
              inset,
              tick,
              sillInset,
              calmLw * 0.5,
              edgeMask,
              effectiveMarker === 'boss'
                ? visibleBossClearRadius
                : edgeMask !== 0 && !hasKnownRoomMarkerStyle(effectiveMarker)
                  ? 0
                  : undefined,
            );
          }
          if (!traced && edgeMask === 15 && hasKnownRoomMarkerStyle(effectiveMarker)) {
            SCRATCH_CORRODE_FALLBACK_INDICES.push(i);
          }
        }
        ctx.stroke();
        if (SCRATCH_CORRODE_FALLBACK_INDICES.length > 0) {
          ctx.fillStyle = accentBright;
          ctx.beginPath();
          for (let k = 0; k < SCRATCH_CORRODE_FALLBACK_INDICES.length; k += 1) {
            const fbIdx = SCRATCH_CORRODE_FALLBACK_INDICES[k];
            const fbCell = fbIdx !== undefined ? SCRATCH_FLOODED_VISIBLE_CELLS[fbIdx] : undefined;
            if (fbCell === undefined) continue;
            traceCorrodeTideCornerFallbackWedges(
              ctx,
              originX + fbCell.x * tileSize,
              originY + fbCell.y * tileSize,
              tileSize,
            );
          }
          ctx.fill();
          SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
        }
      } finally {
        writeSafeGlobalAlpha(ctx, baseAlpha);
        ctx.restore();
      }
    } else if (phase === 'warning') {
      const pulse = 0.5 + 0.5 * Math.sin(safeT * 5.2);
      const inset = tileSize * 0.08;
      const innerSize = tileSize - inset * 2;
      const bracketInset = tileSize * 0.08;
      const bracketLen = tileSize * 0.2;
      const warnLw = Math.max(1.3, 1.6 * scale);
      const bracketSillInset = sillClearBase + warnLw * 0.5;

      // Layer 1: Lighter pulsing caution wash (peak 0.12 -> strictly dimmer than active 'surge' fill).
      ctx.save();
      try {
        writeSafeGlobalAlpha(ctx, baseAlpha * (0.07 + 0.05 * pulse));
        ctx.fillStyle = accentMid;
        ctx.beginPath();
        for (let i = 0; i < floodedCount; i += 1) {
          const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
          if (cell === undefined) continue;
          const edgeMask = SCRATCH_FLOODED_DOORWAY_MASKS[i] ?? 0;
          const tx = originX + cell.x * tileSize;
          const ty = originY + cell.y * tileSize;
          if (edgeMask === 0) {
            traceRectOrFallbackEdges(ctx, tx + inset, ty + inset, innerSize, innerSize);
          } else {
            const wx0 = tx + ((edgeMask & DOORWAY_EDGE_WEST) !== 0 ? sillClearBase : inset);
            const wy0 = ty + ((edgeMask & DOORWAY_EDGE_NORTH) !== 0 ? sillClearBase : inset);
            const wx1 = tx + tileSize - ((edgeMask & DOORWAY_EDGE_EAST) !== 0 ? sillClearBase : inset);
            const wy1 = ty + tileSize - ((edgeMask & DOORWAY_EDGE_SOUTH) !== 0 ? sillClearBase : inset);
            if (wx1 > wx0 && wy1 > wy0) {
              traceRectOrFallbackEdges(ctx, wx0, wy0, wx1 - wx0, wy1 - wy0);
            }
          }
        }
        ctx.fill();
      } finally {
        writeSafeGlobalAlpha(ctx, baseAlpha);
        ctx.restore();
      }

      // Layer 2: Pulsing broken corner L-brackets ONLY (no solid perimeter box; trough 0.60 clears >= 3.7:1,
      // peak 0.80 clears >= 5.2:1 while staying strictly < 'surge' solid rim 0.82).
      ctx.save();
      try {
        writeSafeGlobalAlpha(ctx, baseAlpha * (0.6 + 0.2 * pulse));
        ctx.strokeStyle = accentBright;
        ctx.lineWidth = warnLw;
        ctx.lineCap = 'square';
        ctx.lineJoin = 'miter';
        SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
        ctx.beginPath();
        for (let i = 0; i < floodedCount; i += 1) {
          const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
          if (cell === undefined) continue;
          const effectiveMarker = readSafeEffectiveOverlayMarker(cell);
          const edgeMask = SCRATCH_FLOODED_DOORWAY_MASKS[i] ?? 0;
          const tx = originX + cell.x * tileSize;
          const ty = originY + cell.y * tileSize;
          const bx0 = tx + ((edgeMask & DOORWAY_EDGE_WEST) !== 0 ? bracketSillInset : bracketInset);
          const by0 = ty + ((edgeMask & DOORWAY_EDGE_NORTH) !== 0 ? bracketSillInset : bracketInset);
          const bx1 =
            tx + tileSize - ((edgeMask & DOORWAY_EDGE_EAST) !== 0 ? bracketSillInset : bracketInset);
          const by1 =
            ty + tileSize - ((edgeMask & DOORWAY_EDGE_SOUTH) !== 0 ? bracketSillInset : bracketInset);
          let traced = false;
          if (bx1 > bx0 && by1 > by0) {
            traced = traceCorrodeTideCornerTicks(
              ctx,
              tx,
              ty,
              tileSize,
              bracketInset,
              bracketLen,
              bracketSillInset,
              warnLw * 0.5,
              edgeMask,
              effectiveMarker === 'boss'
                ? visibleBossClearRadius
                : edgeMask !== 0 && !hasKnownRoomMarkerStyle(effectiveMarker)
                  ? 0
                  : undefined,
            );
          }
          if (!traced && edgeMask === 15 && hasKnownRoomMarkerStyle(effectiveMarker)) {
            SCRATCH_CORRODE_FALLBACK_INDICES.push(i);
          }
        }
        ctx.stroke();
        if (SCRATCH_CORRODE_FALLBACK_INDICES.length > 0) {
          ctx.fillStyle = accentBright;
          ctx.beginPath();
          for (let k = 0; k < SCRATCH_CORRODE_FALLBACK_INDICES.length; k += 1) {
            const fbIdx = SCRATCH_CORRODE_FALLBACK_INDICES[k];
            const fbCell = fbIdx !== undefined ? SCRATCH_FLOODED_VISIBLE_CELLS[fbIdx] : undefined;
            if (fbCell === undefined) continue;
            traceCorrodeTideCornerFallbackWedges(
              ctx,
              originX + fbCell.x * tileSize,
              originY + fbCell.y * tileSize,
              tileSize,
            );
          }
          ctx.fill();
          SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
        }
      } finally {
        writeSafeGlobalAlpha(ctx, baseAlpha);
        ctx.restore();
      }
    } else {
      // 'surge': active corrosive sheen (strictly brighter than 'warning' while preserving >= 4.5:1 AA foreground contrast)
      // + full solid brighter luminous rim + stronger animated horizontal ripples.
      ctx.fillStyle = withAlpha(accentMid, 0.2);
      ctx.beginPath();
      for (let i = 0; i < floodedCount; i += 1) {
        const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
        if (cell === undefined) continue;
        const edgeMask = SCRATCH_FLOODED_DOORWAY_MASKS[i] ?? 0;
        const tx = originX + cell.x * tileSize;
        const ty = originY + cell.y * tileSize;
        if (edgeMask === 0) {
          traceRectOrFallbackEdges(ctx, tx, ty, tileSize, tileSize);
        } else {
          const sx0 = tx + ((edgeMask & DOORWAY_EDGE_WEST) !== 0 ? sillClearBase : 0);
          const sy0 = ty + ((edgeMask & DOORWAY_EDGE_NORTH) !== 0 ? sillClearBase : 0);
          const sx1 = tx + tileSize - ((edgeMask & DOORWAY_EDGE_EAST) !== 0 ? sillClearBase : 0);
          const sy1 = ty + tileSize - ((edgeMask & DOORWAY_EDGE_SOUTH) !== 0 ? sillClearBase : 0);
          if (sx1 > sx0 && sy1 > sy0) {
            traceRectOrFallbackEdges(ctx, sx0, sy0, sx1 - sx0, sy1 - sy0);
          }
        }
      }
      ctx.fill();

      // Layer 1b: Subtle pulsing corrosive liquid subsurface sheen (accentMid @ 0.02..0.06 over accentMid@0.20
      // keeps worst-case 4F floorWash composite luminance <= 0.031 -> WCAG AA >= 4.58:1 across all foreground tokens,
      // and keeps raw p.accentBright reserved exclusively for high-contrast shoreline strokes & corner fallback wedges).
      const liquidPulse = 0.5 + 0.5 * Math.sin(safeT * 2.4);
      ctx.save();
      try {
        writeSafeGlobalAlpha(ctx, baseAlpha * (0.02 + 0.04 * liquidPulse));
        ctx.fillStyle = accentMid;
        ctx.beginPath();
        for (let i = 0; i < floodedCount; i += 1) {
          const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
          if (cell === undefined) continue;
          const edgeMask = SCRATCH_FLOODED_DOORWAY_MASKS[i] ?? 0;
          const tx = originX + cell.x * tileSize;
          const ty = originY + cell.y * tileSize;
          if (edgeMask === 0) {
            traceRectOrFallbackEdges(ctx, tx, ty, tileSize, tileSize);
          } else {
            const sx0 = tx + ((edgeMask & DOORWAY_EDGE_WEST) !== 0 ? sillClearBase : 0);
            const sy0 = ty + ((edgeMask & DOORWAY_EDGE_NORTH) !== 0 ? sillClearBase : 0);
            const sx1 = tx + tileSize - ((edgeMask & DOORWAY_EDGE_EAST) !== 0 ? sillClearBase : 0);
            const sy1 = ty + tileSize - ((edgeMask & DOORWAY_EDGE_SOUTH) !== 0 ? sillClearBase : 0);
            if (sx1 > sx0 && sy1 > sy0) {
              traceRectOrFallbackEdges(ctx, sx0, sy0, sx1 - sx0, sy1 - sy0);
            }
          }
        }
        ctx.fill();
      } finally {
        writeSafeGlobalAlpha(ctx, baseAlpha);
        ctx.restore();
      }

      // Layer 2: Contiguous outer luminous shoreline (suppresses interior shared edges across adjacent flooded tiles
      // while preserving full closed rects on isolated tiles and clearing doorway sills + room seals).
      const rimInset = tileSize * 0.06;
      const surgeRimLw = Math.max(1.5, 1.85 * scale);
      const rimHalfLw = surgeRimLw * 0.5;
      const rimSillInset = sillClearBase + rimHalfLw;
      ctx.strokeStyle = withAlpha(accentBright, 0.82);
      ctx.lineWidth = surgeRimLw;
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
      ctx.beginPath();
      for (let i = 0; i < floodedCount; i += 1) {
        const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
        if (cell === undefined) continue;
        const effectiveMarker = readSafeEffectiveOverlayMarker(cell);
        const edgeMask = SCRATCH_FLOODED_DOORWAY_MASKS[i] ?? 0;
        const packedConnected = SCRATCH_FLOODED_CONNECTED_MASKS[i] ?? 0;
        const connectedMask = packedConnected & 0x0f;
        const concaveMask = (packedConnected >> 4) & 0x0f;
        const tx = originX + cell.x * tileSize;
        const ty = originY + cell.y * tileSize;
        const rx0 = tx + ((edgeMask & DOORWAY_EDGE_WEST) !== 0 ? rimSillInset : rimInset);
        const ry0 = ty + ((edgeMask & DOORWAY_EDGE_NORTH) !== 0 ? rimSillInset : rimInset);
        const rx1 = tx + tileSize - ((edgeMask & DOORWAY_EDGE_EAST) !== 0 ? rimSillInset : rimInset);
        const ry1 = ty + tileSize - ((edgeMask & DOORWAY_EDGE_SOUTH) !== 0 ? rimSillInset : rimInset);
        let traced = false;
        if (rx1 > rx0 && ry1 > ry0) {
          traced = traceCorrodeTideSurgeRim(
            ctx,
            tx,
            ty,
            tileSize,
            rimInset,
            rimSillInset,
            rimHalfLw,
            edgeMask,
            effectiveMarker === 'boss'
              ? visibleBossClearRadius
              : (edgeMask !== 0 || connectedMask !== 0) && !hasKnownRoomMarkerStyle(effectiveMarker)
                ? 0
                : undefined,
            connectedMask,
            concaveMask,
          );
        }
        const effectiveConnected =
          tileSize >= DOORWAY_THRESHOLD_MIN_TILE_SIZE ? connectedMask & ~edgeMask : connectedMask;
        if (
          !traced &&
          (effectiveConnected !== 0x0f || concaveMask !== 0) &&
          edgeMask !== 0 &&
          hasKnownRoomMarkerStyle(effectiveMarker)
        ) {
          SCRATCH_CORRODE_FALLBACK_INDICES.push(i);
        }
      }
      ctx.stroke();
      if (SCRATCH_CORRODE_FALLBACK_INDICES.length > 0) {
        ctx.fillStyle = withAlpha(accentBright, 0.82);
        ctx.beginPath();
        for (let k = 0; k < SCRATCH_CORRODE_FALLBACK_INDICES.length; k += 1) {
          const fbIdx = SCRATCH_CORRODE_FALLBACK_INDICES[k];
          const fbCell = fbIdx !== undefined ? SCRATCH_FLOODED_VISIBLE_CELLS[fbIdx] : undefined;
          if (fbCell === undefined) continue;
          traceCorrodeTideCornerFallbackWedges(
            ctx,
            originX + fbCell.x * tileSize,
            originY + fbCell.y * tileSize,
            tileSize,
          );
        }
        ctx.fill();
        SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
      }

      // Layer 3: Stronger animated horizontal liquid ripples wrapped strictly inside [tx + pad, tx + tileSize - pad]
      // (and inset further inside sill-bearing doorway edges so round endcaps strictly clear both the 0.13*tileSize sill and inset rim;
      // on tiny tiles < 16px, clamp pad >= rimInner + rippleHalfLw so ripples stay strictly inside/disjoint from the L2 surge rim).
      const rippleLw = Math.max(1.0, 1.25 * scale);
      const rippleHalfLw = rippleLw * 0.5;
      const basePad = tileSize * 0.14;
      const isTinyRippleTile = tileSize < DOORWAY_THRESHOLD_MIN_TILE_SIZE;
      const tinyRimInner = Math.max(rimInset, rimHalfLw) + rimHalfLw;
      const pad = isTinyRippleTile ? Math.max(basePad, tinyRimInner + rippleHalfLw) : basePad;
      const span = tileSize - pad * 2;
      if (span > 2) {
        const ripplePulse = 0.5 + 0.5 * Math.sin(safeT * 3.8);
        const rippleClearRadius = tileSize * CORRODE_TICK_SEAL_CLEAR_RADIUS_FACTOR;
        const rippleHalfTile = tileSize * 0.5;
        const rippleSillPad = rimSillInset + surgeRimLw * 0.5 + rippleHalfLw;
        ctx.save();
        try {
          writeSafeGlobalAlpha(ctx, baseAlpha * (0.4 + 0.16 * ripplePulse));
          ctx.strokeStyle = accentBright;
          ctx.lineWidth = rippleLw;
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (let i = 0; i < floodedCount; i += 1) {
            const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
            if (cell === undefined) continue;
            const edgeMask = SCRATCH_FLOODED_DOORWAY_MASKS[i] ?? 0;
            const tx = originX + cell.x * tileSize;
            const ty = originY + cell.y * tileSize;
            const innerLeft =
              edgeMask === 0
                ? tx + pad
                : tx + ((edgeMask & DOORWAY_EDGE_WEST) !== 0 ? rippleSillPad : pad);
            const innerRight =
              edgeMask === 0
                ? tx + tileSize - pad
                : tx + tileSize - ((edgeMask & DOORWAY_EDGE_EAST) !== 0 ? rippleSillPad : pad);
            const cellSpan = edgeMask === 0 ? span : innerRight - innerLeft;
            if (cellSpan <= 2) {
              continue;
            }
            const minRippleY =
              edgeMask === 0
                ? isTinyRippleTile
                  ? ty + pad
                  : ty
                : ty + ((edgeMask & DOORWAY_EDGE_NORTH) !== 0 ? rippleSillPad : pad);
            const maxRippleY =
              edgeMask === 0
                ? isTinyRippleTile
                  ? ty + tileSize - pad
                  : ty + tileSize
                : ty + tileSize - ((edgeMask & DOORWAY_EDGE_SOUTH) !== 0 ? rippleSillPad : pad);
            const tilePhase = cell.x * 0.9 + cell.y * 1.3;
            const effectiveMarker = readSafeEffectiveOverlayMarker(cell);
            const hasRoomSeal = hasKnownRoomMarkerStyle(effectiveMarker);
            const cellClearRadius =
              effectiveMarker === 'boss' ? visibleBossClearRadius : rippleClearRadius;
            const cx = tx + rippleHalfTile;
            const cy = ty + rippleHalfTile;

            for (let r = 0; r < 3; r += 1) {
              const rowFrac = r === 0 ? 0.28 : r === 1 ? 0.52 : 0.74;
              const rawRy = ty + tileSize * rowFrac;
              const ry =
                edgeMask === 0 && !isTinyRippleTile
                  ? rawRy
                  : rawRy < minRippleY
                    ? minRippleY
                    : rawRy > maxRippleY
                      ? maxRippleY
                      : rawRy;
              const barLen = cellSpan * (r === 1 ? 0.44 : 0.34);
              const rawNorm = (safeT * 0.32 + tilePhase * 0.17 + r * 0.37) % 1;
              const shifted = rawNorm < 0 ? rawNorm + 1 : rawNorm;
              const norm = shifted >= 1 ? 0 : shifted;
              const x0 = innerLeft + norm * cellSpan;
              const x1 = x0 + barLen;
              if (x1 <= innerRight) {
                if (hasRoomSeal) {
                  traceCorrodeSurgeHorizEdge(
                    ctx,
                    x0,
                    x1,
                    ry,
                    cx,
                    cy,
                    rippleHalfLw,
                    cellClearRadius,
                  );
                } else {
                  ctx.moveTo(x0, ry);
                  ctx.lineTo(x1, ry);
                }
              } else {
                if (innerRight - x0 > 0.5) {
                  if (hasRoomSeal) {
                    traceCorrodeSurgeHorizEdge(
                      ctx,
                      x0,
                      innerRight,
                      ry,
                      cx,
                      cy,
                      rippleHalfLw,
                      cellClearRadius,
                    );
                  } else {
                    ctx.moveTo(x0, ry);
                    ctx.lineTo(innerRight, ry);
                  }
                }
                const wrapEnd = Math.min(innerRight, innerLeft + (x1 - innerRight));
                if (wrapEnd - innerLeft > 0.5) {
                  if (hasRoomSeal) {
                    traceCorrodeSurgeHorizEdge(
                      ctx,
                      innerLeft,
                      wrapEnd,
                      ry,
                      cx,
                      cy,
                      rippleHalfLw,
                      cellClearRadius,
                    );
                  } else {
                    ctx.moveTo(innerLeft, ry);
                    ctx.lineTo(wrapEnd, ry);
                  }
                }
              }
            }
          }
          ctx.stroke();
        } finally {
          writeSafeGlobalAlpha(ctx, baseAlpha);
          ctx.restore();
        }
      }
    }
  } finally {
    SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
    writeSafeGlobalAlpha(ctx, baseAlpha);
    ctx.restore();
  }
}

function computePatrolLanternHoverWeight(
  x: number,
  y: number,
  gridX: number,
  gridY: number,
  shouldHover: boolean,
): number {
  if (!shouldHover) {
    return 0;
  }
  const dist = Math.max(Math.abs(x - gridX), Math.abs(y - gridY));
  const span = PATROL_LANTERN_HOVER_OUTER_DIST - PATROL_LANTERN_HOVER_INNER_DIST;
  const raw = (PATROL_LANTERN_HOVER_OUTER_DIST - dist) / span;
  const tNorm = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
  return tNorm * tNorm * (3 - 2 * tNorm);
}

function collectVisiblePatrolLanterns(
  rawLanterns: readonly PatrolLanternRenderItem[] | undefined,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  allCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  viewportWidth: number,
  viewportHeight: number,
  cellLookup: AnyCellLookup | null = null,
  playerGridX?: number,
  playerGridY?: number,
): void {
  SCRATCH_VISIBLE_PATROL_LANTERNS.length = 0;
  const rawLanternsLen = readSafeCellListLength(rawLanterns);
  const allCellsLen = readSafeCellListLength(allCells);
  if (
    rawLanterns === undefined ||
    rawLanterns === null ||
    rawLanternsLen === 0 ||
    allCells === null ||
    allCells === undefined ||
    allCellsLen === 0
  ) {
    return;
  }

  const hasPlayerGrid =
    typeof playerGridX === 'number' &&
    typeof playerGridY === 'number' &&
    Number.isFinite(playerGridX) &&
    Number.isFinite(playerGridY);
  const resolvedPlayerGridX = hasPlayerGrid ? Math.round(playerGridX) : 0;
  const resolvedPlayerGridY = hasPlayerGrid ? Math.round(playerGridY) : 0;

  const safeGridCells = hasSafeGridCells(gridCells, gridWidth, gridHeight) ? gridCells : null;

  for (let i = 0; i < rawLanternsLen; i += 1) {
    let itemX = Number.NaN;
    let itemY = Number.NaN;
    let rawLightRadius: unknown;
    try {
      const item = rawLanterns[i];
      if (item === undefined || item === null || typeof item !== 'object') {
        continue;
      }
      const rx: unknown = item.x;
      const ry: unknown = item.y;
      if (typeof rx !== 'number' || typeof ry !== 'number') {
        continue;
      }
      itemX = rx;
      itemY = ry;
      rawLightRadius = item.lightRadius;
    } catch {
      continue;
    }
    if (!Number.isFinite(itemX) || !Number.isFinite(itemY)) {
      continue;
    }

    const clampedRadius =
      typeof rawLightRadius === 'number' && Number.isFinite(rawLightRadius)
        ? Math.max(1, Math.min(6, rawLightRadius))
        : 3;

    const cullMargin = tileSize * (clampedRadius * 0.72 + 1);
    const tx = originX + itemX * tileSize;
    const ty = originY + itemY * tileSize;
    if (
      !Number.isFinite(tx) ||
      !Number.isFinite(ty) ||
      tx + tileSize + cullMargin <= 0 ||
      tx - cullMargin >= viewportWidth ||
      ty + tileSize + cullMargin <= 0 ||
      ty - cullMargin >= viewportHeight
    ) {
      continue;
    }

    const gx = Math.round(itemX);
    const gy = Math.round(itemY);
    let cell: DungeonRenderCell | undefined;
    if (safeGridCells !== null) {
      if (gx >= 0 && gx < gridWidth && gy >= 0 && gy < gridHeight) {
        cell = readSafeGridCell(safeGridCells, gy * gridWidth + gx);
      }
    } else if (cellLookup !== null) {
      cell = getCellFromLookup(cellLookup, gx, gy);
    } else {
      for (let j = allCellsLen - 1; j >= 0; j -= 1) {
        try {
          const candidate = allCells[j];
          if (
            candidate !== undefined &&
            candidate !== null &&
            typeof candidate === 'object' &&
            candidate.x === gx &&
            candidate.y === gy
          ) {
            cell = candidate;
            break;
          }
        } catch {
          continue;
        }
      }
    }
    let cellVisibleWalkable = false;
    let hasSconce = false;
    if (cell !== undefined && cell !== null && typeof cell === 'object') {
      try {
        cellVisibleWalkable = cell.fog === 'visible' && Boolean(cell.walkable);
        if (cellVisibleWalkable) {
          hasSconce = cell.hasLantern === true;
        }
      } catch {
        cellVisibleWalkable = false;
      }
    }
    if (!cellVisibleWalkable || cell === undefined || cell === null) {
      continue;
    }

    const slotIdx = SCRATCH_VISIBLE_PATROL_LANTERNS.length;
    let slot =
      slotIdx < MAX_PATROL_LANTERN_POOL ? SCRATCH_PATROL_LANTERN_POOL[slotIdx] : undefined;
    if (slot === undefined) {
      slot = {
        lightRadius: 3,
        phaseIndex: 0,
        renderX: 0,
        renderY: 0,
        renderScale: 1,
      };
      if (slotIdx < MAX_PATROL_LANTERN_POOL) {
        SCRATCH_PATROL_LANTERN_POOL.push(slot);
      }
    }
    const hasMarker = hasKnownRoomMarkerStyle(readSafeEffectiveOverlayMarker(cell));
    const hasPlayer = hasPlayerGrid && gx === resolvedPlayerGridX && gy === resolvedPlayerGridY;
    const shouldHover = hasMarker || hasPlayer;
    const hoverWeight = computePatrolLanternHoverWeight(itemX, itemY, gx, gy, shouldHover);
    const markerOffsetX = hasSconce
      ? 1 - PATROL_LANTERN_MARKER_OFFSET_X
      : PATROL_LANTERN_MARKER_OFFSET_X;
    const baseX = itemX + 0.5;
    const baseY = itemY + 0.5;
    slot.lightRadius = clampedRadius;
    slot.phaseIndex = i;
    slot.renderX = baseX + (gx + markerOffsetX - baseX) * hoverWeight;
    slot.renderY = baseY + (gy + PATROL_LANTERN_MARKER_OFFSET_Y - baseY) * hoverWeight;
    slot.renderScale = 1 + (PATROL_LANTERN_MARKER_SCALE - 1) * hoverWeight;
    SCRATCH_VISIBLE_PATROL_LANTERNS.push(slot);
  }
}

function traceOctagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx + (PATROL_LANTERN_OCT_X[0] ?? 0) * rx, cy + (PATROL_LANTERN_OCT_Y[0] ?? 0) * ry);
  for (let k = 1; k < 8; k += 1) {
    ctx.lineTo(cx + (PATROL_LANTERN_OCT_X[k] ?? 0) * rx, cy + (PATROL_LANTERN_OCT_Y[k] ?? 0) * ry);
  }
  ctx.closePath();
}

export function drawPatrolLanternBeacon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  idx: number,
  beaconScale = 1,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    typeof ctx.translate !== 'function' ||
    typeof ctx.scale !== 'function' ||
    theme == null ||
    typeof theme !== 'object' ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(t) ||
    !Number.isFinite(idx) ||
    !Number.isFinite(beaconScale) ||
    beaconScale <= 0
  ) {
    return;
  }
  let abyssBg = '';
  let wallTrimStrong = '';
  try {
    const p = theme.palette;
    if (p == null || typeof p !== 'object') {
      return;
    }
    const rawAbyssBg: unknown = p.abyssBg;
    const rawWallTrimStrong: unknown = p.wallTrimStrong;
    if (
      typeof rawAbyssBg !== 'string' ||
      rawAbyssBg.length === 0 ||
      typeof rawWallTrimStrong !== 'string' ||
      rawWallTrimStrong.length === 0
    ) {
      return;
    }
    abyssBg = rawAbyssBg;
    wallTrimStrong = rawWallTrimStrong;
  } catch {
    return;
  }
  const effSize = tileSize * beaconScale;
  const bobPhase = t * 3.1 + idx * 1.7;
  const breathPhase = t * 2.6 + idx * 1.9;
  if (
    !Number.isFinite(effSize) ||
    effSize <= 0 ||
    !Number.isFinite(beaconScale * 3) ||
    !Number.isFinite(cx + effSize) ||
    !Number.isFinite(cx - effSize) ||
    !Number.isFinite(cy + effSize) ||
    !Number.isFinite(cy - effSize) ||
    !Number.isFinite(bobPhase) ||
    !Number.isFinite(breathPhase)
  ) {
    return;
  }
  const scale = effSize / TILE_METRICS.size;
  const isCompactHover = effSize < 20;
  const compactClamp = Math.min(1, tileSize / TILE_METRICS.size);
  let tinyHoverFactor = 1;
  if (beaconScale < 1 && tileSize < 16) {
    const rawBlend = (1 - beaconScale) / (1 - PATROL_LANTERN_MARKER_SCALE);
    const hoverBlend = rawBlend >= 1 ? 1 : rawBlend;
    tinyHoverFactor = 1 - 0.22 * hoverBlend;
  }
  const hoverCompactClamp = compactClamp * tinyHoverFactor;
  const bobAmp = effSize * 0.045;
  const bob = Math.sin(bobPhase) * bobAmp;
  const breath = 0.5 + 0.5 * Math.sin(breathPhase);
  const ly = cy + bob;
  const r = effSize * 0.24 * tinyHoverFactor;
  const rx = r;
  const ry = r * 1.06;

  const baseAlpha = readSafeGlobalAlpha(ctx);
  ctx.save();
  try {
    safeSetLineDash(ctx, EMPTY_LINE_DASH);

    // 1. Ground contact shadow (shrinks subtly as the lantern bobs upward, i.e. negative bob in +Y-down Canvas2D;
    //    smoothly faded out and suppressed when corner-hovering over a room seal so no dark blob hits the rim).
    const shadowFade =
      beaconScale <= 0.7 ? 0 : beaconScale >= 1 ? 1 : (beaconScale - 0.7) / 0.3;
    if (shadowFade > 0) {
      const bobNorm = bobAmp > 0 ? bob / bobAmp : 0;
      const shadowScale = 1 + bobNorm * 0.12;
      writeSafeGlobalAlpha(ctx, baseAlpha * 0.52 * shadowFade);
      ctx.fillStyle = abyssBg;
      fillScaledEllipse(ctx, cx, cy + effSize * 0.3, r * 0.72 * shadowScale, r * 0.28 * shadowScale);
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }

    // 2. Outer warm breathing aura disc (globalAlpha + PALETTE.amberPrimary -> zero withAlpha churn).
    //    When corner-hovering (beaconScale < 1), tighten the aura peak so it clears the pulsing 'boss'
    //    outer crest arc across all tile sizes while preserving visible breathing and keeping centered beacons bit-identical.
    let auraR = r * (1.42 + 0.1 * breath);
    if (beaconScale < 1 && r > 0) {
      const hoverDx = (PATROL_LANTERN_MARKER_OFFSET_X - 0.5) * tileSize;
      const hoverDyDown = (PATROL_LANTERN_MARKER_OFFSET_Y - 0.5) * tileSize + bobAmp;
      const hoverBossDist = Math.hypot(hoverDx, hoverDyDown);
      const bossCrestLimit =
        Math.min(tileSize * 0.46, tileSize * 0.34 * 1.2) +
        Math.max(1, 1.2 * (tileSize / TILE_METRICS.size)) * 0.5;
      const hoverAuraCap = Math.max(
        0,
        hoverBossDist - bossCrestLimit - Math.max(0.02, tileSize * 0.001),
      );
      const peakAura = r * 1.52;
      if (hoverAuraCap < peakAura) {
        const rawBlend = (1 - beaconScale) / (1 - PATROL_LANTERN_MARKER_SCALE);
        const hoverBlend = rawBlend >= 1 ? 1 : rawBlend;
        const capRatio = hoverAuraCap / peakAura;
        auraR *= 1 + (capRatio - 1) * hoverBlend;
      }
    }
    ctx.save();
    try {
      writeSafeGlobalAlpha(ctx, baseAlpha * (0.14 + 0.08 * breath));
      ctx.fillStyle = PALETTE.amberPrimary;
      ctx.beginPath();
      ctx.arc(cx, ly, auraR, 0, Math.PI * 2);
      ctx.fill();
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }

    // 3. Hanging bronze bail ring (top) & lower bronze finial drop (ink outline + antique bronze).
    const bailY = ly - ry * 1.12;
    const bailR =
      beaconScale < 1 && isCompactHover && tileSize < 17
        ? Math.max(1.5 * beaconScale * hoverCompactClamp, r * 0.22)
        : Math.max(1.5 * beaconScale, r * 0.22);
    const finialTopY = ly + ry * 0.92;
    const finialBotY = ly + ry * 1.28;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = abyssBg;
    ctx.lineWidth = isCompactHover
      ? Math.max(1.25 * hoverCompactClamp, 2.7 * scale)
      : Math.max(2.2 * beaconScale, 2.7 * scale);
    ctx.beginPath();
    ctx.arc(cx, bailY, bailR, 0, Math.PI * 2);
    ctx.moveTo(cx, finialTopY);
    ctx.lineTo(cx, finialBotY);
    ctx.stroke();

    ctx.strokeStyle = wallTrimStrong;
    ctx.lineWidth = isCompactHover
      ? Math.max(0.85 * hoverCompactClamp, 1.45 * scale)
      : Math.max(1.15 * beaconScale, 1.45 * scale);
    ctx.beginPath();
    ctx.arc(cx, bailY, bailR, 0, Math.PI * 2);
    ctx.moveTo(cx, finialTopY);
    ctx.lineTo(cx, finialBotY);
    ctx.stroke();

    ctx.fillStyle = wallTrimStrong;
    ctx.beginPath();
    ctx.arc(
      cx,
      finialBotY,
      isCompactHover ? Math.max(0.75 * hoverCompactClamp, r * 0.12) : Math.max(1.1 * beaconScale, r * 0.12),
      0,
      Math.PI * 2,
    );
    ctx.fill();

    // 4. Octagonal antique-bronze floating ritual lantern cage (dark backing + ink outline + bronze rim + optional amber filigree).
    traceOctagon(ctx, cx, ly, rx, ry);
    ctx.fillStyle = withAlpha(abyssBg, 0.88);
    ctx.fill();
    ctx.strokeStyle = abyssBg;
    ctx.lineWidth = isCompactHover
      ? Math.max(1.35 * hoverCompactClamp, 3.2 * scale)
      : Math.max(2.6 * beaconScale, 3.2 * scale);
    ctx.lineJoin = 'miter';
    ctx.stroke();

    ctx.strokeStyle = wallTrimStrong;
    ctx.lineWidth = isCompactHover
      ? Math.max(0.9 * hoverCompactClamp, 1.95 * scale)
      : Math.max(1.55 * beaconScale, 1.95 * scale);
    ctx.stroke();

    if (!isCompactHover) {
      traceOctagon(ctx, cx, ly, rx * 0.72, ry * 0.72);
      ctx.strokeStyle = PALETTE.amberPrimary;
      ctx.lineWidth = Math.max(0.95 * beaconScale, 1.15 * scale);
      ctx.stroke();
    }

    // 5. Crisp warm ember core (amberPrimary -> amberBright -> parchment spark).
    ctx.fillStyle = PALETTE.amberPrimary;
    ctx.beginPath();
    ctx.arc(
      cx,
      ly,
      isCompactHover
        ? Math.max(1.65 * hoverCompactClamp, r * (0.44 + 0.05 * breath))
        : Math.max(1.8 * beaconScale, r * (0.44 + 0.05 * breath)),
      0,
      Math.PI * 2,
    );
    ctx.fill();

    ctx.fillStyle = PALETTE.amberBright;
    ctx.beginPath();
    ctx.arc(
      cx,
      ly,
      isCompactHover
        ? Math.max(1.05 * hoverCompactClamp, r * (0.26 + 0.03 * breath))
        : Math.max(1.2 * beaconScale, r * (0.26 + 0.03 * breath)),
      0,
      Math.PI * 2,
    );
    ctx.fill();

    ctx.fillStyle = PALETTE.textPrimary;
    ctx.beginPath();
    ctx.arc(
      cx,
      ly,
      isCompactHover ? Math.max(0.65 * hoverCompactClamp, r * 0.1) : Math.max(0.85 * beaconScale, r * 0.1),
      0,
      Math.PI * 2,
    );
    ctx.fill();
  } finally {
    writeSafeGlobalAlpha(ctx, baseAlpha);
    ctx.restore();
  }
}

function removeSteleBrazierByCoord(
  list: ResolvedSteleBrazier[],
  gx: number,
  gy: number,
): void {
  let write = 0;
  for (let r = 0; r < list.length; r += 1) {
    const existing = list[r];
    if (existing !== undefined && (existing.x !== gx || existing.y !== gy)) {
      if (write !== r) {
        list[write] = existing;
      }
      write += 1;
    }
  }
  list.length = write;
}

function findSteleBrazierByCoord(
  list: readonly ResolvedSteleBrazier[],
  gx: number,
  gy: number,
): ResolvedSteleBrazier | undefined {
  for (let k = 0; k < list.length; k += 1) {
    const existing = list[k];
    if (existing !== undefined && existing.x === gx && existing.y === gy) {
      return existing;
    }
  }
  return undefined;
}

function collectRenderSteleBraziers(
  rawBraziers: readonly SteleBrazierRenderItem[] | undefined,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  allCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  viewportWidth: number,
  viewportHeight: number,
  cellLookup: AnyCellLookup | null = null,
): void {
  SCRATCH_RENDER_STELE_BRAZIERS.length = 0;
  SCRATCH_LIT_BRAZIER_LIGHTS.length = 0;
  const rawBraziersLen = readSafeCellListLength(rawBraziers);
  const allCellsLen = readSafeCellListLength(allCells);
  if (
    rawBraziers === undefined ||
    rawBraziers === null ||
    rawBraziersLen === 0 ||
    allCells === null ||
    allCells === undefined ||
    allCellsLen === 0
  ) {
    return;
  }

  const safeGridCells = hasSafeGridCells(gridCells, gridWidth, gridHeight) ? gridCells : null;
  const beaconCullMargin = tileSize * 0.6;
  let poolCursor = 0;

  for (let i = 0; i < rawBraziersLen; i += 1) {
    let rawX: unknown;
    let rawY: unknown;
    let rawState: unknown;
    let rawLightRadius: unknown;
    let rawTurnsRemaining: unknown;
    let stateReadFailed = false;
    try {
      const item = rawBraziers[i];
      if (item === undefined || item === null || typeof item !== 'object') {
        continue;
      }
      rawX = item.x;
      rawY = item.y;
      if (
        typeof rawX !== 'number' ||
        typeof rawY !== 'number' ||
        !Number.isInteger(rawX) ||
        !Number.isInteger(rawY)
      ) {
        continue;
      }
      try {
        rawState = item.state;
        rawLightRadius = item.lightRadius;
        rawTurnsRemaining = item.turnsRemaining;
      } catch {
        stateReadFailed = true;
      }
    } catch {
      continue;
    }

    const gx = rawX + 0;
    const gy = rawY + 0;
    if (
      stateReadFailed ||
      (rawState !== 'unlit' && rawState !== 'lit' && rawState !== 'spent')
    ) {
      // Last-wins tombstone on hostile/invalid duplicate at same integer (gx, gy).
      removeSteleBrazierByCoord(SCRATCH_RENDER_STELE_BRAZIERS, gx, gy);
      removeSteleBrazierByCoord(SCRATCH_LIT_BRAZIER_LIGHTS, gx, gy);
      continue;
    }

    const tx = originX + gx * tileSize;
    const ty = originY + gy * tileSize;
    const bcx = tx + tileSize * 0.5;
    const bcy = ty + tileSize * 0.5;
    if (!Number.isFinite(bcx) || !Number.isFinite(bcy)) {
      removeSteleBrazierByCoord(SCRATCH_RENDER_STELE_BRAZIERS, gx, gy);
      removeSteleBrazierByCoord(SCRATCH_LIT_BRAZIER_LIGHTS, gx, gy);
      continue;
    }

    const clampedRadius =
      typeof rawLightRadius === 'number' && Number.isFinite(rawLightRadius)
        ? Math.max(1, Math.min(8, rawLightRadius))
        : 6;
    const turnsOk =
      rawTurnsRemaining === undefined ||
      (typeof rawTurnsRemaining === 'number' &&
        Number.isFinite(rawTurnsRemaining) &&
        Math.floor(rawTurnsRemaining) > 0);
    const effectiveState: SteleBrazierRenderState =
      rawState === 'lit' && !turnsOk ? 'spent' : rawState;

    const onScreenBeacon =
      bcx + beaconCullMargin > 0 &&
      bcx - beaconCullMargin < viewportWidth &&
      bcy + beaconCullMargin > 0 &&
      bcy - beaconCullMargin < viewportHeight;
    const lightCullMargin = tileSize * (clampedRadius * 0.72 + 1);
    const inLightRange =
      effectiveState === 'lit' &&
      tx + tileSize + lightCullMargin > 0 &&
      tx - lightCullMargin < viewportWidth &&
      ty + tileSize + lightCullMargin > 0 &&
      ty - lightCullMargin < viewportHeight;

    if (!onScreenBeacon && !inLightRange) {
      removeSteleBrazierByCoord(SCRATCH_RENDER_STELE_BRAZIERS, gx, gy);
      removeSteleBrazierByCoord(SCRATCH_LIT_BRAZIER_LIGHTS, gx, gy);
      continue;
    }

    let cell: DungeonRenderCell | undefined;
    if (safeGridCells !== null) {
      if (gx >= 0 && gx < gridWidth && gy >= 0 && gy < gridHeight) {
        cell = readSafeGridCell(safeGridCells, gy * gridWidth + gx);
      }
    } else if (cellLookup !== null) {
      cell = getCellFromLookup(cellLookup, gx, gy);
    } else {
      for (let j = allCellsLen - 1; j >= 0; j -= 1) {
        try {
          const candidate = allCells[j];
          if (
            candidate !== undefined &&
            candidate !== null &&
            typeof candidate === 'object' &&
            candidate.x === gx &&
            candidate.y === gy
          ) {
            cell = candidate;
            break;
          }
        } catch {
          continue;
        }
      }
    }

    let cellWalkable = false;
    let cellFog: FogState | null = null;
    if (cell !== undefined && cell !== null && typeof cell === 'object') {
      try {
        cellWalkable = Boolean(cell.walkable);
        const f: unknown = cell.fog;
        if (f === 'visible' || f === 'explored') {
          cellFog = f;
        }
      } catch {
        cellWalkable = false;
        cellFog = null;
      }
    }
    if (!cellWalkable || cellFog === null) {
      removeSteleBrazierByCoord(SCRATCH_RENDER_STELE_BRAZIERS, gx, gy);
      removeSteleBrazierByCoord(SCRATCH_LIT_BRAZIER_LIGHTS, gx, gy);
      continue;
    }

    const needsBeacon = onScreenBeacon;
    const needsLight = inLightRange && cellFog === 'visible';
    if (!needsBeacon && !needsLight) {
      removeSteleBrazierByCoord(SCRATCH_RENDER_STELE_BRAZIERS, gx, gy);
      removeSteleBrazierByCoord(SCRATCH_LIT_BRAZIER_LIGHTS, gx, gy);
      continue;
    }

    const existingRender = findSteleBrazierByCoord(SCRATCH_RENDER_STELE_BRAZIERS, gx, gy);
    const existingLight = findSteleBrazierByCoord(SCRATCH_LIT_BRAZIER_LIGHTS, gx, gy);
    let slot = existingRender ?? existingLight;
    if (slot === undefined) {
      slot =
        poolCursor < MAX_STELE_BRAZIER_POOL ? SCRATCH_STELE_BRAZIER_POOL[poolCursor] : undefined;
      if (slot === undefined) {
        slot = {
          x: 0,
          y: 0,
          state: 'unlit',
          fog: 'visible',
          lightRadius: 6,
          phaseIndex: 0,
        };
        if (poolCursor < MAX_STELE_BRAZIER_POOL) {
          SCRATCH_STELE_BRAZIER_POOL.push(slot);
        }
      }
      poolCursor += 1;
    }
    slot.x = gx;
    slot.y = gy;
    slot.state = effectiveState;
    slot.fog = cellFog;
    slot.lightRadius = clampedRadius;
    slot.phaseIndex = i;

    if (needsBeacon) {
      if (existingRender === undefined) {
        SCRATCH_RENDER_STELE_BRAZIERS.push(slot);
      }
    } else if (existingRender !== undefined) {
      removeSteleBrazierByCoord(SCRATCH_RENDER_STELE_BRAZIERS, gx, gy);
    }

    if (needsLight) {
      if (existingLight === undefined) {
        SCRATCH_LIT_BRAZIER_LIGHTS.push(slot);
      }
    } else if (existingLight !== undefined) {
      removeSteleBrazierByCoord(SCRATCH_LIT_BRAZIER_LIGHTS, gx, gy);
    }
  }
}

function readSafeGlobalAlpha(ctx: CanvasRenderingContext2D): number {
  try {
    const alpha = ctx.globalAlpha;
    return typeof alpha === 'number' && Number.isFinite(alpha)
      ? Math.max(0, Math.min(1, alpha))
      : 1;
  } catch {
    return 1;
  }
}

function writeSafeGlobalAlpha(ctx: CanvasRenderingContext2D, rawAlpha: number): void {
  const alpha = Number.isFinite(rawAlpha) ? Math.max(0, Math.min(1, rawAlpha)) : 0;
  try {
    ctx.globalAlpha = alpha;
  } catch {
    // Degrade cleanly on minimal/strict canvas mocks with read-only or throwing globalAlpha.
  }
}

export function drawSteleBrazierBeacon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  tileSize: number,
  theme: FloorThemeSpec,
  state: SteleBrazierRenderState,
  t: number,
  idx: number,
  fog: FogState = 'visible',
  beaconScale = 1,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    theme == null ||
    typeof theme !== 'object' ||
    (state !== 'unlit' && state !== 'lit' && state !== 'spent') ||
    (fog !== 'visible' && fog !== 'explored') ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(t) ||
    !Number.isFinite(idx) ||
    !Number.isFinite(beaconScale) ||
    beaconScale <= 0
  ) {
    return;
  }

  let abyssBg = '';
  let wallShadowInk = '';
  let wallCap = '';
  let wallTrimSubtle = '';
  let wallTrimStrong = '';
  let wallRimColor = '';
  let accentMid = '';
  let accentBright = '';
  let lanternCorePrimary = '';
  let lanternCoreBright = '';
  let lanternCoreMuted = '';
  try {
    const rawPalette = theme.palette;
    if (rawPalette == null || typeof rawPalette !== 'object') {
      return;
    }
    const rAbyssBg: unknown = rawPalette.abyssBg;
    const rWallShadowInk: unknown = rawPalette.wallShadowInk;
    const rWallCap: unknown = rawPalette.wallCap;
    const rWallTrimSubtle: unknown = rawPalette.wallTrimSubtle;
    const rWallTrimStrong: unknown = rawPalette.wallTrimStrong;
    const rWallRimColor: unknown = rawPalette.wallRimColor;
    const rAccentMid: unknown = rawPalette.accentMid;
    const rAccentBright: unknown = rawPalette.accentBright;
    const rLanternCorePrimary: unknown = rawPalette.lanternCorePrimary;
    const rLanternCoreBright: unknown = rawPalette.lanternCoreBright;
    const rLanternCoreMuted: unknown = rawPalette.lanternCoreMuted;
    if (
      typeof rAbyssBg !== 'string' ||
      rAbyssBg.length === 0 ||
      typeof rWallShadowInk !== 'string' ||
      rWallShadowInk.length === 0 ||
      typeof rWallCap !== 'string' ||
      rWallCap.length === 0 ||
      typeof rWallTrimSubtle !== 'string' ||
      rWallTrimSubtle.length === 0 ||
      typeof rWallTrimStrong !== 'string' ||
      rWallTrimStrong.length === 0 ||
      typeof rWallRimColor !== 'string' ||
      rWallRimColor.length === 0 ||
      typeof rAccentMid !== 'string' ||
      rAccentMid.length === 0 ||
      typeof rAccentBright !== 'string' ||
      rAccentBright.length === 0 ||
      typeof rLanternCorePrimary !== 'string' ||
      rLanternCorePrimary.length === 0 ||
      typeof rLanternCoreBright !== 'string' ||
      rLanternCoreBright.length === 0 ||
      typeof rLanternCoreMuted !== 'string' ||
      rLanternCoreMuted.length === 0
    ) {
      return;
    }
    abyssBg = rAbyssBg;
    wallShadowInk = rWallShadowInk;
    wallCap = rWallCap;
    wallTrimSubtle = rWallTrimSubtle;
    wallTrimStrong = rWallTrimStrong;
    wallRimColor = rWallRimColor;
    accentMid = rAccentMid;
    accentBright = rAccentBright;
    lanternCorePrimary = rLanternCorePrimary;
    lanternCoreBright = rLanternCoreBright;
    lanternCoreMuted = rLanternCoreMuted;
  } catch {
    return;
  }

  const effSize = tileSize * beaconScale;
  const flickerPhase = t * 3.4 + idx * 1.73;
  const emberPhase = t * 5.2 + idx * 2.41;
  if (
    !Number.isFinite(effSize) ||
    effSize <= 0 ||
    !Number.isFinite(cx + effSize) ||
    !Number.isFinite(cx - effSize) ||
    !Number.isFinite(cy + effSize) ||
    !Number.isFinite(cy - effSize) ||
    !Number.isFinite(flickerPhase) ||
    !Number.isFinite(emberPhase)
  ) {
    return;
  }

  const isVisible = fog === 'visible';
  const isExplored = fog === 'explored';
  const scale = effSize / TILE_METRICS.size;
  const compactClamp = Math.min(1, scale);
  const r = effSize * 0.25;
  const outerInkLw = Math.min(effSize * 0.055, Math.max(0.9 * compactClamp, 2.4 * scale));
  const rimLw = Math.min(effSize * 0.038, Math.max(0.65 * compactClamp, 1.55 * scale));
  const fineLw = Math.min(effSize * 0.028, Math.max(0.55 * compactClamp, 1.15 * scale));

  const baseAlpha = readSafeGlobalAlpha(ctx);
  const fogScale = isExplored ? 0.65 : 1;
  const effectiveAlpha = baseAlpha * fogScale;

  ctx.save();
  try {
    safeSetLineDash(ctx, EMPTY_LINE_DASH);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (state === 'unlit') {
      const beckonPhase = t * 2.2 + idx * 1.73;
      const beckonPulse =
        isVisible && Number.isFinite(beckonPhase) ? 0.5 + 0.5 * Math.sin(beckonPhase) : 0;
      const bowlY = cy - r * 0.02;

      // 1. Ground contact shadow under carved stele pedestal.
      writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.52);
      ctx.fillStyle = abyssBg;
      fillScaledEllipse(ctx, cx, cy + r * 0.92, r * 1.04, r * 0.34);

      // 1b. Restrained cool silver-jade beckoning mist halo & crisp twin contour arcs (visible fog only).
      //     Outer mist halo is co-budgeted (<= 0.024) with 2F mist drift & 2F vignette so worst-case 3-layer stacks
      //     stay L <= 0.02140 <= 0.024 & all 19 tokens >= 4.515:1 (Normal + Machado P/D/T), while crisp twin arcs carry 1x invite.
      if (isVisible) {
        writeSafeGlobalAlpha(ctx, effectiveAlpha * (0.01 + 0.014 * beckonPulse));
        ctx.fillStyle = accentMid;
        ctx.beginPath();
        ctx.arc(cx, bowlY, r * (1.14 + 0.08 * beckonPulse), 0, Math.PI * 2);
        ctx.fill();

        const beckonArcR = r * (1.1 + 0.09 * beckonPulse);
        writeSafeGlobalAlpha(ctx, effectiveAlpha * (0.36 + 0.34 * beckonPulse));
        ctx.strokeStyle = accentBright;
        ctx.lineWidth = Math.max(fineLw, rimLw * 0.9);
        ctx.beginPath();
        ctx.arc(cx, bowlY, beckonArcR, -Math.PI * 0.78, -Math.PI * 0.22);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, bowlY, beckonArcR, Math.PI * 0.22, Math.PI * 0.78);
        ctx.stroke();
      }

      // 2. Carved notched weathered-stele basin pedestal (16-vertex stepped silhouette).
      writeSafeGlobalAlpha(ctx, effectiveAlpha);
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.88, cy - r * 0.78);
      ctx.lineTo(cx - r * 0.42, cy - r * 0.78);
      ctx.lineTo(cx - r * 0.42, cy - r * 0.92);
      ctx.lineTo(cx + r * 0.42, cy - r * 0.92);
      ctx.lineTo(cx + r * 0.42, cy - r * 0.78);
      ctx.lineTo(cx + r * 0.88, cy - r * 0.78);
      ctx.lineTo(cx + r * 0.88, cy - r * 0.32);
      ctx.lineTo(cx + r * 0.98, cy - r * 0.22);
      ctx.lineTo(cx + r * 0.98, cy + r * 0.42);
      ctx.lineTo(cx + r * 0.82, cy + r * 0.56);
      ctx.lineTo(cx + r * 0.82, cy + r * 0.88);
      ctx.lineTo(cx - r * 0.82, cy + r * 0.88);
      ctx.lineTo(cx - r * 0.82, cy + r * 0.56);
      ctx.lineTo(cx - r * 0.98, cy + r * 0.42);
      ctx.lineTo(cx - r * 0.98, cy - r * 0.22);
      ctx.lineTo(cx - r * 0.88, cy - r * 0.32);
      ctx.closePath();

      ctx.fillStyle = wallCap;
      ctx.fill();
      ctx.strokeStyle = abyssBg;
      ctx.lineWidth = outerInkLw;
      ctx.stroke();
      ctx.strokeStyle = wallRimColor;
      ctx.lineWidth = rimLw;
      ctx.stroke();

      // Vertical carved stele flank grooves.
      ctx.strokeStyle = wallShadowInk;
      ctx.lineWidth = fineLw;
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.74, cy - r * 0.36);
      ctx.lineTo(cx - r * 0.74, cy + r * 0.36);
      ctx.moveTo(cx + r * 0.74, cy - r * 0.36);
      ctx.lineTo(cx + r * 0.74, cy + r * 0.36);
      ctx.stroke();

      // Subtle interactive plinth corner ticks (frost-jade inlay markers on stepped shoulders).
      writeSafeGlobalAlpha(ctx, effectiveAlpha * (isVisible ? 0.64 + 0.26 * beckonPulse : 0.68));
      ctx.strokeStyle = accentBright;
      ctx.lineWidth = fineLw;
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.84, cy - r * 0.54);
      ctx.lineTo(cx - r * 0.84, cy - r * 0.74);
      ctx.lineTo(cx - r * 0.62, cy - r * 0.74);
      ctx.moveTo(cx + r * 0.62, cy - r * 0.74);
      ctx.lineTo(cx + r * 0.84, cy - r * 0.74);
      ctx.lineTo(cx + r * 0.84, cy - r * 0.54);
      ctx.moveTo(cx - r * 0.78, cy + r * 0.62);
      ctx.lineTo(cx - r * 0.78, cy + r * 0.82);
      ctx.lineTo(cx - r * 0.56, cy + r * 0.82);
      ctx.moveTo(cx + r * 0.56, cy + r * 0.82);
      ctx.lineTo(cx + r * 0.78, cy + r * 0.82);
      ctx.lineTo(cx + r * 0.78, cy + r * 0.62);
      ctx.stroke();

      // 3. Deep dark stone fire-bowl + crisp stone & frost-jade inner rim.
      writeSafeGlobalAlpha(ctx, effectiveAlpha);
      ctx.fillStyle = wallShadowInk;
      ctx.beginPath();
      ctx.arc(cx, bowlY, r * 0.6, 0, Math.PI * 2);
      ctx.fill();

      writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.92);
      ctx.strokeStyle = wallTrimStrong;
      ctx.lineWidth = fineLw;
      ctx.beginPath();
      ctx.arc(cx, bowlY, r * 0.6, 0, Math.PI * 2);
      ctx.stroke();

      writeSafeGlobalAlpha(ctx, effectiveAlpha * (isVisible ? 0.68 + 0.26 * beckonPulse : 0.74));
      ctx.strokeStyle = accentBright;
      ctx.lineWidth = fineLw;
      ctx.beginPath();
      ctx.arc(cx, bowlY, r * 0.54, -Math.PI * 0.82, -Math.PI * 0.18);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, bowlY, r * 0.54, Math.PI * 0.18, Math.PI * 0.82);
      ctx.stroke();

      // 4. Enlarged dormant interactive frost-jade hearth crystal + central moonlit pilot spark.
      writeSafeGlobalAlpha(ctx, effectiveAlpha * (isVisible ? 0.36 + 0.26 * beckonPulse : 0.38));
      ctx.fillStyle = accentMid;
      ctx.beginPath();
      ctx.arc(cx, bowlY, r * 0.44, 0, Math.PI * 2);
      ctx.fill();

      writeSafeGlobalAlpha(ctx, effectiveAlpha * (isVisible ? 0.9 + 0.1 * beckonPulse : 0.96));
      ctx.fillStyle = accentBright;
      ctx.beginPath();
      ctx.moveTo(cx, bowlY - r * 0.38);
      ctx.lineTo(cx + r * 0.3, bowlY);
      ctx.lineTo(cx, bowlY + r * 0.38);
      ctx.lineTo(cx - r * 0.3, bowlY);
      ctx.closePath();
      ctx.fill();

      writeSafeGlobalAlpha(ctx, effectiveAlpha * (isVisible ? 0.72 + 0.28 * beckonPulse : 0.92));
      ctx.fillStyle = PALETTE.textPrimary;
      ctx.beginPath();
      ctx.arc(
        cx,
        bowlY,
        Math.max(0.7 * compactClamp, r * (isVisible ? 0.105 + 0.055 * beckonPulse : 0.11)),
        0,
        Math.PI * 2,
      );
      ctx.fill();
      return;
    }

    if (state === 'lit') {
      const flicker = isVisible ? 0.5 + 0.5 * Math.sin(flickerPhase) : 0;
      const shimmer = isVisible ? 0.5 + 0.5 * Math.sin(emberPhase) : 0;

      // 1. Ground contact shadow.
      writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.54);
      ctx.fillStyle = abyssBg;
      fillScaledEllipse(ctx, cx, cy + r * 0.94, r * 1.08, r * 0.34);

      // 2. Outer warm mist-piercing rim halo (visible fog only; globalAlpha modulation -> 0 withAlpha churn).
      if (isVisible) {
        const haloY = cy - r * 0.06;
        writeSafeGlobalAlpha(ctx, effectiveAlpha * (0.14 + 0.08 * flicker));
        ctx.fillStyle = lanternCorePrimary;
        ctx.beginPath();
        ctx.arc(cx, haloY, r * 1.44, 0, Math.PI * 2);
        ctx.fill();

        writeSafeGlobalAlpha(ctx, effectiveAlpha * (0.3 + 0.12 * shimmer));
        ctx.strokeStyle = lanternCoreBright;
        ctx.lineWidth = fineLw;
        ctx.beginPath();
        ctx.arc(cx, haloY, r * 1.24, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 3. Carved stone cradle pedestal base.
      writeSafeGlobalAlpha(ctx, effectiveAlpha);
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.78, cy + r * 0.22);
      ctx.lineTo(cx - r * 0.96, cy + r * 0.56);
      ctx.lineTo(cx - r * 0.82, cy + r * 0.88);
      ctx.lineTo(cx + r * 0.82, cy + r * 0.88);
      ctx.lineTo(cx + r * 0.96, cy + r * 0.56);
      ctx.lineTo(cx + r * 0.78, cy + r * 0.22);
      ctx.closePath();
      ctx.fillStyle = wallCap;
      ctx.fill();
      ctx.strokeStyle = abyssBg;
      ctx.lineWidth = outerInkLw;
      ctx.stroke();
      ctx.strokeStyle = wallTrimStrong;
      ctx.lineWidth = rimLw;
      ctx.stroke();

      // Twin flared upward-curving carved stele prongs cradling the fire.
      for (let side = -1; side <= 1; side += 2) {
        ctx.beginPath();
        ctx.moveTo(cx + side * r * 0.62, cy + r * 0.34);
        ctx.lineTo(cx + side * r * 0.98, cy + r * 0.14);
        ctx.lineTo(cx + side * r * 1.08, cy - r * 0.58);
        ctx.lineTo(cx + side * r * 0.84, cy - r * 0.82);
        ctx.lineTo(cx + side * r * 0.64, cy - r * 0.34);
        ctx.lineTo(cx + side * r * 0.48, cy + r * 0.2);
        ctx.closePath();
        ctx.fillStyle = wallCap;
        ctx.fill();
        ctx.strokeStyle = abyssBg;
        ctx.lineWidth = outerInkLw;
        ctx.stroke();
        ctx.strokeStyle = wallTrimStrong;
        ctx.lineWidth = rimLw;
        ctx.stroke();
      }

      // Recessed dark coal bed.
      ctx.fillStyle = wallShadowInk;
      ctx.beginPath();
      ctx.arc(cx, cy + r * 0.2, r * 0.52, 0, Math.PI * 2);
      ctx.fill();

      // 4. Active warm-amber flame core (visible) or muted static embers (explored).
      if (isVisible) {
        // Outer warm-amber teardrop/diamond flame spire.
        writeSafeGlobalAlpha(ctx, effectiveAlpha * (0.86 + 0.14 * flicker));
        ctx.fillStyle = lanternCorePrimary;
        ctx.beginPath();
        ctx.moveTo(cx, cy - r * 1.22);
        ctx.lineTo(cx + r * 0.48, cy - r * 0.3);
        ctx.lineTo(cx + r * 0.54, cy + r * 0.2);
        ctx.lineTo(cx, cy + r * 0.46);
        ctx.lineTo(cx - r * 0.54, cy + r * 0.2);
        ctx.lineTo(cx - r * 0.48, cy - r * 0.3);
        ctx.closePath();
        ctx.fill();

        writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.85);
        ctx.strokeStyle = abyssBg;
        ctx.lineWidth = fineLw;
        ctx.stroke();

        // Inner bright flame heart diamond.
        writeSafeGlobalAlpha(ctx, effectiveAlpha * (0.84 + 0.16 * shimmer));
        ctx.fillStyle = lanternCoreBright;
        ctx.beginPath();
        ctx.moveTo(cx, cy - r * 0.84);
        ctx.lineTo(cx + r * 0.28, cy - r * 0.1);
        ctx.lineTo(cx, cy + r * 0.3);
        ctx.lineTo(cx - r * 0.28, cy - r * 0.1);
        ctx.closePath();
        ctx.fill();

        // Central parchment hot spark bead.
        writeSafeGlobalAlpha(ctx, effectiveAlpha * (0.76 + 0.24 * flicker));
        ctx.fillStyle = PALETTE.textPrimary;
        ctx.beginPath();
        ctx.arc(cx, cy - r * 0.14, Math.max(0.75 * compactClamp, r * 0.13), 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Stale explored memory: static embers without flicker, lifted to clear WCAG 1.4.11 (>= 3.0:1).
        writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.78);
        ctx.fillStyle = lanternCoreMuted;
        ctx.beginPath();
        ctx.arc(cx, cy + r * 0.16, r * 0.44, 0, Math.PI * 2);
        ctx.fill();

        writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.98);
        ctx.fillStyle = lanternCorePrimary;
        ctx.beginPath();
        ctx.arc(cx, cy + r * 0.16, r * 0.34, 0, Math.PI * 2);
        ctx.fill();

        writeSafeGlobalAlpha(ctx, effectiveAlpha);
        ctx.fillStyle = lanternCorePrimary;
        ctx.beginPath();
        ctx.moveTo(cx, cy - r * 0.14);
        ctx.lineTo(cx + r * 0.2, cy + r * 0.14);
        ctx.lineTo(cx, cy + r * 0.32);
        ctx.lineTo(cx - r * 0.2, cy + r * 0.14);
        ctx.closePath();
        ctx.fill();
      }
      return;
    }

    // state === 'spent': darkened cooled stone basin + quiet recessed ash ring (visibly flat/extinguished).
    // 1. Subtle low ground shadow.
    writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.42);
    ctx.fillStyle = abyssBg;
    fillScaledEllipse(ctx, cx, cy + r * 0.72, r * 0.94, r * 0.26);

    // 2. Low flattened darkened cooled stone slab body.
    writeSafeGlobalAlpha(ctx, effectiveAlpha);
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.72, cy - r * 0.5);
    ctx.lineTo(cx + r * 0.72, cy - r * 0.5);
    ctx.lineTo(cx + r * 0.94, cy + r * 0.04);
    ctx.lineTo(cx + r * 0.72, cy + r * 0.58);
    ctx.lineTo(cx - r * 0.72, cy + r * 0.58);
    ctx.lineTo(cx - r * 0.94, cy + r * 0.04);
    ctx.closePath();
    ctx.fillStyle = wallShadowInk;
    ctx.fill();
    writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.9);
    ctx.strokeStyle = abyssBg;
    ctx.lineWidth = rimLw;
    ctx.stroke();

    // 3. Broken/segmented weathered outline (3 disjoint rim segments, WCAG 1.4.11 >= 3.0:1 in visible & explored).
    writeSafeGlobalAlpha(ctx, effectiveAlpha);
    ctx.strokeStyle = wallTrimStrong;
    ctx.lineWidth = rimLw;
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.68, cy - r * 0.46);
    ctx.lineTo(cx + r * 0.18, cy - r * 0.46);
    ctx.moveTo(cx + r * 0.6, cy - r * 0.34);
    ctx.lineTo(cx + r * 0.88, cy + r * 0.04);
    ctx.lineTo(cx + r * 0.68, cy + r * 0.46);
    ctx.moveTo(cx - r * 0.14, cy + r * 0.52);
    ctx.lineTo(cx - r * 0.68, cy + r * 0.52);
    ctx.lineTo(cx - r * 0.88, cy + r * 0.06);
    ctx.stroke();

    // 4. Deep extinguished basin floor + quiet recessed circular ash ring + cold cinder crack.
    const ashY = cy + r * 0.04;
    writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.95);
    ctx.fillStyle = abyssBg;
    ctx.beginPath();
    ctx.arc(cx, ashY, r * 0.48, 0, Math.PI * 2);
    ctx.fill();

    writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.68);
    ctx.strokeStyle = wallTrimStrong;
    ctx.lineWidth = fineLw;
    ctx.beginPath();
    ctx.arc(cx, ashY, r * 0.34, 0, Math.PI * 2);
    ctx.stroke();

    writeSafeGlobalAlpha(ctx, effectiveAlpha * 0.78);
    ctx.strokeStyle = wallTrimSubtle;
    ctx.lineWidth = fineLw * 0.85;
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.18, ashY);
    ctx.lineTo(cx + r * 0.04, ashY - r * 0.1);
    ctx.lineTo(cx + r * 0.18, ashY + r * 0.08);
    ctx.stroke();
  } finally {
    writeSafeGlobalAlpha(ctx, baseAlpha);
    ctx.restore();
  }
}

function steleMistClipCellLess(buf: readonly number[], aIdx: number, bIdx: number): boolean {
  const ay = buf[aIdx];
  const by = buf[bIdx];
  if (ay === undefined || by === undefined) return false;
  if (ay !== by) return ay < by;
  const ax = buf[aIdx + 1];
  const bx = buf[bIdx + 1];
  if (ax === undefined || bx === undefined) return false;
  return ax < bx;
}

function swapFlatClipCells(buf: number[], aIdx: number, bIdx: number): void {
  const y0 = buf[aIdx];
  const x0 = buf[aIdx + 1];
  const rx0 = buf[aIdx + 2];
  const ry0 = buf[aIdx + 3];
  const y1 = buf[bIdx];
  const x1 = buf[bIdx + 1];
  const rx1 = buf[bIdx + 2];
  const ry1 = buf[bIdx + 3];
  if (
    y0 === undefined ||
    x0 === undefined ||
    rx0 === undefined ||
    ry0 === undefined ||
    y1 === undefined ||
    x1 === undefined ||
    rx1 === undefined ||
    ry1 === undefined
  ) {
    return;
  }
  buf[aIdx] = y1;
  buf[aIdx + 1] = x1;
  buf[aIdx + 2] = rx1;
  buf[aIdx + 3] = ry1;
  buf[bIdx] = y0;
  buf[bIdx + 1] = x0;
  buf[bIdx + 2] = rx0;
  buf[bIdx + 3] = ry0;
}

function siftDownFlatClipCells(buf: number[], start: number, end: number): void {
  let root = start;
  while (true) {
    const left = root * 2 + 1;
    if (left >= end) break;
    let largest = root;
    if (
      steleMistClipCellLess(
        buf,
        largest * FLAT_CLIP_CELL_STRIDE,
        left * FLAT_CLIP_CELL_STRIDE,
      )
    ) {
      largest = left;
    }
    const right = left + 1;
    if (
      right < end &&
      steleMistClipCellLess(
        buf,
        largest * FLAT_CLIP_CELL_STRIDE,
        right * FLAT_CLIP_CELL_STRIDE,
      )
    ) {
      largest = right;
    }
    if (largest === root) break;
    swapFlatClipCells(
      buf,
      root * FLAT_CLIP_CELL_STRIDE,
      largest * FLAT_CLIP_CELL_STRIDE,
    );
    root = largest;
  }
}

/**
 * Shared zero-allocation in-place sorter for 4-stride `[cellY, cellX, rx, ry]` clip buffers
 * across 1F/2F/3F ambient overlays: O(n) pre-sorted fast path, insertion sort for <= 64 tiles,
 * and O(n log n) iterative heapsort for larger unsorted inputs.
 */
function sortFlatClipCells4(buf: number[]): void {
  const count = Math.floor(buf.length / FLAT_CLIP_CELL_STRIDE);
  if (count <= 1) return;

  // O(n) fast-path check for row-major sorted inputs (common case in drawDungeonViewport).
  let alreadySorted = true;
  for (let i = 1; i < count; i += 1) {
    if (
      steleMistClipCellLess(
        buf,
        i * FLAT_CLIP_CELL_STRIDE,
        (i - 1) * FLAT_CLIP_CELL_STRIDE,
      )
    ) {
      alreadySorted = false;
      break;
    }
  }
  if (alreadySorted) return;

  // Small-n zero-alloc insertion sort (typical ambient clip sets are <= 64 tiles).
  if (count <= 64) {
    for (let i = 1; i < count; i += 1) {
      const base = i * FLAT_CLIP_CELL_STRIDE;
      const keyY = buf[base];
      const keyX = buf[base + 1];
      const keyRx = buf[base + 2];
      const keyRy = buf[base + 3];
      if (
        keyY === undefined ||
        keyX === undefined ||
        keyRx === undefined ||
        keyRy === undefined
      ) {
        continue;
      }
      let j = i - 1;
      while (j >= 0) {
        const jBase = j * FLAT_CLIP_CELL_STRIDE;
        const jy = buf[jBase];
        const jx = buf[jBase + 1];
        const jRx = buf[jBase + 2];
        const jRy = buf[jBase + 3];
        if (jy === undefined || jx === undefined || jRx === undefined || jRy === undefined) {
          break;
        }
        if (jy < keyY || (jy === keyY && jx <= keyX)) {
          break;
        }
        const dst = jBase + FLAT_CLIP_CELL_STRIDE;
        buf[dst] = jy;
        buf[dst + 1] = jx;
        buf[dst + 2] = jRx;
        buf[dst + 3] = jRy;
        j -= 1;
      }
      const dst = (j + 1) * FLAT_CLIP_CELL_STRIDE;
      buf[dst] = keyY;
      buf[dst + 1] = keyX;
      buf[dst + 2] = keyRx;
      buf[dst + 3] = keyRy;
    }
    return;
  }

  // O(n log n) zero-alloc iterative heapsort fallback for oversized unsorted inputs.
  for (let start = Math.floor(count / 2) - 1; start >= 0; start -= 1) {
    siftDownFlatClipCells(buf, start, count);
  }
  for (let end = count - 1; end > 0; end -= 1) {
    swapFlatClipCells(buf, 0, end * FLAT_CLIP_CELL_STRIDE);
    siftDownFlatClipCells(buf, 0, end);
  }
}

/**
 * Emits IEEE-754 ULP-safe, deduplicated horizontal run-merged clip rectangles from a sorted
 * 4-stride `[cellY, cellX, rx, ry]` buffer and returns the emitted rect count.
 */
function emitMergedFlatClipRects4(
  ctx: CanvasRenderingContext2D,
  buf: readonly number[],
  tileSize: number,
): number {
  let emittedClipRects = 0;
  let hasRun = false;
  let runY = 0;
  let runStartX = 0;
  let runCount = 0;
  let runRx = 0;
  let runRy = 0;
  let prevX = 0;

  for (let i = 0; i < buf.length; i += FLAT_CLIP_CELL_STRIDE) {
    const cy = buf[i];
    const cx = buf[i + 1];
    const rx = buf[i + 2];
    const ry = buf[i + 3];
    if (cy === undefined || cx === undefined || rx === undefined || ry === undefined) {
      continue;
    }
    if (hasRun && cy === runY && cx === prevX) {
      continue;
    }
    if (
      hasRun &&
      cy === runY &&
      ry === runRy &&
      cx > prevX &&
      cx - prevX === 1 &&
      cx - runStartX === runCount
    ) {
      const nextCount = runCount + 1;
      const nextW = nextCount * tileSize;
      const expectedRx = runRx + runCount * tileSize;
      if (
        Number.isFinite(expectedRx) &&
        Math.abs(rx - expectedRx) <= tileSize * 1e-9 &&
        Number.isFinite(nextW) &&
        Number.isFinite(runRx + nextW)
      ) {
        runCount = nextCount;
        prevX = cx;
        continue;
      }
    }
    if (hasRun) {
      ctx.rect(runRx, runRy, runCount * tileSize, tileSize);
      emittedClipRects += 1;
    }
    hasRun = true;
    runY = cy;
    runStartX = cx;
    runCount = 1;
    runRx = rx;
    runRy = ry;
    prevX = cx;
  }
  if (hasRun) {
    ctx.rect(runRx, runRy, runCount * tileSize, tileSize);
    emittedClipRects += 1;
  }
  return emittedClipRects;
}

/**
 * Renders one fog bucket (`'explored'` or `'visible'`) of Pass 2c 2F stele mist-brazier beacons
 * with tight per-brazier bounding-box clip filtering and IEEE-754 ULP-safe horizontal run-length merging.
 */
function drawSteleBrazierFogPass(
  ctx: CanvasRenderingContext2D,
  targetFog: 'explored' | 'visible',
  clipCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  width: number,
  height: number,
  theme: FloorThemeSpec,
  t: number,
): void {
  if (clipCells.length === 0) {
    return;
  }
  // drawSteleBrazierBeacon stays strictly <= 0.42 * tileSize radially (<= 0.375 * tileSize along X/Y
  // across unlit/lit/spent in visible & explored fog), strictly contained inside its host tile.
  const brazierCullMargin = tileSize * 0.45;
  let onScreenCount = 0;
  let unionMinX = Number.POSITIVE_INFINITY;
  let unionMaxX = Number.NEGATIVE_INFINITY;
  let unionMinY = Number.POSITIVE_INFINITY;
  let unionMaxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < SCRATCH_RENDER_STELE_BRAZIERS.length; i += 1) {
    const brazier = SCRATCH_RENDER_STELE_BRAZIERS[i];
    if (brazier === undefined || brazier.fog !== targetFog) {
      continue;
    }
    const bcx = originX + (brazier.x + 0.5) * tileSize;
    const bcy = originY + (brazier.y + 0.5) * tileSize;
    const bMinX = bcx - brazierCullMargin;
    const bMaxX = bcx + brazierCullMargin;
    const bMinY = bcy - brazierCullMargin;
    const bMaxY = bcy + brazierCullMargin;
    if (
      Number.isFinite(bMinX) &&
      Number.isFinite(bMaxX) &&
      Number.isFinite(bMinY) &&
      Number.isFinite(bMaxY) &&
      bMaxX > 0 &&
      bMinX < width &&
      bMaxY > 0 &&
      bMinY < height
    ) {
      onScreenCount += 1;
      if (bMinX < unionMinX) unionMinX = bMinX;
      if (bMaxX > unionMaxX) unionMaxX = bMaxX;
      if (bMinY < unionMinY) unionMinY = bMinY;
      if (bMaxY > unionMaxY) unionMaxY = bMaxY;
    }
  }

  if (onScreenCount === 0) {
    return;
  }

  const canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
  SCRATCH_BEACON_CLIP_CELLS.length = 0;
  try {
    if (canClip) {
      const singleBrazier = onScreenCount === 1;
      for (let j = 0; j < clipCells.length; j += 1) {
        const cell = clipCells[j];
        if (cell === undefined || cell === null) {
          continue;
        }
        const cellX = cell.x;
        const cellY = cell.y;
        if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (
          !Number.isFinite(rx) ||
          !Number.isFinite(ry) ||
          !Number.isFinite(rxEnd) ||
          !Number.isFinite(ryEnd)
        ) {
          continue;
        }
        if (rxEnd <= 0 || rx >= width || ryEnd <= 0 || ry >= height) {
          continue;
        }
        if (rxEnd <= unionMinX || rx >= unionMaxX || ryEnd <= unionMinY || ry >= unionMaxY) {
          continue;
        }
        let hitsBrazier = singleBrazier;
        if (!hitsBrazier) {
          for (let i = 0; i < SCRATCH_RENDER_STELE_BRAZIERS.length; i += 1) {
            const brazier = SCRATCH_RENDER_STELE_BRAZIERS[i];
            if (brazier === undefined || brazier.fog !== targetFog) {
              continue;
            }
            const bcx = originX + (brazier.x + 0.5) * tileSize;
            const bcy = originY + (brazier.y + 0.5) * tileSize;
            const bMinX = bcx - brazierCullMargin;
            const bMaxX = bcx + brazierCullMargin;
            const bMinY = bcy - brazierCullMargin;
            const bMaxY = bcy + brazierCullMargin;
            if (
              Number.isFinite(bMinX) &&
              Number.isFinite(bMaxX) &&
              Number.isFinite(bMinY) &&
              Number.isFinite(bMaxY) &&
              bMaxX > 0 &&
              bMinX < width &&
              bMaxY > 0 &&
              bMinY < height &&
              rxEnd > bMinX &&
              rx < bMaxX &&
              ryEnd > bMinY &&
              ry < bMaxY
            ) {
              hitsBrazier = true;
              break;
            }
          }
        }
        if (!hitsBrazier) {
          continue;
        }
        SCRATCH_BEACON_CLIP_CELLS.push(cellY, cellX, rx, ry);
      }
      if (SCRATCH_BEACON_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_BEACON_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const emittedClipRects = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_BEACON_CLIP_CELLS,
          tileSize,
        );
        if (emittedClipRects === 0) {
          return;
        }
        ctx.clip();
      }
      for (let i = 0; i < SCRATCH_RENDER_STELE_BRAZIERS.length; i += 1) {
        const brazier = SCRATCH_RENDER_STELE_BRAZIERS[i];
        if (brazier === undefined || brazier.fog !== targetFog) {
          continue;
        }
        const bcx = originX + (brazier.x + 0.5) * tileSize;
        const bcy = originY + (brazier.y + 0.5) * tileSize;
        const bMinX = bcx - brazierCullMargin;
        const bMaxX = bcx + brazierCullMargin;
        const bMinY = bcy - brazierCullMargin;
        const bMaxY = bcy + brazierCullMargin;
        if (
          Number.isFinite(bMinX) &&
          Number.isFinite(bMaxX) &&
          Number.isFinite(bMinY) &&
          Number.isFinite(bMaxY) &&
          bMaxX > 0 &&
          bMinX < width &&
          bMaxY > 0 &&
          bMinY < height
        ) {
          drawSteleBrazierBeacon(
            ctx,
            bcx,
            bcy,
            tileSize,
            theme,
            brazier.state,
            t,
            brazier.phaseIndex,
            targetFog,
          );
        }
      }
    } finally {
      ctx.restore();
    }
  } finally {
    SCRATCH_BEACON_CLIP_CELLS.length = 0;
  }
}

function resolveEffectiveSteleBrazierState(
  state: unknown,
  turnsRemaining: unknown,
): SteleBrazierRenderState | null {
  if (state !== 'unlit' && state !== 'lit' && state !== 'spent') {
    return null;
  }
  if (state !== 'lit') {
    return state;
  }
  const turnsOk =
    turnsRemaining === undefined ||
    (typeof turnsRemaining === 'number' &&
      Number.isFinite(turnsRemaining) &&
      Math.floor(turnsRemaining) > 0);
  return turnsOk ? 'lit' : 'spent';
}

function isTileDispelledByLitBrazier(
  gx: number,
  gy: number,
  steleBraziers: readonly SteleBrazierRenderItem[] | undefined,
  steleBraziersLen?: number,
): boolean {
  const len =
    steleBraziersLen !== undefined ? steleBraziersLen : readSafeCellListLength(steleBraziers);
  if (steleBraziers === undefined || steleBraziers === null || len === 0) {
    return false;
  }
  for (let i = len - 1; i >= 0; i -= 1) {
    try {
      const b = steleBraziers[i];
      if (b === undefined || b === null || typeof b !== 'object') {
        continue;
      }
      const bx = b.x;
      const by = b.y;
      if (Number.isInteger(bx) && Number.isInteger(by) && bx === gx && by === gy) {
        try {
          return resolveEffectiveSteleBrazierState(b.state, b.turnsRemaining) === 'lit';
        } catch {
          return false;
        }
      }
    } catch {
      continue;
    }
  }
  return false;
}

function populateApronAllCellsLookup(
  cells: readonly DungeonRenderCell[],
  cellsLen: number,
  dedupXY: readonly number[] | null = null,
): void {
  SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
  const safeLen =
    Number.isSafeInteger(cellsLen) && cellsLen >= 0
      ? cellsLen
      : readSafeCellListLength(cells);
  for (let i = 0; i < safeLen; i += 1) {
    let candidate: DungeonRenderCell | undefined;
    let candX = Number.NaN;
    let candY = Number.NaN;
    try {
      candidate = cells[i];
      if (candidate === undefined || candidate === null || typeof candidate !== 'object') {
        continue;
      }
      candX = dedupXY !== null ? (dedupXY[i * 2] ?? Number.NaN) : candidate.x;
      candY = dedupXY !== null ? (dedupXY[i * 2 + 1] ?? Number.NaN) : candidate.y;
    } catch {
      continue;
    }
    if (!Number.isFinite(candX) || !Number.isFinite(candY)) {
      continue;
    }
    const gx = Math.round(candX + 0) + 0;
    const gy = Math.round(candY + 0) + 0;
    if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
      continue;
    }
    SCRATCH_APRON_ALL_CELLS_LOOKUP.set(packCellCoord(gx, gy), candidate);
  }
}

function populateApronLookupFromIterable(iter: Iterable<DungeonRenderCell>): boolean {
  SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
  try {
    for (const candidate of iter) {
      if (candidate === undefined || candidate === null || typeof candidate !== 'object') {
        continue;
      }
      let candX = Number.NaN;
      let candY = Number.NaN;
      try {
        candX = candidate.x;
        candY = candidate.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(candX) || !Number.isFinite(candY)) {
        continue;
      }
      const gx = Math.round(candX + 0) + 0;
      const gy = Math.round(candY + 0) + 0;
      if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
        continue;
      }
      SCRATCH_APRON_ALL_CELLS_LOOKUP.set(packCellCoord(gx, gy), candidate);
    }
    return true;
  } catch {
    SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
    return false;
  }
}

function buildOverlayLastWinsVisibleCells(
  visibleWalkableCells: ReadonlyArray<DungeonRenderCell>,
  visibleLen: number,
): number {
  SCRATCH_COURTYARD_DEDUP_CELLS.length = 0;
  SCRATCH_COURTYARD_DEDUP_XY.length = 0;
  if (visibleLen === 1) {
    let cell: DungeonRenderCell | undefined;
    let cellX = Number.NaN;
    let cellY = Number.NaN;
    try {
      cell = visibleWalkableCells[0];
      if (cell === undefined || cell === null || typeof cell !== 'object') {
        return 0;
      }
      cellX = cell.x;
      cellY = cell.y;
    } catch {
      return 0;
    }
    if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
      return 0;
    }
    let isVisibleWalkable = false;
    try {
      isVisibleWalkable = Boolean(cell.walkable) && cell.fog === 'visible';
    } catch {
      isVisibleWalkable = false;
    }
    if (!isVisibleWalkable) {
      return 0;
    }
    SCRATCH_COURTYARD_DEDUP_CELLS.push(cell);
    SCRATCH_COURTYARD_DEDUP_XY.push(cellX + 0, cellY + 0);
    return 1;
  }
  SCRATCH_COURTYARD_DEDUP_MAP.clear();
  SCRATCH_COURTYARD_DEDUP_SLOTS.length = 0;
  try {
    for (let i = 0; i < visibleLen; i += 1) {
      let cell: DungeonRenderCell | undefined;
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        cell = visibleWalkableCells[i];
        if (cell === undefined || cell === null || typeof cell !== 'object') {
          continue;
        }
        cellX = cell.x;
        cellY = cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const normX = cellX + 0;
      const normY = cellY + 0;
      const gx = Math.round(normX) + 0;
      const gy = Math.round(normY) + 0;
      const dedupKey =
        Number.isSafeInteger(gx) && Number.isSafeInteger(gy)
          ? packCellCoord(gx, gy)
          : packCellCoord(normX, normY);
      let isVisibleWalkable = false;
      try {
        isVisibleWalkable = Boolean(cell.walkable) && cell.fog === 'visible';
      } catch {
        isVisibleWalkable = false;
      }
      const prevSlot = SCRATCH_COURTYARD_DEDUP_MAP.get(dedupKey);
      if (prevSlot !== undefined) {
        SCRATCH_COURTYARD_DEDUP_SLOTS[prevSlot] = isVisibleWalkable ? cell : null;
        SCRATCH_COURTYARD_DEDUP_XY[prevSlot * 2] = normX;
        SCRATCH_COURTYARD_DEDUP_XY[prevSlot * 2 + 1] = normY;
      } else {
        const slot = SCRATCH_COURTYARD_DEDUP_SLOTS.length;
        SCRATCH_COURTYARD_DEDUP_MAP.set(dedupKey, slot);
        SCRATCH_COURTYARD_DEDUP_SLOTS.push(isVisibleWalkable ? cell : null);
        SCRATCH_COURTYARD_DEDUP_XY.push(normX, normY);
      }
    }
    let write = 0;
    const rawCount = SCRATCH_COURTYARD_DEDUP_SLOTS.length;
    for (let r = 0; r < rawCount; r += 1) {
      const cell = SCRATCH_COURTYARD_DEDUP_SLOTS[r];
      if (cell !== null && cell !== undefined) {
        SCRATCH_COURTYARD_DEDUP_CELLS.push(cell);
        if (write !== r) {
          SCRATCH_COURTYARD_DEDUP_XY[write * 2] = SCRATCH_COURTYARD_DEDUP_XY[r * 2] ?? 0;
          SCRATCH_COURTYARD_DEDUP_XY[write * 2 + 1] = SCRATCH_COURTYARD_DEDUP_XY[r * 2 + 1] ?? 0;
        }
        write += 1;
      }
    }
    SCRATCH_COURTYARD_DEDUP_XY.length = write * 2;
  } finally {
    SCRATCH_COURTYARD_DEDUP_MAP.clear();
    SCRATCH_COURTYARD_DEDUP_SLOTS.length = 0;
  }
  return SCRATCH_COURTYARD_DEDUP_CELLS.length;
}

function readSafeGridCell(
  gridCells: readonly (DungeonRenderCell | undefined)[],
  idx: number,
): DungeonRenderCell | undefined {
  try {
    return gridCells[idx];
  } catch {
    return undefined;
  }
}

function hasApronGridCell(
  gridCells: readonly (DungeonRenderCell | undefined)[],
  idx: number,
): boolean {
  const entry = readSafeGridCell(gridCells, idx);
  return entry !== undefined && entry !== null;
}

function hasApronLookupCell(
  safeCellLookup: AnyCellLookup,
  gx: number,
  gy: number,
  cellX: number,
  cellY: number,
): boolean {
  const byRounded = getCellFromLookup(safeCellLookup, gx, gy);
  if (byRounded !== undefined && byRounded !== null) {
    return true;
  }
  if (cellX !== gx || cellY !== gy) {
    const byRaw = getCellFromLookup(safeCellLookup, cellX, cellY);
    if (byRaw !== undefined && byRaw !== null) {
      return true;
    }
  }
  return false;
}

function resolveApronFallbackCell(
  cell: DungeonRenderCell,
  safeCellLookup: AnyCellLookup | null,
): DungeonRenderCell | undefined {
  if (safeCellLookup === null) {
    return cell;
  }
  let cellX = Number.NaN;
  let cellY = Number.NaN;
  try {
    cellX = cell.x;
    cellY = cell.y;
  } catch {
    return undefined;
  }
  if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
    return undefined;
  }
  const normX = cellX + 0;
  const normY = cellY + 0;
  const gx = Math.round(normX) + 0;
  const gy = Math.round(normY) + 0;
  if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
    return undefined;
  }
  const byRounded = getCellFromLookup(safeCellLookup, gx, gy);
  if (byRounded !== undefined && byRounded !== null) {
    return byRounded;
  }
  if (normX !== gx || normY !== gy) {
    const byRaw = getCellFromLookup(safeCellLookup, normX, normY);
    if (byRaw !== undefined && byRaw !== null) {
      return byRaw;
    }
  }
  return cell;
}

/**
 * Evaluates unchecked (`flag === 0`) off-screen apron candidates stashed in
 * `SCRATCH_STELE_MIST_WISPS` (stride 8: `[cx, cy, seedFrac, midAlpha, filAlpha, gx, gy, flag]`)
 * against on-screen non-dispelled visible walkable tiles in a single pass, then compacts
 * ONLY confirmed-reachable (`flag === 1`) entries in-place up to `MAX_STELE_MIST_EMITTERS`
 * so bounded scratch never overflows past 64 walled-off apron tiles while preserving strict
 * tier/scan priority ([WORLD-AUD-25.4]). Returns the count of confirmed-reachable entries kept.
 */
function compactReachableSteleMistOffscreenStash(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  vpW: number,
  vpH: number,
  reachX: number,
  cullReachY: number,
  steleBraziers: readonly SteleBrazierRenderItem[] | undefined,
  steleBraziersLen: number,
  dedupXY: readonly number[] | null = null,
): number {
  const offscreenStride = 8;
  const stashLen = SCRATCH_STELE_MIST_WISPS.length;
  if (stashLen === 0) {
    return 0;
  }

  let remainingUnmarked = 0;
  for (let s = 0; s < stashLen; s += offscreenStride) {
    if (SCRATCH_STELE_MIST_WISPS[s + 7] !== 1) {
      remainingUnmarked += 1;
    }
  }

  if (remainingUnmarked > 0) {
    for (let j = 0; j < visLen && remainingUnmarked > 0; j += 1) {
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const cell = visibleWalkableCells[j];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          !cell.walkable ||
          cell.fog !== 'visible'
        ) {
          continue;
        }
        cellX = dedupXY !== null ? (dedupXY[j * 2] ?? Number.NaN) : cell.x;
        cellY = dedupXY !== null ? (dedupXY[j * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const rx = originX + cellX * tileSize;
      const ry = originY + cellY * tileSize;
      const rxEnd = rx + tileSize;
      const ryEnd = ry + tileSize;
      if (
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        !Number.isFinite(rxEnd) ||
        !Number.isFinite(ryEnd)
      ) {
        continue;
      }
      if (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH) {
        continue;
      }
      if (
        rx >= reachX &&
        rxEnd <= vpW - reachX &&
        ry >= cullReachY &&
        ryEnd <= vpH - cullReachY
      ) {
        continue;
      }
      if (isTileDispelledByLitBrazier(Math.round(cellX), Math.round(cellY), steleBraziers, steleBraziersLen)) {
        continue;
      }
      const vRx = rx > 0 ? rx : 0;
      const vRxEnd = rxEnd < vpW ? rxEnd : vpW;
      const vRy = ry > 0 ? ry : 0;
      const vRyEnd = ryEnd < vpH ? ryEnd : vpH;
      for (let s = 0; s < stashLen; s += offscreenStride) {
        if (SCRATCH_STELE_MIST_WISPS[s + 7] === 1) {
          continue;
        }
        const ecx = SCRATCH_STELE_MIST_WISPS[s];
        const ecy = SCRATCH_STELE_MIST_WISPS[s + 1];
        if (ecx === undefined || ecy === undefined) {
          continue;
        }
        if (
          vRxEnd > ecx - reachX &&
          vRx < ecx + reachX &&
          vRyEnd > ecy - cullReachY &&
          vRy < ecy + cullReachY
        ) {
          SCRATCH_STELE_MIST_WISPS[s + 7] = 1;
          remainingUnmarked -= 1;
        }
      }
    }
  }

  const maxKeptLen = MAX_STELE_MIST_EMITTERS * offscreenStride;
  let writeIdx = 0;
  for (let s = 0; s < stashLen && writeIdx < maxKeptLen; s += offscreenStride) {
    if (SCRATCH_STELE_MIST_WISPS[s + 7] !== 1) {
      continue;
    }
    const ecx = SCRATCH_STELE_MIST_WISPS[s];
    const ecy = SCRATCH_STELE_MIST_WISPS[s + 1];
    const seedFrac = SCRATCH_STELE_MIST_WISPS[s + 2];
    const midAlpha = SCRATCH_STELE_MIST_WISPS[s + 3];
    const filAlpha = SCRATCH_STELE_MIST_WISPS[s + 4];
    const egx = SCRATCH_STELE_MIST_WISPS[s + 5];
    const egy = SCRATCH_STELE_MIST_WISPS[s + 6];
    if (
      ecx === undefined ||
      ecy === undefined ||
      seedFrac === undefined ||
      midAlpha === undefined ||
      filAlpha === undefined ||
      egx === undefined ||
      egy === undefined
    ) {
      continue;
    }
    if (writeIdx !== s) {
      SCRATCH_STELE_MIST_WISPS[writeIdx] = ecx;
      SCRATCH_STELE_MIST_WISPS[writeIdx + 1] = ecy;
      SCRATCH_STELE_MIST_WISPS[writeIdx + 2] = seedFrac;
      SCRATCH_STELE_MIST_WISPS[writeIdx + 3] = midAlpha;
      SCRATCH_STELE_MIST_WISPS[writeIdx + 4] = filAlpha;
      SCRATCH_STELE_MIST_WISPS[writeIdx + 5] = egx;
      SCRATCH_STELE_MIST_WISPS[writeIdx + 6] = egy;
      SCRATCH_STELE_MIST_WISPS[writeIdx + 7] = 1;
    }
    writeIdx += offscreenStride;
  }
  SCRATCH_STELE_MIST_WISPS.length = writeIdx;
  return writeIdx / offscreenStride;
}

function tryStashSteleMistOffscreenCandidate(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  vpW: number,
  vpH: number,
  reachX: number,
  cullReachY: number,
  steleBraziers: readonly SteleBrazierRenderItem[] | undefined,
  steleBraziersLen: number,
  cx: number,
  cy: number,
  seedFrac: number,
  midAlpha: number,
  filAlpha: number,
  gx: number,
  gy: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  dedupXY: readonly number[] | null = null,
): number {
  let confirmed = confirmedReachableOffscreen;
  if (confirmed >= MAX_STELE_MIST_EMITTERS) {
    return confirmed;
  }
  if (SCRATCH_STELE_MIST_WISPS.length >= maxOffscreenStashLen) {
    confirmed = compactReachableSteleMistOffscreenStash(
      visibleWalkableCells,
      visLen,
      originX,
      originY,
      tileSize,
      vpW,
      vpH,
      reachX,
      cullReachY,
      steleBraziers,
      steleBraziersLen,
      dedupXY,
    );
  }
  if (
    confirmed < MAX_STELE_MIST_EMITTERS &&
    SCRATCH_STELE_MIST_WISPS.length < maxOffscreenStashLen
  ) {
    SCRATCH_STELE_MIST_WISPS.push(cx, cy, seedFrac, midAlpha, filAlpha, gx, gy, 0);
  }
  return confirmed;
}

function tryCollectSteleMistApronCell(
  cell: DungeonRenderCell | undefined,
  requireFocalMarker: boolean,
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  vpW: number,
  vpH: number,
  reachX: number,
  cullReachY: number,
  reachY: number,
  steleBraziers: readonly SteleBrazierRenderItem[] | undefined,
  steleBraziersLen: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  dedupXY: readonly number[] | null = null,
): number {
  let cellX = Number.NaN;
  let cellY = Number.NaN;
  try {
    if (
      cell === undefined ||
      cell === null ||
      typeof cell !== 'object' ||
      !cell.walkable ||
      cell.fog !== 'visible'
    ) {
      return confirmedReachableOffscreen;
    }
    if (requireFocalMarker) {
      const marker = readSafeEffectiveOverlayMarker(cell);
      if (
        marker !== 'sanctuary' &&
        marker !== 'relic' &&
        marker !== 'vault' &&
        marker !== 'altar' &&
        marker !== 'exit' &&
        marker !== 'entrance'
      ) {
        return confirmedReachableOffscreen;
      }
    }
    cellX = cell.x;
    cellY = cell.y;
  } catch {
    return confirmedReachableOffscreen;
  }
  if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
    return confirmedReachableOffscreen;
  }
  const gx = Math.round(cellX);
  const gy = Math.round(cellY);
  if (!requireFocalMarker && (((gx + gy * 2) % 5) + 5) % 5 !== 0) {
    return confirmedReachableOffscreen;
  }
  if (isTileDispelledByLitBrazier(gx, gy, steleBraziers, steleBraziersLen)) {
    return confirmedReachableOffscreen;
  }
  const rx = originX + cellX * tileSize;
  const ry = originY + cellY * tileSize;
  const rxEnd = rx + tileSize;
  const ryEnd = ry + tileSize;
  const cx = originX + (cellX + 0.5) * tileSize;
  const cy = originY + (cellY + 0.5) * tileSize;
  if (
    !Number.isFinite(rx) ||
    !Number.isFinite(ry) ||
    !Number.isFinite(rxEnd) ||
    !Number.isFinite(ryEnd) ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(cx - reachX) ||
    !Number.isFinite(cx + reachX) ||
    !Number.isFinite(cy - reachY) ||
    !Number.isFinite(cy + reachY)
  ) {
    return confirmedReachableOffscreen;
  }
  if (rxEnd > 0 && rx < vpW && ryEnd > 0 && ry < vpH) {
    return confirmedReachableOffscreen;
  }
  if (cx + reachX <= 0 || cx - reachX >= vpW || cy + cullReachY <= 0 || cy - cullReachY >= vpH) {
    return confirmedReachableOffscreen;
  }
  for (let k = 0; k < SCRATCH_STELE_MIST_EMITTERS.length; k += STELE_MIST_EMITTER_STRIDE) {
    if (
      SCRATCH_STELE_MIST_EMITTERS[k + 5] === gx &&
      SCRATCH_STELE_MIST_EMITTERS[k + 6] === gy
    ) {
      return confirmedReachableOffscreen;
    }
  }
  const offscreenStride = 8;
  for (let k = 0; k < SCRATCH_STELE_MIST_WISPS.length; k += offscreenStride) {
    if (SCRATCH_STELE_MIST_WISPS[k + 5] === gx && SCRATCH_STELE_MIST_WISPS[k + 6] === gy) {
      return confirmedReachableOffscreen;
    }
  }
  const seedFrac =
    (hashGridSeed(PHASE_SEED_STELE_MIST, PHASE_SEED_STELE_MIST_STR, gx, gy) % 1000) / 1000;
  return tryStashSteleMistOffscreenCandidate(
    visibleWalkableCells,
    visLen,
    originX,
    originY,
    tileSize,
    vpW,
    vpH,
    reachX,
    cullReachY,
    steleBraziers,
    steleBraziersLen,
    cx,
    cy,
    seedFrac,
    requireFocalMarker ? STELE_MIST_FOCAL_MID_PEAK_ALPHA : STELE_MIST_AMBIENT_MID_PEAK_ALPHA,
    requireFocalMarker
      ? STELE_MIST_FOCAL_FILAMENT_PEAK_ALPHA
      : STELE_MIST_AMBIENT_FILAMENT_PEAK_ALPHA,
    gx,
    gy,
    maxOffscreenStashLen,
    confirmedReachableOffscreen,
    dedupXY,
  );
}

function scanSteleMistApronCells(
  requireFocalMarker: boolean,
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  vpW: number,
  vpH: number,
  reachX: number,
  cullReachY: number,
  reachY: number,
  steleBraziers: readonly SteleBrazierRenderItem[] | undefined,
  steleBraziersLen: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  useGridLookup: boolean,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  hasValidApronBounds: boolean,
  minApronGx: number,
  maxApronGx: number,
  minApronGy: number,
  maxApronGy: number,
  hasInnerSkip: boolean,
  innerMinGx: number,
  innerMaxGx: number,
  innerMinGy: number,
  innerMaxGy: number,
  useCellLookup: boolean,
  safeCellLookup: AnyCellLookup | null,
  safeLookupMap: ReadonlyMap<number | string, DungeonRenderCell> | null,
  useAllCells: boolean,
  allCells: readonly DungeonRenderCell[] | null,
  allCellsLen: number,
  dedupXY: readonly number[] | null = null,
): number {
  let confirmed = confirmedReachableOffscreen;
  let cellLookupScanFailed = false;
  if (useGridLookup && gridCells !== null) {
    if (hasValidApronBounds) {
      for (
        let gy = minApronGy;
        gy <= maxApronGy && confirmed < MAX_STELE_MIST_EMITTERS;
        gy += 1
      ) {
        const rowOff = gy * gridWidth;
        const skipRow = hasInnerSkip && gy >= innerMinGy && gy <= innerMaxGy;
        for (
          let gx = minApronGx;
          gx <= maxApronGx && confirmed < MAX_STELE_MIST_EMITTERS;
          gx += 1
        ) {
          if (skipRow && gx === innerMinGx) {
            gx = innerMaxGx;
            continue;
          }
          confirmed = tryCollectSteleMistApronCell(
            readSafeGridCell(gridCells, rowOff + gx),
            requireFocalMarker,
            visibleWalkableCells,
            visLen,
            originX,
            originY,
            tileSize,
            vpW,
            vpH,
            reachX,
            cullReachY,
            reachY,
            steleBraziers,
            steleBraziersLen,
            maxOffscreenStashLen,
            confirmed,
            dedupXY,
          );
        }
      }
    }
  } else if (useCellLookup && safeLookupMap !== null) {
    const iter = getSafeMapValuesIterable(safeLookupMap);
    if (iter !== null) {
      const stashStartLen = SCRATCH_STELE_MIST_WISPS.length;
      const confirmedStart = confirmed;
      if (populateApronLookupFromIterable(iter)) {
        try {
          for (const cell of SCRATCH_APRON_ALL_CELLS_LOOKUP.values()) {
            if (confirmed >= MAX_STELE_MIST_EMITTERS) {
              break;
            }
            confirmed = tryCollectSteleMistApronCell(
              cell,
              requireFocalMarker,
              visibleWalkableCells,
              visLen,
              originX,
              originY,
              tileSize,
              vpW,
              vpH,
              reachX,
              cullReachY,
              reachY,
              steleBraziers,
              steleBraziersLen,
              maxOffscreenStashLen,
              confirmed,
              dedupXY,
            );
          }
        } catch {
          SCRATCH_STELE_MIST_WISPS.length = stashStartLen;
          confirmed = confirmedStart;
          cellLookupScanFailed = true;
        } finally {
          SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
        }
      } else {
        SCRATCH_STELE_MIST_WISPS.length = stashStartLen;
        confirmed = confirmedStart;
        cellLookupScanFailed = true;
      }
    } else {
      cellLookupScanFailed = true;
    }
  }
  if (!useGridLookup && (useAllCells || cellLookupScanFailed)) {
    if (allCells !== null && allCellsLen > 0) {
      if (!useAllCells) {
        populateApronAllCellsLookup(allCells, allCellsLen);
      }
      try {
        for (const cell of SCRATCH_APRON_ALL_CELLS_LOOKUP.values()) {
          if (confirmed >= MAX_STELE_MIST_EMITTERS) {
            break;
          }
          confirmed = tryCollectSteleMistApronCell(
            cellLookupScanFailed ? resolveApronFallbackCell(cell, safeCellLookup) : cell,
            requireFocalMarker,
            visibleWalkableCells,
            visLen,
            originX,
            originY,
            tileSize,
            vpW,
            vpH,
            reachX,
            cullReachY,
            reachY,
            steleBraziers,
            steleBraziersLen,
            maxOffscreenStashLen,
            confirmed,
            dedupXY,
          );
        }
      } finally {
        if (!useAllCells) {
          SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
        }
      }
    } else if (cellLookupScanFailed) {
      if (visLen > 0) {
        populateApronAllCellsLookup(visibleWalkableCells, visLen, dedupXY);
        try {
          for (const cell of SCRATCH_APRON_ALL_CELLS_LOOKUP.values()) {
            if (confirmed >= MAX_STELE_MIST_EMITTERS) {
              break;
            }
            confirmed = tryCollectSteleMistApronCell(
              resolveApronFallbackCell(cell, safeCellLookup),
              requireFocalMarker,
              visibleWalkableCells,
              visLen,
              originX,
              originY,
              tileSize,
              vpW,
              vpH,
              reachX,
              cullReachY,
              reachY,
              steleBraziers,
              steleBraziersLen,
              maxOffscreenStashLen,
              confirmed,
              dedupXY,
            );
          }
        } finally {
          SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
        }
      }
    }
  }
  return confirmed;
}

function tryEmitSteleMistMatchedCell(
  cellX: number,
  cellY: number,
  gx: number,
  gy: number,
  midAlpha: number,
  filAlpha: number,
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  reachX: number,
  cullReachY: number,
  reachY: number,
  steleBraziers: readonly SteleBrazierRenderItem[] | undefined,
  steleBraziersLen: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  dedupXY: readonly number[] | null = null,
): number {
  const rx = originX + cellX * tileSize;
  const ry = originY + cellY * tileSize;
  const rxEnd = rx + tileSize;
  const ryEnd = ry + tileSize;
  const cx = originX + (cellX + 0.5) * tileSize;
  const cy = originY + (cellY + 0.5) * tileSize;
  const inBounds =
    Number.isFinite(rx) &&
    Number.isFinite(ry) &&
    Number.isFinite(rxEnd) &&
    Number.isFinite(ryEnd) &&
    Number.isFinite(cx) &&
    Number.isFinite(cy) &&
    Number.isFinite(cx - reachX) &&
    Number.isFinite(cx + reachX) &&
    Number.isFinite(cy - reachY) &&
    Number.isFinite(cy + reachY) &&
    (!hasViewportBounds ||
      (cx + reachX > 0 && cx - reachX < vpW && cy + cullReachY > 0 && cy - cullReachY < vpH));
  if (!inBounds) {
    return confirmedReachableOffscreen;
  }
  const seedFrac =
    (hashGridSeed(PHASE_SEED_STELE_MIST, PHASE_SEED_STELE_MIST_STR, gx, gy) % 1000) / 1000;
  const isOnScreenTile = !hasViewportBounds || (rxEnd > 0 && rx < vpW && ryEnd > 0 && ry < vpH);
  if (isOnScreenTile) {
    SCRATCH_STELE_MIST_EMITTERS.push(cx, cy, seedFrac, midAlpha, filAlpha, gx, gy);
    return confirmedReachableOffscreen;
  }
  return tryStashSteleMistOffscreenCandidate(
    visibleWalkableCells,
    visLen,
    originX,
    originY,
    tileSize,
    vpW,
    vpH,
    reachX,
    cullReachY,
    steleBraziers,
    steleBraziersLen,
    cx,
    cy,
    seedFrac,
    midAlpha,
    filAlpha,
    gx,
    gy,
    maxOffscreenStashLen,
    confirmedReachableOffscreen,
    dedupXY,
  );
}

function tryCollectSteleMistCoordCell(
  targetGx: number,
  targetGy: number,
  midAlpha: number,
  filAlpha: number,
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  reachX: number,
  cullReachY: number,
  reachY: number,
  steleBraziers: readonly SteleBrazierRenderItem[] | undefined,
  steleBraziersLen: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  useFullGridApron: boolean,
  useGridLookup: boolean,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  useCellLookup: boolean,
  safeCellLookup: AnyCellLookup | null,
  safeLookupMap: ReadonlyMap<number | string, DungeonRenderCell> | null,
  useAllCells: boolean,
  allCells: readonly DungeonRenderCell[] | null,
  allCellsLen: number,
  dedupXY: readonly number[] | null = null,
): number {
  if (!useFullGridApron) {
    for (let j = visLen - 1; j >= 0; j -= 1) {
      let cell: DungeonRenderCell | undefined;
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        cell = visibleWalkableCells[j];
        if (cell === undefined || cell === null || typeof cell !== 'object') {
          continue;
        }
        cellX = dedupXY !== null ? (dedupXY[j * 2] ?? Number.NaN) : cell.x;
        cellY = dedupXY !== null ? (dedupXY[j * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (
        !Number.isFinite(cellX) ||
        !Number.isFinite(cellY) ||
        Math.round(cellX) !== targetGx ||
        Math.round(cellY) !== targetGy
      ) {
        continue;
      }
      let isVisibleWalkable = false;
      try {
        isVisibleWalkable = Boolean(cell.walkable) && cell.fog === 'visible';
      } catch {
        isVisibleWalkable = false;
      }
      if (!isVisibleWalkable) {
        return confirmedReachableOffscreen;
      }
      return tryEmitSteleMistMatchedCell(
        cellX,
        cellY,
        targetGx,
        targetGy,
        midAlpha,
        filAlpha,
        visibleWalkableCells,
        visLen,
        originX,
        originY,
        tileSize,
        hasViewportBounds,
        vpW,
        vpH,
        reachX,
        cullReachY,
        reachY,
        steleBraziers,
        steleBraziersLen,
        maxOffscreenStashLen,
        confirmedReachableOffscreen,
        dedupXY,
      );
    }
    return confirmedReachableOffscreen;
  }

  let directCell: DungeonRenderCell | undefined;
  let cellLookupFailed = false;
  if (useGridLookup && gridCells !== null) {
    if (
      targetGx >= 0 &&
      targetGx < gridWidth &&
      targetGy >= 0 &&
      targetGy < gridHeight
    ) {
      directCell = readSafeGridCell(gridCells, targetGy * gridWidth + targetGx);
    }
  } else if (useCellLookup && safeCellLookup !== null && safeLookupMap !== null) {
    directCell = getCellFromLookup(safeCellLookup, targetGx, targetGy);
    if (directCell === undefined) {
      const iter = getSafeMapValuesIterable(safeLookupMap);
      if (iter !== null) {
        let matchedCandidate: DungeonRenderCell | undefined;
        let matchedX = Number.NaN;
        let matchedY = Number.NaN;
        try {
          for (const candidate of iter) {
            if (candidate === undefined || candidate === null || typeof candidate !== 'object') {
              continue;
            }
            let candX = Number.NaN;
            let candY = Number.NaN;
            try {
              candX = candidate.x;
              candY = candidate.y;
            } catch {
              continue;
            }
            if (
              Number.isFinite(candX) &&
              Number.isFinite(candY) &&
              Math.round(candX) === targetGx &&
              Math.round(candY) === targetGy
            ) {
              matchedCandidate = candidate;
              matchedX = candX;
              matchedY = candY;
            }
          }
        } catch {
          cellLookupFailed = true;
        }
        if (!cellLookupFailed) {
          if (matchedCandidate === undefined) {
            return confirmedReachableOffscreen;
          }
          let isVisibleWalkable = false;
          try {
            isVisibleWalkable =
              Boolean(matchedCandidate.walkable) && matchedCandidate.fog === 'visible';
          } catch {
            isVisibleWalkable = false;
          }
          if (!isVisibleWalkable) {
            return confirmedReachableOffscreen;
          }
          return tryEmitSteleMistMatchedCell(
            matchedX,
            matchedY,
            targetGx,
            targetGy,
            midAlpha,
            filAlpha,
            visibleWalkableCells,
            visLen,
            originX,
            originY,
            tileSize,
            hasViewportBounds,
            vpW,
            vpH,
            reachX,
            cullReachY,
            reachY,
            steleBraziers,
            steleBraziersLen,
            maxOffscreenStashLen,
            confirmedReachableOffscreen,
            dedupXY,
          );
        }
      } else {
        cellLookupFailed = true;
      }
    }
  }
  if (!useGridLookup && directCell === undefined && (useAllCells || cellLookupFailed)) {
    if (allCells !== null && allCellsLen > 0) {
      for (let j = allCellsLen - 1; j >= 0; j -= 1) {
        let candidate: DungeonRenderCell | undefined;
        let candX = Number.NaN;
        let candY = Number.NaN;
        try {
          candidate = allCells[j];
          if (candidate === undefined || candidate === null || typeof candidate !== 'object') {
            continue;
          }
          candX = candidate.x;
          candY = candidate.y;
        } catch {
          continue;
        }
        if (
          Number.isFinite(candX) &&
          Number.isFinite(candY) &&
          Math.round(candX) === targetGx &&
          Math.round(candY) === targetGy
        ) {
          let isVisibleWalkable = false;
          try {
            isVisibleWalkable = Boolean(candidate.walkable) && candidate.fog === 'visible';
          } catch {
            isVisibleWalkable = false;
          }
          if (!isVisibleWalkable) {
            return confirmedReachableOffscreen;
          }
          return tryEmitSteleMistMatchedCell(
            candX,
            candY,
            targetGx,
            targetGy,
            midAlpha,
            filAlpha,
            visibleWalkableCells,
            visLen,
            originX,
            originY,
            tileSize,
            hasViewportBounds,
            vpW,
            vpH,
            reachX,
            cullReachY,
            reachY,
            steleBraziers,
            steleBraziersLen,
            maxOffscreenStashLen,
            confirmedReachableOffscreen,
            dedupXY,
          );
        }
      }
      return confirmedReachableOffscreen;
    }
    if (cellLookupFailed) {
      for (let j = visLen - 1; j >= 0; j -= 1) {
        let cell: DungeonRenderCell | undefined;
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        try {
          cell = visibleWalkableCells[j];
          if (cell === undefined || cell === null || typeof cell !== 'object') {
            continue;
          }
          cellX = dedupXY !== null ? (dedupXY[j * 2] ?? Number.NaN) : cell.x;
          cellY = dedupXY !== null ? (dedupXY[j * 2 + 1] ?? Number.NaN) : cell.y;
        } catch {
          continue;
        }
        if (
          Number.isFinite(cellX) &&
          Number.isFinite(cellY) &&
          Math.round(cellX) === targetGx &&
          Math.round(cellY) === targetGy
        ) {
          let isVisibleWalkable = false;
          try {
            isVisibleWalkable = Boolean(cell.walkable) && cell.fog === 'visible';
          } catch {
            isVisibleWalkable = false;
          }
          if (!isVisibleWalkable) {
            return confirmedReachableOffscreen;
          }
          return tryEmitSteleMistMatchedCell(
            cellX,
            cellY,
            targetGx,
            targetGy,
            midAlpha,
            filAlpha,
            visibleWalkableCells,
            visLen,
            originX,
            originY,
            tileSize,
            hasViewportBounds,
            vpW,
            vpH,
            reachX,
            cullReachY,
            reachY,
            steleBraziers,
            steleBraziersLen,
            maxOffscreenStashLen,
            confirmedReachableOffscreen,
            dedupXY,
          );
        }
      }
      return confirmedReachableOffscreen;
    }
  }

  if (directCell === undefined || directCell === null || typeof directCell !== 'object') {
    return confirmedReachableOffscreen;
  }
  let isDirectVisibleWalkable = false;
  let cellX = Number.NaN;
  let cellY = Number.NaN;
  try {
    isDirectVisibleWalkable = Boolean(directCell.walkable) && directCell.fog === 'visible';
    if (isDirectVisibleWalkable) {
      cellX = directCell.x;
      cellY = directCell.y;
    }
  } catch {
    return confirmedReachableOffscreen;
  }
  if (
    !isDirectVisibleWalkable ||
    !Number.isFinite(cellX) ||
    !Number.isFinite(cellY) ||
    Math.round(cellX) !== targetGx ||
    Math.round(cellY) !== targetGy
  ) {
    return confirmedReachableOffscreen;
  }
  return tryEmitSteleMistMatchedCell(
    cellX,
    cellY,
    targetGx,
    targetGy,
    midAlpha,
    filAlpha,
    visibleWalkableCells,
    visLen,
    originX,
    originY,
    tileSize,
    hasViewportBounds,
    vpW,
    vpH,
    reachX,
    cullReachY,
    reachY,
    steleBraziers,
    steleBraziersLen,
    maxOffscreenStashLen,
    confirmedReachableOffscreen,
    dedupXY,
  );
}

/**
 * Renders 2F「残碑回廊」restrained live cold silver-jade horizontal mist ribbons and
 * gossamer core filaments clipped strictly to visible walkable tiles, drifting smoothly
 * from visible braziers, cloister landmarks (`sanctuary`, `relic`, `vault`, `altar`,
 * `exit`, `entrance`), the player tile, and sparse deterministic corridor/room anchors
 * with zero per-frame heap allocations, dual-pass style batching (<= 2 style writes/frame),
 * horizontal run-length clip merging, and zero `withAlpha()` cache churn.
 */
export function drawSteleCloisterMistDriftOverlay(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  playerX?: number,
  playerY?: number,
  viewportWidth?: number,
  viewportHeight?: number,
  steleBraziers?: readonly SteleBrazierRenderItem[],
  gridCells?: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth?: number,
  gridHeight?: number,
  cellLookup?: ReadonlyMap<string, DungeonRenderCell> | null,
  allCells?: readonly DungeonRenderCell[] | null,
): void {
  drawSteleCloisterMistDriftOverlayInternal(
    ctx,
    visibleWalkableCells,
    originX,
    originY,
    tileSize,
    theme,
    t,
    playerX,
    playerY,
    viewportWidth,
    viewportHeight,
    steleBraziers,
    gridCells ?? null,
    gridWidth ?? 0,
    gridHeight ?? 0,
    sanitizePublicCellLookup(cellLookup),
    allCells ?? null,
    false,
  );
}

function drawSteleCloisterMistDriftOverlayInternal(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  playerX: number | undefined,
  playerY: number | undefined,
  viewportWidth: number | undefined,
  viewportHeight: number | undefined,
  steleBraziers: readonly SteleBrazierRenderItem[] | undefined,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  allCells: readonly DungeonRenderCell[] | null,
  fromViewport: boolean,
): void {
  if (
    !hasBasicCanvasCtx(ctx) ||
    typeof ctx.closePath !== 'function' ||
    theme === null ||
    theme === undefined ||
    typeof theme !== 'object'
  ) {
    return;
  }
  let themeFloor: unknown;
  let themeAccentMid: unknown;
  let themeAccentBright: unknown;
  try {
    themeFloor = theme.floor;
    const palette = theme.palette;
    if (palette === null || palette === undefined || typeof palette !== 'object') {
      return;
    }
    themeAccentMid = palette.accentMid;
    themeAccentBright = palette.accentBright;
  } catch {
    return;
  }
  const visLen = readSafeCellListLength(visibleWalkableCells);
  if (
    themeFloor !== 2 ||
    typeof themeAccentMid !== 'string' ||
    themeAccentMid.length === 0 ||
    typeof themeAccentBright !== 'string' ||
    themeAccentBright.length === 0 ||
    visLen === 0 ||
    !Number.isFinite(tileSize) ||
    tileSize < 12 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }
  const steleBraziersLen = readSafeCellListLength(steleBraziers);

  const maxDriftX = tileSize * 0.42;
  const maxDriftY = tileSize * 0.08;
  const maxRibbonRx = tileSize * 0.38;
  const maxRibbonRy = tileSize * 0.085;
  const filamentLineWidth = Math.max(0.85, (tileSize / TILE_METRICS.size) * 1.45);
  const reachX = maxDriftX + maxRibbonRx;
  const cullReachY =
    tileSize * 0.25 + maxDriftY + maxRibbonRy * 1.33 + filamentLineWidth * 0.5;
  const reachY = tileSize * 0.28 + maxDriftY + maxRibbonRy * 1.6 + filamentLineWidth;
  if (
    !Number.isFinite(maxDriftX) ||
    maxDriftX <= 0 ||
    !Number.isFinite(maxDriftY) ||
    maxDriftY <= 0 ||
    !Number.isFinite(maxRibbonRx) ||
    maxRibbonRx <= 0 ||
    !Number.isFinite(maxRibbonRy) ||
    maxRibbonRy <= 0 ||
    !Number.isFinite(filamentLineWidth) ||
    filamentLineWidth <= 0 ||
    !Number.isFinite(reachX) ||
    reachX <= 0 ||
    !Number.isFinite(cullReachY) ||
    cullReachY <= 0 ||
    !Number.isFinite(reachY) ||
    reachY <= 0
  ) {
    return;
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const safeT = normalizeTime(t);
  const vpW =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : 0;
  const vpH =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : 0;
  const hasViewportBounds = vpW > 0 && vpH > 0;
  const useGridLookup = hasSafeGridCells(gridCells, gridWidth, gridHeight);
  const safeCellLookup = !useGridLookup ? resolveSafeCellLookup(cellLookup) : null;
  const safeLookupMap =
    safeCellLookup !== null ? resolveSafeIterableLookupMap(safeCellLookup) : null;
  const useCellLookup = safeCellLookup !== null && safeLookupMap !== null;
  const allCellsLen = !useGridLookup ? readSafeCellListLength(allCells) : 0;
  const useAllCells = !useGridLookup && !useCellLookup && allCellsLen > 0;
  const useFullGridApron = hasViewportBounds && (useGridLookup || useCellLookup || useAllCells);

  let hasValidApronBounds = false;
  let minApronGx = 0;
  let maxApronGx = -1;
  let minApronGy = 0;
  let maxApronGy = -1;
  let hasInnerSkip = false;
  let innerMinGx = 0;
  let innerMaxGx = -1;
  let innerMinGy = 0;
  let innerMaxGy = -1;
  if (useFullGridApron && useGridLookup) {
    const reachTilesX = reachX / tileSize;
    const reachTilesY = cullReachY / tileSize;
    const negOriginTileX = -originX / tileSize;
    const negOriginTileY = -originY / tileSize;
    const vpTilesX = vpW / tileSize;
    const vpTilesY = vpH / tileSize;
    const rawMinGx = Math.floor(negOriginTileX - reachTilesX - 0.5);
    const rawMaxGx = Math.ceil(vpTilesX + negOriginTileX + reachTilesX - 0.5);
    const rawMinGy = Math.floor(negOriginTileY - reachTilesY - 0.5);
    const rawMaxGy = Math.ceil(vpTilesY + negOriginTileY + reachTilesY - 0.5);
    if (
      Number.isFinite(rawMinGx) &&
      Number.isFinite(rawMaxGx) &&
      Number.isFinite(rawMinGy) &&
      Number.isFinite(rawMaxGy)
    ) {
      minApronGx = rawMinGx > 0 ? rawMinGx : 0;
      maxApronGx = rawMaxGx < gridWidth - 1 ? rawMaxGx : gridWidth - 1;
      minApronGy = rawMinGy > 0 ? rawMinGy : 0;
      maxApronGy = rawMaxGy < gridHeight - 1 ? rawMaxGy : gridHeight - 1;
      if (minApronGx <= maxApronGx && minApronGy <= maxApronGy) {
        hasValidApronBounds = true;
        const rawInnerMinGx = Math.floor(negOriginTileX) + 1;
        const rawInnerMaxGx = Math.ceil(vpTilesX + negOriginTileX) - 2;
        const rawInnerMinGy = Math.floor(negOriginTileY) + 1;
        const rawInnerMaxGy = Math.ceil(vpTilesY + negOriginTileY) - 2;
        if (
          Number.isFinite(rawInnerMinGx) &&
          Number.isFinite(rawInnerMaxGx) &&
          Number.isFinite(rawInnerMinGy) &&
          Number.isFinite(rawInnerMaxGy)
        ) {
          innerMinGx = rawInnerMinGx > minApronGx ? rawInnerMinGx : minApronGx;
          innerMaxGx = rawInnerMaxGx < maxApronGx ? rawInnerMaxGx : maxApronGx;
          innerMinGy = rawInnerMinGy > minApronGy ? rawInnerMinGy : minApronGy;
          innerMaxGy = rawInnerMaxGy < maxApronGy ? rawInnerMaxGy : maxApronGy;
          hasInnerSkip =
            innerMinGx <= innerMaxGx &&
            innerMinGy <= innerMaxGy &&
            originX + innerMinGx * tileSize > 0 &&
            originX + innerMaxGx * tileSize < vpW &&
            originY + innerMinGy * tileSize > 0 &&
            originY + innerMaxGy * tileSize < vpH;
        }
      }
    }
  }

  const maxFlatLen = MAX_STELE_MIST_EMITTERS * STELE_MIST_EMITTER_STRIDE;
  // Flat stride for off-screen apron spill-in candidates temporarily stashed in SCRATCH_STELE_MIST_WISPS
  // before Step 5: [cx, cy, seedFrac, peakMidAlpha, peakFilamentAlpha, gx, gy, reachableFlag].
  const offscreenStride = 8;
  const maxOffscreenStashLen = MAX_STELE_MIST_EMITTERS * 8 * offscreenStride;
  let confirmedReachableOffscreen = 0;

  SCRATCH_STELE_MIST_EMITTERS.length = 0;
  SCRATCH_STELE_MIST_WISPS.length = 0;
  SCRATCH_STELE_MIST_CLIP_CELLS.length = 0;

  try {
    const needsVisibleDedup = !fromViewport && visLen > 1;
    const effectiveCells: readonly DungeonRenderCell[] = needsVisibleDedup
      ? SCRATCH_COURTYARD_DEDUP_CELLS
      : visibleWalkableCells;
    const effectiveLen = needsVisibleDedup
      ? buildOverlayLastWinsVisibleCells(visibleWalkableCells, visLen)
      : visLen;
    const effectiveDedupXY: readonly number[] | null = needsVisibleDedup
      ? SCRATCH_COURTYARD_DEDUP_XY
      : null;
    if (effectiveLen === 0) {
      return;
    }

    if (useFullGridApron && useAllCells && allCells !== null) {
      populateApronAllCellsLookup(allCells, allCellsLen);
    }
    // 1. Collect visible non-burning stele braziers first ('unlit' / 'spent' / expired 'lit' with turnsRemaining <= 0).
    //    Active burning ('lit') braziers dispel cold mist with warm flame and are skipped across all emitter tiers ([WORLD-AUD-16.1]).
    //    Strictly on-screen tiles fill SCRATCH_STELE_MIST_EMITTERS directly; off-screen apron spill-in candidates
    //    are stashed in SCRATCH_STELE_MIST_WISPS so walled-off apron tiles can never starve on-screen emitters ([WORLD-AUD-23.4], [WORLD-AUD-27.1]).
    if (steleBraziers !== undefined && steleBraziers !== null && steleBraziersLen > 0) {
      for (
        let i = 0;
        i < steleBraziersLen && SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen;
        i += 1
      ) {
        let brazier: SteleBrazierRenderItem | undefined;
        let bgx = Number.NaN;
        let bgy = Number.NaN;
        let effectiveState: SteleBrazierRenderState | null = null;
        try {
          brazier = steleBraziers[i];
          if (brazier === undefined || brazier === null || typeof brazier !== 'object') {
            continue;
          }
          effectiveState = resolveEffectiveSteleBrazierState(
            brazier.state,
            brazier.turnsRemaining,
          );
          if (effectiveState === null || effectiveState === 'lit') {
            continue;
          }
          bgx = brazier.x;
          bgy = brazier.y;
        } catch {
          continue;
        }
        if (!Number.isInteger(bgx) || !Number.isInteger(bgy)) {
          continue;
        }
        if (isTileDispelledByLitBrazier(bgx, bgy, steleBraziers, steleBraziersLen)) {
          continue;
        }
        let duplicate = false;
        for (let k = 0; k < SCRATCH_STELE_MIST_EMITTERS.length; k += STELE_MIST_EMITTER_STRIDE) {
          if (
            SCRATCH_STELE_MIST_EMITTERS[k + 5] === bgx &&
            SCRATCH_STELE_MIST_EMITTERS[k + 6] === bgy
          ) {
            duplicate = true;
            break;
          }
        }
        if (!duplicate) {
          for (let k = 0; k < SCRATCH_STELE_MIST_WISPS.length; k += offscreenStride) {
            if (
              SCRATCH_STELE_MIST_WISPS[k + 5] === bgx &&
              SCRATCH_STELE_MIST_WISPS[k + 6] === bgy
            ) {
              duplicate = true;
              break;
            }
          }
        }
        if (duplicate) {
          continue;
        }
        confirmedReachableOffscreen = tryCollectSteleMistCoordCell(
          bgx,
          bgy,
          STELE_MIST_FOCAL_MID_PEAK_ALPHA,
          STELE_MIST_FOCAL_FILAMENT_PEAK_ALPHA,
          effectiveCells,
          effectiveLen,
          originX,
          originY,
          tileSize,
          hasViewportBounds,
          vpW,
          vpH,
          reachX,
          cullReachY,
          reachY,
          steleBraziers,
          steleBraziersLen,
          maxOffscreenStashLen,
          confirmedReachableOffscreen,
          useFullGridApron,
          useGridLookup,
          gridCells,
          gridWidth,
          gridHeight,
          useCellLookup,
          safeCellLookup,
          safeLookupMap,
          useAllCells,
          allCells,
          allCellsLen,
          effectiveDedupXY,
        );
      }
    }

    // 2. Visible walkable 2F focal landmark tiles ('sanctuary' | 'relic' | 'vault' | 'altar' | 'exit' | 'entrance').
    for (
      let i = 0;
      i < effectiveLen && SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen;
      i += 1
    ) {
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const cell = effectiveCells[i];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          !cell.walkable ||
          cell.fog !== 'visible'
        ) {
          continue;
        }
        const marker = readSafeEffectiveOverlayMarker(cell);
        if (
          marker !== 'sanctuary' &&
          marker !== 'relic' &&
          marker !== 'vault' &&
          marker !== 'altar' &&
          marker !== 'exit' &&
          marker !== 'entrance'
        ) {
          continue;
        }
        cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN) : cell.x;
        cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const gx = Math.round(cellX);
      const gy = Math.round(cellY);
      if (isTileDispelledByLitBrazier(gx, gy, steleBraziers, steleBraziersLen)) {
        continue;
      }
      const rx = originX + cellX * tileSize;
      const ry = originY + cellY * tileSize;
      const rxEnd = rx + tileSize;
      const ryEnd = ry + tileSize;
      const cx = originX + (cellX + 0.5) * tileSize;
      const cy = originY + (cellY + 0.5) * tileSize;
      if (
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        !Number.isFinite(rxEnd) ||
        !Number.isFinite(ryEnd) ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reachX) ||
        !Number.isFinite(cx + reachX) ||
        !Number.isFinite(cy - reachY) ||
        !Number.isFinite(cy + reachY)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + reachX <= 0 ||
          cx - reachX >= vpW ||
          cy + cullReachY <= 0 ||
          cy - cullReachY >= vpH)
      ) {
        continue;
      }
      const isOnScreenTile =
        !hasViewportBounds || (rxEnd > 0 && rx < vpW && ryEnd > 0 && ry < vpH);
      if (!isOnScreenTile) {
        if (confirmedReachableOffscreen >= MAX_STELE_MIST_EMITTERS) {
          continue;
        }
        if (
          useFullGridApron &&
          ((useGridLookup &&
            gridCells !== null &&
            gx >= 0 &&
            gx < gridWidth &&
            gy >= 0 &&
            gy < gridHeight &&
            hasApronGridCell(gridCells, gy * gridWidth + gx)) ||
            (useCellLookup &&
              safeCellLookup !== null &&
              hasApronLookupCell(safeCellLookup, gx, gy, cellX, cellY)) ||
            (useAllCells && SCRATCH_APRON_ALL_CELLS_LOOKUP.has(packCellCoord(gx, gy))))
        ) {
          continue;
        }
      }
      let duplicate = false;
      for (let k = 0; k < SCRATCH_STELE_MIST_EMITTERS.length; k += STELE_MIST_EMITTER_STRIDE) {
        if (
          SCRATCH_STELE_MIST_EMITTERS[k + 5] === gx &&
          SCRATCH_STELE_MIST_EMITTERS[k + 6] === gy
        ) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate && !isOnScreenTile) {
        for (let k = 0; k < SCRATCH_STELE_MIST_WISPS.length; k += offscreenStride) {
          if (SCRATCH_STELE_MIST_WISPS[k + 5] === gx && SCRATCH_STELE_MIST_WISPS[k + 6] === gy) {
            duplicate = true;
            break;
          }
        }
      }
      if (duplicate) {
        continue;
      }
      const seedFrac =
        (hashGridSeed(PHASE_SEED_STELE_MIST, PHASE_SEED_STELE_MIST_STR, gx, gy) % 1000) / 1000;
      if (isOnScreenTile) {
        SCRATCH_STELE_MIST_EMITTERS.push(
          cx,
          cy,
          seedFrac,
          STELE_MIST_FOCAL_MID_PEAK_ALPHA,
          STELE_MIST_FOCAL_FILAMENT_PEAK_ALPHA,
          gx,
          gy,
        );
      } else {
        confirmedReachableOffscreen = tryStashSteleMistOffscreenCandidate(
          effectiveCells,
          effectiveLen,
          originX,
          originY,
          tileSize,
          vpW,
          vpH,
          reachX,
          cullReachY,
          steleBraziers,
          steleBraziersLen,
          cx,
          cy,
          seedFrac,
          STELE_MIST_FOCAL_MID_PEAK_ALPHA,
          STELE_MIST_FOCAL_FILAMENT_PEAK_ALPHA,
          gx,
          gy,
          maxOffscreenStashLen,
          confirmedReachableOffscreen,
          effectiveDedupXY,
        );
      }
    }

    if (
      useFullGridApron &&
      SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen &&
      confirmedReachableOffscreen < MAX_STELE_MIST_EMITTERS
    ) {
      confirmedReachableOffscreen = scanSteleMistApronCells(
        true,
        effectiveCells,
        effectiveLen,
        originX,
        originY,
        tileSize,
        vpW,
        vpH,
        reachX,
        cullReachY,
        reachY,
        steleBraziers,
        steleBraziersLen,
        maxOffscreenStashLen,
        confirmedReachableOffscreen,
        useGridLookup,
        gridCells,
        gridWidth,
        hasValidApronBounds,
        minApronGx,
        maxApronGx,
        minApronGy,
        maxApronGy,
        hasInnerSkip,
        innerMinGx,
        innerMaxGx,
        innerMinGy,
        innerMaxGy,
        useCellLookup,
        safeCellLookup,
        safeLookupMap,
        useAllCells,
        allCells,
        allCellsLen,
        effectiveDedupXY,
      );
    }

    // 3. Include the player's visible walkable tile if on-screen (or off-screen apron) and not already collected.
    if (
      SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen &&
      typeof playerX === 'number' &&
      Number.isFinite(playerX) &&
      typeof playerY === 'number' &&
      Number.isFinite(playerY)
    ) {
      const pgx = Math.round(playerX);
      const pgy = Math.round(playerY);
      let alreadyIncluded = isTileDispelledByLitBrazier(pgx, pgy, steleBraziers, steleBraziersLen);
      for (let k = 0; k < SCRATCH_STELE_MIST_EMITTERS.length; k += STELE_MIST_EMITTER_STRIDE) {
        if (
          SCRATCH_STELE_MIST_EMITTERS[k + 5] === pgx &&
          SCRATCH_STELE_MIST_EMITTERS[k + 6] === pgy
        ) {
          alreadyIncluded = true;
          break;
        }
      }
      if (!alreadyIncluded) {
        for (let k = 0; k < SCRATCH_STELE_MIST_WISPS.length; k += offscreenStride) {
          if (SCRATCH_STELE_MIST_WISPS[k + 5] === pgx && SCRATCH_STELE_MIST_WISPS[k + 6] === pgy) {
            alreadyIncluded = true;
            break;
          }
        }
      }
      if (!alreadyIncluded) {
        confirmedReachableOffscreen = tryCollectSteleMistCoordCell(
          pgx,
          pgy,
          STELE_MIST_PLAYER_MID_PEAK_ALPHA,
          STELE_MIST_PLAYER_FILAMENT_PEAK_ALPHA,
          effectiveCells,
          effectiveLen,
          originX,
          originY,
          tileSize,
          hasViewportBounds,
          vpW,
          vpH,
          reachX,
          cullReachY,
          reachY,
          steleBraziers,
          steleBraziersLen,
          maxOffscreenStashLen,
          confirmedReachableOffscreen,
          useFullGridApron,
          useGridLookup,
          gridCells,
          gridWidth,
          gridHeight,
          useCellLookup,
          safeCellLookup,
          safeLookupMap,
          useAllCells,
          allCells,
          allCellsLen,
          effectiveDedupXY,
        );
      }
    }

    // 4. Single-pass spatially spread cloister lattice anchors ((gx + 2 * gy) mod 5 === 0):
    //    accepts anchors well-spaced (>= sqrt(13) tiles) across distant rooms & corridors first,
    //    stashing closer lattice candidates in SCRATCH_STELE_MIST_CLIP_CELLS (zero allocs, single cell.x read)
    //    for clean backfill in compact rooms before resetting the clip scratch for Step 6.
    if (SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen) {
      const maxStashLen = MAX_STELE_MIST_EMITTERS * 2 * STELE_MIST_STASH_STRIDE;
      for (
        let i = 0;
        i < effectiveLen && SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen;
        i += 1
      ) {
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        try {
          const cell = effectiveCells[i];
          if (
            cell === undefined ||
            cell === null ||
            typeof cell !== 'object' ||
            !cell.walkable ||
            cell.fog !== 'visible'
          ) {
            continue;
          }
          cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN) : cell.x;
          cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN) : cell.y;
        } catch {
          continue;
        }
        if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
          continue;
        }
        const gx = Math.round(cellX);
        const gy = Math.round(cellY);
        if ((((gx + gy * 2) % 5) + 5) % 5 !== 0) {
          continue;
        }
        if (isTileDispelledByLitBrazier(gx, gy, steleBraziers, steleBraziersLen)) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        const cx = originX + (cellX + 0.5) * tileSize;
        const cy = originY + (cellY + 0.5) * tileSize;
        if (
          !Number.isFinite(rx) ||
          !Number.isFinite(ry) ||
          !Number.isFinite(rxEnd) ||
          !Number.isFinite(ryEnd) ||
          !Number.isFinite(cx) ||
          !Number.isFinite(cy) ||
          !Number.isFinite(cx - reachX) ||
          !Number.isFinite(cx + reachX) ||
          !Number.isFinite(cy - reachY) ||
          !Number.isFinite(cy + reachY)
        ) {
          continue;
        }
        if (
          hasViewportBounds &&
          (cx + reachX <= 0 ||
            cx - reachX >= vpW ||
            cy + cullReachY <= 0 ||
            cy - cullReachY >= vpH)
        ) {
          continue;
        }
        const isOnScreenTile =
          !hasViewportBounds || (rxEnd > 0 && rx < vpW && ryEnd > 0 && ry < vpH);
        if (!isOnScreenTile) {
          if (
            confirmedReachableOffscreen < MAX_STELE_MIST_EMITTERS &&
            !(
              useFullGridApron &&
              ((useGridLookup &&
                gridCells !== null &&
                gx >= 0 &&
                gx < gridWidth &&
                gy >= 0 &&
                gy < gridHeight &&
                hasApronGridCell(gridCells, gy * gridWidth + gx)) ||
                (useCellLookup &&
                  safeCellLookup !== null &&
                  hasApronLookupCell(safeCellLookup, gx, gy, cellX, cellY)) ||
                (useAllCells && SCRATCH_APRON_ALL_CELLS_LOOKUP.has(packCellCoord(gx, gy))))
            )
          ) {
            let duplicate = false;
            for (let k = 0; k < SCRATCH_STELE_MIST_EMITTERS.length; k += STELE_MIST_EMITTER_STRIDE) {
              if (
                SCRATCH_STELE_MIST_EMITTERS[k + 5] === gx &&
                SCRATCH_STELE_MIST_EMITTERS[k + 6] === gy
              ) {
                duplicate = true;
                break;
              }
            }
            if (!duplicate) {
              for (let k = 0; k < SCRATCH_STELE_MIST_WISPS.length; k += offscreenStride) {
                if (
                  SCRATCH_STELE_MIST_WISPS[k + 5] === gx &&
                  SCRATCH_STELE_MIST_WISPS[k + 6] === gy
                ) {
                  duplicate = true;
                  break;
                }
              }
            }
            if (!duplicate) {
              const seedFrac =
                (hashGridSeed(PHASE_SEED_STELE_MIST, PHASE_SEED_STELE_MIST_STR, gx, gy) % 1000) /
                1000;
              confirmedReachableOffscreen = tryStashSteleMistOffscreenCandidate(
                effectiveCells,
                effectiveLen,
                originX,
                originY,
                tileSize,
                vpW,
                vpH,
                reachX,
                cullReachY,
                steleBraziers,
                steleBraziersLen,
                cx,
                cy,
                seedFrac,
                STELE_MIST_AMBIENT_MID_PEAK_ALPHA,
                STELE_MIST_AMBIENT_FILAMENT_PEAK_ALPHA,
                gx,
                gy,
                maxOffscreenStashLen,
                confirmedReachableOffscreen,
                effectiveDedupXY,
              );
            }
          }
          continue;
        }
        let duplicate = false;
        let tooClose = false;
        for (let k = 0; k < SCRATCH_STELE_MIST_EMITTERS.length; k += STELE_MIST_EMITTER_STRIDE) {
          const egx = SCRATCH_STELE_MIST_EMITTERS[k + 5];
          const egy = SCRATCH_STELE_MIST_EMITTERS[k + 6];
          if (egx === undefined || egy === undefined) {
            continue;
          }
          if (egx === gx && egy === gy) {
            duplicate = true;
            break;
          }
          const dgx = gx - egx;
          const dgy = gy - egy;
          if (dgx * dgx + dgy * dgy < STELE_MIST_SPREAD_MIN_DIST_SQ) {
            tooClose = true;
          }
        }
        if (duplicate) {
          continue;
        }
        const seedFrac =
          (hashGridSeed(PHASE_SEED_STELE_MIST, PHASE_SEED_STELE_MIST_STR, gx, gy) % 1000) / 1000;
        if (!tooClose) {
          SCRATCH_STELE_MIST_EMITTERS.push(
            cx,
            cy,
            seedFrac,
            STELE_MIST_AMBIENT_MID_PEAK_ALPHA,
            STELE_MIST_AMBIENT_FILAMENT_PEAK_ALPHA,
            gx,
            gy,
          );
        } else if (SCRATCH_STELE_MIST_CLIP_CELLS.length < maxStashLen) {
          let stashedDup = false;
          for (let s = 0; s < SCRATCH_STELE_MIST_CLIP_CELLS.length; s += STELE_MIST_STASH_STRIDE) {
            if (
              SCRATCH_STELE_MIST_CLIP_CELLS[s + 3] === gx &&
              SCRATCH_STELE_MIST_CLIP_CELLS[s + 4] === gy
            ) {
              stashedDup = true;
              break;
            }
          }
          if (!stashedDup) {
            SCRATCH_STELE_MIST_CLIP_CELLS.push(cx, cy, seedFrac, gx, gy);
          }
        }
      }

      if (
        SCRATCH_STELE_MIST_CLIP_CELLS.length > 0 &&
        SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen
      ) {
        for (
          let s = 0;
          s < SCRATCH_STELE_MIST_CLIP_CELLS.length &&
          SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen;
          s += STELE_MIST_STASH_STRIDE
        ) {
          const cx = SCRATCH_STELE_MIST_CLIP_CELLS[s];
          const cy = SCRATCH_STELE_MIST_CLIP_CELLS[s + 1];
          const seedFrac = SCRATCH_STELE_MIST_CLIP_CELLS[s + 2];
          const gx = SCRATCH_STELE_MIST_CLIP_CELLS[s + 3];
          const gy = SCRATCH_STELE_MIST_CLIP_CELLS[s + 4];
          if (
            cx === undefined ||
            cy === undefined ||
            seedFrac === undefined ||
            gx === undefined ||
            gy === undefined
          ) {
            continue;
          }
          let duplicate = false;
          for (let k = 0; k < SCRATCH_STELE_MIST_EMITTERS.length; k += STELE_MIST_EMITTER_STRIDE) {
            if (
              SCRATCH_STELE_MIST_EMITTERS[k + 5] === gx &&
              SCRATCH_STELE_MIST_EMITTERS[k + 6] === gy
            ) {
              duplicate = true;
              break;
            }
          }
          if (!duplicate) {
            SCRATCH_STELE_MIST_EMITTERS.push(
              cx,
              cy,
              seedFrac,
              STELE_MIST_AMBIENT_MID_PEAK_ALPHA,
              STELE_MIST_AMBIENT_FILAMENT_PEAK_ALPHA,
              gx,
              gy,
            );
          }
        }
      }
      SCRATCH_STELE_MIST_CLIP_CELLS.length = 0;

      if (
        useFullGridApron &&
        SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen &&
        confirmedReachableOffscreen < MAX_STELE_MIST_EMITTERS
      ) {
        confirmedReachableOffscreen = scanSteleMistApronCells(
          false,
          effectiveCells,
          effectiveLen,
          originX,
          originY,
          tileSize,
          vpW,
          vpH,
          reachX,
          cullReachY,
          reachY,
          steleBraziers,
          steleBraziersLen,
          maxOffscreenStashLen,
          confirmedReachableOffscreen,
          useGridLookup,
          gridCells,
          gridWidth,
          hasValidApronBounds,
          minApronGx,
          maxApronGx,
          minApronGy,
          maxApronGy,
          hasInnerSkip,
          innerMinGx,
          innerMaxGx,
          innerMinGy,
          innerMaxGy,
          useCellLookup,
          safeCellLookup,
          safeLookupMap,
          useAllCells,
          allCells,
          allCellsLen,
          effectiveDedupXY,
        );
      }
    }

    // 4b. Backfill off-screen apron spill-in candidates ONLY into remaining slots AND ONLY when
    //     their exact mist reach ([cx +/- reachX] x [cy +/- cullReachY]) intersects the visible
    //     on-screen portion of at least one non-dispelled visible walkable tile ([WORLD-AUD-23.4], [WORLD-AUD-25.4]).
    if (
      hasViewportBounds &&
      SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen &&
      SCRATCH_STELE_MIST_WISPS.length > 0
    ) {
      compactReachableSteleMistOffscreenStash(
        effectiveCells,
        effectiveLen,
        originX,
        originY,
        tileSize,
        vpW,
        vpH,
        reachX,
        cullReachY,
        steleBraziers,
        steleBraziersLen,
        effectiveDedupXY,
      );
      const stashLen = SCRATCH_STELE_MIST_WISPS.length;
      for (
        let s = 0;
        s < stashLen && SCRATCH_STELE_MIST_EMITTERS.length < maxFlatLen;
        s += offscreenStride
      ) {
        if (SCRATCH_STELE_MIST_WISPS[s + 7] !== 1) {
          continue;
        }
        const ecx = SCRATCH_STELE_MIST_WISPS[s];
        const ecy = SCRATCH_STELE_MIST_WISPS[s + 1];
        const seedFrac = SCRATCH_STELE_MIST_WISPS[s + 2];
        const midAlpha = SCRATCH_STELE_MIST_WISPS[s + 3];
        const filAlpha = SCRATCH_STELE_MIST_WISPS[s + 4];
        const egx = SCRATCH_STELE_MIST_WISPS[s + 5];
        const egy = SCRATCH_STELE_MIST_WISPS[s + 6];
        if (
          ecx === undefined ||
          ecy === undefined ||
          seedFrac === undefined ||
          midAlpha === undefined ||
          filAlpha === undefined ||
          egx === undefined ||
          egy === undefined
        ) {
          continue;
        }
        let duplicate = false;
        for (let k = 0; k < SCRATCH_STELE_MIST_EMITTERS.length; k += STELE_MIST_EMITTER_STRIDE) {
          if (
            SCRATCH_STELE_MIST_EMITTERS[k + 5] === egx &&
            SCRATCH_STELE_MIST_EMITTERS[k + 6] === egy
          ) {
            duplicate = true;
            break;
          }
        }
        if (!duplicate) {
          SCRATCH_STELE_MIST_EMITTERS.push(ecx, ecy, seedFrac, midAlpha, filAlpha, egx, egy);
        }
      }
    }
    SCRATCH_STELE_MIST_WISPS.length = 0;

    if (SCRATCH_STELE_MIST_EMITTERS.length === 0) {
      return;
    }

    // 5. Precompute all active mist ribbons into flat scratch storage and tighten their exact screen envelope
    //    BEFORE touching ctx.save()/ctx.clip() so empty frames exit with zero canvas state churn.
    const timeCycle = safeT / STELE_MIST_PERIOD_SEC;
    let envMinX = Number.POSITIVE_INFINITY;
    let envMinY = Number.POSITIVE_INFINITY;
    let envMaxX = Number.NEGATIVE_INFINITY;
    let envMaxY = Number.NEGATIVE_INFINITY;

    for (
      let idx = 0;
      idx < SCRATCH_STELE_MIST_EMITTERS.length;
      idx += STELE_MIST_EMITTER_STRIDE
    ) {
      const cx = SCRATCH_STELE_MIST_EMITTERS[idx];
      const cy = SCRATCH_STELE_MIST_EMITTERS[idx + 1];
      const seedFrac = SCRATCH_STELE_MIST_EMITTERS[idx + 2];
      const peakMidAlpha = SCRATCH_STELE_MIST_EMITTERS[idx + 3];
      const peakFilamentAlpha = SCRATCH_STELE_MIST_EMITTERS[idx + 4];
      if (
        cx === undefined ||
        cy === undefined ||
        seedFrac === undefined ||
        peakMidAlpha === undefined ||
        peakFilamentAlpha === undefined
      ) {
        continue;
      }

      const yJitter = (seedFrac - 0.5) * 0.06 * tileSize;
      for (let w = 0; w < STELE_MIST_WISPS_PER_EMITTER; w += 1) {
        const phaseOff = STELE_MIST_PHASE_OFFSETS[w];
        const laneYFrac = STELE_MIST_LANE_Y_FRAC[w];
        if (phaseOff === undefined || laneYFrac === undefined) {
          continue;
        }
        const rawPhase = timeCycle + seedFrac + phaseOff;
        const p = Number.isFinite(rawPhase) ? rawPhase - Math.floor(rawPhase) : 0;
        const sinEnv = Math.sin(p * Math.PI);
        if (sinEnv <= 0.001) {
          continue;
        }
        const env = Math.sqrt(sinEnv);
        const midAlpha = peakMidAlpha * env;
        if (midAlpha < 0.004) {
          continue;
        }
        const filamentAlpha = peakFilamentAlpha * env;

        const dx = (p * 2 - 1) * maxDriftX;
        const breathY =
          Math.sin((p * 2 + seedFrac * 1.7 + w * 0.65) * Math.PI * 2) * maxDriftY;
        const wx = cx + dx;
        const wy = cy + laneYFrac * tileSize + yJitter + breathY;
        const rx = tileSize * (0.34 + 0.04 * sinEnv);
        const ry = tileSize * (0.085 - 0.004 * Math.abs(p - 0.5));
        const waveY = Math.sin((p + seedFrac + w * 0.37) * Math.PI * 2) * (ry * 0.55);
        if (
          !Number.isFinite(wx) ||
          !Number.isFinite(wy) ||
          !Number.isFinite(rx) ||
          !Number.isFinite(ry) ||
          !Number.isFinite(waveY)
        ) {
          continue;
        }

        const wMinX = wx - rx;
        const wMaxX = wx + rx;
        const padY = ry + Math.abs(waveY) * 0.6 + filamentLineWidth * 0.5;
        const wMinY = wy - padY;
        const wMaxY = wy + padY;
        if (
          !Number.isFinite(wMinX) ||
          !Number.isFinite(wMaxX) ||
          !Number.isFinite(wMinY) ||
          !Number.isFinite(wMaxY)
        ) {
          continue;
        }
        if (wMinX < envMinX) envMinX = wMinX;
        if (wMaxX > envMaxX) envMaxX = wMaxX;
        if (wMinY < envMinY) envMinY = wMinY;
        if (wMaxY > envMaxY) envMaxY = wMaxY;

        SCRATCH_STELE_MIST_WISPS.push(wx, wy, rx, ry, waveY, midAlpha, filamentAlpha);
      }
    }

    if (
      SCRATCH_STELE_MIST_WISPS.length === 0 ||
      !Number.isFinite(envMinX) ||
      !Number.isFinite(envMaxX) ||
      !Number.isFinite(envMinY) ||
      !Number.isFinite(envMaxY)
    ) {
      return;
    }

    // 6. Dual-filter visible walkable clip cells (viewport bounds AND active wisp/emitter envelope) BEFORE ctx.save/clip,
    //    then sort in-place (zero allocation) for IEEE-754 ULP-safe horizontal run-length merging.
    const canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
    if (canClip) {
      const emitterLen = SCRATCH_STELE_MIST_EMITTERS.length;
      const singleEmitter = emitterLen === STELE_MIST_EMITTER_STRIDE;
      for (let j = 0; j < effectiveLen; j += 1) {
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        try {
          const cell = effectiveCells[j];
          if (
            cell === undefined ||
            cell === null ||
            typeof cell !== 'object' ||
            !cell.walkable ||
            cell.fog !== 'visible'
          ) {
            continue;
          }
          cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[j * 2] ?? Number.NaN) : cell.x;
          cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[j * 2 + 1] ?? Number.NaN) : cell.y;
        } catch {
          continue;
        }
        if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
          continue;
        }
        if (isTileDispelledByLitBrazier(Math.round(cellX), Math.round(cellY), steleBraziers, steleBraziersLen)) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (
          !Number.isFinite(rx) ||
          !Number.isFinite(ry) ||
          !Number.isFinite(rxEnd) ||
          !Number.isFinite(ryEnd)
        ) {
          continue;
        }
        if (hasViewportBounds && (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH)) {
          continue;
        }
        if (rxEnd <= envMinX || rx >= envMaxX || ryEnd <= envMinY || ry >= envMaxY) {
          continue;
        }
        let hitsEmitter = singleEmitter;
        if (!hitsEmitter) {
          for (let k = 0; k < emitterLen; k += STELE_MIST_EMITTER_STRIDE) {
            const ecx = SCRATCH_STELE_MIST_EMITTERS[k];
            const ecy = SCRATCH_STELE_MIST_EMITTERS[k + 1];
            if (ecx === undefined || ecy === undefined) {
              continue;
            }
            if (
              rxEnd > ecx - reachX &&
              rx < ecx + reachX &&
              ryEnd > ecy - reachY &&
              ry < ecy + reachY
            ) {
              hitsEmitter = true;
              break;
            }
          }
        }
        if (!hitsEmitter) {
          continue;
        }
        SCRATCH_STELE_MIST_CLIP_CELLS.push(cellY, cellX, rx, ry);
      }
      if (SCRATCH_STELE_MIST_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_STELE_MIST_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const emittedClipRects = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_STELE_MIST_CLIP_CELLS,
          tileSize,
        );
        if (emittedClipRects === 0) {
          return;
        }
        ctx.clip();
      }

      // Pass A (1 fillStyle write): soft tapered horizontal glacial silver-jade mist ribbon bodies.
      ctx.fillStyle = STELE_MIST_RIBBON_PIGMENT;
      for (let i = 0; i < SCRATCH_STELE_MIST_WISPS.length; i += STELE_MIST_WISP_STRIDE) {
        const wx = SCRATCH_STELE_MIST_WISPS[i];
        const wy = SCRATCH_STELE_MIST_WISPS[i + 1];
        const rx = SCRATCH_STELE_MIST_WISPS[i + 2];
        const ry = SCRATCH_STELE_MIST_WISPS[i + 3];
        const waveY = SCRATCH_STELE_MIST_WISPS[i + 4];
        const midAlpha = SCRATCH_STELE_MIST_WISPS[i + 5];
        if (
          wx === undefined ||
          wy === undefined ||
          rx === undefined ||
          ry === undefined ||
          waveY === undefined ||
          midAlpha === undefined
        ) {
          continue;
        }
        writeSafeGlobalAlpha(ctx, baseAlpha * midAlpha);
        const rxMid = rx * 0.64;
        const ryLeft = ry * 0.92;
        const ryRight = ry * 0.9;
        ctx.beginPath();
        ctx.moveTo(wx - rx, wy - waveY * 0.55);
        ctx.lineTo(wx - rxMid, wy - ryLeft - waveY * 0.25);
        ctx.lineTo(wx, wy - ry + waveY * 0.12);
        ctx.lineTo(wx + rxMid, wy - ryRight + waveY * 0.32);
        ctx.lineTo(wx + rx, wy + waveY * 0.55);
        ctx.lineTo(wx + rxMid, wy + ryRight + waveY * 0.32);
        ctx.lineTo(wx, wy + ry + waveY * 0.12);
        ctx.lineTo(wx - rxMid, wy + ryLeft - waveY * 0.25);
        ctx.closePath();
        ctx.fill();
      }

      // Pass B (1 strokeStyle write): luminous frost-celadon silver-jade core filaments along each ribbon spine.
      safeSetLineDash(ctx, EMPTY_LINE_DASH);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = filamentLineWidth;
      ctx.strokeStyle = STELE_MIST_FILAMENT_PIGMENT;
      for (let i = 0; i < SCRATCH_STELE_MIST_WISPS.length; i += STELE_MIST_WISP_STRIDE) {
        const wx = SCRATCH_STELE_MIST_WISPS[i];
        const wy = SCRATCH_STELE_MIST_WISPS[i + 1];
        const rx = SCRATCH_STELE_MIST_WISPS[i + 2];
        const ry = SCRATCH_STELE_MIST_WISPS[i + 3];
        const waveY = SCRATCH_STELE_MIST_WISPS[i + 4];
        const filamentAlpha = SCRATCH_STELE_MIST_WISPS[i + 6];
        if (
          wx === undefined ||
          wy === undefined ||
          rx === undefined ||
          ry === undefined ||
          waveY === undefined ||
          filamentAlpha === undefined ||
          filamentAlpha < 0.0015
        ) {
          continue;
        }
        writeSafeGlobalAlpha(ctx, baseAlpha * filamentAlpha);
        const rxOuter = rx * 0.82;
        const rxInner = rx * 0.42;
        ctx.beginPath();
        ctx.moveTo(wx - rxOuter, wy - waveY * 0.42);
        ctx.lineTo(wx - rxInner, wy - waveY * 0.16 - ry * 0.14);
        ctx.lineTo(wx, wy + waveY * 0.1);
        ctx.lineTo(wx + rxInner, wy + waveY * 0.22 + ry * 0.12);
        ctx.lineTo(wx + rxOuter, wy + waveY * 0.42);
        ctx.stroke();
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
  } finally {
    SCRATCH_STELE_MIST_EMITTERS.length = 0;
    SCRATCH_STELE_MIST_WISPS.length = 0;
    SCRATCH_STELE_MIST_CLIP_CELLS.length = 0;
    SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
    if (!fromViewport) {
      SCRATCH_COURTYARD_DEDUP_CELLS.length = 0;
      SCRATCH_COURTYARD_DEDUP_XY.length = 0;
    }
  }
}

/**
 * Matches the sparse even-parity recessed antique-bronze plinth anchor selection in
 * `src/render/floorThemes.ts` (`((gx + gy) & 1) === 0` + deterministic `floor:f3:plinth:` hash,
 * zero cardinal adjacency, zero heap allocations).
 */
function isSealCourtPlinthAnchor(gx: number, gy: number): boolean {
  if (((gx + gy) & 1) !== 0) {
    return false;
  }
  let plinthHash =
    (hashGridSeed(PHASE_SEED_SEAL_COURT_PLINTH, PHASE_SEED_SEAL_COURT_PLINTH_STR, gx, gy) +
      0x6d2b79f5) >>>
    0;
  plinthHash = Math.imul(plinthHash ^ (plinthHash >>> 15), 1 | plinthHash);
  plinthHash =
    (plinthHash + Math.imul(plinthHash ^ (plinthHash >>> 7), 61 | plinthHash)) ^ plinthHash;
  plinthHash = (plinthHash ^ (plinthHash >>> 14)) >>> 0;
  return (plinthHash & 0xff) < 136;
}

/**
 * Returns true for 3F floor-seal markers that emit their own pulsing amber radial aura
 * (`boss` & `exit`) so Pass 2a-seal never stacks extra luminance on top of their glow budget.
 */
function isSealCourtGlowingMarker(marker: RoomMarker | undefined): boolean {
  return marker === 'boss' || marker === 'exit';
}

/**
 * Zero-allocation pre-pass confirming which 3F patrol lanterns currently sit on a visible walkable
 * cell across the full dungeon grid (`gridCells` / `cellLookup` / `allCells`, falling back to
 * `visibleWalkableCells` for standalone direct callers), recording
 * `[lgx, lgy, clampedRadius * 0.72, lightX, lightY, hoverFlags]` (exact Pass 3 warm light reach
 * and hover-shifted center) into `SCRATCH_SEAL_COURT_VISIBLE_LANTERNS` so off-buffer visible
 * lanterns stay synchronized with Pass 2c/Pass 3 during static-cache pan while hidden/explored/
 * wall/out-of-grid lanterns never leak Fog-of-War state ([WORLD-AUD-23.1], [WORLD-AUD-25.1],
 * [WORLD-AUD-28.2]).
 */
function collectSealCourtVisiblePatrolLanterns(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  patrolLanterns: readonly PatrolLanternRenderItem[] | undefined,
  originX: number,
  originY: number,
  tileSize: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  allCells: readonly DungeonRenderCell[] | null,
  playerGridX: number | undefined,
  playerGridY: number | undefined,
  visibleDedupXY: readonly number[] | null = null,
): void {
  const patrolCount = readSafeCellListLength(patrolLanterns);
  if (patrolCount === 0 || patrolLanterns === undefined || patrolLanterns === null) {
    return;
  }
  const hasPlayerGrid =
    typeof playerGridX === 'number' &&
    typeof playerGridY === 'number' &&
    Number.isFinite(playerGridX) &&
    Number.isFinite(playerGridY);
  const resolvedPlayerGridX = hasPlayerGrid ? Math.round(playerGridX) : 0;
  const resolvedPlayerGridY = hasPlayerGrid ? Math.round(playerGridY) : 0;
  const safeGridCells = hasSafeGridCells(gridCells, gridWidth, gridHeight) ? gridCells : null;
  const validCellLookup: AnyCellLookup | null =
    safeGridCells === null ? resolveSafeCellLookup(cellLookup) : null;
  const allCellsLen =
    safeGridCells === null && validCellLookup === null ? readSafeCellListLength(allCells) : 0;
  const visCellsLen =
    safeGridCells === null && validCellLookup === null && allCellsLen === 0 ? visLen : 0;

  for (let i = 0; i < patrolCount; i += 1) {
    let lx = Number.NaN;
    let ly = Number.NaN;
    let rawRadius: unknown;
    try {
      const lantern = patrolLanterns[i];
      if (lantern === undefined || lantern === null || typeof lantern !== 'object') {
        continue;
      }
      lx = lantern.x;
      ly = lantern.y;
      rawRadius = lantern.lightRadius;
    } catch {
      continue;
    }
    if (
      typeof lx !== 'number' ||
      typeof ly !== 'number' ||
      !Number.isFinite(lx) ||
      !Number.isFinite(ly)
    ) {
      continue;
    }
    const clampedRadius =
      typeof rawRadius === 'number' && Number.isFinite(rawRadius)
        ? Math.max(1, Math.min(6, rawRadius))
        : 3;
    const effectiveR = clampedRadius * 0.72;

    if (hasViewportBounds) {
      const lanternReachPad = tileSize * (effectiveR + 1);
      const tx = originX + lx * tileSize;
      const ty = originY + ly * tileSize;
      const rightEdge = tx + tileSize + lanternReachPad;
      const leftEdge = tx - lanternReachPad;
      const bottomEdge = ty + tileSize + lanternReachPad;
      const topEdge = ty - lanternReachPad;
      if (
        !Number.isFinite(tx) ||
        !Number.isFinite(ty) ||
        !Number.isFinite(lanternReachPad) ||
        !Number.isFinite(rightEdge) ||
        !Number.isFinite(leftEdge) ||
        !Number.isFinite(bottomEdge) ||
        !Number.isFinite(topEdge) ||
        rightEdge <= 0 ||
        leftEdge >= vpW ||
        bottomEdge <= 0 ||
        topEdge >= vpH
      ) {
        continue;
      }
    }

    const lgx = Math.round(lx);
    const lgy = Math.round(ly);
    let sameTileIndex = -1;
    for (
      let k = 0;
      k < SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length;
      k += SEAL_COURT_VISIBLE_LANTERN_STRIDE
    ) {
      if (
        SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[k] === lgx &&
        SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[k + 1] === lgy
      ) {
        sameTileIndex = k;
        break;
      }
    }

    let shouldHover = false;
    let hasSconce = false;
    if (sameTileIndex >= 0) {
      const cachedFlags = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[sameTileIndex + 5] ?? 0;
      shouldHover = (cachedFlags & 1) !== 0;
      hasSconce = (cachedFlags & 2) !== 0;
    } else {
      let cell: DungeonRenderCell | undefined;
      if (safeGridCells !== null) {
        if (lgx >= 0 && lgx < gridWidth && lgy >= 0 && lgy < gridHeight) {
          cell = readSafeGridCell(safeGridCells, lgy * gridWidth + lgx);
        }
      } else if (validCellLookup !== null) {
        cell = getCellFromLookup(validCellLookup, lgx, lgy);
      } else {
        const scanAll = allCellsLen > 0 && allCells !== null && allCells !== undefined;
        const scanCells = scanAll ? allCells : visibleWalkableCells;
        const scanLen = scanAll ? allCellsLen : visCellsLen;
        const scanDedupXY = scanAll ? null : visibleDedupXY;
        for (let j = scanLen - 1; j >= 0; j -= 1) {
          let candidate: DungeonRenderCell | undefined;
          let cellX = Number.NaN;
          let cellY = Number.NaN;
          try {
            candidate = scanCells[j];
            if (candidate === undefined || candidate === null || typeof candidate !== 'object') {
              continue;
            }
            cellX = scanDedupXY !== null ? (scanDedupXY[j * 2] ?? Number.NaN) : candidate.x;
            cellY = scanDedupXY !== null ? (scanDedupXY[j * 2 + 1] ?? Number.NaN) : candidate.y;
          } catch {
            continue;
          }
          if (
            Number.isFinite(cellX) &&
            Number.isFinite(cellY) &&
            Math.round(cellX + 0) + 0 === lgx &&
            Math.round(cellY + 0) + 0 === lgy
          ) {
            cell = candidate;
            break;
          }
        }
      }
      let isVisibleWalkable = false;
      try {
        if (cell !== undefined && cell !== null && typeof cell === 'object') {
          isVisibleWalkable = Boolean(cell.walkable) && cell.fog === 'visible';
        }
      } catch {
        isVisibleWalkable = false;
      }
      if (!isVisibleWalkable || cell === undefined || cell === null) {
        continue;
      }
      const hasPlayer = hasPlayerGrid && lgx === resolvedPlayerGridX && lgy === resolvedPlayerGridY;
      shouldHover = hasPlayer || hasKnownRoomMarkerStyle(readSafeEffectiveOverlayMarker(cell));
      try {
        hasSconce = shouldHover && cell.hasLantern === true;
      } catch {
        hasSconce = false;
      }
    }

    const hoverWeight = computePatrolLanternHoverWeight(lx, ly, lgx, lgy, shouldHover);
    let lightX = lx;
    let lightY = ly;
    if (hoverWeight > 0) {
      const markerOffsetX = hasSconce
        ? 1 - PATROL_LANTERN_MARKER_OFFSET_X
        : PATROL_LANTERN_MARKER_OFFSET_X;
      const baseX = lx + 0.5;
      const baseY = ly + 0.5;
      lightX = baseX + (lgx + markerOffsetX - baseX) * hoverWeight - 0.5;
      lightY = baseY + (lgy + PATROL_LANTERN_MARKER_OFFSET_Y - baseY) * hoverWeight - 0.5;
    }

    if (sameTileIndex >= 0) {
      let duplicateIndex = -1;
      for (
        let k = sameTileIndex;
        k < SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length;
        k += SEAL_COURT_VISIBLE_LANTERN_STRIDE
      ) {
        if (
          SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[k] === lgx &&
          SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[k + 1] === lgy &&
          SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[k + 3] === lightX &&
          SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[k + 4] === lightY
        ) {
          duplicateIndex = k;
          break;
        }
      }
      if (duplicateIndex >= 0) {
        const prevR = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[duplicateIndex + 2] ?? 0;
        if (effectiveR > prevR) {
          SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[duplicateIndex + 2] = effectiveR;
        }
        continue;
      }
    }

    const hoverFlags = (shouldHover ? 1 : 0) | (hasSconce ? 2 : 0);
    SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.push(lgx, lgy, effectiveR, lightX, lightY, hoverFlags);
  }
}

/**
 * Zero-allocation check for whether integer tile `(gx, gy)` lies strictly outside the player's
 * rendered Pass 3 warm lantern light pool (`TILE_METRICS.lanternRadiusTiles * 1.04`) centered at
 * continuous tile coordinates `(plx + 0.5, ply + 0.5)` using exact tile-AABB distance so reserved
 * dark-hall plinths on 1F & 3F never land inside player warm light.
 */
function isOutsidePlayerLanternLight(
  gx: number,
  gy: number,
  hasValidPlayer: boolean,
  plx: number,
  ply: number,
): boolean {
  if (!hasValidPlayer) {
    return true;
  }
  const adx = Math.max(0, Math.abs(gx - plx) - 0.5);
  const ady = Math.max(0, Math.abs(gy - ply) - 0.5);
  return adx * adx + ady * ady > PLAYER_LANTERN_LIGHT_RADIUS_SQ;
}

/**
 * Zero-allocation check for whether integer tile `(gx, gy)` is occupied by a confirmed-visible
 * 3F patrol lantern beacon so Pass 2a-seal leaves the lantern center tile unstacked (+0% lift)
 * while Loop 1 frames its visible walkable cardinal neighbors in cool verdigris runes.
 */
function isTileOccupiedByPatrolLantern(gx: number, gy: number): boolean {
  for (
    let i = 0;
    i < SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length;
    i += SEAL_COURT_VISIBLE_LANTERN_STRIDE
  ) {
    if (
      SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[i] === gx &&
      SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[i + 1] === gy
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Zero-allocation check for whether integer tile `(gx, gy)` lies strictly outside the rendered
 * Pass 3 warm light disk (`0.72 * lightRadius`) of every confirmed-visible 3F patrol lantern using
 * exact tile-AABB distance so corner/edge-lit tiles never steal reserved dark-hall plinth slots
 * ([WORLD-AUD-25.2]).
 */
function isOutsidePatrolLanternLight(gx: number, gy: number): boolean {
  for (
    let i = 0;
    i < SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length;
    i += SEAL_COURT_VISIBLE_LANTERN_STRIDE
  ) {
    const effectiveR = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[i + 2];
    const lightX = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[i + 3];
    const lightY = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[i + 4];
    if (effectiveR === undefined || lightX === undefined || lightY === undefined) {
      continue;
    }
    const adx = Math.max(0, Math.abs(gx - lightX) - 0.5);
    const ady = Math.max(0, Math.abs(gy - lightY) - 0.5);
    if (adx * adx + ady * ady <= effectiveR * effectiveR) {
      return false;
    }
  }
  return true;
}

/**
 * Zero-allocation integer coordinate deduplication check over `SCRATCH_SEAL_COURT_EMITTERS`.
 */
function hasSealCourtEmitterCoord(gx: number, gy: number): boolean {
  for (let k = 0; k < SCRATCH_SEAL_COURT_EMITTERS.length; k += SEAL_COURT_EMITTER_STRIDE) {
    if (
      SCRATCH_SEAL_COURT_EMITTERS[k + 5] === gx &&
      SCRATCH_SEAL_COURT_EMITTERS[k + 6] === gy
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Zero-allocation integer-tile deduplication check returning true when an earlier entry
 * `prev < lanternIndex` in `SCRATCH_SEAL_COURT_VISIBLE_LANTERNS` already occupies `(lgx, lgy)`.
 * Keeps smoothly gliding patrol lanterns rounding to the same tile distinct for continuous
 * light-disk checks while preventing double-counting in Pass 1a/1b/4c flank selection ([R127-3]).
 */
function isDuplicatePatrolLanternTile(
  lanternIndex: number,
  lgx: number,
  lgy: number,
): boolean {
  const limit = lanternIndex * SEAL_COURT_VISIBLE_LANTERN_STRIDE;
  for (let prev = 0; prev < limit; prev += SEAL_COURT_VISIBLE_LANTERN_STRIDE) {
    if (
      SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[prev] === lgx &&
      SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[prev + 1] === lgy
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Single-pass zero-allocation pre-collector scanning `visibleWalkableCells` at most once per frame
 * to populate up to 4 cardinal flank slots (`W, E, N, S`) per unique integer tile of confirmed-visible
 * 3F patrol lanterns inside `SCRATCH_SEAL_COURT_PATROL_NEIGHBORS` (4-stride `[cellX, cellY, gx, gy]`,
 * `NaN` when empty, `+Infinity` sentinel for duplicate integer-tile gliding lanterns).
 * Reads `cell.marker` lazily ONLY on unfilled cardinal flank cells to preserve non-flank TOCTOU parity.
 */
function precollectSealCourtPatrolNeighbors(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  dedupXY: readonly number[] | null = null,
): void {
  SCRATCH_SEAL_COURT_PATROL_NEIGHBORS.length = 0;
  const visibleLanternLen = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length;
  if (visibleLanternLen === 0) {
    return;
  }
  const lanternCount = Math.floor(visibleLanternLen / SEAL_COURT_VISIBLE_LANTERN_STRIDE);
  if (lanternCount <= 0) {
    return;
  }

  let patrolMinX = Number.POSITIVE_INFINITY;
  let patrolMaxX = Number.NEGATIVE_INFINITY;
  let patrolMinY = Number.POSITIVE_INFINITY;
  let patrolMaxY = Number.NEGATIVE_INFINITY;
  let uniqueLanternCount = 0;
  for (let li = 0; li < lanternCount; li += 1) {
    const base = li * SEAL_COURT_VISIBLE_LANTERN_STRIDE;
    const lgx = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[base];
    const lgy = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[base + 1];
    const isDuplicate =
      lgx === undefined || lgy === undefined || isDuplicatePatrolLanternTile(li, lgx, lgy);
    const slotInitX = isDuplicate ? Number.POSITIVE_INFINITY : Number.NaN;
    for (let dir = 0; dir < 4; dir += 1) {
      SCRATCH_SEAL_COURT_PATROL_NEIGHBORS.push(slotInitX, 0, 0, 0);
    }
    if (isDuplicate) {
      continue;
    }
    uniqueLanternCount += 1;
    const minX = lgx - 1;
    const maxX = lgx + 1;
    const minY = lgy - 1;
    const maxY = lgy + 1;
    if (minX < patrolMinX) patrolMinX = minX;
    if (maxX > patrolMaxX) patrolMaxX = maxX;
    if (minY < patrolMinY) patrolMinY = minY;
    if (maxY > patrolMaxY) patrolMaxY = maxY;
  }

  if (uniqueLanternCount === 0) {
    return;
  }

  let remainingSlots = uniqueLanternCount * 4;
  for (let j = 0; j < visLen && remainingSlots > 0; j += 1) {
    let cell: DungeonRenderCell | undefined;
    let cellX = Number.NaN;
    let cellY = Number.NaN;
    try {
      cell = visibleWalkableCells[j];
      if (
        cell === undefined ||
        cell === null ||
        typeof cell !== 'object' ||
        !cell.walkable ||
        cell.fog !== 'visible'
      ) {
        continue;
      }
      cellX = dedupXY !== null ? (dedupXY[j * 2] ?? Number.NaN) : cell.x;
      cellY = dedupXY !== null ? (dedupXY[j * 2 + 1] ?? Number.NaN) : cell.y;
    } catch {
      continue;
    }
    if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
      continue;
    }
    const gx = Math.round(cellX);
    const gy = Math.round(cellY);
    if (gx < patrolMinX || gx > patrolMaxX || gy < patrolMinY || gy > patrolMaxY) {
      continue;
    }

    let cellEligibility = 0;
    for (let li = 0; li < lanternCount && remainingSlots > 0; li += 1) {
      const lBase = li * SEAL_COURT_VISIBLE_LANTERN_STRIDE;
      const lgx = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[lBase];
      const lgy = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[lBase + 1];
      if (lgx === undefined || lgy === undefined) {
        continue;
      }
      const dx = gx - lgx;
      const dy = gy - lgy;
      let dir = -1;
      if (dx === -1 && dy === 0) {
        dir = 0;
      } else if (dx === 1 && dy === 0) {
        dir = 1;
      } else if (dx === 0 && dy === -1) {
        dir = 2;
      } else if (dx === 0 && dy === 1) {
        dir = 3;
      } else {
        continue;
      }

      const slotBase = (li * 4 + dir) * SEAL_COURT_PATROL_NEIGHBOR_STRIDE;
      const existingX = SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase];
      if (existingX !== undefined && existingX === existingX) {
        continue;
      }
      if (cellEligibility === 0) {
        const flankMarker = readSafeEffectiveOverlayMarkerOrNull(cell);
        cellEligibility =
          flankMarker === null ||
          isSealCourtGlowingMarker(flankMarker) ||
          isTileOccupiedByPatrolLantern(gx, gy)
            ? -1
            : 1;
      }
      if (cellEligibility < 0) {
        break;
      }
      SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase] = cellX;
      SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase + 1] = cellY;
      SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase + 2] = gx;
      SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase + 3] = gy;
      remainingSlots -= 1;
    }
  }
}

/**
 * Zero-allocation O(L) selector reading pre-collected cardinal neighbors of confirmed-visible 3F patrol
 * lanterns from `SCRATCH_SEAL_COURT_PATROL_NEIGHBORS` (populated once per frame by
 * `precollectSealCourtPatrolNeighbors`). Caps per-lantern picks (`maxPerLantern`) and total scratch
 * length (`maxTotalFlatLen`) while preserving exact `W, E, N, S` priority, single-tile `reachX/reachY`
 * pre-cap culling, and +0% center/boss/exit stacking.
 */
function collectSealCourtPatrolNeighbors(
  originX: number,
  originY: number,
  tileSize: number,
  reachX: number,
  reachY: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  maxTotalFlatLen: number,
  maxPerLantern: number,
): void {
  const neighborFlatLen = SCRATCH_SEAL_COURT_PATROL_NEIGHBORS.length;
  if (neighborFlatLen === 0) {
    return;
  }
  const lanternStride = 4 * SEAL_COURT_PATROL_NEIGHBOR_STRIDE;
  for (
    let li = 0, lOff = 0;
    lOff < neighborFlatLen && SCRATCH_SEAL_COURT_EMITTERS.length < maxTotalFlatLen;
    li += 1, lOff += lanternStride
  ) {
    const vBase = li * SEAL_COURT_VISIBLE_LANTERN_STRIDE;
    const lgx = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[vBase];
    const lgy = SCRATCH_SEAL_COURT_VISIBLE_LANTERNS[vBase + 1];
    if (
      lgx === undefined ||
      lgy === undefined ||
      isDuplicatePatrolLanternTile(li, lgx, lgy)
    ) {
      continue;
    }
    let pickedForLantern = 0;
    for (
      let dir = 0;
      dir < 4 &&
      pickedForLantern < maxPerLantern &&
      SCRATCH_SEAL_COURT_EMITTERS.length < maxTotalFlatLen;
      dir += 1
    ) {
      const slotBase = lOff + dir * SEAL_COURT_PATROL_NEIGHBOR_STRIDE;
      const cellX = SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase];
      const cellY = SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase + 1];
      const ngxCur = SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase + 2];
      const ngyCur = SCRATCH_SEAL_COURT_PATROL_NEIGHBORS[slotBase + 3];
      if (
        cellX === undefined ||
        cellY === undefined ||
        ngxCur === undefined ||
        ngyCur === undefined ||
        !Number.isFinite(cellX)
      ) {
        continue;
      }
      const cx = originX + (cellX + 0.5) * tileSize;
      const cy = originY + (cellY + 0.5) * tileSize;
      const inBounds =
        Number.isFinite(cx) &&
        Number.isFinite(cy) &&
        Number.isFinite(cx - reachX) &&
        Number.isFinite(cx + reachX) &&
        Number.isFinite(cy - reachY) &&
        Number.isFinite(cy + reachY) &&
        Number.isFinite(cx - tileSize) &&
        Number.isFinite(cx + tileSize) &&
        Number.isFinite(cy - tileSize) &&
        Number.isFinite(cy + tileSize) &&
        (!hasViewportBounds ||
          (cx + reachX > 0 &&
            cx - reachX < vpW &&
            cy + reachY > 0 &&
            cy - reachY < vpH));
      if (!inBounds || hasSealCourtEmitterCoord(ngxCur, ngyCur)) {
        continue;
      }
      const seedFrac =
        (hashGridSeed(
          PHASE_SEED_SEAL_COURT_AMBIENT,
          PHASE_SEED_SEAL_COURT_AMBIENT_STR,
          ngxCur,
          ngyCur,
        ) %
          1000) /
        1000;
      SCRATCH_SEAL_COURT_EMITTERS.push(
        cx,
        cy,
        seedFrac,
        SEAL_COURT_FOCAL_RUNE_PEAK_ALPHA,
        SEAL_COURT_FOCAL_EMBER_PEAK_ALPHA,
        ngxCur,
        ngyCur,
      );
      pickedForLantern += 1;
    }
  }
}

/**
 * Zero-allocation collector for visible walkable 3F non-glowing core landmark tiles
 * (`altar`, `elite`, `vault`, `sanctuary`, `relic`, `entrance`) up to `maxTotalFlatLen`.
 */
function collectSealCourtLandmarkEmitters(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  reachX: number,
  reachY: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  maxTotalFlatLen: number,
  dedupXY: readonly number[] | null = null,
): void {
  for (
    let i = 0;
    i < visLen && SCRATCH_SEAL_COURT_EMITTERS.length < maxTotalFlatLen;
    i += 1
  ) {
    let cellX = Number.NaN;
    let cellY = Number.NaN;
    try {
      const cell = visibleWalkableCells[i];
      if (
        cell === undefined ||
        cell === null ||
        typeof cell !== 'object' ||
        !cell.walkable ||
        cell.fog !== 'visible'
      ) {
        continue;
      }
      const marker = readSafeEffectiveOverlayMarker(cell);
      if (
        marker !== 'altar' &&
        marker !== 'elite' &&
        marker !== 'vault' &&
        marker !== 'sanctuary' &&
        marker !== 'relic' &&
        marker !== 'entrance'
      ) {
        continue;
      }
      cellX = dedupXY !== null ? (dedupXY[i * 2] ?? Number.NaN) : cell.x;
      cellY = dedupXY !== null ? (dedupXY[i * 2 + 1] ?? Number.NaN) : cell.y;
    } catch {
      continue;
    }
    if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
      continue;
    }
    const gx = Math.round(cellX);
    const gy = Math.round(cellY);
    if (isTileOccupiedByPatrolLantern(gx, gy)) {
      continue;
    }
    const cx = originX + (cellX + 0.5) * tileSize;
    const cy = originY + (cellY + 0.5) * tileSize;
    if (
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(cx - reachX) ||
      !Number.isFinite(cx + reachX) ||
      !Number.isFinite(cy - reachY) ||
      !Number.isFinite(cy + reachY) ||
      !Number.isFinite(cx - tileSize) ||
      !Number.isFinite(cx + tileSize) ||
      !Number.isFinite(cy - tileSize) ||
      !Number.isFinite(cy + tileSize)
    ) {
      continue;
    }
    if (
      hasViewportBounds &&
      (cx + reachX <= 0 ||
        cx - reachX >= vpW ||
        cy + reachY <= 0 ||
        cy - reachY >= vpH)
    ) {
      continue;
    }
    if (hasSealCourtEmitterCoord(gx, gy)) {
      continue;
    }
    const seedFrac =
      (hashGridSeed(
        PHASE_SEED_SEAL_COURT_AMBIENT,
        PHASE_SEED_SEAL_COURT_AMBIENT_STR,
        gx,
        gy,
      ) %
        1000) /
      1000;
    SCRATCH_SEAL_COURT_EMITTERS.push(
      cx,
      cy,
      seedFrac,
      SEAL_COURT_FOCAL_RUNE_PEAK_ALPHA,
      SEAL_COURT_FOCAL_EMBER_PEAK_ALPHA,
      gx,
      gy,
    );
  }
}

/**
 * Zero-allocation collector for the player's visible walkable non-glowing tile up to `maxTotalFlatLen`.
 */
function collectSealCourtPlayerEmitter(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  reachX: number,
  reachY: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  hasValidPlayer: boolean,
  pgx: number,
  pgy: number,
  maxTotalFlatLen: number,
  dedupXY: readonly number[] | null = null,
): void {
  if (!hasValidPlayer || SCRATCH_SEAL_COURT_EMITTERS.length >= maxTotalFlatLen) {
    return;
  }
  if (isTileOccupiedByPatrolLantern(pgx, pgy) || hasSealCourtEmitterCoord(pgx, pgy)) {
    return;
  }
  for (let i = 0; i < visLen; i += 1) {
    let cellX = Number.NaN;
    let cellY = Number.NaN;
    try {
      const cell = visibleWalkableCells[i];
      if (
        cell === undefined ||
        cell === null ||
        typeof cell !== 'object' ||
        !cell.walkable ||
        cell.fog !== 'visible'
      ) {
        continue;
      }
      const playerMarker = readSafeEffectiveOverlayMarkerOrNull(cell);
      if (playerMarker === null || isSealCourtGlowingMarker(playerMarker)) {
        continue;
      }
      cellX = dedupXY !== null ? (dedupXY[i * 2] ?? Number.NaN) : cell.x;
      cellY = dedupXY !== null ? (dedupXY[i * 2 + 1] ?? Number.NaN) : cell.y;
    } catch {
      continue;
    }
    if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
      continue;
    }
    if (Math.round(cellX) === pgx && Math.round(cellY) === pgy) {
      const pcx = originX + (cellX + 0.5) * tileSize;
      const pcy = originY + (cellY + 0.5) * tileSize;
      const onScreen =
        Number.isFinite(pcx) &&
        Number.isFinite(pcy) &&
        Number.isFinite(pcx - reachX) &&
        Number.isFinite(pcx + reachX) &&
        Number.isFinite(pcy - reachY) &&
        Number.isFinite(pcy + reachY) &&
        Number.isFinite(pcx - tileSize) &&
        Number.isFinite(pcx + tileSize) &&
        Number.isFinite(pcy - tileSize) &&
        Number.isFinite(pcy + tileSize) &&
        (!hasViewportBounds ||
          (pcx + reachX > 0 &&
            pcx - reachX < vpW &&
            pcy + reachY > 0 &&
            pcy - reachY < vpH));
      if (onScreen) {
        const seedFrac =
          (hashGridSeed(
            PHASE_SEED_SEAL_COURT_AMBIENT,
            PHASE_SEED_SEAL_COURT_AMBIENT_STR,
            pgx,
            pgy,
          ) %
            1000) /
          1000;
        SCRATCH_SEAL_COURT_EMITTERS.push(
          pcx,
          pcy,
          seedFrac,
          SEAL_COURT_PLAYER_RUNE_PEAK_ALPHA,
          SEAL_COURT_PLAYER_EMBER_PEAK_ALPHA,
          pgx,
          pgy,
        );
      }
      break;
    }
  }
}

/**
 * Zero-allocation collector for sparse deterministic even-parity antique-bronze plinth anchors.
 * When `farDarkOnly` is true, selects strictly unlit non-player plain-floor plinths outside BOTH
 * every confirmed-visible patrol lantern's warm light reach (`0.72 * lightRadius`) AND the
 * player's warm lantern light pool so far dark 3F halls always receive ambient life.
 */
function collectSealCourtPlinthEmitters(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  reachX: number,
  reachY: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  maxTotalFlatLen: number,
  farDarkOnly: boolean,
  hasValidPlayer: boolean,
  plx: number,
  ply: number,
  dedupXY: readonly number[] | null = null,
): void {
  for (
    let i = 0;
    i < visLen && SCRATCH_SEAL_COURT_EMITTERS.length < maxTotalFlatLen;
    i += 1
  ) {
    let cellX = Number.NaN;
    let cellY = Number.NaN;
    try {
      const cell = visibleWalkableCells[i];
      if (
        cell === undefined ||
        cell === null ||
        typeof cell !== 'object' ||
        !cell.walkable ||
        cell.fog !== 'visible'
      ) {
        continue;
      }
      const marker = readSafeEffectiveOverlayMarkerOrNull(cell);
      if (marker === null || isSealCourtGlowingMarker(marker) || (farDarkOnly && marker !== 'none')) {
        continue;
      }
      cellX = dedupXY !== null ? (dedupXY[i * 2] ?? Number.NaN) : cell.x;
      cellY = dedupXY !== null ? (dedupXY[i * 2 + 1] ?? Number.NaN) : cell.y;
    } catch {
      continue;
    }
    if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
      continue;
    }
    const gx = Math.round(cellX);
    const gy = Math.round(cellY);
    if (
      !isSealCourtPlinthAnchor(gx, gy) ||
      isTileOccupiedByPatrolLantern(gx, gy)
    ) {
      continue;
    }
    if (
      farDarkOnly &&
      (!isOutsidePlayerLanternLight(gx, gy, hasValidPlayer, plx, ply) ||
        !isOutsidePatrolLanternLight(gx, gy))
    ) {
      continue;
    }
    const cx = originX + (cellX + 0.5) * tileSize;
    const cy = originY + (cellY + 0.5) * tileSize;
    if (
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(cx - reachX) ||
      !Number.isFinite(cx + reachX) ||
      !Number.isFinite(cy - reachY) ||
      !Number.isFinite(cy + reachY) ||
      !Number.isFinite(cx - tileSize) ||
      !Number.isFinite(cx + tileSize) ||
      !Number.isFinite(cy - tileSize) ||
      !Number.isFinite(cy + tileSize)
    ) {
      continue;
    }
    if (
      hasViewportBounds &&
      (cx + reachX <= 0 ||
        cx - reachX >= vpW ||
        cy + reachY <= 0 ||
        cy - reachY >= vpH)
    ) {
      continue;
    }
    if (hasSealCourtEmitterCoord(gx, gy)) {
      continue;
    }
    const seedFrac =
      (hashGridSeed(
        PHASE_SEED_SEAL_COURT_AMBIENT,
        PHASE_SEED_SEAL_COURT_AMBIENT_STR,
        gx,
        gy,
      ) %
        1000) /
      1000;
    SCRATCH_SEAL_COURT_EMITTERS.push(
      cx,
      cy,
      seedFrac,
      SEAL_COURT_AMBIENT_RUNE_PEAK_ALPHA,
      SEAL_COURT_AMBIENT_EMBER_PEAK_ALPHA,
      gx,
      gy,
    );
  }
}

/**
 * Renders 3F「镇碑古庭」floor-hugging dual-channel live ritual atmosphere clipped strictly
 * to visible walkable tiles:
 * - Pass A (1 `strokeStyle` write, `SEAL_COURT_VERDIGRIS_PATINA` `#002730` deep oxidized bronze
 *   verdigris): slowly breathing chamfered octagonal ceremonial seal contours with four inlaid
 *   45-degree inner corner tenon bars batched in the same path (4.8s cycle, outer band 0.36..0.41*ts)
 *   that break 3F's warm-umber monotony and frame patrol-lantern cardinal neighbor tiles in crisp
 *   cool contrast.
 * - Pass B (1 `fillStyle` write, `theme.palette.accentBright` antique gold): 2 rising, gently
 *   swaying 4-vertex vertical ceremonial incense-ash diamond motes per active emitter on outer
 *   lanes that strictly clear recessed plinth Variant A inner bronze cores (±0.062*ts).
 *
 * Strictly gated to `theme.floor === 3` with zero per-frame heap allocations, zero `withAlpha()`
 * cache churn, pre-cap single-tile off-screen culling, reserved distant-hall unlit bronze plinth
 * slots when patrol lanterns are active, zero stacking on `boss`/`exit`/patrol-lantern center
 * tiles, and IEEE-754 ULP-safe horizontal run-length clip merging.
 */
export function drawSealCourtAmbientOverlay(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  playerX?: number,
  playerY?: number,
  viewportWidth?: number,
  viewportHeight?: number,
  patrolLanterns?: readonly PatrolLanternRenderItem[],
  gridCells?: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth?: number,
  gridHeight?: number,
  cellLookup?: ReadonlyMap<string, DungeonRenderCell> | null,
  allCells?: readonly DungeonRenderCell[] | null,
): void {
  drawSealCourtAmbientOverlayInternal(
    ctx,
    visibleWalkableCells,
    originX,
    originY,
    tileSize,
    theme,
    t,
    playerX,
    playerY,
    viewportWidth,
    viewportHeight,
    patrolLanterns,
    gridCells ?? null,
    gridWidth ?? 0,
    gridHeight ?? 0,
    sanitizePublicCellLookup(cellLookup),
    allCells ?? null,
    undefined,
    undefined,
    false,
  );
}

function drawSealCourtAmbientOverlayInternal(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  playerX: number | undefined,
  playerY: number | undefined,
  viewportWidth: number | undefined,
  viewportHeight: number | undefined,
  patrolLanterns: readonly PatrolLanternRenderItem[] | undefined,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  allCells: readonly DungeonRenderCell[] | null,
  hoverPlayerGridX?: number,
  hoverPlayerGridY?: number,
  fromViewport = false,
): void {
  if (
    !hasBasicCanvasCtx(ctx) ||
    typeof ctx.closePath !== 'function' ||
    theme === null ||
    theme === undefined ||
    typeof theme !== 'object'
  ) {
    return;
  }
  let themeFloor: unknown;
  let accentBright = '';
  try {
    themeFloor = theme.floor;
    const palette = theme.palette;
    if (palette === null || palette === undefined || typeof palette !== 'object') {
      return;
    }
    const rawAccentBright: unknown = palette.accentBright;
    if (typeof rawAccentBright !== 'string' || rawAccentBright.length === 0) {
      return;
    }
    accentBright = rawAccentBright;
  } catch {
    return;
  }
  const visLen = readSafeCellListLength(visibleWalkableCells);
  if (
    themeFloor !== 3 ||
    visLen === 0 ||
    !Number.isFinite(tileSize) ||
    tileSize < 12 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }

  const maxRuneHalf = tileSize * 0.41;
  const scaledRuneLw = (1.75 * tileSize) / TILE_METRICS.size;
  const runeLineWidth = Number.isFinite(scaledRuneLw)
    ? Math.min(tileSize * 0.085, Math.max(1.0, scaledRuneLw))
    : Number.POSITIVE_INFINITY;
  const maxRiseY = tileSize * 0.34;
  const maxSwayX = tileSize * 0.065;
  const maxEmberRx = Math.max(0.95, tileSize * 0.059);
  const maxEmberRy = maxEmberRx * 1.38;
  const reachX = Math.max(maxRuneHalf + runeLineWidth, tileSize * 0.305 + maxSwayX + maxEmberRx);
  const reachY = Math.max(maxRuneHalf + runeLineWidth, maxRiseY + maxEmberRy);
  if (
    !Number.isFinite(maxRuneHalf) ||
    maxRuneHalf <= 0 ||
    !Number.isFinite(runeLineWidth) ||
    runeLineWidth <= 0 ||
    !Number.isFinite(maxRiseY) ||
    maxRiseY <= 0 ||
    !Number.isFinite(maxSwayX) ||
    maxSwayX <= 0 ||
    !Number.isFinite(maxEmberRx) ||
    maxEmberRx <= 0 ||
    !Number.isFinite(maxEmberRy) ||
    maxEmberRy <= 0 ||
    !Number.isFinite(reachX) ||
    reachX <= 0 ||
    !Number.isFinite(reachY) ||
    reachY <= 0
  ) {
    return;
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const safeT = normalizeTime(t);
  const vpW =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : 0;
  const vpH =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : 0;
  const hasViewportBounds = vpW > 0 && vpH > 0;
  const maxFlatLen = MAX_SEAL_COURT_EMITTERS * SEAL_COURT_EMITTER_STRIDE;
  const patrolCapFlatLen = MAX_SEAL_COURT_PATROL_EMITTERS * SEAL_COURT_EMITTER_STRIDE;
  const hasValidPlayer =
    typeof playerX === 'number' &&
    Number.isFinite(playerX) &&
    typeof playerY === 'number' &&
    Number.isFinite(playerY);
  const plx = hasValidPlayer ? playerX : 0;
  const ply = hasValidPlayer ? playerY : 0;
  const pgx = hasValidPlayer ? Math.round(plx) : 0;
  const pgy = hasValidPlayer ? Math.round(ply) : 0;

  SCRATCH_SEAL_COURT_EMITTERS.length = 0;
  SCRATCH_SEAL_COURT_RUNES.length = 0;
  SCRATCH_SEAL_COURT_EMBERS.length = 0;
  SCRATCH_SEAL_COURT_CLIP_CELLS.length = 0;
  SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length = 0;
  SCRATCH_SEAL_COURT_PATROL_NEIGHBORS.length = 0;

  try {
    const needsVisibleDedup = !fromViewport && visLen > 1;
    const effectiveCells: readonly DungeonRenderCell[] = needsVisibleDedup
      ? SCRATCH_COURTYARD_DEDUP_CELLS
      : visibleWalkableCells;
    const effectiveLen = needsVisibleDedup
      ? buildOverlayLastWinsVisibleCells(visibleWalkableCells, visLen)
      : visLen;
    if (effectiveLen === 0) {
      return;
    }
    const effectiveDedupXY: readonly number[] | null = needsVisibleDedup
      ? SCRATCH_COURTYARD_DEDUP_XY
      : null;

    // 0. Resolve confirmed-visible walkable patrol lanterns once across the full dungeon grid so
    //    off-buffer visible lanterns stay aligned with Pass 2c/Pass 3 during static-cache pan while
    //    hidden/behind-wall lanterns never leak Fog-of-War state ([WORLD-AUD-23.1], [WORLD-AUD-25.1]),
    //    and pre-collect all valid cardinal flanks in a single pass for Pass 1a / 1b / 4c ([R122-4]).
    collectSealCourtVisiblePatrolLanterns(
      effectiveCells,
      effectiveLen,
      patrolLanterns,
      originX,
      originY,
      tileSize,
      hasViewportBounds,
      vpW,
      vpH,
      gridCells,
      gridWidth,
      gridHeight,
      cellLookup,
      allCells,
      hoverPlayerGridX !== undefined ? hoverPlayerGridX : hasValidPlayer ? pgx : undefined,
      hoverPlayerGridY !== undefined ? hoverPlayerGridY : hasValidPlayer ? pgy : undefined,
      effectiveDedupXY,
    );
    precollectSealCourtPatrolNeighbors(effectiveCells, effectiveLen, effectiveDedupXY);

    // 1. Prioritize visible walkable cardinal neighbors of visible 3F patrol lanterns up to 4 slots
    //    (Pass 1a: up to 2 balanced opposing flanks per visible lantern so 2+ lanterns share fairly;
    //    Pass 1b: finish up to 4 slots so a single visible lantern still frames all 4 cardinal tiles).
    collectSealCourtPatrolNeighbors(
      originX,
      originY,
      tileSize,
      reachX,
      reachY,
      hasViewportBounds,
      vpW,
      vpH,
      patrolCapFlatLen,
      2,
    );
    if (
      SCRATCH_SEAL_COURT_EMITTERS.length > 0 &&
      SCRATCH_SEAL_COURT_EMITTERS.length < patrolCapFlatLen
    ) {
      collectSealCourtPatrolNeighbors(
        originX,
        originY,
        tileSize,
        reachX,
        reachY,
        hasViewportBounds,
        vpW,
        vpH,
        patrolCapFlatLen,
        4,
      );
    }

    const hasActivePatrolRing = SCRATCH_SEAL_COURT_EMITTERS.length > 0;
    const hasWarmLightSource =
      hasActivePatrolRing || hasValidPlayer || SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length > 0;
    const prePlinthFlatLen = hasWarmLightSource
      ? MAX_SEAL_COURT_PRE_PLINTH_EMITTERS * SEAL_COURT_EMITTER_STRIDE
      : maxFlatLen;

    // 2. Visible walkable 3F non-glowing core landmark tiles ('altar' | 'elite' | 'vault' | 'sanctuary' | 'relic' | 'entrance');
    //    whenever any warm light source is active (player or visible patrol lantern), cap combined Loop 1+2+3 at 6 slots
    //    first to guarantee >= 2 far dark-hall plinths ([WORLD-AUD-25.3]).
    collectSealCourtLandmarkEmitters(
      effectiveCells,
      effectiveLen,
      originX,
      originY,
      tileSize,
      reachX,
      reachY,
      hasViewportBounds,
      vpW,
      vpH,
      prePlinthFlatLen,
      effectiveDedupXY,
    );

    // 3. Player's current visible walkable tile if on-screen, not occupied by a patrol lantern or
    //    pulsing boss/exit seal, and within the pre-plinth slot budget.
    collectSealCourtPlayerEmitter(
      effectiveCells,
      effectiveLen,
      originX,
      originY,
      tileSize,
      reachX,
      reachY,
      hasViewportBounds,
      vpW,
      vpH,
      hasValidPlayer,
      pgx,
      pgy,
      prePlinthFlatLen,
      effectiveDedupXY,
    );

    // 4a. Reserved distant unlit bronze plinth pass: prioritize visible even-parity bare-hall plinth
    //     anchors strictly outside BOTH confirmed-visible patrol lanterns (0.72x lightRadius) AND the
    //     player's warm lantern light pool so dark far-hall plinths are never starved by warm-lit rows.
    if (hasWarmLightSource && SCRATCH_SEAL_COURT_EMITTERS.length < maxFlatLen) {
      collectSealCourtPlinthEmitters(
        effectiveCells,
        effectiveLen,
        originX,
        originY,
        tileSize,
        reachX,
        reachY,
        hasViewportBounds,
        vpW,
        vpH,
        maxFlatLen,
        true,
        hasValidPlayer,
        plx,
        ply,
        effectiveDedupXY,
      );
    }

    // 4b. If reserved far dark-hall plinths did not saturate all 8 slots, backfill remaining focal
    //     landmarks and player tile before patrol-ring flank backfill (4c) & general plinth anchors (4d).
    if (hasWarmLightSource && SCRATCH_SEAL_COURT_EMITTERS.length < maxFlatLen) {
      collectSealCourtLandmarkEmitters(
        effectiveCells,
        effectiveLen,
        originX,
        originY,
        tileSize,
        reachX,
        reachY,
        hasViewportBounds,
        vpW,
        vpH,
        maxFlatLen,
        effectiveDedupXY,
      );
      collectSealCourtPlayerEmitter(
        effectiveCells,
        effectiveLen,
        originX,
        originY,
        tileSize,
        reachX,
        reachY,
        hasViewportBounds,
        vpW,
        vpH,
        hasValidPlayer,
        pgx,
        pgy,
        maxFlatLen,
        effectiveDedupXY,
      );
    }

    // 4c. Patrol-lantern flank backfill BEFORE general plinth backfill so even-parity cardinal
    //     flanks of visible patrol lanterns always receive FOCAL peak alpha (0.90 / 0.0365)
    //     rather than being downgraded to AMBIENT (0.70 / 0.022) in compact multi-lantern rooms.
    if (hasActivePatrolRing && SCRATCH_SEAL_COURT_EMITTERS.length < maxFlatLen) {
      collectSealCourtPatrolNeighbors(
        originX,
        originY,
        tileSize,
        reachX,
        reachY,
        hasViewportBounds,
        vpW,
        vpH,
        maxFlatLen,
        4,
      );
    }

    // 4d. General sparse deterministic even-parity antique-bronze plinth anchors aligned with
    //     floorThemes.ts so bare 3F rooms and bronze corridors breathe ceremonially up to 8 slots.
    if (SCRATCH_SEAL_COURT_EMITTERS.length < maxFlatLen) {
      collectSealCourtPlinthEmitters(
        effectiveCells,
        effectiveLen,
        originX,
        originY,
        tileSize,
        reachX,
        reachY,
        hasViewportBounds,
        vpW,
        vpH,
        maxFlatLen,
        false,
        hasValidPlayer,
        plx,
        ply,
        effectiveDedupXY,
      );
    }

    if (SCRATCH_SEAL_COURT_EMITTERS.length === 0) {
      return;
    }

    // 5. Precompute Pass A verdigris runes and Pass B rising gold diamond embers, tightening their
    //    exact screen envelope BEFORE touching ctx.save()/ctx.clip().
    const timeCycle = safeT / SEAL_COURT_PERIOD_SEC;
    let envMinX = Number.POSITIVE_INFINITY;
    let envMinY = Number.POSITIVE_INFINITY;
    let envMaxX = Number.NEGATIVE_INFINITY;
    let envMaxY = Number.NEGATIVE_INFINITY;

    for (
      let idx = 0;
      idx < SCRATCH_SEAL_COURT_EMITTERS.length;
      idx += SEAL_COURT_EMITTER_STRIDE
    ) {
      const cx = SCRATCH_SEAL_COURT_EMITTERS[idx];
      const cy = SCRATCH_SEAL_COURT_EMITTERS[idx + 1];
      const seedFrac = SCRATCH_SEAL_COURT_EMITTERS[idx + 2];
      const peakRuneAlpha = SCRATCH_SEAL_COURT_EMITTERS[idx + 3];
      const peakEmberAlpha = SCRATCH_SEAL_COURT_EMITTERS[idx + 4];
      if (
        cx === undefined ||
        cy === undefined ||
        seedFrac === undefined ||
        peakRuneAlpha === undefined ||
        peakEmberAlpha === undefined
      ) {
        continue;
      }

      // Pass A: slowly breathing chamfered octagonal verdigris seal contour (4.8s period, 0.36..0.41*ts outer band).
      const rawRunePhase = timeCycle + seedFrac;
      const runeP = Number.isFinite(rawRunePhase) ? rawRunePhase - Math.floor(rawRunePhase) : 0;
      const breath = 0.5 - 0.5 * Math.cos(runeP * Math.PI * 2);
      const runeAlpha = peakRuneAlpha * (0.56 + 0.44 * breath);
      const halfExtent = tileSize * (0.36 + 0.05 * breath);
      const runePad = halfExtent + runeLineWidth;
      const rMinX = cx - runePad;
      const rMaxX = cx + runePad;
      const rMinY = cy - runePad;
      const rMaxY = cy + runePad;
      if (
        Number.isFinite(runeAlpha) &&
        runeAlpha >= 0.002 &&
        Number.isFinite(halfExtent) &&
        halfExtent > 0 &&
        Number.isFinite(rMinX) &&
        Number.isFinite(rMaxX) &&
        Number.isFinite(rMinY) &&
        Number.isFinite(rMaxY)
      ) {
        if (rMinX < envMinX) envMinX = rMinX;
        if (rMaxX > envMaxX) envMaxX = rMaxX;
        if (rMinY < envMinY) envMinY = rMinY;
        if (rMaxY > envMaxY) envMaxY = rMaxY;
        SCRATCH_SEAL_COURT_RUNES.push(cx, cy, halfExtent, runeAlpha);
      }

      // Pass B: 2 rising & gently swaying antique-gold incense diamond motes per emitter
      // on outer lanes (|ex - cx| - drx > 0.068*ts, clearing plinth Variant A ±0.062*ts inner bronze core).
      const xJitter = (seedFrac - 0.5) * 0.05 * tileSize;
      for (let m = 0; m < SEAL_COURT_EMBERS_PER_EMITTER; m += 1) {
        const phaseOff = SEAL_COURT_EMBER_PHASE_OFFSETS[m];
        const laneXFrac = SEAL_COURT_EMBER_LANE_X_FRAC[m];
        if (phaseOff === undefined || laneXFrac === undefined) {
          continue;
        }
        const rawPhase = timeCycle + seedFrac + phaseOff;
        const p = Number.isFinite(rawPhase) ? rawPhase - Math.floor(rawPhase) : 0;
        const sinEnv = Math.sin(p * Math.PI);
        if (sinEnv <= 0.001) {
          continue;
        }
        const env = Math.pow(sinEnv, 0.78);
        const emberAlpha = peakEmberAlpha * env;
        if (emberAlpha < 0.002) {
          continue;
        }
        const dy = (0.34 - p * 0.68) * tileSize;
        const swayX =
          Math.sin((p * 1.5 + seedFrac * 2.1 + m * 0.5) * Math.PI * 2) * maxSwayX;
        const ex = cx + laneXFrac * tileSize + xJitter + swayX;
        const ey = cy + dy;
        const drx = Math.max(0.95, tileSize * (0.046 + 0.013 * sinEnv));
        const dry = drx * 1.38;
        const eMinX = ex - drx;
        const eMaxX = ex + drx;
        const eMinY = ey - dry;
        const eMaxY = ey + dry;
        if (
          !Number.isFinite(ex) ||
          !Number.isFinite(ey) ||
          !Number.isFinite(drx) ||
          !Number.isFinite(dry) ||
          !Number.isFinite(eMinX) ||
          !Number.isFinite(eMaxX) ||
          !Number.isFinite(eMinY) ||
          !Number.isFinite(eMaxY)
        ) {
          continue;
        }
        if (eMinX < envMinX) envMinX = eMinX;
        if (eMaxX > envMaxX) envMaxX = eMaxX;
        if (eMinY < envMinY) envMinY = eMinY;
        if (eMaxY > envMaxY) envMaxY = eMaxY;
        SCRATCH_SEAL_COURT_EMBERS.push(ex, ey, drx, dry, emberAlpha);
      }
    }

    if (
      (SCRATCH_SEAL_COURT_RUNES.length === 0 && SCRATCH_SEAL_COURT_EMBERS.length === 0) ||
      !Number.isFinite(envMinX) ||
      !Number.isFinite(envMaxX) ||
      !Number.isFinite(envMinY) ||
      !Number.isFinite(envMaxY)
    ) {
      return;
    }

    // 6. Dual-filter visible walkable clip cells (viewport bounds AND active envelope/emitter reach)
    //    BEFORE ctx.save()/ctx.clip(), then sort in-place for IEEE-754 ULP-safe horizontal run merging.
    const canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
    if (canClip) {
      const emitterLen = SCRATCH_SEAL_COURT_EMITTERS.length;
      const singleEmitter = emitterLen === SEAL_COURT_EMITTER_STRIDE;
      for (let j = 0; j < effectiveLen; j += 1) {
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        try {
          const cell = effectiveCells[j];
          if (
            cell === undefined ||
            cell === null ||
            typeof cell !== 'object' ||
            !cell.walkable ||
            cell.fog !== 'visible'
          ) {
            continue;
          }
          cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[j * 2] ?? Number.NaN) : cell.x;
          cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[j * 2 + 1] ?? Number.NaN) : cell.y;
        } catch {
          continue;
        }
        if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (
          !Number.isFinite(rx) ||
          !Number.isFinite(ry) ||
          !Number.isFinite(rxEnd) ||
          !Number.isFinite(ryEnd)
        ) {
          continue;
        }
        if (hasViewportBounds && (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH)) {
          continue;
        }
        if (rxEnd <= envMinX || rx >= envMaxX || ryEnd <= envMinY || ry >= envMaxY) {
          continue;
        }
        let hitsEmitter = singleEmitter;
        if (!hitsEmitter) {
          for (let k = 0; k < emitterLen; k += SEAL_COURT_EMITTER_STRIDE) {
            const ecx = SCRATCH_SEAL_COURT_EMITTERS[k];
            const ecy = SCRATCH_SEAL_COURT_EMITTERS[k + 1];
            if (ecx === undefined || ecy === undefined) {
              continue;
            }
            if (
              rxEnd > ecx - reachX &&
              rx < ecx + reachX &&
              ryEnd > ecy - reachY &&
              ry < ecy + reachY
            ) {
              hitsEmitter = true;
              break;
            }
          }
        }
        if (!hitsEmitter) {
          continue;
        }
        SCRATCH_SEAL_COURT_CLIP_CELLS.push(cellY, cellX, rx, ry);
      }
      if (SCRATCH_SEAL_COURT_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_SEAL_COURT_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const emittedClipRects = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_SEAL_COURT_CLIP_CELLS,
          tileSize,
        );
        if (emittedClipRects === 0) {
          return;
        }
        ctx.clip();
      }

      // Pass A (<= 1 strokeStyle write): cold oxidized bronze-verdigris chamfered octagonal seal
      // contours + four inlaid 45-degree inner corner tenon bars batched into the same path.
      if (SCRATCH_SEAL_COURT_RUNES.length > 0) {
        safeSetLineDash(ctx, EMPTY_LINE_DASH);
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        ctx.lineWidth = runeLineWidth;
        ctx.strokeStyle = SEAL_COURT_VERDIGRIS_PATINA;
        for (let i = 0; i < SCRATCH_SEAL_COURT_RUNES.length; i += SEAL_COURT_RUNE_STRIDE) {
          const cx = SCRATCH_SEAL_COURT_RUNES[i];
          const cy = SCRATCH_SEAL_COURT_RUNES[i + 1];
          const halfExtent = SCRATCH_SEAL_COURT_RUNES[i + 2];
          const runeAlpha = SCRATCH_SEAL_COURT_RUNES[i + 3];
          if (
            cx === undefined ||
            cy === undefined ||
            halfExtent === undefined ||
            runeAlpha === undefined
          ) {
            continue;
          }
          writeSafeGlobalAlpha(ctx, baseAlpha * runeAlpha);
          const chamfer = halfExtent * 0.3;
          const tenonOuter = halfExtent * 0.88;
          const tenonInner = halfExtent * 0.7;
          ctx.beginPath();
          ctx.moveTo(cx - halfExtent + chamfer, cy - halfExtent);
          ctx.lineTo(cx + halfExtent - chamfer, cy - halfExtent);
          ctx.lineTo(cx + halfExtent, cy - halfExtent + chamfer);
          ctx.lineTo(cx + halfExtent, cy + halfExtent - chamfer);
          ctx.lineTo(cx + halfExtent - chamfer, cy + halfExtent);
          ctx.lineTo(cx - halfExtent + chamfer, cy + halfExtent);
          ctx.lineTo(cx - halfExtent, cy + halfExtent - chamfer);
          ctx.lineTo(cx - halfExtent, cy - halfExtent + chamfer);
          ctx.closePath();
          ctx.moveTo(cx + tenonInner, cy - tenonOuter);
          ctx.lineTo(cx + tenonOuter, cy - tenonInner);
          ctx.moveTo(cx + tenonOuter, cy + tenonInner);
          ctx.lineTo(cx + tenonInner, cy + tenonOuter);
          ctx.moveTo(cx - tenonInner, cy + tenonOuter);
          ctx.lineTo(cx - tenonOuter, cy + tenonInner);
          ctx.moveTo(cx - tenonOuter, cy - tenonInner);
          ctx.lineTo(cx - tenonInner, cy - tenonOuter);
          ctx.stroke();
        }
      }

      // Pass B (<= 1 fillStyle write): rising ceremonial antique-gold incense-ash diamond motes.
      if (SCRATCH_SEAL_COURT_EMBERS.length > 0) {
        ctx.fillStyle = accentBright;
        for (let i = 0; i < SCRATCH_SEAL_COURT_EMBERS.length; i += SEAL_COURT_EMBER_STRIDE) {
          const ex = SCRATCH_SEAL_COURT_EMBERS[i];
          const ey = SCRATCH_SEAL_COURT_EMBERS[i + 1];
          const drx = SCRATCH_SEAL_COURT_EMBERS[i + 2];
          const dry = SCRATCH_SEAL_COURT_EMBERS[i + 3];
          const emberAlpha = SCRATCH_SEAL_COURT_EMBERS[i + 4];
          if (
            ex === undefined ||
            ey === undefined ||
            drx === undefined ||
            dry === undefined ||
            emberAlpha === undefined
          ) {
            continue;
          }
          writeSafeGlobalAlpha(ctx, baseAlpha * emberAlpha);
          ctx.beginPath();
          ctx.moveTo(ex, ey - dry);
          ctx.lineTo(ex + drx, ey);
          ctx.lineTo(ex, ey + dry);
          ctx.lineTo(ex - drx, ey);
          ctx.closePath();
          ctx.fill();
        }
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
  } finally {
    SCRATCH_SEAL_COURT_EMITTERS.length = 0;
    SCRATCH_SEAL_COURT_RUNES.length = 0;
    SCRATCH_SEAL_COURT_EMBERS.length = 0;
    SCRATCH_SEAL_COURT_CLIP_CELLS.length = 0;
    SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length = 0;
    SCRATCH_SEAL_COURT_PATROL_NEIGHBORS.length = 0;
    if (!fromViewport) {
      SCRATCH_COURTYARD_DEDUP_CELLS.length = 0;
      SCRATCH_COURTYARD_DEDUP_XY.length = 0;
    }
  }
}

/**
 * Evaluates unchecked (`flag === 0`) off-screen apron candidates stashed in
 * `SCRATCH_BELL_RESONANCE_WAVES` (stride 7: `[cx, cy, phaseOffset, peakAlpha, gx, gy, flag]`)
 * against on-screen visible walkable tiles in a single pass (exact circle-vs-rect with finite
 * `reachSq` overflow AABB fallback), then compacts ONLY confirmed-reachable (`flag === 1`)
 * entries in-place up to `MAX_BELL_RESONANCE_EMITTERS` so bounded scratch never overflows past
 * 72 walled-off apron tiles while preserving strict tier/scan priority ([WORLD-AUD-25.4]).
 * Returns the count of confirmed-reachable entries kept.
 */
function compactReachableBellOffscreenStash(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  vpW: number,
  vpH: number,
  reach: number,
  dedupXY: readonly number[] | null = null,
): number {
  const offscreenStride = 7;
  const stashLen = SCRATCH_BELL_RESONANCE_WAVES.length;
  if (stashLen === 0) {
    return 0;
  }

  let remainingUnmarked = 0;
  for (let s = 0; s < stashLen; s += offscreenStride) {
    if (SCRATCH_BELL_RESONANCE_WAVES[s + 6] !== 1) {
      remainingUnmarked += 1;
    }
  }

  if (remainingUnmarked > 0) {
    const reachSq = reach * reach;
    const hasFiniteReachSq = Number.isFinite(reachSq * 2);
    for (let j = 0; j < visLen && remainingUnmarked > 0; j += 1) {
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const cell = visibleWalkableCells[j];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          !cell.walkable ||
          cell.fog !== 'visible'
        ) {
          continue;
        }
        cellX = dedupXY !== null ? (dedupXY[j * 2] ?? Number.NaN) : cell.x;
        cellY = dedupXY !== null ? (dedupXY[j * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const rx = originX + cellX * tileSize;
      const ry = originY + cellY * tileSize;
      const rxEnd = rx + tileSize;
      const ryEnd = ry + tileSize;
      if (
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        !Number.isFinite(rxEnd) ||
        !Number.isFinite(ryEnd)
      ) {
        continue;
      }
      if (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH) {
        continue;
      }
      if (rx >= reach && rxEnd <= vpW - reach && ry >= reach && ryEnd <= vpH - reach) {
        continue;
      }
      const vRx = rx > 0 ? rx : 0;
      const vRxEnd = rxEnd < vpW ? rxEnd : vpW;
      const vRy = ry > 0 ? ry : 0;
      const vRyEnd = ryEnd < vpH ? ryEnd : vpH;
      for (let s = 0; s < stashLen; s += offscreenStride) {
        if (SCRATCH_BELL_RESONANCE_WAVES[s + 6] === 1) {
          continue;
        }
        const ecx = SCRATCH_BELL_RESONANCE_WAVES[s];
        const ecy = SCRATCH_BELL_RESONANCE_WAVES[s + 1];
        if (ecx === undefined || ecy === undefined) {
          continue;
        }
        if (
          vRxEnd > ecx - reach &&
          vRx < ecx + reach &&
          vRyEnd > ecy - reach &&
          vRy < ecy + reach
        ) {
          let hitsCircle = true;
          if (hasFiniteReachSq) {
            const clampedX = ecx < vRx ? vRx : ecx > vRxEnd ? vRxEnd : ecx;
            const clampedY = ecy < vRy ? vRy : ecy > vRyEnd ? vRyEnd : ecy;
            const dx = ecx - clampedX;
            const dy = ecy - clampedY;
            hitsCircle = dx * dx + dy * dy < reachSq;
          }
          if (hitsCircle) {
            SCRATCH_BELL_RESONANCE_WAVES[s + 6] = 1;
            remainingUnmarked -= 1;
          }
        }
      }
    }
  }

  const maxKeptLen = MAX_BELL_RESONANCE_EMITTERS * offscreenStride;
  let writeIdx = 0;
  for (let s = 0; s < stashLen && writeIdx < maxKeptLen; s += offscreenStride) {
    if (SCRATCH_BELL_RESONANCE_WAVES[s + 6] !== 1) {
      continue;
    }
    const ecx = SCRATCH_BELL_RESONANCE_WAVES[s];
    const ecy = SCRATCH_BELL_RESONANCE_WAVES[s + 1];
    const phaseOffset = SCRATCH_BELL_RESONANCE_WAVES[s + 2];
    const peakAlpha = SCRATCH_BELL_RESONANCE_WAVES[s + 3];
    const egx = SCRATCH_BELL_RESONANCE_WAVES[s + 4];
    const egy = SCRATCH_BELL_RESONANCE_WAVES[s + 5];
    if (
      ecx === undefined ||
      ecy === undefined ||
      phaseOffset === undefined ||
      peakAlpha === undefined ||
      egx === undefined ||
      egy === undefined
    ) {
      continue;
    }
    if (writeIdx !== s) {
      SCRATCH_BELL_RESONANCE_WAVES[writeIdx] = ecx;
      SCRATCH_BELL_RESONANCE_WAVES[writeIdx + 1] = ecy;
      SCRATCH_BELL_RESONANCE_WAVES[writeIdx + 2] = phaseOffset;
      SCRATCH_BELL_RESONANCE_WAVES[writeIdx + 3] = peakAlpha;
      SCRATCH_BELL_RESONANCE_WAVES[writeIdx + 4] = egx;
      SCRATCH_BELL_RESONANCE_WAVES[writeIdx + 5] = egy;
      SCRATCH_BELL_RESONANCE_WAVES[writeIdx + 6] = 1;
    }
    writeIdx += offscreenStride;
  }
  SCRATCH_BELL_RESONANCE_WAVES.length = writeIdx;
  return writeIdx / offscreenStride;
}

function tryStashBellResonanceOffscreenCandidate(
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  vpW: number,
  vpH: number,
  reach: number,
  cx: number,
  cy: number,
  phaseOffset: number,
  peakAlpha: number,
  gx: number,
  gy: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  dedupXY: readonly number[] | null = null,
): number {
  let confirmed = confirmedReachableOffscreen;
  if (confirmed >= MAX_BELL_RESONANCE_EMITTERS) {
    return confirmed;
  }
  if (SCRATCH_BELL_RESONANCE_WAVES.length >= maxOffscreenStashLen) {
    confirmed = compactReachableBellOffscreenStash(
      visibleWalkableCells,
      visLen,
      originX,
      originY,
      tileSize,
      vpW,
      vpH,
      reach,
      dedupXY,
    );
  }
  if (
    confirmed < MAX_BELL_RESONANCE_EMITTERS &&
    SCRATCH_BELL_RESONANCE_WAVES.length < maxOffscreenStashLen
  ) {
    SCRATCH_BELL_RESONANCE_WAVES.push(cx, cy, phaseOffset, peakAlpha, gx, gy, 0);
  }
  return confirmed;
}

function tryCollectBellResonanceApronFocalCell(
  cell: DungeonRenderCell | undefined,
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  vpW: number,
  vpH: number,
  reach: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  dedupXY: readonly number[] | null = null,
): number {
  let cellX = Number.NaN;
  let cellY = Number.NaN;
  try {
    if (
      cell === undefined ||
      cell === null ||
      typeof cell !== 'object' ||
      !cell.walkable ||
      cell.fog !== 'visible'
    ) {
      return confirmedReachableOffscreen;
    }
    const marker = readSafeEffectiveOverlayMarker(cell);
    if (marker !== 'boss' && marker !== 'exit' && marker !== 'altar') {
      return confirmedReachableOffscreen;
    }
    cellX = cell.x;
    cellY = cell.y;
  } catch {
    return confirmedReachableOffscreen;
  }
  if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
    return confirmedReachableOffscreen;
  }
  const gx = Math.round(cellX);
  const gy = Math.round(cellY);
  const rx = originX + cellX * tileSize;
  const ry = originY + cellY * tileSize;
  const rxEnd = rx + tileSize;
  const ryEnd = ry + tileSize;
  const cx = originX + (cellX + 0.5) * tileSize;
  const cy = originY + (cellY + 0.5) * tileSize;
  if (
    !Number.isFinite(rx) ||
    !Number.isFinite(ry) ||
    !Number.isFinite(rxEnd) ||
    !Number.isFinite(ryEnd) ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(cx - reach) ||
    !Number.isFinite(cx + reach) ||
    !Number.isFinite(cy - reach) ||
    !Number.isFinite(cy + reach)
  ) {
    return confirmedReachableOffscreen;
  }
  if (rxEnd > 0 && rx < vpW && ryEnd > 0 && ry < vpH) {
    return confirmedReachableOffscreen;
  }
  if (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH) {
    return confirmedReachableOffscreen;
  }
  for (let k = 0; k < SCRATCH_BELL_RESONANCE_XY.length; k += BELL_RESONANCE_STRIDE) {
    if (SCRATCH_BELL_RESONANCE_XY[k + 4] === gx && SCRATCH_BELL_RESONANCE_XY[k + 5] === gy) {
      return confirmedReachableOffscreen;
    }
  }
  const offscreenStride = 7;
  for (let k = 0; k < SCRATCH_BELL_RESONANCE_WAVES.length; k += offscreenStride) {
    if (SCRATCH_BELL_RESONANCE_WAVES[k + 4] === gx && SCRATCH_BELL_RESONANCE_WAVES[k + 5] === gy) {
      return confirmedReachableOffscreen;
    }
  }
  const phaseOffset =
    (hashGridSeed(PHASE_SEED_BELL_RESONANCE, PHASE_SEED_BELL_RESONANCE_STR, gx, gy) % 1000) / 1000;
  return tryStashBellResonanceOffscreenCandidate(
    visibleWalkableCells,
    visLen,
    originX,
    originY,
    tileSize,
    vpW,
    vpH,
    reach,
    cx,
    cy,
    phaseOffset,
    BELL_RESONANCE_FOCAL_PEAK_ALPHA,
    gx,
    gy,
    maxOffscreenStashLen,
    confirmedReachableOffscreen,
    dedupXY,
  );
}

function tryEmitBellResonanceMatchedCell(
  cellX: number,
  cellY: number,
  gx: number,
  gy: number,
  peakAlpha: number,
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  reach: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  dedupXY: readonly number[] | null = null,
): number {
  const rx = originX + cellX * tileSize;
  const ry = originY + cellY * tileSize;
  const rxEnd = rx + tileSize;
  const ryEnd = ry + tileSize;
  const pcx = originX + (cellX + 0.5) * tileSize;
  const pcy = originY + (cellY + 0.5) * tileSize;
  const inBounds =
    Number.isFinite(rx) &&
    Number.isFinite(ry) &&
    Number.isFinite(rxEnd) &&
    Number.isFinite(ryEnd) &&
    Number.isFinite(pcx) &&
    Number.isFinite(pcy) &&
    Number.isFinite(pcx - reach) &&
    Number.isFinite(pcx + reach) &&
    Number.isFinite(pcy - reach) &&
    Number.isFinite(pcy + reach) &&
    (!hasViewportBounds ||
      (pcx + reach > 0 && pcx - reach < vpW && pcy + reach > 0 && pcy - reach < vpH));
  if (!inBounds) {
    return confirmedReachableOffscreen;
  }
  const phaseOffset =
    (hashGridSeed(PHASE_SEED_BELL_RESONANCE, PHASE_SEED_BELL_RESONANCE_STR, gx, gy) % 1000) / 1000;
  const isOnScreenTile = !hasViewportBounds || (rxEnd > 0 && rx < vpW && ryEnd > 0 && ry < vpH);
  if (isOnScreenTile) {
    SCRATCH_BELL_RESONANCE_XY.push(pcx, pcy, phaseOffset, peakAlpha, gx, gy);
    return confirmedReachableOffscreen;
  }
  return tryStashBellResonanceOffscreenCandidate(
    visibleWalkableCells,
    visLen,
    originX,
    originY,
    tileSize,
    vpW,
    vpH,
    reach,
    pcx,
    pcy,
    phaseOffset,
    peakAlpha,
    gx,
    gy,
    maxOffscreenStashLen,
    confirmedReachableOffscreen,
    dedupXY,
  );
}

function tryCollectBellResonanceCoordCell(
  targetGx: number,
  targetGy: number,
  peakAlpha: number,
  visibleWalkableCells: readonly DungeonRenderCell[],
  visLen: number,
  originX: number,
  originY: number,
  tileSize: number,
  hasViewportBounds: boolean,
  vpW: number,
  vpH: number,
  reach: number,
  maxOffscreenStashLen: number,
  confirmedReachableOffscreen: number,
  useFullGridApron: boolean,
  useGridLookup: boolean,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  useCellLookup: boolean,
  safeCellLookup: AnyCellLookup | null,
  safeLookupMap: ReadonlyMap<number | string, DungeonRenderCell> | null,
  useAllCells: boolean,
  allCells: readonly DungeonRenderCell[] | null,
  allCellsLen: number,
  dedupXY: readonly number[] | null = null,
): number {
  if (!useFullGridApron) {
    for (let i = visLen - 1; i >= 0; i -= 1) {
      let cell: DungeonRenderCell | undefined;
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        cell = visibleWalkableCells[i];
        if (cell === undefined || cell === null || typeof cell !== 'object') {
          continue;
        }
        cellX = dedupXY !== null ? (dedupXY[i * 2] ?? Number.NaN) : cell.x;
        cellY = dedupXY !== null ? (dedupXY[i * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (
        !Number.isFinite(cellX) ||
        !Number.isFinite(cellY) ||
        Math.round(cellX) !== targetGx ||
        Math.round(cellY) !== targetGy
      ) {
        continue;
      }
      let isVisibleWalkable = false;
      try {
        isVisibleWalkable = Boolean(cell.walkable) && cell.fog === 'visible';
      } catch {
        isVisibleWalkable = false;
      }
      if (!isVisibleWalkable) {
        return confirmedReachableOffscreen;
      }
      return tryEmitBellResonanceMatchedCell(
        cellX,
        cellY,
        targetGx,
        targetGy,
        peakAlpha,
        visibleWalkableCells,
        visLen,
        originX,
        originY,
        tileSize,
        hasViewportBounds,
        vpW,
        vpH,
        reach,
        maxOffscreenStashLen,
        confirmedReachableOffscreen,
        dedupXY,
      );
    }
    return confirmedReachableOffscreen;
  }

  let directCell: DungeonRenderCell | undefined;
  let cellLookupFailed = false;
  if (useGridLookup && gridCells !== null) {
    if (
      targetGx >= 0 &&
      targetGx < gridWidth &&
      targetGy >= 0 &&
      targetGy < gridHeight
    ) {
      directCell = readSafeGridCell(gridCells, targetGy * gridWidth + targetGx);
    }
  } else if (useCellLookup && safeCellLookup !== null && safeLookupMap !== null) {
    directCell = getCellFromLookup(safeCellLookup, targetGx, targetGy);
    if (directCell === undefined) {
      const iter = getSafeMapValuesIterable(safeLookupMap);
      if (iter !== null) {
        let matchedCandidate: DungeonRenderCell | undefined;
        let matchedX = Number.NaN;
        let matchedY = Number.NaN;
        try {
          for (const candidate of iter) {
            if (candidate === undefined || candidate === null || typeof candidate !== 'object') {
              continue;
            }
            let candX = Number.NaN;
            let candY = Number.NaN;
            try {
              candX = candidate.x;
              candY = candidate.y;
            } catch {
              continue;
            }
            if (
              Number.isFinite(candX) &&
              Number.isFinite(candY) &&
              Math.round(candX) === targetGx &&
              Math.round(candY) === targetGy
            ) {
              matchedCandidate = candidate;
              matchedX = candX;
              matchedY = candY;
            }
          }
        } catch {
          cellLookupFailed = true;
        }
        if (!cellLookupFailed) {
          if (matchedCandidate === undefined) {
            return confirmedReachableOffscreen;
          }
          let isVisibleWalkable = false;
          try {
            isVisibleWalkable =
              Boolean(matchedCandidate.walkable) && matchedCandidate.fog === 'visible';
          } catch {
            isVisibleWalkable = false;
          }
          if (!isVisibleWalkable) {
            return confirmedReachableOffscreen;
          }
          return tryEmitBellResonanceMatchedCell(
            matchedX,
            matchedY,
            targetGx,
            targetGy,
            peakAlpha,
            visibleWalkableCells,
            visLen,
            originX,
            originY,
            tileSize,
            hasViewportBounds,
            vpW,
            vpH,
            reach,
            maxOffscreenStashLen,
            confirmedReachableOffscreen,
            dedupXY,
          );
        }
      } else {
        cellLookupFailed = true;
      }
    }
  }
  if (!useGridLookup && directCell === undefined && (useAllCells || cellLookupFailed)) {
    if (allCells !== null && allCellsLen > 0) {
      for (let i = allCellsLen - 1; i >= 0; i -= 1) {
        let candidate: DungeonRenderCell | undefined;
        let candX = Number.NaN;
        let candY = Number.NaN;
        try {
          candidate = allCells[i];
          if (candidate === undefined || candidate === null || typeof candidate !== 'object') {
            continue;
          }
          candX = candidate.x;
          candY = candidate.y;
        } catch {
          continue;
        }
        if (
          Number.isFinite(candX) &&
          Number.isFinite(candY) &&
          Math.round(candX) === targetGx &&
          Math.round(candY) === targetGy
        ) {
          let isVisibleWalkable = false;
          try {
            isVisibleWalkable = Boolean(candidate.walkable) && candidate.fog === 'visible';
          } catch {
            isVisibleWalkable = false;
          }
          if (!isVisibleWalkable) {
            return confirmedReachableOffscreen;
          }
          return tryEmitBellResonanceMatchedCell(
            candX,
            candY,
            targetGx,
            targetGy,
            peakAlpha,
            visibleWalkableCells,
            visLen,
            originX,
            originY,
            tileSize,
            hasViewportBounds,
            vpW,
            vpH,
            reach,
            maxOffscreenStashLen,
            confirmedReachableOffscreen,
            dedupXY,
          );
        }
      }
      return confirmedReachableOffscreen;
    }
    if (cellLookupFailed) {
      for (let i = visLen - 1; i >= 0; i -= 1) {
        let cell: DungeonRenderCell | undefined;
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        try {
          cell = visibleWalkableCells[i];
          if (cell === undefined || cell === null || typeof cell !== 'object') {
            continue;
          }
          cellX = dedupXY !== null ? (dedupXY[i * 2] ?? Number.NaN) : cell.x;
          cellY = dedupXY !== null ? (dedupXY[i * 2 + 1] ?? Number.NaN) : cell.y;
        } catch {
          continue;
        }
        if (
          Number.isFinite(cellX) &&
          Number.isFinite(cellY) &&
          Math.round(cellX) === targetGx &&
          Math.round(cellY) === targetGy
        ) {
          let isVisibleWalkable = false;
          try {
            isVisibleWalkable = Boolean(cell.walkable) && cell.fog === 'visible';
          } catch {
            isVisibleWalkable = false;
          }
          if (!isVisibleWalkable) {
            return confirmedReachableOffscreen;
          }
          return tryEmitBellResonanceMatchedCell(
            cellX,
            cellY,
            targetGx,
            targetGy,
            peakAlpha,
            visibleWalkableCells,
            visLen,
            originX,
            originY,
            tileSize,
            hasViewportBounds,
            vpW,
            vpH,
            reach,
            maxOffscreenStashLen,
            confirmedReachableOffscreen,
            dedupXY,
          );
        }
      }
      return confirmedReachableOffscreen;
    }
  }

  if (directCell === undefined || directCell === null || typeof directCell !== 'object') {
    return confirmedReachableOffscreen;
  }
  let isDirectVisibleWalkable = false;
  let cellX = Number.NaN;
  let cellY = Number.NaN;
  try {
    isDirectVisibleWalkable = Boolean(directCell.walkable) && directCell.fog === 'visible';
    if (isDirectVisibleWalkable) {
      cellX = directCell.x;
      cellY = directCell.y;
    }
  } catch {
    return confirmedReachableOffscreen;
  }
  if (
    !isDirectVisibleWalkable ||
    !Number.isFinite(cellX) ||
    !Number.isFinite(cellY) ||
    Math.round(cellX) !== targetGx ||
    Math.round(cellY) !== targetGy
  ) {
    return confirmedReachableOffscreen;
  }
  return tryEmitBellResonanceMatchedCell(
    cellX,
    cellY,
    targetGx,
    targetGy,
    peakAlpha,
    visibleWalkableCells,
    visLen,
    originX,
    originY,
    tileSize,
    hasViewportBounds,
    vpW,
    vpH,
    reach,
    maxOffscreenStashLen,
    confirmedReachableOffscreen,
    dedupXY,
  );
}

/**
 * Renders 5F「幽鸣钟廊」restrained live acoustic standing-wave pulses clipped strictly
 * to visible walkable tiles, radiating smoothly from visible acoustic focal tiles
 * (`boss`, `exit`, `altar`) and the player's visible walkable tile with zero per-frame
 * heap allocations and zero `withAlpha()` cache churn.
 */
export function drawBellGalleryResonanceOverlay(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  playerX?: number,
  playerY?: number,
  viewportWidth?: number,
  viewportHeight?: number,
  gridCells?: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth?: number,
  gridHeight?: number,
  cellLookup?: ReadonlyMap<string, DungeonRenderCell> | null,
  allCells?: readonly DungeonRenderCell[] | null,
): void {
  drawBellGalleryResonanceOverlayInternal(
    ctx,
    visibleWalkableCells,
    originX,
    originY,
    tileSize,
    theme,
    t,
    playerX,
    playerY,
    viewportWidth,
    viewportHeight,
    gridCells ?? null,
    gridWidth ?? 0,
    gridHeight ?? 0,
    sanitizePublicCellLookup(cellLookup),
    allCells ?? null,
    false,
  );
}

function drawBellGalleryResonanceOverlayInternal(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  playerX: number | undefined,
  playerY: number | undefined,
  viewportWidth: number | undefined,
  viewportHeight: number | undefined,
  gridCells: readonly (DungeonRenderCell | undefined)[] | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  allCells: readonly DungeonRenderCell[] | null,
  fromViewport: boolean,
): void {
  if (
    !hasBasicCanvasCtx(ctx) ||
    typeof ctx.arc !== 'function' ||
    theme === null ||
    theme === undefined ||
    typeof theme !== 'object'
  ) {
    return;
  }
  let themeFloor: unknown;
  let accentBright = '';
  try {
    themeFloor = theme.floor;
    const palette = theme.palette;
    if (palette === null || palette === undefined || typeof palette !== 'object') {
      return;
    }
    const rawAccentBright: unknown = palette.accentBright;
    if (typeof rawAccentBright !== 'string' || rawAccentBright.length === 0) {
      return;
    }
    accentBright = rawAccentBright;
  } catch {
    return;
  }
  const visLen = readSafeCellListLength(visibleWalkableCells);
  if (
    themeFloor !== 5 ||
    visLen === 0 ||
    !Number.isFinite(tileSize) ||
    tileSize < 12 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }

  const minR = tileSize * 0.28;
  const maxR = tileSize * 1.55;
  const spanR = maxR - minR;
  const primaryLineWidth = Math.max(1.0, (1.35 * tileSize) / TILE_METRICS.size);
  const echoLineWidth = Math.max(0.85, (1.0 * tileSize) / TILE_METRICS.size);
  const maxHalfLw = Math.max(primaryLineWidth, echoLineWidth) * 0.5;
  const reach = maxR + maxHalfLw;
  if (
    !Number.isFinite(minR) ||
    !Number.isFinite(maxR) ||
    !Number.isFinite(spanR) ||
    spanR <= 0 ||
    !Number.isFinite(primaryLineWidth) ||
    primaryLineWidth <= 0 ||
    !Number.isFinite(echoLineWidth) ||
    echoLineWidth <= 0 ||
    !Number.isFinite(maxHalfLw) ||
    maxHalfLw <= 0 ||
    !Number.isFinite(reach) ||
    reach <= 0
  ) {
    return;
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const safeT = normalizeTime(t);
  const vpW =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : 0;
  const vpH =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : 0;
  const hasViewportBounds = vpW > 0 && vpH > 0;
  const useGridLookup = hasSafeGridCells(gridCells, gridWidth, gridHeight);
  const safeCellLookup = !useGridLookup ? resolveSafeCellLookup(cellLookup) : null;
  const safeLookupMap =
    safeCellLookup !== null ? resolveSafeIterableLookupMap(safeCellLookup) : null;
  const useCellLookup = safeCellLookup !== null && safeLookupMap !== null;
  const allCellsLen = !useGridLookup ? readSafeCellListLength(allCells) : 0;
  const useAllCells = !useGridLookup && !useCellLookup && allCellsLen > 0;
  const useFullGridApron = hasViewportBounds && (useGridLookup || useCellLookup || useAllCells);

  let hasValidApronBounds = false;
  let minApronGx = 0;
  let maxApronGx = -1;
  let minApronGy = 0;
  let maxApronGy = -1;
  let hasInnerSkip = false;
  let innerMinGx = 0;
  let innerMaxGx = -1;
  let innerMinGy = 0;
  let innerMaxGy = -1;
  if (useFullGridApron && useGridLookup) {
    const reachTiles = reach / tileSize;
    const negOriginTileX = -originX / tileSize;
    const negOriginTileY = -originY / tileSize;
    const vpTilesX = vpW / tileSize;
    const vpTilesY = vpH / tileSize;
    const rawMinGx = Math.floor(negOriginTileX - reachTiles - 0.5);
    const rawMaxGx = Math.ceil(vpTilesX + negOriginTileX + reachTiles - 0.5);
    const rawMinGy = Math.floor(negOriginTileY - reachTiles - 0.5);
    const rawMaxGy = Math.ceil(vpTilesY + negOriginTileY + reachTiles - 0.5);
    if (
      Number.isFinite(rawMinGx) &&
      Number.isFinite(rawMaxGx) &&
      Number.isFinite(rawMinGy) &&
      Number.isFinite(rawMaxGy)
    ) {
      minApronGx = rawMinGx > 0 ? rawMinGx : 0;
      maxApronGx = rawMaxGx < gridWidth - 1 ? rawMaxGx : gridWidth - 1;
      minApronGy = rawMinGy > 0 ? rawMinGy : 0;
      maxApronGy = rawMaxGy < gridHeight - 1 ? rawMaxGy : gridHeight - 1;
      if (minApronGx <= maxApronGx && minApronGy <= maxApronGy) {
        hasValidApronBounds = true;
        const rawInnerMinGx = Math.floor(negOriginTileX) + 1;
        const rawInnerMaxGx = Math.ceil(vpTilesX + negOriginTileX) - 2;
        const rawInnerMinGy = Math.floor(negOriginTileY) + 1;
        const rawInnerMaxGy = Math.ceil(vpTilesY + negOriginTileY) - 2;
        if (
          Number.isFinite(rawInnerMinGx) &&
          Number.isFinite(rawInnerMaxGx) &&
          Number.isFinite(rawInnerMinGy) &&
          Number.isFinite(rawInnerMaxGy)
        ) {
          innerMinGx = rawInnerMinGx > minApronGx ? rawInnerMinGx : minApronGx;
          innerMaxGx = rawInnerMaxGx < maxApronGx ? rawInnerMaxGx : maxApronGx;
          innerMinGy = rawInnerMinGy > minApronGy ? rawInnerMinGy : minApronGy;
          innerMaxGy = rawInnerMaxGy < maxApronGy ? rawInnerMaxGy : maxApronGy;
          hasInnerSkip =
            innerMinGx <= innerMaxGx &&
            innerMinGy <= innerMaxGy &&
            originX + innerMinGx * tileSize > 0 &&
            originX + innerMaxGx * tileSize < vpW &&
            originY + innerMinGy * tileSize > 0 &&
            originY + innerMaxGy * tileSize < vpH;
        }
      }
    }
  }

  const maxFlatLen = MAX_BELL_RESONANCE_EMITTERS * BELL_RESONANCE_STRIDE;
  // Flat stride for off-screen apron spill-in candidates temporarily stashed in SCRATCH_BELL_RESONANCE_WAVES
  // before Step 3: [cx, cy, phaseOffset, peakAlpha, gx, gy, reachableFlag].
  const offscreenStride = 7;
  const maxOffscreenStashLen = MAX_BELL_RESONANCE_EMITTERS * 12 * offscreenStride;
  let confirmedReachableOffscreen = 0;

  SCRATCH_BELL_RESONANCE_XY.length = 0;
  SCRATCH_BELL_RESONANCE_WAVES.length = 0;
  SCRATCH_BELL_RESONANCE_CLIP_CELLS.length = 0;

  try {
    const needsVisibleDedup = !fromViewport && visLen > 1;
    const effectiveCells: readonly DungeonRenderCell[] = needsVisibleDedup
      ? SCRATCH_COURTYARD_DEDUP_CELLS
      : visibleWalkableCells;
    const effectiveLen = needsVisibleDedup
      ? buildOverlayLastWinsVisibleCells(visibleWalkableCells, visLen)
      : visLen;
    const effectiveDedupXY: readonly number[] | null = needsVisibleDedup
      ? SCRATCH_COURTYARD_DEDUP_XY
      : null;
    if (effectiveLen === 0) {
      return;
    }

    if (useFullGridApron && useAllCells && allCells !== null) {
      populateApronAllCellsLookup(allCells, allCellsLen);
    }
    // 1. Prioritize strictly on-screen visible walkable acoustic focal tiles ('boss' | 'exit' | 'altar'),
    //    deduplicated by integer (gx, gy). Off-screen apron spill-in candidates are stashed in
    //    SCRATCH_BELL_RESONANCE_WAVES so walled-off apron tiles can never starve on-screen emitters ([WORLD-AUD-23.4], [WORLD-AUD-27.1]).
    for (
      let i = 0;
      i < effectiveLen && SCRATCH_BELL_RESONANCE_XY.length < maxFlatLen;
      i += 1
    ) {
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const cell = effectiveCells[i];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          !cell.walkable ||
          cell.fog !== 'visible'
        ) {
          continue;
        }
        const marker = readSafeEffectiveOverlayMarker(cell);
        if (marker !== 'boss' && marker !== 'exit' && marker !== 'altar') {
          continue;
        }
        cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN) : cell.x;
        cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const gx = Math.round(cellX);
      const gy = Math.round(cellY);
      const rx = originX + cellX * tileSize;
      const ry = originY + cellY * tileSize;
      const rxEnd = rx + tileSize;
      const ryEnd = ry + tileSize;
      const cx = originX + (cellX + 0.5) * tileSize;
      const cy = originY + (cellY + 0.5) * tileSize;
      if (
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        !Number.isFinite(rxEnd) ||
        !Number.isFinite(ryEnd) ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
      ) {
        continue;
      }
      const isOnScreenTile =
        !hasViewportBounds || (rxEnd > 0 && rx < vpW && ryEnd > 0 && ry < vpH);
      if (!isOnScreenTile) {
        if (confirmedReachableOffscreen >= MAX_BELL_RESONANCE_EMITTERS) {
          continue;
        }
        if (
          useFullGridApron &&
          ((useGridLookup &&
            gridCells !== null &&
            gx >= 0 &&
            gx < gridWidth &&
            gy >= 0 &&
            gy < gridHeight &&
            hasApronGridCell(gridCells, gy * gridWidth + gx)) ||
            (useCellLookup &&
              safeCellLookup !== null &&
              hasApronLookupCell(safeCellLookup, gx, gy, cellX, cellY)) ||
            (useAllCells && SCRATCH_APRON_ALL_CELLS_LOOKUP.has(packCellCoord(gx, gy))))
        ) {
          continue;
        }
      }
      let duplicate = false;
      for (let k = 0; k < SCRATCH_BELL_RESONANCE_XY.length; k += BELL_RESONANCE_STRIDE) {
        if (SCRATCH_BELL_RESONANCE_XY[k + 4] === gx && SCRATCH_BELL_RESONANCE_XY[k + 5] === gy) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate && !isOnScreenTile) {
        for (let k = 0; k < SCRATCH_BELL_RESONANCE_WAVES.length; k += offscreenStride) {
          if (
            SCRATCH_BELL_RESONANCE_WAVES[k + 4] === gx &&
            SCRATCH_BELL_RESONANCE_WAVES[k + 5] === gy
          ) {
            duplicate = true;
            break;
          }
        }
      }
      if (duplicate) {
        continue;
      }
      const phaseOffset =
        (hashGridSeed(PHASE_SEED_BELL_RESONANCE, PHASE_SEED_BELL_RESONANCE_STR, gx, gy) % 1000) /
        1000;
      if (isOnScreenTile) {
        SCRATCH_BELL_RESONANCE_XY.push(cx, cy, phaseOffset, BELL_RESONANCE_FOCAL_PEAK_ALPHA, gx, gy);
      } else {
        confirmedReachableOffscreen = tryStashBellResonanceOffscreenCandidate(
          effectiveCells,
          effectiveLen,
          originX,
          originY,
          tileSize,
          vpW,
          vpH,
          reach,
          cx,
          cy,
          phaseOffset,
          BELL_RESONANCE_FOCAL_PEAK_ALPHA,
          gx,
          gy,
          maxOffscreenStashLen,
          confirmedReachableOffscreen,
          effectiveDedupXY,
        );
      }
    }

    if (
      useFullGridApron &&
      SCRATCH_BELL_RESONANCE_XY.length < maxFlatLen &&
      confirmedReachableOffscreen < MAX_BELL_RESONANCE_EMITTERS
    ) {
      let cellLookupScanFailed = false;
      if (useGridLookup && gridCells !== null) {
        if (hasValidApronBounds) {
          for (
            let gy = minApronGy;
            gy <= maxApronGy && confirmedReachableOffscreen < MAX_BELL_RESONANCE_EMITTERS;
            gy += 1
          ) {
            const rowOff = gy * gridWidth;
            const skipRow = hasInnerSkip && gy >= innerMinGy && gy <= innerMaxGy;
            for (
              let gx = minApronGx;
              gx <= maxApronGx && confirmedReachableOffscreen < MAX_BELL_RESONANCE_EMITTERS;
              gx += 1
            ) {
              if (skipRow && gx === innerMinGx) {
                gx = innerMaxGx;
                continue;
              }
              confirmedReachableOffscreen = tryCollectBellResonanceApronFocalCell(
                readSafeGridCell(gridCells, rowOff + gx),
                effectiveCells,
                effectiveLen,
                originX,
                originY,
                tileSize,
                vpW,
                vpH,
                reach,
                maxOffscreenStashLen,
                confirmedReachableOffscreen,
                effectiveDedupXY,
              );
            }
          }
        }
      } else if (useCellLookup && safeLookupMap !== null) {
        const iter = getSafeMapValuesIterable(safeLookupMap);
        if (iter !== null) {
          const stashStartLen = SCRATCH_BELL_RESONANCE_WAVES.length;
          const confirmedStart = confirmedReachableOffscreen;
          if (populateApronLookupFromIterable(iter)) {
            try {
              for (const cell of SCRATCH_APRON_ALL_CELLS_LOOKUP.values()) {
                if (confirmedReachableOffscreen >= MAX_BELL_RESONANCE_EMITTERS) {
                  break;
                }
                confirmedReachableOffscreen = tryCollectBellResonanceApronFocalCell(
                  cell,
                  effectiveCells,
                  effectiveLen,
                  originX,
                  originY,
                  tileSize,
                  vpW,
                  vpH,
                  reach,
                  maxOffscreenStashLen,
                  confirmedReachableOffscreen,
                  effectiveDedupXY,
                );
              }
            } catch {
              SCRATCH_BELL_RESONANCE_WAVES.length = stashStartLen;
              confirmedReachableOffscreen = confirmedStart;
              cellLookupScanFailed = true;
            } finally {
              SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
            }
          } else {
            SCRATCH_BELL_RESONANCE_WAVES.length = stashStartLen;
            confirmedReachableOffscreen = confirmedStart;
            cellLookupScanFailed = true;
          }
        } else {
          cellLookupScanFailed = true;
        }
      }
      if (!useGridLookup && (useAllCells || cellLookupScanFailed)) {
        if (allCells !== null && allCellsLen > 0) {
          if (!useAllCells) {
            populateApronAllCellsLookup(allCells, allCellsLen);
          }
          try {
            for (const cell of SCRATCH_APRON_ALL_CELLS_LOOKUP.values()) {
              if (confirmedReachableOffscreen >= MAX_BELL_RESONANCE_EMITTERS) {
                break;
              }
              confirmedReachableOffscreen = tryCollectBellResonanceApronFocalCell(
                cellLookupScanFailed ? resolveApronFallbackCell(cell, safeCellLookup) : cell,
                effectiveCells,
                effectiveLen,
                originX,
                originY,
                tileSize,
                vpW,
                vpH,
                reach,
                maxOffscreenStashLen,
                confirmedReachableOffscreen,
                effectiveDedupXY,
              );
            }
          } finally {
            if (!useAllCells) {
              SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
            }
          }
        } else if (cellLookupScanFailed) {
          if (effectiveLen > 0) {
            populateApronAllCellsLookup(effectiveCells, effectiveLen, effectiveDedupXY);
            try {
              for (const cell of SCRATCH_APRON_ALL_CELLS_LOOKUP.values()) {
                if (confirmedReachableOffscreen >= MAX_BELL_RESONANCE_EMITTERS) {
                  break;
                }
                confirmedReachableOffscreen = tryCollectBellResonanceApronFocalCell(
                  resolveApronFallbackCell(cell, safeCellLookup),
                  effectiveCells,
                  effectiveLen,
                  originX,
                  originY,
                  tileSize,
                  vpW,
                  vpH,
                  reach,
                  maxOffscreenStashLen,
                  confirmedReachableOffscreen,
                  effectiveDedupXY,
                );
              }
            } finally {
              SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
            }
          }
        }
      }
    }

    // 2. Include the player's visible walkable tile if on-screen (or off-screen apron) and not already collected.
    if (
      SCRATCH_BELL_RESONANCE_XY.length < maxFlatLen &&
      typeof playerX === 'number' &&
      Number.isFinite(playerX) &&
      typeof playerY === 'number' &&
      Number.isFinite(playerY)
    ) {
      const pgx = Math.round(playerX);
      const pgy = Math.round(playerY);
      let alreadyIncluded = false;
      for (let k = 0; k < SCRATCH_BELL_RESONANCE_XY.length; k += BELL_RESONANCE_STRIDE) {
        if (SCRATCH_BELL_RESONANCE_XY[k + 4] === pgx && SCRATCH_BELL_RESONANCE_XY[k + 5] === pgy) {
          alreadyIncluded = true;
          break;
        }
      }
      if (!alreadyIncluded) {
        for (let k = 0; k < SCRATCH_BELL_RESONANCE_WAVES.length; k += offscreenStride) {
          if (
            SCRATCH_BELL_RESONANCE_WAVES[k + 4] === pgx &&
            SCRATCH_BELL_RESONANCE_WAVES[k + 5] === pgy
          ) {
            alreadyIncluded = true;
            break;
          }
        }
      }
      if (!alreadyIncluded) {
        confirmedReachableOffscreen = tryCollectBellResonanceCoordCell(
          pgx,
          pgy,
          BELL_RESONANCE_PLAYER_PEAK_ALPHA,
          effectiveCells,
          effectiveLen,
          originX,
          originY,
          tileSize,
          hasViewportBounds,
          vpW,
          vpH,
          reach,
          maxOffscreenStashLen,
          confirmedReachableOffscreen,
          useFullGridApron,
          useGridLookup,
          gridCells,
          gridWidth,
          gridHeight,
          useCellLookup,
          safeCellLookup,
          safeLookupMap,
          useAllCells,
          allCells,
          allCellsLen,
          effectiveDedupXY,
        );
      }
    }

    // 2b. Backfill off-screen apron spill-in candidates ONLY into remaining slots AND ONLY when
    //     their exact acoustic circle (radius = reach) intersects the visible on-screen portion of
    //     at least one visible walkable tile ([WORLD-AUD-23.4], [WORLD-AUD-25.4]).
    if (
      hasViewportBounds &&
      SCRATCH_BELL_RESONANCE_XY.length < maxFlatLen &&
      SCRATCH_BELL_RESONANCE_WAVES.length > 0
    ) {
      compactReachableBellOffscreenStash(
        effectiveCells,
        effectiveLen,
        originX,
        originY,
        tileSize,
        vpW,
        vpH,
        reach,
        effectiveDedupXY,
      );
      const stashLen = SCRATCH_BELL_RESONANCE_WAVES.length;
      for (
        let s = 0;
        s < stashLen && SCRATCH_BELL_RESONANCE_XY.length < maxFlatLen;
        s += offscreenStride
      ) {
        if (SCRATCH_BELL_RESONANCE_WAVES[s + 6] !== 1) {
          continue;
        }
        const ecx = SCRATCH_BELL_RESONANCE_WAVES[s];
        const ecy = SCRATCH_BELL_RESONANCE_WAVES[s + 1];
        const phaseOffset = SCRATCH_BELL_RESONANCE_WAVES[s + 2];
        const peakAlpha = SCRATCH_BELL_RESONANCE_WAVES[s + 3];
        const egx = SCRATCH_BELL_RESONANCE_WAVES[s + 4];
        const egy = SCRATCH_BELL_RESONANCE_WAVES[s + 5];
        if (
          ecx === undefined ||
          ecy === undefined ||
          phaseOffset === undefined ||
          peakAlpha === undefined ||
          egx === undefined ||
          egy === undefined
        ) {
          continue;
        }
        let duplicate = false;
        for (let k = 0; k < SCRATCH_BELL_RESONANCE_XY.length; k += BELL_RESONANCE_STRIDE) {
          if (SCRATCH_BELL_RESONANCE_XY[k + 4] === egx && SCRATCH_BELL_RESONANCE_XY[k + 5] === egy) {
            duplicate = true;
            break;
          }
        }
        if (!duplicate) {
          SCRATCH_BELL_RESONANCE_XY.push(ecx, ecy, phaseOffset, peakAlpha, egx, egy);
        }
      }
    }
    SCRATCH_BELL_RESONANCE_WAVES.length = 0;

    if (SCRATCH_BELL_RESONANCE_XY.length === 0) {
      return;
    }

    // 3. Precompute active standing-wave pulses and tighten their exact screen envelope BEFORE ctx.save()/ctx.clip()
    //    so empty or off-screen frames exit with zero canvas state churn.
    const timeCycle = safeT / BELL_RESONANCE_PERIOD_SEC;
    let envMinX = Number.POSITIVE_INFINITY;
    let envMinY = Number.POSITIVE_INFINITY;
    let envMaxX = Number.NEGATIVE_INFINITY;
    let envMaxY = Number.NEGATIVE_INFINITY;

    for (let idx = 0; idx < SCRATCH_BELL_RESONANCE_XY.length; idx += BELL_RESONANCE_STRIDE) {
      const cx = SCRATCH_BELL_RESONANCE_XY[idx];
      const cy = SCRATCH_BELL_RESONANCE_XY[idx + 1];
      const phaseOffset = SCRATCH_BELL_RESONANCE_XY[idx + 2];
      const peakAlpha = SCRATCH_BELL_RESONANCE_XY[idx + 3];
      if (
        cx === undefined ||
        cy === undefined ||
        phaseOffset === undefined ||
        peakAlpha === undefined
      ) {
        continue;
      }

      for (let wave = 0; wave < 2; wave += 1) {
        const rawPhase = timeCycle + phaseOffset + wave * 0.5;
        const p = Number.isFinite(rawPhase) ? rawPhase - Math.floor(rawPhase) : 0;
        const sinEnv = Math.sin(p * Math.PI);
        if (sinEnv <= 0.001) {
          continue;
        }
        const env = Math.pow(sinEnv, 1.2);
        const waveAlpha = peakAlpha * env;
        if (waveAlpha < 0.004) {
          continue;
        }
        const invP = 1 - p;
        const easedPhase = 1 - invP * invP;
        const r = minR + spanR * easedPhase;
        const waveReach = r + maxHalfLw;
        const wMinX = cx - waveReach;
        const wMaxX = cx + waveReach;
        const wMinY = cy - waveReach;
        const wMaxY = cy + waveReach;
        if (
          !Number.isFinite(r) ||
          r <= 0 ||
          !Number.isFinite(waveReach) ||
          !Number.isFinite(wMinX) ||
          !Number.isFinite(wMaxX) ||
          !Number.isFinite(wMinY) ||
          !Number.isFinite(wMaxY)
        ) {
          continue;
        }
        if (hasViewportBounds && (wMaxX <= 0 || wMinX >= vpW || wMaxY <= 0 || wMinY >= vpH)) {
          continue;
        }
        const echoR = r * BELL_RESONANCE_HARMONIC_RATIO;
        const echoAlpha = waveAlpha * BELL_RESONANCE_HARMONIC_ALPHA_SCALE;
        if (wMinX < envMinX) envMinX = wMinX;
        if (wMaxX > envMaxX) envMaxX = wMaxX;
        if (wMinY < envMinY) envMinY = wMinY;
        if (wMaxY > envMaxY) envMaxY = wMaxY;
        SCRATCH_BELL_RESONANCE_WAVES.push(cx, cy, r, waveAlpha, echoR, echoAlpha);
      }
    }

    if (
      SCRATCH_BELL_RESONANCE_WAVES.length === 0 ||
      !Number.isFinite(envMinX) ||
      !Number.isFinite(envMaxX) ||
      !Number.isFinite(envMinY) ||
      !Number.isFinite(envMaxY)
    ) {
      return;
    }

    // 4. Dual-filter visible walkable clip cells (viewport bounds AND active wave envelope) BEFORE ctx.save/clip,
    //    then sort in-place (zero allocation) for IEEE-754 ULP-safe horizontal run-length merging.
    const canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
    if (canClip) {
      const waveLen = SCRATCH_BELL_RESONANCE_WAVES.length;
      const singleEmitter = SCRATCH_BELL_RESONANCE_XY.length === BELL_RESONANCE_STRIDE;
      for (let j = 0; j < effectiveLen; j += 1) {
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        try {
          const cell = effectiveCells[j];
          if (
            cell === undefined ||
            cell === null ||
            typeof cell !== 'object' ||
            !cell.walkable ||
            cell.fog !== 'visible'
          ) {
            continue;
          }
          cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[j * 2] ?? Number.NaN) : cell.x;
          cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[j * 2 + 1] ?? Number.NaN) : cell.y;
        } catch {
          continue;
        }
        if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (
          !Number.isFinite(rx) ||
          !Number.isFinite(ry) ||
          !Number.isFinite(rxEnd) ||
          !Number.isFinite(ryEnd)
        ) {
          continue;
        }
        if (hasViewportBounds && (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH)) {
          continue;
        }
        if (rxEnd <= envMinX || rx >= envMaxX || ryEnd <= envMinY || ry >= envMaxY) {
          continue;
        }
        let hitsWave = singleEmitter;
        if (!hitsWave) {
          for (let k = 0; k < waveLen; k += BELL_RESONANCE_WAVE_STRIDE) {
            const wcx = SCRATCH_BELL_RESONANCE_WAVES[k];
            const wcy = SCRATCH_BELL_RESONANCE_WAVES[k + 1];
            const wr = SCRATCH_BELL_RESONANCE_WAVES[k + 2];
            if (wcx === undefined || wcy === undefined || wr === undefined) {
              continue;
            }
            const wReach = wr + maxHalfLw;
            if (
              rxEnd > wcx - wReach &&
              rx < wcx + wReach &&
              ryEnd > wcy - wReach &&
              ry < wcy + wReach
            ) {
              hitsWave = true;
              break;
            }
          }
        }
        if (!hitsWave) {
          continue;
        }
        SCRATCH_BELL_RESONANCE_CLIP_CELLS.push(cellY, cellX, rx, ry);
      }
      if (SCRATCH_BELL_RESONANCE_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_BELL_RESONANCE_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const emittedClipRects = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_BELL_RESONANCE_CLIP_CELLS,
          tileSize,
        );
        if (emittedClipRects === 0) {
          return;
        }
        ctx.clip();
      }

      safeSetLineDash(ctx, EMPTY_LINE_DASH);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = accentBright;

      for (let w = 0; w < SCRATCH_BELL_RESONANCE_WAVES.length; w += BELL_RESONANCE_WAVE_STRIDE) {
        const cx = SCRATCH_BELL_RESONANCE_WAVES[w];
        const cy = SCRATCH_BELL_RESONANCE_WAVES[w + 1];
        const r = SCRATCH_BELL_RESONANCE_WAVES[w + 2];
        const waveAlpha = SCRATCH_BELL_RESONANCE_WAVES[w + 3];
        const echoR = SCRATCH_BELL_RESONANCE_WAVES[w + 4];
        const echoAlpha = SCRATCH_BELL_RESONANCE_WAVES[w + 5];
        if (
          cx === undefined ||
          cy === undefined ||
          r === undefined ||
          waveAlpha === undefined ||
          echoR === undefined ||
          echoAlpha === undefined
        ) {
          continue;
        }

        // Primary cardinal acoustic standing-wave quarter-arcs.
        writeSafeGlobalAlpha(ctx, baseAlpha * waveAlpha);
        ctx.lineWidth = primaryLineWidth;
        ctx.beginPath();
        for (let q = 0; q < 4; q += 1) {
          const aStart = BELL_PRIMARY_ARC_START[q];
          const aEnd = BELL_PRIMARY_ARC_END[q];
          const cStart = BELL_PRIMARY_ARC_COS[q];
          const sStart = BELL_PRIMARY_ARC_SIN[q];
          if (
            aStart === undefined ||
            aEnd === undefined ||
            cStart === undefined ||
            sStart === undefined
          ) {
            continue;
          }
          ctx.moveTo(cx + r * cStart, cy + r * sStart);
          ctx.arc(cx, cy, r, aStart, aEnd);
        }
        ctx.stroke();

        // Secondary diagonal harmonic echo ring at 0.78 * r.
        if (echoAlpha >= 0.004 && echoR >= 2) {
          writeSafeGlobalAlpha(ctx, baseAlpha * echoAlpha);
          ctx.lineWidth = echoLineWidth;
          ctx.beginPath();
          for (let q = 0; q < 4; q += 1) {
            const aStart = BELL_HARMONIC_ARC_START[q];
            const aEnd = BELL_HARMONIC_ARC_END[q];
            const cStart = BELL_HARMONIC_ARC_COS[q];
            const sStart = BELL_HARMONIC_ARC_SIN[q];
            if (
              aStart === undefined ||
              aEnd === undefined ||
              cStart === undefined ||
              sStart === undefined
            ) {
              continue;
            }
            ctx.moveTo(cx + echoR * cStart, cy + echoR * sStart);
            ctx.arc(cx, cy, echoR, aStart, aEnd);
          }
          ctx.stroke();
        }
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
  } finally {
    SCRATCH_BELL_RESONANCE_XY.length = 0;
    SCRATCH_BELL_RESONANCE_WAVES.length = 0;
    SCRATCH_BELL_RESONANCE_CLIP_CELLS.length = 0;
    SCRATCH_APRON_ALL_CELLS_LOOKUP.clear();
    if (!fromViewport) {
      SCRATCH_COURTYARD_DEDUP_CELLS.length = 0;
      SCRATCH_COURTYARD_DEDUP_XY.length = 0;
    }
  }
}

/**
 * Mirrors 1F Courtyard room octagonal lantern-plinth & compass-stone anchor selection in
 * `src/render/floorThemes.ts` (`((gx + gy) & 1) === 0` + deterministic `floor:f1:plinth:` hash,
 * ~25.7% sparse coverage, zero cardinal adjacency, zero heap allocations).
 */
function isCourtyardPlinthAnchor(gx: number, gy: number): boolean {
  if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy) || !Number.isSafeInteger(gx + gy)) {
    return false;
  }
  if (((gx + gy) & 1) !== 0) {
    return false;
  }
  let plinthHash =
    (hashGridSeed(PHASE_SEED_COURTYARD_PLINTH, PHASE_SEED_COURTYARD_PLINTH_STR, gx, gy) +
      0x6d2b79f5) >>>
    0;
  plinthHash = Math.imul(plinthHash ^ (plinthHash >>> 15), 1 | plinthHash);
  plinthHash =
    (plinthHash + Math.imul(plinthHash ^ (plinthHash >>> 7), 61 | plinthHash)) ^ plinthHash;
  plinthHash = (plinthHash ^ (plinthHash >>> 14)) >>> 0;
  return (plinthHash & 0xff) < 136;
}

/**
 * Zero-allocation integer coordinate deduplication check over a flat 1F courtyard emitter buffer.
 */
function hasCourtyardEmitterCoord(scratch: readonly number[], gx: number, gy: number): boolean {
  for (let k = 0; k < scratch.length; k += COURTYARD_MOTE_STRIDE) {
    if (scratch[k + 4] === gx && scratch[k + 5] === gy) {
      return true;
    }
  }
  return false;
}

/**
 * Records a visible 1F ground lantern or wall sconce into `SCRATCH_COURTYARD_LIGHT_SOURCES` using
 * the exact normalized tile-space center offset of Pass 3 (`getLanternAnchor` + walkable wall-sconce
 * +0.24 projection, relative to tile center `(gx + 0.5, gy + 0.5)`), deduplicated with zero heap
 * allocations ([WORLD-AUD-25.2]).
 */
function recordCourtyardLightSource(
  gx: number,
  gy: number,
  walkable: boolean,
  hasMarker: boolean,
  tileSize: number,
): void {
  const lx = walkable ? gx + (hasMarker ? 0.405 : 0.34) : gx;
  const ly = walkable
    ? gy + (hasMarker ? -0.405 : -0.33)
    : gy + (hasMarker && tileSize < 24 ? 0.44 : 0.4);
  for (
    let k = 0;
    k < SCRATCH_COURTYARD_LIGHT_SOURCES.length;
    k += COURTYARD_LIGHT_SOURCE_STRIDE
  ) {
    if (
      SCRATCH_COURTYARD_LIGHT_SOURCES[k] === lx &&
      SCRATCH_COURTYARD_LIGHT_SOURCES[k + 1] === ly
    ) {
      return;
    }
  }
  SCRATCH_COURTYARD_LIGHT_SOURCES.push(lx, ly, TILE_METRICS.lanternRadiusTiles);
}

/**
 * Zero-allocation check for whether integer tile `(gx, gy)` lies strictly outside the Pass 3 warm
 * light pool (`TILE_METRICS.lanternRadiusTiles`) of every visible 1F ground lantern & wall sconce
 * recorded in `SCRATCH_COURTYARD_LIGHT_SOURCES` using exact tile-AABB distance.
 */
function isOutsideCourtyardLanternLight(gx: number, gy: number): boolean {
  for (
    let i = 0;
    i < SCRATCH_COURTYARD_LIGHT_SOURCES.length;
    i += COURTYARD_LIGHT_SOURCE_STRIDE
  ) {
    const lx = SCRATCH_COURTYARD_LIGHT_SOURCES[i];
    const ly = SCRATCH_COURTYARD_LIGHT_SOURCES[i + 1];
    const r = SCRATCH_COURTYARD_LIGHT_SOURCES[i + 2];
    if (lx === undefined || ly === undefined || r === undefined) {
      continue;
    }
    const adx = Math.max(0, Math.abs(gx - lx) - 0.5);
    const ady = Math.max(0, Math.abs(gy - ly) - 0.5);
    if (adx * adx + ady * ady <= r * r) {
      return false;
    }
  }
  return true;
}

/**
 * Zero-allocation integer coordinate deduplication check over a flat stride-3 1F courtyard
 * hearth-glow emitter buffer (`[gx, gy, tier]`).
 */
function hasCourtyardHearthCoord(scratch: readonly number[], gx: number, gy: number): boolean {
  for (let k = 0; k < scratch.length; k += COURTYARD_HEARTH_EMITTER_STRIDE) {
    if (scratch[k] === gx && scratch[k + 1] === gy) {
      return true;
    }
  }
  return false;
}

function buildCourtyardLastWinsLanternCells(
  activeLanternCells: ReadonlyArray<DungeonRenderCell>,
  activeLanternLen: number,
): number {
  SCRATCH_COURTYARD_LANTERN_DEDUP_MAP.clear();
  SCRATCH_COURTYARD_DEDUP_LANTERNS.length = 0;
  try {
    for (let i = 0; i < activeLanternLen; i += 1) {
      let sconce: DungeonRenderCell | undefined;
      let sx = Number.NaN;
      let sy = Number.NaN;
      try {
        sconce = activeLanternCells[i];
        if (sconce === undefined || sconce === null || typeof sconce !== 'object') {
          continue;
        }
        sx = sconce.x;
        sy = sconce.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
        continue;
      }
      const gx = Math.round(sx + 0) + 0;
      const gy = Math.round(sy + 0) + 0;
      if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
        continue;
      }
      let isVisibleLantern = false;
      try {
        isVisibleLantern = sconce.fog === 'visible' && sconce.hasLantern === true;
      } catch {
        isVisibleLantern = false;
      }
      SCRATCH_COURTYARD_LANTERN_DEDUP_MAP.set(
        packCellCoord(gx, gy),
        isVisibleLantern ? sconce : null,
      );
    }
    for (const sconce of SCRATCH_COURTYARD_LANTERN_DEDUP_MAP.values()) {
      if (sconce !== null) {
        SCRATCH_COURTYARD_DEDUP_LANTERNS.push(sconce);
      }
    }
  } finally {
    SCRATCH_COURTYARD_LANTERN_DEDUP_MAP.clear();
  }
  return SCRATCH_COURTYARD_DEDUP_LANTERNS.length;
}

/**
 * Renders 1F「残灯外庭」Pass 2a-courtyard floor-hugging warm hearth-stone halos & bronze-fillet
 * octagonal lantern rings (`残灯石座光晕`) clipped strictly to bbox-filtered, horizontally
 * run-merged visible walkable tiles.
 *
 * Uses pure chamfered octagonal polygon paths (0 `arc()` calls, 0 `lighter` ops, 0 `withAlpha()`
 * churn, <= 1 `fillStyle` write `#301600` + <= 1 `strokeStyle` write `#381900`, zero per-frame
 * heap allocations) so Pass 2a warms cool-blue 1F flagstones while keeping every Pass 2b floor
 * seal and Pass 2c drifting amber mote crisp on top.
 */
export function drawCourtyardHearthGlowOverlay(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  timeSec: number,
  playerTileX?: number,
  playerTileY?: number,
  viewportWidth?: number,
  viewportHeight?: number,
  activeLanternCells?: readonly DungeonRenderCell[],
): void {
  drawCourtyardHearthGlowOverlayInternal(
    ctx,
    visibleWalkableCells,
    originX,
    originY,
    tileSize,
    theme,
    timeSec,
    playerTileX,
    playerTileY,
    viewportWidth,
    viewportHeight,
    activeLanternCells,
    false,
  );
}

function drawCourtyardHearthGlowOverlayInternal(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: ReadonlyArray<DungeonRenderCell>,
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  timeSec: number,
  playerTileX: number | undefined,
  playerTileY: number | undefined,
  viewportWidth: number | undefined,
  viewportHeight: number | undefined,
  activeLanternCells: ReadonlyArray<DungeonRenderCell> | undefined,
  fromViewport: boolean,
): void {
  let hasRequiredCtx = false;
  try {
    hasRequiredCtx = hasBasicCanvasCtx(ctx) && typeof ctx.closePath === 'function';
  } catch {
    return;
  }
  if (!hasRequiredCtx || theme === null || theme === undefined || typeof theme !== 'object') {
    return;
  }
  let themeFloor: unknown;
  try {
    themeFloor = theme.floor;
  } catch {
    return;
  }
  if (
    themeFloor !== 1 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(tileSize) ||
    tileSize < 12 ||
    !Number.isFinite(tileSize * 100)
  ) {
    return;
  }

  const visibleLen = readSafeCellListLength(visibleWalkableCells);
  if (visibleLen === 0) {
    return;
  }
  const activeLanternLen = readSafeCellListLength(activeLanternCells);

  if (
    viewportWidth !== undefined &&
    (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth) || viewportWidth <= 0)
  ) {
    return;
  }
  if (
    viewportHeight !== undefined &&
    (typeof viewportHeight !== 'number' || !Number.isFinite(viewportHeight) || viewportHeight <= 0)
  ) {
    return;
  }
  const hasViewportBounds = viewportWidth !== undefined && viewportHeight !== undefined;
  const vpW = hasViewportBounds ? viewportWidth : 0;
  const vpH = hasViewportBounds ? viewportHeight : 0;

  const halfTile = tileSize * 0.5;
  const halfExtentA = tileSize * 0.3;
  const chamferA = halfExtentA * 0.3;
  const halfExtentB = tileSize * 0.4;
  const chamferB = halfExtentB * 0.3;
  const scaledLineWidth = (1.45 * tileSize) / TILE_METRICS.size;
  const lineWidth = Number.isFinite(scaledLineWidth)
    ? Math.max(1.0, scaledLineWidth)
    : Number.POSITIVE_INFINITY;
  const drawCornerClasps = tileSize >= 24;
  const claspInner = tileSize * 0.375;
  const claspOuter = tileSize * 0.435;
  const reach = drawCornerClasps
    ? claspOuter + lineWidth * 0.5
    : halfExtentB + lineWidth * 0.5;
  if (
    !Number.isFinite(halfTile) ||
    halfTile <= 0 ||
    !Number.isFinite(halfExtentA) ||
    halfExtentA <= 0 ||
    !Number.isFinite(chamferA) ||
    chamferA <= 0 ||
    !Number.isFinite(halfExtentB) ||
    halfExtentB <= 0 ||
    !Number.isFinite(chamferB) ||
    chamferB <= 0 ||
    !Number.isFinite(lineWidth) ||
    lineWidth <= 0 ||
    !Number.isFinite(claspInner) ||
    !Number.isFinite(claspOuter) ||
    !Number.isFinite(reach) ||
    reach <= 0
  ) {
    return;
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const safeT = normalizeTime(timeSec);
  const hasValidPlayer =
    typeof playerTileX === 'number' &&
    Number.isFinite(playerTileX) &&
    typeof playerTileY === 'number' &&
    Number.isFinite(playerTileY);
  const pgx = hasValidPlayer ? Math.round(playerTileX) : 0;
  const pgy = hasValidPlayer ? Math.round(playerTileY) : 0;

  SCRATCH_COURTYARD_HEARTH_EMITTERS.length = 0;
  SCRATCH_COURTYARD_HEARTH_OVERFLOW.length = 0;
  SCRATCH_COURTYARD_HEARTH_DRAWS.length = 0;
  SCRATCH_COURTYARD_HEARTH_CLIP_CELLS.length = 0;

  const maxFlatLen = MAX_COURTYARD_HEARTH_EMITTERS * COURTYARD_HEARTH_EMITTER_STRIDE;
  const preAmbientFlatLen = MAX_COURTYARD_HEARTH_PRE_AMBIENT * COURTYARD_HEARTH_EMITTER_STRIDE;
  const maxOverflowFlatLen =
    (MAX_COURTYARD_HEARTH_EMITTERS - MAX_COURTYARD_HEARTH_PRE_AMBIENT) *
    COURTYARD_HEARTH_EMITTER_STRIDE;

  try {
    const needsVisibleDedup = !fromViewport && visibleLen > 0;
    const effectiveCells: ReadonlyArray<DungeonRenderCell> = needsVisibleDedup
      ? SCRATCH_COURTYARD_DEDUP_CELLS
      : visibleWalkableCells;
    const effectiveLen = needsVisibleDedup
      ? buildOverlayLastWinsVisibleCells(visibleWalkableCells, visibleLen)
      : visibleLen;
    if (effectiveLen === 0) {
      return;
    }

    // 1. Visible walkable floor lanterns & calm courtyard landmarks -> tier 0 (focal).
    for (let i = 0; i < effectiveLen; i += 1) {
      if (
        SCRATCH_COURTYARD_HEARTH_EMITTERS.length >= preAmbientFlatLen &&
        SCRATCH_COURTYARD_HEARTH_OVERFLOW.length >= maxOverflowFlatLen
      ) {
        break;
      }
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const cell = effectiveCells[i];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          (!needsVisibleDedup && (!cell.walkable || cell.fog !== 'visible'))
        ) {
          continue;
        }
        const isLantern = cell.hasLantern === true;
        if (!isLantern) {
          const marker = readSafeEffectiveOverlayMarker(cell);
          if (
            marker !== 'entrance' &&
            marker !== 'sanctuary' &&
            marker !== 'relic' &&
            marker !== 'vault'
          ) {
            continue;
          }
        }
        cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN) : cell.x;
        cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const gx = Math.round(cellX) + 0;
      const gy = Math.round(cellY) + 0;
      if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
        continue;
      }
      const tx = originX + gx * tileSize;
      const ty = originY + gy * tileSize;
      if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
        continue;
      }
      const cx = tx + halfTile;
      const cy = ty + halfTile;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
      ) {
        continue;
      }
      if (
        hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_EMITTERS, gx, gy) ||
        hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_OVERFLOW, gx, gy)
      ) {
        continue;
      }
      const targetBuf =
        SCRATCH_COURTYARD_HEARTH_EMITTERS.length < preAmbientFlatLen
          ? SCRATCH_COURTYARD_HEARTH_EMITTERS
          : SCRATCH_COURTYARD_HEARTH_OVERFLOW;
      targetBuf.push(gx, gy, 0);
    }

    // 2. Visible wall-mounted sconces projected onto first adjacent visible walkable tile
    //    in South > East > West > North order -> tier 0 (focal).
    if (
      activeLanternCells !== undefined &&
      activeLanternCells !== null &&
      activeLanternLen > 0 &&
      (SCRATCH_COURTYARD_HEARTH_EMITTERS.length < preAmbientFlatLen ||
        SCRATCH_COURTYARD_HEARTH_OVERFLOW.length < maxOverflowFlatLen)
    ) {
      const effectiveLanterns = fromViewport ? activeLanternCells : SCRATCH_COURTYARD_DEDUP_LANTERNS;
      const effectiveLanternLen = fromViewport
        ? activeLanternLen
        : buildCourtyardLastWinsLanternCells(activeLanternCells, activeLanternLen);
      const roughSconceMargin = reach + tileSize * 2.1;
      const hasRoughSconceCull =
        hasViewportBounds && Number.isFinite(roughSconceMargin) && roughSconceMargin > 0;
      for (let i = 0; i < effectiveLanternLen; i += 1) {
        if (
          SCRATCH_COURTYARD_HEARTH_EMITTERS.length >= preAmbientFlatLen &&
          SCRATCH_COURTYARD_HEARTH_OVERFLOW.length >= maxOverflowFlatLen
        ) {
          break;
        }
        let sx = Number.NaN;
        let sy = Number.NaN;
        try {
          const sconce = effectiveLanterns[i];
          if (
            sconce === undefined ||
            sconce === null ||
            typeof sconce !== 'object' ||
            sconce.walkable !== false ||
            sconce.hasLantern !== true ||
            sconce.fog !== 'visible'
          ) {
            continue;
          }
          sx = sconce.x;
          sy = sconce.y;
        } catch {
          continue;
        }
        if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
          continue;
        }
        const sconceGx = Math.round(sx);
        const sconceGy = Math.round(sy);
        if (
          !Number.isSafeInteger(sconceGx) ||
          !Number.isSafeInteger(sconceGy) ||
          !Number.isSafeInteger(sconceGx + 1) ||
          !Number.isSafeInteger(sconceGx - 1) ||
          !Number.isSafeInteger(sconceGy + 1) ||
          !Number.isSafeInteger(sconceGy - 1)
        ) {
          continue;
        }
        if (hasRoughSconceCull) {
          const roughSx = originX + (sconceGx + 0.5) * tileSize;
          const roughSy = originY + (sconceGy + 0.5) * tileSize;
          if (
            (Number.isFinite(roughSx) &&
              (roughSx + roughSconceMargin <= 0 || roughSx - roughSconceMargin >= vpW)) ||
            (Number.isFinite(roughSy) &&
              (roughSy + roughSconceMargin <= 0 || roughSy - roughSconceMargin >= vpH))
          ) {
            continue;
          }
        }

        const southY = sconceGy + 1;
        const northY = sconceGy - 1;
        const eastX = sconceGx + 1;
        const westX = sconceGx - 1;
        let hasTarget = false;
        let targetGx = 0;
        let targetGy = 0;
        let targetDir = 4; // 0=South, 1=East, 2=West, 3=North

        for (let j = 0; j < effectiveLen; j += 1) {
          let candX = Number.NaN;
          let candY = Number.NaN;
          if (needsVisibleDedup) {
            candX = SCRATCH_COURTYARD_DEDUP_XY[j * 2] ?? Number.NaN;
            candY = SCRATCH_COURTYARD_DEDUP_XY[j * 2 + 1] ?? Number.NaN;
          } else {
            try {
              const candidate = effectiveCells[j];
              if (
                candidate === undefined ||
                candidate === null ||
                typeof candidate !== 'object' ||
                !candidate.walkable ||
                candidate.fog !== 'visible'
              ) {
                continue;
              }
              candX = candidate.x;
              candY = candidate.y;
            } catch {
              continue;
            }
          }
          if (!Number.isFinite(candX) || !Number.isFinite(candY)) {
            continue;
          }
          const candGx = Math.round(candX) + 0;
          const candGy = Math.round(candY) + 0;
          if (candGx === sconceGx && candGy === southY) {
            hasTarget = true;
            targetGx = candGx;
            targetGy = candGy;
            targetDir = 0;
            break;
          }
          if (targetDir > 1 && candGx === eastX && candGy === sconceGy) {
            hasTarget = true;
            targetGx = candGx;
            targetGy = candGy;
            targetDir = 1;
          } else if (targetDir > 2 && candGx === westX && candGy === sconceGy) {
            hasTarget = true;
            targetGx = candGx;
            targetGy = candGy;
            targetDir = 2;
          } else if (targetDir > 3 && candGx === sconceGx && candGy === northY) {
            hasTarget = true;
            targetGx = candGx;
            targetGy = candGy;
            targetDir = 3;
          }
        }

        if (!hasTarget) {
          continue;
        }
        const tx = originX + targetGx * tileSize;
        const ty = originY + targetGy * tileSize;
        if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
          continue;
        }
        const cx = tx + halfTile;
        const cy = ty + halfTile;
        if (
          !Number.isFinite(cx) ||
          !Number.isFinite(cy) ||
          !Number.isFinite(cx - reach) ||
          !Number.isFinite(cx + reach) ||
          !Number.isFinite(cy - reach) ||
          !Number.isFinite(cy + reach)
        ) {
          continue;
        }
        if (
          hasViewportBounds &&
          (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
        ) {
          continue;
        }
        if (
          hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_EMITTERS, targetGx, targetGy) ||
          hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_OVERFLOW, targetGx, targetGy)
        ) {
          continue;
        }
        const targetBuf =
          SCRATCH_COURTYARD_HEARTH_EMITTERS.length < preAmbientFlatLen
            ? SCRATCH_COURTYARD_HEARTH_EMITTERS
            : SCRATCH_COURTYARD_HEARTH_OVERFLOW;
        targetBuf.push(targetGx, targetGy, 0);
      }
    }

    // 3. Player's visible walkable tile -> tier 1 (player).
    if (
      hasValidPlayer &&
      Number.isSafeInteger(pgx) &&
      Number.isSafeInteger(pgy) &&
      (SCRATCH_COURTYARD_HEARTH_EMITTERS.length < preAmbientFlatLen ||
        SCRATCH_COURTYARD_HEARTH_OVERFLOW.length < maxOverflowFlatLen) &&
      !hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_EMITTERS, pgx, pgy) &&
      !hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_OVERFLOW, pgx, pgy)
    ) {
      for (let i = 0; i < effectiveLen; i += 1) {
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        if (needsVisibleDedup) {
          cellX = SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN;
          cellY = SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN;
        } else {
          try {
            const cell = effectiveCells[i];
            if (
              cell === undefined ||
              cell === null ||
              typeof cell !== 'object' ||
              !cell.walkable ||
              cell.fog !== 'visible'
            ) {
              continue;
            }
            cellX = cell.x;
            cellY = cell.y;
          } catch {
            continue;
          }
        }
        if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
          continue;
        }
        if (Math.round(cellX) === pgx && Math.round(cellY) === pgy) {
          const tx = originX + pgx * tileSize;
          const ty = originY + pgy * tileSize;
          const cx = tx + halfTile;
          const cy = ty + halfTile;
          const onScreen =
            hasSafeFiniteTileRect(tx, ty, tileSize) &&
            Number.isFinite(cx) &&
            Number.isFinite(cy) &&
            Number.isFinite(cx - reach) &&
            Number.isFinite(cx + reach) &&
            Number.isFinite(cy - reach) &&
            Number.isFinite(cy + reach) &&
            (!hasViewportBounds ||
              (cx + reach > 0 && cx - reach < vpW && cy + reach > 0 && cy - reach < vpH));
          if (onScreen) {
            const targetBuf =
              SCRATCH_COURTYARD_HEARTH_EMITTERS.length < preAmbientFlatLen
                ? SCRATCH_COURTYARD_HEARTH_EMITTERS
                : SCRATCH_COURTYARD_HEARTH_OVERFLOW;
            targetBuf.push(pgx, pgy, 1);
          }
          break;
        }
      }
    }

    // 4. Visible walkable non-corridor room plinth anchors (`isCourtyardPlinthAnchor`) -> tier 2 (ambient),
    //    claiming the >= 6 reserved room-wide slots first without downgrading stashed focal/player tiles.
    for (
      let i = 0;
      i < effectiveLen && SCRATCH_COURTYARD_HEARTH_EMITTERS.length < maxFlatLen;
      i += 1
    ) {
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const cell = effectiveCells[i];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          (!needsVisibleDedup && (!cell.walkable || cell.fog !== 'visible')) ||
          cell.isCorridor === true ||
          cell.hasLantern === true
        ) {
          continue;
        }
        const marker = readSafeEffectiveOverlayMarkerOrNull(cell);
        if (
          marker === null ||
          marker === 'entrance' ||
          marker === 'sanctuary' ||
          marker === 'relic' ||
          marker === 'vault' ||
          marker === 'boss' ||
          marker === 'exit'
        ) {
          continue;
        }
        cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN) : cell.x;
        cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const gx = Math.round(cellX) + 0;
      const gy = Math.round(cellY) + 0;
      if (!isCourtyardPlinthAnchor(gx, gy)) {
        continue;
      }
      const tx = originX + gx * tileSize;
      const ty = originY + gy * tileSize;
      if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
        continue;
      }
      const cx = tx + halfTile;
      const cy = ty + halfTile;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
      ) {
        continue;
      }
      if (
        hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_EMITTERS, gx, gy) ||
        hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_OVERFLOW, gx, gy)
      ) {
        continue;
      }
      SCRATCH_COURTYARD_HEARTH_EMITTERS.push(gx, gy, 2);
    }

    // 5. Backfill stashed overflow focal/sconce/player entries up to MAX_COURTYARD_HEARTH_EMITTERS = 16
    //    if fewer than 6 ambient plinth anchors existed.
    for (
      let k = 0;
      k < SCRATCH_COURTYARD_HEARTH_OVERFLOW.length &&
      SCRATCH_COURTYARD_HEARTH_EMITTERS.length < maxFlatLen;
      k += COURTYARD_HEARTH_EMITTER_STRIDE
    ) {
      const ogx = SCRATCH_COURTYARD_HEARTH_OVERFLOW[k];
      const ogy = SCRATCH_COURTYARD_HEARTH_OVERFLOW[k + 1];
      const oTier = SCRATCH_COURTYARD_HEARTH_OVERFLOW[k + 2];
      if (ogx === undefined || ogy === undefined || oTier === undefined) {
        continue;
      }
      if (hasCourtyardHearthCoord(SCRATCH_COURTYARD_HEARTH_EMITTERS, ogx, ogy)) {
        continue;
      }
      SCRATCH_COURTYARD_HEARTH_EMITTERS.push(ogx, ogy, oTier);
    }

    const emitterLen = SCRATCH_COURTYARD_HEARTH_EMITTERS.length;
    if (emitterLen === 0) {
      return;
    }

    // 6. Precompute per-emitter center & calm 4.6s candle-breath Pass A / Pass B alphas,
    //    tracking tight active union bbox before touching ctx.save()/ctx.clip().
    let unionMinX = Number.POSITIVE_INFINITY;
    let unionMaxX = Number.NEGATIVE_INFINITY;
    let unionMinY = Number.POSITIVE_INFINITY;
    let unionMaxY = Number.NEGATIVE_INFINITY;
    for (let idx = 0; idx < emitterLen; idx += COURTYARD_HEARTH_EMITTER_STRIDE) {
      const gx = SCRATCH_COURTYARD_HEARTH_EMITTERS[idx];
      const gy = SCRATCH_COURTYARD_HEARTH_EMITTERS[idx + 1];
      const tier = SCRATCH_COURTYARD_HEARTH_EMITTERS[idx + 2];
      if (gx === undefined || gy === undefined || tier === undefined) {
        continue;
      }
      const tx = originX + gx * tileSize;
      const ty = originY + gy * tileSize;
      if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
        continue;
      }
      const cx = tx + halfTile;
      const cy = ty + halfTile;
      const ex0 = cx - reach;
      const ex1 = cx + reach;
      const ey0 = cy - reach;
      const ey1 = cy + reach;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(ex0) ||
        !Number.isFinite(ex1) ||
        !Number.isFinite(ey0) ||
        !Number.isFinite(ey1)
      ) {
        continue;
      }
      const seedFrac =
        (hashGridSeed(PHASE_SEED_COURTYARD_HEARTH, PHASE_SEED_COURTYARD_HEARTH_STR, gx, gy) %
          1000) /
        1000;
      const phaseAngle = safeT * COURTYARD_HEARTH_TWO_PI_OVER_PERIOD + seedFrac * (Math.PI * 2);
      const breath = 0.76 + 0.24 * (0.5 + 0.5 * Math.sin(phaseAngle));
      const tierPeakA =
        tier === 0
          ? COURTYARD_HEARTH_FOCAL_PEAK_A
          : tier === 1
            ? COURTYARD_HEARTH_PLAYER_PEAK_A
            : COURTYARD_HEARTH_AMBIENT_PEAK_A;
      const tierPeakB =
        tier === 0
          ? COURTYARD_HEARTH_FOCAL_PEAK_B
          : tier === 1
            ? COURTYARD_HEARTH_PLAYER_PEAK_B
            : COURTYARD_HEARTH_AMBIENT_PEAK_B;
      const alphaA = tierPeakA * breath;
      const alphaB = tierPeakB * breath;
      if (!Number.isFinite(alphaA) || !Number.isFinite(alphaB) || alphaA <= 0 || alphaB <= 0) {
        continue;
      }
      if (ex0 < unionMinX) unionMinX = ex0;
      if (ex1 > unionMaxX) unionMaxX = ex1;
      if (ey0 < unionMinY) unionMinY = ey0;
      if (ey1 > unionMaxY) unionMaxY = ey1;
      SCRATCH_COURTYARD_HEARTH_DRAWS.push(cx, cy, alphaA, alphaB);
    }

    const drawLen = SCRATCH_COURTYARD_HEARTH_DRAWS.length;
    if (
      drawLen === 0 ||
      !Number.isFinite(unionMinX) ||
      !Number.isFinite(unionMaxX) ||
      !Number.isFinite(unionMinY) ||
      !Number.isFinite(unionMaxY)
    ) {
      return;
    }

    // 7. Strict FoW clip: bbox-filter visible walkable tiles against viewport & active emitters,
    //    then sort & horizontally run-merge via sortFlatClipCells4 + emitMergedFlatClipRects4.
    let canClip = false;
    try {
      canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
    } catch {
      canClip = false;
    }
    if (canClip) {
      const singleDraw = drawLen === COURTYARD_HEARTH_DRAW_STRIDE;
      for (let j = 0; j < effectiveLen; j += 1) {
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        if (needsVisibleDedup) {
          cellX = SCRATCH_COURTYARD_DEDUP_XY[j * 2] ?? Number.NaN;
          cellY = SCRATCH_COURTYARD_DEDUP_XY[j * 2 + 1] ?? Number.NaN;
        } else {
          try {
            const cell = effectiveCells[j];
            if (
              cell === undefined ||
              cell === null ||
              typeof cell !== 'object' ||
              !cell.walkable ||
              cell.fog !== 'visible'
            ) {
              continue;
            }
            cellX = cell.x;
            cellY = cell.y;
          } catch {
            continue;
          }
        }
        if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
          continue;
        }
        const gx = Math.round(cellX) + 0;
        const gy = Math.round(cellY) + 0;
        if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
          continue;
        }
        const rx = originX + gx * tileSize;
        const ry = originY + gy * tileSize;
        if (!hasSafeFiniteTileRect(rx, ry, tileSize)) {
          continue;
        }
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (hasViewportBounds && (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH)) {
          continue;
        }
        if (rxEnd <= unionMinX || rx >= unionMaxX || ryEnd <= unionMinY || ry >= unionMaxY) {
          continue;
        }
        let hitsEmitter = singleDraw;
        if (!hitsEmitter) {
          for (let d = 0; d < drawLen; d += COURTYARD_HEARTH_DRAW_STRIDE) {
            const ecx = SCRATCH_COURTYARD_HEARTH_DRAWS[d];
            const ecy = SCRATCH_COURTYARD_HEARTH_DRAWS[d + 1];
            if (ecx === undefined || ecy === undefined) {
              continue;
            }
            if (
              rxEnd > ecx - reach &&
              rx < ecx + reach &&
              ryEnd > ecy - reach &&
              ry < ecy + reach
            ) {
              hitsEmitter = true;
              break;
            }
          }
        }
        if (!hitsEmitter) {
          continue;
        }
        SCRATCH_COURTYARD_HEARTH_CLIP_CELLS.push(gy, gx, rx, ry);
      }
      if (SCRATCH_COURTYARD_HEARTH_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_COURTYARD_HEARTH_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const emittedClipRects = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_COURTYARD_HEARTH_CLIP_CELLS,
          tileSize,
        );
        if (emittedClipRects === 0) {
          return;
        }
        ctx.clip();
      }

      // Pass A (<= 1 fillStyle write): subtractive warm amber chamfered octagonal hearth wash (#301600).
      ctx.fillStyle = COURTYARD_HEARTH_AMBER_WASH;
      for (let d = 0; d < drawLen; d += COURTYARD_HEARTH_DRAW_STRIDE) {
        const cx = SCRATCH_COURTYARD_HEARTH_DRAWS[d];
        const cy = SCRATCH_COURTYARD_HEARTH_DRAWS[d + 1];
        const alphaA = SCRATCH_COURTYARD_HEARTH_DRAWS[d + 2];
        if (cx === undefined || cy === undefined || alphaA === undefined) {
          continue;
        }
        writeSafeGlobalAlpha(ctx, baseAlpha * alphaA);
        ctx.beginPath();
        ctx.moveTo(cx - halfExtentA + chamferA, cy - halfExtentA);
        ctx.lineTo(cx + halfExtentA - chamferA, cy - halfExtentA);
        ctx.lineTo(cx + halfExtentA, cy - halfExtentA + chamferA);
        ctx.lineTo(cx + halfExtentA, cy + halfExtentA - chamferA);
        ctx.lineTo(cx + halfExtentA - chamferA, cy + halfExtentA);
        ctx.lineTo(cx - halfExtentA + chamferA, cy + halfExtentA);
        ctx.lineTo(cx - halfExtentA, cy + halfExtentA - chamferA);
        ctx.lineTo(cx - halfExtentA, cy - halfExtentA + chamferA);
        ctx.closePath();
        ctx.fill();
      }

      // Pass B (<= 1 strokeStyle write): outer chamfered octagonal bronze stone-lantern ring (#381900)
      // + 4 diagonal outer lantern-ray corner clasps batched into the same path when tileSize >= 24.
      safeSetLineDash(ctx, EMPTY_LINE_DASH);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.lineWidth = lineWidth;
      ctx.strokeStyle = COURTYARD_HEARTH_BRONZE_FILLET;
      for (let d = 0; d < drawLen; d += COURTYARD_HEARTH_DRAW_STRIDE) {
        const cx = SCRATCH_COURTYARD_HEARTH_DRAWS[d];
        const cy = SCRATCH_COURTYARD_HEARTH_DRAWS[d + 1];
        const alphaB = SCRATCH_COURTYARD_HEARTH_DRAWS[d + 3];
        if (cx === undefined || cy === undefined || alphaB === undefined) {
          continue;
        }
        writeSafeGlobalAlpha(ctx, baseAlpha * alphaB);
        ctx.beginPath();
        ctx.moveTo(cx - halfExtentB + chamferB, cy - halfExtentB);
        ctx.lineTo(cx + halfExtentB - chamferB, cy - halfExtentB);
        ctx.lineTo(cx + halfExtentB, cy - halfExtentB + chamferB);
        ctx.lineTo(cx + halfExtentB, cy + halfExtentB - chamferB);
        ctx.lineTo(cx + halfExtentB - chamferB, cy + halfExtentB);
        ctx.lineTo(cx - halfExtentB + chamferB, cy + halfExtentB);
        ctx.lineTo(cx - halfExtentB, cy + halfExtentB - chamferB);
        ctx.lineTo(cx - halfExtentB, cy - halfExtentB + chamferB);
        ctx.closePath();
        if (drawCornerClasps) {
          ctx.moveTo(cx + claspInner, cy - claspInner);
          ctx.lineTo(cx + claspOuter, cy - claspOuter);
          ctx.moveTo(cx + claspInner, cy + claspInner);
          ctx.lineTo(cx + claspOuter, cy + claspOuter);
          ctx.moveTo(cx - claspInner, cy + claspInner);
          ctx.lineTo(cx - claspOuter, cy + claspOuter);
          ctx.moveTo(cx - claspInner, cy - claspInner);
          ctx.lineTo(cx - claspOuter, cy - claspOuter);
        }
        ctx.stroke();
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
  } finally {
    SCRATCH_COURTYARD_HEARTH_EMITTERS.length = 0;
    SCRATCH_COURTYARD_HEARTH_OVERFLOW.length = 0;
    SCRATCH_COURTYARD_HEARTH_DRAWS.length = 0;
    SCRATCH_COURTYARD_HEARTH_CLIP_CELLS.length = 0;
    if (!fromViewport) {
      SCRATCH_COURTYARD_DEDUP_CELLS.length = 0;
      SCRATCH_COURTYARD_DEDUP_XY.length = 0;
      SCRATCH_COURTYARD_DEDUP_LANTERNS.length = 0;
    }
  }
}

/**
 * Renders 1F「残灯外庭」restrained live warm amber courtyard lantern-motes & micro-embers
 * clipped strictly to visible walkable tiles, drifting gently from visible lantern/landmark
 * tiles (`hasLantern`, `sanctuary`, `relic`, `vault`, `entrance`), visible wall-mounted
 * lantern sconces projected onto adjacent visible walkable courtyard floor tiles, the
 * player's visible walkable tile, and sparse deterministic even-parity courtyard plinth
 * anchors (`isCourtyardPlinthAnchor`) — reserving up to 2 slots for genuinely unlit far-courtyard
 * plinths outside player & lantern/sconce warm light pools while backfilling all 8 focal slots in
 * compact rooms — with zero per-frame heap allocations, exact anisotropic painted-reach off-screen
 * pre-culling, dual-pass `fillStyle` batching (<= 2 writes/frame), and zero alpha-cache churn.
 */
export function drawCourtyardLanternMotesOverlay(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  playerX?: number,
  playerY?: number,
  viewportWidth?: number,
  viewportHeight?: number,
  activeLanternCells?: readonly DungeonRenderCell[],
): void {
  drawCourtyardLanternMotesOverlayInternal(
    ctx,
    visibleWalkableCells,
    originX,
    originY,
    tileSize,
    theme,
    t,
    playerX,
    playerY,
    viewportWidth,
    viewportHeight,
    activeLanternCells,
    false,
  );
}

function drawCourtyardLanternMotesOverlayInternal(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  t: number,
  playerX: number | undefined,
  playerY: number | undefined,
  viewportWidth: number | undefined,
  viewportHeight: number | undefined,
  activeLanternCells: readonly DungeonRenderCell[] | undefined,
  fromViewport: boolean,
): void {
  let hasRequiredCtx = false;
  try {
    hasRequiredCtx = hasBasicCanvasCtx(ctx) && typeof ctx.arc === 'function';
  } catch {
    return;
  }
  if (!hasRequiredCtx || theme === null || theme === undefined || typeof theme !== 'object') {
    return;
  }
  let themeFloor: unknown;
  let lanternCorePrimary = '';
  let lanternCoreBright = '';
  try {
    themeFloor = theme.floor;
    const palette = theme.palette;
    if (palette === null || palette === undefined || typeof palette !== 'object') {
      return;
    }
    const rawPrimary: unknown = palette.lanternCorePrimary;
    const rawBright: unknown = palette.lanternCoreBright;
    if (
      typeof rawPrimary !== 'string' ||
      rawPrimary.length === 0 ||
      typeof rawBright !== 'string' ||
      rawBright.length === 0
    ) {
      return;
    }
    lanternCorePrimary = rawPrimary;
    lanternCoreBright = rawBright;
  } catch {
    return;
  }
  const visLen = readSafeCellListLength(visibleWalkableCells);
  if (
    themeFloor !== 1 ||
    visLen === 0 ||
    !Number.isFinite(tileSize) ||
    tileSize < 12 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }
  const activeLanternLen = readSafeCellListLength(activeLanternCells);

  const halfTile = tileSize * 0.5;
  const maxDrift = tileSize * 0.44;
  const moteR = Math.max(0.85, (1.45 * tileSize) / TILE_METRICS.size);
  const haloR = moteR * 2.2;
  const reach = maxDrift + haloR;
  // Exact anisotropic drawable reach of all 3 motes + halos (max |dx| <= 0.74 * maxDrift,
  // max drawable |dy| <= 0.8235 * maxDrift where haloAlpha >= 0.004), clamped to halfTile so flush
  // off-screen apron columns & rows never steal slots or emit invisible draws at ANY tileSize >= 12 ([WORLD-AUD-23.3]).
  const cullReachX = Math.min(halfTile, maxDrift * 0.74 + haloR);
  const cullReachY = Math.min(halfTile, maxDrift * 0.825 + haloR);
  if (
    !Number.isFinite(halfTile) ||
    halfTile <= 0 ||
    !Number.isFinite(maxDrift) ||
    maxDrift <= 0 ||
    !Number.isFinite(moteR) ||
    moteR <= 0 ||
    !Number.isFinite(haloR) ||
    haloR <= 0 ||
    !Number.isFinite(cullReachX) ||
    cullReachX <= 0 ||
    !Number.isFinite(cullReachY) ||
    cullReachY <= 0 ||
    !Number.isFinite(reach) ||
    reach <= 0
  ) {
    return;
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const safeT = normalizeTime(t);
  const vpW =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : 0;
  const vpH =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : 0;
  const hasViewportBounds = vpW > 0 && vpH > 0;
  const hasValidPlayer =
    typeof playerX === 'number' &&
    Number.isFinite(playerX) &&
    typeof playerY === 'number' &&
    Number.isFinite(playerY);
  const plx = hasValidPlayer ? playerX : 0;
  const ply = hasValidPlayer ? playerY : 0;
  const pgx = hasValidPlayer ? Math.round(plx) : 0;
  const pgy = hasValidPlayer ? Math.round(ply) : 0;

  SCRATCH_COURTYARD_MOTE_XY.length = 0;
  SCRATCH_COURTYARD_OVERFLOW_FOCAL.length = 0;
  SCRATCH_COURTYARD_NEAR_PLINTHS.length = 0;
  SCRATCH_COURTYARD_LIGHT_SOURCES.length = 0;
  SCRATCH_COURTYARD_MOTE_DRAWS.length = 0;
  SCRATCH_COURTYARD_MOTE_CLIP_CELLS.length = 0;
  const maxFlatLen = MAX_COURTYARD_MOTE_EMITTERS * COURTYARD_MOTE_STRIDE;
  const preAmbientFlatLen = MAX_COURTYARD_PRE_AMBIENT_EMITTERS * COURTYARD_MOTE_STRIDE;
  const maxOverflowFlatLen =
    (MAX_COURTYARD_MOTE_EMITTERS - MAX_COURTYARD_PRE_AMBIENT_EMITTERS) * COURTYARD_MOTE_STRIDE;

  try {
    const needsVisibleDedup = !fromViewport && visLen > 0;
    const effectiveCells: ReadonlyArray<DungeonRenderCell> = needsVisibleDedup
      ? SCRATCH_COURTYARD_DEDUP_CELLS
      : visibleWalkableCells;
    const effectiveLen = needsVisibleDedup
      ? buildOverlayLastWinsVisibleCells(visibleWalkableCells, visLen)
      : visLen;
    if (effectiveLen === 0) {
      return;
    }

    // 1. Prioritize visible walkable 1F lantern tiles and calm courtyard landmarks, deduplicated
    //    by integer (gx, gy). Cap primary focal slots at 6 and stash up to 2 overflow focal slots
    //    so genuine far dark-courtyard plinths reserve >= 2 slots without starving compact rooms.
    for (let i = 0; i < effectiveLen; i += 1) {
      let isLantern = false;
      let rawMarker: RoomMarker | undefined;
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const cell = effectiveCells[i];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          (!needsVisibleDedup && (!cell.walkable || cell.fog !== 'visible'))
        ) {
          continue;
        }
        isLantern = cell.hasLantern === true;
        if (isLantern) {
          try {
            rawMarker = cell.marker;
          } catch {
            rawMarker = undefined;
          }
        } else {
          const effectiveMarker = readSafeEffectiveOverlayMarker(cell);
          if (
            effectiveMarker !== 'sanctuary' &&
            effectiveMarker !== 'relic' &&
            effectiveMarker !== 'vault' &&
            effectiveMarker !== 'entrance'
          ) {
            continue;
          }
        }
        cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN) : cell.x;
        cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const gx = Math.round(cellX);
      const gy = Math.round(cellY);
      if (isLantern) {
        recordCourtyardLightSource(gx, gy, true, hasKnownRoomMarkerStyle(rawMarker), tileSize);
      }
      if (
        SCRATCH_COURTYARD_MOTE_XY.length >= preAmbientFlatLen &&
        SCRATCH_COURTYARD_OVERFLOW_FOCAL.length >= maxOverflowFlatLen
      ) {
        continue;
      }
      const cx = originX + (cellX + 0.5) * tileSize;
      const cy = originY + (cellY + 0.5) * tileSize;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + cullReachX <= 0 ||
          cx - cullReachX >= vpW ||
          cy + cullReachY <= 0 ||
          cy - cullReachY >= vpH)
      ) {
        continue;
      }
      if (
        hasCourtyardEmitterCoord(SCRATCH_COURTYARD_MOTE_XY, gx, gy) ||
        hasCourtyardEmitterCoord(SCRATCH_COURTYARD_OVERFLOW_FOCAL, gx, gy)
      ) {
        continue;
      }
      const seedFrac =
        (hashGridSeed(PHASE_SEED_COURTYARD_MOTE, PHASE_SEED_COURTYARD_MOTE_STR, gx, gy) % 1000) /
        1000;
      const targetBuf =
        SCRATCH_COURTYARD_MOTE_XY.length < preAmbientFlatLen
          ? SCRATCH_COURTYARD_MOTE_XY
          : SCRATCH_COURTYARD_OVERFLOW_FOCAL;
      targetBuf.push(cx, cy, seedFrac, COURTYARD_MOTE_FOCAL_HALO_PEAK_ALPHA, gx, gy);
    }

    // 1b. Project visible non-walkable wall-mounted lantern sconces onto their adjacent
    //     visible walkable courtyard floor tile (priority: South > East > West > North),
    //     centered on the target courtyard tile so 100% of every mote & halo stays strictly
    //     inside the walkable tile without wall bleed or clipping loss, deduplicated by
    //     projected integer (targetGx, targetGy) with zero heap allocations.
    if (activeLanternCells !== undefined && activeLanternCells !== null && activeLanternLen > 0) {
      const effectiveLanterns = fromViewport ? activeLanternCells : SCRATCH_COURTYARD_DEDUP_LANTERNS;
      const effectiveLanternLen = fromViewport
        ? activeLanternLen
        : buildCourtyardLastWinsLanternCells(activeLanternCells, activeLanternLen);
      const roughSconceCullMarginX = cullReachX + tileSize * 2.1;
      const roughSconceCullMarginY = cullReachY + tileSize * 2.1;
      const hasRoughSconceCull =
        hasViewportBounds &&
        Number.isFinite(roughSconceCullMarginX) &&
        roughSconceCullMarginX > 0 &&
        Number.isFinite(roughSconceCullMarginY) &&
        roughSconceCullMarginY > 0;
      for (let i = 0; i < effectiveLanternLen; i += 1) {
        let isWallSconce = false;
        let sconceMarker: RoomMarker | undefined;
        let sx = Number.NaN;
        let sy = Number.NaN;
        try {
          const sconce = effectiveLanterns[i];
          if (
            sconce === undefined ||
            sconce === null ||
            typeof sconce !== 'object' ||
            sconce.hasLantern !== true ||
            sconce.fog !== 'visible'
          ) {
            continue;
          }
          isWallSconce = sconce.walkable === false;
          sconceMarker = sconce.marker;
          sx = sconce.x;
          sy = sconce.y;
        } catch {
          continue;
        }
        if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
          continue;
        }
        const sconceGx = Math.round(sx);
        const sconceGy = Math.round(sy);
        if (
          !Number.isSafeInteger(sconceGx) ||
          !Number.isSafeInteger(sconceGy) ||
          !Number.isSafeInteger(sconceGx + 1) ||
          !Number.isSafeInteger(sconceGx - 1) ||
          !Number.isSafeInteger(sconceGy + 1) ||
          !Number.isSafeInteger(sconceGy - 1)
        ) {
          continue;
        }
        // Record EVERY visible warm light source in activeLanternCells using Pass 3's exact
        // getLanternAnchor offset (both wall sconces at +0.40/+0.44 south AND off-buffer visible
        // ground lanterns at +0.34/-0.33 unmarked or +0.405/-0.405 marked) so Pass 2b never
        // misclassifies edge tiles lit by offset Pass 3 pools as far dark plinths ([WORLD-AUD-25.2]).
        recordCourtyardLightSource(
          sconceGx,
          sconceGy,
          !isWallSconce,
          hasKnownRoomMarkerStyle(sconceMarker),
          tileSize,
        );
        if (!isWallSconce) {
          continue;
        }
        if (
          SCRATCH_COURTYARD_MOTE_XY.length >= preAmbientFlatLen &&
          SCRATCH_COURTYARD_OVERFLOW_FOCAL.length >= maxOverflowFlatLen
        ) {
          continue;
        }
        if (hasRoughSconceCull) {
          const roughSx = originX + (sx + 0.5) * tileSize;
          const roughSy = originY + (sy + 0.5) * tileSize;
          if (
            (Number.isFinite(roughSx) &&
              (roughSx + roughSconceCullMarginX <= 0 || roughSx - roughSconceCullMarginX >= vpW)) ||
            (Number.isFinite(roughSy) &&
              (roughSy + roughSconceCullMarginY <= 0 || roughSy - roughSconceCullMarginY >= vpH))
          ) {
            continue;
          }
        }

        const southY = sconceGy + 1;
        const northY = sconceGy - 1;
        const eastX = sconceGx + 1;
        const westX = sconceGx - 1;
        let hasTarget = false;
        let targetX = 0;
        let targetY = 0;
        let targetGx = 0;
        let targetGy = 0;
        let targetDir = 4; // 0 = South, 1 = East, 2 = West, 3 = North

        for (let j = 0; j < effectiveLen; j += 1) {
          let candX = Number.NaN;
          let candY = Number.NaN;
          if (needsVisibleDedup) {
            candX = SCRATCH_COURTYARD_DEDUP_XY[j * 2] ?? Number.NaN;
            candY = SCRATCH_COURTYARD_DEDUP_XY[j * 2 + 1] ?? Number.NaN;
          } else {
            try {
              const candidate = effectiveCells[j];
              if (
                candidate === undefined ||
                candidate === null ||
                typeof candidate !== 'object' ||
                !candidate.walkable ||
                candidate.fog !== 'visible'
              ) {
                continue;
              }
              candX = candidate.x;
              candY = candidate.y;
            } catch {
              continue;
            }
          }
          if (!Number.isFinite(candX) || !Number.isFinite(candY)) {
            continue;
          }
          const candGx = Math.round(candX);
          const candGy = Math.round(candY);
          if (candGx === sconceGx && candGy === southY) {
            hasTarget = true;
            targetX = candX;
            targetY = candY;
            targetGx = candGx;
            targetGy = candGy;
            targetDir = 0;
            break;
          }
          if (targetDir > 1 && candGx === eastX && candGy === sconceGy) {
            hasTarget = true;
            targetX = candX;
            targetY = candY;
            targetGx = candGx;
            targetGy = candGy;
            targetDir = 1;
          } else if (targetDir > 2 && candGx === westX && candGy === sconceGy) {
            hasTarget = true;
            targetX = candX;
            targetY = candY;
            targetGx = candGx;
            targetGy = candGy;
            targetDir = 2;
          } else if (targetDir > 3 && candGx === sconceGx && candGy === northY) {
            hasTarget = true;
            targetX = candX;
            targetY = candY;
            targetGx = candGx;
            targetGy = candGy;
            targetDir = 3;
          }
        }

        if (!hasTarget) {
          continue;
        }

        const cx = originX + (targetX + 0.5) * tileSize;
        const cy = originY + (targetY + 0.5) * tileSize;
        if (
          !Number.isFinite(cx) ||
          !Number.isFinite(cy) ||
          !Number.isFinite(cx - reach) ||
          !Number.isFinite(cx + reach) ||
          !Number.isFinite(cy - reach) ||
          !Number.isFinite(cy + reach)
        ) {
          continue;
        }
        if (
          hasViewportBounds &&
          (cx + cullReachX <= 0 ||
            cx - cullReachX >= vpW ||
            cy + cullReachY <= 0 ||
            cy - cullReachY >= vpH)
        ) {
          continue;
        }
        if (
          hasCourtyardEmitterCoord(SCRATCH_COURTYARD_MOTE_XY, targetGx, targetGy) ||
          hasCourtyardEmitterCoord(SCRATCH_COURTYARD_OVERFLOW_FOCAL, targetGx, targetGy)
        ) {
          continue;
        }

        const seedFrac =
          (hashGridSeed(
            PHASE_SEED_COURTYARD_MOTE,
            PHASE_SEED_COURTYARD_MOTE_STR,
            targetGx,
            targetGy,
          ) %
            1000) /
          1000;
        const targetBuf =
          SCRATCH_COURTYARD_MOTE_XY.length < preAmbientFlatLen
            ? SCRATCH_COURTYARD_MOTE_XY
            : SCRATCH_COURTYARD_OVERFLOW_FOCAL;
        targetBuf.push(cx, cy, seedFrac, COURTYARD_MOTE_FOCAL_HALO_PEAK_ALPHA, targetGx, targetGy);
      }
    }

    // 2. Include the player's visible walkable tile if on-screen and not already collected.
    if (
      hasValidPlayer &&
      (SCRATCH_COURTYARD_MOTE_XY.length < preAmbientFlatLen ||
        SCRATCH_COURTYARD_OVERFLOW_FOCAL.length < maxOverflowFlatLen)
    ) {
      const alreadyIncluded =
        hasCourtyardEmitterCoord(SCRATCH_COURTYARD_MOTE_XY, pgx, pgy) ||
        hasCourtyardEmitterCoord(SCRATCH_COURTYARD_OVERFLOW_FOCAL, pgx, pgy);
      if (!alreadyIncluded) {
        for (let i = 0; i < effectiveLen; i += 1) {
          let cellX = Number.NaN;
          let cellY = Number.NaN;
          if (needsVisibleDedup) {
            cellX = SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN;
            cellY = SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN;
          } else {
            try {
              const cell = effectiveCells[i];
              if (
                cell === undefined ||
                cell === null ||
                typeof cell !== 'object' ||
                !cell.walkable ||
                cell.fog !== 'visible'
              ) {
                continue;
              }
              cellX = cell.x;
              cellY = cell.y;
            } catch {
              continue;
            }
          }
          if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
            continue;
          }
          if (Math.round(cellX) === pgx && Math.round(cellY) === pgy) {
            const pcx = originX + (cellX + 0.5) * tileSize;
            const pcy = originY + (cellY + 0.5) * tileSize;
            const onScreen =
              Number.isFinite(pcx) &&
              Number.isFinite(pcy) &&
              Number.isFinite(pcx - reach) &&
              Number.isFinite(pcx + reach) &&
              Number.isFinite(pcy - reach) &&
              Number.isFinite(pcy + reach) &&
              (!hasViewportBounds ||
                (pcx + cullReachX > 0 &&
                  pcx - cullReachX < vpW &&
                  pcy + cullReachY > 0 &&
                  pcy - cullReachY < vpH));
            if (onScreen) {
              const seedFrac =
                (hashGridSeed(PHASE_SEED_COURTYARD_MOTE, PHASE_SEED_COURTYARD_MOTE_STR, pgx, pgy) %
                  1000) /
                1000;
              const targetBuf =
                SCRATCH_COURTYARD_MOTE_XY.length < preAmbientFlatLen
                  ? SCRATCH_COURTYARD_MOTE_XY
                  : SCRATCH_COURTYARD_OVERFLOW_FOCAL;
              targetBuf.push(pcx, pcy, seedFrac, COURTYARD_MOTE_PLAYER_HALO_PEAK_ALPHA, pgx, pgy);
            }
            break;
          }
        }
      }
    }

    // 2b. Single-pass sparse deterministic even-parity courtyard plinth anchors aligned with
    //     floorThemes.ts: prioritize genuinely unlit plain-floor far-courtyard plinths strictly
    //     outside BOTH player warm light AND every visible lantern/sconce warm light pool into
    //     the reserved slots first, stashing near/lit plinths for post-focal backfill (Pass 2d).
    const hasWarmLightSource = hasValidPlayer || SCRATCH_COURTYARD_LIGHT_SOURCES.length > 0;
    const nearPlinthStashCap = maxFlatLen - SCRATCH_COURTYARD_MOTE_XY.length;
    for (
      let i = 0;
      i < effectiveLen && SCRATCH_COURTYARD_MOTE_XY.length < maxFlatLen;
      i += 1
    ) {
      let marker: RoomMarker = 'none';
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const cell = effectiveCells[i];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          (!needsVisibleDedup && (!cell.walkable || cell.fog !== 'visible')) ||
          cell.hasLantern === true
        ) {
          continue;
        }
        const safeMarker = readSafeEffectiveOverlayMarkerOrNull(cell);
        if (
          safeMarker === null ||
          safeMarker === 'sanctuary' ||
          safeMarker === 'relic' ||
          safeMarker === 'vault' ||
          safeMarker === 'entrance' ||
          safeMarker === 'boss' ||
          safeMarker === 'exit'
        ) {
          continue;
        }
        marker = safeMarker;
        cellX = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2] ?? Number.NaN) : cell.x;
        cellY = needsVisibleDedup ? (SCRATCH_COURTYARD_DEDUP_XY[i * 2 + 1] ?? Number.NaN) : cell.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const gx = Math.round(cellX);
      const gy = Math.round(cellY);
      if (!isCourtyardPlinthAnchor(gx, gy)) {
        continue;
      }
      const cx = originX + (cellX + 0.5) * tileSize;
      const cy = originY + (cellY + 0.5) * tileSize;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + cullReachX <= 0 ||
          cx - cullReachX >= vpW ||
          cy + cullReachY <= 0 ||
          cy - cullReachY >= vpH)
      ) {
        continue;
      }
      if (hasCourtyardEmitterCoord(SCRATCH_COURTYARD_MOTE_XY, gx, gy)) {
        continue;
      }
      const isFarUnlitPlinth =
        !hasWarmLightSource ||
        (marker === 'none' &&
          isOutsidePlayerLanternLight(gx, gy, hasValidPlayer, plx, ply) &&
          isOutsideCourtyardLanternLight(gx, gy));
      if (isFarUnlitPlinth) {
        const seedFrac =
          (hashGridSeed(PHASE_SEED_COURTYARD_MOTE, PHASE_SEED_COURTYARD_MOTE_STR, gx, gy) % 1000) /
          1000;
        SCRATCH_COURTYARD_MOTE_XY.push(
          cx,
          cy,
          seedFrac,
          COURTYARD_MOTE_AMBIENT_HALO_PEAK_ALPHA,
          gx,
          gy,
        );
      } else if (
        SCRATCH_COURTYARD_NEAR_PLINTHS.length < nearPlinthStashCap &&
        !hasCourtyardEmitterCoord(SCRATCH_COURTYARD_NEAR_PLINTHS, gx, gy)
      ) {
        const seedFrac =
          (hashGridSeed(PHASE_SEED_COURTYARD_MOTE, PHASE_SEED_COURTYARD_MOTE_STR, gx, gy) % 1000) /
          1000;
        SCRATCH_COURTYARD_NEAR_PLINTHS.push(
          cx,
          cy,
          seedFrac,
          COURTYARD_MOTE_AMBIENT_HALO_PEAK_ALPHA,
          gx,
          gy,
        );
      }
    }

    // 2c. Backfill stashed overflow focal/sconce/player emitters if < 2 far dark plinths existed,
    //     preserving 100% of compact-room 8-sconce / 8-landmark priority invariants.
    for (
      let k = 0;
      k < SCRATCH_COURTYARD_OVERFLOW_FOCAL.length && SCRATCH_COURTYARD_MOTE_XY.length < maxFlatLen;
      k += COURTYARD_MOTE_STRIDE
    ) {
      const ox = SCRATCH_COURTYARD_OVERFLOW_FOCAL[k];
      const oy = SCRATCH_COURTYARD_OVERFLOW_FOCAL[k + 1];
      const oSeed = SCRATCH_COURTYARD_OVERFLOW_FOCAL[k + 2];
      const oAlpha = SCRATCH_COURTYARD_OVERFLOW_FOCAL[k + 3];
      const ogx = SCRATCH_COURTYARD_OVERFLOW_FOCAL[k + 4];
      const ogy = SCRATCH_COURTYARD_OVERFLOW_FOCAL[k + 5];
      if (
        ox === undefined ||
        oy === undefined ||
        oSeed === undefined ||
        oAlpha === undefined ||
        ogx === undefined ||
        ogy === undefined
      ) {
        continue;
      }
      if (hasCourtyardEmitterCoord(SCRATCH_COURTYARD_MOTE_XY, ogx, ogy)) {
        continue;
      }
      SCRATCH_COURTYARD_MOTE_XY.push(ox, oy, oSeed, oAlpha, ogx, ogy);
    }

    // 2d. Backfill stashed near/lit sparse courtyard plinths up to 8 slots if still unsaturated.
    for (
      let k = 0;
      k < SCRATCH_COURTYARD_NEAR_PLINTHS.length && SCRATCH_COURTYARD_MOTE_XY.length < maxFlatLen;
      k += COURTYARD_MOTE_STRIDE
    ) {
      const nx = SCRATCH_COURTYARD_NEAR_PLINTHS[k];
      const ny = SCRATCH_COURTYARD_NEAR_PLINTHS[k + 1];
      const nSeed = SCRATCH_COURTYARD_NEAR_PLINTHS[k + 2];
      const nAlpha = SCRATCH_COURTYARD_NEAR_PLINTHS[k + 3];
      const ngx = SCRATCH_COURTYARD_NEAR_PLINTHS[k + 4];
      const ngy = SCRATCH_COURTYARD_NEAR_PLINTHS[k + 5];
      if (
        nx === undefined ||
        ny === undefined ||
        nSeed === undefined ||
        nAlpha === undefined ||
        ngx === undefined ||
        ngy === undefined
      ) {
        continue;
      }
      if (hasCourtyardEmitterCoord(SCRATCH_COURTYARD_MOTE_XY, ngx, ngy)) {
        continue;
      }
      SCRATCH_COURTYARD_MOTE_XY.push(nx, ny, nSeed, nAlpha, ngx, ngy);
    }

    const emitterLen = SCRATCH_COURTYARD_MOTE_XY.length;
    if (emitterLen === 0) {
      return;
    }

    // 3. Precompute all visible drawable motes (<= 8 * 3 = 24) into flat scratch storage,
    //    skipping strictly off-screen motes from off-screen apron tiles before pushing and tracking
    //    active emitters so empty/off-screen frames exit before ctx.save()/ctx.clip() ([WORLD-AUD-23.3]).
    const timeCycle = safeT / COURTYARD_MOTE_PERIOD_SEC;
    const halfTile = tileSize * 0.5;
    let activeEmitterCount = 0;
    for (let idx = 0; idx < emitterLen; idx += COURTYARD_MOTE_STRIDE) {
      const cx = SCRATCH_COURTYARD_MOTE_XY[idx];
      const cy = SCRATCH_COURTYARD_MOTE_XY[idx + 1];
      const seedFrac = SCRATCH_COURTYARD_MOTE_XY[idx + 2];
      const peakHaloAlpha = SCRATCH_COURTYARD_MOTE_XY[idx + 3];
      if (
        cx === undefined ||
        cy === undefined ||
        seedFrac === undefined ||
        peakHaloAlpha === undefined
      ) {
        continue;
      }

      const emitterTileOffscreen =
        hasViewportBounds &&
        (cx + halfTile <= 0 ||
          cx - halfTile >= vpW ||
          cy + halfTile <= 0 ||
          cy - halfTile >= vpH);
      const xJitter = (seedFrac - 0.5) * 0.24;
      const yJitter = (seedFrac - 0.5) * 0.16;
      let emittedForEmitter = false;

      for (let m = 0; m < COURTYARD_MOTE_COUNT_PER_EMITTER; m += 1) {
        const phaseOff = COURTYARD_MOTE_PHASE_OFFSETS[m];
        const baseXFrac = COURTYARD_MOTE_BASE_X_FRAC[m];
        const swayAmp = COURTYARD_MOTE_SWAY_AMP_FRAC[m];
        const swayFreq = COURTYARD_MOTE_SWAY_FREQ[m];
        const riseStartY = COURTYARD_MOTE_RISE_START_Y[m];
        const riseSpanY = COURTYARD_MOTE_RISE_SPAN_Y[m];
        if (
          phaseOff === undefined ||
          baseXFrac === undefined ||
          swayAmp === undefined ||
          swayFreq === undefined ||
          riseStartY === undefined ||
          riseSpanY === undefined
        ) {
          continue;
        }

        const rawPhase = timeCycle + seedFrac + phaseOff;
        const p = Number.isFinite(rawPhase) ? rawPhase - Math.floor(rawPhase) : 0;
        const sinEnv = Math.sin(p * Math.PI);
        if (sinEnv <= 0.001) {
          continue;
        }
        const env = Math.pow(sinEnv, 1.3);
        const haloAlpha = peakHaloAlpha * env;
        if (haloAlpha < 0.004) {
          continue;
        }
        const coreAlpha = haloAlpha * COURTYARD_MOTE_CORE_ALPHA_SCALE;

        const swayAngle = (p * swayFreq + seedFrac * 1.7 + m * 0.61) * Math.PI * 2;
        const dx = (baseXFrac + xJitter + Math.sin(swayAngle) * swayAmp) * maxDrift;
        const dy = (riseStartY - p * riseSpanY + yJitter) * maxDrift;
        const mx = cx + dx;
        const my = cy + dy;
        if (!Number.isFinite(mx) || !Number.isFinite(my)) {
          continue;
        }
        if (
          emitterTileOffscreen &&
          (mx + haloR <= 0 || mx - haloR >= vpW || my + haloR <= 0 || my - haloR >= vpH)
        ) {
          continue;
        }

        emittedForEmitter = true;
        SCRATCH_COURTYARD_MOTE_DRAWS.push(mx, my, haloAlpha, coreAlpha);
      }

      if (emittedForEmitter) {
        activeEmitterCount += 1;
      } else {
        SCRATCH_COURTYARD_MOTE_XY[idx + 3] = 0;
      }
    }

    const drawLen = SCRATCH_COURTYARD_MOTE_DRAWS.length;
    if (drawLen === 0 || activeEmitterCount === 0) {
      return;
    }

    // 4. Filter visible walkable clip tiles against viewport [0, vpW] x [0, vpH] and active
    //    emitter envelopes [cx - reach, cx + reach] x [cy - reach, cy + reach], then sort
    //    and horizontally run-merge to emit minimal deduplicated ctx.rect segments.
    const canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
    if (canClip) {
      let unionMinX = Number.POSITIVE_INFINITY;
      let unionMaxX = Number.NEGATIVE_INFINITY;
      let unionMinY = Number.POSITIVE_INFINITY;
      let unionMaxY = Number.NEGATIVE_INFINITY;
      for (let k = 0; k < emitterLen; k += COURTYARD_MOTE_STRIDE) {
        const ecx = SCRATCH_COURTYARD_MOTE_XY[k];
        const ecy = SCRATCH_COURTYARD_MOTE_XY[k + 1];
        const ePeak = SCRATCH_COURTYARD_MOTE_XY[k + 3];
        if (ecx === undefined || ecy === undefined || ePeak === undefined || ePeak <= 0) {
          continue;
        }
        const ex0 = ecx - reach;
        const ex1 = ecx + reach;
        const ey0 = ecy - reach;
        const ey1 = ecy + reach;
        if (ex0 < unionMinX) unionMinX = ex0;
        if (ex1 > unionMaxX) unionMaxX = ex1;
        if (ey0 < unionMinY) unionMinY = ey0;
        if (ey1 > unionMaxY) unionMaxY = ey1;
      }

      const singleEmitter = activeEmitterCount === 1;
      for (let j = 0; j < effectiveLen; j += 1) {
        let cellX = Number.NaN;
        let cellY = Number.NaN;
        if (needsVisibleDedup) {
          cellX = SCRATCH_COURTYARD_DEDUP_XY[j * 2] ?? Number.NaN;
          cellY = SCRATCH_COURTYARD_DEDUP_XY[j * 2 + 1] ?? Number.NaN;
        } else {
          try {
            const cell = effectiveCells[j];
            if (
              cell === undefined ||
              cell === null ||
              typeof cell !== 'object' ||
              !cell.walkable ||
              cell.fog !== 'visible'
            ) {
              continue;
            }
            cellX = cell.x;
            cellY = cell.y;
          } catch {
            continue;
          }
        }
        if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (
          !Number.isFinite(rx) ||
          !Number.isFinite(ry) ||
          !Number.isFinite(rxEnd) ||
          !Number.isFinite(ryEnd)
        ) {
          continue;
        }
        if (hasViewportBounds && (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH)) {
          continue;
        }
        if (rxEnd <= unionMinX || rx >= unionMaxX || ryEnd <= unionMinY || ry >= unionMaxY) {
          continue;
        }
        let hitsEmitter = singleEmitter;
        if (!hitsEmitter) {
          for (let k = 0; k < emitterLen; k += COURTYARD_MOTE_STRIDE) {
            const ecx = SCRATCH_COURTYARD_MOTE_XY[k];
            const ecy = SCRATCH_COURTYARD_MOTE_XY[k + 1];
            const ePeak = SCRATCH_COURTYARD_MOTE_XY[k + 3];
            if (ecx === undefined || ecy === undefined || ePeak === undefined || ePeak <= 0) {
              continue;
            }
            if (
              rxEnd > ecx - reach &&
              rx < ecx + reach &&
              ryEnd > ecy - reach &&
              ry < ecy + reach
            ) {
              hitsEmitter = true;
              break;
            }
          }
        }
        if (!hitsEmitter) {
          continue;
        }
        SCRATCH_COURTYARD_MOTE_CLIP_CELLS.push(cellY, cellX, rx, ry);
      }

      if (SCRATCH_COURTYARD_MOTE_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_COURTYARD_MOTE_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const clipRectCount = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_COURTYARD_MOTE_CLIP_CELLS,
          tileSize,
        );
        if (clipRectCount === 0) {
          return;
        }
        ctx.clip();
      }

      // Pass A: all outer warm golden-amber lantern-mote halos (single fillStyle write).
      ctx.fillStyle = lanternCorePrimary;
      for (let d = 0; d < drawLen; d += COURTYARD_MOTE_DRAW_STRIDE) {
        const mx = SCRATCH_COURTYARD_MOTE_DRAWS[d];
        const my = SCRATCH_COURTYARD_MOTE_DRAWS[d + 1];
        const haloAlpha = SCRATCH_COURTYARD_MOTE_DRAWS[d + 2];
        if (mx === undefined || my === undefined || haloAlpha === undefined) {
          continue;
        }
        writeSafeGlobalAlpha(ctx, baseAlpha * haloAlpha);
        ctx.beginPath();
        ctx.arc(mx, my, haloR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Pass B: all crisp bright inner micro-ember cores (<= 1 fillStyle write).
      let hasCoreStyle = false;
      for (let d = 0; d < drawLen; d += COURTYARD_MOTE_DRAW_STRIDE) {
        const mx = SCRATCH_COURTYARD_MOTE_DRAWS[d];
        const my = SCRATCH_COURTYARD_MOTE_DRAWS[d + 1];
        const coreAlpha = SCRATCH_COURTYARD_MOTE_DRAWS[d + 3];
        if (
          mx === undefined ||
          my === undefined ||
          coreAlpha === undefined ||
          coreAlpha < 0.004
        ) {
          continue;
        }
        if (!hasCoreStyle) {
          ctx.fillStyle = lanternCoreBright;
          hasCoreStyle = true;
        }
        writeSafeGlobalAlpha(ctx, baseAlpha * coreAlpha);
        ctx.beginPath();
        ctx.arc(mx, my, moteR, 0, Math.PI * 2);
        ctx.fill();
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
  } finally {
    SCRATCH_COURTYARD_MOTE_XY.length = 0;
    SCRATCH_COURTYARD_OVERFLOW_FOCAL.length = 0;
    SCRATCH_COURTYARD_NEAR_PLINTHS.length = 0;
    SCRATCH_COURTYARD_LIGHT_SOURCES.length = 0;
    SCRATCH_COURTYARD_MOTE_DRAWS.length = 0;
    SCRATCH_COURTYARD_MOTE_CLIP_CELLS.length = 0;
    if (!fromViewport) {
      SCRATCH_COURTYARD_DEDUP_CELLS.length = 0;
      SCRATCH_COURTYARD_DEDUP_XY.length = 0;
      SCRATCH_COURTYARD_DEDUP_LANTERNS.length = 0;
    }
  }
}

function drawLightPoolsForClip(
  ctx: CanvasRenderingContext2D,
  cells: readonly DungeonRenderCell[],
  activeLanternCells: readonly DungeonRenderCell[],
  visiblePatrolLanterns: readonly ResolvedPatrolLantern[],
  litSteleBraziers: readonly ResolvedSteleBrazier[],
  originX: number,
  originY: number,
  tileSize: number,
  t: number,
  showPlayerLight: boolean,
  playerCx: number,
  playerCy: number,
  intensityScale: number,
): void {
  if (cells.length === 0) return;
  const safeT = normalizeTime(t);
  const prevCompositeOp = ctx.globalCompositeOperation;
  ctx.save();
  try {
    if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
      ctx.beginPath();
      let hasRun = false;
      let runY = 0;
      let runStartX = 0;
      let runEndX = 0;
      for (let i = 0; i < cells.length; i += 1) {
        const cell = cells[i];
        if (
          cell === undefined ||
          cell === null ||
          typeof cell !== 'object' ||
          !Number.isFinite(cell.x) ||
          !Number.isFinite(cell.y)
        ) {
          continue;
        }
        const cx = cell.x;
        const cy = cell.y;
        const cellRx = originX + cx * tileSize;
        const cellRy = originY + cy * tileSize;
        if (!Number.isFinite(cellRx) || !Number.isFinite(cellRy)) {
          continue;
        }
        if (hasRun && cy === runY && cx === runEndX) {
          runEndX = cx + 1;
        } else {
          if (hasRun) {
            const rx = originX + runStartX * tileSize;
            const ry = originY + runY * tileSize;
            const rw = (runEndX - runStartX) * tileSize;
            if (Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rw)) {
              ctx.rect(rx, ry, rw, tileSize);
            }
          }
          hasRun = true;
          runY = cy;
          runStartX = cx;
          runEndX = cx + 1;
        }
      }
      if (hasRun) {
        const rx = originX + runStartX * tileSize;
        const ry = originY + runY * tileSize;
        const rw = (runEndX - runStartX) * tileSize;
        if (Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rw)) {
          ctx.rect(rx, ry, rw, tileSize);
        }
      }
      ctx.clip();
    }
    ctx.globalCompositeOperation = 'lighter';
    const isWalkableClipPass = intensityScale >= 0.99;

    for (let i = 0; i < activeLanternCells.length; i += 1) {
      const lanternCell = activeLanternCells[i];
      if (lanternCell === undefined || lanternCell === null) continue;
      const tx = originX + lanternCell.x * tileSize;
      const ty = originY + lanternCell.y * tileSize;
      if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
      const anchor = getLanternAnchor(
        lanternCell.walkable,
        tx,
        ty,
        tileSize,
        hasKnownRoomMarkerStyle(lanternCell.marker),
      );
      const phase = getVisualPhase('lantern', lanternCell.x, lanternCell.y);
      const breath = Math.sin(safeT * 2.4 + phase);
      const radius = tileSize * TILE_METRICS.lanternRadiusTiles * (0.96 + 0.04 * breath);
      const isWallSconce = !lanternCell.walkable;
      const poolCy =
        isWallSconce && isWalkableClipPass ? anchor.y + tileSize * 0.24 : anchor.y;
      const basePeakAlpha = isWallSconce ? 0.182 : 0.165;
      const peakAlpha = (basePeakAlpha + 0.024 * breath) * intensityScale;
      drawLanternLightPool(ctx, anchor.x, poolCy, radius, peakAlpha);
    }

    for (let i = 0; i < visiblePatrolLanterns.length; i += 1) {
      const lantern = visiblePatrolLanterns[i];
      if (lantern === undefined) {
        continue;
      }
      const lcx = originX + lantern.renderX * tileSize;
      const lcy = originY + lantern.renderY * tileSize;
      if (!Number.isFinite(lcx) || !Number.isFinite(lcy)) continue;
      const breath = Math.sin(safeT * 2.4 + lantern.phaseIndex * 1.9);
      const radius = tileSize * (lantern.lightRadius * 0.72) * (0.96 + 0.04 * breath);
      const peakAlpha = (0.155 + 0.024 * breath) * intensityScale;
      drawLanternLightPool(ctx, lcx, lcy, radius, peakAlpha);
    }

    for (let i = 0; i < litSteleBraziers.length; i += 1) {
      const brazier = litSteleBraziers[i];
      if (brazier === undefined) {
        continue;
      }
      const bcx = originX + (brazier.x + 0.5) * tileSize;
      const bcy = originY + (brazier.y + 0.5) * tileSize;
      if (!Number.isFinite(bcx) || !Number.isFinite(bcy)) continue;
      const breath = Math.sin(safeT * 2.4 + brazier.phaseIndex * 1.73);
      const radius = tileSize * (brazier.lightRadius * 0.72) * (0.96 + 0.04 * breath);
      const peakAlpha = (0.175 + 0.024 * breath) * intensityScale;
      drawLanternLightPool(ctx, bcx, bcy, radius, peakAlpha);
    }

    if (showPlayerLight && Number.isFinite(playerCx) && Number.isFinite(playerCy)) {
      const playerBreath = Math.sin(safeT * 2.4);
      const playerLightR =
        tileSize * (TILE_METRICS.lanternRadiusTiles * 1.04) * (0.96 + 0.04 * playerBreath);
      if (Number.isFinite(playerLightR)) {
        const playerPeakAlpha = (0.185 + 0.024 * playerBreath) * intensityScale;
        drawLanternLightPool(ctx, playerCx, playerCy, playerLightR, playerPeakAlpha);
      }
    }
  } finally {
    ctx.globalCompositeOperation =
      typeof prevCompositeOp === 'string' ? prevCompositeOp : 'source-over';
    ctx.restore();
  }
}

/**
 * Mirrors 5F Bell Gallery shared-vertex `'major'` acoustic dial parity (`resolveBellVertexTier`)
 * across both room flagstones and corridors (~69.75% deterministic coverage, zero heap allocations).
 */
function isBellNodalAmbientAnchor(gx: number, gy: number): boolean {
  if (
    !Number.isSafeInteger(gx) ||
    !Number.isSafeInteger(gy) ||
    !Number.isSafeInteger(gx + 1) ||
    !Number.isSafeInteger(gy + 1) ||
    !Number.isSafeInteger(gx + gy)
  ) {
    return false;
  }
  const parity = (gx + gy) & 1;
  const vxA = parity === 0 ? gx : gx + 1;
  const vyA = gy;
  const vxB = parity === 0 ? gx + 1 : gx;
  const vyB = gy + 1;
  return resolveBellVertexTier(vxA, vyA) === 'major' || resolveBellVertexTier(vxB, vyB) === 'major';
}

/**
 * Fail-closed effective marker resolver for 5F Pass 2a-bell acoustic nodal pulse:
 * preserves `'boss'` exclusion across both `marker` and `framingMarker`, promotes scrubbed
 * framed special rooms (`vault`/`sanctuary`/`relic`), and rejects unknown prototype keys.
 */
function resolveBellNodalOverlayMarker(marker: unknown, framingMarker: unknown): RoomMarker {
  if (marker === 'boss' || framingMarker === 'boss') {
    return 'boss';
  }
  if (hasKnownRoomMarkerStyle(marker)) {
    return marker;
  }
  if (isFramedSpecialRoomMarker(framingMarker)) {
    return framingMarker;
  }
  return 'none';
}

/**
 * Zero-allocation integer coordinate deduplication check over a flat stride-6 5F acoustic
 * nodal pulse emitter buffer (`[gx, gy, cellX, cellY, tier, hasBakedStaticSeal]`).
 */
function hasBellNodalCoord(scratch: readonly number[], gx: number, gy: number): boolean {
  for (let k = 0; k < scratch.length; k += BELL_NODAL_EMITTER_STRIDE) {
    if (scratch[k] === gx && scratch[k + 1] === gy) {
      return true;
    }
  }
  return false;
}

/**
 * Renders 5F「幽鸣钟廊」Pass 2a-bell floor-hugging deep amethyst acoustic nodal pools (`#29004D`)
 * and chime-violet octagonal bezels / nodal tuning filigree (`#330060`) clipped strictly to
 * bbox-filtered, horizontally run-merged visible walkable tiles.
 *
 * Uses pure chamfered polygon & segment paths (0 `arc()` calls, 0 `lighter` ops, 0 `withAlpha()`
 * churn, <= 1 `fillStyle` write + <= 1 `strokeStyle` write, zero per-frame heap allocations).
 * Public entry point performs strict unconditional last-wins deduplication on both
 * `visibleWalkableCells` and `activeLanternCells`.
 */
export function drawBellGalleryNodalResonanceOverlay(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  timeSec: number,
  playerTileX?: number,
  playerTileY?: number,
  viewportWidth?: number,
  viewportHeight?: number,
  activeLanternCells?: readonly DungeonRenderCell[],
): void {
  drawBellGalleryNodalResonanceOverlayInternal(
    ctx,
    visibleWalkableCells,
    originX,
    originY,
    tileSize,
    theme,
    timeSec,
    playerTileX,
    playerTileY,
    viewportWidth,
    viewportHeight,
    activeLanternCells,
    true,
  );
}

function drawBellGalleryNodalResonanceOverlayInternal(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: readonly DungeonRenderCell[],
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  timeSec: number,
  playerTileX: number | undefined,
  playerTileY: number | undefined,
  viewportWidth: number | undefined,
  viewportHeight: number | undefined,
  activeLanternCells: readonly DungeonRenderCell[] | undefined,
  deduplicate: boolean,
): void {
  let hasRequiredCtx = false;
  try {
    hasRequiredCtx = hasBasicCanvasCtx(ctx) && typeof ctx.closePath === 'function';
  } catch {
    return;
  }
  if (!hasRequiredCtx || theme === null || theme === undefined || typeof theme !== 'object') {
    return;
  }
  let themeFloor: unknown;
  try {
    themeFloor = theme.floor;
  } catch {
    return;
  }
  if (
    themeFloor !== 5 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(tileSize) ||
    tileSize < 12 ||
    !Number.isFinite(tileSize * 100)
  ) {
    return;
  }

  const visibleLen = readSafeCellListLength(visibleWalkableCells);
  if (visibleLen === 0) {
    return;
  }
  const activeLanternLen = readSafeCellListLength(activeLanternCells);

  if (
    viewportWidth !== undefined &&
    (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth) || viewportWidth <= 0)
  ) {
    return;
  }
  if (
    viewportHeight !== undefined &&
    (typeof viewportHeight !== 'number' || !Number.isFinite(viewportHeight) || viewportHeight <= 0)
  ) {
    return;
  }
  const hasViewportBounds = viewportWidth !== undefined && viewportHeight !== undefined;
  const vpW = hasViewportBounds ? viewportWidth : 0;
  const vpH = hasViewportBounds ? viewportHeight : 0;

  const halfTile = tileSize * 0.5;
  const halfExtentA = tileSize * 0.38;
  const chamferA = halfExtentA * 0.32;
  const halfExtentB = tileSize * 0.43;
  const chamferB = halfExtentB * 0.3;
  const scaledLineWidth = (1.35 * tileSize) / TILE_METRICS.size;
  const lineWidth = Number.isFinite(scaledLineWidth)
    ? Math.max(0.7, scaledLineWidth)
    : Number.POSITIVE_INFINITY;
  const drawFiligreeDetails = tileSize >= 24;
  const notchOut = tileSize * 0.455;
  const diamondR = tileSize * 0.21;
  const tickIn = tileSize * 0.27;
  const tickOut = tileSize * 0.35;
  const reach = drawFiligreeDetails ? notchOut + lineWidth * 0.5 : halfExtentB + lineWidth * 0.5;
  if (
    !Number.isFinite(halfTile) ||
    halfTile <= 0 ||
    !Number.isFinite(halfExtentA) ||
    halfExtentA <= 0 ||
    !Number.isFinite(chamferA) ||
    chamferA <= 0 ||
    !Number.isFinite(halfExtentB) ||
    halfExtentB <= 0 ||
    !Number.isFinite(chamferB) ||
    chamferB <= 0 ||
    !Number.isFinite(lineWidth) ||
    lineWidth <= 0 ||
    !Number.isFinite(notchOut) ||
    !Number.isFinite(diamondR) ||
    !Number.isFinite(tickIn) ||
    !Number.isFinite(tickOut) ||
    !Number.isFinite(reach) ||
    reach <= 0
  ) {
    return;
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const safeT = normalizeTime(timeSec);
  const validPlayerX = typeof playerTileX === 'number' && Number.isFinite(playerTileX);
  const validPlayerY = typeof playerTileY === 'number' && Number.isFinite(playerTileY);
  const hasValidPlayer = validPlayerX && validPlayerY;
  const safePlayerX = validPlayerX ? playerTileX : 0;
  const safePlayerY = validPlayerY ? playerTileY : 0;
  const pgx = hasValidPlayer ? Math.round(safePlayerX) + 0 : 0;
  const pgy = hasValidPlayer ? Math.round(safePlayerY) + 0 : 0;

  SCRATCH_BELL_NODAL_CELLS.length = 0;
  if (deduplicate) {
    SCRATCH_BELL_NODAL_DEDUP_INDEX.clear();
  }
  SCRATCH_BELL_NODAL_EMITTERS.length = 0;
  SCRATCH_BELL_NODAL_OVERFLOW.length = 0;
  SCRATCH_BELL_NODAL_DRAWS.length = 0;
  SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0;

  const maxFlatLen = MAX_BELL_NODAL_EMITTERS * BELL_NODAL_EMITTER_STRIDE;
  const preAmbientFlatLen = MAX_BELL_NODAL_PRE_AMBIENT * BELL_NODAL_EMITTER_STRIDE;
  const maxOverflowFlatLen =
    (MAX_BELL_NODAL_EMITTERS - MAX_BELL_NODAL_PRE_AMBIENT) * BELL_NODAL_EMITTER_STRIDE;

  try {
    // 0. Single-read snapshot of visibleWalkableCells into flat stride-7 SCRATCH_BELL_NODAL_CELLS
    //    ([gx, gy, cellX, cellY, flags, effCode, hasBakedStaticSeal]). When deduplicate === true
    //    (public export or non-grid viewport view), unconditionally overwrites existing (gx, gy) slot
    //    last-wins even if later entry is hidden/explored/wall/boss/throwing (0 Map.set calls when deduplicate === false).
    for (let i = 0; i < visibleLen; i += 1) {
      let cell: DungeonRenderCell | undefined;
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const raw = visibleWalkableCells[i];
        if (raw === undefined || raw === null || typeof raw !== 'object') {
          continue;
        }
        cell = raw;
        cellX = raw.x;
        cellY = raw.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const normX = cellX + 0;
      const normY = cellY + 0;
      const gx = Math.round(normX) + 0;
      const gy = Math.round(normY) + 0;
      if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
        continue;
      }

      let flags = 0;
      let effCode = BELL_NODAL_EFF_NONE;
      let hasBakedStaticSeal = 0;
      try {
        if (cell.walkable === true && cell.fog === 'visible') {
          flags = BELL_NODAL_FLAG_VISIBLE_WALKABLE;
          if (cell.hasLantern === true) {
            flags |= BELL_NODAL_FLAG_LANTERN;
          }
          const rawMarker: unknown = cell.marker;
          const rawFramingMarker: unknown =
            rawMarker === 'boss' ? undefined : readSafeCellFramingMarker(cell);
          const effMarker = resolveBellNodalOverlayMarker(rawMarker, rawFramingMarker);
          if (effMarker === 'boss') {
            effCode = BELL_NODAL_EFF_BOSS;
          } else if (
            effMarker === 'vault' ||
            effMarker === 'sanctuary' ||
            effMarker === 'relic' ||
            effMarker === 'entrance'
          ) {
            effCode = BELL_NODAL_EFF_FOCAL;
          } else if (effMarker !== 'none') {
            effCode = BELL_NODAL_EFF_OTHER_MARKER;
          }
          if (
            hasKnownRoomMarkerStyle(rawMarker) &&
            rawMarker !== 'exit' &&
            rawMarker !== 'boss'
          ) {
            hasBakedStaticSeal = 1;
          }
        }
      } catch {
        flags = 0;
        effCode = BELL_NODAL_EFF_NONE;
        hasBakedStaticSeal = 0;
      }

      if (deduplicate) {
        const coordKey = packCellCoord(gx, gy);
        const existingIdx = SCRATCH_BELL_NODAL_DEDUP_INDEX.get(coordKey);
        if (existingIdx !== undefined) {
          SCRATCH_BELL_NODAL_CELLS[existingIdx] = gx;
          SCRATCH_BELL_NODAL_CELLS[existingIdx + 1] = gy;
          SCRATCH_BELL_NODAL_CELLS[existingIdx + 2] = normX;
          SCRATCH_BELL_NODAL_CELLS[existingIdx + 3] = normY;
          SCRATCH_BELL_NODAL_CELLS[existingIdx + 4] = flags;
          SCRATCH_BELL_NODAL_CELLS[existingIdx + 5] = effCode;
          SCRATCH_BELL_NODAL_CELLS[existingIdx + 6] = hasBakedStaticSeal;
        } else {
          const slotIdx = SCRATCH_BELL_NODAL_CELLS.length;
          SCRATCH_BELL_NODAL_DEDUP_INDEX.set(coordKey, slotIdx);
          SCRATCH_BELL_NODAL_CELLS.push(gx, gy, normX, normY, flags, effCode, hasBakedStaticSeal);
        }
      } else if (flags !== 0) {
        SCRATCH_BELL_NODAL_CELLS.push(gx, gy, normX, normY, flags, effCode, hasBakedStaticSeal);
      }
    }

    if (deduplicate) {
      SCRATCH_BELL_NODAL_DEDUP_INDEX.clear();
    }

    const cellsLen = SCRATCH_BELL_NODAL_CELLS.length;
    if (cellsLen === 0) {
      return;
    }

    // 1. Tier 0 (focal): visible walkable non-boss floor lanterns & calm gallery landmarks
    //    (`vault`, `sanctuary`, `relic`, `entrance`, incl. scrubbed `framingMarker`).
    for (let i = 0; i < cellsLen; i += BELL_NODAL_CELL_STRIDE) {
      if (
        SCRATCH_BELL_NODAL_EMITTERS.length >= preAmbientFlatLen &&
        SCRATCH_BELL_NODAL_OVERFLOW.length >= maxOverflowFlatLen
      ) {
        break;
      }
      const gx = SCRATCH_BELL_NODAL_CELLS[i];
      const gy = SCRATCH_BELL_NODAL_CELLS[i + 1];
      const cxCoord = SCRATCH_BELL_NODAL_CELLS[i + 2];
      const cyCoord = SCRATCH_BELL_NODAL_CELLS[i + 3];
      const flags = SCRATCH_BELL_NODAL_CELLS[i + 4];
      const effCode = SCRATCH_BELL_NODAL_CELLS[i + 5];
      const hasBakedStaticSeal = SCRATCH_BELL_NODAL_CELLS[i + 6];
      if (
        gx === undefined ||
        gy === undefined ||
        cxCoord === undefined ||
        cyCoord === undefined ||
        flags === undefined ||
        effCode === undefined ||
        hasBakedStaticSeal === undefined ||
        (flags & BELL_NODAL_FLAG_VISIBLE_WALKABLE) === 0 ||
        effCode === BELL_NODAL_EFF_BOSS
      ) {
        continue;
      }
      if ((flags & BELL_NODAL_FLAG_LANTERN) === 0 && effCode !== BELL_NODAL_EFF_FOCAL) {
        continue;
      }
      const tx = originX + cxCoord * tileSize;
      const ty = originY + cyCoord * tileSize;
      if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
        continue;
      }
      const cx = tx + halfTile;
      const cy = ty + halfTile;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
      ) {
        continue;
      }
      if (
        hasBellNodalCoord(SCRATCH_BELL_NODAL_EMITTERS, gx, gy) ||
        hasBellNodalCoord(SCRATCH_BELL_NODAL_OVERFLOW, gx, gy)
      ) {
        continue;
      }
      const targetBuf =
        SCRATCH_BELL_NODAL_EMITTERS.length < preAmbientFlatLen
          ? SCRATCH_BELL_NODAL_EMITTERS
          : SCRATCH_BELL_NODAL_OVERFLOW;
      targetBuf.push(gx, gy, cxCoord, cyCoord, 0, hasBakedStaticSeal);
    }

    // 2. Tier 0 (focal): visible wall-mounted sconces projected onto first adjacent visible
    //    walkable non-boss tile in South > East > West > North order (last-wins deduped on
    //    public export / non-grid viewport so [visible sconce, hidden/boss sconce] emits 0 ops).
    if (
      activeLanternCells !== undefined &&
      activeLanternLen > 0 &&
      (SCRATCH_BELL_NODAL_EMITTERS.length < preAmbientFlatLen ||
        SCRATCH_BELL_NODAL_OVERFLOW.length < maxOverflowFlatLen)
    ) {
      const roughSconceMargin = reach + tileSize * 2.1;
      const hasRoughSconceCull =
        hasViewportBounds && Number.isFinite(roughSconceMargin) && roughSconceMargin > 0;

      if (deduplicate) {
        SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0;
        SCRATCH_BELL_NODAL_DEDUP_INDEX.clear();
        for (let i = 0; i < activeLanternLen; i += 1) {
          let sconce: DungeonRenderCell | undefined;
          let sx = Number.NaN;
          let sy = Number.NaN;
          try {
            const raw = activeLanternCells[i];
            if (raw === undefined || raw === null || typeof raw !== 'object') {
              continue;
            }
            sconce = raw;
            sx = raw.x;
            sy = raw.y;
          } catch {
            continue;
          }
          if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
            continue;
          }
          const sconceGx = Math.round(sx) + 0;
          const sconceGy = Math.round(sy) + 0;
          if (!Number.isSafeInteger(sconceGx) || !Number.isSafeInteger(sconceGy)) {
            continue;
          }
          let isValidWallSconce = 0;
          try {
            if (
              sconce.walkable === false &&
              sconce.hasLantern === true &&
              sconce.fog === 'visible' &&
              sconce.marker !== 'boss' &&
              readSafeCellFramingMarker(sconce) !== 'boss'
            ) {
              isValidWallSconce = 1;
            }
          } catch {
            isValidWallSconce = 0;
          }
          const sconceKey = packCellCoord(sconceGx, sconceGy);
          const existingSlot = SCRATCH_BELL_NODAL_DEDUP_INDEX.get(sconceKey);
          if (existingSlot !== undefined) {
            SCRATCH_BELL_NODAL_CLIP_CELLS[existingSlot] = sconceGx;
            SCRATCH_BELL_NODAL_CLIP_CELLS[existingSlot + 1] = sconceGy;
            SCRATCH_BELL_NODAL_CLIP_CELLS[existingSlot + 2] = isValidWallSconce;
          } else {
            const slotIdx = SCRATCH_BELL_NODAL_CLIP_CELLS.length;
            SCRATCH_BELL_NODAL_DEDUP_INDEX.set(sconceKey, slotIdx);
            SCRATCH_BELL_NODAL_CLIP_CELLS.push(sconceGx, sconceGy, isValidWallSconce);
          }
        }
        SCRATCH_BELL_NODAL_DEDUP_INDEX.clear();
      }

      const sconceLoopLimit = deduplicate ? SCRATCH_BELL_NODAL_CLIP_CELLS.length : activeLanternLen;
      const sconceStep = deduplicate ? BELL_NODAL_SCONCE_STRIDE : 1;

      for (let i = 0; i < sconceLoopLimit; i += sconceStep) {
        if (
          SCRATCH_BELL_NODAL_EMITTERS.length >= preAmbientFlatLen &&
          SCRATCH_BELL_NODAL_OVERFLOW.length >= maxOverflowFlatLen
        ) {
          break;
        }
        let sconceGx = 0;
        let sconceGy = 0;
        if (deduplicate) {
          const validFlag = SCRATCH_BELL_NODAL_CLIP_CELLS[i + 2];
          const gxVal = SCRATCH_BELL_NODAL_CLIP_CELLS[i];
          const gyVal = SCRATCH_BELL_NODAL_CLIP_CELLS[i + 1];
          if (validFlag !== 1 || gxVal === undefined || gyVal === undefined) {
            continue;
          }
          sconceGx = gxVal;
          sconceGy = gyVal;
        } else {
          let sx = Number.NaN;
          let sy = Number.NaN;
          try {
            const sconce = activeLanternCells[i];
            if (
              sconce === undefined ||
              sconce === null ||
              typeof sconce !== 'object' ||
              sconce.walkable !== false ||
              sconce.hasLantern !== true ||
              sconce.fog !== 'visible' ||
              sconce.marker === 'boss' ||
              readSafeCellFramingMarker(sconce) === 'boss'
            ) {
              continue;
            }
            sx = sconce.x;
            sy = sconce.y;
          } catch {
            continue;
          }
          if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
            continue;
          }
          sconceGx = Math.round(sx) + 0;
          sconceGy = Math.round(sy) + 0;
        }

        if (
          !Number.isSafeInteger(sconceGx) ||
          !Number.isSafeInteger(sconceGy) ||
          !Number.isSafeInteger(sconceGx + 1) ||
          !Number.isSafeInteger(sconceGx - 1) ||
          !Number.isSafeInteger(sconceGy + 1) ||
          !Number.isSafeInteger(sconceGy - 1)
        ) {
          continue;
        }
        if (hasRoughSconceCull) {
          const roughSx = originX + (sconceGx + 0.5) * tileSize;
          const roughSy = originY + (sconceGy + 0.5) * tileSize;
          if (
            (Number.isFinite(roughSx) &&
              (roughSx + roughSconceMargin <= 0 || roughSx - roughSconceMargin >= vpW)) ||
            (Number.isFinite(roughSy) &&
              (roughSy + roughSconceMargin <= 0 || roughSy - roughSconceMargin >= vpH))
          ) {
            continue;
          }
        }

        const southY = sconceGy + 1;
        const northY = sconceGy - 1;
        const eastX = sconceGx + 1;
        const westX = sconceGx - 1;
        let hasTarget = false;
        let targetGx = 0;
        let targetGy = 0;
        let targetX = 0;
        let targetY = 0;
        let targetHasBaked = 0;
        let targetDir = 4; // 0=South, 1=East, 2=West, 3=North

        for (let j = 0; j < cellsLen; j += BELL_NODAL_CELL_STRIDE) {
          const candGx = SCRATCH_BELL_NODAL_CELLS[j];
          const candGy = SCRATCH_BELL_NODAL_CELLS[j + 1];
          const candX = SCRATCH_BELL_NODAL_CELLS[j + 2];
          const candY = SCRATCH_BELL_NODAL_CELLS[j + 3];
          const candFlags = SCRATCH_BELL_NODAL_CELLS[j + 4];
          const candEffCode = SCRATCH_BELL_NODAL_CELLS[j + 5];
          const candHasBaked = SCRATCH_BELL_NODAL_CELLS[j + 6];
          if (
            candGx === undefined ||
            candGy === undefined ||
            candX === undefined ||
            candY === undefined ||
            candFlags === undefined ||
            candEffCode === undefined ||
            candHasBaked === undefined ||
            (candFlags & BELL_NODAL_FLAG_VISIBLE_WALKABLE) === 0 ||
            candEffCode === BELL_NODAL_EFF_BOSS
          ) {
            continue;
          }
          if (candGx === sconceGx && candGy === southY) {
            hasTarget = true;
            targetGx = candGx;
            targetGy = candGy;
            targetX = candX;
            targetY = candY;
            targetHasBaked = candHasBaked;
            targetDir = 0;
            break;
          }
          if (targetDir > 1 && candGx === eastX && candGy === sconceGy) {
            hasTarget = true;
            targetGx = candGx;
            targetGy = candGy;
            targetX = candX;
            targetY = candY;
            targetHasBaked = candHasBaked;
            targetDir = 1;
          } else if (targetDir > 2 && candGx === westX && candGy === sconceGy) {
            hasTarget = true;
            targetGx = candGx;
            targetGy = candGy;
            targetX = candX;
            targetY = candY;
            targetHasBaked = candHasBaked;
            targetDir = 2;
          } else if (targetDir > 3 && candGx === sconceGx && candGy === northY) {
            hasTarget = true;
            targetGx = candGx;
            targetGy = candGy;
            targetX = candX;
            targetY = candY;
            targetHasBaked = candHasBaked;
            targetDir = 3;
          }
        }

        if (!hasTarget) {
          continue;
        }
        const tx = originX + targetX * tileSize;
        const ty = originY + targetY * tileSize;
        if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
          continue;
        }
        const cx = tx + halfTile;
        const cy = ty + halfTile;
        if (
          !Number.isFinite(cx) ||
          !Number.isFinite(cy) ||
          !Number.isFinite(cx - reach) ||
          !Number.isFinite(cx + reach) ||
          !Number.isFinite(cy - reach) ||
          !Number.isFinite(cy + reach)
        ) {
          continue;
        }
        if (
          hasViewportBounds &&
          (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
        ) {
          continue;
        }
        if (
          hasBellNodalCoord(SCRATCH_BELL_NODAL_EMITTERS, targetGx, targetGy) ||
          hasBellNodalCoord(SCRATCH_BELL_NODAL_OVERFLOW, targetGx, targetGy)
        ) {
          continue;
        }
        const targetBuf =
          SCRATCH_BELL_NODAL_EMITTERS.length < preAmbientFlatLen
            ? SCRATCH_BELL_NODAL_EMITTERS
            : SCRATCH_BELL_NODAL_OVERFLOW;
        targetBuf.push(targetGx, targetGy, targetX, targetY, 0, targetHasBaked);
      }

      if (deduplicate) {
        SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0;
      }
    }

    // 3. Tier 1 (player): player's visible walkable non-boss tile.
    if (
      hasValidPlayer &&
      Number.isSafeInteger(pgx) &&
      Number.isSafeInteger(pgy) &&
      (SCRATCH_BELL_NODAL_EMITTERS.length < preAmbientFlatLen ||
        SCRATCH_BELL_NODAL_OVERFLOW.length < maxOverflowFlatLen) &&
      !hasBellNodalCoord(SCRATCH_BELL_NODAL_EMITTERS, pgx, pgy) &&
      !hasBellNodalCoord(SCRATCH_BELL_NODAL_OVERFLOW, pgx, pgy)
    ) {
      for (let i = 0; i < cellsLen; i += BELL_NODAL_CELL_STRIDE) {
        const gx = SCRATCH_BELL_NODAL_CELLS[i];
        const gy = SCRATCH_BELL_NODAL_CELLS[i + 1];
        const cxCoord = SCRATCH_BELL_NODAL_CELLS[i + 2];
        const cyCoord = SCRATCH_BELL_NODAL_CELLS[i + 3];
        const flags = SCRATCH_BELL_NODAL_CELLS[i + 4];
        const effCode = SCRATCH_BELL_NODAL_CELLS[i + 5];
        const hasBakedStaticSeal = SCRATCH_BELL_NODAL_CELLS[i + 6];
        if (gx !== pgx || gy !== pgy) {
          continue;
        }
        if (
          cxCoord !== undefined &&
          cyCoord !== undefined &&
          flags !== undefined &&
          effCode !== undefined &&
          hasBakedStaticSeal !== undefined &&
          (flags & BELL_NODAL_FLAG_VISIBLE_WALKABLE) !== 0 &&
          effCode !== BELL_NODAL_EFF_BOSS
        ) {
          const tx = originX + cxCoord * tileSize;
          const ty = originY + cyCoord * tileSize;
          const cx = tx + halfTile;
          const cy = ty + halfTile;
          const onScreen =
            hasSafeFiniteTileRect(tx, ty, tileSize) &&
            Number.isFinite(cx) &&
            Number.isFinite(cy) &&
            Number.isFinite(cx - reach) &&
            Number.isFinite(cx + reach) &&
            Number.isFinite(cy - reach) &&
            Number.isFinite(cy + reach) &&
            (!hasViewportBounds ||
              (cx + reach > 0 && cx - reach < vpW && cy + reach > 0 && cy - reach < vpH));
          if (onScreen) {
            const targetBuf =
              SCRATCH_BELL_NODAL_EMITTERS.length < preAmbientFlatLen
                ? SCRATCH_BELL_NODAL_EMITTERS
                : SCRATCH_BELL_NODAL_OVERFLOW;
            targetBuf.push(pgx, pgy, cxCoord, cyCoord, 1, hasBakedStaticSeal);
          }
        }
        break;
      }
    }

    // 4. Tier 2 (ambient): unmarked visible walkable room & corridor anchors coupled to
    //    resolveBellVertexTier major parity, claiming the >= 18 reserved ambient slots first.
    for (
      let i = 0;
      i < cellsLen && SCRATCH_BELL_NODAL_EMITTERS.length < maxFlatLen;
      i += BELL_NODAL_CELL_STRIDE
    ) {
      const gx = SCRATCH_BELL_NODAL_CELLS[i];
      const gy = SCRATCH_BELL_NODAL_CELLS[i + 1];
      const cxCoord = SCRATCH_BELL_NODAL_CELLS[i + 2];
      const cyCoord = SCRATCH_BELL_NODAL_CELLS[i + 3];
      const flags = SCRATCH_BELL_NODAL_CELLS[i + 4];
      const effCode = SCRATCH_BELL_NODAL_CELLS[i + 5];
      const hasBakedStaticSeal = SCRATCH_BELL_NODAL_CELLS[i + 6];
      if (
        gx === undefined ||
        gy === undefined ||
        cxCoord === undefined ||
        cyCoord === undefined ||
        flags === undefined ||
        effCode === undefined ||
        hasBakedStaticSeal === undefined ||
        (flags & BELL_NODAL_FLAG_VISIBLE_WALKABLE) === 0 ||
        (flags & BELL_NODAL_FLAG_LANTERN) !== 0 ||
        effCode !== BELL_NODAL_EFF_NONE
      ) {
        continue;
      }
      if (!isBellNodalAmbientAnchor(gx, gy)) {
        continue;
      }
      const tx = originX + cxCoord * tileSize;
      const ty = originY + cyCoord * tileSize;
      if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
        continue;
      }
      const cx = tx + halfTile;
      const cy = ty + halfTile;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
      ) {
        continue;
      }
      if (
        hasBellNodalCoord(SCRATCH_BELL_NODAL_EMITTERS, gx, gy) ||
        hasBellNodalCoord(SCRATCH_BELL_NODAL_OVERFLOW, gx, gy)
      ) {
        continue;
      }
      SCRATCH_BELL_NODAL_EMITTERS.push(gx, gy, cxCoord, cyCoord, 2, hasBakedStaticSeal);
    }

    // 5. Backfill stashed overflow focal/sconce/player entries up to MAX_BELL_NODAL_EMITTERS = 28
    //    if fewer than 18 ambient anchors existed.
    for (
      let k = 0;
      k < SCRATCH_BELL_NODAL_OVERFLOW.length && SCRATCH_BELL_NODAL_EMITTERS.length < maxFlatLen;
      k += BELL_NODAL_EMITTER_STRIDE
    ) {
      const ogx = SCRATCH_BELL_NODAL_OVERFLOW[k];
      const ogy = SCRATCH_BELL_NODAL_OVERFLOW[k + 1];
      const ox = SCRATCH_BELL_NODAL_OVERFLOW[k + 2];
      const oy = SCRATCH_BELL_NODAL_OVERFLOW[k + 3];
      const oTier = SCRATCH_BELL_NODAL_OVERFLOW[k + 4];
      const oHasBaked = SCRATCH_BELL_NODAL_OVERFLOW[k + 5];
      if (
        ogx === undefined ||
        ogy === undefined ||
        ox === undefined ||
        oy === undefined ||
        oTier === undefined ||
        oHasBaked === undefined
      ) {
        continue;
      }
      if (hasBellNodalCoord(SCRATCH_BELL_NODAL_EMITTERS, ogx, ogy)) {
        continue;
      }
      SCRATCH_BELL_NODAL_EMITTERS.push(ogx, ogy, ox, oy, oTier, oHasBaked);
    }

    const emitterLen = SCRATCH_BELL_NODAL_EMITTERS.length;
    if (emitterLen === 0) {
      return;
    }

    // 6. Precompute per-emitter center & calm 4.2s harmonic-breath Pass A / Pass B alphas,
    //    tracking tight active union bbox before touching ctx.save()/ctx.clip().
    let unionMinX = Number.POSITIVE_INFINITY;
    let unionMaxX = Number.NEGATIVE_INFINITY;
    let unionMinY = Number.POSITIVE_INFINITY;
    let unionMaxY = Number.NEGATIVE_INFINITY;
    let hasPassADraws = false;

    for (let idx = 0; idx < emitterLen; idx += BELL_NODAL_EMITTER_STRIDE) {
      const gx = SCRATCH_BELL_NODAL_EMITTERS[idx];
      const gy = SCRATCH_BELL_NODAL_EMITTERS[idx + 1];
      const ex = SCRATCH_BELL_NODAL_EMITTERS[idx + 2];
      const ey = SCRATCH_BELL_NODAL_EMITTERS[idx + 3];
      const tier = SCRATCH_BELL_NODAL_EMITTERS[idx + 4];
      const hasBakedStaticSeal = SCRATCH_BELL_NODAL_EMITTERS[idx + 5];
      if (
        gx === undefined ||
        gy === undefined ||
        ex === undefined ||
        ey === undefined ||
        tier === undefined ||
        hasBakedStaticSeal === undefined
      ) {
        continue;
      }
      const tx = originX + ex * tileSize;
      const ty = originY + ey * tileSize;
      if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
        continue;
      }
      const cx = tx + halfTile;
      const cy = ty + halfTile;
      const ex0 = cx - reach;
      const ex1 = cx + reach;
      const ey0 = cy - reach;
      const ey1 = cy + reach;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(ex0) ||
        !Number.isFinite(ex1) ||
        !Number.isFinite(ey0) ||
        !Number.isFinite(ey1)
      ) {
        continue;
      }
      const seedFrac =
        (hashGridSeed(PHASE_SEED_BELL_NODAL, PHASE_SEED_BELL_NODAL_STR, gx, gy) % 1000) / 1000;
      const spatialPhase = (gx & 63) * 0.1875 + (gy & 63) * 0.125 + seedFrac * 0.25;
      const phaseAngle = safeT * BELL_NODAL_TWO_PI_OVER_PERIOD + spatialPhase * (Math.PI * 2);
      const breath = 0.48 + 0.52 * (0.5 + 0.5 * Math.sin(phaseAngle));
      const tierPeakA =
        tier === 0
          ? BELL_NODAL_FOCAL_PEAK_A
          : tier === 1
            ? BELL_NODAL_PLAYER_PEAK_A
            : BELL_NODAL_AMBIENT_PEAK_A;
      const tierPeakB =
        tier === 0
          ? BELL_NODAL_FOCAL_PEAK_B
          : tier === 1
            ? BELL_NODAL_PLAYER_PEAK_B
            : BELL_NODAL_AMBIENT_PEAK_B;
      let fovEdgeFade = 1;
      if (hasValidPlayer) {
        const distFromPlayer = Math.hypot(ex - safePlayerX, ey - safePlayerY);
        if (distFromPlayer > 5) {
          const edgeT = Math.min(1, (distFromPlayer - 5) / 2);
          fovEdgeFade = 1 - 0.72 * edgeT;
        }
      }
      const alphaA = hasBakedStaticSeal === 1 ? 0 : tierPeakA * breath * fovEdgeFade;
      const alphaB = tierPeakB * breath * fovEdgeFade;
      if (!Number.isFinite(alphaA) || !Number.isFinite(alphaB) || alphaB <= 0) {
        continue;
      }
      if (alphaA > 0) {
        hasPassADraws = true;
      }
      if (ex0 < unionMinX) unionMinX = ex0;
      if (ex1 > unionMaxX) unionMaxX = ex1;
      if (ey0 < unionMinY) unionMinY = ey0;
      if (ey1 > unionMaxY) unionMaxY = ey1;
      SCRATCH_BELL_NODAL_DRAWS.push(cx, cy, alphaA, alphaB, hasBakedStaticSeal);
    }

    const drawLen = SCRATCH_BELL_NODAL_DRAWS.length;
    if (
      drawLen === 0 ||
      !Number.isFinite(unionMinX) ||
      !Number.isFinite(unionMaxX) ||
      !Number.isFinite(unionMinY) ||
      !Number.isFinite(unionMaxY)
    ) {
      return;
    }

    // 7. Strict FoW clip: bbox-filter snapshotted visible walkable tiles against viewport &
    //    active emitters, then sort & horizontally run-merge via sortFlatClipCells4 + emitMergedFlatClipRects4.
    let canClip = false;
    try {
      canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
    } catch {
      canClip = false;
    }
    if (canClip) {
      SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0;
      const singleDraw = drawLen === BELL_NODAL_DRAW_STRIDE;
      for (let j = 0; j < cellsLen; j += BELL_NODAL_CELL_STRIDE) {
        const cxCoord = SCRATCH_BELL_NODAL_CELLS[j + 2];
        const cyCoord = SCRATCH_BELL_NODAL_CELLS[j + 3];
        const flags = SCRATCH_BELL_NODAL_CELLS[j + 4];
        if (
          cxCoord === undefined ||
          cyCoord === undefined ||
          flags === undefined ||
          (flags & BELL_NODAL_FLAG_VISIBLE_WALKABLE) === 0
        ) {
          continue;
        }
        const rx = originX + cxCoord * tileSize;
        const ry = originY + cyCoord * tileSize;
        if (!hasSafeFiniteTileRect(rx, ry, tileSize)) {
          continue;
        }
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (hasViewportBounds && (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH)) {
          continue;
        }
        if (rxEnd <= unionMinX || rx >= unionMaxX || ryEnd <= unionMinY || ry >= unionMaxY) {
          continue;
        }
        let hitsEmitter = singleDraw;
        if (!hitsEmitter) {
          for (let d = 0; d < drawLen; d += BELL_NODAL_DRAW_STRIDE) {
            const ecx = SCRATCH_BELL_NODAL_DRAWS[d];
            const ecy = SCRATCH_BELL_NODAL_DRAWS[d + 1];
            if (ecx === undefined || ecy === undefined) {
              continue;
            }
            if (
              rxEnd > ecx - reach &&
              rx < ecx + reach &&
              ryEnd > ecy - reach &&
              ry < ecy + reach
            ) {
              hitsEmitter = true;
              break;
            }
          }
        }
        if (!hitsEmitter) {
          continue;
        }
        SCRATCH_BELL_NODAL_CLIP_CELLS.push(cyCoord, cxCoord, rx, ry);
      }
      if (SCRATCH_BELL_NODAL_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_BELL_NODAL_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const emittedClipRects = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_BELL_NODAL_CLIP_CELLS,
          tileSize,
        );
        if (emittedClipRects === 0) {
          return;
        }
        ctx.clip();
      }

      // Pass A (<= 1 fillStyle write; 0 writes when all emitters have baked static seals):
      // subtractive deep amethyst chamfered octagonal nodal pool (#29004D).
      if (hasPassADraws) {
        ctx.fillStyle = BELL_NODAL_AMETHYST_POOL;
        for (let d = 0; d < drawLen; d += BELL_NODAL_DRAW_STRIDE) {
          const cx = SCRATCH_BELL_NODAL_DRAWS[d];
          const cy = SCRATCH_BELL_NODAL_DRAWS[d + 1];
          const alphaA = SCRATCH_BELL_NODAL_DRAWS[d + 2];
          const hasBaked = SCRATCH_BELL_NODAL_DRAWS[d + 4];
          if (
            cx === undefined ||
            cy === undefined ||
            alphaA === undefined ||
            alphaA <= 0 ||
            hasBaked === 1
          ) {
            continue;
          }
          writeSafeGlobalAlpha(ctx, baseAlpha * alphaA);
          ctx.beginPath();
          ctx.moveTo(cx - halfExtentA + chamferA, cy - halfExtentA);
          ctx.lineTo(cx + halfExtentA - chamferA, cy - halfExtentA);
          ctx.lineTo(cx + halfExtentA, cy - halfExtentA + chamferA);
          ctx.lineTo(cx + halfExtentA, cy + halfExtentA - chamferA);
          ctx.lineTo(cx + halfExtentA - chamferA, cy + halfExtentA);
          ctx.lineTo(cx - halfExtentA + chamferA, cy + halfExtentA);
          ctx.lineTo(cx - halfExtentA, cy + halfExtentA - chamferA);
          ctx.lineTo(cx - halfExtentA, cy - halfExtentA + chamferA);
          ctx.closePath();
          ctx.fill();
        }
      }

      // Pass B (<= 1 strokeStyle write): outer chamfered octagonal chime-violet bezel (#330060),
      // plus (only when hasBakedStaticSeal === 0 && tileSize >= 24) 4 outer cardinal bridge notches
      // (0.43..0.455 * ts), inner 4-vertex chime-lozenge diamond (0.21 * ts), and 4 inner cardinal
      // tuning ticks (0.27..0.35 * ts) batched into the same stroke path.
      safeSetLineDash(ctx, EMPTY_LINE_DASH);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.lineWidth = lineWidth;
      ctx.strokeStyle = BELL_NODAL_CHIME_FILIGREE;
      for (let d = 0; d < drawLen; d += BELL_NODAL_DRAW_STRIDE) {
        const cx = SCRATCH_BELL_NODAL_DRAWS[d];
        const cy = SCRATCH_BELL_NODAL_DRAWS[d + 1];
        const alphaB = SCRATCH_BELL_NODAL_DRAWS[d + 3];
        const hasBaked = SCRATCH_BELL_NODAL_DRAWS[d + 4];
        if (cx === undefined || cy === undefined || alphaB === undefined || alphaB <= 0) {
          continue;
        }
        writeSafeGlobalAlpha(ctx, baseAlpha * alphaB);
        ctx.beginPath();
        ctx.moveTo(cx - halfExtentB + chamferB, cy - halfExtentB);
        ctx.lineTo(cx + halfExtentB - chamferB, cy - halfExtentB);
        ctx.lineTo(cx + halfExtentB, cy - halfExtentB + chamferB);
        ctx.lineTo(cx + halfExtentB, cy + halfExtentB - chamferB);
        ctx.lineTo(cx + halfExtentB - chamferB, cy + halfExtentB);
        ctx.lineTo(cx - halfExtentB + chamferB, cy + halfExtentB);
        ctx.lineTo(cx - halfExtentB, cy + halfExtentB - chamferB);
        ctx.lineTo(cx - halfExtentB, cy - halfExtentB + chamferB);
        ctx.closePath();
        if (drawFiligreeDetails && hasBaked === 0) {
          ctx.moveTo(cx, cy - halfExtentB);
          ctx.lineTo(cx, cy - notchOut);
          ctx.moveTo(cx, cy + halfExtentB);
          ctx.lineTo(cx, cy + notchOut);
          ctx.moveTo(cx + halfExtentB, cy);
          ctx.lineTo(cx + notchOut, cy);
          ctx.moveTo(cx - halfExtentB, cy);
          ctx.lineTo(cx - notchOut, cy);

          ctx.moveTo(cx, cy - diamondR);
          ctx.lineTo(cx + diamondR, cy);
          ctx.lineTo(cx, cy + diamondR);
          ctx.lineTo(cx - diamondR, cy);
          ctx.closePath();

          ctx.moveTo(cx, cy - tickIn);
          ctx.lineTo(cx, cy - tickOut);
          ctx.moveTo(cx, cy + tickIn);
          ctx.lineTo(cx, cy + tickOut);
          ctx.moveTo(cx + tickIn, cy);
          ctx.lineTo(cx + tickOut, cy);
          ctx.moveTo(cx - tickIn, cy);
          ctx.lineTo(cx - tickOut, cy);
        }
        ctx.stroke();
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
  } finally {
    SCRATCH_BELL_NODAL_CELLS.length = 0;
    SCRATCH_BELL_NODAL_DEDUP_INDEX.clear();
    SCRATCH_BELL_NODAL_EMITTERS.length = 0;
    SCRATCH_BELL_NODAL_OVERFLOW.length = 0;
    SCRATCH_BELL_NODAL_DRAWS.length = 0;
    SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0;
  }
}

/**
 * Fail-closed effective marker resolver for 3F Pass 2a-seal-cadence:
 * checks `'boss'` and `'exit'` across both `marker` and `framingMarker` first,
 * then checks `hasKnownRoomMarkerStyle(marker)` BEFORE falling back to
 * `isFramedSpecialRoomMarker(framingMarker)` (rejecting prototype keys and non-strings).
 */
function resolveSealCadenceOverlayMarker(
  rawMarker: unknown,
  rawFramingMarker: unknown,
): RoomMarker {
  if (rawMarker === 'boss' || rawFramingMarker === 'boss') {
    return 'boss';
  }
  if (rawMarker === 'exit' || rawFramingMarker === 'exit') {
    return 'exit';
  }
  if (hasKnownRoomMarkerStyle(rawMarker)) {
    return rawMarker;
  }
  if (isFramedSpecialRoomMarker(rawFramingMarker)) {
    return rawFramingMarker;
  }
  return 'none';
}

/**
 * Returns 3F Sub-Pass 2 framing priority & batch code (1..6) aligned with Pass 1
 * `getFramedSpecialRoomPriority`: `boss(6) > elite(5) > vault(4) > altar(3) > sanctuary(2) > relic(1)`.
 */
function getSealCadenceInlayCode(marker: RoomMarker): number {
  switch (marker) {
    case 'boss':
      return SEAL_CADENCE_INLAY_CODE_BOSS;
    case 'elite':
      return SEAL_CADENCE_INLAY_CODE_ELITE;
    case 'vault':
      return SEAL_CADENCE_INLAY_CODE_VAULT;
    case 'altar':
      return SEAL_CADENCE_INLAY_CODE_ALTAR;
    case 'sanctuary':
      return SEAL_CADENCE_INLAY_CODE_SANCTUARY;
    case 'relic':
      return SEAL_CADENCE_INLAY_CODE_RELIC;
    default:
      return SEAL_CADENCE_INLAY_CODE_NONE;
  }
}

/**
 * Resolves 3F Sub-Pass 2 framing code (0..6) matching Pass 1 `resolveEffectiveFramingMarker`
 * precedence: checks explicit `framingMarker` BEFORE falling back to `marker`.
 */
function resolveSealCadenceFramingCode(
  rawMarker: unknown,
  rawFramingMarker: unknown,
): number {
  if (isFramedSpecialRoomMarker(rawFramingMarker)) {
    return getSealCadenceInlayCode(rawFramingMarker);
  }
  if (isFramedSpecialRoomMarker(rawMarker)) {
    return getSealCadenceInlayCode(rawMarker);
  }
  return SEAL_CADENCE_INLAY_CODE_NONE;
}

/**
 * Converts Step 0 snapshot `(flags, framingCode)` into the packed neighbor bitmask
 * so snapshotted tiles and tombstones share bit-identical semantics with raw neighbor lookups.
 */
function packSealCadenceSnapshotFlags(flags: number, framingCode: number): number {
  let packed = framingCode & SEAL_CADENCE_NB_FRAMING_MASK;
  if ((flags & SEAL_CADENCE_FLAG_REVEALED_WALKABLE) !== 0) {
    packed |= SEAL_CADENCE_NB_REVEALED_WALKABLE;
  }
  if ((flags & SEAL_CADENCE_FLAG_KNOWN_WALL) !== 0) {
    packed |= SEAL_CADENCE_NB_KNOWN_WALL;
  }
  if ((flags & SEAL_CADENCE_FLAG_PRESENT_NON_WALL) !== 0) {
    packed |= SEAL_CADENCE_NB_PRESENT_NON_WALL;
  }
  if ((flags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) !== 0) {
    packed |= SEAL_CADENCE_NB_VISIBLE_WALKABLE;
  }
  return packed;
}

/**
 * Resets only the sparse touched entries of `SCRATCH_SEAL_CADENCE_GRID_NB_CACHE` in O(touched)
 * with zero allocations and zero Map mutations.
 */
function resetSealCadenceGridNeighborCache(): void {
  for (let t = 0; t < SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.length; t += 1) {
    const touchedIdx = SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED[t];
    if (touchedIdx !== undefined) {
      SCRATCH_SEAL_CADENCE_GRID_NB_CACHE[touchedIdx] = 0;
    }
  }
  SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.length = 0;
}

/**
 * Packs a neighbor cell's revealed-walkable / known-wall / framingCode state into a single
 * zero-allocation bitmask inside `try/catch`.
 */
function packSealCadenceRawNeighborState(cell: DungeonRenderCell | undefined): number {
  if (cell === undefined || cell === null || typeof cell !== 'object') {
    return 0;
  }
  try {
    const walkable: unknown = cell.walkable;
    const fog: unknown = cell.fog;
    const isRevealed = fog === 'visible' || fog === 'explored';
    if (walkable === false && isRevealed) {
      return SEAL_CADENCE_NB_KNOWN_WALL;
    }
    if (walkable === true && isRevealed) {
      const rawMarker: unknown = cell.marker;
      const rawFramingMarker: unknown = cell.framingMarker;
      const framingCode = resolveSealCadenceFramingCode(rawMarker, rawFramingMarker);
      return (
        framingCode |
        SEAL_CADENCE_NB_REVEALED_WALKABLE |
        SEAL_CADENCE_NB_PRESENT_NON_WALL |
        (fog === 'visible' ? SEAL_CADENCE_NB_VISIBLE_WALKABLE : 0)
      );
    }
    return SEAL_CADENCE_NB_PRESENT_NON_WALL;
  } catch {
    return 0;
  }
}

/**
 * Single-read cached neighbor lookup at `(baseX + dx, baseY + dy)` across gridCells, cellLookup,
 * snapshotted `allCells` map, or snapshotted standalone `visibleWalkableCells` map.
 * Guarantees each backing cell is read <= 1x per frame (0 Map.prototype.set on valid-grid frames)
 * and enforces last-wins tombstone precedence from `SCRATCH_SEAL_CADENCE_DEDUP_INDEX` when `deduplicate === true`.
 */
function lookupSealCadenceNeighborState(
  gx: number,
  gy: number,
  cellX: number,
  cellY: number,
  dx: number,
  dy: number,
  safeGridCells: ReadonlyArray<DungeonRenderCell | undefined> | null,
  gridWidth: number,
  gridHeight: number,
  useGridNbCache: boolean,
  validCellLookup: AnyCellLookup | null,
  useAllCellsMap: boolean,
  useStandaloneDedupMap: boolean,
  deduplicate: boolean,
): number {
  const nx = gx + dx;
  const ny = gy + dy;
  if (!Number.isSafeInteger(nx) || !Number.isSafeInteger(ny)) {
    return 0;
  }
  if (safeGridCells !== null) {
    if (nx < 0 || nx >= gridWidth || ny < 0 || ny >= gridHeight) {
      return 0;
    }
    const gridIdx = ny * gridWidth + nx;
    if (useGridNbCache) {
      const cached = SCRATCH_SEAL_CADENCE_GRID_NB_CACHE[gridIdx];
      if (cached !== undefined && cached !== 0) {
        return cached - 1;
      }
      let packed = 0;
      try {
        packed = packSealCadenceRawNeighborState(safeGridCells[gridIdx]);
      } catch {
        packed = 0;
      }
      SCRATCH_SEAL_CADENCE_GRID_NB_CACHE[gridIdx] = packed + 1;
      SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.push(gridIdx);
      return packed;
    }
    const cacheKey = packCellCoord(nx, ny);
    const cachedSlot = SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.get(cacheKey);
    if (cachedSlot !== undefined) {
      return SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS[cachedSlot] ?? 0;
    }
    let packed = 0;
    try {
      packed = packSealCadenceRawNeighborState(safeGridCells[gridIdx]);
    } catch {
      packed = 0;
    }
    const slotIdx = SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length;
    SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.set(cacheKey, slotIdx);
    SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.push(packed);
    return packed;
  }
  if (validCellLookup !== null) {
    const fx = cellX + dx;
    const fy = cellY + dy;
    const hasFiniteExact = Number.isFinite(fx) && Number.isFinite(fy);
    if (deduplicate) {
      const dedupSlot = SCRATCH_SEAL_CADENCE_DEDUP_INDEX.get(packCellCoord(nx, ny));
      if (dedupSlot !== undefined) {
        const dCellX = SCRATCH_SEAL_CADENCE_CELLS[dedupSlot + 2];
        const dCellY = SCRATCH_SEAL_CADENCE_CELLS[dedupSlot + 3];
        const dFlags = SCRATCH_SEAL_CADENCE_CELLS[dedupSlot + 4];
        const dFraming = SCRATCH_SEAL_CADENCE_CELLS[dedupSlot + 6];
        if (
          dFlags !== undefined &&
          dFraming !== undefined &&
          ((hasFiniteExact && dCellX === fx && dCellY === fy) || (fx === nx && fy === ny))
        ) {
          return packSealCadenceSnapshotFlags(dFlags, dFraming);
        }
      }
    }
    const cacheKey = hasFiniteExact ? packCellCoord(fx, fy) : packCellCoord(nx, ny);
    const cachedSlot = SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.get(cacheKey);
    if (cachedSlot !== undefined) {
      return SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS[cachedSlot] ?? 0;
    }
    let found: DungeonRenderCell | undefined;
    if (hasFiniteExact) {
      found = getCellFromLookup(validCellLookup, fx, fy);
    }
    if (found === undefined && (cellX !== gx || cellY !== gy)) {
      const intKey = packCellCoord(nx, ny);
      if (deduplicate) {
        const intDedupSlot = SCRATCH_SEAL_CADENCE_DEDUP_INDEX.get(intKey);
        if (intDedupSlot !== undefined) {
          const dCellX = SCRATCH_SEAL_CADENCE_CELLS[intDedupSlot + 2];
          const dCellY = SCRATCH_SEAL_CADENCE_CELLS[intDedupSlot + 3];
          const dFlags = SCRATCH_SEAL_CADENCE_CELLS[intDedupSlot + 4];
          const dFraming = SCRATCH_SEAL_CADENCE_CELLS[intDedupSlot + 6];
          if (
            dFlags !== undefined &&
            dFraming !== undefined &&
            dCellX === nx &&
            dCellY === ny
          ) {
            const dPacked = packSealCadenceSnapshotFlags(dFlags, dFraming);
            const fSlot = SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length;
            SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.set(cacheKey, fSlot);
            SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.push(dPacked);
            return dPacked;
          }
        }
      }
      const intCachedSlot = SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.get(intKey);
      if (intCachedSlot !== undefined) {
        SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.set(cacheKey, intCachedSlot);
        return SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS[intCachedSlot] ?? 0;
      }
      found = getCellFromLookup(validCellLookup, nx, ny);
      const packed = packSealCadenceRawNeighborState(found);
      const slotIdx = SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length;
      SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.set(intKey, slotIdx);
      SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.set(cacheKey, slotIdx);
      SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.push(packed);
      return packed;
    }
    const packed = packSealCadenceRawNeighborState(found);
    const slotIdx = SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length;
    SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.set(cacheKey, slotIdx);
    SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.push(packed);
    return packed;
  }
  if (useAllCellsMap) {
    const intKey = packCellCoord(nx, ny);
    if (deduplicate) {
      const dedupSlot = SCRATCH_SEAL_CADENCE_DEDUP_INDEX.get(intKey);
      if (dedupSlot !== undefined) {
        const dFlags = SCRATCH_SEAL_CADENCE_CELLS[dedupSlot + 4];
        const dFraming = SCRATCH_SEAL_CADENCE_CELLS[dedupSlot + 6];
        if (dFlags !== undefined && dFraming !== undefined) {
          return packSealCadenceSnapshotFlags(dFlags, dFraming);
        }
      }
    }
    const slot = SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.get(intKey);
    if (slot === undefined) {
      return 0;
    }
    return SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS[slot] ?? 0;
  }
  if (useStandaloneDedupMap) {
    const slot = SCRATCH_SEAL_CADENCE_DEDUP_INDEX.get(packCellCoord(nx, ny));
    if (slot === undefined) {
      return 0;
    }
    const nFlags = SCRATCH_SEAL_CADENCE_CELLS[slot + 4];
    const nFraming = SCRATCH_SEAL_CADENCE_CELLS[slot + 6];
    if (nFlags === undefined || nFraming === undefined) {
      return 0;
    }
    return packSealCadenceSnapshotFlags(nFlags, nFraming);
  }
  return 0;
}

/**
 * TOCTOU-safe inferred corridor check for 3F Sub-Pass 2 when `cell.isCorridor === undefined`:
 * returns true iff opposite cardinal walls bound the tile and neither wall is a 1x1 interior room pillar.
 */
function isSealCadenceInferredCorridor(
  gx: number,
  gy: number,
  cellX: number,
  cellY: number,
  northState: number,
  southState: number,
  westState: number,
  eastState: number,
  safeGridCells: ReadonlyArray<DungeonRenderCell | undefined> | null,
  gridWidth: number,
  gridHeight: number,
  useGridNbCache: boolean,
  validCellLookup: AnyCellLookup | null,
  useAllCellsMap: boolean,
  useStandaloneDedupMap: boolean,
  deduplicate: boolean,
): boolean {
  const hasNS =
    (northState & SEAL_CADENCE_NB_KNOWN_WALL) !== 0 &&
    (southState & SEAL_CADENCE_NB_KNOWN_WALL) !== 0;
  const hasWE =
    (westState & SEAL_CADENCE_NB_KNOWN_WALL) !== 0 &&
    (eastState & SEAL_CADENCE_NB_KNOWN_WALL) !== 0;
  if (hasNS === hasWE) {
    return false;
  }
  const nwState = lookupSealCadenceNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    -1,
    -1,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const neState = lookupSealCadenceNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    1,
    -1,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const swState = lookupSealCadenceNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    -1,
    1,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const seState = lookupSealCadenceNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    1,
    1,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  if (hasNS) {
    const n2State = lookupSealCadenceNeighborState(
      gx,
      gy,
      cellX,
      cellY,
      0,
      -2,
      safeGridCells,
      gridWidth,
      gridHeight,
      useGridNbCache,
      validCellLookup,
      useAllCellsMap,
      useStandaloneDedupMap,
      deduplicate,
    );
    const s2State = lookupSealCadenceNeighborState(
      gx,
      gy,
      cellX,
      cellY,
      0,
      2,
      safeGridCells,
      gridWidth,
      gridHeight,
      useGridNbCache,
      validCellLookup,
      useAllCellsMap,
      useStandaloneDedupMap,
      deduplicate,
    );
    const northPillar =
      (nwState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0 &&
      (neState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0 &&
      (n2State & SEAL_CADENCE_NB_PRESENT_NON_WALL) !== 0;
    const southPillar =
      (swState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0 &&
      (seState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0 &&
      (s2State & SEAL_CADENCE_NB_PRESENT_NON_WALL) !== 0;
    if (northPillar || southPillar) {
      return false;
    }
    return true;
  }
  const w2State = lookupSealCadenceNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    -2,
    0,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const e2State = lookupSealCadenceNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    2,
    0,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const westPillar =
    (nwState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0 &&
    (swState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0 &&
    (w2State & SEAL_CADENCE_NB_PRESENT_NON_WALL) !== 0;
  const eastPillar =
    (neState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0 &&
    (seState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0 &&
    (e2State & SEAL_CADENCE_NB_PRESENT_NON_WALL) !== 0;
  if (westPillar || eastPillar) {
    return false;
  }
  return true;
}

function isSealCadencePatrolCenter(gx: number, gy: number): boolean {
  for (
    let i = 0;
    i < SCRATCH_SEAL_CADENCE_PATROL_CENTERS.length;
    i += SEAL_CADENCE_PATROL_STRIDE
  ) {
    if (
      SCRATCH_SEAL_CADENCE_PATROL_CENTERS[i] === gx &&
      SCRATCH_SEAL_CADENCE_PATROL_CENTERS[i + 1] === gy
    ) {
      return true;
    }
  }
  return false;
}

function hasSealCadenceEmitterCoord(
  scratch: ReadonlyArray<number>,
  gx: number,
  gy: number,
): boolean {
  for (let k = 0; k < scratch.length; k += SEAL_CADENCE_EMITTER_STRIDE) {
    if (scratch[k] === gx && scratch[k + 1] === gy) {
      return true;
    }
  }
  return false;
}

function sealCadenceMoveCardinal(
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

function sealCadenceLineCardinal(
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

function sealCadenceMoveCorner(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  u: number,
  v: number,
): void {
  ctx.moveTo(
    relDx < 0 ? x + (1 - u) * size : x + u * size,
    relDy < 0 ? y + (1 - v) * size : y + v * size,
  );
}

function sealCadenceLineCorner(
  ctx: CanvasRenderingContext2D,
  relDx: number,
  relDy: number,
  x: number,
  y: number,
  size: number,
  u: number,
  v: number,
): void {
  ctx.lineTo(
    relDx < 0 ? x + (1 - u) * size : x + u * size,
    relDy < 0 ? y + (1 - v) * size : y + v * size,
  );
}

/**
 * Renders 3F「镇碑古庭」Pass 2a-seal-cadence overlay combining:
 * - Sub-Pass 2 (`ts >= 16`, cap 48): 3x3 special-room framing stepped aprons & twin inlaid rails
 *   for all 6 framed room types (`sanctuary`, `vault`, `altar`, `relic`, `elite`, `boss`), 0% verdigris.
 * - Sub-Pass 1 (`ts >= 12`, cap 32, >=24 reserved ambient): warm-bronze tight-chamfered square
 *   seal-grid cadence wells (`#2B1603`) & outer bezels / stamp-corner L-brackets (`#351B03`).
 *
 * Uses pure chamfered polygon & segment paths (0 `arc()`, 0 `'lighter'`, 0 `withAlpha()` churn,
 * single run-merged FoW clip, zero per-frame heap allocations). Public entry point unconditionally
 * deduplicates `visibleWalkableCells` and `activeLanternCells` last-wins.
 */
export function drawSealCourtCadenceOverlay(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: ReadonlyArray<DungeonRenderCell>,
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  timeSec: number,
  playerTileX?: number,
  playerTileY?: number,
  viewportWidth?: number,
  viewportHeight?: number,
  activeLanternCells?: ReadonlyArray<DungeonRenderCell>,
  patrolLanterns?: ReadonlyArray<PatrolLanternRenderItem>,
  gridCells?: ReadonlyArray<DungeonRenderCell | undefined> | null,
  gridWidth?: number,
  gridHeight?: number,
  cellLookup?: ReadonlyMap<string, DungeonRenderCell> | null,
  allCells?: ReadonlyArray<DungeonRenderCell> | null,
): void {
  drawSealCourtCadenceOverlayInternal(
    ctx,
    visibleWalkableCells,
    originX,
    originY,
    tileSize,
    theme,
    timeSec,
    playerTileX,
    playerTileY,
    viewportWidth,
    viewportHeight,
    activeLanternCells,
    patrolLanterns,
    gridCells ?? null,
    gridWidth ?? 0,
    gridHeight ?? 0,
    sanitizePublicCellLookup(cellLookup),
    allCells ?? null,
    true,
  );
}

function drawSealCourtCadenceOverlayInternal(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: ReadonlyArray<DungeonRenderCell>,
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  timeSec: number,
  playerTileX: number | undefined,
  playerTileY: number | undefined,
  viewportWidth: number | undefined,
  viewportHeight: number | undefined,
  activeLanternCells: ReadonlyArray<DungeonRenderCell> | undefined,
  patrolLanterns: ReadonlyArray<PatrolLanternRenderItem> | undefined,
  gridCells: ReadonlyArray<DungeonRenderCell | undefined> | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  allCells: ReadonlyArray<DungeonRenderCell> | null,
  deduplicate: boolean,
): void {
  let hasRequiredCtx = false;
  try {
    hasRequiredCtx = hasBasicCanvasCtx(ctx) && typeof ctx.closePath === 'function';
  } catch {
    return;
  }
  if (!hasRequiredCtx || theme === null || theme === undefined || typeof theme !== 'object') {
    return;
  }
  let themeFloor: unknown;
  try {
    themeFloor = theme.floor;
  } catch {
    return;
  }
  if (
    themeFloor !== 3 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(tileSize) ||
    tileSize < 12 ||
    !Number.isFinite(tileSize * 100)
  ) {
    return;
  }

  const visibleLen = readSafeCellListLength(visibleWalkableCells);
  if (visibleLen === 0) {
    return;
  }
  const activeLanternLen = readSafeCellListLength(activeLanternCells);
  const patrolLen = readSafeCellListLength(patrolLanterns);

  if (
    viewportWidth !== undefined &&
    (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth) || viewportWidth <= 0)
  ) {
    return;
  }
  if (
    viewportHeight !== undefined &&
    (typeof viewportHeight !== 'number' || !Number.isFinite(viewportHeight) || viewportHeight <= 0)
  ) {
    return;
  }
  const hasViewportBounds = viewportWidth !== undefined && viewportHeight !== undefined;
  const vpW = hasViewportBounds ? viewportWidth : 0;
  const vpH = hasViewportBounds ? viewportHeight : 0;

  const scale = tileSize / TILE_METRICS.size;
  const halfTile = tileSize * 0.5;
  const halfExtentA = tileSize * 0.4;
  const chamferA = halfExtentA * 0.22;
  const halfExtentB = tileSize * 0.44;
  const chamferB = halfExtentB * 0.22;
  const scaledCadenceLw = (1.35 * tileSize) / TILE_METRICS.size;
  const cadenceLineWidth = Number.isFinite(scaledCadenceLw)
    ? Math.max(0.75, scaledCadenceLw)
    : Number.POSITIVE_INFINITY;
  const drawStampBrackets = tileSize >= 24;
  const stampIn = tileSize * 0.27;
  const stampOut = tileSize * 0.33;
  const reach = halfExtentB + cadenceLineWidth * 0.5;
  const enableInlays = tileSize >= 16;
  const scaledInlayLw = 1.45 * scale;
  const inlayRailLw = Number.isFinite(scaledInlayLw)
    ? Math.min(Math.max(0.95, scaledInlayLw), tileSize * 0.05)
    : Number.POSITIVE_INFINITY;
  if (
    !Number.isFinite(scale) ||
    !Number.isFinite(halfTile) ||
    halfTile <= 0 ||
    !Number.isFinite(halfExtentA) ||
    halfExtentA <= 0 ||
    !Number.isFinite(chamferA) ||
    chamferA <= 0 ||
    !Number.isFinite(halfExtentB) ||
    halfExtentB <= 0 ||
    !Number.isFinite(chamferB) ||
    chamferB <= 0 ||
    !Number.isFinite(cadenceLineWidth) ||
    cadenceLineWidth <= 0 ||
    !Number.isFinite(stampIn) ||
    !Number.isFinite(stampOut) ||
    !Number.isFinite(reach) ||
    reach <= 0 ||
    !Number.isFinite(inlayRailLw) ||
    inlayRailLw <= 0
  ) {
    return;
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const safeT = normalizeTime(timeSec);
  const hasValidPlayer =
    typeof playerTileX === 'number' &&
    Number.isFinite(playerTileX) &&
    typeof playerTileY === 'number' &&
    Number.isFinite(playerTileY);
  const pgx = hasValidPlayer ? Math.round(playerTileX) + 0 : 0;
  const pgy = hasValidPlayer ? Math.round(playerTileY) + 0 : 0;

  const safeGridCells = hasSafeGridCells(gridCells, gridWidth, gridHeight) ? gridCells : null;
  const useGridNbCache =
    safeGridCells !== null && gridWidth * gridHeight <= MAX_SEAL_CADENCE_DIRECT_GRID_CELLS;
  const validCellLookup: AnyCellLookup | null =
    safeGridCells === null ? resolveSafeCellLookup(cellLookup) : null;
  const allCellsLen =
    safeGridCells === null && validCellLookup === null ? readSafeCellListLength(allCells) : 0;
  const useAllCellsMap = safeGridCells === null && validCellLookup === null && allCellsLen > 0;
  const useStandaloneDedupMap =
    safeGridCells === null && validCellLookup === null && !useAllCellsMap && deduplicate;
  const useNeighborMapCache =
    useAllCellsMap || validCellLookup !== null || (safeGridCells !== null && !useGridNbCache);

  SCRATCH_SEAL_CADENCE_CELLS.length = 0;
  if (deduplicate) {
    SCRATCH_SEAL_CADENCE_DEDUP_INDEX.clear();
  }
  if (SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.length > 0) {
    resetSealCadenceGridNeighborCache();
  }
  SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length = 0;
  if (useNeighborMapCache) {
    SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.clear();
  }
  SCRATCH_SEAL_CADENCE_PATROL_CENTERS.length = 0;
  SCRATCH_SEAL_CADENCE_INLAYS.length = 0;
  SCRATCH_SEAL_CADENCE_EMITTERS.length = 0;
  SCRATCH_SEAL_CADENCE_OVERFLOW.length = 0;
  SCRATCH_SEAL_CADENCE_DRAWS.length = 0;
  SCRATCH_SEAL_CADENCE_CLIP_CELLS.length = 0;

  const maxCadenceFlatLen = MAX_SEAL_COURT_CADENCE_EMITTERS * SEAL_CADENCE_EMITTER_STRIDE;
  const preAmbientFlatLen = MAX_SEAL_COURT_CADENCE_PRE_AMBIENT * SEAL_CADENCE_EMITTER_STRIDE;
  const maxOverflowFlatLen =
    (MAX_SEAL_COURT_CADENCE_EMITTERS - MAX_SEAL_COURT_CADENCE_PRE_AMBIENT) *
    SEAL_CADENCE_EMITTER_STRIDE;
  const maxInlayFlatLen = MAX_SEAL_COURT_INLAY_TILES * SEAL_CADENCE_INLAY_STRIDE;

  try {
    // 0. Single-read TOCTOU-safe snapshot of visibleWalkableCells into flat stride-7
    //    SCRATCH_SEAL_CADENCE_CELLS ([gx, gy, cellX, cellY, flags, effCode, framingCode]).
    //    When deduplicate === true (public export OR non-grid viewport), unconditionally overwrites
    //    existing (gx, gy) last-wins with tombstones for hidden/explored/wall/boss/exit/throwing.
    //    When deduplicate === false (valid-grid viewport): 0 Map.prototype.set calls!
    for (let i = 0; i < visibleLen; i += 1) {
      let cell: DungeonRenderCell | undefined;
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const raw = visibleWalkableCells[i];
        if (raw === undefined || raw === null || typeof raw !== 'object') {
          continue;
        }
        cell = raw;
        cellX = raw.x;
        cellY = raw.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const gx = Math.round(cellX) + 0;
      const gy = Math.round(cellY) + 0;
      if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
        continue;
      }

      let flags = 0;
      let effCode = SEAL_CADENCE_EFF_NONE;
      let framingCode = SEAL_CADENCE_INLAY_CODE_NONE;
      try {
        const walkable: unknown = cell.walkable;
        const fog: unknown = cell.fog;
        const rawMarker: unknown = cell.marker;
        const rawFramingMarker: unknown = cell.framingMarker;
        const hasLantern: unknown = cell.hasLantern;
        const rawIsCorridor: unknown = cell.isCorridor;
        const rawCorridorAxis: unknown = (cell as { readonly corridorAxis?: unknown }).corridorAxis;

        const isRevealed = fog === 'visible' || fog === 'explored';
        if (walkable === false && isRevealed) {
          flags = SEAL_CADENCE_FLAG_KNOWN_WALL;
        } else if (walkable === true && isRevealed) {
          flags = SEAL_CADENCE_FLAG_REVEALED_WALKABLE | SEAL_CADENCE_FLAG_PRESENT_NON_WALL;
          const effMarker = resolveSealCadenceOverlayMarker(rawMarker, rawFramingMarker);
          framingCode = resolveSealCadenceFramingCode(rawMarker, rawFramingMarker);
          if (fog === 'visible') {
            flags |= SEAL_CADENCE_FLAG_VISIBLE_WALKABLE;
            if (hasLantern === true) {
              flags |= SEAL_CADENCE_FLAG_LANTERN;
            }
            if (hasKnownRoomMarkerStyle(rawMarker)) {
              flags |= SEAL_CADENCE_FLAG_HAS_SEAL;
            }
            if (rawIsCorridor === false) {
              flags |= SEAL_CADENCE_FLAG_CORRIDOR_FALSE;
            }
            const isExplicitCorridor =
              rawIsCorridor === true ||
              rawCorridorAxis === 'horizontal' ||
              rawCorridorAxis === 'vertical';
            if (
              effMarker === 'none' &&
              rawMarker === 'none' &&
              !isFramedSpecialRoomMarker(rawFramingMarker) &&
              !isExplicitCorridor
            ) {
              flags |= SEAL_CADENCE_FLAG_INLAY_ELIGIBLE;
            }
            if (effMarker === 'boss' || effMarker === 'exit') {
              effCode = SEAL_CADENCE_EFF_EXCLUDED;
            } else if (
              effMarker === 'vault' ||
              effMarker === 'sanctuary' ||
              effMarker === 'relic' ||
              effMarker === 'altar' ||
              effMarker === 'elite' ||
              effMarker === 'entrance'
            ) {
              effCode = SEAL_CADENCE_EFF_FOCAL;
            } else if (effMarker !== 'none' || rawMarker !== 'none') {
              effCode = SEAL_CADENCE_EFF_OTHER;
            }
          }
        } else {
          flags = SEAL_CADENCE_FLAG_PRESENT_NON_WALL;
        }
      } catch {
        flags = 0;
        effCode = SEAL_CADENCE_EFF_NONE;
        framingCode = SEAL_CADENCE_INLAY_CODE_NONE;
      }

      if (safeGridCells !== null && gx >= 0 && gx < gridWidth && gy >= 0 && gy < gridHeight) {
        const nbPacked = packSealCadenceSnapshotFlags(flags, framingCode);
        if (useGridNbCache) {
          const gridIdx = gy * gridWidth + gx;
          const prevCached = SCRATCH_SEAL_CADENCE_GRID_NB_CACHE[gridIdx];
          if (prevCached === undefined || prevCached === 0) {
            SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.push(gridIdx);
          }
          SCRATCH_SEAL_CADENCE_GRID_NB_CACHE[gridIdx] = nbPacked + 1;
        } else {
          const nbKey = packCellCoord(gx, gy);
          const prevSlot = SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.get(nbKey);
          if (prevSlot !== undefined) {
            SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS[prevSlot] = nbPacked;
          } else {
            const nbSlotIdx = SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length;
            SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.set(nbKey, nbSlotIdx);
            SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.push(nbPacked);
          }
        }
      }

      if (deduplicate) {
        const coordKey = packCellCoord(gx, gy);
        const existingIdx = SCRATCH_SEAL_CADENCE_DEDUP_INDEX.get(coordKey);
        if (existingIdx !== undefined) {
          SCRATCH_SEAL_CADENCE_CELLS[existingIdx] = gx;
          SCRATCH_SEAL_CADENCE_CELLS[existingIdx + 1] = gy;
          SCRATCH_SEAL_CADENCE_CELLS[existingIdx + 2] = cellX;
          SCRATCH_SEAL_CADENCE_CELLS[existingIdx + 3] = cellY;
          SCRATCH_SEAL_CADENCE_CELLS[existingIdx + 4] = flags;
          SCRATCH_SEAL_CADENCE_CELLS[existingIdx + 5] = effCode;
          SCRATCH_SEAL_CADENCE_CELLS[existingIdx + 6] = framingCode;
        } else {
          const slotIdx = SCRATCH_SEAL_CADENCE_CELLS.length;
          SCRATCH_SEAL_CADENCE_DEDUP_INDEX.set(coordKey, slotIdx);
          SCRATCH_SEAL_CADENCE_CELLS.push(gx, gy, cellX, cellY, flags, effCode, framingCode);
        }
      } else if ((flags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) !== 0) {
        SCRATCH_SEAL_CADENCE_CELLS.push(gx, gy, cellX, cellY, flags, effCode, framingCode);
      }
    }

    const cellsLen = SCRATCH_SEAL_CADENCE_CELLS.length;
    if (cellsLen === 0) {
      return;
    }

    // 0b. If standalone caller provided `allCells` without `gridCells`/`cellLookup`, snapshot `allCells`
    //     last-wins into SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS for O(1) TOCTOU-safe neighbor & patrol lookups.
    if (useAllCellsMap && allCells !== null) {
      for (let i = 0; i < allCellsLen; i += 1) {
        let nbCell: DungeonRenderCell | undefined;
        let nx = Number.NaN;
        let ny = Number.NaN;
        try {
          const raw = allCells[i];
          if (raw === undefined || raw === null || typeof raw !== 'object') {
            continue;
          }
          nbCell = raw;
          nx = raw.x;
          ny = raw.y;
        } catch {
          continue;
        }
        if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
          continue;
        }
        const ngx = Math.round(nx) + 0;
        const ngy = Math.round(ny) + 0;
        if (!Number.isSafeInteger(ngx) || !Number.isSafeInteger(ngy)) {
          continue;
        }
        const nbKey = packCellCoord(ngx, ngy);
        if (deduplicate && SCRATCH_SEAL_CADENCE_DEDUP_INDEX.has(nbKey)) {
          continue;
        }
        const packed = packSealCadenceRawNeighborState(nbCell);
        const existingSlot = SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.get(nbKey);
        if (existingSlot !== undefined) {
          SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS[existingSlot] = packed;
        } else {
          const slotIdx = SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length;
          SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.set(nbKey, slotIdx);
          SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.push(packed);
        }
      }
    }

    // 0c. Collect confirmed-visible walkable patrol lantern centers (+0% stack on beacons, 0 FoW leak).
    if (patrolLanterns !== undefined && patrolLen > 0) {
      for (let i = 0; i < patrolLen; i += 1) {
        let lx = Number.NaN;
        let ly = Number.NaN;
        try {
          const lantern = patrolLanterns[i];
          if (lantern === undefined || lantern === null || typeof lantern !== 'object') {
            continue;
          }
          lx = lantern.x;
          ly = lantern.y;
        } catch {
          continue;
        }
        if (typeof lx !== 'number' || typeof ly !== 'number' || !Number.isFinite(lx) || !Number.isFinite(ly)) {
          continue;
        }
        const lgx = Math.round(lx) + 0;
        const lgy = Math.round(ly) + 0;
        if (!Number.isSafeInteger(lgx) || !Number.isSafeInteger(lgy)) {
          continue;
        }
        if (isSealCadencePatrolCenter(lgx, lgy)) {
          continue;
        }
        let st = lookupSealCadenceNeighborState(
          lgx,
          lgy,
          lx,
          ly,
          0,
          0,
          safeGridCells,
          gridWidth,
          gridHeight,
          useGridNbCache,
          validCellLookup,
          useAllCellsMap,
          useStandaloneDedupMap,
          deduplicate,
        );
        if (st === 0 && deduplicate && safeGridCells === null) {
          const fallbackSlot = SCRATCH_SEAL_CADENCE_DEDUP_INDEX.get(packCellCoord(lgx, lgy));
          if (fallbackSlot !== undefined) {
            const fbCellX = SCRATCH_SEAL_CADENCE_CELLS[fallbackSlot + 2];
            const fbCellY = SCRATCH_SEAL_CADENCE_CELLS[fallbackSlot + 3];
            const fbFlags = SCRATCH_SEAL_CADENCE_CELLS[fallbackSlot + 4];
            if (
              fbFlags !== undefined &&
              (fbFlags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) !== 0 &&
              (validCellLookup === null ||
                (lx === lgx && ly === lgy) ||
                (fbCellX === lx && fbCellY === ly))
            ) {
              st = SEAL_CADENCE_NB_VISIBLE_WALKABLE;
            }
          }
        }
        if ((st & SEAL_CADENCE_NB_VISIBLE_WALKABLE) !== 0) {
          SCRATCH_SEAL_CADENCE_PATROL_CENTERS.push(lgx, lgy);
        }
      }
    }

    // Active union bbox across BOTH Sub-Pass 2 inlays and Sub-Pass 1 bronze cadence draws
    let unionMinX = Number.POSITIVE_INFINITY;
    let unionMaxX = Number.NEGATIVE_INFINITY;
    let unionMinY = Number.POSITIVE_INFINITY;
    let unionMaxY = Number.NEGATIVE_INFINITY;
    let activeInlayMask = 0;

    // 1. Sub-Pass 2 (ts >= 16, cap 48): 3x3 special-room framing aprons & inlaid rails.
    //    Cardinal beats diagonal; priority boss > elite > vault > altar > sanctuary > relic;
    //    diagonal requires >=1 shared orthogonal revealed walkable connector; excludes corridors,
    //    own-marked, walls, hidden, explored target tiles; claims tile so Sub-Pass 1 skips it.
    if (enableInlays) {
      for (
        let i = 0;
        i < cellsLen && SCRATCH_SEAL_CADENCE_INLAYS.length < maxInlayFlatLen;
        i += SEAL_CADENCE_CELL_STRIDE
      ) {
        const gx = SCRATCH_SEAL_CADENCE_CELLS[i];
        const gy = SCRATCH_SEAL_CADENCE_CELLS[i + 1];
        const cellX = SCRATCH_SEAL_CADENCE_CELLS[i + 2];
        const cellY = SCRATCH_SEAL_CADENCE_CELLS[i + 3];
        const flags = SCRATCH_SEAL_CADENCE_CELLS[i + 4];
        if (
          gx === undefined ||
          gy === undefined ||
          cellX === undefined ||
          cellY === undefined ||
          flags === undefined ||
          (flags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) === 0 ||
          (flags & SEAL_CADENCE_FLAG_INLAY_ELIGIBLE) === 0
        ) {
          continue;
        }
        if (
          cellX + 1 === cellX ||
          cellX - 1 === cellX ||
          cellY + 1 === cellY ||
          cellY - 1 === cellY
        ) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        if (!hasSafeFiniteTileRect(rx, ry, tileSize)) {
          continue;
        }
        if (
          hasViewportBounds &&
          (rx + tileSize <= 0 || rx >= vpW || ry + tileSize <= 0 || ry >= vpH)
        ) {
          continue;
        }

        const northState = lookupSealCadenceNeighborState(
          gx,
          gy,
          cellX,
          cellY,
          0,
          -1,
          safeGridCells,
          gridWidth,
          gridHeight,
          useGridNbCache,
          validCellLookup,
          useAllCellsMap,
          useStandaloneDedupMap,
          deduplicate,
        );
        const westState = lookupSealCadenceNeighborState(
          gx,
          gy,
          cellX,
          cellY,
          -1,
          0,
          safeGridCells,
          gridWidth,
          gridHeight,
          useGridNbCache,
          validCellLookup,
          useAllCellsMap,
          useStandaloneDedupMap,
          deduplicate,
        );
        const eastState = lookupSealCadenceNeighborState(
          gx,
          gy,
          cellX,
          cellY,
          1,
          0,
          safeGridCells,
          gridWidth,
          gridHeight,
          useGridNbCache,
          validCellLookup,
          useAllCellsMap,
          useStandaloneDedupMap,
          deduplicate,
        );
        const southState = lookupSealCadenceNeighborState(
          gx,
          gy,
          cellX,
          cellY,
          0,
          1,
          safeGridCells,
          gridWidth,
          gridHeight,
          useGridNbCache,
          validCellLookup,
          useAllCellsMap,
          useStandaloneDedupMap,
          deduplicate,
        );

        if (
          (flags & SEAL_CADENCE_FLAG_CORRIDOR_FALSE) === 0 &&
          isSealCadenceInferredCorridor(
            gx,
            gy,
            cellX,
            cellY,
            northState,
            southState,
            westState,
            eastState,
            safeGridCells,
            gridWidth,
            gridHeight,
            useGridNbCache,
            validCellLookup,
            useAllCellsMap,
            useStandaloneDedupMap,
            deduplicate,
          )
        ) {
          continue;
        }

        let bestCode = 0;
        let bestRelDx = 0;
        let bestRelDy = 0;

        // Cardinal scan in ascending (nb.y, nb.x) order: North, West, East, South.
        const northWalk = (northState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0;
        const northCode = northWalk ? northState & SEAL_CADENCE_NB_FRAMING_MASK : 0;
        if (northCode > bestCode) {
          bestCode = northCode;
          bestRelDx = 0;
          bestRelDy = 1;
        }
        const westWalk = (westState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0;
        const westCode = westWalk ? westState & SEAL_CADENCE_NB_FRAMING_MASK : 0;
        if (westCode > bestCode) {
          bestCode = westCode;
          bestRelDx = 1;
          bestRelDy = 0;
        }
        const eastWalk = (eastState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0;
        const eastCode = eastWalk ? eastState & SEAL_CADENCE_NB_FRAMING_MASK : 0;
        if (eastCode > bestCode) {
          bestCode = eastCode;
          bestRelDx = -1;
          bestRelDy = 0;
        }
        const southWalk = (southState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0;
        const southCode = southWalk ? southState & SEAL_CADENCE_NB_FRAMING_MASK : 0;
        if (southCode > bestCode) {
          bestCode = southCode;
          bestRelDx = 0;
          bestRelDy = -1;
        }

        // Diagonal scan in ascending (nb.y, nb.x) order: NW, NE, SW, SE (gated by >=1 shared orthogonal revealed walkable connector).
        if (bestCode === 0 && (northWalk || westWalk || eastWalk || southWalk)) {
          if (northWalk || westWalk) {
            const nwState = lookupSealCadenceNeighborState(
              gx,
              gy,
              cellX,
              cellY,
              -1,
              -1,
              safeGridCells,
              gridWidth,
              gridHeight,
              useGridNbCache,
              validCellLookup,
              useAllCellsMap,
              useStandaloneDedupMap,
              deduplicate,
            );
            const nwCode =
              (nwState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0
                ? nwState & SEAL_CADENCE_NB_FRAMING_MASK
                : 0;
            if (nwCode > bestCode) {
              bestCode = nwCode;
              bestRelDx = 1;
              bestRelDy = 1;
            }
          }
          if (northWalk || eastWalk) {
            const neState = lookupSealCadenceNeighborState(
              gx,
              gy,
              cellX,
              cellY,
              1,
              -1,
              safeGridCells,
              gridWidth,
              gridHeight,
              useGridNbCache,
              validCellLookup,
              useAllCellsMap,
              useStandaloneDedupMap,
              deduplicate,
            );
            const neCode =
              (neState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0
                ? neState & SEAL_CADENCE_NB_FRAMING_MASK
                : 0;
            if (neCode > bestCode) {
              bestCode = neCode;
              bestRelDx = -1;
              bestRelDy = 1;
            }
          }
          if (southWalk || westWalk) {
            const swState = lookupSealCadenceNeighborState(
              gx,
              gy,
              cellX,
              cellY,
              -1,
              1,
              safeGridCells,
              gridWidth,
              gridHeight,
              useGridNbCache,
              validCellLookup,
              useAllCellsMap,
              useStandaloneDedupMap,
              deduplicate,
            );
            const swCode =
              (swState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0
                ? swState & SEAL_CADENCE_NB_FRAMING_MASK
                : 0;
            if (swCode > bestCode) {
              bestCode = swCode;
              bestRelDx = 1;
              bestRelDy = -1;
            }
          }
          if (southWalk || eastWalk) {
            const seState = lookupSealCadenceNeighborState(
              gx,
              gy,
              cellX,
              cellY,
              1,
              1,
              safeGridCells,
              gridWidth,
              gridHeight,
              useGridNbCache,
              validCellLookup,
              useAllCellsMap,
              useStandaloneDedupMap,
              deduplicate,
            );
            const seCode =
              (seState & SEAL_CADENCE_NB_REVEALED_WALKABLE) !== 0
                ? seState & SEAL_CADENCE_NB_FRAMING_MASK
                : 0;
            if (seCode > bestCode) {
              bestCode = seCode;
              bestRelDx = -1;
              bestRelDy = -1;
            }
          }
        }

        if (bestCode === 0) {
          continue;
        }

        const phaseRad =
          ((hashGridSeed(
            PHASE_SEED_SEAL_COURT_CADENCE,
            PHASE_SEED_SEAL_COURT_CADENCE_STR,
            gx,
            gy,
          ) %
            1000) /
            1000) *
          (Math.PI * 2);
        const breath = 0.5 - 0.5 * Math.cos(safeT * SEAL_COURT_INLAY_TWO_PI_OVER_PERIOD + phaseRad);
        const apronPeak = SEAL_CADENCE_INLAY_APRON_PEAKS[bestCode] ?? 0;
        const railPeak = SEAL_CADENCE_INLAY_RAIL_PEAKS[bestCode] ?? 0;
        const apronAlpha = apronPeak * (0.88 + 0.12 * breath);
        const railAlpha = railPeak * (0.86 + 0.14 * breath);
        if (!Number.isFinite(apronAlpha) || !Number.isFinite(railAlpha) || apronAlpha <= 0 || railAlpha <= 0) {
          continue;
        }

        SCRATCH_SEAL_CADENCE_CELLS[i + 4] = flags | SEAL_CADENCE_FLAG_INLAY_CLAIMED;
        activeInlayMask |= 1 << bestCode;
        SCRATCH_SEAL_CADENCE_INLAYS.push(
          rx,
          ry,
          bestCode,
          bestRelDx,
          bestRelDy,
          apronAlpha,
          railAlpha,
        );
        if (rx < unionMinX) unionMinX = rx;
        if (rx + tileSize > unionMaxX) unionMaxX = rx + tileSize;
        if (ry < unionMinY) unionMinY = ry;
        if (ry + tileSize > unionMaxY) unionMaxY = ry + tileSize;
      }
    }

    // Done with neighbor/dedup caches; clear DEDUP_INDEX before optional sconce dedup!
    if (deduplicate) {
      SCRATCH_SEAL_CADENCE_DEDUP_INDEX.clear();
    }
    if (useNeighborMapCache) {
      SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.clear();
      SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length = 0;
    }
    if (SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.length > 0) {
      resetSealCadenceGridNeighborCache();
    }

    // 2. Sub-Pass 1 Tier 0a (focal): visible walkable floor lanterns & calm landmarks
    //    (vault, sanctuary, relic, altar, elite, entrance, incl. scrubbed framingMarker),
    //    excluding boss, exit, patrol lantern centers, and tiles claimed by Sub-Pass 2.
    for (let i = 0; i < cellsLen; i += SEAL_CADENCE_CELL_STRIDE) {
      if (
        SCRATCH_SEAL_CADENCE_EMITTERS.length >= preAmbientFlatLen &&
        SCRATCH_SEAL_CADENCE_OVERFLOW.length >= maxOverflowFlatLen
      ) {
        break;
      }
      const gx = SCRATCH_SEAL_CADENCE_CELLS[i];
      const gy = SCRATCH_SEAL_CADENCE_CELLS[i + 1];
      const cellX = SCRATCH_SEAL_CADENCE_CELLS[i + 2];
      const cellY = SCRATCH_SEAL_CADENCE_CELLS[i + 3];
      const flags = SCRATCH_SEAL_CADENCE_CELLS[i + 4];
      const effCode = SCRATCH_SEAL_CADENCE_CELLS[i + 5];
      if (
        gx === undefined ||
        gy === undefined ||
        cellX === undefined ||
        cellY === undefined ||
        flags === undefined ||
        effCode === undefined ||
        (flags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) === 0 ||
        (flags & SEAL_CADENCE_FLAG_INLAY_CLAIMED) !== 0 ||
        effCode === SEAL_CADENCE_EFF_EXCLUDED
      ) {
        continue;
      }
      if ((flags & SEAL_CADENCE_FLAG_LANTERN) === 0 && effCode !== SEAL_CADENCE_EFF_FOCAL) {
        continue;
      }
      if (isSealCadencePatrolCenter(gx, gy)) {
        continue;
      }
      const rx = originX + cellX * tileSize;
      const ry = originY + cellY * tileSize;
      if (!hasSafeFiniteTileRect(rx, ry, tileSize) || rx + tileSize <= rx || ry + tileSize <= ry) {
        continue;
      }
      const cx = rx + halfTile;
      const cy = ry + halfTile;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
      ) {
        continue;
      }
      if (
        hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_EMITTERS, gx, gy) ||
        hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_OVERFLOW, gx, gy)
      ) {
        continue;
      }
      const hasSeal = (flags & SEAL_CADENCE_FLAG_HAS_SEAL) !== 0 ? 1 : 0;
      const targetBuf =
        SCRATCH_SEAL_CADENCE_EMITTERS.length < preAmbientFlatLen
          ? SCRATCH_SEAL_CADENCE_EMITTERS
          : SCRATCH_SEAL_CADENCE_OVERFLOW;
      targetBuf.push(gx, gy, cellX, cellY, 0, hasSeal);
    }

    // 3. Sub-Pass 1 Tier 0b (focal): visible wall sconces projected onto first adjacent
    //    visible walkable non-excluded tile in South > East > West > North order.
    if (
      activeLanternCells !== undefined &&
      activeLanternLen > 0 &&
      (SCRATCH_SEAL_CADENCE_EMITTERS.length < preAmbientFlatLen ||
        SCRATCH_SEAL_CADENCE_OVERFLOW.length < maxOverflowFlatLen)
    ) {
      const roughSconceMargin = reach + tileSize * 2.1;
      const hasRoughSconceCull =
        hasViewportBounds && Number.isFinite(roughSconceMargin) && roughSconceMargin > 0;

      if (deduplicate) {
        SCRATCH_SEAL_CADENCE_CLIP_CELLS.length = 0;
        SCRATCH_SEAL_CADENCE_DEDUP_INDEX.clear();
        for (let i = 0; i < activeLanternLen; i += 1) {
          let sconce: DungeonRenderCell | undefined;
          let sx = Number.NaN;
          let sy = Number.NaN;
          try {
            const raw = activeLanternCells[i];
            if (raw === undefined || raw === null || typeof raw !== 'object') {
              continue;
            }
            sconce = raw;
            sx = raw.x;
            sy = raw.y;
          } catch {
            continue;
          }
          if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
            continue;
          }
          const sconceGx = Math.round(sx) + 0;
          const sconceGy = Math.round(sy) + 0;
          if (!Number.isSafeInteger(sconceGx) || !Number.isSafeInteger(sconceGy)) {
            continue;
          }
          let isValidWallSconce = 0;
          try {
            const sconceMarker: unknown = sconce.marker;
            const sconceFraming: unknown = sconce.framingMarker;
            if (
              sconce.walkable === false &&
              sconce.hasLantern === true &&
              sconce.fog === 'visible' &&
              sconceMarker !== 'boss' &&
              sconceFraming !== 'boss' &&
              sconceMarker !== 'exit' &&
              sconceFraming !== 'exit'
            ) {
              isValidWallSconce = 1;
            }
          } catch {
            isValidWallSconce = 0;
          }
          const sconceKey = packCellCoord(sconceGx, sconceGy);
          const existingSlot = SCRATCH_SEAL_CADENCE_DEDUP_INDEX.get(sconceKey);
          if (existingSlot !== undefined) {
            SCRATCH_SEAL_CADENCE_CLIP_CELLS[existingSlot] = sconceGx;
            SCRATCH_SEAL_CADENCE_CLIP_CELLS[existingSlot + 1] = sconceGy;
            SCRATCH_SEAL_CADENCE_CLIP_CELLS[existingSlot + 2] = isValidWallSconce;
          } else {
            const slotIdx = SCRATCH_SEAL_CADENCE_CLIP_CELLS.length;
            SCRATCH_SEAL_CADENCE_DEDUP_INDEX.set(sconceKey, slotIdx);
            SCRATCH_SEAL_CADENCE_CLIP_CELLS.push(sconceGx, sconceGy, isValidWallSconce);
          }
        }
        SCRATCH_SEAL_CADENCE_DEDUP_INDEX.clear();
      }

      const sconceLoopLimit = deduplicate
        ? SCRATCH_SEAL_CADENCE_CLIP_CELLS.length
        : activeLanternLen;
      const sconceStep = deduplicate ? SEAL_CADENCE_SCONCE_STRIDE : 1;

      for (let i = 0; i < sconceLoopLimit; i += sconceStep) {
        if (
          SCRATCH_SEAL_CADENCE_EMITTERS.length >= preAmbientFlatLen &&
          SCRATCH_SEAL_CADENCE_OVERFLOW.length >= maxOverflowFlatLen
        ) {
          break;
        }
        let sconceGx = 0;
        let sconceGy = 0;
        if (deduplicate) {
          const validFlag = SCRATCH_SEAL_CADENCE_CLIP_CELLS[i + 2];
          const gxVal = SCRATCH_SEAL_CADENCE_CLIP_CELLS[i];
          const gyVal = SCRATCH_SEAL_CADENCE_CLIP_CELLS[i + 1];
          if (validFlag !== 1 || gxVal === undefined || gyVal === undefined) {
            continue;
          }
          sconceGx = gxVal;
          sconceGy = gyVal;
        } else {
          let sx = Number.NaN;
          let sy = Number.NaN;
          try {
            const sconce = activeLanternCells[i];
            if (sconce === undefined || sconce === null || typeof sconce !== 'object') {
              continue;
            }
            const sconceMarker: unknown = sconce.marker;
            const sconceFraming: unknown = sconce.framingMarker;
            if (
              sconce.walkable !== false ||
              sconce.hasLantern !== true ||
              sconce.fog !== 'visible' ||
              sconceMarker === 'boss' ||
              sconceFraming === 'boss' ||
              sconceMarker === 'exit' ||
              sconceFraming === 'exit'
            ) {
              continue;
            }
            sx = sconce.x;
            sy = sconce.y;
          } catch {
            continue;
          }
          if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
            continue;
          }
          sconceGx = Math.round(sx) + 0;
          sconceGy = Math.round(sy) + 0;
        }

        if (
          !Number.isSafeInteger(sconceGx) ||
          !Number.isSafeInteger(sconceGy) ||
          !Number.isSafeInteger(sconceGx + 1) ||
          !Number.isSafeInteger(sconceGx - 1) ||
          !Number.isSafeInteger(sconceGy + 1) ||
          !Number.isSafeInteger(sconceGy - 1)
        ) {
          continue;
        }
        if (hasRoughSconceCull) {
          const roughSx = originX + (sconceGx + 0.5) * tileSize;
          const roughSy = originY + (sconceGy + 0.5) * tileSize;
          if (
            (Number.isFinite(roughSx) &&
              (roughSx + roughSconceMargin <= 0 || roughSx - roughSconceMargin >= vpW)) ||
            (Number.isFinite(roughSy) &&
              (roughSy + roughSconceMargin <= 0 || roughSy - roughSconceMargin >= vpH))
          ) {
            continue;
          }
        }

        const southY = sconceGy + 1;
        const northY = sconceGy - 1;
        const eastX = sconceGx + 1;
        const westX = sconceGx - 1;
        let hasTarget = false;
        let targetGx = 0;
        let targetGy = 0;
        let targetCellX = 0;
        let targetCellY = 0;
        let targetHasSeal = 0;
        let targetDir = 4; // 0=South, 1=East, 2=West, 3=North

        for (let j = 0; j < cellsLen; j += SEAL_CADENCE_CELL_STRIDE) {
          const candGx = SCRATCH_SEAL_CADENCE_CELLS[j];
          const candGy = SCRATCH_SEAL_CADENCE_CELLS[j + 1];
          const candCellX = SCRATCH_SEAL_CADENCE_CELLS[j + 2];
          const candCellY = SCRATCH_SEAL_CADENCE_CELLS[j + 3];
          const candFlags = SCRATCH_SEAL_CADENCE_CELLS[j + 4];
          const candEffCode = SCRATCH_SEAL_CADENCE_CELLS[j + 5];
          if (
            candGx === undefined ||
            candGy === undefined ||
            candCellX === undefined ||
            candCellY === undefined ||
            candFlags === undefined ||
            candEffCode === undefined ||
            (candFlags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) === 0 ||
            (candFlags & SEAL_CADENCE_FLAG_INLAY_CLAIMED) !== 0 ||
            candEffCode === SEAL_CADENCE_EFF_EXCLUDED
          ) {
            continue;
          }
          let candDir = 4;
          if (candGx === sconceGx && candGy === southY) {
            candDir = 0;
          } else if (targetDir > 1 && candGx === eastX && candGy === sconceGy) {
            candDir = 1;
          } else if (targetDir > 2 && candGx === westX && candGy === sconceGy) {
            candDir = 2;
          } else if (targetDir > 3 && candGx === sconceGx && candGy === northY) {
            candDir = 3;
          }
          if (candDir >= targetDir) {
            continue;
          }
          if (isSealCadencePatrolCenter(candGx, candGy)) {
            continue;
          }
          hasTarget = true;
          targetGx = candGx;
          targetGy = candGy;
          targetCellX = candCellX;
          targetCellY = candCellY;
          targetHasSeal = (candFlags & SEAL_CADENCE_FLAG_HAS_SEAL) !== 0 ? 1 : 0;
          targetDir = candDir;
          if (targetDir === 0) {
            break;
          }
        }

        if (!hasTarget) {
          continue;
        }
        const rx = originX + targetCellX * tileSize;
        const ry = originY + targetCellY * tileSize;
        if (!hasSafeFiniteTileRect(rx, ry, tileSize)) {
          continue;
        }
        const cx = rx + halfTile;
        const cy = ry + halfTile;
        if (
          !Number.isFinite(cx) ||
          !Number.isFinite(cy) ||
          !Number.isFinite(cx - reach) ||
          !Number.isFinite(cx + reach) ||
          !Number.isFinite(cy - reach) ||
          !Number.isFinite(cy + reach)
        ) {
          continue;
        }
        if (
          hasViewportBounds &&
          (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
        ) {
          continue;
        }
        if (
          hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_EMITTERS, targetGx, targetGy) ||
          hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_OVERFLOW, targetGx, targetGy)
        ) {
          continue;
        }
        const targetBuf =
          SCRATCH_SEAL_CADENCE_EMITTERS.length < preAmbientFlatLen
            ? SCRATCH_SEAL_CADENCE_EMITTERS
            : SCRATCH_SEAL_CADENCE_OVERFLOW;
        targetBuf.push(targetGx, targetGy, targetCellX, targetCellY, 0, targetHasSeal);
      }

      if (deduplicate) {
        SCRATCH_SEAL_CADENCE_CLIP_CELLS.length = 0;
      }
    }

    // 4. Sub-Pass 1 Tier 1 (player): visible walkable non-excluded player tile.
    if (
      hasValidPlayer &&
      Number.isSafeInteger(pgx) &&
      Number.isSafeInteger(pgy) &&
      (SCRATCH_SEAL_CADENCE_EMITTERS.length < preAmbientFlatLen ||
        SCRATCH_SEAL_CADENCE_OVERFLOW.length < maxOverflowFlatLen) &&
      !isSealCadencePatrolCenter(pgx, pgy) &&
      !hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_EMITTERS, pgx, pgy) &&
      !hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_OVERFLOW, pgx, pgy)
    ) {
      for (let i = 0; i < cellsLen; i += SEAL_CADENCE_CELL_STRIDE) {
        const gx = SCRATCH_SEAL_CADENCE_CELLS[i];
        const gy = SCRATCH_SEAL_CADENCE_CELLS[i + 1];
        const cellX = SCRATCH_SEAL_CADENCE_CELLS[i + 2];
        const cellY = SCRATCH_SEAL_CADENCE_CELLS[i + 3];
        const flags = SCRATCH_SEAL_CADENCE_CELLS[i + 4];
        const effCode = SCRATCH_SEAL_CADENCE_CELLS[i + 5];
        if (gx !== pgx || gy !== pgy) {
          continue;
        }
        if (
          cellX !== undefined &&
          cellY !== undefined &&
          flags !== undefined &&
          effCode !== undefined &&
          (flags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) !== 0 &&
          (flags & SEAL_CADENCE_FLAG_INLAY_CLAIMED) === 0 &&
          effCode !== SEAL_CADENCE_EFF_EXCLUDED
        ) {
          const rx = originX + cellX * tileSize;
          const ry = originY + cellY * tileSize;
          const cx = rx + halfTile;
          const cy = ry + halfTile;
          const onScreen =
            hasSafeFiniteTileRect(rx, ry, tileSize) &&
            Number.isFinite(cx) &&
            Number.isFinite(cy) &&
            Number.isFinite(cx - reach) &&
            Number.isFinite(cx + reach) &&
            Number.isFinite(cy - reach) &&
            Number.isFinite(cy + reach) &&
            (!hasViewportBounds ||
              (cx + reach > 0 && cx - reach < vpW && cy + reach > 0 && cy - reach < vpH));
          if (onScreen) {
            const hasSeal = (flags & SEAL_CADENCE_FLAG_HAS_SEAL) !== 0 ? 1 : 0;
            const targetBuf =
              SCRATCH_SEAL_CADENCE_EMITTERS.length < preAmbientFlatLen
                ? SCRATCH_SEAL_CADENCE_EMITTERS
                : SCRATCH_SEAL_CADENCE_OVERFLOW;
            targetBuf.push(pgx, pgy, cellX, cellY, 1, hasSeal);
          }
        }
        break;
      }
    }

    // 5. Sub-Pass 1 Tier 2 (ambient): even-parity checkerboard ((gx + gy) & 1) === 0 unmarked
    //    visible walkable room & corridor tiles claiming >= 24 reserved ambient slots first.
    for (
      let i = 0;
      i < cellsLen && SCRATCH_SEAL_CADENCE_EMITTERS.length < maxCadenceFlatLen;
      i += SEAL_CADENCE_CELL_STRIDE
    ) {
      const gx = SCRATCH_SEAL_CADENCE_CELLS[i];
      const gy = SCRATCH_SEAL_CADENCE_CELLS[i + 1];
      const cellX = SCRATCH_SEAL_CADENCE_CELLS[i + 2];
      const cellY = SCRATCH_SEAL_CADENCE_CELLS[i + 3];
      const flags = SCRATCH_SEAL_CADENCE_CELLS[i + 4];
      const effCode = SCRATCH_SEAL_CADENCE_CELLS[i + 5];
      if (
        gx === undefined ||
        gy === undefined ||
        cellX === undefined ||
        cellY === undefined ||
        flags === undefined ||
        effCode === undefined ||
        (flags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) === 0 ||
        (flags & SEAL_CADENCE_FLAG_LANTERN) !== 0 ||
        (flags & SEAL_CADENCE_FLAG_INLAY_CLAIMED) !== 0 ||
        effCode !== SEAL_CADENCE_EFF_NONE
      ) {
        continue;
      }
      if (!Number.isSafeInteger(gx + gy) || ((gx + gy) & 1) !== 0) {
        continue;
      }
      if (isSealCadencePatrolCenter(gx, gy)) {
        continue;
      }
      const rx = originX + cellX * tileSize;
      const ry = originY + cellY * tileSize;
      if (!hasSafeFiniteTileRect(rx, ry, tileSize) || rx + tileSize <= rx || ry + tileSize <= ry) {
        continue;
      }
      const cx = rx + halfTile;
      const cy = ry + halfTile;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cx - reach) ||
        !Number.isFinite(cx + reach) ||
        !Number.isFinite(cy - reach) ||
        !Number.isFinite(cy + reach)
      ) {
        continue;
      }
      if (
        hasViewportBounds &&
        (cx + reach <= 0 || cx - reach >= vpW || cy + reach <= 0 || cy - reach >= vpH)
      ) {
        continue;
      }
      if (
        hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_EMITTERS, gx, gy) ||
        hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_OVERFLOW, gx, gy)
      ) {
        continue;
      }
      SCRATCH_SEAL_CADENCE_EMITTERS.push(gx, gy, cellX, cellY, 2, 0);
    }

    // 6. Backfill stashed overflow focal/sconce/player emitters up to MAX = 32 if fewer than 24 ambient slots filled.
    for (
      let k = 0;
      k < SCRATCH_SEAL_CADENCE_OVERFLOW.length &&
      SCRATCH_SEAL_CADENCE_EMITTERS.length < maxCadenceFlatLen;
      k += SEAL_CADENCE_EMITTER_STRIDE
    ) {
      const ogx = SCRATCH_SEAL_CADENCE_OVERFLOW[k];
      const ogy = SCRATCH_SEAL_CADENCE_OVERFLOW[k + 1];
      const oCellX = SCRATCH_SEAL_CADENCE_OVERFLOW[k + 2];
      const oCellY = SCRATCH_SEAL_CADENCE_OVERFLOW[k + 3];
      const oTier = SCRATCH_SEAL_CADENCE_OVERFLOW[k + 4];
      const oHasSeal = SCRATCH_SEAL_CADENCE_OVERFLOW[k + 5];
      if (
        ogx === undefined ||
        ogy === undefined ||
        oCellX === undefined ||
        oCellY === undefined ||
        oTier === undefined ||
        oHasSeal === undefined
      ) {
        continue;
      }
      if (hasSealCadenceEmitterCoord(SCRATCH_SEAL_CADENCE_EMITTERS, ogx, ogy)) {
        continue;
      }
      SCRATCH_SEAL_CADENCE_EMITTERS.push(ogx, ogy, oCellX, oCellY, oTier, oHasSeal);
    }

    // 7. Precompute Sub-Pass 1 per-emitter center & 4.4s harmonic-breath Pass A1/A2 alphas.
    let hasPassA1Draws = false;
    const emitterLen = SCRATCH_SEAL_CADENCE_EMITTERS.length;
    for (let idx = 0; idx < emitterLen; idx += SEAL_CADENCE_EMITTER_STRIDE) {
      const gx = SCRATCH_SEAL_CADENCE_EMITTERS[idx];
      const gy = SCRATCH_SEAL_CADENCE_EMITTERS[idx + 1];
      const cellX = SCRATCH_SEAL_CADENCE_EMITTERS[idx + 2];
      const cellY = SCRATCH_SEAL_CADENCE_EMITTERS[idx + 3];
      const tier = SCRATCH_SEAL_CADENCE_EMITTERS[idx + 4];
      const hasSeal = SCRATCH_SEAL_CADENCE_EMITTERS[idx + 5];
      if (
        gx === undefined ||
        gy === undefined ||
        cellX === undefined ||
        cellY === undefined ||
        tier === undefined ||
        hasSeal === undefined
      ) {
        continue;
      }
      const rx = originX + cellX * tileSize;
      const ry = originY + cellY * tileSize;
      if (!hasSafeFiniteTileRect(rx, ry, tileSize) || rx + tileSize <= rx || ry + tileSize <= ry) {
        continue;
      }
      const cx = rx + halfTile;
      const cy = ry + halfTile;
      const ex0 = cx - reach;
      const ex1 = cx + reach;
      const ey0 = cy - reach;
      const ey1 = cy + reach;
      if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(ex0) ||
        !Number.isFinite(ex1) ||
        !Number.isFinite(ey0) ||
        !Number.isFinite(ey1)
      ) {
        continue;
      }
      const phaseRad =
        ((hashGridSeed(
          PHASE_SEED_SEAL_COURT_CADENCE,
          PHASE_SEED_SEAL_COURT_CADENCE_STR,
          gx,
          gy,
        ) %
          1000) /
          1000) *
        (Math.PI * 2);
      const breath =
        0.5 - 0.5 * Math.cos(safeT * SEAL_COURT_CADENCE_TWO_PI_OVER_PERIOD + phaseRad);
      const peakA =
        tier === 0
          ? SEAL_COURT_CADENCE_FOCAL_PEAK_A
          : tier === 1
            ? SEAL_COURT_CADENCE_PLAYER_PEAK_A
            : SEAL_COURT_CADENCE_AMBIENT_PEAK_A;
      const peakB =
        tier === 0
          ? SEAL_COURT_CADENCE_FOCAL_PEAK_B
          : tier === 1
            ? SEAL_COURT_CADENCE_PLAYER_PEAK_B
            : SEAL_COURT_CADENCE_AMBIENT_PEAK_B;
      const alphaA = hasSeal === 1 ? 0 : peakA * (0.34 + 0.66 * breath);
      const alphaB = peakB * (0.38 + 0.62 * breath);
      if (!Number.isFinite(alphaA) || !Number.isFinite(alphaB) || alphaB <= 0) {
        continue;
      }
      if (alphaA > 0) {
        hasPassA1Draws = true;
      }
      if (ex0 < unionMinX) unionMinX = ex0;
      if (ex1 > unionMaxX) unionMaxX = ex1;
      if (ey0 < unionMinY) unionMinY = ey0;
      if (ey1 > unionMaxY) unionMaxY = ey1;
      SCRATCH_SEAL_CADENCE_DRAWS.push(cx, cy, alphaA, alphaB, hasSeal);
    }

    const inlayLen = SCRATCH_SEAL_CADENCE_INLAYS.length;
    const cadenceDrawLen = SCRATCH_SEAL_CADENCE_DRAWS.length;
    if (
      (inlayLen === 0 && cadenceDrawLen === 0) ||
      !Number.isFinite(unionMinX) ||
      !Number.isFinite(unionMaxX) ||
      !Number.isFinite(unionMinY) ||
      !Number.isFinite(unionMaxY)
    ) {
      return;
    }

    // 8. Unified single-clip run-merged FoW clip across snapshotted visible walkable tiles.
    let canClip = false;
    try {
      canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
    } catch {
      canClip = false;
    }
    if (canClip) {
      SCRATCH_SEAL_CADENCE_CLIP_CELLS.length = 0;
      for (let j = 0; j < cellsLen; j += SEAL_CADENCE_CELL_STRIDE) {
        const cellX = SCRATCH_SEAL_CADENCE_CELLS[j + 2];
        const cellY = SCRATCH_SEAL_CADENCE_CELLS[j + 3];
        const flags = SCRATCH_SEAL_CADENCE_CELLS[j + 4];
        if (
          cellX === undefined ||
          cellY === undefined ||
          flags === undefined ||
          (flags & SEAL_CADENCE_FLAG_VISIBLE_WALKABLE) === 0
        ) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        if (!hasSafeFiniteTileRect(rx, ry, tileSize)) {
          continue;
        }
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (hasViewportBounds && (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH)) {
          continue;
        }
        if (rxEnd <= unionMinX || rx >= unionMaxX || ryEnd <= unionMinY || ry >= unionMaxY) {
          continue;
        }
        let hitsActive = false;
        for (let k = 0; k < inlayLen; k += SEAL_CADENCE_INLAY_STRIDE) {
          const ix = SCRATCH_SEAL_CADENCE_INLAYS[k];
          const iy = SCRATCH_SEAL_CADENCE_INLAYS[k + 1];
          if (ix === undefined || iy === undefined) {
            continue;
          }
          if (rxEnd > ix && rx < ix + tileSize && ryEnd > iy && ry < iy + tileSize) {
            hitsActive = true;
            break;
          }
        }
        if (!hitsActive) {
          for (let d = 0; d < cadenceDrawLen; d += SEAL_CADENCE_DRAW_STRIDE) {
            const ecx = SCRATCH_SEAL_CADENCE_DRAWS[d];
            const ecy = SCRATCH_SEAL_CADENCE_DRAWS[d + 1];
            if (ecx === undefined || ecy === undefined) {
              continue;
            }
            if (
              rxEnd > ecx - reach &&
              rx < ecx + reach &&
              ryEnd > ecy - reach &&
              ry < ecy + reach
            ) {
              hitsActive = true;
              break;
            }
          }
        }
        if (!hitsActive) {
          continue;
        }
        SCRATCH_SEAL_CADENCE_CLIP_CELLS.push(cellY, cellX, rx, ry);
      }
      if (SCRATCH_SEAL_CADENCE_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_SEAL_CADENCE_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const emittedClipRects = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_SEAL_CADENCE_CLIP_CELLS,
          tileSize,
        );
        if (emittedClipRects === 0) {
          return;
        }
        ctx.clip();
      }

      safeSetLineDash(ctx, EMPTY_LINE_DASH);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';

      // Sub-Pass 2: 3x3 Special-Room Framing Aprons & Twin Inlaid Rails batched by markerCode (1..6)
      // (<= 1 fillStyle + <= 1 strokeStyle per active room type, strictly inside [0.06, 0.94], 0 arc()).
      if (inlayLen > 0) {
        ctx.lineWidth = inlayRailLw;
        for (let code = 1; code <= 6; code += 1) {
          if ((activeInlayMask & (1 << code)) === 0) {
            continue;
          }
          const apronHex = SEAL_CADENCE_INLAY_APRON_HEXES[code];
          const railHex = SEAL_CADENCE_INLAY_RAIL_HEXES[code];
          if (apronHex === undefined || railHex === undefined || apronHex.length === 0) {
            continue;
          }

          ctx.fillStyle = apronHex;
          for (let k = 0; k < inlayLen; k += SEAL_CADENCE_INLAY_STRIDE) {
            if (SCRATCH_SEAL_CADENCE_INLAYS[k + 2] !== code) {
              continue;
            }
            const ix = SCRATCH_SEAL_CADENCE_INLAYS[k];
            const iy = SCRATCH_SEAL_CADENCE_INLAYS[k + 1];
            const relDx = SCRATCH_SEAL_CADENCE_INLAYS[k + 3];
            const relDy = SCRATCH_SEAL_CADENCE_INLAYS[k + 4];
            const apronAlpha = SCRATCH_SEAL_CADENCE_INLAYS[k + 5];
            if (
              ix === undefined ||
              iy === undefined ||
              relDx === undefined ||
              relDy === undefined ||
              apronAlpha === undefined
            ) {
              continue;
            }
            writeSafeGlobalAlpha(ctx, baseAlpha * apronAlpha);
            ctx.beginPath();
            if (relDx === 0 || relDy === 0) {
              sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.06);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.06);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.54);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.66, 0.54);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.66, 0.58);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.34, 0.58);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.34, 0.54);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.54);
              ctx.closePath();
            } else {
              sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.06);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.54, 0.06);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.54, 0.4);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.4, 0.54);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.54);
              ctx.closePath();
            }
            ctx.fill();
          }

          ctx.strokeStyle = railHex;
          for (let k = 0; k < inlayLen; k += SEAL_CADENCE_INLAY_STRIDE) {
            if (SCRATCH_SEAL_CADENCE_INLAYS[k + 2] !== code) {
              continue;
            }
            const ix = SCRATCH_SEAL_CADENCE_INLAYS[k];
            const iy = SCRATCH_SEAL_CADENCE_INLAYS[k + 1];
            const relDx = SCRATCH_SEAL_CADENCE_INLAYS[k + 3];
            const relDy = SCRATCH_SEAL_CADENCE_INLAYS[k + 4];
            const railAlpha = SCRATCH_SEAL_CADENCE_INLAYS[k + 6];
            if (
              ix === undefined ||
              iy === undefined ||
              relDx === undefined ||
              relDy === undefined ||
              railAlpha === undefined
            ) {
              continue;
            }
            writeSafeGlobalAlpha(ctx, baseAlpha * railAlpha);
            ctx.beginPath();
            if (relDx === 0 || relDy === 0) {
              sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.14);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.14);
              sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.48);
              sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.48);
            } else {
              sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.14);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.14, 0.14);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.14, 0.06);
              sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.48);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.38, 0.48);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.48, 0.38);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.48, 0.06);
              sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.14, 0.14);
              sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.43, 0.43);
            }
            ctx.stroke();
          }
        }
      }

      // Sub-Pass 1: Warm-Bronze Seal-Grid Cadence (Pass A1 well #2B1603 + Pass A2 bezel/L-brackets #351B03).
      if (cadenceDrawLen > 0) {
        if (hasPassA1Draws) {
          ctx.fillStyle = SEAL_COURT_CADENCE_WELL;
          for (let d = 0; d < cadenceDrawLen; d += SEAL_CADENCE_DRAW_STRIDE) {
            const cx = SCRATCH_SEAL_CADENCE_DRAWS[d];
            const cy = SCRATCH_SEAL_CADENCE_DRAWS[d + 1];
            const alphaA = SCRATCH_SEAL_CADENCE_DRAWS[d + 2];
            const hasSeal = SCRATCH_SEAL_CADENCE_DRAWS[d + 4];
            if (
              cx === undefined ||
              cy === undefined ||
              alphaA === undefined ||
              alphaA <= 0 ||
              hasSeal === 1
            ) {
              continue;
            }
            writeSafeGlobalAlpha(ctx, baseAlpha * alphaA);
            ctx.beginPath();
            ctx.moveTo(cx - halfExtentA + chamferA, cy - halfExtentA);
            ctx.lineTo(cx + halfExtentA - chamferA, cy - halfExtentA);
            ctx.lineTo(cx + halfExtentA, cy - halfExtentA + chamferA);
            ctx.lineTo(cx + halfExtentA, cy + halfExtentA - chamferA);
            ctx.lineTo(cx + halfExtentA - chamferA, cy + halfExtentA);
            ctx.lineTo(cx - halfExtentA + chamferA, cy + halfExtentA);
            ctx.lineTo(cx - halfExtentA, cy + halfExtentA - chamferA);
            ctx.lineTo(cx - halfExtentA, cy - halfExtentA + chamferA);
            ctx.closePath();
            ctx.fill();
          }
        }

        ctx.lineWidth = cadenceLineWidth;
        ctx.strokeStyle = SEAL_COURT_CADENCE_FILLET;
        for (let d = 0; d < cadenceDrawLen; d += SEAL_CADENCE_DRAW_STRIDE) {
          const cx = SCRATCH_SEAL_CADENCE_DRAWS[d];
          const cy = SCRATCH_SEAL_CADENCE_DRAWS[d + 1];
          const alphaB = SCRATCH_SEAL_CADENCE_DRAWS[d + 3];
          const hasSeal = SCRATCH_SEAL_CADENCE_DRAWS[d + 4];
          if (cx === undefined || cy === undefined || alphaB === undefined || alphaB <= 0) {
            continue;
          }
          writeSafeGlobalAlpha(ctx, baseAlpha * alphaB);
          ctx.beginPath();
          ctx.moveTo(cx - halfExtentB + chamferB, cy - halfExtentB);
          ctx.lineTo(cx + halfExtentB - chamferB, cy - halfExtentB);
          ctx.lineTo(cx + halfExtentB, cy - halfExtentB + chamferB);
          ctx.lineTo(cx + halfExtentB, cy + halfExtentB - chamferB);
          ctx.lineTo(cx + halfExtentB - chamferB, cy + halfExtentB);
          ctx.lineTo(cx - halfExtentB + chamferB, cy + halfExtentB);
          ctx.lineTo(cx - halfExtentB, cy + halfExtentB - chamferB);
          ctx.lineTo(cx - halfExtentB, cy - halfExtentB + chamferB);
          ctx.closePath();
          if (drawStampBrackets && hasSeal === 0) {
            ctx.moveTo(cx - stampOut, cy - stampIn);
            ctx.lineTo(cx - stampOut, cy - stampOut);
            ctx.lineTo(cx - stampIn, cy - stampOut);
            ctx.moveTo(cx + stampIn, cy - stampOut);
            ctx.lineTo(cx + stampOut, cy - stampOut);
            ctx.lineTo(cx + stampOut, cy - stampIn);
            ctx.moveTo(cx + stampOut, cy + stampIn);
            ctx.lineTo(cx + stampOut, cy + stampOut);
            ctx.lineTo(cx + stampIn, cy + stampOut);
            ctx.moveTo(cx - stampIn, cy + stampOut);
            ctx.lineTo(cx - stampOut, cy + stampOut);
            ctx.lineTo(cx - stampOut, cy + stampIn);
          }
          ctx.stroke();
        }
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
  } finally {
    SCRATCH_SEAL_CADENCE_CELLS.length = 0;
    SCRATCH_SEAL_CADENCE_DEDUP_INDEX.clear();
    if (SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.length > 0) {
      resetSealCadenceGridNeighborCache();
    }
    SCRATCH_SEAL_CADENCE_NEIGHBOR_CELLS.length = 0;
    SCRATCH_SEAL_CADENCE_NEIGHBOR_INDEX.clear();
    SCRATCH_SEAL_CADENCE_PATROL_CENTERS.length = 0;
    SCRATCH_SEAL_CADENCE_INLAYS.length = 0;
    SCRATCH_SEAL_CADENCE_EMITTERS.length = 0;
    SCRATCH_SEAL_CADENCE_OVERFLOW.length = 0;
    SCRATCH_SEAL_CADENCE_DRAWS.length = 0;
    SCRATCH_SEAL_CADENCE_CLIP_CELLS.length = 0;
  }
}

function isChamberFramingAnchorMarker(marker: unknown): marker is ChamberFramingRoomMarker {
  return marker === 'secret' || isFramedSpecialRoomMarker(marker);
}

/**
 * Returns 2F/4F/5F chamber-framing priority & batch code (1..7) aligned with Pass 1
 * `getFramedSpecialRoomPriority` plus 7th anchor `secret` at bottom:
 * `boss(7) > elite(6) > vault(5) > altar(4) > sanctuary(3) > relic(2) > secret(1)`.
 */
function getChamberFramingCode(marker: ChamberFramingRoomMarker): number {
  switch (marker) {
    case 'boss':
      return CHAMBER_FRAMING_CODE_BOSS;
    case 'elite':
      return CHAMBER_FRAMING_CODE_ELITE;
    case 'vault':
      return CHAMBER_FRAMING_CODE_VAULT;
    case 'altar':
      return CHAMBER_FRAMING_CODE_ALTAR;
    case 'sanctuary':
      return CHAMBER_FRAMING_CODE_SANCTUARY;
    case 'relic':
      return CHAMBER_FRAMING_CODE_RELIC;
    case 'secret':
      return CHAMBER_FRAMING_CODE_SECRET;
    default:
      return CHAMBER_FRAMING_CODE_NONE;
  }
}

/**
 * Resolves 2F/4F/5F framing code (0..7) matching Pass 1 `resolveEffectiveFramingMarker`
 * precedence: checks explicit `framingMarker` BEFORE falling back to `marker`.
 */
function resolveChamberFramingCode(
  rawMarker: unknown,
  rawFramingMarker: unknown,
): number {
  if (isFramedSpecialRoomMarker(rawFramingMarker)) {
    return getChamberFramingCode(rawFramingMarker);
  }
  if (isChamberFramingAnchorMarker(rawMarker)) {
    return getChamberFramingCode(rawMarker);
  }
  return CHAMBER_FRAMING_CODE_NONE;
}

function packChamberFramingSnapshotFlags(flags: number, framingCode: number): number {
  let packed = framingCode & CHAMBER_FRAMING_NB_CODE_MASK;
  if ((flags & CHAMBER_FRAMING_FLAG_REVEALED_WALKABLE) !== 0) {
    packed |= CHAMBER_FRAMING_NB_REVEALED_WALKABLE;
  }
  if ((flags & CHAMBER_FRAMING_FLAG_KNOWN_WALL) !== 0) {
    packed |= CHAMBER_FRAMING_NB_KNOWN_WALL;
  }
  if ((flags & CHAMBER_FRAMING_FLAG_PRESENT_NON_WALL) !== 0) {
    packed |= CHAMBER_FRAMING_NB_PRESENT_NON_WALL;
  }
  if ((flags & CHAMBER_FRAMING_FLAG_VISIBLE_WALKABLE) !== 0) {
    packed |= CHAMBER_FRAMING_NB_VISIBLE_WALKABLE;
  }
  return packed;
}

function resetChamberFramingGridNeighborCache(): void {
  for (let t = 0; t < SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED.length; t += 1) {
    const touchedIdx = SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED[t];
    if (touchedIdx !== undefined) {
      SCRATCH_CHAMBER_FRAMING_GRID_NB_CACHE[touchedIdx] = 0;
    }
  }
  SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED.length = 0;
}

/**
 * Packs a neighbor cell's revealed-walkable / known-wall / framingCode state single-read
 * inside `try/catch`. Only `walkable === true && (fog === 'visible' || fog === 'explored')`
 * can emit an anchor framing code (never unrevealed cracked secret walls or hidden cells).
 */
function packChamberFramingRawNeighborState(cell: DungeonRenderCell | undefined): number {
  if (cell === undefined || cell === null || typeof cell !== 'object') {
    return 0;
  }
  try {
    const walkable: unknown = cell.walkable;
    const fog: unknown = cell.fog;
    const isRevealed = fog === 'visible' || fog === 'explored';
    if (walkable === false && isRevealed) {
      return CHAMBER_FRAMING_NB_KNOWN_WALL;
    }
    if (walkable === true && isRevealed) {
      const rawMarker: unknown = cell.marker;
      const rawFramingMarker: unknown = cell.framingMarker;
      const framingCode = resolveChamberFramingCode(rawMarker, rawFramingMarker);
      return (
        framingCode |
        CHAMBER_FRAMING_NB_REVEALED_WALKABLE |
        CHAMBER_FRAMING_NB_PRESENT_NON_WALL |
        (fog === 'visible' ? CHAMBER_FRAMING_NB_VISIBLE_WALKABLE : 0)
      );
    }
    return CHAMBER_FRAMING_NB_PRESENT_NON_WALL;
  } catch {
    return 0;
  }
}

function lookupChamberFramingNeighborState(
  gx: number,
  gy: number,
  cellX: number,
  cellY: number,
  dx: number,
  dy: number,
  safeGridCells: ReadonlyArray<DungeonRenderCell | undefined> | null,
  gridWidth: number,
  gridHeight: number,
  useGridNbCache: boolean,
  validCellLookup: AnyCellLookup | null,
  useAllCellsMap: boolean,
  useStandaloneDedupMap: boolean,
  deduplicate: boolean,
): number {
  const nx = gx + dx;
  const ny = gy + dy;
  if (!Number.isSafeInteger(nx) || !Number.isSafeInteger(ny)) {
    return 0;
  }
  if (safeGridCells !== null) {
    if (nx < 0 || nx >= gridWidth || ny < 0 || ny >= gridHeight) {
      return 0;
    }
    const gridIdx = ny * gridWidth + nx;
    if (useGridNbCache) {
      const cached = SCRATCH_CHAMBER_FRAMING_GRID_NB_CACHE[gridIdx];
      if (cached !== undefined && cached !== 0) {
        return cached - 1;
      }
      let packed = 0;
      try {
        packed = packChamberFramingRawNeighborState(safeGridCells[gridIdx]);
      } catch {
        packed = 0;
      }
      SCRATCH_CHAMBER_FRAMING_GRID_NB_CACHE[gridIdx] = packed + 1;
      SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED.push(gridIdx);
      return packed;
    }
    const cacheKey = packCellCoord(nx, ny);
    const cachedSlot = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.get(cacheKey);
    if (cachedSlot !== undefined) {
      return SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS[cachedSlot] ?? 0;
    }
    let packed = 0;
    try {
      packed = packChamberFramingRawNeighborState(safeGridCells[gridIdx]);
    } catch {
      packed = 0;
    }
    const slotIdx = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length;
    SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.set(cacheKey, slotIdx);
    SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.push(packed);
    return packed;
  }
  if (validCellLookup !== null) {
    const fx = cellX + dx;
    const fy = cellY + dy;
    const hasFiniteExact = Number.isFinite(fx) && Number.isFinite(fy);
    if (deduplicate) {
      const dedupSlot = SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.get(packCellCoord(nx, ny));
      if (dedupSlot !== undefined) {
        const dCellX = SCRATCH_CHAMBER_FRAMING_CELLS[dedupSlot + 2];
        const dCellY = SCRATCH_CHAMBER_FRAMING_CELLS[dedupSlot + 3];
        const dFlags = SCRATCH_CHAMBER_FRAMING_CELLS[dedupSlot + 4];
        const dFraming = SCRATCH_CHAMBER_FRAMING_CELLS[dedupSlot + 5];
        if (
          dFlags !== undefined &&
          dFraming !== undefined &&
          ((hasFiniteExact && dCellX === fx && dCellY === fy) || (fx === nx && fy === ny))
        ) {
          return packChamberFramingSnapshotFlags(dFlags, dFraming);
        }
      }
    }
    const cacheKey = hasFiniteExact ? packCellCoord(fx, fy) : packCellCoord(nx, ny);
    const cachedSlot = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.get(cacheKey);
    if (cachedSlot !== undefined) {
      return SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS[cachedSlot] ?? 0;
    }
    let found: DungeonRenderCell | undefined;
    if (hasFiniteExact) {
      found = getCellFromLookup(validCellLookup, fx, fy);
    }
    if (found === undefined && (cellX !== gx || cellY !== gy)) {
      const intKey = packCellCoord(nx, ny);
      if (deduplicate) {
        const intDedupSlot = SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.get(intKey);
        if (intDedupSlot !== undefined) {
          const dFlags = SCRATCH_CHAMBER_FRAMING_CELLS[intDedupSlot + 4];
          const dFraming = SCRATCH_CHAMBER_FRAMING_CELLS[intDedupSlot + 5];
          if (dFlags !== undefined && dFraming !== undefined) {
            const dPacked = packChamberFramingSnapshotFlags(dFlags, dFraming);
            const fSlot = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length;
            SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.set(cacheKey, fSlot);
            SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.push(dPacked);
            return dPacked;
          }
        }
      }
      const intCachedSlot = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.get(intKey);
      if (intCachedSlot !== undefined) {
        SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.set(cacheKey, intCachedSlot);
        return SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS[intCachedSlot] ?? 0;
      }
      found = getCellFromLookup(validCellLookup, nx, ny);
      const packed = packChamberFramingRawNeighborState(found);
      const slotIdx = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length;
      SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.set(intKey, slotIdx);
      SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.set(cacheKey, slotIdx);
      SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.push(packed);
      return packed;
    }
    const packed = packChamberFramingRawNeighborState(found);
    const slotIdx = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length;
    SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.set(cacheKey, slotIdx);
    SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.push(packed);
    return packed;
  }
  if (useAllCellsMap) {
    const intKey = packCellCoord(nx, ny);
    if (deduplicate) {
      const dedupSlot = SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.get(intKey);
      if (dedupSlot !== undefined) {
        const dFlags = SCRATCH_CHAMBER_FRAMING_CELLS[dedupSlot + 4];
        const dFraming = SCRATCH_CHAMBER_FRAMING_CELLS[dedupSlot + 5];
        if (dFlags !== undefined && dFraming !== undefined) {
          return packChamberFramingSnapshotFlags(dFlags, dFraming);
        }
      }
    }
    const slot = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.get(intKey);
    if (slot === undefined) {
      return 0;
    }
    return SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS[slot] ?? 0;
  }
  if (useStandaloneDedupMap) {
    const slot = SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.get(packCellCoord(nx, ny));
    if (slot === undefined) {
      return 0;
    }
    const nFlags = SCRATCH_CHAMBER_FRAMING_CELLS[slot + 4];
    const nFraming = SCRATCH_CHAMBER_FRAMING_CELLS[slot + 5];
    if (nFlags === undefined || nFraming === undefined) {
      return 0;
    }
    return packChamberFramingSnapshotFlags(nFlags, nFraming);
  }
  return 0;
}

function isChamberFramingInferredCorridor(
  gx: number,
  gy: number,
  cellX: number,
  cellY: number,
  northState: number,
  southState: number,
  westState: number,
  eastState: number,
  safeGridCells: ReadonlyArray<DungeonRenderCell | undefined> | null,
  gridWidth: number,
  gridHeight: number,
  useGridNbCache: boolean,
  validCellLookup: AnyCellLookup | null,
  useAllCellsMap: boolean,
  useStandaloneDedupMap: boolean,
  deduplicate: boolean,
): boolean {
  const hasNS =
    (northState & CHAMBER_FRAMING_NB_KNOWN_WALL) !== 0 &&
    (southState & CHAMBER_FRAMING_NB_KNOWN_WALL) !== 0;
  const hasWE =
    (westState & CHAMBER_FRAMING_NB_KNOWN_WALL) !== 0 &&
    (eastState & CHAMBER_FRAMING_NB_KNOWN_WALL) !== 0;
  if (hasNS === hasWE) {
    return false;
  }
  const nwState = lookupChamberFramingNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    -1,
    -1,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const neState = lookupChamberFramingNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    1,
    -1,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const swState = lookupChamberFramingNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    -1,
    1,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const seState = lookupChamberFramingNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    1,
    1,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  if (hasNS) {
    const n2State = lookupChamberFramingNeighborState(
      gx,
      gy,
      cellX,
      cellY,
      0,
      -2,
      safeGridCells,
      gridWidth,
      gridHeight,
      useGridNbCache,
      validCellLookup,
      useAllCellsMap,
      useStandaloneDedupMap,
      deduplicate,
    );
    const s2State = lookupChamberFramingNeighborState(
      gx,
      gy,
      cellX,
      cellY,
      0,
      2,
      safeGridCells,
      gridWidth,
      gridHeight,
      useGridNbCache,
      validCellLookup,
      useAllCellsMap,
      useStandaloneDedupMap,
      deduplicate,
    );
    const northPillar =
      (nwState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0 &&
      (neState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0 &&
      (n2State & CHAMBER_FRAMING_NB_PRESENT_NON_WALL) !== 0;
    const southPillar =
      (swState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0 &&
      (seState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0 &&
      (s2State & CHAMBER_FRAMING_NB_PRESENT_NON_WALL) !== 0;
    if (northPillar || southPillar) {
      return false;
    }
    return true;
  }
  const w2State = lookupChamberFramingNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    -2,
    0,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const e2State = lookupChamberFramingNeighborState(
    gx,
    gy,
    cellX,
    cellY,
    2,
    0,
    safeGridCells,
    gridWidth,
    gridHeight,
    useGridNbCache,
    validCellLookup,
    useAllCellsMap,
    useStandaloneDedupMap,
    deduplicate,
  );
  const westPillar =
    (nwState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0 &&
    (swState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0 &&
    (w2State & CHAMBER_FRAMING_NB_PRESENT_NON_WALL) !== 0;
  const eastPillar =
    (neState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0 &&
    (seState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0 &&
    (e2State & CHAMBER_FRAMING_NB_PRESENT_NON_WALL) !== 0;
  if (westPillar || eastPillar) {
    return false;
  }
  return true;
}

function isChamberFramingTileFlooded(
  mask: ReadonlyArray<boolean>,
  gx: number,
  gy: number,
  gridWidth: number,
  gridHeight: number,
): boolean {
  if (gx < 0 || gx >= gridWidth || gy < 0 || gy >= gridHeight) {
    return false;
  }
  const idx = gy * gridWidth + gx;
  try {
    return mask[idx] === true;
  } catch {
    return true;
  }
}

function traceChamberFramingApronPath(
  ctx: CanvasRenderingContext2D,
  floor: ChamberFramingFloor,
  relDx: number,
  relDy: number,
  ix: number,
  iy: number,
  tileSize: number,
): void {
  const isCardinal = relDx === 0 || relDy === 0;
  if (floor === 2) {
    if (isCardinal) {
      // 2F 12v fractured limestone stele-terrace cardinal apron
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.06);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.06);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.34);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.82, 0.34);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.82, 0.52);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.58, 0.52);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.54, 0.44);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.46, 0.44);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.42, 0.52);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.18, 0.52);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.18, 0.34);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.34);
      ctx.closePath();
    } else {
      // 2F 8v double-stepped corner stair
      sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.06);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.56, 0.06);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.56, 0.22);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.4, 0.22);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.4, 0.4);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.22, 0.4);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.22, 0.56);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.56);
      ctx.closePath();
    }
    return;
  }
  if (floor === 4) {
    if (isCardinal) {
      // 4F 6v chamfered dry-weir trapezoidal bulkhead
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.06);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.06);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.26);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.76, 0.5);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.5);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.26);
      ctx.closePath();
    } else {
      // 4F 5v 45deg weir deflector corner
      sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.06);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.56, 0.06);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.56, 0.2);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.2, 0.56);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.56);
      ctx.closePath();
    }
    return;
  }
  if (isCardinal) {
    // 5F 8v 5-facet harmonic-chime octant prow
    sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.06);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.06);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.24);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.8, 0.44);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.62, 0.54);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.38, 0.54);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.2, 0.44);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.24);
    ctx.closePath();
  } else {
    // 5F 6v 3-facet octant wedge
    sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.06);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.56, 0.06);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.52, 0.24);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.4, 0.4);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.52);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.56);
    ctx.closePath();
  }
}

function traceChamberFramingRailPath(
  ctx: CanvasRenderingContext2D,
  floor: ChamberFramingFloor,
  relDx: number,
  relDy: number,
  ix: number,
  iy: number,
  tileSize: number,
): void {
  const isCardinal = relDx === 0 || relDy === 0;
  if (floor === 2) {
    if (isCardinal) {
      // 2F chipped split lintel + stepped terrace bar + twin epitaph brackets
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.14);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.44, 0.14);
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.56, 0.14);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.94, 0.14);
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.14, 0.28);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.28);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.44);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.76, 0.44);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.76, 0.28);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.86, 0.28);
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.38, 0.2);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.34, 0.2);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.34, 0.36);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.38, 0.36);
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.62, 0.2);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.66, 0.2);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.66, 0.36);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.62, 0.36);
    } else {
      // 2F double-stepped stair rail + chisel mark
      sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.46);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.16, 0.46);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.16, 0.32);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.32, 0.32);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.32, 0.16);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.46, 0.16);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.46, 0.06);
      sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.12, 0.12);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.24);
    }
    return;
  }
  if (floor === 4) {
    if (isCardinal) {
      // 4F twin sluice-lock tracks + 3 perpendicular sluice cleats
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.08, 0.15);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.92, 0.15);
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.41);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.76, 0.41);
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.3, 0.15);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.3, 0.41);
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.5, 0.15);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.5, 0.41);
      sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.7, 0.15);
      sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.7, 0.41);
    } else {
      // 4F outer + inner 45deg sluice-lock elbows
      sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.46);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.16, 0.46);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.46, 0.16);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.46, 0.06);
      sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.06, 0.24);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.14, 0.24);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.14);
      sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.06);
    }
    return;
  }
  if (isCardinal) {
    // 5F inner chime collar + faceted octant rib + twin tuning-fork prongs
    sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.12, 0.14);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.88, 0.14);
    sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.14, 0.24);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.26, 0.38);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.41, 0.46);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.59, 0.46);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.74, 0.38);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.86, 0.24);
    sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.42, 0.14);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.42, 0.36);
    sealCadenceMoveCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.58, 0.14);
    sealCadenceLineCardinal(ctx, relDx, relDy, ix, iy, tileSize, 0.58, 0.36);
  } else {
    // 5F inner faceted octant rib + diagonal Y-prong
    sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.1, 0.46);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.24, 0.42);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.34, 0.34);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.42, 0.24);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.46, 0.1);
    sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.1, 0.1);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.22, 0.22);
    sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.22, 0.22);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.34, 0.2);
    sealCadenceMoveCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.22, 0.22);
    sealCadenceLineCorner(ctx, relDx, relDy, ix, iy, tileSize, 0.2, 0.34);
  }
}

/**
 * Renders 2F/4F/5F Pass 2a-chamber-framing 3x3 architectural aprons & inlaid rails for all
 * 6 framed special room types plus revealed walkable `'secret'` chambers (`ts >= 16`, cap 48).
 * Skips flooded 4F cells pre-cap, uses pure polygonal paths (0 `arc()`, 0 `'lighter'`,
 * 0 `withAlpha()`, single run-merged FoW clip, zero per-frame heap allocations).
 */
export function drawSpecialRoomChamberFramingOverlay(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: ReadonlyArray<DungeonRenderCell>,
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  timeSec: number,
  viewportWidth?: number,
  viewportHeight?: number,
  gridCells?: ReadonlyArray<DungeonRenderCell | undefined> | null,
  gridWidth?: number,
  gridHeight?: number,
  cellLookup?: ReadonlyMap<string, DungeonRenderCell> | null,
  allCells?: ReadonlyArray<DungeonRenderCell> | null,
  corrodeTideMask?: ReadonlyArray<boolean> | null,
): void {
  drawSpecialRoomChamberFramingOverlayInternal(
    ctx,
    visibleWalkableCells,
    originX,
    originY,
    tileSize,
    theme,
    timeSec,
    viewportWidth,
    viewportHeight,
    gridCells ?? null,
    gridWidth ?? 0,
    gridHeight ?? 0,
    sanitizePublicCellLookup(cellLookup),
    allCells ?? null,
    corrodeTideMask ?? null,
    true,
  );
}

function drawSpecialRoomChamberFramingOverlayInternal(
  ctx: CanvasRenderingContext2D,
  visibleWalkableCells: ReadonlyArray<DungeonRenderCell>,
  originX: number,
  originY: number,
  tileSize: number,
  theme: FloorThemeSpec,
  timeSec: number,
  viewportWidth: number | undefined,
  viewportHeight: number | undefined,
  gridCells: ReadonlyArray<DungeonRenderCell | undefined> | null,
  gridWidth: number,
  gridHeight: number,
  cellLookup: AnyCellLookup | null,
  allCells: ReadonlyArray<DungeonRenderCell> | null,
  corrodeTideMask: ReadonlyArray<boolean> | null,
  deduplicate: boolean,
  exploredWalkableCells: ReadonlyArray<DungeonRenderCell> | null = null,
): void {
  let hasRequiredCtx = false;
  try {
    hasRequiredCtx = hasBasicCanvasCtx(ctx) && typeof ctx.closePath === 'function';
  } catch {
    return;
  }
  if (!hasRequiredCtx || theme === null || theme === undefined || typeof theme !== 'object') {
    return;
  }
  let themeFloor: unknown;
  try {
    themeFloor = theme.floor;
  } catch {
    return;
  }
  if (themeFloor !== 2 && themeFloor !== 4 && themeFloor !== 5) {
    return;
  }
  if (
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(tileSize) ||
    tileSize < 16 ||
    !Number.isFinite(tileSize * 100)
  ) {
    return;
  }

  const visibleLen = readSafeCellListLength(visibleWalkableCells);
  if (visibleLen === 0) {
    return;
  }

  if (
    viewportWidth !== undefined &&
    (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth) || viewportWidth <= 0)
  ) {
    return;
  }
  if (
    viewportHeight !== undefined &&
    (typeof viewportHeight !== 'number' || !Number.isFinite(viewportHeight) || viewportHeight <= 0)
  ) {
    return;
  }
  const hasViewportBounds = viewportWidth !== undefined && viewportHeight !== undefined;
  const vpW = hasViewportBounds ? viewportWidth : 0;
  const vpH = hasViewportBounds ? viewportHeight : 0;

  const scale = tileSize / TILE_METRICS.size;
  const scaledRailLw = 1.45 * scale;
  const railLw = Number.isFinite(scaledRailLw)
    ? Math.min(Math.max(0.95, scaledRailLw), tileSize * 0.05)
    : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(scale) || !Number.isFinite(railLw) || railLw <= 0) {
    return;
  }

  const hasValidDims =
    Number.isInteger(gridWidth) &&
    Number.isInteger(gridHeight) &&
    gridWidth > 0 &&
    gridHeight > 0 &&
    Number.isSafeInteger(gridWidth * gridHeight);
  let validCorrodeTideMask: ReadonlyArray<boolean> | null = null;
  if (themeFloor === 4 && corrodeTideMask !== null && corrodeTideMask !== undefined) {
    if (typeof corrodeTideMask !== 'object') {
      return;
    }
    let maskLen: unknown = 0;
    try {
      maskLen = corrodeTideMask.length;
    } catch {
      return;
    }
    if (
      hasValidDims &&
      typeof maskLen === 'number' &&
      Number.isSafeInteger(maskLen) &&
      maskLen >= gridWidth * gridHeight
    ) {
      validCorrodeTideMask = corrodeTideMask;
    }
  }

  const baseAlpha = readSafeGlobalAlpha(ctx);
  if (baseAlpha <= 0) {
    return;
  }

  const safeT = normalizeTime(timeSec);
  const floor: ChamberFramingFloor = themeFloor;
  const phaseSeedHash =
    floor === 2
      ? PHASE_SEED_CHAMBER_FRAMING_F2
      : floor === 4
        ? PHASE_SEED_CHAMBER_FRAMING_F4
        : PHASE_SEED_CHAMBER_FRAMING_F5;
  const phaseSeedStr =
    floor === 2
      ? PHASE_SEED_CHAMBER_FRAMING_F2_STR
      : floor === 4
        ? PHASE_SEED_CHAMBER_FRAMING_F4_STR
        : PHASE_SEED_CHAMBER_FRAMING_F5_STR;
  const apronHexes =
    floor === 2
      ? CHAMBER_FRAMING_F2_APRON_HEXES
      : floor === 4
        ? CHAMBER_FRAMING_F4_APRON_HEXES
        : CHAMBER_FRAMING_F5_APRON_HEXES;
  const railHexes =
    floor === 2
      ? CHAMBER_FRAMING_F2_RAIL_HEXES
      : floor === 4
        ? CHAMBER_FRAMING_F4_RAIL_HEXES
        : CHAMBER_FRAMING_F5_RAIL_HEXES;

  const safeGridCells = hasSafeGridCells(gridCells, gridWidth, gridHeight) ? gridCells : null;
  const useGridNbCache =
    safeGridCells !== null && gridWidth * gridHeight <= MAX_CHAMBER_FRAMING_DIRECT_GRID_CELLS;
  const validCellLookup: AnyCellLookup | null =
    safeGridCells === null ? resolveSafeCellLookup(cellLookup) : null;
  const allCellsLen =
    safeGridCells === null &&
    validCellLookup === null &&
    !(deduplicate && allCells === visibleWalkableCells)
      ? readSafeCellListLength(allCells)
      : 0;
  const useAllCellsMap = safeGridCells === null && validCellLookup === null && allCellsLen > 0;
  const useStandaloneDedupMap =
    safeGridCells === null && validCellLookup === null && !useAllCellsMap && deduplicate;
  const useNeighborMapCache =
    useAllCellsMap || validCellLookup !== null || (safeGridCells !== null && !useGridNbCache);

  SCRATCH_CHAMBER_FRAMING_CELLS.length = 0;
  if (deduplicate) {
    SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.clear();
  }
  if (SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED.length > 0) {
    resetChamberFramingGridNeighborCache();
  }
  SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length = 0;
  if (useNeighborMapCache) {
    SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.clear();
  }
  SCRATCH_CHAMBER_FRAMING_DRAWS.length = 0;
  SCRATCH_CHAMBER_FRAMING_CLIP_CELLS.length = 0;

  const maxDrawFlatLen = MAX_CHAMBER_FRAMING_TILES * CHAMBER_FRAMING_DRAW_STRIDE;

  try {
    // 0. Single-read TOCTOU-safe snapshot of visibleWalkableCells into flat stride-6
    //    SCRATCH_CHAMBER_FRAMING_CELLS ([gx, gy, cellX, cellY, flags, framingCode]).
    //    Defer Map.prototype.set dedup/neighbor indexing until we confirm at least one eligible
    //    target AND at least one possible anchor exist (guaranteeing 0 Map.set on anchorless
    //    steady-state !hasValidGrid frames).
    let hasEligibleTarget = false;
    let hasVisibleAnchor = false;
    for (let i = 0; i < visibleLen; i += 1) {
      let cell: DungeonRenderCell | undefined;
      let cellX = Number.NaN;
      let cellY = Number.NaN;
      try {
        const raw = visibleWalkableCells[i];
        if (raw === undefined || raw === null || typeof raw !== 'object') {
          continue;
        }
        cell = raw;
        cellX = raw.x;
        cellY = raw.y;
      } catch {
        continue;
      }
      if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
        continue;
      }
      const gx = Math.round(cellX) + 0;
      const gy = Math.round(cellY) + 0;
      if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy)) {
        continue;
      }

      let flags = 0;
      let framingCode = CHAMBER_FRAMING_CODE_NONE;
      try {
        const walkable: unknown = cell.walkable;
        const fog: unknown = cell.fog;
        const rawMarker: unknown = cell.marker;
        const rawFramingMarker: unknown = cell.framingMarker;
        const rawIsCorridor: unknown = cell.isCorridor;
        const rawCorridorAxis: unknown = (cell as ChamberFramingCellWithAxis).corridorAxis;

        const isRevealed = fog === 'visible' || fog === 'explored';
        if (walkable === false && isRevealed) {
          flags = CHAMBER_FRAMING_FLAG_KNOWN_WALL;
        } else if (walkable === true && isRevealed) {
          flags = CHAMBER_FRAMING_FLAG_REVEALED_WALKABLE | CHAMBER_FRAMING_FLAG_PRESENT_NON_WALL;
          framingCode = resolveChamberFramingCode(rawMarker, rawFramingMarker);
          if (fog === 'visible') {
            flags |= CHAMBER_FRAMING_FLAG_VISIBLE_WALKABLE;
            if (rawIsCorridor === false) {
              flags |= CHAMBER_FRAMING_FLAG_CORRIDOR_FALSE;
            }
            const isExplicitCorridor =
              rawIsCorridor === true ||
              rawCorridorAxis === 'horizontal' ||
              rawCorridorAxis === 'vertical';
            const hasAnyOwnOrFramingMarker =
              rawMarker !== 'none' ||
              rawFramingMarker === 'boss' ||
              rawFramingMarker === 'exit' ||
              isChamberFramingAnchorMarker(rawFramingMarker) ||
              hasKnownRoomMarkerStyle(rawFramingMarker);
            if (!hasAnyOwnOrFramingMarker && !isExplicitCorridor) {
              flags |= CHAMBER_FRAMING_FLAG_ELIGIBLE;
            }
          }
        } else {
          flags = CHAMBER_FRAMING_FLAG_PRESENT_NON_WALL;
        }
      } catch {
        flags = 0;
        framingCode = CHAMBER_FRAMING_CODE_NONE;
      }

      if (framingCode !== CHAMBER_FRAMING_CODE_NONE) {
        hasVisibleAnchor = true;
      }
      if ((flags & CHAMBER_FRAMING_FLAG_ELIGIBLE) !== 0) {
        hasEligibleTarget = true;
      }

      if (
        safeGridCells !== null &&
        useGridNbCache &&
        gx >= 0 &&
        gx < gridWidth &&
        gy >= 0 &&
        gy < gridHeight
      ) {
        const nbPacked = packChamberFramingSnapshotFlags(flags, framingCode);
        const gridIdx = gy * gridWidth + gx;
        const prevCached = SCRATCH_CHAMBER_FRAMING_GRID_NB_CACHE[gridIdx];
        if (prevCached === undefined || prevCached === 0) {
          SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED.push(gridIdx);
        }
        SCRATCH_CHAMBER_FRAMING_GRID_NB_CACHE[gridIdx] = nbPacked + 1;
      }

      if (deduplicate || (flags & CHAMBER_FRAMING_FLAG_VISIBLE_WALKABLE) !== 0) {
        SCRATCH_CHAMBER_FRAMING_CELLS.push(gx, gy, cellX, cellY, flags, framingCode);
      }
    }

    const rawCellsLen = SCRATCH_CHAMBER_FRAMING_CELLS.length;
    if (rawCellsLen === 0 || !hasEligibleTarget) {
      return;
    }

    if (!hasVisibleAnchor) {
      if (exploredWalkableCells !== null) {
        // When valid-grid Uint16Array cache is active (`useGridNbCache` + `deduplicate === false`),
        // proceed directly with 0 Map.prototype.set calls so border anchors outside the render pad
        // remain framed identically to Pass 1 static inlays.
        if (deduplicate || safeGridCells === null || !useGridNbCache) {
          const expLen = readSafeCellListLength(exploredWalkableCells);
          let hasBackingAnchor = false;
          for (let i = 0; i < expLen; i += 1) {
            try {
              const rawExp = exploredWalkableCells[i];
              if (rawExp === undefined || rawExp === null || typeof rawExp !== 'object') {
                continue;
              }
              if (
                resolveChamberFramingCode(rawExp.marker, rawExp.framingMarker) !==
                CHAMBER_FRAMING_CODE_NONE
              ) {
                hasBackingAnchor = true;
                break;
              }
            } catch {
              continue;
            }
          }
          // Also probe immediate 8-neighbors in safeGridCells / validCellLookup / allCells (0 Map.set, 0 allocs)
          // so revealed walkable anchors lying 1 tile outside bufW/bufH (e.g. pad=0 direct fallback or scroll edge)
          // are never dropped by the fast-bail.
          if (!hasBackingAnchor && (safeGridCells !== null || validCellLookup !== null)) {
            outerProbe: for (let i = 0; i < rawCellsLen; i += 6) {
              const pFlags = SCRATCH_CHAMBER_FRAMING_CELLS[i + 4];
              if (pFlags === undefined || (pFlags & CHAMBER_FRAMING_FLAG_ELIGIBLE) === 0) {
                continue;
              }
              const pGx = SCRATCH_CHAMBER_FRAMING_CELLS[i];
              const pGy = SCRATCH_CHAMBER_FRAMING_CELLS[i + 1];
              const pCx = SCRATCH_CHAMBER_FRAMING_CELLS[i + 2];
              const pCy = SCRATCH_CHAMBER_FRAMING_CELLS[i + 3];
              if (
                pGx === undefined ||
                pGy === undefined ||
                pCx === undefined ||
                pCy === undefined
              ) {
                continue;
              }
              for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                  if (dx === 0 && dy === 0) {
                    continue;
                  }
                  const nx = pGx + dx;
                  const ny = pGy + dy;
                  let nb: DungeonRenderCell | undefined;
                  if (safeGridCells !== null) {
                    if (nx >= 0 && nx < gridWidth && ny >= 0 && ny < gridHeight) {
                      try {
                        nb = safeGridCells[ny * gridWidth + nx];
                      } catch {
                        nb = undefined;
                      }
                    }
                  } else if (validCellLookup !== null) {
                    const fx = pCx + dx;
                    const fy = pCy + dy;
                    if (Number.isFinite(fx) && Number.isFinite(fy)) {
                      nb = getCellFromLookup(validCellLookup, fx, fy);
                    }
                    if (nb === undefined && (pCx !== pGx || pCy !== pGy)) {
                      nb = getCellFromLookup(validCellLookup, nx, ny);
                    }
                  }
                  if (nb === undefined || nb === null || typeof nb !== 'object') {
                    continue;
                  }
                  try {
                    const nbWalk: unknown = nb.walkable;
                    const nbFog: unknown = nb.fog;
                    if (
                      nbWalk === true &&
                      (nbFog === 'visible' || nbFog === 'explored') &&
                      resolveChamberFramingCode(nb.marker, nb.framingMarker) !==
                        CHAMBER_FRAMING_CODE_NONE
                    ) {
                      hasBackingAnchor = true;
                      break outerProbe;
                    }
                  } catch {
                    continue;
                  }
                }
              }
            }
          } else if (!hasBackingAnchor && useAllCellsMap && allCells !== null) {
            for (let i = 0; i < allCellsLen; i += 1) {
              try {
                const rawNb = allCells[i];
                if (rawNb === undefined || rawNb === null || typeof rawNb !== 'object') {
                  continue;
                }
                const nbWalk: unknown = rawNb.walkable;
                const nbFog: unknown = rawNb.fog;
                if (
                  nbWalk === true &&
                  (nbFog === 'visible' || nbFog === 'explored') &&
                  resolveChamberFramingCode(rawNb.marker, rawNb.framingMarker) !==
                    CHAMBER_FRAMING_CODE_NONE
                ) {
                  hasBackingAnchor = true;
                  break;
                }
              } catch {
                continue;
              }
            }
          }
          if (!hasBackingAnchor) {
            return;
          }
        }
      } else if (safeGridCells === null && validCellLookup === null && !useAllCellsMap) {
        return;
      }
    }

    if (safeGridCells !== null && !useGridNbCache) {
      for (let i = 0; i < rawCellsLen; i += 6) {
        const sGx = SCRATCH_CHAMBER_FRAMING_CELLS[i];
        const sGy = SCRATCH_CHAMBER_FRAMING_CELLS[i + 1];
        const sFlags = SCRATCH_CHAMBER_FRAMING_CELLS[i + 4];
        const sCode = SCRATCH_CHAMBER_FRAMING_CELLS[i + 5];
        if (
          sGx === undefined ||
          sGy === undefined ||
          sFlags === undefined ||
          sCode === undefined
        ) {
          continue;
        }
        if (sGx >= 0 && sGx < gridWidth && sGy >= 0 && sGy < gridHeight) {
          const nbPacked = packChamberFramingSnapshotFlags(sFlags, sCode);
          const nbKey = packCellCoord(sGx, sGy);
          const prevSlot = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.get(nbKey);
          if (prevSlot !== undefined) {
            SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS[prevSlot] = nbPacked;
          } else {
            const nbSlotIdx = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length;
            SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.set(nbKey, nbSlotIdx);
            SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.push(nbPacked);
          }
        }
      }
    }

    if (deduplicate) {
      let writeIdx = 0;
      for (let readIdx = 0; readIdx < rawCellsLen; readIdx += 6) {
        const rGx = SCRATCH_CHAMBER_FRAMING_CELLS[readIdx];
        const rGy = SCRATCH_CHAMBER_FRAMING_CELLS[readIdx + 1];
        const rCellX = SCRATCH_CHAMBER_FRAMING_CELLS[readIdx + 2];
        const rCellY = SCRATCH_CHAMBER_FRAMING_CELLS[readIdx + 3];
        const rFlags = SCRATCH_CHAMBER_FRAMING_CELLS[readIdx + 4];
        const rFramingCode = SCRATCH_CHAMBER_FRAMING_CELLS[readIdx + 5];
        if (
          rGx === undefined ||
          rGy === undefined ||
          rCellX === undefined ||
          rCellY === undefined ||
          rFlags === undefined ||
          rFramingCode === undefined
        ) {
          continue;
        }
        const coordKey = packCellCoord(rGx, rGy);
        const existingIdx = SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.get(coordKey);
        if (existingIdx !== undefined) {
          SCRATCH_CHAMBER_FRAMING_CELLS[existingIdx] = rGx;
          SCRATCH_CHAMBER_FRAMING_CELLS[existingIdx + 1] = rGy;
          SCRATCH_CHAMBER_FRAMING_CELLS[existingIdx + 2] = rCellX;
          SCRATCH_CHAMBER_FRAMING_CELLS[existingIdx + 3] = rCellY;
          SCRATCH_CHAMBER_FRAMING_CELLS[existingIdx + 4] = rFlags;
          SCRATCH_CHAMBER_FRAMING_CELLS[existingIdx + 5] = rFramingCode;
        } else {
          SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.set(coordKey, writeIdx);
          if (writeIdx !== readIdx) {
            SCRATCH_CHAMBER_FRAMING_CELLS[writeIdx] = rGx;
            SCRATCH_CHAMBER_FRAMING_CELLS[writeIdx + 1] = rGy;
            SCRATCH_CHAMBER_FRAMING_CELLS[writeIdx + 2] = rCellX;
            SCRATCH_CHAMBER_FRAMING_CELLS[writeIdx + 3] = rCellY;
            SCRATCH_CHAMBER_FRAMING_CELLS[writeIdx + 4] = rFlags;
            SCRATCH_CHAMBER_FRAMING_CELLS[writeIdx + 5] = rFramingCode;
          }
          writeIdx += 6;
        }
      }
      SCRATCH_CHAMBER_FRAMING_CELLS.length = writeIdx;
    }

    const cellsLen = SCRATCH_CHAMBER_FRAMING_CELLS.length;
    if (cellsLen === 0) {
      return;
    }

    // 0b. Snapshot standalone `allCells` last-wins when neither `gridCells` nor `cellLookup` was supplied.
    if (useAllCellsMap && allCells !== null) {
      for (let i = 0; i < allCellsLen; i += 1) {
        let nbCell: DungeonRenderCell | undefined;
        let nx = Number.NaN;
        let ny = Number.NaN;
        try {
          const raw = allCells[i];
          if (raw === undefined || raw === null || typeof raw !== 'object') {
            continue;
          }
          nbCell = raw;
          nx = raw.x;
          ny = raw.y;
        } catch {
          continue;
        }
        if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
          continue;
        }
        const ngx = Math.round(nx) + 0;
        const ngy = Math.round(ny) + 0;
        if (!Number.isSafeInteger(ngx) || !Number.isSafeInteger(ngy)) {
          continue;
        }
        const nbKey = packCellCoord(ngx, ngy);
        if (deduplicate && SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.has(nbKey)) {
          continue;
        }
        const packed = packChamberFramingRawNeighborState(nbCell);
        const existingSlot = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.get(nbKey);
        if (existingSlot !== undefined) {
          SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS[existingSlot] = packed;
        } else {
          const slotIdx = SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length;
          SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.set(nbKey, slotIdx);
          SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.push(packed);
        }
      }
    }

    let unionMinX = Number.POSITIVE_INFINITY;
    let unionMaxX = Number.NEGATIVE_INFINITY;
    let unionMinY = Number.POSITIVE_INFINITY;
    let unionMaxY = Number.NEGATIVE_INFINITY;
    let activeCodeMask = 0;

    // 1. Resolve up to MAX_CHAMBER_FRAMING_TILES = 48 visible unmarked room framing tiles
    //    with pre-cap viewport & 4F-corrode-tide culling. Cardinal beats diagonal;
    //    priority boss(7) > elite(6) > vault(5) > altar(4) > sanctuary(3) > relic(2) > secret(1).
    for (
      let i = 0;
      i < cellsLen && SCRATCH_CHAMBER_FRAMING_DRAWS.length < maxDrawFlatLen;
      i += CHAMBER_FRAMING_CELL_STRIDE
    ) {
      const gx = SCRATCH_CHAMBER_FRAMING_CELLS[i];
      const gy = SCRATCH_CHAMBER_FRAMING_CELLS[i + 1];
      const cellX = SCRATCH_CHAMBER_FRAMING_CELLS[i + 2];
      const cellY = SCRATCH_CHAMBER_FRAMING_CELLS[i + 3];
      const flags = SCRATCH_CHAMBER_FRAMING_CELLS[i + 4];
      if (
        gx === undefined ||
        gy === undefined ||
        cellX === undefined ||
        cellY === undefined ||
        flags === undefined ||
        (flags & CHAMBER_FRAMING_FLAG_VISIBLE_WALKABLE) === 0 ||
        (flags & CHAMBER_FRAMING_FLAG_ELIGIBLE) === 0
      ) {
        continue;
      }
      if (
        cellX + 1 === cellX ||
        cellX - 1 === cellX ||
        cellY + 1 === cellY ||
        cellY - 1 === cellY
      ) {
        continue;
      }
      const rx = originX + cellX * tileSize;
      const ry = originY + cellY * tileSize;
      if (!hasSafeFiniteTileRect(rx, ry, tileSize)) {
        continue;
      }
      if (
        hasViewportBounds &&
        (rx + tileSize <= 0 || rx >= vpW || ry + tileSize <= 0 || ry >= vpH)
      ) {
        continue;
      }
      // 4F Corrode Tide pre-cap skip (fail-closed on throwing mask index)
      if (
        validCorrodeTideMask !== null &&
        isChamberFramingTileFlooded(validCorrodeTideMask, gx, gy, gridWidth, gridHeight)
      ) {
        continue;
      }

      const northState = lookupChamberFramingNeighborState(
        gx,
        gy,
        cellX,
        cellY,
        0,
        -1,
        safeGridCells,
        gridWidth,
        gridHeight,
        useGridNbCache,
        validCellLookup,
        useAllCellsMap,
        useStandaloneDedupMap,
        deduplicate,
      );
      const westState = lookupChamberFramingNeighborState(
        gx,
        gy,
        cellX,
        cellY,
        -1,
        0,
        safeGridCells,
        gridWidth,
        gridHeight,
        useGridNbCache,
        validCellLookup,
        useAllCellsMap,
        useStandaloneDedupMap,
        deduplicate,
      );
      const eastState = lookupChamberFramingNeighborState(
        gx,
        gy,
        cellX,
        cellY,
        1,
        0,
        safeGridCells,
        gridWidth,
        gridHeight,
        useGridNbCache,
        validCellLookup,
        useAllCellsMap,
        useStandaloneDedupMap,
        deduplicate,
      );
      const southState = lookupChamberFramingNeighborState(
        gx,
        gy,
        cellX,
        cellY,
        0,
        1,
        safeGridCells,
        gridWidth,
        gridHeight,
        useGridNbCache,
        validCellLookup,
        useAllCellsMap,
        useStandaloneDedupMap,
        deduplicate,
      );

      if (
        (flags & CHAMBER_FRAMING_FLAG_CORRIDOR_FALSE) === 0 &&
        isChamberFramingInferredCorridor(
          gx,
          gy,
          cellX,
          cellY,
          northState,
          southState,
          westState,
          eastState,
          safeGridCells,
          gridWidth,
          gridHeight,
          useGridNbCache,
          validCellLookup,
          useAllCellsMap,
          useStandaloneDedupMap,
          deduplicate,
        )
      ) {
        continue;
      }

      let bestCode = 0;
      let bestRelDx = 0;
      let bestRelDy = 0;
      let bestAnchorVisible = false;

      // Cardinal scan in ascending (nb.y, nb.x) order: North, West, East, South.
      const northWalk = (northState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0;
      const northCode = northWalk ? northState & CHAMBER_FRAMING_NB_CODE_MASK : 0;
      if (northCode > bestCode) {
        bestCode = northCode;
        bestRelDx = 0;
        bestRelDy = 1;
        bestAnchorVisible = (northState & CHAMBER_FRAMING_NB_VISIBLE_WALKABLE) !== 0;
      }
      const westWalk = (westState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0;
      const westCode = westWalk ? westState & CHAMBER_FRAMING_NB_CODE_MASK : 0;
      if (westCode > bestCode) {
        bestCode = westCode;
        bestRelDx = 1;
        bestRelDy = 0;
        bestAnchorVisible = (westState & CHAMBER_FRAMING_NB_VISIBLE_WALKABLE) !== 0;
      }
      const eastWalk = (eastState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0;
      const eastCode = eastWalk ? eastState & CHAMBER_FRAMING_NB_CODE_MASK : 0;
      if (eastCode > bestCode) {
        bestCode = eastCode;
        bestRelDx = -1;
        bestRelDy = 0;
        bestAnchorVisible = (eastState & CHAMBER_FRAMING_NB_VISIBLE_WALKABLE) !== 0;
      }
      const southWalk = (southState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0;
      const southCode = southWalk ? southState & CHAMBER_FRAMING_NB_CODE_MASK : 0;
      if (southCode > bestCode) {
        bestCode = southCode;
        bestRelDx = 0;
        bestRelDy = -1;
        bestAnchorVisible = (southState & CHAMBER_FRAMING_NB_VISIBLE_WALKABLE) !== 0;
      }

      // Diagonal scan in ascending (nb.y, nb.x) order: NW, NE, SW, SE (requires >=1 shared orthogonal revealed walkable connector).
      if (bestCode === 0 && (northWalk || westWalk || eastWalk || southWalk)) {
        if (northWalk || westWalk) {
          const nwState = lookupChamberFramingNeighborState(
            gx,
            gy,
            cellX,
            cellY,
            -1,
            -1,
            safeGridCells,
            gridWidth,
            gridHeight,
            useGridNbCache,
            validCellLookup,
            useAllCellsMap,
            useStandaloneDedupMap,
            deduplicate,
          );
          const nwCode =
            (nwState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0
              ? nwState & CHAMBER_FRAMING_NB_CODE_MASK
              : 0;
          if (nwCode > bestCode) {
            bestCode = nwCode;
            bestRelDx = 1;
            bestRelDy = 1;
            bestAnchorVisible = (nwState & CHAMBER_FRAMING_NB_VISIBLE_WALKABLE) !== 0;
          }
        }
        if (northWalk || eastWalk) {
          const neState = lookupChamberFramingNeighborState(
            gx,
            gy,
            cellX,
            cellY,
            1,
            -1,
            safeGridCells,
            gridWidth,
            gridHeight,
            useGridNbCache,
            validCellLookup,
            useAllCellsMap,
            useStandaloneDedupMap,
            deduplicate,
          );
          const neCode =
            (neState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0
              ? neState & CHAMBER_FRAMING_NB_CODE_MASK
              : 0;
          if (neCode > bestCode) {
            bestCode = neCode;
            bestRelDx = -1;
            bestRelDy = 1;
            bestAnchorVisible = (neState & CHAMBER_FRAMING_NB_VISIBLE_WALKABLE) !== 0;
          }
        }
        if (southWalk || westWalk) {
          const swState = lookupChamberFramingNeighborState(
            gx,
            gy,
            cellX,
            cellY,
            -1,
            1,
            safeGridCells,
            gridWidth,
            gridHeight,
            useGridNbCache,
            validCellLookup,
            useAllCellsMap,
            useStandaloneDedupMap,
            deduplicate,
          );
          const swCode =
            (swState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0
              ? swState & CHAMBER_FRAMING_NB_CODE_MASK
              : 0;
          if (swCode > bestCode) {
            bestCode = swCode;
            bestRelDx = 1;
            bestRelDy = -1;
            bestAnchorVisible = (swState & CHAMBER_FRAMING_NB_VISIBLE_WALKABLE) !== 0;
          }
        }
        if (southWalk || eastWalk) {
          const seState = lookupChamberFramingNeighborState(
            gx,
            gy,
            cellX,
            cellY,
            1,
            1,
            safeGridCells,
            gridWidth,
            gridHeight,
            useGridNbCache,
            validCellLookup,
            useAllCellsMap,
            useStandaloneDedupMap,
            deduplicate,
          );
          const seCode =
            (seState & CHAMBER_FRAMING_NB_REVEALED_WALKABLE) !== 0
              ? seState & CHAMBER_FRAMING_NB_CODE_MASK
              : 0;
          if (seCode > bestCode) {
            bestCode = seCode;
            bestRelDx = -1;
            bestRelDy = -1;
            bestAnchorVisible = (seState & CHAMBER_FRAMING_NB_VISIBLE_WALKABLE) !== 0;
          }
        }
      }

      if (bestCode === 0) {
        continue;
      }

      // Live visible anchors breathe harmonically over 5.2s; remembered explored-fog anchors
      // hold a quiet static resting shimmer (0 timeSec drift, preserving explored-fog stillness).
      let breath = 0;
      if (bestAnchorVisible) {
        const phaseRad =
          ((hashGridSeed(phaseSeedHash, phaseSeedStr, gx, gy) % 1000) / 1000) * (Math.PI * 2);
        breath = 0.5 - 0.5 * Math.cos(safeT * CHAMBER_FRAMING_TWO_PI_OVER_PERIOD + phaseRad);
      }
      const apronPeak = CHAMBER_FRAMING_APRON_PEAKS[bestCode] ?? 0;
      const railPeak = CHAMBER_FRAMING_RAIL_PEAKS[bestCode] ?? 0;
      const apronAlpha = apronPeak * (0.88 + 0.12 * breath);
      const railAlpha = railPeak * (0.86 + 0.14 * breath);
      if (
        !Number.isFinite(apronAlpha) ||
        !Number.isFinite(railAlpha) ||
        apronAlpha <= 0 ||
        railAlpha <= 0
      ) {
        continue;
      }

      activeCodeMask |= 1 << bestCode;
      SCRATCH_CHAMBER_FRAMING_DRAWS.push(
        rx,
        ry,
        bestCode,
        bestRelDx,
        bestRelDy,
        apronAlpha,
        railAlpha,
      );
      if (rx < unionMinX) unionMinX = rx;
      if (rx + tileSize > unionMaxX) unionMaxX = rx + tileSize;
      if (ry < unionMinY) unionMinY = ry;
      if (ry + tileSize > unionMaxY) unionMaxY = ry + tileSize;
    }

    const drawLen = SCRATCH_CHAMBER_FRAMING_DRAWS.length;
    if (
      drawLen === 0 ||
      !Number.isFinite(unionMinX) ||
      !Number.isFinite(unionMaxX) ||
      !Number.isFinite(unionMinY) ||
      !Number.isFinite(unionMaxY)
    ) {
      return;
    }

    // 2. Unified single-clip run-merged FoW clip across snapshotted visible walkable tiles.
    let canClip = false;
    try {
      canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
    } catch {
      canClip = false;
    }
    if (canClip) {
      SCRATCH_CHAMBER_FRAMING_CLIP_CELLS.length = 0;
      for (let j = 0; j < cellsLen; j += CHAMBER_FRAMING_CELL_STRIDE) {
        const cellX = SCRATCH_CHAMBER_FRAMING_CELLS[j + 2];
        const cellY = SCRATCH_CHAMBER_FRAMING_CELLS[j + 3];
        const flags = SCRATCH_CHAMBER_FRAMING_CELLS[j + 4];
        if (
          cellX === undefined ||
          cellY === undefined ||
          flags === undefined ||
          (flags & CHAMBER_FRAMING_FLAG_VISIBLE_WALKABLE) === 0
        ) {
          continue;
        }
        const rx = originX + cellX * tileSize;
        const ry = originY + cellY * tileSize;
        if (!hasSafeFiniteTileRect(rx, ry, tileSize)) {
          continue;
        }
        const rxEnd = rx + tileSize;
        const ryEnd = ry + tileSize;
        if (hasViewportBounds && (rxEnd <= 0 || rx >= vpW || ryEnd <= 0 || ry >= vpH)) {
          continue;
        }
        if (rxEnd <= unionMinX || rx >= unionMaxX || ryEnd <= unionMinY || ry >= unionMaxY) {
          continue;
        }
        let hitsActive = false;
        for (let k = 0; k < drawLen; k += CHAMBER_FRAMING_DRAW_STRIDE) {
          const ix = SCRATCH_CHAMBER_FRAMING_DRAWS[k];
          const iy = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 1];
          if (ix === undefined || iy === undefined) {
            continue;
          }
          if (rxEnd > ix && rx < ix + tileSize && ryEnd > iy && ry < iy + tileSize) {
            hitsActive = true;
            break;
          }
        }
        if (!hitsActive) {
          continue;
        }
        SCRATCH_CHAMBER_FRAMING_CLIP_CELLS.push(cellY, cellX, rx, ry);
      }
      if (SCRATCH_CHAMBER_FRAMING_CLIP_CELLS.length === 0) {
        return;
      }
      sortFlatClipCells4(SCRATCH_CHAMBER_FRAMING_CLIP_CELLS);
    }

    ctx.save();
    try {
      if (canClip) {
        ctx.beginPath();
        const emittedClipRects = emitMergedFlatClipRects4(
          ctx,
          SCRATCH_CHAMBER_FRAMING_CLIP_CELLS,
          tileSize,
        );
        if (emittedClipRects === 0) {
          return;
        }
        ctx.clip();
      }

      safeSetLineDash(ctx, EMPTY_LINE_DASH);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.lineWidth = railLw;

      // 3. Paint floor-authentic aprons & inlaid rails batched by room code (1..7)
      //    (<= 1 fillStyle + <= 1 strokeStyle per active room type, vertices in [0.06, 0.94], 0 arc()).
      for (let code = 1; code <= 7; code += 1) {
        if ((activeCodeMask & (1 << code)) === 0) {
          continue;
        }
        const apronHex = apronHexes[code];
        const railHex = railHexes[code];
        if (apronHex === undefined || railHex === undefined || apronHex.length === 0) {
          continue;
        }

        ctx.fillStyle = apronHex;
        for (let k = 0; k < drawLen; k += CHAMBER_FRAMING_DRAW_STRIDE) {
          if (SCRATCH_CHAMBER_FRAMING_DRAWS[k + 2] !== code) {
            continue;
          }
          const ix = SCRATCH_CHAMBER_FRAMING_DRAWS[k];
          const iy = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 1];
          const relDx = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 3];
          const relDy = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 4];
          const apronAlpha = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 5];
          if (
            ix === undefined ||
            iy === undefined ||
            relDx === undefined ||
            relDy === undefined ||
            apronAlpha === undefined
          ) {
            continue;
          }
          writeSafeGlobalAlpha(ctx, baseAlpha * apronAlpha);
          ctx.beginPath();
          traceChamberFramingApronPath(ctx, floor, relDx, relDy, ix, iy, tileSize);
          ctx.fill();
        }

        ctx.strokeStyle = railHex;
        for (let k = 0; k < drawLen; k += CHAMBER_FRAMING_DRAW_STRIDE) {
          if (SCRATCH_CHAMBER_FRAMING_DRAWS[k + 2] !== code) {
            continue;
          }
          const ix = SCRATCH_CHAMBER_FRAMING_DRAWS[k];
          const iy = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 1];
          const relDx = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 3];
          const relDy = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 4];
          const railAlpha = SCRATCH_CHAMBER_FRAMING_DRAWS[k + 6];
          if (
            ix === undefined ||
            iy === undefined ||
            relDx === undefined ||
            relDy === undefined ||
            railAlpha === undefined
          ) {
            continue;
          }
          writeSafeGlobalAlpha(ctx, baseAlpha * railAlpha);
          ctx.beginPath();
          traceChamberFramingRailPath(ctx, floor, relDx, relDy, ix, iy, tileSize);
          ctx.stroke();
        }
      }
    } finally {
      writeSafeGlobalAlpha(ctx, baseAlpha);
      ctx.restore();
    }
  } finally {
    SCRATCH_CHAMBER_FRAMING_CELLS.length = 0;
    SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.clear();
    if (SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED.length > 0) {
      resetChamberFramingGridNeighborCache();
    }
    SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length = 0;
    SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.clear();
    SCRATCH_CHAMBER_FRAMING_DRAWS.length = 0;
    SCRATCH_CHAMBER_FRAMING_CLIP_CELLS.length = 0;
  }
}

function pushCellToRenderBuckets(
  cell: DungeonRenderCell,
  drawOriginX: number,
  drawOriginY: number,
  tileSize: number,
  bufW: number,
  bufH: number,
  lightCullMargin: number,
  onScreenCells: DungeonRenderCell[],
  visWalk: DungeonRenderCell[],
  expWalk: DungeonRenderCell[],
  visWall: DungeonRenderCell[],
  actLantern: DungeonRenderCell[],
  animSeals: DungeonRenderCell[],
  animSconces: DungeonRenderCell[],
  deferOverlayFloorSeals = false,
): void {
  let cx = Number.NaN;
  let cy = Number.NaN;
  let fog: FogState = 'hidden';
  let walkable = false;
  let marker: RoomMarker = 'none';
  let hasLantern = false;
  try {
    cx = cell.x;
    cy = cell.y;
    fog = normalizeFogState(cell.fog);
    walkable = Boolean(cell.walkable);
    marker = cell.marker;
    hasLantern = Boolean(cell.hasLantern);
  } catch {
    return;
  }
  pushCellToRenderBucketsFromFields(
    cell,
    cx,
    cy,
    fog,
    walkable,
    marker,
    hasLantern,
    drawOriginX,
    drawOriginY,
    tileSize,
    bufW,
    bufH,
    lightCullMargin,
    onScreenCells,
    visWalk,
    expWalk,
    visWall,
    actLantern,
    animSeals,
    animSconces,
    deferOverlayFloorSeals,
  );
}

function pushCellToRenderBucketsFromFields(
  cell: DungeonRenderCell,
  cx: number,
  cy: number,
  fog: FogState,
  walkable: boolean,
  marker: RoomMarker,
  hasLantern: boolean,
  drawOriginX: number,
  drawOriginY: number,
  tileSize: number,
  bufW: number,
  bufH: number,
  lightCullMargin: number,
  onScreenCells: DungeonRenderCell[],
  visWalk: DungeonRenderCell[],
  expWalk: DungeonRenderCell[],
  visWall: DungeonRenderCell[],
  actLantern: DungeonRenderCell[],
  animSeals: DungeonRenderCell[],
  animSconces: DungeonRenderCell[],
  deferOverlayFloorSeals = false,
): void {
  const tx = drawOriginX + cx * tileSize;
  const ty = drawOriginY + cy * tileSize;

  const inBuffer = tx + tileSize > 0 && tx < bufW && ty + tileSize > 0 && ty < bufH;
  if (inBuffer) {
    onScreenCells.push(cell);
    if (fog === 'visible') {
      if (walkable) {
        visWalk.push(cell);
        if (isWalkableAnimatedFloorSealFromFields(walkable, fog, marker, deferOverlayFloorSeals)) {
          animSeals.push(cell);
        }
      } else {
        visWall.push(cell);
        if (isDynamicWallSealFromFields(walkable, fog, marker, hasLantern)) {
          animSeals.push(cell);
        }
      }
      if (hasLantern) {
        animSconces.push(cell);
      }
    } else if (fog === 'explored' && walkable) {
      expWalk.push(cell);
    }
  }

  if (
    fog === 'visible' &&
    hasLantern &&
    tx + tileSize + lightCullMargin > 0 &&
    tx - lightCullMargin < bufW &&
    ty + tileSize + lightCullMargin > 0 &&
    ty - lightCullMargin < bufH
  ) {
    actLantern.push(cell);
  }
}

export function drawDungeonViewport(
  ctx: CanvasRenderingContext2D,
  dungeon: DungeonRenderView,
  width: number,
  height: number,
  timeSec?: number,
  options?: DungeonViewportOptions,
): void {
  if (
    !hasPathArcCanvasCtx(ctx) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    dungeon === null ||
    dungeon === undefined ||
    typeof dungeon !== 'object'
  ) {
    return;
  }

  const cells =
    dungeon.cells !== null &&
    dungeon.cells !== undefined &&
    typeof dungeon.cells.length === 'number'
      ? dungeon.cells
      : EMPTY_RENDER_CELLS;

  const t = normalizeTime(timeSec);
  const resolvedFloor = resolveFloorNumber(dungeon.floor);
  const deferOverlayFloorSeals = shouldDeferFloorAmbientStaticSeals(resolvedFloor);
  const theme = getFloorTheme(resolvedFloor);

  ctx.save();
  enterActiveViewport();
  try {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    safeSetLineDash(ctx, EMPTY_LINE_DASH);
    if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();
    }

    if (
      !Number.isFinite(dungeon.width) ||
      !Number.isFinite(dungeon.height) ||
      dungeon.width <= 0 ||
      dungeon.height <= 0
    ) {
      ctx.fillStyle = theme.palette.abyssBg;
      ctx.fillRect(0, 0, width, height);
      drawViewportVignette(ctx, width, height, resolvedFloor);
      return;
    }

  const rawTileSize = Math.floor(
    Math.min((width * 0.72) / dungeon.width, (height * 0.76) / dungeon.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));

  const hasValidPlayer = Number.isFinite(dungeon.playerX) && Number.isFinite(dungeon.playerY);
  const focusX =
    options?.cameraX !== undefined && Number.isFinite(options.cameraX)
      ? options.cameraX
      : hasValidPlayer
        ? dungeon.playerX
        : (dungeon.width - 1) * 0.5;
  const focusY =
    options?.cameraY !== undefined && Number.isFinite(options.cameraY)
      ? options.cameraY
      : hasValidPlayer
        ? dungeon.playerY
        : (dungeon.height - 1) * 0.5;

  const isRestingCamera =
    Math.abs(focusX - Math.round(focusX)) < 1e-4 && Math.abs(focusY - Math.round(focusY)) < 1e-4;
  const rawOriginX = width * 0.5 - (focusX + 0.5) * tileSize;
  const rawOriginY = height * 0.5 - (focusY + 0.5) * tileSize;
  const originX = isRestingCamera ? Math.round(rawOriginX) : rawOriginX;
  const originY = isRestingCamera ? Math.round(rawOriginY) : rawOriginY;
  if (!Number.isFinite(originX) || !Number.isFinite(originY)) {
    ctx.fillStyle = theme.palette.abyssBg;
    ctx.fillRect(0, 0, width, height);
    drawViewportVignette(ctx, width, height, resolvedFloor);
    return;
  }
  const rawPlayerTileX =
    options?.playerRenderX !== undefined && Number.isFinite(options.playerRenderX)
      ? options.playerRenderX
      : dungeon.playerX;
  const rawPlayerTileY =
    options?.playerRenderY !== undefined && Number.isFinite(options.playerRenderY)
      ? options.playerRenderY
      : dungeon.playerY;
  const playerCx = originX + (rawPlayerTileX + 0.5) * tileSize;
  const playerCy = originY + (rawPlayerTileY + 0.5) * tileSize;
  const hasFinitePlayerScreen = Number.isFinite(playerCx) && Number.isFinite(playerCy);

  let visibleWalkableCells: readonly DungeonRenderCell[] = EMPTY_RENDER_CELLS;
  let exploredWalkableCells: readonly DungeonRenderCell[] = EMPTY_RENDER_CELLS;
  let visibleWallCells: readonly DungeonRenderCell[] = EMPTY_RENDER_CELLS;
  let activeLanternCells: readonly DungeonRenderCell[] = EMPTY_RENDER_CELLS;
  let animatedSealCells: readonly DungeonRenderCell[] = EMPTY_RENDER_CELLS;
  let animatedLanternSconceCells: readonly DungeonRenderCell[] = EMPTY_RENDER_CELLS;
  let activeGridCells: readonly (DungeonRenderCell | undefined)[] | null = null;
  let activeCellLookup: AnyCellLookup | null = null;
  let showPlayerLight = false;

  const hasActiveCorrodeTide = resolveActiveCorrodeTideSnapshot(
    dungeon,
    dungeon.width,
    dungeon.height,
  );
  const activeCorrodeTidePhase: CorrodeTidePhase | null = hasActiveCorrodeTide
    ? SCRATCH_ACTIVE_CORRODE_TIDE.phase
    : null;
  const activeCorrodeTideMask: readonly boolean[] | null = hasActiveCorrodeTide
    ? SCRATCH_ACTIVE_CORRODE_TIDE.mask
    : null;
  SCRATCH_ACTIVE_CORRODE_TIDE.mask = null;
  let safeSteleBraziers: readonly SteleBrazierRenderItem[] | undefined;
  try {
    safeSteleBraziers = dungeon.steleBraziers;
  } catch {
    safeSteleBraziers = undefined;
  }
  let safePatrolLanterns: readonly PatrolLanternRenderItem[] | undefined;
  try {
    safePatrolLanterns = dungeon.patrolLanterns;
  } catch {
    safePatrolLanterns = undefined;
  }
  let allowStaticCache =
    canUseStaticViewportCache(ctx) &&
    Number.isFinite(Math.round(rawOriginX) + tileSize * 2) &&
    Number.isFinite(Math.round(rawOriginY) + tileSize * 2);
  const gridWidth = dungeon.width;
  const gridHeight = dungeon.height;
  const totalGridCells = gridWidth * gridHeight;
  const isGridEligible =
    Number.isInteger(gridWidth) &&
    Number.isInteger(gridHeight) &&
    gridWidth > 0 &&
    gridHeight > 0 &&
    totalGridCells <= MAX_CACHED_GRID_CELLS;
  const candidatePad = tileSize * 2;
  const candidateW = Math.max(1, Math.ceil(width + candidatePad * 2));
  const candidateH = Math.max(1, Math.ceil(height + candidatePad * 2));
  const sameDungeonRef =
    allowStaticCache &&
    cachedStaticDungeon !== null &&
    cachedStaticDungeon.dungeon === dungeon &&
    cachedStaticDungeon.floor === resolvedFloor &&
    cachedStaticDungeon.corrodeTideMask === activeCorrodeTideMask;

  // Defer static signature hashing into tryIncrementalStaticPatch's single cell pass
  // whenever the existing valid-grid static cache is directly eligible for incremental diffing.
  const canDeferSignatureToPatch =
    allowStaticCache &&
    !sameDungeonRef &&
    cachedStaticDungeon !== null &&
    cachedStaticDungeon.floor === resolvedFloor &&
    cachedStaticDungeon.hasValidGrid &&
    isGridEligible &&
    cachedStaticDungeon.width === width &&
    cachedStaticDungeon.height === height &&
    cachedStaticDungeon.tileSize === tileSize &&
    cachedStaticDungeon.pad === candidatePad &&
    cachedStaticDungeon.canvas.width === candidateW &&
    cachedStaticDungeon.canvas.height === candidateH &&
    cachedStaticDungeon.gridWidth === gridWidth &&
    cachedStaticDungeon.gridHeight === gridHeight &&
    cachedStaticDungeon.prevCellStates.length === totalGridCells;

  const sigInfo =
    allowStaticCache && !sameDungeonRef && !canDeferSignatureToPatch
      ? computeDungeonStaticSignature(dungeon, hasValidPlayer, activeCorrodeTideMask)
      : null;
  const sameStaticContent =
    sameDungeonRef ||
    (allowStaticCache &&
      cachedStaticDungeon !== null &&
      sigInfo !== null &&
      cachedStaticDungeon.floor === sigInfo.floor &&
      cachedStaticDungeon.sigH1 === sigInfo.h1 &&
      cachedStaticDungeon.sigH2 === sigInfo.h2 &&
      cachedStaticDungeon.sigWidth === sigInfo.width &&
      cachedStaticDungeon.sigHeight === sigInfo.height &&
      cachedStaticDungeon.sigCellCount === sigInfo.cellCount &&
      cachedStaticDungeon.showPlayerLight === sigInfo.showPlayerLight);

  let renderedFromCache = false;
  if (
    allowStaticCache &&
    cachedStaticDungeon !== null &&
    sameStaticContent &&
    cachedStaticDungeon.width === width &&
    cachedStaticDungeon.height === height &&
    cachedStaticDungeon.tileSize === tileSize &&
    Math.abs(originX - cachedStaticDungeon.originX) <= cachedStaticDungeon.pad &&
    Math.abs(originY - cachedStaticDungeon.originY) <= cachedStaticDungeon.pad
  ) {
    const hitCache = cachedStaticDungeon;
    const dx = originX - hitCache.originX - hitCache.pad;
    const dy = originY - hitCache.originY - hitCache.pad;
    let hitBlitOk = false;
    try {
      ctx.drawImage(hitCache.canvas, dx, dy);
      hitBlitOk = true;
    } catch {
      hitBlitOk = false;
    }
    if (hitBlitOk) {
      if (
        typeof document === 'object' &&
        document !== null &&
        typeof document.createElement === 'function'
      ) {
        resetTileOffscreenFailure(staticDungeonOffscreenFailures, document.createElement);
      }
      if (!sameDungeonRef) {
        hitCache.dungeon = dungeon;
        hitCache.corrodeTideMask = activeCorrodeTideMask;
      }
      hitCache.scrollStreakPxX = advanceScrollStreak(
        hitCache.scrollStreakPxX,
        originX - hitCache.lastViewportOriginX,
        tileSize,
      );
      hitCache.scrollStreakPxY = advanceScrollStreak(
        hitCache.scrollStreakPxY,
        originY - hitCache.lastViewportOriginY,
        tileSize,
      );
      hitCache.lastViewportOriginX = originX;
      hitCache.lastViewportOriginY = originY;
      visibleWalkableCells = hitCache.visibleWalkableCells;
      exploredWalkableCells = hitCache.exploredWalkableCells;
      visibleWallCells = hitCache.visibleWallCells;
      activeLanternCells = hitCache.activeLanternCells;
      animatedSealCells = hitCache.animatedSealCells;
      animatedLanternSconceCells = hitCache.animatedLanternSconceCells;
      activeGridCells = hitCache.hasValidGrid ? hitCache.gridCells : null;
      activeCellLookup = hitCache.hasValidGrid ? null : hitCache.cellLookup;
      showPlayerLight = hitCache.showPlayerLight;
      renderedFromCache = true;
    } else {
      if (
        typeof document === 'object' &&
        document !== null &&
        typeof document.createElement === 'function'
      ) {
        recordTileOffscreenFailure(staticDungeonOffscreenFailures, document.createElement);
      }
      cachedStaticDungeon = null;
      releaseStaticDungeonCache(hitCache);
      allowStaticCache = false;
    }
  }

  if (!renderedFromCache) {
    let prevCache = cachedStaticDungeon;
    let staticCreateElement: object | null = null;
    const cacheOriginX = Math.round(rawOriginX);
    const cacheOriginY = Math.round(rawOriginY);
    let staticCanvas: HTMLCanvasElement | null = null;
    let staticCtx: CanvasRenderingContext2D | null = null;
    let pad = 0;
    let bufW = width;
    let bufH = height;
    let canvasResized = false;
    if (allowStaticCache) {
      const createElement = document.createElement;
      staticCreateElement = createElement;
      const pooledBacking = prevCache === null ? reusableStaticBacking : null;
      if (pooledBacking !== null) {
        reusableStaticBacking = null;
        if (pooledBacking.floor !== null && pooledBacking.floor !== resolvedFloor) {
          releaseTileContextCaches(pooledBacking.canvasCtx);
        }
      }
      if (prevCache !== null) {
        staticCanvas = prevCache.canvas;
      } else if (pooledBacking !== null) {
        staticCanvas = pooledBacking.canvas;
      } else {
        try {
          staticCanvas = document.createElement('canvas');
        } catch {
          staticCanvas = null;
        }
      }
      if (staticCanvas != null && typeof staticCanvas.getContext === 'function') {
        let resizeOk = true;
        try {
          if (staticCanvas.width !== candidateW || staticCanvas.height !== candidateH) {
            if (prevCache !== null && staticCanvas === prevCache.canvas) {
              cachedStaticDungeon = null;
            }
            staticCanvas.width = candidateW;
            staticCanvas.height = candidateH;
            canvasResized = true;
          }
        } catch {
          resizeOk = false;
        }
        if (resizeOk) {
          try {
            staticCtx = staticCanvas.getContext('2d');
          } catch {
            staticCtx = null;
          }
        } else {
          staticCtx = null;
        }
      } else {
        staticCtx = null;
      }
      if (staticCanvas != null && staticCtx != null && hasStaticTileDrawPrimitives(staticCtx)) {
        pad = candidatePad;
        bufW = candidateW;
        bufH = candidateH;
      } else {
        recordTileOffscreenFailure(staticDungeonOffscreenFailures, createElement);
        staticCtx = null;
        if (staticCanvas != null) {
          if (prevCache !== null && prevCache.canvas === staticCanvas) {
            if (cachedStaticDungeon === prevCache) {
              cachedStaticDungeon = null;
            }
            releaseStaticDungeonCache(prevCache);
            prevCache = null;
          } else {
            if (pooledBacking !== null && staticCanvas === pooledBacking.canvas) {
              releaseTileContextCaches(pooledBacking.canvasCtx);
            }
            if (typeof staticCanvas === 'object') {
              releaseCanvasBacking(staticCanvas);
            }
          }
          staticCanvas = null;
        }
      }
    }

    let patchedCache: StaticDungeonCache | null = null;
    if (
      staticCanvas !== null &&
      staticCtx !== null &&
      !canvasResized &&
      prevCache !== null &&
      prevCache.floor === resolvedFloor &&
      prevCache.hasValidGrid &&
      isGridEligible &&
      prevCache.canvas === staticCanvas &&
      prevCache.width === width &&
      prevCache.height === height &&
      prevCache.tileSize === tileSize &&
      prevCache.pad === pad &&
      prevCache.gridWidth === gridWidth &&
      prevCache.gridHeight === gridHeight &&
      prevCache.prevCellStates.length === totalGridCells
    ) {
      const nextStreakX = advanceScrollStreak(
        prevCache.scrollStreakPxX,
        originX - prevCache.lastViewportOriginX,
        tileSize,
      );
      const nextStreakY = advanceScrollStreak(
        prevCache.scrollStreakPxY,
        originY - prevCache.lastViewportOriginY,
        tileSize,
      );
      const withinPad =
        Math.abs(originX - prevCache.originX) <= pad &&
        Math.abs(originY - prevCache.originY) <= pad;
      let effectiveOriginX = prevCache.originX;
      let effectiveOriginY = prevCache.originY;
      let shiftX = 0;
      let shiftY = 0;
      let canTryPatch = withinPad;

      if (!withinPad) {
        const exceedX = Math.abs(originX - prevCache.originX) > pad;
        const exceedY = Math.abs(originY - prevCache.originY) > pad;
        let targetOriginX = cacheOriginX;
        let targetOriginY = cacheOriginY;

        if (exceedX) {
          const wantEastLookahead = nextStreakX <= -pad && originX < prevCache.originX;
          const wantWestLookahead = nextStreakX >= pad && originX > prevCache.originX;
          if (wantEastLookahead || wantWestLookahead) {
            const biasedX = wantEastLookahead
              ? Math.ceil(originX - pad)
              : Math.floor(originX + pad);
            const maxShiftX = Math.max(
              Math.abs(cacheOriginX - prevCache.originX),
              Math.floor(bufW * 0.4),
            );
            if (Math.abs(biasedX - prevCache.originX) <= maxShiftX) {
              targetOriginX = biasedX;
            }
          }
        } else if (originX === prevCache.lastViewportOriginX) {
          targetOriginX = prevCache.originX;
        }

        if (exceedY) {
          const wantSouthLookahead = nextStreakY <= -pad && originY < prevCache.originY;
          const wantNorthLookahead = nextStreakY >= pad && originY > prevCache.originY;
          if (wantSouthLookahead || wantNorthLookahead) {
            const biasedY = wantSouthLookahead
              ? Math.ceil(originY - pad)
              : Math.floor(originY + pad);
            const maxShiftY = Math.max(
              Math.abs(cacheOriginY - prevCache.originY),
              Math.floor(bufH * 0.4),
            );
            if (Math.abs(biasedY - prevCache.originY) <= maxShiftY) {
              targetOriginY = biasedY;
            }
          }
        } else if (originY === prevCache.lastViewportOriginY) {
          targetOriginY = prevCache.originY;
        }

        const candShiftX = targetOriginX - prevCache.originX;
        const candShiftY = targetOriginY - prevCache.originY;
        if (
          Math.abs(candShiftX) < bufW &&
          Math.abs(candShiftY) < bufH &&
          typeof staticCtx.drawImage === 'function'
        ) {
          effectiveOriginX = targetOriginX;
          effectiveOriginY = targetOriginY;
          shiftX = candShiftX;
          shiftY = candShiftY;
          canTryPatch = true;
        }
      }

      if (canTryPatch) {
        cachedStaticDungeon = null;
        let patchResult: IncrementalStaticPatchResult = 'rebuild';
        try {
          patchResult = tryIncrementalStaticPatch(
            prevCache,
            staticCanvas,
            staticCtx,
            dungeon,
            hasValidPlayer,
            effectiveOriginX,
            effectiveOriginY,
            shiftX,
            shiftY,
            pad,
            bufW,
            bufH,
            tileSize,
            sigInfo,
            activeCorrodeTideMask,
            sameDungeonRef,
          );
        } catch (err) {
          releaseTileContextCaches(staticCtx);
          releaseCanvasBacking(staticCanvas);
          throw err;
        }
        if (patchResult === 'patched') {
          prevCache.scrollStreakPxX = nextStreakX;
          prevCache.scrollStreakPxY = nextStreakY;
          prevCache.lastViewportOriginX = originX;
          prevCache.lastViewportOriginY = originY;
          patchedCache = prevCache;
        } else if (patchResult === 'shift-failed') {
          if (staticCreateElement !== null) {
            recordTileOffscreenFailure(staticDungeonOffscreenFailures, staticCreateElement);
          }
          releaseStaticDungeonCache(prevCache);
          prevCache = null;
          staticCanvas = null;
          staticCtx = null;
          pad = 0;
          bufW = width;
          bufH = height;
        }
      }
    }

    if (patchedCache !== null) {
      let patchBlitOk = false;
      try {
        ctx.drawImage(
          patchedCache.canvas,
          originX - patchedCache.originX - pad,
          originY - patchedCache.originY - pad,
        );
        patchBlitOk = true;
      } catch {
        patchBlitOk = false;
      }
      if (patchBlitOk) {
        if (staticCreateElement !== null) {
          resetTileOffscreenFailure(staticDungeonOffscreenFailures, staticCreateElement);
        }
        cachedStaticDungeon = patchedCache;
        visibleWalkableCells = patchedCache.visibleWalkableCells;
        exploredWalkableCells = patchedCache.exploredWalkableCells;
        visibleWallCells = patchedCache.visibleWallCells;
        activeLanternCells = patchedCache.activeLanternCells;
        animatedSealCells = patchedCache.animatedSealCells;
        animatedLanternSconceCells = patchedCache.animatedLanternSconceCells;
        activeGridCells = patchedCache.hasValidGrid ? patchedCache.gridCells : null;
        activeCellLookup = patchedCache.hasValidGrid ? null : patchedCache.cellLookup;
        showPlayerLight = patchedCache.showPlayerLight;
      } else {
        if (staticCreateElement !== null) {
          recordTileOffscreenFailure(staticDungeonOffscreenFailures, staticCreateElement);
        }
        cachedStaticDungeon = null;
        releaseStaticDungeonCache(patchedCache);
        patchedCache = null;
        prevCache = null;
        staticCanvas = null;
        staticCtx = null;
        pad = 0;
        bufW = width;
        bufH = height;
      }
    }

    if (patchedCache === null) {
      const hasOffscreen = staticCanvas !== null && staticCtx !== null;
      const drawOriginX = hasOffscreen ? cacheOriginX + pad : originX;
      const drawOriginY = hasOffscreen ? cacheOriginY + pad : originY;
      if (hasOffscreen && prevCache !== null) {
        cachedStaticDungeon = null;
      }
      const reuseSource =
        hasOffscreen &&
        prevCache !== null &&
        isGridEligible &&
        prevCache.gridWidth === gridWidth &&
        prevCache.gridHeight === gridHeight &&
        prevCache.prevCellStates.length === totalGridCells
          ? prevCache
          : null;

      const prevCellStates = isGridEligible
        ? reuseSource !== null
          ? reuseSource.prevCellStates
          : new Uint16Array(totalGridCells)
        : EMPTY_UINT16;
      const nextCellStates =
        hasOffscreen && isGridEligible
          ? reuseSource !== null
            ? reuseSource.nextCellStates
            : new Uint16Array(totalGridCells)
          : EMPTY_UINT16;
      const dirtyFlags =
        hasOffscreen && isGridEligible
          ? reuseSource !== null
            ? reuseSource.dirtyFlags
            : new Uint8Array(totalGridCells)
          : EMPTY_UINT8;
      const gridCells: Array<DungeonRenderCell | undefined> = isGridEligible
        ? reuseSource !== null
          ? reuseSource.gridCells
          : new Array<DungeonRenderCell | undefined>(totalGridCells)
        : [];
      const dirtyDrawCells = reuseSource !== null ? reuseSource.dirtyDrawCells : [];

      if (isGridEligible) {
        prevCellStates.fill(0);
        gridCells.fill(undefined);
      }
      dirtyDrawCells.length = 0;

      let validGrid = isGridEligible;
      const reusableCellLookup =
        hasOffscreen && prevCache !== null && prevCache.cellLookup !== null
          ? prevCache.cellLookup
          : null;
      if (reusableCellLookup !== null) {
        reusableCellLookup.packed.clear();
      }
      let cellLookup: PackedCellLookup | null = validGrid
        ? null
        : reusableCellLookup ?? {
            [PACKED_CELL_LOOKUP_BRAND]: true,
            packed: new Map<number | string, DungeonRenderCell>(),
          };
      const onScreenCells: DungeonRenderCell[] = [];
      const visWalk = reuseSource !== null ? reuseSource.visibleWalkableCells : [];
      const expWalk = reuseSource !== null ? reuseSource.exploredWalkableCells : [];
      const visWall = reuseSource !== null ? reuseSource.visibleWallCells : [];
      const actLantern = reuseSource !== null ? reuseSource.activeLanternCells : [];
      const animSeals = reuseSource !== null ? reuseSource.animatedSealCells : [];
      const animSconces = reuseSource !== null ? reuseSource.animatedLanternSconceCells : [];
      visWalk.length = 0;
      expWalk.length = 0;
      visWall.length = 0;
      actLantern.length = 0;
      animSeals.length = 0;
      animSconces.length = 0;
      const lightCullMargin = tileSize * (TILE_METRICS.lanternRadiusTiles + 1) + pad;
      SCRATCH_STATIC_GRID_ORDER.length = 0;

      for (let i = 0; i < cells.length; i += 1) {
        let cell: DungeonRenderCell | undefined;
        let cx = Number.NaN;
        let cy = Number.NaN;
        let walkable = false;
        let fog: FogState = 'hidden';
        let marker: RoomMarker = 'none';
        let hasLantern = false;
        let isCorridor: boolean | undefined;
        let framingMarker: FramedSpecialRoomMarker | undefined;
        try {
          const raw = cells[i];
          if (raw === undefined || raw === null || typeof raw !== 'object') {
            continue;
          }
          cell = raw;
          cx = raw.x;
          cy = raw.y;
          walkable = Boolean(raw.walkable);
          fog = normalizeFogState(raw.fog);
          marker = raw.marker;
          hasLantern = Boolean(raw.hasLantern);
          isCorridor = raw.isCorridor;
          framingMarker = readSafeCellFramingMarker(raw);
        } catch {
          continue;
        }
        if (validGrid) {
          if (
            !Number.isInteger(cx) ||
            !Number.isInteger(cy) ||
            cx < 0 ||
            cx >= gridWidth ||
            cy < 0 ||
            cy >= gridHeight
          ) {
            validGrid = false;
          } else {
            const idx = cy * gridWidth + cx;
            if (prevCellStates[idx] !== 0) {
              validGrid = false;
            } else {
              prevCellStates[idx] = packCellStateFromFields(
                walkable,
                fog,
                marker,
                hasLantern,
                isCorridor,
                framingMarker,
                shouldDeferFloodedFloorSealFromFields(
                  walkable,
                  fog,
                  marker,
                  cx,
                  cy,
                  activeCorrodeTideMask,
                  gridWidth,
                  gridHeight,
                ),
              );
              gridCells[idx] = cell;
              SCRATCH_STATIC_GRID_ORDER.push(idx);
            }
          }
          if (!validGrid) {
            onScreenCells.length = 0;
            visWalk.length = 0;
            expWalk.length = 0;
            visWall.length = 0;
            actLantern.length = 0;
            animSeals.length = 0;
            animSconces.length = 0;
            cellLookup =
              reusableCellLookup ?? {
                [PACKED_CELL_LOOKUP_BRAND]: true,
                packed: new Map<number | string, DungeonRenderCell>(),
              };
            for (let k = 0; k < SCRATCH_STATIC_GRID_ORDER.length; k += 1) {
              const gIdx = SCRATCH_STATIC_GRID_ORDER[k];
              if (gIdx === undefined) {
                continue;
              }
              const prevCell = gridCells[gIdx];
              if (prevCell !== undefined) {
                const pGx = gIdx % gridWidth;
                const pGy = (gIdx - pGx) / gridWidth;
                cellLookup.packed.set(packCellCoord(pGx, pGy), prevCell);
              }
            }
            SCRATCH_STATIC_GRID_ORDER.length = 0;
            cellLookup.packed.set(packCellCoord(cx, cy), cell);
          } else {
            pushCellToRenderBucketsFromFields(
              cell,
              cx,
              cy,
              fog,
              walkable,
              marker,
              hasLantern,
              drawOriginX,
              drawOriginY,
              tileSize,
              bufW,
              bufH,
              lightCullMargin,
              onScreenCells,
              visWalk,
              expWalk,
              visWall,
              actLantern,
              animSeals,
              animSconces,
              deferOverlayFloorSeals,
            );
          }
        } else if (cellLookup !== null) {
          cellLookup.packed.set(packCellCoord(cx, cy), cell);
        }
      }
      SCRATCH_STATIC_GRID_ORDER.length = 0;

      if (!validGrid && cellLookup !== null) {
        for (const cell of cellLookup.packed.values()) {
          pushCellToRenderBuckets(
            cell,
            drawOriginX,
            drawOriginY,
            tileSize,
            bufW,
            bufH,
            lightCullMargin,
            onScreenCells,
            visWalk,
            expWalk,
            visWall,
            actLantern,
            animSeals,
            animSconces,
            deferOverlayFloorSeals,
          );
        }
      }

      const px = hasValidPlayer ? Math.round(dungeon.playerX) : -1;
      const py = hasValidPlayer ? Math.round(dungeon.playerY) : -1;
      const playerCell = !hasValidPlayer
        ? undefined
        : validGrid
          ? px >= 0 && px < gridWidth && py >= 0 && py < gridHeight
            ? gridCells[py * gridWidth + px]
            : undefined
          : cellLookup !== null
            ? getCellFromLookup(cellLookup, px, py)
            : undefined;
      let playerFogRevealed = true;
      if (playerCell !== undefined && playerCell !== null) {
        const pFog = tryReadCellFog(playerCell);
        playerFogRevealed = pFog !== null && isRevealedFog(pFog);
      }
      showPlayerLight = hasValidPlayer && playerFogRevealed;

      const targetCtx = staticCtx ?? ctx;
      let committedOffscreenCache = false;
      let releasedOffscreenCache = false;
      try {
        targetCtx.save();
        try {
          safeSetLineDash(targetCtx, EMPTY_LINE_DASH);
          targetCtx.fillStyle = theme.palette.abyssBg;
          targetCtx.fillRect(0, 0, bufW, bufH);

          renderStaticTilesToContext(
            targetCtx,
            onScreenCells,
            validGrid ? gridCells : null,
            gridWidth,
            gridHeight,
            validGrid ? null : cellLookup,
            drawOriginX,
            drawOriginY,
            tileSize,
            resolvedFloor,
            activeCorrodeTideMask,
            deferOverlayFloorSeals,
          );
        } finally {
          targetCtx.restore();
        }

        if (hasOffscreen && staticCanvas !== null) {
          let freshBlitOk = false;
          try {
            ctx.drawImage(staticCanvas, originX - cacheOriginX - pad, originY - cacheOriginY - pad);
            freshBlitOk = true;
          } catch {
            freshBlitOk = false;
          }
          if (freshBlitOk) {
            if (staticCreateElement !== null) {
              resetTileOffscreenFailure(staticDungeonOffscreenFailures, staticCreateElement);
            }
            const sig =
              sigInfo ??
              computeDungeonStaticSignature(dungeon, hasValidPlayer, activeCorrodeTideMask);
            cachedStaticDungeon = {
              dungeon,
              floor: resolvedFloor,
              corrodeTideMask: activeCorrodeTideMask,
              sigH1: sig.h1,
              sigH2: sig.h2,
              sigWidth: sig.width,
              sigHeight: sig.height,
              sigCellCount: sig.cellCount,
              width,
              height,
              pad,
              tileSize,
              originX: cacheOriginX,
              originY: cacheOriginY,
              lastViewportOriginX: originX,
              lastViewportOriginY: originY,
              scrollStreakPxX: 0,
              scrollStreakPxY: 0,
              gridWidth,
              gridHeight,
              hasValidGrid: validGrid,
              prevCellStates,
              nextCellStates,
              dirtyFlags,
              gridCells,
              cellLookup: validGrid ? null : cellLookup,
              dirtyDrawCells,
              canvas: staticCanvas,
              canvasCtx: staticCtx,
              visibleWalkableCells: visWalk,
              exploredWalkableCells: expWalk,
              visibleWallCells: visWall,
              activeLanternCells: actLantern,
              animatedSealCells: animSeals,
              animatedLanternSconceCells: animSconces,
              showPlayerLight,
            };
            committedOffscreenCache = true;
          } else {
            cachedStaticDungeon = null;
            if (staticCreateElement !== null) {
              recordTileOffscreenFailure(staticDungeonOffscreenFailures, staticCreateElement);
            }
            if (prevCache !== null && reuseSource === null) {
              if (prevCache.cellLookup === cellLookup) {
                prevCache.cellLookup = null;
              }
              releaseStaticDungeonCache(prevCache);
            }
            releaseTileContextCaches(staticCtx);
            releaseCanvasBacking(staticCanvas);
            releasedOffscreenCache = true;
            const directCells: DungeonRenderCell[] = [];
            for (let i = 0; i < onScreenCells.length; i += 1) {
              const cell = onScreenCells[i];
              if (cell === undefined || cell === null) continue;
              let cx = Number.NaN;
              let cy = Number.NaN;
              try {
                cx = cell.x;
                cy = cell.y;
              } catch {
                continue;
              }
              const tx = originX + cx * tileSize;
              const ty = originY + cy * tileSize;
              if (tx + tileSize > 0 && tx < width && ty + tileSize > 0 && ty < height) {
                directCells.push(cell);
              }
            }
            ctx.save();
            try {
              safeSetLineDash(ctx, EMPTY_LINE_DASH);
              ctx.fillStyle = theme.palette.abyssBg;
              ctx.fillRect(0, 0, width, height);
              renderStaticTilesToContext(
                ctx,
                directCells,
                validGrid ? gridCells : null,
                gridWidth,
                gridHeight,
                validGrid ? null : cellLookup,
                originX,
                originY,
                tileSize,
                resolvedFloor,
                activeCorrodeTideMask,
                deferOverlayFloorSeals,
              );
            } finally {
              ctx.restore();
            }
          }
        }
      } finally {
        if (
          !committedOffscreenCache &&
          !releasedOffscreenCache &&
          hasOffscreen &&
          staticCanvas !== null
        ) {
          releaseTileContextCaches(staticCtx);
          releaseCanvasBacking(staticCanvas);
        }
      }

      visibleWalkableCells = visWalk;
      exploredWalkableCells = expWalk;
      visibleWallCells = visWall;
      activeLanternCells = actLantern;
      animatedSealCells = animSeals;
      animatedLanternSconceCells = animSconces;
      activeGridCells = validGrid ? gridCells : null;
      activeCellLookup = validGrid ? null : cellLookup;
    }
  }

  const showResolvedPlayerLight = showPlayerLight && hasFinitePlayerScreen;

  // Dynamic Pass 2a-chamber-framing (2F/4F/5F 3x3 special-room & revealed-secret architectural framing):
  // Floor-authentic aprons & inlaid rails for 2F (fractured stele terrace), 4F (dry-weir bulkhead,
  // skipping flooded tiles), and 5F (harmonic-chime octant prow), clipped strictly to visible walkable
  // tiles and painted BEFORE 4F corrosive tide, 2F mist drift, 5F acoustic nodal pulse, Pass 2b seals,
  // and Pass 2c beacons.
  if (
    (resolvedFloor === 2 || resolvedFloor === 4 || resolvedFloor === 5) &&
    visibleWalkableCells.length > 0
  ) {
    drawSpecialRoomChamberFramingOverlayInternal(
      ctx,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      width,
      height,
      activeGridCells,
      gridWidth,
      gridHeight,
      activeCellLookup,
      activeGridCells === null && activeCellLookup === null ? cells : null,
      resolvedFloor === 4 ? activeCorrodeTideMask : null,
      activeGridCells === null,
      exploredWalkableCells,
    );
  }

  // Dynamic Pass 2a: 4F corrosive tide overlays on visible and mapped explored walkable flooded tiles
  // (rendered strictly after static cache blit and before ALL room seals, sconces, beacons, and entities).
  if (activeCorrodeTidePhase !== null && activeCorrodeTideMask !== null) {
    try {
      drawCorrodeTideOverlayInternal(
        ctx,
        null,
        dungeon.width,
        dungeon.height,
        visibleWalkableCells,
        originX,
        originY,
        tileSize,
        theme,
        t,
        activeGridCells,
        activeCellLookup,
        activeGridCells === null && activeCellLookup === null ? cells : null,
        exploredWalkableCells,
        activeCorrodeTidePhase,
        activeCorrodeTideMask,
      );
      // Draw deferred static (non-animated) room seals on flooded visible tiles strictly above
      // the tide overlay across ALL phases ('calm', 'warning', 'surge') — Pass 1 omits them
      // whenever activeCorrodeTideMask[idx] === true, eliminating 2x double-compositing in
      // warning/surge while preserving exact tile-rect clipping and 0 static rebakes on phase flips.
      // Explored room seals are already baked once at 0.78 alpha in StaticDungeonCache and remain
      // strictly disjoint from outer explored corner L-ticks (>= 0.41 * tileSize across all edgeMasks).
      // Animated 'exit'/'boss' seals (and all visible walkable 2F/3F floor seals) render immediately
      // next in Pass 2b across all phases; skip this Pass 2a redraw on 2F/3F so synthetic floor: 2/3 +
      // corrodeTide views never double-composite a flooded visible static floor seal.
      if (!deferOverlayFloorSeals) {
        let hasFloodedStaticSeal = false;
        for (let i = 0; i < SCRATCH_FLOODED_VISIBLE_CELLS.length; i += 1) {
          const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
          if (cell === undefined || cell === null) {
            continue;
          }
          let marker: unknown;
          try {
            marker = cell.marker;
          } catch {
            continue;
          }
          if (
            marker !== 'none' &&
            marker !== 'exit' &&
            marker !== 'boss' &&
            hasKnownRoomMarkerStyle(marker)
          ) {
            hasFloodedStaticSeal = true;
            break;
          }
        }
        if (hasFloodedStaticSeal) {
          ctx.save();
          try {
            ctx.lineCap = 'butt';
            ctx.lineJoin = 'miter';
            for (let i = 0; i < SCRATCH_FLOODED_VISIBLE_CELLS.length; i += 1) {
              const cell = SCRATCH_FLOODED_VISIBLE_CELLS[i];
              if (cell === undefined || cell === null) {
                continue;
              }
              let marker: unknown;
              let cx = Number.NaN;
              let cy = Number.NaN;
              let walkable = false;
              let fog: FogState = 'visible';
              let hasLantern = false;
              try {
                marker = cell.marker;
                if (
                  marker === 'none' ||
                  marker === 'exit' ||
                  marker === 'boss' ||
                  !hasKnownRoomMarkerStyle(marker)
                ) {
                  continue;
                }
                cx = cell.x;
                cy = cell.y;
                walkable = Boolean(cell.walkable);
                fog = cell.fog;
                hasLantern = Boolean(cell.hasLantern);
              } catch {
                continue;
              }
              const tx = originX + cx * tileSize;
              const ty = originY + cy * tileSize;
              if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
                continue;
              }
              ctx.save();
              try {
                if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
                  ctx.beginPath();
                  ctx.rect(tx, ty, tileSize, tileSize);
                  ctx.clip();
                }
                SCRATCH_TILE_INPUT.floor = resolvedFloor;
                SCRATCH_TILE_INPUT.gridX = cx;
                SCRATCH_TILE_INPUT.gridY = cy;
                SCRATCH_TILE_INPUT.walkable = walkable;
                SCRATCH_TILE_INPUT.fog = fog;
                SCRATCH_TILE_INPUT.marker = marker;
                SCRATCH_TILE_INPUT.hasLantern = hasLantern;
                drawFloorRoomSeal(ctx, SCRATCH_TILE_INPUT, tx, ty, tileSize, t);
              } finally {
                ctx.restore();
              }
            }
          } finally {
            ctx.restore();
          }
        }
      }
    } finally {
      SCRATCH_FLOODED_VISIBLE_CELLS.length = 0;
      SCRATCH_FLOODED_EXPLORED_CELLS.length = 0;
      SCRATCH_FLOODED_DOORWAY_MASKS.length = 0;
      SCRATCH_FLOODED_CONNECTED_MASKS.length = 0;
      SCRATCH_FLOODED_EXPLORED_DOORWAY_MASKS.length = 0;
      SCRATCH_CORRODE_FALLBACK_INDICES.length = 0;
      SCRATCH_CORRODE_CELL_LOOKUP.clear();
      SCRATCH_STANDALONE_TIDE_CELLS.clear();
    }
  }

  // Dynamic Pass 2a-courtyard (残灯石座光晕): 1F floor-hugging subtractive warm amber hearth glow
  // & bronze-fillet octagonal rings drawn strictly BEFORE Pass 2b static/animated room floor seals
  // and Pass 2c warm courtyard lantern motes so seals and motes stay crisp on top.
  if (resolvedFloor === 1 && visibleWalkableCells.length > 0) {
    drawCourtyardHearthGlowOverlayInternal(
      ctx,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      showResolvedPlayerLight ? rawPlayerTileX : undefined,
      showResolvedPlayerLight ? rawPlayerTileY : undefined,
      width,
      height,
      activeLanternCells,
      true,
    );
  }

  // Dynamic Pass 2a-mist (stele cloister mist drift): 2F floor-hugging cold silver-jade mist ribbons
  // drawn strictly BEFORE Pass 2b animated room seals and Pass 2c Stele Mist-Brazier beacons so mist
  // never sweeps over seals or warm brazier flames ([WORLD-AUD-16.1], [WORLD-AUD-27.1]).
  if (resolvedFloor === 2 && visibleWalkableCells.length > 0) {
    drawSteleCloisterMistDriftOverlayInternal(
      ctx,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      hasValidPlayer ? dungeon.playerX : undefined,
      hasValidPlayer ? dungeon.playerY : undefined,
      width,
      height,
      safeSteleBraziers,
      activeGridCells,
      gridWidth,
      gridHeight,
      activeCellLookup,
      activeGridCells === null && activeCellLookup === null ? cells : null,
      true,
    );
  }

  // Dynamic Pass 2a-seal-cadence (镇碑镶嵌与青铜律动): 3F 3x3 special-room framing aprons/rails
  // & warm-bronze seal-grid cadence plinths clipped strictly to visible walkable tiles, painted BEFORE
  // Pass 2a-seal verdigris runes/embers, Pass 2b animated floor seals, and Pass 2c patrol beacons.
  if (resolvedFloor === 3 && visibleWalkableCells.length > 0) {
    drawSealCourtCadenceOverlayInternal(
      ctx,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      showResolvedPlayerLight ? rawPlayerTileX : undefined,
      showResolvedPlayerLight ? rawPlayerTileY : undefined,
      width,
      height,
      activeLanternCells,
      safePatrolLanterns,
      activeGridCells,
      gridWidth,
      gridHeight,
      activeCellLookup,
      activeGridCells === null && activeCellLookup === null ? cells : null,
      activeGridCells === null,
    );
  }

  // Dynamic Pass 2a-seal (seal court ambient): 3F floor-hugging verdigris seal runes & rising antique-gold
  // incense embers clipped strictly to visible walkable tiles, painted BEFORE Pass 2b animated floor room seals
  // and Pass 2c patrol lantern beacons so animated seals and beacons stay crisp on top.
  if (resolvedFloor === 3 && visibleWalkableCells.length > 0) {
    drawSealCourtAmbientOverlayInternal(
      ctx,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      showResolvedPlayerLight ? rawPlayerTileX : undefined,
      showResolvedPlayerLight ? rawPlayerTileY : undefined,
      width,
      height,
      safePatrolLanterns,
      activeGridCells,
      gridWidth,
      gridHeight,
      activeCellLookup,
      activeGridCells === null && activeCellLookup === null ? cells : null,
      hasValidPlayer ? Math.round(rawPlayerTileX) : undefined,
      hasValidPlayer ? Math.round(rawPlayerTileY) : undefined,
      true,
    );
  }

  // Dynamic Pass 2a-bell (acoustic nodal pulse): 5F floor-hugging deep amethyst nodal pools &
  // chime-violet octagonal bezels clipped strictly to visible walkable tiles, painted BEFORE
  // Pass 2b animated exit/boss floor seals & sconces and Pass 2c expanding resonance arcs.
  if (resolvedFloor === 5 && visibleWalkableCells.length > 0) {
    drawBellGalleryNodalResonanceOverlayInternal(
      ctx,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      showResolvedPlayerLight ? rawPlayerTileX : undefined,
      showResolvedPlayerLight ? rawPlayerTileY : undefined,
      width,
      height,
      activeLanternCells,
      activeGridCells === null,
    );
  }

  // Dynamic Pass 2b: Animated room floor seals (plus visible walkable 2F/3F floor seals deferred
  // above Pass 2a-mist/Pass 2a-seal), wall sconces, and dynamic wall-mounted seals on currently visible tiles only
  for (let i = 0; i < animatedSealCells.length; i += 1) {
    const cell = animatedSealCells[i];
    if (cell === undefined || cell === null) {
      continue;
    }
    let cx = Number.NaN;
    let cy = Number.NaN;
    let walkable = false;
    let fog: FogState = 'hidden';
    let marker: RoomMarker = 'none';
    let hasLantern = false;
    try {
      walkable = Boolean(cell.walkable);
      if (!walkable) {
        continue;
      }
      cx = cell.x;
      cy = cell.y;
      fog = normalizeFogState(cell.fog);
      if (fog !== 'visible') {
        continue;
      }
      marker = cell.marker;
      hasLantern = Boolean(cell.hasLantern);
    } catch {
      continue;
    }
    const tx = originX + cx * tileSize;
    const ty = originY + cy * tileSize;
    if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
      continue;
    }
    ctx.save();
    try {
      safeSetLineDash(ctx, EMPTY_LINE_DASH);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
        ctx.beginPath();
        ctx.rect(tx, ty, tileSize, tileSize);
        ctx.clip();
      }
      SCRATCH_TILE_INPUT.floor = resolvedFloor;
      SCRATCH_TILE_INPUT.gridX = cx;
      SCRATCH_TILE_INPUT.gridY = cy;
      SCRATCH_TILE_INPUT.walkable = walkable;
      SCRATCH_TILE_INPUT.fog = fog;
      SCRATCH_TILE_INPUT.marker = marker;
      SCRATCH_TILE_INPUT.hasLantern = hasLantern;
      SCRATCH_TILE_INPUT.corridorAxis = 'none';
      drawFloorRoomSeal(ctx, SCRATCH_TILE_INPUT, tx, ty, tileSize, t);
    } finally {
      ctx.restore();
    }
  }
  for (let i = 0; i < animatedLanternSconceCells.length; i += 1) {
    const cell = animatedLanternSconceCells[i];
    if (cell === undefined || cell === null) {
      continue;
    }
    let cx = Number.NaN;
    let cy = Number.NaN;
    let walkable = false;
    let fog: FogState = 'hidden';
    let marker: RoomMarker = 'none';
    let hasLantern = false;
    try {
      cx = cell.x;
      cy = cell.y;
      walkable = Boolean(cell.walkable);
      fog = normalizeFogState(cell.fog);
      hasLantern = Boolean(cell.hasLantern);
      if (fog !== 'visible' || !hasLantern) {
        continue;
      }
      marker = cell.marker;
    } catch {
      continue;
    }
    const tx = originX + cx * tileSize;
    const ty = originY + cy * tileSize;
    if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
      continue;
    }
    ctx.save();
    try {
      if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
        ctx.beginPath();
        ctx.rect(tx, ty, tileSize, tileSize);
        ctx.clip();
      }
      SCRATCH_TILE_INPUT.floor = resolvedFloor;
      SCRATCH_TILE_INPUT.gridX = cx;
      SCRATCH_TILE_INPUT.gridY = cy;
      SCRATCH_TILE_INPUT.walkable = walkable;
      SCRATCH_TILE_INPUT.fog = fog;
      SCRATCH_TILE_INPUT.marker = marker;
      SCRATCH_TILE_INPUT.hasLantern = hasLantern;
      drawLanternSconce(ctx, SCRATCH_TILE_INPUT, tx, ty, tileSize, t);
    } finally {
      ctx.restore();
    }
  }
  for (let i = 0; i < animatedSealCells.length; i += 1) {
    const cell = animatedSealCells[i];
    if (cell === undefined || cell === null) {
      continue;
    }
    let cx = Number.NaN;
    let cy = Number.NaN;
    let walkable = false;
    let fog: FogState = 'hidden';
    let marker: RoomMarker = 'none';
    let hasLantern = false;
    try {
      walkable = Boolean(cell.walkable);
      if (walkable) {
        continue;
      }
      cx = cell.x;
      cy = cell.y;
      fog = normalizeFogState(cell.fog);
      if (fog !== 'visible') {
        continue;
      }
      marker = cell.marker;
      hasLantern = Boolean(cell.hasLantern);
    } catch {
      continue;
    }
    const tx = originX + cx * tileSize;
    const ty = originY + cy * tileSize;
    if (!hasSafeFiniteTileRect(tx, ty, tileSize)) {
      continue;
    }
    ctx.save();
    try {
      if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
        ctx.beginPath();
        ctx.rect(tx, ty, tileSize, tileSize);
        ctx.clip();
      }
      SCRATCH_TILE_INPUT.floor = resolvedFloor;
      SCRATCH_TILE_INPUT.gridX = cx;
      SCRATCH_TILE_INPUT.gridY = cy;
      SCRATCH_TILE_INPUT.walkable = walkable;
      SCRATCH_TILE_INPUT.fog = fog;
      SCRATCH_TILE_INPUT.marker = marker;
      SCRATCH_TILE_INPUT.hasLantern = hasLantern;
      drawWallRoomSeal(ctx, SCRATCH_TILE_INPUT, tx, ty, tileSize, t);
    } finally {
      ctx.restore();
    }
  }

  // Dynamic Pass 2c: 3F floating antique-bronze patrol lantern beacons clipped strictly to visible walkable tiles.
  collectVisiblePatrolLanterns(
    safePatrolLanterns,
    activeGridCells,
    dungeon.width,
    dungeon.height,
    cells,
    originX,
    originY,
    tileSize,
    width,
    height,
    activeCellLookup,
    hasValidPlayer ? Math.round(rawPlayerTileX) : undefined,
    hasValidPlayer ? Math.round(rawPlayerTileY) : undefined,
  );
  if (SCRATCH_VISIBLE_PATROL_LANTERNS.length > 0 && visibleWalkableCells.length > 0) {
    // Beacon visual radius (bob + outer aura + bronze frame + compact bail ring) stays strictly
    // < 0.6 * tileSize across tileSize >= 10px; compute tight screen union bbox of on-screen
    // beacons, filter visibleWalkableCells strictly to intersecting tiles, and horizontally run-merge.
    const beaconCullMargin = tileSize * 0.6;
    let onScreenBeaconCount = 0;
    let unionMinX = Number.POSITIVE_INFINITY;
    let unionMaxX = Number.NEGATIVE_INFINITY;
    let unionMinY = Number.POSITIVE_INFINITY;
    let unionMaxY = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < SCRATCH_VISIBLE_PATROL_LANTERNS.length; i += 1) {
      const lantern = SCRATCH_VISIBLE_PATROL_LANTERNS[i];
      if (lantern === undefined) {
        continue;
      }
      const lcx = originX + lantern.renderX * tileSize;
      const lcy = originY + lantern.renderY * tileSize;
      const bMinX = lcx - beaconCullMargin;
      const bMaxX = lcx + beaconCullMargin;
      const bMinY = lcy - beaconCullMargin;
      const bMaxY = lcy + beaconCullMargin;
      if (
        Number.isFinite(bMinX) &&
        Number.isFinite(bMaxX) &&
        Number.isFinite(bMinY) &&
        Number.isFinite(bMaxY) &&
        bMaxX > 0 &&
        bMinX < width &&
        bMaxY > 0 &&
        bMinY < height
      ) {
        onScreenBeaconCount += 1;
        if (bMinX < unionMinX) unionMinX = bMinX;
        if (bMaxX > unionMaxX) unionMaxX = bMaxX;
        if (bMinY < unionMinY) unionMinY = bMinY;
        if (bMaxY > unionMaxY) unionMaxY = bMaxY;
      }
    }
    if (onScreenBeaconCount > 0) {
      const canClip = typeof ctx.rect === 'function' && typeof ctx.clip === 'function';
      let shouldDrawBeacons = true;
      SCRATCH_BEACON_CLIP_CELLS.length = 0;
      try {
        if (canClip) {
          const singleBeacon = onScreenBeaconCount === 1;
          for (let j = 0; j < visibleWalkableCells.length; j += 1) {
            const cell = visibleWalkableCells[j];
            if (cell === undefined || cell === null) {
              continue;
            }
            let cellX = Number.NaN;
            let cellY = Number.NaN;
            try {
              cellX = cell.x;
              cellY = cell.y;
            } catch {
              continue;
            }
            if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) {
              continue;
            }
            const rx = originX + cellX * tileSize;
            const ry = originY + cellY * tileSize;
            const rxEnd = rx + tileSize;
            const ryEnd = ry + tileSize;
            if (
              !Number.isFinite(rx) ||
              !Number.isFinite(ry) ||
              !Number.isFinite(rxEnd) ||
              !Number.isFinite(ryEnd)
            ) {
              continue;
            }
            if (rxEnd <= 0 || rx >= width || ryEnd <= 0 || ry >= height) {
              continue;
            }
            if (rxEnd <= unionMinX || rx >= unionMaxX || ryEnd <= unionMinY || ry >= unionMaxY) {
              continue;
            }
            let hitsBeacon = singleBeacon;
            if (!hitsBeacon) {
              for (let i = 0; i < SCRATCH_VISIBLE_PATROL_LANTERNS.length; i += 1) {
                const lantern = SCRATCH_VISIBLE_PATROL_LANTERNS[i];
                if (lantern === undefined) {
                  continue;
                }
                const lcx = originX + lantern.renderX * tileSize;
                const lcy = originY + lantern.renderY * tileSize;
                const bMinX = lcx - beaconCullMargin;
                const bMaxX = lcx + beaconCullMargin;
                const bMinY = lcy - beaconCullMargin;
                const bMaxY = lcy + beaconCullMargin;
                if (
                  Number.isFinite(bMinX) &&
                  Number.isFinite(bMaxX) &&
                  Number.isFinite(bMinY) &&
                  Number.isFinite(bMaxY) &&
                  bMaxX > 0 &&
                  bMinX < width &&
                  bMaxY > 0 &&
                  bMinY < height &&
                  rxEnd > bMinX &&
                  rx < bMaxX &&
                  ryEnd > bMinY &&
                  ry < bMaxY
                ) {
                  hitsBeacon = true;
                  break;
                }
              }
            }
            if (!hitsBeacon) {
              continue;
            }
            SCRATCH_BEACON_CLIP_CELLS.push(cellY, cellX, rx, ry);
          }
          if (SCRATCH_BEACON_CLIP_CELLS.length === 0) {
            shouldDrawBeacons = false;
          } else {
            sortFlatClipCells4(SCRATCH_BEACON_CLIP_CELLS);
          }
        }
        if (shouldDrawBeacons) {
          ctx.save();
          try {
            if (canClip) {
              ctx.beginPath();
              const emittedClipRects = emitMergedFlatClipRects4(
                ctx,
                SCRATCH_BEACON_CLIP_CELLS,
                tileSize,
              );
              if (emittedClipRects === 0) {
                shouldDrawBeacons = false;
              } else {
                ctx.clip();
              }
            }
            if (shouldDrawBeacons) {
              for (let i = 0; i < SCRATCH_VISIBLE_PATROL_LANTERNS.length; i += 1) {
                const lantern = SCRATCH_VISIBLE_PATROL_LANTERNS[i];
                if (lantern === undefined) {
                  continue;
                }
                const lcx = originX + lantern.renderX * tileSize;
                const lcy = originY + lantern.renderY * tileSize;
                const bMinX = lcx - beaconCullMargin;
                const bMaxX = lcx + beaconCullMargin;
                const bMinY = lcy - beaconCullMargin;
                const bMaxY = lcy + beaconCullMargin;
                if (
                  Number.isFinite(bMinX) &&
                  Number.isFinite(bMaxX) &&
                  Number.isFinite(bMinY) &&
                  Number.isFinite(bMaxY) &&
                  bMaxX > 0 &&
                  bMinX < width &&
                  bMaxY > 0 &&
                  bMinY < height
                ) {
                  drawPatrolLanternBeacon(
                    ctx,
                    lcx,
                    lcy,
                    tileSize,
                    theme,
                    t,
                    lantern.phaseIndex,
                    lantern.renderScale,
                  );
                }
              }
            }
          } finally {
            ctx.restore();
          }
        }
      } finally {
        SCRATCH_BEACON_CLIP_CELLS.length = 0;
      }
    }
  }

  // Dynamic Pass 2c (stele braziers): 2F stele mist-braziers clipped strictly to bbox-filtered,
  // horizontally run-merged explored/visible walkable tiles.
  collectRenderSteleBraziers(
    safeSteleBraziers,
    activeGridCells,
    dungeon.width,
    dungeon.height,
    cells,
    originX,
    originY,
    tileSize,
    width,
    height,
    activeCellLookup,
  );
  if (SCRATCH_RENDER_STELE_BRAZIERS.length > 0) {
    drawSteleBrazierFogPass(
      ctx,
      'explored',
      exploredWalkableCells,
      originX,
      originY,
      tileSize,
      width,
      height,
      theme,
      t,
    );
    drawSteleBrazierFogPass(
      ctx,
      'visible',
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      width,
      height,
      theme,
      t,
    );
  }

  // Dynamic Pass 2c (bell gallery resonance): 5F live acoustic standing-wave pulse clipped strictly to visible walkable tiles ([WORLD-AUD-27.1]).
  if (resolvedFloor === 5 && visibleWalkableCells.length > 0) {
    drawBellGalleryResonanceOverlayInternal(
      ctx,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      hasValidPlayer ? dungeon.playerX : undefined,
      hasValidPlayer ? dungeon.playerY : undefined,
      width,
      height,
      activeGridCells,
      gridWidth,
      gridHeight,
      activeCellLookup,
      activeGridCells === null && activeCellLookup === null ? cells : null,
      true,
    );
  }

  // Dynamic Pass 2c (courtyard lantern motes): 1F live warm lantern-mote & micro-ember atmosphere clipped strictly to visible walkable tiles.
  if (resolvedFloor === 1 && visibleWalkableCells.length > 0) {
    drawCourtyardLanternMotesOverlayInternal(
      ctx,
      visibleWalkableCells,
      originX,
      originY,
      tileSize,
      theme,
      t,
      showResolvedPlayerLight ? rawPlayerTileX : undefined,
      showResolvedPlayerLight ? rawPlayerTileY : undefined,
      width,
      height,
      activeLanternCells,
      true,
    );
  }

  // Pass 3: Restrained warm amber atmospheric lantern pools clipped to visible tiles.
  if (
    activeLanternCells.length > 0 ||
    showResolvedPlayerLight ||
    SCRATCH_VISIBLE_PATROL_LANTERNS.length > 0 ||
    SCRATCH_LIT_BRAZIER_LIGHTS.length > 0
  ) {
    // Full warm lantern pool on walkable stone; restrained 0.34x graze on wall caps to prevent grey blowout.
    drawLightPoolsForClip(
      ctx,
      visibleWalkableCells,
      activeLanternCells,
      SCRATCH_VISIBLE_PATROL_LANTERNS,
      SCRATCH_LIT_BRAZIER_LIGHTS,
      originX,
      originY,
      tileSize,
      t,
      showResolvedPlayerLight,
      playerCx,
      playerCy,
      1.0,
    );
    drawLightPoolsForClip(
      ctx,
      visibleWallCells,
      activeLanternCells,
      SCRATCH_VISIBLE_PATROL_LANTERNS,
      SCRATCH_LIT_BRAZIER_LIGHTS,
      originX,
      originY,
      tileSize,
      t,
      showResolvedPlayerLight,
      playerCx,
      playerCy,
      0.34,
    );
  }

  // Pass 4: Soft nocturnal edge vignette framing the stage.
  drawViewportVignette(ctx, width, height, resolvedFloor);

  // Pass 5: Player lantern-bearer token rendered cleanly on top (unless caller draws Pass C top-pass).
  if (hasValidPlayer && hasFinitePlayerScreen && options?.skipPlayerToken !== true) {
    drawPlayerToken(ctx, playerCx, playerCy, tileSize, t);
  }
  } finally {
    exitActiveViewport();
    SCRATCH_VISIBLE_PATROL_LANTERNS.length = 0;
    SCRATCH_RENDER_STELE_BRAZIERS.length = 0;
    SCRATCH_LIT_BRAZIER_LIGHTS.length = 0;
    SCRATCH_BEACON_CLIP_CELLS.length = 0;
    ctx.restore();
  }
}
