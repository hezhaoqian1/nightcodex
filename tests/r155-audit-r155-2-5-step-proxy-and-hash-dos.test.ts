import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { stateHash as hashValue } from '../src/sim/hash';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CodexSnapshot,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type Input,
  type Point,
  type RngState,
  type RunState,
  type RunStats,
} from '../src/sim/index';

const STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function createFullRun(seed = 155001): RunState {
  return createRun(seed, {
    starterParty: STARTER_PARTY,
    maxFloors: 5,
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    dedupeFloorEncounters: true,
    battleRewardMode: true,
    relicSynergyMode: true,
    eliteTrialMode: true,
    altarMode: true,
    secretRoomMode: true,
  });
}

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    state = step(ready, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function makeRevokedProxy<T extends object>(target: T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeDiamondDag(depth: number, leafVal = 1): Record<string, unknown> {
  let node: Record<string, unknown> = { leaf: leafVal };
  for (let i = 0; i < depth; i += 1) {
    node = { left: node, right: node };
  }
  return node;
}

function makeTwoStrandLadderDag(depth: number): Record<string, unknown> {
  let a: Record<string, unknown> = { tag: 'a', v: 1 };
  let b: Record<string, unknown> = { tag: 'b', v: 2 };
  for (let i = 0; i < depth; i += 1) {
    const nextA = { x: a, y: b };
    const nextB = { x: b, y: a };
    a = nextA;
    b = nextB;
  }
  return { a, b };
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

describe('[R155-2][P0] Top-level step() revoked-Proxy and TOCTOU single-read hardening', () => {
  it('1. never throws when rawState is a revoked Proxy, throwing-trap Proxy, or self-revoking Proxy across all input kinds', () => {
    const base = createFullRun(155101);
    const revokedState = makeRevokedProxy({ ...base });

    const inputs: readonly (Input | null)[] = [
      { type: 'wait' },
      { type: 'move', dir: 'right' },
      { type: 'interact' },
      { type: 'descend' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'use_skill', skillIndex: 0 },
      { type: 'attempt_pact' },
      { type: 'flee' },
      { type: 'restart' },
      { type: 'restart', seed: 155102 },
      null,
    ];

    for (const inp of inputs) {
      let res: RunState | undefined;
      expect(() => {
        res = step(revokedState, inp as Input, CONTENT_PACK);
      }, `revoked rawState with input=${JSON.stringify(inp)}`).not.toThrow();
      expect(res).toBe(revokedState);
    }

    // Non-revoked Proxy whose ownKeys trap throws
    const throwingOwnKeysProxy = new Proxy({ ...base }, {
      ownKeys() {
        throw new TypeError('boom ownKeys');
      },
    });
    expect(() => step(throwingOwnKeysProxy, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(step(throwingOwnKeysProxy, { type: 'wait' }, CONTENT_PACK)).toBe(throwingOwnKeysProxy);

    // Non-revoked Proxy whose getPrototypeOf trap throws
    const throwingProtoProxy = new Proxy({ ...base }, {
      getPrototypeOf() {
        throw new TypeError('boom getPrototypeOf');
      },
    });
    expect(() => step(throwingProtoProxy, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(step(throwingProtoProxy, { type: 'wait' }, CONTENT_PACK)).toBe(throwingProtoProxy);

    // Self-revoking Proxy that revokes itself mid-snapshot on first property read
    const selfRev = Proxy.revocable({ ...base }, {
      getOwnPropertyDescriptor(target, prop) {
        if (prop === 'dungeon') {
          selfRev.revoke();
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    expect(() => step(selfRev.proxy, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
  });

  it('2. never throws on revoked Proxy input, throwing input getters, or TOCTOU flipping input getters', () => {
    const s1 = step(createFullRun(155103), { type: 'wait' }, CONTENT_PACK);
    const revokedInput = makeRevokedProxy<Input>({ type: 'wait' });

    let afterRevokedInput!: RunState;
    expect(() => {
      afterRevokedInput = step(s1, revokedInput, CONTENT_PACK);
    }).not.toThrow();
    expect(afterRevokedInput.tick).toBe(s1.tick + 1);
    expect(afterRevokedInput.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'wait', reason: 'unknown_input' },
    ]);
    expect(() => stateHash(afterRevokedInput)).not.toThrow();

    // Throwing input.type getter
    const throwingTypeInput = {} as Input;
    Object.defineProperty(throwingTypeInput, 'type', {
      enumerable: true,
      get() {
        throw new Error('boom input.type');
      },
    });
    let afterThrowingType!: RunState;
    expect(() => {
      afterThrowingType = step(s1, throwingTypeInput, CONTENT_PACK);
    }).not.toThrow();
    expect(afterThrowingType.tick).toBe(s1.tick + 1);
    expect(afterThrowingType.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'unknown_input',
    });
    expect(stateHash(afterThrowingType)).toBe(stateHash(afterRevokedInput));

    // Throwing payload getters must fail closed as unknown_input (e.g. throwing restart.seed must NOT restart)
    const throwingSeedRestart = { type: 'restart' } as unknown as Input;
    Object.defineProperty(throwingSeedRestart, 'seed', {
      enumerable: true,
      get() {
        throw new Error('boom input.seed');
      },
    });
    let afterThrowingSeed!: RunState;
    expect(() => {
      afterThrowingSeed = step(s1, throwingSeedRestart, CONTENT_PACK);
    }).not.toThrow();
    expect(afterThrowingSeed.seed).toBe(s1.seed);
    expect(afterThrowingSeed.tick).toBe(s1.tick + 1);
    expect(afterThrowingSeed.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'unknown_input',
    });

    const throwingDirMove = { type: 'move' } as unknown as Input;
    Object.defineProperty(throwingDirMove, 'dir', {
      enumerable: true,
      get() {
        throw new Error('boom input.dir');
      },
    });
    let afterThrowingDir!: RunState;
    expect(() => {
      afterThrowingDir = step(s1, throwingDirMove, CONTENT_PACK);
    }).not.toThrow();
    expect(afterThrowingDir.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'unknown_input',
    });

    // TOCTOU flipping input.type getter: read #1 -> 'wait', read #2 -> throws
    let typeReads = 0;
    const flippingTypeInput = {} as Input;
    Object.defineProperty(flippingTypeInput, 'type', {
      enumerable: true,
      get() {
        typeReads += 1;
        if (typeReads === 1) {
          return 'wait';
        }
        throw new Error('input.type read twice');
      },
    });
    const cleanWait = step(s1, { type: 'wait' }, CONTENT_PACK);
    let afterFlipType!: RunState;
    expect(() => {
      afterFlipType = step(s1, flippingTypeInput, CONTENT_PACK);
    }).not.toThrow();
    expect(typeReads).toBe(1);
    expect(stateHash(afterFlipType)).toBe(stateHash(cleanWait));

    // TOCTOU flipping input.dir getter: read #1 -> 'right', read #2 -> throws
    let dirReads = 0;
    const flippingDirInput = { type: 'move' } as { type: 'move'; dir: Direction };
    Object.defineProperty(flippingDirInput, 'dir', {
      enumerable: true,
      get() {
        dirReads += 1;
        if (dirReads === 1) {
          return 'right';
        }
        throw new Error('input.dir read twice');
      },
    });
    const cleanMove = step(s1, { type: 'move', dir: 'right' }, CONTENT_PACK);
    let afterFlipDir!: RunState;
    expect(() => {
      afterFlipDir = step(s1, flippingDirInput, CONTENT_PACK);
    }).not.toThrow();
    expect(dirReads).toBe(1);
    expect(stateHash(afterFlipDir)).toBe(stateHash(cleanMove));

    // Hostile Symbol / throwing-valueOf payload fields never throw inside stepInternal
    const hostileValueOf = {
      valueOf() {
        throw new Error('boom valueOf');
      },
    };
    for (const hostileInput of [
      { type: 'use_skill', skillIndex: hostileValueOf },
      { type: 'use_skill', skillIndex: Symbol('s') },
      { type: 'switch_active', memberIndex: hostileValueOf },
      { type: 'choose_reward', optionIndex: hostileValueOf },
      { type: 'restart', seed: hostileValueOf },
      { type: 'move', dir: Symbol('dir') },
    ]) {
      let out!: RunState;
      expect(() => {
        out = step(s1, hostileInput as unknown as Input, CONTENT_PACK);
      }).not.toThrow();
      expect(() => stateHash(out)).not.toThrow();
    }
  });

  it('3. reads TOCTOU flipping rawState.dungeon at most once (plain, sim-owned, and Floor 4 corrode_tide) without crashing', () => {
    const base = createFullRun(155104);
    const simOwned = step(base, { type: 'wait' }, CONTENT_PACK);
    const f4CorrodeTide = descendToFloor(createFullRun(155105), 4);
    expect(f4CorrodeTide.floorTheme?.ruleId).toBe('corrode_tide');

    const variants: readonly {
      readonly label: string;
      readonly makeBase: () => RunState;
      readonly input: Input;
    }[] = [
      { label: 'plain move', makeBase: () => ({ ...base }), input: { type: 'move', dir: 'right' } },
      { label: 'plain wait', makeBase: () => ({ ...base }), input: { type: 'wait' } },
      {
        label: 'sim-owned mutated move',
        makeBase: () => step(base, { type: 'wait' }, CONTENT_PACK),
        input: { type: 'move', dir: 'right' },
      },
      {
        label: 'F4 corrode_tide move',
        makeBase: () => ({ ...f4CorrodeTide }),
        input: { type: 'move', dir: 'right' },
      },
      {
        label: 'F4 corrode_tide wait',
        makeBase: () => ({ ...f4CorrodeTide }),
        input: { type: 'wait' },
      },
    ];

    for (const tc of variants) {
      const cleanBaseline = step(tc.makeBase(), tc.input, CONTENT_PACK);

      // Variant A: read #1 returns valid DungeonFloor, read #2 returns null
      let readsToNull = 0;
      const stateA = tc.makeBase();
      const realDungeonA = stateA.dungeon;
      Object.defineProperty(stateA, 'dungeon', {
        enumerable: true,
        configurable: true,
        get() {
          readsToNull += 1;
          return readsToNull === 1 ? realDungeonA : (null as unknown as DungeonFloor);
        },
      });
      let resA!: RunState;
      expect(() => {
        resA = step(stateA, tc.input, CONTENT_PACK);
      }, `${tc.label} (flip->null)`).not.toThrow();
      expect(readsToNull, `${tc.label} (flip->null) read count`).toBe(1);
      expect(stateHash(resA), `${tc.label} (flip->null) hash parity`).toBe(
        stateHash(cleanBaseline),
      );

      // Variant B: read #1 returns valid DungeonFloor, read #2 throws
      let readsToThrow = 0;
      const stateB = tc.makeBase();
      const realDungeonB = stateB.dungeon;
      Object.defineProperty(stateB, 'dungeon', {
        enumerable: true,
        configurable: true,
        get() {
          readsToThrow += 1;
          if (readsToThrow === 1) {
            return realDungeonB;
          }
          throw new Error('rawState.dungeon read twice');
        },
      });
      let resB!: RunState;
      expect(() => {
        resB = step(stateB, tc.input, CONTENT_PACK);
      }, `${tc.label} (flip->throw)`).not.toThrow();
      expect(readsToThrow, `${tc.label} (flip->throw) read count`).toBe(1);
      expect(stateHash(resB), `${tc.label} (flip->throw) hash parity`).toBe(
        stateHash(cleanBaseline),
      );
    }

    // Confirm sim-owned reference reuse stays intact on clean unmodified s1
    const s2 = step(simOwned, { type: 'wait' }, CONTENT_PACK);
    expect(s2.party).toBe(simOwned.party);
    expect(s2.party.members).toBe(simOwned.party.members);
    expect(s2.relics).toBe(simOwned.relics);
  });

  it('4. single-reads TOCTOU getters on stats, rngState (including restart), codex, phase and guards revoked core sub-objects', () => {
    const base = createFullRun(155106);
    const cleanWait = step(base, { type: 'wait' }, CONTENT_PACK);
    const cleanRestart = step(base, { type: 'restart' }, CONTENT_PACK);

    // Flipping getters on stats, rngState, codex, phase -> each read strictly once
    const singleReadKeys = ['stats', 'rngState', 'codex', 'phase'] as const;
    for (const key of singleReadKeys) {
      let reads = 0;
      const s = { ...base };
      const orig = base[key];
      Object.defineProperty(s, key, {
        enumerable: true,
        configurable: true,
        get() {
          reads += 1;
          if (reads === 1) {
            return orig;
          }
          return null;
        },
      });
      let next!: RunState;
      expect(() => {
        next = step(s, { type: 'wait' }, CONTENT_PACK);
      }, `flipping ${key}`).not.toThrow();
      expect(reads, `flipping ${key} reads`).toBe(1);
      expect(stateHash(next), `flipping ${key} parity`).toBe(stateHash(cleanWait));
    }

    // Flipping rngState on restart without explicit seed -> read strictly once
    {
      let rngReads = 0;
      const s = { ...base };
      const origRng = base.rngState;
      Object.defineProperty(s, 'rngState', {
        enumerable: true,
        configurable: true,
        get() {
          rngReads += 1;
          return rngReads === 1 ? origRng : (null as unknown as RngState);
        },
      });
      let restarted!: RunState;
      expect(() => {
        restarted = step(s, { type: 'restart' }, CONTENT_PACK);
      }).not.toThrow();
      expect(rngReads).toBe(1);
      expect(stateHash(restarted)).toBe(stateHash(cleanRestart));
    }

    // Throwing getters on core fields fail closed cleanly without crashing
    for (const key of ['dungeon', 'stats', 'rngState', 'codex'] as const) {
      const s = { ...base };
      Object.defineProperty(s, key, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error(`boom ${key}`);
        },
      });
      expect(() => step(s, { type: 'wait' }, CONTENT_PACK), `throwing ${key}`).not.toThrow();
      expect(step(s, { type: 'wait' }, CONTENT_PACK)).toBe(s);
    }

    // Revoked Proxy stored as dungeon / stats / rngState / codex / playerPos / battle / content
    const revokedDungeonState: RunState = {
      ...base,
      dungeon: makeRevokedProxy({ ...base.dungeon }),
    };
    expect(() => step(revokedDungeonState, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(step(revokedDungeonState, { type: 'wait' }, CONTENT_PACK)).toBe(revokedDungeonState);

    const revokedPlayerPosState: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        playerPos: makeRevokedProxy<Point>({ ...base.dungeon.playerPos }),
      },
    };
    expect(() => step(revokedPlayerPosState, { type: 'move', dir: 'right' }, CONTENT_PACK)).not.toThrow();
    expect(step(revokedPlayerPosState, { type: 'move', dir: 'right' }, CONTENT_PACK)).toBe(
      revokedPlayerPosState,
    );

    const revokedStatsState: RunState = {
      ...base,
      stats: makeRevokedProxy<RunStats>({ ...base.stats }),
    };
    expect(() => step(revokedStatsState, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(step(revokedStatsState, { type: 'wait' }, CONTENT_PACK)).toBe(revokedStatsState);

    const revokedRngState: RunState = {
      ...base,
      rngState: makeRevokedProxy<RngState>([...base.rngState] as unknown as RngState),
    };
    expect(() => step(revokedRngState, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(step(revokedRngState, { type: 'wait' }, CONTENT_PACK)).toBe(revokedRngState);

    const revokedCodexState: RunState = {
      ...base,
      codex: makeRevokedProxy<CodexSnapshot>({ ...base.codex }),
    };
    expect(() => step(revokedCodexState, { type: 'wait' }, CONTENT_PACK)).not.toThrow();
    expect(step(revokedCodexState, { type: 'wait' }, CONTENT_PACK)).toBe(revokedCodexState);

    const revokedBattleState: RunState = {
      ...base,
      battle: makeRevokedProxy<NonNullable<RunState['battle']>>({} as NonNullable<RunState['battle']>),
    };
    expect(() => step(revokedBattleState, { type: 'wait' }, CONTENT_PACK)).not.toThrow();

    const revokedContent = makeRevokedProxy<ContentPack>({ ...CONTENT_PACK });
    expect(() => step(base, { type: 'wait' }, revokedContent)).not.toThrow();
  });
});

describe('[R155-5][P1] stateHash() DAG memoization, sparse-array O(populated), and bit-for-bit parity', () => {
  it('1. hashes diamond DAGs (depth 20, 25, 50, 200), ladder DAGs, and wide fanout DAGs in < 50ms deterministically', () => {
    // Warm up JIT on small DAG
    hashValue(makeDiamondDag(5, 1));

    // Depth 20 check first (fails fast before depth 25/50 if unmemoized O(2^d))
    const dag20A = makeDiamondDag(20, 1);
    const t20 = performance.now();
    const h20A = hashValue(dag20A);
    const ms20 = performance.now() - t20;
    expect(ms20).toBeLessThan(50);
    expect(h20A).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue(makeDiamondDag(20, 1))).toBe(h20A);

    // Depth 25
    const dag25A = makeDiamondDag(25, 1);
    const dag25B = makeDiamondDag(25, 1);
    const t25 = performance.now();
    const h25A = hashValue(dag25A);
    const ms25 = performance.now() - t25;
    expect(ms25).toBeLessThan(50);
    expect(h25A).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue(dag25B)).toBe(h25A);

    // Depth 50 (2^50 paths — impossible without DAG memoization!)
    const dag50A = makeDiamondDag(50, 1);
    const dag50B = makeDiamondDag(50, 1);
    const dag50DiffLeaf = makeDiamondDag(50, 2);
    const dag49 = makeDiamondDag(49, 1);
    const t50 = performance.now();
    const h50A = hashValue(dag50A);
    const ms50 = performance.now() - t50;
    expect(ms50).toBeLessThan(50);
    expect(h50A).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue(dag50B)).toBe(h50A);
    expect(hashValue(dag50DiffLeaf)).not.toBe(h50A);
    expect(hashValue(dag49)).not.toBe(h50A);

    // Depth 200 diamond DAG, depth 50 2-strand ladder DAG, and 100-way fanout depth 20 DAG
    const t200 = performance.now();
    const h200 = hashValue(makeDiamondDag(200, 1));
    expect(performance.now() - t200).toBeLessThan(50);
    expect(h200).toBe(hashValue(makeDiamondDag(200, 1)));

    const tLadder = performance.now();
    const hLadder = hashValue(makeTwoStrandLadderDag(50));
    expect(performance.now() - tLadder).toBeLessThan(50);
    expect(hLadder).toBe(hashValue(makeTwoStrandLadderDag(50)));

    const tWide = performance.now();
    const hWide = hashValue(makeWideFanoutDag(20, 100));
    expect(performance.now() - tWide).toBeLessThan(50);
    expect(hWide).toBe(hashValue(makeWideFanoutDag(20, 100)));

    // Depth limit (> 512) and circular refs inside DAG still throw cleanly
    const tDeep = performance.now();
    expect(() => hashValue(makeDiamondDag(520, 1))).toThrow(RangeError);
    expect(performance.now() - tDeep).toBeLessThan(50);

    const cyclicDag: Record<string, unknown> = makeDiamondDag(10, 1);
    cyclicDag['self'] = cyclicDag;
    expect(() => hashValue(cyclicDag)).toThrow(TypeError);
  });

  it('2. hashes 1M sparse arrays ([sp1M, sp1M, sp1M] and 100 distinct sp1M) in < 20ms while preserving canonical semantics', () => {
    const sp1M: unknown[] = [];
    sp1M.length = 1_000_000;

    // Warm up JIT
    const warm: unknown[] = [];
    warm.length = 10_000;
    hashValue(warm);

    const t0 = performance.now();
    const h3 = hashValue([sp1M, sp1M, sp1M]);
    const ms3 = performance.now() - t0;
    expect(ms3).toBeLessThan(20);
    expect(h3).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue([sp1M, sp1M, sp1M])).toBe(h3);

    // 3 DISTINCT 1M sparse arrays also finish fast and match structural hash of [sp1M, sp1M, sp1M]
    const distinct3 = Array.from({ length: 3 }, () => {
      const a: unknown[] = [];
      a.length = 1_000_000;
      return a;
    });
    const t3d = performance.now();
    const h3d = hashValue(distinct3);
    expect(performance.now() - t3d).toBeLessThan(20);
    expect(h3d).toBe(h3);

    // 1,000 repeated references to the same 1M sparse array memoize cleanly in < 20ms
    const repeated1000 = new Array<unknown>(1000).fill(sp1M);
    const tRep = performance.now();
    const hRep = hashValue(repeated1000);
    expect(performance.now() - tRep).toBeLessThan(20);
    expect(hRep).toMatch(/^[0-9a-f]{32}$/);

    // 10 DISTINCT 1M sparse arrays (10M logical slots > 4M sparse scan budget) fail fast with ASCII RangeError in < 20ms
    const distinct10 = Array.from({ length: 10 }, () => {
      const a: unknown[] = [];
      a.length = 1_000_000;
      return a;
    });
    const t10 = performance.now();
    let sparseBudgetErr: unknown = null;
    try {
      hashValue(distinct10);
    } catch (err) {
      sparseBudgetErr = err;
    }
    const ms10 = performance.now() - t10;
    expect(ms10).toBeLessThan(20);
    expect(sparseBudgetErr).toBeInstanceOf(RangeError);
    expect((sparseBudgetErr as Error).message).toMatch(/^[\x20-\x7e]+$/);

    // Sparse arrays with populated entries remain content-, index-, and length-sensitive
    const spA: unknown[] = [];
    spA.length = 1_000_000;
    spA[500_000] = { k: 1 };

    const spAWithUndef: unknown[] = [];
    spAWithUndef.length = 1_000_000;
    spAWithUndef[123] = undefined;
    spAWithUndef[500_000] = { k: 1 };

    const spDiffVal: unknown[] = [];
    spDiffVal.length = 1_000_000;
    spDiffVal[500_000] = { k: 2 };

    const spDiffIdx: unknown[] = [];
    spDiffIdx.length = 1_000_000;
    spDiffIdx[500_001] = { k: 1 };

    const spDiffLen: unknown[] = [];
    spDiffLen.length = 999_999;
    spDiffLen[500_000] = { k: 1 };

    expect(hashValue(spA)).toBe(hashValue(spAWithUndef));
    expect(hashValue(spA)).not.toBe(hashValue(sp1M));
    expect(hashValue(spA)).not.toBe(hashValue(spDiffVal));
    expect(hashValue(spA)).not.toBe(hashValue(spDiffIdx));
    expect(hashValue(spA)).not.toBe(hashValue(spDiffLen));

    // Sparse array getter single-read check
    let sparseGetterReads = 0;
    const spGetter: unknown[] = [];
    spGetter.length = 1_000_000;
    Object.defineProperty(spGetter, 777_777, {
      enumerable: true,
      get() {
        sparseGetterReads += 1;
        return 99;
      },
    });
    const spGetterRef: unknown[] = [];
    spGetterRef.length = 1_000_000;
    spGetterRef[777_777] = 99;
    expect(hashValue(spGetter)).toBe(hashValue(spGetterRef));
    expect(sparseGetterReads).toBe(1);

    // Small sparse array still matches dense equivalent
    const smallSparse: unknown[] = [];
    smallSparse[0] = 1;
    smallSparse[2] = 3;
    expect(hashValue(smallSparse)).toBe(hashValue([1, undefined, 3]));

    // Total visited-node budget rejects massive distinct-node trees fast with ASCII RangeError
    const hugeDense = new Array<number>(400_000).fill(1);
    const tBudget = performance.now();
    let budgetErr: unknown = null;
    try {
      hashValue(hugeDense);
    } catch (err) {
      budgetErr = err;
    }
    expect(performance.now() - tBudget).toBeLessThan(100);
    expect(budgetErr).toBeInstanceOf(RangeError);
    expect((budgetErr as Error).message).toMatch(/^[\x20-\x7e]+$/);

    // Sparse array inside diamond DAG + validation errors at high sparse index
    let spDag: unknown = sp1M;
    for (let i = 0; i < 40; i += 1) {
      spDag = { l: spDag, r: spDag };
    }
    const tSpDag = performance.now();
    const hSpDag = hashValue(spDag);
    expect(performance.now() - tSpDag).toBeLessThan(20);
    expect(hSpDag).toMatch(/^[0-9a-f]{32}$/);

    const spNan: unknown[] = [];
    spNan.length = 1_000_000;
    spNan[999_999] = Number.NaN;
    expect(() => hashValue(spNan)).toThrow(RangeError);

    const spMap: unknown[] = [];
    spMap.length = 1_000_000;
    spMap[999_999] = new Map();
    expect(() => hashValue(spMap)).toThrow(TypeError);

    const spCycle: unknown[] = [];
    spCycle.length = 1_000_000;
    spCycle[500_000] = spCycle;
    expect(() => hashValue(spCycle)).toThrow(TypeError);
  });

  it('3. preserves 100% bit-for-bit identical hashes across F1-F5 full-mode RunStates, JSON round-trip, and small shared refs', () => {
    const expectedBaseline = {
      f1_init: '79015cbf2c3606705a6dcf0c8ca57c42',
      f1_wait: '9244208350099b52e1acf71a35c22faf',
      f2_init: '5775d9d552db3fdba6de66616da65aeb',
      f2_wait: '575144d847c3c2644c047bfd88522925',
      f3_init: '7911b22209ec9bd27d71d5cf1c96035f',
      f3_wait: '99a7c71d416b9ee29cf5f61f167f408b',
      f4_init: 'c5cb807ce8b5d613a82182dac26341f8',
      f4_wait: '7a6ca165eaf8ca03265f9f0da6eefe27',
      f5_init: 'f2c0b6e6b32533b5b2b9f1dcdbfffaf5',
      f5_wait: 'c0c42c223da343641f5b2d73e52bb260',
    } as const;

    let s = createFullRun(155001);
    expect(stateHash(s)).toBe(expectedBaseline.f1_init);
    expect(stateHash(s)).toBe(stateHash(JSON.parse(JSON.stringify(s))));
    s = step(s, { type: 'wait' }, CONTENT_PACK);
    expect(stateHash(s)).toBe(expectedBaseline.f1_wait);
    expect(stateHash(s)).toBe(stateHash(JSON.parse(JSON.stringify(s))));

    const floorKeys = [
      ['f2_init', 'f2_wait'],
      ['f3_init', 'f3_wait'],
      ['f4_init', 'f4_wait'],
      ['f5_init', 'f5_wait'],
    ] as const;

    for (let idx = 0; idx < floorKeys.length; idx += 1) {
      const [initKey, waitKey] = floorKeys[idx]!;
      s = step(
        {
          ...s,
          dungeon: {
            ...s.dungeon,
            playerPos: { ...s.dungeon.stairsPos },
            stairsUnlocked: true,
          },
        },
        { type: 'descend' },
        CONTENT_PACK,
      );
      expect(stateHash(s), initKey).toBe(expectedBaseline[initKey]);
      expect(stateHash(s), `${initKey} round-trip`).toBe(stateHash(JSON.parse(JSON.stringify(s))));

      s = step(s, { type: 'wait' }, CONTENT_PACK);
      expect(stateHash(s), waitKey).toBe(expectedBaseline[waitKey]);
      expect(stateHash(s), `${waitKey} round-trip`).toBe(stateHash(JSON.parse(JSON.stringify(s))));
    }

    // Small shared object invariance
    const shared = { x: 7, y: 9 };
    expect(hashValue({ left: shared, right: shared })).toBe(
      hashValue({ left: { x: 7, y: 9 }, right: { x: 7, y: 9 } }),
    );
  });

  it('4. preserves strict simApi exports and sim purity invariants on src/sim/hash.ts', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
    const hashSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src', 'sim', 'hash.ts'),
      'utf8',
    );
    expect(hashSrc).toMatch(/^[\t\r\n\x20-\x7e]+$/);
    expect(hashSrc).not.toMatch(/\b\d+\.\d+\b/);
    expect(hashSrc).not.toMatch(
      /\b(?:Math\.random|Date\.now|localeCompare|window|document|process|Buffer)\b/,
    );
    expect(hashSrc).not.toMatch(/(?:from|import|require)\s*\(?['"](?:\.\.\/)+data|phaser|node:/i);
  });
});
