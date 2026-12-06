import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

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

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function descendToFloor(
  seed: number,
  targetFloor: number,
  maxFloors = 5,
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content,
    maxFloors,
  });

  for (let floor = 1; floor < targetFloor; floor += 1) {
    const readyToDescend: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(readyToDescend, { type: 'interact' }, content);
    expect(state.floor).toBe(floor + 1);
  }

  return state;
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults } = state.dungeon;
  const blockedApproach = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${String(s.pos.x)},${String(s.pos.y)}`),
    ...(sanctuaries ?? [])
      .filter((s) => !s.used)
      .map((s) => `${String(s.pos.x)},${String(s.pos.y)}`),
    ...(vaults ?? [])
      .filter((v) => !v.opened)
      .map((v) => `${String(v.pos.x)},${String(v.pos.y)}`),
  ]);

  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blockedApproach.has(`${String(px)},${String(py)}`)) {
      continue;
    }
    const staged: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(staged, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'battle' &&
      next.battle !== null &&
      next.battle.encounterId === encounter.id
    ) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id} (${encounter.speciesId})`);
}

function injectBossSpecies(state: RunState, speciesId: string): { state: RunState; boss: EncounterNode } {
  const existingBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  expect(existingBoss, `Floor ${String(state.floor)} must have an unresolved boss node`).toBeDefined();
  const boss: EncounterNode = { ...existingBoss!, speciesId };
  const updated: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      encounters: state.dungeon.encounters.map((enc) => (enc.id === boss.id ? boss : enc)),
    },
  };
  return { state: updated, boss };
}

function expectedScaledMaxHp(speciesId: string, scaleBp: number): number {
  const baseHp = CONTENT_PACK.species.find((sp) => sp.id === speciesId)?.baseStats.maxHp ?? 0;
  return Math.max(20, Math.floor((baseHp * scaleBp + 5000) / 10000));
}

function expectedScaledShield(speciesId: string, scaleBp: number, extraShield: number): number {
  const species = CONTENT_PACK.species.find((sp) => sp.id === speciesId);
  const baseShield = species?.startingShield ?? 0;
  let shield = Math.max(0, Math.floor((baseShield * scaleBp + 5000) / 10000) + extraShield);
  for (const skillId of species?.skillIds ?? []) {
    const skill = CONTENT_PACK.skills.find((sk) => sk.id === skillId);
    if (skill?.trigger !== 'on_enter' || skill.cost.type !== 'none') continue;
    for (const eff of skill.effects ?? []) {
      if (eff.kind === 'shield' && eff.power > 0) {
        shield +=
          scaleBp === 10000 ? eff.power : Math.max(1, Math.floor((eff.power * scaleBp + 5000) / 10000));
      }
    }
  }
  return shield;
}

