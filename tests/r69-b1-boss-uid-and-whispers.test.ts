import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type BossChargeState,
  type CreatureInstance,
  type Direction,
  type Element,
  type EnemyIntent,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const FORBIDDEN_SLANG_RE =
  /构筑|面板|破防|大招|真伤|吃满|普攻|掉血|遗物池|集火|血线|爆发输出|速攻收割/;

function assertCleanCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label} should be non-empty`).toBeTruthy();
  expect(findForbiddenTerm(text!), `${label} forbidden term in "${text}"`).toBeNull();
  expect(FORBIDDEN_SLANG_RE.test(text!), `${label} slang in "${text}"`).toBe(false);
}

function enterFirstBattle(
  seed: number,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  const run = createRun(seed, { starterParty, maxFloors: 5, content: CONTENT_PACK });
  const target = run.dungeon.encounters.find((e) => !e.resolved);
  if (!target) {
    throw new Error(`No encounter on floor 1 for seed ${seed}`);
  }
  const { width, height, tiles, playerPos } = run.dungeon;
  const idxOf = (x: number, y: number): number => y * width + x;
  const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  const visited = new Set<number>([idxOf(playerPos.x, playerPos.y)]);
  const queue: Array<{ readonly x: number; readonly y: number; readonly path: readonly Direction[] }> = [
    { x: playerPos.x, y: playerPos.y, path: [] },
  ];
  let bestPath: readonly Direction[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.x === target.pos.x && cur.y === target.pos.y) {
      bestPath = cur.path;
      break;
    }
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = idxOf(nx, ny);
      if (visited.has(nIdx) || tiles[nIdx] === 'wall') continue;
      visited.add(nIdx);
      queue.push({ x: nx, y: ny, path: [...cur.path, d.dir] });
    }
  }
  let state = run;
  for (const dir of bestPath) {
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (state.phase === 'battle') break;
  }
  if (state.phase !== 'battle' || !state.battle) {
    throw new Error(`Failed to enter battle for seed ${seed}`);
  }
  return state;
}

function makeUnit(
  template: CreatureInstance,
  speciesId: string,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Missing species ${speciesId}`);
  }
  return {
    ...template,
    speciesId: sp.id,
    clan: sp.clan,
    element: sp.element,
    skillIds: [...sp.skillIds],
    ...overrides,
  };
}

function makeBaseCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
  return {
    ultimateId: 'fume_blight',
    element: 'fire',
    targetRow: 'all',
    basePower: 260,
    pierceShield: true,
    remainingTurns: 1,
    totalTurns: 2,
    interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
    interruptMinWeakness: 2,
    backlashDamageBp: 1400,
    backlashWeakness: 2,
    backlashVulnerable: 2,
    ...overrides,
  };
}

// =============================================================================
// 1. Fix 1 (@mon-core [R89-3][P1] + Audit 8b0f9d04 #3 & #6 + R1 #2/#4):
//    Boss Non-Empty UID Guards, Zero Add-Hijack, Catalog maxPhases & Thresholds
// =============================================================================

