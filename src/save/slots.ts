/**
 * Multi-slot save manager for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly inside `src/save/` and imports ONLY from `./storage`, leaf `./atomicStorage`,
 *   `../sim/index`, and `../data/content-pack` (acyclic DAG; zero deep `src/sim/*`, browser UI,
 *   renderer, or runtime-specific APIs).
 * - Provides 3 isolated save slots (`0 | 1 | 2`):
 *   - Slot 0 maps directly to legacy unprefixed storage keys (`nightcodex.meta.v1`,
 *     `nightcodex.run.v1`, plus shadow/transaction keys) with zero migration friction
 *     and zero-overhead pass-through in `createSlotScopedStorage`.
 *   - Slots 1 & 2 map to isolated namespaced keys (`nightcodex.slot1.*`, `nightcodex.slot2.*`).
 * - Read-only inspection (`listSaveSlots`) never mutates or deletes any slot payload, even
 *   when inspecting corrupted or future-version run saves.
 * - Slot mutations (`copySaveSlot`, `deleteSaveSlot`, `setActiveSaveSlot`, `switchSaveSlot`)
 *   fail closed with explicit error reasons and best-effort rollback on partial write errors.
 */

import { CONTENT_PACK } from '../data/content-pack';
import type { ContentPack } from '../sim/index';
import {
  MAX_PENDING_META_PAYLOAD_CHARS,
  classifyStandardLoadResult,
  loadWithShadowBackupFallback,
  parseSettlementTxn,
  type ShadowBackupLoadOutcome,
} from './atomicStorage';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  loadMetaSave,
  loadRunSave,
  resolveDefaultStorage,
  type LoadResult,
  type MetaSavePayload,
  type RunSavePayload,
  type StorageLike,
} from './storage';

export const SAVE_SLOT_COUNT = 3 as const;

export type SaveSlotId = 0 | 1 | 2;

export const SAVE_SLOT_IDS: readonly SaveSlotId[] = Object.freeze([0, 1, 2] as const);

export const ACTIVE_SAVE_SLOT_KEY = 'nightcodex.activeSlot.v1' as const;
export const META_BACKUP_STORAGE_KEY = `${META_STORAGE_KEY}.bak` as const;
export const RUN_BACKUP_STORAGE_KEY = `${RUN_STORAGE_KEY}.bak` as const;
export const TXN_STORAGE_KEY = 'nightcodex.txn.v1' as const;

const NIGHTCODEX_KEY_PREFIX = 'nightcodex.';

export interface SaveSlotStorageKeys {
  readonly slotId: SaveSlotId;
  readonly metaKey: string;
  readonly runKey: string;
  readonly metaBackupKey: string;
  readonly runBackupKey: string;
  readonly txnKey: string;
}

export type SaveSlotPartStatus =
  | 'empty'
  | 'ok'
  | 'corrupted'
  | 'version_mismatch'
  | 'storage_unavailable';

export type SaveSlotStatus = SaveSlotPartStatus;

export interface SaveSlotSummary {
  readonly slotId: SaveSlotId;
  readonly isActive: boolean;
  readonly status: SaveSlotStatus;
  readonly hasMeta: boolean;
  readonly hasActiveRun: boolean;
  readonly metaStatus: SaveSlotPartStatus;
  readonly runStatus: SaveSlotPartStatus;
  readonly pactedSpeciesCount: number;
  readonly totalSpeciesCount: number;
  readonly bestFloor: number;
  readonly runsCompleted: number;
  readonly runsAttempted: number;
  readonly activeRunFloor: number | null;
  readonly activeRunPhase: 'explore' | 'battle' | null;
  readonly activeRunDifficultyId: string | null;
  readonly lastSavedAt: number | null;
}

export interface ListSaveSlotsOptions {
  readonly content?: ContentPack;
}

export type SetActiveSaveSlotErrorReason =
  | 'invalid_slot'
  | 'storage_unavailable'
  | 'quota_or_write_error';

export type SetActiveSaveSlotResult =
  | { readonly ok: true; readonly slotId: SaveSlotId }
  | { readonly ok: false; readonly reason: SetActiveSaveSlotErrorReason };

export interface CopySaveSlotOptions {
  readonly overwrite?: boolean;
  readonly content?: ContentPack;
}

export type CopySaveSlotErrorReason =
  | 'invalid_slot'
  | 'same_slot'
  | 'invalid_options'
  | 'storage_unavailable'
  | 'source_empty'
  | 'source_unreadable'
  | 'target_occupied'
  | 'quota_or_write_error';

export type CopySaveSlotResult =
  | {
      readonly ok: true;
      readonly sourceSlot: SaveSlotId;
      readonly targetSlot: SaveSlotId;
      readonly copiedMeta: boolean;
      readonly copiedRun: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: CopySaveSlotErrorReason;
    };

