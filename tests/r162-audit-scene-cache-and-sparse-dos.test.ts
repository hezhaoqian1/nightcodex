import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { findForbiddenTerm } from '../src/data/validate';
import {
  resolveBackRowSnipeKeys,
  resolveBattleUnits,
} from '../src/scenes/ExploreScene';
import {
  buildStageDungeonView,
  countValidRelics,
  findLastValidRelicId,
  formatBackSnipeKeyPrefix,
} from '../src/scenes/exploreSceneHelpers';
import type { FloorThemeRuntimeState, SecretRoomNode } from '../src/sim/index';
import type { BattleView, DungeonView, MinimapCellView, UnitView } from '../src/ui/viewModel';

interface MutableSnipeSkill {
  name: string;
  rowTarget?: 'front' | 'back';
  keyHint?: string;
  key?: string;
}

function makeUnit(
  instanceId: string,
  side: 'ally' | 'foe',
  row: 'front' | 'back',
  hp: number,
  isActive = row === 'front',
): UnitView {
  return {
    instanceId,
    speciesId: side === 'ally' ? 'echo_eave' : 'corrode_moss',
    name: instanceId,
    clan: side === 'ally' ? 'echo' : 'corrode',
    element: side === 'ally' ? 'metal' : 'wood',
    side,
    row,
    isActive,
    isBoss: false,
    hp,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 20,
    charge: 0,
    maxCharge: null,
    spd: 12,
    statuses: [],
    affixes: [],
  };
}

function makeBattleView(allies: UnitView[], foes: UnitView[]): BattleView {
  return {
    turn: 1,
    allies,
    foes,
    activeSkills: [],
    turnOrder: [],
    recentEvents: [],
    enemyIntents: [],
    canSwitch: true,
    canBind: false,
    canDisengage: true,
    binding: null,
  } as unknown as BattleView;
}

function makeBaseDungeon(cells: MinimapCellView[], width = 8, height = 4): DungeonView {
  return {
    floor: 1,
    maxFloor: 5,
    floorTitle: '残灯外庭',
    width,
    height,
    playerX: 1,
    playerY: 1,
    turn: 1,
    cells,
  };
}

