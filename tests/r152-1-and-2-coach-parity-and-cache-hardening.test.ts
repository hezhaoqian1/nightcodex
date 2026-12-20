import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { resolveBossBattleTacticalHint, unitHasWeaknessSkill } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

function makeUnit(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
  content: ContentPack = CONTENT_PACK,
): CreatureInstance {
  const sp = content.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown species: ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 5,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

interface BossFixtureOptions {
  readonly bossHp?: number;
  readonly bossShield?: number;
  readonly bossStatuses?: CreatureInstance['statuses'];
  readonly escort?: CreatureInstance | null;
  readonly party: readonly CreatureInstance[];
  readonly relics?: readonly RelicInstance[];
  readonly relicSynergyMode?: boolean;
  readonly triggeredOnceKeys?: readonly string[];
  readonly selectedTargetIndex?: number;
  readonly content?: ContentPack;
}

function buildBossFixture(opts: BossFixtureOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
} {
  const content = opts.content ?? CONTENT_PACK;
  const base = createRun(15201, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_stele' },
    ],
    content,
    maxFloors: 5,
  });
  const bossUid = 'boss_r152_0';
  const boss = makeUnit(
    'ember_kiln',
    bossUid,
    'front',
    {
      element: 'earth',
      hp: opts.bossHp ?? 200,
      maxHp: 200,
      shield: opts.bossShield ?? 0,
      statuses: opts.bossStatuses ? [...opts.bossStatuses] : [],
      skillIds: ['seal_bulwark'],
      atk: 20,
      def: 12,
      spd: 10,
    },
    content,
  );
  const enemies = opts.escort != null ? [boss, opts.escort] : [boss];
  const battle: BattleState = {
    encounterId: 'enc_f3_kiln_r152',
    isBoss: true,
    turn: 5,
    awaitingAction: 'player',
    enemies,
    enemyIntents: [
      {
        actorUid: bossUid,
        skillId: 'seal_bulwark',
        targetSide: 'enemy',
        targetRow: 'front',
        estimatedDamage: 0,
      },
    ],
    enemyShieldBroken: (opts.bossShield ?? 0) === 0,
    brokenEnemyUids: (opts.bossShield ?? 0) === 0 ? [bossUid] : [],
    enemyAdvantageHits: 0,
    enemyEnrageStacks: 0,
    skillCooldowns: {},
    ...(opts.triggeredOnceKeys !== undefined
      ? { triggeredOnceKeys: [...opts.triggeredOnceKeys] }
      : {}),
    pactAttempts: 2,
    maxPactAttempts: 2,
    pactTargetUid: bossUid,
    pactFactors: {
      weakness: 0,
      sameClanCount: 0,
      hostility: 40,
      chanceBp: 2000,
      breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
      bondCondition: { kind: 'shield_broken' },
      conditionMet: false,
    },
    bossState: {
      archetypeId: 'f3_kiln',
      bossUid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    },
  };
  const state: RunState = {
    ...base,
    floor: 3,
    maxFloors: 5,
    phase: 'battle',
    party: {
      ...base.party,
      activeIndex: 0,
      members: [...opts.party],
    },
    ...(opts.relics !== undefined ? { relics: [...opts.relics] } : {}),
    ...(opts.relicSynergyMode !== undefined ? { relicSynergyMode: opts.relicSynergyMode } : {}),
    battle,
  };
  const vm = projectRunStateToViewModel(state, {
    content,
    ...(opts.selectedTargetIndex !== undefined
      ? { selectedTargetIndex: opts.selectedTargetIndex }
      : {}),
  });
  return { state, vm };
}

function makeRelicInst(id: string): RelicInstance {
  return { id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
}

function createCappedSparseArrayProxy<T>(
  length: number,
  cap: number,
  entries: ReadonlyArray<readonly [number, T]> = [],
): {
  readonly array: T[];
  readonly getReadsAtOrAboveCap: () => number;
  readonly getOwnKeysCalls: () => number;
} {
  const backing = new Array<T>(length);
  for (const [idx, val] of entries) {
    backing[idx] = val;
  }
  let readsAtOrAboveCap = 0;
  let ownKeysCalls = 0;
  const checkProp = (prop: string | symbol): void => {
    if (typeof prop === 'string') {
      const idx = Number(prop);
      if (Number.isInteger(idx) && idx >= cap) {
        readsAtOrAboveCap += 1;
      }
    }
  };
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      checkProp(prop);
      return Reflect.get(target, prop, receiver);
    },
    getOwnPropertyDescriptor(target, prop) {
      checkProp(prop);
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    has(target, prop) {
      checkProp(prop);
      return Reflect.has(target, prop);
    },
    ownKeys(target) {
      ownKeysCalls += 1;
      return Reflect.ownKeys(target);
    },
  });
  return {
    array: proxy,
    getReadsAtOrAboveCap: () => readsAtOrAboveCap,
    getOwnKeysCalls: () => ownKeysCalls,
  };
}

