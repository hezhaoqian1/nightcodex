import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildBackFoeMiniTokens,
  findCounteringLivingEnemyElement,
  findWeaknessBenchAlly,
  findWeaknessBenchAllyWithRisk,
  fitBackFoeMiniTokens,
  hitTestBattleBackAllySlot,
  isNearUnlockedStairs,
  isStandingOnUnlockedStairs,
  resolveBackRowSnipeTargetIndex,
  resolveBattleFrontAllyIndex,
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
  resolveRecommendedPactReplaceSlot,
  shouldOpenPactReplaceModal,
  unitHasWeaknessSkill,
  type BackFoeMiniToken,
  type BackRowSnipeTargetInput,
  type BattleBackAllyHitTarget,
  type PactReplaceSlotCandidate,
  type PactReplaceTriggerInput,
} from '../src/scenes/sceneHelpers';
import { createRun, type BattleState, type CreatureInstance, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { StatusEffectView, UnitView } from '../src/ui/viewModel';

function createCappedSparseArrayProxy<T>(
  length: number,
  cap: number,
  entries: ReadonlyArray<readonly [number, T]> = [],
): {
  readonly array: T[];
  readonly getReadsAtOrAboveCap: () => number;
} {
  const backing = new Array<T>(length);
  for (const [idx, val] of entries) {
    backing[idx] = val;
  }
  let readsAtOrAboveCap = 0;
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
  });
  return {
    array: proxy,
    getReadsAtOrAboveCap: () => readsAtOrAboveCap,
  };
}

function makeRevokedArrayProxy<T>(initial: T[] = []): T[] {
  const { proxy, revoke } = Proxy.revocable(initial, {});
  revoke();
  return proxy;
}

function makeRevokedObjectProxy<T extends object>(initial: T): T {
  const { proxy, revoke } = Proxy.revocable(initial, {});
  revoke();
  return proxy;
}

