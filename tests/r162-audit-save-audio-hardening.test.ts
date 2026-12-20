import { describe, expect, it } from 'vitest';
import { AUDIO_GAIN_DEFAULTS, NightcodexAudio, type AudioEngineOptions } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BROWSER_PREVIEW_RUN_MODE_FLAGS,
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
  type BrowserRunModeFlags,
} from '../src/save/browserModes';
import {
  createDefaultMetaProgress,
  mergeCodexMonotonic,
  settleRunToMeta,
} from '../src/save/progression';
import type { CodexEntry, CodexSnapshot, RunState } from '../src/sim/index';

function makeRevokedProxy<T extends object = Record<string, unknown>>(target: T = {} as T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeThrowingGetterObject(
  propNames: readonly string[],
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...base };
  for (const prop of propNames) {
    Object.defineProperty(obj, prop, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error(`hostile getter exploded on "${prop}"`);
      },
    });
  }
  return obj;
}

function makeCodex(
  entries: Record<string, CodexEntry>,
  totalSpeciesCount: number = CONTENT_PACK.species.length,
): CodexSnapshot {
  const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;
  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

const EXPECTED_ALL_11_PATCH = {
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
} as const;

describe('[R162-2b][P1] src/save/browserModes.ts — deeply frozen exported mode flag singletons', () => {
  it('recursively freezes DEFAULT_BROWSER_RUN_MODE_FLAGS and BROWSER_PREVIEW_RUN_MODE_FLAGS including explicitOverrides', () => {
    expect(Object.isFrozen(DEFAULT_BROWSER_RUN_MODE_FLAGS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_BROWSER_RUN_MODE_FLAGS.explicitOverrides)).toBe(true);
    expect(Object.isFrozen(BROWSER_PREVIEW_RUN_MODE_FLAGS)).toBe(true);
    expect(Object.isFrozen(BROWSER_PREVIEW_RUN_MODE_FLAGS.explicitOverrides)).toBe(true);
  });

  it('rejects runtime mutation of DEFAULT_BROWSER_RUN_MODE_FLAGS and keeps buildBrowserRunModeLoadoutPatch() deterministic', () => {
    expect(() => {
      (DEFAULT_BROWSER_RUN_MODE_FLAGS as { trapMode: boolean }).trapMode = false;
    }).toThrow(TypeError);
    expect(() => {
      (DEFAULT_BROWSER_RUN_MODE_FLAGS as { legacy: boolean }).legacy = true;
    }).toThrow(TypeError);
    expect(() => {
      (
        DEFAULT_BROWSER_RUN_MODE_FLAGS.explicitOverrides as { trapMode?: boolean }
      ).trapMode = false;
    }).toThrow(TypeError);

    expect(DEFAULT_BROWSER_RUN_MODE_FLAGS.trapMode).toBe(true);
    expect(DEFAULT_BROWSER_RUN_MODE_FLAGS.legacy).toBe(false);
    expect(DEFAULT_BROWSER_RUN_MODE_FLAGS.explicitOverrides).toEqual({});
    expect(buildBrowserRunModeLoadoutPatch()).toEqual(EXPECTED_ALL_11_PATCH);
    expect(buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS)).toEqual(
      EXPECTED_ALL_11_PATCH,
    );
  });

  it('rejects runtime mutation of BROWSER_PREVIEW_RUN_MODE_FLAGS and keeps preview loadout patch empty', () => {
    expect(() => {
      (BROWSER_PREVIEW_RUN_MODE_FLAGS as { trapMode: boolean }).trapMode = true;
    }).toThrow(TypeError);
    expect(() => {
      (
        BROWSER_PREVIEW_RUN_MODE_FLAGS.explicitOverrides as { vaultMode?: boolean }
      ).vaultMode = true;
    }).toThrow(TypeError);

    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.legacy).toBe(true);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.trapMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.explicitOverrides).toEqual({});
    expect(buildBrowserRunModeLoadoutPatch(BROWSER_PREVIEW_RUN_MODE_FLAGS)).toEqual({});

    // Positive control: query resolution & override precedence remain unchanged
    const resolved = resolveBrowserRunModeFlags('?trap=0&vault=false');
    expect(resolved.trapMode).toBe(false);
    expect(resolved.vaultMode).toBe(false);
    expect(resolved.shrineChoiceMode).toBe(true);
    const patch = buildBrowserRunModeLoadoutPatch(resolved, {
      ...EXPECTED_ALL_11_PATCH,
    } as unknown as Parameters<typeof buildBrowserRunModeLoadoutPatch>[1]);
    expect(patch.trapMode).toBeUndefined();
    expect(patch.vaultMode).toBeUndefined();
    expect(patch.shrineChoiceMode).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(null)).toEqual(EXPECTED_ALL_11_PATCH);
    expect(
      buildBrowserRunModeLoadoutPatch(makeRevokedProxy() as unknown as BrowserRunModeFlags),
    ).toEqual({});
  });
});

