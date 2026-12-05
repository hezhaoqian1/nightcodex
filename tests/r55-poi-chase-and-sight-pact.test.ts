import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { computeVisible } from '../src/sim/dungeon/fov';
import { validateDungeonFloor } from '../src/sim/dungeon/validator';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Loadout,
  type Point,
  type RunState,
} from '../src/sim/index';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

function oppositeDir(dir: Direction): Direction {
  switch (dir) {
    case 'up':
      return 'down';
    case 'down':
      return 'up';
    case 'left':
      return 'right';
    case 'right':
      return 'left';
  }
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function assertSaveRoundTrip(state: RunState, label: string): void {
  const storage = createMemoryStorage();
  const saved = saveRunState(state, storage, () => 1_700_000_000_055);
  expect(saved, `${label}: saveRunState must succeed`).toEqual({ ok: true });
  const loaded = loadRunSave(storage);
  expect(loaded.status, `${label}: loadRunSave must return ok`).toBe('ok');
  if (loaded.status === 'ok') {
    expect(stateHash(loaded.data.state), `${label}: save round-trip hash must match`).toBe(
      stateHash(state),
    );
  }
}

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    state = step(ready, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function collectBlockedStaticIndices(floor: DungeonFloor): Set<number> {
  const blocked = new Set<number>();
  const add = (p: Point | undefined): void => {
    if (p !== undefined) {
      blocked.add(p.y * floor.width + p.x);
    }
  };
  add(floor.stairsPos);
  for (const s of floor.shrines) add(s.pos);
  for (const s of floor.sanctuaries ?? []) add(s.pos);
  for (const v of floor.vaults ?? []) add(v.pos);
  for (const a of floor.altars ?? []) add(a.pos);
  for (const t of floor.eliteTrials ?? []) add(t.pos);
  for (const tr of floor.traps ?? []) add(tr.pos);
  for (const sr of floor.secretRooms ?? []) {
    add(sr.pos);
    add(sr.crackedWallPos);
    for (const ct of sr.chamberTiles) add(ct);
  }
  return blocked;
}

function findApproachNeighbor(
  floor: DungeonFloor,
  poiPos: Point,
): { readonly approachPos: Point; readonly dirToPoi: Direction } {
  const blocked = collectBlockedStaticIndices(floor);
  for (const d of DIRS) {
    const ax = poiPos.x - d.dx;
    const ay = poiPos.y - d.dy;
    if (ax < 0 || ay < 0 || ax >= floor.width || ay >= floor.height) continue;
    const idx = ay * floor.width + ax;
    if (floor.tiles[idx] === 'wall') continue;
    if (blocked.has(idx)) continue;
    return { approachPos: { x: ax, y: ay }, dirToPoi: d.dir };
  }
  // Fallback: allow stepping from any non-wall, non-secret-chamber neighbor
  const secretChambers = new Set<number>();
  for (const sr of floor.secretRooms ?? []) {
    for (const ct of sr.chamberTiles) secretChambers.add(ct.y * floor.width + ct.x);
  }
  for (const d of DIRS) {
    const ax = poiPos.x - d.dx;
    const ay = poiPos.y - d.dy;
    if (ax < 0 || ay < 0 || ax >= floor.width || ay >= floor.height) continue;
    const idx = ay * floor.width + ax;
    if (floor.tiles[idx] === 'wall' || secretChambers.has(idx)) continue;
    return { approachPos: { x: ax, y: ay }, dirToPoi: d.dir };
  }
  throw new Error(`No walkable approach tile adjacent to (${String(poiPos.x)}, ${String(poiPos.y)})`);
}

/**
 * Finds a walkable, non-POI tile whose BFS distance to `poiPos` (routing around walls and
 * static POIs) falls in `[minDist, maxDist]` and is disjoint from `avoidPositions`.
 */
function findChaserSpawnTile(
  floor: DungeonFloor,
  poiPos: Point,
  avoidPositions: readonly Point[],
  minDist: number,
  maxDist: number,
): Point | null {
  const width = floor.width;
  const height = floor.height;
  const blocked = collectBlockedStaticIndices(floor);
  const avoidSet = new Set(avoidPositions.map((p) => p.y * width + p.x));
  const poiIdx = poiPos.y * width + poiPos.x;

  const distGrid = new Int32Array(width * height).fill(-1);
  const queue: number[] = [poiIdx];
  distGrid[poiIdx] = 0;

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    const curDist = distGrid[cur]!;
    if (curDist >= maxDist) continue;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    for (const d of DIRS) {
      const nx = cx + d.dx;
      const ny = cy + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (distGrid[nIdx] !== -1) continue;
      if (floor.tiles[nIdx] === 'wall') continue;
      if (blocked.has(nIdx)) continue;
      distGrid[nIdx] = curDist + 1;
      queue.push(nIdx);
    }
  }

  for (let i = 0; i < distGrid.length; i += 1) {
    const d = distGrid[i]!;
    if (d < minDist || d > maxDist) continue;
    if (avoidSet.has(i)) continue;
    return { x: i % width, y: Math.trunc(i / width) };
  }
  return null;
}

function makeChaserEncounter(id: string, pos: Point): EncounterNode {
  return {
    id,
    speciesId: 'corrode_moss',
    pos,
    tier: 'common',
    aiState: 'chasing',
    aggroRadius: 5,
    resolved: false,
  };
}

function prepareStateForPoiStep(
  state: RunState,
  approachPos: Point,
  chaser: EncounterNode,
): RunState {
  const width = state.dungeon.width;
  const nextVisible = [...state.dungeon.visible];
  const nextExplored = [...state.dungeon.explored];
  const approachIdx = approachPos.y * width + approachPos.x;
  nextVisible[approachIdx] = true;
  nextExplored[approachIdx] = true;

  // Keep existing encounters resolved (preserving boss if needed) and add our chaser
  const existingResolved = state.dungeon.encounters.map((e) => ({ ...e, resolved: true }));
  const encounters: EncounterNode[] = [chaser, ...existingResolved.filter((e) => e.id !== chaser.id)];

  return deepFreeze({
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: approachPos,
      visible: nextVisible,
      explored: nextExplored,
      encounters,
    },
  });
}

