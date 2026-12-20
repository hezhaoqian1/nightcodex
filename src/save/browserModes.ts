import type { Loadout, RunState } from '../sim';

/**
 * The 11 mature opt-in gameplay modes enabled by default on browser entry.
 *
 * Pure simulation `createRun()` intentionally keeps every opt-in flag OFF by default
 * to preserve zero-drift determinism across historical unit tests and `parity --strict`.
 * Browser entry enables all 11 modes below unless `?legacy=1` or explicit `=0`/`=false`
 * query overrides are supplied.
 */
export type BrowserMatureModeKey =
  | 'shrineChoiceMode'
  | 'sanctuaryMode'
  | 'vaultMode'
  | 'trapMode'
  | 'floorThemeMode'
  | 'dedupeFloorEncounters'
  | 'battleRewardMode'
  | 'relicSynergyMode'
  | 'eliteTrialMode'
  | 'altarMode'
  | 'secretRoomMode';

export type BrowserRunModePatch = Pick<Loadout, BrowserMatureModeKey>;

export interface BrowserRunModeOverrides {
  readonly shrineChoiceMode?: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly trapMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly dedupeFloorEncounters?: boolean;
  readonly battleRewardMode?: boolean;
  readonly relicSynergyMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly altarMode?: boolean;
  readonly secretRoomMode?: boolean;
}

export interface BrowserRunModeFlags {
  readonly legacy: boolean;
  readonly shrineChoiceMode: boolean;
  readonly sanctuaryMode: boolean;
  readonly vaultMode: boolean;
  readonly trapMode: boolean;
  readonly floorThemeMode: boolean;
  readonly dedupeFloorEncounters: boolean;
  readonly battleRewardMode: boolean;
  readonly relicSynergyMode: boolean;
  readonly eliteTrialMode: boolean;
  readonly altarMode: boolean;
  readonly secretRoomMode: boolean;
  readonly explicitOverrides: BrowserRunModeOverrides;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const child = record[key];
    if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
      deepFreeze(child);
    }
  }
  return Object.freeze(value);
}

export const DEFAULT_BROWSER_RUN_MODE_FLAGS: BrowserRunModeFlags = deepFreeze({
  legacy: false,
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
  explicitOverrides: {},
});

export const BROWSER_PREVIEW_RUN_MODE_FLAGS: BrowserRunModeFlags = deepFreeze({
  legacy: true,
  shrineChoiceMode: false,
  sanctuaryMode: false,
  vaultMode: false,
  trapMode: false,
  floorThemeMode: false,
  dedupeFloorEncounters: false,
  battleRewardMode: false,
  relicSynergyMode: false,
  eliteTrialMode: false,
  altarMode: false,
  secretRoomMode: false,
  explicitOverrides: {},
});

const FLAG_ALIASES: ReadonlyMap<string, BrowserMatureModeKey> = new Map<
  string,
  BrowserMatureModeKey
>([
  ['shrine', 'shrineChoiceMode'],
  ['shrinechoice', 'shrineChoiceMode'],
  ['shrinechoicemode', 'shrineChoiceMode'],
  ['sanctuary', 'sanctuaryMode'],
  ['sanctuarymode', 'sanctuaryMode'],
  ['vault', 'vaultMode'],
  ['vaultmode', 'vaultMode'],
  ['trap', 'trapMode'],
  ['traps', 'trapMode'],
  ['trapmode', 'trapMode'],
  ['floortheme', 'floorThemeMode'],
  ['floorthememode', 'floorThemeMode'],
  ['dedupe', 'dedupeFloorEncounters'],
  ['dedupeencounters', 'dedupeFloorEncounters'],
  ['dedupefloorencounters', 'dedupeFloorEncounters'],
  ['battlereward', 'battleRewardMode'],
  ['battlerewardmode', 'battleRewardMode'],
  ['relicsynergy', 'relicSynergyMode'],
  ['relicsynergymode', 'relicSynergyMode'],
  ['synergy', 'relicSynergyMode'],
  ['elitetrial', 'eliteTrialMode'],
  ['elitetrialmode', 'eliteTrialMode'],
  ['trial', 'eliteTrialMode'],
  ['altar', 'altarMode'],
  ['altarmode', 'altarMode'],
  ['secret', 'secretRoomMode'],
  ['secretroom', 'secretRoomMode'],
  ['secretroommode', 'secretRoomMode'],
]);

function parseStrictBooleanToken(rawValue: string): boolean | undefined {
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') {
    return true;
  }
  if (normalized === '0' || normalized === 'false') {
    return false;
  }
  return undefined;
}

function extractQueryString(search: string): string {
  if (typeof search !== 'string') {
    return '';
  }
  const withoutHash = search.split('#', 1)[0] ?? '';
  const queryIndex = withoutHash.indexOf('?');
  return queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : withoutHash;
}

/**
 * Resolves browser run-mode flags from `window.location.search` (or any query string).
 *
 * - Default (no `?legacy=1`): enables all 11 mature modes (`shrineChoiceMode`,
 *   `sanctuaryMode`, `vaultMode`, `trapMode`, `floorThemeMode`, `dedupeFloorEncounters`,
 *   `battleRewardMode`, `relicSynergyMode`, `eliteTrialMode`, `altarMode`, `secretRoomMode`).
 * - `?legacy=1` / `?legacy=true`: disables all 11 modes by default, returning to the
 *   pure baseline run configuration.
 * - Individual query parameters (`?trap=0`, `?vault=false`, `?floorTheme=0`, `?shrine=0`,
 *   `?sanctuary=0`, `?dedupe=0`, `?battleReward=0`, `?relicSynergy=0`, `?eliteTrial=0`,
 *   `?altar=0`, `?secretRoom=0`, or `=1`/`=true` on top of `?legacy=1`) always take
 *   precedence for their respective mode.
 */
