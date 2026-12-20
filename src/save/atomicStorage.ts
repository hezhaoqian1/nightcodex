/**
 * Atomic shadow-backup persistence & crash-safe idempotent settlement transaction log
 * for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Strict leaf module of `src/save/**`: ZERO local imports, ZERO host-runtime-only APIs,
 *   ZERO non-deterministic PRNG or locale-dependent string collation calls; 100% browser-safe
 *   pure TypeScript.
 * - Structurally compatible with `StorageLike` (`getItem`, `setItem`, `removeItem`).
 * - Provides three orthogonal crash-safety primitives:
 *   1. `atomicWriteWithShadowBackup`: rotate-only-on-overwrite `.bak` shadow backup
 *      with safe quota reclamation (never writes `.bak` into an empty slot, never
 *      rotates an invalid primary over a valid `.bak`, never destroys the sole intact
 *      copy on a torn write).
 *   2. `loadWithShadowBackupFallback`: strict allowlist `.bak` fallback coordinator
 *      (recovers ONLY from torn/unparseable JSON or missing/blank primary; NEVER falls
 *      back on `version_mismatch`, `terminal`, or tamper/semantic rejections) +
 *      best-effort primary self-healing.
 *   3. `nightcodex.txn.v1` settlement write-ahead log (`executeTransactionalSettlement`
 *      + `recoverPendingSettlementTxn`): eliminates both settlement crash windows
 *      (post-meta / pre-run-delete duplicate settlement, and quota-driven premature
 *      run deletion) with idempotent boot recovery.
 */

export const BACKUP_KEY_SUFFIX = '.bak' as const;
export const SETTLEMENT_TXN_STORAGE_KEY = 'nightcodex.txn.v1' as const;
export const SETTLEMENT_TXN_SCHEMA_VERSION = 1 as const;

export const MAX_PENDING_META_PAYLOAD_CHARS = 256 * 1024;
export const MAX_SETTLEMENT_TXN_CHARS = 512 * 1024;
const MAX_BASIC_JSON_OBJECT_CHARS = 1024 * 1024;
const MAX_SAFE_JSON_SCAN_DEPTH = 32;
const MAX_HASH_TOKEN_LEN = 128;

const TXN_ID_HEX_REGEX = /^[0-9a-f]{16}$/;
const HASH_TOKEN_REGEX = /^[a-zA-Z0-9:._-]{1,128}$/;

const VALID_SETTLEMENT_TXN_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'txnId',
  'runStateHash',
  'metaHashBefore',
  'metaHashAfter',
  'phase',
  'createdAt',
  'pendingMetaPayload',
]);

const RECOVERABLE_CORRUPTION_REASONS: ReadonlySet<string> = new Set([
  'invalid_json',
  'non_object_payload',
]);

export interface AtomicStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PROP_READ_FAILED = Symbol('atomic_prop_read_failed');

function isNonArrayObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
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

function isAtomicStorageLike(candidate: unknown): candidate is AtomicStorageLike {
  try {
    return (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as AtomicStorageLike).getItem === 'function' &&
      typeof (candidate as AtomicStorageLike).setItem === 'function' &&
      typeof (candidate as AtomicStorageLike).removeItem === 'function'
    );
  } catch {
    return false;
  }
}

export function getBackupStorageKey(primaryKey: string): string {
  if (typeof primaryKey !== 'string' || primaryKey.length === 0) {
    return '';
  }
  return `${primaryKey}${BACKUP_KEY_SUFFIX}`;
}

// ---------------------------------------------------------------------------
// Low-Level Safe Storage & Structural Guards (Leaf-Only, Zero Imports)
// ---------------------------------------------------------------------------

export interface SafeStorageReadResult {
  readonly ok: boolean;
  readonly value: string | null;
}

export function safeGetStorageItem(
  storage: AtomicStorageLike,
  key: string,
): SafeStorageReadResult {
  try {
    const raw: unknown = storage.getItem(key);
    return { ok: true, value: typeof raw === 'string' ? raw : null };
  } catch {
    return { ok: false, value: null };
  }
}

export function safeSetStorageItem(
  storage: AtomicStorageLike,
  key: string,
  value: string,
): boolean {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeRemoveStorageItem(storage: AtomicStorageLike, key: string): boolean {
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function containsUnsafeOwnKey(value: unknown, depth = 0): boolean {
  if (depth > MAX_SAFE_JSON_SCAN_DEPTH) {
    return true;
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (containsUnsafeOwnKey(value[i], depth + 1)) {
        return true;
      }
    }
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(value, '__proto__') ||
    Object.prototype.hasOwnProperty.call(value, 'constructor') ||
    Object.prototype.hasOwnProperty.call(value, 'prototype')
  ) {
    return true;
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (isUnsafeKey(key)) {
      return true;
    }
    if (containsUnsafeOwnKey((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i += 1) {
    if (!allowed.has(keys[i]!)) {
      return false;
    }
  }
  return true;
}

function isSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0);
}

function isNonNegSafeInt(value: unknown): value is number {
  return isSafeInt(value) && value >= 0;
}

function isValidHashToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_HASH_TOKEN_LEN &&
    HASH_TOKEN_REGEX.test(value) &&
    !isUnsafeKey(value)
  );
}

function isValidStorageKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= 256 &&
    key.trim().length > 0 &&
    !isUnsafeKey(key)
  );
}

function areSettlementKeysValidAndDistinct(
  metaKey: unknown,
  runKey: unknown,
  txnKey: unknown,
): boolean {
  if (!isValidStorageKey(metaKey) || !isValidStorageKey(runKey) || !isValidStorageKey(txnKey)) {
    return false;
  }
  const keySet = new Set<string>([
    metaKey,
    getBackupStorageKey(metaKey),
    runKey,
    getBackupStorageKey(runKey),
    txnKey,
  ]);
  return keySet.size === 5;
}

function safeCallValidator(validator: (raw: string) => boolean, raw: string): boolean {
  try {
    return validator(raw) === true;
  } catch {
    return false;
  }
}

function isBasicValidJsonObjectPayload(
  raw: string,
  maxChars: number = MAX_BASIC_JSON_OBJECT_CHARS,
): boolean {
  if (raw.length === 0 || raw.length > maxChars || raw.trim().length === 0) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return false;
  }
  return isPlainObject(parsed) && !containsUnsafeOwnKey(parsed);
}

function isPrimaryPayloadTorn(
  storage: AtomicStorageLike,
  primaryKey: string,
  preExisting: string | null,
  nextPayload: string,
  validateExisting?: (raw: string) => boolean,
): boolean {
  const nowRead = safeGetStorageItem(storage, primaryKey);
  if (!nowRead.ok) {
    return false;
  }
  const nowVal = nowRead.value;
  if (nowVal === preExisting || nowVal === nextPayload) {
    return false;
  }
  const preExistingNonEmpty =
    preExisting !== null &&
    preExisting.length > 0 &&
    (preExisting.length > MAX_BASIC_JSON_OBJECT_CHARS || preExisting.trim().length > 0);
  if (nowVal === null || nowVal.length === 0) {
    return preExistingNonEmpty;
  }
  if (nowVal.length > MAX_BASIC_JSON_OBJECT_CHARS) {
    return true;
  }
  if (nowVal.trim().length === 0) {
    return preExistingNonEmpty;
  }
  const validator = validateExisting ?? isBasicValidJsonObjectPayload;
  return !safeCallValidator(validator, nowVal);
}

function ensureBackupKeyAbsent(storage: AtomicStorageLike, primaryKey: string): boolean {
  const backupKey = getBackupStorageKey(primaryKey);
  const backupRead = safeGetStorageItem(storage, backupKey);
  if (!backupRead.ok) {
    return false;
  }
  if (backupRead.value === null) {
    return true;
  }
  return safeRemoveStorageItem(storage, backupKey);
}

// ---------------------------------------------------------------------------
// 1. Rotate-Only-On-Overwrite Atomic Write Engine
// ---------------------------------------------------------------------------

export interface AtomicWriteOptions {
  readonly storage: AtomicStorageLike | null | undefined;
  readonly primaryKey: string;
  readonly nextPayload: string;
  readonly validateExistingPrimary?: (raw: string) => boolean;
  readonly reclaimBackupOnQuota?: boolean;
}

export type AtomicWriteResult =
  | {
      readonly ok: true;
      readonly rotatedBackup: boolean;
      readonly reclaimedBackupOnQuota?: true;
    }
  | {
      readonly ok: false;
      readonly reason: 'unavailable' | 'quota_or_write_error';
      readonly preservedExistingPrimary: boolean;
    };

