/**
 * Deterministic Run Replay Recorder, Verifier, & Portable `NCR1` Replay Codec
 * for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**`; imports simulation entry points and types
 *   strictly from `../sim/index` (zero deep imports into `src/sim/*`).
 * - Strictly acyclic DAG within `src/save/**`:
 *   `chronicleCore.ts -> progression.ts -> chronicle.ts -> replay.ts`.
 * - Pure browser + Node portable runtime: self-contained UTF-8 + base64url + dual-domain
 *   64-bit checksum and FNV-1a fingerprinting with zero Node-only built-ins, zero
 *   locale-dependent sorting, and zero non-deterministic randomness.
 * - Wall-clock `createdAt` lives ONLY in outer `ReplayLogV1` metadata when an explicit
 *   `now` clock is supplied, never inside `RunState`.
 */

import { CONTENT_PACK } from '../data/content-pack';
import {
  createRun,
  stateHash,
  step,
  type AltarChoice,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type Direction,
  type EliteTrialChoice,
  type Input,
  type Loadout,
  type RunPhase,
  type RunState,
  type SanctuaryChoice,
  type StarterCreatureSpec,
  type VaultChoice,
} from '../sim/index';
import {
  META_HASH_HEX_REGEX,
  computeBackupChecksum,
  normalizeTransferCodeInput,
} from './chronicle';
import {
  MAX_BEST_FLOOR,
  MAX_BOUNDED_RUN_INT,
  MAX_CODEX_ENTRIES,
  MAX_ID_ARRAY_LEN,
  MAX_ID_LENGTH,
  compareCodeUnits,
  containsUnsafeOwnKey,
  hasOnlyAllowedKeys,
  isBoundedNonNegInt,
  isBoundedPositiveInt,
  isNonNegSafeInt,
  isPlainRecord,
  isSafeInt,
  isUnsafeKey,
  isValidBoundedId,
  isValidNonEmptyId,
} from './chronicleCore';

export const REPLAY_SCHEMA_VERSION = 1 as const;
export const REPLAY_CODE_PREFIX = 'NCR1' as const;
export const REPLAY_STORAGE_KEY = 'nightcodex.replay.v1' as const;
export const MAX_REPLAY_INPUTS = 50000 as const;
export const MAX_REPLAY_CHECKPOINTS = 5000 as const;
export const MAX_REPLAY_JSON_CHARS = 512 * 1024;
export const MAX_REPLAY_CODE_CHARS = 1024 * 1024;
export const DEFAULT_REPLAY_CHECKPOINT_INTERVAL = 25 as const;

const MAX_REPLAY_LABEL_LEN = 256 as const;
const MAX_INPUT_INDEX = 1024 as const;
const UINT32_MAX = 0xffffffff;
const UTF8_DECODE_CHUNK_SIZE = 4096 as const;
const MAX_CONTENT_PACK_HASH_DEPTH = 32 as const;
const MAX_CONTENT_PACK_HASH_NODES = 100_000 as const;
const MAX_CONTENT_PACK_SECTION_ITEMS = 8_192 as const;
const MAX_RAW_REPLAY_LABEL_SCAN = 4_096 as const;
const MAX_RAW_ID_LENGTH = MAX_ID_LENGTH * 2;

const CONTENT_FINGERPRINT_HEX_REGEX = /^[0-9a-f]{16}$/;
const STATE_HASH_HEX_REGEX = /^[0-9a-f]{32}$/;
const REPLAY_PREFIX_FORMAT_REGEX = /^[A-Za-z0-9]+$/;
const REPLAY_VERSIONED_PREFIX_REGEX = /^NCR(\d+)$/;

const VALID_RUN_PHASES: ReadonlySet<string> = new Set<RunPhase>([
  'explore',
  'battle',
  'reward',
  'gameover',
  'victory',
]);

const VALID_DIRECTIONS: ReadonlySet<string> = new Set<Direction>([
  'up',
  'down',
  'left',
  'right',
]);

const VALID_SANCTUARY_CHOICES: ReadonlySet<string> = new Set<SanctuaryChoice>([
  'kindle',
  'meditate',
  'leave',
]);

const VALID_VAULT_CHOICES: ReadonlySet<string> = new Set<VaultChoice>([
  'plunder',
  'skim',
  'leave',
]);

const VALID_ALTAR_CHOICES: ReadonlySet<string> = new Set<AltarChoice>(['offer', 'leave']);

const VALID_ELITE_TRIAL_CHOICES: ReadonlySet<string> = new Set<EliteTrialChoice>([
  'accept',
  'leave',
]);

const REPLAY_BOOLEAN_LOADOUT_FLAGS = [
  'rollStarterAffixes',
  'shrineChoiceMode',
  'sanctuaryMode',
  'vaultMode',
  'altarMode',
  'eliteTrialMode',
  'secretRoomMode',
  'trapMode',
  'floorThemeMode',
  'dedupeFloorEncounters',
  'battleRewardMode',
  'relicSynergyMode',
] as const;

type ReplayBooleanLoadoutFlag = (typeof REPLAY_BOOLEAN_LOADOUT_FLAGS)[number];

const DEFAULT_LIVE_SIM_STARTER_PARTY: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

const VALID_REPLAY_LOG_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'seed',
  'contentFingerprint',
  'loadout',
  'inputs',
  'initialStateHash',
  'finalStateHash',
  'checkpoints',
  'createdAt',
  'metadata',
]);

const VALID_REPLAY_LOADOUT_KEYS: ReadonlySet<string> = new Set([
  'starterParty',
  'codex',
  'unlockedRelicIds',
  'startingRelicIds',
  'difficultyId',
  'maxFloors',
  ...REPLAY_BOOLEAN_LOADOUT_FLAGS,
]);

const VALID_LOADOUT_INPUT_KEYS: ReadonlySet<string> = new Set([
  ...VALID_REPLAY_LOADOUT_KEYS,
  'content',
]);

const VALID_STARTER_SPEC_KEYS: ReadonlySet<string> = new Set(['speciesId', 'affixes']);

const VALID_REPLAY_CODEX_KEYS: ReadonlySet<string> = new Set([
  'entries',
  'pactedSpeciesCount',
  'totalSpeciesCount',
  'globalBonusBp',
]);

const VALID_REPLAY_CODEX_ENTRY_KEYS: ReadonlySet<string> = new Set([
  'speciesId',
  'seenCount',
  'pactedCount',
  'discoveredAffixes',
]);

const VALID_REPLAY_CHECKPOINT_KEYS: ReadonlySet<string> = new Set([
  'frame',
  'stateHash',
  'floor',
  'phase',
]);

const VALID_REPLAY_METADATA_KEYS: ReadonlySet<string> = new Set([
  'label',
  'finalPhase',
  'floorReached',
]);

const INPUT_KEYS_TYPE_ONLY: ReadonlySet<string> = new Set(['type']);
const INPUT_KEYS_MOVE: ReadonlySet<string> = new Set(['type', 'dir']);
const INPUT_KEYS_USE_SKILL: ReadonlySet<string> = new Set(['type', 'skillIndex', 'targetIndex']);
const INPUT_KEYS_SWITCH_ACTIVE: ReadonlySet<string> = new Set(['type', 'memberIndex']);
const INPUT_KEYS_ATTEMPT_PACT: ReadonlySet<string> = new Set([
  'type',
  'targetIndex',
  'replaceSlotIndex',
]);
const INPUT_KEYS_CHOOSE_REWARD: ReadonlySet<string> = new Set(['type', 'optionIndex']);
const INPUT_KEYS_CHOICE: ReadonlySet<string> = new Set(['type', 'choice']);
const INPUT_KEYS_RESTART: ReadonlySet<string> = new Set(['type', 'seed']);

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_DECODE_TABLE: Readonly<Int16Array> = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
    table[BASE64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export interface ReplayLoadoutSnapshot {
  readonly starterParty: readonly StarterCreatureSpec[];
  readonly codex?: CodexSnapshot;
  readonly unlockedRelicIds?: readonly string[];
  readonly startingRelicIds?: readonly string[];
  readonly difficultyId?: string;
  readonly maxFloors?: number;
  readonly rollStarterAffixes?: boolean;
  readonly shrineChoiceMode?: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly trapMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly dedupeFloorEncounters?: boolean;
  readonly battleRewardMode?: boolean;
  readonly relicSynergyMode?: boolean;
}

export interface ReplayCheckpoint {
  readonly frame: number;
  readonly stateHash: string;
  readonly floor?: number;
  readonly phase?: RunPhase;
}

export interface ReplayMetadata {
  readonly label?: string;
  readonly finalPhase?: RunPhase;
  readonly floorReached?: number;
}

export interface ReplayLogV1 {
  readonly schemaVersion: typeof REPLAY_SCHEMA_VERSION;
  readonly seed: number;
  readonly contentFingerprint: string;
  readonly loadout: ReplayLoadoutSnapshot;
  readonly inputs: readonly Input[];
  readonly initialStateHash: string;
  readonly finalStateHash: string;
  readonly checkpoints: readonly ReplayCheckpoint[];
  readonly createdAt?: number;
  readonly metadata?: ReplayMetadata;
}

export type ReplayEncodeResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly reason: string };

export type ReplayDecodeResult =
  | { readonly ok: true; readonly log: ReplayLogV1 }
  | { readonly ok: false; readonly reason: string };

export type ReplayVerificationFailureReason =
  | 'invalid_replay_log'
  | 'invalid_options'
  | 'invalid_content_pack'
  | 'content_fingerprint_mismatch'
  | 'initial_hash_mismatch'
  | 'checkpoint_hash_mismatch'
  | 'checkpoint_metadata_mismatch'
  | 'final_hash_mismatch'
  | 'final_metadata_mismatch'
  | 'save_roundtrip_hash_mismatch'
  | 'step_error';

export interface ReplayVerificationResult {
  readonly ok: boolean;
  readonly reason?: ReplayVerificationFailureReason;
  readonly totalFrames: number;
  readonly verifiedFrames: number;
  readonly firstDivergenceFrame: number | null;
  readonly expectedHash?: string;
  readonly actualHash?: string;
  readonly initialStateHash?: string;
  readonly finalStateHash?: string;
  readonly finalState?: RunState;
  readonly roundTripFramesChecked: readonly number[];
}

export interface ReplayRecorderOptions {
  readonly content?: ContentPack;
  readonly checkpointInterval?: number;
  readonly now?: () => number;
  readonly label?: string;
}

export interface ReplayRecorder {
  readonly initialState: RunState;
  getCurrentState(): RunState;
  getFrameCount(): number;
  recordStep(input: Input): RunState;
  recordTransition(input: Input, nextState: RunState): void;
  finalize(): ReplayLogV1;
}

export interface ReplayRunOptions {
  readonly content?: ContentPack;
  readonly verifyContentFingerprint?: boolean;
  readonly saveRoundTripFrames?: readonly number[];
  readonly onRoundTripState?: (state: RunState, frame: number) => RunState;
  readonly maxFrames?: number;
}

export interface LiveSimRecordedStepLike {
  readonly frameIndex: number;
  readonly input: Input;
  readonly stateHash: string;
  readonly phase: RunPhase;
  readonly floor: number;
}

export interface LiveSimResultLike {
  readonly seed: number;
  readonly maxFloors: number;
  readonly recordedSteps?: readonly LiveSimRecordedStepLike[];
  readonly initialStateHash?: string;
  readonly finalStateHash: string;
}

export interface BuildReplayFromLiveSimOptions {
  readonly starterParty?: readonly StarterCreatureSpec[];
  readonly loadoutPatch?: Partial<ReplayLoadoutSnapshot>;
  readonly content?: ContentPack;
  readonly checkpointInterval?: number;
  readonly now?: () => number;
  readonly label?: string;
}

export type BuildReplayFromLiveSimResult =
  | { readonly ok: true; readonly log: ReplayLogV1 }
  | { readonly ok: false; readonly reason: string };

export interface ReplayStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type SaveRunReplayErrorReason =
  | 'storage_unavailable'
  | 'invalid_options'
  | 'invalid_replay_log'
  | 'oversized'
  | 'future_version_protected'
  | 'quota_or_write_error';

export interface SaveRunReplayOptions {
  /**
   * When `true`, refuses to overwrite a valid-format future-version replay payload (`NCR2+`),
   * returning `{ ok: false, reason: 'future_version_protected' }` with zero `setItem` calls.
   */
  readonly preserveFutureVersion?: boolean;
}

export type SaveRunReplayResult =
  | { readonly ok: true; readonly codeLength: number }
  | { readonly ok: false; readonly reason: SaveRunReplayErrorReason };

export interface LoadRunReplayOptions {
  readonly content?: ContentPack;
  readonly expectedFinalStateHash?: string;
  readonly cleanupOnError?: boolean;
}

export type LoadRunReplayErrorReason =
  | 'storage_unavailable'
  | 'invalid_options'
  | 'invalid_content_pack'
  | 'corrupted'
  | 'unsupported_version'
  | 'content_fingerprint_mismatch'
  | 'state_hash_mismatch';

export type LoadRunReplayResult =
  | { readonly status: 'empty' }
  | { readonly status: 'ok'; readonly log: ReplayLogV1 }
  | { readonly status: 'error'; readonly reason: LoadRunReplayErrorReason };

export interface ClearRunReplayOptions {
  /**
   * When `true`, leaves future-version replay payloads (`NCR2+`) untouched instead of
   * deleting them, mirroring `loadRunReplayLog`'s forward-compatibility safety guarantee.
   */
  readonly preserveFutureVersion?: boolean;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers: Seed, Canonical Dual-Lane Hasher, UTF-8, Base64url
// ---------------------------------------------------------------------------

function normalizeSeedUint32(seed: number): number {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) {
    throw new RangeError(`Replay seed must be a finite number, received: ${String(seed)}`);
  }
  return (seed | 0) >>> 0;
}

function isUint32Int(value: unknown): value is number {
  return isSafeInt(value) && value >= 0 && value <= UINT32_MAX;
}

type OwnDataPropResult =
  | { readonly ok: true; readonly present: true; readonly value: unknown }
  | { readonly ok: true; readonly present: false; readonly value: undefined }
  | { readonly ok: false };

function readOwnDataProp(obj: object, key: PropertyKey): OwnDataPropResult {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (desc === undefined) {
    return { ok: true, present: false, value: undefined };
  }
  if (!('value' in desc) || desc.get !== undefined || desc.set !== undefined) {
    return { ok: false };
  }
  return { ok: true, present: true, value: desc.value };
}

function readOwnDataIndex(
  arr: readonly unknown[],
  index: number,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const desc = Object.getOwnPropertyDescriptor(arr, index);
  if (
    desc === undefined ||
    !('value' in desc) ||
    desc.get !== undefined ||
    desc.set !== undefined
  ) {
    return { ok: false };
  }
  return { ok: true, value: desc.value };
}

function readPlainArrayLength(value: unknown, maxLen: number, minLen = 0): number | null {
  if (!Array.isArray(value)) {
    return null;
  }
  if (Object.getPrototypeOf(value) !== Array.prototype || hasOwnUnsafeKey(value)) {
    return null;
  }
  const lenProp = readOwnDataProp(value, 'length');
  if (!lenProp.ok || !lenProp.present || !isNonNegSafeInt(lenProp.value)) {
    return null;
  }
  const len = lenProp.value;
  if (value.length !== len || len < minLen || len > maxLen) {
    return null;
  }
  return len;
}

function hasOwnUnsafeKey(value: object): boolean {
  return (
    Object.prototype.hasOwnProperty.call(value, '__proto__') ||
    Object.prototype.hasOwnProperty.call(value, 'constructor') ||
    Object.prototype.hasOwnProperty.call(value, 'prototype')
  );
}

function isNonPlainObject(value: object): boolean {
  if (
    value instanceof Map ||
    value instanceof Set ||
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    !isPlainRecord(value)
  ) {
    return true;
  }
  const tagProp = readOwnDataProp(value, Symbol.toStringTag);
  if (!tagProp.ok || tagProp.present) {
    return true;
  }
  return Object.prototype.toString.call(value) !== '[object Object]';
}

