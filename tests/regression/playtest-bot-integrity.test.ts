import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import type {
  BattleState,
  CreatureInstance,
  DungeonFloor,
  PactConditionDef,
  RunState,
  TileKind,
} from '../../src/sim/index';
import { CdpBrowserClient, CdpPage } from '../../tools/playtest/cdp';
import {
  evaluateMotionPresetVerification,
  validateBattleEntries,
} from '../../tools/playtest/playthrough';
import {
  PASSIVE_PROBE_SCRIPT,
  type BattleEntryMetric,
  type BattleEntryStatus,
  type DomSnapshot,
} from '../../tools/playtest/probe';
import {
  BattleUiMirror,
  chooseBestShrineOptionIndex,
  createShadowRun,
  decideBattleAction,
  decideExploreAction,
  findFloor1WalkCorridor,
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

  describe('[P1] 1.4 Shrine downside scoring & Floor 5 post-boss encounter avoidance', () => {
    it('penalizes severe downsides across all downside ops and zero-synergy clan/element filters', () => {
      const party = createShadowRun(42, 5).party.members; // echo/metal, corrode/wood, ember/fire

      // 1. Severe negative bond rate (-24%) vs mild (-1%)
      expect(chooseBestShrineOptionIndex(['relic_ember_wick', 'relic_echo_bell'], party)).toBe(1);

      // 2. Severe incoming damage penalty (+10% incoming) vs mild floor heal (-4%)
      expect(chooseBestShrineOptionIndex(['relic_cinder_flint', 'relic_jade_peg'], party)).toBe(1);

      // 3. Zero-synergy clanFilter (seal) + -10% max HP vs universal dungeon relic
      expect(chooseBestShrineOptionIndex(['relic_bronze_clepsydra', 'relic_mist_clasp'], party)).toBe(
        1,
      );

      // 4. Zero-synergy elementFilter (water) vs matching elementFilter (wood)
      expect(chooseBestShrineOptionIndex(['relic_abyss_inkstone', 'relic_wither_staff'], party)).toBe(
        1,
      );

      // 5. Severe negative damage penalty (-17% direct damage) vs mild hostility calm relic
      expect(chooseBestShrineOptionIndex(['relic_vermilion_cord', 'relic_blunt_chisel'], party)).toBe(
        1,
      );

      // 6. Severe positive hostility (+18 hostility) vs mild start-charge dungeon relic
      expect(chooseBestShrineOptionIndex(['relic_cold_iron_awl', 'relic_night_oil_lamp'], party)).toBe(
        1,
      );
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

  describe('[P1] #5 Shrine upside ops & shrine_skip (Digit0)', () => {
    it('prefers relic_hush_talisman (universal +2 weakness) over relic_dew_cup', () => {
      const party = createShadowRun(42, 5).party.members;
      expect(chooseBestShrineOptionIndex(['relic_hush_talisman', 'relic_dew_cup'], party)).toBe(0);
    });

    it('returns -1 and emits Digit0 (shrine_skip) when all 3 relics are zero-synergy net-harmful (< 45)', () => {
      const base = createShadowRun(42, 5);
      const harmfulOffer = [
        'relic_bronze_clepsydra',
        'relic_abyss_inkstone',
        'relic_ruin_pestle',
      ] as const;

      expect(chooseBestShrineOptionIndex(harmfulOffer, base.party.members)).toBe(-1);

      const shrineState: RunState = {
        ...base,
        phase: 'explore',
        pendingShrineOffer: {
          shrineId: 'shrine_harmful_test',
          relicIds: [...harmfulOffer],
        },
      };
      const plan = decideExploreAction(shrineState, {
        stepsOnFloor: 5,
        battlesOnFloor: 0,
      });
      expect(plan.keys).toEqual(['Digit0']);
      expect(plan.simInput).toEqual({ type: 'choose_reward', optionIndex: -1 });
      expect(plan.reason).toBe('shrine_skip');
    });

    it('[P2-7] does not skip universal pact relic_vermilion_cord and penalizes negative visionRadiusDelta', () => {
      const party = createShadowRun(42, 5).party.members;

      // Universal +18% bond rate / -17% direct damage must score >= 45 (not skipped as net-harmful!).
      expect(chooseBestShrineOptionIndex(['relic_vermilion_cord'], party)).toBe(0);
      expect(
        chooseBestShrineOptionIndex(
          ['relic_vermilion_cord', 'relic_bronze_clepsydra', 'relic_abyss_inkstone'],
          party,
        ),
      ).toBe(0);

      // relic_oath_snare has visionRadiusDelta=-1 (-12 penalty), lowering its score below relic_well_chime!
      expect(chooseBestShrineOptionIndex(['relic_oath_snare', 'relic_well_chime'], party)).toBe(1);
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
                maxFrameMs: 46,
                framesOver50ms: 0,
              }),
              makeBattleEntry({
                battleIndex: 2,
                expectedTotalMs: 1020,
                entranceDurationMs: 1080,
                medianMs: 42.3,
                maxFrameMs: 43,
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
                maxFrameMs: 62,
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
      expect(gpu24HzViolations.some((e) => e.includes('battle #2') && e.includes('> 50ms'))).toBe(true);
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

      // Pause perf recording (screenshot), emit a 120ms LongTask + 185ms paused rAF + 85ms post-pause rAF
      h.setNow(255);
      h.probe.pausePerfRecording!();
      h.emitLongTask(260, 120);
      h.tickRaf(435.01); // dt = 185ms during pause -> MUST be excluded from battleEntry!
      h.setNow(440);
      h.probe.resumePerfRecording!();
      h.tickRaf(520.01); // dt = 85ms skipped post-pause rAF -> MUST be excluded from battleEntry!
      h.tickRaf(536.68); // clean 16.67ms frame (4)

      // Trigger binding bar becoming visible at exact threshold (210 + 764 = 974ms) via MutationObserver
      h.showBindingBarFull(974);

      const disconnectsBeforeEnd = h.observerHooks.mutationDisconnectCount;
      const entry = h.probe.endBattleEntry!() as BattleEntryMetric;
      expect(entry.frameCount).toBe(4);
      expect(entry.framesOver50ms).toBe(0);
      expect(entry.maxFrameMs).toBeLessThan(25);
      expect(entry.longTasksCount).toBe(0);
      expect(entry.hudVisibleMs).toBeCloseTo(764, 1);
      expect(h.observerHooks.mutationDisconnectCount).toBe(disconnectsBeforeEnd + 1);

      // [P1] #3 + [P2-8]: resetPerfBuffers clears perf buffers, PRESERVES probeErrors, and drops async LongTasks with startTime < perfResetTs
      expect(typeof h.probe.resetPerfBuffers).toBe('function');
      h.setNow(1000);
      h.probe.resetPerfBuffers!();
      // Async LongTask from BEFORE reset (startTime 950 < 1000) must be ignored!
      h.emitLongTask(950, 90);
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

      // Async LongTask from AT/AFTER reset (startTime 1020 >= 1000) IS recorded!
      h.emitLongTask(1020, 75);
      const afterPostResetLt = h.probe.getTelemetry!() as {
        readonly longTasks: { readonly totalCount: number };
      };
      expect(afterPostResetLt.longTasks.totalCount).toBe(1);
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
      h.tickRaf(326.67); // skipped post-pause frame
      h.tickRaf(343.34);

      // Unpaused LongTask inside battle entry window -> counted!
      h.emitLongTask(350, 68);
      h.tickRaf(360.01);

      const entry = h.probe.endBattleEntry!() as BattleEntryMetric;
      expect(entry.frameCount).toBe(3);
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

      vi.stubGlobal('WebSocket', FakeWebSocket);
      try {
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
        setTimeout(() => ws1.close(), 15);
        await expect(navPromise).rejects.toThrow(/closed/i);
        expect(Date.now() - navStart).toBeLessThan(1500);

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
        setTimeout(() => ws2.close(), 15);
        await expect(reloadPromise).rejects.toThrow(/closed/i);
        expect(Date.now() - reloadStart).toBeLessThan(1500);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});