export function atomicWriteWithShadowBackup(options: AtomicWriteOptions): AtomicWriteResult {
  if (!isNonArrayObject(options)) {
    return {
      ok: false,
      reason: 'unavailable',
      preservedExistingPrimary: false,
    };
  }
  const storage = safeReadProp(options, 'storage');
  const primaryKey = safeReadProp(options, 'primaryKey');
  const nextPayload = safeReadProp(options, 'nextPayload');
  const validateExistingPrimaryRaw = safeReadProp(options, 'validateExistingPrimary');
  const reclaimBackupOnQuotaRaw = safeReadProp(options, 'reclaimBackupOnQuota');

  if (
    storage === PROP_READ_FAILED ||
    primaryKey === PROP_READ_FAILED ||
    nextPayload === PROP_READ_FAILED ||
    validateExistingPrimaryRaw === PROP_READ_FAILED ||
    reclaimBackupOnQuotaRaw === PROP_READ_FAILED ||
    (validateExistingPrimaryRaw !== undefined && typeof validateExistingPrimaryRaw !== 'function') ||
    !isAtomicStorageLike(storage) ||
    !isValidStorageKey(primaryKey) ||
    typeof nextPayload !== 'string'
  ) {
    return {
      ok: false,
      reason: 'unavailable',
      preservedExistingPrimary: false,
    };
  }

  const validateExistingPrimary = validateExistingPrimaryRaw as ((raw: string) => boolean) | undefined;
  const backupKey = getBackupStorageKey(primaryKey);
  const reclaimBackupOnQuota = reclaimBackupOnQuotaRaw !== false;
  const effectiveValidator = validateExistingPrimary ?? isBasicValidJsonObjectPayload;

  const existingRead = safeGetStorageItem(storage, primaryKey);
  const existingPrimary = existingRead.ok ? existingRead.value : null;

  // Contract #1: First write into an empty slot MUST NOT create `.bak`.
  // Enforce size cap BEFORE `.trim()` and validator invocation so oversized whitespace
  // bombs cannot trigger expensive trims or rotate into `.bak`.
  const existingPrimaryValid =
    existingPrimary !== null &&
    existingPrimary.length > 0 &&
    existingPrimary.length <= MAX_BASIC_JSON_OBJECT_CHARS &&
    existingPrimary.trim().length > 0 &&
    safeCallValidator(effectiveValidator, existingPrimary);

  // Contract #2: Rotate ONLY when overwriting a distinct valid primary payload.
  // Never rotate an invalid/corrupted primary over an older valid `.bak`.
  let rotatedBackup = false;
  if (existingPrimaryValid && existingPrimary !== nextPayload) {
    rotatedBackup = safeSetStorageItem(storage, backupKey, existingPrimary);
  }

  // Primary write attempt
  if (safeSetStorageItem(storage, primaryKey, nextPayload)) {
    return {
      ok: true,
      rotatedBackup,
    };
  }

  // Primary write failed. Inspect whether `primaryKey` stayed intact (atomic quota error)
  // vs was mutated/torn before throwing.
  const afterFailPrimaryRead = safeGetStorageItem(storage, primaryKey);
  const primaryStillIntact =
    existingPrimaryValid &&
    afterFailPrimaryRead.ok &&
    afterFailPrimaryRead.value === existingPrimary;

  // Safe quota reclamation:
  // ONLY remove `.bak` to retry primary write if we will NOT destroy the sole intact copy:
  //   (a) `primaryStillIntact && existingPrimaryValid` -> primary itself still holds the
  //       valid existing payload, so reclaiming `.bak` cannot lose `existingPrimary`, OR
  //   (b) `.bak` itself fails `effectiveValidator` (corrupt garbage occupying quota).
  // If `primaryKey` was torn or empty while `.bak` holds a valid fallback, NEVER delete `.bak`!
  if (reclaimBackupOnQuota) {
    const backupRead = safeGetStorageItem(storage, backupKey);
    const backupExists = backupRead.ok && backupRead.value !== null;
    if (backupExists) {
      const backupRaw = backupRead.value!;
      const backupIsCorruptGarbage =
        backupRaw.length === 0 ||
        backupRaw.length > MAX_BASIC_JSON_OBJECT_CHARS ||
        backupRaw.trim().length === 0 ||
        !safeCallValidator(effectiveValidator, backupRaw);
      const safeToReclaimBackup =
        (primaryStillIntact && existingPrimaryValid) || backupIsCorruptGarbage;

      if (safeToReclaimBackup && safeRemoveStorageItem(storage, backupKey)) {
        if (safeSetStorageItem(storage, primaryKey, nextPayload)) {
          return {
            ok: true,
            rotatedBackup: false,
            reclaimedBackupOnQuota: true,
          };
        }
        // Retry still failed: re-evaluate whether existing primary survived.
        const afterRetryPrimaryRead = safeGetStorageItem(storage, primaryKey);
        const preservedAfterRetry =
          existingPrimaryValid &&
          afterRetryPrimaryRead.ok &&
          afterRetryPrimaryRead.value === existingPrimary;
        return {
          ok: false,
          reason: 'quota_or_write_error',
          preservedExistingPrimary: preservedAfterRetry,
        };
      }
    }
  }

  // Verify whether valid `existingPrimary` is still preserved in primary OR in `.bak`.
  let backupHoldsExisting = false;
  if (existingPrimaryValid && rotatedBackup) {
    const backupCheck = safeGetStorageItem(storage, backupKey);
    backupHoldsExisting = backupCheck.ok && backupCheck.value === existingPrimary;
  }

  return {
    ok: false,
    reason: 'quota_or_write_error',
    preservedExistingPrimary: existingPrimaryValid && (primaryStillIntact || backupHoldsExisting),
  };
}

// ---------------------------------------------------------------------------
// 2. Shadow Backup Fallback Coordinator & Minimal-Call Slot Removal
// ---------------------------------------------------------------------------

export type ShadowBackupClassification =
  | 'ok'
  | 'empty'
  | 'recoverable_corruption'
  | 'non_recoverable_corruption'
  | 'version_mismatch'
  | 'terminal';

const VALID_SHADOW_BACKUP_CLASSIFICATIONS: ReadonlySet<string> =
  new Set<ShadowBackupClassification>([
    'ok',
    'empty',
    'recoverable_corruption',
    'non_recoverable_corruption',
    'version_mismatch',
    'terminal',
  ]);

function normalizeShadowBackupClassification(value: unknown): ShadowBackupClassification {
  return typeof value === 'string' && VALID_SHADOW_BACKUP_CLASSIFICATIONS.has(value)
    ? (value as ShadowBackupClassification)
    : 'non_recoverable_corruption';
}

export interface LoadWithShadowBackupOptions<TResult> {
  readonly storage: AtomicStorageLike | null | undefined;
  readonly primaryKey: string;
  readonly parseAndValidate: (raw: string) => TResult;
  readonly classifyResult: (result: NoInfer<TResult>) => ShadowBackupClassification;
  readonly extractCorruptionReason?: (result: NoInfer<TResult>) => string | undefined;
  readonly unavailableResult?: NoInfer<TResult>;
  readonly notFoundResult?: NoInfer<TResult>;
  readonly oversizedResult?: NoInfer<TResult>;
  readonly parseErrorResult?: NoInfer<TResult>;
  readonly maxPayloadChars?: number;
  readonly healPrimaryOnRecovery?: boolean;
}

export interface ShadowBackupLoadOutcome<TResult> {
  readonly result: TResult;
  readonly recoveredFromBackup: boolean;
  readonly primaryHealed: boolean;
  readonly primaryClassification: ShadowBackupClassification | 'storage_unavailable';
  readonly primaryCorruptionReason?: string;
}

export function classifyStandardLoadResult(result: {
  readonly status: string;
  readonly reason?: string;
}): ShadowBackupClassification {
  if (!isNonArrayObject(result)) {
    return 'non_recoverable_corruption';
  }
  const status = safeReadProp(result, 'status');
  if (status === 'ok') {
    return 'ok';
  }
  if (status === 'version_mismatch') {
    return 'version_mismatch';
  }
  if (status === 'empty') {
    const reason = safeReadProp(result, 'reason');
    if (reason === PROP_READ_FAILED) {
      return 'non_recoverable_corruption';
    }
    if (reason === 'terminal_phase') {
      return 'terminal';
    }
    if (reason === 'storage_unavailable') {
      return 'non_recoverable_corruption';
    }
    return 'empty';
  }
  if (status === 'corrupted') {
    const reason = safeReadProp(result, 'reason');
    if (typeof reason === 'string' && RECOVERABLE_CORRUPTION_REASONS.has(reason)) {
      return 'recoverable_corruption';
    }
  }
  return 'non_recoverable_corruption';
}

function extractReasonFromResult<TResult>(
  result: TResult,
  extractor?: (result: TResult) => string | undefined,
): string | undefined {
  if (extractor !== undefined) {
    try {
      const custom = extractor(result);
      if (typeof custom === 'string' && custom.length > 0) {
        return custom;
      }
    } catch {
      // Fall back to default structural extraction.
    }
  }
  if (isNonArrayObject(result)) {
    const reason = safeReadProp(result, 'reason');
    if (typeof reason === 'string') {
      return reason;
    }
  }
  return undefined;
}

