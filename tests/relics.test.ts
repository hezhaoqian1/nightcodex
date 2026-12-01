import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  adjustSkillHpCostByRelics,
  applyRelicPickupMaxHpMod,
  computePactFactors,
  dischargePendingEcho,
  selectEnemySkill,
} from '../src/sim/battle';
import { findPath } from '../src/sim/dungeon';
import {
  createRun,
  stateHash,
  step,
  type AffixDef,
  type ContentPack,
  type CreatureInstance,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

function makeRelic(id: string, active = true): RelicInstance {
  return {
    id,
    active,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function walkToFirstEncounter(initial: RunState, content: ContentPack): RunState {
  let state = initial;
  const targetEnc = state.dungeon.encounters.find((e) => !e.resolved);
  if (targetEnc === undefined) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }
  const targetId = targetEnc.id;
  for (let i = 0; i < 80 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => e.id === targetId && !e.resolved);
    if (enc === undefined) {
      break;
    }
    const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (path === null || path.length < 2) {
      state = step(state, { type: 'wait' }, content);
      continue;
    }
    const next = path[1]!;
    const dx = next.x - state.dungeon.playerPos.x;
    const dy = next.y - state.dungeon.playerPos.y;
    const dir = dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up';
    state = step(state, { type: 'move', dir }, content);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle while walking to Floor 1 encounter');
  }
  return state;
}

/**
 * Pins Floor 1 common encounters to a neutral 2-enemy fixture (no on_enter direct damage,
 * no starting shield) so relic mechanics tests stay decoupled from Batch 4A/4B encounter expansion.
 */
function withPinnedFloor1Encounter(
  pack: ContentPack,
  encounterId = 'enc_f1_moss_candle',
): ContentPack {
  const matched =
    pack.encounters.find(
      (e) => e.floorMin === 1 && e.tier === 'common' && e.encounterId === encounterId,
    ) ??
    pack.encounters.find(
      (e) => e.floorMin === 1 && e.tier === 'common' && e.speciesId === 'corrode_moss',
    );
  return {
    ...pack,
    encounters: matched
      ? [matched]
      : [
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: 'corrode_moss',
            weight: 1,
            tier: 'common',
            enemySlots: [
              { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 6000 },
              { speciesId: 'ember_candle', row: 'back', levelScaleBp: 5300 },
            ],
          },
        ],
  };
}

function stepOntoFirstShrine(initial: RunState, content: ContentPack): RunState {
  const shrine = initial.dungeon.shrines.find((s) => !s.claimed);
  if (shrine === undefined) {
    throw new Error('Expected an unclaimed shrine on Floor 1');
  }
  const offsets: readonly { readonly dx: number; readonly dy: number; readonly dir: 'up' | 'down' | 'left' | 'right' }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const cand of offsets) {
    const px = shrine.pos.x + cand.dx;
    const py = shrine.pos.y + cand.dy;
    const tile = initial.dungeon.tiles[py * initial.dungeon.width + px];
    if (tile !== undefined && tile !== 'wall') {
      const positioned: RunState = {
        ...initial,
        dungeon: {
          ...initial.dungeon,
          playerPos: { x: px, y: py },
          encounters: initial.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      };
      return step(positioned, { type: 'move', dir: cand.dir }, content);
    }
  }
  throw new Error('Expected at least one walkable tile adjacent to shrine');
}

function withEnemyShield(state: RunState, shield: number): RunState {
  if (state.battle === null) {
    throw new Error('Expected battle state');
  }
  return {
    ...state,
    battle: {
      ...state.battle,
      enemies: state.battle.enemies.map((e, idx) =>
        idx === 0 ? { ...e, hp: Math.max(80, e.maxHp), maxHp: Math.max(80, e.maxHp), shield } : e,
      ),
    },
  };
}

function getStacks(unit: CreatureInstance | undefined, statusId: string): number {
  if (unit === undefined) {
    return 0;
  }
  if (statusId === 'weakness') {
    return unit.weakness;
  }
  return unit.statuses.find((s) => s.id === statusId)?.stacks ?? 0;
}

function makeSyntheticContent(extraRelics: readonly RelicDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    relics: [...CONTENT_PACK.relics, ...extraRelics],
  };
}

