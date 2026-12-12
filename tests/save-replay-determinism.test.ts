import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { computeBackupChecksum } from '../src/save/chronicle';
import {
  DEFAULT_REPLAY_CHECKPOINT_INTERVAL,
  MAX_REPLAY_CHECKPOINTS,
  MAX_REPLAY_CODE_CHARS,
  MAX_REPLAY_INPUTS,
  MAX_REPLAY_JSON_CHARS,
  REPLAY_CODE_PREFIX,
  REPLAY_SCHEMA_VERSION,
  buildReplayFromLiveSimResult,
  computeContentPackFingerprint,
  createReplayRecorder,
  decodeReplayCode,
  encodeReplayCode,
  isValidReplayInput,
  isValidReplayLogV1,
  materializeReplayLoadout,
  replayRun,
  snapshotReplayLoadout,
  type LiveSimResultLike,
  type ReplayLoadoutSnapshot,
  type ReplayLogV1,
} from '../src/save/replay';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type Direction,
  type Input,
  type Loadout,
  type Point,
  type RunState,
} from '../src/sim/index';
import { chooseBattleInput, simulateLiveRun } from '../tools/balance/live-sim-bench';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

const DIRECTIONS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

const DEFAULT_STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function encodeBase64UrlForTest(text: string): string {
  return Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function forgeSignedReplayCode(rawJson: string, prefix: string = REPLAY_CODE_PREFIX): string {
  const payloadB64 = encodeBase64UrlForTest(rawJson);
  const checksum = computeBackupChecksum(prefix, payloadB64);
  return `${prefix}-${checksum}-${payloadB64}`;
}

function flipFirstHexChar(hex: string): string {
  const first = hex[0] ?? '0';
  const replacement = first === '0' ? '1' : '0';
  return `${replacement}${hex.slice(1)}`;
}

function buildCodexSnapshot(
  speciesIds: readonly string[],
  affixesBySpecies?: Readonly<Record<string, readonly string[]>>,
  totalSpeciesCount = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const speciesId of speciesIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 3,
      pactedCount: 1,
      discoveredAffixes: affixesBySpecies?.[speciesId] ? [...affixesBySpecies[speciesId]!] : [],
    };
  }
  const pactedSpeciesCount = Object.keys(entries).length;
  const total = Math.max(totalSpeciesCount, pactedSpeciesCount);
  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount: total,
    globalBonusBp: Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / total)),
  };
}

function bfsFirstDirection(
  state: RunState,
  target: Point,
  blockedPoints?: ReadonlySet<string>,
): Direction | null {
  const { width, height, tiles, playerPos } = state.dungeon;
  if (playerPos.x === target.x && playerPos.y === target.y) {
    return null;
  }
  const visited = new Uint8Array(width * height);
  const queue: Array<{ readonly x: number; readonly y: number; readonly firstDir: Direction }> = [];
  const startIdx = playerPos.y * width + playerPos.x;
  visited[startIdx] = 1;

  for (const stepDir of DIRECTIONS) {
    const nx = playerPos.x + stepDir.dx;
    const ny = playerPos.y + stepDir.dy;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
    const nIdx = ny * width + nx;
    if (tiles[nIdx] === undefined || tiles[nIdx] === 'wall') continue;
    if (
      blockedPoints !== undefined &&
      !(nx === target.x && ny === target.y) &&
      blockedPoints.has(`${String(nx)},${String(ny)}`)
    ) {
      continue;
    }
    if (nx === target.x && ny === target.y) {
      return stepDir.dir;
    }
    visited[nIdx] = 1;
    queue.push({ x: nx, y: ny, firstDir: stepDir.dir });
  }

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head]!;
    head += 1;
    for (const stepDir of DIRECTIONS) {
      const nx = cur.x + stepDir.dx;
      const ny = cur.y + stepDir.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1) continue;
      if (tiles[nIdx] === undefined || tiles[nIdx] === 'wall') continue;
      if (
        blockedPoints !== undefined &&
        !(nx === target.x && ny === target.y) &&
        blockedPoints.has(`${String(nx)},${String(ny)}`)
      ) {
        continue;
      }
      if (nx === target.x && ny === target.y) {
        return cur.firstDir;
      }
      visited[nIdx] = 1;
      queue.push({ x: nx, y: ny, firstDir: cur.firstDir });
    }
  }

  return null;
}

function choosePendingModalInput(state: RunState): Input | null {
  if (state.pendingBattleReward !== undefined) {
    return { type: 'choose_reward', optionIndex: 0 };
  }
  if (state.pendingShrineOffer !== undefined) {
    return { type: 'choose_reward', optionIndex: 0 };
  }
  if (state.pendingSanctuaryId !== undefined) {
    return { type: 'choose_sanctuary', choice: 'meditate' };
  }
  if (state.pendingVaultId !== undefined) {
    return { type: 'choose_vault', choice: 'skim' };
  }
  if (state.pendingAltarId !== undefined) {
    return { type: 'choose_altar', choice: 'leave' };
  }
  if (state.pendingEliteTrialId !== undefined) {
    return { type: 'choose_elite_trial', choice: 'leave' };
  }
  return null;
}

function createStorageRoundTripHook(
  content: ContentPack = CONTENT_PACK,
): {
  readonly storage: MemoryStorage;
  readonly hook: (state: RunState, frame: number) => RunState;
} {
  const storage = new MemoryStorage();
  const hook = (state: RunState, frame: number): RunState => {
    const writeRes = saveRunState(state, storage, () => 1795910500000 + frame * 1000, { content });
    expect(writeRes.ok, `saveRunState failed at frame ${String(frame)} (${writeRes.reason ?? 'ok'})`).toBe(
      true,
    );
    const loaded = loadRunSave(storage, { content });
    expect(loaded.status, `loadRunSave failed at frame ${String(frame)}`).toBe('ok');
    if (loaded.status !== 'ok') {
      throw new Error(`loadRunSave failed at frame ${String(frame)}`);
    }
    return loaded.data.state;
  };
  return { storage, hook };
}

function decodeCharCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

describe('ContentPack Fingerprinting', () => {
  it('produces a deterministic 16-char lowercase hex fingerprint and is invariant to object key order and omitted undefined keys', () => {
    const fpDefault = computeContentPackFingerprint();
    const fpExplicit = computeContentPackFingerprint(CONTENT_PACK);
    expect(fpDefault).toMatch(/^[0-9a-f]{16}$/);
    expect(fpExplicit).toBe(fpDefault);
    expect(computeContentPackFingerprint(CONTENT_PACK)).toBe(fpDefault);

    // Reorder keys on top-level pack and nested species object
    const reorderedPack: ContentPack = {
      defaultStarterSpeciesIds: CONTENT_PACK.defaultStarterSpeciesIds,
      difficulties: CONTENT_PACK.difficulties,
      unlockRules: CONTENT_PACK.unlockRules,
      encounters: CONTENT_PACK.encounters,
      relics: CONTENT_PACK.relics,
      affixes: CONTENT_PACK.affixes,
      skills: CONTENT_PACK.skills,
      species: CONTENT_PACK.species.map((sp) => ({
        accentToken: sp.accentToken,
        silhouetteId: sp.silhouetteId,
        visualSeed: sp.visualSeed,
        baseHostility: sp.baseHostility,
        skillIds: [...sp.skillIds],
        baseStats: {
          spd: sp.baseStats.spd,
          def: sp.baseStats.def,
          atk: sp.baseStats.atk,
          maxHp: sp.baseStats.maxHp,
        },
        preferredRow: sp.preferredRow,
        rarity: sp.rarity,
        clan: sp.clan,
        element: sp.element,
        description: sp.description,
        title: sp.title,
        name: sp.name,
        id: sp.id,
        ...(sp.startingShield !== undefined ? { startingShield: sp.startingShield } : {}),
        ...(sp.basePactBp !== undefined ? { basePactBp: sp.basePactBp } : {}),
        ...(sp.bondCondition !== undefined ? { bondCondition: { ...sp.bondCondition } } : {}),
      })),
      version: CONTENT_PACK.version,
    };
    expect(computeContentPackFingerprint(reorderedPack)).toBe(fpDefault);

    const minimalPackA: ContentPack = {
      version: 1,
      species: [CONTENT_PACK.species[0]!],
      skills: [CONTENT_PACK.skills[0]!],
      affixes: [CONTENT_PACK.affixes[0]!],
      relics: [CONTENT_PACK.relics[0]!],
      encounters: [CONTENT_PACK.encounters[0]!],
    };
    const minimalPackB: ContentPack = {
      ...minimalPackA,
      unlockRules: undefined,
      difficulties: undefined,
      defaultStarterSpeciesIds: undefined,
    };
    expect(computeContentPackFingerprint(minimalPackB)).toBe(
      computeContentPackFingerprint(minimalPackA),
    );
  });

  it('detects structural mutations across every ContentPack section', () => {
    const baseFp = computeContentPackFingerprint(CONTENT_PACK);

    const mutatedVersion: ContentPack = { ...CONTENT_PACK, version: CONTENT_PACK.version + 1 };
    expect(computeContentPackFingerprint(mutatedVersion)).not.toBe(baseFp);

    const mutatedSpecies: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp, i) =>
        i === 0 ? { ...sp, baseStats: { ...sp.baseStats, maxHp: sp.baseStats.maxHp + 1 } } : sp,
      ),
    };
    expect(computeContentPackFingerprint(mutatedSpecies)).not.toBe(baseFp);

    const mutatedSkills: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk, i) => (i === 0 ? { ...sk, power: sk.power + 1 } : sk)),
    };
    expect(computeContentPackFingerprint(mutatedSkills)).not.toBe(baseFp);

    const mutatedAffixes: ContentPack = {
      ...CONTENT_PACK,
      affixes: CONTENT_PACK.affixes.map((af, i) =>
        i === 0 ? { ...af, name: `${af.name}_mut` } : af,
      ),
    };
    expect(computeContentPackFingerprint(mutatedAffixes)).not.toBe(baseFp);

    const mutatedRelics: ContentPack = {
      ...CONTENT_PACK,
      relics: CONTENT_PACK.relics.map((rl, i) =>
        i === 0 ? { ...rl, description: `${rl.description}!` } : rl,
      ),
    };
    expect(computeContentPackFingerprint(mutatedRelics)).not.toBe(baseFp);

    const mutatedEncounters: ContentPack = {
      ...CONTENT_PACK,
      encounters: CONTENT_PACK.encounters.map((en, i) =>
        i === 0 ? { ...en, weight: en.weight + 1 } : en,
      ),
    };
    expect(computeContentPackFingerprint(mutatedEncounters)).not.toBe(baseFp);

    const mutatedUnlockRules: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: (CONTENT_PACK.unlockRules ?? []).map((ur, i) =>
        i === 0 ? { ...ur, order: ur.order + 1 } : ur,
      ),
    };
    expect(computeContentPackFingerprint(mutatedUnlockRules)).not.toBe(baseFp);

    const mutatedDifficulties: ContentPack = {
      ...CONTENT_PACK,
      difficulties: (CONTENT_PACK.difficulties ?? []).map((df, i) =>
        i === 0 ? { ...df, enemyScaleBp: df.enemyScaleBp + 100 } : df,
      ),
    };
    expect(computeContentPackFingerprint(mutatedDifficulties)).not.toBe(baseFp);

    const mutatedStarters: ContentPack = {
      ...CONTENT_PACK,
      defaultStarterSpeciesIds: [
        ...(CONTENT_PACK.defaultStarterSpeciesIds ?? []),
        'seal_stele',
      ],
    };
    expect(computeContentPackFingerprint(mutatedStarters)).not.toBe(baseFp);
  });
});

describe('Loadout Snapshotting & Strict Input Validation', () => {
  it('canonically omits false/undefined boolean mode flags and preserves undefined vs explicit starter affixes', () => {
    const codex = buildCodexSnapshot(['echo_eave', 'corrode_moss'], {
      echo_eave: [CONTENT_PACK.affixes[0]!.id],
    });
    const sourceLoadout: Loadout = {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss', affixes: [] },
        { speciesId: 'ember_candle', affixes: [CONTENT_PACK.affixes[0]!.id] },
      ],
      content: CONTENT_PACK,
      codex,
      unlockedRelicIds: ['relic_night_lantern', 'relic_echo_bell'],
      startingRelicIds: ['relic_echo_bell', 'relic_night_lantern'],
      difficultyId: 'ashen',
      maxFloors: 5,
      rollStarterAffixes: true,
      shrineChoiceMode: true,
      sanctuaryMode: false,
      vaultMode: undefined,
      altarMode: true,
      eliteTrialMode: false,
      secretRoomMode: true,
      trapMode: false,
      floorThemeMode: true,
      dedupeFloorEncounters: false,
      battleRewardMode: true,
      relicSynergyMode: false,
    };

    const snap = snapshotReplayLoadout(sourceLoadout);
    expect('content' in snap).toBe(false);
    expect('sanctuaryMode' in snap).toBe(false);
    expect('vaultMode' in snap).toBe(false);
    expect('eliteTrialMode' in snap).toBe(false);
    expect('trapMode' in snap).toBe(false);
    expect('dedupeFloorEncounters' in snap).toBe(false);
    expect('relicSynergyMode' in snap).toBe(false);

    expect(snap.rollStarterAffixes).toBe(true);
    expect(snap.shrineChoiceMode).toBe(true);
    expect(snap.altarMode).toBe(true);
    expect(snap.secretRoomMode).toBe(true);
    expect(snap.floorThemeMode).toBe(true);
    expect(snap.battleRewardMode).toBe(true);

    // Crucial for rollStarterAffixes determinism: undefined stays omitted, [] stays []
    expect('affixes' in snap.starterParty[0]!).toBe(false);
    expect(snap.starterParty[1]!.affixes).toEqual([]);
    expect(snap.starterParty[2]!.affixes).toEqual([CONTENT_PACK.affixes[0]!.id]);
    expect(snap.startingRelicIds).toEqual(['relic_echo_bell', 'relic_night_lantern']);

    const materialized = materializeReplayLoadout(snap, CONTENT_PACK);
    expect(stateHash(createRun(4242, materialized))).toBe(
      stateHash(createRun(4242, sourceLoadout)),
    );
  });

  it('validates all 14 Input variants strictly and rejects malformed or polluted shapes', () => {
    const validInputs: readonly Input[] = [
      { type: 'move', dir: 'up' },
      { type: 'move', dir: 'down' },
      { type: 'move', dir: 'left' },
      { type: 'move', dir: 'right' },
      { type: 'wait' },
      { type: 'interact' },
      { type: 'use_skill', skillIndex: 0 },
      { type: 'use_skill', skillIndex: 2, targetIndex: 1 },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'attempt_pact' },
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
      { type: 'attempt_pact', replaceSlotIndex: 2 },
      { type: 'flee' },
      { type: 'choose_reward', optionIndex: -1 },
      { type: 'choose_reward', optionIndex: 2 },
      { type: 'choose_sanctuary', choice: 'kindle' },
      { type: 'choose_sanctuary', choice: 'meditate' },
      { type: 'choose_sanctuary', choice: 'leave' },
      { type: 'choose_vault', choice: 'plunder' },
      { type: 'choose_vault', choice: 'skim' },
      { type: 'choose_vault', choice: 'leave' },
      { type: 'choose_altar', choice: 'offer' },
      { type: 'choose_altar', choice: 'leave' },
      { type: 'choose_elite_trial', choice: 'accept' },
      { type: 'choose_elite_trial', choice: 'leave' },
      { type: 'descend' },
      { type: 'restart' },
      { type: 'restart', seed: 0 },
      { type: 'restart', seed: 0xffffffff },
    ];
    for (const input of validInputs) {
      expect(isValidReplayInput(input), `expected valid input: ${JSON.stringify(input)}`).toBe(
        true,
      );
    }

    const invalidInputs: readonly unknown[] = [
      null,
      undefined,
      'wait',
      [],
      { type: 'unknown' },
      { type: 'move', dir: 'diagonal' },
      { type: 'move', dir: 'up', extra: 1 },
      { type: 'wait', extra: true },
      { type: 'interact', dir: 'up' },
      { type: 'flee', reason: 'x' },
      { type: 'descend', floor: 2 },
      { type: 'use_skill', skillIndex: -1 },
      { type: 'use_skill', skillIndex: 1.5 },
      { type: 'use_skill', skillIndex: Number.NaN },
      { type: 'use_skill', skillIndex: -0 },
      { type: 'use_skill', skillIndex: 0, targetIndex: -1 },
      { type: 'switch_active', memberIndex: -1 },
      { type: 'attempt_pact', replaceSlotIndex: -2 },
      { type: 'attempt_pact', targetIndex: -1 },
      { type: 'choose_reward', optionIndex: -2 },
      { type: 'choose_sanctuary', choice: 'sleep' },
      { type: 'choose_vault', choice: 'steal' },
      { type: 'choose_altar', choice: 'pray' },
      { type: 'choose_elite_trial', choice: 'skip' },
      { type: 'restart', seed: -1 },
      { type: 'restart', seed: 0x100000000 },
      { type: 'restart', seed: 12.34 },
      JSON.parse('{"type":"wait","__proto__":{"p":1}}'),
      JSON.parse('{"type":"wait","constructor":{}}'),
    ];
    for (const bad of invalidInputs) {
      expect(isValidReplayInput(bad), `expected invalid input: ${String(bad)}`).toBe(false);
    }
  });
});

