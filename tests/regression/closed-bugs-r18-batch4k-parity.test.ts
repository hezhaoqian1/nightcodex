/**
 * Cross-Layer Regression Parity Guards (Guards #1–#5):
 * - Guard #1 (`@mon-ui [QA-R13-NitE]`, `d59485da` + `R20-AuditFix` Finding #6):
 *   3-layer sparse `battle.enemies` target & boss identity parity across
 *   `src/ui/liveAdapter.ts` (`projectRunStateToViewModel`), `src/sim/battle/combat.ts`
 *   (`isBossTargetEnemy` + `computePactFactors`), and `tools/playtest/strategy.ts`
 *   (`BattleUiMirror` + `decideBattleAction` + `verifyDomMatchesShadow`), including
 *   leading-hole sparse arrays (`[undefined, boss, escort]`) with explicit raw
 *   `selectedTargetIndex` (`0` / `1` / `2`), blank/empty `uid: ''` object-reference
 *   identity (`isSameEnemy`), non-first `bossState.bossUid`, AND real `.nc-binding-bar`
 *   DOM parsing via `PASSIVE_PROBE_SCRIPT.readDom()` (both standard `▼ 契修 -13%` and
 *   compact `▼契-13%` chips matching `src/ui/hud.ts` (`factorBonusChip`), condition pill, flee
 *   disabled state, and `第 N/M 层` floor badge).
 * - Guard #2 (`R85`, `0b4f4c86` + `4ea723d8`):
 *   Blood Pact Altar (`sight_pact` at `visionRadius >= 10` without vision relics;
 *   1-HP / `action_ignored` `choose_altar` rejection pivot to `'leave'` with zero
 *   infinite loop) & Vault Mode (`vaultMode: true` `skim` non-rare pool cap +
 *   `plunder`) Bot-vs-Sim-vs-UI integration parity.
 * - Guard #3 (`R14`, `67641249`):
 *   5F Boss (`f5_abyss_fume` + `f5_warden_brazier`) Turn-1/Phase-1 legitimate
 *   save/load round-trip vs forged Turn-2/Phase-3 tampered JSON (with recomputed
 *   `stateHash` and consistent battle metadata) anti-tamper rejection via
 *   `saveRunState` + `loadRunSave`.
 * - Guard #4 (`R19`, Audit `e996caef` #3):
 *   Post-F5 Base Camp Run 2 embark mode isolation (`?legacy=1` never leaks Run 1
 *   mature modes across reload and matches independent 2-step `ExploreScene` hash).
 * - Guard #5 (`R20-AuditFix`, Audit `d8f6bab9` Findings #3, #4, #5):
 *   `captureTaggedScreenshot` two-layer `QA-R9-07` / `R16-B` invariant (live unpaused
 *   `settleBeforeMs` before `pausePerfRecording`, guaranteed `resumePerfRecording` in
 *   `finally` on capture failure), unified `hasActivePendingExploreOffer` +
 *   `canTriggerMidRunReload` strict `=== true` / trimmed-ID / node-liveness parity,
 *   and `validateBattleEntries` mixed `screenshotsEnabled` (`true` vs `undefined`) +
 *   non-inverted `minWallScale` under `requireCanonical60Hz: true`.
 */

import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
  type BrowserMatureModeKey,
} from '../../src/save/browserModes';
import { buildHubRunLoadout, createDefaultMetaProgress } from '../../src/save/progression';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../../src/save/storage';
import {
  buildEnemyIntents,
  computePactFactors,
  isBossTargetEnemy,
} from '../../src/sim/battle/combat';
import { getBossArchetypeSpec, isBossPhaseLockedForPact } from '../../src/sim/boss/index';
import {
  createRun,
  stateHash,
  step,
  type AltarKind,
  type AltarNode,
  type BattleState,
  type BossArchetypeId,
  type BossBattleState,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type RelicInstance,
  type RunState,
} from '../../src/sim/index';
import {
  formatBondConditionLabel,
  projectRunStateToViewModel,
} from '../../src/ui/liveAdapter';
import { mountHud } from '../../src/ui/hud';
import type { UiViewModel } from '../../src/ui/viewModel';
import {
  DEFAULT_CAMPAIGN_SEED,
  buildPostF5Run2Shadow,
  deriveExpectedEmbarkSeed,
} from '../../tools/playtest/campaign';
import type { CdpPage } from '../../tools/playtest/cdp';
import {
  BATTLE_ENTRANCE_FAST_NON_BOSS_MS,
  BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS,
  BATTLE_ENTRANCE_MS,
} from '../../src/render/battleEntrance';
import {
  canTriggerMidRunReload,
  captureTaggedScreenshot,
  resolveBattleEntranceTimings,
  validateBattleEntries,
  type BattleEntryValidationTarget,
} from '../../tools/playtest/playthrough';
import {
  PASSIVE_PROBE_SCRIPT,
  type BattleEntryMetric,
  type DomSnapshot,
} from '../../tools/playtest/probe';
import {
  BattleUiMirror,
  createShadowRun,
  createShadowRunFromMeta,
  decideBattleAction,
  decideExploreAction,
  hasActivePendingExploreOffer,
  hasEffectiveSightPactTarget,
  hashShadow,
  shouldAcceptBloodPactAltar,
  stepShadow,
  verifyDomMatchesShadow,
} from '../../tools/playtest/strategy';

// =============================================================================
// Shared Strictly Typed Helpers
// =============================================================================

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

function buildLeadingHoleEnemies(
  boss: CreatureInstance,
  escort: CreatureInstance,
): CreatureInstance[] {
  const sparse: CreatureInstance[] = [];
  sparse[1] = boss;
  sparse[2] = escort;
  return sparse;
}

const SPARSE_TEST_STARTER_IDS: readonly string[] = ['echo_eave', 'corrode_moss'];

function findUnboundNoCondSpecies(
  extraExcludedIds: readonly string[] = [],
): ContentPack['species'][number] {
  const excluded = new Set([...SPARSE_TEST_STARTER_IDS, ...extraExcludedIds]);
  const species = CONTENT_PACK.species.find(
    (s) => s.bondCondition === undefined && !excluded.has(s.id),
  );
  if (species === undefined) {
    throw new Error('Expected at least one unbound species without bondCondition in CONTENT_PACK');
  }
  return species;
}

function makeCreatureFromSpecies(
  speciesId: string,
  overrides: Partial<CreatureInstance> & { readonly uid: string },
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (species === undefined) {
    throw new Error(`Unknown speciesId: ${speciesId}`);
  }
  return {
    uid: overrides.uid,
    speciesId: species.id,
    clan: overrides.clan ?? species.clan,
    element: overrides.element ?? species.element,
    row: overrides.row ?? 'front',
    hp: overrides.hp ?? species.baseStats.maxHp,
    maxHp: overrides.maxHp ?? species.baseStats.maxHp,
    atk: overrides.atk ?? species.baseStats.atk,
    def: overrides.def ?? species.baseStats.def,
    spd: overrides.spd ?? species.baseStats.spd,
    shield: overrides.shield ?? (species.startingShield ?? 0),
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 1,
    maxCharge: overrides.maxCharge ?? 3,
    skillIds: overrides.skillIds ?? [...species.skillIds],
    statuses: overrides.statuses ?? [],
    affixes: overrides.affixes ?? [],
    level: overrides.level ?? 1,
    ...(overrides.powerScaleBp !== undefined ? { powerScaleBp: overrides.powerScaleBp } : {}),
  };
}

function buildBattleDomSnapshotFromViewModel(vm: UiViewModel, state: RunState): DomSnapshot {
  const binding = vm.battle?.binding ?? null;
  const rawBonusPct = binding?.breakdown.relicAffixBonusPct ?? 0;
  const conditionPillState: 'hidden' | 'met' | 'unmet' =
    binding === null || binding.bondConditionLabel === null
      ? 'hidden'
      : binding.conditionMet
        ? 'met'
        : 'unmet';

  return {
    ready: true,
    floorBadgeText: `第 ${String(state.floor)}/${String(state.maxFloors)} 层`,
    floor: vm.dungeon.floor,
    maxFloors: vm.dungeon.maxFloor,
    stepCount: state.stats.stepsTaken,
    relicCount: vm.relics.length,
    relicIds: vm.relics.map((r) => r.id),
    codexPactedCount: vm.codex.boundSpeciesCount,
    minimapHidden: true,
    floorTelemetryVisible: false,
    playerX: vm.dungeon.playerX,
    playerY: vm.dungeon.playerY,
    motionBtnText: '正常',
    motionBtnTitle: '正常',
    motionAttr: 'normal',
    osReducedMedia: false,
    bindingBarVisible: vm.battle !== null,
    bindingTargetName: binding?.targetName ?? '',
    bindingChancePct: binding?.chancePct ?? null,
    bindingBonusPct: rawBonusPct !== 0 ? rawBonusPct : null,
    conditionPillState,
    battleFleeDisabled: vm.battle !== null ? vm.battle.canFlee === false : null,
    battleTurn: vm.battle?.turn ?? null,
    battleChasePillVisible: false,
    baseCampOpen: false,
    shrineOpen: false,
    sanctuaryOpen: false,
    vaultOpen: false,
    altarOpen: false,
    eliteTrialOpen: false,
    pactReplaceOpen: false,
    settlementOpen: false,
    settlementOutcome: null,
    partySlots: vm.party.map((unit, index) => ({
      index,
      empty: false,
      active: unit.isActive,
      name: unit.name,
      hpText: `${String(unit.hp)}/${String(unit.maxHp)}`,
      hp: unit.hp,
      maxHp: unit.maxHp,
    })),
  };
}

function stepOntoTile(
  state: RunState,
  target: Point,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  const activeTraps = new Set(
    (state.dungeon.traps ?? [])
      .filter((t) => !t.triggered && !t.disarmed)
      .map((t) => `${String(t.pos.x)},${String(t.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) {
      continue;
    }
    const key = `${String(px)},${String(py)}`;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(key) || activeTraps.has(key)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'explore' &&
      next.dungeon.playerPos.x === target.x &&
      next.dungeon.playerPos.y === target.y
    ) {
      return next;
    }
  }
  throw new Error(
    `Could not step onto tile (${String(target.x)}, ${String(target.y)}) on floor ${String(state.floor)}`,
  );
}

function findSeedWithAltarKind(
  targetKind: AltarKind,
  startSeed: number,
  options?: { readonly trapMode?: boolean },
): { readonly seed: number; readonly state: RunState; readonly altar: AltarNode } {
  const trapMode = options?.trapMode === true;
  for (let seed = startSeed; seed < startSeed + 600; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      altarMode: true,
      ...(trapMode ? { trapMode: true } : {}),
    });
    const altar = base.dungeon.altars?.find((a) => !a.used && a.kind === targetKind);
    const hasActiveTrap =
      !trapMode || (base.dungeon.traps ?? []).some((t) => !t.triggered && !t.disarmed);
    if (altar !== undefined && hasActiveTrap) {
      return { seed, state: base, altar };
    }
  }
  throw new Error(`No floor-1 seed found with altar kind "${targetKind}"`);
}

function findPendingVaultState(startSeed: number): RunState {
  for (let seed = startSeed; seed < startSeed + 100; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });
    const vault = base.dungeon.vaults?.find((v) => !v.opened);
    if (vault !== undefined) {
      const entered = stepOntoTile(base, vault.pos, CONTENT_PACK);
      if (entered.pendingVaultId === vault.id) {
        return entered;
      }
    }
  }
  throw new Error(`No floor-1 seed found with accessible vault starting from ${String(startSeed)}`);
}

function markAllSpecialNodesExplored(dungeon: DungeonFloor): boolean[] {
  const width = dungeon.width;
  const explored = [...dungeon.explored];
  const mark = (pos: Point): void => {
    explored[pos.y * width + pos.x] = true;
  };
  mark(dungeon.stairsPos);
  for (const s of dungeon.shrines) mark(s.pos);
  for (const s of dungeon.sanctuaries ?? []) mark(s.pos);
  for (const v of dungeon.vaults ?? []) mark(v.pos);
  for (const a of dungeon.altars ?? []) mark(a.pos);
  for (const t of dungeon.eliteTrials ?? []) mark(t.pos);
  for (const sr of dungeon.secretRooms ?? []) {
    mark(sr.revealed ? sr.pos : sr.crackedWallPos);
  }
  for (const trap of dungeon.traps ?? []) {
    mark(trap.pos);
  }
  return explored;
}

function enterFloor5Boss(
  seed: number,
  leadSpeciesId: string,
  partySpeciesIds: readonly string[],
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let floor = 1; floor < 5; floor += 1) {
    const encounters = state.dungeon.encounters.map((enc) =>
      enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }
  const rawBoss = state.dungeon.encounters.find((enc) => enc.tier === 'boss' && !enc.resolved);
  if (rawBoss === undefined) {
    throw new Error(`Expected unresolved floor-5 boss encounter for seed ${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((enc) =>
    enc.id === bossNode.id ? bossNode : { ...enc, resolved: true },
  );
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle?.bossState !== undefined) {
      return entered;
    }
  }
  throw new Error(`Failed to enter F5 boss ${leadSpeciesId} on seed ${String(seed)}`);
}

function buildValidSummonUnit(
  speciesId: string,
  bossPowerScaleBp: number,
  scaleRatioBp: number,
  floor: number,
  uid: string,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (sp === undefined) {
    throw new Error(`Unknown summon speciesId: ${speciesId}`);
  }
  const scaleBp = Math.floor((bossPowerScaleBp * scaleRatioBp + 5000) / 10000);
  const maxHp = Math.max(20, Math.floor((sp.baseStats.maxHp * scaleBp + 5000) / 10000));
  const atk = Math.max(4, Math.floor((sp.baseStats.atk * scaleBp + 5000) / 10000));
  const def = Math.max(2, Math.floor((sp.baseStats.def * scaleBp + 5000) / 10000));
  const spd = Math.max(
    2,
    Math.floor((sp.baseStats.spd * (9000 + Math.floor(scaleBp / 10)) + 5000) / 10000),
  );
  const shield = Math.max(0, Math.floor(((sp.startingShield ?? 0) * scaleBp + 5000) / 10000));
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row: 'back',
    level: floor,
    hp: maxHp,
    maxHp,
    shield,
    atk,
    def,
    spd,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: scaleBp,
  };
}

function buildBossChargeFromSpec(
  archetypeId: BossArchetypeId,
  phase: 1 | 2 | 3,
  remainingTurns?: number,
): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId);
  const chargeSpec = spec?.phaseCharges[phase];
  if (chargeSpec === undefined) {
    throw new Error(`Missing charge spec for ${archetypeId} phase ${String(phase)}`);
  }
  return {
    ultimateId: chargeSpec.ultimateId,
    element: chargeSpec.element,
    targetRow: chargeSpec.targetRow,
    basePower: chargeSpec.basePower,
    pierceShield: chargeSpec.pierceShield,
    remainingTurns: remainingTurns ?? chargeSpec.chargeTurns,
    totalTurns: chargeSpec.chargeTurns,
    interruptKinds: [...chargeSpec.interruptKinds],
    ...(chargeSpec.interruptKinds.includes('min_weakness') &&
    chargeSpec.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: chargeSpec.interruptMinWeakness }
      : {}),
    backlashDamageBp: chargeSpec.backlashDamageBp,
    backlashWeakness: chargeSpec.backlashWeakness,
    backlashVulnerable: chargeSpec.backlashVulnerable,
    ...(chargeSpec.applyCorrode !== undefined ? { applyCorrode: chargeSpec.applyCorrode } : {}),
    ...(chargeSpec.applySeal !== undefined ? { applySeal: chargeSpec.applySeal } : {}),
    ...(chargeSpec.applyWeakness !== undefined ? { applyWeakness: chargeSpec.applyWeakness } : {}),
    ...(chargeSpec.applyVulnerable !== undefined
      ? { applyVulnerable: chargeSpec.applyVulnerable }
      : {}),
    ...(chargeSpec.applySelfEmber !== undefined
      ? { applySelfEmber: chargeSpec.applySelfEmber }
      : {}),
  };
}

function withConsistentBattleMeta(state: RunState): RunState {
  if (state.battle === null) {
    return state;
  }
  const enemies = state.battle.enemies;
  const pactTarget = enemies.find((e) => e.hp > 0) ?? enemies[0];
  const activeMember = state.party.members[state.party.activeIndex];
  const bossState = state.battle.bossState;
  return {
    ...state,
    battle: {
      ...state.battle,
      enemyIntents: buildEnemyIntents(
        enemies,
        activeMember,
        state.battle.turn,
        CONTENT_PACK,
        state.battle.skillCooldowns,
        state.party.members.filter((m) => m.hp > 0).length,
        state.party.members,
        10000,
        bossState,
      ),
      ...(pactTarget !== undefined
        ? {
            pactTargetUid: pactTarget.uid,
            pactFactors: computePactFactors(
              pactTarget,
              state.party,
              state.floorHostility,
              isBossTargetEnemy(
                state.battle.isBoss,
                enemies,
                pactTarget,
                bossState?.bossUid,
                bossState != null,
              ),
              state.battle.enemyShieldBroken,
              enemies.filter((e) => e.hp > 0).length,
              CONTENT_PACK,
              state.battle.enemyAdvantageHits,
              0,
              state.battle.brokenEnemyUids,
              state.battle.enemyAdvantageHitsByUid,
              bossState !== undefined &&
                bossState.bossUid === pactTarget.uid &&
                bossState.phase < bossState.maxPhases,
            ),
          }
        : {}),
    },
  };
}

function writeTamperedRunPayload(storage: StorageLike, forgedState: RunState): void {
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1_798_000_000_000,
    stateHash: stateHash(forgedState),
    state: forgedState,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
}

// =============================================================================
// Guard #1 — @mon-ui [QA-R13-NitE] (d59485da) 3-Layer Sparse Enemy Target Parity
// =============================================================================

