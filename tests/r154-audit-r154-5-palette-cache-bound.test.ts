import { afterEach, describe, expect, it, vi } from 'vitest';

const TEST_MAX_DYNAMIC_ALPHA_TABLES = 256;
const TEST_MAX_EXACT_ALIASES_PER_TABLE = 4;
const TEST_MAX_REGISTER_ALPHA_HEXES = 1024;

type PaletteModule = typeof import('../src/render/palette');

async function loadFreshPaletteModule(): Promise<PaletteModule> {
  vi.resetModules();
  return import('../src/render/palette');
}

function generateCasePermutations(hex6: string): string[] {
  const digits = hex6.startsWith('#') ? hex6.slice(1) : hex6;
  const letterIndices: number[] = [];
  for (let i = 0; i < digits.length; i += 1) {
    const ch = digits[i]!;
    if (ch.toLowerCase() !== ch.toUpperCase()) {
      letterIndices.push(i);
    }
  }
  const total = 1 << letterIndices.length;
  const out: string[] = [];
  for (let mask = 0; mask < total; mask += 1) {
    const chars = digits.toLowerCase().split('');
    for (let bit = 0; bit < letterIndices.length; bit += 1) {
      if ((mask & (1 << bit)) !== 0) {
        const idx = letterIndices[bit]!;
        chars[idx] = chars[idx]!.toUpperCase();
      }
    }
    out.push(`#${chars.join('')}`);
  }
  return out;
}

/**
 * Captures the private `PALETTE_ALPHA_TABLES` Map instance without requiring test-only exports
 * by observing which Map receives a sentinel `#RRGGBB` registration.
 */
function captureAlphaTablesMap(mod: PaletteModule): Map<unknown, unknown> {
  let captured: Map<unknown, unknown> | undefined;
  const origSet = Map.prototype.set;
  const spy = vi
    .spyOn(Map.prototype, 'set')
    .mockImplementation(function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (
        key === '#010203' &&
        value !== null &&
        typeof value === 'object' &&
        'slots' in value
      ) {
        captured = this;
      }
      return origSet.call(this, key, value);
    });
  try {
    mod.registerAlphaTableHex('#010203');
  } finally {
    spy.mockRestore();
  }
  if (captured === undefined) {
    throw new Error('Failed to observe PALETTE_ALPHA_TABLES Map during sentinel registration');
  }
  return captured;
}

/**
 * Returns true if `withAlpha(hex, freshAlpha)` hits Tier-1 `PALETTE_ALPHA_TABLES`
 * (0 `Map.prototype.set` calls on Tier-2 `WITH_ALPHA_CACHE`).
 */
function isTier1Hit(mod: PaletteModule, hex: string, freshAlpha: number): boolean {
  const setSpy = vi.spyOn(Map.prototype, 'set');
  try {
    const out = mod.withAlpha(hex, freshAlpha);
    expect(out.startsWith('rgba(')).toBe(true);
    return setSpy.mock.calls.length === 0;
  } finally {
    setSpy.mockRestore();
  }
}

function makeRevokedArrayProxy<T>(initial: T[] = []): T[] {
  const { proxy, revoke } = Proxy.revocable(initial, {});
  revoke();
  return proxy;
}

function makeRevokedObjectProxy<T extends object>(initial: T): T {
  const { proxy, revoke } = Proxy.revocable(initial, {});
  revoke();
  return proxy;
}

function createCappedSparseArrayProxy<T>(
  length: number,
  cap: number,
  entries: ReadonlyArray<readonly [number, T]>,
): {
  readonly array: T[];
  readonly getReadsAtOrAboveCap: () => number;
} {
  const backing = new Array<T>(length);
  for (const [idx, val] of entries) {
    backing[idx] = val;
  }
  let readsAtOrAboveCap = 0;
  const checkProp = (prop: string | symbol): void => {
    if (typeof prop === 'string') {
      const idx = Number(prop);
      if (Number.isInteger(idx) && idx >= cap) {
        readsAtOrAboveCap += 1;
      }
    }
  };
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      checkProp(prop);
      return Reflect.get(target, prop, receiver);
    },
    getOwnPropertyDescriptor(target, prop) {
      checkProp(prop);
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    has(target, prop) {
      checkProp(prop);
      return Reflect.has(target, prop);
    },
  });
  return {
    array: proxy,
    getReadsAtOrAboveCap: () => readsAtOrAboveCap,
  };
}

