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
  type SkillDef,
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
  seed = 20022,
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

interface BossFixtureOptions {
  readonly content?: ContentPack;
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
  readonly bossStatuses?: CreatureInstance['statuses'];
  readonly bossShieldBroken?: boolean;
  readonly charge?: {
    readonly remainingTurns?: number;
    readonly pierceShield?: boolean;
    readonly targetRow?: 'front' | 'back' | 'all';
    readonly interruptMinWeakness?: number;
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

function buildBossFixture(opts: BossFixtureOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
  readonly bossUid: string;
} {
  const content = opts.content ?? CONTENT_PACK;
  const maxFloors = opts.maxFloors ?? 5;
  const base = enterFirstBattle(
    20022,
    [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_rust' }, { speciesId: 'echo_eave' }],
    Math.max(1, maxFloors),
    content,
  );
  const spec = getBossArchetypeSpec(opts.archetypeId);
  const bossSpecies = content.species.find((s) => s.id === opts.bossSpeciesId);
  if (!bossSpecies) throw new Error(`Unknown boss species: ${opts.bossSpeciesId}`);

  const maxPhases = opts.maxPhases ?? (spec?.maxPhases === 3 ? 3 : 2);
  const phase = opts.phase ?? maxPhases;
  const bossMaxHp = opts.bossMaxHp ?? 200;
  const bossHp = opts.bossHp ?? 140;
  const bossShield = opts.bossShield ?? 24;
  const bossShieldBroken = opts.bossShieldBroken ?? false;
  const bossUid = 'boss_c32_0';

  const boss = makeUnit(
    opts.bossSpeciesId,
    bossUid,
    'front',
    {
      element: opts.bossElement ?? bossSpecies.element,
      hp: bossHp,
      maxHp: bossMaxHp,
      shield: bossShield,
      weakness: opts.bossWeakness ?? 0,
      statuses: opts.bossStatuses ? [...opts.bossStatuses] : [],
      atk: 24,
      def: 12,
      spd: 6,
    },
    content,
  );

  const adds =
    opts.adds ?? [
      makeUnit(
        'corrode_moss',
        'add_c32_1',
        'back',
        { hp: 60, maxHp: 60, shield: 12, spd: 5 },
        content,
      ),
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
            : bondCondition.kind === 'clear_adds'
              ? adds.every((a) => a.hp <= 0)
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
          ...(opts.charge.interruptMinWeakness !== undefined
            ? { interruptMinWeakness: opts.charge.interruptMinWeakness }
            : {}),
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
    content,
    ...(opts.selectedTargetIndex !== undefined
      ? { selectedTargetIndex: opts.selectedTargetIndex }
      : {}),
  });

  return { state, vm, bossUid };
}

function stubNullBossBadge(vm: UiViewModel, bossUid: string): UiViewModel {
  return {
    ...vm,
    battle: vm.battle
      ? {
          ...vm.battle,
          foes: vm.battle.foes.map((f) =>
            f.instanceId === bossUid ? { ...f, bondStatusBadge: undefined } : f,
          ),
        }
      : null,
  };
}

describe('Commit 32 (R20 #2/#3/#5, R21 #2, R22 #3): Boss Tactical Coach cyclic [Tab], P3/3B off-target, P0.5 bench [Tab], clear_adds stack cost, & P1 back-row strip parity', () => {
  const generatedCopies: Array<{
    readonly label: string;
    readonly stepTag: string;
    readonly text: string;
  }> = [];

  const twoAdds = (): readonly CreatureInstance[] => [
    makeUnit('corrode_moss', 'add_c32_1', 'back', { hp: 60, maxHp: 60, shield: 10 }),
    makeUnit('corrode_thorn', 'add_c32_2', 'back', { hp: 60, maxHp: 60, shield: 10 }),
  ];

  describe('1. R20 #2 [P1]: 2-escort cyclic [Tab] press-count parity across all non-bench-strip off-target branches', () => {
    it('1a (Priority 0.5 active counterSlot, active strip_shield, active counterShieldSlot, & active controlSlot): 2 tabs away -> 连按 [Tab], 1 tab away -> 先按 [Tab], non-first bossUid exact cyclic order', () => {
      const bench = makeUnit('seal_stele', 'ally_1a_bench', 'back', {
        hp: 140,
        maxHp: 140,
        skillIds: ['seal_bulwark'],
      });
      const cases = [
        {
          label: 'P0.5 active counterSlot',
          lead: makeUnit('echo_well', 'ally_1a_well', 'front', {
            hp: 140,
            maxHp: 140,
            skillIds: ['echo_ripple'], // single-target Water vs Fire boss
          }),
          bossElement: 'fire' as const,
          bossShield: 0,
          interruptKinds: ['counter_element'] as const,
          pierceShield: true,
          expectedSkill: '枯井余澜',
        },
        {
          label: 'P0.5 active strip_shield',
          lead: makeUnit('corrode_rust', 'ally_1a_rust', 'front', {
            hp: 140,
            maxHp: 140,
            skillIds: ['corrode_rend'], // single-target strip_shield
          }),
          bossElement: 'water' as const,
          bossShield: 28,
          interruptKinds: ['shield_break'] as const,
          pierceShield: false,
          expectedSkill: '锈牙裂甲',
        },
        {
          label: 'P0.5 active counterShieldSlot',
          lead: makeUnit('echo_well', 'ally_1a_well_sh', 'front', {
            hp: 140,
            maxHp: 140,
            skillIds: ['echo_ripple'], // Water counter pressure vs Fire boss shield
          }),
          bossElement: 'fire' as const,
          bossShield: 28,
          interruptKinds: ['shield_break'] as const,
          pierceShield: false,
          expectedSkill: '枯井余澜',
        },
        {
          label: 'P0.5 active controlSlot (charge_lock)',
          lead: makeUnit('echo_well', 'ally_1a_well_ctrl', 'front', {
            hp: 140,
            maxHp: 140,
            skillIds: ['uni_night_tide'], // single-target charge_lock
          }),
          bossElement: 'water' as const,
          bossShield: 0,
          interruptKinds: ['charge_lock'] as const,
          pierceShield: true,
          expectedSkill: '夜泉敛气',
        },
      ] as const;

      for (const c of cases) {
        // [boss, add1, add2]: add1 (idx 1) is 2 tabs away, add2 (idx 2) is 1 tab away!
        const fix = buildBossFixture({
          archetypeId: 'f5_warden_brazier',
          bossSpeciesId: 'ember_brazier',
          bossElement: c.bossElement,
          floor: 5,
          phase: 2,
          maxPhases: 3,
          bossShield: c.bossShield,
          charge: {
            remainingTurns: 2,
            pierceShield: c.pierceShield,
            interruptKinds: c.interruptKinds,
          },
          adds: twoAdds(),
          party: [c.lead, bench],
          selectedTargetIndex: 1,
        });

        const hTwoTabs = resolveBossBattleTacticalHint(fix.state, fix.vm, CONTENT_PACK, true);
        expect(hTwoTabs, `${c.label} 2 tabs`).not.toBeNull();
        expect(hTwoTabs!.highlightAction).toBeNull();
        expect(hTwoTabs!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
        expect(hTwoTabs!.text).toContain(c.expectedSkill);
        assertCleanCoachCopy(hTwoTabs!.stepTag, hTwoTabs!.text, `${c.label} 2 tabs`);
        generatedCopies.push({ label: `${c.label}-2tab`, stepTag: hTwoTabs!.stepTag, text: hTwoTabs!.text });

        const vmOneTab = projectRunStateToViewModel(fix.state, {
          content: CONTENT_PACK,
          selectedTargetIndex: 2,
        });
        const hOneTab = resolveBossBattleTacticalHint(fix.state, vmOneTab, CONTENT_PACK, true);
        expect(hOneTab, `${c.label} 1 tab`).not.toBeNull();
        expect(hOneTab!.highlightAction).toBeNull();
        expect(hOneTab!.text).toContain('先按 [Tab] 切回镇守');
        expect(hOneTab!.text).not.toContain('连按 [Tab]');
        expect(hOneTab!.text).toContain(c.expectedSkill);
        assertCleanCoachCopy(hOneTab!.stepTag, hOneTab!.text, `${c.label} 1 tab`);

        // Non-first bossUid [add1, boss, add2]: add1 (idx 0) = 1 tab, add2 (idx 2) = 2 tabs!
        const nonFirst = buildBossFixture({
          archetypeId: 'f5_warden_brazier',
          bossSpeciesId: 'ember_brazier',
          bossElement: c.bossElement,
          floor: 5,
          phase: 2,
          maxPhases: 3,
          bossShield: c.bossShield,
          charge: {
            remainingTurns: 2,
            pierceShield: c.pierceShield,
            interruptKinds: c.interruptKinds,
          },
          adds: twoAdds(),
          bossPosition: 1,
          party: [c.lead, bench],
          selectedTargetIndex: 0,
        });
        const hNfOne = resolveBossBattleTacticalHint(nonFirst.state, nonFirst.vm, CONTENT_PACK, true);
        expect(hNfOne, `${c.label} non-first 1 tab`).not.toBeNull();
        expect(hNfOne!.text).toContain('先按 [Tab] 切回镇守');
        expect(hNfOne!.text).not.toContain('连按 [Tab]');

        const vmNfTwo = projectRunStateToViewModel(nonFirst.state, {
          content: CONTENT_PACK,
          selectedTargetIndex: 2,
        });
        const hNfTwo = resolveBossBattleTacticalHint(nonFirst.state, vmNfTwo, CONTENT_PACK, true);
        expect(hNfTwo, `${c.label} non-first 2 tabs`).not.toBeNull();
        expect(hNfTwo!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      }
    });

    it('1b (Priority 0.5 wantsClearAdds): cyclic [Tab] to specific escort handles non-first bossUid [add1, boss, add2] (2 tabs from boss -> add1) vs [boss, add1, add2] (1 tab)', () => {
      const lead = makeUnit('ember_candle', 'ally_1b_candle', 'front', {
        hp: 140,
        maxHp: 140,
        skillIds: ['ember_kindle'],
      });
      const bench = makeUnit('seal_stele', 'ally_1b_bench', 'back', {
        hp: 140,
        maxHp: 140,
        skillIds: ['seal_bulwark'],
      });

      // [add1, boss, add2], targeting boss (idx 1), livingAdd = add1 (idx 0) -> cyclic distance (0-1+3)%3 = 2!
      const nonFirstClear = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        charge: { remainingTurns: 1, interruptKinds: ['clear_adds'] },
        adds: twoAdds(),
        bossPosition: 1,
        party: [lead, bench],
        selectedTargetIndex: 1,
      });
      const hTwoToAdd = resolveBossBattleTacticalHint(
        nonFirstClear.state,
        nonFirstClear.vm,
        CONTENT_PACK,
        true,
      );
      expect(hTwoToAdd).not.toBeNull();
      expect(hTwoToAdd!.highlightAction).toBeNull();
      expect(hTwoToAdd!.text).toContain('先点击或连按 [Tab] 切至护卫「苔蚀兽」');
      expect(hTwoToAdd!.text.match(/护卫「苔蚀兽」/g)?.length ?? 0).toBe(1);
      assertCleanCoachCopy(hTwoToAdd!.stepTag, hTwoToAdd!.text, '1b clear_adds non-first 2 tabs');
      generatedCopies.push({ label: '1b-clear-2tab', stepTag: hTwoToAdd!.stepTag, text: hTwoToAdd!.text });

      // Control: [boss, add1, add2], targeting boss (idx 0), livingAdd = add1 (idx 1) -> 1 tab!
      const firstClear = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        charge: { remainingTurns: 1, interruptKinds: ['clear_adds'] },
        adds: twoAdds(),
        bossPosition: 0,
        party: [lead, bench],
        selectedTargetIndex: 0,
      });
      const hOneToAdd = resolveBossBattleTacticalHint(
        firstClear.state,
        firstClear.vm,
        CONTENT_PACK,
        true,
      );
      expect(hOneToAdd).not.toBeNull();
      expect(hOneToAdd!.text).toContain('先按 [Tab] 切至护卫「苔蚀兽」');
      expect(hOneToAdd!.text).not.toContain('连按 [Tab]');
      assertCleanCoachCopy(hOneToAdd!.stepTag, hOneToAdd!.text, '1b clear_adds 1 tab');
    });

    it('1c (Priority 1 & Priority 4 non-bench-strip off-target): 2 living adds use cyclic [Tab] across active single-target, active AoE met-bond, generic fallback, and P4 pact/strip branches (all <= 90 chars)', () => {
      const singleStripLead = makeUnit('corrode_rust', 'ally_1c_rust', 'front', {
        hp: 140,
        maxHp: 140,
        skillIds: ['corrode_rend'],
      });
      const aoeStripLead = makeUnit('echo_tide', 'ally_1c_tide', 'front', {
        hp: 140,
        maxHp: 140,
        skillIds: ['echo_surge'],
      });
      const neutralLead = makeUnit('seal_stele', 'ally_1c_stele', 'front', {
        hp: 140,
        maxHp: 140,
        skillIds: ['seal_bulwark'],
      });
      const neutralBench = makeUnit('echo_eave', 'ally_1c_eave', 'back', {
        hp: 140,
        maxHp: 140,
        skillIds: ['echo_chirp'],
      });

      // P1 active single-target: unmet non-shield bond Phase 1/2 locked (worst-case length!)
      const p1Unmet = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        phase: 1,
        maxPhases: 3,
        bossHp: 160,
        bossMaxHp: 200,
        bossShield: 28,
        bossShieldBroken: false,
        adds: twoAdds(),
        party: [singleStripLead, neutralBench],
        selectedTargetIndex: 1, // 2 tabs away
      });
      const hP1Unmet2 = resolveBossBattleTacticalHint(p1Unmet.state, p1Unmet.vm, CONTENT_PACK, true);
      expect(hP1Unmet2).not.toBeNull();
      expect(hP1Unmet2!.highlightAction).toBeNull();
      expect(hP1Unmet2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(hP1Unmet2!.text).toContain('50%');
      expect(hP1Unmet2!.text).toContain('并压入终阶');
      assertCleanCoachCopy(hP1Unmet2!.stepTag, hP1Unmet2!.text, '1c P1 active unmet 2-tab');
      generatedCopies.push({ label: '1c-p1-unmet-2tab', stepTag: hP1Unmet2!.stepTag, text: hP1Unmet2!.text });

      // P1 active single-target: 0 pact attempts -> zero pact leak + multi-tab
      const p1ZeroPact = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 24,
        bossShieldBroken: false,
        pactAttempts: 2,
        maxPactAttempts: 2,
        adds: twoAdds(),
        party: [singleStripLead, neutralBench],
        selectedTargetIndex: 1,
      });
      const hP1Zero = resolveBossBattleTacticalHint(p1ZeroPact.state, p1ZeroPact.vm, CONTENT_PACK, true);
      expect(hP1Zero).not.toBeNull();
      expect(hP1Zero!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      assertNoPactLeak(hP1Zero!.text, '1c P1 zero pact');
      assertCleanCoachCopy(hP1Zero!.stepTag, hP1Zero!.text, '1c P1 zero pact 2-tab');

      // P1 active AoE strip with metRealNonShieldBondOffTarget -> multi-tab for [P], direct AoE [J]
      const p1AoeMet = buildBossFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        phase: 2,
        maxPhases: 2,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false,
        adds: twoAdds(),
        party: [aoeStripLead, neutralBench],
        selectedTargetIndex: 1,
      });
      const hP1Aoe2 = resolveBossBattleTacticalHint(p1AoeMet.state, p1AoeMet.vm, CONTENT_PACK, true);
      expect(hP1Aoe2).not.toBeNull();
      expect(hP1Aoe2!.highlightAction).toBe('skill0');
      expect(hP1Aoe2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守即可按 [P]');
      assertCleanCoachCopy(hP1Aoe2!.stepTag, hP1Aoe2!.text, '1c P1 AoE met 2-tab');
      generatedCopies.push({ label: '1c-p1-aoe-met-2tab', stepTag: hP1Aoe2!.stepTag, text: hP1Aoe2!.text });

      // P1 generic fallback with metRealNonShieldBondOffTarget -> multi-tab for [P]
      const p1GenericMet = buildBossFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        phase: 2,
        maxPhases: 2,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false,
        adds: twoAdds(),
        party: [neutralLead, neutralBench],
        selectedTargetIndex: 1,
      });
      const hP1Gen2 = resolveBossBattleTacticalHint(
        p1GenericMet.state,
        p1GenericMet.vm,
        CONTENT_PACK,
        true,
      );
      expect(hP1Gen2).not.toBeNull();
      expect(hP1Gen2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守即可按 [P]');
      assertCleanCoachCopy(hP1Gen2!.stepTag, hP1Gen2!.text, '1c P1 generic met 2-tab');

      // P4 bossConditionMetOffTarget -> 2 tabs vs 1 tab
      const p4Met = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        phase: 3,
        maxPhases: 3,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 36,
        bossShieldBroken: true,
        adds: twoAdds(),
        party: [neutralLead, neutralBench],
        selectedTargetIndex: 1,
      });
      const hP4Met2 = resolveBossBattleTacticalHint(p4Met.state, p4Met.vm, CONTENT_PACK, true);
      expect(hP4Met2).not.toBeNull();
      expect(hP4Met2!.mode).toBe('battle_pact');
      expect(hP4Met2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      assertCleanCoachCopy(hP4Met2!.stepTag, hP4Met2!.text, '1c P4 met 2-tab');
      generatedCopies.push({ label: '1c-p4-met-2tab', stepTag: hP4Met2!.stepTag, text: hP4Met2!.text });

      const vmP4Met1 = projectRunStateToViewModel(p4Met.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 2,
      });
      const hP4Met1 = resolveBossBattleTacticalHint(p4Met.state, vmP4Met1, CONTENT_PACK, true);
      expect(hP4Met1).not.toBeNull();
      expect(hP4Met1!.text).toContain('先按 [Tab] 切回镇守');
      expect(hP4Met1!.text).not.toContain('连按 [Tab]');

      // P4 active single-target strip off-target with unmet phase-locked bond (worst-case length <= 90!)
      const p4StripUnmet = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        phase: 1,
        maxPhases: 3,
        bossHp: 160,
        bossMaxHp: 200,
        bossShield: 36,
        bossShieldBroken: true,
        adds: twoAdds(),
        party: [singleStripLead, neutralBench],
        selectedTargetIndex: 1,
      });
      const hP4Strip2 = resolveBossBattleTacticalHint(
        p4StripUnmet.state,
        p4StripUnmet.vm,
        CONTENT_PACK,
        true,
      );
      expect(hP4Strip2).not.toBeNull();
      expect(hP4Strip2!.highlightAction).toBeNull();
      expect(hP4Strip2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(hP4Strip2!.text).toContain('50%');
      expect(hP4Strip2!.text).toContain('并压入终阶');
      assertCleanCoachCopy(hP4Strip2!.stepTag, hP4Strip2!.text, '1c P4 strip unmet 2-tab');
      generatedCopies.push({ label: '1c-p4-strip-2tab', stepTag: hP4Strip2!.stepTag, text: hP4Strip2!.text });
    });
  });

  describe('2. R20 #3 [P1]: Priority 3 & Priority 3B preserve off-target cyclic [Tab] guidance when bossShield === 0', () => {
    const lead = makeUnit('seal_stele', 'ally_p3_lead', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const bench = makeUnit('echo_eave', 'ally_p3_bench', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['echo_chirp'],
    });

    it('2a (Priority 3 off-target): bossShield === 0 & bossShieldBroken & bond condition MET while targeting escort emits [Tab] -> [P] with highlightAction=null, cyclic distance, and climax copy', () => {
      // 1 living add, Floor 5/5 ember_brazier (hp < 50% MET)
      const f5OneAdd = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        maxFloors: 5,
        phase: 3,
        maxPhases: 3,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 0,
        bossShieldBroken: true,
        pactChanceBp: 6000,
        party: [lead, bench],
        selectedTargetIndex: 1,
      });
      const h1 = resolveBossBattleTacticalHint(f5OneAdd.state, f5OneAdd.vm, CONTENT_PACK, true);
      expect(h1).not.toBeNull();
      expect(h1!.mode).toBe('battle_pact');
      expect(h1!.stepTag).toBe('破盾契机');
      expect(h1!.highlightAction).toBeNull();
      expect(h1!.text).toContain('先按 [Tab] 切回镇守');
      expect(h1!.text).not.toContain('连按 [Tab]');
      expect(h1!.text).toContain('[P]');
      expect(h1!.text).toContain('破晓告捷');
      assertCleanCoachCopy(h1!.stepTag, h1!.text, '2a P3 off-target F5 1-add');
      generatedCopies.push({ label: '2a-p3-f5-1add', stepTag: h1!.stepTag, text: h1!.text });

      // 2 living adds, Floor 3/5 seal_edict (shield_broken MET): add1 = 2 tabs, add2 = 1 tab
      const f3TwoAdds = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        floor: 3,
        maxFloors: 5,
        phase: 2,
        maxPhases: 2,
        bossShield: 0,
        bossShieldBroken: true,
        pactChanceBp: 6000,
        adds: twoAdds(),
        party: [lead, bench],
        selectedTargetIndex: 1,
      });
      const h2Tabs = resolveBossBattleTacticalHint(f3TwoAdds.state, f3TwoAdds.vm, CONTENT_PACK, true);
      expect(h2Tabs).not.toBeNull();
      expect(h2Tabs!.stepTag).toBe('破盾契机');
      expect(h2Tabs!.highlightAction).toBeNull();
      expect(h2Tabs!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(h2Tabs!.text).toContain('[P]');
      expect(h2Tabs!.text).toContain('解锁石阶');
      assertCleanCoachCopy(h2Tabs!.stepTag, h2Tabs!.text, '2a P3 off-target F3 2-add add1');
      generatedCopies.push({ label: '2a-p3-f3-2tab', stepTag: h2Tabs!.stepTag, text: h2Tabs!.text });

      const vmAdd2 = projectRunStateToViewModel(f3TwoAdds.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 2,
      });
      const h1Tab = resolveBossBattleTacticalHint(f3TwoAdds.state, vmAdd2, CONTENT_PACK, true);
      expect(h1Tab).not.toBeNull();
      expect(h1Tab!.text).toContain('先按 [Tab] 切回镇守');
      expect(h1Tab!.text).not.toContain('连按 [Tab]');

      // Control: 0 pact attempts -> null (no [P] leak!)
      const zeroAttempts = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 0,
        bossShieldBroken: true,
        pactAttempts: 2,
        maxPactAttempts: 2,
        party: [lead, bench],
        selectedTargetIndex: 1,
      });
      expect(
        resolveBossBattleTacticalHint(zeroAttempts.state, zeroAttempts.vm, CONTENT_PACK, true),
      ).toBeNull();
    });

    it('2b (Priority 3B off-target): bossShield === 0 & unmet non-shield bond or phase lock while targeting escort guides cyclic [Tab] + real condition (while clear_adds does NOT ask to Tab away)', () => {
      // Case 1: corrode_abyss (min_weakness: 3, weakness=1) off-target with 1 add & 2 adds
      const abyssUnmet = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        phase: 2,
        maxPhases: 2,
        bossShield: 0,
        bossShieldBroken: true,
        bossWeakness: 1,
        pactTargetUid: 'add_c32_1',
        adds: twoAdds(),
        party: [lead, bench],
        selectedTargetIndex: 1,
      });
      const hAbyss2 = resolveBossBattleTacticalHint(
        abyssUnmet.state,
        abyssUnmet.vm,
        CONTENT_PACK,
        true,
      );
      expect(hAbyss2).not.toBeNull();
      expect(hAbyss2!.mode).toBe('battle_pact');
      expect(hAbyss2!.stepTag).toBe('镇守结契');
      expect(hAbyss2!.highlightAction).toBeNull();
      expect(hAbyss2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(hAbyss2!.text).toContain('3 层虚弱');
      assertCleanCoachCopy(hAbyss2!.stepTag, hAbyss2!.text, '2b P3B corrode_abyss 2-tab');
      generatedCopies.push({ label: '2b-p3b-abyss-2tab', stepTag: hAbyss2!.stepTag, text: hAbyss2!.text });

      // Null bondStatusBadge fallback survives cleanly
      const hNullBadge = resolveBossBattleTacticalHint(
        abyssUnmet.state,
        stubNullBossBadge(abyssUnmet.vm, abyssUnmet.bossUid),
        CONTENT_PACK,
        true,
      );
      expect(hNullBadge).not.toBeNull();
      expect(hNullBadge!.text).toContain('3 层虚弱');

      // Case 2: ember_brazier Phase 1/3 locked + hp >= 50% (bossShield=0, !bossShieldBroken, 2 adds)
      const brazierLocked = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        phase: 1,
        maxPhases: 3,
        bossHp: 160,
        bossMaxHp: 200,
        bossShield: 0,
        bossShieldBroken: false,
        adds: twoAdds(),
        party: [lead, bench],
        selectedTargetIndex: 1,
      });
      const hBrazier = resolveBossBattleTacticalHint(
        brazierLocked.state,
        brazierLocked.vm,
        CONTENT_PACK,
        true,
      );
      expect(hBrazier).not.toBeNull();
      expect(hBrazier!.stepTag).toBe('镇守结契');
      expect(hBrazier!.highlightAction).toBeNull();
      expect(hBrazier!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(hBrazier!.text).toContain('50%');
      expect(hBrazier!.text).toContain('并压入终阶');
      assertCleanCoachCopy(hBrazier!.stepTag, hBrazier!.text, '2b P3B brazier locked 2-tab');
      generatedCopies.push({ label: '2b-p3b-brazier-2tab', stepTag: hBrazier!.stepTag, text: hBrazier!.text });

      // Case 3: ember_brazier Phase 1/3 locked with HP < 50% MET -> still guides phase lock + [Tab]
      const brazierPhaseOnly = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        phase: 1,
        maxPhases: 3,
        bossHp: 60,
        bossMaxHp: 200,
        bossShield: 0,
        bossShieldBroken: true,
        party: [lead, bench],
        selectedTargetIndex: 1,
      });
      const hPhaseOnly = resolveBossBattleTacticalHint(
        brazierPhaseOnly.state,
        brazierPhaseOnly.vm,
        CONTENT_PACK,
        true,
      );
      expect(hPhaseOnly).not.toBeNull();
      expect(hPhaseOnly!.stepTag).toBe('镇守结契');
      expect(hPhaseOnly!.text).toContain('先按 [Tab] 切回镇守');
      expect(hPhaseOnly!.text).toContain('终阶');
      assertCleanCoachCopy(hPhaseOnly!.stepTag, hPhaseOnly!.text, '2b P3B phase-only 1-tab');

      // Control: clear_adds bond condition while targeting add MUST NOT tell player to Tab away from the add!
      const clearAddsPack: ContentPack = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.map((s) =>
          s.id === 'corrode_fume' ? { ...s, bondCondition: { kind: 'clear_adds' as const } } : s,
        ),
      };
      const clearAddsFix = buildBossFixture({
        content: clearAddsPack,
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        phase: 2,
        maxPhases: 2,
        bossShield: 0,
        bossShieldBroken: true,
        party: [lead, bench],
        selectedTargetIndex: 1,
      });
      const hClearAdds = resolveBossBattleTacticalHint(
        clearAddsFix.state,
        clearAddsFix.vm,
        clearAddsPack,
        true,
      );
      expect(hClearAdds).not.toBeNull();
      expect(hClearAdds!.stepTag).toBe('镇守结契');
      expect(hClearAdds!.text).toContain('清除');
      expect(hClearAdds!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hClearAdds!.stepTag, hClearAdds!.text, '2b P3B clear_adds no-Tab');
    });
  });

  describe('3. R22 #3 [P1]: Priority 0.5 bench counter & bench control single-target off-target [Tab] guidance', () => {
    const neutralLead = makeUnit('seal_stele', 'ally_p05_neutral', 'front', {
      hp: 140,
      maxHp: 140,
      spd: 20,
      skillIds: ['seal_bulwark'],
    });

    it('3a (live sim proof + bench counter single-target vs AoE): single-target bench counter off-target emits cyclic [Tab] (1-tab vs 2-tab), while AoE bench counter wins with NO [Tab]', () => {
      const singleWaterBench = makeUnit('echo_well', 'ally_3a_well', 'back', {
        hp: 140,
        maxHp: 140,
        spd: 20,
        charge: 2,
        skillIds: ['echo_ripple'], // single-target Water counter vs Fire boss
      });
      const aoeWaterBench = makeUnit('echo_tide', 'ally_3a_tide', 'back', {
        hp: 140,
        maxHp: 140,
        spd: 20,
        charge: 2,
        skillIds: ['echo_surge'], // AoE Water counter vs Fire boss
      });

      // Live sim proof: switching in single-target bench & casting with preserved targetIndex=1 misses Boss!
      const simFix = buildBossFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 2, pierceShield: true, interruptKinds: ['counter_element'] },
        party: [neutralLead, singleWaterBench],
        selectedTargetIndex: 1,
      });
      const afterSwitch = step(simFix.state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      const missCast = step(
        afterSwitch,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CONTENT_PACK,
      );
      expect(missCast.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
      const hitCast = step(
        afterSwitch,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(
        hitCast.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'counter_element',
        ),
      ).toBe(true);

      // 1 living add, off-target -> 后按 [Tab] 切回镇守
      const h1Add = resolveBossBattleTacticalHint(simFix.state, simFix.vm, CONTENT_PACK, true);
      expect(h1Add).not.toBeNull();
      expect(h1Add!.stepTag).toBe('蓄力打断');
      expect(h1Add!.highlightAction).toBeNull();
      expect(h1Add!.text).toContain('[2]');
      expect(h1Add!.text).toContain('后按 [Tab] 切回镇守');
      expect(h1Add!.text).not.toContain('连按 [Tab]');
      expect(h1Add!.text).toContain('枯井余澜');
      assertCleanCoachCopy(h1Add!.stepTag, h1Add!.text, '3a bench counter single 1-add');
      generatedCopies.push({ label: '3a-counter-1add', stepTag: h1Add!.stepTag, text: h1Add!.text });

      // 2 living adds: add1 (2 tabs) -> 后点击镇守或连按 [Tab] 切回镇守; add2 (1 tab) -> 后按 [Tab] 切回镇守
      const twoAddFix = buildBossFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 2, pierceShield: true, interruptKinds: ['counter_element'] },
        adds: twoAdds(),
        party: [neutralLead, singleWaterBench],
        selectedTargetIndex: 1,
      });
      const h2Tabs = resolveBossBattleTacticalHint(twoAddFix.state, twoAddFix.vm, CONTENT_PACK, true);
      expect(h2Tabs).not.toBeNull();
      expect(h2Tabs!.text).toContain('后点击镇守或连按 [Tab] 切回镇守');
      expect(h2Tabs!.text).toContain('枯井余澜');
      assertCleanCoachCopy(h2Tabs!.stepTag, h2Tabs!.text, '3a bench counter single 2-tab');
      generatedCopies.push({ label: '3a-counter-2tab', stepTag: h2Tabs!.stepTag, text: h2Tabs!.text });

      const vmAdd2 = projectRunStateToViewModel(twoAddFix.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 2,
      });
      const h1Tab = resolveBossBattleTacticalHint(twoAddFix.state, vmAdd2, CONTENT_PACK, true);
      expect(h1Tab).not.toBeNull();
      expect(h1Tab!.text).toContain('后按 [Tab] 切回镇守');
      expect(h1Tab!.text).not.toContain('连按 [Tab]');

      // Control: on boss -> NO [Tab]!
      const vmOnBoss = projectRunStateToViewModel(twoAddFix.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      const hOnBoss = resolveBossBattleTacticalHint(twoAddFix.state, vmOnBoss, CONTENT_PACK, true);
      expect(hOnBoss).not.toBeNull();
      expect(hOnBoss!.text).not.toContain('[Tab]');

      // Control: AoE bench counter [3] beats single-target [2] when off-target with NO [Tab]!
      const bothBenchFix = buildBossFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 2, pierceShield: true, interruptKinds: ['counter_element'] },
        adds: twoAdds(),
        party: [neutralLead, singleWaterBench, aoeWaterBench],
        selectedTargetIndex: 1,
      });
      const hAoeWins = resolveBossBattleTacticalHint(
        bothBenchFix.state,
        bothBenchFix.vm,
        CONTENT_PACK,
        true,
      );
      expect(hAoeWins).not.toBeNull();
      expect(hAoeWins!.text).toContain('[3]');
      expect(hAoeWins!.text).toContain('暗汐低鸣');
      expect(hAoeWins!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hAoeWins!.stepTag, hAoeWins!.text, '3a bench counter AoE wins');
      generatedCopies.push({ label: '3a-counter-aoe', stepTag: hAoeWins!.stepTag, text: hAoeWins!.text });
    });

    it('3b (bench control single-target vs AoE/support-enemy_all): single-target charge_lock & weakness off-target emit cyclic [Tab], while AoE / self-cast enemy_all emit NO [Tab]', () => {
      const singleLockBench = makeUnit('echo_well', 'ally_3b_lock', 'back', {
        hp: 140,
        maxHp: 140,
        charge: 2,
        skillIds: ['uni_night_tide'], // single-target charge_lock
      });
      const aoeLockBench = makeUnit('seal_stele', 'ally_3b_gavel', 'back', {
        hp: 140,
        maxHp: 140,
        charge: 2,
        skillIds: ['seal_gavel'], // AoE charge_lock
      });
      const singleWeakBench = makeUnit('corrode_moss', 'ally_3b_moss', 'back', {
        hp: 140,
        maxHp: 140,
        charge: 2,
        skillIds: ['uni_moss_dew'], // single-target weakness +2
      });
      const selfAoeWeakBench = makeUnit('corrode_moss', 'ally_3b_kilndust', 'back', {
        hp: 140,
        maxHp: 140,
        charge: 2,
        skillIds: ['corrode_kiln_dust'], // target: 'self', apply_status(weakness, target: 'enemy_all')
      });
      const hybridBench = makeUnit('seal_gouge', 'ally_3b_gouge', 'back', {
        hp: 140,
        maxHp: 140,
        charge: 2,
        skillIds: ['seal_carve_rift'], // weakness: 'target' (single), charge_lock: 'enemy_all' (AoE)!
      });

      // Single-target charge_lock off-target: 2 tabs vs 1 tab vs on-boss
      const lockFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 2, targetRow: 'back', interruptKinds: ['charge_lock'] },
        adds: twoAdds(),
        party: [neutralLead, singleLockBench],
        selectedTargetIndex: 1,
      });
      const hLock2 = resolveBossBattleTacticalHint(lockFix.state, lockFix.vm, CONTENT_PACK, true);
      expect(hLock2).not.toBeNull();
      expect(hLock2!.text).toContain('后点击镇守或连按 [Tab] 切回镇守');
      expect(hLock2!.text).toContain('夜泉敛气');
      assertCleanCoachCopy(hLock2!.stepTag, hLock2!.text, '3b bench lock single 2-tab');
      generatedCopies.push({ label: '3b-lock-2tab', stepTag: hLock2!.stepTag, text: hLock2!.text });

      const vmLock1 = projectRunStateToViewModel(lockFix.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 2,
      });
      const hLock1 = resolveBossBattleTacticalHint(lockFix.state, vmLock1, CONTENT_PACK, true);
      expect(hLock1).not.toBeNull();
      expect(hLock1!.text).toContain('后按 [Tab] 切回镇守');
      expect(hLock1!.text).not.toContain('连按 [Tab]');

      // AoE charge_lock [3] beats single-target [2] off-target with NO [Tab]
      const lockAoeFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 2, targetRow: 'back', interruptKinds: ['charge_lock'] },
        adds: twoAdds(),
        party: [neutralLead, singleLockBench, aoeLockBench],
        selectedTargetIndex: 1,
      });
      const hLockAoe = resolveBossBattleTacticalHint(
        lockAoeFix.state,
        lockAoeFix.vm,
        CONTENT_PACK,
        true,
      );
      expect(hLockAoe).not.toBeNull();
      expect(hLockAoe!.text).toContain('[3]');
      expect(hLockAoe!.text).toContain('镇玺重压');
      expect(hLockAoe!.text).not.toContain('[Tab]');

      // Single-target weakness (corrode_dew) off-target -> cyclic [Tab]
      const weakFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        bossWeakness: 0,
        charge: {
          remainingTurns: 2,
          interruptKinds: ['min_weakness'],
          interruptMinWeakness: 2,
        },
        adds: twoAdds(),
        party: [neutralLead, singleWeakBench],
        selectedTargetIndex: 1,
      });
      const hWeak2 = resolveBossBattleTacticalHint(weakFix.state, weakFix.vm, CONTENT_PACK, true);
      expect(hWeak2).not.toBeNull();
      expect(hWeak2!.text).toContain('后点击镇守或连按 [Tab] 切回镇守');
      expect(hWeak2!.text).toContain('冷苔润契');
      assertCleanCoachCopy(hWeak2!.stepTag, hWeak2!.text, '3b bench weak single 2-tab');
      generatedCopies.push({ label: '3b-weak-2tab', stepTag: hWeak2!.stepTag, text: hWeak2!.text });

      // Control: self-target skill with enemy_all weakness (corrode_kiln_dust) -> NO [Tab]!
      const selfAoeWeakFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        bossWeakness: 1,
        charge: {
          remainingTurns: 2,
          interruptKinds: ['min_weakness'],
          interruptMinWeakness: 2,
        },
        adds: twoAdds(),
        party: [neutralLead, selfAoeWeakBench],
        selectedTargetIndex: 1,
      });
      const hSelfAoe = resolveBossBattleTacticalHint(
        selfAoeWeakFix.state,
        selfAoeWeakFix.vm,
        CONTENT_PACK,
        true,
      );
      expect(hSelfAoe).not.toBeNull();
      expect(hSelfAoe!.text).toContain('古砖沉壁');
      expect(hSelfAoe!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hSelfAoe!.stepTag, hSelfAoe!.text, '3b self-cast enemy_all weak');

      // Hybrid skill seal_carve_rift: wantsChargeLock (enemy_all) -> NO [Tab]; wantsMinWeakness (target) -> NEEDS [Tab]!
      const hybridLockFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 2, interruptKinds: ['charge_lock'] },
        party: [neutralLead, hybridBench],
        selectedTargetIndex: 1,
      });
      const hHybridLock = resolveBossBattleTacticalHint(
        hybridLockFix.state,
        hybridLockFix.vm,
        CONTENT_PACK,
        true,
      );
      expect(hHybridLock).not.toBeNull();
      expect(hHybridLock!.text).toContain('镌纹贯甲');
      expect(hHybridLock!.text).not.toContain('[Tab]');

      const hybridWeakFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        bossWeakness: 1,
        charge: { remainingTurns: 2, interruptKinds: ['min_weakness'], interruptMinWeakness: 2 },
        party: [neutralLead, hybridBench],
        selectedTargetIndex: 1,
      });
      const hHybridWeak = resolveBossBattleTacticalHint(
        hybridWeakFix.state,
        hybridWeakFix.vm,
        CONTENT_PACK,
        true,
      );
      expect(hHybridWeak).not.toBeNull();
      expect(hHybridWeak!.text).toContain('镌纹贯甲');
      expect(hHybridWeak!.text).toContain('后按 [Tab] 切回镇守');
    });

    it('3c ([R105-Play-1] harmonization): unlocked front Boss with rowTarget=back bench counter/control emits single-press 后按 [Tab] 锁定镇守 even with 2 back adds, while off-target add1 still emits 连按 [Tab]', () => {
      const backCounterBench = makeUnit('corrode_silt', 'ally_3c_silt', 'back', {
        hp: 140,
        maxHp: 140,
        charge: 2,
        skillIds: ['corrode_spout'], // Water rowTarget='back'
      });
      const backControlBench = makeUnit('seal_jade', 'ally_3c_jade', 'back', {
        hp: 140,
        maxHp: 140,
        charge: 2,
        skillIds: ['uni_jade_bolt'], // rowTarget='back' charge_lock
      });

      const counterFix = buildBossFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 2, pierceShield: true, interruptKinds: ['counter_element'] },
        adds: twoAdds(),
        party: [neutralLead, backCounterBench],
        selectedTargetIndex: 0,
      });
      const hCounterLock = resolveBossBattleTacticalHint(
        counterFix.state,
        counterFix.vm,
        CONTENT_PACK,
        false,
      );
      expect(hCounterLock).not.toBeNull();
      expect(hCounterLock!.text).toContain('后按 [Tab] 锁定镇守');
      expect(hCounterLock!.text).not.toContain('连按 [Tab]');
      assertCleanCoachCopy(hCounterLock!.stepTag, hCounterLock!.text, '3c R105 bench counter lock');
      generatedCopies.push({
        label: '3c-r105-counter-lock',
        stepTag: hCounterLock!.stepTag,
        text: hCounterLock!.text,
      });

      const vmCounterOffTarget2 = projectRunStateToViewModel(counterFix.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const hCounterOff2 = resolveBossBattleTacticalHint(
        counterFix.state,
        vmCounterOffTarget2,
        CONTENT_PACK,
        true,
      );
      expect(hCounterOff2).not.toBeNull();
      expect(hCounterOff2!.text).toContain('后点击镇守或连按 [Tab] 切回镇守');

      const controlFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 2, targetRow: 'back', interruptKinds: ['charge_lock'] },
        adds: twoAdds(),
        party: [neutralLead, backControlBench],
        selectedTargetIndex: 0,
      });
      const hControlLock = resolveBossBattleTacticalHint(
        controlFix.state,
        controlFix.vm,
        CONTENT_PACK,
        false,
      );
      expect(hControlLock).not.toBeNull();
      expect(hControlLock!.text).toContain('后按 [Tab] 锁定镇守');
      expect(hControlLock!.text).not.toContain('连按 [Tab]');
      assertCleanCoachCopy(hControlLock!.stepTag, hControlLock!.text, '3c R105 bench control lock');
      generatedCopies.push({
        label: '3c-r105-control-lock',
        stepTag: hControlLock!.stepTag,
        text: hControlLock!.text,
      });
    });
  });

  describe('4. R20 #5 [P2]: wantsClearAdds relaxes target-stack-cost slot gate when livingAdd holds required stacks while Boss does not', () => {
    const bench = makeUnit('seal_stele', 'ally_4_bench', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });

    it('4a (seal_cinnabar & corrode_bloom): recommends [Tab] -> skill when Boss has 0 stacks (slot.castable=false) but livingAdd has 2 stacks, and proves live sim clear_adds interrupt', () => {
      const cinnabarLead = makeUnit('seal_stele', 'ally_4a_cinnabar', 'front', {
        hp: 140,
        maxHp: 140,
        atk: 28,
        spd: 22,
        skillIds: ['seal_cinnabar'], // cost: target seal >= 2
      });
      const addWithSeal = makeUnit('corrode_thorn', 'add_4a_seal', 'back', {
        hp: 20,
        maxHp: 40,
        shield: 0,
        statuses: [{ id: 'seal', stacks: 2, duration: 3 }],
      });

      const fix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        bossStatuses: [], // Boss has 0 seal!
        charge: { remainingTurns: 1, interruptKinds: ['clear_adds'] },
        adds: [addWithSeal],
        party: [cinnabarLead, bench],
        selectedTargetIndex: 0, // Targeting Boss -> liveAdapter marks slot.castable = false!
      });
      expect(fix.vm.party[0]?.skills?.[0]?.id).toBe('seal_cinnabar');
      expect(fix.vm.party[0]?.skills?.[0]?.castable).toBe(false);
      expect(fix.vm.party[0]?.skills?.[0]?.blockedReason).toContain('需目标「');

      const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, CONTENT_PACK, false);
      expect(hint).not.toBeNull();
      expect(hint!.stepTag).toBe('蓄力打断');
      expect(hint!.highlightAction).toBeNull();
      expect(hint!.text).toContain('先按 [Tab] 切至护卫「棘蚀兽」');
      expect(hint!.text).toContain('朱砂裂印');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, '4a seal_cinnabar clear_adds');
      generatedCopies.push({ label: '4a-cinnabar', stepTag: hint!.stepTag, text: hint!.text });

      // Live sim proof: casting seal_cinnabar at targetIndex=1 kills add & interrupts clear_adds!
      const simRes = step(
        fix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CONTENT_PACK,
      );
      expect(
        simRes.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'clear_adds',
        ),
      ).toBe(true);

      // Also verify detonate_status(bonusEffect: 'weakness') skill corrode_bloom (cost: target corrode >= 2)
      const bloomLead = makeUnit('corrode_moss', 'ally_4a_bloom', 'front', {
        hp: 140,
        maxHp: 140,
        skillIds: ['corrode_bloom'],
      });
      const addWithCorrode = makeUnit('corrode_thorn', 'add_4a_corrode', 'back', {
        hp: 25,
        maxHp: 40,
        shield: 0,
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      });
      const bloomFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        bossStatuses: [],
        charge: { remainingTurns: 1, interruptKinds: ['clear_adds'] },
        adds: [addWithCorrode],
        party: [bloomLead, bench],
        selectedTargetIndex: 0,
      });
      expect(bloomFix.vm.party[0]?.skills?.[0]?.castable).toBe(false);
      const hintBloom = resolveBossBattleTacticalHint(
        bloomFix.state,
        bloomFix.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintBloom).not.toBeNull();
      expect(hintBloom!.text).toContain('先按 [Tab] 切至护卫「棘蚀兽」');
      expect(hintBloom!.text).toContain('腐渊溃爆');
      assertCleanCoachCopy(hintBloom!.stepTag, hintBloom!.text, '4a corrode_bloom clear_adds');
    });

    it('4b (negative controls): rejects target-stack skill when livingAdd lacks stacks, when on cooldown, or when bindingView is null and Tab is required', () => {
      const cinnabarLead = makeUnit('seal_stele', 'ally_4b_cinnabar', 'front', {
        hp: 140,
        maxHp: 140,
        skillIds: ['seal_cinnabar'],
      });
      const addOneSeal = makeUnit('corrode_thorn', 'add_4b_one', 'back', {
        hp: 40,
        maxHp: 40,
        statuses: [{ id: 'seal', stacks: 1, duration: 3 }],
      });
      const addTwoSeal = makeUnit('corrode_thorn', 'add_4b_two', 'back', {
        hp: 40,
        maxHp: 40,
        statuses: [{ id: 'seal', stacks: 2, duration: 3 }],
      });

      // Control 1: livingAdd has only 1 seal (< 2)
      const lackFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 1, interruptKinds: ['clear_adds'] },
        adds: [addOneSeal],
        party: [cinnabarLead, bench],
        selectedTargetIndex: 0,
      });
      expect(
        resolveBossBattleTacticalHint(lackFix.state, lackFix.vm, CONTENT_PACK, false)?.text ?? '',
      ).not.toContain('朱砂裂印');

      // Control 2: skill on cooldown even though livingAdd has 2 seal
      const cdFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 1, interruptKinds: ['clear_adds'] },
        adds: [addTwoSeal],
        party: [cinnabarLead, bench],
        skillCooldowns: { 'ally_4b_cinnabar:seal_cinnabar': 2 },
        selectedTargetIndex: 0,
      });
      expect(
        resolveBossBattleTacticalHint(cdFix.state, cdFix.vm, CONTENT_PACK, false)?.text ?? '',
      ).not.toContain('朱砂裂印');

      // Control 3: bindingView === null cannot Tab to add
      const readyFix = buildBossFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 1, interruptKinds: ['clear_adds'] },
        adds: [addTwoSeal],
        party: [cinnabarLead, bench],
        selectedTargetIndex: 0,
      });
      const nullBindingVm: UiViewModel = {
        ...readyFix.vm,
        battle: readyFix.vm.battle ? { ...readyFix.vm.battle, binding: null } : null,
      };
      expect(
        resolveBossBattleTacticalHint(readyFix.state, nullBindingVm, CONTENT_PACK, false)?.text ??
          '',
      ).not.toContain('朱砂裂印');
    });
  });

  describe('5. R21 #2 [P2]: Priority 1 allows manualTargetOnBoss for missesFrontPrimaryFoe strip-shield skills', () => {
    const backRowStripSkill: SkillDef = {
      id: 'test_back_strip',
      name: '越排破壁',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 12,
      cost: { type: 'none', amount: 0 },
      chargeGain: 1,
      effects: [
        { kind: 'strip_shield', power: 24 },
        { kind: 'damage', power: 12 },
      ],
      description: '单体越排剥 24 盾并造成 12 点金伤。',
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, backRowStripSkill],
    };

    it('5a (live sim proof + P1 parity): recommends & highlights back-row strip skill when manualTargetOnBoss=true, and still blocks it when manualTargetOnBoss=false', () => {
      const lead = makeUnit(
        'corrode_rust',
        'ally_5a_backstrip',
        'front',
        { hp: 140, maxHp: 140, spd: 22, skillIds: ['test_back_strip'] },
        customPack,
      );
      const neutralBench = makeUnit(
        'echo_eave',
        'ally_5a_bench',
        'back',
        { hp: 140, maxHp: 140, skillIds: ['echo_chirp'] },
        customPack,
      );

      const fix = buildBossFixture({
        content: customPack,
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 2,
        bossShield: 24,
        bossShieldBroken: false,
        party: [lead, neutralBench],
        selectedTargetIndex: 0,
      });

      // Live sim proof: omitted targetIndex auto-snipes back add (boss shield stays 24),
      // while explicit targetIndex=0 strips front Boss shield to 0!
      const autoRes = step(fix.state, { type: 'use_skill', skillIndex: 0 }, customPack);
      expect(autoRes.battle?.enemies[0]?.shield).toBe(24);
      const manualRes = step(
        fix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        customPack,
      );
      expect(manualRes.battle?.enemies[0]?.shield).toBe(0);

      // Manual lock on boss (hasManualTargetSelection=true, selectedTargetIndex=0) -> recommends [J] 越排破壁!
      const hManual = resolveBossBattleTacticalHint(fix.state, fix.vm, customPack, true);
      expect(hManual).not.toBeNull();
      expect(hManual!.stepTag).toBe('镇守破盾');
      expect(hManual!.highlightAction).toBe('skill0');
      expect(hManual!.text).toContain('越排破壁');
      expect(hManual!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hManual!.stepTag, hManual!.text, '5a P1 manualTargetOnBoss back-strip');
      generatedCopies.push({ label: '5a-p1-backstrip', stepTag: hManual!.stepTag, text: hManual!.text });

      // [R112-4] Control A: unlocked front Boss (hasManualTargetSelection=false) -> guides single-press [Tab] lock before casting 越排破壁 (highlightAction=null)!
      const hAuto = resolveBossBattleTacticalHint(fix.state, fix.vm, customPack, false);
      expect(hAuto).not.toBeNull();
      expect(hAuto!.stepTag).toBe('镇守破盾');
      expect(hAuto!.highlightAction).toBeNull();
      expect(hAuto!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hAuto!.text).not.toContain('连按 [Tab]');
      expect(hAuto!.text).toContain('越排破壁');
      assertCleanCoachCopy(hAuto!.stepTag, hAuto!.text, '5a P1 unlocked front boss back-strip Tab lock');

      // [R112-4] Control B: targeting back add (selectedTargetIndex=1, hasManualTargetSelection=true) -> guides [Tab] retarget back to Boss before casting 越排破壁 (highlightAction=null)!
      const vmOnAdd = projectRunStateToViewModel(fix.state, {
        content: customPack,
        selectedTargetIndex: 1,
      });
      const hOnAdd = resolveBossBattleTacticalHint(fix.state, vmOnAdd, customPack, true);
      expect(hOnAdd).not.toBeNull();
      expect(hOnAdd!.highlightAction).toBeNull();
      expect(hOnAdd!.text).toContain('先按 [Tab] 切回镇守');
      expect(hOnAdd!.text).toContain('越排破壁');
      assertCleanCoachCopy(hOnAdd!.stepTag, hOnAdd!.text, '5a P1 off-target add back-strip Tab retarget');

      // Negative control C: bindingView === null -> fail-closed (MUST NOT recommend 越排破壁!)
      const vmNullBinding: UiViewModel = {
        ...fix.vm,
        battle: fix.vm.battle ? { ...fix.vm.battle, binding: null } : null,
      };
      const hNullBinding = resolveBossBattleTacticalHint(fix.state, vmNullBinding, customPack, false);
      expect(hNullBinding).not.toBeNull();
      expect(hNullBinding!.highlightAction).toBeNull();
      expect(hNullBinding!.text).not.toContain('越排破壁');
    });
  });

  describe('5b. [C32-1][P1]: clear_adds requires backNeedsManualAddLock when targeting non-first back-row add without manual lock', () => {
    const backCorrodePayoffSkill: SkillDef = {
      id: 'test_c32_1_back_corrode_payoff',
      name: '越排蚀破',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 18,
      cost: { type: 'stacks', statusId: 'corrode', from: 'target', amount: 1 },
      chargeGain: 0,
      effects: [{ kind: 'damage', power: 18 }],
      description: '消耗目标 1 层腐蚀，越排对后排单体造成 18 点金伤。',
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, backCorrodePayoffSkill],
    };

    it('5b-1: emits multi-[Tab] retarget guidance (highlightAction=null) when unlocked selectedTargetIndex=2 (backAdd2) with a rowTarget=back skill, and highlights directly once manualTargetOnAdd=true', () => {
      const lead = makeUnit(
        'corrode_rust',
        'ally_5b_back_payoff',
        'front',
        { hp: 140, maxHp: 140, spd: 22, skillIds: ['test_c32_1_back_corrode_payoff'] },
        customPack,
      );
      const bench = makeUnit(
        'echo_eave',
        'ally_5b_bench',
        'back',
        { hp: 140, maxHp: 140, skillIds: ['echo_chirp'] },
        customPack,
      );
      const backAdd1 = makeUnit(
        'corrode_silt',
        'add_5b_back_1',
        'back',
        { hp: 40, maxHp: 40, statuses: [] },
        customPack,
      );
      const backAdd2 = makeUnit(
        'corrode_moss',
        'add_5b_back_2',
        'back',
        { hp: 40, maxHp: 40, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] },
        customPack,
      );

      const fix = buildBossFixture({
        content: customPack,
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossShield: 0,
        charge: { remainingTurns: 1, interruptKinds: ['clear_adds'] },
        adds: [backAdd1, backAdd2],
        party: [lead, bench],
        selectedTargetIndex: 2,
      });

      // Unlocked (hasManualTargetSelection=false) while selectedTargetIndex=2 (backAdd2):
      // auto-target would snipe backAdd1 (which lacks corrode -> uncastable / wrong target!),
      // so coach MUST require manual Tab/click retargeting with highlightAction: null.
      const hUnlocked = resolveBossBattleTacticalHint(fix.state, fix.vm, customPack, false);
      expect(hUnlocked).not.toBeNull();
      expect(hUnlocked!.stepTag).toBe('蓄力打断');
      expect(hUnlocked!.highlightAction).toBeNull();
      expect(hUnlocked!.text).toContain('先点击或连按 [Tab] 切至护卫');
      expect(hUnlocked!.text).toContain('越排蚀破');
      assertCleanCoachCopy(hUnlocked!.stepTag, hUnlocked!.text, '5b-1 unlocked backAdd2 backNeedsManualAddLock');
      generatedCopies.push({ label: '5b-1-unlocked', stepTag: hUnlocked!.stepTag, text: hUnlocked!.text });

      // Locked (hasManualTargetSelection=true) on backAdd2 -> manualTargetOnAdd=true -> highlights directly!
      const hLocked = resolveBossBattleTacticalHint(fix.state, fix.vm, customPack, true);
      expect(hLocked).not.toBeNull();
      expect(hLocked!.stepTag).toBe('蓄力打断');
      expect(hLocked!.highlightAction).toBe('skill0');
      expect(hLocked!.text).toContain('越排蚀破');
      expect(hLocked!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(hLocked!.stepTag, hLocked!.text, '5b-1 locked backAdd2 direct cast');
      generatedCopies.push({ label: '5b-1-locked', stepTag: hLocked!.stepTag, text: hLocked!.text });
    });
  });

  describe('6. Copy cleanliness gate across all generated outputs', () => {
    it('verifies every generated copy is <= 90 chars with zero forbidden terms, slang, or English stat abbrevs', () => {
      expect(generatedCopies.length).toBeGreaterThanOrEqual(15);
      for (const entry of generatedCopies) {
        assertCleanCoachCopy(entry.stepTag, entry.text, entry.label);
      }
    });
  });
});
