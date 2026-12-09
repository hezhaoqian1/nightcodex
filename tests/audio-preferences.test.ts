import { describe, expect, it } from 'vitest';
import {
  AUDIO_PREFERENCES_SCHEMA_VERSION,
  AUDIO_PREFERENCES_STORAGE_KEY,
  DEFAULT_AUDIO_PREFERENCES,
  loadStoredAudioPreferences,
  normalizeAudioPreferences,
  resolveInitialAudioPreferences,
  saveStoredAudioPreferences,
  type AudioPreferences,
  type AudioPreferencesStorageLike,
} from '../src/audio/preferences';
import { AUDIO_GAIN_DEFAULTS } from '../src/audio/synth';

function createMemoryStorage(initial?: Record<string, string>): {
  readonly storage: AudioPreferencesStorageLike;
  readonly map: Map<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  const storage: AudioPreferencesStorageLike = {
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
  return { storage, map };
}

function withTempWindow<T>(windowValue: unknown, fn: () => T): T {
  const hadOwnWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevDescriptor = hadOwnWindow
    ? Object.getOwnPropertyDescriptor(globalThis, 'window')
    : undefined;

  Object.defineProperty(globalThis, 'window', {
    value: windowValue,
    configurable: true,
    writable: true,
    enumerable: true,
  });

  try {
    return fn();
  } finally {
    if (hadOwnWindow && prevDescriptor !== undefined) {
      Object.defineProperty(globalThis, 'window', prevDescriptor);
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
}

describe('audio preferences persistence (src/audio/preferences.ts)', () => {
  describe('constants and defaults', () => {
    it('exports expected storage key, schema version, and frozen defaults matching AUDIO_GAIN_DEFAULTS', () => {
      expect(AUDIO_PREFERENCES_STORAGE_KEY).toBe('nightcodex.audio.prefs.v1');
      expect(AUDIO_PREFERENCES_SCHEMA_VERSION).toBe(1);
      expect(DEFAULT_AUDIO_PREFERENCES).toEqual({
        muted: false,
        masterVolume: AUDIO_GAIN_DEFAULTS.master,
        sfxVolume: 1,
        ambienceVolume: 1,
      });
      expect(DEFAULT_AUDIO_PREFERENCES.masterVolume).toBe(0.55);
      expect(Object.isFrozen(DEFAULT_AUDIO_PREFERENCES)).toBe(true);
    });
  });

  describe('normalizeAudioPreferences', () => {
    it('returns a fresh frozen default object for undefined, null, or empty inputs', () => {
      const fromUndefined = normalizeAudioPreferences();
      const fromNull = normalizeAudioPreferences(null);
      const fromEmpty = normalizeAudioPreferences({});

      expect(fromUndefined).toEqual(DEFAULT_AUDIO_PREFERENCES);
      expect(fromNull).toEqual(DEFAULT_AUDIO_PREFERENCES);
      expect(fromEmpty).toEqual(DEFAULT_AUDIO_PREFERENCES);

      expect(fromUndefined).not.toBe(DEFAULT_AUDIO_PREFERENCES);
      expect(fromNull).not.toBe(DEFAULT_AUDIO_PREFERENCES);
      expect(fromUndefined).not.toBe(fromNull);
      expect(Object.isFrozen(fromUndefined)).toBe(true);
      expect(Object.isFrozen(fromNull)).toBe(true);
      expect(Object.isFrozen(fromEmpty)).toBe(true);
    });

    it('clamps out-of-range volumes to [0, 1], normalizes -0 to +0, and preserves arbitrary finite floats', () => {
      const clamped = normalizeAudioPreferences({
        muted: true,
        masterVolume: -0.5,
        sfxVolume: 2.5,
        ambienceVolume: -0,
      });

      expect(clamped).toEqual({
        muted: true,
        masterVolume: 0,
        sfxVolume: 1,
        ambienceVolume: 0,
      });
      expect(Object.is(clamped.masterVolume, 0)).toBe(true);
      expect(Object.is(clamped.ambienceVolume, 0)).toBe(true);

      const negZeroAll = normalizeAudioPreferences({
        masterVolume: -0,
        sfxVolume: -0,
        ambienceVolume: -0,
      });
      expect(Object.is(negZeroAll.masterVolume, 0)).toBe(true);
      expect(Object.is(negZeroAll.sfxVolume, 0)).toBe(true);
      expect(Object.is(negZeroAll.ambienceVolume, 0)).toBe(true);

      const precise = normalizeAudioPreferences({
        muted: false,
        masterVolume: 0.55,
        sfxVolume: 0.333,
        ambienceVolume: 0.123456,
      });
      expect(precise).toEqual({
        muted: false,
        masterVolume: 0.55,
        sfxVolume: 0.333,
        ambienceVolume: 0.123456,
      });
    });

    it('ignores NaN, Infinity, -Infinity, and runtime wrong types, falling back per field', () => {
      const nonFinite = normalizeAudioPreferences({
        masterVolume: Number.NaN,
        sfxVolume: Number.POSITIVE_INFINITY,
        ambienceVolume: Number.NEGATIVE_INFINITY,
      });
      expect(nonFinite).toEqual(DEFAULT_AUDIO_PREFERENCES);

      const wrongTypes = normalizeAudioPreferences({
        muted: 'true',
        masterVolume: '0.5',
        sfxVolume: null,
        ambienceVolume: true,
      } as unknown as Partial<AudioPreferences>);
      expect(wrongTypes).toEqual(DEFAULT_AUDIO_PREFERENCES);

      expect(normalizeAudioPreferences([] as unknown as Partial<AudioPreferences>)).toEqual(
        DEFAULT_AUDIO_PREFERENCES,
      );
      expect(normalizeAudioPreferences(42 as unknown as Partial<AudioPreferences>)).toEqual(
        DEFAULT_AUDIO_PREFERENCES,
      );
    });

    it('ignores inherited prototype properties and handles null-prototype objects safely', () => {
      const inherited = Object.create({
        muted: true,
        masterVolume: 0.1,
        sfxVolume: 0.2,
        ambienceVolume: 0.3,
      }) as Partial<AudioPreferences>;
      expect(normalizeAudioPreferences(inherited)).toEqual(DEFAULT_AUDIO_PREFERENCES);

      const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, {
        muted: true,
        masterVolume: 0.25,
      }) as Partial<AudioPreferences>;
      expect(normalizeAudioPreferences(nullProto)).toEqual({
        muted: true,
        masterVolume: 0.25,
        sfxVolume: 1,
        ambienceVolume: 1,
      });
    });
  });

  describe('round-trip save and load with injected StorageLike', () => {
    it('saves schema-versioned JSON and round-trips muted, zero, and fractional volumes', () => {
      const { storage, map } = createMemoryStorage();

      expect(loadStoredAudioPreferences(storage)).toBeNull();
      expect(resolveInitialAudioPreferences(storage)).toEqual(DEFAULT_AUDIO_PREFERENCES);

      const savedMuted = saveStoredAudioPreferences(
        {
          muted: true,
          masterVolume: 0,
          sfxVolume: 0.333,
          ambienceVolume: 0.75,
        },
        storage,
      );
      expect(savedMuted).toBe(true);

      const raw = map.get(AUDIO_PREFERENCES_STORAGE_KEY);
      expect(typeof raw).toBe('string');
      expect(JSON.parse(raw as string)).toEqual({
        version: AUDIO_PREFERENCES_SCHEMA_VERSION,
        muted: true,
        masterVolume: 0,
        sfxVolume: 0.333,
        ambienceVolume: 0.75,
      });

      const loaded = loadStoredAudioPreferences(storage);
      expect(loaded).toEqual({
        muted: true,
        masterVolume: 0,
        sfxVolume: 0.333,
        ambienceVolume: 0.75,
      });
      expect(Object.isFrozen(loaded)).toBe(true);
      expect(resolveInitialAudioPreferences(storage)).toEqual(loaded);
    });

    it('normalizes out-of-range, -0, and NaN values prior to serializing', () => {
      const { storage, map } = createMemoryStorage();

      const ok = saveStoredAudioPreferences(
        {
          muted: false,
          masterVolume: 1.8,
          sfxVolume: -0,
          ambienceVolume: Number.NaN,
        },
        storage,
      );
      expect(ok).toBe(true);

      expect(JSON.parse(map.get(AUDIO_PREFERENCES_STORAGE_KEY) as string)).toEqual({
        version: 1,
        muted: false,
        masterVolume: 1,
        sfxVolume: 0,
        ambienceVolume: 1,
      });

      const loaded = loadStoredAudioPreferences(storage);
      expect(loaded).toEqual({
        muted: false,
        masterVolume: 1,
        sfxVolume: 0,
        ambienceVolume: 1,
      });
      expect(Object.is(loaded?.sfxVolume, 0)).toBe(true);
    });

    it('merges partial saveStoredAudioPreferences updates over existing stored values without clobbering omitted fields', () => {
      const { storage } = createMemoryStorage();

      expect(
        saveStoredAudioPreferences(
          {
            muted: false,
            masterVolume: 0.25,
            sfxVolume: 0.4,
            ambienceVolume: 0.6,
          },
          storage,
        ),
      ).toBe(true);

      // Toggling mute alone MUST preserve all previously saved volume sliders.
      expect(saveStoredAudioPreferences({ muted: true }, storage)).toBe(true);
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: true,
        masterVolume: 0.25,
        sfxVolume: 0.4,
        ambienceVolume: 0.6,
      });

      // Updating a single bus volume MUST preserve muted and the other two sliders.
      expect(saveStoredAudioPreferences({ sfxVolume: 0.85 }, storage)).toBe(true);
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: true,
        masterVolume: 0.25,
        sfxVolume: 0.85,
        ambienceVolume: 0.6,
      });

      // Write-only storage where getItem throws SecurityError still saves cleanly with default fallbacks.
      let writtenRaw: string | null = null;
      const writeOnlyStorage: AudioPreferencesStorageLike = {
        getItem(): string | null {
          throw new Error('SecurityError: read blocked');
        },
        setItem(_key: string, value: string): void {
          writtenRaw = value;
        },
      };
      expect(saveStoredAudioPreferences({ muted: true }, writeOnlyStorage)).toBe(true);
      expect(JSON.parse(writtenRaw as unknown as string)).toEqual({
        version: AUDIO_PREFERENCES_SCHEMA_VERSION,
        muted: true,
        masterVolume: DEFAULT_AUDIO_PREFERENCES.masterVolume,
        sfxVolume: DEFAULT_AUDIO_PREFERENCES.sfxVolume,
        ambienceVolume: DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
      });

      // Omitting storage accesses window.localStorage getter exactly once per save, and ignores prototype fields.
      const { storage: winStorage } = createMemoryStorage();
      saveStoredAudioPreferences(
        { muted: false, masterVolume: 0.3, sfxVolume: 0.5, ambienceVolume: 0.7 },
        winStorage,
      );
      let getterCalls = 0;
      const countedWindow = {
        get localStorage(): AudioPreferencesStorageLike {
          getterCalls += 1;
          return winStorage;
        },
      };
      withTempWindow(countedWindow, () => {
        const inheritedPartial = Object.assign(
          Object.create({ masterVolume: 0.99, sfxVolume: 0.11 }),
          { muted: true },
        ) as Partial<AudioPreferences>;
        expect(saveStoredAudioPreferences(inheritedPartial)).toBe(true);
      });
      expect(getterCalls).toBe(1);
      expect(loadStoredAudioPreferences(winStorage)).toEqual({
        muted: true,
        masterVolume: 0.3,
        sfxVolume: 0.5,
        ambienceVolume: 0.7,
      });
    });

    it('uses window.localStorage when storage argument is omitted and preserves prototype Storage `this` binding', () => {
      class PrototypeStorage implements AudioPreferencesStorageLike {
        private readonly entries = new Map<string, string>();

        public getItem(key: string): string | null {
          if (!(this instanceof PrototypeStorage)) {
            throw new TypeError('Illegal invocation');
          }
          return this.entries.get(key) ?? null;
        }

        public setItem(key: string, value: string): void {
          if (!(this instanceof PrototypeStorage)) {
            throw new TypeError('Illegal invocation');
          }
          this.entries.set(key, value);
        }
      }

      const protoStorage = new PrototypeStorage();

      withTempWindow({ localStorage: protoStorage }, () => {
        expect(loadStoredAudioPreferences()).toBeNull();
        expect(saveStoredAudioPreferences({ muted: true, masterVolume: 0.42 })).toBe(true);
        expect(protoStorage.getItem(AUDIO_PREFERENCES_STORAGE_KEY)).not.toBeNull();
        expect(loadStoredAudioPreferences()).toEqual({
          muted: true,
          masterVolume: 0.42,
          sfxVolume: 1,
          ambienceVolume: 1,
        });
        expect(resolveInitialAudioPreferences()).toEqual({
          muted: true,
          masterVolume: 0.42,
          sfxVolume: 1,
          ambienceVolume: 1,
        });
      });
    });
  });

  describe('corrupt and hostile storage resilience', () => {
    it('returns null without throwing for invalid JSON, empty strings, arrays, primitives, wrong/missing version, or all-invalid fields', () => {
      const invalidPayloads: readonly string[] = [
        '',
        '   ',
        '{invalid json',
        'null',
        '[]',
        '[1,2,3]',
        '123',
        '"hello"',
        'true',
        'false',
        '{}',
        '{"muted":true,"masterVolume":0.5}',
        '{"version":2,"muted":true,"masterVolume":0.5,"sfxVolume":1,"ambienceVolume":1}',
        '{"version":0,"muted":true,"masterVolume":0.5}',
        '{"version":"1","muted":true,"masterVolume":0.5}',
        '{"version":null,"muted":true}',
        '{"version":true,"muted":true}',
        '{"version":1}',
        '{"version":1,"muted":"yes","masterVolume":"bad","sfxVolume":null,"ambienceVolume":{}}',
        '{"version":1,"masterVolume":1e309}',
        '{"version":1,"masterVolume":-1e309}',
      ];

      for (const payload of invalidPayloads) {
        const { storage } = createMemoryStorage({
          [AUDIO_PREFERENCES_STORAGE_KEY]: payload,
        });
        expect(() => loadStoredAudioPreferences(storage)).not.toThrow();
        expect(loadStoredAudioPreferences(storage)).toBeNull();
        expect(resolveInitialAudioPreferences(storage)).toEqual(DEFAULT_AUDIO_PREFERENCES);
      }
    });

    it('recovers valid fields on partial corruption in schema version 1 and clamps/normalizes them', () => {
      const partial1 = createMemoryStorage({
        [AUDIO_PREFERENCES_STORAGE_KEY]: JSON.stringify({
          version: 1,
          muted: true,
          masterVolume: 'bad',
        }),
      });
      expect(loadStoredAudioPreferences(partial1.storage)).toEqual({
        muted: true,
        masterVolume: 0.55,
        sfxVolume: 1,
        ambienceVolume: 1,
      });

      const partial2 = createMemoryStorage({
        [AUDIO_PREFERENCES_STORAGE_KEY]:
          '{"version":1,"muted":"bad","masterVolume":-0,"sfxVolume":3.2,"ambienceVolume":1e309,"extraField":"ignored"}',
      });
      const loaded2 = loadStoredAudioPreferences(partial2.storage);
      expect(loaded2).toEqual({
        muted: false,
        masterVolume: 0,
        sfxVolume: 1,
        ambienceVolume: 1,
      });
      expect(Object.is(loaded2?.masterVolume, 0)).toBe(true);
      expect(Object.keys(loaded2 as AudioPreferences).sort()).toEqual([
        'ambienceVolume',
        'masterVolume',
        'muted',
        'sfxVolume',
      ]);

      const mutedFalseOnly = createMemoryStorage({
        [AUDIO_PREFERENCES_STORAGE_KEY]: '{"version":1,"muted":false}',
      });
      expect(loadStoredAudioPreferences(mutedFalseOnly.storage)).toEqual({
        muted: false,
        masterVolume: 0.55,
        sfxVolume: 1,
        ambienceVolume: 1,
      });
    });

    it('defends against prototype pollution and ignores inherited properties', () => {
      const protoOnly = createMemoryStorage({
        [AUDIO_PREFERENCES_STORAGE_KEY]: '{"version":1,"__proto__":{"muted":true,"masterVolume":0.1}}',
      });
      expect(loadStoredAudioPreferences(protoOnly.storage)).toBeNull();
      expect(({} as { muted?: unknown }).muted).toBeUndefined();

      const protoWithValidField = createMemoryStorage({
        [AUDIO_PREFERENCES_STORAGE_KEY]:
          '{"version":1,"sfxVolume":0.4,"__proto__":{"muted":true,"masterVolume":0.1}}',
      });
      expect(loadStoredAudioPreferences(protoWithValidField.storage)).toEqual({
        muted: false,
        masterVolume: 0.55,
        sfxVolume: 0.4,
        ambienceVolume: 1,
      });
      expect(({} as { muted?: unknown }).muted).toBeUndefined();

      // Simulate an already-polluted Object.prototype to prove hasOwn guards block inheritance
      Object.defineProperty(Object.prototype, 'version', {
        value: 1,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(Object.prototype, 'muted', {
        value: true,
        configurable: true,
        writable: true,
      });
      try {
        const missingVersion = createMemoryStorage({
          [AUDIO_PREFERENCES_STORAGE_KEY]: '{"sfxVolume":0.5}',
        });
        expect(loadStoredAudioPreferences(missingVersion.storage)).toBeNull();

        const missingMuted = createMemoryStorage({
          [AUDIO_PREFERENCES_STORAGE_KEY]: '{"version":1,"sfxVolume":0.5}',
        });
        expect(loadStoredAudioPreferences(missingMuted.storage)).toEqual({
          muted: false,
          masterVolume: 0.55,
          sfxVolume: 0.5,
          ambienceVolume: 1,
        });
      } finally {
        delete (Object.prototype as { version?: unknown }).version;
        delete (Object.prototype as { muted?: unknown }).muted;
      }
    });

    it('handles getItem and setItem throwing SecurityError / QuotaExceededError gracefully', () => {
      const throwingStorage: AudioPreferencesStorageLike = {
        getItem(): string | null {
          throw new Error('SecurityError: storage read blocked');
        },
        setItem(): void {
          throw new Error('QuotaExceededError: storage quota exceeded');
        },
      };

      expect(() => loadStoredAudioPreferences(throwingStorage)).not.toThrow();
      expect(loadStoredAudioPreferences(throwingStorage)).toBeNull();
      expect(resolveInitialAudioPreferences(throwingStorage)).toEqual(DEFAULT_AUDIO_PREFERENCES);

      expect(() => saveStoredAudioPreferences({ muted: true }, throwingStorage)).not.toThrow();
      expect(saveStoredAudioPreferences({ muted: true }, throwingStorage)).toBe(false);

      // Non-string runtime return from getItem
      const badReturnStorage = {
        getItem(): unknown {
          return 12345;
        },
        setItem(): void {
          // no-op
        },
      } as unknown as AudioPreferencesStorageLike;
      expect(loadStoredAudioPreferences(badReturnStorage)).toBeNull();

      // Hostile prefs object whose own getter throws during save
      const { storage } = createMemoryStorage();
      const hostilePrefs = Object.defineProperty({}, 'muted', {
        enumerable: true,
        get(): boolean {
          throw new Error('hostile getter');
        },
      }) as Partial<AudioPreferences>;
      expect(() => saveStoredAudioPreferences(hostilePrefs, storage)).not.toThrow();
      expect(saveStoredAudioPreferences(hostilePrefs, storage)).toBe(false);
    });

    it('degrades cleanly in headless Node (window undefined) and when storage is explicitly null', () => {
      expect(typeof window).toBe('undefined');
      expect(loadStoredAudioPreferences()).toBeNull();
      expect(saveStoredAudioPreferences({ muted: true })).toBe(false);
      expect(resolveInitialAudioPreferences()).toEqual(DEFAULT_AUDIO_PREFERENCES);

      // Explicit storage = null must never fall back to window.localStorage even when present
      const { storage, map } = createMemoryStorage();
      saveStoredAudioPreferences({ muted: true, masterVolume: 0.2 }, storage);

      withTempWindow({ localStorage: storage }, () => {
        expect(loadStoredAudioPreferences(null)).toBeNull();
        expect(resolveInitialAudioPreferences(null)).toEqual(DEFAULT_AUDIO_PREFERENCES);
        expect(saveStoredAudioPreferences({ muted: false, masterVolume: 0.9 }, null)).toBe(false);
        expect(JSON.parse(map.get(AUDIO_PREFERENCES_STORAGE_KEY) as string)).toMatchObject({
          muted: true,
          masterVolume: 0.2,
        });
      });
    });

    it('catches SecurityError when window.localStorage getter throws or is null/malformed', () => {
      const throwingWindow = {
        get localStorage(): never {
          throw new Error('SecurityError: sandboxed iframe blocked localStorage');
        },
      };

      withTempWindow(throwingWindow, () => {
        expect(() => loadStoredAudioPreferences()).not.toThrow();
        expect(loadStoredAudioPreferences()).toBeNull();
        expect(() => saveStoredAudioPreferences({ muted: true })).not.toThrow();
        expect(saveStoredAudioPreferences({ muted: true })).toBe(false);
        expect(resolveInitialAudioPreferences()).toEqual(DEFAULT_AUDIO_PREFERENCES);

        // Passing explicit storage or null must bypass window.localStorage getter completely
        const { storage } = createMemoryStorage();
        expect(saveStoredAudioPreferences({ muted: true, sfxVolume: 0.5 }, storage)).toBe(true);
        expect(loadStoredAudioPreferences(storage)).toEqual({
          muted: true,
          masterVolume: 0.55,
          sfxVolume: 0.5,
          ambienceVolume: 1,
        });
        expect(loadStoredAudioPreferences(null)).toBeNull();
        expect(saveStoredAudioPreferences({ muted: false }, null)).toBe(false);
      });

      withTempWindow({ localStorage: null }, () => {
        expect(loadStoredAudioPreferences()).toBeNull();
        expect(saveStoredAudioPreferences({ muted: true })).toBe(false);
        expect(resolveInitialAudioPreferences()).toEqual(DEFAULT_AUDIO_PREFERENCES);
      });

      withTempWindow({ localStorage: {} }, () => {
        expect(loadStoredAudioPreferences()).toBeNull();
        expect(saveStoredAudioPreferences({ muted: true })).toBe(false);
      });
    });
  });
});
