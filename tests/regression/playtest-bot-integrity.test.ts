import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { BATTLE_ENTRANCE_MS, BattleEntranceDirector } from '../../src/render/battleEntrance';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
} from '../../src/save/browserModes';
import {
  META_SCHEMA_VERSION,
  computeMetaHash,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  loadRunSave,
  saveRunState,
  type MetaProgress,
  type MetaSavePayload,
  type MetaUnlockNotice,
  type StorageLike,
} from '../../src/save/storage';
import {
  createRun,
  type BattleState,
  type BossBattleState,
  type BossChargeState,
  type CreatureInstance,
  type DungeonFloor,
  type PactConditionDef,
  type RelicDef,
  type RunState,
  type TileKind,
} from '../../src/sim/index';
import {
  buildExpectedPreRunBaseline,
  chooseBaseCampSquadEditPlan,
  deriveExpectedEmbarkSeed,
  resolveCampaignMeasuredHz,
  validateBaseCampHarvestPersistence,
  validatePostReloadRunSave,
  validateRunPreRunBaseline,
  validateSettlementUnlockContracts,
} from '../../tools/playtest/campaign';
import {
  CANONICAL_MIN_60HZ,
  CdpBrowserClient,
  CdpPage,
  LOW_HZ_NON_COMPARABLE_TAG,
  attachMeasuredHzToEnvironment,
  formatGitShaWithDirty,
  isLowHzMedianMs,
  type PlaytestEnvironmentInfo,
} from '../../tools/playtest/cdp';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import {
  evaluateMotionPresetVerification,
  resolveBattleEntranceTimings,
  serializeDomCheckpoint,
  shouldCaptureBossChargeShot,
  shouldCaptureLanternLitShot,
  shouldCaptureTideSurgeShot,
  shouldSampleMidRunLayoutCheckpoint,
  toReloadSegmentMetrics,
  validateBattleEntries,
  validateCrossRunHzComparability,
  canTriggerMidRunReload,
  validateCrossRunPerfComparability,
  validateRunPerfBudget,
  type PlaythroughSummary,
  type ReloadSegmentMetrics,
} from '../../tools/playtest/playthrough';
import {
  PASSIVE_PROBE_SCRIPT,
  aggregateProbeTelemetry,
  type BattleEntryMetric,
  type BattleEntryStatus,
  type DomSnapshot,
  type FramePacingSummary,
  type ProbeTelemetrySegment,
  type SettlementSnapshot,
} from '../../tools/playtest/probe';
import {
  collectCampaignHzSamples,
  collectSuiteHzSamples,
  formatBattleEntryLine,
  formatEnvironmentLine,
  formatFramePacingLine,
  formatPlaythroughIntegrityLine,
  formatReloadSegmentsLine,
  formatWalkBurstHeaderLine,
  parseCliArgs,
  resolveModeSummary,
  resolveWalkHoldSafetyTimeoutMs,
  validateCampaignCrossMotionBattleEntries,
  validateWalkBurstPerf,
} from '../../tools/playtest/run';
import {
  BattleUiMirror,
  bfsPath,
  chooseBestShrineOptionIndex,
  createShadowRun,
  createShadowRunFromMeta,
  decideBattleAction,
  decideExploreAction,
  findFloor1WalkCorridor,
  resolveBackRowDamageMultiplier,
  resolveRecommendedPactReplaceSlot,
  serializeBrowserRunModeQuery,
  shouldAcceptBloodPactAltar,
  shouldAcceptEliteTrial,
  stepShadow,
  verifyDomMatchesShadow,
} from '../../tools/playtest/strategy';

const SPECIES_BY_ID = new Map(CONTENT_PACK.species.map((s) => [s.id, s]));

function makeEnemy(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = SPECIES_BY_ID.get(speciesId);
  if (sp === undefined) {
    throw new Error(`Unknown test species: ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 1,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeBattleRunState(options: {
  readonly enemies: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly turn?: number;
  readonly chanceBp?: number;
  readonly conditionMet?: boolean;
  readonly bondCondition?: PactConditionDef | null;
  readonly pactAttempts?: number;
  readonly maxPactAttempts?: number;
  readonly isBoss?: boolean;
  readonly pactedSpeciesIds?: readonly string[];
  readonly relicIds?: readonly string[];
  readonly skillCooldowns?: Readonly<Record<string, number>>;
  readonly floorHostility?: number;
}): RunState {
  const base = createShadowRun(42, 5);
  const firstEnemy = options.enemies[0]!;
  const chanceBp = options.chanceBp ?? 3600;
  const bondCondition = options.bondCondition ?? null;
  const conditionMet = options.conditionMet ?? true;

  const battle: BattleState = {
    turn: options.turn ?? 1,
    encounterId: 'enc_test_1',
    enemies: options.enemies,
    enemyIntents: [],
    pactTargetUid: firstEnemy.uid,
    pactFactors: {
      weakness: firstEnemy.weakness,
      sameClanCount: 0,
      hostility: firstEnemy.hostility,
      chanceBp,
      breakdown: {
        baseBp: chanceBp,
        weaknessBp: 0,
        sameClanBp: 0,
        hostilityPenaltyBp: 0,
      },
      bondCondition,
      conditionMet,
    },
    pactAttempts: options.pactAttempts ?? 0,
    maxPactAttempts: options.maxPactAttempts ?? 3,
    isBoss: options.isBoss ?? false,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    enemyEnrageStacks: 0,
    awaitingAction: 'player',
    skillCooldowns: options.skillCooldowns ?? {},
  };

  const codexEntries = { ...base.codex.entries };
  let pactedCount = base.codex.pactedSpeciesCount;
  for (const spId of options.pactedSpeciesIds ?? []) {
    const prev = codexEntries[spId];
    const wasPacted = (prev?.pactedCount ?? 0) > 0;
    codexEntries[spId] = {
      speciesId: spId,
      seenCount: Math.max(1, prev?.seenCount ?? 1),
      pactedCount: Math.max(1, prev?.pactedCount ?? 1),
      discoveredAffixes: prev?.discoveredAffixes ?? [],
    };
    if (!wasPacted) {
      pactedCount += 1;
    }
  }

  const relics = (options.relicIds ?? []).map((id) => ({
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));

  return {
    ...base,
    phase: 'battle',
    floorHostility: options.floorHostility ?? 0,
    party: {
      ...base.party,
      activeIndex: options.activeIndex ?? 0,
      members: base.party.members.map((m) => ({ ...m, affixes: [] })),
    },
    relics,
    codex: {
      ...base.codex,
      entries: codexEntries,
      pactedSpeciesCount: pactedCount,
    },
    battle,
  };
}

function makeMatchingBattleDom(
  state: RunState,
  overrides?: Partial<DomSnapshot>,
): DomSnapshot {
  const battle = state.battle!;
  const target = battle.enemies[0]!;
  const targetName = SPECIES_BY_ID.get(target.speciesId)?.name ?? target.speciesId;
  const cond = battle.pactFactors.bondCondition;
  const conditionPillState: 'hidden' | 'met' | 'unmet' =
    cond === null || cond.kind === 'none'
      ? 'hidden'
      : battle.pactFactors.conditionMet
        ? 'met'
        : 'unmet';

  return {
    ready: true,
    floorBadgeText: `第 ${state.floor}/${state.maxFloors} 层`,
    floor: state.floor,
    maxFloors: state.maxFloors,
    stepCount: state.stats.stepsTaken,
    relicCount: state.relics.length,
    relicIds: state.relics.map((r) => r.id),
    codexPactedCount: state.codex.pactedSpeciesCount,
    minimapHidden: true,
    playerX: null,
    playerY: null,
    motionBtnText: '动画：完整',
    motionBtnTitle: '当前：完整动画（含进场演出、震屏、受击暖闪与五行粒子特效）。点击切换为精简模式。',
    motionAttr: 'full',
    osReducedMedia: false,
    bindingBarVisible: true,
    bindingTargetName: targetName,
    bindingChancePct: Math.round(battle.pactFactors.chanceBp / 100),
    conditionPillState,
    battleChasePillVisible: false,
    baseCampOpen: false,
    shrineOpen: false,
    sanctuaryOpen: false,
    vaultOpen: false,
    vaultOptionCount: 0,
    pactReplaceOpen: false,
    settlementOpen: false,
    settlementOutcome: null,
    partySlots: state.party.members.map((m, index) => ({
      index,
      empty: false,
      active: index === state.party.activeIndex,
      name: SPECIES_BY_ID.get(m.speciesId)?.name ?? m.speciesId,
      hpText: `${m.hp}/${m.maxHp}`,
      hp: m.hp,
      maxHp: m.maxHp,
    })),
    ...overrides,
  };
}

function makeFloor5DetourState(): RunState {
  const base = createShadowRun(42, 5);
  // 11x7 grid:
  // Row 1: corridor from (1,1) -> (9,1) with an unresolved common encounter at (5,1) (direct = 8 steps).
  // Rows 2..5: open U-shaped detour via (1,5) -> (9,5) -> (9,1) (detour = 16 steps, +8 tiles > old +3 limit, <= 16 limit).
  const width = 11;
  const height = 7;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const setFloor = (x: number, y: number): void => {
    tiles[y * width + x] = 'floor';
  };
  for (let x = 1; x <= 9; x += 1) {
    setFloor(x, 1);
    setFloor(x, 5);
  }
  for (let y = 1; y <= 5; y += 1) {
    setFloor(1, y);
    setFloor(9, y);
  }
  tiles[1 * width + 9] = 'stairs_down';

  const floor: DungeonFloor = {
    floorIndex: 5,
    isBossFloor: true,
    visionRadius: 7,
    width,
    height,
    tiles,
    explored: new Array<boolean>(width * height).fill(true),
    visible: new Array<boolean>(width * height).fill(true),
    rooms: [
      {
        id: 0,
        x: 1,
        y: 1,
        width: 9,
        height: 5,
        kind: 'spawn',
        center: { x: 5, y: 3 },
      },
    ],
    playerPos: { x: 1, y: 1 },
    stairsPos: { x: 9, y: 1 },
    stairsUnlocked: true,
    encounters: [
      {
        id: 'enc_f5_blocker',
        speciesId: 'seal_stele',
        pos: { x: 5, y: 1 },
        aiState: 'idle',
        aggroRadius: 3,
        tier: 'common',
        resolved: false,
      },
    ],
    shrines: [],
    sanctuaries: [],
  };

  return {
    ...base,
    floor: 5,
    maxFloors: 5,
    phase: 'explore',
    dungeon: floor,
  };
}

describe('Playtest Bot Integrity — QA Audit R2 Regression Guards', () => {
  describe('[P0] 1.1 DOM verification blind spots (verifyDomMatchesShadow)', () => {
    it('passes when bindingTargetName, conditionPillState, and relicIds all match shadow', () => {
      const enemy = makeEnemy('corrode_fume', 'foe_1', 'front');
      const state = makeBattleRunState({
        enemies: [enemy],
        bondCondition: { kind: 'min_weakness', value: 2 },
        conditionMet: false,
        chanceBp: 4200,
        relicIds: ['relic_echo_bell'],
      });
      const dom = makeMatchingBattleDom(state);
      expect(verifyDomMatchesShadow(dom, state, { checkBindingChance: true })).toEqual([]);
    });

    it('catches wrong bindingTargetName during battle', () => {
      const enemy = makeEnemy('corrode_fume', 'foe_1', 'front');
      const state = makeBattleRunState({
        enemies: [enemy],
        bondCondition: { kind: 'min_weakness', value: 2 },
        conditionMet: false,
        chanceBp: 4200,
      });
      const dom = makeMatchingBattleDom(state, { bindingTargetName: '碑印兽' });
      const errors = verifyDomMatchesShadow(dom, state, { checkBindingChance: true });
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.toLowerCase().includes('target'))).toBe(true);
    });

    it('catches wrong conditionPillState (met vs unmet vs hidden) during battle', () => {
      const rareEnemy = makeEnemy('corrode_fume', 'foe_1', 'front');
      const unmetState = makeBattleRunState({
        enemies: [rareEnemy],
        bondCondition: { kind: 'min_weakness', value: 2 },
        conditionMet: false,
      });
      const wrongMetDom = makeMatchingBattleDom(unmetState, { conditionPillState: 'met' });
      expect(verifyDomMatchesShadow(wrongMetDom, unmetState).length).toBeGreaterThan(0);

      const metState = makeBattleRunState({
        enemies: [rareEnemy],
        bondCondition: { kind: 'min_weakness', value: 2 },
        conditionMet: true,
      });
      const wrongUnmetDom = makeMatchingBattleDom(metState, { conditionPillState: 'unmet' });
      expect(verifyDomMatchesShadow(wrongUnmetDom, metState).length).toBeGreaterThan(0);

      const commonEnemy = makeEnemy('seal_stele', 'foe_2', 'front');
      const commonState = makeBattleRunState({
        enemies: [commonEnemy],
        bondCondition: null,
        conditionMet: true,
      });
      const wrongVisibleDom = makeMatchingBattleDom(commonState, { conditionPillState: 'met' });
      expect(verifyDomMatchesShadow(wrongVisibleDom, commonState).length).toBeGreaterThan(0);
    });

    it('catches wrong relicIds set even when relicCount matches', () => {
      const enemy = makeEnemy('seal_stele', 'foe_1', 'front');
      const state = makeBattleRunState({
        enemies: [enemy],
        relicIds: ['relic_echo_bell'],
      });
      const dom = makeMatchingBattleDom(state, {
        relicCount: 1,
        relicIds: ['relic_ember_wick'],
      });
      const errors = verifyDomMatchesShadow(dom, state);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.toLowerCase().includes('relic'))).toBe(true);
    });
  });

  describe('[P0] 3.1 os-reduced reducedStimulus verification (evaluateMotionPresetVerification)', () => {
    it('fails os-reduced when motionBtnTitle does not mention 减少动画 and passes when it does', () => {
      const missingReduced = evaluateMotionPresetVerification('os-reduced', {
        motionBtnText: '动画：完整',
        motionBtnTitle: '当前：完整动画（含进场演出、震屏、受击暖闪与五行粒子特效）。点击切换为精简模式。',
        motionAttr: 'full',
        osReducedMedia: true,
      });
      expect(missingReduced.passed).toBe(false);

      const withReduced = evaluateMotionPresetVerification('os-reduced', {
        motionBtnText: '动画：完整',
        motionBtnTitle:
          '当前：完整动画（已配合系统「减少动画」降低震屏与受击暖闪；进场过场与五行特效照常播放）。点击可切换为精简模式。',
        motionAttr: 'full',
        osReducedMedia: true,
      });
      expect(withReduced.passed).toBe(true);
    });

    it('fails normal when motionBtnTitle unexpectedly mentions 减少动画', () => {
      const leakedReduced = evaluateMotionPresetVerification('normal', {
        motionBtnText: '动画：完整',
        motionBtnTitle:
          '当前：完整动画（已配合系统「减少动画」降低震屏与受击暖闪；进场过场与五行特效照常播放）。点击可切换为精简模式。',
        motionAttr: 'full',
        osReducedMedia: false,
      });
      expect(leakedReduced.passed).toBe(false);

      const cleanNormal = evaluateMotionPresetVerification('normal', {
        motionBtnText: '动画：完整',
        motionBtnTitle: '当前：完整动画（含进场演出、震屏、受击暖闪与五行粒子特效）。点击切换为精简模式。',
        motionAttr: 'full',
        osReducedMedia: false,
      });
      expect(cleanNormal.passed).toBe(true);
    });
  });

  describe('[P1] 1.2 + 1.3 Pact starvation & [Tab] target switching (decideBattleAction)', () => {
    it('switches in weakness/calm setup ally (corrode_moss) against unbound Common foe when conditionMet=true & chanceBp<4500', () => {
      const foe = makeEnemy('seal_stele', 'foe_common', 'front');
      const state = makeBattleRunState({
        enemies: [foe],
        activeIndex: 0, // echo_eave (lacks zero-cost weakness/calm setup)
        turn: 1,
        chanceBp: 3500,
        conditionMet: true,
      });
      const mirror = new BattleUiMirror();
      const plan = decideBattleAction(state, mirror);
      expect(plan.simInput.type).toBe('switch_active');
      if (plan.simInput.type === 'switch_active') {
        expect(plan.simInput.memberIndex).toBe(1); // corrode_moss
      }
      expect(plan.keys).toEqual(['Digit2']);
    });

    it('casts uni_moss_dew when corrode_moss is active against unbound Common foe with conditionMet=true & chanceBp<4500', () => {
      const foe = makeEnemy('seal_stele', 'foe_common', 'front');
      const state = makeBattleRunState({
        enemies: [foe],
        activeIndex: 1, // corrode_moss (slot 2 -> KeyL = uni_moss_dew)
        turn: 2,
        chanceBp: 3500,
        conditionMet: true,
      });
      const mirror = new BattleUiMirror();
      const plan = decideBattleAction(state, mirror);
      expect(plan.simInput.type).toBe('use_skill');
      expect(plan.keys).toEqual(['KeyL']);
      expect(plan.reason).toContain('uni_moss_dew');
    });

    it('attempts pact when unbound Common foe has conditionMet=true, chanceBp>=3800, healthy active, and no setup pending', () => {
      const foe = makeEnemy('seal_stele', 'foe_common', 'front', { weakness: 2 });
      const base = createShadowRun(42, 5);
      const mossUid = base.party.members[1]!.uid;
      const state = makeBattleRunState({
        enemies: [foe],
        activeIndex: 1,
        turn: 3,
        chanceBp: 4000,
        conditionMet: true,
        skillCooldowns: { [`${mossUid}:uni_moss_dew`]: 2 },
      });
      const mirror = new BattleUiMirror();
      const plan = decideBattleAction(state, mirror);
      expect(plan.simInput.type).toBe('attempt_pact');
      expect(plan.keys).toContain('KeyP');
    });

    it('emits Tab and updates mirror to target unbound back-row foe when front foe is already bound', () => {
      const frontBound = makeEnemy('echo_eave', 'foe_front', 'front');
      const backUnbound = makeEnemy('seal_stele', 'foe_back', 'back');
      const state = makeBattleRunState({
        enemies: [frontBound, backUnbound],
        activeIndex: 1, // corrode_moss active
        turn: 1,
        chanceBp: 3500,
        conditionMet: true,
        pactedSpeciesIds: ['echo_eave'],
      });
      const mirror = new BattleUiMirror();
      expect(mirror.selectedTargetIndex).toBe(0);
      expect(mirror.hasManualTargetSelection).toBe(false);

      const plan = decideBattleAction(state, mirror);
      expect(plan.keys[0]).toBe('Tab');
      expect(mirror.selectedTargetIndex).toBe(1);
      expect(mirror.hasManualTargetSelection).toBe(true);
      expect(['use_skill', 'attempt_pact']).toContain(plan.simInput.type);
      if (plan.simInput.type === 'use_skill' || plan.simInput.type === 'attempt_pact') {
        expect(plan.simInput.targetIndex).toBe(1);
      }
    });
  });

  describe('[P1] 1.4 Shrine downside scoring (#10 synthetic fixtures) & Floor 5 post-boss encounter avoidance', () => {
    function makeSyntheticRelic(id: string, overrides?: Partial<RelicDef>): RelicDef {
      return {
        id,
        name: id,
        description: `Synthetic fixture ${id}`,
        category: 'combat',
        rarity: 'common',
        synergyTags: [],
        upsideSummary: 'upside',
        downsideSummary: 'downside',
        effects: [],
        ...overrides,
      };
    }

    function makeRelicMap(relics: readonly RelicDef[]): ReadonlyMap<string, RelicDef> {
      return new Map(relics.map((r) => [r.id, r]));
    }

    it('#10 penalizes severe downsides across all downside ops and zero-synergy clan/element filters using synthetic RelicDef fixtures', () => {
      const party = createShadowRun(42, 5).party.members; // echo/metal, corrode/wood, ember/fire

      // 1. Severe negative bond rate (-24%) vs mild (-1%)
      const pactMap = makeRelicMap([
        makeSyntheticRelic('syn_pact_severe', {
          effects: [{ hook: 'on_hit', op: { op: 'add_damage_bp', value: 1200 } }],
          downside: { hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -2400 } },
        }),
        makeSyntheticRelic('syn_pact_mild', {
          effects: [{ hook: 'on_hit', op: { op: 'add_damage_bp', value: 1200 } }],
          downside: { hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -100 } },
        }),
      ]);
      expect(chooseBestShrineOptionIndex(['syn_pact_severe', 'syn_pact_mild'], party, pactMap)).toBe(
        1,
      );

      // 2. Severe incoming damage penalty (+10% incoming) vs mild floor heal
      const incomingMap = makeRelicMap([
        makeSyntheticRelic('syn_fragile', {
          effects: [{ hook: 'on_hit', op: { op: 'add_damage_bp', value: 1500 } }],
          downside: { hook: 'on_damaged', op: { op: 'reduce_damage_taken_bp', value: -1000 } },
        }),
        makeSyntheticRelic('syn_steady_heal', {
          effects: [{ hook: 'on_floor_enter', op: { op: 'heal_hp_bp', target: 'party', value: 800 } }],
          downside: { hook: 'on_floor_enter', op: { op: 'drain_hp_bp', target: 'self', value: 400 } },
        }),
      ]);
      expect(
        chooseBestShrineOptionIndex(['syn_fragile', 'syn_steady_heal'], party, incomingMap),
      ).toBe(1);

      // 3. Zero-synergy clanFilter (seal) + -10% max HP vs universal dungeon relic
      const clanMap = makeRelicMap([
        makeSyntheticRelic('syn_seal_only', {
          effects: [
            {
              hook: 'on_battle_start',
              clanFilter: 'seal',
              op: { op: 'add_shield', target: 'self', amount: 14 },
            },
          ],
          downside: { hook: 'on_battle_start', op: { op: 'modify_max_hp_bp', value: -1000 } },
        }),
        makeSyntheticRelic('syn_univ_dungeon', {
          category: 'dungeon',
          effects: [{ hook: 'on_battle_start', op: { op: 'gain_charge', target: 'self', amount: 1 } }],
        }),
      ]);
      expect(
        chooseBestShrineOptionIndex(['syn_seal_only', 'syn_univ_dungeon'], party, clanMap),
      ).toBe(1);

      // 4. Zero-synergy elementFilter (water) vs matching elementFilter (wood)
      const elemMap = makeRelicMap([
        makeSyntheticRelic('syn_water_only', {
          effects: [
            {
              hook: 'on_hit',
              elementFilter: 'water',
              op: { op: 'add_damage_bp', value: 2000 },
            },
          ],
        }),
        makeSyntheticRelic('syn_wood_match', {
          effects: [
            {
              hook: 'on_hit',
              elementFilter: 'wood',
              op: { op: 'add_damage_bp', value: 2000 },
            },
          ],
        }),
      ]);
      expect(chooseBestShrineOptionIndex(['syn_water_only', 'syn_wood_match'], party, elemMap)).toBe(
        1,
      );

      // 5. Severe negative damage penalty (-17% direct damage) vs mild hostility calm relic
      const dmgDownMap = makeRelicMap([
        makeSyntheticRelic('syn_dmg_down', {
          category: 'pact',
          effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 1800 } }],
          downside: { hook: 'on_hit', op: { op: 'add_damage_bp', value: -1700 } },
        }),
        makeSyntheticRelic('syn_calm', {
          category: 'pact',
          effects: [{ hook: 'on_battle_start', op: { op: 'modify_hostility', delta: -12 } }],
        }),
      ]);
      expect(chooseBestShrineOptionIndex(['syn_dmg_down', 'syn_calm'], party, dmgDownMap)).toBe(1);

      // 6. Severe positive hostility (+18 hostility) vs start-charge dungeon relic
      const hostMap = makeRelicMap([
        makeSyntheticRelic('syn_enrage', {
          effects: [{ hook: 'on_hit', op: { op: 'add_damage_bp', value: 1400 } }],
          downside: { hook: 'on_battle_start', op: { op: 'modify_hostility', delta: 18 } },
        }),
        makeSyntheticRelic('syn_charge', {
          category: 'dungeon',
          effects: [{ hook: 'on_battle_start', op: { op: 'gain_charge', target: 'self', amount: 1 } }],
        }),
      ]);
      expect(chooseBestShrineOptionIndex(['syn_enrage', 'syn_charge'], party, hostMap)).toBe(1);
    });

    it('detours around a non-boss encounter on the shortest path to unlocked Floor 5 stairs', () => {
      const state = makeFloor5DetourState();
      const plan = decideExploreAction(state, {
        stepsOnFloor: 10,
        battlesOnFloor: 1,
        avoidEncounters: true,
      });
      // Direct path through encounter goes 'right' from (1,1) toward (5,1); detour goes 'down' via row 5!
      expect(plan.simInput).toEqual({ type: 'move', dir: 'down' });
      expect(plan.keys).toEqual(['ArrowDown']);
    });
  });

  describe('[P1] 3.4 Cross-seed single-step walk consistency (findFloor1WalkCorridor)', () => {
    it('returns singleStepMoves.length === 1 on both seed=42 and seed=101', () => {
      const plan42 = findFloor1WalkCorridor(createShadowRun(42, 5));
      expect(plan42).not.toBeNull();
      expect(plan42!.singleStepMoves).toHaveLength(1);
      expect(plan42!.holdMaxTiles).toBeGreaterThanOrEqual(3);

      const plan101 = findFloor1WalkCorridor(createShadowRun(101, 5));
      expect(plan101).not.toBeNull();
      expect(plan101!.singleStepMoves).toHaveLength(1);
      expect(plan101!.holdMaxTiles).toBeGreaterThanOrEqual(3);
    });
  });

  describe('[P1] #5/#10 Shrine upside ops, skip threshold & live CONTENT_PACK smoke check', () => {
    function makeSynRelic(id: string, overrides?: Partial<RelicDef>): RelicDef {
      return {
        id,
        name: id,
        description: `Synthetic fixture ${id}`,
        category: 'pact',
        rarity: 'common',
        synergyTags: [],
        upsideSummary: 'upside',
        downsideSummary: 'downside',
        effects: [],
        ...overrides,
      };
    }

    it('#10 scores universal weakness upside, net-harmful skip (<45), pact floor (>=45), and negative visionRadiusDelta using synthetic RelicDef fixtures', () => {
      const party = createShadowRun(42, 5).party.members;

      // 1. Universal +2 weakness upside beats modest heal upside
      const upsideMap = new Map<string, RelicDef>([
        [
          'syn_weak2',
          makeSynRelic('syn_weak2', {
            effects: [
              { hook: 'on_battle_start', op: { op: 'apply_weakness', target: 'enemy', stacks: 2 } },
            ],
          }),
        ],
        [
          'syn_small_heal',
          makeSynRelic('syn_small_heal', {
            effects: [
              { hook: 'on_floor_enter', op: { op: 'heal_hp_bp', target: 'party', value: 600 } },
            ],
          }),
        ],
      ]);
      expect(chooseBestShrineOptionIndex(['syn_weak2', 'syn_small_heal'], party, upsideMap)).toBe(0);

      // 2. All 3 zero-synergy net-harmful relics (< 45) -> returns -1 (skip)
      const harmfulMap = new Map<string, RelicDef>([
        [
          'syn_harm_1',
          makeSynRelic('syn_harm_1', {
            effects: [
              {
                hook: 'on_battle_start',
                clanFilter: 'seal',
                op: { op: 'add_shield', target: 'self', amount: 10 },
              },
            ],
            downside: { hook: 'on_battle_start', op: { op: 'modify_max_hp_bp', value: -1200 } },
          }),
        ],
        [
          'syn_harm_2',
          makeSynRelic('syn_harm_2', {
            effects: [
              {
                hook: 'on_hit',
                elementFilter: 'water',
                op: { op: 'add_damage_bp', value: 1500 },
              },
            ],
            downside: { hook: 'on_damaged', op: { op: 'reduce_damage_taken_bp', value: -1000 } },
          }),
        ],
        [
          'syn_harm_3',
          makeSynRelic('syn_harm_3', {
            effects: [
              {
                hook: 'on_hit',
                elementFilter: 'earth',
                op: { op: 'add_damage_bp', value: 1200 },
              },
            ],
            downside: { hook: 'on_battle_start', op: { op: 'modify_hostility', delta: 15 } },
          }),
        ],
      ]);
      expect(
        chooseBestShrineOptionIndex(['syn_harm_1', 'syn_harm_2', 'syn_harm_3'], party, harmfulMap),
      ).toBe(-1);

      // 3. Universal +18% bond rate / -17% direct damage stays >= 45 (not skipped) and beats net-harmful options
      const pactCordMap = new Map<string, RelicDef>([
        [
          'syn_pact_cord',
          makeSynRelic('syn_pact_cord', {
            category: 'pact',
            effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 1800 } }],
            downside: { hook: 'on_hit', op: { op: 'add_damage_bp', value: -1700 } },
          }),
        ],
        ...harmfulMap,
      ]);
      expect(chooseBestShrineOptionIndex(['syn_pact_cord'], party, pactCordMap)).toBe(0);
      expect(
        chooseBestShrineOptionIndex(['syn_pact_cord', 'syn_harm_1', 'syn_harm_2'], party, pactCordMap),
      ).toBe(0);

      // 4. Negative dungeonMod.visionRadiusDelta (-1 -> -12 penalty) lowers score below otherwise equivalent relic
      const visionMap = new Map<string, RelicDef>([
        [
          'syn_vision_minus1',
          makeSynRelic('syn_vision_minus1', {
            effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 1000 } }],
            dungeonMod: { visionRadiusDelta: -1 },
          }),
        ],
        [
          'syn_vision_neutral',
          makeSynRelic('syn_vision_neutral', {
            effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 1000 } }],
          }),
        ],
      ]);
      expect(
        chooseBestShrineOptionIndex(['syn_vision_minus1', 'syn_vision_neutral'], party, visionMap),
      ).toBe(1);
    });

    it('#10 live CONTENT_PACK smoke check: chooses valid index and emits Digit0 (shrine_skip) when all offered live relics score < 45', () => {
      const base = createShadowRun(42, 5);
      const party = base.party.members;

      const synergyOpts = {
        relicSynergyMode: base.relicSynergyMode,
        ownedRelics: base.relics,
      };
      const beneficialIds = CONTENT_PACK.relics
        .filter((r) => chooseBestShrineOptionIndex([r.id], party, undefined, synergyOpts) === 0)
        .map((r) => r.id);
      const netHarmfulIds = CONTENT_PACK.relics
        .filter((r) => chooseBestShrineOptionIndex([r.id], party, undefined, synergyOpts) === -1)
        .map((r) => r.id);

      expect(beneficialIds.length).toBeGreaterThanOrEqual(3);
      const pickIdx = chooseBestShrineOptionIndex(beneficialIds.slice(0, 3), party);
      expect(pickIdx).toBeGreaterThanOrEqual(0);
      expect(pickIdx).toBeLessThan(3);

      // Unconditionally verify decideExploreAction shrine_skip integration (no silent conditional skip!)
      expect(netHarmfulIds.length).toBeGreaterThanOrEqual(1);
      const skipOffer = [
        netHarmfulIds[0]!,
        netHarmfulIds[Math.min(1, netHarmfulIds.length - 1)]!,
        netHarmfulIds[Math.min(2, netHarmfulIds.length - 1)]!,
      ];
      const shrineState: RunState = {
        ...base,
        phase: 'explore',
        pendingShrineOffer: {
          shrineId: 'shrine_smoke_skip',
          relicIds: skipOffer,
        },
      };
      const plan = decideExploreAction(shrineState, { stepsOnFloor: 5, battlesOnFloor: 0 });
      expect(plan.keys).toEqual(['Digit0']);
      expect(plan.simInput).toEqual({ type: 'choose_reward', optionIndex: -1 });
      expect(plan.reason).toBe('shrine_skip');
    });
  });

  describe('[P2] #8 Phantom detonate_status weakness, unachievable advantage_hits [Tab], and bench gating', () => {
    it('does not grant phantom weakness setup credit to corrode_sulfur when target has 0 corrode stacks', () => {
      const foe = makeEnemy('seal_stele', 'foe_zero_corrode', 'front', {
        statuses: [],
        weakness: 0,
        hostility: 22,
      });
      const fume = makeEnemy('corrode_fume', 'ally_fume', 'front', { charge: 2 });
      const baseState = makeBattleRunState({
        enemies: [foe],
        activeIndex: 0,
        turn: 1,
        chanceBp: 4000,
        conditionMet: true,
      });
      const stateForPact: RunState = {
        ...baseState,
        party: {
          ...baseState.party,
          activeIndex: 0,
          members: [fume],
        },
      };

      // Healthy mid-confidence pact (40%) must NOT be suppressed by phantom corrode_sulfur weakness setup!
      const pactPlan = decideBattleAction(stateForPact, new BattleUiMirror());
      expect(pactPlan.simInput.type).toBe('attempt_pact');
      expect(pactPlan.keys).toContain('KeyP');

      // When below pact threshold, must cast corrode_haze (KeyJ) to stack corrode, NOT empty corrode_sulfur (KeyK)!
      const stateForSkill: RunState = {
        ...stateForPact,
        battle: {
          ...stateForPact.battle!,
          pactFactors: {
            ...stateForPact.battle!.pactFactors,
            chanceBp: 3000,
          },
        },
      };
      const skillPlan = decideBattleAction(stateForSkill, new BattleUiMirror());
      expect(skillPlan.simInput.type).toBe('use_skill');
      expect(skillPlan.keys).toEqual(['KeyJ']);
      expect(skillPlan.reason).toContain('corrode_haze');
    });

    it('emits Tab to target unbound back-row foe when front unbound foe has unachievable advantage_hits condition', () => {
      // seal_brand is fire (countered by water) with advantage_hits:1; default starter party has zero water members/skills!
      const frontUnachievable = makeEnemy('seal_brand', 'foe_front_brand', 'front');
      const backCapturable = makeEnemy('seal_stele', 'foe_back_stele', 'back');
      const state = makeBattleRunState({
        enemies: [frontUnachievable, backCapturable],
        activeIndex: 1, // corrode_moss
        turn: 1,
        chanceBp: 2000,
        bondCondition: { kind: 'advantage_hits', value: 1 },
        conditionMet: false,
      });
      const mirror = new BattleUiMirror();
      const plan = decideBattleAction(state, mirror);

      expect(plan.keys[0]).toBe('Tab');
      expect(mirror.selectedTargetIndex).toBe(1);
      expect(mirror.hasManualTargetSelection).toBe(true);
      expect(['use_skill', 'attempt_pact']).toContain(plan.simInput.type);
      if (plan.simInput.type === 'use_skill' || plan.simInput.type === 'attempt_pact') {
        expect(plan.simInput.targetIndex).toBe(1);
      }
    });

    it('does not switch in calm-only bench ally when target hostility is already 0', () => {
      const foe = makeEnemy('seal_stele', 'foe_calm', 'front', {
        weakness: 0,
        hostility: 0,
      });
      const base = makeBattleRunState({
        enemies: [foe],
        activeIndex: 0,
        turn: 1,
        chanceBp: 3500,
        conditionMet: true,
        floorHostility: 0,
      });
      const echoLead = base.party.members[0]!; // echo_eave
      const calmBench = makeEnemy('seal_ink', 'ally_seal_ink', 'back'); // seal_wash has calmDelta=10, weakness=0
      const state: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [echoLead, calmBench],
        },
      };
      const plan = decideBattleAction(state, new BattleUiMirror());
      expect(plan.simInput.type).not.toBe('switch_active');
    });

    it('[P2-6] grants weakness setup credit to corrode_sulfur when target HAS corrode stacks (> 0)', () => {
      const foe = makeEnemy('seal_stele', 'foe_with_corrode', 'front', {
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
        weakness: 0,
        hostility: 22,
      });
      const fume = makeEnemy('corrode_fume', 'ally_fume', 'front', { charge: 2 });
      const baseState = makeBattleRunState({
        enemies: [foe],
        activeIndex: 0,
        turn: 1,
        chanceBp: 4000,
        conditionMet: true,
      });
      const stateForPact: RunState = {
        ...baseState,
        party: {
          ...baseState.party,
          activeIndex: 0,
          members: [fume],
        },
      };

      // With stacks > 0, corrode_sulfur IS real weakness setup, so mid-confidence pact (40%) waits and casts KeyK!
      const pactWindowPlan = decideBattleAction(stateForPact, new BattleUiMirror());
      expect(pactWindowPlan.simInput.type).toBe('use_skill');
      expect(pactWindowPlan.keys).toEqual(['KeyK']);
      expect(pactWindowPlan.reason).toContain('corrode_sulfur');

      // Below pact threshold, casts corrode_sulfur (KeyK) to detonate existing corrode stacks into weakness!
      const stateForSkill: RunState = {
        ...stateForPact,
        battle: {
          ...stateForPact.battle!,
          pactFactors: {
            ...stateForPact.battle!.pactFactors,
            chanceBp: 3000,
          },
        },
      };
      const skillPlan = decideBattleAction(stateForSkill, new BattleUiMirror());
      expect(skillPlan.simInput.type).toBe('use_skill');
      expect(skillPlan.keys).toEqual(['KeyK']);
      expect(skillPlan.reason).toContain('corrode_sulfur');
    });

    it('[P2-6] excludes rowTarget=back bench setup skills when auto-targeting a front foe with a living back foe', () => {
      const frontFoe = makeEnemy('seal_stele', 'foe_front', 'front', {
        weakness: 0,
        hostility: 20,
      });
      const backFoe = makeEnemy('seal_stele', 'foe_back', 'back');
      const base = makeBattleRunState({
        enemies: [frontFoe, backFoe],
        activeIndex: 0,
        turn: 1,
        chanceBp: 3500,
        conditionMet: true,
      });
      const echoLead = base.party.members[0]!; // echo_eave (no zero-cost weakness/calm setup)
      // echo_string has echo_pluck (rowTarget='back', cost='none', weakness:1)
      const backTargetingBench = makeEnemy('echo_string', 'ally_echo_string', 'back');
      const stateTwoEnemies: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [echoLead, backTargetingBench],
        },
      };

      // Living back foe causes echo_pluck to auto-hit backFoe, NOT frontFoe -> must NOT switch in echo_string!
      const planWithBack = decideBattleAction(stateTwoEnemies, new BattleUiMirror());
      expect(planWithBack.simInput.type).not.toBe('switch_active');

      // When no back foe is alive, echo_pluck falls back to frontFoe -> switching in echo_string IS valid!
      const stateSoloFront: RunState = {
        ...stateTwoEnemies,
        battle: {
          ...stateTwoEnemies.battle!,
          enemies: [frontFoe],
        },
      };
      const planSoloFront = decideBattleAction(stateSoloFront, new BattleUiMirror());
      expect(planSoloFront.simInput.type).toBe('switch_active');
      if (planSoloFront.simInput.type === 'switch_active') {
        expect(planSoloFront.simInput.memberIndex).toBe(1);
      }
    });

    it('[P2-6] does not count strip_shield-only, on_break passive, or non-damaging skills in canPartySatisfyAdvantageHits', () => {
      // Case 1: Front unbound wood enemy (echo_sheng) needs metal advantage hit; ally only has
      // ember_quench (strip_shield-only metal) and echo_knell_ring (on_break metal passive) -> must emit Tab!
      const frontWood = makeEnemy('echo_sheng', 'foe_front_wood', 'front');
      const backCapturable = makeEnemy('seal_stele', 'foe_back_stele', 'back');
      const stripAndBreakOnlyAlly = makeEnemy('ember_candle', 'ally_fake_metal', 'front', {
        element: 'fire',
        skillIds: ['ember_kindle', 'ember_quench', 'echo_knell_ring'],
      });
      const baseMetal = makeBattleRunState({
        enemies: [frontWood, backCapturable],
        activeIndex: 0,
        turn: 1,
        chanceBp: 2500,
        bondCondition: { kind: 'advantage_hits', value: 1 },
        conditionMet: false,
      });
      expect(baseMetal.codex.entries.echo_sheng?.pactedCount ?? 0).toBe(0);
      const stateMetal: RunState = {
        ...baseMetal,
        party: {
          ...baseMetal.party,
          activeIndex: 0,
          members: [stripAndBreakOnlyAlly],
        },
      };
      const mirror1 = new BattleUiMirror();
      const plan1 = decideBattleAction(stateMetal, mirror1);
      expect(plan1.keys[0]).toBe('Tab');
      expect(mirror1.selectedTargetIndex).toBe(1);

      // Case 2: Front unbound earth enemy (echo_chime) needs wood advantage hit; ally only has
      // uni_moss_dew (non-damaging wood) and uni_root_crack (on_break wood passive) -> must emit Tab!
      const frontEarth = makeEnemy('echo_chime', 'foe_front_earth', 'front');
      const backCapturable2 = makeEnemy('seal_ink', 'foe_back_ink', 'back');
      const nonDamagingWoodAlly = makeEnemy('ember_candle', 'ally_fake_wood', 'front', {
        element: 'fire',
        skillIds: ['ember_kindle', 'uni_moss_dew', 'uni_root_crack'],
      });
      const baseWood = makeBattleRunState({
        enemies: [frontEarth, backCapturable2],
        activeIndex: 0,
        turn: 1,
        chanceBp: 2500,
        bondCondition: { kind: 'advantage_hits', value: 1 },
        conditionMet: false,
      });
      expect(baseWood.codex.entries.echo_chime?.pactedCount ?? 0).toBe(0);
      const stateWood: RunState = {
        ...baseWood,
        party: {
          ...baseWood.party,
          activeIndex: 0,
          members: [nonDamagingWoodAlly],
        },
      };
      const mirror2 = new BattleUiMirror();
      const plan2 = decideBattleAction(stateWood, mirror2);
      expect(plan2.keys[0]).toBe('Tab');
      expect(mirror2.selectedTargetIndex).toBe(1);

      // Positive contrast: when ally has a real damaging wood skill (corrode_spore), stays on echo_chime (no Tab)!
      const realWoodAlly = makeEnemy('ember_candle', 'ally_real_wood', 'front', {
        element: 'fire',
        skillIds: ['ember_kindle', 'corrode_spore'],
      });
      const stateRealWood: RunState = {
        ...baseWood,
        party: {
          ...baseWood.party,
          activeIndex: 0,
          members: [realWoodAlly],
        },
      };
      const mirror3 = new BattleUiMirror();
      const plan3 = decideBattleAction(stateRealWood, mirror3);
      expect(plan3.keys[0]).not.toBe('Tab');
      expect(mirror3.selectedTargetIndex).toBe(0);
    });
  });

  describe('[P1] #6 Walk corridor buffer margin (findFloor1WalkCorridor)', () => {
    it('avoids corridors with an encounter on tile holdMaxTiles + 1 when a wall-bounded alternative exists', () => {
      const base = createShadowRun(42, 5);
      const width = 12;
      const height = 10;
      const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
      // Encounter-bounded vertical branch (explored FIRST by BFS 'up'):
      // (5,0) [encounter], (5,1)..(5,5) [5 floor tiles], (5,6) [encounter] -> max holdMaxTiles=4 ends on encounter!
      for (let y = 0; y <= 6; y += 1) {
        tiles[y * width + 5] = 'floor';
      }
      // Wall-bounded horizontal branch (explored SECOND by BFS 'right'):
      // (4,5) [wall], (5,5)..(9,5) [5 floor tiles], (10,5) [wall] -> max holdMaxTiles=4 ends on safe wall!
      for (let x = 5; x <= 9; x += 1) {
        tiles[5 * width + x] = 'floor';
      }
      const floor: DungeonFloor = {
        ...base.dungeon,
        width,
        height,
        tiles,
        explored: new Array<boolean>(width * height).fill(true),
        visible: new Array<boolean>(width * height).fill(true),
        playerPos: { x: 5, y: 5 },
        stairsPos: { x: 9, y: 5 },
        stairsUnlocked: false,
        encounters: [
          {
            id: 'enc_overshoot_north',
            speciesId: 'seal_stele',
            pos: { x: 5, y: 0 },
            aiState: 'idle',
            aggroRadius: 0,
            tier: 'common',
            resolved: false,
          },
          {
            id: 'enc_overshoot_south',
            speciesId: 'seal_stele',
            pos: { x: 5, y: 6 },
            aiState: 'idle',
            aggroRadius: 0,
            tier: 'common',
            resolved: false,
          },
        ],
        shrines: [],
        sanctuaries: [],
      };
      const plan = findFloor1WalkCorridor({ ...base, dungeon: floor });
      expect(plan).not.toBeNull();
      // Must pick the wall-bounded horizontal corridor (holdDir 'left' or 'right'), NOT encounter-bounded 'down'/'up'!
      expect(['left', 'right']).toContain(plan!.holdDir);
      expect(plan!.holdMaxTiles).toBeGreaterThanOrEqual(4);
    });

    it('prefers corridors with holdMaxTiles >= 4 over shorter 3-tile corridors', () => {
      const base = createShadowRun(42, 5);
      const width = 10;
      const height = 10;
      const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
      // Short 3-tile corridor right off spawn: (2,1) -> (2,2)..(2,4) (max straight length = 3)
      tiles[1 * width + 1] = 'floor';
      tiles[1 * width + 2] = 'floor';
      for (let y = 2; y <= 4; y += 1) {
        tiles[y * width + 2] = 'floor';
      }
      // Longer 4-tile corridor deeper via (1,2)..(1,6) -> straight run of 5 tiles
      for (let y = 2; y <= 6; y += 1) {
        tiles[y * width + 1] = 'floor';
      }
      const floor: DungeonFloor = {
        ...base.dungeon,
        width,
        height,
        tiles,
        explored: new Array<boolean>(width * height).fill(true),
        visible: new Array<boolean>(width * height).fill(true),
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 1, y: 6 },
        stairsUnlocked: false,
        encounters: [],
        shrines: [],
        sanctuaries: [],
      };
      const plan = findFloor1WalkCorridor({ ...base, dungeon: floor });
      expect(plan).not.toBeNull();
      expect(['up', 'down']).toContain(plan!.holdDir);
      expect(plan!.holdMaxTiles).toBeGreaterThanOrEqual(4);
    });
  });

  describe('[P1] #7 Battle-entry motion timeline & stall validator (validateBattleEntries)', () => {
    function makeBattleEntry(overrides?: Partial<BattleEntryMetric>): BattleEntryMetric {
      return {
        battleIndex: 1,
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedTotalMs: 1020,
        hudVisibleMs: 765,
        entranceDurationMs: 1025,
        frameCount: 60,
        medianMs: 16.67,
        maxFrameMs: 20,
        p95FrameMs: 18,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 3.33,
        framesOver20ms: 0,
        framesOver33ms: 0,
        framesOver50ms: 0,
        longTasksCount: 0,
        longTasksMaxMs: 0,
        ...overrides,
      };
    }

    it('flags budget overruns (> expectedTotalMs + 600), >50ms stalls, and invalid motion=both timelines', () => {
      // (a) Flags entranceDurationMs > expectedTotalMs + 600 and framesOver50ms > 0
      const budgetErrors = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal-run1',
            motion: 'normal',
            battleEntries: [
              makeBattleEntry({ expectedTotalMs: 1020, entranceDurationMs: 1700, framesOver50ms: 0 }),
              makeBattleEntry({ battleIndex: 2, framesOver50ms: 1, maxFrameMs: 68 }),
            ],
          },
        ],
        'normal',
      );
      expect(budgetErrors.length).toBeGreaterThanOrEqual(2);

      // (b) Flags --motion=both when ui-reduced normal-battle mean is NOT strictly shorter than normal
      const invertedMotionErrors = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal-run1',
            motion: 'normal',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 1020, entranceDurationMs: 1025 })],
          },
          {
            runLabel: 'seed42-ui-reduced-run1',
            motion: 'ui-reduced',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 840, entranceDurationMs: 1030 })],
          },
        ],
        'both',
      );
      expect(invertedMotionErrors.length).toBeGreaterThan(0);

      // (c) Flags --motion=both when os-reduced drifts > 150ms from normal
      const osDriftErrors = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal-run1',
            motion: 'normal',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 1020, entranceDurationMs: 1025 })],
          },
          {
            runLabel: 'seed42-os-reduced-run1',
            motion: 'os-reduced',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 1020, entranceDurationMs: 820 })],
          },
          {
            runLabel: 'seed42-ui-reduced-run1',
            motion: 'ui-reduced',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 840, entranceDurationMs: 845 })],
          },
        ],
        'both',
      );
      expect(osDriftErrors.length).toBeGreaterThan(0);

      // (d) Passes when all entries are within budget and motion=both timelines are aligned
      const cleanErrors = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal-run1',
            motion: 'normal',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 1020, entranceDurationMs: 1025 })],
          },
          {
            runLabel: 'seed42-os-reduced-run1',
            motion: 'os-reduced',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 1020, entranceDurationMs: 1035 })],
          },
          {
            runLabel: 'seed42-ui-reduced-run1',
            motion: 'ui-reduced',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 840, entranceDurationMs: 845 })],
          },
        ],
        'both',
      );
      expect(cleanErrors).toEqual([]);
    });

    it('[P1-3] flags lower-bound under-runs, frameCount===0, longTasksCount>0, boss-only fallback, missing motion=both preset, and 24Hz wallScale', () => {
      // 1. Lower bound (< scaledExpectedMs * 0.7), frameCount === 0, longTasksCount > 0
      const strictErrors = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal-run1',
            motion: 'normal',
            battleEntries: [
              makeBattleEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 650 }), // < 714ms
              makeBattleEntry({ battleIndex: 2, frameCount: 0 }),
              makeBattleEntry({ battleIndex: 3, longTasksCount: 1, longTasksMaxMs: 64 }),
            ],
          },
        ],
        'normal',
      );
      expect(strictErrors.some((e) => e.includes('battle #1') && e.includes('lower bound'))).toBe(true);
      expect(strictErrors.some((e) => e.includes('battle #2') && e.includes('0 frames'))).toBe(true);
      expect(strictErrors.some((e) => e.includes('battle #3') && e.includes('LongTask'))).toBe(true);

      // 2. Boss-only fallback under motion=both (non-boss pool empty in normal)
      const bossAlignedErrors = validateBattleEntries(
        [
          {
            runLabel: 'boss-normal',
            motion: 'normal',
            battleEntries: [makeBattleEntry({ isBoss: true, expectedTotalMs: 1560, entranceDurationMs: 1570 })],
          },
          {
            runLabel: 'boss-os',
            motion: 'os-reduced',
            battleEntries: [makeBattleEntry({ isBoss: true, expectedTotalMs: 1560, entranceDurationMs: 1585 })],
          },
          {
            runLabel: 'boss-ui',
            motion: 'ui-reduced',
            battleEntries: [makeBattleEntry({ isBoss: true, expectedTotalMs: 840, entranceDurationMs: 850 })],
          },
        ],
        'both',
      );
      expect(bossAlignedErrors).toEqual([]);

      const bossInvertedErrors = validateBattleEntries(
        [
          {
            runLabel: 'boss-normal',
            motion: 'normal',
            battleEntries: [makeBattleEntry({ isBoss: true, expectedTotalMs: 1560, entranceDurationMs: 1570 })],
          },
          {
            runLabel: 'boss-ui',
            motion: 'ui-reduced',
            battleEntries: [makeBattleEntry({ isBoss: true, expectedTotalMs: 840, entranceDurationMs: 1600 })],
          },
        ],
        'both',
      );
      expect(bossInvertedErrors.some((e) => e.startsWith('motion=both:'))).toBe(true);

      // 3. Missing comparable entries in another preset present in runs under motion=both
      const missingPresetErrors = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal-run1',
            motion: 'normal',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 1020, entranceDurationMs: 1025 })],
          },
          {
            runLabel: 'seed42-ui-reduced-run1',
            motion: 'ui-reduced',
            battleEntries: [],
          },
          {
            runLabel: 'seed42-os-reduced-run1',
            motion: 'os-reduced',
            battleEntries: [],
          },
        ],
        'both',
      );
      expect(missingPresetErrors.filter((e) => e.startsWith('motion=both:'))).toHaveLength(2);

      // 3b. Missing normal entries when another preset recorded entries under motion=both
      const missingNormalErrors = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal-run1',
            motion: 'normal',
            battleEntries: [],
          },
          {
            runLabel: 'seed42-ui-reduced-run1',
            motion: 'ui-reduced',
            battleEntries: [makeBattleEntry({ expectedTotalMs: 840, entranceDurationMs: 845 })],
          },
        ],
        'both',
      );
      expect(
        missingNormalErrors.some(
          (e) => e.startsWith('motion=both:') && e.includes('normal had 0 battle entries'),
        ),
      ).toBe(true);

      // 4. 24Hz (--gpu) asymmetric wall scaling:
      //    - Battle #1 during Phaser's 120-frame startup cooldown (~2580ms) PASSES upper bound (1020*2.5375+600=3188ms)
      //    - Battle #2 after cooldown converges to real-time 1x (~1080ms) PASSES lower bound (1020*0.7=714ms)
      //    - Skipped entrance (650ms < 714ms) and budget overrun (3300ms > 3188ms) FAIL.
      const gpu24HzClean = validateBattleEntries(
        [
          {
            runLabel: 'gpu-24hz-normal',
            motion: 'normal',
            framePacing: { medianMs: 42.3 },
            battleEntries: [
              makeBattleEntry({
                battleIndex: 1,
                expectedTotalMs: 1020,
                entranceDurationMs: 2580,
                medianMs: 42.3,
                p95FrameMs: 44,
                maxFrameMs: 46,
                maxExcessOverMedianMs: 3.7,
                framesOver20ms: 60,
                framesOver33ms: 60,
                framesOver50ms: 0,
              }),
              makeBattleEntry({
                battleIndex: 2,
                expectedTotalMs: 1020,
                entranceDurationMs: 1080,
                medianMs: 42.3,
                p95FrameMs: 42.8,
                maxFrameMs: 43,
                maxExcessOverMedianMs: 0.7,
                framesOver20ms: 60,
                framesOver33ms: 60,
                framesOver50ms: 0,
              }),
            ],
          },
        ],
        'normal',
      );
      expect(gpu24HzClean).toEqual([]);

      const gpu24HzViolations = validateBattleEntries(
        [
          {
            runLabel: 'gpu-24hz-bad',
            motion: 'normal',
            framePacing: { medianMs: 42.3 },
            battleEntries: [
              makeBattleEntry({
                battleIndex: 1,
                expectedTotalMs: 1020,
                entranceDurationMs: 650, // < 1020 * 0.7 = 714ms
              }),
              makeBattleEntry({
                battleIndex: 2,
                expectedTotalMs: 1020,
                entranceDurationMs: 3300, // > 1020 * (42.3/16.67) + 600 = 3188.3ms
                framesOver50ms: 1,
                maxFrameMs: 125, // > 42.3 * 2.5 = 105.75ms low-Hz stall threshold
                longTasksCount: 1,
                longTasksMaxMs: 60,
                frameCount: 0,
              }),
            ],
          },
        ],
        'normal',
      );
      expect(gpu24HzViolations.some((e) => e.includes('battle #1') && e.includes('lower bound'))).toBe(true);
      expect(gpu24HzViolations.some((e) => e.includes('battle #2') && e.includes('exceeded budget'))).toBe(true);
      expect(gpu24HzViolations.some((e) => e.includes('battle #2') && e.includes('0 frames'))).toBe(true);
      expect(
        gpu24HzViolations.some((e) => e.includes('battle #2') && e.includes('low-Hz stall threshold')),
      ).toBe(true);
      expect(gpu24HzViolations.some((e) => e.includes('battle #2') && e.includes('LongTask'))).toBe(true);
    });
  });

  describe('[P1] #2/#3 + [P1-1/2/4] + [P2-4/8] Passive probe battle-entry clock, pause guard, 24Hz scaling, and buffer reset', () => {
    function createProbeHarness(initialNowMs = 100) {
      let nowMs = initialNowMs;
      let rafCallback: ((ts: number) => void) | null = null;
      const keydownListeners: Array<() => void> = [];
      const errorListeners: Array<(ev: Record<string, unknown>) => void> = [];
      const observerHooks: {
        perfObserverCb:
          | ((list: { getEntries: () => readonly Record<string, unknown>[] }) => void)
          | null;
        mutationObserverCb: (() => void) | null;
        mutationDisconnectCount: number;
      } = {
        perfObserverCb: null,
        mutationObserverCb: null,
        mutationDisconnectCount: 0,
      };

      const minimapEl = { hidden: false };
      const bindingBarEl = { hidden: true, style: { opacity: '' } };

      const fakeWindow: Record<string, unknown> = {
        addEventListener(type: string, fn: (...args: unknown[]) => void) {
          if (type === 'keydown') {
            keydownListeners.push(fn as () => void);
          } else if (type === 'error') {
            errorListeners.push(fn as (ev: Record<string, unknown>) => void);
          }
        },
        requestAnimationFrame(cb: (ts: number) => void) {
          rafCallback = cb;
          return 1;
        },
      };
      const fakeDocument = {
        querySelector(sel: string) {
          if (sel === '.nc-minimap-panel') return minimapEl;
          if (sel === '.nc-binding-bar') return bindingBarEl;
          return null;
        },
        querySelectorAll() {
          return [];
        },
      };
      const fakePerformance = {
        now() {
          return nowMs;
        },
      };
      class FakePerformanceObserver {
        constructor(
          cb: (list: { getEntries: () => readonly Record<string, unknown>[] }) => void,
        ) {
          observerHooks.perfObserverCb = cb;
        }
        observe(): void {
          // no-op
        }
      }
      class FakeMutationObserver {
        constructor(cb: () => void) {
          observerHooks.mutationObserverCb = cb;
        }
        observe(): void {
          // no-op
        }
        disconnect(): void {
          observerHooks.mutationDisconnectCount += 1;
        }
      }

      const initProbe = new Function(
        'window',
        'document',
        'performance',
        'PerformanceObserver',
        'MutationObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      ) as (
        w: Record<string, unknown>,
        d: typeof fakeDocument,
        p: typeof fakePerformance,
        po: typeof FakePerformanceObserver,
        mo: typeof FakeMutationObserver,
        ctx2d: undefined,
      ) => void;

      initProbe(
        fakeWindow,
        fakeDocument,
        fakePerformance,
        FakePerformanceObserver,
        FakeMutationObserver,
        undefined,
      );

      const probe = fakeWindow.__ncPlaytestProbe as Record<string, (...args: unknown[]) => unknown>;
      return {
        probe,
        minimapEl,
        bindingBarEl,
        observerHooks,
        setNow(ms: number): void {
          nowMs = ms;
        },
        getNow(): number {
          return nowMs;
        },
        tickRaf(nextMs: number): void {
          nowMs = nextMs;
          const cb = rafCallback;
          rafCallback = null;
          cb?.(nextMs);
        },
        fireKeydown(atMs?: number): void {
          if (atMs !== undefined) {
            nowMs = atMs;
          }
          for (const fn of keydownListeners) {
            fn();
          }
        },
        fireWindowError(message: string): void {
          for (const fn of errorListeners) {
            fn({ message });
          }
        },
        emitLongTask(startTime: number, duration: number, name = 'self'): void {
          observerHooks.perfObserverCb?.({
            getEntries: () => [{ startTime, duration, name }],
          });
        },
        showBindingBarFull(atMs?: number): void {
          if (atMs !== undefined) {
            nowMs = atMs;
          }
          bindingBarEl.hidden = false;
          bindingBarEl.style.opacity = '';
          observerHooks.mutationObserverCb?.();
        },
      };
    }

    it('excludes pre-keydown stall & pause-window frames/LongTasks, disconnects observer, and preserves probeErrors while dropping pre-reset async LongTasks', () => {
      const h = createProbeHarness(100);
      expect(h.probe).toBeDefined();

      // Boot frames + markGameplayReady
      h.tickRaf(100);
      h.tickRaf(116.67);
      h.setNow(120);
      h.probe.markGameplayReady!();
      h.fireWindowError('simulated probe error before reset');

      // Begin battle entry at t=200; keydown at t=210 (prevRafTs=116.67 -> pre-keydown gap 93.33ms, post-keydown effectiveDt=6.67ms!)
      h.setNow(200);
      h.probe.beginBattleEntry!(1020, 764, { floor: 1, isBoss: false, speciesId: 'seal_stele' });
      h.fireKeydown(210);
      h.tickRaf(216.67); // effectiveDt = 6.67ms (1)
      h.tickRaf(233.34); // dt = 16.67ms (2)
      h.tickRaf(250.01); // dt = 16.67ms (3)

      // Pause perf recording (screenshot), emit a 120ms LongTask + 185ms paused rAF + 80ms post-pause rAF.
      // Per [R76-1], onRaf clamps post-resume pause-window extension to MAX_POST_RESUME_RAF_DRAIN_MS (24ms),
      // so the pause window covers [255..464] = 209ms (NOT 265.01ms), leaving 56.01ms of post-resume stall unmasked!
      h.setNow(255);
      h.probe.pausePerfRecording!();
      h.emitLongTask(260, 120);
      h.tickRaf(435.01); // dt = 185ms during pause -> MUST be excluded from battleEntry!
      h.setNow(440);
      h.probe.resumePerfRecording!();
      h.tickRaf(520.01); // dt = 85ms skipped pause-spanning rAF #1 -> MUST be excluded from battleEntry frame deltas!
      h.tickRaf(536.68); // first unpaused live frame (16.67ms) -> MUST be recorded (zero extra-frame blackout!)
      h.tickRaf(553.35); // clean 16.67ms frame

      // Trigger binding bar becoming visible at t=974ms
      // (raw 764ms minus [R76-1]-clamped [255..464] = 209ms pause+drain span = 555ms)
      h.showBindingBarFull(974);

      const disconnectsBeforeEnd = h.observerHooks.mutationDisconnectCount;
      const entry = h.probe.endBattleEntry!() as BattleEntryMetric;
      // Partial 6.67ms start-frame (< 12ms) is filtered out -> 4 clean 16.67ms frames remain
      expect(entry.frameCount).toBe(4);
      expect(entry.framesOver50ms).toBe(0);
      expect(entry.maxFrameMs).toBeLessThan(25);
      expect(entry.longTasksCount).toBe(0);
      expect(entry.hudVisibleMs).toBeCloseTo(555, 1);
      expect(h.observerHooks.mutationDisconnectCount).toBe(disconnectsBeforeEnd + 1);

      // [P1] #3 + [P2-8] + Audit cea7679f #3: resetPerfBuffers clears perf buffers, PRESERVES probeErrors,
      // drops async LongTasks that finished strictly before perfResetTs (end <= 1000), while retaining
      // boundary-spanning or post-reset LongTasks (end > 1000).
      expect(typeof h.probe.resetPerfBuffers).toBe('function');
      h.setNow(1000);
      h.probe.resetPerfBuffers!();
      // Async LongTask completed strictly BEFORE reset (900 + 90 = 990 <= 1000) must be ignored!
      h.emitLongTask(900, 90);
      const afterReset = h.probe.getTelemetry!() as {
        readonly errors: readonly { readonly message: string }[];
        readonly framePacing: { readonly totalFrames: number; readonly bootFrames: number };
        readonly longTasks: { readonly totalCount: number };
        readonly battleEntries: readonly BattleEntryMetric[];
      };
      expect(afterReset.errors).toHaveLength(1);
      expect(afterReset.errors[0]!.message).toContain('simulated probe error before reset');
      expect(afterReset.framePacing.totalFrames).toBe(0);
      expect(afterReset.framePacing.bootFrames).toBe(0);
      expect(afterReset.longTasks.totalCount).toBe(0);
      expect(afterReset.battleEntries).toHaveLength(0);

      // Async LongTask spanning past reset (980 + 70 = 1050 > 1000) AND post-reset LongTask ARE recorded!
      h.emitLongTask(980, 70);
      h.emitLongTask(1020, 75);
      const afterPostResetLt = h.probe.getTelemetry!() as {
        readonly longTasks: { readonly totalCount: number };
      };
      expect(afterPostResetLt.longTasks.totalCount).toBe(2);
    });

    it('[P1-2] captures a post-keydown Frame-1 launch stall while excluding a pre-keydown stall', () => {
      // (a) Pre-keydown stall: prevRafTs=500, keydown=600, ts=616.7 -> effectiveDt=16.7ms (excluded!)
      const hPre = createProbeHarness(500);
      hPre.tickRaf(500);
      hPre.setNow(550);
      hPre.probe.markGameplayReady!();
      hPre.probe.beginBattleEntry!(1020, 764, { floor: 1, isBoss: false, speciesId: 'seal_stele' });
      hPre.fireKeydown(600);
      hPre.tickRaf(616.7);
      hPre.tickRaf(633.37);
      const preEntry = hPre.probe.endBattleEntry!() as BattleEntryMetric;
      expect(preEntry.frameCount).toBe(2);
      expect(preEntry.framesOver50ms).toBe(0);
      expect(preEntry.maxFrameMs).toBeLessThan(20);

      // (b) Post-keydown Frame-1 stall: prevRafTs=1000, keydown=1004, ts=1124 -> effectiveDt=120ms (captured!)
      const hPost = createProbeHarness(1000);
      hPost.tickRaf(1000);
      hPost.setNow(1001);
      hPost.probe.markGameplayReady!();
      hPost.probe.beginBattleEntry!(1020, 764, { floor: 1, isBoss: false, speciesId: 'seal_stele' });
      hPost.fireKeydown(1004);
      hPost.tickRaf(1124); // effectiveDt = 120ms!
      hPost.tickRaf(1140.67);
      const postEntry = hPost.probe.endBattleEntry!() as BattleEntryMetric;
      expect(postEntry.frameCount).toBe(2);
      expect(postEntry.maxFrameMs).toBeGreaterThanOrEqual(115);
      expect(postEntry.framesOver50ms).toBeGreaterThanOrEqual(1);
    });

    it('[P1-1] uses clamped pre-HUD game time (not wall-clock drift) after a 180ms pre-HUD stall at 60Hz', () => {
      const h = createProbeHarness(100);
      h.tickRaf(100);
      h.setNow(105);
      h.probe.markGameplayReady!();
      h.probe.beginBattleEntry!(1020, 764, { floor: 1, isBoss: false, speciesId: 'seal_stele' });
      h.fireKeydown(200);

      // 43 clean 16.67ms frames + 1 stall frame of 180ms (clamped to 50ms):
      // wall elapsed = 43 * 16.67 + 180 = 896.81ms (132.81ms wall overshoot over 764ms),
      // clamped elapsed = 43 * 16.67 + 50 = 766.81ms (only 2.81ms clamped overshoot!).
      let t = 200;
      for (let i = 0; i < 43; i += 1) {
        t += 16.67;
        h.tickRaf(t);
      }
      t += 180;
      h.tickRaf(t);
      h.showBindingBarFull(t);

      // Advance 15 post-HUD frames (~250ms clamped): under old wall-clock bug, effectiveRemaining shrank to ~123ms
      // so 250ms >= 123 + 120 would have wrongly set readyForInput=true! Must stay false until ~373ms!
      for (let i = 0; i < 15; i += 1) {
        t += 16.67;
        h.tickRaf(t);
      }
      const midStatus = h.probe.getBattleEntryStatus!() as BattleEntryStatus;
      expect(midStatus.hudVisible).toBe(true);
      expect(midStatus.readyForInput).toBe(false);

      // Advance 8 more frames (total 23 * 16.67 = 383.4ms >= 253.2 + 120 = 373.2ms) -> now readyForInput=true!
      for (let i = 0; i < 8; i += 1) {
        t += 16.67;
        h.tickRaf(t);
      }
      const finalStatus = h.probe.getBattleEntryStatus!() as BattleEntryStatus;
      expect(finalStatus.readyForInput).toBe(true);
      const entry = h.probe.endBattleEntry!() as BattleEntryMetric;
      expect(entry.frameCount).toBeGreaterThanOrEqual(44);
      expect(entry.framesOver50ms).toBe(1);
    });

    it('[P1-1] handles 24Hz (--gpu) pacing (42.3ms/frame) without unlocking input early', () => {
      const h = createProbeHarness(100);
      h.tickRaf(100);
      h.setNow(105);
      h.probe.markGameplayReady!();
      h.probe.beginBattleEntry!(1020, 764, { floor: 1, isBoss: false, speciesId: 'seal_stele' });
      h.fireKeydown(200);

      // 45 pre-HUD frames at 42.3ms/frame -> hudVisibleMs ≈ 1903.5ms (Phaser sim time = 45 * 16.67 = 750ms)
      let t = 200;
      for (let i = 0; i < 45; i += 1) {
        t += 42.3;
        h.tickRaf(t);
      }
      h.showBindingBarFull(t);

      const rightAfterHud = h.probe.getBattleEntryStatus!() as BattleEntryStatus;
      expect(rightAfterHud.hudVisible).toBe(true);
      expect(rightAfterHud.hudVisibleMs).toBeCloseTo(1903.5, 0);
      expect(rightAfterHud.readyForInput).toBe(false);

      // After 10 post-HUD frames (423ms wall): under old Math.min(dt,50)=42.3 cap, clampedElapsedSinceHudMs
      // would be 423ms >= 256 + 120 and unlock ~680ms early! With 24Hz postHudPerFrameCap ≈ 16.98ms, must stay false!
      for (let i = 0; i < 10; i += 1) {
        t += 42.3;
        h.tickRaf(t);
      }
      const after10Frames = h.probe.getBattleEntryStatus!() as BattleEntryStatus;
      expect(after10Frames.readyForInput).toBe(false);

      // After 13 more post-HUD frames (23 total * ~16.98ms ≈ 390.5ms >= 256 + 120 = 376ms) -> readyForInput=true!
      for (let i = 0; i < 13; i += 1) {
        t += 42.3;
        h.tickRaf(t);
      }
      const after23Frames = h.probe.getBattleEntryStatus!() as BattleEntryStatus;
      expect(after23Frames.readyForInput).toBe(true);

      const entry = h.probe.endBattleEntry!() as BattleEntryMetric;
      expect(entry.frameCount).toBeGreaterThanOrEqual(45 + 15);
      expect(entry.framesOver50ms).toBe(0);
    });

    it('[P1-4] counts unpaused battle-entry LongTasks while excluding paused LongTasks', () => {
      const h = createProbeHarness(100);
      h.tickRaf(100);
      h.setNow(105);
      h.probe.markGameplayReady!();
      h.probe.beginBattleEntry!(1020, 764, { floor: 1, isBoss: false, speciesId: 'seal_stele' });
      h.fireKeydown(200);
      h.tickRaf(216.67);

      // Paused LongTask -> excluded
      h.setNow(220);
      h.probe.pausePerfRecording!();
      h.emitLongTask(225, 80);
      h.setNow(310);
      h.probe.resumePerfRecording!();
      h.tickRaf(326.67); // skipped pause-spanning frame #1
      h.tickRaf(343.34); // first unpaused live frame (recorded!)

      // Unpaused LongTask inside battle entry window -> counted!
      h.emitLongTask(350, 68);
      h.tickRaf(360.01); // frame 3
      h.tickRaf(376.68); // frame 4

      const entry = h.probe.endBattleEntry!() as BattleEntryMetric;
      expect(entry.frameCount).toBe(4);
      expect(entry.longTasksCount).toBe(1);
      expect(entry.longTasksMaxMs).toBeCloseTo(68, 1);
    });
  });

  describe('[P2-5] CDP disconnect cleanup & immediate navigate/reload rejection', () => {
    it('clears listeners on socket close and rejects navigate/reload immediately instead of waiting for timeout', async () => {
      type WsListener = (ev: { readonly data?: string }) => void;
      const instances: FakeWebSocket[] = [];

      class FakeWebSocket {
        public static readonly CONNECTING = 0;
        public static readonly OPEN = 1;
        public static readonly CLOSING = 2;
        public static readonly CLOSED = 3;
        public readyState = FakeWebSocket.CONNECTING;
        private readonly handlers = new Map<string, Set<WsListener>>();

        constructor(_url: string) {
          instances.push(this);
          queueMicrotask(() => {
            if (this.readyState === FakeWebSocket.CONNECTING) {
              this.readyState = FakeWebSocket.OPEN;
              this.emit('open', {});
            }
          });
        }

        public addEventListener(type: string, fn: WsListener): void {
          let set = this.handlers.get(type);
          if (set === undefined) {
            set = new Set<WsListener>();
            this.handlers.set(type, set);
          }
          set.add(fn);
        }

        public send(raw: string): void {
          const parsed = JSON.parse(raw) as { readonly id?: number };
          if (typeof parsed.id === 'number') {
            const id = parsed.id;
            queueMicrotask(() => {
              if (this.readyState === FakeWebSocket.OPEN) {
                this.emit('message', { data: JSON.stringify({ id, result: {} }) });
              }
            });
          }
        }

        public close(): void {
          if (this.readyState === FakeWebSocket.CLOSED) {
            return;
          }
          this.readyState = FakeWebSocket.CLOSED;
          this.emit('close', {});
        }

        public emit(type: string, ev: { readonly data?: string }): void {
          const set = this.handlers.get(type);
          if (set !== undefined) {
            for (const fn of [...set]) {
              fn(ev);
            }
          }
        }
      }

      try {
        vi.useFakeTimers();
        vi.stubGlobal('WebSocket', FakeWebSocket);
        // 1. Navigate rejects immediately on WS close (not waiting 2000ms timeout) + clears listeners
        const client1 = await CdpBrowserClient.connect('ws://127.0.0.1:1/mock1');
        const ws1 = instances[instances.length - 1]!;
        let staleEventCalls = 0;
        client1.on('Runtime.consoleAPICalled', () => {
          staleEventCalls += 1;
        }, 'sess-1');
        const page1 = new CdpPage(client1, 'ctx-1', 'tgt-1', 'sess-1');

        const navStart = Date.now();
        const navPromise = page1.navigate('http://127.0.0.1:16788/', 2000);
        const navRejection = expect(navPromise).rejects.toThrow(/closed/i);
        setTimeout(() => ws1.close(), 15);
        await vi.advanceTimersByTimeAsync(15);
        await navRejection;
        expect(Date.now() - navStart).toBe(15);

        // Even if a stray message event were delivered after close, listeners must have been cleared.
        ws1.emit('message', {
          data: JSON.stringify({
            sessionId: 'sess-1',
            method: 'Runtime.consoleAPICalled',
            params: {},
          }),
        });
        expect(staleEventCalls).toBe(0);

        // 2. Reload rejects immediately on WS close (not waiting 2000ms timeout)
        const client2 = await CdpBrowserClient.connect('ws://127.0.0.1:1/mock2');
        const ws2 = instances[instances.length - 1]!;
        const page2 = new CdpPage(client2, 'ctx-2', 'tgt-2', 'sess-2');

        const reloadStart = Date.now();
        const reloadPromise = page2.reload(2000);
        const reloadRejection = expect(reloadPromise).rejects.toThrow(/closed/i);
        setTimeout(() => ws2.close(), 15);
        await vi.advanceTimersByTimeAsync(15);
        await reloadRejection;
        expect(Date.now() - reloadStart).toBe(15);
      } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
      }
    });
  });

  describe('[Strict Audit] Bot-Drift (#2-#6), Flake (#7/#10), & Perf Comparability (#12-#16)', () => {
    function buildSignedMetaPayload(options: {
      readonly pactedSpeciesIds: readonly string[];
      readonly runsAttempted: number;
      readonly runsCompleted: number;
      readonly bestFloor: number;
      readonly unlockedRelicIds?: readonly string[];
      readonly lastRunUnlocks?: readonly MetaUnlockNotice[];
      readonly relicsCollected?: number;
      readonly codexBoundBefore?: number;
      readonly outcome?: 'victory' | 'gameover';
    }): MetaSavePayload {
      const def = createDefaultMetaProgress(CONTENT_PACK);
      const entries = { ...def.codex.entries };
      for (const spId of options.pactedSpeciesIds) {
        entries[spId] = {
          speciesId: spId,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: [],
        };
      }
      const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
      const baseMeta: MetaProgress = {
        codex: {
          entries,
          pactedSpeciesCount,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: Math.floor((pactedSpeciesCount * 1000) / CONTENT_PACK.species.length),
        },
        unlockedRelicIds: [...(options.unlockedRelicIds ?? [])].sort(),
        bestFloor: options.bestFloor,
        runsCompleted: options.runsCompleted,
        runsAttempted: options.runsAttempted,
      };
      const evalRes = evaluateMetaProgress(baseMeta, CONTENT_PACK);
      const lastRunSummary =
        options.runsAttempted > 0
          ? {
              outcome: options.outcome ?? (options.runsCompleted > 0 ? 'victory' : 'gameover'),
              floorReached: options.bestFloor,
              maxFloors: 5,
              newlyPactedSpeciesIds: [],
              battlesWon: 4,
              difficultyId: 'standard',
              deathCause: (options.outcome ?? (options.runsCompleted > 0 ? 'victory' : 'gameover')) === 'victory' ? null : 'fainted',
              ...(options.relicsCollected !== undefined ? { relicsCollected: options.relicsCollected } : {}),
              ...(options.codexBoundBefore !== undefined ? { codexBoundBefore: options.codexBoundBefore } : {}),
            }
          : null;
      const lastRunUnlocks = options.lastRunUnlocks ?? [];
      const hashInput = {
        codex: baseMeta.codex,
        unlockedRelicIds: baseMeta.unlockedRelicIds,
        bestFloor: baseMeta.bestFloor,
        runsCompleted: baseMeta.runsCompleted,
        runsAttempted: baseMeta.runsAttempted,
        unlockedStarterIds: evalRes.unlockedStarterIds,
        unlockedStartingRelicIds: evalRes.unlockedStartingRelicIds,
        unlockedDifficultyIds: evalRes.unlockedDifficultyIds,
        unlockedRuleIds: evalRes.unlockedRuleIds,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        selectedStartingRelicId: null,
        selectedDifficultyId: 'standard',
        lastRunSummary,
        lastRunUnlocks,
      };
      return {
        schemaVersion: META_SCHEMA_VERSION,
        savedAt: 1700000000000,
        metaHash: computeMetaHash(hashInput),
        ...hashInput,
      };
    }

    it('#2 verifies preRunBaseline preserves unboundStarterIds across mid-run F5 and catches missing/mutated baseline', () => {
      const metaBeforeRun2 = buildSignedMetaPayload({
        pactedSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_fume', 'echo_string'],
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 4,
        unlockedRelicIds: ['relic_echo_bell'],
      });
      // Equipped newly unlocked unbound starter `seal_stele` for Run 2!
      const expected = buildExpectedPreRunBaseline(metaBeforeRun2, [
        'echo_eave',
        'corrode_moss',
        'seal_stele',
      ]);
      expect(expected).toEqual({
        bestFloor: 4,
        unlockedRelicIds: ['relic_echo_bell'],
        unboundStarterIds: ['seal_stele'],
      });

      // Exact survival across F5 passes cleanly
      expect(validateRunPreRunBaseline(expected, expected, 'midRunF5')).toEqual([]);

      // Missing baseline (pre-1035af1 regression) fails loudly
      expect(validateRunPreRunBaseline(undefined, expected, 'midRunF5').length).toBeGreaterThan(0);

      // Dropped unboundStarterIds across F5 fails loudly
      const droppedErrors = validateRunPreRunBaseline(
        { ...expected, unboundStarterIds: [] },
        expected,
        'midRunF5',
      );
      expect(droppedErrors.some((e) => e.includes('unboundStarterIds'))).toBe(true);

      // Non-tautological post-F5 rewrite verification: savedAt MUST advance after .nc-save-pill click!
      // Include `seal_stele` in Run 2's starter party so it is actually bound in `runState.codex`
      // (aligning with c626181's preRunBaseline anti-tamper sanitizer in saveRunState).
      const runState = createRun(20261129, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'seal_stele' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const makeMemStorage = (): StorageLike => {
        const map = new Map<string, string>();
        return {
          getItem: (k) => map.get(k) ?? null,
          setItem: (k, v) => {
            map.set(k, v);
          },
          removeItem: (k) => {
            map.delete(k);
          },
        };
      };
      const store = makeMemStorage();
      saveRunState(runState, store, () => 1700000001000, { preRunBaseline: expected });
      const stalePostSave = loadRunSave(store);
      expect(stalePostSave.status).toBe('ok');

      // Stale savedAt === preReloadSavedAt MUST fail (not tautologically validate pre-F5 bytes!)
      const staleCheck = validatePostReloadRunSave({
        preReloadSavedAt: 1700000001000,
        clickedSavePill: true,
        postReloadSave: stalePostSave,
        expectedBaseline: expected,
        context: 'midRunF5/battle_exit',
      });
      expect(staleCheck.postReloadSaveRewritten).toBe(false);
      expect(staleCheck.postReloadBaselinePresent).toBe(false);
      expect(staleCheck.errors.some((e) => e.includes('did not rewrite'))).toBe(true);

      // Failed .nc-save-pill click MUST fail
      const unclickedCheck = validatePostReloadRunSave({
        preReloadSavedAt: 1700000001000,
        clickedSavePill: false,
        postReloadSave: stalePostSave,
        expectedBaseline: expected,
        context: 'midRunF5/battle_exit',
      });
      expect(unclickedCheck.postReloadSaveRewritten).toBe(false);
      expect(unclickedCheck.errors.some((e) => e.includes('.nc-save-pill'))).toBe(true);

      // Real post-F5 rewrite (savedAt > preReloadSavedAt) WITH dropped preRunBaseline MUST fail loudly
      saveRunState(runState, store, () => 1700000001025);
      const droppedAfterRewrite = loadRunSave(store);
      const droppedRewriteCheck = validatePostReloadRunSave({
        preReloadSavedAt: 1700000001000,
        clickedSavePill: true,
        postReloadSave: droppedAfterRewrite,
        expectedBaseline: expected,
        context: 'midRunF5/battle_exit',
      });
      expect(droppedRewriteCheck.postReloadSaveRewritten).toBe(true);
      expect(droppedRewriteCheck.postReloadBaselinePresent).toBe(false);
      expect(droppedRewriteCheck.errors.some((e) => e.includes('preRunBaseline is missing'))).toBe(
        true,
      );

      // Real post-F5 rewrite (savedAt > preReloadSavedAt) WITH preserved preRunBaseline PASSES cleanly
      saveRunState(runState, store, () => 1700000001050, { preRunBaseline: expected });
      const freshPostSave = loadRunSave(store);
      const freshRewriteCheck = validatePostReloadRunSave({
        preReloadSavedAt: 1700000001000,
        clickedSavePill: true,
        postReloadSave: freshPostSave,
        expectedBaseline: expected,
        context: 'midRunF5/battle_exit',
      });
      expect(freshRewriteCheck).toEqual({
        postReloadSaveRewritten: true,
        postReloadBaselinePresent: true,
        preRunUnboundStarterIds: ['seal_stele'],
        errors: [],
      });
    });

    it('#2 enforces settlement unlock banner visibility+ding+text whenever lastRunUnlocks>0, deduplicates crossed milestones, and rejects spurious unlocks or wrong runsCompleted', () => {
      const metaBeforeRun2 = buildSignedMetaPayload({
        pactedSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_fume', 'echo_string'],
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 4,
      });
      const lanternNotice: MetaUnlockNotice = {
        id: 'relic_start_night_lantern',
        kind: 'starting_relic',
        title: '夜巡竹灯',
        detail: 'unlock',
        relicId: 'relic_night_lantern',
      };
      const abyssalNotice: MetaUnlockNotice = {
        id: 'difficulty_abyssal',
        kind: 'difficulty',
        title: '渊夜试炼',
        detail: 'unlock',
        difficultyId: 'abyssal',
      };
      const metaAfterRun2Clean = buildSignedMetaPayload({
        pactedSpeciesIds: [
          'echo_eave',
          'corrode_moss',
          'ember_candle',
          'corrode_fume',
          'echo_string',
          'seal_stele',
        ],
        runsAttempted: 2,
        runsCompleted: 1,
        bestFloor: 5,
        outcome: 'victory',
        lastRunUnlocks: [lanternNotice, abyssalNotice],
      });
      const visibleDingedSettlement: SettlementSnapshot = {
        open: true,
        outcome: 'victory',
        title: '凯旋归夜',
        unrevealedCardCount: 0,
        revealedCardCount: 2,
        unlockBannerVisible: true,
        unlockBannerDing: true,
        unlockBannerText: '✦ 解锁据点新内容：夜巡竹灯、渊夜试炼 · 返回据点即可整备出征',
        baseCampBtnVisible: true,
      };

      const cleanRes = validateSettlementUnlockContracts({
        settlement: visibleDingedSettlement,
        metaBefore: metaBeforeRun2,
        metaAfter: metaAfterRun2Clean,
        outcome: 'victory',
        context: 'run2-settlement',
      });
      expect(cleanRes.errors).toEqual([]);
      expect(cleanRes.lastRunUnlockIds).toEqual(['relic_start_night_lantern', 'difficulty_abyssal']);

      // Hidden banner when lastRunUnlocks > 0 MUST fail (previously missed!)
      const hiddenBannerRes = validateSettlementUnlockContracts({
        settlement: { ...visibleDingedSettlement, unlockBannerVisible: false, unlockBannerDing: false },
        metaBefore: metaBeforeRun2,
        metaAfter: metaAfterRun2Clean,
        outcome: 'victory',
        context: 'run2-settlement',
      });
      expect(hiddenBannerRes.errors.some((e) => e.includes('NOT visible'))).toBe(true);

      // Visible+dinged banner showing generic non-unlock copy (missing "解锁据点新内容" & titles) MUST fail!
      const genericBannerRes = validateSettlementUnlockContracts({
        settlement: {
          ...visibleDingedSettlement,
          unlockBannerText: '✦ 新入谱夜兽 +1 种 · 永久提升兽谱共鸣并推进据点解锁',
        },
        metaBefore: metaBeforeRun2,
        metaAfter: metaAfterRun2Clean,
        outcome: 'victory',
        context: 'run2-settlement',
      });
      expect(genericBannerRes.errors.some((e) => e.includes('解锁据点新内容'))).toBe(true);
      expect(genericBannerRes.errors.some((e) => e.includes('夜巡竹灯'))).toBe(true);
      expect(genericBannerRes.errors.some((e) => e.includes('渊夜试炼'))).toBe(true);

      // Missing even one of the first 3 unlock titles in banner text MUST fail!
      const missingTitleRes = validateSettlementUnlockContracts({
        settlement: {
          ...visibleDingedSettlement,
          unlockBannerText: '✦ 解锁据点新内容：夜巡竹灯 · 返回据点即可整备出征',
        },
        metaBefore: metaBeforeRun2,
        metaAfter: metaAfterRun2Clean,
        outcome: 'victory',
        context: 'run2-settlement',
      });
      expect(missingTitleRes.errors).toHaveLength(1);
      expect(missingTitleRes.errors[0]).toContain('渊夜试炼');

      // 4+ unlocks only require the first 3 titles (matching settlementOverlay.ts:768 slice(0, 3))
      const notice3: MetaUnlockNotice = {
        id: 'fake_unlock_3',
        kind: 'starter_species',
        title: '第三解锁',
        detail: 'unlock',
        speciesId: 'seal_stele',
      };
      const notice4: MetaUnlockNotice = {
        id: 'fake_unlock_4',
        kind: 'starter_species',
        title: '第四溢出解锁',
        detail: 'unlock',
        speciesId: 'seal_stele',
      };
      const fourUnlocksMeta = buildSignedMetaPayload({
        pactedSpeciesIds: [
          'echo_eave',
          'corrode_moss',
          'ember_candle',
          'corrode_fume',
          'echo_string',
          'seal_stele',
        ],
        runsAttempted: 2,
        runsCompleted: 1,
        bestFloor: 5,
        outcome: 'victory',
        lastRunUnlocks: [lanternNotice, abyssalNotice, notice3, notice4],
      });
      const fourUnlocksRes = validateSettlementUnlockContracts({
        settlement: {
          ...visibleDingedSettlement,
          unlockBannerText: '✦ 解锁据点新内容：夜巡竹灯、渊夜试炼、第三解锁 等 4 项 · 返回据点即可整备出征',
        },
        metaBefore: metaBeforeRun2,
        metaAfter: fourUnlocksMeta,
        outcome: 'victory',
        context: 'run2-settlement',
      });
      expect(fourUnlocksRes.errors).toEqual([]);

      // Swallowed relic_start_night_lantern + difficulty_abyssal MUST fail with DEDUPLICATED errors (1 each, not 2!)
      const swallowedMeta = buildSignedMetaPayload({
        pactedSpeciesIds: [
          'echo_eave',
          'corrode_moss',
          'ember_candle',
          'corrode_fume',
          'echo_string',
          'seal_stele',
        ],
        runsAttempted: 2,
        runsCompleted: 1,
        bestFloor: 5,
        outcome: 'victory',
        lastRunUnlocks: [],
      });
      const swallowedRes = validateSettlementUnlockContracts({
        settlement: visibleDingedSettlement,
        metaBefore: metaBeforeRun2,
        metaAfter: swallowedMeta,
        outcome: 'victory',
        context: 'run2-settlement',
      });
      expect(
        swallowedRes.errors.filter((e) => e.includes('relic_start_night_lantern')),
      ).toHaveLength(1);
      expect(swallowedRes.errors.filter((e) => e.includes('difficulty_abyssal'))).toHaveLength(1);

      // Spurious re-emitted unlock already unlocked in metaBefore MUST fail!
      const alreadyUnlockedRuleId = evaluateMetaProgress(metaBeforeRun2, CONTENT_PACK)
        .unlockedRuleIds[0]!;
      expect(alreadyUnlockedRuleId).toBeTruthy();
      const spuriousNotice: MetaUnlockNotice = {
        id: alreadyUnlockedRuleId,
        kind: 'starter_species',
        title: '重复解锁',
        detail: 'spurious',
      };
      const spuriousMeta = buildSignedMetaPayload({
        pactedSpeciesIds: [
          'echo_eave',
          'corrode_moss',
          'ember_candle',
          'corrode_fume',
          'echo_string',
          'seal_stele',
        ],
        runsAttempted: 2,
        runsCompleted: 1,
        bestFloor: 5,
        outcome: 'victory',
        lastRunUnlocks: [lanternNotice, abyssalNotice, spuriousNotice],
      });
      const spuriousRes = validateSettlementUnlockContracts({
        settlement: {
          ...visibleDingedSettlement,
          unlockBannerText: '✦ 解锁据点新内容：夜巡竹灯、渊夜试炼、重复解锁 · 返回据点即可整备出征',
        },
        metaBefore: metaBeforeRun2,
        metaAfter: spuriousMeta,
        outcome: 'victory',
        context: 'run2-settlement',
      });
      expect(
        spuriousRes.errors.some(
          (e) => e.includes('spuriously re-emitted') && e.includes(alreadyUnlockedRuleId),
        ),
      ).toBe(true);

      // Wrong runsCompleted delta (victory with runsCompleted=0 or gameover with runsCompleted=1) MUST fail!
      const wrongVictoryRunsCompleted = buildSignedMetaPayload({
        pactedSpeciesIds: [
          'echo_eave',
          'corrode_moss',
          'ember_candle',
          'corrode_fume',
          'echo_string',
          'seal_stele',
        ],
        runsAttempted: 2,
        runsCompleted: 0,
        bestFloor: 5,
        outcome: 'victory',
        lastRunUnlocks: [lanternNotice],
      });
      const wrongVictoryRes = validateSettlementUnlockContracts({
        settlement: {
          ...visibleDingedSettlement,
          unlockBannerText: '✦ 解锁据点新内容：夜巡竹灯 · 返回据点即可整备出征',
        },
        metaBefore: metaBeforeRun2,
        metaAfter: wrongVictoryRunsCompleted,
        outcome: 'victory',
        context: 'run2-settlement',
      });
      expect(wrongVictoryRes.errors.some((e) => e.includes('meta.runsCompleted=0 !== expected 1'))).toBe(
        true,
      );

      const wrongGameoverRes = validateSettlementUnlockContracts({
        settlement: { ...visibleDingedSettlement, outcome: 'gameover' },
        metaBefore: metaBeforeRun2,
        metaAfter: metaAfterRun2Clean,
        outcome: 'gameover',
        context: 'run2-settlement',
      });
      expect(
        wrongGameoverRes.errors.some((e) => e.includes('meta.runsCompleted=1 !== expected 0')),
      ).toBe(true);
    });

    it('#3 enforces Base Camp harvestSummaryText & lastRunSummary relicsCollected/codexBoundBefore survival across F5', () => {
      const summaryText = '上局归来（夜行止步）：第 4/5 层 · 胜 5 战 · 遗物 3 件 · 兽谱 0 → 5/24';
      const metaBeforeF5 = buildSignedMetaPayload({
        pactedSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_fume', 'echo_string'],
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 4,
        relicsCollected: 3,
        codexBoundBefore: 0,
      });
      const metaAfterF5 = buildSignedMetaPayload({
        pactedSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_fume', 'echo_string'],
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 4,
        relicsCollected: 3,
        codexBoundBefore: 0,
      });

      expect(
        validateBaseCampHarvestPersistence({
          initialHarvestSummaryText: summaryText,
          afterF5HarvestSummaryText: summaryText,
          expectedRelicsCollected: 3,
          expectedCodexBoundBefore: 0,
          metaBeforeF5,
          metaAfterF5,
          context: 'basecamp-f5',
        }),
      ).toEqual([]);

      // Mutated harvestSummaryText across F5 + drifted relicsCollected/codexBoundBefore MUST fail!
      const driftedMetaAfter = buildSignedMetaPayload({
        pactedSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_fume', 'echo_string'],
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 4,
        relicsCollected: 0,
        codexBoundBefore: 5,
      });
      const driftErrors = validateBaseCampHarvestPersistence({
        initialHarvestSummaryText: summaryText,
        afterF5HarvestSummaryText: '上局归来（夜行止步）：第 4/5 层 · 胜 5 战 · 遗物 0 件 · 兽谱 5 → 5/24',
        expectedRelicsCollected: 3,
        expectedCodexBoundBefore: 0,
        metaBeforeF5,
        metaAfterF5: driftedMetaAfter,
        context: 'basecamp-f5',
      });
      expect(driftErrors.some((e) => e.includes('mutated across F5'))).toBe(true);
      expect(driftErrors.some((e) => e.includes('relicsCollected'))).toBe(true);
      expect(driftErrors.some((e) => e.includes('codexBoundBefore'))).toBe(true);

      // Even if before & after F5 BOTH report wrong codexBoundBefore=5 on clean Run 1, expectedCodexBoundBefore=0 catches it!
      const bothWrongMeta = buildSignedMetaPayload({
        pactedSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_fume', 'echo_string'],
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 4,
        relicsCollected: 3,
        codexBoundBefore: 5,
      });
      const wrongBaselineErrors = validateBaseCampHarvestPersistence({
        initialHarvestSummaryText: '   ',
        afterF5HarvestSummaryText: '   ',
        expectedRelicsCollected: 3,
        expectedCodexBoundBefore: 0,
        metaBeforeF5: bothWrongMeta,
        metaAfterF5: bothWrongMeta,
        context: 'basecamp-f5',
      });
      expect(wrongBaselineErrors.some((e) => e.includes('is empty'))).toBe(true);
      expect(wrongBaselineErrors.some((e) => e.includes('metaBeforeF5.lastRunSummary.codexBoundBefore=5 !== expected 0'))).toBe(true);
      expect(wrongBaselineErrors.some((e) => e.includes('metaAfterF5.lastRunSummary.codexBoundBefore=5 !== expected 0'))).toBe(true);
    });

    it('#4 chooses direct one-click 3/3 quick-swap when quickSwap=true (preferring any quickSwap card) and falls back to remove-then-add only when none has quickSwap=true', () => {
      const quickPlan = chooseBaseCampSquadEditPlan({
        squadSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        rosterUnlockedCards: [
          {
            speciesId: 'seal_stele',
            disabled: false,
            justUnlocked: true,
            quickSwap: true,
            actionHintText: '点击替换 [3] 烛烬兽',
          },
        ],
      });
      expect(quickPlan).toEqual({
        kind: 'quick_swap',
        newStarterId: 'seal_stele',
        oldSlot3Id: 'ember_candle',
        disabled: false,
        actionHintText: '点击替换 [3] 烛烬兽',
      });

      // Prefer a quickSwap=true card even when it is NOT at index 0
      const preferredQuickPlan = chooseBaseCampSquadEditPlan({
        squadSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        rosterUnlockedCards: [
          {
            speciesId: 'corrode_fume',
            disabled: false,
            justUnlocked: false,
            quickSwap: false,
            actionHintText: '点击入队',
          },
          {
            speciesId: 'seal_stele',
            disabled: false,
            justUnlocked: true,
            quickSwap: true,
            actionHintText: '点击替换 [3] 烛烬兽',
          },
        ],
      });
      expect(preferredQuickPlan).toEqual({
        kind: 'quick_swap',
        newStarterId: 'seal_stele',
        oldSlot3Id: 'ember_candle',
        disabled: false,
        actionHintText: '点击替换 [3] 烛烬兽',
      });

      const fallbackPlan = chooseBaseCampSquadEditPlan({
        squadSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        rosterUnlockedCards: [
          {
            speciesId: 'seal_stele',
            disabled: false,
            justUnlocked: true,
            quickSwap: false,
            actionHintText: '点击入队',
          },
        ],
      });
      expect(fallbackPlan).toEqual({
        kind: 'replace_via_remove',
        newStarterId: 'seal_stele',
        oldSlot3Id: 'ember_candle',
      });
    });

    it('#5 applies 60% back-row damage penalty to ordinary single-target attacks vs 100% rowTarget=back & 85% enemy_all when front foe is alive', () => {
      const frontFoe = makeEnemy('echo_eave', 'foe_front_alive', 'front');
      const backFoe = makeEnemy('seal_stele', 'foe_back_earth', 'back');

      // Exact multiplier contract aligned with src/sim/battle/effects.ts
      expect(
        resolveBackRowDamageMultiplier({ effTarget: backFoe, frontLiving: frontFoe, skillTarget: 'enemy_active' }),
      ).toBe(0.6);
      expect(
        resolveBackRowDamageMultiplier({
          effTarget: backFoe,
          frontLiving: frontFoe,
          rowTarget: 'back',
          skillTarget: 'enemy_active',
        }),
      ).toBe(1);
      expect(
        resolveBackRowDamageMultiplier({ effTarget: backFoe, frontLiving: frontFoe, skillTarget: 'enemy_all' }),
      ).toBe(0.85);
      expect(
        resolveBackRowDamageMultiplier({ effTarget: backFoe, frontLiving: undefined, skillTarget: 'enemy_active' }),
      ).toBe(1);
      expect(
        resolveBackRowDamageMultiplier({ effTarget: frontFoe, frontLiving: frontFoe, skillTarget: 'enemy_active' }),
      ).toBe(1);

      const attacker = makeEnemy('ember_candle', 'ally_sniper', 'front', {
        skillIds: ['uni_cinder_thrust', 'echo_bell'],
      });
      const base = makeBattleRunState({
        enemies: [frontFoe, backFoe],
        activeIndex: 0,
        turn: 1,
        pactedSpeciesIds: ['echo_eave', 'seal_stele'],
      });
      const stateWithFront: RunState = {
        ...base,
        party: { ...base.party, activeIndex: 0, members: [attacker] },
      };

      const mirror1 = new BattleUiMirror();
      mirror1.selectedTargetIndex = 1;
      mirror1.hasManualTargetSelection = true;
      const planWithFront = decideBattleAction(stateWithFront, mirror1);
      // With living front foe: uni_cinder_thrust (power 24 * 0.6 = 14.4) loses to echo_bell (rowTarget='back', power 16 * 1.0 = 16).
      expect(planWithFront.reason).toContain('echo_bell');

      // When front foe is defeated, back foe is exposed (100% damage) -> uni_cinder_thrust (24) beats echo_bell (16).
      const stateFrontDead: RunState = {
        ...stateWithFront,
        battle: {
          ...stateWithFront.battle!,
          enemies: [{ ...frontFoe, hp: 0 }, backFoe],
        },
      };
      const mirror2 = new BattleUiMirror();
      mirror2.selectedTargetIndex = 1;
      mirror2.hasManualTargetSelection = true;
      const planFrontDead = decideBattleAction(stateFrontDead, mirror2);
      expect(planFrontDead.reason).toContain('uni_cinder_thrust');
    });

    it('#6 aligns deriveExpectedEmbarkSeed bijectively on [1, 0xffffffff] and derives battleEntrance timings directly from src/render/battleEntrance.ts', () => {
      // Bijective [1, 0xffffffff] wraparound (no collision at 0xffffffff + 1 vs + 2!)
      expect(deriveExpectedEmbarkSeed(20261128, 0)).toBe(20261128);
      expect(deriveExpectedEmbarkSeed(20261128, 1)).toBe(20261129);
      expect(deriveExpectedEmbarkSeed(0xffffffff, 1)).toBe(1);
      expect(deriveExpectedEmbarkSeed(0xffffffff, 2)).toBe(2);
      expect(deriveExpectedEmbarkSeed(0xffffffff, 0xffffffff)).toBe(0xffffffff);
      expect(deriveExpectedEmbarkSeed(0, 0)).toBe(1);

      // Battle entrance timings match BATTLE_ENTRANCE_MS, exact hudAlpha >= 1 threshold (hud.ts:3184),
      // AND exact BattleEntranceDirector inputLocked === false unlock instant (battleEntrance.ts:1123)!
      const cases: ReadonlyArray<{
        readonly preset: 'normal' | 'os-reduced' | 'ui-reduced';
        readonly isBoss: boolean;
        readonly expectedTotal: number;
      }> = [
        { preset: 'normal', isBoss: false, expectedTotal: BATTLE_ENTRANCE_MS.normalTotal },
        { preset: 'normal', isBoss: true, expectedTotal: BATTLE_ENTRANCE_MS.bossTotal },
        { preset: 'os-reduced', isBoss: false, expectedTotal: BATTLE_ENTRANCE_MS.normalTotal },
        { preset: 'os-reduced', isBoss: true, expectedTotal: BATTLE_ENTRANCE_MS.bossTotal },
        { preset: 'ui-reduced', isBoss: false, expectedTotal: BATTLE_ENTRANCE_MS.reducedTotal },
        { preset: 'ui-reduced', isBoss: true, expectedTotal: BATTLE_ENTRANCE_MS.reducedTotal },
      ];
      const director = new BattleEntranceDirector();
      for (const c of cases) {
        const timings = resolveBattleEntranceTimings(c.preset, c.isBoss);
        expect(timings.expectedTotalMs).toBe(c.expectedTotal);

        const sample = (ms: number): { readonly hudAlpha: number; readonly inputLocked: boolean } => {
          director.start({
            isBoss: c.isBoss,
            reducedMotion: c.preset === 'ui-reduced',
            enemyWorldPos: { x: 1, y: 0 },
            playerWorldPos: { x: 0, y: 0 },
            seed: 1,
          });
          if (ms > 0) director.update(ms / 1000);
          const snap = director.getSnapshot();
          return {
            hudAlpha: snap.active ? snap.hudAlpha : 1,
            inputLocked: snap.active ? snap.inputLocked : false,
          };
        };
        expect(sample(timings.exactHudThresholdMs).hudAlpha).toBeGreaterThanOrEqual(1);
        expect(sample(timings.exactHudThresholdMs - 1).hudAlpha).toBeLessThan(1);
        // Non-tautological R45/R46-B inputLocked + hudAlpha < 1 alignment check:
        expect(sample(timings.expectedInputUnlockMs).inputLocked).toBe(false);
        expect(sample(timings.expectedInputUnlockMs - 1).inputLocked).toBe(true);
        expect(timings.exactHudThresholdMs).toBe(timings.expectedInputUnlockMs);
        expect(timings.expectedInputUnlockMs).toBeLessThan(timings.expectedTotalMs);
      }
    });

    it('#12 uses symmetrical low-Hz stallThresholdMs = max(50, runMedianMs * 2.5), keeps strict >50ms at 60Hz, and tags low-Hz summaries & gpuDisabled warnings', () => {
      const makeEntry = (overrides: Partial<BattleEntryMetric>): BattleEntryMetric => ({
        battleIndex: 1,
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedTotalMs: 1020,
        hudVisibleMs: 820,
        entranceDurationMs: 1080,
        frameCount: 25,
        medianMs: 41.7,
        maxFrameMs: 44,
        p95FrameMs: 43,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 2.3,
        framesOver20ms: 25,
        framesOver33ms: 25,
        framesOver50ms: 0,
        longTasksCount: 0,
        longTasksMaxMs: 0,
        ...overrides,
      });

      // At 60Hz (median 16.67ms): strict >50ms fails even at 50.1ms
      const strict60Hz = validateBattleEntries(
        [
          {
            runLabel: 'sw-60hz-jitter',
            motion: 'normal',
            framePacing: { medianMs: 16.67 },
            battleEntries: [makeEntry({ medianMs: 16.67, framesOver50ms: 1, maxFrameMs: 50.1 })],
          },
        ],
        'normal',
      );
      expect(strict60Hz.some((e) => e.includes('> 50ms'))).toBe(true);

      // At 24Hz (median 41.7ms): stallThresholdMs = 104.25ms -> single 1-vsync compositor tick (83.6ms, lt=0)
      // passes symmetrically with 60Hz 33.4ms, while 3-vsync (125ms) / 4-vsync (167ms) GPU stalls OR any LongTask fail!
      const jitterErrors = validateBattleEntries(
        [
          {
            runLabel: 'gpu-24hz-jitter',
            motion: 'normal',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              makeEntry({
                framesOver50ms: 1,
                maxFrameMs: 83.6,
                droppedFramesVsMedian: 1,
                maxExcessOverMedianMs: 41.9,
              }),
            ],
          },
        ],
        'normal',
      );
      expect(jitterErrors).toEqual([]);

      const longTaskAtLowHzErrors = validateBattleEntries(
        [
          {
            runLabel: 'gpu-24hz-longtask',
            motion: 'normal',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              makeEntry({ framesOver50ms: 1, maxFrameMs: 83.6, longTasksCount: 1, longTasksMaxMs: 65 }),
            ],
          },
        ],
        'normal',
      );
      expect(longTaskAtLowHzErrors.some((e) => e.includes('LongTask'))).toBe(true);

      const realStallErrors = validateBattleEntries(
        [
          {
            runLabel: 'gpu-24hz-stall',
            motion: 'normal',
            framePacing: { medianMs: 41.7 },
            battleEntries: [makeEntry({ framesOver50ms: 1, maxFrameMs: 125 })],
          },
        ],
        'normal',
      );
      expect(realStallErrors.some((e) => e.includes('125ms') && e.includes('104.25ms'))).toBe(true);

      // Environment measuredHz & lowHzWarning preservation + human summary tags
      const swEnv: PlaytestEnvironmentInfo = {
        gitSha: '5340120',
        chromeVersion: 'HeadlessChrome/134',
        gpuDisabled: true,
        rendererMode: 'software-60hz',
        viewport: '1280x720',
        devicePixelRatio: 1,
      };
      const swLowHzEnv = attachMeasuredHzToEnvironment(swEnv, 24);
      expect(swLowHzEnv.gpuDisabled).toBe(true);
      expect(swLowHzEnv.rendererMode).toBe('software-60hz');
      expect(swLowHzEnv.measuredHz).toBe(24);
      expect(swLowHzEnv.lowHzWarning).toContain(LOW_HZ_NON_COMPARABLE_TAG);

      const hwEnv: PlaytestEnvironmentInfo = { ...swEnv, gpuDisabled: false, rendererMode: 'hardware-gpu' };
      const hwLowHzEnv = attachMeasuredHzToEnvironment(hwEnv, 24);
      expect(hwLowHzEnv.gpuDisabled).toBe(false);
      expect(hwLowHzEnv.rendererMode).toBe('hardware-gpu');
      expect(hwLowHzEnv.measuredHz).toBe(24);
      expect(hwLowHzEnv.lowHzWarning).toContain('gpuDisabled=false');
      expect(hwLowHzEnv.lowHzWarning).toContain(LOW_HZ_NON_COMPARABLE_TAG);

      expect(formatEnvironmentLine(hwLowHzEnv)).toContain(
        `renderer=hardware-gpu ${LOW_HZ_NON_COMPARABLE_TAG}`,
      );
      expect(formatEnvironmentLine(attachMeasuredHzToEnvironment(swEnv, 60))).not.toContain(
        LOW_HZ_NON_COMPARABLE_TAG,
      );

      const lowHzFp: FramePacingSummary = {
        totalFrames: 120,
        medianMs: 41.7,
        effectiveHz: 24,
        maxFrameMs: 48,
        p95Ms: 44,
        p99Ms: 46,
        over20ms: 120,
        over33ms: 120,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 6.3,
        bootFrames: 10,
        bootMaxFrameMs: 55,
      };
      expect(formatFramePacingLine(lowHzFp)).toContain(`>50ms=0 ${LOW_HZ_NON_COMPARABLE_TAG}`);
      expect(formatFramePacingLine({ ...lowHzFp, medianMs: 16.67, effectiveHz: 60 })).not.toContain(
        LOW_HZ_NON_COMPARABLE_TAG,
      );
    });

    it('#13 excludes Battle #1 cooldown at low-Hz in --motion=both and separates campaign run1 vs run2 cross-motion checks', () => {
      const makeEntry = (overrides: Partial<BattleEntryMetric>): BattleEntryMetric => ({
        battleIndex: 1,
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedTotalMs: 1020,
        hudVisibleMs: 764,
        entranceDurationMs: 1080,
        frameCount: 25,
        medianMs: 41.7,
        maxFrameMs: 45,
        p95FrameMs: 43,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 3.3,
        framesOver20ms: 25,
        framesOver33ms: 25,
        framesOver50ms: 0,
        longTasksCount: 0,
        longTasksMaxMs: 0,
        ...overrides,
      });

      // 1. At 24Hz with >= 2 entries, Battle #1 cooldown drift (2600ms vs 2100ms) is excluded; Battle #2 aligns -> PASS
      const lowHzBothErrors = validateBattleEntries(
        [
          {
            runLabel: 'gpu-24hz-normal',
            motion: 'normal',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              makeEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 2600 }),
              makeEntry({ battleIndex: 2, expectedTotalMs: 1020, entranceDurationMs: 1080 }),
            ],
          },
          {
            runLabel: 'gpu-24hz-os-reduced',
            motion: 'os-reduced',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              makeEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 2100 }),
              makeEntry({ battleIndex: 2, expectedTotalMs: 1020, entranceDurationMs: 1090 }),
            ],
          },
          {
            runLabel: 'gpu-24hz-ui-reduced',
            motion: 'ui-reduced',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              makeEntry({ battleIndex: 1, expectedTotalMs: 840, entranceDurationMs: 2050 }),
              makeEntry({ battleIndex: 2, expectedTotalMs: 840, entranceDurationMs: 880 }),
            ],
          },
        ],
        'both',
      );
      expect(lowHzBothErrors).toEqual([]);

      // 1b. Across mid-run F5 reload segments, aggregateProbeTelemetry preserves segmentBattleIndex: 1
      // for post-reload Battle #2, so filterLowHzCooldown excludes BOTH pre-reload & post-reload cooldown
      // battles while STILL catching >150ms drift on genuinely post-cooldown Battle #3!
      const makeSegment = (entries: readonly BattleEntryMetric[]): ProbeTelemetrySegment => ({
        errors: [],
        warnings: [],
        framePacing: {
          totalFrames: 40,
          medianMs: 41.7,
          effectiveHz: 24,
          maxFrameMs: 41.7,
          p95Ms: 41.7,
          p99Ms: 41.7,
          over20ms: 40,
          over33ms: 40,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 0,
          bootFrames: 5,
          bootMaxFrameMs: 45,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 0,
          maxDurationMs: 0,
        },
        battleEntries: entries,
        rawFrames: {
          gameplayFrameDeltas: Array.from({ length: 40 }, () => 41.7),
          bootFrameDeltas: Array.from({ length: 5 }, () => 45),
        },
      });

      const aggregatedNormal = aggregateProbeTelemetry([
        makeSegment([makeEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 2600 })]),
        makeSegment([
          makeEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 2550 }),
          makeEntry({ battleIndex: 2, expectedTotalMs: 1020, entranceDurationMs: 1080 }),
        ]),
      ]);
      expect(
        aggregatedNormal.battleEntries.map((e) => ({
          battleIndex: e.battleIndex,
          segmentBattleIndex: e.segmentBattleIndex,
        })),
      ).toEqual([
        { battleIndex: 1, segmentBattleIndex: 1 },
        { battleIndex: 2, segmentBattleIndex: 1 },
        { battleIndex: 3, segmentBattleIndex: 2 },
      ]);

      const aggregatedOsClean = aggregateProbeTelemetry([
        makeSegment([makeEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 2050 })]),
        makeSegment([
          makeEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 2000 }),
          makeEntry({ battleIndex: 2, expectedTotalMs: 1020, entranceDurationMs: 1090 }),
        ]),
      ]);
      const aggregatedUiClean = aggregateProbeTelemetry([
        makeSegment([makeEntry({ battleIndex: 1, expectedTotalMs: 840, entranceDurationMs: 1950 })]),
        makeSegment([
          makeEntry({ battleIndex: 1, expectedTotalMs: 840, entranceDurationMs: 1900 }),
          makeEntry({ battleIndex: 2, expectedTotalMs: 840, entranceDurationMs: 880 }),
        ]),
      ]);

      expect(
        validateBattleEntries(
          [
            {
              runLabel: 'reload-24hz-normal',
              motion: 'normal',
              framePacing: { medianMs: 41.7 },
              battleEntries: aggregatedNormal.battleEntries,
            },
            {
              runLabel: 'reload-24hz-os-reduced',
              motion: 'os-reduced',
              framePacing: { medianMs: 41.7 },
              battleEntries: aggregatedOsClean.battleEntries,
            },
            {
              runLabel: 'reload-24hz-ui-reduced',
              motion: 'ui-reduced',
              framePacing: { medianMs: 41.7 },
              battleEntries: aggregatedUiClean.battleEntries,
            },
          ],
          'both',
        ),
      ).toEqual([]);

      // Genuinely post-cooldown Battle #3 (segmentBattleIndex: 2) drifting >150ms MUST still fail!
      const aggregatedOsDrifted = aggregateProbeTelemetry([
        makeSegment([makeEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 2050 })]),
        makeSegment([
          makeEntry({ battleIndex: 1, expectedTotalMs: 1020, entranceDurationMs: 2000 }),
          makeEntry({ battleIndex: 2, expectedTotalMs: 1020, entranceDurationMs: 1290 }),
        ]),
      ]);
      const postCooldownDriftErrors = validateBattleEntries(
        [
          {
            runLabel: 'reload-24hz-normal',
            motion: 'normal',
            framePacing: { medianMs: 41.7 },
            battleEntries: aggregatedNormal.battleEntries,
          },
          {
            runLabel: 'reload-24hz-os-reduced-drifted',
            motion: 'os-reduced',
            framePacing: { medianMs: 41.7 },
            battleEntries: aggregatedOsDrifted.battleEntries,
          },
        ],
        'both',
      );
      expect(postCooldownDriftErrors.some((e) => e.includes('drifted >150ms'))).toBe(true);

      // 2. Campaign --motion=both separates run1 presets from run2 presets (does NOT pool them!)
      // Here run1 has huge ui-reduced margin (1100 vs 850), while run2 has a real ui-reduced regression (1040 vs 1050).
      // Pooling run1+run2 would mask run2's regression (mean 1070 vs 950); separate validation catches run2!
      const separateCampaignErrors = validateCampaignCrossMotionBattleEntries(
        [
          {
            run1: {
              runLabel: 'campaign-normal-run1',
              motion: 'normal',
              battleEntries: [makeEntry({ medianMs: 16.67, expectedTotalMs: 1020, entranceDurationMs: 1100 })],
            },
            run2: {
              runLabel: 'campaign-normal-run2',
              motion: 'normal',
              battleEntries: [makeEntry({ medianMs: 16.67, expectedTotalMs: 1020, entranceDurationMs: 1040 })],
            },
          },
          {
            run1: {
              runLabel: 'campaign-ui-reduced-run1',
              motion: 'ui-reduced',
              battleEntries: [makeEntry({ medianMs: 16.67, expectedTotalMs: 840, entranceDurationMs: 850 })],
            },
            run2: {
              runLabel: 'campaign-ui-reduced-run2',
              motion: 'ui-reduced',
              battleEntries: [makeEntry({ medianMs: 16.67, expectedTotalMs: 840, entranceDurationMs: 1050 })],
            },
          },
        ],
        'both',
      );
      expect(separateCampaignErrors).toHaveLength(1);
      expect(separateCampaignErrors[0]).toContain('motion=both (run2):');
    });

    it('#14/#15/#16 enriches ReloadSegmentMetrics, records screenshotsEnabled on PlaythroughSummary, and carries framePacing on WalkBurstReport', () => {
      const segMetrics = toReloadSegmentMetrics({
        framePacing: {
          totalFrames: 320,
          medianMs: 16.67,
          effectiveHz: 60,
          maxFrameMs: 28.4,
          p95Ms: 18.2,
          p99Ms: 22.1,
          over20ms: 4,
          over33ms: 0,
          over50ms: 0,
          droppedFramesVsMedian: 1,
          maxExcessOverMedianMs: 11.73,
          bootFrames: 14,
          bootMaxFrameMs: 42.5,
        },
        longTasks: {
          supported: true,
          bootCount: 1,
          bootMaxMs: 65,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 1,
          maxDurationMs: 65,
        },
      });
      expect(segMetrics).toEqual({
        frames: 320,
        medianMs: 16.67,
        effectiveHz: 60,
        maxFrameMs: 28.4,
        p95Ms: 18.2,
        p99Ms: 22.1,
        over50ms: 0,
        droppedFramesVsMedian: 1,
        bootMaxFrameMs: 42.5,
        gameplayLongTasks: 0,
        bootLongTasks: 1,
        longTasksSupported: true,
      });

      // Behavioral formatter checks for #14 (integrity line), #15 (reloadSegments low-Hz tag), & #16 (walkBurst header)
      const integrityWithShots = formatPlaythroughIntegrityLine({
        errors: [{ source: 'console-error', message: 'boom', timestampMs: 1 }],
        warnings: [{ source: 'log-error', message: '404 favicon', timestampMs: 2 }],
        desyncErrors: ['floor mismatch'],
        battleChasePillLeaks: 2,
        battleCheckpointsChecked: 5,
        screenshotsEnabled: true,
        screenshots: ['a.png', 'b.png'],
      });
      expect(integrityWithShots).toContain('browserErrors=1');
      expect(integrityWithShots).toContain('desyncErrors=1');
      expect(integrityWithShots).toContain('chasePillLeaks=2/5');
      expect(integrityWithShots).toContain('screenshotsEnabled=true');
      expect(integrityWithShots).toContain('favicon404Warnings=1');
      expect(integrityWithShots).toContain('screenshots=2');

      const integrityNoShots = formatPlaythroughIntegrityLine({
        errors: [],
        warnings: [],
        desyncErrors: [],
        battleChasePillLeaks: 0,
        battleCheckpointsChecked: 4,
        screenshotsEnabled: false,
        screenshots: [],
      });
      expect(integrityNoShots).toContain('browserErrors=0');
      expect(integrityNoShots).toContain('desyncErrors=0');
      expect(integrityNoShots).toContain('chasePillLeaks=0/4');
      expect(integrityNoShots).toContain('screenshotsEnabled=false');
      expect(integrityNoShots).not.toContain('favicon404Warnings=');
      expect(integrityNoShots).not.toContain('screenshots=');

      const walkBurst60HzLine = formatWalkBurstHeaderLine({
        seed: 42,
        motion: 'normal',
        passed: true,
        corridorDir: 'right',
        corridorMaxTiles: 5,
        framePacing: {
          totalFrames: 60,
          medianMs: 16.67,
          effectiveHz: 60,
          maxFrameMs: 21.4,
          p95Ms: 18.2,
          p99Ms: 20.1,
          over20ms: 1,
          over33ms: 0,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 4.73,
          bootFrames: 5,
          bootMaxFrameMs: 32,
        },
        errors: [],
        desyncErrors: [],
      });
      expect(walkBurst60HzLine).toContain('rAF=60Hz (median=16.67ms, max=21.4ms)');
      expect(walkBurst60HzLine).not.toContain(LOW_HZ_NON_COMPARABLE_TAG);

      const walkBurst24HzLine = formatWalkBurstHeaderLine({
        seed: 42,
        motion: 'ui-reduced',
        passed: true,
        corridorDir: 'down',
        corridorMaxTiles: 4,
        framePacing: {
          totalFrames: 60,
          medianMs: 41.7,
          effectiveHz: 24,
          maxFrameMs: 46,
          p95Ms: 44,
          p99Ms: 45,
          over20ms: 60,
          over33ms: 60,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 4.3,
          bootFrames: 5,
          bootMaxFrameMs: 50,
        },
        errors: [],
        desyncErrors: [],
      });
      expect(walkBurst24HzLine).toContain(
        `rAF=24Hz (median=41.7ms, max=46ms) ${LOW_HZ_NON_COMPARABLE_TAG}`,
      );

      const seg24Hz = { ...segMetrics, medianMs: 41.7, effectiveHz: 24 };
      expect(formatReloadSegmentsLine({ preReload: segMetrics, postReload: segMetrics })).not.toContain(
        LOW_HZ_NON_COMPARABLE_TAG,
      );
      expect(formatReloadSegmentsLine({ preReload: seg24Hz, postReload: segMetrics })).toContain(
        LOW_HZ_NON_COMPARABLE_TAG,
      );
      expect(formatReloadSegmentsLine({ preReload: segMetrics, postReload: seg24Hz })).toContain(
        LOW_HZ_NON_COMPARABLE_TAG,
      );
      expect(formatReloadSegmentsLine({ preReload: seg24Hz, postReload: seg24Hz })).toContain(
        LOW_HZ_NON_COMPARABLE_TAG,
      );
    });

    it('[R45 & 4-Category Audit] unlocks probe promptly at expectedInputUnlockMs (< totalMs), handles preHudFrames=4 low-Hz, excludes single-battle low-Hz cooldown, detects segment Hz drift, guards vault/baseCamp DOM leaks & supports vault/F1-elite tactics', () => {
      // 1. Single-battle low-Hz cooldown exclusion (entries.length === 1 MUST NOT leak cooldown into --motion=both!)
      const singleLowHzErrors = validateBattleEntries(
        [
          {
            runLabel: 'gpu-24hz-single-normal',
            motion: 'normal',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              {
                battleIndex: 1,
                floor: 1,
                isBoss: false,
                speciesId: 'seal_stele',
                expectedTotalMs: 1020,
                expectedInputUnlockMs: 820,
                hudVisibleMs: 1850,
                entranceDurationMs: 2150,
                frameCount: 45,
                medianMs: 41.7,
                maxFrameMs: 44,
                p95FrameMs: 43,
                droppedFramesVsMedian: 0,
                maxExcessOverMedianMs: 2.3,
                framesOver20ms: 45,
                framesOver33ms: 45,
                framesOver50ms: 0,
                longTasksCount: 0,
                longTasksMaxMs: 0,
              },
            ],
          },
          {
            runLabel: 'gpu-24hz-single-os',
            motion: 'os-reduced',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              {
                battleIndex: 1,
                floor: 1,
                isBoss: false,
                speciesId: 'seal_stele',
                expectedTotalMs: 1020,
                expectedInputUnlockMs: 820,
                hudVisibleMs: 1500,
                entranceDurationMs: 1750,
                frameCount: 40,
                medianMs: 41.7,
                maxFrameMs: 44,
                p95FrameMs: 43,
                droppedFramesVsMedian: 0,
                maxExcessOverMedianMs: 2.3,
                framesOver20ms: 40,
                framesOver33ms: 40,
                framesOver50ms: 0,
                longTasksCount: 0,
                longTasksMaxMs: 0,
              },
            ],
          },
        ],
        'both',
      );
      expect(singleLowHzErrors).toEqual([]);

      // 2. Cross-reload effectiveHz drift detection in aggregateProbeTelemetry (>20% drift warns)
      const makeHzSeg = (hz: number, medianMs: number): ProbeTelemetrySegment => ({
        errors: [],
        warnings: [],
        framePacing: {
          totalFrames: 60,
          medianMs,
          effectiveHz: hz,
          maxFrameMs: medianMs,
          p95Ms: medianMs,
          p99Ms: medianMs,
          over20ms: medianMs > 20 ? 60 : 0,
          over33ms: medianMs > 33 ? 60 : 0,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 0,
          bootFrames: 5,
          bootMaxFrameMs: medianMs,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 0,
          maxDurationMs: 0,
        },
        battleEntries: [],
        rawFrames: {
          gameplayFrameDeltas: Array.from({ length: 60 }, () => medianMs),
          bootFrameDeltas: Array.from({ length: 5 }, () => medianMs),
        },
      });
      const drifted = aggregateProbeTelemetry([makeHzSeg(60, 16.67), makeHzSeg(24, 41.7)]);
      expect(drifted.segmentHzDriftPct).toBe(60);
      expect(drifted.segmentHzDriftWarning).toContain('60Hz vs 24Hz');
      const stable = aggregateProbeTelemetry([makeHzSeg(60, 16.67), makeHzSeg(58, 17.24)]);
      expect(stable.segmentHzDriftWarning).toBeUndefined();

      // 3. Probe R45 instant-unlock (expectedInputUnlockMs=340 vs expectedTotalMs=840) + preHudFrames=4 low-Hz detection
      let nowMs = 100;
      let rafCb: ((ts: number) => void) | null = null;
      const keydowns: Array<() => void> = [];
      const mutHook: { cb: (() => void) | null } = { cb: null };
      const bindingBarEl = { hidden: true, style: { opacity: '0' } };
      const fakeWindow: Record<string, unknown> = {
        addEventListener: (ev: string, fn: () => void) => {
          if (ev === 'keydown') keydowns.push(fn);
        },
        requestAnimationFrame: (cb: (ts: number) => void) => {
          rafCb = cb;
          return 1;
        },
      };
      const fakeDocument = {
        querySelector: (sel: string) => (sel === '.nc-binding-bar' ? bindingBarEl : null),
      };
      const fakePerformance = { now: () => nowMs };
      class FakeMutObs {
        constructor(cb: () => void) {
          mutHook.cb = cb;
        }
        observe(): void {}
        disconnect(): void {}
      }
      const initProbe = new Function(
        'window',
        'document',
        'performance',
        'PerformanceObserver',
        'MutationObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      ) as (
        w: Record<string, unknown>,
        d: typeof fakeDocument,
        p: typeof fakePerformance,
        po: undefined,
        mo: typeof FakeMutObs,
        ctx2d: undefined,
      ) => void;
      initProbe(fakeWindow, fakeDocument, fakePerformance, undefined, FakeMutObs, undefined);
      const probe = fakeWindow.__ncPlaytestProbe as Record<string, (...args: unknown[]) => unknown>;
      const tick = (t: number): void => {
        nowMs = t;
        const cb = rafCb;
        rafCb = null;
        cb?.(t);
      };
      tick(100);
      probe.markGameplayReady!();
      // 3a. Real R45/R46-B ui-reduced instant-unlock (840 / exactHudThresholdMs=340 / expectedInputUnlockMs=340)
      const uiTimings = resolveBattleEntranceTimings('ui-reduced', false);
      probe.beginBattleEntry!(uiTimings.expectedTotalMs, uiTimings.exactHudThresholdMs, {
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedInputUnlockMs: uiTimings.expectedInputUnlockMs,
      });
      nowMs = 200;
      for (const fn of keydowns) fn();
      // 20 clean 60Hz frames (~333.4ms) -> clearing opacity while pointerEvents='none' MUST stay locked (R46-B)!
      for (let i = 1; i <= 20; i += 1) {
        tick(200 + i * 16.67);
      }
      bindingBarEl.hidden = false;
      bindingBarEl.style.opacity = '';
      (bindingBarEl.style as Record<string, string>).pointerEvents = 'none';
      mutHook.cb?.();
      expect((probe.getBattleEntryStatus!() as BattleEntryStatus).hudVisible).toBe(false);
      // Clearing BOTH opacity and pointerEvents at ~350ms marks hudVisible=true; 3 frames (~50ms >= 36ms buffer) unlocks << 840ms!
      tick(200 + 21 * 16.67);
      (bindingBarEl.style as Record<string, string>).pointerEvents = '';
      mutHook.cb?.();
      const uiStatusAtHud = probe.getBattleEntryStatus!() as BattleEntryStatus;
      expect(uiStatusAtHud.hudVisible).toBe(true);
      expect(uiStatusAtHud.expectedInputUnlockMs).toBe(uiTimings.expectedInputUnlockMs);
      expect(uiStatusAtHud.readyForInput).toBe(false);
      for (let i = 22; i <= 24; i += 1) {
        tick(200 + i * 16.67);
      }
      expect((probe.getBattleEntryStatus!() as BattleEntryStatus).readyForInput).toBe(true);
      const r45Metric = probe.endBattleEntry!() as BattleEntryMetric;
      expect(r45Metric.expectedInputUnlockMs).toBe(uiTimings.expectedInputUnlockMs);
      expect(r45Metric.expectedTotalMs).toBe(uiTimings.expectedTotalMs);
      expect(r45Metric.entranceDurationMs).toBeLessThan(450);

      // 3b. Non-tautological preHudFrames === 4 low-Hz divergence guard:
      // With total=250, exactHudThresholdMs=160, expectedInputUnlockMs=210 (remaining=50, buffer=36 -> 86ms):
      // 4 pre-HUD frames of 60ms give clampedElapsedBeforeHudMs = 4*50 = 200 > 160 (40ms overshoot if isLowHz=false!).
      // - Under buggy preHudFrames >= 6 (isLowHz=false): effectiveRemaining=10, postCap=50 -> Frame 1 (50 >= 46) unlocks EARLY!
      // - Under fixed preHudFrames >= 4 (isLowHz=true): effectiveRemaining=50, postCap=160/4=40 -> Frame 1 (40 < 86) & Frame 2 (80 < 86) stay FALSE, Frame 3 (120 >= 86) unlocks!
      bindingBarEl.hidden = true;
      bindingBarEl.style.opacity = '0';
      probe.beginBattleEntry!(250, 160, {
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedInputUnlockMs: 210,
      });
      nowMs = 1000;
      for (const fn of keydowns) fn();
      for (let i = 1; i <= 4; i += 1) {
        tick(1000 + i * 60);
      }
      bindingBarEl.hidden = false;
      bindingBarEl.style.opacity = '';
      mutHook.cb?.();
      tick(1000 + 5 * 60); // post-HUD frame 1: +40ms < 86ms (fails if isLowHz=false!)
      expect((probe.getBattleEntryStatus!() as BattleEntryStatus).readyForInput).toBe(false);
      tick(1000 + 6 * 60); // post-HUD frame 2: +80ms < 86ms
      expect((probe.getBattleEntryStatus!() as BattleEntryStatus).readyForInput).toBe(false);
      tick(1000 + 7 * 60); // post-HUD frame 3: +120ms >= 86ms
      expect((probe.getBattleEntryStatus!() as BattleEntryStatus).readyForInput).toBe(true);
      probe.endBattleEntry!();

      // 4. Vault mode (`?vault=1`) strategy & DOM verification + baseCampOpen leak guard
      const vaultRun = createShadowRun(42, 5, { vaultMode: true });
      const firstVault = vaultRun.dungeon.vaults?.[0];
      expect(firstVault).toBeDefined();
      const pendingVaultState: RunState = {
        ...vaultRun,
        pendingVaultId: firstVault!.id,
      };
      const healthyVaultPlan = decideExploreAction(pendingVaultState, {
        stepsOnFloor: 1,
        battlesOnFloor: 0,
      });
      expect(healthyVaultPlan.keys).toEqual(['Digit1']);
      expect(healthyVaultPlan.simInput).toEqual({ type: 'choose_vault', choice: 'plunder' });

      const injuredVaultState: RunState = {
        ...pendingVaultState,
        party: {
          ...pendingVaultState.party,
          members: pendingVaultState.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 0 } : m,
          ),
        },
      };
      const cautiousVaultPlan = decideExploreAction(injuredVaultState, {
        stepsOnFloor: 1,
        battlesOnFloor: 0,
      });
      expect(cautiousVaultPlan.keys).toEqual(['Digit2']);
      expect(cautiousVaultPlan.simInput).toEqual({ type: 'choose_vault', choice: 'skim' });

      const cleanExploreDom: DomSnapshot = {
        ready: true,
        floorBadgeText: `第 ${vaultRun.floor}/${vaultRun.maxFloors} 层`,
        floor: vaultRun.floor,
        maxFloors: vaultRun.maxFloors,
        stepCount: vaultRun.stats.stepsTaken,
        relicCount: vaultRun.relics.length,
        relicIds: vaultRun.relics.map((r) => r.id),
        codexPactedCount: vaultRun.codex.pactedSpeciesCount,
        minimapHidden: false,
        playerX: vaultRun.dungeon.playerPos.x,
        playerY: vaultRun.dungeon.playerPos.y,
        motionBtnText: '动画：完整',
        motionBtnTitle: '当前：完整动画',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: false,
        bindingTargetName: '',
        bindingChancePct: null,
        conditionPillState: 'hidden',
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: false,
        sanctuaryOpen: false,
        vaultOpen: false,
        vaultOptionCount: 0,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: vaultRun.party.members.map((m, index) => ({
          index,
          empty: false,
          active: index === vaultRun.party.activeIndex,
          name: SPECIES_BY_ID.get(m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
      };
      expect(verifyDomMatchesShadow(cleanExploreDom, vaultRun)).toEqual([]);
      expect(
        verifyDomMatchesShadow({ ...cleanExploreDom, baseCampOpen: true }, vaultRun).some((e) =>
          e.includes('baseCampOverlay'),
        ),
      ).toBe(true);
      expect(
        verifyDomMatchesShadow({ ...cleanExploreDom, vaultOpen: false }, pendingVaultState).some(
          (e) => e.includes('vault modal mismatch'),
        ),
      ).toBe(true);
      expect(
        verifyDomMatchesShadow({ ...cleanExploreDom, vaultOpen: true, vaultOptionCount: 2 }, pendingVaultState),
      ).toEqual([]);
      expect(
        verifyDomMatchesShadow(
          { ...cleanExploreDom, vaultOpen: true, vaultOptionCount: 1 },
          pendingVaultState,
        ).some((e) => e.includes('vault option count mismatch')),
      ).toBe(true);

      // 4b. Non-tautological findFloor1WalkCorridor vault avoidance guard (P1-1):
      // Vertical branch 'up' (5 tiles: (5,5)->(5,0)) has an unopened vault at (5,0) (5 steps north);
      // without `pendingVaultId != null`, 'up' walks onto (5,0) with straightCount=5 -> score 305,
      // beating clean horizontal branch x=4..8 ('right', holdMaxTiles=4 -> score 301)!
      // With the fix, 'up' sets overshootHazard=true (score 60) -> selects clean horizontal 'right'!
      const vw = 12;
      const vh = 10;
      const vTiles: TileKind[] = new Array<TileKind>(vw * vh).fill('wall');
      for (let y = 0; y <= 5; y += 1) vTiles[y * vw + 5] = 'floor';
      for (let x = 4; x <= 8; x += 1) vTiles[5 * vw + x] = 'floor';
      const vaultCorridorFloor: DungeonFloor = {
        ...vaultRun.dungeon,
        width: vw,
        height: vh,
        tiles: vTiles,
        explored: new Array<boolean>(vw * vh).fill(true),
        visible: new Array<boolean>(vw * vh).fill(true),
        playerPos: { x: 5, y: 5 },
        stairsPos: { x: 8, y: 5 },
        stairsUnlocked: false,
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [{ id: 'vault_north_tip', pos: { x: 5, y: 0 }, opened: false, alertRadius: 6 }],
      };
      const vaultTileTestState: RunState = {
        ...vaultRun,
        vaultMode: true,
        dungeon: vaultCorridorFloor,
      };
      const corridorWithVault = findFloor1WalkCorridor(vaultTileTestState);
      expect(corridorWithVault).not.toBeNull();
      // Fails mathematically if strategy.ts omits `pendingVaultId != null` (since 'up' 305 > 'right' 301!)
      expect(['left', 'right']).toContain(corridorWithVault!.holdDir);
      const fullVaultReplayDirs = [
        ...corridorWithVault!.approachMoves,
        ...corridorWithVault!.singleStepMoves,
        ...Array.from({ length: corridorWithVault!.holdMaxTiles }, () => corridorWithVault!.holdDir),
      ];
      let simCursor = vaultTileTestState;
      for (const d of fullVaultReplayDirs) {
        simCursor = stepShadow(simCursor, { type: 'move', dir: d });
        expect(simCursor.pendingVaultId).toBeUndefined();
      }
      // Single-corridor map (y=0..5) with unopened vault at (5,2) (3 steps north):
      // With fix: max straightCount=2 < 3 -> returns null; without fix: straightCount=3 -> non-null!
      const singleBranchTiles: TileKind[] = new Array<TileKind>(vw * vh).fill('wall');
      for (let y = 0; y <= 5; y += 1) singleBranchTiles[y * vw + 5] = 'floor';
      expect(
        findFloor1WalkCorridor({
          ...vaultTileTestState,
          dungeon: {
            ...vaultCorridorFloor,
            tiles: singleBranchTiles,
            stairsPos: { x: 5, y: 0 },
            vaults: [{ id: 'vault_north_mid', pos: { x: 5, y: 2 }, opened: false, alertRadius: 6 }],
          },
        }),
      ).toBeNull();

      // 5. Tactical F1 elite retreat when carrying relic_night_lantern against a Fire-advantage 2-foe elite
      //    PLUS battle-phase vaultOpen / baseCampOpen leak checks!
      const lantern = CONTENT_PACK.relics.find((r) => r.id === 'relic_night_lantern');
      expect(lantern).toBeDefined();
      const baseBattle = makeBattleRunState({
        enemies: [
          makeEnemy('corrode_rust', 'f1_elite_front', 'front', { hp: 50, maxHp: 50 }),
          makeEnemy('ember_candle', 'f1_elite_back', 'back', { hp: 40, maxHp: 40 }),
        ],
      });
      const eliteEncounterId = baseBattle.dungeon.encounters[0]!.id;
      const f1EliteWithLantern: RunState = {
        ...baseBattle,
        floor: 1,
        relics: [{ id: lantern!.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
        dungeon: {
          ...baseBattle.dungeon,
          encounters: baseBattle.dungeon.encounters.map((e) =>
            e.id === eliteEncounterId ? { ...e, tier: 'elite' as const } : e,
          ),
        },
        battle: {
          ...baseBattle.battle!,
          encounterId: eliteEncounterId,
          isBoss: false,
        },
      };
      const battleDom = makeMatchingBattleDom(f1EliteWithLantern);
      expect(
        verifyDomMatchesShadow({ ...battleDom, vaultOpen: true }, f1EliteWithLantern).some((e) =>
          e.includes('unexpected vault modal'),
        ),
      ).toBe(true);
      expect(
        verifyDomMatchesShadow({ ...battleDom, baseCampOpen: true }, f1EliteWithLantern).some((e) =>
          e.includes('unexpected baseCampOverlay'),
        ),
      ).toBe(true);
      const elitePlan = decideBattleAction(f1EliteWithLantern, new BattleUiMirror());
      expect(elitePlan.keys).toEqual(['KeyF']);
      expect(elitePlan.simInput).toEqual({ type: 'flee' });
      expect(elitePlan.reason).toBe('flee_floor1_elite_tactical');

      // Anti-oscillation guard: once floorHostility >= 5 OR encountersAvoided > 0 (even with 0-cost
      // evade relic_shadow_compass keeping floorHostility === 0!), never loop-flee!
      const postFleeEliteState: RunState = { ...f1EliteWithLantern, floorHostility: 5 };
      expect(decideBattleAction(postFleeEliteState, new BattleUiMirror()).reason).not.toBe(
        'flee_floor1_elite_tactical',
      );
      const compass = CONTENT_PACK.relics.find((r) => r.id === 'relic_shadow_compass');
      expect(compass).toBeDefined();
      const postCompassFleeState: RunState = {
        ...f1EliteWithLantern,
        floorHostility: 0,
        relics: [
          ...f1EliteWithLantern.relics,
          { id: compass!.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        stats: { ...f1EliteWithLantern.stats, encountersAvoided: 1 },
      };
      expect(decideBattleAction(postCompassFleeState, new BattleUiMirror()).reason).not.toBe(
        'flee_floor1_elite_tactical',
      );

      // Mirror explore guard: with floorHostility=0 & encountersAvoided=1 (relic_shadow_compass flee),
      // cautiousShrineOnFloor1 MUST skip an elite-blocked shrine instead of walking back into the elite!
      const sw = 9;
      const sh = 5;
      const shrineTiles: TileKind[] = new Array<TileKind>(sw * sh).fill('wall');
      for (let x = 1; x <= 7; x += 1) shrineTiles[2 * sw + x] = 'floor';
      const eliteShrineExploreState: RunState = {
        ...vaultRun,
        floor: 1,
        floorHostility: 0,
        relics: [{ id: compass!.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
        stats: { ...vaultRun.stats, encountersAvoided: 1 },
        dungeon: {
          ...vaultRun.dungeon,
          width: sw,
          height: sh,
          tiles: shrineTiles,
          explored: new Array<boolean>(sw * sh).fill(true),
          visible: new Array<boolean>(sw * sh).fill(true),
          playerPos: { x: 4, y: 2 },
          stairsPos: { x: 1, y: 2 },
          stairsUnlocked: true,
          shrines: [{ id: 'shrine_east', pos: { x: 7, y: 2 }, claimed: false }],
          sanctuaries: [],
          vaults: [],
          encounters: [
            {
              id: 'enc_f1_elite_blocker',
              speciesId: 'corrode_rust',
              pos: { x: 6, y: 2 },
              aiState: 'idle',
              aggroRadius: 0,
              tier: 'elite',
              resolved: false,
            },
          ],
        },
      };
      const postCompassExplorePlan = decideExploreAction(eliteShrineExploreState, {
        stepsOnFloor: 5,
        battlesOnFloor: 1,
      });
      // Must NOT walk east into elite-blocked shrine; must head west toward unlocked stairs!
      expect(postCompassExplorePlan.reason).toBe('seek_stairs');
      expect(postCompassExplorePlan.simInput).toEqual({ type: 'move', dir: 'left' });

      // formatReloadSegmentsLine renders segmentHzDriftPct & segmentHzDriftWarning cleanly
      const seg60ForDrift = toReloadSegmentMetrics(makeHzSeg(60, 16.67));
      const seg24ForDrift = toReloadSegmentMetrics(makeHzSeg(24, 41.7));
      const driftedLine = formatReloadSegmentsLine(
        { preReload: seg60ForDrift, postReload: seg24ForDrift },
        { segmentHzDriftPct: 60, segmentHzDriftWarning: 'Cross-reload effectiveHz drifted 60%' },
      );
      expect(driftedLine).toContain('hzDrift=60%');
      expect(driftedLine).toContain('WARNING: Cross-reload effectiveHz drifted 60%');
    });

    it('#19 supports --trap (?trap=1) pathing, corridor trap-hazard exclusion, and live anti-spoiler floor telemetry checks', () => {
      // 1. createShadowRun({ trapMode: true }) enables trapMode & spawns corridor traps
      const trapRun = createShadowRun(42, 5, { trapMode: true, vaultMode: true });
      expect(trapRun.trapMode).toBe(true);
      expect(trapRun.vaultMode).toBe(true);
      expect((trapRun.dungeon.traps ?? []).length).toBeGreaterThan(0);

      // 2. Injured party detours around visible active shortcut trap; healthy party takes the shortcut
      const tw = 9;
      const th = 5;
      const tTiles: TileKind[] = new Array<TileKind>(tw * th).fill('wall');
      // Shortcut row y=2: x=1..5 (4 steps from (1,2) to (5,2)) with active visible trap at (3,2)
      for (let x = 1; x <= 5; x += 1) tTiles[2 * tw + x] = 'floor';
      // Safe bypass loop: (1,2)->(1,1)->(2,1)->(3,1)->(4,1)->(5,1)->(5,2) (6 steps, +2 detour)
      for (let x = 1; x <= 5; x += 1) tTiles[1 * tw + x] = 'floor';
      const trapChoiceFloor: DungeonFloor = {
        ...trapRun.dungeon,
        width: tw,
        height: th,
        tiles: tTiles,
        explored: new Array<boolean>(tw * th).fill(true),
        visible: new Array<boolean>(tw * th).fill(true),
        playerPos: { x: 1, y: 2 },
        stairsPos: { x: 5, y: 2 },
        stairsUnlocked: true,
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        traps: [
          {
            id: 'trap_shortcut_mid',
            pos: { x: 3, y: 2 },
            kind: 'corrode_snare',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      };
      const healthyTrapState: RunState = {
        ...trapRun,
        floor: 2,
        trapMode: true,
        dungeon: trapChoiceFloor,
      };
      // Healthy party takes shortest path east toward (3,2) shortcut trap
      const healthyPlan = decideExploreAction(healthyTrapState, { stepsOnFloor: 1, battlesOnFloor: 1 });
      expect(healthyPlan.simInput).toEqual({ type: 'move', dir: 'right' });

      // Injured party (1 fainted member) detours north around the visible trap!
      const injuredTrapState: RunState = {
        ...healthyTrapState,
        party: {
          ...healthyTrapState.party,
          members: healthyTrapState.party.members.map((m, idx) =>
            idx === 1 ? { ...m, hp: 0 } : m,
          ),
        },
      };
      const injuredPlan = decideExploreAction(injuredTrapState, { stepsOnFloor: 1, battlesOnFloor: 1 });
      expect(injuredPlan.simInput).toEqual({ type: 'move', dir: 'up' });

      // 3. Non-tautological findFloor1WalkCorridor trap exclusion (discriminating Map 1 + Map 2):
      // Vertical branch 'up' (5 tiles: (5,5)->(5,0)) has an active trap at (5,0) (5 steps north):
      // without trap_triggered hazard guard, 'up' scores 305 > clean horizontal 'right' (301).
      const vw = 12;
      const vh = 10;
      const trapCorrTiles: TileKind[] = new Array<TileKind>(vw * vh).fill('wall');
      for (let y = 0; y <= 5; y += 1) trapCorrTiles[y * vw + 5] = 'floor';
      for (let x = 4; x <= 8; x += 1) trapCorrTiles[5 * vw + x] = 'floor';
      const trapCorrFloor: DungeonFloor = {
        ...trapRun.dungeon,
        width: vw,
        height: vh,
        tiles: trapCorrTiles,
        explored: new Array<boolean>(vw * vh).fill(true),
        visible: new Array<boolean>(vw * vh).fill(true),
        playerPos: { x: 5, y: 5 },
        stairsPos: { x: 8, y: 5 },
        stairsUnlocked: false,
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        traps: [
          {
            id: 'trap_north_tip',
            pos: { x: 5, y: 0 },
            kind: 'ember_vent',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      };
      const trapCorrState: RunState = { ...trapRun, trapMode: true, dungeon: trapCorrFloor };
      const pickedCorridor = findFloor1WalkCorridor(trapCorrState);
      expect(pickedCorridor).not.toBeNull();
      expect(['left', 'right']).toContain(pickedCorridor!.holdDir);

      // Single-branch map with active trap at (5,2) (3 steps north): must return null (max safe = 2 < 3)
      const singleTrapTiles: TileKind[] = new Array<TileKind>(vw * vh).fill('wall');
      for (let y = 0; y <= 5; y += 1) singleTrapTiles[y * vw + 5] = 'floor';
      expect(
        findFloor1WalkCorridor({
          ...trapCorrState,
          dungeon: {
            ...trapCorrFloor,
            tiles: singleTrapTiles,
            stairsPos: { x: 5, y: 0 },
            traps: [
              {
                id: 'trap_north_mid',
                pos: { x: 5, y: 2 },
                kind: 'ember_vent',
                triggered: false,
                disarmed: false,
                visible: true,
              },
            ],
          },
        }),
      ).toBeNull();

      // 4. verifyDomMatchesShadow anti-spoiler floor telemetry checks (vault & trap counts)
      const exploredPartial = new Array<boolean>(tw * th).fill(false);
      exploredPartial[2 * tw + 1] = true; // player tile explored
      exploredPartial[2 * tw + 2] = true; // vault #1 explored (unopened -> counted)
      exploredPartial[2 * tw + 3] = true; // trap #1 explored (visible, active -> counted)
      // trap #2 at (4,2) is UNEXPLORED -> MUST NOT be counted!
      // vault #1 at (2,2) is explored & unopened -> counted; vault #2 at (5,2) is UNEXPLORED -> NOT counted!
      const telemetryState: RunState = {
        ...healthyTrapState,
        vaultMode: true,
        dungeon: {
          ...trapChoiceFloor,
          explored: exploredPartial,
          vaults: [
            { id: 'v_explored', pos: { x: 2, y: 2 }, opened: false, alertRadius: 6 },
            { id: 'v_fog', pos: { x: 5, y: 2 }, opened: false, alertRadius: 6 },
          ],
          traps: [
            {
              id: 't_explored',
              pos: { x: 3, y: 2 },
              kind: 'spike_plate',
              triggered: false,
              disarmed: false,
              visible: true,
            },
            {
              id: 't_fog',
              pos: { x: 4, y: 2 },
              kind: 'corrode_snare',
              triggered: false,
              disarmed: false,
              visible: true,
            },
            {
              id: 't_hidden_explored',
              pos: { x: 1, y: 2 },
              kind: 'ember_vent',
              triggered: false,
              disarmed: false,
              visible: false,
            },
          ],
        },
      };
      const baseTelDom: DomSnapshot = {
        ready: true,
        floorBadgeText: `第 ${telemetryState.floor}/${telemetryState.maxFloors} 层`,
        floor: telemetryState.floor,
        maxFloors: telemetryState.maxFloors,
        stepCount: telemetryState.stats.stepsTaken,
        relicCount: telemetryState.relics.length,
        relicIds: telemetryState.relics.map((r) => r.id),
        codexPactedCount: telemetryState.codex.pactedSpeciesCount,
        minimapHidden: false,
        floorTelemetryVisible: true,
        floorTelemetryVaultCount: 1,
        floorTelemetryTrapCount: 1,
        playerX: 1,
        playerY: 2,
        motionBtnText: '动画：完整',
        motionBtnTitle: '当前：完整动画',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: false,
        bindingTargetName: '',
        bindingChancePct: null,
        conditionPillState: 'hidden',
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: false,
        sanctuaryOpen: false,
        vaultOpen: false,
        vaultOptionCount: 0,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: telemetryState.party.members.map((m, index) => ({
          index,
          empty: false,
          active: index === telemetryState.party.activeIndex,
          name: SPECIES_BY_ID.get(m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
      };
      expect(verifyDomMatchesShadow(baseTelDom, telemetryState)).toEqual([]);
      // Spoiling fog-hidden trap (DOM reports 2 instead of 1) must be caught!
      expect(
        verifyDomMatchesShadow({ ...baseTelDom, floorTelemetryTrapCount: 2 }, telemetryState).some(
          (e) => e.includes('floor telemetry trap count mismatch'),
        ),
      ).toBe(true);
      // Spoiling fog-hidden vault (DOM reports 2 instead of 1) must be caught!
      expect(
        verifyDomMatchesShadow({ ...baseTelDom, floorTelemetryVaultCount: 2 }, telemetryState).some(
          (e) => e.includes('floor telemetry vault count mismatch'),
        ),
      ).toBe(true);
      // Hidden telemetry bar in explore must be caught!
      expect(
        verifyDomMatchesShadow({ ...baseTelDom, floorTelemetryVisible: false }, telemetryState).some(
          (e) => e.includes('.nc-floor-telemetry visible during explore'),
        ),
      ).toBe(true);
      // Visible telemetry bar during battle (e.g. if reparented outside hidden minimap) must be caught!
      const battleRunForTel = makeBattleRunState({
        enemies: [makeEnemy('seal_stele', 'tel_e0', 'front')],
      });
      const battleDomForTel = makeMatchingBattleDom(battleRunForTel);
      expect(
        verifyDomMatchesShadow({ ...battleDomForTel, floorTelemetryVisible: true }, battleRunForTel).some(
          (e) => e.includes('unexpected .nc-floor-telemetry visible during battle'),
        ),
      ).toBe(true);

      // 5. PASSIVE_PROBE_SCRIPT readDom() parses .nc-floor-telemetry vault/trap chips & ancestor [hidden]
      const makeChip = (text: string) => ({ textContent: text });
      let minimapIsHidden = false;
      let telemetryIsHidden = false;
      let telemetryParentHidden = false;
      const telemetryEl = {
        get hidden() {
          return telemetryIsHidden;
        },
        closest(sel: string) {
          return sel === '[hidden]' && telemetryParentHidden ? { hidden: true } : null;
        },
        querySelector(sel: string) {
          if (sel === '.nc-floor-chip--vault') return makeChip('宝库2');
          if (sel === '.nc-floor-chip--trap') return makeChip('机关3');
          return null;
        },
      };
      const fakeProbeDoc = {
        querySelector(sel: string) {
          if (sel === '.nc-floor-badge') return { textContent: '第 1/5 层' };
          if (sel === '.nc-minimap-panel') return { hidden: minimapIsHidden };
          if (sel === '.nc-floor-telemetry') return telemetryEl;
          return null;
        },
        querySelectorAll() {
          return [];
        },
      };
      const fakeProbeWin: Record<string, unknown> = {
        addEventListener() {},
        requestAnimationFrame() {
          return 1;
        },
        matchMedia: () => ({ matches: false }),
      };
      const initProbeReadDom = new Function(
        'window',
        'document',
        'performance',
        'PerformanceObserver',
        'MutationObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      ) as (
        w: Record<string, unknown>,
        d: typeof fakeProbeDoc,
        p: { now(): number },
        po: undefined,
        mo: undefined,
        ctx2d: undefined,
      ) => void;
      initProbeReadDom(fakeProbeWin, fakeProbeDoc, { now: () => 0 }, undefined, undefined, undefined);
      const readDomFn = (
        fakeProbeWin.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot }
      ).readDom;
      const parsedExplore = readDomFn();
      expect(parsedExplore.floorTelemetryVisible).toBe(true);
      expect(parsedExplore.floorTelemetryVaultCount).toBe(2);
      expect(parsedExplore.floorTelemetryTrapCount).toBe(3);

      // Even if minimap is hidden, if telemetry was reparented outside hidden ancestors it still reports visible=true!
      minimapIsHidden = true;
      telemetryParentHidden = false;
      expect(readDomFn().floorTelemetryVisible).toBe(true);

      // Once an ancestor carries [hidden], floorTelemetryVisible drops to false and chip counts drop to 0
      telemetryParentHidden = true;
      const parsedHiddenAncestor = readDomFn();
      expect(parsedHiddenAncestor.floorTelemetryVisible).toBe(false);
      expect(parsedHiddenAncestor.floorTelemetryVaultCount).toBe(0);
      expect(parsedHiddenAncestor.floorTelemetryTrapCount).toBe(0);
    });

    it('#20 [Quality Retro Repro] prevents zero-damage shield stalemate loops, captures HUD-unlock frame stalls, enforces per-segment & cross-motion Hz comparability', () => {
      // Repro 1 (Cat-1 P1): Full-HP high-shield ember_hearth with 2 ember stacks MUST NOT loop zero-damage ember_hearth_wall!
      const hearth = makeEnemy('ember_hearth', 'ally_hearth', 'front', {
        hp: 146,
        maxHp: 146,
        shield: 68,
        charge: 1,
        statuses: [{ id: 'ember', stacks: 2, duration: 3 }],
      });
      const sootBench = makeEnemy('corrode_soot', 'ally_soot', 'back', {
        hp: 110,
        maxHp: 135,
      });
      const shrineFoe = makeEnemy('ember_shrine', 'foe_shrine', 'front', {
        hp: 45,
        maxHp: 45,
        shield: 7,
      });
      const baseHearthBattle = makeBattleRunState({
        enemies: [shrineFoe],
        turn: 4,
      });
      const hearthLoopState: RunState = {
        ...baseHearthBattle,
        party: {
          ...baseHearthBattle.party,
          activeIndex: 0,
          members: [hearth, sootBench],
        },
        codex: {
          ...baseHearthBattle.codex,
          entries: {
            ...baseHearthBattle.codex.entries,
            ember_shrine: {
              speciesId: 'ember_shrine',
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: [],
            },
          },
        },
      };
      const hearthPlan = decideBattleAction(hearthLoopState, new BattleUiMirror());
      expect(hearthPlan.reason).not.toContain('ember_hearth_wall');

      // Repro 1a (P1-1 transitive stalemate breaker): at turn >= 12, default starters (corrode_moss wood atk=14
      // vs Earth foe => eff=17.5, ember_candle fire atk=19 => eff=19.0, diff=1.5 < 3) MUST NOT oscillate A <-> B;
      // and when a strictly higher effective-offense bench ally exists (eff >= activeEff + 3), switching A -> B
      // MUST NOT bounce back B -> A on the subsequent turn!
      const earthFoe = makeEnemy('seal_stele', 'foe_earth_t12', 'front', { hp: 90, maxHp: 90 });
      const mossStarter = makeEnemy('corrode_moss', 'ally_moss_t12', 'front', { hp: 84, maxHp: 84 });
      const candleStarter = makeEnemy('ember_candle', 'ally_candle_t12', 'back', { hp: 84, maxHp: 84 });
      const noOscState: RunState = {
        ...makeBattleRunState({ enemies: [earthFoe], turn: 12 }),
        party: {
          ...baseHearthBattle.party,
          activeIndex: 0,
          members: [mossStarter, candleStarter],
        },
      };
      // corrode_moss (14*1.25=17.5) vs ember_candle (19*1.0=19.0): delta=1.5 < 3 -> must NOT switch-loop!
      expect(decideBattleAction(noOscState, new BattleUiMirror()).reason).not.toContain(
        'switch_stalemate_breaker',
      );
      // With a true high-offense bench striker (atk=26, neutral => eff=26 >= 17.5+3), switches moss -> striker,
      // then from striker active, NEVER bounces back to moss!
      const strikerBench = makeEnemy('ember_candle', 'ally_striker_t12', 'back', {
        hp: 84,
        maxHp: 84,
        atk: 26,
      });
      const breakStateA: RunState = {
        ...noOscState,
        party: { ...noOscState.party, activeIndex: 0, members: [mossStarter, strikerBench] },
      };
      const planAtoB = decideBattleAction(breakStateA, new BattleUiMirror());
      expect(planAtoB.reason).toBe('switch_stalemate_breaker_to_slot_2');
      const breakStateB: RunState = {
        ...breakStateA,
        party: { ...breakStateA.party, activeIndex: 1 },
      };
      expect(decideBattleAction(breakStateB, new BattleUiMirror()).reason).not.toContain(
        'switch_stalemate_breaker',
      );

      // Repro 1b (Cat-1 P1 / P1-3): Official seed=2025 --vault MUST terminate cleanly within run.ts's
      // 900-action cap with maxSingleBattleTurns <= 30 (catching any stalemate directly without brittle 2-step margin!)
      let sim2025 = createShadowRun(2025, 5, { vaultMode: true });
      const mirror2025 = new BattleUiMirror();
      let stepsOnFloor2025 = 0;
      let battlesOnFloor2025 = 0;
      let totalActions2025 = 0;
      let maxSingleBattleTurns2025 = 0;
      const recentPos2025: string[] = [];
      while (sim2025.phase !== 'victory' && sim2025.phase !== 'gameover' && totalActions2025 < 900) {
        const posKey = `${sim2025.floor}:${sim2025.dungeon.playerPos.x},${sim2025.dungeon.playerPos.y}`;
        const isOscillating = recentPos2025.filter((k) => k === posKey).length >= 2;
        const plan =
          sim2025.phase === 'battle'
            ? decideBattleAction(sim2025, mirror2025)
            : decideExploreAction(sim2025, {
                stepsOnFloor: stepsOnFloor2025,
                battlesOnFloor: battlesOnFloor2025,
                avoidEncounters: !isOscillating,
              });
        const prev = sim2025;
        sim2025 = stepShadow(sim2025, plan.simInput);
        if (sim2025.phase === 'explore' && plan.simInput.type === 'move') {
          recentPos2025.push(`${sim2025.floor}:${sim2025.dungeon.playerPos.x},${sim2025.dungeon.playerPos.y}`);
          if (recentPos2025.length > 8) recentPos2025.shift();
        }
        if (sim2025.floor > prev.floor) {
          recentPos2025.length = 0;
        }
        totalActions2025 += 1;
        if (sim2025.battle !== null && sim2025.battle.turn > maxSingleBattleTurns2025) {
          maxSingleBattleTurns2025 = sim2025.battle.turn;
        }
        if (prev.phase !== 'battle' && sim2025.phase === 'battle') {
          battlesOnFloor2025 += 1;
          mirror2025.reset();
        } else if (prev.phase === 'battle' && sim2025.phase !== 'battle') {
          mirror2025.reset();
        }
        if (sim2025.floor > prev.floor) {
          stepsOnFloor2025 = 0;
          battlesOnFloor2025 = 0;
        } else if (sim2025.phase === 'explore' && plan.simInput.type === 'move') {
          stepsOnFloor2025 += 1;
        }
      }
      expect(['victory', 'gameover']).toContain(sim2025.phase);
      expect(maxSingleBattleTurns2025).toBeLessThanOrEqual(30);

      // Repro 2 (Cat-2 P1 + Cat-3 P1 + P1-5): Probe MUST capture a 120ms paint/composite stall AND
      // LongTask on the HUD-unlock frame even when remainingAfterHudMs === 0, keep readyForInput=false
      // while awaitFinalHudFrame=true, attribute LongTasks on early endBattleEntry, and clear on pause!
      let nowMs = 0;
      let rafCb: ((t: number) => void) | null = null;
      const keydowns: Array<() => void> = [];
      const mutHook: { cb: (() => void) | null } = { cb: null };
      const perfObsHook: {
        cb:
          | ((list: { getEntries: () => Array<{ startTime: number; duration: number; name: string }> }) => void)
          | null;
      } = { cb: null };
      class FakePerfObs {
        constructor(cb: NonNullable<typeof perfObsHook.cb>) {
          perfObsHook.cb = cb;
        }
        observe() {}
      }
      const bindingBarEl = {
        hidden: true,
        style: { opacity: '0', pointerEvents: 'none' },
      };
      const fakeDoc = {
        querySelector(sel: string) {
          if (sel === '.nc-binding-bar') return bindingBarEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      class FakeMutObs {
        constructor(cb: () => void) {
          mutHook.cb = cb;
        }
        observe() {}
        disconnect() {}
      }
      const fakeWin: Record<string, unknown> = {
        addEventListener(t: string, fn: () => void) {
          if (t === 'keydown') keydowns.push(fn);
        },
        requestAnimationFrame(cb: (t: number) => void) {
          rafCb = cb;
          return 1;
        },
        matchMedia: () => ({ matches: false }),
      };
      const initProbe = new Function(
        'window',
        'document',
        'performance',
        'PerformanceObserver',
        'MutationObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      ) as (
        w: Record<string, unknown>,
        d: typeof fakeDoc,
        p: { now(): number },
        po: typeof FakePerfObs,
        mo: typeof FakeMutObs,
        ctx2d: undefined,
      ) => void;
      initProbe(fakeWin, fakeDoc, { now: () => nowMs }, FakePerfObs, FakeMutObs, undefined);
      const probe = fakeWin.__ncPlaytestProbe as Record<string, (...args: unknown[]) => unknown>;
      const tick = (t: number): void => {
        nowMs = t;
        const cb = rafCb;
        rafCb = null;
        cb?.(t);
      };
      tick(100);
      probe.markGameplayReady!();
      const uiTimings = resolveBattleEntranceTimings('ui-reduced', false);
      probe.beginBattleEntry!(uiTimings.expectedTotalMs, uiTimings.exactHudThresholdMs, {
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedInputUnlockMs: uiTimings.expectedInputUnlockMs,
      });
      nowMs = 200;
      for (const fn of keydowns) fn();
      for (let i = 1; i <= 21; i += 1) {
        tick(200 + i * 16.67);
      }
      // Phaser clears opacity & pointerEvents on frame 21; MutationObserver fires BEFORE frame 21 finishes painting!
      const tHudUnlock = 200 + 21 * 16.67;
      bindingBarEl.hidden = false;
      bindingBarEl.style.opacity = '';
      bindingBarEl.style.pointerEvents = '';
      mutHook.cb?.();
      expect((probe.getBattleEntryStatus!() as BattleEntryStatus).readyForInput).toBe(false);
      // LongTask + 120ms paint/composite stall on the HUD-unlock frame!
      perfObsHook.cb?.({ getEntries: () => [{ startTime: tHudUnlock + 5, duration: 90, name: 'self' }] });
      tick(tHudUnlock + 120);
      tick(tHudUnlock + 120 + 16.67);
      const unlockStallMetric = probe.endBattleEntry!() as BattleEntryMetric;
      expect(unlockStallMetric.maxFrameMs).toBeGreaterThanOrEqual(115);
      expect(unlockStallMetric.framesOver50ms).toBeGreaterThanOrEqual(1);
      expect(unlockStallMetric.longTasksCount).toBe(1);

      // P1-5a: Early endBattleEntry() while awaitFinalHudFrame=true MUST use endTs (not pre-paint entranceFinishedTs)
      bindingBarEl.hidden = true;
      bindingBarEl.style.opacity = '0';
      bindingBarEl.style.pointerEvents = 'none';
      probe.beginBattleEntry!(uiTimings.expectedTotalMs, uiTimings.exactHudThresholdMs, {
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedInputUnlockMs: uiTimings.expectedInputUnlockMs,
      });
      nowMs = 2000;
      for (const fn of keydowns) fn();
      for (let i = 1; i <= 21; i += 1) tick(2000 + i * 16.67);
      const tEarly = 2000 + 21 * 16.67;
      bindingBarEl.hidden = false;
      bindingBarEl.style.opacity = '';
      bindingBarEl.style.pointerEvents = '';
      mutHook.cb?.();
      perfObsHook.cb?.({ getEntries: () => [{ startTime: tEarly + 10, duration: 70, name: 'self' }] });
      nowMs = tEarly + 90;
      const earlyEndMetric = probe.endBattleEntry!() as BattleEntryMetric;
      expect(earlyEndMetric.longTasksCount).toBe(1);

      // P1-5b: Pause/unpause while awaitFinalHudFrame=true MUST clear the latch without smearing post-resume dt!
      bindingBarEl.hidden = true;
      bindingBarEl.style.opacity = '0';
      bindingBarEl.style.pointerEvents = 'none';
      probe.beginBattleEntry!(uiTimings.expectedTotalMs, uiTimings.exactHudThresholdMs, {
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedInputUnlockMs: uiTimings.expectedInputUnlockMs,
      });
      nowMs = 4000;
      for (const fn of keydowns) fn();
      for (let i = 1; i <= 21; i += 1) tick(4000 + i * 16.67);
      const tPauseBase = 4000 + 21 * 16.67;
      bindingBarEl.hidden = false;
      bindingBarEl.style.opacity = '';
      bindingBarEl.style.pointerEvents = '';
      mutHook.cb?.();
      probe.pausePerfRecording!();
      tick(tPauseBase + 150); // paused frame clears awaitFinalHudFrame without recording 150ms dt
      probe.resumePerfRecording!();
      tick(tPauseBase + 150 + 16.67); // post-pause skipped frame
      tick(tPauseBase + 150 + 200); // unrelated later post-resume spike MUST NOT smear into battle entry!
      const pausedHudMetric = probe.endBattleEntry!() as BattleEntryMetric;
      expect(pausedHudMetric.maxFrameMs).toBeLessThan(25);
      expect(pausedHudMetric.framesOver50ms).toBe(0);

      // Repro 3 (Cat-3 P1): Cross-F5 60Hz pre-reload battle with 80ms stall MUST NOT be masked by 24Hz post-reload pooled median!
      const makeBattle = (overrides: Partial<BattleEntryMetric>): BattleEntryMetric => ({
        battleIndex: 1,
        floor: 1,
        isBoss: false,
        speciesId: 'seal_stele',
        expectedTotalMs: 1020,
        expectedInputUnlockMs: 820,
        hudVisibleMs: 825,
        entranceDurationMs: 825,
        frameCount: 50,
        medianMs: 16.7,
        maxFrameMs: 16.8,
        p95FrameMs: 16.8,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        framesOver20ms: 0,
        framesOver33ms: 0,
        framesOver50ms: 0,
        longTasksCount: 0,
        longTasksMaxMs: 0,
        ...overrides,
      });
      const pre60Seg: ProbeTelemetrySegment = {
        errors: [],
        warnings: [],
        framePacing: {
          totalFrames: 30,
          medianMs: 16.67,
          effectiveHz: 60,
          maxFrameMs: 80,
          p95Ms: 16.8,
          p99Ms: 80,
          over20ms: 1,
          over33ms: 1,
          over50ms: 1,
          droppedFramesVsMedian: 1,
          maxExcessOverMedianMs: 63.33,
          bootFrames: 5,
          bootMaxFrameMs: 40,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 0,
          maxDurationMs: 0,
        },
        battleEntries: [makeBattle({ battleIndex: 1, framesOver50ms: 1, maxFrameMs: 80 })],
        rawFrames: { gameplayFrameDeltas: Array.from({ length: 30 }, () => 16.67), bootFrameDeltas: [] },
      };
      const post24Seg: ProbeTelemetrySegment = {
        errors: [],
        warnings: [],
        framePacing: {
          totalFrames: 300,
          medianMs: 41.7,
          effectiveHz: 24,
          maxFrameMs: 42.1,
          p95Ms: 42,
          p99Ms: 42.1,
          over20ms: 300,
          over33ms: 300,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 0.4,
          bootFrames: 5,
          bootMaxFrameMs: 45,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 0,
          maxDurationMs: 0,
        },
        battleEntries: [makeBattle({ battleIndex: 1, medianMs: 41.7, maxFrameMs: 42.1, entranceDurationMs: 870 })],
        rawFrames: { gameplayFrameDeltas: Array.from({ length: 300 }, () => 41.7), bootFrameDeltas: [] },
      };
      const mixedAgg = aggregateProbeTelemetry([pre60Seg, post24Seg]);
      const mixedErrors = validateBattleEntries(
        [
          {
            runLabel: 'mixed-60-24',
            motion: 'normal',
            framePacing: mixedAgg.framePacing, // pooled medianMs = 41.7 (24Hz)!
            battleEntries: mixedAgg.battleEntries,
          },
        ],
        'normal',
      );
      expect(mixedErrors.some((e) => e.includes('battle #1') && e.includes('> 50ms'))).toBe(true);

      // Repro 4 (Cat-3 P1): --motion=both MUST reject comparing a 60Hz preset against a 24Hz preset!
      const crossHzBothErrors = validateBattleEntries(
        [
          {
            runLabel: 'normal-60hz',
            motion: 'normal',
            framePacing: { medianMs: 16.7 },
            battleEntries: [makeBattle({ battleIndex: 2, segmentBattleIndex: 2, entranceDurationMs: 825 })],
          },
          {
            runLabel: 'os-24hz',
            motion: 'os-reduced',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              makeBattle({
                battleIndex: 2,
                segmentBattleIndex: 2,
                medianMs: 41.7,
                maxFrameMs: 42.1,
                entranceDurationMs: 871,
              }),
            ],
          },
        ],
        'both',
      );
      expect(crossHzBothErrors.some((e) => e.includes('motion=both:') && e.toLowerCase().includes('hz'))).toBe(true);

      // P1-4: Cooldown-only 24Hz preset omitting framePacing AND intra-preset 60Hz+24Hz dilution MUST both be rejected!
      const cooldownOnlyLowHzMismatch = validateBattleEntries(
        [
          {
            runLabel: 'normal-60hz',
            motion: 'normal',
            battleEntries: [makeBattle({ battleIndex: 2, segmentBattleIndex: 2, segmentMedianMs: 16.7 })],
          },
          {
            runLabel: 'ui-24hz-b1-only',
            motion: 'ui-reduced',
            battleEntries: [
              makeBattle({
                battleIndex: 1,
                segmentBattleIndex: 1,
                segmentMedianMs: 41.7,
                entranceDurationMs: 620,
              }),
            ],
          },
        ],
        'both',
      );
      expect(
        cooldownOnlyLowHzMismatch.some((e) => e.includes('motion=both:') && e.includes('cross-preset effectiveHz')),
      ).toBe(true);

      const intraPresetMixedErrors = validateBattleEntries(
        [
          {
            runLabel: 'normal-seedA-60hz',
            motion: 'normal',
            battleEntries: Array.from({ length: 8 }, (_, idx) =>
              makeBattle({ battleIndex: idx + 1, segmentBattleIndex: idx + 1, segmentMedianMs: 16.7 }),
            ),
          },
          {
            runLabel: 'normal-seedB-24hz',
            motion: 'normal',
            battleEntries: [
              makeBattle({ battleIndex: 1, segmentBattleIndex: 1, segmentMedianMs: 41.7, entranceDurationMs: 1080 }),
            ],
          },
          {
            runLabel: 'ui-60hz',
            motion: 'ui-reduced',
            battleEntries: [
              makeBattle({
                battleIndex: 2,
                segmentBattleIndex: 2,
                segmentMedianMs: 16.7,
                expectedTotalMs: 840,
                expectedInputUnlockMs: 340,
                entranceDurationMs: 345,
              }),
            ],
          },
        ],
        'both',
      );
      expect(
        intraPresetMixedErrors.some((e) => e.includes('motion=both:') && e.includes('intra-preset effectiveHz')),
      ).toBe(true);

      // Repro 5 (Cat-3 P1): resolveCampaignMeasuredHz inspects preReload/postReload segments so a 24Hz
      // pre-reload segment NEVER loses [LOW-HZ] tagging behind a 60Hz pooled median!
      const fakePre24 = toReloadSegmentMetrics(post24Seg);
      const fakePost60 = toReloadSegmentMetrics(pre60Seg);
      expect(
        resolveCampaignMeasuredHz(
          { framePacing: pre60Seg.framePacing },
          {
            framePacing: pre60Seg.framePacing,
            reloadSegments: { preReload: fakePre24, postReload: fakePost60 },
          },
        ),
      ).toBe(24);

      // Repro 6 (Cat-1 P2): resolveWalkHoldSafetyTimeoutMs keeps 1200ms at 60Hz and scales proportionally at low-Hz
      expect(resolveWalkHoldSafetyTimeoutMs(16.67)).toBe(1200);
      expect(resolveWalkHoldSafetyTimeoutMs(41.7)).toBeGreaterThanOrEqual(2900);
      expect(resolveWalkHoldSafetyTimeoutMs(50)).toBe(3599);
      expect(resolveWalkHoldSafetyTimeoutMs(60)).toBe(3600);
      expect(resolveWalkHoldSafetyTimeoutMs(100)).toBe(3600);
    }, 15_000);

    it('#21 supports --floor-theme (?floorTheme=1) shadow sync, 4F tidePhase lockstep, R49-B modal whisper guard & probe extraction', () => {
      // 1. Browser-default createShadowRun enables floorThemeMode (matching /), while explicit opt-out disables it
      const optOutShadow = createShadowRun(42, 5, { floorThemeMode: false });
      const themedShadow = createShadowRun(42, 5, { floorThemeMode: true });
      expect(optOutShadow.floorThemeMode).toBeUndefined();
      expect(optOutShadow.floorTheme).toBeUndefined();
      expect(themedShadow.floorThemeMode).toBe(true);
      expect(themedShadow.floorTheme?.ruleId).toBe('standard_lantern');

      // 2. verifyDomMatchesShadow enforces exact .nc-floor-chip--theme lockstep (on/off & ruleId/tidePhase)
      const makeExploreDomFor = (
        state: ReturnType<typeof createShadowRun>,
        overrides?: Partial<DomSnapshot>,
      ): DomSnapshot => ({
        ready: true,
        floorBadgeText: `第 ${state.floor}/${state.maxFloors} 层`,
        floor: state.floor,
        maxFloors: state.maxFloors,
        stepCount: state.stats.stepsTaken,
        relicCount: state.relics.length,
        relicIds: state.relics.map((r) => r.id),
        codexPactedCount: state.codex.pactedSpeciesCount,
        minimapHidden: false,
        floorTelemetryVisible: true,
        floorTelemetryVaultCount: (state.dungeon.vaults ?? []).filter(
          (v) => !v.opened && state.dungeon.explored[v.pos.y * state.dungeon.width + v.pos.x] === true,
        ).length,
        floorTelemetryTrapCount: (state.dungeon.traps ?? []).filter(
          (t) =>
            !t.triggered &&
            !t.disarmed &&
            state.dungeon.explored[t.pos.y * state.dungeon.width + t.pos.x] === true,
        ).length,
        floorThemeChipText: state.floorThemeMode === true ? '夜灯' : null,
        floorThemeRuleId: state.floorThemeMode === true ? (state.floorTheme?.ruleId ?? null) : null,
        floorThemeTidePhase: null,
        playerX: state.dungeon.playerPos.x,
        playerY: state.dungeon.playerPos.y,
        motionBtnText: '动画：完整',
        motionBtnTitle: '动画：完整',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: false,
        bindingTargetName: '',
        bindingChancePct: null,
        conditionPillState: 'hidden',
        pactHintVisible: false,
        pactHintText: '',
        whisperBarVisible: false,
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: state.pendingShrineOffer != null,
        sanctuaryOpen: state.pendingSanctuaryId != null,
        vaultOpen: state.pendingVaultId != null,
        vaultOptionCount: state.pendingVaultId != null ? 2 : 0,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: state.party.members.map((m, idx) => ({
          index: idx,
          empty: false,
          active: idx === state.party.activeIndex,
          name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
        ...overrides,
      });

      expect(verifyDomMatchesShadow(makeExploreDomFor(themedShadow), themedShadow)).toEqual([]);
      expect(verifyDomMatchesShadow(makeExploreDomFor(optOutShadow), optOutShadow)).toEqual([]);

      // Missing theme chip when floorThemeMode=true must fail
      const missingThemeErrs = verifyDomMatchesShadow(
        makeExploreDomFor(themedShadow, { floorThemeRuleId: null, floorThemeChipText: null }),
        themedShadow,
      );
      expect(missingThemeErrs.some((e) => e.includes('floor telemetry theme ruleId mismatch'))).toBe(true);

      // Leaked theme chip when floorThemeMode=false must fail
      const leakedThemeErrs = verifyDomMatchesShadow(
        makeExploreDomFor(optOutShadow, { floorThemeRuleId: 'standard_lantern', floorThemeChipText: '夜灯' }),
        optOutShadow,
      );
      expect(leakedThemeErrs.some((e) => e.includes('floor telemetry theme ruleId mismatch'))).toBe(true);

      // 4F corrode_tide tidePhase mismatch must fail
      const synthetic4fTide: RunState = {
        ...themedShadow,
        floor: 4,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 3,
          corrodeTide: { period: 4, turn: 3, phase: 'surge', floodedMask: [true] },
        },
      };
      expect(
        verifyDomMatchesShadow(
          makeExploreDomFor(synthetic4fTide, {
            floorThemeChipText: '蚀潮·涌',
            floorThemeRuleId: 'corrode_tide',
            floorThemeTidePhase: 'surge',
          }),
          synthetic4fTide,
        ),
      ).toEqual([]);
      const badTideErrs = verifyDomMatchesShadow(
        makeExploreDomFor(synthetic4fTide, {
          floorThemeChipText: '蚀潮·警',
          floorThemeRuleId: 'corrode_tide',
          floorThemeTidePhase: 'warning',
        }),
        synthetic4fTide,
      );
      expect(badTideErrs.some((e) => e.includes('floor telemetry tidePhase mismatch'))).toBe(true);

      // 3. R49-B P2 #2 guard: visible .nc-whisper-bar while a blocking explore modal is open MUST fail!
      const vaultModalShadow: RunState = {
        ...optOutShadow,
        vaultMode: true,
        pendingVaultId: 'vault-0',
        dungeon: {
          ...optOutShadow.dungeon,
          vaults: [
            { id: 'vault-0', pos: optOutShadow.dungeon.playerPos, opened: false, alertRadius: 3 },
          ],
        },
      };
      expect(
        verifyDomMatchesShadow(
          makeExploreDomFor(vaultModalShadow, { vaultOpen: true, vaultOptionCount: 2, whisperBarVisible: false }),
          vaultModalShadow,
        ),
      ).toEqual([]);
      const whisperLeakErrs = verifyDomMatchesShadow(
        makeExploreDomFor(vaultModalShadow, { vaultOpen: true, vaultOptionCount: 2, whisperBarVisible: true }),
        vaultModalShadow,
      );
      expect(whisperLeakErrs.some((e) => e.includes('.nc-whisper-bar hidden'))).toBe(true);

      // 4. serializeDomCheckpoint encodes theme/tide only when present (zero digest drift for opt-out runs)
      const defaultDigestLine = serializeDomCheckpoint('cp', makeExploreDomFor(optOutShadow));
      const themedDigestLine = serializeDomCheckpoint(
        'cp',
        makeExploreDomFor(synthetic4fTide, {
          floorThemeChipText: '蚀潮·涌',
          floorThemeRuleId: 'corrode_tide',
          floorThemeTidePhase: 'surge',
        }),
      );
      expect(defaultDigestLine).toContain('|ft=0:0|');
      expect(themedDigestLine).toContain('|ft=0:0:corrode_tide/surge|');

      // 5. PASSIVE_PROBE_SCRIPT readDom() extracts .nc-floor-chip--theme, .nc-pact-hint-strip & .nc-whisper-bar
      const fakeThemeEl = {
        hidden: false,
        textContent: '蚀潮·涌',
        dataset: { telemetryKind: 'theme', ruleId: 'corrode_tide', tidePhase: 'surge' },
        closest: () => null,
      };
      const fakeTelemetryEl = {
        hidden: false,
        closest: () => null,
        querySelector: (sel: string) => (sel === '.nc-floor-chip--theme' ? fakeThemeEl : null),
      };
      const fakePactHintEl = {
        hidden: false,
        textContent: '◇ 切火系压制破绽',
        closest: () => null,
      };
      const fakeWhisperEl = {
        hidden: false,
        closest: () => null,
      };
      const fakeBindingBar = { hidden: false };
      const fakeDoc = {
        querySelector: (sel: string) => {
          if (sel === '.nc-floor-badge') return { textContent: '第 4/5 层' };
          if (sel === '.nc-floor-telemetry') return fakeTelemetryEl;
          if (sel === '.nc-binding-bar') return fakeBindingBar;
          if (sel === '.nc-pact-hint-strip') return fakePactHintEl;
          if (sel === '.nc-whisper-bar') return fakeWhisperEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      const fakeWin: Record<string, unknown> = {
        requestAnimationFrame: () => 0,
        performance: { now: () => 100 },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
      };
      const fn = new Function('window', 'document', 'performance', 'MutationObserver', PASSIVE_PROBE_SCRIPT);
      fn(fakeWin, fakeDoc, fakeWin.performance, undefined);
      const probeApi = fakeWin.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot };
      const parsed = probeApi.readDom();
      expect(parsed.floorThemeChipText).toBe('蚀潮·涌');
      expect(parsed.floorThemeRuleId).toBe('corrode_tide');
      expect(parsed.floorThemeTidePhase).toBe('surge');
      expect(parsed.pactHintVisible).toBe(true);
      expect(parsed.pactHintText).toBe('◇ 切火系压制破绽');
      expect(parsed.whisperBarVisible).toBe(true);

      // Hidden ancestor checks (closest('[hidden]')) must suppress all 3 probes cleanly
      const hiddenParentDoc = {
        querySelector: (sel: string) => {
          if (sel === '.nc-floor-badge') return { textContent: '第 4/5 层' };
          if (sel === '.nc-floor-telemetry') {
            return {
              hidden: false,
              closest: (q: string) => (q === '[hidden]' ? { hidden: true } : null),
              querySelector: () => fakeThemeEl,
            };
          }
          if (sel === '.nc-binding-bar') return { hidden: false };
          if (sel === '.nc-pact-hint-strip') {
            return {
              hidden: false,
              textContent: '◇ 切火系压制破绽',
              closest: (q: string) => (q === '[hidden]' ? { hidden: true } : null),
            };
          }
          if (sel === '.nc-whisper-bar') {
            return {
              hidden: false,
              closest: (q: string) => (q === '[hidden]' ? { hidden: true } : null),
            };
          }
          return null;
        },
        querySelectorAll: () => [],
      };
      const fakeWin2: Record<string, unknown> = {
        requestAnimationFrame: () => 0,
        performance: { now: () => 100 },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
      };
      const fnStrict = new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      );
      fnStrict(fakeWin2, hiddenParentDoc, fakeWin2.performance, undefined, undefined, undefined);
      const hiddenParsed = (fakeWin2.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot }).readDom();
      expect(hiddenParsed.floorTelemetryVisible).toBe(false);
      expect(hiddenParsed.floorThemeRuleId).toBeNull();
      expect(hiddenParsed.pactHintVisible).toBe(false);
      expect(hiddenParsed.whisperBarVisible).toBe(false);

      // R49-B modal whisper leak checks also cover shrine & sanctuary modals
      const shrineModalShadow: RunState = {
        ...optOutShadow,
        pendingShrineOffer: { shrineId: 'shrine-0', relicIds: [CONTENT_PACK.relics[0]!.id] },
      };
      expect(
        verifyDomMatchesShadow(
          makeExploreDomFor(shrineModalShadow, { shrineOpen: true, whisperBarVisible: true }),
          shrineModalShadow,
        ).some((e) => e.includes('.nc-whisper-bar hidden')),
      ).toBe(true);
      const sanctModalShadow: RunState = {
        ...optOutShadow,
        sanctuaryMode: true,
        pendingSanctuaryId: 'sanct-0',
        dungeon: {
          ...optOutShadow.dungeon,
          sanctuaries: [{ id: 'sanct-0', pos: optOutShadow.dungeon.playerPos, used: false }],
        },
      };
      expect(
        verifyDomMatchesShadow(
          makeExploreDomFor(sanctModalShadow, { sanctuaryOpen: true, whisperBarVisible: true }),
          sanctModalShadow,
        ).some((e) => e.includes('.nc-whisper-bar hidden')),
      ).toBe(true);
    });

    it('#22 (Audit R2/R3 Cat-1): prevents WuXing-suicide pact switches, phantom floorHostility calm setup, 4F corrode_tide warning stepping & lethal-skill pact bonus', () => {
      // Deterministic base battle state used across synthetic negative + positive controls (zero seed fragility!)
      const baseRun = createShadowRun(42, 5);
      const firstEnc = baseRun.dungeon.encounters.find((e) => !e.resolved);
      expect(firstEnc).toBeDefined();
      const entered = stepShadow(
        {
          ...baseRun,
          dungeon: {
            ...baseRun.dungeon,
            playerPos: { x: firstEnc!.pos.x - 1, y: firstEnc!.pos.y },
          },
        },
        { type: 'move', dir: 'right' },
      );
      let battleRun = entered.phase === 'battle' ? entered : null;
      if (battleRun === null) {
        const dirs = [
          { dir: 'up' as const, dx: 0, dy: -1 },
          { dir: 'down' as const, dx: 0, dy: 1 },
          { dir: 'left' as const, dx: -1, dy: 0 },
          { dir: 'right' as const, dx: 1, dy: 0 },
        ];
        for (const d of dirs) {
          const px = firstEnc!.pos.x - d.dx;
          const py = firstEnc!.pos.y - d.dy;
          if (baseRun.dungeon.tiles[py * baseRun.dungeon.width + px] === 'wall') continue;
          const candidate = stepShadow(
            { ...baseRun, dungeon: { ...baseRun.dungeon, playerPos: { x: px, y: py } } },
            { type: 'move', dir: d.dir },
          );
          if (candidate.phase === 'battle') {
            battleRun = candidate;
            break;
          }
        }
      }
      expect(battleRun).not.toBeNull();
      expect(battleRun!.battle).not.toBeNull();

      const emptyCodex: RunState['codex'] = {
        ...battleRun!.codex,
        entries: {},
        pactedSpeciesCount: 0,
      };

      // Repro 1 (Audit R2/R3 2.3): Deterministic synthetic negative + positive control for WuXing-safe
      // switch_pact_setup: NEVER switch wood corrode_moss into metal corrode_rust + fire ember_candle,
      // while switching it into neutral/advantaged earth foes DOES trigger switch_pact_setup_to_slot_2!
      const rustFoe = makeEnemy('corrode_rust', 'foe-rust', 'front', {
        hp: 45,
        maxHp: 45,
        weakness: 0,
        hostility: 0,
      });
      const emberFoe = makeEnemy('ember_candle', 'foe-ember', 'back', {
        hp: 42,
        maxHp: 42,
        weakness: 0,
        hostility: 0,
      });
      const counterSwitchFixture: RunState = {
        ...battleRun!,
        codex: emptyCodex,
        party: {
          ...battleRun!.party,
          activeIndex: 0,
          members: [
            {
              ...battleRun!.party.members[0]!,
              hp: 70,
              maxHp: 70,
              affixes: [],
            },
            {
              ...battleRun!.party.members[1]!, // corrode_moss (wood, has uni_moss_dew)
              hp: 75,
              maxHp: 75,
              affixes: [],
            },
          ],
        },
        battle: {
          ...battleRun!.battle!,
          turn: 1,
          isBoss: false,
          enemies: [rustFoe, emberFoe],
          pactTargetUid: rustFoe.uid,
          pactFactors: {
            ...battleRun!.battle!.pactFactors,
            weakness: 0,
            hostility: 0,
            chanceBp: 2500,
            conditionMet: true,
          },
        },
      };
      const counterSwitchPlan = decideBattleAction(counterSwitchFixture, new BattleUiMirror());
      expect(counterSwitchPlan.reason).not.toBe('switch_pact_setup_to_slot_2');

      // Positive control: against an unbound Earth foe (wood advantage, zero Metal/Fire counter),
      // corrode_moss MUST trigger switch_pact_setup_to_slot_2!
      const earthFoe = makeEnemy('seal_stele', 'foe-earth', 'front', {
        hp: 55,
        maxHp: 55,
        weakness: 0,
        hostility: 0,
      });
      const safeSwitchFixture: RunState = {
        ...counterSwitchFixture,
        battle: {
          ...counterSwitchFixture.battle!,
          enemies: [earthFoe],
          pactTargetUid: earthFoe.uid,
        },
      };
      const safeSwitchPlan = decideBattleAction(safeSwitchFixture, new BattleUiMirror());
      expect(safeSwitchPlan.reason).toBe('switch_pact_setup_to_slot_2');

      // Repro 2 (Audit R2 1.1 / Audit R3 2.1 + 2.2): floorHostility = 25 with enemy.hostility = 0 MUST NOT
      // trigger phantom calm_hostility bench-switch OR active calm skill; identical fixture with REAL
      // enemy.hostility = 25 MUST trigger BOTH bench switch AND active calm skill (true red/green separator!).
      const lullabySkill = CONTENT_PACK.skills.find((sk) => sk.id === 'echo_lullaby');
      expect(lullabySkill).toBeDefined();
      const dmgSkill = CONTENT_PACK.skills.find(
        (sk) =>
          sk.trigger === 'active' &&
          sk.cost.type === 'none' &&
          (sk.element === 'water' || sk.element === 'metal' || sk.element === 'wood') &&
          (sk.effects ?? []).some((e) => e.kind === 'damage' && e.power >= 8 && e.power <= 13) &&
          !(sk.effects ?? []).some(
            (e) => e.kind === 'calm_hostility' || (e.kind === 'apply_status' && e.statusId === 'weakness'),
          ),
      );
      expect(dmgSkill).toBeDefined();

      // Use hp=20/45 (< 0.55) on water calmEnemy (neutral to both water dmgSkill & water echo_lullaby):
      // - dmgSkill scores ~104 (neutral basePower 100 + floor(power*0.45))
      // - echo_lullaby (at full ally HP & charge) scores 18 when usefulCalm=0 (<104 -> dmgSkill wins)
      //   vs 18 + 14*4 + 45 = 119 when usefulCalm=14 (>104 -> echo_lullaby wins!).
      const calmEnemy: CreatureInstance = {
        ...battleRun!.battle!.enemies[0]!,
        element: 'water',
        hp: 20,
        maxHp: 45,
        weakness: 4, // weakness saturated at 4 so ONLY hostility could trigger calm setup
        hostility: 0,
      };
      const calmFixture: RunState = {
        ...battleRun!,
        floorHostility: 25,
        codex: emptyCodex,
        party: {
          ...battleRun!.party,
          activeIndex: 0,
          members: [
            {
              ...battleRun!.party.members[0]!,
              hp: 90,
              maxHp: 90,
              charge: 3,
              maxCharge: 3,
              affixes: [],
              skillIds: [dmgSkill!.id],
            },
            {
              ...battleRun!.party.members[1]!,
              hp: 90,
              maxHp: 90,
              charge: 3,
              maxCharge: 3,
              affixes: [],
              element: calmEnemy.element,
              skillIds: [lullabySkill!.id],
            },
          ],
        },
        battle: {
          ...battleRun!.battle!,
          turn: 1,
          isBoss: false,
          enemies: [calmEnemy],
          pactTargetUid: calmEnemy.uid,
          pactFactors: {
            ...battleRun!.battle!.pactFactors,
            hostility: 25,
            chanceBp: 3500,
            conditionMet: true,
          },
        },
      };
      // Bench switch negative + positive control (requires healthy enemy hp/maxHp >= 0.45)
      const healthyCalmEnemy: CreatureInstance = { ...calmEnemy, hp: 45, maxHp: 45 };
      const calmSwitchPlan = decideBattleAction(
        { ...calmFixture, battle: { ...calmFixture.battle!, enemies: [healthyCalmEnemy] } },
        new BattleUiMirror(),
      );
      expect(calmSwitchPlan.reason).not.toContain('switch_pact_setup');

      const realCalmSwitchPlan = decideBattleAction(
        {
          ...calmFixture,
          battle: { ...calmFixture.battle!, enemies: [{ ...healthyCalmEnemy, hostility: 25 }] },
        },
        new BattleUiMirror(),
      );
      expect(realCalmSwitchPlan.reason).toContain('switch_pact_setup');

      // Active skill negative + positive control (non-vacuous: switches from skillIndex 0 -> 1 strictly on enemy.hostility!)
      const activeCalmFixture: RunState = {
        ...calmFixture,
        party: {
          ...calmFixture.party,
          members: [
            {
              ...calmFixture.party.members[0]!,
              skillIds: [dmgSkill!.id, lullabySkill!.id],
            },
          ],
        },
      };
      const activeCalmPlan = decideBattleAction(activeCalmFixture, new BattleUiMirror());
      expect(activeCalmPlan.simInput).toMatchObject({ type: 'use_skill', skillIndex: 0 });

      const activeRealCalmPlan = decideBattleAction(
        {
          ...activeCalmFixture,
          battle: { ...activeCalmFixture.battle!, enemies: [{ ...calmEnemy, hostility: 25 }] },
        },
        new BattleUiMirror(),
      );
      expect(activeRealCalmPlan.simInput).toMatchObject({ type: 'use_skill', skillIndex: 1 });

      // Repro 3 (Audit 1.2 P1): On 4F corrode_tide with phase='warning', decideExploreAction avoids
      // stepping onto a flooded shortcut when a dry bypass tile exists toward stairs!
      const w = 7;
      const h = 5;
      const tiles: TileKind[] = Array.from({ length: w * h }, () => 'wall');
      const setFloor = (x: number, y: number, kind: TileKind = 'floor') => {
        tiles[y * w + x] = kind;
      };
      // Player at (1,2), stairs at (5,2):
      // Direct middle lane (2,2)->(3,2)->(4,2) is FLOODED at (2,2);
      // Dry bypass (1,1)->(2,1)->(3,1)->(4,1)->(5,1)->(5,2) is completely DRY!
      setFloor(1, 2);
      setFloor(2, 2);
      setFloor(3, 2);
      setFloor(4, 2);
      setFloor(5, 2, 'stairs_down');
      setFloor(1, 1);
      setFloor(2, 1);
      setFloor(3, 1);
      setFloor(4, 1);
      setFloor(5, 1);
      const floodedMask = Array.from({ length: w * h }, () => false);
      floodedMask[2 * w + 2] = true;
      const tideFloor: DungeonFloor = {
        ...baseRun.dungeon,
        width: w,
        height: h,
        tiles,
        explored: Array.from({ length: w * h }, () => true),
        visible: Array.from({ length: w * h }, () => true),
        playerPos: { x: 1, y: 2 },
        stairsPos: { x: 5, y: 2 },
        stairsUnlocked: true,
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        traps: [],
      };
      const warningRun: RunState = {
        ...baseRun,
        floor: 4,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask },
        },
        dungeon: tideFloor,
      };
      const tidePlan = decideExploreAction(warningRun, {
        stepsOnFloor: 5,
        battlesOnFloor: 0,
        avoidEncounters: true,
      });
      expect(tidePlan.simInput).toEqual({ type: 'move', dir: 'up' });

      // Repro 4 (Audit 1.3 P2):
      // (a) An already-active ally holding ONLY an `on_enter` advantage passive cannot satisfy
      //     `advantage_hits` on a front enemy, so bot MUST emit [Tab] to an unbound back enemy!
      const onEnterDmgSkill = CONTENT_PACK.skills.find(
        (sk) =>
          sk.trigger === 'on_enter' &&
          (sk.effects ?? []).some((e) => e.kind === 'damage'),
      );
      expect(onEnterDmgSkill).toBeDefined();
      const advEnemyElem =
        onEnterDmgSkill!.element === 'metal'
          ? 'wood'
          : onEnterDmgSkill!.element === 'wood'
            ? 'earth'
            : onEnterDmgSkill!.element === 'earth'
              ? 'water'
              : onEnterDmgSkill!.element === 'water'
                ? 'fire'
                : 'metal';
      const frontUnachievable: CreatureInstance = {
        ...calmEnemy,
        uid: 'enemy-front-onenter',
        row: 'front',
        element: advEnemyElem,
      };
      const backBindable: CreatureInstance = {
        ...calmEnemy,
        uid: 'enemy-back-bindable',
        speciesId: 'echo_eave',
        row: 'back',
        hp: 35,
        maxHp: 45,
      };
      const neutralActiveSkill = CONTENT_PACK.skills.find(
        (sk) =>
          sk.trigger === 'active' &&
          sk.cost.type === 'none' &&
          sk.element === advEnemyElem &&
          (sk.effects ?? []).some((e) => e.kind === 'damage'),
      );
      expect(neutralActiveSkill).toBeDefined();
      const onEnterFixture: RunState = {
        ...calmFixture,
        codex: { ...calmFixture.codex, entries: {} },
        party: {
          ...calmFixture.party,
          activeIndex: 0,
          members: [
            {
              ...calmFixture.party.members[0]!,
              element: advEnemyElem,
              skillIds: [neutralActiveSkill!.id, onEnterDmgSkill!.id],
            },
          ],
        },
        battle: {
          ...calmFixture.battle!,
          enemies: [frontUnachievable, backBindable],
          pactTargetUid: frontUnachievable.uid,
          pactFactors: {
            ...calmFixture.battle!.pactFactors,
            bondCondition: { kind: 'advantage_hits', value: 1 },
            conditionMet: false,
            chanceBp: 5000,
          },
        },
      };
      const onEnterPlan = decideBattleAction(onEnterFixture, new BattleUiMirror());
      expect(onEnterPlan.keys).toContain('Tab');

      // (b) A damaging weakness skill that KILLS an unbound target must NOT receive +weakness pact bonus
      //     over a non-lethal zero-damage weakness skill (Audit 1.3 P2 / Audit R4 Finding #8):
      //     Use matched water/water neutral skills & matched 1-stack weakness (`ember_wisp` vs `corrode_fen`)
      //     against a neutral water unbound foe (`def: 10, shield: 0, hostility: 0`) with `active.shield = 15`:
      //     - Non-lethal positive control (`hp: 45/45`): `ember_wisp` (106) strictly beats `corrode_fen` (52) -> skillIndex 0!
      //     - Lethal negative control (`hp: 4/45`): `!killsEffTarget` drops `ember_wisp` to 41 < `corrode_fen` (97),
      //       strictly picking skillIndex 1 (removing `!killsEffTarget` would yield 106 > 97 and fail!).
      const lethalWeakSkill = CONTENT_PACK.skills.find((sk) => sk.id === 'ember_wisp');
      const safeWeakSkill = CONTENT_PACK.skills.find((sk) => sk.id === 'corrode_fen');
      expect(lethalWeakSkill).toBeDefined();
      expect(safeWeakSkill).toBeDefined();
      const neutralUnboundBase: CreatureInstance = {
        ...calmEnemy,
        element: 'water',
        def: 10,
        hp: 45,
        maxHp: 45,
        shield: 0,
        weakness: 0,
        hostility: 0,
      };
      const nonLethalFixture: RunState = {
        ...calmFixture,
        floorHostility: 0,
        codex: { ...calmFixture.codex, entries: {} },
        party: {
          ...calmFixture.party,
          activeIndex: 0,
          members: [
            {
              ...calmFixture.party.members[0]!,
              hp: 90,
              maxHp: 90,
              shield: 15,
              charge: 2,
              atk: 30,
              affixes: [],
              skillIds: [lethalWeakSkill!.id, safeWeakSkill!.id],
            },
          ],
        },
        battle: {
          ...calmFixture.battle!,
          turn: 1,
          enemies: [neutralUnboundBase],
          pactTargetUid: neutralUnboundBase.uid,
          pactFactors: {
            ...calmFixture.battle!.pactFactors,
            weakness: 0,
            hostility: 0,
            chanceBp: 3400,
            conditionMet: true,
            bondCondition: null,
          },
        },
      };
      // Positive control (non-lethal hp: 45/45): strictly picks lethalWeakSkill (skillIndex 0)
      const nonLethalPlan = decideBattleAction(nonLethalFixture, new BattleUiMirror());
      expect(nonLethalPlan.simInput).toMatchObject({ type: 'use_skill', skillIndex: 0 });

      // Negative control (lethal hp: 4/45): strictly rejects lethalWeakSkill and picks safeWeakSkill (skillIndex 1)
      const lowHpUnbound: CreatureInstance = { ...neutralUnboundBase, hp: 4, maxHp: 45 };
      const overkillFixture: RunState = {
        ...nonLethalFixture,
        battle: {
          ...nonLethalFixture.battle!,
          enemies: [lowHpUnbound],
          pactTargetUid: lowHpUnbound.uid,
        },
      };
      const overkillPlan = decideBattleAction(overkillFixture, new BattleUiMirror());
      expect(overkillPlan.simInput).toMatchObject({ type: 'use_skill', skillIndex: 1 });
    });

    it('#23 (Audit R2 Cat-3): enforces unified 50Hz canonical boundary, >=20% drift, cross-run/entry-vs-segment Hz checks, atomic probe segment & -dirty gitSha', () => {
      // Repro 1 (Audit 3.1 P0): 60Hz vs 48Hz (20.83ms, drift=20.0%, crosses 50Hz boundary) MUST FAIL
      // BOTH in validateBattleEntries(..., 'both') AND in aggregateProbeTelemetry!
      const makeBattle = (overrides?: Partial<BattleEntryMetric>): BattleEntryMetric => ({
        battleIndex: 2,
        segmentBattleIndex: 2,
        floor: 1,
        isBoss: false,
        speciesId: 'corrode_moss',
        expectedTotalMs: 1020,
        expectedInputUnlockMs: 820,
        hudVisibleMs: 825,
        entranceDurationMs: 825,
        frameCount: 49,
        medianMs: 16.7,
        segmentMedianMs: 16.7,
        segmentEffectiveHz: 60,
        maxFrameMs: 16.8,
        p95FrameMs: 16.8,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        framesOver20ms: 0,
        framesOver33ms: 0,
        framesOver50ms: 0,
        longTasksCount: 0,
        longTasksMaxMs: 0,
        ...overrides,
      });

      const mixed48Errors = validateBattleEntries(
        [
          {
            runLabel: 'normal-60hz',
            motion: 'normal',
            framePacing: { medianMs: 16.67 },
            battleEntries: [makeBattle({ segmentMedianMs: 16.67, segmentEffectiveHz: 60, medianMs: 16.67 })],
          },
          {
            runLabel: 'ui-48hz',
            motion: 'ui-reduced',
            framePacing: { medianMs: 20.83 },
            battleEntries: [
              makeBattle({
                segmentMedianMs: 20.83,
                segmentEffectiveHz: 48,
                medianMs: 20.83,
                expectedTotalMs: 840,
                expectedInputUnlockMs: 340,
                entranceDurationMs: 345,
              }),
            ],
          },
        ],
        'both',
      );
      expect(
        mixed48Errors.some((e) => e.includes('motion=both:') && e.includes('cross-preset effectiveHz')),
      ).toBe(true);

      const makeSeg = (hz: number, count = 60): ProbeTelemetrySegment => {
        const dt = Number((1000 / hz).toFixed(2));
        return {
          errors: [],
          warnings: [],
          framePacing: {
            totalFrames: count,
            medianMs: dt,
            effectiveHz: hz,
            maxFrameMs: dt,
            p95Ms: dt,
            p99Ms: dt,
            over20ms: dt > 20 ? count : 0,
            over33ms: dt > 33.3 ? count : 0,
            over50ms: dt > 50 ? count : 0,
            droppedFramesVsMedian: 0,
            maxExcessOverMedianMs: 0,
            bootFrames: 0,
            bootMaxFrameMs: 0,
          },
          longTasks: {
            supported: true,
            bootCount: 0,
            bootMaxMs: 0,
            gameplayCount: 0,
            gameplayMaxMs: 0,
            gameplayTotalMs: 0,
            totalCount: 0,
            maxDurationMs: 0,
          },
          battleEntries: [],
          rawFrames: { gameplayFrameDeltas: Array.from({ length: count }, () => dt), bootFrameDeltas: [] },
        };
      };
      const agg60vs48 = aggregateProbeTelemetry([makeSeg(60), makeSeg(48)]);
      expect(agg60vs48.segmentHzDriftWarning).toBeDefined();

      // Repro 2 (Audit 3.5 P1): 60Hz battle (entry.medianMs=16.7ms) with an 85ms stall MUST FAIL
      // even if its surrounding segment later degraded to 24Hz (segmentMedianMs=41.7ms)!
      const masked60HzStallErrors = validateBattleEntries(
        [
          {
            runLabel: 'seg-degraded-24hz',
            motion: 'normal',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              makeBattle({
                medianMs: 16.7,
                segmentMedianMs: 41.7,
                segmentEffectiveHz: 24,
                maxFrameMs: 85,
                framesOver50ms: 1,
              }),
            ],
          },
        ],
        'normal',
      );
      expect(masked60HzStallErrors.some((e) => e.includes('battle-entry frame(s) > 50ms'))).toBe(true);

      // Repro 3 (Audit 3.3 P1 & 3.4 P1): PASSIVE_PROBE_SCRIPT exposes atomic getTelemetrySegment()
      // and does NOT advance clampedElapsedSinceHudMs while perf recording is paused!
      const rafCallbacks: Array<(ts: number) => void> = [];
      let nowMs = 100;
      const fakeWin: Record<string, unknown> = {
        requestAnimationFrame: (cb: (ts: number) => void) => {
          rafCallbacks.push(cb);
          return rafCallbacks.length;
        },
        performance: { now: () => nowMs },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
      };
      const fakeBindingBar = { hidden: false, style: { opacity: '', pointerEvents: '' } };
      const fakeDoc = {
        querySelector: (sel: string) => (sel === '.nc-binding-bar' ? fakeBindingBar : null),
        querySelectorAll: () => [],
      };
      const fn = new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      );
      fn(fakeWin, fakeDoc, fakeWin.performance, undefined, undefined, undefined);
      const probe = fakeWin.__ncPlaytestProbe as {
        readonly markGameplayReady: () => number;
        readonly pausePerfRecording: () => number;
        readonly resumePerfRecording: () => number;
        readonly beginBattleEntry: (total: number, hud: number, meta?: Record<string, unknown>) => void;
        readonly getBattleEntryStatus: () => { readonly clampedElapsedSinceHudMs: number };
        readonly getTelemetrySegment?: () => {
          readonly framePacing: FramePacingSummary;
          readonly rawFrames: { readonly gameplayFrameDeltas: readonly number[] };
        };
      };
      expect(typeof probe.getTelemetrySegment).toBe('function');
      probe.markGameplayReady();
      const tickRaf = (stepMs: number) => {
        nowMs += stepMs;
        const cb = rafCallbacks.shift();
        if (cb) cb(nowMs);
      };
      tickRaf(16.7);
      tickRaf(16.7);
      tickRaf(16.7);
      const seg = probe.getTelemetrySegment!();
      expect(seg.framePacing.totalFrames).toBe(seg.rawFrames.gameplayFrameDeltas.length);
      expect(seg.framePacing.totalFrames).toBeGreaterThanOrEqual(2);

      // Pause recording after HUD visible -> clampedElapsedSinceHudMs must NOT advance during pause!
      probe.beginBattleEntry(1020, 764, { expectedInputUnlockMs: 820 });
      tickRaf(16.7);
      const beforePause = probe.getBattleEntryStatus().clampedElapsedSinceHudMs;
      probe.pausePerfRecording();
      tickRaf(50);
      tickRaf(50);
      const duringPause = probe.getBattleEntryStatus().clampedElapsedSinceHudMs;
      expect(duringPause).toBe(beforePause);
      probe.resumePerfRecording();

      // Repro 4 (Audit 3.1/3.2/3.5/4.4): unified 50Hz helper, cross-run/walk-vs-run Hz checks,
      // gitSha -dirty provenance, steady=N/A on 1-battle runs & constituent [LOW-HZ] tagging
      expect(CANONICAL_MIN_60HZ).toBe(50);
      expect(isLowHzMedianMs(16.67)).toBe(false);
      expect(isLowHzMedianMs(20.0)).toBe(false);
      expect(isLowHzMedianMs(20.83)).toBe(true); // 48Hz < 50Hz!
      expect(formatGitShaWithDirty('a59c2ed', '')).toBe('a59c2ed');
      expect(formatGitShaWithDirty('a59c2ed', ' M tools/playtest/run.ts\n')).toBe('a59c2ed-dirty');

      const walkVsRunSamples = collectSuiteHzSamples(
        [
          {
            runLabel: 'seed42-normal-run1',
            framePacing: makeSeg(60).framePacing,
          },
        ],
        [
          {
            seed: 42,
            motion: 'normal',
            framePacing: makeSeg(24).framePacing,
          },
        ],
      );
      expect(walkVsRunSamples.length).toBe(2);
      expect(
        validateCrossRunHzComparability(walkVsRunSamples, 'playtest-suite').some((e) =>
          e.includes('non-comparable effectiveHz'),
        ),
      ).toBe(true);
      expect(
        validateCrossRunHzComparability(
          [
            { label: 'run1', effectiveHz: 60 },
            { label: 'run2', effectiveHz: 48 },
          ],
          'campaign (run1 vs run2)',
        ).some((e) => e.includes('non-comparable effectiveHz')),
      ).toBe(true);

      // 1-battle run prints steady=N/A (not steady=0ms) & propagates constituent low-Hz to battleEntry + rAF lines
      const oneBattleLine = formatBattleEntryLine({
        battleEntries: [makeBattle({ battleIndex: 1, segmentBattleIndex: 1, segmentEffectiveHz: 24, segmentMedianMs: 41.7 })],
        battleEntryMaxFrameMs: 41.8,
        battleEntryColdMaxFrameMs: 41.8,
        battleEntrySteadyMaxFrameMs: 0,
        battleEntryFramesOver33ms: 10,
        battleEntryFramesOver50ms: 0,
        framePacing: makeSeg(60).framePacing,
      });
      expect(oneBattleLine).toContain('steady=N/A');
      expect(oneBattleLine).toContain(LOW_HZ_NON_COMPARABLE_TAG);
      expect(formatFramePacingLine(makeSeg(60).framePacing, true)).toContain(LOW_HZ_NON_COMPARABLE_TAG);
    });

    it('#24 (Audit R3 [P0] 1.1 + R50 bonusBp): aligns default createShadowRun to 6-mode browser boot & checks 5th pact chip lockstep', () => {
      // 1. Default createShadowRun(42, 5) MUST match ExploreScene default `/` (all 6 mature modes ON)
      const defaultRun = createShadowRun(42, 5);
      expect(defaultRun.shrineChoiceMode).toBe(true);
      expect(defaultRun.sanctuaryMode).toBe(true);
      expect(defaultRun.vaultMode).toBe(true);
      expect(defaultRun.trapMode).toBe(true);
      expect(defaultRun.floorThemeMode).toBe(true);
      expect(defaultRun.dedupeFloorEncounters).toBe(true);

      // Must match direct createRun(..., buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS))
      const expectedDefault = createRun(42, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
        ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
      });
      expect(defaultRun.floorTheme?.ruleId).toBe(expectedDefault.floorTheme?.ruleId);
      expect(defaultRun.dungeon.vaults?.length ?? 0).toBe(expectedDefault.dungeon.vaults?.length ?? 0);
      expect(defaultRun.dungeon.traps?.length ?? 0).toBe(expectedDefault.dungeon.traps?.length ?? 0);
      expect(defaultRun.dungeon.encounters.map((e) => e.id)).toEqual(
        expectedDefault.dungeon.encounters.map((e) => e.id),
      );

      // 2. findFloor1WalkCorridor still finds a safe >=3-tile corridor on default 6-mode Floor 1
      const plan42 = findFloor1WalkCorridor(defaultRun);
      expect(plan42).not.toBeNull();
      expect(plan42!.holdMaxTiles).toBeGreaterThanOrEqual(3);

      // 3. serializeBrowserRunModeQuery round-trips 1:1 through resolveBrowserRunModeFlags
      expect(serializeBrowserRunModeQuery(DEFAULT_BROWSER_RUN_MODE_FLAGS)).toBe('');
      const legacyFlags = resolveBrowserRunModeFlags('?legacy=1');
      expect(serializeBrowserRunModeQuery(legacyFlags)).toBe('legacy=1');
      expect(resolveBrowserRunModeFlags(`?${serializeBrowserRunModeQuery(legacyFlags)}`)).toMatchObject({
        legacy: true,
        shrineChoiceMode: false,
        sanctuaryMode: false,
        vaultMode: false,
        trapMode: false,
        floorThemeMode: false,
        dedupeFloorEncounters: false,
      });
      const partialFlags = resolveBrowserRunModeFlags('?trap=0&dedupe=0');
      expect(serializeBrowserRunModeQuery(partialFlags)).toBe('trap=0&dedupe=0');
      const partialRun = createShadowRun(42, 5, { browserModes: partialFlags });
      expect(partialRun.vaultMode).toBe(true);
      expect(partialRun.floorThemeMode).toBe(true);
      expect(partialRun.trapMode).toBeUndefined();
      expect(partialRun.dedupeFloorEncounters).toBeUndefined();

      // 4. createShadowRunFromMeta honors prevState preservation unless explicitly disabled
      const meta = createDefaultMetaProgress();
      const metaRunDefault = createShadowRunFromMeta(42, 5, meta, {
        browserModes: DEFAULT_BROWSER_RUN_MODE_FLAGS,
        prevState: defaultRun,
      });
      expect(metaRunDefault.dedupeFloorEncounters).toBe(true);
      expect(metaRunDefault.floorThemeMode).toBe(true);
      const metaRunOptOut = createShadowRunFromMeta(42, 5, meta, {
        browserModes: resolveBrowserRunModeFlags('?trap=0'),
        prevState: defaultRun,
      });
      expect(metaRunOptOut.trapMode).toBeUndefined();
      expect(metaRunOptOut.vaultMode).toBe(true);

      // 5. R50 5th pact chip (bindingBonusPct: ▲ 契修 +N% / ▼ 契修 -N% / omitted at 0) DOM lockstep
      // Equip relic_vermilion_cord (+1800bp = +18%) BEFORE entering battle via real sim step so
      // battle.pactFactors.breakdown.bonusBp === 1800 is produced natively by src/sim!
      const cordExplore: RunState = {
        ...defaultRun,
        relics: [{ id: 'relic_vermilion_cord', active: true, charges: 0, maxCharges: 0, triggeredCount: 0 }],
        party: {
          ...defaultRun.party,
          members: defaultRun.party.members.map((m) => ({ ...m, affixes: [] })),
        },
      };
      const firstEnc = cordExplore.dungeon.encounters.find((e) => !e.resolved)!;
      let withCordShadow: RunState | null = null;
      for (const d of [
        { dir: 'right' as const, dx: 1, dy: 0 },
        { dir: 'left' as const, dx: -1, dy: 0 },
        { dir: 'down' as const, dx: 0, dy: 1 },
        { dir: 'up' as const, dx: 0, dy: -1 },
      ]) {
        const px = firstEnc.pos.x - d.dx;
        const py = firstEnc.pos.y - d.dy;
        if (cordExplore.dungeon.tiles[py * cordExplore.dungeon.width + px] === 'wall') continue;
        const c = stepShadow(
          { ...cordExplore, dungeon: { ...cordExplore.dungeon, playerPos: { x: px, y: py } } },
          { type: 'move', dir: d.dir },
        );
        if (c.phase === 'battle') {
          withCordShadow = c;
          break;
        }
      }
      expect(withCordShadow).not.toBeNull();
      expect(withCordShadow!.battle!.pactFactors.breakdown.bonusBp).toBe(1800);
      const targetEnemy = withCordShadow!.battle!.enemies[0]!;
      const targetSp = SPECIES_BY_ID.get(targetEnemy.speciesId)!;
      const makeBattleDom = (
        state: RunState,
        chancePct: number,
        bonusPct: number | null,
      ): DomSnapshot => ({
        ready: true,
        floorBadgeText: `第 ${state.floor}/${state.maxFloors} 层`,
        floor: state.floor,
        maxFloors: state.maxFloors,
        stepCount: state.stats.stepsTaken,
        relicCount: state.relics.length,
        relicIds: state.relics.map((r) => r.id),
        codexPactedCount: state.codex.pactedSpeciesCount,
        minimapHidden: true,
        playerX: null,
        playerY: null,
        motionBtnText: '动画：完整',
        motionBtnTitle: '动画：完整',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: true,
        bindingTargetName: targetSp.name,
        bindingChancePct: chancePct,
        bindingBonusPct: bonusPct,
        conditionPillState:
          targetSp.bondCondition && targetSp.bondCondition.kind !== 'none'
            ? state.battle!.pactFactors.conditionMet
              ? 'met'
              : 'unmet'
            : 'hidden',
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: false,
        sanctuaryOpen: false,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: state.party.members.map((m, idx) => ({
          index: idx,
          empty: false,
          active: idx === state.party.activeIndex,
          name: SPECIES_BY_ID.get(m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
      });
      const expectedCordChance = Math.max(
        5,
        Math.min(95, Math.round(withCordShadow!.battle!.pactFactors.chanceBp / 100)),
      );
      expect(
        verifyDomMatchesShadow(makeBattleDom(withCordShadow!, expectedCordChance, 18), withCordShadow!, {
          checkBindingChance: true,
        }),
      ).toEqual([]);
      expect(
        verifyDomMatchesShadow(makeBattleDom(withCordShadow!, expectedCordChance, null), withCordShadow!, {
          checkBindingChance: true,
        }).some((e) => e.includes('binding bonusBp chip mismatch')),
      ).toBe(true);

      // Symmetric negative rounding (-150bp -> -2%, -1900bp -> -19%) & omitted at 0
      const negHalfShadow: RunState = {
        ...withCordShadow!,
        battle: {
          ...withCordShadow!.battle!,
          pactFactors: {
            ...withCordShadow!.battle!.pactFactors,
            breakdown: {
              ...withCordShadow!.battle!.pactFactors.breakdown,
              bonusBp: -150,
            },
          },
        },
      };
      expect(
        verifyDomMatchesShadow(makeBattleDom(negHalfShadow, expectedCordChance, -2), negHalfShadow, {
          checkBindingChance: true,
        }),
      ).toEqual([]);
      expect(
        verifyDomMatchesShadow(makeBattleDom(negHalfShadow, expectedCordChance, -1), negHalfShadow, {
          checkBindingChance: true,
        }).some((e) => e.includes('binding bonusBp chip mismatch')),
      ).toBe(true);

      // PASSIVE_PROBE_SCRIPT readDom() extraction of ▲ 契修 +18% / ▼ 契修 -19% / hidden chip -> null
      const probeChips: Array<{ hidden: boolean; textContent: string }> = [
        { hidden: false, textContent: '基础 25%' },
        { hidden: false, textContent: '▲ 契修 +18%' },
      ];
      const probeWin: Record<string, unknown> = {
        requestAnimationFrame: () => 1,
        performance: { now: () => 0 },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
      };
      const probeDoc = {
        querySelector: (sel: string) => {
          if (sel === '.nc-binding-bar') return { hidden: false, style: { opacity: '', pointerEvents: '' } };
          if (sel === '.nc-binding-chance-value') return { textContent: '43%' };
          return null;
        },
        querySelectorAll: (sel: string) =>
          sel === '.nc-binding-factors .nc-factor-chip' ? probeChips : [],
      };
      const initProbe = new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      );
      initProbe(probeWin, probeDoc, probeWin.performance, undefined, undefined, undefined);
      const readDomFn = (probeWin.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot }).readDom;
      expect(readDomFn().bindingBonusPct).toBe(18);
      probeChips[1]!.textContent = '▼ 契修 -19%';
      expect(readDomFn().bindingBonusPct).toBe(-19);
      probeChips[1]!.hidden = true;
      expect(readDomFn().bindingBonusPct).toBeNull();
    });

    it('#25 (Audit R3 [P1] 1.2/1.3/1.4): hardens multi-enemy low-HP/stalemate switches, on_enter/overkill pact guards & 4F tide wait', () => {
      const baseRun = createShadowRun(42, 5);
      const firstEnc = baseRun.dungeon.encounters.find((e) => !e.resolved)!;
      let battleRun: RunState | null = null;
      for (const d of [
        { dir: 'right' as const, dx: 1, dy: 0 },
        { dir: 'left' as const, dx: -1, dy: 0 },
        { dir: 'down' as const, dx: 0, dy: 1 },
        { dir: 'up' as const, dx: 0, dy: -1 },
      ]) {
        const px = firstEnc.pos.x - d.dx;
        const py = firstEnc.pos.y - d.dy;
        if (baseRun.dungeon.tiles[py * baseRun.dungeon.width + px] === 'wall') continue;
        const c = stepShadow(
          { ...baseRun, dungeon: { ...baseRun.dungeon, playerPos: { x: px, y: py } } },
          { type: 'move', dir: d.dir },
        );
        if (c.phase === 'battle') {
          battleRun = c;
          break;
        }
      }
      expect(battleRun).not.toBeNull();
      const emptyCodex: RunState['codex'] = {
        ...battleRun!.codex,
        entries: {},
        pactedSpeciesCount: 0,
      };

      // Repro 1.2: Low-HP switch in 2-foe fight (Front Earth + Back Metal):
      // Bench slot 1 (wood corrode_moss) has advantage vs Front Earth BUT is countered by Back Metal
      // (and switching leaves it below safety threshold or worse than safer bench slot 2 ember_candle [Fire],
      // which counters Back Metal and is neutral vs Front Earth!).
      const frontEarth = makeEnemy('seal_stele', 'foe-earth', 'front', { hp: 50, maxHp: 50, atk: 12 });
      const backMetal = makeEnemy('corrode_rust', 'foe-metal', 'back', { hp: 50, maxHp: 50, atk: 14 });
      const lowHpMultiFoe: RunState = {
        ...battleRun!,
        codex: {
          ...battleRun!.codex,
          entries: {
            seal_stele: { speciesId: 'seal_stele', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
            corrode_rust: { speciesId: 'corrode_rust', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
          },
          pactedSpeciesCount: 2,
        },
        party: {
          ...battleRun!.party,
          activeIndex: 0,
          members: [
            { ...battleRun!.party.members[0]!, hp: 12, maxHp: 60, affixes: [] },
            { ...battleRun!.party.members[1]!, hp: 72, maxHp: 72, affixes: [] }, // corrode_moss (wood, countered by Back Metal!)
            { ...battleRun!.party.members[2]!, hp: 62, maxHp: 72, affixes: [] }, // ember_candle (fire, counters Back Metal, survives cleanly!)
          ],
        },
        battle: {
          ...battleRun!.battle!,
          turn: 3,
          isBoss: false,
          enemies: [frontEarth, backMetal],
          pactTargetUid: frontEarth.uid,
        },
      };
      const lowHpPlan = decideBattleAction(lowHpMultiFoe, new BattleUiMirror());
      // MUST choose fire slot 3 (ember_candle) instead of wood slot 2 (corrode_moss countered by Back Metal)!
      expect(lowHpPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });

      // RedTeam R7 [P1] #2 lock: 100%-HP shielded Wood (countered by Back Metal) vs 90%-HP uncountered
      // neutral Earth MUST pick uncountered Earth on BOTH low-HP switch AND fainted forced switch!
      const earthSp = SPECIES_BY_ID.get('seal_stele')!;
      const shieldedCounteredVsNeutral: RunState = {
        ...lowHpMultiFoe,
        party: {
          ...lowHpMultiFoe.party,
          activeIndex: 0,
          members: [
            { ...lowHpMultiFoe.party.members[0]!, hp: 12, maxHp: 60, affixes: [] },
            { ...lowHpMultiFoe.party.members[1]!, hp: 72, maxHp: 72, shield: 15, affixes: [] }, // 100% shielded wood (countered by Back Metal)
            {
              ...lowHpMultiFoe.party.members[2]!,
              speciesId: earthSp.id,
              clan: earthSp.clan,
              element: 'earth',
              hp: 65,
              maxHp: 72,
              shield: 0,
              affixes: [],
            }, // 90% neutral earth (uncountered by both Earth & Metal!)
          ],
        },
      };
      expect(decideBattleAction(shieldedCounteredVsNeutral, new BattleUiMirror()).simInput).toEqual({
        type: 'switch_active',
        memberIndex: 2,
      });
      const faintedForcedSwitch: RunState = {
        ...shieldedCounteredVsNeutral,
        party: {
          ...shieldedCounteredVsNeutral.party,
          members: [
            { ...shieldedCounteredVsNeutral.party.members[0]!, hp: 0 },
            shieldedCounteredVsNeutral.party.members[1]!,
            shieldedCounteredVsNeutral.party.members[2]!,
          ],
        },
      };
      expect(decideBattleAction(faintedForcedSwitch, new BattleUiMirror()).simInput).toEqual({
        type: 'switch_active',
        memberIndex: 2,
      });

      // Audit R4 Finding #9a: Multi-enemy stalemate breaker (turn: 12) in 2-enemy (Front Earth + Back Metal)
      // fight MUST reject high-ATK Wood bench ally countered by Back Metal and switch to uncountered Fire ally!
      const stalemateMultiFoe: RunState = {
        ...lowHpMultiFoe,
        party: {
          ...lowHpMultiFoe.party,
          activeIndex: 0,
          members: [
            {
              ...lowHpMultiFoe.party.members[0]!,
              element: 'earth',
              hp: 70,
              maxHp: 70,
              atk: 10,
              affixes: [],
            },
            {
              ...lowHpMultiFoe.party.members[1]!, // corrode_moss (wood, atk=40 -> 50 eff vs Earth, BUT countered by Back Metal!)
              hp: 100,
              maxHp: 100,
              atk: 40,
              affixes: [],
            },
            {
              ...lowHpMultiFoe.party.members[2]!, // ember_candle (fire, atk=24 >= 13, uncountered by Earth & Metal!)
              hp: 100,
              maxHp: 100,
              atk: 24,
              affixes: [],
            },
          ],
        },
        battle: {
          ...lowHpMultiFoe.battle!,
          encounterId: 'enc_stalemate_test',
          turn: 12,
        },
      };
      const stalematePlan = decideBattleAction(stalemateMultiFoe, new BattleUiMirror());
      expect(stalematePlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });
      expect(stalematePlan.reason).toContain('switch_stalemate_breaker');

      // Audit R4 Finding #9b: 4a61bab zero-skill fallback (castableSlots.length === 0) in 2-enemy
      // (Front Earth + Back Metal) fight MUST switch to uncountered bench ally instead of 100%-HP shielded Wood!
      const noSkillActiveUid = shieldedCounteredVsNeutral.party.members[0]!.uid;
      const zeroSkillMultiFoe: RunState = {
        ...shieldedCounteredVsNeutral,
        party: {
          ...shieldedCounteredVsNeutral.party,
          activeIndex: 0,
          members: [
            {
              ...shieldedCounteredVsNeutral.party.members[0]!,
              hp: 60,
              maxHp: 60,
              charge: 0,
              affixes: [],
              skillIds: ['corrode_miasma', 'uni_moss_dew'], // charge 2 unmet + cooldown 2 -> 0 castable skills
            },
            shieldedCounteredVsNeutral.party.members[1]!, // 100%-HP shielded Wood (countered by Back Metal)
            shieldedCounteredVsNeutral.party.members[2]!, // 90%-HP uncountered neutral Earth
          ],
        },
        battle: {
          ...shieldedCounteredVsNeutral.battle!,
          encounterId: 'enc_noskill_test',
          turn: 3,
          skillCooldowns: { [`${noSkillActiveUid}:uni_moss_dew`]: 2 },
        },
      };
      const zeroSkillPlan = decideBattleAction(zeroSkillMultiFoe, new BattleUiMirror());
      expect(zeroSkillPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });
      expect(zeroSkillPlan.reason).toContain('switch_no_castable_skill');

      // Repro 1.3a (Audit R4 Finding #8 non-vacuous negative + positive control):
      // 2-foe battle where bench ally echo_chime (`hp: 140/140`, post-switch HP ratio >= 0.70 > 0.55)
      // has on_enter damage passive (`echo_toll`) and unbound front target has `shield: 0`:
      // - Negative control (`hp: 2/4`): `echo_toll` KOs target on switch -> refuses `switch_pact_setup`!
      // - Positive control (`hp: 100/100`): target survives `echo_toll` -> strictly returns `switch_pact_setup_to_slot_2`!
      const chimeSp = SPECIES_BY_ID.get('echo_chime')!;
      const lullabyId = 'echo_lullaby';
      const fragileTarget = makeEnemy('seal_stele', 'foe-fragile', 'front', {
        hp: 2,
        maxHp: 4, // 2/4 = 0.50 >= 0.45 passes healthy gate, but 2 HP (shield: 0) dies to echo_toll on_enter!
        shield: 0,
        weakness: 0,
        hostility: 20,
      });
      const healthyBack = makeEnemy('echo_eave', 'foe-back-guard', 'back', { hp: 50, maxHp: 50 });
      const onEnterKoFixture: RunState = {
        ...battleRun!,
        codex: emptyCodex,
        party: {
          ...battleRun!.party,
          activeIndex: 0,
          members: [
            { ...battleRun!.party.members[0]!, hp: 70, maxHp: 70, affixes: [] },
            {
              ...battleRun!.party.members[1]!,
              uid: 'bench-chime',
              speciesId: chimeSp.id,
              clan: chimeSp.clan,
              element: 'earth',
              hp: 140,
              maxHp: 140,
              atk: 24,
              affixes: [],
              skillIds: [lullabyId, 'echo_toll'],
            },
          ],
        },
        battle: {
          ...battleRun!.battle!,
          turn: 1,
          isBoss: false,
          enemies: [fragileTarget, healthyBack],
          pactTargetUid: fragileTarget.uid,
          pactFactors: {
            ...battleRun!.battle!.pactFactors,
            weakness: 0,
            hostility: 20,
            chanceBp: 3000,
            conditionMet: true,
          },
        },
      };
      // Verify bench-chime itself stays healthy (>= 0.70 HP) on switch while KOing fragileTarget,
      // proving the rejection is strictly due to `previewPactTarget.hp <= 0` (NOT the 0.55 HP ratio gate)!
      const onEnterSwitchSim = stepShadow(onEnterKoFixture, { type: 'switch_active', memberIndex: 1 });
      const switchedChime = onEnterSwitchSim.party.members[1]!;
      expect(switchedChime.hp / switchedChime.maxHp).toBeGreaterThanOrEqual(0.7);
      expect(onEnterSwitchSim.battle?.enemies.find((e) => e.uid === fragileTarget.uid)?.hp ?? 0).toBe(0);
      const onEnterPlan = decideBattleAction(onEnterKoFixture, new BattleUiMirror());
      expect(onEnterPlan.reason).not.toContain('switch_pact_setup');

      // Positive control: identical fixture with healthy target (`hp: 100/100`) MUST trigger `switch_pact_setup_to_slot_2`!
      const durableTarget: CreatureInstance = { ...fragileTarget, hp: 100, maxHp: 100 };
      const onEnterHealthyFixture: RunState = {
        ...onEnterKoFixture,
        battle: {
          ...onEnterKoFixture.battle!,
          enemies: [durableTarget, healthyBack],
          pactTargetUid: durableTarget.uid,
        },
      };
      const onEnterHealthyPlan = decideBattleAction(onEnterHealthyFixture, new BattleUiMirror());
      expect(onEnterHealthyPlan.reason).toBe('switch_pact_setup_to_slot_2');

      // Repro 1.3b: Active only holds a LETHAL weakness-applying skill while unbound target has
      // chanceBp=4000, conditionMet=true, activeHpRatio=1.0 -> MUST choose attempt_pact (not skip pact to kill!)
      const lethalWeakSkill = CONTENT_PACK.skills.find(
        (sk) =>
          sk.trigger === 'active' &&
          sk.cost.type === 'none' &&
          (sk.effects ?? []).some((e) => e.kind === 'damage' && e.power >= 8) &&
          (sk.effects ?? []).some((e) => e.kind === 'apply_status' && e.statusId === 'weakness'),
      );
      expect(lethalWeakSkill).toBeDefined();
      const oneHpUnbound = makeEnemy('seal_stele', 'foe-1hp', 'front', {
        hp: 1,
        maxHp: 40,
        shield: 0,
        weakness: 2, // base 2500 + 2*800 = 4100 bp (>= 3800 && < 4500)
        hostility: 0,
      });
      const lethalSetupFixture: RunState = {
        ...battleRun!,
        floorHostility: 0,
        codex: emptyCodex,
        party: {
          ...battleRun!.party,
          activeIndex: 0,
          members: [
            {
              ...battleRun!.party.members[0]!,
              hp: 80,
              maxHp: 80,
              atk: 30,
              affixes: [],
              skillIds: [lethalWeakSkill!.id],
            },
          ],
        },
        battle: {
          ...battleRun!.battle!,
          turn: 2,
          isBoss: false,
          enemies: [oneHpUnbound],
          pactTargetUid: oneHpUnbound.uid,
          pactFactors: {
            ...battleRun!.battle!.pactFactors,
            weakness: 2,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 4100,
            conditionMet: true,
          },
        },
      };
      const lethalSetupPlan = decideBattleAction(lethalSetupFixture, new BattleUiMirror());
      expect(lethalSetupPlan.simInput.type).toBe('attempt_pact');

      // Repro 1.4: 4F corrode_tide warning turn on a dry tile where the ONLY walkable path forward
      // enters a flooded chokepoint (and no adjacent enemy threatens contact): MUST wait ('Space')
      // to let surge pass safely instead of stepping onto flooded tile!
      const w = 5;
      const h = 3;
      const tiles: TileKind[] = Array.from({ length: w * h }, () => 'wall');
      tiles[1 * w + 1] = 'floor'; // player (dry)
      tiles[1 * w + 2] = 'floor'; // flooded chokepoint
      tiles[1 * w + 3] = 'stairs_down';
      const floodedMask = Array.from({ length: w * h }, () => false);
      floodedMask[1 * w + 2] = true;
      const chokepointTide: RunState = {
        ...baseRun,
        floor: 4,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: {
            period: 4,
            turn: 2,
            phase: 'warning',
            floodedMask,
          },
        },
        dungeon: {
          ...baseRun.dungeon,
          width: w,
          height: h,
          tiles,
          explored: Array.from({ length: w * h }, () => true),
          visible: Array.from({ length: w * h }, () => true),
          playerPos: { x: 1, y: 1 },
          stairsPos: { x: 3, y: 1 },
          stairsUnlocked: true,
          encounters: [],
          shrines: [],
          sanctuaries: [],
          vaults: [],
          traps: [],
        },
      };
      const tideWaitPlan = decideExploreAction(chokepointTide, {
        stepsOnFloor: 5,
        battlesOnFloor: 1,
        avoidEncounters: true,
      });
      expect(tideWaitPlan.simInput).toEqual({ type: 'wait' });
      expect(tideWaitPlan.keys).toEqual(['Space']);
    });

    it('#26 (Audit R3 [P0] 3.1 + [P1] 3.2/3.3/3.4): closes Hz/boss/probe perf comparability loopholes', () => {
      // Repro 3.2a: effectiveHz === 0 sample MUST fail comparability (never silently dropped!)
      const zeroHzErrs = validateCrossRunHzComparability(
        [
          { label: 'run1', effectiveHz: 60 },
          { label: 'run2', effectiveHz: 0 },
        ],
        'playtest-suite',
      );
      expect(zeroHzErrs.length).toBeGreaterThan(0);

      // Repro 3.2b: 6-frame 20Hz ui-reduced battle inside a 60Hz segment MUST fail intra-entry Hz drift!
      const makeB = (ov: Partial<BattleEntryMetric>): BattleEntryMetric => ({
        battleIndex: 1,
        segmentBattleIndex: 1,
        floor: 1,
        speciesId: 'echo_eave',
        isBoss: false,
        entranceDurationMs: 360,
        expectedTotalMs: 340,
        expectedInputUnlockMs: 340,
        hudVisibleMs: 340,
        frameCount: 6,
        medianMs: 50,
        segmentMedianMs: 16.7,
        segmentEffectiveHz: 60,
        maxFrameMs: 50,
        p95FrameMs: 50,
        framesOver20ms: 6,
        framesOver33ms: 6,
        framesOver50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0,
        longTasksCount: 0,
        longTasksMaxMs: 0,
        ...ov,
      });
      const shortBattleDriftErrs = validateBattleEntries(
        [
          {
            runLabel: 'seed42-ui-reduced',
            motion: 'ui-reduced',
            framePacing: { medianMs: 16.7 },
            battleEntries: [makeB({ frameCount: 6, medianMs: 50, segmentMedianMs: 16.7 })],
          },
        ],
        'ui-reduced',
      );
      expect(shortBattleDriftErrs.some((e) => e.includes('effectiveHz drifted vs segment'))).toBe(true);

      // Repro 3.2c: --motion=both MUST check boss pool independently even when non-boss pool passes!
      const bossRegressedErrs = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal',
            motion: 'normal',
            framePacing: { medianMs: 16.7 },
            battleEntries: [
              makeB({ battleIndex: 1, isBoss: false, entranceDurationMs: 830, expectedTotalMs: 1020, expectedInputUnlockMs: 820, frameCount: 50, medianMs: 16.7 }),
              makeB({ battleIndex: 2, isBoss: true, entranceDurationMs: 1210, expectedTotalMs: 1400, expectedInputUnlockMs: 1200, frameCount: 72, medianMs: 16.7 }),
            ],
          },
          {
            runLabel: 'seed42-ui-reduced',
            motion: 'ui-reduced',
            framePacing: { medianMs: 16.7 },
            battleEntries: [
              makeB({ battleIndex: 1, isBoss: false, entranceDurationMs: 350, expectedTotalMs: 340, expectedInputUnlockMs: 340, frameCount: 20, medianMs: 16.7 }),
              // Regressed boss entrance: 1220ms >= normal 1210ms!
              makeB({ battleIndex: 2, isBoss: true, entranceDurationMs: 1220, expectedTotalMs: 1200, expectedInputUnlockMs: 1200, frameCount: 70, medianMs: 16.7 }),
            ],
          },
        ],
        'both',
      );
      expect(bossRegressedErrs.some((e) => e.includes('boss battle entrance'))).toBe(true);

      // Repro 3.3: resolveCampaignMeasuredHz includes constituent battleEntry medianMs (24Hz inside 60Hz run)
      const fp60: FramePacingSummary = {
        totalFrames: 100,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 16.8,
        p95Ms: 16.8,
        p99Ms: 16.8,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        bootFrames: 10,
        bootMaxFrameMs: 16.8,
      };
      const campHz = resolveCampaignMeasuredHz({
        framePacing: fp60,
        battleEntries: [makeB({ medianMs: 41.7, segmentMedianMs: 16.7, segmentEffectiveHz: 60 })],
      });
      expect(campHz).toBe(24);

      // Repro 3.1 + 3.4: PASSIVE_PROBE_SCRIPT skips 2 post-resume rAFs, deducts perfPauseWindows from
      // battle-entry wall duration, and computes pre-HUD isLowHz via MEDIAN (not mean)!
      const rafCallbacks: Array<(ts: number) => void> = [];
      let nowMs = 1000;
      let barHidden = true;
      let barOpacity = '0';
      const fakeWin: Record<string, unknown> = {
        requestAnimationFrame: (cb: (ts: number) => void) => {
          rafCallbacks.push(cb);
          return rafCallbacks.length;
        },
        performance: { now: () => nowMs },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
      };
      const fakeBar = {
        get hidden() {
          return barHidden;
        },
        style: {
          get opacity() {
            return barOpacity;
          },
          pointerEvents: '',
        },
      };
      const fakeMinimap = { hidden: true };
      const fakeDoc = {
        querySelector: (sel: string) =>
          sel === '.nc-binding-bar' ? fakeBar : sel === '.nc-minimap-panel' ? fakeMinimap : null,
        querySelectorAll: () => [],
      };
      const fn = new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      );
      fn(fakeWin, fakeDoc, fakeWin.performance, undefined, undefined, undefined);
      const probe = fakeWin.__ncPlaytestProbe as {
        readonly markGameplayReady: () => number;
        readonly pausePerfRecording: () => number;
        readonly resumePerfRecording: () => number;
        readonly beginBattleEntry: (total: number, hud: number, meta?: Record<string, unknown>) => void;
        readonly getBattleEntryStatus: () => BattleEntryStatus;
        readonly endBattleEntry: () => BattleEntryMetric | null;
        readonly getTelemetrySegment: () => {
          readonly framePacing: FramePacingSummary;
          readonly rawFrames: { readonly gameplayFrameDeltas: readonly number[] };
        };
      };
      const tickRaf = (stepMs: number) => {
        nowMs += stepMs;
        const cb = rafCallbacks.shift();
        if (cb) cb(nowMs);
      };
      probe.markGameplayReady();
      tickRaf(16.7);
      tickRaf(16.7);
      const framesBeforePause = probe.getTelemetrySegment().rawFrames.gameplayFrameDeltas.length;
      probe.pausePerfRecording();
      tickRaf(60);
      probe.resumePerfRecording();
      // Only the single pause-spanning rAF #1 is skipped; rAF #2 is live unpaused gameplay (never blacked out!)
      tickRaf(33.4);
      expect(probe.getTelemetrySegment().rawFrames.gameplayFrameDeltas.length).toBe(framesBeforePause);
      tickRaf(16.7);
      expect(probe.getTelemetrySegment().rawFrames.gameplayFrameDeltas.length).toBe(framesBeforePause + 1);

      // RedTeam R7 [P1] #1 non-vacuous probe check:
      // 1) Set barOpacity='' (matching checkBindingBarFull!) so recordHudVisibleIfReady() ACTUALLY runs;
      // 2) Feed 20×16.7ms + 1×250ms pre-HUD frames (mean=27.8ms -> 36Hz < 50Hz would clamp postHudPerFrameCap
      //    to 764/21 ≈ 36.4ms, whereas MEDIAN=16.7ms -> 60Hz keeps postHudPerFrameCap=50ms!);
      // 3) Pause 400ms pre-HUD + 300ms post-HUD and assert BOTH hudVisibleMs AND entranceDurationMs deduct pauses!
      probe.beginBattleEntry(1020, 764, { expectedInputUnlockMs: 820 });
      tickRaf(16.7); // anchors entranceActualStartTs
      for (let k = 0; k < 20; k += 1) {
        tickRaf(16.7);
      }
      tickRaf(250); // single spike -> mean=27.8ms (36Hz), median=16.7ms (60Hz)
      probe.pausePerfRecording();
      nowMs += 400; // 400ms pre-HUD pause window (MUST be excluded from hudVisibleMs!)
      probe.resumePerfRecording();
      tickRaf(16.7); // skipped post-pause rAF #1
      tickRaf(16.7); // skipped post-pause rAF #2
      barHidden = false;
      barOpacity = ''; // checkBindingBarFull() requires '' (empty string)!
      tickRaf(16.7); // HUD becomes visible -> recordHudVisibleIfReady() executes!
      const statusAtHud = probe.getBattleEntryStatus();
      expect(statusAtHud.hudVisible).toBe(true);
      expect(statusAtHud.hudVisibleMs).not.toBeNull();
      // Unpaused pre-HUD elapsed = 20*16.7 + 250 + 3*16.7 ≈ 634ms (raw wall ≈ 1034ms!)
      expect(statusAtHud.hudVisibleMs!).toBeGreaterThan(580);
      expect(statusAtHud.hudVisibleMs!).toBeLessThan(700);

      // Post-HUD 48ms frame: median 60Hz keeps postHudPerFrameCap=50ms -> advances by full 48ms (>42ms);
      // if buggy mean-based isLowHz had triggered, postHudPerFrameCap would clamp it to ~36.4ms!
      tickRaf(48);
      const statusAfterPostHud = probe.getBattleEntryStatus();
      expect(statusAfterPostHud.clampedElapsedSinceHudMs).toBeGreaterThan(42);
      expect(statusAfterPostHud.clampedElapsedSinceHudMs).toBeCloseTo(48, 1);

      // Post-HUD 300ms pause window -> finish entrance and verify entranceDurationMs excludes ALL 700ms paused!
      probe.pausePerfRecording();
      nowMs += 300;
      probe.resumePerfRecording();
      tickRaf(16.7); // skipped #1
      tickRaf(16.7); // skipped #2
      tickRaf(16.7); // completes effectiveRemainingAfterHudMs=56ms (48 + 16.7 = 64.7 >= 56)!
      const metric = probe.endBattleEntry();
      expect(metric).not.toBeNull();
      expect(metric!.hudVisibleMs).toBeLessThan(700);
      // Unpaused total excludes both pause windows (400 + 300ms) AND both 2-rAF cooldowns (4 * 16.7 = 66.8ms) -> ~665.4ms
      expect(metric!.entranceDurationMs).toBeGreaterThan(620);
      expect(metric!.entranceDurationMs).toBeLessThan(720);

      // Repro 3.1/3.3/3.5: validateCrossRunPerfComparability, collectCampaignHzSamples & validateRunPerfBudget
      const mixedShotNotes = validateCrossRunPerfComparability(
        [
          { runLabel: 'run1', screenshotsEnabled: false },
          { runLabel: 'run2', screenshotsEnabled: true },
        ],
        'campaign',
      );
      expect(mixedShotNotes.some((n) => n.includes('mixed screenshotsEnabled'))).toBe(true);
      expect(
        validateCrossRunPerfComparability(
          [
            { runLabel: 'run1', screenshotsEnabled: false },
            { runLabel: 'run2', screenshotsEnabled: false },
          ],
          'campaign',
        ),
      ).toEqual([]);

      const campCrossMotionSamples = collectCampaignHzSamples([
        {
          run1: { runLabel: 'camp-normal-run1', framePacing: fp60 },
          run2: null,
        },
        {
          run1: {
            runLabel: 'camp-os-run1',
            framePacing: { ...fp60, medianMs: 20.8, effectiveHz: 48, maxFrameMs: 21, p95Ms: 21, p99Ms: 21, over20ms: 100 },
          },
          run2: null,
        },
      ]);
      expect(
        validateCrossRunHzComparability(campCrossMotionSamples, 'campaign-suite').some((e) =>
          e.includes('non-comparable effectiveHz'),
        ),
      ).toBe(true);

      const badPerfErrs = validateRunPerfBudget({
        runLabel: 'stalled-run',
        framePacing: {
          totalFrames: 120,
          medianMs: 16.7,
          effectiveHz: 60,
          maxFrameMs: 68,
          p95Ms: 16.8,
          p99Ms: 16.8,
          over20ms: 1,
          over33ms: 1,
          over50ms: 1,
          droppedFramesVsMedian: 1,
          maxExcessOverMedianMs: 51.3,
          bootFrames: 10,
          bootMaxFrameMs: 16.8,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 1,
          gameplayMaxMs: 65,
          gameplayTotalMs: 65,
          totalCount: 1,
          maxDurationMs: 65,
        },
      });
      expect(badPerfErrs.some((e) => e.includes('gameplay LongTask(s)'))).toBe(true);
      expect(badPerfErrs.some((e) => e.includes('gameplay frame(s) > 50ms'))).toBe(true);
    });

    it('#27 (Audit R4 Cat-1: R51 compact chip, 7-mode battleReward, [0] codex-only bind, f3_abyss boss charge & zero-damage support WuXing)', () => {
      // Repro #1 (R51 compact chip): PASSIVE_PROBE_SCRIPT readDom() MUST parse compact chips
      // `▲契+5%` and `▼契-19%` (no `修`, no spaces) into bindingBonusPct === 5 and -19!
      const compactChips: Array<{ hidden: boolean; textContent: string }> = [
        { hidden: false, textContent: '基础25%' },
        { hidden: false, textContent: '▲契+5%' },
      ];
      const compactProbeWin: Record<string, unknown> = {
        requestAnimationFrame: () => 1,
        performance: { now: () => 0 },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
      };
      const compactProbeDoc = {
        querySelector: (sel: string) => {
          if (sel === '.nc-binding-bar') {
            return { hidden: false, style: { opacity: '', pointerEvents: '' } };
          }
          if (sel === '.nc-binding-chance-value') return { textContent: '30%' };
          return null;
        },
        querySelectorAll: (sel: string) =>
          sel === '.nc-binding-factors .nc-factor-chip' ? compactChips : [],
      };
      const initCompactProbe = new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      );
      initCompactProbe(
        compactProbeWin,
        compactProbeDoc,
        compactProbeWin.performance,
        undefined,
        undefined,
        undefined,
      );
      const readCompactDom = (
        compactProbeWin.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot }
      ).readDom;
      expect(readCompactDom().bindingBonusPct).toBe(5);
      compactChips[1]!.textContent = '▼契-19%';
      expect(readCompactDom().bindingBonusPct).toBe(-19);
      compactChips[1]!.hidden = true;
      expect(readCompactDom().bindingBonusPct).toBeNull();

      // Repro #2 (`battleRewardMode` 7-mode default & `pendingBattleReward`):
      const defaultShadow = createShadowRun(42, 5);
      expect(defaultShadow.battleRewardMode).toBe(true);
      expect(createShadowRun(42, 5, { vaultMode: false }).battleRewardMode).toBe(true);
      const battleRewardOffQuery = serializeBrowserRunModeQuery({
        ...DEFAULT_BROWSER_RUN_MODE_FLAGS,
        battleRewardMode: false,
        explicitOverrides: { battleRewardMode: false },
      });
      expect(battleRewardOffQuery).toContain('battleReward=0');

      const battleRewardShadow: RunState = {
        ...defaultShadow,
        phase: 'explore',
        pendingBattleReward: {
          encounterId: 'enc_f1_elite_rust',
          source: 'elite',
          relicIds: [CONTENT_PACK.relics[0]!.id, CONTENT_PACK.relics[1]!.id],
        },
      };
      const rewardPlan = decideExploreAction(battleRewardShadow, {
        stepsOnFloor: 3,
        battlesOnFloor: 1,
      });
      expect(rewardPlan.simInput.type).toBe('choose_reward');
      expect(rewardPlan.keys).toHaveLength(1);
      expect(['Digit1', 'Digit2', 'Digit3', 'Digit0']).toContain(rewardPlan.keys[0]);

      const makeExploreDomForReward = (
        state: RunState,
        overrides?: Partial<DomSnapshot>,
      ): DomSnapshot => ({
        ready: true,
        floorBadgeText: `第 ${state.floor}/${state.maxFloors} 层`,
        floor: state.floor,
        maxFloors: state.maxFloors,
        stepCount: state.stats.stepsTaken,
        relicCount: state.relics.length,
        relicIds: state.relics.map((r) => r.id),
        codexPactedCount: state.codex.pactedSpeciesCount,
        minimapHidden: false,
        playerX: state.dungeon.playerPos.x,
        playerY: state.dungeon.playerPos.y,
        motionBtnText: '动画：完整',
        motionBtnTitle: '动画：完整',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: false,
        bindingTargetName: '',
        bindingChancePct: null,
        conditionPillState: 'hidden',
        whisperBarVisible: false,
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: true,
        sanctuaryOpen: false,
        vaultOpen: false,
        vaultOptionCount: 0,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: state.party.members.map((m, idx) => ({
          index: idx,
          empty: false,
          active: idx === state.party.activeIndex,
          name: SPECIES_BY_ID.get(m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
        ...overrides,
      });
      expect(
        verifyDomMatchesShadow(
          makeExploreDomForReward(battleRewardShadow, { shrineOpen: true, whisperBarVisible: false }),
          battleRewardShadow,
        ),
      ).toEqual([]);
      expect(
        verifyDomMatchesShadow(
          makeExploreDomForReward(battleRewardShadow, { shrineOpen: false, whisperBarVisible: false }),
          battleRewardShadow,
        ).length,
      ).toBeGreaterThan(0);
      expect(
        verifyDomMatchesShadow(
          makeExploreDomForReward(battleRewardShadow, { shrineOpen: true, whisperBarVisible: true }),
          battleRewardShadow,
        ).some((e) => e.includes('.nc-whisper-bar hidden')),
      ).toBe(true);

      // Repro #3 (`[0]` codex-only bind): 3/3 healthy squad of rare/uncommon species binding a
      // lower-rarity common unbound target MUST choose `-1` (Digit0 codex-only bind, preserving squad!).
      const codexOnlyMembers: readonly CreatureInstance[] = [
        makeEnemy('echo_chime', 'ally-chime-rare', 'front'), // rare
        makeEnemy('corrode_rust', 'ally-rust-uncommon', 'back'), // uncommon
        makeEnemy('seal_vermilion', 'ally-verm-uncommon', 'back'), // uncommon
      ];
      const resolvePactSlot: (
        members: readonly CreatureInstance[],
        activeIndex: number,
        targetSpeciesId?: string,
      ) => number = resolveRecommendedPactReplaceSlot;
      expect(resolvePactSlot(codexOnlyMembers, 0, 'seal_stele')).toBe(-1);

      const commonBindTarget = makeEnemy('seal_stele', 'foe-common-codex', 'front', {
        hp: 50,
        maxHp: 50,
        weakness: 2,
        hostility: 0,
      });
      const codexOnlyBase = makeBattleRunState({
        enemies: [commonBindTarget],
        activeIndex: 0,
        turn: 2,
        chanceBp: 6000,
        conditionMet: true,
        bondCondition: null,
      });
      const codexOnlyState: RunState = {
        ...codexOnlyBase,
        codex: { ...codexOnlyBase.codex, entries: {}, pactedSpeciesCount: 0 },
        party: { members: codexOnlyMembers, activeIndex: 0, maxSize: 3 },
        battle: { ...codexOnlyBase.battle!, encounterId: 'enc_codex_only_test' },
      };
      const codexOnlyPlan = decideBattleAction(codexOnlyState, new BattleUiMirror());
      expect(codexOnlyPlan.expectsPactReplaceModal).toBe(true);
      expect(codexOnlyPlan.keys).toEqual(['KeyP', 'Digit0']);
      expect(codexOnlyPlan.simInput).toEqual({
        type: 'attempt_pact',
        targetIndex: 0,
        replaceSlotIndex: -1,
      });

      // Repro #4 (`f3_abyss` `bossState.charge` tactics):
      const abyssBoss = makeEnemy('corrode_abyss', 'boss-f3-abyss', 'front', {
        hp: 140,
        maxHp: 200,
        shield: 26,
        def: 11,
      });
      const siltAdd = makeEnemy('corrode_silt', 'add-f3-silt', 'back', {
        hp: 60,
        maxHp: 60,
        shield: 0,
      });
      const makeAbyssBossState = (remainingTurns: number): BossBattleState => {
        const charge: BossChargeState = {
          ultimateId: 'abyss_deluge',
          element: 'water',
          targetRow: 'all',
          basePower: 48,
          pierceShield: false,
          remainingTurns,
          totalTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 1,
          applyCorrode: 2,
          applyWeakness: 1,
        };
        return {
          archetypeId: 'f3_abyss',
          bossUid: abyssBoss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge,
        };
      };

      // Case A: remainingTurns === 1, bound boss + unbound add corrode_silt, active shield-breaker:
      // MUST NOT [Tab] away to pact add; targets boss (targetIndex: 0) to break shield!
      const rustBreaker = makeEnemy('corrode_rust', 'ally-rust-breaker', 'front', {
        hp: 100,
        maxHp: 100,
        shield: 12,
        atk: 20,
        charge: 2,
      });
      const caseABase = makeBattleRunState({
        enemies: [abyssBoss, siltAdd],
        activeIndex: 0,
        turn: 3,
        isBoss: true,
        pactedSpeciesIds: ['corrode_abyss'],
        chanceBp: 3000,
        conditionMet: false,
        bondCondition: { kind: 'min_weakness', value: 3 },
      });
      const caseAState: RunState = {
        ...caseABase,
        floor: 3,
        party: { ...caseABase.party, activeIndex: 0, members: [rustBreaker] },
        battle: {
          ...caseABase.battle!,
          encounterId: 'enc_f3_boss_abyss',
          isBoss: true,
          bossState: makeAbyssBossState(1),
        },
      };
      const planA = decideBattleAction(caseAState, new BattleUiMirror());
      expect(planA.keys).not.toContain('Tab');
      expect(planA.simInput).toMatchObject({ type: 'use_skill', targetIndex: 0 });
      const afterA = stepShadow(caseAState, planA.simInput);
      expect(afterA.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);

      // Case B: remainingTurns === 1, unbound boss chanceBp: 5000, breakable shield:
      // MUST break boss shield (`boss_charge_interrupted`) instead of `attempt_pact`,
      // and MUST prefer non-piercing `corrode_rend` over higher-scoring `pierceShield: true` `ember_furnace`!
      const pierceVsBreakAlly = makeEnemy('corrode_rust', 'ally-pierce-vs-break', 'front', {
        hp: 100,
        maxHp: 100,
        shield: 12,
        atk: 20,
        charge: 1,
        skillIds: ['ember_furnace', 'corrode_rend'],
      });
      const caseBBase = makeBattleRunState({
        enemies: [abyssBoss],
        activeIndex: 0,
        turn: 3,
        isBoss: true,
        chanceBp: 5000,
        conditionMet: true,
        bondCondition: null,
      });
      const caseBState: RunState = {
        ...caseBBase,
        floor: 3,
        codex: { ...caseBBase.codex, entries: {}, pactedSpeciesCount: 0 },
        party: { ...caseBBase.party, activeIndex: 0, members: [pierceVsBreakAlly] },
        battle: {
          ...caseBBase.battle!,
          encounterId: 'enc_f3_boss_abyss',
          isBoss: true,
          bossState: makeAbyssBossState(1),
        },
      };
      const planB = decideBattleAction(caseBState, new BattleUiMirror());
      expect(planB.simInput).toMatchObject({ type: 'use_skill', skillIndex: 1, targetIndex: 0 });
      expect(planB.reason).toContain('corrode_rend');
      const afterB = stepShadow(caseBState, planB.simInput);
      expect(afterB.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);

      // Case B2 (Audit R5 Finding #4 — genuinely discriminating `hasPierceShield` -120 guard):
      // Bound `f3_abyss` (water, shield: 60, def: 15, remainingTurns: 2) so NEITHER skill interrupts on T1
      // (`+350` cannot mask the score delta): `seal_wash` chips shield without `strip_shield` (score ~113)
      // while `ember_furnace` (earth > water, `pierceShield: true`) deals 0 shield dmg (score 148 WITHOUT
      // `-120` penalty vs 28 WITH `-120` penalty). Deleting the `hasPierceShield` penalty MUST flip this test RED!
      const highShieldAbyssB2 = makeEnemy('corrode_abyss', 'boss-f3-abyss-b2', 'front', {
        hp: 220,
        maxHp: 220,
        shield: 60,
        def: 15,
      });
      const pierceDiscriminatorAlly = makeEnemy('corrode_rust', 'ally-pierce-discrim', 'front', {
        hp: 100,
        maxHp: 100,
        shield: 12,
        atk: 12,
        charge: 1,
        skillIds: ['ember_furnace', 'seal_wash'],
      });
      const caseB2Base = makeBattleRunState({
        enemies: [highShieldAbyssB2],
        activeIndex: 0,
        turn: 2,
        isBoss: true,
        pactedSpeciesIds: ['corrode_abyss'],
      });
      const caseB2State: RunState = {
        ...caseB2Base,
        floor: 3,
        party: { ...caseB2Base.party, activeIndex: 0, members: [pierceDiscriminatorAlly] },
        battle: {
          ...caseB2Base.battle!,
          encounterId: 'enc_f3_boss_abyss',
          isBoss: true,
          bossState: {
            ...makeAbyssBossState(2),
            bossUid: highShieldAbyssB2.uid,
          },
        },
      };
      // Non-vacuous sanity: neither skill triggers boss_charge_interrupted on T1; ember_furnace removes 0 shield while seal_wash chips shield > 0
      const afterFurnaceB2 = stepShadow(caseB2State, { type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      const afterWashB2 = stepShadow(caseB2State, { type: 'use_skill', skillIndex: 1, targetIndex: 0 });
      expect(afterFurnaceB2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(afterWashB2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      expect(afterFurnaceB2.battle?.enemies[0]?.shield).toBe(60);
      expect(afterWashB2.battle?.enemies[0]?.shield ?? 60).toBeLessThan(60);
      const planB2 = decideBattleAction(caseB2State, new BattleUiMirror());
      expect(planB2.simInput).toMatchObject({ type: 'use_skill', skillIndex: 1 });
      expect(planB2.reason).toContain('seal_wash');

      // Case C: remainingTurns === 2, active lacks shield-break, bench has healthy uncountered
      // `strip_shield` ally (`corrode_rust`, metal vs water boss) -> switches in bench breaker!
      const nonBreakerActive = makeEnemy('echo_well', 'ally-well-no-break', 'front', {
        hp: 90,
        maxHp: 90,
        shield: 10,
        atk: 12,
        charge: 1,
        skillIds: ['echo_ripple', 'echo_lullaby'],
      });
      const benchRustBreaker = makeEnemy('corrode_rust', 'ally-rust-bench', 'back', {
        hp: 100,
        maxHp: 100,
        shield: 12,
        atk: 20,
        charge: 1,
      });
      const caseCBase = makeBattleRunState({
        enemies: [abyssBoss],
        activeIndex: 0,
        turn: 3,
        isBoss: true,
        pactedSpeciesIds: ['corrode_abyss'],
        chanceBp: 3000,
        conditionMet: false,
        bondCondition: { kind: 'min_weakness', value: 3 },
      });
      const caseCState: RunState = {
        ...caseCBase,
        floor: 3,
        party: {
          ...caseCBase.party,
          activeIndex: 0,
          members: [nonBreakerActive, benchRustBreaker],
        },
        battle: {
          ...caseCBase.battle!,
          encounterId: 'enc_f3_boss_abyss',
          isBoss: true,
          bossState: makeAbyssBossState(2),
        },
      };
      const planC = decideBattleAction(caseCState, new BattleUiMirror());
      expect(planC.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
      expect(planC.keys).toEqual(['Digit2']);

      // Case D (RedTeam Audit-R4 Closure [P1]): gameover preview on unbreakable remainingTurns === 1
      // MUST NOT fabricate activeCanInterruptBossCharge=true and suppress a run-saving high-chance pact!
      const highShieldBoss = makeEnemy('corrode_abyss', 'boss-f3-abyss', 'front', {
        hp: 160,
        maxHp: 200,
        shield: 90,
        def: 15,
      });
      const fragileActiveForPact = makeEnemy('echo_well', 'ally-fragile-pact', 'front', {
        hp: 25,
        maxHp: 90,
        shield: 0,
        atk: 10,
        charge: 0,
        skillIds: ['echo_ripple'],
      });
      const caseDBase = makeBattleRunState({
        enemies: [highShieldBoss],
        activeIndex: 0,
        turn: 4,
        isBoss: true,
        pactedSpeciesIds: [],
        chanceBp: 9000,
        conditionMet: true,
        bondCondition: null,
      });
      const caseDState: RunState = {
        ...caseDBase,
        floor: 3,
        codex: { ...caseDBase.codex, entries: {}, pactedSpeciesCount: 0 },
        party: { ...caseDBase.party, activeIndex: 0, members: [fragileActiveForPact] },
        battle: {
          ...caseDBase.battle!,
          encounterId: 'enc_f3_boss_abyss',
          isBoss: true,
          bossState: makeAbyssBossState(1),
        },
      };
      // Sanity: casting echo_ripple truly leads to gameover (party wipe by abyss_deluge)
      expect(
        stepShadow(caseDState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }).phase,
      ).toBe('gameover');
      const planD = decideBattleAction(caseDState, new BattleUiMirror());
      expect(planD.simInput).toMatchObject({ type: 'attempt_pact', targetIndex: 0 });

      // Case E (RedTeam Audit-R4 Closure [P1]): non-shield_break interruptKind boss (`counter_element`)
      // whose small shield breaks to 0 via neutral Metal attacker (NOT emitting boss_charge_interrupted)
      // MUST NOT suppress high-chance attempt_pact!
      const smallShieldBoss = makeEnemy('corrode_abyss', 'boss-f3-abyss', 'front', {
        hp: 160,
        maxHp: 200,
        shield: 5,
        def: 10,
      });
      const caseEState: RunState = {
        ...caseDBase,
        floor: 3,
        codex: { ...caseDBase.codex, entries: {}, pactedSpeciesCount: 0 },
        party: { ...caseDBase.party, activeIndex: 0, members: [rustBreaker] },
        battle: {
          ...caseDBase.battle!,
          encounterId: 'enc_f3_boss_abyss',
          isBoss: true,
          enemies: [smallShieldBoss],
          bossState: {
            ...makeAbyssBossState(1),
            charge: {
              ...makeAbyssBossState(1).charge!,
              interruptKinds: ['counter_element'],
            },
          },
        },
      };
      // Non-vacuous sanity: neutral Metal breaks shield to 0 WITHOUT emitting boss_charge_interrupted
      const afterBreakE = stepShadow(caseEState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      expect(afterBreakE.battle?.enemies[0]?.shield ?? 0).toBe(0);
      expect(afterBreakE.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      const planE = decideBattleAction(caseEState, new BattleUiMirror());
      expect(planE.simInput).toMatchObject({ type: 'attempt_pact', targetIndex: 0 });

      // Case F (RedTeam Audit-R4 Closure [P1]): Section 4c bench shield-breaker lookahead MUST NOT
      // treat a suicidal followPreview.phase === 'gameover' as full shield break!
      const suicidalBenchStripper = makeEnemy('corrode_rust', 'ally-suicidal-bench', 'back', {
        hp: 15,
        maxHp: 20, // >= 55% HP ratio so it passes initial health filter, survives free T1 switch, but wipes on T2 abyss_deluge!
        shield: 0,
        atk: 10,
        charge: 0,
        skillIds: ['corrode_rend'], // cannot break 90 shield -> followPreview triggers gameover!
      });
      const fragileActiveForBenchLookahead = makeEnemy('echo_well', 'ally-fragile-bench-check', 'front', {
        hp: 20,
        maxHp: 30,
        shield: 0,
        atk: 12,
        charge: 0,
        skillIds: ['echo_ripple'],
      });
      const caseFState: RunState = {
        ...caseCBase,
        floor: 3,
        party: {
          ...caseCBase.party,
          activeIndex: 0,
          members: [fragileActiveForBenchLookahead, suicidalBenchStripper],
        },
        battle: {
          ...caseCBase.battle!,
          encounterId: 'enc_f3_boss_abyss',
          isBoss: true,
          enemies: [highShieldBoss],
          bossState: makeAbyssBossState(2),
        },
      };
      // Non-vacuous sanity: switching into suicidalBenchStripper then casting corrode_rend wipes the party!
      const swF = stepShadow(caseFState, { type: 'switch_active', memberIndex: 1 });
      expect(swF.phase).toBe('battle');
      expect(stepShadow(swF, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }).phase).toBe('gameover');
      const planF = decideBattleAction(caseFState, new BattleUiMirror());
      expect(planF.simInput.type).not.toBe('switch_active');

      // Repro #5 (Zero-damage support/heal skills skip offensive WuXing +85/-55):
      // (a) echo_sheng (80/80 HP, 20 shield, Turn 10) vs bound seal_stele (Earth):
      //     MUST cast attacking echo_shatter, NOT wood ally_all 0-dmg echo_chorus!
      const earthStele = makeEnemy('seal_stele', 'foe-earth-stele', 'front', {
        hp: 80,
        maxHp: 104,
        shield: 0,
        statuses: [],
      });
      const shengUnit = makeEnemy('echo_sheng', 'ally-echo-sheng', 'front', {
        hp: 80,
        maxHp: 80,
        shield: 20,
        charge: 2,
        skillIds: ['echo_chorus', 'echo_shatter'],
      });
      const shengBase = makeBattleRunState({
        enemies: [earthStele],
        activeIndex: 0,
        turn: 10,
        pactedSpeciesIds: ['seal_stele'],
      });
      const shengState: RunState = {
        ...shengBase,
        party: { ...shengBase.party, activeIndex: 0, members: [shengUnit] },
        battle: { ...shengBase.battle!, encounterId: 'enc_wuxing_support_sheng' },
      };
      const shengPlan = decideBattleAction(shengState, new BattleUiMirror());
      expect(shengPlan.simInput).toMatchObject({ type: 'use_skill', skillIndex: 1 });
      expect(shengPlan.reason).toContain('echo_shatter');
      expect(shengPlan.reason).not.toContain('echo_chorus');

      // (b) echo_well (14/70 HP) vs bound seal_stele (Earth):
      //     MUST cast healing water ally_all echo_lullaby (skipping -55 WuXing), NOT echo_ripple!
      const wellUnit = makeEnemy('echo_well', 'ally-echo-well', 'front', {
        hp: 14,
        maxHp: 70,
        shield: 0,
        charge: 1,
      });
      const wellBase = makeBattleRunState({
        enemies: [earthStele],
        activeIndex: 0,
        turn: 2,
        pactedSpeciesIds: ['seal_stele'],
      });
      const wellState: RunState = {
        ...wellBase,
        party: { ...wellBase.party, activeIndex: 0, members: [wellUnit] },
        battle: { ...wellBase.battle!, encounterId: 'enc_wuxing_support_well' },
      };
      const wellPlan = decideBattleAction(wellState, new BattleUiMirror());
      expect(wellPlan.simInput).toMatchObject({ type: 'use_skill', skillIndex: 1 });
      expect(wellPlan.reason).toContain('echo_lullaby');
      expect(wellPlan.reason).not.toContain('echo_ripple');
    });

    it('#28 (Audit R4 Cat-3: WalkBurst perf, ReloadSegment budget/0-frame, Suite/Campaign battleEntry Hz, 0Hz preset & Probe pauseDepth/cooldown/sub-frame)', () => {
      const fp60: FramePacingSummary = {
        totalFrames: 60,
        medianMs: 16.67,
        effectiveHz: 60,
        maxFrameMs: 16.8,
        p95Ms: 16.8,
        p99Ms: 16.8,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.13,
        bootFrames: 5,
        bootMaxFrameMs: 16.8,
      };
      const emptyLongTasks = {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      };
      const makeBattleMetric = (ov?: Partial<BattleEntryMetric>): BattleEntryMetric => ({
        battleIndex: 1,
        segmentBattleIndex: 1,
        floor: 1,
        isBoss: false,
        speciesId: 'echo_eave',
        expectedTotalMs: 1020,
        expectedInputUnlockMs: 820,
        hudVisibleMs: 820,
        entranceDurationMs: 830,
        frameCount: 49,
        medianMs: 16.7,
        segmentMedianMs: 16.7,
        segmentEffectiveHz: 60,
        maxFrameMs: 16.8,
        p95FrameMs: 16.8,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        framesOver20ms: 0,
        framesOver33ms: 0,
        framesOver50ms: 0,
        longTasksCount: 0,
        longTasksMaxMs: 0,
        ...ov,
      });

      // Repro #11 (`aggregateProbeTelemetry` 0-frame reload segment):
      // 2-segment array where segment 1 has 0 frames (totalFrames: 0, effectiveHz: 0) and
      // segment 2 has 60Hz MUST populate `segmentHzDriftWarning`!
      const zeroFrameSeg: ProbeTelemetrySegment = {
        errors: [],
        warnings: [],
        framePacing: {
          totalFrames: 0,
          medianMs: 0,
          effectiveHz: 0,
          maxFrameMs: 0,
          p95Ms: 0,
          p99Ms: 0,
          over20ms: 0,
          over33ms: 0,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 0,
          bootFrames: 0,
          bootMaxFrameMs: 0,
        },
        longTasks: emptyLongTasks,
        battleEntries: [],
        rawFrames: { gameplayFrameDeltas: [], bootFrameDeltas: [] },
      };
      const sixtyHzSeg: ProbeTelemetrySegment = {
        errors: [],
        warnings: [],
        framePacing: fp60,
        longTasks: emptyLongTasks,
        battleEntries: [],
        rawFrames: {
          gameplayFrameDeltas: Array.from({ length: 60 }, () => 16.67),
          bootFrameDeltas: [],
        },
      };
      const zeroSegAgg = aggregateProbeTelemetry([zeroFrameSeg, sixtyHzSeg]);
      expect(zeroSegAgg.segmentHzDriftWarning).toBeDefined();
      expect(zeroSegAgg.segmentHzDriftWarning!.length).toBeGreaterThan(0);

      // Repro #12a (`collectSuiteHzSamples` & `collectCampaignHzSamples`):
      // A 60Hz PlaythroughSummary containing a 24Hz (medianMs: 41.7) battleEntry MUST include 24Hz
      // in BOTH collectSuiteHzSamples and collectCampaignHzSamples!
      const runWith24HzBattle: Pick<
        PlaythroughSummary,
        'runLabel' | 'framePacing' | 'reloadSegments' | 'battleEntries'
      > = {
        runLabel: 'seed42-normal-run1',
        framePacing: fp60,
        battleEntries: [
          makeBattleMetric({
            frameCount: 20,
            medianMs: 41.7,
            segmentMedianMs: 16.7,
            segmentEffectiveHz: 60,
          }),
        ],
      };
      const suiteHzSamples = collectSuiteHzSamples([runWith24HzBattle], []);
      expect(suiteHzSamples.some((s) => s.effectiveHz === 24)).toBe(true);
      const campaignHzSamples = collectCampaignHzSamples([
        { run1: runWith24HzBattle, run2: null },
      ]);
      expect(campaignHzSamples.some((s) => s.effectiveHz === 24)).toBe(true);

      // Repro #12b (`validateBattleEntries(..., 'both')` 0Hz preset):
      // When ui-reduced has battleEntries.length > 0 with medianMs: 0, segmentMedianMs: undefined,
      // and framePacing.medianMs: 0, validateBattleEntries MUST return an error!
      const zeroHzPresetErrs = validateBattleEntries(
        [
          {
            runLabel: 'seed42-normal',
            motion: 'normal',
            framePacing: { medianMs: 16.7 },
            battleEntries: [makeBattleMetric()],
          },
          {
            runLabel: 'seed42-ui-reduced-0hz',
            motion: 'ui-reduced',
            framePacing: { medianMs: 0 },
            battleEntries: [
              makeBattleMetric({
                expectedTotalMs: 340,
                expectedInputUnlockMs: 340,
                hudVisibleMs: 340,
                entranceDurationMs: 350,
                frameCount: 20,
                medianMs: 0,
                segmentMedianMs: undefined,
                segmentEffectiveHz: undefined,
                maxFrameMs: 0,
                p95FrameMs: 0,
                maxExcessOverMedianMs: 0,
              }),
            ],
          },
        ],
        'both',
      );
      expect(zeroHzPresetErrs.length).toBeGreaterThan(0);

      // Repro #13 (`PASSIVE_PROBE_SCRIPT` re-entrant `pauseDepth` + unified 2-rAF cooldown pause window):
      const rafCallbacks: Array<(ts: number) => void> = [];
      let nowMs = 1000;
      let barHidden = true;
      let barOpacity = '0';
      let emitLongTask: ((startTime: number, duration: number) => void) | null = null;
      class FakePerformanceObserver {
        private readonly cb: (list: {
          getEntries: () => Array<{ startTime: number; duration: number; name: string }>;
        }) => void;
        public constructor(
          cb: (list: {
            getEntries: () => Array<{ startTime: number; duration: number; name: string }>;
          }) => void,
        ) {
          this.cb = cb;
        }
        public observe(): void {
          emitLongTask = (startTime: number, duration: number) => {
            this.cb({
              getEntries: () => [{ startTime, duration, name: 'self' }],
            });
          };
        }
      }
      const pauseWin: Record<string, unknown> = {
        requestAnimationFrame: (cb: (ts: number) => void) => {
          rafCallbacks.push(cb);
          return rafCallbacks.length;
        },
        performance: { now: () => nowMs },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
      };
      const pauseBar = {
        get hidden() {
          return barHidden;
        },
        style: {
          get opacity() {
            return barOpacity;
          },
          pointerEvents: '',
        },
      };
      const pauseDoc = {
        querySelector: (sel: string) =>
          sel === '.nc-binding-bar'
            ? pauseBar
            : sel === '.nc-minimap-panel'
              ? { hidden: true }
              : null,
        querySelectorAll: () => [],
      };
      const initPauseProbe = new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      );
      initPauseProbe(
        pauseWin,
        pauseDoc,
        pauseWin.performance,
        undefined,
        FakePerformanceObserver,
        undefined,
      );
      const pauseProbe = pauseWin.__ncPlaytestProbe as {
        readonly markGameplayReady: () => number;
        readonly pausePerfRecording: () => number;
        readonly resumePerfRecording: () => number;
        readonly beginBattleEntry: (
          total: number,
          hud: number,
          meta?: Record<string, unknown>,
        ) => void;
        readonly getBattleEntryStatus: () => BattleEntryStatus;
        readonly endBattleEntry: () => BattleEntryMetric | null;
        readonly getTelemetrySegment: () => ProbeTelemetrySegment;
      };
      const tickPauseRaf = (stepMs: number): void => {
        nowMs += stepMs;
        const cb = rafCallbacks.shift();
        if (cb) cb(nowMs);
      };
      expect(emitLongTask).not.toBeNull();
      pauseProbe.markGameplayReady();
      tickPauseRaf(16.7);
      tickPauseRaf(16.7);
      const framesBeforeNestedPause =
        pauseProbe.getTelemetrySegment().rawFrames.gameplayFrameDeltas.length;
      // Pause twice, resume once -> depth stays 1 (STILL paused!):
      // BOTH a 95ms rAF frame AND a 70ms LongTask MUST remain ignored until the 2nd resume!
      pauseProbe.pausePerfRecording();
      pauseProbe.pausePerfRecording();
      pauseProbe.resumePerfRecording();
      emitLongTask!(nowMs + 10, 70);
      tickPauseRaf(16.7);
      tickPauseRaf(16.7);
      tickPauseRaf(95);
      const segWhileNestedPaused = pauseProbe.getTelemetrySegment();
      expect(segWhileNestedPaused.rawFrames.gameplayFrameDeltas.length).toBe(
        framesBeforeNestedPause,
      );
      expect(segWhileNestedPaused.framePacing.maxFrameMs).toBeLessThan(50);
      expect(segWhileNestedPaused.longTasks.gameplayCount).toBe(0);

      // Final 2nd resume exits pause -> after 1 pause-spanning rAF, normal rAF recording resumes immediately
      pauseProbe.resumePerfRecording();
      tickPauseRaf(16.7); // pause-spanning rAF #1 (skipped)
      tickPauseRaf(16.7); // first resumed live frame (recorded!)
      expect(pauseProbe.getTelemetrySegment().rawFrames.gameplayFrameDeltas.length).toBe(
        framesBeforeNestedPause + 1,
      );

      // Unified 1-rAF pause-spanning window clamped by [R76-1] (`MAX_POST_RESUME_RAF_DRAIN_MS = 24`):
      // (a) A pause-overlapping compositor LongTask (started inside pause, finishing <= 20ms after resume)
      //     during a normal 20ms post-resume drain rAF MUST be excluded AND pause+drain time MUST NOT inflate entranceDurationMs.
      barHidden = true;
      barOpacity = '0';
      pauseProbe.beginBattleEntry(1020, 764, { expectedInputUnlockMs: 820 });
      tickPauseRaf(16.7); // anchors entranceActualStartTs
      for (let i = 0; i < 5; i += 1) {
        tickPauseRaf(16.7); // 83.5ms unpaused pre-HUD
      }
      pauseProbe.pausePerfRecording();
      nowMs += 200; // 200ms explicit pause
      const pauseTailLtStart = nowMs - 40; // 40ms inside pause, 20ms tail after resume (>50% paused)
      pauseProbe.resumePerfRecording();
      tickPauseRaf(20); // normal 60Hz skipped pause-spanning rAF #1 (<= 24ms drain clamp)
      emitLongTask!(pauseTailLtStart, 60); // pause-dominated compositor LongTask -> MUST be excluded
      barHidden = false;
      barOpacity = '';
      tickPauseRaf(16.7); // HUD visible (~100.2ms unpaused)
      tickPauseRaf(30);
      tickPauseRaf(30); // finishes entrance (~160.2ms unpaused)
      const cooldownMetric = pauseProbe.endBattleEntry();
      expect(cooldownMetric).not.toBeNull();
      expect(pauseProbe.getTelemetrySegment().longTasks.gameplayCount).toBe(0);
      expect(cooldownMetric!.longTasksCount).toBe(0);
      expect(cooldownMetric!.entranceDurationMs).toBeGreaterThan(120);
      expect(cooldownMetric!.entranceDurationMs).toBeLessThan(200);

      // (b) [R76-1]: A genuine 70ms post-resume LongTask starting strictly AFTER resumePerfRecording()
      //     during a delayed +80ms post-resume rAF MUST NOT be swallowed!
      barHidden = true;
      barOpacity = '0';
      pauseProbe.beginBattleEntry(1020, 764, { expectedInputUnlockMs: 820 });
      tickPauseRaf(16.7);
      pauseProbe.pausePerfRecording();
      nowMs += 200;
      pauseProbe.resumePerfRecording();
      const postResumeStallStart = nowMs + 5;
      tickPauseRaf(80); // delayed +80ms rAF -> pause window clamped at resumeFloor + 24ms
      emitLongTask!(postResumeStallStart, 70); // strictly post-resume [resume+5, resume+75] -> MUST be preserved!
      barHidden = false;
      barOpacity = '';
      tickPauseRaf(16.7);
      const stallMetric = pauseProbe.endBattleEntry();
      expect(stallMetric).not.toBeNull();
      expect(pauseProbe.getTelemetrySegment().longTasks.gameplayCount).toBe(1);
      expect(stallMetric!.longTasksCount).toBe(1);
      expect(stallMetric!.longTasksMaxMs).toBe(70);

      // Repro #14 (`PASSIVE_PROBE_SCRIPT` sub-frame `effectiveDt` filter):
      // Triggering beginBattleEntry() 2ms before next rAF (prevRafTs=100, start=114.7, ts=116.7 ->
      // effectiveDt=2ms) MUST NOT push the 2ms partial slice into frameDeltas or increment preHudFrames!
      const subRafCbs: Array<(ts: number) => void> = [];
      let subNowMs = 83.3;
      let subBarHidden = true;
      let subBarOpacity = '0';
      let subKeydownHandler: (() => void) | null = null;
      const subWin: Record<string, unknown> = {
        requestAnimationFrame: (cb: (ts: number) => void) => {
          subRafCbs.push(cb);
          return subRafCbs.length;
        },
        performance: { now: () => subNowMs },
        addEventListener: (ev: string, cb: () => void) => {
          if (ev === 'keydown') {
            subKeydownHandler = cb;
          }
        },
        matchMedia: () => ({ matches: false }),
      };
      const subBar = {
        get hidden() {
          return subBarHidden;
        },
        style: {
          get opacity() {
            return subBarOpacity;
          },
          pointerEvents: '',
        },
      };
      const subDoc = {
        querySelector: (sel: string) =>
          sel === '.nc-binding-bar'
            ? subBar
            : sel === '.nc-minimap-panel'
              ? { hidden: false }
              : null,
        querySelectorAll: () => [],
      };
      const initSubProbe = new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      );
      initSubProbe(subWin, subDoc, subWin.performance, undefined, undefined, undefined);
      const subProbe = subWin.__ncPlaytestProbe as {
        readonly markGameplayReady: () => number;
        readonly beginBattleEntry: (
          total: number,
          hud: number,
          meta?: Record<string, unknown>,
        ) => void;
        readonly getBattleEntryStatus: () => BattleEntryStatus;
        readonly endBattleEntry: () => BattleEntryMetric | null;
      };
      const tickSubRafTo = (targetTs: number): void => {
        subNowMs = targetTs;
        const cb = subRafCbs.shift();
        if (cb) cb(subNowMs);
      };
      expect(subKeydownHandler).not.toBeNull();
      subProbe.markGameplayReady();
      tickSubRafTo(100); // prevRafTs = 100

      // 14a: 2ms partial slice MUST NOT enter frameDeltas (frameCount stays 1, medianMs stays 16.7ms)
      subNowMs = 114.7;
      subProbe.beginBattleEntry(1020, 764, { expectedInputUnlockMs: 820 });
      subKeydownHandler!(); // entranceActualStartTs = 114.7
      tickSubRafTo(116.7); // effectiveDt = 2ms (partial slice -> MUST be filtered!)
      tickSubRafTo(133.4); // full 16.7ms frame
      const subMetric1 = subProbe.endBattleEntry();
      expect(subMetric1).not.toBeNull();
      expect(subMetric1!.frameCount).toBe(1);
      expect(subMetric1!.medianMs).toBeCloseTo(16.7, 1);

      // 14b: 2ms partial slice MUST NOT increment preHudFrames (3 real 41.7ms pre-HUD frames stay < 4,
      // keeping isLowHz=false & postHudPerFrameCap=50ms instead of clamping 45ms down to 25ms!)
      subBarHidden = true;
      subBarOpacity = '0';
      tickSubRafTo(200); // prevRafTs = 200
      subNowMs = 214.7;
      subProbe.beginBattleEntry(200, 100, { expectedInputUnlockMs: 200 });
      subKeydownHandler!(); // entranceActualStartTs = 214.7
      tickSubRafTo(216.7); // effectiveDt = 2ms (partial slice -> MUST NOT increment preHudFrames!)
      tickSubRafTo(258.4); // 41.7ms pre-HUD frame #1
      tickSubRafTo(300.1); // 41.7ms pre-HUD frame #2
      subBarHidden = false;
      subBarOpacity = '';
      tickSubRafTo(341.8); // 41.7ms pre-HUD frame #3 + HUD visible
      tickSubRafTo(386.8); // 45ms post-HUD frame -> full 45ms if preHudFrames=3, clamped to 25ms if buggy preHudFrames=4!
      expect(subProbe.getBattleEntryStatus().clampedElapsedSinceHudMs).toBeCloseTo(45, 1);
      const subMetric2 = subProbe.endBattleEntry();
      expect(subMetric2).not.toBeNull();
      expect(subMetric2!.frameCount).toBe(4);

      // Repro #2c (Mid-run F5 reload modal guard) & #2d (resolveModeSummary default-7):
      const baseExplore = createShadowRun(42, 5);
      expect(canTriggerMidRunReload(baseExplore)).toBe(true);
      expect(
        canTriggerMidRunReload({
          ...baseExplore,
          pendingBattleReward: {
            encounterId: 'enc_f1_elite_rust',
            source: 'elite',
            relicIds: [CONTENT_PACK.relics[0]!.id],
          },
        }),
      ).toBe(false);
      expect(
        canTriggerMidRunReload({
          ...baseExplore,
          pendingShrineOffer: { shrineId: 'shrine_1', relicIds: [CONTENT_PACK.relics[0]!.id] },
        }),
      ).toBe(false);
      expect(
        resolveModeSummary({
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
        }),
      ).toContain('default-11');

      // Repro #10 (WalkBurst perf budget catches LongTasks & >50ms stalls):
      const cleanBurstErrs = validateWalkBurstPerf({
        label: 'walk-clean',
        framePacing: fp60,
        longTasks: emptyLongTasks,
      });
      expect(cleanBurstErrs).toEqual([]);
      const badBurstErrs = validateWalkBurstPerf({
        label: 'walk-stalled',
        framePacing: { ...fp60, maxFrameMs: 92, over50ms: 1 },
        longTasks: {
          ...emptyLongTasks,
          gameplayCount: 1,
          gameplayMaxMs: 120,
          gameplayTotalMs: 120,
          totalCount: 1,
          maxDurationMs: 120,
        },
      });
      expect(badBurstErrs.length).toBeGreaterThanOrEqual(2);
      expect(badBurstErrs.some((e) => e.includes('LongTask'))).toBe(true);

      // Repro #11b (Per-segment reloadSegments catches preReload stall hidden behind slower postReload median & 0-frame segment):
      const hiddenPreStallReload: {
        readonly preReload: ReloadSegmentMetrics;
        readonly postReload: ReloadSegmentMetrics;
      } = {
        preReload: {
          frames: 26,
          medianMs: 20.8,
          effectiveHz: 48,
          p95Ms: 21,
          p99Ms: 22,
          over50ms: 1,
          droppedFramesVsMedian: 1,
          maxFrameMs: 60, // > 48Hz threshold 20.8 * 2.5 = 52ms!
          bootMaxFrameMs: 20.8,
          gameplayLongTasks: 0,
          bootLongTasks: 0,
          longTasksSupported: true,
        },
        postReload: {
          frames: 1493,
          medianMs: 25,
          effectiveHz: 40, // pooled median 25ms -> threshold 62.5ms would hide 60ms!
          p95Ms: 25.5,
          p99Ms: 26,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxFrameMs: 26,
          bootMaxFrameMs: 50,
          gameplayLongTasks: 0,
          bootLongTasks: 0,
          longTasksSupported: true,
        },
      };
      const pooledFp40: FramePacingSummary = {
        ...fp60,
        totalFrames: 1519,
        effectiveHz: 40,
        medianMs: 25,
        p95Ms: 26,
        p99Ms: 28,
        over20ms: 1519,
        over33ms: 1,
        maxFrameMs: 60,
        over50ms: 1,
        droppedFramesVsMedian: 1,
        maxExcessOverMedianMs: 35,
      };
      const pooledPassOnly = validateRunPerfBudget({
        runLabel: 'reload-pooled',
        framePacing: pooledFp40,
        longTasks: emptyLongTasks,
      });
      expect(pooledPassOnly).toEqual([]);
      const segErrs = validateRunPerfBudget(
        {
          runLabel: 'reload-per-seg',
          framePacing: pooledFp40,
          longTasks: emptyLongTasks,
        },
        hiddenPreStallReload,
      );
      expect(segErrs.some((e) => e.includes('preReload') && e.includes('60'))).toBe(true);
      const zeroFrameSegErrs = validateRunPerfBudget(
        {
          runLabel: 'reload-zero-seg',
          framePacing: fp60,
          longTasks: emptyLongTasks,
        },
        {
          preReload: {
            ...hiddenPreStallReload.preReload,
            frames: 0,
            effectiveHz: 0,
            medianMs: 0,
            maxFrameMs: 0,
            over50ms: 0,
          },
          postReload: {
            ...hiddenPreStallReload.postReload,
            effectiveHz: 60,
            medianMs: 16.7,
            maxFrameMs: 16.8,
          },
        },
      );
      expect(zeroFrameSegErrs.some((e) => e.includes('preReload'))).toBe(true);
    });

    it('#29 (Audit R5 Findings #1, #2, #3, #5, #6: f3_kiln back-row Tab lock, multi-kind bench switch / min_weakness / pierceShield, R52 altarMode & eliteTrial guards, 0-frame/0Hz perf & battleEntry Hz loopholes)', () => {
      const makeKilnBossState = (
        phase: 1 | 2,
        bossUid: string,
        remainingTurns: number,
      ): NonNullable<RunState['battle']>['bossState'] => ({
        archetypeId: 'f3_kiln',
        bossUid,
        phase,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: {
          ultimateId: 'kiln_inferno',
          element: phase === 1 ? 'earth' : 'fire',
          targetRow: 'all',
          basePower: phase === 1 ? 38 : 42,
          pierceShield: true,
          remainingTurns,
          totalTurns: 2,
          interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
          interruptMinWeakness: 2,
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 1,
          applyVulnerable: 2,
          applySelfEmber: 2,
        },
      });

      // Finding #1 [P0] + [R105-Play-1] (`ed948057`): Charging front boss at bossIndex===0 + living back
      // add + active holding `rowTarget: 'back'` skill (`ember_wisp`, water) starting at
      // `hasManualTargetSelection=false`: 1st `'Tab'` now locks the highlighted front boss directly,
      // so bot MUST emit `['Tab', 'KeyJ']` (NOT 2 wrap-Tabs which would overshoot onto back add!)
      // and dispatch `{ type: 'use_skill', skillIndex: 0, targetIndex: 0 }`!
      const kilnP2Front = makeEnemy('ember_kiln', 'boss-f3-kiln-p2', 'front', {
        element: 'fire',
        hp: 28,
        maxHp: 210,
        shield: 22,
        def: 10,
      });
      const backAdd = makeEnemy('seal_vermilion', 'add-back-vermilion', 'back', {
        element: 'fire',
        hp: 49,
        maxHp: 60,
        shield: 6,
      });
      const phosphorActive = makeEnemy('ember_phosphor', 'ally-phosphor-wisp', 'front', {
        element: 'water',
        hp: 85,
        maxHp: 90,
        shield: 10,
        atk: 26,
        charge: 1,
        skillIds: ['ember_wisp'],
      });
      const f1Base = makeBattleRunState({
        enemies: [kilnP2Front, backAdd],
        activeIndex: 0,
        turn: 2,
        isBoss: true,
        pactedSpeciesIds: ['ember_kiln', 'seal_vermilion'],
      });
      const f1State: RunState = {
        ...f1Base,
        floor: 3,
        party: { ...f1Base.party, activeIndex: 0, members: [phosphorActive] },
        battle: {
          ...f1Base.battle!,
          encounterId: 'enc_f3_boss_kiln',
          isBoss: true,
          bossState: makeKilnBossState(2, kilnP2Front.uid, 2),
        },
      };
      // Non-vacuous proof: auto-snipe (no targetIndex) leaves charging boss alive & uninterrupted,
      // while manual targetIndex: 0 interrupts/KOs the charging boss!
      const autoSnipeRes = stepShadow(f1State, { type: 'use_skill', skillIndex: 0 });
      expect(autoSnipeRes.battle?.enemies[0]?.hp ?? 0).toBe(28);
      expect(autoSnipeRes.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
      const mirrorF1 = new BattleUiMirror();
      const planF1 = decideBattleAction(f1State, mirrorF1);
      expect(planF1.keys).toEqual(['Tab', 'KeyJ']);
      expect(planF1.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      expect(mirrorF1.hasManualTargetSelection).toBe(true);
      const afterF1 = stepShadow(f1State, planF1.simInput);
      expect(
        afterF1.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted') ||
          (afterF1.battle?.enemies[0]?.hp ?? 0) === 0 ||
          afterF1.phase !== 'battle',
      ).toBe(true);

      // Finding #2a [P1]: f3_kiln P1 (`earth`, `remainingTurns: 2`) — active Fire ally cannot interrupt,
      // healthy uncountered Wood bench ally (`corrode_moss`) interrupts via `counter_element` on follow-up!
      const kilnP1 = makeEnemy('ember_kiln', 'boss-f3-kiln-p1', 'front', {
        element: 'earth',
        hp: 190,
        maxHp: 210,
        shield: 16,
        def: 12,
      });
      const fireActive = makeEnemy('ember_candle', 'ally-fire-no-int', 'front', {
        hp: 85,
        maxHp: 90,
        shield: 8,
        atk: 16,
        charge: 1,
        skillIds: ['ember_kindle'],
      });
      const woodBench = makeEnemy('corrode_moss', 'ally-wood-counter', 'back', {
        hp: 95,
        maxHp: 95,
        shield: 8,
        atk: 18,
        charge: 1,
        skillIds: ['corrode_spore'],
      });
      const f2aBase = makeBattleRunState({
        enemies: [kilnP1],
        activeIndex: 0,
        turn: 2,
        isBoss: true,
        pactedSpeciesIds: ['ember_kiln'],
      });
      const f2aState: RunState = {
        ...f2aBase,
        floor: 3,
        party: { ...f2aBase.party, activeIndex: 0, members: [fireActive, woodBench] },
        battle: {
          ...f2aBase.battle!,
          encounterId: 'enc_f3_boss_kiln',
          isBoss: true,
          bossState: makeKilnBossState(1, kilnP1.uid, 2),
        },
      };
      const mirrorF2a = new BattleUiMirror();
      const planF2a = decideBattleAction(f2aState, mirrorF2a);
      expect(planF2a.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
      expect(planF2a.keys).toEqual(['Digit2']);
      const afterSwitchF2a = stepShadow(f2aState, planF2a.simInput);
      const followPlanF2a = decideBattleAction(afterSwitchF2a, mirrorF2a);
      const afterInterruptF2a = stepShadow(afterSwitchF2a, followPlanF2a.simInput);
      expect(afterInterruptF2a.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(
        true,
      );

      // Finding #2b [P1] (Non-vacuous control + flip): Low-HP Section 4 switch during f3_kiln P2 (`fire`):
      // `benchWaterCounter` has lower raw score (55/90 HP, shield 0 -> 89.11) than `benchHighHpFire`
      // (95/95 HP, shield 10 -> 110). Non-charging control MUST pick memberIndex 1 (Fire);
      // charging `kiln_inferno` MUST flip via `+1500` interrupter priority to memberIndex 2 (Water)!
      const kilnP2Full = makeEnemy('ember_kiln', 'boss-f3-kiln-p2-full', 'front', {
        element: 'fire',
        hp: 100,
        maxHp: 210,
        shield: 22,
        def: 12,
      });
      const lowHpActive = makeEnemy('ember_hearth', 'ally-low-hearth', 'front', {
        hp: 20,
        maxHp: 100,
        shield: 0,
        atk: 12,
        charge: 0,
        skillIds: ['ember_kindle'],
      });
      const benchHighHpFire = makeEnemy('ember_candle', 'ally-bench-fire-hp', 'back', {
        hp: 95,
        maxHp: 95,
        shield: 10,
        atk: 20,
        charge: 1,
        skillIds: ['ember_kindle'],
      });
      const benchWaterCounter = makeEnemy('echo_well', 'ally-bench-water-int', 'back', {
        hp: 55,
        maxHp: 90,
        shield: 0,
        atk: 16,
        charge: 1,
        skillIds: ['echo_ripple'],
      });
      const f2bNoChargeControl: RunState = {
        ...f2aBase,
        floor: 3,
        party: {
          ...f2aBase.party,
          activeIndex: 0,
          members: [lowHpActive, benchHighHpFire, benchWaterCounter],
        },
        battle: {
          ...f2aBase.battle!,
          encounterId: 'enc_f3_boss_kiln',
          isBoss: true,
          enemies: [kilnP2Full],
          bossState: {
            ...makeKilnBossState(2, kilnP2Full.uid, 2)!,
            charge: null,
          },
        },
      };
      expect(decideBattleAction(f2bNoChargeControl, new BattleUiMirror()).simInput).toEqual({
        type: 'switch_active',
        memberIndex: 1,
      });
      const f2bState: RunState = {
        ...f2bNoChargeControl,
        battle: {
          ...f2bNoChargeControl.battle!,
          bossState: makeKilnBossState(2, kilnP2Full.uid, 2),
        },
      };
      const planF2b = decideBattleAction(f2bState, new BattleUiMirror());
      expect(planF2b.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });

      // Finding #2c [P1] (Non-vacuous control + flip): Against `pierceShield: true` `kiln_inferno` (`remainingTurns: 1`),
      // hurt active (`charge: 2`, `ember: 3`, real `['ember_hearth_wall', 'ember_kindle']`, BOTH verified castable):
      // - Control (`pierceShield: false`) picks `ember_hearth_wall` (`skillIndex: 0`, shield +50 + detonate +35)
      // - `pierceShield: true` flips to `ember_kindle` (`skillIndex: 1`), refusing wasted pure shield!
      const hearthPierceTest = makeEnemy('ember_hearth', 'ally-hearth-pierce', 'front', {
        hp: 35,
        maxHp: 100,
        shield: 0,
        atk: 14,
        charge: 2,
        statuses: [{ id: 'ember', stacks: 3, duration: 2 }],
        skillIds: ['ember_hearth_wall', 'ember_kindle'],
      });
      const kilnP1Charge = makeKilnBossState(1, kilnP1.uid, 1)!;
      const f2cControlNonPierce: RunState = {
        ...f2aBase,
        floor: 3,
        party: { ...f2aBase.party, activeIndex: 0, members: [hearthPierceTest] },
        battle: {
          ...f2aBase.battle!,
          encounterId: 'enc_f3_boss_kiln',
          isBoss: true,
          enemies: [kilnP1],
          bossState: {
            ...kilnP1Charge,
            charge: { ...kilnP1Charge.charge!, pierceShield: false },
          },
        },
      };
      // Non-vacuous castability check: BOTH skills are legal (`!action_ignored`)!
      expect(
        stepShadow(f2cControlNonPierce, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }).lastEvents.some(
          (ev) => ev.type === 'action_ignored',
        ),
      ).toBe(false);
      expect(
        stepShadow(f2cControlNonPierce, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }).lastEvents.some(
          (ev) => ev.type === 'action_ignored',
        ),
      ).toBe(false);
      const planF2cControl = decideBattleAction(f2cControlNonPierce, new BattleUiMirror());
      expect(planF2cControl.simInput).toMatchObject({ type: 'use_skill', skillIndex: 0 });
      expect(planF2cControl.reason).toContain('ember_hearth_wall');
      const f2cState: RunState = {
        ...f2cControlNonPierce,
        battle: {
          ...f2cControlNonPierce.battle!,
          bossState: kilnP1Charge,
        },
      };
      const planF2c = decideBattleAction(f2cState, new BattleUiMirror());
      expect(planF2c.simInput).toMatchObject({ type: 'use_skill', skillIndex: 1 });
      expect(planF2c.reason).toContain('ember_kindle');

      // Finding #2d [P1] (Non-vacuous control + flip): 2-turn `min_weakness` setup (`remainingTurns: 2`,
      // `weakness: 0`, `interruptMinWeakness: 2`, neutral attacker holding real `['ember_furnace', 'echo_pluck']`):
      // - Non-charging control picks `ember_furnace` (`skillIndex: 0`, higher raw score 63 vs 57);
      // - Charging `f3_kiln` P1 flips to `echo_pluck` (`skillIndex: 1`, +140) on T1 (weakness 0->1),
      //   then `echo_pluck` on T2 (weakness 1->2 -> `boss_charge_interrupted`)!
      const neutralWeakSetter = makeEnemy('echo_eave', 'ally-weak-setter', 'front', {
        element: 'fire',
        hp: 90,
        maxHp: 90,
        shield: 12,
        atk: 16,
        charge: 1,
        skillIds: ['ember_furnace', 'echo_pluck'],
      });
      const f2dControlNoCharge: RunState = {
        ...f2aBase,
        floor: 3,
        party: { ...f2aBase.party, activeIndex: 0, members: [neutralWeakSetter] },
        battle: {
          ...f2aBase.battle!,
          encounterId: 'enc_f3_boss_kiln',
          isBoss: true,
          enemies: [{ ...kilnP1, weakness: 0 }],
          bossState: {
            ...makeKilnBossState(1, kilnP1.uid, 2)!,
            charge: null,
          },
        },
      };
      expect(decideBattleAction(f2dControlNoCharge, new BattleUiMirror()).simInput).toMatchObject({
        type: 'use_skill',
        skillIndex: 0,
      });
      const f2dState: RunState = {
        ...f2dControlNoCharge,
        battle: {
          ...f2dControlNoCharge.battle!,
          bossState: makeKilnBossState(1, kilnP1.uid, 2),
        },
      };
      const mirrorF2d = new BattleUiMirror();
      const planF2dT1 = decideBattleAction(f2dState, mirrorF2d);
      expect(planF2dT1.simInput).toMatchObject({ type: 'use_skill', skillIndex: 1 });
      expect(planF2dT1.reason).toContain('echo_pluck');
      const afterF2dT1 = stepShadow(f2dState, planF2dT1.simInput);
      expect(afterF2dT1.battle?.enemies[0]?.weakness).toBe(1);
      expect(afterF2dT1.battle?.bossState?.charge?.remainingTurns).toBe(1);
      const planF2dT2 = decideBattleAction(afterF2dT1, mirrorF2d);
      const afterF2dT2 = stepShadow(afterF2dT1, planF2dT2.simInput);
      expect(afterF2dT2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);

      // Finding #2e [P1] (`cancelsBossCharge` on boss KO -> `phase: 'explore'`, zero dead `'victory'` checks):
      // (i) `remainingTurns === 1`: healthy active holds legally castable non-lethal `ember_hearth_wall` (`charge: 2`),
      //     while bench `echo_chime` (`on_enter` `echo_toll`) KOs 12-HP charging `f3_kiln` P2 immediately into
      //     `phase: 'explore'` with zero `boss_ultimate_unleashed`:
      //     - Non-charging control MUST cast `ember_hearth_wall` (`type: 'use_skill'`, proving NOT `switch_no_castable_skill` or Sec 4);
      //     - Charging `remainingTurns === 1` MUST emit `switch_boss_interrupt_on_enter_to_slot_2`!
      const lowHpKilnP2 = makeEnemy('ember_kiln', 'boss-f3-kiln-12hp', 'front', {
        element: 'fire',
        hp: 12,
        maxHp: 210,
        shield: 0,
        def: 8,
      });
      const nonLethalActive = makeEnemy('ember_hearth', 'ally-no-kill', 'front', {
        hp: 75,
        maxHp: 90,
        shield: 0,
        atk: 5,
        charge: 2,
        skillIds: ['ember_hearth_wall'],
      });
      const onEnterChimeBench = makeEnemy('echo_chime', 'ally-chime-on-enter', 'back', {
        hp: 90,
        maxHp: 96,
        shield: 4,
        atk: 24,
        charge: 0,
        skillIds: ['uni_stone_step', 'echo_toll', 'echo_shatter'],
      });
      const f2eNoChargeControl: RunState = {
        ...f2aBase,
        floor: 3,
        party: { ...f2aBase.party, activeIndex: 0, members: [nonLethalActive, onEnterChimeBench] },
        battle: {
          ...f2aBase.battle!,
          encounterId: 'enc_f3_boss_kiln',
          isBoss: true,
          enemies: [lowHpKilnP2],
          bossState: {
            ...makeKilnBossState(2, lowHpKilnP2.uid, 1)!,
            charge: null,
          },
        },
      };
      // Non-vacuous castability & non-charging control: `ember_hearth_wall` is castable & chosen when boss is NOT charging
      expect(
        stepShadow(f2eNoChargeControl, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }).lastEvents.some(
          (ev) => ev.type === 'action_ignored',
        ),
      ).toBe(false);
      const planF2eControl = decideBattleAction(f2eNoChargeControl, new BattleUiMirror());
      expect(planF2eControl.simInput).toMatchObject({ type: 'use_skill', skillIndex: 0 });
      const f2eOnEnterState: RunState = {
        ...f2eNoChargeControl,
        battle: {
          ...f2eNoChargeControl.battle!,
          bossState: makeKilnBossState(2, lowHpKilnP2.uid, 1),
        },
      };
      const planF2eOnEnter = decideBattleAction(f2eOnEnterState, new BattleUiMirror());
      expect(planF2eOnEnter.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
      expect(planF2eOnEnter.reason).toBe('switch_boss_interrupt_on_enter_to_slot_2');
      const afterF2eOnEnter = stepShadow(f2eOnEnterState, planF2eOnEnter.simInput);
      expect(afterF2eOnEnter.phase).toBe('explore');
      expect(afterF2eOnEnter.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(
        false,
      );

      // (ii) `remainingTurns === 2`: active holding lethal `ember_furnace` (KOs 15-HP P2 charging `f3_kiln` into `explore`)
      //      AND non-lethal `echo_pluck` (+140 `min_weakness`, absorbed by 20 shield), with Water bench interrupter:
      //      MUST NOT switch away from lethal AND MUST cast lethal `ember_furnace` (`skillIndex: 0`)!
      const lethalKilnP2 = makeEnemy('ember_kiln', 'boss-f3-kiln-15hp', 'front', {
        element: 'fire',
        hp: 15,
        maxHp: 210,
        shield: 20,
        def: 10,
      });
      const lethalActiveAlly = makeEnemy('echo_eave', 'ally-lethal-setter', 'front', {
        element: 'fire',
        hp: 90,
        maxHp: 90,
        shield: 12,
        atk: 24,
        charge: 1,
        skillIds: ['ember_furnace', 'echo_pluck'],
      });
      const f2eLethalState: RunState = {
        ...f2aBase,
        floor: 3,
        party: { ...f2aBase.party, activeIndex: 0, members: [lethalActiveAlly, benchWaterCounter] },
        battle: {
          ...f2aBase.battle!,
          encounterId: 'enc_f3_boss_kiln',
          isBoss: true,
          enemies: [{ ...lethalKilnP2, weakness: 0 }],
          bossState: makeKilnBossState(2, lethalKilnP2.uid, 2),
        },
      };
      // Non-vacuous check: `ember_furnace` kills boss into `explore` (no `boss_charge_interrupted`); `echo_pluck` leaves boss alive
      const furnaceLethalRes = stepShadow(f2eLethalState, {
        type: 'use_skill',
        skillIndex: 0,
        targetIndex: 0,
      });
      expect(furnaceLethalRes.phase).toBe('explore');
      expect(
        furnaceLethalRes.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted'),
      ).toBe(false);
      const pluckNonLethalRes = stepShadow(f2eLethalState, {
        type: 'use_skill',
        skillIndex: 1,
        targetIndex: 0,
      });
      expect(pluckNonLethalRes.phase).toBe('battle');
      const planF2eLethal = decideBattleAction(f2eLethalState, new BattleUiMirror());
      expect(planF2eLethal.simInput).toMatchObject({ type: 'use_skill', skillIndex: 0 });
      expect(planF2eLethal.reason).toContain('ember_furnace');

      // Finding #3 [P1]: R52 `altarMode` (`pendingAltarId`) + `pendingEliteTrialId` guards
      let altarSeedState: RunState | null = null;
      for (let s = 1; s <= 60; s += 1) {
        const candidate = createRun(s, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          maxFloors: 5,
          content: CONTENT_PACK,
          rollStarterAffixes: true,
          shrineChoiceMode: true,
          sanctuaryMode: true,
          vaultMode: true,
          trapMode: true,
          floorThemeMode: true,
          dedupeFloorEncounters: true,
          battleRewardMode: true,
          altarMode: true,
        });
        if ((candidate.dungeon.altars?.length ?? 0) > 0) {
          altarSeedState = candidate;
          break;
        }
      }
      expect(altarSeedState).not.toBeNull();
      const firstAltar = altarSeedState!.dungeon.altars![0]!;
      const pendingAltarState: RunState = {
        ...altarSeedState!,
        dungeon: {
          ...altarSeedState!.dungeon,
          playerPos: firstAltar.pos,
        },
        pendingAltarId: firstAltar.id,
      };
      // Reload guard MUST block BOTH pendingAltarId AND pendingEliteTrialId
      expect(canTriggerMidRunReload(pendingAltarState)).toBe(false);
      expect(
        canTriggerMidRunReload({
          ...altarSeedState!,
          eliteTrialMode: true,
          pendingEliteTrialId: 'trial_f1_0',
          dungeon: {
            ...altarSeedState!.dungeon,
            eliteTrials: [
              {
                id: 'trial_f1_0',
                pos: { x: 1, y: 1 },
                kind: 'ember_crucible',
                rewardKind: 'rare_relic',
                resolved: false,
              },
            ],
          },
        }),
      ).toBe(false);
      // Healthy party accepts altar (`Digit1` / `'offer'`) -> resolves cleanly with ZERO action_ignored
      const offerPlan = decideExploreAction(pendingAltarState, {
        stepsOnFloor: 5,
        battlesOnFloor: 0,
      });
      expect(offerPlan.keys).toEqual(['Digit1']);
      expect(offerPlan.simInput).toEqual({ type: 'choose_altar', choice: 'offer' });
      const afterOffer = stepShadow(pendingAltarState, offerPlan.simInput);
      expect(afterOffer.pendingAltarId).toBeUndefined();
      expect(afterOffer.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterOffer.dungeon.altars?.find((a) => a.id === firstAltar.id)?.used).toBe(true);

      // Hurt/fainted party leaves altar (`Digit2` / `'leave'`) and MUST NOT loop via `interact` on next step!
      const hurtPendingAltarState: RunState = {
        ...pendingAltarState,
        party: {
          ...pendingAltarState.party,
          members: pendingAltarState.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: Math.max(1, Math.floor(m.maxHp * 0.3)) } : { ...m, hp: 0 },
          ),
        },
      };
      const leavePlan = decideExploreAction(hurtPendingAltarState, {
        stepsOnFloor: 5,
        battlesOnFloor: 0,
      });
      expect(leavePlan.keys).toEqual(['Digit2']);
      expect(leavePlan.simInput).toEqual({ type: 'choose_altar', choice: 'leave' });
      const afterLeave = stepShadow(hurtPendingAltarState, leavePlan.simInput);
      expect(afterLeave.pendingAltarId).toBeUndefined();
      expect(afterLeave.dungeon.altars?.find((a) => a.id === firstAltar.id)?.used).toBe(false);
      const nextAfterLeave = decideExploreAction(afterLeave, {
        stepsOnFloor: 6,
        battlesOnFloor: 0,
      });
      expect(nextAfterLeave.simInput.type).not.toBe('interact');

      // CLI `--altar`/`--no-altar`/`--secret-room`/`--no-secret-room`, query serialization, mode summary,
      // `shouldAcceptBloodPactAltar`, `verifyDomMatchesShadow` altar modal/whisper/telemetry & probe `readDom()` extraction
      expect(parseCliArgs(['--altar']).altarMode).toBe(true);
      expect(parseCliArgs(['--altar', '--no-altar']).altarMode).toBe(false);
      expect(parseCliArgs(['--no-altar']).browserModes.altarMode).toBe(false);
      expect(serializeBrowserRunModeQuery(parseCliArgs(['--no-altar']).browserModes)).toBe(
        'altar=0',
      );
      expect(
        serializeBrowserRunModeQuery(DEFAULT_BROWSER_RUN_MODE_FLAGS, { altarMode: true }),
      ).toBe('');
      expect(
        serializeBrowserRunModeQuery(resolveBrowserRunModeFlags('?altar=0'), { altarMode: true }),
      ).toBe('');
      expect(
        serializeBrowserRunModeQuery(resolveBrowserRunModeFlags('?legacy=1'), { altarMode: true }),
      ).toBe('legacy=1&altar=1');
      expect(
        resolveModeSummary({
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
        }),
      ).toContain('default-11');
      expect(shouldAcceptBloodPactAltar(pendingAltarState, firstAltar)).toBe(true);
      expect(shouldAcceptBloodPactAltar(hurtPendingAltarState, firstAltar)).toBe(false);
      expect(
        shouldAcceptBloodPactAltar(
          {
            ...pendingAltarState,
            floor: pendingAltarState.maxFloors,
            dungeon: { ...pendingAltarState.dungeon, stairsUnlocked: true },
          },
          firstAltar,
        ),
      ).toBe(false);

      // Probe `readDom()` parses `.nc-altar-backdrop`, `.nc-altar-options button` (2), and `.nc-floor-chip--altar` (`血契1`)
      const altarDomWin: Record<string, unknown> = {
        requestAnimationFrame: () => 1,
        performance: { now: () => 100 },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
      };
      const altarFloorTelemetryEl = {
        hidden: false,
        closest: () => null,
        querySelector: (sel: string) =>
          sel === '.nc-floor-chip--altar' ? { hidden: false, textContent: '血契1' } : null,
      };
      const altarDoc = {
        querySelector: (sel: string) => {
          if (sel === '.nc-floor-badge') return { textContent: '第 1 / 5 层' };
          if (sel === '.nc-relic-count') return { textContent: '0 件' };
          if (sel === '.nc-codex-btn') {
            return { textContent: `兽谱 (${pendingAltarState.codex.pactedSpeciesCount}/60)` };
          }
          if (sel === '.nc-minimap-panel') return { hidden: false };
          if (sel === '.nc-floor-telemetry') return altarFloorTelemetryEl;
          if (sel === '.nc-minimap-coord') {
            return { textContent: `(${firstAltar.pos.x},${firstAltar.pos.y})` };
          }
          if (sel === '.nc-altar-backdrop') return { hidden: false };
          if (sel === '.nc-whisper-bar') return { hidden: true, closest: () => null };
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel === '.nc-altar-options button') return [{}, {}];
          if (sel === '.nc-topbar-left .nc-meta-pill') {
            return [
              {
                querySelector: (s: string) =>
                  s === 'span'
                    ? { textContent: '步数' }
                    : s === 'strong'
                      ? { textContent: String(pendingAltarState.stats.stepsTaken) }
                      : null,
              },
            ];
          }
          if (sel === '.nc-party-slot') {
            return pendingAltarState.party.members.map((m, idx) => ({
              classList: {
                contains: (c: string) =>
                  c === 'nc-party-slot--active' && idx === pendingAltarState.party.activeIndex,
              },
              querySelector: (s: string) => {
                if (s === '.nc-slot-name') {
                  return { textContent: SPECIES_BY_ID.get(m.speciesId)?.name ?? m.speciesId };
                }
                if (s === '.nc-hp-text') {
                  return { textContent: `${m.hp}/${m.maxHp}` };
                }
                return null;
              },
            }));
          }
          return [];
        },
      };
      new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        PASSIVE_PROBE_SCRIPT,
      )(altarDomWin, altarDoc, altarDomWin.performance, undefined, undefined, undefined);
      const altarReadDom = (
        altarDomWin.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot }
      ).readDom();
      expect(altarReadDom.altarOpen).toBe(true);
      expect(altarReadDom.altarOptionCount).toBe(2);
      expect(altarReadDom.floorTelemetryAltarCount).toBe(1);

      const exploredWithAltar = [...pendingAltarState.dungeon.explored];
      exploredWithAltar[firstAltar.pos.y * pendingAltarState.dungeon.width + firstAltar.pos.x] =
        true;
      const syncedAltarShadow: RunState = {
        ...pendingAltarState,
        dungeon: { ...pendingAltarState.dungeon, explored: exploredWithAltar },
      };
      // Synced altar snapshot passes; wrong optionCount, leaked whisperBar, or wrong altar telemetry chip all FAIL!
      expect(
        verifyDomMatchesShadow(
          {
            ...altarReadDom,
            floorThemeRuleId: syncedAltarShadow.floorTheme?.ruleId ?? null,
            floorThemeChipText: syncedAltarShadow.floorTheme ? '夜灯' : null,
            floorThemeTidePhase: null,
          },
          syncedAltarShadow,
        ),
      ).toEqual([]);
      const badAltarDomErrs = verifyDomMatchesShadow(
        {
          ...altarReadDom,
          altarOptionCount: 1,
          whisperBarVisible: true,
          floorTelemetryAltarCount: 0,
          floorThemeRuleId: syncedAltarShadow.floorTheme?.ruleId ?? null,
          floorThemeChipText: syncedAltarShadow.floorTheme ? '夜灯' : null,
          floorThemeTidePhase: null,
        },
        syncedAltarShadow,
      );
      expect(badAltarDomErrs.some((e) => e.includes('altar option count'))).toBe(true);
      expect(badAltarDomErrs.some((e) => e.includes('.nc-whisper-bar'))).toBe(true);
      expect(badAltarDomErrs.some((e) => e.includes('floor telemetry altar count'))).toBe(true);

      // Finding #5 [P1]: Single-segment / WalkBurst 0-frame & 0Hz rejection
      const emptyLongTasks = {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      };
      const zeroFp: FramePacingSummary = {
        totalFrames: 0,
        medianMs: 0,
        effectiveHz: 0,
        maxFrameMs: 0,
        p95Ms: 0,
        p99Ms: 0,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0,
        bootFrames: 0,
        bootMaxFrameMs: 0,
      };
      expect(
        validateRunPerfBudget({
          runLabel: 'run-0-frames',
          framePacing: zeroFp,
          longTasks: emptyLongTasks,
        }).length,
      ).toBeGreaterThan(0);
      expect(
        validateRunPerfBudget({
          runLabel: 'run-0-hz',
          framePacing: { ...zeroFp, totalFrames: 60 },
          longTasks: emptyLongTasks,
        }).length,
      ).toBeGreaterThan(0);
      expect(
        validateWalkBurstPerf({
          label: 'walk-0-frames',
          framePacing: zeroFp,
          longTasks: emptyLongTasks,
        }).length,
      ).toBeGreaterThan(0);
      const singleZeroSegAgg = aggregateProbeTelemetry([
        {
          errors: [],
          warnings: [],
          framePacing: zeroFp,
          longTasks: emptyLongTasks,
          battleEntries: [],
          rawFrames: { gameplayFrameDeltas: [], bootFrameDeltas: [] },
        },
      ]);
      expect(singleZeroSegAgg.segmentHzDriftWarning).toBeDefined();

      // Finding #6 [P1]: validateBattleEntries 3 Hz loopholes (single-preset 0Hz, intra-entry drift
      // without segmentMedianMs / short frameCount<4, and cross-preset runMedianMs blindness)
      const baseEntry: BattleEntryMetric = {
        battleIndex: 1,
        segmentBattleIndex: 1,
        floor: 1,
        isBoss: false,
        speciesId: 'echo_eave',
        expectedTotalMs: 1020,
        expectedInputUnlockMs: 820,
        hudVisibleMs: 820,
        entranceDurationMs: 830,
        frameCount: 20,
        medianMs: 16.7,
        maxFrameMs: 16.8,
        p95FrameMs: 16.8,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        framesOver20ms: 0,
        framesOver33ms: 0,
        framesOver50ms: 0,
        longTasksCount: 0,
        longTasksMaxMs: 0,
      };
      // (6a) Single-preset 0Hz battle entry MUST fail under 'normal'
      const singlePreset0HzErrs = validateBattleEntries(
        [
          {
            runLabel: 'run-single-0hz',
            motion: 'normal',
            framePacing: { medianMs: 0 },
            battleEntries: [{ ...baseEntry, medianMs: 0 }],
          },
        ],
        'normal',
      );
      expect(singlePreset0HzErrs.length).toBeGreaterThan(0);

      // (6b) 24Hz battle (no segmentMedianMs) inside 60Hz run MUST fail intra-entry Hz drift (even at frameCount: 2)
      const noSegDriftErrs = validateBattleEntries(
        [
          {
            runLabel: 'run-60hz-24hz-battle',
            motion: 'normal',
            framePacing: { medianMs: 16.7 },
            battleEntries: [{ ...baseEntry, frameCount: 20, medianMs: 41.7, maxFrameMs: 42 }],
          },
        ],
        'normal',
      );
      expect(noSegDriftErrs.some((e) => e.includes('drifted'))).toBe(true);
      const shortFrameDriftErrs = validateBattleEntries(
        [
          {
            runLabel: 'run-60hz-short-24hz-battle',
            motion: 'normal',
            framePacing: { medianMs: 16.7 },
            battleEntries: [{ ...baseEntry, frameCount: 2, medianMs: 41.7, maxFrameMs: 42 }],
          },
        ],
        'normal',
      );
      expect(shortFrameDriftErrs.some((e) => e.includes('drifted'))).toBe(true);

      // (6c) Cross-preset runMedianMs blindness: ui-reduced ran at 24Hz overall (framePacing.medianMs: 41.7)
      // even though its sole pre-reload battle ran at 60Hz (segmentMedianMs: 16.7, medianMs: 16.7)
      const crossRunMedianDriftErrs = validateBattleEntries(
        [
          {
            runLabel: 'normal-60',
            motion: 'normal',
            framePacing: { medianMs: 16.7 },
            battleEntries: [{ ...baseEntry, segmentMedianMs: 16.7, entranceDurationMs: 1020 }],
          },
          {
            runLabel: 'ui-24-overall-60-battle',
            motion: 'ui-reduced',
            framePacing: { medianMs: 41.7 },
            battleEntries: [
              {
                ...baseEntry,
                expectedTotalMs: 840,
                expectedInputUnlockMs: 640,
                entranceDurationMs: 650,
                segmentMedianMs: 16.7,
                medianMs: 16.7,
              },
            ],
          },
        ],
        'both',
      );
      expect(crossRunMedianDriftErrs.some((e) => e.startsWith('motion=both:'))).toBe(true);
    });

    it('#30 (Default 9-mode browser launch 0404b5f: eliteTrialMode accept/leave zero-loop, relicSynergyMode CLI/probe/DOM sync)', () => {
      // 1. Default CLI & shadow run enable all 9 mature modes (`relicSynergyMode` + `eliteTrialMode`)
      const defaultOpts = parseCliArgs([]);
      expect(defaultOpts.browserModes.relicSynergyMode).toBe(true);
      expect(defaultOpts.browserModes.eliteTrialMode).toBe(true);
      expect(serializeBrowserRunModeQuery(defaultOpts.browserModes)).toBe('');
      const optOutOpts = parseCliArgs(['--no-relic-synergy', '--no-elite-trial']);
      expect(optOutOpts.browserModes.relicSynergyMode).toBe(false);
      expect(optOutOpts.browserModes.eliteTrialMode).toBe(false);
      expect(serializeBrowserRunModeQuery(optOutOpts.browserModes)).toBe(
        'relicSynergy=0&eliteTrial=0',
      );

      // Find a deterministic default-9 seed with a live eliteTrial node (F1 across seeds 1..40,
      // falling back to live F2 descent across seeds 1..40 if future floor-quota moves trials to F2+).
      // Always asserts a real generated node exists so a total eliteTrial spawn regression fails loudly.
      let trialSeedState: RunState | null = null;
      for (let s = 1; s <= 40; s += 1) {
        const cand = createShadowRun(s, 5);
        if ((cand.dungeon.eliteTrials?.length ?? 0) > 0) {
          trialSeedState = cand;
          break;
        }
      }
      if (trialSeedState === null) {
        for (let s = 1; s <= 40; s += 1) {
          const base = createShadowRun(s, 5);
          const atStairs: RunState = {
            ...base,
            dungeon: {
              ...base.dungeon,
              playerPos: base.dungeon.stairsPos,
              stairsUnlocked: true,
            },
          };
          const f2 = stepShadow(atStairs, { type: 'interact' });
          if (f2.floor === 2 && (f2.dungeon.eliteTrials?.length ?? 0) > 0) {
            trialSeedState = { ...f2, floor: 1 };
            break;
          }
        }
      }
      expect(trialSeedState).not.toBeNull();
      expect(trialSeedState!.relicSynergyMode).toBe(true);
      expect(trialSeedState!.eliteTrialMode).toBe(true);
      const firstTrial = trialSeedState!.dungeon.eliteTrials![0]!;

      // 2. Floor 1 with 0 relics -> `shouldAcceptEliteTrial` returns false -> chooses `'leave'` (`Digit2`),
      //    clears `pendingEliteTrialId`, and next step on same tile MUST NOT emit `interact` (ZERO loop)!
      const pendingTrialF1NoRelic: RunState = {
        ...trialSeedState!,
        dungeon: { ...trialSeedState!.dungeon, playerPos: firstTrial.pos },
        pendingEliteTrialId: firstTrial.id,
      };
      expect(shouldAcceptEliteTrial(pendingTrialF1NoRelic, firstTrial)).toBe(false);
      expect(canTriggerMidRunReload(pendingTrialF1NoRelic)).toBe(false);
      const leaveTrialPlan = decideExploreAction(pendingTrialF1NoRelic, {
        stepsOnFloor: 5,
        battlesOnFloor: 0,
      });
      expect(leaveTrialPlan.keys).toEqual(['Digit2']);
      expect(leaveTrialPlan.simInput).toEqual({ type: 'choose_elite_trial', choice: 'leave' });
      const afterLeaveTrial = stepShadow(pendingTrialF1NoRelic, leaveTrialPlan.simInput);
      expect(afterLeaveTrial.pendingEliteTrialId).toBeUndefined();
      expect(afterLeaveTrial.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      const nextStepAfterTrialLeave = decideExploreAction(afterLeaveTrial, {
        stepsOnFloor: 6,
        battlesOnFloor: 0,
      });
      expect(nextStepAfterTrialLeave.simInput.type).not.toBe('interact');

      // 3. Floor 2+ with healthy 3-member squad -> `shouldAcceptEliteTrial` returns true -> chooses `'accept'` (`Digit1`)
      //    and enters themed non-fleeable elite trial battle (`phase === 'battle'`, `battle.eliteTrialId === firstTrial.id`)!
      const pendingTrialHealthyF2: RunState = {
        ...pendingTrialF1NoRelic,
        floor: 2,
      };
      expect(shouldAcceptEliteTrial(pendingTrialHealthyF2, firstTrial)).toBe(true);
      const acceptTrialPlan = decideExploreAction(pendingTrialHealthyF2, {
        stepsOnFloor: 5,
        battlesOnFloor: 0,
      });
      expect(acceptTrialPlan.keys).toEqual(['Digit1']);
      expect(acceptTrialPlan.simInput).toEqual({ type: 'choose_elite_trial', choice: 'accept' });
      const afterAcceptTrial = stepShadow(pendingTrialHealthyF2, acceptTrialPlan.simInput);
      expect(afterAcceptTrial.phase).toBe('battle');
      expect(afterAcceptTrial.battle?.eliteTrialId).toBe(firstTrial.id);
      expect(afterAcceptTrial.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);

      // 4. Probe `readDom()` extracts `.nc-elite-trial-backdrop` & `.nc-relic-synergy-hud` active count
      //    (empty, header `(N)`, and chip-count fallback), and `verifyDomMatchesShadow` strictly enforces
      //    BOTH `relicSynergyActiveCount` AND `eliteTrialOpen` (incl. `undefined` and battle-phase leaks)!
      const makeTrialDomHarness = (opts: {
        readonly state: RunState;
        readonly eliteTrialOpen: boolean;
        readonly synergyAttr: 'active' | 'empty';
        readonly synergyText: string;
        readonly synergyChipsCount: number;
      }): DomSnapshot => {
        const trialWin: Record<string, unknown> = {
          requestAnimationFrame: () => 1,
          performance: { now: () => 100 },
          addEventListener: () => {},
          matchMedia: () => ({ matches: false }),
        };
        const trialDoc = {
          querySelector: (sel: string) => {
            if (sel === '.nc-floor-badge') return { textContent: `第 ${opts.state.floor} / ${opts.state.maxFloors} 层` };
            if (sel === '.nc-relic-count') return { textContent: `${opts.state.relics.length} 件` };
            if (sel === '.nc-relic-list') return { hidden: false, querySelectorAll: () => opts.state.relics.map((r) => ({ dataset: { relicId: r.id } })) };
            if (sel === '.nc-codex-btn') {
              return { textContent: `兽谱 (${opts.state.codex.pactedSpeciesCount}/60)` };
            }
            if (sel === '.nc-minimap-panel') return { hidden: opts.state.phase === 'battle' };
            if (sel === '.nc-floor-telemetry') {
              const knownTrials =
                opts.state.eliteTrialMode === true
                  ? (opts.state.dungeon.eliteTrials ?? []).filter((t) => {
                      if (t.resolved) return false;
                      const idx = t.pos.y * opts.state.dungeon.width + t.pos.x;
                      return (
                        opts.state.dungeon.explored[idx] === true ||
                        opts.state.dungeon.visible[idx] === true
                      );
                    }).length
                  : 0;
              return {
                hidden: opts.state.phase === 'battle',
                closest: () => null,
                querySelector: (childSel: string) =>
                  childSel === '.nc-floor-chip--elite-trial' && knownTrials > 0
                    ? { textContent: `试炼${knownTrials}` }
                    : null,
              };
            }
            if (sel === '.nc-minimap-coord') {
              return { textContent: `(${opts.state.dungeon.playerPos.x},${opts.state.dungeon.playerPos.y})` };
            }
            if (sel === '.nc-elite-trial-backdrop') return { hidden: !opts.eliteTrialOpen };
            if (sel === '.nc-relic-synergy-hud') {
              return {
                getAttribute: (k: string) => (k === 'data-relic-synergy-hud' ? opts.synergyAttr : null),
                textContent: opts.synergyText,
              };
            }
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === '.nc-elite-trial-options button') {
              return opts.eliteTrialOpen ? [{}, {}] : [];
            }
            if (sel === '.nc-relic-synergy-hud .nc-relic-synergy-chip') {
              return Array.from({ length: opts.synergyChipsCount }, () => ({}));
            }
            if (sel === '.nc-topbar-left .nc-meta-pill') {
              return [
                {
                  querySelector: (s: string) =>
                    s === 'span'
                      ? { textContent: '步数' }
                      : s === 'strong'
                        ? { textContent: String(opts.state.stats.stepsTaken) }
                        : null,
                },
              ];
            }
            if (sel === '.nc-party-slot') {
              return opts.state.party.members.map((m, idx) => ({
                classList: {
                  contains: (c: string) =>
                    c === 'nc-party-slot--active' && idx === opts.state.party.activeIndex,
                },
                querySelector: (s: string) => {
                  if (s === '.nc-slot-name') {
                    return { textContent: SPECIES_BY_ID.get(m.speciesId)?.name ?? m.speciesId };
                  }
                  if (s === '.nc-hp-text') {
                    return { textContent: `${m.hp}/${m.maxHp}` };
                  }
                  return null;
                },
              }));
            }
            return [];
          },
        };
        new Function(
          'window',
          'document',
          'performance',
          'MutationObserver',
          'PerformanceObserver',
          'CanvasRenderingContext2D',
          PASSIVE_PROBE_SCRIPT,
        )(trialWin, trialDoc, trialWin.performance, undefined, undefined, undefined);
        return (trialWin.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot }).readDom();
      };

      // (4a) Synced 0-relic state (`data-relic-synergy-hud="empty"` -> 0) passes cleanly
      const emptyTrialDom = makeTrialDomHarness({
        state: pendingTrialF1NoRelic,
        eliteTrialOpen: true,
        synergyAttr: 'empty',
        synergyText: '',
        synergyChipsCount: 0,
      });
      expect(emptyTrialDom.eliteTrialOpen).toBe(true);
      expect(emptyTrialDom.relicSynergyActiveCount).toBe(0);
      const syncedEmptyTrialDom: DomSnapshot = {
        ...emptyTrialDom,
        floorThemeRuleId: pendingTrialF1NoRelic.floorTheme?.ruleId ?? null,
        floorThemeChipText: pendingTrialF1NoRelic.floorTheme ? '夜灯' : null,
        floorThemeTidePhase: null,
      };
      expect(verifyDomMatchesShadow(syncedEmptyTrialDom, pendingTrialF1NoRelic)).toEqual([]);

      // (4b) Negative controls on 0-relic state: bogus `relicSynergyActiveCount: 2` OR `eliteTrialOpen: false`
      //      OR `eliteTrialOpen: undefined` MUST ALL FAIL!
      expect(
        verifyDomMatchesShadow(
          { ...syncedEmptyTrialDom, relicSynergyActiveCount: 2 },
          pendingTrialF1NoRelic,
        ).some((e) => e.includes('relic synergy HUD count')),
      ).toBe(true);
      expect(
        verifyDomMatchesShadow(
          { ...syncedEmptyTrialDom, eliteTrialOpen: false },
          pendingTrialF1NoRelic,
        ).some((e) => e.includes('elite trial modal mismatch')),
      ).toBe(true);
      const { eliteTrialOpen: _omittedEt, ...domWithoutEliteTrialField } = syncedEmptyTrialDom;
      expect(
        verifyDomMatchesShadow(domWithoutEliteTrialField, pendingTrialF1NoRelic).some((e) =>
          e.includes('elite trial modal mismatch'),
        ),
      ).toBe(true);

      // (4c) Synced 2-synergy shadow state (2 `corrode` + 2 `ember` active relics -> exactly 2 active synergies)
      //      passes when DOM reports 2 (both header `(2)` and chip-count fallback), fails on 0,
      //      and fails if `relicSynergyMode: false` still shows count > 0!
      const twoSynergyShadow: RunState = {
        ...pendingTrialF1NoRelic,
        relics: [
          { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_shatter_net', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_blood_wick_bowl', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_moss_gourd', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
      };
      const headerSynDom = makeTrialDomHarness({
        state: twoSynergyShadow,
        eliteTrialOpen: true,
        synergyAttr: 'active',
        synergyText: '❖ 遗物共鸣 (2) 蚀渊共鸣×2 余烬共鸣×2',
        synergyChipsCount: 2,
      });
      expect(headerSynDom.relicSynergyActiveCount).toBe(2);
      const fallbackChipDom = makeTrialDomHarness({
        state: twoSynergyShadow,
        eliteTrialOpen: true,
        synergyAttr: 'active',
        synergyText: '蚀渊共鸣×2 余烬共鸣×2',
        synergyChipsCount: 2,
      });
      expect(fallbackChipDom.relicSynergyActiveCount).toBe(2);
      const syncedTwoSynDom: DomSnapshot = {
        ...headerSynDom,
        floorThemeRuleId: twoSynergyShadow.floorTheme?.ruleId ?? null,
        floorThemeChipText: twoSynergyShadow.floorTheme ? '夜灯' : null,
        floorThemeTidePhase: null,
      };
      expect(verifyDomMatchesShadow(syncedTwoSynDom, twoSynergyShadow)).toEqual([]);
      expect(
        verifyDomMatchesShadow(
          { ...syncedTwoSynDom, relicSynergyActiveCount: 0 },
          twoSynergyShadow,
        ).some((e) => e.includes('relic synergy HUD count')),
      ).toBe(true);
      expect(
        verifyDomMatchesShadow(
          { ...syncedTwoSynDom, relicSynergyActiveCount: 1 },
          { ...twoSynergyShadow, relicSynergyMode: false },
        ).some((e) => e.includes('relic synergy HUD count')),
      ).toBe(true);

      // (4d) Battle phase with leaked `eliteTrialOpen: true` MUST FAIL!
      const battleTrialLeakErrs = verifyDomMatchesShadow(
        {
          ...syncedEmptyTrialDom,
          minimapHidden: true,
          floorTelemetryVisible: false,
          bindingBarVisible: true,
          eliteTrialOpen: true,
        },
        afterAcceptTrial,
      );
      expect(
        battleTrialLeakErrs.some((e) => e.includes('unexpected elite trial modal open during battle')),
      ).toBe(true);

      // (4e) Default 9-mode `rare_relic` Elite Trial victory -> `pendingBattleReward` -> `choose_reward`!
      const rareTrialPending: RunState = {
        ...pendingTrialHealthyF2,
        dungeon: {
          ...pendingTrialHealthyF2.dungeon,
          eliteTrials: (pendingTrialHealthyF2.dungeon.eliteTrials ?? []).map((t) =>
            t.id === firstTrial.id ? { ...t, rewardKind: 'rare_relic' as const } : t,
          ),
        },
      };
      const rareTrialBattle = stepShadow(rareTrialPending, {
        type: 'choose_elite_trial',
        choice: 'accept',
      });
      expect(rareTrialBattle.phase).toBe('battle');
      expect(rareTrialBattle.battle?.eliteTrialRewardKind).toBe('rare_relic');
      // Finish the trial battle in 1 strike by setting both foes to 1 HP / 0 shield
      const nearWinRareTrial: RunState = {
        ...rareTrialBattle,
        party: {
          ...rareTrialBattle.party,
          members: rareTrialBattle.party.members.map((m, idx) =>
            idx === rareTrialBattle.party.activeIndex
              ? { ...m, atk: 120, charge: 2, skillIds: ['ember_furnace'] }
              : m,
          ),
        },
        battle: {
          ...rareTrialBattle.battle!,
          enemies: rareTrialBattle.battle!.enemies.map((e, idx) => ({
            ...e,
            hp: idx === 0 ? 1 : 0,
            shield: 0,
          })),
        },
      };
      const afterRareWin = stepShadow(nearWinRareTrial, {
        type: 'use_skill',
        skillIndex: 0,
        targetIndex: 0,
      });
      expect(afterRareWin.phase).toBe('explore');
      expect(afterRareWin.pendingBattleReward).not.toBeNull();
      expect(afterRareWin.pendingBattleReward).not.toBeUndefined();
      const rewardPlan = decideExploreAction(afterRareWin, {
        stepsOnFloor: 10,
        battlesOnFloor: 1,
      });
      expect(rewardPlan.simInput.type).toBe('choose_reward');
      const afterRewardPick = stepShadow(afterRareWin, rewardPlan.simInput);
      expect(afterRewardPick.pendingBattleReward).toBeUndefined();
      expect(afterRewardPick.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    });

    it('#31 (Audit R6 Findings #1, #2, #4 + CdpPage.pressKey pipeline: Tab pact bond/high_bond_sigil bonuses, digest synergy/altar, shrine synergy scoring & pipelined pressKey)', async () => {
      // Finding #1a [P1]: 2-enemy `high_bond_sigil` Elite Trial — front enemy bound, back enemy unbound
      // `corrode_mire` (`basePactBp: 3500`, `hostility: 0`, `bondCondition: null`). True sim pact chance
      // on enemy #1 is `3500 + 1500 = 5000 >= 4500`, whereas buggy Tab helper got `3500 < 3800` and attacked!
      const boundFrontFoe = makeEnemy('seal_stele', 'foe-bound-front', 'front', {
        hp: 90,
        maxHp: 90,
        hostility: 0,
      });
      const unboundBackMire = makeEnemy('corrode_mire', 'foe-unbound-back-mire', 'back', {
        hp: 80,
        maxHp: 80,
        hostility: 0,
        weakness: 0,
      });
      const fireAttackerNoSetup = makeEnemy('ember_candle', 'ally-fire-no-setup', 'front', {
        hp: 85,
        maxHp: 90,
        shield: 8,
        atk: 18,
        charge: 1,
        skillIds: ['ember_kindle'],
      });
      const duoBase = makeBattleRunState({
        enemies: [boundFrontFoe, unboundBackMire],
        activeIndex: 0,
        turn: 1,
        pactedSpeciesIds: ['seal_stele'],
      });
      const highBondTrialState: RunState = {
        ...duoBase,
        floorHostility: 0,
        party: { ...duoBase.party, activeIndex: 0, members: [fireAttackerNoSetup] },
        battle: {
          ...duoBase.battle!,
          pactTargetUid: boundFrontFoe.uid,
          eliteTrialId: 'elite_trial_f2_0',
          eliteTrialKind: 'echo_duel',
          eliteTrialRewardKind: 'high_bond_sigil',
        },
      };
      // Control (non-trial, 3500bp < 3800): Tab-targets back foe and attacks (`use_skill`)
      const nonTrialControl: RunState = {
        ...duoBase,
        floorHostility: 0,
        party: { ...duoBase.party, activeIndex: 0, members: [fireAttackerNoSetup] },
        battle: { ...duoBase.battle!, pactTargetUid: boundFrontFoe.uid },
      };
      expect(decideBattleAction(nonTrialControl, new BattleUiMirror()).simInput.type).toBe(
        'use_skill',
      );
      // Empty-string `eliteTrialId: ''` MUST NOT grant `high_bond_sigil` (+1500bp)
      const emptyTrialIdControl: RunState = {
        ...highBondTrialState,
        battle: { ...highBondTrialState.battle!, eliteTrialId: '' },
      };
      expect(decideBattleAction(emptyTrialIdControl, new BattleUiMirror()).simInput.type).toBe(
        'use_skill',
      );
      const trialPactPlan = decideBattleAction(highBondTrialState, new BattleUiMirror());
      expect(trialPactPlan.keys).toEqual(['Tab', 'KeyP']);
      expect(trialPactPlan.simInput).toMatchObject({ type: 'attempt_pact', targetIndex: 1 });

      // Double-clamp parity (Red-Team R1 P2): stacked negative-pact relics (`-3000 + -2600 = -5600`)
      // clamp to `-5000` FIRST before `high_bond_sigil` adds `+1500` -> `-3500` (`7500 - 3500 = 4000 >= 3800`),
      // whereas a single clamp computes `clamp(-5600 + 1500) = -4100` (`7500 - 4100 = 3400 < 3800`).
      const stackedNegPactRelics = [
        { id: 'relic_breach_lock', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_moss_gourd', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ];
      const weakenedBackMire = makeEnemy('corrode_mire', 'foe-unbound-back-mire-w5', 'back', {
        hp: 80,
        maxHp: 80,
        hostility: 0,
        weakness: 5,
      });
      const doubleClampBase = makeBattleRunState({
        enemies: [boundFrontFoe, weakenedBackMire],
        activeIndex: 0,
        turn: 1,
        pactedSpeciesIds: ['seal_stele'],
      });
      const doubleClampTrialState: RunState = {
        ...doubleClampBase,
        floorHostility: 0,
        relics: stackedNegPactRelics,
        party: { ...doubleClampBase.party, activeIndex: 0, members: [fireAttackerNoSetup] },
        battle: {
          ...doubleClampBase.battle!,
          pactTargetUid: boundFrontFoe.uid,
          eliteTrialId: 'elite_trial_f2_0',
          eliteTrialKind: 'echo_duel',
          eliteTrialRewardKind: 'high_bond_sigil',
        },
      };
      const doubleClampPlan = decideBattleAction(doubleClampTrialState, new BattleUiMirror());
      expect(doubleClampPlan.keys).toEqual(['Tab', 'KeyP']);
      expect(doubleClampPlan.simInput).toMatchObject({ type: 'attempt_pact', targetIndex: 1 });

      // Finding #1b [P1]: 2-enemy fight with 2-piece `bond` relic synergy (`relic_seal_tablet` +
      // `relic_well_chime`, 0 direct `on_pact_calc` hooks -> `+700bp` ONLY when `relicSynergyMode: true`):
      // Control (`relicSynergyMode: false`, 3500bp) attacks; `relicSynergyMode: true` (4200bp >= 3800) pacts!
      const bondRelics = [
        { id: 'relic_seal_tablet', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_well_chime', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ];
      const bondOffControl: RunState = {
        ...nonTrialControl,
        relicSynergyMode: false,
        relics: bondRelics,
      };
      expect(decideBattleAction(bondOffControl, new BattleUiMirror()).simInput.type).toBe(
        'use_skill',
      );
      const bondOnState: RunState = {
        ...bondOffControl,
        relicSynergyMode: true,
      };
      const bondPactPlan = decideBattleAction(bondOnState, new BattleUiMirror());
      expect(bondPactPlan.keys).toEqual(['Tab', 'KeyP']);
      expect(bondPactPlan.simInput).toMatchObject({ type: 'attempt_pact', targetIndex: 1 });

      // Finding #2 [P1]: `serializeDomCheckpoint` encodes `floorTelemetryAltarCount` & `relicSynergyActiveCount`
      // only when > 0 (preserving baseline digests while detecting altar/synergy DOM drift)
      const baseDomForDigest: DomSnapshot = {
        ready: true,
        floorBadgeText: '第 1 / 5 层',
        floor: 1,
        maxFloors: 5,
        stepCount: 5,
        relicCount: 2,
        relicIds: ['relic_seal_tablet', 'relic_well_chime'],
        codexPactedCount: 3,
        minimapHidden: false,
        floorTelemetryVisible: true,
        floorTelemetryVaultCount: 1,
        floorTelemetryTrapCount: 0,
        floorTelemetryAltarCount: 0,
        playerX: 5,
        playerY: 5,
        motionBtnText: '动画: 完整',
        motionBtnTitle: '',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: false,
        bindingTargetName: '',
        bindingChancePct: null,
        conditionPillState: 'hidden',
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: false,
        sanctuaryOpen: false,
        vaultOpen: false,
        altarOpen: false,
        eliteTrialOpen: false,
        relicSynergyActiveCount: 0,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: [],
      };
      const plainDigest = serializeDomCheckpoint('cp', baseDomForDigest);
      const richDigest = serializeDomCheckpoint('cp', {
        ...baseDomForDigest,
        floorTelemetryAltarCount: 1,
        relicSynergyActiveCount: 2,
      });
      expect(plainDigest).not.toContain('syn=');
      expect(richDigest).toContain('syn=2');
      expect(richDigest).toContain('a=1');

      // Finding #4 [P2]: `chooseBestShrineOptionIndex` synthetic control + flip for `relicSynergyMode`
      const mkSynRelic = (id: string, synergyTags: readonly string[]): RelicDef => ({
        id,
        name: id,
        description: id,
        category: 'combat',
        rarity: 'common',
        synergyTags,
        upsideSummary: '',
        downsideSummary: '',
        effects: [],
      });
      const synLookup = new Map<string, RelicDef>([
        ['owned_ember', mkSynRelic('owned_ember', ['ember'])],
        ['offer_plain', mkSynRelic('offer_plain', [])],
        ['offer_ember_2pc', mkSynRelic('offer_ember_2pc', ['ember'])],
      ]);
      const ownedEmber = [
        { id: 'owned_ember', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ];
      // Control (`relicSynergyMode: false`): equal base score -> picks index 0
      expect(
        chooseBestShrineOptionIndex(['offer_plain', 'offer_ember_2pc'], undefined, synLookup, {
          ownedRelics: ownedEmber,
          relicSynergyMode: false,
        }),
      ).toBe(0);
      // With `relicSynergyMode: true`: completing 2pc `ember` flips pick to index 1!
      expect(
        chooseBestShrineOptionIndex(['offer_plain', 'offer_ember_2pc'], undefined, synLookup, {
          ownedRelics: ownedEmber,
          relicSynergyMode: true,
        }),
      ).toBe(1);
      // Non-resonance metadata tags (`detonate`/`control`/`weakness`, Red-Team R1 P1) MUST add 0 score
      // and NEVER beat a real resonance tag (`seal`) or flip a tie against a plain relic!
      const nonResLookup = new Map<string, RelicDef>([
        ['owned_mixed', mkSynRelic('owned_mixed', ['seal', 'detonate', 'control', 'weakness'])],
        ['offer_plain', mkSynRelic('offer_plain', [])],
        ['offer_non_res', mkSynRelic('offer_non_res', ['detonate', 'control', 'weakness'])],
        ['offer_seal_2pc', mkSynRelic('offer_seal_2pc', ['seal'])],
      ]);
      const ownedMixed = [
        { id: 'owned_mixed', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ];
      expect(
        chooseBestShrineOptionIndex(['offer_plain', 'offer_non_res'], undefined, nonResLookup, {
          ownedRelics: ownedMixed,
          relicSynergyMode: true,
        }),
      ).toBe(0);
      expect(
        chooseBestShrineOptionIndex(['offer_non_res', 'offer_seal_2pc'], undefined, nonResLookup, {
          ownedRelics: ownedMixed,
          relicSynergyMode: true,
        }),
      ).toBe(1);

      // Live V1/V2 flake fix: `CdpPage.pressKey` MUST pipeline `keyDown` & `keyUp` back-to-back
      // without waiting for `keyDown` ACK so screenshot/CPU stalls never trigger 140ms double-steps!
      const dispatchedTypes: string[] = [];
      const pendingResolvers: Array<() => void> = [];
      const fakeClient = {
        send: (_method: string, params?: Record<string, unknown>) => {
          dispatchedTypes.push(String(params?.type ?? ''));
          return new Promise<Record<string, unknown>>((resolve) => {
            pendingResolvers.push(() => resolve({}));
          });
        },
        on: () => () => {},
      } as unknown as CdpBrowserClient;
      const fakePage = new CdpPage(fakeClient, 'ctx-pipe', 'tgt-pipe', 'sess-pipe');
      const pressPromise = fakePage.pressKey('ArrowLeft');
      // Both `keyDown` and `keyUp` MUST ALREADY be dispatched BEFORE `keyDown`'s ACK resolves!
      expect(dispatchedTypes).toEqual(['keyDown', 'keyUp']);
      for (const resolve of pendingResolvers) {
        resolve();
      }
      await pressPromise;
    });

    it('#32 (R54 efbd033 DOM parity: PASSIVE_PROBE_SCRIPT reads official .nc-synergy-strip pills while compat .nc-relic-synergy-hud is empty)', () => {
      const runSynergyProbe = (opts: {
        readonly hasStrip: boolean;
        readonly stripHidden: boolean;
        readonly stripAncestorHidden: boolean;
        readonly stripPillCount: number;
        readonly compatAttr: 'active' | 'empty';
        readonly compatText: string;
        readonly compatChipsCount: number;
      }): DomSnapshot => {
        const fakeWin: Record<string, unknown> = {
          addEventListener: () => {},
          removeEventListener: () => {},
          requestAnimationFrame: () => 1,
          cancelAnimationFrame: () => {},
          matchMedia: () => ({ matches: false }),
          performance: { now: () => 100 },
        };
        const fakeStripEl = opts.hasStrip
          ? {
              hidden: opts.stripHidden,
              closest: (sel: string) => (sel === '[hidden]' && opts.stripAncestorHidden ? {} : null),
              querySelectorAll: (sel: string) =>
                sel === '.nc-synergy-pill'
                  ? Array.from({ length: opts.stripPillCount }, () => ({}))
                  : [],
            }
          : null;
        const fakeCompatEl = {
          hidden: true,
          getAttribute: (k: string) => (k === 'data-relic-synergy-hud' ? opts.compatAttr : null),
          textContent: opts.compatText,
        };
        const fakeDoc = {
          addEventListener: () => {},
          removeEventListener: () => {},
          querySelector: (sel: string) => {
            if (sel === '.nc-synergy-strip') return fakeStripEl;
            if (sel === '.nc-relic-synergy-hud') return fakeCompatEl;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === '.nc-relic-synergy-hud .nc-relic-synergy-chip') {
              return Array.from({ length: opts.compatChipsCount }, () => ({}));
            }
            return [];
          },
        };
        new Function(
          'window',
          'document',
          'performance',
          'MutationObserver',
          'PerformanceObserver',
          'CanvasRenderingContext2D',
          PASSIVE_PROBE_SCRIPT,
        )(fakeWin, fakeDoc, fakeWin.performance, undefined, undefined, undefined);
        return (fakeWin.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot }).readDom();
      };

      // R54 official DOM: `.nc-synergy-strip` visible with 3 `.nc-synergy-pill` children,
      // while zero-pixel compat `.nc-relic-synergy-hud` has `data-relic-synergy-hud="active"` & empty text.
      expect(
        runSynergyProbe({
          hasStrip: true,
          stripHidden: false,
          stripAncestorHidden: false,
          stripPillCount: 3,
          compatAttr: 'active',
          compatText: '',
          compatChipsCount: 0,
        }).relicSynergyActiveCount,
      ).toBe(3);

      // Hidden `.nc-synergy-strip` or `[hidden]` ancestor MUST report 0 even if stale pills remain
      expect(
        runSynergyProbe({
          hasStrip: true,
          stripHidden: true,
          stripAncestorHidden: false,
          stripPillCount: 3,
          compatAttr: 'active',
          compatText: '',
          compatChipsCount: 0,
        }).relicSynergyActiveCount,
      ).toBe(0);
      expect(
        runSynergyProbe({
          hasStrip: true,
          stripHidden: false,
          stripAncestorHidden: true,
          stripPillCount: 3,
          compatAttr: 'active',
          compatText: '',
          compatChipsCount: 0,
        }).relicSynergyActiveCount,
      ).toBe(0);

      // Legacy pre-R54 fallback (no `.nc-synergy-strip` mounted): reads `.nc-relic-synergy-hud`
      expect(
        runSynergyProbe({
          hasStrip: false,
          stripHidden: true,
          stripAncestorHidden: false,
          stripPillCount: 0,
          compatAttr: 'active',
          compatText: '遗物共鸣 (2)',
          compatChipsCount: 2,
        }).relicSynergyActiveCount,
      ).toBe(2);
    });

    it('[R21-AuditFix #5a] decideExploreAction matches src/sim/index.ts drainable pairs (BattleReward/ShrineOffer + Altar/EliteTrial/Vault/Sanctuary & single modals with zero action_ignored)', () => {
      const validRelicIds = CONTENT_PACK.relics.slice(0, 5).map((r) => r.id);
      expect(validRelicIds).toHaveLength(5);

      const base = createShadowRun(42, 5);
      const altarNode = {
        id: 'altar_dual_0',
        pos: { ...base.dungeon.playerPos },
        kind: 'vitality_pact' as const,
        hpCostPct: 25,
        used: false,
      };
      const trialNode = {
        id: 'trial_dual_0',
        pos: { ...base.dungeon.playerPos },
        kind: 'ember_crucible' as const,
        rewardKind: 'rare_relic' as const,
        resolved: false,
      };
      const vaultNode = {
        id: 'vault_dual_0',
        pos: { ...base.dungeon.playerPos },
        opened: false,
        rarity: 'rare' as const,
        alertRadius: 4,
      };
      const sanctuaryNode = {
        id: 'sanctuary_dual_0',
        pos: { ...base.dungeon.playerPos },
        used: false,
      };
      const baseWithNodes: RunState = {
        ...base,
        phase: 'explore',
        altarMode: true,
        eliteTrialMode: true,
        vaultMode: true,
        sanctuaryMode: true,
        battleRewardMode: true,
        shrineChoiceMode: true,
        dungeon: {
          ...base.dungeon,
          altars: [altarNode],
          eliteTrials: [trialNode],
          vaults: [vaultNode],
          sanctuaries: [sanctuaryNode],
        },
      };

      // (a) BattleReward (2 relics) + ShrineOffer (3 relics):
      // src/sim/index.ts:7356-7470 consumes pendingBattleReward BEFORE pendingShrineOffer!
      // Before R21-AuditFix, strategy.ts checked ShrineOffer first and could pick optionIndex=2 -> invalid_reward_option!
      const battleRewardAndShrine: RunState = {
        ...baseWithNodes,
        pendingBattleReward: {
          encounterId: 'enc_dual_a',
          source: 'elite',
          relicIds: [validRelicIds[0]!, validRelicIds[1]!],
        },
        pendingShrineOffer: {
          shrineId: 'shrine_dual_a',
          relicIds: [validRelicIds[2]!, validRelicIds[3]!, validRelicIds[4]!],
        },
      };
      const planA1 = decideExploreAction(battleRewardAndShrine, { stepsOnFloor: 5, battlesOnFloor: 1 });
      expect(planA1.simInput.type).toBe('choose_reward');
      expect(planA1.reason.startsWith('battle_reward_')).toBe(true);
      if (planA1.simInput.type === 'choose_reward') {
        expect(planA1.simInput.optionIndex).toBeLessThan(2);
      }
      const afterA1 = stepShadow(battleRewardAndShrine, planA1.simInput);
      expect(afterA1.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterA1.pendingBattleReward).toBeUndefined();
      expect(afterA1.pendingShrineOffer).toBeDefined();

      const planA2 = decideExploreAction(afterA1, { stepsOnFloor: 5, battlesOnFloor: 1 });
      expect(planA2.simInput.type).toBe('choose_reward');
      expect(planA2.reason.startsWith('shrine_')).toBe(true);
      const afterA2 = stepShadow(afterA1, planA2.simInput);
      expect(afterA2.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterA2.pendingShrineOffer).toBeUndefined();

      // (b) BattleReward + Vault: handleChooseVault rejects battle_reward_pending, while choose_reward drains BattleReward first -> Vault drains cleanly next!
      const rewardAndVault: RunState = {
        ...baseWithNodes,
        pendingBattleReward: {
          encounterId: 'enc_dual_b',
          source: 'elite',
          relicIds: validRelicIds.slice(0, 2),
        },
        pendingVaultId: vaultNode.id,
      };
      const planB1 = decideExploreAction(rewardAndVault, { stepsOnFloor: 5, battlesOnFloor: 1 });
      expect(planB1.simInput.type).toBe('choose_reward');
      const afterB1 = stepShadow(rewardAndVault, planB1.simInput);
      expect(afterB1.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterB1.pendingBattleReward).toBeUndefined();
      expect(afterB1.pendingVaultId).toBe(vaultNode.id);

      const planB2 = decideExploreAction(afterB1, { stepsOnFloor: 5, battlesOnFloor: 1 });
      expect(planB2.simInput.type).toBe('choose_vault');
      const afterB2 = stepShadow(afterB1, planB2.simInput);
      expect(afterB2.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterB2.pendingVaultId).toBeUndefined();

      // (c) ShrineOffer + Sanctuary: handleChooseSanctuary rejects shrine_offer_pending, while choose_reward drains ShrineOffer first -> Sanctuary drains cleanly next!
      const shrineAndSanctuary: RunState = {
        ...baseWithNodes,
        pendingShrineOffer: {
          shrineId: 'shrine_dual_c',
          relicIds: validRelicIds.slice(0, 3),
        },
        pendingSanctuaryId: sanctuaryNode.id,
      };
      const planC1 = decideExploreAction(shrineAndSanctuary, { stepsOnFloor: 5, battlesOnFloor: 0 });
      expect(planC1.simInput.type).toBe('choose_reward');
      const afterC1 = stepShadow(shrineAndSanctuary, planC1.simInput);
      expect(afterC1.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterC1.pendingShrineOffer).toBeUndefined();
      expect(afterC1.pendingSanctuaryId).toBe(sanctuaryNode.id);

      const planC2 = decideExploreAction(afterC1, { stepsOnFloor: 5, battlesOnFloor: 0 });
      expect(planC2.simInput.type).toBe('choose_sanctuary');
      const afterC2 = stepShadow(afterC1, planC2.simInput);
      expect(afterC2.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterC2.pendingSanctuaryId).toBeUndefined();

      // (d) Single-modal Altar, EliteTrial, Vault, Sanctuary all align with ExploreScene.onKeyDown & drain with zero action_ignored
      for (const singleCase of [
        { patch: { pendingAltarId: altarNode.id }, expectedType: 'choose_altar' },
        { patch: { pendingEliteTrialId: trialNode.id }, expectedType: 'choose_elite_trial' },
        { patch: { pendingVaultId: vaultNode.id }, expectedType: 'choose_vault' },
        { patch: { pendingSanctuaryId: sanctuaryNode.id }, expectedType: 'choose_sanctuary' },
      ] as const) {
        const st: RunState = { ...baseWithNodes, ...singleCase.patch };
        const plan = decideExploreAction(st, { stepsOnFloor: 5, battlesOnFloor: 0 });
        expect(plan.simInput.type).toBe(singleCase.expectedType);
        const after = stepShadow(st, plan.simInput);
        expect(after.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      }

      // (e) ExploreScene.handleKeyDown non-reward tie-break (Altar > EliteTrial > Vault > Sanctuary)
      // PLUS real `stepShadow()` verification of remaining non-reward mutual-rejection pairs
      // (`R26 Audit #6 [P2]`: `src/sim/index.ts` `2247-2255`, `2490-2498`, `3131-3139`, `3228-3236`)
      // AND [QA-Sim-RewardAltarMutualDeadlock] clean 2-step drain verification (choose_reward now
      // drains ShrineOffer / BattleReward FIRST ahead of Altar / EliteTrial, while choose_altar /
      // choose_elite_trial still reject while reward/shrine is pending).
      const nonRewardPairs = [
        {
          patch: { pendingAltarId: altarNode.id, pendingEliteTrialId: trialNode.id },
          expectedBotType: 'choose_altar' as const,
          firstInput: { type: 'choose_altar' as const, choice: 'leave' as const },
          firstRejectReason: 'pending_elite_trial_choice',
          secondInput: { type: 'choose_elite_trial' as const, choice: 'leave' as const },
          secondRejectReason: 'altar_choice_pending',
        },
        {
          patch: { pendingEliteTrialId: trialNode.id, pendingVaultId: vaultNode.id },
          expectedBotType: 'choose_elite_trial' as const,
          firstInput: { type: 'choose_elite_trial' as const, choice: 'leave' as const },
          firstRejectReason: 'vault_choice_pending',
          secondInput: { type: 'choose_vault' as const, choice: 'leave' as const },
          secondRejectReason: 'pending_elite_trial_choice',
        },
        {
          patch: { pendingVaultId: vaultNode.id, pendingSanctuaryId: sanctuaryNode.id },
          expectedBotType: 'choose_vault' as const,
          firstInput: { type: 'choose_vault' as const, choice: 'leave' as const },
          firstRejectReason: 'sanctuary_choice_pending',
          secondInput: { type: 'choose_sanctuary' as const, choice: 'leave' as const },
          secondRejectReason: 'vault_choice_pending',
        },
      ] as const;

      for (const pair of nonRewardPairs) {
        const st: RunState = { ...baseWithNodes, ...pair.patch };
        expect(decideExploreAction(st, { stepsOnFloor: 5, battlesOnFloor: 0 }).simInput.type).toBe(
          pair.expectedBotType,
        );
        expect(
          stepShadow(st, pair.firstInput).lastEvents.some(
            (ev) => ev.type === 'action_ignored' && ev.reason === pair.firstRejectReason,
          ),
        ).toBe(true);
        expect(
          stepShadow(st, pair.secondInput).lastEvents.some(
            (ev) => ev.type === 'action_ignored' && ev.reason === pair.secondRejectReason,
          ),
        ).toBe(true);
      }

      // ShrineOffer + Altar: handleChooseAltar rejects shrine_offer_pending, while choose_reward drains ShrineOffer first -> Altar drains cleanly next!
      const shrineAndAltar: RunState = {
        ...baseWithNodes,
        pendingShrineOffer: {
          shrineId: 'shrine_deadlock',
          relicIds: validRelicIds.slice(0, 2),
        },
        pendingAltarId: altarNode.id,
      };
      expect(
        stepShadow(shrineAndAltar, { type: 'choose_altar', choice: 'leave' }).lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'shrine_offer_pending',
        ),
      ).toBe(true);
      const planE1 = decideExploreAction(shrineAndAltar, { stepsOnFloor: 5, battlesOnFloor: 0 });
      expect(planE1.simInput.type).toBe('choose_reward');
      const afterE1 = stepShadow(shrineAndAltar, planE1.simInput);
      expect(afterE1.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterE1.pendingShrineOffer).toBeUndefined();
      expect(afterE1.pendingAltarId).toBe(altarNode.id);
      const planE2 = decideExploreAction(afterE1, { stepsOnFloor: 5, battlesOnFloor: 0 });
      expect(planE2.simInput.type).toBe('choose_altar');
      const afterE2 = stepShadow(afterE1, planE2.simInput);
      expect(afterE2.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterE2.pendingAltarId).toBeUndefined();

      // ShrineOffer + EliteTrial: handleChooseEliteTrial rejects shrine_offer_pending, while choose_reward drains ShrineOffer first -> EliteTrial drains cleanly next!
      const shrineAndTrial: RunState = {
        ...baseWithNodes,
        pendingShrineOffer: {
          shrineId: 'shrine_trial_deadlock',
          relicIds: validRelicIds.slice(0, 2),
        },
        pendingEliteTrialId: trialNode.id,
      };
      expect(
        stepShadow(shrineAndTrial, { type: 'choose_elite_trial', choice: 'leave' }).lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'shrine_offer_pending',
        ),
      ).toBe(true);
      const planS1 = decideExploreAction(shrineAndTrial, { stepsOnFloor: 5, battlesOnFloor: 0 });
      expect(planS1.simInput.type).toBe('choose_reward');
      const afterS1 = stepShadow(shrineAndTrial, planS1.simInput);
      expect(afterS1.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterS1.pendingShrineOffer).toBeUndefined();
      expect(afterS1.pendingEliteTrialId).toBe(trialNode.id);
      const planS2 = decideExploreAction(afterS1, { stepsOnFloor: 5, battlesOnFloor: 0 });
      expect(planS2.simInput.type).toBe('choose_elite_trial');
      const afterS2 = stepShadow(afterS1, planS2.simInput);
      expect(afterS2.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterS2.pendingEliteTrialId).toBeUndefined();

      // BattleReward + EliteTrial: handleChooseEliteTrial rejects battle_reward_pending, while choose_reward drains BattleReward first -> EliteTrial drains cleanly next!
      const rewardAndTrial: RunState = {
        ...baseWithNodes,
        pendingBattleReward: {
          encounterId: 'enc_dual_trial',
          source: 'elite',
          relicIds: validRelicIds.slice(0, 2),
        },
        pendingEliteTrialId: trialNode.id,
      };
      expect(
        stepShadow(rewardAndTrial, { type: 'choose_elite_trial', choice: 'leave' }).lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'battle_reward_pending',
        ),
      ).toBe(true);
      const planF1 = decideExploreAction(rewardAndTrial, { stepsOnFloor: 5, battlesOnFloor: 1 });
      expect(planF1.simInput.type).toBe('choose_reward');
      const afterF1 = stepShadow(rewardAndTrial, planF1.simInput);
      expect(afterF1.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterF1.pendingBattleReward).toBeUndefined();
      expect(afterF1.pendingEliteTrialId).toBe(trialNode.id);
      const planF2 = decideExploreAction(afterF1, { stepsOnFloor: 5, battlesOnFloor: 1 });
      expect(planF2.simInput.type).toBe('choose_elite_trial');
      const afterF2 = stepShadow(afterF1, planF2.simInput);
      expect(afterF2.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      expect(afterF2.pendingEliteTrialId).toBeUndefined();
    });

    it('#35 (R26-AuditFix / R27 DeepAudit #1 & #6: verifyDomMatchesShadow suppresses lower explore modals while shrine/reward is open, and validateRunPerfBudget fails closed on omitted reloadSegment longTasksSupported)', () => {
      // (1) R27 DeepAudit #1 [P1]: ExploreScene.refreshViewModel & syncEliteTrialOverlay suppress
      //     sanctuary/vault/altar/eliteTrial modals while pendingShrineOffer or pendingBattleReward
      //     is active (eaf0eb8c). verifyDomMatchesShadow MUST expect lower modals false while
      //     expectShrine is true, reject any lower modal leaking true, and still enforce lower
      //     modals once expectShrine clears.
      const base = createShadowRun(2601, 5);
      const validRelicIds = CONTENT_PACK.relics.slice(0, 3).map((r) => r.id);
      const sanctuaryNode = { id: 'sanc_sup_1', pos: { x: 1, y: 1 }, used: false };
      const vaultNode = {
        id: 'vault_sup_1',
        pos: { x: 2, y: 1 },
        alertRadius: 4,
        opened: false,
      };
      const altarNode = {
        id: 'altar_sup_1',
        pos: { x: 3, y: 1 },
        kind: 'sight_pact' as const,
        used: false,
        hpCostPct: 25,
      };
      const trialNode = {
        id: 'trial_sup_1',
        pos: { x: 4, y: 1 },
        kind: 'ember_crucible' as const,
        rewardKind: 'rare_relic' as const,
        resolved: false,
      };
      const baseConcurrent: RunState = {
        ...base,
        sanctuaryMode: true,
        vaultMode: true,
        altarMode: true,
        eliteTrialMode: true,
        floorThemeMode: false,
        relicSynergyMode: false,
        dungeon: {
          ...base.dungeon,
          sanctuaries: [sanctuaryNode],
          vaults: [vaultNode],
          altars: [altarNode],
          eliteTrials: [trialNode],
        },
      };
      const buildExploreDom = (
        state: RunState,
        overrides: Partial<DomSnapshot> = {},
      ): DomSnapshot => ({
        ready: true,
        floorBadgeText: `第 ${state.floor}/${state.maxFloors} 层`,
        floor: state.floor,
        maxFloors: state.maxFloors,
        stepCount: state.stats.stepsTaken,
        relicCount: state.relics.length,
        relicIds: state.relics.map((r) => r.id),
        codexPactedCount: state.codex.pactedSpeciesCount,
        minimapHidden: false,
        playerX: state.dungeon.playerPos.x,
        playerY: state.dungeon.playerPos.y,
        motionBtnText: '动画：完整',
        motionBtnTitle: '切换动画',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: false,
        bindingTargetName: '',
        bindingChancePct: null,
        conditionPillState: 'hidden',
        battleFleeDisabled: false,
        battleTurn: null,
        whisperBarVisible: false,
        whisperTick: null,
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
        partySlots: state.party.members.map((m, idx) => ({
          index: idx,
          empty: false,
          active: idx === state.party.activeIndex,
          name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
        ...overrides,
      });

      const rewardStates: ReadonlyArray<{ readonly label: string; readonly state: RunState }> = [
        {
          label: 'shrine+all4',
          state: {
            ...baseConcurrent,
            pendingShrineOffer: { shrineId: 'shrine_sup_1', relicIds: validRelicIds },
            pendingSanctuaryId: sanctuaryNode.id,
            pendingVaultId: vaultNode.id,
            pendingAltarId: altarNode.id,
            pendingEliteTrialId: trialNode.id,
          },
        },
        {
          label: 'battleReward+all4',
          state: {
            ...baseConcurrent,
            pendingBattleReward: {
              encounterId: 'enc_rew_sup',
              source: 'elite',
              relicIds: validRelicIds,
            },
            pendingSanctuaryId: sanctuaryNode.id,
            pendingVaultId: vaultNode.id,
            pendingAltarId: altarNode.id,
            pendingEliteTrialId: trialNode.id,
          },
        },
      ];

      for (const { label, state } of rewardStates) {
        // Bilateral check (R28 StrictAudit #2): real projectRunStateToViewModel keeps the reward
        // modal populated while ExploreScene suppresses lower modals in DOM.
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        expect(vm.shrineOffer).not.toBeNull();
        // Live ExploreScene suppresses all 4 lower modals while shrine/reward is open -> MUST pass!
        const suppressedDom = buildExploreDom(state, {
          shrineOpen: true,
          sanctuaryOpen: false,
          vaultOpen: false,
          altarOpen: false,
          eliteTrialOpen: false,
        });
        expect(verifyDomMatchesShadow(suppressedDom, state, { context: label })).toEqual([]);

        // Negative control: any lower modal leaking `true` while shrine/reward is open MUST fail!
        for (const [field, expectedMsg] of [
          ['sanctuaryOpen', 'sanctuary modal mismatch'],
          ['vaultOpen', 'vault modal mismatch'],
          ['altarOpen', 'altar modal mismatch'],
          ['eliteTrialOpen', 'elite trial modal mismatch'],
        ] as const) {
          const leakedDom = { ...suppressedDom, [field]: true };
          const leakErrs = verifyDomMatchesShadow(leakedDom, state, { context: `${label}/${field}` });
          expect(leakErrs.some((e) => e.includes(expectedMsg))).toBe(true);
        }
      }

      // Non-concurrent control: once shrine/reward is absent, lower modals MUST still be checked!
      const vaultOnlyState: RunState = {
        ...baseConcurrent,
        pendingVaultId: vaultNode.id,
      };
      expect(
        verifyDomMatchesShadow(
          buildExploreDom(vaultOnlyState, { vaultOpen: true, vaultOptionCount: 2 }),
          vaultOnlyState,
        ),
      ).toEqual([]);
      expect(
        verifyDomMatchesShadow(
          buildExploreDom(vaultOnlyState, { vaultOpen: false }),
          vaultOnlyState,
        ).some((e) => e.includes('vault modal mismatch')),
      ).toBe(true);

      // (2) R27 DeepAudit #6 [P2]: validateRunPerfBudget MUST fail closed when reloadSegment
      //     `longTasksSupported` is omitted (`undefined`) instead of only rejecting `=== false`!
      const cleanFp: FramePacingSummary = {
        totalFrames: 120,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 16.8,
        p95Ms: 16.8,
        p99Ms: 16.8,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        bootFrames: 5,
        bootMaxFrameMs: 16.8,
      };
      const cleanLt = {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      };
      const baseSeg: ReloadSegmentMetrics = {
        frames: 60,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 16.8,
        p95Ms: 16.8,
        p99Ms: 16.8,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        bootMaxFrameMs: 16.8,
        gameplayLongTasks: 0,
        bootLongTasks: 0,
        longTasksSupported: true,
      };
      const segMissingLt = {
        ...baseSeg,
        longTasksSupported: undefined as unknown as boolean,
      };
      const missingPreErrs = validateRunPerfBudget(
        { runLabel: 'r27-missing-seg-lt', framePacing: cleanFp, longTasks: cleanLt },
        { preReload: segMissingLt, postReload: baseSeg },
      );
      expect(
        missingPreErrs.some(
          (e) => e.includes('preReload') && e.includes('LongTask observer unsupported'),
        ),
      ).toBe(true);
      const missingPostErrs = validateRunPerfBudget(
        { runLabel: 'r27-missing-seg-lt-post', framePacing: cleanFp, longTasks: cleanLt },
        { preReload: baseSeg, postReload: segMissingLt },
      );
      expect(
        missingPostErrs.some(
          (e) => e.includes('postReload') && e.includes('LongTask observer unsupported'),
        ),
      ).toBe(true);
      expect(
        validateRunPerfBudget(
          { runLabel: 'r27-supported-seg-lt', framePacing: cleanFp, longTasks: cleanLt },
          { preReload: baseSeg, postReload: baseSeg },
        ),
      ).toEqual([]);
    });

    it('#36 (R27-AuditFix / R28 StrictAudit #1, #4 & Visual Hooks: 5F post-boss direct exit stairs, transition-only layout checkpoint sampling, and 2F lantern / 4F dry-dodge tide-surge / boss-charge shot predicates)', () => {
      // (1) R28 StrictAudit #1 [P1]: After 8bf71856 disperses 5F wild encounters on final-boss
      //     victory (`floor === maxFloors && stairsUnlocked`), decideExploreAction MUST head straight
      //     to unlocked 5F stairs (`seek_stairs`) instead of detouring to unused Sanctuary / Shrine / Vault!
      const raw5 = createShadowRun(2701, 5);
      // Build a clean 9x5 open corridor: player at (1,2), Sanctuary at (2,2), Shrine at (3,2),
      // Vault at (4,2), Stairs at (7,2) — all closer than stairs!
      const w = 9;
      const h = 5;
      const tiles: TileKind[] = [];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          tiles.push(x === 0 || y === 0 || x === w - 1 || y === h - 1 ? 'wall' : 'floor');
        }
      }
      const explored = Array.from({ length: w * h }, () => true);
      const visible = Array.from({ length: w * h }, () => true);
      const hurtMembers = raw5.party.members.map((m, idx) => ({
        ...m,
        hp: idx === 0 ? Math.max(1, Math.floor(m.maxHp * 0.4)) : Math.max(1, Math.floor(m.maxHp * 0.5)),
      }));
      const postBossF5Base: RunState = {
        ...raw5,
        phase: 'explore',
        floor: 5,
        maxFloors: 5,
        sanctuaryMode: true,
        vaultMode: true,
        shrineChoiceMode: true,
        altarMode: true,
        eliteTrialMode: true,
        party: { ...raw5.party, members: hurtMembers },
        dungeon: {
          ...raw5.dungeon,
          width: w,
          height: h,
          tiles,
          explored,
          visible,
          playerPos: { x: 1, y: 2 },
          stairsPos: { x: 7, y: 2 },
          stairsUnlocked: true,
          encounters: [],
          traps: [],
          altars: [{ id: 'altar_f5_post', pos: { x: 5, y: 2 }, kind: 'vitality_pact', used: false, hpCostPct: 15 }],
          eliteTrials: [
            {
              id: 'trial_f5_post',
              pos: { x: 6, y: 2 },
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              resolved: false,
            },
          ],
          secretRooms: [],
          sanctuaries: [{ id: 'sanc_f5_post', pos: { x: 2, y: 2 }, used: false }],
          shrines: [{ id: 'shrine_f5_post', pos: { x: 3, y: 2 }, claimed: false }],
          vaults: [{ id: 'vault_f5_post', pos: { x: 4, y: 2 }, opened: false, alertRadius: 4 }],
        },
      };
      const f5Plan = decideExploreAction(postBossF5Base, { stepsOnFloor: 10, battlesOnFloor: 4 });
      expect(f5Plan.reason).toBe('seek_stairs');
      // Even when standing directly on a sanctuary/shrine/vault/altar/elite-trial tile after 5F boss victory, walk to stairs!
      for (const poiPos of [
        { x: 2, y: 2 },
        { x: 3, y: 2 },
        { x: 4, y: 2 },
        { x: 5, y: 2 },
        { x: 6, y: 2 },
      ]) {
        const onPoi = {
          ...postBossF5Base,
          dungeon: { ...postBossF5Base.dungeon, playerPos: poiPos },
        };
        expect(decideExploreAction(onPoi, { stepsOnFloor: 10, battlesOnFloor: 4 }).reason).toBe(
          'seek_stairs',
        );
      }
      // Control: on Floor 4 (`floor < maxFloors`), hurt party DOES still seek Sanctuary first!
      const f4HurtControl: RunState = {
        ...postBossF5Base,
        floor: 4,
      };
      expect(decideExploreAction(f4HurtControl, { stepsOnFloor: 10, battlesOnFloor: 4 }).reason).toBe(
        'seek_sanctuary',
      );
      // Defense-in-depth R39 #6: even with a full-HP 3-member party (where Blood-Pact Altar & Elite Trial are
      // acceptable on Floor 4), post-5F-boss MUST still walk straight to `seek_stairs`!
      const fullHpMembers = raw5.party.members.map((m) => ({ ...m, hp: m.maxHp }));
      const healthyPostBossF5: RunState = {
        ...postBossF5Base,
        party: { ...raw5.party, members: fullHpMembers },
        dungeon: {
          ...postBossF5Base.dungeon,
          sanctuaries: [],
          shrines: [],
          vaults: [],
        },
      };
      expect(decideExploreAction(healthyPostBossF5, { stepsOnFloor: 10, battlesOnFloor: 4 }).reason).toBe(
        'seek_stairs',
      );
      expect(
        decideExploreAction({ ...healthyPostBossF5, floor: 4 }, { stepsOnFloor: 10, battlesOnFloor: 4 }).reason,
      ).toBe('seek_altar');
      expect(
        decideExploreAction(
          {
            ...healthyPostBossF5,
            floor: 4,
            dungeon: { ...healthyPostBossF5.dungeon, altars: [] },
          },
          { stepsOnFloor: 10, battlesOnFloor: 4 },
        ).reason,
      ).toBe('seek_elite_trial');

      // (2) R28 StrictAudit #4 [P1]: shouldSampleMidRunLayoutCheckpoint fires ONLY on modal-open
      //     transitions (false -> true) incl. sanctuaryOpen & pactReplaceOpen — NEVER on steady intra-battle turns!
      const closedFlags = {
        shrineOpen: false,
        sanctuaryOpen: false,
        vaultOpen: false,
        altarOpen: false,
        eliteTrialOpen: false,
        pactReplaceOpen: false,
      };
      expect(shouldSampleMidRunLayoutCheckpoint(closedFlags, closedFlags)).toBe(false);
      for (const modalKey of [
        'shrineOpen',
        'sanctuaryOpen',
        'vaultOpen',
        'altarOpen',
        'eliteTrialOpen',
        'pactReplaceOpen',
      ] as const) {
        const opened = { ...closedFlags, [modalKey]: true };
        expect(shouldSampleMidRunLayoutCheckpoint(closedFlags, opened)).toBe(true);
        // Already-open steady turn MUST NOT re-sample!
        expect(shouldSampleMidRunLayoutCheckpoint(opened, opened)).toBe(false);
      }

      // (3) R27 Visual Hooks (shots=ON only): 2F lantern-lit, 4F dry-dodge visible tide-surge, boss-charge
      const f2LitState: RunState = {
        ...postBossF5Base,
        floor: 2,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'stele_mist',
          steleBraziers: [
            {
              id: 'b1',
              pos: { x: 2, y: 2 },
              state: 'lit',
              turnsRemaining: 8,
              lightRadius: 4,
              alertRadius: 4,
            },
          ],
        } as unknown as NonNullable<RunState['floorTheme']>,
      };
      expect(shouldCaptureLanternLitShot(f2LitState, false)).toBe(true);
      expect(
        shouldCaptureLanternLitShot(
          { ...f2LitState, pendingVaultId: 'vault_f5_post' },
          true,
        ),
      ).toBe(false);
      const f2UnlitState: RunState = {
        ...f2LitState,
        floorTheme: {
          ruleId: 'stele_mist',
          steleBraziers: [
            {
              id: 'b1',
              pos: { x: 2, y: 2 },
              state: 'unlit',
              turnsRemaining: 0,
              lightRadius: 4,
              alertRadius: 4,
            },
          ],
        } as unknown as NonNullable<RunState['floorTheme']>,
      };
      expect(shouldCaptureLanternLitShot(f2UnlitState, false)).toBe(false);
      expect(shouldCaptureLanternLitShot(f2UnlitState, true)).toBe(true);

      const floodMask = Array.from({ length: w * h }, (_, idx) => idx === 2 * w + 3);
      const f4SurgeVisible: RunState = {
        ...postBossF5Base,
        floor: 4,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          corrodeTide: {
            phase: 'surge',
            turnsUntilShift: 1,
            floodedMask: floodMask,
            surgeDamage: 6,
          },
        } as unknown as NonNullable<RunState['floorTheme']>,
      };
      // Dry-dodge (triggeredDamageThisStep=false) with >=1 visible flooded tile -> captures tide-surge!
      expect(shouldCaptureTideSurgeShot(f4SurgeVisible, false)).toBe(true);
      // Zero visible flooded tiles (all hidden) -> skips empty shot!
      const f4SurgeInvisible: RunState = {
        ...f4SurgeVisible,
        dungeon: {
          ...f4SurgeVisible.dungeon,
          visible: Array.from({ length: w * h }, () => false),
        },
      };
      expect(shouldCaptureTideSurgeShot(f4SurgeInvisible, false)).toBe(false);
      // Pending explore offer suppresses world-canvas tide shot!
      expect(
        shouldCaptureTideSurgeShot(
          { ...f4SurgeVisible, pendingVaultId: 'vault_f5_post' },
          true,
        ),
      ).toBe(false);

      // Boss charge shot: fires ONLY on boss battle turn with active bossState.charge and !pactReplaceOpen
      const bossChargingState: RunState = {
        ...postBossF5Base,
        phase: 'battle',
        battle: {
          encounterId: 'enc_boss_charge',
          turn: 2,
          isBoss: true,
          enemies: [],
          pactTargetUid: 'b0',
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
            chanceBp: 2000,
            breakdown: {
              baseBp: 2000,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 0,
            },
            bondCondition: null,
            conditionMet: true,
          },
          awaitingAction: 'player',
          skillCooldowns: {},
          triggeredOnceKeys: [],
          bossState: {
            archetypeId: 'f5_abyss_fume',
            bossUid: 'b0',
            phase: 2,
            maxPhases: 3,
            phaseThresholdsBp: [7000, 3500],
            summonCount: 1,
            turnsSinceCharge: 0,
            charge: {
              ultimateId: 'boss_ult_fume',
              element: 'water',
              targetRow: 'all',
              basePower: 30,
              pierceShield: false,
              remainingTurns: 2,
              totalTurns: 2,
              interruptKinds: ['min_weakness'],
              interruptMinWeakness: 2,
              backlashDamageBp: 1000,
              backlashWeakness: 1,
              backlashVulnerable: 1,
            },
          },
        },
      };
      expect(shouldCaptureBossChargeShot(bossChargingState, { pactReplaceOpen: false })).toBe(true);
      expect(shouldCaptureBossChargeShot(bossChargingState, { pactReplaceOpen: true })).toBe(false);
      expect(
        shouldCaptureBossChargeShot(
          {
            ...bossChargingState,
            battle: {
              ...bossChargingState.battle!,
              bossState: { ...bossChargingState.battle!.bossState!, charge: null },
            },
          },
          { pactReplaceOpen: false },
        ),
      ).toBe(false);
    });

    it('R39 #5 [BotDrift][P2]: strategy bfsPath & encounter seeking respect disengageGraceSteps >= 2 pass-through contract', () => {
      const base = createShadowRun(42, 5);
      // Narrow 1-tile corridor: player(1,1) -> disengaged common(2,1) -> shrine(3,1) -> stairs(4,1)
      const w = 6;
      const h = 3;
      const tiles: TileKind[] = [];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          tiles.push(y === 1 && x >= 1 && x <= 4 ? 'floor' : 'wall');
        }
      }
      const explored = Array.from({ length: w * h }, () => true);
      const visible = Array.from({ length: w * h }, () => true);

      const corridorFloor: DungeonFloor = {
        ...base.dungeon,
        width: w,
        height: h,
        tiles,
        explored,
        visible,
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 4, y: 1 },
        stairsUnlocked: true,
        traps: [],
        sanctuaries: [],
        vaults: [],
        altars: [],
        eliteTrials: [],
        secretRooms: [],
        shrines: [{ id: 'shrine_behind_fled', pos: { x: 3, y: 1 }, claimed: false }],
        encounters: [
          {
            id: 'enc_fled_corridor',
            speciesId: 'seal_ink',
            pos: { x: 2, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
            disengageGraceSteps: 2,
          },
        ],
      };

      // (a) Adjacent (manhattan=1, step 0) disengaged COMMON encounter (grace>=2) is pass-through in `movement.ts:368` -> bfsPath(avoidEncounters=true) MUST pass through!
      expect(bfsPath(corridorFloor, { x: 1, y: 1 }, new Set(['3,1']), true)).toEqual(['right', 'right']);

      // (a2) Elite tier stays blocked under `avoidEncounters=true` (prevents trapping a wounded party behind a just-fled corridor elite)
      const eliteGraceFloor: DungeonFloor = {
        ...corridorFloor,
        encounters: [{ ...corridorFloor.encounters[0]!, tier: 'elite', disengageGraceSteps: 3 }],
      };
      expect(bfsPath(eliteGraceFloor, { x: 1, y: 1 }, new Set(['3,1']), true)).toBeNull();

      // (a3) Step >= 1 detour reaching an adjacent disengaged common MUST stay blocked because grace decrements on every move!
      const detourTiles: TileKind[] = [];
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 5; x += 1) {
          detourTiles.push(x >= 1 && x <= 3 && y >= 1 && y <= 2 ? 'floor' : 'wall');
        }
      }
      const detourFloor: DungeonFloor = {
        ...corridorFloor,
        width: 5,
        height: 4,
        tiles: detourTiles,
        explored: Array.from({ length: 20 }, () => true),
        visible: Array.from({ length: 20 }, () => true),
        playerPos: { x: 1, y: 1 },
        encounters: [{ ...corridorFloor.encounters[0]!, pos: { x: 2, y: 1 }, disengageGraceSteps: 2 }],
      };
      // Blocking direct step-0 `(2,1)` via `avoidFirstStepCoords` forces any path through `(2,1)` to take >=2 steps,
      // by which time `grace=2` has expired -> bfsPath MUST route around `(2,1)` via `(1,2)->(2,2)->(3,2)->(3,1)`!
      expect(
        bfsPath(detourFloor, { x: 1, y: 1 }, new Set(['3,1']), true, false, new Set(['2,1'])),
      ).toEqual(['down', 'right', 'right', 'up']);

      // (b) grace=1 STILL engages on bump -> MUST remain blocked!
      const grace1Floor: DungeonFloor = {
        ...corridorFloor,
        encounters: [{ ...corridorFloor.encounters[0]!, disengageGraceSteps: 1 }],
      };
      expect(bfsPath(grace1Floor, { x: 1, y: 1 }, new Set(['3,1']), true)).toBeNull();

      // (c) Boss tier NEVER has pass-through grace -> MUST remain blocked!
      const bossFloor: DungeonFloor = {
        ...corridorFloor,
        encounters: [{ ...corridorFloor.encounters[0]!, tier: 'boss', disengageGraceSteps: 3 }],
      };
      expect(bfsPath(bossFloor, { x: 1, y: 1 }, new Set(['3,1']), true)).toBeNull();

      // (d) Non-adjacent (manhattan=2) grace=2 encounter drops to grace=1 before arrival -> MUST remain blocked!
      const farGrace2Floor: DungeonFloor = {
        ...corridorFloor,
        encounters: [{ ...corridorFloor.encounters[0]!, pos: { x: 3, y: 1 }, disengageGraceSteps: 2 }],
      };
      expect(bfsPath(farGrace2Floor, { x: 1, y: 1 }, new Set(['4,1']), true)).toBeNull();

      // (e) `seek_nearby_encounter` MUST NOT walk onto a pass-through disengaged common encounter; `seek_floor1_encounter` prefers engageable common over disengaged common!
      const commonOnlyState: RunState = {
        ...base,
        phase: 'explore',
        floor: 2,
        maxFloors: 5,
        dungeon: {
          ...corridorFloor,
          shrines: [],
          encounters: [
            {
              id: 'enc_disengaged_common',
              speciesId: 'seal_ink',
              pos: { x: 2, y: 1 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 3,
              resolved: false,
              disengageGraceSteps: 3,
            },
          ],
        },
      };
      expect(
        decideExploreAction(commonOnlyState, { stepsOnFloor: 2, battlesOnFloor: 0 }).reason,
      ).toBe('seek_stairs');

      // Floor 1 with an adjacent disengaged common (x=2) AND an engageable common (x=4): MUST prefer engageable common!
      const f1MixTiles: TileKind[] = [];
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 7; x += 1) {
          f1MixTiles.push(x >= 1 && x <= 5 && y >= 1 && y <= 3 ? 'floor' : 'wall');
        }
      }
      const f1MixState: RunState = {
        ...base,
        phase: 'explore',
        floor: 1,
        maxFloors: 5,
        dungeon: {
          ...base.dungeon,
          width: 7,
          height: 5,
          tiles: f1MixTiles,
          explored: Array.from({ length: 35 }, () => true),
          visible: Array.from({ length: 35 }, () => true),
          playerPos: { x: 3, y: 2 },
          stairsPos: { x: 5, y: 3 },
          stairsUnlocked: true,
          shrines: [],
          sanctuaries: [],
          vaults: [],
          traps: [],
          altars: [],
          eliteTrials: [],
          secretRooms: [],
          encounters: [
            {
              id: 'enc_f1_disengaged',
              speciesId: 'seal_ink',
              pos: { x: 2, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 3,
              resolved: false,
              disengageGraceSteps: 3,
            },
            {
              id: 'enc_f1_active',
              speciesId: 'seal_ink',
              pos: { x: 5, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 3,
              resolved: false,
            },
          ],
        },
      };
      const f1MixPlan = decideExploreAction(f1MixState, { stepsOnFloor: 2, battlesOnFloor: 0 });
      expect(f1MixPlan.reason).toBe('seek_floor1_encounter');
      expect(f1MixPlan.simInput).toEqual({ type: 'move', dir: 'right' });
    });
  });
});
