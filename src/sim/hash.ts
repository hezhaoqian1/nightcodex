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
const MAX_INLINE_REPLAY_BYTES = 4 * 1024 * 1024;
const MAX_BYTE_CACHE_TOTAL = 4 * 1024 * 1024;
const OVERFLOW_REF_WORK = MAX_HASH_NODES + 1;

const HAS_OWN = Object.prototype.hasOwnProperty;

interface HashSink {
  updateAscii(text: string): void;
  updateUtf16(text: string): void;
  updateBytes(buf: Uint8Array): void;
  markOverflow?(): void;
}

interface SeenHashNode {
  height: number;
  work: number;
  bytes: Uint8Array | null;
  subHash: string | null;
  isLargeArray: boolean;
}

interface HashContext {
  readonly ancestors: Set<object>;
  readonly seen: Map<object, SeenHashNode>;
  totalWork: number;
  memoWork: number;
  subHashDepth: number;
  sparseScanWork: number;
  replayedBytes: number;
  cachedBytesTotal: number;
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

class QuadFnv1a32 implements HashSink {
  private h0 = OFFSET_0;
  private h1 = OFFSET_1;
  private h2 = OFFSET_2;
  private h3 = OFFSET_3;

  public updateAscii(text: string): void {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;
    for (let i = 0; i < text.length; i += 1) {
      const b = text.charCodeAt(i) & 0xff;
      h0 = Math.imul(h0 ^ b, PRIME_0) >>> 0;
      h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1) >>> 0;
      h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2) >>> 0;
      h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3) >>> 0;
    }
    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public updateUtf16(text: string): void {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      const lo = code & 0xff;
      h0 = Math.imul(h0 ^ lo, PRIME_0) >>> 0;
      h1 = Math.imul(h1 ^ (lo ^ SALT_1), PRIME_1) >>> 0;
      h2 = Math.imul(h2 ^ (lo ^ SALT_2), PRIME_2) >>> 0;
      h3 = Math.imul(h3 ^ (lo ^ SALT_3), PRIME_3) >>> 0;
      const hi = (code >>> 8) & 0xff;
      h0 = Math.imul(h0 ^ hi, PRIME_0) >>> 0;
      h1 = Math.imul(h1 ^ (hi ^ SALT_1), PRIME_1) >>> 0;
      h2 = Math.imul(h2 ^ (hi ^ SALT_2), PRIME_2) >>> 0;
      h3 = Math.imul(h3 ^ (hi ^ SALT_3), PRIME_3) >>> 0;
    }
    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public updateBytes(buf: Uint8Array): void {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;
    for (let i = 0; i < buf.length; i += 1) {
      const b = buf[i]!;
      h0 = Math.imul(h0 ^ b, PRIME_0) >>> 0;
      h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1) >>> 0;
      h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2) >>> 0;
      h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3) >>> 0;
    }
    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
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

class ByteBufferSink implements HashSink {
  private buf = new Uint8Array(64);
  private len = 0;
  public overflowed = false;
  private readonly maxBytes: number;

  public constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  public markOverflow(): void {
    this.overflowed = true;
  }

  private ensure(extra: number): boolean {
    if (this.overflowed) {
      return false;
    }
    const needed = this.len + extra;
    if (needed > this.maxBytes) {
      this.overflowed = true;
      return false;
    }
    if (needed <= this.buf.length) {
      return true;
    }
    let cap = this.buf.length;
    while (cap < needed) {
      cap *= 2;
    }
    if (cap > this.maxBytes) {
      cap = this.maxBytes;
    }
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
    return true;
  }

  public updateAscii(text: string): void {
    const n = text.length;
    if (!this.ensure(n)) {
      return;
    }
    const buf = this.buf;
    let pos = this.len;
    for (let i = 0; i < n; i += 1) {
      buf[pos] = text.charCodeAt(i) & 0xff;
      pos += 1;
    }
    this.len = pos;
  }

