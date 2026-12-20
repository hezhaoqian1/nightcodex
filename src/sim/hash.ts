const OFFSET_0 = 0x811c9dc5;
const OFFSET_1 = 0x9e3779b9;
const OFFSET_2 = 0x85ebca6b;
const OFFSET_3 = 0xc2b2ae35;

const PRIME_0 = 0x01000193;
const PRIME_1 = 0x85ebca6b;
const PRIME_2 = 0xc2b2ae35;
const PRIME_3 = 0x27d4eb2d;

const SALT_1 = 0xa5;
const SALT_2 = 0x5a;
const SALT_3 = 0x3c;

const MAX_HASH_ARRAY_LENGTH = 1_000_000;
const MAX_HASH_DEPTH = 512;
const MAX_HASH_NODES = 250_000;
const MAX_SPARSE_SCAN_BUDGET = 4_000_000;
const SPARSE_ARRAY_MIN_LENGTH = 4096;
const MAX_INLINE_REPLAY_WORK = 16;
const MAX_INLINE_REPLAYS = 4;
const MEMOIZED_REF_WORK = MAX_INLINE_REPLAY_WORK + 1;

const HAS_OWN = Object.prototype.hasOwnProperty;

interface SeenHashNode {
  height: number;
  work: number;
  inlineReplays: number;
  subHash: string | null;
}

interface HashContext {
  readonly ancestors: Set<object>;
  readonly seen: Map<object, SeenHashNode>;
  totalWork: number;
  memoWork: number;
  subHashDepth: number;
  sparseScanWork: number;
  lastHeight: number;
  lastWork: number;
  lastSubHash: string | null;
}

function fmix32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

class QuadFnv1a32 {
  private h0 = OFFSET_0;
  private h1 = OFFSET_1;
  private h2 = OFFSET_2;
  private h3 = OFFSET_3;

  private updateByte(byte: number): void {
    const b = byte & 0xff;
    this.h0 = Math.imul(this.h0 ^ b, PRIME_0) >>> 0;
    this.h1 = Math.imul(this.h1 ^ (b ^ SALT_1), PRIME_1) >>> 0;
    this.h2 = Math.imul(this.h2 ^ (b ^ SALT_2), PRIME_2) >>> 0;
    this.h3 = Math.imul(this.h3 ^ (b ^ SALT_3), PRIME_3) >>> 0;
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
      fmix32(this.h0).toString(16).padStart(8, '0') +
      fmix32(this.h1).toString(16).padStart(8, '0') +
      fmix32(this.h2).toString(16).padStart(8, '0') +
      fmix32(this.h3).toString(16).padStart(8, '0')
    );
  }
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function compareNumbers(a: number, b: number): number {
  return a - b;
}

function describeNonPlainObject(value: object): string {
  const ctor = (value as { readonly constructor?: { readonly name?: unknown } }).constructor;
  return typeof ctor?.name === 'string' && ctor.name.length > 0 ? ctor.name : 'Object';
}

function remainingWork(ctx: HashContext): number {
  return MAX_HASH_NODES - (ctx.subHashDepth > 0 ? ctx.memoWork : ctx.totalWork);
}

function consumeWork(ctx: HashContext, amount: number): void {
  if (ctx.subHashDepth > 0) {
    ctx.memoWork += amount;
    if (ctx.memoWork > MAX_HASH_NODES) {
      throw new RangeError(
        `stateHash total node count exceeds limit (${String(MAX_HASH_NODES)})`,
      );
    }
    return;
  }
  ctx.totalWork += amount;
  if (ctx.totalWork > MAX_HASH_NODES) {
    throw new RangeError(
      `stateHash total node count exceeds limit (${String(MAX_HASH_NODES)})`,
    );
  }
}

function parseCanonicalArrayIndex(key: string, len: number): number {
  const keyLen = key.length;
  if (keyLen === 0 || keyLen > 10) {
    return -1;
  }
  const first = key.charCodeAt(0);
  if (first < 48 || first > 57) {
    return -1;
  }
  if (keyLen > 1 && first === 48) {
    return -1;
  }
  let value = first - 48;
  for (let i = 1; i < keyLen; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 48 || code > 57) {
      return -1;
    }
    value = value * 10 + (code - 48);
  }
  return value < len ? value : -1;
}

