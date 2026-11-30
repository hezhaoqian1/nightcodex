import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import type {
  BattleState,
  CreatureInstance,
  DungeonFloor,
  PactConditionDef,
  RunState,
  TileKind,
} from '../../src/sim/index';
import { evaluateMotionPresetVerification } from '../../tools/playtest/playthrough';
import type { DomSnapshot } from '../../tools/playtest/probe';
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
});
