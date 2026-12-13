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
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function findFirstBattle(seed: number): RunState {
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
        if (state.phase === 'battle' && state.battle !== null) {
          return state;
        }
      }
      break;
    }
    for (const e of dirs) {
      const nx = cur.x + e.dx;
      const ny = cur.y + e.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, e.dir] });
      }
    }
  }
  throw new Error(`No battle found for seed ${seed}`);
}

function makeUnit(
  base: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return { ...base, ...overrides };
}

describe('R132 Enemy Detonate-Status Intent Clarity (projectEnemyIntent)', () => {
  const baseBattle = findFirstBattle(3);

  it('1. seal_backwash (consumeAll:false) surfaces 爆印×N & 引爆N层印(留层) when targeted ally has seal, and omits when 0 stacks', () => {
    const frontWithSeal = makeUnit(baseBattle.party.members[0]!, {
      row: 'front',
      hp: 120,
      maxHp: 120,
      statuses: [{ id: 'seal', stacks: 3, duration: -1 }],
    });
    const backClean = makeUnit(baseBattle.party.members[1]!, {
      row: 'back',
      hp: 120,
      maxHp: 120,
      statuses: [],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'det_foe_1',
      hp: 150,
      maxHp: 150,
      skillIds: ['seal_backwash'],
    });
    const withSealState: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontWithSeal, backClean] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'seal_backwash',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 28,
          },
        ],
      },
    };
    const vmWithSeal = projectRunStateToViewModel(withSealState, { content: CONTENT_PACK });
    const intentWithSeal = vmWithSeal.battle?.enemyIntents?.[0];
    expect(intentWithSeal?.shortLabel).toContain('爆印×3');
    expect(intentWithSeal?.label).toContain('引爆3层印(留层)');

    const zeroSealState: RunState = {
      ...withSealState,
      party: {
        ...withSealState.party,
        members: [makeUnit(frontWithSeal, { statuses: [] }), backClean],
      },
    };
    const vmZeroSeal = projectRunStateToViewModel(zeroSealState, { content: CONTENT_PACK });
    const intentZeroSeal = vmZeroSeal.battle?.enemyIntents?.[0];
    expect(intentZeroSeal?.shortLabel).not.toContain('爆印');
    expect(intentZeroSeal?.label).not.toContain('引爆');
  });

  it('2. seal_cinnabar (consumeAll:true, pierceShield:true) surfaces 爆印×2 & 引爆2层印(清层) while preserving 穿盾', () => {
    const frontWithSeal = makeUnit(baseBattle.party.members[0]!, {
      row: 'front',
      hp: 140,
      maxHp: 140,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'det_foe_2',
      hp: 150,
      maxHp: 150,
      skillIds: ['seal_cinnabar'],
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontWithSeal] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'seal_cinnabar',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 40,
          },
        ],
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent?.shortLabel).toContain('穿盾');
    expect(intent?.shortLabel).toContain('爆印×2');
    expect(intent?.label).toContain('引爆2层印(清层)');
  });

  it('3. corrode_bloom (consumeAll:true, bonusEffect:weakness) surfaces both 爆蚀×3 / 引爆3层蚀(清层) and +4弱', () => {
    const frontWithCorrode = makeUnit(baseBattle.party.members[0]!, {
      row: 'front',
      hp: 150,
      maxHp: 150,
      statuses: [{ id: 'corrode', stacks: 3, duration: -1 }],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'det_foe_3',
      hp: 150,
      maxHp: 150,
      skillIds: ['corrode_bloom'],
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontWithCorrode] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'corrode_bloom',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 42,
          },
        ],
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent?.shortLabel).toContain('爆蚀×3');
    expect(intent?.shortLabel).toContain('+4弱');
    expect(intent?.label).toContain('引爆3层蚀(清层)');
    expect(intent?.label).toContain('+4弱');
  });

  it('4. echo_shatter (targetRow:all) picks max living party echo stacks and surfaces 爆鸣×4 & 引爆4层鸣(清层) alongside +1弱', () => {
    const frontAlly = makeUnit(baseBattle.party.members[0]!, {
      row: 'front',
      hp: 120,
      maxHp: 120,
      statuses: [{ id: 'echo', stacks: 1, duration: -1 }],
    });
    const backAlly = makeUnit(baseBattle.party.members[1]!, {
      row: 'back',
      hp: 120,
      maxHp: 120,
      statuses: [{ id: 'echo', stacks: 4, duration: -1 }],
    });
    const deadAlly = makeUnit(baseBattle.party.members[2]!, {
      row: 'back',
      hp: 0,
      maxHp: 120,
      statuses: [{ id: 'echo', stacks: 9, duration: -1 }],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'det_foe_4',
      hp: 150,
      maxHp: 150,
      skillIds: ['echo_shatter'],
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontAlly, backAlly, deadAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'echo_shatter',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 36,
          },
        ],
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent?.shortLabel).toContain('爆鸣×4');
    expect(intent?.shortLabel).toContain('+1弱');
    expect(intent?.label).toContain('引爆4层鸣(清层)');
    expect(intent?.label).toContain('+1弱');
    expect(intent?.shortLabel).not.toContain('×9');
  });

  it('5. ember_bark_burst (from:self, consumeAll:false) reads enemy self ember stacks and surfaces 爆烬×3 & 引爆3层烬(留层)', () => {
    const frontAlly = makeUnit(baseBattle.party.members[0]!, {
      row: 'front',
      hp: 150,
      maxHp: 150,
      statuses: [],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'det_foe_5',
      hp: 150,
      maxHp: 150,
      statuses: [{ id: 'ember', stacks: 3, duration: -1 }],
      skillIds: ['ember_bark_burst'],
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'ember_bark_burst',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 35,
          },
        ],
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent?.shortLabel).toContain('爆烬×3');
    expect(intent?.label).toContain('引爆3层烬(留层)');
  });

  it('6. non-damaging detonate (bonusEffect:shield, e.g. seal_aegis) does NOT emit damaging 爆* tag', () => {
    const frontWithSeal = makeUnit(baseBattle.party.members[0]!, {
      row: 'front',
      hp: 150,
      maxHp: 150,
      statuses: [{ id: 'seal', stacks: 3, duration: -1 }],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'det_foe_6',
      hp: 150,
      maxHp: 150,
      skillIds: ['seal_aegis'],
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontWithSeal] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'seal_aegis',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 14,
          },
        ],
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent?.shortLabel).not.toContain('爆印');
    expect(intent?.label).not.toContain('引爆');
  });

  it('7. [Audit #3 P1] pure AoE detonate_status & pure apply_status->detonate_status with estDmg===0 from buildEnemyIntents must NOT emit 本回合无直伤 and MUST surface damaging detonate tags', () => {
    // 7a. Real echo_shatter (pure AoE detonate_status, no damage effect): front has 0 echo, back has 4 echo -> buildEnemyIntents sets estimatedDamage: 0, yet real sim hits back ally!
    const frontZeroEcho = makeUnit(baseBattle.party.members[0]!, {
      row: 'front',
      hp: 150,
      maxHp: 150,
      statuses: [],
    });
    const backFourEcho = makeUnit(baseBattle.party.members[1]!, {
      row: 'back',
      hp: 150,
      maxHp: 150,
      statuses: [{ id: 'echo', stacks: 4, duration: -1 }],
    });
    const foeAoE = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'det_foe_7a',
      hp: 150,
      maxHp: 150,
      atk: 20,
      skillIds: ['echo_shatter'],
    });
    const stateAoE: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontZeroEcho, backFourEcho] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foeAoE],
        enemyIntents: [
          {
            actorUid: foeAoE.uid,
            skillId: 'echo_shatter',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 0,
          },
        ],
      },
    };
    const vmAoE = projectRunStateToViewModel(stateAoE, { content: CONTENT_PACK });
    const intentAoE = vmAoE.battle?.enemyIntents?.[0];
    expect(intentAoE?.kind).toBe('sweep');
    expect(intentAoE?.label).not.toContain('本回合无直伤');
    expect(intentAoE?.shortLabel).toContain('爆鸣×4');
    expect(intentAoE?.label).toContain('引爆4层鸣(清层)');
    expect(intentAoE?.estimatedDamage ?? 0).toBeGreaterThan(0);

    // 7b. Pure [apply_status(corrode, 2), detonate_status(corrode, consumeAll:true)] from 0 base stacks with estDmg===0
    const seqSkill: SkillDef = {
      id: 'test_apply_then_detonate',
      name: '蚀绽',
      description: '先叠2蚀后引爆',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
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
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, seqSkill],
    };
    const foeSeq = makeUnit(foeAoE, {
      uid: 'det_foe_7b',
      skillIds: [seqSkill.id],
    });
    const stateSeq: RunState = {
      ...stateAoE,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontZeroEcho] },
      battle: {
        ...stateAoE.battle!,
        enemies: [foeSeq],
        enemyIntents: [
          {
            actorUid: foeSeq.uid,
            skillId: seqSkill.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 0,
          },
        ],
      },
    };
    const vmSeq = projectRunStateToViewModel(stateSeq, { content: customPack });
    const intentSeq = vmSeq.battle?.enemyIntents?.[0];
    expect(intentSeq?.kind).toBe('attack');
    expect(intentSeq?.label).not.toContain('本回合无直伤');
    expect(intentSeq?.shortLabel).toContain('爆蚀×2');
    expect(intentSeq?.label).toContain('引爆2层蚀(清层)');
    expect(intentSeq?.estimatedDamage ?? 0).toBeGreaterThan(0);
  });

  it('8. [Audit #4/#8 P2] unified sequential tracker keeps detonate+weakness tags consistent, enforces weakness cap 5, handles double detonate, targetRow:back, and __proto__ statusId safely', () => {
    // 8a. [apply_status(target, corrode, 2), detonate_status(target, corrode, consumeAll:true, bonusEffect:weakness), detonate_status(target, corrode, consumeAll:true, bonusEffect:weakness)]
    // Target starts with 1 corrode -> 1st detonate sees 3 corrode (+3 weakness, clears to 0), 2nd detonate sees 0 -> NO second 爆蚀 and NO phantom +1/+3 weakness!
    const seqWeakSkill: SkillDef = {
      id: 'test_seq_apply_detonate_weak',
      name: '蚀毒连引',
      description: '先叠2蚀再双引爆',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 10,
          bonusEffect: 'weakness',
        },
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 10,
          bonusEffect: 'weakness',
        },
      ],
    };
    // 8b. Weakness cap 5 on detonate_status(weakness) + proto statusId guard
    const weakCapAndProtoSkill: SkillDef = {
      id: 'test_weak_cap_and_proto',
      name: '弱爆测试',
      description: '虚弱上限5与原型键防护',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'weakness', stacks: 4, target: 'target' },
        {
          kind: 'detonate_status',
          statusId: 'weakness',
          from: 'target',
          consumeAll: false,
          powerPerStack: 8,
          bonusEffect: 'damage',
        },
        {
          kind: 'detonate_status',
          statusId: '__proto__',
          from: 'target',
          consumeAll: true,
          powerPerStack: 5,
          bonusEffect: 'damage',
        },
      ],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, seqWeakSkill, weakCapAndProtoSkill],
    };
    const frontAlly = makeUnit(baseBattle.party.members[0]!, {
      row: 'front',
      hp: 150,
      maxHp: 150,
      weakness: 0,
      statuses: [{ id: 'corrode', stacks: 1, duration: -1 }],
    });
    const backAlly = makeUnit(baseBattle.party.members[1]!, {
      row: 'back',
      hp: 150,
      maxHp: 150,
      weakness: 3,
      statuses: [{ id: '__proto__', stacks: 2, duration: -1 }],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'det_foe_8',
      hp: 150,
      maxHp: 150,
      skillIds: [seqWeakSkill.id, weakCapAndProtoSkill.id],
    });

    // Test 8a
    const state8a: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [frontAlly, backAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: seqWeakSkill.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 24,
          },
        ],
      },
    };
    const vm8a = projectRunStateToViewModel(state8a, { content: customPack });
    const intent8a = vm8a.battle?.enemyIntents?.[0];
    expect(intent8a?.shortLabel).toContain('爆蚀×3');
    expect(intent8a?.shortLabel).toContain('+3弱');
    expect(intent8a?.label).toContain('引爆3层蚀(清层)');
    expect(intent8a?.label).toContain('+3弱');
    // Must not double-emit 爆蚀 or double-count weakness from cleared 2nd detonate
    expect(intent8a?.shortLabel?.match(/爆蚀/g)?.length).toBe(1);
    expect(intent8a?.label).not.toContain('+4弱');
    expect(intent8a?.label).not.toContain('+6弱');

    // Test 8b: targetRow:'back' snipes backAlly (weakness 3 + applied 4 -> capped at 5, not 7!), proto safe
    const state8b: RunState = {
      ...state8a,
      battle: {
        ...state8a.battle!,
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: weakCapAndProtoSkill.id,
            targetSide: 'player',
            targetRow: 'back',
            estimatedDamage: 20,
          },
        ],
      },
    };
    const vm8b = projectRunStateToViewModel(state8b, { content: customPack });
    const intent8b = vm8b.battle?.enemyIntents?.[0];
    expect(intent8b?.kind).toBe('snipe');
    expect(intent8b?.shortLabel).toContain('爆弱×5');
    expect(intent8b?.label).toContain('引爆5层弱(留层)');
    expect(intent8b?.shortLabel).not.toContain('×7');
  });

  it('9. [Audit R2 P2 #3] estDmg===0 fallback detonate damage matches real sim for back-row snipe (100% row weight) and post-mutation vulnerable/corrode stacks', () => {
    // Pure back-row snipe: applies +2 vulnerable, +2 seal, then detonates seal (consumeAll:true) from 0 base stacks ->
    // real sim deals 100% back-row snipe damage amplified by +2 vulnerable (+24%)!
    const backSnipeDetSkill: SkillDef = {
      id: 'test_back_snipe_vuln_detonate',
      name: '裂甲袭印',
      description: '袭后排先易伤叠印再引爆',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' },
        { kind: 'apply_status', statusId: 'seal', stacks: 2, target: 'target' },
        {
          kind: 'detonate_status',
          statusId: 'seal',
          from: 'target',
          consumeAll: true,
          powerPerStack: 12,
          bonusEffect: 'damage',
        },
      ],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, backSnipeDetSkill],
    };
    const frontAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r2_front',
      row: 'front',
      element: 'metal',
      hp: 200,
      maxHp: 200,
      def: 10,
      spd: 5,
      shield: 0,
      statuses: [],
    });
    const backAlly = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r2_back',
      row: 'back',
      element: 'metal',
      hp: 200,
      maxHp: 200,
      def: 10,
      spd: 5,
      shield: 0,
      statuses: [],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r2_snipe_foe',
      element: 'metal',
      clan: 'seal',
      hp: 200,
      maxHp: 200,
      atk: 20,
      def: 10,
      spd: 40,
      statuses: [],
      skillIds: [backSnipeDetSkill.id],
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
            skillId: backSnipeDetSkill.id,
            targetSide: 'player',
            targetRow: 'back',
            estimatedDamage: 0,
          },
        ],
      },
    };
    // Measure exact real sim damage on backAlly when foe executes backSnipeDetSkill
    const afterStep = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack);
    const realBackDmg = 200 - afterStep.party.members[1]!.hp;
    expect(realBackDmg).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: customPack });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent?.kind).toBe('snipe');
    expect(intent?.estimatedDamage).toBe(realBackDmg);
    expect(intent?.shortLabel).toContain('爆印×2');
  });
});