function feedLargeArrayCanonical(
  value: readonly unknown[],
  len: number,
  hasher: QuadFnv1a32,
  ctx: HashContext,
  depth: number,
): void {
  const sparseHasher = new QuadFnv1a32();
  sparseHasher.updateAscii(`AS${String(len)}[`);
  let maxChildHeight = -1;

  for (let i = 0; i < len; i += 1) {
    if (HAS_OWN.call(value, i)) {
      const elem = value[i];
      if (elem !== undefined) {
        sparseHasher.updateAscii(`${String(i)}:`);
        feedCanonical(elem, sparseHasher, ctx, depth + 1);
        sparseHasher.updateAscii(',');
        if (ctx.lastHeight > maxChildHeight) {
          maxChildHeight = ctx.lastHeight;
        }
      } else {
        consumeWork(ctx, 1);
      }
      continue;
    }

    // First hole detected at index i: switch seamlessly to Reflect.ownKeys for idx > i
    // while preserving the exact unified AS<len>[<idx>:<val>,...] wire format and single-read semantics.
    ctx.sparseScanWork += len;
    if (ctx.sparseScanWork > MAX_SPARSE_SCAN_BUDGET) {
      throw new RangeError(
        `stateHash sparse array scan budget exceeds limit (${String(MAX_SPARSE_SCAN_BUDGET)})`,
      );
    }
    const rawKeys = Reflect.ownKeys(value);
    if (rawKeys.length - i - 1 > remainingWork(ctx)) {
      throw new RangeError(
        `stateHash total node count exceeds limit (${String(MAX_HASH_NODES)})`,
      );
    }
    const indicesAbove: number[] = [];
    let nonIndexCount = 0;
    for (let j = 0; j < rawKeys.length; j += 1) {
      const rawKey = rawKeys[j];
      if (typeof rawKey === 'string') {
        const idx = parseCanonicalArrayIndex(rawKey, len);
        if (idx > i) {
          indicesAbove.push(idx);
        } else if (idx < 0) {
          nonIndexCount += 1;
        }
      } else {
        nonIndexCount += 1;
      }
    }
    if (nonIndexCount > 0) {
      consumeWork(ctx, nonIndexCount);
    }
    indicesAbove.sort(compareNumbers);
    for (let j = 0; j < indicesAbove.length; j += 1) {
      const idx = indicesAbove[j]!;
      const elem = value[idx];
      if (elem !== undefined) {
        sparseHasher.updateAscii(`${String(idx)}:`);
        feedCanonical(elem, sparseHasher, ctx, depth + 1);
        sparseHasher.updateAscii(',');
        if (ctx.lastHeight > maxChildHeight) {
          maxChildHeight = ctx.lastHeight;
        }
      } else {
        consumeWork(ctx, 1);
      }
    }
    break;
  }

  sparseHasher.updateAscii(']');
  const sparseDigest = sparseHasher.digestHex();
  hasher.updateAscii(`R${sparseDigest};`);
  ctx.lastHeight = maxChildHeight + 1;
  ctx.lastWork = MEMOIZED_REF_WORK;
  ctx.lastSubHash = sparseDigest;
}

function feedObjectCanonical(
  value: object,
  hasher: QuadFnv1a32,
  ctx: HashContext,
  depth: number,
): void {
  consumeWork(ctx, 1);
  ctx.ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const len: unknown = value.length;
      if (
        typeof len !== 'number' ||
        !Number.isSafeInteger(len) ||
        len < 0 ||
        len > MAX_HASH_ARRAY_LENGTH
      ) {
        throw new RangeError(
          `stateHash array length exceeds limit (${String(MAX_HASH_ARRAY_LENGTH)}): ${typeof len === 'number' ? String(len) : typeof len}`,
        );
      }

      if (len > SPARSE_ARRAY_MIN_LENGTH) {
        feedLargeArrayCanonical(value, len, hasher, ctx, depth);
        return;
      }

      hasher.updateAscii(`A${String(len)}[`);
      let maxChildHeight = -1;
      let work = 1;
      for (let i = 0; i < len; i += 1) {
        feedCanonical(value[i], hasher, ctx, depth + 1);
        hasher.updateAscii(',');
        if (ctx.lastHeight > maxChildHeight) {
          maxChildHeight = ctx.lastHeight;
        }
        work += ctx.lastWork;
        if (work > MAX_HASH_NODES) {
          work = MAX_HASH_NODES + 1;
        }
      }
      hasher.updateAscii(']');
      ctx.lastHeight = maxChildHeight + 1;
      ctx.lastWork = work;
      ctx.lastSubHash = null;
      return;
    }

    const record = value as Record<string, unknown>;
    const rawKeys = Object.keys(record);
    if (rawKeys.length > remainingWork(ctx)) {
      throw new RangeError(
        `stateHash total node count exceeds limit (${String(MAX_HASH_NODES)})`,
      );
    }
    rawKeys.sort(compareCodeUnits);
    const entries: [string, unknown][] = [];
    for (const key of rawKeys) {
      const propValue = record[key];
      if (propValue !== undefined) {
        entries.push([key, propValue]);
      }
    }
    if (rawKeys.length > entries.length) {
      consumeWork(ctx, rawKeys.length - entries.length);
    }
    hasher.updateAscii(`O${String(entries.length)}{`);
    let maxChildHeight = -1;
    let work = 1 + (rawKeys.length - entries.length);
    for (const [key, propValue] of entries) {
      hasher.updateAscii(`K${String(key.length)}:`);
      hasher.updateUtf16(key);
      hasher.updateAscii('=');
      feedCanonical(propValue, hasher, ctx, depth + 1);
      hasher.updateAscii(',');
      if (ctx.lastHeight > maxChildHeight) {
        maxChildHeight = ctx.lastHeight;
      }
      work += ctx.lastWork;
      if (work > MAX_HASH_NODES) {
        work = MAX_HASH_NODES + 1;
      }
    }
    hasher.updateAscii('}');
    ctx.lastHeight = maxChildHeight + 1;
    ctx.lastWork = work;
    ctx.lastSubHash = null;
  } finally {
    ctx.ancestors.delete(value);
  }
}