function parseSafeReplayIdArray(
  value: unknown,
  requireUnique = false,
  maxItems: number = MAX_ID_ARRAY_LEN,
  maxIdLen: number = MAX_ID_LENGTH,
): string[] | null {
  const len = readPlainArrayLength(value, maxItems, 0);
  if (len === null) {
    return null;
  }
  const arr = value as readonly unknown[];
  const seen = requireUnique ? new Set<string>() : null;
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    const elem = readOwnDataIndex(arr, i);
    if (!elem.ok || !isValidBoundedId(elem.value, maxIdLen)) {
      return null;
    }
    if (seen !== null) {
      if (seen.has(elem.value)) {
        return null;
      }
      seen.add(elem.value);
    }
    out.push(elem.value);
  }
  return out;
}

function clampPeakFloor(state: RunState): number {
  return Math.max(
    1,
    Math.min(MAX_BEST_FLOOR, Math.max(state.floor, state.stats.maxFloorReached)),
  );
}

function isValidRecorderRunState(value: unknown): value is RunState {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const floorProp = readOwnDataProp(value, 'floor');
  const phaseProp = readOwnDataProp(value, 'phase');
  const statsProp = readOwnDataProp(value, 'stats');
  if (
    !floorProp.ok ||
    !phaseProp.ok ||
    !statsProp.ok ||
    !isBoundedPositiveInt(floorProp.value, MAX_BEST_FLOOR) ||
    typeof phaseProp.value !== 'string' ||
    !VALID_RUN_PHASES.has(phaseProp.value) ||
    statsProp.value === null ||
    typeof statsProp.value !== 'object' ||
    Array.isArray(statsProp.value)
  ) {
    return false;
  }
  const maxFloorProp = readOwnDataProp(statsProp.value, 'maxFloorReached');
  return maxFloorProp.ok && isBoundedPositiveInt(maxFloorProp.value, MAX_BEST_FLOOR);
}