interface PoiScenario {
  readonly label: string;
  readonly enteredEventType:
    | 'sanctuary_entered'
    | 'vault_entered'
    | 'altar_entered'
    | 'elite_trial_entered'
    | 'shrine_claimed';
  readonly leaveInput:
    | { readonly type: 'choose_sanctuary'; readonly choice: 'leave' }
    | { readonly type: 'choose_vault'; readonly choice: 'leave' }
    | { readonly type: 'choose_altar'; readonly choice: 'leave' }
    | { readonly type: 'choose_elite_trial'; readonly choice: 'leave' }
    | null;
  readonly getPending: (s: RunState) => unknown;
  readonly isPoiUntouched: (s: RunState) => boolean;
  readonly state: RunState;
  readonly poiPos: Point;
  readonly approachPos: Point;
  readonly dirToPoi: Direction;
}

function buildAllFivePoiScenarios(chaserMinDist: number, chaserMaxDist: number): readonly (PoiScenario & { readonly chaserPos: Point })[] {
  const scenarios: (PoiScenario & { readonly chaserPos: Point })[] = [];

  // 1. Sanctuary (Floor 2)
  {
    let found: (PoiScenario & { readonly chaserPos: Point }) | null = null;
    for (let seed = 55_000; seed < 55_200; seed += 1) {
      const run = descendToFloor(
        createRun(seed, {
          starterParty: DEFAULT_STARTERS,
          content: CONTENT_PACK,
          maxFloors: 5,
          sanctuaryMode: true,
        }),
        2,
      );
      const node = run.dungeon.sanctuaries?.find((s) => !s.used);
      if (node === undefined) continue;
      const { approachPos, dirToPoi } = findApproachNeighbor(run.dungeon, node.pos);
      const chaserPos = findChaserSpawnTile(
        run.dungeon,
        node.pos,
        [approachPos],
        chaserMinDist,
        chaserMaxDist,
      );
      if (chaserPos === null) continue;
      found = {
        label: 'sanctuary',
        enteredEventType: 'sanctuary_entered',
        leaveInput: { type: 'choose_sanctuary', choice: 'leave' },
        getPending: (s) => s.pendingSanctuaryId,
        isPoiUntouched: (s) => s.dungeon.sanctuaries?.find((x) => x.id === node.id)?.used === false,
        state: run,
        poiPos: node.pos,
        approachPos,
        dirToPoi,
        chaserPos,
      };
      break;
    }
    expect(found, 'Must find sanctuary scenario').not.toBeNull();
    scenarios.push(found!);
  }

  // 2. Vault (Floor 1 or 2)
  {
    let found: (PoiScenario & { readonly chaserPos: Point }) | null = null;
    for (let seed = 55_300; seed < 55_500; seed += 1) {
      const run = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        vaultMode: true,
      });
      const node = run.dungeon.vaults?.find((v) => !v.opened);
      if (node === undefined) continue;
      const { approachPos, dirToPoi } = findApproachNeighbor(run.dungeon, node.pos);
      const chaserPos = findChaserSpawnTile(
        run.dungeon,
        node.pos,
        [approachPos],
        chaserMinDist,
        chaserMaxDist,
      );
      if (chaserPos === null) continue;
      found = {
        label: 'vault',
        enteredEventType: 'vault_entered',
        leaveInput: { type: 'choose_vault', choice: 'leave' },
        getPending: (s) => s.pendingVaultId,
        isPoiUntouched: (s) => s.dungeon.vaults?.find((x) => x.id === node.id)?.opened === false,
        state: run,
        poiPos: node.pos,
        approachPos,
        dirToPoi,
        chaserPos,
      };
      break;
    }
    expect(found, 'Must find vault scenario').not.toBeNull();
    scenarios.push(found!);
  }

  // 3. Altar (Floor 1 or 2)
  {
    let found: (PoiScenario & { readonly chaserPos: Point }) | null = null;
    for (let seed = 55_600; seed < 55_800; seed += 1) {
      const run = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        altarMode: true,
      });
      const node = run.dungeon.altars?.find((a) => !a.used);
      if (node === undefined) continue;
      const { approachPos, dirToPoi } = findApproachNeighbor(run.dungeon, node.pos);
      const chaserPos = findChaserSpawnTile(
        run.dungeon,
        node.pos,
        [approachPos],
        chaserMinDist,
        chaserMaxDist,
      );
      if (chaserPos === null) continue;
      found = {
        label: 'altar',
        enteredEventType: 'altar_entered',
        leaveInput: { type: 'choose_altar', choice: 'leave' },
        getPending: (s) => s.pendingAltarId,
        isPoiUntouched: (s) => s.dungeon.altars?.find((x) => x.id === node.id)?.used === false,
        state: run,
        poiPos: node.pos,
        approachPos,
        dirToPoi,
        chaserPos,
      };
      break;
    }
    expect(found, 'Must find altar scenario').not.toBeNull();
    scenarios.push(found!);
  }

  // 4. Elite Trial (Floor 2)
  {
    let found: (PoiScenario & { readonly chaserPos: Point }) | null = null;
    for (let seed = 55_900; seed < 56_200; seed += 1) {
      const run = descendToFloor(
        createRun(seed, {
          starterParty: DEFAULT_STARTERS,
          content: CONTENT_PACK,
          maxFloors: 5,
          eliteTrialMode: true,
        }),
        2,
      );
      const node = run.dungeon.eliteTrials?.find((t) => !t.resolved);
      if (node === undefined) continue;
      const { approachPos, dirToPoi } = findApproachNeighbor(run.dungeon, node.pos);
      const chaserPos = findChaserSpawnTile(
        run.dungeon,
        node.pos,
        [approachPos],
        chaserMinDist,
        chaserMaxDist,
      );
      if (chaserPos === null) continue;
      found = {
        label: 'elite_trial',
        enteredEventType: 'elite_trial_entered',
        leaveInput: { type: 'choose_elite_trial', choice: 'leave' },
        getPending: (s) => s.pendingEliteTrialId,
        isPoiUntouched: (s) =>
          s.dungeon.eliteTrials?.find((x) => x.id === node.id)?.resolved === false,
        state: run,
        poiPos: node.pos,
        approachPos,
        dirToPoi,
        chaserPos,
      };
      break;
    }
    expect(found, 'Must find elite_trial scenario').not.toBeNull();
    scenarios.push(found!);
  }

  // 5. Shrine with shrineChoiceMode: true (Floor 1)
  {
    let found: (PoiScenario & { readonly chaserPos: Point }) | null = null;
    for (let seed = 56_300; seed < 56_500; seed += 1) {
      const run = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        shrineChoiceMode: true,
      });
      const node = run.dungeon.shrines.find((s) => !s.claimed);
      if (node === undefined) continue;
      const { approachPos, dirToPoi } = findApproachNeighbor(run.dungeon, node.pos);
      const chaserPos = findChaserSpawnTile(
        run.dungeon,
        node.pos,
        [approachPos],
        chaserMinDist,
        chaserMaxDist,
      );
      if (chaserPos === null) continue;
      found = {
        label: 'shrine_choice',
        enteredEventType: 'shrine_claimed',
        leaveInput: null,
        getPending: (s) => s.pendingShrineOffer,
        isPoiUntouched: (s) => s.dungeon.shrines.find((x) => x.id === node.id)?.claimed === false,
        state: run,
        poiPos: node.pos,
        approachPos,
        dirToPoi,
        chaserPos,
      };
      break;
    }
    expect(found, 'Must find shrine_choice scenario').not.toBeNull();
    scenarios.push(found!);
  }

  return scenarios;
}

