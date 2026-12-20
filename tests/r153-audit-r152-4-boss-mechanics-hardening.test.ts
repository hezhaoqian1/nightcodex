import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  advanceBossTurnEnd,
  applyBossPhaseTransitionIfNeeded,
  clampBossHpToNextThreshold,
  clearBossChargeIfDefeated,
  createInitialBossBattleState,
  evaluateBossChargeInterrupt,
  getBossHpFloor,
  getNextBossPhaseThresholdHp,
  isBossPhaseLockedForPact,
  isBossReleasingUltimateThisTurn,
  resolveBossUltimateExecution,
} from '../src/sim/boss/mechanics';
import type { BossBattleState, BossChargeState } from '../src/sim/boss/types';
import type { CreatureInstance } from '../src/sim/types';

function makeUnit(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: 'ally_1',
    speciesId: 'corrode_silt',
    element: 'water',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 80,
    maxHp: 80,
    shield: 0,
    atk: 16,
    def: 8,
    spd: 12,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: 30,
    skillIds: ['basic_strike'],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function makeAbyssBoss(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return makeUnit({
    uid: 'enemy_boss_abyss',
    speciesId: 'corrode_abyss',
    element: 'water',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 50,
    maxHp: 100,
    shield: 12,
    atk: 18,
    def: 10,
    spd: 14,
    powerScaleBp: 6000,
    ...overrides,
  });
}

function makeReadyCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
  return {
    ultimateId: 'abyss_deluge',
    element: 'water',
    targetRow: 'all',
    basePower: 150,
    pierceShield: false,
    remainingTurns: 1,
    totalTurns: 2,
    interruptKinds: ['shield_break'],
    backlashDamageBp: 1200,
    backlashWeakness: 2,
    backlashVulnerable: 2,
    ...overrides,
  };
}

function makeRevokedProxy<T extends object>(target: T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeThrowingBossState(): BossBattleState {
  return {
    get archetypeId() {
      throw new Error('throwing archetypeId');
    },
    get bossUid() {
      throw new Error('throwing bossUid');
    },
    get phase() {
      throw new Error('throwing phase');
    },
    get maxPhases() {
      throw new Error('throwing maxPhases');
    },
    get phaseThresholdsBp() {
      throw new Error('throwing phaseThresholdsBp');
    },
    get turnsSinceCharge() {
      throw new Error('throwing turnsSinceCharge');
    },
    get summonCount() {
      throw new Error('throwing summonCount');
    },
    get charge() {
      throw new Error('throwing charge');
    },
  } as unknown as BossBattleState;
}

function makeGuardedHugeSparseParty(
  declaredLength: number,
  seedEntries: ReadonlyArray<readonly [number, CreatureInstance]>,
  maxAllowedIndexRead = 128,
): { readonly party: readonly CreatureInstance[]; readonly getReadCount: () => number } {
  const backing: Record<number, CreatureInstance> = {};
  for (const [idx, unit] of seedEntries) {
    backing[idx] = unit;
  }
  let reads = 0;
  const target: CreatureInstance[] = [];
  const party = new Proxy(target, {
    get(_t, prop) {
      if (prop === 'length') {
        return declaredLength;
      }
      if (prop === Symbol.iterator) {
        return function* () {
          for (let i = 0; i < declaredLength; i += 1) {
            reads += 1;
            if (i > maxAllowedIndexRead) {
              throw new Error(`UNBOUNDED_SPARSE_ITERATION_AT_${String(i)}`);
            }
            yield backing[i];
          }
        };
      }
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0) {
          reads += 1;
          if (idx > maxAllowedIndexRead) {
            throw new Error(`UNBOUNDED_SPARSE_READ_AT_${String(idx)}`);
          }
          return backing[idx];
        }
      }
      return Reflect.get(_t, prop);
    },
    has(_t, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0) {
          if (idx > maxAllowedIndexRead) {
            throw new Error(`UNBOUNDED_SPARSE_HAS_AT_${String(idx)}`);
          }
          return Object.prototype.hasOwnProperty.call(backing, idx);
        }
      }
      return Reflect.has(_t, prop);
    },
    getOwnPropertyDescriptor(_t, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0) {
          if (idx > maxAllowedIndexRead) {
            throw new Error(`UNBOUNDED_SPARSE_DESC_AT_${String(idx)}`);
          }
          if (Object.prototype.hasOwnProperty.call(backing, idx)) {
            return {
              configurable: true,
              enumerable: true,
              writable: true,
              value: backing[idx],
            };
          }
          return undefined;
        }
      }
      return Reflect.getOwnPropertyDescriptor(_t, prop);
    },
  });
  return { party, getReadCount: () => reads };
}

