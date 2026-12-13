import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BattleState,
  type BossArchetypeId,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanCoachCopy(stepTag: string, text: string, label: string): void {
  const combined = `${stepTag} ${text}`;
  expect(findForbiddenTerm(combined), `${label}: forbidden term`).toBeNull();
  expect(combined, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(combined, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(combined, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(combined, `${label}: leaked undefined`).not.toContain('undefined');
  expect(combined, `${label}: leaked NaN`).not.toContain('NaN');
  expect(
    text.length,
    `${label}: coach text exceeds 90 chars (${text.length}): "${text}"`,
  ).toBeLessThanOrEqual(90);
}

function assertNoPactLeak(text: string, label: string): void {
  expect(text, `${label}: leaked [P]`).not.toContain('[P]');
  expect(text, `${label}: leaked 结契`).not.toContain('结契');
  expect(text, `${label}: leaked 解锁`).not.toContain('解锁');
  expect(text, `${label}: leaked 若欲结契`).not.toContain('若欲结契');
  expect(text, `${label}: leaked 后方可结契`).not.toContain('后方可结契');
}

function enterFirstBattle(
  seed = 18003,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_rust' },
    { speciesId: 'echo_eave' },
  ],
  maxFloors = 5,
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, {
    starterParty,
    maxFloors,
    content,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let route: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      route = cur.path;
      break;
    }
    for (const stepDir of dirs) {
      const nx = cur.x + stepDir.dx;
      const ny = cur.y + stepDir.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        q.push({ x: nx, y: ny, path: [...cur.path, stepDir.dir] });
      }
    }
  }
  for (const dir of route) {
    const next = step(state, { type: 'move', dir }, content);
    if (next.phase === 'battle') return next;
    state = next;
  }
  throw new Error('Failed to enter battle');
}

