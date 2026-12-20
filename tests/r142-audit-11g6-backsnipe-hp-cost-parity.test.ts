import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

function findFirstBattle(seed = 20260711): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error(`No unresolved encounter for seed ${seed}`);
  }
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      for (const dir of cur.path) {
        state = step(state, { type: 'move', dir }, CONTENT_PACK);
        if (state.phase === 'battle' && state.battle !== null) {
          return state;
        }
      }
      break;
    }
    for (const e of dirs) {
      const nx = cur.x + e.dx;
      const ny = cur.y + e.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        q.push({ x: nx, y: ny, path: [...cur.path, e.dir] });
      }
    }
  }
  throw new Error(`Could not enter battle for seed ${seed}`);
}

function makeUnit(
  base: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return {
    ...base,
    statuses: base.statuses ? [...base.statuses] : [],
    skillIds: base.skillIds ? [...base.skillIds] : [],
    affixes: base.affixes ? [...base.affixes] : [],
    ...overrides,
  };
}

function makeRelicInstance(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makeHpCostRelicDef(
  id: string,
  deltaBp: number,
  options?: {
    readonly oncePerBattle?: boolean;
    readonly elementFilter?: SkillDef['element'];
    readonly clanFilter?: CreatureInstance['clan'];
    readonly synergyTags?: readonly string[];
  },
): RelicDef {
  return {
    id,
    name: deltaBp < 0 ? '减耗火印' : '增耗火印',
    description: '测试自损气血费用倍率修正',
    category: 'combat',
    rarity: 'common',
    synergyTags: options?.synergyTags ?? [],
    upsideSummary: '调整自损费用',
    downsideSummary: '无',
    effects: [
      {
        hook: 'on_hit',
        ...(options?.oncePerBattle ? { oncePerBattle: true } : {}),
        ...(options?.elementFilter !== undefined ? { elementFilter: options.elementFilter } : {}),
        ...(options?.clanFilter !== undefined ? { clanFilter: options.clanFilter } : {}),
        op: { op: 'modify_self_hp_cost_bp', value: deltaBp },
      },
    ],
  };
}

const BACK_SNIPE_HP_PCT_SKILL: SkillDef = {
  id: 'r142_hp_pct_back_snipe',
  name: '烬矢越袭',
  description: '消耗气血越排狙击后排敌兽',
  element: 'fire',
  clan: 'ember',
  trigger: 'active',
  target: 'enemy_active',
  rowTarget: 'back',
  effect: 'damage',
  power: 22,
  cost: { type: 'hp_pct', amount: 2000 },
  effects: [{ kind: 'damage', power: 22 }],
};

const BACK_SNIPE_CHARGE_SKILL: SkillDef = {
  id: 'r142_charge_back_snipe',
  name: '蓄鸣越袭',
  description: '耗充能越排狙击后排敌兽',
  element: 'metal',
  clan: 'echo',
  trigger: 'active',
  target: 'enemy_active',
  rowTarget: 'back',
  effect: 'damage',
  power: 20,
  cost: { type: 'charge', amount: 1 },
  effects: [{ kind: 'damage', power: 20 }],
};

const NEUTRAL_FRONT_STRIKE: SkillDef = {
  id: 'r142_neutral_front_strike',
  name: '平击试招',
  description: '无额外消耗的基础前排攻击',
  element: 'earth',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 10,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 10 }],
};

const DISCOUNT_RELIC_50 = makeHpCostRelicDef('r142_discount_50', -5000, {
  elementFilter: 'fire',
});
const DISCOUNT_ONCE_RELIC_50 = makeHpCostRelicDef('r142_discount_once_50', -5000, {
  oncePerBattle: true,
  elementFilter: 'fire',
});
const PENALTY_RELIC_50 = makeHpCostRelicDef('r142_penalty_50', 5000, {
  elementFilter: 'fire',
});
const PENALTY_ONCE_RELIC_50 = makeHpCostRelicDef('r142_penalty_once_50', 5000, {
  oncePerBattle: true,
  elementFilter: 'fire',
});
const EMBER_SYN_A: RelicDef = {
  id: 'r142_ember_syn_a',
  name: '余烬纹印甲',
  description: '凑齐2件余烬共鸣',
  category: 'combat',
  rarity: 'common',
  synergyTags: ['ember'],
  upsideSummary: '余烬共鸣计数',
  downsideSummary: '无',
  effects: [],
};
const EMBER_SYN_B: RelicDef = {
  id: 'r142_ember_syn_b',
  name: '余烬纹印乙',
  description: '凑齐2件余烬共鸣',
  category: 'combat',
  rarity: 'common',
  synergyTags: ['ember'],
  upsideSummary: '余烬共鸣计数',
  downsideSummary: '无',
  effects: [],
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [
    ...CONTENT_PACK.skills,
    BACK_SNIPE_HP_PCT_SKILL,
    BACK_SNIPE_CHARGE_SKILL,
    NEUTRAL_FRONT_STRIKE,
  ],
  relics: [
    ...CONTENT_PACK.relics,
    DISCOUNT_RELIC_50,
    DISCOUNT_ONCE_RELIC_50,
    PENALTY_RELIC_50,
    PENALTY_ONCE_RELIC_50,
    EMBER_SYN_A,
    EMBER_SYN_B,
  ],
};

