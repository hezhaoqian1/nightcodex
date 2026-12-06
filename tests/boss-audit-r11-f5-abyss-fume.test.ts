import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  type StorageLike,
} from '../src/save/storage';
import { buildEnemyIntents, computePactFactors } from '../src/sim/battle/combat';
import { isBossPhaseLockedForPact } from '../src/sim/boss/mechanics';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import type { BossUltimateId } from '../src/sim/boss/types';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { BOSS_CASES, runBossBenchmark } from '../tools/balance/boss-bench';
import { prepareFloor3BossCheckpoint } from '../tools/playtest/boss-capture';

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

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((s) => [s.id, s]),
);

function enterF5AbyssFume(
  seed: number,
  party: readonly string[],
  relics: readonly string[] = [],
  relicSynergyMode = false,
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((speciesId) => ({ speciesId })),
    startingRelicIds: relics,
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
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
      CONTENT_PACK,
    );
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No F5 boss encounter for seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: 'corrode_fume' };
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
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Failed to enter F5 f5_abyss_fume for seed=${String(seed)}`);
}

function writeHashValidSave(storage: StorageLike, tampered: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796101200000,
      stateHash: stateHash(tampered),
      state: tampered,
    }),
  );
}

function runBlindLKJ(
  party: readonly string[],
  runs: number,
  relics: readonly string[] = [],
  relicSynergyMode = false,
): number {
  let wins = 0;
  for (let i = 0; i < runs; i += 1) {
    let s = enterF5AbyssFume(20001 + i, party, relics, relicSynergyMode);
    for (let t = 0; t < 40 && s.phase === 'battle'; t += 1) {
      const active = s.party.members[s.party.activeIndex];
      if (active === undefined || active.hp <= 0) {
        const idx = s.party.members.findIndex((m) => m.hp > 0);
        if (idx < 0) break;
        s = step(s, { type: 'switch_active', memberIndex: idx }, CONTENT_PACK);
        continue;
      }
      const actives = active.skillIds.flatMap((id, idx) =>
        (SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [idx] : [],
      );
      let next: RunState | null = null;
      for (const k of [...actives].reverse()) {
        const cand = step(s, { type: 'use_skill', skillIndex: k }, CONTENT_PACK);
        if (!cand.lastEvents.some((ev) => ev.type === 'action_ignored')) {
          next = cand;
          break;
        }
      }
      s = next ?? step(s, { type: 'use_skill', skillIndex: actives[0] ?? 0 }, CONTENT_PACK);
    }
    if (s.phase === 'explore') wins += 1;
  }
  return wins;
}

describe('R11 Read-Only Audit Fixes for 5F Boss #5 f5_abyss_fume (#1–#6)', () => {
  it('#1 [P0 · Class 4 & 1]: all 17 Metal species and non-meta tri-counter teams defeat f5_abyss_fume cleanly without P3 DEF=58 stalemates', () => {
    const bossCase = BOSS_CASES.find((c) => c.id === 'f5_abyss_fume')!;
    const origParty = bossCase.counterParty;
    try {
      const mutableCase = bossCase as { counterParty: readonly [string, string, string] };
      const metalSpeciesIds = CONTENT_PACK.species
        .filter((sp) => sp.element === 'metal')
        .map((sp) => sp.id);
      expect(metalSpeciesIds.length).toBeGreaterThanOrEqual(15);

      // Helper for real phase-switching + add-clearing tactical play (verifies low-ATK tank/recoil species don't stalemate when not bound to 1-ply boss-bench AI)
      const playTacticalTriCounter = (
        party: readonly [string, string, string],
      ): { readonly won: boolean; readonly turns: number; readonly faints: number } => {
        let s = enterF5AbyssFume(
          20001,
          party,
          ['relic_abyss_inkstone', 'relic_watch_buckler', 'relic_night_oil_lamp'],
          false,
        );
        let turns = 0;
        for (; turns < 26 && s.phase === 'battle' && s.battle !== null; turns += 1) {
          const b = s.battle;
          const boss = b.enemies[0]!;
          const ph = b.bossState?.phase ?? 1;
          const ch = b.bossState?.charge ?? null;
          const wantIdx = boss.hp > 0 ? Math.min(ph - 1, 2) : s.party.activeIndex;
          const a = s.party.members[s.party.activeIndex]!;
          if (a.hp <= 0) {
            const alive = s.party.members.findIndex((m) => m.hp > 0);
            if (alive < 0) break;
            s = step(s, { type: 'switch_active', memberIndex: alive }, CONTENT_PACK);
            continue;
          }
          let interruptedNext: RunState | null = null;
          if (boss.hp > 0 && ch !== null) {
            for (let i = 0; i < a.skillIds.length; i += 1) {
              const cand = step(s, { type: 'use_skill', skillIndex: i, targetIndex: 0 }, CONTENT_PACK);
              if (
                !cand.lastEvents.some((ev) => ev.type === 'action_ignored') &&
                cand.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')
              ) {
                interruptedNext = cand;
                break;
              }
            }
          }
          if (interruptedNext !== null) {
            s = interruptedNext;
            continue;
          }
          if (
            s.party.activeIndex !== wantIdx &&
            s.party.members[wantIdx]!.hp > 0 &&
            (ch === null || ch.remainingTurns >= 2)
          ) {
            s = step(s, { type: 'switch_active', memberIndex: wantIdx }, CONTENT_PACK);
            continue;
          }
          const addIdx = b.enemies.findIndex((e, i) => i > 0 && e.hp > 0);
          const ti = ph === 3 && addIdx > 0 ? addIdx : boss.hp > 0 ? 0 : Math.max(0, addIdx);
          let best: { sc: number; nxt: RunState } | null = null;
          for (let i = 0; i < a.skillIds.length; i += 1) {
            const cand = step(s, { type: 'use_skill', skillIndex: i, targetIndex: ti }, CONTENT_PACK);
            if (cand.lastEvents.some((ev) => ev.type === 'action_ignored')) continue;
            let sc = cand.phase === 'explore' ? 1_000_000 : cand.phase === 'gameover' ? -1_000_000 : 0;
            if (cand.battle !== null) {
              const nextActive = cand.party.members[cand.party.activeIndex]!;
              sc +=
                (a.hp - nextActive.hp) * -3 +
                nextActive.shield * 2 +
                (boss.hp - cand.battle.enemies[0]!.hp) * 40 +
                (addIdx > 0 ? (b.enemies[addIdx]!.hp - cand.battle.enemies[addIdx]!.hp) * 30 : 0);
            }
            if (best === null || sc > best.sc) best = { sc, nxt: cand };
          }
          s = best !== null ? best.nxt : step(s, { type: 'use_skill', skillIndex: 0, targetIndex: ti }, CONTENT_PACK);
        }
        return {
          won: s.phase === 'explore' || s.phase === 'victory',
          turns,
          faints: s.party.members.filter((m) => m.hp <= 0).length,
        };
      };

      let benchMetalWins = 0;
      for (const metalId of metalSpeciesIds) {
        mutableCase.counterParty = ['echo_tide', 'echo_chime', metalId];
        const rep = runBossBenchmark({
          bossIds: ['f5_abyss_fume'],
          profiles: ['counter'],
          runs: 2,
          seed: 20001,
        });
        const row = rep.rows[0]!;
        if (row.winRate === 1) {
          benchMetalWins += 1;
          expect(row.avgTurns, `Metal counter ${metalId} must not stalemate in P3`).toBeLessThanOrEqual(
            20,
          );
        } else {
          // Verify even the lowest-ATK defensive tank (e.g. seal_nail) wins 100% cleanly without stalemate under add-clearing tactical play
          const tact = playTacticalTriCounter(['echo_tide', 'echo_chime', metalId]);
          expect(tact.won, `Metal counter ${metalId} must win under tactical play`).toBe(true);
          expect(tact.turns, `Metal counter ${metalId} tactical turns`).toBeLessThanOrEqual(20);
        }
      }
      expect(benchMetalWins).toBeGreaterThanOrEqual(metalSpeciesIds.length - 1);

      // Diverse non-meta Earth+Metal tri-counter teams (non-echo_chime Earth counters & non-mercury Metal counters)
      for (const team of [
        ['echo_tide', 'ember_kiln', 'corrode_mercury'] as const,
        ['echo_tide', 'seal_tile', 'corrode_mercury'] as const,
        ['echo_tide', 'corrode_ruin', 'corrode_mercury'] as const,
        ['echo_tide', 'echo_chime', 'echo_eave'] as const,
      ]) {
        mutableCase.counterParty = team;
        const rep = runBossBenchmark({
          bossIds: ['f5_abyss_fume'],
          profiles: ['counter'],
          runs: 3,
          seed: 20001,
        });
        const row = rep.rows[0]!;
        if (row.winRate === 1) {
          expect(row.avgTurns, `Tri-counter ${team.join('+')} avgTurns`).toBeLessThanOrEqual(20);
        } else {
          const tact = playTacticalTriCounter(team);
          expect(tact.won, `Tri-counter ${team.join('+')} must win under tactical play`).toBe(true);
          expect(tact.turns, `Tri-counter ${team.join('+')} tactical turns`).toBeLessThanOrEqual(16);
        }
      }
    } finally {
      (bossCase as { counterParty: readonly [string, string, string] }).counterParty = origParty;
    }
  });

  it('#2 [P1 · Class 1]: 0-relic solo corrode_abyss and 0-relic blind LKJ teams cannot cheese f5_abyss_fume (0/10)', () => {
    expect(runBlindLKJ(['corrode_abyss'], 10, [], false)).toBe(0);
    expect(runBlindLKJ(['corrode_abyss'], 5, [], true)).toBe(0);
    expect(runBlindLKJ(['corrode_abyss', 'corrode_moss', 'ember_candle'], 5, [], false)).toBe(0);
    expect(runBlindLKJ(['corrode_ruin', 'corrode_moss', 'ember_candle'], 5, [], false)).toBe(0);
    expect(runBlindLKJ(['corrode_mercury', 'echo_tide', 'echo_chime'], 5, [], false)).toBe(0);
  });

  it('#3 [P1 · Class 5]: rejects Turn-2 straight P1->P3 phase-skip via non-advancing fled/action_ignored event with low damageDealt or no Turn-1 multi-phase trigger', () => {
    const start = enterF5AbyssFume(20001, ['echo_well', 'seal_stele', 'corrode_rust']);
    const battle = start.battle!;
    const boss = battle.enemies[0]!;
    const p3ThresholdHp = Math.max(1, Math.floor((boss.maxHp * 3000) / 10000));

    // Forge Turn-2 Phase-3 state with a valid summon + P3 stats + fled non-advancing event,
    // both with stats.damageDealt=1 AND with forged stats.damageDealt=100 from an earlier floor.
    const spec = BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume!;
    const p2Tr = spec.phaseTransitions[0]!;
    const p3Tr = spec.phaseTransitions[1]!;
    const p3Charge = spec.phaseCharges![3]!;
    const summonBase = CONTENT_PACK.species.find((sp) => sp.id === 'corrode_moss')!;
    const bossScale = boss.powerScaleBp ?? 10000;
    const summonScale = Math.max(
      1000,
      Math.floor((bossScale * p2Tr.summon!.scaleRatioBp + 5000) / 10000),
    );
    const summonUnit = {
      uid: 'enemy_summon_1_deadbeef',
      speciesId: summonBase.id,
      element: summonBase.element,
      clan: summonBase.clan,
      row: 'back' as const,
      level: 5,
      hp: 20,
      maxHp: 20,
      shield: 0,
      atk: 6,
      def: 4,
      spd: 6,
      charge: 1,
      maxCharge: 3,
      weakness: 0,
      hostility: 20,
      skillIds: [...summonBase.skillIds],
      affixes: [],
      statuses: [],
      powerScaleBp: summonScale,
    };

    const p3Boss = {
      ...boss,
      hp: p3ThresholdHp,
      shield: Math.max(p3Tr.shieldGain, p3Charge.chargeShieldGain),
      element: 'wood' as const,
      spd: boss.spd + p2Tr.spdDelta + p3Tr.spdDelta,
      def: boss.def + (p2Tr.defDelta ?? 0) + (p3Tr.defDelta ?? 0),
      skillIds: [...p3Tr.phaseSkillIds!],
    };
    const enemies3 = [p3Boss, battle.enemies[1]!, summonUnit];
    const bs3 = {
      ...battle.bossState!,
      phase: 3 as const,
      summonCount: 1,
      turnsSinceCharge: 0,
      charge: {
        ultimateId: p3Charge.ultimateId,
        element: p3Charge.element,
        targetRow: p3Charge.targetRow,
        basePower: p3Charge.basePower,
        pierceShield: p3Charge.pierceShield,
        remainingTurns: p3Charge.chargeTurns,
        totalTurns: p3Charge.chargeTurns,
        interruptKinds: [...p3Charge.interruptKinds],
        ...(p3Charge.interruptMinWeakness !== undefined
          ? { interruptMinWeakness: p3Charge.interruptMinWeakness }
          : {}),
        backlashDamageBp: p3Charge.backlashDamageBp,
        backlashWeakness: p3Charge.backlashWeakness,
        backlashVulnerable: p3Charge.backlashVulnerable,
        ...(p3Charge.applyCorrode !== undefined ? { applyCorrode: p3Charge.applyCorrode } : {}),
        ...(p3Charge.applyVulnerable !== undefined
          ? { applyVulnerable: p3Charge.applyVulnerable }
          : {}),
      },
    };
    const intents3 = buildEnemyIntents(
      enemies3,
      start.party.members[start.party.activeIndex],
      2,
      CONTENT_PACK,
      {},
      3,
      start.party.members,
      0,
      bs3,
    );
    const pf3 = computePactFactors(
      p3Boss,
      start.party,
      start.floorHostility,
      true,
      false,
      3,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
      isBossPhaseLockedForPact(bs3, p3Boss),
    );

    for (const fakeDamageDealt of [1, 100]) {
      for (const nonAdvancingEvent of [
        { type: 'fled' as const, succeeded: false, hostilityDelta: 0 },
        {
          type: 'action_ignored' as const,
          inputType: 'switch_active' as const,
          reason: 'member_already_active' as const,
        },
      ]) {
        const forged: RunState = {
          ...start,
          codex: {
            ...start.codex,
            entries: {
              ...start.codex.entries,
              corrode_moss: {
                speciesId: 'corrode_moss',
                seenCount: 1,
                pactedCount: 0,
                discoveredAffixes: [],
              },
            },
          },
          stats: { ...start.stats, damageDealt: fakeDamageDealt },
          battle: {
            ...battle,
            turn: 2,
            enemies: enemies3,
            enemyIntents: intents3,
            bossState: bs3,
            pactFactors: pf3,
          },
          lastEvents: [nonAdvancingEvent],
        };
        const storage = new MemoryStorage();
        writeHashValidSave(storage, forged);
        expect(
          loadRunSave(storage).status,
          `Forged T2 P3 skip (damageDealt=${fakeDamageDealt}, ev=${nonAdvancingEvent.type}) must be rejected`,
        ).toBe('corrupted');
      }
    }
  });

  it('#4 [P1 · Class 5]: rejects forged boss_charge_interrupted(reason=clear_adds) while escort corrode_abyss is still alive', () => {
    // Enter with echo_well (Water), switch on T1 so boss starts P1 charge on T1 end,
    // switch back to echo_well or interrupt P1 charge with Water on T2 while escort corrode_abyss is still at full HP!
    const start = enterF5AbyssFume(20001, ['seal_stele', 'echo_well', 'corrode_rust']);
    // T1: switch to echo_well (Water) -> boss starts P1 charging, escort untouched at full HP
    const t2 = step(start, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(t2.battle?.bossState?.phase).toBe(1);
    expect(t2.battle?.bossState?.charge).not.toBeNull();
    // T2: echo_well uses skill 0 (echo_ripple, Water) on boss -> genuine counter_element interrupt while escort is still alive!
    const t3 = step(t2, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(t3.battle?.enemies[1]?.hp).toBeGreaterThan(0);
    const interruptIdx = t3.lastEvents.findIndex((ev) => ev.type === 'boss_charge_interrupted');
    expect(interruptIdx).toBeGreaterThanOrEqual(0);
    // Sanity: genuine counter_element interrupt save loads 'ok'
    const legitStorage = new MemoryStorage();
    writeHashValidSave(legitStorage, t3);
    expect(loadRunSave(legitStorage).status).toBe('ok');

    // Tamper ONLY reason -> 'clear_adds' while escort corrode_abyss is still alive at full HP!
    const forged: RunState = {
      ...t3,
      lastEvents: t3.lastEvents.map((ev, idx) =>
        idx === interruptIdx && ev.type === 'boss_charge_interrupted'
          ? { ...ev, reason: 'clear_adds' as const }
          : ev,
      ),
    };
    const storage = new MemoryStorage();
    writeHashValidSave(storage, forged);
    expect(loadRunSave(storage).status).toBe('corrupted');
  });

  it('#5 [P2 · Class 5]: rejects Phase-1 boss skillIds swap to basic_strike and boss base atk/def/spd downgrade tampers', () => {
    const start = enterF5AbyssFume(20001, ['echo_well', 'seal_stele', 'corrode_rust']);
    const battle = start.battle!;
    const boss = battle.enemies[0]!;

    const tamperedCases: ReadonlyArray<{
      readonly label: string;
      readonly bossPatch: Partial<typeof boss>;
    }> = [
      { label: 'P1 skillIds -> basic_strike', bossPatch: { skillIds: ['basic_strike'] } },
      { label: 'P1 atk -> 1', bossPatch: { atk: 1 } },
      { label: 'P1 def -> 0', bossPatch: { def: 0 } },
      { label: 'P1 spd -> 1', bossPatch: { spd: 1 } },
    ];

    for (const tc of tamperedCases) {
      const forged: RunState = {
        ...start,
        battle: {
          ...battle,
          enemies: [{ ...boss, ...tc.bossPatch }, ...battle.enemies.slice(1)],
        },
      };
      const storage = new MemoryStorage();
      writeHashValidSave(storage, forged);
      expect(loadRunSave(storage).status, `Tamper "${tc.label}" must be rejected`).toBe('corrupted');
    }
  });

  it('#6 [P2 · Class 2]: no registered boss non-final phase owns a cooldown skill, and P2->P3 leaves zero orphaned boss skillCooldowns', () => {
    for (const [archId, spec] of Object.entries(BOSS_ARCHETYPE_REGISTRY)) {
      if (spec === undefined) continue;
      // Check P1 base species skills for all multi-phase bosses with phaseSkillIds overrides
      const hasAnySkillOverride = spec.phaseTransitions.some(
        (tr) => tr.phaseSkillIds !== undefined && tr.phaseSkillIds.length > 0,
      );
      if (hasAnySkillOverride) {
        for (const leadId of spec.leadSpeciesIds) {
          const sp = CONTENT_PACK.species.find((s) => s.id === leadId);
          for (const sid of sp?.skillIds ?? []) {
            const sk = SKILL_BY_ID.get(sid);
            expect(
              sk?.cost?.type,
              `${archId} P1 base skill ${sid} must not use cooldown cost when later phases swap skills`,
            ).not.toBe('cooldown');
          }
        }
      }
      // Check every non-final transition's phaseSkillIds
      for (const tr of spec.phaseTransitions) {
        if (tr.phase < spec.maxPhases && tr.phaseSkillIds !== undefined) {
          for (const sid of tr.phaseSkillIds) {
            const sk = SKILL_BY_ID.get(sid);
            expect(
              sk?.cost?.type,
              `${archId} non-final P${String(tr.phase)} skill ${sid} must not use cooldown cost`,
            ).not.toBe('cooldown');
          }
        }
      }
    }

    // Play f5_abyss_fume through P1 -> P2 (let boss act in P2!) -> P3 and confirm zero orphaned boss skillCooldowns keys!
    const rawStart = enterF5AbyssFume(
      20001,
      ['echo_tide', 'echo_chime', 'corrode_mercury'],
      ['relic_abyss_inkstone', 'relic_watch_buckler', 'relic_night_oil_lamp'],
    );
    let s: RunState = {
      ...rawStart,
      party: {
        ...rawStart.party,
        members: rawStart.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300, atk: m.atk + 10 })),
      },
    };
    const bossUid = s.battle!.bossState!.bossUid;
    let reachedP3 = false;
    for (let t = 0; t < 16 && s.phase === 'battle' && s.battle !== null; t += 1) {
      if (s.battle.bossState?.phase === 3) {
        reachedP3 = true;
        const boss = s.battle.enemies.find((e) => e.uid === bossUid)!;
        const bossOwned = new Set(boss.skillIds);
        for (const cdKey of Object.keys(s.battle.skillCooldowns)) {
          if (cdKey.startsWith(`${bossUid}:`)) {
            const sid = cdKey.slice(bossUid.length + 1);
            expect(bossOwned.has(sid), `Orphaned boss cooldown ${cdKey} leaked into P3`).toBe(true);
          }
        }
        break;
      }
      const ph = s.battle.bossState?.phase ?? 1;
      const wantIdx = ph === 1 ? 0 : ph === 2 ? 1 : 2;
      if (s.party.activeIndex !== wantIdx && s.party.members[wantIdx]!.hp > 0) {
        s = step(s, { type: 'switch_active', memberIndex: wantIdx }, CONTENT_PACK);
      } else {
        const active = s.party.members[s.party.activeIndex]!;
        const sks = active.skillIds
          .map((id, i) => ({ i, sk: SKILL_BY_ID.get(id) }))
          .filter((x) => (x.sk?.trigger ?? 'active') === 'active')
          .sort((a, b) => (b.sk?.power ?? 0) - (a.sk?.power ?? 0));
        let moved = false;
        for (const { i, sk } of sks) {
          const inp =
            sk?.target === 'enemy_active'
              ? ({ type: 'use_skill', skillIndex: i, targetIndex: 0 } as const)
              : ({ type: 'use_skill', skillIndex: i } as const);
          const cand = step(s, inp, CONTENT_PACK);
          if (!cand.lastEvents.some((ev) => ev.type === 'action_ignored')) {
            s = cand;
            moved = true;
            break;
          }
        }
        if (!moved) {
          s = step(s, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
        }
      }
    }
    expect(reachedP3).toBe(true);
  });

  it('NEW #1 [P1 · Class 1]: defeats 0-relic solo echo_tide (default & synergy) and auditor 0-relic/2-relic blind-spam trios (0%)', () => {
    expect(runBlindLKJ(['echo_tide'], 10, [], false)).toBe(0);
    expect(runBlindLKJ(['echo_tide'], 5, [], true)).toBe(0);
    expect(runBlindLKJ(['corrode_fume', 'corrode_abyss', 'ember_brazier'], 3, [], false)).toBe(0);
    expect(runBlindLKJ(['ember_locust', 'ember_brazier', 'corrode_abyss'], 3, [], false)).toBe(0);
    expect(
      runBlindLKJ(
        ['ember_brazier', 'corrode_mercury', 'corrode_rust'],
        3,
        ['relic_watch_buckler', 'relic_jade_pendant'],
        false,
      ),
    ).toBe(0);
  });

  it('NEW #2 [P1 · Class 5]: rejects valid-hash forged boss_charge_interrupted(reason=clear_adds) when escort died on an earlier turn (0 enemy unit_fainted before interrupt)', () => {
    // T1: seal_stele uses single-target seal_etch (targetIndex: 1) to kill escort corrode_abyss while boss stays P1 and begins charging at T1 end.
    // T2: switch_active to echo_well (Water) -> boss charge ticks 2 -> 1.
    // T3: echo_well hits boss with echo_ripple (Water) -> genuine counter_element interrupt with 0 enemy unit_fainted on T3!
    const rawW = enterF5AbyssFume(20001, ['seal_stele', 'echo_well', 'corrode_rust']);
    const startW: RunState = {
      ...rawW,
      party: {
        ...rawW.party,
        members: rawW.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 260, maxHp: 300, hp: 300 } : { ...m, maxHp: 300, hp: 300 },
        ),
      },
    };
    const t2W = step(startW, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(t2W.battle?.bossState?.phase).toBe(1);
    expect(t2W.battle?.enemies[1]?.hp).toBe(0);
    expect(t2W.battle?.bossState?.charge).not.toBeNull();

    const t3Switched = step(t2W, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(t3Switched.battle?.bossState?.phase).toBe(1);
    expect(t3Switched.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // T3: echo_well hits boss with echo_ripple (Water) -> counter_element interrupt, 0 enemy unit_fainted in t3W.lastEvents!
    const t3W = step(t3Switched, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const intIdx = t3W.lastEvents.findIndex((ev) => ev.type === 'boss_charge_interrupted');
    expect(intIdx).toBeGreaterThanOrEqual(0);
    expect(
      t3W.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid !== t3W.battle!.bossState!.bossUid,
      ),
    ).toBe(false);
    // Sanity: genuine counter_element save loads 'ok'
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, t3W);
    expect(loadRunSave(okStore).status).toBe('ok');

    // Tamper reason -> 'clear_adds' even though zero adds died on this turn -> MUST be rejected!
    const forged: RunState = {
      ...t3W,
      lastEvents: t3W.lastEvents.map((ev, idx) =>
        idx === intIdx && ev.type === 'boss_charge_interrupted'
          ? { ...ev, reason: 'clear_adds' as const }
          : ev,
      ),
    };
    const badStore = new MemoryStorage();
    writeHashValidSave(badStore, forged);
    expect(loadRunSave(badStore).status).toBe('corrupted');
  });

  it('NEW #3 [P1 · Class 5]: rejects valid-hash boss stat nerf via untrusted powerScaleBp=1000 and maxHp=5 bypass', () => {
    const start = enterF5AbyssFume(20001, ['echo_well', 'seal_stele', 'corrode_rust']);
    const battle = start.battle!;
    const boss = battle.enemies[0]!;
    const nerfedBoss = {
      ...boss,
      powerScaleBp: 1000,
      atk: 4,
      def: 2,
      spd: 15,
      maxHp: 5,
      hp: 5,
      shield: 0,
    };
    const enemies = [nerfedBoss, ...battle.enemies.slice(1)];
    const intents = buildEnemyIntents(
      enemies,
      start.party.members[start.party.activeIndex],
      battle.turn,
      CONTENT_PACK,
      battle.skillCooldowns,
      3,
      start.party.members,
      0,
      battle.bossState,
    );
    const pf = computePactFactors(
      nerfedBoss,
      start.party,
      start.floorHostility,
      true,
      false,
      enemies.length,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
      isBossPhaseLockedForPact(battle.bossState, nerfedBoss),
    );
    const forged: RunState = {
      ...start,
      battle: { ...battle, enemies, enemyIntents: intents, pactFactors: pf },
    };
    const storage = new MemoryStorage();
    writeHashValidSave(storage, forged);
    expect(loadRunSave(storage).status).toBe('corrupted');
  });

  it('NEW #4 [P2 · Class 3]: liveAdapter BOSS_PHASE_TRANSITION_PREVIEWS.f5_abyss_fume[2] includes summonSpeciesId corrode_moss and BossUltimateId includes abyss_fume_cataclysm', () => {
    const liveAdapterSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    const blockMatch = liveAdapterSrc.match(
      /f5_abyss_fume:\s*\{\s*2:\s*\{[\s\S]*?\},\s*3:/,
    );
    expect(blockMatch).not.toBeNull();
    expect(blockMatch![0]).toContain("summonSpeciesId: 'corrode_moss'");

    const typesSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/sim/boss/types.ts'),
      'utf8',
    );
    expect(typesSrc).toContain("'abyss_fume_cataclysm'");
    const typedUlt: BossUltimateId = 'abyss_fume_cataclysm' as BossUltimateId;
    expect(typedUlt).toBe('abyss_fume_cataclysm');
  });

  it('NEW #5 [P2 · Class 3]: prepareFloor3BossCheckpoint(null, f5_abyss_fume) stays valid across CONTENT_PACK expansions and docs/BOSSES.md documents dry-run verification', () => {
    const cp = prepareFloor3BossCheckpoint(null, 'f5_abyss_fume');
    expect(cp.seed).toBeGreaterThanOrEqual(1);
    expect(cp.dryRunTurns).toBeGreaterThanOrEqual(1);
    expect(cp.dryRunTurns).toBeLessThanOrEqual(45);
    expect(cp.dryRunInterrupted).toBe(true);
    expect(cp.dryRunMilestones.sawCharge).toBe(true);
    expect(cp.dryRunMilestones.sawInterrupt).toBe(true);
    expect(cp.dryRunMilestones.sawPhase2).toBe(true);
    expect(cp.dryRunMilestones.sawPhase3).toBe(true);
    expect(cp.dryRunMilestones.sawSummon).toBe(true);
    expect(cp.dryRunMilestones.sawElementShift).toBe(true);
    expect(cp.dryRunMilestones.sawDefeat).toBe(true);
    const docsSrc = fs.readFileSync(path.resolve(process.cwd(), 'docs/BOSSES.md'), 'utf8');
    expect(docsSrc).toContain('f5_abyss_fume');
    expect(docsSrc).toMatch(/`seed=\d+`.*?\d+\s*回合/);
  });

  it('R11b Blocker #1 [P1 · Class 1]: 0/84 species can 0-relic solo-blind f5_abyss_fume, 0% smart-target solos (ember_brazier/echo_gong/echo_cymbal/seal_gouge/seal_tile), and 0% auditor blind trios', () => {
    // All 84 species 0-relic solo blind [L->K->J] must be 0/84
    const soloWinners: string[] = [];
    for (const sp of CONTENT_PACK.species) {
      if (runBlindLKJ([sp.id], 1, [], false) > 0) {
        soloWinners.push(sp.id);
      }
    }
    expect(soloWinners).toEqual([]);

    // Smart-target solo (no switching, 0 relics) on auditor-flagged species must be 0%
    const runSmartSolo = (speciesId: string, runs: number): number => {
      let wins = 0;
      for (let i = 0; i < runs; i += 1) {
        let s = enterF5AbyssFume(20001 + i, [speciesId], [], false);
        for (let t = 0; t < 40 && s.phase === 'battle' && s.battle !== null; t += 1) {
          const b = s.battle;
          const a = s.party.members[s.party.activeIndex];
          if (a === undefined || a.hp <= 0) break;
          const living = b.enemies.flatMap((e, idx) => (e.hp > 0 ? [idx] : []));
          const cands: Array<
            | { readonly type: 'use_skill'; readonly skillIndex: number; readonly targetIndex?: number }
          > = [];
          a.skillIds.forEach((id, si) => {
            const d = SKILL_BY_ID.get(id);
            if ((d?.trigger ?? 'active') !== 'active') return;
            if (d === undefined || d.target === 'enemy_active') {
              for (const ti of living) {
                cands.push({ type: 'use_skill', skillIndex: si, targetIndex: ti });
              }
            } else {
              cands.push({ type: 'use_skill', skillIndex: si });
            }
          });
          let best = cands[0] ?? { type: 'use_skill' as const, skillIndex: 0, targetIndex: 0 };
          let bestScore = -Infinity;
          for (const cand of cands) {
            const p = step(s, cand, CONTENT_PACK);
            if (p.lastEvents.some((ev) => ev.type === 'action_ignored')) continue;
            let sc = p.phase === 'gameover' ? -10000 : p.phase !== 'battle' ? 1500 : 0;
            for (const ev of p.lastEvents) {
              if (ev.type === 'boss_charge_interrupted') sc += 2000;
              else if (ev.type === 'boss_phase_changed') sc += 600;
              else if (ev.type === 'boss_ultimate_unleashed') sc -= 1200;
            }
            const ae = p.battle?.enemies ?? [];
            for (const e of b.enemies) {
              if (e.hp <= 0) continue;
              const ne = ae.find((x) => x.uid === e.uid);
              sc += (e.hp - (ne?.hp ?? 0)) * 12 + (e.shield - (ne?.shield ?? 0)) * 10 + ((ne?.hp ?? 0) <= 0 ? 250 : 0);
            }
            sc -= Math.max(0, a.hp - (p.party.members[0]?.hp ?? 0)) * 3;
            sc += Math.max(0, (p.party.members[0]?.hp ?? 0) - a.hp) * 4;
            if (sc > bestScore) {
              bestScore = sc;
              best = cand;
            }
          }
          s = step(s, best, CONTENT_PACK);
        }
        if (s.phase === 'explore') wins += 1;
      }
      return wins;
    };
    for (const spId of ['ember_brazier', 'echo_gong', 'echo_cymbal', 'seal_gouge', 'seal_tile']) {
      expect(runSmartSolo(spId, 3), `0-relic smart solo ${spId} must fail`).toBe(0);
    }

    // Auditor-flagged blind trios (default & synergy) must be 0%
    expect(runBlindLKJ(['echo_gong', 'echo_cymbal', 'seal_gouge'], 5, [], false)).toBe(0);
    expect(runBlindLKJ(['echo_gong', 'echo_cymbal', 'seal_gouge'], 5, [], true)).toBe(0);
    const counterRelics = ['relic_abyss_inkstone', 'relic_watch_buckler', 'relic_night_oil_lamp'];
    expect(runBlindLKJ(['corrode_rust', 'corrode_salt', 'echo_tide'], 5, counterRelics, false)).toBe(0);
    expect(runBlindLKJ(['corrode_rust', 'corrode_salt', 'echo_tide'], 5, counterRelics, true)).toBe(0);
  });

  it('R11b Blocker #2 [P1 · Class 5]: rejects fabricated unit_fainted UID and zero-stat pact_resolved before clear_adds while accepting genuine add-pact clear_adds', () => {
    // Build genuine T3 counter_element interrupt with escort already dead on T1
    const rawW = enterF5AbyssFume(20001, ['seal_stele', 'echo_well', 'corrode_rust']);
    const startW: RunState = {
      ...rawW,
      party: {
        ...rawW.party,
        members: rawW.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 260, maxHp: 300, hp: 300 } : { ...m, maxHp: 300, hp: 300 },
        ),
      },
    };
    const t2W = step(startW, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    const t3Switched = step(t2W, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const t3W = step(t3Switched, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const intIdx = t3W.lastEvents.findIndex((ev) => ev.type === 'boss_charge_interrupted');
    expect(intIdx).toBeGreaterThanOrEqual(0);
    const intEv = t3W.lastEvents[intIdx]!;

    // Bypass 1: fabricated unit_fainted with nonexistent UID before clear_adds (on an otherwise valid T3 save!)
    const forgedGhostFaint: RunState = {
      ...t3W,
      lastEvents: [
        ...t3W.lastEvents.slice(0, intIdx),
        { type: 'unit_fainted', uid: 'fake_nonexistent_ghost_999', side: 'enemy' },
        { ...(intEv as Extract<typeof intEv, { type: 'boss_charge_interrupted' }>), reason: 'clear_adds' },
        ...t3W.lastEvents.slice(intIdx + 1),
      ],
    };
    const ghostStore = new MemoryStorage();
    writeHashValidSave(ghostStore, forgedGhostFaint);
    expect(loadRunSave(ghostStore).status).toBe('corrupted');

    // Bypass 2: fabricated pact_resolved with zero pact stats and bogus speciesId before clear_adds
    const forgedPactClear: RunState = {
      ...t3W,
      stats: { ...t3W.stats, pactsAttempted: 0, pactsSucceeded: 0 },
      battle: {
        ...t3W.battle!,
        pactAttempts: 0,
      },
      lastEvents: [
        ...t3W.lastEvents.slice(0, intIdx),
        {
          type: 'pact_resolved',
          speciesId: 'totally_fake_species',
          succeeded: true,
          chanceBp: 10000,
          enraged: false,
        },
        { ...(intEv as Extract<typeof intEv, { type: 'boss_charge_interrupted' }>), reason: 'clear_adds' },
        ...t3W.lastEvents.slice(intIdx + 1),
      ],
    };
    const pactStore = new MemoryStorage();
    writeHashValidSave(pactStore, forgedPactClear);
    expect(loadRunSave(pactStore).status).toBe('corrupted');

    // Positive control: genuine add-pact clear_adds (pacting escort corrode_abyss while boss is charging P1) MUST load 'ok'!
    const pactStart = enterF5AbyssFume(20001, ['echo_well', 'seal_stele']);
    const pactT2 = step(pactStart, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(pactT2.battle?.bossState?.charge).not.toBeNull();
    let genuineAddPactState: RunState | null = null;
    for (let lane = 1; lane <= 40; lane += 1) {
      const cand = step(
        {
          ...pactT2,
          rngState: [lane, lane * 3 + 1, lane * 7 + 2, lane * 11 + 3],
          floorHostility: 0,
          battle: {
            ...pactT2.battle!,
            enemies: pactT2.battle!.enemies.map((e, idx) =>
              idx === 1 ? { ...e, hp: 10, shield: 0, weakness: 5, hostility: 0 } : e,
            ),
          },
        },
        { type: 'attempt_pact', targetIndex: 1 },
        CONTENT_PACK,
      );
      if (
        cand.phase === 'battle' &&
        cand.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds')
      ) {
        genuineAddPactState = cand;
        break;
      }
    }
    expect(genuineAddPactState).not.toBeNull();
    const okPactStore = new MemoryStorage();
    writeHashValidSave(okPactStore, genuineAddPactState!);
    expect(loadRunSave(okPactStore).status).toBe('ok');
  });
});
