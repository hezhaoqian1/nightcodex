import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  type HubRunLoadoutOptions,
} from '../src/save/progression';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type AltarChoice,
  type AltarKind,
  type AltarNode,
  type ContentPack,
  type Direction,
  type Input,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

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

function writeTamperedRun(
  storage: StorageLike,
  state: unknown,
  overrideHash?: string,
): void {
  const hash = overrideHash ?? stateHash(state as RunState);
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1_700_000_000_000,
      stateHash: hash,
      state,
    }),
  );
}

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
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
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    });
    state = step(ready, { type: 'descend' }, content);
  }
  return state;
}

/**
 * Places player on a walkable non-encounter neighbor of `target` (updating FOV cleanly)
 * and moves 1 tile onto `target` via real `step(state, { type: 'move', dir })`.
 */
function stepOntoTile(
  state: RunState,
  target: Point,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  const activeTraps = new Set(
    (state.dungeon.traps ?? [])
      .filter((t) => !t.triggered && !t.disarmed)
      .map((t) => `${String(t.pos.x)},${String(t.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const key = `${String(px)},${String(py)}`;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(key) || activeTraps.has(key)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    });
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'battle' ||
      (next.dungeon.playerPos.x === target.x && next.dungeon.playerPos.y === target.y)
    ) {
      return next;
    }
  }
  throw new Error(
    `Could not step onto tile (${String(target.x)}, ${String(target.y)}) on floor ${String(state.floor)}`,
  );
}

function findSeedWithAltarKind(
  targetKind: AltarKind,
  options?: {
    readonly floor?: number;
    readonly extraLoadout?: Partial<Parameters<typeof createRun>[1]>;
    readonly startSeed?: number;
  },
): { readonly seed: number; readonly state: RunState; readonly altar: AltarNode } {
  const floor = options?.floor ?? 1;
  const startSeed = options?.startSeed ?? 2000;
  for (let seed = startSeed; seed < startSeed + 600; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: Math.max(5, floor),
      altarMode: true,
      ...(options?.extraLoadout ?? {}),
    });
    const atFloor = floor > 1 ? descendToFloor(base, floor, CONTENT_PACK) : base;
    const altar = atFloor.dungeon.altars?.find((a) => !a.used && a.kind === targetKind);
    if (altar !== undefined) {
      return { seed, state: atFloor, altar };
    }
  }
  throw new Error(`No seed found with altar kind "${targetKind}" on floor ${String(floor)}`);
}

function findWalkableNeighborOf(state: RunState, origin: Point): { readonly dir: Direction; readonly pos: Point } {
  const { width, height, tiles, encounters } = state.dungeon;
  const occupied = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  for (const d of DIRS) {
    const nx = origin.x + d.dx;
    const ny = origin.y + d.dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (tiles[ny * width + nx] !== 'wall' && !occupied.has(`${String(nx)},${String(ny)}`)) {
      return { dir: d.dir, pos: { x: nx, y: ny } };
    }
  }
  throw new Error(`No open neighbor around (${String(origin.x)}, ${String(origin.y)})`);
}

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

describe('Opt-In Blood-Pact Altar Core Mode (altarMode)', () => {
  it('keeps strict runtime exports, zero default/false drift, zero RNG drift, and zero forbidden terms', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    for (let i = 0; i < 30; i += 1) {
      const seed = 7001 + i * 97;
      const defaultRun = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const explicitFalseRun = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        altarMode: false,
      });
      const altarRun = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        altarMode: true,
      });

      // Default vs explicit false: 100% bit-identical
      expect(stateHash(defaultRun)).toBe(stateHash(explicitFalseRun));
      expect(JSON.stringify(defaultRun)).toBe(JSON.stringify(explicitFalseRun));
      expect('altarMode' in defaultRun).toBe(false);
      expect('pendingAltarId' in defaultRun).toBe(false);
      expect('altars' in defaultRun.dungeon).toBe(false);
      expect(defaultRun.dungeon.rooms.some((r) => r.kind === 'altar')).toBe(false);
      expect('altarMode' in explicitFalseRun).toBe(false);
      expect('altars' in explicitFalseRun.dungeon).toBe(false);

      // Opt-in altarMode: true consumes ZERO extra RNG on createRun, descend, and restart
      expect(altarRun.altarMode).toBe(true);
      expect(Array.isArray(altarRun.dungeon.altars)).toBe(true);
      expect(altarRun.rngState).toEqual(defaultRun.rngState);

      const defaultF2 = descendToFloor(defaultRun, 2, CONTENT_PACK);
      const altarF2 = descendToFloor(altarRun, 2, CONTENT_PACK);
      expect(altarF2.altarMode).toBe(true);
      expect(Array.isArray(altarF2.dungeon.altars)).toBe(true);
      expect(altarF2.rngState).toEqual(defaultF2.rngState);

      const defaultRestart = step(defaultF2, { type: 'restart', seed: seed + 1 }, CONTENT_PACK);
      const altarRestart = step(altarF2, { type: 'restart', seed: seed + 1 }, CONTENT_PACK);
      expect(altarRestart.altarMode).toBe(true);
      expect('altarMode' in defaultRestart).toBe(false);
      expect(altarRestart.rngState).toEqual(defaultRestart.rngState);
    }

    // Zero forbidden terms in touched source/docs/test files
    const checkedFiles = [
      'src/sim/types.ts',
      'src/sim/index.ts',
      'src/save/progression.ts',
      'src/save/storage.ts',
      'docs/API.md',
      'tests/altar-core-and-save.test.ts',
    ];
    for (const rel of checkedFiles) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(content), `Forbidden term found in ${rel}`).toBeNull();
    }
  });

  it('opens pendingAltarId on entry, blocks explore inputs while pending, supports leave + re-enter, and prevents repeat offers', () => {
    const { state, altar } = findSeedWithAltarKind('vitality_pact', { startSeed: 3000 });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

    expect(entered.phase).toBe('explore');
    expect(entered.pendingAltarId).toBe(altar.id);
    expect(entered.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
    expect(entered.stats.stepsTaken).toBe(state.stats.stepsTaken + 1);

    const enterEv = entered.lastEvents.find((e) => e.type === 'altar_entered');
    expect(enterEv).toEqual({
      type: 'altar_entered',
      altarId: altar.id,
      kind: altar.kind,
      pos: altar.pos,
      hpCostPct: altar.hpCostPct,
    });

    // All explore/prompt inputs blocked while pendingAltarId is open
    const blockedInputs: readonly Input[] = [
      { type: 'move', dir: 'up' },
      { type: 'wait' },
      { type: 'interact' },
      { type: 'descend' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'choose_sanctuary', choice: 'leave' },
      { type: 'choose_vault', choice: 'leave' },
      { type: 'choose_reward', optionIndex: -1 },
    ];
    for (const input of blockedInputs) {
      const res = step(deepFreeze(entered), input, CONTENT_PACK);
      expect(res.tick).toBe(entered.tick + 1);
      expect(res.pendingAltarId).toBe(altar.id);
      expect(res.party).toEqual(entered.party);
      expect(res.dungeon).toEqual(entered.dungeon);
      expect(res.rngState).toEqual(entered.rngState);
      expect(res.lastEvents).toEqual([
        { type: 'action_ignored', inputType: input.type, reason: 'altar_choice_pending' },
      ]);
    }

    // Invalid choice value ignored cleanly without side effects
    const badChoice = step(
      deepFreeze(entered),
      { type: 'choose_altar', choice: 'bogus' as AltarChoice },
      CONTENT_PACK,
    );
    expect(badChoice.pendingAltarId).toBe(altar.id);
    expect(badChoice.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'invalid_altar_choice' },
    ]);

    // Restart still works while pendingAltarId is open and clears pendingAltarId while keeping altarMode
    const restarted = step(deepFreeze(entered), { type: 'restart', seed: 424242 }, CONTENT_PACK);
    expect(restarted.altarMode).toBe(true);
    expect('pendingAltarId' in restarted).toBe(false);
    expect(restarted.floor).toBe(1);

    // Choosing 'leave' clears pendingAltarId, keeps altar unused, pays 0 HP
    const left = step(deepFreeze(entered), { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
    expect('pendingAltarId' in left).toBe(false);
    expect(left.party).toEqual(entered.party);
    expect(left.stats.damageTaken).toBe(entered.stats.damageTaken);
    expect(left.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
    expect(left.lastEvents).toEqual([
      {
        type: 'altar_resolved',
        altarId: altar.id,
        kind: altar.kind,
        choice: 'leave',
        hpSacrificed: 0,
        effect: 'left',
      },
    ]);

    // Pressing 'interact' on the same unused altar tile reopens pendingAltarId
    const reopenedViaInteract = step(deepFreeze(left), { type: 'interact' }, CONTENT_PACK);
    expect(reopenedViaInteract.pendingAltarId).toBe(altar.id);
    expect(reopenedViaInteract.lastEvents).toEqual([
      {
        type: 'altar_entered',
        altarId: altar.id,
        kind: altar.kind,
        pos: altar.pos,
        hpCostPct: altar.hpCostPct,
      },
    ]);

    // Leaving, walking off, and walking back onto the unused altar also reopens pendingAltarId
    const leftAgain = step(
      deepFreeze(reopenedViaInteract),
      { type: 'choose_altar', choice: 'leave' },
      CONTENT_PACK,
    );
    const neighbor = findWalkableNeighborOf(leftAgain, altar.pos);
    const steppedOff = step(deepFreeze(leftAgain), { type: 'move', dir: neighbor.dir }, CONTENT_PACK);
    expect(steppedOff.phase).toBe('explore');
    expect('pendingAltarId' in steppedOff).toBe(false);
    const steppedBack = step(
      deepFreeze(steppedOff),
      { type: 'move', dir: oppositeDir(neighbor.dir) },
      CONTENT_PACK,
    );
    expect(steppedBack.pendingAltarId).toBe(altar.id);

    // Offering consumes the altar permanently
    const offered = step(deepFreeze(steppedBack), { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect('pendingAltarId' in offered).toBe(false);
    expect(offered.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(true);

    // Subsequent choose_altar is ignored
    const repeatChoice = step(
      deepFreeze(offered),
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    expect(repeatChoice.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'no_pending_altar' },
    ]);

    // Subsequent interact on the used altar emits normal 'interacted' and never reopens
    const interactUsed = step(deepFreeze(offered), { type: 'interact' }, CONTENT_PACK);
    expect('pendingAltarId' in interactUsed).toBe(false);
    expect(interactUsed.lastEvents).toEqual([
      { type: 'interacted', floor: offered.floor, pos: altar.pos },
    ]);
  });

  it('resolves vitality_pact with exact pure-integer sacrifice, +15% (min +4) maxHp, half-gain heal, +1 atk, leaving fainted members untouched', () => {
    const { state, altar } = findSeedWithAltarKind('vitality_pact', { startSeed: 4000 });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

    // Make member 2 fainted (hp: 0) to verify fainted members are skipped
    const prepared: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m, idx) =>
          idx === 2 ? { ...m, hp: 0 } : m,
        ),
      },
    });

    const m0 = prepared.party.members[0]!;
    const m1 = prepared.party.members[1]!;
    const m2 = prepared.party.members[2]!;

    const expectedLoss0 = Math.max(1, Math.floor((m0.maxHp * altar.hpCostPct) / 100));
    const expectedLoss1 = Math.max(1, Math.floor((m1.maxHp * altar.hpCostPct) / 100));
    const hpAfter0 = Math.max(1, m0.hp - expectedLoss0);
    const hpAfter1 = Math.max(1, m1.hp - expectedLoss1);
    const actualLoss0 = m0.hp - hpAfter0;
    const actualLoss1 = m1.hp - hpAfter1;
    const bonus0 = Math.max(4, Math.floor((m0.maxHp * 15) / 100));
    const bonus1 = Math.max(4, Math.floor((m1.maxHp * 15) / 100));

    const offered = step(prepared, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);

    expect(offered.rngState).toEqual(prepared.rngState);
    expect(offered.stats.damageTaken).toBe(prepared.stats.damageTaken + actualLoss0 + actualLoss1);
    expect(offered.party.members[0]!.maxHp).toBe(m0.maxHp + bonus0);
    expect(offered.party.members[0]!.hp).toBe(Math.min(m0.maxHp + bonus0, hpAfter0 + Math.floor(bonus0 / 2)));
    expect(offered.party.members[0]!.atk).toBe(m0.atk + 1);
    expect(offered.party.members[1]!.maxHp).toBe(m1.maxHp + bonus1);
    expect(offered.party.members[1]!.hp).toBe(Math.min(m1.maxHp + bonus1, hpAfter1 + Math.floor(bonus1 / 2)));
    expect(offered.party.members[1]!.atk).toBe(m1.atk + 1);
    // Fainted member untouched
    expect(offered.party.members[2]).toEqual(m2);

    expect(offered.lastEvents).toEqual([
      {
        type: 'altar_resolved',
        altarId: altar.id,
        kind: 'vitality_pact',
        choice: 'offer',
        hpSacrificed: actualLoss0 + actualLoss1,
        effect: 'vitality_boost',
        maxHpBonus: bonus0 + bonus1,
        atkBonus: 2,
      },
    ]);
  });

  it('resolves charge_pact with full charge + deterministic ContentPack-order-invariant high-rarity relic, and +2 atk fallback when pool is exhausted', () => {
    const { state, altar } = findSeedWithAltarKind('charge_pact', { startSeed: 5000 });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

    // Set varied starting charge (0, 1) and faint member 2
    const prepared: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m, idx) =>
          idx === 0 ? { ...m, charge: 0 } : idx === 1 ? { ...m, charge: 1 } : { ...m, hp: 0, charge: 0 },
        ),
      },
    });

    const offered = step(prepared, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(offered.rngState).toEqual(prepared.rngState);
    expect(offered.party.members[0]!.charge).toBe(offered.party.members[0]!.maxCharge);
    expect(offered.party.members[1]!.charge).toBe(offered.party.members[1]!.maxCharge);
    expect(offered.party.members[2]!.hp).toBe(0);
    expect(offered.party.members[2]!.charge).toBe(0);

    expect(offered.relics.length).toBe(prepared.relics.length + 1);
    const awardedRelicId = offered.relics[offered.relics.length - 1]!.id;
    const awardedDef = CONTENT_PACK.relics.find((r) => r.id === awardedRelicId);
    expect(awardedDef).toBeDefined();
    expect(awardedDef!.rarity).toBe('rare');

    const resolvedEv = offered.lastEvents[0];
    expect(resolvedEv?.type).toBe('altar_resolved');
    if (resolvedEv?.type === 'altar_resolved') {
      expect(resolvedEv.choice).toBe('offer');
      expect(resolvedEv.kind).toBe('charge_pact');
      expect(resolvedEv.effect).toBe('charge_and_relic');
      expect(resolvedEv.relicId).toBe(awardedRelicId);
      expect(resolvedEv.hpSacrificed).toBeGreaterThan(0);
    }

    // ContentPack.relics array-order invariance across reversed & rotated packs
    const reversedPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics].reverse(),
    };
    const rotatedPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics.slice(17), ...CONTENT_PACK.relics.slice(0, 17)],
    };
    const offeredReversed = step(prepared, { type: 'choose_altar', choice: 'offer' }, reversedPack);
    const offeredRotated = step(prepared, { type: 'choose_altar', choice: 'offer' }, rotatedPack);
    expect(stateHash(offeredReversed)).toBe(stateHash(offered));
    expect(stateHash(offeredRotated)).toBe(stateHash(offered));

    // Fallback when all relics are already owned: +2 atk to every living member
    const allOwnedState: RunState = deepFreeze({
      ...prepared,
      relics: CONTENT_PACK.relics.map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    });
    const fallbackOffered = step(allOwnedState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(fallbackOffered.relics.length).toBe(allOwnedState.relics.length);
    expect(fallbackOffered.party.members[0]!.charge).toBe(fallbackOffered.party.members[0]!.maxCharge);
    expect(fallbackOffered.party.members[0]!.atk).toBe(allOwnedState.party.members[0]!.atk + 2);
    expect(fallbackOffered.party.members[1]!.atk).toBe(allOwnedState.party.members[1]!.atk + 2);
    expect(fallbackOffered.party.members[2]!.atk).toBe(allOwnedState.party.members[2]!.atk);
    const fbEv = fallbackOffered.lastEvents[0];
    expect(fbEv?.type).toBe('altar_resolved');
    if (fbEv?.type === 'altar_resolved') {
      expect(fbEv.effect).toBe('charge_and_atk');
      expect(fbEv.atkBonus).toBe(4);
      expect(fbEv.relicId).toBeUndefined();
    }
  });

  it('resolves sight_pact with +2 floor visionRadius (capped at 10), immediate FOV update, trap reveal, and special-node exploration reveal', () => {
    const { state, altar } = findSeedWithAltarKind('sight_pact', {
      floor: 2,
      extraLoadout: {
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
      },
      startSeed: 6000,
    });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

    // Mark traps hidden & special nodes unexplored on a copy so reveal is directly observable
    const width = entered.dungeon.width;
    const hiddenTraps = (entered.dungeon.traps ?? []).map((t) => ({ ...t, visible: false }));
    const cleanedExplored = [...entered.dungeon.explored];
    const stairsIdx = entered.dungeon.stairsPos.y * width + entered.dungeon.stairsPos.x;
    if (!entered.dungeon.visible[stairsIdx]) {
      cleanedExplored[stairsIdx] = false;
    }
    const prepared: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...entered.dungeon,
        traps: hiddenTraps,
        explored: cleanedExplored,
      },
    });

    const prevVision = prepared.dungeon.visionRadius;
    const expectedVision = Math.min(10, prevVision + 2);
    const offered = step(prepared, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);

    expect(offered.rngState).toEqual(prepared.rngState);
    expect(offered.dungeon.visionRadius).toBe(expectedVision);
    expect(offered.dungeon.visible.length).toBe(width * offered.dungeon.height);
    expect(offered.dungeon.explored.length).toBe(width * offered.dungeon.height);
    // visible subset of explored
    for (let i = 0; i < offered.dungeon.visible.length; i += 1) {
      if (offered.dungeon.visible[i]) {
        expect(offered.dungeon.explored[i]).toBe(true);
      }
    }
    // Every trap revealed
    for (const trap of offered.dungeon.traps ?? []) {
      expect(trap.visible).toBe(true);
    }
    // Every special node tile is now explored (stairs, shrines, sanctuaries, vaults, altars)
    const specialPoints: Point[] = [
      offered.dungeon.stairsPos,
      ...offered.dungeon.shrines.map((s) => s.pos),
      ...(offered.dungeon.sanctuaries ?? []).map((s) => s.pos),
      ...(offered.dungeon.vaults ?? []).map((v) => v.pos),
      ...(offered.dungeon.altars ?? []).map((a) => a.pos),
      ...(offered.dungeon.eliteTrials ?? []).map((e) => e.pos),
    ];
    for (const pt of specialPoints) {
      expect(offered.dungeon.explored[pt.y * width + pt.x]).toBe(true);
    }

    const ev = offered.lastEvents[0];
    expect(ev?.type).toBe('altar_resolved');
    if (ev?.type === 'altar_resolved') {
      expect(ev.effect).toBe('sight_reveal');
      expect(ev.visionRadius).toBe(expectedVision);
      expect(ev.revealedTraps).toBe(hiddenTraps.length);
      expect(ev.revealedNodes).toBeGreaterThanOrEqual(0);
    }

    // Save/load round-trip passes cleanly after sight_pact
    const storage = createMemoryStorage();
    expect(saveRunState(offered, storage, () => 1_700_000_000_123)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(offered));
    }

    // Picking up a shrine relic later on the same floor preserves sight_pact +2 vision bonus
    const shrine = offered.dungeon.shrines.find((s) => !s.claimed);
    if (shrine !== undefined) {
      const claimedShrine = stepOntoTile(offered, shrine.pos, CONTENT_PACK);
      expect(claimedShrine.dungeon.visionRadius).toBeGreaterThanOrEqual(expectedVision);
    }

    // Descending to 3F resets floor vision to 3F baseline and 3F patrol_lantern sight_pact saves cleanly
    const f3Sight = findSeedWithAltarKind('sight_pact', {
      floor: 3,
      extraLoadout: { floorThemeMode: true, trapMode: true },
      startSeed: 6500,
    });
    const f3Entered = stepOntoTile(f3Sight.state, f3Sight.altar.pos, CONTENT_PACK);
    const f3Offered = step(f3Entered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(f3Offered.floorTheme?.ruleId).toBe('patrol_lantern');
    expect(f3Offered.dungeon.visionRadius).toBe(Math.min(10, f3Entered.dungeon.visionRadius + 2));
    const f3Storage = createMemoryStorage();
    expect(saveRunState(f3Offered, f3Storage, () => 1_700_000_000_456)).toEqual({ ok: true });
    expect(loadRunSave(f3Storage).status).toBe('ok');
  });

  it('ignores choose_altar cleanly on wrong phase, disabled altarMode, off-tile/used altar, and transitions to gameover if party has 0 living members', () => {
    const defaultRun = createRun(9101, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const ignoredOff = step(defaultRun, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(ignoredOff.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'no_pending_altar' },
    ]);

    const enc = defaultRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common')!;
    const inBattle = stepOntoTile(defaultRun, enc.pos, CONTENT_PACK);
    expect(inBattle.phase).toBe('battle');
    const ignoredBattle = step(inBattle, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(ignoredBattle.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'not_in_explore_phase' },
    ]);

    const { state, altar } = findSeedWithAltarKind('vitality_pact', { startSeed: 9200 });
    const offTilePending = deepFreeze({ ...state, pendingAltarId: altar.id });
    const ignoredOffTile = step(offTilePending, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(ignoredOffTile.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'altar_not_found' },
    ]);

    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);
    const allDead: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m) => ({ ...m, hp: 0 })),
      },
    });
    const deadRes = step(allDead, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(deadRes.phase).toBe('gameover');
    expect('pendingAltarId' in deadRes).toBe(false);
    expect(deadRes.stats.deathCause).toBe('party_defeated');
  });

  it('never kills a sole living member or 1-HP party on offer across all 3 AltarKinds', () => {
    for (const kind of ['vitality_pact', 'charge_pact', 'sight_pact'] as const) {
      const { state, altar } = findSeedWithAltarKind(kind, { startSeed: 7000 });
      const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

      // Sole survivor at 1 HP, other two fainted
      const oneHpSole: RunState = deepFreeze({
        ...entered,
        party: {
          ...entered.party,
          activeIndex: 0,
          members: entered.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 1, row: 'front' as const } : { ...m, hp: 0, row: 'back' as const },
          ),
        },
      });
      const offeredOneHp = step(oneHpSole, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
      expect(offeredOneHp.phase).toBe('explore');
      expect(offeredOneHp.pendingAltarId).toBe(altar.id);
      expect(offeredOneHp.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
      expect(offeredOneHp.party.members[0]!.hp).toBe(1);
      expect(offeredOneHp.party.members[1]!.hp).toBe(0);
      expect(offeredOneHp.party.members[2]!.hp).toBe(0);
      expect(offeredOneHp.stats.damageTaken).toBe(oneHpSole.stats.damageTaken);
      expect(offeredOneHp.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
      ]);

      // Low-HP (hp = 3 < desiredLoss + 1) cannot bypass full sacrifice -> rejected without killing
      const m0 = entered.party.members[0]!;
      const desiredLoss0 = Math.max(1, Math.floor((m0.maxHp * altar.hpCostPct) / 100));
      const lowHpSole: RunState = deepFreeze({
        ...entered,
        party: {
          ...entered.party,
          activeIndex: 0,
          members: entered.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 3, row: 'front' as const } : { ...m, hp: 0, row: 'back' as const },
          ),
        },
      });
      const offeredLowHp = step(lowHpSole, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
      expect(offeredLowHp.phase).toBe('explore');
      expect(offeredLowHp.pendingAltarId).toBe(altar.id);
      expect(offeredLowHp.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
      expect(offeredLowHp.party.members[0]!.hp).toBe(3);
      expect(offeredLowHp.stats.damageTaken).toBe(lowHpSole.stats.damageTaken);
      expect(offeredLowHp.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
      ]);

      // Exact non-lethal boundary (hp = desiredLoss + 1) pays full sacrifice and survives at >= 1 HP
      const boundarySole: RunState = deepFreeze({
        ...entered,
        party: {
          ...entered.party,
          activeIndex: 0,
          members: entered.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: desiredLoss0 + 1, row: 'front' as const }
              : { ...m, hp: 0, row: 'back' as const },
          ),
        },
      });
      const offeredBoundary = step(
        boundarySole,
        { type: 'choose_altar', choice: 'offer' },
        CONTENT_PACK,
      );
      expect(offeredBoundary.phase).toBe('explore');
      expect('pendingAltarId' in offeredBoundary).toBe(false);
      expect(offeredBoundary.party.members[0]!.hp).toBeGreaterThanOrEqual(1);
      expect(offeredBoundary.party.members[0]!.hp).toBeLessThanOrEqual(desiredLoss0 + 1);
      expect(offeredBoundary.stats.damageTaken).toBe(
        boundarySole.stats.damageTaken + desiredLoss0,
      );
      const ev2 = offeredBoundary.lastEvents[0];
      expect(ev2?.type).toBe('altar_resolved');
      if (ev2?.type === 'altar_resolved') {
        expect(ev2.hpSacrificed).toBe(desiredLoss0);
      }
    }
  });

  it('forwards altarMode via buildHubRunLoadout only when true and strips stale pendingAltarId / altarMode:false on transitions', () => {
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    const defaultLoadout = buildHubRunLoadout(meta, CONTENT_PACK);
    const falseLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
      altarMode: false,
    } satisfies HubRunLoadoutOptions);
    const trueLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
      altarMode: true,
    } satisfies HubRunLoadoutOptions);

    expect('altarMode' in defaultLoadout).toBe(false);
    expect('altarMode' in falseLoadout).toBe(false);
    expect(trueLoadout.altarMode).toBe(true);

    // Stale pendingAltarId and explicit altarMode: false stripped on enterBattle, flee, descend, gameover
    const base = createRun(88101, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const enc = base.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common')!;
    const dirtyExplore = {
      ...base,
      altarMode: false,
      pendingAltarId: 'altar_f1_0',
    } as unknown as RunState;

    const battle = stepOntoTile(dirtyExplore, enc.pos, CONTENT_PACK);
    expect(battle.phase).toBe('battle');
    expect('altarMode' in battle).toBe(false);
    expect('pendingAltarId' in battle).toBe(false);

    const dirtyBattle = {
      ...battle,
      altarMode: false,
      pendingAltarId: 'altar_f1_0',
    } as unknown as RunState;
    const fled = step(dirtyBattle, { type: 'flee' }, CONTENT_PACK);
    expect(fled.phase).toBe('explore');
    expect('altarMode' in fled).toBe(false);
    expect('pendingAltarId' in fled).toBe(false);

    const readyDescend = {
      ...dirtyExplore,
      dungeon: {
        ...dirtyExplore.dungeon,
        stairsUnlocked: true,
        playerPos: dirtyExplore.dungeon.stairsPos,
      },
    } as unknown as RunState;
    const descended = step(readyDescend, { type: 'descend' }, CONTENT_PACK);
    expect(descended.floor).toBe(2);
    expect('altarMode' in descended).toBe(false);
    expect('pendingAltarId' in descended).toBe(false);
  });

  it('passes 100-seed all-8-modes-combined save/load round-trips including altar enter, leave, and offer across all 3 kinds & 4F corrode_tide', () => {
    const seenKinds = new Set<AltarKind>();
    let testedAltars = 0;

    for (let i = 0; i < 100; i += 1) {
      const seed = 10_000 + i * 131;
      const targetFloor = (i % 5) + 1;
      const base = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
        battleRewardMode: true,
        altarMode: true,
      });
      const atFloor = targetFloor > 1 ? descendToFloor(base, targetFloor, CONTENT_PACK) : base;

      // Verify initial floor save/load
      const s0 = createMemoryStorage();
      expect(saveRunState(atFloor, s0, () => 1_700_000_000_000 + i)).toEqual({ ok: true });
      const l0 = loadRunSave(s0);
      expect(l0.status).toBe('ok');
      if (l0.status === 'ok') {
        expect(stateHash(l0.data.state)).toBe(stateHash(atFloor));
      }

      const altar = atFloor.dungeon.altars?.[0];
      if (altar === undefined) continue;
      testedAltars += 1;
      seenKinds.add(altar.kind);

      // 4F corrode_tide must never flood an altar tile
      if (targetFloor === 4 && atFloor.floorTheme?.corrodeTide !== undefined) {
        const idx = altar.pos.y * atFloor.dungeon.width + altar.pos.x;
        expect(atFloor.floorTheme.corrodeTide.floodedMask[idx]).toBe(false);
      }

      // Exercise enter -> save/load -> leave -> save/load -> interact -> offer -> save/load on first 30 altars
      if (testedAltars <= 30) {
        const entered = stepOntoTile(atFloor, altar.pos, CONTENT_PACK);
        expect(entered.pendingAltarId).toBe(altar.id);
        const s1 = createMemoryStorage();
        expect(saveRunState(entered, s1, () => 1_700_000_010_000 + i)).toEqual({ ok: true });
        expect(loadRunSave(s1).status).toBe('ok');

        const left = step(entered, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
        const s2 = createMemoryStorage();
        expect(saveRunState(left, s2, () => 1_700_000_020_000 + i)).toEqual({ ok: true });
        expect(loadRunSave(s2).status).toBe('ok');

        const reopened = step(left, { type: 'interact' }, CONTENT_PACK);
        const offered = step(reopened, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        const s3 = createMemoryStorage();
        expect(saveRunState(offered, s3, () => 1_700_000_030_000 + i)).toEqual({ ok: true });
        const l3 = loadRunSave(s3);
        expect(l3.status).toBe('ok');
        if (l3.status === 'ok') {
          expect(stateHash(l3.data.state)).toBe(stateHash(offered));
        }
      }
    }

    expect(testedAltars).toBeGreaterThanOrEqual(90);
    expect(seenKinds.size).toBe(3);
  });

  it('rejects every forged/tampered altar save variant in both saveRunState and loadRunSave (with unchanged & recomputed stateHash)', () => {
    const { state, altar } = findSeedWithAltarKind('vitality_pact', {
      floor: 4,
      extraLoadout: {
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        battleRewardMode: true,
      },
      startSeed: 12_000,
    });
    const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);
    const offered = step(entered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const baseDefault = createRun(12_123, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    const assertRejected = (label: string, forged: unknown): void => {
      const sSave = createMemoryStorage();
      const saveRes = saveRunState(forged as RunState, sSave, () => 1_700_000_100_000);
      expect(saveRes.ok, `saveRunState should reject: ${label}`).toBe(false);

      // Also verify loadRunSave rejects with recomputed stateHash
      const sLoad = createMemoryStorage();
      writeTamperedRun(sLoad, forged);
      const loadRes = loadRunSave(sLoad);
      expect(loadRes.status, `loadRunSave should reject (recomputed hash): ${label}`).toBe('corrupted');
    };

    // 1. altarMode: false (both recomputed and unchanged original hash!)
    const forgedFalse = { ...baseDefault, altarMode: false };
    assertRejected('altarMode: false', forgedFalse);
    const sUnchanged = createMemoryStorage();
    writeTamperedRun(sUnchanged, forgedFalse, stateHash(baseDefault));
    expect(loadRunSave(sUnchanged).status).toBe('corrupted');

    // 2. Non-boolean altarMode
    assertRejected('altarMode: "true"', { ...baseDefault, altarMode: 'true' });

    // 3. dungeon.altars present when altarMode is omitted
    assertRejected('dungeon.altars without altarMode', {
      ...baseDefault,
      dungeon: { ...baseDefault.dungeon, altars: [] },
    });

    // 4. dungeon.altars omitted when altarMode: true
    const { altars: _omittedAltars, ...dungeonWithoutAltars } = state.dungeon;
    void _omittedAltars;
    assertRejected('missing dungeon.altars when altarMode: true', {
      ...state,
      dungeon: dungeonWithoutAltars,
    });

    // 5. 'altar' room kind without altarMode
    assertRejected('altar room kind without altarMode', {
      ...baseDefault,
      dungeon: {
        ...baseDefault.dungeon,
        rooms: baseDefault.dungeon.rooms.map((r, idx) =>
          idx === baseDefault.dungeon.rooms.length - 1 ? { ...r, kind: 'altar' } : r,
        ),
      },
    });

    // 6. Extra key on AltarNode and AltarNode.pos
    assertRejected('extra key on AltarNode', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, extra: 1 }],
      },
    });
    assertRejected('extra key on AltarNode.pos', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, pos: { ...altar.pos, z: 0 } }],
      },
    });

    // 7. Invalid AltarKind & hpCostPct out of 10..40
    assertRejected('invalid AltarKind', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, kind: 'blood_cheat' }],
      },
    });
    assertRejected('hpCostPct < 10', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, hpCostPct: 9 }],
      },
    });
    assertRejected('hpCostPct > 40', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, hpCostPct: 41 }],
      },
    });
    assertRejected('fractional hpCostPct', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, hpCostPct: 20.5 }],
      },
    });

    // 8. Oversized ID string bomb & duplicate altar IDs
    assertRejected('oversized altar id', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, id: 'a'.repeat(200) }],
      },
    });
    assertRejected('duplicate altar ids', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [altar, { ...altar }],
      },
    });

    // 9. pendingAltarId without altarMode, off-tile, used altar, non-existent altar, or non-explore phase
    assertRejected('pendingAltarId without altarMode', {
      ...baseDefault,
      pendingAltarId: 'altar_f1_0',
    });
    assertRejected('off-tile pendingAltarId', {
      ...state,
      pendingAltarId: altar.id,
    });
    assertRejected('pendingAltarId pointing to used altar', {
      ...offered,
      pendingAltarId: altar.id,
    });
    assertRejected('pendingAltarId pointing to unknown altar', {
      ...entered,
      pendingAltarId: 'altar_nonexistent',
    });
    assertRejected('pendingAltarId in gameover phase', {
      ...entered,
      phase: 'gameover',
      stats: { ...entered.stats, deathFloor: 4, deathCause: 'party_defeated' },
    });

    // 10. Mutual exclusion with pendingSanctuaryId / pendingVaultId / pendingShrineOffer / pendingBattleReward
    const sanc = entered.dungeon.sanctuaries?.[0];
    if (sanc !== undefined) {
      assertRejected('pendingAltarId + pendingSanctuaryId', {
        ...entered,
        pendingSanctuaryId: sanc.id,
      });
    }
    const vault = entered.dungeon.vaults?.[0];
    if (vault !== undefined) {
      assertRejected('pendingAltarId + pendingVaultId', {
        ...entered,
        pendingVaultId: vault.id,
      });
    }
    const shrine = entered.dungeon.shrines[0];
    if (shrine !== undefined) {
      assertRejected('pendingAltarId + pendingShrineOffer', {
        ...entered,
        pendingShrineOffer: { shrineId: shrine.id, relicIds: [CONTENT_PACK.relics[0]!.id] },
      });
    }

    // 11. 4F corrode_tide flooding an altar tile
    if (state.floorTheme?.corrodeTide !== undefined) {
      const flooded = [...state.floorTheme.corrodeTide.floodedMask];
      flooded[altar.pos.y * state.dungeon.width + altar.pos.x] = true;
      assertRejected('4F corrode_tide flooded altar tile', {
        ...state,
        floorTheme: {
          ...state.floorTheme,
          corrodeTide: {
            ...state.floorTheme.corrodeTide,
            floodedMask: flooded,
          },
        },
      });
    }

    // 12. Forged altar events (extra keys, hpSacrificed > damageTaken, leave with hpSacrificed > 0)
    assertRejected('altar_entered with extra key', {
      ...entered,
      lastEvents: [
        {
          type: 'altar_entered',
          altarId: altar.id,
          kind: altar.kind,
          pos: altar.pos,
          hpCostPct: altar.hpCostPct,
          injected: true,
        },
      ],
    });
    assertRejected('altar_resolved hpSacrificed > stats.damageTaken', {
      ...offered,
      stats: { ...offered.stats, damageTaken: 0 },
    });
    assertRejected('altar_resolved leave with nonzero hpSacrificed', {
      ...entered,
      pendingAltarId: undefined,
      lastEvents: [
        {
          type: 'altar_resolved',
          altarId: altar.id,
          kind: altar.kind,
          choice: 'leave',
          hpSacrificed: 5,
          effect: 'left',
        } satisfies SimEvent,
      ],
    });
    assertRejected('altar_resolved offer while altar still unused', {
      ...offered,
      dungeon: {
        ...offered.dungeon,
        altars: offered.dungeon.altars?.map((a) => ({ ...a, used: false })),
      },
    });

    // 13. Additional structural & semantic anti-tamper guards
    // Altar room without matching AltarNode
    assertRejected('altar room with empty altars array', {
      ...state,
      dungeon: { ...state.dungeon, altars: [] },
    });
    // AltarNode placed on stairs_down tile
    assertRejected('AltarNode on stairs_down tile', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, pos: state.dungeon.stairsPos }],
      },
    });
    // AltarNode placed on wall tile (0,0)
    assertRejected('AltarNode on wall tile', {
      ...state,
      dungeon: {
        ...state.dungeon,
        altars: [{ ...altar, pos: { x: 0, y: 0 } }],
      },
    });
    // pendingAltarId lingering during battle phase
    const commonEnc = state.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common')!;
    const battleState = stepOntoTile(state, commonEnc.pos, CONTENT_PACK);
    expect(battleState.phase).toBe('battle');
    assertRejected('pendingAltarId in battle phase', {
      ...battleState,
      pendingAltarId: altar.id,
    });
    // Forged charge_and_relic referencing unheld relic / wrong effect for vitality_pact
    assertRejected('vitality_pact with mismatched effect charge_and_relic', {
      ...offered,
      lastEvents: [
        {
          type: 'altar_resolved',
          altarId: altar.id,
          kind: 'vitality_pact',
          choice: 'offer',
          hpSacrificed: 1,
          effect: 'charge_and_relic',
          relicId: CONTENT_PACK.relics[0]!.id,
        },
      ],
    });
    // Forged sight_reveal with mismatched visionRadius
    const sightSample = findSeedWithAltarKind('sight_pact', { startSeed: 13_000 });
    const sightEntered = stepOntoTile(sightSample.state, sightSample.altar.pos, CONTENT_PACK);
    const sightOffered = step(sightEntered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    assertRejected('sight_reveal with mismatched visionRadius', {
      ...sightOffered,
      lastEvents: [
        {
          ...(sightOffered.lastEvents[0] as Record<string, unknown>),
          visionRadius: Math.max(1, sightOffered.dungeon.visionRadius - 1),
        },
      ],
    });
    // Forged charge_and_relic referencing unheld relicId
    const chargeSample = findSeedWithAltarKind('charge_pact', { startSeed: 13_500 });
    const chargeEntered = stepOntoTile(chargeSample.state, chargeSample.altar.pos, CONTENT_PACK);
    const chargeOffered = step(chargeEntered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const unheldRelic = CONTENT_PACK.relics.find(
      (r) => !chargeOffered.relics.some((held) => held.id === r.id),
    )!;
    assertRejected('charge_and_relic with unheld relicId', {
      ...chargeOffered,
      lastEvents: [
        {
          ...(chargeOffered.lastEvents[0] as Record<string, unknown>),
          relicId: unheldRelic.id,
        },
      ],
    });
    // Duplicate altar events in lastEvents
    assertRejected('duplicate altar_resolved events', {
      ...offered,
      lastEvents: [offered.lastEvents[0], offered.lastEvents[0]],
    });
  });
});
