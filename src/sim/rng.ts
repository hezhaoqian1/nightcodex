export type RngState = readonly [number, number, number, number];

export interface RngStep<T> {
  readonly value: T;
  readonly state: RngState;
}

export interface RngCursor {
  nextUint32(): number;
  nextFloat(): number;
  nextInt(min: number, maxInclusive: number): number;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
  getState(): RngState;
}

const UINT32_RANGE = 0x100000000;
const FALLBACK_STATE: RngState = [0x9e3779b9, 0x243f6a88, 0xb7e15162, 0x8aed2a6a];

function rotl32(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

function splitmix32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 16), 0x85ebca6b) >>> 0;
    t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35) >>> 0;
    return (t ^ (t >>> 16)) >>> 0;
  };
}

function sanitizeState(state: RngState): readonly [number, number, number, number] {
  const [r0, r1, r2, r3] = state;
  if (
    !Number.isFinite(r0) ||
    !Number.isFinite(r1) ||
    !Number.isFinite(r2) ||
    !Number.isFinite(r3)
  ) {
    throw new RangeError('RngState lanes must be finite uint32 numbers');
  }
  const s0 = r0 >>> 0;
  const s1 = r1 >>> 0;
  const s2 = r2 >>> 0;
  const s3 = r3 >>> 0;
  if ((s0 | s1 | s2 | s3) === 0) {
    throw new RangeError('RngState must not be all zeros');
  }
  return [s0, s1, s2, s3];
}

export function normalizeSeed(seed: number): number {
  if (!Number.isFinite(seed)) {
    throw new RangeError(`RNG seed must be a finite number, received: ${String(seed)}`);
  }
  return (seed | 0) >>> 0;
}

export function createRngState(seed: number): RngState {
  const next = splitmix32(normalizeSeed(seed));
  const s0 = next();
  const s1 = next();
  const s2 = next();
  const s3 = next();
  if ((s0 | s1 | s2 | s3) === 0) {
    return [...FALLBACK_STATE];
  }
  return [s0, s1, s2, s3];
}

export function nextUint32(state: RngState): RngStep<number> {
  const [s0, s1, s2, s3] = sanitizeState(state);
  const value = Math.imul(rotl32(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
  const t = (s1 << 9) >>> 0;

  let n2 = (s2 ^ s0) >>> 0;
  let n3 = (s3 ^ s1) >>> 0;
  const n1 = (s1 ^ n2) >>> 0;
  const n0 = (s0 ^ n3) >>> 0;
  n2 = (n2 ^ t) >>> 0;
  n3 = rotl32(n3, 11);

  return {
    value,
    state: [n0, n1, n2, n3],
  };
}

export function nextFloat(state: RngState): RngStep<number> {
  const step = nextUint32(state);
  return {
    value: step.value / UINT32_RANGE,
    state: step.state,
  };
}

export function nextInt(state: RngState, min: number, maxInclusive: number): RngStep<number> {
  if (!Number.isInteger(min) || !Number.isInteger(maxInclusive)) {
    throw new RangeError(`nextInt bounds must be integers: [${String(min)}, ${String(maxInclusive)}]`);
  }
  if (min > maxInclusive) {
    throw new RangeError(`nextInt requires min <= maxInclusive: ${String(min)} > ${String(maxInclusive)}`);
  }

  const range = maxInclusive - min + 1;
  if (range > UINT32_RANGE) {
    throw new RangeError(`nextInt range exceeds 2^32: ${String(range)}`);
  }

  const limit = Math.floor(UINT32_RANGE / range) * range;
  let current = state;
  for (;;) {
    const step = nextUint32(current);
    current = step.state;
    if (step.value < limit) {
      return {
        value: min + (step.value % range),
        state: current,
      };
    }
  }
}

export function createRngCursor(initialState: RngState): RngCursor {
  let current: RngState = sanitizeState(initialState);

  const cursor: RngCursor = {
    nextUint32(): number {
      const step = nextUint32(current);
      current = step.state;
      return step.value;
    },

    nextFloat(): number {
      const step = nextFloat(current);
      current = step.state;
      return step.value;
    },

    nextInt(min: number, maxInclusive: number): number {
      const step = nextInt(current, min, maxInclusive);
      current = step.state;
      return step.value;
    },

    pick<T>(items: readonly T[]): T {
      if (items.length === 0) {
        throw new RangeError('Cannot pick from an empty array');
      }
      const index = cursor.nextInt(0, items.length - 1);
      return items[index] as T;
    },

    shuffle<T>(items: readonly T[]): T[] {
      const result = [...items];
      for (let i = result.length - 1; i > 0; i -= 1) {
        const j = cursor.nextInt(0, i);
        const tmp = result[i] as T;
        result[i] = result[j] as T;
        result[j] = tmp;
      }
      return result;
    },

    getState(): RngState {
      return [current[0], current[1], current[2], current[3]];
    },
  };

  return cursor;
}
