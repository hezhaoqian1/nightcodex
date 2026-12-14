import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import {
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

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

function findBattleState(seed = 20260711): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved)!;
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  const dirs: Array<{ dir: Direction; dx: number; dy: number }> = [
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
        if (state.phase === 'battle') {
          return state;
        }
      }
      break;
    }
    for (const { dir, dx, dy } of dirs) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      const key = `${nx},${ny}`;
      if (nx < 0 || ny < 0 || nx >= d.width || ny >= d.height || seen.has(key)) continue;
      const tile = d.tiles[ny * d.width + nx];
      if (tile === 'wall') continue;
      seen.add(key);
      q.push({ x: nx, y: ny, path: [...cur.path, dir] });
    }
  }
  throw new Error('Could not reach battle state for test setup');
}

describe('R139 Strict Audit 72c38519 Fixes (F1-F5)', () => {
  const baseBattle = findBattleState();
  const cleanCodex = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: CONTENT_PACK.species.length,
    globalBonusBp: 0,
  };

  it('[F1] Turn-1 back-snipe / [Tab] onboarding matches ExploreScene.hasAutoBackRowSnipeDivergence (uncastable [J], activeCastable with back-snipe [J], neutral [J] + castable back-snipe [K])', () => {
    const frontFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r139_f1_front',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      weakness: 0,
      statuses: [],
    });
    const backFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r139_f1_back',
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'back',
      hp: 110,
      maxHp: 110,
      weakness: 0,
      statuses: [],
    });

    const makeUntouched2FoeState = (
      lead: CreatureInstance,
      skillCooldowns: Record<string, number> = {},
    ): RunState => ({
      ...baseBattle,
      floor: 1,
      codex: cleanCodex,
      stats: { ...baseBattle.stats, battlesWon: 0, pactsAttempted: 0, pactsSucceeded: 0 },
      party: { ...baseBattle.party, activeIndex: 0, members: [lead] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [frontFoe, backFoe],
        pactTargetUid: frontFoe.uid,
        skillCooldowns,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2800,
          weakness: 0,
          conditionMet: true,
        },
      },
    });

    // F1(a1): [J] is uni_jade_bolt (enemy_back, charge cost 1) with charge: 0 -> uncastable -> MUST NOT claim 越排直击后排 or 锁前排
    const leadNoCharge = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r139_f1_lead_nocharge',
      row: 'front',
      hp: 120,
      maxHp: 120,
      charge: 0,
      maxCharge: 4,
      skillIds: ['uni_jade_bolt'],
    });
    const stateNoCharge = makeUntouched2FoeState(leadNoCharge);
    const vmNoCharge = projectRunStateToViewModel(stateNoCharge, { content: CONTENT_PACK });
    const hintNoCharge = resolveExploreOnboardingHint(
      stateNoCharge,
      vmNoCharge,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintNoCharge).not.toBeNull();
    expect(hintNoCharge!.text).not.toContain('越排直击后排');
    expect(hintNoCharge!.text).not.toContain('锁前排');

    // F1(a2): [J] is echo_bell on cooldown -> uncastable -> MUST NOT claim 越排直击后排 or 锁前排
    const leadOnCd = makeUnit(leadNoCharge, {
      uid: 'r139_f1_lead_cd',
      charge: 2,
      skillIds: ['echo_bell'],
    });
    const stateOnCd = makeUntouched2FoeState(leadOnCd, { [`${leadOnCd.uid}:echo_bell`]: 1 });
    const vmOnCd = projectRunStateToViewModel(stateOnCd, { content: CONTENT_PACK });
    const hintOnCd = resolveExploreOnboardingHint(stateOnCd, vmOnCd, 0, false, CONTENT_PACK);
    expect(hintOnCd?.text).not.toContain('越排直击后排');
    expect(hintOnCd?.text).not.toContain('锁前排');

    // F1(a3): [J] is echo_snap (requires 2 echo stacks on back foe) with 0 echo -> uncastable -> MUST NOT claim 越排直击后排 or 锁前排
    const leadNoEcho = makeUnit(leadNoCharge, {
      uid: 'r139_f1_lead_noecho',
      charge: 2,
      skillIds: ['echo_snap'],
    });
    const stateNoEcho = makeUntouched2FoeState(leadNoEcho);
    const vmNoEcho = projectRunStateToViewModel(stateNoEcho, { content: CONTENT_PACK });
    const hintNoEcho = resolveExploreOnboardingHint(stateNoEcho, vmNoEcho, 0, false, CONTENT_PACK);
    expect(hintNoEcho?.text).not.toContain('越排直击后排');
    expect(hintNoEcho?.text).not.toContain('锁前排');

    // F1(b): Real species kit ['echo_conch_call', 'echo_shell_hymn', 'echo_flood_chime']
    // [J] echo_conch_call is castable enemy_back, [K] echo_shell_hymn is castable activeCastable weakness ->
    // 1st [Tab] locks front foe, so activeCastable hint MUST NOT claim "双敌按 [Tab] 切目标"
    const leadConch = makeUnit(leadNoCharge, {
      uid: 'r139_f1_lead_conch',
      charge: 0,
      skillIds: ['echo_conch_call', 'echo_shell_hymn', 'echo_flood_chime'],
    });
    const stateConch = makeUntouched2FoeState(leadConch);
    const vmConch = projectRunStateToViewModel(stateConch, { content: CONTENT_PACK });
    const hintConch = resolveExploreOnboardingHint(stateConch, vmConch, 0, false, CONTENT_PACK);
    expect(hintConch?.text).not.toContain('双敌按 [Tab] 切目标');
    expect(hintConch?.text).toContain('锁前排');

    // F1(c): Real species kit ['echo_flute', 'uni_jade_bolt', 'echo_rustle'] with charge: 1
    // [J] echo_flute is neutral, [K] uni_jade_bolt is castable back-snipe ->
    // 1st [Tab] locks front foe, so hint MUST NOT claim 1-press "双敌按 [Tab] 切目标"
    const leadFlute = makeUnit(leadNoCharge, {
      uid: 'r139_f1_lead_flute',
      charge: 1,
      skillIds: ['echo_flute', 'uni_jade_bolt', 'echo_rustle'],
    });
    const stateFlute = makeUntouched2FoeState(leadFlute);
    const vmFlute = projectRunStateToViewModel(stateFlute, { content: CONTENT_PACK });
    const hintFlute = resolveExploreOnboardingHint(stateFlute, vmFlute, 0, false, CONTENT_PACK);
    expect(hintFlute?.text).not.toContain('双敌按 [Tab] 切目标');
    expect(hintFlute?.text).toContain('锁前排');
  });

  it('[F2a] collectEnemyIntentEffectTags does not leak frontAlly vulnerable/corrode onto backAlly on AoE apply_status + detonate_status (parity with real step())', () => {
    const aoeVulnEchoDetonate: SkillDef = {
      id: 'r139_f2a_aoe_vuln_det',
      name: '群脆弱爆回响',
      description: '全体叠易伤再引爆回响',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_all',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', target: 'enemy_all', statusId: 'vulnerable', stacks: 2 },
        { kind: 'apply_status', target: 'enemy_all', statusId: 'corrode', stacks: 1 },
        { kind: 'detonate_status', from: 'target', statusId: 'echo', powerPerStack: 25, consumeAll: true },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, aoeVulnEchoDetonate],
    };

    const frontAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r139_f2a_front',
      element: 'earth',
      row: 'front',
      hp: 300,
      maxHp: 300,
      def: 10,
      spd: 5,
      shield: 0,
      statuses: [
        { id: 'vulnerable', stacks: 3, duration: -1 },
        { id: 'corrode', stacks: 4, duration: -1 },
      ],
      skillIds: ['basic_strike'],
    });
    const backAlly = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r139_f2a_back',
      element: 'earth',
      row: 'back',
      hp: 300,
      maxHp: 300,
      def: 20,
      spd: 5,
      shield: 0,
      statuses: [{ id: 'echo', stacks: 4, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r139_f2a_foe',
      element: 'metal',
      row: 'front',
      hp: 300,
      maxHp: 300,
      atk: 40,
      def: 10,
      spd: 50,
      shield: 0,
      statuses: [],
      skillIds: [aoeVulnEchoDetonate.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [frontAlly, backAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: aoeVulnEchoDetonate.id,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 0,
          },
        ],
      },
    };

    const afterStep = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    // Measure exact detonate hit damage on backAlly (excluding separate end-of-turn corrode DoT)
    const backAttackEv = afterStep.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === backAlly.uid,
    );
    const realBackDmg =
      backAttackEv !== undefined && backAttackEv.type === 'attack_resolved'
        ? backAttackEv.damage
        : 0;
    expect(realBackDmg).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: pack });
    expect(vm.battle?.enemyIntents?.[0]?.estimatedDamage).toBe(realBackDmg);
  });

  it('[F2b] collectEnemyIntentEffectTags respects Boss phase HP floor on enemy hp_pct recoil before Ember missing-hp detonate (parity with real step())', () => {
    const bossHpPctDetonate: SkillDef = {
      id: 'r139_f2b_boss_hp_pct_det',
      name: '镇守燃血爆蚀',
      description: '扣血并引爆蚀层',
      element: 'fire',
      clan: 'ember',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'hp_pct', amount: 2000 },
      effects: [
        { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 2 },
        { kind: 'detonate_status', from: 'target', statusId: 'corrode', powerPerStack: 30, consumeAll: true },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, bossHpPctDetonate],
    };

    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r139_f2b_a0',
      element: 'earth',
      row: 'front',
      hp: 400,
      maxHp: 400,
      def: 10,
      spd: 5,
      shield: 0,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r139_f2b_boss',
      speciesId: 'ember_kiln',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 160,
      maxHp: 300,
      atk: 45,
      def: 10,
      spd: 60,
      shield: 0,
      statuses: [{ id: 'ember', stacks: 4, duration: -1 }],
      skillIds: [bossHpPctDetonate.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        pactTargetUid: boss.uid,
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: bossHpPctDetonate.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 0,
          },
        ],
      },
    };

    const afterStep = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const realDmg = ally0.hp - afterStep.party.members[0]!.hp;
    expect(realDmg).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: pack });
    expect(vm.battle?.enemyIntents?.[0]?.estimatedDamage).toBe(realDmg);
  });

  it('[F3] reads def.cost and cost.* at most once per evaluation across passives, projectUnitSkills, simulateSkillImpact on_break, and sceneHelpers', () => {
    // F3(a): Passive on_hit cost getter flips from none (read 1) to hp_pct 5000 (read 2)
    // Must read pDef.cost ONCE per evaluation and NEVER deduct unverified 50% HP recoil on switch forecast!
    let passiveCostReads = 0;
    const onHitFlipCostPassive: SkillDef = {
      id: 'r139_f3a_onhit_flip',
      name: '受击反震单读',
      description: '验证被动成本仅单读',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      get cost(): SkillDef['cost'] {
        passiveCostReads += 1;
        return passiveCostReads === 1
          ? { type: 'none', amount: 0 }
          : { type: 'hp_pct', amount: 5000 };
      },
      effects: [{ kind: 'damage', power: 10 }],
    };

    // F3(b): Active skill cost.amount returns 2 on reads 1-2 and NaN on read 3 (old code read cost.amount 3x!)
    let activeAmtReads = 0;
    const activeFlipAmtSkill: SkillDef = {
      id: 'r139_f3b_amt_flip',
      name: '三读充能测试',
      description: '验证 cost.amount 单读',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 20,
      cost: {
        type: 'charge',
        get amount(): number {
          activeAmtReads += 1;
          return activeAmtReads <= 2 ? 2 : Number.NaN;
        },
      },
      effects: [{ kind: 'damage', power: 20 }],
    };

    const enemyLiveHit: SkillDef = {
      id: 'r139_f3_enemy_hit',
      name: '普通撞击',
      description: '真意图伤害',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 25 }],
    };

    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, onHitFlipCostPassive, activeFlipAmtSkill, enemyLiveHit],
    };

    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r139_f3_a0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      def: 10,
      spd: 30,
      charge: 0,
      maxCharge: 4,
      skillIds: [activeFlipAmtSkill.id],
    });
    const ally1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r139_f3_a1',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      def: 10,
      spd: 30,
      charge: 0,
      maxCharge: 4,
      skillIds: ['basic_strike', onHitFlipCostPassive.id],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r139_f3_foe',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 20,
      def: 10,
      spd: 10,
      shield: 0,
      skillIds: [enemyLiveHit.id],
    });

    // Compute exact authentic live intent damage via real step() so simulateUnitSwitchIncoming takes the live owned-intent path
    const probeState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [makeUnit(ally0, { skillIds: ['basic_strike'] })] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: enemyLiveHit.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 1,
          },
        ],
      },
    };
    const afterProbe = step(probeState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const liveEnemyEv = afterProbe.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe.uid,
    );
    const exactLiveDmg =
      liveEnemyEv !== undefined && liveEnemyEv.type === 'attack_resolved' ? liveEnemyEv.damage : 0;
    expect(exactLiveDmg).toBeGreaterThan(0);

    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0, ally1] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        pactTargetUid: foe.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          conditionMet: false,
        },
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: enemyLiveHit.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: exactLiveDmg,
          },
        ],
      },
    };

    const vm = projectRunStateToViewModel(state, { content: pack });
    // F3(b): active skill with charge:0 and cost.amount=2 MUST remain uncastable (not silently free via 3rd read NaN!)
    expect(vm.battle?.activeSkills?.[0]?.castable).toBe(false);
    expect(vm.battle?.activeSkills?.[0]?.blockedReason).toContain('需充能 2');

    // F3(a): passive cost was read ONCE and did NOT suffer unverified 50% (100 HP) recoil on ally1!
    expect(passiveCostReads).toBe(1);
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedNetDamage).toBeLessThan(50);

    // F3(b2): on_break passive in simulateSkillImpact must read passiveDef.cost ONCE (no double-read via skillStacksConsumedByDetonateView)
    let onBreakCostReads = 0;
    const onBreakFlipPassive: SkillDef = {
      id: 'r139_f3b2_onbreak_flip',
      name: '破盾单读爆印',
      description: '破盾后单读成本并引爆印记',
      element: 'earth',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      get cost(): SkillDef['cost'] {
        onBreakCostReads += 1;
        return onBreakCostReads === 1
          ? { type: 'stacks', statusId: 'seal', from: 'target', amount: 1 }
          : (null as unknown as SkillDef['cost']);
      },
      effects: [
        { kind: 'detonate_status', statusId: 'seal', from: 'target', powerPerStack: 20, consumeAll: true },
      ],
    };
    const onBreakPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, onBreakFlipPassive],
    };
    const breakState: RunState = {
      ...state,
      party: {
        ...state.party,
        members: [
          makeUnit(ally0, {
            atk: 40,
            skillIds: ['basic_strike', onBreakFlipPassive.id],
          }),
        ],
      },
      battle: {
        ...state.battle!,
        enemies: [
          makeUnit(foe, {
            shield: 1,
            statuses: [{ id: 'seal', stacks: 1, duration: -1 }],
          }),
        ],
        enemyIntents: [],
      },
    };
    const breakVm = projectRunStateToViewModel(breakState, { content: onBreakPack });
    expect(onBreakCostReads).toBe(1);
    const summary = breakVm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    const dmgMatch = /约\s*(\d+)\s*伤/.exec(summary);
    expect(dmgMatch).not.toBeNull();
    // basic_strike alone deals ~17; with on_break seal detonate intact (not double-consumed), total damage is > 30!
    expect(Number(dmgMatch![1])).toBeGreaterThan(30);

    // F3(c): sceneHelpers isSlotCastableForBoss must read def.cost at most once when slot.castable === false
    let bossCostReads = 0;
    const bossStackSkill: SkillDef = {
      id: 'r139_f3c_boss_stack',
      name: '单读印记技',
      description: '测 sceneHelpers 单读',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 20,
      get cost(): SkillDef['cost'] {
        bossCostReads += 1;
        return { type: 'stacks', statusId: 'seal', from: 'target', amount: 1 };
      },
      effects: [{ kind: 'damage', power: 20 }],
    };
    const bossPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, bossStackSkill],
    };
    const bossUnit = makeUnit(foe, {
      uid: 'r139_f3c_boss',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 20,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
    });
    const addUnit = makeUnit(foe, {
      uid: 'r139_f3c_add',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'back',
      hp: 80,
      maxHp: 80,
      statuses: [],
    });
    const bossState: RunState = {
      ...state,
      party: {
        ...state.party,
        members: [makeUnit(ally0, { skillIds: [bossStackSkill.id] })],
      },
      battle: {
        ...state.battle!,
        isBoss: true,
        enemies: [bossUnit, addUnit],
        pactTargetUid: addUnit.uid,
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: bossUnit.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            basePower: 150,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['counter_element'],
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const bossVm = projectRunStateToViewModel(bossState, { content: bossPack });
    // Reset counter right before calling resolveBossBattleTacticalHint so we measure ONLY sceneHelpers reads!
    bossCostReads = 0;
    const hint = resolveBossBattleTacticalHint(bossState, bossVm, bossPack, true);
    expect(hint).not.toBeNull();
    // Previously isSlotCastableForBoss called readSkillCostSnapshot(def) once and then unitMeetsTargetStackCost(boss, def) a 2nd time!
    expect(bossCostReads).toBe(1);
  });

  it('[F4] computePactSetupHint preserves on_enter calm_hostility when bossInterruptedPreUlt overwrites simLivingEnemies with interruptSnap.livingEnemies', () => {
    const enterCalm20: SkillDef = {
      id: 'r139_f4_enter_calm20',
      name: '入场安抚',
      description: '入场降低全体敌兽20点敌意',
      element: 'water',
      trigger: 'on_enter',
      target: 'ally_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'calm_hostility', delta: -20 }],
    };
    const onHitChargeLock: SkillDef = {
      id: 'r139_f4_onhit_lock',
      name: '受击封能',
      description: '受击给全体敌兽+1封能',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'enemy_all', statusId: 'charge_lock', stacks: 1 }],
    };
    const activeWeak1: SkillDef = {
      id: 'r139_f4_active_weak1',
      name: '轻弱印',
      description: '给目标+1虚弱',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      weaknessStacks: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 }],
    };
    const addLiveHit: SkillDef = {
      id: 'r139_f4_add_hit',
      name: '护卫撞击',
      description: '真意图伤害',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 25 }],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, enterCalm20, onHitChargeLock, activeWeak1, addLiveHit],
    };

    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r139_f4_a0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      def: 15,
      spd: 20,
      skillIds: ['basic_strike'],
    });
    const ally1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r139_f4_a1',
      element: 'water',
      row: 'back',
      hp: 200,
      maxHp: 200,
      def: 15,
      spd: 20,
      skillIds: [activeWeak1.id, enterCalm20.id, onHitChargeLock.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r139_f4_boss',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 300,
      maxHp: 300,
      atk: 20,
      def: 15,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const fastAdd = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r139_f4_add',
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 20,
      def: 10,
      spd: 15,
      shield: 0,
      weakness: 0,
      statuses: [],
      skillIds: [addLiveHit.id],
    });

    // Compute exact authentic live intent damage for fastAdd -> ally0 via real step()
    const addProbeState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [fastAdd],
        enemyIntents: [
          {
            actorUid: fastAdd.uid,
            skillId: addLiveHit.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 1,
          },
        ],
      },
    };
    const afterAddProbe = step(addProbeState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const addHitEv = afterAddProbe.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === fastAdd.uid,
    );
    const exactAddDmg =
      addHitEv !== undefined && addHitEv.type === 'attack_resolved' ? addHitEv.damage : 0;
    expect(exactAddDmg).toBeGreaterThan(0);

    const state: RunState = {
      ...baseBattle,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0, ally1] },
      battle: {
        ...baseBattle.battle!,
        turn: 2,
        isBoss: true,
        enemies: [boss, fastAdd],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2000,
          weakness: 0,
          conditionMet: true,
        },
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            basePower: 140,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['charge_lock'],
            backlashDamageBp: 1000,
            backlashWeakness: 2,
            backlashVulnerable: 0,
          },
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'abyss_deluge',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 0,
          },
          {
            actorUid: fastAdd.uid,
            skillId: addLiveHit.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: exactAddDmg,
          },
        ],
      },
    };

    // Ground truth via real step(): Turn 1 switch to slot 1 -> on_enter calm -20 -> fastAdd hits slot 1 ->
    // on_hit charge_lock interrupts Boss (+2 backlash weakness); Turn 2 slot 1 casts activeWeak1 (+1 weakness)
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterSwitch.battle!.enemies[0]!.hostility).toBe(20);
    expect(afterSwitch.battle!.enemies[0]!.weakness).toBe(2);
    const afterTurn2 = step(afterSwitch, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterTurn2.battle!.enemies[0]!.hostility).toBe(20);
    expect(afterTurn2.battle!.enemies[0]!.weakness).toBe(3);

    const vmBefore = projectRunStateToViewModel(state, { content: pack });
    const hint = vmBefore.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('切[2]');
    expect(hint).toContain('+34%');
  });

  it('[F5] resolveEnemySimActorHpView & estimateEnemyStructuredDamageView read actor.hp and actor.maxHp once per invocation during 2-ally switchForecast', () => {
    const enemySingleHpPctStrike: SkillDef = {
      id: 'r139_f5_single_hppct_strike',
      name: '单段燃血强袭',
      description: '单段对照组',
      element: 'fire',
      clan: 'ember',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'hp_pct', amount: 2000 },
      effects: [{ kind: 'damage', power: 20 }],
    };
    const enemyDoubleHpPctStrike: SkillDef = {
      ...enemySingleHpPctStrike,
      id: 'r139_f5_double_hppct_strike',
      name: '双段燃血强袭',
      effects: [
        { kind: 'damage', power: 20 },
        { kind: 'detonate_status', statusId: 'corrode', from: 'target', powerPerStack: 15, consumeAll: true },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, enemySingleHpPctStrike, enemyDoubleHpPctStrike],
    };
    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r139_f5_a0',
      element: 'earth',
      row: 'front',
      hp: 300,
      maxHp: 300,
      def: 15,
      spd: 5,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const ally1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r139_f5_a1',
      element: 'earth',
      row: 'back',
      hp: 300,
      maxHp: 300,
      def: 15,
      spd: 5,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const baseFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r139_f5_foe',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 40,
      def: 10,
      spd: 50,
      shield: 0,
      statuses: [{ id: 'ember', stacks: 4, duration: -1 }],
      skillIds: ['basic_strike'],
    });

    const measureSwitchReads = (skillId: string, estDamage: number) => {
      let hpReads = 0;
      let maxHpReads = 0;
      const countedFoe: CreatureInstance = {
        ...baseFoe,
        get hp(): number {
          hpReads += 1;
          return 200;
        },
        get maxHp(): number {
          maxHpReads += 1;
          return 200;
        },
      };
      const vm = projectRunStateToViewModel(
        {
          ...baseBattle,
          relics: [],
          party: { ...baseBattle.party, activeIndex: 0, members: [ally0, ally1] },
          battle: {
            ...baseBattle.battle!,
            isBoss: false,
            bossState: undefined,
            pactFactors: { ...baseBattle.battle!.pactFactors!, conditionMet: false },
            enemies: [countedFoe],
            enemyIntents: [
              {
                actorUid: baseFoe.uid,
                skillId,
                targetSide: 'player',
                targetRow: 'front',
                estimatedDamage: estDamage,
              },
            ],
          },
        },
        { content: pack },
      );
      const forecast = vm.party[1]?.switchForecast;
      expect(forecast?.estimatedIncomingDamage ?? 0).toBeGreaterThan(0);
      return { hpReads, maxHpReads, incoming: forecast!.estimatedIncomingDamage };
    };

    // Match exact live intent damage so both skills take the identical single-estimate path in verifyIntent!
    const singleProbe = measureSwitchReads(enemySingleHpPctStrike.id, 1);
    const doubleProbe = measureSwitchReads(enemyDoubleHpPctStrike.id, 1);
    const singleReads = measureSwitchReads(enemySingleHpPctStrike.id, singleProbe.incoming);
    const doubleReads = measureSwitchReads(enemyDoubleHpPctStrike.id, doubleProbe.incoming);
    // Adding a 2nd effect (detonate_status) on an hp_pct skill must add 0 extra reads of actor.hp or actor.maxHp!
    expect(doubleReads.hpReads - singleReads.hpReads).toBe(0);
    expect(doubleReads.maxHpReads - singleReads.maxHpReads).toBe(0);
  });
});
