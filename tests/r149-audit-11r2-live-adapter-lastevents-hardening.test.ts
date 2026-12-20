import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  formatSecretRoomWhisperFromEvents,
  projectRunStateToViewModel,
  projectSimBattleEvents,
  projectSimCombatLogEvents,
} from '../src/ui/liveAdapter';

const HUGE_SPARSE_LEN = 10_000_000;
const LAST_EVENTS_CAP = 256;
const SKILL_IDS_CAP = 64;
const INDEX_KEY_RE = /^(0|[1-9]\d*)$/;

const STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

interface SparseArraySpy<T> {
  readonly proxy: readonly T[];
  readonly getReadsAtOrAboveCap: () => number;
  readonly getMaxIndexTouched: () => number;
  readonly getTotalIndexTouches: () => number;
}

/**
 * Wraps a sparse Array in a Proxy that counts numeric index touches (`get`, `has`,
 * `getOwnPropertyDescriptor`) at or above `cap`, throwing fast after `failFastOverflow`
 * out-of-cap touches so BEFORE-RED fails immediately instead of iterating 10M holes.
 */
function createSparseArraySpy<T>(
  length: number,
  entries: Readonly<Record<number, T>>,
  cap: number,
  failFastOverflow = 512,
): SparseArraySpy<T> {
  const target: T[] = [];
  for (const [k, v] of Object.entries(entries)) {
    target[Number(k)] = v;
  }
  target.length = length;

  let readsAtOrAboveCap = 0;
  let maxIndexTouched = -1;
  let totalIndexTouches = 0;

  const recordTouch = (prop: string | symbol): void => {
    if (typeof prop === 'string' && INDEX_KEY_RE.test(prop)) {
      const idx = Number(prop);
      totalIndexTouches += 1;
      if (idx > maxIndexTouched) {
        maxIndexTouched = idx;
      }
      if (idx >= cap) {
        readsAtOrAboveCap += 1;
        if (readsAtOrAboveCap > failFastOverflow) {
          throw new Error(
            `UNBOUNDED_SPARSE_SCAN: readsAtOrAbove(${String(cap)})=${String(readsAtOrAboveCap)}, maxIndex=${String(maxIndexTouched)}`,
          );
        }
      }
    }
  };

  const proxy = new Proxy(target, {
    get(t, prop, receiver) {
      recordTouch(prop);
      return Reflect.get(t, prop, receiver);
    },
    has(t, prop) {
      recordTouch(prop);
      return Reflect.has(t, prop);
    },
    getOwnPropertyDescriptor(t, prop) {
      recordTouch(prop);
      return Reflect.getOwnPropertyDescriptor(t, prop);
    },
  });

  return {
    proxy,
    getReadsAtOrAboveCap: () => readsAtOrAboveCap,
    getMaxIndexTouched: () => maxIndexTouched,
    getTotalIndexTouches: () => totalIndexTouches,
  };
}

function makeBaseRun(seed = 20261490): RunState {
  return createRun(seed, {
    starterParty: STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    relicSynergyMode: true,
    battleRewardMode: true,
  });
}

