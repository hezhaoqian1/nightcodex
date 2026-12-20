import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  resolveBossVictoryRewards,
  resolveEliteTrialVictoryRewards,
} from '../src/sim/battle/combat';
import {
  compactSparseEnemies,
  compactSparseParty,
  hasMalformedNonNullCreature,
  hasMalformedPartyMember,
  sanitizeBattleEnemiesState,
  sanitizeNonNullCreaturesInPlace,
} from '../src/sim/battle/statuses';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type BossBattleState,
  type ContentPack,
  type CreatureInstance,
  type EnemyIntent,
  type FloorThemeRuntimeState,
  type PatrolLanternNode,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

const STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const VISION_RARE_RELIC: RelicDef = {
  ...CONTENT_PACK.relics[0]!,
  id: 'relic_r150_test_lantern_lens',
  name: 'R150 Test Lantern Lens',
  rarity: 'rare',
  effects: [],
  dungeonMod: {
    visionRadiusDelta: 2,
  },
};

const VISION_TEST_CONTENT: ContentPack = {
  ...CONTENT_PACK,
  relics: [VISION_RARE_RELIC],
};

function createThemedRun(seed: number): RunState {
  return createRun(seed, {
    starterParty: STARTER_PARTY,
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    trapMode: true,
  });
}

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    state = step(ready, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function makeOneHitBossBattleState(f3: RunState): RunState {
  const enc = f3.dungeon.encounters[0]!;
  const bossUid = 'boss_r150_f3_test';
  const lead = f3.party.members[0]!;
  const strongLead: CreatureInstance = {
    ...lead,
    hp: lead.maxHp,
    atk: 500,
    spd: 999,
    charge: 4,
    skillIds: ['echo_chirp'],
  };
  const bossEnemy: CreatureInstance = {
    uid: bossUid,
    speciesId: 'corrode_moss',
    element: 'wood',
    clan: 'corrode',
    row: 'front',
    level: 1,
    hp: 1,
    maxHp: 100,
    shield: 0,
    atk: 5,
    def: 0,
    spd: 1,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['corrode_spores'],
    affixes: [],
    statuses: [],
  };
  const bossState: BossBattleState = {
    archetypeId: 'f3_abyss',
    bossUid,
    phase: 2,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    turnsSinceCharge: 0,
    summonCount: 0,
    charge: null,
  };
  return {
    ...f3,
    phase: 'battle',
    relics: [],
    battleRewardMode: false,
    floorThemeMode: true,
    party: {
      ...f3.party,
      members: [strongLead, ...f3.party.members.slice(1)],
      activeIndex: 0,
    },
    battle: {
      encounterId: enc.id,
      turn: 1,
      awaitingAction: 'player',
      isBoss: true,
      enemies: [bossEnemy],
      pactTargetUid: bossUid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      enemyAdvantageHits: 0,
      enemyShieldBroken: false,
      enemyIntents: [
        {
          actorUid: bossUid,
          skillId: 'corrode_spores',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 4,
        },
      ],
      skillCooldowns: {},
      pactFactors: {
        weakness: 0,
        hostility: 20,
        sameClanCount: 0,
        chanceBp: 2500,
        bondCondition: null,
        conditionMet: true,
        breakdown: {
          baseBp: 2500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
      },
      bossState,
    },
  };
}

function makeOneHitEliteTrialBattleState(f3: RunState): RunState {
  const trial = f3.dungeon.eliteTrials?.[0];
  const trialId = trial?.id ?? 'trial_r150_test';
  const enc = f3.dungeon.encounters[0]!;
  const enemyUid = 'elite_r150_f3_test';
  const lead = f3.party.members[0]!;
  const strongLead: CreatureInstance = {
    ...lead,
    hp: lead.maxHp,
    atk: 500,
    spd: 999,
    charge: 4,
    skillIds: ['echo_chirp'],
  };
  const eliteEnemy: CreatureInstance = {
    uid: enemyUid,
    speciesId: 'corrode_moss',
    element: 'wood',
    clan: 'corrode',
    row: 'front',
    level: 1,
    hp: 1,
    maxHp: 60,
    shield: 0,
    atk: 5,
    def: 0,
    spd: 1,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['corrode_spores'],
    affixes: [],
    statuses: [],
  };
  return {
    ...f3,
    phase: 'battle',
    relics: [],
    battleRewardMode: false,
    floorThemeMode: true,
    party: {
      ...f3.party,
      members: [strongLead, ...f3.party.members.slice(1)],
      activeIndex: 0,
    },
    battle: {
      encounterId: enc.id,
      turn: 1,
      awaitingAction: 'player',
      isBoss: false,
      eliteTrialId: trialId,
      eliteTrialKind: trial?.kind ?? 'iron_gauntlet',
      eliteTrialRewardKind: 'rare_relic',
      enemies: [eliteEnemy],
      pactTargetUid: enemyUid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      enemyAdvantageHits: 0,
      enemyShieldBroken: false,
      enemyIntents: [
        {
          actorUid: enemyUid,
          skillId: 'corrode_spores',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 4,
        },
      ],
      skillCooldowns: {},
      pactFactors: {
        weakness: 0,
        hostility: 20,
        sameClanCount: 0,
        chanceBp: 2500,
        bondCondition: null,
        conditionMet: true,
        breakdown: {
          baseBp: 2500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
      },
    },
  };
}

function makeTrackedSparseArray<T>(
  length: number,
  cap: number,
  seeded: Readonly<Record<number, T>>,
): {
  readonly array: readonly T[];
  readonly getOverCapReads: () => number;
  readonly getLengthReads: () => number;
} {
  const backing = new Array<T>(length);
  for (const [idxStr, val] of Object.entries(seeded)) {
    backing[Number(idxStr)] = val;
  }
  let overCapReads = 0;
  let lengthReads = 0;
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        lengthReads += 1;
        return target.length;
      }
      if (typeof prop === 'string') {
        const num = Number(prop);
        if (Number.isInteger(num) && num >= cap) {
          overCapReads += 1;
        }
      }
      return Reflect.get(target, prop, receiver);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (typeof prop === 'string') {
        const num = Number(prop);
        if (Number.isInteger(num) && num >= cap) {
          overCapReads += 1;
        }
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    has(target, prop) {
      if (typeof prop === 'string') {
        const num = Number(prop);
        if (Number.isInteger(num) && num >= cap) {
          overCapReads += 1;
        }
      }
      return Reflect.has(target, prop);
    },
  });
  return {
    array: proxy,
    getOverCapReads: () => overCapReads,
    getLengthReads: () => lengthReads,
  };
}

describe('[R150-2][P1] & [R150-7][P2] Core Sim Hardening', () => {
  it('preserves strict simApi public exports', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  describe('[R150-2][P1] Boss & Elite Trial vision-resize floorTheme hardening', () => {
    it('resolveBossVictoryRewards via step() catches throwing ruleId / patrolLanterns getters, revoked Proxy, and >64 sparse patrolLanterns', () => {
      const f3 = descendToFloor(createThemedRun(15001), 3);
      expect(f3.floorTheme?.ruleId).toBe('patrol_lantern');
      const baseLanterns = f3.floorTheme!.patrolLanterns!;
      expect(baseLanterns.length).toBeGreaterThanOrEqual(1);
      const bossBattleBase = makeOneHitBossBattleState(f3);

      // 1. Plain floorTheme with throwing ruleId getter (passes snapshotStateFloorThemeOnce!)
      const throwingRuleTheme = {} as FloorThemeRuntimeState;
      Object.defineProperty(throwingRuleTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom ruleId getter');
        },
      });
      let afterThrowingRule!: RunState;
      expect(() => {
        afterThrowingRule = step(
          { ...bossBattleBase, floorTheme: throwingRuleTheme },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(afterThrowingRule.phase).toBe('explore');
      expect(afterThrowingRule.dungeon.visionRadius).not.toBe(bossBattleBase.dungeon.visionRadius);
      expect(afterThrowingRule.relics.some((r) => r.id === VISION_RARE_RELIC.id)).toBe(true);

      // 2. Plain floorTheme with ruleId: 'patrol_lantern' and throwing patrolLanterns getter
      const throwingLanternsTheme: FloorThemeRuntimeState = {
        ruleId: 'patrol_lantern',
        turn: 0,
      };
      Object.defineProperty(throwingLanternsTheme, 'patrolLanterns', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom patrolLanterns getter');
        },
      });
      let afterThrowingLanterns!: RunState;
      expect(() => {
        afterThrowingLanterns = step(
          { ...bossBattleBase, floorTheme: throwingLanternsTheme },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(afterThrowingLanterns.phase).toBe('explore');
      expect(afterThrowingLanterns.dungeon.visionRadius).toBe(
        afterThrowingRule.dungeon.visionRadius,
      );

      // 3. Single-read verification on flipping ruleId and flipping patrolLanterns getters
      let directRuleReads = 0;
      let directLanternReads = 0;
      const directFlippingTheme = { turn: 0 } as FloorThemeRuntimeState;
      Object.defineProperty(directFlippingTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          directRuleReads += 1;
          if (directRuleReads === 1) {
            return 'patrol_lantern';
          }
          throw new Error('second read of ruleId must never occur in resolveBossVictoryRewards');
        },
      });
      Object.defineProperty(directFlippingTheme, 'patrolLanterns', {
        enumerable: true,
        configurable: true,
        get() {
          directLanternReads += 1;
          if (directLanternReads === 1) {
            return baseLanterns;
          }
          throw new Error('second read of patrolLanterns must never occur');
        },
      });
      const directFlipEvents: SimEvent[] = [];
      const directCleanEvents: SimEvent[] = [];
      const directFlipRes = resolveBossVictoryRewards({
        bossState: bossBattleBase.battle!.bossState!,
        party: bossBattleBase.party,
        relics: [],
        rngState: bossBattleBase.rngState,
        floor: bossBattleBase.floor,
        maxFloors: bossBattleBase.maxFloors,
        floorHostility: bossBattleBase.floorHostility,
        bossPacted: false,
        standardHealAmount: 0,
        events: directFlipEvents,
        content: VISION_TEST_CONTENT,
        dungeon: bossBattleBase.dungeon,
        floorThemeMode: true,
        floorTheme: directFlippingTheme,
        battleRewardMode: false,
        altarMode: false,
        relicSynergyMode: false,
      });
      const directCleanRes = resolveBossVictoryRewards({
        bossState: bossBattleBase.battle!.bossState!,
        party: bossBattleBase.party,
        relics: [],
        rngState: bossBattleBase.rngState,
        floor: bossBattleBase.floor,
        maxFloors: bossBattleBase.maxFloors,
        floorHostility: bossBattleBase.floorHostility,
        bossPacted: false,
        standardHealAmount: 0,
        events: directCleanEvents,
        content: VISION_TEST_CONTENT,
        dungeon: bossBattleBase.dungeon,
        floorThemeMode: true,
        floorTheme: bossBattleBase.floorTheme,
        battleRewardMode: false,
        altarMode: false,
        relicSynergyMode: false,
      });
      expect(directRuleReads).toBe(1);
      expect(directLanternReads).toBe(1);
      expect(directFlipRes.dungeon).toEqual(directCleanRes.dungeon);

      let stepLanternReads = 0;
      const stepFlippingTheme = { ruleId: 'patrol_lantern', turn: 0 } as FloorThemeRuntimeState;
      Object.defineProperty(stepFlippingTheme, 'patrolLanterns', {
        enumerable: true,
        configurable: true,
        get() {
          stepLanternReads += 1;
          if (stepLanternReads === 1) {
            return baseLanterns;
          }
          throw new Error('second read of patrolLanterns must never occur on step()');
        },
      });
      let afterFlipping!: RunState;
      expect(() => {
        afterFlipping = step(
          { ...bossBattleBase, floorTheme: stepFlippingTheme },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(stepLanternReads).toBe(1);
      const cleanBaseline = step(
        bossBattleBase,
        { type: 'use_skill', skillIndex: 0 },
        VISION_TEST_CONTENT,
      );
      expect(afterFlipping.dungeon).toEqual(cleanBaseline.dungeon);

      // 4. Revoked Proxy on patrolLanterns
      const revokedLanterns = Proxy.revocable<PatrolLanternNode[]>([], {});
      revokedLanterns.revoke();
      let afterRevoked!: RunState;
      expect(() => {
        afterRevoked = step(
          {
            ...bossBattleBase,
            floorTheme: {
              ruleId: 'patrol_lantern',
              turn: 0,
              patrolLanterns: revokedLanterns.proxy,
            },
          },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(afterRevoked.dungeon).toEqual(afterThrowingLanterns.dungeon);

      // 5. Sparse 1e7 patrolLanterns capped in O(1) with 0 reads >= 64
      const sparseLanterns = makeTrackedSparseArray<PatrolLanternNode>(10_000_000, 64, {
        0: baseLanterns[0]!,
      });
      const t0 = performance.now();
      let afterSparse!: RunState;
      expect(() => {
        afterSparse = step(
          {
            ...bossBattleBase,
            floorTheme: {
              ruleId: 'patrol_lantern',
              turn: 0,
              patrolLanterns: sparseLanterns.array,
            },
          },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(50);
      expect(sparseLanterns.getOverCapReads()).toBe(0);
      expect(afterSparse.dungeon).toEqual(afterThrowingLanterns.dungeon);

      // 6. Direct call with revoked Proxy as floorTheme itself
      const revokedTheme = Proxy.revocable<FloorThemeRuntimeState>(
        { ruleId: 'patrol_lantern', turn: 0 },
        {},
      );
      revokedTheme.revoke();
      const directEvents: SimEvent[] = [];
      expect(() => {
        resolveBossVictoryRewards({
          bossState: bossBattleBase.battle!.bossState!,
          party: bossBattleBase.party,
          relics: [],
          rngState: bossBattleBase.rngState,
          floor: bossBattleBase.floor,
          maxFloors: bossBattleBase.maxFloors,
          floorHostility: bossBattleBase.floorHostility,
          bossPacted: false,
          standardHealAmount: 0,
          events: directEvents,
          content: VISION_TEST_CONTENT,
          dungeon: bossBattleBase.dungeon,
          floorThemeMode: true,
          floorTheme: revokedTheme.proxy,
          battleRewardMode: false,
          altarMode: false,
          relicSynergyMode: false,
        });
      }).not.toThrow();
    });

    it('resolveEliteTrialVictoryRewards via step() catches throwing ruleId / patrolLanterns getters, flipping getters (single-read), revoked Proxy, and >64 sparse patrolLanterns', () => {
      const f3 = descendToFloor(createThemedRun(15002), 3);
      expect(f3.floorTheme?.ruleId).toBe('patrol_lantern');
      const baseLanterns = f3.floorTheme!.patrolLanterns!;
      const eliteBattleBase = makeOneHitEliteTrialBattleState(f3);

      // 1. Plain floorTheme with throwing ruleId getter
      const throwingRuleTheme = {} as FloorThemeRuntimeState;
      Object.defineProperty(throwingRuleTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom elite ruleId getter');
        },
      });
      let afterThrowingRule!: RunState;
      expect(() => {
        afterThrowingRule = step(
          { ...eliteBattleBase, floorTheme: throwingRuleTheme },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(afterThrowingRule.phase).toBe('explore');
      expect(afterThrowingRule.dungeon.visionRadius).not.toBe(
        eliteBattleBase.dungeon.visionRadius,
      );
      expect(afterThrowingRule.relics.some((r) => r.id === VISION_RARE_RELIC.id)).toBe(true);

      // 2. Plain floorTheme with throwing patrolLanterns getter
      const throwingLanternsTheme: FloorThemeRuntimeState = {
        ruleId: 'patrol_lantern',
        turn: 0,
      };
      Object.defineProperty(throwingLanternsTheme, 'patrolLanterns', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom elite patrolLanterns getter');
        },
      });
      let afterThrowingLanterns!: RunState;
      expect(() => {
        afterThrowingLanterns = step(
          { ...eliteBattleBase, floorTheme: throwingLanternsTheme },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(afterThrowingLanterns.dungeon).toEqual(afterThrowingRule.dungeon);

      // 3. Flipping ruleId & patrolLanterns getters -> single-read parity
      let directRuleReads = 0;
      let directLanternReads = 0;
      const directFlippingTheme = { turn: 0 } as FloorThemeRuntimeState;
      Object.defineProperty(directFlippingTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          directRuleReads += 1;
          if (directRuleReads === 1) return 'patrol_lantern';
          throw new Error('elite second ruleId read');
        },
      });
      Object.defineProperty(directFlippingTheme, 'patrolLanterns', {
        enumerable: true,
        configurable: true,
        get() {
          directLanternReads += 1;
          if (directLanternReads === 1) return baseLanterns;
          throw new Error('elite second patrolLanterns read');
        },
      });
      const directFlipRes = resolveEliteTrialVictoryRewards({
        battle: eliteBattleBase.battle!,
        seed: eliteBattleBase.seed,
        floor: eliteBattleBase.floor,
        floorHostility: eliteBattleBase.floorHostility,
        dungeon: eliteBattleBase.dungeon,
        party: eliteBattleBase.party,
        relics: [],
        events: [],
        content: VISION_TEST_CONTENT,
        floorThemeMode: true,
        floorTheme: directFlippingTheme,
        battleRewardMode: false,
        altarMode: false,
      });
      const directCleanRes = resolveEliteTrialVictoryRewards({
        battle: eliteBattleBase.battle!,
        seed: eliteBattleBase.seed,
        floor: eliteBattleBase.floor,
        floorHostility: eliteBattleBase.floorHostility,
        dungeon: eliteBattleBase.dungeon,
        party: eliteBattleBase.party,
        relics: [],
        events: [],
        content: VISION_TEST_CONTENT,
        floorThemeMode: true,
        floorTheme: eliteBattleBase.floorTheme,
        battleRewardMode: false,
        altarMode: false,
      });
      expect(directRuleReads).toBe(1);
      expect(directLanternReads).toBe(1);
      expect(directFlipRes.dungeon).toEqual(directCleanRes.dungeon);

      let stepLanternReads = 0;
      const stepFlippingTheme = { ruleId: 'patrol_lantern', turn: 0 } as FloorThemeRuntimeState;
      Object.defineProperty(stepFlippingTheme, 'patrolLanterns', {
        enumerable: true,
        configurable: true,
        get() {
          stepLanternReads += 1;
          if (stepLanternReads === 1) return baseLanterns;
          throw new Error('elite second patrolLanterns read on step()');
        },
      });
      let afterFlipping!: RunState;
      expect(() => {
        afterFlipping = step(
          { ...eliteBattleBase, floorTheme: stepFlippingTheme },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(stepLanternReads).toBe(1);
      const cleanBaseline = step(
        eliteBattleBase,
        { type: 'use_skill', skillIndex: 0 },
        VISION_TEST_CONTENT,
      );
      expect(afterFlipping.dungeon).toEqual(cleanBaseline.dungeon);

      // 4. Revoked Proxy & >64 sparse patrolLanterns on direct call
      const revokedTheme = Proxy.revocable<FloorThemeRuntimeState>(
        { ruleId: 'patrol_lantern', turn: 0 },
        {},
      );
      revokedTheme.revoke();
      const sparseLanterns = makeTrackedSparseArray<PatrolLanternNode>(10_000_000, 64, {
        0: baseLanterns[0]!,
      });
      const evs1: SimEvent[] = [];
      const evs2: SimEvent[] = [];
      expect(() => {
        resolveEliteTrialVictoryRewards({
          battle: eliteBattleBase.battle!,
          seed: eliteBattleBase.seed,
          floor: eliteBattleBase.floor,
          floorHostility: eliteBattleBase.floorHostility,
          dungeon: eliteBattleBase.dungeon,
          party: eliteBattleBase.party,
          relics: [],
          events: evs1,
          content: VISION_TEST_CONTENT,
          floorThemeMode: true,
          floorTheme: revokedTheme.proxy,
          battleRewardMode: false,
          altarMode: false,
        });
        resolveEliteTrialVictoryRewards({
          battle: eliteBattleBase.battle!,
          seed: eliteBattleBase.seed,
          floor: eliteBattleBase.floor,
          floorHostility: eliteBattleBase.floorHostility,
          dungeon: eliteBattleBase.dungeon,
          party: eliteBattleBase.party,
          relics: [],
          events: evs2,
          content: VISION_TEST_CONTENT,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'patrol_lantern',
            turn: 0,
            patrolLanterns: sparseLanterns.array,
          },
          battleRewardMode: false,
          altarMode: false,
        });
      }).not.toThrow();
      expect(sparseLanterns.getOverCapReads()).toBe(0);
    });
  });

  describe('[R150-7][P2] Bounded O(cap) scans & revoked-Proxy safety across statuses.ts and case restart', () => {
    it('bounds 1e7 sparse party.members in statuses helpers and step(wait) in < 5ms with 0 reads >= 64', () => {
      const run = createThemedRun(15010);
      const lead = run.party.members[0]!;
      const ally = run.party.members[1]!;

      // Warm up JIT on clean wait
      step(run, { type: 'wait' }, CONTENT_PACK);

      // 1. Direct statuses.ts checks on 1e7 sparse party
      const sparseForPredicate = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, {
        0: lead,
        2: ally,
      });
      const tPred0 = performance.now();
      expect(hasMalformedPartyMember(sparseForPredicate.array)).toBe(true);
      expect(performance.now() - tPred0).toBeLessThan(5);
      expect(sparseForPredicate.getOverCapReads()).toBe(0);
      expect(sparseForPredicate.getLengthReads()).toBe(1);

      const sparseForCompact = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, {
        1: lead,
        5: ally,
      });
      const tComp0 = performance.now();
      const compacted = compactSparseParty(sparseForCompact.array, 5, 1);
      expect(performance.now() - tComp0).toBeLessThan(5);
      expect(sparseForCompact.getOverCapReads()).toBe(0);
      expect(sparseForCompact.getLengthReads()).toBe(1);
      expect(compacted.members).toHaveLength(2);
      expect(compacted.members[0]?.uid).toBe(lead.uid);
      expect(compacted.members[1]?.uid).toBe(ally.uid);
      expect(compacted.activeIndex).toBe(1);
      expect(compacted.targetIndex).toBe(0);

      // 2. End-to-end repro: step({ ...run, party: { ...run.party, members: sparse1e7 } }, { type: 'wait' }, CONTENT_PACK)
      const sparseForWait = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, {
        0: lead,
      });
      const tWait0 = performance.now();
      let afterWait!: RunState;
      expect(() => {
        afterWait = step(
          { ...run, party: { ...run.party, members: sparseForWait.array } },
          { type: 'wait' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      const waitElapsedMs = performance.now() - tWait0;
      expect(waitElapsedMs).toBeLessThan(5);
      expect(sparseForWait.getOverCapReads()).toBe(0);
      expect(sparseForWait.getLengthReads()).toBe(1);
      expect(afterWait.party.members.length).toBeLessThanOrEqual(64);
      expect(() => stateHash(afterWait)).not.toThrow();
    });

    it('bounds 1e7 sparse battle.enemies and enemyIntents in < 5ms with 0 reads >= 64', () => {
      const f3 = descendToFloor(createThemedRun(15011), 3);
      const battleRun = makeOneHitEliteTrialBattleState(f3);
      const enemy = battleRun.battle!.enemies[0]!;
      const intent = battleRun.battle!.enemyIntents[0]!;

      // Warm up JIT
      step(battleRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);

      const sparseEnemies = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, {
        3: enemy,
      });
      const sparseIntents = makeTrackedSparseArray<EnemyIntent>(10_000_000, 64, {
        0: intent,
      });

      const tComp0 = performance.now();
      const compactedEnemies = compactSparseEnemies(sparseEnemies.array, 3);
      expect(performance.now() - tComp0).toBeLessThan(5);
      expect(sparseEnemies.getOverCapReads()).toBe(0);
      expect(sparseEnemies.getLengthReads()).toBe(1);
      expect(compactedEnemies.enemies).toHaveLength(1);
      expect(compactedEnemies.targetIndex).toBe(0);

      const sparseEnemiesForStep = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, {
        2: enemy,
      });
      const tStep0 = performance.now();
      let afterSkill!: RunState;
      expect(() => {
        afterSkill = step(
          {
            ...battleRun,
            battle: {
              ...battleRun.battle!,
              enemies: sparseEnemiesForStep.array,
              enemyIntents: sparseIntents.array,
            },
          },
          { type: 'use_skill', skillIndex: 0, targetIndex: 2 },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(performance.now() - tStep0).toBeLessThan(5);
      expect(sparseEnemiesForStep.getOverCapReads()).toBe(0);
      expect(sparseIntents.getOverCapReads()).toBe(0);
      expect(() => stateHash(afterSkill)).not.toThrow();
    });

    it('bounds 1e7 sparse state.relics, party.members, and startingRelicIds on case restart in < 5ms with 0 reads >= cap', () => {
      const run = createThemedRun(15012);
      const lead = run.party.members[0]!;
      const validRelic: RelicInstance = {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      };

      // Warm up JIT on clean restart
      step(run, { type: 'restart', seed: 15099 }, CONTENT_PACK);

      const sparseMembers = makeTrackedSparseArray<CreatureInstance>(10_000_000, 64, {
        2: lead,
      });
      const sparseRelics = makeTrackedSparseArray<RelicInstance>(10_000_000, 256, {
        4: validRelic,
      });
      const sparseStartingRelicIds = makeTrackedSparseArray<string>(10_000_000, 256, {
        1: validRelic.id,
      });

      const tRestart0 = performance.now();
      let restarted!: RunState;
      expect(() => {
        restarted = step(
          {
            ...run,
            party: { ...run.party, members: sparseMembers.array },
            relics: sparseRelics.array,
            startingRelicIds: sparseStartingRelicIds.array,
          },
          { type: 'restart', seed: 15013 },
          CONTENT_PACK,
        );
      }).not.toThrow();
      const restartElapsedMs = performance.now() - tRestart0;
      expect(restartElapsedMs).toBeLessThan(5);
      expect(sparseMembers.getOverCapReads()).toBe(0);
      expect(sparseRelics.getOverCapReads()).toBe(0);
      expect(sparseStartingRelicIds.getOverCapReads()).toBe(0);
      expect(restarted.party.members.length).toBe(1);
      expect(restarted.party.members[0]?.speciesId).toBe(lead.speciesId);
      expect(restarted.relics.map((r) => r.id)).toEqual([validRelic.id]);
      expect(() => stateHash(restarted)).not.toThrow();

      // Verify full valid 120-relic pool is NEVER truncated (120 <= 256)
      const allRelics: RelicInstance[] = CONTENT_PACK.relics.map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
      const cleanRestartAll = step(
        { ...run, relics: allRelics },
        { type: 'restart', seed: 15014 },
        CONTENT_PACK,
      );
      expect(cleanRestartAll.floor).toBe(1);
      expect(() => stateHash(cleanRestartAll)).not.toThrow();
    });

    it('handles revoked Proxies and throwing getters without crashing across statuses.ts, step(wait), battle, and restart', () => {
      const run = createThemedRun(15015);
      const battleRun = makeOneHitEliteTrialBattleState(descendToFloor(run, 3));

      const revokedMembers = Proxy.revocable<CreatureInstance[]>([], {});
      revokedMembers.revoke();
      const revokedEnemies = Proxy.revocable<CreatureInstance[]>([], {});
      revokedEnemies.revoke();
      const revokedIntents = Proxy.revocable<EnemyIntent[]>([], {});
      revokedIntents.revoke();
      const revokedRelics = Proxy.revocable<RelicInstance[]>([], {});
      revokedRelics.revoke();
      const revokedStartRelics = Proxy.revocable<string[]>([], {});
      revokedStartRelics.revoke();

      // Direct statuses.ts calls on revoked Proxy
      expect(() => hasMalformedPartyMember(revokedMembers.proxy)).not.toThrow();
      expect(hasMalformedPartyMember(revokedMembers.proxy)).toBe(true);
      expect(() => hasMalformedNonNullCreature(revokedMembers.proxy)).not.toThrow();
      expect(() => sanitizeNonNullCreaturesInPlace(revokedMembers.proxy)).not.toThrow();
      expect(sanitizeNonNullCreaturesInPlace(revokedMembers.proxy)).toEqual([]);
      expect(() => compactSparseParty(revokedMembers.proxy, 0, 0)).not.toThrow();
      expect(compactSparseParty(revokedMembers.proxy, 0, 0)).toEqual({
        members: [],
        activeIndex: 0,
        targetIndex: -1,
      });
      expect(() => compactSparseEnemies(revokedEnemies.proxy, 0)).not.toThrow();
      expect(compactSparseEnemies(revokedEnemies.proxy, 0)).toEqual({
        enemies: [],
        targetIndex: -1,
      });
      expect(() =>
        sanitizeBattleEnemiesState({
          ...battleRun,
          battle: {
            ...battleRun.battle!,
            enemies: revokedEnemies.proxy,
            enemyIntents: revokedIntents.proxy,
          },
        }),
      ).not.toThrow();

      // step(wait) with revoked party.members -> fails closed cleanly without throwing
      let afterRevokedWait!: RunState;
      expect(() => {
        afterRevokedWait = step(
          { ...run, party: { ...run.party, members: revokedMembers.proxy } },
          { type: 'wait' },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterRevokedWait.phase).toBe('gameover');
      expect(() => stateHash(afterRevokedWait)).not.toThrow();

      // step(restart) with revoked party.members, relics, and startingRelicIds
      let afterRevokedRestart!: RunState;
      expect(() => {
        afterRevokedRestart = step(
          {
            ...run,
            party: { ...run.party, members: revokedMembers.proxy },
            relics: revokedRelics.proxy,
            startingRelicIds: revokedStartRelics.proxy,
          },
          { type: 'restart', seed: 15016 },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterRevokedRestart.phase).toBe('explore');
      expect(afterRevokedRestart.party.members.length).toBeGreaterThanOrEqual(1);
      expect(() => stateHash(afterRevokedRestart)).not.toThrow();

      // Zero-allocation fast path preserved for valid dense party/enemies
      expect(compactSparseParty(run.party.members, 0, 1).members).toBe(run.party.members);
      expect(compactSparseEnemies(battleRun.battle!.enemies, 0).enemies).toBe(
        battleRun.battle!.enemies,
      );
      expect(sanitizeNonNullCreaturesInPlace(run.party.members)).toBe(run.party.members);
    });

    it('enforces exact dense cap boundaries (party/enemies/patrolLanterns=64, relics=256) and raw 1e7 sparse step(wait) < 5ms', () => {
      const run = createThemedRun(15017);
      const lead = run.party.members[0]!;
      const f3 = descendToFloor(createThemedRun(15018), 3);
      const baseLantern = f3.floorTheme!.patrolLanterns![0]!;

      // Dense 65-member array -> flagged malformed in O(1) and compacted to 64
      const dense65 = Array.from({ length: 65 }, (_, i) => ({ ...lead, uid: `u_${i}` }));
      expect(hasMalformedPartyMember(dense65)).toBe(true);
      expect(hasMalformedNonNullCreature(dense65)).toBe(true);
      expect(compactSparseParty(dense65, 0).members).toHaveLength(64);
      expect(compactSparseEnemies(dense65, 0).enemies).toHaveLength(64);
      expect(sanitizeNonNullCreaturesInPlace(dense65)).toHaveLength(64);

      // Dense 65-lantern array in Boss victory vision resize -> rejected upfront (>64), falls back cleanly
      const bossBattle = makeOneHitBossBattleState(f3);
      const dense65Lanterns = Array.from({ length: 65 }, (_, i) => ({
        ...baseLantern,
        id: `lantern_${i}`,
      }));
      const boss65 = resolveBossVictoryRewards({
        bossState: bossBattle.battle!.bossState!,
        party: bossBattle.party,
        relics: [],
        rngState: bossBattle.rngState,
        floor: bossBattle.floor,
        maxFloors: bossBattle.maxFloors,
        floorHostility: bossBattle.floorHostility,
        bossPacted: false,
        standardHealAmount: 0,
        events: [],
        content: VISION_TEST_CONTENT,
        dungeon: bossBattle.dungeon,
        floorThemeMode: true,
        floorTheme: { ruleId: 'patrol_lantern', turn: 0, patrolLanterns: dense65Lanterns },
        battleRewardMode: false,
        altarMode: false,
        relicSynergyMode: false,
      });
      const bossFallback = resolveBossVictoryRewards({
        bossState: bossBattle.battle!.bossState!,
        party: bossBattle.party,
        relics: [],
        rngState: bossBattle.rngState,
        floor: bossBattle.floor,
        maxFloors: bossBattle.maxFloors,
        floorHostility: bossBattle.floorHostility,
        bossPacted: false,
        standardHealAmount: 0,
        events: [],
        content: VISION_TEST_CONTENT,
        dungeon: bossBattle.dungeon,
        floorThemeMode: true,
        floorTheme: undefined,
        battleRewardMode: false,
        altarMode: false,
        relicSynergyMode: false,
      });
      expect(boss65.dungeon).toEqual(bossFallback.dungeon);

      // Raw non-Proxy 1e7 sparse party.members on step(wait) completes in < 5ms
      step(run, { type: 'wait' }, CONTENT_PACK);
      const rawSparse1e7 = new Array<CreatureInstance>(10_000_000);
      rawSparse1e7[0] = lead;
      const t0 = performance.now();
      const out = step(
        { ...run, party: { ...run.party, members: rawSparse1e7 } },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(performance.now() - t0).toBeLessThan(5);
      expect(out.party.members.length).toBeLessThanOrEqual(64);
      expect(() => stateHash(out)).not.toThrow();
    });
  });
});
