/**
 * Dual-slot browser localStorage persistence for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**` (wall-clock `savedAt` lives ONLY in save wrappers, never in `RunState`).
 * - Imports `stateHash` and types strictly from `../sim/index`.
 * - Two isolated slots:
 *   1. `nightcodex.meta.v1`: persistent codex (兽谱), unlocked relics, and career totals.
 *   2. `nightcodex.run.v1`: active in-progress `RunState` guarded by `schemaVersion` + `stateHash`.
 * - Every read/write/remove degrades gracefully under missing `localStorage`, private mode,
 *   quota exhaustion, schema mismatch, JSON corruption, or tampered `stateHash`.
 */

import {
  stateHash,
  type CodexEntry,
  type CodexSnapshot,
  type RunPhase,
  type RunState,
} from '../sim/index';

export const SAVE_SCHEMA_VERSION = 1 as const;
export const META_STORAGE_KEY = 'nightcodex.meta.v1';
export const RUN_STORAGE_KEY = 'nightcodex.run.v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MetaProgress {
  readonly codex: CodexSnapshot;
  readonly unlockedRelicIds: readonly string[];
  readonly bestFloor: number;
  readonly runsCompleted: number;
  readonly runsAttempted: number;
}

export interface MetaSavePayload extends MetaProgress {
  readonly schemaVersion: typeof SAVE_SCHEMA_VERSION;
  readonly savedAt: number;
}

export interface RunSavePayload {
  readonly schemaVersion: typeof SAVE_SCHEMA_VERSION;
  readonly savedAt: number;
  readonly stateHash: string;
  readonly state: RunState;
}

export type LoadResult<T> =
  | { readonly status: 'ok'; readonly data: T }
  | {
      readonly status: 'empty';
      readonly reason?: 'not_found' | 'storage_unavailable' | 'terminal_phase';
    }
  | { readonly status: 'version_mismatch'; readonly foundVersion: unknown }
  | { readonly status: 'corrupted'; readonly reason: string };

export interface SaveWriteResult {
  readonly ok: boolean;
  readonly reason?: 'unavailable' | 'quota_or_write_error' | 'invalid_phase';
}

export interface BootQueryOptions {
  readonly explicitSeed: number | null;
  readonly explicitFloors: number | null;
  readonly forceResume: boolean;
  readonly freshMeta: boolean;
}

export type BootSaveNotice = 'resumed' | 'meta_loaded' | 'run_degraded' | 'none';

export interface BootPlan {
  readonly mode: 'resume' | 'fresh';
  readonly resumedState: RunState | null;
  readonly seed: number;
  readonly maxFloors: number;
  readonly initialCodex: CodexSnapshot | undefined;
  readonly initialUnlockedRelicIds: readonly string[] | undefined;
  readonly metaLoaded: boolean;
  readonly persistRun: boolean;
  readonly persistMeta: boolean;
  readonly notice: BootSaveNotice;
}

const VALID_RUN_PHASES: ReadonlySet<string> = new Set<RunPhase>([
  'explore',
  'battle',
  'reward',
  'gameover',
  'victory',
]);

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isNonNegSafeInt(value: unknown): value is number {
  return isSafeInt(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return isSafeInt(value) && value >= 1;
}

function isValidPoint(value: unknown): boolean {
  return isPlainRecord(value) && isSafeInt(value['x']) && isSafeInt(value['y']);
}

function isValidStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isValidCodexSnapshot(value: unknown): value is CodexSnapshot {
  if (!isPlainRecord(value)) {
    return false;
  }
  const entries = value['entries'];
  if (!isPlainRecord(entries)) {
    return false;
  }
  if (
    !isNonNegSafeInt(value['pactedSpeciesCount']) ||
    !isNonNegSafeInt(value['totalSpeciesCount']) ||
    !isNonNegSafeInt(value['globalBonusBp'])
  ) {
    return false;
  }

  for (const key of Object.keys(entries)) {
    if (key.length === 0 || isUnsafeKey(key)) {
      return false;
    }
    const entry = entries[key];
    if (!isPlainRecord(entry)) {
      return false;
    }
    if (
      entry['speciesId'] !== key ||
      !isNonNegSafeInt(entry['seenCount']) ||
      !isNonNegSafeInt(entry['pactedCount']) ||
      !isValidStringArray(entry['discoveredAffixes'])
    ) {
      return false;
    }
  }
  return true;
}

function isValidRngState(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 4) {
    return false;
  }
  let combined = 0;
  for (let i = 0; i < 4; i += 1) {
    const lane = value[i];
    if (!isNonNegSafeInt(lane) || lane > 0xffffffff) {
      return false;
    }
    combined |= lane >>> 0;
  }
  return combined !== 0;
}