function cloneDenseStringArray(
  value: unknown,
  label: string,
  trimItems: boolean,
  maxLen: number = MAX_ID_ARRAY_LEN,
  maxItemLen: number = MAX_ID_LENGTH,
): string[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be a dense plain array of strings`);
  }
  if (Object.getPrototypeOf(value) !== Array.prototype || hasOwnUnsafeKey(value)) {
    throw new TypeError(`${label} must be a dense plain array of strings`);
  }
  const lenProp = readOwnDataProp(value, 'length');
  if (!lenProp.ok || !lenProp.present || !isNonNegSafeInt(lenProp.value) || value.length !== lenProp.value) {
    throw new TypeError(`${label} must be a dense plain array of strings`);
  }
  const len = lenProp.value;
  if (len > maxLen) {
    throw new RangeError(`${label} exceeds maximum length (${String(maxLen)})`);
  }
  const rawMaxLen = trimItems ? maxItemLen * 2 : maxItemLen;
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    const elem = readOwnDataIndex(value, i);
    if (!elem.ok) {
      throw new TypeError(`${label} cannot contain sparse holes or accessor properties`);
    }
    const item = elem.value;
    if (typeof item !== 'string') {
      throw new TypeError(`${label}[${String(i)}] must be a string`);
    }
    if (item.length > rawMaxLen) {
      throw new RangeError(`${label}[${String(i)}] exceeds maximum string length`);
    }
    if (trimItems) {
      const trimmed = item.trim();
      if (trimmed.length > maxItemLen) {
        throw new RangeError(`${label}[${String(i)}] exceeds maximum ID length`);
      }
      out.push(trimmed);
    } else {
      out.push(item);
    }
  }
  return out;
}

function truncateReplayLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0) {
    return undefined;
  }
  let scanEnd: number =
    raw.length > MAX_RAW_REPLAY_LABEL_SCAN ? MAX_RAW_REPLAY_LABEL_SCAN : raw.length;
  if (scanEnd < raw.length && scanEnd > 0) {
    const boundaryCode = raw.charCodeAt(scanEnd - 1);
    if (boundaryCode >= 0xd800 && boundaryCode <= 0xdbff) {
      scanEnd -= 1;
    }
  }
  const boundedRaw = scanEnd < raw.length ? raw.slice(0, scanEnd) : raw;
  const trimmed = boundedRaw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (trimmed.length <= MAX_REPLAY_LABEL_LEN) {
    return trimmed;
  }
  let end: number = MAX_REPLAY_LABEL_LEN;
  const lastCode = trimmed.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return end > 0 ? trimmed.slice(0, end) : undefined;
}

function safeTimestampFromClock(now?: () => number): number | undefined {
  if (now === undefined) {
    return undefined;
  }
  const raw = now();
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(raw));
}

function resolveCheckpointInterval(rawInterval: number | undefined): number {
  if (rawInterval === undefined) {
    return DEFAULT_REPLAY_CHECKPOINT_INTERVAL;
  }
  if (typeof rawInterval !== 'number' || !Number.isFinite(rawInterval)) {
    return DEFAULT_REPLAY_CHECKPOINT_INTERVAL;
  }
  const floored = Math.floor(rawInterval);
  if (floored <= 0) {
    return 0;
  }
  return Math.min(MAX_REPLAY_INPUTS, floored);
}

function fmix32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

class DualFnv1a64 {
  private h0 = 0x811c9dc5;
  private h1 = 0x9e3779b9;

  private updateByte(byte: number): void {
    const b = byte & 0xff;
    this.h0 = Math.imul(this.h0 ^ b, 0x01000193) >>> 0;
    this.h1 = Math.imul(this.h1 ^ (b ^ 0xa5), 0x85ebca6b) >>> 0;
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

  public digestHex16(): string {
    const lane0 = fmix32(this.h0);
    const lane1 = fmix32((this.h1 ^ (lane0 >>> 7)) >>> 0);
    return `${lane0.toString(16).padStart(8, '0')}${lane1.toString(16).padStart(8, '0')}`;
  }
}

function feedCanonicalHashValue(
  value: unknown,
  hasher: DualFnv1a64,
  ancestors: Set<object>,
  budget: { remaining: number },
  depth = 0,
): void {
  if (depth > MAX_CONTENT_PACK_HASH_DEPTH) {
    throw new RangeError(
      `computeContentPackFingerprint exceeded maximum recursion depth (${String(MAX_CONTENT_PACK_HASH_DEPTH)})`,
    );
  }
  budget.remaining -= 1;
  if (budget.remaining < 0) {
    throw new RangeError(
      `computeContentPackFingerprint exceeded maximum node budget (${String(MAX_CONTENT_PACK_HASH_NODES)})`,
    );
  }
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
        throw new RangeError(
          `computeContentPackFingerprint cannot hash non-finite number: ${String(value)}`,
        );
      }
      const normalized = Object.is(value, -0) ? 0 : value;
      hasher.updateAscii(`D${String(normalized)};`);
      return;
    }
    case 'string':
      hasher.updateAscii(`S${String(value.length)}:`);
      hasher.updateUtf16(value);
      hasher.updateAscii(';');
      return;
    case 'object': {
      if (ancestors.has(value)) {
        throw new TypeError('computeContentPackFingerprint encountered a circular reference');
      }
      if (Array.isArray(value)) {
        const len = readPlainArrayLength(value, MAX_CONTENT_PACK_HASH_NODES, 0);
        if (len === null) {
          throw new TypeError('computeContentPackFingerprint encountered a non-plain array');
        }
        ancestors.add(value);
        try {
          hasher.updateAscii(`A${String(len)}[`);
          for (let i = 0; i < len; i += 1) {
            const elem = readOwnDataIndex(value, i);
            if (!elem.ok) {
              throw new TypeError(
                'computeContentPackFingerprint encountered a sparse array hole or accessor element',
              );
            }
            feedCanonicalHashValue(elem.value, hasher, ancestors, budget, depth + 1);
            hasher.updateAscii(',');
          }
          hasher.updateAscii(']');
          return;
        } finally {
          ancestors.delete(value);
        }
      }
      if (isNonPlainObject(value)) {
        throw new TypeError('computeContentPackFingerprint encountered a non-plain object');
      }
      ancestors.add(value);
      try {
        const rawKeys = Object.keys(value);
        if (rawKeys.length > budget.remaining) {
          throw new RangeError('ContentPack exceeds canonical fingerprint node limit');
        }
        rawKeys.sort(compareCodeUnits);
        const definedEntries: Array<readonly [string, unknown]> = [];
        for (let i = 0; i < rawKeys.length; i += 1) {
          const key = rawKeys[i]!;
          const prop = readOwnDataProp(value, key);
          if (!prop.ok) {
            throw new TypeError(
              'computeContentPackFingerprint does not support accessor properties',
            );
          }
          if (prop.present && prop.value !== undefined) {
            definedEntries.push([key, prop.value]);
          } else {
            budget.remaining -= 1;
            if (budget.remaining < 0) {
              throw new RangeError('ContentPack exceeds canonical fingerprint node limit');
            }
          }
        }
        hasher.updateAscii(`O${String(definedEntries.length)}{`);
        for (let i = 0; i < definedEntries.length; i += 1) {
          const [key, entryValue] = definedEntries[i]!;
          hasher.updateAscii(`K${String(key.length)}:`);
          hasher.updateUtf16(key);
          hasher.updateAscii('=');
          feedCanonicalHashValue(entryValue, hasher, ancestors, budget, depth + 1);
          hasher.updateAscii(',');
        }
        hasher.updateAscii('}');
        return;
      } finally {
        ancestors.delete(value);
      }
    }
    default:
      throw new TypeError(
        `computeContentPackFingerprint cannot hash value of type: ${typeof value}`,
      );
  }
}

function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let codePoint = text.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
      if (i + 1 < text.length) {
        const low = text.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (low - 0xdc00);
          i += 1;
        } else {
          codePoint = 0xfffd;
        }
      } else {
        codePoint = 0xfffd;
      }
    } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      codePoint = 0xfffd;
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

type Utf8DecodeResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'invalid_utf8' | 'oversized' };

function decodeUtf8(bytes: Uint8Array, maxChars?: number): Utf8DecodeResult {
  const limit = maxChars !== undefined ? maxChars : Number.MAX_SAFE_INTEGER;
  const chunks: string[] = [];
  const codeUnits: number[] = [];
  let totalChars = 0;

  const flush = (): void => {
    if (codeUnits.length > 0) {
      chunks.push(String.fromCharCode(...codeUnits));
      codeUnits.length = 0;
    }
  };

  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i]!;
    if (b0 <= 0x7f) {
      totalChars += 1;
      if (totalChars > limit) {
        return { ok: false, reason: 'oversized' };
      }
      codeUnits.push(b0);
      i += 1;
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= bytes.length) return { ok: false, reason: 'invalid_utf8' };
      const b1 = bytes[i + 1]!;
      if ((b1 & 0xc0) !== 0x80) return { ok: false, reason: 'invalid_utf8' };
      totalChars += 1;
      if (totalChars > limit) {
        return { ok: false, reason: 'oversized' };
      }
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      codeUnits.push(cp);
      i += 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= bytes.length) return { ok: false, reason: 'invalid_utf8' };
      const b1 = bytes[i + 1]!;
      const b2 = bytes[i + 2]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) {
        return { ok: false, reason: 'invalid_utf8' };
      }
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) {
        return { ok: false, reason: 'invalid_utf8' };
      }
      totalChars += 1;
      if (totalChars > limit) {
        return { ok: false, reason: 'oversized' };
      }
      codeUnits.push(cp);
      i += 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= bytes.length) return { ok: false, reason: 'invalid_utf8' };
      const b1 = bytes[i + 1]!;
      const b2 = bytes[i + 2]!;
      const b3 = bytes[i + 3]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
        return { ok: false, reason: 'invalid_utf8' };
      }
      const cp =
        ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) {
        return { ok: false, reason: 'invalid_utf8' };
      }
      totalChars += 2;
      if (totalChars > limit) {
        return { ok: false, reason: 'oversized' };
      }
      if (codeUnits.length + 2 > UTF8_DECODE_CHUNK_SIZE) {
        flush();
      }
      const offset = cp - 0x10000;
      codeUnits.push(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      i += 4;
    } else {
      return { ok: false, reason: 'invalid_utf8' };
    }

    if (codeUnits.length >= UTF8_DECODE_CHUNK_SIZE) {
      flush();
    }
  }

  flush();
  return { ok: true, text: chunks.join('') };
}

function encodeBase64Url(bytes: Uint8Array): string {
  const out: string[] = [];
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const triple = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out.push(
      BASE64URL_ALPHABET[(triple >>> 18) & 0x3f]!,
      BASE64URL_ALPHABET[(triple >>> 12) & 0x3f]!,
      BASE64URL_ALPHABET[(triple >>> 6) & 0x3f]!,
      BASE64URL_ALPHABET[triple & 0x3f]!,
    );
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const b0 = bytes[i]!;
    out.push(
      BASE64URL_ALPHABET[(b0 >>> 2) & 0x3f]!,
      BASE64URL_ALPHABET[(b0 & 0x03) << 4]!,
    );
  } else if (rem === 2) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    out.push(
      BASE64URL_ALPHABET[(b0 >>> 2) & 0x3f]!,
      BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)]!,
      BASE64URL_ALPHABET[(b1 & 0x0f) << 2]!,
    );
  }
  return out.join('');
}

function decodeBase64Url(input: string): Uint8Array | null {
  const len = input.length;
  if (len === 0 || len % 4 === 1) {
    return null;
  }
  const outLen = Math.floor((len * 3) / 4);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  const fullQuads = len - (len % 4);
  for (let i = 0; i < fullQuads; i += 4) {
    const c0 = input.charCodeAt(i);
    const c1 = input.charCodeAt(i + 1);
    const c2 = input.charCodeAt(i + 2);
    const c3 = input.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = BASE64URL_DECODE_TABLE[c0]!;
    const v1 = BASE64URL_DECODE_TABLE[c1]!;
    const v2 = BASE64URL_DECODE_TABLE[c2]!;
    const v3 = BASE64URL_DECODE_TABLE[c3]!;
    if ((v0 | v1 | v2 | v3) < 0) return null;
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (triple >>> 16) & 0xff;
    out[outIdx++] = (triple >>> 8) & 0xff;
    out[outIdx++] = triple & 0xff;
  }

  const rem = len % 4;
  if (rem === 2) {
    const c0 = input.charCodeAt(fullQuads);
    const c1 = input.charCodeAt(fullQuads + 1);
    if (c0 >= 128 || c1 >= 128) return null;
    const v0 = BASE64URL_DECODE_TABLE[c0]!;
    const v1 = BASE64URL_DECODE_TABLE[c1]!;
    if ((v0 | v1) < 0 || (v1 & 0x0f) !== 0) return null;
    out[outIdx++] = (v0 << 2) | (v1 >>> 4);
  } else if (rem === 3) {
    const c0 = input.charCodeAt(fullQuads);
    const c1 = input.charCodeAt(fullQuads + 1);
    const c2 = input.charCodeAt(fullQuads + 2);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128) return null;
    const v0 = BASE64URL_DECODE_TABLE[c0]!;
    const v1 = BASE64URL_DECODE_TABLE[c1]!;
    const v2 = BASE64URL_DECODE_TABLE[c2]!;
    if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) return null;
    out[outIdx++] = (v0 << 2) | (v1 >>> 4);
    out[outIdx++] = ((v1 & 0x0f) << 4) | (v2 >>> 2);
  }

  return out;
}

function canonicalizeForJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) {
      out.push(canonicalizeForJson(value[i]));
    }
    return out;
  }
  const src = value as Record<string, unknown>;
  const sortedKeys = Object.keys(src).sort(compareCodeUnits);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const key = sortedKeys[i]!;
    if (isUnsafeKey(key)) {
      continue;
    }
    const prop = src[key];
    if (prop !== undefined) {
      out[key] = canonicalizeForJson(prop);
    }
  }
  return out;
}

function cloneCodexSnapshot(codex: CodexSnapshot): CodexSnapshot {
  if (!isPlainRecord(codex) || !hasOnlyAllowedKeys(codex, VALID_REPLAY_CODEX_KEYS)) {
    throw new TypeError('codex must be a plain CodexSnapshot object');
  }
  const entriesProp = readOwnDataProp(codex, 'entries');
  const pactedProp = readOwnDataProp(codex, 'pactedSpeciesCount');
  const totalProp = readOwnDataProp(codex, 'totalSpeciesCount');
  const bonusProp = readOwnDataProp(codex, 'globalBonusBp');
  if (
    !entriesProp.ok ||
    !entriesProp.present ||
    !pactedProp.ok ||
    !pactedProp.present ||
    !totalProp.ok ||
    !totalProp.present ||
    !bonusProp.ok ||
    !bonusProp.present
  ) {
    throw new TypeError('codex must have plain data properties');
  }
  const rawEntries = entriesProp.value;
  if (!isPlainRecord(rawEntries)) {
    throw new TypeError('codex.entries must be a plain object');
  }
  const rawKeys = Object.keys(rawEntries);
  if (rawKeys.length > MAX_CODEX_ENTRIES) {
    throw new RangeError(`codex.entries exceeds maximum length (${String(MAX_CODEX_ENTRIES)})`);
  }
  const sortedKeys = rawKeys.sort(compareCodeUnits);
  const entries: Record<string, CodexEntry> = {};
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const key = sortedKeys[i]!;
    if (isUnsafeKey(key)) {
      throw new TypeError('codex.entries contains an unsafe key');
    }
    const entryProp = readOwnDataProp(rawEntries, key);
    if (!entryProp.ok || !entryProp.present) {
      throw new TypeError(`codex.entries[${key}] must be a plain data property`);
    }
    const entry = entryProp.value;
    if (!isPlainRecord(entry) || !hasOnlyAllowedKeys(entry, VALID_REPLAY_CODEX_ENTRY_KEYS)) {
      throw new TypeError(`codex.entries[${key}] must be a plain CodexEntry object`);
    }
    const speciesIdProp = readOwnDataProp(entry, 'speciesId');
    const seenProp = readOwnDataProp(entry, 'seenCount');
    const pactedCountProp = readOwnDataProp(entry, 'pactedCount');
    const affixesProp = readOwnDataProp(entry, 'discoveredAffixes');
    if (
      !speciesIdProp.ok ||
      !speciesIdProp.present ||
      !seenProp.ok ||
      !seenProp.present ||
      !pactedCountProp.ok ||
      !pactedCountProp.present ||
      !affixesProp.ok ||
      !affixesProp.present
    ) {
      throw new TypeError(`codex.entries[${key}] must have plain data properties`);
    }
    const discoveredAffixes = cloneDenseStringArray(
      affixesProp.value,
      `codex.entries[${key}].discoveredAffixes`,
      false,
    );
    if (
      !isValidBoundedId(speciesIdProp.value, MAX_ID_LENGTH) ||
      !isNonNegSafeInt(seenProp.value) ||
      !isNonNegSafeInt(pactedCountProp.value)
    ) {
      throw new TypeError(`codex.entries[${key}] contains invalid scalar fields`);
    }
    entries[key] = {
      speciesId: speciesIdProp.value,
      seenCount: seenProp.value,
      pactedCount: pactedCountProp.value,
      discoveredAffixes,
    };
  }
  if (
    !isBoundedNonNegInt(pactedProp.value, MAX_BOUNDED_RUN_INT) ||
    !isBoundedPositiveInt(totalProp.value, MAX_BOUNDED_RUN_INT) ||
    !isBoundedNonNegInt(bonusProp.value, 1000)
  ) {
    throw new TypeError('codex contains invalid scalar counters');
  }
  return {
    entries,
    pactedSpeciesCount: pactedProp.value,
    totalSpeciesCount: totalProp.value,
    globalBonusBp: bonusProp.value,
  };
}

function cloneReplayInput(input: Input): Input {
  switch (input.type) {
    case 'move':
      return { type: 'move', dir: input.dir };
    case 'wait':
      return { type: 'wait' };
    case 'interact':
      return { type: 'interact' };
    case 'use_skill':
      return {
        type: 'use_skill',
        skillIndex: input.skillIndex,
        ...(input.targetIndex !== undefined ? { targetIndex: input.targetIndex } : {}),
      };
    case 'switch_active':
      return { type: 'switch_active', memberIndex: input.memberIndex };
    case 'attempt_pact':
      return {
        type: 'attempt_pact',
        ...(input.targetIndex !== undefined ? { targetIndex: input.targetIndex } : {}),
        ...(input.replaceSlotIndex !== undefined
          ? { replaceSlotIndex: input.replaceSlotIndex }
          : {}),
      };
    case 'flee':
      return { type: 'flee' };
    case 'choose_reward':
      return { type: 'choose_reward', optionIndex: input.optionIndex };
    case 'choose_sanctuary':
      return { type: 'choose_sanctuary', choice: input.choice };
    case 'choose_vault':
      return { type: 'choose_vault', choice: input.choice };
    case 'choose_altar':
      return { type: 'choose_altar', choice: input.choice };
    case 'choose_elite_trial':
      return { type: 'choose_elite_trial', choice: input.choice };
    case 'descend':
      return { type: 'descend' };
    case 'restart':
      return {
        type: 'restart',
        ...(input.seed !== undefined ? { seed: normalizeSeedUint32(input.seed) } : {}),
      };
  }
}

function cloneReplayCheckpoint(cp: ReplayCheckpoint): ReplayCheckpoint {
  return {
    frame: cp.frame,
    stateHash: cp.stateHash,
    ...(cp.floor !== undefined ? { floor: cp.floor } : {}),
    ...(cp.phase !== undefined ? { phase: cp.phase } : {}),
  };
}

// ---------------------------------------------------------------------------
// Content Pack Fingerprinting & Loadout Snapshotting
// ---------------------------------------------------------------------------

function readPlainDenseRecordArray(
  value: unknown,
  fieldName: string,
): Record<string, unknown>[] {
  const len = readPlainArrayLength(value, MAX_CONTENT_PACK_SECTION_ITEMS, 0);
  if (len === null) {
    throw new TypeError(`ContentPack.${fieldName} must be a plain dense array`);
  }
  const arr = value as readonly unknown[];
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < len; i += 1) {
    const elem = readOwnDataIndex(arr, i);
    if (!elem.ok) {
      throw new TypeError(`ContentPack.${fieldName}[${String(i)}] must be a dense data element`);
    }
    const item = elem.value;
    if (item === null || typeof item !== 'object' || Array.isArray(item) || isNonPlainObject(item)) {
      throw new TypeError(`ContentPack.${fieldName}[${String(i)}] must be a plain record object`);
    }
    out.push(item as Record<string, unknown>);
  }
  return out;
}

function readPlainDenseStringArray(value: unknown, fieldName: string): string[] {
  const len = readPlainArrayLength(value, MAX_CONTENT_PACK_SECTION_ITEMS, 0);
  if (len === null) {
    throw new TypeError(`ContentPack.${fieldName} must be a plain dense array`);
  }
  const arr = value as readonly unknown[];
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    const elem = readOwnDataIndex(arr, i);
    if (!elem.ok || typeof elem.value !== 'string') {
      throw new TypeError(`ContentPack.${fieldName}[${String(i)}] must be a string data element`);
    }
    out.push(elem.value);
  }
  return out;
}

let cachedDefaultContentPackFingerprint: string | null = null;

/**
 * Computes a deterministic 16-character lowercase hexadecimal fingerprint over the
 * structural contents of a `ContentPack` (defaults to the live `CONTENT_PACK`).
 */
export function computeContentPackFingerprint(content?: ContentPack): string {
  const pack: unknown = content === undefined ? CONTENT_PACK : content;
  if (pack === CONTENT_PACK && cachedDefaultContentPackFingerprint !== null) {
    return cachedDefaultContentPackFingerprint;
  }
  if (pack === null || typeof pack !== 'object' || Array.isArray(pack) || isNonPlainObject(pack)) {
    throw new TypeError('computeContentPackFingerprint requires a plain ContentPack object');
  }

  const versionProp = readOwnDataProp(pack, 'version');
  if (!versionProp.ok || !versionProp.present || typeof versionProp.value !== 'number') {
    throw new TypeError('ContentPack.version must be a finite number data property');
  }
  if (!Number.isFinite(versionProp.value)) {
    throw new RangeError(
      `computeContentPackFingerprint cannot hash non-finite number: ${String(versionProp.value)}`,
    );
  }

  const speciesProp = readOwnDataProp(pack, 'species');
  const skillsProp = readOwnDataProp(pack, 'skills');
  const affixesProp = readOwnDataProp(pack, 'affixes');
  const relicsProp = readOwnDataProp(pack, 'relics');
  const encountersProp = readOwnDataProp(pack, 'encounters');
  if (
    !speciesProp.ok ||
    !speciesProp.present ||
    !skillsProp.ok ||
    !skillsProp.present ||
    !affixesProp.ok ||
    !affixesProp.present ||
    !relicsProp.ok ||
    !relicsProp.present ||
    !encountersProp.ok ||
    !encountersProp.present
  ) {
    throw new TypeError('ContentPack is missing required plain array sections');
  }

  const unlockRulesProp = readOwnDataProp(pack, 'unlockRules');
  const difficultiesProp = readOwnDataProp(pack, 'difficulties');
  const defaultStartersProp = readOwnDataProp(pack, 'defaultStarterSpeciesIds');
  if (!unlockRulesProp.ok || !difficultiesProp.ok || !defaultStartersProp.ok) {
    throw new TypeError('ContentPack optional sections must be plain data properties');
  }

  const projection: Record<string, unknown> = {
    version: versionProp.value,
    species: readPlainDenseRecordArray(speciesProp.value, 'species'),
    skills: readPlainDenseRecordArray(skillsProp.value, 'skills'),
    affixes: readPlainDenseRecordArray(affixesProp.value, 'affixes'),
    relics: readPlainDenseRecordArray(relicsProp.value, 'relics'),
    encounters: readPlainDenseRecordArray(encountersProp.value, 'encounters'),
    ...(unlockRulesProp.present && unlockRulesProp.value !== undefined
      ? { unlockRules: readPlainDenseRecordArray(unlockRulesProp.value, 'unlockRules') }
      : {}),
    ...(difficultiesProp.present && difficultiesProp.value !== undefined
      ? { difficulties: readPlainDenseRecordArray(difficultiesProp.value, 'difficulties') }
      : {}),
    ...(defaultStartersProp.present && defaultStartersProp.value !== undefined
      ? {
          defaultStarterSpeciesIds: readPlainDenseStringArray(
            defaultStartersProp.value,
            'defaultStarterSpeciesIds',
          ),
        }
      : {}),
  };
  const hasher = new DualFnv1a64();
  hasher.updateAscii('NC-CONTENT-PACK-V1|');
  feedCanonicalHashValue(
    projection,
    hasher,
    new Set<object>(),
    { remaining: MAX_CONTENT_PACK_HASH_NODES },
    0,
  );
  const digest = hasher.digestHex16();
  if (pack === CONTENT_PACK) {
    cachedDefaultContentPackFingerprint = digest;
  }
  return digest;
}

/**
 * Extracts a canonical, JSON-serializable `ReplayLoadoutSnapshot` from a `Loadout`.
 * Preserves `undefined` vs explicit `affixes` arrays for deterministic `rollStarterAffixes`,
 * preserves exact order of `startingRelicIds` / `unlockedRelicIds`, and omits `false`/`undefined`
 * boolean mode flags canonically.
 */
export function snapshotReplayLoadout(loadout: Loadout): ReplayLoadoutSnapshot {
  if (!isPlainRecord(loadout) || !hasOnlyAllowedKeys(loadout, VALID_LOADOUT_INPUT_KEYS)) {
    throw new TypeError('snapshotReplayLoadout requires a plain Loadout object');
  }

  const starterPartyProp = readOwnDataProp(loadout, 'starterParty');
  if (!starterPartyProp.ok || !starterPartyProp.present) {
    throw new TypeError('loadout.starterParty must be a dense plain array');
  }
  const rawStarterParty = starterPartyProp.value;
  if (!Array.isArray(rawStarterParty)) {
    throw new TypeError('loadout.starterParty must be a dense plain array');
  }
  if (
    Object.getPrototypeOf(rawStarterParty) !== Array.prototype ||
    hasOwnUnsafeKey(rawStarterParty)
  ) {
    throw new TypeError('loadout.starterParty must be a dense plain array');
  }
  const partyLenProp = readOwnDataProp(rawStarterParty, 'length');
  if (
    !partyLenProp.ok ||
    !partyLenProp.present ||
    !isNonNegSafeInt(partyLenProp.value) ||
    rawStarterParty.length !== partyLenProp.value
  ) {
    throw new TypeError('loadout.starterParty must be a dense plain array');
  }
  const partyLen = partyLenProp.value;
  if (partyLen < 1 || partyLen > 3) {
    throw new RangeError(
      `loadout.starterParty must contain between 1 and 3 entries, received: ${String(partyLen)}`,
    );
  }

  const starterParty: StarterCreatureSpec[] = [];
  for (let i = 0; i < partyLen; i += 1) {
    const specRes = readOwnDataIndex(rawStarterParty, i);
    if (!specRes.ok) {
      throw new TypeError('loadout.starterParty cannot contain sparse holes or accessors');
    }
    const spec = specRes.value;
    if (!isPlainRecord(spec) || !hasOnlyAllowedKeys(spec, VALID_STARTER_SPEC_KEYS)) {
      throw new TypeError(`loadout.starterParty[${String(i)}] must be a valid StarterCreatureSpec`);
    }
    const speciesIdProp = readOwnDataProp(spec, 'speciesId');
    const affixesProp = readOwnDataProp(spec, 'affixes');
    if (
      !speciesIdProp.ok ||
      !speciesIdProp.present ||
      typeof speciesIdProp.value !== 'string' ||
      !affixesProp.ok
    ) {
      throw new TypeError(`loadout.starterParty[${String(i)}] must be a valid StarterCreatureSpec`);
    }
    if (speciesIdProp.value.length > MAX_RAW_ID_LENGTH) {
      throw new RangeError(`loadout.starterParty[${String(i)}].speciesId exceeds maximum length`);
    }
    const trimmedSpeciesId = speciesIdProp.value.trim();
    if (
      trimmedSpeciesId.length === 0 ||
      trimmedSpeciesId.length > MAX_ID_LENGTH ||
      isUnsafeKey(trimmedSpeciesId)
    ) {
      throw new RangeError(`loadout.starterParty[${String(i)}].speciesId must be a valid non-empty ID`);
    }
    const affixes =
      affixesProp.present && affixesProp.value !== undefined
        ? cloneDenseStringArray(
            affixesProp.value,
            `loadout.starterParty[${String(i)}].affixes`,
            true,
          )
        : undefined;
    starterParty.push({
      speciesId: trimmedSpeciesId,
      ...(affixes !== undefined ? { affixes } : {}),
    });
  }

  const out: {
    starterParty: readonly StarterCreatureSpec[];
    codex?: CodexSnapshot;
    unlockedRelicIds?: readonly string[];
    startingRelicIds?: readonly string[];
    difficultyId?: string;
    maxFloors?: number;
    rollStarterAffixes?: boolean;
    shrineChoiceMode?: boolean;
    sanctuaryMode?: boolean;
    vaultMode?: boolean;
    altarMode?: boolean;
    eliteTrialMode?: boolean;
    secretRoomMode?: boolean;
    trapMode?: boolean;
    floorThemeMode?: boolean;
    dedupeFloorEncounters?: boolean;
    battleRewardMode?: boolean;
    relicSynergyMode?: boolean;
  } = {
    starterParty,
  };

  const codexProp = readOwnDataProp(loadout, 'codex');
  if (!codexProp.ok) {
    throw new TypeError('loadout.codex must be a plain data property');
  }
  if (codexProp.present && codexProp.value !== undefined) {
    out.codex = cloneCodexSnapshot(codexProp.value as CodexSnapshot);
  }

  const unlockedProp = readOwnDataProp(loadout, 'unlockedRelicIds');
  if (!unlockedProp.ok) {
    throw new TypeError('loadout.unlockedRelicIds must be a plain data property');
  }
  if (unlockedProp.present && unlockedProp.value !== undefined) {
    out.unlockedRelicIds = cloneDenseStringArray(
      unlockedProp.value,
      'loadout.unlockedRelicIds',
      true,
    );
  }

  const startingProp = readOwnDataProp(loadout, 'startingRelicIds');
  if (!startingProp.ok) {
    throw new TypeError('loadout.startingRelicIds must be a plain data property');
  }
  if (startingProp.present && startingProp.value !== undefined) {
    out.startingRelicIds = cloneDenseStringArray(
      startingProp.value,
      'loadout.startingRelicIds',
      true,
    );
  }

  const difficultyProp = readOwnDataProp(loadout, 'difficultyId');
  if (!difficultyProp.ok) {
    throw new TypeError('loadout.difficultyId must be a plain data property');
  }
  if (difficultyProp.present && difficultyProp.value !== undefined) {
    if (typeof difficultyProp.value !== 'string') {
      throw new TypeError('loadout.difficultyId must be a string when provided');
    }
    if (difficultyProp.value.length > MAX_RAW_ID_LENGTH) {
      throw new RangeError('loadout.difficultyId exceeds maximum length');
    }
    const trimmedDifficulty = difficultyProp.value.trim();
    if (trimmedDifficulty.length > MAX_ID_LENGTH) {
      throw new RangeError('loadout.difficultyId exceeds maximum ID length');
    }
    if (trimmedDifficulty.length > 0) {
      out.difficultyId = trimmedDifficulty;
    }
  }

  const maxFloorsProp = readOwnDataProp(loadout, 'maxFloors');
  if (!maxFloorsProp.ok) {
    throw new TypeError('loadout.maxFloors must be a plain data property');
  }
  if (maxFloorsProp.present && maxFloorsProp.value !== undefined) {
    if (!isBoundedPositiveInt(maxFloorsProp.value, MAX_BEST_FLOOR)) {
      throw new TypeError('loadout.maxFloors must be a positive integer within bounds');
    }
    out.maxFloors = maxFloorsProp.value;
  }

  for (let i = 0; i < REPLAY_BOOLEAN_LOADOUT_FLAGS.length; i += 1) {
    const flag: ReplayBooleanLoadoutFlag = REPLAY_BOOLEAN_LOADOUT_FLAGS[i]!;
    const flagProp = readOwnDataProp(loadout, flag);
    if (!flagProp.ok) {
      throw new TypeError(`loadout.${flag} must be a plain data property`);
    }
    if (flagProp.present && flagProp.value !== undefined) {
      if (typeof flagProp.value !== 'boolean') {
        throw new TypeError(`loadout.${flag} must be a boolean when provided`);
      }
      if (flagProp.value === true) {
        out[flag] = true;
      }
    }
  }

  return out;
}

/**
 * Rehydrates a `ReplayLoadoutSnapshot` into an executable `Loadout` bound to a `ContentPack`.
 */
export function materializeReplayLoadout(
  snapshot: ReplayLoadoutSnapshot,
  content: ContentPack = CONTENT_PACK,
): Loadout {
  const clean = snapshotReplayLoadout(snapshot);
  if (!isValidReplayLoadoutSnapshot(clean)) {
    throw new TypeError('materializeReplayLoadout received an invalid ReplayLoadoutSnapshot');
  }
  if (
    content === null ||
    typeof content !== 'object' ||
    Array.isArray(content) ||
    isNonPlainObject(content)
  ) {
    throw new TypeError('materializeReplayLoadout requires a plain ContentPack object');
  }
  return {
    ...clean,
    content,
  };
}

// ---------------------------------------------------------------------------
// Strict Fail-Closed Validators
// ---------------------------------------------------------------------------

function parseReplayInput(value: unknown): Input | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  const typeProp = readOwnDataProp(value, 'type');
  if (!typeProp.ok || !typeProp.present || typeof typeProp.value !== 'string') {
    return null;
  }

  switch (typeProp.value) {
    case 'move': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_MOVE)) {
        return null;
      }
      const dirProp = readOwnDataProp(value, 'dir');
      if (
        !dirProp.ok ||
        !dirProp.present ||
        typeof dirProp.value !== 'string' ||
        !VALID_DIRECTIONS.has(dirProp.value)
      ) {
        return null;
      }
      return { type: 'move', dir: dirProp.value as Direction };
    }

    case 'wait':
    case 'interact':
    case 'flee':
    case 'descend':
      return hasOnlyAllowedKeys(value, INPUT_KEYS_TYPE_ONLY) ? { type: typeProp.value } : null;

    case 'use_skill': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_USE_SKILL)) {
        return null;
      }
      const skillProp = readOwnDataProp(value, 'skillIndex');
      const targetProp = readOwnDataProp(value, 'targetIndex');
      if (
        !skillProp.ok ||
        !skillProp.present ||
        !targetProp.ok ||
        !isBoundedNonNegInt(skillProp.value, MAX_INPUT_INDEX) ||
        (targetProp.value !== undefined && !isBoundedNonNegInt(targetProp.value, MAX_INPUT_INDEX))
      ) {
        return null;
      }
      return {
        type: 'use_skill',
        skillIndex: skillProp.value,
        ...(targetProp.value !== undefined ? { targetIndex: targetProp.value } : {}),
      };
    }

    case 'switch_active': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_SWITCH_ACTIVE)) {
        return null;
      }
      const memberProp = readOwnDataProp(value, 'memberIndex');
      if (
        !memberProp.ok ||
        !memberProp.present ||
        !isBoundedNonNegInt(memberProp.value, MAX_INPUT_INDEX)
      ) {
        return null;
      }
      return { type: 'switch_active', memberIndex: memberProp.value };
    }

    case 'attempt_pact': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_ATTEMPT_PACT)) {
        return null;
      }
      const targetProp = readOwnDataProp(value, 'targetIndex');
      const replaceProp = readOwnDataProp(value, 'replaceSlotIndex');
      if (!targetProp.ok || !replaceProp.ok) {
        return null;
      }
      const targetIndex = targetProp.value;
      const replaceSlotIndex = replaceProp.value;
      if (
        (targetIndex !== undefined && !isBoundedNonNegInt(targetIndex, MAX_INPUT_INDEX)) ||
        (replaceSlotIndex !== undefined &&
          (!isSafeInt(replaceSlotIndex) ||
            replaceSlotIndex < -1 ||
            replaceSlotIndex > MAX_INPUT_INDEX))
      ) {
        return null;
      }
      return {
        type: 'attempt_pact',
        ...(targetIndex !== undefined ? { targetIndex } : {}),
        ...(replaceSlotIndex !== undefined ? { replaceSlotIndex } : {}),
      };
    }

    case 'choose_reward': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_CHOOSE_REWARD)) {
        return null;
      }
      const optionProp = readOwnDataProp(value, 'optionIndex');
      if (
        !optionProp.ok ||
        !optionProp.present ||
        !isSafeInt(optionProp.value) ||
        optionProp.value < -1 ||
        optionProp.value > MAX_INPUT_INDEX
      ) {
        return null;
      }
      return { type: 'choose_reward', optionIndex: optionProp.value };
    }

    case 'choose_sanctuary': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_CHOICE)) {
        return null;
      }
      const choiceProp = readOwnDataProp(value, 'choice');
      if (
        !choiceProp.ok ||
        !choiceProp.present ||
        typeof choiceProp.value !== 'string' ||
        !VALID_SANCTUARY_CHOICES.has(choiceProp.value)
      ) {
        return null;
      }
      return { type: 'choose_sanctuary', choice: choiceProp.value as SanctuaryChoice };
    }

    case 'choose_vault': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_CHOICE)) {
        return null;
      }
      const choiceProp = readOwnDataProp(value, 'choice');
      if (
        !choiceProp.ok ||
        !choiceProp.present ||
        typeof choiceProp.value !== 'string' ||
        !VALID_VAULT_CHOICES.has(choiceProp.value)
      ) {
        return null;
      }
      return { type: 'choose_vault', choice: choiceProp.value as VaultChoice };
    }

    case 'choose_altar': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_CHOICE)) {
        return null;
      }
      const choiceProp = readOwnDataProp(value, 'choice');
      if (
        !choiceProp.ok ||
        !choiceProp.present ||
        typeof choiceProp.value !== 'string' ||
        !VALID_ALTAR_CHOICES.has(choiceProp.value)
      ) {
        return null;
      }
      return { type: 'choose_altar', choice: choiceProp.value as AltarChoice };
    }

    case 'choose_elite_trial': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_CHOICE)) {
        return null;
      }
      const choiceProp = readOwnDataProp(value, 'choice');
      if (
        !choiceProp.ok ||
        !choiceProp.present ||
        typeof choiceProp.value !== 'string' ||
        !VALID_ELITE_TRIAL_CHOICES.has(choiceProp.value)
      ) {
        return null;
      }
      return { type: 'choose_elite_trial', choice: choiceProp.value as EliteTrialChoice };
    }

    case 'restart': {
      if (!hasOnlyAllowedKeys(value, INPUT_KEYS_RESTART)) {
        return null;
      }
      const seedProp = readOwnDataProp(value, 'seed');
      if (!seedProp.ok || (seedProp.value !== undefined && !isUint32Int(seedProp.value))) {
        return null;
      }
      return {
        type: 'restart',
        ...(seedProp.value !== undefined ? { seed: seedProp.value } : {}),
      };
    }

    default:
      return null;
  }
}

/**
 * Strictly validates all 14 `Input` union variants with exact per-variant key whitelists,
 * own-data-descriptor guards (rejecting getters without invoking them), and prototype-pollution guards.
 */
export function isValidReplayInput(value: unknown): value is Input {
  try {
    return parseReplayInput(value) !== null;
  } catch {
    return false;
  }
}

function parseReplayCodexSnapshot(value: unknown): CodexSnapshot | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_REPLAY_CODEX_KEYS)) {
    return null;
  }
  const entriesProp = readOwnDataProp(value, 'entries');
  const pactedProp = readOwnDataProp(value, 'pactedSpeciesCount');
  const totalProp = readOwnDataProp(value, 'totalSpeciesCount');
  const bonusProp = readOwnDataProp(value, 'globalBonusBp');
  if (
    !entriesProp.ok ||
    !entriesProp.present ||
    !pactedProp.ok ||
    !pactedProp.present ||
    !totalProp.ok ||
    !totalProp.present ||
    !bonusProp.ok ||
    !bonusProp.present
  ) {
    return null;
  }
  const entries = entriesProp.value;
  if (!isPlainRecord(entries)) {
    return null;
  }
  const pactedSpeciesCount = pactedProp.value;
  const totalSpeciesCount = totalProp.value;
  const globalBonusBp = bonusProp.value;
  if (
    !isBoundedNonNegInt(pactedSpeciesCount, MAX_BOUNDED_RUN_INT) ||
    !isBoundedPositiveInt(totalSpeciesCount, MAX_BOUNDED_RUN_INT) ||
    pactedSpeciesCount > totalSpeciesCount ||
    !isBoundedNonNegInt(globalBonusBp, 1000)
  ) {
    return null;
  }

  const rawEntryKeys = Object.keys(entries);
  if (rawEntryKeys.length > MAX_CODEX_ENTRIES) {
    return null;
  }
  const entryKeys = rawEntryKeys.sort(compareCodeUnits);

  const cleanEntries: Record<string, CodexEntry> = {};
  let countedPacted = 0;
  for (let i = 0; i < entryKeys.length; i += 1) {
    const key = entryKeys[i]!;
    if (!isValidNonEmptyId(key)) {
      return null;
    }
    const entryProp = readOwnDataProp(entries, key);
    if (!entryProp.ok || !entryProp.present) {
      return null;
    }
    const entry = entryProp.value;
    if (!isPlainRecord(entry) || !hasOnlyAllowedKeys(entry, VALID_REPLAY_CODEX_ENTRY_KEYS)) {
      return null;
    }
    const speciesIdProp = readOwnDataProp(entry, 'speciesId');
    const seenProp = readOwnDataProp(entry, 'seenCount');
    const pactedCountProp = readOwnDataProp(entry, 'pactedCount');
    const affixesProp = readOwnDataProp(entry, 'discoveredAffixes');
    if (
      !speciesIdProp.ok ||
      !speciesIdProp.present ||
      !seenProp.ok ||
      !seenProp.present ||
      !pactedCountProp.ok ||
      !pactedCountProp.present ||
      !affixesProp.ok ||
      !affixesProp.present
    ) {
      return null;
    }
    if (
      speciesIdProp.value !== key ||
      !isBoundedNonNegInt(seenProp.value) ||
      !isBoundedNonNegInt(pactedCountProp.value) ||
      pactedCountProp.value > seenProp.value
    ) {
      return null;
    }
    const discoveredAffixes = parseSafeReplayIdArray(
      affixesProp.value,
      true,
      MAX_ID_ARRAY_LEN,
      MAX_ID_LENGTH,
    );
    if (discoveredAffixes === null) {
      return null;
    }
    if (pactedCountProp.value > 0) {
      countedPacted += 1;
    }
    cleanEntries[key] = {
      speciesId: key,
      seenCount: seenProp.value,
      pactedCount: pactedCountProp.value,
      discoveredAffixes,
    };
  }

  if (countedPacted !== pactedSpeciesCount) {
    return null;
  }
  const expectedBonusBp = Math.min(1000, Math.floor((countedPacted * 1000) / totalSpeciesCount));
  if (globalBonusBp !== expectedBonusBp) {
    return null;
  }
  return {
    entries: cleanEntries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

function parseReplayLoadoutSnapshot(value: unknown): ReplayLoadoutSnapshot | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_REPLAY_LOADOUT_KEYS)) {
    return null;
  }
  const starterPartyProp = readOwnDataProp(value, 'starterParty');
  if (!starterPartyProp.ok || !starterPartyProp.present) {
    return null;
  }
  const starterParty = starterPartyProp.value;
  const starterPartyLen = readPlainArrayLength(starterParty, 3, 1);
  if (starterPartyLen === null) {
    return null;
  }
  const starterPartyArr = starterParty as readonly unknown[];
  const cleanStarterParty: StarterCreatureSpec[] = [];
  for (let i = 0; i < starterPartyLen; i += 1) {
    const specRes = readOwnDataIndex(starterPartyArr, i);
    if (!specRes.ok) {
      return null;
    }
    const spec = specRes.value;
    if (!isPlainRecord(spec) || !hasOnlyAllowedKeys(spec, VALID_STARTER_SPEC_KEYS)) {
      return null;
    }
    const speciesIdProp = readOwnDataProp(spec, 'speciesId');
    const affixesProp = readOwnDataProp(spec, 'affixes');
    if (
      !speciesIdProp.ok ||
      !speciesIdProp.present ||
      !affixesProp.ok ||
      !isValidNonEmptyId(speciesIdProp.value)
    ) {
      return null;
    }
    let cleanAffixes: string[] | undefined;
    if (affixesProp.present && affixesProp.value !== undefined) {
      const parsedAffixes = parseSafeReplayIdArray(
        affixesProp.value,
        false,
        MAX_ID_ARRAY_LEN,
        MAX_ID_LENGTH,
      );
      if (parsedAffixes === null) {
        return null;
      }
      cleanAffixes = parsedAffixes;
    }
    cleanStarterParty.push({
      speciesId: speciesIdProp.value,
      ...(cleanAffixes !== undefined ? { affixes: cleanAffixes } : {}),
    });
  }

  const out: {
    starterParty: readonly StarterCreatureSpec[];
    codex?: CodexSnapshot;
    unlockedRelicIds?: readonly string[];
    startingRelicIds?: readonly string[];
    difficultyId?: string;
    maxFloors?: number;
    rollStarterAffixes?: boolean;
    shrineChoiceMode?: boolean;
    sanctuaryMode?: boolean;
    vaultMode?: boolean;
    altarMode?: boolean;
    eliteTrialMode?: boolean;
    secretRoomMode?: boolean;
    trapMode?: boolean;
    floorThemeMode?: boolean;
    dedupeFloorEncounters?: boolean;
    battleRewardMode?: boolean;
    relicSynergyMode?: boolean;
  } = {
    starterParty: cleanStarterParty,
  };

  const codexProp = readOwnDataProp(value, 'codex');
  if (!codexProp.ok) {
    return null;
  }
  if (codexProp.present && codexProp.value !== undefined) {
    const parsedCodex = parseReplayCodexSnapshot(codexProp.value);
    if (parsedCodex === null) {
      return null;
    }
    out.codex = parsedCodex;
  }

  const unlockedProp = readOwnDataProp(value, 'unlockedRelicIds');
  if (!unlockedProp.ok) {
    return null;
  }
  if (unlockedProp.present && unlockedProp.value !== undefined) {
    const parsedUnlocked = parseSafeReplayIdArray(
      unlockedProp.value,
      false,
      MAX_ID_ARRAY_LEN,
      MAX_ID_LENGTH,
    );
    if (parsedUnlocked === null) {
      return null;
    }
    out.unlockedRelicIds = parsedUnlocked;
  }

  const startingProp = readOwnDataProp(value, 'startingRelicIds');
  if (!startingProp.ok) {
    return null;
  }
  if (startingProp.present && startingProp.value !== undefined) {
    const parsedStarting = parseSafeReplayIdArray(
      startingProp.value,
      false,
      MAX_ID_ARRAY_LEN,
      MAX_ID_LENGTH,
    );
    if (parsedStarting === null) {
      return null;
    }
    out.startingRelicIds = parsedStarting;
  }

  const difficultyProp = readOwnDataProp(value, 'difficultyId');
  if (!difficultyProp.ok) {
    return null;
  }
  if (difficultyProp.present && difficultyProp.value !== undefined) {
    if (!isValidNonEmptyId(difficultyProp.value)) {
      return null;
    }
    out.difficultyId = difficultyProp.value;
  }

  const maxFloorsProp = readOwnDataProp(value, 'maxFloors');
  if (!maxFloorsProp.ok) {
    return null;
  }
  if (maxFloorsProp.present && maxFloorsProp.value !== undefined) {
    if (!isBoundedPositiveInt(maxFloorsProp.value, MAX_BEST_FLOOR)) {
      return null;
    }
    out.maxFloors = maxFloorsProp.value;
  }

  for (let i = 0; i < REPLAY_BOOLEAN_LOADOUT_FLAGS.length; i += 1) {
    const flag: ReplayBooleanLoadoutFlag = REPLAY_BOOLEAN_LOADOUT_FLAGS[i]!;
    const flagProp = readOwnDataProp(value, flag);
    if (!flagProp.ok) {
      return null;
    }
    if (flagProp.present && flagProp.value !== undefined) {
      if (typeof flagProp.value !== 'boolean') {
        return null;
      }
      if (flagProp.value === true) {
        out[flag] = true;
      }
    }
  }

  return out;
}

function isValidReplayLoadoutSnapshot(value: unknown): value is ReplayLoadoutSnapshot {
  try {
    return parseReplayLoadoutSnapshot(value) !== null;
  } catch {
    return false;
  }
}

function parseReplayCheckpoint(value: unknown, maxFrame: number): ReplayCheckpoint | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_REPLAY_CHECKPOINT_KEYS)) {
    return null;
  }
  const frameProp = readOwnDataProp(value, 'frame');
  const hashProp = readOwnDataProp(value, 'stateHash');
  const floorProp = readOwnDataProp(value, 'floor');
  const phaseProp = readOwnDataProp(value, 'phase');
  if (
    !frameProp.ok ||
    !frameProp.present ||
    !hashProp.ok ||
    !hashProp.present ||
    !floorProp.ok ||
    !phaseProp.ok
  ) {
    return null;
  }
  const frame = frameProp.value;
  const hash = hashProp.value;
  const floor = floorProp.value;
  const phase = phaseProp.value;
  if (
    !isNonNegSafeInt(frame) ||
    frame > maxFrame ||
    typeof hash !== 'string' ||
    !STATE_HASH_HEX_REGEX.test(hash)
  ) {
    return null;
  }
  if (floor !== undefined && !isBoundedPositiveInt(floor, MAX_BEST_FLOOR)) {
    return null;
  }
  if (phase !== undefined && (typeof phase !== 'string' || !VALID_RUN_PHASES.has(phase))) {
    return null;
  }
  return {
    frame,
    stateHash: hash,
    ...(floor !== undefined ? { floor } : {}),
    ...(phase !== undefined ? { phase: phase as RunPhase } : {}),
  };
}

function parseReplayMetadata(value: unknown): ReplayMetadata | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_REPLAY_METADATA_KEYS)) {
    return null;
  }
  const labelProp = readOwnDataProp(value, 'label');
  const finalPhaseProp = readOwnDataProp(value, 'finalPhase');
  const floorReachedProp = readOwnDataProp(value, 'floorReached');
  if (!labelProp.ok || !finalPhaseProp.ok || !floorReachedProp.ok) {
    return null;
  }
  const label = labelProp.value;
  if (label !== undefined && (typeof label !== 'string' || label.length > MAX_REPLAY_LABEL_LEN)) {
    return null;
  }
  const finalPhase = finalPhaseProp.value;
  if (
    finalPhase !== undefined &&
    (typeof finalPhase !== 'string' || !VALID_RUN_PHASES.has(finalPhase))
  ) {
    return null;
  }
  const floorReached = floorReachedProp.value;
  if (floorReached !== undefined && !isBoundedPositiveInt(floorReached, MAX_BEST_FLOOR)) {
    return null;
  }
  return {
    ...(label !== undefined ? { label } : {}),
    ...(finalPhase !== undefined ? { finalPhase: finalPhase as RunPhase } : {}),
    ...(floorReached !== undefined ? { floorReached } : {}),
  };
}

/**
 * Single-pass fail-closed parser & canonical deep snapshotter for `ReplayLogV1`.
 * Reads every object property and array index strictly ONCE via `Object.getOwnPropertyDescriptor`,
 * rejecting all accessors/getters without invoking them so downstream consumers (`replayRun`,
 * `encodeReplayCode`, `decodeReplayCode`) operate strictly on an immutable snapshot with zero TOCTOU.
 */
function parseReplayLogV1Snapshot(value: unknown): ReplayLogV1 | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_REPLAY_LOG_KEYS)) {
    return null;
  }

  const schemaProp = readOwnDataProp(value, 'schemaVersion');
  const seedProp = readOwnDataProp(value, 'seed');
  const fpProp = readOwnDataProp(value, 'contentFingerprint');
  const loadoutProp = readOwnDataProp(value, 'loadout');
  const inputsProp = readOwnDataProp(value, 'inputs');
  const initialHashProp = readOwnDataProp(value, 'initialStateHash');
  const finalHashProp = readOwnDataProp(value, 'finalStateHash');
  const checkpointsProp = readOwnDataProp(value, 'checkpoints');
  const createdAtProp = readOwnDataProp(value, 'createdAt');
  const metadataProp = readOwnDataProp(value, 'metadata');

  if (
    !schemaProp.ok ||
    !schemaProp.present ||
    !seedProp.ok ||
    !seedProp.present ||
    !fpProp.ok ||
    !fpProp.present ||
    !loadoutProp.ok ||
    !loadoutProp.present ||
    !inputsProp.ok ||
    !inputsProp.present ||
    !initialHashProp.ok ||
    !initialHashProp.present ||
    !finalHashProp.ok ||
    !finalHashProp.present ||
    !checkpointsProp.ok ||
    !checkpointsProp.present ||
    !createdAtProp.ok ||
    !metadataProp.ok
  ) {
    return null;
  }

  if (schemaProp.value !== REPLAY_SCHEMA_VERSION) {
    return null;
  }
  if (!isUint32Int(seedProp.value)) {
    return null;
  }

  const contentFingerprint = fpProp.value;
  const initialHash = initialHashProp.value;
  const finalHash = finalHashProp.value;
  if (
    typeof contentFingerprint !== 'string' ||
    !CONTENT_FINGERPRINT_HEX_REGEX.test(contentFingerprint) ||
    typeof initialHash !== 'string' ||
    !STATE_HASH_HEX_REGEX.test(initialHash) ||
    typeof finalHash !== 'string' ||
    !STATE_HASH_HEX_REGEX.test(finalHash)
  ) {
    return null;
  }

  const cleanLoadout = parseReplayLoadoutSnapshot(loadoutProp.value);
  if (cleanLoadout === null) {
    return null;
  }

  const rawInputs = inputsProp.value;
  const inputsLen = readPlainArrayLength(rawInputs, MAX_REPLAY_INPUTS, 0);
  if (inputsLen === null) {
    return null;
  }
  const inputsArr = rawInputs as readonly unknown[];
  const cleanInputs: Input[] = [];
  for (let i = 0; i < inputsLen; i += 1) {
    const elem = readOwnDataIndex(inputsArr, i);
    if (!elem.ok) {
      return null;
    }
    const parsedInput = parseReplayInput(elem.value);
    if (parsedInput === null) {
      return null;
    }
    cleanInputs.push(parsedInput);
  }

  const rawCheckpoints = checkpointsProp.value;
  const checkpointsLen = readPlainArrayLength(rawCheckpoints, MAX_REPLAY_CHECKPOINTS, 0);
  if (checkpointsLen === null) {
    return null;
  }
  const checkpointsArr = rawCheckpoints as readonly unknown[];
  const cleanCheckpoints: ReplayCheckpoint[] = [];
  let prevFrame = -1;
  for (let i = 0; i < checkpointsLen; i += 1) {
    const elem = readOwnDataIndex(checkpointsArr, i);
    if (!elem.ok) {
      return null;
    }
    const cp = parseReplayCheckpoint(elem.value, cleanInputs.length);
    if (cp === null || cp.frame <= prevFrame) {
      return null;
    }
    prevFrame = cp.frame;
    cleanCheckpoints.push(cp);
  }

  let cleanCreatedAt: number | undefined;
  if (createdAtProp.present && createdAtProp.value !== undefined) {
    if (!isNonNegSafeInt(createdAtProp.value)) {
      return null;
    }
    cleanCreatedAt = createdAtProp.value;
  }

  let cleanMetadata: ReplayMetadata | undefined;
  if (metadataProp.present && metadataProp.value !== undefined) {
    const parsedMeta = parseReplayMetadata(metadataProp.value);
    if (parsedMeta === null) {
      return null;
    }
    cleanMetadata = parsedMeta;
  }

  return {
    schemaVersion: REPLAY_SCHEMA_VERSION,
    seed: seedProp.value,
    contentFingerprint,
    loadout: cleanLoadout,
    inputs: cleanInputs,
    initialStateHash: initialHash,
    finalStateHash: finalHash,
    checkpoints: cleanCheckpoints,
    ...(cleanCreatedAt !== undefined ? { createdAt: cleanCreatedAt } : {}),
    ...(cleanMetadata !== undefined ? { metadata: cleanMetadata } : {}),
  };
}

/**
 * Fail-closed validator for `ReplayLogV1`.
 * Enforces prototype-pollution safety, own-data-descriptor guards (never invokes getters),
 * strict bounds, valid normalized uint32 seed, valid hex hashes, strictly ascending checkpoint
 * frames, and strict `Input` / `Loadout` schemas.
 */
export function isValidReplayLogV1(value: unknown): value is ReplayLogV1 {
  try {
    return parseReplayLogV1Snapshot(value) !== null;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Recorder & Deterministic Replay Verifier
// ---------------------------------------------------------------------------

interface ParsedReplayRecorderOptions {
  readonly content: unknown;
  readonly hasContent: boolean;
  readonly checkpointInterval: number | undefined;
  readonly now: (() => number) | undefined;
  readonly label: unknown;
  readonly hasLabel: boolean;
}

function parseReplayRecorderOptions(
  fnName: string,
  options?: ReplayRecorderOptions,
): ParsedReplayRecorderOptions {
  if (options === undefined) {
    return {
      content: undefined,
      hasContent: false,
      checkpointInterval: undefined,
      now: undefined,
      label: undefined,
      hasLabel: false,
    };
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${fnName} options must be an object when provided`);
  }
  const contentProp = readOwnDataProp(options, 'content');
  const cpIntervalProp = readOwnDataProp(options, 'checkpointInterval');
  const nowProp = readOwnDataProp(options, 'now');
  const labelProp = readOwnDataProp(options, 'label');
  if (!contentProp.ok || !cpIntervalProp.ok || !nowProp.ok || !labelProp.ok) {
    throw new TypeError(`${fnName} options must use plain data properties`);
  }
  let optCheckpointInterval: number | undefined;
  if (cpIntervalProp.present && cpIntervalProp.value !== undefined) {
    optCheckpointInterval = cpIntervalProp.value as number;
  }
  let optNow: (() => number) | undefined;
  if (nowProp.present && nowProp.value !== undefined) {
    if (typeof nowProp.value !== 'function') {
      throw new TypeError(`${fnName} options.now must be a function when provided`);
    }
    optNow = nowProp.value as () => number;
  }
  return {
    content: contentProp.value,
    hasContent: contentProp.present && contentProp.value !== undefined,
    checkpointInterval: optCheckpointInterval,
    now: optNow,
    label: labelProp.value,
    hasLabel: labelProp.present && labelProp.value !== undefined,
  };
}

