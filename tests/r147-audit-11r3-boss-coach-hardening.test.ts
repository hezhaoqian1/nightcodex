import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  findCounteringLivingEnemyElement,
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
  unitHasWeaknessSkill,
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

const EMBER_COAL_RELIC: RelicDef = {
  id: 'ember_coal',
  name: '余炭火印',
  description: '降低火行或余烬自损招式气血消耗',
  category: 'combat',
  rarity: 'common',
  synergyTags: ['ember'],
  upsideSummary: '首次自损费用减半',
  downsideSummary: '无',
  effects: [
    {
      hook: 'on_hit',
      oncePerBattle: true,
      clanFilter: 'ember',
      elementFilter: 'fire',
      op: { op: 'modify_self_hp_cost_bp', value: -5000 },
    },
  ],
};

const EARTH_DISCOUNT_RELIC: RelicDef = {
  id: 'r147_earth_discount_50',
  name: '厚土节息印',
  description: '降低土行自损招式气血消耗',
  category: 'combat',
  rarity: 'common',
  synergyTags: [],
  upsideSummary: '自损费用减半',
  downsideSummary: '无',
  effects: [
    {
      hook: 'on_hit',
      clanFilter: 'seal',
      elementFilter: 'earth',
      op: { op: 'modify_self_hp_cost_bp', value: -5000 },
    },
  ],
};

// High-cost hp_pct back-row snipe (5000bp -> rawCost=50, with -5000bp discount -> hpCost=25; uncastable at hp=15/100)
// Deliberately sets runtime `element` to undefined so coach falls back to `actorUnit.element` on evaluation.
const DUAL_HP_PCT_BACK_SNIPE_HEAVY: SkillDef = {
  id: 'r147_hp_pct_back_snipe_heavy',
  name: '烈烬重矢',
  description: '高自损越排狙击后排敌兽',
  element: undefined as unknown as SkillDef['element'],
  trigger: 'active',
  target: 'enemy_active',
  rowTarget: 'back',
  effect: 'damage',
  power: 28,
  cost: { type: 'hp_pct', amount: 5000 },
  effects: [{ kind: 'damage', power: 28 }],
};

// Moderate-cost hp_pct back-row snipe (2000bp -> rawCost=20, with -5000bp discount -> hpCost=10; castable at hp=15/100)
// Deliberately sets runtime `element` to undefined so coach falls back to `actorUnit.element` on evaluation.
const DUAL_HP_PCT_BACK_SNIPE_LIGHT: SkillDef = {
  id: 'r147_hp_pct_back_snipe_light',
  name: '轻烬越矢',
  description: '中自损越排狙击后排敌兽',
  element: undefined as unknown as SkillDef['element'],
  trigger: 'active',
  target: 'enemy_active',
  rowTarget: 'back',
  effect: 'damage',
  power: 20,
  cost: { type: 'hp_pct', amount: 2000 },
  effects: [{ kind: 'damage', power: 20 }],
};

const BENCH_STRIP_SHIELD_SKILL: SkillDef = {
  id: 'r147_bench_strip_shield',
  name: '裂甲镇击',
  description: '剥离单体敌兽护盾',
  element: 'earth',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 14,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'strip_shield', power: 30 },
    { kind: 'damage', power: 14 },
  ],
};

const NEUTRAL_FRONT_STRIKE: SkillDef = {
  id: 'r147_neutral_front_strike',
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

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [
    ...CONTENT_PACK.skills,
    DUAL_HP_PCT_BACK_SNIPE_HEAVY,
    DUAL_HP_PCT_BACK_SNIPE_LIGHT,
    BENCH_STRIP_SHIELD_SKILL,
    NEUTRAL_FRONT_STRIKE,
  ],
  relics: [...CONTENT_PACK.relics, EMBER_COAL_RELIC, EARTH_DISCOUNT_RELIC],
};