export function loadWithShadowBackupFallback<TResult>(
  options: LoadWithShadowBackupOptions<TResult>,
): ShadowBackupLoadOutcome<TResult> {
  const invalidOptionsOutcome = (): ShadowBackupLoadOutcome<TResult> => ({
    result: { status: 'corrupted', reason: 'invalid_options' } as unknown as TResult,
    recoveredFromBackup: false,
    primaryHealed: false,
    primaryClassification: 'storage_unavailable',
  });

  if (!isNonArrayObject(options)) {
    return invalidOptionsOutcome();
  }

  const storage = safeReadProp(options, 'storage');
  const primaryKey = safeReadProp(options, 'primaryKey');
  const parseAndValidateRaw = safeReadProp(options, 'parseAndValidate');
  const classifyResultRaw = safeReadProp(options, 'classifyResult');
  const extractCorruptionReasonRaw = safeReadProp(options, 'extractCorruptionReason');
  const unavailableResultRaw = safeReadProp(options, 'unavailableResult');
  const notFoundResultRaw = safeReadProp(options, 'notFoundResult');
  const oversizedResultRaw = safeReadProp(options, 'oversizedResult');
  const parseErrorResultRaw = safeReadProp(options, 'parseErrorResult');
  const maxPayloadCharsRaw = safeReadProp(options, 'maxPayloadChars');
  const healPrimaryOnRecoveryRaw = safeReadProp(options, 'healPrimaryOnRecovery');

  if (
    storage === PROP_READ_FAILED ||
    primaryKey === PROP_READ_FAILED ||
    parseAndValidateRaw === PROP_READ_FAILED ||
    classifyResultRaw === PROP_READ_FAILED ||
    extractCorruptionReasonRaw === PROP_READ_FAILED ||
    unavailableResultRaw === PROP_READ_FAILED ||
    notFoundResultRaw === PROP_READ_FAILED ||
    oversizedResultRaw === PROP_READ_FAILED ||
    parseErrorResultRaw === PROP_READ_FAILED ||
    maxPayloadCharsRaw === PROP_READ_FAILED ||
    healPrimaryOnRecoveryRaw === PROP_READ_FAILED
  ) {
    return invalidOptionsOutcome();
  }

  const parseAndValidate = parseAndValidateRaw as ((raw: string) => TResult) | undefined;
  const classifyResult = classifyResultRaw as
    | ((result: TResult) => ShadowBackupClassification)
    | undefined;
  const extractCorruptionReason =
    typeof extractCorruptionReasonRaw === 'function'
      ? (extractCorruptionReasonRaw as (result: TResult) => string | undefined)
      : undefined;
  const unavailableResult = unavailableResultRaw as TResult | undefined;
  const notFoundResult = notFoundResultRaw as TResult | undefined;
  const oversizedResult = oversizedResultRaw as TResult | undefined;
  const parseErrorResult = parseErrorResultRaw as TResult | undefined;
  const healPrimaryOnRecovery = healPrimaryOnRecoveryRaw !== false;
  const effectiveMaxChars =
    maxPayloadCharsRaw !== undefined && isSafeInt(maxPayloadCharsRaw) && maxPayloadCharsRaw > 0
      ? maxPayloadCharsRaw
      : MAX_BASIC_JSON_OBJECT_CHARS;

  const resolveParseErrorResult = (): TResult =>
    parseErrorResult !== undefined
      ? parseErrorResult
      : ({ status: 'corrupted', reason: 'parse_error' } as unknown as TResult);

  const resolveSafeFallbackResult = (fallbackReason: string): TResult => {
    if (unavailableResult !== undefined) {
      return unavailableResult;
    }
    if (notFoundResult !== undefined) {
      return notFoundResult;
    }
    if (typeof parseAndValidate === 'function') {
      try {
        return parseAndValidate('');
      } catch {
        // fall through to structured corrupted result
      }
    }
    return { status: 'corrupted', reason: fallbackReason } as unknown as TResult;
  };

  if (!isAtomicStorageLike(storage) || !isValidStorageKey(primaryKey)) {
    return {
      result: resolveSafeFallbackResult('storage_unavailable'),
      recoveredFromBackup: false,
      primaryHealed: false,
      primaryClassification: 'storage_unavailable',
    };
  }

  if (typeof parseAndValidate !== 'function' || typeof classifyResult !== 'function') {
    return {
      result: resolveParseErrorResult(),
      recoveredFromBackup: false,
      primaryHealed: false,
      primaryClassification: 'non_recoverable_corruption',
    };
  }

  const primaryRead = safeGetStorageItem(storage, primaryKey);
  if (!primaryRead.ok) {
    return {
      result: resolveSafeFallbackResult('storage_unavailable'),
      recoveredFromBackup: false,
      primaryHealed: false,
      primaryClassification: 'storage_unavailable',
    };
  }

  const backupKey = getBackupStorageKey(primaryKey);
  const tryRecoverFromBackup = (
    primaryResult: TResult,
    primaryClassification: 'empty' | 'recoverable_corruption',
    fallbackReason: string,
  ): ShadowBackupLoadOutcome<TResult> => {
    const backupRead = safeGetStorageItem(storage, backupKey);
    if (
      backupRead.ok &&
      backupRead.value !== null &&
      backupRead.value.length > 0 &&
      backupRead.value.length <= effectiveMaxChars &&
      backupRead.value.trim().length > 0
    ) {
      let backupResult: TResult;
      let backupClassification: ShadowBackupClassification;
      try {
        backupResult = parseAndValidate(backupRead.value);
        backupClassification = classifyResult(backupResult);
      } catch {
        return {
          result: primaryResult,
          recoveredFromBackup: false,
          primaryHealed: false,
          primaryClassification,
        };
      }
      if (backupClassification === 'ok') {
        const primaryHealed = healPrimaryOnRecovery
          ? safeSetStorageItem(storage, primaryKey, backupRead.value)
          : false;
        const primaryCorruptionReason =
          extractReasonFromResult(primaryResult, extractCorruptionReason) ?? fallbackReason;
        return {
          result: backupResult,
          recoveredFromBackup: true,
          primaryHealed,
          primaryClassification,
          primaryCorruptionReason,
        };
      }
    }
    return {
      result: primaryResult,
      recoveredFromBackup: false,
      primaryHealed: false,
      primaryClassification,
    };
  };

  // Missing (`null`) or 0-byte primary slot: eligible for `.bak` fallback without `.trim()`.
  if (primaryRead.value === null || primaryRead.value.length === 0) {
    const fallbackReason = primaryRead.value === null ? 'missing_primary' : 'empty_primary';
    let primaryResult: TResult;
    if (notFoundResult !== undefined) {
      primaryResult = notFoundResult;
    } else {
      try {
        primaryResult = parseAndValidate('');
      } catch {
        return {
          result: resolveParseErrorResult(),
          recoveredFromBackup: false,
          primaryHealed: false,
          primaryClassification: 'non_recoverable_corruption',
        };
      }
    }
    return tryRecoverFromBackup(primaryResult, 'empty', fallbackReason);
  }

  // Enforce payload size cap strictly BEFORE `.trim()` or parser invocation so oversized
  // whitespace bombs are rejected fail-closed and NEVER fall back to `.bak`.
  if (primaryRead.value.length > effectiveMaxChars) {
    const fallbackOversized =
      oversizedResult !== undefined
        ? oversizedResult
        : ({ status: 'corrupted', reason: 'oversized_payload' } as unknown as TResult);
    return {
      result: fallbackOversized,
      recoveredFromBackup: false,
      primaryHealed: false,
      primaryClassification: 'non_recoverable_corruption',
    };
  }

  // Non-empty bounded primary payload: delegate directly to caller's `parseAndValidate` and
  // `classifyResult` inside `try/catch` so caller-specific size caps (e.g. 256KB meta cap)
  // are enforced BEFORE blank-string classification and exceptions fail closed safely.
  let primaryResult: TResult;
  try {
    primaryResult = parseAndValidate(primaryRead.value);
  } catch {
    return {
      result: resolveParseErrorResult(),
      recoveredFromBackup: false,
      primaryHealed: false,
      primaryClassification: 'non_recoverable_corruption',
    };
  }

  let primaryClassification: ShadowBackupClassification;
  try {
    primaryClassification = normalizeShadowBackupClassification(classifyResult(primaryResult));
  } catch {
    return {
      result: primaryResult,
      recoveredFromBackup: false,
      primaryHealed: false,
      primaryClassification: 'non_recoverable_corruption',
    };
  }

  if (primaryClassification !== 'recoverable_corruption' && primaryClassification !== 'empty') {
    // STRICT CONTRACT #3: NEVER fall back to `.bak` and NEVER touch primary or `.bak`.
    return {
      result: primaryResult,
      recoveredFromBackup: false,
      primaryHealed: false,
      primaryClassification,
    };
  }

  // Eligible (`recoverable_corruption` or `empty`): attempt `.bak` recovery.
  return tryRecoverFromBackup(
    primaryResult,
    primaryClassification,
    primaryClassification === 'empty' ? 'empty_primary' : 'recoverable_corruption',
  );
}

export interface RemoveSlotOptions {
  readonly onlyRemoveBackupIfPresent?: boolean;
}

export interface RemoveSlotResult {
  readonly primaryRemoved: boolean;
  readonly backupRemoved: boolean;
}

export function removeSlotWithBackup(
  storage: AtomicStorageLike | null | undefined,
  primaryKey: string,
  options?: RemoveSlotOptions,
): RemoveSlotResult {
  if (!isAtomicStorageLike(storage) || !isValidStorageKey(primaryKey)) {
    return { primaryRemoved: false, backupRemoved: false };
  }
  let onlyIfPresent = true;
  if (options !== undefined && options !== null) {
    if (!isNonArrayObject(options)) {
      return { primaryRemoved: false, backupRemoved: false };
    }
    const onlyIfPresentRaw = safeReadProp(options, 'onlyRemoveBackupIfPresent');
    if (onlyIfPresentRaw === PROP_READ_FAILED) {
      return { primaryRemoved: false, backupRemoved: false };
    }
    onlyIfPresent = onlyIfPresentRaw !== false;
  }
  const backupKey = getBackupStorageKey(primaryKey);

  // Crash-safe ordering: remove `.bak` BEFORE removing primary so a power loss or
  // failed `.bak` removal can NEVER leave `primary = null` alongside a lingering `.bak`
  // that `loadWithShadowBackupFallback` would erroneously resurrect!
  let backupRemoved = false;
  if (onlyIfPresent) {
    const backupRead = safeGetStorageItem(storage, backupKey);
    if (!backupRead.ok) {
      return { primaryRemoved: false, backupRemoved: false };
    }
    if (backupRead.value !== null) {
      backupRemoved = safeRemoveStorageItem(storage, backupKey);
      if (!backupRemoved) {
        return { primaryRemoved: false, backupRemoved: false };
      }
    }
  } else {
    backupRemoved = safeRemoveStorageItem(storage, backupKey);
    if (!backupRemoved) {
      return { primaryRemoved: false, backupRemoved: false };
    }
  }

  const primaryRemoved = safeRemoveStorageItem(storage, primaryKey);
  return { primaryRemoved, backupRemoved };
}

