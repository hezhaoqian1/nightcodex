import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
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

    // Measure best of 3 runs to avoid single-quantum OS preemption noise under parallel Vitest load
    let h3 = '';
    let bestMs3 = Number.POSITIVE_INFINITY;
    for (let rep = 0; rep < 3; rep += 1) {
      const t0 = performance.now();
      h3 = hashValue([sp1M, sp1M, sp1M]);
      const elapsed = performance.now() - t0;
      if (elapsed < bestMs3) {
        bestMs3 = elapsed;
      }
    }
    expect(bestMs3).toBeLessThan(20);
    expect(h3).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue([sp1M, sp1M, sp1M])).toBe(h3);

    // 3 DISTINCT 1M sparse arrays also finish fast and match structural hash of [sp1M, sp1M, sp1M]
    const distinct3 = Array.from({ length: 3 }, () => {
      const a: unknown[] = [];
      a.length = 1_000_000;
      return a;
    });
    let h3d = '';
    let bestMs3d = Number.POSITIVE_INFINITY;
    for (let rep = 0; rep < 3; rep += 1) {
      const t3d = performance.now();
      h3d = hashValue(distinct3);
      const elapsed = performance.now() - t3d;
      if (elapsed < bestMs3d) {
        bestMs3d = elapsed;
      }
    }
    expect(bestMs3d).toBeLessThan(20);
    expect(h3d).toBe(h3);

    // 1,000 repeated references to the same 1M sparse array memoize cleanly in < 20ms
    const repeated1000 = new Array<unknown>(1000).fill(sp1M);
    let hRep = '';
    let bestMsRep = Number.POSITIVE_INFINITY;
    for (let rep = 0; rep < 3; rep += 1) {
      const tRep = performance.now();
      hRep = hashValue(repeated1000);
      const elapsed = performance.now() - tRep;
      if (elapsed < bestMsRep) {
        bestMsRep = elapsed;
      }
    }
    expect(bestMsRep).toBeLessThan(20);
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
    expect(ms10).toBeLessThan(50);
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

