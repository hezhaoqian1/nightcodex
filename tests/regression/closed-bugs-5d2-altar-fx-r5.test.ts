/**
 * Round 5 Regression Guards for `main @ 78f1950`:
 * - Guard #1 (`mon-content` Batch 5D-2 96 encounters + `mon-core` `dedupeFloorEncounters`)
 * - Guard #2 (`mon-world` `includeAltar` coexistence with `includeVault` + `includeTraps` + 4F tide)
 * - Guard #3 (`mon-fx` `statusAura.ts` live ViewModel seam, zero-alloc dash reuse, palette & reducedMotion)
 * - Guard #4 (`mon-fx` `CombatBurstLimiter` priority/window/reset & `NightcodexAudio` mute/dispose safety)
 */

import { describe, expect, it } from 'vitest';
import {
  CombatBurstLimiter,
  isValidElementId,
  resolveCombatPriority,
} from '../../src/audio/elementSfx';
import { NightcodexAudio } from '../../src/audio/synth';
import { CONTENT_PACK } from '../../src/data/content-pack';
import type { ElementId } from '../../src/render/palette';
import {
  drawUnitStatusAuras,
  hasVisibleStatusAura,
  type UnitStatusAuraInput,
} from '../../src/render/statusAura';
import { loadRunSave, saveRunState, type StorageLike } from '../../src/save/storage';
import {
  buildCorrodeTideMask,
  generateDungeonFloor,
  markAltarUsed,
  movePlayer,
  renderDungeonAscii,
  validateDungeonFloor,
  type DungeonFloor,
  type DungeonRng,
} from '../../src/sim/dungeon/index';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
  type StarterCreatureSpec,
} from '../../src/sim/index';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';

const DEFAULT_STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

const BATCH_5D2_ENCOUNTER_IDS = [
  'enc_f23_sheng_mirror',
  'enc_f23_rime_rust',
  'enc_f23_script_drum',
  'enc_f23_shrine_forge',
  'enc_f23_jade_rust',
  'enc_f3_abyss_shrine',
  'enc_f3_kiln_loam',
  'enc_f3_elite_kiln_tide',
  'enc_f34_fume_mirror',
  'enc_f45_locust_ruin',
  'enc_f45_fume_mercury',
  'enc_f45_jade_ruin',
  'enc_f45_edict_fume',
  'enc_f45_beacon_thorn',
  'enc_f45_brazier_tide',
  'enc_f45_brand_ruin',
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

class MemoryStorage implements StorageLike {
  public readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

function descendOneFloor(state: RunState): RunState {
  const ready: RunState = {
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
  return step(ready, { type: 'interact' }, CONTENT_PACK);
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState | null {
  const { width, height, tiles, encounters } = state.dungeon;
  const otherOccupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || otherOccupied.has(`${px},${py}`)) continue;
    const staged: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(staged, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  return null;
}

function isPureBlackOrWhite(color: string): boolean {
  const normalized = color.trim().toLowerCase().replace(/\s+/g, '');
  if (
    normalized === '#000' ||
    normalized === '#000000' ||
    normalized === '#fff' ||
    normalized === '#ffffff' ||
    normalized === 'black' ||
    normalized === 'white'
  ) {
    return true;
  }
  if (/^rgba?\(0,0,0(?:,[^)]+)?\)$/.test(normalized)) return true;
  if (/^rgba?\(255,255,255(?:,[^)]+)?\)$/.test(normalized)) return true;
  return false;
}

interface AuraCanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly dashRefs: number[][];
  readonly colors: string[];
  readonly getSaveBalance: () => number;
  readonly getMaxShadowBlur: () => number;
  readonly getNonFiniteCount: () => number;
  reset(): void;
}

function createAuraCanvasSpy(options?: {
  readonly omitOptionalMethods?: boolean;
}): AuraCanvasSpy {
  const ops: string[] = [];
  const dashRefs: number[][] = [];
  const colors: string[] = [];
  let saveDepth = 0;
  let maxShadowBlur = 0;
  let nonFiniteCount = 0;
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let globalAlpha = 1;
  let shadowBlur = 0;

  const checkNums = (...nums: number[]): string => {
    const parts: string[] = [];
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFiniteCount += 1;
        parts.push('NaN');
      } else {
        parts.push(n.toFixed(3));
      }
    }
    return parts.join(',');
  };

  const rawCtx: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
      colors.push(fillStyle);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
      colors.push(strokeStyle);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = Number(v);
      checkNums(lineWidth);
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = Number(v);
      checkNums(globalAlpha);
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = Number(v);
      if (shadowBlur > maxShadowBlur) maxShadowBlur = shadowBlur;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    save() {
      saveDepth += 1;
      ops.push('save');
    },
    restore() {
      saveDepth -= 1;
      ops.push('restore');
    },
    translate(x: number, y: number) {
      ops.push(`translate(${checkNums(x, y)})`);
    },
    rotate(rad: number) {
      ops.push(`rotate(${checkNums(rad)})`);
    },
    scale(x: number, y: number) {
      ops.push(`scale(${checkNums(x, y)})`);
    },
    beginPath() {
      ops.push('beginPath');
    },
    closePath() {
      ops.push('closePath');
    },
    moveTo(x: number, y: number) {
      ops.push(`M(${checkNums(x, y)})`);
    },
    lineTo(x: number, y: number) {
      ops.push(`L(${checkNums(x, y)})`);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      ops.push(`arc(${checkNums(x, y, r, s, e)})`);
    },
    rect(x: number, y: number, w: number, h: number) {
      ops.push(`rect(${checkNums(x, y, w, h)})`);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push(`fillRect(${checkNums(x, y, w, h)},${fillStyle})`);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      ops.push(`strokeRect(${checkNums(x, y, w, h)},${strokeStyle})`);
    },
    fill() {
      ops.push(`fill(${fillStyle},${globalAlpha.toFixed(3)})`);
    },
    stroke() {
      ops.push(`stroke(${strokeStyle},${lineWidth.toFixed(2)},${globalAlpha.toFixed(3)})`);
    },
  };

  if (options?.omitOptionalMethods !== true) {
    rawCtx.ellipse = (x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) => {
      ops.push(`ellipse(${checkNums(x, y, rx, ry, rot, s, e)})`);
    };
    rawCtx.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      ops.push(`Q(${checkNums(cpx, cpy, x, y)})`);
    };
    rawCtx.setLineDash = (segments: number[]) => {
      dashRefs.push(segments);
      ops.push(`dash([${segments.join(',')}])`);
    };
  }

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    ops,
    dashRefs,
    colors,
    getSaveBalance: () => saveDepth,
    getMaxShadowBlur: () => maxShadowBlur,
    getNonFiniteCount: () => nonFiniteCount,
    reset() {
      ops.length = 0;
      dashRefs.length = 0;
      colors.length = 0;
      saveDepth = 0;
      maxShadowBlur = 0;
      nonFiniteCount = 0;
    },
  };
}

