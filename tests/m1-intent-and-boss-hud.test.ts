import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  type ContentPack,
  type CreatureInstance,
  type EnemyIntent,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'earth',
    clan: overrides.clan ?? species?.clan ?? 'seal',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 120,
    maxHp: overrides.maxHp ?? 120,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 18,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 12,
    charge: overrides.charge ?? 2,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 15,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
  };
}

function makeBattleRun(opts: {
  readonly enemies: readonly CreatureInstance[];
  readonly enemyIntents: readonly EnemyIntent[];
}): RunState {
  const base = createRun(20261211, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    phase: 'battle',
    relics: [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [makeUnit({ uid: 'ally_0', speciesId: 'echo_eave', spd: 20 })],
    },
    battle: {
      encounterId: 'enc_m1_ally_active_intent',
      isBoss: false,
      turn: 1,
      enemies: opts.enemies,
      enemyIntents: opts.enemyIntents,
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: firstLiving?.uid ?? null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 15,
        chanceBp: 3000,
        breakdown: {
          baseBp: 3500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 500,
        },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
    },
  };
}

describe('M1 Enemy Intent Projection — SkillTarget=ally_active zero-damage parity', () => {
  it('[RedTeam 4f88159d Issue #2] labels zero-damage enemy ally_active buff skills as friendly 蓄势 (and shield as 叠盾) instead of hostile 削弱', () => {
    const enemyAllyActiveBuffWithRider: SkillDef = {
      id: 'test_enemy_ally_active_buff_rider',
      name: '主战聚势',
      description: '测试用敌方我方主战目标蓄势附带虚弱技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'gain_charge', amount: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
      ],
    };
    const enemyAllyActivePureBuff: SkillDef = {
      id: 'test_enemy_ally_active_pure_buff',
      name: '凝气守主',
      description: '测试用敌方我方主战目标纯蓄势技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'gain_charge', amount: 1 }],
    };
    const enemyAllyActiveShieldWithDebuff: SkillDef = {
      id: 'test_enemy_ally_active_shield_debuff',
      name: '主战固甲',
      description: '测试用敌方我方主战目标叠盾附带虚弱技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 14 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
      ],
    };
    const enemyHostileDebuffControl: SkillDef = {
      id: 'test_enemy_hostile_debuff_control',
      name: '蚀心压制',
      description: '对照组：敌方针对玩家目标的零伤削弱技能',
      element: 'water',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 }],
    };

    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        enemyAllyActiveBuffWithRider,
        enemyAllyActivePureBuff,
        enemyAllyActiveShieldWithDebuff,
        enemyHostileDebuffControl,
      ],
    };

    const foes = [
      makeUnit({ uid: 'foe_buff_rider', speciesId: 'seal_stele', skillIds: [enemyAllyActiveBuffWithRider.id] }),
      makeUnit({ uid: 'foe_pure_buff', speciesId: 'seal_slip', row: 'back', skillIds: [enemyAllyActivePureBuff.id] }),
      makeUnit({ uid: 'foe_shield_debuff', speciesId: 'seal_stele', row: 'back', skillIds: [enemyAllyActiveShieldWithDebuff.id] }),
      makeUnit({ uid: 'foe_hostile_ctrl', speciesId: 'corrode_silt', row: 'back', skillIds: [enemyHostileDebuffControl.id] }),
    ];

    const run = makeBattleRun({
      enemies: foes,
      enemyIntents: [
        {
          actorUid: 'foe_buff_rider',
          skillId: enemyAllyActiveBuffWithRider.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: 'foe_pure_buff',
          skillId: enemyAllyActivePureBuff.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: 'foe_shield_debuff',
          skillId: enemyAllyActiveShieldWithDebuff.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: 'foe_hostile_ctrl',
          skillId: enemyHostileDebuffControl.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: customPack });
    const intents = vm.battle!.enemyIntents!;
    const buffRiderIntent = intents.find((i) => i.actorUid === 'foe_buff_rider')!;
    const pureBuffIntent = intents.find((i) => i.actorUid === 'foe_pure_buff')!;
    const shieldDebuffIntent = intents.find((i) => i.actorUid === 'foe_shield_debuff')!;
    const hostileCtrlIntent = intents.find((i) => i.actorUid === 'foe_hostile_ctrl')!;

    // 1. ally_active buff + hostile utility rider -> friendly '蓄势' (NOT '削弱')
    expect(buffRiderIntent.kind).toBe('debuff');
    expect(buffRiderIntent.label).toContain('蓄势 · 主战聚势');
    expect(buffRiderIntent.label).toContain('自身增益');
    expect(buffRiderIntent.label).toContain('+1弱');
    expect(buffRiderIntent.label).not.toContain('削弱');
    expect(buffRiderIntent.shortLabel).toContain('自身蓄势 · 主战聚势');
    expect(buffRiderIntent.shortLabel).not.toContain('削弱');
    expect(findForbiddenTerm(buffRiderIntent.label)).toBeNull();
    expect(findForbiddenTerm(buffRiderIntent.shortLabel ?? '')).toBeNull();

    // 2. ally_active pure buff even with defensive targetSide='player' -> friendly '蓄势'
    expect(pureBuffIntent.label).toContain('蓄势 · 凝气守主');
    expect(pureBuffIntent.label).not.toContain('削弱');
    expect(pureBuffIntent.shortLabel).toContain('自身蓄势 · 凝气守主');
    expect(pureBuffIntent.shortLabel).not.toContain('削弱');

    // 3. ally_active shield + hostile debuff rider -> friendly '叠盾' (NOT '削弱')
    expect(shieldDebuffIntent.kind).toBe('shield');
    expect(shieldDebuffIntent.label).toContain('叠盾 · 主战固甲');
    expect(shieldDebuffIntent.label).toContain('自身 +14');
    expect(shieldDebuffIntent.label).not.toContain('削弱');
    expect(shieldDebuffIntent.shortLabel).toContain('自身盾+14 · 主战固甲');

    // 4. Control: enemy_active zero-damage debuff remains hostile '削弱'
    expect(hostileCtrlIntent.kind).toBe('debuff');
    expect(hostileCtrlIntent.label).toContain('削弱 · 蚀心压制');
    expect(hostileCtrlIntent.label).not.toContain('蓄势');
    expect(hostileCtrlIntent.shortLabel).toContain('削弱 · 蚀心压制');
  });
});
