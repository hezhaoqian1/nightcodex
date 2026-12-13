import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { containsUnsafeOwnKey, hasOnlyAllowedKeys } from '../src/save/chronicleCore';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { findPath } from '../src/sim/dungeon/movement';
import { stateHash as hashValue } from '../src/sim/hash';
import { createRun, stateHash, step, type Direction, type RunState } from '../src/sim/index';
import { simulateLiveRun } from '../tools/balance/live-sim-bench';

// ---------------------------------------------------------------------------
// Verbatim reference implementation of original src/sim/hash.ts (HEAD @ 42326b23)
// ---------------------------------------------------------------------------

const REF_OFFSET_0 = 0x811c9dc5;
const REF_OFFSET_1 = 0x9e3779b9;
const REF_OFFSET_2 = 0x85ebca6b;
const REF_OFFSET_3 = 0xc2b2ae35;

const REF_PRIME_0 = 0x01000193;
const REF_PRIME_1 = 0x85ebca6b;
const REF_PRIME_2 = 0xc2b2ae35;
const REF_PRIME_3 = 0x27d4eb2d;

const REF_SALT_1 = 0xa5;
const REF_SALT_2 = 0x5a;
const REF_SALT_3 = 0x3c;

function refFmix32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

class ReferenceQuadFnv1a32 {
  private h0 = REF_OFFSET_0;
  private h1 = REF_OFFSET_1;
  private h2 = REF_OFFSET_2;
  private h3 = REF_OFFSET_3;

  private updateByte(byte: number): void {
    const b = byte & 0xff;
    this.h0 = Math.imul(this.h0 ^ b, REF_PRIME_0) >>> 0;
    this.h1 = Math.imul(this.h1 ^ (b ^ REF_SALT_1), REF_PRIME_1) >>> 0;
    this.h2 = Math.imul(this.h2 ^ (b ^ REF_SALT_2), REF_PRIME_2) >>> 0;
    this.h3 = Math.imul(this.h3 ^ (b ^ REF_SALT_3), REF_PRIME_3) >>> 0;
  }

  public updateAscii(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      this.updateByte(text.charCodeAt(i) & 0xff);
    }
  }

  public updateUtf16(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      this.updateByte(code & 0xff);
      this.updateByte((code >>> 8) & 0xff);
    }
  }

  public digestHex(): string {
    return (
      refFmix32(this.h0).toString(16).padStart(8, '0') +
      refFmix32(this.h1).toString(16).padStart(8, '0') +
      refFmix32(this.h2).toString(16).padStart(8, '0') +
      refFmix32(this.h3).toString(16).padStart(8, '0')
    );
  }
}

function refCompareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function refDescribeNonPlainObject(value: object): string {
  const ctor = (value as { readonly constructor?: { readonly name?: unknown } }).constructor;
  return typeof ctor?.name === 'string' && ctor.name.length > 0 ? ctor.name : 'Object';
}

