import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type EncounterNode,
  type RelicInstance,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';
import {
  clearBattleStatuses,
  computeCorrodeDot,
  getStatusStacks,
  STATUS_CHARGE_LOCK,
  STATUS_CORRODE,
  STATUS_VULNERABLE,
} from '../src/sim/battle/statuses';

function makeRelic(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makeEncounter(
  id: string,
  speciesId: string,
  pos: { readonly x: number; readonly y: number },
): EncounterNode {
  return {
    id,
    speciesId,
    pos,
    tier: 'common',
    aiState: 'idle',
    aggroRadius: 3,
    resolved: false,
  };
}

function makeOpenRoomRun(
  seed: number,
  starterParty: readonly { readonly speciesId: string; readonly affixes?: readonly string[] }[],
  encounters: readonly EncounterNode[],
  content: ContentPack,
  relics: readonly RelicInstance[] = [],
): RunState {
  const base = createRun(seed, { starterParty, content });
  const width = 9;
  const height = 7;
  const tiles = Array.from({ length: width * height }, (_, idx) => {
    const x = idx % width;
    const y = Math.floor(idx / width);
    return x === 0 || y === 0 || x === width - 1 || y === height - 1 ? ('wall' as const) : ('floor' as const);
  });
  const explored = tiles.map(() => true);
  return {
    ...base,
    relics,
    dungeon: {
      ...base.dungeon,
      width,
      height,
      tiles,
      visible: explored,
      explored,
      playerPos: { x: 2, y: 3 },
      stairsPos: { x: 7, y: 3 },
      encounters,
      shrines: [],
    },
  };
}

function makeTestSpecies(
  id: string,
  overrides: {
    readonly element?: SpeciesDef['element'];
    readonly clan?: SpeciesDef['clan'];
    readonly baseStats?: SpeciesDef['baseStats'];
    readonly skillIds?: readonly string[];
    readonly baseHostility?: number;
    readonly startingShield?: number;
  } = {},
): SpeciesDef {
  return {
    id,
    name: id,
    title: id,
    description: id,
    element: overrides.element ?? 'earth',
    clan: overrides.clan ?? 'seal',
    rarity: 'common',
    preferredRow: 'front',
    baseStats: overrides.baseStats ?? { maxHp: 90, atk: 12, def: 10, spd: 10 },
    skillIds: overrides.skillIds ?? ['test_strike'],
    baseHostility: overrides.baseHostility ?? 15,
    visualSeed: 1,
    silhouetteId: 'stele',
    accentToken: 'earth',
    ...(overrides.startingShield !== undefined ? { startingShield: overrides.startingShield } : {}),
  };
}

function makeTestSkill(
  id: string,
  overrides: {
    readonly element?: SkillDef['element'];
    readonly clan?: SkillDef['clan'];
    readonly target?: SkillDef['target'];
    readonly power?: number;
    readonly effects?: SkillDef['effects'];
  } = {},
): SkillDef {
  return {
    id,
    name: id,
    description: id,
    element: overrides.element ?? 'earth',
    clan: overrides.clan ?? 'seal',
    trigger: 'active',
    target: overrides.target ?? 'enemy_active',
    effect: 'damage',
    power: overrides.power ?? 10,
    cost: { type: 'none', amount: 0 },
    ...(overrides.effects !== undefined ? { effects: overrides.effects } : {}),
  };
}

describe('Playability Batch A: Shield Hygiene (X-P0-3) & Bench EOT (X-P0-4)', () => {
  describe('X-P0-3: Per-battle shield hygiene & startingShield reset', () => {
    it('clearBattleStatuses clears shield along with statuses and weakness', () => {
      const run = createRun(101, {
        starterParty: [{ speciesId: 'seal_stele' }],
        content: CONTENT_PACK,
      });
      const stele = run.party.members[0]!;
      expect(stele.shield).toBe(22);

      const cleaned = clearBattleStatuses(stele);
      expect(cleaned.shield).toBe(0);
      expect(cleaned.statuses).toEqual([]);
      expect(cleaned.weakness).toBe(0);

      // Already clean unit preserves reference identity
      expect(clearBattleStatuses(cleaned)).toBe(cleaned);
    });

    it('prevents relic_bronze_ruler shield accumulation across battles, clears shield on win, and restores fresh startingShield on Battle 2', () => {
      const glassFoe = makeTestSpecies('glass_foe', {
        element: 'water',
        clan: 'echo',
        baseStats: { maxHp: 1, atk: 6, def: 1, spd: 1 },
        skillIds: ['weak_poke'],
        startingShield: 0,
      });
      const weakPoke = makeTestSkill('weak_poke', {
        element: 'water',
        clan: 'echo',
        power: 5,
      });
      const pack: ContentPack = {
        ...CONTENT_PACK,
        species: [...CONTENT_PACK.species, glassFoe],
        skills: [...CONTENT_PACK.skills, weakPoke],
        encounters: [
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: 'glass_foe',
            weight: 1,
            tier: 'common',
            enemySlots: [{ speciesId: 'glass_foe', row: 'front', levelScaleBp: 10000 }],
          },
        ],
      };

      const enc1 = makeEncounter('enc_1', 'glass_foe', { x: 3, y: 3 });
      const enc2 = makeEncounter('enc_2', 'glass_foe', { x: 2, y: 4 });

      const start = makeOpenRoomRun(
        2026,
        [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_salt' }],
        [enc1, enc2],
        pack,
        [makeRelic('relic_bronze_ruler')],
      );

      // createRun() keeps startingShield intact on initial creation
      expect(start.party.members[0]!.shield).toBe(22);
      expect(start.party.members[1]!.shield).toBe(16);

      // Enter Battle 1: seal_stele gets 22 (startingShield) + 14 (relic_bronze_ruler) = 36; corrode_salt gets 16
      const battle1 = step(start, { type: 'move', dir: 'right' }, pack);
      expect(battle1.phase).toBe('battle');
      expect(battle1.party.members[0]!.shield).toBe(36);
      expect(battle1.party.members[1]!.shield).toBe(16);

      // Simulate losing all shield during Battle 1, then winning Battle 1
      const strippedBattle1: RunState = {
        ...battle1,
        party: {
          ...battle1.party,
          members: battle1.party.members.map((m, idx) => (idx === 0 ? { ...m, shield: 0 } : m)),
        },
      };
      const afterWin1 = step(strippedBattle1, { type: 'use_skill', skillIndex: 0 }, pack);
      expect(afterWin1.phase).toBe('explore');
      // After winning Battle 1, both active and bench shields must be cleared to 0 in explore
      expect(afterWin1.party.members[0]!.shield).toBe(0);
      expect(afterWin1.party.members[1]!.shield).toBe(0);

      // Enter Battle 2: seal_stele must recover fresh 22 + 14 = 36 (NOT 0+14 and NOT 36+14=50!)
      const battle2 = step(afterWin1, { type: 'move', dir: 'down' }, pack);
      expect(battle2.phase).toBe('battle');
      expect(battle2.battle?.encounterId).toBe('enc_2');
      expect(battle2.party.members[0]!.shield).toBe(battle1.party.members[0]!.shield);
      expect(battle2.party.members[0]!.shield).toBe(36);
      expect(battle2.party.members[1]!.shield).toBe(16);

      // Even if winning Battle 2 WITH leftover 36 shield, explore clears it to 0
      const afterWin2 = step(battle2, { type: 'use_skill', skillIndex: 0 }, pack);
      expect(afterWin2.phase).toBe('explore');
      expect(afterWin2.party.members[0]!.shield).toBe(0);
      expect(afterWin2.party.members[1]!.shield).toBe(0);
    });

    it('clears party shields on successful flee and prevents accumulation on re-entry, while fainted allies get 0 shield', () => {
      const durableFoe = makeTestSpecies('durable_foe', {
        element: 'water',
        clan: 'echo',
        baseStats: { maxHp: 120, atk: 6, def: 10, spd: 1 },
        skillIds: ['weak_poke'],
        startingShield: 0,
      });
      const weakPoke = makeTestSkill('weak_poke', {
        element: 'water',
        clan: 'echo',
        power: 5,
      });
      const pack: ContentPack = {
        ...CONTENT_PACK,
        species: [...CONTENT_PACK.species, durableFoe],
        skills: [...CONTENT_PACK.skills, weakPoke],
        encounters: [
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: 'durable_foe',
            weight: 1,
            tier: 'common',
            enemySlots: [{ speciesId: 'durable_foe', row: 'front', levelScaleBp: 10000 }],
          },
        ],
      };

      const enc1 = makeEncounter('enc_flee_1', 'durable_foe', { x: 3, y: 3 });
      const enc2 = makeEncounter('enc_flee_2', 'durable_foe', { x: 2, y: 4 });

      const start = makeOpenRoomRun(
        3030,
        [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_salt' }],
        [enc1, enc2],
        pack,
        [makeRelic('relic_bronze_ruler')],
      );

      const battle1 = step(start, { type: 'move', dir: 'right' }, pack);
      expect(battle1.phase).toBe('battle');
      expect(battle1.party.members[0]!.shield).toBe(36);
      expect(battle1.party.members[1]!.shield).toBe(16);

      // Flee from Battle 1: shields MUST be cleared to 0 in explore
      const fled = step(battle1, { type: 'flee' }, pack);
      expect(fled.phase).toBe('explore');
      expect(fled.party.members[0]!.shield).toBe(0);
      expect(fled.party.members[1]!.shield).toBe(0);

      // Mark bench ally fainted (hp: 0) before entering Battle 2
      const withFaintedBench: RunState = {
        ...fled,
        party: {
          ...fled.party,
          members: fled.party.members.map((m, idx) => (idx === 1 ? { ...m, hp: 0, shield: 99 } : m)),
        },
      };

      const battle2 = step(withFaintedBench, { type: 'move', dir: 'down' }, pack);
      expect(battle2.phase).toBe('battle');
      expect(battle2.battle?.encounterId).toBe('enc_flee_2');
      // Living seal_stele gets fresh 22 + 14 = 36; fainted corrode_salt gets 0
      expect(battle2.party.members[0]!.shield).toBe(36);
      expect(battle2.party.members[1]!.shield).toBe(0);
    });
  });

  describe('X-P0-4: Bench party member end-of-turn corrode DoT & status decay', () => {
    function buildBenchBattle(): { state: RunState; pack: ContentPack } {
      const heroFront = makeTestSpecies('hero_front', {
        element: 'earth',
        clan: 'seal',
        baseStats: { maxHp: 120, atk: 10, def: 12, spd: 12 },
        skillIds: ['light_tap'],
        startingShield: 0,
      });
      const heroBench = makeTestSpecies('hero_bench', {
        element: 'water',
        clan: 'echo',
        baseStats: { maxHp: 80, atk: 10, def: 10, spd: 9 },
        skillIds: ['light_tap'],
        startingShield: 0,
      });
      const trainingFoe = makeTestSpecies('training_foe', {
        element: 'earth',
        clan: 'seal',
        baseStats: { maxHp: 200, atk: 8, def: 12, spd: 5 },
        skillIds: ['front_tap'],
        startingShield: 0,
      });
      const lightTap = makeTestSkill('light_tap', {
        element: 'earth',
        clan: 'seal',
        target: 'enemy_active',
        power: 8,
        effects: [{ kind: 'damage', power: 8 }],
      });
      const frontTap = makeTestSkill('front_tap', {
        element: 'earth',
        clan: 'seal',
        target: 'enemy_active',
        power: 6,
        effects: [{ kind: 'damage', power: 6 }],
      });
      const pack: ContentPack = {
        ...CONTENT_PACK,
        species: [...CONTENT_PACK.species, heroFront, heroBench, trainingFoe],
        skills: [...CONTENT_PACK.skills, lightTap, frontTap],
        encounters: [
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: 'training_foe',
            weight: 1,
            tier: 'common',
            enemySlots: [{ speciesId: 'training_foe', row: 'front', levelScaleBp: 10000 }],
          },
        ],
      };

      const enc = makeEncounter('enc_bench', 'training_foe', { x: 3, y: 3 });
      const start = makeOpenRoomRun(
        4040,
        [{ speciesId: 'hero_front' }, { speciesId: 'hero_bench' }],
        [enc],
        pack,
      );
      const battled = step(start, { type: 'move', dir: 'right' }, pack);
      expect(battled.phase).toBe('battle');
      return { state: battled, pack };
    }

    it('ticks corrode DoT and decays vulnerable, charge_lock, and corrode on bench allies at end of turn', () => {
      const { state: battle0, pack } = buildBenchBattle();
      const bench0 = battle0.party.members[1]!;
      const initialBenchHp = bench0.hp;
      const expectedDot = computeCorrodeDot(2, 'player'); // 5

      const afflicted: RunState = {
        ...battle0,
        party: {
          ...battle0.party,
          members: battle0.party.members.map((m, idx) =>
            idx === 1
              ? {
                  ...m,
                  shield: 0,
                  statuses: [
                    { id: STATUS_CHARGE_LOCK, stacks: 2, duration: 0 },
                    { id: STATUS_CORRODE, stacks: 2, duration: 0 },
                    { id: STATUS_VULNERABLE, stacks: 2, duration: 0 },
                  ],
                }
              : m,
          ),
        },
      };

      const afterTurn = step(afflicted, { type: 'use_skill', skillIndex: 0 }, pack);
      expect(afterTurn.phase).toBe('battle');

      const bench1 = afterTurn.party.members[1]!;
      expect(getStatusStacks(bench1, STATUS_VULNERABLE)).toBe(1);
      expect(getStatusStacks(bench1, STATUS_CHARGE_LOCK)).toBe(1);
      expect(getStatusStacks(bench1, STATUS_CORRODE)).toBe(1);
      expect(bench1.hp).toBe(initialBenchHp - expectedDot);

      const corrodeEvent = afterTurn.lastEvents.find(
        (ev) =>
          ev.type === 'status_damage' &&
          ev.targetUid === bench0.uid &&
          ev.statusId === STATUS_CORRODE,
      );
      expect(corrodeEvent).toEqual({
        type: 'status_damage',
        targetUid: bench0.uid,
        statusId: 'corrode',
        damage: expectedDot,
        blockedByShield: 0,
        remainingHp: initialBenchHp - expectedDot,
        stacks: 2,
      });
    });

    it('emits shield_broken and unit_fainted when bench corrode breaks shield or KOs bench ally', () => {
      const { state: battle0, pack } = buildBenchBattle();
      const bench0 = battle0.party.members[1]!;

      // Shield break + faint in one corrode tick (2 stacks = 5 dmg vs 2 shield + 3 hp)
      const lethalBench: RunState = {
        ...battle0,
        party: {
          ...battle0.party,
          members: battle0.party.members.map((m, idx) =>
            idx === 1
              ? {
                  ...m,
                  hp: 3,
                  shield: 2,
                  statuses: [{ id: STATUS_CORRODE, stacks: 2, duration: 0 }],
                }
              : m,
          ),
        },
      };

      const afterTurn = step(lethalBench, { type: 'use_skill', skillIndex: 0 }, pack);
      expect(afterTurn.phase).toBe('battle');
      expect(afterTurn.party.members[1]!.hp).toBe(0);
      expect(afterTurn.party.members[1]!.shield).toBe(0);
      expect(afterTurn.stats.creaturesLost).toBe(battle0.stats.creaturesLost + 1);
      expect(afterTurn.lastEvents).toContainEqual({
        type: 'shield_broken',
        targetUid: bench0.uid,
      });
      expect(afterTurn.lastEvents).toContainEqual({
        type: 'unit_fainted',
        uid: bench0.uid,
        side: 'player',
      });
    });

    it('decays vulnerable and charge_lock to 0 on bench allies even without corrode', () => {
      const { state: battle0, pack } = buildBenchBattle();
      const bench0 = battle0.party.members[1]!;

      const debuffedBench: RunState = {
        ...battle0,
        party: {
          ...battle0.party,
          members: battle0.party.members.map((m, idx) =>
            idx === 1
              ? {
                  ...m,
                  statuses: [
                    { id: STATUS_CHARGE_LOCK, stacks: 1, duration: 0 },
                    { id: STATUS_VULNERABLE, stacks: 1, duration: 0 },
                  ],
                }
              : m,
          ),
        },
      };

      const afterTurn = step(debuffedBench, { type: 'use_skill', skillIndex: 0 }, pack);
      expect(afterTurn.phase).toBe('battle');
      const bench1 = afterTurn.party.members[1]!;
      expect(bench1.hp).toBe(bench0.hp);
      expect(getStatusStacks(bench1, STATUS_VULNERABLE)).toBe(0);
      expect(getStatusStacks(bench1, STATUS_CHARGE_LOCK)).toBe(0);
      expect(
        afterTurn.lastEvents.some(
          (ev) => ev.type === 'status_damage' && ev.targetUid === bench0.uid,
        ),
      ).toBe(false);
    });

    it('does not spill EOT onto a mid-EOT promoted active replacement while still decaying remaining bench allies', () => {
      const { state: battle0, pack } = buildBenchBattle();
      const baseMember = battle0.party.members[1]!;
      const thirdMember = {
        ...baseMember,
        uid: 'party_third_alive',
        hp: 50,
        maxHp: 80,
        shield: 0,
        statuses: [{ id: STATUS_VULNERABLE, stacks: 2, duration: 0 }],
      };
      // Active (slot 0) dies to EOT corrode, promoting slot 1 to activeIndex = 1.
      // Per EOT no-spillover contract, newly promoted slot 1 keeps its statuses on this sub-step,
      // while true remaining bench slot 2 still decays vulnerable (2 -> 1).
      const chainState: RunState = {
        ...battle0,
        party: {
          ...battle0.party,
          activeIndex: 0,
          members: [
            {
              ...battle0.party.members[0]!,
              hp: 6,
              shield: 10,
              statuses: [{ id: STATUS_CORRODE, stacks: 4, duration: 0 }],
            },
            {
              ...baseMember,
              hp: 40,
              shield: 0,
              statuses: [{ id: STATUS_VULNERABLE, stacks: 2, duration: 0 }],
            },
            thirdMember,
          ],
        },
      };

      const afterTurn = step(chainState, { type: 'use_skill', skillIndex: 0 }, pack);
      expect(afterTurn.phase).toBe('battle');
      expect(afterTurn.party.members[0]!.hp).toBe(0);
      expect(afterTurn.party.activeIndex).toBe(1);
      expect(getStatusStacks(afterTurn.party.members[1]!, STATUS_VULNERABLE)).toBe(2);
      expect(getStatusStacks(afterTurn.party.members[2]!, STATUS_VULNERABLE)).toBe(1);
    });
  });
});