describe('[R162-1][P1] resolveBattleUnits cache poisoning on mutable inputs & transient getter throws', () => {
  it('invalidates cached battle resolution when unfrozen foe/ally fields or arrays mutate in place under cacheResult=true', () => {
    const allyA = makeUnit('a1', 'ally', 'front', 80, true);
    const allyB = makeUnit('a2', 'ally', 'back', 70, false);
    const foeA = makeUnit('f1', 'foe', 'front', 90, true);
    const foeB = makeUnit('f2', 'foe', 'back', 60, false);
    const battle = makeBattleView([allyA, allyB], [foeA, foeB]);

    const first = resolveBattleUnits(battle, true);
    expect(first.primaryFoe).toBe(foeA);
    expect(first.allies[0]!.isFront).toBe(true);
    expect(first.allies[1]!.isFront).toBe(false);

    // Unchanged call still hits cache with identical frozen reference (0 alloc)
    expect(resolveBattleUnits(battle, true)).toBe(first);

    // Mutate foeA & foeB in place: foeA dies/deactivates, foeB becomes active
    (foeA as { hp: number }).hp = 0;
    (foeA as { isActive: boolean }).isActive = false;
    (foeB as { isActive: boolean }).isActive = true;

    const afterFoeSwap = resolveBattleUnits(battle, true);
    expect(afterFoeSwap).not.toBe(first);
    expect(afterFoeSwap.primaryFoe).toBe(foeB);
    expect(afterFoeSwap.foes.find((f) => f.isFront)?.unit).toBe(foeB);

    // Mutate foeB to inactive back and add a front living foeC via array push
    (foeB as { isActive: boolean }).isActive = false;
    const foeC = makeUnit('f3', 'foe', 'front', 50, false);
    (battle.foes as UnitView[]).push(foeC);

    const afterPush = resolveBattleUnits(battle, true);
    expect(afterPush.foes).toHaveLength(3);
    expect(afterPush.primaryFoe).toBe(foeC);

    // Mutate foeC.row from 'front' -> 'back' and foeB.row from 'back' -> 'front'
    (foeC as { row: 'front' | 'back' }).row = 'back';
    (foeB as { row: 'front' | 'back' }).row = 'front';
    const afterRowFlip = resolveBattleUnits(battle, true);
    expect(afterRowFlip.primaryFoe).toBe(foeB);

    // Mutate ally active flags in place: allyA deactivates, allyB activates
    (allyA as { isActive: boolean }).isActive = false;
    (allyB as { isActive: boolean }).isActive = true;
    const afterAllySwap = resolveBattleUnits(battle, true);
    expect(afterAllySwap.allies.find((a) => a.isFront)?.unit).toBe(allyB);

    // Reassign battle.foes array reference directly
    const foeD = makeUnit('f4', 'foe', 'front', 40, true);
    (battle as unknown as { foes: UnitView[] }).foes = [foeD];
    const afterReassign = resolveBattleUnits(battle, true);
    expect(afterReassign.foes).toHaveLength(1);
    expect(afterReassign.primaryFoe).toBe(foeD);
  });

  it('invalidates cached battle resolution when a back-slot unit Proxy is revoked after caching', () => {
    const foeFront = makeUnit('f_front', 'foe', 'front', 80, true);
    const revBackFoe = Proxy.revocable(makeUnit('f_back', 'foe', 'back', 60, false), {});
    const battle = makeBattleView([makeUnit('a0', 'ally', 'front', 80, true)], [foeFront, revBackFoe.proxy]);

    const beforeRevoke = resolveBattleUnits(battle, true);
    expect(beforeRevoke.foes).toHaveLength(2);

    revBackFoe.revoke();
    const afterRevoke = resolveBattleUnits(battle, true);
    expect(afterRevoke.foes).toHaveLength(1);
    expect(afterRevoke.foes[0]!.unit).toBe(foeFront);
  });

  it('does NOT poison lastResolvedBattleRef on transient element-getter or property-getter throws', () => {
    // 1. Transient array element getter throw on battle.allies[0] & battle.foes[0]
    let allyThrowOnce = true;
    let foeThrowOnce = true;
    const ally0 = makeUnit('a_rec', 'ally', 'front', 80, true);
    const ally1 = makeUnit('a_sib', 'ally', 'back', 70, false);
    const foe0 = makeUnit('f_rec', 'foe', 'front', 90, true);
    const foe1 = makeUnit('f_sib', 'foe', 'back', 60, false);

    const flakyAllies: UnitView[] = [ally0, ally1];
    Object.defineProperty(flakyAllies, 0, {
      configurable: true,
      enumerable: true,
      get() {
        if (allyThrowOnce) {
          allyThrowOnce = false;
          throw new Error('transient ally[0] boom');
        }
        return ally0;
      },
    });
    const flakyFoes: UnitView[] = [foe0, foe1];
    Object.defineProperty(flakyFoes, 0, {
      configurable: true,
      enumerable: true,
      get() {
        if (foeThrowOnce) {
          foeThrowOnce = false;
          throw new Error('transient foe[0] boom');
        }
        return foe0;
      },
    });

    const flakyBattle = makeBattleView(flakyAllies, flakyFoes);
    const call1 = resolveBattleUnits(flakyBattle, true);
    expect(call1.allies).toHaveLength(1);
    expect(call1.foes).toHaveLength(1);
    expect(call1.primaryFoe).toBe(foe1);

    // Second call after transient fault clears MUST NOT return poisoned truncated units
    const call2 = resolveBattleUnits(flakyBattle, true);
    expect(call2.allies).toHaveLength(2);
    expect(call2.foes).toHaveLength(2);
    expect(call2.primaryFoe).toBe(foe0);

    // 2. Transient property getter throw on foe.isActive / foe.hp / ally.isActive
    let foeActiveThrowOnce = true;
    let allyActiveThrowOnce = true;
    const flakyActiveFoe = {
      ...makeUnit('f_flaky_prop', 'foe', 'front', 90, true),
      get isActive() {
        if (foeActiveThrowOnce) {
          foeActiveThrowOnce = false;
          throw new Error('transient foe.isActive boom');
        }
        return true;
      },
    } as unknown as UnitView;
    const backupFoe = makeUnit('f_backup', 'foe', 'front', 50, true);
    const flakyActiveAlly = {
      ...makeUnit('a_flaky_prop', 'ally', 'front', 80, true),
      get isActive() {
        if (allyActiveThrowOnce) {
          allyActiveThrowOnce = false;
          throw new Error('transient ally.isActive boom');
        }
        return true;
      },
    } as unknown as UnitView;
    const backupAlly = makeUnit('a_backup', 'ally', 'back', 70, false);

    const propFlakyBattle = makeBattleView([flakyActiveAlly, backupAlly], [flakyActiveFoe, backupFoe]);
    const propCall1 = resolveBattleUnits(propFlakyBattle, true);
    expect(propCall1.primaryFoe).toBe(backupFoe);

    // Call 2 succeeds without stale cached fallback
    const propCall2 = resolveBattleUnits(propFlakyBattle, true);
    expect(propCall2.primaryFoe).toBe(flakyActiveFoe);
    expect(propCall2.allies.find((a) => a.isFront)?.unit).toBe(flakyActiveAlly);

    // 3. Post-cache transient fault evicts stale entry and recovers cleanly on Call 3
    let throwOnCall2 = false;
    const toggleFoe = {
      ...makeUnit('f_toggle', 'foe', 'front', 90, true),
      get isActive() {
        if (throwOnCall2) throw new Error('post-cache transient isActive boom');
        return true;
      },
    } as unknown as UnitView;
    const toggleBattle = makeBattleView([makeUnit('a_t', 'ally', 'front', 80, true)], [toggleFoe, backupFoe]);
    expect(resolveBattleUnits(toggleBattle, true).primaryFoe).toBe(toggleFoe);
    throwOnCall2 = true;
    expect(resolveBattleUnits(toggleBattle, true).primaryFoe).toBe(backupFoe);
    throwOnCall2 = false;
    expect(resolveBattleUnits(toggleBattle, true).primaryFoe).toBe(toggleFoe);
  });

  it('preserves frozen-output immutability and zero-alloc cache hits on frozen battle views', () => {
    const a0 = Object.freeze(makeUnit('fa0', 'ally', 'front', 80, true));
    const f0 = Object.freeze(makeUnit('ff0', 'foe', 'front', 90, true));
    const frozenBattle = Object.freeze(makeBattleView(Object.freeze([a0]) as UnitView[], Object.freeze([f0]) as UnitView[]));

    const r1 = resolveBattleUnits(frozenBattle, true);
    const r2 = resolveBattleUnits(frozenBattle, true);
    expect(r2).toBe(r1);
    expect(Object.isFrozen(r1)).toBe(true);
    expect(Object.isFrozen(r1.allies)).toBe(true);
    expect(Object.isFrozen(r1.foes)).toBe(true);
  });
});

