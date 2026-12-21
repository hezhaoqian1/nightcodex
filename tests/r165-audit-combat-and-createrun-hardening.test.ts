import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  computePactFactors,
  createEnemyCreature,
  createInitialBattleState,
} from '../src/sim/battle/combat';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type CodexEntry,
  type CodexSnapshot,
  type CreatureInstance,
  type Input,
  type Loadout,
  type RunState,
} from '../src/sim/index';

const STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function makeRevokedProxy<T extends object>(target: T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeGuardedSparseArray<T>(
  declaredLength: number,
  maxAllowedIndex: number,
  seeded: Readonly<Record<number, T>> = {},
): { readonly arr: readonly T[]; readonly getOverCapReads: () => number } {
  const backing: Record<number, T> = { ...seeded };
  let overCapReads = 0;
  const arr = new Proxy([] as T[], {
    get(_t, prop) {
      if (prop === 'length') return declaredLength;
      if (prop === Symbol.iterator) {
        return function* () {
          for (let i = 0; i < declaredLength; i += 1) {
            if (i >= maxAllowedIndex) {
              overCapReads += 1;
              throw new Error(`UNBOUNDED_ITERATOR_AT_${String(i)}`);
            }
            yield backing[i] as T;
          }
        };
      }
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0) {
          if (idx >= maxAllowedIndex) {
            overCapReads += 1;
            throw new Error(`UNBOUNDED_GET_AT_${String(idx)}`);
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
          if (idx >= maxAllowedIndex) {
            overCapReads += 1;
            throw new Error(`UNBOUNDED_HAS_AT_${String(idx)}`);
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
          if (idx >= maxAllowedIndex) {
            overCapReads += 1;
            throw new Error(`UNBOUNDED_DESC_AT_${String(idx)}`);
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
  return { arr, getOverCapReads: () => overCapReads };
}

function makeBattleRunState(options?: {
  readonly seed?: number;
  readonly faintActive?: boolean;
  readonly isBoss?: boolean;
  readonly enemySpeciesId?: string;
  readonly battlePatch?: Partial<BattleState>;
}): RunState {
  const base = createRun(options?.seed ?? 165001, {
    starterParty: STARTERS,
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const enc = base.dungeon.encounters[0] ?? {
    id: 'enc_r165_1',
    pos: { x: 1, y: 1 },
    speciesId: 'echo_eave',
    tier: 'common' as const,
    aiState: 'idle' as const,
    aggroRadius: 3,
    resolved: false,
  };
  const speciesId = options?.enemySpeciesId ?? enc.speciesId;
  const enemy = createEnemyCreature(
    { ...enc, speciesId, tier: options?.isBoss ? 'boss' : enc.tier },
    base.floor,
    0x165a11,
    CONTENT_PACK,
  );
  const party = options?.faintActive
    ? {
        ...base.party,
        members: base.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      }
    : base.party;
  const battle = createInitialBattleState(
    { ...enc, speciesId, tier: options?.isBoss ? 'boss' : enc.tier },
    [enemy],
    party,
    base.floorHostility,
    CONTENT_PACK,
    base.relics,
  );
  return {
    ...base,
    phase: 'battle',
    party,
    battle: {
      ...battle,
      ...(options?.battlePatch ?? {}),
    },
  };
}

function findSpeciesWithCondition(kind: 'shield_broken' | 'advantage_hits'): string {
  const found = CONTENT_PACK.species.find((s) => s.bondCondition?.kind === kind);
  if (found === undefined) {
    throw new Error(`Expected a species with bondCondition.kind === ${kind}`);
  }
  return found.id;
}

describe('[R165-1][P1] combat.ts battle tracking fields (triggeredOnceKeys, brokenEnemyUids, enemyAdvantageHitsByUid)', () => {
  const shieldBrokenSpeciesId = findSpeciesWithCondition('shield_broken');
  const advantageHitsSpeciesId = findSpeciesWithCondition('advantage_hits');

  const battleActions: readonly { readonly label: string; readonly input: Input; readonly faintActive?: boolean }[] = [
    { label: 'use_skill', input: { type: 'use_skill', skillIndex: 0 } },
    { label: 'attempt_pact', input: { type: 'attempt_pact', targetIndex: 0 } },
    { label: 'switch_active(living)', input: { type: 'switch_active', memberIndex: 1 } },
    { label: 'switch_active(fainted_active)', input: { type: 'switch_active', memberIndex: 1 }, faintActive: true },
  ];

  it('bounds 2e7 sparse arrays on triggeredOnceKeys and brokenEnemyUids (< 25ms) while preserving index-0 keys across all battle actions', () => {
    // Allocate ONE pair of 20M sparse arrays (~315 MB total in V8) and warm up JIT + large-object
    // heap once so V8 GC pauses do not distort step() timings under host load.
    const sparseOnce = new Array<string>(20_000_000);
    sparseOnce[0] = 'relic:r165_once_keep:0';
    const sparseBroken = new Array<string>(20_000_000);
    const warmup = makeBattleRunState({ seed: 165100 });
    sparseBroken[0] = warmup.battle!.enemies[0]!.uid;
    step(
      {
        ...warmup,
        battle: {
          ...warmup.battle!,
          enemyShieldBroken: true,
          triggeredOnceKeys: sparseOnce,
          brokenEnemyUids: sparseBroken,
        },
      },
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );

    for (const action of battleActions) {
      const baseState = makeBattleRunState({
        seed: 165101,
        faintActive: action.faintActive,
      });
      const enemyUid = baseState.battle!.enemies[0]!.uid;
      sparseBroken[0] = enemyUid;

      const hostileState: RunState = {
        ...baseState,
        battle: {
          ...baseState.battle!,
          enemyShieldBroken: true,
          triggeredOnceKeys: sparseOnce,
          brokenEnemyUids: sparseBroken,
        },
      };

      const t0 = performance.now();
      const out = step(hostileState, action.input, CONTENT_PACK);
      const elapsed = performance.now() - t0;

      expect(elapsed, `${action.label} with 2e7 sparse arrays`).toBeLessThan(25);
      expect(() => stateHash(out), `${action.label} stateHash`).not.toThrow();
      if (out.battle !== null) {
        expect(out.battle.triggeredOnceKeys ?? []).toContain('relic:r165_once_keep:0');
        expect(out.battle.brokenEnemyUids ?? []).toContain(enemyUid);
      }
    }

    // Verify zero over-cap reads via guarded sparse Proxy on both fields
    const baseState = makeBattleRunState({ seed: 165102, enemySpeciesId: shieldBrokenSpeciesId });
    const enemyUid = baseState.battle!.enemies[0]!.uid;
    const guardedOnce = makeGuardedSparseArray<string>(20_000_000, 256, {
      0: 'relic:r165_guarded:0',
    });
    const guardedBroken = makeGuardedSparseArray<string>(20_000_000, 256, {
      0: enemyUid,
    });
    const outPact = step(
      {
        ...baseState,
        battle: {
          ...baseState.battle!,
          enemyShieldBroken: true,
          triggeredOnceKeys: guardedOnce.arr,
          brokenEnemyUids: guardedBroken.arr,
        },
      },
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(guardedOnce.getOverCapReads()).toBe(0);
    expect(guardedBroken.getOverCapReads()).toBe(0);
    expect(outPact.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
    expect(() => stateHash(outPact)).not.toThrow();
  });

  it('survives revoked Proxies on triggeredOnceKeys, brokenEnemyUids, and enemyAdvantageHitsByUid across all battle actions without crashing', () => {
    for (const action of battleActions) {
      for (const field of ['triggeredOnceKeys', 'brokenEnemyUids', 'enemyAdvantageHitsByUid'] as const) {
        const baseState = makeBattleRunState({
          seed: 165110,
          faintActive: action.faintActive,
          enemySpeciesId:
            action.label === 'attempt_pact' && field === 'brokenEnemyUids'
              ? shieldBrokenSpeciesId
              : action.label === 'attempt_pact' && field === 'enemyAdvantageHitsByUid'
                ? advantageHitsSpeciesId
                : undefined,
        });
        const revValue =
          field === 'enemyAdvantageHitsByUid'
            ? makeRevokedProxy<Record<string, number>>({})
            : makeRevokedProxy<string[]>([]);

        const hostileBattle: BattleState = {
          ...baseState.battle!,
          ...(field === 'brokenEnemyUids' ? { enemyShieldBroken: true } : {}),
          ...(field === 'enemyAdvantageHitsByUid' ? { enemyAdvantageHits: 3 } : {}),
          [field]: revValue,
        };
        const hostileState: RunState = { ...baseState, battle: hostileBattle };

        let out!: RunState;
        expect(() => {
          out = step(hostileState, action.input, CONTENT_PACK);
        }, `${action.label} with revoked ${field}`).not.toThrow();
        expect(() => stateHash(out), `${action.label} stateHash after revoked ${field}`).not.toThrow();
      }
    }

    // Revoked brokenEnemyUids must NOT bypass shield_broken bondCondition in computePactFactors
    const s = makeBattleRunState({ seed: 165111, enemySpeciesId: shieldBrokenSpeciesId });
    const enemy = s.battle!.enemies[0]!;
    const revBroken = makeRevokedProxy<string[]>([enemy.uid]);
    const factors = computePactFactors(
      enemy,
      s.party,
      0,
      false,
      true,
      1,
      CONTENT_PACK,
      0,
      0,
      revBroken,
      undefined,
    );
    expect(factors.conditionMet).toBe(false);
  });

  it('survives throwing getters on battle tracking properties, throwing element/value getters, Symbol length, and unsafe keys while preserving valid entries', () => {
    // 1. Throwing property getters directly on battle (with intact sim-owned enemies/intents)
    for (const action of battleActions) {
      const s0 = makeBattleRunState({ seed: 165120 });
      const stepped = step(s0, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      const baseState = action.faintActive
        ? {
            ...stepped,
            party: {
              ...stepped.party,
              members: stepped.party.members.map((m, idx) =>
                idx === stepped.party.activeIndex ? { ...m, hp: 0 } : m,
              ),
            },
          }
        : stepped;
      const throwingBattle: Record<string, unknown> = { ...baseState.battle! };
      for (const prop of ['triggeredOnceKeys', 'brokenEnemyUids', 'enemyAdvantageHitsByUid']) {
        Object.defineProperty(throwingBattle, prop, {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error(`BOOM_${prop}`);
          },
        });
      }
      const actionInput: Input =
        action.input.type === 'switch_active'
          ? { type: 'switch_active', memberIndex: baseState.party.activeIndex === 0 ? 1 : 0 }
          : action.input;
      let out!: RunState;
      expect(() => {
        out = step(
          { ...baseState, battle: throwingBattle as unknown as BattleState },
          actionInput,
          CONTENT_PACK,
        );
      }, `${action.label} with throwing battle getters`).not.toThrow();
      expect(() => stateHash(out), `${action.label} stateHash after throwing battle getters`).not.toThrow();
    }

    // 2. Throwing element getter at index 0 with valid entry at index 1 + unsafe keys + throwing value getter
    const baseState = makeBattleRunState({ seed: 165121 });
    const enemyUid = baseState.battle!.enemies[0]!.uid;

    const evilOnce: unknown[] = [];
    Object.defineProperty(evilOnce, 0, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('BOOM_ONCE_ELEM');
      },
    });
    evilOnce[1] = '__proto__';
    evilOnce[2] = 'constructor';
    evilOnce[3] = 'relic:r165_survives:0';

    const evilBroken: unknown[] = [];
    Object.defineProperty(evilBroken, 0, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('BOOM_BROKEN_ELEM');
      },
    });
    evilBroken[1] = 'prototype';
    evilBroken[2] = enemyUid;

    const evilAdv: Record<string, unknown> = {};
    Object.defineProperty(evilAdv, '__proto__', {
      enumerable: true,
      configurable: true,
      value: 99,
    });
    Object.defineProperty(evilAdv, 'bad_uid', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('BOOM_ADV_VAL');
      },
    });
    evilAdv[enemyUid] = 2;

    const out = step(
      {
        ...baseState,
        battle: {
          ...baseState.battle!,
          enemyShieldBroken: true,
          enemyAdvantageHits: 2,
          triggeredOnceKeys: evilOnce as readonly string[],
          brokenEnemyUids: evilBroken as readonly string[],
          enemyAdvantageHitsByUid: evilAdv as Readonly<Record<string, number>>,
        },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(out)).not.toThrow();
    expect(out.battle).not.toBeNull();
    expect(out.battle!.triggeredOnceKeys).toContain('relic:r165_survives:0');
    expect(out.battle!.triggeredOnceKeys).not.toContain('__proto__');
    expect(out.battle!.triggeredOnceKeys).not.toContain('constructor');
    expect(out.battle!.brokenEnemyUids).toContain(enemyUid);
    expect(out.battle!.brokenEnemyUids).not.toContain('prototype');
    expect(out.battle!.enemyAdvantageHitsByUid?.[enemyUid]).toBeGreaterThanOrEqual(2);
    expect(Object.prototype.hasOwnProperty.call(out.battle!.enemyAdvantageHitsByUid ?? {}, '__proto__')).toBe(false);

    // 3. Proxy whose length returns a Symbol
    const symLenArr = new Proxy([] as string[], {
      get(target, prop, receiver) {
        if (prop === 'length') return Symbol('bad_len') as unknown as number;
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      step(
        {
          ...baseState,
          battle: {
            ...baseState.battle!,
            triggeredOnceKeys: symLenArr,
            brokenEnemyUids: symLenArr,
          },
        },
        { type: 'use_skill', skillIndex: 0 },
        CONTENT_PACK,
      ),
    ).not.toThrow();
  });

  it('reads battle.triggeredOnceKeys, brokenEnemyUids, and enemyAdvantageHitsByUid strictly ONCE per step (zero TOCTOU)', () => {
    // 1. use_skill must read battle.triggeredOnceKeys strictly ONCE (not filtered twice),
    //    even when battle.enemies & enemyIntents are intact sim-owned shells (fast path).
    {
      const s0 = makeBattleRunState({ seed: 165130 });
      const baseState = step(s0, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      let onceReads = 0;
      const toctouBattle: Record<string, unknown> = { ...baseState.battle! };
      Object.defineProperty(toctouBattle, 'triggeredOnceKeys', {
        enumerable: true,
        configurable: true,
        get() {
          onceReads += 1;
          if (onceReads > 1) {
            throw new Error('TOCTOU_DOUBLE_READ_ONCE_KEYS');
          }
          return ['relic:r165_single_read:0'];
        },
      });
      const out = step(
        { ...baseState, battle: toctouBattle as unknown as BattleState },
        { type: 'use_skill', skillIndex: 0 },
        CONTENT_PACK,
      );
      expect(onceReads).toBe(1);
      if (out.battle !== null) {
        expect(out.battle.triggeredOnceKeys).toContain('relic:r165_single_read:0');
      }
      expect(() => stateHash(out)).not.toThrow();
    }

    // 2. attempt_pact must read battle.brokenEnemyUids & enemyAdvantageHitsByUid strictly ONCE
    {
      const s0 = makeBattleRunState({ seed: 165131, enemySpeciesId: shieldBrokenSpeciesId });
      const baseState = step(s0, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      const enemyUid = baseState.battle!.enemies[0]!.uid;
      let brokenReads = 0;
      let advReads = 0;
      const toctouBattle: Record<string, unknown> = {
        ...baseState.battle!,
        enemyShieldBroken: true,
      };
      Object.defineProperty(toctouBattle, 'brokenEnemyUids', {
        enumerable: true,
        configurable: true,
        get() {
          brokenReads += 1;
          if (brokenReads > 1) {
            throw new Error('TOCTOU_DOUBLE_READ_BROKEN_UIDS');
          }
          return [enemyUid];
        },
      });
      Object.defineProperty(toctouBattle, 'enemyAdvantageHitsByUid', {
        enumerable: true,
        configurable: true,
        get() {
          advReads += 1;
          if (advReads > 1) {
            throw new Error('TOCTOU_DOUBLE_READ_ADV_HITS');
          }
          return { [enemyUid]: 2 };
        },
      });
      const out = step(
        { ...baseState, battle: toctouBattle as unknown as BattleState },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(brokenReads).toBe(1);
      expect(advReads).toBe(1);
      expect(out.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
      expect(() => stateHash(out)).not.toThrow();
    }

    // 3. switch_active (fainted-active branch) must read all three tracking properties strictly ONCE
    {
      const baseState = makeBattleRunState({ seed: 165132, faintActive: true });
      const enemyUid = baseState.battle!.enemies[0]!.uid;
      let onceReads = 0;
      let brokenReads = 0;
      let advReads = 0;
      const toctouBattle: Record<string, unknown> = {
        ...baseState.battle!,
        enemyShieldBroken: true,
      };
      Object.defineProperty(toctouBattle, 'triggeredOnceKeys', {
        enumerable: true,
        configurable: true,
        get() {
          onceReads += 1;
          if (onceReads > 1) throw new Error('TOCTOU_SWITCH_ONCE');
          return ['relic:r165_switch:0'];
        },
      });
      Object.defineProperty(toctouBattle, 'brokenEnemyUids', {
        enumerable: true,
        configurable: true,
        get() {
          brokenReads += 1;
          if (brokenReads > 1) throw new Error('TOCTOU_SWITCH_BROKEN');
          return [enemyUid];
        },
      });
      Object.defineProperty(toctouBattle, 'enemyAdvantageHitsByUid', {
        enumerable: true,
        configurable: true,
        get() {
          advReads += 1;
          if (advReads > 1) throw new Error('TOCTOU_SWITCH_ADV');
          return { [enemyUid]: 3 };
        },
      });
      const out = step(
        { ...baseState, battle: toctouBattle as unknown as BattleState },
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(onceReads).toBe(1);
      expect(brokenReads).toBe(1);
      expect(advReads).toBe(1);
      expect(() => stateHash(out)).not.toThrow();
    }
  });
});

describe('[R165-3][P1] src/sim/index.ts createRun codex & affix DoS + hostile Proxy/getter hardening', () => {
  const realAffix0 = CONTENT_PACK.affixes[0]!.id;
  const realAffix1 = CONTENT_PACK.affixes[1]!.id;

  it('bounds 2e7 sparse arrays on starter.affixes and codex.entries[k].discoveredAffixes (< 25ms) while preserving index-0 affixes', () => {
    const sparseStarterAffixes = new Array<string>(20_000_000);
    sparseStarterAffixes[0] = realAffix0;
    const sparseDiscoveredAffixes = new Array<string>(20_000_000);
    sparseDiscoveredAffixes[0] = realAffix1;

    const codex: CodexSnapshot = {
      entries: {
        echo_eave: {
          speciesId: 'echo_eave',
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: sparseDiscoveredAffixes,
        },
      },
      pactedSpeciesCount: 1,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: 11,
    };

    // Warm up createRun once so timing measures sparse array handling, not cold JIT/GC init.
    createRun(165200, { starterParty: STARTERS, maxFloors: 5, content: CONTENT_PACK, codex });

    const t0 = performance.now();
    const run = createRun(165201, {
      starterParty: [{ speciesId: 'echo_eave', affixes: sparseStarterAffixes }],
      maxFloors: 5,
      content: CONTENT_PACK,
      codex,
    });
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(25);
    expect(run.party.members[0]!.affixes).toEqual([realAffix0]);
    expect(run.codex.entries['echo_eave']!.discoveredAffixes).toContain(realAffix0);
    expect(run.codex.entries['echo_eave']!.discoveredAffixes).toContain(realAffix1);
    expect(() => stateHash(run)).not.toThrow();
  });

  it('eliminates O(N^2) slowdown on 15,000 distinct affixes in starter.affixes and codex discoveredAffixes (< 25ms)', () => {
    const manyStarterAffixes: string[] = [realAffix0];
    const manyCodexAffixes: string[] = [realAffix1];
    for (let i = 0; i < 15_000; i += 1) {
      manyStarterAffixes.push(`synth_starter_affix_${String(i)}`);
      manyCodexAffixes.push(`synth_codex_affix_${String(i)}`);
    }

    const codex: CodexSnapshot = {
      entries: {
        corrode_moss: {
          speciesId: 'corrode_moss',
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: manyCodexAffixes,
        },
      },
      pactedSpeciesCount: 1,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: 11,
    };

    const t0 = performance.now();
    const run = createRun(165202, {
      starterParty: [{ speciesId: 'echo_eave', affixes: manyStarterAffixes }],
      maxFloors: 5,
      content: CONTENT_PACK,
      codex,
    });
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(25);
    expect(run.party.members[0]!.affixes).toContain(realAffix0);
    expect(run.party.members[0]!.affixes.length).toBeLessThanOrEqual(1024);
    expect(run.codex.entries['corrode_moss']!.discoveredAffixes).toContain(realAffix1);
    expect(run.codex.entries['corrode_moss']!.discoveredAffixes.length).toBeLessThanOrEqual(1024);
    expect(() => stateHash(run)).not.toThrow();
  });

  it('survives revoked Proxies on loadout.codex, codex.entries, codex entry, discoveredAffixes, and starter.affixes', () => {
    const revCodex = makeRevokedProxy<CodexSnapshot>({
      entries: {},
      pactedSpeciesCount: 0,
      totalSpeciesCount: 84,
      globalBonusBp: 0,
    });
    const revEntries = makeRevokedProxy<Record<string, CodexEntry>>({});
    const revEntry = makeRevokedProxy<CodexEntry>({
      speciesId: 'echo_eave',
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    });
    const revAffixes = makeRevokedProxy<string[]>([realAffix0]);

    const cases: readonly { readonly label: string; readonly loadout: Loadout }[] = [
      {
        label: 'revoked codex',
        loadout: { starterParty: STARTERS, maxFloors: 5, content: CONTENT_PACK, codex: revCodex },
      },
      {
        label: 'revoked codex.entries',
        loadout: {
          starterParty: STARTERS,
          maxFloors: 5,
          content: CONTENT_PACK,
          codex: { entries: revEntries, pactedSpeciesCount: 1, totalSpeciesCount: 84, globalBonusBp: 11 },
        },
      },
      {
        label: 'revoked codex entry alongside valid entry',
        loadout: {
          starterParty: STARTERS,
          maxFloors: 5,
          content: CONTENT_PACK,
          codex: {
            entries: {
              echo_eave: revEntry,
              seal_script: {
                speciesId: 'seal_script',
                seenCount: 2,
                pactedCount: 1,
                discoveredAffixes: [realAffix1],
              },
            },
            pactedSpeciesCount: 2,
            totalSpeciesCount: 84,
            globalBonusBp: 23,
          },
        },
      },
      {
        label: 'revoked discoveredAffixes',
        loadout: {
          starterParty: STARTERS,
          maxFloors: 5,
          content: CONTENT_PACK,
          codex: {
            entries: {
              seal_script: {
                speciesId: 'seal_script',
                seenCount: 2,
                pactedCount: 1,
                discoveredAffixes: revAffixes,
              },
            },
            pactedSpeciesCount: 1,
            totalSpeciesCount: 84,
            globalBonusBp: 11,
          },
        },
      },
      {
        label: 'revoked starter.affixes',
        loadout: {
          starterParty: [{ speciesId: 'echo_eave', affixes: revAffixes }],
          maxFloors: 5,
          content: CONTENT_PACK,
        },
      },
    ];

    for (const tc of cases) {
      let run!: RunState;
      expect(() => {
        run = createRun(165210, tc.loadout);
      }, tc.label).not.toThrow();
      expect(() => stateHash(run), `${tc.label} stateHash`).not.toThrow();
      if (tc.label === 'revoked codex entry alongside valid entry') {
        expect(run.codex.entries['seal_script']?.pactedCount).toBe(1);
        expect(run.codex.entries['seal_script']?.discoveredAffixes).toEqual([realAffix1]);
      }
      if (tc.label === 'revoked discoveredAffixes') {
        expect(run.codex.entries['seal_script']?.pactedCount).toBe(1);
        expect(run.codex.entries['seal_script']?.discoveredAffixes).toEqual([]);
      }
    }
  });

  it('survives throwing getters on loadout.codex, codex fields, entry fields, and starter.affixes (including rollStarterAffixes=true) with zero TOCTOU', () => {
    // 1. Throwing loadout.codex getter
    const throwingLoadout: Record<string, unknown> = {
      starterParty: STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    };
    Object.defineProperty(throwingLoadout, 'codex', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('BOOM_CODEX_PROP');
      },
    });
    expect(() => createRun(165220, throwingLoadout as unknown as Loadout)).not.toThrow();

    // 2. Throwing getters inside codex & entry & starter.affixes
    const evilEntry: Record<string, unknown> = {};
    for (const k of ['speciesId', 'seenCount', 'pactedCount', 'discoveredAffixes']) {
      Object.defineProperty(evilEntry, k, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error(`BOOM_ENTRY_${k}`);
        },
      });
    }
    const evilEntries: Record<string, unknown> = {
      seal_script: evilEntry,
    };
    Object.defineProperty(evilEntries, 'throwing_slot', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('BOOM_ENTRIES_KEY');
      },
    });
    const evilCodex: Record<string, unknown> = {
      entries: evilEntries,
    };
    Object.defineProperty(evilCodex, 'totalSpeciesCount', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('BOOM_TOTAL');
      },
    });

    const evilStarter: Record<string, unknown> = { speciesId: 'echo_eave' };
    Object.defineProperty(evilStarter, 'affixes', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('BOOM_STARTER_AFFIXES');
      },
    });

    for (const rollStarterAffixes of [false, true]) {
      let run!: RunState;
      expect(() => {
        run = createRun(165221, {
          starterParty: [evilStarter as unknown as { readonly speciesId: string; readonly affixes?: readonly string[] }],
          maxFloors: 5,
          content: CONTENT_PACK,
          codex: evilCodex as unknown as CodexSnapshot,
          rollStarterAffixes,
        });
      }, `rollStarterAffixes=${String(rollStarterAffixes)}`).not.toThrow();
      expect(() => stateHash(run)).not.toThrow();
    }

    // 3. Throwing element getter at index 0 + valid affix at index 1
    const elemThrowAffixes: unknown[] = [];
    Object.defineProperty(elemThrowAffixes, 0, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('BOOM_AFFIX_ELEM');
      },
    });
    elemThrowAffixes[1] = realAffix0;
    const runElem = createRun(165222, {
      starterParty: [{ speciesId: 'echo_eave', affixes: elemThrowAffixes as readonly string[] }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(runElem.party.members[0]!.affixes).toEqual([realAffix0]);

    // 4. Single-read TOCTOU check on loadout.codex and starter.affixes
    let codexReads = 0;
    let starterAffixReads = 0;
    const toctouStarter: Record<string, unknown> = { speciesId: 'echo_eave' };
    Object.defineProperty(toctouStarter, 'affixes', {
      enumerable: true,
      configurable: true,
      get() {
        starterAffixReads += 1;
        if (starterAffixReads > 1) throw new Error('TOCTOU_STARTER_AFFIXES');
        return [realAffix0];
      },
    });
    const toctouLoadout: Record<string, unknown> = {
      starterParty: [toctouStarter],
      maxFloors: 5,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
    };
    Object.defineProperty(toctouLoadout, 'codex', {
      enumerable: true,
      configurable: true,
      get() {
        codexReads += 1;
        if (codexReads > 1) throw new Error('TOCTOU_LOADOUT_CODEX');
        return {
          entries: {
            seal_script: {
              speciesId: 'seal_script',
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: [realAffix1],
            },
          },
          pactedSpeciesCount: 1,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: 11,
        } satisfies CodexSnapshot;
      },
    });
    const runToctou = createRun(165223, toctouLoadout as unknown as Loadout);
    expect(codexReads).toBe(1);
    expect(starterAffixReads).toBe(1);
    expect(runToctou.party.members[0]!.affixes).toEqual([realAffix0]);
    expect(runToctou.codex.entries['seal_script']?.pactedCount).toBe(1);
    expect(runToctou.codex.entries['seal_script']?.discoveredAffixes).toEqual([realAffix1]);
  });

  it('rejects __proto__/constructor/prototype pollution and preserves normal carried codex bonus & affix scaling', () => {
    const entries: Record<string, CodexEntry> = {};
    Object.defineProperty(entries, '__proto__', {
      enumerable: true,
      configurable: true,
      value: { speciesId: '__proto__', seenCount: 9, pactedCount: 9, discoveredAffixes: ['__proto__'] },
    });
    entries['constructor'] = {
      speciesId: 'constructor',
      seenCount: 3,
      pactedCount: 3,
      discoveredAffixes: ['constructor'],
    };
    // Add 50% real pacted species (ceil(total / 2) -> >= +500 bp = +5% stats)
    const halfSpecies = Math.ceil(CONTENT_PACK.species.length / 2);
    for (let i = 0; i < halfSpecies; i += 1) {
      const sp = CONTENT_PACK.species[i]!;
      entries[sp.id] = {
        speciesId: sp.id,
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: ['__proto__', 'prototype', realAffix1],
      };
    }

    const baseRun = createRun(165230, {
      starterParty: [{ speciesId: 'echo_eave', affixes: [realAffix0] }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const bonusRun = createRun(165230, {
      starterParty: [
        {
          speciesId: 'echo_eave',
          affixes: ['__proto__', 'constructor', 'prototype', realAffix0, realAffix0],
        },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      codex: {
        entries,
        pactedSpeciesCount: halfSpecies,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 500,
      },
    });

    expect(bonusRun.party.members[0]!.affixes).toEqual([realAffix0]);
    expect(bonusRun.party.members[0]!.maxHp).toBeGreaterThan(baseRun.party.members[0]!.maxHp);
    expect(Object.prototype.hasOwnProperty.call(bonusRun.codex.entries, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(bonusRun.codex.entries, 'constructor')).toBe(false);
    expect(bonusRun.codex.entries[CONTENT_PACK.species[0]!.id]!.discoveredAffixes).not.toContain('__proto__');
    expect(bonusRun.codex.entries[CONTENT_PACK.species[0]!.id]!.discoveredAffixes).not.toContain('prototype');
    expect(bonusRun.codex.entries[CONTENT_PACK.species[0]!.id]!.discoveredAffixes).toContain(realAffix1);
    expect(bonusRun.codex.globalBonusBp).toBeGreaterThanOrEqual(500);
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });
});

describe('[R165 R2 Red-Team Regressions] P1-1..3 + P2-4', () => {
  const shieldBrokenSpeciesId = findSpeciesWithCondition('shield_broken');
  const advantageHitsSpeciesId = findSpeciesWithCondition('advantage_hits');

  it('[P1-1] createRun rejects revoked Proxy loadout/starterParty/spec and sparse holes with RangeError, and reads starterParty & speciesId strictly ONCE (zero TOCTOU)', () => {
    // 1. Revoked Proxy / non-object / sparse hole / >3 length must throw RangeError (never raw TypeError)
    const revLoadout = makeRevokedProxy<Loadout>({ starterParty: STARTERS });
    const revStarterParty = makeRevokedProxy([{ speciesId: 'echo_eave' }]);
    const revSpec = makeRevokedProxy({ speciesId: 'echo_eave' });
    const sparseParty = new Array<{ readonly speciesId: string }>(2);
    sparseParty[1] = { speciesId: 'echo_eave' };
    const sparse20M = makeGuardedSparseArray<{ readonly speciesId: string }>(20_000_000, 4, {
      0: { speciesId: 'echo_eave' },
    });

    expect(() => createRun(165301, null as unknown as Loadout)).toThrow(RangeError);
    expect(() => createRun(165301, [] as unknown as Loadout)).toThrow(RangeError);
    expect(() => createRun(165301, revLoadout)).toThrow(RangeError);
    expect(() =>
      createRun(165301, { starterParty: revStarterParty, content: CONTENT_PACK }),
    ).toThrow(RangeError);
    expect(() =>
      createRun(165301, { starterParty: [revSpec], content: CONTENT_PACK }),
    ).toThrow(RangeError);
    expect(() =>
      createRun(165301, { starterParty: sparseParty, content: CONTENT_PACK }),
    ).toThrow(RangeError);
    expect(() =>
      createRun(165301, { starterParty: sparse20M.arr, content: CONTENT_PACK }),
    ).toThrow(RangeError);
    expect(sparse20M.getOverCapReads()).toBe(0);

    // 2. TOCTOU on loadout.starterParty (read #2 returning 20M sparse or [] must NEVER happen)
    for (const secondValue of [sparse20M.arr, [] as readonly { readonly speciesId: string }[]]) {
      let partyReads = 0;
      const toctouLoadout: Record<string, unknown> = { maxFloors: 5, content: CONTENT_PACK };
      Object.defineProperty(toctouLoadout, 'starterParty', {
        enumerable: true,
        configurable: true,
        get() {
          partyReads += 1;
          if (partyReads === 1) return [{ speciesId: 'echo_eave' }];
          return secondValue;
        },
      });
      const run = createRun(165302, toctouLoadout as unknown as Loadout);
      expect(partyReads).toBe(1);
      expect(run.party.members).toHaveLength(1);
      expect(run.party.members[0]!.speciesId).toBe('echo_eave');
      expect(() => stateHash(run)).not.toThrow();
    }

    // 3. TOCTOU on spec.speciesId (read #2 returning '__proto__' or '' must NEVER bypass validation)
    for (const poisonedId of ['__proto__', '']) {
      let idReads = 0;
      const toctouSpec: Record<string, unknown> = {};
      Object.defineProperty(toctouSpec, 'speciesId', {
        enumerable: true,
        configurable: true,
        get() {
          idReads += 1;
          return idReads === 1 ? 'echo_eave' : poisonedId;
        },
      });
      const run = createRun(165303, {
        starterParty: [toctouSpec as unknown as { readonly speciesId: string }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(idReads).toBe(1);
      expect(run.party.members[0]!.speciesId).toBe('echo_eave');
      expect(Object.prototype.hasOwnProperty.call(run.codex.entries, '__proto__')).toBe(false);
      expect(() => stateHash(run)).not.toThrow();
    }
  });

  it('[P1-2] prevents Turn-2 legacy fallback bypass after Turn-1 switch_active/use_skill when brokenEnemyUids or enemyAdvantageHitsByUid was empty/corrupted', () => {
    // 1. shield_broken: enemyShieldBroken=true + revoked/empty brokenEnemyUids must NOT bypass on Turn 2
    for (const turn1 of [
      { label: 'switch_active(living)', input: { type: 'switch_active', memberIndex: 1 } as Input, faintActive: false },
      { label: 'switch_active(fainted_active)', input: { type: 'switch_active', memberIndex: 1 } as Input, faintActive: true },
    ]) {
      const base = makeBattleRunState({
        seed: 165310,
        faintActive: turn1.faintActive,
        enemySpeciesId: shieldBrokenSpeciesId,
      });
      const sTurn1 = step(
        {
          ...base,
          battle: {
            ...base.battle!,
            enemyShieldBroken: true,
            brokenEnemyUids: makeRevokedProxy<string[]>([]),
          },
        },
        turn1.input,
        CONTENT_PACK,
      );
      expect(sTurn1.battle, `${turn1.label} battle alive`).not.toBeNull();
      expect(sTurn1.battle!.brokenEnemyUids, `${turn1.label} preserves empty brokenEnemyUids`).toEqual([]);
      expect(sTurn1.battle!.pactFactors.conditionMet, `${turn1.label} pactFactors.conditionMet`).toBe(false);

      const sTurn2 = step(sTurn1, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      expect(
        sTurn2.lastEvents.some(
          (e) => e.type === 'action_ignored' && e.reason === 'pact_condition_not_met',
        ),
        `${turn1.label} Turn-2 attempt_pact must remain blocked`,
      ).toBe(true);
    }

    // 2. advantage_hits: enemyAdvantageHits=3 + revoked/empty enemyAdvantageHitsByUid must NOT bypass on Turn 2
    for (const turn1 of [
      { label: 'switch_active(living)', input: { type: 'switch_active', memberIndex: 1 } as Input, faintActive: false },
      { label: 'switch_active(fainted_active)', input: { type: 'switch_active', memberIndex: 1 } as Input, faintActive: true },
    ]) {
      const base = makeBattleRunState({
        seed: 165311,
        faintActive: turn1.faintActive,
        enemySpeciesId: advantageHitsSpeciesId,
      });
      const sTurn1 = step(
        {
          ...base,
          battle: {
            ...base.battle!,
            enemyAdvantageHits: 3,
            enemyAdvantageHitsByUid: makeRevokedProxy<Record<string, number>>({}),
          },
        },
        turn1.input,
        CONTENT_PACK,
      );
      expect(sTurn1.battle, `${turn1.label} adv battle alive`).not.toBeNull();
      expect(sTurn1.battle!.enemyAdvantageHitsByUid, `${turn1.label} preserves empty enemyAdvantageHitsByUid`).toEqual({});
      expect(sTurn1.battle!.pactFactors.conditionMet, `${turn1.label} adv pactFactors.conditionMet`).toBe(false);

      const sTurn2 = step(sTurn1, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      expect(
        sTurn2.lastEvents.some(
          (e) => e.type === 'action_ignored' && e.reason === 'pact_condition_not_met',
        ),
        `${turn1.label} Turn-2 adv attempt_pact must remain blocked`,
      ).toBe(true);
    }

    // 3. Control: normal battle with enemyShieldBroken=false & enemyAdvantageHits=0 still omits both keys
    const normal = makeBattleRunState({ seed: 165312 });
    const afterSwitch = step(normal, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.battle!.brokenEnemyUids).toBeUndefined();
    expect(afterSwitch.battle!.enemyAdvantageHitsByUid).toBeUndefined();
  });

  it('[P1-3] sanitizeStepOutput cleans battle tracking fields on ignored switch_active, blocked flee, and ignored non-battle actions in battle', () => {
    const s0 = makeBattleRunState({ seed: 165320 });
    const stepped = step(s0, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const activeIdx = stepped.party.activeIndex;
    const cases: readonly { readonly label: string; readonly input: Input; readonly allowEvade?: boolean; readonly isBoss?: boolean }[] = [
      { label: 'ignored switch_active(already_active)', input: { type: 'switch_active', memberIndex: activeIdx } },
      { label: 'ignored switch_active(out_of_bounds)', input: { type: 'switch_active', memberIndex: 99 } },
      { label: 'blocked flee(allowEvade=false)', input: { type: 'flee' }, allowEvade: false },
      { label: 'blocked flee(boss)', input: { type: 'flee' }, isBoss: true },
      { label: 'ignored wait in battle', input: { type: 'wait' } },
      { label: 'ignored move in battle', input: { type: 'move', dir: 'right' } },
      { label: 'ignored interact in battle', input: { type: 'interact' } },
      { label: 'ignored descend in battle', input: { type: 'descend' } },
    ];

    for (const tc of cases) {
      // Variant A: throwing getters directly on intact sim-owned-enemies battle
      const throwingBattle: Record<string, unknown> = {
        ...stepped.battle!,
        ...(tc.allowEvade === false ? { allowEvade: false } : {}),
        ...(tc.isBoss === true ? { isBoss: true } : {}),
      };
      for (const prop of ['triggeredOnceKeys', 'brokenEnemyUids', 'enemyAdvantageHitsByUid']) {
        Object.defineProperty(throwingBattle, prop, {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error(`BOOM_${prop}`);
          },
        });
      }
      let outA!: RunState;
      expect(() => {
        outA = step({ ...stepped, battle: throwingBattle as unknown as BattleState }, tc.input, CONTENT_PACK);
      }, `${tc.label} throwing getters`).not.toThrow();
      expect(() => stateHash(outA), `${tc.label} stateHash throwing getters`).not.toThrow();

      // Variant B: revoked Proxies on tracking fields
      let outB!: RunState;
      expect(() => {
        outB = step(
          {
            ...stepped,
            battle: {
              ...stepped.battle!,
              ...(tc.allowEvade === false ? { allowEvade: false } : {}),
              ...(tc.isBoss === true ? { isBoss: true } : {}),
              triggeredOnceKeys: makeRevokedProxy<string[]>([]),
              brokenEnemyUids: makeRevokedProxy<string[]>([]),
              enemyAdvantageHitsByUid: makeRevokedProxy<Record<string, number>>({}),
            },
          },
          tc.input,
          CONTENT_PACK,
        );
      }, `${tc.label} revoked proxies`).not.toThrow();
      expect(() => stateHash(outB), `${tc.label} stateHash revoked proxies`).not.toThrow();
    }
  });

  it('[P2-4] never double-invokes redefined accessor on sim-owned array, normalizes caller-emptied triggeredOnceKeys to undefined, and rejects unsafe targetUid in shield_broken', () => {
    // 1. Redefined accessor getter on a sim-owned triggeredOnceKeys array must be invoked STRICTLY ONCE
    const s0 = makeBattleRunState({ seed: 165330 });
    const s1 = step(
      {
        ...s0,
        battle: { ...s0.battle!, triggeredOnceKeys: ['relic:r165_p2_keep:0'] },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(s1.battle!.triggeredOnceKeys).toEqual(['relic:r165_p2_keep:0']);
    let elemReads = 0;
    Object.defineProperty(s1.battle!.triggeredOnceKeys!, 0, {
      enumerable: true,
      configurable: true,
      get() {
        elemReads += 1;
        return 'relic:r165_p2_keep:0';
      },
    });
    const s2 = step(s1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(elemReads).toBe(1);
    expect(() => stateHash(s2)).not.toThrow();

    // 2. Caller-emptied sim-owned triggeredOnceKeys (arr.length = 0) normalizes to undefined
    const sEmptied = step(
      {
        ...s0,
        battle: { ...s0.battle!, triggeredOnceKeys: ['relic:r165_p2_empty:0'] },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    (sEmptied.battle!.triggeredOnceKeys as string[]).length = 0;
    const afterWait = step(sEmptied, { type: 'wait' }, CONTENT_PACK);
    expect(afterWait.battle!.triggeredOnceKeys).toBeUndefined();

    // 3. evaluateBondCondition shield_broken rejects unsafe targetUid ('__proto__', 'constructor', 'prototype')
    const base = makeBattleRunState({ seed: 165331, enemySpeciesId: shieldBrokenSpeciesId });
    for (const unsafeUid of ['__proto__', 'constructor', 'prototype']) {
      const evilEnemy: CreatureInstance = { ...base.battle!.enemies[0]!, uid: unsafeUid };
      const factors = computePactFactors(
        evilEnemy,
        base.party,
        0,
        false,
        true,
        1,
        CONTENT_PACK,
        0,
        0,
        [unsafeUid],
        undefined,
      );
      expect(factors.conditionMet, `shield_broken must reject unsafe uid ${unsafeUid}`).toBe(false);
    }
  });

  it('[R3 P1] sanitizeStepOutput runs sanitizeBattleTrackingFieldsState BEFORE sanitizeBattleEnemiesState on non-sim-owned battles so throwing getters cannot re-open Turn-2 legacy bypass', () => {
    // Fresh non-sim-owned battles (JSON round-trip, no prior step()) with throwing getters on
    // brokenEnemyUids / enemyAdvantageHitsByUid across ignored switch_active(already_active) & blocked boss flee.
    const scenarios: readonly {
      readonly label: string;
      readonly field: 'brokenEnemyUids' | 'enemyAdvantageHitsByUid';
      readonly speciesId: string;
      readonly isBoss?: boolean;
      readonly input: Input;
    }[] = [
      {
        label: 'shield_broken + ignored switch_active(already_active)',
        field: 'brokenEnemyUids',
        speciesId: shieldBrokenSpeciesId,
        input: { type: 'switch_active', memberIndex: 0 },
      },
      {
        label: 'boss shield_broken + blocked boss flee',
        field: 'brokenEnemyUids',
        speciesId: shieldBrokenSpeciesId,
        isBoss: true,
        input: { type: 'flee' },
      },
      {
        label: 'advantage_hits + ignored switch_active(already_active)',
        field: 'enemyAdvantageHitsByUid',
        speciesId: advantageHitsSpeciesId,
        input: { type: 'switch_active', memberIndex: 0 },
      },
      {
        label: 'advantage_hits + blocked boss flee',
        field: 'enemyAdvantageHitsByUid',
        speciesId: advantageHitsSpeciesId,
        isBoss: true,
        input: { type: 'flee' },
      },
    ];

    for (const sc of scenarios) {
      const fresh: RunState = JSON.parse(
        JSON.stringify(
          makeBattleRunState({
            seed: 165401,
            isBoss: sc.isBoss,
            enemySpeciesId: sc.speciesId,
          }),
        ),
      ) as RunState;
      const throwingBattle: Record<string, unknown> = {
        ...fresh.battle!,
        ...(sc.field === 'brokenEnemyUids' ? { enemyShieldBroken: true } : { enemyAdvantageHits: 3 }),
      };
      Object.defineProperty(throwingBattle, sc.field, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error(`BOOM_R3_${sc.field}`);
        },
      });

      const outTurn1 = step(
        { ...fresh, battle: throwingBattle as unknown as BattleState },
        sc.input,
        CONTENT_PACK,
      );
      expect(() => stateHash(outTurn1), `${sc.label} Turn-1 stateHash`).not.toThrow();
      expect(outTurn1.battle, `${sc.label} still in battle`).not.toBeNull();
      expect(sc.field in outTurn1.battle!, `${sc.label} must retain sanitized ${sc.field}`).toBe(true);
      expect(outTurn1.battle![sc.field], `${sc.label} empty tracker`).toEqual(
        sc.field === 'brokenEnemyUids' ? [] : {},
      );

      // Turn 2: attempt_pact MUST remain blocked (no legacy fallback bypass!)
      const outTurn2 = step(outTurn1, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      expect(
        outTurn2.lastEvents.some(
          (e) => e.type === 'action_ignored' && e.reason === 'pact_condition_not_met',
        ),
        `${sc.label} Turn-2 attempt_pact must be blocked with pact_condition_not_met`,
      ).toBe(true);
    }
  });
});