interface ReplayRecorderBuildArgs {
  readonly normalizedSeed: number;
  readonly content: ContentPack;
  readonly contentFingerprint: string;
  readonly loadoutSnapshot: ReplayLoadoutSnapshot;
  readonly initialState: RunState;
  readonly initialHash: string;
  readonly initialCurrentState: RunState;
  readonly initialPeakFloor: number;
  readonly initialInputs: Input[];
  readonly initialCheckpointsByFrame: Map<number, ReplayCheckpoint>;
  readonly checkpointInterval: number;
  readonly now: (() => number) | undefined;
  readonly label: string | undefined;
}

function buildReplayRecorderInstance(args: ReplayRecorderBuildArgs): ReplayRecorder {
  const {
    normalizedSeed,
    content,
    contentFingerprint,
    loadoutSnapshot,
    initialState,
    initialHash,
    checkpointInterval,
    now: optNow,
    label,
  } = args;

  let currentState: RunState = args.initialCurrentState;
  let peakFloor = args.initialPeakFloor;
  const inputs: Input[] = args.initialInputs;
  const checkpointsByFrame = args.initialCheckpointsByFrame;

  const recordTransition = (input: Input, nextState: RunState): void => {
    if (inputs.length >= MAX_REPLAY_INPUTS) {
      throw new RangeError(`Replay input limit exceeded (${String(MAX_REPLAY_INPUTS)})`);
    }
    const clonedInput = parseReplayInput(input);
    if (clonedInput === null) {
      throw new TypeError('Replay recorder received an invalid Input');
    }
    if (!isValidRecorderRunState(nextState)) {
      throw new TypeError('Replay recorder received an invalid RunState');
    }
    const nextFrame = inputs.length + 1;
    let checkpoint: ReplayCheckpoint | undefined;
    if (
      checkpointInterval > 0 &&
      nextFrame % checkpointInterval === 0 &&
      checkpointsByFrame.size < MAX_REPLAY_CHECKPOINTS - 1
    ) {
      const nextHash = stateHash(nextState);
      if (typeof nextHash !== 'string' || !STATE_HASH_HEX_REGEX.test(nextHash)) {
        throw new TypeError('Replay recorder computed an invalid checkpoint stateHash');
      }
      checkpoint = {
        frame: nextFrame,
        stateHash: nextHash,
        floor: nextState.floor,
        phase: nextState.phase,
      };
    }
    const nextPeakFloor = Math.max(peakFloor, clampPeakFloor(nextState));

    // Commit atomically after all validation & hashing succeed.
    inputs.push(clonedInput);
    currentState = nextState;
    peakFloor = nextPeakFloor;
    if (checkpoint !== undefined) {
      checkpointsByFrame.set(nextFrame, checkpoint);
    }
  };

  const recordStep = (input: Input): RunState => {
    if (inputs.length >= MAX_REPLAY_INPUTS) {
      throw new RangeError(`Replay input limit exceeded (${String(MAX_REPLAY_INPUTS)})`);
    }
    const clonedInput = parseReplayInput(input);
    if (clonedInput === null) {
      throw new TypeError('Replay recorder received an invalid Input');
    }
    const nextState = step(currentState, clonedInput, content);
    recordTransition(clonedInput, nextState);
    return nextState;
  };

  const finalize = (): ReplayLogV1 => {
    const finalFrame = inputs.length;
    const finalHash = stateHash(currentState);
    const mergedCheckpoints = new Map<number, ReplayCheckpoint>(checkpointsByFrame);
    if (!mergedCheckpoints.has(finalFrame) && mergedCheckpoints.size >= MAX_REPLAY_CHECKPOINTS) {
      let evictFrame = -1;
      for (const frame of mergedCheckpoints.keys()) {
        if (frame > 0 && frame < finalFrame && frame > evictFrame) {
          evictFrame = frame;
        }
      }
      if (evictFrame > 0) {
        mergedCheckpoints.delete(evictFrame);
      }
    }
    mergedCheckpoints.set(finalFrame, {
      frame: finalFrame,
      stateHash: finalHash,
      floor: currentState.floor,
      phase: currentState.phase,
    });
    const sortedFrames = [...mergedCheckpoints.keys()].sort((a, b) => a - b);
    const checkpoints: ReplayCheckpoint[] = sortedFrames.map((frame) =>
      cloneReplayCheckpoint(mergedCheckpoints.get(frame)!),
    );

    const floorReached = Math.max(peakFloor, clampPeakFloor(currentState));
    const createdAt = safeTimestampFromClock(optNow);
    const metadata: ReplayMetadata = {
      ...(label !== undefined ? { label } : {}),
      finalPhase: currentState.phase,
      floorReached,
    };

    return {
      schemaVersion: REPLAY_SCHEMA_VERSION,
      seed: normalizedSeed,
      contentFingerprint,
      loadout: snapshotReplayLoadout(loadoutSnapshot),
      inputs: inputs.map(cloneReplayInput),
      initialStateHash: initialHash,
      finalStateHash: finalHash,
      checkpoints,
      ...(createdAt !== undefined ? { createdAt } : {}),
      metadata,
    };
  };

  return {
    initialState,
    getCurrentState: () => currentState,
    getFrameCount: () => inputs.length,
    recordStep,
    recordTransition,
    finalize,
  };
}