function makeUnit(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
  content: ContentPack = CONTENT_PACK,
): CreatureInstance {
  const sp = content.species.find((s) => s.id === speciesId);
  if (!sp) throw new Error(`Unknown species: ${speciesId}`);
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 5,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

interface BossCoachFixtureOptions {
  readonly archetypeId: BossArchetypeId;
  readonly bossSpeciesId: string;
  readonly bossElement?: CreatureInstance['element'];
  readonly floor?: number;
  readonly maxFloors?: number;
  readonly phase?: 1 | 2 | 3;
  readonly maxPhases?: 2 | 3;
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossShield?: number;
  readonly bossWeakness?: number;
  readonly bossShieldBroken?: boolean;
  readonly charge?: {
    readonly remainingTurns?: number;
    readonly pierceShield?: boolean;
    readonly targetRow?: 'front' | 'back' | 'all';
    readonly interruptKinds: readonly (
      | 'shield_break'
      | 'counter_element'
      | 'min_weakness'
      | 'charge_lock'
      | 'clear_adds'
    )[];
  } | null;
  readonly adds?: readonly CreatureInstance[];
  readonly bossPosition?: number;
  readonly pactTargetUid?: string;
  readonly pactConditionMet?: boolean;
  readonly pactChanceBp?: number;
  readonly pactAttempts?: number;
  readonly maxPactAttempts?: number;
  readonly party: readonly CreatureInstance[];
  readonly selectedTargetIndex?: number;
  readonly skillCooldowns?: Readonly<Record<string, number>>;
}

function buildBossCoachFixture(opts: BossCoachFixtureOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
  readonly bossUid: string;
} {
  const maxFloors = opts.maxFloors ?? 5;
  const base = enterFirstBattle(
    18003,
    [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_rust' }, { speciesId: 'echo_eave' }],
    Math.max(1, maxFloors),
    CONTENT_PACK,
  );
  const spec = getBossArchetypeSpec(opts.archetypeId);
  const bossSpecies = CONTENT_PACK.species.find((s) => s.id === opts.bossSpeciesId);
  if (!bossSpecies) throw new Error(`Unknown boss species: ${opts.bossSpeciesId}`);

  const maxPhases = opts.maxPhases ?? (spec?.maxPhases === 3 ? 3 : 2);
  const phase = opts.phase ?? maxPhases;
  const bossMaxHp = opts.bossMaxHp ?? 200;
  const bossHp = opts.bossHp ?? 140;
  const bossShield = opts.bossShield ?? 24;
  const bossShieldBroken = opts.bossShieldBroken ?? false;
  const bossUid = 'boss_r19_0';

  const boss = makeUnit(opts.bossSpeciesId, bossUid, 'front', {
    element: opts.bossElement ?? bossSpecies.element,
    hp: bossHp,
    maxHp: bossMaxHp,
    shield: bossShield,
    weakness: opts.bossWeakness ?? 0,
    atk: 24,
    def: 12,
    spd: 6,
  });

  const adds =
    opts.adds ?? [
      makeUnit('corrode_moss', 'add_r19_1', 'back', {
        hp: 60,
        maxHp: 60,
        shield: 12,
        spd: 5,
      }),
    ];
  const bossPos = Math.max(0, Math.min(adds.length, opts.bossPosition ?? 0));
  const enemies = [...adds.slice(0, bossPos), boss, ...adds.slice(bossPos)];

  const bondCondition = bossSpecies.bondCondition ?? { kind: 'shield_broken' as const };
  const phaseLocked = phase < maxPhases;
  const computedConditionMet =
    opts.pactConditionMet ??
    (!phaseLocked &&
      (bondCondition.kind === 'none'
        ? true
        : bondCondition.kind === 'hp_below_pct'
          ? bossHp * 100 < bossMaxHp * (bondCondition.value ?? 50)
          : bondCondition.kind === 'min_weakness'
            ? boss.weakness >= (bondCondition.value ?? 2)
            : bossShieldBroken));

  const templateCharge = spec?.phaseCharges[phase] ?? spec?.phaseCharges[1];
  const chargeObj =
    opts.charge != null
      ? {
          ultimateId: templateCharge?.ultimateId ?? 'abyss_flood',
          element: boss.element,
          targetRow: opts.charge.targetRow ?? templateCharge?.targetRow ?? 'all',
          basePower: templateCharge?.basePower ?? 140,
          pierceShield: opts.charge.pierceShield ?? templateCharge?.pierceShield ?? false,
          remainingTurns: opts.charge.remainingTurns ?? 2,
          totalTurns: 2,
          interruptKinds: [...opts.charge.interruptKinds],
          backlashDamageBp: templateCharge?.backlashDamageBp ?? 800,
          backlashWeakness: templateCharge?.backlashWeakness ?? 2,
          backlashVulnerable: templateCharge?.backlashVulnerable ?? 1,
        }
      : null;

  const pactTargetUid = opts.pactTargetUid ?? bossUid;
  const battle: BattleState = {
    ...base.battle!,
    turn: 4,
    isBoss: true,
    encounterId: `enc_${opts.archetypeId}`,
    enemies,
    enemyIntents: [],
    skillCooldowns: { ...(opts.skillCooldowns ?? {}) },
    enemyShieldBroken: bossShieldBroken,
    brokenEnemyUids: bossShieldBroken ? [bossUid] : [],
    pactTargetUid,
    pactAttempts: opts.pactAttempts ?? 0,
    maxPactAttempts: opts.maxPactAttempts ?? 2,
    pactFactors: {
      ...base.battle!.pactFactors,
      weakness: boss.weakness,
      chanceBp: opts.pactChanceBp ?? 5500,
      bondCondition: pactTargetUid === bossUid ? bondCondition : null,
      conditionMet: pactTargetUid === bossUid ? computedConditionMet : true,
    },
    bossState: {
      archetypeId: opts.archetypeId,
      bossUid,
      phase,
      maxPhases,
      phaseThresholdsBp: maxPhases === 3 ? [6500, 3000] : [5000],
      turnsSinceCharge: 0,
      summonCount: adds.length,
      charge: chargeObj,
    },
  };

  const state: RunState = {
    ...base,
    floor: opts.floor ?? (maxPhases === 3 ? 5 : 3),
    maxFloors,
    relics: [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [...opts.party],
    },
    battle,
  };

  const vm = projectRunStateToViewModel(state, {
    content: CONTENT_PACK,
    selectedTargetIndex: opts.selectedTargetIndex ?? bossPos,
  });

  return { state, vm, bossUid };
}

describe('Commit 24 (R19 #2 [P1] + R19 #4 [P2]): Coach bench strip off-target [Tab] guidance & final-floor Priority 3 copy', () => {
  const generatedCopies: Array<{
    readonly label: string;
    readonly stepTag: string;
    readonly text: string;
  }> = [];

  describe('0. Live sim proof: switching in a bench ally preserves off-target selection on the add', () => {
    it('proves single-target bench strip hits the add if targetIndex stays on add (1), hits boss only after retargeting (0), whereas AoE bench strip strips boss even while targeting add (1)', () => {
      const neutralLead = makeUnit('seal_stele', 'ally_lead_0', 'front', {
        hp: 130,
        maxHp: 130,
        spd: 20,
        skillIds: ['seal_bulwark'],
      });
      const singleBench = makeUnit('corrode_rust', 'ally_single_1', 'back', {
        hp: 130,
        maxHp: 130,
        spd: 20,
        skillIds: ['corrode_rend'], // single-target strip 14
      });
      const aoeBench = makeUnit('echo_tide', 'ally_aoe_2', 'back', {
        hp: 130,
        maxHp: 130,
        spd: 20,
        skillIds: ['echo_surge'], // AoE strip 8
      });

      const fixture = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossShield: 8,
        bossShieldBroken: false,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [neutralLead, singleBench, aoeBench],
        selectedTargetIndex: 1,
      });

      // Switch to [2] corrode_rust (single-target strip), then cast with preserved targetIndex=1 (add)
      const afterSwitchSingle = step(
        fixture.state,
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(afterSwitchSingle.party.activeIndex).toBe(1);
      const castOnAdd = step(
        afterSwitchSingle,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CONTENT_PACK,
      );
      expect(castOnAdd.battle?.enemies[0]?.shield).toBe(8); // Boss shield untouched!
      expect(castOnAdd.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);

      // Retarget to Boss (targetIndex=0) -> breaks boss shield & interrupts charge!
      const castOnBoss = step(
        afterSwitchSingle,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(castOnBoss.battle?.enemies[0]?.shield).toBe(0);
      expect(
        castOnBoss.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'shield_break',
        ),
      ).toBe(true);

      // Control: Switch to [3] echo_tide (AoE strip), cast while targetIndex stays 1 (add) -> strips Boss shield anyway!
      const afterSwitchAoe = step(
        fixture.state,
        { type: 'switch_active', memberIndex: 2 },
        CONTENT_PACK,
      );
      expect(afterSwitchAoe.party.activeIndex).toBe(2);
      const castAoeOnAdd = step(
        afterSwitchAoe,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CONTENT_PACK,
      );
      expect(castAoeOnAdd.battle?.enemies[0]?.shield).toBe(0);
      expect(
        castAoeOnAdd.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'shield_break',
        ),
      ).toBe(true);
    });
  });

  describe('1. R19 #2 [P1] Priority 0.5 (charging boss shield_break): bench strip off-target [Tab] guidance', () => {
    const neutralLead = makeUnit('seal_stele', 'ally_p05_lead', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const singleStripBench = makeUnit('corrode_rust', 'ally_p05_rust', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['corrode_rend'],
    });
    const aoeStripBench = makeUnit('echo_tide', 'ally_p05_tide', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['echo_surge'],
    });

    it('1a (1 living add, off-target, single-target bench): injects 后按 [Tab] 切回镇守， with no 连按 [Tab]', () => {
      const { state, vm } = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, pierceShield: false, interruptKinds: ['shield_break'] },
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 1,
      });
      expect(vm.battle?.binding?.targetInstanceId).toBe('add_r19_1');
      const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK, true);
      expect(hint).not.toBeNull();
      expect(hint!.stepTag).toBe('蓄力打断');
      expect(hint!.highlightAction).toBeNull();
      expect(hint!.text).toContain('[2]');
      expect(hint!.text).toContain('锈蚀兽');
      expect(hint!.text).toContain('后按 [Tab] 切回镇守，');
      expect(hint!.text).not.toContain('连按 [Tab]');
      expect(hint!.text).toContain('锈牙裂甲');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, '1a P0.5 1-add single bench');
      generatedCopies.push({ label: '1a', stepTag: hint!.stepTag, text: hint!.text });
    });

    it('1b (2 living adds, bilateral [Tab] state machine): 2 tabs away -> 后点击镇守或连按 [Tab] 切回镇守，; 1 tab away -> 后按 [Tab] 切回镇守，; on boss -> no [Tab]', () => {
      const twoAdds = [
        makeUnit('corrode_moss', 'add_r19_1', 'back', { hp: 60, maxHp: 60 }),
        makeUnit('corrode_thorn', 'add_r19_2', 'back', { hp: 60, maxHp: 60 }),
      ];
      for (const pierceShield of [false, true] as const) {
        const baseFix = buildBossCoachFixture({
          archetypeId: 'f5_warden_brazier',
          bossSpeciesId: 'ember_brazier',
          bossElement: 'water',
          floor: 5,
          phase: 2,
          maxPhases: 3,
          bossShield: 28,
          charge: { remainingTurns: 2, pierceShield, interruptKinds: ['shield_break'] },
          adds: twoAdds,
          party: [neutralLead, singleStripBench],
          selectedTargetIndex: 1, // targeting add1 -> 2 tabs to boss
        });
        const hTwoTabs = resolveBossBattleTacticalHint(
          baseFix.state,
          baseFix.vm,
          CONTENT_PACK,
          true,
        );
        expect(hTwoTabs, `pierce=${pierceShield} 2 tabs`).not.toBeNull();
        expect(hTwoTabs!.stepTag).toBe('蓄力打断');
        expect(hTwoTabs!.highlightAction).toBeNull();
        expect(hTwoTabs!.text).toContain('后点击镇守或连按 [Tab] 切回镇守，');
        expect(hTwoTabs!.text).toContain('锈牙裂甲');
        assertCleanCoachCopy(
          hTwoTabs!.stepTag,
          hTwoTabs!.text,
          `1b P0.5 2-add add1 pierce=${pierceShield}`,
        );
        generatedCopies.push({
          label: `1b-add1-p${pierceShield ? 1 : 0}`,
          stepTag: hTwoTabs!.stepTag,
          text: hTwoTabs!.text,
        });

        // After 1 [Tab] -> now on add2 (index 2) -> 1 tab wraps directly to boss!
        const vmOnAdd2 = projectRunStateToViewModel(baseFix.state, {
          content: CONTENT_PACK,
          selectedTargetIndex: 2,
        });
        const hOneTab = resolveBossBattleTacticalHint(baseFix.state, vmOnAdd2, CONTENT_PACK, true);
        expect(hOneTab, `pierce=${pierceShield} 1 tab`).not.toBeNull();
        expect(hOneTab!.text).toContain('后按 [Tab] 切回镇守，');
        expect(hOneTab!.text).not.toContain('连按 [Tab]');
        assertCleanCoachCopy(
          hOneTab!.stepTag,
          hOneTab!.text,
          `1b P0.5 2-add add2 pierce=${pierceShield}`,
        );
        generatedCopies.push({
          label: `1b-add2-p${pierceShield ? 1 : 0}`,
          stepTag: hOneTab!.stepTag,
          text: hOneTab!.text,
        });

        // After 2nd [Tab] -> on boss (index 0) -> NO [Tab]!
        const vmOnBoss = projectRunStateToViewModel(baseFix.state, {
          content: CONTENT_PACK,
          selectedTargetIndex: 0,
        });
        const hOnBoss = resolveBossBattleTacticalHint(baseFix.state, vmOnBoss, CONTENT_PACK, true);
        expect(hOnBoss, `pierce=${pierceShield} on boss`).not.toBeNull();
        expect(hOnBoss!.text).not.toContain('[Tab]');
        expect(hOnBoss!.text).toContain('锈牙裂甲');
        assertCleanCoachCopy(
          hOnBoss!.stepTag,
          hOnBoss!.text,
          `1b P0.5 2-add boss pierce=${pierceShield}`,
        );
      }
    });

    it('1c (controls): AoE bench strip off-target & single-target bench strip on-target inject NO [Tab] noise', () => {
      // Control A: AoE bench strip while targeting add -> NO [Tab]!
      const aoeFix = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [neutralLead, aoeStripBench],
        selectedTargetIndex: 1,
      });
      const hAoe = resolveBossBattleTacticalHint(aoeFix.state, aoeFix.vm, CONTENT_PACK, true);
      expect(hAoe).not.toBeNull();
      expect(hAoe!.stepTag).toBe('蓄力打断');
      expect(hAoe!.text).toContain('[2]');
      expect(hAoe!.text).toContain('暗汐低鸣');
      expect(hAoe!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hAoe!.stepTag, hAoe!.text, '1c P0.5 AoE bench off-target');
      generatedCopies.push({ label: '1c-aoe', stepTag: hAoe!.stepTag, text: hAoe!.text });

      // Control B: Single-target bench strip while already targeting boss -> NO [Tab]!
      const onTargetFix = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 0,
      });
      const hOnTarget = resolveBossBattleTacticalHint(
        onTargetFix.state,
        onTargetFix.vm,
        CONTENT_PACK,
        true,
      );
      expect(hOnTarget).not.toBeNull();
      expect(hOnTarget!.text).toContain('锈牙裂甲');
      expect(hOnTarget!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hOnTarget!.stepTag, hOnTarget!.text, '1c P0.5 single bench on-target');
    });

    it('1d (AoE preference when off-target): dual-skill echo_cymbal picks AoE 双钹裂空 and uncountered AoE bench [3] beats single-target [2] with NO [Tab]', () => {
      const cymbalBench = makeUnit('echo_cymbal', 'ally_p05_cymbal', 'back', {
        hp: 140,
        maxHp: 140,
        skillIds: ['echo_clash', 'echo_cymbal_wave'],
      });
      const cymbalFix = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [neutralLead, cymbalBench],
        selectedTargetIndex: 1,
      });
      const hCymbal = resolveBossBattleTacticalHint(
        cymbalFix.state,
        cymbalFix.vm,
        CONTENT_PACK,
        true,
      );
      expect(hCymbal).not.toBeNull();
      expect(hCymbal!.text).toContain('双钹裂空');
      expect(hCymbal!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hCymbal!.stepTag, hCymbal!.text, '1d P0.5 dual-skill cymbal AoE');

      // [2] single-target uncountered + [3] AoE uncountered while off-target -> prefers [3] AoE!
      const bothBenchFix = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [neutralLead, singleStripBench, aoeStripBench],
        selectedTargetIndex: 1,
      });
      const hBoth = resolveBossBattleTacticalHint(
        bothBenchFix.state,
        bothBenchFix.vm,
        CONTENT_PACK,
        true,
      );
      expect(hBoth).not.toBeNull();
      expect(hBoth!.text).toContain('[3]');
      expect(hBoth!.text).toContain('暗汐低鸣');
      expect(hBoth!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hBoth!.stepTag, hBoth!.text, '1d P0.5 AoE bench beats single bench');
    });
  });

  describe('2. R19 #2 [P1] Priority 1 (unbroken boss shield): bench strip off-target [Tab] guidance across all branches', () => {
    const neutralLead = makeUnit('seal_stele', 'ally_p1_lead', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const singleStripBench = makeUnit('corrode_rust', 'ally_p1_rust', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['corrode_rend'],
    });
    const aoeStripBench = makeUnit('echo_tide', 'ally_p1_tide', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['echo_surge'],
    });
    const twoAdds = [
      makeUnit('corrode_moss', 'add_r19_1', 'back', { hp: 60, maxHp: 60 }),
      makeUnit('corrode_thorn', 'add_r19_2', 'back', { hp: 60, maxHp: 60 }),
    ];

    it('2a (shield_broken boss, final & phase-locked, 1 add vs 2 adds): guides exact [Tab] retargeting after bench switch', () => {
      for (const phase of [1, 2] as const) {
        // 1 living add -> single [Tab]
        const oneAddFix = buildBossCoachFixture({
          archetypeId: 'f3_abyss',
          bossSpeciesId: 'seal_edict',
          phase,
          maxPhases: 2,
          bossShield: 24,
          bossShieldBroken: false,
          party: [neutralLead, singleStripBench],
          selectedTargetIndex: 1,
        });
        const h1 = resolveBossBattleTacticalHint(oneAddFix.state, oneAddFix.vm, CONTENT_PACK, true);
        expect(h1).not.toBeNull();
        expect(h1!.stepTag).toBe('镇守破盾');
        expect(h1!.highlightAction).toBeNull();
        expect(h1!.text).toContain('后按 [Tab] 切回镇守，');
        expect(h1!.text).not.toContain('连按 [Tab]');
        expect(h1!.text).toContain('锈牙裂甲');
        if (phase === 1) {
          expect(h1!.text).toContain('终阶');
        } else {
          expect(h1!.text).toContain('解锁 [P] 结契');
        }
        assertCleanCoachCopy(h1!.stepTag, h1!.text, `2a P1 seal_edict phase=${phase} 1-add`);
        generatedCopies.push({ label: `2a-p${phase}-1add`, stepTag: h1!.stepTag, text: h1!.text });

        // 2 living adds targeting add1 -> multi [Tab]
        const twoAddFix = buildBossCoachFixture({
          archetypeId: 'f3_abyss',
          bossSpeciesId: 'seal_edict',
          phase,
          maxPhases: 2,
          bossShield: 24,
          bossShieldBroken: false,
          adds: twoAdds,
          party: [neutralLead, singleStripBench],
          selectedTargetIndex: 1,
        });
        const h2 = resolveBossBattleTacticalHint(twoAddFix.state, twoAddFix.vm, CONTENT_PACK, true);
        expect(h2).not.toBeNull();
        expect(h2!.text).toContain('后点击镇守或连按 [Tab] 切回镇守，');
        expect(h2!.text).toContain('锈牙裂甲');
        assertCleanCoachCopy(h2!.stepTag, h2!.text, `2a P1 seal_edict phase=${phase} 2-add`);
        generatedCopies.push({ label: `2a-p${phase}-2add`, stepTag: h2!.stepTag, text: h2!.text });
      }
    });

    it('2b (0 pact attempts & unmet non-shield bond, phase-locked & final, 1 add & 2 adds): concise <= 90 chars with zero pact leak on 0 attempts', () => {
      // 0 pact attempts remaining
      const zeroPact1 = buildBossCoachFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        phase: 2,
        maxPhases: 2,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false,
        pactAttempts: 2,
        maxPactAttempts: 2,
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 1,
      });
      const hZero1 = resolveBossBattleTacticalHint(
        zeroPact1.state,
        zeroPact1.vm,
        CONTENT_PACK,
        true,
      );
      expect(hZero1).not.toBeNull();
      expect(hZero1!.text).toContain('后按 [Tab] 切回镇守，');
      expect(hZero1!.text).toContain('集中攻破');
      assertNoPactLeak(hZero1!.text, '2b 0-attempts 1-add');
      assertCleanCoachCopy(hZero1!.stepTag, hZero1!.text, '2b 0-attempts 1-add');
      generatedCopies.push({ label: '2b-zero-1add', stepTag: hZero1!.stepTag, text: hZero1!.text });

      const zeroPact2 = buildBossCoachFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        phase: 2,
        maxPhases: 2,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false,
        pactAttempts: 2,
        maxPactAttempts: 2,
        adds: twoAdds,
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 1,
      });
      const hZero2 = resolveBossBattleTacticalHint(
        zeroPact2.state,
        zeroPact2.vm,
        CONTENT_PACK,
        true,
      );
      expect(hZero2).not.toBeNull();
      expect(hZero2!.text).toContain('后点击镇守或连按 [Tab] 切回镇守，');
      assertNoPactLeak(hZero2!.text, '2b 0-attempts 2-add');
      assertCleanCoachCopy(hZero2!.stepTag, hZero2!.text, '2b 0-attempts 2-add');
      generatedCopies.push({ label: '2b-zero-2add', stepTag: hZero2!.stepTag, text: hZero2!.text });

      // Unmet non-shield bond (ember_kiln hp 80% >= 50%, Phase 1/2 locked — worst-case length!)
      for (const isTwoAdds of [false, true] as const) {
        const unmetFix = buildBossCoachFixture({
          archetypeId: 'f3_kiln',
          bossSpeciesId: 'ember_kiln',
          phase: 1,
          maxPhases: 2,
          bossHp: 160,
          bossMaxHp: 200,
          bossShield: 24,
          bossShieldBroken: false,
          adds: isTwoAdds ? twoAdds : undefined,
          party: [neutralLead, singleStripBench],
          selectedTargetIndex: 1,
        });
        const hUnmet = resolveBossBattleTacticalHint(
          unmetFix.state,
          unmetFix.vm,
          CONTENT_PACK,
          true,
        );
        expect(hUnmet).not.toBeNull();
        expect(hUnmet!.text).toContain(
          isTwoAdds ? '后点击镇守或连按 [Tab] 切回镇守，' : '后按 [Tab] 切回镇守，',
        );
        expect(hUnmet!.text).toContain('50%');
        expect(hUnmet!.text).toContain('并压入终阶');
        expect(hUnmet!.text).not.toContain('[P]');
        assertCleanCoachCopy(
          hUnmet!.stepTag,
          hUnmet!.text,
          `2b unmet hp_below_pct locked ${isTwoAdds ? '2-add' : '1-add'}`,
        );
        generatedCopies.push({
          label: `2b-unmet-${isTwoAdds ? '2add' : '1add'}`,
          stepTag: hUnmet!.stepTag,
          text: hUnmet!.text,
        });
      }
    });

    it('2c (metRealNonShieldBondOffTarget): single-target bench gates BOTH [P] and [2] behind upfront [Tab] (1-add vs 2-add), while AoE bench uses 直接按 [2]', () => {
      // Single-target bench with 1 add
      const single1 = buildBossCoachFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        phase: 2,
        maxPhases: 2,
        bossWeakness: 2, // >= 2 MET
        bossShield: 22,
        bossShieldBroken: false,
        pactTargetUid: 'add_r19_1',
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 1,
      });
      const hSingle1 = resolveBossBattleTacticalHint(single1.state, single1.vm, CONTENT_PACK, true);
      expect(hSingle1).not.toBeNull();
      expect(hSingle1!.text).toContain('先按 [Tab] 切回镇守，即可按 [P] 尝试结契，或再按 [2]');
      expect(hSingle1!.text).not.toContain('连按 [Tab]');
      assertCleanCoachCopy(hSingle1!.stepTag, hSingle1!.text, '2c met off-target single 1-add');
      generatedCopies.push({ label: '2c-single-1add', stepTag: hSingle1!.stepTag, text: hSingle1!.text });

      // Single-target bench with 2 adds (targeting add1 -> 2 tabs away)
      const single2 = buildBossCoachFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        phase: 2,
        maxPhases: 2,
        bossWeakness: 2,
        bossShield: 22,
        bossShieldBroken: false,
        pactTargetUid: 'add_r19_1',
        adds: twoAdds,
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 1,
      });
      const hSingle2 = resolveBossBattleTacticalHint(single2.state, single2.vm, CONTENT_PACK, true);
      expect(hSingle2).not.toBeNull();
      expect(hSingle2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守，即可按 [P] 尝试结契，或再按 [2]');
      assertCleanCoachCopy(hSingle2!.stepTag, hSingle2!.text, '2c met off-target single 2-add');
      generatedCopies.push({ label: '2c-single-2add', stepTag: hSingle2!.stepTag, text: hSingle2!.text });

      // AoE bench with 1 add -> [Tab] only for [P], 直接按 [2] for AoE!
      const aoe1 = buildBossCoachFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        phase: 2,
        maxPhases: 2,
        bossWeakness: 2,
        bossShield: 22,
        bossShieldBroken: false,
        pactTargetUid: 'add_r19_1',
        party: [neutralLead, aoeStripBench],
        selectedTargetIndex: 1,
      });
      const hAoe1 = resolveBossBattleTacticalHint(aoe1.state, aoe1.vm, CONTENT_PACK, true);
      expect(hAoe1).not.toBeNull();
      expect(hAoe1!.text).toContain('先按 [Tab] 切回镇守即可按 [P] 尝试结契，或直接按 [2]');
      expect(hAoe1!.text).toContain('暗汐低鸣');
      assertCleanCoachCopy(hAoe1!.stepTag, hAoe1!.text, '2c met off-target AoE 1-add');
      generatedCopies.push({ label: '2c-aoe-1add', stepTag: hAoe1!.stepTag, text: hAoe1!.text });
    });

    it('2d (non-first bossUid & controls): [add1, boss, add2] uses exact cyclic tab distance, while AoE off-target & on-target controls emit NO [Tab]', () => {
      // Non-first boss at index 1: [add1, boss, add2]
      const nonFirst = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 24,
        bossShieldBroken: false,
        adds: twoAdds,
        bossPosition: 1, // enemies = [add1, boss, add2]
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 0, // targeting add1 -> 1 tab to boss!
      });
      const hFromAdd1 = resolveBossBattleTacticalHint(
        nonFirst.state,
        nonFirst.vm,
        CONTENT_PACK,
        true,
      );
      expect(hFromAdd1).not.toBeNull();
      expect(hFromAdd1!.text).toContain('后按 [Tab] 切回镇守，');
      expect(hFromAdd1!.text).not.toContain('连按 [Tab]');

      // Targeting add2 (index 2) -> wraps 2 -> 0 (add1) -> 1 (boss) = 2 tabs!
      const vmFromAdd2 = projectRunStateToViewModel(nonFirst.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 2,
      });
      const hFromAdd2 = resolveBossBattleTacticalHint(nonFirst.state, vmFromAdd2, CONTENT_PACK, true);
      expect(hFromAdd2).not.toBeNull();
      expect(hFromAdd2!.text).toContain('后点击镇守或连按 [Tab] 切回镇守，');
      assertCleanCoachCopy(hFromAdd2!.stepTag, hFromAdd2!.text, '2d non-first bossUid add2');

      // Control: AoE bench strip on shield_broken boss off-target -> NO [Tab]!
      const aoeCtrl = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 24,
        bossShieldBroken: false,
        party: [neutralLead, aoeStripBench],
        selectedTargetIndex: 1,
      });
      const hAoeCtrl = resolveBossBattleTacticalHint(aoeCtrl.state, aoeCtrl.vm, CONTENT_PACK, true);
      expect(hAoeCtrl).not.toBeNull();
      expect(hAoeCtrl!.text).toContain('暗汐低鸣');
      expect(hAoeCtrl!.text).not.toContain('[Tab]');

      // Control: single-target bench strip when already targeting boss -> NO [Tab]!
      const onBossCtrl = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 24,
        bossShieldBroken: false,
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 0,
      });
      const hOnBoss = resolveBossBattleTacticalHint(
        onBossCtrl.state,
        onBossCtrl.vm,
        CONTENT_PACK,
        true,
      );
      expect(hOnBoss).not.toBeNull();
      expect(hOnBoss!.text).toContain('锈牙裂甲');
      expect(hOnBoss!.text).not.toContain('[Tab]');

      // Control: no-ContentPack fallback — seal_carve_rift (single-target strip whose desc mentions 敌全阵封能) STILL requires [Tab]!
      const gougeBench = makeUnit('seal_gouge', 'ally_p1_gouge', 'back', {
        hp: 140,
        maxHp: 140,
        skillIds: ['seal_carve_rift'],
      });
      const noContentFix = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 24,
        bossShieldBroken: false,
        party: [neutralLead, gougeBench],
        selectedTargetIndex: 1,
      });
      const hNoContent = resolveBossBattleTacticalHint(
        noContentFix.state,
        noContentFix.vm,
        undefined,
        true,
      );
      expect(hNoContent).not.toBeNull();
      expect(hNoContent!.text).toContain('镌纹贯甲');
      expect(hNoContent!.text).toContain('后按 [Tab] 切回镇守，');
      assertCleanCoachCopy(hNoContent!.stepTag, hNoContent!.text, '2d no-content seal_carve_rift');
    });
  });

  describe('3. R19 #2 [P1] Priority 4 (re-condensed shield) & Priority 0 (active fainted): bench strip off-target [Tab] guidance', () => {
    const neutralLead = makeUnit('seal_stele', 'ally_p4_lead', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const faintedLead = makeUnit('seal_stele', 'ally_p0_fainted', 'front', {
      hp: 0,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const singleStripBench = makeUnit('corrode_rust', 'ally_p4_rust', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['corrode_rend'],
    });
    const aoeStripBench = makeUnit('echo_tide', 'ally_p4_tide', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['echo_surge'],
    });
    const twoAdds = [
      makeUnit('corrode_moss', 'add_r19_1', 'back', { hp: 60, maxHp: 60 }),
      makeUnit('corrode_thorn', 'add_r19_2', 'back', { hp: 60, maxHp: 60 }),
    ];

    it('3a (Priority 4 re-condensed shield, unmet bond & 0 attempts, 1 add vs 2 adds, AoE & on-target controls)', () => {
      // Unmet non-shield bond (ember_kiln hp 80% >= 50%, Phase 1/2 locked) + 1 add & 2 adds
      for (const isTwoAdds of [false, true] as const) {
        const p4Unmet = buildBossCoachFixture({
          archetypeId: 'f3_kiln',
          bossSpeciesId: 'ember_kiln',
          phase: 1,
          maxPhases: 2,
          bossHp: 160,
          bossMaxHp: 200,
          bossShield: 36,
          bossShieldBroken: true, // Priority 4!
          adds: isTwoAdds ? twoAdds : undefined,
          party: [neutralLead, singleStripBench],
          selectedTargetIndex: 1,
        });
        const h = resolveBossBattleTacticalHint(p4Unmet.state, p4Unmet.vm, CONTENT_PACK, true);
        expect(h).not.toBeNull();
        expect(h!.stepTag).toBe('镇守破盾');
        expect(h!.text).toContain('已重凝 36 盾');
        expect(h!.text).toContain(
          isTwoAdds ? '后点击镇守或连按 [Tab] 切回镇守，' : '后按 [Tab] 切回镇守，',
        );
        expect(h!.text).toContain('锈牙裂甲');
        assertCleanCoachCopy(h!.stepTag, h!.text, `3a P4 unmet ${isTwoAdds ? '2-add' : '1-add'}`);
        generatedCopies.push({
          label: `3a-p4-unmet-${isTwoAdds ? '2add' : '1add'}`,
          stepTag: h!.stepTag,
          text: h!.text,
        });
      }

      // 0 pact attempts remaining (no unmetBondClause -> 再次破盾) + 1 add & 2 adds
      for (const isTwoAdds of [false, true] as const) {
        const p4NoBond = buildBossCoachFixture({
          archetypeId: 'f3_abyss',
          bossSpeciesId: 'seal_edict',
          phase: 2,
          maxPhases: 2,
          bossShield: 28,
          bossShieldBroken: true,
          pactAttempts: 2,
          maxPactAttempts: 2,
          adds: isTwoAdds ? twoAdds : undefined,
          party: [neutralLead, singleStripBench],
          selectedTargetIndex: 1,
        });
        const h = resolveBossBattleTacticalHint(p4NoBond.state, p4NoBond.vm, CONTENT_PACK, true);
        expect(h).not.toBeNull();
        expect(h!.text).toContain('再次破盾');
        expect(h!.text).toContain(
          isTwoAdds ? '后点击镇守或连按 [Tab] 切回镇守，' : '后按 [Tab] 切回镇守，',
        );
        assertCleanCoachCopy(h!.stepTag, h!.text, `3a P4 nobond ${isTwoAdds ? '2-add' : '1-add'}`);
        generatedCopies.push({
          label: `3a-p4-nobond-${isTwoAdds ? '2add' : '1add'}`,
          stepTag: h!.stepTag,
          text: h!.text,
        });
      }

      // Control: Priority 4 AoE bench off-target -> NO [Tab]!
      const p4Aoe = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 28,
        bossShieldBroken: true,
        pactAttempts: 2,
        maxPactAttempts: 2,
        party: [neutralLead, aoeStripBench],
        selectedTargetIndex: 1,
      });
      const hAoe = resolveBossBattleTacticalHint(p4Aoe.state, p4Aoe.vm, CONTENT_PACK, true);
      expect(hAoe).not.toBeNull();
      expect(hAoe!.text).toContain('暗汐低鸣');
      expect(hAoe!.text).not.toContain('[Tab]');

      // Control: Priority 4 single-target bench on-target -> NO [Tab]!
      const p4OnBoss = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 28,
        bossShieldBroken: true,
        pactAttempts: 2,
        maxPactAttempts: 2,
        party: [neutralLead, singleStripBench],
        selectedTargetIndex: 0,
      });
      const hOnBoss = resolveBossBattleTacticalHint(p4OnBoss.state, p4OnBoss.vm, CONTENT_PACK, true);
      expect(hOnBoss).not.toBeNull();
      expect(hOnBoss!.text).toContain('锈牙裂甲');
      expect(hOnBoss!.text).not.toContain('[Tab]');
    });

    it('3b (Priority 0 active fainted forced switch): off-target single-target guides [Tab] (1-add & 2-add), AoE & on-target emit NO [Tab]', () => {
      for (const isTwoAdds of [false, true] as const) {
        const p0Fix = buildBossCoachFixture({
          archetypeId: 'f3_abyss',
          bossSpeciesId: 'corrode_abyss',
          bossShield: 24,
          bossShieldBroken: false,
          adds: isTwoAdds ? twoAdds : undefined,
          party: [faintedLead, singleStripBench],
          selectedTargetIndex: 1,
        });
        const h = resolveBossBattleTacticalHint(p0Fix.state, p0Fix.vm, CONTENT_PACK, true);
        expect(h).not.toBeNull();
        expect(h!.stepTag).toBe('镇守换阵');
        expect(h!.text).toContain(
          isTwoAdds ? '后点击镇守或连按 [Tab] 切回镇守，' : '后按 [Tab] 切回镇守，',
        );
        expect(h!.text).toContain('锈牙裂甲');
        assertCleanCoachCopy(h!.stepTag, h!.text, `3b P0 fainted ${isTwoAdds ? '2-add' : '1-add'}`);
        generatedCopies.push({
          label: `3b-p0-${isTwoAdds ? '2add' : '1add'}`,
          stepTag: h!.stepTag,
          text: h!.text,
        });
      }

      // Control: P0 AoE bench off-target -> NO [Tab]!
      const p0Aoe = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossShield: 24,
        bossShieldBroken: false,
        party: [faintedLead, aoeStripBench],
        selectedTargetIndex: 1,
      });
      const hAoe = resolveBossBattleTacticalHint(p0Aoe.state, p0Aoe.vm, CONTENT_PACK, true);
      expect(hAoe).not.toBeNull();
      expect(hAoe!.stepTag).toBe('镇守换阵');
      expect(hAoe!.text).toContain('暗汐低鸣');
      expect(hAoe!.text).not.toContain('[Tab]');

      // Control: P0 single-target bench on-target -> NO [Tab]!
      const p0OnBoss = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossShield: 24,
        bossShieldBroken: false,
        party: [faintedLead, singleStripBench],
        selectedTargetIndex: 0,
      });
      const hOnBoss = resolveBossBattleTacticalHint(p0OnBoss.state, p0OnBoss.vm, CONTENT_PACK, true);
      expect(hOnBoss).not.toBeNull();
      expect(hOnBoss!.text).toContain('锈牙裂甲');
      expect(hOnBoss!.text).not.toContain('[Tab]');
    });
  });

  describe('4. R19 #4 [P2] Priority 3: final floor uses 击溃破晓告捷 while non-final / unknown maxFloors keeps 击溃解锁石阶', () => {
    const activeLead = makeUnit('seal_stele', 'ally_p3_lead', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const bench = makeUnit('echo_eave', 'ally_p3_bench', 'back', { hp: 120, maxHp: 120 });

    it('4a (Floor 5 of 5): both shield_broken and non-shield_broken bosses emit 击溃破晓告捷 (never 解锁石阶)', () => {
      // Non-shield_broken F5 boss (f5_warden_brazier / ember_brazier)
      const f5Brazier = buildBossCoachFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        maxFloors: 5,
        phase: 3,
        maxPhases: 3,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 0,
        bossWeakness: 3,
        bossShieldBroken: true,
        pactConditionMet: true,
        pactChanceBp: 5200,
        party: [activeLead, bench],
        selectedTargetIndex: 0,
      });
      const hBrazier = resolveBossBattleTacticalHint(f5Brazier.state, f5Brazier.vm, CONTENT_PACK);
      expect(hBrazier).not.toBeNull();
      expect(hBrazier!.mode).toBe('battle_pact');
      expect(hBrazier!.stepTag).toBe('破盾契机');
      expect(hBrazier!.highlightAction).toBe('pact');
      expect(hBrazier!.text).toBe(
        '「炉烬兽」护盾已破且结契条件已达成！叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃破晓告捷！',
      );
      expect(hBrazier!.text).not.toContain('解锁石阶');
      assertCleanCoachCopy(hBrazier!.stepTag, hBrazier!.text, '4a F5/5 ember_brazier');
      generatedCopies.push({ label: '4a-f5-brazier', stepTag: hBrazier!.stepTag, text: hBrazier!.text });

      // Shield_broken boss (seal_edict) on Floor 5 of 5
      const f5Shield = buildBossCoachFixture({
        archetypeId: 'f5_abyss_fume',
        bossSpeciesId: 'seal_edict',
        floor: 5,
        maxFloors: 5,
        phase: 3,
        maxPhases: 3,
        bossShield: 0,
        bossWeakness: 3,
        bossShieldBroken: true,
        pactConditionMet: true,
        pactChanceBp: 5200,
        party: [activeLead, bench],
        selectedTargetIndex: 0,
      });
      const hShield = resolveBossBattleTacticalHint(f5Shield.state, f5Shield.vm, CONTENT_PACK);
      expect(hShield).not.toBeNull();
      expect(hShield!.text).toBe(
        '「敕印兽」护盾已破、结契口已开！叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃破晓告捷！',
      );
      expect(hShield!.text).not.toContain('解锁石阶');
      assertCleanCoachCopy(hShield!.stepTag, hShield!.text, '4a F5/5 seal_edict');
      generatedCopies.push({ label: '4a-f5-seal', stepTag: hShield!.stepTag, text: hShield!.text });
    });

    it('4b (custom 3-floor climax run, Floor 3 of 3): emits 击溃破晓告捷', () => {
      const f3Climax = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        floor: 3,
        maxFloors: 3,
        phase: 2,
        maxPhases: 2,
        bossShield: 0,
        bossWeakness: 3,
        bossShieldBroken: true,
        pactConditionMet: true,
        pactChanceBp: 4800,
        party: [activeLead, bench],
        selectedTargetIndex: 0,
      });
      const h = resolveBossBattleTacticalHint(f3Climax.state, f3Climax.vm, CONTENT_PACK);
      expect(h).not.toBeNull();
      expect(h!.text).toContain('趁碎盾击溃破晓告捷！');
      expect(h!.text).not.toContain('解锁石阶');
      assertCleanCoachCopy(h!.stepTag, h!.text, '4b F3/3 climax');
    });

    it('4c (control Floor 3 of 5 & missing/invalid maxFloors): preserves 击溃解锁石阶 (never 破晓告捷)', () => {
      // Floor 3 of 5
      const f3Normal = buildBossCoachFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        floor: 3,
        maxFloors: 5,
        phase: 2,
        maxPhases: 2,
        bossShield: 0,
        bossWeakness: 3,
        bossShieldBroken: true,
        pactConditionMet: true,
        pactChanceBp: 4800,
        party: [activeLead, bench],
        selectedTargetIndex: 0,
      });
      const hF3 = resolveBossBattleTacticalHint(f3Normal.state, f3Normal.vm, CONTENT_PACK);
      expect(hF3).not.toBeNull();
      expect(hF3!.text).toBe(
        '「渊蚀兽」护盾已破且结契条件已达成！叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃解锁石阶！',
      );
      expect(hF3!.text).not.toContain('破晓告捷');
      assertCleanCoachCopy(hF3!.stepTag, hF3!.text, '4c F3/5 normal');

      // Missing / non-positive / NaN maxFloors on Floor 5 -> preserves 击溃解锁石阶!
      const f5Base = buildBossCoachFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        maxFloors: 5,
        phase: 3,
        maxPhases: 3,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 0,
        bossWeakness: 3,
        bossShieldBroken: true,
        pactConditionMet: true,
        pactChanceBp: 4800,
        party: [activeLead, bench],
        selectedTargetIndex: 0,
      });
      for (const badMaxFloors of [undefined, 0, -1, Number.NaN] as const) {
        const mutatedState: RunState = {
          ...f5Base.state,
          maxFloors: badMaxFloors as number,
        };
        const hBad = resolveBossBattleTacticalHint(mutatedState, f5Base.vm, CONTENT_PACK);
        expect(hBad, `maxFloors=${String(badMaxFloors)}`).not.toBeNull();
        expect(hBad!.text).toContain('趁碎盾击溃解锁石阶！');
        expect(hBad!.text).not.toContain('破晓告捷');
      }
    });
  });

  describe('5. Copy cleanliness gate across all generated outputs', () => {
    it('verifies every generated copy is <= 90 chars with zero forbidden terms, slang, or English stat abbrevs', () => {
      expect(generatedCopies.length).toBeGreaterThanOrEqual(20);
      for (const entry of generatedCopies) {
        assertCleanCoachCopy(entry.stepTag, entry.text, entry.label);
      }
    });
  });
});