function makeTrackedDungeonRng(seed: number): { readonly rng: DungeonRng; readonly getCalls: () => number } {
  let s = (seed >>> 0) || 1;
  let calls = 0;
  const nextUint32 = (): number => {
    calls += 1;
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
  return {
    getCalls: () => calls,
    rng: {
      nextFloat: () => nextUint32() / 0x100000000,
      nextInt: (min: number, max: number) => {
        const lo = Math.ceil(min);
        const hi = Math.floor(max);
        if (hi <= lo) return lo;
        return lo + (nextUint32() % (hi - lo + 1));
      },
    },
  };
}

describe('Round 5 Regression Guards — Batch 5D-2 96 encounters, includeAltar & mon-fx (main @ 78f1950)', () => {
  it('Guard #1 (5D-2 + Core): 96-encounter pack has all 16 new IDs, 0 same-floor dedupe duplicates, 0 RNG drift, and roundtrips save/load', () => {
    type ContentEncounterEntry = (typeof CONTENT_PACK.encounters)[number];
    const packEntriesById = new Map<string, ContentEncounterEntry[]>();
    for (const entry of CONTENT_PACK.encounters) {
      if (typeof entry.encounterId !== 'string' || entry.encounterId.length === 0) continue;
      const list = packEntriesById.get(entry.encounterId);
      if (list !== undefined) list.push(entry);
      else packEntriesById.set(entry.encounterId, [entry]);
    }
    expect(packEntriesById.size).toBeGreaterThanOrEqual(96);

    const alignOrderedSpecies = (entry: ContentEncounterEntry): readonly string[] => {
      if (entry.enemySlots !== undefined && entry.enemySlots.length > 0) {
        const raw = entry.enemySlots.map((s) => s.speciesId.trim());
        const leadIdx = raw.indexOf(entry.speciesId.trim());
        if (leadIdx <= 0) return raw;
        const aligned = [raw[leadIdx]!];
        for (let i = 0; i < raw.length; i += 1) {
          if (i !== leadIdx) aligned.push(raw[i]!);
        }
        return aligned;
      }
      return entry.partnerSpeciesId !== undefined
        ? [entry.speciesId.trim(), entry.partnerSpeciesId.trim()]
        : [entry.speciesId.trim()];
    };

    // Index all 16 Batch 5D-2 encounters by exact encounterId and resolve live RunState battles via unique (tier, orderedSpecies)
    interface Authored5D2Lookup {
      readonly id: string;
      readonly tier: EncounterNode['tier'];
      readonly floorMin: number;
      readonly floorMax: number;
      readonly expectedOrderedSpecies: readonly string[];
    }
    const batch5D2ByTierAndOrder = new Map<string, Authored5D2Lookup[]>();
    for (const id of BATCH_5D2_ENCOUNTER_IDS) {
      const entries = packEntriesById.get(id);
      expect(entries, `missing Batch 5D-2 encounterId ${id}`).toBeDefined();
      expect(entries!.length).toBeGreaterThan(0);
      for (const authored of entries!) {
        expect(authored.encounterId).toBe(id);
        const orderedSpecies = alignOrderedSpecies(authored);
        const lookupKey = `${authored.tier}:${orderedSpecies.join('->')}`;
        const existing = batch5D2ByTierAndOrder.get(lookupKey) ?? [];
        const overlapsExisting = existing.some(
          (e) =>
            e.id !== id &&
            e.floorMin <= authored.floorMax &&
            authored.floorMin <= e.floorMax,
        );
        expect(overlapsExisting, `overlapping (floor,tier,orderedSpecies) key ${lookupKey}`).toBe(
          false,
        );
        existing.push({
          id,
          tier: authored.tier,
          floorMin: authored.floorMin,
          floorMax: authored.floorMax,
          expectedOrderedSpecies: orderedSpecies,
        });
        batch5D2ByTierAndOrder.set(lookupKey, existing);
      }
    }

    const baseLoadout = {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
    } as const;

    let baselineDuplicateFloors = 0;
    const seen5D2Ids = new Set<string>();
    const storage = new MemoryStorage();
    let verifiedSaveRoundtrip = false;

    for (let seed = 3001; seed < 3016; seed += 1) {
      let baseState = createRun(seed, baseLoadout);
      let dedupeState = createRun(seed, { ...baseLoadout, dedupeFloorEncounters: true });

      for (let floorNum = 1; floorNum <= 5; floorNum += 1) {
        // Zero RNG drift between dedupe off vs on at every floor 1..5
        expect(dedupeState.rngState).toEqual(baseState.rngState);

        // Positive-control measurement on baseline (without dedupe)
        const basePairs: string[] = [];
        for (const node of baseState.dungeon.encounters) {
          if (node.tier !== 'common' || node.resolved) continue;
          const b = stepIntoEncounter(baseState, node);
          expect(b).not.toBeNull();
          expect(b!.battle).not.toBeNull();
          basePairs.push([...b!.battle!.enemies.map((e) => e.speciesId)].sort().join('+'));
        }
        if (new Set(basePairs).size < basePairs.length) {
          baselineDuplicateFloors += 1;
        }

        // With dedupeFloorEncounters: true, 0 duplicate common enemy-species pairs on EVERY floor!
        const dedupePairs = new Set<string>();
        for (const node of dedupeState.dungeon.encounters) {
          if (node.resolved) continue;
          const b = stepIntoEncounter(dedupeState, node);
          expect(b).not.toBeNull();
          expect(b!.battle).not.toBeNull();
          const orderedSpecies = b!.battle!.enemies.map((e) => e.speciesId);
          const lookupKey = `${node.tier}:${orderedSpecies.join('->')}`;
          const matchedCandidates = (batch5D2ByTierAndOrder.get(lookupKey) ?? []).filter(
            (c) => floorNum >= c.floorMin && floorNum <= c.floorMax,
          );
          expect(matchedCandidates.length).toBeLessThanOrEqual(1);
          const matched5D2 = matchedCandidates[0];
          if (matched5D2 !== undefined) {
            seen5D2Ids.add(matched5D2.id);
            // Live sim aligns enemies[0] to overworld node.speciesId (`alignEncounterSlotsToLead`),
            // preserving exact ordered species, tier & boss flag!
            expect(orderedSpecies).toEqual(matched5D2.expectedOrderedSpecies);
            expect(b!.battle!.enemies[0]?.speciesId).toBe(node.speciesId);
            expect(node.tier).toBe(matched5D2.tier);
            expect(b!.battle!.isBoss).toBe(node.tier === 'boss');
          }
          if (node.tier === 'common') {
            const pairKey = [...orderedSpecies].sort().join('+');
            expect(dedupePairs.has(pairKey)).toBe(false);
            dedupePairs.add(pairKey);
          }
        }

        // Save/load roundtrip check on Floor 3 (mid-campaign with 4 modes active)
        if (!verifiedSaveRoundtrip && floorNum === 3) {
          const saved = saveRunState(dedupeState, storage);
          expect(saved.ok).toBe(true);
          const loaded = loadRunSave(storage);
          expect(loaded.status).toBe('ok');
          if (loaded.status === 'ok') {
            expect(stateHash(loaded.data.state)).toBe(stateHash(dedupeState));
          }
          verifiedSaveRoundtrip = true;
        }

        if (floorNum < 5) {
          baseState = descendOneFloor(baseState);
          dedupeState = descendOneFloor(dedupeState);
        }
      }
    }

    // Positive controls: baseline actually had duplicates, and Batch 5D-2 encounters actually spawned live!
    expect(baselineDuplicateFloors).toBeGreaterThan(0);
    expect(seen5D2Ids.size).toBeGreaterThan(0);
    expect(verifiedSaveRoundtrip).toBe(true);
  }, 15_000);

  it('Guard #2 (World): includeAltar coexists with vault/traps/4F tide with 0 RNG drift, trap-free dry access, and pure markAltarUsed lifecycle', () => {
    const isOrthogonallyAdjacentToRoom = (
      p: { readonly x: number; readonly y: number },
      room: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
    ): boolean => {
      for (const d of DIRS) {
        const nx = p.x + d.dx;
        const ny = p.y + d.dy;
        if (
          nx >= room.x &&
          nx < room.x + room.width &&
          ny >= room.y &&
          ny < room.y + room.height
        ) {
          return true;
        }
      }
      return false;
    };
    const manhattan = (
      a: { readonly x: number; readonly y: number },
      b: { readonly x: number; readonly y: number },
    ): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

    let totalAltarsSeen = 0;
    let floor4AltarsChecked = 0;
    let identicalTrapFloors = 0;
    let doorwayPrefixCheckedFloors = 0;
    let relocatedOnlyTrapFloors = 0;
    let lifecycleFloor: DungeonFloor | null = null;

    for (let seed = 4001; seed < 4031; seed += 1) {
      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        const floorSeed = seed * 17 + floorIndex;
        const baseCfg = {
          floorIndex,
          isBossFloor: floorIndex === 3 || floorIndex === 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
        } as const;

        const rngWithout = makeTrackedDungeonRng(floorSeed);
        const rngWith = makeTrackedDungeonRng(floorSeed);
        const withoutAltar = generateDungeonFloor(rngWithout.rng, baseCfg);
        const withAltar = generateDungeonFloor(rngWith.rng, { ...baseCfg, includeAltar: true });

        // Zero extra RNG calls & zero layout mutation outside room kind, altars array,
        // Step 9.5 resident encounter eviction out of altar chambers (`4249534`),
        // and Step 10 altar-room doorway trap exclusion (`2ffb299` encounter-free altar rooms).
        expect(rngWith.getCalls()).toBe(rngWithout.getCalls());
        expect(withoutAltar.altars).toBeUndefined();
        expect(withAltar.tiles).toEqual(withoutAltar.tiles);
        const altarRooms = withAltar.rooms.filter((r) => r.kind === 'altar');
        let encounterRelocated = false;
        expect(withAltar.encounters.length).toBe(withoutAltar.encounters.length);
        for (let ei = 0; ei < withoutAltar.encounters.length; ei++) {
          const baseEnc = withoutAltar.encounters[ei]!;
          const altarEnc = withAltar.encounters[ei]!;
          expect(altarEnc.id).toBe(baseEnc.id);
          expect(altarEnc.speciesId).toBe(baseEnc.speciesId);
          expect(altarEnc.tier).toBe(baseEnc.tier);
          expect(altarEnc.aggroRadius).toBe(baseEnc.aggroRadius);
          expect(altarEnc.aiState).toBe(baseEnc.aiState);
          expect(altarEnc.resolved).toBe(baseEnc.resolved);
          const inAltarRoom = (p: { x: number; y: number }): boolean =>
            altarRooms.some(
              (r) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height,
            );
          const wasResident = !baseEnc.resolved && baseEnc.tier !== 'boss' && inAltarRoom(baseEnc.pos);
          if (!wasResident) {
            expect(altarEnc.pos).toEqual(baseEnc.pos);
          } else if (altarEnc.pos.x !== baseEnc.pos.x || altarEnc.pos.y !== baseEnc.pos.y) {
            encounterRelocated = true;
          }
          if (!altarEnc.resolved && altarEnc.tier !== 'boss') {
            expect(inAltarRoom(altarEnc.pos)).toBe(false);
          }
        }
        expect(withAltar.shrines).toEqual(withoutAltar.shrines);
        expect(withAltar.sanctuaries).toEqual(withoutAltar.sanctuaries);
        expect(withAltar.vaults).toEqual(withoutAltar.vaults);

        const baseTraps = withoutAltar.traps ?? [];
        const altarTraps = withAltar.traps ?? [];
        const altarRoom = withAltar.rooms.find((r) => r.kind === 'altar');
        const doorwayTrapsInBase = altarRoom
          ? baseTraps.filter((t) => isOrthogonallyAdjacentToRoom(t.pos, altarRoom))
          : [];

        if ((doorwayTrapsInBase.length === 0 && !encounterRelocated) || altarRoom === undefined) {
          expect(withAltar.traps).toEqual(withoutAltar.traps);
          identicalTrapFloors += 1;
        } else {
          if (doorwayTrapsInBase.length > 0 && !encounterRelocated) {
            doorwayPrefixCheckedFloors += 1;
            const firstDoorwayIdx = baseTraps.findIndex((t) =>
              isOrthogonallyAdjacentToRoom(t.pos, altarRoom),
            );
            expect(firstDoorwayIdx).toBeGreaterThanOrEqual(0);
            // 1. Prefix strictly before the first removed doorway trap stays bit-identical.
            expect(altarTraps.slice(0, firstDoorwayIdx)).toEqual(
              baseTraps.slice(0, firstDoorwayIdx),
            );
          } else if (doorwayTrapsInBase.length === 0 && encounterRelocated) {
            relocatedOnlyTrapFloors += 1;
          }
          // 2. Every baseline doorway trap adjacent to the altar room is removed (0 remain).
          expect(
            altarTraps.some((t) => isOrthogonallyAdjacentToRoom(t.pos, altarRoom)),
          ).toBe(false);
          // 3. Rewritten traps preserve cap, sequential ids, corridor tiles, spacing >= 4,
          //    and unresolved-encounter Manhattan clearance >= 2.
          expect(altarTraps.length).toBeLessThanOrEqual(floorIndex >= 3 ? 3 : 2);
          for (let i = 0; i < altarTraps.length; i += 1) {
            const trap = altarTraps[i]!;
            expect(trap.id).toBe(`trap_f${floorIndex}_${i}`);
            expect(withAltar.tiles[trap.pos.y * withAltar.width + trap.pos.x]).toBe('corridor');
            for (let j = i + 1; j < altarTraps.length; j += 1) {
              expect(manhattan(trap.pos, altarTraps[j]!.pos)).toBeGreaterThanOrEqual(4);
            }
            for (const enc of withAltar.encounters) {
              if (!enc.resolved) {
                expect(manhattan(trap.pos, enc.pos)).toBeGreaterThanOrEqual(2);
              }
            }
          }
        }

        const validation = validateDungeonFloor(withAltar, {
          requireBossHall: floorIndex === 3 || floorIndex === 5,
        });
        expect(validation.ok).toBe(true);

        const altars = withAltar.altars ?? [];
        if (altars.length > 0) {
          totalAltarsSeen += altars.length;
          const altar = altars[0]!;
          if (lifecycleFloor === null) {
            lifecycleFloor = withAltar;
          }

          // Zero coordinate overlap with any other POI or stairs/spawn
          const forbiddenCoords = new Set<string>([
            `${withAltar.playerPos.x},${withAltar.playerPos.y}`,
            `${withAltar.stairsPos.x},${withAltar.stairsPos.y}`,
            ...withAltar.shrines.map((s) => `${s.pos.x},${s.pos.y}`),
            ...(withAltar.sanctuaries ?? []).map((s) => `${s.pos.x},${s.pos.y}`),
            ...(withAltar.vaults ?? []).map((v) => `${v.pos.x},${v.pos.y}`),
            ...(withAltar.traps ?? []).map((t) => `${t.pos.x},${t.pos.y}`),
          ]);
          expect(forbiddenCoords.has(`${altar.pos.x},${altar.pos.y}`)).toBe(false);

          // 4F Corrode Tide MUST leave altar tile dry AND reachable via trap-free dry BFS
          const tideMask = floorIndex === 4 ? buildCorrodeTideMask(withAltar) : null;
          if (tideMask !== null) {
            floor4AltarsChecked += 1;
            expect(tideMask[altar.pos.y * withAltar.width + altar.pos.x]).toBe(false);
          }

          const trapCoords = new Set(
            (withAltar.traps ?? [])
              .filter((t) => !t.triggered && !t.disarmed)
              .map((t) => `${t.pos.x},${t.pos.y}`),
          );
          const startKey = `${withAltar.playerPos.x},${withAltar.playerPos.y}`;
          const targetKey = `${altar.pos.x},${altar.pos.y}`;
          const visited = new Set<string>([startKey]);
          const queue = [withAltar.playerPos];
          let reachedAltarSafely = false;
          while (queue.length > 0) {
            const cur = queue.shift()!;
            if (`${cur.x},${cur.y}` === targetKey) {
              reachedAltarSafely = true;
              break;
            }
            for (const d of DIRS) {
              const nx = cur.x + d.dx;
              const ny = cur.y + d.dy;
              if (nx < 0 || ny < 0 || nx >= withAltar.width || ny >= withAltar.height) continue;
              const idx = ny * withAltar.width + nx;
              if (withAltar.tiles[idx] === 'wall') continue;
              const k = `${nx},${ny}`;
              if (visited.has(k) || trapCoords.has(k)) continue;
              if (tideMask !== null && tideMask[idx] === true) continue;
              visited.add(k);
              queue.push({ x: nx, y: ny });
            }
          }
          expect(reachedAltarSafely).toBe(true);
        }
      }
    }

    expect(totalAltarsSeen).toBeGreaterThan(0);
    expect(floor4AltarsChecked).toBeGreaterThan(0);
    expect(identicalTrapFloors).toBeGreaterThan(0);
    expect(doorwayPrefixCheckedFloors).toBeGreaterThan(0);
    expect(relocatedOnlyTrapFloors).toBeGreaterThan(0);
    expect(lifecycleFloor).not.toBeNull();

    // Stateful altar interaction chain: movePlayer -> outcome:'altar' -> markAltarUsed -> ASCII '&' gone & re-step is 'moved'
    const altar = lifecycleFloor!.altars![0]!;
    expect(renderDungeonAscii(lifecycleFloor!, 'full')).toContain('&');

    let steppedOutcome: string | null = null;
    let steppedAltarId: string | undefined;
    let usedFloor: DungeonFloor | null = null;
    for (const d of DIRS) {
      const px = altar.pos.x - d.dx;
      const py = altar.pos.y - d.dy;
      if (
        px < 0 ||
        py < 0 ||
        px >= lifecycleFloor!.width ||
        py >= lifecycleFloor!.height ||
        lifecycleFloor!.tiles[py * lifecycleFloor!.width + px] === 'wall'
      ) {
        continue;
      }
      const stagedFloor: DungeonFloor = {
        ...lifecycleFloor!,
        playerPos: { x: px, y: py },
        encounters: lifecycleFloor!.encounters.filter(
          (e) => !(e.pos.x === altar.pos.x && e.pos.y === altar.pos.y),
        ),
      };
      const res = movePlayer(stagedFloor, d.dir);
      steppedOutcome = res.outcome;
      steppedAltarId = res.altarId;
      usedFloor = markAltarUsed(res.floor, altar.id);
      // Purity check: original floor altar remains unused
      expect(lifecycleFloor!.altars![0]!.used).toBe(false);
      expect(usedFloor.altars![0]!.used).toBe(true);
      expect(renderDungeonAscii(usedFloor, 'full')).not.toContain('&');
      // Re-stepping onto the used altar from adjacent tile yields ordinary 'moved'
      const reStep = movePlayer({ ...usedFloor, playerPos: { x: px, y: py } }, d.dir);
      expect(reStep.outcome).toBe('moved');
      expect(
        validateDungeonFloor(usedFloor, { allowPlayerOutsideSpawn: true }).ok,
      ).toBe(true);
      break;
    }
    expect(steppedOutcome).toBe('altar');
    expect(steppedAltarId).toBe(altar.id);

    // Default createRun isolation guard: altars remain omitted until core wires altarMode
    const defaultRun = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(defaultRun.dungeon.altars).toBeUndefined();
  });

  it('Guard #3 (FX StatusAura): live ViewModel seam, zero-alloc dash reuse, palette redline, reducedMotion determinism & minimal-mock resilience', () => {
    // 1. Live sim -> projectRunStateToViewModel -> statusAura seam check
    const run = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
    });
    const firstEnc = run.dungeon.encounters.find((e) => !e.resolved);
    expect(firstEnc).toBeDefined();
    let liveBattle = stepIntoEncounter(run, firstEnc!);
    expect(liveBattle).not.toBeNull();
    expect(liveBattle!.battle).not.toBeNull();
    let vm = projectRunStateToViewModel(liveBattle!, { content: CONTENT_PACK });
    expect(vm.battle).not.toBeNull();

    const hasUnitAura = (unit: NonNullable<typeof vm.battle>['allies'][number]): boolean =>
      hasVisibleStatusAura({
        shield: unit.shield,
        weakness: unit.weakness,
        statuses: unit.statuses,
        ...(unit.clanTelemetry !== undefined ? { clanTelemetry: unit.clanTelemetry } : {}),
      });

    let liveUnits = [...vm.battle!.allies, ...vm.battle!.foes];
    // Deterministically ensure at least one live unit carries a visible status/shield via real sim action
    for (let skillIndex = 0; skillIndex < 3 && !liveUnits.some(hasUnitAura); skillIndex += 1) {
      const next = step(liveBattle!, { type: 'use_skill', skillIndex }, CONTENT_PACK);
      if (next.phase === 'battle' && next.battle !== null) {
        liveBattle = next;
        vm = projectRunStateToViewModel(liveBattle, { content: CONTENT_PACK });
        liveUnits = [...vm.battle!.allies, ...vm.battle!.foes];
      }
    }
    expect(liveUnits.length).toBeGreaterThanOrEqual(2);
    expect(liveUnits.some(hasUnitAura)).toBe(true);
    const liveSpy = createAuraCanvasSpy();
    for (const unit of liveUnits) {
      const auraInput: UnitStatusAuraInput = {
        x: 320,
        y: 260,
        plinthX: 320,
        plinthY: 307,
        size: 128,
        isFront: unit.row === 'front',
        shield: unit.shield,
        maxHp: unit.maxHp,
        weakness: unit.weakness,
        statuses: unit.statuses,
        ...(unit.clanTelemetry !== undefined ? { clanTelemetry: unit.clanTelemetry } : {}),
        animTimeSec: 0.4,
        reducedMotion: false,
      };
      // Must never throw on real ViewModel projections
      drawUnitStatusAuras(liveSpy.ctx, auraInput);
    }
    expect(liveSpy.ops.length).toBeGreaterThan(0);
    expect(liveSpy.getSaveBalance()).toBe(0);
    expect(liveSpy.getNonFiniteCount()).toBe(0);

    // 2. Stacked 8-channel status fixture: zero-alloc dash reuse + palette redline + reducedMotion invariance
    const allStatusInputBase: Omit<UnitStatusAuraInput, 'animTimeSec' | 'reducedMotion'> = {
      x: 420,
      y: 280,
      plinthX: 420,
      plinthY: 327,
      size: 128,
      isFront: true,
      shield: 24,
      maxHp: 100,
      weakness: 3,
      statuses: [
        { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 2, tone: 'corrode' },
        { id: 'ember', shortLabel: '燃', stacks: 2, duration: 2, tone: 'ember' },
        { id: 'seal', shortLabel: '印', stacks: 2, duration: 2, tone: 'seal' },
        { id: 'echo', shortLabel: '鸣', stacks: 2, duration: 2, tone: 'echo' },
        { id: 'vulnerable', shortLabel: '破', stacks: 1, duration: 1, tone: 'debuff' },
        { id: 'charge_lock', shortLabel: '封', stacks: 1, duration: 1, tone: 'debuff' },
      ],
      clanTelemetry: {
        corrodeStacks: 3,
        corrodeDefShred: 6,
        corrodeEotDamage: 6,
        sealStacks: 2,
        sealSlow: 2,
        echoStacks: 2,
        pendingEcho: 8,
        emberStacks: 2,
        emberBonusPct: 18,
      },
    };
    expect(hasVisibleStatusAura(allStatusInputBase)).toBe(true);
    expect(
      hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [] }),
    ).toBe(false);

    // Zero-alloc dash reuse across 5 animated frames
    const frameSpy = createAuraCanvasSpy();
    drawUnitStatusAuras(frameSpy.ctx, { ...allStatusInputBase, animTimeSec: 0, reducedMotion: false });
    const frame1Ops = frameSpy.ops.join('|');
    expect(frameSpy.ops.length).toBeGreaterThan(20);
    expect(frameSpy.dashRefs.length).toBeGreaterThan(0);
    const allowedDashRefs = new Set<number[]>(frameSpy.dashRefs);
    expect(frameSpy.dashRefs[frameSpy.dashRefs.length - 1]).toEqual([]);

    for (const t of [0.25, 0.5, 0.75, 1.0]) {
      frameSpy.reset();
      drawUnitStatusAuras(frameSpy.ctx, {
        ...allStatusInputBase,
        animTimeSec: t,
        reducedMotion: false,
      });
      expect(frameSpy.getSaveBalance()).toBe(0);
      expect(frameSpy.getMaxShadowBlur()).toBe(0);
      expect(frameSpy.getNonFiniteCount()).toBe(0);
      for (const ref of frameSpy.dashRefs) {
        expect(allowedDashRefs.has(ref)).toBe(true);
      }
      expect(frameSpy.dashRefs[frameSpy.dashRefs.length - 1]).toEqual([]);
      for (const color of frameSpy.colors) {
        expect(isPureBlackOrWhite(color)).toBe(false);
      }
    }
    // Positive control: animated mode DOES vary across animTimeSec
    const frameLastOps = frameSpy.ops.join('|');
    expect(frameLastOps).not.toBe(frame1Ops);

    // reducedMotion: true MUST produce byte-identical Canvas2D op traces across arbitrary animTimeSec!
    const reducedTraces: string[] = [];
    for (const t of [0, 0.37, 12.5, 9999]) {
      frameSpy.reset();
      drawUnitStatusAuras(frameSpy.ctx, {
        ...allStatusInputBase,
        animTimeSec: t,
        reducedMotion: true,
      });
      expect(frameSpy.ops.length).toBeGreaterThan(20);
      expect(frameSpy.getSaveBalance()).toBe(0);
      expect(frameSpy.getNonFiniteCount()).toBe(0);
      reducedTraces.push(frameSpy.ops.join('|'));
    }
    for (let i = 1; i < reducedTraces.length; i += 1) {
      expect(reducedTraces[i]).toBe(reducedTraces[0]);
    }

    // 3. Minimal Canvas2D mock (no ellipse/setLineDash/quadraticCurveTo) + degenerate NaN/Infinity inputs
    const minimalSpy = createAuraCanvasSpy({ omitOptionalMethods: true });
    expect(() =>
      drawUnitStatusAuras(minimalSpy.ctx, {
        ...allStatusInputBase,
        animTimeSec: 0.5,
        reducedMotion: false,
      }),
    ).not.toThrow();
    expect(minimalSpy.getSaveBalance()).toBe(0);
    expect(minimalSpy.getNonFiniteCount()).toBe(0);

    // 3a. Valid x/y/size with degenerate plinth/maxHp/animTimeSec exercises internal fallback branches
    minimalSpy.reset();
    expect(() =>
      drawUnitStatusAuras(minimalSpy.ctx, {
        ...allStatusInputBase,
        plinthX: Number.NEGATIVE_INFINITY,
        plinthY: Number.NaN,
        maxHp: 0,
        animTimeSec: Number.NaN,
        reducedMotion: false,
      }),
    ).not.toThrow();
    expect(minimalSpy.ops.length).toBeGreaterThan(0);
    expect(minimalSpy.getSaveBalance()).toBe(0);
    expect(minimalSpy.getNonFiniteCount()).toBe(0);

    // 3b. Degenerate x/y/size exercises early-exit guard cleanly without throwing or leaking save depth
    minimalSpy.reset();
    expect(() =>
      drawUnitStatusAuras(minimalSpy.ctx, {
        ...allStatusInputBase,
        x: Number.NaN,
        y: Number.POSITIVE_INFINITY,
        plinthX: Number.NEGATIVE_INFINITY,
        plinthY: Number.NaN,
        size: -40,
        maxHp: 0,
        animTimeSec: Number.NaN,
        reducedMotion: false,
      }),
    ).not.toThrow();
    expect(minimalSpy.getSaveBalance()).toBe(0);
    expect(minimalSpy.getNonFiniteCount()).toBe(0);
  });

  it('Guard #4 (FX Audio): CombatBurstLimiter enforces per-element/total caps, high-priority override & clock reset; NightcodexAudio mute/dispose spawns 0 nodes', () => {
    // 1. Element ID runtime guard
    const validElements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    for (const el of validElements) {
      expect(isValidElementId(el)).toBe(true);
    }
    expect(isValidElementId('lightning')).toBe(false);
    expect(isValidElementId('')).toBe(false);
    expect(isValidElementId(null)).toBe(false);

    // 2. Priority resolution
    expect(resolveCombatPriority({ element: 'fire', tier: 'light', relation: 'neutral' })).toBe('normal');
    expect(resolveCombatPriority({ element: 'fire', tier: 'light', isCrit: true })).toBe('high');
    expect(resolveCombatPriority({ element: 'metal', tier: 'ultimate' })).toBe('high');
    expect(resolveCombatPriority({ element: 'wood', relation: 'advantage' })).toBe('high');

    // 3. CombatBurstLimiter window, per-element cap (2), total cap (4), high-priority +1 override (incl. same-element <= 3), micro-detune & clock reset
    const limiter = new CombatBurstLimiter();
    const a1 = limiter.tryAcquire('fire', 1.0, 'normal');
    const a2 = limiter.tryAcquire('fire', 1.01, 'normal');
    const a3SameElementCap = limiter.tryAcquire('fire', 1.02, 'normal');
    expect(a1.allowed).toBe(true);
    expect(a2.allowed).toBe(true);
    expect(a1.gainScale).toBe(1);
    expect(a1.pitchDetuneRatio).toBe(1);
    expect(a2.gainScale).toBeGreaterThanOrEqual(0.45);
    expect(a2.gainScale).toBeLessThanOrEqual(a1.gainScale);
    expect(a2.pitchDetuneRatio).not.toBe(1);
    expect(a3SameElementCap).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });

    // High-priority same-element hard cap: 3rd same-element high-priority allowed, 4th rejected
    const a3HighSame = limiter.tryAcquire('fire', 1.02, 'high');
    const a4HighSameCap = limiter.tryAcquire('fire', 1.02, 'high');
    expect(a3HighSame.allowed).toBe(true);
    // Audio R6 (6631c33) tightened MIN_HIGH_BURST_GAIN_SCALE from 0.36 -> 0.28 under concurrent high/same-element bursts
    expect(a3HighSame.gainScale).toBeGreaterThanOrEqual(0.28);
    expect(a3HighSame.gainScale).toBeLessThan(1);
    expect(a3HighSame.pitchDetuneRatio).not.toBe(1);
    expect(a4HighSameCap).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });

    // Total cap (4 normal) + 1 high-priority override (5th total allowed, 6th rejected)
    const a4 = limiter.tryAcquire('metal', 1.02, 'normal');
    const a5TotalCap = limiter.tryAcquire('water', 1.03, 'normal');
    expect(a4.allowed).toBe(true);
    expect(a5TotalCap).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });

    const a6High = limiter.tryAcquire('wood', 1.04, 'high');
    const a7HighCap = limiter.tryAcquire('earth', 1.04, 'high');
    expect(a6High.allowed).toBe(true);
    expect(a6High.gainScale).toBeGreaterThanOrEqual(0.28);
    expect(a6High.gainScale).toBeLessThan(1);
    expect(a7HighCap).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });

    // Window expiration (+0.09s > 0.085s) restores full gainScale = 1 and pure pitchDetuneRatio = 1
    const afterWindow = limiter.tryAcquire('fire', 1.15, 'normal');
    expect(afterWindow).toEqual({ allowed: true, gainScale: 1, pitchDetuneRatio: 1 });

    // Clock reset resilience (10.0s -> 0.02s clears prior window)
    limiter.tryAcquire('earth', 10.0, 'normal');
    limiter.tryAcquire('earth', 10.01, 'normal');
    const afterReset = limiter.tryAcquire('earth', 0.02, 'normal');
    expect(afterReset).toEqual({ allowed: true, gainScale: 1, pitchDetuneRatio: 1 });

    // 4. NightcodexAudio mute & dispose safety: 0 nodes created, 0 throws
    let createdNodeCount = 0;
    const makeFakeAudioParam = () => ({
      value: 1,
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      exponentialRampToValueAtTime() {},
      cancelScheduledValues() {},
    });
    const fakeCtx = {
      state: 'running',
      currentTime: 1.0,
      sampleRate: 44100,
      destination: {},
      resume: async () => {},
      close: async () => {},
      createGain() {
        createdNodeCount += 1;
        return { gain: makeFakeAudioParam(), connect() {}, disconnect() {} };
      },
      createOscillator() {
        createdNodeCount += 1;
        return {
          type: 'sine',
          frequency: makeFakeAudioParam(),
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
          onended: null,
        };
      },
      createBiquadFilter() {
        createdNodeCount += 1;
        return {
          type: 'lowpass',
          frequency: makeFakeAudioParam(),
          Q: makeFakeAudioParam(),
          connect() {},
          disconnect() {},
        };
      },
      createDynamicsCompressor() {
        createdNodeCount += 1;
        return {
          threshold: makeFakeAudioParam(),
          knee: makeFakeAudioParam(),
          ratio: makeFakeAudioParam(),
          attack: makeFakeAudioParam(),
          release: makeFakeAudioParam(),
          connect() {},
          disconnect() {},
        };
      },
      createBufferSource() {
        createdNodeCount += 1;
        return {
          buffer: null,
          loop: false,
          playbackRate: makeFakeAudioParam(),
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
          onended: null,
        };
      },
      createBuffer(_ch: number, len: number) {
        return { getChannelData: () => new Float32Array(len) };
      },
    } as unknown as AudioContext;

    const audio = new NightcodexAudio({
      createContext: () => fakeCtx,
    });
    // Positive control (P1-2): unlock graph first and prove unmuted elemental SFX + level-up cue
    // genuinely return `true` and spawn > 0 WebAudio nodes!
    expect(audio.unlock()).toBe(true);
    const nodesBeforeUnmuted = createdNodeCount;
    expect(audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', isCrit: true })).toBe(true);
    expect(audio.playLevelUpCue()).toBe(true);
    expect(createdNodeCount).toBeGreaterThan(nodesBeforeUnmuted);

    // Now prove setMuted(true) returns false and creates ZERO additional audio nodes
    audio.setMuted(true);
    const nodesBeforeMutedCalls = createdNodeCount;
    for (const el of validElements) {
      expect(audio.playElementalCombatSfx({ element: el, tier: 'heavy', isCrit: true })).toBe(false);
    }
    expect(audio.playLevelUpCue()).toBe(false);
    expect(createdNodeCount).toBe(nodesBeforeMutedCalls);

    // Now prove dispose() permanently blocks playback with ZERO additional nodes created
    audio.setMuted(false);
    audio.dispose();
    const nodesBeforeDisposedCalls = createdNodeCount;
    expect(audio.playElementalCombatSfx({ element: 'fire', tier: 'ultimate' })).toBe(false);
    expect(audio.playLevelUpCue()).toBe(false);
    expect(createdNodeCount).toBe(nodesBeforeDisposedCalls);
  });
});
