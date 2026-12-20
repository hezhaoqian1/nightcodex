/**
 * Pure, safe audio preferences persistence for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**` (browser/audio configuration only).
 * - Imports only `AUDIO_GAIN_DEFAULTS` from `./synth` (acyclic: `synth.ts` does not import this module).
 * - Supports injected `AudioPreferencesStorageLike` for deterministic headless tests and gracefully
 *   degrades under SSR/Node, missing `localStorage`, private mode, quota exhaustion, SecurityError,
 *   corrupt JSON, schema mismatches, or prototype pollution attempts.
 */

import { AUDIO_GAIN_DEFAULTS } from './synth';

export const AUDIO_PREFERENCES_STORAGE_KEY = 'nightcodex.audio.prefs.v1' as const;
export const AUDIO_PREFERENCES_SCHEMA_VERSION = 1 as const;

export interface AudioPreferences {
  readonly muted: boolean;
  readonly masterVolume: number;
  readonly sfxVolume: number;
  readonly ambienceVolume: number;
}

export interface AudioPreferencesStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

interface PersistedAudioPreferencesPayload extends AudioPreferences {
  readonly version: typeof AUDIO_PREFERENCES_SCHEMA_VERSION;
}

export const DEFAULT_AUDIO_PREFERENCES: AudioPreferences = Object.freeze({
  muted: false,
  masterVolume: AUDIO_GAIN_DEFAULTS.master,
  sfxVolume: 1,
  ambienceVolume: 1,
});

function createFrozenDefaultAudioPreferences(): AudioPreferences {
  return Object.freeze({
    muted: DEFAULT_AUDIO_PREFERENCES.muted,
    masterVolume: DEFAULT_AUDIO_PREFERENCES.masterVolume,
    sfxVolume: DEFAULT_AUDIO_PREFERENCES.sfxVolume,
    ambienceVolume: DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
  });
}

function hasOwn(target: object, key: string): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(target, key);
  } catch {
    return false;
  }
}

function readOwnField(target: object, key: string): unknown {
  try {
    if (!hasOwn(target, key)) {
      return undefined;
    }
    return (target as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function readOwnFieldStrict(target: object, key: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(target, key)) {
    return undefined;
  }
  return (target as Record<string, unknown>)[key];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    if (Array.isArray(value)) {
      return false;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  } catch {
    return false;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeUnitVolume(value: unknown, fallback: number): number {
  if (!isFiniteNumber(value)) {
    return fallback;
  }
  const clamped = Math.min(1, Math.max(0, value));
  return clamped === 0 ? 0 : clamped;
}

function isReadableStorage(
  candidate: unknown,
): candidate is Pick<AudioPreferencesStorageLike, 'getItem'> {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as { readonly getItem?: unknown }).getItem === 'function'
  );
}

function isWritableStorage(
  candidate: unknown,
): candidate is Pick<AudioPreferencesStorageLike, 'setItem'> {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as { readonly setItem?: unknown }).setItem === 'function'
  );
}