function refFeedCanonical(
  value: unknown,
  hasher: ReferenceQuadFnv1a32,
  ancestors: Set<object>,
): void {
  if (value === null) {
    hasher.updateAscii('N;');
    return;
  }

  switch (typeof value) {
    case 'undefined':
      hasher.updateAscii('U;');
      return;
    case 'boolean':
      hasher.updateAscii(value ? 'B1;' : 'B0;');
      return;
    case 'number': {
      if (!Number.isFinite(value)) {
        throw new RangeError(`stateHash cannot hash non-finite number: ${String(value)}`);
      }
      const normalized = Object.is(value, -0) ? 0 : value;
      hasher.updateAscii(`D${String(normalized)};`);
      return;
    }
    case 'bigint':
      hasher.updateAscii(`I${value.toString(10)};`);
      return;
    case 'string':
      hasher.updateAscii(`S${String(value.length)}:`);
      hasher.updateUtf16(value);
      hasher.updateAscii(';');
      return;
    case 'object': {
      if (!Array.isArray(value)) {
        const proto: unknown = Object.getPrototypeOf(value);
        if (
          value instanceof Map ||
          value instanceof Set ||
          value instanceof Date ||
          value instanceof RegExp ||
          value instanceof ArrayBuffer ||
          ArrayBuffer.isView(value) ||
          (proto !== Object.prototype && proto !== null)
        ) {
          throw new TypeError(
            `stateHash does not support non-plain object: ${refDescribeNonPlainObject(value)}`,
          );
        }
      }
      if (ancestors.has(value)) {
        throw new TypeError('stateHash encountered a circular reference');
      }
      ancestors.add(value);
      try {
        if (Array.isArray(value)) {
          hasher.updateAscii(`A${String(value.length)}[`);
          for (let i = 0; i < value.length; i += 1) {
            refFeedCanonical(value[i], hasher, ancestors);
            hasher.updateAscii(',');
          }
          hasher.updateAscii(']');
          return;
        }

        const record = value as Record<string, unknown>;
        const keys = Object.keys(record)
          .filter((k) => record[k] !== undefined)
          .sort(refCompareCodeUnits);
        hasher.updateAscii(`O${String(keys.length)}{`);
        for (const key of keys) {
          hasher.updateAscii(`K${String(key.length)}:`);
          hasher.updateUtf16(key);
          hasher.updateAscii('=');
          refFeedCanonical(record[key], hasher, ancestors);
          hasher.updateAscii(',');
        }
        hasher.updateAscii('}');
        return;
      } finally {
        ancestors.delete(value);
      }
    }
    default:
      throw new TypeError(`stateHash cannot hash value of type: ${typeof value}`);
  }
}

function referenceStateHash(state: unknown): string {
  const hasher = new ReferenceQuadFnv1a32();
  refFeedCanonical(state, hasher, new Set<object>());
  return hasher.digestHex();
}

// ---------------------------------------------------------------------------
// Test Helpers
// ---------------------------------------------------------------------------

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

function stepDir(from: { x: number; y: number }, to: { x: number; y: number }): Direction | null {
  if (to.x > from.x) return 'right';
  if (to.x < from.x) return 'left';
  if (to.y > from.y) return 'down';
  if (to.y < from.y) return 'up';
  return null;
}

function createFullModesSeed2025States(): {
  readonly exploreState: RunState;
  readonly battleState: RunState;
  readonly battleTurn2State: RunState;
} {
  const exploreState = createRun(2025, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    trapMode: true,
    secretRoomMode: true,
    floorThemeMode: true,
    battleRewardMode: true,
    relicSynergyMode: true,
  });

  let state = exploreState;
  for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved);
    if (enc === undefined) break;
    const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (path === null || path.length < 2) break;
    const dir = stepDir(state.dungeon.playerPos, path[1]!);
    if (dir === null) break;
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  const battleState = state;
  const battleTurn2State =
    battleState.phase === 'battle'
      ? step(battleState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK)
      : battleState;

  return { exploreState, battleState, battleTurn2State };
}

function captureError(fn: () => unknown): { readonly name: string; readonly message: string } | null {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof Error) {
      return { name: err.name, message: err.message };
    }
    return { name: 'NonError', message: String(err) };
  }
}

