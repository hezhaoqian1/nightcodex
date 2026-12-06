import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_DIFFICULTIES,
  SANCTUARY_UNLOCK_RULES,
} from '../src/data/unlocks';
import {
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  buildHubRunLoadout,
  commitSettledRunToStorage,
  computeMetaHash,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  loadMetaSave,
  loadRunSave,
  parseBootQuery,
  resolveBootPlan,
  saveMetaProgress,
  saveRunState,
  updateHubSelection,
  type MetaProgress,
  type MetaSavePayload,
  type StorageLike,
} from '../src/save/storage';
import {
  createRun,
  stateHash,
  step,
  type Clan,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type Direction,
  type Point,
  type RunState,
  type SimEvent,
  type UnlockRuleDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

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

const ALL_12_STARTERS = [
  'echo_eave',
  'corrode_moss',
  'ember_candle',
  'seal_stele',
  'corrode_rust',
  'seal_vermilion',
  'echo_well',
  'ember_shrine',
  'corrode_abyss',
  'seal_script',
  'echo_chime',
  'ember_kiln',
] as const;

const FOUR_STARTER_SQUADS: readonly (readonly [string, string, string])[] = [
  ['echo_eave', 'corrode_moss', 'ember_candle'],
  ['seal_stele', 'corrode_rust', 'seal_vermilion'],
  ['echo_well', 'ember_shrine', 'corrode_abyss'],
  ['seal_script', 'echo_chime', 'ember_kiln'],
];

const ALL_5_STARTING_RELICS = [
  'relic_night_lantern',
  'relic_vermilion_cord',
  'relic_bronze_ruler',
  'relic_echo_bell',
  'relic_obsidian_jade',
] as const;

const ALL_3_DIFFICULTIES = ['standard', 'ashen', 'abyssal'] as const;

const SPECIES_NAME_BY_ID = new Map(CONTENT_PACK.species.map((s) => [s.id, s.name]));
const RELIC_DEF_BY_ID = new Map(CONTENT_PACK.relics.map((r) => [r.id, r]));

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function getSpeciesByClan(clan: Clan): readonly string[] {
  return CONTENT_PACK.species.filter((s) => s.clan === clan).map((s) => s.id);
}

function buildCodexFromPacted(
  pactedSpeciesIds: readonly string[],
  affixesBySpecies?: Readonly<Record<string, readonly string[]>>,
  totalSpeciesCount = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const speciesId of pactedSpeciesIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: affixesBySpecies?.[speciesId] ? [...affixesBySpecies[speciesId]!] : [],
    };
  }
  const pactedCount = Object.keys(entries).length;
  const total = Math.max(totalSpeciesCount, pactedCount);
  return {
    entries,
    pactedSpeciesCount: pactedCount,
    totalSpeciesCount: total,
    globalBonusBp: total > 0 ? Math.min(1000, Math.floor((pactedCount * 1000) / total)) : 0,
  };
}

function createFullyUnlockedMeta(): MetaProgress {
  const sixPerClan = [
    ...getSpeciesByClan('corrode').slice(0, 6),
    ...getSpeciesByClan('seal').slice(0, 6),
    ...getSpeciesByClan('echo').slice(0, 6),
    ...getSpeciesByClan('ember').slice(0, 6),
  ];
  const base: MetaProgress = {
    codex: buildCodexFromPacted(sixPerClan),
    unlockedRelicIds: [...ALL_5_STARTING_RELICS],
    bestFloor: 5,
    runsCompleted: 1,
    runsAttempted: 12,
  };
  const evaluated = evaluateMetaProgress(base, CONTENT_PACK);
  return {
    ...base,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
    selectedStarterIds: [...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS],
    selectedStartingRelicId: null,
    selectedDifficultyId: 'standard',
    lastRunSummary: null,
    lastRunUnlocks: [],
  };
}

function withPinnedFloor1Encounter(encounterId = 'enc_f1_moss_candle'): ContentPack {
  const matched = CONTENT_PACK.encounters.find(
    (e) => e.floorMin === 1 && e.tier === 'common' && e.encounterId === encounterId,
  );
  if (matched === undefined) {
    throw new Error(`Expected Floor 1 encounter ${encounterId}`);
  }
  return {
    ...CONTENT_PACK,
    encounters: [matched],
  };
}

function findGridPath(
  dungeon: RunState['dungeon'],
  from: Point,
  to: Point,
): readonly Point[] | null {
  const { width, height, tiles } = dungeon;
  const total = width * height;
  const startIdx = from.y * width + from.x;
  const goalIdx = to.y * width + to.x;
  if (startIdx === goalIdx) {
    return [from];
  }
  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++]!;
    if (cur === goalIdx) {
      const path: Point[] = [];
      let trace = goalIdx;
      while (trace !== -1) {
        const tx = trace % width;
        const ty = (trace - tx) / width;
        path.push({ x: tx, y: ty });
        trace = parent[trace]!;
      }
      path.reverse();
      return path;
    }
    const cx = cur % width;
    const cy = (cur - cx) / width;
    for (const d of DIRS) {
      const nx = cx + d.dx;
      const ny = cy + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
        continue;
      }
      const ni = ny * width + nx;
      if (visited[ni] === 0 && tiles[ni] !== 'wall') {
        visited[ni] = 1;
        parent[ni] = cur;
        queue[tail++] = ni;
      }
    }
  }
  return null;
}

function walkIntoFirstEncounter(initial: RunState, content: ContentPack = CONTENT_PACK): RunState {
  let state = initial;
  const initialTarget =
    state.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common') ??
    state.dungeon.encounters.find((e) => !e.resolved);
  if (initialTarget === undefined) {
    throw new Error('Expected at least one unresolved encounter on floor');
  }
  const targetId = initialTarget.id;

  for (let i = 0; i < 160 && state.phase === 'explore'; i += 1) {
    if (state.pendingShrineOffer !== undefined && state.pendingShrineOffer !== null) {
      state = step(state, { type: 'choose_reward', optionIndex: -1 }, content);
      continue;
    }
    if (state.pendingSanctuaryId !== undefined) {
      state = step(state, { type: 'choose_sanctuary', choice: 'leave' }, content);
      continue;
    }
    const enc = state.dungeon.encounters.find((e) => e.id === targetId && !e.resolved);
    if (enc === undefined) {
      break;
    }
    const path = findGridPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (path === null || path.length < 2) {
      state = step(state, { type: 'wait' }, content);
      continue;
    }
    const next = path[1]!;
    const dx = next.x - state.dungeon.playerPos.x;
    const dy = next.y - state.dungeon.playerPos.y;
    const dir: Direction = dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up';
    state = step(state, { type: 'move', dir }, content);
  }

  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error(`Expected battle entry, landed in phase=${state.phase}`);
  }
  return state;
}

function descendToFloor(
  initial: RunState,
  targetFloor: number,
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onStairs: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) =>
          e.tier === 'boss' ? { ...e, resolved: true } : e,
        ),
      },
    };
    state = step(onStairs, { type: 'descend' }, content);
  }
  return state;
}

function totalDirectAttackOutput(events: readonly SimEvent[], actorUid: string): number {
  let total = 0;
  for (const ev of events) {
    if (ev.type === 'attack_resolved' && ev.actorUid === actorUid && ev.skillId !== 'echo_discharge') {
      total += ev.damage + ev.blockedByShield;
    }
  }
  return total;
}

function totalEchoDischargeOutput(events: readonly SimEvent[], actorUid: string): number {
  let total = 0;
  for (const ev of events) {
    if (ev.type === 'attack_resolved' && ev.actorUid === actorUid && ev.skillId === 'echo_discharge') {
      total += ev.damage + ev.blockedByShield;
    }
  }
  return total;
}

function assertCleanViewModel(vm: UiViewModel, state: RunState, label: string): void {
  expect(vm.phase, `${label}: phase`).toBe(state.phase);
  expect(vm.party.length, `${label}: party count`).toBe(state.party.members.length);
  expect(vm.codex.totalSpecies, `${label}: codex total`).toBeGreaterThanOrEqual(
    CONTENT_PACK.species.length,
  );
  expect(vm.codex.globalBonusSummary.length, `${label}: bonus summary`).toBeGreaterThan(0);

  for (const ally of vm.party) {
    const expectedName = SPECIES_NAME_BY_ID.get(ally.speciesId);
    expect(expectedName, `${label}: known ally species ${ally.speciesId}`).toBeDefined();
    expect(ally.name, `${label}: ally display name`).toBe(expectedName);
    expect(ally.name, `${label}: ally name not raw id`).not.toBe(ally.speciesId);
    expect(Number.isFinite(ally.hp), `${label}: ally finite hp`).toBe(true);
    expect(Number.isFinite(ally.maxHp), `${label}: ally finite maxHp`).toBe(true);
    expect(ally.maxHp, `${label}: ally maxHp > 0`).toBeGreaterThan(0);
    expect(ally.skills && ally.skills.length > 0, `${label}: ally has skills`).toBe(true);
    for (const sk of ally.skills ?? []) {
      expect(sk.name.trim().length, `${label}: skill name non-empty`).toBeGreaterThan(0);
      expect(sk.name, `${label}: skill name not raw id`).not.toBe(sk.id);
    }
  }

  expect(vm.relics.length, `${label}: relic count`).toBe(state.relics.length);
  for (const relic of vm.relics) {
    const expectedRelic = RELIC_DEF_BY_ID.get(relic.id);
    expect(expectedRelic, `${label}: known relic ${relic.id}`).toBeDefined();
    expect(relic.name, `${label}: relic name`).toBe(expectedRelic!.name);
    expect(relic.name, `${label}: relic name not raw id`).not.toBe(relic.id);
    expect(relic.upside, `${label}: relic upside not placeholder`).not.toBe('遗物增益待内容包载入');
    expect(relic.upside.trim().length, `${label}: relic upside non-empty`).toBeGreaterThan(0);
    expect(relic.downside.trim().length, `${label}: relic downside non-empty`).toBeGreaterThan(0);
  }

  if (state.phase === 'battle') {
    expect(vm.battle, `${label}: battle view present`).not.toBeNull();
    const battle = vm.battle!;
    expect(battle.foes.length, `${label}: foes non-empty`).toBeGreaterThan(0);
    for (const foe of battle.foes) {
      const expectedFoeName = SPECIES_NAME_BY_ID.get(foe.speciesId);
      expect(expectedFoeName, `${label}: known foe species ${foe.speciesId}`).toBeDefined();
      expect(foe.name, `${label}: foe display name`).toBe(expectedFoeName);
      expect(foe.name, `${label}: foe name not raw id`).not.toBe(foe.speciesId);
    }
    expect(battle.enemyIntents && battle.enemyIntents.length > 0, `${label}: intents`).toBe(true);
    for (const intent of battle.enemyIntents ?? []) {
      expect(intent.label.trim().length, `${label}: intent label`).toBeGreaterThan(0);
      expect(intent.skillName && intent.skillName.trim().length > 0, `${label}: intent skill`).toBe(
        true,
      );
    }
    expect(battle.binding, `${label}: binding telemetry`).not.toBeNull();
    expect(battle.binding!.targetName, `${label}: binding target name`).not.toBe(
      battle.binding!.targetSpeciesId,
    );
    expect(battle.binding!.chancePct, `${label}: chancePct lower bound`).toBeGreaterThanOrEqual(5);
    expect(battle.binding!.chancePct, `${label}: chancePct upper bound`).toBeLessThanOrEqual(95);
    expect(battle.turnOrder && battle.turnOrder.length >= 2, `${label}: turnOrder`).toBe(true);
  }

  if (state.phase === 'victory' || state.phase === 'gameover') {
    expect(vm.settlement, `${label}: settlement view present`).not.toBeNull();
    const settlement = vm.settlement!;
    expect(settlement.outcome, `${label}: settlement outcome`).toBe(
      state.phase === 'victory' ? 'victory' : 'defeat',
    );
    if (state.phase === 'victory') {
      expect(settlement.deathCauseName, `${label}: victory deathCauseName`).toBeNull();
    }
    for (const beast of settlement.newlyBoundBeasts ?? []) {
      expect(beast.name, `${label}: newly bound beast name`).toBe(
        SPECIES_NAME_BY_ID.get(beast.speciesId),
      );
    }
  }
}