function enterFirstBattle(seed = 20261491): RunState {
  const base = makeBaseRun(seed);
  const enc = base.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('Expected at least one encounter on Floor 1');
  }
  for (const d of DIRS) {
    const ax: number = enc.pos.x - d.dx;
    const ay: number = enc.pos.y - d.dy;
    const idx = ay * base.dungeon.width + ax;
    if (
      ax >= 0 &&
      ax < base.dungeon.width &&
      ay >= 0 &&
      ay < base.dungeon.height &&
      base.dungeon.tiles[idx] !== 'wall'
    ) {
      const positioned: RunState = {
        ...base,
        dungeon: { ...base.dungeon, playerPos: { x: ax, y: ay } },
      };
      const entered = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Could not enter battle on Floor 1');
}

function makeSingleReadStateWithEvents(
  base: RunState,
  events: readonly SimEvent[],
  throwOnSecondRead = true,
): { readonly state: RunState; readonly getLastEventsReads: () => number } {
  let reads = 0;
  const cloned = { ...base } as Record<string, unknown>;
  Object.defineProperty(cloned, 'lastEvents', {
    enumerable: true,
    configurable: true,
    get() {
      reads += 1;
      if (throwOnSecondRead && reads > 1) {
        throw new Error(`MULTI_READ_LAST_EVENTS: read #${String(reads)}`);
      }
      return events;
    },
  });
  return {
    state: cloned as unknown as RunState,
    getLastEventsReads: () => reads,
  };
}

function makeCountingTypeEvent<T extends SimEvent>(
  ev: T,
  throwOnSecondRead = false,
): { readonly event: T; readonly getTypeReads: () => number } {
  const { type: realType, ...rest } = ev as unknown as Record<string, unknown>;
  let reads = 0;
  const obj: Record<string, unknown> = { ...rest };
  Object.defineProperty(obj, 'type', {
    enumerable: true,
    configurable: true,
    get() {
      reads += 1;
      if (throwOnSecondRead && reads > 1) {
        throw new Error(`MULTI_READ_EV_TYPE: read #${String(reads)} for ${String(realType)}`);
      }
      return reads === 1 ? realType : 'moved';
    },
  });
  return {
    event: obj as unknown as T,
    getTypeReads: () => reads,
  };
}

describe('[AUD-11R-2] liveAdapter event-scan, single-read, and skillIds cap hardening', () => {
  describe('1. [REPRO2A/2B/2C/2D] formatWhisperForEvent & formatLatestWhisper 10M sparse lastEvents DoS closure', () => {
    it('REPRO2A: attack_resolved on 10,000,000-length sparse lastEvents does 0 reads >= 256 and stays fast', () => {
      const battleBase = enterFirstBattle(20261491);
      const activeAlly = battleBase.party.members[battleBase.party.activeIndex]!;
      const foe = battleBase.battle!.enemies[0]!;
      const attackEv: SimEvent = {
        type: 'attack_resolved',
        actorUid: activeAlly.uid,
        targetUid: foe.uid,
        skillId: 'basic_strike',
        damage: 14,
        blockedByShield: 0,
        isCrit: false,
        relation: 'neutral',
      };
      // Warm up content index / JIT on a tiny projection first
      projectRunStateToViewModel(
        { ...battleBase, tick: battleBase.tick + 1, lastEvents: [attackEv] },
        { content: CONTENT_PACK },
      );

      const spy = createSparseArraySpy<SimEvent>(HUGE_SPARSE_LEN, { 0: attackEv }, LAST_EVENTS_CAP);
      const state: RunState = {
        ...battleBase,
        tick: battleBase.tick + 2,
        lastEvents: spy.proxy,
      };

      const t0 = performance.now();
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - t0;

      expect(spy.getReadsAtOrAboveCap()).toBe(0);
      expect(spy.getMaxIndexTouched()).toBeLessThan(LAST_EVENTS_CAP);
      expect(elapsedMs).toBeLessThan(50);
      expect(vm.latestEventLine).toContain('14');
    });

    it('REPRO2B: encounters_dispersed on 10,000,000-length sparse lastEvents does 0 reads >= 256', () => {
      const base = makeBaseRun(20261492);
      const disperseEv: SimEvent = {
        type: 'encounters_dispersed',
        floor: 5,
        count: 3,
        encounterIds: ['e1', 'e2', 'e3'],
      };
      const spy = createSparseArraySpy<SimEvent>(
        HUGE_SPARSE_LEN,
        { 0: disperseEv },
        LAST_EVENTS_CAP,
      );
      const state: RunState = {
        ...base,
        floor: 5,
        tick: 12,
        lastEvents: spy.proxy,
      };

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(spy.getReadsAtOrAboveCap()).toBe(0);
      expect(spy.getMaxIndexTouched()).toBeLessThan(LAST_EVENTS_CAP);
      expect(vm.latestEventLine).toContain('余孽尽散');
    });

    it('REPRO2C: pact_resolved on 10,000,000-length sparse lastEvents does 0 reads >= 256 and single-reads lastEvents', () => {
      const battleBase = enterFirstBattle(20261493);
      const foe = battleBase.battle!.enemies[0]!;
      const pactEv: SimEvent = {
        type: 'pact_resolved',
        speciesId: foe.speciesId,
        chanceBp: 6500,
        succeeded: true,
        enraged: false,
      };
      const spy = createSparseArraySpy<SimEvent>(HUGE_SPARSE_LEN, { 0: pactEv }, LAST_EVENTS_CAP);
      const { state, getLastEventsReads } = makeSingleReadStateWithEvents(
        { ...battleBase, tick: battleBase.tick + 1 },
        spy.proxy,
      );

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(spy.getReadsAtOrAboveCap()).toBe(0);
      expect(getLastEventsReads()).toBe(1);
      expect(vm.latestEventLine).toContain('结契成功');
    });

    it('REPRO2D: shield_broken on living enemy with 10,000,000-length sparse lastEvents does 0 reads >= 256 and single-reads lastEvents', () => {
      const battleBase = enterFirstBattle(20261494);
      const foe = battleBase.battle!.enemies[0]!;
      const shieldEv: SimEvent = {
        type: 'shield_broken',
        targetUid: foe.uid,
      };
      const spy = createSparseArraySpy<SimEvent>(HUGE_SPARSE_LEN, { 0: shieldEv }, LAST_EVENTS_CAP);
      const { state, getLastEventsReads } = makeSingleReadStateWithEvents(
        { ...battleBase, tick: battleBase.tick + 1 },
        spy.proxy,
      );

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(spy.getReadsAtOrAboveCap()).toBe(0);
      expect(getLastEventsReads()).toBe(1);
      expect(vm.latestEventLine).toContain('护盾碎裂');
    });

    it('bounds remaining formatWhisperForEvent & formatLatestWhisper branches (boss_charge_interrupted, boss_ultimate_unleashed, boss_element_shifted, boss_defeated climax, floor_descended, pendingAltar) on 10M sparse lastEvents', () => {
      const battleBase = enterFirstBattle(20261495);
      const foe = battleBase.battle!.enemies[0]!;
      const activeAlly = battleBase.party.members[battleBase.party.activeIndex]!;

      const bossEvents: readonly { readonly label: string; readonly ev: SimEvent; readonly base: RunState }[] = [
        {
          label: 'boss_charge_interrupted',
          ev: {
            type: 'boss_charge_interrupted',
            bossUid: foe.uid,
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 20,
            weaknessApplied: 1,
            vulnerableApplied: 1,
          },
          base: battleBase,
        },
        {
          label: 'boss_ultimate_unleashed',
          ev: {
            type: 'boss_ultimate_unleashed',
            bossUid: foe.uid,
            ultimateId: 'abyss_deluge',
            element: 'water',
            targetRow: 'all',
            targetsHit: 2,
            totalDamage: 35,
          },
          base: battleBase,
        },
        {
          label: 'boss_element_shifted',
          ev: {
            type: 'boss_element_shifted',
            bossUid: foe.uid,
            fromElement: 'water',
            toElement: 'fire',
            phase: 2,
          },
          base: battleBase,
        },
        {
          label: 'boss_defeated climax',
          ev: {
            type: 'boss_defeated',
            bossUid: foe.uid,
            archetypeId: 'f5_warden_brazier',
            floor: 5,
            finalPhase: 3,
            outcome: 'slain',
            partyHealAmount: 0,
            relicRewardGranted: false,
          },
          base: { ...makeBaseRun(20261496), floor: 5, maxFloors: 5 },
        },
        {
          label: 'floor_descended',
          ev: {
            type: 'floor_descended',
            floor: 2,
            isBossFloor: false,
          },
          base: { ...makeBaseRun(20261497), floor: 2 },
        },
      ];

      for (const tc of bossEvents) {
        const spy = createSparseArraySpy<SimEvent>(HUGE_SPARSE_LEN, { 0: tc.ev }, LAST_EVENTS_CAP);
        const { state, getLastEventsReads } = makeSingleReadStateWithEvents(
          { ...tc.base, tick: 25 },
          spy.proxy,
        );
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        expect(spy.getReadsAtOrAboveCap(), tc.label).toBe(0);
        expect(getLastEventsReads(), tc.label).toBe(1);
        expect(vm.latestEventLine, tc.label).toBeTruthy();
      }

      // pendingAltar branch inside formatLatestWhisper
      const altarBase = makeBaseRun(20261498);
      const altarStateBase: RunState = {
        ...altarBase,
        altarMode: true,
        pendingAltarId: 'altar_sparse_1',
        dungeon: {
          ...altarBase.dungeon,
          altars: [
            {
              id: 'altar_sparse_1',
              pos: { x: 1, y: 1 },
              kind: 'vitality_pact',
              hpCostPct: 25,
              used: false,
            },
          ],
        },
      };
      const altarIgnoredEv: SimEvent = {
        type: 'action_ignored',
        inputType: 'choose_altar',
        reason: 'insufficient_hp',
      };
      const altarSpy = createSparseArraySpy<SimEvent>(
        HUGE_SPARSE_LEN,
        { 0: altarIgnoredEv },
        LAST_EVENTS_CAP,
      );
      const { state: altarState, getLastEventsReads: getAltarReads } =
        makeSingleReadStateWithEvents(altarStateBase, altarSpy.proxy);
      const altarVm = projectRunStateToViewModel(altarState, { content: CONTENT_PACK });
      expect(altarSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(getAltarReads()).toBe(1);
      expect(altarVm.latestEventLine).toContain('血祭');

      // Exported event helpers directly on 10M sparse arrays
      const helperAttack: SimEvent = {
        type: 'attack_resolved',
        actorUid: activeAlly.uid,
        targetUid: foe.uid,
        skillId: 'basic_strike',
        damage: 9,
        blockedByShield: 0,
        isCrit: false,
        relation: 'neutral',
      };
      const battleEvSpy = createSparseArraySpy<SimEvent>(
        HUGE_SPARSE_LEN,
        { 0: helperAttack },
        LAST_EVENTS_CAP,
      );
      const projectedBattleEvs = projectSimBattleEvents(
        battleEvSpy.proxy,
        5,
        battleBase.party.members,
        2,
      );
      expect(battleEvSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(projectedBattleEvs.length).toBe(1);

      const combatLogSpy = createSparseArraySpy<SimEvent>(
        HUGE_SPARSE_LEN,
        { 0: helperAttack },
        LAST_EVENTS_CAP,
      );
      const projectedLogEvs = projectSimCombatLogEvents(
        combatLogSpy.proxy,
        5,
        battleBase.party.members,
        2,
        {
          content: CONTENT_PACK,
          speciesById: new Map(),
          skillsById: new Map(),
          relicsById: new Map(),
          synergyDefsById: new Map(),
          habitatBySpecies: new Map(),
        } as unknown as Parameters<typeof projectSimCombatLogEvents>[4],
      );
      expect(combatLogSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(projectedLogEvs.length).toBe(1);

      const secretSpy = createSparseArraySpy<SimEvent>(
        HUGE_SPARSE_LEN,
        {
          0: {
            type: 'secret_room_revealed',
            roomId: 'sr_1',
            pos: { x: 1, y: 1 },
          } as unknown as SimEvent,
        },
        LAST_EVENTS_CAP,
      );
      const secretLine = formatSecretRoomWhisperFromEvents(secretSpy.proxy, 7);
      expect(secretSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(secretLine).toContain('隐秘暗室');
    });

    it('bounds gameover settlement lastEvents scans on 10,000,000-length sparse array with single-read state.lastEvents', () => {
      const battleBase = enterFirstBattle(20261499);
      const phaseEv: SimEvent = {
        type: 'phase_changed',
        from: 'battle',
        to: 'gameover',
      };
      const spy = createSparseArraySpy<SimEvent>(HUGE_SPARSE_LEN, { 0: phaseEv }, LAST_EVENTS_CAP);
      const { state, getLastEventsReads } = makeSingleReadStateWithEvents(
        {
          ...battleBase,
          phase: 'gameover',
          battle: null,
          tick: battleBase.tick + 1,
          stats: {
            ...battleBase.stats,
            deathCause: 'corrode',
          },
        },
        spy.proxy,
      );

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(spy.getReadsAtOrAboveCap()).toBe(0);
      expect(getLastEventsReads()).toBe(1);
      expect(vm.settlement?.outcome).toBe('defeat');
    });
  });

  describe('2. [REPRO2] Throwing state.lastEvents getter & hostile element getters never crash uncaught', () => {
    it('survives state.lastEvents getter throwing on read #1 and throwing on read #2 across both entry points', () => {
      const battleBase = enterFirstBattle(20261500);
      const activeAlly = battleBase.party.members[battleBase.party.activeIndex]!;
      const foe = battleBase.battle!.enemies[0]!;

      // Throws on read #1
      const throwingFirst = { ...battleBase, tick: battleBase.tick + 1 } as Record<string, unknown>;
      Object.defineProperty(throwingFirst, 'lastEvents', {
        enumerable: true,
        get() {
          throw new Error('hostile lastEvents read #1');
        },
      });
      expect(() =>
        projectRunStateToViewModel(throwingFirst as unknown as RunState, { content: CONTENT_PACK }),
      ).not.toThrow();
      const src1 = createLiveViewModelSource(() => throwingFirst as unknown as RunState, {
        content: CONTENT_PACK,
      });
      expect(() => src1.getSnapshot()).not.toThrow();

      // Succeeds on read #1, throws on read #2 for attack_resolved, encounters_dispersed, pact_resolved, shield_broken
      const eventsUnderTest: readonly SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: activeAlly.uid,
          targetUid: foe.uid,
          skillId: 'basic_strike',
          damage: 11,
          blockedByShield: 0,
          isCrit: false,
          relation: 'neutral',
        },
        {
          type: 'encounters_dispersed',
          floor: 5,
          count: 2,
          encounterIds: ['a', 'b'],
        },
        {
          type: 'pact_resolved',
          speciesId: foe.speciesId,
          chanceBp: 5000,
          succeeded: true,
          enraged: false,
        },
        {
          type: 'shield_broken',
          targetUid: foe.uid,
        },
      ];

      for (const ev of eventsUnderTest) {
        const { state: directState, getLastEventsReads: getDirectReads } =
          makeSingleReadStateWithEvents({ ...battleBase, tick: battleBase.tick + 2 }, [ev], true);
        expect(() => projectRunStateToViewModel(directState, { content: CONTENT_PACK })).not.toThrow();
        expect(getDirectReads()).toBe(1);

        const { state: liveState, getLastEventsReads: getLiveReads } =
          makeSingleReadStateWithEvents({ ...battleBase, tick: battleBase.tick + 3 }, [ev], true);
        const liveSrc = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
        expect(() => liveSrc.getSnapshot()).not.toThrow();
        expect(getLiveReads()).toBe(1);
      }
    });

    it('survives throwing element getters in lastEvents without losing sibling valid events', () => {
      const battleBase = enterFirstBattle(20261501);
      const activeAlly = battleBase.party.members[battleBase.party.activeIndex]!;
      const foe = battleBase.battle!.enemies[0]!;
      const validAttack: SimEvent = {
        type: 'attack_resolved',
        actorUid: activeAlly.uid,
        targetUid: foe.uid,
        skillId: 'basic_strike',
        damage: 13,
        blockedByShield: 0,
        isCrit: false,
        relation: 'neutral',
      };

      let elem0Reads = 0;
      const hostileArray: unknown[] = new Array(3);
      Object.defineProperty(hostileArray, '0', {
        enumerable: true,
        get() {
          elem0Reads += 1;
          if (elem0Reads > 1) {
            throw new Error('element 0 read twice');
          }
          return validAttack;
        },
      });
      Object.defineProperty(hostileArray, '1', {
        enumerable: true,
        get() {
          throw new Error('element 1 always throws');
        },
      });
      hostileArray[2] = null;

      const state: RunState = {
        ...battleBase,
        tick: battleBase.tick + 1,
        lastEvents: hostileArray as unknown as readonly SimEvent[],
      };

      const source = createLiveViewModelSource(() => state, { content: CONTENT_PACK });
      const vm = source.getSnapshot();
      expect(elem0Reads).toBe(1);
      expect(vm.latestEventLine).toContain('13');
      expect(vm.battle?.recentEvents.length).toBe(1);
    });

    it('survives throwing field getters on sibling events and target events in formatWhisperForEvent', () => {
      const battleBase = enterFirstBattle(20261510);
      const activeAlly = battleBase.party.members[battleBase.party.activeIndex]!;
      const foe = battleBase.battle!.enemies[0]!;

      // Sibling boss_ultimate_unleashed with throwing ultimateId getter must not break attack_resolved whisper
      const hostileSibling: Record<string, unknown> = { type: 'boss_ultimate_unleashed' };
      Object.defineProperty(hostileSibling, 'ultimateId', {
        enumerable: true,
        get() {
          throw new Error('hostile sibling ultimateId');
        },
      });
      const validAttack: SimEvent = {
        type: 'attack_resolved',
        actorUid: activeAlly.uid,
        targetUid: foe.uid,
        skillId: 'basic_strike',
        damage: 16,
        blockedByShield: 0,
        isCrit: false,
        relation: 'neutral',
      };
      const siblingState: RunState = {
        ...battleBase,
        tick: battleBase.tick + 1,
        lastEvents: [hostileSibling as unknown as SimEvent, validAttack],
      };
      expect(() => projectRunStateToViewModel(siblingState, { content: CONTENT_PACK })).not.toThrow();

      // Target event with throwing damage getter fails closed without uncaught exception
      const hostileTarget: Record<string, unknown> = {
        type: 'attack_resolved',
        actorUid: activeAlly.uid,
        targetUid: foe.uid,
        skillId: 'basic_strike',
        blockedByShield: 0,
        isCrit: false,
        relation: 'neutral',
      };
      Object.defineProperty(hostileTarget, 'damage', {
        enumerable: true,
        get() {
          throw new Error('hostile target damage');
        },
      });
      const targetState: RunState = {
        ...battleBase,
        tick: battleBase.tick + 2,
        lastEvents: [hostileTarget as unknown as SimEvent],
      };
      expect(() => projectRunStateToViewModel(targetState, { content: CONTENT_PACK })).not.toThrow();
    });
  });

  describe('3. [REPRO3] createLiveViewModelSource battle tick single-reads state.lastEvents (<= 1x) and ev.type (<= 1x)', () => {
    it('reads state.lastEvents exactly 1x and each ev.type exactly 1x on a battle tick (and 0x more on cached replay)', () => {
      const battleBase = enterFirstBattle(20261502);
      const activeAlly = battleBase.party.members[battleBase.party.activeIndex]!;
      const foe = battleBase.battle!.enemies[0]!;

      const attackTracked = makeCountingTypeEvent<SimEvent>(
        {
          type: 'attack_resolved',
          actorUid: activeAlly.uid,
          targetUid: foe.uid,
          skillId: 'basic_strike',
          damage: 17,
          blockedByShield: 0,
          isCrit: false,
          relation: 'advantage',
        },
        true,
      );
      const shieldTracked = makeCountingTypeEvent<SimEvent>(
        {
          type: 'shield_broken',
          targetUid: foe.uid,
        },
        true,
      );
      const interruptTracked = makeCountingTypeEvent<SimEvent>(
        {
          type: 'boss_charge_interrupted',
          bossUid: foe.uid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 15,
          weaknessApplied: 1,
          vulnerableApplied: 1,
        },
        true,
      );

      const events: readonly SimEvent[] = [
        attackTracked.event,
        shieldTracked.event,
        interruptTracked.event,
      ];
      const { state: battleTickState, getLastEventsReads } = makeSingleReadStateWithEvents(
        { ...battleBase, tick: battleBase.tick + 5 },
        events,
        true,
      );

      let currentState = battleTickState;
      const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });

      const snap1 = source.getSnapshot();
      expect(getLastEventsReads()).toBe(1);
      expect(attackTracked.getTypeReads()).toBe(1);
      expect(shieldTracked.getTypeReads()).toBe(1);
      expect(interruptTracked.getTypeReads()).toBe(1);
      expect(snap1.latestEventLine).toContain('打断成功');
      expect(snap1.battle?.recentEvents.length).toBe(2);
      expect(snap1.battle?.combatLogEvents?.length).toBe(3);

      // Cached same-state call should perform 0 additional reads
      const snap2 = source.getSnapshot();
      expect(snap2).toBe(snap1);
      expect(getLastEventsReads()).toBe(1);
      expect(attackTracked.getTypeReads()).toBe(1);
      expect(shieldTracked.getTypeReads()).toBe(1);
      expect(interruptTracked.getTypeReads()).toBe(1);

      // Verify projectRunStateToViewModel directly also reads state.lastEvents 1x and ev.type 1x
      const attackDirect = makeCountingTypeEvent<SimEvent>(
        {
          type: 'attack_resolved',
          actorUid: activeAlly.uid,
          targetUid: foe.uid,
          skillId: 'basic_strike',
          damage: 19,
          blockedByShield: 0,
          isCrit: false,
          relation: 'neutral',
        },
        true,
      );
      const { state: directState, getLastEventsReads: getDirectReads } =
        makeSingleReadStateWithEvents(
          { ...battleBase, tick: battleBase.tick + 6 },
          [attackDirect.event],
          true,
        );
      const directVm = projectRunStateToViewModel(directState, { content: CONTENT_PACK });
      expect(getDirectReads()).toBe(1);
      expect(attackDirect.getTypeReads()).toBe(1);
      expect(directVm.latestEventLine).toContain('19');
    });
  });

  describe('4. [REPRO5A] Sparse skillIds capped at <= 64 across liveAdapter', () => {
    it('caps active ally and enemy sparse 10M skillIds at <= 64 during battle projection (0 reads >= 64)', () => {
      const battleBase = enterFirstBattle(20261503);
      const activeIdx = battleBase.party.activeIndex;
      const allySkillSpy = createSparseArraySpy<string>(
        HUGE_SPARSE_LEN,
        { 0: 'basic_strike', 1: 'probe_weakness' },
        SKILL_IDS_CAP,
      );
      const enemySkillSpy = createSparseArraySpy<string>(
        HUGE_SPARSE_LEN,
        { 0: 'basic_strike' },
        SKILL_IDS_CAP,
      );

      const patchedMembers: readonly CreatureInstance[] = battleBase.party.members.map((m, idx) =>
        idx === activeIdx ? { ...m, skillIds: allySkillSpy.proxy } : m,
      );
      const patchedBattle: BattleState = {
        ...battleBase.battle!,
        enemies: battleBase.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, skillIds: enemySkillSpy.proxy } : e,
        ),
      };
      const sparseBattleState: RunState = {
        ...battleBase,
        tick: battleBase.tick + 1,
        party: { ...battleBase.party, members: patchedMembers },
        battle: patchedBattle,
      };

      const vm = projectRunStateToViewModel(sparseBattleState, { content: CONTENT_PACK });
      expect(allySkillSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(allySkillSpy.getMaxIndexTouched()).toBeLessThan(SKILL_IDS_CAP);
      expect(enemySkillSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(enemySkillSpy.getMaxIndexTouched()).toBeLessThan(SKILL_IDS_CAP);
      expect(vm.battle?.activeSkills?.length ?? 0).toBeGreaterThanOrEqual(2);

      const source = createLiveViewModelSource(() => sparseBattleState, { content: CONTENT_PACK });
      const liveVm = source.getSnapshot();
      expect(allySkillSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(enemySkillSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(liveVm.battle?.activeSkills?.length).toBe(vm.battle?.activeSkills?.length);
    });

    it('caps explore party & walkExplorePartySnap sparse 10M skillIds at <= 64 (0 reads >= 64)', () => {
      const base = makeBaseRun(20261504);
      const spy0 = createSparseArraySpy<string>(
        HUGE_SPARSE_LEN,
        { 0: 'basic_strike' },
        SKILL_IDS_CAP,
      );
      const spy1 = createSparseArraySpy<string>(
        HUGE_SPARSE_LEN,
        { 0: 'basic_strike' },
        SKILL_IDS_CAP,
      );
      let state: RunState = {
        ...base,
        party: {
          ...base.party,
          members: base.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, skillIds: spy0.proxy }
              : idx === 1
                ? { ...m, skillIds: spy1.proxy }
                : m,
          ),
        },
      };
      const source = createLiveViewModelSource(() => state, { content: CONTENT_PACK });
      const snap1 = source.getSnapshot();
      expect(spy0.getReadsAtOrAboveCap()).toBe(0);
      expect(spy1.getReadsAtOrAboveCap()).toBe(0);

      // Advance one tick so walkExplorePartySnap compares against cached snap!
      state = {
        ...state,
        tick: state.tick + 1,
        lastEvents: [{ type: 'waited', tick: state.tick + 1 }],
      };
      const snap2 = source.getSnapshot();
      expect(spy0.getReadsAtOrAboveCap()).toBe(0);
      expect(spy1.getReadsAtOrAboveCap()).toBe(0);
      expect(snap2.party.length).toBe(snap1.party.length);
    });

    it('caps codex species sparse 10M skillIds at <= 64 and survives throwing skillIds getter', () => {
      const base = makeBaseRun(20261505);
      const firstSpecies = CONTENT_PACK.species[0]!;
      const codexSkillSpy = createSparseArraySpy<string>(
        HUGE_SPARSE_LEN,
        { 0: firstSpecies.skillIds[0] ?? 'basic_strike' },
        SKILL_IDS_CAP,
      );
      const customContent = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.map((sp, idx) =>
          idx === 0 ? { ...sp, skillIds: codexSkillSpy.proxy } : sp,
        ),
      };
      const discoveredState: RunState = {
        ...base,
        codex: {
          ...base.codex,
          entries: {
            ...base.codex.entries,
            [firstSpecies.id]: {
              speciesId: firstSpecies.id,
              seenCount: 1,
              pactedCount: 0,
              discoveredAffixes: [],
            },
          },
        },
      };
      const vm = projectRunStateToViewModel(discoveredState, { content: customContent });
      expect(codexSkillSpy.getReadsAtOrAboveCap()).toBe(0);
      expect(codexSkillSpy.getMaxIndexTouched()).toBeLessThan(SKILL_IDS_CAP);
      expect(vm.codex.entries.find((e) => e.speciesId === firstSpecies.id)?.discovered).toBe(true);

      // Throwing skillIds getter fails closed cleanly
      const throwingMember = { ...base.party.members[0]! } as Record<string, unknown>;
      Object.defineProperty(throwingMember, 'skillIds', {
        enumerable: true,
        get() {
          throw new Error('hostile skillIds getter');
        },
      });
      const throwingState: RunState = {
        ...base,
        party: {
          ...base.party,
          members: [throwingMember as unknown as CreatureInstance, ...base.party.members.slice(1)],
        },
      };
      expect(() =>
        projectRunStateToViewModel(throwingState, { content: CONTENT_PACK }),
      ).not.toThrow();
    });
  });

  describe('5. Re-entrancy and behavioral parity checks', () => {
    it('re-entrant projection inside battle lastEvents getter does not corrupt outer snapEvents / snapEvTypes', () => {
      const battleBase = enterFirstBattle(20261506);
      const activeAlly = battleBase.party.members[battleBase.party.activeIndex]!;
      const foe = battleBase.battle!.enemies[0]!;
      const innerState: RunState = {
        ...makeBaseRun(20261507),
        tick: 99,
        lastEvents: [{ type: 'waited', tick: 99 }],
      };

      let innerWhisper: string | null = null;
      const reentrantAttack: Record<string, unknown> = {
        type: 'attack_resolved',
        actorUid: activeAlly.uid,
        targetUid: foe.uid,
        skillId: 'basic_strike',
        blockedByShield: 0,
        isCrit: false,
        relation: 'neutral',
        remainingHp: Math.max(1, foe.hp - 21),
      };
      Object.defineProperty(reentrantAttack, 'damage', {
        enumerable: true,
        get() {
          if (innerWhisper === null) {
            innerWhisper =
              projectRunStateToViewModel(innerState, { content: CONTENT_PACK }).latestEventLine ??
              '';
          }
          return 21;
        },
      });

      const outerState: RunState = {
        ...battleBase,
        tick: battleBase.tick + 1,
        lastEvents: [reentrantAttack as unknown as SimEvent],
      };
      const outerVm = projectRunStateToViewModel(outerState, { content: CONTENT_PACK });
      expect(innerWhisper).toContain('原地敛息');
      expect(outerVm.latestEventLine).toContain('21');
      expect(outerVm.battle?.recentEvents[0]?.value).toBe(21);
    });

    it('preserves behavioral parity for encounters_dispersed suppression when boss_defeated is present and pact_resolved same-turn ally KO', () => {
      const base = makeBaseRun(20261508);
      const suppressedState: RunState = {
        ...base,
        floor: 5,
        maxFloors: 5,
        tick: 30,
        lastEvents: [
          {
            type: 'boss_defeated',
            bossUid: 'boss_5',
            archetypeId: 'f5_warden_brazier',
            floor: 5,
            finalPhase: 3,
            outcome: 'slain',
            partyHealAmount: 0,
            relicRewardGranted: false,
          },
          {
            type: 'encounters_dispersed',
            floor: 5,
            count: 4,
            encounterIds: ['a', 'b', 'c', 'd'],
          },
        ],
      };
      const suppressedVm = projectRunStateToViewModel(suppressedState, { content: CONTENT_PACK });
      expect(suppressedVm.latestEventLine).toContain('余孽尽散 4 处');

      const battleBase = enterFirstBattle(20261509);
      const ally0 = battleBase.party.members[0]!;
      const foe = battleBase.battle!.enemies[0]!;
      const pactKoState: RunState = {
        ...battleBase,
        tick: battleBase.tick + 1,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: foe.speciesId,
            chanceBp: 7000,
            succeeded: true,
            enraged: false,
          },
          {
            type: 'unit_fainted',
            uid: ally0.uid,
            side: 'player',
          },
        ],
      };
      const pactKoVm = projectRunStateToViewModel(pactKoState, { content: CONTENT_PACK });
      expect(pactKoVm.latestEventLine).toContain('结契成功');
      expect(pactKoVm.latestEventLine).toContain('力竭退场');
    });
  });
});