describe('R142 [AUD-11G-6] Back-snipe hp_pct relic cost parity, whitespace skillId trim & single-read TOCTOU hardening', () => {
  const baseBattle = findFirstBattle();
  const cleanCodex = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: TEST_PACK.species.length,
    globalBonusBp: 0,
  };

  function buildNonBossTurn1State(opts: {
    readonly lead: CreatureInstance;
    readonly relics?: readonly RelicInstance[];
    readonly relicSynergyMode?: boolean;
    readonly triggeredOnceKeys?: readonly string[];
    readonly skillCooldowns?: Readonly<Record<string, number>>;
  }): RunState {
    const frontFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r142_front_foe',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 140,
      maxHp: 140,
      weakness: 0,
      statuses: [],
    });
    const backFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r142_back_foe',
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'back',
      hp: 120,
      maxHp: 120,
      weakness: 0,
      statuses: [],
    });
    return {
      ...baseBattle,
      floor: 1,
      codex: cleanCodex,
      relics: [...(opts.relics ?? [])],
      ...(opts.relicSynergyMode !== undefined ? { relicSynergyMode: opts.relicSynergyMode } : {}),
      stats: { ...baseBattle.stats, battlesWon: 0, pactsAttempted: 0, pactsSucceeded: 0 },
      party: { ...baseBattle.party, activeIndex: 0, members: [opts.lead] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [frontFoe, backFoe],
        pactTargetUid: frontFoe.uid,
        skillCooldowns: { ...(opts.skillCooldowns ?? {}) },
        ...(opts.triggeredOnceKeys !== undefined
          ? { triggeredOnceKeys: [...opts.triggeredOnceKeys] }
          : {}),
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2800,
          weakness: 0,
          conditionMet: true,
        },
      },
    };
  }

  function buildBossOffTargetState(opts: {
    readonly lead: CreatureInstance;
    readonly relics?: readonly RelicInstance[];
    readonly relicSynergyMode?: boolean;
    readonly triggeredOnceKeys?: readonly string[];
    readonly skillCooldowns?: Readonly<Record<string, number>>;
  }): { readonly state: RunState; readonly vm: UiViewModel } {
    const bossUid = 'r142_boss_back';
    const frontAddUid = 'r142_front_add';
    const frontAdd = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: frontAddUid,
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      shield: 0,
      weakness: 0,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const backBoss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: bossUid,
      speciesId: 'ember_kiln',
      element: 'fire',
      row: 'back',
      hp: 100,
      maxHp: 200,
      shield: 0,
      weakness: 0,
      statuses: [],
      skillIds: ['ember_kindle'],
    });
    const battle: BattleState = {
      ...baseBattle.battle!,
      encounterId: 'enc_r142_boss',
      isBoss: true,
      turn: 3,
      awaitingAction: 'player',
      enemies: [frontAdd, backBoss],
      enemyIntents: [
        {
          actorUid: frontAddUid,
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 12,
        },
        {
          actorUid: bossUid,
          skillId: 'ember_kindle',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 18,
        },
      ],
      enemyShieldBroken: true,
      brokenEnemyUids: [bossUid],
      skillCooldowns: { ...(opts.skillCooldowns ?? {}) },
      ...(opts.triggeredOnceKeys !== undefined
        ? { triggeredOnceKeys: [...opts.triggeredOnceKeys] }
        : {}),
      pactAttempts: 0,
      maxPactAttempts: 2,
      pactTargetUid: frontAddUid,
      pactFactors: {
        ...baseBattle.battle!.pactFactors!,
        chanceBp: 2800,
        weakness: 0,
        bondCondition: { kind: 'shield_broken' },
        conditionMet: true,
      },
      bossState: {
        archetypeId: 'f3_kiln',
        bossUid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: null,
      },
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      maxFloors: 5,
      relics: [...(opts.relics ?? [])],
      ...(opts.relicSynergyMode !== undefined ? { relicSynergyMode: opts.relicSynergyMode } : {}),
      party: { ...baseBattle.party, activeIndex: 0, members: [opts.lead] },
      battle,
    };
    // Highlight frontAdd (index 0) with hasExplicitTarget: false -> targetingOtherFoeGlobal === true,
    // cyclicDelta to backBoss (index 1) === 1. When active unit has a castable back-snipe skill,
    // firstTabLocksCurrent === true -> tabsToBoss === 2 -> `先点击镇守或连按 [Tab] 切回镇守`.
    // When NOT castable -> firstTabLocksCurrent === false -> tabsToBoss === 1 -> `先按 [Tab] 切回镇守`.
    const vm = projectRunStateToViewModel(state, {
      content: TEST_PACK,
      selectedTargetIndex: 0,
    });
    return { state, vm };
  }

  it('1. Non-boss Turn-1 onboarding: discount relic (-5000bp) & Ember 2pc synergy enable borderline-HP hp_pct back-snipe matching real step(), including slot-1 firstTabLocksFront and oncePerBattle consumption', () => {
    // maxHp=100, cost=2000bp -> rawCost=20. With hp=15:
    // - Without discount: hp(15) <= 20 -> UNCASTABLE
    // - With -5000bp discount: hpCost = floor((20*5000+5000)/10000) = 10 -> hp(15) > 10 -> CASTABLE!
    const leadSlot0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r142_lead_disc_s0',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 15,
      maxHp: 100,
      charge: 0,
      skillIds: [BACK_SNIPE_HP_PCT_SKILL.id],
    });

    // Baseline without discount: real step() rejects with insufficient_hp & coach suppresses back-snipe
    const noDiscState = buildNonBossTurn1State({ lead: leadSlot0, relics: [] });
    const stepNoDisc = step(
      noDiscState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      TEST_PACK,
    );
    expect(
      stepNoDisc.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'insufficient_hp',
      ),
    ).toBe(true);
    const vmNoDisc = projectRunStateToViewModel(noDiscState, { content: TEST_PACK });
    const hintNoDisc = resolveExploreOnboardingHint(noDiscState, vmNoDisc, 0, false, TEST_PACK);
    expect(hintNoDisc?.text).not.toContain('越排直击后排');
    expect(hintNoDisc?.text).not.toContain('锁前排');

    // With -5000bp discount relic: real step() executes cleanly & Turn-1 onboarding emits 越排直击后排
    const discState = buildNonBossTurn1State({
      lead: leadSlot0,
      relics: [makeRelicInstance(DISCOUNT_RELIC_50.id)],
    });
    const stepDisc = step(
      discState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      TEST_PACK,
    );
    expect(stepDisc.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(vmNoDisc.battle?.activeSkills?.[0]?.castable).toBe(false);
    const vmDisc = projectRunStateToViewModel(discState, { content: TEST_PACK });
    expect(vmDisc.battle?.activeSkills?.[0]?.castable).toBe(true);
    const hintDisc = resolveExploreOnboardingHint(discState, vmDisc, 0, false, TEST_PACK);
    expect(hintDisc).not.toBeNull();
    expect(hintDisc!.text).toContain('越排直击后排');
    expect(hintDisc!.text).toContain('锁前排');
    expect(findForbiddenTerm(hintDisc!.text)).toBeNull();

    // Slot-1 ([K]) borderline-HP back-snipe with -5000bp discount -> triggers firstTabLocksFront copy!
    const leadSlot1 = makeUnit(leadSlot0, {
      uid: 'r142_lead_disc_s1',
      skillIds: [NEUTRAL_FRONT_STRIKE.id, BACK_SNIPE_HP_PCT_SKILL.id],
    });
    const discSlot1State = buildNonBossTurn1State({
      lead: leadSlot1,
      relics: [makeRelicInstance(DISCOUNT_RELIC_50.id)],
    });
    const vmDiscSlot1 = projectRunStateToViewModel(discSlot1State, { content: TEST_PACK });
    const hintDiscSlot1 = resolveExploreOnboardingHint(
      discSlot1State,
      vmDiscSlot1,
      0,
      false,
      TEST_PACK,
    );
    expect(hintDiscSlot1).not.toBeNull();
    expect(hintDiscSlot1!.text).toContain('首按 [Tab] 锁前排，再按切后排');
    expect(hintDiscSlot1!.text).not.toContain('双敌按 [Tab] 切目标');

    // oncePerBattle discount: active before triggeredOnceKeys, suppressed after triggeredOnceKeys
    const onceReadyState = buildNonBossTurn1State({
      lead: leadSlot0,
      relics: [makeRelicInstance(DISCOUNT_ONCE_RELIC_50.id)],
      triggeredOnceKeys: [],
    });
    const vmOnceReady = projectRunStateToViewModel(onceReadyState, { content: TEST_PACK });
    const hintOnceReady = resolveExploreOnboardingHint(
      onceReadyState,
      vmOnceReady,
      0,
      false,
      TEST_PACK,
    );
    expect(hintOnceReady?.text).toContain('越排直击后排');

    const onceSpentState = buildNonBossTurn1State({
      lead: leadSlot0,
      relics: [makeRelicInstance(DISCOUNT_ONCE_RELIC_50.id)],
      triggeredOnceKeys: [`relic:${DISCOUNT_ONCE_RELIC_50.id}:0`],
    });
    const stepOnceSpent = step(
      onceSpentState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      TEST_PACK,
    );
    expect(
      stepOnceSpent.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'insufficient_hp',
      ),
    ).toBe(true);
    const vmOnceSpent = projectRunStateToViewModel(onceSpentState, { content: TEST_PACK });
    const hintOnceSpent = resolveExploreOnboardingHint(
      onceSpentState,
      vmOnceSpent,
      0,
      false,
      TEST_PACK,
    );
    expect(hintOnceSpent?.text).not.toContain('越排直击后排');
    expect(hintOnceSpent?.text).not.toContain('锁前排');

    // Ember 2pc synergy (-1500bp when relicSynergyMode === true): rawCost=20 -> hpCost=17, hp=18 > 17 -> CASTABLE
    const leadSyn = makeUnit(leadSlot0, { uid: 'r142_lead_ember_syn', hp: 18, maxHp: 100 });
    const synState = buildNonBossTurn1State({
      lead: leadSyn,
      relics: [makeRelicInstance(EMBER_SYN_A.id), makeRelicInstance(EMBER_SYN_B.id)],
      relicSynergyMode: true,
    });
    const stepSyn = step(synState, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, TEST_PACK);
    expect(stepSyn.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    const vmSyn = projectRunStateToViewModel(synState, { content: TEST_PACK });
    const hintSyn = resolveExploreOnboardingHint(synState, vmSyn, 0, false, TEST_PACK);
    expect(hintSyn?.text).toContain('越排直击后排');
  });

  it('2. Non-boss Turn-1 onboarding: penalty relic (+5000bp) blocks borderline-HP hp_pct back-snipe matching real step() rejection & oncePerBattle consumption', () => {
    // maxHp=100, cost=2000bp -> rawCost=20. With hp=25:
    // - Without penalty: hp(25) > 20 -> CASTABLE
    // - With +5000bp penalty: hpCost = floor((20*15000+5000)/10000) = 30 -> hp(25) <= 30 -> UNCASTABLE!
    const leadBorderline = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r142_lead_pen_s0',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 25,
      maxHp: 100,
      charge: 0,
      skillIds: [BACK_SNIPE_HP_PCT_SKILL.id],
    });

    const penState = buildNonBossTurn1State({
      lead: leadBorderline,
      relics: [makeRelicInstance(PENALTY_RELIC_50.id)],
    });
    const stepPen = step(penState, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, TEST_PACK);
    expect(
      stepPen.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'insufficient_hp',
      ),
    ).toBe(true);
    const vmPen = projectRunStateToViewModel(penState, { content: TEST_PACK });
    expect(vmPen.battle?.activeSkills?.[0]?.castable).toBe(false);
    const hintPen = resolveExploreOnboardingHint(penState, vmPen, 0, false, TEST_PACK);
    expect(hintPen).not.toBeNull();
    expect(hintPen!.text).not.toContain('越排直击后排');
    expect(hintPen!.text).not.toContain('锁前排');
    expect(hintPen!.text).toContain('双敌按 [Tab] 切目标');
    expect(findForbiddenTerm(hintPen!.text)).toBeNull();

    // Slot-1 ([K]) blocked by penalty -> must NOT claim 首按 [Tab] 锁前排
    const leadPenSlot1 = makeUnit(leadBorderline, {
      uid: 'r142_lead_pen_s1',
      skillIds: [NEUTRAL_FRONT_STRIKE.id, BACK_SNIPE_HP_PCT_SKILL.id],
    });
    const penSlot1State = buildNonBossTurn1State({
      lead: leadPenSlot1,
      relics: [makeRelicInstance(PENALTY_RELIC_50.id)],
    });
    const vmPenSlot1 = projectRunStateToViewModel(penSlot1State, { content: TEST_PACK });
    const hintPenSlot1 = resolveExploreOnboardingHint(
      penSlot1State,
      vmPenSlot1,
      0,
      false,
      TEST_PACK,
    );
    expect(hintPenSlot1?.text).not.toContain('锁前排');
    expect(hintPenSlot1?.text).toContain('双敌按 [Tab] 切目标');

    // oncePerBattle penalty: blocks before triggeredOnceKeys, re-enables after triggeredOnceKeys
    const penOnceActive = buildNonBossTurn1State({
      lead: leadBorderline,
      relics: [makeRelicInstance(PENALTY_ONCE_RELIC_50.id)],
      triggeredOnceKeys: [],
    });
    const vmPenOnceActive = projectRunStateToViewModel(penOnceActive, { content: TEST_PACK });
    const hintPenOnceActive = resolveExploreOnboardingHint(
      penOnceActive,
      vmPenOnceActive,
      0,
      false,
      TEST_PACK,
    );
    expect(hintPenOnceActive?.text).not.toContain('越排直击后排');
    expect(hintPenOnceActive?.text).not.toContain('锁前排');

    const penOnceSpent = buildNonBossTurn1State({
      lead: leadBorderline,
      relics: [makeRelicInstance(PENALTY_ONCE_RELIC_50.id)],
      triggeredOnceKeys: [`relic:${PENALTY_ONCE_RELIC_50.id}:0`],
    });
    const stepPenOnceSpent = step(
      penOnceSpent,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      TEST_PACK,
    );
    expect(stepPenOnceSpent.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    const vmPenOnceSpent = projectRunStateToViewModel(penOnceSpent, { content: TEST_PACK });
    const hintPenOnceSpent = resolveExploreOnboardingHint(
      penOnceSpent,
      vmPenOnceSpent,
      0,
      false,
      TEST_PACK,
    );
    expect(hintPenOnceSpent?.text).toContain('越排直击后排');
  });

  it('3. Non-boss Turn-1 onboarding: whitespace-only skillIds are skipped without consuming activeSlotIdx (matching ExploreScene.hasAutoBackRowSnipeDivergence)', () => {
    // Leading single whitespace entry ['   ', 'echo_bell'] -> echo_bell MUST be slot 0 ([J])!
    const leadWs1 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r142_lead_ws1',
      element: 'metal',
      row: 'front',
      hp: 120,
      maxHp: 120,
      skillIds: ['   ', 'echo_bell'],
    });
    const ws1State = buildNonBossTurn1State({ lead: leadWs1 });
    const vmWs1 = projectRunStateToViewModel(ws1State, { content: TEST_PACK });
    const hintWs1 = resolveExploreOnboardingHint(ws1State, vmWs1, 0, false, TEST_PACK);
    expect(hintWs1).not.toBeNull();
    expect(hintWs1!.text).toContain('越排直击后排');
    expect(hintWs1!.text).toContain('锁前排');

    // Three whitespace-only entries before echo_bell must NOT exhaust the 3-slot cap!
    const leadWs3 = makeUnit(leadWs1, {
      uid: 'r142_lead_ws3',
      skillIds: ['   ', '\t ', ' \n ', 'echo_bell'],
    });
    const ws3State = buildNonBossTurn1State({ lead: leadWs3 });
    const vmWs3 = projectRunStateToViewModel(ws3State, { content: TEST_PACK });
    const hintWs3 = resolveExploreOnboardingHint(ws3State, vmWs3, 0, false, TEST_PACK);
    expect(hintWs3).not.toBeNull();
    expect(hintWs3!.text).toContain('越排直击后排');
    expect(hintWs3!.text).toContain('锁前排');
  });

  it('4. Boss resolveBossBattleTacticalHint (isBackSnipeSkillCastableNowForUnit): discount & penalty modify_self_hp_cost_bp parity on firstTabLocksCurrent (连按 [Tab] vs single [Tab])', () => {
    // 4a. Discount (-5000bp) enables borderline hp=15/100 back-snipe -> firstTabLocksCurrent=true -> 连按 [Tab]
    const lowHpLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r142_boss_disc_lead',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 15,
      maxHp: 100,
      charge: 0,
      skillIds: [BACK_SNIPE_HP_PCT_SKILL.id],
    });
    const bossDiscFix = buildBossOffTargetState({
      lead: lowHpLead,
      relics: [makeRelicInstance(DISCOUNT_RELIC_50.id)],
    });
    const bossStepDisc = step(
      bossDiscFix.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      TEST_PACK,
    );
    expect(bossStepDisc.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    const bossDiscHint = resolveBossBattleTacticalHint(
      bossDiscFix.state,
      bossDiscFix.vm,
      TEST_PACK,
      false,
    );
    expect(bossDiscHint).not.toBeNull();
    expect(bossDiscHint!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
    expect(findForbiddenTerm(bossDiscHint!.text)).toBeNull();

    // After oncePerBattle discount is consumed -> reverts to single 先按 [Tab] 切回镇守
    const bossOnceSpentFix = buildBossOffTargetState({
      lead: lowHpLead,
      relics: [makeRelicInstance(DISCOUNT_ONCE_RELIC_50.id)],
      triggeredOnceKeys: [`relic:${DISCOUNT_ONCE_RELIC_50.id}:0`],
    });
    const bossOnceSpentHint = resolveBossBattleTacticalHint(
      bossOnceSpentFix.state,
      bossOnceSpentFix.vm,
      TEST_PACK,
      false,
    );
    expect(bossOnceSpentHint).not.toBeNull();
    expect(bossOnceSpentHint!.text).toContain('先按 [Tab] 切回镇守');
    expect(bossOnceSpentHint!.text).not.toContain('连按 [Tab]');

    // 4b. Penalty (+5000bp) blocks borderline hp=25/100 back-snipe -> firstTabLocksCurrent=false -> single 先按 [Tab] 切回镇守
    const midHpLead = makeUnit(lowHpLead, {
      uid: 'r142_boss_pen_lead',
      hp: 25,
      maxHp: 100,
    });
    const bossPenFix = buildBossOffTargetState({
      lead: midHpLead,
      relics: [makeRelicInstance(PENALTY_RELIC_50.id)],
    });
    const bossStepPen = step(
      bossPenFix.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      TEST_PACK,
    );
    expect(
      bossStepPen.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'insufficient_hp',
      ),
    ).toBe(true);
    const bossPenHint = resolveBossBattleTacticalHint(
      bossPenFix.state,
      bossPenFix.vm,
      TEST_PACK,
      false,
    );
    expect(bossPenHint).not.toBeNull();
    expect(bossPenHint!.text).toContain('先按 [Tab] 切回镇守');
    expect(bossPenHint!.text).not.toContain('连按 [Tab]');

    // oncePerBattle penalty consumed in Boss -> reverts to 连按 [Tab]
    const bossPenOnceSpentFix = buildBossOffTargetState({
      lead: midHpLead,
      relics: [makeRelicInstance(PENALTY_ONCE_RELIC_50.id)],
      triggeredOnceKeys: [`relic:${PENALTY_ONCE_RELIC_50.id}:0`],
    });
    const bossPenOnceSpentHint = resolveBossBattleTacticalHint(
      bossPenOnceSpentFix.state,
      bossPenOnceSpentFix.vm,
      TEST_PACK,
      false,
    );
    expect(bossPenOnceSpentHint).not.toBeNull();
    expect(bossPenOnceSpentHint!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');

    // Ember 2pc synergy (-1500bp when relicSynergyMode === true) in Boss: hp=18/100 > hpCost(17) -> 连按 [Tab]
    const bossSynLead = makeUnit(lowHpLead, { uid: 'r142_boss_syn_lead', hp: 18, maxHp: 100 });
    const bossSynFix = buildBossOffTargetState({
      lead: bossSynLead,
      relics: [makeRelicInstance(EMBER_SYN_A.id), makeRelicInstance(EMBER_SYN_B.id)],
      relicSynergyMode: true,
    });
    const bossSynHint = resolveBossBattleTacticalHint(
      bossSynFix.state,
      bossSynFix.vm,
      TEST_PACK,
      false,
    );
    expect(bossSynHint).not.toBeNull();
    expect(bossSynHint!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
  });

  it('5. Single-read TOCTOU flipping getters on activeMember.uid, activeMember.charge, activeMember.hp, activeMember.maxHp, def.id, def.element -> 0 throws & reads === 1 in BOTH non-boss and Boss coaches', () => {
    const nullProto = Object.create(null) as unknown;

    // --- 5A. Non-boss resolveExploreOnboardingHint (hp_pct path: uid, hp, maxHp, def.id, def.element) ---
    let nbDefIdReads = 0;
    let nbDefElReads = 0;
    const nbHpPctDef: SkillDef = {
      ...BACK_SNIPE_HP_PCT_SKILL,
      id: 'r142_toctou_nb_hppct',
    };
    const nbPack: ContentPack = {
      ...TEST_PACK,
      skills: [...TEST_PACK.skills, nbHpPctDef],
    };
    const nbWarmLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r142_toctou_nb_uid',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 15,
      maxHp: 100,
      charge: 2,
      skillIds: [nbHpPctDef.id],
    });
    const nbWarmState = buildNonBossTurn1State({
      lead: nbWarmLead,
      relics: [makeRelicInstance(DISCOUNT_RELIC_50.id)],
    });
    const nbVm = projectRunStateToViewModel(nbWarmState, { content: nbPack });
    // Warm up SKILL_LOOKUP_CACHE for nbPack before installing flipping getters on def.id / def.element
    resolveExploreOnboardingHint(nbWarmState, nbVm, 0, false, nbPack);

    Object.defineProperty(nbHpPctDef, 'id', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbDefIdReads += 1;
        return nbDefIdReads === 1 ? 'r142_toctou_nb_hppct' : (nullProto as string);
      },
    });
    Object.defineProperty(nbHpPctDef, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbDefElReads += 1;
        return nbDefElReads === 1 ? 'fire' : (nullProto as SkillDef['element']);
      },
    });

    let nbUidReads = 0;
    let nbHpReads = 0;
    let nbMaxHpReads = 0;
    const nbFlipLead: CreatureInstance = { ...nbWarmLead };
    Object.defineProperty(nbFlipLead, 'uid', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbUidReads += 1;
        return nbUidReads === 1 ? 'r142_toctou_nb_uid' : (nullProto as string);
      },
    });
    Object.defineProperty(nbFlipLead, 'hp', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbHpReads += 1;
        return nbHpReads === 1 ? 15 : (nullProto as number);
      },
    });
    Object.defineProperty(nbFlipLead, 'maxHp', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbMaxHpReads += 1;
        return nbMaxHpReads === 1 ? 100 : (nullProto as number);
      },
    });

    const nbFlipState = buildNonBossTurn1State({
      lead: nbFlipLead,
      relics: [makeRelicInstance(DISCOUNT_RELIC_50.id)],
      skillCooldowns: { 'other_uid:other_skill': 1 },
    });
    let nbFlipHint: ReturnType<typeof resolveExploreOnboardingHint> = null;
    expect(() => {
      nbFlipHint = resolveExploreOnboardingHint(nbFlipState, nbVm, 0, false, nbPack);
    }).not.toThrow();
    expect(nbUidReads).toBe(1);
    expect(nbHpReads).toBe(1);
    expect(nbMaxHpReads).toBe(1);
    expect(nbDefIdReads).toBe(1);
    expect(nbDefElReads).toBe(1);
    const resolvedNbFlipHint = nbFlipHint as ReturnType<typeof resolveExploreOnboardingHint>;
    expect(resolvedNbFlipHint?.text).toContain('越排直击后排');

    // --- 5B. Non-boss resolveExploreOnboardingHint (charge path: activeMember.charge) ---
    let nbChargeReads = 0;
    const nbChargeLead: CreatureInstance = {
      ...nbWarmLead,
      uid: 'r142_toctou_nb_chg_uid',
      hp: 100,
      maxHp: 100,
      skillIds: [BACK_SNIPE_CHARGE_SKILL.id],
    };
    const nbChargeVm = projectRunStateToViewModel(
      buildNonBossTurn1State({ lead: { ...nbChargeLead, charge: 1 } }),
      { content: TEST_PACK },
    );
    Object.defineProperty(nbChargeLead, 'charge', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbChargeReads += 1;
        return nbChargeReads === 1 ? 1 : (nullProto as number);
      },
    });
    const nbChargeState = buildNonBossTurn1State({ lead: nbChargeLead });
    let nbChargeHint: ReturnType<typeof resolveExploreOnboardingHint> = null;
    expect(() => {
      nbChargeHint = resolveExploreOnboardingHint(nbChargeState, nbChargeVm, 0, false, TEST_PACK);
    }).not.toThrow();
    expect(nbChargeReads).toBe(1);
    const resolvedNbChargeHint = nbChargeHint as ReturnType<typeof resolveExploreOnboardingHint>;
    expect(resolvedNbChargeHint?.text).toContain('越排直击后排');

    // --- 5C. Boss resolveBossBattleTacticalHint (hp_pct path: uid, hp, maxHp, def.id, def.element) ---
    let bossDefIdReads = 0;
    let bossDefElReads = 0;
    const bossHpPctDef: SkillDef = {
      ...BACK_SNIPE_HP_PCT_SKILL,
      id: 'r142_toctou_boss_hppct',
    };
    const bossPack: ContentPack = {
      ...TEST_PACK,
      skills: [...TEST_PACK.skills, bossHpPctDef],
    };
    const bossWarmLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r142_toctou_boss_uid',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 15,
      maxHp: 100,
      charge: 2,
      skillIds: [bossHpPctDef.id],
    });
    const bossWarmFix = buildBossOffTargetState({
      lead: bossWarmLead,
      relics: [makeRelicInstance(DISCOUNT_RELIC_50.id)],
    });
    const bossVm = projectRunStateToViewModel(bossWarmFix.state, {
      content: bossPack,
      selectedTargetIndex: 0,
    });
    // Warm up SKILL_LOOKUP_CACHE for bossPack
    resolveBossBattleTacticalHint(bossWarmFix.state, bossVm, bossPack, false);

    Object.defineProperty(bossHpPctDef, 'id', {
      enumerable: true,
      configurable: true,
      get: () => {
        bossDefIdReads += 1;
        return bossDefIdReads === 1 ? 'r142_toctou_boss_hppct' : (nullProto as string);
      },
    });
    Object.defineProperty(bossHpPctDef, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        bossDefElReads += 1;
        return bossDefElReads === 1 ? 'fire' : (nullProto as SkillDef['element']);
      },
    });

    let bossUidReads = 0;
    let bossHpReads = 0;
    let bossMaxHpReads = 0;
    const bossFlipLead: CreatureInstance = { ...bossWarmLead };
    Object.defineProperty(bossFlipLead, 'uid', {
      enumerable: true,
      configurable: true,
      get: () => {
        bossUidReads += 1;
        return bossUidReads === 1 ? 'r142_toctou_boss_uid' : (nullProto as string);
      },
    });
    Object.defineProperty(bossFlipLead, 'hp', {
      enumerable: true,
      configurable: true,
      get: () => {
        bossHpReads += 1;
        return bossHpReads === 1 ? 15 : (nullProto as number);
      },
    });
    Object.defineProperty(bossFlipLead, 'maxHp', {
      enumerable: true,
      configurable: true,
      get: () => {
        bossMaxHpReads += 1;
        return bossMaxHpReads === 1 ? 100 : (nullProto as number);
      },
    });
    const bossFlipState: RunState = {
      ...bossWarmFix.state,
      party: { ...bossWarmFix.state.party, activeIndex: 0, members: [bossFlipLead] },
      battle: {
        ...bossWarmFix.state.battle!,
        skillCooldowns: { 'other_uid:other_skill': 1 },
      },
    };
    let bossFlipHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      bossFlipHint = resolveBossBattleTacticalHint(bossFlipState, bossVm, bossPack, false);
    }).not.toThrow();
    expect(bossUidReads).toBe(1);
    expect(bossHpReads).toBe(1);
    expect(bossMaxHpReads).toBe(1);
    expect(bossDefIdReads).toBe(1);
    expect(bossDefElReads).toBe(1);
    const resolvedBossFlipHint = bossFlipHint as ReturnType<typeof resolveBossBattleTacticalHint>;
    expect(resolvedBossFlipHint?.text).toContain('先点击镇守或连按 [Tab] 切回镇守');

    // --- 5D. Boss resolveBossBattleTacticalHint (charge path: activeMember.charge) ---
    let bossChargeReads = 0;
    const bossChargeLead: CreatureInstance = {
      ...bossWarmLead,
      uid: 'r142_toctou_boss_chg_uid',
      hp: 100,
      maxHp: 100,
      skillIds: [BACK_SNIPE_CHARGE_SKILL.id],
    };
    const bossChargeFix = buildBossOffTargetState({
      lead: { ...bossChargeLead, charge: 1 },
    });
    Object.defineProperty(bossChargeLead, 'charge', {
      enumerable: true,
      configurable: true,
      get: () => {
        bossChargeReads += 1;
        return bossChargeReads === 1 ? 1 : (nullProto as number);
      },
    });
    const bossChargeState: RunState = {
      ...bossChargeFix.state,
      party: { ...bossChargeFix.state.party, activeIndex: 0, members: [bossChargeLead] },
    };
    let bossChargeHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      bossChargeHint = resolveBossBattleTacticalHint(
        bossChargeState,
        bossChargeFix.vm,
        TEST_PACK,
        false,
      );
    }).not.toThrow();
    expect(bossChargeReads).toBe(1);
    const resolvedBossChargeHint = bossChargeHint as ReturnType<typeof resolveBossBattleTacticalHint>;
    expect(resolvedBossChargeHint?.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
  });
});