describe('[R162-7][P1] src/save/progression.ts — mergeCodexMonotonic authoritativeTotal & hostile input hardening', () => {
  const prevCodex = makeCodex(
    {
      echo_eave: {
        speciesId: 'echo_eave',
        seenCount: 3,
        pactedCount: 1,
        discoveredAffixes: ['calm_jade'],
      },
    },
    84,
  );
  const incomingCodex = makeCodex(
    {
      corrode_moss: {
        speciesId: 'corrode_moss',
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: ['keen_edge'],
      },
    },
    84,
  );

  const hostileTotals: readonly { readonly label: string; readonly value: unknown }[] = [
    { label: 'revoked Proxy', value: makeRevokedProxy() },
    { label: 'Symbol', value: Symbol('total') },
    { label: 'BigInt', value: BigInt(84) },
    {
      label: 'throwing valueOf',
      value: {
        valueOf() {
          throw new Error('valueOf boom');
        },
      },
    },
    {
      label: 'throwing Symbol.toPrimitive',
      value: {
        [Symbol.toPrimitive]() {
          throw new Error('toPrimitive boom');
        },
      },
    },
    { label: 'NaN', value: Number.NaN },
    { label: '+Infinity', value: Number.POSITIVE_INFINITY },
    { label: '-Infinity', value: Number.NEGATIVE_INFINITY },
    { label: 'negative integer (-5)', value: -5 },
    { label: 'negative zero (-0)', value: -0 },
    { label: 'non-integer float (1.5)', value: 1.5 },
    { label: 'numeric string ("84")', value: '84' },
    { label: 'unsafe integer (MAX_SAFE_INTEGER + 2)', value: Number.MAX_SAFE_INTEGER + 2 },
    { label: 'out-of-range integer (> 1e9)', value: 1_000_000_001 },
    { label: 'boolean true', value: true },
    { label: 'plain object', value: {} },
  ];

  it('ignores hostile authoritativeTotal without throwing or corrupting totalSpeciesCount/globalBonusBp when prev is undefined', () => {
    const expectedBonus = Math.floor((1 * 1000) / 84);
    for (const { label, value } of hostileTotals) {
      let merged: CodexSnapshot | undefined;
      expect(() => {
        merged = mergeCodexMonotonic(undefined, incomingCodex, value as unknown as number);
      }, `branch 1 failed on ${label}`).not.toThrow();

      expect(merged, `branch 1 undefined result on ${label}`).toBeDefined();
      expect(merged!.pactedSpeciesCount, `branch 1 pacted on ${label}`).toBe(1);
      expect(merged!.totalSpeciesCount, `branch 1 total on ${label}`).toBe(84);
      expect(Object.is(merged!.totalSpeciesCount, -0), `branch 1 -0 on ${label}`).toBe(false);
      expect(Number.isSafeInteger(merged!.totalSpeciesCount), `branch 1 safe int on ${label}`).toBe(
        true,
      );
      expect(merged!.globalBonusBp, `branch 1 bonus on ${label}`).toBe(expectedBonus);
    }
  });

  it('ignores hostile authoritativeTotal without throwing or corrupting totalSpeciesCount/globalBonusBp when prev is defined', () => {
    const expectedBonus = Math.floor((2 * 1000) / 84);
    for (const { label, value } of hostileTotals) {
      let merged: CodexSnapshot | undefined;
      expect(() => {
        merged = mergeCodexMonotonic(prevCodex, incomingCodex, value as unknown as number);
      }, `branch 2 failed on ${label}`).not.toThrow();

      expect(merged, `branch 2 undefined result on ${label}`).toBeDefined();
      expect(merged!.pactedSpeciesCount, `branch 2 pacted on ${label}`).toBe(2);
      expect(merged!.totalSpeciesCount, `branch 2 total on ${label}`).toBe(84);
      expect(Object.is(merged!.totalSpeciesCount, -0), `branch 2 -0 on ${label}`).toBe(false);
      expect(Number.isSafeInteger(merged!.totalSpeciesCount), `branch 2 safe int on ${label}`).toBe(
        true,
      );
      expect(merged!.globalBonusBp, `branch 2 bonus on ${label}`).toBe(expectedBonus);
    }
  });

  it('falls back safely to prev.totalSpeciesCount or pactedSpeciesCount when incoming.totalSpeciesCount is also corrupted', () => {
    const dirtyIncoming = {
      ...incomingCodex,
      totalSpeciesCount: Number.NaN,
    } as unknown as CodexSnapshot;

    const fromPrev = mergeCodexMonotonic(
      prevCodex,
      dirtyIncoming,
      Number.POSITIVE_INFINITY as unknown as number,
    );
    expect(fromPrev.pactedSpeciesCount).toBe(2);
    expect(fromPrev.totalSpeciesCount).toBe(84);
    expect(fromPrev.globalBonusBp).toBe(Math.floor((2 * 1000) / 84));

    const fromUndef = mergeCodexMonotonic(undefined, dirtyIncoming, -5);
    expect(fromUndef.pactedSpeciesCount).toBe(1);
    expect(fromUndef.totalSpeciesCount).toBe(1);
    expect(fromUndef.globalBonusBp).toBe(1000);
  });

  it('preserves exact valid authoritativeTotal behavior (positive ints, 0, null, undefined)', () => {
    const with120 = mergeCodexMonotonic(prevCodex, incomingCodex, 120);
    expect(with120.pactedSpeciesCount).toBe(2);
    expect(with120.totalSpeciesCount).toBe(120);
    expect(with120.globalBonusBp).toBe(Math.floor((2 * 1000) / 120));

    const withZeroBranch1 = mergeCodexMonotonic(undefined, incomingCodex, 0);
    expect(withZeroBranch1.pactedSpeciesCount).toBe(1);
    expect(withZeroBranch1.totalSpeciesCount).toBe(1);
    expect(withZeroBranch1.globalBonusBp).toBe(1000);

    const withZeroBranch2 = mergeCodexMonotonic(prevCodex, incomingCodex, 0);
    expect(withZeroBranch2.pactedSpeciesCount).toBe(2);
    expect(withZeroBranch2.totalSpeciesCount).toBe(2);
    expect(withZeroBranch2.globalBonusBp).toBe(1000);

    const withNull = mergeCodexMonotonic(prevCodex, incomingCodex, null);
    expect(withNull.totalSpeciesCount).toBe(84);

    const withUndef = mergeCodexMonotonic(prevCodex, incomingCodex, undefined);
    expect(withUndef.totalSpeciesCount).toBe(84);
  });

  it('hardens mergeCodexMonotonic and settleRunToMeta against Symbols, revoked Proxies, sparse arrays, and throwing getters', () => {
    const sparseAffixes = new Array<string>(10_000_000);
    sparseAffixes[0] = 'calm_jade';
    const hostileEntry = makeThrowingGetterObject(['pactedCount', 'seenCount', 'discoveredAffixes']);
    const hostileCodex = {
      entries: {
        echo_eave: hostileEntry,
        corrode_moss: {
          speciesId: 'corrode_moss',
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: sparseAffixes,
        },
      },
      totalSpeciesCount: 84,
      pactedSpeciesCount: 1,
      globalBonusBp: 11,
    } as unknown as CodexSnapshot;

    const mergedSymbolArgs = mergeCodexMonotonic(
      Symbol('prev') as unknown as CodexSnapshot,
      Symbol('incoming') as unknown as CodexSnapshot,
      Symbol('total') as unknown as number,
      Symbol('filter') as unknown as { readonly knownSpeciesIds?: ReadonlySet<string> },
    );
    expect(mergedSymbolArgs).toEqual({
      entries: {},
      pactedSpeciesCount: 0,
      totalSpeciesCount: 0,
      globalBonusBp: 0,
    });

    const mergedHostileEntries = mergeCodexMonotonic(
      makeRevokedProxy() as unknown as CodexSnapshot,
      hostileCodex,
      makeRevokedProxy() as unknown as number,
    );
    expect(mergedHostileEntries.pactedSpeciesCount).toBe(1);
    expect(mergedHostileEntries.totalSpeciesCount).toBe(84);
    expect(mergedHostileEntries.entries['corrode_moss']?.discoveredAffixes).toEqual([]);

    // settleRunToMeta with hostile newlyPactedSpeciesIds (revoked Proxy / Symbol / 10M sparse array / throwing element getter)
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const throwingArray: unknown[] = ['echo_eave'];
    Object.defineProperty(throwingArray, 1, {
      enumerable: true,
      get() {
        throw new Error('index getter boom');
      },
    });
    const sparseNewlyPacted = new Array<string>(10_000_000);
    sparseNewlyPacted[0] = 'echo_eave';

    for (const badNewlyPacted of [
      makeRevokedProxy(),
      Symbol('newlyPacted'),
      sparseNewlyPacted,
      throwingArray,
    ]) {
      const terminalRun = {
        phase: 'victory',
        floor: 5,
        maxFloors: 5,
        seed: 20260309,
        tick: 120,
        difficultyId: 'standard',
        codex: incomingCodex,
        relics: [],
        party: [],
        stats: {
          maxFloorReached: 5,
          battlesWon: 12,
          stepsTaken: 120,
          newlyPactedSpeciesIds: badNewlyPacted,
        },
      } as unknown as RunState;

      let settled: ReturnType<typeof settleRunToMeta> | undefined;
      expect(() => {
        settled = settleRunToMeta(baseMeta, terminalRun, CONTENT_PACK);
      }).not.toThrow();
      expect(settled?.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
      expect(Number.isSafeInteger(settled?.codex.globalBonusBp)).toBe(true);
    }
  });
});

describe('[R162-8-audio][P2] src/audio/synth.ts — NightcodexAudio constructor hostile options hardening', () => {
  it('constructs safely with revoked Proxy, Symbol, primitive, and Array options without crashing or leaking', () => {
    const hostileOptions: readonly unknown[] = [
      makeRevokedProxy(),
      Symbol('audioOpts'),
      42,
      'muted',
      true,
      null,
      undefined,
      [],
      [{ masterVolume: 0.1 }],
    ];

    for (const opts of hostileOptions) {
      let audio: NightcodexAudio | undefined;
      expect(() => {
        audio = new NightcodexAudio(opts as unknown as AudioEngineOptions);
      }).not.toThrow();

      expect(audio).toBeDefined();
      expect(audio!.getMasterVolume()).toBe(AUDIO_GAIN_DEFAULTS.master);
      expect(audio!.getSfxVolume()).toBe(1);
      expect(audio!.getAmbienceVolume()).toBe(1);
      expect(audio!.isMuted()).toBe(false);
      expect(audio!.isReducedStimulus()).toBe(false);
      expect(audio!.isUnlocked()).toBe(false);

      expect(() => audio!.prewarm()).not.toThrow();
      expect(() => audio!.unlock()).not.toThrow();
      expect(() => audio!.dispose()).not.toThrow();
    }
  });

  it('degrades throwing getters on any or all AudioEngineOptions properties safely to defaults while preserving valid sibling fields', () => {
    const optionKeys = [
      'createContext',
      'masterVolume',
      'sfxVolume',
      'ambienceVolume',
      'muted',
      'reducedStimulus',
    ] as const;

    // All getters throwing simultaneously
    const allThrowing = makeThrowingGetterObject(optionKeys);
    let allAudio: NightcodexAudio | undefined;
    expect(() => {
      allAudio = new NightcodexAudio(allThrowing as unknown as AudioEngineOptions);
    }).not.toThrow();
    expect(allAudio!.getMasterVolume()).toBe(AUDIO_GAIN_DEFAULTS.master);
    expect(allAudio!.getSfxVolume()).toBe(1);
    expect(allAudio!.getAmbienceVolume()).toBe(1);
    expect(allAudio!.isMuted()).toBe(false);
    expect(allAudio!.isReducedStimulus()).toBe(false);
    allAudio!.dispose();

    // Individual throwing getter preserves all valid sibling fields
    for (const badKey of optionKeys) {
      const partial = makeThrowingGetterObject([badKey], {
        createContext: () => null,
        masterVolume: 0.4,
        sfxVolume: 0.6,
        ambienceVolume: 0.25,
        muted: true,
        reducedStimulus: true,
      });
      let audio: NightcodexAudio | undefined;
      expect(() => {
        audio = new NightcodexAudio(partial as unknown as AudioEngineOptions);
      }, `constructor threw when getter "${badKey}" threw`).not.toThrow();

      expect(audio!.getMasterVolume()).toBe(
        badKey === 'masterVolume' ? AUDIO_GAIN_DEFAULTS.master : 0.4,
      );
      expect(audio!.getSfxVolume()).toBe(badKey === 'sfxVolume' ? 1 : 0.6);
      expect(audio!.getAmbienceVolume()).toBe(badKey === 'ambienceVolume' ? 1 : 0.25);
      expect(audio!.isMuted()).toBe(badKey === 'muted' ? false : true);
      expect(audio!.isReducedStimulus()).toBe(badKey === 'reducedStimulus' ? false : true);
      audio!.dispose();
    }
  });

  it('rejects Symbol/revoked-Proxy/non-finite/wrong-type option values, single-reads each option, and preserves valid construction', () => {
    const hostileValues = {
      createContext: Symbol('createContext'),
      masterVolume: Symbol('masterVolume'),
      sfxVolume: Number.NaN,
      ambienceVolume: Number.POSITIVE_INFINITY,
      muted: Symbol('muted'),
      reducedStimulus: makeRevokedProxy(),
    };
    let hostileAudio: NightcodexAudio | undefined;
    expect(() => {
      hostileAudio = new NightcodexAudio(hostileValues as unknown as AudioEngineOptions);
    }).not.toThrow();
    expect(hostileAudio!.getMasterVolume()).toBe(AUDIO_GAIN_DEFAULTS.master);
    expect(hostileAudio!.getSfxVolume()).toBe(1);
    expect(hostileAudio!.getAmbienceVolume()).toBe(1);
    expect(hostileAudio!.isMuted()).toBe(false);
    expect(hostileAudio!.isReducedStimulus()).toBe(false);
    expect(hostileAudio!.prewarm()).toBe(false);
    hostileAudio!.dispose();

    // Single-read TOCTOU: each option getter is read at most once during construction
    const readCounts: Record<string, number> = {};
    const singleReadOpts: Record<string, unknown> = {};
    const expectedValues: Record<string, unknown> = {
      createContext: () => null,
      masterVolume: 0.35,
      sfxVolume: 0.75,
      ambienceVolume: 0.2,
      muted: true,
      reducedStimulus: true,
    };
    for (const [key, val] of Object.entries(expectedValues)) {
      readCounts[key] = 0;
      Object.defineProperty(singleReadOpts, key, {
        enumerable: true,
        get() {
          readCounts[key] = (readCounts[key] ?? 0) + 1;
          if (readCounts[key]! > 1) {
            throw new Error(`TOCTOU double read on option "${key}"`);
          }
          return val;
        },
      });
    }
    const singleReadAudio = new NightcodexAudio(singleReadOpts as unknown as AudioEngineOptions);
    expect(readCounts).toEqual({
      createContext: 1,
      masterVolume: 1,
      sfxVolume: 1,
      ambienceVolume: 1,
      muted: 1,
      reducedStimulus: 1,
    });
    expect(singleReadAudio.getMasterVolume()).toBe(0.35);
    expect(singleReadAudio.getSfxVolume()).toBe(0.75);
    expect(singleReadAudio.getAmbienceVolume()).toBe(0.2);
    expect(singleReadAudio.isMuted()).toBe(true);
    expect(singleReadAudio.isReducedStimulus()).toBe(true);
    singleReadAudio.dispose();

    // Positive control: null-prototype object and volume clamping (-0 -> +0, <0 -> 0, >1 -> 1)
    const nullProtoOpts = Object.create(null) as Record<string, unknown>;
    nullProtoOpts['masterVolume'] = -0;
    nullProtoOpts['sfxVolume'] = 2.5;
    nullProtoOpts['ambienceVolume'] = -0.25;
    nullProtoOpts['muted'] = false;
    nullProtoOpts['reducedStimulus'] = false;
    const clampedAudio = new NightcodexAudio(nullProtoOpts as unknown as AudioEngineOptions);
    expect(Object.is(clampedAudio.getMasterVolume(), 0)).toBe(true);
    expect(clampedAudio.getSfxVolume()).toBe(1);
    expect(clampedAudio.getAmbienceVolume()).toBe(0);
    clampedAudio.dispose();
  });
});
