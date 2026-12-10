import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type AltarKind,
  type AltarNode,
  type Direction,
  type Point,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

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
      const child = (value as Record<string, unknown>)[key];
      if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
        deepFreeze(child);
      }
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function stepOntoTile(state: RunState, target: Point): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(`${px},${py}`)) continue;
    const pre: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    });
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.dungeon.playerPos.x === target.x && next.dungeon.playerPos.y === target.y) {
      return next;
    }
  }
  throw new Error(`Could not step onto altar tile (${target.x}, ${target.y})`);
}

function findEnteredAltar(
  kind: AltarKind,
  startSeed: number,
): { readonly entered: RunState; readonly altar: AltarNode } {
  for (let seed = startSeed; seed < startSeed + 600; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      altarMode: true,
    });
    const altar = base.dungeon.altars?.find((a) => !a.used && a.kind === kind);
    if (altar !== undefined) {
      const entered = stepOntoTile(base, altar.pos);
      if (entered.pendingAltarId === altar.id) {
        return { entered, altar };
      }
    }
  }
  throw new Error(`Could not find entered ${kind} altar from seed ${startSeed}`);
}

describe('[WORLD-AUD-CORE-1] Blood-Pact Altar 1-HP sacrifice bypass & vitality_pact free-heal guard', () => {
  it('1. Rejects [1/40, 1/40, 2/40] 1-HP sacrifice bypass across all 3 altar kinds with zero reward/heal and projects UI offerBlockedReason', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    for (const [idx, kind] of (['vitality_pact', 'charge_pact', 'sight_pact'] as const).entries()) {
      const { entered, altar } = findEnteredAltar(kind, 99100 + idx * 100);
      const lowPartyState: RunState = deepFreeze({
        ...entered,
        party: {
          ...entered.party,
          members: entered.party.members.map((m, i) => ({
            ...m,
            maxHp: 40,
            hp: i === 2 ? 2 : 1,
            charge: 0,
          })),
        },
      });

      // UI MUST mark the offer as blocked before the player clicks [1]
      const vmBefore = projectRunStateToViewModel(lowPartyState, { content: CONTENT_PACK });
      expect(vmBefore.altarOffer, `${kind} altarOffer present`).toBeDefined();
      expect(vmBefore.altarOffer?.offerBlockedReason, `${kind} offerBlockedReason`).toBeTruthy();
      expect(findForbiddenTerm(vmBefore.altarOffer!.offerBlockedReason!)).toBeNull();
      if (kind === 'vitality_pact') {
        expect(vmBefore.altarOffer?.totalHpHealed).toBeLessThanOrEqual(
          vmBefore.altarOffer?.totalHpSacrificed ?? 0,
        );
      }

      // Sim MUST reject 'offer' with 'insufficient_hp' and zero side effects
      const res = step(lowPartyState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
      expect(res.phase).toBe('explore');
      expect(res.pendingAltarId).toBe(altar.id);
      expect(res.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
      expect(res.party).toEqual(lowPartyState.party);
      expect(res.relics).toEqual(lowPartyState.relics);
      expect(res.dungeon.visionRadius).toBe(lowPartyState.dungeon.visionRadius);
      expect(res.stats.damageTaken).toBe(lowPartyState.stats.damageTaken);
      expect(res.rngState).toEqual(lowPartyState.rngState);
      expect(res.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
      ]);

      // Rejection whisper surfaces cleanly without forbidden terms
      const vmAfterReject = projectRunStateToViewModel(res, { content: CONTENT_PACK });
      expect(vmAfterReject.latestEventLine).toContain('无法献血立契');
      expect(findForbiddenTerm(vmAfterReject.latestEventLine!)).toBeNull();

      // Player can still choose 'leave' cleanly
      const left = step(deepFreeze(res), { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
      expect('pendingAltarId' in left).toBe(false);
      expect(left.party).toEqual(lowPartyState.party);
    }
  });

  it('2. Rejects partial-shortfall parties ([40/40, 40/40, 2/40]) so no living member can dodge full sacrifice via 1-HP clamp', () => {
    const { entered, altar } = findEnteredAltar('vitality_pact', 99400);
    const partialShortfall: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m, i) => ({
          ...m,
          maxHp: 40,
          hp: i === 2 ? 2 : 40,
        })),
      },
    });

    const vm = projectRunStateToViewModel(partialShortfall, { content: CONTENT_PACK });
    expect(vm.altarOffer?.offerBlockedReason).toBeTruthy();

    const res = step(partialShortfall, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(res.pendingAltarId).toBe(altar.id);
    expect(res.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
    expect(res.party).toEqual(partialShortfall.party);
    expect(res.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
    ]);
  });

  it('3. Defense-in-depth: vitality_pact NEVER causes net-positive HP gain (member.hp > preAltarHp) even on synthetic low-maxHp / 10%-cost altars', () => {
    const { entered, altar } = findEnteredAltar('vitality_pact', 99500);
    // Synthetic edge case: maxHp=10, hp=10, hpCostPct=10 -> desiredLoss=1 (full cost payable!),
    // rawBonus=max(4, floor(10*0.15))=4 -> raw healBack=floor(4/2)=2 > desiredLoss(1).
    // Capped healBack MUST keep every living member at nextHp <= preAltarHp (never a free heal!).
    const edgeState: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...entered.dungeon,
        altars: entered.dungeon.altars!.map((a) =>
          a.id === altar.id ? { ...a, hpCostPct: 10 } : a,
        ),
      },
      party: {
        ...entered.party,
        members: entered.party.members.map((m) => ({
          ...m,
          maxHp: 10,
          hp: 10,
        })),
      },
    });

    const vmBefore = projectRunStateToViewModel(edgeState, { content: CONTENT_PACK });
    expect(vmBefore.altarOffer?.offerBlockedReason).toBeUndefined();
    expect(vmBefore.altarOffer?.totalHpSacrificed).toBe(3);
    expect(vmBefore.altarOffer?.totalHpHealed).toBe(3); // capped at 1 per member, not 2!

    const offered = step(edgeState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(offered.lastEvents[0]?.type).toBe('altar_resolved');
    for (let i = 0; i < offered.party.members.length; i += 1) {
      const pre = edgeState.party.members[i]!;
      const post = offered.party.members[i]!;
      expect(post.hp).toBeLessThanOrEqual(pre.hp);
      expect(post.hp).toBe(10);
      expect(post.maxHp).toBe(14);
      expect(post.atk).toBe(pre.atk + 1);
    }
  });

  it('4. Exact minimum boundary (hp === desiredLoss + 1) and full-HP parties succeed identically across all 3 altar kinds with clean save round-trip', () => {
    const storage = createMemoryStorage();

    for (const [idx, kind] of (['vitality_pact', 'charge_pact', 'sight_pact'] as const).entries()) {
      const { entered, altar } = findEnteredAltar(kind, 99600 + idx * 100);

      // 4a. Exact boundary: every living member has hp === desiredLoss + 1 (lands at 1 HP without shortfall!)
      const boundaryState: RunState = deepFreeze({
        ...entered,
        party: {
          ...entered.party,
          members: entered.party.members.map((m) => {
            const desiredLoss = Math.max(1, Math.floor((m.maxHp * altar.hpCostPct) / 100));
            return { ...m, hp: desiredLoss + 1, charge: 0 };
          }),
        },
      });

      const expectedTotalLoss = boundaryState.party.members.reduce(
        (sum, m) => sum + Math.max(1, Math.floor((m.maxHp * altar.hpCostPct) / 100)),
        0,
      );

      const vmBoundary = projectRunStateToViewModel(boundaryState, { content: CONTENT_PACK });
      expect(vmBoundary.altarOffer?.offerBlockedReason).toBeUndefined();
      expect(vmBoundary.altarOffer?.totalHpSacrificed).toBe(expectedTotalLoss);

      const offeredBoundary = step(
        boundaryState,
        { type: 'choose_altar', choice: 'offer' },
        CONTENT_PACK,
      );
      expect('pendingAltarId' in offeredBoundary).toBe(false);
      expect(offeredBoundary.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(true);
      expect(offeredBoundary.rngState).toEqual(boundaryState.rngState);
      expect(offeredBoundary.stats.damageTaken).toBe(
        boundaryState.stats.damageTaken + expectedTotalLoss,
      );
      for (let i = 0; i < offeredBoundary.party.members.length; i += 1) {
        const pre = boundaryState.party.members[i]!;
        const post = offeredBoundary.party.members[i]!;
        expect(post.hp).toBeGreaterThanOrEqual(1);
        expect(post.hp).toBeLessThanOrEqual(pre.hp);
      }

      // Save/load round-trip succeeds bit-identically
      expect(saveRunState(offeredBoundary, storage)).toEqual({ ok: true });
      const loaded = loadRunSave(storage);
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(offeredBoundary));
      }

      // 4b. Full-HP party succeeds cleanly
      const offeredHealthy = step(entered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
      expect('pendingAltarId' in offeredHealthy).toBe(false);
      expect(offeredHealthy.lastEvents[0]?.type).toBe('altar_resolved');
      for (let i = 0; i < offeredHealthy.party.members.length; i += 1) {
        expect(offeredHealthy.party.members[i]!.hp).toBeLessThan(entered.party.members[i]!.hp);
      }
    }
  });
});