/**
 * Creates a deterministic replay recorder bound to `(seed, loadout, content)`.
 * Supports both direct stepping (`recordStep`) and external stepper observation (`recordTransition`).
 */
export function createReplayRecorder(
  seed: number,
  loadout: Loadout,
  options?: ReplayRecorderOptions,
): ReplayRecorder {
  const normalizedSeed = normalizeSeedUint32(seed);
  const parsedOpts = parseReplayRecorderOptions('createReplayRecorder', options);

  const loadoutContentProp =
    loadout !== null && typeof loadout === 'object' && !Array.isArray(loadout)
      ? readOwnDataProp(loadout, 'content')
      : ({ ok: true, present: false, value: undefined } as const);
  if (!loadoutContentProp.ok) {
    throw new TypeError('loadout.content must be a plain data property');
  }
  const content = (
    parsedOpts.hasContent
      ? parsedOpts.content
      : loadoutContentProp.present && loadoutContentProp.value !== undefined
        ? loadoutContentProp.value
        : CONTENT_PACK
  ) as ContentPack;
  const loadoutSnapshot = snapshotReplayLoadout(loadout);
  if (!isValidReplayLoadoutSnapshot(loadoutSnapshot)) {
    throw new TypeError('createReplayRecorder received an invalid Loadout');
  }
  const contentFingerprint = computeContentPackFingerprint(content);
  const effectiveLoadout = materializeReplayLoadout(loadoutSnapshot, content);
  const initialState = createRun(normalizedSeed, effectiveLoadout);
  const initialHash = stateHash(initialState);
  const checkpointInterval = resolveCheckpointInterval(parsedOpts.checkpointInterval);
  const label = truncateReplayLabel(parsedOpts.label);

  const checkpointsByFrame = new Map<number, ReplayCheckpoint>([
    [
      0,
      {
        frame: 0,
        stateHash: initialHash,
        floor: initialState.floor,
        phase: initialState.phase,
      },
    ],
  ]);

  return buildReplayRecorderInstance({
    normalizedSeed,
    content,
    contentFingerprint,
    loadoutSnapshot,
    initialState,
    initialHash,
    initialCurrentState: initialState,
    initialPeakFloor: clampPeakFloor(initialState),
    initialInputs: [],
    initialCheckpointsByFrame: checkpointsByFrame,
    checkpointInterval,
    now: parsedOpts.now,
    label,
  });
}

