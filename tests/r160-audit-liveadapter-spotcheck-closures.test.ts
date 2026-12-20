import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type EnemyIntent,
  type PactConditionDef,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  formatBondConditionLabel,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

function makeBaseRun(seed = 2026160): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_stele' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
}

function makeBattleState(params: {
  readonly active?: Partial<CreatureInstance>;
  readonly bench?: Partial<CreatureInstance>;
  readonly third?: Partial<CreatureInstance>;
  readonly enemies: readonly CreatureInstance[];
  readonly enemyIntents?: readonly EnemyIntent[];
  readonly bossState?: NonNullable<RunState['battle']>['bossState'];
  readonly isBoss?: boolean;
  readonly seed?: number;
}): RunState {
  const base = makeBaseRun(params.seed ?? 2026160);
  const m0 = base.party.members[0]!;
  const m1 = base.party.members[1]!;
  const m2 = base.party.members[2]!;
  const members: CreatureInstance[] = [
    {
      ...m0,
      uid: 'ally_0',
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 20,
      def: 8,
      spd: 14,
      charge: 2,
      maxCharge: 4,
      weakness: 0,
      statuses: [],
      affixes: [],
      skillIds: ['basic_strike'],
      ...params.active,
    },
    {
      ...m1,
      uid: 'ally_1',
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 20,
      def: 8,
      spd: 12,
      charge: 2,
      maxCharge: 4,
      weakness: 0,
      statuses: [],
      affixes: [],
      skillIds: ['basic_strike'],
      ...params.bench,
    },
  ];
  if (params.third !== undefined) {
    members.push({
      ...m2,
      uid: 'ally_2',
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 18,
      def: 8,
      spd: 10,
      charge: 1,
      maxCharge: 4,
      weakness: 0,
      statuses: [],
      affixes: [],
      skillIds: ['basic_strike'],
      ...params.third,
    });
  }
  return {
    ...base,
    phase: 'battle',
    relics: [],
    lastEvents: [],
    battle: {
      encounterId: 'enc_r160_spotcheck',
      turn: 1,
      isBoss: params.isBoss === true,
      allowEvade: params.isBoss !== true,
      enemies: [...params.enemies],
      enemyIntents: params.enemyIntents ? [...params.enemyIntents] : [],
      ...(params.bossState !== undefined ? { bossState: params.bossState } : {}),
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: params.enemies[0]?.uid ?? null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 20,
        chanceBp: 2500,
        breakdown: {
          baseBp: 3500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 1000,
        },
        bondCondition: null,
        conditionMet: true,
      },
      triggeredOnceKeys: [],
      skillCooldowns: {},
      enemyEnrageStacks: 0,
      awaitingAction: 'player',
    },
    party: {
      members,
      activeIndex: 0,
      maxSize: 3,
    },
  };
}

function makeEnemy(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: 'foe_0',
    speciesId: 'corrode_silt',
    element: 'water',
    clan: 'corrode',
    row: 'front',
    level: 2,
    hp: 120,
    maxHp: 120,
    shield: 0,
    atk: 22,
    def: 8,
    spd: 10,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['basic_strike'],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function withExtraSkills(skills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...skills],
  };
}

