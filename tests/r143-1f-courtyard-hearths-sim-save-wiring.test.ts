import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  COURTYARD_HEARTH_EMBER_RADIUS,
  COURTYARD_HEARTH_KINDLED_RADIUS,
  COURTYARD_HEARTH_KINDLED_TURNS,
  COURTYARD_HEARTH_MAX_COUNT,
  computeVisible,
  createCourtyardHearths,
  validateCourtyardHearths,
  type CourtyardHearthNode,
  type Direction,
  type Point,
} from '../src/sim/dungeon';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
        deepFreeze(child);
      }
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

function writeWrappedState(
  storage: StorageLike & { readonly map: Map<string, string> },
  candidate: unknown,
) {
  storage.map.clear();
  const computedHash = stateHash(candidate as RunState);
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1700000000000,
      stateHash: computedHash,
      state: candidate,
    }),
  );
  return loadRunSave(storage);
}

function create1FThemedRun(
  seed: number,
  extra?: Partial<Parameters<typeof createRun>[1]>,
): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    trapMode: true,
    ...extra,
  });
}

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onUnlockedStairs: RunState = deepFreeze({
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
    state = step(onUnlockedStairs, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

const CARDINAL_STEPS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

function findAdjacentApproachTo(
  state: RunState,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const { width, height, tiles } = state.dungeon;
  for (const s of CARDINAL_STEPS) {
    const fx = target.x - s.dx;
    const fy = target.y - s.dy;
    if (fx < 0 || fy < 0 || fx >= width || fy >= height) continue;
    if (tiles[fy * width + fx] === 'wall') continue;
    return { from: { x: fx, y: fy }, dir: s.dir };
  }
  throw new Error(`No walkable tile adjacent to (${target.x},${target.y})`);
}

function oppositeDir(dir: Direction): Direction {
  if (dir === 'up') return 'down';
  if (dir === 'down') return 'up';
  if (dir === 'left') return 'right';
  return 'left';
}

function findUnrevealedSecretMask(state: RunState): ReadonlySet<number> {
  const hidden = new Set<number>();
  const { width, secretRooms } = state.dungeon;
  for (const sr of secretRooms ?? []) {
    if (!sr.revealed) {
      hidden.add(sr.pos.y * width + sr.pos.x);
      for (const ct of sr.chamberTiles) {
        hidden.add(ct.y * width + ct.x);
      }
    }
  }
  return hidden;
}

describe('[R143] 1F Courtyard Hearths (残灯石炉) Core Sim & Save Wiring', () => {
  it('1. 1F floorThemeMode: true spawns 2–3 valid dim hearths matching createCourtyardHearths with 0 RNG drift, and non-1F floors strictly omit courtyardHearths', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const runA = create1FThemedRun(20261431);
    const runB = create1FThemedRun(20261431);

    expect(runA.floor).toBe(1);
    expect(runA.floorThemeMode).toBe(true);
    expect(runA.floorTheme?.ruleId).toBe('standard_lantern');
    expect(runA.floorTheme?.turn).toBe(0);

    const hearths = runA.floorTheme?.courtyardHearths;
    expect(Array.isArray(hearths)).toBe(true);
    expect(hearths!.length).toBeGreaterThanOrEqual(2);
    expect(hearths!.length).toBeLessThanOrEqual(COURTYARD_HEARTH_MAX_COUNT);
    expect(hearths).toEqual(createCourtyardHearths(runA.dungeon));

    const validation = validateCourtyardHearths(runA.dungeon, hearths!);
    expect(validation.ok, validation.errors.join('; ')).toBe(true);
    expect(validation.dimCount).toBe(hearths!.length);
    expect(validation.kindledCount).toBe(0);
    expect(validation.emberCount).toBe(0);

    for (const h of hearths!) {
      expect(h.state).toBe('dim');
      expect(h.turnsRemaining).toBe(0);
      expect(h.kindledRadius).toBe(COURTYARD_HEARTH_KINDLED_RADIUS);
      expect(h.emberRadius).toBe(COURTYARD_HEARTH_EMBER_RADIUS);
    }

    // Initial dim hearths introduce 0 extra visibility drift vs base player FOV
    const playerOnlyVis = computeVisible(
      runA.dungeon.width,
      runA.dungeon.height,
      runA.dungeon.tiles,
      runA.dungeon.playerPos,
      runA.dungeon.visionRadius,
    );
    const hiddenSecrets = findUnrevealedSecretMask(runA);
    for (let i = 0; i < runA.dungeon.visible.length; i += 1) {
      const expectedVis = hiddenSecrets.has(i) ? false : playerOnlyVis[i] === true;
      expect(runA.dungeon.visible[i]).toBe(expectedVis);
    }

    // Exact determinism + JSON round-trip stateHash parity
    expect(runA.rngState).toEqual(runB.rngState);
    expect(stateHash(runA)).toBe(stateHash(runB));
    expect(stateHash(JSON.parse(JSON.stringify(runA)) as RunState)).toBe(stateHash(runA));

    // Non-1F floors (2F..5F) strictly omit courtyardHearths
    const f2 = descendToFloor(runA, 2);
    expect('courtyardHearths' in f2.floorTheme!).toBe(false);
    const f3 = descendToFloor(f2, 3);
    expect('courtyardHearths' in f3.floorTheme!).toBe(false);
    const f4 = descendToFloor(f3, 4);
    expect('courtyardHearths' in f4.floorTheme!).toBe(false);
    const f5 = descendToFloor(f4, 5);
    expect('courtyardHearths' in f5.floorTheme!).toBe(false);

    // Restart from deep floor resets cleanly back to 1F dim hearths
    const restarted = step(deepFreeze(f4), { type: 'restart', seed: 20261431 }, CONTENT_PACK);
    expect(restarted.floor).toBe(1);
    expect(restarted.floorTheme?.ruleId).toBe('standard_lantern');
    expect(restarted.floorTheme?.turn).toBe(0);
    expect(restarted.floorTheme?.courtyardHearths).toEqual(
      createCourtyardHearths(restarted.dungeon),
    );
  });

  it('2. Stepping onto hearth #1 kindles it (turnsRemaining=8, radius 5 LOS, 0 secret chamber leaks) with 0 hostility/aggro change and emits courtyard_hearth_kindled', () => {
    // Pick a seed & hearth that stays strictly safe from encounter contact while verifying nearby idle encounters are NOT alerted!
    let baseState: RunState | null = null;
    let targetHearth: CourtyardHearthNode | null = null;
    let approach: { readonly from: Point; readonly dir: Direction } | null = null;

    for (let seed = 20261431; seed < 20261480 && baseState === null; seed += 1) {
      const candidate = create1FThemedRun(seed);
      const hearths = candidate.floorTheme?.courtyardHearths ?? [];
      for (const h of hearths) {
        const adj = findAdjacentApproachTo(candidate, h.pos);
        // Ensure no unresolved encounter is at approach.from or within aggro range of player so we isolate hearth aggro = 0
        const anyCloseEnc = candidate.dungeon.encounters.some(
          (e) =>
            !e.resolved &&
            (Math.abs(e.pos.x - adj.from.x) + Math.abs(e.pos.y - adj.from.y) <= e.aggroRadius + 1 ||
              Math.abs(e.pos.x - h.pos.x) + Math.abs(e.pos.y - h.pos.y) <= e.aggroRadius + 1),
        );
        if (!anyCloseEnc) {
          baseState = candidate;
          targetHearth = h;
          approach = adj;
          break;
        }
      }
    }

    // Fallback: take seed 20261431 and keep an idle encounter right at distance 7 (outside player aggro 6, inside a hypothetical brazier alert radius 7)
    if (baseState === null) {
      const f1 = create1FThemedRun(20261431);
      const h0 = f1.floorTheme!.courtyardHearths![0]!;
      const adj = findAdjacentApproachTo(f1, h0.pos);
      const farIdleEnc = f1.dungeon.encounters.map((e, idx) =>
        idx === 0
          ? {
              ...e,
              resolved: false,
              aiState: 'idle' as const,
              aggroRadius: 6,
            }
          : { ...e, resolved: true },
      );
      baseState = {
        ...f1,
        dungeon: {
          ...f1.dungeon,
          encounters: farIdleEnc,
        },
      };
      targetHearth = h0;
      approach = adj;
    }

    // Set visionRadius = 3 before stepping so hearth radius 5 visibly illuminates extra tiles beyond player FOV!
    const beforeStep: RunState = deepFreeze({
      ...baseState,
      dungeon: {
        ...baseState.dungeon,
        playerPos: approach!.from,
        visionRadius: 3,
      },
    });
    const hostilityBefore = beforeStep.floorHostility;
    const rngBefore = beforeStep.rngState;
    const hashBefore = stateHash(beforeStep);
    const idleIdsBefore = beforeStep.dungeon.encounters
      .filter((e) => !e.resolved && e.aiState === 'idle')
      .map((e) => e.id);

    const afterKindle = step(beforeStep, { type: 'move', dir: approach!.dir }, CONTENT_PACK);
    expect(afterKindle.phase).toBe('explore');
    expect(afterKindle.dungeon.playerPos).toEqual(targetHearth!.pos);
    expect(afterKindle.floorTheme?.turn).toBe(1);
    expect(afterKindle.floorHostility).toBe(hostilityBefore);
    expect(afterKindle.rngState).toEqual(rngBefore);
    expect(stateHash(afterKindle)).not.toBe(hashBefore);

    // Hearth #1 is kindled with full 8 turns (NOT decremented to 7 on the same step!)
    const kindledNode = afterKindle.floorTheme?.courtyardHearths?.find(
      (h) => h.id === targetHearth!.id,
    );
    expect(kindledNode).toBeDefined();
    expect(kindledNode!.state).toBe('kindled');
    expect(kindledNode!.turnsRemaining).toBe(COURTYARD_HEARTH_KINDLED_TURNS);
    expect(validateCourtyardHearths(afterKindle.dungeon, afterKindle.floorTheme!.courtyardHearths!).ok).toBe(
      true,
    );

    // 0 aggro pull: encounters that were idle outside player aggro remain strictly 'idle'
    for (const id of idleIdsBefore) {
      const enc = afterKindle.dungeon.encounters.find((e) => e.id === id);
      if (enc !== undefined && !enc.resolved) {
        const dist =
          Math.abs(enc.pos.x - afterKindle.dungeon.playerPos.x) +
          Math.abs(enc.pos.y - afterKindle.dungeon.playerPos.y);
        if (dist > enc.aggroRadius) {
          expect(enc.aiState).toBe('idle');
        }
      }
    }

    // Emits structured courtyard_hearth_kindled event
    const kindleEvent = afterKindle.lastEvents.find((ev) => ev.type === 'courtyard_hearth_kindled');
    expect(kindleEvent).toBeDefined();
    if (kindleEvent?.type === 'courtyard_hearth_kindled') {
      expect(kindleEvent.hearthId).toBe(targetHearth!.id);
      expect(kindleEvent.pos).toEqual(targetHearth!.pos);
      expect(kindleEvent.kindledRadius).toBe(COURTYARD_HEARTH_KINDLED_RADIUS);
      expect(kindleEvent.emberRadius).toBe(COURTYARD_HEARTH_EMBER_RADIUS);
      expect(kindleEvent.durationTurns).toBe(COURTYARD_HEARTH_KINDLED_TURNS);
      expect('bankedHearthId' in kindleEvent).toBe(false);
      expect(kindleEvent.floorTurn).toBe(1);
      expect(kindleEvent.newlyRevealedTiles).toBeGreaterThanOrEqual(0);
      expect(Array.isArray(kindleEvent.revealedCrackedWallIds)).toBe(true);
    }

    // Visibility matches player FOV unioned with radius-5 hearth LOS, with 0 secret chamber leaks
    const playerVis = computeVisible(
      afterKindle.dungeon.width,
      afterKindle.dungeon.height,
      afterKindle.dungeon.tiles,
      afterKindle.dungeon.playerPos,
      afterKindle.dungeon.visionRadius,
    );
    const hearthVis = computeVisible(
      afterKindle.dungeon.width,
      afterKindle.dungeon.height,
      afterKindle.dungeon.tiles,
      targetHearth!.pos,
      COURTYARD_HEARTH_KINDLED_RADIUS,
    );
    const hiddenSecrets = findUnrevealedSecretMask(afterKindle);
    let extraVisibleFromHearth = 0;
    for (let i = 0; i < afterKindle.dungeon.visible.length; i += 1) {
      if (hiddenSecrets.has(i)) {
        expect(afterKindle.dungeon.visible[i]).toBe(false);
      } else {
        const expected = playerVis[i] === true || hearthVis[i] === true;
        expect(afterKindle.dungeon.visible[i]).toBe(expected);
        if (expected) {
          expect(afterKindle.dungeon.explored[i]).toBe(true);
        }
        if (hearthVis[i] === true && playerVis[i] !== true) {
          extraVisibleFromHearth += 1;
        }
      }
    }
    expect(extraVisibleFromHearth).toBeGreaterThan(0);

    // Also verify interact when standing directly on a dim hearth kindles it cleanly
    const standingDim: RunState = deepFreeze({
      ...beforeStep,
      dungeon: {
        ...beforeStep.dungeon,
        playerPos: { ...targetHearth!.pos },
        encounters: beforeStep.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    const afterInteract = step(standingDim, { type: 'interact' }, CONTENT_PACK);
    expect(
      afterInteract.floorTheme?.courtyardHearths?.find((h) => h.id === targetHearth!.id),
    ).toMatchObject({
      state: 'kindled',
      turnsRemaining: COURTYARD_HEARTH_KINDLED_TURNS,
    });
    expect(afterInteract.lastEvents.some((ev) => ev.type === 'courtyard_hearth_kindled')).toBe(true);
  });

  it('3. Advancing 8 turns transitions kindled hearth to permanent embers (turnsRemaining=0, radius 2), preserving explored tiles, and re-stepping is an idempotent no-op', () => {
    const f1 = create1FThemedRun(20261432);
    const hearths = f1.floorTheme!.courtyardHearths!;
    expect(hearths.length).toBeGreaterThanOrEqual(2);
    const h0 = hearths[0]!;
    const h1 = hearths[1]!;
    const approach = findAdjacentApproachTo(f1, h0.pos);

    const quietReady: RunState = deepFreeze({
      ...f1,
      dungeon: {
        ...f1.dungeon,
        playerPos: approach.from,
        visionRadius: 3,
        encounters: f1.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });

    // Step 1: move onto h0 -> kindled with full 8 turns
    let cur = step(quietReady, { type: 'move', dir: approach.dir }, CONTENT_PACK);
    expect(cur.floorTheme?.courtyardHearths?.find((h) => h.id === h0.id)).toMatchObject({
      state: 'kindled',
      turnsRemaining: 8,
    });

    const kindledVisibleIndices = new Set<number>();
    cur.dungeon.visible.forEach((v, idx) => {
      if (v) kindledVisibleIndices.add(idx);
    });

    // Advance 7 turns: ticks 7, 6, 5, 4, 3, 2, 1 (stays 'kindled')
    const seenHashes = new Set<string>([stateHash(cur)]);
    for (let expectedRemaining = 7; expectedRemaining >= 1; expectedRemaining -= 1) {
      cur = step(deepFreeze(cur), { type: 'wait' }, CONTENT_PACK);
      const node = cur.floorTheme?.courtyardHearths?.find((h) => h.id === h0.id);
      expect(node?.state).toBe('kindled');
      expect(node?.turnsRemaining).toBe(expectedRemaining);
      const h = stateHash(cur);
      expect(seenHashes.has(h)).toBe(false);
      seenHashes.add(h);
    }

    // 8th turn after kindling: transitions cleanly to 'embers' (turnsRemaining = 0, permanent radius 2)
    cur = step(deepFreeze(cur), { type: 'wait' }, CONTENT_PACK);
    const emberNode = cur.floorTheme?.courtyardHearths?.find((h) => h.id === h0.id);
    expect(emberNode?.state).toBe('embers');
    expect(emberNode?.turnsRemaining).toBe(0);
    expect(validateCourtyardHearths(cur.dungeon, cur.floorTheme!.courtyardHearths!).ok).toBe(true);

    // Every tile illuminated during the kindled phase remains explored
    for (const idx of kindledVisibleIndices) {
      expect(cur.dungeon.explored[idx]).toBe(true);
    }

    // Place player far away (at h1's adjacent tile) and wait 1 turn: h0's embers radius-2 MUST stay permanently visible!
    const farAdj = findAdjacentApproachTo(cur, h1.pos);
    const movedFar: RunState = deepFreeze({
      ...cur,
      dungeon: {
        ...cur.dungeon,
        playerPos: farAdj.from,
      },
    });
    const afterFarWait = step(movedFar, { type: 'wait' }, CONTENT_PACK);
    const emberVis = computeVisible(
      afterFarWait.dungeon.width,
      afterFarWait.dungeon.height,
      afterFarWait.dungeon.tiles,
      h0.pos,
      COURTYARD_HEARTH_EMBER_RADIUS,
    );
    const farPlayerVis = computeVisible(
      afterFarWait.dungeon.width,
      afterFarWait.dungeon.height,
      afterFarWait.dungeon.tiles,
      afterFarWait.dungeon.playerPos,
      afterFarWait.dungeon.visionRadius,
    );
    const h0Idx = h0.pos.y * afterFarWait.dungeon.width + h0.pos.x;
    expect(afterFarWait.dungeon.visible[h0Idx]).toBe(true);
    let emberOnlyVisibleCount = 0;
    const hiddenSecrets = findUnrevealedSecretMask(afterFarWait);
    for (let i = 0; i < afterFarWait.dungeon.visible.length; i += 1) {
      if (hiddenSecrets.has(i)) {
        expect(afterFarWait.dungeon.visible[i]).toBe(false);
      } else {
        const expected = farPlayerVis[i] === true || emberVis[i] === true;
        expect(afterFarWait.dungeon.visible[i]).toBe(expected);
        if (emberVis[i] === true && farPlayerVis[i] !== true) {
          emberOnlyVisibleCount += 1;
        }
      }
    }
    expect(emberOnlyVisibleCount).toBeGreaterThan(0);

    // Stepping off and back onto an 'embers' hearth does NOT re-kindle it
    const steppedOff = step(deepFreeze(cur), { type: 'move', dir: oppositeDir(approach.dir) }, CONTENT_PACK);
    const steppedBack = step(deepFreeze(steppedOff), { type: 'move', dir: approach.dir }, CONTENT_PACK);
    expect(steppedBack.floorTheme?.courtyardHearths?.find((h) => h.id === h0.id)).toMatchObject({
      state: 'embers',
      turnsRemaining: 0,
    });
    expect(steppedBack.lastEvents.some((ev) => ev.type === 'courtyard_hearth_kindled')).toBe(false);
  });

  it('4. Single-peak relay: stepping onto hearth #2 while hearth #1 is kindled immediately banks #1 to embers (<= 1 kindled invariant) and updates visibility cleanly', () => {
    const f1 = create1FThemedRun(20261433);
    const hearths = f1.floorTheme!.courtyardHearths!;
    expect(hearths.length).toBeGreaterThanOrEqual(2);
    const h0 = hearths[0]!;
    const h1 = hearths[1]!;
    const approach0 = findAdjacentApproachTo(f1, h0.pos);
    const approach1 = findAdjacentApproachTo(f1, h1.pos);

    const quietStart: RunState = deepFreeze({
      ...f1,
      dungeon: {
        ...f1.dungeon,
        playerPos: approach0.from,
        visionRadius: 3,
        encounters: f1.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });

    // Kindle h0 -> turnsRemaining = 8
    const afterH0 = step(quietStart, { type: 'move', dir: approach0.dir }, CONTENT_PACK);
    expect(afterH0.floorTheme?.courtyardHearths?.find((h) => h.id === h0.id)).toMatchObject({
      state: 'kindled',
      turnsRemaining: 8,
    });

    // Wait 2 turns -> h0 ticks to 6
    let mid = step(deepFreeze(afterH0), { type: 'wait' }, CONTENT_PACK);
    mid = step(deepFreeze(mid), { type: 'wait' }, CONTENT_PACK);
    expect(mid.floorTheme?.courtyardHearths?.find((h) => h.id === h0.id)).toMatchObject({
      state: 'kindled',
      turnsRemaining: 6,
    });

    // Now move onto h1 while h0 is still kindled -> h0 MUST immediately bank to 'embers' (0t), h1 becomes 'kindled' (8t)!
    const readyForH1: RunState = deepFreeze({
      ...mid,
      dungeon: {
        ...mid.dungeon,
        playerPos: approach1.from,
      },
    });
    const afterRelay = step(readyForH1, { type: 'move', dir: approach1.dir }, CONTENT_PACK);

    const relayHearths = afterRelay.floorTheme!.courtyardHearths!;
    const h0After = relayHearths.find((h) => h.id === h0.id)!;
    const h1After = relayHearths.find((h) => h.id === h1.id)!;
    expect(h0After.state).toBe('embers');
    expect(h0After.turnsRemaining).toBe(0);
    expect(h1After.state).toBe('kindled');
    expect(h1After.turnsRemaining).toBe(COURTYARD_HEARTH_KINDLED_TURNS);

    // Single-peak invariant holds (<= 1 kindled)
    const val = validateCourtyardHearths(afterRelay.dungeon, relayHearths);
    expect(val.ok, val.errors.join('; ')).toBe(true);
    expect(val.kindledCount).toBe(1);
    expect(val.emberCount).toBe(1);

    // Event records bankedHearthId = h0.id
    const relayEv = afterRelay.lastEvents.find((ev) => ev.type === 'courtyard_hearth_kindled');
    expect(relayEv).toBeDefined();
    if (relayEv?.type === 'courtyard_hearth_kindled') {
      expect(relayEv.hearthId).toBe(h1.id);
      expect(relayEv.bankedHearthId).toBe(h0.id);
      expect(relayEv.durationTurns).toBe(COURTYARD_HEARTH_KINDLED_TURNS);
    }

    // Visibility reflects player FOV unioned with h0 embers (r=2) + h1 kindled (r=5)
    const playerVis = computeVisible(
      afterRelay.dungeon.width,
      afterRelay.dungeon.height,
      afterRelay.dungeon.tiles,
      afterRelay.dungeon.playerPos,
      afterRelay.dungeon.visionRadius,
    );
    const h0EmberVis = computeVisible(
      afterRelay.dungeon.width,
      afterRelay.dungeon.height,
      afterRelay.dungeon.tiles,
      h0.pos,
      COURTYARD_HEARTH_EMBER_RADIUS,
    );
    const h1KindledVis = computeVisible(
      afterRelay.dungeon.width,
      afterRelay.dungeon.height,
      afterRelay.dungeon.tiles,
      h1.pos,
      COURTYARD_HEARTH_KINDLED_RADIUS,
    );
    const hiddenSecrets = findUnrevealedSecretMask(afterRelay);
    for (let i = 0; i < afterRelay.dungeon.visible.length; i += 1) {
      const expected = hiddenSecrets.has(i)
        ? false
        : playerVis[i] === true || h0EmberVis[i] === true || h1KindledVis[i] === true;
      expect(afterRelay.dungeon.visible[i]).toBe(expected);
    }
  });

  it('5. Post-battle explore return & vision-relic acquisition preserve active courtyard hearth visibility', () => {
    let chosenState: RunState | null = null;
    let chosenHearth: CourtyardHearthNode | null = null;
    let chosenTrialId: string | null = null;

    for (let seed = 20261440; seed < 20261520 && chosenState === null; seed += 1) {
      const f1 = create1FThemedRun(seed, { battleRewardMode: false });
      const hearths = f1.floorTheme?.courtyardHearths ?? [];
      const trials = f1.dungeon.eliteTrials ?? [];
      for (const trial of trials) {
        if (trial.resolved) continue;
        for (const h of hearths) {
          const dist = Math.abs(h.pos.x - trial.pos.x) + Math.abs(h.pos.y - trial.pos.y);
          if (dist >= 10) {
            chosenState = f1;
            chosenHearth = h;
            chosenTrialId = trial.id;
            break;
          }
        }
        if (chosenState !== null) break;
      }
    }
    expect(chosenState).not.toBeNull();
    expect(chosenHearth).not.toBeNull();
    expect(chosenTrialId).not.toBeNull();

    const baseF1 = chosenState!;
    const hearth = chosenHearth!;
    const trial = baseF1.dungeon.eliteTrials!.find((t) => t.id === chosenTrialId)!;

    const customVisionRelic = {
      ...CONTENT_PACK.relics.find((r) => r.id === 'relic_night_lantern')!,
      id: 'relic_r143_rare_sight',
      rarity: 'rare' as const,
      dungeonMod: { visionRadiusDelta: 1 },
    };
    const instantKoSkill = {
      ...CONTENT_PACK.skills[0]!,
      id: 'skill_r143_instant_enter_ko',
      trigger: 'on_enter' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 9999,
      cost: { type: 'none' as const, amount: 0 },
    };
    const customPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, instantKoSkill],
      relics: [customVisionRelic],
    };

    const kindledHearths: readonly CourtyardHearthNode[] =
      baseF1.floorTheme!.courtyardHearths!.map((h) =>
        h.id === hearth.id ? { ...h, state: 'kindled' as const, turnsRemaining: 5 } : h,
      );
    const activeLeader = {
      ...baseF1.party.members[baseF1.party.activeIndex]!,
      atk: 500,
      skillIds: [instantKoSkill.id],
    };
    const readyState: RunState = deepFreeze({
      ...baseF1,
      battleRewardMode: undefined,
      pendingEliteTrialId: trial.id,
      relics: [],
      party: {
        ...baseF1.party,
        members: baseF1.party.members.map((m, idx) =>
          idx === baseF1.party.activeIndex ? activeLeader : m,
        ),
      },
      dungeon: {
        ...baseF1.dungeon,
        playerPos: { ...trial.pos },
        visionRadius: 7,
        eliteTrials: baseF1.dungeon.eliteTrials!.map((t) =>
          t.id === trial.id ? { ...t, rewardKind: 'rare_relic' as const, resolved: false } : t,
        ),
      },
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 4,
        courtyardHearths: kindledHearths,
      },
    });

    const afterTrial = step(
      readyState,
      { type: 'choose_elite_trial', choice: 'accept' },
      customPack,
    );
    expect(afterTrial.phase).toBe('explore');
    expect(afterTrial.battle).toBeNull();
    expect(afterTrial.dungeon.visionRadius).toBe(8);

    const playerOnlyVis = computeVisible(
      afterTrial.dungeon.width,
      afterTrial.dungeon.height,
      afterTrial.dungeon.tiles,
      afterTrial.dungeon.playerPos,
      afterTrial.dungeon.visionRadius,
    );
    const hearthIdx = hearth.pos.y * afterTrial.dungeon.width + hearth.pos.x;
    expect(playerOnlyVis[hearthIdx]).toBe(false);
    expect(afterTrial.dungeon.visible[hearthIdx]).toBe(true);
    expect(afterTrial.dungeon.explored[hearthIdx]).toBe(true);
  });

  it('6. floorThemeMode: false (and omitted) leaves floorTheme/courtyardHearths undefined with 0 stateHash drift', () => {
    const omittedA = createRun(20261436, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const explicitFalse = createRun(20261436, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: false,
    });

    expect('floorThemeMode' in omittedA).toBe(false);
    expect('floorTheme' in omittedA).toBe(false);
    expect('floorThemeMode' in explicitFalse).toBe(false);
    expect('floorTheme' in explicitFalse).toBe(false);
    expect(omittedA.floorTheme?.courtyardHearths).toBeUndefined();
    expect(explicitFalse.floorTheme?.courtyardHearths).toBeUndefined();
    expect(stateHash(explicitFalse)).toBe(stateHash(omittedA));

    // Stepping wait/move under floorThemeMode: false never creates floorTheme or courtyardHearths
    const afterWait = step(deepFreeze(explicitFalse), { type: 'wait' }, CONTENT_PACK);
    expect('floorTheme' in afterWait).toBe(false);
  });

  it('7. saveRunState/loadRunSave round-trips dim/kindled/relayed/embers hearths with exact stateHash, accepts legacy 1F saves omitting courtyardHearths, and rejects tampered payloads', () => {
    const storage = createMemoryStorage();
    const f1Dim = create1FThemedRun(20261437);
    const hearths = f1Dim.floorTheme!.courtyardHearths!;
    expect(hearths.length).toBeGreaterThanOrEqual(2);
    const h0 = hearths[0]!;
    const h1 = hearths[1]!;
    const approach0 = findAdjacentApproachTo(f1Dim, h0.pos);
    const approach1 = findAdjacentApproachTo(f1Dim, h1.pos);

    // 7a. Round-trip initial dim 1F save
    expect(saveRunState(f1Dim, storage)).toEqual({ ok: true });
    const loadedDim = loadRunSave(storage);
    expect(loadedDim.status).toBe('ok');
    if (loadedDim.status === 'ok') {
      expect(stateHash(loadedDim.data.state)).toBe(stateHash(f1Dim));
    }

    // 7b. Round-trip kindled 1F save (with courtyard_hearth_kindled in lastEvents)
    const positioned0: RunState = {
      ...f1Dim,
      dungeon: {
        ...f1Dim.dungeon,
        playerPos: approach0.from,
        encounters: f1Dim.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const f1Kindled = step(deepFreeze(positioned0), { type: 'move', dir: approach0.dir }, CONTENT_PACK);
    expect(f1Kindled.lastEvents.some((ev) => ev.type === 'courtyard_hearth_kindled')).toBe(true);
    expect(saveRunState(f1Kindled, storage)).toEqual({ ok: true });
    const loadedKindled = loadRunSave(storage);
    expect(loadedKindled.status).toBe('ok');
    if (loadedKindled.status === 'ok') {
      expect(stateHash(loadedKindled.data.state)).toBe(stateHash(f1Kindled));
    }

    // 7c. Round-trip single-peak relay save (h0 banked to embers, h1 kindled, bankedHearthId in event)
    const positioned1: RunState = {
      ...f1Kindled,
      dungeon: {
        ...f1Kindled.dungeon,
        playerPos: approach1.from,
      },
    };
    const f1Relayed = step(deepFreeze(positioned1), { type: 'move', dir: approach1.dir }, CONTENT_PACK);
    expect(f1Relayed.floorTheme?.courtyardHearths?.find((h) => h.id === h0.id)?.state).toBe('embers');
    expect(f1Relayed.floorTheme?.courtyardHearths?.find((h) => h.id === h1.id)?.state).toBe('kindled');
    expect(saveRunState(f1Relayed, storage)).toEqual({ ok: true });
    const loadedRelayed = loadRunSave(storage);
    expect(loadedRelayed.status).toBe('ok');
    if (loadedRelayed.status === 'ok') {
      expect(stateHash(loadedRelayed.data.state)).toBe(stateHash(f1Relayed));
    }

    // 7d. Round-trip naturally expired embers save (after 8 ticks)
    let f1Embers = f1Kindled;
    for (let i = 0; i < COURTYARD_HEARTH_KINDLED_TURNS; i += 1) {
      f1Embers = step(deepFreeze(f1Embers), { type: 'wait' }, CONTENT_PACK);
    }
    expect(f1Embers.floorTheme?.courtyardHearths?.find((h) => h.id === h0.id)?.state).toBe('embers');
    expect(saveRunState(f1Embers, storage)).toEqual({ ok: true });
    const loadedEmbers = loadRunSave(storage);
    expect(loadedEmbers.status).toBe('ok');
    if (loadedEmbers.status === 'ok') {
      expect(stateHash(loadedEmbers.data.state)).toBe(stateHash(f1Embers));
    }

    // 7e. Legacy 1F save omitting courtyardHearths MUST load cleanly AND step cleanly
    const legacy1FSave: RunState = {
      ...f1Dim,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 0,
      },
    };
    const loadedLegacy = writeWrappedState(storage, legacy1FSave);
    expect(loadedLegacy.status).toBe('ok');
    if (loadedLegacy.status === 'ok') {
      const steppedLegacy = step(deepFreeze(loadedLegacy.data.state), { type: 'wait' }, CONTENT_PACK);
      expect(steppedLegacy.floorTheme).toEqual({ ruleId: 'standard_lantern', turn: 1 });
    }

    // 7f. Tampered / corrupted courtyardHearths & courtyard_hearth_kindled payloads MUST be rejected cleanly
    const f2 = descendToFloor(f1Dim, 2);
    const wallIdx = f1Dim.dungeon.tiles.findIndex((t) => t === 'wall');
    const wallPos: Point = {
      x: wallIdx % f1Dim.dungeon.width,
      y: Math.floor(wallIdx / f1Dim.dungeon.width),
    };
    const spawnRoom = f1Dim.dungeon.rooms.find((r) => r.kind === 'spawn')!;
    const kindleEv = f1Kindled.lastEvents.find((ev) => ev.type === 'courtyard_hearth_kindled')! as Extract<
      SimEvent,
      { readonly type: 'courtyard_hearth_kindled' }
    >;

    const tamperedCases: readonly { readonly label: string; readonly state: unknown }[] = [
      {
        label: 'courtyardHearths on 2F',
        state: { ...f2, floorTheme: { ...f2.floorTheme!, courtyardHearths: [h0] } },
      },
      {
        label: 'courtyardHearths non-array',
        state: { ...f1Dim, floorTheme: { ...f1Dim.floorTheme!, courtyardHearths: {} } },
      },
      {
        label: 'courtyardHearths empty array',
        state: { ...f1Dim, floorTheme: { ...f1Dim.floorTheme!, courtyardHearths: [] } },
      },
      {
        label: 'courtyardHearths > 3 (4 entries)',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: Array.from({ length: 4 }, (_, i) => ({
              ...h0,
              id: `forged_h_${i}`,
            })),
          },
        },
      },
      {
        label: '2 kindled hearths simultaneously (violates single-peak invariant)',
        state: {
          ...f1Relayed,
          floorTheme: {
            ...f1Relayed.floorTheme!,
            courtyardHearths: hearths.map((h) =>
              h.id === h0.id || h.id === h1.id
                ? { ...h, state: 'kindled' as const, turnsRemaining: 6 }
                : h,
            ),
          },
        },
      },
      {
        label: 'invalid hearth state',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, state: 'lit' }],
          },
        },
      },
      {
        label: 'kindled hearth with turnsRemaining = 0',
        state: {
          ...f1Kindled,
          floorTheme: {
            ...f1Kindled.floorTheme!,
            courtyardHearths: hearths.map((h) =>
              h.id === h0.id ? { ...h, state: 'kindled' as const, turnsRemaining: 0 } : h,
            ),
          },
        },
      },
      {
        label: 'kindled hearth with turnsRemaining = -1',
        state: {
          ...f1Kindled,
          floorTheme: {
            ...f1Kindled.floorTheme!,
            courtyardHearths: hearths.map((h) =>
              h.id === h0.id ? { ...h, state: 'kindled' as const, turnsRemaining: -1 } : h,
            ),
          },
        },
      },
      {
        label: 'kindled hearth with turnsRemaining = 9 (> 8)',
        state: {
          ...f1Kindled,
          floorTheme: {
            ...f1Kindled.floorTheme!,
            courtyardHearths: hearths.map((h) =>
              h.id === h0.id ? { ...h, state: 'kindled' as const, turnsRemaining: 9 } : h,
            ),
          },
        },
      },
      {
        label: 'kindled hearth with float turnsRemaining',
        state: {
          ...f1Kindled,
          floorTheme: {
            ...f1Kindled.floorTheme!,
            courtyardHearths: hearths.map((h) =>
              h.id === h0.id ? { ...h, state: 'kindled' as const, turnsRemaining: 4.5 } : h,
            ),
          },
        },
      },
      {
        label: 'dim hearth with turnsRemaining > 0',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, state: 'dim' as const, turnsRemaining: 2 }],
          },
        },
      },
      {
        label: 'embers hearth with turnsRemaining > 0',
        state: {
          ...f1Embers,
          floorTheme: {
            ...f1Embers.floorTheme!,
            courtyardHearths: f1Embers.floorTheme!.courtyardHearths!.map((h) =>
              h.id === h0.id ? { ...h, state: 'embers' as const, turnsRemaining: 1 } : h,
            ),
          },
        },
      },
      {
        label: 'hearth with forged kindledRadius = 9',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, kindledRadius: 9 }],
          },
        },
      },
      {
        label: 'hearth with forged emberRadius = 4',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, emberRadius: 4 }],
          },
        },
      },
      {
        label: 'hearth with OOB coords',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, pos: { x: f1Dim.dungeon.width + 5, y: 1 } }],
          },
        },
      },
      {
        label: 'hearth placed on wall tile',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, pos: wallPos }],
          },
        },
      },
      {
        label: 'hearth placed inside spawn room',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, pos: spawnRoom.center, roomId: spawnRoom.id }],
          },
        },
      },
      {
        label: 'hearth overlapping stairs tile',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, pos: { ...f1Dim.dungeon.stairsPos } }],
          },
        },
      },
      {
        label: 'hearth with extra forged key',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [{ ...h0, extraCheat: true }],
          },
        },
      },
      {
        label: 'duplicate hearth IDs',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [h0, { ...h1, id: h0.id }],
          },
        },
      },
      {
        label: 'duplicate hearth coordinates',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [h0, { ...h1, pos: { ...h0.pos } }],
          },
        },
      },
      {
        label: 'duplicate hearth roomId',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            courtyardHearths: [h0, { ...h1, roomId: h0.roomId }],
          },
        },
      },
      {
        label: 'Turn-0 kindled hearth cheat',
        state: {
          ...f1Dim,
          floorTheme: {
            ...f1Dim.floorTheme!,
            turn: 0,
            courtyardHearths: hearths.map((h) =>
              h.id === h0.id ? { ...h, state: 'kindled' as const, turnsRemaining: 8 } : h,
            ),
          },
        },
      },
      {
        label: 'Premature embers at turn=8 with 0 kindled hearths (must be >= 9)',
        state: {
          ...f1Dim,
          stats: { ...f1Dim.stats, stepsTaken: 8 },
          floorTheme: {
            ...f1Dim.floorTheme!,
            turn: 8,
            courtyardHearths: hearths.map((h) =>
              h.id === h0.id ? { ...h, state: 'embers' as const, turnsRemaining: 0 } : h,
            ),
          },
        },
      },
      {
        label: 'courtyard_hearth_kindled event on 2F',
        state: {
          ...f2,
          lastEvents: [kindleEv],
        },
      },
      {
        label: 'courtyard_hearth_kindled event with forged bankedHearthId pointing to dim hearth',
        state: {
          ...f1Kindled,
          lastEvents: [
            ...f1Kindled.lastEvents.filter((e) => e.type !== 'courtyard_hearth_kindled'),
            {
              ...kindleEv,
              bankedHearthId: h1.id,
            },
          ],
        },
      },
      {
        label: 'courtyard_hearth_kindled event with unknown revealedCrackedWallIds',
        state: {
          ...f1Kindled,
          lastEvents: [
            ...f1Kindled.lastEvents.filter((e) => e.type !== 'courtyard_hearth_kindled'),
            {
              ...kindleEv,
              revealedCrackedWallIds: ['forged_secret_999'],
            },
          ],
        },
      },
    ];

    for (const tc of tamperedCases) {
      expect(writeWrappedState(storage, tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('8. Deterministic replay across kindling, single-peak relay, and 8-turn ember decay produces bit-identical stateHash stream and preserves sim purity', () => {
    const runReplay = (): readonly string[] => {
      const f1 = create1FThemedRun(20261438);
      const hearths = f1.floorTheme!.courtyardHearths!;
      const h0 = hearths[0]!;
      const h1 = hearths[1]!;
      const approach0 = findAdjacentApproachTo(f1, h0.pos);
      const approach1 = findAdjacentApproachTo(f1, h1.pos);
      let s: RunState = {
        ...f1,
        dungeon: {
          ...f1.dungeon,
          playerPos: approach0.from,
          encounters: f1.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      };
      const hashes: string[] = [stateHash(s)];
      s = step(deepFreeze(s), { type: 'move', dir: approach0.dir }, CONTENT_PACK);
      hashes.push(stateHash(s));
      s = step(deepFreeze(s), { type: 'wait' }, CONTENT_PACK);
      hashes.push(stateHash(s));
      s = {
        ...s,
        dungeon: {
          ...s.dungeon,
          playerPos: approach1.from,
        },
      };
      s = step(deepFreeze(s), { type: 'move', dir: approach1.dir }, CONTENT_PACK);
      hashes.push(stateHash(s));
      for (let i = 0; i < COURTYARD_HEARTH_KINDLED_TURNS; i += 1) {
        s = step(deepFreeze(s), { type: 'wait' }, CONTENT_PACK);
        hashes.push(stateHash(s));
      }
      return hashes;
    };

    const traceA = runReplay();
    const traceB = runReplay();
    expect(traceA).toEqual(traceB);
    expect(new Set(traceA).size).toBe(traceA.length);

    // Sim kernel purity check on touched sim files
    for (const relPath of ['src/sim/types.ts', 'src/sim/index.ts']) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(src).not.toMatch(/Math\.random\b|Date\.now\b|localeCompare\b|\bwindow\b|\bdocument\b|phaser|\.\.\/data/i);
      expect(src).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it('9. Kindling a hearth near an unrevealed secret room exposes crackedWallPos via revealedCrackedWallIds with 0 interior chamber leaks and round-trips through storage', () => {
    // Find a 1F seed where a hearth's radius-5 LOS illuminates an unrevealed secret room's crackedWallPos
    let matchedState: RunState | null = null;
    let matchedHearth: CourtyardHearthNode | null = null;
    let matchedSecretId: string | null = null;

    for (let seed = 20261500; seed < 20261900 && matchedState === null; seed += 1) {
      const candidate = create1FThemedRun(seed);
      const hearths = candidate.floorTheme?.courtyardHearths ?? [];
      const secrets = candidate.dungeon.secretRooms ?? [];
      if (secrets.length === 0 || hearths.length === 0) continue;
      for (const h of hearths) {
        const hearthVis = computeVisible(
          candidate.dungeon.width,
          candidate.dungeon.height,
          candidate.dungeon.tiles,
          h.pos,
          COURTYARD_HEARTH_KINDLED_RADIUS,
        );
        for (const sr of secrets) {
          if (sr.revealed) continue;
          const cwIdx = sr.crackedWallPos.y * candidate.dungeon.width + sr.crackedWallPos.x;
          if (hearthVis[cwIdx] === true) {
            matchedState = candidate;
            matchedHearth = h;
            matchedSecretId = sr.id;
            break;
          }
        }
        if (matchedState !== null) break;
      }
    }

    expect(matchedState).not.toBeNull();
    expect(matchedHearth).not.toBeNull();
    expect(matchedSecretId).not.toBeNull();

    const base = matchedState!;
    const hearth = matchedHearth!;
    const secret = base.dungeon.secretRooms!.find((sr) => sr.id === matchedSecretId)!;
    const approach = findAdjacentApproachTo(base, hearth.pos);

    const ready: RunState = deepFreeze({
      ...base,
      dungeon: {
        ...base.dungeon,
        playerPos: approach.from,
        visionRadius: 3,
        encounters: base.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    const afterKindle = step(ready, { type: 'move', dir: approach.dir }, CONTENT_PACK);
    const kindleEv = afterKindle.lastEvents.find((ev) => ev.type === 'courtyard_hearth_kindled');
    expect(kindleEv).toBeDefined();
    if (kindleEv?.type === 'courtyard_hearth_kindled') {
      expect(kindleEv.revealedCrackedWallIds).toContain(secret.id);
    }

    // Main-side crackedWallPos is visible & explored, while secret interior chamber stays strictly masked (visible=false)
    const width = afterKindle.dungeon.width;
    const cwIdx = secret.crackedWallPos.y * width + secret.crackedWallPos.x;
    expect(afterKindle.dungeon.visible[cwIdx]).toBe(true);
    expect(afterKindle.dungeon.explored[cwIdx]).toBe(true);
    expect(afterKindle.dungeon.visible[secret.pos.y * width + secret.pos.x]).toBe(false);
    for (const ct of secret.chamberTiles) {
      expect(afterKindle.dungeon.visible[ct.y * width + ct.x]).toBe(false);
    }

    // Save/load round-trip preserves exact stateHash with non-empty revealedCrackedWallIds
    const storage = createMemoryStorage();
    expect(saveRunState(afterKindle, storage)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(afterKindle));
    }
  });

  it('10. [R2 P1-2] handles sparse/null-padded AND huge-length (100_000_000) courtyardHearths in O(1) without hang/OOM across move, wait, interact, choose_altar, battle return, and saveRunState', () => {
    const f1 = create1FThemedRun(20261441);
    const h0 = f1.floorTheme!.courtyardHearths![0]!;
    const approach = findAdjacentApproachTo(f1, h0.pos);
    const quietBase: RunState = {
      ...f1,
      dungeon: {
        ...f1.dungeon,
        playerPos: approach.from,
        encounters: f1.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };

    // 10a. Small sparse & null/undefined-padded courtyardHearths still kindles cleanly with deterministic stateHash
    const sparseArr: CourtyardHearthNode[] = [];
    sparseArr[0] = null as unknown as CourtyardHearthNode;
    sparseArr[1] = undefined as unknown as CourtyardHearthNode;
    sparseArr[3] = h0;
    const withSparseMove: RunState = {
      ...quietBase,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 0,
        courtyardHearths: sparseArr,
      },
    };
    const afterSparseMove = step(withSparseMove, { type: 'move', dir: approach.dir }, CONTENT_PACK);
    expect(afterSparseMove.lastEvents.some((ev) => ev.type === 'courtyard_hearth_kindled')).toBe(
      true,
    );
    expect(() => stateHash(afterSparseMove)).not.toThrow();

    const withSparseInteract: RunState = {
      ...withSparseMove,
      dungeon: { ...withSparseMove.dungeon, playerPos: { ...h0.pos } },
    };
    const afterSparseInteract = step(withSparseInteract, { type: 'interact' }, CONTENT_PACK);
    expect(afterSparseInteract.lastEvents.some((ev) => ev.type === 'courtyard_hearth_kindled')).toBe(
      true,
    );
    expect(() => stateHash(afterSparseInteract)).not.toThrow();

    // 10b. Hostile huge-length Proxy (length = 100_000_000) MUST fail closed in O(1) with 0 element reads!
    let hostileIndexReads = 0;
    const hostileHugeProxy = new Proxy([] as CourtyardHearthNode[], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          return 100_000_000;
        }
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          hostileIndexReads += 1;
          if (hostileIndexReads > 128) {
            throw new Error('unbounded-huge-courtyardHearths-scan');
          }
          return undefined;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const withHostileHuge: RunState = {
      ...quietBase,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 0,
        courtyardHearths: hostileHugeProxy,
      },
    };

    expect(() => step(withHostileHuge, { type: 'move', dir: approach.dir }, CONTENT_PACK)).not.toThrow();
    expect(() => step(withHostileHuge, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(() => step(withHostileHuge, { type: 'interact' }, CONTENT_PACK)).not.toThrow();

    // sight_pact choose_altar with huge courtyardHearths
    const altarId = 'altar_r143_huge_sight';
    const withHugeAltar: RunState = {
      ...withHostileHuge,
      altarMode: true,
      pendingAltarId: altarId,
      dungeon: {
        ...withHostileHuge.dungeon,
        altars: [
          {
            id: altarId,
            pos: { ...withHostileHuge.dungeon.playerPos },
            kind: 'sight_pact',
            used: false,
            hpCostPct: 10,
          },
        ],
      },
    };
    expect(() =>
      step(withHugeAltar, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK),
    ).not.toThrow();

    // Battle return with huge courtyardHearths (instant-KO elite trial or battle victory)
    const trialId = 'trial_r143_huge';
    const instantKoSkill = {
      ...CONTENT_PACK.skills[0]!,
      id: 'skill_r143_huge_ko',
      trigger: 'on_enter' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 9999,
      cost: { type: 'none' as const, amount: 0 },
    };
    const customPack = { ...CONTENT_PACK, skills: [...CONTENT_PACK.skills, instantKoSkill] };
    const withHugeTrial: RunState = {
      ...withHostileHuge,
      eliteTrialMode: true,
      pendingEliteTrialId: trialId,
      party: {
        ...withHostileHuge.party,
        members: withHostileHuge.party.members.map((m, idx) =>
          idx === withHostileHuge.party.activeIndex ? { ...m, atk: 500, skillIds: [instantKoSkill.id] } : m,
        ),
      },
      dungeon: {
        ...withHostileHuge.dungeon,
        eliteTrials: [
          {
            id: trialId,
            pos: { ...withHostileHuge.dungeon.playerPos },
            kind: 'echo_duel',
            rewardKind: 'rare_relic',
            resolved: false,
          },
        ],
      },
    };
    expect(() =>
      step(withHugeTrial, { type: 'choose_elite_trial', choice: 'accept' }, customPack),
    ).not.toThrow();

    expect(hostileIndexReads).toBe(0);

    // Real plain sparse JS array with length = 100_000_000 completes cleanly in O(1) across step & saveRunState
    const realHuge: CourtyardHearthNode[] = [];
    realHuge.length = 100_000_000;
    const withRealHuge: RunState = {
      ...quietBase,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 0,
        courtyardHearths: realHuge,
      },
    };
    const startMs = Date.now();
    expect(() => step(withRealHuge, { type: 'move', dir: approach.dir }, CONTENT_PACK)).not.toThrow();
    expect(() => step(withRealHuge, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(() => step(withRealHuge, { type: 'interact' }, CONTENT_PACK)).not.toThrow();
    const storage = createMemoryStorage();
    expect(saveRunState(withRealHuge, storage)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(Date.now() - startMs).toBeLessThan(2000);
  });

  it('11. [R2 P1-1] enforces single-read fail-closed safety on flipping & throwing getters (floorTheme, courtyardHearths, h.pos, sibling h.id, revoked Proxy) across step() and saveRunState()', () => {
    const f1 = create1FThemedRun(20261442);
    const h0 = f1.floorTheme!.courtyardHearths![0]!;
    const h1 = f1.floorTheme!.courtyardHearths![1]!;
    const approach = findAdjacentApproachTo(f1, h0.pos);
    const quietBase: RunState = {
      ...f1,
      dungeon: {
        ...f1.dungeon,
        playerPos: approach.from,
        encounters: f1.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };

    // 11a. Flipping getter on state.floorTheme (read 1 -> valid 1F theme, read 2+ -> THROWS!)
    for (const action of ['move', 'wait', 'interact', 'choose_altar', 'battle_return'] as const) {
      let floorThemeReads = 0;
      const validTheme = {
        ruleId: 'standard_lantern' as const,
        turn: 0,
        courtyardHearths: f1.floorTheme!.courtyardHearths!,
      };
      let candidate: RunState = { ...quietBase };
      let pack = CONTENT_PACK;
      if (action === 'interact') {
        candidate = { ...quietBase, dungeon: { ...quietBase.dungeon, playerPos: { ...h0.pos } } };
      } else if (action === 'choose_altar') {
        const altarId = 'altar_r143_flip';
        candidate = {
          ...quietBase,
          altarMode: true,
          pendingAltarId: altarId,
          dungeon: {
            ...quietBase.dungeon,
            altars: [
              {
                id: altarId,
                pos: { ...quietBase.dungeon.playerPos },
                kind: 'sight_pact',
                used: false,
                hpCostPct: 10,
              },
            ],
          },
        };
      } else if (action === 'battle_return') {
        const trialId = 'trial_r143_flip';
        const koSkill = {
          ...CONTENT_PACK.skills[0]!,
          id: 'skill_r143_flip_ko',
          trigger: 'on_enter' as const,
          target: 'enemy_all' as const,
          effect: 'damage' as const,
          power: 9999,
          cost: { type: 'none' as const, amount: 0 },
        };
        pack = { ...CONTENT_PACK, skills: [...CONTENT_PACK.skills, koSkill] };
        candidate = {
          ...quietBase,
          eliteTrialMode: true,
          pendingEliteTrialId: trialId,
          party: {
            ...quietBase.party,
            members: quietBase.party.members.map((m, idx) =>
              idx === quietBase.party.activeIndex ? { ...m, atk: 500, skillIds: [koSkill.id] } : m,
            ),
          },
          dungeon: {
            ...quietBase.dungeon,
            eliteTrials: [
              {
                id: trialId,
                pos: { ...quietBase.dungeon.playerPos },
                kind: 'echo_duel',
                rewardKind: 'rare_relic',
                resolved: false,
              },
            ],
          },
        };
      }
      Object.defineProperty(candidate, 'floorTheme', {
        enumerable: true,
        configurable: true,
        get() {
          floorThemeReads += 1;
          if (floorThemeReads === 1) {
            return validTheme;
          }
          throw new Error(`second read of state.floorTheme on ${action}`);
        },
      });

      let next!: RunState;
      expect(() => {
        if (action === 'move') {
          next = step(candidate, { type: 'move', dir: approach.dir }, pack);
        } else if (action === 'wait') {
          next = step(candidate, { type: 'wait' }, pack);
        } else if (action === 'interact') {
          next = step(candidate, { type: 'interact' }, pack);
        } else if (action === 'choose_altar') {
          next = step(candidate, { type: 'choose_altar', choice: 'offer' }, pack);
        } else {
          next = step(candidate, { type: 'choose_elite_trial', choice: 'accept' }, pack);
        }
      }, `flipping state.floorTheme on ${action} must not throw`).not.toThrow();
      expect(floorThemeReads, `state.floorTheme read count on ${action}`).toBe(1);
      expect(() => stateHash(next)).not.toThrow();
    }

    // 11b. Always-throwing getter on state.floorTheme & floorTheme.courtyardHearths across move/wait/interact/saveRunState
    const throwingThemeState: RunState = { ...quietBase };
    Object.defineProperty(throwingThemeState, 'floorTheme', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('floorTheme getter boom');
      },
    });
    expect(() => step(throwingThemeState, { type: 'move', dir: approach.dir }, CONTENT_PACK)).not.toThrow();
    expect(() => step(throwingThemeState, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(() => step(throwingThemeState, { type: 'interact' }, CONTENT_PACK)).not.toThrow();
    const storage = createMemoryStorage();
    expect(saveRunState(throwingThemeState, storage)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    // 11c. Flipping getter on floorTheme.courtyardHearths (read 1 -> [h0, h1], read 2+ -> THROWS!) on interact & move
    for (const mode of ['move', 'interact'] as const) {
      let hearthsReads = 0;
      const flippingTheme: Record<string, unknown> = {
        ruleId: 'standard_lantern',
        turn: 0,
      };
      Object.defineProperty(flippingTheme, 'courtyardHearths', {
        enumerable: true,
        configurable: true,
        get() {
          hearthsReads += 1;
          if (hearthsReads === 1) {
            return [h0, h1];
          }
          throw new Error(`second read of courtyardHearths on ${mode}`);
        },
      });
      const stateWithFlipHearths: RunState = {
        ...quietBase,
        dungeon: {
          ...quietBase.dungeon,
          playerPos: mode === 'interact' ? { ...h0.pos } : approach.from,
        },
        floorTheme: flippingTheme as unknown as RunState['floorTheme'],
      };
      let next!: RunState;
      expect(() => {
        next =
          mode === 'move'
            ? step(stateWithFlipHearths, { type: 'move', dir: approach.dir }, CONTENT_PACK)
            : step(stateWithFlipHearths, { type: 'interact' }, CONTENT_PACK);
      }, `flipping courtyardHearths on ${mode} must not throw`).not.toThrow();
      expect(hearthsReads, `courtyardHearths read count on ${mode}`).toBe(1);
      expect(next.lastEvents.some((ev) => ev.type === 'courtyard_hearth_kindled')).toBe(true);
    }

    // 11d. Flipping getter on h0.pos AND throwing sibling h.id / revoked Proxy sibling in courtyardHearths
    let posReads = 0;
    const flippingPosH0: Record<string, unknown> = { ...h0 };
    Object.defineProperty(flippingPosH0, 'pos', {
      enumerable: true,
      configurable: true,
      get() {
        posReads += 1;
        if (posReads === 1) {
          return { x: h0.pos.x, y: h0.pos.y };
        }
        throw new Error('second read of h0.pos');
      },
    });
    const throwingSibling: Record<string, unknown> = { ...h1 };
    Object.defineProperty(throwingSibling, 'id', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('sibling h.id getter boom');
      },
    });
    const revokedSibling = Proxy.revocable(h1, {});
    revokedSibling.revoke();

    const hostileSiblingsInteract: RunState = {
      ...quietBase,
      dungeon: {
        ...quietBase.dungeon,
        playerPos: { ...h0.pos },
      },
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 0,
        courtyardHearths: [
          revokedSibling.proxy,
          throwingSibling as unknown as CourtyardHearthNode,
          flippingPosH0 as unknown as CourtyardHearthNode,
        ],
      },
    };
    let afterHostileSiblings!: RunState;
    expect(() => {
      afterHostileSiblings = step(hostileSiblingsInteract, { type: 'interact' }, CONTENT_PACK);
    }, 'revoked Proxy + throwing sibling id + flipping h0.pos must not throw').not.toThrow();
    expect(posReads).toBe(1);
    expect(
      afterHostileSiblings.lastEvents.some((ev) => ev.type === 'courtyard_hearth_kindled'),
    ).toBe(true);
    expect(() => stateHash(afterHostileSiblings)).not.toThrow();

    // saveRunState rejects revoked Proxy / throwing sibling inside courtyardHearths fail-closed
    expect(saveRunState(hostileSiblingsInteract, storage)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
  });

  it('12. [R2 P1/P2] rejects __proto__ own keys inside floorTheme/courtyardHearths in saveRunState/loadRunSave and rejects -0 turnsRemaining on dim/embers hearths', () => {
    const storage = createMemoryStorage();
    const f1Dim = create1FThemedRun(20261443);
    const h0 = f1Dim.floorTheme!.courtyardHearths![0]!;
    const approach = findAdjacentApproachTo(f1Dim, h0.pos);

    // 12a. __proto__ own key inside floorTheme and inside a courtyardHearth entry MUST be rejected by saveRunState & loadRunSave
    const protoTheme = JSON.parse(
      JSON.stringify(f1Dim.floorTheme),
    ) as Record<string, unknown>;
    Object.defineProperty(protoTheme, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const withProtoTheme: RunState = {
      ...f1Dim,
      floorTheme: protoTheme as unknown as RunState['floorTheme'],
    };
    expect(saveRunState(withProtoTheme, storage)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    const protoHearth = JSON.parse(JSON.stringify(h0)) as Record<string, unknown>;
    Object.defineProperty(protoHearth, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const withProtoHearth: RunState = {
      ...f1Dim,
      floorTheme: {
        ...f1Dim.floorTheme!,
        courtyardHearths: [protoHearth as unknown as CourtyardHearthNode],
      },
    };
    expect(saveRunState(withProtoHearth, storage)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    // JSON raw payload with "__proto__" inside floorTheme / courtyardHearths rejected by loadRunSave
    const validRaw = JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1700000000000,
      stateHash: stateHash(f1Dim),
      state: f1Dim,
    });
    const injectedThemeProto = validRaw.replace(
      '"ruleId":"standard_lantern"',
      '"__proto__":{"polluted":true},"ruleId":"standard_lantern"',
    );
    storage.map.clear();
    storage.setItem(RUN_STORAGE_KEY, injectedThemeProto);
    const loadedThemeProto = loadRunSave(storage);
    expect(loadedThemeProto.status).toBe('corrupted');

    const injectedHearthProto = validRaw.replace(
      `"id":"${h0.id}"`,
      `"__proto__":{"polluted":true},"id":"${h0.id}"`,
    );
    storage.map.clear();
    storage.setItem(RUN_STORAGE_KEY, injectedHearthProto);
    const loadedHearthProto = loadRunSave(storage);
    expect(loadedHearthProto.status).toBe('corrupted');

    // 12b. [P2-1] JSON save with "turnsRemaining": -0 on 'dim' AND 'embers' hearths MUST be rejected by loadRunSave!
    const dimNegZeroRaw = JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1700000000000,
      stateHash: stateHash(f1Dim),
      state: f1Dim,
    }).replace(
      `"id":"${h0.id}","pos":{"x":${h0.pos.x},"y":${h0.pos.y}},"roomId":${h0.roomId},"state":"dim","turnsRemaining":0`,
      `"id":"${h0.id}","pos":{"x":${h0.pos.x},"y":${h0.pos.y}},"roomId":${h0.roomId},"state":"dim","turnsRemaining":-0`,
    );
    expect(dimNegZeroRaw).toContain('"turnsRemaining":-0');
    storage.map.clear();
    storage.setItem(RUN_STORAGE_KEY, dimNegZeroRaw);
    expect(loadRunSave(storage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Also test 'embers' hearth with "turnsRemaining": -0
    let f1Embers: RunState = {
      ...f1Dim,
      dungeon: {
        ...f1Dim.dungeon,
        playerPos: approach.from,
        encounters: f1Dim.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    f1Embers = step(deepFreeze(f1Embers), { type: 'move', dir: approach.dir }, CONTENT_PACK);
    for (let i = 0; i < COURTYARD_HEARTH_KINDLED_TURNS; i += 1) {
      f1Embers = step(deepFreeze(f1Embers), { type: 'wait' }, CONTENT_PACK);
    }
    const embersNegZeroRaw = JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1700000000000,
      stateHash: stateHash(f1Embers),
      state: f1Embers,
    }).replace(
      `"id":"${h0.id}","pos":{"x":${h0.pos.x},"y":${h0.pos.y}},"roomId":${h0.roomId},"state":"embers","turnsRemaining":0`,
      `"id":"${h0.id}","pos":{"x":${h0.pos.x},"y":${h0.pos.y}},"roomId":${h0.roomId},"state":"embers","turnsRemaining":-0`,
    );
    expect(embersNegZeroRaw).toContain('"turnsRemaining":-0');
    storage.map.clear();
    storage.setItem(RUN_STORAGE_KEY, embersNegZeroRaw);
    expect(loadRunSave(storage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Also verify in-memory saveRunState rejects -0 turnsRemaining on dim & embers hearths
    const dimNegZeroMem: RunState = {
      ...f1Dim,
      floorTheme: {
        ...f1Dim.floorTheme!,
        courtyardHearths: f1Dim.floorTheme!.courtyardHearths!.map((h) =>
          h.id === h0.id ? { ...h, turnsRemaining: -0 } : h,
        ),
      },
    };
    expect(saveRunState(dimNegZeroMem, storage)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
  });

  it('13. [R3 R2-P1-1 & R2-P2-1] prevents __proto__ prototype mutation in cloneRunStateWithOverrides and snapshots throwing floorTheme before sanitizeExplorePartyState', () => {
    const f1 = create1FThemedRun(20261444, { battleRewardMode: false });
    const h0 = f1.floorTheme!.courtyardHearths![0]!;
    const approach = findAdjacentApproachTo(f1, h0.pos);

    // 13a. [R2-P1-1] Own enumerable '__proto__' on state in snapshotStateFloorThemeOnce (step with getter floorTheme)
    const stateWithProtoAndGetter: RunState = {
      ...f1,
      dungeon: {
        ...f1.dungeon,
        playerPos: approach.from,
        encounters: f1.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const validTheme = f1.floorTheme!;
    Object.defineProperty(stateWithProtoAndGetter, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(stateWithProtoAndGetter, 'floorTheme', {
      enumerable: true,
      configurable: true,
      get() {
        return validTheme;
      },
    });
    const afterGetterMove = step(
      stateWithProtoAndGetter,
      { type: 'move', dir: approach.dir },
      CONTENT_PACK,
    );
    expect(Object.getPrototypeOf(afterGetterMove)).toBe(Object.prototype);
    expect('polluted' in afterGetterMove).toBe(false);
    expect(() => stateHash(afterGetterMove)).not.toThrow();

    // 13b. [R2-P1-1] Own enumerable '__proto__' on state in refreshSteleBrazierVisibilityOnExploreReturn (battle return with battleRewardMode: false & kindled hearth far from trial)
    let trialState: RunState | null = null;
    let farHearth: CourtyardHearthNode | null = null;
    let trialId: string | null = null;
    for (let seed = 20261440; seed < 20261520 && trialState === null; seed += 1) {
      const cand = create1FThemedRun(seed, { battleRewardMode: false });
      const hs = cand.floorTheme?.courtyardHearths ?? [];
      const ts = cand.dungeon.eliteTrials ?? [];
      for (const t of ts) {
        if (t.resolved) continue;
        for (const h of hs) {
          if (Math.abs(h.pos.x - t.pos.x) + Math.abs(h.pos.y - t.pos.y) >= 10) {
            trialState = cand;
            farHearth = h;
            trialId = t.id;
            break;
          }
        }
        if (trialState !== null) break;
      }
    }
    expect(trialState).not.toBeNull();
    const baseTrial = trialState!;
    const matchedTrial = baseTrial.dungeon.eliteTrials!.find((t) => t.id === trialId)!;
    const customVisionRelic = {
      ...CONTENT_PACK.relics.find((r) => r.id === 'relic_night_lantern')!,
      id: 'relic_r143_r3_sight',
      rarity: 'rare' as const,
      dungeonMod: { visionRadiusDelta: 1 },
    };
    const koSkill = {
      ...CONTENT_PACK.skills[0]!,
      id: 'skill_r143_r3_ko',
      trigger: 'on_enter' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 9999,
      cost: { type: 'none' as const, amount: 0 },
    };
    const customPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, koSkill],
      relics: [customVisionRelic],
    };
    const protoBattleReturnState: RunState = {
      ...baseTrial,
      battleRewardMode: undefined,
      pendingEliteTrialId: matchedTrial.id,
      relics: [],
      party: {
        ...baseTrial.party,
        members: baseTrial.party.members.map((m, idx) =>
          idx === baseTrial.party.activeIndex ? { ...m, atk: 500, skillIds: [koSkill.id] } : m,
        ),
      },
      dungeon: {
        ...baseTrial.dungeon,
        playerPos: { ...matchedTrial.pos },
        visionRadius: 7,
        eliteTrials: baseTrial.dungeon.eliteTrials!.map((t) =>
          t.id === matchedTrial.id ? { ...t, rewardKind: 'rare_relic' as const, resolved: false } : t,
        ),
      },
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 4,
        courtyardHearths: baseTrial.floorTheme!.courtyardHearths!.map((h) =>
          h.id === farHearth!.id ? { ...h, state: 'kindled' as const, turnsRemaining: 5 } : h,
        ),
      },
    };
    Object.defineProperty(protoBattleReturnState, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    const afterBattleReturn = step(
      protoBattleReturnState,
      { type: 'choose_elite_trial', choice: 'accept' },
      customPack,
    );
    expect(afterBattleReturn.phase).toBe('explore');
    expect(Object.getPrototypeOf(afterBattleReturn)).toBe(Object.prototype);
    expect('polluted' in afterBattleReturn).toBe(false);
    expect(() => stateHash(afterBattleReturn)).not.toThrow();
  });

  it('14. [R3 R2-P2-1] snapshots throwing floorTheme before sanitizeExplorePartyState when party.members[0].hp is NaN', () => {
    const f1 = create1FThemedRun(20261444, { battleRewardMode: false });
    const nanHpThrowingTheme: RunState = {
      ...f1,
      party: {
        ...f1.party,
        members: f1.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: Number.NaN } : m,
        ),
      },
      dungeon: {
        ...f1.dungeon,
        encounters: f1.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    Object.defineProperty(nanHpThrowingTheme, 'floorTheme', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('floorTheme getter triggered by sanitizeExplorePartyState');
      },
    });
    let afterNanWait!: RunState;
    expect(() => {
      afterNanWait = step(nanHpThrowingTheme, { type: 'wait' }, CONTENT_PACK);
    }).not.toThrow();
    expect(() => stateHash(afterNanWait)).not.toThrow();
  });
});