describe('[R152-1][P1] Wave R146 Priority 6 real step() parity fixes (1A strip_shield, 1B post-cast charge, 1C on_hit self-corrode)', () => {
  it('[1A] strip_shield-only skill against 0-shield Boss does NOT record a hit or trigger on_hit healing (real step() parity)', () => {
    const onHitHealRelic: RelicDef = {
      id: 'r152_1a_heal_2000',
      name: '饮露残盏',
      description: '命中敌兽时回复20%最大气血',
      category: 'combat',
      rarity: 'common',
      synergyTags: ['sustain'],
      upsideSummary: '命中回血20%',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'heal_hp_bp', target: 'self', value: 2000 },
        },
      ],
    };
    const singleStripOnlySkill: SkillDef = {
      id: 'r152_1a_strip_only',
      name: '裂甲卸盾',
      description: '仅破除敌前排护盾并附易伤',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'front',
      effect: 'strip_shield',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'strip_shield', power: 10 },
        { kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' },
      ],
    };
    const aoeStripOnlySkill: SkillDef = {
      id: 'r152_1a_aoe_strip_only',
      name: '裂幕卸甲',
      description: '破除全体敌兽护盾',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_all',
      effect: 'strip_shield',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'strip_shield', power: 12 }],
    };
    const stripPlusShieldSkill: SkillDef = {
      id: 'r152_1a_strip_plus_shield',
      name: '卸盾凝壁',
      description: '破除目标护盾并自凝护盾',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'front',
      effect: 'shield',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'strip_shield', power: 10 },
        { kind: 'shield', power: 8 },
      ],
    };
    const selfCorrodeRelic: RelicDef = {
      id: 'r152_1a_self_corrode_3',
      name: '蚀刃逆契',
      description: '命中敌兽时自身叠加3层腐蚀',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '命中自蚀3层',
      effects: [],
      downside: {
        hook: 'on_hit',
        op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
      },
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, singleStripOnlySkill, aoeStripOnlySkill, stripPlusShieldSkill],
      relics: [...CONTENT_PACK.relics, onHitHealRelic, selfCorrodeRelic],
    };

    const safeBench = makeUnit('corrode_moss', 'ally_1a_bench', 'back', { hp: 140, maxHp: 140 }, pack);
    // Active skill with ONLY strip_shield + apply_status (NO damage/detonate hit!)
    const activeStripOnly = makeUnit(
      'ember_candle',
      'ally_1a_strip',
      'front',
      { hp: 18, maxHp: 100, shield: 0, spd: 30, skillIds: [singleStripOnlySkill.id] },
      pack,
    );

    // 1. Boss has 0 shield -> real step() records 0 hits, 0 heal_resolved, active faints!
    const zeroShieldFix = buildBossFixture({
      bossShield: 0,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeStripOnly, safeBench],
      relics: [makeRelicInst(onHitHealRelic.id)],
      content: pack,
    });
    const afterZero = step(zeroShieldFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterZero.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
    expect(afterZero.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
    expect(afterZero.party.members[0]!.hp).toBe(0);
    const zeroHint = resolveBossBattleTacticalHint(zeroShieldFix.state, zeroShieldFix.vm, pack);
    expect(zeroHint).not.toBeNull();
    expect(zeroHint!.stepTag).toBe('回末危急');
    expect(zeroHint!.highlightAction).toBeNull();
    expect(zeroHint!.text).not.toContain('裂甲卸盾');

    // 1b. Sustain 3pc synergy (+400bp = +4 HP on 100 maxHp) also does NOT fire on 0-shield Boss!
    const pureSustainDefs: RelicDef[] = ['r152_1a_sus_1', 'r152_1a_sus_2', 'r152_1a_sus_3'].map(
      (id, idx) => ({
        id,
        name: `纯生息器${idx + 1}`,
        description: '生息共鸣遗物',
        category: 'combat',
        rarity: 'common',
        synergyTags: ['sustain'],
        upsideSummary: '无',
        downsideSummary: '无',
        effects: [],
      }),
    );
    const sustainPack: ContentPack = {
      ...pack,
      relics: [...pack.relics, ...pureSustainDefs],
    };
    const sustainZeroFix = buildBossFixture({
      bossShield: 0,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeStripOnly, safeBench],
      relics: pureSustainDefs.map((r) => makeRelicInst(r.id)),
      relicSynergyMode: true,
      content: sustainPack,
    });
    const afterSustainZero = step(
      sustainZeroFix.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      sustainPack,
    );
    expect(afterSustainZero.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
    expect(afterSustainZero.party.members[0]!.hp).toBe(0);
    const sustainZeroHint = resolveBossBattleTacticalHint(
      sustainZeroFix.state,
      sustainZeroFix.vm,
      sustainPack,
    );
    expect(sustainZeroHint!.stepTag).toBe('回末危急');
    expect(sustainZeroHint!.highlightAction).toBeNull();
    expect(sustainZeroHint!.text).not.toContain('裂甲卸盾');

    // 2. Boss has 0 shield + back escort has 20 shield:
    //    - single-target front `singleStripOnlySkill` without manual target hits 0-shield Boss -> 0 heal -> faints -> Priority 6 excludes it
    //    - single-target `singleStripOnlySkill` with manual target on 20-shield escort -> strips escort shield -> heals +20 -> survives -> Priority 6 recommends it
    //    - `enemy_all` `aoeStripOnlySkill` strips escort shield -> heals +20 -> survives -> Priority 6 recommends it
    const shieldedEscort = makeUnit(
      'corrode_rust',
      'escort_1a_shield20',
      'back',
      { hp: 80, maxHp: 80, shield: 20, skillIds: ['seal_bulwark'] },
      pack,
    );
    const singleVsEscortFix = buildBossFixture({
      bossShield: 0,
      escort: shieldedEscort,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeStripOnly, safeBench],
      relics: [makeRelicInst(onHitHealRelic.id)],
      content: pack,
    });
    const afterSingleVsEscort = step(
      singleVsEscortFix.state,
      { type: 'use_skill', skillIndex: 0 },
      pack,
    );
    expect(afterSingleVsEscort.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
    expect(afterSingleVsEscort.party.members[0]!.hp).toBe(0);
    const singleVsEscortHint = resolveBossBattleTacticalHint(
      singleVsEscortFix.state,
      singleVsEscortFix.vm,
      pack,
      false,
    );
    expect(singleVsEscortHint!.stepTag).toBe('回末危急');
    expect(singleVsEscortHint!.highlightAction).toBeNull();
    expect(singleVsEscortHint!.text).not.toContain('裂甲卸盾');

    const manualEscortFix = buildBossFixture({
      bossShield: 0,
      escort: shieldedEscort,
      selectedTargetIndex: 1,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeStripOnly, safeBench],
      relics: [makeRelicInst(onHitHealRelic.id)],
      content: pack,
    });
    const afterManualEscort = step(
      manualEscortFix.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      pack,
    );
    expect(afterManualEscort.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(true);
    expect(afterManualEscort.party.members[0]!.hp).toBe(18);
    const manualEscortHint = resolveBossBattleTacticalHint(
      manualEscortFix.state,
      manualEscortFix.vm,
      pack,
      true,
    );
    expect(manualEscortHint!.stepTag).toBe('回末危急');
    expect(manualEscortHint!.highlightAction).toBe('skill0');
    expect(manualEscortHint!.text).toContain('裂甲卸盾');

    const activeAoeStrip = makeUnit(
      'ember_candle',
      'ally_1a_aoe_strip',
      'front',
      { hp: 18, maxHp: 100, shield: 0, spd: 30, skillIds: [aoeStripOnlySkill.id] },
      pack,
    );
    const aoeVsEscortFix = buildBossFixture({
      bossShield: 0,
      escort: shieldedEscort,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeAoeStrip, safeBench],
      relics: [makeRelicInst(onHitHealRelic.id)],
      content: pack,
    });
    const afterAoeVsEscort = step(aoeVsEscortFix.state, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(afterAoeVsEscort.party.members[0]!.hp).toBe(18);
    const aoeVsEscortHint = resolveBossBattleTacticalHint(
      aoeVsEscortFix.state,
      aoeVsEscortFix.vm,
      pack,
      false,
    );
    expect(aoeVsEscortHint!.stepTag).toBe('回末危急');
    expect(aoeVsEscortHint!.highlightAction).toBe('skill0');
    expect(aoeVsEscortHint!.text).toContain('裂幕卸甲');

    // 3. Interaction with on_hit self-corrode inside Priority 6 (bossShield=0, back escort shield=20):
    //    - auto-targeting 0-shield Boss: strip_shield does NOT hit -> NO self-corrode -> survives (3 HP) -> recommends `卸盾凝壁`
    //    - manual-targeting 20-shield Escort: strip_shield DOES hit -> self-corrode 3 triggers -> faints (0 HP) -> excludes `卸盾凝壁`
    const activeStripShield = makeUnit(
      'seal_stele',
      'ally_1a_strip_sh',
      'front',
      { hp: 15, maxHp: 100, shield: 0, spd: 30, skillIds: [stripPlusShieldSkill.id] },
      pack,
    );
    const noHitCorrodeFix = buildBossFixture({
      bossShield: 0,
      escort: shieldedEscort,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeStripShield, safeBench],
      relics: [makeRelicInst(selfCorrodeRelic.id)],
      content: pack,
    });
    const afterNoHitCorrode = step(noHitCorrodeFix.state, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(afterNoHitCorrode.party.members[0]!.hp).toBe(3);
    const noHitCorrodeHint = resolveBossBattleTacticalHint(
      noHitCorrodeFix.state,
      noHitCorrodeFix.vm,
      pack,
      false,
    );
    expect(noHitCorrodeHint!.stepTag).toBe('回末危急');
    expect(noHitCorrodeHint!.highlightAction).toBe('skill0');
    expect(noHitCorrodeHint!.text).toContain('卸盾凝壁');

    const hitCorrodeFix = buildBossFixture({
      bossShield: 0,
      escort: shieldedEscort,
      selectedTargetIndex: 1,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeStripShield, safeBench],
      relics: [makeRelicInst(selfCorrodeRelic.id)],
      content: pack,
    });
    const afterHitCorrode = step(
      hitCorrodeFix.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      pack,
    );
    expect(afterHitCorrode.party.members[0]!.hp).toBe(0);
    const hitCorrodeHint = resolveBossBattleTacticalHint(
      hitCorrodeFix.state,
      hitCorrodeFix.vm,
      pack,
      true,
    );
    expect(hitCorrodeHint!.stepTag).toBe('回末危急');
    expect(hitCorrodeHint!.highlightAction).toBeNull();
    expect(hitCorrodeHint!.text).not.toContain('卸盾凝壁');
  });

  it('[1B] applyActiveOnTurnEndPassives evaluates post-cast simulated charge (cost spend, chargeGain, gain_charge, charge_lock, maxCharge, multi-passive)', () => {
    const passiveCost2Shield10: SkillDef = {
      id: 'r152_1b_eot_c2_sh10',
      name: '蓄印回壁',
      description: '回合末消耗2充能凝10盾',
      element: 'earth',
      trigger: 'on_turn_end',
      target: 'self',
      effect: 'shield',
      power: 10,
      cost: { type: 'charge', amount: 2 },
      effects: [{ kind: 'shield', power: 10 }],
    };
    const passiveCost1Shield12: SkillDef = {
      id: 'r152_1b_eot_c1_sh12',
      name: '微芒凝甲',
      description: '回合末消耗1充能凝12盾',
      element: 'earth',
      trigger: 'on_turn_end',
      target: 'self',
      effect: 'shield',
      power: 12,
      cost: { type: 'charge', amount: 1 },
      effects: [{ kind: 'shield', power: 12 }],
    };
    const passiveCost1Shield8A: SkillDef = {
      id: 'r152_1b_eot_seq_a',
      name: '重壁甲',
      description: '回合末消耗1充能凝8盾',
      element: 'earth',
      trigger: 'on_turn_end',
      target: 'self',
      effect: 'shield',
      power: 8,
      cost: { type: 'charge', amount: 1 },
      effects: [{ kind: 'shield', power: 8 }],
    };
    const passiveCost1Shield8B: SkillDef = {
      id: 'r152_1b_eot_seq_b',
      name: '重壁乙',
      description: '回合末消耗1充能凝8盾',
      element: 'earth',
      trigger: 'on_turn_end',
      target: 'self',
      effect: 'shield',
      power: 8,
      cost: { type: 'charge', amount: 1 },
      effects: [{ kind: 'shield', power: 8 }],
    };
    const spend2Shield6: SkillDef = {
      id: 'r152_1b_spend2_sh6',
      name: '倾能护壁',
      description: '消耗2充能凝6盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 6,
      cost: { type: 'charge', amount: 2 },
      effects: [{ kind: 'shield', power: 6 }],
    };
    const spend1Shield5: SkillDef = {
      id: 'r152_1b_spend1_sh5',
      name: '单能护壁',
      description: '消耗1充能凝5盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 5,
      cost: { type: 'charge', amount: 1 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const freeShield5: SkillDef = {
      id: 'r152_1b_free_sh5',
      name: '稳息护壁',
      description: '无消耗凝5盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const freeShield2DefaultGain: SkillDef = {
      id: 'r152_1b_free_sh2_gain',
      name: '引气薄盾',
      description: '无消耗凝2盾并蓄能',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 2,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 2 }],
    };
    const gainChargeEffectShield2: SkillDef = {
      id: 'r152_1b_eff_gain_sh2',
      name: '聚气薄盾',
      description: '获得1充能并凝2盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 2,
      chargeGain: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'gain_charge', amount: 1 },
        { kind: 'shield', power: 2 },
      ],
    };
    const passiveCost3Shield12: SkillDef = {
      id: 'r152_1b_eot_c3_sh12',
      name: '满蓄凝甲',
      description: '回合末消耗3充能凝12盾',
      element: 'earth',
      trigger: 'on_turn_end',
      target: 'self',
      effect: 'shield',
      power: 12,
      cost: { type: 'charge', amount: 3 },
      effects: [{ kind: 'shield', power: 12 }],
    };
    const gain2ChargeShield2: SkillDef = {
      id: 'r152_1b_gain2_sh2',
      name: '双聚薄盾',
      description: '获得2充能并凝2盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 2,
      chargeGain: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'gain_charge', amount: 2 },
        { kind: 'shield', power: 2 },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        passiveCost2Shield10,
        passiveCost1Shield12,
        passiveCost3Shield12,
        passiveCost1Shield8A,
        passiveCost1Shield8B,
        spend2Shield6,
        spend1Shield5,
        freeShield5,
        freeShield2DefaultGain,
        gainChargeEffectShield2,
        gain2ChargeShield2,
      ],
    };
    const safeBench = makeUnit('corrode_moss', 'ally_1b_bench', 'back', { hp: 140, maxHp: 140 }, pack);

    // 1. Spending 2 charge disables charge:2 on_turn_end passive (+10 shield):
    //    hp=10, charge=2, echo=22. Baseline 10+10=20 <= 22 (lethal).
    //    spend2Shield6 leaves post-cast charge=0 -> passive skipped -> 10+6=16 <= 22 -> FAINT!
    const spendUnit = makeUnit(
      'seal_stele',
      'ally_1b_spend',
      'front',
      {
        hp: 10,
        maxHp: 100,
        shield: 0,
        charge: 2,
        maxCharge: 4,
        spd: 30,
        skillIds: [spend2Shield6.id, passiveCost2Shield10.id],
      },
      pack,
    );
    const spendFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [spendUnit, safeBench],
      content: pack,
    });
    const afterSpend = step(spendFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterSpend.party.members[0]!.hp).toBe(0);
    const spendHint = resolveBossBattleTacticalHint(spendFix.state, spendFix.vm, pack);
    expect(spendHint).not.toBeNull();
    expect(spendHint!.highlightAction).toBeNull();
    expect(spendHint!.text).not.toContain('倾能护壁');

    // 2. Gaining charge via default `none`-cost chargeGain unlocks charge:1 on_turn_end passive (+12 shield):
    //    hp=15, charge=0, maxCharge=4, echo=22. Baseline 15 <= 22 (lethal).
    //    freeShield2DefaultGain -> post-cast charge=1 -> passive fires -> 15+2+12-22 = 7 HP!
    const gainUnit = makeUnit(
      'seal_stele',
      'ally_1b_gain',
      'front',
      {
        hp: 15,
        maxHp: 100,
        shield: 0,
        charge: 0,
        maxCharge: 4,
        spd: 30,
        skillIds: [freeShield2DefaultGain.id, passiveCost1Shield12.id],
      },
      pack,
    );
    const gainFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [gainUnit, safeBench],
      content: pack,
    });
    const afterGain = step(gainFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterGain.party.members[0]!.hp).toBe(7);
    const gainHint = resolveBossBattleTacticalHint(gainFix.state, gainFix.vm, pack);
    expect(gainHint).not.toBeNull();
    expect(gainHint!.highlightAction).toBe('skill0');
    expect(gainHint!.text).toContain('引气薄盾');

    // 2b. Zero-direct-defense `none`-cost skill (`echo_bell`) also unlocks charge:1 on_turn_end passive via +1 chargeGain!
    const bellUnlockUnit = makeUnit(
      'seal_stele',
      'ally_1b_bell_unlock',
      'front',
      {
        hp: 15,
        maxHp: 100,
        shield: 0,
        charge: 0,
        maxCharge: 4,
        spd: 30,
        skillIds: ['echo_bell', passiveCost1Shield12.id],
      },
      pack,
    );
    const bellUnlockFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [bellUnlockUnit, safeBench],
      content: pack,
    });
    expect(
      step(bellUnlockFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(5);
    const bellUnlockHint = resolveBossBattleTacticalHint(bellUnlockFix.state, bellUnlockFix.vm, pack);
    expect(bellUnlockHint!.highlightAction).toBe('skill0');
    expect(bellUnlockHint!.text).toContain('檐铃惊夜');

    // 3. `gain_charge` effect unlocks passive when unlocked, BUT blocked by `charge_lock` and capped by `maxCharge=0`!
    const effGainUnit = makeUnit(
      'seal_stele',
      'ally_1b_eff_gain',
      'front',
      {
        hp: 15,
        maxHp: 100,
        shield: 0,
        charge: 0,
        maxCharge: 4,
        spd: 30,
        skillIds: [gainChargeEffectShield2.id, passiveCost1Shield12.id],
      },
      pack,
    );
    const effGainOkFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [effGainUnit, safeBench],
      content: pack,
    });
    expect(
      step(effGainOkFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(7);
    expect(resolveBossBattleTacticalHint(effGainOkFix.state, effGainOkFix.vm, pack)!.highlightAction).toBe(
      'skill0',
    );

    const lockedUnit = { ...effGainUnit, statuses: [{ id: 'charge_lock', stacks: 1, duration: 2 }] };
    const lockedFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [lockedUnit, safeBench],
      content: pack,
    });
    expect(
      step(lockedFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(0);
    const lockedHint = resolveBossBattleTacticalHint(lockedFix.state, lockedFix.vm, pack);
    expect(lockedHint!.highlightAction).toBeNull();
    expect(lockedHint!.text).not.toContain('聚气薄盾');

    // `maxCharge: 2` caps `gain_charge: 2` from charge=1 at 2 < 3 (passiveCost3Shield12 cannot fire -> FAINT!),
    // whereas `maxCharge: 4` reaches charge=3 >= 3 (passive fires -> SURVIVES at 7 HP!).
    const cappedMaxUnit = makeUnit(
      'seal_stele',
      'ally_1b_cap_max2',
      'front',
      {
        hp: 15,
        maxHp: 100,
        shield: 0,
        charge: 1,
        maxCharge: 2,
        spd: 30,
        skillIds: [gain2ChargeShield2.id, passiveCost3Shield12.id],
      },
      pack,
    );
    const cappedMaxFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [cappedMaxUnit, safeBench],
      content: pack,
    });
    expect(
      step(cappedMaxFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(0);
    const cappedMaxHint = resolveBossBattleTacticalHint(cappedMaxFix.state, cappedMaxFix.vm, pack);
    expect(cappedMaxHint!.highlightAction).toBeNull();
    expect(cappedMaxHint!.text).not.toContain('双聚薄盾');

    const uncappedMaxFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [{ ...cappedMaxUnit, maxCharge: 4 }, safeBench],
      content: pack,
    });
    expect(
      step(uncappedMaxFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(7);
    const uncappedMaxHint = resolveBossBattleTacticalHint(
      uncappedMaxFix.state,
      uncappedMaxFix.vm,
      pack,
    );
    expect(uncappedMaxHint!.highlightAction).toBe('skill0');
    expect(uncappedMaxHint!.text).toContain('双聚薄盾');

    // 4. Two sequential on_turn_end passives (each costs 1 charge, +8 shield):
    //    hp=10, charge=2, echo=28. Baseline: 10+8+8=26 <= 28 (lethal).
    //    Skill 0 (spend1Shield5) -> post-cast charge=1 -> only Passive A fires -> 10+5+8=23 <= 28 -> FAINT!
    //    Skill 1 (freeShield5) -> post-cast charge=3 -> both passives fire -> 10+5+8+8=31 > 28 -> SURVIVES (3 HP)!
    const multiPassiveUnit = makeUnit(
      'seal_stele',
      'ally_1b_multi',
      'front',
      {
        hp: 10,
        maxHp: 100,
        shield: 0,
        charge: 2,
        maxCharge: 4,
        spd: 30,
        skillIds: [
          spend1Shield5.id,
          freeShield5.id,
          passiveCost1Shield8A.id,
          passiveCost1Shield8B.id,
        ],
      },
      pack,
    );
    const multiFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 28, duration: 1 }],
      party: [multiPassiveUnit, safeBench],
      content: pack,
    });
    expect(
      step(multiFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(0);
    expect(
      step(multiFix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(3);
    const multiHint = resolveBossBattleTacticalHint(multiFix.state, multiFix.vm, pack);
    expect(multiHint).not.toBeNull();
    expect(multiHint!.highlightAction).toBe('skill1');
    expect(multiHint!.text).toContain('稳息护壁');
    expect(multiHint!.text).not.toContain('单能护壁');
  });

  it('[1C] computeOnHitHpRelicBpForCoach accounts for on_hit self-corrode downside relics with scope & oncePerBattle parity', () => {
    const selfCorrode3Downside: RelicDef = {
      id: 'r152_1c_corrode3',
      name: '蚀血残钩',
      description: '命中敌兽时自蚀3层',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '命中自蚀3层',
      effects: [],
      downside: {
        hook: 'on_hit',
        op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
      },
    };
    const healPlusCorrodeRelic: RelicDef = {
      id: 'r152_1c_heal8_corrode4',
      name: '腐露双刃盏',
      description: '命中回血8%但自蚀4层',
      category: 'combat',
      rarity: 'rare',
      synergyTags: [],
      upsideSummary: '命中回血8%',
      downsideSummary: '命中自蚀4层',
      effects: [
        { hook: 'on_hit', op: { op: 'heal_hp_bp', target: 'self', value: 800 } },
      ],
      downside: {
        hook: 'on_hit',
        op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 4, duration: 3 },
      },
    };
    const onceSelfCorrodeRelic: RelicDef = {
      id: 'r152_1c_once_corrode3',
      name: '首击蚀契',
      description: '每战首次命中自蚀3层',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '每战首次命中自蚀3层',
      effects: [
        { hook: 'on_hit', op: { op: 'add_damage_bp', value: 500 } },
      ],
      downside: {
        hook: 'on_hit',
        oncePerBattle: true,
        op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
      },
    };
    const clanFilteredCorrodeRelic: RelicDef = {
      id: 'r152_1c_clan_corrode3',
      name: '蚀脉逆契',
      description: '仅蚀渊宗族命中自蚀3层',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '蚀渊命中自蚀3层',
      effects: [],
      downside: {
        hook: 'on_hit',
        clanFilter: 'corrode',
        op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
      },
    };
    const elemFilteredCorrodeRelic: RelicDef = {
      id: 'r152_1c_elem_corrode3',
      name: '水蚀逆契',
      description: '仅水行招式命中自蚀3层',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '水行命中自蚀3层',
      effects: [],
      downside: {
        hook: 'on_hit',
        elementFilter: 'water',
        op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
      },
    };
    const scopedTriggerCorrodeRelic: RelicDef = {
      id: 'r152_1c_scoped_corrode3',
      name: '叠蚀增契',
      description: '仅自叠腐蚀时额外+3层',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '自叠腐蚀时+3层',
      effects: [],
      downside: {
        hook: 'on_hit',
        triggerStatusId: 'corrode',
        op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
      },
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      relics: [
        ...CONTENT_PACK.relics,
        selfCorrode3Downside,
        healPlusCorrodeRelic,
        onceSelfCorrodeRelic,
        clanFilteredCorrodeRelic,
        elemFilteredCorrodeRelic,
        scopedTriggerCorrodeRelic,
      ],
    };
    const safeBench = makeUnit('corrode_moss', 'ally_1c_bench', 'back', { hp: 140, maxHp: 140 }, pack);
    // `uni_stone_step` (earth): damage 11 + shield 8. At hp=15 vs echo=20: survives (3 HP) without corrode,
    // dies with 3 self-corrode (+7 DoT -> 15 + 8 - 7 - 20 = -4 -> 0 HP)!
    const stoneStepUnit = makeUnit(
      'seal_stele',
      'ally_1c_stone',
      'front',
      { hp: 15, maxHp: 100, shield: 0, spd: 30, skillIds: ['echo_bell', 'uni_stone_step'] },
      pack,
    );

    // 1. Unscoped self-corrode 3 downside makes `uni_stone_step` lethal in real step() -> coach excludes it
    const corrodeFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [stoneStepUnit, safeBench],
      relics: [makeRelicInst(selfCorrode3Downside.id)],
      content: pack,
    });
    expect(
      step(corrodeFix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(0);
    const corrodeHint = resolveBossBattleTacticalHint(corrodeFix.state, corrodeFix.vm, pack);
    expect(corrodeHint!.highlightAction).toBeNull();
    expect(corrodeHint!.text).not.toContain('残阶稳步');

    // 2. Combined on_hit heal_hp_bp (+8 HP) + self-corrode 4 (+9 DoT): 15+8-9-20 = -6 -> FAINT in real step()!
    const bellOnlyUnit = makeUnit(
      'seal_stele',
      'ally_1c_bell',
      'front',
      { hp: 15, maxHp: 100, shield: 0, spd: 30, skillIds: ['echo_bell'] },
      pack,
    );
    const comboFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [bellOnlyUnit, safeBench],
      relics: [makeRelicInst(healPlusCorrodeRelic.id)],
      content: pack,
    });
    expect(
      step(comboFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(0);
    const comboHint = resolveBossBattleTacticalHint(comboFix.state, comboFix.vm, pack);
    expect(comboHint!.highlightAction).toBeNull();
    expect(comboHint!.text).not.toContain('檐下风铃');

    // 3. oncePerBattle gating: unconsumed -> lethal (excluded); consumed (`relic:...:1`) -> survives (recommended)!
    const onceArmedFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [stoneStepUnit, safeBench],
      relics: [makeRelicInst(onceSelfCorrodeRelic.id)],
      triggeredOnceKeys: [],
      content: pack,
    });
    expect(
      step(onceArmedFix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(0);
    expect(
      resolveBossBattleTacticalHint(onceArmedFix.state, onceArmedFix.vm, pack)!.highlightAction,
    ).toBeNull();

    const onceConsumedFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [stoneStepUnit, safeBench],
      relics: [makeRelicInst(onceSelfCorrodeRelic.id)],
      triggeredOnceKeys: [`relic:${onceSelfCorrodeRelic.id}:1`],
      content: pack,
    });
    expect(
      step(onceConsumedFix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack).party.members[0]!.hp,
    ).toBe(3);
    const onceConsumedHint = resolveBossBattleTacticalHint(
      onceConsumedFix.state,
      onceConsumedFix.vm,
      pack,
    );
    expect(onceConsumedHint!.highlightAction).toBe('skill1');
    expect(onceConsumedHint!.text).toContain('残阶稳步');

    // 4. clanFilter mismatch (`corrode` vs `seal`), elementFilter mismatch (`water` vs `earth`),
    //    and scoped `triggerStatusId: 'corrode'` do NOT trigger -> survives -> coach recommends `uni_stone_step`!
    for (const nonMatchingRelic of [
      clanFilteredCorrodeRelic,
      elemFilteredCorrodeRelic,
      scopedTriggerCorrodeRelic,
    ]) {
      const fix = buildBossFixture({
        bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
        party: [stoneStepUnit, safeBench],
        relics: [makeRelicInst(nonMatchingRelic.id)],
        content: pack,
      });
      expect(
        step(fix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack).party.members[0]!.hp,
      ).toBe(3);
      const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, pack);
      expect(hint!.highlightAction).toBe('skill1');
      expect(hint!.text).toContain('残阶稳步');
    }
  });
});

