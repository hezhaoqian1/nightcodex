import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildEnemyIntents,
  createInitialBattleState,
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
  resolveBossVictoryRewards,
  resolveEliteTrialVictoryRewards,
  selectEnemySkill,
} from '../src/sim/battle/combat';
import {
  STATUS_CORRODE,
  STATUS_EMBER,
  addStatusStacks,
  applyCorrodeEndOfTurn,
  compactSparseEnemies,
  compactSparseParty,
  hasMalformedNonNullCreature,
  hasMalformedPartyMember,
  sanitizeNonNullCreaturesInPlace,
  setStatusStacks,
} from '../src/sim/battle/statuses';
import {
  applyCourtyardHearthVisibility,
  applyPatrolLanternVisibility,
  applySteleBrazierVisibility,
} from '../src/sim/dungeon';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type BossBattleState,
  type CodexSnapshot,
  type ContentPack,
  type CourtyardHearthNode,
  type CreatureInstance,
  type DungeonFloor,
  type FloorThemeRuntimeState,
  type PatrolLanternNode,
  type RelicDef,
  type RunState,
  type SimEvent,
  type SteleBrazierNode,
} from '../src/sim/index';

const STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const SHADOW_COMPASS_RELIC: RelicDef = CONTENT_PACK.relics.find(
  (r) => r.id === 'relic_shadow_compass',
)!;
const OATH_SNARE_BASE: RelicDef = CONTENT_PACK.relics.find(
  (r) => r.id === 'relic_oath_snare',
)!;
const OATH_SNARE_BOSS_ELIGIBLE: RelicDef = {
  ...OATH_SNARE_BASE,
  rarity: 'rare',
};

const PLUS_VISION_CONTENT: ContentPack = {
  ...CONTENT_PACK,
  relics: [SHADOW_COMPASS_RELIC],
};

const MINUS_VISION_BOSS_CONTENT: ContentPack = {
  ...CONTENT_PACK,
  relics: [OATH_SNARE_BOSS_ELIGIBLE],
};

const MINUS_VISION_ELITE_CONTENT: ContentPack = {
  ...CONTENT_PACK,
  relics: [OATH_SNARE_BASE],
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

function findDistantWalkableTile(
  dungeon: DungeonFloor,
  minChebyshevDist: number,
): { readonly x: number; readonly y: number; readonly idx: number } {
  const { width, height, tiles, playerPos, secretRooms } = dungeon;
  const isInsideSecretChamber = (x: number, y: number): boolean => {
    if (!Array.isArray(secretRooms)) return false;
    for (const sr of secretRooms) {
      if (sr == null) continue;
      if (sr.pos != null && sr.pos.x === x && sr.pos.y === y) return true;
      if (Array.isArray(sr.chamberTiles)) {
        for (const pt of sr.chamberTiles) {
          if (pt != null && pt.x === x && pt.y === y) return true;
        }
      }
    }
    return false;
  };
  let best: { readonly x: number; readonly y: number; readonly idx: number; readonly dist: number } | null = null;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const t = tiles[idx];
      if (t !== 'floor' && t !== 'corridor' && t !== 'stairs_down') {
        continue;
      }
      if (isInsideSecretChamber(x, y)) {
        continue;
      }
      const dist = Math.max(Math.abs(x - playerPos.x), Math.abs(y - playerPos.y));
      if (dist >= minChebyshevDist && (best === null || dist > best.dist)) {
        best = { x, y, idx, dist };
      }
    }
  }
  if (best === null) {
    throw new Error(`No walkable tile at Chebyshev distance >= ${minChebyshevDist}`);
  }
  return { x: best.x, y: best.y, idx: best.idx };
}

