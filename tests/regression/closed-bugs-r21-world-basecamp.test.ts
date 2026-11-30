import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: { style: { cursor: '' } } };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../../src/data/content-pack';
import { VIEWPORT, type FogState } from '../../src/render/coords';
import {
  FLOOR_THEMES,
  getFloorMinimapPalette,
  getFloorTheme,
  type FloorNumber,
} from '../../src/render/floorThemes';
import { hexToRgb } from '../../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../../src/render/tiles';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  resolveDefaultStarterSpeciesIds,
  resolvePackUnlockRules,
  updateHubSelection,
  type MetaProgress,
} from '../../src/save/progression';
import {
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  computeMetaHash,
  loadMetaSave,
  loadRunSave,
  parseBootQuery,
  resolveBootPlan,
  saveMetaProgress,
  saveRunState,
  type MetaHashInput,
  type StorageLike,
} from '../../src/save/storage';
import {
  ExploreScene,
  deriveEmbarkSeed,
  resolveBootSaveNotice,
} from '../../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type Direction,
  type EncounterNode,
  type FloorEncounterEnemySlot,
  type FloorEncounterEntry,
  type RunState,
} from '../../src/sim/index';
import { createLiveViewModelSource } from '../../src/ui/liveAdapter';
import type { UiViewModel } from '../../src/ui/viewModel';

// =============================================================================
// Shared Test Helpers
// =============================================================================

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = resolveDefaultStarterSpeciesIds(CONTENT_PACK).map((speciesId) => ({
  speciesId,
}));

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  public readonly throwOnGetKeys = new Set<string>();

  public getItem(key: string): string | null {
    if (this.throwOnGetKeys.has(key)) {
      throw new Error(`Simulated storage read failure for ${key}`);
    }
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }

  public peekRaw(key: string): string | null {
    return this.store.get(key) ?? null;
  }
}

function unorderedPairKey(speciesIds: readonly string[]): string {
  return [...speciesIds].sort().join('|');
}

function descendOneFloor(state: RunState): RunState {
  const readyToDescend: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: state.dungeon.stairsPos,
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  };
  return step(readyToDescend, { type: 'interact' }, CONTENT_PACK);
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults } = state.dungeon;
  const blockedApproach = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blockedApproach.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (
      next.phase === 'battle' &&
      next.battle !== null &&
      next.battle.encounterId === encounter.id
    ) {
      return next;
    }
  }
  throw new Error(
    `Could not step into encounter ${encounter.id} (${encounter.speciesId}) on floor ${String(state.floor)}`,
  );
}

function alignExpectedSlotsToLead(
  slots: readonly FloorEncounterEnemySlot[],
  leadSpeciesId: string,
): readonly FloorEncounterEnemySlot[] {
  const leadIdx = slots.findIndex((slot) => slot.speciesId.trim() === leadSpeciesId);
  if (leadIdx <= 0) {
    return slots;
  }
  const origFront = slots[0]!;
  const leadSlot = slots[leadIdx]!;
  const promoted: FloorEncounterEnemySlot = {
    speciesId: leadSlot.speciesId,
    row: 'front',
    levelScaleBp: origFront.levelScaleBp,
    ...(origFront.extraShield !== undefined ? { extraShield: origFront.extraShield } : {}),
  };
  const demoted: FloorEncounterEnemySlot = {
    speciesId: origFront.speciesId,
    row: 'back',
    levelScaleBp: leadSlot.levelScaleBp,
    ...(leadSlot.extraShield !== undefined ? { extraShield: leadSlot.extraShield } : {}),
  };
  const result: FloorEncounterEnemySlot[] = [promoted];
  for (let i = 0; i < slots.length; i += 1) {
    if (i === leadIdx) continue;
    const slot = slots[i]!;
    result.push(i === 0 ? demoted : { ...slot, row: 'back' });
  }
  return result;
}

// =============================================================================
// Lightweight Headless Canvas2D Spy Harness (for StaticDungeonCache Tests)
// =============================================================================

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly styles: string[];
  readonly geometryLog: string[];
  readonly drawnImages: unknown[];
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createRecordingCtx(): RecordingCtxHandle {
  const styles: string[] = [];
  const geometryLog: string[] = [];
  const drawnImages: unknown[] = [];
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    clearRect: 0,
    drawImage: 0,
  };
  let saveDepth = 0;

  interface StackFrame {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    tx: number;
    ty: number;
  }
  const stack: StackFrame[] = [];
  let fillStyle: unknown = '';
  let strokeStyle: unknown = '';
  let lineWidth = 1;
  let tx = 0;
  let ty = 0;

  const formatStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, tx, ty });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    translate(x: number, y: number): void {
      tx += x;
      ty += y;
    },
    scale(): void {},
    rotate(): void {},
    beginPath(): void {},
    closePath(): void {},
    moveTo(x: number, y: number): void {
      geometryLog.push(`M${(x + tx).toFixed(1)},${(y + ty).toFixed(1)}`);
    },
    lineTo(x: number, y: number): void {
      geometryLog.push(`L${(x + tx).toFixed(1)},${(y + ty).toFixed(1)}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      geometryLog.push(
        `Q${(cpx + tx).toFixed(1)},${(cpy + ty).toFixed(1)},${(x + tx).toFixed(1)},${(y + ty).toFixed(1)}`,
      );
    },
    bezierCurveTo(): void {},
    arc(x: number, y: number, r: number): void {
      geometryLog.push(`A${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${r.toFixed(1)}`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      geometryLog.push(`R${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`);
    },
    clip(): void {},
    clearRect(): void {
      counts.clearRect += 1;
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      styles.push(formatStyle(fillStyle));
      geometryLog.push(`FR${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      styles.push(formatStyle(strokeStyle));
      geometryLog.push(`SR${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`);
    },
    fill(): void {
      counts.fill += 1;
      styles.push(formatStyle(fillStyle));
    },
    stroke(): void {
      counts.stroke += 1;
      styles.push(formatStyle(strokeStyle));
    },
    drawImage(image: unknown): void {
      counts.drawImage += 1;
      drawnImages.push(image);
    },
    setLineDash(): void {},
    createLinearGradient() {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'L()',
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient() {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    styles,
    geometryLog,
    drawnImages,
    counts,
    getSaveDepth: () => saveDepth,
    reset: () => {
      styles.length = 0;
      geometryLog.length = 0;
      drawnImages.length = 0;
      counts.stroke = 0;
      counts.fill = 0;
      counts.fillRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
    },
  };
}

interface FakeCanvasElement {
  width: number;
  height: number;
  readonly ctxHandle: RecordingCtxHandle;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly createdCanvases: FakeCanvasElement[];
  readonly findStaticDungeonCanvas: (vpW?: number, vpH?: number) => FakeCanvasElement | undefined;
  readonly findVignetteCanvas: (vpW?: number, vpH?: number) => FakeCanvasElement | undefined;
}

function installSpyDom(): InstalledSpyDom {
  const createdCanvases: FakeCanvasElement[] = [];

  const fakeDocument = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const ctxHandle = createRecordingCtx();
        const canvas: FakeCanvasElement = {
          width: 0,
          height: 0,
          ctxHandle,
          getContext(kind: string) {
            return kind === '2d' ? ctxHandle.ctx : null;
          },
        };
        createdCanvases.push(canvas);
        return canvas;
      }
      return {};
    },
  };

  vi.stubGlobal('document', fakeDocument);

  return {
    createdCanvases,
    findStaticDungeonCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.width > vpW && c.height > vpH),
    findVignetteCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.width === vpW && c.height === vpH),
  };
}

function buildSameDimensionDungeonView(floor: FloorNumber): DungeonRenderView {
  const width = 10;
  const height = 8;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isWall =
        x === 0 || y === 0 || x === width - 1 || y === height - 1 || (x === 4 && y === 3);
      const fog: FogState = x === 0 ? 'hidden' : y === height - 1 ? 'explored' : 'visible';
      cells.push({
        x,
        y,
        walkable: !isWall,
        fog,
        marker: x === 2 && y === 2 ? 'relic' : x === 7 && y === 5 ? 'exit' : 'none',
        hasLantern: (x === 4 && y === 3) || (x === 2 && y === 1),
      });
    }
  }
  return {
    floor,
    width,
    height,
    playerX: 5,
    playerY: 4,
    cells,
  };
}

function toDungeonRenderView(dv: UiViewModel['dungeon']): DungeonRenderView {
  return {
    floor: dv.floor,
    width: dv.width,
    height: dv.height,
    playerX: dv.playerX,
    playerY: dv.playerY,
    cells: dv.cells.map((cell) => ({
      x: cell.x,
      y: cell.y,
      walkable: cell.walkable,
      fog: cell.fog,
      marker: cell.marker === 'encounter' || cell.marker === 'boss' ? 'none' : cell.marker,
      hasLantern: cell.hasLantern,
    })),
  };
}

afterEach(() => {
  disposeTileCaches();
  vi.unstubAllGlobals();
});

// =============================================================================
// Guard 1: R21 Multi-Floor Encounter Reachability & Deterministic Replay Parity
// Fixed in: 9c5881e / merge cb63843
// =============================================================================