function buildTerminalRunFromLiveState(
  liveState: RunState,
  outcome: 'victory' | 'gameover',
  options?: {
    readonly newlyPactedSpeciesIds?: readonly string[];
    readonly battlesWon?: number;
    readonly deathCause?: string | null;
  },
): RunState {
  const existingEntries: Record<string, CodexEntry> = {};
  for (const [id, entry] of Object.entries(liveState.codex.entries)) {
    existingEntries[id] = {
      speciesId: entry.speciesId,
      seenCount: entry.seenCount,
      pactedCount: entry.pactedCount,
      discoveredAffixes: [...entry.discoveredAffixes],
    };
  }
  const newlyPacted: string[] = [];
  for (const spId of options?.newlyPactedSpeciesIds ?? []) {
    const prev = existingEntries[spId];
    if (prev === undefined || prev.pactedCount === 0) {
      newlyPacted.push(spId);
    }
    existingEntries[spId] = {
      speciesId: spId,
      seenCount: Math.max(2, (prev?.seenCount ?? 0) + 1),
      pactedCount: Math.max(1, (prev?.pactedCount ?? 0) + 1),
      discoveredAffixes: prev ? [...prev.discoveredAffixes] : [],
    };
  }
  let pactedCount = 0;
  for (const entry of Object.values(existingEntries)) {
    if (entry.pactedCount > 0) {
      pactedCount += 1;
    }
  }
  const totalSpeciesCount = Math.max(CONTENT_PACK.species.length, pactedCount);
  const codex: CodexSnapshot = {
    entries: existingEntries,
    pactedSpeciesCount: pactedCount,
    totalSpeciesCount,
    globalBonusBp: Math.min(1000, Math.floor((pactedCount * 1000) / totalSpeciesCount)),
  };

  return {
    ...liveState,
    phase: outcome,
    battle: null,
    codex,
    stats: {
      ...liveState.stats,
      battlesWon: options?.battlesWon ?? Math.max(1, liveState.stats.battlesWon + liveState.floor),
      pactsAttempted: liveState.stats.pactsAttempted + newlyPacted.length,
      pactsSucceeded: liveState.stats.pactsSucceeded + newlyPacted.length,
      newlyPactedSpeciesIds: newlyPacted,
      maxFloorReached: Math.max(liveState.stats.maxFloorReached, liveState.floor),
      deathFloor: outcome === 'gameover' ? liveState.floor : null,
      deathCause: outcome === 'gameover' ? (options?.deathCause ?? 'seal_edict') : null,
    },
  };
}