describe('[Guard #1][QA-R13-NitE] 3-layer sparse enemy target parity (liveAdapter === combat.ts === strategy.ts)', () => {
  it('keeps liveAdapter, combat.ts, and strategy.ts in exact 3-way parity on leading-hole sparse boss arrays across raw indices 0, 1, and 2', () => {
    // Pick a genuinely unbound species without explicit bondCondition so Boss fallback
    // `{ kind: 'shield_broken' }` cleanly distinguishes Boss vs Escort across all 3 layers!
    const targetSpecies = findUnboundNoCondSpecies();

    const baseRun = createRun(18401, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    const boss = makeCreatureFromSpecies(targetSpecies.id, {
      uid: 'enemy_boss_sparse_1',
      row: 'front',
      hp: 160,
      maxHp: 200,
      shield: 30,
      weakness: 5,
      hostility: 0,
    });
    const escort = makeCreatureFromSpecies(targetSpecies.id, {
      uid: 'enemy_escort_sparse_2',
      row: 'back',
      hp: 75,
      maxHp: 90,
      shield: 0,
      weakness: 5,
      hostility: 0,
    });
    const sparseEnemies = buildLeadingHoleEnemies(boss, escort);
    expect(0 in sparseEnemies).toBe(false);
    expect(sparseEnemies.length).toBe(3);

    // 1. Layer A (sim combat.ts): isBossTargetEnemy + computePactFactors
    const combatBossFlag = isBossTargetEnemy(true, sparseEnemies, boss);
    const combatEscortFlag = isBossTargetEnemy(true, sparseEnemies, escort);
    expect(combatBossFlag).toBe(true);
    expect(combatEscortFlag).toBe(false);

    const combatBossFactors = computePactFactors(
      boss,
      baseRun.party,
      baseRun.floorHostility,
      combatBossFlag,
      false,
      2,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
    );
    const combatEscortFactors = computePactFactors(
      escort,
      baseRun.party,
      baseRun.floorHostility,
      combatEscortFlag,
      false,
      2,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
    );
    expect(combatBossFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(combatBossFactors.conditionMet).toBe(false);
    expect(combatEscortFactors.bondCondition).toBeNull();
    expect(combatEscortFactors.conditionMet).toBe(true);
    expect(combatBossFactors.chanceBp).toBeGreaterThanOrEqual(4500);
    expect(combatEscortFactors.chanceBp).toBeGreaterThanOrEqual(4500);

    const battleBase: BattleState = {
      encounterId: 'enc_r18_sparse_boss',
      turn: 2,
      isBoss: true,
      enemies: sparseEnemies,
      pactTargetUid: escort.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyAdvantageHits: 0,
      enemyAdvantageHitsByUid: {},
      enemyIntents: [],
      pactFactors: combatEscortFactors,
      awaitingAction: 'player',
      skillCooldowns: {},
      triggeredOnceKeys: [],
    };

    const stateDefaultEscort: RunState = {
      ...baseRun,
      phase: 'battle',
      battle: battleBase,
    };
    const stateDefaultBoss: RunState = {
      ...baseRun,
      phase: 'battle',
      battle: {
        ...battleBase,
        pactTargetUid: boss.uid,
        pactFactors: combatBossFactors,
      },
    };

    // Case A: Explicit raw selectedTargetIndex = 1 -> Boss (NOT compacted index 1 escort!)
    const vmSelectBoss = projectRunStateToViewModel(stateDefaultEscort, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmSelectBoss.battle?.hasExplicitTarget).toBe(true);
    expect(vmSelectBoss.battle?.foes).toHaveLength(2);
    expect(vmSelectBoss.battle?.foes[0]?.instanceId).toBe(boss.uid);
    expect(vmSelectBoss.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmSelectBoss.battle?.foes[1]?.instanceId).toBe(escort.uid);
    expect(vmSelectBoss.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmSelectBoss.battle?.binding?.targetInstanceId).toBe(boss.uid);
    expect(vmSelectBoss.battle?.binding?.bondConditionLabel).toBe(
      formatBondConditionLabel({ kind: 'shield_broken' }),
    );
    expect(vmSelectBoss.battle?.binding?.conditionMet).toBe(combatBossFactors.conditionMet);
    expect(vmSelectBoss.battle?.binding?.chancePct).toBe(
      Math.round(combatBossFactors.chanceBp / 100),
    );

    // Layer C (strategy.ts): verifyDomMatchesShadow + BattleUiMirror + decideBattleAction on raw index 1
    const domSelectBoss = buildBattleDomSnapshotFromViewModel(vmSelectBoss, stateDefaultEscort);
    expect(
      verifyDomMatchesShadow(domSelectBoss, stateDefaultEscort, {
        selectedTargetIndex: 1,
        checkBindingChance: true,
        context: 'sparse_raw_idx_1_boss',
      }),
    ).toEqual([]);

    const mirrorHole = new BattleUiMirror();
    mirrorHole.selectedTargetIndex = 0; // leading sparse hole
    expect(mirrorHole.resolveSelectedTargetIndex(stateDefaultEscort.battle)).toBe(1);

    // Ensure bot stays on raw index 1 (boss) by picking an escort species already marked pacted in codex
    const escortOtherSpecies = findUnboundNoCondSpecies([targetSpecies.id]);
    const escortAlreadyPacted = makeCreatureFromSpecies(escortOtherSpecies.id, {
      uid: 'enemy_escort_pacted_2',
      row: 'back',
      hp: 75,
      maxHp: 90,
      shield: 0,
      weakness: 5,
      hostility: 0,
    });
    const sparseForBossDecision = buildLeadingHoleEnemies(boss, escortAlreadyPacted);
    const bossDecisionState: RunState = {
      ...stateDefaultEscort,
      codex: {
        ...stateDefaultEscort.codex,
        pactedSpeciesCount: stateDefaultEscort.codex.pactedSpeciesCount + 1,
        entries: {
          ...stateDefaultEscort.codex.entries,
          [escortAlreadyPacted.speciesId]: {
            speciesId: escortAlreadyPacted.speciesId,
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
      },
      battle: {
        ...battleBase,
        enemies: sparseForBossDecision,
        pactTargetUid: escortAlreadyPacted.uid,
        pactFactors: computePactFactors(
          escortAlreadyPacted,
          baseRun.party,
          baseRun.floorHostility,
          false,
          false,
          2,
          CONTENT_PACK,
        ),
      },
    };
    const mirrorBoss = new BattleUiMirror();
    mirrorBoss.selectedTargetIndex = 1;
    mirrorBoss.hasManualTargetSelection = true;
    const bossPlan = decideBattleAction(bossDecisionState, mirrorBoss);
    // Boss has high pact chance (>=45%) BUT shield_broken condition is UNMET -> MUST NOT attempt_pact!
    expect(bossPlan.simInput.type).not.toBe('attempt_pact');
    expect(mirrorBoss.selectedTargetIndex).toBe(1);

    // Control proof: breaking ONLY boss's shield flips conditionMet -> true across all 3 layers,
    // confirming decideBattleAction blocked pact specifically due to Boss shield_broken parity!
    const bossShieldBrokenState: RunState = {
      ...bossDecisionState,
      battle: {
        ...bossDecisionState.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [boss.uid],
      },
    };
    const combatBossBroken = computePactFactors(
      boss,
      baseRun.party,
      baseRun.floorHostility,
      isBossTargetEnemy(true, sparseForBossDecision, boss),
      true,
      2,
      CONTENT_PACK,
      0,
      0,
      [boss.uid],
      {},
    );
    expect(combatBossBroken.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(combatBossBroken.conditionMet).toBe(true);
    const vmBossBroken = projectRunStateToViewModel(bossShieldBrokenState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmBossBroken.battle?.binding?.conditionMet).toBe(true);
    const mirrorBossBroken = new BattleUiMirror();
    mirrorBossBroken.selectedTargetIndex = 1;
    mirrorBossBroken.hasManualTargetSelection = true;
    const bossBrokenPlan = decideBattleAction(bossShieldBrokenState, mirrorBossBroken);
    expect(bossBrokenPlan.simInput.type).toBe('attempt_pact');
    if (bossBrokenPlan.simInput.type === 'attempt_pact') {
      expect(bossBrokenPlan.simInput.targetIndex).toBe(1);
    }

    // Case B: Explicit raw selectedTargetIndex = 2 -> Escort (NOT out-of-bounds on compacted length 2!)
    const vmSelectEscort = projectRunStateToViewModel(stateDefaultBoss, {
      content: CONTENT_PACK,
      selectedTargetIndex: 2,
    });
    expect(vmSelectEscort.battle?.hasExplicitTarget).toBe(true);
    expect(vmSelectEscort.battle?.binding?.targetInstanceId).toBe(escort.uid);
    expect(vmSelectEscort.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmSelectEscort.battle?.binding?.conditionMet).toBe(combatEscortFactors.conditionMet);
    expect(vmSelectEscort.battle?.binding?.chancePct).toBe(
      Math.round(combatEscortFactors.chanceBp / 100),
    );

    const domSelectEscort = buildBattleDomSnapshotFromViewModel(vmSelectEscort, stateDefaultBoss);
    expect(
      verifyDomMatchesShadow(domSelectEscort, stateDefaultBoss, {
        selectedTargetIndex: 2,
        checkBindingChance: true,
        context: 'sparse_raw_idx_2_escort',
      }),
    ).toEqual([]);

    const mirrorEscort = new BattleUiMirror();
    mirrorEscort.selectedTargetIndex = 2;
    mirrorEscort.hasManualTargetSelection = true;
    expect(mirrorEscort.resolveSelectedTargetIndex(stateDefaultBoss.battle)).toBe(2);

    const escortPlan = decideBattleAction(stateDefaultBoss, mirrorEscort);
    // Escort is NOT boss -> bondCondition === null -> conditionMet === true & high chance -> attempt_pact on raw index 2!
    expect(escortPlan.simInput.type).toBe('attempt_pact');
    if (escortPlan.simInput.type === 'attempt_pact') {
      expect(escortPlan.simInput.targetIndex).toBe(2);
    }

    // Case C: Explicit raw selectedTargetIndex = 0 -> leading hole falls back cleanly to defaultRawPactTarget
    const vmSelectHole = projectRunStateToViewModel(stateDefaultEscort, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmSelectHole.battle?.hasExplicitTarget).toBeUndefined();
    expect(vmSelectHole.battle?.binding?.targetInstanceId).toBe(escort.uid);
    expect(vmSelectHole.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmSelectHole.battle?.binding?.conditionMet).toBe(true);
  });

  it('distinguishes Boss vs Escort by object-reference identity (isSameEnemy) when enemies carry blank uid: "" in a sparse array', () => {
    // Pick a genuinely unbound species without explicit bondCondition so Boss fallback
    // `{ kind: 'shield_broken' }` cleanly distinguishes Boss vs Escort.
    // All-blank `uid: ''` separation is guarded specifically in `liveAdapter.ts:isSameEnemy`
    // (while `BattleUiMirror` preserves raw leading-hole/explicit target indices), and
    // `sparseMixed` below verifies full 3-layer parity (`combat.ts === liveAdapter.ts === strategy.ts`).
    const targetSpecies = findUnboundNoCondSpecies();

    const baseRun = createRun(18402, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    const bossBlankUid = makeCreatureFromSpecies(targetSpecies.id, {
      uid: '',
      row: 'front',
      hp: 150,
      maxHp: 180,
      shield: 25,
    });
    const escortBlankUid = makeCreatureFromSpecies(targetSpecies.id, {
      uid: '',
      row: 'back',
      hp: 70,
      maxHp: 90,
      shield: 0,
    });
    const sparseBlank = buildLeadingHoleEnemies(bossBlankUid, escortBlankUid);

    const blankBattle: BattleState = {
      encounterId: 'enc_r18_blank_uid_boss',
      turn: 2,
      isBoss: true,
      enemies: sparseBlank,
      pactTargetUid: '',
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyAdvantageHits: 0,
      enemyAdvantageHitsByUid: {},
      enemyIntents: [],
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
        bondCondition: { kind: 'shield_broken' },
        conditionMet: false,
      },
      awaitingAction: 'player',
      skillCooldowns: {},
      triggeredOnceKeys: [],
    };
    const blankState: RunState = {
      ...baseRun,
      phase: 'battle',
      battle: blankBattle,
    };

    // Selecting raw index 1 (bossBlankUid): Boss unit & shield_broken fallback unmet
    const vmBoss = projectRunStateToViewModel(blankState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmBoss.battle?.foes).toHaveLength(2);
    expect(vmBoss.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmBoss.battle?.foes[0]?.bondStatusBadge?.met).toBe(false);
    expect(vmBoss.battle?.foes[0]?.bondStatusBadge?.label).toBe('待破盾');
    expect(vmBoss.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmBoss.battle?.foes[1]?.bondStatusBadge).toBeUndefined();
    expect(vmBoss.battle?.binding?.bondConditionLabel).toBe(
      formatBondConditionLabel({ kind: 'shield_broken' }),
    );
    expect(vmBoss.battle?.binding?.conditionMet).toBe(false);
    expect(
      verifyDomMatchesShadow(buildBattleDomSnapshotFromViewModel(vmBoss, blankState), blankState, {
        selectedTargetIndex: 1,
        checkBindingChance: true,
        context: 'sparse_blank_idx_1_boss',
      }),
    ).toEqual([]);

    // Selecting raw index 2 (escortBlankUid): object identity separates escort from boss despite '' === ''!
    const vmEscort = projectRunStateToViewModel(blankState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 2,
    });
    expect(vmEscort.battle?.hasExplicitTarget).toBe(true);
    expect(vmEscort.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmEscort.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmEscort.battle?.foes[1]?.bondStatusBadge).toBeUndefined();
    expect(vmEscort.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmEscort.battle?.binding?.conditionMet).toBe(true);
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmEscort, blankState),
        blankState,
        {
          selectedTargetIndex: 2,
          checkBindingChance: true,
          context: 'sparse_blank_idx_2_escort',
        },
      ),
    ).toEqual([]);

    // Blank bossState.bossUid === '' MUST NOT falsely phase-lock a blank-UID escort (parity with liveAdapter.ts:12519-12524)
    const blankBossUidPhaseState: RunState = {
      ...blankState,
      battle: {
        ...blankBattle,
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: '',
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [6600, 3300],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };
    const vmEscortBlankBossUid = projectRunStateToViewModel(blankBossUidPhaseState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 2,
    });
    expect(vmEscortBlankBossUid.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmEscortBlankBossUid.battle?.binding?.conditionMet).toBe(true);
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmEscortBlankBossUid, blankBossUidPhaseState),
        blankBossUidPhaseState,
        {
          selectedTargetIndex: 2,
          checkBindingChance: true,
          context: 'sparse_blank_bossUid_empty_idx_2_escort',
        },
      ),
    ).toEqual([]);

    // BattleUiMirror still resolves leading hole 0 -> 1 and preserves explicit raw index 2
    const mirror = new BattleUiMirror();
    mirror.selectedTargetIndex = 0;
    expect(mirror.resolveSelectedTargetIndex(blankState.battle)).toBe(1);
    mirror.selectedTargetIndex = 2;
    expect(mirror.resolveSelectedTargetIndex(blankState.battle)).toBe(2);

    // Overkill guard on blank-UID hp_below_pct escort (`decideBattleAction` must read
    // `preview.battle.enemies[effTargetIdx]` instead of matching living Boss `'' === ''`,
    // AND escort must compute its own `hp_below_pct` rather than inheriting Boss's `shield_broken`!).
    const hpBelowSpecies = CONTENT_PACK.species.find(
      (s) => s.bondCondition?.kind === 'hp_below_pct' && !SPARSE_TEST_STARTER_IDS.includes(s.id),
    );
    expect(hpBelowSpecies).toBeDefined();
    const hpBelowReqPct = hpBelowSpecies!.bondCondition!.value ?? 50;
    const steleRun = createRun(18403, {
      starterParty: [{ speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const steleActive: CreatureInstance = {
      ...steleRun.party.members[0]!,
      atk: 45,
      hp: steleRun.party.members[0]!.maxHp,
      shield: 22,
      skillIds: ['seal_etch', 'seal_bulwark'],
    };
    const livingBossBlankUid = makeCreatureFromSpecies(targetSpecies.id, {
      uid: '',
      row: 'front',
      hp: 500,
      maxHp: 500,
      shield: 40,
    });
    const escortHpBelowBlankUid = makeCreatureFromSpecies(hpBelowSpecies!.id, {
      uid: '',
      row: 'front',
      hp: 10,
      maxHp: 18,
      def: 1,
      shield: 0,
      element: steleActive.element,
    });
    expect(escortHpBelowBlankUid.hp * 100 >= escortHpBelowBlankUid.maxHp * hpBelowReqPct).toBe(true);
    const blankHpBelowState: RunState = {
      ...steleRun,
      phase: 'battle',
      party: {
        ...steleRun.party,
        activeIndex: 0,
        members: [steleActive],
      },
      battle: {
        ...blankBattle,
        enemies: buildLeadingHoleEnemies(livingBossBlankUid, escortHpBelowBlankUid),
        pactTargetUid: '',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: { kind: 'shield_broken' },
          conditionMet: false,
        },
      },
    };
    const vmHpBelowEscort = projectRunStateToViewModel(blankHpBelowState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 2,
    });
    expect(vmHpBelowEscort.battle?.binding?.bondConditionLabel).toBe(
      formatBondConditionLabel({ kind: 'hp_below_pct', value: hpBelowReqPct }),
    );
    expect(vmHpBelowEscort.battle?.binding?.conditionMet).toBe(false);
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmHpBelowEscort, blankHpBelowState),
        blankHpBelowState,
        {
          selectedTargetIndex: 2,
          checkBindingChance: true,
          context: 'sparse_blank_idx_2_hp_below_escort',
        },
      ),
    ).toEqual([]);
    // Verify skill 0 (`seal_etch`) really kills escort while Boss stays alive in sim
    // (`step()` compacts the leading sparse hole: idx 1 -> 0 Boss, idx 2 -> 1 Escort)
    const lethalPreview = step(
      blankHpBelowState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 2 },
      CONTENT_PACK,
    );
    expect(lethalPreview.phase).toBe('battle');
    expect(lethalPreview.battle?.enemies).toHaveLength(2);
    expect(lethalPreview.battle?.enemies[0]?.hp ?? 0).toBeGreaterThan(0);
    expect(lethalPreview.battle?.enemies[1]?.hp ?? 0).toBeLessThanOrEqual(0);
    // Bot MUST NOT pick lethal skill 0 (overkill guard triggers on preview escort, not living Boss `'' === ''`)
    const mirrorHpBelow = new BattleUiMirror();
    mirrorHpBelow.selectedTargetIndex = 2;
    mirrorHpBelow.hasManualTargetSelection = true;
    const overkillPlan = decideBattleAction(blankHpBelowState, mirrorHpBelow);
    expect(overkillPlan.simInput.type).toBe('use_skill');
    if (overkillPlan.simInput.type === 'use_skill') {
      expect(overkillPlan.simInput.skillIndex).toBe(1);
    }
    const postOverkillGuard = step(blankHpBelowState, overkillPlan.simInput, CONTENT_PACK);
    expect(postOverkillGuard.battle?.enemies[1]?.hp ?? 0).toBeGreaterThan(0);

    // Mixed blank-boss / non-empty-escort UIDs maintain full 3-way parity across
    // `combat.ts === liveAdapter.ts === strategy.ts` (`BattleUiMirror` + `verifyDomMatchesShadow`).
    const escortWithUid = makeCreatureFromSpecies(targetSpecies.id, {
      uid: 'enemy_escort_valid_uid',
      row: 'back',
      hp: 70,
      maxHp: 90,
      shield: 0,
    });
    const sparseMixed = buildLeadingHoleEnemies(bossBlankUid, escortWithUid);
    expect(isBossTargetEnemy(true, sparseMixed, bossBlankUid)).toBe(true);
    expect(isBossTargetEnemy(true, sparseMixed, escortWithUid)).toBe(false);

    const combatMixedBossFactors = computePactFactors(
      bossBlankUid,
      baseRun.party,
      baseRun.floorHostility,
      true,
      false,
      2,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
    );
    const combatMixedEscortFactors = computePactFactors(
      escortWithUid,
      baseRun.party,
      baseRun.floorHostility,
      false,
      false,
      2,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
    );
    expect(combatMixedBossFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(combatMixedBossFactors.conditionMet).toBe(false);
    expect(combatMixedEscortFactors.bondCondition).toBeNull();
    expect(combatMixedEscortFactors.conditionMet).toBe(true);

    const mixedState: RunState = {
      ...blankState,
      battle: {
        ...blankBattle,
        enemies: sparseMixed,
        pactTargetUid: bossBlankUid.uid,
        pactFactors: combatMixedBossFactors,
      },
    };

    const vmMixedBoss = projectRunStateToViewModel(mixedState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmMixedBoss.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmMixedBoss.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmMixedBoss.battle?.binding?.bondConditionLabel).toBe(
      formatBondConditionLabel({ kind: 'shield_broken' }),
    );
    expect(vmMixedBoss.battle?.binding?.conditionMet).toBe(false);
    expect(vmMixedBoss.battle?.binding?.chancePct).toBe(
      Math.round(combatMixedBossFactors.chanceBp / 100),
    );
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmMixedBoss, mixedState),
        mixedState,
        {
          selectedTargetIndex: 1,
          checkBindingChance: true,
          context: 'sparse_mixed_idx_1_blank_boss',
        },
      ),
    ).toEqual([]);

    const vmMixedEscort = projectRunStateToViewModel(mixedState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 2,
    });
    expect(vmMixedEscort.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmMixedEscort.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmMixedEscort.battle?.binding?.targetInstanceId).toBe(escortWithUid.uid);
    expect(vmMixedEscort.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmMixedEscort.battle?.binding?.conditionMet).toBe(true);
    expect(vmMixedEscort.battle?.binding?.chancePct).toBe(
      Math.round(combatMixedEscortFactors.chanceBp / 100),
    );
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmMixedEscort, mixedState),
        mixedState,
        {
          selectedTargetIndex: 2,
          checkBindingChance: true,
          context: 'sparse_mixed_idx_2_escort',
        },
      ),
    ).toEqual([]);

    const mixedMirror = new BattleUiMirror();
    mixedMirror.selectedTargetIndex = 0;
    expect(mixedMirror.resolveSelectedTargetIndex(mixedState.battle)).toBe(1);
    mixedMirror.selectedTargetIndex = 2;
    expect(mixedMirror.resolveSelectedTargetIndex(mixedState.battle)).toBe(2);
  });

  it('maintains full 3-layer (sim step() <-> liveAdapter <-> strategy) parity when bossState.bossUid sits at a non-first enemy slot (idx 0 Escort, idx 1 Boss; locks dbddfd13 closing [QA-Sim-NonFirstBossUid])', () => {
    const targetSpecies = findUnboundNoCondSpecies();
    const baseRun = createRun(18404, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    const escortIdx0 = makeCreatureFromSpecies(targetSpecies.id, {
      uid: 'enemy_escort_idx0',
      row: 'front',
      hp: 80,
      maxHp: 90,
      shield: 0,
      weakness: 4,
    });
    const bossIdx1 = makeCreatureFromSpecies(targetSpecies.id, {
      uid: 'boss_idx1',
      row: 'front',
      hp: 160,
      maxHp: 200,
      shield: 30,
      weakness: 4,
    });
    const enemies = [escortIdx0, bossIdx1];

    // Sub-case A: Final phase (3/3), Boss shield unbroken, default pact target is Escort idx 0.
    // Recomputing pact factors for idx 1 MUST recognize bossIdx1 via bossState.bossUid (shield_broken unmet)!
    const finalPhaseBossState: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: 'boss_idx1',
      phase: 3,
      maxPhases: 3,
      phaseThresholdsBp: [6600, 3300],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const escortDefaultFactors = computePactFactors(
      escortIdx0,
      baseRun.party,
      baseRun.floorHostility,
      false,
      false,
      2,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
    );
    expect(escortDefaultFactors.bondCondition).toBeNull();
    expect(escortDefaultFactors.conditionMet).toBe(true);
    expect(escortDefaultFactors.chanceBp).toBeGreaterThanOrEqual(4500);

    const stateEscortDefault: RunState = {
      ...baseRun,
      phase: 'battle',
      battle: {
        encounterId: 'enc_r19_nonfirst_boss_uid_final',
        turn: 2,
        isBoss: true,
        enemies,
        pactTargetUid: escortIdx0.uid,
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        enemyIntents: [],
        pactFactors: escortDefaultFactors,
        bossState: finalPhaseBossState,
        awaitingAction: 'player',
        skillCooldowns: {},
        triggeredOnceKeys: [],
      },
    };

    const vmIdx0EscortA = projectRunStateToViewModel(stateEscortDefault, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmIdx0EscortA.battle?.foes[0]?.isBoss).toBe(false);
    expect(vmIdx0EscortA.battle?.foes[1]?.isBoss).toBe(true);
    expect(vmIdx0EscortA.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmIdx0EscortA.battle?.binding?.conditionMet).toBe(true);
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmIdx0EscortA, stateEscortDefault),
        stateEscortDefault,
        {
          selectedTargetIndex: 0,
          checkBindingChance: true,
          context: 'nonfirst_bossUid_final_idx0_escort',
        },
      ),
    ).toEqual([]);

    const vmIdx1BossA = projectRunStateToViewModel(stateEscortDefault, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmIdx1BossA.battle?.foes[0]?.isBoss).toBe(false);
    expect(vmIdx1BossA.battle?.foes[1]?.isBoss).toBe(true);
    expect(vmIdx1BossA.battle?.foes[1]?.bondStatusBadge).toEqual({ label: '待破盾', met: false });
    expect(vmIdx1BossA.battle?.binding?.bondConditionLabel).toBe(
      formatBondConditionLabel({ kind: 'shield_broken' }),
    );
    expect(vmIdx1BossA.battle?.binding?.conditionMet).toBe(false);
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmIdx1BossA, stateEscortDefault),
        stateEscortDefault,
        {
          selectedTargetIndex: 1,
          checkBindingChance: true,
          context: 'nonfirst_bossUid_final_idx1_boss',
        },
      ),
    ).toEqual([]);

    const mirrorBossA = new BattleUiMirror();
    mirrorBossA.selectedTargetIndex = 1;
    mirrorBossA.hasManualTargetSelection = true;
    const planBossA = decideBattleAction(stateEscortDefault, mirrorBossA);
    // Boss idx 1 has unmet shield_broken -> MUST NOT attempt_pact!
    expect(planBossA.simInput.type).not.toBe('attempt_pact');

    // Sub-case B: Phase 1/3 (phase-locked Boss), default pact target is Boss idx 1,
    // Boss shield broken in brokenEnemyUids. Selecting idx 0 MUST treat Escort as common (pactable),
    // while selecting idx 1 MUST keep Boss phase-locked (blocked)!
    const phase1BossState: BossBattleState = {
      ...finalPhaseBossState,
      phase: 1,
    };
    const bossDefaultFactors = computePactFactors(
      bossIdx1,
      baseRun.party,
      baseRun.floorHostility,
      true,
      true,
      2,
      CONTENT_PACK,
      0,
      0,
      [bossIdx1.uid],
      {},
      true,
    );
    const stateBossDefault: RunState = {
      ...stateEscortDefault,
      battle: {
        ...stateEscortDefault.battle!,
        encounterId: 'enc_r19_nonfirst_boss_uid_phase1',
        pactTargetUid: bossIdx1.uid,
        enemyShieldBroken: true,
        brokenEnemyUids: [bossIdx1.uid],
        pactFactors: bossDefaultFactors,
        bossState: phase1BossState,
      },
    };

    const vmIdx0EscortB = projectRunStateToViewModel(stateBossDefault, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmIdx0EscortB.battle?.foes[0]?.isBoss).toBe(false);
    expect(vmIdx0EscortB.battle?.foes[1]?.isBoss).toBe(true);
    expect(vmIdx0EscortB.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmIdx0EscortB.battle?.binding?.conditionMet).toBe(true);
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmIdx0EscortB, stateBossDefault),
        stateBossDefault,
        {
          selectedTargetIndex: 0,
          checkBindingChance: true,
          context: 'nonfirst_bossUid_phase1_idx0_escort',
        },
      ),
    ).toEqual([]);

    const mirrorEscortB = new BattleUiMirror();
    mirrorEscortB.selectedTargetIndex = 0;
    mirrorEscortB.hasManualTargetSelection = true;
    const planEscortB = decideBattleAction(stateBossDefault, mirrorEscortB);
    expect(planEscortB.simInput.type).toBe('attempt_pact');
    if (planEscortB.simInput.type === 'attempt_pact') {
      expect(planEscortB.simInput.targetIndex).toBe(0);
    }

    const vmIdx1BossB = projectRunStateToViewModel(stateBossDefault, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmIdx1BossB.battle?.binding?.conditionMet).toBe(false);
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmIdx1BossB, stateBossDefault),
        stateBossDefault,
        {
          selectedTargetIndex: 1,
          checkBindingChance: true,
          context: 'nonfirst_bossUid_phase1_idx1_boss',
        },
      ),
    ).toEqual([]);

    // Sub-case A Layer 1 (sim): verify real isBossTargetEnemy(..., bossUid) & real step() reject
    // unshield-broken Boss pact at idx 1 with `pact_condition_not_met` (`dbddfd13`).
    expect(isBossTargetEnemy(true, enemies, escortIdx0, finalPhaseBossState.bossUid)).toBe(false);
    expect(isBossTargetEnemy(true, enemies, bossIdx1, finalPhaseBossState.bossUid)).toBe(true);
    const afterUnbrokenBossPactA = step(
      stateEscortDefault,
      { type: 'attempt_pact', targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(
      afterUnbrokenBossPactA.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(true);

    const mirrorBossB = new BattleUiMirror();
    mirrorBossB.selectedTargetIndex = 1;
    mirrorBossB.hasManualTargetSelection = true;
    const planBossB = decideBattleAction(stateBossDefault, mirrorBossB);
    expect(planBossB.simInput.type).not.toBe('attempt_pact');

    // Sub-case B Layer 1 (sim): verify real step() accepts idx 0 Escort pact with ZERO action_ignored
    // even when bossState.bossUid sits at idx 1 (`dbddfd13` closing `[QA-Sim-NonFirstBossUid]`)!
    const afterNonFirstEscortPactB = step(stateBossDefault, planEscortB.simInput, CONTENT_PACK);
    expect(
      afterNonFirstEscortPactB.lastEvents.some((ev) => ev.type === 'action_ignored'),
    ).toBe(false);

    // Also verify canonical lead-slot Boss arrangement (`[bossIdx0, escortIdx1]`) through real step().
    const leadBossState: RunState = {
      ...stateBossDefault,
      battle: {
        ...stateBossDefault.battle!,
        enemies: [bossIdx1, escortIdx0],
        pactTargetUid: escortIdx0.uid,
        pactFactors: escortDefaultFactors,
      },
    };
    const mirrorLeadEscort = new BattleUiMirror();
    mirrorLeadEscort.selectedTargetIndex = 1;
    mirrorLeadEscort.hasManualTargetSelection = true;
    const planLeadEscort = decideBattleAction(leadBossState, mirrorLeadEscort);
    expect(planLeadEscort.simInput.type).toBe('attempt_pact');
    const afterLeadEscortStep = step(leadBossState, planLeadEscort.simInput, CONTENT_PACK);
    expect(afterLeadEscortStep.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
  });

  it('Finding #6 [P2]: PASSIVE_PROBE_SCRIPT.readDom() parses real .nc-binding-bar DOM (normal ▼ 契修 -13% & compact ▼契-13%, target, condition pill, flee disabled, 第 N/M 层 badge) into verifyDomMatchesShadow', () => {
    const targetSpecies = findUnboundNoCondSpecies();
    const baseRun = createRun(18405, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // Equip real negative-pact-bonus relic (`relic_fracture_mirror` -> -1300bp = -13%) so liveAdapter,
    // `src/ui/hud.ts` (`factorBonusChip`), PASSIVE_PROBE_SCRIPT.readDom(), and verifyDomMatchesShadow align end-to-end!
    const fractureMirrorRelic: RelicInstance = {
      id: 'relic_fracture_mirror',
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    const boss = makeCreatureFromSpecies(targetSpecies.id, {
      uid: 'enemy_boss_dom_probe_1',
      row: 'front',
      hp: 160,
      maxHp: 200,
      shield: 30,
      weakness: 2,
      hostility: 0,
    });
    const escort = makeCreatureFromSpecies(targetSpecies.id, {
      uid: 'enemy_escort_dom_probe_2',
      row: 'back',
      hp: 80,
      maxHp: 90,
      shield: 0,
      weakness: 2,
      hostility: 0,
    });
    const enemies = buildLeadingHoleEnemies(boss, escort);
    const bossFactors = computePactFactors(
      boss,
      baseRun.party,
      baseRun.floorHostility,
      true,
      false,
      2,
      CONTENT_PACK,
      0,
      -1300,
      [],
      {},
    );
    expect(bossFactors.breakdown?.bonusBp).toBe(-1300);

    const battleState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [fractureMirrorRelic],
      battle: {
        encounterId: 'enc_r20_binding_bar_probe',
        turn: 2,
        isBoss: true,
        enemies,
        pactTargetUid: boss.uid,
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        enemyIntents: [],
        pactFactors: bossFactors,
        awaitingAction: 'player',
        skillCooldowns: {},
        triggeredOnceKeys: [],
      },
    };

    const vm = projectRunStateToViewModel(battleState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vm.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-13);
    expect(vm.battle?.canFlee).toBe(false);
    expect(vm.battle?.binding?.conditionMet).toBe(false);

    // Helper mirroring `buildBattleDomSnapshotFromViewModel` badge format (`第 N/M 层`)
    const syntheticSnap = buildBattleDomSnapshotFromViewModel(vm, battleState);
    expect(syntheticSnap.floorBadgeText).toBe('第 1/5 层');

    // Headless DOM container for mounting real `mountHud(stageShell)` (`src/ui/hud.ts`) and wiring its
    // live rendered DOM tree directly into `PASSIVE_PROBE_SCRIPT.readDom()` with zero parallel hand-written mocks.
    const stubCanvasCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      shadowBlur: 0,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      setLineDash() {},
      getLineDash: () => [],
      save() {},
      restore() {},
      setTransform() {},
      translate() {},
      scale() {},
      rotate() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillText() {},
    };

    const dataAttrToDatasetKey = (attrName: string): string =>
      attrName
        .slice(5)
        .replace(/-([a-z])/g, (_match, ch: string) => ch.toUpperCase());

    const splitSelectorList = (selector: string): string[] => {
      const parts: string[] = [];
      let current = '';
      let bracketDepth = 0;
      let quote: '"' | "'" | null = null;
      for (let i = 0; i < selector.length; i += 1) {
        const ch = selector.charAt(i);
        if (quote !== null) {
          current += ch;
          if (ch === quote) quote = null;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          current += ch;
          continue;
        }
        if (ch === '[') {
          bracketDepth += 1;
          current += ch;
          continue;
        }
        if (ch === ']') {
          bracketDepth = Math.max(0, bracketDepth - 1);
          current += ch;
          continue;
        }
        if (ch === ',' && bracketDepth === 0) {
          const trimmed = current.trim();
          if (trimmed.length > 0) parts.push(trimmed);
          current = '';
          continue;
        }
        current += ch;
      }
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      return parts;
    };

    const splitDescendantParts = (selector: string): string[] => {
      const parts: string[] = [];
      let current = '';
      let bracketDepth = 0;
      let quote: '"' | "'" | null = null;
      for (let i = 0; i < selector.length; i += 1) {
        const ch = selector.charAt(i);
        if (quote !== null) {
          current += ch;
          if (ch === quote) quote = null;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          current += ch;
          continue;
        }
        if (ch === '[') {
          bracketDepth += 1;
          current += ch;
          continue;
        }
        if (ch === ']') {
          bracketDepth = Math.max(0, bracketDepth - 1);
          current += ch;
          continue;
        }
        if (/\s/.test(ch) && bracketDepth === 0) {
          if (current.length > 0) {
            parts.push(current);
            current = '';
          }
          continue;
        }
        current += ch;
      }
      if (current.length > 0) parts.push(current);
      return parts;
    };

    const validateCompoundSelector = (compound: string, fullSelector: string): void => {
      let pos = 0;
      const len = compound.length;
      if (len === 0) {
        throw new Error(`MinimalEl received empty selector segment in: "${fullSelector}"`);
      }
      const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(compound);
      if (tagMatch !== null) {
        pos = tagMatch[0].length;
      } else if (compound[0] === '*') {
        pos = 1;
      }
      while (pos < len) {
        const rest = compound.slice(pos);
        if (rest[0] === '.') {
          const clsMatch = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
          if (clsMatch === null || clsMatch[1] === undefined) {
            throw new Error(`MinimalEl does not support class token "${rest}" in selector: "${fullSelector}"`);
          }
          pos += clsMatch[0].length;
        } else if (rest[0] === '#') {
          const idMatch = /^#([a-zA-Z0-9_-]+)/.exec(rest);
          if (idMatch === null || idMatch[1] === undefined) {
            throw new Error(`MinimalEl does not support id token "${rest}" in selector: "${fullSelector}"`);
          }
          pos += idMatch[0].length;
        } else if (rest[0] === '[') {
          const attrMatch =
            /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
          if (attrMatch === null || attrMatch[1] === undefined) {
            throw new Error(
              `MinimalEl does not support CSS attribute selector "${rest}" in selector: "${fullSelector}"`,
            );
          }
          pos += attrMatch[0].length;
        } else if (rest[0] === '>' || rest[0] === '+' || rest[0] === '~') {
          throw new Error(
            `MinimalEl does not support CSS combinator "${rest[0]}" in selector: "${fullSelector}"`,
          );
        } else if (rest[0] === ':') {
          throw new Error(
            `MinimalEl does not support CSS pseudo-classes in selector: "${fullSelector}"`,
          );
        } else {
          throw new Error(
            `MinimalEl does not support CSS token "${rest}" in selector: "${fullSelector}"`,
          );
        }
      }
    };

    const validateSelector = (selector: string): readonly string[] => {
      const list = splitSelectorList(selector);
      if (list.length === 0) {
        throw new Error(`MinimalEl received empty selector: "${selector}"`);
      }
      for (const complexSelector of list) {
        const parts = splitDescendantParts(complexSelector);
        if (parts.length === 0) {
          throw new Error(`MinimalEl received empty selector segment in: "${selector}"`);
        }
        for (const part of parts) {
          if (part === '>' || part === '+' || part === '~') {
            throw new Error(
              `MinimalEl does not support CSS combinator "${part}" in selector: "${selector}"`,
            );
          }
          validateCompoundSelector(part, selector);
        }
      }
      return list;
    };

    const matchesCompound = (el: MinimalEl, compound: string): boolean => {
      let pos = 0;
      const len = compound.length;
      if (len === 0) return false;
      const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(compound);
      if (tagMatch !== null) {
        if (el.tagName !== tagMatch[0].toUpperCase()) return false;
        pos = tagMatch[0].length;
      } else if (compound[0] === '*') {
        pos = 1;
      }
      while (pos < len) {
        const rest = compound.slice(pos);
        if (rest[0] === '.') {
          const clsMatch = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
          if (clsMatch === null || clsMatch[1] === undefined) {
            throw new Error(`MinimalEl does not support class token "${rest}" in selector: "${compound}"`);
          }
          if (!el.classList.contains(clsMatch[1])) return false;
          pos += clsMatch[0].length;
        } else if (rest[0] === '#') {
          const idMatch = /^#([a-zA-Z0-9_-]+)/.exec(rest);
          if (idMatch === null || idMatch[1] === undefined) {
            throw new Error(`MinimalEl does not support id token "${rest}" in selector: "${compound}"`);
          }
          if (el.id !== idMatch[1]) return false;
          pos += idMatch[0].length;
        } else if (rest[0] === '[') {
          const attrMatch =
            /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
          if (attrMatch === null || attrMatch[1] === undefined) {
            throw new Error(
              `MinimalEl does not support CSS attribute selector "${rest}" in selector: "${compound}"`,
            );
          }
          const attrName = attrMatch[1];
          const expectedVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4];
          if (expectedVal === undefined) {
            if (!el.hasAttribute(attrName)) return false;
          } else if (el.getAttribute(attrName) !== expectedVal) {
            return false;
          }
          pos += attrMatch[0].length;
        } else if (rest[0] === ':') {
          throw new Error(`MinimalEl does not support CSS pseudo-classes in selector: "${compound}"`);
        } else {
          throw new Error(`MinimalEl does not support CSS token "${rest}" in selector: "${compound}"`);
        }
      }
      return true;
    };

    const matchesComplex = (el: MinimalEl, complexSelector: string): boolean => {
      const parts = splitDescendantParts(complexSelector);
      for (const part of parts) {
        if (part === '>' || part === '+' || part === '~' || /^[>+~]|[>+~]$/.test(part)) {
          throw new Error(
            `MinimalEl does not support CSS combinator "${part}" in selector: "${complexSelector}"`,
          );
        }
      }
      const lastPart = parts[parts.length - 1];
      if (lastPart === undefined || !matchesCompound(el, lastPart)) return false;
      let cur: MinimalEl | null = el.parentNode;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        const ancestorPart = parts[i];
        if (ancestorPart === undefined) return false;
        let matched = false;
        while (cur !== null) {
          if (matchesCompound(cur, ancestorPart)) {
            matched = true;
            cur = cur.parentNode;
            break;
          }
          cur = cur.parentNode;
        }
        if (!matched) return false;
      }
      return true;
    };

    class MinimalEl {
      public readonly tagName: string;
      public parentNode: MinimalEl | null = null;
      public id = '';
      private _hidden = false;
      public disabled = false;
      public type = '';
      public title = '';
      public tabIndex = 0;
      public isContentEditable = false;
      public width = 0;
      public height = 0;
      public readonly style: Record<string, string> = {};
      public readonly dataset: Record<string, string | undefined> = {};
      public readonly attributes = new Map<string, string>();
      public readonly children: MinimalEl[] = [];
      private _className = '';
      private _text = '';
      public readonly classList = {
        add: (...tokens: string[]): void => {
          for (const tok of tokens) this.classList.toggle(tok, true);
        },
        remove: (...tokens: string[]): void => {
          for (const tok of tokens) this.classList.toggle(tok, false);
        },
        contains: (tok: string): boolean =>
          this._className.split(/\s+/).filter(Boolean).includes(tok),
        toggle: (tok: string, force?: boolean): boolean => {
          const parts = this._className.split(/\s+/).filter(Boolean);
          const has = parts.includes(tok);
          const want = force === undefined ? !has : force;
          if (want && !has) parts.push(tok);
          else if (!want && has) parts.splice(parts.indexOf(tok), 1);
          this._className = parts.join(' ');
          return want;
        },
      };
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      public get hidden(): boolean {
        return this._hidden;
      }
      public set hidden(v: boolean) {
        this._hidden = Boolean(v);
        if (this._hidden) {
          this.attributes.set('hidden', '');
        } else {
          this.attributes.delete('hidden');
        }
      }
      public get className(): string {
        return this._className;
      }
      public set className(v: string) {
        this._className = v;
      }
      public get parentElement(): MinimalEl | null {
        return this.parentNode;
      }
      public get textContent(): string {
        return this.children.length === 0
          ? this._text
          : this._text + this.children.map((c) => c.textContent).join('');
      }
      public set textContent(v: string) {
        this._text = v;
        for (const c of this.children) c.parentNode = null;
        this.children.length = 0;
      }
      public appendChild<T extends MinimalEl>(child: T): T {
        if (child.parentNode !== null) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx >= 0) child.parentNode.children.splice(idx, 1);
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      public replaceChildren(...nodes: MinimalEl[]): void {
        for (const c of this.children) c.parentNode = null;
        this.children.length = 0;
        this._text = '';
        for (const n of nodes) this.appendChild(n);
      }
      public remove(): void {
        if (this.parentNode !== null) {
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
        }
      }
      public hasAttribute(k: string): boolean {
        if (k === 'hidden') return this._hidden;
        if (k === 'id') return this.id.length > 0 || this.attributes.has('id');
        if (k === 'class') return this._className.length > 0 || this.attributes.has('class');
        if (k.startsWith('data-')) {
          return this.dataset[dataAttrToDatasetKey(k)] !== undefined;
        }
        return this.attributes.has(k);
      }
      public setAttribute(k: string, v: string): void {
        const str = String(v);
        if (k === 'hidden') {
          this.hidden = true;
          this.attributes.set('hidden', str);
          return;
        }
        this.attributes.set(k, str);
        if (k === 'id') this.id = str;
        else if (k === 'class') this._className = str;
        else if (k.startsWith('data-')) {
          this.dataset[dataAttrToDatasetKey(k)] = str;
        }
      }
      public getAttribute(k: string): string | null {
        if (k === 'hidden') {
          return this._hidden ? (this.attributes.get('hidden') ?? '') : null;
        }
        if (k === 'id') return this.attributes.get('id') ?? (this.id.length > 0 ? this.id : null);
        if (k === 'class') {
          return this._className.length > 0
            ? this._className
            : (this.attributes.get('class') ?? null);
        }
        if (k.startsWith('data-')) {
          const dsVal = this.dataset[dataAttrToDatasetKey(k)];
          return dsVal !== undefined ? dsVal : null;
        }
        const direct = this.attributes.get(k);
        return direct !== undefined ? direct : null;
      }
      public removeAttribute(k: string): void {
        if (k === 'hidden') {
          this.hidden = false;
          return;
        }
        this.attributes.delete(k);
        if (k === 'id') this.id = '';
        else if (k === 'class') this._className = '';
        else if (k.startsWith('data-')) {
          delete this.dataset[dataAttrToDatasetKey(k)];
        }
      }
      public addEventListener(): void {}
      public removeEventListener(): void {}
      public blur(): void {}
      public focus(): void {}
      public contains(other: MinimalEl | null): boolean {
        let cur = other;
        while (cur !== null) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      }
      public matches(selector: string): boolean {
        return validateSelector(selector).some((part) => matchesComplex(this, part));
      }
      public closest(selector: string): MinimalEl | null {
        validateSelector(selector);
        let cur: MinimalEl | null = this;
        while (cur !== null) {
          if (cur.matches(selector)) return cur;
          cur = cur.parentNode;
        }
        return null;
      }
      public querySelector(selector: string): MinimalEl | null {
        validateSelector(selector);
        for (const child of this.children) {
          if (child.matches(selector)) return child;
          const nested = child.querySelector(selector);
          if (nested !== null) return nested;
        }
        return null;
      }
      public querySelectorAll(selector: string): MinimalEl[] {
        validateSelector(selector);
        const out: MinimalEl[] = [];
        const walk = (node: MinimalEl): void => {
          for (const child of node.children) {
            if (child.matches(selector)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }
      public getContext(kind: string): unknown {
        return this.tagName === 'CANVAS' && kind === '2d' ? stubCanvasCtx : null;
      }
    }

    const runProbeReadDom = (opts: {
      readonly useCompactLabels: boolean;
      readonly floorBadgeText?: string;
      readonly targetNameOverride?: string;
      readonly bonusPctOverride?: number;
      readonly conditionMet?: boolean;
      readonly fleeDisabled?: boolean;
    }): DomSnapshot => {
      const binding = vm.battle!.binding!;
      const bonusPct = opts.bonusPctOverride ?? binding.breakdown.relicAffixBonusPct ?? 0;
      const adjustedVm: UiViewModel = {
        ...vm,
        battle: {
          ...vm.battle!,
          ...(opts.fleeDisabled !== undefined ? { canFlee: !opts.fleeDisabled } : {}),
          ...(opts.fleeDisabled === false ? { isBoss: false } : {}),
          binding: {
            ...binding,
            targetName: opts.targetNameOverride ?? binding.targetName,
            conditionMet: opts.conditionMet ?? binding.conditionMet,
            bondConditionLabel: opts.useCompactLabels
              ? '需先破盾后再以属性克制连击目标单位'
              : '先破护盾',
            bondConditionProgress: opts.useCompactLabels ? '破盾 0/1' : null,
            breakdown: {
              ...binding.breakdown,
              relicAffixBonusPct: bonusPct,
            },
          },
        },
      };

      const stageShell = new MinimalEl('div');
      stageShell.className = 'nc-stage-shell';
      stageShell.dataset.ncMotion = 'full';

      const fakeDoc = {
        createElement: (tag: string): MinimalEl => new MinimalEl(tag),
        addEventListener: (): void => {},
        removeEventListener: (): void => {},
        querySelector: (sel: string): MinimalEl | null =>
          stageShell.matches(sel) ? stageShell : stageShell.querySelector(sel),
        querySelectorAll: (sel: string): readonly MinimalEl[] =>
          stageShell.matches(sel)
            ? [stageShell, ...stageShell.querySelectorAll(sel)]
            : stageShell.querySelectorAll(sel),
      };

      const g = globalThis as Record<string, unknown>;
      const prevWin = g.window;
      const prevDoc = g.document;
      const prevHtmlEl = g.HTMLElement;
      const prevEl = g.Element;
      const prevPerf = g.performance;
      const prevRaf = g.requestAnimationFrame;
      const prevCancelRaf = g.cancelAnimationFrame;
      const prevPerfObs = g.PerformanceObserver;
      const canvasCtor = g.CanvasRenderingContext2D as
        | { prototype?: Record<string, unknown> }
        | undefined;
      const canvasProto = canvasCtor?.prototype;
      const prevDrawImage = canvasProto?.drawImage;
      const prevClearRect = canvasProto?.clearRect;
      const prevFillRect = canvasProto?.fillRect;
      const fakeWin: Record<string, unknown> = {
        document: fakeDoc,
        innerWidth: 1280,
        innerHeight: 720,
        devicePixelRatio: 1,
        performance: { now: () => 1000 },
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        matchMedia: () => ({ matches: false }),
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      g.window = fakeWin;
      g.document = fakeDoc;
      g.HTMLElement = MinimalEl;
      g.Element = MinimalEl;
      g.performance = fakeWin.performance;
      g.requestAnimationFrame = fakeWin.requestAnimationFrame;
      g.cancelAnimationFrame = fakeWin.cancelAnimationFrame;
      g.PerformanceObserver = undefined;

      let hud: ReturnType<typeof mountHud> | null = null;
      try {
        hud = mountHud(stageShell as unknown as HTMLElement, {
          onUseSkill: () => {},
          onAttemptPact: () => {},
          onFlee: () => {},
        });
        hud.update(adjustedVm);

        if (opts.floorBadgeText !== undefined) {
          const floorBadgeEl = stageShell.querySelector('.nc-floor-badge');
          expect(floorBadgeEl).not.toBeNull();
          floorBadgeEl!.textContent = opts.floorBadgeText;
        }

        // Verify mutually exclusive standard vs compact `.nc-factor-chip` rendering scoped to `.nc-binding-factors`.
        const visibleChips = stageShell
          .querySelectorAll('.nc-binding-factors .nc-factor-chip')
          .filter((el) => !el.hidden && el.closest('[hidden]') === null);
        expect(visibleChips.length).toBeGreaterThan(0);
        if (opts.useCompactLabels) {
          expect(
            visibleChips.some((el) => /^[▲▼]契[+-]?\d+%$/.test(el.textContent.trim())),
          ).toBe(true);
          expect(visibleChips.some((el) => el.textContent.includes('契修'))).toBe(false);
        } else {
          expect(
            visibleChips.some((el) => /^[▲▼]\s+契修\s+[+-]?\d+%$/.test(el.textContent.trim())),
          ).toBe(true);
          expect(
            visibleChips.some((el) => /^[▲▼]契[+-]?\d+%$/.test(el.textContent.trim())),
          ).toBe(false);
        }

        new Function(PASSIVE_PROBE_SCRIPT)();
        const probe = fakeWin.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot };
        return probe.readDom();
      } finally {
        hud?.destroy();
        if (canvasProto !== undefined) {
          if (prevDrawImage === undefined) delete canvasProto.drawImage;
          else canvasProto.drawImage = prevDrawImage;
          if (prevClearRect === undefined) delete canvasProto.clearRect;
          else canvasProto.clearRect = prevClearRect;
          if (prevFillRect === undefined) delete canvasProto.fillRect;
          else canvasProto.fillRect = prevFillRect;
        }
        if (prevWin === undefined) delete g.window;
        else g.window = prevWin;
        if (prevDoc === undefined) delete g.document;
        else g.document = prevDoc;
        if (prevHtmlEl === undefined) delete g.HTMLElement;
        else g.HTMLElement = prevHtmlEl;
        if (prevEl === undefined) delete g.Element;
        else g.Element = prevEl;
        if (prevPerf === undefined) delete g.performance;
        else g.performance = prevPerf;
        if (prevRaf === undefined) delete g.requestAnimationFrame;
        else g.requestAnimationFrame = prevRaf;
        if (prevCancelRaf === undefined) delete g.cancelAnimationFrame;
        else g.cancelAnimationFrame = prevCancelRaf;
        if (prevPerfObs === undefined) delete g.PerformanceObserver;
        else g.PerformanceObserver = prevPerfObs;
      }
    };

    // (1) Standard HUD chip `▼ 契修 -13%` rendered directly by live `mountHud` (`src/ui/hud.ts`)
    const domNormal = runProbeReadDom({ useCompactLabels: false });
    expect(domNormal.ready).toBe(true);
    expect(domNormal.floorBadgeText).toBe('第 1/5 层');
    expect(domNormal.floor).toBe(1);
    expect(domNormal.maxFloors).toBe(5);
    expect(domNormal.motionBtnText).toBe('动画：完整');
    expect(domNormal.motionAttr).toBe('full');
    expect(domNormal.relicCount).toBe(1);
    expect(domNormal.relicIds).toEqual(['relic_fracture_mirror']);
    expect(domNormal.battleTurn).toBe(2);
    expect(domNormal.bindingBarVisible).toBe(true);
    expect(domNormal.bindingTargetName).toBe(vm.battle!.binding!.targetName);
    expect(domNormal.bindingChancePct).toBe(vm.battle!.binding!.chancePct);
    expect(domNormal.bindingBonusPct).toBe(-13);
    expect(domNormal.conditionPillState).toBe('unmet');
    expect(domNormal.battleFleeDisabled).toBe(true);
    expect(
      verifyDomMatchesShadow(domNormal, battleState, {
        selectedTargetIndex: 1,
        checkBindingChance: true,
        context: 'probe_dom_normal_chip',
      }),
    ).toEqual([]);

    // (2) Compact HUD chip `▼契-13%` rendered directly by live `mountHud` (`src/ui/hud.ts`)
    const domCompact = runProbeReadDom({ useCompactLabels: true });
    expect(domCompact.bindingBonusPct).toBe(-13);
    expect(
      verifyDomMatchesShadow(domCompact, battleState, {
        selectedTargetIndex: 1,
        checkBindingChance: true,
        context: 'probe_dom_compact_chip',
      }),
    ).toEqual([]);

    // (3) Negative controls: target name mismatch, bonus chip mismatch, and malformed floor badge (`1/5`)
    const domWrongTarget = runProbeReadDom({
      useCompactLabels: false,
      targetNameOverride: '错位兽',
    });
    expect(
      verifyDomMatchesShadow(domWrongTarget, battleState, {
        selectedTargetIndex: 1,
        checkBindingChance: true,
      }).some((e) => e.includes('binding target name mismatch')),
    ).toBe(true);

    const domWrongBonus = runProbeReadDom({
      useCompactLabels: false,
      bonusPctOverride: -36,
    });
    expect(domWrongBonus.bindingBonusPct).toBe(-36);
    expect(
      verifyDomMatchesShadow(domWrongBonus, battleState, {
        selectedTargetIndex: 1,
        checkBindingChance: true,
      }).some((e) => e.includes('binding bonusBp chip mismatch')),
    ).toBe(true);

    const domMalformedFloor = runProbeReadDom({
      useCompactLabels: false,
      floorBadgeText: '1/5',
    });
    expect(domMalformedFloor.floor).toBeNull();
    expect(domMalformedFloor.maxFloors).toBeNull();
    expect(domMalformedFloor.ready).toBe(false);
    expect(
      verifyDomMatchesShadow(domMalformedFloor, battleState, {
        selectedTargetIndex: 1,
        checkBindingChance: true,
      }).some((e) => e.includes('floor mismatch')),
    ).toBe(true);

    // (4) Negative-throw guard on MinimalEl: unsupported CSS attribute operators, combinators, and
    //     pseudo-classes MUST throw an explicit Error rather than returning silent empty results.
    const selectorCheckRoot = new MinimalEl('div');
    selectorCheckRoot.className = 'nc-binding-factors';
    const selectorCheckChip = new MinimalEl('span');
    selectorCheckChip.className = 'nc-factor-chip';
    selectorCheckChip.setAttribute('data-relic-id', 'relic_fracture_mirror');
    selectorCheckRoot.appendChild(selectorCheckChip);

    expect(() => selectorCheckRoot.querySelector('[data-relic-id^="relic"]')).toThrow(
      /does not support CSS attribute selector/,
    );
    expect(() => selectorCheckRoot.querySelectorAll('[data-relic-id^="relic"]')).toThrow(
      /does not support CSS attribute selector/,
    );
    expect(() =>
      selectorCheckRoot.querySelector('.nc-binding-factors > .nc-factor-chip'),
    ).toThrow(/does not support CSS combinator/);
    expect(() =>
      selectorCheckRoot.querySelectorAll('.nc-binding-factors > .nc-factor-chip'),
    ).toThrow(/does not support CSS combinator/);
    expect(() => selectorCheckRoot.querySelector('.nc-factor-chip:not([hidden])')).toThrow(
      /does not support CSS pseudo-classes/,
    );
    // Upfront validation MUST also throw after a non-matching prefix, unspaced combinator, or on an empty root!
    expect(() => selectorCheckRoot.querySelector('.nc-other-chip:not([hidden])')).toThrow(
      /does not support CSS pseudo-classes/,
    );
    expect(() => selectorCheckRoot.querySelector('div[data-relic-id^="relic"]')).toThrow(
      /does not support CSS attribute selector/,
    );
    expect(() => selectorCheckRoot.querySelector('.nc-other>.nc-factor-chip')).toThrow(
      /does not support CSS combinator/,
    );
    const emptyCheckRoot = new MinimalEl('div');
    expect(() => emptyCheckRoot.querySelector('[data-relic-id^="relic"]')).toThrow(
      /does not support CSS attribute selector/,
    );
    expect(() => emptyCheckRoot.querySelectorAll('.nc-a > .nc-b')).toThrow(
      /does not support CSS combinator/,
    );
  });

  it('[Gap 2.3a][r100-4] maintains 3-layer parity when bossState has blank/whitespace/stale bossUid (zero lead-enemy fallback and zero charging-boss misclassification)', () => {
    const targetSpecies = findUnboundNoCondSpecies();
    const baseRun = createRun(18406, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // (a) Lead-enemy 3-layer parity on sparse [undefined, lead, escort] at raw selectedTargetIndex: 1
    //     when bossState is present with bossUid in ['', '   ', 'enemy_missing'] (including whitespace
    //     lead.uid === '   ' for the '   ' case).
    const strictUidCases: ReadonlyArray<{
      readonly label: string;
      readonly bossUid: string;
      readonly leadUid: string;
    }> = [
      { label: 'empty_bossUid', bossUid: '', leadUid: 'enemy_r100_4_lead_empty' },
      { label: 'whitespace_bossUid', bossUid: '   ', leadUid: '   ' },
      { label: 'stale_missing_bossUid', bossUid: 'enemy_missing', leadUid: 'enemy_r100_4_lead_stale' },
    ];

    for (const tc of strictUidCases) {
      const lead = makeCreatureFromSpecies(targetSpecies.id, {
        uid: tc.leadUid,
        row: 'front',
        hp: 160,
        maxHp: 200,
        shield: 30,
        weakness: 5,
        hostility: 0,
      });
      const escort = makeCreatureFromSpecies(targetSpecies.id, {
        uid: `enemy_r100_4_escort_${tc.label}`,
        row: 'back',
        hp: 80,
        maxHp: 90,
        shield: 0,
        weakness: 5,
        hostility: 0,
      });
      const sparseEnemies = buildLeadingHoleEnemies(lead, escort);
      const bossState: BossBattleState = {
        archetypeId: 'f5_abyss_fume',
        bossUid: tc.bossUid,
        phase: 1,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      };

      // Layer 1 (sim combat.ts): strict bossUid with hasBossState=true rejects lead & escort alike
      const combatLeadIsBoss = isBossTargetEnemy(true, sparseEnemies, lead, bossState.bossUid, true);
      const combatEscortIsBoss = isBossTargetEnemy(
        true,
        sparseEnemies,
        escort,
        bossState.bossUid,
        true,
      );
      expect(combatLeadIsBoss, `${tc.label}: combat.ts lead isBoss`).toBe(false);
      expect(combatEscortIsBoss, `${tc.label}: combat.ts escort isBoss`).toBe(false);
      expect(isBossPhaseLockedForPact(bossState, lead), `${tc.label}: phase lock`).toBe(false);

      const combatLeadFactors = computePactFactors(
        lead,
        baseRun.party,
        baseRun.floorHostility,
        combatLeadIsBoss,
        false,
        2,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
        isBossPhaseLockedForPact(bossState, lead),
      );
      expect(combatLeadFactors.bondCondition).toBeNull();
      expect(combatLeadFactors.conditionMet).toBe(true);

      const escortFactors = computePactFactors(
        escort,
        baseRun.party,
        baseRun.floorHostility,
        false,
        false,
        2,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
        false,
      );

      // Default pact target points to escort so selecting raw index 1 forces liveAdapter & strategy
      // to recompute lead's boss identity & pact factors rather than reusing cached battle.pactFactors.
      const st: RunState = {
        ...baseRun,
        phase: 'battle',
        battle: {
          encounterId: `enc_r100_4_${tc.label}`,
          turn: 2,
          isBoss: true,
          enemies: sparseEnemies,
          pactTargetUid: escort.uid,
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          brokenEnemyUids: [],
          enemyAdvantageHits: 0,
          enemyAdvantageHitsByUid: {},
          enemyIntents: [],
          pactFactors: escortFactors,
          bossState,
          awaitingAction: 'player',
          skillCooldowns: {},
          triggeredOnceKeys: [],
        },
      };

      // Layer 2 (ui liveAdapter.ts): foes[0] (lead) is NOT boss, bondConditionLabel === null, conditionMet === true
      const vm = projectRunStateToViewModel(st, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      expect(vm.battle?.foes).toHaveLength(2);
      expect(vm.battle?.foes[0]?.isBoss, `${tc.label}: liveAdapter foes[0].isBoss`).toBe(false);
      expect(vm.battle?.foes[1]?.isBoss, `${tc.label}: liveAdapter foes[1].isBoss`).toBe(false);
      expect(vm.battle?.binding?.bondConditionLabel, `${tc.label}: bondConditionLabel`).toBeNull();
      expect(vm.battle?.binding?.conditionMet, `${tc.label}: conditionMet`).toBe(true);
      expect(vm.battle?.binding?.chancePct).toBe(Math.round(combatLeadFactors.chanceBp / 100));

      // Layer 3 (tools/playtest/strategy.ts): DOM-vs-shadow parity returns zero mismatches
      expect(
        verifyDomMatchesShadow(buildBattleDomSnapshotFromViewModel(vm, st), st, {
          selectedTargetIndex: 1,
          checkBindingChance: true,
          context: `r100_4_strict_bossUid_${tc.label}`,
        }),
      ).toEqual([]);
    }

    // (a2) R24 RedTeam P1: whitespace `pactTargetUid: '   '` and legacy `!bossState` whitespace enemy UIDs
    //      MUST align across `combat.ts`, `liveAdapter.ts`, and `strategy.ts` (`isSameEnemy` & `resolveDefaultPactTarget`).
    {
      const leadDistinct = makeCreatureFromSpecies(targetSpecies.id, {
        uid: 'enemy_ws_lead',
        row: 'front',
        hp: 150,
        maxHp: 180,
        shield: 15,
        weakness: 1,
        hostility: 0,
      });
      const escortWhitespace = makeCreatureFromSpecies(targetSpecies.id, {
        uid: '   ',
        row: 'back',
        hp: 70,
        maxHp: 90,
        shield: 0,
        weakness: 2,
        hostility: 0,
      });
      const leadDistinctFactors = computePactFactors(
        leadDistinct,
        baseRun.party,
        baseRun.floorHostility,
        false,
        false,
        2,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
        false,
      );
      const wsPactTargetState: RunState = {
        ...baseRun,
        phase: 'battle',
        battle: {
          encounterId: 'enc_r24_ws_pact_target',
          turn: 2,
          isBoss: false,
          enemies: [leadDistinct, escortWhitespace],
          pactTargetUid: '   ',
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          brokenEnemyUids: [],
          enemyAdvantageHits: 0,
          enemyAdvantageHitsByUid: {},
          enemyIntents: [],
          pactFactors: leadDistinctFactors,
          awaitingAction: 'player',
          skillCooldowns: {},
          triggeredOnceKeys: [],
        },
      };
      // Default target without selectedTargetIndex MUST resolve to lead (enemies[0]), NOT escort (uid: '   ')!
      const vmWsDefault = projectRunStateToViewModel(wsPactTargetState, { content: CONTENT_PACK });
      expect(vmWsDefault.battle?.binding?.targetInstanceId).toBe(leadDistinct.uid);
      expect(
        verifyDomMatchesShadow(
          buildBattleDomSnapshotFromViewModel(vmWsDefault, wsPactTargetState),
          wsPactTargetState,
          { checkBindingChance: true, context: 'r24_ws_pactTargetUid_default' },
        ),
      ).toEqual([]);

      // Legacy `!bossState` boss battle where both lead & escort share whitespace uid `'   '`:
      // ONLY lead (by object identity) is Boss; escort MUST NOT be misclassified as Boss!
      const leadWsBoss = makeCreatureFromSpecies(targetSpecies.id, {
        uid: '   ',
        row: 'front',
        hp: 160,
        maxHp: 200,
        shield: 30,
        weakness: 1,
        hostility: 0,
      });
      const escortWsAdd = makeCreatureFromSpecies(targetSpecies.id, {
        uid: '   ',
        row: 'back',
        hp: 80,
        maxHp: 90,
        shield: 0,
        weakness: 1,
        hostility: 0,
      });
      const legacyWsEnemies = [leadWsBoss, escortWsAdd];
      expect(isBossTargetEnemy(true, legacyWsEnemies, leadWsBoss, undefined, false)).toBe(true);
      expect(isBossTargetEnemy(true, legacyWsEnemies, escortWsAdd, undefined, false)).toBe(false);
      const legacyLeadFactors = computePactFactors(
        leadWsBoss,
        baseRun.party,
        baseRun.floorHostility,
        true,
        false,
        2,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
        false,
      );
      const legacyWsState: RunState = {
        ...baseRun,
        phase: 'battle',
        battle: {
          encounterId: 'enc_r24_legacy_ws_boss',
          turn: 2,
          isBoss: true,
          enemies: legacyWsEnemies,
          pactTargetUid: '   ',
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          brokenEnemyUids: [],
          enemyAdvantageHits: 0,
          enemyAdvantageHitsByUid: {},
          enemyIntents: [],
          pactFactors: legacyLeadFactors,
          awaitingAction: 'player',
          skillCooldowns: {},
          triggeredOnceKeys: [],
        },
      };
      const vmLegacyEscort = projectRunStateToViewModel(legacyWsState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      expect(vmLegacyEscort.battle?.foes[0]?.isBoss).toBe(true);
      expect(vmLegacyEscort.battle?.foes[1]?.isBoss).toBe(false);
      expect(vmLegacyEscort.battle?.binding?.bondConditionLabel).toBeNull();
      expect(vmLegacyEscort.battle?.binding?.conditionMet).toBe(true);
      expect(
        verifyDomMatchesShadow(
          buildBattleDomSnapshotFromViewModel(vmLegacyEscort, legacyWsState),
          legacyWsState,
          { selectedTargetIndex: 1, checkBindingChance: true, context: 'r24_legacy_ws_escort' },
        ),
      ).toEqual([]);
    }

    // (b) Active bossState.charge with blank/whitespace/stale bossUid: decideBattleAction MUST NOT
    //     misclassify enemies[0] as the charging boss (nor hijack focus away from capturable escort).
    const chargeRun = createRun(18407, {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const strongActive: CreatureInstance = {
      ...chargeRun.party.members[0]!,
      atk: 65,
      hp: chargeRun.party.members[0]!.maxHp,
      shield: 20,
      skillIds: ['seal_etch', 'seal_bulwark'],
    };
    const activeCharge: BossChargeState = {
      ...buildBossChargeFromSpec('f5_warden_brazier', 1, 1),
      interruptKinds: ['shield_break'],
      pierceShield: true,
    };

    const makeChargeState = (leadUid: string, bossUid: string): RunState => {
      const lead = makeCreatureFromSpecies(targetSpecies.id, {
        uid: leadUid,
        row: 'front',
        hp: 180,
        maxHp: 220,
        shield: 5,
        weakness: 5,
        hostility: 0,
      });
      const escort = makeCreatureFromSpecies(targetSpecies.id, {
        uid: 'enemy_charge_escort_1',
        row: 'back',
        hp: 120,
        maxHp: 140,
        shield: 0,
        weakness: 5,
        hostility: 0,
      });
      const enemies = [lead, escort];
      const bossState: BossBattleState = {
        archetypeId: 'f5_warden_brazier',
        bossUid,
        phase: 1,
        maxPhases: 3,
        phaseThresholdsBp: [6500, 3000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: activeCharge,
      };
      const leadFactors = computePactFactors(
        lead,
        { ...chargeRun.party, members: [strongActive, chargeRun.party.members[1]!] },
        chargeRun.floorHostility,
        isBossTargetEnemy(true, enemies, lead, bossUid, true),
        false,
        2,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
        isBossPhaseLockedForPact(bossState, lead),
      );
      return {
        ...chargeRun,
        phase: 'battle',
        party: {
          ...chargeRun.party,
          activeIndex: 0,
          members: [strongActive, chargeRun.party.members[1]!],
        },
        battle: {
          encounterId: 'enc_r100_4_charge_guard',
          turn: 2,
          isBoss: true,
          enemies,
          pactTargetUid: lead.uid,
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          brokenEnemyUids: [],
          enemyAdvantageHits: 0,
          enemyAdvantageHitsByUid: {},
          enemyIntents: [],
          pactFactors: leadFactors,
          bossState,
          awaitingAction: 'player',
          skillCooldowns: {},
          triggeredOnceKeys: [],
        },
      };
    };

    // Paired positive control: valid matching bossUid === enemies[0].uid -> decideBattleAction
    // detects activeBossCharge on enemies[0], hijacks focus from escort (idx 1) to idx 0, and
    // casts an interrupting skill instead of attempting pact!
    const validChargingState = makeChargeState('enemy_real_charging_boss', 'enemy_real_charging_boss');
    const mirrorValidFromEscort = new BattleUiMirror();
    mirrorValidFromEscort.selectedTargetIndex = 1;
    mirrorValidFromEscort.hasManualTargetSelection = true;
    const validPlanFromEscort = decideBattleAction(validChargingState, mirrorValidFromEscort);
    expect(validPlanFromEscort.simInput.type).toBe('use_skill');
    expect(mirrorValidFromEscort.selectedTargetIndex).toBe(0);
    const interruptedPreview = step(validChargingState, validPlanFromEscort.simInput, CONTENT_PACK);
    expect(
      interruptedPreview.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted'),
    ).toBe(true);

    // Blank / whitespace / stale bossUid: decideBattleAction MUST NOT treat enemies[0] as the
    // charging boss — keeps escort focus (idx 1) for pact AND permits pacting idx 0 directly!
    for (const tc of strictUidCases) {
      const staleChargeState = makeChargeState(tc.leadUid, tc.bossUid);

      const mirrorEscortFocus = new BattleUiMirror();
      mirrorEscortFocus.selectedTargetIndex = 1;
      mirrorEscortFocus.hasManualTargetSelection = true;
      const escortPlan = decideBattleAction(staleChargeState, mirrorEscortFocus);
      expect(escortPlan.simInput.type, `${tc.label}: must not suppress escort pact`).toBe(
        'attempt_pact',
      );
      if (escortPlan.simInput.type === 'attempt_pact') {
        expect(escortPlan.simInput.targetIndex).toBe(1);
      }
      expect(mirrorEscortFocus.selectedTargetIndex).toBe(1);

      const mirrorLeadFocus = new BattleUiMirror();
      mirrorLeadFocus.selectedTargetIndex = 0;
      mirrorLeadFocus.hasManualTargetSelection = true;
      const leadPlan = decideBattleAction(staleChargeState, mirrorLeadFocus);
      expect(leadPlan.simInput.type, `${tc.label}: must not misclassify enemies[0] as boss`).toBe(
        'attempt_pact',
      );
      if (leadPlan.simInput.type === 'attempt_pact') {
        expect(leadPlan.simInput.targetIndex).toBe(0);
      }
    }
  });

  it('[Gap 2.3b][r100-4] keeps enterBattle on_enter battleWithExtras pactFactors in 3-layer parity with liveAdapter and verifyDomMatchesShadow on real boss entry', () => {
    // Advance legitimately to Floor 3 with `echo_bamboo` (wood, real `on_enter` damage skill
    // `echo_rustle` from CONTENT_PACK) and step onto the Floor 3 `ember_kiln` (earth) boss tile so
    // `enterBattle` executes the `on_enter` passive, triggers `enterAdvantageHits > 0` AND
    // `enterShieldBroken === true`, and enters the `battleWithExtras` recomputation path with `bossState`.
    let state = createRun(18408, {
      starterParty: [{ speciesId: 'echo_bamboo' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    for (let f = 1; f < 3; f += 1) {
      const resolvedBoss = state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      );
      state = step(
        {
          ...state,
          dungeon: {
            ...state.dungeon,
            playerPos: state.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: resolvedBoss,
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
    }
    expect(state.floor).toBe(3);

    // Elevate lead `echo_bamboo` atk just enough for `echo_rustle` (2 hits wood vs earth) to shatter
    // `ember_kiln`'s opening shield on enter without one-shotting the boss out of Phase 1.
    const boostedBamboo: CreatureInstance = {
      ...state.party.members[0]!,
      atk: 42,
      hp: 300,
      maxHp: 300,
    };
    const rawBoss = state.dungeon.encounters.find((enc) => enc.tier === 'boss' && !enc.resolved);
    expect(rawBoss).toBeDefined();
    const bossNode: EncounterNode = { ...rawBoss!, speciesId: 'ember_kiln' };
    const encounters = state.dungeon.encounters.map((enc) =>
      enc.id === bossNode.id ? bossNode : { ...enc, resolved: true },
    );
    const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));

    let entered: RunState | null = null;
    const { width, height, tiles } = state.dungeon;
    for (const d of DIRS) {
      const px = bossNode.pos.x - d.dx;
      const py = bossNode.pos.y - d.dy;
      if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
        continue;
      }
      const candidate = step(
        {
          ...state,
          party: {
            ...state.party,
            activeIndex: 0,
            members: [boostedBamboo, ...state.party.members.slice(1)],
          },
          dungeon: {
            ...state.dungeon,
            playerPos: { x: px, y: py },
            encounters,
            shrines,
          },
        },
        { type: 'move', dir: d.dir },
        CONTENT_PACK,
      );
      if (candidate.phase === 'battle' && candidate.battle !== null) {
        entered = candidate;
        break;
      }
    }

    expect(entered).not.toBeNull();
    const battle = entered!.battle!;
    expect(battle.isBoss).toBe(true);
    expect(battle.bossState?.archetypeId).toBe('f3_kiln');
    expect(battle.bossState?.phase).toBe(1);
    expect(battle.enemyShieldBroken).toBe(true);
    expect(battle.enemyAdvantageHits).toBeGreaterThan(0);
    expect(
      entered!.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_rustle',
      ),
    ).toBe(true);
    expect(entered!.lastEvents.some((ev) => ev.type === 'shield_broken')).toBe(true);

    const bossEnemy = battle.enemies[0]!;
    expect(battle.bossState?.bossUid).toBe(bossEnemy.uid);
    expect(battle.brokenEnemyUids).toContain(bossEnemy.uid);
    expect(battle.pactTargetUid).toBe(bossEnemy.uid);

    // Independent `combat.ts` check matching `enterBattle` `battleWithExtras` (`src/sim/index.ts:5806-5819`)
    const expectedBossFactors = computePactFactors(
      bossEnemy,
      entered!.party,
      entered!.floorHostility,
      isBossTargetEnemy(true, battle.enemies, bossEnemy, battle.bossState?.bossUid, true),
      battle.enemyShieldBroken,
      battle.enemies.filter((e) => e.hp > 0).length,
      CONTENT_PACK,
      battle.enemyAdvantageHits,
      0,
      battle.brokenEnemyUids,
      battle.enemyAdvantageHitsByUid,
      isBossPhaseLockedForPact(battle.bossState, bossEnemy),
    );
    // Real CONTENT_PACK `ember_kiln` defines `bondCondition: { kind: 'hp_below_pct', value: 50 }`;
    // Phase-1 opening shield break leaves HP > 50% so `conditionMet` stays false across all 3 layers.
    expect(battle.pactFactors).toEqual(expectedBossFactors);
    expect(battle.pactFactors.conditionMet).toBe(false);

    // `liveAdapter.ts` + `verifyDomMatchesShadow` parity for lead boss (index 0) and escort (index 1)
    const vmBoss = projectRunStateToViewModel(entered!, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmBoss.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmBoss.battle?.binding?.targetInstanceId).toBe(bossEnemy.uid);
    expect(vmBoss.battle?.binding?.chancePct).toBe(Math.round(battle.pactFactors.chanceBp / 100));
    expect(vmBoss.battle?.binding?.conditionMet).toBe(battle.pactFactors.conditionMet);
    expect(vmBoss.battle?.binding?.bondConditionLabel).toBe(
      formatBondConditionLabel(battle.pactFactors.bondCondition),
    );
    expect(
      verifyDomMatchesShadow(buildBattleDomSnapshotFromViewModel(vmBoss, entered!), entered!, {
        selectedTargetIndex: 0,
        checkBindingChance: true,
        context: 'r100_4_enterBattle_on_enter_boss',
      }),
    ).toEqual([]);

    expect(battle.enemies[1]?.hp ?? 0).toBeGreaterThan(0);
    const vmEscort = projectRunStateToViewModel(entered!, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmEscort.battle?.foes[1]?.isBoss).toBe(false);
    expect(
      verifyDomMatchesShadow(buildBattleDomSnapshotFromViewModel(vmEscort, entered!), entered!, {
        selectedTargetIndex: 1,
        checkBindingChance: true,
        context: 'r100_4_enterBattle_on_enter_escort',
      }),
    ).toEqual([]);

    // Paired sub-case (`R24 RedTeam P2 #2`): clone `CONTENT_PACK` with `ember_kiln.bondCondition = undefined`
    // so `enterBattle` `on_enter` shield break exercises BOTH `isBossTargetEnemy(..., hasBossState=true)`
    // attaching `{ kind: 'shield_broken' }` AND `isBossPhaseLockedForPact` overriding `brokenEnemyUids`
    // (`conditionMet === false` + phase-lock UI label)!
    const packWithoutKilnCond = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'ember_kiln' ? { ...sp, bondCondition: undefined } : sp,
      ),
    };
    let enteredPhaseLock: RunState | null = null;
    for (const d of DIRS) {
      const px = bossNode.pos.x - d.dx;
      const py = bossNode.pos.y - d.dy;
      if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
        continue;
      }
      const candidate = step(
        {
          ...state,
          party: {
            ...state.party,
            activeIndex: 0,
            members: [boostedBamboo, ...state.party.members.slice(1)],
          },
          dungeon: {
            ...state.dungeon,
            playerPos: { x: px, y: py },
            encounters,
            shrines,
          },
        },
        { type: 'move', dir: d.dir },
        packWithoutKilnCond,
      );
      if (candidate.phase === 'battle' && candidate.battle !== null) {
        enteredPhaseLock = candidate;
        break;
      }
    }
    expect(enteredPhaseLock).not.toBeNull();
    const plBattle = enteredPhaseLock!.battle!;
    const plBoss = plBattle.enemies[0]!;
    expect(plBattle.enemyShieldBroken).toBe(true);
    expect(plBattle.brokenEnemyUids).toContain(plBoss.uid);
    expect(plBattle.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    // Despite shield broken on enter, Phase 1/2 `isBossPhaseLockedForPact` MUST hold `conditionMet === false`!
    expect(plBattle.pactFactors.conditionMet).toBe(false);
    const vmPlBoss = projectRunStateToViewModel(enteredPhaseLock!, {
      content: packWithoutKilnCond,
      selectedTargetIndex: 0,
    });
    expect(vmPlBoss.battle?.binding?.conditionMet).toBe(false);
    expect(vmPlBoss.battle?.binding?.bondConditionLabel).toBe('需先将镇守压入终阶（当前 1/2 阶）');
    expect(
      verifyDomMatchesShadow(
        buildBattleDomSnapshotFromViewModel(vmPlBoss, enteredPhaseLock!),
        enteredPhaseLock!,
        {
          selectedTargetIndex: 0,
          checkBindingChance: true,
          context: 'r100_4_enterBattle_on_enter_phase_locked_fallback',
        },
      ),
    ).toEqual([]);
  });

  it('[R26 #5][P2] live step() refreshes battle.pactTargetUid after killing current target & strategy recomputes fresh factors if pactTargetUid is stale/dead', () => {
    // (a) Real multi-enemy battle via step(): killing the current `pactTargetUid` enemy MUST advance
    // `battle.pactTargetUid` to a living enemy UID (never leaving a stale dead UID while foes survive).
    let multiBattle: RunState | null = null;
    for (let seed = 700; seed < 900 && multiBattle === null; seed += 1) {
      let cur = createRun(seed, {
        content: CONTENT_PACK,
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
      });
      for (let i = 0; i < 60; i += 1) {
        if (cur.phase === 'battle' && cur.battle !== null) {
          if (cur.battle.enemies.filter((e) => e.hp > 0).length >= 2) {
            multiBattle = cur;
            break;
          }
          break;
        }
        const plan = decideExploreAction(cur, { stepsOnFloor: i, battlesOnFloor: 0 });
        cur = step(cur, plan.simInput, CONTENT_PACK);
      }
    }
    expect(multiBattle).not.toBeNull();
    const b0 = multiBattle!.battle!;
    const lead0 = b0.enemies[0]!;
    const second0 = b0.enemies[1]!;
    const lethalPartyLead = {
      ...multiBattle!.party.members[0]!,
      atk: 9999,
      hp: 9999,
      maxHp: 9999,
    };
    // Normalize relics to [] so `pactBonusBp = 0` is deterministic regardless of Floor 1 shrines
    // encountered during seed search (`R25 RedTeam P2-3`).
    const preKill: RunState = {
      ...multiBattle!,
      relics: [],
      relicSynergyMode: false,
      party: {
        ...multiBattle!.party,
        activeIndex: 0,
        members: [lethalPartyLead, ...multiBattle!.party.members.slice(1)],
      },
      battle: {
        ...b0,
        awaitingAction: 'player',
        pactTargetUid: lead0.uid,
        enemies: [
          { ...lead0, hp: 1, shield: 0 },
          { ...second0, hp: 9999, maxHp: 9999 },
          ...b0.enemies.slice(2),
        ],
      },
    };
    const afterKill = step(preKill, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(afterKill.phase).toBe('battle');
    expect(afterKill.battle).not.toBeNull();
    expect(afterKill.battle!.enemies[0]!.hp).toBe(0);
    expect(afterKill.battle!.enemies[1]!.hp).toBeGreaterThan(0);
    expect(afterKill.battle!.pactTargetUid).toBe(second0.uid);

    // (b) Synthetic stale dead `pactTargetUid` + poisoned cached `pactFactors` (`chanceBp: 9900`):
    // `strategy.ts` MUST NOT reuse stale `battle.pactFactors` for living enemy index 1; it recomputes
    // fresh factors matching `computePactFactors` for `second0`.
    const poisonedBattle: RunState = {
      ...afterKill,
      battle: {
        ...afterKill.battle!,
        pactTargetUid: lead0.uid, // stale dead foe UID!
        pactFactors: {
          ...afterKill.battle!.pactFactors,
          chanceBp: 9900,
          conditionMet: true,
        },
      },
    };
    const freshSecondFactors = computePactFactors(
      poisonedBattle.battle!.enemies[1]!,
      poisonedBattle.party,
      poisonedBattle.floorHostility,
      false,
      poisonedBattle.battle!.enemyShieldBroken,
      poisonedBattle.battle!.enemies.filter((e) => e.hp > 0).length,
      CONTENT_PACK,
      poisonedBattle.battle!.enemyAdvantageHits,
      0,
      poisonedBattle.battle!.brokenEnemyUids,
      poisonedBattle.battle!.enemyAdvantageHitsByUid,
      false,
    );
    const freshPct = Math.round(freshSecondFactors.chanceBp / 100);
    expect(freshPct).not.toBe(99);
    const domWithFreshChance = buildBattleDomSnapshotFromViewModel(
      projectRunStateToViewModel(afterKill, { content: CONTENT_PACK, selectedTargetIndex: 1 }),
      afterKill,
    );
    // `verifyDomMatchesShadow` against `poisonedBattle` MUST expect `freshPct` (passes against fresh DOM)
    // and MUST reject the stale poisoned `99%` chance!
    expect(
      verifyDomMatchesShadow(
        { ...domWithFreshChance, bindingChancePct: freshPct },
        poisonedBattle,
        { selectedTargetIndex: 1, checkBindingChance: true, context: 'r26_5_stale_pact_uid_fresh' },
      ),
    ).toEqual([]);
    const staleDomErrs = verifyDomMatchesShadow(
      { ...domWithFreshChance, bindingChancePct: 99 },
      poisonedBattle,
      { selectedTargetIndex: 1, checkBindingChance: true, context: 'r26_5_stale_pact_uid_poison' },
    );
    expect(
      staleDomErrs.some((e) => e.includes('binding chance mismatch') && e.includes(`shadow=${freshPct}%`)),
    ).toBe(true);
  });
});

// =============================================================================
// Guard #2 — R85 (0b4f4c86 + 4ea723d8) Blood Pact Altar & Vault Skim Parity
// =============================================================================

describe('[Guard #2][R85] Blood Pact Altar & Vault Skim bot-vs-sim integration parity', () => {
  it('rejects sight_pact at visionRadius >= 10 without vision relics and exits cleanly via step()', () => {
    const { state: baseState, altar } = findSeedWithAltarKind('sight_pact', 18500, {
      trapMode: true,
    });
    const entered = stepOntoTile(baseState, altar.pos, CONTENT_PACK);
    expect(entered.altarMode).toBe(true);
    expect(entered.trapMode).toBe(true);
    expect(entered.pendingAltarId).toBe(altar.id);
    expect((entered.dungeon.traps ?? []).some((t) => !t.triggered && !t.disarmed)).toBe(true);

    // Baseline: visionRadius < 10 and healthy party -> strategy accepts sight_pact
    const lowVisionState: RunState = {
      ...entered,
      relics: [],
      dungeon: {
        ...entered.dungeon,
        visionRadius: 7,
      },
    };
    expect(shouldAcceptBloodPactAltar(lowVisionState, altar)).toBe(true);
    const acceptPlan = decideExploreAction(lowVisionState, { stepsOnFloor: 1, battlesOnFloor: 0 });
    expect(acceptPlan.simInput).toEqual({ type: 'choose_altar', choice: 'offer' });

    // R85 (4ea723d8): visionRadius >= 10 with zero vision relics + all nodes explored +
    // all traps already `visible: true` -> strategy refuses sight_pact, plans 'leave',
    // sim rejects forced 'offer' (`sight_pact_no_effect`), and step() exits cleanly with 0 HP lost.
    const cappedSightState: RunState = {
      ...entered,
      relics: [],
      dungeon: {
        ...entered.dungeon,
        visionRadius: 10,
        explored: markAllSpecialNodesExplored(entered.dungeon),
        traps: (entered.dungeon.traps ?? []).map((t) => ({ ...t, visible: true })),
      },
    };
    expect(shouldAcceptBloodPactAltar(cappedSightState, altar)).toBe(false);

    const leavePlan = decideExploreAction(cappedSightState, { stepsOnFloor: 1, battlesOnFloor: 0 });
    expect(leavePlan.keys).toEqual(['Digit2']);
    expect(leavePlan.simInput).toEqual({ type: 'choose_altar', choice: 'leave' });

    // Cross-check sim guard (0b4f4c86) & UI projection: forced 'offer' on zero-yield sight_pact is ignored
    const forcedOffer = step(cappedSightState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(forcedOffer.pendingAltarId).toBe(altar.id);
    expect(forcedOffer.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'action_ignored',
        inputType: 'choose_altar',
        reason: 'sight_pact_no_effect',
      }),
    );
    const vmBlockedSight = projectRunStateToViewModel(cappedSightState, { content: CONTENT_PACK });
    expect(vmBlockedSight.altarOffer?.offerBlockedReason).toBeTruthy();

    // [QA-R44-6] & [QA-R47-3] @mon-core ec0f2e30 + 7c099cec non-vacuous 4-layer parity:
    // At visionRadius === 10 with ONLY spent/already-visible features sitting on UNEXPLORED tiles
    // (claimed: true shrine, visible: true active trap, AND unexplored self-altar tile),
    // hasEffectiveSightPactTarget MUST return false, sim MUST reject offer with `sight_pact_no_effect`,
    // liveAdapter MUST expose truthy `offerBlockedReason`, and strategy MUST decline & plan `'leave'`!
    const spentAndVisibleTrapExplored = [...cappedSightState.dungeon.explored];
    const width = cappedSightState.dungeon.width;
    const altarTileIdx = altar.pos.y * width + altar.pos.x;
    spentAndVisibleTrapExplored[altarTileIdx] = false;
    const spentShrines = (cappedSightState.dungeon.shrines ?? []).map((s, idx) => {
      if (idx === 0) {
        spentAndVisibleTrapExplored[s.pos.y * width + s.pos.x] = false;
        return { ...s, claimed: true };
      }
      return s;
    });
    expect(spentShrines.some((s) => s.claimed)).toBe(true);
    const firstActiveTrapForR44 = (cappedSightState.dungeon.traps ?? []).find(
      (t) => !t.triggered && !t.disarmed,
    );
    expect(firstActiveTrapForR44).toBeDefined();
    spentAndVisibleTrapExplored[firstActiveTrapForR44!.pos.y * width + firstActiveTrapForR44!.pos.x] = false;
    const spentPoiUnexploredTrapState: RunState = {
      ...cappedSightState,
      dungeon: {
        ...cappedSightState.dungeon,
        visionRadius: 10,
        explored: spentAndVisibleTrapExplored,
        shrines: spentShrines,
        traps: (cappedSightState.dungeon.traps ?? []).map((t) => ({ ...t, visible: true })),
      },
    };
    expect(hasEffectiveSightPactTarget(spentPoiUnexploredTrapState, altar.id)).toBe(false);
    expect(shouldAcceptBloodPactAltar(spentPoiUnexploredTrapState, altar)).toBe(false);
    const spentLeavePlan = decideExploreAction(spentPoiUnexploredTrapState, {
      stepsOnFloor: 1,
      battlesOnFloor: 0,
    });
    expect(spentLeavePlan.simInput).toEqual({ type: 'choose_altar', choice: 'leave' });
    const forcedSpentOffer = step(
      spentPoiUnexploredTrapState,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    expect(forcedSpentOffer.pendingAltarId).toBe(altar.id);
    expect(forcedSpentOffer.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'action_ignored',
        inputType: 'choose_altar',
        reason: 'sight_pact_no_effect',
      }),
    );
    const vmSpentBlocked = projectRunStateToViewModel(spentPoiUnexploredTrapState, {
      content: CONTENT_PACK,
    });
    expect(vmSpentBlocked.altarOffer?.offerBlockedReason).toBeTruthy();

    // Paired positive control #1: flipping a single active trap to `visible: false` at visionRadius === 10
    // makes `hasEffectiveSightPactTarget` return true (3-layer parity with liveAdapter & sim!),
    // while `shouldAcceptBloodPactAltar` still conservatively preserves party HP at visionRadius >= 10!
    const firstActiveTrapIdx = (cappedSightState.dungeon.traps ?? []).findIndex(
      (t) => !t.triggered && !t.disarmed,
    );
    expect(firstActiveTrapIdx).toBeGreaterThanOrEqual(0);
    const hiddenTrapSightState: RunState = {
      ...cappedSightState,
      dungeon: {
        ...cappedSightState.dungeon,
        traps: (cappedSightState.dungeon.traps ?? []).map((t, idx) =>
          idx === firstActiveTrapIdx ? { ...t, visible: false } : t,
        ),
      },
    };
    expect(hasEffectiveSightPactTarget(hiddenTrapSightState, altar.id)).toBe(true);
    expect(shouldAcceptBloodPactAltar(hiddenTrapSightState, altar)).toBe(false);
    const vmEligibleSight = projectRunStateToViewModel(hiddenTrapSightState, {
      content: CONTENT_PACK,
    });
    expect(vmEligibleSight.altarOffer?.offerBlockedReason).toBeUndefined();
    const offeredWithHiddenTrap = step(
      hiddenTrapSightState,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    expect(offeredWithHiddenTrap.pendingAltarId).toBeUndefined();
    expect(offeredWithHiddenTrap.dungeon.traps?.[firstActiveTrapIdx]?.visible).toBe(true);
    expect(offeredWithHiddenTrap.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'altar_resolved',
        altarId: altar.id,
        kind: 'sight_pact',
        choice: 'offer',
        revealedTraps: 1,
      }),
    );

    // Paired positive control #2: an UNCLAIMED shrine sitting on an unexplored tile at visionRadius === 10
    // (with all traps already visible) MUST satisfy `hasEffectiveSightPactTarget === true` === liveAdapter === sim!
    const liveUnexploredShrines = (cappedSightState.dungeon.shrines ?? []).map((s, idx) =>
      idx === 0 ? { ...s, claimed: false } : s,
    );
    expect(liveUnexploredShrines.length).toBeGreaterThan(0);
    const liveShrineExplored = [...cappedSightState.dungeon.explored];
    liveShrineExplored[liveUnexploredShrines[0]!.pos.y * width + liveUnexploredShrines[0]!.pos.x] = false;
    const liveUnexploredShrineState: RunState = {
      ...cappedSightState,
      dungeon: {
        ...cappedSightState.dungeon,
        visionRadius: 10,
        explored: liveShrineExplored,
        shrines: liveUnexploredShrines,
        traps: (cappedSightState.dungeon.traps ?? []).map((t) => ({ ...t, visible: true })),
      },
    };
    expect(hasEffectiveSightPactTarget(liveUnexploredShrineState, altar.id)).toBe(true);
    const vmLiveShrine = projectRunStateToViewModel(liveUnexploredShrineState, { content: CONTENT_PACK });
    expect(vmLiveShrine.altarOffer?.offerBlockedReason).toBeUndefined();
    const offeredWithLiveShrine = step(
      liveUnexploredShrineState,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    expect(offeredWithLiveShrine.pendingAltarId).toBeUndefined();
    expect(offeredWithLiveShrine.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'altar_resolved',
        altarId: altar.id,
        kind: 'sight_pact',
        choice: 'offer',
      }),
    );

    // Paired positive/negative control #3: sub-cap visionRadius (<10) always has effect, and secretRoomMode
    // gates unclaimed unrevealed secret room crackedWallPos parity identically across strategy/UI/sim.
    expect(
      hasEffectiveSightPactTarget(
        { ...spentPoiUnexploredTrapState, dungeon: { ...spentPoiUnexploredTrapState.dungeon, visionRadius: 8 } },
        altar.id,
      ),
    ).toBe(true);
    const srPos = { x: 0, y: 0 };
    const srExplored = [...cappedSightState.dungeon.explored];
    srExplored[0] = false;
    const srBase: RunState = {
      ...cappedSightState,
      secretRoomMode: true,
      dungeon: {
        ...cappedSightState.dungeon,
        visionRadius: 10,
        explored: srExplored,
        traps: (cappedSightState.dungeon.traps ?? []).map((t) => ({ ...t, visible: true })),
        secretRooms: [
          {
            id: 'r47_sr_1',
            pos: { x: 1, y: 0 },
            crackedWallPos: srPos,
            chamberTiles: [{ x: 1, y: 0 }],
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
        ],
      },
    };
    expect(hasEffectiveSightPactTarget(srBase, altar.id)).toBe(true);
    expect(projectRunStateToViewModel(srBase, { content: CONTENT_PACK }).altarOffer?.offerBlockedReason).toBeUndefined();
    const srModeOff: RunState = { ...srBase, secretRoomMode: false };
    expect(hasEffectiveSightPactTarget(srModeOff, altar.id)).toBe(false);
    expect(projectRunStateToViewModel(srModeOff, { content: CONTENT_PACK }).altarOffer?.offerBlockedReason).toBeTruthy();

    // Stepping bot's leave plan closes the modal cleanly with 0 HP sacrificed
    const hpBefore = cappedSightState.party.members.map((m) => m.hp);
    const exited = step(cappedSightState, leavePlan.simInput, CONTENT_PACK);
    expect(exited.pendingAltarId).toBeUndefined();
    expect(exited.party.members.map((m) => m.hp)).toEqual(hpBefore);
    expect(exited.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'altar_resolved',
        altarId: altar.id,
        choice: 'leave',
        hpSacrificed: 0,
      }),
    );
  });

  it('pivots immediately from offer to leave on choose_altar action_ignored and exits via step() with zero infinite loop', () => {
    const { state: baseState, altar } = findSeedWithAltarKind('vitality_pact', 18540);
    const entered = stepOntoTile(baseState, altar.pos, CONTENT_PACK);
    expect(entered.altarMode).toBe(true);
    expect(entered.pendingAltarId).toBe(altar.id);

    // 1. Real 1-HP sim rejection -> bot recovery -> step() clean exit
    const oneHpState: RunState = {
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m) => ({ ...m, hp: 1 })),
      },
    };
    const simRejected = step(oneHpState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(simRejected.pendingAltarId).toBe(altar.id);
    expect(simRejected.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'choose_altar',
      reason: 'insufficient_hp',
    });

    const vmOneHp = projectRunStateToViewModel(simRejected, { content: CONTENT_PACK });
    expect(vmOneHp.altarOffer?.offerBlockedReason).toBeTruthy();

    const oneHpRecoveryPlan = decideExploreAction(simRejected, {
      stepsOnFloor: 2,
      battlesOnFloor: 0,
    });
    expect(oneHpRecoveryPlan.keys).toEqual(['Digit2']);
    expect(oneHpRecoveryPlan.simInput).toEqual({ type: 'choose_altar', choice: 'leave' });

    const oneHpExited = step(simRejected, oneHpRecoveryPlan.simInput, CONTENT_PACK);
    expect(oneHpExited.pendingAltarId).toBeUndefined();
    expect(oneHpExited.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'altar_resolved',
        altarId: altar.id,
        choice: 'leave',
        hpSacrificed: 0,
      }),
    );

    // 2. Even on a healthy party where shouldAcceptBloodPactAltar() is true, an action_ignored
    //    choose_altar event in state.lastEvents MUST force decideExploreAction to pivot to 'leave'.
    expect(shouldAcceptBloodPactAltar(entered, altar)).toBe(true);
    const normalHealthyPlan = decideExploreAction(entered, { stepsOnFloor: 1, battlesOnFloor: 0 });
    expect(normalHealthyPlan.simInput).toEqual({ type: 'choose_altar', choice: 'offer' });

    const healthyAfterIgnored: RunState = {
      ...entered,
      lastEvents: [
        { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
      ],
    };
    const pivotPlan = decideExploreAction(healthyAfterIgnored, {
      stepsOnFloor: 2,
      battlesOnFloor: 0,
    });
    expect(pivotPlan.keys).toEqual(['Digit2']);
    expect(pivotPlan.simInput).toEqual({ type: 'choose_altar', choice: 'leave' });

    const pivotedExited = step(healthyAfterIgnored, pivotPlan.simInput, CONTENT_PACK);
    expect(pivotedExited.pendingAltarId).toBeUndefined();
    expect(pivotedExited.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'altar_resolved',
        altarId: altar.id,
        choice: 'leave',
        hpSacrificed: 0,
      }),
    );

    // Next explore tick must NOT deadlock or re-emit choose_altar
    const followUpPlan = decideExploreAction(pivotedExited, {
      stepsOnFloor: 3,
      battlesOnFloor: 0,
    });
    expect(followUpPlan.simInput.type).not.toBe('choose_altar');
  });

  it('resolves pending vaultMode: true choices via decideExploreAction + step() cleanly (skim non-rare pool cap + plunder)', () => {
    const pendingVault = findPendingVaultState(18600);
    const vaultId = pendingVault.pendingVaultId!;
    expect(pendingVault.vaultMode).toBe(true);
    expect(vaultId).toBeTruthy();

    // Case A: All common + uncommon relics already owned, high hostility -> bot picks 'skim',
    // sim honors R85 (0b4f4c86) by refusing to award rare/boss relics and heals lead +15% instead!
    const allNonRareHeld: readonly RelicInstance[] = CONTENT_PACK.relics
      .filter((r) => r.rarity === 'common' || r.rarity === 'uncommon')
      .map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
    const leadMember = pendingVault.party.members[0]!;
    const injuredLeadHp = Math.max(1, Math.floor(leadMember.maxHp * 0.4));
    const skimState: RunState = {
      ...pendingVault,
      floorHostility: 45,
      relics: allNonRareHeld,
      party: {
        ...pendingVault.party,
        members: [{ ...leadMember, hp: injuredLeadHp }, ...pendingVault.party.members.slice(1)],
      },
    };

    const vmSkim = projectRunStateToViewModel(skimState, { content: CONTENT_PACK });
    expect(vmSkim.pendingVault?.hasUnownedCommonRelic).toBe(false);
    expect(vmSkim.pendingVault?.hasUnownedUncommonRelic).toBe(false);
    expect(vmSkim.pendingVault?.hasUnownedHighTierRelic).toBe(true);
    expect(vmSkim.pendingVault?.skimFallbackHeal).toBeGreaterThan(0);

    const skimPlan = decideExploreAction(skimState, { stepsOnFloor: 4, battlesOnFloor: 0 });
    expect(skimPlan.keys).toEqual(['Digit2']);
    expect(skimPlan.simInput).toEqual({ type: 'choose_vault', choice: 'skim' });

    const afterSkim = step(skimState, skimPlan.simInput, CONTENT_PACK);
    expect(afterSkim.pendingVaultId).toBeUndefined();
    expect(afterSkim.relics).toHaveLength(allNonRareHeld.length); // Zero rare/boss relic leak!
    expect(afterSkim.party.members[0]!.hp).toBeGreaterThan(injuredLeadHp);
    expect(afterSkim.dungeon.vaults?.find((v) => v.id === vaultId)?.opened).toBe(true);
    expect(afterSkim.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'vault_resolved',
        vaultId,
        choice: 'skim',
      }),
    );

    const postSkimPlan = decideExploreAction(afterSkim, { stepsOnFloor: 5, battlesOnFloor: 0 });
    expect(postSkimPlan.simInput.type).not.toBe('choose_vault');

    // Case B: Healthy party & low hostility -> bot picks 'plunder' and resolves cleanly
    const plunderState: RunState = {
      ...pendingVault,
      floorHostility: 0,
    };
    const plunderPlan = decideExploreAction(plunderState, { stepsOnFloor: 4, battlesOnFloor: 0 });
    expect(plunderPlan.keys).toEqual(['Digit1']);
    expect(plunderPlan.simInput).toEqual({ type: 'choose_vault', choice: 'plunder' });

    const afterPlunder = step(plunderState, plunderPlan.simInput, CONTENT_PACK);
    expect(afterPlunder.pendingVaultId).toBeUndefined();
    expect(afterPlunder.relics.length).toBe(plunderState.relics.length + 1);
    expect(afterPlunder.floorHostility).toBe(plunderState.floorHostility + 8);
    expect(afterPlunder.dungeon.vaults?.find((v) => v.id === vaultId)?.opened).toBe(true);
    expect(afterPlunder.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'vault_resolved',
        vaultId,
        choice: 'plunder',
        hostilityDelta: 8,
      }),
    );

    const postPlunderPlan = decideExploreAction(afterPlunder, {
      stepsOnFloor: 5,
      battlesOnFloor: 0,
    });
    expect(postPlunderPlan.simInput.type).not.toBe('choose_vault');
  });
});

