import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { stateHash as hashValue } from '../src/sim/hash';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

function createRealRun(seed = 20270319): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    dedupeFloorEncounters: true,
    battleRewardMode: true,
    relicSynergyMode: true,
    eliteTrialMode: true,
    altarMode: true,
    secretRoomMode: true,
  });
}

function enterNormalFloor1Battle(baseRun: RunState, encounter?: EncounterNode): RunState {
  const target = encounter ?? baseRun.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  if (target === undefined) {
    throw new Error('Expected at least one unresolved non-boss encounter');
  }
  const { width, height, tiles } = baseRun.dungeon;
  const spot = DIRS.find((d) => {
    const px = target.pos.x - d.dx;
    const py = target.pos.y - d.dy;
    return (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall' &&
      !(baseRun.dungeon.eliteTrials ?? []).some((t) => !t.resolved && t.pos.x === px && t.pos.y === py)
    );
  });
  if (spot === undefined) {
    throw new Error(`No walkable adjacent cell for encounter ${target.id}`);
  }
  const staged: RunState = {
    ...baseRun,
    dungeon: {
      ...baseRun.dungeon,
      playerPos: { x: target.pos.x - spot.dx, y: target.pos.y - spot.dy },
      encounters: baseRun.dungeon.encounters.map((enc) =>
        enc.id === target.id ? enc : { ...enc, resolved: true },
      ),
    },
  };
  const entered = step(staged, { type: 'move', dir: spot.dir }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase entering encounter ${target.id}`);
  }
  return entered;
}

function buildTwoFoeBattleState(): RunState {
  const baseBattle = enterNormalFloor1Battle(createRealRun(20270319));
  const b = baseBattle.battle!;
  const foe0: CreatureInstance = {
    ...b.enemies[0]!,
    uid: 'foe_front_0',
    row: 'front',
    hp: 40,
    maxHp: 60,
    weakness: 0,
    hostility: 2,
  };
  const foe1: CreatureInstance = {
    ...b.enemies[0]!,
    uid: 'foe_back_1',
    row: 'back',
    hp: 45,
    maxHp: 60,
    weakness: 1,
    hostility: 4,
  };
  return {
    ...baseBattle,
    floorHostility: 6,
    battle: {
      ...b,
      isBoss: false,
      allowEvade: true,
      turn: 2,
      pactTargetUid: foe0.uid,
      enemies: [foe0, foe1],
      maxPactAttempts: 3,
      pactAttempts: 1,
    },
  };
}

describe('[AUD-11F-5][P2] sim/hash single-read TOCTOU & unbounded sparse-array guards', () => {
  it('1a. reads each own enumerable property strictly once (including undefined and nested/null-proto objects)', () => {
    const counts = { a: 0, b: 0, c: 0, nested: 0, inner: 0 };
    const innerObj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(innerObj, 'inner', {
      enumerable: true,
      get() {
        counts.inner += 1;
        return 7;
      },
    });

    const obj: Record<string, unknown> = {};
    Object.defineProperty(obj, 'c', {
      enumerable: true,
      get() {
        counts.c += 1;
        return 'night';
      },
    });
    Object.defineProperty(obj, 'b', {
      enumerable: true,
      get() {
        counts.b += 1;
        return undefined;
      },
    });
    Object.defineProperty(obj, 'a', {
      enumerable: true,
      get() {
        counts.a += 1;
        return 42;
      },
    });
    Object.defineProperty(obj, 'nested', {
      enumerable: true,
      get() {
        counts.nested += 1;
        return innerObj;
      },
    });

    const actual = hashValue(obj);
    expect(counts).toEqual({ a: 1, b: 1, c: 1, nested: 1, inner: 1 });
    expect(actual).toBe(hashValue({ a: 42, c: 'night', nested: { inner: 7 } }));
    expect(actual).toBe(
      hashValue({ a: 42, b: undefined, c: 'night', nested: { inner: 7, drop: undefined } }),
    );
    // Also verify sim/index stateHash matches sim/hash on a real RunState
    const sampleRun = createRealRun(20270319);
    expect(stateHash(sampleRun)).toBe(hashValue(sampleRun));
  });

  it('1b. closes double-read TOCTOU on 1-shot & flipping getters while preserving { x: undefined } === {}', () => {
    expect(hashValue({ x: undefined })).toBe(hashValue({}));

    // Flipping getter: read #1 => 1, read #2 => undefined
    let flip1Reads = 0;
    const flipDefinedToUndef: Record<string, unknown> = {};
    Object.defineProperty(flipDefinedToUndef, 'x', {
      enumerable: true,
      get() {
        flip1Reads += 1;
        return flip1Reads === 1 ? 1 : undefined;
      },
    });
    expect(hashValue(flipDefinedToUndef)).toBe(hashValue({ x: 1 }));
    expect(flip1Reads).toBe(1);

    // Flipping getter: read #1 => undefined, read #2 => 1
    let flip2Reads = 0;
    const flipUndefToDefined: Record<string, unknown> = {};
    Object.defineProperty(flipUndefToDefined, 'x', {
      enumerable: true,
      get() {
        flip2Reads += 1;
        return flip2Reads === 1 ? undefined : 1;
      },
    });
    expect(hashValue(flipUndefToDefined)).toBe(hashValue({}));
    expect(flip2Reads).toBe(1);

    // 1-shot getter that throws on a second read
    let oneShotReads = 0;
    const oneShotObj: Record<string, unknown> = {};
    Object.defineProperty(oneShotObj, 'shot', {
      enumerable: true,
      get() {
        oneShotReads += 1;
        if (oneShotReads > 1) {
          throw new Error('one-shot getter read twice');
        }
        return 99;
      },
    });
    expect(hashValue(oneShotObj)).toBe(hashValue({ shot: 99 }));
    expect(oneShotReads).toBe(1);
  });

  it('1c. rejects huge sparse arrays (length = 1e9 and above limit) with pure-ASCII RangeError in <50ms', () => {
    const hugeSparse: unknown[] = [];
    hugeSparse.length = 1e9;

    const t0 = performance.now();
    let caught: unknown = null;
    try {
      hashValue(hugeSparse);
    } catch (err) {
      caught = err;
    }
    const elapsedMs = performance.now() - t0;

    expect(caught).toBeInstanceOf(RangeError);
    expect(elapsedMs).toBeLessThan(50);
    const msg = (caught as Error).message;
    expect(msg.length).toBeGreaterThan(0);
    expect(msg).toMatch(/^[\x20-\x7e]+$/);

    // Nested huge sparse array must also fail fast
    const t1 = performance.now();
    expect(() => hashValue({ nested: { arr: hugeSparse } })).toThrow(RangeError);
    expect(performance.now() - t1).toBeLessThan(50);

    // Just over limit (1_000_001) also rejected cleanly
    const overLimitSparse: unknown[] = [];
    overLimitSparse.length = 1_000_001;
    expect(() => hashValue(overLimitSparse)).toThrow(RangeError);

    // Small sparse array remains valid and canonical
    const smallSparse: unknown[] = [];
    smallSparse[0] = 1;
    smallSparse[2] = 3;
    expect(hashValue(smallSparse)).toBe(hashValue([1, undefined, 3]));
  });

  it('1d. rejects invalid Proxy array lengths and excessive nesting depth while preserving purity & simApi surface', () => {
    for (const badLen of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
      const badArrayProxy = new Proxy([] as unknown[], {
        get(target, prop, receiver) {
          if (prop === 'length') {
            return badLen;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      expect(() => hashValue(badArrayProxy), `badLen=${String(badLen)}`).toThrow(RangeError);
    }

    // Excessive nesting depth fails cleanly with RangeError
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 600; i += 1) {
      deep = { next: deep };
    }
    expect(() => hashValue(deep)).toThrow(RangeError);

    // TypedArrays / ArrayBuffer / circular refs still throw TypeError
    expect(() => hashValue(new Uint8Array([1, 2, 3]))).toThrow(TypeError);
    expect(() => hashValue(new ArrayBuffer(8))).toThrow(TypeError);

    // Purity & simApi contract checks on src/sim/hash.ts
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
    const hashSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src', 'sim', 'hash.ts'),
      'utf8',
    );
    expect(hashSrc).toMatch(/^[\t\r\n\x20-\x7e]+$/);
    expect(hashSrc).not.toMatch(/\b(?:Math\.random|Date\.now|localeCompare|window|document|process|Buffer)\b/);
    expect(hashSrc).not.toMatch(/(?:from|import|require)\s*\(?['"](?:\.\.\/)+data|phaser|node:/i);
  });
});

describe('[AUD-11F-6][P2] liveAdapter projectBattle turn, isBoss, and finite-HP guards', () => {
  it('2a. sanitizes corrupted battle.turn (NaN, Infinity, -Infinity, negative, fractional, non-number) consistently across direct projection and live source', () => {
    const base = buildTwoFoeBattleState();
    const cases: readonly { readonly label: string; readonly rawTurn: unknown; readonly expected: number }[] = [
      { label: 'NaN', rawTurn: Number.NaN, expected: 0 },
      { label: '+Infinity', rawTurn: Number.POSITIVE_INFINITY, expected: 0 },
      { label: '-Infinity', rawTurn: Number.NEGATIVE_INFINITY, expected: 0 },
      { label: 'negative -3', rawTurn: -3, expected: 0 },
      { label: '-0', rawTurn: -0, expected: 0 },
      { label: 'fractional 2.9', rawTurn: 2.9, expected: 2 },
      { label: 'undefined', rawTurn: undefined, expected: 0 },
      { label: 'string "4"', rawTurn: '4', expected: 0 },
      { label: 'valid 1', rawTurn: 1, expected: 1 },
      { label: 'valid 5', rawTurn: 5, expected: 5 },
    ];

    for (const tc of cases) {
      const state: RunState = {
        ...base,
        battle: {
          ...base.battle!,
          turn: tc.rawTurn as number,
        },
      };
      const directVm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const liveVm = createLiveViewModelSource(() => state, { content: CONTENT_PACK }).getSnapshot();

      expect(directVm.battle, tc.label).not.toBeNull();
      expect(directVm.battle!.turn, tc.label).toBe(tc.expected);
      expect(Object.is(directVm.battle!.turn, -0), tc.label).toBe(false);
      expect(Number.isInteger(directVm.battle!.turn), tc.label).toBe(true);
      expect(liveVm, tc.label).toEqual(directVm);
    }

    // Single-read TOCTOU check on battle.turn inside projectBattle
    let turnReadsInProjectBattle = 0;
    const flippingBattle: Record<string, unknown> = { ...base.battle! };
    delete flippingBattle.turn;
    Object.defineProperty(flippingBattle, 'turn', {
      enumerable: true,
      get() {
        if (!(new Error().stack ?? '').includes('projectBattle')) {
          return 3;
        }
        turnReadsInProjectBattle += 1;
        return turnReadsInProjectBattle === 1 ? 3 : Number.NaN;
      },
    });
    const flipTurnState: RunState = {
      ...base,
      battle: flippingBattle as unknown as RunState['battle'],
    };
    const flipTurnVm = projectRunStateToViewModel(flipTurnState, { content: CONTENT_PACK });
    expect(turnReadsInProjectBattle).toBe(1);
    expect(flipTurnVm.battle!.turn).toBe(3);
  });

  it('2b. coerces battle.isBoss to strict boolean consistently across isBoss, canFlee, and foe.isBoss (and single-reads in projectBattle)', () => {
    const base = buildTwoFoeBattleState();
    const nonTrueCases: readonly { readonly label: string; readonly rawIsBoss: unknown }[] = [
      { label: 'false', rawIsBoss: false },
      { label: 'undefined', rawIsBoss: undefined },
      { label: 'null', rawIsBoss: null },
      { label: '0', rawIsBoss: 0 },
      { label: 'empty string', rawIsBoss: '' },
      { label: 'string "false"', rawIsBoss: 'false' },
      { label: 'string "yes"', rawIsBoss: 'yes' },
      { label: 'number 1', rawIsBoss: 1 },
      { label: 'object', rawIsBoss: {} },
    ];

    for (const tc of nonTrueCases) {
      const state: RunState = {
        ...base,
        battle: {
          ...base.battle!,
          isBoss: tc.rawIsBoss as boolean,
          allowEvade: true,
        },
      };
      const directVm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const liveVm = createLiveViewModelSource(() => state, { content: CONTENT_PACK }).getSnapshot();

      expect(typeof directVm.battle!.isBoss, tc.label).toBe('boolean');
      expect(directVm.battle!.isBoss, tc.label).toBe(false);
      expect(directVm.battle!.canFlee, tc.label).toBe(true);
      expect(directVm.battle!.foes.every((f) => f.isBoss === false), tc.label).toBe(true);
      expect(liveVm, tc.label).toEqual(directVm);
    }

    // Positive control: strict true
    const bossState: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        isBoss: true,
        allowEvade: true,
      },
    };
    const bossVm = projectRunStateToViewModel(bossState, { content: CONTENT_PACK });
    expect(bossVm.battle!.isBoss).toBe(true);
    expect(bossVm.battle!.canFlee).toBe(false);
    expect(bossVm.battle!.foes[0]!.isBoss).toBe(true);

    // Single-read TOCTOU check on battle.isBoss inside projectBattle
    let isBossReadsInProjectBattle = 0;
    const flippingBattle: Record<string, unknown> = { ...base.battle!, allowEvade: true };
    delete flippingBattle.isBoss;
    Object.defineProperty(flippingBattle, 'isBoss', {
      enumerable: true,
      get() {
        if (!(new Error().stack ?? '').includes('projectBattle')) {
          return true;
        }
        isBossReadsInProjectBattle += 1;
        return isBossReadsInProjectBattle === 1 ? true : false;
      },
    });
    const flipBossState: RunState = {
      ...base,
      battle: flippingBattle as unknown as RunState['battle'],
    };
    const flipBossVm = projectRunStateToViewModel(flipBossState, { content: CONTENT_PACK });
    expect(isBossReadsInProjectBattle).toBe(1);
    expect(flipBossVm.battle!.isBoss).toBe(true);
    expect(flipBossVm.battle!.canFlee).toBe(false);
    expect(flipBossVm.battle!.foes[0]!.isBoss).toBe(true);
  });

  it('2c. treats hp: Infinity enemies consistently as non-living across livingFrontIdx, defaultRawPactTarget, foes, turnOrder, and livingFoeCount', () => {
    const base = buildTwoFoeBattleState();
    const foeInfFront: CreatureInstance = {
      ...base.battle!.enemies[0]!,
      uid: 'foe_inf_front',
      row: 'front',
      hp: Number.POSITIVE_INFINITY,
    };
    const foeAliveBack: CreatureInstance = {
      ...base.battle!.enemies[1]!,
      uid: 'foe_alive_back',
      row: 'back',
      hp: 45,
    };
    const stateInfFirst: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        pactTargetUid: foeInfFront.uid,
        enemies: [foeInfFront, foeAliveBack],
      },
    };

    const vm = projectRunStateToViewModel(stateInfFirst, { content: CONTENT_PACK });
    const liveVm = createLiveViewModelSource(() => stateInfFirst, { content: CONTENT_PACK }).getSnapshot();
    expect(liveVm).toEqual(vm);

    const battle = vm.battle!;
    // livingFrontIdx & firstLivingIdx must skip hp: Infinity -> foeAliveBack is active, not foeInfFront
    expect(battle.foes[0]!.instanceId).toBe('foe_inf_front');
    expect(battle.foes[0]!.hp).toBe(0);
    expect(Number.isFinite(battle.foes[0]!.hp)).toBe(true);
    expect(battle.foes[0]!.isActive).toBe(false);
    expect(battle.foes[1]!.instanceId).toBe('foe_alive_back');
    expect(battle.foes[1]!.hp).toBe(45);
    expect(battle.foes[1]!.isActive).toBe(true);

    // defaultRawPactTarget must skip hp: Infinity even when pactTargetUid matches it
    expect(battle.binding).not.toBeNull();
    expect(battle.binding!.targetInstanceId).toBe('foe_alive_back');
    expect(battle.hasExplicitTarget).toBeUndefined();

    // livingFoeCount and turnOrder must exclude hp: Infinity
    expect(battle.livingFoeCount).toBe(1);
    const foeTurnIds = (battle.turnOrder ?? [])
      .filter((slot) => slot.side === 'foe')
      .map((slot) => slot.instanceId);
    expect(foeTurnIds).toEqual(['foe_alive_back']);

    // Explicitly selecting the hp: Infinity foe at index 0 still falls back to living foe_alive_back
    const vmSelectedInf = projectRunStateToViewModel(stateInfFirst, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmSelectedInf.battle!.hasExplicitTarget).toBeUndefined();
    expect(vmSelectedInf.battle!.binding!.targetInstanceId).toBe('foe_alive_back');

    // Second front-row foe with finite HP is picked by livingFrontIdx when first front foe has hp: Infinity
    const foeAliveFront: CreatureInstance = {
      ...foeAliveBack,
      uid: 'foe_alive_front',
      row: 'front',
      hp: 50,
    };
    const stateTwoFront: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        pactTargetUid: foeInfFront.uid,
        enemies: [foeInfFront, foeAliveFront],
      },
    };
    const vmTwoFront = projectRunStateToViewModel(stateTwoFront, { content: CONTENT_PACK });
    expect(vmTwoFront.battle!.foes[0]!.isActive).toBe(false);
    expect(vmTwoFront.battle!.foes[1]!.isActive).toBe(true);
    expect(vmTwoFront.battle!.livingFoeCount).toBe(1);
    expect(vmTwoFront.battle!.binding!.targetInstanceId).toBe('foe_alive_front');

    // All-non-finite enemies -> livingFoeCount === 0, turnOrder has 0 foes, binding targetHp === 0, foes[i].hp === 0
    const allNonFiniteState: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        enemies: [
          foeInfFront,
          { ...foeAliveBack, uid: 'foe_nan_back', hp: Number.NaN },
        ],
      },
    };
    const vmAllBad = projectRunStateToViewModel(allNonFiniteState, { content: CONTENT_PACK });
    expect(vmAllBad.battle!.foes[0]!.hp).toBe(0);
    expect(vmAllBad.battle!.foes[1]!.hp).toBe(0);
    expect(vmAllBad.battle!.livingFoeCount).toBe(0);
    expect((vmAllBad.battle!.turnOrder ?? []).filter((slot) => slot.side === 'foe')).toEqual([]);
    expect(vmAllBad.battle!.binding!.targetHp).toBe(0);

    // Active ally with hp: Infinity must also be treated as non-living and sanitized to hp === 0
    const infActiveAllyState: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: base.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: Number.POSITIVE_INFINITY } : m,
        ),
      },
    };
    const vmInfAlly = projectRunStateToViewModel(infActiveAllyState, { content: CONTENT_PACK });
    expect(vmInfAlly.battle!.allies[0]!.hp).toBe(0);
    expect(vmInfAlly.party[0]!.hp).toBe(0);
    expect(vmInfAlly.battle!.activeSkills).toEqual([]);
    expect((vmInfAlly.battle!.turnOrder ?? []).filter((slot) => slot.side === 'ally')).toEqual([]);

    // Positive finite fractional hp (e.g., 0.5) is preserved, while negative / -0 sanitize cleanly to +0
    const edgeHpState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 0.5 } : idx === 1 ? { ...m, hp: -0 } : { ...m, hp: -7 },
        ),
      },
      battle: {
        ...base.battle!,
        enemies: [
          { ...foeAliveBack, uid: 'foe_frac', row: 'front', hp: 0.5 },
          { ...foeAliveBack, uid: 'foe_neg', row: 'back', hp: -3 },
        ],
      },
    };
    const vmEdgeHp = projectRunStateToViewModel(edgeHpState, { content: CONTENT_PACK });
    expect(vmEdgeHp.battle!.allies[0]!.hp).toBe(0.5);
    expect(vmEdgeHp.battle!.allies[1]!.hp).toBe(0);
    expect(Object.is(vmEdgeHp.battle!.allies[1]!.hp, -0)).toBe(false);
    expect(vmEdgeHp.battle!.allies[2]!.hp).toBe(0);
    expect(vmEdgeHp.battle!.foes[0]!.hp).toBe(0.5);
    expect(vmEdgeHp.battle!.foes[1]!.hp).toBe(0);
    expect(vmEdgeHp.battle!.livingFoeCount).toBe(1);
  });

  it('2d. single-reads enemy.hp inside projectBattle (including clear_adds bondCondition) without TOCTOU divergence', () => {
    const base = buildTwoFoeBattleState();
    let hpReadsInProjectBattle = 0;
    const baseFoe0 = base.battle!.enemies[0]!;
    const flippingFoe0: Record<string, unknown> = { ...baseFoe0 };
    delete flippingFoe0.hp;
    Object.defineProperty(flippingFoe0, 'hp', {
      enumerable: true,
      get() {
        if (!(new Error().stack ?? '').includes('projectBattle')) {
          return 40;
        }
        hpReadsInProjectBattle += 1;
        return hpReadsInProjectBattle === 1 ? 40 : Number.POSITIVE_INFINITY;
      },
    });
    const state: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        pactTargetUid: baseFoe0.uid,
        enemies: [flippingFoe0 as unknown as CreatureInstance, base.battle!.enemies[1]!],
      },
    };

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(hpReadsInProjectBattle).toBe(1);
    expect(vm.battle!.foes[0]!.hp).toBe(40);
    expect(vm.battle!.foes[0]!.isActive).toBe(true);
    expect(vm.battle!.livingFoeCount).toBe(2);
    expect(vm.battle!.binding!.targetInstanceId).toBe(baseFoe0.uid);
    expect(vm.battle!.hasExplicitTarget).toBe(true);

    // [P2-1] clear_adds bondCondition must NOT re-read raw battle.enemies / enemy.hp inside projectBattle
    const baseFoe1 = base.battle!.enemies[1]!;
    const clearAddsPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === baseFoe0.speciesId || sp.id === baseFoe1.speciesId
          ? { ...sp, bondCondition: { kind: 'clear_adds' as const } }
          : sp,
      ),
    };

    for (const flippedSecondVal of [Number.POSITIVE_INFINITY, 0] as const) {
      for (const targetSelection of [undefined, 1] as const) {
        let clearAddsFoe0Reads = 0;
        let clearAddsFoe1Reads = 0;
        const flip0: Record<string, unknown> = { ...baseFoe0 };
        delete flip0.hp;
        Object.defineProperty(flip0, 'hp', {
          enumerable: true,
          get() {
            if (!(new Error().stack ?? '').includes('projectBattle')) {
              return 40;
            }
            clearAddsFoe0Reads += 1;
            return clearAddsFoe0Reads === 1 ? 40 : flippedSecondVal;
          },
        });
        const flip1: Record<string, unknown> = { ...baseFoe1 };
        delete flip1.hp;
        Object.defineProperty(flip1, 'hp', {
          enumerable: true,
          get() {
            if (!(new Error().stack ?? '').includes('projectBattle')) {
              return 45;
            }
            clearAddsFoe1Reads += 1;
            return clearAddsFoe1Reads === 1 ? 45 : flippedSecondVal;
          },
        });

        const clearAddsState: RunState = {
          ...base,
          battle: {
            ...base.battle!,
            pactTargetUid: baseFoe0.uid,
            pactFactors: {
              ...base.battle!.pactFactors,
              bondCondition: { kind: 'clear_adds' },
              conditionMet: false,
            },
            enemies: [
              flip0 as unknown as CreatureInstance,
              flip1 as unknown as CreatureInstance,
            ],
          },
        };

        const label = `clear_adds-flip-${String(flippedSecondVal)}-sel-${String(targetSelection)}`;
        const clearAddsVm = projectRunStateToViewModel(clearAddsState, {
          content: clearAddsPack,
          selectedTargetIndex: targetSelection,
        });

        expect(clearAddsFoe0Reads, `${label}: foe0 reads`).toBe(1);
        expect(clearAddsFoe1Reads, `${label}: foe1 reads`).toBe(1);
        expect(clearAddsVm.battle!.foes[0]!.bondStatusBadge, label).toEqual({
          label: '余1随',
          met: false,
        });
        expect(clearAddsVm.battle!.foes[1]!.bondStatusBadge, label).toEqual({
          label: '余1随',
          met: false,
        });
        expect(clearAddsVm.battle!.binding!.bondConditionProgress, label).toBe('余 1 随从');
        expect(clearAddsVm.battle!.binding!.conditionMet, label).toBe(false);
        expect(clearAddsVm.battle!.livingFoeCount, label).toBe(2);
      }
    }

    // [P2-2] projectUnit single-reads unit.hp on an explore-phase party member
    const exploreRun = createRealRun(20270319);
    let exploreMemberHpReads = 0;
    const baseExploreAlly = exploreRun.party.members[0]!;
    const flippingExploreAlly: Record<string, unknown> = { ...baseExploreAlly };
    delete flippingExploreAlly.hp;
    Object.defineProperty(flippingExploreAlly, 'hp', {
      enumerable: true,
      get() {
        if (!(new Error().stack ?? '').includes('projectUnit')) {
          return 30;
        }
        exploreMemberHpReads += 1;
        return exploreMemberHpReads === 1 ? 30 : Number.POSITIVE_INFINITY;
      },
    });
    const exploreFlipState: RunState = {
      ...exploreRun,
      party: {
        ...exploreRun.party,
        members: [
          flippingExploreAlly as unknown as CreatureInstance,
          ...exploreRun.party.members.slice(1),
        ],
      },
    };
    const exploreVm = projectRunStateToViewModel(exploreFlipState, { content: CONTENT_PACK });
    expect(exploreMemberHpReads).toBe(1);
    expect(exploreVm.party[0]!.hp).toBe(30);
  });
});
