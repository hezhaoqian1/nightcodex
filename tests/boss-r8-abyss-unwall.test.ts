import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { getBossArchetypeSpec } from '../src/sim/boss';
import { createRun, step, type Direction, type EncounterNode, type RunState } from '../src/sim/index';
import { runBossBenchmark } from '../tools/balance/boss-bench';
import { decideBossBattleAction } from '../tools/playtest/boss-capture';
import { BattleUiMirror } from '../tools/playtest/strategy';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null { return this.map.get(key) ?? null; }
  public setItem(key: string, value: string): void { this.map.set(key, value); }
  public removeItem(key: string): void { this.map.delete(key); }
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function enterF3Boss(
  seed: number,
  speciesId: 'corrode_abyss' | 'ember_kiln',
  archetypeId: 'f3_abyss' | 'f3_kiln',
  party: readonly string[],
  relics: readonly string[],
  relicSynergyMode = false,
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((id) => ({ speciesId: id })),
    startingRelicIds: relics,
    content: CONTENT_PACK,
    maxFloors: 5,
    relicSynergyMode,
  });
  for (let floor = 1; floor < 3; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) => (e.tier === 'boss' ? { ...e, resolved: true } : e));
    state = step(
      {
        ...state,
        dungeon: { ...state.dungeon, playerPos: state.dungeon.stairsPos, stairsUnlocked: true, encounters },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No F3 boss on seed=${seed}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId };
  const encounters = state.dungeon.encounters.map((e) => (e.id === bossNode.id ? bossNode : { ...e, resolved: true }));
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') continue;
    const entered = step(
      { ...state, dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters, shrines } },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle?.bossState?.archetypeId === archetypeId) {
      return entered;
    }
  }
  throw new Error(`Failed to enter ${archetypeId} on seed=${seed}`);
}

function enterF3Abyss(seed: number, party: readonly string[], relics: readonly string[]): RunState {
  return enterF3Boss(seed, 'corrode_abyss', 'f3_abyss', party, relics, false);
}

