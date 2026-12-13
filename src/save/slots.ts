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
import { parseSettlementTxn } from './atomicStorage';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  loadMetaSave,
  loadRunSave,
  resolveDefaultStorage,
  resolveValidatedMetaKnownSets,
  resolveValidatedRunContentLookups,
  type LoadResult,
  type MetaSavePayload,
  type RunSavePayload,
  type StorageLike,
  type ValidatedMetaKnownSets,
  type ValidatedRunContentLookups,
} from './storage';

export const SAVE_SLOT_COUNT = 3 as const;

export type SaveSlotId = 0 | 1 | 2;

export const SAVE_SLOT_IDS: readonly SaveSlotId[] = Object.freeze([0, 1, 2] as const);

export const ACTIVE_SAVE_SLOT_KEY = 'nightcodex.activeSlot.v1' as const;
export const SAVE_STORAGE_SOFT_WARN_CHARS = 2_000_000 as const;
export const META_BACKUP_STORAGE_KEY = `${META_STORAGE_KEY}.bak` as const;
export const RUN_BACKUP_STORAGE_KEY = `${RUN_STORAGE_KEY}.bak` as const;
export const TXN_STORAGE_KEY = 'nightcodex.txn.v1' as const;
export const REPLAY_SLOT_STORAGE_KEY = 'nightcodex.replay.v1' as const;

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

export interface SaveSlotStorageUsage {
  readonly slotId: SaveSlotId;
  readonly metaChars: number;
  readonly runChars: number;
  readonly backupChars: number;
  readonly txnChars: number;
  readonly replayChars: number;
  readonly totalChars: number;
  readonly keyCount: number;
}

export interface SaveStorageUsageReport {
  readonly available: boolean;
  readonly activeSlotId: SaveSlotId;
  readonly activeSlotKeyChars: number;
  readonly slots: readonly SaveSlotStorageUsage[];
  readonly totalChars: number;
  readonly totalKeyCount: number;
}

export interface SaveSlotsWithUsageSnapshot {
  readonly slots: readonly SaveSlotSummary[];
  readonly usage: SaveStorageUsageReport;
}

export interface SaveSlotHealthDiagnostic {
  readonly slotId: SaveSlotId;
  readonly isActive: boolean;
  readonly status: SaveSlotStatus;
  readonly metaStatus: SaveSlotPartStatus;
  readonly runStatus: SaveSlotPartStatus;
  readonly hasMeta: boolean;
  readonly hasActiveRun: boolean;
  readonly hasShadowBackup: boolean;
  readonly hasPendingTxn: boolean;
  readonly hasReplaySidecar: boolean;
  readonly pactedSpeciesCount: number;
  readonly totalSpeciesCount: number;
  readonly bestFloor: number;
  readonly runsAttempted: number;
  readonly runsCompleted: number;
  readonly lastSavedAt: number | null;
  readonly totalChars: number;
  readonly replayChars: number;
  readonly keyCount: number;
}

