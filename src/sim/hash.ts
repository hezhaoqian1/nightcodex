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

function describeNonPlainObject(value: object): string {
  const ctor = (value as { readonly constructor?: { readonly name?: unknown } }).constructor;
  return typeof ctor?.name === 'string' && ctor.name.length > 0 ? ctor.name : 'Object';
}

function feedCanonical(
  value: unknown,
  hasher: QuadFnv1a32,
  ancestors: Set<object>,
  depth: number,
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
            `stateHash does not support non-plain object: ${describeNonPlainObject(value)}`,
          );
        }
      }
      if (ancestors.has(value)) {
        throw new TypeError('stateHash encountered a circular reference');
      }
      if (depth >= MAX_HASH_DEPTH) {
        throw new RangeError(
          `stateHash nesting depth exceeds limit (${String(MAX_HASH_DEPTH)})`,
        );
      }
      ancestors.add(value);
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
          hasher.updateAscii(`A${String(len)}[`);
          for (let i = 0; i < len; i += 1) {
            feedCanonical(value[i], hasher, ancestors, depth + 1);
            hasher.updateAscii(',');
          }
          hasher.updateAscii(']');
          return;
        }

        const record = value as Record<string, unknown>;
        const rawKeys = Object.keys(record).sort(compareCodeUnits);
        const entries: [string, unknown][] = [];
        for (const key of rawKeys) {
          const propValue = record[key];
          if (propValue !== undefined) {
            entries.push([key, propValue]);
          }
        }
        hasher.updateAscii(`O${String(entries.length)}{`);
        for (const [key, propValue] of entries) {
          hasher.updateAscii(`K${String(key.length)}:`);
          hasher.updateUtf16(key);
          hasher.updateAscii('=');
          feedCanonical(propValue, hasher, ancestors, depth + 1);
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

export function stateHash(state: unknown): string {
  const hasher = new QuadFnv1a32();
  feedCanonical(state, hasher, new Set<object>(), 0);
  return hasher.digestHex();
}