function isValidRunStateShape(value: unknown): value is RunState {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (
    value['version'] !== 1 ||
    !isSafeInt(value['seed']) ||
    !isNonNegSafeInt(value['tick']) ||
    !isPositiveSafeInt(value['fixedStepMs']) ||
    !isPositiveSafeInt(value['floor']) ||
    !isPositiveSafeInt(value['maxFloors']) ||
    typeof value['floorHostility'] !== 'number' ||
    !Number.isFinite(value['floorHostility']) ||
    value['floorHostility'] < 0
  ) {
    return false;
  }

  const phase = value['phase'];
  if (typeof phase !== 'string' || !VALID_RUN_PHASES.has(phase)) {
    return false;
  }

  if (!isValidRngState(value['rngState'])) {
    return false;
  }

  const dungeon = value['dungeon'];
  if (!isPlainRecord(dungeon)) {
    return false;
  }
  const width = dungeon['width'];
  const height = dungeon['height'];
  const tiles = dungeon['tiles'];
  const visible = dungeon['visible'];
  const explored = dungeon['explored'];
  if (
    !isPositiveSafeInt(width) ||
    !isPositiveSafeInt(height) ||
    !Array.isArray(tiles) ||
    !Array.isArray(visible) ||
    !Array.isArray(explored) ||
    tiles.length !== width * height ||
    visible.length !== width * height ||
    explored.length !== width * height ||
    !Array.isArray(dungeon['rooms']) ||
    !Array.isArray(dungeon['encounters']) ||
    !Array.isArray(dungeon['shrines']) ||
    !isValidPoint(dungeon['playerPos']) ||
    !isValidPoint(dungeon['stairsPos'])
  ) {
    return false;
  }

  const party = value['party'];
  if (!isPlainRecord(party)) {
    return false;
  }
  const members = party['members'];
  const activeIndex = party['activeIndex'];
  if (
    !Array.isArray(members) ||
    members.length < 1 ||
    members.length > 3 ||
    !isNonNegSafeInt(activeIndex) ||
    activeIndex >= members.length ||
    party['maxSize'] !== 3
  ) {
    return false;
  }
  for (const member of members) {
    if (
      !isPlainRecord(member) ||
      typeof member['uid'] !== 'string' ||
      typeof member['speciesId'] !== 'string' ||
      !isNonNegSafeInt(member['hp']) ||
      !isPositiveSafeInt(member['maxHp']) ||
      !isNonNegSafeInt(member['charge']) ||
      !isPositiveSafeInt(member['maxCharge'])
    ) {
      return false;
    }
  }

  if (!Array.isArray(value['relics']) || !isValidCodexSnapshot(value['codex'])) {
    return false;
  }

  const battle = value['battle'];
  if (phase === 'battle') {
    if (
      !isPlainRecord(battle) ||
      !isPositiveSafeInt(battle['turn']) ||
      typeof battle['encounterId'] !== 'string' ||
      !Array.isArray(battle['enemies']) ||
      battle['enemies'].length < 1 ||
      !Array.isArray(battle['enemyIntents']) ||
      !isNonNegSafeInt(battle['enemyEnrageStacks']) ||
      typeof battle['enemyShieldBroken'] !== 'boolean' ||
      !isNonNegSafeInt(battle['enemyAdvantageHits']) ||
      !isPlainRecord(battle['skillCooldowns']) ||
      !isNonNegSafeInt(battle['pactAttempts']) ||
      !isPositiveSafeInt(battle['maxPactAttempts']) ||
      !isPlainRecord(battle['pactFactors'])
    ) {
      return false;
    }
    const cooldowns = battle['skillCooldowns'];
    for (const key of Object.keys(cooldowns)) {
      if (isUnsafeKey(key) || !isNonNegSafeInt(cooldowns[key])) {
        return false;
      }
    }
  } else if (battle !== null) {
    return false;
  }

  const stats = value['stats'];
  if (
    !isPlainRecord(stats) ||
    !isNonNegSafeInt(stats['stepsTaken']) ||
    !isPositiveSafeInt(stats['maxFloorReached'])
  ) {
    return false;
  }

  if (!Array.isArray(value['lastEvents'])) {
    return false;
  }

  return true;
}

