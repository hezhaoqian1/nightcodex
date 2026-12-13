import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type BossBattleState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const ENG_STAT_RE = new RegExp(
  '\\b(?:' + ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') + ')\\b',
);

function walkIntoFirstBattle(seed = 20261213): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const dirs = ['up', 'right', 'down', 'left'] as const;
  for (let i = 0; i < 240 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved);
    if (!enc) break;
    const dx = enc.pos.x - state.dungeon.playerPos.x;
    const dy = enc.pos.y - state.dungeon.playerPos.y;
    const pref: Array<(typeof dirs)[number]> = [];
    if (dx > 0) pref.push('right');
    if (dx < 0) pref.push('left');
    if (dy > 0) pref.push('down');
    if (dy < 0) pref.push('up');
    for (const d of dirs) {
      if (!pref.includes(d)) pref.push(d);
    }
    for (const dir of pref) {
      const next = step(state, { type: 'move', dir }, CONTENT_PACK);
      if (
        next.phase !== 'explore' ||
        next.dungeon.playerPos.x !== state.dungeon.playerPos.x ||
        next.dungeon.playerPos.y !== state.dungeon.playerPos.y
      ) {
        state = next;
        break;
      }
    }
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle for R125-Play-3 test fixture');
  }
  return state;
}

function makeBattleState(
  base: RunState,
  attackerOverride: Partial<CreatureInstance>,
  enemiesOverride: readonly Partial<CreatureInstance>[],
  options?: {
    readonly bossState?: BossBattleState;
    readonly isBoss?: boolean;
  },
): RunState {
  const baseAttacker = base.party.members[0]!;
  const baseEnemy = base.battle!.enemies[0]!;
  const attacker: CreatureInstance = {
    ...baseAttacker,
    hp: 140,
    maxHp: 140,
    shield: 0,
    atk: 18,
    def: 10,
    spd: 30,
    charge: 4,
    maxCharge: 4,
    weakness: 0,
    affixes: [],
    statuses: [],
    ...attackerOverride,
  };
  const enemies: CreatureInstance[] = enemiesOverride.map((ov, idx) => ({
    ...baseEnemy,
    uid: `r125_foe_${idx}`,
    speciesId: idx === 0 ? 'seal_stele' : 'seal_slip',
    clan: 'seal',
    element: 'earth',
    row: idx === 0 ? 'front' : 'back',
    hp: 180,
    maxHp: 180,
    shield: 0,
    atk: 8,
    def: 12,
    spd: 5,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    affixes: [],
    statuses: [],
    skillIds: ['seal_etch'],
    powerScaleBp: 10000,
    ...ov,
  }));
  return {
    ...base,
    relics: [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [attacker, ...base.party.members.slice(1)],
    },
    battle: {
      ...base.battle!,
      isBoss: options?.isBoss ?? false,
      ...(options?.bossState !== undefined ? { bossState: options.bossState } : { bossState: undefined }),
      enemies,
      pactTargetUid: enemies[0]?.uid ?? null,
      skillCooldowns: {},
      triggeredOnceKeys: undefined,
    },
  };
}

function withExtraSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function sumActualDamageOnTarget(
  nextState: RunState,
  actorUid: string,
  targetUid: string,
): number {
  let total = 0;
  for (const ev of nextState.lastEvents) {
    if (ev.type === 'attack_resolved' && ev.actorUid === actorUid && ev.targetUid === targetUid) {
      total += ev.damage + ev.blockedByShield;
    }
  }
  return total;
}

function assertCleanPreviewCopy(summary: string): void {
  expect(summary).not.toMatch(/(?:^|\D)0\+|\+0(?:\D|$)/);
  expect(summary).not.toContain('约 0 伤');
  expect(summary).not.toContain('\u2605');
  expect(summary).not.toContain('掉' + '血');
  expect(summary).not.toMatch(ENG_STAT_RE);
  expect(findForbiddenTerm(summary)).toBeNull();
}