describe('Closed-Bug Guard #1: R21 multi-floor encounter reachability & deterministic replay parity (9c5881e / cb63843)', () => {
  const TARGET_FLOORS: readonly FloorNumber[] = [2, 3, 4, 5];

  interface ShadowedLeadProof {
    readonly leadSpeciesId: string;
    readonly entryIndex: number;
    readonly bucketIndex: number;
    readonly shadowingEntryIndex: number;
    readonly shadowingEncounterId: string;
    readonly weight: number;
    readonly bucketTotalWeight: number;
  }

  interface TargetSpec {
    readonly targetFloor: FloorNumber;
    readonly encounterId: string;
    readonly tier: FloorEncounterEntry['tier'];
    readonly authoredSlots: readonly FloorEncounterEnemySlot[];
    readonly pairKey: string;
    readonly shadowedLeads: ReadonlyMap<string, ShadowedLeadProof>;
  }

  interface ReachedSample {
    readonly seed: number;
    readonly floor: FloorNumber;
    readonly encounterNodeId: string;
    readonly overworldLeadSpeciesId: string;
    readonly shadowProof: ShadowedLeadProof;
    readonly preExploreState: RunState;
    readonly battleState: RunState;
  }

  function discoverProvablyShadowedTargets(): readonly TargetSpec[] {
    const selected: TargetSpec[] = [];
    const usedEncounterIds = new Set<string>();

    for (const floor of TARGET_FLOORS) {
      // Group active entries in exact CONTENT_PACK.encounters order per (tier, leadSpeciesId) bucket
      const buckets = new Map<
        string,
        Array<{ readonly entryIndex: number; readonly entry: FloorEncounterEntry }>
      >();
      CONTENT_PACK.encounters.forEach((entry, entryIndex) => {
        if (
          entry.tier !== 'common' ||
          entry.floorMin > floor ||
          floor > entry.floorMax ||
          entry.weight <= 0 ||
          entry.encounterId === undefined ||
          entry.enemySlots === undefined ||
          entry.enemySlots.length < 2
        ) {
          return;
        }
        const leadSpeciesId = entry.speciesId.trim();
        const key = `${entry.tier}:${leadSpeciesId}`;
        let list = buckets.get(key);
        if (list === undefined) {
          list = [];
          buckets.set(key, list);
        }
        list.push({ entryIndex, entry });
      });

      // Collect ONLY entries at bucketIndex >= 1 with an earlier (otherIndex < entryIndex) shadowing rival
      const candidates = new Map<
        string,
        {
          readonly encounterId: string;
          readonly tier: FloorEncounterEntry['tier'];
          readonly authoredSlots: readonly FloorEncounterEnemySlot[];
          readonly pairKey: string;
          readonly shadowedLeads: Map<string, ShadowedLeadProof>;
        }
      >();

      for (const list of buckets.values()) {
        if (list.length < 2) continue;
        const first = list[0]!;
        const firstPairKey = unorderedPairKey(first.entry.enemySlots!.map((s) => s.speciesId));
        const bucketTotalWeight = list.reduce((sum, item) => sum + item.entry.weight, 0);

        for (let bucketIndex = 1; bucketIndex < list.length; bucketIndex += 1) {
          const item = list[bucketIndex]!;
          const entry = item.entry;
          const encounterId = entry.encounterId!;
          const pairKey = unorderedPairKey(entry.enemySlots!.map((s) => s.speciesId));
          const duplicatesEarlierInBucket = list
            .slice(0, bucketIndex)
            .some(
              (prev) =>
                prev.entry.encounterId === encounterId ||
                unorderedPairKey(prev.entry.enemySlots!.map((s) => s.speciesId)) === pairKey,
            );
          if (
            item.entryIndex <= first.entryIndex ||
            encounterId === first.entry.encounterId ||
            pairKey === firstPairKey ||
            duplicatesEarlierInBucket
          ) {
            continue;
          }
          const leadSpeciesId = entry.speciesId.trim();
          const proof: ShadowedLeadProof = {
            leadSpeciesId,
            entryIndex: item.entryIndex,
            bucketIndex,
            shadowingEntryIndex: first.entryIndex,
            shadowingEncounterId: first.entry.encounterId!,
            weight: entry.weight,
            bucketTotalWeight,
          };
          let cand = candidates.get(encounterId);
          if (cand === undefined) {
            cand = {
              encounterId,
              tier: entry.tier,
              authoredSlots: entry.enemySlots!,
              pairKey,
              shadowedLeads: new Map<string, ShadowedLeadProof>(),
            };
            candidates.set(encounterId, cand);
          }
          if (!cand.shadowedLeads.has(leadSpeciesId)) {
            cand.shadowedLeads.set(leadSpeciesId, proof);
          }
        }
      }

      // Pick one distinct provably-shadowed target for this floor (highest reachability score, deterministic tiebreak)
      const ranked = [...candidates.values()]
        .filter((c) => !usedEncounterIds.has(c.encounterId))
        .sort((a, b) => {
          const scoreA = [...a.shadowedLeads.values()].reduce(
            (acc, p) => acc + p.weight / p.bucketTotalWeight,
            0,
          );
          const scoreB = [...b.shadowedLeads.values()].reduce(
            (acc, p) => acc + p.weight / p.bucketTotalWeight,
            0,
          );
          if (Math.abs(scoreB - scoreA) > 1e-9) return scoreB - scoreA;
          if (b.shadowedLeads.size !== a.shadowedLeads.size) {
            return b.shadowedLeads.size - a.shadowedLeads.size;
          }
          return a.encounterId.localeCompare(b.encounterId);
        });

      expect(
        ranked.length,
        `Floor ${floor} must contain at least one provably-shadowed (bucketIndex >= 1) common encounter`,
      ).toBeGreaterThan(0);

      const chosen = ranked[0]!;
      usedEncounterIds.add(chosen.encounterId);
      for (const proof of chosen.shadowedLeads.values()) {
        expect(proof.bucketIndex, `${chosen.encounterId} must be index >= 1 in bucket`).toBeGreaterThanOrEqual(1);
        expect(
          proof.shadowingEntryIndex,
          `${chosen.encounterId} must be shadowed by an earlier CONTENT_PACK.encounters entry`,
        ).toBeLessThan(proof.entryIndex);
      }

      selected.push({
        targetFloor: floor,
        encounterId: chosen.encounterId,
        tier: chosen.tier,
        authoredSlots: chosen.authoredSlots,
        pairKey: chosen.pairKey,
        shadowedLeads: chosen.shadowedLeads,
      });
    }

    return selected;
  }

  it(
    'dynamically discovers provably-shadowed (index >= 1) Floors 2-5 encounters and verifies live reachability, competing-bucket diversity, exact replay parity, and rngState invariance',
    { timeout: 15_000 },
    () => {
    const specs = discoverProvablyShadowedTargets();
    expect(specs.length).toBe(TARGET_FLOORS.length);
    const specsByFloor = new Map<FloorNumber, TargetSpec>(
      specs.map((spec) => [spec.targetFloor, spec]),
    );
    const reached = new Map<string, ReachedSample>();
    const observedPairsByBucket = new Map<string, Set<string>>();

    // Generous seed ceiling with early exit once all 4 floors' shadowed targets are reached AND >= 2 collision buckets show diversity
    const maxSeeds = 400;
    const baseSeed = 31001;

    for (let i = 0; i < maxSeeds; i += 1) {
      const seed = baseSeed + i;
      let floorState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });

      for (const floor of ALL_FLOORS) {
        const spec = specsByFloor.get(floor);
        if (spec !== undefined) {
          for (const enc of floorState.dungeon.encounters) {
            if (enc.resolved || enc.tier !== spec.tier) continue;
            const shadowProof = spec.shadowedLeads.get(enc.speciesId);
            if (shadowProof === undefined) continue;

            const battleState = stepIntoEncounter(floorState, enc);
            const enemies = battleState.battle?.enemies ?? [];
            const pairKey = unorderedPairKey(enemies.map((e) => e.speciesId));
            const bucketKey = `F${floor}:${enc.tier}:${enc.speciesId}`;
            let seenPairs = observedPairsByBucket.get(bucketKey);
            if (seenPairs === undefined) {
              seenPairs = new Set<string>();
              observedPairsByBucket.set(bucketKey, seenPairs);
            }
            seenPairs.add(pairKey);

            if (!reached.has(spec.encounterId) && pairKey === spec.pairKey) {
              reached.set(spec.encounterId, {
                seed,
                floor,
                encounterNodeId: enc.id,
                overworldLeadSpeciesId: enc.speciesId,
                shadowProof,
                preExploreState: floorState,
                battleState,
              });
            }
          }
        }

        if (floor < 5) {
          floorState = descendOneFloor(floorState);
        }
      }

      const diverseBuckets = [...observedPairsByBucket.values()].filter((set) => set.size >= 2).length;
      if (reached.size === specs.length && diverseBuckets >= 2) {
        break;
      }
    }

    // 1. Every dynamically-discovered provably-shadowed (bucketIndex >= 1) target MUST spawn live on its floor
    for (const spec of specs) {
      const sample = reached.get(spec.encounterId);
      expect(
        sample,
        `Provably-shadowed encounter ${spec.encounterId} on Floor ${spec.targetFloor} must be reached live`,
      ).toBeDefined();
      expect(sample!.shadowProof.bucketIndex).toBeGreaterThanOrEqual(1);
      expect(sample!.shadowProof.shadowingEntryIndex).toBeLessThan(sample!.shadowProof.entryIndex);

      const enemies = sample!.battleState.battle?.enemies ?? [];
      const expectedAligned = alignExpectedSlotsToLead(
        spec.authoredSlots,
        sample!.overworldLeadSpeciesId,
      );

      expect(enemies.length, `${spec.encounterId} enemy slot count`).toBe(expectedAligned.length);
      for (let idx = 0; idx < expectedAligned.length; idx += 1) {
        expect(enemies[idx]?.speciesId, `${spec.encounterId} slot[${idx}] speciesId`).toBe(
          expectedAligned[idx]!.speciesId,
        );
        expect(enemies[idx]?.row, `${spec.encounterId} slot[${idx}] row`).toBe(
          expectedAligned[idx]!.row,
        );
        expect(enemies[idx]?.powerScaleBp, `${spec.encounterId} slot[${idx}] powerScaleBp`).toBe(
          expectedAligned[idx]!.levelScaleBp,
        );
      }

      // 2. Fresh replay of the exact (seed, floor, encounterNodeId) MUST match stateHash bit-for-bit
      let replayFloorState = createRun(sample!.seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      for (let f = 1; f < sample!.floor; f += 1) {
        replayFloorState = descendOneFloor(replayFloorState);
      }
      const replayEnc = replayFloorState.dungeon.encounters.find(
        (e) => e.id === sample!.encounterNodeId,
      );
      expect(replayEnc, `${spec.encounterId} replay encounter node must exist`).toBeDefined();
      const replayBattle = stepIntoEncounter(replayFloorState, replayEnc!);

      expect(stateHash(replayBattle), `${spec.encounterId} replay stateHash parity`).toBe(
        stateHash(sample!.battleState),
      );
      expect(
        replayBattle.battle!.enemies.map(
          (e) => `${e.speciesId}:${e.row}:${e.powerScaleBp}:${e.maxHp}:${e.shield}`,
        ),
      ).toEqual(
        sample!.battleState.battle!.enemies.map(
          (e) => `${e.speciesId}:${e.row}:${e.powerScaleBp}:${e.maxHp}:${e.shield}`,
        ),
      );
    }

    // 3. Multi-entry collision buckets must NOT collapse to a single entry
    const bucketsWithMultipleCompositions = [...observedPairsByBucket.entries()].filter(
      ([, pairs]) => pairs.size >= 2,
    );
    expect(
      bucketsWithMultipleCompositions.length,
      'Colliding (floor, tier, speciesId) buckets must spawn >= 2 distinct encounter pairs',
    ).toBeGreaterThanOrEqual(2);

    // 4. Save/reload round-trip + wait-step rngState mutation invariance on ALL reached provably-shadowed (index >= 1) targets
    for (const spec of specs) {
      const sampleToVerify = reached.get(spec.encounterId)!;
      expect(sampleToVerify.shadowProof.bucketIndex).toBeGreaterThanOrEqual(1);
      expect(sampleToVerify.shadowProof.shadowingEntryIndex).toBeLessThan(
        sampleToVerify.shadowProof.entryIndex,
      );

      const storage = new MemoryStorage();
      expect(saveRunState(sampleToVerify.preExploreState, storage).ok).toBe(true);
      const reloaded = loadRunSave(storage);
      expect(reloaded.status).toBe('ok');
      if (reloaded.status === 'ok') {
        const reloadedNode = reloaded.data.state.dungeon.encounters.find(
          (e) => e.id === sampleToVerify.encounterNodeId,
        )!;
        const reloadedBattle = stepIntoEncounter(reloaded.data.state, reloadedNode);
        expect(
          stateHash(reloadedBattle),
          `${spec.encounterId} save/reload stateHash parity`,
        ).toBe(stateHash(sampleToVerify.battleState));
      }

      // Advancing ticks/rngState via waits at floor entry MUST genuinely mutate rngState while keeping resolved lineup bit-identical
      let delayedState: RunState = sampleToVerify.preExploreState;
      for (let w = 0; w < 4; w += 1) {
        const waited = step(delayedState, { type: 'wait' }, CONTENT_PACK);
        const stillUnresolved =
          waited.phase === 'explore' &&
          waited.dungeon.encounters.some(
            (e) => e.id === sampleToVerify.encounterNodeId && !e.resolved,
          );
        if (!stillUnresolved) {
          break;
        }
        delayedState = waited;
      }
      expect(
        delayedState.tick,
        `${spec.encounterId} delayed wait must advance tick`,
      ).toBeGreaterThan(sampleToVerify.preExploreState.tick);
      expect(
        delayedState.rngState,
        `${spec.encounterId} delayed wait must allocate new rngState`,
      ).not.toBe(sampleToVerify.preExploreState.rngState);
      expect(
        delayedState.rngState,
        `${spec.encounterId} delayed wait must mutate rngState lanes before enterBattle`,
      ).not.toEqual(sampleToVerify.preExploreState.rngState);

      const delayedNode = delayedState.dungeon.encounters.find(
        (e) => e.id === sampleToVerify.encounterNodeId && !e.resolved,
      );
      expect(delayedNode).toBeDefined();
      const delayedBattle = stepIntoEncounter(delayedState, delayedNode!);
      expect(
        delayedBattle.battle!.enemies.map(
          (e) => `${e.speciesId}:${e.row}:${e.powerScaleBp}:${e.maxHp}:${e.shield}`,
        ),
        `${spec.encounterId} wait-step rngState invariance`,
      ).toEqual(
        sampleToVerify.battleState.battle!.enemies.map(
          (e) => `${e.speciesId}:${e.row}:${e.powerScaleBp}:${e.maxHp}:${e.shield}`,
        ),
      );
    }
  });
});