function createTrackedSparseSkillIdsProxy(
  length: number,
  entries: ReadonlyArray<readonly [number, string]>,
): {
  readonly proxy: readonly string[];
  readonly getNumericGetCount: () => number;
  readonly getNumericHasCount: () => number;
  readonly getNumericOwnDescCount: () => number;
  readonly getTotalNumericAccesses: () => number;
  readonly didTouchIndex: (index: number) => boolean;
} {
  const backing: string[] = [];
  backing.length = length;
  for (const [idx, val] of entries) {
    backing[idx] = val;
  }
  let numericGetCount = 0;
  let numericHasCount = 0;
  let numericOwnDescCount = 0;
  const touchedIndices = new Set<number>();
  const recordIndex = (prop: string | symbol): number | null => {
    if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
      const idx = Number(prop);
      touchedIndices.add(idx);
      return idx;
    }
    return null;
  };
  const proxy = new Proxy(backing, {
    get(target, prop, receiver): unknown {
      if (recordIndex(prop) !== null) {
        numericGetCount += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop): boolean {
      if (recordIndex(prop) !== null) {
        numericHasCount += 1;
      }
      return Reflect.has(target, prop);
    },
    getOwnPropertyDescriptor(target, prop): PropertyDescriptor | undefined {
      if (recordIndex(prop) !== null) {
        numericOwnDescCount += 1;
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });
  return {
    proxy,
    getNumericGetCount: () => numericGetCount,
    getNumericHasCount: () => numericHasCount,
    getNumericOwnDescCount: () => numericOwnDescCount,
    getTotalNumericAccesses: () => numericGetCount + numericHasCount + numericOwnDescCount,
    didTouchIndex: (index: number) => touchedIndices.has(index),
  };
}

describe('R147 [AUD-11R-3] Boss & onboarding coach hardening (single-read relic.id/clan/element & 64-cap sparse skillIds)', () => {
  const baseBattle = findFirstBattle();
  const cleanCodex = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: TEST_PACK.species.length,
    globalBonusBp: 0,
  };

  function buildNonBossTurn1State(opts: {
    readonly lead: CreatureInstance;
    readonly bench?: readonly CreatureInstance[];
    readonly relics?: readonly RelicInstance[];
    readonly relicSynergyMode?: boolean;
    readonly triggeredOnceKeys?: readonly string[];
  }): RunState {
    const frontFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r147_front_foe',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 140,
      maxHp: 140,
      weakness: 0,
      statuses: [],
    });
    const backFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r147_back_foe',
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
      party: { ...baseBattle.party, activeIndex: 0, members: [opts.lead, ...(opts.bench ?? [])] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [frontFoe, backFoe],
        pactTargetUid: frontFoe.uid,
        skillCooldowns: {},
        triggeredOnceKeys: [...(opts.triggeredOnceKeys ?? [])],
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
    readonly bench?: readonly CreatureInstance[];
    readonly relics?: readonly RelicInstance[];
    readonly relicSynergyMode?: boolean;
    readonly triggeredOnceKeys?: readonly string[];
    readonly bossShield?: number;
    readonly bossShieldBroken?: boolean;
    readonly bossElement?: CreatureInstance['element'];
    readonly maxPactAttempts?: number;
  }): { readonly state: RunState; readonly vm: UiViewModel } {
    const bossUid = 'r147_boss_back';
    const frontAddUid = 'r147_front_add';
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
      element: opts.bossElement ?? 'fire',
      row: 'back',
      hp: 100,
      maxHp: 200,
      shield: opts.bossShield ?? 0,
      weakness: 0,
      statuses: [],
      skillIds: ['ember_kindle'],
    });
    const shieldBroken = opts.bossShieldBroken ?? true;
    const battle: BattleState = {
      ...baseBattle.battle!,
      encounterId: 'enc_r147_boss',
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
      enemyShieldBroken: shieldBroken,
      brokenEnemyUids: shieldBroken ? [bossUid] : [],
      skillCooldowns: {},
      triggeredOnceKeys: [...(opts.triggeredOnceKeys ?? [])],
      pactAttempts: 0,
      maxPactAttempts: opts.maxPactAttempts ?? 2,
      pactTargetUid: frontAddUid,
      pactFactors: {
        ...baseBattle.battle!.pactFactors!,
        chanceBp: 2800,
        weakness: 0,
        bondCondition: { kind: 'shield_broken' },
        conditionMet: shieldBroken,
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
      party: { ...baseBattle.party, activeIndex: 0, members: [opts.lead, ...(opts.bench ?? [])] },
      battle,
    };
    const vm = projectRunStateToViewModel(state, {
      content: TEST_PACK,
      selectedTargetIndex: 0,
    });
    return { state, vm };
  }

  it('REPRO4B-BOSS: hostile relic.id getter returning ember_coal on reads 1-3 and Object.create(null) on read #4+ does not throw and reads relic.id exactly once', () => {
    const nullProto = Object.create(null) as unknown;
    const warmLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r147_4b_lead',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 15,
      maxHp: 100,
      charge: 0,
      skillIds: [DUAL_HP_PCT_BACK_SNIPE_LIGHT.id],
    });
    const warmFix = buildBossOffTargetState({
      lead: warmLead,
      relics: [makeRelicInstance(EMBER_COAL_RELIC.id)],
      relicSynergyMode: true,
      triggeredOnceKeys: [],
    });

    let relicIdReads = 0;
    const hostileRelic: RelicInstance = {
      id: EMBER_COAL_RELIC.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    Object.defineProperty(hostileRelic, 'id', {
      enumerable: true,
      configurable: true,
      get: () => {
        relicIdReads += 1;
        return relicIdReads <= 3 ? EMBER_COAL_RELIC.id : (nullProto as string);
      },
    });

    const hostileBossState: RunState = {
      ...warmFix.state,
      relics: [hostileRelic],
    };

    let bossHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      bossHint = resolveBossBattleTacticalHint(hostileBossState, warmFix.vm, TEST_PACK, false);
    }).not.toThrow();
    expect(relicIdReads).toBe(1);
    const resolvedBossHint = bossHint as ReturnType<typeof resolveBossBattleTacticalHint>;
    expect(resolvedBossHint).not.toBeNull();
    expect(resolvedBossHint!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
    expect(findForbiddenTerm(resolvedBossHint!.text)).toBeNull();

    // Also verify non-boss resolveExploreOnboardingHint and sparse state.relics DoS guard
    let nbRelicIdReads = 0;
    const nbHostileRelic: RelicInstance = {
      id: EMBER_COAL_RELIC.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    Object.defineProperty(nbHostileRelic, 'id', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbRelicIdReads += 1;
        return nbRelicIdReads <= 3 ? EMBER_COAL_RELIC.id : (nullProto as string);
      },
    });
    const nbWarmState = buildNonBossTurn1State({
      lead: warmLead,
      relics: [makeRelicInstance(EMBER_COAL_RELIC.id)],
      relicSynergyMode: true,
      triggeredOnceKeys: [],
    });
    const nbVm = projectRunStateToViewModel(nbWarmState, { content: TEST_PACK });
    const sparseRelics: RelicInstance[] = [];
    sparseRelics.length = 1000;
    sparseRelics[0] = nbHostileRelic;
    let sparseRelicGetCount = 0;
    const trackedRelics = new Proxy(sparseRelics, {
      get(target, prop, receiver): unknown {
        if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
          sparseRelicGetCount += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const nbHostileState: RunState = {
      ...nbWarmState,
      relics: trackedRelics,
    };
    let nbHint: ReturnType<typeof resolveExploreOnboardingHint> = null;
    expect(() => {
      nbHint = resolveExploreOnboardingHint(nbHostileState, nbVm, 0, false, TEST_PACK);
    }).not.toThrow();
    expect(nbRelicIdReads).toBe(1);
    expect(sparseRelicGetCount).toBe(1);
    const resolvedNbHint = nbHint as ReturnType<typeof resolveExploreOnboardingHint>;
    expect(resolvedNbHint?.text).toContain('越排直击后排');
  });

  it('REPRO4A-BOSS: active and bench units with TWO hp_pct back-row skills read clan <= 1 and element <= 1 across Boss and non-boss coaches', () => {
    const nullProto = Object.create(null) as unknown;

    // --- 1. Boss resolveBossBattleTacticalHint: active unit with TWO hp_pct back-row skills (slot 0 uncastable, slot 1 castable) ---
    const bossActiveBase = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r147_4a_boss_active',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 15,
      maxHp: 100,
      charge: 0,
      skillIds: [DUAL_HP_PCT_BACK_SNIPE_HEAVY.id, DUAL_HP_PCT_BACK_SNIPE_LIGHT.id],
    });
    const bossActiveWarm = buildBossOffTargetState({
      lead: bossActiveBase,
      relics: [makeRelicInstance(EMBER_COAL_RELIC.id)],
      triggeredOnceKeys: [],
    });

    let activeClanReads = 0;
    let activeElementReads = 0;
    const bossActiveSpy: CreatureInstance = { ...bossActiveBase };
    Object.defineProperty(bossActiveSpy, 'clan', {
      enumerable: true,
      configurable: true,
      get: () => {
        activeClanReads += 1;
        return activeClanReads === 1 ? 'ember' : (nullProto as CreatureInstance['clan']);
      },
    });
    Object.defineProperty(bossActiveSpy, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        activeElementReads += 1;
        return activeElementReads === 1 ? 'fire' : (nullProto as CreatureInstance['element']);
      },
    });
    const bossActiveState: RunState = {
      ...bossActiveWarm.state,
      party: { ...bossActiveWarm.state.party, activeIndex: 0, members: [bossActiveSpy] },
    };

    let bossActiveHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      bossActiveHint = resolveBossBattleTacticalHint(
        bossActiveState,
        bossActiveWarm.vm,
        TEST_PACK,
        false,
      );
    }).not.toThrow();
    expect(activeClanReads).toBe(1);
    expect(activeElementReads).toBe(1);
    const resolvedBossActiveHint = bossActiveHint as ReturnType<
      typeof resolveBossBattleTacticalHint
    >;
    expect(resolvedBossActiveHint?.text).toContain('先点击镇守或连按 [Tab] 切回镇守');

    // --- 2. Boss resolveBossBattleTacticalHint: bench unit with TWO hp_pct back-row skills (via formatBenchStripRetargetClause) ---
    const bossLeadNoStrip = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r147_4a_boss_lead_nostrip',
      clan: 'echo',
      element: 'metal',
      row: 'front',
      hp: 100,
      maxHp: 100,
      skillIds: [NEUTRAL_FRONT_STRIKE.id],
    });
    const bossBenchDualBase = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r147_4a_boss_bench_dual',
      clan: 'seal',
      element: 'earth',
      row: 'back',
      hp: 60,
      maxHp: 400,
      charge: 0,
      skillIds: [
        DUAL_HP_PCT_BACK_SNIPE_HEAVY.id,
        DUAL_HP_PCT_BACK_SNIPE_LIGHT.id,
        BENCH_STRIP_SHIELD_SKILL.id,
      ],
    });
    const bossBenchWarm = buildBossOffTargetState({
      lead: bossLeadNoStrip,
      bench: [bossBenchDualBase],
      relics: [makeRelicInstance(EARTH_DISCOUNT_RELIC.id)],
      bossShield: 40,
      bossShieldBroken: false,
    });

    let benchClanReads = 0;
    let benchElementReads = 0;
    const bossBenchSpy: CreatureInstance = { ...bossBenchDualBase };
    Object.defineProperty(bossBenchSpy, 'clan', {
      enumerable: true,
      configurable: true,
      get: () => {
        benchClanReads += 1;
        return benchClanReads === 1 ? 'seal' : (nullProto as CreatureInstance['clan']);
      },
    });
    Object.defineProperty(bossBenchSpy, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        benchElementReads += 1;
        return benchElementReads === 1 ? 'earth' : (nullProto as CreatureInstance['element']);
      },
    });
    const bossBenchState: RunState = {
      ...bossBenchWarm.state,
      party: {
        ...bossBenchWarm.state.party,
        activeIndex: 0,
        members: [bossLeadNoStrip, bossBenchSpy],
      },
    };
    let bossBenchHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      bossBenchHint = resolveBossBattleTacticalHint(
        bossBenchState,
        bossBenchWarm.vm,
        TEST_PACK,
        false,
      );
    }).not.toThrow();
    expect(benchClanReads).toBe(1);
    expect(benchElementReads).toBe(1);
    const resolvedBossBenchHint = bossBenchHint as ReturnType<
      typeof resolveBossBattleTacticalHint
    >;
    expect(resolvedBossBenchHint?.text).toContain('后点击镇守或连按 [Tab] 切回镇守');

    // --- 3. Boss Priority 5 (Phase 2 shifted element): BOTH active (back-snipe x2 + Priority 5 element check) AND bench (Priority 5 + isBenchSkillReadyNextTurn x2) ---
    const p5LeadBase = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r147_4a_p5_lead',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 60,
      maxHp: 400,
      skillIds: [DUAL_HP_PCT_BACK_SNIPE_HEAVY.id, DUAL_HP_PCT_BACK_SNIPE_LIGHT.id],
    });
    const p5BenchDualBase = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r147_4a_p5_bench',
      clan: 'seal',
      element: 'earth',
      row: 'back',
      hp: 60,
      maxHp: 400,
      charge: 0,
      skillIds: [DUAL_HP_PCT_BACK_SNIPE_HEAVY.id, DUAL_HP_PCT_BACK_SNIPE_LIGHT.id],
    });
    const p5Warm = buildBossOffTargetState({
      lead: p5LeadBase,
      bench: [p5BenchDualBase],
      relics: [makeRelicInstance(EMBER_COAL_RELIC.id), makeRelicInstance(EARTH_DISCOUNT_RELIC.id)],
      bossElement: 'water',
      bossShield: 0,
      bossShieldBroken: true,
      maxPactAttempts: 0,
    });
    let p5ActiveClanReads = 0;
    let p5ActiveElementReads = 0;
    const p5LeadSpy: CreatureInstance = { ...p5LeadBase };
    Object.defineProperty(p5LeadSpy, 'clan', {
      enumerable: true,
      configurable: true,
      get: () => {
        p5ActiveClanReads += 1;
        return p5ActiveClanReads === 1 ? 'ember' : (nullProto as CreatureInstance['clan']);
      },
    });
    Object.defineProperty(p5LeadSpy, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        p5ActiveElementReads += 1;
        return p5ActiveElementReads === 1 ? 'fire' : (nullProto as CreatureInstance['element']);
      },
    });
    let p5BenchClanReads = 0;
    let p5BenchElementReads = 0;
    const p5BenchSpy: CreatureInstance = { ...p5BenchDualBase };
    Object.defineProperty(p5BenchSpy, 'clan', {
      enumerable: true,
      configurable: true,
      get: () => {
        p5BenchClanReads += 1;
        return p5BenchClanReads === 1 ? 'seal' : (nullProto as CreatureInstance['clan']);
      },
    });
    Object.defineProperty(p5BenchSpy, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        p5BenchElementReads += 1;
        return p5BenchElementReads === 1 ? 'earth' : (nullProto as CreatureInstance['element']);
      },
    });
    const p5State: RunState = {
      ...p5Warm.state,
      party: { ...p5Warm.state.party, activeIndex: 0, members: [p5LeadSpy, p5BenchSpy] },
    };
    let p5Hint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      p5Hint = resolveBossBattleTacticalHint(p5State, p5Warm.vm, TEST_PACK, false);
    }).not.toThrow();
    expect(p5ActiveClanReads).toBe(1);
    expect(p5ActiveElementReads).toBe(1);
    expect(p5BenchClanReads).toBe(1);
    expect(p5BenchElementReads).toBe(1);
    const resolvedP5Hint = p5Hint as ReturnType<typeof resolveBossBattleTacticalHint>;
    expect(resolvedP5Hint?.stepTag).toBe('转阶换阵');
    expect(resolvedP5Hint?.text).toContain('反制');

    // --- 4. Non-boss resolveExploreOnboardingHint: active unit with TWO hp_pct back-row skills ---
    const nbWarmState = buildNonBossTurn1State({
      lead: bossActiveBase,
      relics: [makeRelicInstance(EMBER_COAL_RELIC.id)],
      triggeredOnceKeys: [],
    });
    const nbVm = projectRunStateToViewModel(nbWarmState, { content: TEST_PACK });
    let nbClanReads = 0;
    let nbElementReads = 0;
    const nbActiveSpy: CreatureInstance = { ...bossActiveBase };
    Object.defineProperty(nbActiveSpy, 'clan', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbClanReads += 1;
        return nbClanReads === 1 ? 'ember' : (nullProto as CreatureInstance['clan']);
      },
    });
    Object.defineProperty(nbActiveSpy, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        nbElementReads += 1;
        return nbElementReads === 1 ? 'fire' : (nullProto as CreatureInstance['element']);
      },
    });
    const nbState = buildNonBossTurn1State({
      lead: nbActiveSpy,
      relics: [makeRelicInstance(EMBER_COAL_RELIC.id)],
      triggeredOnceKeys: [],
    });
    let nbHint: ReturnType<typeof resolveExploreOnboardingHint> = null;
    expect(() => {
      nbHint = resolveExploreOnboardingHint(nbState, nbVm, 0, false, TEST_PACK);
    }).not.toThrow();
    expect(nbClanReads).toBe(1);
    expect(nbElementReads).toBe(1);
    const resolvedNbHint = nbHint as ReturnType<typeof resolveExploreOnboardingHint>;
    expect(resolvedNbHint?.text).toContain('首按 [Tab] 锁前排');
  });

  it('REPRO4C: sparse skillIds (length=1000, arr[135]=corrode_ambush) performs <= 64 element checks, 0 hole reads, never touches index 135, and 0 throws across all coach skillIds loops', () => {
    // --- 1. Boss resolveBossBattleTacticalHint (hasAutoBackRowSnipeDivergenceForUnit) ---
    const bossSparseTracker = createTrackedSparseSkillIdsProxy(1000, [[135, 'corrode_ambush']]);
    const bossLeadClean = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r147_4c_boss_lead',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 100,
      maxHp: 100,
      skillIds: [NEUTRAL_FRONT_STRIKE.id],
    });
    const bossWarm = buildBossOffTargetState({
      lead: bossLeadClean,
      bossShield: 40,
      bossShieldBroken: false,
    });
    const bossLeadSparse: CreatureInstance = {
      ...bossLeadClean,
      skillIds: bossSparseTracker.proxy as string[],
    };
    const bossSparseState: RunState = {
      ...bossWarm.state,
      party: { ...bossWarm.state.party, activeIndex: 0, members: [bossLeadSparse] },
    };
    expect(() => {
      resolveBossBattleTacticalHint(bossSparseState, bossWarm.vm, TEST_PACK, false);
    }).not.toThrow();
    expect(bossSparseTracker.getNumericGetCount()).toBe(0);
    expect(bossSparseTracker.getNumericHasCount()).toBe(0);
    expect(bossSparseTracker.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
    expect(bossSparseTracker.didTouchIndex(135)).toBe(false);

    // --- 2. Boss Priority 5 benchHasReadyCounterSkill sparse skillIds ---
    const benchSparseTracker = createTrackedSparseSkillIdsProxy(1000, [[135, 'corrode_ambush']]);
    const p5Lead = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r147_4c_p5_lead',
      element: 'fire',
      row: 'front',
      hp: 100,
      maxHp: 100,
      skillIds: [NEUTRAL_FRONT_STRIKE.id],
    });
    const p5BenchClean = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r147_4c_p5_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      skillIds: [NEUTRAL_FRONT_STRIKE.id],
    });
    const p5Warm = buildBossOffTargetState({
      lead: p5Lead,
      bench: [p5BenchClean],
      bossElement: 'water',
      bossShield: 0,
      bossShieldBroken: true,
      maxPactAttempts: 0,
    });
    const p5BenchSparse: CreatureInstance = {
      ...p5BenchClean,
      skillIds: benchSparseTracker.proxy as string[],
    };
    const p5SparseState: RunState = {
      ...p5Warm.state,
      party: { ...p5Warm.state.party, activeIndex: 0, members: [p5Lead, p5BenchSparse] },
    };
    expect(() => {
      resolveBossBattleTacticalHint(p5SparseState, p5Warm.vm, TEST_PACK, false);
    }).not.toThrow();
    expect(benchSparseTracker.getNumericGetCount()).toBe(0);
    expect(benchSparseTracker.getNumericHasCount()).toBe(0);
    expect(benchSparseTracker.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
    expect(benchSparseTracker.didTouchIndex(135)).toBe(false);

    // --- 3. Non-boss resolveExploreOnboardingHint (Turn-1 back-snipe + resolveActiveWeaknessSkillsForUnit) ---
    const nbSparseTracker = createTrackedSparseSkillIdsProxy(1000, [[135, 'corrode_ambush']]);
    const nbWarmState = buildNonBossTurn1State({ lead: bossLeadClean });
    const nbVm = projectRunStateToViewModel(nbWarmState, { content: TEST_PACK });
    const nbLeadSparse: CreatureInstance = {
      ...bossLeadClean,
      skillIds: nbSparseTracker.proxy as string[],
    };
    const nbSparseState = buildNonBossTurn1State({ lead: nbLeadSparse });
    expect(() => {
      resolveExploreOnboardingHint(nbSparseState, nbVm, 0, false, TEST_PACK);
    }).not.toThrow();
    expect(nbSparseTracker.getNumericGetCount()).toBe(0);
    expect(nbSparseTracker.getNumericHasCount()).toBe(0);
    expect(nbSparseTracker.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
    expect(nbSparseTracker.didTouchIndex(135)).toBe(false);

    // --- 4. Direct unitHasWeaknessSkill sparse skillIds ---
    const weakSparseTracker = createTrackedSparseSkillIdsProxy(1000, [[135, 'probe_weakness']]);
    const weakUnitSparse: CreatureInstance = {
      ...bossLeadClean,
      skillIds: weakSparseTracker.proxy as string[],
    };
    let hasWeak = true;
    expect(() => {
      hasWeak = unitHasWeaknessSkill(weakUnitSparse, TEST_PACK);
    }).not.toThrow();
    expect(hasWeak).toBe(false);
    expect(weakSparseTracker.getNumericGetCount()).toBe(0);
    expect(weakSparseTracker.getNumericHasCount()).toBe(0);
    expect(weakSparseTracker.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
    expect(weakSparseTracker.didTouchIndex(135)).toBe(false);

    // --- 5. Throwing getter on an in-bounds skillIds index does not crash coach ---
    const throwingSkillIds: string[] = [];
    throwingSkillIds.length = 1000;
    Object.defineProperty(throwingSkillIds, 0, {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile-skill-id-getter');
      },
    });
    throwingSkillIds[1] = 'echo_bell';
    const throwingLead: CreatureInstance = {
      ...bossLeadClean,
      skillIds: throwingSkillIds,
    };
    const throwingNbState = buildNonBossTurn1State({ lead: throwingLead });
    let throwingHint: ReturnType<typeof resolveExploreOnboardingHint> = null;
    expect(() => {
      throwingHint = resolveExploreOnboardingHint(throwingNbState, nbVm, 0, false, TEST_PACK);
    }).not.toThrow();
    const resolvedThrowingHint = throwingHint as ReturnType<typeof resolveExploreOnboardingHint>;
    expect(resolvedThrowingHint?.text).toContain('越排直击后排');
  });

  it('[F1] reads charging/shifted boss.element at most once via coachCache and never throws on hostile boss/foe element getters', () => {
    const waterCounterSkill: SkillDef = {
      id: 'r147_f1_water_counter',
      name: '清澜克焰',
      description: '水行单体克制打击',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16 }],
    };
    const packF1: ContentPack = {
      ...TEST_PACK,
      skills: [...TEST_PACK.skills, waterCounterSkill],
    };
    const leadNonCounter = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r147_f1_lead',
      element: 'metal',
      row: 'front',
      hp: 120,
      maxHp: 120,
      skillIds: [NEUTRAL_FRONT_STRIKE.id],
    });
    const benchWater = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r147_f1_bench_water',
      element: 'water',
      row: 'back',
      hp: 120,
      maxHp: 120,
      skillIds: [waterCounterSkill.id],
    });
    const chargeState = {
      ultimateId: 'kiln_inferno',
      element: 'fire' as const,
      targetRow: 'all' as const,
      basePower: 40,
      pierceShield: false,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'shield_break'] as const,
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 1,
    };

    // 1. Charging boss with boss.element returning 'fire' on read #1 and THROWING on read #2+
    const warmCharging = buildBossOffTargetState({
      lead: leadNonCounter,
      bench: [benchWater],
      bossShield: 25,
      bossShieldBroken: false,
      bossElement: 'fire',
    });
    const chargingStateBase: RunState = {
      ...warmCharging.state,
      battle: {
        ...warmCharging.state.battle!,
        bossState: {
          ...warmCharging.state.battle!.bossState!,
          charge: chargeState,
        },
      },
    };
    const chargingVm = projectRunStateToViewModel(chargingStateBase, {
      content: packF1,
      selectedTargetIndex: 1,
    });
    let bossElementReads = 0;
    const bossOrig = chargingStateBase.battle!.enemies[1]!;
    const bossFlipSpy: CreatureInstance = { ...bossOrig };
    Object.defineProperty(bossFlipSpy, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        bossElementReads += 1;
        if (bossElementReads === 1) {
          return 'fire';
        }
        throw new Error('boss-element-read-twice');
      },
    });
    const chargingFlipState: RunState = {
      ...chargingStateBase,
      battle: {
        ...chargingStateBase.battle!,
        enemies: [chargingStateBase.battle!.enemies[0]!, bossFlipSpy],
      },
    };
    let chargingHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      chargingHint = resolveBossBattleTacticalHint(chargingFlipState, chargingVm, packF1, false);
    }).not.toThrow();
    expect(bossElementReads).toBe(1);
    expect((chargingHint as ReturnType<typeof resolveBossBattleTacticalHint>)?.stepTag).toBe(
      '蓄力打断',
    );

    // 2. Always-throwing boss.element in Priority 0.5 (charging), Priority 1 (bench strip risk), and Priority 5 (Phase 2 shift)
    const makeAlwaysThrowingBoss = (base: CreatureInstance): CreatureInstance => {
      const spy: CreatureInstance = { ...base };
      Object.defineProperty(spy, 'element', {
        enumerable: true,
        configurable: true,
        get: () => {
          throw new Error('hostile-boss-element');
        },
      });
      return spy;
    };
    const chargingThrowState: RunState = {
      ...chargingStateBase,
      battle: {
        ...chargingStateBase.battle!,
        enemies: [chargingStateBase.battle!.enemies[0]!, makeAlwaysThrowingBoss(bossOrig)],
      },
    };
    expect(() => {
      resolveBossBattleTacticalHint(chargingThrowState, chargingVm, packF1, false);
    }).not.toThrow();

    const p1Warm = buildBossOffTargetState({
      lead: leadNonCounter,
      bench: [
        makeUnit(baseBattle.party.members[1]!, {
          uid: 'r147_f1_bench_strip',
          element: 'earth',
          row: 'back',
          hp: 120,
          maxHp: 120,
          skillIds: [BENCH_STRIP_SHIELD_SKILL.id],
        }),
      ],
      bossShield: 40,
      bossShieldBroken: false,
      bossElement: 'wood',
    });
    const p1ThrowState: RunState = {
      ...p1Warm.state,
      battle: {
        ...p1Warm.state.battle!,
        enemies: [
          p1Warm.state.battle!.enemies[0]!,
          makeAlwaysThrowingBoss(p1Warm.state.battle!.enemies[1]!),
        ],
      },
    };
    expect(() => {
      resolveBossBattleTacticalHint(p1ThrowState, p1Warm.vm, packF1, false);
    }).not.toThrow();

    const p5Warm = buildBossOffTargetState({
      lead: makeUnit(baseBattle.party.members[0]!, {
        uid: 'r147_f1_p5_lead',
        element: 'fire',
        row: 'front',
        hp: 120,
        maxHp: 120,
        skillIds: [NEUTRAL_FRONT_STRIKE.id],
      }),
      bench: [benchWater],
      bossElement: 'water',
      bossShield: 0,
      bossShieldBroken: true,
      maxPactAttempts: 0,
    });
    const p5ThrowState: RunState = {
      ...p5Warm.state,
      battle: {
        ...p5Warm.state.battle!,
        enemies: [
          p5Warm.state.battle!.enemies[0]!,
          makeAlwaysThrowingBoss(p5Warm.state.battle!.enemies[1]!),
        ],
      },
    };
    expect(() => {
      resolveBossBattleTacticalHint(p5ThrowState, p5Warm.vm, packF1, false);
    }).not.toThrow();

    // 3. Direct findCounteringLivingEnemyElement with throwing enemy.element getter skips hostile foe and still detects valid countering foe
    const hostileFoe = makeAlwaysThrowingBoss(
      makeUnit(baseBattle.battle!.enemies[0]!, {
        uid: 'r147_f1_hostile_foe',
        element: 'water',
        hp: 100,
        maxHp: 100,
      }),
    );
    const waterFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r147_f1_water_foe',
      element: 'water',
      hp: 100,
      maxHp: 100,
    });
    const battleWithHostileFoe: BattleState = {
      ...baseBattle.battle!,
      enemies: [hostileFoe, waterFoe],
    };
    let counteringEl: ReturnType<typeof findCounteringLivingEnemyElement> = null;
    expect(() => {
      counteringEl = findCounteringLivingEnemyElement(battleWithHostileFoe, 'fire');
    }).not.toThrow();
    expect(counteringEl).toBe('water');

    // 4. [R2-F1] Non-boss resolveExploreOnboardingHint activeFainted path passes coachCache into
    // findCounteringLivingEnemyElement so foe.element is read strictly once across bench loop + weakness lookup
    const faintedLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r147_r2f1_fainted_lead',
      element: 'fire',
      row: 'front',
      hp: 0,
      maxHp: 120,
      skillIds: [NEUTRAL_FRONT_STRIKE.id],
    });
    const benchNoWeak = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r147_r2f1_bench_no_weak',
      element: 'fire',
      row: 'back',
      hp: 120,
      maxHp: 120,
      skillIds: [NEUTRAL_FRONT_STRIKE.id],
    });
    const benchWithWeak = makeUnit(baseBattle.party.members[2]!, {
      uid: 'r147_r2f1_bench_weak',
      element: 'fire',
      row: 'back',
      hp: 120,
      maxHp: 120,
      skillIds: ['basic_strike', 'probe_weakness'],
    });
    const r2f1Warm = buildNonBossTurn1State({
      lead: faintedLead,
      bench: [benchNoWeak, benchWithWeak],
    });
    const r2f1WaterFoeBase = makeUnit(r2f1Warm.battle!.enemies[0]!, {
      uid: 'r147_r2f1_water_foe',
      speciesId: 'corrode_moss',
      element: 'water',
      row: 'front',
      hp: 140,
      maxHp: 140,
      weakness: 0,
      statuses: [],
    });
    const r2f1CleanState: RunState = {
      ...r2f1Warm,
      battle: {
        ...r2f1Warm.battle!,
        enemies: [r2f1WaterFoeBase],
        pactTargetUid: r2f1WaterFoeBase.uid,
      },
    };
    const r2f1Vm = projectRunStateToViewModel(r2f1CleanState, { content: TEST_PACK });
    let foeElementReads = 0;
    const r2f1WaterFoeSpy: CreatureInstance = { ...r2f1WaterFoeBase };
    Object.defineProperty(r2f1WaterFoeSpy, 'element', {
      enumerable: true,
      configurable: true,
      get: () => {
        foeElementReads += 1;
        if (foeElementReads === 1) {
          return 'water';
        }
        throw new Error('nonboss-foe-element-read-twice');
      },
    });
    const r2f1SpyState: RunState = {
      ...r2f1CleanState,
      battle: {
        ...r2f1CleanState.battle!,
        enemies: [r2f1WaterFoeSpy],
      },
    };
    let r2f1Hint: ReturnType<typeof resolveExploreOnboardingHint> = null;
    expect(() => {
      r2f1Hint = resolveExploreOnboardingHint(r2f1SpyState, r2f1Vm, 0, false, TEST_PACK);
    }).not.toThrow();
    expect(foeElementReads).toBe(1);
    expect((r2f1Hint as ReturnType<typeof resolveExploreOnboardingHint>)?.text).toContain(
      '遭水行克制',
    );
  });

  it('[F2] fails closed (never falls back to DEFAULT_FALLBACK_SKILL_IDS) when unit.skillIds getter throws', () => {
    const hostileUnit: CreatureInstance = {
      ...makeUnit(baseBattle.party.members[0]!, {
        uid: 'r147_f2_throwing_skill_ids',
        hp: 100,
        maxHp: 100,
      }),
    };
    Object.defineProperty(hostileUnit, 'skillIds', {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile-unit-skillIds-getter');
      },
    });
    let hasWeak = true;
    expect(() => {
      hasWeak = unitHasWeaknessSkill(hostileUnit, TEST_PACK);
    }).not.toThrow();
    expect(hasWeak).toBe(false);
  });
});