describe('M2-E Relic & Affix Execution in src/sim', () => {
  it('activates battle-start shields, pact bonuses, enemy intent scaling, and on-hit corrode in live battle', () => {
    const pinnedPack = withPinnedFloor1Encounter(CONTENT_PACK, 'enc_f1_pine_ink');
    const base = createRun(10001, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }],
      content: pinnedPack,
    });
    const noRelicEnter = walkToFirstEncounter(base, pinnedPack);
    const noRelicT1 = step(noRelicEnter, { type: 'use_skill', skillIndex: 0 }, pinnedPack);

    const withRelics: RunState = {
      ...base,
      relics: [
        makeRelic('relic_bronze_ruler'), // +14 shield, -1400 dmg
        makeRelic('relic_corrode_censer'), // +1 corrode on hit, +1600 dmg taken
        makeRelic('relic_vermilion_cord'), // +1800 pact, -1500 dmg
      ],
    };
    const relicEnter = walkToFirstEncounter(withRelics, pinnedPack);
    const relicT1 = step(relicEnter, { type: 'use_skill', skillIndex: 0 }, pinnedPack);

    expect(noRelicEnter.party.members[0]!.shield).toBe(0);
    expect(relicEnter.party.members[0]!.shield).toBe(14);
    expect(relicEnter.battle!.pactFactors.chanceBp).toBe(
      noRelicEnter.battle!.pactFactors.chanceBp + 1800,
    );
    expect(relicEnter.battle!.enemyIntents[0]!.estimatedDamage).toBeGreaterThan(
      noRelicEnter.battle!.enemyIntents[0]!.estimatedDamage,
    );
    expect(getStacks(relicT1.battle!.enemies[0], 'corrode')).toBe(
      getStacks(noRelicT1.battle!.enemies[0], 'corrode') + 1,
    );
    expect(relicT1.party.members[0]!.hp).toBeGreaterThan(noRelicT1.party.members[0]!.hp);
  });

  it('never causes Frame-0 self-KO on battle-start drain relics and applies v1.3 modify_max_hp_bp on pickup without battle-start drain', () => {
    const drainRelic: RelicDef = {
      id: 'test_battle_start_drain',
      name: '试血残器',
      description: '开场失血边界测试',
      category: 'combat',
      rarity: 'common',
      synergyTags: ['test'],
      upsideSummary: '无',
      downsideSummary: '开场失血50%',
      effects: [{ hook: 'on_battle_start', op: { op: 'drain_hp_bp', value: 5000, target: 'self' } }],
    };
    const packWithDrain: ContentPack = withPinnedFloor1Encounter({
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, drainRelic],
    });
    const pinnedPack = withPinnedFloor1Encounter(CONTENT_PACK);
    const base = createRun(10001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: packWithDrain,
    });
    // 1. Real battle-start drain relic clamps active HP safely to >= 1 (never Frame-0 self-KO)
    const lowHpWithDrain: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m) => ({ ...m, hp: 3 })),
      },
      relics: [makeRelic('test_battle_start_drain')],
    };
    const enteredDrain = walkToFirstEncounter(lowHpWithDrain, packWithDrain);
    expect(enteredDrain.phase).toBe('battle');
    expect(enteredDrain.party.members[0]!.hp).toBe(1);

    // 2. Lossless v1.3 max_hp_mult relics (relic_scorched_tallies/shatter_net/jade_bi) do NOT drain HP on battle start;
    // instead they scale maxHp cleanly upon shrine pickup via applyRelicPickupMaxHpMod.
    const lowHpWithMaxHpRelics: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m) => ({ ...m, hp: 3 })),
      },
      relics: [
        makeRelic('relic_scorched_tallies'), // +2 charge, -2000 maxHp bp
        makeRelic('relic_shatter_net'), // on_break +2 weakness, -2000 maxHp bp
        makeRelic('relic_jade_bi'), // +14 shield, -1500 maxHp bp
      ],
    };
    const enteredMaxHp = walkToFirstEncounter(lowHpWithMaxHpRelics, pinnedPack);
    expect(enteredMaxHp.phase).toBe('battle');
    expect(enteredMaxHp.party.members[0]!.hp).toBe(3);
    expect(enteredMaxHp.party.members[0]!.shield).toBe(16);
    expect(enteredMaxHp.party.members[0]!.charge).toBe(3);
    const scaledParty = applyRelicPickupMaxHpMod(base.party, 'relic_scorched_tallies', CONTENT_PACK);
    expect(scaledParty.members[0]!.maxHp).toBeLessThan(base.party.members[0]!.maxHp);
  });

  it('applies relic_echo_bell +60% bonus to EOT and switch-out pending_echo discharge', () => {
    const pinnedPack = withPinnedFloor1Encounter(CONTENT_PACK);
    const base = createRun(10001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: pinnedPack,
    });
    const b0 = walkToFirstEncounter(base, pinnedPack);
    const b1 = walkToFirstEncounter(
      { ...base, relics: [makeRelic('relic_echo_bell')] },
      pinnedPack,
    );

    const t0 = step(b0, { type: 'use_skill', skillIndex: 0 }, pinnedPack);
    const t1 = step(b1, { type: 'use_skill', skillIndex: 0 }, pinnedPack);

    const echo0 = t0.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge');
    const echo1 = t1.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge');
    expect(echo0).toBeDefined();
    expect(echo1).toBeDefined();
    if (echo0?.type === 'attack_resolved' && echo1?.type === 'attack_resolved') {
      expect(echo1.damage).toBeGreaterThan(echo0.damage);
    }

    // Switch-out echo discharge also scales with relic_echo_bell
    const primed0: RunState = {
      ...b0,
      party: {
        ...b0.party,
        members: b0.party.members.map((m, idx) =>
          idx === 0 ? { ...m, statuses: [{ id: 'pending_echo', stacks: 10, duration: 0 }] } : m,
        ),
      },
    };
    const primed1: RunState = {
      ...primed0,
      relics: [makeRelic('relic_echo_bell')],
    };
    const sw0 = step(primed0, { type: 'switch_active', memberIndex: 1 }, pinnedPack);
    const sw1 = step(primed1, { type: 'switch_active', memberIndex: 1 }, pinnedPack);
    const swEcho0 = sw0.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge');
    const swEcho1 = sw1.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge');
    expect(swEcho0?.type === 'attack_resolved' ? swEcho0.damage : 0).toBe(10);
    expect(swEcho1?.type === 'attack_resolved' ? swEcho1.damage : 0).toBe(16);
  });

  it('exempts detonate_status from global direct-damage drawback (relic_seal_tablet)', () => {
    const base = createRun(10001, {
      starterParty: [{ speciesId: 'seal_vermilion' }],
      content: CONTENT_PACK,
    });
    const entered = walkToFirstEncounter(base, CONTENT_PACK);
    // seal_vermilion skillIndex 1 is seal_cinnabar (costs 2 seal on target, detonates seal via detonate_status)
    const primedEnemy: RunState = {
      ...entered,
      battle: {
        ...entered.battle!,
        enemies: entered.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 100,
                maxHp: 100,
                shield: 0,
                statuses: [{ id: 'seal', stacks: 4, duration: 3 }],
              }
            : e,
        ),
      },
    };
    const primedWithTablet: RunState = {
      ...primedEnemy,
      relics: [makeRelic('relic_seal_tablet')],
    };

    const resBase = step(primedEnemy, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const resTablet = step(primedWithTablet, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);

    const hitsBase = resBase.lastEvents.filter(
      (e): e is Extract<typeof e, { type: 'attack_resolved' }> =>
        e.type === 'attack_resolved' && e.skillId === 'seal_cinnabar',
    );
    const hitsTablet = resTablet.lastEvents.filter(
      (e): e is Extract<typeof e, { type: 'attack_resolved' }> =>
        e.type === 'attack_resolved' && e.skillId === 'seal_cinnabar',
    );
    expect(hitsBase).toHaveLength(2);
    expect(hitsTablet).toHaveLength(2);
    // Effect 0 (direct hit) takes the -14% drawback; Effect 1 (detonate_status) is EXEMPT!
    expect(hitsTablet[0]!.damage).toBeLessThan(hitsBase[0]!.damage);
    expect(hitsTablet[1]!.damage).toBe(hitsBase[1]!.damage);
    // Lossless v1.3 triggerStatusId:'seal': seal_cinnabar detonates (does not apply) seal -> 0 seal leaked!
    expect(getStacks(resTablet.battle!.enemies[0], 'seal')).toBe(0);
    // Casting seal_etch (skillIndex 0, applies seal) on seal_vermilion DOES get +2 extra seal stacks!
    const etchBase = step(entered, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const etchTablet = step(
      { ...entered, relics: [makeRelic('relic_seal_tablet')] },
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(getStacks(etchTablet.battle!.enemies[0], 'seal')).toBe(
      getStacks(etchBase.battle!.enemies[0], 'seal') + 2,
    );
  });

  it('does not trigger on_hit relic hooks on pure non-damage skills (shield/heal)', () => {
    const base = createRun(10001, {
      starterParty: [{ speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    // seal_stele skillIndex 1 is seal_ward (pure shield)
    const entered = walkToFirstEncounter(
      {
        ...base,
        party: {
          ...base.party,
          members: base.party.members.map((m) => ({ ...m, hp: 40 })),
        },
        relics: [
          makeRelic('relic_corrode_censer'),
          makeRelic('relic_blood_wick_bowl'),
        ],
      },
      CONTENT_PACK,
    );
    const hpBefore = entered.party.members[0]!.hp;
    const afterShield = step(entered, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(getStacks(afterShield.battle!.enemies[0], 'corrode')).toBe(0);
    const selfHeal = afterShield.lastEvents.find(
      (e) => e.type === 'heal_resolved' && e.targetUid === entered.party.members[0]!.uid,
    );
    expect(selfHeal).toBeUndefined();
    expect(afterShield.party.members[0]!.hp).toBeLessThanOrEqual(hpBefore);
  });

  it('executes creature affix on_battle_start shield, lossless oncePerBattle triggerStatusId, and active pactBonusBp', () => {
    const pinnedPack = withPinnedFloor1Encounter(CONTENT_PACK);
    const plain = createRun(10001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: pinnedPack,
    });
    const affixed = createRun(10001, {
      starterParty: [
        { speciesId: 'echo_eave', affixes: ['affix_stone_shell', 'affix_deep_miasma', 'affix_spirit_calm'] },
        { speciesId: 'seal_stele' },
      ],
      content: pinnedPack,
    });

    const bPlain = walkToFirstEncounter(plain, pinnedPack);
    const bAffix = walkToFirstEncounter(affixed, pinnedPack);

    // affix_stone_shell grants +6 battle-start shield; affix_spirit_calm grants +500 pactBonusBp while active
    expect(bAffix.party.members[0]!.shield).toBe(bPlain.party.members[0]!.shield + 6);
    expect(bAffix.battle!.pactFactors.chanceBp).toBe(bPlain.battle!.pactFactors.chanceBp + 500);

    // Lossless v1.3 negative scope: echo_eave skill 0 (echo_bell) applies echo, NOT corrode/weakness -> zero leak!
    const noAffixSameStats: RunState = {
      ...bAffix,
      party: {
        ...bAffix.party,
        members: bAffix.party.members.map((m, idx) => (idx === 0 ? { ...m, affixes: [] } : m)),
      },
    };
    const tEchoPlain = step(
      withEnemyShield(noAffixSameStats, 0),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const tEchoLeak = step(
      withEnemyShield(bAffix, 0),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      tEchoLeak.lastEvents.some(
        (e) =>
          e.type === 'status_applied' &&
          e.targetUid === bAffix.battle!.enemies[0]!.uid &&
          e.statusId === 'corrode',
      ),
    ).toBe(false);
    expect(tEchoLeak.battle!.enemies[0]!.weakness).toBe(tEchoPlain.battle!.enemies[0]!.weakness);

    // Lossless v1.3 positive + oncePerBattle: corrode_moss + affix_deep_miasma gets +1 corrode T1 only
    const mossAffix = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'corrode_moss', affixes: ['affix_deep_miasma'] }],
        content: CONTENT_PACK,
      }),
      CONTENT_PACK,
    );
    const mossT1 = step(withEnemyShield(mossAffix, 0), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const mossT1Evt = mossT1.lastEvents.find(
      (e) =>
        e.type === 'status_applied' &&
        e.targetUid === mossAffix.battle!.enemies[0]!.uid &&
        e.statusId === 'corrode',
    );
    expect(mossT1Evt?.type === 'status_applied' ? mossT1Evt.stacks : 0).toBe(3); // base 2 + 1 on T1
    const mossT2 = step(mossT1, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const mossT2Evt = mossT2.lastEvents.find(
      (e) =>
        e.type === 'status_applied' &&
        e.targetUid === mossAffix.battle!.enemies[0]!.uid &&
        e.statusId === 'corrode',
    );
    expect(mossT2Evt?.type === 'status_applied' ? mossT2Evt.stacks : 0).toBe(2); // oncePerBattle expired on T2

    // Lossless v1.3 positive: ember_phosphor + affix_spirit_calm casting ember_wisp (applies weakness) gets +1 weakness on T1
    const phosAffix = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'ember_phosphor', affixes: ['affix_spirit_calm'] }],
        content: CONTENT_PACK,
      }),
      CONTENT_PACK,
    );
    const phosNoCalmSameStats: RunState = {
      ...phosAffix,
      party: {
        ...phosAffix.party,
        members: phosAffix.party.members.map((m, idx) => (idx === 0 ? { ...m, affixes: [] } : m)),
      },
    };
    const pNoCalm = step(withEnemyShield(phosNoCalmSameStats, 0), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const pCalm = step(withEnemyShield(phosAffix, 0), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(pCalm.battle!.enemies[0]!.weakness).toBe(pNoCalm.battle!.enemies[0]!.weakness + 1);

    // Switching away from affix_spirit_calm removes its active pactBonusBp cleanly
    const switched = step(bAffix, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(switched.battle!.pactFactors.chanceBp).toBeLessThan(bAffix.battle!.pactFactors.chanceBp);
  });

  it('executes all v1.3 lossless primitives: clanFilter, elementFilter, triggerStatusId (side-scoped), oncePerBattle, modify_max_hp_bp, modify_self_hp_cost_bp, modify_echo_ratio_bp, modify_evade_cost_bp', () => {
    const v13Relics: RelicDef[] = [
      {
        id: 'test_v13_water_burst',
        name: '水纹试玉',
        description: '水系增伤且首回合+20%',
        category: 'combat',
        rarity: 'rare',
        synergyTags: ['water'],
        upsideSummary: '+30%水伤',
        downsideSummary: '无',
        effects: [
          { hook: 'on_hit', elementFilter: 'water', op: { op: 'add_damage_bp', value: 3000 } },
          { hook: 'on_hit', oncePerBattle: true, op: { op: 'add_damage_bp', value: 2000 } },
        ],
      },
      {
        id: 'test_v13_clan_status',
        name: '蚀族加层器',
        description: '蚀族施毒+2层（仅限敌向）',
        category: 'combat',
        rarity: 'rare',
        synergyTags: ['corrode'],
        upsideSummary: '+2蚀',
        downsideSummary: '无',
        effects: [
          {
            hook: 'on_hit',
            clanFilter: 'corrode',
            triggerStatusId: 'corrode',
            op: { op: 'apply_status', statusId: 'corrode', stacks: 2, duration: 3, target: 'enemy' },
          },
        ],
      },
      {
        id: 'test_v13_hp_cost_cut',
        name: '减燃心灯',
        description: '燃血技气血消耗-50%',
        category: 'combat',
        rarity: 'rare',
        synergyTags: ['ember'],
        upsideSummary: '自损-50%',
        downsideSummary: '无',
        effects: [{ hook: 'on_hit', op: { op: 'modify_self_hp_cost_bp', value: -5000 } }],
      },
      {
        id: 'test_v13_echo_ratio',
        name: '增响古铎',
        description: '余响比例+5000bp',
        category: 'combat',
        rarity: 'rare',
        synergyTags: ['echo'],
        upsideSummary: '余响+50%',
        downsideSummary: '无',
        effects: [{ hook: 'on_hit', clanFilter: 'echo', op: { op: 'modify_echo_ratio_bp', value: 5000 } }],
      },
      {
        id: 'test_v13_evade_cut',
        name: '轻步符',
        description: '撤退敌意-50%',
        category: 'dungeon',
        rarity: 'common',
        synergyTags: ['explore'],
        upsideSummary: '撤退敌意减半',
        downsideSummary: '无',
        effects: [{ hook: 'on_floor_enter', op: { op: 'modify_evade_cost_bp', value: -5000 } }],
      },
      {
        id: 'test_v13_max_hp_cut',
        name: '减血试鼓',
        description: '拾取气血上限-12%',
        category: 'combat',
        rarity: 'rare',
        synergyTags: ['defense'],
        upsideSummary: '过层+16%回血',
        downsideSummary: '气血上限-12%',
        effects: [{ hook: 'on_floor_enter', op: { op: 'heal_hp_bp', value: 1600, target: 'party' } }],
        downside: { hook: 'on_floor_enter', op: { op: 'modify_max_hp_bp', value: -1200 } },
      },
    ];
    const pack = makeSyntheticContent(v13Relics);

    // 1. elementFilter + oncePerBattle: water beast (echo_eave) gets +50% T1, +30% T2; fire beast (ember_candle) gets +20% T1, 0% T2
    const waterBase = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'echo_eave' }], content: pack }),
      pack,
    );
    const waterWith = { ...waterBase, relics: [makeRelic('test_v13_water_burst')] };
    const w0T1 = step(waterBase, { type: 'use_skill', skillIndex: 0 }, pack);
    const w1T1 = step(waterWith, { type: 'use_skill', skillIndex: 0 }, pack);
    const dmg0T1 = w0T1.lastEvents.find((e) => e.type === 'attack_resolved' && e.actorUid === waterBase.party.members[0]!.uid);
    const dmg1T1 = w1T1.lastEvents.find((e) => e.type === 'attack_resolved' && e.actorUid === waterBase.party.members[0]!.uid);
    expect(dmg1T1?.type === 'attack_resolved' ? dmg1T1.damage : 0).toBeGreaterThan(
      dmg0T1?.type === 'attack_resolved' ? dmg0T1.damage : 999,
    );

    const w1T2 = step(
      { ...w1T1, battle: { ...w1T1.battle!, enemies: w1T1.battle!.enemies.map((e) => ({ ...e, hp: 90, maxHp: 90 })) } },
      { type: 'use_skill', skillIndex: 0 },
      pack,
    );
    const dmg1T2 = w1T2.lastEvents.find((e) => e.type === 'attack_resolved' && e.actorUid === waterBase.party.members[0]!.uid);
    // T2 loses the +20% oncePerBattle bonus so T2 direct hit < T1 direct hit
    expect(dmg1T2?.type === 'attack_resolved' ? dmg1T2.damage : 999).toBeLessThan(
      dmg1T1?.type === 'attack_resolved' ? dmg1T1.damage : 0,
    );

    // 2. clanFilter + triggerStatusId: corrode_moss gets +2 extra corrode stacks on corrode skill; echo_eave gets 0
    const corrodeBase = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'corrode_moss' }], content: pack }),
      pack,
    );
    const c0 = step(corrodeBase, { type: 'use_skill', skillIndex: 0 }, pack);
    const c1 = step({ ...corrodeBase, relics: [makeRelic('test_v13_clan_status')] }, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(getStacks(c1.battle!.enemies[0], 'corrode')).toBe(
      getStacks(c0.battle!.enemies[0], 'corrode') + 2,
    );

    // 3. modify_self_hp_cost_bp: ember_candle skillIndex 1 (ember_scorch, 10% hp_pct) legally casts at low HP with -50% cost
    const emberBattle = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'ember_candle' }], content: pack }),
      pack,
    );
    const emberMaxHp = emberBattle.party.members[0]!.maxHp;
    const baseCost = Math.max(1, Math.floor((emberMaxHp * 1000) / 10000));
    const lowHpEmber: RunState = {
      ...emberBattle,
      party: {
        ...emberBattle.party,
        members: emberBattle.party.members.map((m) => ({ ...m, hp: baseCost })),
      },
    };
    const blockedNoRelic = step(lowHpEmber, { type: 'use_skill', skillIndex: 1 }, pack);
    expect(blockedNoRelic.lastEvents[0]).toMatchObject({ type: 'action_ignored', reason: 'insufficient_hp' });

    const allowedWithRelic = step(
      { ...lowHpEmber, relics: [makeRelic('test_v13_hp_cost_cut')] },
      { type: 'use_skill', skillIndex: 1 },
      pack,
    );
    expect(allowedWithRelic.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);

    // 4. modify_echo_ratio_bp increases EOT echo_discharge damage on echo_eave
    const echoWithRatio = step(
      { ...waterBase, relics: [makeRelic('test_v13_echo_ratio')] },
      { type: 'use_skill', skillIndex: 0 },
      pack,
    );
    const baseEchoEvt = w0T1.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge');
    const ratioEchoEvt = echoWithRatio.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge');
    expect(ratioEchoEvt?.type === 'attack_resolved' ? ratioEchoEvt.damage : 0).toBeGreaterThan(
      baseEchoEvt?.type === 'attack_resolved' ? baseEchoEvt.damage : 999,
    );

    // 5. modify_evade_cost_bp halves flee hostility delta (10 -> 5)
    const fledBase = step(waterBase, { type: 'flee' }, pack);
    const fledCut = step({ ...waterBase, relics: [makeRelic('test_v13_evade_cut')] }, { type: 'flee' }, pack);
    expect(fledBase.floorHostility).toBe(10);
    expect(fledCut.floorHostility).toBe(5);

    // 6. modify_max_hp_bp fires once on shrine claim (never killing living ally, keeping fainted at 0)
    const singleRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [v13Relics[5]!],
    };
    const shrineStart = createRun(10001, {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'echo_eave' }],
      content: singleRelicPack,
    });
    const maxHpBefore = shrineStart.party.members[0]!.maxHp;
    const afterShrine = stepOntoFirstShrine(shrineStart, singleRelicPack);
    expect(afterShrine.relics.map((r) => r.id)).toEqual(['test_v13_max_hp_cut']);
    expect(afterShrine.party.members[0]!.maxHp).toBe(Math.floor((maxHpBefore * 8800 + 5000) / 10000));
    expect(afterShrine.party.members[0]!.hp).toBe(afterShrine.party.members[0]!.maxHp);
  });

  it('applies visionRadiusDelta immediately on shrine claim and preserves it across descend', () => {
    const lanternOnlyPack: ContentPack = {
      ...CONTENT_PACK,
      relics: CONTENT_PACK.relics.filter((r) => r.id === 'relic_night_lantern'),
    };
    const start = createRun(10001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: lanternOnlyPack,
    });
    expect(start.dungeon.visionRadius).toBe(7);

    const afterShrine = stepOntoFirstShrine(start, lanternOnlyPack);
    expect(afterShrine.relics[0]?.id).toBe('relic_night_lantern');
    expect(afterShrine.dungeon.visionRadius).toBe(8);

    const onStairs: RunState = {
      ...afterShrine,
      dungeon: {
        ...afterShrine.dungeon,
        playerPos: afterShrine.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    };
    const floor2 = step(onStairs, { type: 'descend' }, lanternOnlyPack);
    expect(floor2.floor).toBe(2);
    expect(floor2.dungeon.visionRadius).toBe(8);
  });

  it('verifies ALL CONTENT_PACK relics produce measurable runtime deltas in src/sim', () => {
    expect(CONTENT_PACK.relics.length).toBeGreaterThanOrEqual(40);

    // Baseline fixtures covering combat, shield-break, echo, descend healing, pact, and vision
    const baseRun = createRun(10001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const baseBattle = walkToFirstEncounter(baseRun, CONTENT_PACK);
    const baseT1 = step(baseBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);

    // Shield-break baseline: enemy with tiny 2 shield so echo_eave breaks it on Turn 1
    const baseBreakBattle = withEnemyShield(baseBattle, 2);
    const baseBreakT1 = step(baseBreakBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);

    // Descend baseline: damaged + fainted party member on unlocked stairs
    const baseDescendReady: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        members: baseRun.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: Math.floor(m.maxHp / 2) } : { ...m, hp: 0 },
        ),
      },
      dungeon: {
        ...baseRun.dungeon,
        playerPos: baseRun.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    };
    const baseDescended = step(baseDescendReady, { type: 'descend' }, CONTENT_PACK);

    const unverifiedRelics: string[] = [];

    for (const def of CONTENT_PACK.relics) {
      const relicArr = [makeRelic(def.id)];
      let observedDelta = false;

      // 1. Battle entry (shield, charge, heal/drain, hostility, pact, enemy intent)
      const damagedForBattle: RunState = {
        ...baseRun,
        party: {
          ...baseRun.party,
          members: baseRun.party.members.map((m) => ({ ...m, hp: Math.floor(m.maxHp / 2) })),
        },
        relics: relicArr,
      };
      const baseDamagedBattle = walkToFirstEncounter(
        {
          ...baseRun,
          party: damagedForBattle.party,
        },
        CONTENT_PACK,
      );
      const relicDamagedBattle = walkToFirstEncounter(damagedForBattle, CONTENT_PACK);
      if (
        relicDamagedBattle.party.members[0]!.hp !== baseDamagedBattle.party.members[0]!.hp ||
        relicDamagedBattle.party.members[0]!.shield !== baseDamagedBattle.party.members[0]!.shield ||
        relicDamagedBattle.party.members[0]!.charge !== baseDamagedBattle.party.members[0]!.charge ||
        relicDamagedBattle.battle!.enemies[0]!.hostility !==
          baseDamagedBattle.battle!.enemies[0]!.hostility ||
        relicDamagedBattle.battle!.pactFactors.chanceBp !==
          baseDamagedBattle.battle!.pactFactors.chanceBp ||
        JSON.stringify(relicDamagedBattle.battle!.enemyIntents) !==
          JSON.stringify(baseDamagedBattle.battle!.enemyIntents)
      ) {
        observedDelta = true;
      }

      // 2. Turn 1 combat (direct damage, incoming damage downside, on-hit status/weakness/heal, echo discharge)
      const relicT1 = step({ ...baseBattle, relics: relicArr }, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      if (
        JSON.stringify(relicT1.battle?.enemies) !== JSON.stringify(baseT1.battle?.enemies) ||
        JSON.stringify(relicT1.party.members[0]?.statuses) !==
          JSON.stringify(baseT1.party.members[0]?.statuses) ||
        relicT1.party.members[0]?.hp !== baseT1.party.members[0]?.hp
      ) {
        observedDelta = true;
      }

      // 2b. Incoming enemy strike scaling (verify `on_damaged` `reduce_damage_taken_bp` even if F1 foe uses a buff on Turn 1)
      if (!observedDelta) {
        const attackerFoe = baseBattle.battle!.enemies[0]!;
        const strikeProbeBase: RunState = {
          ...baseBattle,
          battle: {
            ...baseBattle.battle!,
            enemies: [{ ...attackerFoe, hp: 200, maxHp: 200, atk: 40, spd: 99, skillIds: ['basic_strike'] }],
            enemyIntents: [
              {
                actorUid: attackerFoe.uid,
                skillId: 'basic_strike',
                targetSide: 'player',
                targetRow: 'front',
                estimatedDamage: 20,
              },
            ],
          },
        };
        const baseIncoming = step(strikeProbeBase, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        const relicIncoming = step(
          { ...strikeProbeBase, relics: relicArr },
          { type: 'use_skill', skillIndex: 0 },
          CONTENT_PACK,
        );
        if (
          relicIncoming.party.members[0]?.hp !== baseIncoming.party.members[0]?.hp ||
          relicIncoming.party.members[0]?.shield !== baseIncoming.party.members[0]?.shield
        ) {
          observedDelta = true;
        }
      }

      // 3. Shield break (on_break weakness)
      const relicBreakT1 = step(
        { ...baseBreakBattle, relics: relicArr },
        { type: 'use_skill', skillIndex: 0 },
        CONTENT_PACK,
      );
      if (relicBreakT1.battle?.enemies[0]?.weakness !== baseBreakT1.battle?.enemies[0]?.weakness) {
        observedDelta = true;
      }

      // 4. Descend (floor heal delta, vision radius, floor hostility)
      const relicDescended = step({ ...baseDescendReady, relics: relicArr }, { type: 'descend' }, CONTENT_PACK);
      if (
        relicDescended.party.members[0]!.hp !== baseDescended.party.members[0]!.hp ||
        relicDescended.dungeon.visionRadius !== baseDescended.dungeon.visionRadius ||
        relicDescended.floorHostility !== baseDescended.floorHostility
      ) {
        observedDelta = true;
      }
      // Guarantee fainted member always revives cleanly with >= 1 HP even under floor-drain relics
      expect(relicDescended.party.members[1]!.hp).toBeGreaterThanOrEqual(1);

      // 5. Shrine pickup modify_max_hp_bp (v1.3 lossless maxHp scaling)
      const scaledPickup = applyRelicPickupMaxHpMod(baseRun.party, def.id, CONTENT_PACK);
      if (scaledPickup.members[0]!.maxHp !== baseRun.party.members[0]!.maxHp) {
        observedDelta = true;
      }

      if (!observedDelta) {
        unverifiedRelics.push(def.id);
      }
    }

    expect(unverifiedRelics).toEqual([]);
  });

  it('verifies all 9 rescued build-around relics (5cc05fb) in their intended squads under src/sim', () => {
    const rescued: readonly {
      readonly relicId: string;
      readonly squad: readonly [string, string, string];
      readonly skillIndex?: number;
      readonly check: (ctx: {
        readonly baseEnter: RunState;
        readonly relicEnter: RunState;
        readonly baseT1: RunState;
        readonly relicT1: RunState;
        readonly baseDescend: RunState;
        readonly relicDescend: RunState;
      }) => void;
    }[] = [
      {
        relicId: 'relic_war_drum',
        squad: ['seal_stele', 'ember_shrine', 'corrode_salt'],
        check: ({ baseDescend, relicDescend }) => {
          // +17% extra between-floor healing on descend
          expect(relicDescend.party.members[0]!.hp).toBeGreaterThan(baseDescend.party.members[0]!.hp);
        },
      },
      {
        relicId: 'relic_bronze_clepsydra',
        squad: ['seal_script', 'seal_jade', 'echo_well'],
        check: ({ baseT1, relicT1 }) => {
          // Lossless v1.3 clanFilter:'seal' +34% damage amplifier lowers enemy HP faster (deduplicated from relic_seal_tablet)
          expect(relicT1.battle!.enemies[0]!.hp).toBeLessThan(baseT1.battle!.enemies[0]!.hp);
        },
      },
      {
        relicId: 'relic_ember_wick',
        squad: ['ember_candle', 'ember_kiln', 'ember_brazier'],
        check: ({ baseT1, relicT1, baseEnter, relicEnter }) => {
          // +1 extra ember stack on self, -2400 pact tradeoff
          expect(getStacks(relicT1.party.members[0], 'ember')).toBe(
            getStacks(baseT1.party.members[0], 'ember') + 1,
          );
          expect(relicEnter.battle!.pactFactors.chanceBp).toBe(
            baseEnter.battle!.pactFactors.chanceBp - 2400,
          );
        },
      },
      {
        relicId: 'relic_seal_tablet',
        squad: ['seal_edict', 'seal_vermilion', 'seal_script'],
        check: ({ baseEnter, relicEnter, baseT1, relicT1 }) => {
          // Lossless v1.3: seal_edict triggers seal_decree (on_enter: +2 -> +4) AND seal_etch (T1: +2 -> +4)
          expect(getStacks(relicEnter.battle!.enemies[0], 'seal')).toBe(
            getStacks(baseEnter.battle!.enemies[0], 'seal') + 2,
          );
          expect(getStacks(relicT1.battle!.enemies[0], 'seal')).toBe(
            getStacks(baseT1.battle!.enemies[0], 'seal') + 4,
          );
          expect(relicT1.battle!.enemies[0]!.hp).toBeGreaterThanOrEqual(baseT1.battle!.enemies[0]!.hp);
        },
      },
      {
        relicId: 'relic_abyss_inkstone',
        squad: ['echo_tide', 'corrode_abyss', 'ember_phosphor'],
        check: ({ baseT1, relicT1 }) => {
          // Lossless v1.3 elementFilter:'water' +38% burst offense on echo_tide's echo_surge lowers enemy HP faster
          expect(relicT1.battle!.enemies[0]!.hp).toBeLessThan(baseT1.battle!.enemies[0]!.hp);
        },
      },
      {
        relicId: 'relic_jade_pendant',
        squad: ['echo_eave', 'corrode_rust', 'seal_script'],
        check: ({ baseT1, relicT1, baseDescend, relicDescend }) => {
          // +38% burst offense with -13% floor heal tradeoff
          expect(relicT1.battle!.enemies[0]!.hp).toBeLessThan(baseT1.battle!.enemies[0]!.hp);
          expect(relicDescend.party.members[0]!.hp).toBeLessThan(baseDescend.party.members[0]!.hp);
        },
      },
      {
        relicId: 'relic_offering_bowl',
        squad: ['seal_ink', 'echo_well', 'corrode_moss'],
        check: ({ baseEnter, relicEnter }) => {
          // +1400 bp pact bonus with +12% incoming damage risk reflected in intent
          expect(relicEnter.battle!.pactFactors.chanceBp).toBe(
            baseEnter.battle!.pactFactors.chanceBp + 1400,
          );
          expect(relicEnter.battle!.enemyIntents[0]!.estimatedDamage).toBeGreaterThan(
            baseEnter.battle!.enemyIntents[0]!.estimatedDamage,
          );
        },
      },
      {
        relicId: 'relic_well_chime',
        squad: ['corrode_moss', 'corrode_abyss', 'echo_well'],
        skillIndex: 2,
        check: ({ baseT1, relicT1, baseEnter, relicEnter }) => {
          // Lossless v1.3 triggerStatusId:'weakness': uni_moss_dew applies +1 extra weakness, +15 hostility tradeoff
          expect(relicT1.battle!.enemies[0]!.weakness).toBe(baseT1.battle!.enemies[0]!.weakness + 1);
          expect(relicEnter.battle!.enemies[0]!.hostility).toBe(
            baseEnter.battle!.enemies[0]!.hostility + 15,
          );
        },
      },
      {
        relicId: 'relic_still_incense',
        squad: ['corrode_moss', 'corrode_abyss', 'corrode_fume'],
        check: ({ baseT1, relicT1 }) => {
          // Rare +2 corrode on hit accelerates corrode stacking & DoT (outscales Common/Uncommon +1)
          expect(getStacks(relicT1.battle!.enemies[0], 'corrode')).toBe(
            getStacks(baseT1.battle!.enemies[0], 'corrode') + 2,
          );
        },
      },
    ];

    for (const item of rescued) {
      const baseRun = createRun(10001, {
        starterParty: item.squad.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
      });
      const relicRun: RunState = { ...baseRun, relics: [makeRelic(item.relicId)] };
      const skillIndex = item.skillIndex ?? 0;

      const baseEnter = walkToFirstEncounter(baseRun, CONTENT_PACK);
      const relicEnter = walkToFirstEncounter(relicRun, CONTENT_PACK);
      const baseT1 = step(baseEnter, { type: 'use_skill', skillIndex }, CONTENT_PACK);
      const relicT1 = step(relicEnter, { type: 'use_skill', skillIndex }, CONTENT_PACK);

      const damagedStairs: RunState = {
        ...baseRun,
        party: {
          ...baseRun.party,
          members: baseRun.party.members.map((m) => ({ ...m, hp: Math.floor(m.maxHp / 2) })),
        },
        dungeon: {
          ...baseRun.dungeon,
          playerPos: baseRun.dungeon.stairsPos,
          stairsUnlocked: true,
        },
      };
      const baseDescend = step(damagedStairs, { type: 'descend' }, CONTENT_PACK);
      const relicDescend = step({ ...damagedStairs, relics: [makeRelic(item.relicId)] }, { type: 'descend' }, CONTENT_PACK);

      item.check({ baseEnter, relicEnter, baseT1, relicT1, baseDescend, relicDescend });
    }
  });

  it('enforces live CONTENT_PACK v1.3 lossless scoping (elementFilter & self_hp_cost_mult without cross-element bleed)', () => {
    // 1. relic_cold_iron_awl (+28% metal damage): boosts echo_eave (metal) but does NOT boost corrode_moss (wood)
    const metalBase = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK }),
      CONTENT_PACK,
    );
    const metalNoRelic = step(metalBase, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const metalWithAwl = step(
      { ...metalBase, relics: [makeRelic('relic_cold_iron_awl')] },
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    const metalHit0 = metalNoRelic.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'echo_bell',
    );
    const metalHit1 = metalWithAwl.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'echo_bell',
    );
    expect(metalHit1?.type === 'attack_resolved' ? metalHit1.damage : 0).toBeGreaterThan(
      metalHit0?.type === 'attack_resolved' ? metalHit0.damage : 999,
    );

    const woodBase = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'corrode_moss' }], content: CONTENT_PACK }),
      CONTENT_PACK,
    );
    const woodNoRelic = step(woodBase, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const woodWithAwl = step(
      { ...woodBase, relics: [makeRelic('relic_cold_iron_awl')] },
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    const woodHit0 = woodNoRelic.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'corrode_spore',
    );
    const woodHit1 = woodWithAwl.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'corrode_spore',
    );
    expect(woodHit1?.type === 'attack_resolved' ? woodHit1.damage : -1).toBe(
      woodHit0?.type === 'attack_resolved' ? woodHit0.damage : -2,
    );

    // 2. relic_blood_wick_bowl (self_hp_cost_mult 0.45 -> -5500 bp): cuts ember_candle ember_sear HP recoil by 55%
    const emberBase = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'ember_candle' }], content: CONTENT_PACK }),
      CONTENT_PACK,
    );
    const emberNoBowl = step(emberBase, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const emberWithBowl = step(
      { ...emberBase, relics: [makeRelic('relic_blood_wick_bowl')] },
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    expect(emberWithBowl.party.members[0]!.hp).toBeGreaterThan(emberNoBowl.party.members[0]!.hp);
  });

  it('ignores inactive relics, resists malformed NaN/prototype definitions, and stays deterministic + pure under deepFreeze & JSON round-trip', () => {
    const poisonedRelic: RelicDef = {
      id: 'test_poisoned',
      name: '残缺试印',
      description: '边界防护测试',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '',
      downsideSummary: '',
      effects: [
        { hook: 'on_hit', op: { op: 'add_damage_bp', value: Number.NaN } },
        {
          hook: 'on_hit',
          triggerStatusId: '__proto__',
          op: { op: 'apply_status', statusId: '__proto__', stacks: Number.POSITIVE_INFINITY, duration: 3, target: 'enemy' },
        },
      ],
      dungeonMod: { visionRadiusDelta: Number.NaN },
    };
    const pack = makeSyntheticContent([poisonedRelic]);

    const runA = createRun(424242, {
      starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_stone_shell'] }],
      content: pack,
    });
    const inactiveEnter = walkToFirstEncounter(
      { ...runA, relics: [makeRelic('relic_bronze_ruler', false), makeRelic('test_poisoned', true)] },
      pack,
    );
    const plainEnter = walkToFirstEncounter(runA, pack);
    // Inactive relic_bronze_ruler grants 0 shield; NaN values degrade to 0 (no-op, never -75% penalty!)
    expect(inactiveEnter.party.members[0]!.shield).toBe(plainEnter.party.members[0]!.shield);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Determinism + deepFreeze purity + JSON round-trip with multiple active relics
    const activeRun: RunState = {
      ...runA,
      relics: [
        makeRelic('relic_bronze_ruler'),
        makeRelic('relic_corrode_censer'),
        makeRelic('relic_echo_bell'),
      ],
    };
    const battleA = deepFreeze(walkToFirstEncounter(activeRun, CONTENT_PACK));
    const battleB = deepFreeze(
      JSON.parse(JSON.stringify(walkToFirstEncounter(activeRun, CONTENT_PACK))) as RunState,
    );
    const afterA = step(battleA, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const afterB = step(battleB, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(stateHash(afterA)).toBe(stateHash(afterB));
  });

  it('supports legacy basic_strike attacks (skillIds: []), standalone dungeonMod.floorHostilityDelta, and safe >=1 HP on_hit drain', () => {
    const extraPack = makeSyntheticContent([
      {
        id: 'test_floor_hostility_only',
        name: '惊夜铜铃',
        description: '仅增层敌意',
        category: 'dungeon',
        rarity: 'common',
        synergyTags: [],
        upsideSummary: '',
        downsideSummary: '过层敌意+12',
        effects: [],
        dungeonMod: { floorHostilityDelta: 12 },
      },
      {
        id: 'test_on_hit_drain',
        name: '反噬刃',
        description: '命中反噬20%气血',
        category: 'combat',
        rarity: 'common',
        synergyTags: [],
        upsideSummary: '+20%伤',
        downsideSummary: '命中反噬',
        effects: [{ hook: 'on_hit', op: { op: 'add_damage_bp', value: 2000 } }],
        downside: { hook: 'on_hit', op: { op: 'drain_hp_bp', value: 2000, target: 'self' } },
      },
    ]);

    const pinnedExtraPack = withPinnedFloor1Encounter(extraPack);
    const legacyBase = createRun(10001, {
      starterParty: [{ speciesId: 'starter_echo' }],
      content: pinnedExtraPack,
    });
    const battle0 = withEnemyShield(walkToFirstEncounter(legacyBase, pinnedExtraPack), 2);
    const battle1: RunState = {
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m) => ({ ...m, hp: 2, shield: 50 })),
      },
      relics: [makeRelic('relic_shatter_net'), makeRelic('test_on_hit_drain')],
    };

    const res0 = step(battle0, { type: 'use_skill', skillIndex: 0 }, extraPack);
    const res1 = step(battle1, { type: 'use_skill', skillIndex: 0 }, extraPack);
    // Legacy attack breaks shield and applies relic_shatter_net (+2 weakness vs 0 base under Option B)
    expect(res0.battle!.enemies[0]!.weakness).toBe(0);
    expect(res1.battle!.enemies[0]!.weakness).toBe(2);
    // on_hit drain_hp_bp clamps safely to >= 1 HP (never self-KO)
    expect(res1.party.members[0]!.hp).toBe(1);
    // Direct hit damage boosted by +2000 bp
    const hit0 = res0.lastEvents.find((e) => e.type === 'attack_resolved' && e.actorUid === battle0.party.members[0]!.uid);
    const hit1 = res1.lastEvents.find((e) => e.type === 'attack_resolved' && e.actorUid === battle1.party.members[0]!.uid);
    expect(hit1?.type === 'attack_resolved' ? hit1.damage : 0).toBeGreaterThan(
      hit0?.type === 'attack_resolved' ? hit0.damage : 999,
    );

    // Standalone dungeonMod.floorHostilityDelta applies on descend without double-counting relics that also use on_battle_start
    const onStairs: RunState = {
      ...legacyBase,
      relics: [makeRelic('test_floor_hostility_only'), makeRelic('relic_night_lantern')],
      dungeon: {
        ...legacyBase.dungeon,
        playerPos: legacyBase.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    };
    const floor2 = step(onStairs, { type: 'descend' }, extraPack);
    // Only test_floor_hostility_only (+12) applies to floorHostility; relic_night_lantern applies via on_battle_start (no double count!)
    expect(floor2.floorHostility).toBe(12);
  });

  it('applies relic offenseBp/defenseBp to passive executions, scopes affix triggerStatusId/selfHpCost/weakness, preserves battle-start target & shield_broken ordering, and hardens NaN/multi-op boundaries (RedTeam R1 #1-#8)', () => {
    const extraRelics: RelicDef[] = [
      {
        id: 'rt_scoped_hp_cost',
        name: '火限灯',
        description: '首回合火系燃血减半',
        category: 'combat',
        rarity: 'rare',
        synergyTags: ['ember'],
        upsideSummary: '',
        downsideSummary: '',
        effects: [
          {
            hook: 'on_hit',
            elementFilter: 'fire',
            oncePerBattle: true,
            op: { op: 'modify_self_hp_cost_bp', value: -5000 },
          },
        ],
      },
      {
        id: 'rt_weakness_trigger',
        name: '破绽镜',
        description: '施加虚弱时+1层',
        category: 'combat',
        rarity: 'rare',
        synergyTags: ['weakness'],
        upsideSummary: '',
        downsideSummary: '',
        effects: [
          {
            hook: 'on_hit',
            triggerStatusId: 'weakness',
            op: { op: 'apply_weakness', stacks: 1, target: 'enemy' },
          },
        ],
      },
      {
        id: 'rt_battle_start_enemy_corrode_and_self_weak',
        name: '启战蚀印',
        description: '开战敌蚀+2且己弱+1',
        category: 'combat',
        rarity: 'rare',
        synergyTags: ['corrode'],
        upsideSummary: '',
        downsideSummary: '',
        effects: [
          {
            hook: 'on_battle_start',
            op: { op: 'apply_status', statusId: 'corrode', stacks: 2, duration: 3, target: 'enemy' },
          },
        ],
        downside: {
          hook: 'on_battle_start',
          op: { op: 'apply_weakness', stacks: 1, target: 'self' },
        },
      },
      {
        id: 'rt_double_max_hp_cut',
        name: '双损试器',
        description: '两段-5000上限夹紧至-5000',
        category: 'combat',
        rarity: 'common',
        synergyTags: [],
        upsideSummary: '',
        downsideSummary: '',
        effects: [{ hook: 'on_floor_enter', op: { op: 'modify_max_hp_bp', value: -5000 } }],
        downside: { hook: 'on_floor_enter', op: { op: 'modify_max_hp_bp', value: -5000 } },
      },
    ];
    const extraAffixes: AffixDef[] = [
      {
        id: 'rt_affix_scoped_corrode',
        name: '首蚀',
        description: '蚀族首回合施蚀+1层',
        rarity: 'rare',
        effects: [
          {
            hook: 'on_hit',
            clanFilter: 'corrode',
            oncePerBattle: true,
            triggerStatusId: 'corrode',
            op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 3, target: 'enemy' },
          },
        ],
      },
    ];
    const pack: ContentPack = withPinnedFloor1Encounter({
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...extraRelics],
      affixes: [...CONTENT_PACK.affixes, ...extraAffixes],
    });

    // #1: Passive execution respects player offenseBp (echo_eave's EOT echo_wind) and enemy defenseBp
    const echoBase = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'echo_eave' }], content: pack }),
      pack,
    );
    const echoP0 = step(echoBase, { type: 'use_skill', skillIndex: 0 }, pack);
    const echoP1 = step({ ...echoBase, relics: [makeRelic('relic_jade_pendant')] }, { type: 'use_skill', skillIndex: 0 }, pack);
    const wind0 = echoP0.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_wind');
    const wind1 = echoP1.lastEvents.find((e) => e.type === 'attack_resolved' && e.skillId === 'echo_wind');
    expect(wind1?.type === 'attack_resolved' ? wind1.damage : 0).toBeGreaterThan(
      wind0?.type === 'attack_resolved' ? wind0.damage : 999,
    );
    // Enemy passive hit (enemy echo_eave casting echo_wind at EOT) respects defenseBp
    const enemyEchoBattle: RunState = {
      ...echoBase,
      battle: {
        ...echoBase.battle!,
        enemies: [
          {
            ...echoBase.battle!.enemies[0]!,
            speciesId: 'echo_eave',
            clan: 'echo',
            element: 'metal',
            atk: 20,
            hp: 100,
            maxHp: 100,
            shield: 0,
            skillIds: ['echo_bell', 'echo_wind'],
          },
        ],
      },
    };
    const defBase = step(enemyEchoBattle, { type: 'use_skill', skillIndex: 0 }, pack);
    const defCauldron = step(
      { ...enemyEchoBattle, relics: [makeRelic('relic_bronze_cauldron')] },
      { type: 'use_skill', skillIndex: 0 },
      pack,
    );
    const foeWindBase = defBase.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'echo_wind' && e.actorUid === enemyEchoBattle.battle!.enemies[0]!.uid,
    );
    const foeWindCauldron = defCauldron.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'echo_wind' && e.actorUid === enemyEchoBattle.battle!.enemies[0]!.uid,
    );
    expect(foeWindCauldron?.type === 'attack_resolved' ? foeWindCauldron.damage : 999).toBeLessThan(
      foeWindBase?.type === 'attack_resolved' ? foeWindBase.damage : 0,
    );

    // #2: Affix triggerStatusId + clanFilter + oncePerBattle boosts corrode skill T1, never leaks on echo_eave, stops T2
    const leakTest = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'echo_eave', affixes: ['rt_affix_scoped_corrode'] }],
        content: pack,
      }),
      pack,
    );
    const leakAfter = step(leakTest, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(leakAfter.lastEvents.some((e) => e.type === 'status_applied' && e.statusId === 'corrode')).toBe(false);

    const corrodeAffixBattle = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'corrode_moss', affixes: ['rt_affix_scoped_corrode'] }],
        content: pack,
      }),
      pack,
    );
    const cT1 = step(corrodeAffixBattle, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const cT1Evt = cT1.lastEvents.find(
      (e) => e.type === 'status_applied' && e.targetUid === corrodeAffixBattle.battle!.enemies[0]!.uid && e.statusId === 'corrode',
    );
    expect(cT1Evt?.type === 'status_applied' ? cT1Evt.stacks : 0).toBe(3); // base 2 + 1 from affix T1
    const cT2 = step(cT1, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const cT2Evt = cT2.lastEvents.find(
      (e) => e.type === 'status_applied' && e.targetUid === corrodeAffixBattle.battle!.enemies[0]!.uid && e.statusId === 'corrode',
    );
    expect(cT2Evt?.type === 'status_applied' ? cT2Evt.stacks : 0).toBe(2); // T2 oncePerBattle expired

    // #3: modify_self_hp_cost_bp honors elementFilter & oncePerBattle (blocks T2 when hp == baseCost)
    const emberBattle = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'ember_candle' }], content: pack }),
      pack,
    );
    const baseHpCost = Math.max(1, Math.floor((emberBattle.party.members[0]!.maxHp * 1000) / 10000));
    const emberLowT1: RunState = {
      ...emberBattle,
      party: {
        ...emberBattle.party,
        members: emberBattle.party.members.map((m) => ({ ...m, hp: baseHpCost, shield: 50 })),
      },
      relics: [makeRelic('rt_scoped_hp_cost')],
    };
    const emberT1Cast = step(emberLowT1, { type: 'use_skill', skillIndex: 1 }, pack);
    expect(emberT1Cast.phase).toBe('battle');
    expect(emberT1Cast.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
    expect(emberT1Cast.battle?.triggeredOnceKeys?.length).toBeGreaterThan(0);
    // After consuming oncePerBattle on T1, returning to hp == baseHpCost on T2 is blocked as insufficient_hp
    const emberLowAfterConsume: RunState = {
      ...emberT1Cast,
      party: {
        ...emberT1Cast.party,
        members: emberT1Cast.party.members.map((m) => ({ ...m, hp: baseHpCost })),
      },
    };
    const emberT2Blocked = step(emberLowAfterConsume, { type: 'use_skill', skillIndex: 1 }, pack);
    expect(emberT2Blocked.lastEvents[0]).toMatchObject({ type: 'action_ignored', reason: 'insufficient_hp' });

    // #4: triggerStatusId: 'weakness' boosts detonate_status (bonusEffect: 'weakness') AND legacy probe_weakness
    const legacyWeakBattle = withEnemyShield(
      walkToFirstEncounter(createRun(10001, { starterParty: [{ speciesId: 'starter_echo' }], content: pack }), pack),
      0,
    );
    const lw0 = step(legacyWeakBattle, { type: 'use_skill', skillIndex: 1 }, pack);
    const lw1 = step({ ...legacyWeakBattle, relics: [makeRelic('rt_weakness_trigger')] }, { type: 'use_skill', skillIndex: 1 }, pack);
    expect(lw1.battle!.enemies[0]!.weakness).toBe(lw0.battle!.enemies[0]!.weakness + 1);

    const detWeakBase = walkToFirstEncounter(
      createRun(10001, { starterParty: [{ speciesId: 'corrode_moss' }], content: pack }),
      pack,
    );
    const primedCorrode: RunState = {
      ...detWeakBase,
      battle: {
        ...detWeakBase.battle!,
        enemies: detWeakBase.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 100, maxHp: 100, shield: 0, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] } : e,
        ),
      },
    };
    // corrode_moss skillIndex 1 is corrode_bloom (detonate_status bonusEffect:'weakness' + apply_status weakness)
    const dw0 = step(primedCorrode, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack);
    const dw1 = step({ ...primedCorrode, relics: [makeRelic('rt_weakness_trigger')] }, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack);
    expect(dw1.battle!.enemies[0]!.weakness).toBeGreaterThan(dw0.battle!.enemies[0]!.weakness);

    // #5: on_battle_start apply_status target:'enemy' hits enemies (never self) and weakness emits weakness_applied
    const bsRun = createRun(10001, { starterParty: [{ speciesId: 'echo_eave' }], content: pack });
    const bsEnter = walkToFirstEncounter(
      { ...bsRun, relics: [makeRelic('rt_battle_start_enemy_corrode_and_self_weak')] },
      pack,
    );
    expect(getStacks(bsEnter.party.members[0], 'corrode')).toBe(0);
    expect(getStacks(bsEnter.battle!.enemies[0], 'corrode')).toBe(2);
    expect(bsEnter.party.members[0]!.weakness).toBe(1);
    expect(
      bsEnter.lastEvents.some((e) => e.type === 'weakness_applied' && e.targetUid === bsEnter.party.members[0]!.uid),
    ).toBe(true);
    expect(
      bsEnter.lastEvents.some((e) => e.type === 'status_applied' && e.statusId === 'weakness'),
    ).toBe(false);

    // #6: Clamped multi-op modify_max_hp_bp + NaN guards on exported helpers
    const corruptedParty = {
      ...bsRun.party,
      members: bsRun.party.members.map((m) => ({ ...m, maxHp: 100, hp: Number.NaN })),
    };
    const modParty = applyRelicPickupMaxHpMod(corruptedParty, 'rt_double_max_hp_cut', pack);
    expect(modParty.members[0]!.maxHp).toBe(50); // clamped at -5000 bp (not collapsed to 1)
    expect(modParty.members[0]!.hp).toBe(0); // NaN hp never survives as NaN
    expect(adjustSkillHpCostByRelics(Number.NaN, -5000)).toBe(0);
    const pactNeutral = computePactFactors(bsEnter.battle!.enemies[0]!, bsEnter.party, 0, false, false, 1, pack, 0, Number.NaN);
    const pactZero = computePactFactors(bsEnter.battle!.enemies[0]!, bsEnter.party, 0, false, false, 1, pack, 0, 0);
    expect(pactNeutral.chanceBp).toBe(pactZero.chanceBp);
    const echoEvts: SimEvent[] = [];
    const echoNaN = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [{ ...bsEnter.party.members[0]!, statuses: [{ id: 'pending_echo', stacks: 10, duration: 0 }] }],
      activeIndex: 0,
      enemies: [{ ...bsEnter.battle!.enemies[0]!, hp: 50, maxHp: 50, shield: 0 }],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: echoEvts,
      echoDamageBp: Number.NaN,
      defenseBp: Number.NaN,
    });
    expect(echoNaN.damageDealt).toBe(10); // neutral 10000 bp fallback, NOT 2500 bp

    // #7 & #8: selectEnemySkill accepts defenseBp, and dischargePendingEcho emits shield_broken BEFORE weakness_applied
    const enemySkill = selectEnemySkill(
      bsEnter.battle!.enemies[0]!,
      bsEnter.battle!.enemies,
      bsEnter.party.members[0],
      1,
      {},
      pack,
      bsEnter.party.members,
      8800,
    );
    expect(enemySkill.skillId.length).toBeGreaterThan(0);

    const orderEvts: SimEvent[] = [];
    dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [{ ...bsEnter.party.members[0]!, statuses: [{ id: 'pending_echo', stacks: 15, duration: 0 }] }],
      activeIndex: 0,
      enemies: [{ ...bsEnter.battle!.enemies[0]!, hp: 50, maxHp: 50, shield: 5 }],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: orderEvts,
      breakWeaknessEnemyStacks: 2,
    });
    const breakIdx = orderEvts.findIndex((e) => e.type === 'shield_broken');
    const weakIdx = orderEvts.findIndex((e) => e.type === 'weakness_applied');
    expect(breakIdx).toBeGreaterThanOrEqual(0);
    expect(weakIdx).toBeGreaterThan(breakIdx);
  });

  it('[P0-2] tracks oncePerBattle per-unit consumption across turns, bench switch-ins, non-matching Turn-1 casts, same-turn active+passive, and JSON save round-trips', () => {
    // 1. Defect A1: Bench ally (corrode_moss + affix_deep_miasma) switches in on Turn 1 -> first corrode_spore on Turn 2 MUST get +1 (3), Turn 3 gets base (2)
    const benchRun = createRun(10001, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss', affixes: ['affix_deep_miasma'] },
      ],
      content: CONTENT_PACK,
    });
    const benchBattle = walkToFirstEncounter(benchRun, CONTENT_PACK);
    const foeUid = benchBattle.battle!.enemies[0]!.uid;
    const afterSwitchT1 = step(
      deepFreeze(withEnemyShield(benchBattle, 0)),
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitchT1.battle!.turn).toBe(2);
    const benchCastT2 = step(
      deepFreeze(afterSwitchT1),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const benchT2Corrode = benchCastT2.lastEvents
      .filter((e) => e.type === 'status_applied' && e.targetUid === foeUid && e.statusId === 'corrode')
      .map((e) => (e.type === 'status_applied' ? e.stacks : 0));
    expect(benchT2Corrode).toEqual([3]); // base 2 + 1 oncePerBattle on Turn 2!

    const benchCastT3 = step(
      deepFreeze(benchCastT2),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const benchT3Corrode = benchCastT3.lastEvents
      .filter((e) => e.type === 'status_applied' && e.targetUid === foeUid && e.statusId === 'corrode')
      .map((e) => (e.type === 'status_applied' ? e.stacks : 0));
    expect(benchT3Corrode).toEqual([2]); // consumed!

    // 2. Defect A2: Lead casts non-matching skill (uni_moss_dew, skillIndex 2) on Turn 1 -> Turn 2 corrode_spore STILL triggers +1 (3), Turn 3 gets base (2)
    const leadNonMatch = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'corrode_moss', affixes: ['affix_deep_miasma'] }],
        content: CONTENT_PACK,
      }),
      CONTENT_PACK,
    );
    const leadFoeUid = leadNonMatch.battle!.enemies[0]!.uid;
    const afterHealT1 = step(
      deepFreeze(withEnemyShield(leadNonMatch, 0)),
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterHealT1.battle!.turn).toBe(2);
    const afterCorrodeT2 = step(
      deepFreeze(afterHealT1),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const leadT2Corrode = afterCorrodeT2.lastEvents
      .filter((e) => e.type === 'status_applied' && e.targetUid === leadFoeUid && e.statusId === 'corrode')
      .map((e) => (e.type === 'status_applied' ? e.stacks : 0));
    expect(leadT2Corrode).toEqual([3]);

    // 3. Defect B: corrode_abyss + affix_deep_miasma casting corrode_spore + triggering on_turn_end corrode_seep in Turn 1
    //    MUST NOT double-trigger -> enemy corrode applications in Turn 1 must be [3, 1], NOT [3, 2]!
    const abyssBattleBase = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'corrode_abyss', affixes: ['affix_deep_miasma'] }],
        content: CONTENT_PACK,
      }),
      CONTENT_PACK,
    );
    const abyssBattle: RunState = {
      ...withEnemyShield(abyssBattleBase, 0),
      battle: {
        ...abyssBattleBase.battle!,
        enemies: abyssBattleBase.battle!.enemies.map((e) => ({ ...e, hp: 160, maxHp: 160, shield: 0 })),
      },
    };
    const abyssFoeUid = abyssBattle.battle!.enemies[0]!.uid;
    const abyssT1 = step(
      deepFreeze(abyssBattle),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const abyssT1Corrode = abyssT1.lastEvents
      .filter((e) => e.type === 'status_applied' && e.targetUid === abyssFoeUid && e.statusId === 'corrode')
      .map((e) => (e.type === 'status_applied' ? e.stacks : 0));
    expect(abyssT1Corrode).toEqual([3, 1]);

    // 4. Mid-battle JSON round-trip preserves consumed oncePerBattle state & identical stateHash
    const reloaded = JSON.parse(JSON.stringify(abyssT1)) as RunState;
    expect(stateHash(reloaded)).toBe(stateHash(abyssT1));
    const abyssT2Direct = step(deepFreeze(abyssT1), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const abyssT2Reload = step(deepFreeze(reloaded), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(stateHash(abyssT2Reload)).toBe(stateHash(abyssT2Direct));
    const abyssT2Corrode = abyssT2Reload.lastEvents
      .filter((e) => e.type === 'status_applied' && e.targetUid === abyssFoeUid && e.statusId === 'corrode')
      .map((e) => (e.type === 'status_applied' ? e.stacks : 0));
    expect(abyssT2Corrode).toEqual([2, 1]);

    // 5. Stacking permanent relic_corrode_censer (+1 every cast) with oncePerBattle affix_deep_miasma (+1 first cast):
    //    T1 gets 2 + 1 + 1 = 4, T2 gets 2 + 1 = 3!
    const stackedBattle: RunState = {
      ...withEnemyShield(leadNonMatch, 0),
      relics: [makeRelic('relic_corrode_censer')],
      battle: {
        ...leadNonMatch.battle!,
        enemies: leadNonMatch.battle!.enemies.map((e) => ({ ...e, hp: 160, maxHp: 160, shield: 0 })),
      },
    };
    const stackedT1 = step(deepFreeze(stackedBattle), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const stackedT1Stacks = stackedT1.lastEvents
      .filter((e) => e.type === 'status_applied' && e.targetUid === leadFoeUid && e.statusId === 'corrode')
      .map((e) => (e.type === 'status_applied' ? e.stacks : 0));
    expect(stackedT1Stacks).toEqual([4]);
    const stackedT2 = step(deepFreeze(stackedT1), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const stackedT2Stacks = stackedT2.lastEvents
      .filter((e) => e.type === 'status_applied' && e.targetUid === leadFoeUid && e.statusId === 'corrode')
      .map((e) => (e.type === 'status_applied' ? e.stacks : 0));
    expect(stackedT2Stacks).toEqual([3]);
  });

  it('[P0-2 RedTeam] closes oncePerBattle double-trigger, echo shield/ratio, AoE detonate symmetry, and rejected-cast gaps', () => {
    // 1. Immediate on_break passive (uni_root_crack) MUST NOT double-trigger oncePerBattle add_damage_bp
    const onceDamageRelic: RelicDef = {
      id: 'relic_rt_once_dmg',
      name: '赤印试刃',
      category: 'combat',
      rarity: 'rare',
      description: '单战首击测试遗物',
      synergyTags: ['test'],
      upsideSummary: '首击大幅增伤',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          op: { op: 'add_damage_bp', value: 10000 }, // +100% first hit only
        },
      ],
    };
    const packWithOnceDmg: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, onceDamageRelic],
    };
    const thornBase = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'corrode_thorn', affixes: [] }],
        content: packWithOnceDmg,
      }),
      packWithOnceDmg,
    );
    const makeThornBattle = (withRelic: boolean, enemyShield: number): RunState => ({
      ...thornBase,
      relics: withRelic ? [makeRelic('relic_rt_once_dmg')] : [],
      battle: {
        ...thornBase.battle!,
        enemies: thornBase.battle!.enemies.map((e) => ({
          ...e,
          hp: 200,
          maxHp: 200,
          shield: enemyShield,
          element: 'earth' as const,
          def: 10,
        })),
      },
    });
    // 1A: shield=13 -> strip_shield(12) leaves 1 shield -> corrode_briar hit 1 breaks shield & consumes +100% -> uni_root_crack is UNBOOSTED
    const thornNoRelicA = step(
      deepFreeze(makeThornBattle(false, 13)),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      packWithOnceDmg,
    );
    const thornWithRelicA = step(
      deepFreeze(makeThornBattle(true, 13)),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      packWithOnceDmg,
    );
    const baseRootCrackA = thornNoRelicA.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'uni_root_crack',
    );
    const relicRootCrackA = thornWithRelicA.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'uni_root_crack',
    );
    expect(baseRootCrackA).toBeDefined();
    expect(relicRootCrackA).toBeDefined();
    if (baseRootCrackA?.type === 'attack_resolved' && relicRootCrackA?.type === 'attack_resolved') {
      expect(relicRootCrackA.damage + relicRootCrackA.blockedByShield).toBe(
        baseRootCrackA.damage + baseRootCrackA.blockedByShield,
      );
    }

    // 1B: shield=1 -> strip_shield breaks shield FIRST -> uni_root_crack consumes +100% -> subsequent corrode_briar damage is UNBOOSTED!
    const thornNoRelicB = step(
      deepFreeze(makeThornBattle(false, 1)),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      packWithOnceDmg,
    );
    const thornWithRelicB = step(
      deepFreeze(makeThornBattle(true, 1)),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      packWithOnceDmg,
    );
    const baseBriarDmgB = thornNoRelicB.lastEvents
      .filter((e) => e.type === 'attack_resolved' && e.skillId === 'corrode_briar')
      .reduce((sum, e) => sum + (e.type === 'attack_resolved' ? e.damage + e.blockedByShield : 0), 0);
    const relicBriarDmgB = thornWithRelicB.lastEvents
      .filter((e) => e.type === 'attack_resolved' && e.skillId === 'corrode_briar')
      .reduce((sum, e) => sum + (e.type === 'attack_resolved' ? e.damage + e.blockedByShield : 0), 0);
    expect(baseBriarDmgB).toBeGreaterThan(0);
    expect(relicBriarDmgB).toBe(baseBriarDmgB);

    // 2. Shield-absorbed echo discharge MUST consume oncePerBattle on_turn_end add_damage_bp
    const onceEchoDmgRelic: RelicDef = {
      id: 'relic_rt_once_echo_dmg',
      name: '空谷首鸣',
      category: 'combat',
      rarity: 'rare',
      description: '单战首次回响测试遗物',
      synergyTags: ['echo'],
      upsideSummary: '首次回响增伤',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_turn_end',
          oncePerBattle: true,
          op: { op: 'add_damage_bp', value: 10000 }, // +100% echo discharge once
        },
      ],
    };
    const onceEchoRatioFireRelic: RelicDef = {
      id: 'relic_rt_once_echo_ratio_fire',
      name: '炽音初弦',
      category: 'combat',
      rarity: 'rare',
      description: '单战首次火技余响测试遗物',
      synergyTags: ['echo'],
      upsideSummary: '首次火技余响倍增',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          elementFilter: 'fire',
          oncePerBattle: true,
          op: { op: 'modify_echo_ratio_bp', value: 5000 },
        },
      ],
    };
    const packWithEchoRelics: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, onceEchoDmgRelic, onceEchoRatioFireRelic],
    };
    const tideBase = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'echo_tide', affixes: [] }],
        content: packWithEchoRelics,
      }),
      packWithEchoRelics,
    );
    const tideShieldBattle: RunState = {
      ...tideBase,
      relics: [makeRelic('relic_rt_once_echo_dmg')],
      battle: {
        ...tideBase.battle!,
        enemies: tideBase.battle!.enemies.map((e) => ({
          ...e,
          hp: 200,
          maxHp: 200,
          shield: 200, // Fully absorbs both active hit and EOT echo discharge
        })),
      },
    };
    const tideT1 = step(
      deepFreeze(tideShieldBattle),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      packWithEchoRelics,
    );
    expect(tideT1.battle?.triggeredOnceKeys).toContain('relic:relic_rt_once_echo_dmg:0');
    const tideT1Echo = tideT1.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge',
    );
    const tideT2 = step(
      deepFreeze(tideT1),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      packWithEchoRelics,
    );
    const tideT2Echo = tideT2.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge',
    );
    expect(tideT1Echo?.type === 'attack_resolved').toBe(true);
    expect(tideT2Echo?.type === 'attack_resolved').toBe(true);
    if (tideT1Echo?.type === 'attack_resolved' && tideT2Echo?.type === 'attack_resolved') {
      expect(tideT1Echo.blockedByShield).toBeGreaterThan(tideT2Echo.blockedByShield);
    }

    // 3. oncePerBattle modify_echo_ratio_bp with elementFilter !== actor.element MUST consume on cast
    const crossElemEchoBase: RunState = {
      ...tideBase,
      relics: [makeRelic('relic_rt_once_echo_ratio_fire')],
      party: {
        ...tideBase.party,
        members: tideBase.party.members.map((m, i) =>
          i === 0 ? { ...m, element: 'water' as const, skillIds: ['echo_pluck'] } : m,
        ),
      },
      battle: {
        ...tideBase.battle!,
        enemies: tideBase.battle!.enemies.map((e) => ({ ...e, hp: 200, maxHp: 200, shield: 0 })),
      },
    };
    const crossT1 = step(
      deepFreeze(crossElemEchoBase),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      packWithEchoRelics,
    );
    expect(crossT1.battle?.triggeredOnceKeys).toContain('relic:relic_rt_once_echo_ratio_fire:0');

    // 4. AoE detonate_status (echo_undertow) MUST apply oncePerBattle affix_spirit_calm weakness symmetrically to BOTH enemies
    const aoePinnedPack = withPinnedFloor1Encounter(CONTENT_PACK);
    const aoeBase = walkToFirstEncounter(
      createRun(10001, {
        starterParty: [{ speciesId: 'echo_tide', affixes: ['affix_spirit_calm'] }],
        content: aoePinnedPack,
      }),
      aoePinnedPack,
    );
    const twoFoes = aoeBase.battle!.enemies;
    expect(twoFoes.length).toBeGreaterThanOrEqual(2);
    const aoeSetup: RunState = {
      ...aoeBase,
      party: {
        ...aoeBase.party,
        members: aoeBase.party.members.map((m, i) => (i === 0 ? { ...m, charge: 4 } : m)),
      },
      battle: {
        ...aoeBase.battle!,
        enemies: twoFoes.slice(0, 2).map((e) => ({
          ...e,
          hp: 200,
          maxHp: 200,
          shield: 0,
          weakness: 0,
          element: 'water' as const, // neutral vs water so no advantage weakness interference
          statuses: [{ id: 'echo', stacks: 1, duration: 0 }],
        })),
      },
    };
    const aoeT1 = step(
      deepFreeze(aoeSetup),
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, // echo_undertow
      CONTENT_PACK,
    );
    const weakAppliedByFoe = aoeSetup.battle!.enemies.map((foe) =>
      aoeT1.lastEvents
        .filter((e) => e.type === 'weakness_applied' && e.targetUid === foe.uid)
        .reduce((sum, e) => sum + (e.type === 'weakness_applied' ? e.stacks : 0), 0),
    );
    // Both enemies had 1 echo stack + symmetrical +1 affix_spirit_calm bonus = [2, 2]!
    expect(weakAppliedByFoe).toEqual([2, 2]);

    // 5. Rejected casts (insufficient_charge / insufficient_hp) MUST NOT consume oncePerBattle keys
    const rejectedSetup: RunState = {
      ...aoeSetup,
      party: {
        ...aoeSetup.party,
        members: aoeSetup.party.members.map((m, i) => (i === 0 ? { ...m, charge: 0 } : m)),
      },
    };
    const rejected = step(
      deepFreeze(rejectedSetup),
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(rejected.lastEvents.some((e) => e.type === 'action_ignored' && e.reason === 'insufficient_charge')).toBe(
      true,
    );
    expect(rejected.battle?.triggeredOnceKeys).toBeUndefined();
  });

  it('enforces Nightcodex originality & terminology guardrail across src/sim, src/save, and src/main.ts', () => {
    const walkTs = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkTs(full));
        else if (entry.name.endsWith('.ts')) out.push(full);
      }
      return out;
    };
    const enShort = String.fromCharCode(112, 111, 107, 101);
    const zhFranchise = [
      '\u5b9d\u53ef\u68a6',
      '\u53e3\u888b\u5996\u602a',
      '\u795e\u5947\u5b9d\u8d1d',
      '\u5ba0\u7269\u5c0f\u7cbe\u7075',
    ].join('|');
    const bannedRe = new RegExp(
      `收服|捕获|捕捉|抓捕|图鉴|道馆|训练家|训练师|驯兽|捕兽|精灵|野兽|${zhFranchise}|(?:^|[^a-z])${enShort}`,
      'i',
    );
    const files = [...walkTs(path.resolve('src/sim')), ...walkTs(path.resolve('src/save')), path.resolve('src/main.ts')];
    const violations: string[] = [];
    for (const file of files) {
      fs.readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .forEach((line, idx) => {
          const m = bannedRe.exec(line);
          if (m !== null) {
            violations.push(`${path.relative(process.cwd(), file)}:${idx + 1} -> "${m[0]}"`);
          }
        });
    }
    expect(violations).toEqual([]);
  });
});