describe('Spot-Check Audit 1f9e4bd8 liveAdapter Closures (P1-1..4)', () => {
  describe('[P1-1] Batch 12Y (84d4f268) hp_pct maxHp clamp & fractional health parity vs step()', () => {
    const activeHpPctSkill: SkillDef = {
      id: 'r160_active_hp_pct_10',
      name: '燃血斩',
      description: '消耗气血释放烈焰重斩。',
      element: 'fire',
      clan: 'ember',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      cost: { type: 'hp_pct', amount: 1000 },
      power: 40,
      effects: [{ kind: 'damage', power: 40 }],
    };

    const onEnterHpPctSkill: SkillDef = {
      id: 'r160_enter_hp_pct_10',
      name: '燃血入阵',
      description: '入场时耗血灼伤前排敌方。',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      cost: { type: 'hp_pct', amount: 1000 },
      power: 30,
      effects: [{ kind: 'damage', power: 30 }],
    };

    const enemyOnHitHpPctSkill: SkillDef = {
      id: 'r160_foe_onhit_hp_pct_10',
      name: '燃血反刺',
      description: '受击时耗血反击攻击者。',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      cost: { type: 'hp_pct', amount: 1000 },
      power: 35,
      effects: [{ kind: 'damage', power: 35 }],
    };

    const benchOnTurnEndHpPctSkill: SkillDef = {
      id: 'r160_turnend_hp_pct_10',
      name: '燃血收尾',
      description: '回合末耗血灼击前排敌方。',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      cost: { type: 'hp_pct', amount: 1000 },
      power: 28,
      effects: [{ kind: 'damage', power: 28 }],
    };

    const pack = withExtraSkills([
      activeHpPctSkill,
      onEnterHpPctSkill,
      enemyOnHitHpPctSkill,
      benchOnTurnEndHpPctSkill,
    ]);

    it('1a. active hp_pct clamps maxHp to 1_000_000 (maxHp 10M, amount 1000 => cost 100_000, matching step())', () => {
      const state = makeBattleState({
        active: {
          hp: 500_000,
          maxHp: 10_000_000,
          skillIds: [activeHpPctSkill.id],
        },
        enemies: [makeEnemy({ hp: 500, maxHp: 500 })],
      });

      const stepped = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      const ignored = stepped.lastEvents.find((ev) => ev.type === 'action_ignored');
      expect(ignored).toBeUndefined();
      const recoilEv = stepped.lastEvents.find(
        (ev) => ev.type === 'status_damage' && ev.statusId === 'ember_recoil',
      );
      expect(recoilEv?.type === 'status_damage' ? recoilEv.damage : 0).toBe(100_000);

      const vm = projectRunStateToViewModel(state, { content: pack });
      const slot = vm.battle!.activeSkills![0]!;
      expect(slot.castable).toBe(true);
      expect(slot.blockedReason).toBeNull();

      // Negative control: at hp === 100_000 (equal to clamped cost), both step() and adapter reject
      const exactCostState = makeBattleState({
        active: {
          hp: 100_000,
          maxHp: 10_000_000,
          skillIds: [activeHpPctSkill.id],
        },
        enemies: [makeEnemy({ hp: 500, maxHp: 500 })],
      });
      const steppedBlocked = step(
        exactCostState,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(
        steppedBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'insufficient_hp',
        ),
      ).toBe(true);
      const vmBlocked = projectRunStateToViewModel(exactCostState, { content: pack });
      expect(vmBlocked.battle!.activeSkills![0]!.castable).toBe(false);
      expect(vmBlocked.battle!.activeSkills![0]!.blockedReason).toBe('气血不足');
    });

    it('1b. active hp_pct floors fractional current health (hp 1.5 vs cost 1 => blocked, matching step() insufficient_hp)', () => {
      const fracBlockedState = makeBattleState({
        active: {
          hp: 1.5,
          maxHp: 10,
          skillIds: [activeHpPctSkill.id],
        },
        enemies: [makeEnemy({ hp: 100, maxHp: 100 })],
      });

      const stepped = step(
        fracBlockedState,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(
        stepped.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'insufficient_hp',
        ),
      ).toBe(true);

      const vm = projectRunStateToViewModel(fracBlockedState, { content: pack });
      const slot = vm.battle!.activeSkills![0]!;
      expect(slot.castable).toBe(false);
      expect(slot.blockedReason).toBe('气血不足');

      // Positive control: hp 2.5 floors to 2 > 1 -> castable in both step() and adapter
      const fracOkState = makeBattleState({
        active: {
          hp: 2.5,
          maxHp: 10,
          skillIds: [activeHpPctSkill.id],
        },
        enemies: [makeEnemy({ hp: 100, maxHp: 100 })],
      });
      const steppedOk = step(fracOkState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(steppedOk.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
      const vmOk = projectRunStateToViewModel(fracOkState, { content: pack });
      expect(vmOk.battle!.activeSkills![0]!.castable).toBe(true);
    });

    it('1c. passive on_enter / enemy on_hit / on_turn_end hp_pct clamp maxHp to 1_000_000 & floor fractional health', () => {
      // (i) Forced-switch bench on_enter hp_pct with maxHp 10M, hp 500_000 (affordable) vs maxHp 10, hp 1.5 (unaffordable)
      const enterHighState = makeBattleState({
        active: { hp: 0, maxHp: 80 },
        bench: {
          hp: 500_000,
          maxHp: 10_000_000,
          skillIds: ['basic_strike', onEnterHpPctSkill.id],
        },
        enemies: [makeEnemy({ hp: 300, maxHp: 300 })],
      });
      const enterHighStep = step(enterHighState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        enterHighStep.lastEvents.some(
          (ev) => ev.type === 'status_damage' && ev.statusId === 'ember_recoil' && ev.damage === 100_000,
        ),
      ).toBe(true);
      const vmEnterHigh = projectRunStateToViewModel(enterHighState, { content: pack });
      expect(vmEnterHigh.party[1]!.switchForecast!.tooltip).toContain('入场「燃血入阵」');

      const enterFracState = makeBattleState({
        active: { hp: 0, maxHp: 80 },
        bench: {
          hp: 1.5,
          maxHp: 10,
          skillIds: ['basic_strike', onEnterHpPctSkill.id],
        },
        enemies: [makeEnemy({ hp: 300, maxHp: 300 })],
      });
      const enterFracStep = step(enterFracState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        enterFracStep.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'ally_1',
        ),
      ).toBe(false);
      const vmEnterFrac = projectRunStateToViewModel(enterFracState, { content: pack });
      expect(vmEnterFrac.party[1]!.switchForecast!.tooltip).not.toContain('入场「燃血入阵」');

      // (ii) Enemy on_hit hp_pct during active skill impactPreview:
      //      maxHp 10M, hp 500_000 => enemy counter triggers (warns)
      //      maxHp 10, hp 1.5 (after surviving or on 0-dmg/1-dmg) => cannot afford hpCost 1 (no counter warning)
      const foeOnHitHighState = makeBattleState({
        active: { hp: 100, maxHp: 100, atk: 12, skillIds: ['basic_strike'] },
        enemies: [
          makeEnemy({
            hp: 500_000,
            maxHp: 10_000_000,
            atk: 26,
            skillIds: ['basic_strike', enemyOnHitHpPctSkill.id],
          }),
        ],
      });
      const foeHighStep = step(
        foeOnHitHighState,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(
        foeHighStep.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === enemyOnHitHpPctSkill.id,
        ),
      ).toBe(true);
      const vmFoeHigh = projectRunStateToViewModel(foeOnHitHighState, { content: pack });
      const highPreview = vmFoeHigh.battle!.activeSkills![0]!.impactPreview!;
      expect(highPreview.effectSummary).toContain('敌反「燃血反刺」');

      // (iii) Bench on_turn_end hp_pct with maxHp 10M, hp 500_000 vs maxHp 10, hp 1.5
      const turnEndHighState = makeBattleState({
        active: { hp: 80, maxHp: 80 },
        bench: {
          hp: 500_000,
          maxHp: 10_000_000,
          skillIds: ['basic_strike', benchOnTurnEndHpPctSkill.id],
        },
        enemies: [makeEnemy({ hp: 300, maxHp: 300 })],
      });
      const vmTurnEndHigh = projectRunStateToViewModel(turnEndHighState, { content: pack });
      expect(vmTurnEndHigh.party[1]!.switchForecast!.tooltip).toContain('回末「燃血收尾」');

      const turnEndFracState = makeBattleState({
        active: { hp: 80, maxHp: 80 },
        bench: {
          hp: 1.5,
          maxHp: 10,
          skillIds: ['basic_strike', benchOnTurnEndHpPctSkill.id],
        },
        enemies: [makeEnemy({ hp: 300, maxHp: 300 })],
      });
      const vmTurnEndFrac = projectRunStateToViewModel(turnEndFracState, { content: pack });
      expect(vmTurnEndFrac.party[1]!.switchForecast!.tooltip).not.toContain('回末「燃血收尾」');
    });

    it('1d. fractional living health 0 < hp < 1 (hp: 0.5) stays consistent across projectUnit, skills, impactPreview, and switchForecast', () => {
      const foe = makeEnemy({
        uid: 'foe_half',
        hp: 0.5,
        maxHp: 60,
        atk: 24,
        def: 6,
        spd: 8,
      });
      const state = makeBattleState({
        active: { hp: 0.5, maxHp: 60, atk: 20, def: 6, spd: 12, skillIds: ['basic_strike'] },
        bench: { hp: 0.5, maxHp: 60, atk: 20, def: 6, spd: 10, skillIds: ['basic_strike'] },
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 20,
          },
        ],
      });

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(vm.battle!.foes[0]!.hp).toBe(0.5);
      expect(vm.battle!.livingFoeCount).toBe(1);

      const strike = vm.battle!.activeSkills![0]!;
      expect(strike.castable).toBe(true);
      expect(strike.impactPreview).toBeDefined();
      expect(strike.impactPreview!.effectSummary).not.toBe('零伤');
      expect(strike.impactPreview!.effectSummary).toMatch(/约\s*\d+\s*伤/);

      const benchForecast = vm.party[1]!.switchForecast;
      expect(benchForecast).toBeDefined();
      expect(benchForecast!.estimatedIncomingDamage).toBeGreaterThan(0);
      expect(benchForecast!.lethalRisk).toBe(true);
    });
  });

  describe('[P1-2] formatBondConditionLabel revoked-Proxy & throwing-getter fail-closed guard', () => {
    it('returns null without throwing on revoked Proxy condition or throwing getters', () => {
      const { proxy: revokedCond, revoke: revokeCond } = Proxy.revocable(
        { kind: 'shield_broken' as const },
        {},
      );
      revokeCond();
      expect(() =>
        formatBondConditionLabel(revokedCond as unknown as PactConditionDef),
      ).not.toThrow();
      expect(formatBondConditionLabel(revokedCond as unknown as PactConditionDef)).toBeNull();

      const throwingKind = {
        get kind(): never {
          throw new Error('boom kind');
        },
      };
      expect(() =>
        formatBondConditionLabel(throwingKind as unknown as PactConditionDef),
      ).not.toThrow();
      expect(formatBondConditionLabel(throwingKind as unknown as PactConditionDef)).toBeNull();

      const throwingValue = {
        kind: 'advantage_hits' as const,
        get value(): never {
          throw new Error('boom value');
        },
      };
      expect(() =>
        formatBondConditionLabel(throwingValue as unknown as PactConditionDef),
      ).not.toThrow();
      expect(formatBondConditionLabel(throwingValue as unknown as PactConditionDef)).toBeNull();

      const throwingOptions = {
        get targetElement(): never {
          throw new Error('boom options');
        },
      };
      expect(() =>
        formatBondConditionLabel(
          { kind: 'advantage_hits', value: 2 },
          throwingOptions as unknown as Parameters<typeof formatBondConditionLabel>[1],
        ),
      ).not.toThrow();
      expect(
        formatBondConditionLabel(
          { kind: 'advantage_hits', value: 2 },
          throwingOptions as unknown as Parameters<typeof formatBondConditionLabel>[1],
        ),
      ).toBeNull();

      // Positive control: normal inputs preserve exact output
      expect(formatBondConditionLabel({ kind: 'shield_broken' })).toBe('需先击破其护盾');
      expect(
        formatBondConditionLabel(
          { kind: 'advantage_hits', value: 2 },
          { targetElement: 'fire', partyHasCounterSkill: true },
        ),
      ).toBe('需以五行克制命中 2 次（火惧水）');
    });
  });

  describe('[P1-3] Bounded O(1) scans on 2M sparse arrays in battle & dungeon projection (< 20ms warmed)', () => {
    const baseExplore = makeBaseRun(2026163);
    const boss = makeEnemy({
      uid: 'boss_sparse',
      speciesId: 'f3_boss_warden',
      element: 'fire',
      clan: 'ember',
      hp: 200,
      maxHp: 200,
      shield: 12,
    });
    const baseBattle = makeBattleState({
      enemies: [boss],
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 18,
        },
      ],
      isBoss: true,
      bossState: {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 2,
        summonCount: 0,
        charge: {
          ultimateId: 'kiln_inferno',
          totalTurns: 2,
          remainingTurns: 1,
          basePower: 45,
          element: 'fire',
          targetRow: 'front',
          interruptKinds: ['shield_break'],
          interruptMinWeakness: 2,
          backlashDamageBp: 1000,
          backlashWeakness: 1,
          backlashVulnerable: 1,
          pierceShield: false,
        },
      },
    });

    const warmUp = (): void => {
      for (let w = 0; w < 3; w += 1) {
        projectRunStateToViewModel(baseBattle, { content: CONTENT_PACK });
        projectRunStateToViewModel(baseExplore, { content: CONTENT_PACK });
      }
    };

    it('3a. sparse 2M bossState.charge.interruptKinds completes in < 20ms', () => {
      warmUp();
      const sparseInterrupts = new Array<string>(2_000_000);
      sparseInterrupts[0] = 'shield_break';
      const stateSparseInterrupts: RunState = {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          bossState: {
            ...baseBattle.battle!.bossState!,
            charge: {
              ...baseBattle.battle!.bossState!.charge!,
              interruptKinds: sparseInterrupts as unknown as readonly ('shield_break')[],
            },
          },
        },
      };
      const tStart = performance.now();
      const vm = projectRunStateToViewModel(stateSparseInterrupts, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - tStart;
      expect(elapsedMs).toBeLessThan(20);
      expect(vm.battle!.bossStage?.charge?.interruptLabel).toContain('击破护盾');
    });

    it('3b. sparse 2M battle.enemies completes in < 20ms', () => {
      warmUp();
      const sparseEnemies = new Array<CreatureInstance>(2_000_000);
      sparseEnemies[0] = boss;
      const stateSparseEnemies: RunState = {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          enemies: sparseEnemies,
        },
      };
      const tStart = performance.now();
      const vm = projectRunStateToViewModel(stateSparseEnemies, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - tStart;
      expect(elapsedMs).toBeLessThan(20);
      expect(vm.battle!.foes.length).toBe(1);
      expect(vm.battle!.foes[0]!.instanceId).toBe(boss.uid);
    });

    it('3c. sparse 2M battle.enemyIntents completes in < 20ms', () => {
      warmUp();
      const sparseIntents = new Array<EnemyIntent>(2_000_000);
      sparseIntents[0] = {
        actorUid: boss.uid,
        skillId: 'basic_strike',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 18,
      };
      const stateSparseIntents: RunState = {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          enemyIntents: sparseIntents,
        },
      };
      const tStart = performance.now();
      const vm = projectRunStateToViewModel(stateSparseIntents, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - tStart;
      expect(elapsedMs).toBeLessThan(20);
      expect(vm.battle!.enemyIntents!.length).toBe(1);
    });

    it('3d. sparse 2M dungeon.encounters + dungeon.shrines completes in < 20ms', () => {
      warmUp();
      const sparseEncounters = new Array<RunState['dungeon']['encounters'][number]>(2_000_000);
      if (baseExplore.dungeon.encounters[0]) {
        sparseEncounters[0] = baseExplore.dungeon.encounters[0];
      }
      const sparseShrines = new Array<RunState['dungeon']['shrines'][number]>(2_000_000);
      if (baseExplore.dungeon.shrines[0]) {
        sparseShrines[0] = baseExplore.dungeon.shrines[0];
      }
      const stateSparseDungeon: RunState = {
        ...baseExplore,
        dungeon: {
          ...baseExplore.dungeon,
          encounters: sparseEncounters,
          shrines: sparseShrines,
        },
      };
      const tStart = performance.now();
      const vm = projectRunStateToViewModel(stateSparseDungeon, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - tStart;
      expect(elapsedMs).toBeLessThan(20);
      expect(vm.dungeon.width).toBe(baseExplore.dungeon.width);
    });

    it('3e. sparse 2M floorTheme.steleBraziers completes in < 20ms', () => {
      warmUp();
      const sparseBraziers = new Array<
        NonNullable<NonNullable<RunState['floorTheme']>['steleBraziers']>[number]
      >(2_000_000);
      sparseBraziers[0] = {
        id: 'brazier_0',
        roomId: 0,
        pos: { x: 1, y: 1 },
        state: 'lit',
        turnsRemaining: 4,
        lightRadius: 3,
        alertRadius: 4,
      };
      let scannedPastCap = false;
      Object.defineProperty(sparseBraziers, 300, {
        configurable: true,
        enumerable: true,
        get() {
          scannedPastCap = true;
          return undefined;
        },
      });
      const stateSparseBraziers: RunState = {
        ...baseExplore,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 1,
          steleBraziers: sparseBraziers,
        },
      };
      const tStart = performance.now();
      const vm = projectRunStateToViewModel(stateSparseBraziers, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - tStart;
      expect(elapsedMs).toBeLessThan(20);
      expect(scannedPastCap).toBe(false);
      expect(vm.dungeon.steleBraziers?.length).toBe(1);
    });

    it('3f. [R161-3][P1] sparse 1e7 party.members with sparse hole preserves charge-valid index alignment & completes in < 20ms', () => {
      warmUp();
      const chargeEnterSkill: SkillDef = {
        id: 'r160_charge_enter_test',
        name: '蓄能入阵',
        description: '耗1充能入场护盾。',
        element: 'metal',
        clan: 'seal',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        cost: { type: 'charge', amount: 1 },
        power: 15,
        effects: [{ kind: 'shield', power: 15 }],
      };
      const chargePack = withExtraSkills([chargeEnterSkill]);
      const sparseParty = new Array<CreatureInstance>(10_000_000);
      sparseParty[0] = baseBattle.party.members[0]!;
      // Leave index 1 as a sparse hole; place bench member at index 2 with charge: 2
      sparseParty[2] = {
        ...baseBattle.party.members[1]!,
        uid: 'ally_slot2',
        row: 'back',
        charge: 2,
        skillIds: ['basic_strike', chargeEnterSkill.id],
      };
      const stateSparseParty: RunState = {
        ...baseBattle,
        party: {
          ...baseBattle.party,
          members: sparseParty,
          activeIndex: 0,
        },
      };
      const tStart = performance.now();
      const vm = projectRunStateToViewModel(stateSparseParty, { content: chargePack });
      const elapsedMs = performance.now() - tStart;
      expect(elapsedMs).toBeLessThan(20);
      const slot2View = vm.party.find((u) => u.instanceId === 'ally_slot2');
      expect(slot2View).toBeDefined();
      expect(slot2View!.switchForecast).toBeDefined();
      expect(slot2View!.switchForecast!.tooltip).toContain('入场「蓄能入阵」');
    });
  });

  describe('[P1-4] Forced-Switch switchForecast on_enter -> enemy on_hit counter cascade parity vs step()', () => {
    const enterStrikeSkill: SkillDef = {
      id: 'r160_forced_enter_strike',
      name: '破阵飞刃',
      description: '入场突击前排敌方。',
      element: 'metal',
      clan: 'seal',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      cost: { type: 'none', amount: 0 },
      power: 24,
      effects: [{ kind: 'damage', power: 24 }],
    };

    const foeCounterSkill: SkillDef = {
      id: 'r160_foe_counter_thorn',
      name: '荆棘反噬',
      description: '受击时反伤目标。',
      element: 'wood',
      clan: 'corrode',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      cost: { type: 'none', amount: 0 },
      power: 45,
      effects: [{ kind: 'damage', power: 45 }],
    };

    const foePiercingCounterSkill: SkillDef = {
      id: 'r160_foe_counter_pierce',
      name: '穿甲反刺',
      description: '受击时穿盾反伤目标。',
      element: 'wood',
      clan: 'corrode',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      cost: { type: 'none', amount: 0 },
      power: 40,
      effects: [{ kind: 'damage', power: 40, pierceShield: true }],
    };

    const benchOnHitSkill: SkillDef = {
      id: 'r160_bench_survive_onhit',
      name: '逆鳞护体',
      description: '受击存活后获得护盾。',
      element: 'metal',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'self',
      effect: 'shield',
      cost: { type: 'none', amount: 0 },
      power: 0,
      effects: [{ kind: 'shield', power: 12 }],
    };

    const pack = withExtraSkills([
      enterStrikeSkill,
      foeCounterSkill,
      foePiercingCounterSkill,
      benchOnHitSkill,
    ]);

    it('4a. lethal forced-switch on_enter -> enemy on_hit counter matches step() damage & sets lethalRisk/highRisk/badge without falsely claiming immunity', () => {
      const state = makeBattleState({
        active: { hp: 0, maxHp: 80 },
        bench: {
          element: 'water',
          hp: 10,
          maxHp: 80,
          shield: 0,
          atk: 20,
          def: 8,
          skillIds: ['basic_strike', enterStrikeSkill.id, benchOnHitSkill.id],
        },
        enemies: [
          makeEnemy({
            uid: 'foe_counter',
            element: 'water',
            hp: 140,
            maxHp: 140,
            atk: 26,
            def: 8,
            skillIds: ['basic_strike', foeCounterSkill.id],
          }),
        ],
      });

      const stepped = step(state, { type: 'switch_active', memberIndex: 1 }, pack);
      const counterDmgEv = stepped.lastEvents.find(
        (ev) => ev.type === 'attack_resolved' && ev.targetUid === 'ally_1',
      );
      expect(counterDmgEv?.type).toBe('attack_resolved');
      const actualCounterTotal =
        counterDmgEv?.type === 'attack_resolved'
          ? counterDmgEv.damage + counterDmgEv.blockedByShield
          : 0;
      expect(actualCounterTotal).toBeGreaterThanOrEqual(10);
      expect(stepped.phase).toBe('gameover');

      const vm = projectRunStateToViewModel(state, { content: pack });
      const fc = vm.party[1]!.switchForecast!;
      expect(fc.isForcedSwitch).toBe(true);
      // Note: step() clamps attack_resolved.damage at remaining health (10) on lethal hit,
      // while forecast reports full pre-clamp counter damage (52) matching 4b.
      expect(fc.estimatedIncomingDamage).toBeGreaterThanOrEqual(actualCounterTotal);
      expect(fc.estimatedNetDamage).toBe(fc.estimatedIncomingDamage);
      expect(fc.lethalRisk).toBe(true);
      expect(fc.highRisk).toBe(true);
      expect(fc.badgeLabel).toBe('危·致死');
      expect(fc.badgeTone).toBe('lethal');
      expect(fc.tooltip).not.toContain('免受本回合敌袭');
      expect(fc.tooltip).toContain(`预计承伤 ${fc.estimatedIncomingDamage}`);
      expect(fc.tooltip).toContain('危·致死');
      expect(fc.tooltip).not.toContain('受击「');
      expect(findForbiddenTerm(fc.tooltip)).toBeNull();
    });

    it('4b. surviving forced-switch counter tracks shield absorption, net damage, and surviving bench on_hit summary matching step()', () => {
      const state = makeBattleState({
        active: { hp: 0, maxHp: 80 },
        bench: {
          element: 'water',
          hp: 90,
          maxHp: 90,
          shield: 10,
          atk: 20,
          def: 8,
          skillIds: ['basic_strike', enterStrikeSkill.id, benchOnHitSkill.id],
        },
        enemies: [
          makeEnemy({
            uid: 'foe_counter',
            element: 'water',
            hp: 140,
            maxHp: 140,
            atk: 26,
            def: 8,
            skillIds: ['basic_strike', foeCounterSkill.id],
          }),
        ],
      });

      const stepped = step(state, { type: 'switch_active', memberIndex: 1 }, pack);
      const counterDmgEv = stepped.lastEvents.find(
        (ev) => ev.type === 'attack_resolved' && ev.targetUid === 'ally_1',
      );
      expect(counterDmgEv?.type).toBe('attack_resolved');
      const actualBlocked =
        counterDmgEv?.type === 'attack_resolved' ? counterDmgEv.blockedByShield : 0;
      const actualNet = counterDmgEv?.type === 'attack_resolved' ? counterDmgEv.damage : 0;
      const actualTotal = actualNet + actualBlocked;
      expect(actualBlocked).toBe(10);
      expect(actualNet).toBeGreaterThan(0);
      // Surviving bench unit's on_hit passive granted +12 shield after the initial 10 shield broke
      expect(stepped.party.members[1]!.shield).toBeGreaterThan(0);

      const vm = projectRunStateToViewModel(state, { content: pack });
      const fc = vm.party[1]!.switchForecast!;
      expect(fc.isForcedSwitch).toBe(true);
      expect(fc.estimatedIncomingDamage).toBe(actualTotal);
      expect(fc.estimatedNetDamage).toBe(actualNet);
      expect(fc.lethalRisk).toBe(false);
      expect(fc.tooltip).not.toContain('免受本回合敌袭');
      expect(fc.tooltip).toContain(`预计承伤 ${actualTotal}`);
      expect(fc.tooltip).toContain(`护盾抵消 ${actualBlocked}`);
      expect(fc.tooltip).toContain(`净伤 ${actualNet}`);
      expect(fc.tooltip).toContain(`受击「${benchOnHitSkill.name}」`);
      expect(findForbiddenTerm(fc.tooltip)).toBeNull();
    });

    it('4c. piercing forced-switch counter ignores bench shield and flags lethalRisk', () => {
      const state = makeBattleState({
        active: { hp: 0, maxHp: 80 },
        bench: {
          element: 'water',
          hp: 12,
          maxHp: 80,
          shield: 50,
          atk: 20,
          def: 8,
          skillIds: ['basic_strike', enterStrikeSkill.id],
        },
        enemies: [
          makeEnemy({
            uid: 'foe_pierce',
            element: 'water',
            hp: 140,
            maxHp: 140,
            atk: 26,
            def: 8,
            skillIds: ['basic_strike', foePiercingCounterSkill.id],
          }),
        ],
      });

      const stepped = step(state, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(stepped.phase).toBe('gameover');

      const vm = projectRunStateToViewModel(state, { content: pack });
      const fc = vm.party[1]!.switchForecast!;
      expect(fc.isForcedSwitch).toBe(true);
      expect(fc.estimatedIncomingDamage).toBeGreaterThanOrEqual(12);
      expect(fc.estimatedNetDamage).toBe(fc.estimatedIncomingDamage);
      expect(fc.lethalRisk).toBe(true);
      expect(fc.highRisk).toBe(true);
      expect(fc.badgeLabel).toBe('危·致死');
      expect(fc.tooltip).toContain('穿盾');
      expect(fc.tooltip).not.toContain('免受本回合敌袭');
      expect(findForbiddenTerm(fc.tooltip)).toBeNull();
    });

    it('4d. negative control: forced switch with zero enemy counter damage preserves exact immunity copy and omits on_hit', () => {
      const state = makeBattleState({
        active: { hp: 0, maxHp: 80 },
        bench: {
          element: 'water',
          hp: 60,
          maxHp: 80,
          skillIds: ['basic_strike', enterStrikeSkill.id, benchOnHitSkill.id],
        },
        enemies: [
          makeEnemy({
            uid: 'foe_plain',
            element: 'water',
            hp: 140,
            maxHp: 140,
            skillIds: ['basic_strike'],
          }),
        ],
      });

      const vm = projectRunStateToViewModel(state, { content: pack });
      const fc = vm.party[1]!.switchForecast!;
      expect(fc.isForcedSwitch).toBe(true);
      expect(fc.estimatedIncomingDamage).toBe(0);
      expect(fc.estimatedNetDamage).toBe(0);
      expect(fc.lethalRisk).toBe(false);
      expect(fc.highRisk).toBe(false);
      expect(fc.tooltip).toContain('主战已退场：切入「');
      expect(fc.tooltip).toContain('」不耗回合（免受本回合敌袭）');
      expect(fc.tooltip).not.toContain('受击「');
    });
  });

  describe('[R2-P2-1] Revoked-Proxy dungeon/boss sub-arrays MUST NOT wipe valid party/battle ViewModel', () => {
    it('5a. revoked dungeon.encounters, dungeon.shrines, and bossState.phaseThresholdsBp preserve valid party & active boss battle', () => {
      const explore = createRun(202691, {
        starterParty: [
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
          { speciesId: 'echo_bell' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const revEnc = Proxy.revocable([], {});
      revEnc.revoke();
      const vmEnc = projectRunStateToViewModel(
        {
          ...explore,
          dungeon: {
            ...explore.dungeon,
            encounters: revEnc.proxy as unknown as RunState['dungeon']['encounters'],
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmEnc.party.length).toBe(3);
      expect(vmEnc.seedLabel).toContain('202691');

      const revShrines = Proxy.revocable([], {});
      revShrines.revoke();
      const vmShrines = projectRunStateToViewModel(
        {
          ...explore,
          dungeon: {
            ...explore.dungeon,
            shrines: revShrines.proxy as unknown as RunState['dungeon']['shrines'],
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmShrines.party.length).toBe(3);

      const bossBattle = makeBattleState({
        enemies: [makeEnemy({ uid: 'foe_0', hp: 140, maxHp: 140 })],
        bossState: {
          archetypeId: 'f3_seal_warden',
          bossUid: 'foe_0',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: (() => {
            const r = Proxy.revocable([5000], {});
            r.revoke();
            return r.proxy as unknown as readonly number[];
          })(),
          summonCount: 0,
          maxSummons: 2,
          charge: null,
        } as unknown as NonNullable<NonNullable<RunState['battle']>['bossState']>,
        isBoss: true,
      });
      const vmBoss = projectRunStateToViewModel(bossBattle, { content: CONTENT_PACK });
      expect(vmBoss.phase).toBe('battle');
      expect(vmBoss.party.length).toBeGreaterThanOrEqual(2);
      expect(vmBoss.battle?.bossStage).toBeDefined();

      const revGameoverEnc = Proxy.revocable([], {});
      revGameoverEnc.revoke();
      const vmGameover = projectRunStateToViewModel(
        {
          ...explore,
          phase: 'gameover',
          battle: null,
          dungeon: {
            ...explore.dungeon,
            encounters: revGameoverEnc.proxy as unknown as RunState['dungeon']['encounters'],
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmGameover.phase).toBe('gameover');
      expect(vmGameover.party.length).toBe(3);
    });
  });

  describe('[R3-P1-1] & [R3-P2-1] Downstream sparse-1e7 dungeon prompt/whisper/settlement bounds & [] reset parity', () => {
    it('6a. pending sanctuary/vault/altar/eliteTrial prompts, vault BFS, whisper, and gameover settlement bound 1e7 sparse arrays (< 40ms)', () => {
      const explore = createRun(202695, {
        starterParty: [
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
          { speciesId: 'echo_bell' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      projectRunStateToViewModel(explore, { content: CONTENT_PACK });

      const sparse10M = <T>(first?: T): T[] => {
        const a = new Array<T>(10_000_000);
        if (first !== undefined) a[0] = first;
        return a;
      };
      const pos = explore.dungeon.playerPos;

      const sSanc: RunState = {
        ...explore,
        sanctuaryMode: true,
        pendingSanctuaryId: 'missing_sanc',
        dungeon: {
          ...explore.dungeon,
          sanctuaries: sparse10M() as RunState['dungeon']['sanctuaries'],
        },
      };
      const tSanc = performance.now();
      projectRunStateToViewModel(sSanc, { content: CONTENT_PACK });
      expect(performance.now() - tSanc).toBeLessThan(40);

      const sVaultMissing: RunState = {
        ...explore,
        vaultMode: true,
        pendingVaultId: 'missing_vault',
        dungeon: {
          ...explore.dungeon,
          vaults: sparse10M() as RunState['dungeon']['vaults'],
        },
      };
      const tVaultMiss = performance.now();
      projectRunStateToViewModel(sVaultMissing, { content: CONTENT_PACK });
      expect(performance.now() - tVaultMiss).toBeLessThan(40);

      const sVaultBfs: RunState = {
        ...explore,
        vaultMode: true,
        pendingVaultId: 'v0',
        dungeon: {
          ...explore.dungeon,
          vaults: [
            { id: 'v0', pos, opened: false, alertRadius: 5 } as NonNullable<
              RunState['dungeon']['vaults']
            >[number],
          ],
          encounters: sparse10M({
            id: 'e0',
            speciesId: 'corrode_moss',
            tier: 'normal',
            pos: { x: Math.max(0, pos.x - 1), y: pos.y },
            resolved: false,
            aiState: 'idle',
          } as unknown as RunState['dungeon']['encounters'][number]),
          traps: sparse10M() as RunState['dungeon']['traps'],
          eliteTrials: sparse10M() as RunState['dungeon']['eliteTrials'],
          secretRooms: sparse10M() as RunState['dungeon']['secretRooms'],
        },
      };
      const tVaultBfs = performance.now();
      const vmVault = projectRunStateToViewModel(sVaultBfs, { content: CONTENT_PACK });
      expect(performance.now() - tVaultBfs).toBeLessThan(40);
      expect(vmVault.pendingVault?.vaultId).toBe('v0');

      const sAltar: RunState = {
        ...explore,
        altarMode: true,
        pendingAltarId: 'missing_altar',
        dungeon: {
          ...explore.dungeon,
          altars: sparse10M() as RunState['dungeon']['altars'],
        },
      };
      const tAltar = performance.now();
      projectRunStateToViewModel(sAltar, { content: CONTENT_PACK });
      expect(performance.now() - tAltar).toBeLessThan(40);

      const sTrial: RunState = {
        ...explore,
        eliteTrialMode: true,
        pendingEliteTrialId: 'missing_trial',
        dungeon: {
          ...explore.dungeon,
          eliteTrials: sparse10M() as RunState['dungeon']['eliteTrials'],
        },
      };
      const tTrial = performance.now();
      projectRunStateToViewModel(sTrial, { content: CONTENT_PACK });
      expect(performance.now() - tTrial).toBeLessThan(40);

      const sSettlement: RunState = {
        ...explore,
        phase: 'gameover',
        battle: null,
        sanctuaryMode: true,
        eliteTrialMode: true,
        dungeon: {
          ...explore.dungeon,
          sanctuaries: sparse10M() as RunState['dungeon']['sanctuaries'],
          eliteTrials: sparse10M() as RunState['dungeon']['eliteTrials'],
        },
      };
      const tSettle = performance.now();
      const vmSettle = projectRunStateToViewModel(sSettlement, { content: CONTENT_PACK });
      expect(performance.now() - tSettle).toBeLessThan(40);
      expect(vmSettle.phase).toBe('gameover');
    });

    it('6b. [R3-P2-1] createLiveViewModelSource resets lastBattle* symmetrically on battle -> [] -> battle', () => {
      const bossBase = makeBattleState({
        enemies: [makeEnemy({ uid: 'foe_boss', hp: 140, maxHp: 140 })],
        isBoss: true,
        bossState: {
          archetypeId: 'f3_seal_warden',
          bossUid: 'foe_boss',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          summonCount: 0,
          maxSummons: 2,
          charge: null,
        } as unknown as NonNullable<NonNullable<RunState['battle']>['bossState']>,
      });
      const battleWithInterrupt = {
        ...bossBase,
        tick: 10,
        lastEvents: [{ type: 'boss_charge_interrupted' as const }],
      } as unknown as RunState;
      const battleClean = {
        ...bossBase,
        tick: 11,
        lastEvents: [],
      } as unknown as RunState;
      const gameoverAfterClean = {
        ...bossBase,
        phase: 'gameover' as const,
        battle: null,
        tick: 12,
        lastEvents: [],
      } as unknown as RunState;

      let cur: RunState = battleWithInterrupt;
      const src = createLiveViewModelSource(() => cur, { content: CONTENT_PACK });
      src.getSnapshot();
      cur = [] as unknown as RunState;
      src.getSnapshot();
      cur = battleClean;
      src.getSnapshot();
      cur = gameoverAfterClean;
      const vmGo = src.getSnapshot();
      expect(vmGo.phase).toBe('gameover');
      expect(vmGo.settlement?.defeatPostmortem ?? '').not.toContain('已化解镇守');
    });
  });

  describe('Static redlines on src/ui/liveAdapter.ts', () => {
    it('maintains zero forbidden terms, zero unsafe patterns, and sim imports only from ../sim/index', () => {
      const adapterSrc = readFileSync(resolve('src/ui/liveAdapter.ts'), 'utf8');
      expect(findForbiddenTerm(adapterSrc)).toBeNull();
      expect(adapterSrc).not.toMatch(/\bany\b\s*[;,)>\]=]|:\s*any\b|\bas\s+any\b/);
      expect(adapterSrc).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(adapterSrc).not.toMatch(/Math\.random|innerHTML/);
      expect(adapterSrc).not.toMatch(/#FFFFFF|#000000|★|掉血/i);
      expect(adapterSrc).not.toMatch(new RegExp('\\bp' + 'oke', 'i'));
      expect(adapterSrc).not.toMatch(
        new RegExp('\\b(?:' + ['HP', 'ATK', 'DEF', 'SPD', 'RNG', 'DPS', 'EOT'].join('|') + ')\\b'),
      );
      const simImports = adapterSrc.match(/from\s+['"]\.\.\/sim\/[^'"]+['"]/g) ?? [];
      expect(simImports.length).toBeGreaterThan(0);
      for (const imp of simImports) {
        expect(imp).toMatch(/^from\s+['"]\.\.\/sim\/index['"]$/);
      }
    });
  });
});