  public updateUtf16(text: string): void {
    const n = text.length;
    if (!this.ensure(n * 2)) {
      return;
    }
    const buf = this.buf;
    let pos = this.len;
    for (let i = 0; i < n; i += 1) {
      const code = text.charCodeAt(i);
      buf[pos] = code & 0xff;
      buf[pos + 1] = (code >>> 8) & 0xff;
      pos += 2;
    }
    this.len = pos;
  }

  public updateBytes(src: Uint8Array): void {
    if (!this.ensure(src.length)) {
      return;
    }
    this.buf.set(src, this.len);
    this.len += src.length;
  }

  public toBytes(): Uint8Array {
    return this.buf.slice(0, this.len);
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
  hasher: HashSink,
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
  ctx.lastWork = 1;
  ctx.lastSubHash = sparseDigest;
}

function feedObjectCanonical(
  value: object,
  hasher: HashSink,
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
          work = OVERFLOW_REF_WORK;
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
        work = OVERFLOW_REF_WORK;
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
  hasher: HashSink,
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
        if (ctx.subHashDepth === 0 && cached.subHash === null) {
          if (cached.bytes !== null) {
            if (
              cached.work <= MAX_HASH_NODES &&
              ctx.totalWork + cached.work <= MAX_HASH_NODES &&
              ctx.replayedBytes + cached.bytes.length <= MAX_INLINE_REPLAY_BYTES
            ) {
              consumeWork(ctx, cached.work);
              ctx.replayedBytes += cached.bytes.length;
              hasher.updateBytes(cached.bytes);
              ctx.lastHeight = cached.height;
              ctx.lastWork = cached.work;
              return;
            }
          } else if (
            cached.work <= MAX_HASH_NODES &&
            ctx.totalWork + cached.work <= MAX_HASH_NODES &&
            ctx.replayedBytes < MAX_INLINE_REPLAY_BYTES
          ) {
            const savedTotalWork = ctx.totalWork;
            const savedReplayedBytes = ctx.replayedBytes;
            const savedSparseScanWork = ctx.sparseScanWork;
            const recorder = new ByteBufferSink(MAX_INLINE_REPLAY_BYTES - ctx.replayedBytes);
            feedObjectCanonical(value, recorder, ctx, depth);
            if (!recorder.overflowed) {
              const bytes = recorder.toBytes();
              if (ctx.cachedBytesTotal + bytes.length <= MAX_BYTE_CACHE_TOTAL) {
                cached.bytes = bytes;
                ctx.cachedBytesTotal += bytes.length;
              }
              ctx.replayedBytes = savedReplayedBytes + bytes.length;
              hasher.updateBytes(bytes);
              cached.height = ctx.lastHeight;
              if (ctx.lastWork > cached.work) {
                cached.work = ctx.lastWork;
              }
              return;
            }
            ctx.totalWork = savedTotalWork;
            ctx.replayedBytes = savedReplayedBytes;
            ctx.sparseScanWork = savedSparseScanWork;
          }
        }
        if (cached.subHash === null) {
          if (cached.bytes !== null) {
            const subHasher = new QuadFnv1a32();
            subHasher.updateBytes(cached.bytes);
            cached.subHash = subHasher.digestHex();
          } else {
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
        }
        consumeWork(ctx, 1);
        hasher.updateAscii(`R${cached.subHash};`);
        if (!cached.isLargeArray && hasher.markOverflow !== undefined) {
          hasher.markOverflow();
        }
        ctx.lastHeight = cached.height;
        ctx.lastWork = cached.isLargeArray ? 1 : OVERFLOW_REF_WORK;
        return;
      }

      feedObjectCanonical(value, hasher, ctx, depth);
      ctx.seen.set(value, {
        height: ctx.lastHeight,
        work: ctx.lastWork,
        bytes: null,
        subHash: ctx.lastSubHash,
        isLargeArray: ctx.lastSubHash !== null,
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
    replayedBytes: 0,
    cachedBytesTotal: 0,
    lastHeight: -1,
    lastWork: 0,
    lastSubHash: null,
  };
  feedCanonical(state, hasher, ctx, 0);
  return hasher.digestHex();
}