// ---------------------------------------------------------------------------
// 3. Crash-Safe Idempotent Settlement Transaction Log (`nightcodex.txn.v1`)
// ---------------------------------------------------------------------------

const FNV1A64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV1A64_PRIME = 0x100000001b3n;
const FNV1A64_MASK = 0xffffffffffffffffn;

class Fnv1a64Hasher {
  private hash = FNV1A64_OFFSET_BASIS;

  private updateByte(byte: number): void {
    this.hash = ((this.hash ^ BigInt(byte & 0xff)) * FNV1A64_PRIME) & FNV1A64_MASK;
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

  public feedString(value: string): void {
    this.updateAscii(`S${String(value.length)}:`);
    this.updateUtf16(value);
    this.updateAscii(';');
  }

  public feedNumber(value: number): void {
    const normalized = !Number.isFinite(value) || Object.is(value, -0) ? 0 : value;
    this.updateAscii(`D${String(normalized)};`);
  }

  public digestHex(): string {
    return this.hash.toString(16).padStart(16, '0');
  }
}

export type SettlementTxnPhase = 'prepared' | 'meta_committed';

export interface SettlementTxnRecordV1 {
  readonly schemaVersion: typeof SETTLEMENT_TXN_SCHEMA_VERSION;
  readonly txnId: string;
  readonly runStateHash: string;
  readonly metaHashBefore: string | null;
  readonly metaHashAfter: string;
  readonly phase: SettlementTxnPhase;
  readonly createdAt: number;
  readonly pendingMetaPayload?: string;
}

export interface SettlementFingerprintInput {
  readonly runStateHash: string;
  readonly seed: number;
  readonly floor: number;
  readonly phase: string;
  readonly tick: number;
  readonly metaHashAfter: string;
}

export function computeSettlementFingerprint(input: SettlementFingerprintInput): string {
  if (!isNonArrayObject(input)) {
    return '';
  }
  const runStateHash = safeReadProp(input, 'runStateHash');
  const seed = safeReadProp(input, 'seed');
  const floor = safeReadProp(input, 'floor');
  const phase = safeReadProp(input, 'phase');
  const tick = safeReadProp(input, 'tick');
  const metaHashAfter = safeReadProp(input, 'metaHashAfter');
  if (
    runStateHash === PROP_READ_FAILED ||
    seed === PROP_READ_FAILED ||
    floor === PROP_READ_FAILED ||
    phase === PROP_READ_FAILED ||
    tick === PROP_READ_FAILED ||
    metaHashAfter === PROP_READ_FAILED
  ) {
    return '';
  }
  const hasher = new Fnv1a64Hasher();
  hasher.updateAscii('NC_SETTLEMENT_TXN_V1|');
  hasher.feedString(typeof runStateHash === 'string' ? runStateHash : '');
  hasher.feedNumber(typeof seed === 'number' ? seed : 0);
  hasher.feedNumber(typeof floor === 'number' ? floor : 0);
  hasher.feedString(typeof phase === 'string' ? phase : '');
  hasher.feedNumber(typeof tick === 'number' ? tick : 0);
  hasher.feedString(typeof metaHashAfter === 'string' ? metaHashAfter : '');
  return hasher.digestHex();
}

export type SettlementTxnCorruptedReason =
  | 'oversized_payload'
  | 'invalid_json'
  | 'non_object_payload'
  | 'unsafe_keys'
  | 'missing_schema_version'
  | 'invalid_txn_fields';

export type SettlementTxnParseResult =
  | { readonly status: 'empty' }
  | { readonly status: 'ok'; readonly record: SettlementTxnRecordV1 }
  | { readonly status: 'version_mismatch'; readonly foundVersion: unknown }
  | { readonly status: 'corrupted'; readonly reason: SettlementTxnCorruptedReason };

export function parseSettlementTxn(raw: string | null): SettlementTxnParseResult {
  if (raw === null || typeof raw !== 'string') {
    return { status: 'empty' };
  }
  if (raw.length > MAX_SETTLEMENT_TXN_CHARS) {
    return { status: 'corrupted', reason: 'oversized_payload' };
  }
  if (raw.trim().length === 0) {
    return { status: 'empty' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { status: 'corrupted', reason: 'invalid_json' };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { status: 'corrupted', reason: 'non_object_payload' };
  }

  if (containsUnsafeOwnKey(parsed)) {
    return { status: 'corrupted', reason: 'unsafe_keys' };
  }

  if (!isPlainObject(parsed)) {
    return { status: 'corrupted', reason: 'non_object_payload' };
  }

  const version = parsed['schemaVersion'];
  if (version !== SETTLEMENT_TXN_SCHEMA_VERSION) {
    if (
      (typeof version === 'number' &&
        Number.isSafeInteger(version) &&
        !Object.is(version, -0) &&
        version >= 1) ||
      typeof version === 'string'
    ) {
      return { status: 'version_mismatch', foundVersion: version };
    }
    return { status: 'corrupted', reason: 'missing_schema_version' };
  }

  if (!hasOnlyAllowedKeys(parsed, VALID_SETTLEMENT_TXN_KEYS)) {
    return { status: 'corrupted', reason: 'invalid_txn_fields' };
  }

  const txnId = parsed['txnId'];
  const runStateHash = parsed['runStateHash'];
  const metaHashBefore = parsed['metaHashBefore'];
  const metaHashAfter = parsed['metaHashAfter'];
  const phase = parsed['phase'];
  const createdAt = parsed['createdAt'];
  const pendingMetaPayload = parsed['pendingMetaPayload'];

  if (
    typeof txnId !== 'string' ||
    !TXN_ID_HEX_REGEX.test(txnId) ||
    !isValidHashToken(runStateHash) ||
    (metaHashBefore !== null && !isValidHashToken(metaHashBefore)) ||
    !isValidHashToken(metaHashAfter) ||
    (phase !== 'prepared' && phase !== 'meta_committed') ||
    !isNonNegSafeInt(createdAt)
  ) {
    return { status: 'corrupted', reason: 'invalid_txn_fields' };
  }

  if (
    pendingMetaPayload !== undefined &&
    (typeof pendingMetaPayload !== 'string' ||
      pendingMetaPayload.length === 0 ||
      pendingMetaPayload.length > MAX_PENDING_META_PAYLOAD_CHARS ||
      !isBasicValidJsonObjectPayload(pendingMetaPayload, MAX_PENDING_META_PAYLOAD_CHARS))
  ) {
    return { status: 'corrupted', reason: 'invalid_txn_fields' };
  }

  const record: SettlementTxnRecordV1 = {
    schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
    txnId,
    runStateHash,
    metaHashBefore,
    metaHashAfter,
    phase,
    createdAt,
    ...(pendingMetaPayload !== undefined ? { pendingMetaPayload } : {}),
  };

  return { status: 'ok', record };
}

function serializeSettlementTxn(record: SettlementTxnRecordV1): string | null {
  try {
    const serialized = JSON.stringify(record);
    if (serialized.length > MAX_SETTLEMENT_TXN_CHARS) {
      return null;
    }
    return serialized;
  } catch {
    return null;
  }
}

export interface ExecuteTransactionalSettlementOptions<TMeta = undefined> {
  readonly storage: AtomicStorageLike | null | undefined;
  readonly metaKey: string;
  readonly runKey: string;
  readonly txnKey?: string;
  readonly txnId: string;
  /**
   * Callers should pass the persisted `runKey`'s `stateHash` (i.e. the last resumable
   * snapshot hash stored in `runKey`, falling back to the terminal run's `stateHash` when
   * no persisted run exists) so boot recovery's `inspectCurrentRun` matches and cleans up
   * the exact lingering run slot without disturbing any unrelated newer run.
   */
  readonly runStateHash: string;
  readonly metaHashBefore: string | null;
  readonly metaHashAfter: string;
  readonly metaPayload: string;
  readonly createdAt: number;
  readonly meta?: TMeta;
  readonly validateExistingMeta?: (raw: string) => boolean;
  readonly validateNextMeta?: (raw: string) => boolean;
  readonly embedPendingMetaPayload?: boolean;
  readonly reclaimBackupOnQuota?: boolean;
  readonly allowRunEvictionOnQuota?: boolean;
}

export type TransactionalSettlementWriteReason =
  | 'unavailable'
  | 'invalid_txn_input'
  | 'invalid_meta_payload'
  | 'quota_or_write_error';

export interface TransactionalSettlementResult<TMeta = undefined> {
  readonly ok: boolean;
  readonly reason?: TransactionalSettlementWriteReason;
  readonly txnId: string;
  readonly meta?: TMeta;
  readonly txnWritten: boolean;
  readonly txnEmbeddedPayload: boolean;
  readonly metaWritten: boolean;
  readonly rotatedMetaBackup: boolean;
  readonly reclaimedBackupOnQuota: boolean;
  readonly clearedRunEarlyForQuota: boolean;
  readonly runCleared: boolean;
  readonly txnCleared: boolean;
}

export function executeTransactionalSettlement<TMeta = undefined>(
  options: ExecuteTransactionalSettlementOptions<TMeta>,
): TransactionalSettlementResult<TMeta> {
  const failInvalidOptions = (): TransactionalSettlementResult<TMeta> => ({
    ok: false,
    reason: 'invalid_txn_input',
    txnId: '',
    txnWritten: false,
    txnEmbeddedPayload: false,
    metaWritten: false,
    rotatedMetaBackup: false,
    reclaimedBackupOnQuota: false,
    clearedRunEarlyForQuota: false,
    runCleared: false,
    txnCleared: false,
  });

  if (!isNonArrayObject(options)) {
    return failInvalidOptions();
  }

  const storage = safeReadProp(options, 'storage');
  const metaKey = safeReadProp(options, 'metaKey');
  const runKey = safeReadProp(options, 'runKey');
  const txnKeyRaw = safeReadProp(options, 'txnKey');
  const txnId = safeReadProp(options, 'txnId');
  const runStateHash = safeReadProp(options, 'runStateHash');
  const metaHashBefore = safeReadProp(options, 'metaHashBefore');
  const metaHashAfter = safeReadProp(options, 'metaHashAfter');
  const metaPayload = safeReadProp(options, 'metaPayload');
  const createdAt = safeReadProp(options, 'createdAt');
  const meta = safeReadProp(options, 'meta');
  const validateExistingMetaRaw = safeReadProp(options, 'validateExistingMeta');
  const validateNextMetaRaw = safeReadProp(options, 'validateNextMeta');
  const embedPendingMetaPayloadRaw = safeReadProp(options, 'embedPendingMetaPayload');
  const reclaimBackupOnQuotaRaw = safeReadProp(options, 'reclaimBackupOnQuota');
  const allowRunEvictionOnQuotaRaw = safeReadProp(options, 'allowRunEvictionOnQuota');

  if (
    storage === PROP_READ_FAILED ||
    metaKey === PROP_READ_FAILED ||
    runKey === PROP_READ_FAILED ||
    txnKeyRaw === PROP_READ_FAILED ||
    txnId === PROP_READ_FAILED ||
    runStateHash === PROP_READ_FAILED ||
    metaHashBefore === PROP_READ_FAILED ||
    metaHashAfter === PROP_READ_FAILED ||
    metaPayload === PROP_READ_FAILED ||
    createdAt === PROP_READ_FAILED ||
    meta === PROP_READ_FAILED ||
    validateExistingMetaRaw === PROP_READ_FAILED ||
    validateNextMetaRaw === PROP_READ_FAILED ||
    embedPendingMetaPayloadRaw === PROP_READ_FAILED ||
    reclaimBackupOnQuotaRaw === PROP_READ_FAILED ||
    allowRunEvictionOnQuotaRaw === PROP_READ_FAILED
  ) {
    return failInvalidOptions();
  }

  const txnKey = txnKeyRaw === undefined ? SETTLEMENT_TXN_STORAGE_KEY : txnKeyRaw;
  const metaProp = meta !== undefined ? { meta: meta as TMeta } : {};
  const failEarly = (
    reason: TransactionalSettlementWriteReason,
  ): TransactionalSettlementResult<TMeta> => ({
    ok: false,
    reason,
    txnId: typeof txnId === 'string' ? txnId : '',
    ...metaProp,
    txnWritten: false,
    txnEmbeddedPayload: false,
    metaWritten: false,
    rotatedMetaBackup: false,
    reclaimedBackupOnQuota: false,
    clearedRunEarlyForQuota: false,
    runCleared: false,
    txnCleared: false,
  });

  if (
    (validateExistingMetaRaw !== undefined && typeof validateExistingMetaRaw !== 'function') ||
    (validateNextMetaRaw !== undefined && typeof validateNextMetaRaw !== 'function')
  ) {
    return failEarly('invalid_txn_input');
  }
  const validateExistingMeta = validateExistingMetaRaw as ((raw: string) => boolean) | undefined;
  const validateNextMeta = validateNextMetaRaw as ((raw: string) => boolean) | undefined;

  // Step 0: Strict pre-validation (ZERO storage mutations if anything is invalid).
  if (
    !areSettlementKeysValidAndDistinct(metaKey, runKey, txnKey) ||
    typeof txnId !== 'string' ||
    !TXN_ID_HEX_REGEX.test(txnId) ||
    !isValidHashToken(runStateHash) ||
    (metaHashBefore !== null && !isValidHashToken(metaHashBefore)) ||
    !isValidHashToken(metaHashAfter) ||
    !isNonNegSafeInt(createdAt)
  ) {
    return failEarly('invalid_txn_input');
  }

  if (
    typeof metaPayload !== 'string' ||
    metaPayload.length === 0 ||
    metaPayload.length > MAX_PENDING_META_PAYLOAD_CHARS ||
    metaPayload.trim().length === 0
  ) {
    return failEarly('invalid_meta_payload');
  }

  const nextMetaValid =
    validateNextMeta !== undefined
      ? safeCallValidator(validateNextMeta, metaPayload)
      : isBasicValidJsonObjectPayload(metaPayload, MAX_PENDING_META_PAYLOAD_CHARS);
  if (!nextMetaValid) {
    return failEarly('invalid_meta_payload');
  }

  if (!isAtomicStorageLike(storage)) {
    return failEarly('unavailable');
  }

  const validMetaKey = metaKey as string;
  const validRunKey = runKey as string;
  const validTxnKey = txnKey as string;
  const validMetaHashBefore = metaHashBefore as string | null;

  const reclaimBackupOnQuota = reclaimBackupOnQuotaRaw !== false;
  const allowRunEvictionOnQuota = allowRunEvictionOnQuotaRaw !== false;
  const embedPendingMetaPayload = embedPendingMetaPayloadRaw !== false;

  // Capture existing meta prior to writes so we can detect torn writes accurately.
  const preExistingMetaRead = safeGetStorageItem(storage, validMetaKey);
  const preExistingMeta = preExistingMetaRead.ok ? preExistingMetaRead.value : null;

  const preparedCompactRecord: SettlementTxnRecordV1 = {
    schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
    txnId,
    runStateHash,
    metaHashBefore: validMetaHashBefore,
    metaHashAfter,
    phase: 'prepared',
    createdAt,
  };
  const preparedFullRecord: SettlementTxnRecordV1 = {
    ...preparedCompactRecord,
    pendingMetaPayload: metaPayload,
  };
  const committedCompactRecord: SettlementTxnRecordV1 = {
    ...preparedCompactRecord,
    phase: 'meta_committed',
  };

  const compactPreparedJson = serializeSettlementTxn(preparedCompactRecord);
  const fullPreparedJson = embedPendingMetaPayload
    ? serializeSettlementTxn(preparedFullRecord)
    : null;
  const committedJson = serializeSettlementTxn(committedCompactRecord);

  // Step 1: Best-effort write `txn` (`phase: 'prepared'`, full payload first, degrading to compact).
  let txnWritten = false;
  let txnEmbeddedPayload = false;
  if (fullPreparedJson !== null && safeSetStorageItem(storage, validTxnKey, fullPreparedJson)) {
    txnWritten = true;
    txnEmbeddedPayload = true;
  } else if (
    compactPreparedJson !== null &&
    safeSetStorageItem(storage, validTxnKey, compactPreparedJson)
  ) {
    txnWritten = true;
    txnEmbeddedPayload = false;
  }

  // Step 2: Atomic write `metaKey` with shadow backup + safe multi-stage quota recovery.
  const attemptMetaWrite = (): AtomicWriteResult =>
    atomicWriteWithShadowBackup({
      storage,
      primaryKey: validMetaKey,
      nextPayload: metaPayload,
      validateExistingPrimary: validateExistingMeta,
      reclaimBackupOnQuota,
    });

  let metaWrite = attemptMetaWrite();
  let reclaimedBackupOnQuota = metaWrite.ok && metaWrite.reclaimedBackupOnQuota === true;
  let clearedRunEarlyForQuota = false;
  let runLostOnFailedRestore = false;

  // Detect torn write on `metaKey`: if `metaKey` changed to something other than `preExistingMeta`
  // and isn't `metaPayload`, DO NOT proceed with destructive quota eviction and DO NOT delete `txn`
  // or `.bak` so boot recovery can roll forward from `txn` or roll back from `.bak`!
  const isPrimaryMetaTorn = (): boolean =>
    isPrimaryPayloadTorn(
      storage,
      validMetaKey,
      preExistingMeta,
      metaPayload,
      validateExistingMeta,
    );

  if (!metaWrite.ok && !isPrimaryMetaTorn()) {
    // Stage 2b: Shrink `txn` from full (with duplicate metaPayload) down to compact (~230B).
    if (txnWritten && txnEmbeddedPayload) {
      if (
        compactPreparedJson !== null &&
        safeSetStorageItem(storage, validTxnKey, compactPreparedJson)
      ) {
        txnEmbeddedPayload = false;
      } else if (safeRemoveStorageItem(storage, validTxnKey)) {
        txnWritten = false;
        txnEmbeddedPayload = false;
      }
      metaWrite = attemptMetaWrite();
      if (metaWrite.ok && metaWrite.reclaimedBackupOnQuota === true) {
        reclaimedBackupOnQuota = true;
      }
    }

    // Stage 2c: Reclaim `runKey.bak` ONLY when `runKey` is intact and storage accepts writes
    // (leaves `runKey` intact; avoids destructive removal on read-only storage).
    let probedStorageWritable: boolean | null = txnWritten ? true : null;
    const ensureStorageAcceptsWrites = (existingRunRaw: string | null): boolean => {
      if (probedStorageWritable !== null) {
        return probedStorageWritable;
      }
      probedStorageWritable =
        existingRunRaw !== null && safeSetStorageItem(storage, validRunKey, existingRunRaw);
      return probedStorageWritable;
    };

    if (!metaWrite.ok && !isPrimaryMetaTorn()) {
      const existingRunRead2c = safeGetStorageItem(storage, validRunKey);
      const existingRunRaw2c = existingRunRead2c.ok ? existingRunRead2c.value : null;
      const runBackupKey = getBackupStorageKey(validRunKey);
      const runBackupRead = safeGetStorageItem(storage, runBackupKey);
      if (
        existingRunRaw2c !== null &&
        runBackupRead.ok &&
        runBackupRead.value !== null &&
        ensureStorageAcceptsWrites(existingRunRaw2c) &&
        safeRemoveStorageItem(storage, runBackupKey)
      ) {
        metaWrite = attemptMetaWrite();
        if (metaWrite.ok && metaWrite.reclaimedBackupOnQuota === true) {
          reclaimedBackupOnQuota = true;
        }
      }
    }

    // Stage 2d: Last resort — evict `runKey` ONLY when `allowRunEvictionOnQuota` is true
    // (keeping its raw value in memory to restore if the meta retry STILL fails!).
    if (!metaWrite.ok && !isPrimaryMetaTorn() && allowRunEvictionOnQuota) {
      const existingRunRead = safeGetStorageItem(storage, validRunKey);
      const existingRunRaw = existingRunRead.ok ? existingRunRead.value : null;
      const storageAcceptsWrites = ensureStorageAcceptsWrites(existingRunRaw);
      const metaBackupKey = getBackupStorageKey(validMetaKey);
      const metaBackupBeforeStage2dRead = safeGetStorageItem(storage, metaBackupKey);
      const metaBackupBeforeStage2d: string | null | undefined = metaBackupBeforeStage2dRead.ok
        ? metaBackupBeforeStage2dRead.value
        : undefined;

      if (
        existingRunRaw !== null &&
        storageAcceptsWrites &&
        safeRemoveStorageItem(storage, validRunKey)
      ) {
        metaWrite = attemptMetaWrite();
        if (!metaWrite.ok && !isPrimaryMetaTorn() && txnWritten) {
          // Even compact `txn` (~230B) may be pushing over an ultra-tight budget: drop `txn`
          // and retry once more while `existingRunRaw` is still buffered in memory.
          if (safeRemoveStorageItem(storage, validTxnKey)) {
            txnWritten = false;
            txnEmbeddedPayload = false;
            metaWrite = attemptMetaWrite();
          }
        }
        if (metaWrite.ok) {
          clearedRunEarlyForQuota = true;
          if (metaWrite.reclaimedBackupOnQuota === true) {
            reclaimedBackupOnQuota = true;
          }
        } else {
          // Meta retry STILL failed: restore `runKey` so settled run data is not lost.
          // If `reclaimBackupOnQuota: false` left a newly-created or enlarged `metaKey.bak`
          // occupying quota while `metaKey` is still intact at `preExistingMeta`, restore
          // `metaKey.bak` to its pre-Stage-2d state (remove if previously absent, else write back
          // the smaller prior backup) and retry restoring `runKey`.
          let runRestored = safeSetStorageItem(storage, validRunKey, existingRunRaw);
          if (!runRestored && metaBackupBeforeStage2d !== undefined && !isPrimaryMetaTorn()) {
            const currentMetaRead = safeGetStorageItem(storage, validMetaKey);
            const metaStillIntact =
              currentMetaRead.ok && currentMetaRead.value === preExistingMeta;
            if (metaStillIntact) {
              const restoredMetaBackup =
                metaBackupBeforeStage2d === null
                  ? safeRemoveStorageItem(storage, metaBackupKey)
                  : safeSetStorageItem(storage, metaBackupKey, metaBackupBeforeStage2d);
              if (restoredMetaBackup) {
                runRestored = safeSetStorageItem(storage, validRunKey, existingRunRaw);
              }
            }
          }
          if (!runRestored) {
            runLostOnFailedRestore = true;
          }
        }
      }
    }
  }

  if (!metaWrite.ok) {
    // Clean non-torn failure: remove our own uncommitted `txn` so no stale journal lingers.
    // On torn failure, PRESERVE `txn` (and `.bak`) for deterministic boot recovery!
    let txnCleared = false;
    if (txnWritten && !isPrimaryMetaTorn()) {
      txnCleared = safeRemoveStorageItem(storage, validTxnKey);
    }
    return {
      ok: false,
      reason: 'quota_or_write_error',
      txnId,
      ...metaProp,
      txnWritten,
      txnEmbeddedPayload,
      metaWritten: false,
      rotatedMetaBackup: false,
      reclaimedBackupOnQuota,
      clearedRunEarlyForQuota: false,
      runCleared: runLostOnFailedRestore,
      txnCleared,
    };
  }

  // Step 3: Transition `txn` to compact `meta_committed` (only needed while `runKey` still exists).
  if (!clearedRunEarlyForQuota && committedJson !== null) {
    if (safeSetStorageItem(storage, validTxnKey, committedJson)) {
      txnWritten = true;
      txnEmbeddedPayload = false;
    }
  }

  // Step 4: Clear `runKey` + `runKey.bak` (verifying `runKey.bak` even when `runKey` was
  // evicted early in Stage 2d).
  let runCleared = clearedRunEarlyForQuota;
  let runCleanupComplete = false;
  if (clearedRunEarlyForQuota) {
    runCleanupComplete = ensureBackupKeyAbsent(storage, validRunKey);
  } else {
    const removal = removeSlotWithBackup(storage, validRunKey, { onlyRemoveBackupIfPresent: true });
    runCleared = removal.primaryRemoved;
    runCleanupComplete = removal.primaryRemoved;
  }

  // Step 5: Clear `txnKey` ONLY when BOTH `runKey` and `runKey.bak` are confirmed absent/removed!
  let txnCleared = false;
  if (runCleanupComplete) {
    if (txnWritten) {
      txnCleared = safeRemoveStorageItem(storage, validTxnKey);
    } else {
      const lingeringTxn = safeGetStorageItem(storage, validTxnKey);
      if (lingeringTxn.ok && lingeringTxn.value !== null) {
        txnCleared = safeRemoveStorageItem(storage, validTxnKey);
      }
    }
  } else if (clearedRunEarlyForQuota && committedJson !== null) {
    // `runKey` was evicted early, but `runKey.bak` still lingers: persist a compact
    // `meta_committed` journal so next boot cleans up the orphaned `runKey.bak`.
    if (safeSetStorageItem(storage, validTxnKey, committedJson)) {
      txnWritten = true;
      txnEmbeddedPayload = false;
    }
  }

  return {
    ok: true,
    txnId,
    ...metaProp,
    txnWritten,
    txnEmbeddedPayload,
    metaWritten: true,
    rotatedMetaBackup: metaWrite.rotatedBackup,
    reclaimedBackupOnQuota,
    clearedRunEarlyForQuota,
    runCleared,
    txnCleared,
  };
}

// ---------------------------------------------------------------------------
// 4. Boot-Time Idempotent Settlement Transaction Recovery
// ---------------------------------------------------------------------------

export type MetaInspection =
  | { readonly status: 'ok'; readonly metaHash: string }
  | { readonly status: 'empty' }
  | { readonly status: 'version_mismatch' }
  | { readonly status: 'recoverable_corrupted' }
  | { readonly status: 'unreadable' };

export interface RunInspection {
  readonly exists: boolean;
  readonly stateHash: string | null;
  readonly isTerminal?: boolean;
}

export type PendingMetaValidationResult =
  | { readonly ok: true; readonly metaHash: string }
  | { readonly ok: false };

export interface RecoverSettlementTxnOptions {
  readonly storage: AtomicStorageLike | null | undefined;
  readonly metaKey: string;
  readonly runKey: string;
  readonly txnKey?: string;
  readonly inspectCurrentMeta: (storage: AtomicStorageLike, metaKey: string) => MetaInspection;
  readonly inspectCurrentRun: (storage: AtomicStorageLike, runKey: string) => RunInspection;
  readonly validatePendingMetaPayload?: (rawMetaPayload: string) => PendingMetaValidationResult;
  readonly validateExistingMeta?: (raw: string) => boolean;
}

export type SettlementRecoveryStatus =
  | 'none'
  | 'completed_cleanup'
  | 'rolled_forward'
  | 'rolled_back_stale'
  | 'corrupted_cleared';

export interface SettlementRecoveryResult {
  readonly status: SettlementRecoveryStatus;
  readonly txnId?: string;
  readonly metaWritten?: boolean;
  readonly runCleared?: boolean;
  readonly txnCleared?: boolean;
  readonly reason?: string;
}

function safeInspectMeta(
  fn: unknown,
  storage: AtomicStorageLike,
  metaKey: string,
): MetaInspection {
  if (typeof fn !== 'function') {
    return { status: 'unreadable' };
  }
  try {
    const res = (fn as (storage: AtomicStorageLike, metaKey: string) => unknown)(storage, metaKey);
    if (!isNonArrayObject(res)) {
      return { status: 'unreadable' };
    }
    const status = safeReadProp(res, 'status');
    if (status === 'ok') {
      const metaHash = safeReadProp(res, 'metaHash');
      return typeof metaHash === 'string'
        ? { status: 'ok', metaHash }
        : { status: 'unreadable' };
    }
    if (
      status === 'empty' ||
      status === 'version_mismatch' ||
      status === 'recoverable_corrupted' ||
      status === 'unreadable'
    ) {
      return { status };
    }
    return { status: 'unreadable' };
  } catch {
    return { status: 'unreadable' };
  }
}

interface InternalRunInspection extends RunInspection {
  readonly unreadable?: true;
}

function safeInspectRun(
  fn: unknown,
  storage: AtomicStorageLike,
  runKey: string,
): InternalRunInspection {
  if (typeof fn !== 'function') {
    return { exists: false, stateHash: null, unreadable: true };
  }
  try {
    const res = (fn as (storage: AtomicStorageLike, runKey: string) => unknown)(storage, runKey);
    if (!isNonArrayObject(res)) {
      return { exists: false, stateHash: null, unreadable: true };
    }
    const exists = safeReadProp(res, 'exists');
    const stateHash = safeReadProp(res, 'stateHash');
    const isTerminal = safeReadProp(res, 'isTerminal');
    if (
      typeof exists !== 'boolean' ||
      (stateHash !== null && typeof stateHash !== 'string') ||
      (isTerminal !== undefined && typeof isTerminal !== 'boolean')
    ) {
      return { exists: false, stateHash: null, unreadable: true };
    }
    return {
      exists,
      stateHash,
      ...(isTerminal !== undefined ? { isTerminal } : {}),
    };
  } catch {
    return { exists: false, stateHash: null, unreadable: true };
  }
}

function safeValidatePendingMeta(
  fn: unknown,
  raw: string,
): PendingMetaValidationResult {
  if (typeof fn !== 'function') {
    return { ok: false };
  }
  try {
    const res = (fn as (raw: string) => unknown)(raw);
    if (!isNonArrayObject(res)) {
      return { ok: false };
    }
    const ok = safeReadProp(res, 'ok');
    const metaHash = safeReadProp(res, 'metaHash');
    if (ok === true && typeof metaHash === 'string' && metaHash.length > 0) {
      return { ok: true, metaHash };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

function shouldClearLingeringRun(run: RunInspection, txn: SettlementTxnRecordV1): boolean {
  if (!run.exists) {
    return false;
  }
  return run.stateHash === txn.runStateHash || run.isTerminal === true;
}

interface RunCleanupOutcome {
  readonly runCleared: boolean;
  readonly cleanupComplete: boolean;
}

function cleanupLingeringRunSlot(
  storage: AtomicStorageLike,
  runKey: string,
  currentRun: InternalRunInspection,
  txn: SettlementTxnRecordV1,
): RunCleanupOutcome {
  if (currentRun.unreadable === true) {
    // Fail closed when `inspectCurrentRun` threw: preserve `runKey`, `runKey.bak`, and `txnKey`.
    return {
      runCleared: false,
      cleanupComplete: false,
    };
  }
  if (shouldClearLingeringRun(currentRun, txn)) {
    const removal = removeSlotWithBackup(storage, runKey, { onlyRemoveBackupIfPresent: true });
    return {
      runCleared: removal.primaryRemoved,
      cleanupComplete: removal.primaryRemoved,
    };
  }
  // Defense in depth: if primary `runKey` was already deleted before crash while an orphaned
  // `runKey.bak` still lingers, remove the orphan so shadow-backup fallback cannot resurrect it!
  if (!currentRun.exists) {
    const backupAbsent = ensureBackupKeyAbsent(storage, runKey);
    return {
      runCleared: false,
      cleanupComplete: backupAbsent,
    };
  }
  // Unrelated newer active run (`stateHash !== txn.runStateHash && !isTerminal`): leave intact.
  return {
    runCleared: false,
    cleanupComplete: true,
  };
}

function persistMetaCommittedTxn(
  storage: AtomicStorageLike,
  txnKey: string,
  txn: SettlementTxnRecordV1,
): boolean {
  const committedJson = serializeSettlementTxn({
    schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
    txnId: txn.txnId,
    runStateHash: txn.runStateHash,
    metaHashBefore: txn.metaHashBefore,
    metaHashAfter: txn.metaHashAfter,
    phase: 'meta_committed',
    createdAt: txn.createdAt,
  });
  if (committedJson === null) {
    return false;
  }
  return safeSetStorageItem(storage, txnKey, committedJson);
}

export function recoverPendingSettlementTxn(
  options: RecoverSettlementTxnOptions,
): SettlementRecoveryResult {
  if (!isNonArrayObject(options)) {
    return { status: 'none', reason: 'invalid_options' };
  }
  const storage = safeReadProp(options, 'storage');
  const metaKeyRaw = safeReadProp(options, 'metaKey');
  const runKeyRaw = safeReadProp(options, 'runKey');
  const txnKeyRaw = safeReadProp(options, 'txnKey');
  const inspectCurrentMeta = safeReadProp(options, 'inspectCurrentMeta');
  const inspectCurrentRun = safeReadProp(options, 'inspectCurrentRun');
  const validatePendingMetaPayloadRaw = safeReadProp(options, 'validatePendingMetaPayload');
  const validateExistingMetaRaw = safeReadProp(options, 'validateExistingMeta');

  if (
    storage === PROP_READ_FAILED ||
    metaKeyRaw === PROP_READ_FAILED ||
    runKeyRaw === PROP_READ_FAILED ||
    txnKeyRaw === PROP_READ_FAILED ||
    inspectCurrentMeta === PROP_READ_FAILED ||
    inspectCurrentRun === PROP_READ_FAILED ||
    typeof inspectCurrentMeta !== 'function' ||
    typeof inspectCurrentRun !== 'function' ||
    validatePendingMetaPayloadRaw === PROP_READ_FAILED ||
    validateExistingMetaRaw === PROP_READ_FAILED ||
    (validatePendingMetaPayloadRaw !== undefined &&
      typeof validatePendingMetaPayloadRaw !== 'function') ||
    (validateExistingMetaRaw !== undefined && typeof validateExistingMetaRaw !== 'function')
  ) {
    return { status: 'none', reason: 'invalid_options' };
  }

  const txnKey = txnKeyRaw === undefined ? SETTLEMENT_TXN_STORAGE_KEY : txnKeyRaw;

  if (!isAtomicStorageLike(storage)) {
    return { status: 'none', reason: 'storage_unavailable' };
  }
  if (!areSettlementKeysValidAndDistinct(metaKeyRaw, runKeyRaw, txnKey)) {
    return { status: 'none', reason: 'invalid_keys' };
  }

  const metaKey = metaKeyRaw as string;
  const runKey = runKeyRaw as string;
  const validTxnKey = txnKey as string;
  const validatePendingMetaPayload =
    typeof validatePendingMetaPayloadRaw === 'function'
      ? (validatePendingMetaPayloadRaw as (rawMetaPayload: string) => PendingMetaValidationResult)
      : undefined;
  const validateExistingMeta =
    typeof validateExistingMetaRaw === 'function'
      ? (validateExistingMetaRaw as (raw: string) => boolean)
      : undefined;

  const txnRead = safeGetStorageItem(storage, validTxnKey);
  if (!txnRead.ok) {
    return { status: 'none', reason: 'storage_unavailable' };
  }
  if (txnRead.value === null) {
    return { status: 'none' };
  }

  const parsedTxn = parseSettlementTxn(txnRead.value);
  if (parsedTxn.status === 'empty') {
    return { status: 'none' };
  }
  if (parsedTxn.status === 'version_mismatch') {
    // Never destroy a future-schema transaction journal.
    return { status: 'none', reason: 'version_mismatch' };
  }
  if (parsedTxn.status === 'corrupted') {
    const txnCleared = safeRemoveStorageItem(storage, validTxnKey);
    return {
      status: 'corrupted_cleared',
      metaWritten: false,
      runCleared: false,
      txnCleared,
      reason: parsedTxn.reason,
    };
  }

  const txn = parsedTxn.record;
  const currentMeta = safeInspectMeta(inspectCurrentMeta, storage, metaKey);
  const currentRun = safeInspectRun(inspectCurrentRun, storage, runKey);

  // Case A: Meta ALREADY reflects `txn.metaHashAfter` (either `meta_committed` or `prepared`
  // where crash happened right after writing meta). Complete lingering run + txn cleanup with
  // ZERO double-settlement; if cleanup fails while `txn.phase === 'prepared'`, transition to
  // compact `meta_committed` so Case B still cleans up `runKey` even if meta advances later!
  if (currentMeta.status === 'ok' && currentMeta.metaHash === txn.metaHashAfter) {
    const cleanup = cleanupLingeringRunSlot(storage, runKey, currentRun, txn);
    let txnCleared = false;
    if (cleanup.cleanupComplete) {
      txnCleared = safeRemoveStorageItem(storage, validTxnKey);
    } else if (txn.phase === 'prepared') {
      persistMetaCommittedTxn(storage, validTxnKey, txn);
    }
    return {
      status: 'completed_cleanup',
      txnId: txn.txnId,
      metaWritten: false,
      runCleared: cleanup.runCleared,
      txnCleared,
      ...(!cleanup.cleanupComplete ? { reason: 'run_cleanup_failed' } : {}),
    };
  }

  // Case B: `phase === 'meta_committed'`, meta is valid & diverged from `metaHashBefore` too
  // (a newer meta save happened after commit while the old txn lingered). Clean up matching run
  // and clear the old txn ONLY if cleanup completes!
  if (
    txn.phase === 'meta_committed' &&
    currentMeta.status === 'ok' &&
    currentMeta.metaHash !== txn.metaHashBefore
  ) {
    const cleanup = cleanupLingeringRunSlot(storage, runKey, currentRun, txn);
    const txnCleared = cleanup.cleanupComplete ? safeRemoveStorageItem(storage, validTxnKey) : false;
    return {
      status: 'completed_cleanup',
      txnId: txn.txnId,
      metaWritten: false,
      runCleared: cleanup.runCleared,
      txnCleared,
      reason: cleanup.cleanupComplete ? 'meta_advanced' : 'run_cleanup_failed',
    };
  }

  // Never overwrite or disturb a future-schema meta save.
  if (currentMeta.status === 'version_mismatch') {
    return {
      status: 'rolled_back_stale',
      txnId: txn.txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'meta_version_mismatch',
    };
  }

  // Fail closed when `inspectCurrentMeta` threw or reported `unreadable` (e.g. transient
  // `metaKey` read failure or non-recoverable corruption): preserve `metaKey`, `runKey`, and
  // `txnKey` untouched for next boot retry (symmetric with `safeInspectRun`).
  if (currentMeta.status === 'unreadable') {
    return {
      status: 'rolled_back_stale',
      txnId: txn.txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'meta_unreadable',
    };
  }

  // Case C: `phase === 'prepared'` where meta has NOT advanced beyond `metaHashBefore`
  // (including a missing/0-byte torn meta write or torn JSON with no `.bak`, reported as
  // `empty` or `recoverable_corrupted`).
  const metaEligibleForRollForward =
    currentMeta.status === 'empty' ||
    (currentMeta.status === 'ok' && currentMeta.metaHash === txn.metaHashBefore) ||
    currentMeta.status === 'recoverable_corrupted';

  if (
    txn.phase === 'prepared' &&
    metaEligibleForRollForward &&
    txn.pendingMetaPayload !== undefined
  ) {
    if (validatePendingMetaPayload !== undefined) {
      const validated = safeValidatePendingMeta(
        validatePendingMetaPayload,
        txn.pendingMetaPayload,
      );
      if (!validated.ok || validated.metaHash !== txn.metaHashAfter) {
        // Tampered or mismatched pending meta payload: fail closed, clear corrupt txn only.
        const txnCleared = safeRemoveStorageItem(storage, validTxnKey);
        return {
          status: 'corrupted_cleared',
          txnId: txn.txnId,
          metaWritten: false,
          runCleared: false,
          txnCleared,
          reason: 'invalid_pending_meta_payload',
        };
      }

      // Snapshot existing primary meta BEFORE roll-forward writes so we can detect torn writes.
      const preExistingMetaRead = safeGetStorageItem(storage, metaKey);
      const preExistingMeta = preExistingMetaRead.ok ? preExistingMetaRead.value : null;
      const isPrimaryMetaTorn = (): boolean =>
        isPrimaryPayloadTorn(
          storage,
          metaKey,
          preExistingMeta,
          txn.pendingMetaPayload!,
          validateExistingMeta,
        );

      // Roll forward: write validated `pendingMetaPayload` to `metaKey`, then clear run + txn.
      let metaWrite = atomicWriteWithShadowBackup({
        storage,
        primaryKey: metaKey,
        nextPayload: txn.pendingMetaPayload,
        validateExistingPrimary: validateExistingMeta,
        reclaimBackupOnQuota: true,
      });

      let txnShrunkToCompact = false;
      let clearedRunDuringRollForward = false;
      let runLostOnFailedRestore = false;

      if (!metaWrite.ok && !isPrimaryMetaTorn()) {
        // Shrink `txnKey` to compact first to free duplicate payload quota, then retry.
        const compactJson = serializeSettlementTxn({
          schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
          txnId: txn.txnId,
          runStateHash: txn.runStateHash,
          metaHashBefore: txn.metaHashBefore,
          metaHashAfter: txn.metaHashAfter,
          phase: 'prepared',
          createdAt: txn.createdAt,
        });
        if (compactJson !== null && safeSetStorageItem(storage, validTxnKey, compactJson)) {
          txnShrunkToCompact = true;
          metaWrite = atomicWriteWithShadowBackup({
            storage,
            primaryKey: metaKey,
            nextPayload: txn.pendingMetaPayload,
            validateExistingPrimary: validateExistingMeta,
            reclaimBackupOnQuota: true,
          });
        }

        // If still quota-constrained (and NOT torn) and the lingering run matches this txn,
        // gate destructive run.bak/run eviction on storage writability (`txnShrunkToCompact`
        // OR 0-delta in-place rewrite of `runKey`) so read-only storage NEVER deletes run data!
        if (!metaWrite.ok && !isPrimaryMetaTorn() && shouldClearLingeringRun(currentRun, txn)) {
          const runRead = safeGetStorageItem(storage, runKey);
          const runRaw = runRead.ok ? runRead.value : null;
          const storageAcceptsWrites =
            txnShrunkToCompact ||
            (runRaw !== null && safeSetStorageItem(storage, runKey, runRaw));

          if (storageAcceptsWrites) {
            const runBackupKey = getBackupStorageKey(runKey);
            const runBackupRead = safeGetStorageItem(storage, runBackupKey);
            if (
              runBackupRead.ok &&
              runBackupRead.value !== null &&
              safeRemoveStorageItem(storage, runBackupKey)
            ) {
              metaWrite = atomicWriteWithShadowBackup({
                storage,
                primaryKey: metaKey,
                nextPayload: txn.pendingMetaPayload,
                validateExistingPrimary: validateExistingMeta,
                reclaimBackupOnQuota: true,
              });
            }
            if (
              !metaWrite.ok &&
              !isPrimaryMetaTorn() &&
              runRaw !== null &&
              safeRemoveStorageItem(storage, runKey)
            ) {
              metaWrite = atomicWriteWithShadowBackup({
                storage,
                primaryKey: metaKey,
                nextPayload: txn.pendingMetaPayload,
                validateExistingPrimary: validateExistingMeta,
                reclaimBackupOnQuota: true,
              });
              if (metaWrite.ok) {
                clearedRunDuringRollForward = true;
              } else {
                const runRestored = safeSetStorageItem(storage, runKey, runRaw);
                if (!runRestored) {
                  runLostOnFailedRestore = true;
                }
              }
            }
          }
        }
      }

      if (metaWrite.ok) {
        const cleanup: RunCleanupOutcome = clearedRunDuringRollForward
          ? { runCleared: true, cleanupComplete: ensureBackupKeyAbsent(storage, runKey) }
          : cleanupLingeringRunSlot(storage, runKey, currentRun, txn);
        let txnCleared = false;
        if (cleanup.cleanupComplete) {
          txnCleared = safeRemoveStorageItem(storage, validTxnKey);
        } else {
          // Meta roll-forward succeeded, but run/run.bak cleanup failed: transition `txnKey` to
          // compact `meta_committed` instead of deleting it so next boot finishes cleanup!
          persistMetaCommittedTxn(storage, validTxnKey, txn);
        }
        return {
          status: 'rolled_forward',
          txnId: txn.txnId,
          metaWritten: true,
          runCleared: cleanup.runCleared,
          txnCleared,
          ...(!cleanup.cleanupComplete ? { reason: 'run_cleanup_failed' } : {}),
        };
      }

      // Roll-forward write failed: if we shrunk `txnKey` during retry, restore the original
      // full `txnRead.value` (with `pendingMetaPayload`) so the next boot can still roll forward!
      if (txnShrunkToCompact) {
        safeSetStorageItem(storage, validTxnKey, txnRead.value);
      }
      return {
        status: 'rolled_back_stale',
        txnId: txn.txnId,
        metaWritten: false,
        runCleared: runLostOnFailedRestore,
        txnCleared: false,
        reason: 'roll_forward_write_failed',
      };
    }
  }

  // Case D: Roll back stale transaction (either compact `prepared` without `pendingMetaPayload`,
  // `meta` diverged independently, or `meta` not at `metaHashAfter`). Clear ONLY `txnKey` and
  // leave `metaKey` and `runKey` completely untouched!
  const reason =
    currentMeta.status === 'ok' &&
    currentMeta.metaHash !== txn.metaHashBefore &&
    currentMeta.metaHash !== txn.metaHashAfter
      ? 'meta_diverged'
      : 'no_pending_payload';

  const txnCleared = safeRemoveStorageItem(storage, validTxnKey);
  return {
    status: 'rolled_back_stale',
    txnId: txn.txnId,
    metaWritten: false,
    runCleared: false,
    txnCleared,
    reason,
  };
}
