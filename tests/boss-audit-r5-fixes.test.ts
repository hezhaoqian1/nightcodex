import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BossStageDirector,
  formatInterruptInstruction,
} from '../src/render/bossStage';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import {
  applyBossPhaseTransitionIfNeeded,
  createInitialBossBattleState,
  getBossArchetypeSpec,
} from '../src/sim/boss';
import { STATUS_ECHO, setStatusStacks } from '../src/sim/battle/statuses';
import {
  createRun,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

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
  relicSynergyMode = false,
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
  });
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
  relicSynergyMode = false,
): number {
  let wins = 0;
  for (let i = 0; i < runs; i += 1) {
    let s = enterFloor3Boss(20001 + i, leadSpeciesId, party, relicSynergyMode);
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

function createMockCanvasRec() {
  const texts: string[] = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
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

describe('Red Team 5-Class Audit R5 (8026b02a) & Live-16792 Ceremony Regression Suite', () => {
  it('#1 [P1 · Class 1] Floor-3 bosses defeat 0-relic starter reorderings & non-counter [J]/LKJ spam across f3_kiln, f3_abyss, and f3_fume', () => {
    // Preserve closed-bugs-r8 locked f3_kiln invariants (p2Sh=22, backlash=800)
    const kilnSpec = getBossArchetypeSpec('f3_kiln')!;
    expect(kilnSpec.phaseTransitions[0]!.shieldGain).toBe(22);
    expect(kilnSpec.phaseCharges[1]!.backlashDamageBp).toBe(800);
    expect(kilnSpec.phaseCharges[2]!.backlashDamageBp).toBe(800);

    // f3_kiln: default starter reordered (corrode_moss lead) + pure [J] fire/echo spam MUST NOT brute-force
    expect(
      runBlindSpam('ember_kiln', ['corrode_moss', 'ember_candle', 'echo_eave'], 'LKJ', 10),
      'f3_kiln vs corrode_moss-lead starter LKJ',
    ).toBeLessThanOrEqual(1);
    expect(
      runBlindSpam('ember_kiln', ['echo_string', 'corrode_soot', 'ember_lamp'], 'J', 10),
      'f3_kiln vs all-fire pure J spam',
    ).toBeLessThanOrEqual(1);
    expect(
      runBlindSpam('ember_kiln', ['echo_string', 'ember_phosphor', 'echo_knell'], 'J', 10),
      'f3_kiln vs echo_string/phosphor/knell pure J spam',
    ).toBeLessThanOrEqual(1);

    // f3_abyss: default starter reordered + Metal pure [J] + Fire pure [J] MUST NOT brute-force
    expect(
      runBlindSpam('corrode_abyss', ['echo_eave', 'ember_candle', 'corrode_moss'], 'LKJ', 10),
      'f3_abyss vs echo_eave/ember_candle/corrode_moss LKJ',
    ).toBeLessThanOrEqual(1);
    expect(
      runBlindSpam('corrode_abyss', ['echo_knell', 'echo_cymbal', 'echo_eave'], 'J', 10),
      'f3_abyss vs all-metal pure J spam',
    ).toBeLessThanOrEqual(1);
    expect(
      runBlindSpam('corrode_abyss', ['echo_string', 'corrode_soot', 'ember_lamp'], 'J', 10),
      'f3_abyss vs WuXing-disadvantage fire pure J spam',
    ).toBeLessThanOrEqual(1);

    // f3_fume: WuXing-disadvantage Metal LKJ spam MUST NOT brute-force
    expect(
      runBlindSpam('corrode_fume', ['echo_knell', 'echo_cymbal', 'echo_eave'], 'LKJ', 10),
      'f3_fume vs WuXing-disadvantage metal LKJ spam',
    ).toBeLessThanOrEqual(1);
  });

  it('#2 [P1 · Class 2] applyBossPhaseTransitionIfNeeded cleanses STATUS_ECHO alongside other debuffs on Phase 2', () => {
    for (const [lead, encId] of [
      ['corrode_abyss', 'enc_f3_boss_abyss'] as const,
      ['ember_kiln', 'enc_f3_boss_kiln'] as const,
      ['corrode_fume', 'enc_f3_boss_fume'] as const,
    ]) {
      const battle = enterFloor3Boss(20001, lead, ['echo_knell', 'echo_eave', 'seal_jade']);
      const boss0 = battle.battle!.enemies[0]!;
      const initBoss = createInitialBossBattleState(3, encId, boss0)!;
      const thresholdHp = Math.floor((boss0.maxHp * 5000) / 10000);
      const bossWithEcho = setStatusStacks({ ...boss0, hp: thresholdHp, shield: 0 }, STATUS_ECHO, 3);
      const res = applyBossPhaseTransitionIfNeeded({
        bossState: initBoss,
        enemies: [bossWithEcho, ...battle.battle!.enemies.slice(1)],
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x12345678,
      });
      expect(res.bossState.phase).toBe(2);
      expect(
        res.enemies[0]!.statuses.some((st) => st.id === STATUS_ECHO),
        `${lead} must cleanse STATUS_ECHO on Phase 2`,
      ).toBe(false);
    }
  });

  it('#3 [P1 · Class 2] BossStageDirector preserves same-turn delayed unleash/interrupt ceremonies, clears prior-turn banners via stepGen, and ExploreScene guards gameover & cross-turn pending ceremonies', () => {
    // 3a. Same-turn delayed unleash (delayMs=400) MUST NOT be wiped when triggerPhaseChange fires at t=200ms
    const dir = new BossStageDirector();
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_kiln',
      ultimateId: 'kiln_inferno',
      element: 'fire',
      totalDamage: 92,
      targetsHit: 3,
      delayMs: 400,
    });
    dir.update(200);
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '开窑焚火',
      detailTag: '护盾 +22 · 速度 +1',
      bossPos: { x: 760, y: 312 },
    });
    dir.update(250); // t=450ms -> unleash banner MUST now be visible!
    const recSameTurn = createMockCanvasRec();
    dir.drawOverlay(recSameTurn.ctx, 1280, 720);
    expect(recSameTurn.texts.some((t) => t.includes('绝技倾泻'))).toBe(true);

    // 3b. With beginStep(): same-turn interrupt (150ms) + lethal backlash defeat (235ms) preserves interrupt,
    // while next-turn beginStep() + triggerPhaseChange immediately wipes prior-turn interrupt!
    const dirGen = new BossStageDirector();
    dirGen.beginStep();
    dirGen.triggerChargeInterrupt({
      ultimateName: '赤瘴狙阵',
      selfDamage: 6,
      vulnerableApplied: 2,
      bossPos: { x: 760, y: 312 },
    });
    dirGen.update(85);
    dirGen.triggerBossDefeated({
      outcome: 'slain',
      bossName: '赤瘴荆坛',
      rewardSummary: '全队回血 +33',
    });
    const recSameDefeat = createMockCanvasRec();
    dirGen.drawOverlay(recSameDefeat.ctx, 1280, 720);
    expect(recSameDefeat.texts.some((t) => t.includes('打断成功'))).toBe(true);

    // Next turn: beginStep() -> triggerPhaseChange clears prior-turn interrupt immediately
    const dirNext = new BossStageDirector();
    dirNext.beginStep();
    dirNext.triggerChargeInterrupt({
      ultimateName: '赤瘴狙阵',
      selfDamage: 6,
      vulnerableApplied: 2,
      bossPos: { x: 760, y: 312 },
    });
    dirNext.update(50);
    dirNext.beginStep();
    dirNext.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '焦瘴合围',
      detailTag: '护盾 +58 · 速度 +1',
      bossPos: { x: 760, y: 312 },
    });
    dirNext.update(50);
    const recNext = createMockCanvasRec();
    dirNext.drawOverlay(recNext.ctx, 1280, 720);
    expect(recNext.texts.some((t) => t.includes('打断成功'))).toBe(false);
    expect(recNext.texts.some((t) => t.includes('焦瘴合围'))).toBe(true);

    // 3c. ExploreScene.ts cancels prior-turn pendingBossCeremonies on new battle step, calls beginStep(),
    // and skips scheduling phase/summon/element-shift ceremonies when state.phase === 'gameover'
    const exploreSrc = readFileSync(resolve(process.cwd(), 'src/scenes/ExploreScene.ts'), 'utf8');
    expect(exploreSrc).toContain('this.bossStageDirector.beginStep()');
    expect(exploreSrc).toMatch(/state\.phase !== 'gameover'[\s\S]{0,120}triggerPhaseChange|if \(state\.phase === 'gameover'\) break;/);
  });

  it('#4 [P1 · Class 3] Tactical coach drops double-nested Phase-1 lock copy, surfaces Phase-1 lock on Turn 1 & off-target, removes false 增伤/破防 on boss-specific branches, and polishes boss whispers', () => {
    // 4a. No double-nested Phase-1 lock copy when species condition already met in Phase 1
    const abyssStart = enterFloor3Boss(20001, 'corrode_abyss', ['corrode_rust', 'corrode_moss', 'ember_candle']);
    const boss0 = abyssStart.battle!.enemies[0]!;
    const p1Weak3Shielded: RunState = {
      ...abyssStart,
      battle: {
        ...abyssStart.battle!,
        enemies: [{ ...boss0, shield: 11, weakness: 3 }, ...abyssStart.battle!.enemies.slice(1)],
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        pactFactors: { ...abyssStart.battle!.pactFactors, weakness: 3, conditionMet: false },
      },
    };
    const vmP1Weak3 = projectRunStateToViewModel(p1Weak3Shielded, { content: CONTENT_PACK });
    const hintP1Weak3 = resolveBossBattleTacticalHint(p1Weak3Shielded, vmP1Weak3, CONTENT_PACK);
    expect(hintP1Weak3).not.toBeNull();
    expect(hintP1Weak3!.text).toContain('终阶');
    expect(hintP1Weak3!.text).not.toContain('先将镇守压入终阶（需先将镇守压入终阶');
    expect(hintP1Weak3!.text).not.toContain('破防');
    expect(hintP1Weak3!.text).not.toContain('增伤');

    // Also Priority 3B (shield broken, weakness met, Phase 1 locked)
    const p1Weak3Broken: RunState = {
      ...p1Weak3Shielded,
      battle: {
        ...p1Weak3Shielded.battle!,
        enemies: [{ ...boss0, shield: 0, weakness: 3 }, ...abyssStart.battle!.enemies.slice(1)],
        enemyShieldBroken: true,
        brokenEnemyUids: [boss0.uid],
      },
    };
    const vmP1Broken = projectRunStateToViewModel(p1Weak3Broken, { content: CONTENT_PACK });
    const hintP1Broken = resolveBossBattleTacticalHint(p1Weak3Broken, vmP1Broken, CONTENT_PACK);
    expect(hintP1Broken).not.toBeNull();
    expect(hintP1Broken!.text).toContain('终阶');
    expect(hintP1Broken!.text).not.toContain('先将镇守压入终阶（需先将镇守压入终阶');

    // 4b. Turn 1 Phase 1 (weakness=0) MUST disclose 终阶 while still guiding weakness (keeping r51 intact)
    const fumeT1 = enterFloor3Boss(20001, 'corrode_fume', ['echo_eave', 'echo_well', 'seal_jade']);
    const vmFumeT1 = projectRunStateToViewModel(fumeT1, { content: CONTENT_PACK });
    const hintFumeT1 = resolveBossBattleTacticalHint(fumeT1, vmFumeT1, CONTENT_PACK);
    expect(hintFumeT1).not.toBeNull();
    expect(hintFumeT1!.text).toContain('终阶');
    expect(hintFumeT1!.text).toContain('先叠「虚弱」满足结契条件');
    expect(hintFumeT1!.text).not.toContain('增伤');

    // Off-target (targeting add) in Phase 1 MUST also disclose 终阶
    const fumeOffTarget: RunState = {
      ...fumeT1,
      battle: {
        ...fumeT1.battle!,
        pactTargetUid: fumeT1.battle!.enemies[1]!.uid,
      },
    };
    const vmFumeOff = projectRunStateToViewModel(fumeOffTarget, { content: CONTENT_PACK });
    const hintFumeOff = resolveBossBattleTacticalHint(fumeOffTarget, vmFumeOff, CONTENT_PACK);
    expect(hintFumeOff).not.toBeNull();
    expect(hintFumeOff!.text).toContain('终阶');

    // 4c. Whisper polish: boss_charge_started mentions 穿盾 (kiln) & 后排狙击 (fume P1); boss_element_shifted drops 惧水行
    const kilnStart = enterFloor3Boss(20001, 'ember_kiln', ['echo_eave', 'corrode_moss', 'seal_jade']);
    const kilnT2 = step(kilnStart, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const kilnVm = projectRunStateToViewModel(kilnT2, { content: CONTENT_PACK });
    expect(kilnVm.latestEventLine ?? '').toContain('穿盾');

    const fumeT2 = step(fumeT1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const fumeVm = projectRunStateToViewModel(fumeT2, { content: CONTENT_PACK });
    expect(fumeVm.latestEventLine ?? '').toContain('后排狙击');

    const shiftEvState: RunState = {
      ...kilnStart,
      lastEvents: [
        {
          type: 'boss_element_shifted',
          bossUid: kilnStart.battle!.enemies[0]!.uid,
          fromElement: 'earth',
          toElement: 'fire',
          phase: 2,
        },
      ],
    };
    const shiftVm = projectRunStateToViewModel(shiftEvState, { content: CONTENT_PACK });
    expect(shiftVm.latestEventLine ?? '').toContain('现改惧水');
    expect(shiftVm.latestEventLine ?? '').not.toContain('惧水行');
  });

  it('#5 [P2 · Class 4] formatInterruptInstruction & liveAdapter survive sparse bossState.charge / undefined interruptKinds without throwing', () => {
    expect(() =>
      formatInterruptInstruction(undefined as unknown as readonly never[], 'water'),
    ).not.toThrow();

    const abyssStart = enterFloor3Boss(20001, 'corrode_abyss', ['echo_eave', 'corrode_moss', 'seal_jade']);
    const sparseChargeState = {
      ...abyssStart,
      battle: {
        ...abyssStart.battle!,
        bossState: {
          ...abyssStart.battle!.bossState!,
          charge: undefined,
        },
      },
    } as unknown as RunState;
    expect(() =>
      projectRunStateToViewModel(sparseChargeState, { content: CONTENT_PACK }),
    ).not.toThrow();

    const sparseEventState = {
      ...abyssStart,
      lastEvents: [
        {
          type: 'boss_charge_started',
          bossUid: abyssStart.battle!.enemies[0]!.uid,
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          shieldGained: 40,
          interruptKinds: undefined,
        },
      ],
    } as unknown as RunState;
    expect(() =>
      projectRunStateToViewModel(sparseEventState, { content: CONTENT_PACK }),
    ).not.toThrow();

    // Also guard battle.bossState = null and sparse charge.interruptKinds / phaseThresholdsBp
    const nullBossState = {
      ...abyssStart,
      battle: { ...abyssStart.battle!, bossState: null },
      lastEvents: [
        {
          type: 'boss_element_shifted',
          bossUid: abyssStart.battle!.enemies[0]!.uid,
          fromElement: 'earth',
          toElement: 'fire',
          phase: 2,
        },
        {
          type: 'attack_resolved',
          actorUid: abyssStart.battle!.enemies[0]!.uid,
          targetUid: abyssStart.party.members[0]!.uid,
          skillId: 'corrode_spore',
          damage: 5,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
      ],
    } as unknown as RunState;
    expect(() => {
      const vm = projectRunStateToViewModel(nullBossState, { content: CONTENT_PACK });
      resolveBossBattleTacticalHint(nullBossState, vm, CONTENT_PACK);
    }).not.toThrow();

    const sparseReleaseCharge = {
      ...abyssStart,
      battle: {
        ...abyssStart.battle!,
        bossState: {
          ...abyssStart.battle!.bossState!,
          phaseThresholdsBp: undefined,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            targetRow: 'all',
            basePower: 150,
            pierceShield: false,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: undefined,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    } as unknown as RunState;
    expect(() =>
      projectRunStateToViewModel(sparseReleaseCharge, { content: CONTENT_PACK }),
    ).not.toThrow();
  });

  it('#6 [P1 · Class 5] storage.ts rejects Turn-1 Phase-1 skips, Turn-2 charge deletion, and forged boss events while passing legitimate saves', () => {
    // Positive controls: real Turn-1 and Turn-2 saves pass roundtrip
    const kilnT1 = enterFloor3Boss(20001, 'ember_kiln', ['corrode_thorn', 'seal_jade', 'echo_well']);
    const abyssT1 = enterFloor3Boss(20001, 'corrode_abyss', ['corrode_rust', 'echo_eave', 'seal_jade']);
    const abyssT2 = step(abyssT1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    for (const [label, st] of [
      ['kilnT1', kilnT1],
      ['abyssT1', abyssT1],
      ['abyssT2', abyssT2],
    ] as const) {
      const mem = new MemoryStorage();
      expect(saveRunState(st, mem).ok, `${label} legit save`).toBe(true);
      expect(loadRunSave(mem).status, `${label} legit load`).toBe('ok');
    }

    // 6a. Forged Turn-1 f3_kiln Phase-2 skip at FULL HP (71/71)
    const forgedKilnT1Skip: RunState = {
      ...kilnT1,
      battle: {
        ...kilnT1.battle!,
        enemies: kilnT1.battle!.enemies.map((e, i) => (i === 0 ? { ...e, element: 'fire' } : e)),
        bossState: { ...kilnT1.battle!.bossState!, phase: 2 },
      },
    };
    expect(
      saveRunState(forgedKilnT1Skip, new MemoryStorage()).ok,
      'Turn-1 f3_kiln Phase-2 skip at full HP must fail',
    ).toBe(false);

    // 6b. Forged Turn-1 f3_abyss Phase-2 skip at threshold HP (zero turns resolved yet!)
    const abyssBoss0 = abyssT1.battle!.enemies[0]!;
    const abyssHalf = Math.floor((abyssBoss0.maxHp * 5000) / 10000);
    const forgedAbyssT1Skip: RunState = {
      ...abyssT1,
      battle: {
        ...abyssT1.battle!,
        enemies: abyssT1.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: abyssHalf } : e)),
        bossState: { ...abyssT1.battle!.bossState!, phase: 2 },
      },
    };
    expect(
      saveRunState(forgedAbyssT1Skip, new MemoryStorage()).ok,
      'Turn-1 f3_abyss Phase-2 skip must fail',
    ).toBe(false);

    // 6c. Forged Turn-2 charge deletion on f3_abyss (firstChargeTurn=1 -> Turn 2 MUST have charge !== null)
    const forgedT2NoCharge: RunState = {
      ...abyssT2,
      battle: {
        ...abyssT2.battle!,
        bossState: {
          ...abyssT2.battle!.bossState!,
          charge: null,
          turnsSinceCharge: 1,
        },
      },
    };
    expect(
      saveRunState(forgedT2NoCharge, new MemoryStorage()).ok,
      'Turn-2 charge deletion on f3_abyss must fail',
    ).toBe(false);

    // 6d. Forged boss_charge_started on Turn 1 with wrong element / 20 turns / 99999 shield / wrong interruptKinds
    const forgedChargeStart: RunState = {
      ...abyssT1,
      lastEvents: [
        {
          type: 'boss_charge_started',
          bossUid: abyssBoss0.uid,
          ultimateId: 'abyss_deluge',
          element: 'fire',
          remainingTurns: 20,
          shieldGained: 99999,
          interruptKinds: ['clear_adds', 'charge_lock'],
        },
      ],
    };
    expect(
      saveRunState(forgedChargeStart, new MemoryStorage()).ok,
      'Forged Turn-1 boss_charge_started must fail',
    ).toBe(false);

    // 6e. Forged boss_ultimate_unleashed on Turn 1 with element='wood', phase=undefined
    const forgedUlt: RunState = {
      ...abyssT1,
      lastEvents: [
        {
          type: 'boss_ultimate_unleashed',
          bossUid: abyssBoss0.uid,
          ultimateId: 'abyss_deluge',
          element: 'wood',
          totalDamage: 10,
          targetsHit: 1,
        },
      ],
    };
    expect(
      saveRunState(forgedUlt, new MemoryStorage()).ok,
      'Forged Turn-1 boss_ultimate_unleashed must fail',
    ).toBe(false);

    // 6f. Forged boss_charge_interrupted on Turn 1 with selfDamage=99999, vulnerableApplied=99
    const forgedInt: RunState = {
      ...abyssT1,
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: abyssBoss0.uid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 99999,
          weaknessApplied: 5,
          vulnerableApplied: 99,
        },
      ],
    };
    expect(
      saveRunState(forgedInt, new MemoryStorage()).ok,
      'Forged Turn-1 boss_charge_interrupted must fail',
    ).toBe(false);

    // 6g. Forged boss_phase_changed with shieldGained=99999, spdDelta=99999
    const forgedPhaseEv: RunState = {
      ...abyssT2,
      battle: {
        ...abyssT2.battle!,
        enemies: abyssT2.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: abyssHalf } : e)),
        bossState: { ...abyssT2.battle!.bossState!, phase: 2 },
      },
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: abyssBoss0.uid,
          archetypeId: 'f3_abyss',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 99999,
          spdDelta: 99999,
        },
      ],
    };
    expect(
      saveRunState(forgedPhaseEv, new MemoryStorage()).ok,
      'Forged boss_phase_changed with huge shieldGained/spdDelta must fail',
    ).toBe(false);
  });
});
