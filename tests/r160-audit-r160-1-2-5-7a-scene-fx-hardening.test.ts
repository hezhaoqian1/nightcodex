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
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import {
  buildSkillVfxCatalog,
  classifySkillVfxProfile,
  resolveSimEventBlockedByShield,
  resolveSimEventIndex,
  resolveSimEventSkillId,
} from '../src/render/fxSkillCatalog';
import {
  deoverlapChaserStatusBadges,
  ExploreScene,
  parseBattleRewardModeQuery,
  parseFloorThemeModeQuery,
  resolveBattleUnits,
  type ChaserStatusBadgeRect,
} from '../src/scenes/ExploreScene';
import type { SimEvent, SkillDef } from '../src/sim/index';
import type { BattleView, UnitView } from '../src/ui/viewModel';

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

function makeSkill(overrides: Partial<SkillDef> = {}): SkillDef {
  return {
    id: 'test_skill',
    name: '试招',
    element: 'metal',
    trigger: 'active',
    target: 'enemy_front',
    effect: 'damage',
    power: 100,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 100, hits: 1 }],
    description: '测试招式',
    ...overrides,
  } as unknown as SkillDef;
}

function rectsOverlap(
  a: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  b: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

describe('[R160-1][P1] BATTLE_STAGE_SLOTS deep-freeze & resolveBattleUnits DoS/Proxy/getter hardening', () => {
  it('deep-freezes BATTLE_STAGE_SLOTS so caller mutations on resolved.pos cannot poison global stage coordinates', () => {
    expect(Object.isFrozen(BATTLE_STAGE_SLOTS)).toBe(true);
    expect(Object.isFrozen(BATTLE_STAGE_SLOTS.allyFront)).toBe(true);
    expect(Object.isFrozen(BATTLE_STAGE_SLOTS.allyBack)).toBe(true);
    expect(Object.isFrozen(BATTLE_STAGE_SLOTS.allyBackSlots)).toBe(true);
    expect(Object.isFrozen(BATTLE_STAGE_SLOTS.foeFront)).toBe(true);
    expect(Object.isFrozen(BATTLE_STAGE_SLOTS.foeBack)).toBe(true);
    expect(Object.isFrozen(BATTLE_STAGE_SLOTS.foeBackSlots)).toBe(true);
    for (const pt of BATTLE_STAGE_SLOTS.allyBackSlots) {
      expect(Object.isFrozen(pt)).toBe(true);
    }
    for (const pt of BATTLE_STAGE_SLOTS.foeBackSlots) {
      expect(Object.isFrozen(pt)).toBe(true);
    }

    const battle = makeBattleView(
      [makeUnit('a0', 'ally', 'front', 80, true), makeUnit('a1', 'ally', 'back', 70, false)],
      [makeUnit('f0', 'foe', 'front', 90, true), makeUnit('f1', 'foe', 'back', 60, false)],
    );
    const resolved = resolveBattleUnits(battle, false);

    expect(() => {
      (resolved.allies[0]!.pos as { x: number }).x = 9999;
    }).toThrow(TypeError);
    expect(() => {
      (resolved.allies[1]!.pos as { y: number }).y = 9999;
    }).toThrow(TypeError);
    expect(() => {
      (resolved.foes[0]!.pos as { x: number }).x = 9999;
    }).toThrow(TypeError);
    expect(() => {
      (resolved.foes[1]!.pos as { y: number }).y = 9999;
    }).toThrow(TypeError);
    expect(() => {
      (BATTLE_STAGE_SLOTS.allyBackSlots as unknown as unknown[]).push({ x: 1, y: 1 });
    }).toThrow(TypeError);
    expect(() => {
      (BATTLE_STAGE_SLOTS.foeBackSlots as unknown as unknown[]).pop();
    }).toThrow(TypeError);

    // Coordinates remain untouched across subsequent calls
    const fresh = resolveBattleUnits(battle, false);
    expect(fresh.allies[0]!.pos).toEqual({ x: 430, y: 312 });
    expect(fresh.allies[1]!.pos).toEqual({ x: 196, y: 222 });
    expect(fresh.foes[0]!.pos).toEqual({ x: 780, y: 312 });
    expect(fresh.foes[1]!.pos).toEqual({ x: 966, y: 334 });
  });

  it('bounds 10M sparse battle.allies and battle.foes scans (< 15ms) and skips holes cleanly', () => {
    const sparseAllies = new Array<UnitView>(10_000_000);
    const sparseFoes = new Array<UnitView>(10_000_000);
    const a0 = makeUnit('a0', 'ally', 'front', 80, true);
    const f0 = makeUnit('f0', 'foe', 'front', 90, true);
    const fOut = makeUnit('f_beyond', 'foe', 'back', 90, false);
    sparseAllies[2] = a0;
    sparseFoes[3] = f0;
    sparseFoes[9_999_999] = fOut;

    const battle = makeBattleView(sparseAllies, sparseFoes);
    const t0 = performance.now();
    const resolved = resolveBattleUnits(battle, false);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(15);
    expect(resolved.allies).toHaveLength(1);
    expect(resolved.allies[0]!.unit).toBe(a0);
    expect(resolved.allies[0]!.slotIndex).toBe(2);
    expect(resolved.allies[0]!.isFront).toBe(true);
    expect(resolved.foes).toHaveLength(1);
    expect(resolved.foes[0]!.unit).toBe(f0);
    expect(resolved.foes[0]!.slotIndex).toBe(3);
    expect(resolved.foes[0]!.isFront).toBe(true);
    expect(resolved.primaryFoe).toBe(f0);
  });

  it('guards null, primitives, arrays, revoked battle/array/unit Proxies, and throwing getters without throwing', () => {
    const preRevBattle = Proxy.revocable(
      makeBattleView([makeUnit('a0', 'ally', 'front', 80, true)], [makeUnit('f0', 'foe', 'front', 90, true)]),
      {},
    );
    preRevBattle.revoke();

    for (const bad of [
      null,
      undefined,
      42,
      'invalid',
      true,
      Symbol('battle'),
      [],
      preRevBattle.proxy,
    ]) {
      const res = resolveBattleUnits(bad as unknown as BattleView, true);
      expect(res.allies).toEqual([]);
      expect(res.foes).toEqual([]);
      expect(res.primaryFoe).toBeNull();
      expect(Object.isFrozen(res)).toBe(true);
      expect(Object.isFrozen(res.allies)).toBe(true);
      expect(Object.isFrozen(res.foes)).toBe(true);
    }

    // Post-cache battle Proxy revocation MUST fail closed instead of returning stale cache
    const postRevBattle = Proxy.revocable(
      makeBattleView([makeUnit('a0', 'ally', 'front', 80, true)], [makeUnit('f0', 'foe', 'front', 90, true)]),
      {},
    );
    expect(resolveBattleUnits(postRevBattle.proxy, true).allies).toHaveLength(1);
    postRevBattle.revoke();
    const afterRevoke = resolveBattleUnits(postRevBattle.proxy, true);
    expect(afterRevoke.allies).toEqual([]);
    expect(afterRevoke.foes).toEqual([]);
    expect(afterRevoke.primaryFoe).toBeNull();

    // Throwing getters on battle.allies and battle.foes
    const throwingBattle = {
      get allies() {
        throw new Error('allies boom');
      },
      get foes() {
        throw new Error('foes boom');
      },
    } as unknown as BattleView;
    const throwingRes = resolveBattleUnits(throwingBattle, true);
    expect(throwingRes.allies).toEqual([]);
    expect(throwingRes.foes).toEqual([]);
    expect(throwingRes.primaryFoe).toBeNull();
    expect(Object.isFrozen(throwingRes)).toBe(true);

    // Revoked allies/foes array Proxies + revoked unit Proxies + throwing unit getters
    const revAllies = Proxy.revocable<UnitView[]>([makeUnit('a0', 'ally', 'front', 80, true)], {});
    revAllies.revoke();
    const revFoes = Proxy.revocable<UnitView[]>([makeUnit('f0', 'foe', 'front', 90, true)], {});
    revFoes.revoke();
    const revArrRes = resolveBattleUnits(makeBattleView(revAllies.proxy, revFoes.proxy), false);
    expect(revArrRes.allies).toEqual([]);
    expect(revArrRes.foes).toEqual([]);
    expect(revArrRes.primaryFoe).toBeNull();

    const revUnit = Proxy.revocable(makeUnit('rev_u', 'foe', 'front', 90, true), {});
    revUnit.revoke();
    const throwingUnit = {
      get isActive() {
        throw new Error('isActive boom');
      },
      get hp() {
        throw new Error('hp boom');
      },
      get row() {
        throw new Error('row boom');
      },
    } as unknown as UnitView;
    const goodFoe = makeUnit('f_good', 'foe', 'back', 65, false);
    const mixedFoeBattle = makeBattleView([], [revUnit.proxy, throwingUnit, goodFoe]);
    const mixedRes = resolveBattleUnits(mixedFoeBattle, false);
    expect(mixedRes.primaryFoe).toBe(goodFoe);
    expect(mixedRes.foes.some((f) => f.unit === revUnit.proxy)).toBe(false);
    expect(Object.isFrozen(mixedRes)).toBe(true);

    // Single-read TOCTOU immunity on battle.allies, battle.foes, and foe unit getters
    let alliesPropReads = 0;
    let foesPropReads = 0;
    let isActiveReads = 0;
    let hpReads = 0;
    let rowReads = 0;
    const toctouFoe = {
      ...makeUnit('f_toctou', 'foe', 'front', 50, false),
      get isActive() {
        isActiveReads += 1;
        return false;
      },
      get hp() {
        hpReads += 1;
        return hpReads === 1 ? 50 : 0;
      },
      get row() {
        rowReads += 1;
        return rowReads === 1 ? ('front' as const) : ('back' as const);
      },
    } as unknown as UnitView;
    const toctouBattle = {
      get allies() {
        alliesPropReads += 1;
        return [];
      },
      get foes() {
        foesPropReads += 1;
        return [toctouFoe];
      },
    } as unknown as BattleView;
    const toctouRes = resolveBattleUnits(toctouBattle, false);
    expect(toctouRes.primaryFoe).toBe(toctouFoe);
    expect(alliesPropReads).toBe(1);
    expect(foesPropReads).toBe(1);
    expect(isActiveReads).toBe(1);
    expect(hpReads).toBe(1);
    expect(rowReads).toBe(1);
  });
});

describe('[R160-2][P1] deoverlapChaserStatusBadges cap, teardown release, anti-cubic-stall, and Proxy/frozen guards', () => {
  it('handles 2e6 sparse array and MAX_SAFE_INTEGER without RangeError or multi-MB TypedArray leak', () => {
    const abBefore = process.memoryUsage().arrayBuffers;

    const sparseHuge = new Array<ChaserStatusBadgeRect>(2_000_000);
    sparseHuge[2] = { id: 's1', x: 300, y: 200, width: 80, height: 20 };
    sparseHuge[5] = { id: 's2', x: 310, y: 200, width: 80, height: 20 };
    const t0 = performance.now();
    const sparseProcessed = deoverlapChaserStatusBadges(sparseHuge, undefined, 60, 566, 3);
    const sparseMs = performance.now() - t0;

    expect(sparseMs).toBeLessThan(15);
    expect(sparseProcessed).toBe(2);
    expect(rectsOverlap(sparseHuge[2]!, sparseHuge[5]!)).toBe(false);

    const maxSafeFake = { length: Number.MAX_SAFE_INTEGER } as unknown as ArrayLike<ChaserStatusBadgeRect>;
    const t1 = performance.now();
    expect(() => deoverlapChaserStatusBadges(maxSafeFake, Number.MAX_SAFE_INTEGER, 60, 566, 3)).not.toThrow();
    expect(deoverlapChaserStatusBadges(maxSafeFake, undefined, 60, 566, 3)).toBe(0);
    expect(performance.now() - t1).toBeLessThan(15);

    const abAfter = process.memoryUsage().arrayBuffers;
    // Previously 2e6 allocated ~34 MB across 4 TypedArrays; capped scratch uses < 8 KB
    expect(abAfter - abBefore).toBeLessThan(2 * 1024 * 1024);
  });

  it('caps n=800 dense overlapping badges to prevent O(N^3) stall (< 20ms) while preserving <= 64 badge layout', () => {
    const dense800: ChaserStatusBadgeRect[] = [];
    for (let i = 0; i < 800; i += 1) {
      dense800.push({ id: `chaser_${i}`, x: 200, y: 80, width: 84, height: 20 });
    }
    const t0 = performance.now();
    const processed = deoverlapChaserStatusBadges(dense800, 800, 60, 120, 3);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(20);
    expect(processed).toBeGreaterThan(0);
    expect(processed).toBeLessThanOrEqual(64);
    for (let i = 0; i < processed; i += 1) {
      expect(Number.isFinite(dense800[i]!.y)).toBe(true);
      expect(dense800[i]!.y).toBeGreaterThanOrEqual(60);
      expect(dense800[i]!.y).toBeLessThanOrEqual(120);
    }

    // Normal <= 64 gameplay layout still separates cleanly with 0px overlap
    const normal12: ChaserStatusBadgeRect[] = [];
    for (let i = 0; i < 12; i += 1) {
      normal12.push({ id: `real_${i}`, x: 400 + (i % 3) * 10, y: 240, width: 80, height: 20 });
    }
    expect(deoverlapChaserStatusBadges(normal12, 12, 60, 566, 3)).toBe(12);
    for (let i = 0; i < normal12.length; i += 1) {
      for (let j = i + 1; j < normal12.length; j += 1) {
        expect(rectsOverlap(normal12[i]!, normal12[j]!)).toBe(false);
      }
    }
  });

  it('guards revoked Proxies, throwing getters, primitive entries, and frozen/read-only badge objects without throwing', () => {
    const revBadges = Proxy.revocable<ChaserStatusBadgeRect[]>(
      [{ id: 'a', x: 100, y: 100, width: 80, height: 20 }],
      {},
    );
    revBadges.revoke();
    expect(deoverlapChaserStatusBadges(revBadges.proxy)).toBe(0);

    const throwingLen = new Proxy([] as ChaserStatusBadgeRect[], {
      get(target, prop, receiver) {
        if (prop === 'length') throw new Error('length boom');
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(deoverlapChaserStatusBadges(throwingLen)).toBe(0);

    // Frozen / read-only badge objects (both colliding and with NaN fields) MUST NOT throw
    const frozenA = Object.freeze({ id: 'fa', x: 200, y: 180, width: 80, height: 20 });
    const frozenB = Object.freeze({ id: 'fb', x: 200, y: 180, width: 80, height: 20 });
    const frozenNaN = Object.freeze({
      id: 'fnan',
      x: Number.NaN,
      y: Number.NaN,
      width: Number.NaN,
      height: Number.NaN,
    });
    const mutableC: ChaserStatusBadgeRect = { id: 'mc', x: 200, y: 180, width: 80, height: 20 };

    const revSlot = Proxy.revocable({ id: 'dead', x: 200, y: 180, width: 80, height: 20 }, {});
    revSlot.revoke();
    const throwingSlot = {
      id: 'throw',
      get x() {
        throw new Error('x boom');
      },
      y: 180,
      width: 80,
      height: 20,
    } as unknown as ChaserStatusBadgeRect;

    const mixed = [
      42 as unknown as ChaserStatusBadgeRect,
      revSlot.proxy,
      throwingSlot,
      frozenA,
      frozenB,
      frozenNaN,
      mutableC,
    ];
    expect(() => deoverlapChaserStatusBadges(mixed, mixed.length, 60, 566, 3)).not.toThrow();
    expect(Number.isFinite(mutableC.y)).toBe(true);
    expect(rectsOverlap(frozenA, mutableC)).toBe(false);

    // Teardown releases scratch buffers cleanly and subsequent calls continue working
    const scene = new ExploreScene() as unknown as { dispose(): void };
    expect(() => scene.dispose()).not.toThrow();
    const bare = Object.create(ExploreScene.prototype) as unknown as { teardownResources(d: boolean): void };
    expect(() => bare.teardownResources(true)).not.toThrow();

    const afterTeardown: ChaserStatusBadgeRect[] = [
      { id: 'post_1', x: 300, y: 200, width: 80, height: 20 },
      { id: 'post_2', x: 305, y: 200, width: 80, height: 20 },
    ];
    expect(deoverlapChaserStatusBadges(afterTeardown, 2, 60, 566, 3)).toBe(2);
    expect(rectsOverlap(afterTeardown[0]!, afterTeardown[1]!)).toBe(false);
  });
});

describe('[R160-5][P1] fxSkillCatalog revoked Proxy, throwing getter, TOCTOU cost, and 20M sparse hardening', () => {
  it('guards classifySkillVfxProfile against revoked Proxies, throwing getters, and TOCTOU skill.cost', () => {
    const revSkill = Proxy.revocable(makeSkill(), {});
    revSkill.revoke();
    expect(classifySkillVfxProfile(revSkill.proxy).tier).toBe('light');

    const revEffects = Proxy.revocable([{ kind: 'damage', power: 100 }], {});
    revEffects.revoke();
    const revCost = Proxy.revocable({ type: 'charge', amount: 2 }, {});
    revCost.revoke();
    const revElem = Proxy.revocable({ kind: 'detonate_status' }, {});
    revElem.revoke();

    expect(() =>
      classifySkillVfxProfile(
        makeSkill({
          effects: revEffects.proxy as unknown as SkillDef['effects'],
          cost: revCost.proxy as unknown as SkillDef['cost'],
        }),
      ),
    ).not.toThrow();

    expect(() =>
      classifySkillVfxProfile(
        makeSkill({
          effects: [revElem.proxy as unknown as NonNullable<SkillDef['effects']>[number]],
        }),
      ),
    ).not.toThrow();

    // Throwing getters across skill, cost, and effects
    const throwingSkill = {
      get id() {
        throw new Error('id boom');
      },
      get element() {
        throw new Error('element boom');
      },
      get target() {
        throw new Error('target boom');
      },
      get trigger() {
        throw new Error('trigger boom');
      },
      get effect() {
        throw new Error('effect boom');
      },
      get power() {
        throw new Error('power boom');
      },
      get cost() {
        throw new Error('cost boom');
      },
      get effects() {
        throw new Error('effects boom');
      },
    } as unknown as SkillDef;
    const throwingProfile = classifySkillVfxProfile(throwingSkill);
    expect(throwingProfile.skillId).toBe('');
    expect(throwingProfile.element).toBe('metal');
    expect(throwingProfile.tier).toBe('light');

    // TOCTOU at fxSkillCatalog.ts:119 — skill.cost MUST be read strictly ONCE
    let costReads = 0;
    const toctouSkill = {
      ...makeSkill({ id: 'toctou_ult', power: 110 }),
      get cost() {
        costReads += 1;
        if (costReads === 1) {
          return { type: 'charge', amount: 2 };
        }
        return null;
      },
    } as unknown as SkillDef;
    const toctouProfile = classifySkillVfxProfile(toctouSkill);
    expect(costReads).toBe(1);
    expect(toctouProfile.tier).toBe('ultimate');
  });

  it('caps 20M sparse arrays (< 10ms) across classifySkillVfxProfile, buildSkillVfxCatalog, and resolveSimEvent*', () => {
    // 1. 20M sparse skill.effects
    const sparseEffects = new Array(20_000_000);
    sparseEffects[3] = { kind: 'detonate_status', bonusEffect: 'damage' };
    sparseEffects[19_999_999] = { kind: 'damage', hits: 4, pierceShield: true };
    const t0 = performance.now();
    const prof = classifySkillVfxProfile(makeSkill({ effects: sparseEffects }));
    expect(performance.now() - t0).toBeLessThan(10);
    expect(prof.isDetonate).toBe(true);
    expect(prof.isMultiHit).toBe(false);
    expect(prof.piercesShield).toBe(false);

    // 2. 20M sparse buildSkillVfxCatalog
    const sparseSkills = new Array<SkillDef>(20_000_000);
    sparseSkills[2] = makeSkill({ id: 'sparse_ok' });
    sparseSkills[19_999_999] = makeSkill({ id: 'sparse_beyond' });
    const t1 = performance.now();
    const cat = buildSkillVfxCatalog(sparseSkills);
    expect(performance.now() - t1).toBeLessThan(10);
    expect(cat.has('sparse_ok')).toBe(true);
    expect(cat.has('sparse_beyond')).toBe(false);

    // 3. 20M sparse SimEvent array
    const sparseEvents = new Array<SimEvent>(20_000_000);
    sparseEvents[4] = {
      type: 'attack_resolved',
      skillId: 'echo_bell',
      blockedByShield: 12,
    } as unknown as SimEvent;
    sparseEvents[19_999_999] = {
      type: 'attack_resolved',
      skillId: 'beyond_cap',
      blockedByShield: 99,
    } as unknown as SimEvent;

    const t2 = performance.now();
    expect(resolveSimEventIndex('sim_1_4', sparseEvents)).toBe(4);
    expect(resolveSimEventIndex('sim_1_0', sparseEvents)).toBe(-1); // sparse hole
    expect(resolveSimEventIndex('sim_1_19999999', sparseEvents)).toBe(-1); // beyond 512 cap
    expect(resolveSimEventSkillId('sim_1_4', sparseEvents)).toBe('echo_bell');
    expect(resolveSimEventSkillId('sim_1_19999999', sparseEvents, 19_999_999)).toBeNull();
    expect(resolveSimEventBlockedByShield('sim_1_4', sparseEvents)).toBe(12);
    expect(resolveSimEventBlockedByShield('sim_1_19999999', sparseEvents, 19_999_999)).toBe(0);
    expect(performance.now() - t2).toBeLessThan(10);
  });

  it('guards buildSkillVfxCatalog and resolveSimEvent* against revoked Proxies and throwing getters', () => {
    const revSkills = Proxy.revocable<SkillDef[]>([makeSkill({ id: 'dead' })], {});
    revSkills.revoke();
    expect(buildSkillVfxCatalog(revSkills.proxy).size).toBe(0);

    const revSkillElem = Proxy.revocable(makeSkill({ id: 'dead_elem' }), {});
    revSkillElem.revoke();
    const throwingSkillElem = {
      get id() {
        throw new Error('id boom');
      },
    } as unknown as SkillDef;
    const cat = buildSkillVfxCatalog([revSkillElem.proxy, throwingSkillElem, makeSkill({ id: 'good_s' })]);
    expect(cat.size).toBe(1);
    expect(cat.has('good_s')).toBe(true);

    // Revoked lastEvents Proxy
    const revEvents = Proxy.revocable<SimEvent[]>(
      [{ type: 'attack_resolved', skillId: 'echo_bell', blockedByShield: 7 } as unknown as SimEvent],
      {},
    );
    revEvents.revoke();
    expect(resolveSimEventIndex('sim_1_0', revEvents.proxy)).toBe(-1);
    expect(resolveSimEventSkillId('sim_1_0', revEvents.proxy)).toBeNull();
    expect(resolveSimEventSkillId('sim_1_0', revEvents.proxy, 0)).toBeNull();
    expect(resolveSimEventBlockedByShield('sim_1_0', revEvents.proxy)).toBe(0);
    expect(resolveSimEventBlockedByShield('sim_1_0', revEvents.proxy, 0)).toBe(0);

    // Revoked event element + throwing event getters
    const revEvent = Proxy.revocable(
      { type: 'attack_resolved', skillId: 'echo_bell', blockedByShield: 5 } as unknown as SimEvent,
      {},
    );
    revEvent.revoke();
    const throwingEvent = {
      get type() {
        throw new Error('type boom');
      },
      get skillId() {
        throw new Error('skillId boom');
      },
      get blockedByShield() {
        throw new Error('blocked boom');
      },
    } as unknown as SimEvent;
    const throwingFieldEvent = {
      type: 'attack_resolved',
      get skillId() {
        throw new Error('skillId boom');
      },
      get blockedByShield() {
        throw new Error('blocked boom');
      },
    } as unknown as SimEvent;

    const badEvents: SimEvent[] = [revEvent.proxy, throwingEvent, throwingFieldEvent];
    expect(resolveSimEventSkillId('sim_1_0', badEvents)).toBeNull();
    expect(resolveSimEventSkillId('sim_1_1', badEvents)).toBeNull();
    expect(resolveSimEventSkillId('sim_1_2', badEvents)).toBeNull();
    expect(resolveSimEventBlockedByShield('sim_1_0', badEvents)).toBe(0);
    expect(resolveSimEventBlockedByShield('sim_1_1', badEvents)).toBe(0);
    expect(resolveSimEventBlockedByShield('sim_1_2', badEvents)).toBe(0);
  });
});

describe('[R160-7a-scene][P1] parseFloorThemeModeQuery & parseBattleRewardModeQuery non-string/Proxy guards', () => {
  it('returns false without throwing on null, undefined, primitives, objects, and revoked Proxies', () => {
    const revProxy = Proxy.revocable({}, {});
    revProxy.revoke();

    for (const bad of [null, undefined, 0, 123, true, {}, [], Symbol('q'), revProxy.proxy]) {
      expect(() => parseFloorThemeModeQuery(bad as unknown as string)).not.toThrow();
      expect(parseFloorThemeModeQuery(bad as unknown as string)).toBe(false);
      expect(() => parseBattleRewardModeQuery(bad as unknown as string)).not.toThrow();
      expect(parseBattleRewardModeQuery(bad as unknown as string)).toBe(false);
    }

    // Valid query strings still parse identically
    expect(parseFloorThemeModeQuery('')).toBe(false);
    expect(parseFloorThemeModeQuery('?floorTheme=1')).toBe(true);
    expect(parseFloorThemeModeQuery('?floortheme=TRUE#frag')).toBe(true);
    expect(parseFloorThemeModeQuery('?floorTheme=0')).toBe(false);
    expect(parseBattleRewardModeQuery('')).toBe(false);
    expect(parseBattleRewardModeQuery('?battleReward=1')).toBe(true);
    expect(parseBattleRewardModeQuery('?battlereward=true#frag')).toBe(true);
    expect(parseBattleRewardModeQuery('?battleReward=false')).toBe(false);
  });
});

describe('[R160] Protected anchors, teardown wiring, and hygiene guardrails', () => {
  it('preserves all ExploreScene protected anchors, teardown scratch release, and zero forbidden terms / literal stars', () => {
    const root = process.cwd();
    const sceneSrc = fs.readFileSync(path.resolve(root, 'src/scenes/ExploreScene.ts'), 'utf8');
    const coordsSrc = fs.readFileSync(path.resolve(root, 'src/render/coords.ts'), 'utf8');
    const catalogSrc = fs.readFileSync(path.resolve(root, 'src/render/fxSkillCatalog.ts'), 'utf8');

    // Protected anchor: '\ninterface PositionedBattleUnit' verbatim
    expect(sceneSrc).toContain('\ninterface PositionedBattleUnit');
    expect(sceneSrc).not.toContain('export interface PositionedBattleUnit');
    expect(sceneSrc).toContain('export type { PositionedBattleUnit, ResolvedBattleUnits };');

    // Protected anchor: ExploreScene.ts:1341 ±80 contains DEFAULT_MAX_FLOORS = 5
    const lines = sceneSrc.split(/\r?\n/);
    const anchorWindow = lines.slice(1341 - 81, 1341 + 80).join('\n');
    expect(anchorWindow).toContain('DEFAULT_MAX_FLOORS = 5');

    // Protected anchor: dispatch -> boundOutroUnitIds.clear() <= 470
    const dispatchIdx = sceneSrc.indexOf('private dispatch(');
    const boundClearIdx = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dispatchIdx);
    expect(dispatchIdx).toBeGreaterThan(-1);
    expect(boundClearIdx).toBeGreaterThan(dispatchIdx);
    expect(boundClearIdx - dispatchIdx).toBeLessThanOrEqual(470);

    // Protected anchor: flushDeferredBattleTurnAction -> shrineOfferModal?.isOpen <= 700
    const flushIdx = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    const shrineIdx = sceneSrc.indexOf("typeof this.shrineOfferModal?.isOpen === 'function'", flushIdx);
    expect(flushIdx).toBeGreaterThan(-1);
    expect(shrineIdx).toBeGreaterThan(flushIdx);
    expect(shrineIdx - flushIdx).toBeLessThanOrEqual(700);

    // Zero literal star (\u2605) & zero forbidden terms in touched render files
    for (const src of [coordsSrc, catalogSrc]) {
      expect(src).not.toContain('\u2605');
      expect(findForbiddenTerm(src)).toBeNull();
    }
    expect(sceneSrc).not.toContain('\u2605');
  });
});