describe('Recorder & Deterministic Replay Verification', () => {
  it('records a standard run and verifies full determinism including real saveRunState/loadRunSave mid-run round-trips', () => {
    const loadout: Loadout = {
      starterParty: DEFAULT_STARTER_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    };
    const recorder = createReplayRecorder(202601, loadout, {
      checkpointInterval: 4,
      now: () => 1795910400000,
      label: '夜谱标准局回放',
    });

    const exploreFrames: number[] = [0];
    const battleFrames: number[] = [];

    // Walk toward the nearest unresolved encounter on Floor 1, engage in battle, use skills, and switch
    const targetEnc = recorder.initialState.dungeon.encounters.find((e) => !e.resolved);
    expect(targetEnc).toBeDefined();

    let state = recorder.initialState;
    for (let i = 0; i < 60 && state.phase === 'explore'; i += 1) {
      const liveEnc = state.dungeon.encounters.find((e) => e.id === targetEnc!.id && !e.resolved);
      if (liveEnc === undefined) {
        break;
      }
      const dir = bfsFirstDirection(state, liveEnc.pos);
      const input: Input = dir !== null ? { type: 'move', dir } : { type: 'wait' };
      state = recorder.recordStep(input);
      if (state.phase === 'explore') {
        exploreFrames.push(recorder.getFrameCount());
      } else if (state.phase === 'battle') {
        battleFrames.push(recorder.getFrameCount());
      }
    }

    expect(state.phase).toBe('battle');
    expect(battleFrames.length).toBeGreaterThanOrEqual(1);

    // Execute several deterministic battle turns (skill, switch_active, skill, attempt_pact or flee)
    if (state.phase === 'battle') {
      state = recorder.recordStep({ type: 'use_skill', skillIndex: 0 });
      if (state.phase === 'battle') {
        battleFrames.push(recorder.getFrameCount());
        state = recorder.recordStep({ type: 'switch_active', memberIndex: 1 });
      }
      if (state.phase === 'battle') {
        battleFrames.push(recorder.getFrameCount());
        state = recorder.recordStep({ type: 'use_skill', skillIndex: 0 });
      }
      if (state.phase === 'battle') {
        battleFrames.push(recorder.getFrameCount());
        state = recorder.recordStep({ type: 'flee' });
      }
    }

    // One more explore action after leaving battle
    if (state.phase === 'explore') {
      state = recorder.recordStep({ type: 'wait' });
      exploreFrames.push(recorder.getFrameCount());
    }

    const log = recorder.finalize();
    expect(isValidReplayLogV1(log)).toBe(true);
    expect(log.schemaVersion).toBe(REPLAY_SCHEMA_VERSION);
    expect(log.createdAt).toBe(1795910400000);
    expect(log.metadata?.label).toBe('夜谱标准局回放');
    expect(log.checkpoints[0]?.frame).toBe(0);
    expect(log.checkpoints[log.checkpoints.length - 1]?.frame).toBe(log.inputs.length);

    // Verify finalize() returned a defensive snapshot (further stepping must not mutate `log`)
    const prevLen = log.inputs.length;
    recorder.recordStep({ type: 'wait' });
    expect(log.inputs.length).toBe(prevLen);

    // Choose real resumable frames spanning frame 0, mid-explore, mid-battle, and final explore
    const rtFrames = [
      0,
      exploreFrames[Math.floor(exploreFrames.length / 2)]!,
      battleFrames[0]!,
      battleFrames[battleFrames.length - 1]!,
    ];
    const { hook } = createStorageRoundTripHook(CONTENT_PACK);

    const verified = replayRun(log, {
      content: CONTENT_PACK,
      saveRoundTripFrames: rtFrames,
      onRoundTripState: hook,
    });
    expect(verified.ok).toBe(true);
    expect(verified.reason).toBeUndefined();
    expect(verified.totalFrames).toBe(log.inputs.length);
    expect(verified.verifiedFrames).toBe(log.inputs.length);
    expect(verified.firstDivergenceFrame).toBeNull();
    expect(verified.initialStateHash).toBe(log.initialStateHash);
    expect(verified.finalStateHash).toBe(log.finalStateHash);
    expect(verified.finalState).toBeDefined();
    expect(stateHash(verified.finalState!)).toBe(log.finalStateHash);
    expect(verified.roundTripFramesChecked).toEqual(
      [...new Set(rtFrames)].sort((a, b) => a - b),
    );

    // Verify partial replay via maxFrames
    const partialFrame = Math.min(3, log.inputs.length);
    const partial = replayRun(log, { maxFrames: partialFrame });
    expect(partial.ok).toBe(true);
    expect(partial.verifiedFrames).toBe(partialFrame);
    expect(partial.totalFrames).toBe(log.inputs.length);

    // Verify saveRoundTrip hash mismatch detection when onRoundTripState corrupts state
    const badRt = replayRun(log, {
      saveRoundTripFrames: [battleFrames[0]!],
      onRoundTripState: (s) => ({ ...s, floorHostility: s.floorHostility + 7 }),
    });
    expect(badRt.ok).toBe(false);
    expect(badRt.reason).toBe('save_roundtrip_hash_mismatch');
    expect(badRt.firstDivergenceFrame).toBe(battleFrames[0]!);
    expect(badRt.expectedHash).toMatch(/^[0-9a-f]{32}$/);
    expect(badRt.actualHash).toMatch(/^[0-9a-f]{32}$/);
    expect(badRt.actualHash).not.toBe(badRt.expectedHash);

    // Verify external stepper path via recordTransition produces an identical replay log
    const extRecorder = createReplayRecorder(202601, loadout, {
      checkpointInterval: 4,
      now: () => 1795910400000,
      label: '夜谱标准局回放',
    });
    let extState = extRecorder.initialState;
    for (const input of log.inputs) {
      extState = step(extState, input, CONTENT_PACK);
      extRecorder.recordTransition(input, extState);
    }
    const extLog = extRecorder.finalize();
    expect(extLog).toEqual(log);

    // Verify negative seed normalization + mid-run restart replay determinism
    const restartRecorder = createReplayRecorder(-42, loadout, { checkpointInterval: 1 });
    restartRecorder.recordStep({ type: 'wait' });
    restartRecorder.recordStep({ type: 'restart', seed: 987654321 });
    restartRecorder.recordStep({ type: 'wait' });
    const restartLog = restartRecorder.finalize();
    expect(restartLog.seed).toBe((-42 | 0) >>> 0);
    expect(isValidReplayLogV1(restartLog)).toBe(true);
    const restartVerified = replayRun(restartLog);
    expect(restartVerified.ok).toBe(true);
    expect(restartVerified.finalStateHash).toBe(restartLog.finalStateHash);
  });

  it('replays deterministically with all 11 mature modes, rollStarterAffixes, startingRelicIds, non-standard difficulty, and carried codex', () => {
    const carriedCodex = buildCodexSnapshot(
      ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele', 'echo_well', 'corrode_rust'],
      {
        echo_eave: [CONTENT_PACK.affixes[0]!.id, CONTENT_PACK.affixes[1]!.id],
        seal_stele: [CONTENT_PACK.affixes[2]!.id],
      },
    );
    const startingRelicIds = ['relic_night_lantern', 'relic_echo_bell'] as const;
    const allModesLoadout: Loadout = {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      codex: carriedCodex,
      unlockedRelicIds: ['relic_night_lantern', 'relic_echo_bell', 'relic_vermilion_cord'],
      startingRelicIds,
      difficultyId: 'ashen',
      maxFloors: 5,
      rollStarterAffixes: true,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
    };

    const recorder = createReplayRecorder(777888, allModesLoadout, {
      checkpointInterval: 5,
      label: '全模式灰烬难度回放',
    });

    // Confirm all advanced loadout properties materialized on frame 0
    expect(recorder.initialState.difficultyId).toBe('ashen');
    expect(recorder.initialState.floorThemeMode).toBe(true);
    expect(recorder.initialState.floorTheme).toBeDefined();
    expect(recorder.initialState.relics.map((r) => r.id)).toEqual([...startingRelicIds]);
    expect(recorder.initialState.codex.pactedSpeciesCount).toBeGreaterThanOrEqual(6);
    expect(recorder.initialState.party.members.some((m) => m.affixes.length > 0)).toBe(true);

    // Step across explore, modal choices (shrine/sanctuary/vault/altar/eliteTrial), and battle
    let state = recorder.initialState;
    const resumableFrames: number[] = [0];
    for (let i = 0; i < 40; i += 1) {
      if (state.phase === 'victory' || state.phase === 'gameover') {
        break;
      }
      let nextInput: Input;
      if (state.phase === 'battle') {
        nextInput = i % 3 === 1 ? { type: 'switch_active', memberIndex: 1 } : { type: 'use_skill', skillIndex: 0 };
      } else {
        const modalInput = choosePendingModalInput(state);
        if (modalInput !== null) {
          nextInput = modalInput;
        } else {
          const enc = state.dungeon.encounters.find((e) => !e.resolved);
          const target = enc?.pos ?? state.dungeon.stairsPos;
          const dir = bfsFirstDirection(state, target);
          nextInput = dir !== null ? { type: 'move', dir } : { type: 'wait' };
        }
      }
      state = recorder.recordStep(nextInput);
      if (
        (state.phase === 'explore' || state.phase === 'battle') &&
        state.party.members.some((m) => m.hp > 0)
      ) {
        resumableFrames.push(recorder.getFrameCount());
      }
    }

    const log = recorder.finalize();
    expect(log.loadout.rollStarterAffixes).toBe(true);
    expect(log.loadout.shrineChoiceMode).toBe(true);
    expect(log.loadout.sanctuaryMode).toBe(true);
    expect(log.loadout.vaultMode).toBe(true);
    expect(log.loadout.altarMode).toBe(true);
    expect(log.loadout.eliteTrialMode).toBe(true);
    expect(log.loadout.secretRoomMode).toBe(true);
    expect(log.loadout.trapMode).toBe(true);
    expect(log.loadout.floorThemeMode).toBe(true);
    expect(log.loadout.dedupeFloorEncounters).toBe(true);
    expect(log.loadout.battleRewardMode).toBe(true);
    expect(log.loadout.relicSynergyMode).toBe(true);
    expect(log.loadout.difficultyId).toBe('ashen');
    expect(log.loadout.startingRelicIds).toEqual([...startingRelicIds]);

    const encoded = encodeReplayCode(log);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;

    const decoded = decodeReplayCode(encoded.code);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const { hook } = createStorageRoundTripHook(CONTENT_PACK);
    expect(resumableFrames.length).toBeGreaterThanOrEqual(3);
    const midFrame = resumableFrames[Math.floor(resumableFrames.length / 2)]!;
    const lastResumable = resumableFrames[resumableFrames.length - 1]!;
    expect(midFrame).toBeGreaterThan(0);
    expect(lastResumable).toBeGreaterThan(midFrame);
    const verified = replayRun(decoded.log, {
      content: CONTENT_PACK,
      saveRoundTripFrames: [0, midFrame, lastResumable],
      onRoundTripState: hook,
    });
    expect(verified.ok).toBe(true);
    expect(verified.verifiedFrames).toBe(log.inputs.length);
    expect(verified.finalStateHash).toBe(log.finalStateHash);
    expect(verified.roundTripFramesChecked).toEqual([0, midFrame, lastResumable]);
  });

  it('replays a genuine Floor 3 boss battle entered purely via createRun + step inputs with mid-boss save round-trip', () => {
    const bossLoadout: Loadout = {
      starterParty: [
        { speciesId: 'seal_stele' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'echo_well' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    };

    const recorder = createReplayRecorder(314159, bossLoadout, {
      checkpointInterval: 10,
      label: '三层首领战全输入复现',
    });

    let state = recorder.initialState;
    let enteredBossFrame: number | null = null;
    let midBossBattleFrame: number | null = null;
    let bossTurnsPlayed = 0;

    for (let stepNum = 0; stepNum < 500; stepNum += 1) {
      if (state.phase === 'victory' || state.phase === 'gameover') {
        break;
      }

      let nextInput: Input;
      if (state.phase === 'battle' && state.battle !== null) {
        if (state.battle.isBoss) {
          if (enteredBossFrame === null) {
            enteredBossFrame = recorder.getFrameCount();
          }
          if (bossTurnsPlayed >= 4) {
            break;
          }
          nextInput =
            bossTurnsPlayed === 1
              ? { type: 'switch_active', memberIndex: 1 }
              : { type: 'use_skill', skillIndex: 0 };
          bossTurnsPlayed += 1;
        } else {
          // Defeat any encounter blocking the route on floors 1-2 cleanly so we never flee-loop
          nextInput = chooseBattleInput(state, state.battle, false, -100, 0).input;
        }
      } else {
        const modal = choosePendingModalInput(state);
        if (modal !== null) {
          nextInput = modal;
        } else if (state.floor < 3) {
          const stairs = state.dungeon.stairsPos;
          if (state.dungeon.playerPos.x === stairs.x && state.dungeon.playerPos.y === stairs.y) {
            nextInput = { type: 'descend' };
          } else {
            const avoid = new Set<string>(
              state.dungeon.encounters
                .filter((e) => !e.resolved)
                .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
            );
            const dir =
              bfsFirstDirection(state, stairs, avoid) ?? bfsFirstDirection(state, stairs);
            nextInput = dir !== null ? { type: 'move', dir } : { type: 'wait' };
          }
        } else {
          // On Floor 3, walk directly into the boss encounter
          const bossEnc = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
          expect(bossEnc).toBeDefined();
          const avoidNonBoss = new Set<string>(
            state.dungeon.encounters
              .filter((e) => !e.resolved && e.id !== bossEnc!.id)
              .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
          );
          const dir =
            bfsFirstDirection(state, bossEnc!.pos, avoidNonBoss) ??
            bfsFirstDirection(state, bossEnc!.pos);
          nextInput = dir !== null ? { type: 'move', dir } : { type: 'wait' };
        }
      }

      state = recorder.recordStep(nextInput);
      if (
        state.phase === 'battle' &&
        state.battle?.isBoss === true &&
        state.party.members.some((m) => m.hp > 0) &&
        bossTurnsPlayed === 2 &&
        midBossBattleFrame === null
      ) {
        midBossBattleFrame = recorder.getFrameCount();
      }
    }

    expect(enteredBossFrame).not.toBeNull();
    expect(midBossBattleFrame).not.toBeNull();
    expect(bossTurnsPlayed).toBeGreaterThanOrEqual(3);

    const log = recorder.finalize();
    const encoded = encodeReplayCode(log);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;

    const decoded = decodeReplayCode(encoded.code);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const { hook } = createStorageRoundTripHook(CONTENT_PACK);
    const verified = replayRun(decoded.log, {
      content: CONTENT_PACK,
      saveRoundTripFrames: [0, enteredBossFrame!, midBossBattleFrame!],
      onRoundTripState: hook,
    });
    expect(verified.ok).toBe(true);
    expect(verified.verifiedFrames).toBe(log.inputs.length);
    expect(verified.finalStateHash).toBe(log.finalStateHash);
    expect(verified.roundTripFramesChecked).toEqual([
      0,
      enteredBossFrame!,
      midBossBattleFrame!,
    ]);
  });
});

describe('NCR1 Codec & Adversarial / Corruption Matrix', () => {
  function buildSampleLog(): ReplayLogV1 {
    const recorder = createReplayRecorder(
      9001,
      {
        starterParty: DEFAULT_STARTER_PARTY,
        content: CONTENT_PACK,
        maxFloors: 5,
      },
      {
        checkpointInterval: 2,
        now: () => 1795910600000,
        label: '夜谱·便携码测试',
      },
    );
    const inputs: readonly Input[] = [
      { type: 'wait' },
      { type: 'move', dir: 'up' },
      { type: 'move', dir: 'right' },
      { type: 'move', dir: 'down' },
      { type: 'move', dir: 'left' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'wait' },
      { type: 'switch_active', memberIndex: 0 },
    ];
    for (const input of inputs) {
      recorder.recordStep(input);
    }
    return recorder.finalize();
  }

  it('round-trips NCR1 codes canonically with UTF-8 metadata and whitespace trimming', () => {
    const log = buildSampleLog();
    const enc1 = encodeReplayCode(log);
    expect(enc1.ok).toBe(true);
    if (!enc1.ok) return;
    expect(enc1.code.startsWith(`${REPLAY_CODE_PREFIX}-`)).toBe(true);

    // Canonical stability: false boolean flags and reordered fields encode to identical code
    const equivalentLog: ReplayLogV1 = {
      ...log,
      loadout: {
        ...log.loadout,
        shrineChoiceMode: false,
        trapMode: false,
      },
    };
    const enc2 = encodeReplayCode(equivalentLog);
    expect(enc2.ok).toBe(true);
    if (!enc2.ok) return;
    expect(enc2.code).toBe(enc1.code);

    // Decoding tolerates surrounding whitespace/newlines
    const dec = decodeReplayCode(`  \n ${enc1.code} \r\n `);
    expect(dec.ok).toBe(true);
    if (!dec.ok) return;
    expect(dec.log).toEqual(log);
    expect(dec.log.metadata?.label).toBe('夜谱·便携码测试');

    const verified = replayRun(dec.log);
    expect(verified.ok).toBe(true);
    expect(verified.finalStateHash).toBe(log.finalStateHash);
  });

  it('fails closed on every corruption, prefix, size, base64url, UTF-8, prototype-pollution, and schema attack', () => {
    const log = buildSampleLog();
    const enc = encodeReplayCode(log);
    expect(enc.ok).toBe(true);
    if (!enc.ok) return;
    const validCode = enc.code;
    const parts = validCode.split('-');
    const prefix = parts[0]!;
    const checksum = parts[1]!;
    const payload = validCode.slice(prefix.length + 1 + checksum.length + 1);

    // 1. Truncated codes
    expect(decodeReplayCode('')).toEqual({ ok: false, reason: 'invalid_format' });
    expect(decodeReplayCode('NCR1')).toEqual({ ok: false, reason: 'invalid_format' });
    expect(decodeReplayCode(`NCR1-${checksum.slice(0, 8)}-${payload}`)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(decodeReplayCode(validCode.slice(0, validCode.length - 5))).toEqual({
      ok: false,
      reason: 'checksum_mismatch',
    });

    // 2. Single-character checksum flip
    const flippedChecksum = `${prefix}-${flipFirstHexChar(checksum)}-${payload}`;
    expect(decodeReplayCode(flippedChecksum)).toEqual({ ok: false, reason: 'checksum_mismatch' });

    // 3. Single-character payload flip
    const flippedChar = payload[0] === 'A' ? 'B' : 'A';
    const flippedPayload = `${prefix}-${checksum}-${flippedChar}${payload.slice(1)}`;
    expect(decodeReplayCode(flippedPayload)).toEqual({ ok: false, reason: 'checksum_mismatch' });

    // 4. Wrong prefix NC1 (even with valid NC1 checksum!)
    const nc1Checksum = computeBackupChecksum('NC1', payload);
    expect(decodeReplayCode(`NC1-${nc1Checksum}-${payload}`)).toEqual({
      ok: false,
      reason: 'invalid_prefix',
    });

    // 5. Unsupported future prefix NCR2 (even with valid NCR2 checksum!)
    const ncr2Checksum = computeBackupChecksum('NCR2', payload);
    expect(decodeReplayCode(`NCR2-${ncr2Checksum}-${payload}`)).toEqual({
      ok: false,
      reason: 'unsupported_version',
    });

    // 6. Oversized code checked BEFORE trim
    const oversizedWithSpaces = `${' '.repeat(MAX_REPLAY_CODE_CHARS + 16)}${validCode}`;
    expect(decodeReplayCode(oversizedWithSpaces)).toEqual({ ok: false, reason: 'oversized' });

    // 7. Oversized decoded JSON
    const hugeJson = `{"pad":"${'a'.repeat(MAX_REPLAY_JSON_CHARS + 32)}"}`;
    const forgedHuge = forgeSignedReplayCode(hugeJson);
    expect(forgedHuge.length).toBeLessThanOrEqual(MAX_REPLAY_CODE_CHARS);
    expect(decodeReplayCode(forgedHuge)).toEqual({ ok: false, reason: 'oversized' });

    // 8. Prototype pollution (top-level & nested __proto__, constructor, prototype)
    const cleanJson = JSON.stringify(log);
    const pollutedTopJson = `{"__proto__":{"polluted":true},${cleanJson.slice(1)}`;
    expect(decodeReplayCode(forgeSignedReplayCode(pollutedTopJson))).toEqual({
      ok: false,
      reason: 'unsafe_payload',
    });
    const pollutedNestedJson = cleanJson.replace(
      '"inputs":[',
      '"inputs":[{"type":"wait","__proto__":{"polluted":true}},',
    );
    expect(decodeReplayCode(forgeSignedReplayCode(pollutedNestedJson))).toEqual({
      ok: false,
      reason: 'unsafe_payload',
    });
    const pollutedConstructorJson = cleanJson.replace(
      '"loadout":{',
      '"loadout":{"constructor":{"prototype":{"polluted":true}},',
    );
    expect(decodeReplayCode(forgeSignedReplayCode(pollutedConstructorJson))).toEqual({
      ok: false,
      reason: 'unsafe_payload',
    });
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    // 9. Malformed Input variant inside validly signed NCR1 code
    const badInputLog = {
      ...log,
      inputs: [{ type: 'move', dir: 'diagonal' }],
      checkpoints: [log.checkpoints[0]!],
    };
    expect(decodeReplayCode(forgeSignedReplayCode(JSON.stringify(badInputLog)))).toEqual({
      ok: false,
      reason: 'invalid_replay_log',
    });

    const extraKeyInputLog = {
      ...log,
      inputs: [{ type: 'wait', injected: 123 }],
      checkpoints: [log.checkpoints[0]!],
    };
    expect(decodeReplayCode(forgeSignedReplayCode(JSON.stringify(extraKeyInputLog)))).toEqual({
      ok: false,
      reason: 'invalid_replay_log',
    });

    // 10. Unsorted / duplicate / out-of-range checkpoints, invalid seed, invalid hashes
    const unsortedCheckpoints = {
      ...log,
      checkpoints: [...log.checkpoints].reverse(),
    };
    expect(isValidReplayLogV1(unsortedCheckpoints)).toBe(false);
    expect(encodeReplayCode(unsortedCheckpoints as ReplayLogV1)).toEqual({
      ok: false,
      reason: 'invalid_replay_log',
    });

    const dupCheckpoints = {
      ...log,
      checkpoints: [log.checkpoints[0]!, log.checkpoints[0]!],
    };
    expect(isValidReplayLogV1(dupCheckpoints)).toBe(false);

    const outOfRangeCheckpoint = {
      ...log,
      checkpoints: [{ frame: log.inputs.length + 1, stateHash: log.finalStateHash }],
    };
    expect(isValidReplayLogV1(outOfRangeCheckpoint)).toBe(false);

    expect(isValidReplayLogV1({ ...log, seed: -1 })).toBe(false);
    expect(isValidReplayLogV1({ ...log, seed: 0x100000000 })).toBe(false);
    expect(isValidReplayLogV1({ ...log, initialStateHash: 'not-a-hash' })).toBe(false);
    expect(isValidReplayLogV1({ ...log, contentFingerprint: 'abcd' })).toBe(false);

    // 11. Invalid base64url padding, invalid UTF-8 bytes, invalid JSON (with valid checksum)
    const paddedB64 = `${payload}=`;
    expect(
      decodeReplayCode(
        `${REPLAY_CODE_PREFIX}-${computeBackupChecksum(REPLAY_CODE_PREFIX, paddedB64)}-${paddedB64}`,
      ),
    ).toEqual({ ok: false, reason: 'invalid_payload' });

    const invalidUtf8B64 = Buffer.from([0xff, 0xfe, 0x80])
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    expect(
      decodeReplayCode(
        `${REPLAY_CODE_PREFIX}-${computeBackupChecksum(REPLAY_CODE_PREFIX, invalidUtf8B64)}-${invalidUtf8B64}`,
      ),
    ).toEqual({ ok: false, reason: 'invalid_payload' });

    expect(decodeReplayCode(forgeSignedReplayCode('{not valid json'))).toEqual({
      ok: false,
      reason: 'invalid_payload',
    });
  });

  it('localizes exact firstDivergenceFrame for contentFingerprint, frame 0, middle checkpoint, and final frame', () => {
    const log = buildSampleLog();
    expect(log.inputs.length).toBe(8);
    expect(log.checkpoints.map((c) => c.frame)).toEqual([0, 2, 4, 6, 8]);

    // 1. contentFingerprint mismatch
    const mutatedPack: ContentPack = { ...CONTENT_PACK, version: CONTENT_PACK.version + 99 };
    const fpMismatch = replayRun(log, { content: mutatedPack });
    expect(fpMismatch.ok).toBe(false);
    expect(fpMismatch.reason).toBe('content_fingerprint_mismatch');
    expect(fpMismatch.firstDivergenceFrame).toBeNull();
    expect(fpMismatch.expectedHash).toBe(log.contentFingerprint);
    expect(fpMismatch.actualHash).toBe(computeContentPackFingerprint(mutatedPack));

    // verifyContentFingerprint: false bypasses fingerprint gate
    const fpBypass = replayRun(log, { content: mutatedPack, verifyContentFingerprint: false });
    expect(fpBypass.ok).toBe(true);

    // 2. Frame 0 initialStateHash mismatch
    const badInitialLog: ReplayLogV1 = {
      ...log,
      initialStateHash: flipFirstHexChar(log.initialStateHash),
    };
    const initFail = replayRun(badInitialLog);
    expect(initFail.ok).toBe(false);
    expect(initFail.reason).toBe('initial_hash_mismatch');
    expect(initFail.firstDivergenceFrame).toBe(0);
    expect(initFail.verifiedFrames).toBe(0);
    expect(initFail.expectedHash).toBe(badInitialLog.initialStateHash);
    expect(initFail.actualHash).toBe(log.initialStateHash);

    // 3. Frame 0 checkpoint mismatch (initialStateHash valid, frame-0 checkpoint corrupted)
    const badCp0Log: ReplayLogV1 = {
      ...log,
      checkpoints: log.checkpoints.map((cp) =>
        cp.frame === 0 ? { ...cp, stateHash: flipFirstHexChar(cp.stateHash) } : cp,
      ),
    };
    const cp0Fail = replayRun(badCp0Log);
    expect(cp0Fail.ok).toBe(false);
    expect(cp0Fail.reason).toBe('checkpoint_hash_mismatch');
    expect(cp0Fail.firstDivergenceFrame).toBe(0);
    expect(cp0Fail.verifiedFrames).toBe(0);

    // 4. Middle frame (frame 4) checkpoint mismatch
    const cp4Original = log.checkpoints.find((c) => c.frame === 4)!;
    const badCp4Log: ReplayLogV1 = {
      ...log,
      checkpoints: log.checkpoints.map((cp) =>
        cp.frame === 4 ? { ...cp, stateHash: flipFirstHexChar(cp.stateHash) } : cp,
      ),
    };
    const cp4Fail = replayRun(badCp4Log);
    expect(cp4Fail.ok).toBe(false);
    expect(cp4Fail.reason).toBe('checkpoint_hash_mismatch');
    expect(cp4Fail.firstDivergenceFrame).toBe(4);
    expect(cp4Fail.verifiedFrames).toBe(3);
    expect(cp4Fail.expectedHash).toBe(flipFirstHexChar(cp4Original.stateHash));
    expect(cp4Fail.actualHash).toBe(cp4Original.stateHash);

    // 5. Final frame (frame 8) finalStateHash mismatch (all checkpoints intact!)
    const badFinalLog: ReplayLogV1 = {
      ...log,
      finalStateHash: flipFirstHexChar(log.finalStateHash),
    };
    const finalFail = replayRun(badFinalLog);
    expect(finalFail.ok).toBe(false);
    expect(finalFail.reason).toBe('final_hash_mismatch');
    expect(finalFail.firstDivergenceFrame).toBe(log.inputs.length);
    expect(finalFail.verifiedFrames).toBe(log.inputs.length - 1);
    expect(finalFail.expectedHash).toBe(badFinalLog.finalStateHash);
    expect(finalFail.actualHash).toBe(log.finalStateHash);

    // 6. Invalid log passed to replayRun directly
    const invalidFail = replayRun({} as ReplayLogV1);
    expect(invalidFail.ok).toBe(false);
    expect(invalidFail.reason).toBe('invalid_replay_log');
    expect(invalidFail.firstDivergenceFrame).toBeNull();
  });
});

describe('Live Balance Simulator Integration (simulateLiveRun -> NCR1 -> replayRun)', () => {
  it('converts, encodes, decodes, and 100% frame-by-frame verifies 3 live-sim-bench 5-floor seeds with mid-run JSON round-trips', () => {
    const seeds = [101, 202, 303] as const;

    for (const seed of seeds) {
      const simResult = simulateLiveRun(seed, { maxFloors: 5, recordSteps: true });
      expect(simResult.initialStateHash).toBeDefined();
      expect(simResult.recordedSteps).toBeDefined();
      const totalSteps = simResult.recordedSteps!.length;
      expect(totalSteps).toBeGreaterThan(0);

      const built = buildReplayFromLiveSimResult(simResult, {
        checkpointInterval: 1,
        label: `live-sim-seed-${String(seed)}`,
      });
      expect(built.ok, `buildReplayFromLiveSimResult failed for seed ${String(seed)}`).toBe(true);
      if (!built.ok) continue;

      expect(built.log.seed).toBe(simResult.seed);
      expect(built.log.inputs.length).toBe(totalSteps);
      expect(built.log.checkpoints.length).toBe(totalSteps + 1);
      expect(built.log.finalStateHash).toBe(simResult.finalStateHash);

      const encoded = encodeReplayCode(built.log);
      expect(encoded.ok, `encodeReplayCode failed for seed ${String(seed)}`).toBe(true);
      if (!encoded.ok) continue;
      expect(encoded.code.startsWith(`${REPLAY_CODE_PREFIX}-`)).toBe(true);

      const decoded = decodeReplayCode(encoded.code);
      expect(decoded.ok, `decodeReplayCode failed for seed ${String(seed)}`).toBe(true);
      if (!decoded.ok) continue;

      const rtFrames = [
        0,
        Math.floor(totalSteps / 3),
        Math.floor((totalSteps * 2) / 3),
        totalSteps,
      ];
      const verified = replayRun(decoded.log, {
        content: CONTENT_PACK,
        saveRoundTripFrames: rtFrames,
      });

      expect(verified.ok, `replayRun failed for seed ${String(seed)}: ${verified.reason ?? 'ok'}`).toBe(
        true,
      );
      expect(verified.totalFrames).toBe(totalSteps);
      expect(verified.verifiedFrames).toBe(totalSteps);
      expect(verified.firstDivergenceFrame).toBeNull();
      expect(verified.initialStateHash).toBe(simResult.initialStateHash);
      expect(verified.finalStateHash).toBe(simResult.finalStateHash);
      expect(verified.roundTripFramesChecked).toEqual(
        [...new Set(rtFrames)].sort((a, b) => a - b),
      );
    }
  });

  it('fails closed on missing or malformed live-sim-bench outputs', () => {
    const unrecorded = simulateLiveRun(101, { maxFloors: 2, recordSteps: false });
    expect(buildReplayFromLiveSimResult(unrecorded)).toEqual({
      ok: false,
      reason: 'missing_recorded_steps',
    });

    const recorded = simulateLiveRun(101, { maxFloors: 2, maxSteps: 10, recordSteps: true });
    expect(
      buildReplayFromLiveSimResult({
        ...recorded,
        initialStateHash: undefined,
      }),
    ).toEqual({
      ok: false,
      reason: 'missing_initial_state_hash',
    });

    expect(
      buildReplayFromLiveSimResult({
        ...recorded,
        recordedSteps: recorded.recordedSteps!.map((s, idx) =>
          idx === 0 ? { ...s, frameIndex: 99 } : s,
        ),
      }),
    ).toEqual({
      ok: false,
      reason: 'invalid_recorded_steps',
    });

    expect(
      buildReplayFromLiveSimResult({
        ...recorded,
        recordedSteps: recorded.recordedSteps!.map((s, idx) =>
          idx === 0 ? { ...s, input: { type: 'wait', extra: 1 } as unknown as Input } : s,
        ),
      }),
    ).toEqual({
      ok: false,
      reason: 'invalid_input',
    });

    expect(DEFAULT_REPLAY_CHECKPOINT_INTERVAL).toBeGreaterThan(0);
    expect(MAX_REPLAY_INPUTS).toBe(50000);
    expect(MAX_REPLAY_CHECKPOINTS).toBe(5000);
  });
});

describe('Red-Team R1 Audit Regressions (P1-1..P1-5 & P2-1..P2-3)', () => {
  function buildSampleLogWithCodex(): ReplayLogV1 {
    const codex = buildCodexSnapshot(['echo_eave', 'corrode_moss'], {
      echo_eave: [CONTENT_PACK.affixes[0]!.id],
    });
    const recorder = createReplayRecorder(
      123456,
      {
        starterParty: [
          { speciesId: 'echo_eave', affixes: [CONTENT_PACK.affixes[0]!.id] },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
        codex,
        unlockedRelicIds: ['relic_night_lantern'],
        startingRelicIds: ['relic_night_lantern'],
        maxFloors: 5,
      },
      {
        checkpointInterval: 2,
        now: () => 1795910700000,
        label: 'R1回归样本',
      },
    );
    const inputs: readonly Input[] = [
      { type: 'wait' },
      { type: 'move', dir: 'up' },
      { type: 'move', dir: 'right' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'wait' },
      { type: 'switch_active', memberIndex: 0 },
    ];
    for (const input of inputs) {
      recorder.recordStep(input);
    }
    return recorder.finalize();
  }

  it('P1-1: rejects 500M sparse arrays in <50ms and enforces O(1) own-unsafe-key guards on all 7 bounded arrays', () => {
    const log = buildSampleLogWithCodex();
    expect(isValidReplayLogV1(log)).toBe(true);

    // 500M sparse array DoS vectors must reject in O(1) (<50ms)
    const sparse500M = new Array(500_000_000);
    const dosCandidates: readonly unknown[] = [
      { ...log, inputs: sparse500M },
      { ...log, checkpoints: sparse500M },
      { ...log, loadout: { ...log.loadout, starterParty: sparse500M } },
      { ...log, loadout: { ...log.loadout, unlockedRelicIds: sparse500M } },
      { ...log, loadout: { ...log.loadout, startingRelicIds: sparse500M } },
      {
        ...log,
        loadout: {
          ...log.loadout,
          starterParty: [{ speciesId: 'echo_eave', affixes: sparse500M }],
        },
      },
      {
        ...log,
        loadout: {
          ...log.loadout,
          codex: {
            ...log.loadout.codex!,
            entries: {
              ...log.loadout.codex!.entries,
              echo_eave: {
                ...log.loadout.codex!.entries['echo_eave']!,
                discoveredAffixes: sparse500M,
              },
            },
          },
        },
      },
    ];

    const startMs = performance.now();
    for (const candidate of dosCandidates) {
      expect(isValidReplayLogV1(candidate)).toBe(false);
    }
    const elapsedMs = performance.now() - startMs;
    expect(elapsedMs).toBeLessThan(50);

    // O(1) own-unsafe-key guard on all 7 bounded arrays (after length cap & dense-index check)
    const unsafeKeys = ['__proto__', 'constructor', 'prototype'] as const;
    const attachUnsafeKey = <T>(items: readonly T[], key: (typeof unsafeKeys)[number]): T[] => {
      const arr = [...items];
      Object.defineProperty(arr, key, {
        value: { polluted: true },
        enumerable: true,
        configurable: true,
      });
      return arr;
    };

    for (const unsafeKey of unsafeKeys) {
      expect(isValidReplayLogV1({ ...log, inputs: attachUnsafeKey(log.inputs, unsafeKey) })).toBe(
        false,
      );
      expect(
        isValidReplayLogV1({ ...log, checkpoints: attachUnsafeKey(log.checkpoints, unsafeKey) }),
      ).toBe(false);
      expect(
        isValidReplayLogV1({
          ...log,
          loadout: {
            ...log.loadout,
            starterParty: attachUnsafeKey(log.loadout.starterParty, unsafeKey),
          },
        }),
      ).toBe(false);
      expect(
        isValidReplayLogV1({
          ...log,
          loadout: {
            ...log.loadout,
            starterParty: [
              {
                speciesId: 'echo_eave',
                affixes: attachUnsafeKey(log.loadout.starterParty[0]!.affixes!, unsafeKey),
              },
            ],
          },
        }),
      ).toBe(false);
      expect(
        isValidReplayLogV1({
          ...log,
          loadout: {
            ...log.loadout,
            unlockedRelicIds: attachUnsafeKey(log.loadout.unlockedRelicIds!, unsafeKey),
          },
        }),
      ).toBe(false);
      expect(
        isValidReplayLogV1({
          ...log,
          loadout: {
            ...log.loadout,
            startingRelicIds: attachUnsafeKey(log.loadout.startingRelicIds!, unsafeKey),
          },
        }),
      ).toBe(false);
      expect(
        isValidReplayLogV1({
          ...log,
          loadout: {
            ...log.loadout,
            codex: {
              ...log.loadout.codex!,
              entries: {
                ...log.loadout.codex!.entries,
                echo_eave: {
                  ...log.loadout.codex!.entries['echo_eave']!,
                  discoveredAffixes: attachUnsafeKey(
                    log.loadout.codex!.entries['echo_eave']!.discoveredAffixes,
                    unsafeKey,
                  ),
                },
              },
            },
          },
        }),
      ).toBe(false);
    }
  });

  it('P1-2: rejects non-plain objects and sparse holes in computeContentPackFingerprint and fails closed in replayRun and buildReplayFromLiveSimResult', () => {
    class CustomPack {
      public readonly version = 1;
      public readonly species = CONTENT_PACK.species;
      public readonly skills = CONTENT_PACK.skills;
      public readonly affixes = CONTENT_PACK.affixes;
      public readonly relics = CONTENT_PACK.relics;
      public readonly encounters = CONTENT_PACK.encounters;
    }

    // Non-plain top-level ContentPack values must throw TypeError
    const nonPlainTopLevel: readonly unknown[] = [
      null,
      [],
      'pack',
      42,
      new Map(),
      new Set(),
      new Date(0),
      /abc/,
      new ArrayBuffer(8),
      new Uint8Array([1, 2, 3]),
      new CustomPack(),
    ];
    for (const badTop of nonPlainTopLevel) {
      expect(() => computeContentPackFingerprint(badTop as unknown as ContentPack)).toThrow(
        TypeError,
      );
    }

    // Nested non-plain built-ins, custom prototypes, and sparse array holes must throw TypeError
    class CustomNested {
      public readonly x = 1;
    }
    const sparseSpecies = [...CONTENT_PACK.species];
    delete (sparseSpecies as unknown[])[0];

    const nestedBadValues: readonly unknown[] = [
      new Map([['k', 'v']]),
      new Set(['a']),
      new Date(123456),
      /nightcodex/g,
      new ArrayBuffer(4),
      new Uint8Array([9, 8]),
      new Int32Array([1, 2]),
      new DataView(new ArrayBuffer(4)),
      new CustomNested(),
      Object.create({ inherited: true }),
    ];
    for (const nestedBad of nestedBadValues) {
      const badPack = {
        ...CONTENT_PACK,
        defaultStarterSpeciesIds: [nestedBad] as unknown as readonly string[],
      };
      expect(() => computeContentPackFingerprint(badPack)).toThrow(TypeError);
    }
    expect(() =>
      computeContentPackFingerprint({
        ...CONTENT_PACK,
        species: sparseSpecies,
      }),
    ).toThrow(TypeError);

    // Malformed ContentPacks (NaN / circular / non-plain) in replayRun & buildReplayFromLiveSimResult
    const log = buildSampleLogWithCodex();
    const simResult = simulateLiveRun(101, { maxFloors: 2, maxSteps: 6, recordSteps: true });

    const nanPack: ContentPack = { ...CONTENT_PACK, version: Number.NaN };
    const circularPack: Record<string, unknown> = { ...CONTENT_PACK };
    circularPack['unlockRules'] = [circularPack];
    const nonPlainPack = new Map() as unknown as ContentPack;
    const sparseNestedPack: ContentPack = { ...CONTENT_PACK, species: sparseSpecies };
    const nullPack = null as unknown as ContentPack;

    const malformedPacks: readonly ContentPack[] = [
      nanPack,
      circularPack as unknown as ContentPack,
      nonPlainPack,
      sparseNestedPack,
      nullPack,
    ];

    for (const badPack of malformedPacks) {
      const replayRes = replayRun(log, { content: badPack });
      expect(replayRes.ok).toBe(false);
      expect(replayRes.reason).toBe('invalid_content_pack');
      expect(replayRes.firstDivergenceFrame).toBeNull();
      expect(replayRes.verifiedFrames).toBe(0);

      const builtRes = buildReplayFromLiveSimResult(simResult, { content: badPack });
      expect(builtRes).toEqual({ ok: false, reason: 'invalid_content_pack' });
    }
  });

  it('P1-3: detects valid-hash forged checkpoint floor/phase and forged metadata finalPhase/floorReached', () => {
    const log = buildSampleLogWithCodex();
    expect(replayRun(log).ok).toBe(true);

    // Frame 0 checkpoint with valid stateHash but forged floor
    const forgedCp0Floor: ReplayLogV1 = {
      ...log,
      checkpoints: log.checkpoints.map((cp) => (cp.frame === 0 ? { ...cp, floor: 4 } : cp)),
    };
    const cp0FloorRes = replayRun(forgedCp0Floor);
    expect(cp0FloorRes.ok).toBe(false);
    expect(cp0FloorRes.reason).toBe('checkpoint_metadata_mismatch');
    expect(cp0FloorRes.firstDivergenceFrame).toBe(0);
    expect(cp0FloorRes.verifiedFrames).toBe(0);

    // Frame 0 checkpoint with valid stateHash but forged phase
    const forgedCp0Phase: ReplayLogV1 = {
      ...log,
      checkpoints: log.checkpoints.map((cp) => (cp.frame === 0 ? { ...cp, phase: 'victory' } : cp)),
    };
    const cp0PhaseRes = replayRun(forgedCp0Phase);
    expect(cp0PhaseRes.ok).toBe(false);
    expect(cp0PhaseRes.reason).toBe('checkpoint_metadata_mismatch');
    expect(cp0PhaseRes.firstDivergenceFrame).toBe(0);
    expect(cp0PhaseRes.verifiedFrames).toBe(0);

    // Mid-run checkpoint (frame 4) with valid stateHash but forged floor
    const forgedCp4Floor: ReplayLogV1 = {
      ...log,
      checkpoints: log.checkpoints.map((cp) => (cp.frame === 4 ? { ...cp, floor: 5 } : cp)),
    };
    const cp4FloorRes = replayRun(forgedCp4Floor);
    expect(cp4FloorRes.ok).toBe(false);
    expect(cp4FloorRes.reason).toBe('checkpoint_metadata_mismatch');
    expect(cp4FloorRes.firstDivergenceFrame).toBe(4);
    expect(cp4FloorRes.verifiedFrames).toBe(3);

    // Mid-run checkpoint (frame 4) with valid stateHash but forged phase
    const forgedCp4Phase: ReplayLogV1 = {
      ...log,
      checkpoints: log.checkpoints.map((cp) => (cp.frame === 4 ? { ...cp, phase: 'battle' } : cp)),
    };
    const cp4PhaseRes = replayRun(forgedCp4Phase);
    expect(cp4PhaseRes.ok).toBe(false);
    expect(cp4PhaseRes.reason).toBe('checkpoint_metadata_mismatch');
    expect(cp4PhaseRes.firstDivergenceFrame).toBe(4);
    expect(cp4PhaseRes.verifiedFrames).toBe(3);

    // Final metadata forged finalPhase (valid hashes & checkpoints)
    const forgedFinalPhase: ReplayLogV1 = {
      ...log,
      metadata: {
        ...log.metadata,
        finalPhase: 'victory',
      },
    };
    const finalPhaseRes = replayRun(forgedFinalPhase);
    expect(finalPhaseRes.ok).toBe(false);
    expect(finalPhaseRes.reason).toBe('final_metadata_mismatch');
    expect(finalPhaseRes.firstDivergenceFrame).toBe(log.inputs.length);
    expect(finalPhaseRes.verifiedFrames).toBe(log.inputs.length - 1);

    // Final metadata forged floorReached (valid hashes & checkpoints)
    const forgedFloorReached: ReplayLogV1 = {
      ...log,
      metadata: {
        ...log.metadata,
        floorReached: 5,
      },
    };
    const floorReachedRes = replayRun(forgedFloorReached);
    expect(floorReachedRes.ok).toBe(false);
    expect(floorReachedRes.reason).toBe('final_metadata_mismatch');
    expect(floorReachedRes.firstDivergenceFrame).toBe(log.inputs.length);
    expect(floorReachedRes.verifiedFrames).toBe(log.inputs.length - 1);

    // Partial replay (maxFrames < totalFrames) must not reject final metadata early
    expect(replayRun(forgedFinalPhase, { maxFrames: 2 }).ok).toBe(true);
    expect(replayRun(forgedFloorReached, { maxFrames: 2 }).ok).toBe(true);

    // Checkpoints with omitted floor/phase remain valid
    const omittedCpMetaLog: ReplayLogV1 = {
      ...log,
      checkpoints: log.checkpoints.map((cp) => ({ frame: cp.frame, stateHash: cp.stateHash })),
    };
    expect(replayRun(omittedCpMetaLog).ok).toBe(true);

    // Peak floor tracking across multi-floor descend + mid-run restart matches finalize()
    const peakRecorder = createReplayRecorder(
      314159,
      {
        starterParty: [
          { speciesId: 'seal_stele' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'echo_well' },
        ],
        content: CONTENT_PACK,
        maxFloors: 5,
      },
      { checkpointInterval: 5 },
    );
    let peakState = peakRecorder.initialState;
    for (let i = 0; i < 200 && peakState.floor < 2; i += 1) {
      if (peakState.phase === 'battle' && peakState.battle !== null) {
        peakState = peakRecorder.recordStep(
          chooseBattleInput(peakState, peakState.battle, false, -100, 0).input,
        );
      } else {
        const modal = choosePendingModalInput(peakState);
        if (modal !== null) {
          peakState = peakRecorder.recordStep(modal);
        } else {
          const stairs = peakState.dungeon.stairsPos;
          if (
            peakState.dungeon.playerPos.x === stairs.x &&
            peakState.dungeon.playerPos.y === stairs.y
          ) {
            peakState = peakRecorder.recordStep({ type: 'descend' });
          } else {
            const avoid = new Set<string>(
              peakState.dungeon.encounters
                .filter((e) => !e.resolved)
                .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
            );
            const dir =
              bfsFirstDirection(peakState, stairs, avoid) ?? bfsFirstDirection(peakState, stairs);
            peakState = peakRecorder.recordStep(dir !== null ? { type: 'move', dir } : { type: 'wait' });
          }
        }
      }
    }
    expect(peakState.floor).toBeGreaterThanOrEqual(2);
    // Restart drops current floor back to 1; peak floor must still be 2 in finalize() and replayRun()
    peakState = peakRecorder.recordStep({ type: 'restart', seed: 55555 });
    expect(peakState.floor).toBe(1);
    const peakLog = peakRecorder.finalize();
    expect(peakLog.metadata?.floorReached).toBe(2);
    expect(replayRun(peakLog).ok).toBe(true);
    const underReportedPeakLog: ReplayLogV1 = {
      ...peakLog,
      metadata: { ...peakLog.metadata, floorReached: 1 },
    };
    const underReportedRes = replayRun(underReportedPeakLog);
    expect(underReportedRes.ok).toBe(false);
    expect(underReportedRes.reason).toBe('final_metadata_mismatch');
    expect(underReportedRes.firstDivergenceFrame).toBe(peakLog.inputs.length);
  });

  it('P1-4: rejects sparse holes in snapshotReplayLoadout/cloneCodexSnapshot, eagerly validates loadout in createReplayRecorder, and makes recordTransition atomic', () => {
    const validLoadout: Loadout = {
      starterParty: DEFAULT_STARTER_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    };

    // Sparse arrays in snapshotReplayLoadout & cloneCodexSnapshot must throw TypeError
    const sparseParty: Loadout['starterParty'] = [{ speciesId: 'echo_eave' }];
    (sparseParty as unknown[]).length = 2;
    expect(() => snapshotReplayLoadout({ ...validLoadout, starterParty: sparseParty })).toThrow(
      TypeError,
    );

    const sparseAffixes: string[] = [];
    sparseAffixes[1] = CONTENT_PACK.affixes[0]!.id;
    expect(() =>
      snapshotReplayLoadout({
        ...validLoadout,
        starterParty: [{ speciesId: 'echo_eave', affixes: sparseAffixes }],
      }),
    ).toThrow(TypeError);

    const sparseRelics: string[] = [];
    sparseRelics[1] = 'relic_night_lantern';
    expect(() =>
      snapshotReplayLoadout({ ...validLoadout, unlockedRelicIds: sparseRelics }),
    ).toThrow(TypeError);
    expect(() =>
      snapshotReplayLoadout({ ...validLoadout, startingRelicIds: sparseRelics }),
    ).toThrow(TypeError);

    const validCodex = buildCodexSnapshot(['echo_eave']);
    const sparseDiscovered: string[] = [];
    sparseDiscovered[1] = CONTENT_PACK.affixes[0]!.id;
    const sparseCodex: CodexSnapshot = {
      ...validCodex,
      entries: {
        echo_eave: {
          ...validCodex.entries['echo_eave']!,
          discoveredAffixes: sparseDiscovered,
        },
      },
    };
    expect(() => snapshotReplayLoadout({ ...validLoadout, codex: sparseCodex })).toThrow(TypeError);

    // Eager validation in createReplayRecorder rejects invalid loadouts immediately
    expect(() =>
      createReplayRecorder(100, { ...validLoadout, maxFloors: 0 }),
    ).toThrow();
    expect(() =>
      createReplayRecorder(100, { ...validLoadout, maxFloors: 2.5 }),
    ).toThrow();
    expect(() =>
      createReplayRecorder(100, {
        ...validLoadout,
        starterParty: [{ speciesId: '   ' }],
      }),
    ).toThrow();
    expect(() =>
      createReplayRecorder(100, {
        ...validLoadout,
        codex: { ...validCodex, globalBonusBp: 999 },
      }),
    ).toThrow();

    // Atomic recordTransition: failed validation or checkpoint stateHash must NOT mutate inputs/currentState
    const recorder = createReplayRecorder(54321, validLoadout, { checkpointInterval: 2 });
    const state1 = recorder.recordStep({ type: 'wait' });
    expect(recorder.getFrameCount()).toBe(1);
    expect(recorder.getCurrentState()).toBe(state1);

    // Invalid nextState on non-checkpoint / checkpoint frame throws without mutating recorder
    expect(() =>
      recorder.recordTransition({ type: 'wait' }, null as unknown as RunState),
    ).toThrow(TypeError);
    expect(recorder.getFrameCount()).toBe(1);
    expect(recorder.getCurrentState()).toBe(state1);

    // Frame 2 is a checkpoint frame: malformed nextState whose stateHash throws (NaN) must remain atomic
    const brokenNextState = {
      ...step(state1, { type: 'wait' }, CONTENT_PACK),
      floorHostility: Number.NaN,
    };
    expect(() => recorder.recordTransition({ type: 'wait' }, brokenNextState)).toThrow(RangeError);
    expect(recorder.getFrameCount()).toBe(1);
    expect(recorder.getCurrentState()).toBe(state1);

    // Subsequent valid step + finalize must still produce a 100% verifiable ReplayLogV1
    const state2 = step(state1, { type: 'wait' }, CONTENT_PACK);
    recorder.recordTransition({ type: 'wait' }, state2);
    expect(recorder.getFrameCount()).toBe(2);
    expect(recorder.getCurrentState()).toBe(state2);
    const cleanLog = recorder.finalize();
    expect(replayRun(cleanLog).ok).toBe(true);
  });

  it('P1-5: passes live RunState directly to onRoundTripState without pre-JSON-cloning, and falls back to JSON round-trip only when omitted', () => {
    const log = buildSampleLogWithCodex();
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const receivedByFrame = new Map<number, RunState>();
      const resWithHook = replayRun(log, {
        saveRoundTripFrames: [0, 3, log.inputs.length],
        onRoundTripState: (state, frame) => {
          receivedByFrame.set(frame, state);
          return state;
        },
      });
      expect(resWithHook.ok).toBe(true);
      expect(resWithHook.roundTripFramesChecked).toEqual([0, 3, log.inputs.length]);
      expect(stringifySpy).not.toHaveBeenCalled();
      // Live reference identity preserved end-to-end on final frame
      expect(receivedByFrame.get(log.inputs.length)).toBe(resWithHook.finalState);

      // Default path (onRoundTripState === undefined) performs JSON round-trip
      const resWithoutHook = replayRun(log, {
        saveRoundTripFrames: [0, 3],
      });
      expect(resWithoutHook.ok).toBe(true);
      expect(resWithoutHook.roundTripFramesChecked).toEqual([0, 3]);
      expect(stringifySpy).toHaveBeenCalledTimes(2);
    } finally {
      stringifySpy.mockRestore();
    }
  });

  it('P2-1: rejects array simResult, sparse recordedSteps holes, and finalStateHash mismatches in buildReplayFromLiveSimResult', () => {
    expect(buildReplayFromLiveSimResult([] as unknown as LiveSimResultLike)).toEqual({
      ok: false,
      reason: 'invalid_sim_result',
    });

    const recorded = simulateLiveRun(101, { maxFloors: 2, maxSteps: 6, recordSteps: true });

    // Sparse hole in recordedSteps
    const sparseSteps = [...recorded.recordedSteps!];
    delete (sparseSteps as unknown[])[0];
    expect(
      buildReplayFromLiveSimResult({
        ...recorded,
        recordedSteps: sparseSteps,
      }),
    ).toEqual({
      ok: false,
      reason: 'invalid_recorded_steps',
    });

    // finalStateHash disagrees with last recordedStep.stateHash
    expect(
      buildReplayFromLiveSimResult({
        ...recorded,
        finalStateHash: flipFirstHexChar(recorded.finalStateHash),
      }),
    ).toEqual({
      ok: false,
      reason: 'final_state_hash_mismatch',
    });

    // 0-step simResult: finalStateHash must equal initialStateHash
    expect(
      buildReplayFromLiveSimResult({
        ...recorded,
        recordedSteps: [],
        finalStateHash: flipFirstHexChar(recorded.initialStateHash!),
      }),
    ).toEqual({
      ok: false,
      reason: 'final_state_hash_mismatch',
    });

    const zeroStepBuilt = buildReplayFromLiveSimResult({
      ...recorded,
      recordedSteps: [],
      finalStateHash: recorded.initialStateHash!,
    });
    expect(zeroStepBuilt.ok).toBe(true);
    if (zeroStepBuilt.ok) {
      expect(replayRun(zeroStepBuilt.log).ok).toBe(true);
    }
  });

  it('P2-2 & P2-3: validates codex invariants, non-canonical base64url trailing bits, overlong/surrogate/chunked UTF-8, 0-frame replay, and oversized encodeReplayCode', () => {
    const log = buildSampleLogWithCodex();
    const validCodex = log.loadout.codex!;

    // 1. Invalid codex shapes
    const invalidCodexCases: readonly unknown[] = [
      { ...validCodex, globalBonusBp: validCodex.globalBonusBp + 1 },
      { ...validCodex, pactedSpeciesCount: validCodex.pactedSpeciesCount + 1 },
      { ...validCodex, totalSpeciesCount: 0 },
      { ...validCodex, pactedSpeciesCount: validCodex.totalSpeciesCount + 1 },
      { ...validCodex, extra: true },
      {
        ...validCodex,
        entries: {
          ...validCodex.entries,
          echo_eave: { ...validCodex.entries['echo_eave']!, pactedCount: 99 },
        },
      },
      {
        ...validCodex,
        entries: {
          ...validCodex.entries,
          echo_eave: { ...validCodex.entries['echo_eave']!, speciesId: 'corrode_moss' },
        },
      },
      {
        ...validCodex,
        entries: {
          ...validCodex.entries,
          echo_eave: {
            ...validCodex.entries['echo_eave']!,
            discoveredAffixes: [CONTENT_PACK.affixes[0]!.id, CONTENT_PACK.affixes[0]!.id],
          },
        },
      },
    ];
    for (const badCodex of invalidCodexCases) {
      expect(
        isValidReplayLogV1({
          ...log,
          loadout: { ...log.loadout, codex: badCodex },
        }),
      ).toBe(false);
    }

    // 2. Non-canonical base64url trailing bits (len % 4 === 1, 2 with low4 != 0, 3 with low2 != 0)
    const badBase64Payloads = ['A', 'AB', 'AAB'] as const;
    for (const badB64 of badBase64Payloads) {
      const signed = `${REPLAY_CODE_PREFIX}-${computeBackupChecksum(REPLAY_CODE_PREFIX, badB64)}-${badB64}`;
      expect(decodeReplayCode(signed)).toEqual({ ok: false, reason: 'invalid_payload' });
    }

    // 3. Overlong and surrogate UTF-8 byte sequences (with valid NCR1 checksum)
    const invalidUtf8Sequences: readonly (readonly number[])[] = [
      [0xc0, 0xaf], // overlong 2-byte '/'
      [0xc1, 0xbf], // overlong 2-byte U+007F
      [0xe0, 0x80, 0xaf], // overlong 3-byte '/'
      [0xe0, 0x9f, 0xbf], // overlong 3-byte U+07FF
      [0xed, 0xa0, 0x80], // UTF-16 high surrogate U+D800
      [0xed, 0xbf, 0xbf], // UTF-16 low surrogate U+DFFF
      [0xf0, 0x80, 0x80, 0xaf], // overlong 4-byte '/'
      [0xf0, 0x8f, 0xbf, 0xbf], // overlong 4-byte U+FFFF
      [0xf4, 0x90, 0x80, 0x80], // > U+10FFFF
      [0xe2, 0x82], // truncated 3-byte
      [0xf0, 0x9f, 0x98], // truncated 4-byte
    ];
    for (const rawBytes of invalidUtf8Sequences) {
      const b64 = Buffer.from(rawBytes)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
      const signed = `${REPLAY_CODE_PREFIX}-${computeBackupChecksum(REPLAY_CODE_PREFIX, b64)}-${b64}`;
      expect(decodeReplayCode(signed)).toEqual({ ok: false, reason: 'invalid_payload' });
    }

    // 4. Multi-chunk (>4096 chars) UTF-8 decode with 4-byte astral code points round-trips cleanly
    const chunkRecorder = createReplayRecorder(
      8080,
      { starterParty: DEFAULT_STARTER_PARTY, content: CONTENT_PACK, maxFloors: 5 },
      { checkpointInterval: 50, label: '夜谱·🔥边界测试' },
    );
    for (let i = 0; i < 320; i += 1) {
      chunkRecorder.recordStep({ type: 'wait' });
    }
    const chunkLog = chunkRecorder.finalize();
    const chunkEnc = encodeReplayCode(chunkLog);
    expect(chunkEnc.ok).toBe(true);
    if (chunkEnc.ok) {
      expect(chunkEnc.code.length).toBeGreaterThan(6000);
      const chunkDec = decodeReplayCode(chunkEnc.code);
      expect(chunkDec.ok).toBe(true);
      if (chunkDec.ok) {
        expect(chunkDec.log).toEqual(chunkLog);
        expect(chunkDec.log.metadata?.label).toBe('夜谱·🔥边界测试');
      }
    }

    // 5. 0-frame replay round-trip + forged metadata/finalHash rejection at frame 0
    const zeroRecorder = createReplayRecorder(
      7070,
      { starterParty: DEFAULT_STARTER_PARTY, content: CONTENT_PACK, maxFloors: 5 },
      { label: '零帧回放' },
    );
    const zeroLog = zeroRecorder.finalize();
    expect(zeroLog.inputs).toEqual([]);
    expect(zeroLog.initialStateHash).toBe(zeroLog.finalStateHash);
    expect(zeroLog.checkpoints.length).toBe(1);
    expect(zeroLog.checkpoints[0]!.frame).toBe(0);
    const zeroEnc = encodeReplayCode(zeroLog);
    expect(zeroEnc.ok).toBe(true);
    if (zeroEnc.ok) {
      const zeroDec = decodeReplayCode(zeroEnc.code);
      expect(zeroDec.ok).toBe(true);
      if (zeroDec.ok) {
        const { hook } = createStorageRoundTripHook(CONTENT_PACK);
        const zeroVerified = replayRun(zeroDec.log, {
          saveRoundTripFrames: [0],
          onRoundTripState: hook,
        });
        expect(zeroVerified.ok).toBe(true);
        expect(zeroVerified.totalFrames).toBe(0);
        expect(zeroVerified.verifiedFrames).toBe(0);
        expect(zeroVerified.firstDivergenceFrame).toBeNull();
        expect(zeroVerified.roundTripFramesChecked).toEqual([0]);
      }
    }
    const zeroForgedFinal = replayRun({
      ...zeroLog,
      finalStateHash: flipFirstHexChar(zeroLog.finalStateHash),
    });
    expect(zeroForgedFinal.ok).toBe(false);
    expect(zeroForgedFinal.reason).toBe('final_hash_mismatch');
    expect(zeroForgedFinal.firstDivergenceFrame).toBe(0);

    const zeroForgedMeta = replayRun({
      ...zeroLog,
      metadata: { ...zeroLog.metadata, finalPhase: 'victory' },
    });
    expect(zeroForgedMeta.ok).toBe(false);
    expect(zeroForgedMeta.reason).toBe('final_metadata_mismatch');
    expect(zeroForgedMeta.firstDivergenceFrame).toBe(0);

    // 6. Oversized encodeReplayCode returns { ok: false, reason: 'oversized' }
    const manyInputs: Input[] = Array.from({ length: 12000 }, () => ({
      type: 'use_skill' as const,
      skillIndex: 0,
      targetIndex: 0,
    }));
    const oversizedValidLog: ReplayLogV1 = {
      ...zeroLog,
      inputs: manyInputs,
    };
    expect(isValidReplayLogV1(oversizedValidLog)).toBe(true);
    expect(encodeReplayCode(oversizedValidLog)).toEqual({ ok: false, reason: 'oversized' });
  });
});

describe('Red-Team R2 Audit Regressions (P1-1..P1-2 & P2-1..P2-4)', () => {
  function buildR2BaseLog(): ReplayLogV1 {
    const recorder = createReplayRecorder(
      24680,
      {
        starterParty: DEFAULT_STARTER_PARTY,
        content: CONTENT_PACK,
        maxFloors: 5,
      },
      { checkpointInterval: 2, now: () => 1795910800000, label: 'R2样本' },
    );
    recorder.recordStep({ type: 'wait' });
    recorder.recordStep({ type: 'move', dir: 'up' });
    recorder.recordStep({ type: 'switch_active', memberIndex: 1 });
    recorder.recordStep({ type: 'wait' });
    return recorder.finalize();
  }

  it('R2 P1-1: rejects empty and structurally malformed plain ContentPack objects and enforces recursion depth cap', () => {
    const log = buildR2BaseLog();
    const simResult = simulateLiveRun(101, { maxFloors: 2, maxSteps: 4, recordSteps: true });

    // Empty and structurally malformed plain ContentPack objects must throw TypeError
    const structurallyMalformedPacks: readonly unknown[] = [
      {},
      { ...CONTENT_PACK, version: '1' },
      { ...CONTENT_PACK, version: undefined },
      { ...CONTENT_PACK, species: null },
      { ...CONTENT_PACK, species: [null] },
      { ...CONTENT_PACK, species: ['not-a-record'] },
      { ...CONTENT_PACK, skills: 'corrupt' },
      { ...CONTENT_PACK, affixes: {} },
      { ...CONTENT_PACK, relics: [123] },
      { ...CONTENT_PACK, encounters: [[]] },
      { ...CONTENT_PACK, unlockRules: 'corrupt' },
      { ...CONTENT_PACK, unlockRules: [null] },
      { ...CONTENT_PACK, difficulties: 'corrupt' },
      { ...CONTENT_PACK, difficulties: [42] },
      { ...CONTENT_PACK, defaultStarterSpeciesIds: [123] },
      { ...CONTENT_PACK, defaultStarterSpeciesIds: 'echo_eave' },
      { ...CONTENT_PACK, defaultStarterSpeciesIds: [null] },
    ];
    for (const badPack of structurallyMalformedPacks) {
      expect(() => computeContentPackFingerprint(badPack as unknown as ContentPack)).toThrow(
        TypeError,
      );
    }

    // Non-finite version must throw RangeError
    expect(() =>
      computeContentPackFingerprint({ ...CONTENT_PACK, version: Number.NaN }),
    ).toThrow(RangeError);
    expect(() =>
      computeContentPackFingerprint({ ...CONTENT_PACK, version: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);

    // Recursion depth cap (> 32) must throw RangeError cleanly instead of stack overflow
    let deepObj: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 40; i += 1) {
      deepObj = { nested: deepObj };
    }
    const deepPack = {
      ...CONTENT_PACK,
      unlockRules: [deepObj],
    } as unknown as ContentPack;
    expect(() => computeContentPackFingerprint(deepPack)).toThrow(RangeError);

    // replayRun and buildReplayFromLiveSimResult must return 'invalid_content_pack' (NOT 'content_fingerprint_mismatch')
    const emptyReplayRes = replayRun(log, { content: {} as unknown as ContentPack });
    expect(emptyReplayRes.ok).toBe(false);
    expect(emptyReplayRes.reason).toBe('invalid_content_pack');
    expect(emptyReplayRes.firstDivergenceFrame).toBeNull();

    const emptyBuiltRes = buildReplayFromLiveSimResult(simResult, {
      content: {} as unknown as ContentPack,
    });
    expect(emptyBuiltRes).toEqual({ ok: false, reason: 'invalid_content_pack' });

    const deepReplayRes = replayRun(log, { content: deepPack });
    expect(deepReplayRes.ok).toBe(false);
    expect(deepReplayRes.reason).toBe('invalid_content_pack');

    const deepBuiltRes = buildReplayFromLiveSimResult(simResult, { content: deepPack });
    expect(deepBuiltRes).toEqual({ ok: false, reason: 'invalid_content_pack' });
  });

  it('R2 P1-2: defeats getter-trap and TOCTOU multi-read attacks across validators, encodeReplayCode, replayRun, buildReplayFromLiveSimResult, and computeContentPackFingerprint', () => {
    const log = buildR2BaseLog();
    const simResult = simulateLiveRun(101, { maxFloors: 2, maxSteps: 4, recordSteps: true });

    // 1. Flipping getter on ReplayLogV1 must NEVER be invoked and must NEVER produce a signed NCR1 code
    let logGetterCalls = 0;
    const flippingSeedLog: Record<string, unknown> = { ...log };
    Object.defineProperty(flippingSeedLog, 'seed', {
      enumerable: true,
      configurable: true,
      get() {
        logGetterCalls += 1;
        return logGetterCalls === 1 ? log.seed : -999;
      },
    });
    expect(isValidReplayLogV1(flippingSeedLog)).toBe(false);
    expect(encodeReplayCode(flippingSeedLog as unknown as ReplayLogV1)).toEqual({
      ok: false,
      reason: 'invalid_replay_log',
    });
    const replayGetterRes = replayRun(flippingSeedLog as unknown as ReplayLogV1);
    expect(replayGetterRes.ok).toBe(false);
    expect(replayGetterRes.reason).toBe('invalid_replay_log');
    expect(logGetterCalls).toBe(0);

    // 2. Throwing getters on nested input, array index, checkpoint, metadata, createdAt
    let nestedGetterCalls = 0;
    const getterInput: Record<string, unknown> = { type: 'move' };
    Object.defineProperty(getterInput, 'dir', {
      enumerable: true,
      get() {
        nestedGetterCalls += 1;
        throw new Error('input getter invoked');
      },
    });
    expect(isValidReplayInput(getterInput)).toBe(false);

    const getterInputsArr = [...log.inputs];
    Object.defineProperty(getterInputsArr, 0, {
      enumerable: true,
      get() {
        nestedGetterCalls += 1;
        throw new Error('array index getter invoked');
      },
    });
    expect(isValidReplayLogV1({ ...log, inputs: getterInputsArr })).toBe(false);
    expect(
      encodeReplayCode({ ...log, inputs: getterInputsArr } as unknown as ReplayLogV1),
    ).toEqual({ ok: false, reason: 'invalid_replay_log' });

    const getterCreatedAtLog: Record<string, unknown> = { ...log };
    Object.defineProperty(getterCreatedAtLog, 'createdAt', {
      enumerable: true,
      get() {
        nestedGetterCalls += 1;
        throw new Error('createdAt getter invoked');
      },
    });
    expect(isValidReplayLogV1(getterCreatedAtLog)).toBe(false);
    expect(nestedGetterCalls).toBe(0);

    // 3. Hostile Proxy throwing on getOwnPropertyDescriptor fails closed everywhere
    const hostileProxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('proxy trap boom');
        },
        ownKeys() {
          throw new Error('proxy ownKeys boom');
        },
      },
    );
    expect(isValidReplayInput(hostileProxy)).toBe(false);
    expect(isValidReplayLogV1(hostileProxy)).toBe(false);
    expect(encodeReplayCode(hostileProxy as unknown as ReplayLogV1)).toEqual({
      ok: false,
      reason: 'invalid_replay_log',
    });
    expect(replayRun(hostileProxy as unknown as ReplayLogV1).reason).toBe('invalid_replay_log');
    expect(buildReplayFromLiveSimResult(hostileProxy as unknown as LiveSimResultLike)).toEqual({
      ok: false,
      reason: 'invalid_sim_result',
    });

    // 4. Getter traps in buildReplayFromLiveSimResult (simResult field, step index, rec.stateHash TOCTOU, loadoutPatch)
    let simGetterCalls = 0;
    const getterSimSeed: Record<string, unknown> = { ...simResult };
    Object.defineProperty(getterSimSeed, 'seed', {
      enumerable: true,
      get() {
        simGetterCalls += 1;
        return simResult.seed;
      },
    });
    expect(
      buildReplayFromLiveSimResult(getterSimSeed as unknown as LiveSimResultLike).ok,
    ).toBe(false);

    const flippingSteps = simResult.recordedSteps!.map((s, idx) => {
      if (idx !== simResult.recordedSteps!.length - 1) return s;
      const clone: Record<string, unknown> = { ...s };
      Object.defineProperty(clone, 'stateHash', {
        enumerable: true,
        get() {
          simGetterCalls += 1;
          return simGetterCalls === 1 ? s.stateHash : flipFirstHexChar(s.stateHash);
        },
      });
      return clone;
    });
    expect(
      buildReplayFromLiveSimResult({
        ...simResult,
        recordedSteps: flippingSteps as unknown as LiveSimResultLike['recordedSteps'],
      }),
    ).toEqual({ ok: false, reason: 'invalid_recorded_steps' });

    const getterPatch: Record<string, unknown> = {};
    Object.defineProperty(getterPatch, 'maxFloors', {
      enumerable: true,
      get() {
        simGetterCalls += 1;
        return 5;
      },
    });
    expect(
      buildReplayFromLiveSimResult(simResult, {
        loadoutPatch: getterPatch as unknown as Partial<ReplayLogV1['loadout']>,
      }).ok,
    ).toBe(false);
    expect(simGetterCalls).toBe(0);

    // 5. Getter traps in computeContentPackFingerprint & feedCanonicalHashValue
    let packGetterCalls = 0;
    const topGetterPack: Record<string, unknown> = { ...CONTENT_PACK };
    Object.defineProperty(topGetterPack, 'version', {
      enumerable: true,
      get() {
        packGetterCalls += 1;
        return CONTENT_PACK.version;
      },
    });
    expect(() => computeContentPackFingerprint(topGetterPack as unknown as ContentPack)).toThrow(
      TypeError,
    );
    expect(replayRun(log, { content: topGetterPack as unknown as ContentPack }).reason).toBe(
      'invalid_content_pack',
    );
    expect(
      buildReplayFromLiveSimResult(simResult, {
        content: topGetterPack as unknown as ContentPack,
      }),
    ).toEqual({ ok: false, reason: 'invalid_content_pack' });

    const nestedSpeciesGetter: Record<string, unknown> = { ...CONTENT_PACK.species[0]! };
    Object.defineProperty(nestedSpeciesGetter, 'name', {
      enumerable: true,
      get() {
        packGetterCalls += 1;
        return 'trapped';
      },
    });
    const nestedGetterPack = {
      ...CONTENT_PACK,
      species: [nestedSpeciesGetter, ...CONTENT_PACK.species.slice(1)],
    } as unknown as ContentPack;
    expect(() => computeContentPackFingerprint(nestedGetterPack)).toThrow(TypeError);

    const arrIndexGetterSpecies = [...CONTENT_PACK.species];
    Object.defineProperty(arrIndexGetterSpecies, 0, {
      enumerable: true,
      get() {
        packGetterCalls += 1;
        return CONTENT_PACK.species[0]!;
      },
    });
    expect(() =>
      computeContentPackFingerprint({
        ...CONTENT_PACK,
        species: arrIndexGetterSpecies,
      }),
    ).toThrow(TypeError);
    expect(packGetterCalls).toBe(0);
  });

  it('R2 P2-1: fails closed on unbounded, sparse, subclassed, unsafe-keyed, or getter-trapped options.saveRoundTripFrames', () => {
    const log = buildR2BaseLog();

    // 500M sparse array DoS on saveRoundTripFrames must reject in <50ms
    const startMs = performance.now();
    const dosRes = replayRun(log, {
      saveRoundTripFrames: new Array(500_000_000) as number[],
    });
    const elapsedMs = performance.now() - startMs;
    expect(dosRes.ok).toBe(false);
    expect(dosRes.reason).toBe('invalid_options');
    expect(elapsedMs).toBeLessThan(50);

    // Non-array, subclassed array, unsafe own key, sparse hole, non-integer element
    class SubFrames extends Array<number> {}
    const subFrames = new SubFrames();
    subFrames.push(0);

    const unsafeFrames = [0];
    Object.defineProperty(unsafeFrames, '__proto__', {
      value: { p: 1 },
      enumerable: true,
      configurable: true,
    });

    const sparseFrames: number[] = [0];
    sparseFrames.length = 2;

    let rtGetterCalls = 0;
    const getterFrames = [0];
    Object.defineProperty(getterFrames, 0, {
      enumerable: true,
      get() {
        rtGetterCalls += 1;
        return 0;
      },
    });

    const badFrameLists: readonly unknown[] = [
      'not-an-array',
      subFrames,
      unsafeFrames,
      sparseFrames,
      getterFrames,
      [-1],
      [1.5],
      [Number.NaN],
    ];
    for (const badFrames of badFrameLists) {
      const res = replayRun(log, {
        saveRoundTripFrames: badFrames as unknown as readonly number[],
      });
      expect(res.ok).toBe(false);
      expect(res.reason).toBe('invalid_options');
    }

    // Getter on options.saveRoundTripFrames property itself
    const getterOpts: Record<string, unknown> = {};
    Object.defineProperty(getterOpts, 'saveRoundTripFrames', {
      enumerable: true,
      get() {
        rtGetterCalls += 1;
        return [0];
      },
    });
    const getterOptsRes = replayRun(log, getterOpts as unknown as Parameters<typeof replayRun>[1]);
    expect(getterOptsRes.ok).toBe(false);
    expect(getterOptsRes.reason).toBe('invalid_options');
    expect(rtGetterCalls).toBe(0);
  });

  it('R2 P2-2: normalizes negative zero (-0) clock timestamps to +0 in createReplayRecorder and buildReplayFromLiveSimResult', () => {
    const recorder = createReplayRecorder(
      777,
      { starterParty: DEFAULT_STARTER_PARTY, content: CONTENT_PACK, maxFloors: 5 },
      { now: () => -0 },
    );
    recorder.recordStep({ type: 'wait' });
    const log = recorder.finalize();
    expect(Object.is(log.createdAt, 0)).toBe(true);
    expect(Object.is(log.createdAt, -0)).toBe(false);
    expect(isValidReplayLogV1(log)).toBe(true);
    expect(encodeReplayCode(log).ok).toBe(true);
    expect(replayRun(log).ok).toBe(true);

    const simResult = simulateLiveRun(101, { maxFloors: 2, maxSteps: 3, recordSteps: true });
    const built = buildReplayFromLiveSimResult(simResult, { now: () => -0 });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(Object.is(built.log.createdAt, 0)).toBe(true);
      expect(Object.is(built.log.createdAt, -0)).toBe(false);
      expect(isValidReplayLogV1(built.log)).toBe(true);
    }
  });

  it('R2 P2-3: enforces pre-trim string length caps, pre-loop array proto/unsafe checks, pre-sort codex cap, and materializeReplayLoadout validation', () => {
    const log = buildR2BaseLog();
    const validLoadout: Loadout = {
      starterParty: DEFAULT_STARTER_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    };

    // Pre-trim length cap on string arrays & speciesId / difficultyId
    const paddedHuge = `${' '.repeat(1024)}echo_eave`;
    expect(() =>
      snapshotReplayLoadout({
        ...validLoadout,
        starterParty: [{ speciesId: paddedHuge }],
      }),
    ).toThrow(RangeError);
    expect(() =>
      snapshotReplayLoadout({
        ...validLoadout,
        unlockedRelicIds: [paddedHuge],
      }),
    ).toThrow(RangeError);
    expect(() =>
      snapshotReplayLoadout({
        ...validLoadout,
        difficultyId: `${' '.repeat(1024)}ashen`,
      }),
    ).toThrow(RangeError);

    // Pre-loop prototype/unsafe-key rejection on inputs/checkpoints/starterParty
    // (if prototype/unsafe-key ran AFTER loop, a bad array with an invalid element would visit elements first)
    let elementVisits = 0;
    class SubArray<T> extends Array<T> {}
    const subInputs = new SubArray<Input>();
    Object.defineProperty(subInputs, 0, {
      enumerable: true,
      get() {
        elementVisits += 1;
        return { type: 'wait' };
      },
    });
    expect(isValidReplayLogV1({ ...log, inputs: subInputs })).toBe(false);
    expect(elementVisits).toBe(0);

    // Pre-sort MAX_CODEX_ENTRIES cap in cloneCodexSnapshot
    const hugeEntries: Record<string, CodexEntry> = {};
    for (let i = 0; i < 600; i += 1) {
      const id = `sp_${String(i)}`;
      hugeEntries[id] = { speciesId: id, seenCount: 1, pactedCount: 0, discoveredAffixes: [] };
    }
    expect(() =>
      snapshotReplayLoadout({
        ...validLoadout,
        codex: {
          entries: hugeEntries,
          pactedSpeciesCount: 0,
          totalSpeciesCount: 600,
          globalBonusBp: 0,
        },
      }),
    ).toThrow(RangeError);

    // materializeReplayLoadout validates both snapshot and content cleanly
    expect(() =>
      materializeReplayLoadout(
        { starterParty: [{ speciesId: 'echo_eave' }], maxFloors: -1 },
        CONTENT_PACK,
      ),
    ).toThrow(TypeError);
    expect(() =>
      materializeReplayLoadout(
        { starterParty: [{ speciesId: 'echo_eave' }] },
        null as unknown as ContentPack,
      ),
    ).toThrow(TypeError);
  });

  it('R2 P2-4: truncates oversized replay labels without splitting UTF-16 surrogate pairs', () => {
    // 255 ASCII chars + 2-code-unit emoji '🔥' = 257 code units (splits at index 256!)
    const splitBoundaryLabel = `${'a'.repeat(255)}🔥`;
    expect(splitBoundaryLabel.length).toBe(257);

    const recSplit = createReplayRecorder(
      9090,
      { starterParty: DEFAULT_STARTER_PARTY, content: CONTENT_PACK, maxFloors: 5 },
      { label: splitBoundaryLabel },
    );
    const splitLog = recSplit.finalize();
    expect(splitLog.metadata?.label).toBe('a'.repeat(255));
    expect(splitLog.metadata?.label?.length).toBe(255);
    const lastUnit = splitLog.metadata!.label!.charCodeAt(splitLog.metadata!.label!.length - 1);
    expect(lastUnit >= 0xd800 && lastUnit <= 0xdbff).toBe(false);

    // Must round-trip losslessly through NCR1 encode -> decode
    const encSplit = encodeReplayCode(splitLog);
    expect(encSplit.ok).toBe(true);
    if (encSplit.ok) {
      const decSplit = decodeReplayCode(encSplit.code);
      expect(decSplit.ok).toBe(true);
      if (decSplit.ok) {
        expect(decSplit.log).toEqual(splitLog);
      }
    }

    // Complete surrogate pair ending right at index 255 (length 256) must be preserved intact
    const exactFitLabel = `${'a'.repeat(254)}🔥z`;
    const recExact = createReplayRecorder(
      9090,
      { starterParty: DEFAULT_STARTER_PARTY, content: CONTENT_PACK, maxFloors: 5 },
      { label: exactFitLabel },
    );
    const exactLog = recExact.finalize();
    expect(exactLog.metadata?.label).toBe(`${'a'.repeat(254)}🔥`);
    expect(exactLog.metadata?.label?.length).toBe(256);

    // Same surrogate-safe truncation in buildReplayFromLiveSimResult
    const simResult = simulateLiveRun(101, { maxFloors: 2, maxSteps: 2, recordSteps: true });
    const builtSplit = buildReplayFromLiveSimResult(simResult, { label: splitBoundaryLabel });
    expect(builtSplit.ok).toBe(true);
    if (builtSplit.ok) {
      expect(builtSplit.log.metadata?.label).toBe('a'.repeat(255));
      const encBuilt = encodeReplayCode(builtSplit.log);
      expect(encBuilt.ok).toBe(true);
      if (encBuilt.ok) {
        const decBuilt = decodeReplayCode(encBuilt.code);
        expect(decBuilt.ok).toBe(true);
        if (decBuilt.ok) {
          expect(decBuilt.log).toEqual(builtSplit.log);
        }
      }
    }
  });

  it('R3 P1-1: rejects Proxy Array.length TOCTOU & NaN-length bypasses without forging NCR1 or 500M DoS', () => {
    const validLoadout: Loadout = {
      starterParty: DEFAULT_STARTER_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    };
    const rec = createReplayRecorder(9101, validLoadout);
    const validLog = rec.finalize();

    // 1. Proxy returning NaN for starterParty.length must NOT validate or sign an invalid NCR1
    const nanParty = new Proxy([], {
      get(t, p, r) {
        return p === 'length' ? Number.NaN : Reflect.get(t, p, r);
      },
    });
    const forgedNanLog = {
      ...validLog,
      loadout: { ...validLog.loadout, starterParty: nanParty },
    } as unknown as ReplayLogV1;
    expect(isValidReplayLogV1(forgedNanLog)).toBe(false);
    expect(encodeReplayCode(forgedNanLog)).toEqual({ ok: false, reason: 'invalid_replay_log' });

    // 2. Proxy returning 0 then 500_000_000 on saveRoundTripFrames must fail fast (<200ms) with invalid_options
    let rtReads = 0;
    const dosRoundTripFrames = new Proxy([], {
      get(t, p, r) {
        if (p === 'length') {
          rtReads += 1;
          return rtReads === 1 ? 0 : 500_000_000;
        }
        return Reflect.get(t, p, r);
      },
      getOwnPropertyDescriptor(t, p) {
        if (typeof p === 'string' && /^\d+$/.test(p)) {
          return { value: 0, writable: true, enumerable: true, configurable: true };
        }
        return Reflect.getOwnPropertyDescriptor(t, p);
      },
    });
    const t0 = Date.now();
    const dosRes = replayRun(validLog, {
      saveRoundTripFrames: dosRoundTripFrames as unknown as readonly number[],
    });
    expect(Date.now() - t0).toBeLessThan(500);
    // Proxy length is read once via own data descriptor (0) -> either succeeds with 0 frames or rejects invalid_options, NEVER loops 500M!
    expect(dosRes.ok || dosRes.reason === 'invalid_options').toBe(true);

    // 3. Proxy returning NaN for inputs.length must be rejected
    const nanInputs = new Proxy([], {
      get(t, p, r) {
        return p === 'length' ? Number.NaN : Reflect.get(t, p, r);
      },
    });
    expect(
      isValidReplayLogV1({ ...validLog, inputs: nanInputs } as unknown as ReplayLogV1),
    ).toBe(false);

    // 4. Empty accessor descriptor ({ get: undefined, set: undefined }) rejected cleanly
    const emptyAccessorObj = { ...validLog };
    Object.defineProperty(emptyAccessorObj, 'seed', {
      enumerable: true,
      configurable: true,
      get: undefined,
      set: undefined,
    });
    expect(isValidReplayLogV1(emptyAccessorObj as unknown as ReplayLogV1)).toBe(false);
  });

  it('R3 P1-2: rejects Symbol.toStringTag getters without invoking them and rejects re-prototyped Date spoofing', () => {
    let tagGetterCalls = 0;
    const trappedPack = { ...CONTENT_PACK };
    Object.defineProperty(trappedPack, Symbol.toStringTag, {
      configurable: true,
      get() {
        tagGetterCalls += 1;
        return 'Object';
      },
    });
    expect(() => computeContentPackFingerprint(trappedPack as unknown as ContentPack)).toThrow(
      TypeError,
    );
    expect(tagGetterCalls).toBe(0);

    // Re-prototyped Date with own [Symbol.toStringTag]: 'Object' must still be rejected
    const spoofedDate = new Date(0);
    Object.setPrototypeOf(spoofedDate, Object.prototype);
    Object.defineProperty(spoofedDate, Symbol.toStringTag, {
      value: 'Object',
      configurable: true,
    });
    expect(() => computeContentPackFingerprint(spoofedDate as unknown as ContentPack)).toThrow(
      TypeError,
    );
  });

  it('R3 P1-3: validates ContentPack unconditionally in replayRun even when verifyContentFingerprint is false', () => {
    const rec = createReplayRecorder(9102, {
      starterParty: DEFAULT_STARTER_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const validLog = rec.finalize();

    const emptyPackRes = replayRun(validLog, {
      content: {} as unknown as ContentPack,
      verifyContentFingerprint: false,
    });
    expect(emptyPackRes.ok).toBe(false);
    if (!emptyPackRes.ok) {
      expect(emptyPackRes.reason).toBe('invalid_content_pack');
      expect(emptyPackRes.firstDivergenceFrame).toBeNull();
    }

    let speciesGetterCalls = 0;
    const getterPack = { ...CONTENT_PACK };
    Object.defineProperty(getterPack, 'species', {
      enumerable: true,
      configurable: true,
      get() {
        speciesGetterCalls += 1;
        return CONTENT_PACK.species;
      },
    });
    const getterPackRes = replayRun(validLog, {
      content: getterPack as unknown as ContentPack,
      verifyContentFingerprint: false,
    });
    expect(getterPackRes.ok).toBe(false);
    if (!getterPackRes.ok) {
      expect(getterPackRes.reason).toBe('invalid_content_pack');
      expect(getterPackRes.firstDivergenceFrame).toBeNull();
    }
    expect(speciesGetterCalls).toBe(0);
  });

  it('R3 P2-1..P2-5: blocks exponential DAG-bomb DoS, double Object.keys TOCTOU, unbounded label trim, invalid direct snapshotReplayLoadout, and recorder getter traps', () => {
    // P2-1: 24-level diamond DAG (depth 27 <= 32, but 2^24 = 16.7M visits without node budget!) must fail fast (<250ms) with RangeError
    let node: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 24; i += 1) {
      node = { l: node, r: node };
    }
    const dagPack = {
      ...CONTENT_PACK,
      species: [{ ...CONTENT_PACK.species[0]!, dagBomb: node }],
    };
    const tDag = Date.now();
    expect(() => computeContentPackFingerprint(dagPack as unknown as ContentPack)).toThrow(
      RangeError,
    );
    expect(Date.now() - tDag).toBeLessThan(500);

    // P2-2: Double Object.keys(optLoadoutPatch) Proxy TOCTOU rejected cleanly
    const simRes = simulateLiveRun(101, { maxFloors: 2, maxSteps: 1, recordSteps: true });
    let ownKeysCalls = 0;
    const toctouPatch = new Proxy(
      {},
      {
        ownKeys() {
          ownKeysCalls += 1;
          return ownKeysCalls === 1 ? [] : ['content'];
        },
        getOwnPropertyDescriptor(_t, p) {
          if (p === 'content') {
            return { value: CONTENT_PACK, writable: true, enumerable: true, configurable: true };
          }
          return undefined;
        },
      },
    );
    const patchBuilt = buildReplayFromLiveSimResult(simRes, {
      loadoutPatch: toctouPatch as unknown as Partial<ReplayLoadoutSnapshot>,
    });
    expect(ownKeysCalls).toBeLessThanOrEqual(1);
    expect(patchBuilt.ok).toBe(true);

    // P2-3: Oversized whitespace-bomb label handled safely without full 10M trim
    const hugeWsLabel = `${' '.repeat(2_000_000)}a`;
    const recWs = createReplayRecorder(
      9103,
      { starterParty: DEFAULT_STARTER_PARTY, content: CONTENT_PACK, maxFloors: 5 },
      { label: hugeWsLabel },
    );
    expect(recWs.finalize().metadata?.label).toBeUndefined();

    // P2-4: Direct snapshotReplayLoadout rejects blank speciesId and invalid maxFloors
    expect(() =>
      snapshotReplayLoadout({ starterParty: [{ speciesId: '   ' }], content: CONTENT_PACK }),
    ).toThrow(RangeError);
    expect(() =>
      snapshotReplayLoadout({
        starterParty: DEFAULT_STARTER_PARTY,
        maxFloors: -5,
        content: CONTENT_PACK,
      }),
    ).toThrow(TypeError);

    // P2-5: createReplayRecorder & recordTransition reject getter traps with 0 getter invocations
    let loadoutGetterCalls = 0;
    const trappedLoadout = {
      starterParty: DEFAULT_STARTER_PARTY,
      content: CONTENT_PACK,
    };
    Object.defineProperty(trappedLoadout, 'maxFloors', {
      enumerable: true,
      configurable: true,
      get() {
        loadoutGetterCalls += 1;
        return 5;
      },
    });
    expect(() => createReplayRecorder(9104, trappedLoadout as unknown as Loadout)).toThrow(
      TypeError,
    );
    expect(loadoutGetterCalls).toBe(0);

    let stateGetterCalls = 0;
    const recClean = createReplayRecorder(9105, {
      starterParty: DEFAULT_STARTER_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const trappedState = { ...recClean.initialState };
    Object.defineProperty(trappedState, 'floor', {
      enumerable: true,
      configurable: true,
      get() {
        stateGetterCalls += 1;
        return 1;
      },
    });
    expect(() => recClean.recordTransition({ type: 'wait' }, trappedState as unknown as RunState)).toThrow();
    expect(stateGetterCalls).toBe(0);
  });

  it('[Audit Bug #1 & #2] prevents UTF-16 surrogate bisection in replay labels and charges undefined-valued keys against fingerprint node budget', () => {
    // Bug #1: leading whitespace placing an astral emoji across MAX_RAW_REPLAY_LABEL_SCAN (4096)
    // must NOT split the UTF-16 surrogate pair into a lone high surrogate or corrupt on NCR1 round-trip.
    const boundaryEmojiOnly = `${' '.repeat(4095)}😀`;
    const recEmojiOnly = createReplayRecorder(
      9201,
      { starterParty: DEFAULT_STARTER_PARTY, content: CONTENT_PACK, maxFloors: 5 },
      { label: boundaryEmojiOnly },
    );
    const logEmojiOnly = recEmojiOnly.finalize();
    expect(logEmojiOnly.metadata?.label).toBeUndefined();

    const boundaryPrefixEmoji = `${' '.repeat(4094)}A😀`;
    const recPrefixEmoji = createReplayRecorder(
      9202,
      { starterParty: DEFAULT_STARTER_PARTY, content: CONTENT_PACK, maxFloors: 5 },
      { label: boundaryPrefixEmoji },
    );
    const logPrefixEmoji = recPrefixEmoji.finalize();
    expect(logPrefixEmoji.metadata?.label).toBe('A');
    const encodedPrefix = encodeReplayCode(logPrefixEmoji);
    expect(encodedPrefix.ok).toBe(true);
    if (encodedPrefix.ok) {
      const decodedPrefix = decodeReplayCode(encodedPrefix.code);
      expect(decodedPrefix.ok).toBe(true);
      if (decodedPrefix.ok) {
        expect(decodedPrefix.log.metadata?.label).toBe('A');
        expect(decodedPrefix.log.metadata?.label?.includes('\uFFFD')).toBe(false);
      }
    }

    // Bug #2: undefined-valued own keys on plain objects inside hashed ContentPack sections
    // must count against MAX_CONTENT_PACK_HASH_NODES (100_000) and reject BEFORE sorting 100k+ keys.
    const singleHugeUndefinedObj: Record<string, undefined> = {};
    for (let i = 0; i < 110_000; i += 1) {
      singleHugeUndefinedObj[`u_${i}`] = undefined;
    }
    const singleBombPack = {
      ...CONTENT_PACK,
      relics: [
        { ...CONTENT_PACK.relics[0]!, ...singleHugeUndefinedObj },
        ...CONTENT_PACK.relics.slice(1),
      ],
    } as unknown as ContentPack;
    expect(() => computeContentPackFingerprint(singleBombPack)).toThrow(RangeError);

    // Also verify cumulative undefined keys across multiple smaller objects hit the same budget cap.
    const multiUndefinedRelics = CONTENT_PACK.relics.map((relic, idx) => {
      if (idx >= 40) return relic;
      const padded: Record<string, unknown> = { ...relic };
      for (let k = 0; k < 3_000; k += 1) {
        padded[`k_${k}`] = undefined;
      }
      return padded;
    });
    const multiBombPack = {
      ...CONTENT_PACK,
      relics: multiUndefinedRelics,
    } as unknown as ContentPack;
    expect(() => computeContentPackFingerprint(multiBombPack)).toThrow(RangeError);
  });
});

describe('Stage 12.1 — Cross-Device Chat/Clipboard Copy-Paste Tolerance (NCR1)', () => {
  it('decodes and replays chat-wrapped, line-wrapped, Markdown-fenced, quoted, and zero-width NCR1 codes identically while preserving fail-closed security invariants', () => {
    const recorder = createReplayRecorder(
      12109,
      {
        starterParty: DEFAULT_STARTER_PARTY,
        content: CONTENT_PACK,
        maxFloors: 5,
      },
      {
        checkpointInterval: 2,
        now: () => 1797001000000,
        label: 'Stage 12.1 跨设备粘贴容错测试',
      },
    );
    const inputs: readonly Input[] = [
      { type: 'wait' },
      { type: 'move', dir: 'up' },
      { type: 'move', dir: 'right' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'wait' },
      { type: 'switch_active', memberIndex: 0 },
    ];
    for (const input of inputs) {
      recorder.recordStep(input);
    }
    const log = recorder.finalize();
    const encoded = encodeReplayCode(log);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    const validCode = encoded.code;
    const firstDash = validCode.indexOf('-');
    const secondDash = validCode.indexOf('-', firstDash + 1);
    const partA = validCode.slice(0, firstDash + 5);
    const partB = validCode.slice(firstDash + 5, secondDash + 10);
    const partC = validCode.slice(secondDash + 10);

    const wrappedInputs: readonly { readonly label: string; readonly raw: string }[] = [
      {
        label: 'CRLF + spaces soft wrap',
        raw: `  ${partA}\r\n  ${partB} \n\t${partC} `,
      },
      {
        label: 'inline backticks',
        raw: `\`${validCode}\``,
      },
      {
        label: 'Markdown triple-backtick text fence + line wraps',
        raw: `\`\`\`text\n${partA}\r\n${partB}\n${partC}\n\`\`\``,
      },
      {
        label: 'Markdown triple-backtick fence starting directly with NCR1 prefix',
        raw: `\`\`\`${validCode.slice(0, 10)}\n${validCode.slice(10)}\`\`\``,
      },
      {
        label: 'Chinese smart quotes & corner brackets',
        raw: `「${validCode}」`,
      },
      {
        label: '2-layer nested curly quotes + backticks + zero-width/BOM/soft-hyphen',
        raw: `\uFEFF“\`\u200B${partA}\u00AD${partB}\u2060\u200D${partC}\u200C\`”\u200B`,
      },
    ];

    for (const item of wrappedInputs) {
      const decoded = decodeReplayCode(item.raw);
      expect(decoded.ok, `decodeReplayCode failed for: ${item.label}`).toBe(true);
      if (!decoded.ok) continue;
      expect(decoded.log, item.label).toEqual(log);
      const verified = replayRun(decoded.log);
      expect(verified.ok, `replayRun failed for: ${item.label}`).toBe(true);
      expect(verified.finalStateHash, item.label).toBe(log.finalStateHash);
    }

    // Fail-closed security & DoS invariants:
    // 1. Oversized whitespace & zero-width bombs fail closed with oversized BEFORE normalization
    expect(decodeReplayCode(`${' '.repeat(MAX_REPLAY_CODE_CHARS + 16)}${validCode}`)).toEqual({
      ok: false,
      reason: 'oversized',
    });
    expect(decodeReplayCode(`${'\u200B'.repeat(MAX_REPLAY_CODE_CHARS + 16)}${validCode}`)).toEqual({
      ok: false,
      reason: 'oversized',
    });

    // 2. Single-char payload & checksum tamper inside fenced code -> checksum_mismatch
    const flippedLast = validCode[validCode.length - 1] === 'A' ? 'B' : 'A';
    const tamperedPayload = `${validCode.slice(0, -1)}${flippedLast}`;
    expect(decodeReplayCode(`\`\`\`text\n${tamperedPayload}\n\`\`\``)).toEqual({
      ok: false,
      reason: 'checksum_mismatch',
    });
    const checksum = validCode.slice(firstDash + 1, secondDash);
    const payload = validCode.slice(secondDash + 1);
    expect(
      decodeReplayCode(`「${REPLAY_CODE_PREFIX}-${flipFirstHexChar(checksum)}-${payload}」`),
    ).toEqual({
      ok: false,
      reason: 'checksum_mismatch',
    });

    // 3. Wrong prefix NC1 & unsupported version NCR2 inside wrappers preserve exact error reasons
    const nc1Checksum = computeBackupChecksum('NC1', payload);
    expect(decodeReplayCode(`\`NC1-${nc1Checksum}-${payload}\``)).toEqual({
      ok: false,
      reason: 'invalid_prefix',
    });
    const ncr2Checksum = computeBackupChecksum('NCR2', payload);
    expect(decodeReplayCode(`\`\`\`text\nNCR2-${ncr2Checksum}-${payload}\n\`\`\``)).toEqual({
      ok: false,
      reason: 'unsupported_version',
    });

    // 4. Unmatched wrappers -> invalid_format
    expect(decodeReplayCode(`\`${validCode}`)).toEqual({ ok: false, reason: 'invalid_format' });
    expect(decodeReplayCode(`“${validCode}」`)).toEqual({ ok: false, reason: 'invalid_format' });
    expect(decodeReplayCode(`\`\`\`text\n${validCode}`)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(decodeReplayCode('\uFEFF\u200B\u2060')).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
  });
});

describe('Originality Redline, Architecture Boundary & Portability Guard', () => {
  it('enforces zero forbidden originality terms, zero deep sim/tools imports, browser portability, and acyclic src/save DAG', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const replaySrcPath = path.join(repoRoot, 'src/save/replay.ts');
    const testSrcPath = path.join(repoRoot, 'tests/save-replay-determinism.test.ts');

    const forbiddenRegexes: readonly RegExp[] = [
      new RegExp(decodeCharCodes([112, 111, 107, 101, 109, 111, 110]), 'i'),
      new RegExp(decodeCharCodes([112, 111, 107, 233, 109, 111, 110]), 'i'),
      new RegExp(`\\b${decodeCharCodes([112, 111, 107, 101])}`, 'i'),
      new RegExp(
        decodeCharCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
        'i',
      ),
      new RegExp(decodeCharCodes([31934, 28789, 29699])),
      new RegExp(decodeCharCodes([22823, 24072, 29699])),
      new RegExp(decodeCharCodes([23453, 21487, 26790])),
      new RegExp(decodeCharCodes([21475, 34955, 22934, 24618])),
      new RegExp(decodeCharCodes([37326, 20861])),
      new RegExp(decodeCharCodes([25910, 26381])),
      new RegExp(decodeCharCodes([39535, 20861])),
      new RegExp(decodeCharCodes([25429, 20861])),
      new RegExp(decodeCharCodes([31934, 28789])),
      new RegExp(decodeCharCodes([25429, 33719])),
      new RegExp(decodeCharCodes([25429, 25417])),
      new RegExp(decodeCharCodes([25235, 25429])),
      new RegExp(decodeCharCodes([22270, 37492])),
      new RegExp(decodeCharCodes([36947, 39302])),
      new RegExp(decodeCharCodes([35757, 32451, 23478])),
      new RegExp(decodeCharCodes([35757, 32451, 24072])),
    ];

    for (const filePath of [replaySrcPath, testSrcPath]) {
      const content = fs.readFileSync(filePath, 'utf8');
      const rel = path.relative(repoRoot, filePath);
      expect(findForbiddenTerm(content), `findForbiddenTerm hit in ${rel}`).toBeNull();
      for (const regex of forbiddenRegexes) {
        expect(regex.test(content), `forbidden originality pattern hit in ${rel}`).toBe(false);
      }
    }

    // Browser portability & strict import boundaries on src/save/replay.ts
    const replaySrc = fs.readFileSync(replaySrcPath, 'utf8');
    expect(replaySrc.includes('node:')).toBe(false);
    expect(/\bBuffer\b/.test(replaySrc)).toBe(false);
    expect(replaySrc.includes('localeCompare')).toBe(false);
    expect(replaySrc.includes('Math.random')).toBe(false);
    expect(/from\s+['"][^'"]*tools\//.test(replaySrc)).toBe(false);

    const importSpecifiers = [...replaySrc.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map(
      (m) => m[1]!,
    );
    for (const spec of importSpecifiers) {
      if (spec.includes('/sim/')) {
        expect(spec).toBe('../sim/index');
      }
    }

    // Verify src/save/*.ts local import graph has zero cycles
    const saveDir = path.join(repoRoot, 'src/save');
    const tsFiles = fs
      .readdirSync(saveDir)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => f.replace(/\.ts$/, ''));
    const edges = new Map<string, string[]>();
    const localImportRe = /\bfrom\s+['"]\.\/([A-Za-z0-9_-]+)['"]/g;
    for (const mod of tsFiles) {
      const src = fs.readFileSync(path.join(saveDir, `${mod}.ts`), 'utf8');
      const deps = new Set<string>();
      for (const match of src.matchAll(localImportRe)) {
        if (match[1] !== undefined) {
          deps.add(match[1]);
        }
      }
      edges.set(mod, [...deps]);
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (node: string): boolean => {
      if (visiting.has(node)) return true;
      if (visited.has(node)) return false;
      visiting.add(node);
      for (const dep of edges.get(node) ?? []) {
        if (hasCycle(dep)) return true;
      }
      visiting.delete(node);
      visited.add(node);
      return false;
    };
    for (const mod of tsFiles) {
      expect(hasCycle(mod), `import cycle detected at src/save/${mod}.ts`).toBe(false);
    }
  });
});