describe('R55 [W8e-1] Modal POI Chaser Freeze Closure & Shrine Ambush Protection', () => {
  it('keeps public simApi exports strictly [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('advances a distant chaser 1 step on stepping onto sanctuary, vault, altar, elite_trial, and shrineChoiceMode shrine before opening modal', () => {
    const scenarios = buildAllFivePoiScenarios(3, 5);
    expect(scenarios).toHaveLength(5);

    for (const sc of scenarios) {
      const chaserId = `enc_r55_distant_${sc.label}`;
      const pre = prepareStateForPoiStep(
        sc.state,
        sc.approachPos,
        makeChaserEncounter(chaserId, sc.chaserPos),
      );
      const nextA = step(pre, { type: 'move', dir: sc.dirToPoi }, CONTENT_PACK);
      const nextB = step(pre, { type: 'move', dir: sc.dirToPoi }, CONTENT_PACK);

      expect(stateHash(nextA), `${sc.label}: deterministic hash`).toBe(stateHash(nextB));
      expect(nextA.phase, `${sc.label}: stays in explore when chaser is distant`).toBe('explore');
      expect(sc.getPending(nextA), `${sc.label}: modal opens`).toBeDefined();

      const movedChaser = nextA.dungeon.encounters.find((e) => e.id === chaserId);
      expect(movedChaser, `${sc.label}: chaser still present`).toBeDefined();
      expect(
        movedChaser!.pos,
        `${sc.label}: distant chaser MUST advance 1 tile on POI step-on`,
      ).not.toEqual(sc.chaserPos);
      expect(manhattan(movedChaser!.pos, sc.chaserPos)).toBe(1);

      const moveIdx = nextA.lastEvents.findIndex(
        (ev) => ev.type === 'encounter_moved' && ev.encounterId === chaserId,
      );
      const enterIdx = nextA.lastEvents.findIndex((ev) => ev.type === sc.enteredEventType);
      expect(moveIdx, `${sc.label}: encounter_moved emitted`).toBeGreaterThanOrEqual(0);
      expect(enterIdx, `${sc.label}: ${sc.enteredEventType} emitted`).toBeGreaterThanOrEqual(0);
      if (sc.label !== 'shrine_choice') {
        expect(
          enterIdx,
          `${sc.label}: <poi>_entered appended after encounter_moved`,
        ).toBeGreaterThan(moveIdx);
      }

      assertSaveRoundTrip(nextA, `distant chaser on ${sc.label}`);
    }
  });

  it('closes the step-on -> leave -> step-off -> step-on freeze exploit with exact 1:1 move/enemy-turn parity across all 4 modal POIs', () => {
    const scenarios = buildAllFivePoiScenarios(4, 6).filter((sc) => sc.leaveInput !== null);
    expect(scenarios).toHaveLength(4);

    for (const sc of scenarios) {
      const chaserId = `enc_r55_loop_${sc.label}`;
      const pre = prepareStateForPoiStep(
        sc.state,
        sc.approachPos,
        makeChaserEncounter(chaserId, sc.chaserPos),
      );

      // Move 1: step ON -> chaser advances (turn 1)
      const s1 = deepFreeze(step(pre, { type: 'move', dir: sc.dirToPoi }, CONTENT_PACK));
      expect(s1.phase).toBe('explore');
      expect(sc.getPending(s1)).toBeDefined();
      const pos1 = s1.dungeon.encounters.find((e) => e.id === chaserId)!.pos;
      expect(manhattan(pos1, sc.chaserPos), `${sc.label}: move 1 advances chaser`).toBe(1);

      // Leave modal -> 0 enemy turns
      const sLeft = deepFreeze(step(s1, sc.leaveInput!, CONTENT_PACK));
      expect(sLeft.phase).toBe('explore');
      expect(sc.getPending(sLeft)).toBeUndefined();
      expect(
        sLeft.dungeon.encounters.find((e) => e.id === chaserId)!.pos,
        `${sc.label}: leave does not advance chaser`,
      ).toEqual(pos1);
      expect(sLeft.lastEvents.some((e) => e.type === 'encounter_moved')).toBe(false);

      // Move 2: step OFF -> chaser advances (turn 2)
      const sOff = deepFreeze(
        step(sLeft, { type: 'move', dir: oppositeDir(sc.dirToPoi) }, CONTENT_PACK),
      );
      expect(sOff.phase).toBe('explore');
      const pos2 = sOff.dungeon.encounters.find((e) => e.id === chaserId)!.pos;
      expect(manhattan(pos2, pos1), `${sc.label}: step off advances chaser`).toBe(1);

      // Move 3: step ON again -> chaser advances (turn 3) or ambushes if dist reached 1
      const sBack = deepFreeze(step(sOff, { type: 'move', dir: sc.dirToPoi }, CONTENT_PACK));
      if (sBack.phase === 'explore') {
        const pos3 = sBack.dungeon.encounters.find((e) => e.id === chaserId)!.pos;
        expect(manhattan(pos3, pos2), `${sc.label}: re-step on advances chaser`).toBe(1);
        expect(sBack.lastEvents.some((e) => e.type === 'encounter_moved')).toBe(true);
      } else {
        expect(sBack.phase).toBe('battle');
        expect(sc.getPending(sBack)).toBeUndefined();
      }
      assertSaveRoundTrip(sBack, `loop parity ${sc.label}`);
    }
  });

  it('triggers immediate ambush BEFORE opening modal or claiming shrine when a chaser is adjacent (dist === 1), preserving POI & shrine relic pick for post-battle interact', () => {
    const scenarios = buildAllFivePoiScenarios(1, 1);
    expect(scenarios).toHaveLength(5);

    for (const sc of scenarios) {
      const chaserId = `enc_r55_adj_${sc.label}`;
      expect(manhattan(sc.chaserPos, sc.poiPos)).toBe(1);

      const pre = prepareStateForPoiStep(
        sc.state,
        sc.approachPos,
        makeChaserEncounter(chaserId, sc.chaserPos),
      );
      const ambushed = deepFreeze(step(pre, { type: 'move', dir: sc.dirToPoi }, CONTENT_PACK));

      expect(ambushed.phase, `${sc.label}: immediate ambush enters battle`).toBe('battle');
      expect(ambushed.battle, `${sc.label}: battle state exists`).not.toBeNull();
      const triggerEv = ambushed.lastEvents.find((ev) => ev.type === 'encounter_triggered');
      expect(triggerEv, `${sc.label}: encounter_triggered emitted`).toBeDefined();
      if (triggerEv?.type === 'encounter_triggered') {
        expect(triggerEv.initiatedBy, `${sc.label}: enemy initiative on ambush`).toBe('enemy');
        expect(triggerEv.encounterId).toBe(chaserId);
      }
      expect(ambushed.battle?.encounterId).toBe(chaserId);
      expect(ambushed.dungeon.playerPos).toEqual(sc.poiPos);

      // NO modal pending flag, NO <poi>_entered / shrine_claimed event, POI remains untouched!
      expect(sc.getPending(ambushed), `${sc.label}: pending modal must NOT be set`).toBeUndefined();
      expect(
        ambushed.lastEvents.some((ev) => ev.type === sc.enteredEventType),
        `${sc.label}: ${sc.enteredEventType} must NOT be emitted on ambush`,
      ).toBe(false);
      expect(
        sc.isPoiUntouched(ambushed),
        `${sc.label}: POI/shrine must remain untouched/unclaimed on ambush`,
      ).toBe(true);

      // Save/load round-trip MUST pass (verifies storage.ts altar_entered/elite_trial_entered/etc. invariants)
      assertSaveRoundTrip(ambushed, `adjacent ambush on ${sc.label}`);

      // Simulate winning/exiting battle while still standing on the POI, then press interact!
      const postBattleExplore: RunState = deepFreeze({
        ...ambushed,
        phase: 'explore',
        battle: null,
        dungeon: {
          ...ambushed.dungeon,
          encounters: ambushed.dungeon.encounters.map((e) =>
            e.id === chaserId ? { ...e, resolved: true } : e,
          ),
        },
        lastEvents: [],
      });
      const interacted = deepFreeze(step(postBattleExplore, { type: 'interact' }, CONTENT_PACK));
      expect(interacted.phase, `${sc.label}: post-battle interact stays in explore`).toBe('explore');
      expect(
        sc.getPending(interacted),
        `${sc.label}: post-battle interact opens modal/relic offer`,
      ).toBeDefined();
      if (sc.label === 'shrine_choice') {
        expect(interacted.pendingShrineOffer?.relicIds.length).toBeGreaterThan(0);
        expect(sc.isPoiUntouched(interacted)).toBe(false);
      }
      assertSaveRoundTrip(interacted, `post-battle interact on ${sc.label}`);
    }
  });

  it('keeps in-place interact modal reopens at 0 encounter turns and prevents double-advance when shrineChoiceMode has 0 available relics', () => {
    // 1. In-place interact reopen of all 4 modal POIs does NOT advance distant chasers
    const modalScenarios = buildAllFivePoiScenarios(3, 5).filter((sc) => sc.leaveInput !== null);
    expect(modalScenarios).toHaveLength(4);

    for (const sc of modalScenarios) {
      const chaserId = `enc_r55_reopen_${sc.label}`;
      const pre = prepareStateForPoiStep(
        sc.state,
        sc.approachPos,
        makeChaserEncounter(chaserId, sc.chaserPos),
      );
      const entered = deepFreeze(step(pre, { type: 'move', dir: sc.dirToPoi }, CONTENT_PACK));
      expect(entered.phase).toBe('explore');
      const left = deepFreeze(step(entered, sc.leaveInput!, CONTENT_PACK));
      const chaserPosBeforeInteract = left.dungeon.encounters.find((e) => e.id === chaserId)!.pos;

      const reopened = deepFreeze(step(left, { type: 'interact' }, CONTENT_PACK));
      expect(reopened.phase).toBe('explore');
      expect(sc.getPending(reopened)).toBeDefined();
      expect(
        reopened.dungeon.encounters.find((e) => e.id === chaserId)!.pos,
        `${sc.label}: in-place interact reopen must NOT advance encounters`,
      ).toEqual(chaserPosBeforeInteract);
      expect(reopened.lastEvents.some((e) => e.type === 'encounter_moved')).toBe(false);
      assertSaveRoundTrip(reopened, `interact reopen ${sc.label}`);
    }

    // 2. shrineChoiceMode with 0 available relics advances distant chaser ONCE (no double-advance!)
    const shrineSc = buildAllFivePoiScenarios(4, 6).find((sc) => sc.label === 'shrine_choice')!;
    const chaserId = 'enc_r55_shrine_zero_avail';
    const allOwnedRelics = CONTENT_PACK.relics.map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const preBase = prepareStateForPoiStep(
      shrineSc.state,
      shrineSc.approachPos,
      makeChaserEncounter(chaserId, shrineSc.chaserPos),
    );
    const preAllOwned: RunState = deepFreeze({
      ...preBase,
      relics: allOwnedRelics,
    });
    const afterShrine = deepFreeze(
      step(preAllOwned, { type: 'move', dir: shrineSc.dirToPoi }, CONTENT_PACK),
    );
    expect(afterShrine.phase).toBe('explore');
    expect('pendingShrineOffer' in afterShrine).toBe(false);
    expect(shrineSc.isPoiUntouched(afterShrine)).toBe(false);

    const movedPos = afterShrine.dungeon.encounters.find((e) => e.id === chaserId)!.pos;
    expect(
      manhattan(movedPos, shrineSc.chaserPos),
      'shrineChoiceMode with 0 available relics must advance chaser EXACTLY 1 tile (no double-advance)',
    ).toBe(1);
    const moveEvents = afterShrine.lastEvents.filter(
      (ev) => ev.type === 'encounter_moved' && ev.encounterId === chaserId,
    );
    expect(moveEvents).toHaveLength(1);
    assertSaveRoundTrip(afterShrine, 'shrineChoiceMode 0 available relics');
  });
});