describe('R69-B1 Fix 1 (@mon-core [R89-3] + 8b0f9d04 #3/#6): Boss non-empty UID guards & zero add-hijack', () => {
  it('never hijacks a summoned add as Boss in projectBossStageView or projectBattle when bossUid mismatches or is empty/whitespace/undefined', () => {
    const base = enterFirstBattle(69101);
    const tpl = base.battle!.enemies[0]!;
    const summonedAdd = makeUnit(tpl, 'corrode_moss', {
      uid: 'foe_summoned_add_1',
      row: 'back',
      hp: 55,
      maxHp: 55,
      shield: 0,
    });

    // 1a. Boss removed from enemies[], only summoned add remains, bossState.bossUid points to absent boss
    const mismatchedState: RunState = {
      ...base,
      floor: 3,
      battle: {
        ...base.battle!,
        isBoss: true,
        enemies: [summonedAdd],
        pactTargetUid: summonedAdd.uid,
        bossState: {
          archetypeId: 'f3_fume',
          bossUid: 'foe_removed_boss',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: makeBaseCharge(),
        },
      },
    };
    const vmMismatch = projectRunStateToViewModel(mismatchedState, { content: CONTENT_PACK });
    expect(vmMismatch.battle?.bossStage).toBeUndefined();
    expect(vmMismatch.battle?.foes[0]?.isBoss).toBe(false);
    expect(vmMismatch.battle?.binding?.bondConditionLabel ?? '').not.toContain('终阶');

    // 1b. Empty / whitespace / undefined bossUid alongside empty / whitespace / undefined minion UIDs
    for (const badUid of ['', '   ', undefined] as const) {
      const badMinion = makeUnit(tpl, 'corrode_moss', {
        uid: badUid as unknown as string,
        row: 'front',
        hp: 45,
        maxHp: 45,
        shield: 0,
      });
      const secondMinion = makeUnit(tpl, 'seal_tile', {
        uid: badUid as unknown as string,
        row: 'back',
        hp: 50,
        maxHp: 50,
        shield: 0,
      });
      const badBossState: RunState = {
        ...base,
        floor: 3,
        battle: {
          ...base.battle!,
          isBoss: true,
          enemies: [badMinion, secondMinion],
          pactTargetUid: null,
          bossState: {
            archetypeId: 'f3_fume',
            bossUid: badUid as unknown as string,
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: makeBaseCharge(),
          },
        },
      };
      const vmBad = projectRunStateToViewModel(badBossState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      expect(vmBad.battle?.bossStage, `badUid=${String(badUid)} must omit bossStage`).toBeUndefined();
      expect(vmBad.battle?.foes.every((f) => f.isBoss === false)).toBe(true);
      expect(vmBad.battle?.binding?.bondConditionLabel ?? '').not.toContain('终阶');
    }
  });

  it('computes hasLivingAdds & isSelectedTarget safely when adds have empty/undefined UIDs and guards turnOrder/intents/whispers against "" === "" Boss matching', () => {
    const base = enterFirstBattle(69102);
    const tpl = base.battle!.enemies[0]!;
    const realBoss = makeUnit(tpl, 'corrode_fume', {
      uid: 'foe_boss_fume',
      row: 'front',
      hp: 180,
      maxHp: 220,
      shield: 12,
      spd: 20,
    });
    const emptyUidAdd = makeUnit(tpl, 'corrode_moss', {
      uid: '',
      row: 'back',
      hp: 40,
      maxHp: 40,
      shield: 0,
      spd: 25,
    });

    // 2a. Valid boss + empty-UID living add -> hasLivingAdds === true & selecting add sets isSelectedTarget === false
    const bossWithEmptyAdd: RunState = {
      ...base,
      floor: 3,
      battle: {
        ...base.battle!,
        isBoss: true,
        enemies: [realBoss, emptyUidAdd],
        pactTargetUid: realBoss.uid,
        bossState: {
          archetypeId: 'f3_fume',
          bossUid: realBoss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: makeBaseCharge(),
        },
      },
    };
    const vmAddSelected = projectRunStateToViewModel(bossWithEmptyAdd, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmAddSelected.battle?.bossStage).toBeDefined();
    expect(vmAddSelected.battle?.bossStage?.hasLivingAdds).toBe(true);
    expect(vmAddSelected.battle?.bossStage?.isSelectedTarget).toBe(false);
    expect(vmAddSelected.battle?.bossStage?.charge?.interruptLabel).toContain('清除护卫');

    const vmBossSelected = projectRunStateToViewModel(bossWithEmptyAdd, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmBossSelected.battle?.bossStage?.isSelectedTarget).toBe(true);

    // 2b. Empty bossUid + empty-UID minion intent/turnOrder/attack_resolved whisper MUST NEVER match Boss!
    const emptyUidIntent: EnemyIntent = {
      actorUid: '',
      skillId: 'fume_blight',
      targetSide: 'player',
      targetRow: 'all',
      estimatedDamage: 24,
    };
    const emptyBossUidState: RunState = {
      ...base,
      floor: 3,
      tick: 19,
      battle: {
        ...base.battle!,
        isBoss: true,
        enemies: [emptyUidAdd],
        enemyIntents: [emptyUidIntent],
        pactTargetUid: null,
        bossState: {
          archetypeId: 'f3_fume',
          bossUid: '',
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: makeBaseCharge({ ultimateId: 'fume_blight', pierceShield: true }),
        },
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: '',
          targetUid: base.party.members[0]!.uid,
          skillId: 'fume_blight',
          damage: 20,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
      ],
    };
    const vmEmptyMatch = projectRunStateToViewModel(emptyBossUidState, { content: CONTENT_PACK });
    // turnOrder MUST NOT mark the fast empty-UID minion as isBossUltimateDeferred!
    expect(
      (vmEmptyMatch.battle?.turnOrder ?? []).some((slot) => slot.isBossUltimateDeferred === true),
    ).toBe(false);
    // projectEnemyIntent MUST NOT mark the empty-UID minion intent as piercing boss ultimate (`穿盾`) or phase 2 `焦瘴覆阵`!
    expect(vmEmptyMatch.battle?.enemyIntents?.[0]?.label ?? '').not.toContain('穿盾');
    expect(vmEmptyMatch.battle?.enemyIntents?.[0]?.skillName).not.toBe('焦瘴覆阵');
    // formatWhisperForEvent(attack_resolved) MUST NOT inherit bossState.phase === 2 via "" === ""!
    expect(vmEmptyMatch.latestEventLine ?? '').not.toContain('焦瘴覆阵');

    // 2c. formatWhisperForEvent(boss_charge_started) with empty ev.bossUid & empty-UID living add still detects hasLivingAdds === true!
    const chargeWhisperState: RunState = {
      ...bossWithEmptyAdd,
      tick: 21,
      lastEvents: [
        {
          type: 'boss_charge_started',
          bossUid: '',
          ultimateId: 'fume_blight',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 12,
          interruptKinds: ['clear_adds', 'min_weakness'],
        },
      ],
    };
    const vmChargeWhisper = projectRunStateToViewModel(chargeWhisperState, {
      content: CONTENT_PACK,
    });
    expect(vmChargeWhisper.latestEventLine ?? '').toContain('清除护卫');
  });

  it('sanitizes rawCharge.element, phase, maxPhases, phaseThresholdsBp (excluding 0 < bp < 1), avoids dead bossUid branch, and reuses meta.ultimateName once (8b0f9d04 #6 + R1 #4)', () => {
    const base = enterFirstBattle(69103);
    const tpl = base.battle!.enemies[0]!;
    const realBoss = makeUnit(tpl, 'ember_brazier', {
      uid: 'foe_boss_brazier',
      row: 'front',
      hp: 260,
      maxHp: 300,
      shield: 20,
      element: 'fire',
    });

    const malformedBossMetaState: RunState = {
      ...base,
      floor: 5,
      battle: {
        ...base.battle!,
        isBoss: true,
        enemies: [realBoss],
        enemyIntents: [], // Force computePreviewSkillDamage fallback path!
        pactTargetUid: realBoss.uid,
        bossState: {
          archetypeId: 'f5_warden_brazier',
          bossUid: realBoss.uid,
          phase: Number.NaN as unknown as 1 | 2 | 3,
          maxPhases: Number.POSITIVE_INFINITY as unknown as 2 | 3,
          phaseThresholdsBp: [Number.NaN, -500, 0, 0.5, 0.999, 1, 15000, 6500.9, 3000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: makeBaseCharge({
            ultimateId: 'brazier_cataclysm',
            element: 'toString' as unknown as Element,
            targetRow: 'front',
            basePower: 220,
          }),
        },
      },
    };

    const vm = projectRunStateToViewModel(malformedBossMetaState, { content: CONTENT_PACK });
    const stage = vm.battle?.bossStage;
    expect(stage).toBeDefined();
    expect(stage?.phase).toBe(1);
    expect(stage?.maxPhases).toBe(3);
    // 0, 0.5, 0.999 MUST be dropped before Math.floor so illegal `0` threshold is NEVER injected; 1 is the smallest valid bp.
    expect(stage?.phaseThresholdsBp).toEqual([1, 6500, 3000]);
    expect(stage?.phaseThresholdsBp.every((bp) => Number.isInteger(bp) && bp >= 1 && bp < 10000)).toBe(true);
    expect(stage?.charge?.element).toBe('fire');
    expect(Number.isFinite(stage?.charge?.estimatedPower)).toBe(true);
    expect(stage?.charge?.estimatedPower).toBeGreaterThan(0);
    expect(stage?.charge?.ultimateName).toBe('熔铜镇压');

    // Non-array phaseThresholdsBp falls back cleanly to catalog thresholds
    const nullThreshState: RunState = {
      ...malformedBossMetaState,
      battle: {
        ...malformedBossMetaState.battle!,
        bossState: {
          ...malformedBossMetaState.battle!.bossState!,
          phase: 99 as unknown as 1 | 2 | 3,
          maxPhases: 2,
          phaseThresholdsBp: null as unknown as readonly number[],
        },
      },
    };
    const vmNullThresh = projectRunStateToViewModel(nullThreshState, { content: CONTENT_PACK });
    expect(vmNullThresh.battle?.bossStage?.phase).toBe(2);
    expect(vmNullThresh.battle?.bossStage?.maxPhases).toBe(2);
    expect(vmNullThresh.battle?.bossStage?.phaseThresholdsBp).toEqual([6500, 3000]);

    // Static contract for 8b0f9d04 #6 & R1 #4:
    // - projectBossStageView calls getBossPresentationMeta at most ONCE
    // - hasLivingAdds in projectBossStageView does NOT contain dead `bossUid === null ||` branch
    const adapterSrc = fs.readFileSync(path.resolve('src/ui/liveAdapter.ts'), 'utf8');
    const fnStart = adapterSrc.indexOf('function projectBossStageView(');
    const fnEnd = adapterSrc.indexOf('const STATUS_DEATH_CAUSE_LABELS', fnStart);
    expect(fnStart).toBeGreaterThan(0);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = adapterSrc.slice(fnStart, fnEnd);
    const metaCalls = fnBody.match(/getBossPresentationMeta\s*\(/g) ?? [];
    expect(metaCalls.length).toBe(1);
    const addsStart = fnBody.indexOf('const hasLivingAdds');
    const addsEnd = fnBody.indexOf('const safeBossHp', addsStart);
    expect(addsStart).toBeGreaterThan(0);
    expect(addsEnd).toBeGreaterThan(addsStart);
    const addsSnippet = fnBody.slice(addsStart, addsEnd);
    expect(addsSnippet).not.toContain('bossUid === null');
  });

  it('R1 #2: preserves 3-phase pact lock on Floor 5 bosses (f5_warden_brazier / f5_abyss_fume) at phase 1 & 2 when maxPhases is missing or NaN', () => {
    const base = enterFirstBattle(69104);
    const tpl = base.battle!.enemies[0]!;

    const floor5Cases: ReadonlyArray<{
      readonly archetypeId: 'f5_warden_brazier' | 'f5_abyss_fume';
      readonly speciesId: string;
    }> = [
      { archetypeId: 'f5_warden_brazier', speciesId: 'ember_brazier' },
      { archetypeId: 'f5_abyss_fume', speciesId: 'corrode_fume' },
    ];

    for (const fc of floor5Cases) {
      const bossUnit = makeUnit(tpl, fc.speciesId, {
        uid: `foe_${fc.archetypeId}`,
        row: 'front',
        hp: 200,
        maxHp: 300,
        shield: 0,
      });

      for (const badMaxPhases of [undefined, Number.NaN, Number.POSITIVE_INFINITY] as const) {
        for (const phase of [1, 2] as const) {
          const state: RunState = {
            ...base,
            floor: 5,
            battle: {
              ...base.battle!,
              isBoss: true,
              enemies: [bossUnit],
              pactTargetUid: bossUnit.uid,
              enemyShieldBroken: true,
              brokenEnemyUids: [bossUnit.uid],
              pactFactors: {
                ...base.battle!.pactFactors,
                bondCondition: { kind: 'shield_broken' },
                conditionMet: true,
              },
              bossState: {
                archetypeId: fc.archetypeId,
                bossUid: bossUnit.uid,
                phase,
                maxPhases: badMaxPhases as unknown as 2 | 3,
                phaseThresholdsBp: [6500, 3000],
                turnsSinceCharge: 0,
                summonCount: 0,
                charge: null,
              },
            },
          };
          const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
          const label = `${fc.archetypeId} phase=${phase} maxPhases=${String(badMaxPhases)}`;
          expect(vm.battle?.bossStage?.maxPhases, label).toBe(3);
          expect(vm.battle?.foes[0]?.bondStatusBadge, label).toEqual({ label: '待入终阶', met: false });
          expect(vm.battle?.binding?.conditionMet, label).toBe(false);
          expect(vm.battle?.binding?.bondConditionLabel, label).toBe(
            `需先将镇守压入终阶（当前 ${phase}/3 阶）`,
          );
          expect(vm.battle?.binding?.bondConditionProgress, label).toBe(`${phase}/3阶`);
        }

        // Phase 3 on Floor 5 boss unlocks pact even when maxPhases is missing/NaN
        const phase3State: RunState = {
          ...base,
          floor: 5,
          battle: {
            ...base.battle!,
            isBoss: true,
            enemies: [bossUnit],
            pactTargetUid: bossUnit.uid,
            enemyShieldBroken: true,
            brokenEnemyUids: [bossUnit.uid],
            pactFactors: {
              ...base.battle!.pactFactors,
              bondCondition: { kind: 'shield_broken' },
              conditionMet: true,
            },
            bossState: {
              archetypeId: fc.archetypeId,
              bossUid: bossUnit.uid,
              phase: 3,
              maxPhases: badMaxPhases as unknown as 2 | 3,
              phaseThresholdsBp: [6500, 3000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: null,
            },
          },
        };
        const vmPhase3 = projectRunStateToViewModel(phase3State, { content: CONTENT_PACK });
        expect(vmPhase3.battle?.bossStage?.maxPhases).toBe(3);
        expect(vmPhase3.battle?.binding?.conditionMet).toBe(true);
        expect(vmPhase3.battle?.binding?.bondConditionLabel ?? '').not.toContain('终阶');
      }
    }
  });
});

// =============================================================================
// 2. Fix 2 (@mon-core [R89-Play-1][P1]):
//    Explore encounter_moved Whisper Masks Unencountered Species & Never Leaks encounterId
// =============================================================================

describe('R69-B1 Fix 2 (@mon-core [R89-Play-1]): encounter_moved masks unencountered species & never leaks raw encounterId', () => {
  it('masks unencountered species by tier (未知夜兽 / 未知精锐 / 未知镇守) and never leaks raw encounterId or species names', () => {
    const base = createRun(69201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const allVisible = base.dungeon.visible.map(() => true);
    const targetPos = { x: Math.min(base.dungeon.width - 1, base.dungeon.playerPos.x + 1), y: base.dungeon.playerPos.y };

    const tierCases: ReadonlyArray<{
      readonly tier: 'common' | 'elite' | 'boss';
      readonly speciesId: string;
      readonly realName: string;
      readonly expectedMask: string;
      readonly aiState: 'chasing' | 'idle';
    }> = [
      { tier: 'common', speciesId: 'seal_tile', realName: '瓦印兽', expectedMask: '未知夜兽', aiState: 'chasing' },
      { tier: 'elite', speciesId: 'corrode_bronze', realName: '铜蚀兽', expectedMask: '未知精锐', aiState: 'chasing' },
      { tier: 'boss', speciesId: 'corrode_fume', realName: '瘴蚀兽', expectedMask: '未知镇守', aiState: 'idle' },
    ];

    for (const tc of tierCases) {
      const state: RunState = {
        ...base,
        tick: 12,
        codex: {
          ...base.codex,
          entries: {
            ...base.codex.entries,
            [tc.speciesId]: {
              speciesId: tc.speciesId,
              seenCount: 0,
              pactedCount: 0,
              discoveredAffixes: [],
            },
          },
        },
        dungeon: {
          ...base.dungeon,
          visible: allVisible,
          encounters: [
            {
              id: `enc_f1_${tc.tier}`,
              speciesId: tc.speciesId,
              tier: tc.tier,
              pos: targetPos,
              aiState: tc.aiState,
              aggroRadius: 3,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: `enc_f1_${tc.tier}`,
            from: base.dungeon.playerPos,
            to: targetPos,
            aiState: tc.aiState,
          },
        ],
      };
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const line = vm.latestEventLine ?? '';
      assertCleanCopy(line, `masked ${tc.tier}`);
      expect(line).toContain(tc.expectedMask);
      expect(line).not.toContain(tc.realName);
      expect(line).not.toContain(`enc_f1_${tc.tier}`);
    }

    // Missing encounter in dungeon.encounters MUST mask as 未知夜兽 and NEVER leak raw encounterId (`enc_f1_3`)
    const missingEncState: RunState = {
      ...base,
      tick: 13,
      dungeon: {
        ...base.dungeon,
        visible: allVisible,
        encounters: [],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_f1_3',
          from: base.dungeon.playerPos,
          to: targetPos,
          aiState: 'chasing',
        },
      ],
    };
    const missingVm = projectRunStateToViewModel(missingEncState, { content: CONTENT_PACK });
    assertCleanCopy(missingVm.latestEventLine, 'missing encounterId');
    expect(missingVm.latestEventLine).toContain('未知夜兽');
    expect(missingVm.latestEventLine).not.toContain('enc_f1_3');

    // Empty/whitespace speciesId on an elite encounter masks by tier (`未知精锐`) & never leaks encounterId
    const blankSpeciesEliteState: RunState = {
      ...base,
      tick: 13,
      dungeon: {
        ...base.dungeon,
        visible: allVisible,
        encounters: [
          {
            id: 'enc_f1_elite_blank',
            speciesId: '   ',
            tier: 'elite',
            pos: targetPos,
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_f1_elite_blank',
          from: base.dungeon.playerPos,
          to: targetPos,
          aiState: 'chasing',
        },
      ],
    };
    const blankEliteVm = projectRunStateToViewModel(blankSpeciesEliteState, {
      content: CONTENT_PACK,
    });
    assertCleanCopy(blankEliteVm.latestEventLine, 'blank speciesId elite');
    expect(blankEliteVm.latestEventLine).toContain('未知精锐');
    expect(blankEliteVm.latestEventLine).not.toContain('enc_f1_elite_blank');

    // Non-finite / negative seenCount & pactedCount in codex entry still masks as undiscovered
    const nanCodexState: RunState = {
      ...base,
      tick: 13,
      codex: {
        ...base.codex,
        entries: {
          ...base.codex.entries,
          seal_tile: {
            speciesId: 'seal_tile',
            seenCount: Number.NaN,
            pactedCount: -2,
            discoveredAffixes: [],
          },
        },
      },
      dungeon: {
        ...base.dungeon,
        visible: allVisible,
        encounters: [
          {
            id: 'enc_f1_nan_codex',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: targetPos,
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_f1_nan_codex',
          from: base.dungeon.playerPos,
          to: targetPos,
          aiState: 'idle',
        },
      ],
    };
    const nanCodexVm = projectRunStateToViewModel(nanCodexState, { content: CONTENT_PACK });
    assertCleanCopy(nanCodexVm.latestEventLine, 'NaN/negative codex entry');
    expect(nanCodexVm.latestEventLine).toContain('未知夜兽');
    expect(nanCodexVm.latestEventLine).not.toContain('瓦印兽');

    // Prototype key speciesId (`toString` / `constructor`) must NOT pass codex lookup as discovered!
    const protoState: RunState = {
      ...base,
      tick: 14,
      dungeon: {
        ...base.dungeon,
        visible: allVisible,
        encounters: [
          {
            id: 'enc_proto',
            speciesId: 'toString',
            tier: 'common',
            pos: targetPos,
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_proto',
          from: base.dungeon.playerPos,
          to: targetPos,
          aiState: 'idle',
        },
      ],
    };
    const protoVm = projectRunStateToViewModel(protoState, { content: CONTENT_PACK });
    assertCleanCopy(protoVm.latestEventLine, 'proto speciesId');
    expect(protoVm.latestEventLine).toContain('未知夜兽');
    expect(protoVm.latestEventLine).not.toContain('toString');
    expect(protoVm.latestEventLine).not.toContain('enc_proto');
  });

  it('reveals species display name once encountered or pacted, and preserves legacy fixtures with absent codex', () => {
    const base = createRun(69202, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const allVisible = base.dungeon.visible.map(() => true);
    const targetPos = { x: Math.min(base.dungeon.width - 1, base.dungeon.playerPos.x + 1), y: base.dungeon.playerPos.y };

    for (const flag of ['seen', 'pacted'] as const) {
      const discoveredState: RunState = {
        ...base,
        tick: 15,
        codex: {
          ...base.codex,
          entries: {
            ...base.codex.entries,
            seal_tile: {
              speciesId: 'seal_tile',
              seenCount: flag === 'seen' ? 1 : 0,
              pactedCount: flag === 'pacted' ? 1 : 0,
              discoveredAffixes: [],
            },
          },
        },
        dungeon: {
          ...base.dungeon,
          visible: allVisible,
          encounters: [
            {
              id: 'enc_tile_seen',
              speciesId: 'seal_tile',
              tier: 'common',
              pos: targetPos,
              aiState: 'chasing',
              aggroRadius: 3,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_tile_seen',
            from: base.dungeon.playerPos,
            to: targetPos,
            aiState: 'chasing',
          },
        ],
      };
      const vm = projectRunStateToViewModel(discoveredState, { content: CONTENT_PACK });
      assertCleanCopy(vm.latestEventLine, `discovered via ${flag}`);
      expect(vm.latestEventLine).toContain('瓦印兽');
      expect(vm.latestEventLine).not.toContain('未知');
    }

    // Legacy synthetic fixture with codex: undefined still resolves species display name
    const legacyNoCodexState: RunState = {
      ...base,
      tick: 16,
      codex: undefined as unknown as RunState['codex'],
      dungeon: {
        ...base.dungeon,
        visible: allVisible,
        encounters: [
          {
            id: 'enc_legacy_tile',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: targetPos,
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_legacy_tile',
          from: base.dungeon.playerPos,
          to: targetPos,
          aiState: 'idle',
        },
      ],
    };
    const legacyVm = projectRunStateToViewModel(legacyNoCodexState, { content: CONTENT_PACK });
    assertCleanCopy(legacyVm.latestEventLine, 'legacy absent codex');
    expect(legacyVm.latestEventLine).toContain('瓦印兽');
  });
});

// =============================================================================
// 3. Fix 3 (@mon-core [R89-Play-2][P1] + R1 #1/#3):
//    Battle shield_broken Guards, Boss Priority, Fainted Suppression & EOT DoT Distinction
// =============================================================================

describe('R69-B1 Fix 3 (@mon-core [R89-Play-2]): battle shield_broken whisper hardening', () => {
  it('Rule 1: guards empty/whitespace/non-string targetUid with neutral 护盾碎裂 (never false-matches "" === "" or prints 破绽大开)', () => {
    const base = enterFirstBattle(69301);
    const emptyAlly = { ...base.party.members[0]!, uid: '' };
    const emptyFoe = { ...base.battle!.enemies[0]!, uid: '' };

    for (const badTargetUid of ['', '   ', undefined, null] as const) {
      const state: RunState = {
        ...base,
        tick: 30,
        party: { ...base.party, members: [emptyAlly, ...base.party.members.slice(1)] },
        battle: { ...base.battle!, enemies: [emptyFoe] },
        lastEvents: [
          { type: 'shield_broken', targetUid: badTargetUid as unknown as string },
        ],
      };
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(vm.latestEventLine).toBe('#30 护盾碎裂');
      expect(vm.latestEventLine).not.toContain('破绽大开');
      expect(vm.latestEventLine).not.toContain('我方');
      expect(vm.latestEventLine).not.toContain('敌兽');
    }

    // Positive control: non-empty unmatched targetUid preserves legacy `#tick 护盾碎裂！破绽大开` (r53 contract)
    const unmatchedNonEmptyVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 31,
        phase: 'explore',
        battle: null,
        lastEvents: [{ type: 'shield_broken', targetUid: 'enemy_gone_1' }],
      },
      { content: CONTENT_PACK },
    );
    expect(unmatchedNonEmptyVm.latestEventLine).toBe('#31 护盾碎裂！破绽大开');
  });

  it('Rule 2: all boss_* headline events ALWAYS beat trailing shield_broken in the same tick', () => {
    const base = enterFirstBattle(69302);
    const allyUid = base.party.members[0]!.uid;
    const enemyUid = base.battle!.enemies[0]!.uid;

    const bossHeadlineEvents: ReadonlyArray<{
      readonly label: string;
      readonly event: SimEvent;
      readonly expectedSubstring: string;
    }> = [
      {
        label: 'boss_appeared',
        event: {
          type: 'boss_appeared',
          encounterId: 'enc_boss_f3',
          speciesId: 'corrode_fume',
          floor: 3,
        },
        expectedSubstring: '镇守现身',
      },
      {
        label: 'boss_phase_changed',
        event: {
          type: 'boss_phase_changed',
          bossUid: enemyUid,
          archetypeId: 'f3_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 20,
          spdDelta: 1,
        },
        expectedSubstring: '镇守转入第 2 阶',
      },
      {
        label: 'boss_charge_started',
        event: {
          type: 'boss_charge_started',
          bossUid: enemyUid,
          ultimateId: 'fume_blight',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 15,
          interruptKinds: ['min_weakness'],
        },
        expectedSubstring: '首领开始蓄力',
      },
      {
        label: 'boss_charge_interrupted',
        event: {
          type: 'boss_charge_interrupted',
          bossUid: enemyUid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 24,
          weaknessApplied: 2,
          vulnerableApplied: 2,
        },
        expectedSubstring: '打断成功',
      },
      {
        label: 'boss_ultimate_unleashed',
        event: {
          type: 'boss_ultimate_unleashed',
          bossUid: enemyUid,
          ultimateId: 'fume_blight',
          element: 'fire',
          totalDamage: 48,
          targetsHit: 2,
        },
        expectedSubstring: '首领倾泻绝技',
      },
      {
        label: 'boss_summoned',
        event: {
          type: 'boss_summoned',
          bossUid: enemyUid,
          speciesId: 'corrode_moss',
          summonedUid: 'summon_1',
          row: 'back',
          scaleBp: 8000,
        },
        expectedSubstring: '唤出增援',
      },
      {
        label: 'boss_element_shifted',
        event: {
          type: 'boss_element_shifted',
          bossUid: enemyUid,
          fromElement: 'earth',
          toElement: 'fire',
          phase: 2,
        },
        expectedSubstring: '五行转相',
      },
      {
        label: 'boss_defeated',
        event: {
          type: 'boss_defeated',
          bossUid: enemyUid,
          archetypeId: 'f3_fume',
          floor: 3,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 20,
          relicRewardGranted: false,
        },
        expectedSubstring: '伏诛退散',
      },
    ];

    for (const tc of bossHeadlineEvents) {
      for (const trailingTargetUid of [allyUid, enemyUid]) {
        const state: RunState = {
          ...base,
          tick: 40,
          lastEvents: [tc.event, { type: 'shield_broken', targetUid: trailingTargetUid }],
        };
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        assertCleanCopy(vm.latestEventLine, `${tc.label} vs shield_broken`);
        expect(vm.latestEventLine).toContain(tc.expectedSubstring);
        expect(vm.latestEventLine).not.toContain('护盾碎裂');
      }
    }
  });

  it('Rule 3 (+ R1 #1): never celebrates shield_broken on a fainted enemy or fainted ally during active battle OR post-battle transition', () => {
    const base = enterFirstBattle(69303);
    const ally = base.party.members[0]!;
    const tpl = base.battle!.enemies[0]!;
    const deadFoe = makeUnit(tpl, 'corrode_salt', { uid: 'foe_dead_salt', row: 'front', hp: 0, maxHp: 50, shield: 0 });
    const liveFoe = makeUnit(tpl, 'seal_tile', { uid: 'foe_live_tile', row: 'back', hp: 48, maxHp: 48, shield: 0 });

    // 3a. Killing attack_resolved + shield_broken + unit_fainted on foe -> reports attack_resolved, NOT 破绽大开!
    const killBlowState: RunState = {
      ...base,
      tick: 51,
      battle: { ...base.battle!, enemies: [deadFoe, liveFoe] },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: ally.uid,
          targetUid: deadFoe.uid,
          skillId: 'basic_strike',
          damage: 22,
          blockedByShield: 4,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'shield_broken', targetUid: deadFoe.uid },
        { type: 'unit_fainted', uid: deadFoe.uid, side: 'enemy' },
      ],
    };
    const killVm = projectRunStateToViewModel(killBlowState, { content: CONTENT_PACK });
    assertCleanCopy(killVm.latestEventLine, 'killing blow shield_broken');
    expect(killVm.latestEventLine).toContain('基础击');
    expect(killVm.latestEventLine).not.toContain('护盾碎裂');
    expect(killVm.latestEventLine).not.toContain('破绽大开');

    // 3b. EOT corrode kill + shield_broken + unit_fainted -> reports status_damage, NOT 破绽大开!
    const dotKillState: RunState = {
      ...base,
      tick: 52,
      battle: { ...base.battle!, enemies: [deadFoe, liveFoe] },
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: deadFoe.uid,
          statusId: 'corrode',
          stacks: 2,
          damage: 4,
          blockedByShield: 2,
          remainingHp: 0,
        },
        { type: 'shield_broken', targetUid: deadFoe.uid },
        { type: 'unit_fainted', uid: deadFoe.uid, side: 'enemy' },
      ],
    };
    const dotKillVm = projectRunStateToViewModel(dotKillState, { content: CONTENT_PACK });
    assertCleanCopy(dotKillVm.latestEventLine, 'dot kill shield_broken');
    expect(dotKillVm.latestEventLine).toContain('蚀渊侵蚀发作');
    expect(dotKillVm.latestEventLine).not.toContain('护盾碎裂');
    expect(dotKillVm.latestEventLine).not.toContain('破绽大开');

    // 3c. Dead enemy in battle.enemies (hp === 0) even without unit_fainted event -> skips dead shield_broken
    const hpZeroNoEventState: RunState = {
      ...killBlowState,
      tick: 53,
      lastEvents: killBlowState.lastEvents.filter((e) => e.type !== 'unit_fainted'),
    };
    const hpZeroVm = projectRunStateToViewModel(hpZeroNoEventState, { content: CONTENT_PACK });
    expect(hpZeroVm.latestEventLine).toContain('基础击');
    expect(hpZeroVm.latestEventLine).not.toContain('护盾碎裂');

    // 3d. Fainted ally in active battle -> skips fainted ally shield_broken
    const deadAllyState: RunState = {
      ...base,
      tick: 54,
      party: {
        ...base.party,
        members: [{ ...ally, hp: 0, shield: 0 }, ...base.party.members.slice(1)],
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: liveFoe.uid,
          targetUid: ally.uid,
          skillId: 'basic_strike',
          damage: 25,
          blockedByShield: 3,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'shield_broken', targetUid: ally.uid },
        { type: 'unit_fainted', uid: ally.uid, side: 'player' },
      ],
    };
    const deadAllyVm = projectRunStateToViewModel(deadAllyState, { content: CONTENT_PACK });
    expect(deadAllyVm.latestEventLine).toContain('基础击');
    expect(deadAllyVm.latestEventLine).not.toContain('护盾碎裂');

    // 3e (R1 #1). Battle-end transition (phase: 'explore', battle: null) when killing blow shattered the last foe's shield:
    // MUST still scan lastEvents for unit_fainted unconditionally and suppress shield_broken!
    const postBattleVictoryState: RunState = {
      ...base,
      tick: 55,
      phase: 'explore',
      battle: null,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: ally.uid,
          targetUid: deadFoe.uid,
          skillId: 'basic_strike',
          damage: 22,
          blockedByShield: 4,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'shield_broken', targetUid: deadFoe.uid },
        { type: 'unit_fainted', uid: deadFoe.uid, side: 'enemy' },
        { type: 'phase_changed', from: 'battle', to: 'explore' },
      ],
    };
    const postVictoryVm = projectRunStateToViewModel(postBattleVictoryState, {
      content: CONTENT_PACK,
    });
    assertCleanCopy(postVictoryVm.latestEventLine, 'post-battle explore shield_broken on fainted foe');
    expect(postVictoryVm.latestEventLine).toContain('基础击');
    expect(postVictoryVm.latestEventLine).not.toContain('护盾碎裂');
    expect(postVictoryVm.latestEventLine).not.toContain('破绽大开');

    // 3f (R1 #1). Gameover transition (phase: 'gameover', battle: null) when party ally died on shield break:
    // Suppresses both via unit_fainted AND via state.party.members hp === 0 check!
    const postBattleGameoverState: RunState = {
      ...base,
      tick: 56,
      phase: 'gameover',
      battle: null,
      party: {
        ...base.party,
        members: base.party.members.map((m) => ({ ...m, hp: 0, shield: 0 })),
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: liveFoe.uid,
          targetUid: ally.uid,
          skillId: 'basic_strike',
          damage: 30,
          blockedByShield: 3,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'shield_broken', targetUid: ally.uid },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const postGameoverVm = projectRunStateToViewModel(postBattleGameoverState, {
      content: CONTENT_PACK,
    });
    assertCleanCopy(postGameoverVm.latestEventLine, 'gameover shield_broken on fainted ally');
    expect(postGameoverVm.latestEventLine).toContain('基础击');
    expect(postGameoverVm.latestEventLine).not.toContain('护盾碎裂');
  });

  it('Rule 4 (+ R1 #3): distinguishes EOT DoT thin-shield shatter (ordered status_damage with blockedByShield > 0) from strip_shield / 0-blocked DoT / direct attack', () => {
    const base = enterFirstBattle(69304);
    const ally = base.party.members[0]!;
    const tpl = base.battle!.enemies[0]!;
    const saltFoe = makeUnit(tpl, 'corrode_salt', {
      uid: 'foe_live_salt',
      row: 'front',
      hp: 40,
      maxHp: 50,
      shield: 0,
    });

    // 4a. EOT DoT thin-shield shatter followed by heal_resolved -> heal_resolved wins (NOT hijacked by shield_broken!)
    const healAfterDotBreak: RunState = {
      ...base,
      tick: 61,
      battle: { ...base.battle!, enemies: [saltFoe] },
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: saltFoe.uid,
          statusId: 'corrode',
          stacks: 1,
          damage: 1,
          blockedByShield: 2,
          remainingHp: 40,
        },
        { type: 'shield_broken', targetUid: saltFoe.uid },
        {
          type: 'heal_resolved',
          actorUid: ally.uid,
          targetUid: ally.uid,
          amount: 14,
          resultingHp: ally.maxHp,
        },
      ],
    };
    const healWinVm = projectRunStateToViewModel(healAfterDotBreak, { content: CONTENT_PACK });
    assertCleanCopy(healWinVm.latestEventLine, 'heal beats EOT DoT shield break');
    expect(healWinVm.latestEventLine).toContain('休整回复 +14');
    expect(healWinVm.latestEventLine).not.toContain('破绽大开');

    // 4b. Standalone EOT DoT thin-shield shatter (preceding status_damage with blockedByShield > 0, NO attack_resolved hitting foe) -> 薄盾蚀碎 (NOT 破绽大开!)
    const dotThinBreak: RunState = {
      ...base,
      tick: 62,
      battle: { ...base.battle!, enemies: [saltFoe] },
      lastEvents: [
        {
          type: 'heal_resolved',
          actorUid: ally.uid,
          targetUid: ally.uid,
          amount: 12,
          resultingHp: ally.maxHp,
        },
        {
          type: 'status_damage',
          targetUid: saltFoe.uid,
          statusId: 'corrode',
          stacks: 1,
          damage: 1,
          blockedByShield: 2,
          remainingHp: 40,
        },
        { type: 'shield_broken', targetUid: saltFoe.uid },
      ],
    };
    const dotBreakVm = projectRunStateToViewModel(dotThinBreak, { content: CONTENT_PACK });
    assertCleanCopy(dotBreakVm.latestEventLine, 'EOT DoT thin shield shatter');
    expect(dotBreakVm.latestEventLine).toBe('#62 敌兽「盐蚀兽」薄盾蚀碎');
    expect(dotBreakVm.latestEventLine).not.toContain('破绽大开');

    // 4c. Positive control: direct attack_resolved hitting saltFoe + shield_broken -> preserves full 护盾碎裂！破绽大开!
    const directBreak: RunState = {
      ...base,
      tick: 63,
      battle: { ...base.battle!, enemies: [saltFoe] },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: ally.uid,
          targetUid: saltFoe.uid,
          skillId: 'basic_strike',
          damage: 10,
          blockedByShield: 6,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'shield_broken', targetUid: saltFoe.uid },
        {
          type: 'heal_resolved',
          actorUid: ally.uid,
          targetUid: ally.uid,
          amount: 6,
          resultingHp: ally.maxHp,
        },
      ],
    };
    const directBreakVm = projectRunStateToViewModel(directBreak, { content: CONTENT_PACK });
    assertCleanCopy(directBreakVm.latestEventLine, 'direct break keeps headline');
    expect(directBreakVm.latestEventLine).toBe('#63 敌兽「盐蚀兽」护盾碎裂！破绽大开');

    // 4d. pact_resolved beats EOT DoT thin-shield shatter on living enemy
    const pactBeatsDotBreak: RunState = {
      ...base,
      tick: 64,
      battle: { ...base.battle!, enemies: [saltFoe] },
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: 'corrode_salt',
          succeeded: false,
          chanceBp: 4200,
          enraged: true,
        },
        {
          type: 'status_damage',
          targetUid: saltFoe.uid,
          statusId: 'corrode',
          stacks: 1,
          damage: 1,
          blockedByShield: 2,
          remainingHp: 40,
        },
        { type: 'shield_broken', targetUid: saltFoe.uid },
      ],
    };
    const pactBeatsDotVm = projectRunStateToViewModel(pactBeatsDotBreak, { content: CONTENT_PACK });
    assertCleanCopy(pactBeatsDotVm.latestEventLine, 'pact beats EOT DoT thin-shield shatter');
    expect(pactBeatsDotVm.latestEventLine).toContain('结契未果');
    expect(pactBeatsDotVm.latestEventLine).not.toContain('破绽大开');

    // 4e (R1 #3). Active strip_shield (no attack_resolved) breaks shield BEFORE later EOT corrode tick
    // (blockedByShield: 0, or even > 0 after re-shield): MUST NOT be misclassified as 薄盾蚀碎!
    const stripShieldThenDot: RunState = {
      ...base,
      tick: 65,
      battle: { ...base.battle!, enemies: [saltFoe] },
      lastEvents: [
        { type: 'shield_broken', targetUid: saltFoe.uid },
        {
          type: 'status_damage',
          targetUid: saltFoe.uid,
          statusId: 'corrode',
          stacks: 1,
          damage: 3,
          blockedByShield: 0,
          remainingHp: 40,
        },
      ],
    };
    const stripShieldVm = projectRunStateToViewModel(stripShieldThenDot, { content: CONTENT_PACK });
    assertCleanCopy(stripShieldVm.latestEventLine, 'strip_shield before EOT status_damage');
    expect(stripShieldVm.latestEventLine).toBe('#65 敌兽「盐蚀兽」护盾碎裂！破绽大开');

    // 4f (R1 #3). Active strip_shield AFTER a 0-shield-blocked status_damage (e.g., ember_recoil or bare-HP corrode)
    // or non-finite blockedByShield MUST NOT be misclassified as 薄盾蚀碎!
    for (const nonShieldBlocked of [0, -2, Number.NaN] as const) {
      const zeroBlockedPrecedingDot: RunState = {
        ...base,
        tick: 66,
        battle: { ...base.battle!, enemies: [saltFoe] },
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: saltFoe.uid,
            statusId: 'corrode',
            stacks: 1,
            damage: 3,
            blockedByShield: nonShieldBlocked,
            remainingHp: 40,
          },
          { type: 'shield_broken', targetUid: saltFoe.uid },
          {
            type: 'heal_resolved',
            actorUid: ally.uid,
            targetUid: ally.uid,
            amount: 5,
            resultingHp: ally.maxHp,
          },
        ],
      };
      const zeroBlockedVm = projectRunStateToViewModel(zeroBlockedPrecedingDot, {
        content: CONTENT_PACK,
      });
      assertCleanCopy(
        zeroBlockedVm.latestEventLine,
        `strip_shield after status_damage(blockedByShield=${String(nonShieldBlocked)})`,
      );
      expect(zeroBlockedVm.latestEventLine).toBe('#66 敌兽「盐蚀兽」护盾碎裂！破绽大开');
    }

    // 4g (R1 #3). Out-of-order status_damage(blockedByShield: 2) AFTER shield_broken MUST NOT retroactively
    // reclassify the earlier strip_shield break as 薄盾蚀碎!
    const laterShieldedDot: RunState = {
      ...base,
      tick: 67,
      battle: { ...base.battle!, enemies: [saltFoe] },
      lastEvents: [
        {
          type: 'heal_resolved',
          actorUid: ally.uid,
          targetUid: ally.uid,
          amount: 5,
          resultingHp: ally.maxHp,
        },
        { type: 'shield_broken', targetUid: saltFoe.uid },
        {
          type: 'status_damage',
          targetUid: saltFoe.uid,
          statusId: 'corrode',
          stacks: 1,
          damage: 1,
          blockedByShield: 2,
          remainingHp: 40,
        },
      ],
    };
    const laterShieldedDotVm = projectRunStateToViewModel(laterShieldedDot, {
      content: CONTENT_PACK,
    });
    assertCleanCopy(laterShieldedDotVm.latestEventLine, 'strip_shield before later shielded status_damage');
    expect(laterShieldedDotVm.latestEventLine).toBe('#67 敌兽「盐蚀兽」护盾碎裂！破绽大开');
  });
});
