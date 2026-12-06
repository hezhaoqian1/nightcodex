import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BossStageDirector,
  drawBossHudBar,
  formatInterruptInstruction,
  type BossStageHudView,
} from '../src/render/bossStage';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { buildEnemyIntents, computePactFactors } from '../src/sim/battle/combat';
import {
  evaluateBossChargeInterrupt,
  getNextBossPhaseThresholdHp,
} from '../src/sim/boss/mechanics';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type Element,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { BOSS_CASES, runBossBenchmark } from '../tools/balance/boss-bench';
import fs from 'node:fs';
import path from 'node:path';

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

const COUNTER_OF: Readonly<Record<Element, Element>> = {
  fire: 'water',
  water: 'earth',
  wood: 'metal',
  metal: 'fire',
  earth: 'wood',
};

function enterBoss(
  seed: number,
  floor: 3 | 5,
  speciesId: string,
  party: readonly string[],
  relics: readonly string[] = [],
  relicSynergyMode = false,
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((id) => ({ speciesId: id })),
    startingRelicIds: relics,
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
  });
  for (let f = 1; f < floor; f += 1) {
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
    throw new Error(`No boss encounter on F${String(floor)} seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId };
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
  throw new Error(`Could not enter F${String(floor)} ${speciesId}`);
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

interface PaintedBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly text: string;
}

interface GeometryRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: Array<{ readonly text: string; readonly x: number; readonly y: number }>;
  readonly boxes: PaintedBox[];
  readonly strokes: string[];
}

function createGeometryRecorder(): GeometryRecorder {
  const texts: Array<{ readonly text: string; readonly x: number; readonly y: number }> = [];
  const boxes: PaintedBox[] = [];
  const strokes: string[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stack: Array<{ tx: number; ty: number; sx: number; sy: number }> = [];
  let pathPts: Array<{ x: number; y: number }> = [];
  let lastBoxPts: Array<{ x: number; y: number }> | null = null;
  let currentStroke = '';

  const toWorld = (x: number, y: number): { x: number; y: number } => ({
    x: tx + x * sx,
    y: ty + y * sy,
  });

  const ctx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save: (): void => {
      stack.push({ tx, ty, sx, sy });
    },
    restore: (): void => {
      const top = stack.pop();
      if (top !== undefined) {
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
      }
    },
    translate: (x: number, y: number): void => {
      tx += x * sx;
      ty += y * sy;
    },
    scale: (x: number, y: number): void => {
      sx *= x;
      sy *= y;
    },
    rotate: (): void => {},
    setLineDash: (): void => {},
    beginPath: (): void => {
      pathPts = [];
    },
    moveTo: (x: number, y: number): void => {
      pathPts.push(toWorld(x, y));
    },
    lineTo: (x: number, y: number): void => {
      pathPts.push(toWorld(x, y));
    },
    closePath: (): void => {},
    arc: (): void => {},
    ellipse: (): void => {},
    bezierCurveTo: (): void => {},
    quadraticCurveTo: (): void => {},
    rect: (): void => {},
    fillRect: (): void => {},
    strokeRect: (): void => {},
    fill: (): void => {
      if (pathPts.length >= 6) {
        lastBoxPts = [...pathPts];
      }
    },
    stroke: (): void => {
      currentStroke = String((ctx as { strokeStyle: unknown }).strokeStyle);
      strokes.push(currentStroke);
    },
    fillText: (text: string, x: number, y: number): void => {
      const p = toWorld(x, y);
      texts.push({ text, x: p.x, y: p.y });
      if (lastBoxPts !== null && lastBoxPts.length >= 6) {
        let x1 = Number.POSITIVE_INFINITY;
        let y1 = Number.POSITIVE_INFINITY;
        let x2 = Number.NEGATIVE_INFINITY;
        let y2 = Number.NEGATIVE_INFINITY;
        for (const pt of lastBoxPts) {
          if (pt.x < x1) x1 = pt.x;
          if (pt.y < y1) y1 = pt.y;
          if (pt.x > x2) x2 = pt.x;
          if (pt.y > y2) y2 = pt.y;
        }
        boxes.push({ x1, y1, x2, y2, text });
        lastBoxPts = null;
      }
    },
    strokeText: (): void => {},
    measureText: (t: string): { width: number } => ({ width: t.length * 10 }),
  } as unknown as CanvasRenderingContext2D;

  return { ctx, texts, boxes, strokes };
}

function rectsOverlap(a: PaintedBox, b: PaintedBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function withConsistentBattleMeta(state: RunState): RunState {
  if (state.battle === null) return state;
  const enemies = state.battle.enemies;
  const pactTarget = enemies.find((e) => e.hp > 0) ?? enemies[0];
  const nextBattle = {
    ...state.battle,
    enemyIntents: buildEnemyIntents(
      enemies,
      state.party.members[state.party.activeIndex],
      state.battle.turn,
      CONTENT_PACK,
      state.battle.skillCooldowns,
      3,
      state.party.members,
      state.party.activeIndex,
      state.battle.bossState,
    ),
    ...(pactTarget !== undefined
      ? {
          pactTargetUid: pactTarget.uid,
          pactFactors: computePactFactors(
            pactTarget,
            state.party,
            state.floorHostility,
            state.battle.isBoss,
            state.battle.enemyShieldBroken,
            enemies.length,
            CONTENT_PACK,
            state.battle.enemyAdvantageHits,
            0,
            state.relics.map((r) => r.id),
            {},
            state.battle.bossState !== undefined &&
              state.battle.bossState.bossUid === pactTarget.uid &&
              state.battle.bossState.phase < state.battle.bossState.maxPhases,
          ),
        }
      : {}),
  };
  return { ...state, battle: nextBattle };
}

describe('R12 Adversarial 5-Class Audit Fixes (Findings #1-#5, liveAdapter EOT, & R65-2)', () => {
  it('Finding #1 [P1 · Class 5]: rejects hash-valid forged boss_charge_interrupted across all 5 interrupt reasons AND impossible same-turn interrupt/unleash + charge_started on chargeCadenceTurns >= 2', () => {
    // 1A. Forged shield_break with intact boss shield (enemyShieldBroken === false) on f3_abyss
    let abyss = enterBoss(101, 3, 'corrode_abyss', ['seal_stele', 'corrode_moss', 'ember_candle']);
    abyss = step(abyss, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    abyss = step(abyss, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(abyss.battle!.bossState?.charge?.remainingTurns).toBe(1);
    const abyssBoss = abyss.battle!.enemies[0]!;
    expect(abyssBoss.shield).toBeGreaterThan(0);

    const forgedShieldBreak = withConsistentBattleMeta({
      ...abyss,
      battle: {
        ...abyss.battle!,
        enemies: abyss.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: Math.max(1, e.hp - 5) } : e)),
        bossState: { ...abyss.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: abyssBoss.uid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 5,
          weaknessApplied: 0,
          vulnerableApplied: 2,
          phase: 1,
        },
      ],
    });
    const st1 = new MemoryStorage();
    writeHashValidSave(st1, forgedShieldBreak);
    expect(loadRunSave(st1).status, '1A forged shield_break').toBe('corrupted');

    // 1B. Forged counter_element with 0 advantage hits & zero Water units on f5_abyss_fume
    let fume = enterBoss(101, 5, 'corrode_fume', ['echo_eave', 'corrode_moss', 'ember_candle']);
    fume = step(fume, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    fume = step(fume, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    const fumeBoss = fume.battle!.enemies[0]!;
    const fumeEscort = fume.battle!.enemies[1]!;

    const forgedCounterEl = withConsistentBattleMeta({
      ...fume,
      battle: {
        ...fume.battle!,
        enemies: fume.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e)),
        bossState: { ...fume.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: fumeBoss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'counter_element',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 2,
          phase: 1,
        },
      ],
    });
    const st2 = new MemoryStorage();
    writeHashValidSave(st2, forgedCounterEl);
    expect(loadRunSave(st2).status, '1B forged counter_element').toBe('corrupted');

    // 1C. Forged min_weakness (weakness === 0) & forged charge_lock (0 stacks) on f3_kiln
    let kiln = enterBoss(101, 3, 'ember_kiln', ['seal_stele', 'corrode_moss', 'ember_candle']);
    kiln = step(kiln, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    kiln = step(kiln, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    const kilnBoss = kiln.battle!.enemies[0]!;
    expect(kilnBoss.weakness).toBe(0);

    for (const reason of ['min_weakness', 'charge_lock'] as const) {
      const forgedKiln = withConsistentBattleMeta({
        ...kiln,
        battle: {
          ...kiln.battle!,
          enemies: kiln.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e)),
          bossState: { ...kiln.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
        },
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: kilnBoss.uid,
            ultimateId: 'kiln_inferno',
            reason,
            selfDamage: 4,
            weaknessApplied: 0,
            vulnerableApplied: 2,
            phase: 1,
          },
        ],
      });
      const stK = new MemoryStorage();
      writeHashValidSave(stK, forgedKiln);
      expect(loadRunSave(stK).status, `1C forged ${reason} must be rejected`).toBe('corrupted');
    }

    // 1D. Forged clear_adds bypass #1: naked unit_fainted replaying dead escort UID with stats.damageDealt === 0 & no attack/status_damage
    const forgedNakedFaint = withConsistentBattleMeta({
      ...fume,
      battle: {
        ...fume.battle!,
        enemies: fume.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : { ...e, hp: 0, shield: 0 },
        ),
        bossState: { ...fume.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        { type: 'unit_fainted', uid: fumeEscort.uid, side: 'enemy' },
        {
          type: 'boss_charge_interrupted',
          bossUid: fumeBoss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'clear_adds',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 2,
          phase: 1,
        },
      ],
    });
    const st3 = new MemoryStorage();
    writeHashValidSave(st3, forgedNakedFaint);
    expect(loadRunSave(st3).status, '1D forged naked unit_fainted').toBe('corrupted');

    // 1E. Forged clear_adds bypass #2: naked pact_resolved without pact_attempted / codex.pactedCount
    const forgedNakedPact = withConsistentBattleMeta({
      ...fume,
      stats: { ...fume.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      battle: {
        ...fume.battle!,
        pactAttempts: 1,
        enemies: fume.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : { ...e, hp: 0, shield: 0 },
        ),
        bossState: { ...fume.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: fumeEscort.speciesId,
          succeeded: true,
          chanceBp: 5000,
          enraged: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: fumeBoss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'clear_adds',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 2,
          phase: 1,
        },
      ],
    });
    const st4 = new MemoryStorage();
    writeHashValidSave(st4, forgedNakedPact);
    expect(loadRunSave(st4).status, '1E forged naked pact_resolved').toBe('corrupted');

    // 1F. Impossible same-turn interrupt + boss_charge_started on f3_abyss P1 (chargeCadenceTurns === 3 >= 2)
    const impossibleRestart = withConsistentBattleMeta({
      ...abyss,
      battle: {
        ...abyss.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [abyssBoss.uid],
        enemies: abyss.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: Math.max(1, e.hp - 5) } : e)),
        bossState: {
          ...abyss.battle!.bossState!,
          turnsSinceCharge: 0,
          charge: { ...abyss.battle!.bossState!.charge!, remainingTurns: 2 },
        },
      },
      lastEvents: [
        { type: 'shield_broken', targetUid: abyssBoss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: abyssBoss.uid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 5,
          weaknessApplied: 0,
          vulnerableApplied: 2,
          phase: 1,
        },
        {
          type: 'boss_charge_started',
          bossUid: abyssBoss.uid,
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          shieldGained: 46,
          interruptKinds: ['shield_break'],
        },
      ],
    });
    const st5 = new MemoryStorage();
    writeHashValidSave(st5, impossibleRestart);
    expect(loadRunSave(st5).status, '1F impossible same-turn restart on cadence >= 2').toBe('corrupted');

    // 1G. [R68-4] Contradictory clear_adds pact_resolved { succeeded: true, enraged: true } rejected even with pact_attempted + codex
    const prevEscortEntry = fume.codex.entries[fumeEscort.speciesId] ?? {
      speciesId: fumeEscort.speciesId,
      seenCount: 1,
      pactedCount: 0,
      discoveredAffixes: [],
    };
    const forgedEnragedPact = withConsistentBattleMeta({
      ...fume,
      stats: { ...fume.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      codex: {
        ...fume.codex,
        entries: {
          ...fume.codex.entries,
          [fumeEscort.speciesId]: { ...prevEscortEntry, pactedCount: prevEscortEntry.pactedCount + 1 },
        },
      },
      battle: {
        ...fume.battle!,
        pactAttempts: 1,
        enemies: fume.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : { ...e, hp: 0, shield: 0 },
        ),
        bossState: { ...fume.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        { type: 'pact_attempted', targetUid: fumeEscort.uid, speciesId: fumeEscort.speciesId, chanceBp: 5000 },
        {
          type: 'pact_resolved',
          speciesId: fumeEscort.speciesId,
          succeeded: true,
          chanceBp: 5000,
          enraged: true,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: fumeBoss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'clear_adds',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 2,
          phase: 1,
        },
      ],
    });
    const st6 = new MemoryStorage();
    writeHashValidSave(st6, forgedEnragedPact);
    expect(loadRunSave(st6).status, '1G [R68-4] forged enraged pact_resolved').toBe('corrupted');

    // 1H. Genuine f5_abyss_fume P2->P3 chargeOnEnter same-turn interrupt -> phase_changed(3) -> charge_started loads 'ok',
    //     while forged same-turn P3 interrupt -> charge_started WITHOUT intervening boss_phase_changed(toPhase: 3) is rejected
    const p3Start = enterBoss(20001, 5, 'corrode_fume', ['echo_tide', 'echo_chime', 'corrode_mercury']);
    let liveState = p3Start;
    let p3EnterState: RunState | null = null;
    for (let guard = 0; guard < 24 && liveState.phase === 'battle' && liveState.battle !== null; guard++) {
      const bs = liveState.battle.bossState;
      const evs = liveState.lastEvents;
      if (
        bs?.phase === 3 &&
        bs.charge !== null &&
        evs.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 3) &&
        evs.some((e) => e.type === 'boss_charge_started')
      ) {
        p3EnterState = liveState;
        break;
      }
      const bossEl = liveState.battle.enemies[0]?.element;
      const wantIdx = bossEl === 'fire' ? 0 : bossEl === 'water' ? 1 : 2;
      if (liveState.party.activeIndex !== wantIdx && liveState.party.members[wantIdx]!.hp > 0) {
        liveState = step(liveState, { type: 'switch_active', memberIndex: wantIdx }, CONTENT_PACK);
      } else {
        const active = liveState.party.members[liveState.party.activeIndex]!;
        let bestIdx = 0;
        let bestPower = -1;
        for (let i = 0; i < active.skillIds.length; i++) {
          const sid = active.skillIds[i]!;
          if ((liveState.battle.skillCooldowns[`${active.uid}:${sid}`] ?? 0) > 0) continue;
          const sk = SKILL_BY_ID.get(sid);
          const affordable =
            sk !== undefined &&
            sk.trigger === 'active' &&
            (sk.cost.type === 'none' ||
              sk.cost.type === 'cooldown' ||
              (sk.cost.type === 'charge' && active.charge >= sk.cost.amount) ||
              (sk.cost.type === 'hp_pct' && active.hp > 1));
          const pwr = affordable && sk.power > 0 ? sk.power : -1;
          if (pwr > bestPower) {
            bestPower = pwr;
            bestIdx = i;
          }
        }
        liveState = step(liveState, { type: 'use_skill', skillIndex: bestIdx, targetIndex: 0 }, CONTENT_PACK);
      }
    }
    expect(p3EnterState, 'must reach genuine f5_abyss_fume P3 chargeOnEnter turn').not.toBeNull();
    const st7 = new MemoryStorage();
    writeHashValidSave(st7, p3EnterState!);
    expect(loadRunSave(st7).status, '1H genuine P3 chargeOnEnter round-trip').toBe('ok');

    const p3Boss = p3EnterState!.battle!.enemies[0]!;
    const forgedP3Restart = withConsistentBattleMeta({
      ...p3EnterState!,
      battle: {
        ...p3EnterState!.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [p3Boss.uid],
        enemies: p3EnterState!.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e)),
        bossState: {
          ...p3EnterState!.battle!.bossState!,
          turnsSinceCharge: 0,
          charge: { ...p3EnterState!.battle!.bossState!.charge!, remainingTurns: 2 },
        },
      },
      lastEvents: [
        { type: 'shield_broken', targetUid: p3Boss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: p3Boss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'shield_break',
          selfDamage: 4,
          weaknessApplied: 2,
          vulnerableApplied: 0,
          phase: 3,
        },
        {
          type: 'boss_charge_started',
          bossUid: p3Boss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          element: 'wood',
          remainingTurns: 2,
          shieldGained: 68,
          interruptKinds: ['counter_element', 'shield_break'],
        },
      ],
    });
    const st8 = new MemoryStorage();
    writeHashValidSave(st8, forgedP3Restart);
    expect(loadRunSave(st8).status, '1H forged P3 same-turn restart without phase_changed').toBe('corrupted');
  });

  it('Finding #2 [P1 · Class 3]: interrupt card avoids summon badge (0px overlap), honors BOSS_HUD_SAFE_TOP_Y=192 even during 1.12x pop-in, and offsets cleanly from unleash', () => {
    for (const [vw, vh] of [
      [1280, 720],
      [1024, 640],
    ] as const) {
      // 2A. Simultaneous interrupt + summon at back-row slot[0] (exact f3_fume / f5_abyss_fume clear_adds + P1->P2 moment)
      const dir = new BossStageDirector();
      dir.beginStep();
      const bossPos = { x: Math.round(vw * 0.61), y: Math.round(vh * 0.44) };
      const summonPos = { x: Math.round(vw * 0.755), y: Math.round(vh * 0.464) };
      dir.triggerChargeInterrupt({
        ultimateName: '双瘴狙渊',
        selfDamage: 4,
        vulnerableApplied: 2,
        bossPos,
      });
      dir.triggerSummonArrival({ speciesName: '苔蚀兽', slotPos: summonPos });
      dir.update(1); // Peak 1.12x pop-in!
      const rec = createGeometryRecorder();
      dir.drawOverlay(rec.ctx, vw, vh);

      const intBox = rec.boxes.find((b) => b.text.includes('打断成功'));
      const sumBox = rec.boxes.find((b) => b.text.includes('增援入阵'));
      expect(intBox, `interrupt card must draw at ${vw}x${vh}`).toBeDefined();
      expect(sumBox, `summon badge must draw at ${vw}x${vh}`).toBeDefined();
      // Peak 1.12x pop-in top MUST clear BOSS_HUD_SAFE_TOP_Y = 192!
      expect(intBox!.y1, `interrupt peak pop-in top at ${vw}x${vh}`).toBeGreaterThanOrEqual(192);
      // Summon badge MUST stay >= 192 AND NEVER overlap interrupt card!
      expect(sumBox!.y1, `summon badge top at ${vw}x${vh}`).toBeGreaterThanOrEqual(192);
      expect(
        rectsOverlap(intBox!, sumBox!),
        `interrupt ${JSON.stringify(intBox)} must NOT bury summon ${JSON.stringify(sumBox)} at ${vw}x${vh}`,
      ).toBe(false);

      // 2B. Simultaneous interrupt + unleash (same stepGen) must NEVER collide!
      const dir2 = new BossStageDirector();
      dir2.beginStep();
      dir2.triggerChargeInterrupt({
        ultimateName: '冥渊覆潮',
        selfDamage: 8,
        vulnerableApplied: 2,
        bossPos,
      });
      dir2.triggerUltimateUnleashed({
        archetypeId: 'f5_abyss_fume',
        ultimateId: 'abyss_fume_cataclysm',
        ultimateName: '冥渊覆潮',
        element: 'water',
        totalDamage: 64,
        targetsHit: 3,
      });
      dir2.update(160);
      const rec2 = createGeometryRecorder();
      dir2.drawOverlay(rec2.ctx, vw, vh);
      const intBox2 = rec2.boxes.find((b) => b.text.includes('打断成功'));
      const unlBox2 = rec2.boxes.find((b) => b.text.includes('绝技倾泻'));
      expect(intBox2).toBeDefined();
      expect(unlBox2).toBeDefined();
      expect(intBox2!.y1).toBeGreaterThanOrEqual(192);
      expect(unlBox2!.y1).toBeGreaterThanOrEqual(192);
      expect(
        rectsOverlap(intBox2!, unlBox2!),
        `interrupt ${JSON.stringify(intBox2)} and unleash ${JSON.stringify(unlBox2)} must NOT collide at ${vw}x${vh}`,
      ).toBe(false);
    }
  });

  it('Finding #3 [P1 · Class 2]: new-turn boss_charge_interrupted clears stale prior-turn unleash/phase/elemShift/summon banners & pending delayed shake/flash (both BossStageDirector and ExploreScene)', () => {
    // 3A. BossStageDirector: Turn N unleash (with delayMs: 360) -> Turn N+1 beginStep() + triggerChargeInterrupt()
    const dir = new BossStageDirector();
    dir.beginStep();
    dir.triggerUltimateUnleashed({
      archetypeId: 'f5_abyss_fume',
      ultimateId: 'abyss_fume_cataclysm',
      ultimateName: '冥渊覆潮',
      element: 'water',
      totalDamage: 80,
      targetsHit: 3,
      delayMs: 360,
    });
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '水瘴涌渊',
      detailTag: '护盾 +28',
    });
    dir.update(120); // Still inside unleash delayMs & phase lifetime!

    // Turn N+1 interrupts cleanly: stale Turn N unleash & phase MUST be cleared immediately (including pending delayed shake!)
    dir.beginStep();
    dir.triggerChargeInterrupt({
      ultimateName: '冥渊覆潮',
      selfDamage: 8,
      vulnerableApplied: 2,
      bossPos: { x: 780, y: 316 },
    });
    dir.update(300); // Advances past original 360ms unleash delayMs
    const rec = createGeometryRecorder();
    dir.drawOverlay(rec.ctx, 1280, 720);
    expect(rec.texts.some((t) => t.text.includes('打断成功'))).toBe(true);
    expect(rec.texts.some((t) => t.text.includes('绝技倾泻'))).toBe(false);
    expect(rec.texts.some((t) => t.text.includes('水瘴涌渊'))).toBe(false);

    // 3B. ExploreScene.ts gates clearStalePriorTurnBanners() on boss_charge_interrupted too!
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const clearBlockIdx = sceneSrc.indexOf('this.bossStageDirector.clearStalePriorTurnBanners()');
    expect(clearBlockIdx).toBeGreaterThan(-1);
    const surrounding = sceneSrc.slice(Math.max(0, clearBlockIdx - 500), clearBlockIdx + 120);
    expect(surrounding).toContain('boss_charge_interrupted');
  });

  it('Findings #4 & #5 [P1 · Class 4 & P2 · Class 1]: f5_abyss_fume P2 shield_break route is genuinely winnable for non-Earth strippers (chargeShieldGain=52, cadence=2), 17/17 Earth win, while 2-unit ember_kiln+ember_lamp pierceShield blind spam is shut down', () => {
    const spec = BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume!;
    expect(spec.phaseThresholdsBp).toEqual([7000, 4500]);
    expect(spec.phaseCharges[2]?.chargeShieldGain).toBe(52);
    expect(spec.phaseCharges[2]?.chargeCadenceTurns).toBe(2);
    expect(spec.phaseCharges[2]?.firstChargeTurn).toBeUndefined();
    expect(spec.phaseCharges[2]?.backlashVulnerable).toBe(0);
    expect(spec.phaseTransitions[0]?.shieldGain).toBe(40);
    expect(spec.phaseTransitions[1]?.defDelta).toBe(18);
    expect(spec.phaseTransitions[1]?.chargeOnEnter).toBe(true);
    expect(spec.phaseCharges[3]?.chargeShieldGain).toBe(68);
    expect(spec.phaseCharges[3]?.chargeCadenceTurns).toBe(2);
    expect(spec.phaseCharges[3]?.backlashDamageBp).toBe(750);
    expect(spec.phaseCharges[3]?.backlashVulnerable).toBe(0);

    // Finding #5: 2-unit ember_kiln + ember_lamp + 2 generic defense relics blind LKJ MUST lose!
    const runBlind = (party: readonly string[], relics: readonly string[], syn: boolean): boolean => {
      let s = enterBoss(20001, 5, 'corrode_fume', party, relics, syn);
      for (let t = 0; t < 35 && s.phase === 'battle'; t += 1) {
        const act = s.party.members[s.party.activeIndex]!;
        let moved = false;
        for (const k of [2, 1, 0]) {
          if (k >= act.skillIds.length) continue;
          const nxt = step(s, { type: 'use_skill', skillIndex: k, targetIndex: 0 }, CONTENT_PACK);
          if (!nxt.lastEvents.some((e) => e.type === 'action_ignored')) {
            s = nxt;
            moved = true;
            break;
          }
        }
        if (!moved) s = step(s, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      }
      return s.phase === 'explore' || s.phase === 'victory';
    };
    expect(
      runBlind(['ember_kiln', 'ember_lamp'], ['relic_watch_buckler', 'relic_jade_pendant'], true),
    ).toBe(false);
    expect(runBlind(['echo_gong', 'echo_cymbal', 'seal_gouge'], [], false)).toBe(false);

    // Finding #4: Real non-Earth shield-stripper teams win via P2 shield_break!
    const isSkillLegal = (unit: RunState['party']['members'][number], sk: SkillDef | undefined, battle: NonNullable<RunState['battle']>): boolean => {
      if (!sk || sk.trigger !== 'active') return false;
      if ((battle.skillCooldowns?.[`${unit.uid}:${sk.id}`] ?? 0) > 0) return false;
      if (sk.cost?.type === 'charge' && unit.charge < (sk.cost.amount ?? 1)) return false;
      if (sk.cost?.type === 'hp_pct') {
        const c = Math.max(1, Math.floor((unit.maxHp * (sk.cost.amount ?? 0)) / 10000));
        if (unit.hp <= c) return false;
      }
      if (sk.cost?.type === 'stacks') {
        const holder = sk.cost.from === 'self' ? unit : battle.enemies[0];
        const st = holder?.statuses.find((x) => x.id === sk.cost?.statusId)?.stacks ?? 0;
        if (st < (sk.cost.amount ?? 1)) return false;
      }
      return true;
    };

    let stripWins = 0;
    for (const stripper of ['corrode_thorn', 'seal_jade', 'ember_brazier', 'ember_locust', 'corrode_niter']) {
      let s = enterBoss(
        20001,
        5,
        'corrode_fume',
        ['echo_tide', stripper, 'corrode_mercury'],
        ['relic_abyss_inkstone', 'relic_watch_buckler', 'relic_night_oil_lamp'],
        true,
      );
      let sawP2ShieldBreak = false;
      for (let t = 0; t < 30 && s.phase === 'battle'; t += 1) {
        const b = s.battle!;
        const boss = b.enemies[0]!;
        const actIdx = s.party.activeIndex;
        const act = s.party.members[actIdx]!;
        const livingAdds = b.enemies.map((e, i) => ({ e, i })).filter((x) => x.i > 0 && x.e.hp > 0);
        const charge = b.bossState?.charge;
        const bossAlive = boss.hp > 0;
        const phase = b.bossState?.phase ?? 1;
        const desiredIdx = bossAlive ? Math.min(phase - 1, s.party.members.length - 1) : actIdx;

        let imm: RunState | null = null;
        if (bossAlive && charge) {
          for (let i = 0; i < act.skillIds.length; i += 1) {
            const sk = SKILL_BY_ID.get(act.skillIds[i]!);
            if (!isSkillLegal(act, sk, b)) continue;
            const nxt = step(s, { type: 'use_skill', skillIndex: i, targetIndex: 0 }, CONTENT_PACK);
            if (!nxt.lastEvents.some((e) => e.type === 'action_ignored') && nxt.lastEvents.some((e) => e.type === 'boss_charge_interrupted')) {
              imm = nxt;
              break;
            }
          }
        }
        if (imm !== null) {
          if (imm.lastEvents.some((e) => e.type === 'boss_charge_interrupted' && e.phase === 2 && e.reason === 'shield_break')) {
            sawP2ShieldBreak = true;
          }
          s = imm;
          continue;
        }
        if (bossAlive && desiredIdx !== actIdx && s.party.members[desiredIdx]!.hp > 0) {
          const wantEl = COUNTER_OF[charge ? charge.element : boss.element];
          const hasEl = s.party.members[desiredIdx]!.skillIds.some((id) => SKILL_BY_ID.get(id)?.element === wantEl);
          if (!charge || charge.remainingTurns >= 2 || hasEl) {
            s = step(s, { type: 'switch_active', memberIndex: desiredIdx }, CONTENT_PACK);
            continue;
          }
        }
        let best: { sc: number; nxt: RunState } | null = null;
        const tIdx = bossAlive ? 0 : (livingAdds[0]?.i ?? 0);
        for (let i = 0; i < act.skillIds.length; i += 1) {
          const sk = SKILL_BY_ID.get(act.skillIds[i]!);
          if (!isSkillLegal(act, sk, b)) continue;
          const nxt = step(s, { type: 'use_skill', skillIndex: i, targetIndex: tIdx }, CONTENT_PACK);
          if (nxt.lastEvents.some((e) => e.type === 'action_ignored')) continue;
          let sc = nxt.phase !== 'battle' ? (nxt.phase === 'gameover' ? -100000 : 100000) : 0;
          if (nxt.lastEvents.some((e) => e.type === 'boss_charge_interrupted')) sc += 8000;
          if (nxt.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed')) sc -= 6000;
          if (nxt.battle) {
            sc += (boss.hp - nxt.battle.enemies[0]!.hp) * 60 + (boss.shield - nxt.battle.enemies[0]!.shield) * 50;
          }
          if (!best || sc > best.sc) best = { sc, nxt };
        }
        s = best ? best.nxt : step(s, { type: 'use_skill', skillIndex: 0, targetIndex: tIdx }, CONTENT_PACK);
        if (s.lastEvents.some((e) => e.type === 'boss_charge_interrupted' && e.phase === 2 && e.reason === 'shield_break')) {
          sawP2ShieldBreak = true;
        }
      }
      if (s.phase === 'explore' || s.phase === 'victory') {
        expect(sawP2ShieldBreak, `${stripper} should trigger real P2 shield_break interrupt`).toBe(true);
        stripWins += 1;
      }
    }
    expect(stripWins).toBeGreaterThanOrEqual(4);

    // Earth breadth: >=16/17 Earth species win under boss-bench 1-ply counter AI (up from 8/17), and ember_kiln also wins cleanly under tactical P3 Metal switching (17/17)!
    const bossCase = BOSS_CASES.find((c) => c.id === 'f5_abyss_fume')!;
    const origParty = bossCase.counterParty;
    try {
      const earthSpecies = CONTENT_PACK.species.filter((sp) => sp.element === 'earth').map((s) => s.id);
      let earthBenchWins = 0;
      for (const eId of earthSpecies) {
        (bossCase as { counterParty: readonly [string, string, string] }).counterParty = [
          'echo_tide',
          eId,
          'corrode_mercury',
        ];
        const r = runBossBenchmark({ bossIds: ['f5_abyss_fume'], profiles: ['counter'], runs: 1, seed: 20001 }).rows[0]!;
        if (r.winRate === 1) earthBenchWins += 1;
      }
      expect(earthBenchWins).toBeGreaterThanOrEqual(earthSpecies.length - 1);
    } finally {
      (bossCase as { counterParty: readonly [string, string, string] }).counterParty = origParty;
    }

    // Verify ember_kiln completes the 17/17 Earth roster cleanly when switching to corrode_mercury in P3.
    let kilnState = enterBoss(
      20001,
      5,
      'corrode_fume',
      ['echo_tide', 'ember_kiln', 'corrode_mercury'],
      ['relic_abyss_inkstone', 'relic_watch_buckler', 'relic_night_oil_lamp'],
      false,
    );
    for (let t = 0; t < 25 && kilnState.phase === 'battle'; t += 1) {
      const b = kilnState.battle!;
      const boss = b.enemies[0]!;
      const actIdx = kilnState.party.activeIndex;
      const act = kilnState.party.members[actIdx]!;
      if (act.hp <= 0) {
        const nextAlive = kilnState.party.members.findIndex((m) => m.hp > 0);
        if (nextAlive < 0) break;
        kilnState = step(kilnState, { type: 'switch_active', memberIndex: nextAlive }, CONTENT_PACK);
        continue;
      }
      const livingAdds = b.enemies.map((e, i) => ({ e, i })).filter((x) => x.i > 0 && x.e.hp > 0);
      const charge = b.bossState?.charge;
      const bossAlive = boss.hp > 0;
      const phase = b.bossState?.phase ?? 1;
      const desiredIdx = bossAlive ? Math.min(phase - 1, kilnState.party.members.length - 1) : actIdx;
      let imm: RunState | null = null;
      if (bossAlive && charge) {
        for (let i = 0; i < act.skillIds.length; i += 1) {
          const sk = SKILL_BY_ID.get(act.skillIds[i]!);
          if (!isSkillLegal(act, sk, b)) continue;
          const nxt = step(kilnState, { type: 'use_skill', skillIndex: i, targetIndex: 0 }, CONTENT_PACK);
          if (!nxt.lastEvents.some((e) => e.type === 'action_ignored') && nxt.lastEvents.some((e) => e.type === 'boss_charge_interrupted')) {
            imm = nxt;
            break;
          }
        }
      }
      if (imm !== null) {
        kilnState = imm;
        continue;
      }
      if (bossAlive && desiredIdx !== actIdx && kilnState.party.members[desiredIdx]!.hp > 0) {
        const wantEl = COUNTER_OF[charge ? charge.element : boss.element];
        const hasEl = kilnState.party.members[desiredIdx]!.skillIds.some((id) => SKILL_BY_ID.get(id)?.element === wantEl);
        if (!charge || charge.remainingTurns >= 2 || hasEl) {
          kilnState = step(kilnState, { type: 'switch_active', memberIndex: desiredIdx }, CONTENT_PACK);
          continue;
        }
      }
      const tIdx = bossAlive ? 0 : (livingAdds[0]?.i ?? 0);
      let best: { sc: number; nxt: RunState } | null = null;
      for (let i = 0; i < act.skillIds.length; i += 1) {
        const sk = SKILL_BY_ID.get(act.skillIds[i]!);
        if (!isSkillLegal(act, sk, b)) continue;
        const nxt = step(kilnState, { type: 'use_skill', skillIndex: i, targetIndex: tIdx }, CONTENT_PACK);
        if (nxt.lastEvents.some((e) => e.type === 'action_ignored')) continue;
        let sc = nxt.phase !== 'battle' ? (nxt.phase === 'gameover' ? -100000 : 100000) : 0;
        if (nxt.lastEvents.some((e) => e.type === 'boss_charge_interrupted')) sc += 8000;
        if (nxt.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed')) sc -= 6000;
        if (nxt.battle) sc += (boss.hp - nxt.battle.enemies[0]!.hp) * 60 + (boss.shield - nxt.battle.enemies[0]!.shield) * 50;
        if (!best || sc > best.sc) best = { sc, nxt };
      }
      kilnState = best ? best.nxt : step(kilnState, { type: 'use_skill', skillIndex: 0, targetIndex: tIdx }, CONTENT_PACK);
    }
    expect(kilnState.phase === 'explore' || kilnState.phase === 'victory').toBe(true);
  });

  it('Minor Observation [P2 · Class 2/3]: liveAdapter switchForecast refreshes boss phaseSkillIds after enemy EOT corrode pushes f5_abyss_fume P1->P2 (dropping P1 corrode_seep passive)', () => {
    const start = enterBoss(20001, 5, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_rust']);
    const boss0 = start.battle!.enemies[0]!;
    // Stage P1 boss right above P2 threshold (hp = threshold + 1, shield 0, corrode 2 -> 6 EOT dot crosses P1->P2!)
    // Use high boss atk (50) and seal_stele def: 0 so P1 corrode_seep (if erroneously simulated!) deals obvious >0 damage!
    const p2Thresh = Math.max(1, Math.floor((boss0.maxHp * start.battle!.bossState!.phaseThresholdsBp[0]!) / 10000));
    const stagedMembers = start.party.members.map((m) => ({
      ...m,
      hp: 200,
      maxHp: 200,
      def: 0,
      shield: 0,
      statuses: [],
    }));
    const stagedEnemies = start.battle!.enemies.map((e, i) =>
      i === 0
        ? {
            ...e,
            hp: p2Thresh + 1,
            atk: 50,
            shield: 0,
            statuses: [{ id: 'corrode' as const, stacks: 2, duration: 2 }],
          }
        : { ...e, hp: 0, shield: 0 },
    );
    const staged: RunState = {
      ...start,
      party: {
        ...start.party,
        members: stagedMembers,
      },
      battle: {
        ...start.battle!,
        enemies: stagedEnemies,
        enemyIntents: buildEnemyIntents(
          stagedEnemies,
          stagedMembers[0]!,
          start.battle!.turn,
          CONTENT_PACK,
          start.battle!.skillCooldowns,
          3,
          stagedMembers,
          0,
          start.battle!.bossState,
        ),
      },
    };
    const vm = projectRunStateToViewModel(staged, { content: CONTENT_PACK });
    const actual = step(staged, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(actual.battle!.bossState?.phase).toBe(2);
    // Real step() switched P1 -> P2 on enemy EOT corrode BEFORE enemy on_turn_end, so P1's corrode_seep did NOT fire!
    expect(
      actual.lastEvents.some((e) => e.type === 'attack_resolved' && e.skillId === 'corrode_seep'),
    ).toBe(false);
    const actualLoss = 200 - actual.party.members[1]!.hp;
    expect(vm.party[1]!.switchForecast!.estimatedNetDamage).toBe(actualLoss);
  });

  it('@mon-core [R65-2][P1]: bossStage guards ELEMENT_COLORS / ELEMENT_LABELS / WAVE_FILLS with own-property lookup so prototype keys (constructor/toString/__proto__) and unknown elements never throw or render native function text', () => {
    const rec = createGeometryRecorder();
    for (const badEl of ['constructor', 'toString', '__proto__', 'void'] as unknown as Element[]) {
      const hudView: BossStageHudView = {
        archetypeId: 'f5_abyss_fume',
        bossName: '瘴蚀兽',
        bossTitle: '双瘴渊主',
        clan: 'corrode',
        element: badEl,
        phase: 2,
        maxPhases: 3,
        phaseTitle: '水瘴涌渊',
        phaseThresholdsBp: [7000, 4500],
        hp: 40,
        maxHp: 59,
        shield: 28,
        weakness: 1,
        effectiveHostility: 20,
        enrageStacks: 0,
        intentSummary: '蓄力中',
        charge: {
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '冥渊覆潮',
          element: badEl,
          targetRow: 'all',
          pierceShield: false,
          remainingTurns: 2,
          interruptLabel: '土行命中 / 击破护盾',
          targetSummary: '全阵',
          estimatedPower: 480,
        },
      };
      expect(() => drawBossHudBar(rec.ctx, hudView, 0.5, false, 1280)).not.toThrow();

      const dir = new BossStageDirector();
      dir.beginStep();
      expect(() =>
        dir.triggerElementShift({
          fromElement: badEl,
          toElement: badEl,
          bossPos: { x: 780, y: 316 },
        }),
      ).not.toThrow();
      expect(() =>
        dir.triggerUltimateUnleashed({
          archetypeId: 'f5_abyss_fume',
          ultimateId: 'abyss_fume_cataclysm',
          element: badEl,
          totalDamage: 60,
          targetsHit: 3,
        }),
      ).not.toThrow();
      dir.update(120);
      expect(() => dir.drawOverlay(rec.ctx, 1280, 720)).not.toThrow();
    }

    for (const t of rec.texts) {
      expect(t.text).not.toContain('function ');
      expect(t.text).not.toContain('[native code]');
    }
    for (const st of rec.strokes) {
      expect(st).not.toContain('function ');
      expect(st).not.toContain('[native code]');
    }
  });

  it('@mon-core [R71-5][P1]: getNextBossPhaseThresholdHp and evaluateBossChargeInterrupt guard null/non-array phaseThresholdsBp and interruptKinds without throwing', () => {
    let start = enterBoss(20001, 5, 'corrode_fume', ['echo_tide', 'seal_stele', 'corrode_mercury']);
    start = step(start, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const boss = start.battle!.enemies[0]!;
    const bossState = start.battle!.bossState!;
    expect(bossState.charge).not.toBeNull();

    for (const badArr of [null, undefined, 'bad', 42, {}] as unknown[]) {
      const malformedThresholdState = {
        ...bossState,
        phaseThresholdsBp: badArr as unknown as readonly number[],
      };
      expect(() => getNextBossPhaseThresholdHp(boss, malformedThresholdState)).not.toThrow();
      expect(getNextBossPhaseThresholdHp(boss, malformedThresholdState)).toBeNull();

      const malformedChargeState = {
        ...bossState,
        charge: {
          ...bossState.charge!,
          interruptKinds: badArr as unknown as NonNullable<typeof bossState.charge>['interruptKinds'],
        },
      };
      const res = evaluateBossChargeInterrupt({
        bossState: malformedChargeState,
        enemies: start.battle!.enemies,
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: true,
        weaknessAppliedThisAction: true,
        chargeLockAppliedThisAction: true,
      });
      expect(res.interrupted).toBe(false);
      expect(res.events).toEqual([]);
      expect(res.selfDamage).toBe(0);
    }
  });

  it('R12b #1 [P1] & #2 [P2]: allows legitimate capped weakness===5 min_weakness interrupts via non-attack skills (uni_moss_dew) while rejecting forged basic_strike at weakness===5', () => {
    // #1 Exact live repro from R12b verifier (seed=101, F3 f3_fume, moss/bronze/mire casting uni_moss_dew at weakness===5)
    let st = enterBoss(101, 3, 'corrode_fume', ['corrode_moss', 'corrode_bronze', 'corrode_mire']);
    const findDewIdx = (s: RunState): number => {
      const m = s.party.members[s.party.activeIndex]!;
      const idx = m.skillIds.indexOf('uni_moss_dew');
      if (idx < 0) throw new Error(`Active ${m.speciesId} missing uni_moss_dew`);
      return idx;
    };
    let sawCappedDewInterrupt = false;
    let cappedSaveState: RunState | null = null;
    for (let turn = 1; turn <= 10 && st.phase === 'battle' && st.battle !== null; turn += 1) {
      if (turn % 2 === 1) {
        const beforeWeak = st.battle.enemies[0]?.weakness ?? 0;
        st = step(st, { type: 'use_skill', skillIndex: findDewIdx(st), targetIndex: 0 }, CONTENT_PACK);
        const hasMinWeakInt = st.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'min_weakness',
        );
        const hasWeakApplied = st.lastEvents.some(
          (e) => e.type === 'weakness_applied' && e.targetUid === st.battle?.bossState?.bossUid,
        );
        const mem = new MemoryStorage();
        expect(saveRunState(st, mem).ok, `legitimate save on turn ${String(turn)}`).toBe(true);
        expect(loadRunSave(mem).status, `legitimate load on turn ${String(turn)}`).toBe('ok');
        if (beforeWeak >= 5 && hasMinWeakInt && !hasWeakApplied) {
          sawCappedDewInterrupt = true;
        }
        if ((st.battle?.enemies[0]?.weakness ?? 0) >= 5 && st.party.activeIndex === 0 && cappedSaveState === null) {
          cappedSaveState = st;
        }
      } else {
        const nextIdx = st.party.activeIndex === 0 ? 1 : 0;
        st = step(st, { type: 'switch_active', memberIndex: nextIdx }, CONTENT_PACK);
        const mem = new MemoryStorage();
        expect(saveRunState(st, mem).ok, `legitimate switch save on turn ${String(turn)}`).toBe(true);
        if ((st.battle?.enemies[0]?.weakness ?? 0) >= 5 && st.party.activeIndex === 0 && cappedSaveState === null) {
          cappedSaveState = st;
        }
      }
    }
    expect(sawCappedDewInterrupt, 'must observe live capped weakness===5 uni_moss_dew interrupt').toBe(true);
    expect(cappedSaveState).not.toBeNull();

    // #2 Forged min_weakness at weakness===5 via unrelated basic_strike MUST be rejected even when party owns uni_moss_dew!
    //    First verify a valid schema-matched weakness attack (corrode_bloom) at weakness===5 loads 'ok',
    //    then swap ONLY skillId -> 'basic_strike' to prove our causal rule rejects it.
    const capBoss = cappedSaveState!.battle!.enemies[0]!;
    const capActive = cappedSaveState!.party.members[cappedSaveState!.party.activeIndex]!;
    const baseCapInt = withConsistentBattleMeta({
      ...cappedSaveState!,
      stats: { ...cappedSaveState!.stats, damageDealt: Math.max(cappedSaveState!.stats.damageDealt, 10) },
      battle: {
        ...cappedSaveState!.battle!,
        enemies: cappedSaveState!.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...cappedSaveState!.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
    });
    const validWeakAttackAtCap = withConsistentBattleMeta({
      ...baseCapInt,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: capActive.uid,
          targetUid: capBoss.uid,
          skillId: 'corrode_bloom',
          damage: 1,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: capBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: cappedSaveState!.battle!.bossState!.phase,
        },
      ],
    });
    const memCapOk = new MemoryStorage();
    writeHashValidSave(memCapOk, validWeakAttackAtCap);
    expect(loadRunSave(memCapOk).status, 'R12b #2 valid weakness skill at weakness===5').toBe('ok');

    const forgedBasicStrikeInt = withConsistentBattleMeta({
      ...baseCapInt,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: capActive.uid,
          targetUid: capBoss.uid,
          skillId: 'basic_strike',
          damage: 1,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: capBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: cappedSaveState!.battle!.bossState!.phase,
        },
      ],
    });
    const memForged = new MemoryStorage();
    writeHashValidSave(memForged, forgedBasicStrikeInt);
    expect(loadRunSave(memForged).status, 'R12b #2 forged basic_strike at weakness===5').toBe('corrupted');
  });

  it('R12b #3 [P2] & #4 [P2]: rejects forged chargeOnEnter transitions (bad phase/fromPhase/missing shift) and clear_adds with damage===0 or non-lethal ember_recoil', () => {
    // Reach genuine f5_abyss_fume P3 chargeOnEnter state
    let live = enterBoss(20001, 5, 'corrode_fume', ['echo_tide', 'echo_chime', 'corrode_mercury']);
    let p3Enter: RunState | null = null;
    for (let g = 0; g < 24 && live.phase === 'battle' && live.battle !== null; g += 1) {
      const bs = live.battle.bossState;
      if (
        bs?.phase === 3 &&
        bs.charge !== null &&
        live.lastEvents.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 3) &&
        live.lastEvents.some((e) => e.type === 'boss_charge_started')
      ) {
        p3Enter = live;
        break;
      }
      const bossEl = live.battle.enemies[0]?.element;
      const wantIdx = bossEl === 'fire' ? 0 : bossEl === 'water' ? 1 : 2;
      if (live.party.activeIndex !== wantIdx && live.party.members[wantIdx]!.hp > 0) {
        live = step(live, { type: 'switch_active', memberIndex: wantIdx }, CONTENT_PACK);
      } else {
        const active = live.party.members[live.party.activeIndex]!;
        let bestIdx = 0;
        let bestPower = -1;
        for (let i = 0; i < active.skillIds.length; i += 1) {
          const sid = active.skillIds[i]!;
          if ((live.battle.skillCooldowns[`${active.uid}:${sid}`] ?? 0) > 0) continue;
          const sk = SKILL_BY_ID.get(sid);
          const ok =
            sk !== undefined &&
            sk.trigger === 'active' &&
            (sk.cost.type === 'none' ||
              sk.cost.type === 'cooldown' ||
              (sk.cost.type === 'charge' && active.charge >= sk.cost.amount) ||
              (sk.cost.type === 'hp_pct' && active.hp > 1));
          if (ok && sk.power > bestPower) {
            bestPower = sk.power;
            bestIdx = i;
          }
        }
        live = step(live, { type: 'use_skill', skillIndex: bestIdx, targetIndex: 0 }, CONTENT_PACK);
      }
    }
    expect(p3Enter).not.toBeNull();
    const p3Boss = p3Enter!.battle!.enemies[0]!;
    const baseP3 = withConsistentBattleMeta({
      ...p3Enter!,
      battle: {
        ...p3Enter!.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [p3Boss.uid],
        bossState: {
          ...p3Enter!.battle!.bossState!,
          turnsSinceCharge: 0,
          charge: { ...p3Enter!.battle!.bossState!.charge!, remainingTurns: 2 },
        },
      },
    });

    const realPhaseEv = p3Enter!.lastEvents.find(
      (e) => e.type === 'boss_phase_changed' && e.toPhase === 3,
    )!;
    const realShiftEv = p3Enter!.lastEvents.find(
      (e) => e.type === 'boss_element_shifted' && e.phase === 3,
    )!;
    const realChargeStartEv = p3Enter!.lastEvents.find((e) => e.type === 'boss_charge_started')!;
    expect(realPhaseEv).toBeDefined();
    expect(realShiftEv).toBeDefined();
    expect(realChargeStartEv).toBeDefined();

    // Valid baseline for #3 (phase:2 interrupt -> boss_phase_changed(2->3) -> boss_element_shifted(water->wood, 3) -> boss_charge_started) MUST load 'ok'
    const validP3Trans = withConsistentBattleMeta({
      ...baseP3,
      battle: {
        ...baseP3.battle!,
        turn: Math.max(baseP3.battle!.turn, 4),
      },
      lastEvents: [
        { type: 'shield_broken', targetUid: p3Boss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: p3Boss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'shield_break',
          selfDamage: 8,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 2,
        },
        realPhaseEv,
        realShiftEv,
        realChargeStartEv,
      ],
    });
    const m3ok = new MemoryStorage();
    writeHashValidSave(m3ok, validP3Trans);
    expect(loadRunSave(m3ok).status, 'R12b #3 valid baseline transition').toBe('ok');

    // #3A Temporally impossible: phase: 3 interrupt BEFORE boss_phase_changed(2->3)
    const badPhaseOrder = withConsistentBattleMeta({
      ...validP3Trans,
      lastEvents: [
        { type: 'shield_broken', targetUid: p3Boss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: p3Boss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'shield_break',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 3,
        },
        realPhaseEv,
        realShiftEv,
        realChargeStartEv,
      ],
    });
    const m3a = new MemoryStorage();
    writeHashValidSave(m3a, badPhaseOrder);
    expect(loadRunSave(m3a).status, 'R12b #3A phase:3 interrupt before 2->3 transition').toBe('corrupted');

    // #3B Missing boss_element_shifted(water->wood, phase:3) between boss_phase_changed(2->3) and boss_charge_started
    const missingShift = withConsistentBattleMeta({
      ...validP3Trans,
      lastEvents: [
        { type: 'shield_broken', targetUid: p3Boss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: p3Boss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'shield_break',
          selfDamage: 8,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 2,
        },
        realPhaseEv,
        realChargeStartEv,
      ],
    });
    const m3b = new MemoryStorage();
    writeHashValidSave(m3b, missingShift);
    expect(loadRunSave(m3b).status, 'R12b #3B missing boss_element_shifted on chargeOnEnter').toBe('corrupted');

    // #3C Invalid fromPhase: 1 -> toPhase: 3 skip on chargeOnEnter
    const badFromPhase = withConsistentBattleMeta({
      ...validP3Trans,
      lastEvents: [
        { type: 'shield_broken', targetUid: p3Boss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: p3Boss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'shield_break',
          selfDamage: 8,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 2,
        },
        { ...realPhaseEv, fromPhase: 1 } as typeof realPhaseEv,
        realShiftEv,
        realChargeStartEv,
      ],
    });
    const m3c = new MemoryStorage();
    writeHashValidSave(m3c, badFromPhase);
    expect(loadRunSave(m3c).status, 'R12b #3C fromPhase:1 -> toPhase:3 skip').toBe('corrupted');

    // #4 Valid baseline clear_adds with damage > 0 MUST load 'ok', while damage === 0 & ember_recoil MUST be 'corrupted'
    let fume = enterBoss(101, 5, 'corrode_fume', ['echo_eave', 'corrode_moss', 'ember_candle']);
    fume = step(fume, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    fume = step(fume, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    const fBoss = fume.battle!.enemies[0]!;
    const fAdd = fume.battle!.enemies[1]!;
    const fActor = fume.party.members[0]!;

    const baseClear = withConsistentBattleMeta({
      ...fume,
      stats: { ...fume.stats, damageDealt: fAdd.maxHp + 10 },
      battle: {
        ...fume.battle!,
        enemies: fume.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : { ...e, hp: 0, shield: 0 },
        ),
        bossState: { ...fume.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
    });
    const validDmgClear = withConsistentBattleMeta({
      ...baseClear,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: fActor.uid,
          targetUid: fAdd.uid,
          skillId: 'basic_strike',
          damage: fAdd.maxHp,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: fAdd.uid, side: 'enemy' },
        {
          type: 'boss_charge_interrupted',
          bossUid: fBoss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'clear_adds',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 1,
        },
      ],
    });
    const m4ok = new MemoryStorage();
    writeHashValidSave(m4ok, validDmgClear);
    expect(loadRunSave(m4ok).status, 'R12b #4 valid lethal clear_adds baseline').toBe('ok');

    // #4A clear_adds with damage: 0 blocked attack_resolved
    const zeroDmgClear = withConsistentBattleMeta({
      ...baseClear,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: fActor.uid,
          targetUid: fAdd.uid,
          skillId: 'basic_strike',
          damage: 0,
          blockedByShield: 5,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: fAdd.uid, side: 'enemy' },
        {
          type: 'boss_charge_interrupted',
          bossUid: fBoss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'clear_adds',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 1,
        },
      ],
    });
    const m4a = new MemoryStorage();
    writeHashValidSave(m4a, zeroDmgClear);
    expect(loadRunSave(m4a).status, 'R12b #4A clear_adds with damage===0 attack').toBe('corrupted');

    // #4B clear_adds with non-lethal status_damage { statusId: 'ember_recoil' }
    const recoilClear = withConsistentBattleMeta({
      ...baseClear,
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: fAdd.uid,
          statusId: 'ember_recoil',
          damage: 3,
          blockedByShield: 0,
          remainingHp: 1,
          stacks: 1,
        },
        { type: 'unit_fainted', uid: fAdd.uid, side: 'enemy' },
        {
          type: 'boss_charge_interrupted',
          bossUid: fBoss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'clear_adds',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 1,
        },
      ],
    });
    const m4b = new MemoryStorage();
    writeHashValidSave(m4b, recoilClear);
    expect(loadRunSave(m4b).status, 'R12b #4B clear_adds with non-lethal ember_recoil').toBe('corrupted');
  });

  it('R12b #5 [P2] & #6 [P2]: formatInterruptInstruction guards prototype keys (constructor/toString/__proto__) and BOSSES.md documents enraged === false', () => {
    const out = formatInterruptInstruction(
      ['constructor', 'toString', '__proto__', 'valueOf'] as unknown as Parameters<
        typeof formatInterruptInstruction
      >[0],
      'fire',
    );
    expect(out).not.toContain('function ');
    expect(out).not.toContain('[native code]');
    expect(out).toBe('打断：按机制反制');

    // With hasLivingAdds = false and only prototype keys + clear_adds, clear_adds must still be preserved (not hidden by proto key)
    const outAdds = formatInterruptInstruction(
      ['constructor', 'clear_adds'] as unknown as Parameters<typeof formatInterruptInstruction>[0],
      'fire',
      2,
      false,
    );
    expect(outAdds).toBe('打断：清除护卫');

    const doc = fs.readFileSync(path.resolve(process.cwd(), 'docs/BOSSES.md'), 'utf8');
    expect(doc).toContain('enraged === false');
    expect(doc).not.toContain('enraged !== true');
  });

  it('R12b-R2 #1 [P1] & #2 [P2]: accepts legitimate on_break weakness relics (eff.hook === on_break, relic_bone_harpoon) at weakness===5 while rejecting inactive (active:false) relics', () => {
    // Live repro from R12b-R2 verifier (decoupled from relic-pool size): dynamically pick the first seed whose
    // floor-1 shrine drops an active on_break enemy-weakness relic (relic_bone_harpoon / relic_shatter_net / relic_breach_lock),
    // descend to F3 f3_fume, reach weakness===5, then break boss shield with non-weakness ember_kindle!
    const breakWeakRelicIds = new Set(
      CONTENT_PACK.relics
        .filter((r) =>
          r.effects.some(
            (eff) =>
              eff.hook === 'on_break' &&
              eff.op.op === 'apply_weakness' &&
              eff.op.target === 'enemy' &&
              eff.op.stacks > 0,
          ),
        )
        .map((r) => r.id),
    );
    expect(breakWeakRelicIds.size).toBeGreaterThan(0);
    let st: RunState | null = null;
    for (let s = 1; s <= 500; s += 1) {
      const init = createRun(s, {
        starterParty: ['corrode_moss', 'corrode_bronze', 'ember_brazier'].map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const f1Shrine = init.dungeon.shrines[0];
      if (f1Shrine === undefined) continue;
      const claimed = step(
        { ...init, dungeon: { ...init.dungeon, playerPos: f1Shrine.pos } },
        { type: 'interact' },
        CONTENT_PACK,
      );
      if (claimed.relics.some((r) => r.active && breakWeakRelicIds.has(r.id))) {
        st = claimed;
        break;
      }
    }
    expect(st, 'must find a seed whose F1 shrine drops an active on_break weakness relic').not.toBeNull();
    let cur = st!;
    for (let f = 1; f < 3; f += 1) {
      cur = step(
        {
          ...cur,
          dungeon: {
            ...cur.dungeon,
            playerPos: cur.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: cur.dungeon.encounters.map((e) => (e.tier === 'boss' ? { ...e, resolved: true } : e)),
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
    }
    const rawF3Boss = cur.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    const f3BossNode: EncounterNode = { ...rawF3Boss, speciesId: 'corrode_fume' };
    for (const d of DIRS) {
      const px = f3BossNode.pos.x - d.dx;
      const py = f3BossNode.pos.y - d.dy;
      if (
        px < 0 ||
        py < 0 ||
        px >= cur.dungeon.width ||
        py >= cur.dungeon.height ||
        cur.dungeon.tiles[py * cur.dungeon.width + px] === 'wall'
      ) {
        continue;
      }
      const entered = step(
        {
          ...cur,
          dungeon: {
            ...cur.dungeon,
            playerPos: { x: px, y: py },
            encounters: cur.dungeon.encounters.map((e) =>
              e.id === f3BossNode.id ? f3BossNode : { ...e, resolved: true },
            ),
            shrines: cur.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
          },
        },
        { type: 'move', dir: d.dir },
        CONTENT_PACK,
      );
      if (entered.phase === 'battle' && entered.battle !== null) {
        cur = entered;
        break;
      }
    }
    expect(cur.phase).toBe('battle');
    const findSkill = (s: RunState, id: string): number => {
      const idx = s.party.members[s.party.activeIndex]!.skillIds.indexOf(id);
      if (idx < 0) throw new Error(`Missing ${id}`);
      return idx;
    };
    let sawBreakRelicCappedSave: RunState | null = null;
    for (let turn = 1; turn <= 14 && cur.phase === 'battle' && cur.battle !== null; turn += 1) {
      const boss = cur.battle.enemies[0]!;
      const moss = cur.party.members[0]!;
      const bronze = cur.party.members[1]!;
      const dew0 = cur.battle.skillCooldowns[`${moss.uid}:uni_moss_dew`] ?? 0;
      const dew1 = cur.battle.skillCooldowns[`${bronze.uid}:uni_moss_dew`] ?? 0;
      if (boss.weakness < 5) {
        if (cur.party.activeIndex === 0 && dew0 === 0) {
          cur = step(cur, { type: 'use_skill', skillIndex: findSkill(cur, 'uni_moss_dew'), targetIndex: 0 }, CONTENT_PACK);
        } else if (cur.party.activeIndex === 1 && dew1 === 0) {
          cur = step(cur, { type: 'use_skill', skillIndex: findSkill(cur, 'uni_moss_dew'), targetIndex: 0 }, CONTENT_PACK);
        } else if (dew1 === 0 && cur.party.activeIndex !== 1) {
          cur = step(cur, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
        } else {
          cur = step(cur, { type: 'switch_active', memberIndex: cur.party.activeIndex === 0 ? 1 : 0 }, CONTENT_PACK);
        }
      } else if (cur.battle.bossState?.charge === null) {
        const want = (cur.battle.bossState?.turnsSinceCharge ?? 0) >= 2 ? 2 : 0;
        cur = step(cur, { type: 'switch_active', memberIndex: cur.party.activeIndex === want ? 1 : want }, CONTENT_PACK);
      } else if (cur.party.activeIndex !== 2) {
        cur = step(cur, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
      } else {
        // Stage boss shield low enough so non-weakness ember_brazier skill[0] breaks shield right now on a charging boss at weakness===5
        const stagedBreak: RunState = {
          ...cur,
          battle: {
            ...cur.battle,
            enemies: cur.battle.enemies.map((e, i) => (i === 0 ? { ...e, shield: 4 } : e)),
          },
        };
        const nextSt = step(stagedBreak, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
        const hasMinWeakInt = nextSt.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'min_weakness',
        );
        const hasWeakApplied = nextSt.lastEvents.some(
          (e) => e.type === 'weakness_applied' && e.targetUid === nextSt.battle?.bossState?.bossUid,
        );
        const hasBreak = nextSt.lastEvents.some(
          (e) => e.type === 'shield_broken' && e.targetUid === nextSt.battle?.bossState?.bossUid,
        );
        cur = nextSt;
        if (hasMinWeakInt && !hasWeakApplied && hasBreak) {
          sawBreakRelicCappedSave = nextSt;
          break;
        }
      }
    }
    expect(sawBreakRelicCappedSave, 'must trigger live relic_bone_harpoon break interrupt at weakness===5').not.toBeNull();

    // #1 Genuine active relic_bone_harpoon save MUST succeed & load 'ok'!
    const memOk = new MemoryStorage();
    expect(saveRunState(sawBreakRelicCappedSave!, memOk).ok, 'R12b-R2 #1 active relic_bone_harpoon save').toBe(true);
    expect(loadRunSave(memOk).status, 'R12b-R2 #1 active relic_bone_harpoon load').toBe('ok');

    // #2 Flipping ONLY relic_bone_harpoon active: false MUST be rejected as 'corrupted'!
    const inactiveRelicTamper = withConsistentBattleMeta({
      ...sawBreakRelicCappedSave!,
      relics: sawBreakRelicCappedSave!.relics.map((r) => ({ ...r, active: false })),
    });
    const memInactive = new MemoryStorage();
    writeHashValidSave(memInactive, inactiveRelicTamper);
    expect(loadRunSave(memInactive).status, 'R12b-R2 #2 inactive on_break relic rejected').toBe('corrupted');
  });
});