// =============================================================================
// PILLAR 1: All 20 CONTENT_PACK.unlockRules × Progression × Loadout × Sim × UI
// =============================================================================
describe('M3 E2E Pillar 1 — All 20 CONTENT_PACK.unlockRules, 12 Starters, 5 Relics & 3 Difficulties', () => {
  it('enforces exact 0-run defaults on createDefaultMetaProgress(CONTENT_PACK) and rejects every locked starter, relic, and difficulty', () => {
    expect(CONTENT_PACK.defaultStarterSpeciesIds).toEqual(SANCTUARY_DEFAULT_STARTER_SPECIES_IDS);
    expect(CONTENT_PACK.difficulties).toEqual(SANCTUARY_DIFFICULTIES);
    expect(CONTENT_PACK.unlockRules).toEqual(SANCTUARY_UNLOCK_RULES);
    expect(CONTENT_PACK.unlockRules?.length).toBeGreaterThanOrEqual(20);
    expect(CONTENT_PACK.difficulties?.length).toBe(3);

    const freshMeta = createDefaultMetaProgress(CONTENT_PACK);
    const ev = evaluateMetaProgress(freshMeta, CONTENT_PACK);
    // Omitting optional content parameter MUST resolve identically to CONTENT_PACK (all authored rules)
    expect(evaluateMetaProgress(freshMeta)).toEqual(ev);

    expect(ev.unlockedStarterIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);
    expect(ev.unlockedStartingRelicIds).toEqual([]);
    expect(ev.unlockedDifficultyIds).toEqual(['standard']);
    expect(ev.unlockedRuleIds).toEqual([
      'default_starter_echo_eave',
      'default_starter_corrode_moss',
      'default_starter_ember_candle',
      'default_difficulty_standard',
    ]);
    expect(ev.rules.length).toBe(SANCTUARY_UNLOCK_RULES.length);
    const expectedLockedCount = SANCTUARY_UNLOCK_RULES.filter(
      (r) => r.condition.kind !== 'default',
    ).length;
    expect(ev.rules.filter((r) => !r.unlocked).length).toBe(expectedLockedCount);

    const lockedStarters = ALL_12_STARTERS.filter(
      (id) => !(SANCTUARY_DEFAULT_STARTER_SPECIES_IDS as readonly string[]).includes(id),
    );
    expect(lockedStarters.length).toBe(9);
    for (const lockedStarter of lockedStarters) {
      expect(
        updateHubSelection(freshMeta, { starterIds: [lockedStarter] }, CONTENT_PACK),
        `locked starter ${lockedStarter}`,
      ).toEqual({ ok: false, reason: 'locked_or_unknown_starter' });
    }

    for (const lockedRelic of ALL_5_STARTING_RELICS) {
      expect(
        updateHubSelection(freshMeta, { startingRelicId: lockedRelic }, CONTENT_PACK),
        `locked relic ${lockedRelic}`,
      ).toEqual({ ok: false, reason: 'locked_or_unknown_relic' });
    }

    for (const lockedDiff of ['ashen', 'abyssal'] as const) {
      expect(
        updateHubSelection(freshMeta, { difficultyId: lockedDiff }, CONTENT_PACK),
        `locked difficulty ${lockedDiff}`,
      ).toEqual({ ok: false, reason: 'locked_or_unknown_difficulty' });
    }
  });

  it('progressively unlocks ALL 16 earnable rules at exact codex, clan, and victory thresholds in exact order', () => {
    const corrode = getSpeciesByClan('corrode');
    const seal = getSpeciesByClan('seal');
    const echo = getSpeciesByClan('echo');
    const ember = getSpeciesByClan('ember');

    const evalWith = (pacted: readonly string[], runsCompleted = 0) =>
      evaluateMetaProgress(
        {
          codex: buildCodexFromPacted(pacted),
          unlockedRelicIds: [],
          bestFloor: runsCompleted > 0 ? 5 : 3,
          runsCompleted,
          runsAttempted: Math.max(1, runsCompleted),
        },
        CONTENT_PACK,
      );

    const getCodexBoundTarget = (ruleId: string): number => {
      const rule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === ruleId);
      if (!rule || rule.condition.kind !== 'codex_bound_count') {
        throw new Error(`Expected codex_bound_count rule: ${ruleId}`);
      }
      return rule.condition.count;
    };

    // Build a deterministic 24-species roster (6 per clan) ordered round-robin across clans
    const ordered24: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      ordered24.push(echo[i]!, corrode[i]!, ember[i]!, seal[i]!);
    }

    // 1. (steleTarget - 1) -> steleTarget bound species: seal_stele unlocks at exact steleTarget
    const steleTarget = getCodexBoundTarget('starter_seal_stele');
    const lanternTarget = getCodexBoundTarget('relic_start_night_lantern');
    const ashenTarget = getCodexBoundTarget('difficulty_ashen');

    const beforeStele = ordered24.slice(0, steleTarget - 1);
    const evBeforeStele = evalWith(beforeStele);
    expect(evBeforeStele.unlockedStarterIds).not.toContain('seal_stele');
    expect(evBeforeStele.rules.find((r) => r.rule.id === 'starter_seal_stele')).toMatchObject({
      unlocked: false,
      current: steleTarget - 1,
      target: steleTarget,
      remaining: 1,
      progressLabel: `${steleTarget - 1}/${steleTarget}`,
    });

    const atStele = ordered24.slice(0, steleTarget);
    const evAtStele = evalWith(atStele);
    expect(evAtStele.unlockedStarterIds).toContain('seal_stele');
    expect(evAtStele.unlockedStartingRelicIds).toEqual(
      lanternTarget <= steleTarget ? ['relic_night_lantern'] : [],
    );
    expect(evAtStele.unlockedDifficultyIds).toEqual(['standard']);

    // 2. Starting relic & 'ashen' total-codex milestones derived dynamically from SANCTUARY_UNLOCK_RULES
    const relicMilestones = SANCTUARY_UNLOCK_RULES.filter(
      (
        r,
      ): r is UnlockRuleDef & {
        readonly reward: { readonly kind: 'starting_relic'; readonly relicId: string };
        readonly condition: { readonly kind: 'codex_bound_count'; readonly count: number };
      } =>
        r.reward.kind === 'starting_relic' &&
        r.condition.kind === 'codex_bound_count' &&
        r.condition.count <= 24,
    );
    const expectedRelicCounts = Array.from(
      new Set<number>([
        ...relicMilestones.flatMap((m) => [m.condition.count - 1, m.condition.count]),
        ashenTarget - 1,
        ashenTarget,
      ]),
    )
      .filter((count) => count >= 0 && count <= 24)
      .sort((a, b) => a - b);

    for (const count of expectedRelicCounts) {
      const expectedRelics = relicMilestones
        .filter((m) => count >= m.condition.count)
        .map((m) => m.reward.relicId);
      const expectedAshen = count >= ashenTarget;
      const evStep = evalWith(ordered24.slice(0, count), 0);
      expect(evStep.unlockedStartingRelicIds, `count=${count}`).toEqual(expectedRelics);
      expect(evStep.unlockedDifficultyIds, `diff at count=${count}`).toEqual(
        expectedAshen ? ['standard', 'ashen'] : ['standard'],
      );
    }

    // 3. Per-clan 3-bound (uncommon) and 6-bound (rare) starters verified individually
    const clanTargets: readonly {
      readonly clan: Clan;
      readonly pool: readonly string[];
      readonly uncommonStarter: string;
      readonly rareStarter: string;
    }[] = [
      { clan: 'corrode', pool: corrode, uncommonStarter: 'corrode_rust', rareStarter: 'corrode_abyss' },
      { clan: 'seal', pool: seal, uncommonStarter: 'seal_vermilion', rareStarter: 'seal_script' },
      { clan: 'echo', pool: echo, uncommonStarter: 'echo_well', rareStarter: 'echo_chime' },
      { clan: 'ember', pool: ember, uncommonStarter: 'ember_shrine', rareStarter: 'ember_kiln' },
    ];

    for (const ct of clanTargets) {
      const at2 = evalWith(ct.pool.slice(0, 2));
      expect(at2.unlockedStarterIds, `${ct.clan} @2`).not.toContain(ct.uncommonStarter);
      expect(at2.unlockedStarterIds, `${ct.clan} @2`).not.toContain(ct.rareStarter);

      const at3 = evalWith(ct.pool.slice(0, 3));
      expect(at3.unlockedStarterIds, `${ct.clan} @3`).toContain(ct.uncommonStarter);
      expect(at3.unlockedStarterIds, `${ct.clan} @3`).not.toContain(ct.rareStarter);

      const at5 = evalWith(ct.pool.slice(0, 5));
      expect(at5.unlockedStarterIds, `${ct.clan} @5`).toContain(ct.uncommonStarter);
      expect(at5.unlockedStarterIds, `${ct.clan} @5`).not.toContain(ct.rareStarter);

      const at6 = evalWith(ct.pool.slice(0, 6));
      expect(at6.unlockedStarterIds, `${ct.clan} @6`).toContain(ct.uncommonStarter);
      expect(at6.unlockedStarterIds, `${ct.clan} @6`).toContain(ct.rareStarter);
    }

    // 4. Victory gate: 24 bound + 0 clears keeps 'abyssal' locked; 1 victory unlocks all core + full-codex rules dynamically!
    const ev24NoWin = evalWith(ordered24, 0);
    expect(ev24NoWin.unlockedRuleIds.length).toBeGreaterThanOrEqual(19);
    expect(ev24NoWin.unlockedRuleIds.length).toBeLessThan(SANCTUARY_UNLOCK_RULES.length);
    expect(ev24NoWin.unlockedDifficultyIds).toEqual(['standard', 'ashen']);

    const ev24WithWin = evalWith(ordered24, 1);
    expect(ev24WithWin.unlockedStarterIds).toEqual(expect.arrayContaining([...ALL_12_STARTERS]));
    expect(ev24WithWin.unlockedStartingRelicIds).toEqual(
      expect.arrayContaining([...ALL_5_STARTING_RELICS]),
    );
    expect(ev24WithWin.unlockedDifficultyIds).toEqual([...ALL_3_DIFFICULTIES]);

    // Full codex + victory unlocks 100% of SANCTUARY_UNLOCK_RULES (supports 20 -> 36+ rule expansions)
    const allSpeciesIds = CONTENT_PACK.species.map((s) => s.id);
    const evAllRules = evalWith(allSpeciesIds, 5);
    expect(evAllRules.unlockedRuleIds.length).toBe(SANCTUARY_UNLOCK_RULES.length);
    expect(evAllRules.rules.every((r) => r.unlocked)).toBe(true);
  });

  it('launches ALL 12 unlockable starters across 4 valid 3-beast squads through hub -> loadout -> sim -> battle -> save/load -> LiveAdapter cleanly', () => {
    const fullMeta = createFullyUnlockedMeta();
    const flattened = FOUR_STARTER_SQUADS.flat();
    expect(new Set(flattened).size).toBe(12);
    expect([...flattened].sort()).toEqual([...ALL_12_STARTERS].sort());

    const pinnedPack = withPinnedFloor1Encounter('enc_f1_moss_candle');

    for (let idx = 0; idx < FOUR_STARTER_SQUADS.length; idx += 1) {
      const squad = FOUR_STARTER_SQUADS[idx]!;
      const storage = new MemoryStorage();

      const selRes = updateHubSelection(
        fullMeta,
        {
          starterIds: [...squad],
          startingRelicId: null,
          difficultyId: 'standard',
        },
        CONTENT_PACK,
      );
      expect(selRes.ok, `squad ${idx} selection`).toBe(true);
      if (!selRes.ok) continue;

      const loadout = buildHubRunLoadout(selRes.meta, pinnedPack, { maxFloors: 5 });
      expect(loadout.starterParty.map((s) => s.speciesId)).toEqual([...squad]);

      const run = createRun(202600 + idx, loadout);
      expect(run.party.members.map((m) => m.speciesId)).toEqual([...squad]);

      const exploreVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      assertCleanViewModel(exploreVm, run, `squad-${idx}-explore`);

      // Exercise ALL 3 members of each squad as active frontline lead so all 12 starters execute
      // battle entry (including on_enter passives like echo_chime), use_skill, save/load, and LiveAdapter!
      for (let leadSlot = 0; leadSlot < 3; leadSlot += 1) {
        const prepared =
          leadSlot === 0
            ? run
            : step(run, { type: 'switch_active', memberIndex: leadSlot }, pinnedPack);
        expect(prepared.party.activeIndex).toBe(leadSlot);

        const inBattle = walkIntoFirstEncounter(prepared, pinnedPack);
        const battleVm = projectRunStateToViewModel(inBattle, { content: CONTENT_PACK });
        assertCleanViewModel(battleVm, inBattle, `squad-${idx}-lead-${leadSlot}-battle-enter`);

        // Verify active skill impact previews and bench switchForecasts are cleanly projected
        expect(battleVm.battle!.activeSkills && battleVm.battle!.activeSkills.length > 0).toBe(true);
        for (const ally of battleVm.party) {
          if (!ally.isActive && ally.hp > 0) {
            expect(ally.switchForecast, `squad-${idx}-lead-${leadSlot}-switchForecast`).toBeDefined();
            expect(ally.switchForecast!.tooltip.trim().length).toBeGreaterThan(0);
          }
        }

        const afterSkill = step(inBattle, { type: 'use_skill', skillIndex: 0 }, pinnedPack);
        expect(afterSkill.tick).toBe(inBattle.tick + 1);
        expect(afterSkill.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);

        // Save -> Load roundtrip with exact stateHash determinism
        expect(
          saveRunState(afterSkill, storage, () => 1796000000000 + idx * 10 + leadSlot).ok,
        ).toBe(true);
        const loaded = loadRunSave(storage);
        expect(loaded.status, `squad ${idx} lead ${leadSlot} loadRunSave`).toBe('ok');
        if (loaded.status === 'ok') {
          expect(stateHash(loaded.data.state)).toBe(stateHash(afterSkill));
          expect(loaded.data.stateHash).toBe(stateHash(afterSkill));
          expect(loaded.data.state.party.members.map((m) => m.speciesId)).toEqual([...squad]);

          const postVm = projectRunStateToViewModel(loaded.data.state, { content: CONTENT_PACK });
          assertCleanViewModel(
            postVm,
            loaded.data.state,
            `squad-${idx}-lead-${leadSlot}-post-skill-reloaded`,
          );
        }
      }
    }
  });

  it('launches ALL 3 difficulty tiers (standard / ashen / abyssal) with exact scaling, hostility, save determinism, and LiveAdapter projection', () => {
    const fullMeta = createFullyUnlockedMeta();
    const pinnedPack = withPinnedFloor1Encounter('enc_f1_moss_candle');

    const byDifficulty = new Map<
      (typeof ALL_3_DIFFICULTIES)[number],
      { readonly explore: RunState; readonly battle: RunState; readonly afterSkill: RunState }
    >();

    for (const diffId of ALL_3_DIFFICULTIES) {
      const storage = new MemoryStorage();
      const sel = updateHubSelection(
        fullMeta,
        {
          starterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
          startingRelicId: null,
          difficultyId: diffId,
        },
        CONTENT_PACK,
      );
      expect(sel.ok, `select ${diffId}`).toBe(true);
      if (!sel.ok) continue;

      const loadout = buildHubRunLoadout(sel.meta, pinnedPack, { maxFloors: 5 });
      if (diffId === 'standard') {
        expect(loadout.difficultyId).toBeUndefined();
      } else {
        expect(loadout.difficultyId).toBe(diffId);
      }

      const explore = createRun(202610, loadout);
      const battle = walkIntoFirstEncounter(explore, pinnedPack);
      const afterSkill = step(battle, { type: 'use_skill', skillIndex: 0 }, pinnedPack);

      expect(saveRunState(afterSkill, storage, () => 1796010000000).ok).toBe(true);
      const loaded = loadRunSave(storage);
      expect(loaded.status, `reload ${diffId}`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(afterSkill));
        expect(loaded.data.state.difficultyId).toBe(diffId === 'standard' ? undefined : diffId);
        const vm = projectRunStateToViewModel(loaded.data.state, { content: CONTENT_PACK });
        assertCleanViewModel(vm, loaded.data.state, `difficulty-${diffId}`);
        expect(vm.dungeon.floorHostility).toBe(loaded.data.state.floorHostility);
      }

      byDifficulty.set(diffId, { explore, battle, afterSkill });
    }

    const std = byDifficulty.get('standard')!;
    const ash = byDifficulty.get('ashen')!;
    const aby = byDifficulty.get('abyssal')!;

    // Exact floorHostility ladder: 10 > 5 > 0
    expect(std.explore.floorHostility).toBe(0);
    expect(ash.explore.floorHostility).toBe(5);
    expect(aby.explore.floorHostility).toBe(10);
    expect(aby.explore.floorHostility).toBeGreaterThan(ash.explore.floorHostility);
    expect(ash.explore.floorHostility).toBeGreaterThan(std.explore.floorHostility);

    // Exact difficultyId encoding
    expect('difficultyId' in std.explore).toBe(false);
    expect(ash.explore.difficultyId).toBe('ashen');
    expect(aby.explore.difficultyId).toBe('abyssal');

    // Difficulty tier & floorHostility persist across descend and restart
    const ashFloor2 = descendToFloor(ash.explore, 2, pinnedPack);
    expect(ashFloor2.difficultyId).toBe('ashen');
    expect(ashFloor2.floorHostility).toBe(5);
    const abyRestarted = step(aby.explore, { type: 'restart', seed: 202611 }, pinnedPack);
    expect(abyRestarted.difficultyId).toBe('abyssal');
    expect(abyRestarted.floorHostility).toBe(10);

    // Exact enemy scaling ladder on every spawned foe (HP, shield, powerScaleBp)
    expect(std.battle.battle!.enemies.length).toBe(2);
    for (const enemyIdx of [0, 1] as const) {
      const stdE = std.battle.battle!.enemies[enemyIdx]!;
      const ashE = ash.battle.battle!.enemies[enemyIdx]!;
      const abyE = aby.battle.battle!.enemies[enemyIdx]!;

      expect(abyE.maxHp).toBeGreaterThan(ashE.maxHp);
      expect(ashE.maxHp).toBeGreaterThan(stdE.maxHp);
      expect(ashE.shield).toBe(stdE.shield + 3);
      expect(abyE.shield).toBe(stdE.shield + 6);
      expect(abyE.powerScaleBp!).toBeGreaterThan(ashE.powerScaleBp!);
      expect(ashE.powerScaleBp!).toBeGreaterThan(stdE.powerScaleBp!);
    }
  });

  it('activates ALL 5 starting relics accurately on Floor 1 through hub -> loadout -> sim -> save/load -> LiveAdapter', () => {
    const fullMeta = createFullyUnlockedMeta();
    const pinnedPack = withPinnedFloor1Encounter('enc_f1_moss_candle');

    const launchWithRelic = (relicId: string | null) => {
      const sel = updateHubSelection(
        fullMeta,
        {
          starterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
          startingRelicId: relicId,
          difficultyId: 'standard',
        },
        CONTENT_PACK,
      );
      expect(sel.ok, `select relic ${String(relicId)}`).toBe(true);
      if (!sel.ok) {
        throw new Error(`Failed to select relic ${String(relicId)}`);
      }
      const loadout = buildHubRunLoadout(sel.meta, pinnedPack, { maxFloors: 5 });
      if (relicId === null) {
        expect(loadout.startingRelicIds).toBeUndefined();
      } else {
        expect(loadout.startingRelicIds).toEqual([relicId]);
      }
      const explore = createRun(202620, loadout);
      const battle = walkIntoFirstEncounter(explore, pinnedPack);
      const afterSkill = step(battle, { type: 'use_skill', skillIndex: 0 }, pinnedPack);

      // Verify save/load stateHash determinism & clean LiveAdapter projection for every starting relic
      const storage = new MemoryStorage();
      expect(saveRunState(battle, storage, () => 1796020000000).ok).toBe(true);
      const loaded = loadRunSave(storage);
      expect(loaded.status, `reload relic ${String(relicId)}`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(battle));
        const vm = projectRunStateToViewModel(loaded.data.state, { content: CONTENT_PACK });
        assertCleanViewModel(vm, loaded.data.state, `starting-relic-${String(relicId)}`);
        if (relicId !== null) {
          expect(vm.relics.map((r) => r.id)).toEqual([relicId]);
          expect(vm.relics[0]!.name).toBe(RELIC_DEF_BY_ID.get(relicId)!.name);
        }
      }

      return { explore, battle, afterSkill };
    };

    const base = launchWithRelic(null);
    const baseActiveUid = base.battle.party.members[0]!.uid;
    const baseDirectDmg = totalDirectAttackOutput(base.afterSkill.lastEvents, baseActiveUid);
    const baseEchoDmg = totalEchoDischargeOutput(base.afterSkill.lastEvents, baseActiveUid);
    expect(baseDirectDmg).toBeGreaterThan(0);
    expect(baseEchoDmg).toBeGreaterThan(0);

    // 1. relic_night_lantern: visionRadiusDelta +1 (8 vs 7), battle-start enemy hostility +5 (non-double-counted), flee hostility halved (5 vs 10)
    const lantern = launchWithRelic('relic_night_lantern');
    expect(base.explore.dungeon.visionRadius).toBe(7);
    expect(lantern.explore.dungeon.visionRadius).toBe(8);
    expect(lantern.explore.floorHostility).toBe(0);
    expect(lantern.battle.battle!.enemies[0]!.hostility).toBe(
      base.battle.battle!.enemies[0]!.hostility + 5,
    );
    const baseFled = step(base.battle, { type: 'flee' }, pinnedPack);
    const lanternFled = step(lantern.battle, { type: 'flee' }, pinnedPack);
    expect(baseFled.floorHostility).toBe(10);
    expect(lanternFled.floorHostility).toBe(5);
    const lanternVm = projectRunStateToViewModel(lantern.battle, { content: CONTENT_PACK });
    expect(lanternVm.battle?.fleeHostilityDelta).toBe(5);

    // 2. relic_vermilion_cord: +1800 bp (+18%) pact bonus & -17% direct damage drawback
    const cord = launchWithRelic('relic_vermilion_cord');
    const expectedCordChanceBp = Math.min(9500, base.battle.battle!.pactFactors.chanceBp + 1800);
    expect(cord.battle.battle!.pactFactors.chanceBp).toBe(expectedCordChanceBp);
    expect(cord.battle.battle!.pactFactors.chanceBp).toBeGreaterThan(
      base.battle.battle!.pactFactors.chanceBp,
    );
    const cordDirectDmg = totalDirectAttackOutput(
      cord.afterSkill.lastEvents,
      cord.battle.party.members[0]!.uid,
    );
    expect(cordDirectDmg).toBeLessThan(baseDirectDmg);

    // 3. relic_bronze_ruler: on_battle_start +14 shield to active ally & -14% direct damage drawback
    const ruler = launchWithRelic('relic_bronze_ruler');
    expect(ruler.battle.party.members[0]!.shield).toBe(base.battle.party.members[0]!.shield + 14);
    const rulerDirectDmg = totalDirectAttackOutput(
      ruler.afterSkill.lastEvents,
      ruler.battle.party.members[0]!.uid,
    );
    expect(rulerDirectDmg).toBeLessThan(baseDirectDmg);

    // 4. relic_echo_bell: +60% (x1.60) echo_discharge damage for echo clan & -100 bp (-1%) pact drawback
    const bell = launchWithRelic('relic_echo_bell');
    const bellEchoDmg = totalEchoDischargeOutput(
      bell.afterSkill.lastEvents,
      bell.battle.party.members[0]!.uid,
    );
    const expectedBellEchoDmg = Math.max(1, Math.floor((baseEchoDmg * 16000 + 5000) / 10000));
    expect(bellEchoDmg).toBe(expectedBellEchoDmg);
    expect(bellEchoDmg).toBeGreaterThan(baseEchoDmg);
    expect(bell.battle.battle!.pactFactors.chanceBp).toBe(
      Math.max(500, base.battle.battle!.pactFactors.chanceBp - 100),
    );

    // 5. relic_obsidian_jade: -12% maxHp applied immediately on Floor 1 createRun & +24% direct damage
    const jade = launchWithRelic('relic_obsidian_jade');
    for (let i = 0; i < base.explore.party.members.length; i += 1) {
      const baseMax = base.explore.party.members[i]!.maxHp;
      const expectedJadeMax = Math.max(1, Math.floor((baseMax * 8800 + 5000) / 10000));
      expect(jade.explore.party.members[i]!.maxHp).toBe(expectedJadeMax);
      expect(jade.explore.party.members[i]!.hp).toBe(expectedJadeMax);
      expect(jade.explore.party.members[i]!.maxHp).toBeLessThan(baseMax);
    }
    const jadeDirectDmg = totalDirectAttackOutput(
      jade.afterSkill.lastEvents,
      jade.battle.party.members[0]!.uid,
    );
    expect(jadeDirectDmg).toBeGreaterThan(baseDirectDmg);

    // Restart preserves startingRelicIds cleanly without double-applying -12% maxHp or losing visionRadius
    const jadeRestarted = step(jade.explore, { type: 'restart', seed: 202620 }, pinnedPack);
    expect(jadeRestarted.startingRelicIds).toEqual(['relic_obsidian_jade']);
    expect(jadeRestarted.party.members.map((m) => m.maxHp)).toEqual(
      jade.explore.party.members.map((m) => m.maxHp),
    );
    const lanternRestarted = step(lantern.explore, { type: 'restart', seed: 202620 }, pinnedPack);
    expect(lanternRestarted.startingRelicIds).toEqual(['relic_night_lantern']);
    expect(lanternRestarted.dungeon.visionRadius).toBe(8);
  });
});

