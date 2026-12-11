import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  type StorageLike,
} from '../src/save/storage';
import {
  buildEnemyIntents,
  computePactFactors,
  isBossTargetEnemy,
} from '../src/sim/battle/combat';
import { getBossArchetypeSpec, isBossPhaseLockedForPact } from '../src/sim/boss/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796101200000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function enterF5Boss(
  seed: number,
  bossSpeciesId: 'corrode_fume' | 'ember_brazier',
  party: readonly string[],
  pack: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((speciesId) => ({ speciesId })),
    content: pack,
    maxFloors: 5,
  });
  for (let floor = 1; floor < 5; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      pack,
    );
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No F5 boss encounter for seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: bossSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters, shrines },
      },
      { type: 'move', dir: d.dir },
      pack,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Failed to enter F5 ${bossSpeciesId} for seed=${String(seed)}`);
}

function makeReactiveShieldRelics(count: number): {
  readonly defs: readonly RelicDef[];
  readonly instances: readonly RelicInstance[];
} {
  const defs: RelicDef[] = [];
  const instances: RelicInstance[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = `r98_react_shield_relic_${String(i)}`;
    defs.push({
      id,
      name: `R98 Reactive Shield ${String(i)}`,
      description: 'Test reactive add_shield relic',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '+10 shield on hit',
      downsideSummary: 'none',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'add_shield', amount: 10, target: 'self' },
        },
        {
          hook: 'on_turn_end',
          op: { op: 'add_shield', amount: 10, target: 'self' },
        },
      ],
    });
    instances.push({
      id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    });
  }
  return { defs, instances };
}

function buildGenuineTurn2P3Save(
  pack: ContentPack,
  relics: readonly RelicInstance[],
  party: readonly string[] = ['seal_stele', 'seal_ink', 'corrode_rust'],
): {
  readonly start: RunState;
  readonly t2Flee: RunState;
  readonly p2ThresholdHp: number;
  readonly p3ThresholdHp: number;
} {
  const start = enterF5Boss(20001, 'corrode_fume', party, pack);
  const bossBefore = start.battle!.enemies[0]!;
  const spec = getBossArchetypeSpec('f5_abyss_fume')!;
  const p2ThresholdHp = Math.max(
    1,
    Math.floor((bossBefore.maxHp * spec.phaseThresholdsBp[0]!) / 10000),
  );
  const p3ThresholdHp = Math.max(
    1,
    Math.floor((bossBefore.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
  );
  const boosted: RunState = {
    ...start,
    relics: [...start.relics, ...relics],
    party: {
      ...start.party,
      members: start.party.members.map((m, i) =>
        i === 0
          ? { ...m, atk: 450, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
          : m,
      ),
    },
  };
  const t2 = step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
  expect(t2.phase).toBe('battle');
  expect(t2.battle?.turn).toBe(2);
  expect(t2.battle?.bossState?.phase).toBe(3);
  const t2Flee = step(t2, { type: 'flee' }, pack);
  expect(t2Flee.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);
  return { start, t2Flee, p2ThresholdHp, p3ThresholdHp };
}

describe('R98-1 [P1]: storage.ts Turn-2 P3 boss validator O(maxBreaks^3) DoS guard', () => {
  it('rejects tampered Turn-2 P3 save with 50 reactive add_shield relics & multi-phase on_break/on_hit/active skills in < 50ms', () => {
    const { defs: relicDefs, instances: relicInstances } = makeReactiveShieldRelics(50);

    // Helper pack to legally generate a real Turn-2 P3 flee save (P2 active 35% recoil).
    const setupPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...relicDefs],
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark' || sk.id === 'corrode_miasma'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { t2Flee } = buildGenuineTurn2P3Save(setupPack, relicInstances);

    // Adversarial ContentPack:
    // - P1/P2/P3 each have active + on_hit + cascading on_break (small 1% hp_pct recoil so it never
    //   reaches hp=1 with dmgDealt=0, forcing exhaustive search of every branch!).
    // - Duplicate identical active / on_hit skills on P1 species to exercise option deduplication.
    const dupActSkills: SkillDef[] = [];
    const dupHitSkills: SkillDef[] = [];
    for (let i = 0; i < 4; i += 1) {
      dupActSkills.push({
        id: `r98_dup_act_${String(i)}`,
        name: `Dup Act ${String(i)}`,
        description: 'Duplicate active recoil test skill',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 12,
        cost: { type: 'hp_pct', amount: 100 },
        effects: [{ kind: 'damage', power: 12 }],
      });
      dupHitSkills.push({
        id: `r98_dup_hit_${String(i)}`,
        name: `Dup Hit ${String(i)}`,
        description: 'Duplicate on_hit recoil test skill',
        element: 'fire',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 100 },
        effects: [{ kind: 'damage', power: 10 }],
      });
    }

    const dosPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...relicDefs],
      skills: [
        ...CONTENT_PACK.skills.map((sk) => {
          // P1 skills: active, on_hit, on_break
          if (sk.id === 'corrode_haze') {
            return {
              ...sk,
              trigger: 'active' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 12 }],
            };
          }
          if (sk.id === 'corrode_sulfur') {
            return {
              ...sk,
              trigger: 'on_hit' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 10 }],
            };
          }
          if (sk.id === 'corrode_seep') {
            return {
              ...sk,
              trigger: 'on_break' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 8 }],
            };
          }
          // P2 skills: active, on_hit, on_break
          if (sk.id === 'corrode_spout') {
            return {
              ...sk,
              trigger: 'active' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 12 }],
            };
          }
          if (sk.id === 'seal_frost_mark') {
            return {
              ...sk,
              trigger: 'on_hit' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 10 }],
            };
          }
          if (sk.id === 'corrode_miasma') {
            return {
              ...sk,
              trigger: 'on_break' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 8 }],
            };
          }
          // P3 skills: active, on_hit, on_break
          if (sk.id === 'corrode_briar') {
            return {
              ...sk,
              trigger: 'active' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 12 }],
            };
          }
          if (sk.id === 'corrode_gall') {
            return {
              ...sk,
              trigger: 'on_hit' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 10 }],
            };
          }
          if (sk.id === 'corrode_bloom') {
            return {
              ...sk,
              trigger: 'on_break' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 8 }],
            };
          }
          return sk;
        }),
        ...dupActSkills,
        ...dupHitSkills,
      ],
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_fume'
          ? {
              ...sp,
              skillIds: [
                ...sp.skillIds,
                ...dupActSkills.map((s) => s.id),
                ...dupHitSkills.map((s) => s.id),
              ],
            }
          : sp,
      ),
    };

    // Tampered Turn-2 P3 save: forge damageDealt = 0 and boss.hp = 1 so NO branch can satisfy minDmg.
    const tamperedSave: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 0 },
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: 1 } : e)),
      },
    };
    const store = new MemoryStorage();
    writeHashValidSave(store, tamperedSave);

    const t0 = performance.now();
    const loaded = loadRunSave(store, { content: dosPack });
    const elapsedMs = performance.now() - t0;

    expect(loaded.status).toBe('corrupted');
    expect(elapsedMs, `loadRunSave took ${elapsedMs.toFixed(2)}ms (budget < 50ms)`).toBeLessThan(
      50,
    );
  });

  it('rejects MAX_RELICS=256 + max-shield 3-member party + non-saturating 1% cascading on_break across all 3 phases in < 50ms', () => {
    const { defs: relicDefs, instances: relicInstances } = makeReactiveShieldRelics(256);
    const setupPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...relicDefs],
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark' || sk.id === 'corrode_miasma'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { t2Flee } = buildGenuineTurn2P3Save(setupPack, relicInstances, [
      'echo_chime',
      'seal_stele',
      'corrode_rust',
    ]);

    // Give party members ally_all shield skills on on_enter, active, on_turn_end, on_hit, on_break
    // AND give boss P1/P2/P3 distinct active + on_hit + non-saturating 1% cascading on_break skills!
    const extraPartyShieldSkills: SkillDef[] = [
      {
        id: 'r98_party_enter_sh',
        name: 'Enter Shield',
        description: 'Test on_enter ally_all shield',
        element: 'earth',
        trigger: 'on_enter',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 10 },
          { kind: 'damage', power: 5 },
        ],
      },
      {
        id: 'r98_party_act_sh',
        name: 'Active Shield',
        description: 'Test active ally_all shield',
        element: 'earth',
        trigger: 'active',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98_party_eot_sh',
        name: 'EOT Shield',
        description: 'Test on_turn_end ally_all shield',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98_party_hit_sh',
        name: 'Hit Shield',
        description: 'Test on_hit ally_all shield',
        element: 'earth',
        trigger: 'on_hit',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98_party_brk_sh',
        name: 'Break Shield',
        description: 'Test on_break ally_all shield',
        element: 'earth',
        trigger: 'on_break',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
    ];
    const extraBossP1Skills: SkillDef[] = [
      {
        id: 'r98_p1_act_a',
        name: 'P1 Act A',
        description: 'Test P1 active A',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 200 },
        effects: [{ kind: 'damage', power: 10 }],
      },
      {
        id: 'r98_p1_act_b',
        name: 'P1 Act B',
        description: 'Test P1 active B',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 300 },
        effects: [{ kind: 'damage', power: 10 }],
      },
      {
        id: 'r98_p1_hit_a',
        name: 'P1 Hit A',
        description: 'Test P1 on_hit A',
        element: 'fire',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 200 },
        effects: [{ kind: 'damage', power: 10 }],
      },
      {
        id: 'r98_p1_hit_b',
        name: 'P1 Hit B',
        description: 'Test P1 on_hit B',
        element: 'fire',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 300 },
        effects: [{ kind: 'damage', power: 10 }],
      },
    ];
    const stressPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...relicDefs],
      skills: [
        ...CONTENT_PACK.skills.map((sk) => {
          if (sk.id === 'corrode_haze') {
            return {
              ...sk,
              trigger: 'active' as const,
              target: 'enemy_all' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 10 }],
            };
          }
          if (sk.id === 'corrode_sulfur') {
            return {
              ...sk,
              trigger: 'on_hit' as const,
              target: 'enemy_all' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 10 }],
            };
          }
          if (sk.id === 'corrode_seep' || sk.id === 'corrode_miasma' || sk.id === 'corrode_bloom') {
            return {
              ...sk,
              trigger: 'on_break' as const,
              target: 'enemy_all' as const,
              cost: { type: 'hp_pct' as const, amount: 1 },
              effects: [{ kind: 'damage' as const, power: 8 }],
            };
          }
          if (sk.id === 'corrode_spout' || sk.id === 'corrode_briar') {
            return {
              ...sk,
              trigger: 'active' as const,
              target: 'enemy_all' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 10 }],
            };
          }
          if (sk.id === 'seal_frost_mark' || sk.id === 'corrode_gall') {
            return {
              ...sk,
              trigger: 'on_hit' as const,
              target: 'enemy_all' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'damage' as const, power: 10 }],
            };
          }
          return sk;
        }),
        ...extraPartyShieldSkills,
        ...extraBossP1Skills,
      ],
      species: CONTENT_PACK.species.map((sp) => {
        if (sp.id === 'corrode_fume') {
          return {
            ...sp,
            skillIds: [...sp.skillIds, ...extraBossP1Skills.map((s) => s.id)],
          };
        }
        if (sp.id === 'echo_chime' || sp.id === 'seal_stele' || sp.id === 'corrode_rust') {
          return {
            ...sp,
            skillIds: [...sp.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
          };
        }
        return sp;
      }),
    };

    const tamperedMaxSave: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 0 },
      party: {
        ...t2Flee.party,
        members: t2Flee.party.members.map((m) => ({
          ...m,
          skillIds: [...m.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
        })),
      },
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, maxHp: 10000, hp: 1 } : e,
        ),
      },
    };
    const store = new MemoryStorage();
    writeHashValidSave(store, tamperedMaxSave);

    const t0 = performance.now();
    const loaded = loadRunSave(store, { content: stressPack });
    const elapsedMs = performance.now() - t0;

    expect(loaded.status).toBe('corrupted');
    expect(
      elapsedMs,
      `MAX_RELICS=256 stress loadRunSave took ${elapsedMs.toFixed(2)}ms (budget < 50ms)`,
    ).toBeLessThan(50);

    // Also verify multi-skill on_break (2 distinct hpCost=1 cascading on_break skills in P1) stays < 50ms
    const secondP1Break: SkillDef = {
      id: 'r98_p1_brk_b',
      name: 'P1 Brk B',
      description: 'Test second P1 on_break recoil skill',
      element: 'fire',
      trigger: 'on_break',
      target: 'enemy_all',
      effect: 'damage',
      power: 8,
      cost: { type: 'hp_pct', amount: 1 },
      effects: [{ kind: 'damage', power: 8 }],
    };
    const multiBreakStressPack: ContentPack = {
      ...stressPack,
      skills: [...stressPack.skills, secondP1Break],
      species: stressPack.species.map((sp) =>
        sp.id === 'corrode_fume' ? { ...sp, skillIds: [...sp.skillIds, secondP1Break.id] } : sp,
      ),
    };
    const storeMulti = new MemoryStorage();
    writeHashValidSave(storeMulti, tamperedMaxSave);
    const t1 = performance.now();
    const loadedMulti = loadRunSave(storeMulti, { content: multiBreakStressPack });
    const elapsedMultiMs = performance.now() - t1;
    expect(loadedMulti.status).toBe('corrupted');
    expect(
      elapsedMultiMs,
      `MAX_RELICS=256 multi-on_break loadRunSave took ${elapsedMultiMs.toFixed(2)}ms (budget < 50ms)`,
    ).toBeLessThan(50);
  });

  it('positive regressions: legitimate Turn-2 P3 recoil / on_break / multi-relic boss saves still load ok', () => {
    const { defs: relicDefs, instances: relicInstances } = makeReactiveShieldRelics(40);

    // (a) Legitimate P2 active hp_pct recoil with 40 active reactive add_shield relics
    const recoilMultiRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...relicDefs],
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark' || sk.id === 'corrode_miasma'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { t2Flee: legitRecoilSave } = buildGenuineTurn2P3Save(
      recoilMultiRelicPack,
      relicInstances,
    );
    const recoilStore = new MemoryStorage();
    writeHashValidSave(recoilStore, legitRecoilSave);
    const t0 = performance.now();
    const resA = loadRunSave(recoilStore, { content: recoilMultiRelicPack });
    const msA = performance.now() - t0;
    expect(resA.status).toBe('ok');
    expect(msA).toBeLessThan(50);

    // (b) Legitimate Turn-1 P2 on_break recoil save (boss breaks party starting shield -> 35% on_break recoil -> P3)
    const onBreakPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...relicDefs],
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [
              { kind: 'strip_shield' as const, amount: 999 },
              { kind: 'damage' as const, power: 20 },
            ],
          };
        }
        if (sk.id === 'corrode_miasma') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 3500 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        return sk;
      }),
    };
    const { t2Flee: legitBreakSave } = buildGenuineTurn2P3Save(
      onBreakPack,
      relicInstances.slice(0, 10),
      ['seal_stele', 'seal_ink', 'corrode_rust'],
    );
    const breakStore = new MemoryStorage();
    writeHashValidSave(breakStore, legitBreakSave);
    const t1 = performance.now();
    const resB = loadRunSave(breakStore, { content: onBreakPack });
    const msB = performance.now() - t1;
    expect(resB.status).toBe('ok');
    expect(msB).toBeLessThan(50);

    // (c) Legitimate cross-phase break split: P1 uses 1 break (36% recoil P1->P2), P2 uses 1 break (35% recoil P2->P3)
    const splitBreakPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...relicDefs],
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_haze' || sk.id === 'corrode_sulfur') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [
              { kind: 'strip_shield' as const, amount: 999 },
              { kind: 'damage' as const, power: 20 },
            ],
          };
        }
        if (sk.id === 'corrode_seep') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 3600 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [
              { kind: 'strip_shield' as const, amount: 999 },
              { kind: 'damage' as const, power: 20 },
            ],
          };
        }
        if (sk.id === 'corrode_miasma') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 3500 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        return sk;
      }),
    };
    const splitStore = new MemoryStorage();
    writeHashValidSave(splitStore, legitBreakSave);
    const resC = loadRunSave(splitStore, { content: splitBreakPack });
    expect(resC.status).toBe('ok');
  });

  it('R98-1-R2-1 [P1]: rejects custom ember_brazier pack with A=10 distinct active x H=10 distinct on_hit x B=2 cascading on_break (maxBreaks=36, maxHp=100000) in < 50ms', () => {
    const buildBrazierMultiSkillDosCase = (activeCount: number, onHitCount: number) => {
      const setupPack: ContentPack = {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'ember_stoke'
            ? {
                ...sk,
                trigger: 'on_turn_end' as const,
                cost: { type: 'hp_pct' as const, amount: 4500 },
                effects: [{ kind: 'shield' as const, power: 7 }],
              }
            : sk,
        ),
      };
      const start = enterF5Boss(
        20002,
        'ember_brazier',
        ['echo_chime', 'seal_stele', 'corrode_rust'],
        setupPack,
      );
      const boosted: RunState = {
        ...start,
        party: {
          ...start.party,
          members: start.party.members.map((m, i) =>
            i === 0
              ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
              : m,
          ),
        },
      };
      const t2 = step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, setupPack);
      expect(t2.phase).toBe('battle');
      expect(t2.battle?.turn).toBe(2);
      expect(t2.battle?.bossState?.phase).toBe(3);
      const t2Flee = step(t2, { type: 'flee' }, setupPack);

      const extraPartyShieldSkills: SkillDef[] = [
        {
          id: 'r98r2_party_enter_sh',
          name: 'Enter Shield',
          description: 'Party on_enter ally_all shield + damage',
          element: 'earth',
          trigger: 'on_enter',
          target: 'ally_all',
          effect: 'shield',
          power: 10,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'shield', power: 10 },
            { kind: 'damage', power: 5 },
          ],
        },
        {
          id: 'r98r2_party_act_sh',
          name: 'Active Shield',
          description: 'Party active ally_all shield',
          element: 'earth',
          trigger: 'active',
          target: 'ally_all',
          effect: 'shield',
          power: 10,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 10 }],
        },
        {
          id: 'r98r2_party_eot_sh',
          name: 'EOT Shield',
          description: 'Party EOT ally_all shield',
          element: 'earth',
          trigger: 'on_turn_end',
          target: 'ally_all',
          effect: 'shield',
          power: 10,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 10 }],
        },
        {
          id: 'r98r2_party_hit_sh',
          name: 'Hit Shield',
          description: 'Party on_hit ally_all shield',
          element: 'earth',
          trigger: 'on_hit',
          target: 'ally_all',
          effect: 'shield',
          power: 10,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 10 }],
        },
        {
          id: 'r98r2_party_brk_sh',
          name: 'Break Shield',
          description: 'Party on_break ally_all shield',
          element: 'earth',
          trigger: 'on_break',
          target: 'ally_all',
          effect: 'shield',
          power: 10,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 10 }],
        },
      ];

      const bossActiveSkills: SkillDef[] = [];
      for (let i = 1; i <= activeCount; i += 1) {
        bossActiveSkills.push({
          id: `r98r2_brazier_act_${String(i)}`,
          name: `Brazier Act ${String(i)}`,
          description: 'Distinct active recoil skill with echo & multi-hit breakCap=36',
          element: 'fire',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 12,
          cost: { type: 'hp_pct', amount: i * 10 },
          effects: [
            { kind: 'damage', power: 12, hits: 10, echoRatioBp: 2500 },
            { kind: 'damage', power: 12, hits: 2 },
          ],
        });
      }
      const bossOnHitSkills: SkillDef[] = [];
      for (let i = 1; i <= onHitCount; i += 1) {
        bossOnHitSkills.push({
          id: `r98r2_brazier_hit_${String(i)}`,
          name: `Brazier Hit ${String(i)}`,
          description: 'Distinct on_hit recoil skill with echo & multi-hit breakCap=36',
          element: 'fire',
          trigger: 'on_hit',
          target: 'enemy_all',
          effect: 'damage',
          power: 10,
          cost: { type: 'hp_pct', amount: i * 10 },
          effects: [
            { kind: 'damage', power: 10, hits: 10, echoRatioBp: 2500 },
            { kind: 'damage', power: 10, hits: 2 },
          ],
        });
      }
      const bossOnBreakSkills: SkillDef[] = [
        {
          id: 'r98r2_brazier_brk_1',
          name: 'Brazier Brk 1',
          description: 'Cascading on_break recoil + 1 HP heal',
          element: 'fire',
          trigger: 'on_break',
          target: 'enemy_all',
          effect: 'damage',
          power: 8,
          cost: { type: 'hp_pct', amount: 10 },
          effects: [
            { kind: 'damage', power: 8 },
            { kind: 'heal', power: 1 },
          ],
        },
        {
          id: 'r98r2_brazier_brk_2',
          name: 'Brazier Brk 2',
          description: 'Second cascading on_break recoil + 1 HP heal',
          element: 'fire',
          trigger: 'on_break',
          target: 'enemy_all',
          effect: 'damage',
          power: 8,
          cost: { type: 'hp_pct', amount: 10 },
          effects: [
            { kind: 'damage', power: 8 },
            { kind: 'heal', power: 1 },
          ],
        },
      ];

      const pack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills.map((sk) => {
            // P3 phaseSkillIds on f5_warden_brazier: ['ember_mound_pack', 'ember_smoke', 'ember_stoke']
            if (sk.id === 'ember_mound_pack') {
              return {
                ...sk,
                trigger: 'active' as const,
                target: 'enemy_all' as const,
                cost: { type: 'hp_pct' as const, amount: 10 },
                effects: [{ kind: 'damage' as const, power: 10, hits: 10, echoRatioBp: 2500 }],
              };
            }
            if (sk.id === 'ember_smoke' || sk.id === 'ember_stoke') {
              return {
                ...sk,
                trigger: 'on_break' as const,
                target: 'enemy_all' as const,
                cost: { type: 'hp_pct' as const, amount: 10 },
                effects: [
                  { kind: 'damage' as const, power: 8 },
                  { kind: 'heal' as const, power: 1 },
                ],
              };
            }
            return sk;
          }),
          ...extraPartyShieldSkills,
          ...bossActiveSkills,
          ...bossOnHitSkills,
          ...bossOnBreakSkills,
        ],
        species: CONTENT_PACK.species.map((sp) => {
          if (sp.id === 'ember_brazier') {
            return {
              ...sp,
              skillIds: [
                ...bossActiveSkills.map((s) => s.id),
                ...bossOnHitSkills.map((s) => s.id),
                ...bossOnBreakSkills.map((s) => s.id),
              ],
            };
          }
          if (sp.id === 'echo_chime' || sp.id === 'seal_stele' || sp.id === 'corrode_rust') {
            return {
              ...sp,
              skillIds: [...sp.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
            };
          }
          return sp;
        }),
      };

      const tampered: RunState = {
        ...t2Flee,
        stats: { ...t2Flee.stats, damageDealt: 0 },
        party: {
          ...t2Flee.party,
          members: t2Flee.party.members.map((m) => ({
            ...m,
            skillIds: [...m.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
          })),
        },
        battle: {
          ...t2Flee.battle!,
          enemies: t2Flee.battle!.enemies.map((e, i) =>
            i === 0 ? { ...e, maxHp: 100000, hp: 1 } : e,
          ),
        },
      };
      return { pack, tampered };
    };

    const { pack: pack10, tampered: tampered10 } = buildBrazierMultiSkillDosCase(10, 10);
    const store10 = new MemoryStorage();
    writeHashValidSave(store10, tampered10);
    const t0 = performance.now();
    const res10 = loadRunSave(store10, { content: pack10 });
    const ms10 = performance.now() - t0;
    expect(res10.status).toBe('corrupted');
    expect(ms10, `A=10,H=10,B=2 loadRunSave took ${ms10.toFixed(2)}ms (budget < 50ms)`).toBeLessThan(
      50,
    );

    const { pack: pack20, tampered: tampered20 } = buildBrazierMultiSkillDosCase(20, 20);
    const store20 = new MemoryStorage();
    writeHashValidSave(store20, tampered20);
    const t1 = performance.now();
    const res20 = loadRunSave(store20, { content: pack20 });
    const ms20 = performance.now() - t1;
    expect(res20.status).toBe('corrupted');
    expect(ms20, `A=20,H=20,B=2 loadRunSave took ${ms20.toFixed(2)}ms (budget < 50ms)`).toBeLessThan(
      50,
    );
  });

  it('R98-1-R3-1 [P1]: rejects Vector 1A (50 charge-cost on_hit heals) & Vector 1B (on_enter recoil+heal + 50 Pareto-tradeoff active/on_hit at 6501..6550bp) in < 50ms', () => {
    const setupPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'ember_stoke'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 4500 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            }
          : sk,
      ),
    };
    const start = enterF5Boss(
      20002,
      'ember_brazier',
      ['echo_chime', 'seal_stele', 'corrode_rust'],
      setupPack,
    );
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : m,
        ),
      },
    };
    const t2Flee = step(
      step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, setupPack),
      { type: 'flee' },
      setupPack,
    );

    const extraPartyShieldSkills: SkillDef[] = [
      {
        id: 'r98r3_party_enter_sh',
        name: 'Enter Shield',
        description: 'Party on_enter ally_all shield + damage',
        element: 'earth',
        trigger: 'on_enter',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 10 },
          { kind: 'damage', power: 5 },
        ],
      },
      {
        id: 'r98r3_party_act_sh',
        name: 'Active Shield',
        description: 'Party active ally_all shield',
        element: 'earth',
        trigger: 'active',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r3_party_eot_sh',
        name: 'EOT Shield',
        description: 'Party EOT ally_all shield',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r3_party_hit_sh',
        name: 'Hit Shield',
        description: 'Party on_hit ally_all shield',
        element: 'earth',
        trigger: 'on_hit',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r3_party_brk_sh',
        name: 'Break Shield',
        description: 'Party on_break ally_all shield',
        element: 'earth',
        trigger: 'on_break',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
    ];

    const tamperedBase: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 0 },
      party: {
        ...t2Flee.party,
        members: t2Flee.party.members.map((m) => ({
          ...m,
          skillIds: [...m.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
        })),
      },
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, maxHp: 100000, hp: 1 } : e,
        ),
      },
    };

    // Vector 1A: H = 50 charge-cost on_hit heals (power: i*100, hits: 10) + 1 cascading on_break recoil
    const vec1AHits: SkillDef[] = Array.from({ length: 50 }, (_, idx) => ({
      id: `r98r3_1a_hit_${String(idx + 1)}`,
      name: `1A Charge Heal Hit ${String(idx + 1)}`,
      description: 'Charge-cost on_hit heal + multi-hit break',
      element: 'fire' as const,
      trigger: 'on_hit' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 10,
      cost: { type: 'charge' as const, amount: 1 },
      effects: [
        { kind: 'heal' as const, power: (idx + 1) * 100 },
        { kind: 'damage' as const, power: 10, hits: 10 },
      ],
    }));
    const vec1ABrk: SkillDef = {
      id: 'r98r3_1a_brk',
      name: '1A Break',
      description: 'Cascading on_break recoil',
      element: 'fire',
      trigger: 'on_break',
      target: 'enemy_all',
      effect: 'damage',
      power: 8,
      cost: { type: 'hp_pct', amount: 10 },
      effects: [{ kind: 'damage', power: 8 }],
    };
    const pack1A: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills.map((sk) =>
          sk.id === 'ember_stoke'
            ? {
                ...sk,
                trigger: 'on_break' as const,
                target: 'enemy_all' as const,
                cost: { type: 'hp_pct' as const, amount: 10 },
                effects: [{ kind: 'damage' as const, power: 8 }],
              }
            : sk,
        ),
        ...extraPartyShieldSkills,
        ...vec1AHits,
        vec1ABrk,
      ],
      species: CONTENT_PACK.species.map((sp) => {
        if (sp.id === 'ember_brazier') {
          return {
            ...sp,
            skillIds: [...sp.skillIds, ...vec1AHits.map((s) => s.id), vec1ABrk.id],
          };
        }
        if (sp.id === 'echo_chime' || sp.id === 'seal_stele' || sp.id === 'corrode_rust') {
          return {
            ...sp,
            skillIds: [...sp.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
          };
        }
        return sp;
      }),
    };
    const store1A = new MemoryStorage();
    writeHashValidSave(store1A, tamperedBase);
    const t1A = performance.now();
    const res1A = loadRunSave(store1A, { content: pack1A });
    const ms1A = performance.now() - t1A;
    expect(res1A.status).toBe('corrupted');
    expect(ms1A, `Vector 1A took ${ms1A.toFixed(2)}ms (budget < 50ms)`).toBeLessThan(50);

    // Vector 1B: on_enter (hp_pct: 3500 + charge heal 35000) + A=50 active + H=50 on_hit at 6501..6550bp with Pareto-tradeoff heals
    const vec1BEnterRecoil: SkillDef = {
      id: 'r98r3_1b_enter_recoil',
      name: '1B Enter Recoil',
      description: '35% on_enter recoil',
      element: 'fire',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'damage',
      power: 8,
      cost: { type: 'hp_pct', amount: 3500 },
      effects: [{ kind: 'damage', power: 8 }],
    };
    const vec1BEnterHeal: SkillDef = {
      id: 'r98r3_1b_enter_heal',
      name: '1B Enter Charge Heal',
      description: '35000 charge-cost on_enter heal budget',
      element: 'fire',
      trigger: 'on_enter',
      target: 'self',
      effect: 'heal',
      power: 35000,
      cost: { type: 'charge', amount: 1 },
      effects: [{ kind: 'heal', power: 35000 }],
    };
    const vec1BActs: SkillDef[] = Array.from({ length: 50 }, (_, idx) => ({
      id: `r98r3_1b_act_${String(idx + 1)}`,
      name: `1B Act ${String(idx + 1)}`,
      description: '6501..6550bp active recoil with Pareto-tradeoff heal',
      element: 'fire' as const,
      trigger: 'active' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 10,
      cost: { type: 'hp_pct' as const, amount: 6501 + idx },
      effects: [
        { kind: 'damage' as const, power: 10, hits: 10 },
        { kind: 'heal' as const, power: (50 - idx) * 2 },
      ],
    }));
    const vec1BHits: SkillDef[] = Array.from({ length: 50 }, (_, idx) => ({
      id: `r98r3_1b_hit_${String(idx + 1)}`,
      name: `1B Hit ${String(idx + 1)}`,
      description: '6501..6550bp on_hit recoil with Pareto-tradeoff heal',
      element: 'fire' as const,
      trigger: 'on_hit' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 10,
      cost: { type: 'hp_pct' as const, amount: 6501 + idx },
      effects: [
        { kind: 'damage' as const, power: 10, hits: 10 },
        { kind: 'heal' as const, power: (50 - idx) * 2 },
      ],
    }));
    const pack1B: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills.map((sk) =>
          sk.id === 'ember_stoke'
            ? {
                ...sk,
                trigger: 'on_break' as const,
                target: 'enemy_all' as const,
                cost: { type: 'hp_pct' as const, amount: 10 },
                effects: [{ kind: 'damage' as const, power: 8 }],
              }
            : sk,
        ),
        ...extraPartyShieldSkills,
        vec1BEnterRecoil,
        vec1BEnterHeal,
        ...vec1BActs,
        ...vec1BHits,
        vec1ABrk,
      ],
      species: CONTENT_PACK.species.map((sp) => {
        if (sp.id === 'ember_brazier') {
          return {
            ...sp,
            skillIds: [
              vec1BEnterRecoil.id,
              vec1BEnterHeal.id,
              ...vec1BActs.map((s) => s.id),
              ...vec1BHits.map((s) => s.id),
              vec1ABrk.id,
            ],
          };
        }
        if (sp.id === 'echo_chime' || sp.id === 'seal_stele' || sp.id === 'corrode_rust') {
          return {
            ...sp,
            skillIds: [...sp.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
          };
        }
        return sp;
      }),
    };
    const store1B = new MemoryStorage();
    writeHashValidSave(store1B, tamperedBase);
    const t1B = performance.now();
    const res1B = loadRunSave(store1B, { content: pack1B });
    const ms1B = performance.now() - t1B;
    expect(res1B.status).toBe('corrupted');
    expect(ms1B, `Vector 1B (dmg=0) took ${ms1B.toFixed(2)}ms (budget < 50ms)`).toBeLessThan(50);

    // Also test Vector 1B with non-zero forged damageDealt=500 (surviving minD1<=dmgDealtNow)
    const tampered1BHighDmg: RunState = {
      ...tamperedBase,
      stats: { ...tamperedBase.stats, damageDealt: 500 },
    };
    const store1BHigh = new MemoryStorage();
    writeHashValidSave(store1BHigh, tampered1BHighDmg);
    const t1BHigh = performance.now();
    const res1BHigh = loadRunSave(store1BHigh, { content: pack1B });
    const ms1BHigh = performance.now() - t1BHigh;
    expect(res1BHigh.status).toBe('corrupted');
    expect(
      ms1BHigh,
      `Vector 1B (dmg=500) took ${ms1BHigh.toFixed(2)}ms (budget < 50ms)`,
    ).toBeLessThan(50);
  });

  it('R98-1-R3-2 [P1]: rejects A=50 x H=50 pairwise sums + 4000/10000bp decoys + B=50 mixed on_break skills in < 50ms', () => {
    const setupPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'ember_stoke'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 4500 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            }
          : sk,
      ),
    };
    const start = enterF5Boss(
      20002,
      'ember_brazier',
      ['echo_chime', 'seal_stele', 'corrode_rust'],
      setupPack,
    );
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : m,
        ),
      },
    };
    const t2Flee = step(
      step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, setupPack),
      { type: 'flee' },
      setupPack,
    );
    const extraPartyShieldSkills: SkillDef[] = [
      {
        id: 'r98r32_party_enter_sh',
        name: 'Enter Shield',
        description: 'Party on_enter ally_all shield + damage',
        element: 'earth',
        trigger: 'on_enter',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 10 },
          { kind: 'damage', power: 5 },
        ],
      },
      {
        id: 'r98r32_party_act_sh',
        name: 'Active Shield',
        description: 'Party active ally_all shield',
        element: 'earth',
        trigger: 'active',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r32_party_eot_sh',
        name: 'EOT Shield',
        description: 'Party EOT ally_all shield',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r32_party_hit_sh',
        name: 'Hit Shield',
        description: 'Party on_hit ally_all shield',
        element: 'earth',
        trigger: 'on_hit',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r32_party_brk_sh',
        name: 'Break Shield',
        description: 'Party on_break ally_all shield',
        element: 'earth',
        trigger: 'on_break',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
    ];

    // 48 distinct active (i*100bp) + 2 decoys (4000bp & 10000bp)
    const acts: SkillDef[] = Array.from({ length: 48 }, (_, idx) => ({
      id: `r98r32_act_${String(idx + 1)}`,
      name: `Act ${String(idx + 1)}`,
      description: 'Pairwise distinct active recoil',
      element: 'fire' as const,
      trigger: 'active' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 10,
      cost: { type: 'hp_pct' as const, amount: (idx + 1) * 100 },
      effects: [{ kind: 'damage' as const, power: 10, hits: 10, echoRatioBp: 2500 }],
    }));
    acts.push(
      {
        id: 'r98r32_act_decoy_4000',
        name: 'Act Decoy 4000',
        description: '4000bp active decoy',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 4000 },
        effects: [{ kind: 'damage', power: 10, hits: 10, echoRatioBp: 2500 }],
      },
      {
        id: 'r98r32_act_decoy_10000',
        name: 'Act Decoy 10000',
        description: '10000bp unpayable active decoy',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 10000 },
        effects: [{ kind: 'damage', power: 10, hits: 10, echoRatioBp: 2500 }],
      },
    );
    // 48 distinct on_hit (i bp) + 2 decoys (4000bp & 10000bp)
    const hits: SkillDef[] = Array.from({ length: 48 }, (_, idx) => ({
      id: `r98r32_hit_${String(idx + 1)}`,
      name: `Hit ${String(idx + 1)}`,
      description: 'Pairwise distinct on_hit recoil',
      element: 'fire' as const,
      trigger: 'on_hit' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 10,
      cost: { type: 'hp_pct' as const, amount: idx + 1 },
      effects: [{ kind: 'damage' as const, power: 10, hits: 10, echoRatioBp: 2500 }],
    }));
    hits.push(
      {
        id: 'r98r32_hit_decoy_4000',
        name: 'Hit Decoy 4000',
        description: '4000bp on_hit decoy',
        element: 'fire',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 4000 },
        effects: [{ kind: 'damage', power: 10, hits: 10, echoRatioBp: 2500 }],
      },
      {
        id: 'r98r32_hit_decoy_10000',
        name: 'Hit Decoy 10000',
        description: '10000bp unpayable on_hit decoy',
        element: 'fire',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 10000 },
        effects: [{ kind: 'damage', power: 10, hits: 10, echoRatioBp: 2500 }],
      },
    );
    // B = 50 mixed on_break: 1 net-heal (hp_pct: 1 -> hpCost=10 on 100k? use maxHp=10000 or heal=20 > 10!) + 49 recoil/no-op skills at 500bp
    const brks: SkillDef[] = [
      {
        id: 'r98r32_brk_net_heal',
        name: 'Net Heal Break',
        description: 'Net-heal on_break (hpCost < healPower)',
        element: 'fire',
        trigger: 'on_break',
        target: 'enemy_all',
        effect: 'damage',
        power: 8,
        cost: { type: 'hp_pct', amount: 1 },
        effects: [
          { kind: 'damage', power: 8 },
          { kind: 'heal', power: 20 },
        ],
      },
      ...Array.from({ length: 49 }, (_, idx) => ({
        id: `r98r32_brk_recoil_${String(idx + 1)}`,
        name: `Recoil Break ${String(idx + 1)}`,
        description: '500bp recoil on_break',
        element: 'fire' as const,
        trigger: 'on_break' as const,
        target: 'enemy_all' as const,
        effect: 'damage' as const,
        power: 8,
        cost: { type: 'hp_pct' as const, amount: 500 },
        effects: [{ kind: 'damage' as const, power: 8 }],
      })),
    ];

    const packR32: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills.map((sk) =>
          sk.id === 'ember_stoke'
            ? {
                ...sk,
                trigger: 'on_break' as const,
                target: 'enemy_all' as const,
                cost: { type: 'hp_pct' as const, amount: 10 },
                effects: [{ kind: 'damage' as const, power: 8 }],
              }
            : sk,
        ),
        ...extraPartyShieldSkills,
        ...acts,
        ...hits,
        ...brks,
      ],
      species: CONTENT_PACK.species.map((sp) => {
        if (sp.id === 'ember_brazier') {
          return {
            ...sp,
            skillIds: [
              ...acts.map((s) => s.id),
              ...hits.map((s) => s.id),
              ...brks.map((s) => s.id),
            ],
          };
        }
        if (sp.id === 'echo_chime' || sp.id === 'seal_stele' || sp.id === 'corrode_rust') {
          return {
            ...sp,
            skillIds: [...sp.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
          };
        }
        return sp;
      }),
    };

    const tamperedR32: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 0 },
      party: {
        ...t2Flee.party,
        members: t2Flee.party.members.map((m) => ({
          ...m,
          skillIds: [...m.skillIds, ...extraPartyShieldSkills.map((s) => s.id)],
        })),
      },
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, maxHp: 100000, hp: 1 } : e,
        ),
      },
    };
    const storeR32 = new MemoryStorage();
    writeHashValidSave(storeR32, tamperedR32);
    const tR32 = performance.now();
    const resR32 = loadRunSave(storeR32, { content: packR32 });
    const msR32 = performance.now() - tR32;
    expect(resR32.status).toBe('corrupted');
    expect(msR32, `R98-1-R3-2 took ${msR32.toFixed(2)}ms (budget < 50ms)`).toBeLessThan(50);
  });

  it('R98-1-R3 equivalence sanity: accepts legal Turn-2 P3 saves using charge-cost on_hit heal budget, recoil-threshold affordability, mixed on_break skills, and non-first bossUid', () => {
    // 1. Charge-cost on_hit heal budget unlocking an otherwise-unaffordable P2 active recoil:
    //    `f5_abyss_fume` (`corrode_fume`) has phaseThresholdsBp [7000, 4500] (maxHp=59 -> p2ThresholdHp=41).
    //    With 7200bp active recoil (hpCost = floor(59 * 7200 / 10000) = 42 > 41), P2 entry needs
    //    42 + 1 - 41 = 2 HP of heal budget; power=15 scales to 9 >= 2 ('ok'), power=1 scales to 1 < 2 ('corrupted').
    const chargeHealBudgetPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_seep') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            cost: { type: 'charge' as const, amount: 1 },
            effects: [{ kind: 'heal' as const, power: 15 }],
          };
        }
        if (sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'hp_pct' as const, amount: 7200 },
            effects: [{ kind: 'damage' as const, power: 12 }],
          };
        }
        return sk;
      }),
    };
    const validP2SetupPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { t2Flee, p2ThresholdHp } = buildGenuineTurn2P3Save(validP2SetupPack, [], [
      'echo_chime',
      'seal_stele',
      'corrode_rust',
    ]);
    const bossMaxHp = t2Flee.battle!.enemies[0]!.maxHp;
    // Pin damageDealt strictly to P1->P2 gap so reaching P3 REQUIRES P2's 72% recoil via charge heal budget!
    const singleGapSave: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: bossMaxHp - p2ThresholdHp },
    };
    const chargeStore = new MemoryStorage();
    writeHashValidSave(chargeStore, singleGapSave);
    expect(loadRunSave(chargeStore, { content: chargeHealBudgetPack }).status).toBe('ok');

    // Negative control: with charge heal = 1 (scaled heal = 1 < 2 needed to bridge 41 -> 43 > 42), MUST reject!
    const tinyChargeHealPack: ContentPack = {
      ...chargeHealBudgetPack,
      skills: chargeHealBudgetPack.skills.map((sk) =>
        sk.id === 'corrode_seep'
          ? { ...sk, effects: [{ kind: 'heal' as const, power: 1 }] }
          : sk,
      ),
    };
    const tinyChargeStore = new MemoryStorage();
    writeHashValidSave(tinyChargeStore, singleGapSave);
    expect(loadRunSave(tinyChargeStore, { content: tinyChargeHealPack }).status).toBe('corrupted');

    // 1b. Non-first bossUid parity inside Turn-2 P3 validator: moving boss to index 1 ([escort, boss, summon])
    //     must still resolve activeBossEnemy via findBossEnemyForSave AND count the index-0 escort's ally_all heal
    //     (while rejecting when the escort does not heal the boss).
    const [origBoss, origEscort, ...origRest] = singleGapSave.battle!.enemies;
    expect(origBoss).toBeDefined();
    expect(origEscort).toBeDefined();
    const reorderedEnemies = [origEscort!, origBoss!, ...origRest];
    const reorderedPrimary =
      reorderedEnemies.find((e) => e.hp > 0 && e.row === 'front') ?? reorderedEnemies[0]!;
    const reorderedBossState = singleGapSave.battle!.bossState!;
    const escortAllyHealPack: ContentPack = {
      ...tinyChargeHealPack,
      skills: tinyChargeHealPack.skills.map((sk) =>
        sk.id === 'corrode_spore'
          ? {
              ...sk,
              trigger: 'active' as const,
              target: 'ally_all' as const,
              cost: { type: 'none' as const, amount: 0 },
              effects: [{ kind: 'heal' as const, power: 15 }],
            }
          : sk,
      ),
    };
    const makeNonFirstBossSave = (pack: ContentPack): RunState => ({
      ...singleGapSave,
      battle: {
        ...singleGapSave.battle!,
        enemies: reorderedEnemies,
        pactTargetUid: reorderedPrimary.uid,
        pactFactors: computePactFactors(
          reorderedPrimary,
          singleGapSave.party,
          singleGapSave.floorHostility,
          isBossTargetEnemy(true, reorderedEnemies, reorderedPrimary, reorderedBossState.bossUid),
          singleGapSave.battle!.enemyShieldBroken,
          reorderedEnemies.filter((e) => e.hp > 0).length,
          pack,
          singleGapSave.battle!.enemyAdvantageHits,
          0,
          singleGapSave.battle!.brokenEnemyUids,
          singleGapSave.battle!.enemyAdvantageHitsByUid,
          isBossPhaseLockedForPact(reorderedBossState, reorderedPrimary),
        ),
        enemyIntents: buildEnemyIntents(
          reorderedEnemies,
          singleGapSave.party.members[singleGapSave.party.activeIndex],
          singleGapSave.battle!.turn,
          pack,
          singleGapSave.battle!.skillCooldowns,
          singleGapSave.party.members.filter((m) => m.hp > 0).length,
          singleGapSave.party.members,
          undefined,
          reorderedBossState,
        ),
      },
    });
    const nonFirstOkStore = new MemoryStorage();
    writeHashValidSave(nonFirstOkStore, makeNonFirstBossSave(escortAllyHealPack));
    expect(loadRunSave(nonFirstOkStore, { content: escortAllyHealPack }).status).toBe('ok');

    const nonFirstRejectStore = new MemoryStorage();
    writeHashValidSave(nonFirstRejectStore, makeNonFirstBossSave(tinyChargeHealPack));
    expect(loadRunSave(nonFirstRejectStore, { content: tinyChargeHealPack }).status).toBe(
      'corrupted',
    );

    // Anti-leak: a P3-only ally_all heal on the boss at index 1 must NOT be miscounted as a non-summon add heal!
    const bossP3AllyHealPack: ContentPack = {
      ...tinyChargeHealPack,
      skills: tinyChargeHealPack.skills.map((sk) =>
        sk.id === 'corrode_briar'
          ? {
              ...sk,
              trigger: 'active' as const,
              target: 'ally_all' as const,
              cost: { type: 'none' as const, amount: 0 },
              effects: [{ kind: 'heal' as const, power: 15 }],
            }
          : sk,
      ),
    };
    const nonFirstLeakStore = new MemoryStorage();
    writeHashValidSave(nonFirstLeakStore, makeNonFirstBossSave(bossP3AllyHealPack));
    expect(loadRunSave(nonFirstLeakStore, { content: bossP3AllyHealPack }).status).toBe(
      'corrupted',
    );

    // 2. Mixed on_break skills (1 net-heal hpCost<heal + 1 recoil) legally pushing P2->P3 with 1 break
    const mixedBreakLegalPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_spout') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [
              { kind: 'strip_shield' as const, amount: 999 },
              { kind: 'damage' as const, power: 20 },
            ],
          };
        }
        if (sk.id === 'seal_frost_mark') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 100 },
            effects: [
              { kind: 'damage' as const, power: 8 },
              { kind: 'heal' as const, power: 10 },
            ],
          };
        }
        if (sk.id === 'corrode_miasma') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 3500 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        return sk;
      }),
    };
    const mixedBreakStore = new MemoryStorage();
    writeHashValidSave(mixedBreakStore, t2Flee);
    expect(loadRunSave(mixedBreakStore, { content: mixedBreakLegalPack }).status).toBe('ok');
  });

  it('R98-1-R4-1 [P1]: allowEotThenHit nextStepExtraBudget preserves post-act state unlocked by free on_break heal budget', () => {
    const setupPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'ember_stoke'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 4500 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            }
          : sk,
      ),
    };
    const start = enterF5Boss(
      20002,
      'ember_brazier',
      ['echo_chime', 'seal_stele', 'corrode_rust'],
      setupPack,
    );
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : m,
        ),
      },
    };
    const t2Flee = step(
      step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, setupPack),
      { type: 'flee' },
      setupPack,
    );
    const boss = t2Flee.battle!.enemies[0]!;
    const p2Hp = Math.floor((boss.maxHp * 6500) / 10000);
    const enterRecoil = Math.floor((boss.maxHp * 2000) / 10000);
    // Pin damageDealt = (maxHp - enterRecoil - p2Hp) + 1 = 13 (< p2ToP3Gap=27) so:
    // - hitInP1=true leaves d2=27 -> 1+27=28 > 13 (impossible),
    // - actInP1=true enters P2 at hp=49 -> 49+9=58 <= 60 (unaffordable),
    // - actInP2=true with act2 (hp=58, hasEcho) + EOT echo free on_break heal (+9) -> 58+9=67 > 60 ('ok')!
    const pinnedSave: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: boss.maxHp - enterRecoil - p2Hp + 1 },
    };

    const makeR41Pack = (brkHealPower: number): ContentPack => {
      const enterRec: SkillDef = {
        id: 'r98r41_enter',
        name: 'Enter Recoil',
        description: 'P1 on_enter 20% recoil',
        element: 'fire',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'hp_pct', amount: 2000 },
        effects: [{ kind: 'shield', power: 5 }],
      };
      const act1: SkillDef = {
        id: 'r98r41_act1',
        name: 'Echo Act Low',
        description: 'No-heal echo active (hp stays 49)',
        element: 'fire',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'apply_status', statusId: 'pending_echo', stacks: 1, target: 'self' }],
      };
      const act2: SkillDef = {
        id: 'r98r41_act2',
        name: 'Echo Act High',
        description: 'Heal+echo active (hp rises 49 -> 58)',
        element: 'fire',
        trigger: 'active',
        target: 'self',
        effect: 'heal',
        power: 15,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'heal', power: 15 },
          { kind: 'apply_status', statusId: 'pending_echo', stacks: 1, target: 'self' },
        ],
      };
      const brkHeal: SkillDef = {
        id: 'r98r41_brk_heal',
        name: 'Free Break Heal',
        description: 'Free on_break heal (hpCost=0, breakCap=0)',
        element: 'fire',
        trigger: 'on_break',
        target: 'self',
        effect: 'heal',
        power: brkHealPower,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'heal', power: brkHealPower }],
      };
      const hitRecoil: SkillDef = {
        id: 'r98r41_hit_recoil',
        name: 'Post-EOT OnHit Recoil',
        description: '80% hp_pct on_hit recoil (cost=60 on maxHp=76)',
        element: 'fire',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        cost: { type: 'hp_pct', amount: 8000 },
        effects: [{ kind: 'damage', power: 10 }],
      };
      return {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills.map((sk) => {
            if (sk.id === 'ember_pyre') {
              return {
                ...sk,
                trigger: 'on_turn_end' as const,
                target: 'enemy_active' as const,
                cost: { type: 'none' as const, amount: 0 },
                effects: [{ kind: 'damage' as const, power: 4 }],
              };
            }
            if (sk.id === 'seal_rebound') {
              return {
                ...sk,
                trigger: 'on_hit' as const,
                target: 'enemy_active' as const,
                cost: { type: 'none' as const, amount: 0 },
                effects: [{ kind: 'damage' as const, power: 4, pierceShield: true }],
              };
            }
            return sk;
          }),
          enterRec,
          act1,
          act2,
          brkHeal,
          hitRecoil,
        ],
        species: CONTENT_PACK.species.map((sp) =>
          sp.id === 'ember_brazier'
            ? { ...sp, skillIds: [enterRec.id, act1.id, act2.id, brkHeal.id, hitRecoil.id] }
            : sp,
        ),
      };
    };

    // Positive control: power=15 -> scaled heal=9 -> act2 (58) + 9 = 67 > 60 -> MUST load 'ok'!
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, pinnedSave);
    expect(loadRunSave(okStore, { content: makeR41Pack(15) }).status).toBe('ok');

    // Negative control: power=4 -> scaled heal=2 -> act2 (58) + 2 = 60 <= 60 -> MUST reject!
    const badStore = new MemoryStorage();
    writeHashValidSave(badStore, pinnedSave);
    expect(loadRunSave(badStore, { content: makeR41Pack(4) }).status).toBe('corrupted');
  });

  it('R98-1-R4-2 [P1]: rejects ember_brazier (maxHp=100000, maxBreaks=36, dmg=0 & dmg=40000) with 50 breakCap=0 Sidon on_hit + 4000bp decoy + 50 breakCap=36 active + B=50 alternating on_break including (36000, 36001) in < 50ms', () => {
    const setupPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'ember_stoke'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 4500 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            }
          : sk,
      ),
    };
    const start = enterF5Boss(
      20002,
      'ember_brazier',
      ['echo_chime', 'seal_stele', 'corrode_rust'],
      setupPack,
    );
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : m,
        ),
      },
    };
    const t2Flee = step(
      step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, setupPack),
      { type: 'flee' },
      setupPack,
    );
    const bossPowerScaleBp = t2Flee.battle!.enemies[0]!.powerScaleBp ?? 10000;

    // Generate 50 distinct Sidon basis points (all pairwise sums distinct, avoiding 4000bp decoy)
    const sidonBps: number[] = [];
    const usedSums = new Set<number>();
    for (let cand = 1; sidonBps.length < 50 && cand < 10000; cand += 1) {
      if (cand === 4000) continue;
      let ok = !usedSums.has(cand + cand);
      if (ok) {
        for (const prev of sidonBps) {
          if (usedSums.has(prev + cand)) {
            ok = false;
            break;
          }
        }
      }
      if (!ok) continue;
      for (const prev of sidonBps) usedSums.add(prev + cand);
      usedSums.add(cand + cand);
      sidonBps.push(cand);
    }
    expect(sidonBps.length).toBe(50);

    const makePartyShieldSkills = (withEnterDmg: boolean): SkillDef[] => [
      {
        id: 'r98r42_p_enter',
        name: 'Enter Shield',
        description: 'Party on_enter ally_all shield',
        element: 'earth',
        trigger: 'on_enter',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: withEnterDmg
          ? [
              { kind: 'shield', power: 10 },
              { kind: 'damage', power: 5 },
            ]
          : [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r42_p_act',
        name: 'Active Shield',
        description: 'Party active ally_all shield',
        element: 'earth',
        trigger: 'active',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r42_p_eot',
        name: 'EOT Shield',
        description: 'Party EOT ally_all shield',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r42_p_hit',
        name: 'Hit Shield',
        description: 'Party on_hit ally_all shield',
        element: 'earth',
        trigger: 'on_hit',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
      {
        id: 'r98r42_p_brk',
        name: 'Break Shield',
        description: 'Party on_break ally_all shield',
        element: 'earth',
        trigger: 'on_break',
        target: 'ally_all',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 10 }],
      },
    ];

    // 50 breakCap=0 Sidon on_hit skills + 4000bp decoy
    const hits: SkillDef[] = [
      ...sidonBps.map((bp, idx) => ({
        id: `r98r42_hit_${String(idx)}`,
        name: `Sidon Hit ${String(idx)}`,
        description: 'breakCap=0 Sidon on_hit recoil',
        element: 'fire' as const,
        trigger: 'on_hit' as const,
        target: 'self' as const,
        effect: 'shield' as const,
        power: 5,
        cost: { type: 'hp_pct' as const, amount: bp },
        effects: [{ kind: 'shield' as const, power: 5 }],
      })),
      {
        id: 'r98r42_hit_decoy_4000',
        name: 'Hit Decoy 4000',
        description: 'breakCap=0 4000bp on_hit decoy',
        element: 'fire',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 5,
        cost: { type: 'hp_pct', amount: 4000 },
        effects: [{ kind: 'shield', power: 5 }],
      },
    ];
    // 50 breakCap=36 active skills (3 targets * 12 hits = 36)
    const acts: SkillDef[] = Array.from({ length: 50 }, (_, idx) => ({
      id: `r98r42_act_${String(idx)}`,
      name: `Act ${String(idx)}`,
      description: 'breakCap=36 active recoil',
      element: 'fire' as const,
      trigger: 'active' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 8,
      cost: { type: 'hp_pct' as const, amount: 10 + idx * 7 },
      effects: [
        { kind: 'damage' as const, power: 8, hits: 10 },
        { kind: 'damage' as const, power: 8, hits: 2 },
      ],
    }));
    // B=50 alternating on_break skills including (hpCost=36000, healPower=36001)
    const rawHeal36001 = Math.ceil((36001 * 10000 - 5000) / bossPowerScaleBp);
    const brks: SkillDef[] = Array.from({ length: 50 }, (_, idx) =>
      idx % 2 === 0
        ? {
            id: `r98r42_brk_${String(idx)}`,
            name: `NetHeal Break ${String(idx)}`,
            description: 'on_break (hpCost=36000, healPower=36001)',
            element: 'fire' as const,
            trigger: 'on_break' as const,
            target: 'self' as const,
            effect: 'heal' as const,
            power: rawHeal36001,
            cost: { type: 'hp_pct' as const, amount: 3600 },
            effects: [{ kind: 'heal' as const, power: rawHeal36001 }],
          }
        : {
            id: `r98r42_brk_${String(idx)}`,
            name: `Recoil Break ${String(idx)}`,
            description: 'on_break cascading recoil',
            element: 'fire' as const,
            trigger: 'on_break' as const,
            target: 'enemy_all' as const,
            effect: 'damage' as const,
            power: 8,
            cost: { type: 'hp_pct' as const, amount: 2 },
            effects: [{ kind: 'damage' as const, power: 8 }],
          },
    );

    const runVector = (dmg: number, withEnterDmg: boolean): void => {
      const partyShields = makePartyShieldSkills(withEnterDmg);
      const pack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills.map((sk) =>
            sk.id === 'ember_stoke'
              ? {
                  ...sk,
                  trigger: 'on_break' as const,
                  target: 'enemy_all' as const,
                  cost: { type: 'hp_pct' as const, amount: 2 },
                  effects: [{ kind: 'damage' as const, power: 8 }],
                }
              : sk,
          ),
          ...partyShields,
          ...acts,
          ...hits,
          ...brks,
        ],
        species: CONTENT_PACK.species.map((sp) => {
          if (sp.id === 'ember_brazier') {
            return {
              ...sp,
              skillIds: [
                ...acts.map((s) => s.id),
                ...hits.map((s) => s.id),
                ...brks.map((s) => s.id),
              ],
            };
          }
          if (sp.id === 'echo_chime' || sp.id === 'seal_stele' || sp.id === 'corrode_rust') {
            return {
              ...sp,
              skillIds: [...sp.skillIds, ...partyShields.map((s) => s.id)],
            };
          }
          return sp;
        }),
      };
      const tampered: RunState = {
        ...t2Flee,
        stats: { ...t2Flee.stats, damageDealt: dmg },
        party: {
          ...t2Flee.party,
          members: t2Flee.party.members.map((m) => ({
            ...m,
            skillIds: [...m.skillIds, ...partyShields.map((s) => s.id)],
          })),
        },
        battle: {
          ...t2Flee.battle!,
          enemies: t2Flee.battle!.enemies.map((e, i) =>
            i === 0 ? { ...e, maxHp: 100000, hp: 1 } : e,
          ),
        },
      };
      const store = new MemoryStorage();
      writeHashValidSave(store, tampered);
      const t0 = performance.now();
      const res = loadRunSave(store, { content: pack });
      const ms = performance.now() - t0;
      expect(res.status).toBe('corrupted');
      expect(
        ms,
        `R98-1-R4-2 (dmg=${String(dmg)}, enterDmg=${String(withEnterDmg)}) took ${ms.toFixed(2)}ms (budget < 50ms)`,
      ).toBeLessThan(50);
    };

    runVector(0, false);
    runVector(40000, false);
    runVector(0, true);
  });

  it('R98-1-R5-1 [P1]: HP-fixed-point budget jump uses exact per-skill minUnpaidGap so clamped mid-cycle heal peaks unlock net-heal on_break on time', () => {
    const validP2SetupPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { t2Flee } = buildGenuineTurn2P3Save(validP2SetupPack, [], [
      'echo_chime',
      'seal_stele',
      'corrode_rust',
    ]);
    // Pin damageDealt = 0 on corrode_fume (maxHp=59, p2Hp=41, p3Hp=26, maxBreaks=6):
    // - P1 actP1 (4000bp -> cost=23) drops 59->41 (p1SoloP2=true, d1=0) and triggers P1 on_break (6 breaks):
    //     Run 0: recoil 2500bp (cost=14) + heal 15 (scaled=9) -> max(41, 41-14)+9 = 50 > 41 (clamped peak!)
    //     Run 1: free budget +1
    //     Run 2: net-heal+echo (hpCost=52 in positive / 57 in negative, heal=150 -> scaled=91, net +39)
    //     Run 3: cascading recoil 2500bp (cost=14) -> max(41, 50-14) = 41 = prevHp
    //   At b=0: Run 2 sees hp+budget = 50+1 = 51 <= 52 (exact gap=1, whereas minUnpaidCost-prevHp-budget = 10!).
    //   Exact jump skips only b=1; at b=2 Run 2 unlocks (50+3=53 > 52), raising P1 exit budget >= 42 >= 10.
    // - P2 has ZERO on_break; P2 on_turn_end corrode_spout (8500bp -> cost=50) needs budget >= 10 from hp=41
    //   to solo P2->P3 (d2=0, d3=0).
    const zeroDmgSave: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 0 },
    };

    const makeR51Pack = (run2CostBp: number): ContentPack => {
      const freeNoBreakAct: SkillDef = {
        id: 'r98r51_free_act',
        name: 'Free No-Break Act',
        description: 'Guaranteed free active (breakCap=0, prevents fallback break active at hp=59)',
        element: 'fire',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 5,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 5 }],
      };
      const actP1: SkillDef = {
        id: 'r98r51_act',
        name: 'P1 Floor Clamp Act',
        description: '40% recoil active dropping 59 -> 41 and triggering P1 on_break',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 8,
        cost: { type: 'hp_pct', amount: 4000 },
        effects: [{ kind: 'damage', power: 8 }],
      };
      const brk0Peak: SkillDef = {
        id: 'r98r51_brk0',
        name: 'Clamped Peak Break',
        description: 'Recoil 25% + heal 15 (clamps to 41 then heals to peak 50)',
        element: 'fire',
        trigger: 'on_break',
        target: 'self',
        effect: 'heal',
        power: 15,
        cost: { type: 'hp_pct', amount: 2500 },
        effects: [{ kind: 'heal', power: 15 }],
      };
      const brk1Free: SkillDef = {
        id: 'r98r51_brk1',
        name: 'Tiny Budget Break',
        description: 'Free on_break +1 budget',
        element: 'fire',
        trigger: 'on_break',
        target: 'self',
        effect: 'heal',
        power: 1,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'heal', power: 1 }],
      };
      const brk2Unlock: SkillDef = {
        id: 'r98r51_brk2',
        name: 'Peak-Unlocked NetHeal Break',
        description: 'Net-heal+echo on_break unlocked at mid-cycle peak 50 + budget > hpCost',
        element: 'fire',
        trigger: 'on_break',
        target: 'self',
        effect: 'heal',
        power: 150,
        cost: { type: 'hp_pct', amount: run2CostBp },
        effects: [
          { kind: 'heal', power: 150 },
          { kind: 'apply_status', statusId: 'pending_echo', stacks: 1, target: 'self' },
        ],
      };
      const brk3Return: SkillDef = {
        id: 'r98r51_brk3',
        name: 'Return-to-Floor Break',
        description: 'Cascading recoil 25% returning hp 50 -> 41',
        element: 'fire',
        trigger: 'on_break',
        target: 'enemy_all',
        effect: 'damage',
        power: 4,
        cost: { type: 'hp_pct', amount: 2500 },
        effects: [{ kind: 'damage', power: 4 }],
      };
      return {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills.map((sk) => {
            if (sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark') {
              return {
                ...sk,
                trigger: 'on_turn_end' as const,
                cost: { type: 'hp_pct' as const, amount: 8500 },
                effects: [{ kind: 'damage' as const, power: 12 }],
              };
            }
            if (sk.id === 'seal_bulwark') {
              return {
                ...sk,
                target: 'self' as const,
                effects: [{ kind: 'shield' as const, power: 5 }],
              };
            }
            if (sk.id === 'seal_rebound') {
              return {
                ...sk,
                trigger: 'active' as const,
                effects: [{ kind: 'damage' as const, power: 6 }],
              };
            }
            return sk;
          }),
          freeNoBreakAct,
          actP1,
          brk0Peak,
          brk1Free,
          brk2Unlock,
          brk3Return,
        ],
        species: CONTENT_PACK.species.map((sp) =>
          sp.id === 'corrode_fume'
            ? {
                ...sp,
                skillIds: [
                  freeNoBreakAct.id,
                  actP1.id,
                  brk0Peak.id,
                  brk1Free.id,
                  brk2Unlock.id,
                  brk3Return.id,
                ],
              }
            : sp,
        ),
      };
    };

    // Positive control: run2CostBp=8900 (hpCost=52) unlocks at b=2 (50+3=53 > 52) -> MUST load 'ok'!
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, zeroDmgSave);
    expect(loadRunSave(okStore, { content: makeR51Pack(8900) }).status).toBe('ok');

    // Negative control: run2CostBp=9400 (hpCost=55) cannot unlock within maxBreaks=4 (50+4=54 <= 55) -> MUST reject!
    const badStore = new MemoryStorage();
    writeHashValidSave(badStore, zeroDmgSave);
    expect(loadRunSave(badStore, { content: makeR51Pack(9400) }).status).toBe('corrupted');
  });
});