/**
 * Hydrates a live `ReplayRecorder` in O(1) from a persisted `ReplayLogV1` and the resumed
 * `RunState`, without re-simulating prior frames on boot.
 *
 * Fail-closed invariants:
 * - Validates `log`, `currentState`, and `options`.
 * - Verifies `contentFingerprint` matches the active `ContentPack`.
 * - Reconstructs frame-0 `initialState` and verifies `stateHash(initialState) === log.initialStateHash`.
 * - Verifies `stateHash(currentState) === log.finalStateHash` plus consistent final metadata/checkpoints.
 */
export function resumeReplayRecorderFromLog(
  log: ReplayLogV1,
  currentState: RunState,
  options?: ReplayRecorderOptions,
): ReplayRecorder {
  const parsedOpts = parseReplayRecorderOptions('resumeReplayRecorderFromLog', options);
  const cleanLog = parseReplayLogV1Snapshot(log);
  if (cleanLog === null) {
    throw new TypeError('resumeReplayRecorderFromLog received an invalid ReplayLogV1');
  }
  if (!isValidRecorderRunState(currentState)) {
    throw new TypeError('resumeReplayRecorderFromLog received an invalid RunState');
  }

  const content = (parsedOpts.hasContent ? parsedOpts.content : CONTENT_PACK) as ContentPack;
  const actualFingerprint = computeContentPackFingerprint(content);
  if (actualFingerprint !== cleanLog.contentFingerprint) {
    throw new RangeError('Replay log contentFingerprint does not match active ContentPack');
  }

  const effectiveLoadout = materializeReplayLoadout(cleanLog.loadout, content);
  const initialState = createRun(cleanLog.seed, effectiveLoadout);
  const actualInitialHash = stateHash(initialState);
  if (actualInitialHash !== cleanLog.initialStateHash) {
    throw new RangeError('Replay log initialStateHash does not match reconstructed initial RunState');
  }

  const actualCurrentHash = stateHash(currentState);
  if (actualCurrentHash !== cleanLog.finalStateHash) {
    throw new RangeError('Current RunState hash does not match replay log finalStateHash');
  }

  const currentFloor = clampPeakFloor(currentState);
  const hasRestartInput = cleanLog.inputs.some((inp) => inp.type === 'restart');
  if (
    cleanLog.metadata?.finalPhase !== undefined &&
    cleanLog.metadata.finalPhase !== currentState.phase
  ) {
    throw new RangeError('Current RunState phase does not match replay log metadata.finalPhase');
  }
  if (cleanLog.metadata?.floorReached !== undefined) {
    if (hasRestartInput) {
      if (cleanLog.metadata.floorReached < currentFloor) {
        throw new RangeError(
          'Replay log metadata.floorReached is lower than current RunState floor',
        );
      }
    } else if (cleanLog.metadata.floorReached !== currentFloor) {
      throw new RangeError(
        'Replay log metadata.floorReached does not match current RunState floor',
      );
    }
  }

  const finalFrame = cleanLog.inputs.length;
  const checkpointsByFrame = new Map<number, ReplayCheckpoint>();
  let peakFloor = Math.max(clampPeakFloor(initialState), currentFloor);
  if (cleanLog.metadata?.floorReached !== undefined) {
    peakFloor = Math.max(peakFloor, cleanLog.metadata.floorReached);
  }

  for (let i = 0; i < cleanLog.checkpoints.length; i += 1) {
    const cp = cleanLog.checkpoints[i]!;
    if (!hasRestartInput && cp.floor !== undefined && cp.floor > currentFloor) {
      throw new RangeError('Replay log checkpoint floor exceeds current RunState floor');
    }
    if (cp.frame === 0) {
      if (
        cp.stateHash !== actualInitialHash ||
        (cp.floor !== undefined && cp.floor !== initialState.floor) ||
        (cp.phase !== undefined && cp.phase !== initialState.phase)
      ) {
        throw new RangeError('Replay log frame-0 checkpoint does not match initial RunState');
      }
    }
    if (cp.frame === finalFrame) {
      if (
        cp.stateHash !== actualCurrentHash ||
        (cp.floor !== undefined && cp.floor !== currentState.floor) ||
        (cp.phase !== undefined && cp.phase !== currentState.phase)
      ) {
        throw new RangeError('Replay log final checkpoint does not match current RunState');
      }
    }
    if (cp.floor !== undefined && cp.floor > peakFloor) {
      peakFloor = cp.floor;
    }
    checkpointsByFrame.set(cp.frame, cloneReplayCheckpoint(cp));
  }

  if (!checkpointsByFrame.has(0)) {
    if (checkpointsByFrame.size >= MAX_REPLAY_CHECKPOINTS) {
      let evictFrame = -1;
      for (const frame of checkpointsByFrame.keys()) {
        if (frame > 0 && frame < finalFrame && frame > evictFrame) {
          evictFrame = frame;
        }
      }
      if (evictFrame > 0) {
        checkpointsByFrame.delete(evictFrame);
      } else if (finalFrame > 0 && checkpointsByFrame.has(finalFrame)) {
        checkpointsByFrame.delete(finalFrame);
      }
    }
    checkpointsByFrame.set(0, {
      frame: 0,
      stateHash: actualInitialHash,
      floor: initialState.floor,
      phase: initialState.phase,
    });
  }

  const checkpointInterval = resolveCheckpointInterval(parsedOpts.checkpointInterval);
  const label = parsedOpts.hasLabel
    ? truncateReplayLabel(parsedOpts.label)
    : cleanLog.metadata?.label;

  return buildReplayRecorderInstance({
    normalizedSeed: cleanLog.seed,
    content,
    contentFingerprint: actualFingerprint,
    loadoutSnapshot: snapshotReplayLoadout(cleanLog.loadout),
    initialState,
    initialHash: actualInitialHash,
    initialCurrentState: currentState,
    initialPeakFloor: peakFloor,
    initialInputs: cleanLog.inputs.map(cloneReplayInput),
    initialCheckpointsByFrame: checkpointsByFrame,
    checkpointInterval,
    now: parsedOpts.now,
    label,
  });
}

function executeSaveRoundTrip(
  state: RunState,
  frame: number,
  expectedHash: string,
  onRoundTripState?: (state: RunState, frame: number) => RunState,
):
  | { readonly ok: true; readonly state: RunState }
  | { readonly ok: false; readonly actualHash?: string; readonly state?: RunState } {
  try {
    const roundTripped =
      onRoundTripState !== undefined
        ? onRoundTripState(state, frame)
        : (JSON.parse(JSON.stringify(state)) as RunState);
    const actualHash = stateHash(roundTripped);
    if (actualHash !== expectedHash) {
      return { ok: false, actualHash, state: roundTripped };
    }
    return { ok: true, state: roundTripped };
  } catch {
    return { ok: false };
  }
}

/**
 * Deterministically replays a `ReplayLogV1`, verifying schema shape, `contentFingerprint`,
 * frame-0 `initialStateHash`, every recorded checkpoint hash, optional mid-run JSON / storage
 * round-trips (continuing simulation from the deserialized `RunState`), and `finalStateHash`.
 */