describe('[R162-1][P1] resolveBackRowSnipeKeys cache poisoning on mutable inputs & transient getter throws', () => {
  it('invalidates BOTH fast-path ref and WeakMap cache when mutable skill arrays or objects mutate under cacheResult=true', () => {
    const skill0: MutableSnipeSkill = { name: '前锋斩', rowTarget: 'front', keyHint: 'J' };
    const skillsA: MutableSnipeSkill[] = [skill0];

    const firstA = resolveBackRowSnipeKeys(skillsA, true);
    expect(firstA).toEqual([]);
    expect(resolveBackRowSnipeKeys(skillsA, true)).toBe(firstA);

    // Mutate skill object in place while held in fast-path lastBackRowSnipeSkillsRef
    skill0.rowTarget = 'back';
    const afterRowMut = resolveBackRowSnipeKeys(skillsA, true);
    expect(afterRowMut).toEqual(['J']);
    expect(Object.isFrozen(afterRowMut)).toBe(true);

    // Mutate keyHint in place
    skill0.keyHint = 'K';
    expect(resolveBackRowSnipeKeys(skillsA, true)).toEqual(['K']);

    // Mutate keyHint to blank and key to 'M'
    skill0.keyHint = '   ';
    skill0.key = 'M';
    expect(resolveBackRowSnipeKeys(skillsA, true)).toEqual(['M']);

    // Mutate rowTarget back to 'front' and name suffix to '·后'
    skill0.rowTarget = 'front';
    skill0.name = '穿影·后';
    expect(resolveBackRowSnipeKeys(skillsA, true)).toEqual(['M']);

    // Push a second skill in place
    skillsA.push({ name: '青竹截脉', rowTarget: 'back', keyHint: 'L' });
    expect(resolveBackRowSnipeKeys(skillsA, true)).toEqual(['M', 'L']);

    // Evict skillsA from fast-path ref into WeakMap cache by calling with another array
    const otherSkills: MutableSnipeSkill[] = [{ name: '檐铃震', rowTarget: 'back', keyHint: 'J' }];
    expect(resolveBackRowSnipeKeys(otherSkills, true)).toEqual(['J']);

    // Mutate skillsA while it sits in BACK_ROW_SNIPE_KEYS_CACHE (WeakMap)
    skillsA.pop();
    skill0.name = '普通斩';
    expect(resolveBackRowSnipeKeys(skillsA, true)).toEqual([]);

    // Returned cached array MUST be frozen so caller cannot mutate it to poison cache
    const skillsFrozenCheck: MutableSnipeSkill[] = [{ name: '穿影·后', rowTarget: 'back', keyHint: 'K' }];
    const cachedOut = resolveBackRowSnipeKeys(skillsFrozenCheck, true);
    expect(Object.isFrozen(cachedOut)).toBe(true);
    expect(() => {
      (cachedOut as string[]).push('POISON');
    }).toThrow(TypeError);
    expect(resolveBackRowSnipeKeys(skillsFrozenCheck, true)).toEqual(['K']);
  });

  it('does NOT poison fast-path or WeakMap cache on transient property-getter or element-getter throws', () => {
    // 1. Transient property getter throw on sk.rowTarget (catches line 662 bug)
    let rowThrowOnce = true;
    const flakyPropSkills: MutableSnipeSkill[] = [
      {
        name: '穿影·后',
        get rowTarget() {
          if (rowThrowOnce) {
            rowThrowOnce = false;
            throw new Error('transient rowTarget boom');
          }
          return 'back' as const;
        },
        keyHint: 'K',
      },
      { name: '青竹截脉', rowTarget: 'back', keyHint: 'L' },
    ];

    const call1 = resolveBackRowSnipeKeys(flakyPropSkills, true);
    expect(call1).toEqual(['L']);

    // Call 2 MUST NOT return poisoned ['L']
    const call2 = resolveBackRowSnipeKeys(flakyPropSkills, true);
    expect(call2).toEqual(['K', 'L']);

    // Also test transient keyHint throw with WeakMap path (interleaved call)
    let hintThrowOnce = true;
    const flakyHintSkills: MutableSnipeSkill[] = [
      {
        name: '穿影·后',
        rowTarget: 'back',
        get keyHint() {
          if (hintThrowOnce) {
            hintThrowOnce = false;
            throw new Error('transient keyHint boom');
          }
          return 'J';
        },
      },
    ];
    expect(resolveBackRowSnipeKeys(flakyHintSkills, true)).toEqual([]);
    // Evict fast-path ref then re-query
    expect(resolveBackRowSnipeKeys([{ name: '其他·后', rowTarget: 'back', keyHint: 'L' }], true)).toEqual(['L']);
    expect(resolveBackRowSnipeKeys(flakyHintSkills, true)).toEqual(['J']);

    // 2. Transient array element getter throw on skills[0]
    let elemThrowOnce = true;
    const goodSkill0: MutableSnipeSkill = { name: '穿影·后', rowTarget: 'back', keyHint: 'J' };
    const goodSkill1: MutableSnipeSkill = { name: '青竹截脉', rowTarget: 'back', keyHint: 'K' };
    const flakyElemSkills: MutableSnipeSkill[] = [goodSkill0, goodSkill1];
    Object.defineProperty(flakyElemSkills, 0, {
      configurable: true,
      enumerable: true,
      get() {
        if (elemThrowOnce) {
          elemThrowOnce = false;
          throw new Error('transient skills[0] boom');
        }
        return goodSkill0;
      },
    });
    expect(resolveBackRowSnipeKeys(flakyElemSkills, true)).toEqual(['K']);
    expect(resolveBackRowSnipeKeys(flakyElemSkills, true)).toEqual(['J', 'K']);

    // 3. Post-cache transient fault evicts stale cache entry and recovers on Call 3
    let snipeThrowOnCall2 = false;
    const toggleSnipeSkills: MutableSnipeSkill[] = [
      {
        name: '穿影·后',
        get rowTarget() {
          if (snipeThrowOnCall2) throw new Error('post-cache transient rowTarget boom');
          return 'back' as const;
        },
        keyHint: 'K',
      },
    ];
    expect(resolveBackRowSnipeKeys(toggleSnipeSkills, true)).toEqual(['K']);
    snipeThrowOnCall2 = true;
    expect(resolveBackRowSnipeKeys(toggleSnipeSkills, true)).toEqual([]);
    snipeThrowOnCall2 = false;
    expect(resolveBackRowSnipeKeys(toggleSnipeSkills, true)).toEqual(['K']);
  });
});

