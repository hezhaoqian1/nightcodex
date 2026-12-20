import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  applyPostBattleRecovery,
  buildEnemyIntents,
  computePactFactors,
  selectFullPartyReplacementSlot,
  sumHealEventsSince,
  syncEnemyRows,
  syncPartyRows,
} from '../src/sim/battle/combat';
import {
  clearBattleStatuses,
  decayTransientStatuses,
  effectiveUnitSpd,
} from '../src/sim/battle/statuses';
import { stateHash as hashValue } from '../src/sim/hash';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Input,
  type PartyState,
  type RelicInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

const STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function createUnthemedRun(seed = 161001): RunState {
  return createRun(seed, {
    starterParty: STARTER_PARTY,
    maxFloors: 5,
    content: CONTENT_PACK,
  });
}

function createThemedRun(seed = 161002): RunState {
  return createRun(seed, {
    starterParty: STARTER_PARTY,
    maxFloors: 5,
    content: CONTENT_PACK,
    floorThemeMode: true,
    shrineChoiceMode: true,
    battleRewardMode: true,
  });
}

function makeRevokedProxy<T extends object>(target: T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeTrackedSparseArray<T>(
  length: number,
  cap: number,
  populated: Readonly<Record<number, T>> = {},
): {
  readonly array: T[];
  readonly getOverCapReads: () => number;
} {
  const backing = new Array<T>(length);
  for (const [k, v] of Object.entries(populated)) {
    backing[Number(k)] = v;
  }
  let overCapReads = 0;
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= cap) {
          overCapReads += 1;
        }
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= cap) {
          overCapReads += 1;
        }
      }
      return Reflect.has(target, prop);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= cap) {
          overCapReads += 1;
        }
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });
  return { array: proxy, getOverCapReads: () => overCapReads };
}

function makeDiamondDag(depth: number, leafVal = 1): Record<string, unknown> {
  let node: Record<string, unknown> = { leaf: leafVal };
  for (let i = 0; i < depth; i += 1) {
    node = { left: node, right: node };
  }
  return node;
}

function makeThreeStrandLadderDag(depth: number): Record<string, unknown> {
  let a: Record<string, unknown> = { tag: 'a', v: 1 };
  let b: Record<string, unknown> = { tag: 'b', v: 2 };
  let c: Record<string, unknown> = { tag: 'c', v: 3 };
  for (let i = 0; i < depth; i += 1) {
    const nextA = { x: a, y: b };
    const nextB = { x: b, y: c };
    const nextC = { x: c, y: a };
    a = nextA;
    b = nextB;
    c = nextC;
  }
  return { a, b, c };
}

function makeWideFanoutDag(depth: number, fanout: number): unknown {
  let node: unknown = { leaf: 7 };
  for (let i = 0; i < depth; i += 1) {
    const arr: unknown[] = [];
    for (let j = 0; j < fanout; j += 1) {
      arr.push(node);
    }
    node = arr;
  }
  return node;
}

