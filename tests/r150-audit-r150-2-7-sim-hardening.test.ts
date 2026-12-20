import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
  resolveBossVictoryRewards,
  resolveEliteTrialVictoryRewards,
} from '../src/sim/battle/combat';
import {
  compactRelicListSafe,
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
  type Input,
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
      expect(() => stateHash(afterThrowingRule)).not.toThrow();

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
      expect(() => stateHash(afterThrowingLanterns)).not.toThrow();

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
      expect(() => stateHash(afterRevoked)).not.toThrow();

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
      expect(() => stateHash(afterSparse)).not.toThrow();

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
      expect(() => stateHash(afterThrowingRule)).not.toThrow();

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
      expect(() => stateHash(afterThrowingLanterns)).not.toThrow();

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
      expect(restartElapsedMs).toBeLessThan(50);
      expect(sparseMembers.getOverCapReads()).toBe(0);
      expect(sparseRelics.getOverCapReads()).toBe(0);
      expect(sparseStartingRelicIds.getOverCapReads()).toBe(0);
      expect(sparseMembers.getLengthReads()).toBe(1);
      expect(sparseRelics.getLengthReads()).toBe(1);
      expect(sparseStartingRelicIds.getLengthReads()).toBe(1);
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

  describe('[R2 Red-Team d1b09afb] 5xP1 + 4xP2 regression hardening', () => {
    it('[P1-1] Boss & Elite victory step() never leaks throwing/revoked/1e8 floorTheme into next.floorTheme so stateHash(next) always succeeds', () => {
      const f3 = descendToFloor(createThemedRun(15021), 3);
      const bossBattle = makeOneHitBossBattleState(f3);
      const eliteBattle = makeOneHitEliteTrialBattleState(f3);

      const sparse1e8 = new Array<PatrolLanternNode>(100_000_000);
      const revokedLanterns = Proxy.revocable<PatrolLanternNode[]>([], {});
      revokedLanterns.revoke();

      const throwingRule = {} as FloorThemeRuntimeState;
      Object.defineProperty(throwingRule, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('p1-1 throwing ruleId');
        },
      });
      const throwingLanterns: FloorThemeRuntimeState = { ruleId: 'patrol_lantern', turn: 0 };
      Object.defineProperty(throwingLanterns, 'patrolLanterns', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('p1-1 throwing patrolLanterns');
        },
      });

      const hostileThemes: readonly FloorThemeRuntimeState[] = [
        throwingRule,
        throwingLanterns,
        { ruleId: 'patrol_lantern', turn: 0, patrolLanterns: revokedLanterns.proxy },
        { ruleId: 'patrol_lantern', turn: 0, patrolLanterns: sparse1e8 },
      ];

      for (const base of [bossBattle, eliteBattle]) {
        for (const theme of hostileThemes) {
          const next = step(
            { ...base, floorTheme: theme },
            { type: 'use_skill', skillIndex: 0 },
            VISION_TEST_CONTENT,
          );
          expect(next.phase).toBe('explore');
          expect(() => stateHash(next)).not.toThrow();
        }
      }
    });

    it('[P1-2] throwing or revoked lantern elements inside patrolLanterns never silently abort FOV resize on Boss/Elite victory', () => {
      const f3 = descendToFloor(createThemedRun(15022), 3);
      const shrunkDungeon = {
        ...f3.dungeon,
        visionRadius: 1,
        visible: f3.dungeon.visible.map(() => false),
      };
      const bossBattle: RunState = {
        ...makeOneHitBossBattleState(f3),
        dungeon: shrunkDungeon,
      };
      const eliteBattle: RunState = {
        ...makeOneHitEliteTrialBattleState(f3),
        dungeon: shrunkDungeon,
      };

      const throwingLantern = { id: 'bad_lantern' } as unknown as PatrolLanternNode;
      Object.defineProperty(throwingLantern, 'route', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom lantern route');
        },
      });
      const revokedLantern = Proxy.revocable<PatrolLanternNode>(
        f3.floorTheme!.patrolLanterns![0]!,
        {},
      );
      revokedLantern.revoke();

      const fallbackBoss = resolveBossVictoryRewards({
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
        dungeon: shrunkDungeon,
        floorThemeMode: true,
        floorTheme: undefined,
        battleRewardMode: false,
        altarMode: false,
        relicSynergyMode: false,
      });
      const expectedVisibleCount = fallbackBoss.dungeon.visible.filter(Boolean).length;
      expect(expectedVisibleCount).toBeGreaterThan(0);

      for (const badElem of [throwingLantern, revokedLantern.proxy]) {
        const directBoss = resolveBossVictoryRewards({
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
          dungeon: shrunkDungeon,
          floorThemeMode: true,
          floorTheme: { ruleId: 'patrol_lantern', turn: 0, patrolLanterns: [badElem] },
          battleRewardMode: false,
          altarMode: false,
          relicSynergyMode: false,
        });
        expect(directBoss.dungeon.visible.filter(Boolean).length).toBe(expectedVisibleCount);
        expect(directBoss.dungeon).toEqual(fallbackBoss.dungeon);

        const directElite = resolveEliteTrialVictoryRewards({
          battle: eliteBattle.battle!,
          seed: eliteBattle.seed,
          floor: eliteBattle.floor,
          floorHostility: eliteBattle.floorHostility,
          dungeon: shrunkDungeon,
          party: eliteBattle.party,
          relics: [],
          events: [],
          content: VISION_TEST_CONTENT,
          floorThemeMode: true,
          floorTheme: { ruleId: 'patrol_lantern', turn: 0, patrolLanterns: [badElem] },
          battleRewardMode: false,
          altarMode: false,
        });
        expect(directElite.dungeon.visible.filter(Boolean).length).toBe(expectedVisibleCount);

        const viaStepBoss = step(
          {
            ...bossBattle,
            floorTheme: { ruleId: 'patrol_lantern', turn: 0, patrolLanterns: [badElem] },
          },
          { type: 'use_skill', skillIndex: 0 },
          VISION_TEST_CONTENT,
        );
        expect(viaStepBoss.dungeon.visible.filter(Boolean).length).toBe(expectedVisibleCount);
        expect(() => stateHash(viaStepBoss)).not.toThrow();
      }
    });

    it('[P1-3] sanitizeBattleEnemiesState and step() inspect and bound battle.enemyIntents even when battle.enemies is valid', () => {
      const f3 = descendToFloor(createThemedRun(15023), 3);
      const battleRun = makeOneHitEliteTrialBattleState(f3);
      // Keep enemy alive so battle continues and next.battle stays non-null
      const sturdyEnemy: CreatureInstance = { ...battleRun.battle!.enemies[0]!, hp: 999, maxHp: 999 };
      const weakLead: CreatureInstance = { ...battleRun.party.members[0]!, atk: 1 };
      const aliveBattle: RunState = {
        ...battleRun,
        party: { ...battleRun.party, members: [weakLead, ...battleRun.party.members.slice(1)] },
        battle: { ...battleRun.battle!, enemies: [sturdyEnemy] },
      };

      const validIntent = aliveBattle.battle!.enemyIntents[0]!;
      const sparseIntents = makeTrackedSparseArray<EnemyIntent>(100_000_000, 64, {
        0: validIntent,
      });
      const revokedIntents = Proxy.revocable<EnemyIntent[]>([validIntent], {});
      revokedIntents.revoke();

      // 1. Direct sanitizeBattleEnemiesState with VALID battle.enemies + 1e8 sparse enemyIntents
      const t0 = performance.now();
      const sanSparse = sanitizeBattleEnemiesState({
        ...aliveBattle,
        battle: { ...aliveBattle.battle!, enemyIntents: sparseIntents.array },
      });
      expect(performance.now() - t0).toBeLessThan(5);
      expect(sparseIntents.getOverCapReads()).toBe(0);
      expect(sanSparse.battle.enemyIntents.length).toBeLessThanOrEqual(64);
      expect(() => stateHash(sanSparse.state)).not.toThrow();

      // 2. Direct sanitizeBattleEnemiesState with VALID battle.enemies + revoked enemyIntents Proxy
      const sanRevoked = sanitizeBattleEnemiesState({
        ...aliveBattle,
        battle: { ...aliveBattle.battle!, enemyIntents: revokedIntents.proxy },
      });
      expect(sanRevoked.battle.enemyIntents).toEqual([]);
      expect(() => stateHash(sanRevoked.state)).not.toThrow();

      // 3. step() with ignored battle action (so enemyIntents is NOT regenerated by combat turn!) still sanitizes enemyIntents
      const ignoredSparse = step(
        {
          ...aliveBattle,
          battle: { ...aliveBattle.battle!, enemyIntents: sparseIntents.array },
        },
        { type: 'use_skill', skillIndex: 99 },
        CONTENT_PACK,
      );
      expect(sparseIntents.getOverCapReads()).toBe(0);
      expect(ignoredSparse.battle!.enemyIntents.length).toBeLessThanOrEqual(64);
      expect(() => stateHash(ignoredSparse)).not.toThrow();

      const ignoredRevoked = step(
        {
          ...aliveBattle,
          battle: { ...aliveBattle.battle!, enemyIntents: revokedIntents.proxy },
        },
        { type: 'use_skill', skillIndex: 99 },
        CONTENT_PACK,
      );
      expect(ignoredRevoked.battle!.enemyIntents).toEqual([]);
      expect(() => stateHash(ignoredRevoked)).not.toThrow();
    });

    it('[P1-4] flipping-length (1 -> 1e9) and self-revoking Proxies never hang or throw across restart, relics, party, and enemies', () => {
      const run = createThemedRun(15024);
      const lead = run.party.members[0]!;
      const validRelic: RelicInstance = {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      };
      const battleRun = makeOneHitEliteTrialBattleState(descendToFloor(run, 3));
      const enemy = battleRun.battle!.enemies[0]!;

      // Warm up JIT
      step(run, { type: 'wait' }, CONTENT_PACK);
      step(run, { type: 'restart', seed: 15098 }, CONTENT_PACK);

      // 1. Self-revoking creature Proxy on case restart (revokes itself after affixes read during validation!)
      const selfRevMember = Proxy.revocable<CreatureInstance>({ ...lead }, {
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver);
          if (prop === 'affixes') {
            selfRevMember.revoke();
          }
          return val;
        },
      });
      const tRestart0 = performance.now();
      let restarted!: RunState;
      expect(() => {
        restarted = step(
          { ...run, party: { ...run.party, members: [selfRevMember.proxy] } },
          { type: 'restart', seed: 15025 },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(performance.now() - tRestart0).toBeLessThan(10);
      expect(() => stateHash(restarted)).not.toThrow();

      // 2. Flipping-length Proxy (1 on first read, 1e9 on second read!) on state.relics, party.members, battle.enemies
      function makeFlippingLenArray<T>(item: T): {
        readonly proxy: readonly T[];
        readonly getLenReads: () => number;
      } {
        let lenReads = 0;
        const proxy = new Proxy([item], {
          get(target, prop, receiver) {
            if (prop === 'length') {
              lenReads += 1;
              return lenReads === 1 ? 1 : 1_000_000_000;
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        return { proxy, getLenReads: () => lenReads };
      }

      const flipRelics = makeFlippingLenArray(validRelic);
      const flipParty = makeFlippingLenArray(lead);
      const tWait0 = performance.now();
      const afterWait = step(
        {
          ...run,
          relics: flipRelics.proxy,
          party: { ...run.party, members: flipParty.proxy },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(performance.now() - tWait0).toBeLessThan(10);
      expect(flipRelics.getLenReads()).toBe(1);
      expect(flipParty.getLenReads()).toBe(1);
      expect(() => stateHash(afterWait)).not.toThrow();

      const flipEnemies = makeFlippingLenArray(enemy);
      const flipBattleRelics = makeFlippingLenArray(validRelic);
      const tBattle0 = performance.now();
      const afterBattle = step(
        {
          ...battleRun,
          relics: flipBattleRelics.proxy,
          battle: { ...battleRun.battle!, enemies: flipEnemies.proxy },
        },
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(performance.now() - tBattle0).toBeLessThan(10);
      expect(flipEnemies.getLenReads()).toBe(1);
      expect(flipBattleRelics.getLenReads()).toBe(1);
      expect(() => stateHash(afterBattle)).not.toThrow();
    });

    it('[P1-5] bounds 1e7 sparse / revoked state.relics on step() and guards direct combat entrypoints on revoked/sparse party & enemies', () => {
      const run = createThemedRun(15026);
      const battleRun = makeOneHitEliteTrialBattleState(descendToFloor(run, 3));
      const validRelic: RelicInstance = {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      };

      // Warm up
      step(run, { type: 'wait' }, CONTENT_PACK);
      step(battleRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);

      // 1. 1e7 sparse state.relics on step(wait) and step(use_skill) -> <5ms, 0 reads >= 256, stateHash succeeds
      const sparseRelicsWait = makeTrackedSparseArray<RelicInstance>(10_000_000, 256, {
        1: validRelic,
      });
      const tW0 = performance.now();
      const afterWaitRelics = step(
        { ...run, relics: sparseRelicsWait.array },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(performance.now() - tW0).toBeLessThan(10);
      expect(sparseRelicsWait.getOverCapReads()).toBe(0);
      expect(afterWaitRelics.relics).toHaveLength(1);
      expect(() => stateHash(afterWaitRelics)).not.toThrow();

      const sparseRelicsBattle = makeTrackedSparseArray<RelicInstance>(10_000_000, 256, {
        2: validRelic,
      });
      const tB0 = performance.now();
      const afterBattleRelics = step(
        { ...battleRun, relics: sparseRelicsBattle.array },
        { type: 'use_skill', skillIndex: 0 },
        CONTENT_PACK,
      );
      expect(performance.now() - tB0).toBeLessThan(10);
      expect(sparseRelicsBattle.getOverCapReads()).toBe(0);
      expect(() => stateHash(afterBattleRelics)).not.toThrow();

      // 2. Direct handleUseSkill / handleAttemptPact / handleBattleSwitch with revoked Proxy party.members & battle.enemies
      const revPartyMembers = Proxy.revocable<CreatureInstance[]>([], {});
      revPartyMembers.revoke();
      const revEnemies = Proxy.revocable<CreatureInstance[]>([], {});
      revEnemies.revoke();
      const revRelics = Proxy.revocable<RelicInstance[]>([], {});
      revRelics.revoke();

      const badPartyBattle: RunState = {
        ...battleRun,
        relics: revRelics.proxy,
        party: { ...battleRun.party, members: revPartyMembers.proxy },
      };
      expect(() => {
        const u = handleUseSkill(badPartyBattle, { type: 'use_skill', skillIndex: 0 }, 2, CONTENT_PACK);
        const p = handleAttemptPact(badPartyBattle, { type: 'attempt_pact', targetIndex: 0 }, 2, CONTENT_PACK);
        const s = handleBattleSwitch(badPartyBattle, 0, 2, CONTENT_PACK);
        expect(u.phase).toBe('gameover');
        expect(p.phase).toBe('gameover');
        expect(s.phase).toBe('gameover');
      }).not.toThrow();

      const badEnemyBattle: RunState = {
        ...battleRun,
        relics: revRelics.proxy,
        battle: { ...battleRun.battle!, enemies: revEnemies.proxy },
      };
      expect(() => {
        const u = handleUseSkill(badEnemyBattle, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, 2, CONTENT_PACK);
        const p = handleAttemptPact(badEnemyBattle, { type: 'attempt_pact', targetIndex: 0 }, 2, CONTENT_PACK);
        expect(() => stateHash(u)).not.toThrow();
        expect(() => stateHash(p)).not.toThrow();
      }).not.toThrow();
    });

    it('[P2-1] isWellFormedCreature validates skillIds/affixes string elements and repairCreature builds fresh validated string[] snapshots', () => {
      const run = createThemedRun(15027);
      const lead = run.party.members[0]!;

      const sparseSkills = new Array<string>(2);
      sparseSkills[1] = 'echo_chirp';
      const nonStringAffixes = ['valid_affix', 123 as unknown as string];
      const badCreature: CreatureInstance = {
        ...lead,
        skillIds: sparseSkills,
        affixes: nonStringAffixes,
      };

      expect(hasMalformedPartyMember([badCreature])).toBe(true);
      expect(hasMalformedNonNullCreature([badCreature])).toBe(true);

      const repaired = sanitizeNonNullCreaturesInPlace([badCreature]);
      expect(repaired[0]!.skillIds).toEqual(['echo_chirp']);
      expect(repaired[0]!.skillIds).not.toBe(sparseSkills);
      expect(repaired[0]!.affixes).toEqual(['valid_affix']);
      expect(repaired[0]!.affixes).not.toBe(nonStringAffixes);
      expect(hasMalformedPartyMember(repaired)).toBe(false);
    });

    it('[P2-2] single-pass slot reads (zero double-read of arr[0]) and step() never leaks revocableProxy party.members into next', () => {
      const run = createThemedRun(15028);
      const lead = run.party.members[0]!;
      const nanLead: CreatureInstance = { ...lead, hp: Number.NaN };

      function makeSlotReadCounter<T>(items: readonly T[]): {
        readonly proxy: readonly T[];
        readonly getSlot0Reads: () => number;
      } {
        let slot0Reads = 0;
        const proxy = new Proxy([...items], {
          get(target, prop, receiver) {
            if (prop === '0') {
              slot0Reads += 1;
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        return { proxy, getSlot0Reads: () => slot0Reads };
      }

      const cParty = makeSlotReadCounter([nanLead]);
      compactSparseParty(cParty.proxy, 0);
      expect(cParty.getSlot0Reads()).toBe(1);

      const cEnemies = makeSlotReadCounter([nanLead]);
      compactSparseEnemies(cEnemies.proxy, 0);
      expect(cEnemies.getSlot0Reads()).toBe(1);

      const cInPlace = makeSlotReadCounter([nanLead]);
      sanitizeNonNullCreaturesInPlace(cInPlace.proxy);
      expect(cInPlace.getSlot0Reads()).toBe(1);

      const validRelic: RelicInstance = {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      };
      const cRelics = makeSlotReadCounter([validRelic]);
      const afterRelicsStep = step(
        { ...run, relics: cRelics.proxy },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(cRelics.getSlot0Reads()).toBe(1);
      expect(() => stateHash(afterRelicsStep)).not.toThrow();

      // Revoking a revocableProxy party.members AFTER step(wait) must NOT crash stateHash(next)
      const revAfter = Proxy.revocable<CreatureInstance[]>([lead], {});
      const afterWait = step(
        { ...run, party: { ...run.party, members: revAfter.proxy } },
        { type: 'wait' },
        CONTENT_PACK,
      );
      revAfter.revoke();
      expect(() => stateHash(afterWait)).not.toThrow();
    });

    it('[P2-3] throwing state.party getter never crashes step(wait/move/interact/descend/switch_active)', () => {
      const run = createThemedRun(15029);
      const makeThrowingPartyState = (): RunState => {
        const s = { ...run };
        Object.defineProperty(s, 'party', {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error('boom state.party getter');
          },
        });
        return s;
      };

      const inputs = [
        { type: 'wait' as const },
        { type: 'move' as const, dir: 'right' as const },
        { type: 'interact' as const },
        { type: 'descend' as const },
        { type: 'switch_active' as const, memberIndex: 0 },
      ];
      for (const inp of inputs) {
        let next!: RunState;
        expect(() => {
          next = step(makeThrowingPartyState(), inp, CONTENT_PACK);
        }).not.toThrow();
        expect(next.phase).toBe('gameover');
        expect(() => stateHash(next)).not.toThrow();
      }
    });

    it('[P2-4] direct handleBattleSwitch & handleUseSkill victory returns omit throwing own getters on state without crashing', () => {
      const f3 = descendToFloor(createThemedRun(15030), 3);
      const bossBattle = makeOneHitBossBattleState(f3);

      // Direct handleUseSkill boss victory with throwing floorTheme getter on state
      const bossWithThrowingTheme: RunState = { ...bossBattle };
      Object.defineProperty(bossWithThrowingTheme, 'floorTheme', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom direct state.floorTheme getter');
        },
      });
      let afterDirectBoss!: RunState;
      expect(() => {
        afterDirectBoss = handleUseSkill(
          bossWithThrowingTheme,
          { type: 'use_skill', skillIndex: 0 },
          bossBattle.tick + 1,
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(afterDirectBoss.phase).toBe('explore');
      expect(() => stateHash(afterDirectBoss)).not.toThrow();

      // Direct handleBattleSwitch with throwing floorTheme getter on state
      const switchBattle: RunState = {
        ...bossBattle,
        party: {
          ...bossBattle.party,
          activeIndex: 0,
          members: [
            { ...bossBattle.party.members[0]!, hp: 0 },
            bossBattle.party.members[1]!,
          ],
        },
      };
      Object.defineProperty(switchBattle, 'floorTheme', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom direct switch state.floorTheme getter');
        },
      });
      let afterDirectSwitch!: RunState;
      expect(() => {
        afterDirectSwitch = handleBattleSwitch(
          switchBattle,
          1,
          switchBattle.tick + 1,
          VISION_TEST_CONTENT,
        );
      }).not.toThrow();
      expect(() => stateHash(afterDirectSwitch)).not.toThrow();
    });
  });

  describe('[R3 Red-Team d1b09afb] stateless post-step mutation immunity & throwing battle.enemies getter', () => {
    it('[R2-P1-2] catches post-step in-place mutations on sim-produced party.members, relics, battle.enemyIntents, and floorTheme.patrolLanterns', () => {
      const f3 = descendToFloor(createThemedRun(15031), 3);
      const s1 = step(f3, { type: 'wait' }, CONTENT_PACK);

      // 1. In-place mutation of sim-produced party.members: slot 0 -> null, slot 1 hp -> NaN
      const mutParty = s1.party.members as unknown as CreatureInstance[];
      mutParty[0] = null as unknown as CreatureInstance;
      mutParty[1] = { ...mutParty[1]!, hp: Number.NaN };
      const afterMutParty = step(s1, { type: 'wait' }, CONTENT_PACK);
      expect(afterMutParty.party.members[1]?.hp).toBe(0);
      expect(Number.isFinite(afterMutParty.party.members[1]?.hp)).toBe(true);
      expect(() => stateHash(afterMutParty)).not.toThrow();

      // 2. In-place mutation of sim-produced relics.length = 1e8
      const s2 = step(createThemedRun(15032), { type: 'wait' }, CONTENT_PACK);
      (s2.relics as unknown as RelicInstance[]).length = 100_000_000;
      const tRel0 = performance.now();
      const afterMutRelics = step(s2, { type: 'wait' }, CONTENT_PACK);
      expect(performance.now() - tRel0).toBeLessThan(50);
      expect(afterMutRelics.relics.length).toBeLessThanOrEqual(256);
      expect(() => stateHash(afterMutRelics)).not.toThrow();

      // 3. In-place mutation of sim-produced floorTheme.patrolLanterns = new Array(1e8)
      const s3 = step(descendToFloor(createThemedRun(15033), 3), { type: 'wait' }, CONTENT_PACK);
      (s3.floorTheme as unknown as { patrolLanterns: unknown }).patrolLanterns = new Array(
        100_000_000,
      );
      const bossFromS3: RunState = {
        ...makeOneHitBossBattleState(s3),
        floorTheme: s3.floorTheme,
      };
      const tFt0 = performance.now();
      const afterMutTheme = step(
        bossFromS3,
        { type: 'use_skill', skillIndex: 0 },
        VISION_TEST_CONTENT,
      );
      expect(performance.now() - tFt0).toBeLessThan(50);
      expect(() => stateHash(afterMutTheme)).not.toThrow();

      // 4. In-place mutation of sim-produced battle.enemyIntents.length = 1e8
      const battleBase = makeOneHitEliteTrialBattleState(descendToFloor(createThemedRun(15034), 3));
      const sturdyEnemy: CreatureInstance = {
        ...battleBase.battle!.enemies[0]!,
        hp: 999,
        maxHp: 999,
      };
      const b1 = step(
        {
          ...battleBase,
          battle: { ...battleBase.battle!, enemies: [sturdyEnemy] },
        },
        { type: 'use_skill', skillIndex: 99 },
        CONTENT_PACK,
      );
      (b1.battle!.enemyIntents as unknown as EnemyIntent[]).length = 100_000_000;
      const tInt0 = performance.now();
      const afterMutIntents = step(b1, { type: 'use_skill', skillIndex: 99 }, CONTENT_PACK);
      expect(performance.now() - tInt0).toBeLessThan(50);
      expect(afterMutIntents.battle!.enemyIntents.length).toBeLessThanOrEqual(64);
      expect(() => stateHash(afterMutIntents)).not.toThrow();
    });

    it('[R2-P2-1] throwing battle.enemies getter never crashes sanitizeBattleEnemiesState, step(), or handleBattleSwitch (fainted & living active)', () => {
      const f3 = descendToFloor(createThemedRun(15035), 3);
      const battleBase = makeOneHitEliteTrialBattleState(f3);

      const makeThrowingEnemiesBattle = (faintedActive: boolean): RunState => {
        const badBattle = { ...battleBase.battle! };
        Object.defineProperty(badBattle, 'enemies', {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error('boom battle.enemies getter');
          },
        });
        return {
          ...battleBase,
          party: faintedActive
            ? {
                ...battleBase.party,
                activeIndex: 0,
                members: [
                  { ...battleBase.party.members[0]!, hp: 0 },
                  battleBase.party.members[1]!,
                ],
              }
            : battleBase.party,
          battle: badBattle,
        };
      };

      // 1. Direct sanitizeBattleEnemiesState
      let sanRes!: ReturnType<typeof sanitizeBattleEnemiesState>;
      expect(() => {
        sanRes = sanitizeBattleEnemiesState(makeThrowingEnemiesBattle(false), 0, true);
      }).not.toThrow();
      expect(sanRes.battle.enemies).toEqual([]);
      expect(sanRes.rawEnemiesLength).toBe(0);
      expect(() => stateHash(sanRes.state)).not.toThrow();

      // 2. Direct handleBattleSwitch (fainted active -> L4074 branch AND living active -> L4369 branch)
      let swFainted!: RunState;
      let swLiving!: RunState;
      expect(() => {
        swFainted = handleBattleSwitch(
          makeThrowingEnemiesBattle(true),
          1,
          battleBase.tick + 1,
          CONTENT_PACK,
        );
        swLiving = handleBattleSwitch(
          makeThrowingEnemiesBattle(false),
          1,
          battleBase.tick + 1,
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(() => stateHash(swFainted)).not.toThrow();
      expect(() => stateHash(swLiving)).not.toThrow();

      // 3. step(use_skill) and step(switch_active) with throwing battle.enemies getter
      let afterSkill!: RunState;
      let afterSwitch!: RunState;
      expect(() => {
        afterSkill = step(
          makeThrowingEnemiesBattle(false),
          { type: 'use_skill', skillIndex: 0 },
          CONTENT_PACK,
        );
        afterSwitch = step(
          makeThrowingEnemiesBattle(true),
          { type: 'switch_active', memberIndex: 1 },
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(() => stateHash(afterSkill)).not.toThrow();
      expect(() => stateHash(afterSwitch)).not.toThrow();
    });

    it('[R4] preserves verified sim-owned party/relics reference reuse while still catching in-place field/property mutations on reused objects', () => {
      const base = createThemedRun(15036);
      const withRelic: RunState = {
        ...base,
        relics: [
          {
            id: CONTENT_PACK.relics[0]!.id,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
      };
      // First step materializes sim-owned plain refs; subsequent clean steps verify and reuse by identity
      const s1 = step(withRelic, { type: 'wait' }, CONTENT_PACK);
      const s2 = step(s1, { type: 'wait' }, CONTENT_PACK);
      expect(s2.relics).toBe(s1.relics);
      expect(s2.party).toBe(s1.party);
      expect(s2.party.members).toBe(s1.party.members);

      // In-place mutation directly on the reused sim-owned CreatureInstance & RelicInstance & extra throwing getter
      (s2.party.members[0] as unknown as { hp: number; element: unknown }).hp = Number.NaN;
      (s2.party.members[0] as unknown as { element: unknown }).element = Number.NaN;
      (s2.relics[0] as unknown as { charges: number }).charges = Number.NaN;
      Object.defineProperty(s2.relics[0]!, 'evilGetter', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('injected throwing getter on sim-owned relic');
        },
      });
      const s3 = step(s2, { type: 'wait' }, CONTENT_PACK);
      expect(s3.party.members[0]?.hp).toBe(0);
      expect(s3.relics[0]?.charges).toBe(0);
      expect(Object.prototype.hasOwnProperty.call(s3.relics[0]!, 'evilGetter')).toBe(false);
      expect(() => stateHash(s3)).not.toThrow();
    });
  });

  describe('[R5 Red-Team b92ea074] 3xP1 + 2xP2 hardening (top-level shell, non-enum descriptors, accessor floor/maxFloors, throwing relic slot, null/neg-zero)', () => {
    function createDefaultUnthemedRun(seed: number): RunState {
      return createRun(seed, {
        starterParty: STARTER_PARTY,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
    }

    it('[R5-P1-1] guards sim-returned s1 against top-level throwing/flipping getters, Proxy throwing get traps, and non-enumerable party/relics/floorTheme descriptors', () => {
      const makeSimReturnedBase = (variant: 'unthemed' | 'bell_echo' | 'battle'): RunState => {
        if (variant === 'unthemed') {
          return step(createDefaultUnthemedRun(15041), { type: 'wait' }, CONTENT_PACK);
        }
        if (variant === 'bell_echo') {
          const f5 = descendToFloor(createThemedRun(15042), 5);
          expect(f5.floorTheme?.ruleId).toBe('bell_echo');
          return step(f5, { type: 'wait' }, CONTENT_PACK);
        }
        const b = makeOneHitEliteTrialBattleState(descendToFloor(createThemedRun(15043), 3));
        const sturdyBattle: RunState = {
          ...b,
          battle: {
            ...b.battle!,
            enemies: [{ ...b.battle!.enemies[0]!, hp: 500, maxHp: 500 }],
          },
        };
        return step(sturdyBattle, { type: 'use_skill', skillIndex: 99 }, CONTENT_PACK);
      };

      // 1a. Top-level throwing getters on floor, maxFloors, evilTopLevel across wait/move/interact/switch_active & battle wait
      const exploreActions: readonly Input[] = [
        { type: 'wait' },
        { type: 'move', dir: 'right' },
        { type: 'interact' },
        { type: 'switch_active', memberIndex: 1 },
      ];
      for (const variant of ['unthemed', 'bell_echo'] as const) {
        for (const propName of ['floor', 'maxFloors', 'evilTopLevel'] as const) {
          for (const action of exploreActions) {
            const s1 = makeSimReturnedBase(variant);
            Object.defineProperty(s1, propName, {
              enumerable: true,
              configurable: true,
              get() {
                throw new Error(`boom top-level ${propName}`);
              },
            });
            let next!: RunState;
            expect(() => {
              next = step(s1, action, CONTENT_PACK);
            }, `${variant} ${propName} ${action.type}`).not.toThrow();
            expect(Number.isSafeInteger(next.floor) && next.floor >= 1).toBe(true);
            expect(Number.isSafeInteger(next.maxFloors) && next.maxFloors >= next.floor).toBe(true);
            expect(Object.prototype.hasOwnProperty.call(next, 'evilTopLevel')).toBe(false);
            expect(() => stateHash(next)).not.toThrow();
          }
        }
      }
      // Battle wait with top-level throwing getter on sim-returned battle state
      for (const propName of ['floor', 'maxFloors', 'evilTopLevel'] as const) {
        const b1 = makeSimReturnedBase('battle');
        Object.defineProperty(b1, propName, {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error(`boom battle top-level ${propName}`);
          },
        });
        let next!: RunState;
        expect(() => {
          next = step(b1, { type: 'wait' }, CONTENT_PACK);
        }, `battle wait ${propName}`).not.toThrow();
        expect(Number.isSafeInteger(next.floor) && next.floor >= 1).toBe(true);
        expect(Number.isSafeInteger(next.maxFloors) && next.maxFloors >= next.floor).toBe(true);
        expect(() => stateHash(next)).not.toThrow();
      }

      // 1b. Proxy wrapping sim-returned s1 whose get trap throws on floor
      for (const variant of ['unthemed', 'bell_echo'] as const) {
        for (const action of exploreActions) {
          const s1 = makeSimReturnedBase(variant);
          const proxied = new Proxy(s1, {
            get(target, prop, receiver) {
              if (prop === 'floor') {
                throw new Error('boom proxy get floor');
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          let next!: RunState;
          expect(() => {
            next = step(proxied, action, CONTENT_PACK);
          }, `proxy ${variant} ${action.type}`).not.toThrow();
          expect(() => stateHash(next)).not.toThrow();
        }
      }
      {
        const b1 = makeSimReturnedBase('battle');
        const proxiedBattle = new Proxy(b1, {
          get(target, prop, receiver) {
            if (prop === 'floor') {
              throw new Error('boom proxy battle floor');
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        let next!: RunState;
        expect(() => {
          next = step(proxiedBattle, { type: 'wait' }, CONTENT_PACK);
        }).not.toThrow();
        expect(() => stateHash(next)).not.toThrow();
      }

      // 1c. Flipping floor/maxFloors getters (2/5 -> NaN/Infinity) on sim-returned s1 across repeated switch_active
      {
        const s1 = makeSimReturnedBase('unthemed');
        let floorReads = 0;
        let maxReads = 0;
        Object.defineProperty(s1, 'floor', {
          enumerable: true,
          configurable: true,
          get() {
            floorReads += 1;
            return floorReads === 1 ? 2 : Number.NaN;
          },
        });
        Object.defineProperty(s1, 'maxFloors', {
          enumerable: true,
          configurable: true,
          get() {
            maxReads += 1;
            return maxReads === 1 ? 5 : Number.POSITIVE_INFINITY;
          },
        });
        const r1 = step(s1, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
        const r2 = step(s1, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
        expect(floorReads).toBe(0);
        expect(maxReads).toBe(0);
        expect(Number.isSafeInteger(r1.floor) && r1.floor >= 1).toBe(true);
        expect(Number.isSafeInteger(r1.maxFloors) && r1.maxFloors >= r1.floor).toBe(true);
        expect(stateHash(r1)).toBe(stateHash(r2));
      }

      // 1d. Non-enumerable party, relics, and floorTheme descriptors on sim-returned s1 must be preserved (never dropped/wiped)
      {
        const withRelic = step(
          {
            ...createDefaultUnthemedRun(15044),
            relics: [
              {
                id: CONTENT_PACK.relics[0]!.id,
                active: true,
                charges: 0,
                maxCharges: null,
                triggeredCount: 0,
              },
            ],
          },
          { type: 'wait' },
          CONTENT_PACK,
        );
        const sNonEnumParty = step(withRelic, { type: 'wait' }, CONTENT_PACK);
        Object.defineProperty(sNonEnumParty, 'party', {
          value: sNonEnumParty.party,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        const afterNonEnumParty = step(sNonEnumParty, { type: 'wait' }, CONTENT_PACK);
        expect(afterNonEnumParty.party).toBeDefined();
        expect(afterNonEnumParty.party.members.length).toBe(STARTER_PARTY.length);
        expect(Object.getOwnPropertyDescriptor(afterNonEnumParty, 'party')?.enumerable).toBe(true);
        expect(() => stateHash(afterNonEnumParty)).not.toThrow();

        const sNonEnumRelics = step(withRelic, { type: 'wait' }, CONTENT_PACK);
        Object.defineProperty(sNonEnumRelics, 'relics', {
          value: sNonEnumRelics.relics,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        const afterNonEnumRelics = step(sNonEnumRelics, { type: 'wait' }, CONTENT_PACK);
        expect(afterNonEnumRelics.relics).toHaveLength(1);
        expect(afterNonEnumRelics.relics[0]?.id).toBe(CONTENT_PACK.relics[0]!.id);
        expect(Object.getOwnPropertyDescriptor(afterNonEnumRelics, 'relics')?.enumerable).toBe(true);
        expect(() => stateHash(afterNonEnumRelics)).not.toThrow();

        // Also non-enumerable party on a themed 3F run (patrol_lantern) + non-enumerable floorTheme on 5F bell_echo
        const s3f = step(descendToFloor(createThemedRun(15045), 3), { type: 'wait' }, CONTENT_PACK);
        Object.defineProperty(s3f, 'party', {
          value: s3f.party,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        const after3fNonEnumParty = step(s3f, { type: 'wait' }, CONTENT_PACK);
        expect(after3fNonEnumParty.party).toBeDefined();
        expect(after3fNonEnumParty.party.members.length).toBe(STARTER_PARTY.length);
        expect(() => stateHash(after3fNonEnumParty)).not.toThrow();

        const s5f = makeSimReturnedBase('bell_echo');
        Object.defineProperty(s5f, 'floorTheme', {
          value: s5f.floorTheme,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        const after5fNonEnumTheme = step(s5f, { type: 'wait' }, CONTENT_PACK);
        expect(after5fNonEnumTheme.floorTheme?.ruleId).toBe('bell_echo');
        expect(Object.getOwnPropertyDescriptor(after5fNonEnumTheme, 'floorTheme')?.enumerable).toBe(
          true,
        );
        expect(() => stateHash(after5fNonEnumTheme)).not.toThrow();

        // Non-enumerable floor & maxFloors descriptors on sim-returned s1 must also be preserved (never dropped to undefined)
        const sNonEnumFloor = makeSimReturnedBase('bell_echo');
        Object.defineProperty(sNonEnumFloor, 'floor', {
          value: sNonEnumFloor.floor,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        Object.defineProperty(sNonEnumFloor, 'maxFloors', {
          value: sNonEnumFloor.maxFloors,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        const afterNonEnumFloor = step(
          sNonEnumFloor,
          { type: 'switch_active', memberIndex: 1 },
          CONTENT_PACK,
        );
        expect(afterNonEnumFloor.floor).toBe(5);
        expect(afterNonEnumFloor.maxFloors).toBe(5);
        expect(Object.getOwnPropertyDescriptor(afterNonEnumFloor, 'floor')?.enumerable).toBe(true);
        expect(Object.getOwnPropertyDescriptor(afterNonEnumFloor, 'maxFloors')?.enumerable).toBe(
          true,
        );
        expect(() => stateHash(afterNonEnumFloor)).not.toThrow();
      }
    });

    it('[R5-P1-2] materializes safe own-data floor & maxFloors (never undefined) for accessor getters across switch_active, null input, choose_reward, gameover wait, and direct combat helpers', () => {
      const attachAccessors = (base: RunState, floorData?: number): {
        readonly state: RunState;
        readonly getReads: () => number;
      } => {
        const s: RunState = { ...base, ...(floorData !== undefined ? { floor: floorData } : {}) };
        let reads = 0;
        if (floorData === undefined) {
          Object.defineProperty(s, 'floor', {
            enumerable: true,
            configurable: true,
            get() {
              reads += 1;
              return reads === 1 ? 2 : Number.NaN;
            },
          });
        }
        Object.defineProperty(s, 'maxFloors', {
          enumerable: true,
          configurable: true,
          get() {
            reads += 1;
            return reads === 1 ? 5 : Number.POSITIVE_INFINITY;
          },
        });
        return { state: s, getReads: () => reads };
      };

      const exploreBase = createThemedRun(15046);
      const rewardBase: RunState = {
        ...exploreBase,
        battleRewardMode: true,
        pendingBattleReward: {
          encounterId: 'enc_r150_r5',
          source: 'elite',
          relicIds: [CONTENT_PACK.relics[0]!.id],
        },
      };
      const gameoverBase: RunState = { ...exploreBase, phase: 'gameover', battle: null };

      const cases: readonly {
        readonly label: string;
        readonly base: RunState;
        readonly input: Input;
      }[] = [
        { label: 'switch_active', base: exploreBase, input: { type: 'switch_active', memberIndex: 1 } },
        { label: 'null input', base: exploreBase, input: null as unknown as Input },
        { label: 'choose_reward skip', base: rewardBase, input: { type: 'choose_reward', optionIndex: -1 } },
        { label: 'gameover wait', base: gameoverBase, input: { type: 'wait' } },
      ];

      for (const tc of cases) {
        // Both floor & maxFloors as accessors -> floor=1, maxFloors=1, 0 getter reads, deterministic hash
        const both = attachAccessors(tc.base);
        const r1 = step(both.state, tc.input, CONTENT_PACK);
        const r2 = step(both.state, tc.input, CONTENT_PACK);
        expect(both.getReads(), `${tc.label}: 0 getter reads`).toBe(0);
        expect('floor' in r1, `${tc.label}: floor key present`).toBe(true);
        expect('maxFloors' in r1, `${tc.label}: maxFloors key present`).toBe(true);
        expect(r1.floor, `${tc.label}: floor safe int`).toBe(1);
        expect(r1.maxFloors, `${tc.label}: maxFloors safe int`).toBe(1);
        expect(Object.getOwnPropertyDescriptor(r1, 'floor')?.value).toBe(1);
        expect(Object.getOwnPropertyDescriptor(r1, 'maxFloors')?.value).toBe(1);
        expect(stateHash(r1)).toBe(stateHash(r2));

        // Data floor=3 + accessor maxFloors -> floor=3, maxFloors=3, 0 getter reads
        const maxOnly = attachAccessors(tc.base, 3);
        const m1 = step(maxOnly.state, tc.input, CONTENT_PACK);
        expect(maxOnly.getReads(), `${tc.label} maxOnly: 0 getter reads`).toBe(0);
        expect(m1.floor, `${tc.label} maxOnly: floor preserved`).toBe(3);
        expect(m1.maxFloors, `${tc.label} maxOnly: maxFloors >= floor`).toBe(3);
        expect(() => stateHash(m1)).not.toThrow();
      }

      // Direct combat & statuses clone helpers preserve safe floor & maxFloors instead of dropping them
      const battleBase = makeOneHitEliteTrialBattleState(descendToFloor(exploreBase, 3));
      const battleBoth = attachAccessors({
        ...battleBase,
        battle: {
          ...battleBase.battle!,
          enemies: [null as unknown as CreatureInstance, battleBase.battle!.enemies[0]!],
        },
      });
      const san = sanitizeBattleEnemiesState(battleBoth.state, 1, true);
      expect(battleBoth.getReads()).toBe(0);
      expect('floor' in san.state && san.state.floor === 1).toBe(true);
      expect('maxFloors' in san.state && san.state.maxFloors === 1).toBe(true);
      expect(() => stateHash(san.state)).not.toThrow();

      const battleSwitchBoth = attachAccessors({
        ...battleBase,
        party: {
          ...battleBase.party,
          activeIndex: 0,
          members: [{ ...battleBase.party.members[0]!, hp: 0 }, battleBase.party.members[1]!],
        },
      });
      const sw = handleBattleSwitch(battleSwitchBoth.state, 1, battleBase.tick + 1, CONTENT_PACK);
      expect(battleSwitchBoth.getReads()).toBe(0);
      expect('floor' in sw && sw.floor === 1).toBe(true);
      expect('maxFloors' in sw && sw.maxFloors === 1).toBe(true);
      expect(() => stateHash(sw)).not.toThrow();
    });

    it('[R5-P1-3] compactRelicListSafe continues past a throwing element getter at index 0 and preserves valid relics at subsequent indices', () => {
      const validRelic: RelicInstance = {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      };
      const hostileRelics: RelicInstance[] = [validRelic, validRelic];
      Object.defineProperty(hostileRelics, 0, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom relics[0] getter');
        },
      });

      const direct = compactRelicListSafe(hostileRelics);
      expect(direct).toHaveLength(1);
      expect(direct[0]?.id).toBe(validRelic.id);

      const s0 = createDefaultUnthemedRun(15047);
      const next = step({ ...s0, relics: hostileRelics }, { type: 'wait' }, CONTENT_PACK);
      expect(next.relics).toHaveLength(1);
      expect(next.relics[0]?.id).toBe(validRelic.id);
      expect(() => stateHash(next)).not.toThrow();
    });

    it('[R5-P2-1] breaks party/members aliasing on in-place null/undefined slot mutation of sim-returned s1', () => {
      const s1 = step(createDefaultUnthemedRun(15048), { type: 'wait' }, CONTENT_PACK);
      (s1.party.members as unknown as (CreatureInstance | null)[])[0] = null;
      const s2 = step(s1, { type: 'wait' }, CONTENT_PACK);
      expect(s2.party).not.toBe(s1.party);
      expect(s2.party.members).not.toBe(s1.party.members);
      expect(() => stateHash(s2)).not.toThrow();

      const s3 = step(createDefaultUnthemedRun(15049), { type: 'wait' }, CONTENT_PACK);
      (s3.party.members as unknown as (CreatureInstance | undefined)[])[0] = undefined;
      const s4 = step(s3, { type: 'wait' }, CONTENT_PACK);
      expect(s4.party).not.toBe(s3.party);
      expect(s4.party.members).not.toBe(s3.party.members);
      expect(() => stateHash(s4)).not.toThrow();
    });

    it('[R5-P2-2] normalizes in-place negative-zero powerScaleBp (-0 -> +0) on sim-returned creature without reusing mutated reference', () => {
      const s1 = step(createDefaultUnthemedRun(15050), { type: 'wait' }, CONTENT_PACK);
      (s1.party.members[0] as unknown as { powerScaleBp: number }).powerScaleBp = -0;
      const s2 = step(s1, { type: 'wait' }, CONTENT_PACK);
      expect(s2.party.members[0]).not.toBe(s1.party.members[0]);
      expect(Object.is(s2.party.members[0]?.powerScaleBp, 0)).toBe(true);
      expect(Object.is(s2.party.members[0]?.powerScaleBp, -0)).toBe(false);
      expect(() => stateHash(s2)).not.toThrow();
    });
  });
});