export function isResumablePhase(phase: RunPhase): boolean {
  return phase === 'explore' || phase === 'battle' || phase === 'reward';
}

export function resolveDefaultStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { readonly localStorage?: unknown }).localStorage;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as StorageLike).getItem === 'function' &&
      typeof (candidate as StorageLike).setItem === 'function' &&
      typeof (candidate as StorageLike).removeItem === 'function'
    ) {
      return candidate as StorageLike;
    }
    return null;
  } catch {
    return null;
  }
}

function getStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) {
    return override;
  }
  return resolveDefaultStorage();
}

function safeGetItem(storage: StorageLike, key: string): { readonly ok: boolean; readonly value: string | null } {
  try {
    const raw: unknown = storage.getItem(key);
    return { ok: true, value: typeof raw === 'string' ? raw : null };
  } catch {
    return { ok: false, value: null };
  }
}

function safeRemoveItem(storage: StorageLike, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage removal errors in restricted environments.
  }
}

function safeTimestamp(now?: () => number): number {
  try {
    const raw = (now ?? Date.now)();
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
  } catch {
    return 0;
  }
}

export function clearRunSave(storage?: StorageLike | null): void {
  const target = getStorage(storage);
  if (target === null) {
    return;
  }
  safeRemoveItem(target, RUN_STORAGE_KEY);
}

export function saveMetaProgress(
  meta: MetaProgress,
  storage?: StorageLike | null,
  now?: () => number,
): SaveWriteResult {
  const target = getStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'unavailable' };
  }
  const payload: MetaSavePayload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: safeTimestamp(now),
    codex: meta.codex,
    unlockedRelicIds: [...meta.unlockedRelicIds],
    bestFloor: Math.max(0, Math.floor(meta.bestFloor)),
    runsCompleted: Math.max(0, Math.floor(meta.runsCompleted)),
    runsAttempted: Math.max(0, Math.floor(meta.runsAttempted)),
  };
  try {
    target.setItem(META_STORAGE_KEY, JSON.stringify(payload));
    return { ok: true };
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
}

export function loadMetaSave(storage?: StorageLike | null): LoadResult<MetaSavePayload> {
  const target = getStorage(storage);
  if (target === null) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  const rawRes = safeGetItem(target, META_STORAGE_KEY);
  if (!rawRes.ok) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  if (rawRes.value === null || rawRes.value.trim().length === 0) {
    return { status: 'empty', reason: 'not_found' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawRes.value) as unknown;
  } catch {
    return { status: 'corrupted', reason: 'invalid_json' };
  }

  if (!isPlainRecord(parsed)) {
    return { status: 'corrupted', reason: 'non_object_payload' };
  }

  const version = parsed['schemaVersion'];
  if (version !== SAVE_SCHEMA_VERSION) {
    if (typeof version === 'number' || typeof version === 'string') {
      return { status: 'version_mismatch', foundVersion: version };
    }
    return { status: 'corrupted', reason: 'missing_schema_version' };
  }

  const savedAt = parsed['savedAt'];
  const codex = parsed['codex'];
  const unlockedRelicIds = parsed['unlockedRelicIds'];
  const bestFloor = parsed['bestFloor'];
  const runsCompleted = parsed['runsCompleted'];
  const runsAttempted = parsed['runsAttempted'];

  if (
    !isNonNegSafeInt(savedAt) ||
    !isValidCodexSnapshot(codex) ||
    !isValidStringArray(unlockedRelicIds) ||
    !isNonNegSafeInt(bestFloor) ||
    !isNonNegSafeInt(runsCompleted) ||
    !isNonNegSafeInt(runsAttempted)
  ) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }

  return {
    status: 'ok',
    data: {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt,
      codex,
      unlockedRelicIds,
      bestFloor,
      runsCompleted,
      runsAttempted,
    },
  };
}