describe('R154 Core Audit [R154-5][P2]: PALETTE_ALPHA_TABLES bounded cache & registerAlphaTableHexes hardening', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('bounds PALETTE_ALPHA_TABLES across 4,000 unique dynamic hexes while keeping all built-in PALETTE entries pinned', async () => {
    const mod = await loadFreshPaletteModule();
    const alphaTablesMap = captureAlphaTablesMap(mod);
    const pinnedUniqueCount = new Set(
      Object.values(mod.PALETTE).map((hex) => hex.toUpperCase()),
    ).size;

    const paletteUpperSet = new Set(
      Object.values(mod.PALETTE).map((hex) => hex.toUpperCase()),
    );
    const dynamicHexes: string[] = [];
    for (let i = 0; dynamicHexes.length < 4000; i += 1) {
      // Deterministic mixed-case hexes guaranteed distinct from built-in PALETTE
      const raw = (0x1a0000 + i).toString(16).padStart(6, '0');
      const mixed = `#${raw[0]!.toUpperCase()}${raw[1]!.toLowerCase()}${raw[2]!.toUpperCase()}${raw[3]!.toLowerCase()}${raw[4]!.toUpperCase()}${raw[5]!.toLowerCase()}`;
      if (!paletteUpperSet.has(mixed.toUpperCase()) && mixed.toUpperCase() !== '#010203') {
        dynamicHexes.push(mixed);
      }
    }

    let maxObservedTableKeys = alphaTablesMap.size;
    for (let i = 0; i < dynamicHexes.length; i += 1) {
      mod.registerAlphaTableHex(dynamicHexes[i]!);
      if (alphaTablesMap.size > maxObservedTableKeys) {
        maxObservedTableKeys = alphaTablesMap.size;
      }
    }

    // Strict upper bound on PALETTE_ALPHA_TABLES key count:
    // At most (pinned + 256 dynamic) * 3 keys for 1 mixed-case alias per dynamic hex.
    const maxExpectedKeys = (pinnedUniqueCount + TEST_MAX_DYNAMIC_ALPHA_TABLES) * 3;
    expect(maxObservedTableKeys).toBeLessThanOrEqual(maxExpectedKeys);
    expect(alphaTablesMap.size).toBeLessThanOrEqual(maxExpectedKeys);

    // Distinct underlying PaletteAlphaTable instances must be strictly <= pinned + 256 dynamic
    const uniqueTables = new Set(alphaTablesMap.values());
    expect(uniqueTables.size).toBeLessThanOrEqual(
      pinnedUniqueCount + TEST_MAX_DYNAMIC_ALPHA_TABLES,
    );

    // FIFO eviction boundary check:
    // - Earliest dynamic hexes (and the 257th-most-recent) were evicted from Tier-1
    expect(isTier1Hit(mod, dynamicHexes[0]!, 0.311)).toBe(false);
    expect(
      isTier1Hit(mod, dynamicHexes[dynamicHexes.length - TEST_MAX_DYNAMIC_ALPHA_TABLES - 1]!, 0.313),
    ).toBe(false);
    // - The 256 most recently registered dynamic hexes remain in Tier-1
    expect(
      isTier1Hit(mod, dynamicHexes[dynamicHexes.length - TEST_MAX_DYNAMIC_ALPHA_TABLES]!, 0.317),
    ).toBe(true);
    expect(isTier1Hit(mod, dynamicHexes[dynamicHexes.length - 1]!, 0.319)).toBe(true);

    // ALL built-in PALETTE entries (upper & lower) + invalid inkDeep fallback remain permanently pinned in Tier-1
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    for (const pHex of Object.values(mod.PALETTE)) {
      expect(mod.withAlpha(pHex, 0.371).startsWith('rgba(')).toBe(true);
      expect(mod.withAlpha(pHex.toLowerCase(), 0.373).startsWith('rgba(')).toBe(true);
    }
    expect(mod.withAlpha('invalid-hex', 0.377)).toBe(mod.withAlpha(mod.PALETTE.inkDeep, 0.377));
    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(mapDeleteSpy).not.toHaveBeenCalled();
  });

  it('caps exact mixed-case aliases under 64 casing permutations and deletes all aliases when a dynamic table is evicted', async () => {
    const mod = await loadFreshPaletteModule();
    const alphaTablesMap = captureAlphaTablesMap(mod);

    // 1. 64 casing permutations of a dynamic hex (#ABCDEF)
    const dynamicPerms = generateCasePermutations('#abcdef');
    expect(dynamicPerms.length).toBe(64);
    const sizeBeforeDynamic = alphaTablesMap.size;
    for (const variant of dynamicPerms) {
      mod.registerAlphaTableHex(variant);
    }
    const dynamicKeyGrowth = alphaTablesMap.size - sizeBeforeDynamic;
    // At most upper + lower + MAX_EXACT_ALIASES_PER_TABLE (2 + 4 = 6 keys), NEVER 64
    expect(dynamicKeyGrowth).toBeLessThanOrEqual(2 + TEST_MAX_EXACT_ALIASES_PER_TABLE);

    // All 64 permutations still resolve via Tier-1 canonical hit with 0 Tier-2 Map.set churn
    const tier1SetSpy = vi.spyOn(Map.prototype, 'set');
    for (const variant of dynamicPerms) {
      expect(mod.withAlpha(variant, 0.421)).toBe('rgba(171, 205, 239, 0.421)');
    }
    expect(tier1SetSpy).not.toHaveBeenCalled();
    tier1SetSpy.mockRestore();

    // 2. 16 casing permutations of a pinned PALETTE hex (#EDE6D6, 4 hex letters) also cap exact aliases
    const pinnedPerms = generateCasePermutations(mod.PALETTE.textPrimary);
    expect(pinnedPerms.length).toBe(16);
    const sizeBeforePinned = alphaTablesMap.size;
    for (const variant of pinnedPerms) {
      mod.registerAlphaTableHex(variant);
    }
    const pinnedKeyGrowth = alphaTablesMap.size - sizeBeforePinned;
    expect(pinnedKeyGrowth).toBeLessThanOrEqual(TEST_MAX_EXACT_ALIASES_PER_TABLE);

    // 3. Evict dynamic #ABCDEF by registering 300 newer unique dynamic hexes
    for (let i = 0; i < TEST_MAX_DYNAMIC_ALPHA_TABLES + 44; i += 1) {
      const hex = `#2B${i.toString(16).toUpperCase().padStart(4, '0')}`;
      mod.registerAlphaTableHex(hex);
    }

    // Zero orphaned keys for ANY of the 64 permutations of #ABCDEF
    for (const variant of dynamicPerms) {
      expect(alphaTablesMap.has(variant)).toBe(false);
    }
    // Pinned PALETTE.textPrimary upper & lower remain intact
    expect(alphaTablesMap.has(mod.PALETTE.textPrimary)).toBe(true);
    expect(alphaTablesMap.has(mod.PALETTE.textPrimary.toLowerCase())).toBe(true);
  });

  it('preserves bit-identical withAlpha() output via Tier-2 cache after dynamic table eviction and keeps idempotent re-registration zero-write', async () => {
    const mod = await loadFreshPaletteModule();
    const targetHexes = ['#12Ab34', '#Fe9876', '#00fF88'] as const;
    const sampleAlphas = [
      0,
      0.1455,
      0.25,
      0.5,
      0.78,
      0.9995,
      1,
      -0.5,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ] as const;

    mod.registerAlphaTableHexes(targetHexes);

    // Idempotent re-registration must perform 0 Map.set writes
    const idempotentSpy = vi.spyOn(Map.prototype, 'set');
    mod.registerAlphaTableHex('#12Ab34');
    mod.registerAlphaTableHex('#12AB34');
    mod.registerAlphaTableHex('#12ab34');
    mod.registerAlphaTableHexes(targetHexes);
    expect(idempotentSpy).not.toHaveBeenCalled();
    idempotentSpy.mockRestore();

    // Record Tier-1 baseline outputs across exact, upper, lower, and whitespace-padded forms
    const baseline = new Map<string, string>();
    for (const hex of targetHexes) {
      const forms = [hex, hex.toUpperCase(), hex.toLowerCase(), `  ${hex}  `];
      for (const form of forms) {
        for (let ai = 0; ai < sampleAlphas.length; ai += 1) {
          const alpha = sampleAlphas[ai]!;
          baseline.set(`${form}|${ai}`, mod.withAlpha(form, alpha));
        }
      }
    }

    // Evict all 3 target hexes from Tier-1
    for (let i = 0; i < TEST_MAX_DYNAMIC_ALPHA_TABLES + 32; i += 1) {
      mod.registerAlphaTableHex(`#3C${i.toString(16).toUpperCase().padStart(4, '0')}`);
    }
    expect(isTier1Hit(mod, '#12Ab34', 0.443)).toBe(false);
    expect(isTier1Hit(mod, '#Fe9876', 0.447)).toBe(false);
    expect(isTier1Hit(mod, '#00fF88', 0.449)).toBe(false);

    // Every evicted hex & spelling must produce bit-identical rgba(...) strings via Tier-2
    for (const hex of targetHexes) {
      const forms = [hex, hex.toUpperCase(), hex.toLowerCase(), `  ${hex}  `];
      for (const form of forms) {
        for (let ai = 0; ai < sampleAlphas.length; ai += 1) {
          const alpha = sampleAlphas[ai]!;
          expect(mod.withAlpha(form, alpha)).toBe(baseline.get(`${form}|${ai}`));
        }
      }
    }
  });

  it('bounds registerAlphaTableHexes on a 20M sparse array (< 50ms), skips holes safely, and registers valid early entries', async () => {
    const mod = await loadFreshPaletteModule();

    // 1. Raw 20M sparse array with valid early entries
    const sparse20M = new Array<string>(20_000_000);
    sparse20M[0] = '#1A2B3C';
    sparse20M[17] = '#4D5E6F';
    sparse20M[19_999_999] = '#998877';

    const t0 = performance.now();
    expect(() => mod.registerAlphaTableHexes(sparse20M)).not.toThrow();
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(50);
    expect(isTier1Hit(mod, '#1A2B3C', 0.511)).toBe(true);
    expect(isTier1Hit(mod, '#4D5E6F', 0.513)).toBe(true);
    expect(isTier1Hit(mod, '#998877', 0.517)).toBe(false);

    // 2. Capped sparse-array Proxy must never probe any index >= MAX_REGISTER_ALPHA_HEXES (1024)
    const { array: cappedProxy, getReadsAtOrAboveCap } = createCappedSparseArrayProxy<string>(
      500_000,
      TEST_MAX_REGISTER_ALPHA_HEXES,
      [
        [0, '#2B3C4D'],
        [100, '#5E6F70'],
      ],
    );
    expect(() => mod.registerAlphaTableHexes(cappedProxy)).not.toThrow();
    expect(getReadsAtOrAboveCap()).toBe(0);
    expect(isTier1Hit(mod, '#2B3C4D', 0.521)).toBe(true);
    expect(isTier1Hit(mod, '#5E6F70', 0.523)).toBe(true);

    // 3. Sparse hole must NOT traverse prototype chain (hasOwnProperty guard)
    const sparseWithHostileProto: string[] = new Array<string>(4);
    sparseWithHostileProto[0] = '#6A7B8C';
    sparseWithHostileProto[3] = '#7C8D9E';
    let protoGetterCalls = 0;
    const hostileProto = Object.create(Array.prototype) as object;
    Object.defineProperty(hostileProto, 1, {
      get() {
        protoGetterCalls += 1;
        throw new Error('prototype hole getter must not be invoked');
      },
      enumerable: true,
      configurable: true,
    });
    Object.setPrototypeOf(sparseWithHostileProto, hostileProto);

    expect(() => mod.registerAlphaTableHexes(sparseWithHostileProto)).not.toThrow();
    expect(protoGetterCalls).toBe(0);
    expect(isTier1Hit(mod, '#6A7B8C', 0.531)).toBe(true);
    expect(isTier1Hit(mod, '#7C8D9E', 0.533)).toBe(true);
  });

  it('fails closed without throwing on revoked Proxies, throwing .length, throwing element getters, null, undefined, and Symbols', async () => {
    const mod = await loadFreshPaletteModule();

    const revokedArr = makeRevokedArrayProxy<string>(['#112233']);
    const revokedObj = makeRevokedObjectProxy<{ hex: string }>({ hex: '#112233' });
    const throwingLengthProxy = new Proxy(['#112233'], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('hostile length getter');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const infiniteLengthProxy = new Proxy(['#112233'], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          return Number.POSITIVE_INFINITY;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const nanLengthProxy = new Proxy(['#112233'], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          return Number.NaN;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    // Throwing element getter at index 0 must be skipped cleanly while valid index 1 is still registered
    const throwingElemArr: string[] = [];
    Object.defineProperty(throwingElemArr, 0, {
      get() {
        throw new Error('hostile element getter at 0');
      },
      enumerable: true,
      configurable: true,
    });
    throwingElemArr[1] = '#3C4D5E';

    // Throwing descriptor trap at index 0 must still register valid index 1
    const throwingDescProxy = new Proxy(['#112233', '#4D5E60'], {
      getOwnPropertyDescriptor(target, prop) {
        if (prop === '0') {
          throw new Error('hostile descriptor trap at 0');
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });

    // Self-revoking Proxy that revokes itself on index 0 read
    let revokeSelf: (() => void) | undefined;
    const selfRevoking = Proxy.revocable(['#112233', '#5E6F71'], {
      get(target, prop, receiver) {
        if (prop === '0' && revokeSelf !== undefined) {
          revokeSelf();
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    revokeSelf = selfRevoking.revoke;

    const hostileObject = {
      toString() {
        throw new Error('hostile toString');
      },
      valueOf() {
        throw new Error('hostile valueOf');
      },
    };
    const sym = Symbol('hostile');

    // registerAlphaTableHexes hostile inputs
    for (const hostile of [
      revokedArr,
      revokedObj,
      throwingLengthProxy,
      infiniteLengthProxy,
      nanLengthProxy,
      throwingElemArr,
      throwingDescProxy,
      selfRevoking.proxy,
      null,
      undefined,
      sym,
      42,
      BigInt(7),
      hostileObject,
      [null, undefined, sym, revokedObj, hostileObject, '#5F6A7B'],
    ]) {
      expect(() => mod.registerAlphaTableHexes(hostile as unknown as string[])).not.toThrow();
    }

    // Valid elements after throwing index-0 slots or hostile siblings MUST still be registered!
    expect(isTier1Hit(mod, '#3C4D5E', 0.611)).toBe(true);
    expect(isTier1Hit(mod, '#4D5E60', 0.613)).toBe(true);
    expect(isTier1Hit(mod, '#5F6A7B', 0.617)).toBe(true);

    // registerAlphaTableHex & other exported palette utilities on hostile scalar inputs
    const hostileScalars: unknown[] = [
      null,
      undefined,
      sym,
      revokedArr,
      revokedObj,
      hostileObject,
      42,
      BigInt(9),
      '#GG1234',
      '',
    ];
    const fallbackRgb = mod.hexToRgb(mod.PALETTE.inkDeep);
    const fallbackNum = mod.hexToNumber(mod.PALETTE.inkDeep);
    const fallbackRgba0 = mod.withAlpha(mod.PALETTE.inkDeep, 0);
    const fallbackRgbaHalf = mod.withAlpha(mod.PALETTE.inkDeep, 0.5);

    for (const bad of hostileScalars) {
      expect(() => mod.registerAlphaTableHex(bad as string)).not.toThrow();
      expect(mod.hexToRgb(bad as string)).toEqual(fallbackRgb);
      expect(mod.hexToNumber(bad as string)).toBe(fallbackNum);
      expect(mod.withAlpha(bad as string, 0.5)).toBe(fallbackRgbaHalf);
      const expectedClampedAlpha = typeof bad === 'number' && Number.isFinite(bad) ? Math.max(0, Math.min(1, bad)) : 0;
      expect(mod.withAlpha(mod.PALETTE.amberPrimary, bad as number)).toBe(
        mod.withAlpha(mod.PALETTE.amberPrimary, expectedClampedAlpha),
      );
      expect(mod.withAlpha(bad as string, bad as number)).toBe(
        expectedClampedAlpha === 0 ? fallbackRgba0 : mod.withAlpha(mod.PALETTE.inkDeep, expectedClampedAlpha),
      );
      expect(() => mod.relativeLuminance(bad as string)).not.toThrow();
      expect(() => mod.contrastRatio(bad as string, mod.PALETTE.bgAbyss)).not.toThrow();
    }
  });

  it('accommodates all built-in render module static registrations with zero dynamic evictions and zero Tier-2 churn', async () => {
    vi.resetModules();
    const paletteMod = await import('../src/render/palette');
    const floorThemesMod = await import('../src/render/floorThemes');
    const tilesMod = await import('../src/render/tiles');
    await import('../src/render/battleStageAtmosphere');
    const vfxElementsMod = await import('../src/render/vfxElements');
    await import('../src/render/creatures');

    // Every Floor 2-5 theme hex, tile pigment, VFX ivory glow, and built-in PALETTE hex
    // must fit comfortably within MAX_DYNAMIC_ALPHA_TABLES (256) with 0 Tier-2 Map.set churn.
    const hexesToVerify = new Set<string>([
      ...Object.values(paletteMod.PALETTE),
      vfxElementsMod.WARM_IVORY_GLOW,
      tilesMod.BELL_NODAL_AMETHYST_POOL,
      tilesMod.BELL_NODAL_CHIME_FILIGREE,
      tilesMod.SEAL_COURT_CADENCE_WELL,
      tilesMod.SEAL_COURT_CADENCE_FILLET,
    ]);
    for (const floor of [2, 3, 4, 5] as const) {
      for (const hex of Object.values(floorThemesMod.FLOOR_THEMES[floor].palette)) {
        if (/^#[0-9A-Fa-f]{6}$/.test(hex)) {
          hexesToVerify.add(hex);
        }
      }
    }

    const setSpy = vi.spyOn(Map.prototype, 'set');
    const deleteSpy = vi.spyOn(Map.prototype, 'delete');
    for (const hex of hexesToVerify) {
      expect(paletteMod.withAlpha(hex, 0.641).startsWith('rgba(')).toBe(true);
    }
    expect(setSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
  });
});