export function replayRun(
  log: ReplayLogV1,
  options?: ReplayRunOptions,
): ReplayVerificationResult {
  let cleanLog: ReplayLogV1 | null;
  try {
    cleanLog = parseReplayLogV1Snapshot(log);
  } catch {
    cleanLog = null;
  }
  if (cleanLog === null) {
    return {
      ok: false,
      reason: 'invalid_replay_log',
      totalFrames: 0,
      verifiedFrames: 0,
      firstDivergenceFrame: null,
      roundTripFramesChecked: [],
    };
  }

  const totalFrames = cleanLog.inputs.length;
  let content: ContentPack = CONTENT_PACK;
  let verifyContentFingerprint = true;
  let frameLimit = totalFrames;
  let onRoundTripState: ((state: RunState, frame: number) => RunState) | undefined;
  const roundTripFrameSet = new Set<number>();

  if (options !== undefined) {
    try {
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        return {
          ok: false,
          reason: 'invalid_options',
          totalFrames,
          verifiedFrames: 0,
          firstDivergenceFrame: null,
          roundTripFramesChecked: [],
        };
      }
      const contentProp = readOwnDataProp(options, 'content');
      const verifyFpProp = readOwnDataProp(options, 'verifyContentFingerprint');
      const rtFramesProp = readOwnDataProp(options, 'saveRoundTripFrames');
      const onRtProp = readOwnDataProp(options, 'onRoundTripState');
      const maxFramesProp = readOwnDataProp(options, 'maxFrames');
      if (
        !contentProp.ok ||
        !verifyFpProp.ok ||
        !rtFramesProp.ok ||
        !onRtProp.ok ||
        !maxFramesProp.ok
      ) {
        return {
          ok: false,
          reason: 'invalid_options',
          totalFrames,
          verifiedFrames: 0,
          firstDivergenceFrame: null,
          roundTripFramesChecked: [],
        };
      }

      if (contentProp.present && contentProp.value !== undefined) {
        content = contentProp.value as ContentPack;
      }
      if (verifyFpProp.present && verifyFpProp.value !== undefined) {
        if (typeof verifyFpProp.value !== 'boolean') {
          return {
            ok: false,
            reason: 'invalid_options',
            totalFrames,
            verifiedFrames: 0,
            firstDivergenceFrame: null,
            roundTripFramesChecked: [],
          };
        }
        verifyContentFingerprint = verifyFpProp.value;
      }
      if (onRtProp.present && onRtProp.value !== undefined) {
        if (typeof onRtProp.value !== 'function') {
          return {
            ok: false,
            reason: 'invalid_options',
            totalFrames,
            verifiedFrames: 0,
            firstDivergenceFrame: null,
            roundTripFramesChecked: [],
          };
        }
        onRoundTripState = onRtProp.value as (state: RunState, frame: number) => RunState;
      }
      if (maxFramesProp.present && maxFramesProp.value !== undefined) {
        if (!isNonNegSafeInt(maxFramesProp.value)) {
          return {
            ok: false,
            reason: 'invalid_options',
            totalFrames,
            verifiedFrames: 0,
            firstDivergenceFrame: null,
            roundTripFramesChecked: [],
          };
        }
        frameLimit = Math.min(totalFrames, maxFramesProp.value);
      }

      if (rtFramesProp.present && rtFramesProp.value !== undefined) {
        const rawFrames = rtFramesProp.value;
        const rawFramesLen = readPlainArrayLength(rawFrames, MAX_REPLAY_INPUTS + 1, 0);
        if (rawFramesLen === null) {
          return {
            ok: false,
            reason: 'invalid_options',
            totalFrames,
            verifiedFrames: 0,
            firstDivergenceFrame: null,
            roundTripFramesChecked: [],
          };
        }
        const rawFramesArr = rawFrames as readonly unknown[];
        for (let i = 0; i < rawFramesLen; i += 1) {
          const elem = readOwnDataIndex(rawFramesArr, i);
          if (!elem.ok || !isNonNegSafeInt(elem.value)) {
            return {
              ok: false,
              reason: 'invalid_options',
              totalFrames,
              verifiedFrames: 0,
              firstDivergenceFrame: null,
              roundTripFramesChecked: [],
            };
          }
          if (elem.value <= frameLimit) {
            roundTripFrameSet.add(elem.value);
          }
        }
      }
    } catch {
      return {
        ok: false,
        reason: 'invalid_options',
        totalFrames,
        verifiedFrames: 0,
        firstDivergenceFrame: null,
        roundTripFramesChecked: [],
      };
    }
  }

  let actualFingerprint: string;
  try {
    actualFingerprint = computeContentPackFingerprint(content);
  } catch {
    return {
      ok: false,
      reason: 'invalid_content_pack',
      totalFrames,
      verifiedFrames: 0,
      firstDivergenceFrame: null,
      roundTripFramesChecked: [],
    };
  }
  if (verifyContentFingerprint && actualFingerprint !== cleanLog.contentFingerprint) {
    return {
      ok: false,
      reason: 'content_fingerprint_mismatch',
      totalFrames,
      verifiedFrames: 0,
      firstDivergenceFrame: null,
      expectedHash: cleanLog.contentFingerprint,
      actualHash: actualFingerprint,
      roundTripFramesChecked: [],
    };
  }

  const checkpointByFrame = new Map<number, ReplayCheckpoint>();
  for (let i = 0; i < cleanLog.checkpoints.length; i += 1) {
    const cp = cleanLog.checkpoints[i]!;
    checkpointByFrame.set(cp.frame, cp);
  }

  const roundTripFramesChecked: number[] = [];

  let state: RunState;
  let actualInitialHash: string;
  try {
    const loadout = materializeReplayLoadout(cleanLog.loadout, content);
    state = createRun(cleanLog.seed, loadout);
    actualInitialHash = stateHash(state);
  } catch {
    return {
      ok: false,
      reason: 'step_error',
      totalFrames,
      verifiedFrames: 0,
      firstDivergenceFrame: 0,
      roundTripFramesChecked,
    };
  }

  if (actualInitialHash !== cleanLog.initialStateHash) {
    return {
      ok: false,
      reason: 'initial_hash_mismatch',
      totalFrames,
      verifiedFrames: 0,
      firstDivergenceFrame: 0,
      expectedHash: cleanLog.initialStateHash,
      actualHash: actualInitialHash,
      initialStateHash: actualInitialHash,
      finalStateHash: actualInitialHash,
      finalState: state,
      roundTripFramesChecked,
    };
  }

  let peakFloor = clampPeakFloor(state);

  const frameZeroCheckpoint = checkpointByFrame.get(0);
  if (frameZeroCheckpoint !== undefined) {
    if (frameZeroCheckpoint.stateHash !== actualInitialHash) {
      return {
        ok: false,
        reason: 'checkpoint_hash_mismatch',
        totalFrames,
        verifiedFrames: 0,
        firstDivergenceFrame: 0,
        expectedHash: frameZeroCheckpoint.stateHash,
        actualHash: actualInitialHash,
        initialStateHash: actualInitialHash,
        finalStateHash: actualInitialHash,
        finalState: state,
        roundTripFramesChecked,
      };
    }
    if (
      (frameZeroCheckpoint.floor !== undefined && frameZeroCheckpoint.floor !== state.floor) ||
      (frameZeroCheckpoint.phase !== undefined && frameZeroCheckpoint.phase !== state.phase)
    ) {
      return {
        ok: false,
        reason: 'checkpoint_metadata_mismatch',
        totalFrames,
        verifiedFrames: 0,
        firstDivergenceFrame: 0,
        expectedHash: frameZeroCheckpoint.stateHash,
        actualHash: actualInitialHash,
        initialStateHash: actualInitialHash,
        finalStateHash: actualInitialHash,
        finalState: state,
        roundTripFramesChecked,
      };
    }
  }

  if (roundTripFrameSet.has(0)) {
    const rt = executeSaveRoundTrip(state, 0, actualInitialHash, onRoundTripState);
    roundTripFramesChecked.push(0);
    if (!rt.ok) {
      return {
        ok: false,
        reason: 'save_roundtrip_hash_mismatch',
        totalFrames,
        verifiedFrames: 0,
        firstDivergenceFrame: 0,
        expectedHash: actualInitialHash,
        ...(rt.actualHash !== undefined ? { actualHash: rt.actualHash } : {}),
        initialStateHash: actualInitialHash,
        ...(rt.actualHash !== undefined ? { finalStateHash: rt.actualHash } : {}),
        finalState: rt.state ?? state,
        roundTripFramesChecked,
      };
    }
    state = rt.state;
  }

  let verifiedFrames = 0;
  let lastComputedHash: string = actualInitialHash;

  for (let frame = 1; frame <= frameLimit; frame += 1) {
    const input = cleanLog.inputs[frame - 1]!;
    try {
      state = step(state, input, content);
      peakFloor = Math.max(peakFloor, clampPeakFloor(state));
    } catch {
      return {
        ok: false,
        reason: 'step_error',
        totalFrames,
        verifiedFrames,
        firstDivergenceFrame: frame,
        initialStateHash: actualInitialHash,
        finalState: state,
        roundTripFramesChecked,
      };
    }

    const cp = checkpointByFrame.get(frame);
    const needRoundTrip = roundTripFrameSet.has(frame);
    const isFinalFrame = frame === frameLimit;

    if (cp !== undefined || needRoundTrip || isFinalFrame) {
      let currentHash: string;
      try {
        currentHash = stateHash(state);
      } catch {
        return {
          ok: false,
          reason: 'step_error',
          totalFrames,
          verifiedFrames,
          firstDivergenceFrame: frame,
          initialStateHash: actualInitialHash,
          finalState: state,
          roundTripFramesChecked,
        };
      }
      lastComputedHash = currentHash;

      if (cp !== undefined) {
        if (currentHash !== cp.stateHash) {
          return {
            ok: false,
            reason: 'checkpoint_hash_mismatch',
            totalFrames,
            verifiedFrames,
            firstDivergenceFrame: frame,
            expectedHash: cp.stateHash,
            actualHash: currentHash,
            initialStateHash: actualInitialHash,
            finalStateHash: currentHash,
            finalState: state,
            roundTripFramesChecked,
          };
        }
        if (
          (cp.floor !== undefined && cp.floor !== state.floor) ||
          (cp.phase !== undefined && cp.phase !== state.phase)
        ) {
          return {
            ok: false,
            reason: 'checkpoint_metadata_mismatch',
            totalFrames,
            verifiedFrames,
            firstDivergenceFrame: frame,
            expectedHash: cp.stateHash,
            actualHash: currentHash,
            initialStateHash: actualInitialHash,
            finalStateHash: currentHash,
            finalState: state,
            roundTripFramesChecked,
          };
        }
      }

      if (needRoundTrip) {
        const rt = executeSaveRoundTrip(state, frame, currentHash, onRoundTripState);
        roundTripFramesChecked.push(frame);
        if (!rt.ok) {
          return {
            ok: false,
            reason: 'save_roundtrip_hash_mismatch',
            totalFrames,
            verifiedFrames,
            firstDivergenceFrame: frame,
            expectedHash: currentHash,
            ...(rt.actualHash !== undefined ? { actualHash: rt.actualHash } : {}),
            initialStateHash: actualInitialHash,
            ...(rt.actualHash !== undefined ? { finalStateHash: rt.actualHash } : {}),
            finalState: rt.state ?? state,
            roundTripFramesChecked,
          };
        }
        state = rt.state;
      }
    }

    verifiedFrames = frame;
  }

  if (frameLimit === totalFrames) {
    if (lastComputedHash !== cleanLog.finalStateHash) {
      return {
        ok: false,
        reason: 'final_hash_mismatch',
        totalFrames,
        verifiedFrames: totalFrames > 0 ? totalFrames - 1 : 0,
        firstDivergenceFrame: totalFrames,
        expectedHash: cleanLog.finalStateHash,
        actualHash: lastComputedHash,
        initialStateHash: actualInitialHash,
        finalStateHash: lastComputedHash,
        finalState: state,
        roundTripFramesChecked,
      };
    }
    if (
      (cleanLog.metadata?.finalPhase !== undefined &&
        cleanLog.metadata.finalPhase !== state.phase) ||
      (cleanLog.metadata?.floorReached !== undefined &&
        cleanLog.metadata.floorReached !== peakFloor)
    ) {
      return {
        ok: false,
        reason: 'final_metadata_mismatch',
        totalFrames,
        verifiedFrames: totalFrames > 0 ? totalFrames - 1 : 0,
        firstDivergenceFrame: totalFrames,
        expectedHash: cleanLog.finalStateHash,
        actualHash: lastComputedHash,
        initialStateHash: actualInitialHash,
        finalStateHash: lastComputedHash,
        finalState: state,
        roundTripFramesChecked,
      };
    }
  }

  return {
    ok: true,
    totalFrames,
    verifiedFrames,
    firstDivergenceFrame: null,
    initialStateHash: actualInitialHash,
    finalStateHash: lastComputedHash,
    finalState: state,
    roundTripFramesChecked,
  };
}

// ---------------------------------------------------------------------------
// Portable Anti-Tamper `NCR1` Replay Code Codec
// ---------------------------------------------------------------------------

/**
 * Encodes a validated `ReplayLogV1` into a portable anti-tamper code:
 * `NCR1-<16-hex-checksum>-<base64url(utf8(canonicalJson))>`
 */
export function encodeReplayCode(log: ReplayLogV1): ReplayEncodeResult {
  let clean: ReplayLogV1 | null;
  try {
    clean = parseReplayLogV1Snapshot(log);
  } catch {
    return { ok: false, reason: 'invalid_replay_log' };
  }
  if (clean === null) {
    return { ok: false, reason: 'invalid_replay_log' };
  }
  try {
    const json = JSON.stringify(canonicalizeForJson(clean));
    if (json.length > MAX_REPLAY_JSON_CHARS) {
      return { ok: false, reason: 'oversized' };
    }
    const payloadB64 = encodeBase64Url(encodeUtf8(json));
    const checksum = computeBackupChecksum(REPLAY_CODE_PREFIX, payloadB64);
    const code = `${REPLAY_CODE_PREFIX}-${checksum}-${payloadB64}`;
    if (code.length > MAX_REPLAY_CODE_CHARS) {
      return { ok: false, reason: 'oversized' };
    }
    return { ok: true, code };
  } catch {
    return { ok: false, reason: 'invalid_replay_log' };
  }
}

/**
 * Fail-closed decoder for `NCR1` replay codes.
 * Checks DoS size caps BEFORE trimming, verifies prefix, dual-domain 64-bit checksum,
 * strict base64url + UTF-8 decoding, JSON parsing, recursive prototype-pollution safety,
 * and full `isValidReplayLogV1` validation.
 */
export function decodeReplayCode(code: string): ReplayDecodeResult {
  if (typeof code !== 'string') {
    return { ok: false, reason: 'invalid_format' };
  }
  if (code.length > MAX_REPLAY_CODE_CHARS) {
    return { ok: false, reason: 'oversized' };
  }

  const trimmed = normalizeTransferCodeInput(code);
  if (trimmed.length === 0) {
    return { ok: false, reason: 'invalid_format' };
  }

  const firstDash = trimmed.indexOf('-');
  if (firstDash <= 0) {
    return { ok: false, reason: 'invalid_format' };
  }
  const secondDash = trimmed.indexOf('-', firstDash + 1);
  if (secondDash <= firstDash + 1 || secondDash >= trimmed.length - 1) {
    return { ok: false, reason: 'invalid_format' };
  }

  const prefix = trimmed.slice(0, firstDash);
  const checksumHex = trimmed.slice(firstDash + 1, secondDash);
  const payloadB64 = trimmed.slice(secondDash + 1);

  if (!REPLAY_PREFIX_FORMAT_REGEX.test(prefix) || !META_HASH_HEX_REGEX.test(checksumHex)) {
    return { ok: false, reason: 'invalid_format' };
  }

  if (prefix !== REPLAY_CODE_PREFIX) {
    return {
      ok: false,
      reason: REPLAY_VERSIONED_PREFIX_REGEX.test(prefix)
        ? 'unsupported_version'
        : 'invalid_prefix',
    };
  }

  const expectedChecksum = computeBackupChecksum(prefix, payloadB64);
  if (checksumHex !== expectedChecksum) {
    return { ok: false, reason: 'checksum_mismatch' };
  }

  const decodedBytes = decodeBase64Url(payloadB64);
  if (decodedBytes === null) {
    return { ok: false, reason: 'invalid_payload' };
  }

  const utf8Result = decodeUtf8(decodedBytes, MAX_REPLAY_JSON_CHARS);
  if (!utf8Result.ok) {
    return {
      ok: false,
      reason: utf8Result.reason === 'oversized' ? 'oversized' : 'invalid_payload',
    };
  }
  const decodedJson = utf8Result.text;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedJson) as unknown;
  } catch {
    return { ok: false, reason: 'invalid_payload' };
  }

  if (containsUnsafeOwnKey(parsed)) {
    return { ok: false, reason: 'unsafe_payload' };
  }

  const clean = parseReplayLogV1Snapshot(parsed);
  if (clean === null) {
    return { ok: false, reason: 'invalid_replay_log' };
  }

  return { ok: true, log: clean };
}

// ---------------------------------------------------------------------------
// Slot-Scoped Replay Sidecar Persistence (`REPLAY_STORAGE_KEY`)
// ---------------------------------------------------------------------------

function isReplayStorageLike(candidate: unknown): candidate is ReplayStorageLike {
  try {
    return (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as ReplayStorageLike).getItem === 'function' &&
      typeof (candidate as ReplayStorageLike).setItem === 'function' &&
      typeof (candidate as ReplayStorageLike).removeItem === 'function'
    );
  } catch {
    return false;
  }
}

function resolveReplayStorage(override?: ReplayStorageLike | null): ReplayStorageLike | null {
  if (override !== undefined) {
    return isReplayStorageLike(override) ? override : null;
  }
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
      return null;
    }
    const ls = (globalThis as { localStorage?: unknown }).localStorage;
    return isReplayStorageLike(ls) ? ls : null;
  } catch {
    return null;
  }
}

function tryRemoveReplayKey(storage: ReplayStorageLike): void {
  try {
    storage.removeItem(REPLAY_STORAGE_KEY);
  } catch {
    // Best-effort cleanup under restricted or failing storage.
  }
}

/**
 * Persists a validated `ReplayLogV1` into `REPLAY_STORAGE_KEY` (`nightcodex.replay.v1`) as an
 * anti-tamper `NCR1` code. Works transparently with `createSlotScopedStorage(rawStorage, slotId)`.
 */