function resolveBrowserStorage(): unknown {
  try {
    if (typeof window === 'undefined' || window === null) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

function resolveStorageForRead(
  storage?: AudioPreferencesStorageLike | null,
): Pick<AudioPreferencesStorageLike, 'getItem'> | null {
  if (storage === null) {
    return null;
  }
  try {
    const candidate: unknown = storage !== undefined ? storage : resolveBrowserStorage();
    return isReadableStorage(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function resolveStorageForWrite(
  storage?: AudioPreferencesStorageLike | null,
): Pick<AudioPreferencesStorageLike, 'setItem'> | null {
  if (storage === null) {
    return null;
  }
  try {
    const candidate: unknown = storage !== undefined ? storage : resolveBrowserStorage();
    return isWritableStorage(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Normalizes partial audio preferences into a fresh, immutable `AudioPreferences`
 * object with finite volume scalars clamped to `[0, 1]` (normalizing `-0` to `0`)
 * and invalid or missing fields falling back to `DEFAULT_AUDIO_PREFERENCES`.
 */
export function normalizeAudioPreferences(
  input?: Partial<AudioPreferences> | null,
): AudioPreferences {
  if (typeof input !== 'object' || input === null) {
    return createFrozenDefaultAudioPreferences();
  }
  let isArr = false;
  try {
    isArr = Array.isArray(input);
  } catch {
    return createFrozenDefaultAudioPreferences();
  }
  if (isArr) {
    return createFrozenDefaultAudioPreferences();
  }

  const rawMuted = readOwnField(input, 'muted');
  const rawMaster = readOwnField(input, 'masterVolume');
  const rawSfx = readOwnField(input, 'sfxVolume');
  const rawAmbience = readOwnField(input, 'ambienceVolume');

  return Object.freeze({
    muted: typeof rawMuted === 'boolean' ? rawMuted : DEFAULT_AUDIO_PREFERENCES.muted,
    masterVolume: normalizeUnitVolume(rawMaster, DEFAULT_AUDIO_PREFERENCES.masterVolume),
    sfxVolume: normalizeUnitVolume(rawSfx, DEFAULT_AUDIO_PREFERENCES.sfxVolume),
    ambienceVolume: normalizeUnitVolume(rawAmbience, DEFAULT_AUDIO_PREFERENCES.ambienceVolume),
  });
}

/**
 * Loads and validates persisted audio preferences from the provided storage
 * (or `window.localStorage` when omitted). Returns `null` when unset, unavailable,
 * throwing, schema-mismatched, malformed, or containing no valid preference fields.
 */
export function loadStoredAudioPreferences(
  storage?: AudioPreferencesStorageLike | null,
): AudioPreferences | null {
  const resolved = resolveStorageForRead(storage);
  if (resolved === null) {
    return null;
  }

  let raw: unknown;
  try {
    raw = resolved.getItem(AUDIO_PREFERENCES_STORAGE_KEY);
  } catch {
    return null;
  }

  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) {
    return null;
  }

  const version = readOwnField(parsed, 'version');
  if (version !== AUDIO_PREFERENCES_SCHEMA_VERSION) {
    return null;
  }

  const rawMuted = readOwnField(parsed, 'muted');
  const rawMaster = readOwnField(parsed, 'masterVolume');
  const rawSfx = readOwnField(parsed, 'sfxVolume');
  const rawAmbience = readOwnField(parsed, 'ambienceVolume');

  const hasValidField =
    typeof rawMuted === 'boolean' ||
    isFiniteNumber(rawMaster) ||
    isFiniteNumber(rawSfx) ||
    isFiniteNumber(rawAmbience);

  if (!hasValidField) {
    return null;
  }

  return Object.freeze({
    muted: typeof rawMuted === 'boolean' ? rawMuted : DEFAULT_AUDIO_PREFERENCES.muted,
    masterVolume: normalizeUnitVolume(rawMaster, DEFAULT_AUDIO_PREFERENCES.masterVolume),
    sfxVolume: normalizeUnitVolume(rawSfx, DEFAULT_AUDIO_PREFERENCES.sfxVolume),
    ambienceVolume: normalizeUnitVolume(rawAmbience, DEFAULT_AUDIO_PREFERENCES.ambienceVolume),
  });
}

/**
 * Resolves initial audio preferences by loading persisted settings if valid,
 * otherwise falling back to `DEFAULT_AUDIO_PREFERENCES`.
 */
export function resolveInitialAudioPreferences(
  storage?: AudioPreferencesStorageLike | null,
): AudioPreferences {
  return loadStoredAudioPreferences(storage) ?? DEFAULT_AUDIO_PREFERENCES;
}

/**
 * Normalizes and persists audio preferences to the provided storage
 * (or `window.localStorage` when omitted). Omitted or invalid fields in `prefs`
 * preserve any valid previously stored values (falling back to
 * `DEFAULT_AUDIO_PREFERENCES` when unset or unreadable). Returns `true` on
 * success and `false` when storage is unavailable or throws; never throws.
 */
export function saveStoredAudioPreferences(
  prefs: Partial<AudioPreferences>,
  storage?: AudioPreferencesStorageLike | null,
): boolean {
  const resolved = resolveStorageForWrite(storage);
  if (resolved === null) {
    return false;
  }

  try {
    const base =
      loadStoredAudioPreferences(resolved as AudioPreferencesStorageLike) ??
      DEFAULT_AUDIO_PREFERENCES;
    let normalized: AudioPreferences;
    if (typeof prefs === 'object' && prefs !== null && !Array.isArray(prefs)) {
      const rawMuted = readOwnFieldStrict(prefs, 'muted');
      const rawMaster = readOwnFieldStrict(prefs, 'masterVolume');
      const rawSfx = readOwnFieldStrict(prefs, 'sfxVolume');
      const rawAmbience = readOwnFieldStrict(prefs, 'ambienceVolume');
      normalized = Object.freeze({
        muted: typeof rawMuted === 'boolean' ? rawMuted : base.muted,
        masterVolume: normalizeUnitVolume(rawMaster, base.masterVolume),
        sfxVolume: normalizeUnitVolume(rawSfx, base.sfxVolume),
        ambienceVolume: normalizeUnitVolume(rawAmbience, base.ambienceVolume),
      });
    } else {
      normalized = base;
    }
    const payload: PersistedAudioPreferencesPayload = {
      version: AUDIO_PREFERENCES_SCHEMA_VERSION,
      muted: normalized.muted,
      masterVolume: normalized.masterVolume,
      sfxVolume: normalized.sfxVolume,
      ambienceVolume: normalized.ambienceVolume,
    };
    resolved.setItem(AUDIO_PREFERENCES_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