// =============================================================================
// Guard #3 — R14 (67641249) Boss Turn-2 Phase-3 Anti-Tamper Save/Load Guard
// =============================================================================

describe('[Guard #3][R14] 5F Boss Turn-2 Phase-3 anti-tamper save/load guard', () => {
  it('roundtrips legitimate 5F f5_abyss_fume Turn-1/Phase-1 saves cleanly, then rejects forged Turn-2/Phase-3 tampered saves', () => {
    // Include `echo_eave` (has `echo_wind` on_turn_end damage + `echo_bell` echoRatio) so
    // `partyCanTriggerMultiBossPhaseOnTurn1` evaluates to `true`, isolating Case 3's
    // `!hasBossDamageInP2BeforeP3` check (`src/save/storage.ts:8209`) with a paired positive control.
    const turn1Boss = enterFloor5Boss(20001, 'corrode_fume', [
      'seal_stele',
      'seal_ink',
      'echo_eave',
    ]);
    expect(turn1Boss.phase).toBe('battle');
    expect(turn1Boss.floor).toBe(5);
    expect(turn1Boss.battle?.turn).toBe(1);
    expect(turn1Boss.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
    expect(turn1Boss.battle?.bossState?.phase).toBe(1);

    // 1. Legitimate Turn-1/Phase-1 save/load round-trip MUST succeed
    const storage = createMemoryStorage();
    expect(saveRunState(turn1Boss, storage)).toEqual({ ok: true });
    const loadedT1 = loadRunSave(storage);
    expect(loadedT1.status).toBe('ok');
    if (loadedT1.status === 'ok') {
      expect(stateHash(loadedT1.data.state)).toBe(stateHash(turn1Boss));
      expect(loadedT1.data.state.battle?.turn).toBe(1);
      expect(loadedT1.data.state.battle?.bossState?.phase).toBe(1);
    }

    // Advance one non-damaging turn (seal_bulwark) -> legitimate Turn-2/Phase-1 baseline
    const bulwarkIdx = turn1Boss.party.members[0]!.skillIds.indexOf('seal_bulwark');
    expect(bulwarkIdx).toBeGreaterThanOrEqual(0);
    const turn2Clean = step(turn1Boss, { type: 'use_skill', skillIndex: bulwarkIdx }, CONTENT_PACK);
    expect(turn2Clean.phase).toBe('battle');
    expect(turn2Clean.battle?.turn).toBe(2);
    expect(turn2Clean.battle?.bossState?.phase).toBe(1);
    expect(turn2Clean.stats.damageDealt).toBe(0);

    const t2Storage = createMemoryStorage();
    expect(saveRunState(turn2Clean, t2Storage)).toEqual({ ok: true });
    expect(loadRunSave(t2Storage).status).toBe('ok');

    // 2. Tamper saved JSON to forge impossible Turn-2 Phase-3 (damageDealt === 0, valid stateHash)
    const boss0 = turn2Clean.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2Tr = spec.phaseTransitions.find((t) => t.phase === 2)!;
    const p3Tr = spec.phaseTransitions.find((t) => t.phase === 3)!;
    const p3ChargeSpec = spec.phaseCharges[3]!;
    const p3ThresholdHp = Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000);
    const summonUnit = buildValidSummonUnit(
      'corrode_moss',
      boss0.powerScaleBp ?? 6100,
      p2Tr.summon!.scaleRatioBp,
      5,
      'enemy_summon_1_deadbeef',
    );
    const forgedBossUnit: CreatureInstance = {
      ...boss0,
      hp: p3ThresholdHp,
      element: 'wood',
      shield: p3Tr.shieldGain + p3ChargeSpec.chargeShieldGain,
      def: boss0.def + (p2Tr.defDelta ?? 0) + (p3Tr.defDelta ?? 0),
      spd: boss0.spd + p2Tr.spdDelta + p3Tr.spdDelta,
      skillIds: [...p3Tr.phaseSkillIds!],
    };
    const forgedTurn2P3ZeroDmg: RunState = withConsistentBattleMeta({
      ...turn2Clean,
      battle: {
        ...turn2Clean.battle!,
        enemies: [forgedBossUnit, ...turn2Clean.battle!.enemies.slice(1), summonUnit],
        bossState: {
          ...turn2Clean.battle!.bossState!,
          phase: 3,
          summonCount: 1,
          turnsSinceCharge: 0,
          charge: buildBossChargeFromSpec('f5_abyss_fume', 3, 2),
        },
      },
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: boss0.uid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: p3Tr.shieldGain,
          spdDelta: p3Tr.spdDelta,
        },
        {
          type: 'boss_element_shifted',
          bossUid: boss0.uid,
          fromElement: 'water',
          toElement: 'wood',
          phase: 3,
        },
        {
          type: 'boss_charge_started',
          bossUid: boss0.uid,
          ultimateId: p3ChargeSpec.ultimateId,
          element: p3ChargeSpec.element,
          remainingTurns: p3ChargeSpec.chargeTurns,
          shieldGained: p3ChargeSpec.chargeShieldGain,
          interruptKinds: [...p3ChargeSpec.interruptKinds],
        },
      ],
    });

    const tamperedStorageA = createMemoryStorage();
    writeTamperedRunPayload(tamperedStorageA, forgedTurn2P3ZeroDmg);
    const loadResA = loadRunSave(tamperedStorageA);
    expect(loadResA.status).not.toBe('ok');
    expect(loadResA.status).toBe('corrupted');
    expect(saveRunState(forgedTurn2P3ZeroDmg, createMemoryStorage()).ok).toBe(false);

    // 3. Even with a Turn-1 multi-phase capable party (`echo_eave`), sufficient `damageDealt`,
    //    `enemyShieldBroken`, and `boss_phase_changed(1->2)`, omitting positive damage BETWEEN
    //    `1->2` and `2->3` MUST still be rejected by `!hasBossDamageInP2BeforeP3` (67641249)!
    const sufficientPhase3Damage = Math.max(120, boss0.maxHp - p3ThresholdHp + 20);
    const echoMember = turn2Clean.party.members[2]!;
    expect(echoMember.speciesId).toBe('echo_eave');
    const preP2DamageEvent = {
      type: 'attack_resolved' as const,
      actorUid: turn2Clean.party.members[0]!.uid,
      targetUid: boss0.uid,
      skillId: turn2Clean.party.members[0]!.skillIds[0]!,
      damage: 60,
      relation: 'neutral' as const,
      isCrit: false,
      blockedByShield: 0,
    };
    const p1ToP2Event = {
      type: 'boss_phase_changed' as const,
      bossUid: boss0.uid,
      archetypeId: 'f5_abyss_fume' as const,
      fromPhase: 1 as const,
      toPhase: 2 as const,
      shieldGained: p2Tr.shieldGain,
      spdDelta: p2Tr.spdDelta,
    };
    const interPhaseDamageEvent = {
      type: 'attack_resolved' as const,
      actorUid: echoMember.uid,
      targetUid: boss0.uid,
      skillId: 'echo_wind',
      damage: 40,
      relation: 'neutral' as const,
      isCrit: false,
      blockedByShield: 0,
    };
    const p2ToP3TailEvents = [
      {
        type: 'boss_phase_changed' as const,
        bossUid: boss0.uid,
        archetypeId: 'f5_abyss_fume' as const,
        fromPhase: 2 as const,
        toPhase: 3 as const,
        shieldGained: p3Tr.shieldGain,
        spdDelta: p3Tr.spdDelta,
      },
      {
        type: 'boss_element_shifted' as const,
        bossUid: boss0.uid,
        fromElement: 'water' as const,
        toElement: 'wood' as const,
        phase: 3 as const,
      },
      {
        type: 'boss_charge_started' as const,
        bossUid: boss0.uid,
        ultimateId: p3ChargeSpec.ultimateId,
        element: p3ChargeSpec.element,
        remainingTurns: p3ChargeSpec.chargeTurns,
        shieldGained: p3ChargeSpec.chargeShieldGain,
        interruptKinds: [...p3ChargeSpec.interruptKinds],
      },
    ];

    const forgedMissingInterPhaseDamage: RunState = withConsistentBattleMeta({
      ...forgedTurn2P3ZeroDmg,
      stats: { ...forgedTurn2P3ZeroDmg.stats, damageDealt: sufficientPhase3Damage },
      battle: {
        ...forgedTurn2P3ZeroDmg.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [boss0.uid],
      },
      lastEvents: [preP2DamageEvent, p1ToP2Event, ...p2ToP3TailEvents],
    });

    const tamperedStorageB = createMemoryStorage();
    writeTamperedRunPayload(tamperedStorageB, forgedMissingInterPhaseDamage);
    const loadResB = loadRunSave(tamperedStorageB);
    expect(loadResB.status).not.toBe('ok');
    expect(loadResB.status).toBe('corrupted');
    expect(saveRunState(forgedMissingInterPhaseDamage, createMemoryStorage()).ok).toBe(false);

    // Paired positive control: IDENTICAL to `forgedMissingInterPhaseDamage` except inserting
    // one positive `attack_resolved` on `boss0.uid` between `1->2` and `2->3` -> MUST pass!
    // Proves `!hasBossDamageInP2BeforeP3` (`src/save/storage.ts:8209`) is the exact discriminator.
    const validTurn2P3WithInterPhaseDamage: RunState = {
      ...forgedMissingInterPhaseDamage,
      lastEvents: [preP2DamageEvent, p1ToP2Event, interPhaseDamageEvent, ...p2ToP3TailEvents],
    };
    const pairedControlStorage = createMemoryStorage();
    writeTamperedRunPayload(pairedControlStorage, validTurn2P3WithInterPhaseDamage);
    const loadResControl = loadRunSave(pairedControlStorage);
    expect(loadResControl.status).toBe('ok');
    expect(saveRunState(validTurn2P3WithInterPhaseDamage, createMemoryStorage())).toEqual({
      ok: true,
    });
  });

  it('roundtrips legitimate 5F f5_warden_brazier Turn-1/Phase-1 saves cleanly, then rejects forged Turn-2/Phase-3 tampered JSON', () => {
    const brazierT1 = enterFloor5Boss(20003, 'ember_brazier', [
      'seal_stele',
      'seal_ink',
      'echo_eave',
    ]);
    expect(brazierT1.phase).toBe('battle');
    expect(brazierT1.floor).toBe(5);
    expect(brazierT1.battle?.turn).toBe(1);
    expect(brazierT1.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
    expect(brazierT1.battle?.bossState?.phase).toBe(1);

    const storage = createMemoryStorage();
    expect(saveRunState(brazierT1, storage)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(brazierT1));
    }

    const bulwarkIdx = brazierT1.party.members[0]!.skillIds.indexOf('seal_bulwark');
    expect(bulwarkIdx).toBeGreaterThanOrEqual(0);
    const brazierT2 = step(brazierT1, { type: 'use_skill', skillIndex: bulwarkIdx }, CONTENT_PACK);
    expect(brazierT2.battle?.turn).toBe(2);
    expect(brazierT2.battle?.bossState?.phase).toBe(1);
    expect(brazierT2.stats.damageDealt).toBe(0);

    const boss0 = brazierT2.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_warden_brazier')!;
    const p2Tr = spec.phaseTransitions.find((t) => t.phase === 2)!;
    const p3Tr = spec.phaseTransitions.find((t) => t.phase === 3)!;
    const p3ChargeSpec = spec.phaseCharges[3]!;
    const p3ThresholdHp = Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000);
    const summonUnit = buildValidSummonUnit(
      'ember_candle',
      boss0.powerScaleBp ?? 6100,
      p2Tr.summon!.scaleRatioBp,
      5,
      'enemy_summon_1_brazier1',
    );
    // Boss shield MUST be >= `p3ChargeSpec.chargeShieldGain` (90) so fresh Phase-3 charge
    // satisfies `isValidBossBattleStateForSave` (`src/save/storage.ts:3142-3147`) cleanly.
    const validP3ChargedShield = p3Tr.shieldGain + p3ChargeSpec.chargeShieldGain;
    expect(validP3ChargedShield).toBeGreaterThanOrEqual(p3ChargeSpec.chargeShieldGain);
    const forgedBrazierP3: RunState = withConsistentBattleMeta({
      ...brazierT2,
      battle: {
        ...brazierT2.battle!,
        enemies: [
          {
            ...boss0,
            hp: p3ThresholdHp,
            element: 'earth',
            shield: validP3ChargedShield,
            def: boss0.def + (p2Tr.defDelta ?? 0) + (p3Tr.defDelta ?? 0),
            spd: boss0.spd + p2Tr.spdDelta + p3Tr.spdDelta,
            skillIds: [...p3Tr.phaseSkillIds!],
          },
          ...brazierT2.battle!.enemies.slice(1),
          summonUnit,
        ],
        bossState: {
          ...brazierT2.battle!.bossState!,
          phase: 3,
          summonCount: 1,
          turnsSinceCharge: 0,
          charge: buildBossChargeFromSpec('f5_warden_brazier', 3, 2),
        },
      },
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: boss0.uid,
          archetypeId: 'f5_warden_brazier',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: p3Tr.shieldGain,
          spdDelta: p3Tr.spdDelta,
        },
        {
          type: 'boss_element_shifted',
          bossUid: boss0.uid,
          fromElement: 'fire',
          toElement: 'earth',
          phase: 3,
        },
      ],
    });

    const tamperedStorage = createMemoryStorage();
    writeTamperedRunPayload(tamperedStorage, forgedBrazierP3);
    const loadResBrazier = loadRunSave(tamperedStorage);
    expect(loadResBrazier.status).not.toBe('ok');
    expect(loadResBrazier.status).toBe('corrupted');
    expect(saveRunState(forgedBrazierP3, createMemoryStorage()).ok).toBe(false);

    // Paired positive control: identical boss/charge/shield/summon/events snapshot at `turn: 3`
    // MUST load cleanly (`status === 'ok'`), proving `forgedBrazierP3` passed
    // `isValidBossBattleStateForSave` and was rejected exclusively by the `67641249`
    // Turn-2/Phase-3 anti-tamper guard (`src/save/storage.ts:7899-8214`)!
    const pairedControlBrazierT3: RunState = withConsistentBattleMeta({
      ...forgedBrazierP3,
      battle: {
        ...forgedBrazierP3.battle!,
        turn: 3,
      },
    });
    const controlStorage = createMemoryStorage();
    writeTamperedRunPayload(controlStorage, pairedControlBrazierT3);
    const loadResControl = loadRunSave(controlStorage);
    expect(loadResControl.status).toBe('ok');
    expect(saveRunState(pairedControlBrazierT3, createMemoryStorage())).toEqual({ ok: true });
  });

  it('[Gap 2.1][9266d317] roundtrips valid non-first bossUid 5F saves ([escort, boss]) and rejects forged escort element, forged escort boss bondCondition, and tampered escort bossUid', () => {
    const f5Base = enterFloor5Boss(20011, 'corrode_fume', [
      'seal_stele',
      'seal_ink',
      'echo_eave',
    ]);
    expect(f5Base.phase).toBe('battle');
    expect(f5Base.floor).toBe(5);
    expect(f5Base.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
    const [rawBoss, rawEscort] = f5Base.battle!.enemies;
    expect(rawBoss?.speciesId).toBe('corrode_fume');
    expect(rawEscort?.speciesId).toBe('corrode_abyss');
    expect(f5Base.battle?.bossState?.bossUid).toBe(rawBoss!.uid);

    // (a-1) Positive control: clean Turn-1/Phase-1 [escort, boss] with bossState.bossUid === boss.uid at enemies[1]
    const nonFirstT1: RunState = withConsistentBattleMeta({
      ...f5Base,
      battle: {
        ...f5Base.battle!,
        enemies: [
          { ...rawEscort!, row: 'front' },
          { ...rawBoss!, row: 'back' },
        ],
      },
    });
    expect(nonFirstT1.battle!.enemies[0]!.speciesId).toBe('corrode_abyss');
    expect(nonFirstT1.battle!.enemies[1]!.speciesId).toBe('corrode_fume');
    expect(nonFirstT1.battle!.bossState!.bossUid).toBe(rawBoss!.uid);

    const t1Storage = createMemoryStorage();
    expect(saveRunState(nonFirstT1, t1Storage)).toEqual({ ok: true });
    const loadedNonFirstT1 = loadRunSave(t1Storage);
    expect(loadedNonFirstT1.status).toBe('ok');
    if (loadedNonFirstT1.status === 'ok') {
      expect(stateHash(loadedNonFirstT1.data.state)).toBe(stateHash(nonFirstT1));
    }

    // (a-2) Positive control: Turn-3/Phase-2 [summonEscort (corrode_moss, no species bondCondition),
    //       boss (corrode_fume, Phase-2 shifted element 'water'), escort (corrode_abyss)] with
    //       bossState.bossUid === enemies[1].uid!
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2Tr = spec.phaseTransitions.find((t) => t.phase === 2)!;
    const p2ThresholdHp = Math.floor((rawBoss!.maxHp * spec.phaseThresholdsBp[0]!) / 10000);
    const summonEscort: CreatureInstance = {
      ...buildValidSummonUnit(
        'corrode_moss',
        rawBoss!.powerScaleBp ?? 6100,
        p2Tr.summon!.scaleRatioBp,
        5,
        'enemy_summon_1_gap21',
      ),
      row: 'front',
    };
    expect(CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')?.bondCondition).toBeUndefined();
    const phase2BossUnit: CreatureInstance = {
      ...rawBoss!,
      row: 'back',
      hp: p2ThresholdHp,
      element: 'water',
      shield: p2Tr.shieldGain,
      def: rawBoss!.def + (p2Tr.defDelta ?? 0),
      spd: rawBoss!.spd + p2Tr.spdDelta,
      skillIds: [...p2Tr.phaseSkillIds!],
    };
    const nonFirstPhase2: RunState = withConsistentBattleMeta({
      ...f5Base,
      stats: {
        ...f5Base.stats,
        damageDealt: Math.max(120, rawBoss!.maxHp - p2ThresholdHp + 20),
      },
      battle: {
        ...f5Base.battle!,
        turn: 3,
        enemies: [summonEscort, phase2BossUnit, { ...rawEscort!, row: 'back' }],
        bossState: {
          ...f5Base.battle!.bossState!,
          phase: 2,
          summonCount: 1,
          turnsSinceCharge: 1,
          charge: null,
        },
      },
      lastEvents: [],
    });
    expect(nonFirstPhase2.battle!.enemies[0]!.uid).toBe(summonEscort.uid);
    expect(nonFirstPhase2.battle!.enemies[1]!.uid).toBe(phase2BossUnit.uid);
    expect(nonFirstPhase2.battle!.enemies[1]!.element).toBe('water');
    expect(nonFirstPhase2.battle!.bossState!.bossUid).toBe(phase2BossUnit.uid);
    expect(nonFirstPhase2.battle!.pactTargetUid).toBe(summonEscort.uid);
    expect(nonFirstPhase2.battle!.pactFactors.bondCondition).toBeNull();
    expect(nonFirstPhase2.battle!.pactFactors.conditionMet).toBe(true);

    const p2Storage = createMemoryStorage();
    expect(saveRunState(nonFirstPhase2, p2Storage)).toEqual({ ok: true });
    const loadedNonFirstP2 = loadRunSave(p2Storage);
    expect(loadedNonFirstP2.status).toBe('ok');
    if (loadedNonFirstP2.status === 'ok') {
      expect(stateHash(loadedNonFirstP2.data.state)).toBe(stateHash(nonFirstPhase2));
    }

    // (b-1) Negative anti-tamper: enemies[0] (escort `corrode_moss`, base 'wood') carries forged
    //       boss Phase-2 shifted element ('water') while bossState.bossUid === enemies[1].uid!
    const forgedEscortShiftedElement: RunState = withConsistentBattleMeta({
      ...nonFirstPhase2,
      battle: {
        ...nonFirstPhase2.battle!,
        enemies: nonFirstPhase2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, element: 'water' } : e,
        ),
      },
    });
    const forgedElemStorage = createMemoryStorage();
    writeTamperedRunPayload(forgedElemStorage, forgedEscortShiftedElement);
    expect(loadRunSave(forgedElemStorage).status).toBe('corrupted');
    expect(saveRunState(forgedEscortShiftedElement, createMemoryStorage()).ok).toBe(false);

    // (b-2) Negative anti-tamper: pactTargetUid === enemies[0].uid (`corrode_moss`, no species
    //       bondCondition) carries a forged `{ kind: 'shield_broken' }` boss bondCondition!
    const forgedEscortBossCond: RunState = {
      ...nonFirstPhase2,
      battle: {
        ...nonFirstPhase2.battle!,
        pactTargetUid: summonEscort.uid,
        pactFactors: {
          ...nonFirstPhase2.battle!.pactFactors,
          bondCondition: { kind: 'shield_broken' },
          conditionMet: false,
        },
      },
    };
    const forgedCondStorage = createMemoryStorage();
    writeTamperedRunPayload(forgedCondStorage, forgedEscortBossCond);
    expect(loadRunSave(forgedCondStorage).status).toBe('corrupted');
    expect(saveRunState(forgedEscortBossCond, createMemoryStorage()).ok).toBe(false);

    // (b-3) Negative anti-tamper: bossState.bossUid tampered to point to enemies[0].uid (escort
    //       species `corrode_abyss` not in `f5_abyss_fume` spec.leadSpeciesIds: ['corrode_fume'])!
    const forgedEscortBossUid: RunState = withConsistentBattleMeta({
      ...nonFirstT1,
      battle: {
        ...nonFirstT1.battle!,
        bossState: {
          ...nonFirstT1.battle!.bossState!,
          bossUid: nonFirstT1.battle!.enemies[0]!.uid,
        },
      },
    });
    const forgedUidStorage = createMemoryStorage();
    writeTamperedRunPayload(forgedUidStorage, forgedEscortBossUid);
    expect(loadRunSave(forgedUidStorage).status).toBe('corrupted');
    expect(saveRunState(forgedEscortBossUid, createMemoryStorage()).ok).toBe(false);
  });

  it('[R27 DeepAudit #3][0e9d624c] Turn-2/Phase-3 add-heal loop scans non-summon add at enemies[0] and skips non-first boss at enemies[1] ([QA-BossSave-AddHealLoopNonFirstUid])', () => {
    // Enter 5F f5_abyss_fume with non-damaging Turn-1 action (`seal_bulwark`) -> damageDealt === 0.
    // Build custom ContentPack where:
    //  - Boss P1 active (`corrode_haze`) has 35% maxHp recoil -> drops 100% -> p2Threshold (70%).
    //  - Boss P2 on_turn_end (`corrode_spout`) has 75% maxHp recoil -> IMPOSSIBLE from 70% HP
    //    unless `nonSummonAddsHealMax > 0` heals Boss above 75% first!
    // Put non-summon escort (`corrode_abyss`) at `enemies[0]` and Boss (`corrode_fume`, `bossUid`)
    // at `enemies[1]`!
    const f5T1 = enterFloor5Boss(20019, 'corrode_fume', [
      'seal_stele',
      'seal_ink',
      'echo_eave',
    ]);
    const bulwarkIdx = f5T1.party.members[0]!.skillIds.indexOf('seal_bulwark');
    expect(bulwarkIdx).toBeGreaterThanOrEqual(0);
    const f5T2 = step(f5T1, { type: 'use_skill', skillIndex: bulwarkIdx }, CONTENT_PACK);
    expect(f5T2.battle?.turn).toBe(2);
    expect(f5T2.stats.damageDealt).toBe(0);

    const [rawBoss, rawEscort] = f5T2.battle!.enemies;
    expect(rawBoss?.speciesId).toBe('corrode_fume');
    expect(rawEscort?.speciesId).toBe('corrode_abyss');
    expect(rawEscort!.uid.startsWith('enemy_summon_')).toBe(false);

    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2Tr = spec.phaseTransitions.find((t) => t.phase === 2)!;
    const p3Tr = spec.phaseTransitions.find((t) => t.phase === 3)!;
    const p3ChargeSpec = spec.phaseCharges[3]!;
    const p3ThresholdHp = Math.floor((rawBoss!.maxHp * spec.phaseThresholdsBp[1]!) / 10000);
    const summonUnit = buildValidSummonUnit(
      'corrode_moss',
      rawBoss!.powerScaleBp ?? 6100,
      p2Tr.summon!.scaleRatioBp,
      5,
      'enemy_summon_1_addheal',
    );
    const phase3BossAtSlot1: CreatureInstance = {
      ...rawBoss!,
      row: 'back',
      hp: p3ThresholdHp,
      element: 'wood',
      shield: p3Tr.shieldGain + p3ChargeSpec.chargeShieldGain,
      def: rawBoss!.def + (p2Tr.defDelta ?? 0) + (p3Tr.defDelta ?? 0),
      spd: rawBoss!.spd + p2Tr.spdDelta + p3Tr.spdDelta,
      skillIds: [...p3Tr.phaseSkillIds!],
    };
    const nonSummonAddAtSlot0: CreatureInstance = {
      ...rawEscort!,
      row: 'front',
    };

    const makePackWithOverrides = (
      mode: 'healer_on_slot0_add' | 'healer_only_on_slot1_boss_p3',
    ): ContentPack => {
      const skills = CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_haze') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'hp_pct' as const, amount: 3500 },
            target: 'enemy_active' as const,
            effects: [{ kind: 'damage' as const, power: 10 }],
          };
        }
        if (sk.id === 'corrode_spout') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            cost: { type: 'hp_pct' as const, amount: 7500 },
            target: 'enemy_active' as const,
            effects: [{ kind: 'damage' as const, power: 10 }],
          };
        }
        if (sk.id === 'corrode_spore') {
          return mode === 'healer_on_slot0_add'
            ? {
                ...sk,
                trigger: 'active' as const,
                cost: { type: 'none' as const, amount: 0 },
                target: 'ally_all' as const,
                effects: [{ kind: 'heal' as const, power: 200 }],
              }
            : {
                ...sk,
                trigger: 'active' as const,
                cost: { type: 'none' as const, amount: 0 },
                target: 'enemy_active' as const,
                effects: [{ kind: 'damage' as const, power: 10 }],
              };
        }
        if (sk.id === 'corrode_briar') {
          return mode === 'healer_only_on_slot1_boss_p3'
            ? {
                ...sk,
                trigger: 'active' as const,
                cost: { type: 'none' as const, amount: 0 },
                target: 'ally_all' as const,
                effects: [{ kind: 'heal' as const, power: 200 }],
              }
            : {
                ...sk,
                trigger: 'active' as const,
                cost: { type: 'none' as const, amount: 0 },
                target: 'enemy_active' as const,
                effects: [{ kind: 'damage' as const, power: 10 }],
              };
        }
        return sk;
      });
      return { ...CONTENT_PACK, skills };
    };

    const buildNonFirstTurn2P3 = (pack: ContentPack): RunState => {
      const enemies: readonly CreatureInstance[] = [
        nonSummonAddAtSlot0,
        phase3BossAtSlot1,
        summonUnit,
      ];
      const bossState: BossBattleState = {
        ...f5T2.battle!.bossState!,
        bossUid: phase3BossAtSlot1.uid,
        phase: 3,
        summonCount: 1,
        turnsSinceCharge: 0,
        charge: buildBossChargeFromSpec('f5_abyss_fume', 3, 2),
      };
      const pactTarget = enemies[0]!;
      const activeMember = f5T2.party.members[f5T2.party.activeIndex]!;
      return {
        ...f5T2,
        battle: {
          ...f5T2.battle!,
          enemies,
          bossState,
          enemyIntents: buildEnemyIntents(
            enemies,
            activeMember,
            f5T2.battle!.turn,
            pack,
            f5T2.battle!.skillCooldowns,
            f5T2.party.members.filter((m) => m.hp > 0).length,
            f5T2.party.members,
            10000,
            bossState,
          ),
          pactTargetUid: pactTarget.uid,
          pactFactors: computePactFactors(
            pactTarget,
            f5T2.party,
            f5T2.floorHostility,
            isBossTargetEnemy(true, enemies, pactTarget, bossState.bossUid, true),
            f5T2.battle!.enemyShieldBroken,
            enemies.length,
            pack,
            f5T2.battle!.enemyAdvantageHits,
            0,
            f5T2.battle!.brokenEnemyUids,
            f5T2.battle!.enemyAdvantageHitsByUid,
            false,
          ),
        },
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: phase3BossAtSlot1.uid,
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: p2Tr.shieldGain,
            spdDelta: p2Tr.spdDelta,
          },
          {
            type: 'boss_phase_changed',
            bossUid: phase3BossAtSlot1.uid,
            archetypeId: 'f5_abyss_fume',
            fromPhase: 2,
            toPhase: 3,
            shieldGained: p3Tr.shieldGain,
            spdDelta: p3Tr.spdDelta,
          },
          {
            type: 'boss_element_shifted',
            bossUid: phase3BossAtSlot1.uid,
            fromElement: 'water',
            toElement: 'wood',
            phase: 3,
          },
          {
            type: 'boss_charge_started',
            bossUid: phase3BossAtSlot1.uid,
            ultimateId: p3ChargeSpec.ultimateId,
            element: p3ChargeSpec.element,
            remainingTurns: p3ChargeSpec.chargeTurns,
            shieldGained: p3ChargeSpec.chargeShieldGain,
            interruptKinds: [...p3ChargeSpec.interruptKinds],
          },
        ],
      };
    };

    // Case A: Non-summon healer add at `enemies[0]`, non-first boss at `enemies[1]` -> MUST pass!
    // (Old buggy `for (let i = 1)` skipped `enemies[0]` and falsely rejected this legitimate save.)
    const packAddHealer = makePackWithOverrides('healer_on_slot0_add');
    const legitState = buildNonFirstTurn2P3(packAddHealer);
    expect(legitState.battle!.enemies[0]!.uid).not.toBe(legitState.battle!.bossState!.bossUid);
    expect(legitState.battle!.enemies[1]!.uid).toBe(legitState.battle!.bossState!.bossUid);
    const legitStorage = createMemoryStorage();
    expect(saveRunState(legitState, legitStorage, undefined, { content: packAddHealer })).toEqual({
      ok: true,
    });
    expect(loadRunSave(legitStorage, { content: packAddHealer }).status).toBe('ok');

    // Case B: NO heal on `enemies[0]` add, ONLY an `ally_all` heal on `enemies[1]` Phase-3 boss
    // -> MUST be rejected (`corrupted`)!
    // (Old buggy `for (let i = 1)` miscounted `enemies[1]` boss as a non-summon add and accepted it!)
    const packBossOnlyHeal = makePackWithOverrides('healer_only_on_slot1_boss_p3');
    const tamperedState = buildNonFirstTurn2P3(packBossOnlyHeal);
    const tamperedStorage = createMemoryStorage();
    writeTamperedRunPayload(tamperedStorage, tamperedState);
    expect(loadRunSave(tamperedStorage, { content: packBossOnlyHeal }).status).toBe('corrupted');
    expect(
      saveRunState(tamperedState, createMemoryStorage(), undefined, { content: packBossOnlyHeal })
        .ok,
    ).toBe(false);
  });

  it('[Gap 2.2][9266d317] rejects stripped bossState on 5F boss saves via both encounter-species check and non-first enemy-species scan', () => {
    const validF5Boss = enterFloor5Boss(20015, 'corrode_fume', [
      'seal_stele',
      'seal_ink',
      'echo_eave',
    ]);
    expect(validF5Boss.phase).toBe('battle');
    expect(validF5Boss.floor).toBe(5);
    expect(validF5Boss.battle?.isBoss).toBe(true);
    expect(validF5Boss.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');

    // (a) Paired positive control: valid 5F boss save (isBoss: true, bossState intact) loads cleanly
    const validStorage = createMemoryStorage();
    expect(saveRunState(validF5Boss, validStorage)).toEqual({ ok: true });
    const loadedValid = loadRunSave(validStorage);
    expect(loadedValid.status).toBe('ok');
    if (loadedValid.status === 'ok') {
      expect(stateHash(loadedValid.data.state)).toBe(stateHash(validF5Boss));
    }

    // (b) Encounter-species rejection: delete battle.bossState (undefined) on that valid 5F boss
    //     save and recompute consistent pactFactors / enemyIntents / lastEvents / stateHash.
    const { bossState: _removedA, ...battleWithoutBossStateA } = validF5Boss.battle!;
    const strippedF5Boss: RunState = withConsistentBattleMeta({
      ...validF5Boss,
      battle: battleWithoutBossStateA,
      lastEvents: [],
    });
    expect(strippedF5Boss.battle?.bossState).toBeUndefined();

    const strippedStorageA = createMemoryStorage();
    writeTamperedRunPayload(strippedStorageA, strippedF5Boss);
    expect(loadRunSave(strippedStorageA).status).toBe('corrupted');
    expect(saveRunState(strippedF5Boss, createMemoryStorage()).ok).toBe(false);

    // (c) Non-first enemy-species scan rejection: isBoss: true with battle.bossState === undefined
    //     where the matched encounter's speciesId is non-boss (`corrode_moss`), while
    //     enemies = [escort (corrode_abyss), corrode_fume] on Floor 5 -> MUST still fail!
    const [rawBoss, rawEscort] = validF5Boss.battle!.enemies;
    expect(rawBoss?.speciesId).toBe('corrode_fume');
    expect(rawEscort?.speciesId).toBe('corrode_abyss');
    const { bossState: _removedB, ...battleWithoutBossStateB } = validF5Boss.battle!;
    const strippedNonFirstF5Boss: RunState = withConsistentBattleMeta({
      ...validF5Boss,
      dungeon: {
        ...validF5Boss.dungeon,
        encounters: validF5Boss.dungeon.encounters.map((enc) =>
          enc.id === validF5Boss.battle!.encounterId
            ? { ...enc, speciesId: 'corrode_moss' }
            : enc,
        ),
      },
      battle: {
        ...battleWithoutBossStateB,
        enemies: [
          { ...rawEscort!, row: 'front' },
          { ...rawBoss!, row: 'back' },
        ],
      },
      lastEvents: [],
    });
    expect(strippedNonFirstF5Boss.battle?.bossState).toBeUndefined();
    expect(strippedNonFirstF5Boss.battle?.enemies[0]?.speciesId).toBe('corrode_abyss');
    expect(strippedNonFirstF5Boss.battle?.enemies[1]?.speciesId).toBe('corrode_fume');

    const strippedStorageB = createMemoryStorage();
    writeTamperedRunPayload(strippedStorageB, strippedNonFirstF5Boss);
    expect(loadRunSave(strippedStorageB).status).toBe('corrupted');
    expect(saveRunState(strippedNonFirstF5Boss, createMemoryStorage()).ok).toBe(false);
  });
});

