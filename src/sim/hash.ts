const OFFSET_0 = 0x811c9dc5 | 0;
const OFFSET_1 = 0x9e3779b9 | 0;
const OFFSET_2 = 0x85ebca6b | 0;
const OFFSET_3 = 0xc2b2ae35 | 0;

const PRIME_0 = 0x01000193 | 0;
const PRIME_1 = 0x85ebca6b | 0;
const PRIME_2 = 0xc2b2ae35 | 0;
const PRIME_3 = 0x27d4eb2d | 0;

const SALT_1 = 0xa5;
const SALT_2 = 0x5a;
const SALT_3 = 0x3c;

// Reusable scratch buffer for decimal digits of non-negative safe integers (<= 16 digits).
// Safe because all writes and reads occur synchronously inside non-reentrant leaf loops.
const UINT_DIGIT_SCRATCH = new Uint8Array(20);

function buildCanonicalStringElementBytes(text: string): Uint8Array {
  const lenStr = String(text.length);
  const out = new Uint8Array(1 + lenStr.length + 1 + text.length * 2 + 2);
  let pos = 0;
  out[pos++] = 0x53; // 'S'
  for (let i = 0; i < lenStr.length; i += 1) {
    out[pos++] = lenStr.charCodeAt(i);
  }
  out[pos++] = 0x3a; // ':'
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[pos++] = code & 0xff;
    out[pos++] = (code >>> 8) & 0xff;
  }
  out[pos++] = 0x3b; // ';'
  out[pos++] = 0x2c; // ','
  return out;
}

const TILE_ELEMENT_BYTES_WALL = buildCanonicalStringElementBytes('wall');
const TILE_ELEMENT_BYTES_FLOOR = buildCanonicalStringElementBytes('floor');
const TILE_ELEMENT_BYTES_CORRIDOR = buildCanonicalStringElementBytes('corridor');
const TILE_ELEMENT_BYTES_STAIRS_DOWN = buildCanonicalStringElementBytes('stairs_down');

function fmix32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function writeUintDigitsDesc(value: number): number {
  let n = value;
  let pos = 0;
  do {
    const next = Math.floor(n / 10);
    UINT_DIGIT_SCRATCH[pos++] = 48 + (n - next * 10);
    n = next;
  } while (n > 0);
  return pos;
}

class QuadFnv1a32 {
  private h0 = OFFSET_0;
  private h1 = OFFSET_1;
  private h2 = OFFSET_2;
  private h3 = OFFSET_3;

  public updateByte(byte: number): void {
    const b = byte & 0xff;
    this.h0 = Math.imul(this.h0 ^ b, PRIME_0);
    this.h1 = Math.imul(this.h1 ^ (b ^ SALT_1), PRIME_1);
    this.h2 = Math.imul(this.h2 ^ (b ^ SALT_2), PRIME_2);
    this.h3 = Math.imul(this.h3 ^ (b ^ SALT_3), PRIME_3);
  }