// =============================================================================
// Guard 2: Five-Floor Distinct Palettes & StaticDungeonCache Floor Invalidation
// Fixed in: f7705e3 / c7e8949 / merge 31d59f3
// =============================================================================

describe('Closed-Bug Guard #2: Five-floor distinct palettes & StaticDungeonCache zero-bleed invalidation (f7705e3, c7e8949 / 31d59f3)', () => {
  it('produces 5 distinct palettes, minimap palettes, and rendered tile paints/motifs across Floors 1..5', () => {
    const themeIds = new Set<string>();
    const motifs = new Set<string>();
    const abyssColors = new Set<string>();
    const floorBases = new Set<string>();
    const wallCaps = new Set<string>();
    const minimapSigs = new Set<string>();
    const renderedFloorStyleSigs = new Set<string>();
    const renderedFloorGeomSigs = new Set<string>();

    for (const floor of ALL_FLOORS) {
      const theme = getFloorTheme(floor);
      const mini = getFloorMinimapPalette(floor);

      themeIds.add(theme.id);
      motifs.add(theme.motif);
      abyssColors.add(theme.palette.abyssBg);
      floorBases.add(theme.palette.floorBase);
      wallCaps.add(theme.palette.wallCap);
      minimapSigs.add(JSON.stringify(mini));

      const rec = createRecordingCtx();
      for (let gy = 0; gy < 3; gy += 1) {
        for (let gx = 0; gx < 3; gx += 1) {
          drawDungeonTile(
            rec.ctx,
            {
              floor,
              gridX: gx,
              gridY: gy,
              walkable: true,
              fog: 'visible',
              marker: 'none',
              hasLantern: false,
            },
            gx * 48,
            gy * 48,
            48,
            0,
          );
        }
      }
      expect(rec.getSaveDepth(), `Floor ${floor} tile draw must balance save/restore`).toBe(0);
      expect(rec.styles).toContain(theme.palette.floorBase);
      renderedFloorStyleSigs.add([...new Set(rec.styles)].sort().join('|'));
      renderedFloorGeomSigs.add(rec.geometryLog.join(';'));
    }

    expect(themeIds.size).toBe(5);
    expect(motifs.size).toBe(5);
    expect(abyssColors.size).toBe(5);
    expect(floorBases.size).toBe(5);
    expect(wallCaps.size).toBe(5);
    expect(minimapSigs.size).toBe(5);
    expect(renderedFloorStyleSigs.size).toBe(5);
    expect(renderedFloorGeomSigs.size).toBe(5);
  });

  it('invalidates StaticDungeonCache & vignette cleanly across same-dimension floor 1 -> 2 -> 3 -> 4 -> 5 -> 1 transitions with zero cross-floor pixel bleed', () => {
    const spyDom = installSpyDom();
    const mainSpy = createRecordingCtx();

    // Every floor uses the EXACT same dimensions, camera origin, and cells — only `floor` changes!
    const transitionSequence: readonly FloorNumber[] = [1, 2, 3, 4, 5, 1];
    let staticCanvas: FakeCanvasElement | undefined;
    let vignetteCanvas: FakeCanvasElement | undefined;
    let lastFloorView: DungeonRenderView | undefined;
    let lastFullRebuildStrokeCount = 0;

    for (let stepIdx = 0; stepIdx < transitionSequence.length; stepIdx += 1) {
      const floor = transitionSequence[stepIdx]!;
      const view = buildSameDimensionDungeonView(floor);
      lastFloorView = view;
      const palette = FLOOR_THEMES[floor].palette;
      const { r, g, b } = hexToRgb(palette.abyssBg);
      const expectedRgb = `${r}, ${g}, ${b}`;

      staticCanvas?.ctxHandle.reset();
      vignetteCanvas?.ctxHandle.reset();
      mainSpy.reset();

      drawDungeonViewport(mainSpy.ctx, view, VIEWPORT.width, VIEWPORT.height, stepIdx * 0.25);

      staticCanvas = spyDom.findStaticDungeonCanvas();
      vignetteCanvas = spyDom.findVignetteCanvas();
      expect(staticCanvas, `Step ${stepIdx} (${floor}F): static offscreen canvas must exist`).toBeDefined();
      expect(vignetteCanvas, `Step ${stepIdx} (${floor}F): vignette offscreen canvas must exist`).toBeDefined();

      expect(mainSpy.getSaveDepth()).toBe(0);
      expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);
      expect(vignetteCanvas!.ctxHandle.getSaveDepth()).toBe(0);

      // Must force a FULL offscreen repaint (NOT incremental dirty-tile clearRect patch and NOT stale cache hit!)
      expect(staticCanvas!.ctxHandle.counts.clearRect, `${floor}F full rebuild must not use incremental clearRect`).toBe(0);
      expect(staticCanvas!.ctxHandle.counts.stroke, `${floor}F full rebuild must redraw tiles`).toBeGreaterThan(100);
      lastFullRebuildStrokeCount = staticCanvas!.ctxHandle.counts.stroke;
      expect(
        vignetteCanvas!.ctxHandle.counts.clearRect,
        `${floor}F vignette rebuild must clear canvas once`,
      ).toBe(1);
      expect(mainSpy.counts.drawImage, `${floor}F main canvas must blit rebuilt offscreen buffers`).toBeGreaterThanOrEqual(2);
      expect(mainSpy.drawnImages, `${floor}F must blit static canvas`).toContain(staticCanvas);
      expect(mainSpy.drawnImages, `${floor}F must blit vignette canvas`).toContain(vignetteCanvas);

      const staticStyles = staticCanvas!.ctxHandle.styles;
      expect(staticStyles, `${floor}F abyssBg missing`).toContain(palette.abyssBg);
      expect(staticStyles, `${floor}F floorBase missing`).toContain(palette.floorBase);
      expect(staticStyles, `${floor}F wallCap missing`).toContain(palette.wallCap);

      // Vignette must update to this floor's abyssBg RGB
      const vignetteStyles = vignetteCanvas!.ctxHandle.styles;
      expect(
        vignetteStyles.some((s) => s.includes(expectedRgb)),
        `${floor}F vignette must use abyss RGB (${expectedRgb})`,
      ).toBe(true);

      // Zero cross-floor palette/gradient bleed from ANY other floor
      for (const otherFloor of ALL_FLOORS) {
        if (otherFloor === floor) continue;
        const other = FLOOR_THEMES[otherFloor].palette;
        const otherRgb = hexToRgb(other.abyssBg);
        const forbiddenRgb = `rgba(${otherRgb.r}, ${otherRgb.g}, ${otherRgb.b}`;

        expect(
          staticStyles.includes(other.abyssBg),
          `${otherFloor}F abyssBg (${other.abyssBg}) leaked into ${floor}F static cache`,
        ).toBe(false);
        expect(
          staticStyles.includes(other.floorBase),
          `${otherFloor}F floorBase (${other.floorBase}) leaked into ${floor}F static cache`,
        ).toBe(false);
        expect(
          staticStyles.includes(other.wallFace),
          `${otherFloor}F wallFace (${other.wallFace}) leaked into ${floor}F static cache`,
        ).toBe(false);
        expect(
          staticStyles.includes(other.wallCap),
          `${otherFloor}F wallCap (${other.wallCap}) leaked into ${floor}F static cache`,
        ).toBe(false);
        expect(
          staticStyles.some((s) => s.includes(forbiddenRgb)),
          `${otherFloor}F gradient stop (${forbiddenRgb}) leaked into ${floor}F static cache`,
        ).toBe(false);
        expect(
          vignetteStyles.some((s) => s.includes(`${otherRgb.r}, ${otherRgb.g}, ${otherRgb.b}`)),
          `${otherFloor}F vignette RGB leaked into ${floor}F vignette`,
        ).toBe(false);
      }

      // Immediately following steady frame on the same floor must hit cache with 0 offscreen redraws AND blit cached canvases
      staticCanvas!.ctxHandle.reset();
      vignetteCanvas!.ctxHandle.reset();
      mainSpy.reset();
      drawDungeonViewport(mainSpy.ctx, view, VIEWPORT.width, VIEWPORT.height, stepIdx * 0.25 + 0.1);
      expect(staticCanvas!.ctxHandle.counts.stroke, `${floor}F steady frame must reuse cache`).toBe(0);
      expect(staticCanvas!.ctxHandle.counts.fillRect, `${floor}F steady frame must reuse cache`).toBe(0);
      expect(staticCanvas!.ctxHandle.counts.clearRect, `${floor}F steady frame must reuse cache`).toBe(0);
      expect(vignetteCanvas!.ctxHandle.counts.fillRect, `${floor}F steady vignette must reuse cache`).toBe(0);
      expect(vignetteCanvas!.ctxHandle.counts.clearRect, `${floor}F steady vignette must reuse cache`).toBe(0);
      expect(mainSpy.drawnImages, `${floor}F steady frame must blit cached static canvas`).toContain(staticCanvas);
      expect(mainSpy.drawnImages, `${floor}F steady frame must blit cached vignette canvas`).toContain(vignetteCanvas);
    }

    // Control check: mutating a single cell's fog on the SAME floor MUST run tryIncrementalStaticPatch and increment clearRect > 0
    const mutatedSameFloorView: DungeonRenderView = {
      ...lastFloorView!,
      cells: lastFloorView!.cells.map((cell) =>
        cell.x === 3 && cell.y === 4 ? { ...cell, fog: 'explored' } : cell,
      ),
    };
    staticCanvas!.ctxHandle.reset();
    vignetteCanvas!.ctxHandle.reset();
    mainSpy.reset();
    drawDungeonViewport(mainSpy.ctx, mutatedSameFloorView, VIEWPORT.width, VIEWPORT.height, 2.0);
    expect(
      staticCanvas!.ctxHandle.counts.clearRect,
      'Same-floor single-tile fog change must execute tryIncrementalStaticPatch (clearRect > 0)',
    ).toBeGreaterThan(0);
    expect(staticCanvas!.ctxHandle.counts.stroke).toBeGreaterThan(0);
    expect(staticCanvas!.ctxHandle.counts.stroke).toBeLessThan(lastFullRebuildStrokeCount);
    expect(
      vignetteCanvas!.ctxHandle.counts.clearRect,
      'Same-floor incremental patch must keep cached vignette',
    ).toBe(0);
    expect(mainSpy.drawnImages).toContain(staticCanvas);
    expect(mainSpy.drawnImages).toContain(vignetteCanvas);
  });

  it('wires live 5-floor createRun + descendOneFloor progression through a single liveAdapter source -> drawDungeonViewport with distinct per-floor palettes and zero bleed', () => {
    const spyDom = installSpyDom();
    const mainSpy = createRecordingCtx();

    let run = createRun(20261128, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    // Reuse ONE single createLiveViewModelSource across Floors 1 -> 5 to also guard liveAdapter cachedDungeonView invalidation
    const liveSource = createLiveViewModelSource(() => run, { content: CONTENT_PACK });

    for (const floor of ALL_FLOORS) {
      expect(run.floor).toBe(floor);
      const snapshot = liveSource.getSnapshot();
      expect(snapshot.dungeon.floor).toBe(floor);
      const liveView = toDungeonRenderView(snapshot.dungeon);
      expect(liveView.floor).toBe(floor);

      const prevStatic = spyDom.findStaticDungeonCanvas();
      const prevVignette = spyDom.findVignetteCanvas();
      prevStatic?.ctxHandle.reset();
      prevVignette?.ctxHandle.reset();
      mainSpy.reset();
      drawDungeonViewport(mainSpy.ctx, liveView, VIEWPORT.width, VIEWPORT.height, floor * 0.3);

      const staticCanvas = spyDom.findStaticDungeonCanvas()!;
      const vignetteCanvas = spyDom.findVignetteCanvas()!;
      expect(staticCanvas).toBeDefined();
      expect(vignetteCanvas).toBeDefined();
      expect(mainSpy.getSaveDepth()).toBe(0);
      expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
      expect(vignetteCanvas.ctxHandle.getSaveDepth()).toBe(0);
      expect(staticCanvas.ctxHandle.counts.clearRect).toBe(0);
      expect(staticCanvas.ctxHandle.counts.stroke, `Live ${floor}F must perform full static redraw`).toBeGreaterThan(50);
      expect(
        vignetteCanvas.ctxHandle.counts.clearRect,
        `Live ${floor}F vignette rebuild must clear canvas once`,
      ).toBe(1);
      expect(mainSpy.drawnImages).toContain(staticCanvas);
      expect(mainSpy.drawnImages).toContain(vignetteCanvas);

      const p = FLOOR_THEMES[floor].palette;
      const { r, g, b } = hexToRgb(p.abyssBg);
      const expectedRgb = `${r}, ${g}, ${b}`;
      const staticStyles = staticCanvas.ctxHandle.styles;
      const vignetteStyles = vignetteCanvas.ctxHandle.styles;

      expect(staticStyles).toContain(p.abyssBg);
      expect(staticStyles).toContain(p.floorBase);
      expect(staticStyles).toContain(p.wallCap);
      expect(
        vignetteStyles.some((s) => s.includes(expectedRgb)),
        `Live ${floor}F vignette must use abyss RGB (${expectedRgb})`,
      ).toBe(true);

      for (const otherFloor of ALL_FLOORS) {
        if (otherFloor === floor) continue;
        const other = FLOOR_THEMES[otherFloor].palette;
        const otherRgb = hexToRgb(other.abyssBg);
        const forbiddenRgb = `rgba(${otherRgb.r}, ${otherRgb.g}, ${otherRgb.b}`;

        expect(
          staticStyles.includes(other.abyssBg),
          `Live descent: ${otherFloor}F abyssBg leaked into ${floor}F`,
        ).toBe(false);
        expect(
          staticStyles.includes(other.floorBase),
          `Live descent: ${otherFloor}F floorBase leaked into ${floor}F`,
        ).toBe(false);
        expect(
          staticStyles.includes(other.wallFace),
          `Live descent: ${otherFloor}F wallFace leaked into ${floor}F`,
        ).toBe(false);
        expect(
          staticStyles.includes(other.wallCap),
          `Live descent: ${otherFloor}F wallCap leaked into ${floor}F`,
        ).toBe(false);
        expect(
          staticStyles.some((s) => s.includes(forbiddenRgb)),
          `Live descent: ${otherFloor}F gradient stop (${forbiddenRgb}) leaked into ${floor}F`,
        ).toBe(false);
        expect(
          vignetteStyles.some((s) => s.includes(`${otherRgb.r}, ${otherRgb.g}, ${otherRgb.b}`)),
          `Live descent: ${otherFloor}F vignette RGB leaked into ${floor}F vignette`,
        ).toBe(false);
      }

      if (floor < 5) {
        run = descendOneFloor(run);
      }
    }
  });
});