// =============================================================================
// PILLAR 2: Full Multi-Run Persistent Campaign Loop
// =============================================================================
describe('M3 E2E Pillar 2 — Full 3-Run Persistent Campaign Loop (commitSettledRunToStorage + loadMetaSave + resolveBootPlan)', () => {
  it('executes a full 3-run campaign with exact unlock diffs, mid-run resume, Floor 5 victory settlement, and persistent storage integrity', () => {
    const storage = new MemoryStorage();
    const defaultQuery = parseBootQuery('');
    const bootDefaults = {
      defaultSeed: 9999,
      defaultFloors: 5,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    };

    // Boot 0: completely empty storage
    const boot0Meta = loadMetaSave(storage);
    const boot0Run = loadRunSave(storage);
    expect(boot0Meta).toEqual({ status: 'empty', reason: 'not_found' });
    expect(boot0Run).toEqual({ status: 'empty', reason: 'not_found' });
    const plan0 = resolveBootPlan(defaultQuery, boot0Meta, boot0Run, bootDefaults);
    expect(plan0.mode).toBe('fresh');
    expect(plan0.metaLoaded).toBe(false);
    expect(plan0.notice).toBe('none');

    // =========================================================================
    // RUN 1: Standard, defeat on Floor 3 after pacting up to starter_seal_stele threshold
    // =========================================================================
    const steleRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'starter_seal_stele');
    if (!steleRule || steleRule.condition.kind !== 'codex_bound_count') {
      throw new Error('Expected codex_bound_count rule: starter_seal_stele');
    }
    const steleTarget = steleRule.condition.count;
    const run1NewSpecies =
      steleTarget <= 4 ? ['seal_stele'] : ['seal_stele', 'corrode_salt'];
    const run1BoundCount = 3 + run1NewSpecies.length;

    const run1Loadout = buildHubRunLoadout(null, CONTENT_PACK, { maxFloors: 5 });
    expect(run1Loadout.starterParty.map((s) => s.speciesId)).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
    ]);
    expect(run1Loadout.difficultyId).toBeUndefined();
    expect(run1Loadout.startingRelicIds).toBeUndefined();

    const run1Start = createRun(3001, run1Loadout);
    expect(run1Start.codex.pactedSpeciesCount).toBe(3);

    // Mid-run persistence on Floor 2
    const run1Floor2 = descendToFloor(run1Start, 2, CONTENT_PACK);
    expect(saveRunState(run1Floor2, storage, () => 1796100100000).ok).toBe(true);
    expect(storage.getItem(RUN_STORAGE_KEY)).not.toBeNull();

    // Advance to Floor 3 and settle defeat with newly pacted species -> unlocks starter_seal_stele
    const run1Floor3 = descendToFloor(run1Floor2, 3, CONTENT_PACK);
    const run1Terminal = buildTerminalRunFromLiveState(run1Floor3, 'gameover', {
      newlyPactedSpeciesIds: run1NewSpecies,
      battlesWon: 4,
      deathCause: 'seal_edict',
    });

    const run1Vm = projectRunStateToViewModel(run1Terminal, { content: CONTENT_PACK });
    assertCleanViewModel(run1Vm, run1Terminal, 'campaign-run1-settlement');

    const commit1 = commitSettledRunToStorage(
      null,
      run1Terminal,
      CONTENT_PACK,
      storage,
      () => 1796100200000,
    );
    expect(commit1.metaWrite).toEqual({ ok: true });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(META_STORAGE_KEY)).not.toBeNull();

    expect(commit1.meta.bestFloor).toBe(3);
    expect(commit1.meta.runsAttempted).toBe(1);
    expect(commit1.meta.runsCompleted).toBe(0);
    expect(commit1.meta.codex.pactedSpeciesCount).toBe(run1BoundCount);
    expect(commit1.meta.lastRunSummary).toEqual({
      outcome: 'gameover',
      floorReached: 3,
      maxFloors: 5,
      newlyPactedSpeciesIds: run1NewSpecies,
      battlesWon: 4,
      difficultyId: 'standard',
      deathCause: 'seal_edict',
      relicsCollected: 0,
      codexBoundBefore: 0,
    });
    // Exact Run 1 unlock diff derived against SANCTUARY_UNLOCK_RULES (zero default_* noise!)
    const defaultRuleIds = new Set(
      SANCTUARY_UNLOCK_RULES.filter((r) => r.condition.kind === 'default').map((r) => r.id),
    );
    const expectedRun1UnlockIds = evaluateMetaProgress(commit1.meta, CONTENT_PACK).unlockedRuleIds.filter(
      (id) => !defaultRuleIds.has(id),
    );
    expect(expectedRun1UnlockIds).toEqual(['starter_seal_stele']);
    expect(commit1.meta.lastRunUnlocks?.map((u) => u.id)).toEqual(expectedRun1UnlockIds);
    expect(commit1.meta.lastRunUnlocks?.[0]).toMatchObject({
      id: 'starter_seal_stele',
      kind: 'starter_species',
      speciesId: 'seal_stele',
    });

    const metaAfterRun1Res = loadMetaSave(storage);
    expect(metaAfterRun1Res.status).toBe('ok');
    if (metaAfterRun1Res.status !== 'ok') return;
    expect(metaAfterRun1Res.data.schemaVersion).toBe(META_SCHEMA_VERSION);
    expect(metaAfterRun1Res.data.lastRunSummary).toEqual(commit1.meta.lastRunSummary);
    expect(metaAfterRun1Res.data.lastRunUnlocks).toEqual(commit1.meta.lastRunUnlocks);
    expect(metaAfterRun1Res.data.unlockedStarterIds).toContain('seal_stele');

    const bootAfterRun1 = resolveBootPlan(
      defaultQuery,
      metaAfterRun1Res,
      loadRunSave(storage),
      bootDefaults,
    );
    expect(bootAfterRun1.mode).toBe('fresh');
    expect(bootAfterRun1.metaLoaded).toBe(true);
    expect(bootAfterRun1.notice).toBe('meta_loaded');
    expect(bootAfterRun1.initialCodex?.pactedSpeciesCount).toBe(run1BoundCount);

    // =========================================================================
    // RUN 2: Standard with newly selected seal_stele, Floor 4 defeat -> 12 total (3 per clan)
    // =========================================================================
    const selRun2 = updateHubSelection(
      metaAfterRun1Res.data,
      { starterIds: ['seal_stele', 'corrode_moss', 'ember_candle'] },
      CONTENT_PACK,
    );
    expect(selRun2.ok).toBe(true);
    if (!selRun2.ok) return;
    expect(saveMetaProgress(selRun2.meta, storage, () => 1796100300000).ok).toBe(true);

    const reloadedBeforeRun2 = loadMetaSave(storage);
    expect(reloadedBeforeRun2.status).toBe('ok');
    if (reloadedBeforeRun2.status !== 'ok') return;
    expect(reloadedBeforeRun2.data.selectedStarterIds).toEqual([
      'seal_stele',
      'corrode_moss',
      'ember_candle',
    ]);

    const run2Loadout = buildHubRunLoadout(reloadedBeforeRun2.data, CONTENT_PACK, { maxFloors: 5 });
    const run2Start = createRun(3002, run2Loadout);
    expect(run2Start.party.members[0]!.speciesId).toBe('seal_stele');
    expect(run2Start.party.members[0]!.shield).toBe(22);
    expect(run2Start.codex.pactedSpeciesCount).toBe(run1BoundCount);

    // Save mid-run on Floor 2, then reach Floor 4 and settle defeat with remaining species
    // Brings all 4 clans to exact 3 each (total = 12 bound)!
    const run2Floor2 = descendToFloor(run2Start, 2, CONTENT_PACK);
    expect(saveRunState(run2Floor2, storage, () => 1796100400000).ok).toBe(true);
    const run2Floor4 = descendToFloor(run2Floor2, 4, CONTENT_PACK);
    const run2NewSpecies = [
      ...(run1NewSpecies.includes('corrode_salt') ? [] : ['corrode_salt']), // corrode #2 if deferred from Run 1
      'corrode_rust', // corrode #3
      'seal_ink', // seal #2
      'seal_vermilion', // seal #3
      'echo_bamboo', // echo #2
      'echo_well', // echo #3
      'ember_pine', // ember #2
      'ember_shrine', // ember #3
    ];
    const run2Terminal = buildTerminalRunFromLiveState(run2Floor4, 'gameover', {
      newlyPactedSpeciesIds: run2NewSpecies,
      battlesWon: 7,
      deathCause: 'corrode_abyss',
    });

    const commit2 = commitSettledRunToStorage(
      reloadedBeforeRun2.data,
      run2Terminal,
      CONTENT_PACK,
      storage,
      () => 1796100500000,
    );
    expect(commit2.metaWrite).toEqual({ ok: true });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    expect(commit2.meta.bestFloor).toBe(4);
    expect(commit2.meta.runsAttempted).toBe(2);
    expect(commit2.meta.runsCompleted).toBe(0);
    expect(commit2.meta.codex.pactedSpeciesCount).toBe(12);
    expect(commit2.meta.lastRunSummary).toEqual({
      outcome: 'gameover',
      floorReached: 4,
      maxFloors: 5,
      newlyPactedSpeciesIds: run2NewSpecies,
      battlesWon: 7,
      difficultyId: 'standard',
      deathCause: 'corrode_abyss',
      relicsCollected: 0,
      codexBoundBefore: run1BoundCount,
    });

    // Exact Run 2 unlock diff: 2 starting relics + 4 clan-3 starters + ashen (12),
    // WITHOUT re-emitting Run 1's unlocks (derived dynamically against SANCTUARY_UNLOCK_RULES)!
    const run1UnlockedSet = new Set([...defaultRuleIds, ...expectedRun1UnlockIds]);
    const expectedRun2UnlockIds = evaluateMetaProgress(commit2.meta, CONTENT_PACK).unlockedRuleIds.filter(
      (id) => !run1UnlockedSet.has(id),
    );
    expect(expectedRun2UnlockIds).toEqual([
      'relic_start_night_lantern',
      'starter_corrode_rust',
      'starter_echo_well',
      'starter_seal_vermilion',
      'starter_ember_shrine',
      'relic_start_vermilion_cord',
      'difficulty_ashen',
    ]);
    expect(commit2.meta.lastRunUnlocks?.map((u) => u.id)).toEqual(expectedRun2UnlockIds);
    expect(commit2.meta.lastRunUnlocks?.some((u) => u.id === 'starter_seal_stele')).toBe(false);

    const metaAfterRun2Res = loadMetaSave(storage);
    expect(metaAfterRun2Res.status).toBe('ok');
    if (metaAfterRun2Res.status !== 'ok') return;
    expect(metaAfterRun2Res.data.unlockedStartingRelicIds).toEqual([
      'relic_night_lantern',
      'relic_vermilion_cord',
    ]);
    expect(metaAfterRun2Res.data.unlockedDifficultyIds).toEqual(['standard', 'ashen']);

    // =========================================================================
    // RUN 3: ashen + relic_night_lantern + custom 3-starter squad -> mid-run resume -> Floor 5 Victory!
    // =========================================================================
    const selRun3 = updateHubSelection(
      metaAfterRun2Res.data,
      {
        starterIds: ['seal_stele', 'corrode_rust', 'echo_well'],
        startingRelicId: 'relic_night_lantern',
        difficultyId: 'ashen',
      },
      CONTENT_PACK,
    );
    expect(selRun3.ok).toBe(true);
    if (!selRun3.ok) return;
    expect(saveMetaProgress(selRun3.meta, storage, () => 1796100600000).ok).toBe(true);

    const reloadedBeforeRun3 = loadMetaSave(storage);
    expect(reloadedBeforeRun3.status).toBe('ok');
    if (reloadedBeforeRun3.status !== 'ok') return;

    const run3Loadout = buildHubRunLoadout(reloadedBeforeRun3.data, CONTENT_PACK, { maxFloors: 5 });
    expect(run3Loadout.starterParty.map((s) => s.speciesId)).toEqual([
      'seal_stele',
      'corrode_rust',
      'echo_well',
    ]);
    expect(run3Loadout.startingRelicIds).toEqual(['relic_night_lantern']);
    expect(run3Loadout.difficultyId).toBe('ashen');

    const run3Start = createRun(3003, run3Loadout);
    expect(run3Start.difficultyId).toBe('ashen');
    expect(run3Start.startingRelicIds).toEqual(['relic_night_lantern']);
    expect(run3Start.relics.map((r) => r.id)).toEqual(['relic_night_lantern']);
    expect(run3Start.floorHostility).toBe(5);
    expect(run3Start.dungeon.visionRadius).toBe(8);

    // Mid-run battle persistence & verbatim resume via loadRunSave + resolveBootPlan
    const run3Battle = walkIntoFirstEncounter(run3Start, CONTENT_PACK);
    const run3AfterSkill = step(run3Battle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const savedMidRunHash = stateHash(run3AfterSkill);
    expect(saveRunState(run3AfterSkill, storage, () => 1796100700000).ok).toBe(true);

    const loadedRun3 = loadRunSave(storage);
    expect(loadedRun3.status).toBe('ok');
    const resumePlan = resolveBootPlan(
      defaultQuery,
      loadMetaSave(storage),
      loadedRun3,
      bootDefaults,
    );
    expect(resumePlan.mode).toBe('resume');
    expect(resumePlan.notice).toBe('resumed');
    expect(resumePlan.metaLoaded).toBe(true);
    expect(resumePlan.resumedState).not.toBeNull();
    expect(stateHash(resumePlan.resumedState!)).toBe(savedMidRunHash);
    expect(resumePlan.resumedState!.difficultyId).toBe('ashen');
    expect(resumePlan.resumedState!.startingRelicIds).toEqual(['relic_night_lantern']);
    assertCleanViewModel(
      projectRunStateToViewModel(resumePlan.resumedState!, { content: CONTENT_PACK }),
      resumePlan.resumedState!,
      'campaign-run3-resumed-battle',
    );

    // Descend through Floor 5 Boss floor and claim REAL victory via step('descend')
    const run3Floor5 = descendToFloor(run3Start, 5, CONTENT_PACK);
    expect(run3Floor5.floor).toBe(5);
    expect(run3Floor5.dungeon.isBossFloor).toBe(true);
    expect(run3Floor5.dungeon.stairsUnlocked).toBe(false);
    expect(run3Floor5.floorHostility).toBe(5);
    expect(run3Floor5.dungeon.visionRadius).toBe(8);

    const run3Victory = step(
      {
        ...run3Floor5,
        dungeon: {
          ...run3Floor5.dungeon,
          playerPos: { ...run3Floor5.dungeon.stairsPos },
          stairsUnlocked: true,
          encounters: run3Floor5.dungeon.encounters.map((e) =>
            e.tier === 'boss' ? { ...e, resolved: true } : e,
          ),
        },
        stats: {
          ...run3Floor5.stats,
          battlesWon: 11,
        },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
    expect(run3Victory.phase).toBe('victory');
    expect(run3Victory.stats.deathCause).toBeNull();
    assertCleanViewModel(
      projectRunStateToViewModel(run3Victory, { content: CONTENT_PACK }),
      run3Victory,
      'campaign-run3-victory',
    );

    // Commit victory: clears nightcodex.run.v1, unlocks ONLY 'abyssal' in lastRunUnlocks!
    const commit3 = commitSettledRunToStorage(
      reloadedBeforeRun3.data,
      run3Victory,
      CONTENT_PACK,
      storage,
      () => 1796100800000,
    );
    expect(commit3.metaWrite).toEqual({ ok: true });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    expect(commit3.meta.runsCompleted).toBe(1);
    expect(commit3.meta.runsAttempted).toBe(3);
    expect(commit3.meta.bestFloor).toBe(5);
    expect(commit3.meta.lastRunSummary).toEqual({
      outcome: 'victory',
      floorReached: 5,
      maxFloors: 5,
      newlyPactedSpeciesIds: [],
      battlesWon: 11,
      difficultyId: 'ashen',
      deathCause: null,
      relicsCollected: 1,
      codexBoundBefore: 12,
    });
    expect(commit3.meta.lastRunUnlocks?.map((u) => u.id)).toEqual(['difficulty_abyssal']);
    expect(commit3.meta.lastRunUnlocks?.[0]).toMatchObject({
      id: 'difficulty_abyssal',
      kind: 'difficulty',
      difficultyId: 'abyssal',
    });

    // Reload cleanly and verify 'abyssal' can now be selected and launched!
    const metaAfterRun3Res = loadMetaSave(storage);
    expect(metaAfterRun3Res.status).toBe('ok');
    if (metaAfterRun3Res.status !== 'ok') return;
    expect(metaAfterRun3Res.data.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);
    expect(metaAfterRun3Res.data.selectedStarterIds).toEqual([
      'seal_stele',
      'corrode_rust',
      'echo_well',
    ]);
    expect(metaAfterRun3Res.data.selectedStartingRelicId).toBe('relic_night_lantern');
    expect(metaAfterRun3Res.data.selectedDifficultyId).toBe('ashen');

    const selAbyssal = updateHubSelection(
      metaAfterRun3Res.data,
      { difficultyId: 'abyssal' },
      CONTENT_PACK,
    );
    expect(selAbyssal.ok).toBe(true);
    if (selAbyssal.ok) {
      const abyssalRun = createRun(3004, buildHubRunLoadout(selAbyssal.meta, CONTENT_PACK, { maxFloors: 5 }));
      expect(abyssalRun.difficultyId).toBe('abyssal');
      expect(abyssalRun.floorHostility).toBe(10);
      expect(abyssalRun.startingRelicIds).toEqual(['relic_night_lantern']);
      expect(abyssalRun.dungeon.visionRadius).toBe(8);
    }
  });
});

