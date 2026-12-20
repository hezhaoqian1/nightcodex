import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import {
  createLiveViewModelSource,
  evaluateRelicSynergiesReadOnly,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

function makeBaseRun(seed = 202611): RunState {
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

describe('R158 Retrospective Audit Closures (647486ff P1-1..5, P2-1..4 & activeSkillSims synergy parity)', () => {
  it('[P1-1] createLiveViewModelSource rolls back / stages lastBattle*, lastPactPartyUnchanged, and lastSwitchSim* on mid-getSnapshot throw', () => {
    const base = makeBaseRun(202612);
    const boss: CreatureInstance = {
      ...base.party.members[0]!,
      uid: 'boss_p11',
      speciesId: 'f3_boss_warden',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 250,
      maxHp: 250,
      shield: 20,
      atk: 24,
      def: 12,
      spd: 10,
      charge: 1,
      maxCharge: 4,
      statuses: [],
      skillIds: ['basic_strike'],
    };
    const validBossState: RunState = {
      ...base,
      phase: 'battle',
      tick: 15,
      lastEvents: [{ type: 'boss_charge_interrupted' } as never],
      battle: {
        encounterId: 'enc_boss_1',
        turn: 2,
        isBoss: true,
        allowEvade: false,
        enemies: [boss],
        enemyIntents: [],
        bossState: {
          archetypeId: 'warden_brazier',
          bossUid: boss.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [6600, 3300],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        pactAttempts: 0,
        maxPactAttempts: 3,
        triggeredOnceKeys: [],
        skillCooldowns: {},
        enemyEnrageStacks: 0,
      } as unknown as NonNullable<RunState['battle']>,
    };

    // 1. Transient hostile battle Proxy throws on bossState -> MUST NOT wipe lastBattleBossChargesInterrupted
    const hostileBattleObj = new Proxy(
      {
        encounterId: 'enc_bad',
        turn: 1,
        isBoss: true,
        allowEvade: false,
        enemies: [boss],
      },
      {
        get(target, prop, receiver) {
          if (prop === 'bossState') {
            throw new Error('boom-bossState');
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    const hostileBattleState = {
      ...base,
      phase: 'battle' as const,
      tick: 16,
      battle: hostileBattleObj,
    } as unknown as RunState;
    const gameoverState: RunState = {
      ...base,
      phase: 'gameover',
      tick: 17,
      battle: null,
      lastEvents: [],
    };

    let cur: RunState = validBossState;
    const src = createLiveViewModelSource(() => cur, { content: CONTENT_PACK });
    src.getSnapshot();
    cur = hostileBattleState;
    expect(() => src.getSnapshot()).not.toThrow();
    cur = gameoverState;
    const vmGo = src.getSnapshot();
    expect(vmGo.settlement?.defeatPostmortem ?? '').toContain('已化解镇守');

    // 2. Throwing s2 MUST NOT poison lastPactPartyUnchanged for subsequent s1 target-change reprojection
    let allowEvadeReads = 0;
    const s1: RunState = {
      ...validBossState,
      tick: 20,
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: 'corrode_moss',
          succeeded: true,
          chanceBp: 5000,
        } as never,
      ],
    };
    const s2 = {
      ...s1,
      tick: 21,
      battle: new Proxy(s1.battle!, {
        get(target, prop, receiver) {
          if (prop === 'allowEvade') {
            allowEvadeReads += 1;
            if (allowEvadeReads >= 2) {
              throw new Error('boom-allowEvade-2nd');
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    } as unknown as RunState;
    let curPact: RunState = s1;
    let targetIdx = 0;
    const pactSrc = createLiveViewModelSource(() => curPact, {
      content: CONTENT_PACK,
      getSelectedTargetIndex: () => targetIdx,
    });
    const vm1 = pactSrc.getSnapshot();
    expect(vm1.latestEventLine ?? '').not.toContain('保留当前三兽');
    curPact = s2;
    expect(() => pactSrc.getSnapshot()).not.toThrow();
    curPact = s1;
    targetIdx = 1;
    const vm3 = pactSrc.getSnapshot();
    expect(vm3.latestEventLine ?? '').not.toContain('保留当前三兽');
  });

  it('[P1-2][P1-4][P2-3] buildOfferSynergyPreviews handles 600-len & 2M sparse relics, evaluateRelicSynergies guards hostile synergyTags, and buildContentIndex/projectOfferRelicOptions survive revoked/sparse inputs', () => {
    const base = makeBaseRun(202613);
    const candidateId = 'relic_corrode_censer';

    // [P1-2] 600-len sparse relics: candidate relic MUST still count as 0->1, not truncated as 0件（同件不叠）
    const arr600 = new Array(600);
    const shrine600: RunState = {
      ...base,
      relicSynergyMode: true,
      relics: arr600 as RunState['relics'],
      pendingShrineOffer: {
        shrineId: 'sh_600',
        relicIds: [candidateId],
      },
    };
    const vm600 = projectRunStateToViewModel(shrine600, { content: CONTENT_PACK });
    const opt600 = vm600.shrineOffer?.options?.[0];
    expect(opt600).toBeDefined();
    expect(opt600!.synergyPreviews?.some((p) => p.nextCount >= 1)).toBe(true);
    expect(opt600!.synergyPreviews?.some((p) => p.chipLabel.includes('同件不叠'))).toBe(false);

    // [P1-2] 2M sparse relics must not spread/OOM
    const arr2M = new Array(2_000_000);
    const shrine2M: RunState = {
      ...base,
      relicSynergyMode: true,
      relics: arr2M as RunState['relics'],
      pendingShrineOffer: {
        shrineId: 'sh_2m',
        relicIds: [candidateId],
      },
    };
    const t0 = performance.now();
    const vm2M = projectRunStateToViewModel(shrine2M, { content: CONTENT_PACK });
    expect(performance.now() - t0).toBeLessThan(100);
    expect(vm2M.shrineOffer?.options?.[0]?.synergyPreviews?.some((p) => p.nextCount >= 1)).toBe(true);

    // [P1-4] Revoked / throwing / 2M sparse def.synergyTags in evaluateRelicSynergiesReadOnly
    const revTags = Proxy.revocable([], {});
    revTags.revoke();
    const throwingTagDef = {
      id: 'r_throw_tag',
      get synergyTags() {
        throw new Error('boom-synergyTags');
      },
    };
    const sparseTags2M = new Array(2_000_000);
    sparseTags2M[0] = 'corrode';
    const hostilePack = {
      relics: [
        { id: 'r_rev_tag', synergyTags: revTags.proxy },
        throwingTagDef,
        { id: 'r_sparse_tag', synergyTags: sparseTags2M },
      ],
    } as unknown as ContentPack;
    const held = [
      { id: 'r_rev_tag', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: 'r_throw_tag', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: 'r_sparse_tag', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];
    const tTag0 = performance.now();
    expect(() => evaluateRelicSynergiesReadOnly(held, hostilePack)).not.toThrow();
    expect(performance.now() - tTag0).toBeLessThan(100);
    expect(evaluateRelicSynergiesReadOnly(held, hostilePack).counts.corrode).toBe(1);

    // [P2-3] Revoked Proxy content.relics/skills/species in buildContentIndex + 2M sparse offer.relicIds
    const revContentRelics = Proxy.revocable([], {});
    revContentRelics.revoke();
    const revokedRelicsPack = {
      ...CONTENT_PACK,
      relics: revContentRelics.proxy,
    } as unknown as ContentPack;
    expect(() => projectRunStateToViewModel(base, { content: revokedRelicsPack })).not.toThrow();
    expect(() =>
      createLiveViewModelSource(() => base, { content: revokedRelicsPack }).getSnapshot(),
    ).not.toThrow();

    const sparseOfferIds = new Array(2_000_000);
    sparseOfferIds[0] = candidateId;
    const tOffer0 = performance.now();
    const vmSparseOffer = projectRunStateToViewModel(
      {
        ...base,
        pendingShrineOffer: { shrineId: 'sh_sparse_ids', relicIds: sparseOfferIds },
      },
      { content: CONTENT_PACK },
    );
    expect(performance.now() - tOffer0).toBeLessThan(100);
    expect(vmSparseOffer.shrineOffer?.options).toHaveLength(1);
  });

  it('[P1-3] walkExplorePartySnap bounds 2M sparse members/statuses/affixes and preserves parity on revoked member.statuses', () => {
    const base = makeBaseRun(202614);
    const revStatuses = Proxy.revocable([], {});
    revStatuses.revoke();
    const revokedStatusState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          { ...base.party.members[0]!, statuses: revStatuses.proxy as unknown as CreatureInstance['statuses'] },
          base.party.members[1]!,
          base.party.members[2]!,
        ],
      },
    };
    const directVm = projectRunStateToViewModel(revokedStatusState, { content: CONTENT_PACK });
    const liveVm = createLiveViewModelSource(() => revokedStatusState, {
      content: CONTENT_PACK,
    }).getSnapshot();
    expect(directVm.party).toHaveLength(3);
    expect(liveVm.party).toHaveLength(3);

    // 2M sparse statuses & affixes & members must stay fast and bounded
    const sparse2M = new Array(2_000_000);
    const sparsePartyState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          {
            ...base.party.members[0]!,
            statuses: sparse2M as unknown as CreatureInstance['statuses'],
            affixes: sparse2M as unknown as string[],
          },
        ],
      },
    };
    const t0 = performance.now();
    const liveSparse = createLiveViewModelSource(() => sparsePartyState, {
      content: CONTENT_PACK,
    }).getSnapshot();
    expect(performance.now() - t0).toBeLessThan(100);
    expect(liveSparse.party).toHaveLength(1);
  });

  it('[P2-1][P2-2][P2-4] guards revoked state.relics in boss_defeated/shrine_claimed whispers, revoked state in resolveBossBattleTacticalHint, and clears activePausedOnTurnEnd when active dies during bench on_turn_end counter', () => {
    const base = makeBaseRun(202615);

    // [P2-1] Revoked state.relics must NOT drop boss_defeated or shrine_claimed whispers to null
    const revRelics = Proxy.revocable([], {});
    revRelics.revoke();
    const bossDefeatState: RunState = {
      ...base,
      relics: revRelics.proxy as unknown as RunState['relics'],
      lastEvents: [
        {
          type: 'boss_defeated',
          archetypeId: 'warden_brazier',
          floor: 3,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 20,
          relicRewardGranted: true,
          relicId: CONTENT_PACK.relics[0]!.id,
        } as never,
      ],
    };
    const vmBossDefeat = projectRunStateToViewModel(bossDefeatState, { content: CONTENT_PACK });
    expect(vmBossDefeat.latestEventLine).not.toBeNull();
    expect(vmBossDefeat.latestEventLine!).toContain(CONTENT_PACK.relics[0]!.name);

    const shrineClaimState: RunState = {
      ...base,
      relics: revRelics.proxy as unknown as RunState['relics'],
      lastEvents: [{ type: 'shrine_claimed', shrineId: 'sh_rev' } as never],
    };
    const vmShrineClaim = projectRunStateToViewModel(shrineClaimState, { content: CONTENT_PACK });
    expect(vmShrineClaim.latestEventLine).not.toBeNull();

    // [P2-2] Revoked Proxy state passed to resolveBossBattleTacticalHint must return null without throwing
    const revState = Proxy.revocable({}, {});
    revState.revoke();
    const validVm = projectRunStateToViewModel(base, { content: CONTENT_PACK });
    expect(() =>
      resolveBossBattleTacticalHint(revState.proxy as unknown as RunState, validVm, CONTENT_PACK),
    ).not.toThrow();
    expect(
      resolveBossBattleTacticalHint(revState.proxy as unknown as RunState, validVm, CONTENT_PACK),
    ).toBeNull();

    // [P2-4] Active faints during bench's on_turn_end enemy AoE counter -> activePausedOnTurnEnd MUST clear (no 离阵停回末)
    const enemyAoeCounter: SkillDef = {
      id: 'test_r158_p24_enemy_aoe_counter',
      name: '全阵反震',
      clan: 'corrode',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 50,
      cost: { type: 'none', amount: 0 },
      description: '受击反震全阵。',
      effects: [{ kind: 'damage', power: 50 }],
    };
    const calmEnemySkill: SkillDef = {
      id: 'test_r158_p24_calm',
      name: '沉息守势',
      clan: 'corrode',
      element: 'water',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 0,
      cost: { type: 'none', amount: 0 },
      description: '蓄势。',
      effects: [{ kind: 'shield', power: 0 }],
    };
    const packP24: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, calmEnemySkill, enemyAoeCounter],
    };
    const activeLow: CreatureInstance = {
      ...base.party.members[0]!,
      uid: 'act_p24',
      speciesId: 'ember_brazier',
      hp: 10,
      maxHp: 120,
      shield: 0,
      spd: 20,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
      skillIds: ['basic_strike', 'ember_stoke'],
    };
    const benchSeep: CreatureInstance = {
      ...base.party.members[1]!,
      uid: 'bench_p24',
      speciesId: 'corrode_moss',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 20,
      statuses: [],
      skillIds: ['basic_strike', 'corrode_seep'],
    };
    const counterFoe: CreatureInstance = {
      ...base.party.members[2]!,
      uid: 'foe_p24',
      speciesId: 'corrode_abyss',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 40,
      def: 10,
      spd: 1,
      statuses: [],
      skillIds: [calmEnemySkill.id, enemyAoeCounter.id],
    };
    const p24State: RunState = {
      ...base,
      phase: 'battle',
      party: {
        ...base.party,
        activeIndex: 0,
        members: [activeLow, benchSeep, base.party.members[2]!],
      },
      battle: {
        encounterId: 'enc_p24',
        turn: 1,
        isBoss: false,
        allowEvade: true,
        enemies: [counterFoe],
        enemyIntents: [
          {
            actorUid: counterFoe.uid,
            skillId: calmEnemySkill.id,
            targetSide: 'enemy',
            targetRow: 'front',
            estimatedDamage: 0,
          },
        ],
        bossState: null,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        pactAttempts: 0,
        maxPactAttempts: 3,
        triggeredOnceKeys: [],
        skillCooldowns: {},
        enemyEnrageStacks: 0,
      } as unknown as NonNullable<RunState['battle']>,
    };
    const tipP24 =
      projectRunStateToViewModel(p24State, { content: packP24 }).party[1]?.switchForecast
        ?.tooltip ?? '';
    expect(tipP24).not.toContain('离阵停回末');
  });
});