describe('R125-Play-3 [P2]: AOE partial-zero damage preview clarity in liveAdapter', () => {
  const baseBattle = walkIntoFirstBattle(20261213);

  it('1. [K] 余音震律 (echo_shatter) with 2 foes where ONLY back foe has echo -> emits "约 D 余震伤（仅后排）", zero "0+"/" +0", exact engine parity', () => {
    const state = makeBattleState(
      baseBattle,
      {
        clan: 'echo',
        element: 'metal',
        atk: 18,
        charge: 4,
        skillIds: ['echo_bell', 'echo_shatter', 'echo_undertow'],
      },
      [
        { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
        {
          uid: 'foe_back',
          row: 'back',
          element: 'water',
          def: 12,
          hp: 180,
          maxHp: 180,
          shield: 0,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
      ],
    );

    const hashBefore = stateHash(state);
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(stateHash(state)).toBe(hashBefore);

    const shatterPreview = vm.battle?.activeSkills?.[1]?.impactPreview;
    expect(shatterPreview).toBeDefined();
    const afterShatter = step(state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const actorUid = state.party.members[0]!.uid;
    const frontActual = sumActualDamageOnTarget(afterShatter, actorUid, 'foe_front');
    const backActual = sumActualDamageOnTarget(afterShatter, actorUid, 'foe_back');
    expect(frontActual).toBe(0);
    expect(backActual).toBeGreaterThan(0);

    assertCleanPreviewCopy(shatterPreview!.effectSummary);
    expect(shatterPreview!.targetSummary).toBe('命中 敌方全体(2)');
    expect(shatterPreview!.effectSummary).toContain(`约 ${backActual} 余震伤（仅后排）`);
    expect(shatterPreview!.effectSummary).toContain('+1 虚弱');

    // Also verify echo_undertow (pure echo detonate with bonusEffect: 'weakness')
    const undertowPreview = vm.battle?.activeSkills?.[2]?.impactPreview;
    expect(undertowPreview).toBeDefined();
    const afterUndertow = step(state, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const undertowBackActual = sumActualDamageOnTarget(afterUndertow, actorUid, 'foe_back');
    expect(sumActualDamageOnTarget(afterUndertow, actorUid, 'foe_front')).toBe(0);
    expect(undertowBackActual).toBeGreaterThan(0);

    assertCleanPreviewCopy(undertowPreview!.effectSummary);
    expect(undertowPreview!.effectSummary).toContain(`约 ${undertowBackActual} 余震伤（仅后排）`);
  });

  it('2. echo_shatter where ONLY front foe has echo -> "约 D 余震伤（仅前排）"; ambiguous same-row pair -> "仅1敌"', () => {
    const frontOnlyState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        {
          uid: 'foe_front',
          row: 'front',
          element: 'water',
          def: 12,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
        { uid: 'foe_back', row: 'back', element: 'earth', def: 12, hp: 180, maxHp: 180, statuses: [] },
      ],
    );

    const frontVm = projectRunStateToViewModel(frontOnlyState, { content: CONTENT_PACK });
    const frontPreview = frontVm.battle!.activeSkills![0]!.impactPreview!;
    const afterFront = step(frontOnlyState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const actorUid = frontOnlyState.party.members[0]!.uid;
    const frontActual = sumActualDamageOnTarget(afterFront, actorUid, 'foe_front');
    expect(frontActual).toBeGreaterThan(0);
    expect(sumActualDamageOnTarget(afterFront, actorUid, 'foe_back')).toBe(0);

    assertCleanPreviewCopy(frontPreview.effectSummary);
    expect(frontPreview.effectSummary).toContain(`约 ${frontActual} 余震伤（仅前排）`);
    expect(frontPreview.effectSummary).toContain('+1 虚弱');

    // Ambiguous same-row: 2 front foes, only second has echo -> MUST emit 仅1敌 (not 仅前排)
    const twoFrontState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        { uid: 'foe_f0', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, statuses: [] },
        {
          uid: 'foe_f1',
          row: 'front',
          element: 'earth',
          def: 12,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
      ],
    );
    const twoFrontVm = projectRunStateToViewModel(twoFrontState, { content: CONTENT_PACK });
    const twoFrontPreview = twoFrontVm.battle!.activeSkills![0]!.impactPreview!;
    const afterTwoFront = step(twoFrontState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const f1Actual = sumActualDamageOnTarget(afterTwoFront, actorUid, 'foe_f1');
    expect(f1Actual).toBeGreaterThan(0);
    assertCleanPreviewCopy(twoFrontPreview.effectSummary);
    expect(twoFrontPreview.effectSummary).toContain(`约 ${f1Actual} 余震伤（仅1敌）`);
    expect(twoFrontPreview.effectSummary).not.toContain('仅前排');

    // Ambiguous same-row: 2 back foes, only first has echo -> MUST emit 仅1敌 (not 仅后排)
    const twoBackState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        {
          uid: 'foe_b0',
          row: 'back',
          element: 'earth',
          def: 12,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
        { uid: 'foe_b1', row: 'back', element: 'earth', def: 12, hp: 180, maxHp: 180, statuses: [] },
      ],
    );
    const twoBackVm = projectRunStateToViewModel(twoBackState, { content: CONTENT_PACK });
    const twoBackPreview = twoBackVm.battle!.activeSkills![0]!.impactPreview!;
    const afterTwoBack = step(twoBackState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const b0Actual = sumActualDamageOnTarget(afterTwoBack, actorUid, 'foe_b0');
    expect(b0Actual).toBeGreaterThan(0);
    assertCleanPreviewCopy(twoBackPreview.effectSummary);
    expect(twoBackPreview.effectSummary).toContain(`约 ${b0Actual} 余震伤（仅1敌）`);
    expect(twoBackPreview.effectSummary).not.toContain('仅后排');
  });

  it('3. 3-foe partial zero ([0, D1, D2]) -> joins non-zero damages "D1+D2" + "仅2/3敌", zero "0+"', () => {
    const threeFoeState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        { uid: 'foe_0', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, statuses: [] },
        {
          uid: 'foe_1',
          row: 'back',
          element: 'earth',
          def: 14,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
        {
          uid: 'foe_2',
          row: 'back',
          element: 'water',
          def: 10,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 3, duration: 3 }],
        },
      ],
    );

    const vm = projectRunStateToViewModel(threeFoeState, { content: CONTENT_PACK });
    const preview = vm.battle!.activeSkills![0]!.impactPreview!;
    const after = step(threeFoeState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const actorUid = threeFoeState.party.members[0]!.uid;
    const d0 = sumActualDamageOnTarget(after, actorUid, 'foe_0');
    const d1 = sumActualDamageOnTarget(after, actorUid, 'foe_1');
    const d2 = sumActualDamageOnTarget(after, actorUid, 'foe_2');
    expect(d0).toBe(0);
    expect(d1).toBeGreaterThan(0);
    expect(d2).toBeGreaterThan(0);

    assertCleanPreviewCopy(preview.effectSummary);
    expect(preview.targetSummary).toBe('命中 敌方全体(3)');
    expect(preview.effectSummary).toContain(`约 ${d1}+${d2} 余震伤（仅2/3敌）`);
    expect(preview.effectSummary).toContain('+1 虚弱');

    // 3 foes where ONLY 1 of 2 back foes has echo -> 仅1敌 (non-unique back row)
    const threeFoeOneBack = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        { uid: 'foe_0', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, statuses: [] },
        {
          uid: 'foe_1',
          row: 'back',
          element: 'earth',
          def: 14,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
        { uid: 'foe_2', row: 'back', element: 'water', def: 10, hp: 180, maxHp: 180, statuses: [] },
      ],
    );
    const vmOneBack = projectRunStateToViewModel(threeFoeOneBack, { content: CONTENT_PACK });
    const pOneBack = vmOneBack.battle!.activeSkills![0]!.impactPreview!;
    assertCleanPreviewCopy(pOneBack.effectSummary);
    expect(pOneBack.effectSummary).toContain(`约 ${d1} 余震伤（仅1敌）`);
  });

  it('4. Normal AOE (all targets > 0) & single-target echo_shatter preserve 100% backward-compatible "约 D1+D2 伤" / "约 D 伤" format', () => {
    // 4a: echo_shatter when BOTH living foes have echo stacks -> unchanged "约 D1+D2 伤"
    const bothEchoState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter', 'corrode_miasma'] },
      [
        {
          uid: 'foe_front',
          row: 'front',
          element: 'earth',
          def: 12,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
        {
          uid: 'foe_back',
          row: 'back',
          element: 'water',
          def: 12,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
      ],
    );
    const vm = projectRunStateToViewModel(bothEchoState, { content: CONTENT_PACK });
    const shatterPreview = vm.battle!.activeSkills![0]!.impactPreview!;
    const miasmaPreview = vm.battle!.activeSkills![1]!.impactPreview!;
    const actorUid = bothEchoState.party.members[0]!.uid;

    const afterShatter = step(bothEchoState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const sFront = sumActualDamageOnTarget(afterShatter, actorUid, 'foe_front');
    const sBack = sumActualDamageOnTarget(afterShatter, actorUid, 'foe_back');
    expect(sFront).toBeGreaterThan(0);
    expect(sBack).toBeGreaterThan(0);
    expect(shatterPreview.effectSummary).toMatch(new RegExp(`^约 ${sFront}\\+${sBack} 伤`));
    expect(shatterPreview.effectSummary).not.toContain('仅');

    const afterMiasma = step(bothEchoState, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const mFront = sumActualDamageOnTarget(afterMiasma, actorUid, 'foe_front');
    const mBack = sumActualDamageOnTarget(afterMiasma, actorUid, 'foe_back');
    expect(mFront).toBeGreaterThan(0);
    expect(mBack).toBeGreaterThan(0);
    expect(miasmaPreview.effectSummary).toMatch(new RegExp(`^约 ${mFront}\\+${mBack} 伤`));
    expect(miasmaPreview.effectSummary).not.toContain('仅');

    // 4b: Single living enemy with echo stacks -> unchanged single-target "约 D 伤"
    const singleFoeState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        {
          uid: 'foe_solo',
          row: 'front',
          element: 'earth',
          def: 12,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
      ],
    );
    const soloVm = projectRunStateToViewModel(singleFoeState, { content: CONTENT_PACK });
    const soloPreview = soloVm.battle!.activeSkills![0]!.impactPreview!;
    const afterSolo = step(singleFoeState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const soloActual = sumActualDamageOnTarget(afterSolo, actorUid, 'foe_solo');
    expect(soloActual).toBeGreaterThan(0);
    expect(soloPreview.effectSummary).toMatch(new RegExp(`^约 ${soloActual} 伤`));
    expect(soloPreview.effectSummary).not.toContain('余震伤');
  });

  it('5. 0-stack echo_shatter (all targets take 0) preserves "零伤（无鸣可爆）"', () => {
    const zeroState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, statuses: [] },
        { uid: 'foe_back', row: 'back', element: 'water', def: 12, hp: 180, maxHp: 180, statuses: [] },
      ],
    );
    const vm = projectRunStateToViewModel(zeroState, { content: CONTENT_PACK });
    const preview = vm.battle!.activeSkills![0]!.impactPreview!;
    assertCleanPreviewCopy(preview.effectSummary);
    expect(preview.matchupTag).toBeNull();
    expect(preview.effectSummary).toContain('零伤（无鸣可爆）');
    expect(preview.effectSummary).toContain('+1 虚弱');
  });

  it('6. Non-echo pure detonate ("引爆伤"), non-detonate partial-zero ("伤"), shield-break/shred, and boss phase-floor notes preserve clarity', () => {
    // 6a: Non-echo pure detonate_status AOE (corrode) -> "引爆伤"
    const corrodeAoeDetonate: SkillDef = {
      id: 'test_r125_corrode_aoe_detonate',
      name: '群蚀引爆',
      description: '引爆敌全阵蚀层。',
      clan: 'corrode',
      element: 'wood',
      target: 'enemy_all',
      trigger: 'active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 10,
          bonusEffect: 'damage',
        },
      ],
    };

    // 6b: Non-detonate partial-zero AOE: strip_shield AOE + on_break single-target direct damage passive
    const aoeStripOnly: SkillDef = {
      id: 'test_r125_aoe_strip_only',
      name: '全阵剥甲',
      description: '剥除敌方全体护盾。',
      clan: 'seal',
      element: 'metal',
      target: 'enemy_all',
      trigger: 'active',
      effect: 'strip_shield',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'strip_shield', power: 20 }],
    };
    const onBreakDirectStrike: SkillDef = {
      id: 'test_r125_on_break_direct',
      name: '破盾追击',
      description: '破盾时追击目标造成直接伤害。',
      clan: 'seal',
      element: 'metal',
      target: 'enemy_active',
      trigger: 'on_break',
      effect: 'damage',
      power: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16, hits: 1 }],
    };

    const customPack = withExtraSkills([corrodeAoeDetonate, aoeStripOnly, onBreakDirectStrike]);

    // Verify 6a: non-echo pure detonate -> "约 D 引爆伤（仅后排）"
    const corrodeDetState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', atk: 18, skillIds: [corrodeAoeDetonate.id] },
      [
        { uid: 'foe_front', row: 'front', element: 'metal', def: 12, hp: 180, maxHp: 180, statuses: [] },
        {
          uid: 'foe_back',
          row: 'back',
          element: 'earth',
          def: 12,
          hp: 180,
          maxHp: 180,
          statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
        },
      ],
    );
    const corrodeVm = projectRunStateToViewModel(corrodeDetState, { content: customPack });
    const corrodePreview = corrodeVm.battle!.activeSkills![0]!.impactPreview!;
    const afterCorrode = step(corrodeDetState, { type: 'use_skill', skillIndex: 0 }, customPack);
    const actorUid = corrodeDetState.party.members[0]!.uid;
    const corrodeBackActual = sumActualDamageOnTarget(afterCorrode, actorUid, 'foe_back');
    expect(sumActualDamageOnTarget(afterCorrode, actorUid, 'foe_front')).toBe(0);
    expect(corrodeBackActual).toBeGreaterThan(0);

    assertCleanPreviewCopy(corrodePreview.effectSummary);
    expect(corrodePreview.effectSummary).toBe(`约 ${corrodeBackActual} 引爆伤（仅后排）`);

    // Verify 6b: non-detonate partial-zero AOE -> "约 D 伤（仅后排 · 破盾 10→0）"
    const stripBreakState = makeBattleState(
      baseBattle,
      {
        clan: 'seal',
        element: 'metal',
        atk: 18,
        skillIds: [aoeStripOnly.id, onBreakDirectStrike.id],
      },
      [
        { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0 },
        { uid: 'foe_back', row: 'back', element: 'wood', def: 12, hp: 180, maxHp: 180, shield: 10 },
      ],
    );
    const stripVm = projectRunStateToViewModel(stripBreakState, { content: customPack });
    const stripPreview = stripVm.battle!.activeSkills![0]!.impactPreview!;
    const afterStrip = step(stripBreakState, { type: 'use_skill', skillIndex: 0 }, customPack);
    const stripFrontActual = sumActualDamageOnTarget(afterStrip, actorUid, 'foe_front');
    const stripBackActual = sumActualDamageOnTarget(afterStrip, actorUid, 'foe_back');
    expect(stripFrontActual).toBe(0);
    expect(stripBackActual).toBeGreaterThan(0);

    assertCleanPreviewCopy(stripPreview.effectSummary);
    expect(stripPreview.effectSummary).toBe(`约 ${stripBackActual} 伤（仅后排 · 破盾 10→0）`);

    // Verify 6c: echo_shatter partial-zero preserving shield break & shield shred cleanly
    const breakShieldState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
        {
          uid: 'foe_back',
          row: 'back',
          element: 'water',
          def: 12,
          hp: 180,
          maxHp: 180,
          shield: 10,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
      ],
    );
    const breakVm = projectRunStateToViewModel(breakShieldState, { content: CONTENT_PACK });
    const breakPreview = breakVm.battle!.activeSkills![0]!.impactPreview!;
    const afterBreak = step(breakShieldState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const breakBackActual = sumActualDamageOnTarget(afterBreak, actorUid, 'foe_back');
    expect(breakBackActual).toBeGreaterThanOrEqual(10);
    assertCleanPreviewCopy(breakPreview.effectSummary);
    expect(breakPreview.effectSummary).toContain(`约 ${breakBackActual} 余震伤（仅后排 · 破盾 10→0）`);

    const shredShieldState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 18, charge: 4, skillIds: ['echo_shatter'] },
      [
        { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
        {
          uid: 'foe_back',
          row: 'back',
          element: 'water',
          def: 12,
          hp: 180,
          maxHp: 180,
          shield: 60,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        },
      ],
    );
    const shredVm = projectRunStateToViewModel(shredShieldState, { content: CONTENT_PACK });
    const shredPreview = shredVm.battle!.activeSkills![0]!.impactPreview!;
    assertCleanPreviewCopy(shredPreview.effectSummary);
    expect(shredPreview.effectSummary).toContain(
      `约 ${breakBackActual} 余震伤（仅后排 · 削盾 60→${60 - breakBackActual}）`,
    );

    // Verify 6d: Boss phase-floor note ("触转阶线") preserved on partial-zero echo_shatter
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: 'boss_front',
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const bossPartialState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 24, charge: 4, skillIds: ['echo_shatter'] },
      [
        {
          uid: 'boss_front',
          speciesId: 'ember_kiln',
          row: 'front',
          element: 'water',
          def: 10,
          hp: 105,
          maxHp: 200,
          shield: 0,
          statuses: [{ id: 'echo', stacks: 3, duration: 3 }],
        },
        {
          uid: 'add_back',
          speciesId: 'seal_slip',
          row: 'back',
          element: 'earth',
          def: 12,
          hp: 160,
          maxHp: 160,
          shield: 0,
          statuses: [],
        },
      ],
      { bossState, isBoss: true },
    );
    const bossVm = projectRunStateToViewModel(bossPartialState, { content: CONTENT_PACK });
    const bossPreview = bossVm.battle!.activeSkills![0]!.impactPreview!;
    const afterBoss = step(bossPartialState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const bossClampedDmg = sumActualDamageOnTarget(afterBoss, actorUid, 'boss_front');
    expect(bossClampedDmg).toBe(5);
    expect(afterBoss.battle!.enemies.find((e) => e.uid === 'boss_front')!.hp).toBe(100);
    expect(afterBoss.battle!.bossState?.phase).toBe(2);

    // Raw damage parity check against unclamped vitality (200)
    const unclampedBossState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'metal', atk: 24, charge: 4, skillIds: ['echo_shatter'] },
      [
        {
          uid: 'boss_front',
          speciesId: 'ember_kiln',
          row: 'front',
          element: 'water',
          def: 10,
          hp: 200,
          maxHp: 200,
          shield: 0,
          statuses: [{ id: 'echo', stacks: 3, duration: 3 }],
        },
        {
          uid: 'add_back',
          speciesId: 'seal_slip',
          row: 'back',
          element: 'earth',
          def: 12,
          hp: 160,
          maxHp: 160,
          shield: 0,
          statuses: [],
        },
      ],
      { bossState, isBoss: true },
    );
    const afterUnclampedBoss = step(unclampedBossState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const bossRawActual = sumActualDamageOnTarget(afterUnclampedBoss, actorUid, 'boss_front');
    expect(bossRawActual).toBeGreaterThan(5);

    assertCleanPreviewCopy(bossPreview.effectSummary);
    expect(bossPreview.effectSummary).toContain(`约 ${bossRawActual} 余震伤（仅前排 · 触转阶线）`);

    // Verify 6e: strip_shield breaks front's shield (0 damage) while echo detonates unshielded back -> "仅后排 · 破盾"
    const stripAndEchoDetonate: SkillDef = {
      id: 'test_r125_strip_and_echo_detonate',
      name: '裂甲震鸣',
      description: '全阵剥盾并引爆回声。',
      clan: 'echo',
      element: 'earth',
      target: 'enemy_all',
      trigger: 'active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'strip_shield', power: 15 },
        {
          kind: 'detonate_status',
          statusId: 'echo',
          from: 'target',
          consumeAll: true,
          powerPerStack: 9,
          bonusEffect: 'damage',
        },
      ],
    };

    // Verify 6f: multi-hit pure echo detonate -> "约 D 余震伤（仅后排 · ×2段）"
    const doubleEchoDetonate: SkillDef = {
      id: 'test_r125_double_echo_detonate',
      name: '重鸣震律',
      description: '两段引爆敌全阵回声。',
      clan: 'echo',
      element: 'earth',
      target: 'enemy_all',
      trigger: 'active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'echo',
          from: 'target',
          consumeAll: false,
          powerPerStack: 6,
          bonusEffect: 'damage',
        },
        {
          kind: 'detonate_status',
          statusId: 'echo',
          from: 'target',
          consumeAll: false,
          powerPerStack: 6,
          bonusEffect: 'damage',
        },
      ],
    };

    // Verify 6g: mixed-status pure detonate (echo + corrode) -> "约 D 引爆伤（仅后排 · ×2段）"
    const mixedDetonate: SkillDef = {
      id: 'test_r125_mixed_detonate',
      name: '双印齐爆',
      description: '同时引爆回声与蚀层。',
      clan: 'echo',
      element: 'earth',
      target: 'enemy_all',
      trigger: 'active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'echo',
          from: 'target',
          consumeAll: true,
          powerPerStack: 8,
          bonusEffect: 'damage',
        },
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 8,
          bonusEffect: 'damage',
        },
      ],
    };

    const extraPack = withExtraSkills([stripAndEchoDetonate, doubleEchoDetonate, mixedDetonate]);
    const edgeState = makeBattleState(
      baseBattle,
      {
        clan: 'echo',
        element: 'metal',
        atk: 18,
        skillIds: [stripAndEchoDetonate.id, doubleEchoDetonate.id, mixedDetonate.id],
      },
      [
        { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 10, statuses: [] },
        {
          uid: 'foe_back',
          row: 'back',
          element: 'water',
          def: 12,
          hp: 180,
          maxHp: 180,
          shield: 0,
          statuses: [
            { id: 'echo', stacks: 2, duration: 3 },
            { id: 'corrode', stacks: 2, duration: 3 },
          ],
        },
      ],
    );
    const edgeVm = projectRunStateToViewModel(edgeState, { content: extraPack });
    const [pStripEcho, pDoubleEcho, pMixed] = edgeVm.battle!.activeSkills!.map((s) => s.impactPreview!);

    const afterStripEcho = step(edgeState, { type: 'use_skill', skillIndex: 0 }, extraPack);
    const stripEchoActual = sumActualDamageOnTarget(afterStripEcho, actorUid, 'foe_back');
    expect(sumActualDamageOnTarget(afterStripEcho, actorUid, 'foe_front')).toBe(0);
    expect(afterStripEcho.battle!.enemies[0]!.shield).toBe(0);
    assertCleanPreviewCopy(pStripEcho!.effectSummary);
    expect(pStripEcho!.effectSummary).toBe(`约 ${stripEchoActual} 余震伤（仅后排 · 破盾）`);

    const afterDoubleEcho = step(edgeState, { type: 'use_skill', skillIndex: 1 }, extraPack);
    const doubleEchoActual = sumActualDamageOnTarget(afterDoubleEcho, actorUid, 'foe_back');
    expect(sumActualDamageOnTarget(afterDoubleEcho, actorUid, 'foe_front')).toBe(0);
    assertCleanPreviewCopy(pDoubleEcho!.effectSummary);
    expect(pDoubleEcho!.effectSummary).toBe(`约 ${doubleEchoActual} 余震伤（仅后排 · ×2段）`);

    const afterMixed = step(edgeState, { type: 'use_skill', skillIndex: 2 }, extraPack);
    const mixedActual = sumActualDamageOnTarget(afterMixed, actorUid, 'foe_back');
    expect(sumActualDamageOnTarget(afterMixed, actorUid, 'foe_front')).toBe(0);
    assertCleanPreviewCopy(pMixed!.effectSummary);
    expect(pMixed!.effectSummary).toBe(`约 ${mixedActual} 引爆伤（仅后排 · ×2段）`);

    // [Audit a347843b P2 / #5a] Malformed apply_status + detonate_status with null / '' / '   ' must safely
    // no-op ('零伤', never inserting/detonating a null or blank map key, never mislabeling partial-zero damage
    // as '引爆伤'), while a valid custom non-echo statusId ('custom_mark') keeps isDetonate=true, matches
    // detonate offense multipliers under global direct penalty relics, and emits '引爆伤' on partial-zero hits.
    const makeStatusDetonateSkill = (
      id: string,
      statusId: unknown,
      target: SkillDef['target'] = 'enemy_active',
    ): SkillDef => ({
      id,
      name: '印记爆裂',
      clan: 'echo',
      element: 'earth',
      trigger: 'active',
      target,
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'apply_status',
          statusId: statusId as 'echo',
          target: 'self',
          stacks: 2,
        },
        {
          kind: 'detonate_status',
          statusId: statusId as 'echo',
          from: 'self',
          consumeAll: true,
          powerPerStack: 12,
          bonusEffect: 'damage',
        },
      ],
      description: '测试印记施加与引爆行为',
    });
    const makeTargetDetonateAoeSkill = (id: string, statusId: unknown): SkillDef => ({
      id,
      name: '群印爆裂',
      clan: 'echo',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_all',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: statusId as 'echo',
          from: 'target',
          consumeAll: true,
          powerPerStack: 12,
          bonusEffect: 'damage',
        },
      ],
      description: '测试多敌偏零引爆文案',
    });
    const penaltyRelicId = 'r125_global_direct_penalty_relic';
    const penaltyRelic = {
      ...CONTENT_PACK.relics[0]!,
      id: penaltyRelicId,
      effects: [
        {
          hook: 'on_hit' as const,
          op: { op: 'add_damage_bp' as const, value: -5000 },
        },
      ],
      downside: undefined,
    };
    const nullStatusSkill = makeStatusDetonateSkill('r125_null_status_detonate', null);
    const emptyStrStatusSkill = makeStatusDetonateSkill('r125_empty_str_status_detonate', '');
    const blankStrStatusSkill = makeStatusDetonateSkill('r125_blank_str_status_detonate', '   ');
    const customMarkSelfSkill = makeStatusDetonateSkill('r125_custom_mark_self_detonate', 'custom_mark');
    const echoSelfSkill = makeStatusDetonateSkill('r125_echo_self_detonate', 'echo');
    const directEqualPowerSkill: SkillDef = {
      id: 'r125_direct_equal_power',
      name: '同倍率直击',
      clan: 'echo',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 24,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 24, hits: 1 }],
      description: '对比全局直伤减益遗物',
    };
    const blankTargetAoeSkill = makeTargetDetonateAoeSkill('r125_blank_target_aoe_detonate', '   ');
    const customMarkTargetAoeSkill = makeTargetDetonateAoeSkill(
      'r125_custom_mark_target_aoe_detonate',
      'custom_mark',
    );
    const nullStatusPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, penaltyRelic],
      skills: [
        ...CONTENT_PACK.skills,
        nullStatusSkill,
        emptyStrStatusSkill,
        blankStrStatusSkill,
        customMarkSelfSkill,
        echoSelfSkill,
        directEqualPowerSkill,
        blankTargetAoeSkill,
        customMarkTargetAoeSkill,
      ],
    };
    const malformedStatusState: RunState = {
      ...makeBattleState(
        baseBattle,
        {
          clan: 'echo',
          element: 'earth',
          atk: 24,
          skillIds: [nullStatusSkill.id, emptyStrStatusSkill.id, blankStrStatusSkill.id],
        },
        [
          { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
        ],
      ),
      relics: [{ id: penaltyRelicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
    };
    const malformedVm = projectRunStateToViewModel(malformedStatusState, { content: nullStatusPack });
    for (let idx = 0; idx < 3; idx += 1) {
      const summary = malformedVm.battle!.activeSkills![idx]!.impactPreview!.effectSummary;
      assertCleanPreviewCopy(summary);
      expect(summary).toBe('零伤');
      expect(summary).not.toContain('引爆伤');
    }

    const customVsEchoState: RunState = {
      ...makeBattleState(
        baseBattle,
        {
          clan: 'echo',
          element: 'earth',
          atk: 24,
          skillIds: [customMarkSelfSkill.id, echoSelfSkill.id, directEqualPowerSkill.id],
        },
        [
          { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
        ],
      ),
      relics: [{ id: penaltyRelicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
    };
    const customVsEchoVm = projectRunStateToViewModel(customVsEchoState, { content: nullStatusPack });
    const customSelfSummary = customVsEchoVm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    const echoSelfSummary = customVsEchoVm.battle!.activeSkills![1]!.impactPreview!.effectSummary;
    const directPenalizedSummary = customVsEchoVm.battle!.activeSkills![2]!.impactPreview!.effectSummary;
    assertCleanPreviewCopy(customSelfSummary);
    expect(
      customSelfSummary,
      'valid custom non-echo statusId must keep isDetonate=true and match echo detonate offense multipliers',
    ).toBe(echoSelfSummary);
    expect(customSelfSummary).not.toBe(directPenalizedSummary);
    expect(customSelfSummary).not.toBe('零伤');

    const partialZeroCustomState = makeBattleState(
      baseBattle,
      {
        clan: 'echo',
        element: 'earth',
        atk: 24,
        skillIds: [customMarkTargetAoeSkill.id, blankTargetAoeSkill.id],
      },
      [
        { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
        {
          uid: 'foe_back',
          row: 'back',
          element: 'water',
          def: 12,
          hp: 180,
          maxHp: 180,
          shield: 0,
          statuses: [
            { id: 'custom_mark', stacks: 2, duration: 3 },
            { id: '   ', stacks: 2, duration: 3 },
          ],
        },
      ],
    );
    const partialZeroCustomVm = projectRunStateToViewModel(partialZeroCustomState, { content: nullStatusPack });
    const customAoeSummary = partialZeroCustomVm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    const blankAoeSummary = partialZeroCustomVm.battle!.activeSkills![1]!.impactPreview!.effectSummary;
    assertCleanPreviewCopy(customAoeSummary);
    assertCleanPreviewCopy(blankAoeSummary);
    expect(customAoeSummary).toMatch(/^约 \d+ 引爆伤（仅后排）$/);
    expect(blankAoeSummary).toBe('零伤');
    expect(blankAoeSummary).not.toContain('引爆伤');
  });

  it('7. [Audit de0c9cc0 P1] survives malformed non-string/empty statusId on detonate_status miss-path without crashing or corrupting copy', () => {
    const hostileValues: unknown[] = [
      Symbol('hostile-status'),
      Object.create(null),
      {
        toString(): string {
          throw new Error('hostile statusId toString');
        },
      },
      undefined,
      '',
      '   ',
    ];

    // [P1] detonate_status zero-stack miss-path (both from: 'target' and from: 'self')
    for (const fromMode of ['target', 'self'] as const) {
      for (let i = 0; i < hostileValues.length; i += 1) {
        const badStatusId = hostileValues[i];
        const skill: SkillDef = {
          id: `r125_miss_detonate_${fromMode}_${i}`,
          name: '畸形引爆',
          clan: 'echo',
          element: 'earth',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [
            {
              kind: 'detonate_status',
              statusId: badStatusId as 'echo',
              from: fromMode,
              consumeAll: true,
              powerPerStack: 10,
              bonusEffect: 'damage',
            },
          ],
          description: '测试畸形状态引爆零层兜底',
        };
        const pack: ContentPack = {
          ...CONTENT_PACK,
          skills: [...CONTENT_PACK.skills, skill],
        };
        const st = makeBattleState(
          baseBattle,
          { clan: 'echo', element: 'earth', atk: 24, skillIds: [skill.id] },
          [
            { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
            { uid: 'foe_back', row: 'back', element: 'water', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
          ],
        );
        let summary = '';
        expect(
          () => {
            const vm = projectRunStateToViewModel(st, { content: pack });
            summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
          },
          `detonate_status(${fromMode}) miss-path with malformed statusId #${i} must NOT throw`,
        ).not.toThrow();
        assertCleanPreviewCopy(summary);
        expect(summary).toBe('零伤');
      }
    }
  });

  it('8. [Audit de0c9cc0 P2] survives malformed non-string statusId on apply_status when active relic populates statusBonusEntries', () => {
    const statusBonusRelicId = 'r125_status_bonus_relic';
    const statusBonusRelic = {
      ...CONTENT_PACK.relics[0]!,
      id: statusBonusRelicId,
      effects: [
        {
          hook: 'on_hit' as const,
          triggerStatusId: 'corrode' as const,
          op: { op: 'apply_status' as const, statusId: 'corrode' as const, stacks: 1, duration: 2, target: 'enemy' as const },
        },
      ],
      downside: undefined,
    };
    const nonStringHostiles: unknown[] = [
      Symbol('hostile-apply-status'),
      Object.create(null),
      {
        toString(): string {
          throw new Error('hostile apply_status toString');
        },
      },
    ];
    for (let i = 0; i < nonStringHostiles.length; i += 1) {
      const badStatusId = nonStringHostiles[i];
      const applySkill: SkillDef = {
        id: `r125_hostile_apply_${i}`,
        name: '畸形施印',
        clan: 'corrode',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'apply_status',
            statusId: badStatusId as 'corrode',
            target: 'target',
            stacks: 1,
          },
        ],
        description: '测试畸形状态施加防崩',
      };
      const applyPassive: SkillDef = {
        id: `r125_hostile_passive_apply_${i}`,
        name: '畸形回合末施印',
        clan: 'corrode',
        element: 'wood',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'apply_status',
            statusId: badStatusId as 'corrode',
            target: 'target',
            stacks: 1,
          },
        ],
        description: '测试回合末被动畸形状态施加防崩',
      };
      const pack: ContentPack = {
        ...CONTENT_PACK,
        relics: [...CONTENT_PACK.relics, statusBonusRelic],
        skills: [...CONTENT_PACK.skills, applySkill, applyPassive],
      };
      const st: RunState = {
        ...makeBattleState(
          baseBattle,
          { clan: 'corrode', element: 'wood', atk: 24, skillIds: [applySkill.id, applyPassive.id] },
          [
            { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
          ],
        ),
        relics: [{ id: statusBonusRelicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      };
      expect(
        () => projectRunStateToViewModel(st, { content: pack }),
        `apply_status with malformed statusId #${i} and active status-bonus relic must NOT throw`,
      ).not.toThrow();
    }
  });

  it('9. [Audit a347843b P1 #4a] survives malformed trig.op (undefined / null / primitive) across active relics, downsides, pact calc, and attacker affixes', () => {
    const baseRelic = CONTENT_PACK.relics[0]!;
    const baseAffix = CONTENT_PACK.affixes[0]!;
    const malformedRelicA = {
      ...baseRelic,
      id: 'r125_malformed_relic_missing_op',
      effects: [
        { hook: 'on_break' } as unknown as (typeof baseRelic.effects)[number],
        { hook: 'on_pact_calc', op: null } as unknown as (typeof baseRelic.effects)[number],
        { hook: 'on_floor_enter', op: 42 } as unknown as (typeof baseRelic.effects)[number],
        { hook: 'on_damaged', op: 'bad_op' } as unknown as (typeof baseRelic.effects)[number],
      ],
      downside: { hook: 'on_hit', op: null } as unknown as typeof baseRelic.downside,
    };
    const malformedRelicB = {
      ...baseRelic,
      id: 'r125_malformed_relic_pact_downside',
      effects: [
        { hook: 'on_hit', op: undefined } as unknown as (typeof baseRelic.effects)[number],
      ],
      downside: { hook: 'on_pact_calc', op: null } as unknown as typeof baseRelic.downside,
    };
    const malformedAffix = {
      ...baseAffix,
      id: 'r125_malformed_affix_null_op',
      effects: [
        { hook: 'on_hit', op: null } as unknown as NonNullable<typeof baseAffix.effects>[number],
        { hook: 'on_hit', op: 'prim_op' } as unknown as NonNullable<typeof baseAffix.effects>[number],
      ],
    };
    const bloodCostSkill: SkillDef = {
      id: 'r125_blood_cost_check_4a',
      name: '燃血试击',
      clan: 'ember',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 16,
      cost: { type: 'hp_pct', amount: 1000 },
      effects: [{ kind: 'damage', power: 16, hits: 1 }],
      description: '测试血耗与畸形遗物触发器兼容性',
    };
    const scenarios: readonly { readonly label: string; readonly relics: readonly (typeof baseRelic)[]; readonly affixes: readonly (typeof baseAffix)[] }[] = [
      {
        label: 'relic effects missing op (on_break)',
        relics: [
          {
            ...baseRelic,
            id: 'r125_4a_on_break_missing_op',
            effects: [{ hook: 'on_break' } as unknown as (typeof baseRelic.effects)[number]],
            downside: undefined,
          },
        ],
        affixes: [],
      },
      {
        label: 'relic downside on_hit op: null',
        relics: [
          {
            ...baseRelic,
            id: 'r125_4a_downside_on_hit_null',
            effects: [],
            downside: { hook: 'on_hit', op: null } as unknown as typeof baseRelic.downside,
          },
        ],
        affixes: [],
      },
      {
        label: 'relic on_pact_calc op: null (effects + downside)',
        relics: [
          {
            ...baseRelic,
            id: 'r125_4a_pact_calc_null',
            effects: [{ hook: 'on_pact_calc', op: null } as unknown as (typeof baseRelic.effects)[number]],
            downside: { hook: 'on_pact_calc', op: null } as unknown as typeof baseRelic.downside,
          },
        ],
        affixes: [],
      },
      {
        label: 'relic on_floor_enter & on_damaged primitive op',
        relics: [
          {
            ...baseRelic,
            id: 'r125_4a_prim_ops',
            effects: [
              { hook: 'on_floor_enter', op: 42 } as unknown as (typeof baseRelic.effects)[number],
              { hook: 'on_damaged', op: 'bad_op' } as unknown as (typeof baseRelic.effects)[number],
            ],
            downside: undefined,
          },
        ],
        affixes: [],
      },
      {
        label: 'attacker affix on_hit op: null & primitive',
        relics: [],
        affixes: [
          {
            ...baseAffix,
            id: 'r125_4a_affix_null_op',
            effects: [
              { hook: 'on_hit', op: null } as unknown as NonNullable<typeof baseAffix.effects>[number],
              { hook: 'on_hit', op: 'prim_op' } as unknown as NonNullable<typeof baseAffix.effects>[number],
            ],
          },
        ],
      },
      {
        label: 'combined malformed relics + downsides + pact calc + attacker affix',
        relics: [malformedRelicA, malformedRelicB],
        affixes: [malformedAffix],
      },
    ];

    for (const sc of scenarios) {
      const pack: ContentPack = {
        ...CONTENT_PACK,
        relics: [...CONTENT_PACK.relics, ...sc.relics],
        affixes: [...CONTENT_PACK.affixes, ...sc.affixes],
        skills: [...CONTENT_PACK.skills, bloodCostSkill],
      };
      const st: RunState = {
        ...makeBattleState(
          baseBattle,
          {
            clan: 'ember',
            element: 'fire',
            atk: 24,
            affixes: sc.affixes.map((a) => a.id),
            skillIds: [bloodCostSkill.id, 'basic_strike'],
          },
          [
            { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 15, statuses: [] },
          ],
        ),
        relics: sc.relics.map((r) => ({
          id: r.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        })),
      };
      let vm: ReturnType<typeof projectRunStateToViewModel> | undefined;
      expect(
        () => {
          vm = projectRunStateToViewModel(st, { content: pack });
        },
        `malformed trig.op scenario (${sc.label}) must NOT throw during battle projection`,
      ).not.toThrow();
      expect(vm?.battle?.activeSkills?.[0]?.impactPreview?.effectSummary).toBeTruthy();
      assertCleanPreviewCopy(vm!.battle!.activeSkills![0]!.impactPreview!.effectSummary);
    }
  });

  it('10. [Audit a347843b P1 #4b] survives non-string SkillDef.cost.statusId (number / Symbol / null-proto) and emits clean fallback copy 层×1', () => {
    const malformedCostStatusIds: unknown[] = [
      123,
      Symbol('hostile-cost-status'),
      Object.create(null),
      '   ',
    ];
    for (let i = 0; i < malformedCostStatusIds.length; i += 1) {
      const badCostStatusId = malformedCostStatusIds[i];
      const skill: SkillDef = {
        id: `r125_malformed_cost_status_${i}`,
        name: '畸形层耗击',
        clan: 'corrode',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 14,
        cost: {
          type: 'stacks',
          statusId: badCostStatusId as 'corrode',
          from: 'self',
          amount: 1,
        },
        effects: [{ kind: 'damage', power: 14, hits: 1 }],
        description: '测试非字符串层数消耗防崩',
      };
      const baseSpecies = CONTENT_PACK.species.find((sp) => sp.id === 'echo_eave')!;
      const updatedSpecies = {
        ...baseSpecies,
        skillIds: [...baseSpecies.skillIds, skill.id],
      };
      const pack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, skill],
        species: CONTENT_PACK.species.map((sp) => (sp.id === updatedSpecies.id ? updatedSpecies : sp)),
      };
      const st = makeBattleState(
        baseBattle,
        {
          speciesId: 'echo_eave',
          clan: 'corrode',
          element: 'wood',
          atk: 24,
          charge: 2,
          skillIds: [skill.id, 'probe_weakness'],
        },
        [
          {
            uid: 'foe_front',
            row: 'front',
            element: 'earth',
            def: 12,
            hp: 180,
            maxHp: 180,
            shield: 0,
            charge: 2,
            statuses: [],
            skillIds: [skill.id],
          },
        ],
      );
      let vm: ReturnType<typeof projectRunStateToViewModel> | undefined;
      expect(
        () => {
          vm = projectRunStateToViewModel(st, { content: pack });
        },
        `non-string cost.statusId #${i} must NOT throw in battle, codex, or castability projection`,
      ).not.toThrow();
      const slot = vm!.battle!.activeSkills![0]!;
      expect(slot.costTag).toBe('层×1');
      assertCleanPreviewCopy(slot.impactPreview!.effectSummary);
      const codexEntry = vm!.codex.entries.find((e) => e.speciesId === 'echo_eave');
      const codexSkill = codexEntry?.skills?.find((s) => s.id === skill.id);
      expect(codexSkill?.costTag).toBe('层×1');
    }
  });

  it('11. [Audit a347843b P2 #5a] malformed apply_status + detonate_status on active skills, partial-zero multi-foe, and on_turn_end passives never corrupt statuses or mislabel 引爆伤', () => {
    const malformedIds: unknown[] = [
      null,
      '',
      '   ',
      Symbol('hostile-5a-status'),
      Object.create(null),
    ];

    const calmEnemySkill: SkillDef = {
      id: 'r125_5a_enemy_noop',
      name: '静守',
      clan: 'seal',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
      description: '测试敌方非直伤回合',
    };

    // Baseline switch forecast WITHOUT malformed on_turn_end passive (enemy pendingEcho is lethal to 20-vitality bench unit)
    const benchBase = baseBattle.party.members[1]!;
    const baselinePack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, calmEnemySkill],
    };
    const buildBenchSwitchState = (benchSkillIds: readonly string[]): RunState => {
      const baseState = makeBattleState(
        baseBattle,
        {
          clan: 'echo',
          element: 'metal',
          atk: 18,
          hp: 140,
          maxHp: 140,
          skillIds: ['basic_strike'],
        },
        [
          {
            uid: 'foe_front',
            row: 'front',
            element: 'earth',
            def: 12,
            hp: 180,
            maxHp: 180,
            shield: 0,
            statuses: [{ id: 'pending_echo', stacks: 35, duration: 1 }],
            skillIds: [calmEnemySkill.id],
          },
        ],
      );
      return {
        ...baseState,
        party: {
          ...baseState.party,
          members: [
            baseState.party.members[0]!,
            {
              ...benchBase,
              hp: 20,
              maxHp: 100,
              shield: 0,
              statuses: [],
              skillIds: [...benchSkillIds],
            },
            ...baseState.party.members.slice(2),
          ],
        },
      };
    };
    const baselineVm = projectRunStateToViewModel(buildBenchSwitchState(['basic_strike']), {
      content: baselinePack,
    });
    const baselineForecast = baselineVm.party[1]!.switchForecast;
    expect(baselineForecast).toBeDefined();
    expect(baselineForecast!.badgeTone).toBe('lethal');

    for (let i = 0; i < malformedIds.length; i += 1) {
      const badId = malformedIds[i];
      const activeMalformedSkill: SkillDef = {
        id: `r125_5a_active_malformed_${i}`,
        name: '空印群爆',
        clan: 'echo',
        element: 'metal',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'apply_status',
            statusId: badId as 'echo',
            target: 'self',
            stacks: 2,
          },
          {
            kind: 'detonate_status',
            statusId: badId as 'echo',
            from: 'self',
            consumeAll: true,
            powerPerStack: 12,
            bonusEffect: 'damage',
          },
        ],
        description: '测试主动畸形状态施爆静默跳过',
      };
      const partialZeroEchoPlusMalformed: SkillDef = {
        id: `r125_5a_partial_zero_plus_malformed_${i}`,
        name: '余震夹畸形印',
        clan: 'echo',
        element: 'metal',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'echo',
            from: 'target',
            consumeAll: true,
            powerPerStack: 10,
            bonusEffect: 'damage',
          },
          {
            kind: 'apply_status',
            statusId: badId as 'echo',
            target: 'self',
            stacks: 2,
          },
          {
            kind: 'detonate_status',
            statusId: badId as 'echo',
            from: 'self',
            consumeAll: true,
            powerPerStack: 10,
            bonusEffect: 'damage',
          },
        ],
        description: '测试偏零多敌不被畸形引爆污染为引爆伤',
      };
      const turnEndMalformedPassive: SkillDef = {
        id: `r125_5a_eot_malformed_passive_${i}`,
        name: '回合末畸形印盾',
        clan: 'echo',
        element: 'metal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'apply_status',
            statusId: badId as 'echo',
            target: 'self',
            stacks: 2,
          },
          {
            kind: 'detonate_status',
            statusId: badId as 'echo',
            from: 'self',
            consumeAll: true,
            powerPerStack: 40,
            bonusEffect: 'shield',
          },
        ],
        description: '测试回合末被动畸形状态不产生幽灵护盾',
      };

      const pack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          calmEnemySkill,
          activeMalformedSkill,
          partialZeroEchoPlusMalformed,
          turnEndMalformedPassive,
        ],
      };

      // (a) Active skill + partial-zero multi-foe check
      const activeState = makeBattleState(
        baseBattle,
        {
          clan: 'echo',
          element: 'metal',
          atk: 18,
          skillIds: [activeMalformedSkill.id, partialZeroEchoPlusMalformed.id],
        },
        [
          { uid: 'foe_front', row: 'front', element: 'earth', def: 12, hp: 180, maxHp: 180, shield: 0, statuses: [] },
          {
            uid: 'foe_back',
            row: 'back',
            element: 'water',
            def: 12,
            hp: 180,
            maxHp: 180,
            shield: 0,
            statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
          },
        ],
      );
      let activeVm: ReturnType<typeof projectRunStateToViewModel> | undefined;
      expect(
        () => {
          activeVm = projectRunStateToViewModel(activeState, { content: pack });
        },
        `active malformed apply_status/detonate_status #${i} must NOT throw`,
      ).not.toThrow();
      const malformedOnlySummary = activeVm!.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const echoPlusMalformedSummary = activeVm!.battle!.activeSkills![1]!.impactPreview!.effectSummary;
      assertCleanPreviewCopy(malformedOnlySummary);
      assertCleanPreviewCopy(echoPlusMalformedSummary);
      expect(malformedOnlySummary).toBe('零伤');
      expect(malformedOnlySummary).not.toContain('引爆伤');
      expect(echoPlusMalformedSummary).toMatch(/^约 \d+ 余震伤（仅后排）$/);
      expect(echoPlusMalformedSummary).not.toContain('引爆伤');

      // (b) on_turn_end passive twin simulator check
      const passiveState = buildBenchSwitchState(['basic_strike', turnEndMalformedPassive.id]);
      let passiveVm: ReturnType<typeof projectRunStateToViewModel> | undefined;
      expect(
        () => {
          passiveVm = projectRunStateToViewModel(passiveState, { content: pack });
        },
        `on_turn_end malformed apply_status/detonate_status #${i} must NOT throw`,
      ).not.toThrow();
      const passiveForecast = passiveVm!.party[1]!.switchForecast;
      expect(passiveForecast).toBeDefined();
      expect(
        passiveForecast!.badgeTone,
        `on_turn_end passive with malformed statusId #${i} must not synthesize phantom shield/survival`,
      ).toBe(baselineForecast!.badgeTone);
      expect(passiveForecast!.tooltip).toBe(baselineForecast!.tooltip);
    }
  });
});