describe('sim/hash + save/storage hotpath optimization parity, anti-tamper, and perf', () => {
  it('maintains 100% bit-exact 128-bit digest & error parity across all JS primitives, collections, edge cases, and non-plain objects', () => {
    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto['zeta'] = 1;
    nullProto['alpha'] = '夜谱🔥';
    nullProto['omitted'] = undefined;

    const manyUnsortedKeys: Record<string, unknown> = {};
    for (let i = 45; i >= 0; i -= 1) {
      manyUnsortedKeys[`key_${String(i).padStart(2, '0')}`] = i % 5 === 0 ? undefined : i * 17 - 300;
    }

    // Sparse arrays (holes MUST hash identically as U;)
    const sparseNums: unknown[] = [1, , 3]; // eslint-disable-line no-sparse-arrays
    const sparseLeadingHole: unknown[] = [, true, false]; // eslint-disable-line no-sparse-arrays
    const sparseStrings: unknown[] = ['wall', 'floor', , 'corridor', 'stairs_down']; // eslint-disable-line no-sparse-arrays
    const sparseBools: unknown[] = [true, false, , true]; // eslint-disable-line no-sparse-arrays
    const mixedAfterFastPrefix: unknown[] = [
      'wall',
      'floor',
      'custom_non_tile_string_with_unicode_夜谱',
      42,
      -0,
      null,
      undefined,
      { b: 2, a: 1 },
    ];

    const validCases: readonly unknown[] = [
      null,
      undefined,
      true,
      false,
      0,
      -0,
      1,
      -1,
      9,
      10,
      99,
      100,
      999,
      1000,
      123456789,
      -987654321,
      2147483647,
      -2147483648,
      0xffffffff,
      Number.MAX_SAFE_INTEGER,
      Number.MIN_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER + 2,
      0.5,
      -0.125,
      Math.PI,
      1e-7,
      1e22,
      -1e25,
      0n,
      1n,
      -1n,
      90071992547409931234567890n,
      -90071992547409931234567890n,
      '',
      'a',
      'wall',
      'floor',
      'corridor',
      'stairs_down',
      'a'.repeat(120),
      '夜谱 Nightcodex \u0000 \u00ff \u0100 \uffff 🔥🐉',
      '\ud83d\ude80\ud83d', // valid surrogate pair + lone high surrogate
      [],
      [true, false, true, true, false],
      ['wall', 'floor', 'corridor', 'stairs_down', 'wall'],
      ['alpha', 'beta', '夜谱', ''],
      [0, -0, 1, -1, 42, 99999, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER],
      [1, 1.5, -0.25, 0],
      sparseNums,
      sparseLeadingHole,
      sparseStrings,
      sparseBools,
      mixedAfterFastPrefix,
      [[], [1, [2, [3]]], [{ y: 2, x: 1 }, { a: undefined, b: null }]],
      {},
      { single: 'only' },
      { y: 20, x: 10 },
      { x: 10, y: 20 },
      { a: undefined, b: undefined },
      { z: 1, m: undefined, a: 2, b: 'ok', A: 'upper', '夜': 'zh', '🔥': 'emoji' },
      nullProto,
      manyUnsortedKeys,
    ];

    for (const sample of validCases) {
      expect(hashValue(sample)).toBe(referenceStateHash(sample));
    }
    // Explicit -0 === +0 canonical equivalence
    expect(hashValue(-0)).toBe(hashValue(0));
    expect(hashValue([-0, 1])).toBe(hashValue([0, 1]));

    // Error parity: non-finite numbers, circular refs, non-plain objects, unsupported primitive types
    const circularObj: Record<string, unknown> = { name: 'self' };
    circularObj['self'] = circularObj;

    const circularArr: unknown[] = [];
    circularArr.push(circularArr);

    const circularBoolPrefixArr: unknown[] = [true, false];
    circularBoolPrefixArr.push(circularBoolPrefixArr);

    const circularStrPrefixArr: unknown[] = ['wall', 'floor'];
    circularStrPrefixArr.push(circularStrPrefixArr);

    class CustomBeast {
      public readonly id = 'beast_1';
    }

    const forgedTypedArray = new Uint8Array([1, 2, 3]);
    Object.setPrototypeOf(forgedTypedArray, Object.prototype);

    const errorCases: readonly unknown[] = [
      NaN,
      Infinity,
      -Infinity,
      [1, 2, NaN],
      [0, Infinity],
      { nested: { bad: -Infinity } },
      circularObj,
      circularArr,
      circularBoolPrefixArr,
      circularStrPrefixArr,
      new Map([['a', 1]]),
      new Set([1, 2]),
      new Date(1700000000000),
      /nightcodex/i,
      new ArrayBuffer(8),
      new Uint8Array([1, 2, 3, 4]),
      forgedTypedArray,
      new CustomBeast(),
      Symbol('sym'),
      () => 42,
    ];

    for (const bad of errorCases) {
      const expectedErr = captureError(() => referenceStateHash(bad));
      const actualErr = captureError(() => hashValue(bad));
      expect(expectedErr).not.toBeNull();
      expect(actualErr).toEqual(expectedErr);
    }
  });

  it('maintains 100% bit-exact digest parity on real deterministic Seed 2025 explore/battle RunState snapshots and live run finalStateHash', () => {
    const { exploreState, battleState, battleTurn2State } = createFullModesSeed2025States();
    expect(exploreState.phase).toBe('explore');
    expect(battleState.phase).toBe('battle');

    expect(stateHash(exploreState)).toBe(referenceStateHash(exploreState));
    expect(stateHash(battleState)).toBe(referenceStateHash(battleState));
    expect(stateHash(battleTurn2State)).toBe(referenceStateHash(battleTurn2State));

    // Confirm full simulated Seed 2025 run (explore + battle + finalStateHash) matches verbatim reference bit-for-bit
    const starters = ['echo_eave', 'corrode_moss', 'ember_candle'] as const;
    const tracedRun = simulateLiveRun(2025, {
      maxFloors: 3,
      starterSpeciesIds: starters,
      recordSteps: true,
    });
    expect(tracedRun.finalStateHash).toMatch(/^[0-9a-f]{32}$/);
    expect(tracedRun.recordedSteps).toBeDefined();

    let replayed = createRun(2025, {
      starterParty: starters.map((speciesId) => ({ speciesId })),
      maxFloors: 3,
      content: CONTENT_PACK,
    });
    expect(tracedRun.initialStateHash).toBe(referenceStateHash(replayed));
    let sawExplore = false;
    let sawBattle = false;
    for (const rec of tracedRun.recordedSteps ?? []) {
      replayed = step(replayed, rec.input, CONTENT_PACK);
      if (replayed.phase === 'explore' && !sawExplore) {
        sawExplore = true;
        expect(rec.stateHash).toBe(referenceStateHash(replayed));
      } else if (replayed.phase === 'battle' && !sawBattle) {
        sawBattle = true;
        expect(rec.stateHash).toBe(referenceStateHash(replayed));
      }
    }
    expect(sawExplore).toBe(true);
    expect(sawBattle).toBe(true);
    expect(stateHash(replayed)).toBe(tracedRun.finalStateHash);
    expect(tracedRun.finalStateHash).toBe(referenceStateHash(replayed));

    // Verify save -> load round-trip preserves bit-exact hash matching reference
    const storage = new MemoryStorage();
    const saved = saveRunState(battleState, storage, () => 1795910500000);
    expect(saved).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.stateHash).toBe(referenceStateHash(battleState));
      expect(stateHash(loaded.data.state)).toBe(referenceStateHash(battleState));
    }
  });

  it('enforces strict anti-tamper invariants on saveRunState, hasOnlyAllowedKeys, and containsUnsafeOwnKey', () => {
    const { battleState } = createFullModesSeed2025States();
    expect(battleState.phase).toBe('battle');
    const storage = new MemoryStorage();
    const fixedNow = (): number => 1795910600000;

    // 1. In-place tile mutation between consecutive saveRunState calls MUST be caught (no stale cache!)
    const clonedForTileTamper = structuredClone(battleState);
    expect(saveRunState(clonedForTileTamper, storage, fixedNow)).toEqual({ ok: true });
    (clonedForTileTamper.dungeon.tiles as string[])[0] = 'lava_tampered';
    expect(saveRunState(clonedForTileTamper, storage, fixedNow)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    // 2. visible=true && explored=false MUST be rejected
    const clonedForFogTamper = structuredClone(battleState);
    const visIdx = clonedForFogTamper.dungeon.visible.findIndex((v) => v === true);
    expect(visIdx).toBeGreaterThanOrEqual(0);
    (clonedForFogTamper.dungeon.explored as boolean[])[visIdx] = false;
    expect(saveRunState(clonedForFogTamper, storage, fixedNow)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    // 3. Sparse hole in dungeon.tiles / explored / visible MUST be rejected (not skipped like Array.prototype.every!)
    const clonedForSparseTile = structuredClone(battleState);
    delete (clonedForSparseTile.dungeon.tiles as (string | undefined)[])[0];
    expect(saveRunState(clonedForSparseTile, storage, fixedNow)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    const clonedForSparseExplored = structuredClone(battleState);
    delete (clonedForSparseExplored.dungeon.explored as (boolean | undefined)[])[0];
    expect(saveRunState(clonedForSparseExplored, storage, fixedNow)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    const clonedForSparseVisible = structuredClone(battleState);
    delete (clonedForSparseVisible.dungeon.visible as (boolean | undefined)[])[0];
    expect(saveRunState(clonedForSparseVisible, storage, fixedNow)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    // 4. Extra disallowed key on state or nested object MUST be rejected
    const clonedExtraKey = structuredClone(battleState) as unknown as Record<string, unknown>;
    clonedExtraKey['cheatBonus'] = 9999;
    expect(saveRunState(clonedExtraKey as unknown as RunState, storage, fixedNow)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });

    // 5. Own __proto__ key on state or nested object MUST be rejected
    const clonedProtoKey = structuredClone(battleState) as unknown as Record<string, unknown>;
    Object.defineProperty(clonedProtoKey, '__proto__', {
      value: { admin: true },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    expect(saveRunState(clonedProtoKey as unknown as RunState, storage, fixedNow)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(containsUnsafeOwnKey(clonedProtoKey)).toBe(true);

    // 6. hasOnlyAllowedKeys & containsUnsafeOwnKey parity on Object.create(null) & inherited enumerable keys
    const allowed = new Set(['a', 'b']);
    const nullProtoOk = Object.create(null) as Record<string, unknown>;
    nullProtoOk['a'] = 1;
    nullProtoOk['b'] = 2;
    expect(hasOnlyAllowedKeys(nullProtoOk, allowed)).toBe(true);
    expect(containsUnsafeOwnKey(nullProtoOk)).toBe(false);

    const nullProtoBad = Object.create(null) as Record<string, unknown>;
    nullProtoBad['a'] = 1;
    nullProtoBad['extra'] = 3;
    expect(hasOnlyAllowedKeys(nullProtoBad, allowed)).toBe(false);

    const protoWithEnumerable = { inheritedDisallowed: 123 };
    const childWithInherited = Object.create(protoWithEnumerable) as Record<string, unknown>;
    childWithInherited['a'] = 1;
    // Inherited enumerable property MUST NOT count as an own key (matches Object.keys semantics)
    expect(hasOnlyAllowedKeys(childWithInherited, allowed)).toBe(true);

    // Object.prototype inherited enumerable key temporarily installed MUST NOT break saveRunState
    Object.defineProperty(Object.prototype, '__nightcodexTestInheritedKey__', {
      value: 'inherited_only',
      enumerable: true,
      configurable: true,
      writable: true,
    });
    try {
      expect(hasOnlyAllowedKeys({ a: 1 }, allowed)).toBe(true);
      expect(containsUnsafeOwnKey({ a: 1 })).toBe(false);
      expect(saveRunState(battleState, storage, fixedNow)).toEqual({ ok: true });
    } finally {
      delete (Object.prototype as Record<string, unknown>)['__nightcodexTestInheritedKey__'];
    }
  });

  it('delivers deterministic zero-scan/zero-keys validation reductions and >=2.5x warmed-up stateHash speedup on battleState', () => {
    const { battleState } = createFullModesSeed2025States();
    expect(battleState.phase).toBe('battle');

    const storage = new MemoryStorage();
    const fixedNow = (): number => 1795910700000;

    // Confirm bit-exact hash parity before structural & timing checks
    const refDigest = referenceStateHash(battleState);
    expect(stateHash(battleState)).toBe(refDigest);
    expect(saveRunState(battleState, storage, fixedNow)).toEqual({ ok: true });

    // 1. Deterministic structural hot-path assertions (100% immune to host CPU load):
    //    (a) Zero `.every()` / `.some()` callback scans on dungeon grid arrays (tiles/explored/visible)
    const tilesEverySpy = vi.spyOn(battleState.dungeon.tiles, 'every');
    const exploredEverySpy = vi.spyOn(battleState.dungeon.explored, 'every');
    const visibleEverySpy = vi.spyOn(battleState.dungeon.visible, 'every');
    const visibleSomeSpy = vi.spyOn(battleState.dungeon.visible, 'some');
    const objectKeysSpy = vi.spyOn(Object, 'keys');
    let saveObjectKeys = 0;
    let hashObjectKeys = 0;
    let gridArrayCallbackScans = 0;
    try {
      expect(saveRunState(battleState, storage, fixedNow)).toEqual({ ok: true });
      saveObjectKeys = objectKeysSpy.mock.calls.length;
      gridArrayCallbackScans =
        tilesEverySpy.mock.calls.length +
        exploredEverySpy.mock.calls.length +
        visibleEverySpy.mock.calls.length +
        visibleSomeSpy.mock.calls.length;
      objectKeysSpy.mockClear();
      expect(stateHash(battleState)).toBe(refDigest);
      hashObjectKeys = objectKeysSpy.mock.calls.length;
    } finally {
      tilesEverySpy.mockRestore();
      exploredEverySpy.mockRestore();
      visibleEverySpy.mockRestore();
      visibleSomeSpy.mockRestore();
      objectKeysSpy.mockRestore();
    }
    const validationObjectKeys = saveObjectKeys - hashObjectKeys;
    // On HEAD: gridArrayCallbackScans === 4 (tiles.every + explored.every + visible.every + visible.some)
    // and validationObjectKeys > 100 from Object.keys() inside hasOnlyAllowedKeys/isValidPoint.
    expect(gridArrayCallbackScans).toBe(0);
    expect(validationObjectKeys).toBeLessThanOrEqual(10);

    // 2. Warmed-up apples-to-apples interleaved stateHash speedup (median of 5 rounds)
    for (let i = 0; i < 120; i += 1) {
      referenceStateHash(battleState);
      stateHash(battleState);
    }

    const iters = 150;
    const refHashRounds: number[] = [];
    const optHashRounds: number[] = [];

    for (let round = 0; round < 5; round += 1) {
      const t0 = performance.now();
      for (let i = 0; i < iters; i += 1) {
        referenceStateHash(battleState);
      }
      const t1 = performance.now();
      for (let i = 0; i < iters; i += 1) {
        stateHash(battleState);
      }
      const t2 = performance.now();

      refHashRounds.push((t1 - t0) / iters);
      optHashRounds.push((t2 - t1) / iters);
    }

    refHashRounds.sort((a, b) => a - b);
    optHashRounds.sort((a, b) => a - b);
    const refHashMs = refHashRounds[2]!;
    const optHashMs = optHashRounds[2]!;
    const hashSpeedup = refHashMs / optHashMs;

    // stateHash must be >= 2.5x faster than verbatim original reference (measured ~4.4x)
    expect(hashSpeedup).toBeGreaterThanOrEqual(2.5);
  });
});