// =============================================================================
// Guard #4 — Audit e996caef #3: Post-F5 Base Camp Run 2 Embark Mode Isolation
// =============================================================================

const ALL_MATURE_MODE_KEYS: readonly BrowserMatureModeKey[] = [
  'shrineChoiceMode',
  'sanctuaryMode',
  'vaultMode',
  'trapMode',
  'floorThemeMode',
  'dedupeFloorEncounters',
  'battleRewardMode',
  'relicSynergyMode',
  'eliteTrialMode',
  'altarMode',
  'secretRoomMode',
];

describe('[Guard #4][R19] Post-F5 Base Camp Run 2 embark mode isolation (?legacy=1)', () => {
  it('does not leak Run 1 mature modes across Base Camp F5 reload under ?legacy=1 and matches ExploreScene post-reload hash', () => {
    const metaBeforeRun2 = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      runsAttempted: 1,
    };
    const run2Seed = deriveExpectedEmbarkSeed(DEFAULT_CAMPAIGN_SEED, metaBeforeRun2.runsAttempted);
    const shadowRun1AllOn = createShadowRun(DEFAULT_CAMPAIGN_SEED, 5, {
      browserModes: DEFAULT_BROWSER_RUN_MODE_FLAGS,
    });
    for (const key of ALL_MATURE_MODE_KEYS) {
      expect(shadowRun1AllOn[key]).toBe(true);
    }

    // Post-F5 ?legacy=1 modes: all 11 flags false AND explicitOverrides empty ({})
    const legacyModes = resolveBrowserRunModeFlags('http://127.0.0.1/?legacy=1');
    expect(legacyModes.legacy).toBe(true);
    expect(legacyModes.explicitOverrides).toEqual({});

    // Independent ExploreScene 2-step post-F5 ground truth (does NOT call `strategy.ts`):
    // Step A (`ExploreScene.ts:8035-8045`): F5 reload builds initial `runState` strictly from `browserModes` (no prevState).
    // Step B (`ExploreScene.ts:11495-11509`): `launchHubRun` composes `buildBrowserRunModeLoadoutPatch(browserModes, postF5BootState)`.
    const buildIndependentExploreScenePostF5Run2 = (modes: ReturnType<typeof resolveBrowserRunModeFlags>): RunState => {
      const bootModePatch = buildBrowserRunModeLoadoutPatch(modes);
      const postF5BootState = createRun(
        run2Seed,
        buildHubRunLoadout(metaBeforeRun2, CONTENT_PACK, {
          maxFloors: 5,
          rollStarterAffixes: true,
          ...bootModePatch,
        }),
      );
      const launchModePatch = buildBrowserRunModeLoadoutPatch(modes, postF5BootState);
      return createRun(
        run2Seed,
        buildHubRunLoadout(metaBeforeRun2, CONTENT_PACK, {
          maxFloors: 5,
          rollStarterAffixes: true,
          ...launchModePatch,
        }),
      );
    };
    const exploreScenePostF5Legacy = buildIndependentExploreScenePostF5Run2(legacyModes);

    // Real campaign.ts post-F5 embark helper MUST match ExploreScene with all 11 mode flags false
    const campaignRun2Legacy = buildPostF5Run2Shadow(run2Seed, 5, metaBeforeRun2, legacyModes);
    for (const key of ALL_MATURE_MODE_KEYS) {
      expect(campaignRun2Legacy[key] === true).toBe(false);
    }
    expect(hashShadow(campaignRun2Legacy)).toBe(hashShadow(exploreScenePostF5Legacy));

    // Paired negative control: passing pre-F5 `prevState: shadowRun1AllOn` leaks all 11 modes
    // `true` under `?legacy=1` (because explicitOverrides is empty) and diverges stateHash!
    const leakedRun2 = createShadowRunFromMeta(run2Seed, 5, metaBeforeRun2, {
      browserModes: legacyModes,
      prevState: shadowRun1AllOn,
    });
    for (const key of ALL_MATURE_MODE_KEYS) {
      expect(leakedRun2[key]).toBe(true);
    }
    expect(hashShadow(leakedRun2)).not.toBe(hashShadow(exploreScenePostF5Legacy));

    // Paired positive control: default browser URL enables all 11 mature modes and matches ExploreScene
    const defaultModes = resolveBrowserRunModeFlags('http://127.0.0.1/');
    const exploreScenePostF5Default = buildIndependentExploreScenePostF5Run2(defaultModes);
    const campaignRun2Default = buildPostF5Run2Shadow(run2Seed, 5, metaBeforeRun2, defaultModes);
    for (const key of ALL_MATURE_MODE_KEYS) {
      expect(campaignRun2Default[key]).toBe(true);
    }
    expect(hashShadow(campaignRun2Default)).toBe(hashShadow(exploreScenePostF5Default));
  });
});