// =============================================================================
// Guard 3: Base Camp F5 Reload Preservation, Seed Advancement & Anti-Smuggling
// Fixed in: 4631eb1, ad9759d / merge 8d7ad3c
// =============================================================================

describe('Closed-Bug Guard #3: Base Camp F5 reload preservation, embark seed advancement & locked species anti-smuggling (4631eb1, ad9759d / 8d7ad3c)', () => {
  function buildBoundCodex(speciesIds: readonly string[]): CodexSnapshot {
    const entries: Record<string, CodexEntry> = {};
    for (const id of speciesIds) {
      entries[id] = {
        speciesId: id,
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: [],
      };
    }
    const pactedSpeciesCount = Object.keys(entries).length;
    const totalSpeciesCount = CONTENT_PACK.species.length;
    const globalBonusBp = Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount));
    return {
      entries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    };
  }

  it('preserves meta + lastRunSummary + selected Hub loadout across F5 reload, advances embark seed deterministically, and refuses locked/wild/boss species from entering Run 2', () => {
    const storage = new MemoryStorage();
    const unlockRules = resolvePackUnlockRules(CONTENT_PACK);
    const defaultStarterIds = resolveDefaultStarterSpeciesIds(CONTENT_PACK);

    // Dynamically pick one clan_bound_count starter rule and the earliest codex_bound_count starting_relic rule
    const clanStarterRule = unlockRules.find(
      (r) => r.reward.kind === 'starter_species' && r.condition.kind === 'clan_bound_count',
    );
    const startingRelicRules = unlockRules
      .filter(
        (r) => r.reward.kind === 'starting_relic' && r.condition.kind === 'codex_bound_count',
      )
      .sort((a, b) => {
        const ca = a.condition.kind === 'codex_bound_count' ? a.condition.count : Number.MAX_SAFE_INTEGER;
        const cb = b.condition.kind === 'codex_bound_count' ? b.condition.count : Number.MAX_SAFE_INTEGER;
        return ca - cb;
      });
    expect(clanStarterRule).toBeDefined();
    expect(startingRelicRules.length).toBeGreaterThanOrEqual(2);

    const unlockedStarterId =
      clanStarterRule!.reward.kind === 'starter_species' ? clanStarterRule!.reward.speciesId : '';
    const targetClan =
      clanStarterRule!.condition.kind === 'clan_bound_count' ? clanStarterRule!.condition.clan : 'corrode';
    const targetClanNeed =
      clanStarterRule!.condition.kind === 'clan_bound_count' ? clanStarterRule!.condition.count : 3;

    const firstRelicRule = startingRelicRules[0]!;
    const lockedRelicRule = startingRelicRules[startingRelicRules.length - 1]!;
    const unlockedRelicId =
      firstRelicRule.reward.kind === 'starting_relic' ? firstRelicRule.reward.relicId : '';
    const lockedRelicId =
      lockedRelicRule.reward.kind === 'starting_relic' ? lockedRelicRule.reward.relicId : '';
    const relicCodexNeed =
      firstRelicRule.condition.kind === 'codex_bound_count' ? firstRelicRule.condition.count : 6;
    const lockedRelicNeed =
      lockedRelicRule.condition.kind === 'codex_bound_count' ? lockedRelicRule.condition.count : 16;

    // Assemble minimal bound species list to unlock target clan starter + first starting relic (leaving higher rules locked)
    const boundSet = new Set<string>(defaultStarterIds);
    const sameClanSpecies = CONTENT_PACK.species
      .filter((sp) => sp.clan === targetClan)
      .map((sp) => sp.id);
    let clanBound = [...boundSet].filter(
      (id) => CONTENT_PACK.species.find((sp) => sp.id === id)?.clan === targetClan,
    ).length;
    for (const id of sameClanSpecies) {
      if (clanBound >= targetClanNeed) break;
      if (!boundSet.has(id)) {
        boundSet.add(id);
        clanBound += 1;
      }
    }
    // Fill up to relicCodexNeed using non-clan-completing species so clan_complete starters stay locked
    for (const sp of CONTENT_PACK.species) {
      if (boundSet.size >= relicCodexNeed) break;
      if (sp.clan !== targetClan && !boundSet.has(sp.id)) {
        const clanCountNow = [...boundSet].filter(
          (id) => CONTENT_PACK.species.find((s) => s.id === id)?.clan === sp.clan,
        ).length;
        // Keep other clans below 2 so we don't accidentally unlock every clan starter
        if (clanCountNow < 2) {
          boundSet.add(sp.id);
        }
      }
    }
    expect(boundSet.size).toBeGreaterThanOrEqual(relicCodexNeed);
    expect(boundSet.size).toBeLessThan(lockedRelicNeed);

    // 1. Settle Run 1 (gameover on Floor 2) into persistent storage -> clears run.v1, keeps meta.v1 + lastRunSummary
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const run1Base = createRun(20261128, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const run1Codex = buildBoundCodex([...boundSet]);
    expect(saveRunState(run1Base, storage).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    const terminalRun1: RunState = {
      ...run1Base,
      phase: 'gameover',
      floor: 2,
      codex: run1Codex,
      stats: {
        ...run1Base.stats,
        maxFloorReached: 2,
        battlesWon: 3,
        deathCause: 'party_defeated',
        newlyPactedSpeciesIds: [...boundSet].filter((id) => !defaultStarterIds.includes(id)),
      },
    };
    const committed = commitSettledRunToStorage(baseMeta, terminalRun1, CONTENT_PACK, storage);
    expect(committed.metaWrite.ok).toBe(true);
    expect(committed.meta.lastRunSummary).not.toBeNull();
    expect(committed.meta.runsAttempted).toBe(1);
    expect(committed.meta.unlockedStarterIds).toContain(unlockedStarterId);
    expect(committed.meta.unlockedStartingRelicIds).toContain(unlockedRelicId);
    expect(committed.meta.unlockedStartingRelicIds).not.toContain(lockedRelicId);

    // 2. Customize Hub loadout in Base Camp & persist to meta.v1
    const fallbackDefaultStarters = defaultStarterIds
      .filter((id) => id !== unlockedStarterId)
      .slice(0, 2);
    expect(fallbackDefaultStarters.length).toBe(2);
    const chosenStarters = [unlockedStarterId, ...fallbackDefaultStarters];
    expect(new Set(chosenStarters).size).toBe(3);
    const selectionRes = updateHubSelection(
      committed.meta,
      {
        starterIds: chosenStarters,
        startingRelicId: unlockedRelicId,
        difficultyId: 'standard',
      },
      CONTENT_PACK,
    );
    expect(selectionRes.ok).toBe(true);
    if (!selectionRes.ok) return;
    expect(
      saveMetaProgress(selectionRes.meta, storage, undefined, { content: CONTENT_PACK }).ok,
    ).toBe(true);

    // 3. Real ExploreScene cold F5 reload wiring (twice in a row):
    //    stub globalThis.localStorage (restored by vi.unstubAllGlobals in afterEach) and verify
    //    new ExploreScene() keeps run.v1 === null, preserves meta.v1, boots with deriveEmbarkSeed(20261128, 1),
    //    chosenStarters, unlockedRelicId, and sets openBaseCampOnCreate === true.
    interface ExploreSceneBootSnapshot {
      readonly runState: RunState | null;
      readonly metaProgress: MetaProgress | null;
      readonly openBaseCampOnCreate: boolean;
    }

    vi.stubGlobal('window', {
      location: { search: '' },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal('localStorage', storage);
    const expectedF5Seed = deriveEmbarkSeed(20261128, 1);
    expect(expectedF5Seed).not.toBe(20261128);

    const firstF5Scene = new ExploreScene();
    try {
      const booted1 = firstF5Scene as unknown as ExploreSceneBootSnapshot;
      expect(storage.peekRaw(RUN_STORAGE_KEY)).toBeNull();
      expect(loadRunSave(storage)).toEqual({ status: 'empty', reason: 'not_found' });
      expect(booted1.openBaseCampOnCreate).toBe(true);
      expect(booted1.runState).not.toBeNull();
      expect(booted1.runState!.seed).toBe(expectedF5Seed);
      expect(booted1.runState!.seed).not.toBe(20261128);
      expect(booted1.runState!.party.members.map((m) => m.speciesId)).toEqual(chosenStarters);
      expect(booted1.runState!.startingRelicIds).toEqual([unlockedRelicId]);
      expect(booted1.runState!.relics.some((r) => r.id === unlockedRelicId)).toBe(true);
      expect(booted1.metaProgress?.lastRunSummary).toEqual(committed.meta.lastRunSummary);
      expect(booted1.metaProgress?.selectedStarterIds).toEqual(chosenStarters);
      expect(booted1.metaProgress?.selectedStartingRelicId).toBe(unlockedRelicId);
    } finally {
      firstF5Scene.dispose();
    }

    const secondF5Scene = new ExploreScene();
    try {
      const booted2 = secondF5Scene as unknown as ExploreSceneBootSnapshot;
      expect(storage.peekRaw(RUN_STORAGE_KEY)).toBeNull();
      expect(booted2.openBaseCampOnCreate).toBe(true);
      expect(booted2.runState).not.toBeNull();
      expect(booted2.runState!.seed).toBe(expectedF5Seed);
      expect(booted2.runState!.seed).not.toBe(20261128);
      expect(booted2.runState!.party.members.map((m) => m.speciesId)).toEqual(chosenStarters);
      expect(booted2.runState!.startingRelicIds).toEqual([unlockedRelicId]);
      expect(booted2.runState!.relics.some((r) => r.id === unlockedRelicId)).toBe(true);
    } finally {
      secondF5Scene.dispose();
    }

    // Verify cold storage state after BOTH F5 reloads: run.v1 is still empty, meta.v1 holds lastRunSummary + selected Hub loadout
    const metaAfterF5 = loadMetaSave(storage);
    const runAfterF5 = loadRunSave(storage);
    expect(metaAfterF5.status).toBe('ok');
    expect(runAfterF5).toEqual({ status: 'empty', reason: 'not_found' });
    if (metaAfterF5.status !== 'ok') return;

    expect(metaAfterF5.data.lastRunSummary).toEqual(committed.meta.lastRunSummary);
    expect(metaAfterF5.data.selectedStarterIds).toEqual(chosenStarters);
    expect(metaAfterF5.data.selectedStartingRelicId).toBe(unlockedRelicId);
    expect(metaAfterF5.data.runsAttempted).toBe(1);

    const bootPlan = resolveBootPlan(parseBootQuery(''), metaAfterF5, runAfterF5, {
      defaultSeed: 20261128,
      defaultFloors: 5,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      content: CONTENT_PACK,
      storage,
    });
    expect(bootPlan.mode).toBe('fresh');
    expect(bootPlan.metaLoaded).toBe(true);
    expect(bootPlan.persistMeta).toBe(true);
    expect(bootPlan.persistRun).toBe(true);
    expect(bootPlan.notice).toBe('meta_loaded');
    expect(bootPlan.initialCodex?.pactedSpeciesCount).toBe(boundSet.size);
    expect(bootPlan.initialCodex?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);

    // 4. deriveEmbarkSeed advances deterministically for runsAttempted >= 1 (and stays invariant for 0 / wraps cleanly)
    const baseSeed = bootPlan.seed;
    expect(deriveEmbarkSeed(baseSeed, 0)).toBe(baseSeed);
    const seedRun2 = deriveEmbarkSeed(baseSeed, metaAfterF5.data.runsAttempted);
    const seedRun3 = deriveEmbarkSeed(baseSeed, metaAfterF5.data.runsAttempted + 1);
    expect(seedRun2).toBe(deriveEmbarkSeed(baseSeed, 1));
    expect(seedRun2).not.toBe(baseSeed);
    expect(seedRun3).not.toBe(seedRun2);
    expect(deriveEmbarkSeed(0xffffffff, 1)).toBe(1); // uint32 wrap never yields 0
    expect(deriveEmbarkSeed(baseSeed, -5)).toBe(baseSeed);
    expect(deriveEmbarkSeed(baseSeed, Number.NaN)).toBe(baseSeed);
    expect(deriveEmbarkSeed(Number.NaN, 1)).not.toBe(deriveEmbarkSeed(Number.NaN, 0));

    // Embarking Run 2 honors the F5-preserved Hub selections & produces deterministic RunState
    const run2Loadout = buildHubRunLoadout(metaAfterF5.data, CONTENT_PACK, {
      maxFloors: bootPlan.maxFloors,
    });
    expect(run2Loadout.starterParty.map((s) => s.speciesId)).toEqual(chosenStarters);
    expect(run2Loadout.startingRelicIds).toEqual([unlockedRelicId]);
    const run2 = createRun(seedRun2, run2Loadout);
    const run2Replay = createRun(seedRun2, run2Loadout);
    expect(run2.seed).toBe(seedRun2);
    expect(run2.party.members.map((m) => m.speciesId)).toEqual(chosenStarters);
    expect(run2.relics.some((r) => r.id === unlockedRelicId)).toBe(true);
    expect(stateHash(run2)).toBe(stateHash(run2Replay));

    // 5. Locked starter, never-unlockable wild species, and boss species MUST NEVER be smuggled into Run 2
    const evaluated = evaluateMetaProgress(metaAfterF5.data, CONTENT_PACK);
    const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
    const allStarterRuleRewards = new Set(
      unlockRules
        .filter((r) => r.reward.kind === 'starter_species')
        .map((r) => (r.reward.kind === 'starter_species' ? r.reward.speciesId : '')),
    );
    const allBossSpeciesIds = new Set(
      CONTENT_PACK.encounters
        .filter((e) => e.tier === 'boss')
        .map((e) => e.speciesId.trim()),
    );

    const lockedStarterSpecies = unlockRules
      .filter((r) => r.reward.kind === 'starter_species')
      .map((r) => (r.reward.kind === 'starter_species' ? r.reward.speciesId : ''))
      .find((id) => !unlockedStarterSet.has(id));
    const bossSpecies = CONTENT_PACK.encounters
      .filter((e) => e.tier === 'boss')
      .map((e) => e.speciesId.trim())
      .find(
        (id) =>
          !unlockedStarterSet.has(id) &&
          id !== lockedStarterSpecies &&
          !allStarterRuleRewards.has(id),
      );
    const wildOnlySpecies = CONTENT_PACK.species
      .map((sp) => sp.id)
      .find(
        (id) =>
          !allStarterRuleRewards.has(id) &&
          !unlockedStarterSet.has(id) &&
          !allBossSpeciesIds.has(id) &&
          id !== bossSpecies,
      );
    const lockedDifficultyId = unlockRules
      .filter((r) => r.reward.kind === 'difficulty')
      .map((r) => (r.reward.kind === 'difficulty' ? r.reward.difficultyId : ''))
      .find((id) => !evaluated.unlockedDifficultyIds.includes(id));

    expect(lockedStarterSpecies).toBeDefined();
    expect(wildOnlySpecies).toBeDefined();
    expect(bossSpecies).toBeDefined();
    expect(lockedDifficultyId).toBeDefined();
    expect(new Set([lockedStarterSpecies!, wildOnlySpecies!, bossSpecies!]).size).toBe(3);

    // 5a. updateHubSelection refuses every locked/wild/boss species, locked relic, and locked difficulty
    for (const contrabandSpecies of [lockedStarterSpecies!, wildOnlySpecies!, bossSpecies!]) {
      const rejected = updateHubSelection(
        metaAfterF5.data,
        { starterIds: [contrabandSpecies, defaultStarterIds[0]!] },
        CONTENT_PACK,
      );
      expect(rejected, `updateHubSelection must reject ${contrabandSpecies}`).toEqual({
        ok: false,
        reason: 'locked_or_unknown_starter',
      });
    }
    expect(
      updateHubSelection(metaAfterF5.data, { startingRelicId: lockedRelicId }, CONTENT_PACK),
    ).toEqual({ ok: false, reason: 'locked_or_unknown_relic' });
    expect(
      updateHubSelection(metaAfterF5.data, { difficultyId: lockedDifficultyId! }, CONTENT_PACK),
    ).toEqual({ ok: false, reason: 'locked_or_unknown_difficulty' });

    // 5b. Even if tampered directly onto in-memory MetaProgress (bypassing UI/updateHubSelection),
    //     buildHubRunLoadout MUST strip every locked/wild/boss species, locked relic, and locked difficulty!
    const smuggledMeta: MetaProgress = {
      ...metaAfterF5.data,
      selectedStarterIds: [lockedStarterSpecies!, wildOnlySpecies!, bossSpecies!],
      selectedStartingRelicId: lockedRelicId,
      selectedDifficultyId: lockedDifficultyId!,
    };
    const sanitizedLoadout = buildHubRunLoadout(smuggledMeta, CONTENT_PACK, {
      maxFloors: bootPlan.maxFloors,
    });
    const sanitizedStarterIds = sanitizedLoadout.starterParty.map((s) => s.speciesId);
    expect(sanitizedStarterIds).toEqual(defaultStarterIds);
    expect(sanitizedStarterIds).not.toContain(lockedStarterSpecies!);
    expect(sanitizedStarterIds).not.toContain(wildOnlySpecies!);
    expect(sanitizedStarterIds).not.toContain(bossSpecies!);
    expect(sanitizedLoadout.startingRelicIds).toBeUndefined();
    expect(sanitizedLoadout.difficultyId).toBeUndefined();

    // Also test mixed smuggling (2 legitimate defaults + 1 wild/boss contraband) -> entire selection rejected back to safe defaults
    const mixedSmuggleLoadout = buildHubRunLoadout(
      {
        ...metaAfterF5.data,
        selectedStarterIds: [defaultStarterIds[0]!, defaultStarterIds[1]!, bossSpecies!],
      },
      CONTENT_PACK,
    );
    expect(mixedSmuggleLoadout.starterParty.map((s) => s.speciesId)).toEqual(defaultStarterIds);

    // Run 2 instantiated from sanitizedLoadout never contains contraband units/relics/difficulty
    const sanitizedRun2 = createRun(seedRun2, sanitizedLoadout);
    for (const member of sanitizedRun2.party.members) {
      expect(unlockedStarterSet.has(member.speciesId)).toBe(true);
      expect(member.speciesId).not.toBe(lockedStarterSpecies!);
      expect(member.speciesId).not.toBe(wildOnlySpecies!);
      expect(member.speciesId).not.toBe(bossSpecies!);
    }
    expect(sanitizedRun2.startingRelicIds).toBeUndefined();
    expect(sanitizedRun2.relics).toEqual([]);
    expect(sanitizedRun2.difficultyId).toBeUndefined();

    // 5c. Persisting smuggledMeta via saveMetaProgress also strips contraband before writing to storage
    const tamperStorage = new MemoryStorage();
    expect(saveMetaProgress(smuggledMeta, tamperStorage, undefined, { content: CONTENT_PACK }).ok).toBe(true);
    const reloadedSanitizedMeta = loadMetaSave(tamperStorage);
    expect(reloadedSanitizedMeta.status).toBe('ok');
    if (reloadedSanitizedMeta.status === 'ok') {
      expect(reloadedSanitizedMeta.data.selectedStarterIds).toEqual(defaultStarterIds);
      expect(reloadedSanitizedMeta.data.selectedStartingRelicId).toBeNull();
      expect(reloadedSanitizedMeta.data.selectedDifficultyId).toBe('standard');
    }

    // 5d. Direct forged META_STORAGE_KEY payload with recomputed valid computeMetaHash MUST be rejected as tampered_meta_unlocks
    const forgedStorage = new MemoryStorage();
    const forgedHashBody: MetaHashInput = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: metaAfterF5.data.codex,
      unlockedRelicIds: metaAfterF5.data.unlockedRelicIds,
      bestFloor: metaAfterF5.data.bestFloor,
      runsCompleted: metaAfterF5.data.runsCompleted,
      runsAttempted: metaAfterF5.data.runsAttempted,
      unlockedStarterIds: [...metaAfterF5.data.unlockedStarterIds, lockedStarterSpecies!],
      unlockedStartingRelicIds: [...metaAfterF5.data.unlockedStartingRelicIds, lockedRelicId],
      unlockedDifficultyIds: [...metaAfterF5.data.unlockedDifficultyIds, lockedDifficultyId!],
      unlockedRuleIds: metaAfterF5.data.unlockedRuleIds,
      selectedStarterIds: [lockedStarterSpecies!, ...fallbackDefaultStarters],
      selectedStartingRelicId: lockedRelicId,
      selectedDifficultyId: lockedDifficultyId!,
      lastRunSummary: metaAfterF5.data.lastRunSummary,
      lastRunUnlocks: metaAfterF5.data.lastRunUnlocks,
    };
    const forgedPayload = {
      ...forgedHashBody,
      savedAt: metaAfterF5.data.savedAt,
      metaHash: computeMetaHash(forgedHashBody),
    };
    const rawForgedMeta = JSON.stringify(forgedPayload);
    forgedStorage.setItem(META_STORAGE_KEY, rawForgedMeta);
    expect(loadMetaSave(forgedStorage)).toEqual({
      status: 'corrupted',
      reason: 'tampered_meta_unlocks',
    });
    expect(forgedStorage.peekRaw(META_STORAGE_KEY)).toBe(rawForgedMeta);
  });
});

// =============================================================================
// Guard 4: resolveBootSaveNotice R20/R21 Truthful Slot-Protection & Cross-Slot Notice
// Fixed in: 24813c9, f430792 / merge 575dc71 (mon-qa [15:54] P2)
// =============================================================================

describe('Closed-Bug Guard #4: resolveBootSaveNotice dual-degraded persistRun distinction & run_degraded notice parity (24813c9, f430792 / 575dc71)', () => {
  const sampleRun = createRun(57501, {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
  });

  const expectConciseNoticeText = (text: string): void => {
    const trimmed = text.trim();
    expect(trimmed.length).toBeGreaterThan(0);
    expect(trimmed.length).toBeLessThanOrEqual(60);
    expect(trimmed).not.toMatch(/\{|"schemaVersion"|Error:|TypeError:/);
  };

  it('strictly distinguishes metaDegraded && runDegraded with persistRun=true vs persistRun=false via distinct concise warnings', () => {
    const cleanedRunNotice = resolveBootSaveNotice('run_degraded', true, true, sampleRun, true);
    const defaultPersistNotice = resolveBootSaveNotice('run_degraded', true, true, sampleRun);
    const protectedBothNotice = resolveBootSaveNotice('run_degraded', true, true, sampleRun, false);

    expect(cleanedRunNotice).toEqual(defaultPersistNotice);
    expect(cleanedRunNotice).not.toBeNull();
    expect(protectedBothNotice).not.toBeNull();
    expect(cleanedRunNotice!.tone).toBe('warn');
    expect(protectedBothNotice!.tone).toBe('warn');
    expectConciseNoticeText(cleanedRunNotice!.text);
    expectConciseNoticeText(protectedBothNotice!.text);

    // persistRun=true (cleaned run slot) vs persistRun=false (both slots protected) MUST emit distinct warnings!
    expect(protectedBothNotice!.text).not.toBe(cleanedRunNotice!.text);
  });

  it('honors notice === run_degraded even when runDegraded param is false (for both persistRun=true and persistRun=false)', () => {
    const bound = sampleRun.codex.pactedSpeciesCount;
    const total = sampleRun.codex.totalSpeciesCount;
    expect(total).toBe(CONTENT_PACK.species.length);

    // mon-qa [15:54] P2 core guard: runDegraded=false MUST NOT drop notice === 'run_degraded' to null!
    const degradedCleaned = resolveBootSaveNotice('run_degraded', false, false, sampleRun, true);
    expect(degradedCleaned).not.toBeNull();
    expect(degradedCleaned!.tone).toBe('warn');
    expectConciseNoticeText(degradedCleaned!.text);
    expect(degradedCleaned!.text).toContain(`${bound}/${total}`);

    // Must match runDegraded=true identically
    expect(degradedCleaned).toEqual(
      resolveBootSaveNotice('run_degraded', false, true, sampleRun, true),
    );

    // persistRun=false with notice='run_degraded' and runDegraded=false: distinct warn notice matching runDegraded=true
    const degradedProtected = resolveBootSaveNotice('run_degraded', false, false, sampleRun, false);
    expect(degradedProtected).not.toBeNull();
    expect(degradedProtected!.tone).toBe('warn');
    expectConciseNoticeText(degradedProtected!.text);
    expect(degradedProtected!.text).not.toBe(degradedCleaned!.text);
    expect(degradedProtected).toEqual(
      resolveBootSaveNotice('run_degraded', false, true, sampleRun, false),
    );

    // Negative & baseline controls across healthy and partial-degraded states
    expect(resolveBootSaveNotice('none', false, false, sampleRun, true)).toBeNull();
    expect(resolveBootSaveNotice('none', false, false, sampleRun, false)).toBeNull();
    const resumedMetaDegraded = resolveBootSaveNotice('resumed', true, false, sampleRun, true);
    expect(resumedMetaDegraded?.tone).toBe('warn');
    expectConciseNoticeText(resumedMetaDegraded!.text);
    expect(resumedMetaDegraded!.text).toContain(`${sampleRun.floor}`);

    // mon-qa [18:11] P2: metaDegraded && !runDegraded distinguishes persistRun=true vs persistRun=false
    const metaDegradedPersist = resolveBootSaveNotice('none', true, false, sampleRun, true);
    const metaDegradedTemp = resolveBootSaveNotice('none', true, false, sampleRun, false);
    expect(metaDegradedPersist?.tone).toBe('warn');
    expect(metaDegradedTemp?.tone).toBe('warn');
    expectConciseNoticeText(metaDegradedPersist!.text);
    expectConciseNoticeText(metaDegradedTemp!.text);
    expect(metaDegradedPersist!.text).not.toBe(metaDegradedTemp!.text);
    expect(resolveBootSaveNotice('resumed', false, false, sampleRun, true)?.tone).toBe('saved');
    expect(resolveBootSaveNotice('meta_loaded', false, false, sampleRun, true)?.tone).toBe('saved');
  });

  it('produces truthful end-to-end notices and slot preservation when wired directly to real resolveBootPlan across corrupted-meta, version_mismatch-meta, storage_unavailable, and cross-slot tampered-run failures', () => {
    vi.stubGlobal('window', {
      location: { search: '' },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    const nonStandardRun = createRun(57502, {
      starterParty: DEFAULT_STARTERS,
      difficultyId: 'abyssal',
      startingRelicIds: ['relic_night_lantern'],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    const dualProtectedExpectedNotice = resolveBootSaveNotice('run_degraded', true, true, sampleRun, false);
    const dualCleanedExpectedNotice = resolveBootSaveNotice('run_degraded', true, true, sampleRun, true);
    const singleProtectedExpectedNotice = resolveBootSaveNotice('run_degraded', false, false, sampleRun, false);
    const singleCleanedExpectedNotice = resolveBootSaveNotice('run_degraded', false, false, sampleRun, true);
    expect(dualProtectedExpectedNotice?.text).not.toBe(dualCleanedExpectedNotice?.text);
    expect(singleProtectedExpectedNotice?.text).not.toBe(singleCleanedExpectedNotice?.text);

    // Case 1: Corrupted meta + valid non-standard run -> resolveBootPlan protects BOTH slots (persistRun=false, notice='run_degraded')
    {
      const storage = new MemoryStorage();
      const rawBadMeta = '{"schemaVersion":2,"metaHash":"deadbeef00000000"}';
      storage.setItem(META_STORAGE_KEY, rawBadMeta);
      expect(saveRunState(nonStandardRun, storage).ok).toBe(true);
      const rawRunBefore = storage.peekRaw(RUN_STORAGE_KEY)!;

      const metaRes = loadMetaSave(storage);
      const runRes = loadRunSave(storage);
      expect(metaRes.status).toBe('corrupted');
      expect(runRes.status).toBe('ok');

      const plan = resolveBootPlan(parseBootQuery(''), metaRes, runRes, {
        defaultSeed: 20261128,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
        storage,
      });
      expect(plan.mode).toBe('fresh');
      expect(plan.notice).toBe('run_degraded');
      expect(plan.persistMeta).toBe(false);
      expect(plan.persistRun).toBe(false);
      expect(storage.peekRaw(META_STORAGE_KEY)).toBe(rawBadMeta);
      expect(storage.peekRaw(RUN_STORAGE_KEY)).toBe(rawRunBefore);

      const notice = resolveBootSaveNotice(
        plan.notice,
        true,
        plan.notice === 'run_degraded',
        sampleRun,
        plan.persistRun,
      );
      expect(notice).toEqual(dualProtectedExpectedNotice);
      expect(notice?.tone).toBe('warn');
      expect(notice?.text).not.toBe(dualCleanedExpectedNotice?.text);
    }

    // Case 1b: version_mismatch on meta.v1 + valid non-standard run.v1 -> resolveBootPlan protects BOTH slots
    {
      const storage = new MemoryStorage();
      const futureSchemaVersion = META_SCHEMA_VERSION + 1;
      const rawFutureMeta = JSON.stringify({ schemaVersion: futureSchemaVersion });
      storage.setItem(META_STORAGE_KEY, rawFutureMeta);
      expect(saveRunState(nonStandardRun, storage).ok).toBe(true);
      const rawRunBefore = storage.peekRaw(RUN_STORAGE_KEY)!;

      const metaRes = loadMetaSave(storage);
      const runRes = loadRunSave(storage);
      expect(metaRes).toEqual({ status: 'version_mismatch', foundVersion: futureSchemaVersion });
      expect(runRes.status).toBe('ok');

      const plan = resolveBootPlan(parseBootQuery(''), metaRes, runRes, {
        defaultSeed: 20261128,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
        storage,
      });
      expect(plan.mode).toBe('fresh');
      expect(plan.notice).toBe('run_degraded');
      expect(plan.persistMeta).toBe(false);
      expect(plan.persistRun).toBe(false);
      expect(storage.peekRaw(META_STORAGE_KEY)).toBe(rawFutureMeta);
      expect(storage.peekRaw(RUN_STORAGE_KEY)).toBe(rawRunBefore);

      const notice = resolveBootSaveNotice(
        plan.notice,
        true,
        plan.notice === 'run_degraded',
        sampleRun,
        plan.persistRun,
      );
      expect(notice).toEqual(dualProtectedExpectedNotice);
      expect(notice?.tone).toBe('warn');
      expect(notice?.text).not.toBe(dualCleanedExpectedNotice?.text);
    }

    // Case 2: storage_unavailable on meta + valid non-standard run -> metaDegraded=false, runRes.status='ok',
    //         resolveBootPlan sets notice='run_degraded' & persistRun=false -> notice MUST protect run slot even with runDegraded=false!
    {
      const storage = new MemoryStorage();
      expect(saveRunState(nonStandardRun, storage).ok).toBe(true);
      const rawRunBefore = storage.peekRaw(RUN_STORAGE_KEY)!;
      storage.throwOnGetKeys.add(META_STORAGE_KEY);

      const metaRes = loadMetaSave(storage);
      const runRes = loadRunSave(storage);
      expect(metaRes).toEqual({ status: 'empty', reason: 'storage_unavailable' });
      expect(runRes.status).toBe('ok');

      const plan = resolveBootPlan(parseBootQuery(''), metaRes, runRes, {
        defaultSeed: 20261128,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
        storage,
      });
      expect(plan.mode).toBe('fresh');
      expect(plan.notice).toBe('run_degraded');
      expect(plan.persistMeta).toBe(false);
      expect(plan.persistRun).toBe(false);
      expect(storage.peekRaw(RUN_STORAGE_KEY)).toBe(rawRunBefore);

      const notice = resolveBootSaveNotice(plan.notice, false, false, sampleRun, plan.persistRun);
      expect(notice).toEqual(singleProtectedExpectedNotice);
      expect(notice?.tone).toBe('warn');
      expect(notice?.text).not.toBe(singleCleanedExpectedNotice?.text);
    }

    // Case 3: Clean meta (0 clears -> abyssal locked) + cross-slot tampered abyssal run ->
    //         resolveBootPlan clears tampered run.v1, sets persistRun=true & notice='run_degraded'
    {
      const storage = new MemoryStorage();
      const cleanMeta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(cleanMeta, storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);
      expect(saveRunState(nonStandardRun, storage).ok).toBe(true);

      const metaRes = loadMetaSave(storage);
      const runRes = loadRunSave(storage);
      expect(metaRes.status).toBe('ok');
      expect(runRes.status).toBe('ok');

      const plan = resolveBootPlan(parseBootQuery(''), metaRes, runRes, {
        defaultSeed: 20261128,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
        storage,
      });
      expect(plan.mode).toBe('fresh');
      expect(plan.notice).toBe('run_degraded');
      expect(plan.persistMeta).toBe(true);
      expect(plan.persistRun).toBe(true);
      expect(storage.peekRaw(RUN_STORAGE_KEY)).toBeNull();

      // Even if runDegraded param is passed as false (since runRes was 'ok'), notice='run_degraded' fires cleanly!
      const notice = resolveBootSaveNotice(plan.notice, false, false, sampleRun, plan.persistRun);
      expect(notice).toEqual(singleCleanedExpectedNotice);
      expect(notice?.tone).toBe('warn');
      expect(notice?.text).not.toBe(singleProtectedExpectedNotice?.text);
    }

    // Case 4: Corrupted meta + corrupted run -> run slot genuinely cleaned, meta slot preserved -> persistRun=true
    {
      const storage = new MemoryStorage();
      const rawBadMeta = '{corrupted-meta-json';
      storage.setItem(META_STORAGE_KEY, rawBadMeta);
      storage.setItem(RUN_STORAGE_KEY, '{corrupted-run-json');

      const metaRes = loadMetaSave(storage);
      const runRes = loadRunSave(storage);
      expect(metaRes.status).toBe('corrupted');
      expect(runRes.status).toBe('corrupted');
      expect(storage.peekRaw(META_STORAGE_KEY)).toBe(rawBadMeta);
      expect(storage.peekRaw(RUN_STORAGE_KEY)).toBeNull();

      const plan = resolveBootPlan(parseBootQuery(''), metaRes, runRes, {
        defaultSeed: 20261128,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
        storage,
      });
      expect(plan.notice).toBe('run_degraded');
      expect(plan.persistMeta).toBe(false);
      expect(plan.persistRun).toBe(true);

      const notice = resolveBootSaveNotice(plan.notice, true, true, sampleRun, plan.persistRun);
      expect(notice).toEqual(dualCleanedExpectedNotice);
      expect(notice?.tone).toBe('warn');
      expect(notice?.text).not.toBe(dualProtectedExpectedNotice?.text);
    }
  });
});