export interface SaveHealthDiagnosticReport {
  readonly available: boolean;
  readonly activeSlotId: SaveSlotId;
  readonly nearStorageQuota: boolean;
  readonly totalChars: number;
  readonly totalKeyCount: number;
  readonly warnThresholdChars: number;
  readonly slots: readonly SaveSlotHealthDiagnostic[];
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

export type CrossTabStorageEventEffect =
  | { readonly kind: 'ignore' }
  | { readonly kind: 'active_slot_pointer_changed' }
  | { readonly kind: 'active_slot_mutated'; readonly key: string | null }
  | { readonly kind: 'other_slot_mutated'; readonly slotId: SaveSlotId; readonly key: string };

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

interface SlotReadOnlyContentContext {
  readonly invalidCustomContent: boolean;
  readonly validatedMetaKnown: ValidatedMetaKnownSets | null;
  readonly validatedRunLookups: ValidatedRunContentLookups | null;
  readonly defaultTotalSpecies: number;
}

function resolveSlotReadOnlyContentContext(content?: ContentPack): SlotReadOnlyContentContext {
  if (content === undefined || content === CONTENT_PACK) {
    return {
      invalidCustomContent: false,
      validatedMetaKnown: null,
      validatedRunLookups: null,
      defaultTotalSpecies: CONTENT_PACK.species.length,
    };
  }
  let validatedRunLookups: ValidatedRunContentLookups | null = null;
  let validatedMetaKnown: ValidatedMetaKnownSets | null = null;
  try {
    validatedRunLookups = resolveValidatedRunContentLookups(content);
    if (validatedRunLookups !== null) {
      validatedMetaKnown = resolveValidatedMetaKnownSets({ content });
    }
  } catch {
    validatedRunLookups = null;
    validatedMetaKnown = null;
  }
  if (validatedRunLookups === null || validatedMetaKnown === null) {
    return {
      invalidCustomContent: true,
      validatedMetaKnown: null,
      validatedRunLookups: null,
      defaultTotalSpecies: CONTENT_PACK.species.length,
    };
  }
  return {
    invalidCustomContent: false,
    validatedMetaKnown,
    validatedRunLookups,
    defaultTotalSpecies: validatedRunLookups.totalSpeciesCount,
  };
}

const MAX_META_SLOT_PAYLOAD_CHARS = 256 * 1024;
const MAX_RUN_SLOT_PAYLOAD_CHARS = 1024 * 1024;

function isBoundedBlankPayload(value: string | null, maxChars: number): boolean {
  return value === null || (value.length <= maxChars && value.trim().length === 0);
}

function loadMetaWithBackupReadOnly(
  storage: StorageLike,
  ctx: SlotReadOnlyContentContext,
  rawContent?: ContentPack,
): LoadResult<MetaSavePayload> {
  if (ctx.invalidCustomContent) {
    const prim = safeGetItem(storage, META_STORAGE_KEY);
    if (!prim.ok) {
      return { status: 'empty', reason: 'storage_unavailable' };
    }
    if (prim.value !== null && prim.value.length > MAX_META_SLOT_PAYLOAD_CHARS) {
      return { status: 'corrupted', reason: 'oversized_payload' };
    }
    const bak = safeGetItem(storage, META_BACKUP_STORAGE_KEY);
    if (
      isBoundedBlankPayload(prim.value, MAX_META_SLOT_PAYLOAD_CHARS) &&
      (!bak.ok || isBoundedBlankPayload(bak.value, MAX_META_SLOT_PAYLOAD_CHARS))
    ) {
      return { status: 'empty', reason: 'not_found' };
    }
    return safeLoadMetaSave(storage, { content: rawContent, healPrimaryOnRecovery: false });
  }
  return safeLoadMetaSave(storage, {
    healPrimaryOnRecovery: false,
    ...(ctx.validatedMetaKnown !== null ? { validatedKnown: ctx.validatedMetaKnown } : {}),
  });
}

function loadRunWithBackupReadOnly(
  storage: StorageLike,
  ctx: SlotReadOnlyContentContext,
  rawContent?: ContentPack,
): LoadResult<RunSavePayload> {
  if (ctx.invalidCustomContent) {
    const prim = safeGetItem(storage, RUN_STORAGE_KEY);
    if (!prim.ok) {
      return { status: 'empty', reason: 'storage_unavailable' };
    }
    if (prim.value !== null && prim.value.length > MAX_RUN_SLOT_PAYLOAD_CHARS) {
      return { status: 'corrupted', reason: 'oversized_payload' };
    }
    const bak = safeGetItem(storage, RUN_BACKUP_STORAGE_KEY);
    if (
      isBoundedBlankPayload(prim.value, MAX_RUN_SLOT_PAYLOAD_CHARS) &&
      (!bak.ok || isBoundedBlankPayload(bak.value, MAX_RUN_SLOT_PAYLOAD_CHARS))
    ) {
      return { status: 'empty', reason: 'not_found' };
    }
    return safeLoadRunSave(storage, {
      content: rawContent,
      healPrimaryOnRecovery: false,
      cleanupOnError: false,
    });
  }
  return safeLoadRunSave(storage, {
    healPrimaryOnRecovery: false,
    cleanupOnError: false,
    ...(ctx.validatedRunLookups !== null ? { validatedLookups: ctx.validatedRunLookups } : {}),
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
  options?: Parameters<typeof loadMetaSave>[1],
): LoadResult<MetaSavePayload> {
  try {
    return loadMetaSave(storage, options);
  } catch {
    return { status: 'corrupted', reason: 'invalid_content_pack' };
  }
}

function safeLoadRunSave(
  storage: StorageLike,
  options?: Parameters<typeof loadRunSave>[1],
): LoadResult<RunSavePayload> {
  try {
    return loadRunSave(storage, options);
  } catch {
    return { status: 'corrupted', reason: 'invalid_content_pack' };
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
  const content = options?.content;
  const contentCtx = resolveSlotReadOnlyContentContext(content);
  const defaultTotalSpecies = contentCtx.defaultTotalSpecies;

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

  return SAVE_SLOT_IDS.map((slotId): SaveSlotSummary => {
    const scoped = buildSlotScopedStorage(readOnlyTarget, slotId);
    const metaResult: LoadResult<MetaSavePayload> = loadMetaWithBackupReadOnly(
      scoped,
      contentCtx,
      content,
    );
    const runResult: LoadResult<RunSavePayload> = loadRunWithBackupReadOnly(
      scoped,
      contentCtx,
      content,
    );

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
  const target = resolveStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  const sourceKeys = getSlotStorageKeys(sourceSlot);
  const targetKeys = getSlotStorageKeys(targetSlot);
  const sourceReplayKey = resolveSlotStorageKey(sourceSlot, REPLAY_SLOT_STORAGE_KEY);
  const targetReplayKey = resolveSlotStorageKey(targetSlot, REPLAY_SLOT_STORAGE_KEY);

  const rawSourceMetaRes = safeGetItem(target, sourceKeys.metaKey);
  const rawSourceMetaBakRes = safeGetItem(target, sourceKeys.metaBackupKey);
  const rawSourceRunRes = safeGetItem(target, sourceKeys.runKey);
  const rawSourceRunBakRes = safeGetItem(target, sourceKeys.runBackupKey);
  const rawSourceTxnRes = safeGetItem(target, sourceKeys.txnKey);
  const rawSourceReplayRes = safeGetItem(target, sourceReplayKey);
  if (
    !rawSourceMetaRes.ok ||
    !rawSourceMetaBakRes.ok ||
    !rawSourceRunRes.ok ||
    !rawSourceRunBakRes.ok ||
    !rawSourceTxnRes.ok ||
    !rawSourceReplayRes.ok
  ) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  // Fail closed when the source slot has an active, future-version, or corrupt/unrecovered
  // settlement transaction journal so cloning can never produce a double-settlement slot.
  const sourceTxnResult = parseSettlementTxn(rawSourceTxnRes.value);
  if (sourceTxnResult.status !== 'empty') {
    return { ok: false, reason: 'source_unreadable' };
  }

  const content = options?.content;
  const contentCtx = resolveSlotReadOnlyContentContext(content);
  const snapshotProxy = createSlotSnapshotProxy(
    rawSourceMetaRes.value,
    rawSourceMetaBakRes.value,
    rawSourceRunRes.value,
    rawSourceRunBakRes.value,
  );
  const sourceMetaResult = loadMetaWithBackupReadOnly(snapshotProxy, contentCtx, content);
  const sourceRunResult = loadRunWithBackupReadOnly(snapshotProxy, contentCtx, content);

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
      ? sourceMetaResult.recoveredFromBackup === true
        ? rawSourceMetaBakRes.value
        : rawSourceMetaRes.value
      : null;
  const rawSourceRun =
    sourceRunResult.status === 'ok'
      ? sourceRunResult.recoveredFromBackup === true
        ? rawSourceRunBakRes.value
        : rawSourceRunRes.value
      : null;
  if (rawSourceMeta === null && rawSourceRun === null) {
    return { ok: false, reason: 'source_empty' };
  }

  // When the source run had to be recovered from `run.v1.bak`, skip copying `sourceReplayKey`
  // because the sidecar corresponds to the torn/newer primary rather than the recovered shadow.
  const rawSourceReplay =
    rawSourceRun !== null &&
    sourceRunResult.status === 'ok' &&
    sourceRunResult.recoveredFromBackup !== true
      ? rawSourceReplayRes.value
      : null;

  const prevTargetMetaRes = safeGetItem(target, targetKeys.metaKey);
  const prevTargetRunRes = safeGetItem(target, targetKeys.runKey);
  const prevTargetMetaBakRes = safeGetItem(target, targetKeys.metaBackupKey);
  const prevTargetRunBakRes = safeGetItem(target, targetKeys.runBackupKey);
  const prevTargetTxnRes = safeGetItem(target, targetKeys.txnKey);
  const prevTargetReplayRes = safeGetItem(target, targetReplayKey);
  if (
    !prevTargetMetaRes.ok ||
    !prevTargetRunRes.ok ||
    !prevTargetMetaBakRes.ok ||
    !prevTargetRunBakRes.ok ||
    !prevTargetTxnRes.ok ||
    !prevTargetReplayRes.ok
  ) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  const targetHasData =
    prevTargetMetaRes.value !== null ||
    prevTargetRunRes.value !== null ||
    prevTargetMetaBakRes.value !== null ||
    prevTargetRunBakRes.value !== null ||
    prevTargetTxnRes.value !== null;

  if (targetHasData && options?.overwrite !== true) {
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
    if (prevTargetReplayRes.value !== null && prevTargetReplayRes.value !== rawSourceReplay) {
      rollbackEntries.push({
        key: targetReplayKey,
        previous: prevTargetReplayRes.value,
      });
      target.removeItem(targetReplayKey);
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

  // Optional replay sidecar copy runs best-effort AFTER durable meta/run commit so replay quota
  // limits never block a save-slot copy; any stale target replay was already cleared above.
  if (rawSourceReplay !== null && prevTargetReplayRes.value !== rawSourceReplay) {
    try {
      target.setItem(targetReplayKey, rawSourceReplay);
    } catch {
      try {
        target.removeItem(targetReplayKey);
      } catch {
        // Best-effort cleanup if storage threw after a torn write.
      }
    }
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
 * Deletes all present physical keys (`meta`, `run`, `meta.bak`, `run.bak`, `txn`, and optional
 * slot-scoped `replay.v1`) belonging to `slotId`.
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
  const target = resolveStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  const keys = getSlotStorageKeys(slotId);
  const replayKey = resolveSlotStorageKey(slotId, REPLAY_SLOT_STORAGE_KEY);
  // Crash-safe deletion order: remove `txn`, `.bak` shadows, and optional `replay.v1` BEFORE
  // primaries so a crash mid-delete can NEVER leave a deleted primary alongside a lingering
  // `.bak`, `txn`, or orphaned replay log.
  const candidateKeys: readonly string[] = [
    keys.txnKey,
    keys.metaBackupKey,
    keys.runBackupKey,
    replayKey,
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
    options?.resetActiveToDefault === true && currentActiveSlot === slotId && slotId !== 0;

  const rollbackActiveSlot = (): void => {
    if (!shouldResetActive) {
      return;
    }
    try {
      const current = safeGetItem(target, ACTIVE_SAVE_SLOT_KEY);
      if (current.ok && current.value === activeRes.value) {
        return;
      }
      if (activeRes.value === null) {
        target.removeItem(ACTIVE_SAVE_SLOT_KEY);
      } else {
        target.setItem(ACTIVE_SAVE_SLOT_KEY, activeRes.value);
      }
    } catch {
      // Best-effort rollback under hostile storage errors.
    }
  };

  if (shouldResetActive) {
    try {
      target.setItem(ACTIVE_SAVE_SLOT_KEY, '0');
    } catch {
      rollbackActiveSlot();
      return { ok: false, reason: 'quota_or_write_error' };
    }
  }

  const removedEntries: Array<{ readonly key: string; readonly previous: string }> = [];
  try {
    for (const entry of presentEntries) {
      // Record BEFORE `removeItem` so even a torn delete (deletes then throws) is restored on rollback.
      removedEntries.push(entry);
      target.removeItem(entry.key);
    }
  } catch {
    for (let i = removedEntries.length - 1; i >= 0; i -= 1) {
      const entry = removedEntries[i];
      if (entry === undefined) {
        continue;
      }
      try {
        const current = safeGetItem(target, entry.key);
        if (current.ok && current.value === entry.previous) {
          continue;
        }
        target.setItem(entry.key, entry.previous);
      } catch {
        // Best-effort rollback under hostile storage errors.
      }
    }
    rollbackActiveSlot();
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

function buildEmptySlotStorageUsage(slotId: SaveSlotId): SaveSlotStorageUsage {
  return {
    slotId,
    metaChars: 0,
    runChars: 0,
    backupChars: 0,
    txnChars: 0,
    replayChars: 0,
    totalChars: 0,
    keyCount: 0,
  };
}

/**
 * Strictly read-only diagnostic helper measuring exact UTF-16 character counts and
 * present key counts across all 3 save slots (primary, `.bak`, `txn`, and `replay.v1`)
 * plus `ACTIVE_SAVE_SLOT_KEY`.
 *
 * Uses only `StorageLike.getItem`, never writes or deletes any key, and fails closed
 * with `{ available: false }` on unavailable or throwing storage.
 */
export function measureSaveSlotStorageUsage(
  storage?: StorageLike | null,
): SaveStorageUsageReport {
  const unavailable = (): SaveStorageUsageReport => ({
    available: false,
    activeSlotId: 0,
    activeSlotKeyChars: 0,
    slots: SAVE_SLOT_IDS.map(buildEmptySlotStorageUsage),
    totalChars: 0,
    totalKeyCount: 0,
  });

  const target = resolveStorage(storage);
  if (target === null) {
    return unavailable();
  }

  const activeRes = safeGetItem(target, ACTIVE_SAVE_SLOT_KEY);
  if (!activeRes.ok) {
    return unavailable();
  }
  const activeSlotId = parseActiveSaveSlotRaw(activeRes.value);
  const activeSlotKeyChars = activeRes.value !== null ? activeRes.value.length : 0;
  let totalChars = activeSlotKeyChars;
  let totalKeyCount = activeRes.value !== null ? 1 : 0;

  const slots: SaveSlotStorageUsage[] = [];
  for (let i = 0; i < SAVE_SLOT_IDS.length; i += 1) {
    const slotId = SAVE_SLOT_IDS[i]!;
    const keys = getSlotStorageKeys(slotId);
    const replayKey = resolveSlotStorageKey(slotId, REPLAY_SLOT_STORAGE_KEY);

    const metaRes = safeGetItem(target, keys.metaKey);
    const runRes = safeGetItem(target, keys.runKey);
    const metaBakRes = safeGetItem(target, keys.metaBackupKey);
    const runBakRes = safeGetItem(target, keys.runBackupKey);
    const txnRes = safeGetItem(target, keys.txnKey);
    const replayRes = safeGetItem(target, replayKey);
    if (
      !metaRes.ok ||
      !runRes.ok ||
      !metaBakRes.ok ||
      !runBakRes.ok ||
      !txnRes.ok ||
      !replayRes.ok
    ) {
      return unavailable();
    }

    const metaChars = metaRes.value !== null ? metaRes.value.length : 0;
    const runChars = runRes.value !== null ? runRes.value.length : 0;
    const backupChars =
      (metaBakRes.value !== null ? metaBakRes.value.length : 0) +
      (runBakRes.value !== null ? runBakRes.value.length : 0);
    const txnChars = txnRes.value !== null ? txnRes.value.length : 0;
    const replayChars = replayRes.value !== null ? replayRes.value.length : 0;
    const slotTotal = metaChars + runChars + backupChars + txnChars + replayChars;
    const keyCount =
      (metaRes.value !== null ? 1 : 0) +
      (runRes.value !== null ? 1 : 0) +
      (metaBakRes.value !== null ? 1 : 0) +
      (runBakRes.value !== null ? 1 : 0) +
      (txnRes.value !== null ? 1 : 0) +
      (replayRes.value !== null ? 1 : 0);

    slots.push({
      slotId,
      metaChars,
      runChars,
      backupChars,
      txnChars,
      replayChars,
      totalChars: slotTotal,
      keyCount,
    });
    totalChars += slotTotal;
    totalKeyCount += keyCount;
  }

  return {
    available: true,
    activeSlotId,
    activeSlotKeyChars,
    slots,
    totalChars,
    totalKeyCount,
  };
}

function buildUnavailableSlotHealthDiagnostic(
  slotId: SaveSlotId,
  totalSpeciesCount: number,
): SaveSlotHealthDiagnostic {
  return {
    slotId,
    isActive: slotId === 0,
    status: 'storage_unavailable',
    metaStatus: 'storage_unavailable',
    runStatus: 'storage_unavailable',
    hasMeta: false,
    hasActiveRun: false,
    hasShadowBackup: false,
    hasPendingTxn: false,
    hasReplaySidecar: false,
    pactedSpeciesCount: 0,
    totalSpeciesCount,
    bestFloor: 0,
    runsAttempted: 0,
    runsCompleted: 0,
    lastSavedAt: null,
    totalChars: 0,
    replayChars: 0,
    keyCount: 0,
  };
}

function createSinglePassReadOnlyStorageProxy(target: StorageLike): StorageLike {
  const cache = new Map<
    string,
    { readonly ok: true; readonly value: string | null } | { readonly ok: false; readonly error: unknown }
  >();
  return {
    getItem(key: string): string | null {
      const cached = cache.get(key);
      if (cached !== undefined) {
        if (cached.ok) {
          return cached.value;
        }
        throw cached.error;
      }
      try {
        const raw: unknown = target.getItem(key);
        const value = typeof raw === 'string' ? raw : null;
        cache.set(key, { ok: true, value });
        return value;
      } catch (err) {
        cache.set(key, { ok: false, error: err });
        throw err;
      }
    },
    setItem(): void {
      throw new Error('Read-only diagnostic storage proxy');
    },
    removeItem(): void {
      throw new Error('Read-only diagnostic storage proxy');
    },
  };
}

/**
 * Strictly read-only single-pass diagnostic snapshot combining save slot summaries (`listSaveSlots`)
 * and storage usage footprint (`measureSaveSlotStorageUsage`) in <= 19 `getItem` calls total
 * (0 writes/deletes), guaranteeing atomic consistency between activeSlotId / isActive and
 * failing closed cleanly on null/throwing storage or hostile options.content.
 */
export function inspectSaveSlotsWithUsage(
  storage?: StorageLike | null,
  options?: ListSaveSlotsOptions,
): SaveSlotsWithUsageSnapshot {
  const unavailable = (): SaveSlotsWithUsageSnapshot => ({
    slots: listSaveSlots(null, options),
    usage: measureSaveSlotStorageUsage(null),
  });

  try {
    const target = resolveStorage(storage);
    if (target === null) {
      return unavailable();
    }
    const snapshotStorage = createSinglePassReadOnlyStorageProxy(target);
    const usage = measureSaveSlotStorageUsage(snapshotStorage);
    if (!usage.available) {
      return unavailable();
    }
    const slots = listSaveSlots(snapshotStorage, options);
    if (slots.some((s) => s.status === 'storage_unavailable')) {
      return unavailable();
    }
    return { slots, usage };
  } catch {
    return unavailable();
  }
}

/**
 * Strictly read-only diagnostic snapshot combining 3-slot semantic health (`listSaveSlots`)
 * and physical footprint (`measureSaveSlotStorageUsage`) in a single storage read pass
 * without exposing raw storage payloads.
 *
 * Performs zero writes or deletes, caches each key read once so active-slot metadata and
 * per-slot statuses stay mutually consistent, and fails closed with `{ available: false }`
 * on unavailable or throwing storage.
 */
export function buildSaveHealthDiagnosticReport(
  storage?: StorageLike | null,
  options?: ListSaveSlotsOptions,
): SaveHealthDiagnosticReport {
  let fallbackSpeciesCount = CONTENT_PACK.species.length;
  try {
    const contentPack = options?.content;
    if (
      contentPack !== undefined &&
      contentPack !== null &&
      Array.isArray(contentPack.species) &&
      contentPack.species.length > 0
    ) {
      fallbackSpeciesCount = contentPack.species.length;
    }
  } catch {
    fallbackSpeciesCount = CONTENT_PACK.species.length;
  }
  const unavailable = (): SaveHealthDiagnosticReport => ({
    available: false,
    activeSlotId: 0,
    nearStorageQuota: false,
    totalChars: 0,
    totalKeyCount: 0,
    warnThresholdChars: SAVE_STORAGE_SOFT_WARN_CHARS,
    slots: SAVE_SLOT_IDS.map((slotId) =>
      buildUnavailableSlotHealthDiagnostic(slotId, fallbackSpeciesCount),
    ),
  });

  const target = resolveStorage(storage);
  if (target === null) {
    return unavailable();
  }

  const snapshotStorage = createSinglePassReadOnlyStorageProxy(target);
  const usage = measureSaveSlotStorageUsage(snapshotStorage);
  if (!usage.available) {
    return unavailable();
  }

  const summaries = listSaveSlots(snapshotStorage, options);
  if (summaries.some((s) => s.status === 'storage_unavailable')) {
    return unavailable();
  }

  const usageBySlotId = new Map<SaveSlotId, SaveSlotStorageUsage>();
  for (let i = 0; i < usage.slots.length; i += 1) {
    const u = usage.slots[i];
    if (u !== undefined) {
      usageBySlotId.set(u.slotId, u);
    }
  }

  const slots: SaveSlotHealthDiagnostic[] = [];
  for (let i = 0; i < SAVE_SLOT_IDS.length; i += 1) {
    const slotId = SAVE_SLOT_IDS[i]!;
    const s = summaries.find((item) => item.slotId === slotId);
    const u = usageBySlotId.get(slotId) ?? buildEmptySlotStorageUsage(slotId);
    if (s === undefined) {
      slots.push(buildUnavailableSlotHealthDiagnostic(slotId, fallbackSpeciesCount));
      continue;
    }
    slots.push({
      slotId,
      isActive: slotId === usage.activeSlotId,
      status: s.status,
      metaStatus: s.metaStatus,
      runStatus: s.runStatus,
      hasMeta: s.hasMeta,
      hasActiveRun: s.hasActiveRun,
      hasShadowBackup: u.backupChars > 0,
      hasPendingTxn: u.txnChars > 0,
      hasReplaySidecar: u.replayChars > 0,
      pactedSpeciesCount: s.pactedSpeciesCount,
      totalSpeciesCount: s.totalSpeciesCount,
      bestFloor: s.bestFloor,
      runsAttempted: s.runsAttempted,
      runsCompleted: s.runsCompleted,
      lastSavedAt: s.lastSavedAt,
      totalChars: u.totalChars,
      replayChars: u.replayChars,
      keyCount: u.keyCount,
    });
  }

  return {
    available: true,
    activeSlotId: usage.activeSlotId,
    nearStorageQuota: usage.totalChars >= SAVE_STORAGE_SOFT_WARN_CHARS,
    totalChars: usage.totalChars,
    totalKeyCount: usage.totalKeyCount,
    warnThresholdChars: SAVE_STORAGE_SOFT_WARN_CHARS,
    slots,
  };
}

function safeDiagnosticNonNegInt(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function formatDiagnosticChars(chars: number): string {
  if (typeof chars !== 'number' || !Number.isFinite(chars) || chars <= 0) {
    return '0 B';
  }
  const safe = Math.floor(chars);
  if (safe < 1024) {
    return `${safe} B`;
  }
  if (safe < 1024 * 1024) {
    return `${(safe / 1024).toFixed(1)} KiB`;
  }
  return `${(safe / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatDiagnosticStatusLabel(status: SaveSlotStatus): string {
  if (status === 'ok') return '正常';
  if (status === 'empty') return '空槽';
  if (status === 'corrupted') return '异常';
  if (status === 'version_mismatch') return '高版本锁';
  return '存储不可用';
}

/**
 * Formats a `SaveHealthDiagnosticReport` into a deterministic, human-readable multi-line text
 * snapshot suitable for clipboard export or troubleshooting logs (never includes raw payloads).
 */
export function formatSaveHealthDiagnosticText(report: SaveHealthDiagnosticReport): string {
  if (report == null || typeof report !== 'object' || report.available !== true) {
    return 'Nightcodex 存档诊断 | 状态: 本地存储不可用';
  }
  const safeActiveSlotId: SaveSlotId = isValidSaveSlotId(report.activeSlotId)
    ? report.activeSlotId
    : 0;
  const safeTotalKeys = safeDiagnosticNonNegInt(report.totalKeyCount);
  const quotaLabel = report.nearStorageQuota === true ? '偏高（建议备份/清理）' : '正常';
  const lines: string[] = [
    `Nightcodex 存档诊断 | 活跃档位: ${safeActiveSlotId + 1} | 总占用: ${formatDiagnosticChars(report.totalChars)} (${safeTotalKeys} 项) | 配额状态: ${quotaLabel}`,
  ];
  const rawSlots = Array.isArray(report.slots) ? report.slots : [];
  for (let i = 0; i < rawSlots.length; i += 1) {
    const s = rawSlots[i];
    if (s == null || typeof s !== 'object') {
      continue;
    }
    const safeSlotId = isValidSaveSlotId(s.slotId) ? s.slotId : i;
    const flags: string[] = [];
    if (s.hasMeta === true) flags.push('meta');
    if (s.hasActiveRun === true) flags.push('run');
    if (s.hasShadowBackup === true) flags.push('.bak');
    if (s.hasPendingTxn === true) flags.push('txn');
    if (s.hasReplaySidecar === true) flags.push(`replay(${formatDiagnosticChars(s.replayChars)})`);
    const flagPart = flags.length > 0 ? flags.join(',') : 'none';
    const activeMark = s.isActive === true ? '*' : ' ';
    const metaStatus = typeof s.metaStatus === 'string' ? s.metaStatus : 'storage_unavailable';
    const runStatus = typeof s.runStatus === 'string' ? s.runStatus : 'storage_unavailable';
    lines.push(
      `[${activeMark}] 档位 ${safeSlotId + 1}: ${formatDiagnosticStatusLabel(s.status)} | meta=${metaStatus} run=${runStatus} | 兽谱 ${safeDiagnosticNonNegInt(s.pactedSpeciesCount)}/${safeDiagnosticNonNegInt(s.totalSpeciesCount)} · 最高第${safeDiagnosticNonNegInt(s.bestFloor)}层 · ${safeDiagnosticNonNegInt(s.runsCompleted)}/${safeDiagnosticNonNegInt(s.runsAttempted)}局 | ${formatDiagnosticChars(s.totalChars)} (${safeDiagnosticNonNegInt(s.keyCount)}项) [${flagPart}]`,
    );
  }
  return lines.join('\n');
}

const SLOT_STORAGE_KEY_OWNER_MAP: ReadonlyMap<string, SaveSlotId> = (() => {
  const map = new Map<string, SaveSlotId>();
  for (let i = 0; i < SAVE_SLOT_IDS.length; i += 1) {
    const slotId = SAVE_SLOT_IDS[i]!;
    const keys = SLOT_STORAGE_KEYS_MAP.get(slotId)!;
    map.set(keys.metaKey, slotId);
    map.set(keys.runKey, slotId);
    map.set(keys.metaBackupKey, slotId);
    map.set(keys.runBackupKey, slotId);
    map.set(keys.txnKey, slotId);
    map.set(resolveSlotStorageKey(slotId, REPLAY_SLOT_STORAGE_KEY), slotId);
  }
  return map;
})();

/**
 * Classifies a cross-tab storage event key against the currently active save slot.
 * Pure, deterministic, and zero-DOM: safely ignores unrelated keys and `undefined`/empty keys,
 * treats `null` (`clear()`) or any key of the active slot as `active_slot_mutated`,
 * and distinguishes non-active slot mutations and active-slot pointer changes.
 */
export function classifyCrossTabStorageEvent(
  key: string | null | undefined,
  activeSlotId: SaveSlotId,
): CrossTabStorageEventEffect {
  const safeActiveSlot: SaveSlotId = isValidSaveSlotId(activeSlotId) ? activeSlotId : 0;
  if (key === null) {
    return { kind: 'active_slot_mutated', key: null };
  }
  if (typeof key !== 'string' || key.length === 0) {
    return { kind: 'ignore' };
  }
  if (key === ACTIVE_SAVE_SLOT_KEY) {
    return { kind: 'active_slot_pointer_changed' };
  }
  const ownerSlotId = SLOT_STORAGE_KEY_OWNER_MAP.get(key);
  if (ownerSlotId === undefined) {
    return { kind: 'ignore' };
  }
  if (ownerSlotId === safeActiveSlot) {
    return { kind: 'active_slot_mutated', key };
  }
  return { kind: 'other_slot_mutated', slotId: ownerSlotId, key };
}