describe('R55 [W8e-2] Blood Altar sight_pact Live Trap & Secret Room Reveal', () => {
  function findLiveSightPactFloorWithTrapsAndSecretRoom(): {
    readonly entered: RunState;
    readonly altarId: string;
  } {
    const loadout: Loadout = {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      altarMode: true,
      trapMode: true,
      secretRoomMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      eliteTrialMode: true,
    };

    for (let seed = 66_000; seed < 66_500; seed += 1) {
      const f1 = createRun(seed, loadout);
      const f2 = descendToFloor(f1, 2);
      const sightAltar = f2.dungeon.altars?.find((a) => !a.used && a.kind === 'sight_pact');
      if (sightAltar === undefined) continue;
      const activeTraps = (f2.dungeon.traps ?? []).filter(
        (t) => !t.triggered && !t.disarmed && t.visible === true,
      );
      const unrevealedSecrets = (f2.dungeon.secretRooms ?? []).filter(
        (sr) => !sr.revealed && !sr.claimed,
      );
      if (activeTraps.length === 0 || unrevealedSecrets.length === 0) continue;

      const { approachPos, dirToPoi } = findApproachNeighbor(f2.dungeon, sightAltar.pos);
      const width = f2.dungeon.width;
      const nextVisible = [...f2.dungeon.visible];
      const nextExplored = [...f2.dungeon.explored];
      nextVisible[approachPos.y * width + approachPos.x] = true;
      nextExplored[approachPos.y * width + approachPos.x] = true;
      const pre: RunState = deepFreeze({
        ...f2,
        dungeon: {
          ...f2.dungeon,
          playerPos: approachPos,
          visible: nextVisible,
          explored: nextExplored,
          encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      });
      const entered = deepFreeze(step(pre, { type: 'move', dir: dirToPoi }, CONTENT_PACK));
      if (entered.pendingAltarId !== sightAltar.id) continue;

      // Require at least 1 live-generated active trap (visible === true) still unexplored
      // and at least 1 unrevealed secret room whose crackedWallPos is still unexplored
      const unexploredLiveTraps = (entered.dungeon.traps ?? []).filter(
        (t) =>
          !t.triggered &&
          !t.disarmed &&
          t.visible === true &&
          entered.dungeon.explored[t.pos.y * width + t.pos.x] !== true,
      );
      const unexploredSecretWalls = (entered.dungeon.secretRooms ?? []).filter(
        (sr) =>
          !sr.revealed &&
          !sr.claimed &&
          entered.dungeon.explored[sr.crackedWallPos.y * width + sr.crackedWallPos.x] !== true,
      );
      if (unexploredLiveTraps.length > 0 && unexploredSecretWalls.length > 0) {
        return { entered, altarId: sightAltar.id };
      }
    }
    throw new Error('Could not find a live floor with sight_pact, unexplored live traps, and unrevealed secret room');
  }

  it('counts and explores unexplored live traps (visible === true) and unrevealed secret room crackedWallPos without leaking chamberTiles', () => {
    const { entered, altarId } = findLiveSightPactFloorWithTrapsAndSecretRoom();
    assertSaveRoundTrip(entered, 'pre-sight_pact live floor');

    const width = entered.dungeon.width;
    const preExplored = entered.dungeon.explored;
    const expectedUnexploredActiveTraps = (entered.dungeon.traps ?? []).filter(
      (t) => !t.triggered && !t.disarmed && preExplored[t.pos.y * width + t.pos.x] !== true,
    );
    expect(expectedUnexploredActiveTraps.length).toBeGreaterThan(0);
    // Confirm traps on live-generated floor genuinely start with visible === true
    expect(expectedUnexploredActiveTraps.every((t) => t.visible === true)).toBe(true);

    const unrevealedSecrets = (entered.dungeon.secretRooms ?? []).filter(
      (sr) => !sr.revealed && !sr.claimed,
    );
    expect(unrevealedSecrets.length).toBeGreaterThan(0);

    const offered = deepFreeze(step(entered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK));
    const ev = offered.lastEvents[0];
    expect(ev?.type).toBe('altar_resolved');
    if (ev?.type !== 'altar_resolved') {
      throw new Error('Expected altar_resolved event');
    }
    expect(ev.altarId).toBe(altarId);
    expect(ev.kind).toBe('sight_pact');
    expect(ev.effect).toBe('sight_reveal');

    // 1. Live unexplored active traps MUST be counted in revealedTraps and marked explored === true
    expect(ev.revealedTraps).toBe(expectedUnexploredActiveTraps.length);
    for (const trap of offered.dungeon.traps ?? []) {
      if (!trap.triggered && !trap.disarmed) {
        expect(trap.visible).toBe(true);
        expect(
          offered.dungeon.explored[trap.pos.y * width + trap.pos.x],
          `active trap ${trap.id} must be explored after sight_pact`,
        ).toBe(true);
      }
    }

    // 2. Unrevealed secret rooms MUST mark ONLY crackedWallPos explored, NEVER chamberTiles or pos!
    for (const sr of offered.dungeon.secretRooms ?? []) {
      if (!sr.revealed && !sr.claimed) {
        const cwIdx = sr.crackedWallPos.y * width + sr.crackedWallPos.x;
        expect(
          offered.dungeon.explored[cwIdx],
          `unrevealed secret room ${sr.id} crackedWallPos must be explored`,
        ).toBe(true);

        for (const ct of sr.chamberTiles) {
          const ctIdx = ct.y * width + ct.x;
          expect(
            offered.dungeon.explored[ctIdx],
            `unrevealed secret room ${sr.id} chamberTile must stay explored === false`,
          ).toBe(false);
          expect(
            offered.dungeon.visible[ctIdx],
            `unrevealed secret room ${sr.id} chamberTile must stay visible === false`,
          ).toBe(false);
        }
      }
    }

    // 3. validateDungeonFloor + saveRunState/loadRunSave MUST both pass cleanly!
    const validation = validateDungeonFloor(offered.dungeon, { allowPlayerOutsideSpawn: true });
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);
    assertSaveRoundTrip(offered, 'post-sight_pact live floor');
  });

  it('keeps revealedTraps and revealedNodes disjoint, skips spent traps, reveals revealed-unclaimed secret room pos, and enforces mode gating', () => {
    const { entered } = findLiveSightPactFloorWithTrapsAndSecretRoom();
    const width = entered.dungeon.width;

    // Mark all traps except 1 active unexplored trap as triggered/disarmed (with visible: true)
    const activeUnexploredIdx = (entered.dungeon.traps ?? []).findIndex(
      (t) =>
        !t.triggered &&
        !t.disarmed &&
        entered.dungeon.explored[t.pos.y * width + t.pos.x] !== true,
    );
    expect(activeUnexploredIdx).toBeGreaterThanOrEqual(0);
    const activeTrapPos = entered.dungeon.traps![activeUnexploredIdx]!.pos;

    const mixedTraps = (entered.dungeon.traps ?? []).map((t, idx) =>
      idx === activeUnexploredIdx
        ? { ...t, triggered: false, disarmed: false, visible: false } // BOTH hidden AND unexplored -> must count ONCE!
        : { ...t, triggered: true, disarmed: false, visible: true }, // spent trap -> must NOT count or mark explored!
    );

    // Mark every non-trap special node (including secret room crackedWallPos) already explored so revealedNodes === 0
    const allNodesExplored = [...entered.dungeon.explored];
    const mark = (p: Point): void => {
      allNodesExplored[p.y * width + p.x] = true;
    };
    mark(entered.dungeon.stairsPos);
    for (const s of entered.dungeon.shrines) mark(s.pos);
    for (const s of entered.dungeon.sanctuaries ?? []) mark(s.pos);
    for (const v of entered.dungeon.vaults ?? []) mark(v.pos);
    for (const a of entered.dungeon.altars ?? []) mark(a.pos);
    for (const t of entered.dungeon.eliteTrials ?? []) mark(t.pos);
    for (const sr of entered.dungeon.secretRooms ?? []) {
      mark(sr.revealed ? sr.pos : sr.crackedWallPos);
    }
    // Keep active trap tile unexplored to verify markTileExploredOnly does NOT increment revealedNodes!
    allNodesExplored[activeTrapPos.y * width + activeTrapPos.x] = false;

    const prepared: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...entered.dungeon,
        visionRadius: 10, // already at cap so FOV expansion does not disturb our exact explored mask
        traps: mixedTraps,
        explored: allNodesExplored,
      },
    });
    const offered = deepFreeze(step(prepared, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK));
    const ev = offered.lastEvents[0];
    expect(ev?.type).toBe('altar_resolved');
    if (ev?.type === 'altar_resolved') {
      // Single active trap that was BOTH visible:false AND unexplored counts ONCE (not twice!)
      expect(ev.revealedTraps).toBe(1);
      // Trap exploration MUST NOT inflate revealedNodes!
      expect(ev.revealedNodes).toBe(0);
    }
    expect(offered.dungeon.explored[activeTrapPos.y * width + activeTrapPos.x]).toBe(true);
    expect(offered.dungeon.traps![activeUnexploredIdx]!.visible).toBe(true);

    // Mode-flag gating: when trapMode/secretRoomMode/sanctuaryMode/vaultMode/eliteTrialMode are disabled,
    // sight_pact must NOT count or explore those disabled feature arrays.
    const ungatedUnexplored = [...entered.dungeon.explored];
    const srWall = entered.dungeon.secretRooms![0]!.crackedWallPos;
    ungatedUnexplored[srWall.y * width + srWall.x] = false;
    ungatedUnexplored[activeTrapPos.y * width + activeTrapPos.x] = false;

    const disabledModesState: RunState = deepFreeze({
      ...entered,
      trapMode: false,
      secretRoomMode: false,
      sanctuaryMode: false,
      vaultMode: false,
      eliteTrialMode: false,
      dungeon: {
        ...entered.dungeon,
        visionRadius: 10,
        explored: ungatedUnexplored,
      },
    });
    const offeredDisabled = deepFreeze(
      step(disabledModesState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK),
    );
    const evDisabled = offeredDisabled.lastEvents[0];
    expect(evDisabled?.type).toBe('altar_resolved');
    if (evDisabled?.type === 'altar_resolved') {
      expect(evDisabled.revealedTraps).toBe(0);
    }
    expect(offeredDisabled.dungeon.explored[activeTrapPos.y * width + activeTrapPos.x]).toBe(false);
    expect(offeredDisabled.dungeon.explored[srWall.y * width + srWall.x]).toBe(false);

    // Revealed-but-unclaimed secret room marks secretRoom.pos explored & increments revealedNodes;
    // claimed secret room is skipped.
    const firstSr = entered.dungeon.secretRooms![0]!;
    const revealedUnclaimedExplored = [...allNodesExplored];
    revealedUnclaimedExplored[firstSr.pos.y * width + firstSr.pos.x] = false;
    const revealedUnclaimedState: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...entered.dungeon,
        visionRadius: 10,
        explored: revealedUnclaimedExplored,
        secretRooms: entered.dungeon.secretRooms!.map((sr, i) =>
          i === 0 ? { ...sr, revealed: true, claimed: false } : sr,
        ),
      },
    });
    const offeredRevealedSr = deepFreeze(
      step(revealedUnclaimedState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK),
    );
    expect(offeredRevealedSr.dungeon.explored[firstSr.pos.y * width + firstSr.pos.x]).toBe(true);
    const evRevealedSr = offeredRevealedSr.lastEvents[0];
    expect(evRevealedSr?.type).toBe('altar_resolved');
    if (evRevealedSr?.type === 'altar_resolved') {
      expect(evRevealedSr.revealedNodes).toBe(1);
    }

    const claimedSrState: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...entered.dungeon,
        visionRadius: 10,
        explored: revealedUnclaimedExplored,
        secretRooms: entered.dungeon.secretRooms!.map((sr, i) =>
          i === 0 ? { ...sr, revealed: true, claimed: true } : sr,
        ),
      },
    });
    const offeredClaimedSr = deepFreeze(
      step(claimedSrState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK),
    );
    expect(offeredClaimedSr.dungeon.explored[firstSr.pos.y * width + firstSr.pos.x]).toBe(false);
  });

  it('[R57-1] counts unexplored shrine, stairs, and secret-room crackedWallPos uncovered by the +2 vision expansion band without double-counting, leaking secret chambers, or mixing traps into revealedNodes', () => {
    const loadout: Loadout = {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      altarMode: true,
      trapMode: true,
      secretRoomMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      eliteTrialMode: true,
    };

    const enterSightPactFloor = (seed: number): { readonly entered: RunState; readonly altarId: string } => {
      const f2 = descendToFloor(createRun(seed, loadout), 2);
      const sightAltar = f2.dungeon.altars?.find((a) => !a.used && a.kind === 'sight_pact');
      expect(sightAltar, `seed ${String(seed)}: must have unused sight_pact altar on 2F`).toBeDefined();
      const altar = sightAltar!;
      const { approachPos, dirToPoi } = findApproachNeighbor(f2.dungeon, altar.pos);
      const approachVisible = computeVisible(
        f2.dungeon.width,
        f2.dungeon.height,
        f2.dungeon.tiles,
        approachPos,
        f2.dungeon.visionRadius,
      );
      const pre: RunState = deepFreeze({
        ...f2,
        dungeon: {
          ...f2.dungeon,
          playerPos: approachPos,
          visible: approachVisible,
          explored: [...approachVisible],
          encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      });
      const entered = deepFreeze(step(pre, { type: 'move', dir: dirToPoi }, CONTENT_PACK));
      expect(entered.pendingAltarId, `seed ${String(seed)}: must open sight_pact modal`).toBe(altar.id);
      return { entered, altarId: altar.id };
    };

    const collectTrackedNodeIndices = (state: RunState): readonly number[] => {
      const d = state.dungeon;
      const w = d.width;
      const indices: number[] = [];
      const push = (p: Point): void => {
        indices.push(p.y * w + p.x);
      };
      push(d.stairsPos);
      for (const s of d.shrines) push(s.pos);
      if (state.sanctuaryMode === true) {
        for (const s of d.sanctuaries ?? []) push(s.pos);
      }
      if (state.vaultMode === true) {
        for (const v of d.vaults ?? []) push(v.pos);
      }
      for (const a of d.altars ?? []) push(a.pos);
      if (state.eliteTrialMode === true) {
        for (const t of d.eliteTrials ?? []) push(t.pos);
      }
      if (state.secretRoomMode === true) {
        for (const sr of d.secretRooms ?? []) {
          if (!sr.claimed) {
            push(sr.revealed ? sr.pos : sr.crackedWallPos);
          }
        }
      }
      return indices;
    };

    const bandCases = [
      { seed: 66_071, targetKind: 'shrine' as const },
      { seed: 66_375, targetKind: 'stairs_and_trap' as const },
      { seed: 66_029, targetKind: 'secret_cracked_wall' as const },
    ] as const;

    for (const tc of bandCases) {
      const { entered, altarId } = enterSightPactFloor(tc.seed);
      assertSaveRoundTrip(entered, `R57-1 pre-offer seed ${String(tc.seed)}`);

      const d = entered.dungeon;
      const width = d.width;
      const preExplored = d.explored;
      const boostedVision = Math.min(10, d.visionRadius + 2);
      expect(boostedVision).toBeGreaterThan(d.visionRadius);

      const postExpansionVisible = computeVisible(
        d.width,
        d.height,
        d.tiles,
        d.playerPos,
        boostedVision,
      );
      const isInExpansionBand = (pos: Point): boolean => {
        const idx = pos.y * width + pos.x;
        return preExplored[idx] !== true && postExpansionVisible[idx] === true;
      };

      // Confirm each target genuinely starts unexplored (preExplored === false) and lies in LOS inside (currentVision, boostedVision]
      if (tc.targetKind === 'shrine') {
        expect(
          d.shrines.some((s) => isInExpansionBand(s.pos)),
          `seed ${String(tc.seed)}: expected unexplored shrine inside (currentVision, boostedVision]`,
        ).toBe(true);
      } else if (tc.targetKind === 'stairs_and_trap') {
        expect(
          isInExpansionBand(d.stairsPos),
          `seed ${String(tc.seed)}: expected unexplored stairsPos inside (currentVision, boostedVision]`,
        ).toBe(true);
        expect(
          (d.traps ?? []).some((t) => !t.triggered && !t.disarmed && isInExpansionBand(t.pos)),
          `seed ${String(tc.seed)}: expected unexplored active trap inside (currentVision, boostedVision]`,
        ).toBe(true);
      } else {
        expect(
          (d.secretRooms ?? []).some(
            (sr) => !sr.revealed && !sr.claimed && isInExpansionBand(sr.crackedWallPos),
          ),
          `seed ${String(tc.seed)}: expected unexplored secret-room crackedWallPos inside (currentVision, boostedVision]`,
        ).toBe(true);
      }

      const allNodeIndices = collectTrackedNodeIndices(entered);
      const expectedNewNodeIndices = new Set<number>();
      const preExploredNodeIndices = new Set<number>();
      for (const idx of allNodeIndices) {
        if (preExplored[idx] === true) {
          preExploredNodeIndices.add(idx);
        } else {
          expectedNewNodeIndices.add(idx);
        }
      }
      // At least the sight_pact altar itself is pre-explored, proving preExplored tiles are excluded
      expect(preExploredNodeIndices.size).toBeGreaterThanOrEqual(1);
      expect(expectedNewNodeIndices.size).toBeGreaterThanOrEqual(1);

      const expectedRevealedTraps = (d.traps ?? []).filter((t) => {
        const idx = t.pos.y * width + t.pos.x;
        const isActive = !t.triggered && !t.disarmed;
        return !t.visible || (isActive && preExplored[idx] !== true);
      }).length;

      const offeredA = deepFreeze(step(entered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK));
      const offeredB = deepFreeze(step(entered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK));
      expect(stateHash(offeredA)).toBe(stateHash(offeredB));

      const ev = offeredA.lastEvents[0];
      expect(ev?.type).toBe('altar_resolved');
      if (ev?.type !== 'altar_resolved') {
        throw new Error('Expected altar_resolved event');
      }
      expect(ev.altarId).toBe(altarId);
      expect(ev.kind).toBe('sight_pact');
      expect(ev.visionRadius).toBe(boostedVision);
      // Core R57-1 assertion: nodes newly uncovered by the +2 FOV expansion band MUST be counted in revealedNodes
      expect(
        ev.revealedNodes,
        `seed ${String(tc.seed)} (${tc.targetKind}): revealedNodes must count nodes newly uncovered in (currentVision, boostedVision]`,
      ).toBe(expectedNewNodeIndices.size);
      // Disjointness: traps in (currentVision, boostedVision] count in revealedTraps, never in revealedNodes
      expect(
        ev.revealedTraps,
        `seed ${String(tc.seed)} (${tc.targetKind}): revealedTraps must match active unexplored/hidden traps`,
      ).toBe(expectedRevealedTraps);

      // Every tracked node tile is now explored
      for (const idx of allNodeIndices) {
        expect(offeredA.dungeon.explored[idx]).toBe(true);
      }

      // Unrevealed secret-room chamberTiles remain strictly explored === false & visible === false (zero leak)
      for (const sr of offeredA.dungeon.secretRooms ?? []) {
        if (!sr.revealed && !sr.claimed) {
          expect(offeredA.dungeon.explored[sr.crackedWallPos.y * width + sr.crackedWallPos.x]).toBe(true);
          for (const ct of sr.chamberTiles) {
            const ctIdx = ct.y * width + ct.x;
            expect(offeredA.dungeon.explored[ctIdx]).toBe(false);
            expect(offeredA.dungeon.visible[ctIdx]).toBe(false);
          }
        }
      }

      // Structural validator + save/load round-trip PASS cleanly
      const validation = validateDungeonFloor(offeredA.dungeon, { allowPlayerOutsideSpawn: true });
      expect(validation.errors).toEqual([]);
      expect(validation.ok).toBe(true);
      assertSaveRoundTrip(offeredA, `R57-1 post-offer seed ${String(tc.seed)}`);
    }

    // Co-located / repeated markNodeExplored deduplication & pre-explored exclusion (both inside FOV band and beyond FOV)
    {
      const { entered } = enterSightPactFloor(66_375);
      const d = entered.dungeon;
      const width = d.width;
      const boostedVision = Math.min(10, d.visionRadius + 2);
      const postExpansionVisible = computeVisible(
        d.width,
        d.height,
        d.tiles,
        d.playerPos,
        boostedVision,
      );
      const beyondShrine = d.shrines.find((s) => {
        const idx = s.pos.y * width + s.pos.x;
        return d.explored[idx] !== true && postExpansionVisible[idx] !== true;
      });
      expect(beyondShrine, 'seed 66375 must have an unexplored shrine beyond boostedVision').toBeDefined();

      // Mark one distant shrine pre-explored BEFORE sight_pact to assert preExplored === true is NOT counted
      const otherShrines = d.shrines.filter((s) => s.id !== beyondShrine!.id);
      const preExploredWithExtra = [...d.explored];
      if (otherShrines.length > 0) {
        const preIdx = otherShrines[0]!.pos.y * width + otherShrines[0]!.pos.x;
        preExploredWithExtra[preIdx] = true;
      }

      // Duplicate nodes on exact same indices:
      // 1) co-located with stairsPos (inside (currentVision, boostedVision])
      // 2) co-located with beyondShrine.pos (beyond boostedVision)
      // 3) co-located with playerPos (already preExplored === true)
      const dupShrines = [
        ...d.shrines,
        { id: 'shrine_r57_dup_band', pos: { ...d.stairsPos }, claimed: false },
        { id: 'shrine_r57_dup_beyond', pos: { ...beyondShrine!.pos }, claimed: false },
        { id: 'shrine_r57_dup_pre', pos: { ...d.playerPos }, claimed: false },
      ];
      const colocatedState: RunState = deepFreeze({
        ...entered,
        dungeon: {
          ...d,
          explored: preExploredWithExtra,
          shrines: dupShrines,
        },
      });

      const allColocatedIndices = collectTrackedNodeIndices(colocatedState);
      const expectedUniqueNewNodes = new Set(
        allColocatedIndices.filter((idx) => preExploredWithExtra[idx] !== true),
      );
      // Confirm duplicates + pre-explored tiles genuinely exist so deduplication & exclusion are non-vacuous
      expect(allColocatedIndices.length).toBeGreaterThanOrEqual(expectedUniqueNewNodes.size + 4);
      const expectedActiveTraps = (d.traps ?? []).filter((t) => {
        const idx = t.pos.y * width + t.pos.x;
        return !t.visible || (!t.triggered && !t.disarmed && preExploredWithExtra[idx] !== true);
      }).length;

      const offeredColocated = deepFreeze(
        step(colocatedState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK),
      );
      const ev = offeredColocated.lastEvents[0];
      expect(ev?.type).toBe('altar_resolved');
      if (ev?.type === 'altar_resolved') {
        // Co-located nodes (both in FOV band and beyond FOV) count ONCE; pre-explored nodes count 0; traps never inflate revealedNodes
        expect(ev.revealedNodes).toBe(expectedUniqueNewNodes.size);
        expect(ev.revealedTraps).toBe(expectedActiveTraps);
      }
    }
  });
});