function makeEvilPoisoningRelic(targetMembers: unknown[], sampleMember: CreatureInstance): RelicInstance {
  const evil: Record<string, unknown> = {
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
  Object.defineProperty(evil, 'id', {
    enumerable: true,
    configurable: true,
    get() {
      targetMembers[0] = makeRevokedProxy({ ...sampleMember });
      return CONTENT_PACK.relics[0]!.id;
    },
  });
  return evil as unknown as RelicInstance;
}

describe('[R161-2][P0] trySnapshotStepEntryStateOnce TOCTOU revoked Proxy / null guard in party.members', () => {
  const exploreActions: readonly { readonly label: string; readonly input: Input }[] = [
    { label: 'switch_active(1)', input: { type: 'switch_active', memberIndex: 1 } },
    { label: 'wait', input: { type: 'wait' } },
    { label: 'move(right)', input: { type: 'move', dir: 'right' } },
    { label: 'descend', input: { type: 'descend' } },
    { label: 'interact', input: { type: 'interact' } },
  ];

  it('never crashes and never leaves null members when party.activeIndex=-0 and state.relics[0] mutates party.members[0]=revokedProxy', () => {
    for (const tc of exploreActions) {
      const s = step(createUnthemedRun(161101), { type: 'wait' }, CONTENT_PACK);
      const sample = s.party.members[0]!;
      (s.party as unknown as { activeIndex: number }).activeIndex = -0;
      (s.relics as unknown as RelicInstance[]).push(
        makeEvilPoisoningRelic(s.party.members as unknown as unknown[], sample),
      );

      let out!: RunState;
      expect(() => {
        out = step(s, tc.input, CONTENT_PACK);
      }, `activeIndex=-0 TOCTOU on ${tc.label}`).not.toThrow();

      expect(
        out.party.members.every((m) => m != null),
        `activeIndex=-0 TOCTOU on ${tc.label} must leave 0 null members`,
      ).toBe(true);
      expect(Object.is(out.party.activeIndex, -0), `${tc.label} must normalize -0 activeIndex`).toBe(
        false,
      );
      expect(() => stateHash(out), `stateHash after ${tc.label}`).not.toThrow();
    }
  });

  it('never crashes and never leaves null members when party.maxSize!==3 or partyClean===true and state.relics[0] mutates party.members[0]=revokedProxy', () => {
    for (const variant of ['maxSize4', 'partyClean'] as const) {
      for (const tc of exploreActions) {
        const s = step(createUnthemedRun(161102), { type: 'wait' }, CONTENT_PACK);
        const sample = s.party.members[0]!;
        if (variant === 'maxSize4') {
          (s.party as unknown as { maxSize: number }).maxSize = 4;
        }
        (s.relics as unknown as RelicInstance[]).push(
          makeEvilPoisoningRelic(s.party.members as unknown as unknown[], sample),
        );

        let out!: RunState;
        expect(() => {
          out = step(s, tc.input, CONTENT_PACK);
        }, `${variant} TOCTOU on ${tc.label}`).not.toThrow();

        expect(
          out.party.members.every((m) => m != null),
          `${variant} TOCTOU on ${tc.label} must leave 0 null members`,
        ).toBe(true);
        expect(out.party.maxSize, `${variant} ${tc.label} maxSize`).toBe(3);
        expect(() => stateHash(out), `stateHash after ${variant} ${tc.label}`).not.toThrow();
      }
    }
  });

  it('also guards slow-path spread state and themed F1-F4 state against relics[0] mutating shared party.members[0]=revokedProxy, while keeping zero-alloc fast path', () => {
    // 1. Slow path ({ ...s } spread) with sim-owned party.members mutated by relics[0]
    for (const tc of exploreActions) {
      const simOwned = step(createUnthemedRun(161103), { type: 'wait' }, CONTENT_PACK);
      const sample = simOwned.party.members[0]!;
      const spreadState: RunState = {
        ...simOwned,
        party: { ...simOwned.party, activeIndex: -0 },
        relics: [makeEvilPoisoningRelic(simOwned.party.members as unknown as unknown[], sample)],
      };

      let out!: RunState;
      expect(() => {
        out = step(spreadState, tc.input, CONTENT_PACK);
      }, `slow-path TOCTOU on ${tc.label}`).not.toThrow();
      expect(
        out.party.members.every((m) => m != null),
        `slow-path TOCTOU on ${tc.label} must leave 0 null members`,
      ).toBe(true);
      expect(() => stateHash(out)).not.toThrow();
    }

    // 2. Themed F1-F4 sim-owned shell with relics[0] mutating party.members[0]=revokedProxy
    {
      const themed = step(createThemedRun(161104), { type: 'wait' }, CONTENT_PACK);
      const sample = themed.party.members[0]!;
      (themed.relics as unknown as RelicInstance[]).push(
        makeEvilPoisoningRelic(themed.party.members as unknown as unknown[], sample),
      );
      let out!: RunState;
      expect(() => {
        out = step(themed, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      }).not.toThrow();
      expect(out.party.members.every((m) => m != null)).toBe(true);
      expect(() => stateHash(out)).not.toThrow();
    }

    // 3. Clean sim-owned fast path retains reference reuse (zero-alloc)
    const clean1 = step(createUnthemedRun(161105), { type: 'wait' }, CONTENT_PACK);
    const clean2 = step(clean1, { type: 'wait' }, CONTENT_PACK);
    expect(clean2.party).toBe(clean1.party);
    expect(clean2.party.members).toBe(clean1.party.members);
    expect(clean2.relics).toBe(clean1.relics);
  });
});

describe('[R161-5][P1] stateHash() value-equality determinism across structural sharing vs JSON round-trip', () => {
  it('hashes 6x/100x/1000x shared [] and {} identically to JSON.parse(JSON.stringify(...))', () => {
    const emptyArr: unknown[] = [];
    const emptyObj: Record<string, unknown> = {};

    const shared6 = {
      a: emptyArr,
      b: emptyArr,
      c: emptyArr,
      d: emptyArr,
      e: emptyArr,
      f: emptyArr,
    };
    expect(hashValue(shared6)).toBe(hashValue(JSON.parse(JSON.stringify(shared6))));

    const sharedObj6 = {
      a: emptyObj,
      b: emptyObj,
      c: emptyObj,
      d: emptyObj,
      e: emptyObj,
      f: emptyObj,
    };
    expect(hashValue(sharedObj6)).toBe(hashValue(JSON.parse(JSON.stringify(sharedObj6))));

    const shared1000 = new Array<unknown>(1000).fill(emptyArr);
    expect(hashValue(shared1000)).toBe(hashValue(JSON.parse(JSON.stringify(shared1000))));
  });

  it('hashes structurally shared RunState traces [s0, step(s0, wait)] and 5-step traces identically to JSON round-trip', () => {
    const s0 = createThemedRun(161201);
    const s1 = step(s0, { type: 'wait' }, CONTENT_PACK);
    const s2 = step(s1, { type: 'wait' }, CONTENT_PACK);
    expect(s1.dungeon).toBe(s0.dungeon);
    expect(s2.party).toBe(s1.party);

    const pair = [s0, s1];
    expect(hashValue(pair)).toBe(hashValue(JSON.parse(JSON.stringify(pair))));

    const trace: RunState[] = [s0, s1];
    let cur = s1;
    for (let i = 0; i < 4; i += 1) {
      cur = step(cur, { type: 'wait' }, CONTENT_PACK);
      trace.push(cur);
    }
    expect(hashValue(trace)).toBe(hashValue(JSON.parse(JSON.stringify(trace))));

    // Shared medium plain object (work > 16)
    const medium = {
      vals: Array.from({ length: 32 }, (_, idx) => ({ id: `n${String(idx)}`, score: idx * 7 })),
    };
    const sharedMedium = { first: medium, second: medium, third: medium };
    expect(hashValue(sharedMedium)).toBe(hashValue(JSON.parse(JSON.stringify(sharedMedium))));

    // Acyclic diamond DAG within MAX_HASH_NODES (depth 12 = 12,287 expanded nodes)
    const dag12 = makeDiamondDag(12, 42);
    expect(hashValue(dag12)).toBe(hashValue(JSON.parse(JSON.stringify(dag12))));
  });

  it('keeps sub-50ms DoS bounds on adversarial diamond DAGs (depth 20/25/50/200), 3-strand ladder, wide fanout, and repeated huge string bombs', () => {
    hashValue(makeDiamondDag(5, 1));

    for (const depth of [20, 25, 50, 200] as const) {
      const t0 = performance.now();
      const hA = hashValue(makeDiamondDag(depth, 1));
      const ms = performance.now() - t0;
      expect(ms, `diamond depth=${String(depth)} elapsed`).toBeLessThan(50);
      expect(hA).toMatch(/^[0-9a-f]{32}$/);
      expect(hashValue(makeDiamondDag(depth, 1))).toBe(hA);
      expect(hashValue(makeDiamondDag(depth, 2))).not.toBe(hA);
    }

    const tLadder3 = performance.now();
    const hLadder3 = hashValue(makeThreeStrandLadderDag(50));
    expect(performance.now() - tLadder3).toBeLessThan(50);
    expect(hLadder3).toBe(hashValue(makeThreeStrandLadderDag(50)));

    const tWide = performance.now();
    const hWide = hashValue(makeWideFanoutDag(20, 100));
    expect(performance.now() - tWide).toBeLessThan(50);
    expect(hWide).toBe(hashValue(makeWideFanoutDag(20, 100)));

    // Repeated large-string object bomb (1000 x 200KB = 200MB if naively replayed)
    const bigStrObj = { payload: 'a'.repeat(200_000) };
    const strBomb = new Array<unknown>(1000).fill(bigStrObj);
    const tStr = performance.now();
    const hStr = hashValue(strBomb);
    expect(performance.now() - tStr).toBeLessThan(50);
    expect(hStr).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue(new Array<unknown>(1000).fill({ payload: 'a'.repeat(200_000) }))).toBe(hStr);

    // Depth limit and circular refs still throw cleanly
    expect(() => hashValue(makeDiamondDag(520, 1))).toThrow(RangeError);
    const cyc: Record<string, unknown> = makeDiamondDag(10, 1);
    cyc['self'] = cyc;
    expect(() => hashValue(cyc)).toThrow(TypeError);
  });
});

describe('[R161-7][P2] Exported battle helpers hardened against revoked Proxies, throwing getters, and 1e7 sparse arrays (< 15ms)', () => {
  const baseRun = createThemedRun(161301);
  const lead = baseRun.party.members[0]!;
  const bench = baseRun.party.members[1]!;

  function makeThrowingUnit(): CreatureInstance {
    const u = { ...lead };
    for (const prop of ['hp', 'maxHp', 'row', 'uid', 'speciesId', 'clan', 'weakness', 'hostility', 'statuses', 'shield', 'atk', 'def'] as const) {
      Object.defineProperty(u, prop, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error(`boom unit.${prop}`);
        },
      });
    }
    return u;
  }

  it('1. syncPartyRows survives revoked Proxies, throwing getters, and 1e7 sparse arrays in < 15ms', () => {
    const revArr = makeRevokedProxy<CreatureInstance[]>([lead]);
    const revUnit = makeRevokedProxy({ ...lead });
    const throwingUnit = makeThrowingUnit();

    expect(() => syncPartyRows(revArr, 0)).not.toThrow();
    expect(syncPartyRows(revArr, 0)).toEqual([]);
    expect(() => syncPartyRows([revUnit, bench], 1)).not.toThrow();
    expect(() => syncPartyRows([throwingUnit, bench], 1)).not.toThrow();
    const mixed = syncPartyRows([revUnit, bench], 1);
    expect(mixed[1]?.row).toBe('front');
    expect(() => hashValue(mixed)).not.toThrow();

    const sparse = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, { 0: lead });
    const t0 = performance.now();
    const res = syncPartyRows(sparse.array, 0);
    expect(performance.now() - t0).toBeLessThan(15);
    expect(sparse.getOverCapReads()).toBe(0);
    expect(res.length).toBeLessThanOrEqual(64);
    expect(res[0]?.row).toBe('front');
  });

  it('2. syncEnemyRows survives revoked Proxies, throwing getters, and 1e7 sparse arrays in < 15ms', () => {
    const revArr = makeRevokedProxy<CreatureInstance[]>([lead]);
    const revUnit = makeRevokedProxy({ ...lead });
    const throwingUnit = makeThrowingUnit();
    const backEnemy: CreatureInstance = { ...bench, row: 'back' };

    expect(() => syncEnemyRows(revArr)).not.toThrow();
    expect(syncEnemyRows(revArr)).toEqual([]);
    expect(() => syncEnemyRows([revUnit, backEnemy])).not.toThrow();
    expect(() => syncEnemyRows([throwingUnit, backEnemy])).not.toThrow();
    const synced = syncEnemyRows([revUnit, backEnemy]);
    expect(synced[1]?.row).toBe('front');
    expect(() => hashValue(synced)).not.toThrow();

    const sparse = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, { 0: backEnemy });
    const t0 = performance.now();
    const res = syncEnemyRows(sparse.array);
    expect(performance.now() - t0).toBeLessThan(15);
    expect(sparse.getOverCapReads()).toBe(0);
    expect(res.length).toBeLessThanOrEqual(64);
    expect(res[0]?.row).toBe('front');
  });

  it('3. applyPostBattleRecovery survives revoked Proxies, throwing getters, revoked events, and 1e7 sparse members in < 15ms', () => {
    const revParty = makeRevokedProxy({ ...baseRun.party });
    const revMembers = makeRevokedProxy<CreatureInstance[]>([lead]);
    const revUnit = makeRevokedProxy({ ...lead });
    const revEvents = makeRevokedProxy<SimEvent[]>([]);
    const damaged: CreatureInstance = { ...lead, hp: Math.max(1, lead.maxHp - 10) };

    expect(() => applyPostBattleRecovery(revParty, [])).not.toThrow();
    expect(() => applyPostBattleRecovery({ ...baseRun.party, members: revMembers }, [])).not.toThrow();
    expect(() => applyPostBattleRecovery({ ...baseRun.party, members: [revUnit, damaged] }, [])).not.toThrow();
    expect(() => applyPostBattleRecovery({ ...baseRun.party, members: [makeThrowingUnit(), damaged] }, revEvents)).not.toThrow();

    const events: SimEvent[] = [];
    const recovered = applyPostBattleRecovery({ ...baseRun.party, members: [revUnit, damaged] }, events);
    expect(recovered.members[1]!.hp).toBeGreaterThan(damaged.hp);
    expect(() => hashValue(recovered)).not.toThrow();

    const sparse = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, { 0: damaged });
    const t0 = performance.now();
    const res = applyPostBattleRecovery({ ...baseRun.party, members: sparse.array }, []);
    expect(performance.now() - t0).toBeLessThan(15);
    expect(sparse.getOverCapReads()).toBe(0);
    expect(res.members.length).toBeLessThanOrEqual(64);
    expect(res.members[0]!.hp).toBeGreaterThan(damaged.hp);
  });

  it('4. clearBattleStatuses survives revoked unit Proxy, revoked statuses Proxy, throwing getters, and 1e7 sparse statuses in < 15ms', () => {
    const revUnit = makeRevokedProxy({ ...lead });
    const revStatuses = makeRevokedProxy<CreatureInstance['statuses']>([]);
    const throwingUnit = makeThrowingUnit();

    expect(() => clearBattleStatuses(revUnit)).not.toThrow();
    expect(() => clearBattleStatuses({ ...lead, statuses: revStatuses })).not.toThrow();
    expect(() => clearBattleStatuses(throwingUnit)).not.toThrow();
    const cleanedRevStatuses = clearBattleStatuses({ ...lead, statuses: revStatuses });
    expect(cleanedRevStatuses.statuses).toEqual([]);
    expect(() => hashValue(clearBattleStatuses(revUnit))).not.toThrow();

    const sparseStatuses = makeTrackedSparseArray<CreatureInstance['statuses'][number]>(10_000_000, 64);
    const t0 = performance.now();
    const res = clearBattleStatuses({
      ...lead,
      statuses: sparseStatuses.array as CreatureInstance['statuses'],
    });
    expect(performance.now() - t0).toBeLessThan(15);
    expect(sparseStatuses.getOverCapReads()).toBe(0);
    expect(res.statuses).toEqual([]);
  });

  it('5. selectFullPartyReplacementSlot survives revoked Proxies, throwing getters, and 1e7 sparse party/species in < 15ms', () => {
    const revMembers = makeRevokedProxy<CreatureInstance[]>([lead]);
    const revUnit = makeRevokedProxy({ ...lead });
    const revContent = makeRevokedProxy<ContentPack>({ ...CONTENT_PACK });

    expect(() => selectFullPartyReplacementSlot(revMembers, 0, bench, undefined, CONTENT_PACK)).not.toThrow();
    expect(selectFullPartyReplacementSlot(revMembers, 0, bench, undefined, CONTENT_PACK)).toBe(-1);
    expect(() => selectFullPartyReplacementSlot([revUnit, bench], 0, revUnit, undefined, revContent)).not.toThrow();
    expect(() => selectFullPartyReplacementSlot([makeThrowingUnit(), bench], 0, bench, undefined, CONTENT_PACK)).not.toThrow();

    const sparseMembers = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, { 0: lead, 1: bench });
    const sparseSpecies = makeTrackedSparseArray<ContentPack['species'][number]>(10_000_000, 512, {
      0: CONTENT_PACK.species[0]!,
    });
    const sparsePack: ContentPack = {
      ...CONTENT_PACK,
      species: sparseSpecies.array,
    };
    const t0 = performance.now();
    const slot = selectFullPartyReplacementSlot(sparseMembers.array, 0, bench, undefined, sparsePack);
    expect(performance.now() - t0).toBeLessThan(15);
    expect(sparseMembers.getOverCapReads()).toBe(0);
    expect(sparseSpecies.getOverCapReads()).toBe(0);
    expect(Number.isInteger(slot)).toBe(true);
  });

  it('6. computePactFactors survives revoked Proxies, throwing getters, and 1e7 sparse members/species/brokenEnemyUids in < 15ms', () => {
    const revTarget = makeRevokedProxy({ ...lead });
    const revParty = makeRevokedProxy<PartyState>({ ...baseRun.party });
    const revMembers = makeRevokedProxy<CreatureInstance[]>([lead]);
    const revContent = makeRevokedProxy<ContentPack>({ ...CONTENT_PACK });
    const revBroken = makeRevokedProxy<string[]>([]);
    const revHits = makeRevokedProxy<Record<string, number>>({});

    expect(() =>
      computePactFactors(revTarget, revParty, 0, false, false, 1, revContent, 0, 0, revBroken, revHits),
    ).not.toThrow();
    expect(() =>
      computePactFactors(
        makeThrowingUnit(),
        { ...baseRun.party, members: revMembers },
        0,
        true,
        true,
        1,
        CONTENT_PACK,
        0,
        0,
        [revTarget as unknown as string],
        revHits,
      ),
    ).not.toThrow();
    const safeRes = computePactFactors(
      revTarget,
      { ...baseRun.party, members: [revTarget, lead] },
      0,
      false,
      false,
      1,
      revContent,
      0,
      0,
      revBroken,
      revHits,
    );
    expect(() => hashValue(safeRes)).not.toThrow();

    const sparseMembers = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, { 0: lead });
    const sparseSpecies = makeTrackedSparseArray<ContentPack['species'][number]>(10_000_000, 512, {
      0: CONTENT_PACK.species[0]!,
    });
    const sparseBroken = makeTrackedSparseArray<string>(10_000_000, 256, { 0: lead.uid });
    const t0 = performance.now();
    const res = computePactFactors(
      lead,
      { ...baseRun.party, members: sparseMembers.array },
      0,
      true,
      false,
      1,
      { ...CONTENT_PACK, species: sparseSpecies.array },
      0,
      0,
      sparseBroken.array,
    );
    expect(performance.now() - t0).toBeLessThan(15);
    expect(sparseMembers.getOverCapReads()).toBe(0);
    expect(sparseSpecies.getOverCapReads()).toBe(0);
    expect(sparseBroken.getOverCapReads()).toBe(0);
    expect(Number.isFinite(res.chanceBp)).toBe(true);
  });

  it('7. buildEnemyIntents survives revoked Proxies, throwing getters, and 1e7 sparse enemies/partyMembers in < 15ms', () => {
    const revEnemies = makeRevokedProxy<CreatureInstance[]>([lead]);
    const revUnit = makeRevokedProxy({ ...lead });
    const revPartyMembers = makeRevokedProxy<CreatureInstance[]>([lead]);
    const revCooldowns = makeRevokedProxy<Record<string, number>>({});
    const revContent = makeRevokedProxy<ContentPack>({ ...CONTENT_PACK });

    expect(() =>
      buildEnemyIntents(revEnemies, revUnit, 1, revContent, revCooldowns, 1, revPartyMembers),
    ).not.toThrow();
    expect(() =>
      buildEnemyIntents([revUnit, makeThrowingUnit(), lead], revUnit, 1, CONTENT_PACK, revCooldowns, 1, [revUnit, bench]),
    ).not.toThrow();

    const sparseEnemies = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, { 0: lead });
    const sparseParty = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, { 0: bench });
    const t0 = performance.now();
    const intents = buildEnemyIntents(sparseEnemies.array, bench, 1, CONTENT_PACK, {}, 1, sparseParty.array);
    expect(performance.now() - t0).toBeLessThan(15);
    expect(sparseEnemies.getOverCapReads()).toBe(0);
    expect(sparseParty.getOverCapReads()).toBe(0);
    expect(intents.length).toBe(1);
    expect(() => hashValue(intents)).not.toThrow();
  });

  it('8. sumHealEventsSince survives revoked Proxies, throwing getters, non-finite amounts, and 1e7 sparse events in < 15ms', () => {
    const revEvents = makeRevokedProxy<SimEvent[]>([]);
    const revEv = makeRevokedProxy<SimEvent>({
      type: 'heal_resolved',
      actorUid: 'a',
      targetUid: 'a',
      amount: 10,
      resultingHp: 20,
    });
    const throwingEv = {} as SimEvent;
    Object.defineProperty(throwingEv, 'type', {
      enumerable: true,
      get() {
        throw new Error('boom ev.type');
      },
    });
    const validHeal: SimEvent = {
      type: 'heal_resolved',
      actorUid: 'a',
      targetUid: 'a',
      amount: 12,
      resultingHp: 30,
    };
    const nanHeal = {
      type: 'heal_resolved',
      actorUid: 'a',
      targetUid: 'a',
      amount: Number.NaN,
      resultingHp: 30,
    } as unknown as SimEvent;

    expect(() => sumHealEventsSince(revEvents, 0)).not.toThrow();
    expect(sumHealEventsSince(revEvents, 0)).toBe(0);
    expect(sumHealEventsSince([revEv, throwingEv, nanHeal, validHeal], 0)).toBe(12);
    expect(sumHealEventsSince([validHeal], Number.NaN)).toBe(12);
    expect(sumHealEventsSince([validHeal], -5)).toBe(12);

    const sparseEvents = makeTrackedSparseArray<SimEvent>(10_000_000, 4096, { 0: validHeal });
    const t0 = performance.now();
    const total = sumHealEventsSince(sparseEvents.array, 0);
    expect(performance.now() - t0).toBeLessThan(15);
    expect(sparseEvents.getOverCapReads()).toBe(0);
    expect(total).toBe(12);
  });

  it('9. preserves strict simApi exports [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });
});