// =============================================================================
// PILLAR 3: Real Legacy v1 Save -> M3 20-Rule v2 Seamless Upgrade
// =============================================================================
describe('M3 E2E Pillar 3 — Legacy v1 Save (24-species & 48-species) to M3 20-Rule v2 Seamless Upgrade', () => {
  it('losslessly upgrades a legacy 24-species v1 save, auto-unlocks all qualifying 20-rule rewards, and launches a customized v2 run', () => {
    const storage = new MemoryStorage();
    const legacy12Pacted = [
      ...getSpeciesByClan('corrode').slice(0, 3),
      ...getSpeciesByClan('seal').slice(0, 3),
      ...getSpeciesByClan('echo').slice(0, 3),
      ...getSpeciesByClan('ember').slice(0, 3),
    ];
    const legacyCodex24 = buildCodexFromPacted(
      legacy12Pacted,
      {
        echo_eave: ['affix_sharp_fang'],
        seal_stele: ['affix_stone_shell'],
      },
      24,
    );
    expect(legacyCodex24.totalSpeciesCount).toBe(24);
    expect(legacyCodex24.pactedSpeciesCount).toBe(12);
    expect(legacyCodex24.globalBonusBp).toBe(500);

    // Authentic pre-M3 schemaVersion: 1 payload (no metaHash, no hub selection/unlock arrays)
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1795000000000,
        codex: legacyCodex24,
        unlockedRelicIds: ['relic_night_lantern', 'relic_moss_gourd'],
        bestFloor: 4,
        runsCompleted: 1,
        runsAttempted: 4,
      }),
    );

    const migrated = loadMetaSave(storage);
    expect(migrated.status).toBe('ok');
    if (migrated.status !== 'ok') return;

    expect(migrated.data.schemaVersion).toBe(META_SCHEMA_VERSION);
    expect(migrated.data.migratedFromVersion).toBe(1);
    expect(migrated.data.savedAt).toBe(1795000000000);
    expect(migrated.data.codex).toEqual(legacyCodex24);
    expect(migrated.data.codex.entries['echo_eave']?.discoveredAffixes).toEqual(['affix_sharp_fang']);
    expect(migrated.data.codex.entries['seal_stele']?.discoveredAffixes).toEqual([
      'affix_stone_shell',
    ]);
    expect(migrated.data.unlockedRelicIds).toEqual(['relic_moss_gourd', 'relic_night_lantern']);
    expect(migrated.data.bestFloor).toBe(4);
    expect(migrated.data.runsCompleted).toBe(1);
    expect(migrated.data.runsAttempted).toBe(4);

    // Auto-unlocked qualifying rewards from CONTENT_PACK.unlockRules (20-rule table)
    expect(migrated.data.unlockedStarterIds).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'seal_stele',
      'corrode_rust',
      'echo_well',
      'seal_vermilion',
      'ember_shrine',
    ]);
    expect(migrated.data.unlockedStartingRelicIds).toEqual([
      'relic_night_lantern',
      'relic_vermilion_cord',
    ]);
    expect(migrated.data.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);

    // Unearned rules stay strictly locked
    expect(migrated.data.unlockedStartingRelicIds).not.toContain('relic_bronze_ruler');
    expect(migrated.data.unlockedStarterIds).not.toContain('corrode_abyss');

    // Boot plan heals legacy totalSpeciesCount (24 -> authoritative species count) cleanly
    const bootPlan = resolveBootPlan(parseBootQuery(''), migrated, loadRunSave(storage), {
      defaultSeed: 4001,
      defaultFloors: 5,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(bootPlan.metaLoaded).toBe(true);
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(48);
    expect(bootPlan.initialCodex?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(bootPlan.initialCodex?.pactedSpeciesCount).toBe(12);
    expect(bootPlan.initialCodex?.globalBonusBp).toBe(
      Math.floor((12 * 1000) / CONTENT_PACK.species.length),
    );

    // Select auto-unlocked hub loadout -> save v2 -> reload v2 -> buildHubRunLoadout -> createRun!
    const selected = updateHubSelection(
      migrated.data,
      {
        starterIds: ['seal_stele', 'corrode_rust', 'seal_vermilion'],
        startingRelicId: 'relic_vermilion_cord',
        difficultyId: 'abyssal',
      },
      CONTENT_PACK,
    );
    expect(selected.ok).toBe(true);
    if (!selected.ok) return;

    expect(saveMetaProgress(selected.meta, storage, () => 1796200000000).ok).toBe(true);
    const reloadedV2 = loadMetaSave(storage);
    expect(reloadedV2.status).toBe('ok');
    if (reloadedV2.status !== 'ok') return;
    expect(reloadedV2.data.schemaVersion).toBe(META_SCHEMA_VERSION);
    expect(reloadedV2.data.migratedFromVersion).toBeUndefined();
    expect(reloadedV2.data.selectedStarterIds).toEqual([
      'seal_stele',
      'corrode_rust',
      'seal_vermilion',
    ]);
    expect(reloadedV2.data.selectedStartingRelicId).toBe('relic_vermilion_cord');
    expect(reloadedV2.data.selectedDifficultyId).toBe('abyssal');

    const run = createRun(4001, buildHubRunLoadout(reloadedV2.data, CONTENT_PACK, { maxFloors: 5 }));
    expect(run.party.members.map((m) => m.speciesId)).toEqual([
      'seal_stele',
      'corrode_rust',
      'seal_vermilion',
    ]);
    expect(run.startingRelicIds).toEqual(['relic_vermilion_cord']);
    expect(run.difficultyId).toBe('abyssal');
    expect(run.floorHostility).toBe(10);
    expect(run.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(run.codex.pactedSpeciesCount).toBe(12);

    const battle = walkIntoFirstEncounter(run, CONTENT_PACK);
    expect(saveRunState(battle, storage, () => 1796200100000).ok).toBe(true);
    const loadedBattle = loadRunSave(storage);
    expect(loadedBattle.status).toBe('ok');
    if (loadedBattle.status === 'ok') {
      expect(stateHash(loadedBattle.data.state)).toBe(stateHash(battle));
      assertCleanViewModel(
        projectRunStateToViewModel(loadedBattle.data.state, { content: CONTENT_PACK }),
        loadedBattle.data.state,
        'legacy-v1-24-upgraded-run',
      );
    }

    // Settling the upgraded run persists authoritative totalSpeciesCount into native v2 meta!
    const settledAfterUpgrade = commitSettledRunToStorage(
      reloadedV2.data,
      buildTerminalRunFromLiveState(run, 'gameover', {
        newlyPactedSpeciesIds: ['corrode_salt'],
        battlesWon: 2,
        deathCause: 'corrode_moss',
      }),
      CONTENT_PACK,
      storage,
      () => 1796200150000,
    );
    expect(settledAfterUpgrade.metaWrite).toEqual({ ok: true });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    const postSettleReload = loadMetaSave(storage);
    expect(postSettleReload.status).toBe('ok');
    if (postSettleReload.status === 'ok') {
      expect(postSettleReload.data.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
      expect(postSettleReload.data.codex.pactedSpeciesCount).toBe(13);
      expect(postSettleReload.data.runsAttempted).toBe(5);
      expect(postSettleReload.data.runsCompleted).toBe(1);
    }
  });

  it('losslessly upgrades a legacy 48-species v1 save with asymmetric clan distribution (6 corrode / 3 seal / 2 echo / 1 ember)', () => {
    const storage = new MemoryStorage();
    const asymmetric12 = [
      ...getSpeciesByClan('corrode').slice(0, 6),
      ...getSpeciesByClan('seal').slice(0, 3),
      ...getSpeciesByClan('echo').slice(0, 2),
      ...getSpeciesByClan('ember').slice(0, 1),
    ];
    const legacyCodex48 = buildCodexFromPacted(
      asymmetric12,
      {
        corrode_abyss: ['affix_wither_dew'],
        seal_vermilion: ['affix_sharp_fang'],
      },
      48,
    );
    expect(legacyCodex48.totalSpeciesCount).toBe(48);
    expect(legacyCodex48.pactedSpeciesCount).toBe(12);
    expect(legacyCodex48.globalBonusBp).toBe(250);

    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1795100000000,
        codex: legacyCodex48,
        unlockedRelicIds: ['relic_bronze_ruler', 'relic_corrode_censer'],
        bestFloor: 4,
        runsCompleted: 1,
        runsAttempted: 4,
      }),
    );

    const migrated = loadMetaSave(storage);
    expect(migrated.status).toBe('ok');
    if (migrated.status !== 'ok') return;

    expect(migrated.data.schemaVersion).toBe(META_SCHEMA_VERSION);
    expect(migrated.data.migratedFromVersion).toBe(1);
    expect(migrated.data.codex).toEqual(legacyCodex48);
    expect(migrated.data.unlockedRelicIds).toEqual(['relic_bronze_ruler', 'relic_corrode_censer']);
    expect(migrated.data.bestFloor).toBe(4);
    expect(migrated.data.runsCompleted).toBe(1);
    expect(migrated.data.runsAttempted).toBe(4);

    // Corrode 6 unlocks corrode_rust + corrode_abyss; seal 3 unlocks seal_vermilion;
    // echo 2 & ember 1 keep echo_well / ember_shrine / other rares locked!
    expect(migrated.data.unlockedStarterIds).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'seal_stele',
      'corrode_rust',
      'seal_vermilion',
      'corrode_abyss',
    ]);
    expect(migrated.data.unlockedStarterIds).not.toContain('echo_well');
    expect(migrated.data.unlockedStarterIds).not.toContain('ember_shrine');
    expect(migrated.data.unlockedStarterIds).not.toContain('seal_script');
    // Relic discovery in v1 unlockedRelicIds does NOT bypass codex-count starting relic rules (12 < 16)!
    expect(migrated.data.unlockedStartingRelicIds).toEqual([
      'relic_night_lantern',
      'relic_vermilion_cord',
    ]);
    expect(migrated.data.unlockedStartingRelicIds).not.toContain('relic_bronze_ruler');
    expect(migrated.data.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);

    // Selecting locked echo_well or relic_bronze_ruler is rejected
    expect(
      updateHubSelection(migrated.data, { starterIds: ['echo_well'] }, CONTENT_PACK),
    ).toEqual({ ok: false, reason: 'locked_or_unknown_starter' });
    expect(
      updateHubSelection(migrated.data, { startingRelicId: 'relic_bronze_ruler' }, CONTENT_PACK),
    ).toEqual({ ok: false, reason: 'locked_or_unknown_relic' });

    // Selecting earned corrode_abyss + seal_vermilion + seal_stele + relic_vermilion_cord + ashen succeeds end-to-end!
    const selected = updateHubSelection(
      migrated.data,
      {
        starterIds: ['corrode_abyss', 'seal_vermilion', 'seal_stele'],
        startingRelicId: 'relic_vermilion_cord',
        difficultyId: 'ashen',
      },
      CONTENT_PACK,
    );
    expect(selected.ok).toBe(true);
    if (!selected.ok) return;

    expect(saveMetaProgress(selected.meta, storage, () => 1796200200000).ok).toBe(true);
    const reloaded = loadMetaSave(storage);
    expect(reloaded.status).toBe('ok');
    if (reloaded.status !== 'ok') return;

    const run = createRun(4002, buildHubRunLoadout(reloaded.data, CONTENT_PACK, { maxFloors: 5 }));
    expect(run.party.members.map((m) => m.speciesId)).toEqual([
      'corrode_abyss',
      'seal_vermilion',
      'seal_stele',
    ]);
    expect(run.startingRelicIds).toEqual(['relic_vermilion_cord']);
    expect(run.difficultyId).toBe('ashen');
    expect(run.floorHostility).toBe(5);

    const battle = walkIntoFirstEncounter(run, CONTENT_PACK);
    const afterSkill = step(battle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(saveRunState(afterSkill, storage, () => 1796200300000).ok).toBe(true);
    const loadedRun = loadRunSave(storage);
    expect(loadedRun.status).toBe('ok');
    if (loadedRun.status === 'ok') {
      expect(stateHash(loadedRun.data.state)).toBe(stateHash(afterSkill));
      assertCleanViewModel(
        projectRunStateToViewModel(loadedRun.data.state, { content: CONTENT_PACK }),
        loadedRun.data.state,
        'legacy-v1-48-upgraded-run',
      );
    }
  });
});