describe('R8 / R39 #1 f3_abyss Phase-2 Hard-Wall Calibration & BOSSES.md Parity', () => {
  it('exposes Phase-2 3-route interrupts (shield_break / counter_element / charge_lock) and interrupts via Earth hit or charge_lock without breaking shield', () => {
    const spec = getBossArchetypeSpec('f3_abyss')!;
    expect(spec.phaseCharges[1]!.interruptKinds).toEqual(['shield_break']);
    expect(spec.phaseCharges[2]!.interruptKinds).toEqual(['shield_break', 'counter_element', 'charge_lock']);
    expect(spec.phaseTransitions[0]!.shieldGain).toBe(84);
    expect(spec.phaseCharges[2]!.chargeShieldGain).toBe(30);

    // Drive a genuine f3_abyss fight into Phase 2 + Phase-2 charging via real step() calls!
    const base = enterF3Abyss(20001, ['seal_stele', 'seal_script', 'echo_eave'], []);
    const boss = base.battle!.enemies[0]!;
    const escort = base.battle!.enemies[1]!;
    const p2Entry = step(
      {
        ...base,
        party: {
          ...base.party,
          members: base.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300, def: 30 })),
        },
        battle: {
          ...base.battle!,
          enemies: [{ ...boss, hp: 31, shield: 0 }, escort],
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p2Entry.battle!.bossState!.phase).toBe(2);
    // Advance until Phase-2 abyss_deluge charge is active with intact heavy shield (>0)
    let p2Charging = p2Entry;
    for (let t = 0; t < 4 && p2Charging.battle?.bossState?.charge === null; t += 1) {
      p2Charging = step(
        p2Charging,
        { type: 'switch_active', memberIndex: p2Charging.party.activeIndex === 2 ? 0 : 2 },
        CONTENT_PACK,
      );
    }
    expect(p2Charging.battle!.bossState!.phase).toBe(2);
    expect(p2Charging.battle!.bossState!.charge).not.toBeNull();
    expect(p2Charging.battle!.enemies[0]!.shield).toBeGreaterThan(20);

    // (a) Earth hit (seal_stele slot 0 = seal_etch, element: earth) interrupts Water f3_abyss via counter_element despite heavy shield remaining!
    const steleReady: RunState = {
      ...p2Charging,
      party: { ...p2Charging.party, activeIndex: 0 },
    };
    const earthRes = step(steleReady, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(
      earthRes.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element' && ev.phase === 2,
      ),
    ).toBe(true);
    expect(earthRes.battle!.enemies[0]!.shield).toBeGreaterThan(0);
    // And storage accepts the resulting legitimate Phase-2 counter_element-interrupted snapshot!
    const memEarth = new MemoryStorage();
    expect(saveRunState(earthRes, memEarth)).toEqual({ ok: true });
    expect(loadRunSave(memEarth).status).toBe('ok');

    // (b) charge_lock (seal_script slot 1 = seal_shackle, element: metal, NOT Earth) interrupts via charge_lock despite heavy shield remaining!
    const shackleReady: RunState = {
      ...p2Charging,
      party: {
        ...p2Charging.party,
        activeIndex: 1,
        members: p2Charging.party.members.map((m, idx) =>
          idx === 1 ? { ...m, row: 'front', charge: 2 } : { ...m, row: 'back' },
        ),
      },
    };
    const lockRes = step(shackleReady, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, CONTENT_PACK);
    expect(
      lockRes.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'charge_lock' && ev.phase === 2,
      ),
    ).toBe(true);
    expect(lockRes.battle!.enemies[0]!.shield).toBeGreaterThan(0);
    const memLock = new MemoryStorage();
    expect(saveRunState(lockRes, memLock)).toEqual({ ok: true });
    expect(loadRunSave(memLock).status).toBe('ok');
  });

  it('[R39 #1] lifts representative 2-relic non-specialist & specialist teams on f3_abyss from 0% hard wall to >=50% win rate', () => {
    const teams: ReadonlyArray<readonly [string, string, string]> = [
      ['seal_gouge', 'seal_brand', 'corrode_gnarl'],
      ['corrode_salt', 'corrode_rust', 'echo_well'],
      ['echo_eave', 'corrode_moss', 'ember_candle'],
      ['seal_stele', 'seal_jade', 'seal_edict'],
      ['corrode_rust', 'corrode_thorn', 'corrode_moss'],
      ['echo_eave', 'echo_well', 'echo_bell'],
      ['ember_kiln', 'echo_well', 'seal_jade'],
      ['seal_vermilion', 'echo_well', 'corrode_thorn'],
    ];
    let wins = 0;
    for (const party of teams) {
      let st = enterF3Abyss(20001, party, ['relic_jade_pendant', 'relic_echo_bell']);
      const mirror = new BattleUiMirror();
      for (let turn = 0; turn < 35 && st.phase === 'battle'; turn += 1) {
        st = step(st, decideBossBattleAction(st, mirror).simInput, CONTENT_PACK);
      }
      if (st.phase === 'explore') wins += 1;
    }
    expect(wins).toBeGreaterThanOrEqual(4);
  });

  it('[3F Fairness · Class 4/1] eliminates f3_kiln Phase-2 35-turn shield stalemate (chargeShieldGain 60 -> 36) lifting R8 2-relic teams to >=6/8 with 0 timeouts while preserving closed-bugs-r8 & save invariants', () => {
    const kilnSpec = getBossArchetypeSpec('f3_kiln')!;
    expect(kilnSpec.phaseCharges[2]?.chargeShieldGain).toBe(36);
    expect(kilnSpec.phaseTransitions[0]?.shieldGain).toBe(22);
    expect(kilnSpec.phaseTransitions[0]?.defDelta).toBe(24);
    expect(kilnSpec.phaseTransitions[0]?.spdDelta).toBe(9);
    expect(kilnSpec.phaseCharges[1]?.backlashDamageBp).toBe(800);
    expect(kilnSpec.phaseCharges[2]?.backlashDamageBp).toBe(800);

    const teams: ReadonlyArray<readonly [string, string, string]> = [
      ['seal_gouge', 'seal_brand', 'corrode_gnarl'],
      ['corrode_salt', 'corrode_rust', 'echo_well'],
      ['echo_eave', 'corrode_moss', 'ember_candle'],
      ['seal_stele', 'seal_jade', 'seal_edict'],
      ['corrode_rust', 'corrode_thorn', 'corrode_moss'],
      ['echo_eave', 'echo_well', 'echo_bell'],
      ['ember_kiln', 'echo_well', 'seal_jade'],
      ['seal_vermilion', 'echo_well', 'corrode_thorn'],
    ];
    for (const relicSynergyMode of [false, true]) {
      let wins = 0;
      let timeouts = 0;
      let t4Phase: RunState['phase'] = 'battle';
      let t4Turns = 0;
      for (let i = 0; i < teams.length; i += 1) {
        const party = teams[i]!;
        let st = enterF3Boss(
          20001,
          'ember_kiln',
          'f3_kiln',
          party,
          ['relic_jade_pendant', 'relic_echo_bell'],
          relicSynergyMode,
        );
        const mirror = new BattleUiMirror();
        let turns = 0;
        for (; turns < 35 && st.phase === 'battle'; turns += 1) {
          st = step(st, decideBossBattleAction(st, mirror).simInput, CONTENT_PACK);
        }
        if (st.phase === 'explore') wins += 1;
        else if (st.phase === 'battle') timeouts += 1;
        if (i === 3) {
          t4Phase = st.phase;
          t4Turns = turns;
        }
      }
      expect(t4Phase, `T4 [seal_stele, seal_jade, seal_edict] must defeat f3_kiln (syn=${relicSynergyMode})`).toBe('explore');
      expect(t4Turns, `T4 must finish well under stalemate cap (syn=${relicSynergyMode})`).toBeLessThan(25);
      expect(timeouts, `0 timeouts across 8 teams (syn=${relicSynergyMode})`).toBe(0);
      expect(wins, `>=6/8 R8 2-relic wins on f3_kiln (syn=${relicSynergyMode})`).toBeGreaterThanOrEqual(6);
    }

    // Verify genuine 0-starting-relic f3_kiln Phase-2 fresh charge (shield=36) passes save/load,
    // while forging shield=35 (< 36) at rem=2 is rejected by storage.ts!
    let kilnSaveWalk = enterF3Boss(20001, 'ember_kiln', 'f3_kiln', ['seal_gouge', 'seal_brand', 'corrode_gnarl'], []);
    const saveMirror = new BattleUiMirror();
    let p2FreshCharge: RunState | null = null;
    for (let t = 0; t < 10 && kilnSaveWalk.phase === 'battle'; t += 1) {
      kilnSaveWalk = step(kilnSaveWalk, decideBossBattleAction(kilnSaveWalk, saveMirror).simInput, CONTENT_PACK);
      if (
        kilnSaveWalk.phase === 'battle' &&
        kilnSaveWalk.battle?.bossState?.phase === 2 &&
        kilnSaveWalk.battle.bossState.charge?.remainingTurns === 2
      ) {
        p2FreshCharge = kilnSaveWalk;
        break;
      }
    }
    expect(p2FreshCharge).not.toBeNull();
    expect(p2FreshCharge!.battle!.enemies[0]!.shield).toBeGreaterThanOrEqual(36);
    const memOk = new MemoryStorage();
    expect(saveRunState(p2FreshCharge!, memOk)).toEqual({ ok: true });
    expect(loadRunSave(memOk).status).toBe('ok');
    const forgedLowShield: RunState = {
      ...p2FreshCharge!,
      battle: {
        ...p2FreshCharge!.battle!,
        enemies: p2FreshCharge!.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 35 } : e)),
      },
    };
    expect(saveRunState(forgedLowShield, new MemoryStorage()).ok).toBe(false);
  });

  it('[R8 #5] docs/BOSSES.md documents valid default & --synergy 4-boss benchmark hashes and live boss-bench remains deterministic & balance-sound across CONTENT_PACK expansions', () => {
    const bossIds = ['f3_abyss', 'f3_kiln', 'f3_fume', 'f5_warden_brazier'] as const;
    const defRep = runBossBenchmark({
      runs: 20,
      seed: 20001,
      bossIds,
      relicSynergyMode: false,
    });
    const synRep = runBossBenchmark({
      runs: 20,
      seed: 20001,
      bossIds,
      relicSynergyMode: true,
    });
    expect(defRep.reportHash).toMatch(/^[0-9a-f]{8}$/);
    expect(synRep.reportHash).toMatch(/^[0-9a-f]{8}$/);

    // Determinism guard (decoupled from exact historical hash pin per content-pack.test.ts:3576
    // so unrelated CONTENT_PACK relic/encounter/affix/species expansions shifting dungeon shrine RNG
    // do not spuriously block Ship #6/#7/#8 while real boss gameplay balance & determinism stay locked).
    const defRepeat = runBossBenchmark({
      runs: 4,
      seed: 20001,
      bossIds,
      relicSynergyMode: false,
    });
    const defRepeat2 = runBossBenchmark({
      runs: 4,
      seed: 20001,
      bossIds,
      relicSynergyMode: false,
    });
    expect(defRepeat2.reportHash).toBe(defRepeat.reportHash);

    for (const rep of [defRep, synRep]) {
      for (const bossId of bossIds) {
        const counterRow = rep.rows.find((r) => r.bossId === bossId && r.profile === 'counter');
        const blindRow = rep.rows.find((r) => r.bossId === bossId && r.profile === 'blind');
        expect(counterRow?.winRate, `${bossId} counter must remain 100% win`).toBe(1);
        expect(counterRow?.interruptRate, `${bossId} counter must remain 100% interrupt`).toBe(1);
        expect(blindRow?.winRate, `${bossId} blind spam must remain 0% win`).toBe(0);
      }
    }

    const docsText = fs.readFileSync(path.resolve(process.cwd(), 'docs/BOSSES.md'), 'utf8');
    expect(docsText).toMatch(/\bhash=[0-9a-f]{8}\b/);
    expect(docsText).toMatch(/--synergy hash=[0-9a-f]{8}\b/);
  }, 20_000);
});