// =============================================================================
// Guard #5 — R20 4-Category Audit (`d8f6bab9`) Findings #3, #4, #5
// =============================================================================

describe('[Guard #5][R20-AuditFix] captureTaggedScreenshot pause ordering, mid-run reload modal parity, and validateBattleEntries gates', () => {
  it('Finding #3 [P1]: captureTaggedScreenshot preserves QA-R9-07 unpaused settleBeforeMs before pausePerfRecording and always resumes in finally even on capture error', async () => {
    vi.useFakeTimers();
    try {
      const events: Array<'pause' | 'capture' | 'resume'> = [];
      const captureSpy = vi.fn(async (_outPath: string): Promise<void> => {
        events.push('capture');
      });
      const evaluateSpy = vi.fn(async (expr: string): Promise<unknown> => {
        if (expr.includes('pausePerfRecording')) {
          events.push('pause');
          return 1;
        }
        if (expr.includes('resumePerfRecording')) {
          events.push('resume');
          return true;
        }
        return undefined;
      });
      const mockPage = {
        evaluate: evaluateSpy,
        captureScreenshot: captureSpy,
      } as unknown as CdpPage;

      // QA-R9-07 intentional anti-blackout invariant: exact settleBeforeMs (35ms) runs BEFORE
      // pausePerfRecording so live post-floor / post-VFX frames & LongTasks are never masked.
      const pendingPath = captureTaggedScreenshot(mockPage, '/tmp-unused', 'lbl', 'tag', 35);
      await vi.advanceTimersByTimeAsync(34);
      expect(events).toEqual([]);
      expect(captureSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      const outPath = await pendingPath;
      expect(outPath).toContain('lbl-tag.png');
      expect(captureSpy).toHaveBeenCalledTimes(1);
      expect(events).toEqual(['pause', 'capture', 'resume']);

      // Capture failure still invokes resumePerfRecording in finally without masking the original error.
      events.length = 0;
      captureSpy.mockRejectedValueOnce(new Error('cdp_capture_boom'));
      await expect(
        captureTaggedScreenshot(mockPage, '/tmp-unused', 'lbl', 'fail', 0),
      ).rejects.toThrow('cdp_capture_boom');
      expect(events).toEqual(['pause', 'resume']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Finding #4 [P1]: hasActivePendingExploreOffer + canTriggerMidRunReload honor strict === true modes, non-empty trimmed IDs, and dungeon node liveness', () => {
    const baseExplore = createShadowRun(42, 5);
    expect(hasActivePendingExploreOffer(baseExplore)).toBe(false);
    expect(canTriggerMidRunReload(baseExplore)).toBe(true);

    // (a) vaultMode: undefined with residual pendingVaultId -> NOT an active modal -> reload allowed
    const staleVaultStub = {
      phase: 'explore' as const,
      vaultMode: undefined,
      pendingVaultId: 'v1',
    };
    expect(hasActivePendingExploreOffer(staleVaultStub)).toBe(false);
    expect(canTriggerMidRunReload(staleVaultStub)).toBe(true);

    // (b) altarMode: true with whitespace-only pendingAltarId -> NOT an active modal -> reload allowed
    const blankAltarStub = {
      phase: 'explore' as const,
      altarMode: true,
      pendingAltarId: '   ',
    };
    expect(hasActivePendingExploreOffer(blankAltarStub)).toBe(false);
    expect(canTriggerMidRunReload(blankAltarStub)).toBe(true);

    // (c) sanctuaryMode: true with already-used sanctuary node -> NOT an active modal -> reload allowed
    const usedSanctuaryState = {
      ...baseExplore,
      phase: 'explore' as const,
      sanctuaryMode: true,
      pendingSanctuaryId: 's1',
      dungeon: {
        ...baseExplore.dungeon,
        sanctuaries: [{ id: 's1', pos: { x: 1, y: 1 }, used: true }],
      },
    };
    expect(hasActivePendingExploreOffer(usedSanctuaryState)).toBe(false);
    expect(canTriggerMidRunReload(usedSanctuaryState)).toBe(true);

    // (d) Positive control: sanctuaryMode: true with live unused sanctuary node -> modal open -> reload blocked
    const liveSanctuaryState = {
      ...baseExplore,
      phase: 'explore' as const,
      sanctuaryMode: true,
      pendingSanctuaryId: 's1',
      dungeon: {
        ...baseExplore.dungeon,
        sanctuaries: [{ id: 's1', pos: { x: 1, y: 1 }, used: false }],
      },
    };
    expect(hasActivePendingExploreOffer(liveSanctuaryState)).toBe(true);
    expect(canTriggerMidRunReload(liveSanctuaryState)).toBe(false);

    // (e) Minimal dungeon-less partial stub with strict vaultMode: true & non-empty ID blocks reload cleanly
    const partialVaultStub = {
      phase: 'explore' as const,
      vaultMode: true,
      pendingVaultId: 'v1',
    };
    expect(hasActivePendingExploreOffer(partialVaultStub)).toBe(true);
    expect(canTriggerMidRunReload(partialVaultStub)).toBe(false);
  });

  it('Finding #5 [P2]: validateBattleEntries flags true vs undefined screenshotsEnabled and never inverts minWallScale under requireCanonical60Hz', () => {
    const makeEntry = (overrides?: Partial<BattleEntryMetric>): BattleEntryMetric => ({
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 1120,
      expectedInputUnlockMs: 1080,
      hudVisibleMs: 520,
      entranceDurationMs: 1100,
      frameCount: 60,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 17.5,
      p95FrameMs: 17.1,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.8,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
      ...overrides,
    });

    // (a) Mixed screenshotsEnabled: true vs undefined MUST emit mixed-shots error
    const runShotsTrue: BattleEntryValidationTarget = {
      runLabel: 'seed42-normal-run1',
      motion: 'normal',
      screenshotsEnabled: true,
      framePacing: { medianMs: 16.7, effectiveHz: 60 },
      battleEntries: [makeEntry()],
    };
    const runShotsUndefined: BattleEntryValidationTarget = {
      runLabel: 'seed42-ui-reduced-run1',
      motion: 'ui-reduced',
      framePacing: { medianMs: 16.7, effectiveHz: 60 },
      battleEntries: [
        makeEntry({
          expectedTotalMs: 460,
          expectedInputUnlockMs: 420,
          hudVisibleMs: 180,
          entranceDurationMs: 440,
        }),
      ],
    };
    const mixedShotsErrs = validateBattleEntries([runShotsTrue, runShotsUndefined], 'both');
    expect(
      mixedShotsErrs.some((e) => e.includes('motion=both:') && e.includes('mixed screenshotsEnabled')),
    ).toBe(true);

    // (b) Canonical 60Hz run with degraded 150ms median and 1200ms entrance duration MUST emit
    //     canonical-60Hz / >50ms errors WITHOUT an inverted "fell below lower bound" error
    const canonicalDegradedRun: BattleEntryValidationTarget = {
      runLabel: 'seed42-degraded-canonical',
      motion: 'normal',
      screenshotsEnabled: false,
      framePacing: { medianMs: 150, effectiveHz: 7 },
      battleEntries: [
        makeEntry({
          expectedTotalMs: 1120,
          expectedInputUnlockMs: 1080,
          entranceDurationMs: 1200,
          frameCount: 8,
          medianMs: 150,
          effectiveHz: 7,
          maxFrameMs: 150,
          p95FrameMs: 150,
          framesOver20ms: 8,
          framesOver33ms: 8,
          framesOver50ms: 8,
          segmentMedianMs: 150,
          segmentEffectiveHz: 7,
        }),
      ],
    };
    const canonicalErrs = validateBattleEntries([canonicalDegradedRun], 'normal', {
      requireCanonical60Hz: true,
    });
    expect(canonicalErrs.some((e) => e.includes('canonical 60Hz degraded'))).toBe(true);
    expect(canonicalErrs.some((e) => e.includes('> 50ms'))).toBe(true);
    expect(canonicalErrs.some((e) => e.includes('fell below lower bound'))).toBe(false);
  });
});

// =============================================================================
// Guard #6 — @mon-world [WORLD-AUD-7.1] (4be1652e) 1-Turn Blind-Corner Vault Alert Telegraph
// =============================================================================

describe('[Guard #6][WORLD-AUD-7.1] Vault plunder alert preserves 1-turn blind-corner telegraph', () => {
  it('keeps manhattan === 1 idle encounters idle (excluded from alertedEncounterIds) while alerting manhattan === 2 encounters within alertRadius', () => {
    const base = createShadowRun(18601, 5);
    const { width, height, tiles } = base.dungeon;
    // Locate any walkable triple: origin -> adj (manhattan 1) -> mid (manhattan 2, walkable from origin)
    let origin: Point | null = null;
    let adjPos: Point | null = null;
    let midPos: Point | null = null;
    const isWalkable = (x: number, y: number): boolean =>
      x > 0 &&
      y > 0 &&
      x < width - 1 &&
      y < height - 1 &&
      tiles[y * width + x] !== 'wall';
    const cardinals: readonly Point[] = [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ];
    outer: for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        if (!isWalkable(x, y)) continue;
        for (const d1 of cardinals) {
          const ax = x + d1.x;
          const ay = y + d1.y;
          if (!isWalkable(ax, ay)) continue;
          // Find a second distinct walkable path to manhattan === 2 so adj doesn't block mid
          for (const d2 of cardinals) {
            const bx = x + d2.x;
            const by = y + d2.y;
            if ((bx === ax && by === ay) || !isWalkable(bx, by)) continue;
            for (const d3 of cardinals) {
              const mx = bx + d3.x;
              const my = by + d3.y;
              const md = Math.abs(mx - x) + Math.abs(my - y);
              if (md === 2 && (mx !== ax || my !== ay) && isWalkable(mx, my)) {
                origin = { x, y };
                adjPos = { x: ax, y: ay };
                midPos = { x: mx, y: my };
                break outer;
              }
            }
          }
        }
      }
    }
    expect(origin).not.toBeNull();
    expect(adjPos).not.toBeNull();
    expect(midPos).not.toBeNull();

    const vaultId = 'vault_guard6_blind_corner';
    const encAdj: EncounterNode = {
      id: 'enc_guard6_adj_md1',
      pos: adjPos!,
      speciesId: 'seal_ink',
      tier: 'common',
      resolved: false,
      aiState: 'idle',
      aggroRadius: 3,
    };
    const encMid: EncounterNode = {
      id: 'enc_guard6_mid_md2',
      pos: midPos!,
      speciesId: 'echo_eave',
      tier: 'common',
      resolved: false,
      aiState: 'idle',
      aggroRadius: 3,
    };

    const vaultState: RunState = {
      ...base,
      phase: 'explore',
      vaultMode: true,
      pendingVaultId: vaultId,
      dungeon: {
        ...base.dungeon,
        playerPos: origin!,
        traps: [],
        shrines: [],
        sanctuaries: [],
        altars: [],
        eliteTrials: [],
        vaults: [{ id: vaultId, pos: origin!, alertRadius: 4, opened: false }],
        encounters: [encAdj, encMid],
      },
    };

    const afterPlunder = stepShadow(vaultState, { type: 'choose_vault', choice: 'plunder' });
    expect(afterPlunder.phase).toBe('explore');
    expect(afterPlunder.pendingVaultId).toBeUndefined();

    const vaultEv = afterPlunder.lastEvents.find((ev) => ev.type === 'vault_resolved');
    expect(vaultEv).toBeDefined();
    if (vaultEv && vaultEv.type === 'vault_resolved') {
      expect(vaultEv.choice).toBe('plunder');
      expect(vaultEv.alertedEncounterIds).not.toContain(encAdj.id);
      expect(vaultEv.alertedEncounterIds).toContain(encMid.id);
    }

    const adjAfter = afterPlunder.dungeon.encounters.find((e) => e.id === encAdj.id);
    const midAfter = afterPlunder.dungeon.encounters.find((e) => e.id === encMid.id);
    expect(adjAfter?.aiState).toBe('idle');
    expect(midAfter?.aiState).toBe('chasing');
  });
});

// =============================================================================
// Guard #7 — Batch 7L (8bf71856 5F Final-Boss Dispersal & 50768b54 Boss Synergy Rewards)
// =============================================================================

describe('[Guard #7][8ebf28a8] 5F final-boss victory disperses remaining wild encounters & post-boss bot walks straight to exit stairs', () => {
  it('disperses unresolved non-boss wild encounters on 5F final-boss defeat via stepShadow and emits encounters_dispersed', () => {
    const f5Battle = enterFloor5Boss(20029, 'corrode_fume', [
      'seal_stele',
      'seal_ink',
      'echo_eave',
    ]);
    expect(f5Battle.phase).toBe('battle');
    expect(f5Battle.floor).toBe(5);
    expect(f5Battle.maxFloors).toBe(5);
    expect(f5Battle.battle?.isBoss).toBe(true);

    // Plant 2 unresolved non-boss wild encounters on 5F and set final-phase boss to 1 HP
    const boss = f5Battle.battle!.enemies[0]!;
    const wild1: EncounterNode = {
      id: 'enc_f5_wild_disperse_1',
      pos: { x: 1, y: 1 },
      speciesId: 'seal_ink',
      tier: 'common',
      resolved: false,
      aiState: 'chasing',
      aggroRadius: 3,
    };
    const wild2: EncounterNode = {
      id: 'enc_f5_wild_disperse_2',
      pos: { x: 2, y: 1 },
      speciesId: 'echo_eave',
      tier: 'elite',
      resolved: false,
      aiState: 'idle',
      aggroRadius: 3,
    };
    const finishingState: RunState = withConsistentBattleMeta({
      ...f5Battle,
      relicSynergyMode: true,
      dungeon: {
        ...f5Battle.dungeon,
        encounters: [
          ...f5Battle.dungeon.encounters,
          wild1,
          wild2,
        ],
      },
      battle: {
        ...f5Battle.battle!,
        enemies: [{ ...boss, hp: 1, shield: 0 }],
        bossState: {
          ...f5Battle.battle!.bossState!,
          phase: 3,
          charge: null,
        },
      },
    });

    const strikeIdx = finishingState.party.members[0]!.skillIds.findIndex((id) => {
      const sk = CONTENT_PACK.skills.find((s) => s.id === id);
      return sk?.trigger === 'active' && (sk.effect === 'damage' || sk.effects?.some((e) => e.kind === 'damage'));
    });
    expect(strikeIdx).toBeGreaterThanOrEqual(0);
    const afterVictory = stepShadow(finishingState, { type: 'use_skill', skillIndex: strikeIdx });
    expect(afterVictory.phase).toBe('explore');
    expect(afterVictory.dungeon.stairsUnlocked).toBe(true);
    expect(
      afterVictory.lastEvents.some((ev) => ev.type === 'encounters_dispersed'),
    ).toBe(true);
    for (const wildId of [wild1.id, wild2.id]) {
      const enc = afterVictory.dungeon.encounters.find((e) => e.id === wildId);
      expect(enc?.resolved).toBe(true);
      expect(enc?.aiState).toBe('idle');
    }
    // And our post-boss bot decision MUST immediately head straight to unlocked 5F stairs!
    expect(
      decideExploreAction(afterVictory, { stepsOnFloor: 15, battlesOnFloor: 3 }).reason,
    ).toBe('seek_stairs');
  });
});

describe('[Guard #8][09c678c0] R108 fastNonBoss entrance timings & R109 flee disengageGraceSteps 2F brazier alert skip', () => {
  it('resolveBattleEntranceTimings mirrors BattleEntranceDirector across all (preset, isBoss, fastNonBoss) modes incl. exact unlockMs/hudThresholdMs & os-reduced parity', () => {
    const normalStd = resolveBattleEntranceTimings('normal', false, false);
    const normalFast = resolveBattleEntranceTimings('normal', false, true);
    const normalBossStd = resolveBattleEntranceTimings('normal', true, false);
    const normalBossFast = resolveBattleEntranceTimings('normal', true, true);
    const osReducedStd = resolveBattleEntranceTimings('os-reduced', false, false);
    const osReducedFast = resolveBattleEntranceTimings('os-reduced', false, true);
    const osReducedBoss = resolveBattleEntranceTimings('os-reduced', true, true);
    const reducedStd = resolveBattleEntranceTimings('ui-reduced', false, false);
    const reducedFast = resolveBattleEntranceTimings('ui-reduced', false, true);
    const reducedBossStd = resolveBattleEntranceTimings('ui-reduced', true, false);
    const reducedBossFast = resolveBattleEntranceTimings('ui-reduced', true, true);

    expect(normalStd.expectedTotalMs).toBe(BATTLE_ENTRANCE_MS.normalTotal);
    expect(normalFast.expectedTotalMs).toBe(BATTLE_ENTRANCE_FAST_NON_BOSS_MS.totalMs);
    expect(reducedStd.expectedTotalMs).toBe(BATTLE_ENTRANCE_MS.reducedTotal);
    expect(reducedFast.expectedTotalMs).toBe(BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS.totalMs);

    // Pin exact fastNonBoss unlockMs & exactHudThresholdMs so regressing early unlock back to totalMs fails loudly!
    expect(normalFast.expectedInputUnlockMs).toBe(BATTLE_ENTRANCE_FAST_NON_BOSS_MS.unlockMs);
    expect(reducedFast.expectedInputUnlockMs).toBe(BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS.unlockMs);
    expect(normalFast.exactHudThresholdMs).toBeLessThanOrEqual(normalFast.expectedInputUnlockMs);
    expect(reducedFast.exactHudThresholdMs).toBeLessThanOrEqual(reducedFast.expectedInputUnlockMs);
    expect(normalFast.expectedInputUnlockMs).toBeLessThan(normalFast.expectedTotalMs);
    expect(reducedFast.expectedInputUnlockMs).toBeLessThan(reducedFast.expectedTotalMs);

    // Snappy repeat non-boss entrance MUST be strictly faster than first battle,
    // AND reduced motion MUST remain strictly faster than normal across both standard & fastNonBoss!
    expect(normalFast.expectedTotalMs).toBeLessThan(normalStd.expectedTotalMs);
    expect(reducedFast.expectedTotalMs).toBeLessThan(reducedStd.expectedTotalMs);
    expect(reducedFast.expectedTotalMs).toBeLessThan(normalFast.expectedTotalMs);
    expect(reducedFast.expectedInputUnlockMs).toBeLessThan(normalFast.expectedInputUnlockMs);

    // `os-reduced` does NOT shorten battleEntrance animation (only `ui-reduced` sets `reducedMotion=true`),
    // so `os-reduced` MUST stay strictly identical to `normal` across std/fast/boss.
    expect(osReducedStd).toEqual(normalStd);
    expect(osReducedFast).toEqual(normalFast);
    expect(osReducedBoss).toEqual(normalBossStd);

    // Boss entrances MUST ignore fastNonBoss=true in both normal and reduced presets!
    expect(normalBossFast).toEqual(normalBossStd);
    expect(reducedBossFast).toEqual(reducedBossStd);
    expect(normalBossStd.expectedTotalMs).toBe(BATTLE_ENTRANCE_MS.bossTotal);
    expect(reducedBossStd.expectedTotalMs).toBe(BATTLE_ENTRANCE_MS.reducedTotal);
  });

  it('79834737 [R108-Play-1]: igniting a 2F stele brazier skips idle encounters with active disengageGraceSteps > 0 while still alerting eligible encounters', () => {
    // Find a deterministic Floor 2 stele_mist floor with >= 1 unlit brazier, adjacent walkable entry,
    // and two walkable tiles at manhattan === 2 from the brazier (outside the manhattan <= 1 telegraph guard).
    let f2Run: RunState | null = null;
    let brazierPos: Point | null = null;
    let brazierId = '';
    let startPos: Point | null = null;
    let approachDir: Direction | null = null;
    let dist2Tiles: Point[] = [];

    for (let seed = 100; seed <= 160; seed += 1) {
      const run = createShadowRun(seed, 5);
      const descended = stepShadow(
        {
          ...run,
          dungeon: {
            ...run.dungeon,
            playerPos: { ...run.dungeon.stairsPos },
            stairsUnlocked: true,
          },
        },
        { type: 'descend' },
      );
      if (
        descended.floor !== 2 ||
        descended.floorTheme?.ruleId !== 'stele_mist' ||
        !Array.isArray(descended.floorTheme.steleBraziers)
      ) {
        continue;
      }
      const isWalkable = (x: number, y: number): boolean => {
        if (x < 0 || y < 0 || x >= descended.dungeon.width || y >= descended.dungeon.height) {
          return false;
        }
        const t = descended.dungeon.tiles[y * descended.dungeon.width + x];
        return t === 'floor' || t === 'corridor' || t === 'stairs_down';
      };
      for (const b of descended.floorTheme.steleBraziers) {
        if (b.state !== 'unlit') continue;
        let foundStart: Point | null = null;
        let foundDir: Direction | null = null;
        for (const d of DIRS) {
          const px = b.pos.x - d.dx;
          const py = b.pos.y - d.dy;
          if (isWalkable(px, py)) {
            foundStart = { x: px, y: py };
            foundDir = d.dir;
            break;
          }
        }
        if (foundStart === null || foundDir === null) continue;
        // Collect walkable tiles reachable in 2 orthogonal steps from `b.pos` (manhattan === 2)
        const candidates: Point[] = [];
        const seen = new Set<string>();
        for (const d1 of DIRS) {
          const mx = b.pos.x + d1.dx;
          const my = b.pos.y + d1.dy;
          if (!isWalkable(mx, my)) continue;
          for (const d2 of DIRS) {
            const tx = mx + d2.dx;
            const ty = my + d2.dy;
            const manh = Math.abs(tx - b.pos.x) + Math.abs(ty - b.pos.y);
            const key = `${tx},${ty}`;
            if (manh === 2 && isWalkable(tx, ty) && !seen.has(key)) {
              seen.add(key);
              candidates.push({ x: tx, y: ty });
            }
          }
        }
        if (candidates.length >= 2) {
          f2Run = descended;
          brazierPos = b.pos;
          brazierId = b.id;
          startPos = foundStart;
          approachDir = foundDir;
          dist2Tiles = candidates;
          break;
        }
      }
      if (f2Run !== null) break;
    }

    expect(f2Run).not.toBeNull();
    expect(brazierPos).not.toBeNull();
    expect(startPos).not.toBeNull();
    expect(approachDir).not.toBeNull();
    expect(dist2Tiles.length).toBeGreaterThanOrEqual(2);

    // aggroRadius=1 (< manhattan=2) ensures normal sightline aggro CANNOT wake either encounter;
    // ONLY the brazier's `alertEncountersForSteleBrazier` can alert them!
    const disengagedEnc: EncounterNode = {
      id: 'enc_r109_disengaged_grace',
      pos: dist2Tiles[0]!,
      speciesId: 'seal_ink',
      tier: 'common',
      resolved: false,
      aiState: 'idle',
      aggroRadius: 1,
      disengageGraceSteps: 3,
    };
    const normalEnc: EncounterNode = {
      id: 'enc_r109_normal_idle',
      pos: dist2Tiles[1]!,
      speciesId: 'echo_eave',
      tier: 'common',
      resolved: false,
      aiState: 'idle',
      aggroRadius: 1,
    };
    const beforeIgnite: RunState = {
      ...f2Run!,
      dungeon: {
        ...f2Run!.dungeon,
        playerPos: startPos!,
        encounters: [disengagedEnc, normalEnc],
      },
    };
    const afterIgnite = stepShadow(beforeIgnite, { type: 'move', dir: approachDir! });
    expect(afterIgnite.phase).toBe('explore');
    expect(afterIgnite.floorTheme?.steleBraziers?.some((b) => b.id === brazierId && b.state === 'lit')).toBe(
      true,
    );
    // Assert directly on the `stele_brazier_ignited` event so same-tick `advanceEncounters`
    // Pass 2 grace reset cannot mask a regression in `alertEncountersForSteleBrazier`!
    const ignitedEvent = afterIgnite.lastEvents.find((ev) => ev.type === 'stele_brazier_ignited');
    expect(ignitedEvent).toBeDefined();
    if (ignitedEvent && ignitedEvent.type === 'stele_brazier_ignited') {
      expect(ignitedEvent.alertedEncounterIds).toEqual([normalEnc.id]);
    }
    // Non-vacuous bilateral proof: eligible idle encounter at manhattan=2 IS alerted to 'chasing',
    // while disengaged encounter at identical manhattan=2 stays 'idle' with grace decremented 3 -> 2!
    const postDisengaged = afterIgnite.dungeon.encounters.find((e) => e.id === disengagedEnc.id);
    const postNormal = afterIgnite.dungeon.encounters.find((e) => e.id === normalEnc.id);
    expect(postNormal?.aiState).toBe('chasing');
    expect(postDisengaged?.aiState).toBe('idle');
    expect(postDisengaged?.disengageGraceSteps).toBe(2);
  });
});