describe('[R162-3b][P1] Sparse 5e6 DoS caps & Proxy/getter hardening in exploreSceneHelpers', () => {
  it('caps formatBackSnipeKeyPrefix on 5e6 sparse array (< 15ms), preserves normal output, and guards Proxies/Symbols/getters', () => {
    // Normal parity
    expect(formatBackSnipeKeyPrefix([])).toBe('');
    expect(formatBackSnipeKeyPrefix(['K'])).toBe('[K]');
    expect(formatBackSnipeKeyPrefix(['J', 'K', 'L'])).toBe('[J]/[K]/[L]');

    // 5e6 sparse array DoS
    const sparse5e6 = new Array<string>(5_000_000);
    sparse5e6[2] = 'K';
    sparse5e6[5] = 'L';
    sparse5e6[4_999_999] = 'Z';

    const t0 = performance.now();
    const res = formatBackSnipeKeyPrefix(sparse5e6);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(15);
    expect(res).toBe('[K]/[L]');

    // Empty 5e6 sparse array
    const empty5e6 = new Array<string>(5_000_000);
    const t1 = performance.now();
    expect(formatBackSnipeKeyPrefix(empty5e6)).toBe('');
    expect(performance.now() - t1).toBeLessThan(15);

    // Revoked Proxy, non-arrays, throwing length, throwing element getter, Symbol
    const revArr = Proxy.revocable(['K'], {});
    revArr.revoke();
    expect(formatBackSnipeKeyPrefix(revArr.proxy)).toBe('');
    expect(formatBackSnipeKeyPrefix(null as unknown as readonly string[])).toBe('');
    expect(formatBackSnipeKeyPrefix(undefined as unknown as readonly string[])).toBe('');
    expect(formatBackSnipeKeyPrefix('K' as unknown as readonly string[])).toBe('');

    const throwingLen = new Proxy([] as string[], {
      get(target, prop, receiver) {
        if (prop === 'length') throw new Error('length boom');
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(formatBackSnipeKeyPrefix(throwingLen)).toBe('');

    const badElems: unknown[] = [Symbol('sym'), null, undefined, 'J'];
    Object.defineProperty(badElems, 1, {
      enumerable: true,
      get() {
        throw new Error('elem boom');
      },
    });
    expect(formatBackSnipeKeyPrefix(badElems as unknown as readonly string[])).toBe('[J]');

    // Mid-loop revoked Proxy fails closed to ''
    let revokePrefixMid: (() => void) | null = null;
    const midRevPrefixTarget: string[] = ['K', 'L'];
    Object.defineProperty(midRevPrefixTarget, 0, {
      enumerable: true,
      get() {
        revokePrefixMid?.();
        return 'K';
      },
    });
    const midRevPrefix = Proxy.revocable(midRevPrefixTarget, {});
    revokePrefixMid = midRevPrefix.revoke;
    expect(formatBackSnipeKeyPrefix(midRevPrefix.proxy)).toBe('');
  });

  it('caps countValidRelics and findLastValidRelicId on 5e6 sparse arrays (< 15ms) and guards Proxies/throwing getters/TOCTOU', () => {
    // Normal parity
    expect(countValidRelics(null)).toBe(0);
    expect(countValidRelics([{ id: 'r1' }, { id: '  ' }, null, { id: 'r2' }])).toBe(2);
    expect(findLastValidRelicId([{ id: 'r1' }, { id: ' r2 ' }, { id: '' }])).toBe('r2');

    // 5e6 sparse array DoS
    const sparse5e6 = new Array<{ id: string }>(5_000_000);
    sparse5e6[3] = { id: 'relic_a' };
    sparse5e6[10] = { id: 'relic_b' };
    sparse5e6[4_999_999] = { id: 'relic_far' };

    const t0 = performance.now();
    const cnt = countValidRelics(sparse5e6);
    const lastId = findLastValidRelicId(sparse5e6);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(15);
    expect(cnt).toBe(2);
    expect(lastId).toBe('relic_b');

    // Revoked Proxy (pre-call) & revoked element Proxy & throwing id getter
    const revRelics = Proxy.revocable([{ id: 'r1' }], {});
    revRelics.revoke();
    expect(countValidRelics(revRelics.proxy)).toBe(0);
    expect(findLastValidRelicId(revRelics.proxy)).toBeUndefined();

    const revElem = Proxy.revocable({ id: 'dead' }, {});
    revElem.revoke();
    const throwingElem = {
      get id() {
        throw new Error('id boom');
      },
    };
    expect(countValidRelics([revElem.proxy, throwingElem, { id: 'ok' }])).toBe(1);
    expect(findLastValidRelicId([{ id: 'ok' }, revElem.proxy, throwingElem])).toBe('ok');

    // Single-read TOCTOU immunity on relic.id
    let idReads = 0;
    const toctouRelic = {
      get id() {
        idReads += 1;
        return idReads === 1 ? 'single_read_relic' : '';
      },
    };
    expect(countValidRelics([toctouRelic])).toBe(1);
    expect(idReads).toBe(1);
    idReads = 0;
    expect(findLastValidRelicId([toctouRelic])).toBe('single_read_relic');
    expect(idReads).toBe(1);

    // Mid-loop revoked Proxy fails closed to 0 / undefined
    let revokeRelicsMid: (() => void) | null = null;
    const midRevRelicsTarget = [
      {
        get id() {
          revokeRelicsMid?.();
          return 'partial_relic';
        },
      },
    ];
    const midRevRelics = Proxy.revocable(midRevRelicsTarget, {});
    revokeRelicsMid = midRevRelics.revoke;
    expect(countValidRelics(midRevRelics.proxy)).toBe(0);

    let revokeLastRelicMid: (() => void) | null = null;
    const midRevLastTarget = [
      {
        get id() {
          revokeLastRelicMid?.();
          return 'partial_last';
        },
      },
    ];
    const midRevLast = Proxy.revocable(midRevLastTarget, {});
    revokeLastRelicMid = midRevLast.revoke;
    expect(findLastValidRelicId(midRevLast.proxy)).toBeUndefined();
  });

  it('caps buildStageDungeonView on 5e6 sparse cells & secretRooms (< 15ms) and guards revoked Proxies & throwing getters', () => {
    const validCell0: MinimapCellView = {
      x: 1,
      y: 1,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
      isCorridor: false,
    };
    const validCell1: MinimapCellView = {
      x: 2,
      y: 1,
      walkable: false,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    const farCell: MinimapCellView = {
      x: 3,
      y: 1,
      walkable: true,
      fog: 'visible',
      marker: 'relic',
      hasLantern: false,
    };

    const sparseCells5e6 = new Array<MinimapCellView>(5_000_000);
    sparseCells5e6[0] = validCell0;
    sparseCells5e6[1] = validCell1;
    sparseCells5e6[4_999_999] = farCell;

    const sparseSecrets5e6 = new Array<SecretRoomNode>(5_000_000);
    sparseSecrets5e6[2] = {
      id: 'sr_near',
      kind: 'relic_cache',
      pos: { x: 3, y: 1 },
      crackedWallPos: { x: 2, y: 1 },
      chamberTiles: [{ x: 3, y: 1 }],
      revealed: false,
      claimed: false,
    };
    sparseSecrets5e6[4_999_999] = {
      id: 'sr_far',
      kind: 'relic_cache',
      pos: { x: 1, y: 1 },
      crackedWallPos: { x: 0, y: 1 },
      chamberTiles: [{ x: 1, y: 1 }],
      revealed: true,
      claimed: false,
    };

    const sparseDungeon = makeBaseDungeon(sparseCells5e6);

    const t0 = performance.now();
    const stageView = buildStageDungeonView(sparseDungeon, undefined, sparseSecrets5e6);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(15);
    expect(stageView.cells).toHaveLength(2);
    expect(stageView.cells[0]).toMatchObject({ x: 1, y: 1, marker: 'none', isCorridor: false });
    expect(stageView.cells[1]).toMatchObject({ x: 2, y: 1, marker: 'secret' });

    // Revoked top-level dungeon Proxy, revoked cells/secretRooms Proxies, revoked element & throwing getters
    const revDungeon = Proxy.revocable(makeBaseDungeon([validCell0]), {});
    revDungeon.revoke();
    expect(() => buildStageDungeonView(revDungeon.proxy)).not.toThrow();
    expect(buildStageDungeonView(revDungeon.proxy).cells).toEqual([]);

    const revCells = Proxy.revocable<MinimapCellView[]>([validCell0], {});
    revCells.revoke();
    const revSecrets = Proxy.revocable<SecretRoomNode[]>([], {});
    revSecrets.revoke();
    const revCellElem = Proxy.revocable(validCell0, {});
    revCellElem.revoke();
    const throwingCell = {
      get x() {
        throw new Error('cell.x boom');
      },
    } as unknown as MinimapCellView;
    const revSecretElem = Proxy.revocable(sparseSecrets5e6[2]!, {});
    revSecretElem.revoke();
    const revCorrodeTide = Proxy.revocable({ phase: 'calm' as const, floodedMask: [] }, {});
    revCorrodeTide.revoke();

    expect(() =>
      buildStageDungeonView(makeBaseDungeon(revCells.proxy), undefined, revSecrets.proxy),
    ).not.toThrow();
    const mixedStage = buildStageDungeonView(
      makeBaseDungeon([revCellElem.proxy, throwingCell, validCell0]),
      { ruleId: 'corrode_tide', corrodeTide: revCorrodeTide.proxy } as unknown as FloorThemeRuntimeState,
      [revSecretElem.proxy],
    );
    expect(mixedStage.cells).toHaveLength(1);
    expect(mixedStage.cells[0]!.x).toBe(1);
    expect(mixedStage.corrodeTide).toBeUndefined();

    // Full 44x28 (1232-cell) normal dungeon grid stays 100% bit-identical (zero truncation)
    const fullGridCells: MinimapCellView[] = [];
    for (let y = 0; y < 28; y += 1) {
      for (let x = 0; x < 44; x += 1) {
        fullGridCells.push({
          x,
          y,
          walkable: (x + y) % 2 === 0,
          fog: 'visible',
          marker: x === 20 && y === 14 ? 'vault' : 'none',
          hasLantern: false,
        });
      }
    }
    const fullStage = buildStageDungeonView(makeBaseDungeon(fullGridCells, 44, 28));
    expect(fullStage.cells).toHaveLength(1232);
    expect(fullStage.cells[14 * 44 + 20]).toMatchObject({
      x: 20,
      y: 14,
      marker: 'none',
      framingMarker: 'vault',
    });

    // Sparse 5e6 patrolLanterns & steleBraziers also bounded (< 15ms)
    const sparseLanterns = new Array(5_000_000);
    sparseLanterns[1] = { route: [{ x: 2, y: 2 }], routeIndex: 0, lightRadius: 3 };
    const sparseBraziers = new Array(5_000_000);
    sparseBraziers[1] = { pos: { x: 3, y: 2 }, state: 'lit', turnsRemaining: 2, lightRadius: 4 };
    const t2 = performance.now();
    const themeStage = buildStageDungeonView(makeBaseDungeon([validCell0]), {
      ruleId: 'stele_mist',
      patrolLanterns: sparseLanterns,
      steleBraziers: sparseBraziers,
    } as unknown as FloorThemeRuntimeState);
    expect(performance.now() - t2).toBeLessThan(15);
    expect(themeStage.patrolLanterns).toEqual([{ x: 2, y: 2, lightRadius: 3 }]);
    expect(themeStage.steleBraziers).toEqual([
      { x: 3, y: 2, state: 'lit', turnsRemaining: 2, lightRadius: 4 },
    ]);
  });
});

describe('[R162-R2] Red-Team Audit Closure ([P1-1] patrol route.length, [P1-2] mid-validation/last-elem Proxy revocation, [P2-1] post-loop isStillArray & hearth hasOwn)', () => {
  it('[P1-1] resolvePatrolLanternRenderItems guards non-number/Symbol/throwing-valueOf/fractional route.length Proxies without throwing', () => {
    const baseCell: MinimapCellView = {
      x: 1,
      y: 1,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    const makeBadLenRoute = (lenValue: unknown): unknown =>
      new Proxy([{ x: 2, y: 2 }], {
        get(target, prop, receiver) {
          if (prop === 'length') return lenValue;
          return Reflect.get(target, prop, receiver);
        },
      });

    const symbolLenRoute = makeBadLenRoute(Symbol('boom'));
    const throwingValueOfRoute = makeBadLenRoute({
      valueOf() {
        throw new Error('valueOf boom');
      },
    });
    const fractionalLenRoute = makeBadLenRoute(1.5);
    const validLantern = { route: [{ x: 3, y: 2 }], routeIndex: 0, lightRadius: 3 };

    const stage = buildStageDungeonView(makeBaseDungeon([baseCell]), {
      ruleId: 'patrol_lantern',
      patrolLanterns: [
        { route: symbolLenRoute, routeIndex: 0, lightRadius: 3 },
        { route: throwingValueOfRoute, routeIndex: 0, lightRadius: 3 },
        { route: fractionalLenRoute, routeIndex: -1, lightRadius: 3 },
        validLantern,
      ],
    } as unknown as FloorThemeRuntimeState);

    expect(stage.patrolLanterns).toEqual([{ x: 3, y: 2, lightRadius: 3 }]);
  });

  it('[P1-2] fails closed on 1-element mid-validation and Call-1 last-element Proxy revocations in resolveBackRowSnipeKeys and resolveBattleUnits', () => {
    // 1. resolveBackRowSnipeKeys: 1-element array Proxy revoked inside keyHint getter during Call-2 validation
    let revokeSnipeOnCall2 = false;
    let revokeSnipeFn: (() => void) | null = null;
    const snipeRev = Proxy.revocable<MutableSnipeSkill[]>(
      [
        {
          name: '穿影·后',
          rowTarget: 'back',
          get keyHint() {
            if (revokeSnipeOnCall2) revokeSnipeFn?.();
            return 'K';
          },
        },
      ],
      {},
    );
    revokeSnipeFn = snipeRev.revoke;
    expect(resolveBackRowSnipeKeys(snipeRev.proxy, true)).toEqual(['K']);
    revokeSnipeOnCall2 = true;
    expect(resolveBackRowSnipeKeys(snipeRev.proxy, true)).toEqual([]);

    // 2. resolveBattleUnits: Call-1 last-element revocation of battle.allies & battle.foes Proxies
    let revokeAlliesCall1: (() => void) | null = null;
    const allyRevTarget: UnitView[] = [
      {
        ...makeUnit('a_last', 'ally', 'front', 80, true),
        get isActive() {
          revokeAlliesCall1?.();
          return true;
        },
      } as unknown as UnitView,
    ];
    const alliesRev1 = Proxy.revocable(allyRevTarget, {});
    revokeAlliesCall1 = alliesRev1.revoke;

    let revokeFoesCall1: (() => void) | null = null;
    const foeRevTarget: UnitView[] = [
      {
        ...makeUnit('f_last', 'foe', 'front', 90, true),
        get hp() {
          revokeFoesCall1?.();
          return 90;
        },
      } as unknown as UnitView,
    ];
    const foesRev1 = Proxy.revocable(foeRevTarget, {});
    revokeFoesCall1 = foesRev1.revoke;

    const call1RevRes = resolveBattleUnits(makeBattleView(alliesRev1.proxy, foesRev1.proxy), true);
    expect(call1RevRes.allies).toEqual([]);
    expect(call1RevRes.foes).toEqual([]);
    expect(call1RevRes.primaryFoe).toBeNull();

    // 3. resolveBattleUnits: 1-element battle.foes Proxy revoked during Call-2 validation
    let revokeFoesOnCall2 = false;
    let revokeFoesFn2: (() => void) | null = null;
    const foesRev2 = Proxy.revocable<UnitView[]>(
      [
        {
          ...makeUnit('f_val_rev', 'foe', 'front', 90, true),
          get hp() {
            if (revokeFoesOnCall2) revokeFoesFn2?.();
            return 90;
          },
        } as unknown as UnitView,
      ],
      {},
    );
    revokeFoesFn2 = foesRev2.revoke;
    const battleFoeVal = makeBattleView([makeUnit('a_ok', 'ally', 'front', 80, true)], foesRev2.proxy);
    expect(resolveBattleUnits(battleFoeVal, true).foes).toHaveLength(1);
    revokeFoesOnCall2 = true;
    const afterFoeValRev = resolveBattleUnits(battleFoeVal, true);
    expect(afterFoeValRev.foes).toEqual([]);
    expect(afterFoeValRev.primaryFoe).toBeNull();

    // 4. resolveBattleUnits: battle Proxy revoked inside foe getter during Call-2 validation
    let revokeBattleOnCall2 = false;
    let revokeBattleFn: (() => void) | null = null;
    const battleRev = Proxy.revocable(
      makeBattleView(
        [makeUnit('a_b', 'ally', 'front', 80, true)],
        [
          {
            ...makeUnit('f_b', 'foe', 'front', 90, true),
            get hp() {
              if (revokeBattleOnCall2) revokeBattleFn?.();
              return 90;
            },
          } as unknown as UnitView,
        ],
      ),
      {},
    );
    revokeBattleFn = battleRev.revoke;
    expect(resolveBattleUnits(battleRev.proxy, true).foes).toHaveLength(1);
    revokeBattleOnCall2 = true;
    const afterBattleValRev = resolveBattleUnits(battleRev.proxy, true);
    expect(afterBattleValRev.allies).toEqual([]);
    expect(afterBattleValRev.foes).toEqual([]);
    expect(afterBattleValRev.primaryFoe).toBeNull();

    // 5. resolveBattleUnits: non-array revocable Proxy on battle.allies revoked between Call 1 and Call 2
    const nonArrAlliesRev = Proxy.revocable({}, {});
    let foeCheckCount = 0;
    const spyFoe = {
      ...makeUnit('f_nonarr', 'foe', 'front', 90, true),
      get hp() {
        foeCheckCount += 1;
        return 90;
      },
    } as unknown as UnitView;
    const nonArrBattle = makeBattleView(nonArrAlliesRev.proxy as unknown as UnitView[], [spyFoe]);
    const resBeforeRevNonArr = resolveBattleUnits(nonArrBattle, true);
    expect(resBeforeRevNonArr.foes).toHaveLength(1);
    const readsAfterCall1 = foeCheckCount;
    nonArrAlliesRev.revoke();
    // Call 2 must detect revoked non-array allies Proxy in validation (not return stale cached ref)
    const resAfterRevNonArr = resolveBattleUnits(nonArrBattle, true);
    expect(resAfterRevNonArr).not.toBe(resBeforeRevNonArr);
    expect(foeCheckCount).toBeGreaterThan(readsAfterCall1);
  });

  it('[P2-1] clears partial outputs on 1-element mid-loop Proxy revocations across cells/secretRooms/patrolLanterns/steleBraziers/courtyardHearths and skips sparse hearth holes', () => {
    const baseCell: MinimapCellView = {
      x: 2,
      y: 1,
      walkable: false,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };

    // 1. 1-element cells Proxy revoked inside its single cell getter -> cells must fail closed to []
    let revokeCellsFn: (() => void) | null = null;
    const cellsRev = Proxy.revocable<MinimapCellView[]>(
      [
        {
          ...baseCell,
          get isCorridor() {
            revokeCellsFn?.();
            return false;
          },
        },
      ],
      {},
    );
    revokeCellsFn = cellsRev.revoke;
    expect(buildStageDungeonView(makeBaseDungeon(cellsRev.proxy)).cells).toEqual([]);

    // 2. 1-element secretRooms Proxy revoked inside its single entry getter -> secret override cleared
    let revokeSecretsFn: (() => void) | null = null;
    const secretsRev = Proxy.revocable<SecretRoomNode[]>(
      [
        {
          id: 'sr_mid',
          kind: 'relic_cache',
          pos: { x: 3, y: 1 },
          crackedWallPos: {
            x: 2,
            get y() {
              revokeSecretsFn?.();
              return 1;
            },
          },
          chamberTiles: [{ x: 3, y: 1 }],
          revealed: false,
          claimed: false,
        },
      ],
      {},
    );
    revokeSecretsFn = secretsRev.revoke;
    const secretStage = buildStageDungeonView(makeBaseDungeon([baseCell]), undefined, secretsRev.proxy);
    expect(secretStage.cells[0]!.marker).toBe('none');

    // 3. 1-element patrolLanterns Proxy revoked inside its single lantern getter -> undefined
    let revokeLanternsFn: (() => void) | null = null;
    const lanternsRev = Proxy.revocable(
      [
        {
          route: [{ x: 2, y: 2 }],
          routeIndex: 0,
          get lightRadius() {
            revokeLanternsFn?.();
            return 3;
          },
        },
      ],
      {},
    );
    revokeLanternsFn = lanternsRev.revoke;
    const lanternStage = buildStageDungeonView(makeBaseDungeon([baseCell]), {
      ruleId: 'patrol_lantern',
      patrolLanterns: lanternsRev.proxy,
    } as unknown as FloorThemeRuntimeState);
    expect(lanternStage.patrolLanterns).toBeUndefined();

    // 4. 1-element steleBraziers Proxy revoked mid-loop (both floorTheme & fallback paths) -> undefined
    let revokeBraziersThemeFn: (() => void) | null = null;
    const braziersThemeRev = Proxy.revocable(
      [
        {
          pos: { x: 2, y: 2 },
          state: 'lit',
          turnsRemaining: 2,
          get lightRadius() {
            revokeBraziersThemeFn?.();
            return 4;
          },
        },
      ],
      {},
    );
    revokeBraziersThemeFn = braziersThemeRev.revoke;
    const brazierThemeStage = buildStageDungeonView(makeBaseDungeon([baseCell]), {
      ruleId: 'stele_mist',
      steleBraziers: braziersThemeRev.proxy,
    } as unknown as FloorThemeRuntimeState);
    expect(brazierThemeStage.steleBraziers).toBeUndefined();

    let revokeBraziersFallbackFn: (() => void) | null = null;
    const braziersFallbackRev = Proxy.revocable(
      [
        {
          x: 2,
          y: 2,
          state: 'lit',
          turnsRemaining: 2,
          get lightRadius() {
            revokeBraziersFallbackFn?.();
            return 4;
          },
        },
      ],
      {},
    );
    revokeBraziersFallbackFn = braziersFallbackRev.revoke;
    const brazierFallbackStage = buildStageDungeonView({
      ...makeBaseDungeon([baseCell]),
      steleBraziers: braziersFallbackRev.proxy as unknown as DungeonView['steleBraziers'],
    });
    expect(brazierFallbackStage.steleBraziers).toBeUndefined();

    // 5. 1-element courtyardHearths Proxy revoked mid-loop -> undefined, AND sparse holes skipped via hasOwnProperty
    let revokeHearthsFn: (() => void) | null = null;
    const hearthsRev = Proxy.revocable(
      [
        {
          pos: { x: 2, y: 1 },
          state: 'kindled',
          turnsRemaining: 3,
          kindledRadius: 5,
          get emberRadius() {
            revokeHearthsFn?.();
            return 2;
          },
        },
      ],
      {},
    );
    revokeHearthsFn = hearthsRev.revoke;
    const hearthRevStage = buildStageDungeonView(makeBaseDungeon([baseCell]), {
      ruleId: 'standard_lantern',
      courtyardHearths: hearthsRev.proxy,
    } as unknown as FloorThemeRuntimeState);
    expect(hearthRevStage.courtyardHearths).toBeUndefined();

    // Sparse hearth array must skip holes via hasOwnProperty (never read hole index getter on prototype/proxy)
    const sparseHearths = new Array(8);
    sparseHearths[3] = { pos: { x: 2, y: 1 }, state: 'dim', turnsRemaining: 0 };
    let holeGetCalls = 0;
    const sparseHearthsProxy = new Proxy(sparseHearths, {
      get(target, prop, receiver) {
        if (prop === '0' || prop === '1' || prop === '2') {
          holeGetCalls += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const sparseHearthStage = buildStageDungeonView(makeBaseDungeon([baseCell]), {
      ruleId: 'standard_lantern',
      courtyardHearths: sparseHearthsProxy,
    } as unknown as FloorThemeRuntimeState);
    expect(holeGetCalls).toBe(0);
    expect(sparseHearthStage.courtyardHearths).toHaveLength(1);
    expect(sparseHearthStage.courtyardHearths![0]).toMatchObject({ x: 2, y: 1, state: 'dim' });
  });
});

describe('[R162] Protected anchors, zero global leaks, zero stars, and forbidden-term hygiene', () => {
  it('preserves all ExploreScene protected anchors, zero literal stars, zero forbidden terms, and zero global leaks', () => {
    const root = process.cwd();
    const sceneSrc = fs.readFileSync(path.resolve(root, 'src/scenes/ExploreScene.ts'), 'utf8');
    const helpersSrc = fs.readFileSync(path.resolve(root, 'src/scenes/exploreSceneHelpers.ts'), 'utf8');

    // 1. DEFAULT_MAX_FLOORS = 5 at ExploreScene.ts:1341 ± 80 ([1261..1421])
    const lines = sceneSrc.split(/\r?\n/);
    const anchorWindow = lines.slice(1341 - 81, 1341 + 80).join('\n');
    expect(anchorWindow).toContain('DEFAULT_MAX_FLOORS = 5');

    // 2. '\ninterface PositionedBattleUnit' verbatim
    expect(sceneSrc).toContain('\ninterface PositionedBattleUnit');
    expect(sceneSrc).not.toContain('export interface PositionedBattleUnit');

    // 3. Distance anchors
    const dispatchIdx = sceneSrc.indexOf('private dispatch(');
    const boundClearIdx = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dispatchIdx);
    expect(dispatchIdx).toBeGreaterThan(-1);
    expect(boundClearIdx - dispatchIdx).toBeLessThanOrEqual(470);

    const flushIdx = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    const shrineIdx = sceneSrc.indexOf("typeof this.shrineOfferModal?.isOpen === 'function'", flushIdx);
    expect(flushIdx).toBeGreaterThan(-1);
    expect(shrineIdx - flushIdx).toBeLessThanOrEqual(700);

    const restartIdx = sceneSrc.indexOf("if (input.type === 'restart' || descended)");
    const railClearIdx = sceneSrc.indexOf('this.railSpriteCache.clear();', restartIdx);
    expect(restartIdx).toBeGreaterThan(-1);
    expect(railClearIdx - restartIdx).toBeLessThanOrEqual(1400);

    // 4. Zero literal star (\u2605) & zero forbidden terms
    expect(sceneSrc).not.toContain('\u2605');
    expect(helpersSrc).not.toContain('\u2605');
    expect(findForbiddenTerm(sceneSrc)).toBeNull();
    expect(findForbiddenTerm(helpersSrc)).toBeNull();

    // 5. Zero unexpected global/window leaks
    expect(typeof (globalThis as Record<string, unknown>)['window']).toBe('undefined');
  });
});