export interface DeleteSaveSlotOptions {
  /**
   * When `true` and deleting the currently active slot, resets `ACTIVE_SAVE_SLOT_KEY`
   * to slot `0`. Defaults to `false`, preserving the active slot selection cleanly
   * without corrupting or mutating `ACTIVE_SAVE_SLOT_KEY`.
   */
  readonly resetActiveToDefault?: boolean;
}

export type DeleteSaveSlotErrorReason =
  | 'invalid_slot'
  | 'invalid_options'
  | 'storage_unavailable'
  | 'quota_or_write_error';

export type DeleteSaveSlotResult =
  | {
      readonly ok: true;
      readonly slotId: SaveSlotId;
      readonly removedKeys: readonly string[];
      readonly activeSlot: SaveSlotId;
    }
  | {
      readonly ok: false;
      readonly reason: DeleteSaveSlotErrorReason;
    };

export type SwitchSaveSlotErrorReason =
  | 'invalid_slot'
  | 'storage_unavailable'
  | 'quota_or_write_error';

export type SwitchSaveSlotResult =
  | {
      readonly ok: true;
      readonly previousSlot: SaveSlotId;
      readonly activeSlot: SaveSlotId;
      readonly scopedStorage: StorageLike;
    }
  | {
      readonly ok: false;
      readonly reason: SwitchSaveSlotErrorReason;
    };

function buildSlotStorageKeys(slotId: SaveSlotId): SaveSlotStorageKeys {
  if (slotId === 0) {
    return Object.freeze({
      slotId: 0,
      metaKey: META_STORAGE_KEY,
      runKey: RUN_STORAGE_KEY,
      metaBackupKey: META_BACKUP_STORAGE_KEY,
      runBackupKey: RUN_BACKUP_STORAGE_KEY,
      txnKey: TXN_STORAGE_KEY,
    });
  }
  const ns = `${NIGHTCODEX_KEY_PREFIX}slot${slotId}.`;
  return Object.freeze({
    slotId,
    metaKey: `${ns}meta.v1`,
    runKey: `${ns}run.v1`,
    metaBackupKey: `${ns}meta.v1.bak`,
    runBackupKey: `${ns}run.v1.bak`,
    txnKey: `${ns}txn.v1`,
  });
}

const SLOT_STORAGE_KEYS_MAP: ReadonlyMap<SaveSlotId, SaveSlotStorageKeys> = new Map<
  SaveSlotId,
  SaveSlotStorageKeys
>([
  [0, buildSlotStorageKeys(0)],
  [1, buildSlotStorageKeys(1)],
  [2, buildSlotStorageKeys(2)],
]);

function isStorageLike(candidate: unknown): candidate is StorageLike {
  try {
    return (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as StorageLike).getItem === 'function' &&
      typeof (candidate as StorageLike).setItem === 'function' &&
      typeof (candidate as StorageLike).removeItem === 'function'
    );
  } catch {
    return false;
  }
}

function formatInvalidSlotId(value: unknown): string {
  try {
    return String(value);
  } catch {
    return '[object]';
  }
}

function parseActiveSaveSlotRaw(raw: string | null): SaveSlotId {
  if (raw === '0') {
    return 0;
  }
  if (raw === '1') {
    return 1;
  }
  if (raw === '2') {
    return 2;
  }
  return 0;
}

function resolveStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) {
    return isStorageLike(override) ? override : null;
  }
  return resolveDefaultStorage();
}

function safeGetItem(
  storage: StorageLike,
  key: string,
): { readonly ok: boolean; readonly value: string | null } {
  try {
    const raw: unknown = storage.getItem(key);
    return { ok: true, value: typeof raw === 'string' ? raw : null };
  } catch {
    return { ok: false, value: null };
  }
}

const INVALID_CONTENT_SENTINEL = null as unknown as ContentPack;

function safeReadOptionProp<T>(
  options: unknown,
  key: string,
): { readonly ok: true; readonly value: T | undefined } | { readonly ok: false } {
  if (options === undefined || options === null) {
    return { ok: true, value: undefined };
  }
  if (typeof options !== 'object') {
    return { ok: false };
  }
  try {
    if (Array.isArray(options)) {
      return { ok: false };
    }
    return { ok: true, value: (options as Record<string, unknown>)[key] as T | undefined };
  } catch {
    return { ok: false };
  }
}

function createReadOnlyStorageProxy(baseStorage: StorageLike): StorageLike {
  return {
    getItem(key: string): string | null {
      return baseStorage.getItem(key);
    },
    setItem(_key: string, _value: string): void {
      // Non-mutating proxy: read-only inspection must never write to storage.
    },
    removeItem(_key: string): void {
      // Non-mutating proxy: read-only inspection must never delete corrupted saves.
    },
  };
}

function createSingleKeySnapshotProxy(targetKey: string, rawValue: string): StorageLike {
  return {
    getItem(key: string): string | null {
      return key === targetKey ? rawValue : null;
    },
    setItem(_key: string, _value: string): void {
      // Non-mutating snapshot used solely for validating a single raw payload.
    },
    removeItem(_key: string): void {
      // Non-mutating snapshot used solely for validating a single raw payload.
    },
  };
}