function makeBaseBattleRun(isBoss: boolean): RunState {
  const base = createRun(20261220, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const foe: CreatureInstance = {
    ...base.party.members[2]!,
    uid: 'foe_boss_1',
    speciesId: 'ember_candle',
    clan: 'ember',
    element: 'fire',
    level: 3,
    hp: 90,
    maxHp: 90,
    atk: 18,
    def: 8,
    spd: 12,
    shield: isBoss ? 30 : 0,
    charge: 0,
    weakness: 0,
    statuses: [],
    skillIds: ['basic_strike'],
    row: 'front',
  };
  return {
    ...base,
    phase: 'battle',
    battle: {
      encounterId: 'enc_r150_3',
      tier: isBoss ? 'boss' : 'common',
      isBoss,
      turn: 1,
      allies: base.party.members,
      enemies: [foe],
      activeAllyIndex: 0,
      pactTargetUid: foe.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactFactors: {
        baseBp: 2500,
        hpBonusBp: 0,
        weaknessBonusBp: 0,
        relicBonusBp: 0,
        chanceBp: 2500,
        conditionMet: true,
      },
      skillCooldowns: {},
      brokenEnemyUids: [],
      triggeredOnceKeys: [],
      log: [],
      ...(isBoss
        ? {
            bossState: {
              bossUid: foe.uid,
              archetypeId: 'f3_kiln',
              phase: 1,
              nextSpecialIn: 2,
              enraged: false,
            },
          }
        : {}),
    } as unknown as BattleState,
  };
}

describe('[R150-3][P1] sceneHelpers revoked-Proxy & sparse-array boundary hardening', () => {
  it('never throws when unit.skillIds or state.relics is a revoked Proxy across coach & weakness helpers', () => {
    const battleRun = makeBaseBattleRun(false);
    const bossRun = makeBaseBattleRun(true);
    const battleVm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
    const bossVm = projectRunStateToViewModel(bossRun, { content: CONTENT_PACK });

    const revokedSkills = makeRevokedArrayProxy<string>(['probe_weakness']);
    const revokedRelics = makeRevokedArrayProxy<RunState['relics'][number]>([]);

    const poisonedActive: CreatureInstance = {
      ...battleRun.party.members[0]!,
      skillIds: revokedSkills,
    };
    const poisonedBench: CreatureInstance = {
      ...battleRun.party.members[1]!,
      skillIds: makeRevokedArrayProxy<string>(['corrode_sap']),
    };

    const poisonedBattleRun: RunState = {
      ...battleRun,
      relics: revokedRelics,
      party: {
        ...battleRun.party,
        members: [poisonedActive, poisonedBench, battleRun.party.members[2]!],
      },
    };
    const poisonedBossRun: RunState = {
      ...bossRun,
      relics: makeRevokedArrayProxy<RunState['relics'][number]>([]),
      party: {
        ...bossRun.party,
        members: [
          { ...bossRun.party.members[0]!, skillIds: makeRevokedArrayProxy<string>([]) },
          { ...bossRun.party.members[1]!, skillIds: makeRevokedArrayProxy<string>([]) },
          bossRun.party.members[2]!,
        ],
      },
    };

    expect(() => unitHasWeaknessSkill(poisonedActive, CONTENT_PACK)).not.toThrow();
    expect(unitHasWeaknessSkill(poisonedActive, CONTENT_PACK)).toBe(false);

    expect(() =>
      findWeaknessBenchAllyWithRisk(poisonedBattleRun, battleVm, CONTENT_PACK),
    ).not.toThrow();
    expect(() =>
      findWeaknessBenchAlly(poisonedBattleRun, battleVm, CONTENT_PACK),
    ).not.toThrow();
    expect(() =>
      resolveExploreOnboardingHint(poisonedBattleRun, battleVm, 0, false, CONTENT_PACK),
    ).not.toThrow();
    expect(() =>
      resolveBossBattleTacticalHint(poisonedBossRun, bossVm, CONTENT_PACK),
    ).not.toThrow();

    // Also verify revoked brokenEnemyUids / battle.enemies / party.members / dungeon.explored / tiles
    const revokedBossBattle: BattleState = {
      ...bossRun.battle!,
      brokenEnemyUids: makeRevokedArrayProxy<string>([]),
    };
    expect(() =>
      resolveBossBattleTacticalHint(
        { ...bossRun, battle: revokedBossBattle },
        bossVm,
        CONTENT_PACK,
      ),
    ).not.toThrow();

    const revokedExploreRun: RunState = {
      ...battleRun,
      phase: 'explore',
      relics: makeRevokedArrayProxy<RunState['relics'][number]>([]),
      party: {
        ...battleRun.party,
        members: makeRevokedArrayProxy<CreatureInstance>([]),
      },
      dungeon: {
        ...battleRun.dungeon,
        stairsUnlocked: true,
        explored: makeRevokedArrayProxy<boolean>([]),
        tiles: makeRevokedArrayProxy<RunState['dungeon']['tiles'][number]>([]),
        encounters: makeRevokedArrayProxy<RunState['dungeon']['encounters'][number]>([]),
      },
    };
    expect(() =>
      resolveExploreOnboardingHint(revokedExploreRun, battleVm, 0, false, CONTENT_PACK),
    ).not.toThrow();
    expect(() => isStandingOnUnlockedStairs(revokedExploreRun, battleVm)).not.toThrow();
    expect(() => isNearUnlockedStairs(revokedExploreRun, battleVm)).not.toThrow();
  });

  it('guards findCounteringLivingEnemyElement against revoked battle/enemies Proxies and caps 1e7 sparse scans to <= 64', () => {
    const revokedBattle = makeRevokedObjectProxy({ enemies: [] }) as unknown as BattleState;
    expect(() => findCounteringLivingEnemyElement(revokedBattle, 'metal')).not.toThrow();
    expect(findCounteringLivingEnemyElement(revokedBattle, 'metal')).toBeNull();

    const revokedEnemies = makeRevokedArrayProxy<CreatureInstance>([]);
    expect(() =>
      findCounteringLivingEnemyElement(
        { enemies: revokedEnemies } as unknown as BattleState,
        'metal',
      ),
    ).not.toThrow();
    expect(
      findCounteringLivingEnemyElement(
        { enemies: revokedEnemies } as unknown as BattleState,
        'metal',
      ),
    ).toBeNull();

    const fireFoe = { hp: 50, element: 'fire' } as unknown as CreatureInstance;
    const { array: sparseEnemies, getReadsAtOrAboveCap } = createCappedSparseArrayProxy<CreatureInstance>(
      1e7,
      64,
      [[100, fireFoe]],
    );
    const t0 = performance.now();
    const resFar = findCounteringLivingEnemyElement(
      { enemies: sparseEnemies } as unknown as BattleState,
      'metal',
    );
    const elapsedMs = performance.now() - t0;
    expect(resFar).toBeNull();
    expect(getReadsAtOrAboveCap()).toBe(0);
    expect(elapsedMs).toBeLessThan(20);

    const { array: sparseNear, getReadsAtOrAboveCap: getNearReads } =
      createCappedSparseArrayProxy<CreatureInstance>(1e7, 64, [[2, fireFoe]]);
    expect(
      findCounteringLivingEnemyElement(
        { enemies: sparseNear } as unknown as BattleState,
        'metal',
      ),
    ).toBe('fire');
    expect(getNearReads()).toBe(0);
  });

  it('hardens resolveBackRowSnipeTargetIndex against null/non-object/revoked Proxy inputs and 1e7 sparse enemies', () => {
    expect(() =>
      resolveBackRowSnipeTargetIndex(null as unknown as BackRowSnipeTargetInput),
    ).not.toThrow();
    expect(resolveBackRowSnipeTargetIndex(null as unknown as BackRowSnipeTargetInput)).toBeNull();
    expect(
      resolveBackRowSnipeTargetIndex(undefined as unknown as BackRowSnipeTargetInput),
    ).toBeNull();
    expect(resolveBackRowSnipeTargetIndex('bad' as unknown as BackRowSnipeTargetInput)).toBeNull();

    const revokedInput = makeRevokedObjectProxy({
      enemies: [],
      primarySkillRowTarget: 'back' as const,
      hasManualTargetSelection: false,
    });
    expect(() => resolveBackRowSnipeTargetIndex(revokedInput)).not.toThrow();
    expect(resolveBackRowSnipeTargetIndex(revokedInput)).toBeNull();

    const revokedEnemies = makeRevokedArrayProxy<{ readonly hp: number; readonly row: 'front' | 'back' }>([]);
    expect(() =>
      resolveBackRowSnipeTargetIndex({
        enemies: revokedEnemies,
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
      }),
    ).not.toThrow();
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: revokedEnemies,
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
      }),
    ).toBeNull();

    const revokedFoe = makeRevokedObjectProxy({ hp: 30, row: 'back' as const });
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: [
          { hp: 40, row: 'front' },
          revokedFoe,
          { hp: 25, row: 'back' },
        ],
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
      }),
    ).toBe(2);

    const { array: sparseEnemies, getReadsAtOrAboveCap } = createCappedSparseArrayProxy<{
      readonly hp: number;
      readonly row: 'front' | 'back';
    }>(1e7, 64, [
      [0, { hp: 40, row: 'front' }],
      [100, { hp: 30, row: 'back' }],
    ]);
    const t0 = performance.now();
    const sparseRes = resolveBackRowSnipeTargetIndex({
      enemies: sparseEnemies,
      primarySkillRowTarget: 'back',
      hasManualTargetSelection: false,
    });
    expect(performance.now() - t0).toBeLessThan(20);
    expect(sparseRes).toBeNull();
    expect(getReadsAtOrAboveCap()).toBe(0);
  });

  it('hardens resolveRecommendedPactReplaceSlot against null/revoked Proxies and 1e7 sparse members', () => {
    expect(
      resolveRecommendedPactReplaceSlot(
        null as unknown as readonly PactReplaceSlotCandidate[],
        0,
      ),
    ).toBe(-1);

    const revokedMembers = makeRevokedArrayProxy<PactReplaceSlotCandidate>([]);
    expect(() => resolveRecommendedPactReplaceSlot(revokedMembers, 0)).not.toThrow();
    expect(resolveRecommendedPactReplaceSlot(revokedMembers, 0)).toBe(-1);

    const revokedMember = makeRevokedObjectProxy<PactReplaceSlotCandidate>({
      speciesId: 'echo_eave',
      hp: 10,
      maxHp: 50,
    });
    const revokedMap = makeRevokedObjectProxy(new Map<string, 'common'>());
    expect(() =>
      resolveRecommendedPactReplaceSlot(
        [
          { speciesId: 'echo_eave', hp: 50, maxHp: 50 },
          revokedMember,
          { speciesId: 'corrode_moss', hp: 20, maxHp: 60 },
        ],
        0,
        revokedMap,
      ),
    ).not.toThrow();
    expect(
      resolveRecommendedPactReplaceSlot(
        [
          { speciesId: 'echo_eave', hp: 50, maxHp: 50 },
          revokedMember,
          { speciesId: 'corrode_moss', hp: 20, maxHp: 60 },
        ],
        0,
        revokedMap,
      ),
    ).toBe(2);

    const { array: sparseMembers, getReadsAtOrAboveCap } =
      createCappedSparseArrayProxy<PactReplaceSlotCandidate>(1e7, 64, [
        [0, { speciesId: 'echo_eave', hp: 50, maxHp: 50 }],
        [1, { speciesId: 'corrode_moss', hp: 30, maxHp: 60 }],
        [100, { speciesId: 'ember_candle', hp: 0, maxHp: 50 }],
      ]);
    const t0 = performance.now();
    const slot = resolveRecommendedPactReplaceSlot(sparseMembers, 0);
    expect(performance.now() - t0).toBeLessThan(20);
    expect(slot).toBe(1);
    expect(getReadsAtOrAboveCap()).toBe(0);
  });

  it('hardens buildBackFoeMiniTokens against null/primitive/revoked Proxies and 1e7 sparse statuses', () => {
    expect(
      buildBackFoeMiniTokens(
        null as unknown as Pick<UnitView, 'weakness' | 'statuses' | 'bondStatusBadge'>,
      ),
    ).toEqual([]);
    expect(
      buildBackFoeMiniTokens(
        42 as unknown as Pick<UnitView, 'weakness' | 'statuses' | 'bondStatusBadge'>,
      ),
    ).toEqual([]);

    const revokedFoe = makeRevokedObjectProxy({
      weakness: 2,
      statuses: [] as StatusEffectView[],
      bondStatusBadge: undefined,
    });
    expect(() => buildBackFoeMiniTokens(revokedFoe)).not.toThrow();
    expect(buildBackFoeMiniTokens(revokedFoe)).toEqual([]);

    const revokedBadge = makeRevokedObjectProxy({ label: '弱2/3', met: false });
    const revokedStatuses = makeRevokedArrayProxy<StatusEffectView>([]);
    expect(() =>
      buildBackFoeMiniTokens({
        weakness: 2,
        statuses: revokedStatuses,
        bondStatusBadge: revokedBadge,
      }),
    ).not.toThrow();
    expect(
      buildBackFoeMiniTokens({
        weakness: 2,
        statuses: revokedStatuses,
        bondStatusBadge: revokedBadge,
      }),
    ).toEqual([{ text: '弱2', color: expect.any(String) }]);

    const revokedStatus = makeRevokedObjectProxy<StatusEffectView>({
      id: 'corrode',
      shortLabel: '蚀',
      stacks: 2,
      tone: 'corrode',
    } as StatusEffectView);
    const { array: sparseStatuses, getReadsAtOrAboveCap } = createCappedSparseArrayProxy<
      StatusEffectView
    >(1e7, 64, [
      [0, revokedStatus],
      [
        1,
        {
          id: 'seal',
          shortLabel: '印',
          stacks: 3,
          tone: 'seal',
        } as StatusEffectView,
      ],
      [
        100,
        {
          id: 'corrode',
          shortLabel: '蚀',
          stacks: 4,
          tone: 'corrode',
        } as StatusEffectView,
      ],
    ]);
    const t0 = performance.now();
    const tokens = buildBackFoeMiniTokens({
      weakness: 1,
      statuses: sparseStatuses,
      bondStatusBadge: undefined,
    });
    expect(performance.now() - t0).toBeLessThan(20);
    expect(tokens.map((t) => t.text)).toEqual(['弱1', '印3↓']);
    expect(getReadsAtOrAboveCap()).toBe(0);
  });

  it('hardens nearby exported helpers (fitBackFoeMiniTokens, resolveBattleFrontAllyIndex, hitTestBattleBackAllySlot, shouldOpenPactReplaceModal)', () => {
    const revokedTokens = makeRevokedArrayProxy<BackFoeMiniToken>([]);
    const revokedWidths = makeRevokedArrayProxy<number>([]);
    expect(() => fitBackFoeMiniTokens(revokedTokens, revokedWidths, 120, 4)).not.toThrow();
    expect(fitBackFoeMiniTokens(revokedTokens, revokedWidths, 120, 4)).toEqual([]);

    const revokedAllies = makeRevokedArrayProxy<UnitView>([]);
    expect(() => resolveBattleFrontAllyIndex(revokedAllies)).not.toThrow();
    expect(resolveBattleFrontAllyIndex(revokedAllies)).toBe(-1);

    const { array: sparseAllies, getReadsAtOrAboveCap: getAllyReads } =
      createCappedSparseArrayProxy<UnitView>(1e7, 64, [
        [0, { isActive: false, hp: 40 } as UnitView],
        [100, { isActive: true, hp: 50 } as UnitView],
      ]);
    const tAlly = performance.now();
    expect(resolveBattleFrontAllyIndex(sparseAllies)).toBe(0);
    expect(performance.now() - tAlly).toBeLessThan(20);
    expect(getAllyReads()).toBe(0);

    const revokedTargets = makeRevokedArrayProxy<BattleBackAllyHitTarget>([]);
    expect(() => hitTestBattleBackAllySlot(200, 200, revokedTargets)).not.toThrow();
    expect(hitTestBattleBackAllySlot(200, 200, revokedTargets)).toBeNull();

    const { array: sparseTargets, getReadsAtOrAboveCap: getTargetReads } =
      createCappedSparseArrayProxy<BattleBackAllyHitTarget>(1e7, 64, [
        [100, { partyIndex: 2, pos: { x: 200, y: 200 }, size: 80, alive: true }],
      ]);
    const tHit = performance.now();
    expect(hitTestBattleBackAllySlot(200, 200, sparseTargets)).toBeNull();
    expect(performance.now() - tHit).toBeLessThan(20);
    expect(getTargetReads()).toBe(0);

    const revokedPactInput = makeRevokedObjectProxy<PactReplaceTriggerInput>({
      isPreview: false,
      phase: 'battle',
      partySize: 3,
      hasLivingActiveMember: true,
      hasLivingEnemy: true,
      pactConditionMet: true,
      pactAttempts: 0,
      maxPactAttempts: 3,
    });
    expect(() => shouldOpenPactReplaceModal(null as unknown as PactReplaceTriggerInput)).not.toThrow();
    expect(shouldOpenPactReplaceModal(null as unknown as PactReplaceTriggerInput)).toBe(false);
    expect(() => shouldOpenPactReplaceModal(revokedPactInput)).not.toThrow();
    expect(shouldOpenPactReplaceModal(revokedPactInput)).toBe(false);
  });
});