// =============================================================================
// PILLAR 4: Cross-Layer Anti-Tamper & Valid Meta Recovery via resolveBootPlan
// =============================================================================
describe('M3 E2E Pillar 4 — Cross-Layer Anti-Tamper & Valid Meta Recovery via resolveBootPlan', () => {
  it('catches metaHash tampering, forged abyssal on 0-clear meta, and forged unowned starting relics across storage and loadout layers', () => {
    const storage = new MemoryStorage();
    const defaultQuery = parseBootQuery('');

    // Legitimate 0-clear meta just below relic_start_night_lantern threshold (0 starting relics; only standard difficulty)
    const lanternRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'relic_start_night_lantern');
    if (!lanternRule || lanternRule.condition.kind !== 'codex_bound_count') {
      throw new Error('Expected codex_bound_count rule: relic_start_night_lantern');
    }
    const lanternTarget = lanternRule.condition.count;
    const preLanternBoundCount = Math.max(3, lanternTarget - 1);
    const preLanternCandidateSpecies = [
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'seal_stele',
      'corrode_salt',
      'seal_ink',
      'echo_bamboo',
      'ember_pine',
    ];
    const zeroClearMeta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: buildCodexFromPacted(preLanternCandidateSpecies.slice(0, preLanternBoundCount)),
      bestFloor: 3,
      runsCompleted: 0,
      runsAttempted: 2,
    };
    expect(saveMetaProgress(zeroClearMeta, storage, () => 1796300000000).ok).toBe(true);
    const cleanRaw = storage.getItem(META_STORAGE_KEY)!;
    const saved = JSON.parse(cleanRaw) as MetaSavePayload;

    const writeSignedMeta = (overrides: Partial<MetaSavePayload>): void => {
      const next: MetaSavePayload = { ...saved, ...overrides };
      storage.setItem(
        META_STORAGE_KEY,
        JSON.stringify({ ...next, metaHash: computeMetaHash(next) }),
      );
    };

    // 1. Direct metaHash tampering -> meta_hash_mismatch, resolveBootPlan protects raw slot (persistMeta: false)
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({ ...saved, metaHash: 'deadbeefcafebabe' }),
    );
    const badHashRes = loadMetaSave(storage);
    expect(badHashRes).toEqual({ status: 'corrupted', reason: 'meta_hash_mismatch' });
    const badHashPlan = resolveBootPlan(defaultQuery, badHashRes, loadRunSave(storage), {
      defaultSeed: 5001,
      defaultFloors: 5,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(badHashPlan.metaLoaded).toBe(false);
    expect(badHashPlan.persistMeta).toBe(false);

    // 2. Mutating runsCompleted without updating metaHash -> meta_hash_mismatch
    storage.setItem(META_STORAGE_KEY, JSON.stringify({ ...saved, runsCompleted: 1 }));
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'meta_hash_mismatch' });

    // 3. Forging 'abyssal' on 0-clear meta EVEN WITH recomputed valid metaHash -> tampered_meta_unlocks
    writeSignedMeta({ selectedDifficultyId: 'abyssal' });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    writeSignedMeta({ unlockedDifficultyIds: ['standard', 'abyssal'] });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 4. Forging unowned starting relic on pre-lantern meta EVEN WITH recomputed valid metaHash -> tampered_meta_unlocks
    writeSignedMeta({ selectedStartingRelicId: 'relic_obsidian_jade' });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    writeSignedMeta({ unlockedStartingRelicIds: ['relic_night_lantern'] });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 5. In-memory defense-in-depth: buildHubRunLoadout never leaks locked difficulty, relic, or starter
    const tamperedInMemory: MetaProgress = {
      ...zeroClearMeta,
      selectedStarterIds: ['corrode_abyss', 'seal_script', 'ember_kiln'],
      selectedStartingRelicId: 'relic_obsidian_jade',
      selectedDifficultyId: 'abyssal',
    };
    const sanitizedLoadout = buildHubRunLoadout(tamperedInMemory, CONTENT_PACK, { maxFloors: 5 });
    expect(sanitizedLoadout.starterParty.map((s) => s.speciesId)).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
    ]);
    expect(sanitizedLoadout.startingRelicIds).toBeUndefined();
    expect(sanitizedLoadout.difficultyId).toBeUndefined();
  });

  it('catches run-slot tampering (unowned/forged startingRelicIds, forged difficultyId, Floor-5 Boss skip via stairsUnlocked: true) while preserving valid meta recovery via resolveBootPlan', () => {
    const storage = new MemoryStorage();
    const defaultQuery = parseBootQuery('');
    const bootDefaults = {
      defaultSeed: 5002,
      defaultFloors: 5,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    };

    // Valid active campaign meta (6 bound species -> seal_stele & relic_night_lantern unlocked)
    const campaignMetaBase: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: buildCodexFromPacted([
        'echo_eave',
        'corrode_moss',
        'ember_candle',
        'seal_stele',
        'corrode_salt',
        'seal_ink',
      ]),
      unlockedRelicIds: ['relic_night_lantern'],
      bestFloor: 4,
      runsCompleted: 0,
      runsAttempted: 3,
    };
    const sel = updateHubSelection(
      campaignMetaBase,
      {
        starterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
        startingRelicId: 'relic_night_lantern',
        difficultyId: 'standard',
      },
      CONTENT_PACK,
    );
    expect(sel.ok).toBe(true);
    if (!sel.ok) return;
    expect(saveMetaProgress(sel.meta, storage, () => 1796310000000).ok).toBe(true);
    const validMetaRaw = storage.getItem(META_STORAGE_KEY)!;

    // Build a legitimate Floor 5 boss-floor state during the campaign
    const startState = createRun(5002, buildHubRunLoadout(sel.meta, CONTENT_PACK, { maxFloors: 5 }));
    const floor5State = descendToFloor(startState, 5, CONTENT_PACK);
    expect(floor5State.floor).toBe(5);
    expect(floor5State.dungeon.isBossFloor).toBe(true);
    expect(floor5State.dungeon.stairsUnlocked).toBe(false);
    expect(floor5State.dungeon.encounters.some((e) => e.tier === 'boss' && !e.resolved)).toBe(true);

    const writeHashValidRun = (mutatedState: RunState): void => {
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1796310100000,
          stateHash: stateHash(mutatedState),
          state: mutatedState,
        }),
      );
    };

    const assertDegradedRunPreservesMeta = (
      expectedReason: string,
      label: string,
    ): void => {
      const runRes = loadRunSave(storage);
      expect(runRes, `${label}: loadRunSave`).toEqual({
        status: 'corrupted',
        reason: expectedReason,
      });
      // Corrupted run slot is auto-cleaned, while valid meta slot stays completely untouched!
      expect(storage.getItem(RUN_STORAGE_KEY), `${label}: run slot cleared`).toBeNull();
      expect(storage.getItem(META_STORAGE_KEY), `${label}: meta slot untouched`).toBe(validMetaRaw);

      const metaRes = loadMetaSave(storage);
      expect(metaRes.status, `${label}: meta reloads ok`).toBe('ok');
      const plan = resolveBootPlan(defaultQuery, metaRes, runRes, bootDefaults);
      expect(plan.mode, `${label}: boot mode fresh`).toBe('fresh');
      expect(plan.resumedState, `${label}: no resumed state`).toBeNull();
      expect(plan.notice, `${label}: run_degraded notice`).toBe('run_degraded');
      expect(plan.metaLoaded, `${label}: metaLoaded true`).toBe(true);
      expect(plan.persistRun, `${label}: persistRun true`).toBe(true);
      expect(plan.persistMeta, `${label}: persistMeta true`).toBe(true);
      expect(plan.initialCodex?.pactedSpeciesCount, `${label}: codex preserved`).toBe(6);
      expect(plan.initialUnlockedRelicIds, `${label}: unlocked relics preserved`).toEqual([
        'relic_night_lantern',
      ]);

      // Verify immediate clean relaunch from recovered meta!
      if (metaRes.status === 'ok') {
        const recoveredRun = createRun(
          5009,
          buildHubRunLoadout(metaRes.data, CONTENT_PACK, { maxFloors: 5 }),
        );
        expect(recoveredRun.party.members.map((m) => m.speciesId)).toEqual([
          'seal_stele',
          'corrode_moss',
          'ember_candle',
        ]);
        expect(recoveredRun.startingRelicIds).toEqual(['relic_night_lantern']);
      }
    };

    // Attack 1: Shape-valid raw tamper of nightcodex.run.v1 injecting relic_obsidian_jade into BOTH relics & startingRelicIds without updating stateHash -> state_hash_mismatch
    expect(saveRunState(floor5State, storage, () => 1796310050000).ok).toBe(true);
    const savedRunPayload = JSON.parse(storage.getItem(RUN_STORAGE_KEY)!) as {
      schemaVersion: number;
      savedAt: number;
      stateHash: string;
      state: RunState;
    };
    storage.setItem(
      RUN_STORAGE_KEY,
      JSON.stringify({
        ...savedRunPayload,
        state: {
          ...savedRunPayload.state,
          relics: [
            ...savedRunPayload.state.relics,
            {
              id: 'relic_obsidian_jade',
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
          startingRelicIds: ['relic_night_lantern', 'relic_obsidian_jade'],
        },
      }),
    );
    assertDegradedRunPreservesMeta('state_hash_mismatch', 'raw-shape-valid-startingRelicIds-hash-tamper');

    // Attack 2: Hash-valid forgery injecting known-but-unowned relic_obsidian_jade into startingRelicIds WITHOUT owning it in state.relics (locks in seenRelicIds.has(id) guard!)
    writeHashValidRun({
      ...floor5State,
      startingRelicIds: ['relic_night_lantern', 'relic_obsidian_jade'],
    });
    assertDegradedRunPreservesMeta('invalid_run_fields', 'hash-valid-known-unowned-startingRelicIds');

    // Attack 3: Hash-valid forgery exceeding MAX_STARTING_RELICS (5 > 4) even when all 5 exist in state.relics
    writeHashValidRun({
      ...floor5State,
      relics: ALL_5_STARTING_RELICS.map((id) => ({
        id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
      startingRelicIds: [...ALL_5_STARTING_RELICS],
    });
    assertDegradedRunPreservesMeta('invalid_run_fields', 'hash-valid-over-cap-startingRelicIds');

    // Attack 4: Forging unknown/cheat startingRelicIds WITH recomputed valid stateHash
    writeHashValidRun({
      ...floor5State,
      startingRelicIds: ['relic_forged_unowned_cheat'],
    });
    assertDegradedRunPreservesMeta('invalid_run_fields', 'hash-valid-unknown-startingRelicIds');

    // Attack 5: Forging invalid difficultyId WITH recomputed valid stateHash
    writeHashValidRun({
      ...floor5State,
      difficultyId: 'standard',
    });
    assertDegradedRunPreservesMeta('invalid_run_fields', 'hash-valid-explicit-standard-difficultyId');

    // Attack 6: Floor-5 Boss skip exploit — forcing stairsUnlocked: true while boss is unresolved WITH recomputed valid stateHash!
    writeHashValidRun({
      ...floor5State,
      dungeon: {
        ...floor5State.dungeon,
        stairsUnlocked: true,
      },
    });
    assertDegradedRunPreservesMeta('invalid_run_fields', 'floor5-boss-skip-stairsUnlocked');
  });
});