function createSlotSnapshotProxy(
  rawMeta: string | null,
  rawMetaBackup: string | null,
  rawRun: string | null,
  rawRunBackup: string | null,
): StorageLike {
  return {
    getItem(key: string): string | null {
      if (key === META_STORAGE_KEY) {
        return rawMeta;
      }
      if (key === META_BACKUP_STORAGE_KEY) {
        return rawMetaBackup;
      }
      if (key === RUN_STORAGE_KEY) {
        return rawRun;
      }
      if (key === RUN_BACKUP_STORAGE_KEY) {
        return rawRunBackup;
      }
      return null;
    },
    setItem(_key: string, _value: string): void {
      // Non-mutating snapshot used solely for validating raw primary + `.bak` slot payloads.
    },
    removeItem(_key: string): void {
      // Non-mutating snapshot used solely for validating raw primary + `.bak` slot payloads.
    },
  };
}

function loadMetaWithBackupReadOnly(
  storage: StorageLike,
  options?: { readonly content?: ContentPack },
): ShadowBackupLoadOutcome<LoadResult<MetaSavePayload>> {
  return loadWithShadowBackupFallback<LoadResult<MetaSavePayload>>({
    storage,
    primaryKey: META_STORAGE_KEY,
    parseAndValidate: (raw) =>
      safeLoadMetaSave(createSingleKeySnapshotProxy(META_STORAGE_KEY, raw), options),
    classifyResult: classifyStandardLoadResult,
    unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
    notFoundResult: { status: 'empty', reason: 'not_found' },
    oversizedResult: { status: 'corrupted', reason: 'oversized_payload' },
    maxPayloadChars: MAX_PENDING_META_PAYLOAD_CHARS,
    healPrimaryOnRecovery: false,
  });
}