export function saveRunReplayLog(
  log: ReplayLogV1,
  storage?: ReplayStorageLike | null,
  options?: SaveRunReplayOptions,
): SaveRunReplayResult {
  let preserveFutureVersion = false;
  if (options !== undefined) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      return { ok: false, reason: 'invalid_options' };
    }
    const preserveProp = readOwnDataProp(options, 'preserveFutureVersion');
    if (!preserveProp.ok) {
      return { ok: false, reason: 'invalid_options' };
    }
    if (preserveProp.present && preserveProp.value !== undefined) {
      if (typeof preserveProp.value !== 'boolean') {
        return { ok: false, reason: 'invalid_options' };
      }
      preserveFutureVersion = preserveProp.value;
    }
  }
  const target = resolveReplayStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }
  if (preserveFutureVersion) {
    let existing: unknown;
    try {
      existing = target.getItem(REPLAY_STORAGE_KEY);
    } catch {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (isFutureVersionReplayRaw(existing)) {
      return { ok: false, reason: 'future_version_protected' };
    }
  }
  const encoded = encodeReplayCode(log);
  if (!encoded.ok) {
    return {
      ok: false,
      reason: encoded.reason === 'oversized' ? 'oversized' : 'invalid_replay_log',
    };
  }
  try {
    target.setItem(REPLAY_STORAGE_KEY, encoded.code);
    return { ok: true, codeLength: encoded.code.length };
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
}

/**
 * Loads and validates the persisted active-run replay log from `REPLAY_STORAGE_KEY`.
 *
 * Fail-closed & preservation guarantees:
 * - Checks DoS length limits before trimming/decoding.
 * - Verifies `contentFingerprint` against the active `ContentPack` and optional
 *   `expectedFinalStateHash` against the resumed `RunState`.
 * - When `cleanupOnError: true`, removes ONLY corrupted payloads and `state_hash_mismatch`
 *   stale replays; NEVER deletes future-version (`unsupported_version`),
 *   `content_fingerprint_mismatch`, or `invalid_content_pack` payloads.
 */
export function loadRunReplayLog(
  storage?: ReplayStorageLike | null,
  options?: LoadRunReplayOptions,
): LoadRunReplayResult {
  let content: ContentPack = CONTENT_PACK;
  let expectedFinalStateHash: string | undefined;
  let cleanupOnError = false;

  if (options !== undefined) {
    try {
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        return { status: 'error', reason: 'invalid_options' };
      }
      const contentProp = readOwnDataProp(options, 'content');
      const expectedHashProp = readOwnDataProp(options, 'expectedFinalStateHash');
      const cleanupProp = readOwnDataProp(options, 'cleanupOnError');
      if (!contentProp.ok || !expectedHashProp.ok || !cleanupProp.ok) {
        return { status: 'error', reason: 'invalid_options' };
      }
      if (contentProp.present && contentProp.value !== undefined) {
        content = contentProp.value as ContentPack;
      }
      if (expectedHashProp.present && expectedHashProp.value !== undefined) {
        if (typeof expectedHashProp.value !== 'string') {
          return { status: 'error', reason: 'invalid_options' };
        }
        const normalizedExpectedHash = expectedHashProp.value.toLowerCase();
        if (!STATE_HASH_HEX_REGEX.test(normalizedExpectedHash)) {
          return { status: 'error', reason: 'invalid_options' };
        }
        expectedFinalStateHash = normalizedExpectedHash;
      }
      if (cleanupProp.present && cleanupProp.value !== undefined) {
        if (typeof cleanupProp.value !== 'boolean') {
          return { status: 'error', reason: 'invalid_options' };
        }
        cleanupOnError = cleanupProp.value;
      }
    } catch {
      return { status: 'error', reason: 'invalid_options' };
    }
  }

  const target = resolveReplayStorage(storage);
  if (target === null) {
    return { status: 'error', reason: 'storage_unavailable' };
  }

  let raw: unknown;
  try {
    raw = target.getItem(REPLAY_STORAGE_KEY);
  } catch {
    return { status: 'error', reason: 'storage_unavailable' };
  }

  if (raw === null || typeof raw !== 'string') {
    return { status: 'empty' };
  }
  if (raw.length > MAX_REPLAY_CODE_CHARS) {
    if (cleanupOnError) {
      tryRemoveReplayKey(target);
    }
    return { status: 'error', reason: 'corrupted' };
  }

  const decoded = decodeReplayCode(raw);
  if (!decoded.ok) {
    if (decoded.reason === 'unsupported_version') {
      return { status: 'error', reason: 'unsupported_version' };
    }
    if (cleanupOnError) {
      tryRemoveReplayKey(target);
    }
    return { status: 'error', reason: 'corrupted' };
  }

  let actualFingerprint: string;
  try {
    actualFingerprint = computeContentPackFingerprint(content);
  } catch {
    return { status: 'error', reason: 'invalid_content_pack' };
  }
  if (decoded.log.contentFingerprint !== actualFingerprint) {
    return { status: 'error', reason: 'content_fingerprint_mismatch' };
  }

  if (
    expectedFinalStateHash !== undefined &&
    decoded.log.finalStateHash !== expectedFinalStateHash
  ) {
    if (cleanupOnError) {
      tryRemoveReplayKey(target);
    }
    return { status: 'error', reason: 'state_hash_mismatch' };
  }

  return { status: 'ok', log: decoded.log };
}

function isFutureVersionReplayRaw(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_REPLAY_CODE_CHARS) {
    return false;
  }
  const trimmed = raw.trim();
  const firstDash = trimmed.indexOf('-');
  if (firstDash <= 0) {
    return false;
  }
  const secondDash = trimmed.indexOf('-', firstDash + 1);
  if (secondDash <= firstDash + 1 || secondDash >= trimmed.length - 1) {
    return false;
  }
  const prefix = trimmed.slice(0, firstDash);
  const checksumHex = trimmed.slice(firstDash + 1, secondDash);
  if (!META_HASH_HEX_REGEX.test(checksumHex)) {
    return false;
  }
  const match = REPLAY_VERSIONED_PREFIX_REGEX.exec(prefix);
  if (match === null || match[1] === undefined) {
    return false;
  }
  const digits = match[1];
  if (digits.length > 15) {
    return true;
  }
  const version = Number(digits);
  return Number.isSafeInteger(version) && version > REPLAY_SCHEMA_VERSION;
}

/**
 * Removes `REPLAY_STORAGE_KEY` cleanly when present.
 * Executes zero `removeItem` calls if the key is already absent, or when
 * `options.preserveFutureVersion` is `true` and the stored payload is a future `NCR2+` version.
 */
export function clearRunReplayLog(
  storage?: ReplayStorageLike | null,
  options?: ClearRunReplayOptions,
): boolean {
  let preserveFutureVersion = false;
  if (options !== undefined) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      return false;
    }
    const preserveProp = readOwnDataProp(options, 'preserveFutureVersion');
    if (!preserveProp.ok) {
      return false;
    }
    if (preserveProp.present && preserveProp.value !== undefined) {
      if (typeof preserveProp.value !== 'boolean') {
        return false;
      }
      preserveFutureVersion = preserveProp.value;
    }
  }
  const target = resolveReplayStorage(storage);
  if (target === null) {
    return false;
  }
  let raw: unknown;
  try {
    raw = target.getItem(REPLAY_STORAGE_KEY);
  } catch {
    return false;
  }
  if (raw === null || raw === undefined) {
    return true;
  }
  if (preserveFutureVersion && isFutureVersionReplayRaw(raw)) {
    return true;
  }
  try {
    target.removeItem(REPLAY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Headless Live-Sim-Bench Adapter (Zero `tools/` Imports)
// ---------------------------------------------------------------------------

/**
 * Converts recorded headless balance simulator output (`simulateLiveRun(..., { recordSteps: true })`)
 * into a validated `ReplayLogV1` without importing `tools/**` from `src/**`.
 */
export function buildReplayFromLiveSimResult(
  simResult: LiveSimResultLike,
  options?: BuildReplayFromLiveSimOptions,
): BuildReplayFromLiveSimResult {
  try {
    if (simResult === null || typeof simResult !== 'object' || Array.isArray(simResult)) {
      return { ok: false, reason: 'invalid_sim_result' };
    }

    const seedProp = readOwnDataProp(simResult, 'seed');
    if (!seedProp.ok || typeof seedProp.value !== 'number' || !Number.isFinite(seedProp.value)) {
      return { ok: false, reason: 'invalid_seed' };
    }
    const maxFloorsProp = readOwnDataProp(simResult, 'maxFloors');
    if (!maxFloorsProp.ok || !isBoundedPositiveInt(maxFloorsProp.value, MAX_BEST_FLOOR)) {
      return { ok: false, reason: 'invalid_max_floors' };
    }
    const stepsProp = readOwnDataProp(simResult, 'recordedSteps');
    if (!stepsProp.ok) {
      return { ok: false, reason: 'invalid_recorded_steps' };
    }
    const rawSteps = stepsProp.value;
    if (!Array.isArray(rawSteps)) {
      return { ok: false, reason: 'missing_recorded_steps' };
    }
    if (Object.getPrototypeOf(rawSteps) !== Array.prototype || hasOwnUnsafeKey(rawSteps)) {
      return { ok: false, reason: 'invalid_recorded_steps' };
    }
    const stepsLenProp = readOwnDataProp(rawSteps, 'length');
    if (
      !stepsLenProp.ok ||
      !stepsLenProp.present ||
      !isNonNegSafeInt(stepsLenProp.value) ||
      rawSteps.length !== stepsLenProp.value
    ) {
      return { ok: false, reason: 'invalid_recorded_steps' };
    }
    const totalSteps = stepsLenProp.value;
    if (totalSteps > MAX_REPLAY_INPUTS) {
      return { ok: false, reason: 'too_many_inputs' };
    }
    const initHashProp = readOwnDataProp(simResult, 'initialStateHash');
    if (
      !initHashProp.ok ||
      typeof initHashProp.value !== 'string' ||
      !STATE_HASH_HEX_REGEX.test(initHashProp.value)
    ) {
      return { ok: false, reason: 'missing_initial_state_hash' };
    }
    const finalHashProp = readOwnDataProp(simResult, 'finalStateHash');
    if (
      !finalHashProp.ok ||
      typeof finalHashProp.value !== 'string' ||
      !STATE_HASH_HEX_REGEX.test(finalHashProp.value)
    ) {
      return { ok: false, reason: 'invalid_final_state_hash' };
    }

    const normalizedSeed = normalizeSeedUint32(seedProp.value);
    const simMaxFloors = maxFloorsProp.value;
    const initialStateHash = initHashProp.value;
    const finalStateHash = finalHashProp.value;

    let optStarterParty: unknown;
    let optLoadoutPatch: unknown;
    let content: ContentPack = CONTENT_PACK;
    let optCheckpointInterval: number | undefined;
    let optNow: (() => number) | undefined;
    let optLabel: unknown;

    if (options !== undefined) {
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        return { ok: false, reason: 'invalid_options' };
      }
      const spProp = readOwnDataProp(options, 'starterParty');
      const patchProp = readOwnDataProp(options, 'loadoutPatch');
      const contentProp = readOwnDataProp(options, 'content');
      const cpIntervalProp = readOwnDataProp(options, 'checkpointInterval');
      const nowProp = readOwnDataProp(options, 'now');
      const labelProp = readOwnDataProp(options, 'label');
      if (
        !spProp.ok ||
        !patchProp.ok ||
        !contentProp.ok ||
        !cpIntervalProp.ok ||
        !nowProp.ok ||
        !labelProp.ok
      ) {
        return { ok: false, reason: 'invalid_options' };
      }
      optStarterParty = spProp.value;
      optLoadoutPatch = patchProp.value;
      if (contentProp.present && contentProp.value !== undefined) {
        content = contentProp.value as ContentPack;
      }
      if (cpIntervalProp.present && cpIntervalProp.value !== undefined) {
        optCheckpointInterval = cpIntervalProp.value as number;
      }
      if (nowProp.present && nowProp.value !== undefined) {
        if (typeof nowProp.value !== 'function') {
          return { ok: false, reason: 'invalid_options' };
        }
        optNow = nowProp.value as () => number;
      }
      optLabel = labelProp.value;
    }

    const rawLoadoutRecord: Record<string, unknown> = {};
    let patchStarterParty: unknown;
    let patchMaxFloors: unknown;
    if (optLoadoutPatch !== undefined) {
      if (!isPlainRecord(optLoadoutPatch)) {
        return { ok: false, reason: 'invalid_loadout' };
      }
      const patchKeys = Object.keys(optLoadoutPatch);
      if (patchKeys.length > VALID_REPLAY_LOADOUT_KEYS.size) {
        return { ok: false, reason: 'invalid_loadout' };
      }
      for (let i = 0; i < patchKeys.length; i += 1) {
        const key = patchKeys[i]!;
        if (!VALID_REPLAY_LOADOUT_KEYS.has(key)) {
          return { ok: false, reason: 'invalid_loadout' };
        }
        const prop = readOwnDataProp(optLoadoutPatch, key);
        if (!prop.ok) {
          return { ok: false, reason: 'invalid_loadout' };
        }
        if (prop.present && prop.value !== undefined) {
          rawLoadoutRecord[key] = prop.value;
        }
      }
      patchStarterParty = rawLoadoutRecord['starterParty'];
      patchMaxFloors = rawLoadoutRecord['maxFloors'];
    }

    rawLoadoutRecord['starterParty'] =
      optStarterParty !== undefined
        ? optStarterParty
        : patchStarterParty !== undefined
          ? patchStarterParty
          : DEFAULT_LIVE_SIM_STARTER_PARTY;
    rawLoadoutRecord['maxFloors'] =
      patchMaxFloors !== undefined ? patchMaxFloors : simMaxFloors;

    let loadoutSnapshot: ReplayLoadoutSnapshot;
    try {
      loadoutSnapshot = snapshotReplayLoadout(rawLoadoutRecord as unknown as Loadout);
    } catch {
      return { ok: false, reason: 'invalid_loadout' };
    }
    if (!isValidReplayLoadoutSnapshot(loadoutSnapshot)) {
      return { ok: false, reason: 'invalid_loadout' };
    }

    let contentFingerprint: string;
    try {
      contentFingerprint = computeContentPackFingerprint(content);
    } catch {
      return { ok: false, reason: 'invalid_content_pack' };
    }

    const checkpointInterval = resolveCheckpointInterval(optCheckpointInterval);
    const inputs: Input[] = [];
    const checkpointsByFrame = new Map<number, ReplayCheckpoint>([
      [
        0,
        {
          frame: 0,
          stateHash: initialStateHash,
          floor: 1,
          phase: 'explore',
        },
      ],
    ]);

    let floorReached = 1;
    let finalPhase: RunPhase = 'explore';
    let lastStepHash: string | null = null;

    for (let i = 0; i < totalSteps; i += 1) {
      const recRes = readOwnDataIndex(rawSteps, i);
      if (!recRes.ok) {
        return { ok: false, reason: 'invalid_recorded_steps' };
      }
      const rec = recRes.value;
      if (rec === undefined || rec === null || typeof rec !== 'object' || Array.isArray(rec)) {
        return { ok: false, reason: 'invalid_recorded_steps' };
      }
      const frameIdxProp = readOwnDataProp(rec, 'frameIndex');
      const recHashProp = readOwnDataProp(rec, 'stateHash');
      const recPhaseProp = readOwnDataProp(rec, 'phase');
      const recFloorProp = readOwnDataProp(rec, 'floor');
      const recInputProp = readOwnDataProp(rec, 'input');
      if (
        !frameIdxProp.ok ||
        !recHashProp.ok ||
        !recPhaseProp.ok ||
        !recFloorProp.ok ||
        frameIdxProp.value !== i + 1 ||
        typeof recHashProp.value !== 'string' ||
        !STATE_HASH_HEX_REGEX.test(recHashProp.value) ||
        typeof recPhaseProp.value !== 'string' ||
        !VALID_RUN_PHASES.has(recPhaseProp.value) ||
        !isBoundedPositiveInt(recFloorProp.value, MAX_BEST_FLOOR)
      ) {
        return { ok: false, reason: 'invalid_recorded_steps' };
      }
      if (!recInputProp.ok) {
        return { ok: false, reason: 'invalid_input' };
      }
      const clonedInput = parseReplayInput(recInputProp.value);
      if (clonedInput === null) {
        return { ok: false, reason: 'invalid_input' };
      }
      const recFrame = frameIdxProp.value;
      const recStateHash = recHashProp.value;
      const recPhase = recPhaseProp.value as RunPhase;
      const recFloor = recFloorProp.value;

      inputs.push(clonedInput);
      lastStepHash = recStateHash;
      if (recFloor > floorReached) {
        floorReached = recFloor;
      }
      finalPhase = recPhase;

      const isLast = recFrame === totalSteps;
      const isPeriodic =
        checkpointInterval > 0 &&
        recFrame % checkpointInterval === 0 &&
        checkpointsByFrame.size < MAX_REPLAY_CHECKPOINTS - 1;
      if (isLast || isPeriodic) {
        checkpointsByFrame.set(recFrame, {
          frame: recFrame,
          stateHash: recStateHash,
          floor: recFloor,
          phase: recPhase,
        });
      }
    }

    const expectedFinal = lastStepHash !== null ? lastStepHash : initialStateHash;
    if (finalStateHash !== expectedFinal) {
      return { ok: false, reason: 'final_state_hash_mismatch' };
    }

    const sortedFrames = [...checkpointsByFrame.keys()].sort((a, b) => a - b);
    const checkpoints: ReplayCheckpoint[] = sortedFrames.map((frame) =>
      cloneReplayCheckpoint(checkpointsByFrame.get(frame)!),
    );

    const label = truncateReplayLabel(optLabel);
    const createdAt = safeTimestampFromClock(optNow);

    const log: ReplayLogV1 = {
      schemaVersion: REPLAY_SCHEMA_VERSION,
      seed: normalizedSeed,
      contentFingerprint,
      loadout: loadoutSnapshot,
      inputs,
      initialStateHash,
      finalStateHash,
      checkpoints,
      ...(createdAt !== undefined ? { createdAt } : {}),
      metadata: {
        ...(label !== undefined ? { label } : {}),
        finalPhase,
        floorReached,
      },
    };

    const validated = parseReplayLogV1Snapshot(log);
    if (validated === null) {
      return { ok: false, reason: 'invalid_replay_log' };
    }

    return { ok: true, log: validated };
  } catch {
    return { ok: false, reason: 'invalid_sim_result' };
  }
}