describe('[R152-2][P1] Wave R146 on_hit Proxy guards & SKILL_LOOKUP_CACHE/RELIC_LOOKUP_CACHE freshness', () => {
  it('[2A] guards triggeredOnceKeys, relicSynergyMode, relic.effects/downside/op/synergyTags against revoked/throwing Proxies & 5e7 sparse arrays', () => {
    const onceHealRelic: RelicDef = {
      id: 'r152_2a_once_heal',
      name: '首击甘露',
      description: '首击回血20%',
      category: 'combat',
      rarity: 'common',
      synergyTags: ['sustain'],
      upsideSummary: '首击回血20%',
      downsideSummary: '无',
      effects: [
        { hook: 'on_hit', oncePerBattle: true, op: { op: 'heal_hp_bp', target: 'self', value: 2000 } },
      ],
    };
    const sustainRelicB: RelicDef = {
      id: 'r152_2a_sustain_b',
      name: '清露佩',
      description: '生息遗物',
      category: 'combat',
      rarity: 'common',
      synergyTags: ['sustain'],
      upsideSummary: '无',
      downsideSummary: '无',
      effects: [],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, onceHealRelic, sustainRelicB],
    };
    const safeBench = makeUnit('corrode_moss', 'ally_2a_bench', 'back', { hp: 140, maxHp: 140 }, pack);
    const activeBell = makeUnit(
      'seal_stele',
      'ally_2a_bell',
      'front',
      { hp: 18, maxHp: 100, shield: 0, spd: 30, skillIds: ['echo_bell'] },
      pack,
    );
    const activeStone = makeUnit(
      'seal_stele',
      'ally_2a_stone',
      'front',
      { hp: 15, maxHp: 100, shield: 0, spd: 30, skillIds: ['echo_bell', 'uni_stone_step'] },
      pack,
    );

    const baseBellFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeBell, safeBench],
      relics: [makeRelicInst(onceHealRelic.id), makeRelicInst(sustainRelicB.id)],
      relicSynergyMode: true,
      content: pack,
    });

    // 1. Throwing getter on state.battle.triggeredOnceKeys -> no throw & does NOT fabricate oncePerBattle heal
    const throwingKeysBattle = { ...baseBellFix.state.battle! };
    Object.defineProperty(throwingKeysBattle, 'triggeredOnceKeys', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom:triggeredOnceKeys');
      },
    });
    let h1: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      h1 = resolveBossBattleTacticalHint(
        { ...baseBellFix.state, battle: throwingKeysBattle },
        baseBellFix.vm,
        pack,
      );
    }).not.toThrow();
    expect(h1).not.toBeNull();
    expect(h1!.highlightAction).toBeNull();

    // 2. Revoked Proxy as state.battle.triggeredOnceKeys -> no throw & fails closed on oncePerBattle upside
    const revokedKeys = Proxy.revocable<string[]>([], {});
    revokedKeys.revoke();
    const noSynergyBellFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeBell, safeBench],
      relics: [makeRelicInst(onceHealRelic.id)],
      relicSynergyMode: false,
      content: pack,
    });
    let h2: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      h2 = resolveBossBattleTacticalHint(
        {
          ...noSynergyBellFix.state,
          battle: { ...noSynergyBellFix.state.battle!, triggeredOnceKeys: revokedKeys.proxy },
        },
        noSynergyBellFix.vm,
        pack,
      );
    }).not.toThrow();
    expect(h2).not.toBeNull();
    expect(h2!.highlightAction).toBeNull();

    // 3. Throwing getter on state.relicSynergyMode -> no throw & does NOT fabricate Sustain 2pc healing!
    const sustainOnlyFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeBell, safeBench],
      relics: [
        makeRelicInst(sustainRelicB.id),
        makeRelicInst('relic_moss_gourd'),
      ],
      relicSynergyMode: true,
      content: pack,
    });
    const throwingSynergyState = { ...sustainOnlyFix.state };
    Object.defineProperty(throwingSynergyState, 'relicSynergyMode', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom:relicSynergyMode');
      },
    });
    let h3: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      h3 = resolveBossBattleTacticalHint(throwingSynergyState, sustainOnlyFix.vm, pack);
    }).not.toThrow();
    expect(h3).not.toBeNull();
    expect(h3!.highlightAction).toBeNull();

    // 4. Revoked Proxy on relic.effects, relic.effects[0], relic.effects[0].op, relic.downside, relic.synergyTags
    const stoneBaseFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeStone, safeBench],
      relics: [makeRelicInst('r152_2a_hostile')],
      relicSynergyMode: true,
      content: pack,
    });
    const revEffs = Proxy.revocable<RelicDef['effects'][number][]>([], {});
    revEffs.revoke();
    const revTrig = Proxy.revocable<RelicDef['effects'][number]>(
      { hook: 'on_hit', op: { op: 'drain_hp_bp', target: 'self', value: 500 } },
      {},
    );
    revTrig.revoke();
    const revOp = Proxy.revocable<RelicDef['effects'][number]['op']>(
      { op: 'drain_hp_bp', target: 'self', value: 500 },
      {},
    );
    revOp.revoke();
    const revTags = Proxy.revocable<RelicDef['synergyTags'][number][]>(['sustain'], {});
    revTags.revoke();

    const hostileRelics: RelicDef[] = [
      { ...sustainRelicB, id: 'r152_2a_hostile', effects: revEffs.proxy },
      { ...sustainRelicB, id: 'r152_2a_hostile', effects: [revTrig.proxy] },
      {
        ...sustainRelicB,
        id: 'r152_2a_hostile',
        effects: [{ hook: 'on_hit', op: revOp.proxy }],
      },
      { ...sustainRelicB, id: 'r152_2a_hostile', effects: [], downside: revTrig.proxy },
      {
        ...sustainRelicB,
        id: 'r152_2a_hostile',
        effects: [],
        downside: { hook: 'on_hit', op: revOp.proxy },
      },
      { ...sustainRelicB, id: 'r152_2a_hostile', effects: [], synergyTags: revTags.proxy },
    ];
    for (const hostileRelic of hostileRelics) {
      const hostilePack: ContentPack = {
        ...pack,
        relics: [...CONTENT_PACK.relics, hostileRelic],
      };
      let res: ReturnType<typeof resolveBossBattleTacticalHint> = null;
      expect(() => {
        res = resolveBossBattleTacticalHint(stoneBaseFix.state, stoneBaseFix.vm, hostilePack);
      }).not.toThrow();
      expect(res).not.toBeNull();
      // For hostile effects/downside/op Proxies, fail closed (do not recommend hitting skill blindly!)
      if (hostileRelic.synergyTags !== revTags.proxy) {
        expect(res!.highlightAction).toBeNull();
      }
    }

    // 5. 5e7 sparse arrays on relic.effects, relic.synergyTags, and battle.triggeredOnceKeys -> 0 reads >= 64 & < 20ms
    const sparseEffects = createCappedSparseArrayProxy<RelicDef['effects'][number]>(5e7, 64, [
      [100, { hook: 'on_hit', op: { op: 'drain_hp_bp', target: 'self', value: 500 } }],
    ]);
    const sparseTags = createCappedSparseArrayProxy<RelicDef['synergyTags'][number]>(5e7, 64, [
      [100, 'sustain'],
    ]);
    const sparseKeys = createCappedSparseArrayProxy<string>(5e7, 64, [
      [100, `relic:${onceHealRelic.id}:0`],
    ]);
    const sparseRelic: RelicDef = {
      ...sustainRelicB,
      id: 'r152_2a_sparse',
      effects: sparseEffects.array,
      synergyTags: sparseTags.array,
    };
    const sparsePack: ContentPack = {
      ...pack,
      relics: [...CONTENT_PACK.relics, sparseRelic],
    };
    // Build VM with normal pack so we benchmark strictly sceneHelpers (not liveAdapter) against 5e7 sparse arrays!
    const sparseFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [activeStone, safeBench],
      relics: [makeRelicInst(sparseRelic.id)],
      relicSynergyMode: true,
      content: pack,
    });
    const t0 = performance.now();
    expect(() => {
      resolveBossBattleTacticalHint(
        {
          ...sparseFix.state,
          battle: { ...sparseFix.state.battle!, triggeredOnceKeys: sparseKeys.array },
        },
        sparseFix.vm,
        sparsePack,
      );
    }).not.toThrow();
    expect(performance.now() - t0).toBeLessThan(20);
    expect(sparseEffects.getReadsAtOrAboveCap()).toBe(0);
    expect(sparseTags.getReadsAtOrAboveCap()).toBe(0);
    expect(sparseKeys.getReadsAtOrAboveCap()).toBe(0);
  });

  it('[2B] SKILL_LOOKUP_CACHE and RELIC_LOOKUP_CACHE never serve stale entries on mutated ContentPack, guard revoked Proxies, skip freeze on 5e7 sparse, and keep CONTENT_PACK 0-Map O(1)', () => {
    // 1. Mutable content.skills: push, replace, entry mutation (id & effects), and property reassignment
    const mutableSkills: SkillDef[] = [...CONTENT_PACK.skills];
    const mutableSkillContent: { skills: SkillDef[]; relics: RelicDef[] } & Omit<
      ContentPack,
      'skills' | 'relics'
    > = {
      ...CONTENT_PACK,
      skills: mutableSkills,
      relics: [...CONTENT_PACK.relics],
    };
    const probeUnit = makeUnit('echo_eave', 'ally_2b_sk', 'front', {
      skillIds: ['r152_2b_dyn_weak'],
    });
    expect(unitHasWeaknessSkill(probeUnit, mutableSkillContent)).toBe(false);

    // 1a. Push new weakness skill into SAME mutable array -> MUST see immediately!
    const dynWeakSkill: SkillDef = {
      id: 'r152_2b_dyn_weak',
      name: '动态破绽',
      description: '施加虚弱',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      weaknessStacks: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
    };
    mutableSkills.push(dynWeakSkill);
    expect(unitHasWeaknessSkill(probeUnit, mutableSkillContent)).toBe(true);

    // 1b. Replace element in-place -> MUST reflect immediately!
    const lastIdx = mutableSkills.length - 1;
    mutableSkills[lastIdx] = {
      ...dynWeakSkill,
      effect: 'damage',
      weaknessStacks: 0,
      effects: [{ kind: 'damage', power: 10 }],
    };
    expect(unitHasWeaknessSkill(probeUnit, mutableSkillContent)).toBe(false);

    // 1c. Mutate entry.effects on mutable entry inside frozen array -> MUST NOT cache stale id/effects!
    const mutableEntrySkill: SkillDef = {
      ...dynWeakSkill,
      id: 'r152_2b_entry_mut',
      effect: 'damage',
      weaknessStacks: 0,
      effects: [{ kind: 'damage', power: 10 }],
    };
    const frozenWithMutableSkill = Object.freeze([mutableEntrySkill]);
    const entryMutPack: ContentPack = { ...CONTENT_PACK, skills: frozenWithMutableSkill };
    const entryMutUnit = makeUnit('echo_eave', 'ally_2b_em', 'front', {
      skillIds: ['r152_2b_entry_mut_renamed'],
    });
    expect(unitHasWeaknessSkill(entryMutUnit, entryMutPack)).toBe(false);
    (mutableEntrySkill as { id: string }).id = 'r152_2b_entry_mut_renamed';
    (mutableEntrySkill as { effects: SkillDef['effects'] }).effects = [
      { kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' },
    ];
    expect(unitHasWeaknessSkill(entryMutUnit, entryMutPack)).toBe(true);

    // 1d. Reassigning content.skills to a different frozen array -> MUST miss old cache!
    const frozenSkillsA = Object.freeze([
      Object.freeze({
        ...dynWeakSkill,
        id: 'r152_2b_reassign',
        effect: 'damage' as const,
        weaknessStacks: 0,
        effects: Object.freeze([Object.freeze({ kind: 'damage' as const, power: 10 })]),
      }),
    ]);
    const frozenSkillsB = Object.freeze([
      Object.freeze({
        ...dynWeakSkill,
        id: 'r152_2b_reassign',
        effect: 'apply_weakness' as const,
        weaknessStacks: 1,
        effects: Object.freeze([
          Object.freeze({
            kind: 'apply_status' as const,
            statusId: 'weakness' as const,
            stacks: 1,
            target: 'target' as const,
          }),
        ]),
      }),
    ]);
    const reassignPack: { skills: readonly SkillDef[] } & Omit<ContentPack, 'skills'> = {
      ...CONTENT_PACK,
      skills: frozenSkillsA,
    };
    const reassignUnit = makeUnit('echo_eave', 'ally_2b_ra', 'front', {
      skillIds: ['r152_2b_reassign'],
    });
    expect(unitHasWeaknessSkill(reassignUnit, reassignPack)).toBe(false);
    reassignPack.skills = frozenSkillsB;
    expect(unitHasWeaknessSkill(reassignUnit, reassignPack)).toBe(true);

    // 1e. Frozen array with non-configurable dynamic getter on skill.id -> MUST NOT cache stale id!
    let skIdFlip = false;
    const dynIdSkill = { ...dynWeakSkill };
    Object.defineProperty(dynIdSkill, 'id', {
      enumerable: true,
      configurable: false,
      get() {
        return skIdFlip ? 'r152_2b_dyn_b' : 'r152_2b_dyn_a';
      },
    });
    Object.freeze(dynIdSkill);
    const dynIdSkillPack: ContentPack = {
      ...CONTENT_PACK,
      skills: Object.freeze([dynIdSkill]),
    };
    expect(
      unitHasWeaknessSkill(
        makeUnit('echo_eave', 'ally_2b_da', 'front', { skillIds: ['r152_2b_dyn_a'] }),
        dynIdSkillPack,
      ),
    ).toBe(true);
    skIdFlip = true;
    expect(
      unitHasWeaknessSkill(
        makeUnit('echo_eave', 'ally_2b_db', 'front', { skillIds: ['r152_2b_dyn_b'] }),
        dynIdSkillPack,
      ),
    ).toBe(true);

    // 2. Mutable content.relics: push lethal drain relic in-place -> MUST immediately exclude lethal skill!
    const mutableRelics: RelicDef[] = [...CONTENT_PACK.relics];
    const mutableRelicPack: { relics: RelicDef[] } & Omit<ContentPack, 'relics'> = {
      ...CONTENT_PACK,
      relics: mutableRelics,
    };
    const safeBench = makeUnit('corrode_moss', 'ally_2b_bench', 'back', { hp: 140, maxHp: 140 });
    const stoneUnit = makeUnit('seal_stele', 'ally_2b_stone', 'front', {
      hp: 15,
      maxHp: 100,
      shield: 0,
      spd: 30,
      skillIds: ['echo_bell', 'uni_stone_step'],
    });
    const mutRelicFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [stoneUnit, safeBench],
      relics: [makeRelicInst('r152_2b_mut_drain')],
      content: mutableRelicPack,
    });
    // Before pushing relic def -> survives (15 + 8 > 20) -> recommends `uni_stone_step`
    expect(
      resolveBossBattleTacticalHint(mutRelicFix.state, mutRelicFix.vm, mutableRelicPack)!.highlightAction,
    ).toBe('skill1');
    // Push lethal self-corrode relic into SAME mutable array -> MUST immediately exclude `uni_stone_step`!
    mutableRelics.push({
      id: 'r152_2b_mut_drain',
      name: '热更蚀契',
      description: '命中自蚀3层',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '命中自蚀3层',
      effects: [],
      downside: {
        hook: 'on_hit',
        op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
      },
    });
    expect(
      resolveBossBattleTacticalHint(mutRelicFix.state, mutRelicFix.vm, mutableRelicPack)!.highlightAction,
    ).toBeNull();

    // 2b. Reassigning content.relics to a new frozen array -> MUST miss old cache!
    const frozenRelicsEmpty = Object.freeze([]);
    const frozenRelicsLethal = Object.freeze([
      Object.freeze({
        id: 'r152_2b_mut_drain',
        name: '换表蚀契',
        description: '命中自蚀3层',
        category: 'combat' as const,
        rarity: 'common' as const,
        synergyTags: Object.freeze([]),
        upsideSummary: '无',
        downsideSummary: '命中自蚀3层',
        effects: Object.freeze([]),
        downside: Object.freeze({
          hook: 'on_hit' as const,
          op: Object.freeze({
            op: 'apply_status' as const,
            target: 'self' as const,
            statusId: 'corrode' as const,
            stacks: 3,
            duration: 3,
          }),
        }),
      }),
    ]);
    const reassignRelicPack: { relics: readonly RelicDef[] } & Omit<ContentPack, 'relics'> = {
      ...CONTENT_PACK,
      relics: frozenRelicsEmpty,
    };
    expect(
      resolveBossBattleTacticalHint(mutRelicFix.state, mutRelicFix.vm, reassignRelicPack)!.highlightAction,
    ).toBe('skill1');
    reassignRelicPack.relics = frozenRelicsLethal;
    expect(
      resolveBossBattleTacticalHint(mutRelicFix.state, mutRelicFix.vm, reassignRelicPack)!.highlightAction,
    ).toBeNull();

    // 3. Post-hit revoked content.skills & content.relics Proxies wrapping deep-frozen CONTENT_PACK arrays -> MUST NOT serve stale cache!
    const revSkillsProxy = Proxy.revocable(CONTENT_PACK.skills, {});
    const revSkillsPack: ContentPack = { ...CONTENT_PACK, skills: revSkillsProxy.proxy };
    // Use `echo_clash` (real CONTENT_PACK weakness skill, NOT hardcoded `'probe_weakness'` fallback!)
    const weakUnit = makeUnit('echo_eave', 'ally_2b_rev_sk', 'front', {
      skillIds: ['echo_clash'],
    });
    expect(unitHasWeaknessSkill(weakUnit, revSkillsPack)).toBe(true);
    revSkillsProxy.revoke();
    expect(unitHasWeaknessSkill(weakUnit, revSkillsPack)).toBe(false);

    const revRelicsProxy = Proxy.revocable(frozenRelicsLethal, {});
    const revRelicsPack: ContentPack = { ...CONTENT_PACK, relics: revRelicsProxy.proxy };
    // Before revoke: lethal relic blocks `uni_stone_step`
    expect(
      resolveBossBattleTacticalHint(mutRelicFix.state, mutRelicFix.vm, revRelicsPack)!.highlightAction,
    ).toBeNull();
    // After revoke: MUST NOT throw AND MUST fail closed (not serve stale cache or blindly recommend!)
    revRelicsProxy.revoke();
    expect(() => {
      const h = resolveBossBattleTacticalHint(mutRelicFix.state, mutRelicFix.vm, revRelicsPack);
      expect(h!.highlightAction).toBeNull();
    }).not.toThrow();

    // 3b. Revoked top-level `content` Proxy & post-hit revoked SkillDef element Proxy inside frozen array -> 0 throws!
    const revContent = Proxy.revocable(CONTENT_PACK, {});
    revContent.revoke();
    expect(() => {
      resolveBossBattleTacticalHint(mutRelicFix.state, mutRelicFix.vm, revContent.proxy);
    }).not.toThrow();

    const revSkillElem = Proxy.revocable(
      Object.freeze({ ...CONTENT_PACK.skills.find((s) => s.id === 'echo_clash')! }),
      {},
    );
    const frozenWithRevElemPack: ContentPack = {
      ...CONTENT_PACK,
      skills: Object.freeze([revSkillElem.proxy]),
    };
    expect(unitHasWeaknessSkill(weakUnit, frozenWithRevElemPack)).toBe(true);
    revSkillElem.revoke();
    expect(() => unitHasWeaknessSkill(weakUnit, frozenWithRevElemPack)).not.toThrow();
    expect(unitHasWeaknessSkill(weakUnit, frozenWithRevElemPack)).toBe(false);

    // 4. 5e7 sparse skills & relics arrays MUST short-circuit length check BEFORE Object.isFrozen (0 ownKeys calls!)
    const sparseSkills = createCappedSparseArrayProxy<SkillDef>(5e7, 512, [
      [0, CONTENT_PACK.skills.find((s) => s.id === 'echo_clash')!],
    ]);
    const sparseRelics = createCappedSparseArrayProxy<RelicDef>(5e7, 512, [
      [0, CONTENT_PACK.relics[0]!],
    ]);
    const tSparse = performance.now();
    expect(
      unitHasWeaknessSkill(weakUnit, { ...CONTENT_PACK, skills: sparseSkills.array }),
    ).toBe(true);
    expect(() => {
      resolveBossBattleTacticalHint(mutRelicFix.state, mutRelicFix.vm, {
        ...CONTENT_PACK,
        relics: sparseRelics.array,
      });
    }).not.toThrow();
    expect(performance.now() - tSparse).toBeLessThan(20);
    expect(sparseSkills.getReadsAtOrAboveCap()).toBe(0);
    expect(sparseSkills.getOwnKeysCalls()).toBe(0);
    expect(sparseRelics.getReadsAtOrAboveCap()).toBe(0);
    expect(sparseRelics.getOwnKeysCalls()).toBe(0);

    // 5. Deep-frozen CONTENT_PACK stays O(1) cached with 0 Map allocations after warm-up!
    const warmFix = buildBossFixture({
      bossStatuses: [],
      party: [
        makeUnit('echo_well', 'ally_2b_warm0', 'front', { hp: 140, maxHp: 140 }),
        makeUnit('corrode_moss', 'ally_2b_warm1', 'back', { hp: 140, maxHp: 140 }),
      ],
    });
    resolveBossBattleTacticalHint(warmFix.state, warmFix.vm, CONTENT_PACK);
    unitHasWeaknessSkill(weakUnit, CONTENT_PACK);

    const OriginalMap = globalThis.Map;
    let mapAllocations = 0;
    globalThis.Map = new Proxy(OriginalMap, {
      construct(target, argArray, newTarget) {
        mapAllocations += 1;
        return Reflect.construct(target, argArray, newTarget);
      },
    });
    try {
      expect(resolveBossBattleTacticalHint(warmFix.state, warmFix.vm, CONTENT_PACK)).toBeNull();
      expect(unitHasWeaknessSkill(weakUnit, CONTENT_PACK)).toBe(true);
    } finally {
      globalThis.Map = OriginalMap;
    }
    expect(mapAllocations).toBe(0);
  });
});