describe('R65 [P1]: Floor-5 & Floor-3 Boss archetype binding and escort slot preservation', () => {
  it('preserves strict src/sim/index.ts runtime export surface', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('entering Floor-5 boss dungeon node "enc-5-0" with encounter.speciesId="seal_edict" keeps ember_brazier in front (enemies[0]) and activates f5_warden_brazier bossState', () => {
    const floor5Base = descendToFloor(42, 5, 5);
    const { state: floor5EdictNode, boss } = injectBossSpecies(floor5Base, 'seal_edict');
    expect(boss.id).toBe('enc-5-0');
    expect(boss.speciesId).toBe('seal_edict');

    const inBattle = stepIntoEncounter(floor5EdictNode, boss);
    expect(inBattle.phase).toBe('battle');
    expect(inBattle.battle).not.toBeNull();
    expect(inBattle.battle!.isBoss).toBe(true);
    expect(inBattle.battle!.encounterId).toBe('enc-5-0');

    const enemies = inBattle.battle!.enemies;
    expect(enemies).toHaveLength(2);

    // Frontline Boss must stay ember_brazier with full frontline scaling & extraShield (6100 / +6)
    expect(enemies[0]!.speciesId).toBe('ember_brazier');
    expect(enemies[0]!.row).toBe('front');
    expect(enemies[0]!.powerScaleBp).toBe(6100);
    expect(enemies[0]!.maxHp).toBe(expectedScaledMaxHp('ember_brazier', 6100));
    expect(enemies[0]!.shield).toBe(expectedScaledShield('ember_brazier', 6100, 6));

    // Back-row escort stays seal_edict with backline scaling & extraShield (5200 / +3)
    expect(enemies[1]!.speciesId).toBe('seal_edict');
    expect(enemies[1]!.row).toBe('back');
    expect(enemies[1]!.powerScaleBp).toBe(5200);
    expect(enemies[1]!.maxHp).toBe(expectedScaledMaxHp('seal_edict', 5200));
    expect(enemies[1]!.shield).toBe(expectedScaledShield('seal_edict', 5200, 3));

    // Boss state must bind to f5_warden_brazier with 3 phases and bossUid === enemies[0].uid
    expect(inBattle.battle!.bossState).toBeDefined();
    expect(inBattle.battle!.bossState!.archetypeId).toBe('f5_warden_brazier');
    expect(inBattle.battle!.bossState!.bossUid).toBe(enemies[0]!.uid);
    expect(inBattle.battle!.bossState!.phase).toBe(1);
    expect(inBattle.battle!.bossState!.maxPhases).toBe(3);
    expect(inBattle.battle!.bossState!.phaseThresholdsBp).toEqual([6500, 3000]);

    // boss_appeared event & ViewModel must agree on ember_brazier as the active Boss
    const appeared = inBattle.lastEvents.find((ev) => ev.type === 'boss_appeared');
    expect(appeared?.type === 'boss_appeared' ? appeared.speciesId : undefined).toBe('ember_brazier');

    const vm = projectRunStateToViewModel(inBattle, { content: CONTENT_PACK });
    expect(vm.battle?.foes[0]?.isBoss).toBe(true);
    expect(vm.battle?.foes[0]?.speciesId).toBe('ember_brazier');
    expect(vm.battle?.foes[1]?.isBoss).toBe(false);
    expect(vm.battle?.foes[1]?.speciesId).toBe('seal_edict');
    expect(vm.battle?.bossStage?.archetypeId).toBe('f5_warden_brazier');
    expect(vm.battle?.bossStage?.maxPhases).toBe(3);
  });

  it('entering Floor-5 boss node with encounter.speciesId="ember_brazier" produces the identical f5_warden_brazier Boss formation and bossState', () => {
    const floor5Base = descendToFloor(42, 5, 5);
    const { state: floor5Edict, boss: edictBoss } = injectBossSpecies(floor5Base, 'seal_edict');
    const { state: floor5Brazier, boss: brazierBoss } = injectBossSpecies(floor5Base, 'ember_brazier');

    const fromEdict = stepIntoEncounter(floor5Edict, edictBoss);
    const fromBrazier = stepIntoEncounter(floor5Brazier, brazierBoss);

    expect(fromBrazier.battle?.isBoss).toBe(true);
    expect(fromBrazier.battle?.enemies[0]?.speciesId).toBe('ember_brazier');
    expect(fromBrazier.battle?.enemies[0]?.row).toBe('front');
    expect(fromBrazier.battle?.enemies[0]?.powerScaleBp).toBe(6100);
    expect(fromBrazier.battle?.enemies[1]?.speciesId).toBe('seal_edict');
    expect(fromBrazier.battle?.enemies[1]?.row).toBe('back');
    expect(fromBrazier.battle?.enemies[1]?.powerScaleBp).toBe(5200);
    expect(fromBrazier.battle?.bossState).toEqual({
      archetypeId: 'f5_warden_brazier',
      bossUid: fromBrazier.battle!.enemies[0]!.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [6500, 3000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });

    // Both entry paths produce the exact same enemy roster, stats, and bossState
    expect(fromEdict.battle!.enemies).toEqual(fromBrazier.battle!.enemies);
    expect(fromEdict.battle!.bossState).toEqual(fromBrazier.battle!.bossState);
  });

  it('Floor-3 boss nodes keep boss lead in enemies[0] and activate bossState even when dungeon node rolled the escort species', () => {
    const floor3Base = descendToFloor(42, 3, 5);
    const f3EscortCases: ReadonlyArray<{
      readonly escortSpeciesId: string;
      readonly expectedBossSpeciesId: string;
      readonly expectedArchetypeId: 'f3_abyss' | 'f3_kiln' | 'f3_fume';
    }> = [
      {
        escortSpeciesId: 'corrode_rust',
        expectedBossSpeciesId: 'corrode_abyss',
        expectedArchetypeId: 'f3_abyss',
      },
      {
        escortSpeciesId: 'seal_vermilion',
        expectedBossSpeciesId: 'ember_kiln',
        expectedArchetypeId: 'f3_kiln',
      },
      {
        escortSpeciesId: 'corrode_thorn',
        expectedBossSpeciesId: 'corrode_fume',
        expectedArchetypeId: 'f3_fume',
      },
    ];

    for (const tc of f3EscortCases) {
      const { state: staged, boss } = injectBossSpecies(floor3Base, tc.escortSpeciesId);
      const inBattle = stepIntoEncounter(staged, boss);

      expect(inBattle.phase, tc.expectedArchetypeId).toBe('battle');
      expect(inBattle.battle?.isBoss, tc.expectedArchetypeId).toBe(true);
      expect(inBattle.battle?.enemies, tc.expectedArchetypeId).toHaveLength(2);
      expect(inBattle.battle?.enemies[0]?.speciesId, tc.expectedArchetypeId).toBe(
        tc.expectedBossSpeciesId,
      );
      expect(inBattle.battle?.enemies[0]?.row, tc.expectedArchetypeId).toBe('front');
      expect(inBattle.battle?.enemies[1]?.speciesId, tc.expectedArchetypeId).toBe(
        tc.escortSpeciesId,
      );
      expect(inBattle.battle?.enemies[1]?.row, tc.expectedArchetypeId).toBe('back');

      expect(inBattle.battle?.bossState, tc.expectedArchetypeId).toBeDefined();
      expect(inBattle.battle?.bossState?.archetypeId, tc.expectedArchetypeId).toBe(
        tc.expectedArchetypeId,
      );
      expect(inBattle.battle?.bossState?.bossUid, tc.expectedArchetypeId).toBe(
        inBattle.battle!.enemies[0]!.uid,
      );
      expect(inBattle.battle?.bossState?.maxPhases, tc.expectedArchetypeId).toBe(2);

      // Save & load round-trip on escort-rolled F3 boss must also validate cleanly
      const storage = new MemoryStorage();
      expect(saveRunState(inBattle, storage, () => 1796100400000)).toEqual({ ok: true });
      const loaded = loadRunSave(storage);
      expect(loaded.status, `${tc.expectedArchetypeId} save round-trip`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(inBattle));
      }
    }
  });

  it('full saveRunState + loadRunSave round-trip mid-battle on seal_edict-rolled 5F Boss passes status="ok" with bit-identical stateHash', () => {
    const floor5Base = descendToFloor(42, 5, 5);
    const { state: floor5EdictNode, boss } = injectBossSpecies(floor5Base, 'seal_edict');
    const turn1Battle = stepIntoEncounter(floor5EdictNode, boss);

    expect(turn1Battle.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
    expect(turn1Battle.battle?.enemies[0]?.speciesId).toBe('ember_brazier');

    // Turn 1 immediate battle-entry save/load round-trip
    const storage1 = new MemoryStorage();
    expect(saveRunState(turn1Battle, storage1, () => 1796100400000)).toEqual({ ok: true });
    const loaded1 = loadRunSave(storage1);
    expect(loaded1.status).toBe('ok');
    if (loaded1.status === 'ok') {
      expect(stateHash(loaded1.data.state)).toBe(stateHash(turn1Battle));
      expect(loaded1.data.state.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
      expect(loaded1.data.state.battle?.enemies[0]?.speciesId).toBe('ember_brazier');
      expect(loaded1.data.state.battle?.enemies[1]?.speciesId).toBe('seal_edict');
    }

    // Advance one combat turn (triggers Turn-1 EOT boss charge start on f5_warden_brazier) and round-trip again
    const turn2Battle = step(turn1Battle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    if (turn2Battle.phase === 'battle' && turn2Battle.battle !== null) {
      const storage2 = new MemoryStorage();
      expect(saveRunState(turn2Battle, storage2, () => 1796100400001)).toEqual({ ok: true });
      const loaded2 = loadRunSave(storage2);
      expect(loaded2.status).toBe('ok');
      if (loaded2.status === 'ok') {
        expect(stateHash(loaded2.data.state)).toBe(stateHash(turn2Battle));
      }
    }
  });

  it('keeps non-boss normal and elite encounters completely unchanged (alignEncounterSlotsToLead untouched for tier !== "boss")', () => {
    const floor5 = descendToFloor(42, 5, 5);
    const anchor = floor5.dungeon.encounters.find((e) => e.tier === 'common' && !e.resolved);
    expect(anchor).toBeDefined();

    // Common encounter with back-slot speciesId still promotes announced lead via alignEncounterSlotsToLead
    const commonBackEntry = CONTENT_PACK.encounters.find(
      (entry) =>
        entry.tier === 'common' &&
        entry.floorMin <= 5 &&
        entry.floorMax >= 5 &&
        entry.enemySlots !== undefined &&
        entry.enemySlots.length >= 2 &&
        entry.enemySlots[1]!.speciesId.trim() === entry.speciesId.trim(),
    );
    expect(commonBackEntry).toBeDefined();
    const commonNode: EncounterNode = {
      ...anchor!,
      id: 'enc_r65_common_back',
      speciesId: commonBackEntry!.speciesId,
      tier: 'common',
      resolved: false,
    };
    const commonBattle = stepIntoEncounter(
      {
        ...floor5,
        dungeon: {
          ...floor5.dungeon,
          encounters: floor5.dungeon.encounters.map((enc) =>
            enc.id === anchor!.id ? commonNode : enc,
          ),
        },
      },
      commonNode,
    );
    expect(commonBattle.battle?.isBoss).toBe(false);
    expect(commonBattle.battle?.bossState).toBeUndefined();
    expect(commonBattle.battle?.enemies[0]?.speciesId).toBe(commonBackEntry!.speciesId);
    expect(commonBattle.battle?.enemies[0]?.row).toBe('front');

    // Non-boss Floor 5 elite enc_f5_elite_warden_brazier with speciesId='seal_edict' stays non-boss
    // (preserves authored front ember_brazier, zero bossState)
    const eliteNode: EncounterNode = {
      ...anchor!,
      id: 'enc_r65_elite_edict',
      speciesId: 'seal_edict',
      tier: 'elite',
      resolved: false,
    };
    const eliteBattle = stepIntoEncounter(
      {
        ...floor5,
        dungeon: {
          ...floor5.dungeon,
          encounters: floor5.dungeon.encounters.map((enc) =>
            enc.id === anchor!.id ? eliteNode : enc,
          ),
        },
      },
      eliteNode,
    );
    expect(eliteBattle.battle?.isBoss).toBe(false);
    expect(eliteBattle.battle?.bossState).toBeUndefined();
    expect(eliteBattle.battle?.enemies[0]?.speciesId).toBe('ember_brazier');
    expect(eliteBattle.battle?.enemies[1]?.speciesId).toBe('seal_edict');
  });

  it('sweeps 100 Floor-5 seeds: 100% of enc_f5_elite_warden_brazier rolls activate f5_warden_brazier with 0% phaseless degradation', () => {
    let totalWardenBrazierFights = 0;
    let activatedBossStateCount = 0;
    let phaselessDegradedCount = 0;

    for (let seed = 1; seed <= 100; seed += 1) {
      const floor5 = descendToFloor(seed, 5, 5);
      const bossNode = floor5.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
      expect(bossNode, `seed=${String(seed)} Floor 5 boss node`).toBeDefined();

      const battleState = stepIntoEncounter(floor5, bossNode!);
      expect(battleState.battle?.isBoss, `seed=${String(seed)} isBoss`).toBe(true);
      const enemies = battleState.battle!.enemies;
      const speciesPair = new Set(enemies.map((e) => e.speciesId));

      if (speciesPair.has('ember_brazier') && speciesPair.has('seal_edict')) {
        totalWardenBrazierFights += 1;
        expect(enemies[0]!.speciesId, `seed=${String(seed)} warden boss must lead in front`).toBe(
          'ember_brazier',
        );
        expect(enemies[0]!.row, `seed=${String(seed)} warden boss row`).toBe('front');
        expect(enemies[1]!.speciesId, `seed=${String(seed)} seal_edict must stay escort`).toBe(
          'seal_edict',
        );
        expect(enemies[1]!.row, `seed=${String(seed)} seal_edict row`).toBe('back');

        if (
          battleState.battle!.bossState?.archetypeId === 'f5_warden_brazier' &&
          battleState.battle!.bossState.bossUid === enemies[0]!.uid &&
          battleState.battle!.bossState.maxPhases === 3
        ) {
          activatedBossStateCount += 1;
        } else {
          phaselessDegradedCount += 1;
        }
      }
    }

    // Positive control: substantial number of enc_f5_elite_warden_brazier rolls across 100 seeds (~47%)
    expect(totalWardenBrazierFights).toBeGreaterThanOrEqual(30);
    expect(phaselessDegradedCount).toBe(0);
    expect(activatedBossStateCount).toBe(totalWardenBrazierFights);
  });

  it('explicit encounterId="enc_f5_boss_warden_brazier" with reversed slots still binds ember_brazier as front Boss', () => {
    const reversedPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        ...CONTENT_PACK.encounters.filter(
          (e) => !(e.tier === 'boss' && e.floorMin <= 5 && e.floorMax >= 5),
        ),
        {
          encounterId: 'enc_f5_boss_warden_brazier',
          floorMin: 5,
          floorMax: 5,
          speciesId: 'seal_edict',
          partnerSpeciesId: 'ember_brazier',
          tier: 'boss',
          weight: 100,
          allowEvade: false,
          enemySlots: [
            { speciesId: 'seal_edict', row: 'front', levelScaleBp: 6100, extraShield: 6 },
            { speciesId: 'ember_brazier', row: 'back', levelScaleBp: 5200, extraShield: 3 },
          ],
        },
      ],
    };

    const floor5 = descendToFloor(42, 5, 5, reversedPack);
    const bossNode = floor5.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
    expect(bossNode).toBeDefined();
    const inBattle = stepIntoEncounter(floor5, bossNode!, reversedPack);
    expect(inBattle.battle?.isBoss).toBe(true);
    expect(inBattle.battle?.enemies[0]?.speciesId).toBe('ember_brazier');
    expect(inBattle.battle?.enemies[0]?.row).toBe('front');
    expect(inBattle.battle?.enemies[0]?.powerScaleBp).toBe(6100);
    expect(inBattle.battle?.enemies[1]?.speciesId).toBe('seal_edict');
    expect(inBattle.battle?.enemies[1]?.row).toBe('back');
    expect(inBattle.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
    expect(inBattle.battle?.bossState?.bossUid).toBe(inBattle.battle!.enemies[0]!.uid);
  });
});