export function saveRunState(
  state: RunState,
  storage?: StorageLike | null,
  now?: () => number,
): SaveWriteResult {
  const target = getStorage(storage);
  if (!isResumablePhase(state.phase)) {
    if (target !== null) {
      safeRemoveItem(target, RUN_STORAGE_KEY);
    }
    return { ok: false, reason: 'invalid_phase' };
  }
  if (target === null) {
    return { ok: false, reason: 'unavailable' };
  }
  try {
    const hash = stateHash(state);
    const payload: RunSavePayload = {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: safeTimestamp(now),
      stateHash: hash,
      state,
    };
    target.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
    return { ok: true };
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
}

export function loadRunSave(storage?: StorageLike | null): LoadResult<RunSavePayload> {
  const target = getStorage(storage);
  if (target === null) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  const rawRes = safeGetItem(target, RUN_STORAGE_KEY);
  if (!rawRes.ok) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  if (rawRes.value === null || rawRes.value.trim().length === 0) {
    return { status: 'empty', reason: 'not_found' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawRes.value) as unknown;
  } catch {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'invalid_json' };
  }

  if (!isPlainRecord(parsed)) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'non_object_payload' };
  }

  const version = parsed['schemaVersion'];
  if (version !== SAVE_SCHEMA_VERSION) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    if (typeof version === 'number' || typeof version === 'string') {
      return { status: 'version_mismatch', foundVersion: version };
    }
    return { status: 'corrupted', reason: 'missing_schema_version' };
  }

  const savedAt = parsed['savedAt'];
  const expectedHash = parsed['stateHash'];
  const rawState = parsed['state'];
  if (
    !isNonNegSafeInt(savedAt) ||
    typeof expectedHash !== 'string' ||
    expectedHash.length === 0 ||
    !isValidRunStateShape(rawState)
  ) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'invalid_run_fields' };
  }

  if (!isResumablePhase(rawState.phase)) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'empty', reason: 'terminal_phase' };
  }

  let computedHash: string;
  try {
    computedHash = stateHash(rawState);
  } catch {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'state_hash_error' };
  }

  if (computedHash !== expectedHash) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'state_hash_mismatch' };
  }

  return {
    status: 'ok',
    data: {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt,
      stateHash: expectedHash,
      state: rawState,
    },
  };
}

export function hasCodexChanged(prev: CodexSnapshot, next: CodexSnapshot): boolean {
  if (
    prev.pactedSpeciesCount !== next.pactedSpeciesCount ||
    prev.totalSpeciesCount !== next.totalSpeciesCount ||
    prev.globalBonusBp !== next.globalBonusBp
  ) {
    return true;
  }
  const prevKeys = Object.keys(prev.entries);
  const nextKeys = Object.keys(next.entries);
  if (prevKeys.length !== nextKeys.length) {
    return true;
  }
  for (const key of nextKeys) {
    const p = Object.prototype.hasOwnProperty.call(prev.entries, key)
      ? prev.entries[key]
      : undefined;
    const n = next.entries[key];
    if (p === undefined || n === undefined) {
      return true;
    }
    if (
      p.seenCount !== n.seenCount ||
      p.pactedCount !== n.pactedCount ||
      p.discoveredAffixes.length !== n.discoveredAffixes.length
    ) {
      return true;
    }
    for (let i = 0; i < n.discoveredAffixes.length; i += 1) {
      if (p.discoveredAffixes[i] !== n.discoveredAffixes[i]) {
        return true;
      }
    }
  }
  return false;
}

export function hasNewRelics(meta: MetaProgress | null, state: RunState): boolean {
  if (state.relics.length === 0) {
    return false;
  }
  const held = new Set(meta?.unlockedRelicIds ?? []);
  return state.relics.some((relic) => !held.has(relic.id));
}