function feedCanonical(
  value: unknown,
  hasher: QuadFnv1a32,
  ctx: HashContext,
  depth: number,
): void {
  if (value === null) {
    consumeWork(ctx, 1);
    hasher.updateAscii('N;');
    ctx.lastHeight = -1;
    ctx.lastWork = 1;
    return;
  }

  switch (typeof value) {
    case 'undefined':
      consumeWork(ctx, 1);
      hasher.updateAscii('U;');
      ctx.lastHeight = -1;
      ctx.lastWork = 1;
      return;
    case 'boolean':
      consumeWork(ctx, 1);
      hasher.updateAscii(value ? 'B1;' : 'B0;');
      ctx.lastHeight = -1;
      ctx.lastWork = 1;
      return;
    case 'number': {
      consumeWork(ctx, 1);
      if (!Number.isFinite(value)) {
        throw new RangeError(`stateHash cannot hash non-finite number: ${String(value)}`);
      }
      const normalized = Object.is(value, -0) ? 0 : value;
      hasher.updateAscii(`D${String(normalized)};`);
      ctx.lastHeight = -1;
      ctx.lastWork = 1;
      return;
    }
    case 'bigint':
      consumeWork(ctx, 1);
      hasher.updateAscii(`I${value.toString(10)};`);
      ctx.lastHeight = -1;
      ctx.lastWork = 1;
      return;
    case 'string':
      consumeWork(ctx, 1);
      hasher.updateAscii(`S${String(value.length)}:`);
      hasher.updateUtf16(value);
      hasher.updateAscii(';');
      ctx.lastHeight = -1;
      ctx.lastWork = 1;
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
            `stateHash does not support non-plain object: ${describeNonPlainObject(value)}`,
          );
        }
      }
      if (ctx.ancestors.has(value)) {
        throw new TypeError('stateHash encountered a circular reference');
      }
      if (depth >= MAX_HASH_DEPTH) {
        throw new RangeError(
          `stateHash nesting depth exceeds limit (${String(MAX_HASH_DEPTH)})`,
        );
      }

      const cached = ctx.seen.get(value);
      if (cached !== undefined) {
        if (depth + cached.height >= MAX_HASH_DEPTH) {
          throw new RangeError(
            `stateHash nesting depth exceeds limit (${String(MAX_HASH_DEPTH)})`,
          );
        }
        if (
          cached.subHash === null &&
          cached.work <= MAX_INLINE_REPLAY_WORK &&
          cached.inlineReplays < MAX_INLINE_REPLAYS
        ) {
          cached.inlineReplays += 1;
          feedObjectCanonical(value, hasher, ctx, depth);
          if (ctx.lastWork > cached.work) {
            cached.work = ctx.lastWork;
          }
          return;
        }
        if (cached.subHash === null) {
          const subHasher = new QuadFnv1a32();
          ctx.subHashDepth += 1;
          try {
            feedObjectCanonical(value, subHasher, ctx, depth);
            cached.height = ctx.lastHeight;
            cached.subHash = subHasher.digestHex();
          } finally {
            ctx.subHashDepth -= 1;
          }
        }
        consumeWork(ctx, 1);
        hasher.updateAscii(`R${cached.subHash};`);
        ctx.lastHeight = cached.height;
        ctx.lastWork = MEMOIZED_REF_WORK;
        return;
      }

      feedObjectCanonical(value, hasher, ctx, depth);
      ctx.seen.set(value, {
        height: ctx.lastHeight,
        work: ctx.lastWork,
        inlineReplays: 0,
        subHash: ctx.lastSubHash,
      });
      return;
    }
    default:
      throw new TypeError(`stateHash cannot hash value of type: ${typeof value}`);
  }
}

export function stateHash(state: unknown): string {
  const hasher = new QuadFnv1a32();
  const ctx: HashContext = {
    ancestors: new Set<object>(),
    seen: new Map<object, SeenHashNode>(),
    totalWork: 0,
    memoWork: 0,
    subHashDepth: 0,
    sparseScanWork: 0,
    lastHeight: -1,
    lastWork: 0,
    lastSubHash: null,
  };
  feedCanonical(state, hasher, ctx, 0);
  return hasher.digestHex();
}