describe('[R161 R2 Red-Team Findings e155d920] 1 P0 + 2 P1 + 3 P2 regressions', () => {
  const baseRun = createUnthemedRun(161401);
  const lead = baseRun.party.members[0]!;
  const bench1 = baseRun.party.members[1]!;

  it('[P0-1a] fast-path cross-slot getter (members[1].hp poisons members[0].hp) & slow-path sibling getter poisoning members[0].hp never crash step()', () => {
    // 1. Fast path: sim-owned s where rawMembers[1].hp getter installs throwing getter on rawMembers[0].hp
    {
      const s = step(createUnthemedRun(161402), { type: 'wait' }, CONTENT_PACK);
      const m0 = s.party.members[0]!;
      const m1 = s.party.members[1]!;
      Object.defineProperty(m1, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          Object.defineProperty(m0, 'hp', {
            enumerable: true,
            configurable: true,
            get() {
              throw new Error('poisoned m0.hp');
            },
          });
          return 25;
        },
      });
      let out!: RunState;
      expect(() => {
        out = step(s, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      }).not.toThrow();
      expect(out.party.members.every((m) => m != null)).toBe(true);
      expect(() => stateHash(out)).not.toThrow();
    }

    // 2. Slow path: sibling getter on state poisons reused sim-owned party.members[0].hp with a throwing getter
    {
      const sim = step(createUnthemedRun(161403), { type: 'wait' }, CONTENT_PACK);
      const m0 = sim.party.members[0]!;
      const slowState: Record<string, unknown> = { ...sim };
      Object.defineProperty(slowState, 'zzzPoison', {
        enumerable: true,
        configurable: true,
        get() {
          Object.defineProperty(m0, 'hp', {
            enumerable: true,
            configurable: true,
            get() {
              throw new Error('sibling poisoned m0.hp');
            },
          });
          return 1;
        },
      });
      let out!: RunState;
      expect(() => {
        out = step(slowState as unknown as RunState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      }).not.toThrow();
      expect(out.party.members.every((m) => m != null)).toBe(true);
      expect(() => stateHash(out)).not.toThrow();
    }
  });

  it('[P0-1b] clamps empty-party OOB activeIndex to 0 and decrements/syncs activeIndex when dropCorrupted removes slots < activeIndex', () => {
    // 1. All members revoked with activeIndex=2 -> { members: [], activeIndex: 0 } (never OOB activeIndex: 2!)
    {
      const s = step(createUnthemedRun(161404), { type: 'wait' }, CONTENT_PACK);
      const rev0 = makeRevokedProxy({ ...s.party.members[0]! });
      const allRevoked: RunState = {
        ...s,
        party: { members: [rev0], activeIndex: 2, maxSize: 3 },
      };
      const out = step(allRevoked, { type: 'wait' }, CONTENT_PACK);
      expect(out.party.members).toEqual([]);
      expect(out.party.activeIndex).toBe(0);
      expect(() => stateHash(out)).not.toThrow();
    }

    // 2. [revokedProxy, m1, m2] with activeIndex=2 (pointing at m2) -> drops slot 0, shifts activeIndex 2 -> 1 (still m2) and syncs row='front'
    {
      const s = step(createUnthemedRun(161405), { type: 'wait' }, CONTENT_PACK);
      const m1 = s.party.members[1]!;
      const m2 = s.party.members[2]!;
      const rev0 = makeRevokedProxy({ ...s.party.members[0]! });
      const shifted: RunState = {
        ...s,
        party: {
          members: [rev0, { ...m1, row: 'back' }, { ...m2, row: 'back' }],
          activeIndex: 2,
          maxSize: 3,
        },
      };
      const out = step(shifted, { type: 'wait' }, CONTENT_PACK);
      expect(out.party.members.map((m) => m.uid)).toEqual([m1.uid, m2.uid]);
      expect(out.party.activeIndex).toBe(1);
      expect(out.party.members[1]!.row).toBe('front');
      expect(out.party.members[0]!.row).toBe('back');
      expect(() => stateHash(out)).not.toThrow();
    }

    // 3. [revokedProxy, m1, m2] with activeIndex=1 (pointing at m1) -> drops slot 0, shifts activeIndex 1 -> 0 (still m1) and syncs row='front'
    {
      const s = step(createUnthemedRun(161406), { type: 'wait' }, CONTENT_PACK);
      const m1 = s.party.members[1]!;
      const m2 = s.party.members[2]!;
      const rev0 = makeRevokedProxy({ ...s.party.members[0]! });
      const shifted: RunState = {
        ...s,
        party: {
          members: [rev0, { ...m1, row: 'back' }, { ...m2, row: 'front' }],
          activeIndex: 1,
          maxSize: 3,
        },
      };
      const out = step(shifted, { type: 'wait' }, CONTENT_PACK);
      expect(out.party.members.map((m) => m.uid)).toEqual([m1.uid, m2.uid]);
      expect(out.party.activeIndex).toBe(0);
      expect(out.party.members[0]!.row).toBe('front');
      expect(out.party.members[1]!.row).toBe('back');
      expect(() => stateHash(out)).not.toThrow();
    }
  });

  it('[P1-1] prevents recursive ByteBufferSink amplification DoS on 18-element array of 450-deep 100KB-leaf chain (< 50ms)', () => {
    let n: Record<string, unknown> = { payload: 'a'.repeat(100_000) };
    for (let i = 0; i < 450; i += 1) {
      n = { next: n };
    }
    const bomb = new Array<unknown>(18).fill(n);

    // Warm JIT
    hashValue({ a: [1, 2], b: [1, 2] });

    const t0 = performance.now();
    const h = hashValue(bomb);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(50);
    expect(h).toMatch(/^[0-9a-f]{32}$/);

    // Deterministic repeat & overflow early-abort on 22-element chain (> 4 MiB total)
    expect(hashValue(bomb)).toBe(h);
    const bomb22 = new Array<unknown>(22).fill(n);
    const t22 = performance.now();
    const h22 = hashValue(bomb22);
    expect(performance.now() - t22).toBeLessThan(50);
    expect(h22).toMatch(/^[0-9a-f]{32}$/);
  });

  it('[P2-1] guards effectiveUnitSpd, decayTransientStatuses, and clearBattleStatuses (-0 weakness) against revoked Proxies & throwing getters', () => {
    const revUnit = makeRevokedProxy({ ...lead });
    const throwingSpd = { ...lead };
    Object.defineProperty(throwingSpd, 'spd', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom spd');
      },
    });
    const throwingHp = { ...lead };
    Object.defineProperty(throwingHp, 'hp', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom hp');
      },
    });
    const revStatuses = makeRevokedProxy<CreatureInstance['statuses']>([]);

    expect(() => effectiveUnitSpd(revUnit)).not.toThrow();
    expect(effectiveUnitSpd(revUnit)).toBe(1);
    expect(() => effectiveUnitSpd(throwingSpd)).not.toThrow();
    expect(effectiveUnitSpd(throwingSpd)).toBe(1);

    expect(() => decayTransientStatuses(revUnit)).not.toThrow();
    expect(() => decayTransientStatuses(throwingHp)).not.toThrow();
    expect(() => decayTransientStatuses({ ...lead, statuses: revStatuses })).not.toThrow();

    // clearBattleStatuses normalizes -0 weakness to +0
    const negZeroWeakness = clearBattleStatuses({ ...lead, statuses: [], shield: 0, weakness: -0 });
    expect(Object.is(negZeroWeakness.weakness, -0)).toBe(false);
    expect(Object.is(negZeroWeakness.weakness, 0)).toBe(true);
  });

  it('[P2-2] computePactFactors sanitizes NaN/Infinity weakness/hostility and guards Symbol livingEnemyCount', () => {
    const nanTarget: CreatureInstance = {
      ...lead,
      weakness: Number.NaN,
      hostility: Number.POSITIVE_INFINITY,
    };
    const res1 = computePactFactors(nanTarget, baseRun.party, Number.NaN, false, false, 1, CONTENT_PACK);
    expect(Number.isFinite(res1.weakness)).toBe(true);
    expect(Number.isFinite(res1.hostility)).toBe(true);
    expect(Number.isFinite(res1.breakdown.weaknessBp)).toBe(true);
    expect(Number.isFinite(res1.breakdown.hostilityPenaltyBp)).toBe(true);
    expect(() => hashValue(res1)).not.toThrow();

    // Symbol livingEnemyCount on clear_adds species must not throw TypeError
    const clearAddsSpecies = CONTENT_PACK.species.find((s) => s.bondCondition?.kind === 'clear_adds');
    const clearAddsTarget: CreatureInstance = {
      ...lead,
      speciesId: clearAddsSpecies?.id ?? lead.speciesId,
    };
    expect(() =>
      computePactFactors(
        clearAddsTarget,
        baseRun.party,
        0,
        false,
        false,
        Symbol('enemyCount') as unknown as number,
        CONTENT_PACK,
      ),
    ).not.toThrow();
  });

  it('[P2-3] applyPostBattleRecovery never duplicates heal_resolved events when a later member throws mid-loop', () => {
    const damagedLead: CreatureInstance = {
      ...lead,
      hp: Math.max(1, lead.maxHp - 10),
    };
    const throwingSecond: CreatureInstance = {
      ...bench1,
      hp: Math.max(1, bench1.maxHp - 10),
    };
    Object.defineProperty(throwingSecond, 'uid', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom second uid');
      },
    });
    const events: SimEvent[] = [];
    const recovered = applyPostBattleRecovery(
      { members: [damagedLead, throwingSecond], activeIndex: 0, maxSize: 3 },
      events,
    );
    expect(recovered.members[0]!.hp).toBeGreaterThan(damagedLead.hp);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('heal_resolved');
  });

  it('[P0-R2-1] themed F1-F4 fast path (floorThemeMode: true, clean relics) guards cross-slot members[1].hp getter poisoning members[0].hp on switch_active(0) & wait', () => {
    for (const input of [
      { type: 'switch_active', memberIndex: 0 } as const,
      { type: 'wait' } as const,
    ]) {
      const s = step(createThemedRun(161501), { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(s.floorTheme?.ruleId).toBeDefined();
      expect(s.party.activeIndex).toBe(1);
      const m0 = s.party.members[0]!;
      const m1 = s.party.members[1]!;
      Object.defineProperty(m1, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          Object.defineProperty(m0, 'hp', {
            enumerable: true,
            configurable: true,
            get() {
              throw new Error('BOOM_THEMED_M0');
            },
          });
          return 25;
        },
      });

      let out!: RunState;
      expect(() => {
        out = step(s, input, CONTENT_PACK);
      }, `themed cross-slot TOCTOU on ${input.type}`).not.toThrow();
      expect(
        out.party.members.every((m) => m != null),
        `themed cross-slot TOCTOU on ${input.type} must leave 0 null members`,
      ).toBe(true);
      expect(() => stateHash(out), `stateHash after themed ${input.type}`).not.toThrow();
    }
  });
});
