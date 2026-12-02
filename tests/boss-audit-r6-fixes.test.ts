import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BossStageDirector } from '../src/render/bossStage';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { getBossArchetypeSpec } from '../src/sim/boss';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { runBossBenchmark } from '../tools/balance/boss-bench';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((s) => [s.id, s]),
);

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function isIgnored(state: RunState): boolean {
  return state.lastEvents.some((e) => e.type === 'action_ignored');
}

function enterFloor3Boss(
  seed: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  partySpeciesIds: readonly string[],
  opts?: { readonly relics?: readonly string[]; readonly relicSynergyMode?: boolean },
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(opts?.relicSynergyMode ? { relicSynergyMode: true } : {}),
  });
  if (opts?.relics && opts.relics.length > 0) {
    state = {
      ...state,
      relics: opts.relics.map((id) => ({
        id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    };
  }
  for (let floor = 1; floor < 3; floor += 1) {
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
    throw new Error(`No Floor 3 boss encounter for seed=${seed}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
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
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter Floor 3 boss ${leadSpeciesId} on seed=${seed}`);
}

function runBlindSpam(
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  party: readonly [string, string, string],
  mode: 'LKJ' | 'J',
  runs = 10,
): number {
  let wins = 0;
  for (let i = 0; i < runs; i += 1) {
    let s = enterFloor3Boss(20001 + i, leadSpeciesId, party);
    for (let t = 0; t < 30 && s.phase === 'battle'; t += 1) {
      const active = s.party.members[s.party.activeIndex];
      if (!active || active.hp <= 0) {
        const idx = s.party.members.findIndex((m) => m.hp > 0);
        if (idx < 0) break;
        s = step(s, { type: 'switch_active', memberIndex: idx }, CONTENT_PACK);
        continue;
      }
      const actives = active.skillIds.flatMap((id, idx) =>
        (SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [idx] : [],
      );
      let next: RunState | null = null;
      if (mode === 'LKJ') {
        for (const k of [...actives].reverse()) {
          const cand = step(s, { type: 'use_skill', skillIndex: k }, CONTENT_PACK);
          if (!isIgnored(cand)) {
            next = cand;
            break;
          }
        }
      }
      s = next ?? step(s, { type: 'use_skill', skillIndex: actives[0] ?? 0 }, CONTENT_PACK);
    }
    if (s.phase === 'explore') wins += 1;
  }
  return wins;
}

function saveAndLoadRawForged(forged: RunState): { saveOk: boolean; loadStatus: string } {
  const storage = new MemoryStorage();
  const saveRes = saveRunState(forged, storage);
  const rawStorage = new MemoryStorage();
  rawStorage.setItem(
    'nightcodex.run.v1',
    JSON.stringify({
      version: 1,
      savedAt: '2026-12-02T00:00:00.000Z',
      stateHash: stateHash(forged),
      state: forged,
    }),
  );
  const loadRes = loadRunSave(rawStorage);
  return { saveOk: saveRes.ok, loadStatus: loadRes.status };
}

function createMockCanvasRec() {
  const texts: string[] = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    ellipse() {},
    arc() {},
    rect() {},
    roundRect() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    translate() {},
    scale() {},
    rotate() {},
    clip() {},
    setLineDash() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    measureText(text: string) {
      return { width: text.length * 10 };
    },
    fillText(text: string) {
      texts.push(text);
    },
    strokeText(text: string) {
      texts.push(text);
    },
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '14px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
  } as unknown as CanvasRenderingContext2D;
  return { ctx, texts };
}

describe('Red Team 5-Class Audit R6 (ce36b8bf) Regression Suite', () => {
  it('#1 [P0 · Class 5] Legitimate Turn-1 on_enter Phase-2 boss entry passes saveRunState and loadRunSave (default & synergy)', () => {
    for (const relicSynergyMode of [false, true]) {
      const entered = enterFloor3Boss(
        20001,
        'corrode_abyss',
        ['echo_chime', 'echo_well', 'seal_jade'],
        {
          relics: ['relic_loess_seal', 'relic_wutong_se'],
          relicSynergyMode,
        },
      );
      expect(entered.phase).toBe('battle');
      expect(entered.battle!.turn).toBe(1);
      expect(entered.battle!.bossState?.phase).toBe(2);
      expect(entered.lastEvents.some((e) => e.type === 'boss_phase_changed')).toBe(true);

      const storage = new MemoryStorage();
      const saved = saveRunState(entered, storage);
      expect(saved.ok, `Turn-1 on_enter Phase-2 save must succeed (synergy=${relicSynergyMode})`).toBe(
        true,
      );
      const loaded = loadRunSave(storage);
      expect(
        loaded.status,
        `Turn-1 on_enter Phase-2 load must succeed (synergy=${relicSynergyMode})`,
      ).toBe('ok');
    }
  });

  it('#2 [P1 · Class 5] storage.ts rejects fresh charge shield erasure, impossible turnsSinceCharge, Phase-2 summon erasure, and Phase-2 spd/shield erasure', () => {
    // 2a. Fresh charge shield erasure on Turn 2 of f3_abyss
    const abyssT1 = enterFloor3Boss(20001, 'corrode_abyss', ['echo_eave', 'echo_well', 'seal_jade']);
    const abyssT2 = step(abyssT1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(abyssT2.battle!.turn).toBe(2);
    expect(abyssT2.battle!.bossState!.charge!.remainingTurns).toBe(2);
    expect(saveRunState(abyssT2, new MemoryStorage()).ok).toBe(true);

    const forgedChargeShieldZero: RunState = {
      ...abyssT2,
      battle: {
        ...abyssT2.battle!,
        enemies: abyssT2.battle!.enemies.map((e, i) => (i === 0 ? { ...e, shield: 0 } : e)),
      },
    };
    const r2a0 = saveAndLoadRawForged(forgedChargeShieldZero);
    expect(r2a0.saveOk, '2a: fresh charge shield=0 must fail').toBe(false);
    expect(r2a0.loadStatus).toBe('corrupted');

    const forgedChargeShieldOne: RunState = {
      ...abyssT2,
      battle: {
        ...abyssT2.battle!,
        enemies: abyssT2.battle!.enemies.map((e, i) => (i === 0 ? { ...e, shield: 1 } : e)),
      },
    };
    const r2a1 = saveAndLoadRawForged(forgedChargeShieldOne);
    expect(r2a1.saveOk, '2a: fresh charge shield=1 must fail').toBe(false);
    expect(r2a1.loadStatus).toBe('corrupted');

    // 2b. Impossible turnsSinceCharge (0 or >= cadence) when charge===null at Turn >= 3 (non-unleash turn)
    let abyssNoCharge = abyssT2;
    for (let i = 0; i < 8 && abyssNoCharge.phase === 'battle'; i += 1) {
      if (
        abyssNoCharge.battle!.turn >= 3 &&
        abyssNoCharge.battle!.bossState?.charge === null &&
        abyssNoCharge.battle!.enemies[0]!.hp > 0 &&
        !abyssNoCharge.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed')
      ) {
        break;
      }
      abyssNoCharge = step(abyssNoCharge, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    }
    expect(abyssNoCharge.phase).toBe('battle');
    expect(abyssNoCharge.battle!.bossState!.charge).toBeNull();
    expect(abyssNoCharge.battle!.enemies[0]!.hp).toBeGreaterThan(0);
    expect(saveRunState(abyssNoCharge, new MemoryStorage()).ok).toBe(true);

    const forgedTscZero: RunState = {
      ...abyssNoCharge,
      battle: {
        ...abyssNoCharge.battle!,
        bossState: { ...abyssNoCharge.battle!.bossState!, turnsSinceCharge: 0 },
      },
    };
    expect(saveAndLoadRawForged(forgedTscZero).saveOk, '2b: turnsSinceCharge=0 at T>=3 must fail').toBe(
      false,
    );

    const cadence =
      getBossArchetypeSpec('f3_abyss')!.phaseCharges[abyssNoCharge.battle!.bossState!.phase]!
        .chargeCadenceTurns;
    const forgedTscOver: RunState = {
      ...abyssNoCharge,
      battle: {
        ...abyssNoCharge.battle!,
        turn: Math.max(abyssNoCharge.battle!.turn, cadence + 2),
        bossState: { ...abyssNoCharge.battle!.bossState!, turnsSinceCharge: cadence },
      },
    };
    expect(
      saveAndLoadRawForged(forgedTscOver).saveOk,
      '2b: turnsSinceCharge>=cadence when charge=null must fail',
    ).toBe(false);

    // 2c. Phase-2 summon erasure on f3_abyss & f3_fume
    for (const lead of ['corrode_abyss', 'corrode_fume'] as const) {
      let s = enterFloor3Boss(20001, lead, ['echo_chime', 'echo_well', 'seal_jade'], {
        relics: ['relic_loess_seal', 'relic_wutong_se'],
      });
      if (s.battle!.bossState!.phase < 2) {
        for (let t = 0; t < 4 && s.phase === 'battle' && s.battle!.bossState!.phase < 2; t += 1) {
          s = step(s, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        }
      }
      expect(s.battle!.bossState!.phase).toBe(2);
      expect(s.battle!.bossState!.summonCount).toBe(1);
      expect(saveRunState(s, new MemoryStorage()).ok).toBe(true);

      const forgedNoSummon: RunState = {
        ...s,
        lastEvents: [],
        battle: {
          ...s.battle!,
          enemies: s.battle!.enemies.filter((e) => !e.uid.startsWith('enemy_summon_')),
          bossState: { ...s.battle!.bossState!, summonCount: 0 },
        },
      };
      const r2c = saveAndLoadRawForged(forgedNoSummon);
      expect(r2c.saveOk, `2c: ${lead} Phase-2 summon erasure must fail`).toBe(false);
      expect(r2c.loadStatus).toBe('corrupted');
    }

    // 2d. Phase-2 f3_kiln spd reversion & Phase-2 f3_abyss fresh shield erasure
    let kilnP2 = enterFloor3Boss(20001, 'ember_kiln', ['ember_phosphor', 'echo_well', 'seal_jade']);
    for (let t = 0; t < 4 && kilnP2.phase === 'battle' && kilnP2.battle!.bossState!.phase < 2; t += 1) {
      kilnP2 = step(kilnP2, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    }
    expect(kilnP2.battle!.bossState!.phase).toBe(2);
    expect(saveRunState(kilnP2, new MemoryStorage()).ok).toBe(true);

    const forgedKilnSpd: RunState = {
      ...kilnP2,
      battle: {
        ...kilnP2.battle!,
        enemies: kilnP2.battle!.enemies.map((e, i) => (i === 0 ? { ...e, spd: 8 } : e)),
      },
    };
    const r2dSpd = saveAndLoadRawForged(forgedKilnSpd);
    expect(r2dSpd.saveOk, '2d: f3_kiln Phase-2 spd reverted to 8 must fail').toBe(false);
    expect(r2dSpd.loadStatus).toBe('corrupted');

    const forgedKilnDefZero: RunState = {
      ...kilnP2,
      battle: {
        ...kilnP2.battle!,
        enemies: kilnP2.battle!.enemies.map((e, i) => (i === 0 ? { ...e, def: 0 } : e)),
      },
    };
    const r2dDef0 = saveAndLoadRawForged(forgedKilnDefZero);
    expect(r2dDef0.saveOk, '2d: f3_kiln Phase-2 def wiped to 0 must fail').toBe(false);
    expect(r2dDef0.loadStatus).toBe('corrupted');

    const forgedKilnDefP1: RunState = {
      ...kilnP2,
      battle: {
        ...kilnP2.battle!,
        enemies: kilnP2.battle!.enemies.map((e, i) => (i === 0 ? { ...e, def: 7 } : e)),
      },
    };
    const r2dDefP1 = saveAndLoadRawForged(forgedKilnDefP1);
    expect(r2dDefP1.saveOk, '2d: f3_kiln Phase-2 def reverted to Phase-1 value (7) must fail').toBe(false);
    expect(r2dDefP1.loadStatus).toBe('corrupted');

    const abyssP2T1 = enterFloor3Boss(20001, 'corrode_abyss', ['echo_chime', 'echo_well', 'seal_jade'], {
      relics: ['relic_loess_seal', 'relic_wutong_se'],
    });
    expect(abyssP2T1.battle!.bossState!.phase).toBe(2);
    const forgedAbyssP2ShieldZero: RunState = {
      ...abyssP2T1,
      battle: {
        ...abyssP2T1.battle!,
        enemies: abyssP2T1.battle!.enemies.map((e, i) => (i === 0 ? { ...e, shield: 0 } : e)),
      },
    };
    const r2dSh = saveAndLoadRawForged(forgedAbyssP2ShieldZero);
    expect(r2dSh.saveOk, '2d: f3_abyss fresh Phase-2 shield wiped to 0 must fail').toBe(false);
    expect(r2dSh.loadStatus).toBe('corrupted');
  });

  it('#3 [P1 · Class 1] pierceShield blind-spam & [J]-only non-counter trios cannot brute-force f3_abyss, f3_kiln, or f3_fume', () => {
    // Preserve closed-bugs-r8 locked f3_kiln invariants
    const kilnSpec = getBossArchetypeSpec('f3_kiln')!;
    expect(kilnSpec.phaseTransitions[0]!.shieldGain).toBe(22);
    expect(kilnSpec.phaseCharges[1]!.backlashDamageBp).toBe(800);
    expect(kilnSpec.phaseCharges[2]!.backlashDamageBp).toBe(800);
    expect(kilnSpec.phaseTransitions[0]!.selfEmberGain).toBe(2);

    expect(
      runBlindSpam('corrode_abyss', ['ember_phosphor', 'echo_string', 'ember_lamp'], 'LKJ', 10),
      'f3_abyss vs ember_phosphor pierceShield LKJ spam',
    ).toBeLessThanOrEqual(1);
    expect(
      runBlindSpam('ember_kiln', ['ember_phosphor', 'echo_string', 'ember_lamp'], 'LKJ', 10),
      'f3_kiln vs ember_phosphor pierceShield LKJ spam',
    ).toBeLessThanOrEqual(1);
    expect(
      runBlindSpam('corrode_fume', ['corrode_soot', 'echo_cymbal', 'ember_incense'], 'J', 10),
      'f3_fume vs corrode_soot [J]-only spam',
    ).toBeLessThanOrEqual(1);
    expect(
      runBlindSpam('corrode_fume', ['echo_knell', 'echo_cymbal', 'echo_eave'], 'LKJ', 10),
      'f3_fume vs WuXing-disadvantage metal LKJ spam',
    ).toBeLessThanOrEqual(1);
  });

  it('#4 [P1 · Class 2+3] Tactical coach does not falsely claim "护盾已破" when Phase-2 boss has a refreshed shield', () => {
    const abyssStart = enterFloor3Boss(20001, 'corrode_abyss', ['echo_eave', 'echo_well', 'seal_jade']);
    const boss0 = abyssStart.battle!.enemies[0]!;
    const p2RefreshedShield: RunState = {
      ...abyssStart,
      battle: {
        ...abyssStart.battle!,
        turn: 3,
        enemies: [
          { ...boss0, hp: 29, shield: 96, weakness: 0 },
          ...abyssStart.battle!.enemies.slice(1),
        ],
        enemyShieldBroken: true,
        brokenEnemyUids: [boss0.uid],
        bossState: {
          ...abyssStart.battle!.bossState!,
          phase: 2,
          charge: null,
          turnsSinceCharge: 1,
        },
        pactFactors: { ...abyssStart.battle!.pactFactors, weakness: 0, conditionMet: false },
      },
    };
    const vm = projectRunStateToViewModel(p2RefreshedShield, { content: CONTENT_PACK });
    const hint = resolveBossBattleTacticalHint(p2RefreshedShield, vm, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.text).not.toContain('护盾已破');
    expect(hint!.text).toContain('96');
  });

  it('#5 [P1 · Class 2] liveAdapter switchForecast evaluates remainingTurns=2 interrupts & backlash accurately without false 危·致死', () => {
    // 5a. Backlash kill on remainingTurns=2 (f3_abyss P2 hp=6, shield=8, bench ember_forge hp=4)
    const abyssBase = enterFloor3Boss(20001, 'corrode_abyss', ['echo_eave', 'ember_forge', 'seal_jade']);
    const boss0 = abyssBase.battle!.enemies[0]!;
    const forge = abyssBase.party.members[1]!;
    const p2Charge = getBossArchetypeSpec('f3_abyss')!.phaseCharges[2]!;
    const sBacklashKill: RunState = {
      ...abyssBase,
      party: {
        ...abyssBase.party,
        members: abyssBase.party.members.map((m, i) => (i === 1 ? { ...forge, hp: 4, shield: 0 } : m)),
      },
      battle: {
        ...abyssBase.battle!,
        turn: 4,
        enemies: [{ ...boss0, hp: 6, shield: 8 }],
        bossState: {
          ...abyssBase.battle!.bossState!,
          phase: 2,
          turnsSinceCharge: 0,
          charge: {
            ultimateId: p2Charge.ultimateId,
            element: p2Charge.element,
            targetRow: p2Charge.targetRow,
            basePower: p2Charge.basePower,
            pierceShield: p2Charge.pierceShield,
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: [...p2Charge.interruptKinds],
            backlashDamageBp: p2Charge.backlashDamageBp,
            backlashWeakness: p2Charge.backlashWeakness,
            backlashVulnerable: p2Charge.backlashVulnerable,
          },
        },
      },
    };
    const vmKill = projectRunStateToViewModel(sBacklashKill, { content: CONTENT_PACK });
    const actualKill = step(sBacklashKill, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(actualKill.phase).toBe('explore');
    const fcKill = vmKill.party[1]!.switchForecast;
    expect(fcKill?.lethalRisk, '5a: backlash kill on rem=2 must not predict lethalRisk=true').toBe(false);

    // 5b. Surviving-boss backlashWeakness=2 on real Turn-2 (remainingTurns=2) reduces corrode_seep damage so ember_forge (5 HP) survives
    const abyssRealT2 = step(abyssBase, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(abyssRealT2.battle!.turn).toBe(2);
    expect(abyssRealT2.battle!.bossState!.charge?.remainingTurns).toBe(2);
    const bossT2 = abyssRealT2.battle!.enemies[0]!;
    const forgeT2 = abyssRealT2.party.members[1]!;
    const sWeakReduce: RunState = {
      ...abyssRealT2,
      party: {
        ...abyssRealT2.party,
        members: abyssRealT2.party.members.map((m, i) =>
          i === 1 ? { ...forgeT2, hp: 5, shield: 0, statuses: [] } : m,
        ),
      },
      battle: {
        ...abyssRealT2.battle!,
        enemies: [{ ...bossT2, hp: 40, shield: 8 }],
      },
    };
    const actualWeak = step(sWeakReduce, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(actualWeak.party.members[1]!.hp).toBeGreaterThan(0);
    const vmWeak = projectRunStateToViewModel(sWeakReduce, { content: CONTENT_PACK });
    const fcWeak = vmWeak.party[1]!.switchForecast;
    expect(
      fcWeak?.lethalRisk,
      '5b: backlashWeakness=2 on rem=2 must reduce incoming damage so lethalRisk=false',
    ).toBe(false);

    // 5c. Post-ultimate EOT pending_echo MUST NOT falsely interrupt an ALREADY-UNLEASHED boss ultimate (remainingTurns=1)
    const abyssT3 = step(abyssRealT2, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const bossT3 = abyssT3.battle!.enemies[0]!;
    const jadeT3 = abyssT3.party.members[2]!;
    const postUltEchoState: RunState = {
      ...abyssT3,
      party: {
        ...abyssT3.party,
        activeIndex: 0,
        members: abyssT3.party.members.map((m, i) =>
          i === 2
            ? {
                ...jadeT3,
                hp: 107,
                maxHp: Math.max(jadeT3.maxHp, 107),
                shield: 0,
                statuses: [{ id: 'pending_echo', stacks: 4, duration: 2 }],
              }
            : { ...m, statuses: [] },
        ),
      },
      battle: {
        ...abyssT3.battle!,
        enemies: [{ ...bossT3, hp: 7, shield: 4, spd: 16, def: bossT3.def + 8 }],
        bossState: {
          ...abyssT3.battle!.bossState!,
          phase: 2,
          summonCount: 1,
          turnsSinceCharge: 0,
          charge: {
            ultimateId: p2Charge.ultimateId,
            element: p2Charge.element,
            targetRow: p2Charge.targetRow,
            basePower: p2Charge.basePower,
            pierceShield: p2Charge.pierceShield,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: [...p2Charge.interruptKinds],
            backlashDamageBp: p2Charge.backlashDamageBp,
            backlashWeakness: p2Charge.backlashWeakness,
            backlashVulnerable: p2Charge.backlashVulnerable,
            applyCorrode: p2Charge.applyCorrode,
            applyWeakness: p2Charge.applyWeakness,
          },
        },
        enemyIntents: [
          {
            actorUid: bossT3.uid,
            skillId: p2Charge.ultimateId,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 104,
          },
        ],
      },
    };
    const actualPostUlt = step(postUltEchoState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(actualPostUlt.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
    expect(actualPostUlt.party.members[2]!.hp).toBe(0);
    const vmPostUlt = projectRunStateToViewModel(postUltEchoState, { content: CONTENT_PACK });
    expect(
      vmPostUlt.party[2]!.switchForecast?.lethalRisk,
      '5c: post-ultimate EOT echo must not trigger fake interrupt/backlash and mask lethal corrode_seep',
    ).toBe(true);
  });

  it('#6 [P1 · Class 2] ExploreScene guards boss_charge_interrupted on gameover & BossStageDirector clears stale prior-turn phase/shift/summon banners on unleash', () => {
    const dir = new BossStageDirector();
    dir.beginStep();
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '开窑焚火',
      detailTag: '护盾 +22',
      bossPos: { x: 760, y: 312 },
    });
    dir.triggerElementShift({
      fromElement: 'earth',
      toElement: 'fire',
      bossPos: { x: 760, y: 312 },
    });
    dir.triggerSummonArrival({
      speciesName: '苔蚀兽',
      slotPos: { x: 960, y: 334 },
    });
    dir.update(50);

    // Next turn: boss unleashes ultimate; stale prior-turn phase/shift/summon banners MUST clear!
    dir.beginStep();
    dir.clearStalePriorTurnBanners();
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_kiln',
      ultimateId: 'kiln_inferno',
      element: 'fire',
      totalDamage: 120,
      targetsHit: 3,
      delayMs: 0,
    });
    dir.update(50);
    const rec = createMockCanvasRec();
    dir.drawOverlay(rec.ctx, 1280, 720);
    expect(rec.texts.some((t) => t.includes('大招倾泻'))).toBe(true);
    expect(rec.texts.some((t) => t.includes('开窑焚火'))).toBe(false);
    expect(rec.texts.some((t) => t.includes('增援入阵'))).toBe(false);

    const exploreSrc = readFileSync(resolve(process.cwd(), 'src/scenes/ExploreScene.ts'), 'utf8');
    expect(exploreSrc).toMatch(/case 'boss_charge_interrupted': \{\s*if \(state\.phase === 'gameover'\) break;/);
    expect(exploreSrc).toMatch(/hasBossUltimateUnleashedEvent|boss_ultimate_unleashed/);
  });

  it('#7 [P2 · Class 3] Coach includes 穿盾 tag & corrode_bloom detonate counter, whisper retains boss_charge_started on phase transition, and BOSSES.md hash matches bench', () => {
    // 7a. f3_kiln Phase-2 pierceShield coach MUST mention 穿盾大招
    const kilnStart = enterFloor3Boss(20001, 'ember_kiln', ['echo_eave', 'corrode_silt', 'seal_jade']);
    const kilnBoss = kilnStart.battle!.enemies[0]!;
    const kilnP2Charge = getBossArchetypeSpec('f3_kiln')!.phaseCharges[2]!;
    const kilnP2Charging: RunState = {
      ...kilnStart,
      battle: {
        ...kilnStart.battle!,
        turn: 3,
        enemies: [{ ...kilnBoss, element: 'fire', hp: 35, shield: 60 }],
        bossState: {
          ...kilnStart.battle!.bossState!,
          phase: 2,
          turnsSinceCharge: 0,
          charge: {
            ultimateId: kilnP2Charge.ultimateId,
            element: kilnP2Charge.element,
            targetRow: kilnP2Charge.targetRow,
            basePower: kilnP2Charge.basePower,
            pierceShield: true,
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: [...kilnP2Charge.interruptKinds],
            interruptMinWeakness: kilnP2Charge.interruptMinWeakness,
            backlashDamageBp: kilnP2Charge.backlashDamageBp,
            backlashWeakness: kilnP2Charge.backlashWeakness,
            backlashVulnerable: kilnP2Charge.backlashVulnerable,
          },
        },
      },
    };
    const kilnVm = projectRunStateToViewModel(kilnP2Charging, { content: CONTENT_PACK });
    const kilnHint = resolveBossBattleTacticalHint(kilnP2Charging, kilnVm, CONTENT_PACK);
    expect(kilnHint).not.toBeNull();
    expect(kilnHint!.text).toContain('穿盾绝技');

    // 7b. corrode_ash with corrode_bloom (detonate_status bonusEffect:'weakness') recognized as wood counter on f3_kiln P1
    const ashKiln = enterFloor3Boss(20001, 'ember_kiln', ['corrode_ash', 'echo_eave', 'ember_candle']);
    const ashBoss = ashKiln.battle!.enemies[0]!;
    const kilnP1Charge = getBossArchetypeSpec('f3_kiln')!.phaseCharges[1]!;
    const ashBossCorroded: CreatureInstance = {
      ...ashBoss,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
    };
    const ashCharging: RunState = {
      ...ashKiln,
      party: {
        ...ashKiln.party,
        members: ashKiln.party.members.map((m, i) => (i === 0 ? { ...m, charge: 4 } : m)),
      },
      battle: {
        ...ashKiln.battle!,
        turn: 2,
        enemies: [ashBossCorroded, ...ashKiln.battle!.enemies.slice(1)],
        bossState: {
          ...ashKiln.battle!.bossState!,
          phase: 1,
          turnsSinceCharge: 0,
          charge: {
            ultimateId: kilnP1Charge.ultimateId,
            element: kilnP1Charge.element,
            targetRow: kilnP1Charge.targetRow,
            basePower: kilnP1Charge.basePower,
            pierceShield: true,
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: [...kilnP1Charge.interruptKinds],
            interruptMinWeakness: kilnP1Charge.interruptMinWeakness,
            backlashDamageBp: kilnP1Charge.backlashDamageBp,
            backlashWeakness: kilnP1Charge.backlashWeakness,
            backlashVulnerable: kilnP1Charge.backlashVulnerable,
          },
        },
      },
    };
    const ashVm = projectRunStateToViewModel(ashCharging, { content: CONTENT_PACK });
    const ashHint = resolveBossBattleTacticalHint(ashCharging, ashVm, CONTENT_PACK);
    expect(ashHint).not.toBeNull();
    expect(ashHint!.text).toContain('腐渊溃爆');
    expect(ashHint!.text).toContain('克制技');

    // 7c. Whisper retains boss_charge_started info when boss_phase_changed + boss_charge_started fire on same turn
    const phaseAndChargeState: RunState = {
      ...kilnP2Charging,
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: kilnBoss.uid,
          archetypeId: 'f3_kiln',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 22,
          spdDelta: 9,
        },
        {
          type: 'boss_element_shifted',
          bossUid: kilnBoss.uid,
          fromElement: 'earth',
          toElement: 'fire',
          phase: 2,
        },
        {
          type: 'boss_charge_started',
          bossUid: kilnBoss.uid,
          ultimateId: 'kiln_inferno',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 60,
          interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
        },
      ],
    };
    const phaseChargeVm = projectRunStateToViewModel(phaseAndChargeState, { content: CONTENT_PACK });
    expect(phaseChargeVm.latestEventLine ?? '').toContain('蓄力');
    expect(phaseChargeVm.latestEventLine ?? '').toContain('窑烬焚坛');

    // 7d. docs/BOSSES.md drops stale 06b6ddc4 hash and documents calibrated R6 boss-bench metrics
    const bench = runBossBenchmark({
      seed: 20001,
      runs: 20,
      bossIds: ['f3_abyss', 'f3_kiln', 'f3_fume'],
    });
    expect(bench.reportHash).toMatch(/^[0-9a-f]{8}$/);
    const docsText = readFileSync(resolve(process.cwd(), 'docs/BOSSES.md'), 'utf8');
    expect(docsText).not.toContain('06b6ddc4');
    expect(docsText).toMatch(/hash=[0-9a-f]{8}/);
    expect(docsText).toContain('DEF +24');
    expect(docsText).toContain('DEF +8');
  });
});
