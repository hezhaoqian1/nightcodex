import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import {
  getCachedAffixIds,
  getCachedPrimaryFoeStatusChips,
  isActiveBackSnipeSkillCastableNow,
} from '../src/scenes/exploreSceneHelpers';
import {
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { AffixView, StatusEffectView, UiViewModel } from '../src/ui/viewModel';

function makeRevokedProxy<T extends object>(target: T = {} as T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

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

function makeBattleState(
  base: RunState,
  opts: {
    readonly isBoss: boolean;
    readonly activeOverrides?: Partial<CreatureInstance>;
    readonly enemyOverrides?: Partial<CreatureInstance>;
    readonly backEnemyOverrides?: Partial<CreatureInstance>;
  },
): RunState {
  const ally0: CreatureInstance = {
    ...base.party.members[0]!,
    uid: 'ally_r160_0',
    row: 'front',
    ...opts.activeOverrides,
  };
  const ally1: CreatureInstance = {
    ...base.party.members[1]!,
    uid: 'ally_r160_1',
    row: 'back',
  };
  const ally2: CreatureInstance = {
    ...base.party.members[2]!,
    uid: 'ally_r160_2',
    row: 'back',
  };
  const frontFoe: CreatureInstance = {
    ...base.party.members[0]!,
    uid: opts.isBoss ? 'boss_r160' : 'foe_r160_front',
    speciesId: opts.isBoss ? 'f3_boss_warden' : 'ember_candle',
    clan: 'ember',
    element: 'fire',
    row: 'front',
    hp: opts.isBoss ? 260 : 80,
    maxHp: opts.isBoss ? 260 : 80,
    shield: opts.isBoss ? 30 : 0,
    atk: 18,
    def: 8,
    spd: 8,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    statuses: [],
    skillIds: ['basic_strike'],
    ...opts.enemyOverrides,
  };
  const enemies: CreatureInstance[] = [frontFoe];
  if (opts.backEnemyOverrides !== undefined) {
    enemies.push({
      ...frontFoe,
      uid: 'foe_r160_back',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      row: 'back',
      hp: 60,
      maxHp: 60,
      shield: 0,
      ...opts.backEnemyOverrides,
    });
  }
  return {
    ...base,
    phase: 'battle',
    floor: 1,
    party: {
      ...base.party,
      activeIndex: 0,
      members: [ally0, ally1, ally2],
    },
    battle: {
      encounterId: opts.isBoss ? 'enc_r160_boss' : 'enc_r160_normal',
      turn: 1,
      isBoss: opts.isBoss,
      allowEvade: !opts.isBoss,
      enemies,
      enemyIntents: [
        {
          actorUid: frontFoe.uid,
          skillId: 'basic_strike',
          targetSide: 'party',
          targetRow: 'front',
          estimatedDamage: 12,
        },
      ],
      bossState: opts.isBoss
        ? {
            archetypeId: 'warden_brazier',
            bossUid: frontFoe.uid,
            phase: 1,
            maxPhases: 3,
            phaseThresholdsBp: [6600, 3300],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: {
              ultimateId: 'warden_furnace_burst',
              element: 'fire',
              basePower: 120,
              pierceShield: false,
              targetRow: 'all',
              remainingTurns: 2,
              totalTurns: 2,
              interruptKinds: ['counter_element'],
              backlashDamageBp: 1200,
              backlashWeakness: 2,
              backlashVulnerable: 2,
            },
          }
        : null,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      pactAttempts: 0,
      maxPactAttempts: 3,
      triggeredOnceKeys: [],
      skillCooldowns: {},
      enemyEnrageStacks: 0,
    } as unknown as NonNullable<RunState['battle']>,
  };
}

describe('R160 Spot-Check Audit 1f9e4bd8 [P1-1] & [P1-2]: hp_pct parity & revoked Proxy guards', () => {
  describe('[P1-1] isActiveBackSnipeSkillCastableNow hp_pct parity with sim step()', () => {
    const hpPctBackSnipe: SkillDef = {
      id: 'r160_hp_pct_back_snipe',
      name: '燃血狙影',
      description: '消耗气血直击后排夜兽',
      element: 'fire',
      clan: 'ember',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 18,
      cost: { type: 'hp_pct', amount: 1000 },
      effects: [{ kind: 'damage', power: 18 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, hpPctBackSnipe],
    };

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly hp: number;
      readonly maxHp: number;
      readonly expectedCastable: boolean;
    }> = [
      { label: 'fractional hp 1.5 with maxHp 10 floors to 1 <= cost 1', hp: 1.5, maxHp: 10, expectedCastable: false },
      { label: 'fractional hp 1.99 with maxHp 10 floors to 1 <= cost 1', hp: 1.99, maxHp: 10, expectedCastable: false },
      { label: 'sub-1 hp 0.5 with maxHp 10 floors to 0', hp: 0.5, maxHp: 10, expectedCastable: false },
      { label: 'fractional hp 2.1 with maxHp 10 floors to 2 > cost 1', hp: 2.1, maxHp: 10, expectedCastable: true },
      {
        label: 'huge maxHp 10_000_000 clamps to 1_000_000 -> cost 100_000 < hp 200_000',
        hp: 200_000,
        maxHp: 10_000_000,
        expectedCastable: true,
      },
      {
        label: 'huge maxHp 10_000_000 exact boundary hp 100_000 == cost 100_000',
        hp: 100_000,
        maxHp: 10_000_000,
        expectedCastable: false,
      },
      {
        label: 'huge maxHp 10_000_000 fractional boundary hp 100_000.9 floors to 100_000',
        hp: 100_000.9,
        maxHp: 10_000_000,
        expectedCastable: false,
      },
      {
        label: 'huge maxHp 10_000_000 boundary hp 100_001 > cost 100_000',
        hp: 100_001,
        maxHp: 10_000_000,
        expectedCastable: true,
      },
    ];

    for (const tc of cases) {
      it(`matches sim step() for ${tc.label}`, () => {
        const base = makeBaseRun(2026161);
        const state = makeBattleState(base, {
          isBoss: false,
          activeOverrides: {
            hp: tc.hp,
            maxHp: tc.maxHp,
            skillIds: [hpPctBackSnipe.id],
          },
          backEnemyOverrides: { hp: 60, maxHp: 60 },
        });
        const actor = state.party.members[0]!;
        const backFoe = state.battle!.enemies[1]!;

        const helperCastable = isActiveBackSnipeSkillCastableNow(
          actor,
          hpPctBackSnipe,
          state.battle!.skillCooldowns,
          backFoe,
        );
        const nextState = step(
          state,
          { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
          customPack,
        );
        const simCastSucceeded = nextState.lastEvents.some(
          (ev) => ev.type === 'attack_resolved',
        );

        expect(simCastSucceeded).toBe(tc.expectedCastable);
        expect(helperCastable).toBe(tc.expectedCastable);
      });
    }

    it('clamps sub-1 positive maxHp to [1, 1_000_000] and reads hp/maxHp getters once', () => {
      let hpReads = 0;
      let maxHpReads = 0;
      const singleReadUnit = {
        uid: 'u_single_hp',
        get hp(): number {
          hpReads += 1;
          return hpReads === 1 ? 1.5 : 999;
        },
        get maxHp(): number {
          maxHpReads += 1;
          return maxHpReads === 1 ? 0.5 : 100;
        },
      };
      expect(
        isActiveBackSnipeSkillCastableNow(singleReadUnit, hpPctBackSnipe, {}, null),
      ).toBe(false);
      expect(hpReads).toBe(1);
      expect(maxHpReads).toBe(1);

      expect(
        isActiveBackSnipeSkillCastableNow(
          { uid: 'u_nan_hp', hp: Number.NaN, maxHp: 100 },
          hpPctBackSnipe,
          {},
          null,
        ),
      ).toBe(false);
      expect(
        isActiveBackSnipeSkillCastableNow(
          { uid: 'u_inf_maxhp', hp: 50, maxHp: Number.POSITIVE_INFINITY },
          hpPctBackSnipe,
          {},
          null,
        ),
      ).toBe(false);
      expect(
        isActiveBackSnipeSkillCastableNow(
          { uid: 'u_zero_hp', hp: 0, maxHp: 100 },
          hpPctBackSnipe,
          {},
          null,
        ),
      ).toBe(false);
    });
  });

  describe('[P1-2] isActiveBackSnipeSkillCastableNow fails closed on revoked Proxies & bounds sparse statuses', () => {
    const noneBackSnipe: SkillDef = {
      id: 'r160_none_back_snipe',
      name: '轻影穿排',
      description: '无消耗后排试探',
      element: 'wood',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 12 }],
    };
    const chargeBackSnipe: SkillDef = {
      ...noneBackSnipe,
      id: 'r160_charge_back_snipe',
      cost: { type: 'charge', amount: 2 },
    };
    const hpBackSnipe: SkillDef = {
      ...noneBackSnipe,
      id: 'r160_hp_back_snipe',
      cost: { type: 'hp_pct', amount: 1000 },
    };
    const selfStacksBackSnipe: SkillDef = {
      ...noneBackSnipe,
      id: 'r160_self_stacks_back_snipe',
      cost: { type: 'stacks', from: 'self', statusId: 'corrode', amount: 1 },
    };
    const targetStacksBackSnipe: SkillDef = {
      ...noneBackSnipe,
      id: 'r160_target_stacks_back_snipe',
      cost: { type: 'stacks', from: 'target', statusId: 'seal', amount: 1 },
    };
    const targetWeaknessBackSnipe: SkillDef = {
      ...noneBackSnipe,
      id: 'r160_target_weak_back_snipe',
      cost: { type: 'stacks', from: 'target', statusId: 'weakness', amount: 1 },
    };
    const validUnit = {
      uid: 'ally_valid',
      hp: 80,
      maxHp: 100,
      charge: 3,
      weakness: 1,
      statuses: [{ id: 'corrode', stacks: 2 }],
    };
    const validBackFoe = {
      uid: 'foe_valid',
      hp: 50,
      maxHp: 50,
      weakness: 1,
      statuses: [{ id: 'seal', stacks: 2 }],
    };

    it('returns false without throwing for revoked activeMember, def, def.cost, skillCooldowns, or firstLivingBackEnemy', () => {
      const revUnit = makeRevokedProxy(validUnit);
      const revDef = makeRevokedProxy(noneBackSnipe);
      const revCost = makeRevokedProxy({ type: 'hp_pct' as const, amount: 1000 });
      const revCooldowns = makeRevokedProxy<Record<string, number>>({});
      const revFoe = makeRevokedProxy(validBackFoe);

      expect(() =>
        isActiveBackSnipeSkillCastableNow(revUnit, noneBackSnipe, {}, validBackFoe),
      ).not.toThrow();
      expect(isActiveBackSnipeSkillCastableNow(revUnit, noneBackSnipe, {}, validBackFoe)).toBe(false);
      expect(
        isActiveBackSnipeSkillCastableNow(revUnit, noneBackSnipe, undefined, validBackFoe),
      ).toBe(false);
      expect(isActiveBackSnipeSkillCastableNow(revUnit, chargeBackSnipe, {}, validBackFoe)).toBe(false);
      expect(isActiveBackSnipeSkillCastableNow(revUnit, hpBackSnipe, {}, validBackFoe)).toBe(false);
      expect(
        isActiveBackSnipeSkillCastableNow(revUnit, selfStacksBackSnipe, {}, validBackFoe),
      ).toBe(false);

      expect(() =>
        isActiveBackSnipeSkillCastableNow(validUnit, revDef, {}, validBackFoe),
      ).not.toThrow();
      expect(isActiveBackSnipeSkillCastableNow(validUnit, revDef, {}, validBackFoe)).toBe(false);

      const defWithRevCost: SkillDef = {
        ...noneBackSnipe,
        cost: revCost,
      };
      expect(() =>
        isActiveBackSnipeSkillCastableNow(validUnit, defWithRevCost, {}, validBackFoe),
      ).not.toThrow();
      expect(isActiveBackSnipeSkillCastableNow(validUnit, defWithRevCost, {}, validBackFoe)).toBe(false);

      expect(() =>
        isActiveBackSnipeSkillCastableNow(validUnit, noneBackSnipe, revCooldowns, validBackFoe),
      ).not.toThrow();
      expect(
        isActiveBackSnipeSkillCastableNow(validUnit, noneBackSnipe, revCooldowns, validBackFoe),
      ).toBe(false);

      const throwingCdMap = {
        get [`${validUnit.uid}:${noneBackSnipe.id}`](): number {
          throw new Error('boom-cd-getter');
        },
      };
      expect(
        isActiveBackSnipeSkillCastableNow(validUnit, noneBackSnipe, throwingCdMap, validBackFoe),
      ).toBe(false);

      expect(() =>
        isActiveBackSnipeSkillCastableNow(validUnit, targetStacksBackSnipe, {}, revFoe),
      ).not.toThrow();
      expect(
        isActiveBackSnipeSkillCastableNow(validUnit, targetStacksBackSnipe, {}, revFoe),
      ).toBe(false);
      expect(() =>
        isActiveBackSnipeSkillCastableNow(validUnit, targetWeaknessBackSnipe, {}, revFoe),
      ).not.toThrow();
      expect(
        isActiveBackSnipeSkillCastableNow(validUnit, targetWeaknessBackSnipe, {}, revFoe),
      ).toBe(false);
    });

    it('handles revoked statuses array, revoked status element, and 2M sparse statuses array in bounded time', () => {
      const revStatuses = makeRevokedProxy<Array<{ id: string; stacks: number }>>([]);
      expect(() =>
        isActiveBackSnipeSkillCastableNow(
          validUnit,
          targetStacksBackSnipe,
          {},
          { ...validBackFoe, statuses: revStatuses },
        ),
      ).not.toThrow();
      expect(
        isActiveBackSnipeSkillCastableNow(
          validUnit,
          targetStacksBackSnipe,
          {},
          { ...validBackFoe, statuses: revStatuses },
        ),
      ).toBe(false);

      const revStatusEntry = makeRevokedProxy({ id: 'seal', stacks: 1 });
      expect(
        isActiveBackSnipeSkillCastableNow(
          validUnit,
          targetStacksBackSnipe,
          {},
          { ...validBackFoe, statuses: [revStatusEntry, { id: 'seal', stacks: 1 }] },
        ),
      ).toBe(true);

      const sparseStatuses = new Array<{ id: string; stacks: number }>(2_000_000);
      sparseStatuses[0] = { id: 'seal', stacks: 1 };
      const t0 = performance.now();
      const res = isActiveBackSnipeSkillCastableNow(
        validUnit,
        targetStacksBackSnipe,
        {},
        { ...validBackFoe, statuses: sparseStatuses },
      );
      expect(performance.now() - t0).toBeLessThan(80);
      expect(res).toBe(true);
    });
  });

  describe('[P1-2] resolveBossBattleTacticalHint & resolveExploreOnboardingHint fail closed on revoked Proxies', () => {
    it('resolveBossBattleTacticalHint never throws on revoked snapshot, snapshot.battle, binding, state, battle fields, or content', () => {
      const base = makeBaseRun(2026162);
      const bossBattle = makeBattleState(base, { isBoss: true });
      const vmBattle = projectRunStateToViewModel(bossBattle, { content: CONTENT_PACK });

      const normalHint = resolveBossBattleTacticalHint(bossBattle, vmBattle, CONTENT_PACK);
      expect(normalHint).not.toBeNull();
      expect(findForbiddenTerm(normalHint!.text)).toBeNull();

      const revSnap = makeRevokedProxy<UiViewModel>(vmBattle);
      expect(() =>
        resolveBossBattleTacticalHint(bossBattle, revSnap, CONTENT_PACK),
      ).not.toThrow();

      const revSnapBattle = makeRevokedProxy(vmBattle.battle!);
      expect(() =>
        resolveBossBattleTacticalHint(
          bossBattle,
          { ...vmBattle, battle: revSnapBattle },
          CONTENT_PACK,
        ),
      ).not.toThrow();

      const revBinding = makeRevokedProxy(vmBattle.battle!.binding ?? {});
      expect(() =>
        resolveBossBattleTacticalHint(
          bossBattle,
          {
            ...vmBattle,
            battle: {
              ...vmBattle.battle!,
              binding: revBinding as unknown as NonNullable<UiViewModel['battle']>['binding'],
            },
          },
          CONTENT_PACK,
        ),
      ).not.toThrow();

      const revFoes = makeRevokedProxy(vmBattle.battle!.foes);
      const revActiveSkills = makeRevokedProxy(vmBattle.battle!.activeSkills);
      expect(() =>
        resolveBossBattleTacticalHint(
          bossBattle,
          {
            ...vmBattle,
            battle: {
              ...vmBattle.battle!,
              foes: revFoes,
              activeSkills: revActiveSkills,
            },
          },
          CONTENT_PACK,
        ),
      ).not.toThrow();

      const revState = makeRevokedProxy<RunState>(bossBattle);
      expect(() =>
        resolveBossBattleTacticalHint(revState, vmBattle, CONTENT_PACK),
      ).not.toThrow();
      expect(resolveBossBattleTacticalHint(revState, vmBattle, CONTENT_PACK)).toBeNull();

      const hostileBrokenBattle = new Proxy(bossBattle.battle!, {
        get(target, prop, receiver) {
          if (prop === 'brokenEnemyUids' || prop === 'enemyShieldBroken') {
            throw new TypeError('revoked-brokenEnemyUids');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      expect(() =>
        resolveBossBattleTacticalHint(
          { ...bossBattle, battle: hostileBrokenBattle },
          vmBattle,
          CONTENT_PACK,
        ),
      ).not.toThrow();
      expect(
        resolveBossBattleTacticalHint(
          { ...bossBattle, battle: hostileBrokenBattle },
          vmBattle,
          CONTENT_PACK,
        ),
      ).toBeNull();

      const hostilePactBattle = new Proxy(bossBattle.battle!, {
        get(target, prop, receiver) {
          if (prop === 'pactTargetUid' || prop === 'pactFactors') {
            throw new TypeError('revoked-pactTargetUid');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      expect(() =>
        resolveBossBattleTacticalHint(
          { ...bossBattle, battle: hostilePactBattle },
          vmBattle,
          CONTENT_PACK,
        ),
      ).not.toThrow();
      expect(
        resolveBossBattleTacticalHint(
          { ...bossBattle, battle: hostilePactBattle },
          vmBattle,
          CONTENT_PACK,
        ),
      ).toBeNull();

      const revContent = makeRevokedProxy<ContentPack>(CONTENT_PACK);
      expect(() =>
        resolveBossBattleTacticalHint(bossBattle, vmBattle, revContent),
      ).not.toThrow();

      // Shield-broken, non-charging Boss exercises Priority 3..6 downstream snapshot reads too
      const brokenBossBattle: RunState = {
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemyShieldBroken: true,
          brokenEnemyUids: [bossBattle.battle!.enemies[0]!.uid],
          bossState: {
            ...bossBattle.battle!.bossState!,
            charge: null,
          },
          enemies: [
            {
              ...bossBattle.battle!.enemies[0]!,
              shield: 0,
              hp: 100,
            },
          ],
        },
      };
      const vmBrokenBoss = projectRunStateToViewModel(brokenBossBattle, {
        content: CONTENT_PACK,
      });
      const brokenRevHint = resolveBossBattleTacticalHint(
        brokenBossBattle,
        makeRevokedProxy<UiViewModel>(vmBrokenBoss),
        CONTENT_PACK,
      );
      if (brokenRevHint !== null) {
        expect(findForbiddenTerm(brokenRevHint.text)).toBeNull();
      }
      expect(() =>
        resolveBossBattleTacticalHint(
          brokenBossBattle,
          { ...vmBrokenBoss, battle: makeRevokedProxy(vmBrokenBoss.battle!) },
          CONTENT_PACK,
        ),
      ).not.toThrow();
    });

    it('resolveExploreOnboardingHint never throws on revoked snapshot, snapshot.dungeon/battle, state, or content', () => {
      const base = makeBaseRun(2026163);
      const vmExplore = projectRunStateToViewModel(base, { content: CONTENT_PACK });

      const normalExploreHint = resolveExploreOnboardingHint(
        base,
        vmExplore,
        0,
        false,
        CONTENT_PACK,
      );
      expect(normalExploreHint).not.toBeNull();
      expect(findForbiddenTerm(normalExploreHint!.text)).toBeNull();

      const revExploreSnap = makeRevokedProxy<UiViewModel>(vmExplore);
      expect(() =>
        resolveExploreOnboardingHint(base, revExploreSnap, 0, false, CONTENT_PACK),
      ).not.toThrow();
      expect(
        resolveExploreOnboardingHint(base, revExploreSnap, 0, false, CONTENT_PACK),
      ).toBeNull();

      const revDungeon = makeRevokedProxy(vmExplore.dungeon);
      expect(() =>
        resolveExploreOnboardingHint(
          base,
          { ...vmExplore, dungeon: revDungeon },
          0,
          false,
          CONTENT_PACK,
        ),
      ).not.toThrow();
      expect(
        resolveExploreOnboardingHint(
          base,
          { ...vmExplore, dungeon: revDungeon },
          0,
          false,
          CONTENT_PACK,
        ),
      ).toBeNull();

      const normalBattle = makeBattleState(base, { isBoss: false });
      const vmNormalBattle = projectRunStateToViewModel(normalBattle, { content: CONTENT_PACK });
      const normalBattleHint = resolveExploreOnboardingHint(
        normalBattle,
        vmNormalBattle,
        0,
        false,
        CONTENT_PACK,
      );
      expect(normalBattleHint).not.toBeNull();
      expect(findForbiddenTerm(normalBattleHint!.text)).toBeNull();

      const revNormalBattleSnap = makeRevokedProxy<UiViewModel>(vmNormalBattle);
      expect(() =>
        resolveExploreOnboardingHint(normalBattle, revNormalBattleSnap, 0, false, CONTENT_PACK),
      ).not.toThrow();
      expect(
        resolveExploreOnboardingHint(normalBattle, revNormalBattleSnap, 0, false, CONTENT_PACK),
      ).toBeNull();

      const revNormalBattleView = makeRevokedProxy(vmNormalBattle.battle!);
      expect(() =>
        resolveExploreOnboardingHint(
          normalBattle,
          { ...vmNormalBattle, battle: revNormalBattleView },
          0,
          false,
          CONTENT_PACK,
        ),
      ).not.toThrow();
      expect(
        resolveExploreOnboardingHint(
          normalBattle,
          { ...vmNormalBattle, battle: revNormalBattleView },
          0,
          false,
          CONTENT_PACK,
        ),
      ).toBeNull();

      const bossBattle = makeBattleState(base, { isBoss: true });
      const vmBossBattle = projectRunStateToViewModel(bossBattle, { content: CONTENT_PACK });
      const revBossSnap = makeRevokedProxy<UiViewModel>(vmBossBattle);
      expect(() =>
        resolveExploreOnboardingHint(bossBattle, revBossSnap, 0, false, CONTENT_PACK),
      ).not.toThrow();

      const revState = makeRevokedProxy<RunState>(normalBattle);
      expect(() =>
        resolveExploreOnboardingHint(revState, vmNormalBattle, 0, false, CONTENT_PACK),
      ).not.toThrow();
      expect(
        resolveExploreOnboardingHint(revState, vmNormalBattle, 0, false, CONTENT_PACK),
      ).toBeNull();

      const revContent = makeRevokedProxy<ContentPack>(CONTENT_PACK);
      expect(() =>
        resolveExploreOnboardingHint(normalBattle, vmNormalBattle, 0, false, revContent),
      ).not.toThrow();
    });
  });

  describe('[R3-P2-2] getCachedAffixIds & getCachedPrimaryFoeStatusChips probe element Proxy liveness', () => {
    it('invalidates cached affix IDs and status chips after element Proxy revocation without breaking frozen ref reuse', () => {
      const revAffix = Proxy.revocable<AffixView>(
        { id: 'afx_test', name: '试炼印', summary: '测试', polarity: 'positive' },
        {},
      );
      const affixes = Object.freeze([revAffix.proxy]);
      const firstAffixes = getCachedAffixIds(affixes);
      expect(firstAffixes).toEqual(['afx_test']);
      expect(getCachedAffixIds(affixes)).toBe(firstAffixes);
      revAffix.revoke();
      expect(getCachedAffixIds(affixes)).toEqual([]);

      const revStatus = Proxy.revocable<StatusEffectView>(
        { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 2, tone: 'corrode' },
        {},
      );
      const statuses = Object.freeze([revStatus.proxy]);
      const firstChips = getCachedPrimaryFoeStatusChips(statuses);
      expect(firstChips.map((c) => c.text)).toEqual(['蚀3']);
      expect(getCachedPrimaryFoeStatusChips(statuses)).toBe(firstChips);
      revStatus.revoke();
      expect(getCachedPrimaryFoeStatusChips(statuses)).toEqual([]);
    });
  });

  describe('Hygiene & barrel import invariants', () => {
    it('keeps sceneHelpers.ts, exploreSceneHelpers.ts, and this test clean of forbidden terms and non-barrel sim imports', () => {
      const root = path.resolve(__dirname, '..');
      for (const rel of [
        'src/scenes/sceneHelpers.ts',
        'src/scenes/exploreSceneHelpers.ts',
        'tests/r160-audit-scene-helpers-proxy-and-hp-parity.test.ts',
      ]) {
        const src = fs.readFileSync(path.join(root, rel), 'utf8');
        expect(findForbiddenTerm(src), `findForbiddenTerm hit in ${rel}`).toBeNull();
        if (rel.startsWith('src/scenes/')) {
          const simImports = [...src.matchAll(/from\s+['"](\.\.\/sim[^'"]*)['"]/g)].map(
            (m) => m[1],
          );
          for (const spec of simImports) {
            expect(spec, `non-barrel sim import in ${rel}`).toBe('../sim/index');
          }
        }
      }
    });
  });
});