function makeOneHitBossBattleState(floorState: RunState): RunState {
  const enc = floorState.dungeon.encounters[0]!;
  const bossUid = `boss_r155_f${floorState.floor}`;
  const lead = floorState.party.members[0]!;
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
    level: floorState.floor,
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
    ...floorState,
    phase: 'battle',
    relics: [],
    battleRewardMode: false,
    floorThemeMode: true,
    party: {
      ...floorState.party,
      members: [strongLead, ...floorState.party.members.slice(1)],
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

function makeOneHitEliteTrialBattleState(floorState: RunState): RunState {
  const trial = floorState.dungeon.eliteTrials?.[0];
  const trialId = trial?.id ?? `trial_r155_f${floorState.floor}`;
  const enc = floorState.dungeon.encounters[0]!;
  const enemyUid = `elite_r155_f${floorState.floor}`;
  const lead = floorState.party.members[0]!;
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
    level: floorState.floor,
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
    ...floorState,
    phase: 'battle',
    relics: [],
    battleRewardMode: false,
    floorThemeMode: true,
    party: {
      ...floorState.party,
      members: [strongLead, ...floorState.party.members.slice(1)],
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
} {
  const backing = new Array<T>(length);
  for (const [idxStr, val] of Object.entries(seeded)) {
    backing[Number(idxStr)] = val;
  }
  let overCapReads = 0;
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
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
  };
}

describe('[R154-1][P1] & [R152-3/4][P1] Combat FOW Preservation & Core Sim Hardening', () => {
  it('preserves strict simApi public exports', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  describe('1. [R154-1][P1] 2F stele_mist lit Stele Brazier visibility preserved on Boss & Elite Trial vision relic rewards', () => {
    it('preserves lit 2F Stele Brazier visibility outside personal vision radius after Boss victory (+2 shadow compass & -1 oath snare)', () => {
      const f2Base = descendToFloor(createThemedRun(15501), 2);
      expect(f2Base.floorTheme?.ruleId).toBe('stele_mist');
      // Place a lit brazier far beyond even expanded personal vision radius (5 + 2 = 7)
      const farTile = findDistantWalkableTile(f2Base.dungeon, 10);
      const litBrazier: SteleBrazierNode = {
        id: 'brazier_r155_far_lit',
        pos: { x: farTile.x, y: farTile.y },
        roomId: 1,
        state: 'lit',
        turnsRemaining: 12,
        lightRadius: 4,
        alertRadius: 6,
      };
      const floorTheme: FloorThemeRuntimeState = {
        ruleId: 'stele_mist',
        turn: 3,
        steleBraziers: [litBrazier],
      };
      const litDungeon = applySteleBrazierVisibility(f2Base.dungeon, [litBrazier]);
      expect(litDungeon.visible[farTile.idx]).toBe(true);

      const bossBase = makeOneHitBossBattleState({
        ...f2Base,
        dungeon: litDungeon,
        floorTheme,
      });

      for (const tc of [
        { label: '+2 relic_shadow_compass', content: PLUS_VISION_CONTENT, expectedRadius: 7 },
        { label: '-1 relic_oath_snare', content: MINUS_VISION_BOSS_CONTENT, expectedRadius: 4 },
      ]) {
        const directRes = resolveBossVictoryRewards({
          bossState: bossBase.battle!.bossState!,
          party: bossBase.party,
          relics: [],
          rngState: bossBase.rngState,
          floor: bossBase.floor,
          maxFloors: bossBase.maxFloors,
          floorHostility: bossBase.floorHostility,
          bossPacted: false,
          standardHealAmount: 0,
          events: [],
          content: tc.content,
          dungeon: litDungeon,
          floorThemeMode: true,
          floorTheme,
          battleRewardMode: false,
          altarMode: false,
          relicSynergyMode: false,
        });
        expect(directRes.dungeon.visionRadius, tc.label).toBe(tc.expectedRadius);
        const expectedDungeon = applySteleBrazierVisibility(
          { ...litDungeon, visionRadius: tc.expectedRadius },
          [litBrazier],
        );
        expect(directRes.dungeon.visible[farTile.idx], `${tc.label} direct far brazier visible`).toBe(true);
        expect(directRes.dungeon.visible, `${tc.label} direct exact parity`).toEqual(expectedDungeon.visible);

        const afterStep = step(bossBase, { type: 'use_skill', skillIndex: 0 }, tc.content);
        expect(afterStep.phase, `${tc.label} step phase`).toBe('explore');
        expect(afterStep.dungeon.visionRadius, `${tc.label} step radius`).toBe(tc.expectedRadius);
        expect(afterStep.dungeon.visible[farTile.idx], `${tc.label} step far brazier visible`).toBe(true);
        expect(afterStep.dungeon.visible, `${tc.label} step exact parity`).toEqual(expectedDungeon.visible);
        expect(() => stateHash(afterStep)).not.toThrow();
      }
    });

    it('preserves lit 2F Stele Brazier visibility outside personal vision radius after Elite Trial victory (+2 shadow compass & -1 oath snare)', () => {
      const f2Base = descendToFloor(createThemedRun(15502), 2);
      expect(f2Base.floorTheme?.ruleId).toBe('stele_mist');
      const farTile = findDistantWalkableTile(f2Base.dungeon, 10);
      const litBrazier: SteleBrazierNode = {
        id: 'brazier_r155_elite_lit',
        pos: { x: farTile.x, y: farTile.y },
        roomId: 2,
        state: 'lit',
        turnsRemaining: 10,
        lightRadius: 4,
        alertRadius: 6,
      };
      const floorTheme: FloorThemeRuntimeState = {
        ruleId: 'stele_mist',
        turn: 2,
        steleBraziers: [litBrazier],
      };
      const litDungeon = applySteleBrazierVisibility(f2Base.dungeon, [litBrazier]);
      expect(litDungeon.visible[farTile.idx]).toBe(true);

      const eliteBase = makeOneHitEliteTrialBattleState({
        ...f2Base,
        dungeon: litDungeon,
        floorTheme,
      });

      for (const tc of [
        { label: '+2 relic_shadow_compass', content: PLUS_VISION_CONTENT, expectedRadius: 7 },
        { label: '-1 relic_oath_snare', content: MINUS_VISION_ELITE_CONTENT, expectedRadius: 4 },
      ]) {
        const directRes = resolveEliteTrialVictoryRewards({
          battle: eliteBase.battle!,
          seed: eliteBase.seed,
          floor: eliteBase.floor,
          floorHostility: eliteBase.floorHostility,
          dungeon: litDungeon,
          party: eliteBase.party,
          relics: [],
          events: [],
          content: tc.content,
          floorThemeMode: true,
          floorTheme,
          battleRewardMode: false,
          altarMode: false,
        });
        expect(directRes.dungeon.visionRadius, tc.label).toBe(tc.expectedRadius);
        const expectedDungeon = applySteleBrazierVisibility(
          { ...litDungeon, visionRadius: tc.expectedRadius },
          [litBrazier],
        );
        expect(directRes.dungeon.visible[farTile.idx], `${tc.label} direct far brazier visible`).toBe(true);
        expect(directRes.dungeon.visible, `${tc.label} direct exact parity`).toEqual(expectedDungeon.visible);

        const afterStep = step(eliteBase, { type: 'use_skill', skillIndex: 0 }, tc.content);
        expect(afterStep.phase, `${tc.label} step phase`).toBe('explore');
        expect(afterStep.dungeon.visionRadius, `${tc.label} step radius`).toBe(tc.expectedRadius);
        expect(afterStep.dungeon.visible[farTile.idx], `${tc.label} step far brazier visible`).toBe(true);
        expect(afterStep.dungeon.visible, `${tc.label} step exact parity`).toEqual(expectedDungeon.visible);
        expect(() => stateHash(afterStep)).not.toThrow();
      }
    });
  });

  describe('2. [R154-1][P1] 1F standard_lantern kindled & ember Courtyard Hearth visibility preserved on Boss & Elite Trial vision relic rewards', () => {
    it('preserves kindled and ember 1F Courtyard Hearth visibility outside personal vision radius after Boss & Elite Trial victories', () => {
      const f1Base = createThemedRun(15503);
      expect(f1Base.floor).toBe(1);
      expect(f1Base.floorTheme?.ruleId).toBe('standard_lantern');
      // 1F baseVisionRadius=7, with +2 shadow compass -> 9; pick tile at dist >= 12
      const farTile = findDistantWalkableTile(f1Base.dungeon, 12);

      for (const hearthState of ['kindled', 'embers'] as const) {
        const hearth: CourtyardHearthNode = {
          id: `hearth_r155_${hearthState}`,
          pos: { x: farTile.x, y: farTile.y },
          roomId: 1,
          state: hearthState,
          turnsRemaining: hearthState === 'kindled' ? 8 : 0,
          kindledRadius: 4,
          emberRadius: 2,
        };
        const floorTheme: FloorThemeRuntimeState = {
          ruleId: 'standard_lantern',
          turn: 4,
          courtyardHearths: [hearth],
        };
        const litDungeon = applyCourtyardHearthVisibility(f1Base.dungeon, [hearth]);
        expect(litDungeon.visible[farTile.idx], `${hearthState} initially visible`).toBe(true);

        const bossBase = makeOneHitBossBattleState({
          ...f1Base,
          dungeon: litDungeon,
          floorTheme,
        });
        const eliteBase = makeOneHitEliteTrialBattleState({
          ...f1Base,
          dungeon: litDungeon,
          floorTheme,
        });

        // Boss victory (+2 & -1)
        for (const tc of [
          { label: `boss ${hearthState} +2`, content: PLUS_VISION_CONTENT, expectedRadius: 9 },
          { label: `boss ${hearthState} -1`, content: MINUS_VISION_BOSS_CONTENT, expectedRadius: 6 },
        ]) {
          const expectedDungeon = applyCourtyardHearthVisibility(
            { ...litDungeon, visionRadius: tc.expectedRadius },
            [hearth],
          );
          const directBoss = resolveBossVictoryRewards({
            bossState: bossBase.battle!.bossState!,
            party: bossBase.party,
            relics: [],
            rngState: bossBase.rngState,
            floor: bossBase.floor,
            maxFloors: bossBase.maxFloors,
            floorHostility: bossBase.floorHostility,
            bossPacted: false,
            standardHealAmount: 0,
            events: [],
            content: tc.content,
            dungeon: litDungeon,
            floorThemeMode: true,
            floorTheme,
            battleRewardMode: false,
            altarMode: false,
            relicSynergyMode: false,
          });
          expect(directBoss.dungeon.visionRadius, tc.label).toBe(tc.expectedRadius);
          expect(directBoss.dungeon.visible[farTile.idx], `${tc.label} direct visible`).toBe(true);
          expect(directBoss.dungeon.visible, `${tc.label} direct parity`).toEqual(expectedDungeon.visible);

          const stepBoss = step(bossBase, { type: 'use_skill', skillIndex: 0 }, tc.content);
          expect(stepBoss.dungeon.visible[farTile.idx], `${tc.label} step visible`).toBe(true);
          expect(stepBoss.dungeon.visible, `${tc.label} step parity`).toEqual(expectedDungeon.visible);
          expect(() => stateHash(stepBoss)).not.toThrow();
        }

        // Elite Trial victory (+2 & -1)
        for (const tc of [
          { label: `elite ${hearthState} +2`, content: PLUS_VISION_CONTENT, expectedRadius: 9 },
          { label: `elite ${hearthState} -1`, content: MINUS_VISION_ELITE_CONTENT, expectedRadius: 6 },
        ]) {
          const expectedDungeon = applyCourtyardHearthVisibility(
            { ...litDungeon, visionRadius: tc.expectedRadius },
            [hearth],
          );
          const directElite = resolveEliteTrialVictoryRewards({
            battle: eliteBase.battle!,
            seed: eliteBase.seed,
            floor: eliteBase.floor,
            floorHostility: eliteBase.floorHostility,
            dungeon: litDungeon,
            party: eliteBase.party,
            relics: [],
            events: [],
            content: tc.content,
            floorThemeMode: true,
            floorTheme,
            battleRewardMode: false,
            altarMode: false,
          });
          expect(directElite.dungeon.visionRadius, tc.label).toBe(tc.expectedRadius);
          expect(directElite.dungeon.visible[farTile.idx], `${tc.label} direct visible`).toBe(true);
          expect(directElite.dungeon.visible, `${tc.label} direct parity`).toEqual(expectedDungeon.visible);

          const stepElite = step(eliteBase, { type: 'use_skill', skillIndex: 0 }, tc.content);
          expect(stepElite.dungeon.visible[farTile.idx], `${tc.label} step visible`).toBe(true);
          expect(stepElite.dungeon.visible, `${tc.label} step parity`).toEqual(expectedDungeon.visible);
          expect(() => stateHash(stepElite)).not.toThrow();
        }
      }
    });
  });

  describe('3. [R154-1][P1] 3F patrol_lantern still preserves Patrol Lantern visibility', () => {
    it('preserves 3F Patrol Lantern visibility outside personal vision radius after Boss & Elite Trial victories', () => {
      const f3Base = descendToFloor(createThemedRun(15504), 3);
      expect(f3Base.floorTheme?.ruleId).toBe('patrol_lantern');
      const farTile = findDistantWalkableTile(f3Base.dungeon, 12);
      const farLantern: PatrolLanternNode = {
        id: 'lantern_r155_far',
        route: [{ x: farTile.x, y: farTile.y }],
        routeIndex: 0,
        lightRadius: 3,
      };
      const floorTheme: FloorThemeRuntimeState = {
        ruleId: 'patrol_lantern',
        turn: 1,
        patrolLanterns: [farLantern],
      };
      const litDungeon = applyPatrolLanternVisibility(f3Base.dungeon, [farLantern]);
      expect(litDungeon.visible[farTile.idx]).toBe(true);

      const expectedPlus = applyPatrolLanternVisibility(
        { ...litDungeon, visionRadius: 9 },
        [farLantern],
      );
      const bossBase = makeOneHitBossBattleState({ ...f3Base, dungeon: litDungeon, floorTheme });
      const eliteBase = makeOneHitEliteTrialBattleState({ ...f3Base, dungeon: litDungeon, floorTheme });

      const afterBoss = step(bossBase, { type: 'use_skill', skillIndex: 0 }, PLUS_VISION_CONTENT);
      expect(afterBoss.dungeon.visionRadius).toBe(9);
      expect(afterBoss.dungeon.visible[farTile.idx]).toBe(true);
      expect(afterBoss.dungeon.visible).toEqual(expectedPlus.visible);

      const afterElite = step(eliteBase, { type: 'use_skill', skillIndex: 0 }, PLUS_VISION_CONTENT);
      expect(afterElite.dungeon.visionRadius).toBe(9);
      expect(afterElite.dungeon.visible[farTile.idx]).toBe(true);
      expect(afterElite.dungeon.visible).toEqual(expectedPlus.visible);
    });
  });

  describe('4. [R154-1][P1] Hostile params.floorTheme / steleBraziers / courtyardHearths / patrolLanterns fail closed with 0 throws', () => {
    it('handles throwing params.floorTheme getter, revoked Proxies, throwing ruleId/array getters, flipping getters, and sparse 1e7 arrays', () => {
      const f2Base = descendToFloor(createThemedRun(15505), 2);
      const f1Base = createThemedRun(15506);
      const bossF2 = makeOneHitBossBattleState(f2Base);
      const eliteF2 = makeOneHitEliteTrialBattleState(f2Base);
      const bossF1 = makeOneHitBossBattleState(f1Base);
      const eliteF1 = makeOneHitEliteTrialBattleState(f1Base);

      // 4a. Throwing getter directly on params.floorTheme itself!
      const bossParamsWithThrowingFloorTheme = {
        bossState: bossF2.battle!.bossState!,
        party: bossF2.party,
        relics: [] as const,
        rngState: bossF2.rngState,
        floor: bossF2.floor,
        maxFloors: bossF2.maxFloors,
        floorHostility: bossF2.floorHostility,
        bossPacted: false,
        standardHealAmount: 0,
        events: [] as SimEvent[],
        content: PLUS_VISION_CONTENT,
        dungeon: bossF2.dungeon,
        floorThemeMode: true,
        battleRewardMode: false,
        altarMode: false,
        relicSynergyMode: false,
      };
      Object.defineProperty(bossParamsWithThrowingFloorTheme, 'floorTheme', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom params.floorTheme getter');
        },
      });
      expect(() =>
        resolveBossVictoryRewards(
          bossParamsWithThrowingFloorTheme as Parameters<typeof resolveBossVictoryRewards>[0],
        ),
      ).not.toThrow();

      const eliteParamsWithThrowingFloorTheme = {
        battle: eliteF2.battle!,
        seed: eliteF2.seed,
        floor: eliteF2.floor,
        floorHostility: eliteF2.floorHostility,
        dungeon: eliteF2.dungeon,
        party: eliteF2.party,
        relics: [] as const,
        events: [] as SimEvent[],
        content: PLUS_VISION_CONTENT,
        floorThemeMode: true,
        battleRewardMode: false,
        altarMode: false,
      };
      Object.defineProperty(eliteParamsWithThrowingFloorTheme, 'floorTheme', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom elite params.floorTheme getter');
        },
      });
      expect(() =>
        resolveEliteTrialVictoryRewards(
          eliteParamsWithThrowingFloorTheme as Parameters<typeof resolveEliteTrialVictoryRewards>[0],
        ),
      ).not.toThrow();

      // 4b. Revoked Proxy & throwing getters on steleBraziers & courtyardHearths
      const revBraziers = Proxy.revocable<SteleBrazierNode[]>([], {});
      revBraziers.revoke();
      const revHearths = Proxy.revocable<CourtyardHearthNode[]>([], {});
      revHearths.revoke();
      const revTheme = Proxy.revocable<FloorThemeRuntimeState>(
        { ruleId: 'stele_mist', turn: 0 },
        {},
      );
      revTheme.revoke();

      const throwingBraziersTheme: FloorThemeRuntimeState = { ruleId: 'stele_mist', turn: 0 };
      Object.defineProperty(throwingBraziersTheme, 'steleBraziers', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom steleBraziers getter');
        },
      });

      const throwingHearthsTheme: FloorThemeRuntimeState = { ruleId: 'standard_lantern', turn: 0 };
      Object.defineProperty(throwingHearthsTheme, 'courtyardHearths', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom courtyardHearths getter');
        },
      });

      const throwingRuleTheme = {} as FloorThemeRuntimeState;
      Object.defineProperty(throwingRuleTheme, 'ruleId', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom ruleId getter');
        },
      });

      const sparseBraziers = makeTrackedSparseArray<SteleBrazierNode>(10_000_000, 64, {});
      const sparseHearths = makeTrackedSparseArray<CourtyardHearthNode>(10_000_000, 64, {});

      const hostileF2Themes: readonly FloorThemeRuntimeState[] = [
        revTheme.proxy,
        throwingRuleTheme,
        throwingBraziersTheme,
        { ruleId: 'stele_mist', turn: 0, steleBraziers: revBraziers.proxy },
        { ruleId: 'stele_mist', turn: 0, steleBraziers: sparseBraziers.array },
      ];
      for (const theme of hostileF2Themes) {
        expect(() =>
          resolveBossVictoryRewards({
            bossState: bossF2.battle!.bossState!,
            party: bossF2.party,
            relics: [],
            rngState: bossF2.rngState,
            floor: bossF2.floor,
            maxFloors: bossF2.maxFloors,
            floorHostility: bossF2.floorHostility,
            bossPacted: false,
            standardHealAmount: 0,
            events: [],
            content: PLUS_VISION_CONTENT,
            dungeon: bossF2.dungeon,
            floorThemeMode: true,
            floorTheme: theme,
            battleRewardMode: false,
            altarMode: false,
            relicSynergyMode: false,
          }),
        ).not.toThrow();
        expect(() =>
          resolveEliteTrialVictoryRewards({
            battle: eliteF2.battle!,
            seed: eliteF2.seed,
            floor: eliteF2.floor,
            floorHostility: eliteF2.floorHostility,
            dungeon: eliteF2.dungeon,
            party: eliteF2.party,
            relics: [],
            events: [],
            content: PLUS_VISION_CONTENT,
            floorThemeMode: true,
            floorTheme: theme,
            battleRewardMode: false,
            altarMode: false,
          }),
        ).not.toThrow();
      }
      expect(sparseBraziers.getOverCapReads()).toBe(0);

      const hostileF1Themes: readonly FloorThemeRuntimeState[] = [
        revTheme.proxy,
        throwingRuleTheme,
        throwingHearthsTheme,
        { ruleId: 'standard_lantern', turn: 0, courtyardHearths: revHearths.proxy },
        { ruleId: 'standard_lantern', turn: 0, courtyardHearths: sparseHearths.array },
      ];
      for (const theme of hostileF1Themes) {
        expect(() =>
          resolveBossVictoryRewards({
            bossState: bossF1.battle!.bossState!,
            party: bossF1.party,
            relics: [],
            rngState: bossF1.rngState,
            floor: bossF1.floor,
            maxFloors: bossF1.maxFloors,
            floorHostility: bossF1.floorHostility,
            bossPacted: false,
            standardHealAmount: 0,
            events: [],
            content: PLUS_VISION_CONTENT,
            dungeon: bossF1.dungeon,
            floorThemeMode: true,
            floorTheme: theme,
            battleRewardMode: false,
            altarMode: false,
            relicSynergyMode: false,
          }),
        ).not.toThrow();
        expect(() =>
          resolveEliteTrialVictoryRewards({
            battle: eliteF1.battle!,
            seed: eliteF1.seed,
            floor: eliteF1.floor,
            floorHostility: eliteF1.floorHostility,
            dungeon: eliteF1.dungeon,
            party: eliteF1.party,
            relics: [],
            events: [],
            content: PLUS_VISION_CONTENT,
            floorThemeMode: true,
            floorTheme: theme,
            battleRewardMode: false,
            altarMode: false,
          }),
        ).not.toThrow();
      }
      expect(sparseHearths.getOverCapReads()).toBe(0);

      // 4c. Single-read flipping getters on steleBraziers & courtyardHearths + skipping throwing sibling node
      const farF2 = findDistantWalkableTile(f2Base.dungeon, 10);
      const validBrazier: SteleBrazierNode = {
        id: 'brazier_r155_flip',
        pos: { x: farF2.x, y: farF2.y },
        roomId: 1,
        state: 'lit',
        turnsRemaining: 8,
        lightRadius: 4,
        alertRadius: 6,
      };
      const throwingBrazier = { id: 'bad_brazier' } as unknown as SteleBrazierNode;
      Object.defineProperty(throwingBrazier, 'pos', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom brazier.pos');
        },
      });
      let brazierReads = 0;
      const flipBrazierTheme = { ruleId: 'stele_mist', turn: 1 } as FloorThemeRuntimeState;
      Object.defineProperty(flipBrazierTheme, 'steleBraziers', {
        enumerable: true,
        configurable: true,
        get() {
          brazierReads += 1;
          if (brazierReads === 1) return [throwingBrazier, validBrazier];
          throw new Error('second read of steleBraziers must never occur');
        },
      });
      const flipBrazierRes = resolveBossVictoryRewards({
        bossState: bossF2.battle!.bossState!,
        party: bossF2.party,
        relics: [],
        rngState: bossF2.rngState,
        floor: bossF2.floor,
        maxFloors: bossF2.maxFloors,
        floorHostility: bossF2.floorHostility,
        bossPacted: false,
        standardHealAmount: 0,
        events: [],
        content: PLUS_VISION_CONTENT,
        dungeon: f2Base.dungeon,
        floorThemeMode: true,
        floorTheme: flipBrazierTheme,
        battleRewardMode: false,
        altarMode: false,
        relicSynergyMode: false,
      });
      expect(brazierReads).toBe(1);
      expect(flipBrazierRes.dungeon.visible[farF2.idx]).toBe(true);

      const farF1 = findDistantWalkableTile(f1Base.dungeon, 12);
      const validHearth: CourtyardHearthNode = {
        id: 'hearth_r155_flip',
        pos: { x: farF1.x, y: farF1.y },
        roomId: 1,
        state: 'kindled',
        turnsRemaining: 8,
        kindledRadius: 4,
        emberRadius: 2,
      };
      const revHearthNode = Proxy.revocable<CourtyardHearthNode>(validHearth, {});
      revHearthNode.revoke();
      let hearthReads = 0;
      const flipHearthTheme = { ruleId: 'standard_lantern', turn: 1 } as FloorThemeRuntimeState;
      Object.defineProperty(flipHearthTheme, 'courtyardHearths', {
        enumerable: true,
        configurable: true,
        get() {
          hearthReads += 1;
          if (hearthReads === 1) return [revHearthNode.proxy, validHearth];
          throw new Error('second read of courtyardHearths must never occur');
        },
      });
      const flipHearthRes = resolveEliteTrialVictoryRewards({
        battle: eliteF1.battle!,
        seed: eliteF1.seed,
        floor: eliteF1.floor,
        floorHostility: eliteF1.floorHostility,
        dungeon: f1Base.dungeon,
        party: eliteF1.party,
        relics: [],
        events: [],
        content: PLUS_VISION_CONTENT,
        floorThemeMode: true,
        floorTheme: flipHearthTheme,
        battleRewardMode: false,
        altarMode: false,
      });
      expect(hearthReads).toBe(1);
      expect(flipHearthRes.dungeon.visible[farF1.idx]).toBe(true);
    });
  });

  describe('5. [R152-3/4][P1] & [R154-6] statuses.ts & combat.ts remaining hardening', () => {
    it('flags fractional hp/maxHp/atk/def/spd/charge in isWellFormedCreature (hasMalformedPartyMember) and repairs to pure integers', () => {
      const run = createThemedRun(15510);
      const clean = run.party.members[0]!;

      // Clean integer creature keeps zero-allocation fast path
      expect(hasMalformedPartyMember([clean])).toBe(false);
      expect(hasMalformedNonNullCreature([clean])).toBe(false);
      expect(sanitizeNonNullCreaturesInPlace(run.party.members)).toBe(run.party.members);

      const fractionalCases: readonly { readonly label: string; readonly patch: Partial<CreatureInstance> }[] = [
        { label: 'fractional hp', patch: { hp: 10.5 } },
        { label: 'fractional maxHp', patch: { maxHp: 40.7 } },
        { label: 'fractional atk', patch: { atk: 12.4 } },
        { label: 'fractional def', patch: { def: 6.9 } },
        { label: 'fractional spd', patch: { spd: 9.2 } },
        { label: 'fractional charge', patch: { charge: 1.5 } },
        { label: 'fractional maxCharge', patch: { maxCharge: 4.5 } },
        { label: 'fractional level', patch: { level: 2.5 } },
        { label: 'fractional weakness', patch: { weakness: 1.5 } },
        { label: 'fractional hostility', patch: { hostility: 15.5 } },
      ];

      for (const tc of fractionalCases) {
        const bad: CreatureInstance = { ...clean, ...tc.patch };
        expect(hasMalformedPartyMember([bad]), `${tc.label}: hasMalformedPartyMember`).toBe(true);
        expect(hasMalformedNonNullCreature([bad]), `${tc.label}: hasMalformedNonNullCreature`).toBe(true);

        const repaired = sanitizeNonNullCreaturesInPlace([bad])[0]!;
        expect(Number.isInteger(repaired.hp), `${tc.label}: repaired hp int`).toBe(true);
        expect(Number.isInteger(repaired.maxHp), `${tc.label}: repaired maxHp int`).toBe(true);
        expect(Number.isInteger(repaired.atk), `${tc.label}: repaired atk int`).toBe(true);
        expect(Number.isInteger(repaired.def), `${tc.label}: repaired def int`).toBe(true);
        expect(Number.isInteger(repaired.spd), `${tc.label}: repaired spd int`).toBe(true);
        expect(Number.isInteger(repaired.charge), `${tc.label}: repaired charge int`).toBe(true);
        expect(Number.isInteger(repaired.maxCharge), `${tc.label}: repaired maxCharge int`).toBe(true);
        expect(Number.isInteger(repaired.level), `${tc.label}: repaired level int`).toBe(true);
        expect(Number.isInteger(repaired.weakness), `${tc.label}: repaired weakness int`).toBe(true);
        expect(Number.isInteger(repaired.hostility), `${tc.label}: repaired hostility int`).toBe(true);
        expect(hasMalformedPartyMember([repaired]), `${tc.label}: clean after repair`).toBe(false);
      }
    });

    it('applyCorrodeEndOfTurn floors/truncates fractional HP cleanly with zero float HP or float hpDamage leak', () => {
      const run = createThemedRun(15511);
      const base = run.party.members[0]!;
      const makeCorroded = (hp: number, shield = 0) =>
        addStatusStacks({ ...base, hp, maxHp: 60, shield }, STATUS_CORRODE, 2).updatedUnit;

      // 10.5 HP with 2 stacks enemy corrode (dot = 6) -> floors to 10, deals 6, resulting hp = 4 (int!)
      const mid = applyCorrodeEndOfTurn(makeCorroded(10.5, 0), 'enemy');
      expect(mid.hpDamage).toBe(6);
      expect(mid.updatedUnit.hp).toBe(4);
      expect(Number.isInteger(mid.updatedUnit.hp)).toBe(true);
      expect(mid.fainted).toBe(false);

      // 2.7 HP with 2 stacks enemy corrode (dot = 6) -> floors to 2, hpDamage = 2 (int!), hp = 0, fainted = true
      const lethal = applyCorrodeEndOfTurn(makeCorroded(2.7, 0), 'enemy');
      expect(lethal.hpDamage).toBe(2);
      expect(Number.isInteger(lethal.hpDamage)).toBe(true);
      expect(lethal.updatedUnit.hp).toBe(0);
      expect(lethal.fainted).toBe(true);

      // 10.5 HP with full shield absorption (shield = 10, dot = 6) -> hp still floors to integer 10 (no 10.5 leak!)
      const shielded = applyCorrodeEndOfTurn(makeCorroded(10.5, 10), 'enemy');
      expect(shielded.blockedByShield).toBe(6);
      expect(shielded.hpDamage).toBe(0);
      expect(shielded.updatedUnit.hp).toBe(10);
      expect(Number.isInteger(shielded.updatedUnit.hp)).toBe(true);

      // 0.7 sub-1 fractional HP -> floors to 0, no float hpDamage leak, hp = 0
      const subOne = applyCorrodeEndOfTurn(makeCorroded(0.7, 0), 'enemy');
      expect(subOne.hpDamage).toBe(0);
      expect(Number.isInteger(subOne.updatedUnit.hp)).toBe(true);
      expect(subOne.updatedUnit.hp).toBe(0);
      expect(subOne.fainted).toBe(false);

      // Sparse 20M statuses array & revoked statuses Proxy in applyCorrodeEndOfTurn -> 0 throws & < 5ms
      const sparseStatuses = makeTrackedSparseArray(20_000_000, 64, {
        0: { id: STATUS_CORRODE, stacks: 1, duration: 0 },
      });
      const t0 = performance.now();
      const sparseRes = applyCorrodeEndOfTurn(
        { ...base, hp: 30, shield: 0, statuses: sparseStatuses.array as CreatureInstance['statuses'] },
        'enemy',
      );
      expect(performance.now() - t0).toBeLessThan(10);
      expect(sparseStatuses.getOverCapReads()).toBe(0);
      expect(sparseRes.hpDamage).toBe(3);
      expect(sparseRes.updatedUnit.hp).toBe(27);

      const revStatuses = Proxy.revocable<CreatureInstance['statuses']>([], {});
      revStatuses.revoke();
      expect(() =>
        applyCorrodeEndOfTurn({ ...base, hp: 30, shield: 0, statuses: revStatuses.proxy }, 'enemy'),
      ).not.toThrow();
    });

    it('guards hasMalformedPartyMember, compactSparseParty, compactSparseEnemies against revoked Proxies, throwing getters, and 20M sparse arrays', () => {
      const run = createThemedRun(15512);
      const lead = run.party.members[0]!;

      const sparse20M = makeTrackedSparseArray<CreatureInstance>(20_000_000, 64, { 0: lead });
      const t0 = performance.now();
      expect(hasMalformedPartyMember(sparse20M.array)).toBe(true);
      expect(compactSparseParty(sparse20M.array, 0).members).toHaveLength(1);
      expect(compactSparseEnemies(sparse20M.array, 0).enemies).toHaveLength(1);
      expect(performance.now() - t0).toBeLessThan(10);
      expect(sparse20M.getOverCapReads()).toBe(0);

      const revArr = Proxy.revocable<CreatureInstance[]>([], {});
      revArr.revoke();
      expect(hasMalformedPartyMember(revArr.proxy)).toBe(true);
      expect(compactSparseParty(revArr.proxy, 0).members).toEqual([]);
      expect(compactSparseEnemies(revArr.proxy, 0).enemies).toEqual([]);

      const throwingHpCreature = { ...lead };
      Object.defineProperty(throwingHpCreature, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom creature.hp');
        },
      });
      expect(hasMalformedPartyMember([throwingHpCreature])).toBe(true);
      expect(compactSparseParty([throwingHpCreature, lead], 0).members).toHaveLength(1);
      expect(compactSparseEnemies([throwingHpCreature, lead], 0).enemies).toHaveLength(1);
    });

    it('hardens recordSpeciesPacted (via handleAttemptPact) against null codex.entries[id], non-iterable/throwing/revoked discoveredAffixes, and revoked codex Proxy', () => {
      const base = createThemedRun(15513);
      const enc = base.dungeon.encounters[0]!;
      const targetSpeciesId = 'corrode_moss';
      const targetEnemy: CreatureInstance = {
        uid: 'enemy_pact_r155',
        speciesId: targetSpeciesId,
        element: 'wood',
        clan: 'corrode',
        row: 'front',
        level: 1,
        hp: 10,
        maxHp: 40,
        shield: 0,
        atk: 4,
        def: 2,
        spd: 1,
        charge: 0,
        maxCharge: 4,
        weakness: 5,
        hostility: 0,
        skillIds: ['corrode_spores'],
        affixes: [],
        statuses: [],
      };
      const baseBattle: RunState = {
        ...base,
        phase: 'battle',
        party: {
          ...base.party,
          activeIndex: 0,
          members: [{ ...base.party.members[0]!, spd: 999 }],
        },
        battle: {
          encounterId: enc.id,
          turn: 1,
          awaitingAction: 'player',
          isBoss: false,
          enemies: [targetEnemy],
          pactTargetUid: targetEnemy.uid,
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyEnrageStacks: 0,
          enemyAdvantageHits: 0,
          enemyShieldBroken: false,
          enemyIntents: [
            {
              actorUid: targetEnemy.uid,
              skillId: 'corrode_spores',
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 2,
            },
          ],
          skillCooldowns: {},
          pactFactors: {
            weakness: 5,
            hostility: 0,
            sameClanCount: 1,
            chanceBp: 9500,
            bondCondition: null,
            conditionMet: true,
            breakdown: {
              baseBp: 2500,
              weaknessBp: 4000,
              sameClanBp: 800,
              hostilityPenaltyBp: 0,
            },
          },
        },
      };

      // Find an rngState whose pact roll succeeds on first attempt
      let winningState = baseBattle;
      for (let s = 1; s <= 50; s += 1) {
        const candidateRng: RunState['rngState'] = [s, s + 17, s + 31, s + 53];
        const probe = handleAttemptPact(
          { ...baseBattle, rngState: candidateRng },
          { type: 'attempt_pact', targetIndex: 0 },
          baseBattle.tick + 1,
          CONTENT_PACK,
        );
        if (probe.stats.pactsSucceeded > baseBattle.stats.pactsSucceeded) {
          winningState = { ...baseBattle, rngState: candidateRng };
          break;
        }
      }
      expect(
        handleAttemptPact(
          winningState,
          { type: 'attempt_pact', targetIndex: 0 },
          winningState.tick + 1,
          CONTENT_PACK,
        ).stats.pactsSucceeded,
      ).toBe(1);

      // 1. codex.entries[speciesId] === null AND sibling null entry
      const nullEntryCodex: CodexSnapshot = {
        ...winningState.codex,
        entries: {
          ...winningState.codex.entries,
          [targetSpeciesId]: null as unknown as CodexSnapshot['entries'][string],
          other_corrupt: null as unknown as CodexSnapshot['entries'][string],
        },
      };
      let afterNullEntry!: RunState;
      expect(() => {
        afterNullEntry = handleAttemptPact(
          { ...winningState, codex: nullEntryCodex },
          { type: 'attempt_pact', targetIndex: 0 },
          winningState.tick + 1,
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterNullEntry.codex.entries[targetSpeciesId]?.pactedCount).toBe(1);
      expect(() => stateHash(afterNullEntry)).not.toThrow();

      // 2. Non-iterable discoveredAffixes (number 42) & revoked Proxy discoveredAffixes
      const nonIterCodex: CodexSnapshot = {
        ...winningState.codex,
        entries: {
          ...winningState.codex.entries,
          [targetSpeciesId]: {
            speciesId: targetSpeciesId,
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: 42 as unknown as readonly string[],
          },
        },
      };
      let afterNonIter!: RunState;
      expect(() => {
        afterNonIter = handleAttemptPact(
          { ...winningState, codex: nonIterCodex },
          { type: 'attempt_pact', targetIndex: 0 },
          winningState.tick + 1,
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(afterNonIter.codex.entries[targetSpeciesId]?.pactedCount).toBe(2);
      expect(() => stateHash(afterNonIter)).not.toThrow();

      const revAffixes = Proxy.revocable<string[]>([], {});
      revAffixes.revoke();
      const revAffixesCodex: CodexSnapshot = {
        ...winningState.codex,
        entries: {
          ...winningState.codex.entries,
          [targetSpeciesId]: {
            speciesId: targetSpeciesId,
            seenCount: 1,
            pactedCount: 0,
            discoveredAffixes: revAffixes.proxy,
          },
        },
      };
      expect(() => {
        const res = handleAttemptPact(
          { ...winningState, codex: revAffixesCodex },
          { type: 'attempt_pact', targetIndex: 0 },
          winningState.tick + 1,
          CONTENT_PACK,
        );
        expect(() => stateHash(res)).not.toThrow();
      }).not.toThrow();

      // 3. Revoked codex Proxy
      const revCodex = Proxy.revocable<CodexSnapshot>(winningState.codex, {});
      revCodex.revoke();
      expect(() => {
        const res = handleAttemptPact(
          { ...winningState, codex: revCodex.proxy },
          { type: 'attempt_pact', targetIndex: 0 },
          winningState.tick + 1,
          CONTENT_PACK,
        );
        expect(res.codex.entries[targetSpeciesId]?.pactedCount).toBe(1);
        expect(() => stateHash(res)).not.toThrow();
      }).not.toThrow();
    });

    it('hardens recordSpeciesSeenInBattle (via Boss phase-transition summon in handleUseSkill) against null entry, non-iterable discoveredAffixes, and revoked codex Proxy', () => {
      const f3 = descendToFloor(createThemedRun(15514), 3);
      const bossUid = 'boss_r155_summon';
      const lead = f3.party.members[0]!;
      // Boss in phase 1 (maxPhases=2, threshold 5000bp = 50% HP) with 100 HP -> 1 strong hit triggers phase 2 summon!
      const bossEnemy: CreatureInstance = {
        uid: bossUid,
        speciesId: 'corrode_abyss',
        element: 'wood',
        clan: 'corrode',
        row: 'front',
        level: 3,
        hp: 100,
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
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      };
      const summonBattleBase: RunState = {
        ...f3,
        phase: 'battle',
        party: {
          ...f3.party,
          activeIndex: 0,
          members: [
            { ...lead, hp: lead.maxHp, atk: 200, spd: 999, charge: 4, skillIds: ['echo_chirp'] },
            ...f3.party.members.slice(1),
          ],
        },
        battle: {
          encounterId: f3.dungeon.encounters[0]!.id,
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

      // Confirm clean baseline triggers summon and find summoned speciesId
      const cleanAfter = handleUseSkill(
        summonBattleBase,
        { type: 'use_skill', skillIndex: 0 },
        summonBattleBase.tick + 1,
        CONTENT_PACK,
      );
      const summonedAdd = cleanAfter.battle?.enemies.find((e) => e.uid !== bossUid);
      expect(summonedAdd).toBeDefined();
      const summonedSpeciesId = summonedAdd!.speciesId;

      // 1. null codex.entries[summonedSpeciesId]
      const nullSummonCodex: CodexSnapshot = {
        ...summonBattleBase.codex,
        entries: {
          ...summonBattleBase.codex.entries,
          [summonedSpeciesId]: null as unknown as CodexSnapshot['entries'][string],
        },
      };
      expect(() => {
        const res = handleUseSkill(
          { ...summonBattleBase, codex: nullSummonCodex },
          { type: 'use_skill', skillIndex: 0 },
          summonBattleBase.tick + 1,
          CONTENT_PACK,
        );
        expect(res.codex.entries[summonedSpeciesId]?.seenCount).toBe(1);
        expect(() => stateHash(res)).not.toThrow();
      }).not.toThrow();

      // 2. Non-iterable discoveredAffixes on summonedSpeciesId entry
      const nonIterSummonCodex: CodexSnapshot = {
        ...summonBattleBase.codex,
        entries: {
          ...summonBattleBase.codex.entries,
          [summonedSpeciesId]: {
            speciesId: summonedSpeciesId,
            seenCount: 3,
            pactedCount: 0,
            discoveredAffixes: { bad: true } as unknown as readonly string[],
          },
        },
      };
      expect(() => {
        const res = handleUseSkill(
          { ...summonBattleBase, codex: nonIterSummonCodex },
          { type: 'use_skill', skillIndex: 0 },
          summonBattleBase.tick + 1,
          CONTENT_PACK,
        );
        expect(res.codex.entries[summonedSpeciesId]?.seenCount).toBe(4);
        expect(() => stateHash(res)).not.toThrow();
      }).not.toThrow();

      // 3. Revoked codex Proxy
      const revCodex = Proxy.revocable<CodexSnapshot>(summonBattleBase.codex, {});
      revCodex.revoke();
      expect(() => {
        const res = handleUseSkill(
          { ...summonBattleBase, codex: revCodex.proxy },
          { type: 'use_skill', skillIndex: 0 },
          summonBattleBase.tick + 1,
          CONTENT_PACK,
        );
        expect(res.codex.entries[summonedSpeciesId]?.seenCount).toBe(1);
        expect(() => stateHash(res)).not.toThrow();
      }).not.toThrow();
    });

    it('hardens selectEnemySkill & createInitialBattleState against sparse 20M arrays, null entries, throwing getters, and revoked Proxies', () => {
      const run = createThemedRun(15515);
      const lead = run.party.members[0]!;
      const enc = run.dungeon.encounters[0]!;

      // 1. selectEnemySkill with sparse 20M skillIds, null/sparse enemies & partyMembers, and revoked Proxies
      const sparseSkills = makeTrackedSparseArray<string>(20_000_000, 64, { 0: 'echo_chirp' });
      const sparseEnemies = makeTrackedSparseArray<CreatureInstance>(20_000_000, 64, { 0: lead });
      const sparseParty = makeTrackedSparseArray<CreatureInstance>(20_000_000, 64, { 0: lead });
      const t0 = performance.now();
      const spec = selectEnemySkill(
        { ...lead, skillIds: sparseSkills.array },
        sparseEnemies.array,
        lead,
        1,
        {},
        CONTENT_PACK,
        sparseParty.array,
      );
      expect(performance.now() - t0).toBeLessThan(15);
      expect(sparseSkills.getOverCapReads()).toBe(0);
      expect(sparseEnemies.getOverCapReads()).toBe(0);
      expect(sparseParty.getOverCapReads()).toBe(0);
      expect(spec.skillId).toBe('echo_chirp');

      // selectEnemySkill with null slots in enemies & partyMembers
      expect(() =>
        selectEnemySkill(
          { ...lead, skillIds: ['uni_moss_dew', 'echo_chirp'] },
          [null as unknown as CreatureInstance, lead],
          lead,
          1,
          {},
          CONTENT_PACK,
          [null as unknown as CreatureInstance, lead],
        ),
      ).not.toThrow();

      // selectEnemySkill with revoked Proxies
      const revEnemy = Proxy.revocable<CreatureInstance>(lead, {});
      revEnemy.revoke();
      const revSkills = Proxy.revocable<string[]>(['echo_chirp'], {});
      revSkills.revoke();
      const revCooldowns = Proxy.revocable<Record<string, number>>({}, {});
      revCooldowns.revoke();
      expect(() => selectEnemySkill(revEnemy.proxy, [lead], lead, 1, {}, CONTENT_PACK)).not.toThrow();
      expect(() =>
        selectEnemySkill({ ...lead, skillIds: revSkills.proxy }, [lead], lead, 1, revCooldowns.proxy, CONTENT_PACK),
      ).not.toThrow();

      // 2. createInitialBattleState with sparse 20M enemies/party.members/relics, null slots, and revoked Proxies
      const sparseInitEnemies = makeTrackedSparseArray<CreatureInstance>(20_000_000, 64, { 0: lead });
      const sparseInitParty = makeTrackedSparseArray<CreatureInstance>(20_000_000, 64, { 0: lead });
      const t1 = performance.now();
      const initFromSparse = createInitialBattleState(
        enc,
        sparseInitEnemies.array,
        { members: sparseInitParty.array, activeIndex: 0, maxSize: 3 },
        10,
        CONTENT_PACK,
      );
      expect(performance.now() - t1).toBeLessThan(15);
      expect(sparseInitEnemies.getOverCapReads()).toBe(0);
      expect(sparseInitParty.getOverCapReads()).toBe(0);
      expect(initFromSparse.enemies).toHaveLength(1);

      const revParty = Proxy.revocable(run.party, {});
      revParty.revoke();
      const revBoss = Proxy.revocable<BossBattleState>(
        {
          archetypeId: 'f3_abyss',
          bossUid: 'b1',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
        {},
      );
      revBoss.revoke();
      const revEnemiesArr = Proxy.revocable<CreatureInstance[]>([lead], {});
      revEnemiesArr.revoke();
      expect(() =>
        createInitialBattleState(
          enc,
          revEnemiesArr.proxy,
          revParty.proxy,
          10,
          CONTENT_PACK,
          undefined,
          false,
          0,
          revBoss.proxy,
        ),
      ).not.toThrow();
      expect(() =>
        createInitialBattleState(
          enc,
          [null as unknown as CreatureInstance, lead],
          { members: [null as unknown as CreatureInstance, lead], activeIndex: 1, maxSize: 3 },
          10,
          CONTENT_PACK,
        ),
      ).not.toThrow();
    });
  });

  describe('6. [R155 R2 Red-Team e5d93cb3] 3xP1 + 2xP2 hardening', () => {
    it('[P1-1] setStatusStacks & applyCorrodeEndOfTurn guard Symbol statusId/st.id, Object.create(null) st.id, and TOCTOU throwing st.id getters during sort', () => {
      const run = createThemedRun(15521);
      const lead = run.party.members[0]!;

      // 1. Symbol statusId -> returns unit without throwing (both on empty and populated statuses)
      const symStatusId = Symbol('bad_status_id') as unknown as string;
      expect(() => setStatusStacks(lead, symStatusId, 2)).not.toThrow();
      expect(setStatusStacks(lead, symStatusId, 2)).toBe(lead);
      const withEmber = setStatusStacks(lead, STATUS_EMBER, 2);
      expect(() => setStatusStacks(withEmber, symStatusId, 2)).not.toThrow();
      expect(setStatusStacks(withEmber, symStatusId, 2)).toBe(withEmber);

      // 2. Hostile existing statuses: Symbol st.id, Object.create(null) st.id, and TOCTOU getter throwing on 2nd read inside .sort()
      let idReads = 0;
      const toctouStatus = { stacks: 2, duration: 1 } as unknown as CreatureInstance['statuses'][number];
      Object.defineProperty(toctouStatus, 'id', {
        enumerable: true,
        configurable: true,
        get() {
          idReads += 1;
          if (idReads === 1) {
            return STATUS_EMBER;
          }
          throw new Error('boom st.id 2nd read in sort');
        },
      });
      const hostileStatuses: CreatureInstance['statuses'] = [
        { id: Symbol('sym_id') as unknown as string, stacks: 2, duration: 0 },
        { id: Object.create(null) as unknown as string, stacks: 3, duration: 0 },
        toctouStatus,
        { id: 'vulnerable', stacks: 1, duration: 0 },
        { id: STATUS_CORRODE, stacks: 2, duration: 0 },
      ];
      const poisonedUnit: CreatureInstance = {
        ...lead,
        hp: 40,
        maxHp: 60,
        shield: 0,
        statuses: hostileStatuses,
      };

      // Direct setStatusStacks: 0 throws, single-read TOCTOU status snapshotted as plain object, sorted cleanly
      let afterSet!: CreatureInstance;
      expect(() => {
        afterSet = setStatusStacks(poisonedUnit, 'seal', 1);
      }).not.toThrow();
      expect(idReads).toBe(1);
      expect(afterSet.statuses.map((s) => s.id)).toEqual([
        STATUS_CORRODE,
        STATUS_EMBER,
        'seal',
        'vulnerable',
      ]);

      // Cascading through applyCorrodeEndOfTurn with fresh TOCTOU getter
      let corrodeIdReads = 0;
      const toctouStatus2 = { stacks: 2, duration: 0 } as unknown as CreatureInstance['statuses'][number];
      Object.defineProperty(toctouStatus2, 'id', {
        enumerable: true,
        configurable: true,
        get() {
          corrodeIdReads += 1;
          if (corrodeIdReads === 1) {
            return STATUS_EMBER;
          }
          throw new Error('boom st.id 2nd read in applyCorrodeEndOfTurn');
        },
      });
      const corrodedHostile: CreatureInstance = {
        ...lead,
        hp: 40,
        maxHp: 60,
        shield: 0,
        statuses: [
          { id: Symbol('sym2') as unknown as string, stacks: 2, duration: 0 },
          { id: Object.create(null) as unknown as string, stacks: 1, duration: 0 },
          toctouStatus2,
          { id: STATUS_CORRODE, stacks: 2, duration: 0 },
        ],
      };
      let corrodeRes!: ReturnType<typeof applyCorrodeEndOfTurn>;
      expect(() => {
        corrodeRes = applyCorrodeEndOfTurn(corrodedHostile, 'enemy');
      }).not.toThrow();
      expect(corrodeIdReads).toBe(1);
      expect(corrodeRes.hpDamage).toBe(6);
      expect(corrodeRes.updatedUnit.hp).toBe(34);
      expect(corrodeRes.remainingCorrode).toBe(1);
      expect(corrodeRes.updatedUnit.statuses.map((s) => s.id)).toEqual([
        STATUS_CORRODE,
        STATUS_EMBER,
      ]);
    });

    it('[P1-2] guards advanceSkillCooldownsBatch, mergeActiveCooldowns, and pruneSkillCooldownsToParticipants against revoked Proxy and throwing-getter battle.skillCooldowns', () => {
      const base = createThemedRun(15522);
      const lead = base.party.members[0]!;
      const ally = base.party.members[1]!;
      const enc = base.dungeon.encounters[0]!;
      // Find a real skill with cooldown > 0 so newlyAppliedCooldowns.size > 0 is also exercised
      const cooldownSkill = CONTENT_PACK.skills.find(
        (s) => s.trigger === 'active' && s.cost.type === 'cooldown' && s.cost.amount > 0,
      );
      expect(cooldownSkill).toBeDefined();
      const basicSkillId = 'echo_chirp';
      const cdSkillId = cooldownSkill!.id;

      const sturdyEnemy: CreatureInstance = {
        uid: 'enemy_r155_cd',
        speciesId: 'corrode_moss',
        element: 'wood',
        clan: 'corrode',
        row: 'front',
        level: 1,
        hp: 500,
        maxHp: 500,
        shield: 0,
        atk: 4,
        def: 2,
        spd: 1,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 20,
        skillIds: ['corrode_spores'],
        affixes: [],
        statuses: [],
      };
      const battleBase: RunState = {
        ...base,
        phase: 'battle',
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...lead, hp: 200, maxHp: 200, atk: 10, spd: 999, charge: 4, skillIds: [basicSkillId, cdSkillId] },
            { ...ally, hp: 200, maxHp: 200 },
          ],
        },
        battle: {
          encounterId: enc.id,
          turn: 1,
          awaitingAction: 'player',
          isBoss: false,
          enemies: [sturdyEnemy],
          pactTargetUid: sturdyEnemy.uid,
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyEnrageStacks: 0,
          enemyAdvantageHits: 0,
          enemyShieldBroken: false,
          enemyIntents: [
            {
              actorUid: sturdyEnemy.uid,
              skillId: 'corrode_spores',
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 2,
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

      // 1. Revoked Proxy battle.skillCooldowns across step(use_skill 0 & 1), direct handleUseSkill, and handleBattleSwitch
      const revCd = Proxy.revocable<Record<string, number>>({}, {});
      revCd.revoke();
      const revokedBattleState: RunState = {
        ...battleBase,
        battle: { ...battleBase.battle!, skillCooldowns: revCd.proxy },
      };

      for (const skillIndex of [0, 1]) {
        let afterStep!: RunState;
        expect(() => {
          afterStep = step(revokedBattleState, { type: 'use_skill', skillIndex, targetIndex: 0 }, CONTENT_PACK);
        }, `step revoked skillCooldowns skillIndex=${skillIndex}`).not.toThrow();
        expect(() => stateHash(afterStep)).not.toThrow();

        let afterDirect!: RunState;
        expect(() => {
          afterDirect = handleUseSkill(
            revokedBattleState,
            { type: 'use_skill', skillIndex, targetIndex: 0 },
            battleBase.tick + 1,
            CONTENT_PACK,
          );
        }, `handleUseSkill revoked skillCooldowns skillIndex=${skillIndex}`).not.toThrow();
        expect(() => stateHash(afterDirect)).not.toThrow();
      }

      let afterRevSwitch!: RunState;
      expect(() => {
        afterRevSwitch = handleBattleSwitch(revokedBattleState, 1, battleBase.tick + 1, CONTENT_PACK);
      }).not.toThrow();
      expect(() => stateHash(afterRevSwitch)).not.toThrow();

      // 2. Plain object with throwing key getters on battle.skillCooldowns (both participant key and orphan key)
      const throwingKeyCd: Record<string, number> = {
        [`${sturdyEnemy.uid}:valid_skill`]: 2,
      };
      Object.defineProperty(throwingKeyCd, `${lead.uid}:boom_cd`, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom participant cooldown getter');
        },
      });
      Object.defineProperty(throwingKeyCd, 'orphan:boom_cd', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom orphan cooldown getter');
        },
      });
      const throwingKeyBattle: RunState = {
        ...battleBase,
        battle: { ...battleBase.battle!, skillCooldowns: throwingKeyCd },
      };

      for (const skillIndex of [0, 1]) {
        let next!: RunState;
        expect(() => {
          next = handleUseSkill(
            throwingKeyBattle,
            { type: 'use_skill', skillIndex, targetIndex: 0 },
            battleBase.tick + 1,
            CONTENT_PACK,
          );
        }, `throwing key cooldowns skillIndex=${skillIndex}`).not.toThrow();
        expect(next.battle?.skillCooldowns[`${sturdyEnemy.uid}:valid_skill`]).toBe(1);
        expect(() => stateHash(next)).not.toThrow();
      }

      // 3. Throwing getter on battle.skillCooldowns property itself
      const battleWithThrowingProp = { ...battleBase.battle! };
      Object.defineProperty(battleWithThrowingProp, 'skillCooldowns', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom battle.skillCooldowns getter');
        },
      });
      let afterThrowingProp!: RunState;
      expect(() => {
        afterThrowingProp = handleUseSkill(
          { ...battleBase, battle: battleWithThrowingProp },
          { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
          battleBase.tick + 1,
          CONTENT_PACK,
        );
      }).not.toThrow();
      expect(() => stateHash(afterThrowingProp)).not.toThrow();
    });

    it('[P1-3] createInitialBattleState & buildEnemyIntents harden flipping-getter enemies (materializeUntrusted=true) and throwing-getter bossState', () => {
      const run = createThemedRun(15523);
      const lead = run.party.members[0]!;
      const enc = { ...run.dungeon.encounters[0]!, tier: 'boss' as const };

      // 1. Flipping-getter enemy: 1st read of hp returns 50, 2nd read throws!
      let enemyHpReads = 0;
      const flippingEnemy = { ...lead, uid: 'flip_enemy_1', row: 'front' as const };
      Object.defineProperty(flippingEnemy, 'hp', {
        enumerable: true,
        configurable: true,
        get() {
          enemyHpReads += 1;
          if (enemyHpReads === 1) {
            return 50;
          }
          throw new Error('boom flipping enemy hp on 2nd read');
        },
      });
      let initFromFlipping!: ReturnType<typeof createInitialBattleState>;
      expect(() => {
        initFromFlipping = createInitialBattleState(enc, [flippingEnemy], run.party, 10, CONTENT_PACK);
      }).not.toThrow();
      expect(enemyHpReads).toBe(1);
      expect(initFromFlipping.enemies).toHaveLength(1);
      expect(initFromFlipping.enemies[0]?.hp).toBe(50);

      // 2. bossState with throwing bossUid getter, throwing charge getter, and revoked charge Proxy
      const baseBoss: BossBattleState = {
        archetypeId: 'f3_abyss',
        bossUid: 'boss_r155_p13',
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      };
      const throwingBossUidState = { ...baseBoss };
      Object.defineProperty(throwingBossUidState, 'bossUid', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom bossState.bossUid getter');
        },
      });
      const throwingChargeState = { ...baseBoss };
      Object.defineProperty(throwingChargeState, 'charge', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('boom bossState.charge getter');
        },
      });
      const revCharge = Proxy.revocable<NonNullable<BossBattleState['charge']>>(
        {
          ultimateId: 'abyss_deluge',
          element: 'water',
          targetRow: 'front',
          basePower: 140,
          pierceShield: false,
          remainingTurns: 1,
          totalTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1500,
          backlashWeakness: 1,
          backlashVulnerable: 1,
        },
        {},
      );
      revCharge.revoke();
      const revokedChargeState: BossBattleState = { ...baseBoss, charge: revCharge.proxy };

      const bossEnemy: CreatureInstance = { ...lead, uid: baseBoss.bossUid, row: 'front' };
      for (const badBoss of [throwingBossUidState, throwingChargeState, revokedChargeState]) {
        let initRes!: ReturnType<typeof createInitialBattleState>;
        expect(() => {
          initRes = createInitialBattleState(
            enc,
            [bossEnemy],
            run.party,
            10,
            CONTENT_PACK,
            run.relics,
            false,
            0,
            badBoss,
          );
        }).not.toThrow();
        expect(initRes.enemies).toHaveLength(1);
        expect(() => stateHash({ ...run, phase: 'battle', battle: initRes })).not.toThrow();

        // Direct buildEnemyIntents with hostile bossState must also never throw
        expect(() =>
          buildEnemyIntents(
            [bossEnemy],
            lead,
            1,
            CONTENT_PACK,
            {},
            1,
            run.party.members,
            10000,
            badBoss,
          ),
        ).not.toThrow();
      }
    });

    it('[P2-1] buildBossUltimateIntent guards null slots in partyMembers on charge.targetRow === back', () => {
      const run = createThemedRun(15524);
      const frontAlly: CreatureInstance = { ...run.party.members[0]!, row: 'front', hp: 50, maxHp: 50 };
      const backAlly: CreatureInstance = { ...run.party.members[1]!, row: 'back', hp: 50, maxHp: 50 };
      const bossUid = 'boss_r155_back_ult';
      const bossEnemy: CreatureInstance = {
        ...run.party.members[2]!,
        uid: bossUid,
        row: 'front',
        hp: 120,
        maxHp: 120,
      };
      const chargingBackBoss: BossBattleState = {
        archetypeId: 'f3_abyss',
        bossUid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 2,
        summonCount: 0,
        charge: {
          ultimateId: 'abyss_deluge',
          element: 'water',
          targetRow: 'back',
          basePower: 140,
          pierceShield: false,
          remainingTurns: 1,
          totalTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1500,
          backlashWeakness: 1,
          backlashVulnerable: 1,
        },
      };

      const denseIntents = buildEnemyIntents(
        [bossEnemy],
        frontAlly,
        2,
        CONTENT_PACK,
        {},
        2,
        [frontAlly, backAlly],
        10000,
        chargingBackBoss,
      );
      let sparseNullIntents!: ReturnType<typeof buildEnemyIntents>;
      expect(() => {
        sparseNullIntents = buildEnemyIntents(
          [bossEnemy],
          frontAlly,
          2,
          CONTENT_PACK,
          {},
          2,
          [null as unknown as CreatureInstance, frontAlly, backAlly],
          10000,
          chargingBackBoss,
        );
      }).not.toThrow();
      expect(sparseNullIntents).toEqual(denseIntents);
      expect(sparseNullIntents[0]?.targetRow).toBe('back');
    });

    it('[P2-2] applyCorrodeEndOfTurn normalizes -0 and NaN HP on early return while preserving zero-alloc fast path for clean +0 and living ints', () => {
      const run = createThemedRun(15525);
      const base = run.party.members[0]!;
      const makeCorroded = (hp: number, stacks: number): CreatureInstance =>
        stacks > 0
          ? addStatusStacks({ ...base, hp, maxHp: 60, shield: 0 }, STATUS_CORRODE, stacks).updatedUnit
          : { ...base, hp, maxHp: 60, shield: 0, statuses: [] };

      // 1. hp = -0 (both stacks=2 and stacks=0) -> normalized to +0 (never leaks -0!)
      for (const stacks of [2, 0]) {
        const negZeroUnit = makeCorroded(-0, stacks);
        expect(Object.is(negZeroUnit.hp, -0)).toBe(true);
        const res = applyCorrodeEndOfTurn(negZeroUnit, 'enemy');
        expect(res.hpDamage).toBe(0);
        expect(res.fainted).toBe(false);
        expect(Object.is(res.updatedUnit.hp, 0)).toBe(true);
        expect(Object.is(res.updatedUnit.hp, -0)).toBe(false);
      }

      // 2. hp = NaN (both stacks=2 and stacks=0) -> normalized cleanly to integer 0 (never leaks NaN!)
      for (const stacks of [2, 0]) {
        const nanUnit = makeCorroded(Number.NaN, stacks);
        const res = applyCorrodeEndOfTurn(nanUnit, 'enemy');
        expect(res.hpDamage).toBe(0);
        expect(res.fainted).toBe(false);
        expect(res.updatedUnit.hp).toBe(0);
        expect(Number.isInteger(res.updatedUnit.hp)).toBe(true);
      }

      // 3. Clean +0 HP (stacks=2) and clean living integer HP (stacks=0) preserve zero-allocation identity
      const cleanZero = makeCorroded(0, 2);
      expect(applyCorrodeEndOfTurn(cleanZero, 'enemy').updatedUnit).toBe(cleanZero);
      const cleanLiving = makeCorroded(40, 0);
      expect(applyCorrodeEndOfTurn(cleanLiving, 'enemy').updatedUnit).toBe(cleanLiving);
    });
  });
});