function enterRealFloor1Battle(seed = 155201): RunState {
  const base = createFullRun(seed);
  const enc = base.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  if (enc === undefined) {
    throw new Error('Expected at least one unresolved floor 1 encounter');
  }
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  for (const d of dirs) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (
      px >= 0 &&
      py >= 0 &&
      px < base.dungeon.width &&
      py < base.dungeon.height &&
      base.dungeon.tiles[py * base.dungeon.width + px] !== 'wall'
    ) {
      const staged: RunState = {
        ...base,
        dungeon: {
          ...base.dungeon,
          playerPos: { x: px, y: py },
          encounters: base.dungeon.encounters.map((e) =>
            e.id === enc.id ? e : { ...e, resolved: true },
          ),
        },
      };
      const entered = step(staged, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Failed to enter battle on floor 1');
}

describe('[R155 R2 Red-Team Findings] 2 P0 + 3 P1 + 2 P2 regressions', () => {
  it('[P0-1] single-reads battle descriptor, guards self-revoking getPrototypeOf battle Proxy, mid-clone sibling revocation, and isValidBattleObject sites', () => {
    const battleState = enterRealFloor1Battle(155201);
    const liveBattle = battleState.battle!;

    // 1a. Proxy rawState whose gOPD('battle') flips alive -> revoked on 2nd call
    let battleDescCalls = 0;
    const revokedBattle = makeRevokedProxy({ ...liveBattle });
    const flipBattleDescState = new Proxy({ ...battleState }, {
      getOwnPropertyDescriptor(target, prop) {
        if (prop === 'battle') {
          battleDescCalls += 1;
          return {
            value: battleDescCalls === 1 ? liveBattle : revokedBattle,
            writable: true,
            enumerable: true,
            configurable: true,
          };
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    let afterFlipDesc!: RunState;
    expect(() => {
      afterFlipDesc = step(flipBattleDescState, { type: 'flee' }, CONTENT_PACK);
    }).not.toThrow();
    // 1 explicit gOPD in trySnapshotStepEntryStateOnce + 1 internal enumerable check in Object.keys;
    // NEVER a 2nd value read inside cloneRunStateWithOverridesOrNull.
    expect(battleDescCalls).toBe(2);
    expect(afterFlipDesc.phase).toBe('explore');
    expect(() => stateHash(afterFlipDesc)).not.toThrow();

    // 1b. Self-revoking battle Proxy whose getPrototypeOf trap revokes itself
    const makeSelfRevProtoBattle = (): NonNullable<RunState['battle']> => {
      const rev = Proxy.revocable({ ...liveBattle }, {
        getPrototypeOf(target) {
          const proto = Reflect.getPrototypeOf(target);
          rev.revoke();
          return proto;
        },
      });
      return rev.proxy;
    };
    for (const inp of [
      { type: 'flee' as const },
      { type: 'switch_active' as const, memberIndex: 1 },
      { type: 'wait' as const },
    ]) {
      let out!: RunState;
      expect(() => {
        out = step({ ...battleState, battle: makeSelfRevProtoBattle() }, inp, CONTENT_PACK);
      }, `self-revoking getPrototypeOf battle on ${inp.type}`).not.toThrow();
      expect(() => stateHash(out), `hash after self-revoking battle on ${inp.type}`).not.toThrow();
    }

    // 1c. Sibling getter on rawState revokes state.battle mid-clone!
    for (const inp of [
      { type: 'flee' as const },
      { type: 'switch_active' as const, memberIndex: 1 },
      { type: 'use_skill' as const, skillIndex: 0 },
      { type: 'wait' as const },
    ]) {
      const rev = Proxy.revocable({ ...liveBattle }, {});
      const siblingRevokeState: Record<string, unknown> = {
        ...battleState,
        battle: rev.proxy,
      };
      Object.defineProperty(siblingRevokeState, 'zzzSiblingTrigger', {
        enumerable: true,
        configurable: true,
        get() {
          rev.revoke();
          return 1;
        },
      });
      let out!: RunState;
      expect(() => {
        out = step(siblingRevokeState as unknown as RunState, inp, CONTENT_PACK);
      }, `mid-clone sibling revoking battle on ${inp.type}`).not.toThrow();
      expect(() => stateHash(out), `hash after sibling-revoked battle on ${inp.type}`).not.toThrow();
    }

    // 1d. Proxy wrapping a SIM_OWNED_PLAIN_REFS state must NOT bypass the defensive path,
    // and in-place revoked battle / pending offers on a SIM_OWNED_PLAIN_REFS shell are caught safely
    const simBattle = step(battleState, { type: 'wait' }, CONTENT_PACK);
    const wrappedSimBattle = new Proxy(simBattle, {
      getOwnPropertyDescriptor(target, prop) {
        if (prop === 'battle') {
          return {
            value: makeRevokedProxy({ ...liveBattle }),
            writable: true,
            enumerable: true,
            configurable: true,
          };
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    expect(() => step(wrappedSimBattle, { type: 'flee' }, CONTENT_PACK)).not.toThrow();
    expect(() => stateHash(step(wrappedSimBattle, { type: 'flee' }, CONTENT_PACK))).not.toThrow();

    const mutSimBattle = step(battleState, { type: 'wait' }, CONTENT_PACK);
    (mutSimBattle as unknown as { battle: unknown }).battle = makeRevokedProxy({ ...liveBattle });
    expect(() => step(mutSimBattle, { type: 'flee' }, CONTENT_PACK)).not.toThrow();
    expect(() => stateHash(step(mutSimBattle, { type: 'flee' }, CONTENT_PACK))).not.toThrow();
  });

  it('[P0-2] reconcileBattlePactFactorsForHostility never throws on revoked battle.pactFactors, breakdown, or enemies on wait / null input', () => {
    const battleState = enterRealFloor1Battle(155202);
    const liveBattle = battleState.battle!;

    const revokedPactFactors = makeRevokedProxy({ ...liveBattle.pactFactors });
    const revokedBreakdown = makeRevokedProxy({ ...liveBattle.pactFactors.breakdown });
    const revokedEnemies = makeRevokedProxy([...liveBattle.enemies]);

    const brokenStates: readonly { readonly label: string; readonly state: RunState }[] = [
      {
        label: 'revoked pactFactors',
        state: {
          ...battleState,
          floorHostility: -5,
          battle: { ...liveBattle, pactFactors: revokedPactFactors },
        },
      },
      {
        label: 'revoked breakdown',
        state: {
          ...battleState,
          floorHostility: -5,
          battle: {
            ...liveBattle,
            pactFactors: { ...liveBattle.pactFactors, breakdown: revokedBreakdown },
          },
        },
      },
      {
        label: 'revoked enemies',
        state: {
          ...battleState,
          floorHostility: -5,
          battle: { ...liveBattle, enemies: revokedEnemies },
        },
      },
    ];

    for (const tc of brokenStates) {
      for (const inp of [{ type: 'wait' as const }, null]) {
        expect(() => {
          step(tc.state, inp as Input, CONTENT_PACK);
        }, `${tc.label} on input=${JSON.stringify(inp)}`).not.toThrow();
      }
    }
  });

  it('[P1-3] guards revoked pendingBattleReward / pendingShrineOffer on choose_reward and prevents flipping gOPD(floorTheme) undefined->revoked leak', () => {
    const base = createFullRun(155203);

    // 3a. Revoked pendingBattleReward on choose_reward (claim & skip) and wait
    const revokedReward = makeRevokedProxy({
      encounterId: 'enc_r155',
      source: 'elite' as const,
      relicIds: [CONTENT_PACK.relics[0]!.id],
    });
    for (const inp of [
      { type: 'choose_reward' as const, optionIndex: 0 },
      { type: 'choose_reward' as const, optionIndex: -1 },
      { type: 'wait' as const },
    ]) {
      let out!: RunState;
      expect(() => {
        out = step(
          { ...base, battleRewardMode: true, pendingBattleReward: revokedReward },
          inp,
          CONTENT_PACK,
        );
      }, `revoked pendingBattleReward on ${inp.type}`).not.toThrow();
      expect(() => stateHash(out)).not.toThrow();
    }

    // 3b. Revoked pendingShrineOffer on choose_reward (claim & skip) and wait
    const revokedShrine = makeRevokedProxy({
      shrineId: 'shrine_r155',
      relicIds: [CONTENT_PACK.relics[0]!.id],
    });
    for (const inp of [
      { type: 'choose_reward' as const, optionIndex: 0 },
      { type: 'choose_reward' as const, optionIndex: -1 },
      { type: 'wait' as const },
    ]) {
      let out!: RunState;
      expect(() => {
        out = step(
          { ...base, shrineChoiceMode: true, pendingShrineOffer: revokedShrine },
          inp,
          CONTENT_PACK,
        );
      }, `revoked pendingShrineOffer on ${inp.type}`).not.toThrow();
      expect(() => stateHash(out)).not.toThrow();
    }

    // 3c. Alive pendingBattleReward / pendingShrineOffer with revoked relicIds array
    const revokedRelicIds = makeRevokedProxy<string[]>([CONTENT_PACK.relics[0]!.id]);
    expect(() =>
      step(
        {
          ...base,
          battleRewardMode: true,
          pendingBattleReward: {
            encounterId: 'enc_r155_nested',
            source: 'boss',
            relicIds: revokedRelicIds,
          },
        },
        { type: 'choose_reward', optionIndex: 0 },
        CONTENT_PACK,
      ),
    ).not.toThrow();
    expect(() =>
      step(
        {
          ...base,
          shrineChoiceMode: true,
          pendingShrineOffer: {
            shrineId: 'shrine_r155_nested',
            relicIds: revokedRelicIds,
          },
        },
        { type: 'choose_reward', optionIndex: 0 },
        CONTENT_PACK,
      ),
    ).not.toThrow();

    // 3d. Proxy rawState whose gOPD('floorTheme') flips undefined -> revoked on 2nd call
    const unthemed = createRun(155204, {
      starterParty: STARTER_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const revokedTheme = makeRevokedProxy({ ruleId: 'bell_echo' as const, turn: 0 });
    let themeDescCalls = 0;
    const flipThemeBase: Record<string, unknown> = { ...unthemed, floorTheme: undefined };
    const flipThemeProxy = new Proxy(flipThemeBase, {
      getOwnPropertyDescriptor(target, prop) {
        if (prop === 'floorTheme') {
          themeDescCalls += 1;
          return {
            value: themeDescCalls === 1 ? undefined : revokedTheme,
            writable: true,
            enumerable: true,
            configurable: true,
          };
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    let afterFlipTheme!: RunState;
    expect(() => {
      afterFlipTheme = step(flipThemeProxy as unknown as RunState, { type: 'wait' }, CONTENT_PACK);
    }).not.toThrow();
    // 1 explicit gOPD in trySnapshotStepEntryStateOnce + 1 internal enumerable check in Object.keys;
    // floorTheme is omitted so the 2nd-call revoked Proxy never leaks into output.
    expect(themeDescCalls).toBe(2);
    expect('floorTheme' in afterFlipTheme).toBe(false);
    expect(() => stateHash(afterFlipTheme)).not.toThrow();
  });

  it('[P1-1] charges non-index string & Symbol keys on sparse arrays against MAX_HASH_NODES (no multi-second DoS)', () => {
    const poisonedSparseArrays = Array.from({ length: 50 }, () => {
      const a: unknown[] = [];
      a.length = 5000;
      const rec = a as unknown as Record<PropertyKey, unknown>;
      for (let i = 0; i < 6000; i += 1) {
        rec[`non_idx_${String(i)}`] = 1;
      }
      rec[Symbol('s')] = 1;
      return a;
    });
    const t0 = performance.now();
    let err: unknown = null;
    try {
      hashValue(poisonedSparseArrays);
    } catch (e) {
      err = e;
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(300);
    expect(err).toBeInstanceOf(RangeError);
    expect((err as Error).message).toMatch(/^[\x20-\x7e]+$/);
  });

  it('[P1-2] uses one unified canonical format for len > 4096 (hole === undefined parity) and blocks 7-probe bypasses', () => {
    // Empty sparse 5000 vs dense undefined-filled 5000 must hash identically
    const sparse5k = new Array<unknown>(5000);
    const denseUndef5k = new Array<unknown>(5000).fill(undefined);
    expect(hashValue(sparse5k)).toBe(hashValue(denseUndef5k));

    // Populated at index 123: sparse vs undefined-filled must hash identically
    const sparse5kPop = new Array<unknown>(5000);
    sparse5kPop[123] = 42;
    const dense5kPop = new Array<unknown>(5000).fill(undefined);
    dense5kPop[123] = 42;
    expect(hashValue(sparse5kPop)).toBe(hashValue(dense5kPop));
    expect(hashValue(sparse5kPop)).not.toBe(hashValue(sparse5k));

    // 7-probe adversarial sparse payload (all 7 old probe positions filled, 999,993 holes!)
    const probeBypass: unknown[] = [];
    probeBypass.length = 1_000_000;
    probeBypass[0] = 1;
    probeBypass[1] = 1;
    probeBypass[250_000] = 1;
    probeBypass[500_000] = 1;
    probeBypass[750_000] = 1;
    probeBypass[999_998] = 1;
    probeBypass[999_999] = 1;

    const t0 = performance.now();
    const hBypass = hashValue(probeBypass);
    const msBypass = performance.now() - t0;
    expect(msBypass).toBeLessThan(20);
    expect(hBypass).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue([probeBypass, probeBypass])).toMatch(/^[0-9a-f]{32}$/);

    // Verify single-read getter on index 0 when switching from dense prefix to sparse tail
    let idx0Reads = 0;
    const prefixThenSparse: unknown[] = [];
    prefixThenSparse.length = 10_000;
    Object.defineProperty(prefixThenSparse, 0, {
      enumerable: true,
      get() {
        idx0Reads += 1;
        return 77;
      },
    });
    prefixThenSparse[9_999] = 88;
    const expectedRef: unknown[] = [];
    expectedRef.length = 10_000;
    expectedRef[0] = 77;
    expectedRef[9_999] = 88;
    expect(hashValue(prefixThenSparse)).toBe(hashValue(expectedRef));
    expect(idx0Reads).toBe(1);
  });

  it('[P2-1] rejects oversized plain objects (> MAX_HASH_NODES keys) before sorting keys', () => {
    const bigObj: Record<string, number> = {};
    for (let i = 0; i < 260_000; i += 1) {
      bigObj[`k${String(i)}`] = 1;
    }
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const t0 = performance.now();
    let err: unknown = null;
    try {
      hashValue(bigObj);
    } catch (e) {
      err = e;
    } finally {
      const sortCalls = sortSpy.mock.calls.length;
      sortSpy.mockRestore();
      expect(sortCalls).toBe(0);
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(300);
    expect(err).toBeInstanceOf(RangeError);
    expect((err as Error).message).toMatch(/^[\x20-\x7e]+$/);
  });

  it('[P2-2] hashes repeated large subtrees ([arr130k, arr130k] and [tree130k, tree130k]) cleanly under MAX_HASH_NODES without double-charging', () => {
    // 1. Repeated 130k dense array
    const arr130k = new Array<number>(130_000).fill(1);
    let hArr = '';
    expect(() => {
      hArr = hashValue([arr130k, arr130k]);
    }).not.toThrow();
    expect(hArr).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue([arr130k, arr130k])).toBe(hArr);

    // 2. Repeated 130k-node tree built from <= 4096 chunks (triggers Visit #2 subHash computation!)
    const chunks: number[][] = [];
    for (let c = 0; c < 35; c += 1) {
      chunks.push(new Array<number>(3800).fill(c));
    }
    const tree130k = { chunks };
    let hTree = '';
    expect(() => {
      hTree = hashValue([tree130k, tree130k]);
    }).not.toThrow();
    expect(hTree).toMatch(/^[0-9a-f]{32}$/);
    expect(hashValue([tree130k, tree130k])).toBe(hTree);

    // 3. Two DISTINCT 130k subtrees (260k > 250k distinct nodes) still throw RangeError
    const arr130kA = new Array<number>(130_000).fill(1);
    const arr130kB = new Array<number>(130_000).fill(2);
    expect(() => hashValue([arr130kA, arr130kB])).toThrow(RangeError);
  });
});

describe('[R155 R4 Red-Team Findings] R3 regression closure (2 P0 + 1 P1)', () => {
  it('[R3-P0-1] never caches frozen accessor/revocable-Proxy ContentPack across Call 1 -> revoke/arm -> Call 2 (V-1a/c/d/e)', () => {
    const s1 = step(createFullRun(155301), { type: 'wait' }, CONTENT_PACK);
    const battleS1 = enterRealFloor1Battle(155302);

    // V-1a: Frozen revocable Proxy ContentPack (valid on Call 1, revoked before Call 2)
    const frozenPackTarget = Object.freeze({
      ...CONTENT_PACK,
      relics: Object.freeze(CONTENT_PACK.relics.map((r) => Object.freeze({ ...r }))),
    });
    const revPack = Proxy.revocable(frozenPackTarget, {});
    expect(() => step(s1, { type: 'wait' }, revPack.proxy)).not.toThrow();
    revPack.revoke();
    expect(() => step(s1, { type: 'wait' }, revPack.proxy)).not.toThrow();
    expect(() => step(battleS1, { type: 'use_skill', skillIndex: 0 }, revPack.proxy)).not.toThrow();

    // V-1c: Frozen plain ContentPack with non-configurable throwing accessor getter on relics (armed after Call 1)
    let armRelicsThrow = false;
    const frozenRelics = Object.freeze(CONTENT_PACK.relics.map((r) => Object.freeze({ ...r })));
    const accessorPack: Record<string, unknown> = { ...CONTENT_PACK };
    delete accessorPack['relics'];
    Object.defineProperty(accessorPack, 'relics', {
      enumerable: true,
      configurable: false,
      get() {
        if (armRelicsThrow) {
          throw new Error('armed relics getter on call 2');
        }
        return frozenRelics;
      },
    });
    Object.freeze(accessorPack);
    expect(() => step(s1, { type: 'wait' }, accessorPack as unknown as ContentPack)).not.toThrow();
    armRelicsThrow = true;
    expect(() => step(s1, { type: 'wait' }, accessorPack as unknown as ContentPack)).not.toThrow();
    expect(() =>
      step(battleS1, { type: 'use_skill', skillIndex: 0 }, accessorPack as unknown as ContentPack),
    ).not.toThrow();

    // V-1d: Frozen revocable Proxy on content.relics array (revoked before Call 2)
    const revRelicsArr = Proxy.revocable(
      Object.freeze(CONTENT_PACK.relics.map((r) => Object.freeze({ ...r }))),
      {},
    );
    const packWithRevRelics = Object.freeze({
      ...CONTENT_PACK,
      relics: revRelicsArr.proxy,
    });
    expect(() => step(s1, { type: 'wait' }, packWithRevRelics)).not.toThrow();
    revRelicsArr.revoke();
    expect(() => step(s1, { type: 'wait' }, packWithRevRelics)).not.toThrow();

    // V-1e: Frozen revocable Proxy on content.relics[0] relic element (revoked before Call 2)
    const revRelic0 = Proxy.revocable(Object.freeze({ ...CONTENT_PACK.relics[0]! }), {});
    const packWithRevRelic0 = Object.freeze({
      ...CONTENT_PACK,
      relics: Object.freeze([
        revRelic0.proxy,
        ...CONTENT_PACK.relics.slice(1).map((r) => Object.freeze({ ...r })),
      ]),
    });
    expect(() => step(s1, { type: 'wait' }, packWithRevRelic0)).not.toThrow();
    revRelic0.revoke();
    expect(() => step(s1, { type: 'wait' }, packWithRevRelic0)).not.toThrow();
  });

  it('[R3-P0-2] sim-owned fast path falls through safely when pendingBattleReward / pendingShrineOffer trap revokes battle or mutates party (F-1a/b/c)', () => {
    const baseBattle = enterRealFloor1Battle(155303);

    // F-1a: pendingBattleReward getPrototypeOf trap revokes s1.battle mid-snapshot
    {
      const s1 = step(baseBattle, { type: 'wait' }, CONTENT_PACK);
      const revBattle = Proxy.revocable({ ...s1.battle! }, {});
      (s1 as unknown as { battle: unknown }).battle = revBattle.proxy;
      (s1 as unknown as { pendingBattleReward: unknown }).pendingBattleReward = new Proxy(
        { encounterId: 'enc_f1a', source: 'elite', relicIds: [CONTENT_PACK.relics[0]!.id] },
        {
          getPrototypeOf(target) {
            revBattle.revoke();
            return Reflect.getPrototypeOf(target);
          },
        },
      );
      let out!: RunState;
      expect(() => {
        out = step(s1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      }).not.toThrow();
      expect(() => stateHash(out)).not.toThrow();
    }

    // F-1b: pendingBattleReward getPrototypeOf trap overwrites s1.party = null
    {
      const s1 = step(baseBattle, { type: 'wait' }, CONTENT_PACK);
      (s1 as unknown as { pendingBattleReward: unknown }).pendingBattleReward = new Proxy(
        { encounterId: 'enc_f1b', source: 'elite', relicIds: [CONTENT_PACK.relics[0]!.id] },
        {
          getPrototypeOf(target) {
            (s1 as unknown as { party: unknown }).party = null;
            return Reflect.getPrototypeOf(target);
          },
        },
      );
      let out!: RunState;
      expect(() => {
        out = step(s1, { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(() => stateHash(out)).not.toThrow();
    }

    // F-1c: pendingShrineOffer getPrototypeOf trap overwrites s1.party = revokedProxy
    {
      const s1 = step(baseBattle, { type: 'wait' }, CONTENT_PACK);
      const revParty = makeRevokedProxy({ ...s1.party });
      (s1 as unknown as { pendingShrineOffer: unknown }).pendingShrineOffer = new Proxy(
        { shrineId: 'shrine_f1c', relicIds: [CONTENT_PACK.relics[0]!.id] },
        {
          getPrototypeOf(target) {
            (s1 as unknown as { party: unknown }).party = revParty;
            return Reflect.getPrototypeOf(target);
          },
        },
      );
      let out!: RunState;
      expect(() => {
        out = step(s1, { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(() => stateHash(out)).not.toThrow();
    }
  });

  it('[R3-P1-1] re-entrant step() and hostile dungeon.playerPos getter mutating party.members[0].hp = NaN never bypass sanitizeStepOutput (R-1/S-1)', () => {
    const cleanSim = step(createFullRun(155304), { type: 'wait' }, CONTENT_PACK);

    // S-1: Hostile dungeon.playerPos getter mutates party.members[0].hp = NaN mid-step on sim-owned s1
    {
      const s1 = step(createFullRun(155305), { type: 'wait' }, CONTENT_PACK);
      const origDungeon = s1.dungeon;
      const poisonedDungeon = { ...origDungeon };
      const origPos = origDungeon.playerPos;
      Object.defineProperty(poisonedDungeon, 'playerPos', {
        enumerable: true,
        configurable: true,
        get() {
          (s1.party.members[0] as unknown as { hp: number }).hp = Number.NaN;
          return origPos;
        },
      });
      (s1 as unknown as { dungeon: unknown }).dungeon = poisonedDungeon;
      const out = step(s1, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(Number.isFinite(out.party.members[0]?.hp)).toBe(true);
      expect(out.party.members[0]?.hp).toBe(0);
      expect(() => stateHash(out)).not.toThrow();
    }

    // R-1: Re-entrant step(cleanSim, wait) inside a non-sim-owned state getter must not corrupt outer sanitizeStepOutput
    {
      const base = createFullRun(155306);
      const outer: Record<string, unknown> = { ...base };
      const origDungeon = base.dungeon;
      const poisonedDungeon = { ...origDungeon };
      const origPos = origDungeon.playerPos;
      Object.defineProperty(poisonedDungeon, 'playerPos', {
        enumerable: true,
        configurable: true,
        get() {
          (base.party.members[0] as unknown as { hp: number }).hp = Number.NaN;
          return origPos;
        },
      });
      outer['dungeon'] = poisonedDungeon;
      Object.defineProperty(outer, 'reentrantTrigger', {
        enumerable: true,
        configurable: true,
        get() {
          // Re-entrant call on a clean sim-owned state during outer snapshot!
          step(cleanSim, { type: 'wait' }, CONTENT_PACK);
          return 1;
        },
      });
      const out = step(outer as unknown as RunState, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(Number.isFinite(out.party.members[0]?.hp)).toBe(true);
      expect(() => stateHash(out)).not.toThrow();
    }
  });
});

describe('[R155 R5 Red-Team Findings] R4 fast-path ordering & bell_echo MAX_SAFE_STAT parity (1 P1 + 1 P2)', () => {
  it('[R4-P1-1] validates party & relics AFTER floorTheme snapshot in sim-owned fast path (B-1/B-2/B-3/B-5)', () => {
    // B-1: hostile floorTheme.ruleId mutates s2.party.members[0] = revokedProxy on sim-owned s2
    for (const inp of [
      { type: 'wait' as const },
      { type: 'move' as const, dir: 'right' as const },
      { type: 'interact' as const },
    ]) {
      const s2 = step(createFullRun(155401), { type: 'wait' }, CONTENT_PACK);
      const revMember0 = makeRevokedProxy({ ...s2.party.members[0]! });
      const evilTheme: Record<string, unknown> = { turn: 0 };
      Object.defineProperty(evilTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          (s2.party.members as unknown as unknown[])[0] = revMember0;
          return 'standard_lantern';
        },
      });
      (s2 as unknown as { floorTheme: unknown }).floorTheme = evilTheme;
      let out!: RunState;
      expect(() => {
        out = step(s2, inp, CONTENT_PACK);
      }, `B-1 on ${inp.type}`).not.toThrow();
      expect(() => stateHash(out), `B-1 hash on ${inp.type}`).not.toThrow();
    }

    // B-2: hostile floorTheme.ruleId mutates s2.party.members[1] = revokedProxy on switch_active & wait
    for (const inp of [
      { type: 'wait' as const },
      { type: 'switch_active' as const, memberIndex: 1 },
    ]) {
      const s2 = step(createFullRun(155402), { type: 'wait' }, CONTENT_PACK);
      const revMember1 = makeRevokedProxy({ ...s2.party.members[1]! });
      const evilTheme: Record<string, unknown> = { turn: 0 };
      Object.defineProperty(evilTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          (s2.party.members as unknown as unknown[])[1] = revMember1;
          return 'stele_mist';
        },
      });
      (s2 as unknown as { floorTheme: unknown }).floorTheme = evilTheme;
      let out!: RunState;
      expect(() => {
        out = step(s2, inp, CONTENT_PACK);
      }, `B-2 on ${inp.type}`).not.toThrow();
      expect(() => stateHash(out), `B-2 hash on ${inp.type}`).not.toThrow();
    }

    // B-3: hostile floorTheme.ruleId defines throwing getter on s2.party.activeIndex
    for (const inp of [
      { type: 'wait' as const },
      { type: 'switch_active' as const, memberIndex: 1 },
      { type: 'move' as const, dir: 'right' as const },
    ]) {
      const s2 = step(createFullRun(155403), { type: 'wait' }, CONTENT_PACK);
      const evilTheme: Record<string, unknown> = { turn: 0 };
      Object.defineProperty(evilTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          Object.defineProperty(s2.party, 'activeIndex', {
            enumerable: true,
            configurable: true,
            get() {
              throw new Error('boom party.activeIndex');
            },
          });
          return 'standard_lantern';
        },
      });
      (s2 as unknown as { floorTheme: unknown }).floorTheme = evilTheme;
      let out!: RunState;
      expect(() => {
        out = step(s2, inp, CONTENT_PACK);
      }, `B-3 on ${inp.type}`).not.toThrow();
      expect(() => stateHash(out), `B-3 hash on ${inp.type}`).not.toThrow();
    }

    // B-5: hostile floorTheme.ruleId replaces s2.party.members & s2.relics[0] with revoked Proxies
    {
      const s2 = step(
        {
          ...createFullRun(155404),
          relics: [
            {
              id: CONTENT_PACK.relics[0]!.id,
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      const revMembers = makeRevokedProxy([...s2.party.members]);
      const revRelic = makeRevokedProxy({ ...s2.relics[0]! });
      const evilTheme: Record<string, unknown> = { turn: 0 };
      Object.defineProperty(evilTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          (s2.party as unknown as { members: unknown }).members = revMembers;
          (s2.relics as unknown as unknown[])[0] = revRelic;
          return 'patrol_lantern';
        },
      });
      (s2 as unknown as { floorTheme: unknown }).floorTheme = evilTheme;
      let out!: RunState;
      expect(() => {
        out = step(s2, { type: 'wait' }, CONTENT_PACK);
      }).not.toThrow();
      expect(() => stateHash(out)).not.toThrow();
    }
  });

  it('[R4-P2-1] clamps bell_echo floorTheme.turn > MAX_SAFE_STAT identically across sim-owned fast path and slow path', () => {
    const f5Base = descendToFloor(createFullRun(155405), 5);
    expect(f5Base.floorTheme?.ruleId).toBe('bell_echo');

    for (const hugeTurn of [1_000_001, 9_000_000_000_000_000] as const) {
      // Non-advancing step (switch_active): entry clamps turn directly to MAX_SAFE_STAT (1_000_000)
      {
        const f5SimOwned = step(f5Base, { type: 'wait' }, CONTENT_PACK);
        (f5SimOwned.floorTheme as unknown as { turn: number }).turn = hugeTurn;
        const f5SlowCopy: RunState = {
          ...f5SimOwned,
          floorTheme: { ruleId: 'bell_echo', turn: hugeTurn },
        };
        const fastOut = step(f5SimOwned, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
        const slowOut = step(f5SlowCopy, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
        expect(fastOut.floorTheme?.ruleId).toBe('bell_echo');
        expect(fastOut.floorTheme?.turn).toBe(1_000_000);
        expect(slowOut.floorTheme?.turn).toBe(1_000_000);
        expect(stateHash(fastOut)).toBe(stateHash(slowOut));
      }

      // Advancing step (wait): entry clamps to 1_000_000 and advanceFloorThemeStep advances to 1_000_001 identically
      {
        const f5SimOwned = step(f5Base, { type: 'wait' }, CONTENT_PACK);
        (f5SimOwned.floorTheme as unknown as { turn: number }).turn = hugeTurn;
        const f5SlowCopy: RunState = {
          ...f5SimOwned,
          floorTheme: { ruleId: 'bell_echo', turn: hugeTurn },
        };
        const fastOut = step(f5SimOwned, { type: 'wait' }, CONTENT_PACK);
        const slowOut = step(f5SlowCopy, { type: 'wait' }, CONTENT_PACK);
        expect(fastOut.floorTheme?.ruleId).toBe('bell_echo');
        expect(fastOut.floorTheme?.turn).toBe(1_000_001);
        expect(slowOut.floorTheme?.turn).toBe(1_000_001);
        expect(stateHash(fastOut)).toBe(stateHash(slowOut));
      }
    }
  });
});