function loadRunWithBackupReadOnly(
  storage: StorageLike,
  options?: { readonly content?: ContentPack },
): ShadowBackupLoadOutcome<LoadResult<RunSavePayload>> {
  return loadWithShadowBackupFallback<LoadResult<RunSavePayload>>({
    storage,
    primaryKey: RUN_STORAGE_KEY,
    parseAndValidate: (raw) =>
      safeLoadRunSave(createSingleKeySnapshotProxy(RUN_STORAGE_KEY, raw), options),
    classifyResult: classifyStandardLoadResult,
    unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
    notFoundResult: { status: 'empty', reason: 'not_found' },
    oversizedResult: { status: 'corrupted', reason: 'oversized_payload' },
    healPrimaryOnRecovery: false,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function mapLoadResultStatus<T>(result: LoadResult<T>): SaveSlotPartStatus {
  if (result.status === 'ok') {
    return 'ok';
  }
  if (result.status === 'version_mismatch') {
    return 'version_mismatch';
  }
  if (result.status === 'corrupted') {
    return 'corrupted';
  }
  if (result.reason === 'storage_unavailable') {
    return 'storage_unavailable';
  }
  return 'empty';
}

function resolveCombinedSlotStatus(
  metaStatus: SaveSlotPartStatus,
  runStatus: SaveSlotPartStatus,
): SaveSlotStatus {
  if (metaStatus === 'storage_unavailable' || runStatus === 'storage_unavailable') {
    return 'storage_unavailable';
  }
  if (metaStatus === 'version_mismatch') {
    return 'version_mismatch';
  }
  if (metaStatus === 'corrupted') {
    return 'corrupted';
  }
  if (metaStatus === 'ok') {
    return 'ok';
  }
  if (runStatus === 'ok') {
    return 'ok';
  }
  if (runStatus === 'version_mismatch') {
    return 'version_mismatch';
  }
  if (runStatus === 'corrupted') {
    return 'corrupted';
  }
  return 'empty';
}

function safeLoadMetaSave(
  storage: StorageLike,
  options?: { readonly content?: ContentPack },
): LoadResult<MetaSavePayload> {
  try {
    return loadMetaSave(storage, options);
  } catch {
    return { status: 'corrupted', reason: 'invalid_content_pack' };
  }
}

function safeLoadRunSave(
  storage: StorageLike,
  options?: { readonly content?: ContentPack },
): LoadResult<RunSavePayload> {
  try {
    return loadRunSave(storage, options);
  } catch {
    return { status: 'corrupted', reason: 'invalid_content_pack' };
  }
}

function resolveDefaultTotalSpecies(content?: ContentPack): number {
  if (content === undefined || content === CONTENT_PACK) {
    return CONTENT_PACK.species.length;
  }
  try {
    if (!isPlainObject(content)) {
      return CONTENT_PACK.species.length;
    }
    const species: unknown = (content as { readonly species?: unknown }).species;
    if (!Array.isArray(species) || species.length === 0) {
      return CONTENT_PACK.species.length;
    }
    for (let i = 0; i < species.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(species, i)) {
        return CONTENT_PACK.species.length;
      }
      const item: unknown = species[i];
      if (!isPlainObject(item)) {
        return CONTENT_PACK.species.length;
      }
      const id: unknown = (item as { readonly id?: unknown }).id;
      if (typeof id !== 'string' || id.trim().length === 0) {
        return CONTENT_PACK.species.length;
      }
    }
    return species.length;
  } catch {
    return CONTENT_PACK.species.length;
  }
}

/**
 * Returns `true` strictly for integer slot identifiers `0`, `1`, or `2` (excluding `-0`).
 */
export function isValidSaveSlotId(value: unknown): value is SaveSlotId {
  return (
    typeof value === 'number' &&
    !Object.is(value, -0) &&
    (value === 0 || value === 1 || value === 2)
  );
}

/**
 * Returns the physical storage keys belonging to the given save slot.
 * Slot 0 maps directly to legacy unprefixed keys for zero-migration upgrade compatibility.
 */
export function getSlotStorageKeys(slotId: SaveSlotId): SaveSlotStorageKeys {
  if (!isValidSaveSlotId(slotId)) {
    throw new RangeError(`Invalid save slot id: ${formatInvalidSlotId(slotId)}`);
  }
  return SLOT_STORAGE_KEYS_MAP.get(slotId)!;
}

/**
 * Translates a canonical storage key to the physical key for `slotId`.
 *
 * - Throws `RangeError` for invalid `slotId` and `TypeError` for non-string `key`
 *   consistently across all slots (`0 | 1 | 2`).
 * - Slot 0 returns keys unchanged (legacy pass-through).
 * - Slots 1 and 2 keep ONLY `ACTIVE_SAVE_SLOT_KEY` global, map canonical and other
 *   `nightcodex.*` save keys into `nightcodex.slot{slotId}.*`, and map non-`nightcodex.`
 *   keys into the disjoint `nightcodex.slot{slotId}:raw:{key}` namespace.
 */
export function resolveSlotStorageKey(slotId: SaveSlotId, key: string): string {
  if (!isValidSaveSlotId(slotId)) {
    throw new RangeError(`Invalid save slot id: ${formatInvalidSlotId(slotId)}`);
  }
  if (typeof key !== 'string') {
    throw new TypeError('Storage key must be a string');
  }
  if (slotId === 0) {
    return key;
  }
  if (key === ACTIVE_SAVE_SLOT_KEY) {
    return ACTIVE_SAVE_SLOT_KEY;
  }
  const keys = SLOT_STORAGE_KEYS_MAP.get(slotId)!;
  switch (key) {
    case META_STORAGE_KEY:
      return keys.metaKey;
    case RUN_STORAGE_KEY:
      return keys.runKey;
    case META_BACKUP_STORAGE_KEY:
      return keys.metaBackupKey;
    case RUN_BACKUP_STORAGE_KEY:
      return keys.runBackupKey;
    case TXN_STORAGE_KEY:
      return keys.txnKey;
    default:
      break;
  }
  if (key.startsWith(NIGHTCODEX_KEY_PREFIX)) {
    const slotPrefix = `${NIGHTCODEX_KEY_PREFIX}slot${slotId}.`;
    const rawSlotPrefix = `${NIGHTCODEX_KEY_PREFIX}slot${slotId}:raw:`;
    if (key.startsWith(slotPrefix) || key.startsWith(rawSlotPrefix)) {
      return key;
    }
    return `${slotPrefix}${key.slice(NIGHTCODEX_KEY_PREFIX.length)}`;
  }
  return `${NIGHTCODEX_KEY_PREFIX}slot${slotId}:raw:${key}`;
}

function buildSlotScopedStorage(baseStorage: StorageLike, slotId: SaveSlotId): StorageLike {
  if (slotId === 0) {
    return baseStorage;
  }
  return {
    getItem(key: string): string | null {
      return baseStorage.getItem(resolveSlotStorageKey(slotId, key));
    },
    setItem(key: string, value: string): void {
      baseStorage.setItem(resolveSlotStorageKey(slotId, key), value);
    },
    removeItem(key: string): void {
      baseStorage.removeItem(resolveSlotStorageKey(slotId, key));
    },
  };
}

function readActiveSaveSlotFromTarget(target: StorageLike): SaveSlotId {
  const rawRes = safeGetItem(target, ACTIVE_SAVE_SLOT_KEY);
  if (!rawRes.ok) {
    return 0;
  }
  return parseActiveSaveSlotRaw(rawRes.value);
}

/**
 * Creates a `StorageLike` adapter scoped to `slotId`.
 *
 * - Slot 0 returns `baseStorage` directly as a zero-overhead pass-through.
 * - Slots 1 and 2 translate canonical save keys (`nightcodex.meta.v1`, `nightcodex.run.v1`,
 *   `.bak`, `nightcodex.txn.v1`), other `nightcodex.*` keys, and non-`nightcodex.` keys into
 *   disjoint slot-scoped namespaces while keeping `ACTIVE_SAVE_SLOT_KEY` global.
 * - All existing persistence helpers in `./storage` work seamlessly on any slot when given
 *   this adapter.
 */
export function createSlotScopedStorage(
  baseStorage: StorageLike,
  slotId: SaveSlotId,
): StorageLike {
  if (!isValidSaveSlotId(slotId)) {
    throw new RangeError(`Invalid save slot id: ${formatInvalidSlotId(slotId)}`);
  }
  if (!isStorageLike(baseStorage)) {
    throw new TypeError('Invalid storage backend passed to createSlotScopedStorage');
  }
  return buildSlotScopedStorage(baseStorage, slotId);
}

/**
 * Reads the persisted active save slot from `ACTIVE_SAVE_SLOT_KEY`.
 * Strictly accepts `'0' | '1' | '2'`; defaults cleanly to `0` on missing, corrupted,
 * unavailable, or throwing storage.
 */
export function getActiveSaveSlot(storage?: StorageLike | null): SaveSlotId {
  const target = resolveStorage(storage);
  if (target === null) {
    return 0;
  }
  return readActiveSaveSlotFromTarget(target);
}

/**
 * Persists the active save slot to `ACTIVE_SAVE_SLOT_KEY`.
 */
export function setActiveSaveSlot(
  slotId: SaveSlotId,
  storage?: StorageLike | null,
): SetActiveSaveSlotResult {
  if (!isValidSaveSlotId(slotId)) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const target = resolveStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }
  try {
    target.setItem(ACTIVE_SAVE_SLOT_KEY, String(slotId));
    return { ok: true, slotId };
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
}

/**
 * Inspects all 3 save slots (`0, 1, 2`) and returns non-mutating summary records.
 *
 * Uses a read-only storage proxy internally so `loadRunSave` can never delete corrupted,
 * tampered, terminal, or future-version run payloads while merely viewing the slot list.
 */
export function listSaveSlots(
  storage?: StorageLike | null,
  options?: ListSaveSlotsOptions,
): readonly SaveSlotSummary[] {
  const target = resolveStorage(storage);
  const contentRead = safeReadOptionProp<ContentPack>(options, 'content');
  const content = contentRead.ok ? contentRead.value : INVALID_CONTENT_SENTINEL;
  const defaultTotalSpecies = resolveDefaultTotalSpecies(content);

  if (target === null) {
    return SAVE_SLOT_IDS.map((slotId) => ({
      slotId,
      isActive: slotId === 0,
      status: 'storage_unavailable',
      hasMeta: false,
      hasActiveRun: false,
      metaStatus: 'storage_unavailable',
      runStatus: 'storage_unavailable',
      pactedSpeciesCount: 0,
      totalSpeciesCount: defaultTotalSpecies,
      bestFloor: 0,
      runsCompleted: 0,
      runsAttempted: 0,
      activeRunFloor: null,
      activeRunPhase: null,
      activeRunDifficultyId: null,
      lastSavedAt: null,
    }));
  }

  const readOnlyTarget = createReadOnlyStorageProxy(target);
  const activeSlot = readActiveSaveSlotFromTarget(readOnlyTarget);
  const loadOpts = content !== undefined ? { content } : undefined;

  return SAVE_SLOT_IDS.map((slotId): SaveSlotSummary => {
    const scoped = buildSlotScopedStorage(readOnlyTarget, slotId);
    const metaResult: LoadResult<MetaSavePayload> = loadMetaWithBackupReadOnly(
      scoped,
      loadOpts,
    ).result;
    const runResult: LoadResult<RunSavePayload> = loadRunWithBackupReadOnly(
      scoped,
      loadOpts,
    ).result;

    const metaStatus = mapLoadResultStatus(metaResult);
    const runStatus = mapLoadResultStatus(runResult);
    const status = resolveCombinedSlotStatus(metaStatus, runStatus);

    const hasMeta = metaResult.status === 'ok';
    const hasActiveRun = runResult.status === 'ok';

    let lastSavedAt: number | null = null;
    if (metaResult.status === 'ok') {
      lastSavedAt = metaResult.data.savedAt;
    }
    if (runResult.status === 'ok') {
      lastSavedAt =
        lastSavedAt === null
          ? runResult.data.savedAt
          : Math.max(lastSavedAt, runResult.data.savedAt);
    }

    const activeRunState = runResult.status === 'ok' ? runResult.data.state : null;
    const activeRunPhase: 'explore' | 'battle' | null =
      activeRunState !== null &&
      (activeRunState.phase === 'explore' || activeRunState.phase === 'battle')
        ? activeRunState.phase
        : null;

    return {
      slotId,
      isActive: slotId === activeSlot,
      status,
      hasMeta,
      hasActiveRun,
      metaStatus,
      runStatus,
      pactedSpeciesCount: metaResult.status === 'ok' ? metaResult.data.codex.pactedSpeciesCount : 0,
      totalSpeciesCount:
        metaResult.status === 'ok'
          ? metaResult.data.codex.totalSpeciesCount
          : defaultTotalSpecies,
      bestFloor: metaResult.status === 'ok' ? metaResult.data.bestFloor : 0,
      runsCompleted: metaResult.status === 'ok' ? metaResult.data.runsCompleted : 0,
      runsAttempted: metaResult.status === 'ok' ? metaResult.data.runsAttempted : 0,
      activeRunFloor: activeRunState !== null ? activeRunState.floor : null,
      activeRunPhase,
      activeRunDifficultyId:
        activeRunState !== null ? (activeRunState.difficultyId ?? 'standard') : null,
      lastSavedAt,
    };
  });
}

/**
 * Copies validated meta and/or active run payloads from `sourceSlot` into `targetSlot`.
 *
 * - Rejects invalid slots, `sourceSlot === targetSlot`, empty sources, unrecovered/active/
 *   future-version settlement transaction logs (`txn`), and corrupted or future-version
 *   sources without touching either slot.
 * - Matches `listSaveSlots` / shadow-backup fallback recovery when a source primary is
 *   missing, blank, or torn JSON alongside a valid `.bak`, writing the recovered payload
 *   cleanly into the target primary without creating target `.bak` files.
 * - Rejects occupied targets (including primary, `.bak`, or `txn` keys) unless `overwrite: true`.
 * - When overwriting, removes stale target `[txn, meta.bak, run.bak]` strictly BEFORE
 *   mutating or deleting target primaries so a crash mid-copy can never resurrect stale saves.
 * - Rolls back every mutated target key in reverse order if a partial write or cleanup fails.
 */
export function copySaveSlot(
  sourceSlot: SaveSlotId,
  targetSlot: SaveSlotId,
  storage?: StorageLike | null,
  options?: CopySaveSlotOptions,
): CopySaveSlotResult {
  if (!isValidSaveSlotId(sourceSlot) || !isValidSaveSlotId(targetSlot)) {
    return { ok: false, reason: 'invalid_slot' };
  }
  if (sourceSlot === targetSlot) {
    return { ok: false, reason: 'same_slot' };
  }
  const contentRead = safeReadOptionProp<ContentPack>(options, 'content');
  if (!contentRead.ok) {
    return { ok: false, reason: 'invalid_options' };
  }
  const overwriteRead = safeReadOptionProp<unknown>(options, 'overwrite');
  if (!overwriteRead.ok) {
    return { ok: false, reason: 'invalid_options' };
  }
  const content = contentRead.value;
  const allowOverwrite = overwriteRead.value === true;
  const target = resolveStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  const sourceKeys = getSlotStorageKeys(sourceSlot);
  const targetKeys = getSlotStorageKeys(targetSlot);

  const rawSourceMetaRes = safeGetItem(target, sourceKeys.metaKey);
  const rawSourceMetaBakRes = safeGetItem(target, sourceKeys.metaBackupKey);
  const rawSourceRunRes = safeGetItem(target, sourceKeys.runKey);
  const rawSourceRunBakRes = safeGetItem(target, sourceKeys.runBackupKey);
  const rawSourceTxnRes = safeGetItem(target, sourceKeys.txnKey);
  if (
    !rawSourceMetaRes.ok ||
    !rawSourceMetaBakRes.ok ||
    !rawSourceRunRes.ok ||
    !rawSourceRunBakRes.ok ||
    !rawSourceTxnRes.ok
  ) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  // Fail closed when the source slot has an active, future-version, or corrupt/unrecovered
  // settlement transaction journal so cloning can never produce a double-settlement slot.
  const sourceTxnResult = parseSettlementTxn(rawSourceTxnRes.value);
  if (sourceTxnResult.status !== 'empty') {
    return { ok: false, reason: 'source_unreadable' };
  }

  const loadOpts = content !== undefined ? { content } : undefined;
  const snapshotProxy = createSlotSnapshotProxy(
    rawSourceMetaRes.value,
    rawSourceMetaBakRes.value,
    rawSourceRunRes.value,
    rawSourceRunBakRes.value,
  );
  const sourceMetaOutcome = loadMetaWithBackupReadOnly(snapshotProxy, loadOpts);
  const sourceRunOutcome = loadRunWithBackupReadOnly(snapshotProxy, loadOpts);
  const sourceMetaResult = sourceMetaOutcome.result;
  const sourceRunResult = sourceRunOutcome.result;

  const sourceMetaStatus = mapLoadResultStatus(sourceMetaResult);
  const sourceRunStatus = mapLoadResultStatus(sourceRunResult);

  if (sourceMetaStatus === 'storage_unavailable' || sourceRunStatus === 'storage_unavailable') {
    return { ok: false, reason: 'storage_unavailable' };
  }
  if (
    sourceMetaStatus === 'corrupted' ||
    sourceMetaStatus === 'version_mismatch' ||
    sourceRunStatus === 'corrupted' ||
    sourceRunStatus === 'version_mismatch'
  ) {
    return { ok: false, reason: 'source_unreadable' };
  }

  const rawSourceMeta =
    sourceMetaResult.status === 'ok'
      ? sourceMetaOutcome.recoveredFromBackup
        ? rawSourceMetaBakRes.value
        : rawSourceMetaRes.value
      : null;
  const rawSourceRun =
    sourceRunResult.status === 'ok'
      ? sourceRunOutcome.recoveredFromBackup
        ? rawSourceRunBakRes.value
        : rawSourceRunRes.value
      : null;
  if (rawSourceMeta === null && rawSourceRun === null) {
    return { ok: false, reason: 'source_empty' };
  }

  const prevTargetMetaRes = safeGetItem(target, targetKeys.metaKey);
  const prevTargetRunRes = safeGetItem(target, targetKeys.runKey);
  const prevTargetMetaBakRes = safeGetItem(target, targetKeys.metaBackupKey);
  const prevTargetRunBakRes = safeGetItem(target, targetKeys.runBackupKey);
  const prevTargetTxnRes = safeGetItem(target, targetKeys.txnKey);
  if (
    !prevTargetMetaRes.ok ||
    !prevTargetRunRes.ok ||
    !prevTargetMetaBakRes.ok ||
    !prevTargetRunBakRes.ok ||
    !prevTargetTxnRes.ok
  ) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  const targetHasData =
    prevTargetMetaRes.value !== null ||
    prevTargetRunRes.value !== null ||
    prevTargetMetaBakRes.value !== null ||
    prevTargetRunBakRes.value !== null ||
    prevTargetTxnRes.value !== null;

  if (targetHasData && !allowOverwrite) {
    return { ok: false, reason: 'target_occupied' };
  }

  const rollbackEntries: Array<{ readonly key: string; readonly previous: string | null }> = [];
  const rollback = (): void => {
    for (let i = rollbackEntries.length - 1; i >= 0; i -= 1) {
      const entry = rollbackEntries[i];
      if (entry === undefined) {
        continue;
      }
      try {
        const current = safeGetItem(target, entry.key);
        if (current.ok && current.value === entry.previous) {
          continue;
        }
        if (entry.previous === null) {
          target.removeItem(entry.key);
        } else {
          target.setItem(entry.key, entry.previous);
        }
      } catch {
        // Best-effort rollback when storage rejects restoration as well.
      }
    }
  };

  try {
    // Crash-safe overwrite order:
    // 1. Remove stale target `txn` and `.bak` shadows BEFORE touching primaries so a crash
    //    can never resurrect stale target backups or replay stale target transactions.
    // 2. Remove absent target primaries (`rawSourceMeta === null` / `rawSourceRun === null`)
    //    BEFORE writing new primaries so an absent side is cleared first and quota is
    //    reclaimed before `setItem`, while preserving existing `targetKeys.runKey` intact if
    //    a permanent write error prevents overwriting it (`failOnSetKey = runKey`).
    // 3. Record each key in `rollbackEntries` BEFORE mutating it so even a torn write that
    //    mutates storage before throwing is cleanly restored on rollback.
    if (prevTargetTxnRes.value !== null) {
      rollbackEntries.push({ key: targetKeys.txnKey, previous: prevTargetTxnRes.value });
      target.removeItem(targetKeys.txnKey);
    }
    if (prevTargetMetaBakRes.value !== null) {
      rollbackEntries.push({
        key: targetKeys.metaBackupKey,
        previous: prevTargetMetaBakRes.value,
      });
      target.removeItem(targetKeys.metaBackupKey);
    }
    if (prevTargetRunBakRes.value !== null) {
      rollbackEntries.push({
        key: targetKeys.runBackupKey,
        previous: prevTargetRunBakRes.value,
      });
      target.removeItem(targetKeys.runBackupKey);
    }
    if (rawSourceMeta === null && prevTargetMetaRes.value !== null) {
      rollbackEntries.push({ key: targetKeys.metaKey, previous: prevTargetMetaRes.value });
      target.removeItem(targetKeys.metaKey);
    }
    if (rawSourceRun === null && prevTargetRunRes.value !== null) {
      rollbackEntries.push({ key: targetKeys.runKey, previous: prevTargetRunRes.value });
      target.removeItem(targetKeys.runKey);
    }
    if (rawSourceMeta !== null && prevTargetMetaRes.value !== rawSourceMeta) {
      rollbackEntries.push({ key: targetKeys.metaKey, previous: prevTargetMetaRes.value });
      target.setItem(targetKeys.metaKey, rawSourceMeta);
    }
    if (rawSourceRun !== null && prevTargetRunRes.value !== rawSourceRun) {
      rollbackEntries.push({ key: targetKeys.runKey, previous: prevTargetRunRes.value });
      target.setItem(targetKeys.runKey, rawSourceRun);
    }
  } catch {
    rollback();
    return { ok: false, reason: 'quota_or_write_error' };
  }

  return {
    ok: true,
    sourceSlot,
    targetSlot,
    copiedMeta: rawSourceMeta !== null,
    copiedRun: rawSourceRun !== null,
  };
}

/**
 * Deletes all present physical keys (`meta`, `run`, `meta.bak`, `run.bak`, `txn`) belonging
 * to `slotId`.
 *
 * - Calls `removeItem` ONLY for keys that are currently present in storage.
 * - Never touches keys belonging to other slots.
 * - Active-slot contract: by default (`resetActiveToDefault !== true`), deleting the active
 *   slot preserves `ACTIVE_SAVE_SLOT_KEY` without corrupting or rewriting it; when
 *   `resetActiveToDefault: true` and deleting the currently active non-zero slot, resets
 *   `ACTIVE_SAVE_SLOT_KEY` cleanly to `'0'`.
 */
export function deleteSaveSlot(
  slotId: SaveSlotId,
  storage?: StorageLike | null,
  options?: DeleteSaveSlotOptions,
): DeleteSaveSlotResult {
  if (!isValidSaveSlotId(slotId)) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const resetActiveRead = safeReadOptionProp<unknown>(options, 'resetActiveToDefault');
  if (!resetActiveRead.ok) {
    return { ok: false, reason: 'invalid_options' };
  }
  const target = resolveStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  const keys = getSlotStorageKeys(slotId);
  // Crash-safe deletion order: remove `txn` and `.bak` shadows BEFORE primaries so a crash
  // mid-delete can NEVER leave a deleted primary alongside a lingering `.bak` or `txn` that
  // shadow-backup fallback or boot WAL recovery would erroneously resurrect.
  const candidateKeys: readonly string[] = [
    keys.txnKey,
    keys.metaBackupKey,
    keys.runBackupKey,
    keys.runKey,
    keys.metaKey,
  ];

  const activeRes = safeGetItem(target, ACTIVE_SAVE_SLOT_KEY);
  if (!activeRes.ok) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  const presentEntries: Array<{ readonly key: string; readonly previous: string }> = [];
  for (const key of candidateKeys) {
    const res = safeGetItem(target, key);
    if (!res.ok) {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (res.value !== null) {
      presentEntries.push({ key, previous: res.value });
    }
  }

  const currentActiveSlot = parseActiveSaveSlotRaw(activeRes.value);
  const shouldResetActive =
    resetActiveRead.value === true && currentActiveSlot === slotId && slotId !== 0;

  if (shouldResetActive) {
    try {
      target.setItem(ACTIVE_SAVE_SLOT_KEY, '0');
    } catch {
      return { ok: false, reason: 'quota_or_write_error' };
    }
  }

  const removedEntries: Array<{ readonly key: string; readonly previous: string }> = [];
  try {
    for (const entry of presentEntries) {
      target.removeItem(entry.key);
      removedEntries.push(entry);
    }
  } catch {
    for (let i = removedEntries.length - 1; i >= 0; i -= 1) {
      const entry = removedEntries[i];
      if (entry === undefined) {
        continue;
      }
      try {
        target.setItem(entry.key, entry.previous);
      } catch {
        // Best-effort rollback under hostile storage errors.
      }
    }
    if (shouldResetActive) {
      try {
        if (activeRes.value === null) {
          target.removeItem(ACTIVE_SAVE_SLOT_KEY);
        } else {
          target.setItem(ACTIVE_SAVE_SLOT_KEY, activeRes.value);
        }
      } catch {
        // Best-effort rollback under hostile storage errors.
      }
    }
    return { ok: false, reason: 'quota_or_write_error' };
  }

  return {
    ok: true,
    slotId,
    removedKeys: removedEntries.map((entry) => entry.key),
    activeSlot: shouldResetActive ? 0 : currentActiveSlot,
  };
}

/**
 * Validates `targetSlot`, persists `ACTIVE_SAVE_SLOT_KEY`, and returns a slot-scoped
 * `StorageLike` adapter ready to pass into `./storage` persistence helpers.
 */
export function switchSaveSlot(
  targetSlot: SaveSlotId,
  storage?: StorageLike | null,
): SwitchSaveSlotResult {
  if (!isValidSaveSlotId(targetSlot)) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const target = resolveStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }
  const previousSlot = readActiveSaveSlotFromTarget(target);
  try {
    target.setItem(ACTIVE_SAVE_SLOT_KEY, String(targetSlot));
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
  return {
    ok: true,
    previousSlot,
    activeSlot: targetSlot,
    scopedStorage: buildSlotScopedStorage(target, targetSlot),
  };
}