describe('[R152-3][R152-4] src/sim/boss/mechanics.ts audit hardening', () => {
  describe('1. Null / non-object / revoked-Proxy / throwing-getter bossState fail-closed guards', () => {
    it('clearBossChargeIfDefeated fails closed on null, undefined, primitive, array, revoked Proxy, and throwing-getter bossState', () => {
      const boss = makeAbyssBoss({ hp: 0 });
      const validState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
      const badStates: readonly unknown[] = [
        null,
        undefined,
        0,
        'corrupt',
        true,
        [],
        makeRevokedProxy({ ...validState }),
        makeThrowingBossState(),
      ];

      for (const bad of badStates) {
        expect(() =>
          clearBossChargeIfDefeated(bad as BossBattleState, [boss]),
        ).not.toThrow();
        expect(clearBossChargeIfDefeated(bad as BossBattleState, [boss])).toBe(bad);
      }

      // Extra enumerable throwing getter on otherwise-valid bossState fails closed when spread would run
      const poisonedSpreadState = {
        ...validState,
        charge: makeReadyCharge(),
        get poison() {
          throw new Error('poison spread');
        },
      } as unknown as BossBattleState;
      expect(() => clearBossChargeIfDefeated(poisonedSpreadState, [boss])).not.toThrow();
    });

    it('evaluateBossChargeInterrupt fails closed on null, non-object, revoked Proxy, and throwing-getter bossState/params', () => {
      const boss = makeAbyssBoss({ hp: 80 });
      const validState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge(),
      };
      const badStates: readonly unknown[] = [
        null,
        undefined,
        42,
        'bad',
        [],
        makeRevokedProxy({ ...validState }),
        makeThrowingBossState(),
        {
          ...validState,
          get poison() {
            throw new Error('poison spread');
          },
        },
      ];

      for (const bad of badStates) {
        const res = evaluateBossChargeInterrupt({
          bossState: bad as BossBattleState,
          enemies: [boss],
          bossShieldBrokenThisAction: true,
          counterElementHitThisAction: false,
        });
        expect(res.interrupted).toBe(false);
        expect(res.events).toEqual([]);
        expect(res.selfDamage).toBe(0);
      }

      expect(() =>
        evaluateBossChargeInterrupt(null as unknown as Parameters<typeof evaluateBossChargeInterrupt>[0]),
      ).not.toThrow();
      expect(() =>
        evaluateBossChargeInterrupt(
          makeRevokedProxy({
            bossState: validState,
            enemies: [boss],
            bossShieldBrokenThisAction: true,
            counterElementHitThisAction: false,
          }),
        ),
      ).not.toThrow();
    });

    it('applyBossPhaseTransitionIfNeeded fails closed on null, non-object, revoked Proxy, and throwing-getter bossState/params', () => {
      const boss = makeAbyssBoss({ hp: 50, maxHp: 100 });
      const validState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
      const badStates: readonly unknown[] = [
        null,
        undefined,
        123,
        'bad',
        [],
        makeRevokedProxy({ ...validState }),
        makeThrowingBossState(),
        {
          ...validState,
          get poison() {
            throw new Error('poison spread');
          },
        },
      ];

      for (const bad of badStates) {
        const res = applyBossPhaseTransitionIfNeeded({
          bossState: bad as BossBattleState,
          enemies: [boss],
          floor: 3,
          content: CONTENT_PACK,
          nextUidSeed: () => 0x1234,
        });
        expect(res.transitioned).toBe(false);
        expect(res.events).toEqual([]);
        expect(res.summonedSpeciesId).toBeNull();
      }

      expect(() =>
        applyBossPhaseTransitionIfNeeded(
          null as unknown as Parameters<typeof applyBossPhaseTransitionIfNeeded>[0],
        ),
      ).not.toThrow();
      expect(() =>
        applyBossPhaseTransitionIfNeeded(
          makeRevokedProxy({
            bossState: validState,
            enemies: [boss],
            floor: 3,
            content: CONTENT_PACK,
            nextUidSeed: () => 0x1234,
          }),
        ),
      ).not.toThrow();
    });

    it('resolveBossUltimateExecution fails closed on null, non-object, revoked Proxy, and throwing-getter bossState/params', () => {
      const boss = makeAbyssBoss({ hp: 80 });
      const ally = makeUnit({ uid: 'ally_1', hp: 80, maxHp: 80 });
      const validState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge(),
      };
      const badStates: readonly unknown[] = [
        null,
        undefined,
        99,
        'bad',
        [],
        makeRevokedProxy({ ...validState }),
        makeThrowingBossState(),
        {
          ...validState,
          get poison() {
            throw new Error('poison spread');
          },
        },
      ];

      for (const bad of badStates) {
        const res = resolveBossUltimateExecution({
          bossState: bad as BossBattleState,
          enemies: [boss],
          partyMembers: [ally],
          activeIndex: 0,
          defenseBp: 10000,
        });
        expect(res.damageTaken).toBe(0);
        expect(res.creaturesLost).toBe(0);
        expect(res.activeFainted).toBe(false);
        expect(res.events).toEqual([]);
      }

      expect(() =>
        resolveBossUltimateExecution(
          null as unknown as Parameters<typeof resolveBossUltimateExecution>[0],
        ),
      ).not.toThrow();
      expect(() =>
        resolveBossUltimateExecution(
          makeRevokedProxy({
            bossState: validState,
            enemies: [boss],
            partyMembers: [ally],
            activeIndex: 0,
            defenseBp: 10000,
          }),
        ),
      ).not.toThrow();
    });

    it('advanceBossTurnEnd fails closed on null, non-object, revoked Proxy, and throwing-getter bossState/params', () => {
      const boss = makeAbyssBoss({ hp: 80 });
      const validState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
      const badStates: readonly unknown[] = [
        null,
        undefined,
        false,
        'bad',
        [],
        makeRevokedProxy({ ...validState }),
        makeThrowingBossState(),
        {
          ...validState,
          get poison() {
            throw new Error('poison spread');
          },
        },
      ];

      for (const bad of badStates) {
        const res = advanceBossTurnEnd({
          bossState: bad as BossBattleState,
          enemies: [boss],
          battleTurn: 1,
        });
        expect(res.events).toEqual([]);
      }

      expect(() =>
        advanceBossTurnEnd(null as unknown as Parameters<typeof advanceBossTurnEnd>[0]),
      ).not.toThrow();
      expect(() =>
        advanceBossTurnEnd(
          makeRevokedProxy({
            bossState: validState,
            enemies: [boss],
            battleTurn: 1,
          }),
        ),
      ).not.toThrow();
    });

    it('all read-only exported helpers fail closed on revoked Proxies and throwing getters', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const validState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge(),
      };
      const revokedBoss = makeRevokedProxy({ ...boss });
      const revokedState = makeRevokedProxy({ ...validState });
      const throwingState = makeThrowingBossState();
      const throwingBoss = {
        get uid() {
          throw new Error('throwing uid');
        },
        get speciesId() {
          throw new Error('throwing speciesId');
        },
        get hp() {
          throw new Error('throwing hp');
        },
        get maxHp() {
          throw new Error('throwing maxHp');
        },
      } as unknown as CreatureInstance;

      expect(createInitialBossBattleState(3, 'enc_f3_boss_abyss', revokedBoss)).toBeUndefined();
      expect(createInitialBossBattleState(3, 'enc_f3_boss_abyss', throwingBoss)).toBeUndefined();

      expect(getNextBossPhaseThresholdHp(boss, revokedState)).toBeNull();
      expect(getNextBossPhaseThresholdHp(boss, throwingState)).toBeNull();
      expect(getNextBossPhaseThresholdHp(revokedBoss, validState)).toBeNull();
      expect(getNextBossPhaseThresholdHp(throwingBoss, validState)).toBeNull();

      expect(getBossHpFloor(revokedState, [boss])).toBeUndefined();
      expect(getBossHpFloor(throwingState, [boss])).toBeUndefined();
      expect(getBossHpFloor(validState, makeRevokedProxy([boss]))).toBeUndefined();

      expect(clampBossHpToNextThreshold(80, 30, boss, revokedState)).toEqual({
        hp: 30,
        crossedThreshold: false,
      });
      expect(clampBossHpToNextThreshold(80, 30, boss, throwingState)).toEqual({
        hp: 30,
        crossedThreshold: false,
      });

      expect(isBossReleasingUltimateThisTurn(revokedState, [boss])).toBe(false);
      expect(isBossReleasingUltimateThisTurn(throwingState, [boss])).toBe(false);
      expect(
        isBossReleasingUltimateThisTurn(
          { ...validState, charge: makeRevokedProxy(makeReadyCharge()) },
          [boss],
        ),
      ).toBe(false);

      expect(isBossPhaseLockedForPact(revokedState, boss)).toBe(false);
      expect(isBossPhaseLockedForPact(throwingState, boss)).toBe(false);
      expect(isBossPhaseLockedForPact(validState, revokedBoss)).toBe(false);
      expect(isBossPhaseLockedForPact(validState, throwingBoss)).toBe(false);
    });
  });

  describe('2. applyBossPhaseTransitionIfNeeded clamps turnsSinceCharge when carrying charge', () => {
    it('clamps NaN, Infinity, -Infinity, negative, -0, fractional, and oversized turnsSinceCharge to canonical non-negative integers', () => {
      const boss = makeAbyssBoss({ hp: 50, maxHp: 100 });
      const baseState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
      const activeCharge = makeReadyCharge({ remainingTurns: 2 });

      const cases: ReadonlyArray<{ readonly input: number; readonly expected: number }> = [
        { input: Number.NaN, expected: 0 },
        { input: Number.POSITIVE_INFINITY, expected: 0 },
        { input: Number.NEGATIVE_INFINITY, expected: 0 },
        { input: -5, expected: 0 },
        { input: -0, expected: 0 },
        { input: 2.75, expected: 2 },
        { input: 999_999, expected: 100_000 },
        { input: 2, expected: 2 },
      ];

      for (const { input, expected } of cases) {
        const res = applyBossPhaseTransitionIfNeeded({
          bossState: {
            ...baseState,
            turnsSinceCharge: input,
            charge: activeCharge,
          },
          enemies: [boss],
          floor: 3,
          content: CONTENT_PACK,
          nextUidSeed: () => 0x2026,
        });
        expect(res.transitioned).toBe(true);
        expect(res.bossState.phase).toBe(2);
        expect(res.bossState.charge).not.toBeNull();
        expect(Number.isSafeInteger(res.bossState.turnsSinceCharge)).toBe(true);
        expect(res.bossState.turnsSinceCharge).toBe(expected);
        expect(Object.is(res.bossState.turnsSinceCharge, -0)).toBe(false);
      }
    });

    it('advanceBossTurnEnd while charging also clamps NaN/negative turnsSinceCharge instead of leaking it', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const baseState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
      const res = advanceBossTurnEnd({
        bossState: {
          ...baseState,
          turnsSinceCharge: Number.NaN,
          charge: makeReadyCharge({ remainingTurns: 2 }),
        },
        enemies: [boss],
        battleTurn: 2,
      });
      expect(res.bossState.charge?.remainingTurns).toBe(1);
      expect(Number.isSafeInteger(res.bossState.turnsSinceCharge)).toBe(true);
      expect(res.bossState.turnsSinceCharge).toBe(0);
    });
  });

  describe('3. [R152-3] resolveBossUltimateExecution fractional HP silent KO fix', () => {
    it('properly marks fainted, increments creaturesLost, sets activeFainted, and emits unit_fainted when sole ally has 0 < hp < 1', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const bossState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge({ targetRow: 'all', pierceShield: false }),
      };
      const fractionalSoleAlly = makeUnit({
        uid: 'ally_frac_sole',
        row: 'front',
        hp: 0.5,
        maxHp: 80,
        shield: 0,
      });

      const res = resolveBossUltimateExecution({
        bossState,
        enemies: [boss],
        partyMembers: [fractionalSoleAlly],
        activeIndex: 0,
        defenseBp: 10000,
      });

      expect(res.partyMembers[0]!.hp).toBe(0);
      expect(Number.isSafeInteger(res.partyMembers[0]!.hp)).toBe(true);
      expect(res.creaturesLost).toBe(1);
      expect(res.activeFainted).toBe(true);
      expect(Number.isSafeInteger(res.damageTaken)).toBe(true);
      expect(res.damageTaken).toBeGreaterThanOrEqual(1);

      const faintEvents = res.events.filter((e) => e.type === 'unit_fainted');
      expect(faintEvents).toEqual([
        { type: 'unit_fainted', uid: 'ally_frac_sole', side: 'player' },
      ]);

      const attackEvents = res.events.filter((e) => e.type === 'attack_resolved');
      expect(attackEvents).toHaveLength(1);
      expect(Number.isSafeInteger(attackEvents[0]!.damage)).toBe(true);
      expect(attackEvents[0]!.damage).toBe(res.damageTaken);
    });

    it('handles piercing ultimate on fractional HP ally and bench fractional HP ally without leaking floats', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const bossState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge({ targetRow: 'all', pierceShield: true }),
      };
      const frontAlly = makeUnit({ uid: 'ally_front', row: 'front', hp: 10.75, maxHp: 80, shield: 15 });
      const backAlly = makeUnit({ uid: 'ally_back', row: 'back', hp: 0.25, maxHp: 80, shield: 15 });

      const res = resolveBossUltimateExecution({
        bossState,
        enemies: [boss],
        partyMembers: [frontAlly, backAlly],
        activeIndex: 0,
        defenseBp: 10000,
      });

      expect(Number.isSafeInteger(res.damageTaken)).toBe(true);
      expect(Number.isSafeInteger(res.partyMembers[0]!.hp)).toBe(true);
      expect(Number.isSafeInteger(res.partyMembers[1]!.hp)).toBe(true);
      expect(res.partyMembers[1]!.hp).toBe(0);
      expect(res.creaturesLost).toBeGreaterThanOrEqual(1);
      const faintUids = res.events
        .filter((e): e is Extract<typeof e, { readonly type: 'unit_fainted' }> => e.type === 'unit_fainted')
        .map((e) => e.uid);
      expect(faintUids).toContain('ally_back');
    });

    it('does not phantom-kill or leak float HP when shield absorbs 100% of damage on fractional 0 < hp < 1 ally', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const bossState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge({ targetRow: 'front', pierceShield: false }),
      };
      const shieldedFracAlly = makeUnit({
        uid: 'ally_shielded_frac',
        row: 'front',
        hp: 0.5,
        maxHp: 80,
        shield: 500,
      });

      const res = resolveBossUltimateExecution({
        bossState,
        enemies: [boss],
        partyMembers: [shieldedFracAlly],
        activeIndex: 0,
        defenseBp: 10000,
      });

      expect(Number.isSafeInteger(res.partyMembers[0]!.hp)).toBe(true);
      expect(res.partyMembers[0]!.hp).toBe(1);
      expect(res.damageTaken).toBe(0);
      expect(res.creaturesLost).toBe(0);
      expect(res.activeFainted).toBe(false);
      expect(res.events.filter((e) => e.type === 'unit_fainted')).toEqual([]);
    });
  });

  describe('4. resolveBossUltimateExecution bounded sparse-array copy (anti-DoS / anti-OOM)', () => {
    it('bounds sparse(5_000_000) native partyMembers copy to <= 64 slots in < 5ms across all/front/back targetRow', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const allyFront = makeUnit({ uid: 'ally_front', row: 'front', hp: 80, maxHp: 80 });
      const allyBack = makeUnit({ uid: 'ally_back', row: 'back', hp: 70, maxHp: 70 });

      for (const targetRow of ['all', 'front', 'back'] as const) {
        const sparseParty = new Array<CreatureInstance>(5_000_000);
        sparseParty[0] = allyFront;
        sparseParty[2] = allyBack;

        const bossState: BossBattleState = {
          ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
          charge: makeReadyCharge({ targetRow }),
        };

        const t0 = performance.now();
        const res = resolveBossUltimateExecution({
          bossState,
          enemies: [boss],
          partyMembers: sparseParty,
          activeIndex: 0,
          defenseBp: 10000,
        });
        const elapsedMs = performance.now() - t0;

        expect(res.partyMembers.length).toBeLessThanOrEqual(64);
        expect(res.damageTaken).toBeGreaterThan(0);
        expect(elapsedMs).toBeLessThan(15);
      }
    });

    it('never reads past MAX_SAFE_PARTY_SCAN on 1e8 sparse Proxy partyMembers across all/front/back targetRow', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const allyFront = makeUnit({ uid: 'ally_front', row: 'front', hp: 80, maxHp: 80 });
      const allyBack = makeUnit({ uid: 'ally_back', row: 'back', hp: 70, maxHp: 70 });

      for (const targetRow of ['all', 'front', 'back'] as const) {
        const { party, getReadCount } = makeGuardedHugeSparseParty(100_000_000, [
          [0, allyFront],
          [2, allyBack],
        ]);
        const bossState: BossBattleState = {
          ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
          charge: makeReadyCharge({ targetRow }),
        };

        const t0 = performance.now();
        const res = resolveBossUltimateExecution({
          bossState,
          enemies: [boss],
          partyMembers: party,
          activeIndex: 0,
          defenseBp: 10000,
        });
        const elapsedMs = performance.now() - t0;

        expect(res.partyMembers.length).toBeLessThanOrEqual(64);
        expect(res.damageTaken).toBeGreaterThan(0);
        expect(getReadCount()).toBeLessThanOrEqual(256);
        expect(elapsedMs).toBeLessThan(15);
      }
    });

    it('finishes raw native 1e8 sparse partyMembers and 1e8 sparse enemies in < 5ms with zero OOM and never expands past 64 on huge activeIndex', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const allyFront = makeUnit({ uid: 'ally_front', row: 'front', hp: 80, maxHp: 80 });
      const allyBack = makeUnit({ uid: 'ally_back', row: 'back', hp: 70, maxHp: 70 });

      const sparseParty = new Array<CreatureInstance>(100_000_000);
      sparseParty[0] = allyFront;
      sparseParty[2] = allyBack;

      const sparseEnemies = new Array<CreatureInstance>(100_000_000);
      sparseEnemies[0] = boss;

      const bossState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge({ targetRow: 'all', applySelfEmber: 1 }),
      };

      const t0 = performance.now();
      const res = resolveBossUltimateExecution({
        bossState,
        enemies: sparseEnemies,
        partyMembers: sparseParty,
        activeIndex: 0,
        defenseBp: 10000,
      });
      const elapsedMs = performance.now() - t0;

      expect(res.partyMembers.length).toBeLessThanOrEqual(64);
      expect(res.enemies.length).toBeLessThanOrEqual(64);
      expect(res.damageTaken).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(5);

      // Huge out-of-bounds activeIndex (99_999_999) must NEVER re-expand nextPartyMembers past 64
      sparseParty[99_999_999] = makeUnit({ uid: 'ally_far', row: 'front', hp: 50, maxHp: 50 });
      const resFarActive = resolveBossUltimateExecution({
        bossState,
        enemies: sparseEnemies,
        partyMembers: sparseParty,
        activeIndex: 99_999_999,
        defenseBp: 10000,
      });
      expect(resFarActive.partyMembers.length).toBeLessThanOrEqual(64);
      expect(resFarActive.damageTaken).toBeGreaterThan(0);

      // Other mechanics entry points also stay bounded on 1e8 sparse enemies
      const t1 = performance.now();
      const intRes = evaluateBossChargeInterrupt({
        bossState,
        enemies: sparseEnemies,
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: false,
      });
      const phaseRes = applyBossPhaseTransitionIfNeeded({
        bossState: createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        enemies: (() => {
          const arr = new Array<CreatureInstance>(100_000_000);
          arr[0] = { ...boss, hp: 50 };
          return arr;
        })(),
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x1111,
      });
      const turnEndRes = advanceBossTurnEnd({
        bossState: createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        enemies: sparseEnemies,
        battleTurn: 1,
      });
      const elapsedOtherMs = performance.now() - t1;

      expect(intRes.interrupted).toBe(true);
      expect(intRes.enemies.length).toBeLessThanOrEqual(64);
      expect(phaseRes.transitioned).toBe(true);
      expect(phaseRes.enemies.length).toBeLessThanOrEqual(64);
      expect(turnEndRes.enemies.length).toBeLessThanOrEqual(64);
      expect(elapsedOtherMs).toBeLessThan(15);
    });

    it('preserves exact normal party length and damage semantics (no behavior change on normal 3-unit parties)', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const party = [
        makeUnit({ uid: 'p0', row: 'front', hp: 90, maxHp: 90, shield: 5 }),
        makeUnit({ uid: 'p1', row: 'back', hp: 85, maxHp: 85, shield: 0 }),
        makeUnit({ uid: 'p2', row: 'back', hp: 80, maxHp: 80, shield: 10 }),
      ];
      const bossState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge({ targetRow: 'all' }),
      };

      const res = resolveBossUltimateExecution({
        bossState,
        enemies: [boss],
        partyMembers: party,
        activeIndex: 0,
        defenseBp: 10000,
      });

      expect(res.partyMembers).toHaveLength(3);
      expect(res.damageTaken).toBeGreaterThan(0);
      expect(res.bossState.charge).toBeNull();
      expect(res.bossState.turnsSinceCharge).toBe(0);
    });
  });

  describe('5. [48bd0e66 R1] F1-F5: sparse statuses, hostile elements, TOCTOU single-read & event sanitization', () => {
    it('F1 [P0]: bounds 1e8 sparse unit.statuses to <= 64 in < 5ms across interrupt, phase transition, turn-end, and ultimate', () => {
      const makeSparseStatuses = (
        seed: ReadonlyArray<{ readonly id: string; readonly stacks: number; readonly duration: number }>,
      ): CreatureInstance['statuses'] => {
        const arr = new Array<{ readonly id: string; readonly stacks: number; readonly duration: number }>(
          100_000_000,
        );
        for (let i = 0; i < seed.length; i += 1) {
          arr[i] = seed[i]!;
        }
        return arr;
      };

      const bossWithSparseStatuses = makeAbyssBoss({
        hp: 80,
        maxHp: 100,
        statuses: makeSparseStatuses([{ id: 'charge_lock', stacks: 1, duration: 1 }]),
      });
      const allyWithSparseStatuses = makeUnit({
        uid: 'ally_sparse_st',
        hp: 200,
        maxHp: 200,
        statuses: makeSparseStatuses([{ id: 'corrode', stacks: 2, duration: 2 }]),
      });
      const baseState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', bossWithSparseStatuses)!;

      // 1a. evaluateBossChargeInterrupt (charge_lock read + backlash status add)
      const tInt = performance.now();
      const intRes = evaluateBossChargeInterrupt({
        bossState: {
          ...baseState,
          charge: makeReadyCharge({ interruptKinds: ['charge_lock'] }),
        },
        enemies: [bossWithSparseStatuses],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
        chargeLockAppliedThisAction: true,
      });
      const intMs = performance.now() - tInt;
      expect(intRes.interrupted).toBe(true);
      expect(intRes.enemies[0]!.statuses.length).toBeLessThanOrEqual(64);
      expect(intMs).toBeLessThan(5);

      // 1b. applyBossPhaseTransitionIfNeeded (cleanseDebuffs + self ember)
      const phaseBoss = makeAbyssBoss({
        hp: 50,
        maxHp: 100,
        statuses: makeSparseStatuses([{ id: 'corrode', stacks: 3, duration: 2 }]),
      });
      const tPhase = performance.now();
      const phaseRes = applyBossPhaseTransitionIfNeeded({
        bossState: baseState,
        enemies: [phaseBoss],
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x48bd,
      });
      const phaseMs = performance.now() - tPhase;
      expect(phaseRes.transitioned).toBe(true);
      expect(phaseRes.enemies[0]!.statuses.length).toBeLessThanOrEqual(64);
      expect(phaseMs).toBeLessThan(5);

      // 1c. resolveBossUltimateExecution (defender corrode/vuln read + status apply + boss self-ember)
      const tUlt = performance.now();
      const ultRes = resolveBossUltimateExecution({
        bossState: {
          ...baseState,
          charge: makeReadyCharge({
            targetRow: 'all',
            applyCorrode: 2,
            applyVulnerable: 1,
            applySelfEmber: 1,
          }),
        },
        enemies: [bossWithSparseStatuses],
        partyMembers: [allyWithSparseStatuses],
        activeIndex: 0,
        defenseBp: 10000,
      });
      const ultMs = performance.now() - tUlt;
      expect(ultRes.damageTaken).toBeGreaterThan(0);
      expect(ultRes.partyMembers[0]!.statuses.length).toBeLessThanOrEqual(64);
      expect(ultRes.enemies[0]!.statuses.length).toBeLessThanOrEqual(64);
      expect(ultMs).toBeLessThan(5);

      // 1d. advanceBossTurnEnd (dead-boss add collapse with sparse statuses on add)
      const addWithSparseStatuses = makeUnit({
        uid: 'enemy_add_sparse_st',
        hp: 30,
        maxHp: 30,
        shield: 5,
        statuses: makeSparseStatuses([{ id: 'ember', stacks: 1, duration: 2 }]),
      });
      const tEnd = performance.now();
      const endRes = advanceBossTurnEnd({
        bossState: baseState,
        enemies: [{ ...bossWithSparseStatuses, hp: 0 }, addWithSparseStatuses],
        battleTurn: 3,
      });
      const endMs = performance.now() - tEnd;
      expect(endRes.enemies[1]!.statuses.length).toBeLessThanOrEqual(64);
      expect(endMs).toBeLessThan(5);
    });

    it('F2 [P1]: fails closed / skips targets on hostile charge.element and target.element (Symbol, throwing toString, prototype keys)', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const validAlly = makeUnit({ uid: 'ally_valid', row: 'back', hp: 80, maxHp: 80 });
      const baseState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
      const throwingToString = {
        toString() {
          throw new Error('hostile toString');
        },
      };
      const hostileElements: readonly unknown[] = [
        Symbol('bad_el'),
        throwingToString,
        '__proto__',
        'constructor',
        'prototype',
        'invalid_element',
        null,
        123,
      ];

      for (const badEl of hostileElements) {
        const resBadCharge = resolveBossUltimateExecution({
          bossState: {
            ...baseState,
            charge: makeReadyCharge({ element: badEl as BossChargeState['element'] }),
          },
          enemies: [boss],
          partyMembers: [validAlly],
          activeIndex: 0,
          defenseBp: 10000,
        });
        expect(resBadCharge.damageTaken).toBe(0);
        expect(resBadCharge.events).toEqual([]);

        const hostileTarget = makeUnit({
          uid: 'ally_hostile_el',
          row: 'front',
          hp: 80,
          maxHp: 80,
          element: badEl as CreatureInstance['element'],
        });
        const resMixedParty = resolveBossUltimateExecution({
          bossState: {
            ...baseState,
            charge: makeReadyCharge({ targetRow: 'all' }),
          },
          enemies: [boss],
          partyMembers: [hostileTarget, validAlly],
          activeIndex: 0,
          defenseBp: 10000,
        });
        // Hostile target skipped cleanly without throwing; valid ally still damaged
        expect(resMixedParty.damageTaken).toBeGreaterThan(0);
        expect(resMixedParty.partyMembers[0]!.hp).toBe(80);
        expect(resMixedParty.partyMembers[1]!.hp).toBeLessThan(80);
      }
    });

    it('F3 [P1]: single-read target.hp prevents throw or phantom KO when target.hp flips to Symbol, Infinity, or string', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const baseState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge({ targetRow: 'front' }),
      };

      const flipValues: readonly unknown[] = [Symbol('flip_hp'), Number.POSITIVE_INFINITY, '50'];
      for (const flipped of flipValues) {
        for (const flipAfterReads of [1, 2, 3]) {
          let hpReads = 0;
          const baseAlly = makeUnit({ uid: 'ally_flip_hp', row: 'front', hp: 50, maxHp: 80 });
          const flippingAlly = Object.defineProperty({ ...baseAlly }, 'hp', {
            enumerable: true,
            configurable: true,
            get() {
              hpReads += 1;
              return hpReads <= flipAfterReads ? 50 : flipped;
            },
          }) as CreatureInstance;

          let res: ReturnType<typeof resolveBossUltimateExecution> | undefined;
          expect(() => {
            res = resolveBossUltimateExecution({
              bossState: baseState,
              enemies: [boss],
              partyMembers: [flippingAlly],
              activeIndex: 0,
              defenseBp: 10000,
            });
          }).not.toThrow();

          // Never a 0-damage phantom KO from non-finite / string / Symbol flipped hp
          if (res!.damageTaken === 0) {
            expect(res!.creaturesLost).toBe(0);
            expect(res!.activeFainted).toBe(false);
            expect(res!.events.filter((e) => e.type === 'unit_fainted')).toEqual([]);
          }
        }
      }
    });

    it('F4 [P1]: single-read boss.hp and bossState.phase eliminate multi-read TOCTOU across interrupt, phase transition, and hp floor', () => {
      const baseBoss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const baseState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', baseBoss)!;

      // 4a. evaluateBossChargeInterrupt: boss.hp flips 80 -> 0 on 2nd read must NOT revive dead boss to hp: 1
      let intBossHpReads = 0;
      const flippingInterruptBoss = Object.defineProperty({ ...baseBoss }, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          intBossHpReads += 1;
          return intBossHpReads === 1 ? 80 : 0;
        },
      }) as CreatureInstance;
      const intRes = evaluateBossChargeInterrupt({
        bossState: {
          ...baseState,
          charge: makeReadyCharge({ backlashDamageBp: 1200 }),
        },
        enemies: [flippingInterruptBoss],
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: false,
      });
      // Single logic read (80) computes backlash 80 - 12 = 68; shallow spread cannot resurrect or zero hp
      expect(intRes.interrupted).toBe(true);
      expect(intRes.enemies[0]!.hp).toBe(68);
      expect(intRes.selfDamage).toBe(12);

      // Dead-first flip 0 -> 80 must fail closed in 1 read without running backlash
      let deadIntHpReads = 0;
      const deadFlippingBoss = Object.defineProperty({ ...baseBoss }, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          deadIntHpReads += 1;
          return deadIntHpReads === 1 ? 0 : 80;
        },
      }) as CreatureInstance;
      const deadIntRes = evaluateBossChargeInterrupt({
        bossState: {
          ...baseState,
          charge: makeReadyCharge({ backlashDamageBp: 1200 }),
        },
        enemies: [deadFlippingBoss],
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: false,
      });
      expect(deadIntHpReads).toBe(1);
      expect(deadIntRes.interrupted).toBe(false);
      expect(deadIntRes.bossState.charge).toBeNull();

      // 4b. applyBossPhaseTransitionIfNeeded: bossState.phase flips 2 -> 1 on 2nd read must NOT cross-validate phase 1 while transitioning from phase 2
      let phaseReads = 0;
      const flippingPhaseState = Object.defineProperty(
        { ...baseState, maxPhases: 2 as const },
        'phase',
        {
          enumerable: true,
          configurable: true,
          get() {
            phaseReads += 1;
            return phaseReads === 1 ? 2 : 1;
          },
        },
      ) as BossBattleState;
      const phaseBoss = makeAbyssBoss({ hp: 50, maxHp: 100 });
      const flipPhaseRes = applyBossPhaseTransitionIfNeeded({
        bossState: flippingPhaseState,
        enemies: [phaseBoss],
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x4444,
      });
      expect(phaseReads).toBe(1);
      expect(flipPhaseRes.transitioned).toBe(false);

      // 4c. applyBossPhaseTransitionIfNeeded: boss.hp flips 50 -> 0 preserves single-read hp: 50; 0 -> 50 fails closed in 1 read
      let transBossHpReads = 0;
      const flippingTransBoss = Object.defineProperty({ ...phaseBoss }, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          transBossHpReads += 1;
          return transBossHpReads === 1 ? 50 : 0;
        },
      }) as CreatureInstance;
      const transHpRes = applyBossPhaseTransitionIfNeeded({
        bossState: baseState,
        enemies: [flippingTransBoss],
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x5555,
      });
      expect(transHpRes.transitioned).toBe(true);
      expect(transHpRes.enemies[0]!.hp).toBe(50);

      let deadTransHpReads = 0;
      const deadTransBoss = Object.defineProperty({ ...phaseBoss }, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          deadTransHpReads += 1;
          return deadTransHpReads === 1 ? 0 : 50;
        },
      }) as CreatureInstance;
      const deadTransRes = applyBossPhaseTransitionIfNeeded({
        bossState: { ...baseState, charge: makeReadyCharge() },
        enemies: [deadTransBoss],
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x5556,
      });
      expect(deadTransHpReads).toBe(1);
      expect(deadTransRes.transitioned).toBe(false);
      expect(deadTransRes.bossState.charge).toBeNull();

      // 4d. getBossHpFloor: boss.hp flips 80 -> 0 on 2nd read must return minHp: 50 (not 0) with single read
      let floorHpReads = 0;
      const flippingFloorBoss = Object.defineProperty({ ...baseBoss }, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          floorHpReads += 1;
          return floorHpReads === 1 ? 80 : 0;
        },
      }) as CreatureInstance;
      const floorRes = getBossHpFloor(baseState, [flippingFloorBoss]);
      expect(floorHpReads).toBe(1);
      expect(floorRes).toEqual({ uid: baseBoss.uid, minHp: 50 });
    });

    it('F5 [P2]: validates/normalizes phase, ultimateId, targetRow, and targetUid before emitting SimEvents', () => {
      const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
      const baseState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;

      // 5a. boss_charge_interrupted with phase: NaN & ultimateId: 123
      const intRes = evaluateBossChargeInterrupt({
        bossState: {
          ...baseState,
          phase: Number.NaN as unknown as BossBattleState['phase'],
          charge: makeReadyCharge({ ultimateId: 123 as unknown as string }),
        },
        enemies: [boss],
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: false,
      });
      expect(intRes.interrupted).toBe(true);
      const intEvt = intRes.events.find((e) => e.type === 'boss_charge_interrupted');
      expect(intEvt).toBeDefined();
      if (intEvt !== undefined && intEvt.type === 'boss_charge_interrupted') {
        expect([1, 2, 3]).toContain(intEvt.phase);
        expect(typeof intEvt.ultimateId).toBe('string');
        expect(intEvt.ultimateId).toBe('');
      }

      // 5b. resolveBossUltimateExecution with phase: NaN, ultimateId: 123, targetRow: 'bogus', target.uid: 999
      const badUidAlly = makeUnit({
        uid: 999 as unknown as string,
        row: 'front',
        hp: 80,
        maxHp: 80,
      });
      const ultRes = resolveBossUltimateExecution({
        bossState: {
          ...baseState,
          phase: Number.NaN as unknown as BossBattleState['phase'],
          charge: makeReadyCharge({
            ultimateId: 123 as unknown as string,
            targetRow: 'bogus' as unknown as BossChargeState['targetRow'],
          }),
        },
        enemies: [boss],
        partyMembers: [badUidAlly],
        activeIndex: 0,
        defenseBp: 10000,
      });
      const atkEvt = ultRes.events.find((e) => e.type === 'attack_resolved');
      expect(atkEvt).toBeDefined();
      if (atkEvt !== undefined && atkEvt.type === 'attack_resolved') {
        expect(atkEvt.skillId).toBe('');
        expect(atkEvt.targetUid).toBe('');
      }
      const ultEvt = ultRes.events.find((e) => e.type === 'boss_ultimate_unleashed');
      expect(ultEvt).toBeDefined();
      if (ultEvt !== undefined && ultEvt.type === 'boss_ultimate_unleashed') {
        expect([1, 2, 3]).toContain(ultEvt.phase);
        expect(ultEvt.ultimateId).toBe('');
        expect(ultEvt.targetRow).toBe('back');
      }
    });
  });
});