  public update2Bytes(b0: number, b1: number): void {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;

    h0 = Math.imul(h0 ^ b0, PRIME_0);
    h1 = Math.imul(h1 ^ (b0 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b0 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b0 ^ SALT_3), PRIME_3);

    h0 = Math.imul(h0 ^ b1, PRIME_0);
    h1 = Math.imul(h1 ^ (b1 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b1 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b1 ^ SALT_3), PRIME_3);

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public update3Bytes(b0: number, b1: number, b2: number): void {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;

    h0 = Math.imul(h0 ^ b0, PRIME_0);
    h1 = Math.imul(h1 ^ (b0 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b0 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b0 ^ SALT_3), PRIME_3);

    h0 = Math.imul(h0 ^ b1, PRIME_0);
    h1 = Math.imul(h1 ^ (b1 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b1 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b1 ^ SALT_3), PRIME_3);

    h0 = Math.imul(h0 ^ b2, PRIME_0);
    h1 = Math.imul(h1 ^ (b2 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b2 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b2 ^ SALT_3), PRIME_3);

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public update4Bytes(b0: number, b1: number, b2: number, b3: number): void {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;

    h0 = Math.imul(h0 ^ b0, PRIME_0);
    h1 = Math.imul(h1 ^ (b0 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b0 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b0 ^ SALT_3), PRIME_3);

    h0 = Math.imul(h0 ^ b1, PRIME_0);
    h1 = Math.imul(h1 ^ (b1 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b1 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b1 ^ SALT_3), PRIME_3);

    h0 = Math.imul(h0 ^ b2, PRIME_0);
    h1 = Math.imul(h1 ^ (b2 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b2 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b2 ^ SALT_3), PRIME_3);

    h0 = Math.imul(h0 ^ b3, PRIME_0);
    h1 = Math.imul(h1 ^ (b3 ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (b3 ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (b3 ^ SALT_3), PRIME_3);

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public updateTaggedAscii(
    prefixByte: number,
    text: string,
    suffixByte: number,
    withComma: boolean,
  ): void {
    let h0 = Math.imul(this.h0 ^ prefixByte, PRIME_0);
    let h1 = Math.imul(this.h1 ^ (prefixByte ^ SALT_1), PRIME_1);
    let h2 = Math.imul(this.h2 ^ (prefixByte ^ SALT_2), PRIME_2);
    let h3 = Math.imul(this.h3 ^ (prefixByte ^ SALT_3), PRIME_3);

    for (let i = 0; i < text.length; i += 1) {
      const b = text.charCodeAt(i) & 0xff;
      h0 = Math.imul(h0 ^ b, PRIME_0);
      h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
    }

    h0 = Math.imul(h0 ^ suffixByte, PRIME_0);
    h1 = Math.imul(h1 ^ (suffixByte ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (suffixByte ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (suffixByte ^ SALT_3), PRIME_3);

    if (withComma) {
      h0 = Math.imul(h0 ^ 0x2c, PRIME_0);
      h1 = Math.imul(h1 ^ (0x2c ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (0x2c ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (0x2c ^ SALT_3), PRIME_3);
    }

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public updateTaggedUint(prefixByte: number, value: number, suffixByte: number): void {
    let h0 = Math.imul(this.h0 ^ prefixByte, PRIME_0);
    let h1 = Math.imul(this.h1 ^ (prefixByte ^ SALT_1), PRIME_1);
    let h2 = Math.imul(this.h2 ^ (prefixByte ^ SALT_2), PRIME_2);
    let h3 = Math.imul(this.h3 ^ (prefixByte ^ SALT_3), PRIME_3);

    if (value < 10) {
      const b = 48 + value;
      h0 = Math.imul(h0 ^ b, PRIME_0);
      h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
    } else if (value < 100) {
      const d0 = (value / 10) | 0;
      const b0 = 48 + d0;
      const b1 = 48 + (value - d0 * 10);
      h0 = Math.imul(h0 ^ b0, PRIME_0);
      h1 = Math.imul(h1 ^ (b0 ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b0 ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b0 ^ SALT_3), PRIME_3);
      h0 = Math.imul(h0 ^ b1, PRIME_0);
      h1 = Math.imul(h1 ^ (b1 ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b1 ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b1 ^ SALT_3), PRIME_3);
    } else {
      const count = writeUintDigitsDesc(value);
      for (let i = count - 1; i >= 0; i -= 1) {
        const b = UINT_DIGIT_SCRATCH[i]!;
        h0 = Math.imul(h0 ^ b, PRIME_0);
        h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
      }
    }

    h0 = Math.imul(h0 ^ suffixByte, PRIME_0);
    h1 = Math.imul(h1 ^ (suffixByte ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (suffixByte ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (suffixByte ^ SALT_3), PRIME_3);

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public updateSignedSafeInt(value: number, withComma: boolean): void {
    // Prefix 'D' (0x44)
    let h0 = Math.imul(this.h0 ^ 0x44, PRIME_0);
    let h1 = Math.imul(this.h1 ^ (0x44 ^ SALT_1), PRIME_1);
    let h2 = Math.imul(this.h2 ^ (0x44 ^ SALT_2), PRIME_2);
    let h3 = Math.imul(this.h3 ^ (0x44 ^ SALT_3), PRIME_3);

    let absVal = value;
    if (absVal < 0) {
      // '-' (0x2d)
      h0 = Math.imul(h0 ^ 0x2d, PRIME_0);
      h1 = Math.imul(h1 ^ (0x2d ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (0x2d ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (0x2d ^ SALT_3), PRIME_3);
      absVal = -absVal;
    } else if (absVal === 0) {
      // Normalize -0 and +0 identically to '0'
      absVal = 0;
    }

    if (absVal < 10) {
      const b = 48 + absVal;
      h0 = Math.imul(h0 ^ b, PRIME_0);
      h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
    } else if (absVal < 100) {
      const d0 = (absVal / 10) | 0;
      const b0 = 48 + d0;
      const b1 = 48 + (absVal - d0 * 10);
      h0 = Math.imul(h0 ^ b0, PRIME_0);
      h1 = Math.imul(h1 ^ (b0 ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b0 ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b0 ^ SALT_3), PRIME_3);
      h0 = Math.imul(h0 ^ b1, PRIME_0);
      h1 = Math.imul(h1 ^ (b1 ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b1 ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b1 ^ SALT_3), PRIME_3);
    } else {
      const count = writeUintDigitsDesc(absVal);
      for (let i = count - 1; i >= 0; i -= 1) {
        const b = UINT_DIGIT_SCRATCH[i]!;
        h0 = Math.imul(h0 ^ b, PRIME_0);
        h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
      }
    }

    // ';' (0x3b)
    h0 = Math.imul(h0 ^ 0x3b, PRIME_0);
    h1 = Math.imul(h1 ^ (0x3b ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (0x3b ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (0x3b ^ SALT_3), PRIME_3);

    if (withComma) {
      h0 = Math.imul(h0 ^ 0x2c, PRIME_0);
      h1 = Math.imul(h1 ^ (0x2c ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (0x2c ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (0x2c ^ SALT_3), PRIME_3);
    }

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public updateString(tagByte: number, text: string, endByte: number, withComma: boolean): void {
    const len = text.length;
    let h0 = Math.imul(this.h0 ^ tagByte, PRIME_0);
    let h1 = Math.imul(this.h1 ^ (tagByte ^ SALT_1), PRIME_1);
    let h2 = Math.imul(this.h2 ^ (tagByte ^ SALT_2), PRIME_2);
    let h3 = Math.imul(this.h3 ^ (tagByte ^ SALT_3), PRIME_3);

    if (len < 10) {
      const b = 48 + len;
      h0 = Math.imul(h0 ^ b, PRIME_0);
      h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
    } else if (len < 100) {
      const d0 = (len / 10) | 0;
      const b0 = 48 + d0;
      const b1 = 48 + (len - d0 * 10);
      h0 = Math.imul(h0 ^ b0, PRIME_0);
      h1 = Math.imul(h1 ^ (b0 ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b0 ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b0 ^ SALT_3), PRIME_3);
      h0 = Math.imul(h0 ^ b1, PRIME_0);
      h1 = Math.imul(h1 ^ (b1 ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (b1 ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (b1 ^ SALT_3), PRIME_3);
    } else {
      const count = writeUintDigitsDesc(len);
      for (let i = count - 1; i >= 0; i -= 1) {
        const b = UINT_DIGIT_SCRATCH[i]!;
        h0 = Math.imul(h0 ^ b, PRIME_0);
        h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
      }
    }

    // ':' (0x3a)
    h0 = Math.imul(h0 ^ 0x3a, PRIME_0);
    h1 = Math.imul(h1 ^ (0x3a ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (0x3a ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (0x3a ^ SALT_3), PRIME_3);

    for (let i = 0; i < len; i += 1) {
      const code = text.charCodeAt(i);
      const lo = code & 0xff;
      h0 = Math.imul(h0 ^ lo, PRIME_0);
      h1 = Math.imul(h1 ^ (lo ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (lo ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (lo ^ SALT_3), PRIME_3);
      const hi = code >>> 8;
      h0 = Math.imul(h0 ^ hi, PRIME_0);
      h1 = Math.imul(h1 ^ (hi ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (hi ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (hi ^ SALT_3), PRIME_3);
    }

    h0 = Math.imul(h0 ^ endByte, PRIME_0);
    h1 = Math.imul(h1 ^ (endByte ^ SALT_1), PRIME_1);
    h2 = Math.imul(h2 ^ (endByte ^ SALT_2), PRIME_2);
    h3 = Math.imul(h3 ^ (endByte ^ SALT_3), PRIME_3);

    if (withComma) {
      h0 = Math.imul(h0 ^ 0x2c, PRIME_0);
      h1 = Math.imul(h1 ^ (0x2c ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (0x2c ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (0x2c ^ SALT_3), PRIME_3);
    }

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
  }

  public updateDenseBoolArrayPrefix(arr: readonly unknown[]): number {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;
    const len = arr.length;
    let i = 0;

    for (; i < len; i += 1) {
      const item = arr[i];
      if (item === true) {
        // 'B' (0x42), '1' (0x31), ';' (0x3b), ',' (0x2c)
        h0 = Math.imul(h0 ^ 0x42, PRIME_0);
        h1 = Math.imul(h1 ^ (0x42 ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x42 ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x42 ^ SALT_3), PRIME_3);

        h0 = Math.imul(h0 ^ 0x31, PRIME_0);
        h1 = Math.imul(h1 ^ (0x31 ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x31 ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x31 ^ SALT_3), PRIME_3);

        h0 = Math.imul(h0 ^ 0x3b, PRIME_0);
        h1 = Math.imul(h1 ^ (0x3b ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x3b ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x3b ^ SALT_3), PRIME_3);

        h0 = Math.imul(h0 ^ 0x2c, PRIME_0);
        h1 = Math.imul(h1 ^ (0x2c ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x2c ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x2c ^ SALT_3), PRIME_3);
      } else if (item === false) {
        // 'B' (0x42), '0' (0x30), ';' (0x3b), ',' (0x2c)
        h0 = Math.imul(h0 ^ 0x42, PRIME_0);
        h1 = Math.imul(h1 ^ (0x42 ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x42 ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x42 ^ SALT_3), PRIME_3);

        h0 = Math.imul(h0 ^ 0x30, PRIME_0);
        h1 = Math.imul(h1 ^ (0x30 ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x30 ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x30 ^ SALT_3), PRIME_3);

        h0 = Math.imul(h0 ^ 0x3b, PRIME_0);
        h1 = Math.imul(h1 ^ (0x3b ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x3b ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x3b ^ SALT_3), PRIME_3);

        h0 = Math.imul(h0 ^ 0x2c, PRIME_0);
        h1 = Math.imul(h1 ^ (0x2c ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x2c ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x2c ^ SALT_3), PRIME_3);
      } else {
        break;
      }
    }

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
    return i;
  }

  public updateDenseStringArrayPrefix(arr: readonly unknown[]): number {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;
    const len = arr.length;
    let i = 0;

    for (; i < len; i += 1) {
      const item = arr[i];
      let bytes: Uint8Array;
      if (item === 'wall') {
        bytes = TILE_ELEMENT_BYTES_WALL;
      } else if (item === 'floor') {
        bytes = TILE_ELEMENT_BYTES_FLOOR;
      } else if (item === 'corridor') {
        bytes = TILE_ELEMENT_BYTES_CORRIDOR;
      } else if (item === 'stairs_down') {
        bytes = TILE_ELEMENT_BYTES_STAIRS_DOWN;
      } else if (typeof item === 'string') {
        this.h0 = h0;
        this.h1 = h1;
        this.h2 = h2;
        this.h3 = h3;
        this.updateString(0x53, item, 0x3b, true);
        h0 = this.h0;
        h1 = this.h1;
        h2 = this.h2;
        h3 = this.h3;
        continue;
      } else {
        break;
      }
      for (let j = 0, bLen = bytes.length; j < bLen; j += 1) {
        const b = bytes[j]!;
        h0 = Math.imul(h0 ^ b, PRIME_0);
        h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
      }
    }

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
    return i;
  }

  public updateDenseIntArrayPrefix(arr: readonly unknown[]): number {
    let h0 = this.h0;
    let h1 = this.h1;
    let h2 = this.h2;
    let h3 = this.h3;
    const len = arr.length;
    let i = 0;

    for (; i < len; i += 1) {
      const item = arr[i];
      if (typeof item !== 'number' || !Number.isSafeInteger(item)) {
        break;
      }

      // 'D' (0x44)
      h0 = Math.imul(h0 ^ 0x44, PRIME_0);
      h1 = Math.imul(h1 ^ (0x44 ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (0x44 ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (0x44 ^ SALT_3), PRIME_3);

      let absVal = item;
      if (absVal < 0) {
        h0 = Math.imul(h0 ^ 0x2d, PRIME_0);
        h1 = Math.imul(h1 ^ (0x2d ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (0x2d ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (0x2d ^ SALT_3), PRIME_3);
        absVal = -absVal;
      } else if (absVal === 0) {
        absVal = 0;
      }

      if (absVal < 10) {
        const b = 48 + absVal;
        h0 = Math.imul(h0 ^ b, PRIME_0);
        h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
      } else if (absVal < 100) {
        const d0 = (absVal / 10) | 0;
        const b0 = 48 + d0;
        const b1 = 48 + (absVal - d0 * 10);
        h0 = Math.imul(h0 ^ b0, PRIME_0);
        h1 = Math.imul(h1 ^ (b0 ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (b0 ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (b0 ^ SALT_3), PRIME_3);
        h0 = Math.imul(h0 ^ b1, PRIME_0);
        h1 = Math.imul(h1 ^ (b1 ^ SALT_1), PRIME_1);
        h2 = Math.imul(h2 ^ (b1 ^ SALT_2), PRIME_2);
        h3 = Math.imul(h3 ^ (b1 ^ SALT_3), PRIME_3);
      } else {
        const count = writeUintDigitsDesc(absVal);
        for (let d = count - 1; d >= 0; d -= 1) {
          const b = UINT_DIGIT_SCRATCH[d]!;
          h0 = Math.imul(h0 ^ b, PRIME_0);
          h1 = Math.imul(h1 ^ (b ^ SALT_1), PRIME_1);
          h2 = Math.imul(h2 ^ (b ^ SALT_2), PRIME_2);
          h3 = Math.imul(h3 ^ (b ^ SALT_3), PRIME_3);
        }
      }

      // ';' (0x3b), ',' (0x2c)
      h0 = Math.imul(h0 ^ 0x3b, PRIME_0);
      h1 = Math.imul(h1 ^ (0x3b ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (0x3b ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (0x3b ^ SALT_3), PRIME_3);

      h0 = Math.imul(h0 ^ 0x2c, PRIME_0);
      h1 = Math.imul(h1 ^ (0x2c ^ SALT_1), PRIME_1);
      h2 = Math.imul(h2 ^ (0x2c ^ SALT_2), PRIME_2);
      h3 = Math.imul(h3 ^ (0x2c ^ SALT_3), PRIME_3);
    }

    this.h0 = h0;
    this.h1 = h1;
    this.h2 = h2;
    this.h3 = h3;
    return i;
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

function describeNonPlainObject(value: object): string {
  const ctor = (value as { readonly constructor?: { readonly name?: unknown } }).constructor;
  return typeof ctor?.name === 'string' && ctor.name.length > 0 ? ctor.name : 'Object';
}

function feedCanonical(
  value: unknown,
  hasher: QuadFnv1a32,
  ancestors: Set<object>,
  withComma: boolean,
): void {
  if (value === null) {
    if (withComma) {
      hasher.update3Bytes(0x4e, 0x3b, 0x2c); // N;,
    } else {
      hasher.update2Bytes(0x4e, 0x3b); // N;
    }
    return;
  }

  switch (typeof value) {
    case 'undefined':
      if (withComma) {
        hasher.update3Bytes(0x55, 0x3b, 0x2c); // U;,
      } else {
        hasher.update2Bytes(0x55, 0x3b); // U;
      }
      return;
    case 'boolean':
      if (withComma) {
        hasher.update4Bytes(0x42, value ? 0x31 : 0x30, 0x3b, 0x2c); // B1;, / B0;,
      } else {
        hasher.update3Bytes(0x42, value ? 0x31 : 0x30, 0x3b); // B1; / B0;
      }
      return;
    case 'number': {
      if (!Number.isFinite(value)) {
        throw new RangeError(`stateHash cannot hash non-finite number: ${String(value)}`);
      }
      if (Number.isSafeInteger(value)) {
        hasher.updateSignedSafeInt(value, withComma);
      } else {
        const normalized = value === 0 ? 0 : value;
        hasher.updateTaggedAscii(0x44, String(normalized), 0x3b, withComma);
      }
      return;
    }
    case 'bigint':
      hasher.updateTaggedAscii(0x49, value.toString(10), 0x3b, withComma);
      return;
    case 'string':
      hasher.updateString(0x53, value, 0x3b, withComma);
      return;
    case 'object': {
      if (Array.isArray(value)) {
        if (ancestors.has(value)) {
          throw new TypeError('stateHash encountered a circular reference');
        }
        const len = value.length;
        hasher.updateTaggedUint(0x41, len, 0x5b); // A<len>[
        if (len > 0) {
          let startIdx = 0;
          const first = value[0];
          if (typeof first === 'boolean') {
            startIdx = hasher.updateDenseBoolArrayPrefix(value);
          } else if (typeof first === 'string') {
            startIdx = hasher.updateDenseStringArrayPrefix(value);
          } else if (typeof first === 'number') {
            startIdx = hasher.updateDenseIntArrayPrefix(value);
          }
          if (startIdx < len) {
            ancestors.add(value);
            try {
              for (let i = startIdx; i < len; i += 1) {
                feedCanonical(value[i], hasher, ancestors, true);
              }
            } finally {
              ancestors.delete(value);
            }
          }
        }
        if (withComma) {
          hasher.update2Bytes(0x5d, 0x2c); // ],
        } else {
          hasher.updateByte(0x5d); // ]
        }
        return;
      }

      const proto: unknown = Object.getPrototypeOf(value);
      if ((proto !== Object.prototype && proto !== null) || ArrayBuffer.isView(value)) {
        throw new TypeError(
          `stateHash does not support non-plain object: ${describeNonPlainObject(value)}`,
        );
      }
      if (ancestors.has(value)) {
        throw new TypeError('stateHash encountered a circular reference');
      }
      ancestors.add(value);
      try {
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record);
        let count = keys.length;
        let writeIdx = 0;
        let hasUndefined = false;
        for (let i = 0; i < count; i += 1) {
          const k = keys[i]!;
          if (record[k] === undefined) {
            if (!hasUndefined) {
              hasUndefined = true;
              writeIdx = i;
            }
          } else if (hasUndefined) {
            keys[writeIdx] = k;
            writeIdx += 1;
          }
        }
        if (hasUndefined) {
          keys.length = writeIdx;
          count = writeIdx;
        }
        if (count === 2) {
          if (keys[0]! > keys[1]!) {
            const tmp = keys[0]!;
            keys[0] = keys[1]!;
            keys[1] = tmp;
          }
        } else if (count > 2) {
          if (count <= 32) {
            for (let i = 1; i < count; i += 1) {
              const cur = keys[i]!;
              let j = i - 1;
              if (keys[j]! > cur) {
                keys[i] = keys[j]!;
                j -= 1;
                while (j >= 0 && keys[j]! > cur) {
                  keys[j + 1] = keys[j]!;
                  j -= 1;
                }
                keys[j + 1] = cur;
              }
            }
          } else {
            keys.sort();
          }
        }

        hasher.updateTaggedUint(0x4f, count, 0x7b); // O<count>{
        for (let i = 0; i < count; i += 1) {
          const key = keys[i]!;
          hasher.updateString(0x4b, key, 0x3d, false); // K<len>:<utf16>=
          feedCanonical(record[key], hasher, ancestors, true);
        }
        if (withComma) {
          hasher.update2Bytes(0x7d, 0x2c); // },
        } else {
          hasher.updateByte(0x7d); // }
        }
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
  feedCanonical(state, hasher, new Set<object>(), false);
  return hasher.digestHex();
}