export function resolveBrowserRunModeFlags(search: string): BrowserRunModeFlags {
  const params = new URLSearchParams(extractQueryString(search));
  let legacy = false;
  const overrides: Partial<Record<BrowserMatureModeKey, boolean>> = {};

  for (const [rawKey, rawValue] of params.entries()) {
    const key = rawKey.trim().toLowerCase();
    const parsed = parseStrictBooleanToken(rawValue);
    if (parsed === undefined) {
      continue;
    }
    if (key === 'legacy') {
      legacy = parsed;
      continue;
    }
    const modeKey = FLAG_ALIASES.get(key);
    if (modeKey !== undefined) {
      overrides[modeKey] = parsed;
    }
  }

  const baseDefault = !legacy;
  return {
    legacy,
    shrineChoiceMode: overrides.shrineChoiceMode ?? baseDefault,
    sanctuaryMode: overrides.sanctuaryMode ?? baseDefault,
    vaultMode: overrides.vaultMode ?? baseDefault,
    trapMode: overrides.trapMode ?? baseDefault,
    floorThemeMode: overrides.floorThemeMode ?? baseDefault,
    dedupeFloorEncounters: overrides.dedupeFloorEncounters ?? baseDefault,
    battleRewardMode: overrides.battleRewardMode ?? baseDefault,
    relicSynergyMode: overrides.relicSynergyMode ?? baseDefault,
    eliteTrialMode: overrides.eliteTrialMode ?? baseDefault,
    altarMode: overrides.altarMode ?? baseDefault,
    secretRoomMode: overrides.secretRoomMode ?? baseDefault,
    explicitOverrides: overrides,
  };
}

const PROP_READ_FAILED = Symbol('browser_modes_prop_read_failed');

function isSafeRecordObject(value: unknown): value is Record<string, unknown> {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeReadProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return obj[key];
  } catch {
    return PROP_READ_FAILED;
  }
}

/**
 * Projects resolved browser flags into a `RunLoadout` mode patch where ONLY enabled
 * (`true`) flags are emitted (omitting disabled flags to preserve save anti-tamper
 * canonical shape and zero-drift `RunState` hashing).
 *
 * When `prevState` is provided (e.g. restarting from Base Camp or after resuming a
 * saved run), any mode that was active on `prevState` is preserved unless explicitly
 * turned off via query override (`=0` / `=false`).
 */
export function buildBrowserRunModeLoadoutPatch(
  flags?: BrowserRunModeFlags | null,
  prevState?: Pick<
    RunState,
    | 'shrineChoiceMode'
    | 'sanctuaryMode'
    | 'vaultMode'
    | 'trapMode'
    | 'floorThemeMode'
    | 'dedupeFloorEncounters'
    | 'battleRewardMode'
    | 'relicSynergyMode'
    | 'eliteTrialMode'
    | 'altarMode'
    | 'secretRoomMode'
  > | null,
): BrowserRunModePatch {
  let effectiveFlags: Record<string, unknown>;
  if (flags === undefined || flags === null) {
    effectiveFlags = DEFAULT_BROWSER_RUN_MODE_FLAGS as unknown as Record<string, unknown>;
  } else if (isSafeRecordObject(flags)) {
    effectiveFlags = flags;
  } else {
    return {};
  }

  const rawOverrides = safeReadProp(effectiveFlags, 'explicitOverrides');
  if (rawOverrides === PROP_READ_FAILED) {
    return {};
  }
  if (rawOverrides !== undefined && rawOverrides !== null && !isSafeRecordObject(rawOverrides)) {
    return {};
  }
  const overridesObj = isSafeRecordObject(rawOverrides) ? rawOverrides : null;
  const prevObj = isSafeRecordObject(prevState) ? prevState : null;

  const resolveFlag = (key: BrowserMatureModeKey): boolean => {
    const flagVal = safeReadProp(effectiveFlags, key);
    if (flagVal === PROP_READ_FAILED) {
      return false;
    }
    if (flagVal === true) {
      return true;
    }
    if (overridesObj !== null) {
      const overrideVal = safeReadProp(overridesObj, key);
      if (overrideVal === PROP_READ_FAILED || overrideVal === false) {
        return false;
      }
    }
    if (prevObj !== null) {
      return safeReadProp(prevObj, key) === true;
    }
    return false;
  };

  return {
    ...(resolveFlag('shrineChoiceMode') ? { shrineChoiceMode: true } : {}),
    ...(resolveFlag('sanctuaryMode') ? { sanctuaryMode: true } : {}),
    ...(resolveFlag('vaultMode') ? { vaultMode: true } : {}),
    ...(resolveFlag('trapMode') ? { trapMode: true } : {}),
    ...(resolveFlag('floorThemeMode') ? { floorThemeMode: true } : {}),
    ...(resolveFlag('dedupeFloorEncounters') ? { dedupeFloorEncounters: true } : {}),
    ...(resolveFlag('battleRewardMode') ? { battleRewardMode: true } : {}),
    ...(resolveFlag('relicSynergyMode') ? { relicSynergyMode: true } : {}),
    ...(resolveFlag('eliteTrialMode') ? { eliteTrialMode: true } : {}),
    ...(resolveFlag('altarMode') ? { altarMode: true } : {}),
    ...(resolveFlag('secretRoomMode') ? { secretRoomMode: true } : {}),
  };
}