function mergeCodexMonotonic(prev: CodexSnapshot | undefined, incoming: CodexSnapshot): CodexSnapshot {
  if (prev === undefined) {
    const cloned: Record<string, CodexEntry> = {};
    for (const key of Object.keys(incoming.entries)) {
      if (isUnsafeKey(key)) {
        continue;
      }
      const entry = incoming.entries[key];
      if (entry !== undefined) {
        cloned[key] = {
          speciesId: entry.speciesId,
          seenCount: entry.seenCount,
          pactedCount: entry.pactedCount,
          discoveredAffixes: [...entry.discoveredAffixes],
        };
      }
    }
    return {
      entries: cloned,
      pactedSpeciesCount: incoming.pactedSpeciesCount,
      totalSpeciesCount: incoming.totalSpeciesCount,
      globalBonusBp: incoming.globalBonusBp,
    };
  }

  const mergedEntries: Record<string, CodexEntry> = {};
  for (const key of Object.keys(prev.entries)) {
    if (isUnsafeKey(key)) {
      continue;
    }
    const entry = prev.entries[key];
    if (entry !== undefined) {
      mergedEntries[key] = {
        speciesId: entry.speciesId,
        seenCount: entry.seenCount,
        pactedCount: entry.pactedCount,
        discoveredAffixes: [...entry.discoveredAffixes],
      };
    }
  }

  for (const key of Object.keys(incoming.entries)) {
    if (isUnsafeKey(key)) {
      continue;
    }
    const entry = incoming.entries[key];
    if (entry === undefined) {
      continue;
    }
    const existing = Object.prototype.hasOwnProperty.call(mergedEntries, key)
      ? mergedEntries[key]
      : undefined;
    if (existing === undefined) {
      mergedEntries[key] = {
        speciesId: entry.speciesId,
        seenCount: entry.seenCount,
        pactedCount: entry.pactedCount,
        discoveredAffixes: [...entry.discoveredAffixes],
      };
    } else {
      const mergedAffixes = [...existing.discoveredAffixes];
      for (const afx of entry.discoveredAffixes) {
        if (!mergedAffixes.includes(afx)) {
          mergedAffixes.push(afx);
        }
      }
      mergedEntries[key] = {
        speciesId: existing.speciesId,
        seenCount: Math.max(existing.seenCount, entry.seenCount),
        pactedCount: Math.max(existing.pactedCount, entry.pactedCount),
        discoveredAffixes: mergedAffixes,
      };
    }
  }

  let pactedSpeciesCount = 0;
  for (const key of Object.keys(mergedEntries)) {
    const entry = mergedEntries[key];
    if (entry !== undefined && entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }
  const totalSpeciesCount = Math.max(prev.totalSpeciesCount, incoming.totalSpeciesCount);
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;

  return {
    entries: mergedEntries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

export function mergeMetaFromRun(
  prev: MetaProgress | null,
  state: RunState,
  options?: {
    readonly incrementCompleted?: boolean;
    readonly incrementAttempted?: boolean;
  },
): MetaProgress {
  const unlockedRelicIds: string[] = [...(prev?.unlockedRelicIds ?? [])];
  for (const relic of state.relics) {
    if (relic.id.length > 0 && !unlockedRelicIds.includes(relic.id)) {
      unlockedRelicIds.push(relic.id);
    }
  }

  return {
    codex: mergeCodexMonotonic(prev?.codex, state.codex),
    unlockedRelicIds,
    bestFloor: Math.max(prev?.bestFloor ?? 0, state.stats.maxFloorReached, state.floor),
    runsCompleted: (prev?.runsCompleted ?? 0) + (options?.incrementCompleted ? 1 : 0),
    runsAttempted: (prev?.runsAttempted ?? 0) + (options?.incrementAttempted ? 1 : 0),
  };
}

export function parseBootQuery(search: string): BootQueryOptions {
  const withoutHash = search.split('#', 1)[0] ?? '';
  const queryIndex = withoutHash.indexOf('?');
  const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : withoutHash;
  const params = new URLSearchParams(rawQuery);

  let explicitSeed: number | null = null;
  const rawSeed = params.get('seed')?.trim();
  if (rawSeed !== undefined && /^-?\d+$/.test(rawSeed)) {
    const parsed = Number(rawSeed);
    if (Number.isSafeInteger(parsed)) {
      explicitSeed = parsed;
    }
  }

  let explicitFloors: number | null = null;
  const rawFloors = params.get('floors')?.trim();
  if (rawFloors !== undefined && /^\d+$/.test(rawFloors)) {
    const parsed = Number(rawFloors);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 12) {
      explicitFloors = parsed;
    }
  }

  const rawResume = params.get('resume')?.trim().toLowerCase();
  const forceResume = rawResume === '1' || rawResume === 'true';
  const rawFresh = params.get('fresh')?.trim().toLowerCase();
  const freshMeta = rawFresh === '1' || rawFresh === 'true';

  return {
    explicitSeed,
    explicitFloors,
    forceResume,
    freshMeta,
  };
}

export function resolveBootPlan(
  query: BootQueryOptions,
  metaResult: LoadResult<MetaSavePayload>,
  runResult: LoadResult<RunSavePayload>,
  defaults: { readonly defaultSeed: number; readonly defaultFloors: number },
): BootPlan {
  const metaData = !query.freshMeta && metaResult.status === 'ok' ? metaResult.data : null;
  const isSeedIsolated = query.explicitSeed !== null && !query.forceResume;
  const isFreshIsolated = query.freshMeta && !query.forceResume;
  const persistRun = !isSeedIsolated && !isFreshIsolated;
  const persistMeta =
    !isSeedIsolated && !query.freshMeta && metaResult.status !== 'version_mismatch';

  // Explicit `?resume=1` resumes any valid saved run verbatim.
  if (query.forceResume && runResult.status === 'ok') {
    return {
      mode: 'resume',
      resumedState: runResult.data.state,
      seed: runResult.data.state.seed,
      maxFloors: runResult.data.state.maxFloors,
      initialCodex: undefined,
      initialUnlockedRelicIds: undefined,
      metaLoaded: metaData !== null,
      persistRun,
      persistMeta,
      notice: 'resumed',
    };
  }

  // Explicit `?seed=` or `?fresh=1` (without `?resume=1`) launches an isolated fresh run without modifying saved slots.
  if (isSeedIsolated || isFreshIsolated) {
    return {
      mode: 'fresh',
      resumedState: null,
      seed: query.explicitSeed ?? defaults.defaultSeed,
      maxFloors: query.explicitFloors ?? defaults.defaultFloors,
      initialCodex: undefined,
      initialUnlockedRelicIds: undefined,
      metaLoaded: false,
      persistRun: false,
      persistMeta: false,
      notice: 'none',
    };
  }

  // Default URL (or matching `?floors=`): resume saved active run verbatim if present and valid.
  if (
    runResult.status === 'ok' &&
    (query.explicitFloors === null || runResult.data.state.maxFloors === query.explicitFloors)
  ) {
    return {
      mode: 'resume',
      resumedState: runResult.data.state,
      seed: runResult.data.state.seed,
      maxFloors: runResult.data.state.maxFloors,
      initialCodex: undefined,
      initialUnlockedRelicIds: undefined,
      metaLoaded: metaData !== null,
      persistRun,
      persistMeta,
      notice: 'resumed',
    };
  }

  const runDegraded =
    runResult.status === 'corrupted' || runResult.status === 'version_mismatch';
  const notice: BootSaveNotice = runDegraded
    ? 'run_degraded'
    : metaData !== null
      ? 'meta_loaded'
      : 'none';

  return {
    mode: 'fresh',
    resumedState: null,
    seed: query.explicitSeed ?? defaults.defaultSeed,
    maxFloors: query.explicitFloors ?? defaults.defaultFloors,
    initialCodex: metaData?.codex,
    initialUnlockedRelicIds: metaData?.unlockedRelicIds,
    metaLoaded: metaData !== null,
    persistRun,
    persistMeta,
    notice,
  };
}