describe('Round-2 Audit [P1-1]..[P1-7] & [P2-1]..[P2-4] closure (813b2b90 R1 findings)', () => {
  it('[P1-1] applyActiveOnTurnEndPassives honors explicit pDef.chargeGain (both baseline alarm suppression and post-cast safe unlock)', () => {
    const p1Base: SkillDef = {
      id: 'r152_r2_p1_gain1',
      name: '回末蓄能一',
      clan: 'echo',
      element: 'water',
      trigger: 'on_turn_end',
      cost: { type: 'none', amount: 0 },
      chargeGain: 1,
      power: 0,
      target: 'enemy_active',
      effect: 'damage',
      description: '回末安抚并蓄能1',
      effects: [{ kind: 'calm_hostility', delta: 2 }],
    };
    const p2Shield: SkillDef = {
      id: 'r152_r2_p2_sh12',
      name: '回末护壁一',
      clan: 'seal',
      element: 'earth',
      trigger: 'on_turn_end',
      cost: { type: 'charge', amount: 1 },
      power: 0,
      target: 'self',
      effect: 'shield',
      description: '耗1能获12盾',
      effects: [{ kind: 'shield', power: 12 }],
    };
    const pack1: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, p1Base, p2Shield],
    };
    const unit1 = makeUnit(
      'echo_well',
      'ally_p11_a',
      'front',
      {
        hp: 15,
        maxHp: 120,
        charge: 0,
        maxCharge: 4,
        skillIds: ['echo_bell', p1Base.id, p2Shield.id],
      },
      pack1,
    );
    const fix1 = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 2 }],
      party: [unit1],
      content: pack1,
    });
    // Real step(): casting non-defensive basic skill still survives via p1.chargeGain -> p2 shield
    const stepped1 = step(fix1.state, { type: 'use_skill', skillIndex: 0 }, pack1);
    expect(stepped1.party.members[0]!.hp).toBe(5);
    // Baseline alarm MUST be suppressed because unit already survives via p1.chargeGain -> p2
    expect(resolveBossBattleTacticalHint(fix1.state, fix1.vm, pack1)).toBeNull();

    // Case 2: p1 needs charge 1 and gives chargeGain: 2, p2 needs charge 2 and grants +12 shield.
    const p1Need1Gain2: SkillDef = {
      ...p1Base,
      id: 'r152_r2_p1_need1_gain2',
      cost: { type: 'charge', amount: 1 },
      chargeGain: 2,
    };
    const p2Need2Shield: SkillDef = {
      ...p2Shield,
      id: 'r152_r2_p2_need2_sh12',
      cost: { type: 'charge', amount: 2 },
    };
    const pack2: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, p1Need1Gain2, p2Need2Shield],
    };
    const unit2 = makeUnit(
      'echo_well',
      'ally_p11_b',
      'front',
      {
        hp: 15,
        maxHp: 120,
        charge: 0,
        maxCharge: 4,
        skillIds: ['echo_bell', p1Need1Gain2.id, p2Need2Shield.id],
      },
      pack2,
    );
    const fix2 = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 2 }],
      party: [unit2],
      content: pack2,
    });
    const stepped2 = step(fix2.state, { type: 'use_skill', skillIndex: 0 }, pack2);
    expect(stepped2.party.members[0]!.hp).toBe(5);
    const hint2 = resolveBossBattleTacticalHint(fix2.state, fix2.vm, pack2);
    expect(hint2).not.toBeNull();
    expect(hint2!.highlightAction).toBe('skill0');
  });

  it('[P1-2] legacy effect: strip_shield (no effects array) sets skillHitsLivingFoe=true even at 0 Boss shield matching combat.ts:2589-2726', () => {
    const legacyStripSkill: SkillDef = {
      id: 'r152_r2_legacy_strip',
      name: '古法破甲',
      clan: 'echo',
      element: 'water',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 12,
      target: 'enemy_active',
      effect: 'strip_shield',
      description: '古法卸盾攻击',
    };
    const eotShieldPassive: SkillDef = {
      id: 'r152_r2_legacy_eot_sh12',
      name: '回末护壁二',
      clan: 'seal',
      element: 'earth',
      trigger: 'on_turn_end',
      cost: { type: 'charge', amount: 1 },
      power: 0,
      target: 'self',
      effect: 'shield',
      description: '耗1能获12盾',
      effects: [{ kind: 'shield', power: 12 }],
    };
    const selfCorrodeRelic: RelicDef = {
      id: 'r152_r2_relic_legacy_corrode3',
      name: '蚀反古符',
      rarity: 'common',
      category: 'combat',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '命中自蚀3层',
      description: '命中自蚀3层',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
        },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, legacyStripSkill, eotShieldPassive],
      relics: [...CONTENT_PACK.relics, selfCorrodeRelic],
    };
    const unit = makeUnit(
      'echo_well',
      'ally_p12',
      'front',
      {
        hp: 15,
        maxHp: 120,
        charge: 0,
        maxCharge: 4,
        skillIds: [legacyStripSkill.id, eotShieldPassive.id],
      },
      pack,
    );
    const fix = buildBossFixture({
      bossShield: 0,
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 2 }],
      party: [unit],
      relics: [
        { id: selfCorrodeRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      content: pack,
    });
    const stepped = step(fix.state, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(stepped.party.members[0]!.hp).toBe(0);
    const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, pack);
    expect(hint).not.toBeNull();
    expect(hint!.highlightAction).toBeNull();
  });

  it('[P1-3] buildSkillLookup uses FIRST-wins matching combat.ts:386 / passives.ts:218 (never recommends duplicate-ID lethal skill)', () => {
    const dupLethal: SkillDef = {
      id: 'r152_r2_dup_sk',
      name: '重名裂击',
      clan: 'echo',
      element: 'water',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 15,
      target: 'enemy_active',
      effect: 'damage',
      description: '无护盾攻击',
      effects: [{ kind: 'damage', power: 15 }],
    };
    const dupSafeShield: SkillDef = {
      id: 'r152_r2_dup_sk',
      name: '重名护壁',
      clan: 'seal',
      element: 'earth',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 20,
      target: 'self',
      effect: 'shield',
      description: '获得20护盾',
      effects: [{ kind: 'shield', power: 20 }],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [dupLethal, dupSafeShield, ...CONTENT_PACK.skills],
    };
    const unit = makeUnit(
      'echo_well',
      'ally_p13',
      'front',
      { hp: 15, maxHp: 120, skillIds: ['r152_r2_dup_sk'] },
      pack,
    );
    const fix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 2 }],
      party: [unit],
      content: pack,
    });
    const stepped = step(fix.state, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(stepped.party.members[0]!.hp).toBe(0);
    const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, pack);
    expect(hint).not.toBeNull();
    expect(hint!.highlightAction).toBeNull();
  });

  it('[P1-4] frozen skills array holding post-warmup revoked SkillDef Proxy does NOT crash resolveBossBattleTacticalHint', () => {
    const realCounterSkill = CONTENT_PACK.skills.find((s) => s.id === 'echo_clash')!;
    const revSk = Proxy.revocable(Object.freeze({ ...realCounterSkill }), {});
    const frozenPack: ContentPack = {
      ...CONTENT_PACK,
      skills: Object.freeze([revSk.proxy]),
    };
    const unit = makeUnit(
      'echo_well',
      'ally_p14',
      'front',
      { hp: 120, maxHp: 120, element: 'wood', skillIds: [realCounterSkill.id] },
      CONTENT_PACK,
    );
    // Warm up SKILL_LOOKUP_CACHE via unitHasWeaknessSkill
    expect(unitHasWeaknessSkill(unit, frozenPack)).toBe(true);
    // Build a charging Boss fixture requiring counter_element (triggers Priority 1 reader at sceneHelpers.ts:4548)
    const fix = buildBossFixture({
      bossHp: 200,
      bossShield: 0,
      party: [unit],
      content: CONTENT_PACK,
    });
    const chargingState: RunState = {
      ...fix.state,
      battle: {
        ...fix.state.battle!,
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: 'boss_r152_0',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: 'ult_kiln_flare',
            element: 'earth',
            targetRow: 'all',
            basePower: 30,
            pierceShield: false,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['counter_element'],
            backlashDamageBp: 1500,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const chargingVm = projectRunStateToViewModel(chargingState, { content: CONTENT_PACK });

    // Revoke SkillDef Proxy AFTER cache warm-up -> MUST NOT throw!
    revSk.revoke();
    expect(() => {
      resolveBossBattleTacticalHint(chargingState, chargingVm, frozenPack);
    }).not.toThrow();
  });

  it('[P1-5] computeOnHitHpRelicBpForCoach reads content.relics once and fails closed on throwing relics.length or pre-revoked RelicDef Proxy', () => {
    const stoneUnit = makeUnit('seal_stele', 'ally_p15', 'front', {
      hp: 15,
      maxHp: 120,
      skillIds: ['uni_stone_step'],
    });
    const activeRelic: RelicInstance = {
      id: 'r152_r2_any_relic',
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    const fix = buildBossFixture({
      bossShield: 0,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 2 }],
      party: [stoneUnit],
      relics: [activeRelic],
    });

    // 5a. content.relics Proxy whose `.length` throws -> MUST fail closed (highlightAction === null)
    const throwLenRelics = new Proxy([] as RelicDef[], {
      get(target, prop, receiver) {
        if (prop === 'length') throw new Error('boom:relics.length');
        return Reflect.get(target, prop, receiver);
      },
    });
    const hLen = resolveBossBattleTacticalHint(fix.state, fix.vm, {
      ...CONTENT_PACK,
      relics: throwLenRelics,
    });
    expect(hLen).not.toBeNull();
    expect(hLen!.highlightAction).toBeNull();

    // 5b. content.relics getter returning [] on 1st read and throwing on 2nd read -> single-read (rReads <= 1) & safe
    let rReads = 0;
    const toctouPack = Object.create(CONTENT_PACK) as ContentPack;
    Object.defineProperty(toctouPack, 'relics', {
      enumerable: true,
      get() {
        rReads += 1;
        if (rReads >= 2) throw new Error('boom:second-relics-read');
        return [];
      },
    });
    expect(() => resolveBossBattleTacticalHint(fix.state, fix.vm, toctouPack)).not.toThrow();
    expect(rReads).toBe(1);

    // 5c. Pre-revoked RelicDef Proxy inside content.relics -> MUST fail closed (highlightAction === null)
    const preRevRelic = Proxy.revocable({ ...CONTENT_PACK.relics[0]! }, {});
    preRevRelic.revoke();
    const hPreRev = resolveBossBattleTacticalHint(fix.state, fix.vm, {
      ...CONTENT_PACK,
      relics: [preRevRelic.proxy],
    });
    expect(hPreRev).not.toBeNull();
    expect(hPreRev!.highlightAction).toBeNull();
  });

  it('[P1-6] computeSelfHpCostDeltaBpForCoach fails closed on revoked triggeredOnceKeys & throwing relic.effects (never fabricates consumed discount)', () => {
    const hpCostShieldSkill: SkillDef = {
      id: 'r152_r2_hp20_shield15',
      name: '燃血护壁',
      clan: 'ember',
      element: 'fire',
      trigger: 'active',
      cost: { type: 'hp_pct', amount: 2000 },
      power: 0,
      target: 'self',
      effect: 'shield',
      description: '耗20%血获15盾',
      effects: [{ kind: 'shield', power: 15 }],
    };
    const onceDiscountRelic: RelicDef = {
      id: 'r152_r2_once_hp_discount',
      name: '一次性减血契',
      rarity: 'common',
      category: 'combat',
      synergyTags: [],
      upsideSummary: '首回合减半自伤耗血',
      downsideSummary: '无',
      description: '首回合减半自伤耗血',
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          op: { op: 'modify_self_hp_cost_bp', value: -5000 },
        },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, hpCostShieldSkill],
      relics: [...CONTENT_PACK.relics, onceDiscountRelic],
    };
    const unit = makeUnit(
      'ember_kiln',
      'ally_p16',
      'front',
      { hp: 15, maxHp: 100, skillIds: [hpCostShieldSkill.id] },
      pack,
    );
    // In real step() once the oncePerBattle discount is consumed, rawCost = 20 >= hp 15 -> action_ignored
    const consumedFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 19, duration: 2 }],
      party: [unit],
      relics: [
        { id: onceDiscountRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      triggeredOnceKeys: [`relic:${onceDiscountRelic.id}:0`],
      content: pack,
    });
    const stepped = step(consumedFix.state, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(stepped.lastEvents.some((e) => e.type === 'action_ignored')).toBe(true);

    // Revoked triggeredOnceKeys Proxy MUST fail closed (NOT fabricate the -5000bp discount!)
    const revOnce = Proxy.revocable([] as string[], {});
    revOnce.revoke();
    const hostileState: RunState = {
      ...consumedFix.state,
      battle: { ...consumedFix.state.battle!, triggeredOnceKeys: revOnce.proxy },
    };
    const hintRev = resolveBossBattleTacticalHint(hostileState, consumedFix.vm, pack);
    expect(hintRev).not.toBeNull();
    expect(hintRev!.highlightAction).toBeNull();

    // Throwing relic.effects on a +bp penalty relic MUST ALSO fail closed!
    const throwingRelic: RelicDef = {
      id: 'r152_r2_throw_relic_effects',
      name: '坏损加耗符',
      rarity: 'common',
      category: 'combat',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '异常遗物',
      description: '异常遗物',
      get effects(): RelicDef['effects'] {
        throw new Error('boom:relic.effects');
      },
    };
    const unitSafeWithoutPenalty = makeUnit(
      'ember_kiln',
      'ally_p16_b',
      'front',
      { hp: 25, maxHp: 100, skillIds: [hpCostShieldSkill.id] },
      pack,
    );
    const throwFix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 28, duration: 2 }],
      party: [unitSafeWithoutPenalty],
      relics: [
        { id: throwingRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      content: pack,
    });
    const hintThrow = resolveBossBattleTacticalHint(throwFix.state, throwFix.vm, {
      ...pack,
      relics: [...pack.relics, throwingRelic],
    });
    expect(hintThrow).not.toBeNull();
    expect(hintThrow!.highlightAction).toBeNull();
  });

  it('[P1-7] scoped triggerStatusId: corrode + target: self relic adds bonus self-corrode stacks even on target: self skills matching step()', () => {
    const selfCorrodeShieldSkill: SkillDef = {
      id: 'r152_r2_self_corrode_shield',
      name: '蚀壳凝壁',
      clan: 'corrode',
      element: 'water',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 0,
      target: 'self',
      effect: 'shield',
      description: '获10盾并自蚀1层',
      effects: [
        { kind: 'shield', power: 10 },
        { kind: 'apply_status', statusId: 'corrode', stacks: 1, target: 'self' },
      ],
    };
    const scopedSelfCorrodeRelic: RelicDef = {
      id: 'r152_r2_scoped_self_corrode3',
      name: '增蚀残印',
      rarity: 'common',
      category: 'combat',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '施加蚀时额外自蚀3层',
      description: '施加蚀时额外自蚀3层',
      effects: [
        {
          hook: 'on_hit',
          triggerStatusId: 'corrode',
          op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
        },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, selfCorrodeShieldSkill],
      relics: [...CONTENT_PACK.relics, scopedSelfCorrodeRelic],
    };
    const unit = makeUnit(
      'corrode_moss',
      'ally_p17',
      'front',
      { hp: 15, maxHp: 120, skillIds: [selfCorrodeShieldSkill.id] },
      pack,
    );
    const fix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 18, duration: 2 }],
      party: [unit],
      relics: [
        {
          id: scopedSelfCorrodeRelic.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      content: pack,
    });
    const stepped = step(fix.state, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(stepped.party.members[0]!.hp).toBe(0);
    const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, pack);
    expect(hint).not.toBeNull();
    expect(hint!.highlightAction).toBeNull();
  });

  it('[P2-1] symmetric passive defense scoring picks stronger shield skill (9 HP) over weak charge-gaining skill (1 HP) with real seal_rebound', () => {
    const strongCdShield: SkillDef = {
      id: 'r152_r2_strong_cd_sh10',
      name: '磐印厚壁',
      clan: 'seal',
      element: 'earth',
      trigger: 'active',
      cost: { type: 'cooldown', amount: 2 },
      chargeGain: 0,
      power: 0,
      target: 'self',
      effect: 'shield',
      description: '获10盾',
      effects: [{ kind: 'shield', power: 10 }],
    };
    const weakChargeShield: SkillDef = {
      id: 'r152_r2_weak_ch_sh2',
      name: '薄盾微蓄',
      clan: 'seal',
      element: 'earth',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 0,
      target: 'self',
      effect: 'shield',
      description: '获2盾',
      effects: [{ kind: 'shield', power: 2 }],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, strongCdShield, weakChargeShield],
    };
    const unit = makeUnit(
      'seal_stele',
      'ally_p21',
      'front',
      {
        hp: 20,
        maxHp: 140,
        charge: 0,
        maxCharge: 4,
        skillIds: [strongCdShield.id, weakChargeShield.id, 'seal_rebound'],
      },
      pack,
    );
    const fix = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 31, duration: 2 }],
      party: [unit],
      content: pack,
    });
    const step0 = step(fix.state, { type: 'use_skill', skillIndex: 0 }, pack);
    const step1 = step(fix.state, { type: 'use_skill', skillIndex: 1 }, pack);
    expect(step0.party.members[0]!.hp).toBe(9);
    expect(step1.party.members[0]!.hp).toBe(1);
    const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, pack);
    expect(hint).not.toBeNull();
    expect(hint!.highlightAction).toBe('skill0');
  });

  it('[P2-2] skillDefAppliesWeakness & buildFrozenIdLookup read properties strictly once (no TOCTOU multi-read or thrown-descriptor skip)', () => {
    let weakReads = 0;
    let effReads = 0;
    const toctouSkill: SkillDef = {
      id: 'r152_r2_toctou_weak',
      name: '单读测试技',
      clan: 'echo',
      element: 'water',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 10,
      target: 'enemy_active',
      effect: 'damage',
      description: '测试单读',
      get weaknessStacks(): number {
        weakReads += 1;
        return 0;
      },
      get effects(): SkillDef['effects'] {
        effReads += 1;
        return [
          { kind: 'damage', power: 10 },
          { kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' },
        ];
      },
    };
    const unit = makeUnit('echo_well', 'ally_p22', 'front', { skillIds: [toctouSkill.id] });
    expect(unitHasWeaknessSkill(unit, { ...CONTENT_PACK, skills: [toctouSkill] })).toBe(true);
    expect(weakReads).toBe(1);
    expect(effReads).toBe(1);

    // Frozen Proxy whose getOwnPropertyDescriptor throws on index 0 MUST fall back to element read instead of skipping index 0
    const weakDef = CONTENT_PACK.skills.find((s) => s.id === 'echo_clash')!;
    const throwingDescArr = new Proxy(Object.freeze([weakDef]), {
      getOwnPropertyDescriptor(target, prop) {
        if (prop === '0') {
          throw new Error('boom:gopd0');
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    const unit2 = makeUnit('echo_well', 'ally_p22_b', 'front', { skillIds: ['echo_clash'] });
    expect(unitHasWeaknessSkill(unit2, { ...CONTENT_PACK, skills: throwingDescArr })).toBe(true);
  });

  it('[P2-3] hasPositiveFoeShield fails closed on throwing foe.shield even when an on_hit downside relic is active', () => {
    const stripAndShieldSkill: SkillDef = {
      id: 'r152_r2_strip_and_shield8',
      name: '卸盾兼护',
      clan: 'seal',
      element: 'earth',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 0,
      target: 'enemy_active',
      effect: 'shield',
      description: '卸盾并获8盾',
      effects: [
        { kind: 'strip_shield', power: 10 },
        { kind: 'shield', power: 8 },
      ],
    };
    const selfCorrodeRelic: RelicDef = {
      id: 'r152_r2_p23_corrode3',
      name: '蚀反石印',
      rarity: 'common',
      category: 'combat',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '命中自蚀3层',
      description: '命中自蚀3层',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
        },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, stripAndShieldSkill],
      relics: [...CONTENT_PACK.relics, selfCorrodeRelic],
    };
    const unit = makeUnit(
      'seal_stele',
      'ally_p23',
      'front',
      { hp: 15, maxHp: 120, skillIds: [stripAndShieldSkill.id] },
      pack,
    );
    const fix = buildBossFixture({
      bossShield: 10,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 2 }],
      party: [unit],
      relics: [
        { id: selfCorrodeRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      content: pack,
    });
    const throwingBoss = new Proxy(fix.state.battle!.enemies[0]!, {
      get(target, prop, receiver) {
        if (prop === 'shield') {
          throw new Error('boom:boss.shield');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const hostileState: RunState = {
      ...fix.state,
      battle: { ...fix.state.battle!, enemies: [throwingBoss] },
    };
    const hint = resolveBossBattleTacticalHint(hostileState, fix.vm, pack);
    expect(hint).not.toBeNull();
    expect(hint!.highlightAction).toBeNull();
  });

  it('[P2-4] computeOnHitHpRelicBpForCoach avoids per-call array allocation and clears module scratch buffer cleanly across calls', () => {
    const onceCorrodeRelic: RelicDef = {
      id: 'r152_r2_p24_once_corrode3',
      name: '初蚀古印',
      rarity: 'common',
      category: 'combat',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '首击自蚀3层',
      description: '首击自蚀3层',
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
        },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, onceCorrodeRelic],
    };
    const unit = makeUnit(
      'seal_stele',
      'ally_p24',
      'front',
      { hp: 15, maxHp: 120, skillIds: ['uni_stone_step'] },
      pack,
    );
    const fix = buildBossFixture({
      bossShield: 0,
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 2 }],
      party: [unit],
      relics: [
        { id: onceCorrodeRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      content: pack,
    });
    // Call twice: both calls must block lethal skill (scratch buffer must not leak stale onceKey across calls!)
    expect(resolveBossBattleTacticalHint(fix.state, fix.vm, pack)!.highlightAction).toBeNull();
    expect(resolveBossBattleTacticalHint(fix.state, fix.vm, pack)!.highlightAction).toBeNull();

    // Verify no unconditional `const seenSelfCorrodeOnceKeys: string[] = [];` inside computeOnHitHpRelicBpForCoach
    const fs = require('node:fs') as typeof import('node:fs');
    const src = fs.readFileSync('src/scenes/sceneHelpers.ts', 'utf8');
    expect(src.includes('const seenSelfCorrodeOnceKeys: string[] = [];')).toBe(false);
  });

  it('[R2-P1-1] legacy apply_status (power > 0), buff_atk, and buff_def (no effects array) set skillHitsLivingFoe=true matching combat.ts:2470-2726', () => {
    const legacyApplyStatusHit: SkillDef = {
      id: 'r152_r3_legacy_apply_status_p12',
      name: '古法蚀击',
      clan: 'corrode',
      element: 'water',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 12,
      target: 'enemy_active',
      effect: 'apply_status',
      description: '古法带伤施加状态',
    };
    const legacyBuffAtk: SkillDef = {
      id: 'r152_r3_legacy_buff_atk_p0',
      name: '古法励刃',
      clan: 'ember',
      element: 'fire',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      power: 0,
      target: 'enemy_active',
      effect: 'buff_atk',
      description: '古法励刃攻击',
    };
    const eotShieldPassive: SkillDef = {
      id: 'r152_r3_eot_sh12',
      name: '回末护壁三',
      clan: 'seal',
      element: 'earth',
      trigger: 'on_turn_end',
      cost: { type: 'charge', amount: 1 },
      power: 0,
      target: 'self',
      effect: 'shield',
      description: '耗1能获12盾',
      effects: [{ kind: 'shield', power: 12 }],
    };
    const selfCorrodeRelic: RelicDef = {
      id: 'r152_r3_self_corrode3',
      name: '蚀反古契',
      rarity: 'common',
      category: 'combat',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '命中自蚀3层',
      description: '命中自蚀3层',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3, duration: 3 },
        },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, legacyApplyStatusHit, legacyBuffAtk, eotShieldPassive],
      relics: [...CONTENT_PACK.relics, selfCorrodeRelic],
    };

    for (const sk of [legacyApplyStatusHit, legacyBuffAtk]) {
      const unit = makeUnit(
        'echo_well',
        `ally_r2p11_${sk.id}`,
        'front',
        {
          hp: 15,
          maxHp: 120,
          charge: 0,
          maxCharge: 4,
          skillIds: [sk.id, eotShieldPassive.id],
        },
        pack,
      );
      const fix = buildBossFixture({
        bossShield: 0,
        bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 2 }],
        party: [unit],
        relics: [
          { id: selfCorrodeRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        content: pack,
      });
      const stepped = step(fix.state, { type: 'use_skill', skillIndex: 0 }, pack);
      expect(stepped.party.members[0]!.hp).toBe(0);
      const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, pack);
      expect(hint).not.toBeNull();
      expect(hint!.highlightAction).toBeNull();
    }
  });

  it('[R2-P2-1] explicit pDef.chargeGain uses getActiveMaxChargeSafe (statuses.ts:370 fallback 3) without clobbering curCharge on maxCharge <= 0 or NaN', () => {
    const p1Need1Gain2: SkillDef = {
      id: 'r152_r3_p1_need1_gain2',
      name: '回末蓄能甲',
      clan: 'echo',
      element: 'water',
      trigger: 'on_turn_end',
      cost: { type: 'charge', amount: 1 },
      chargeGain: 2,
      power: 0,
      target: 'enemy_active',
      effect: 'damage',
      description: '耗1能蓄2能',
      effects: [{ kind: 'calm_hostility', delta: 2 }],
    };
    const p1FreeGain1: SkillDef = {
      ...p1Need1Gain2,
      id: 'r152_r3_p1_free_gain1',
      cost: { type: 'none', amount: 0 },
      chargeGain: 1,
    };
    const p2Need2Shield: SkillDef = {
      id: 'r152_r3_p2_need2_sh12',
      name: '回末护壁甲',
      clan: 'seal',
      element: 'earth',
      trigger: 'on_turn_end',
      cost: { type: 'charge', amount: 2 },
      power: 0,
      target: 'self',
      effect: 'shield',
      description: '耗2能获12盾',
      effects: [{ kind: 'shield', power: 12 }],
    };
    const p2Need1Shield: SkillDef = {
      ...p2Need2Shield,
      id: 'r152_r3_p2_need1_sh12',
      cost: { type: 'charge', amount: 1 },
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, p1Need1Gain2, p1FreeGain1, p2Need2Shield, p2Need1Shield],
    };

    // Case 1: charge=0, maxCharge=0 -> step() repairs maxCharge to 3 -> echo_bell unlocks p1 -> p2 -> survives at 5 HP
    const u1 = makeUnit(
      'echo_well',
      'ally_r2p21_1',
      'front',
      { hp: 15, maxHp: 100, charge: 0, maxCharge: 0, skillIds: ['echo_bell', p1Need1Gain2.id, p2Need2Shield.id] },
      pack,
    );
    const fix1 = buildBossFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 2 }],
      party: [u1],
      content: pack,
    });
    expect(step(fix1.state, { type: 'use_skill', skillIndex: 0 }, pack).party.members[0]!.hp).toBe(5);
    expect(resolveBossBattleTacticalHint(fix1.state, fix1.vm, pack)!.highlightAction).toBe('skill0');

    // Case 2 & 3: charge=1, maxCharge=0 or NaN -> p1FreeGain1 must NOT clobber curCharge 1 -> 0 -> baseline alarm suppressed!
    for (const badMax of [0, Number.NaN]) {
      const u = makeUnit(
        'echo_well',
        `ally_r2p21_${String(badMax)}`,
        'front',
        { hp: 15, maxHp: 100, charge: 1, maxCharge: badMax, skillIds: ['echo_bell', p1FreeGain1.id, p2Need1Shield.id] },
        pack,
      );
      const fix = buildBossFixture({
        bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 2 }],
        party: [u],
        content: pack,
      });
      expect(step(fix.state, { type: 'use_skill', skillIndex: 0 }, pack).party.members[0]!.hp).toBe(5);
      expect(resolveBossBattleTacticalHint(fix.state, fix.vm, pack)).toBeNull();
    }
  });

  it('[Compat-R142/R61] signature-validated ContentPack lookup cache keeps 0 Map.set on unchanged mutable packs while invalidating sparse-delete, in-place id rename, and post-warmup revoked element Proxy', () => {
    const dynWeakSkill: SkillDef = {
      id: 'r152_compat_weak_a',
      name: '热更破绽',
      description: '施加虚弱',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      weaknessStacks: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
    };
    const revWeakElem = Proxy.revocable({ ...dynWeakSkill, id: 'r152_compat_rev_weak' }, {});
    const mutableSkills: SkillDef[] = [dynWeakSkill, revWeakElem.proxy];
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: mutableSkills,
    };
    const unitA = makeUnit('echo_eave', 'ally_compat_a', 'front', {
      skillIds: ['r152_compat_weak_a'],
    });
    const unitB = makeUnit('echo_eave', 'ally_compat_b', 'front', {
      skillIds: ['r152_compat_weak_b'],
    });
    const unitRev = makeUnit('echo_eave', 'ally_compat_rev', 'front', {
      skillIds: ['r152_compat_rev_weak'],
    });

    // Warm up mutable ContentPack signature cache
    expect(unitHasWeaknessSkill(unitA, pack)).toBe(true);
    expect(unitHasWeaknessSkill(unitRev, pack)).toBe(true);

    // Unchanged mutable pack -> cache hit with 0 Map.set
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      expect(unitHasWeaknessSkill(unitA, pack)).toBe(true);
      expect(mapSetSpy).not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }

    // In-place id rename -> MUST invalidate signature cache immediately
    (dynWeakSkill as { id: string }).id = 'r152_compat_weak_b';
    expect(unitHasWeaknessSkill(unitA, pack)).toBe(false);
    expect(unitHasWeaknessSkill(unitB, pack)).toBe(true);

    // Sparse delete on cached mutable array -> MUST invalidate immediately
    delete mutableSkills[0];
    expect(unitHasWeaknessSkill(unitB, pack)).toBe(false);

    // Post-warmup revoked element Proxy inside mutable array -> MUST fail closed without throwing
    revWeakElem.revoke();
    expect(() => unitHasWeaknessSkill(unitRev, pack)).not.toThrow();
    expect(unitHasWeaknessSkill(unitRev, pack)).toBe(false);
  });
});
