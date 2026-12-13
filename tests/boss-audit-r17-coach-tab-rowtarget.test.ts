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

function assertCleanCoachCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text.length, `${label}: copy too verbose (${text.length} chars): "${text}"`).toBeLessThanOrEqual(90);
}

function enterFirstBattle(
  seed = 17001,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_silt' },
    { speciesId: 'seal_stele' },
  ],
): RunState {
  let state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content: CONTENT_PACK,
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
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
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
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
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

interface ChargingBossScenarioOptions {
  readonly archetypeId: BossArchetypeId;
  readonly bossSpeciesId: string;
  readonly bossElement?: CreatureInstance['element'];
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossShield?: number;
  readonly bossWeakness?: number;
  readonly bossStatuses?: CreatureInstance['statuses'];
  readonly phase?: 1 | 2 | 3;
  readonly maxPhases?: 2 | 3;
  readonly remainingTurns?: number;
  readonly interruptKinds: readonly ('shield_break' | 'counter_element' | 'min_weakness' | 'charge_lock' | 'clear_adds')[];
  readonly interruptMinWeakness?: number;
  readonly pierceShield?: boolean;
  readonly targetRow?: 'front' | 'back' | 'all';
  readonly adds?: readonly CreatureInstance[];
  readonly party: readonly CreatureInstance[];
  readonly skillCooldowns?: Readonly<Record<string, number>>;
  readonly selectedTargetIndex?: number;
  readonly enemyIntents?: BattleState['enemyIntents'];
}

function buildChargingBossScenario(opts: ChargingBossScenarioOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
} {
  const base = enterFirstBattle(17001);
  const spec = getBossArchetypeSpec(opts.archetypeId);
  const bossSpecies = CONTENT_PACK.species.find((s) => s.id === opts.bossSpeciesId);
  if (!bossSpecies) throw new Error(`Unknown boss species: ${opts.bossSpeciesId}`);

  const bossMaxHp = opts.bossMaxHp ?? 180;
  const boss = makeUnit(opts.bossSpeciesId, 'boss_r17_0', 'front', {
    element: opts.bossElement ?? bossSpecies.element,
    hp: opts.bossHp ?? Math.round(bossMaxHp * 0.7),
    maxHp: bossMaxHp,
    shield: opts.bossShield ?? 0,
    weakness: opts.bossWeakness ?? 0,
    statuses: opts.bossStatuses ? [...opts.bossStatuses] : [],
    spd: 5,
    atk: 24,
    def: 12,
  });

  const adds =
    opts.adds ?? [
      makeUnit('corrode_thorn', 'add_r17_back_1', 'back', {
        hp: 40,
        maxHp: 40,
        shield: 0,
        spd: 4,
      }),
    ];
  const enemies = [boss, ...adds];
  const phase = opts.phase ?? 1;
  const maxPhases = opts.maxPhases ?? (spec?.maxPhases === 3 ? 3 : 2);
  const templateCharge = spec?.phaseCharges[phase] ?? spec?.phaseCharges[1];

  const battle: BattleState = {
    ...base.battle!,
    turn: 2,
    isBoss: true,
    encounterId: `enc_${opts.archetypeId}`,
    enemies,
    enemyIntents: opts.enemyIntents ?? [],
    skillCooldowns: { ...(opts.skillCooldowns ?? {}) },
    pactTargetUid: boss.uid,
    bossState: {
      archetypeId: opts.archetypeId,
      bossUid: boss.uid,
      phase,
      maxPhases,
      phaseThresholdsBp: maxPhases === 3 ? [7000, 4500] : [5000],
      turnsSinceCharge: 0,
      summonCount: adds.length,
      charge: {
        ultimateId: templateCharge?.ultimateId ?? 'fume_blight',
        element: boss.element,
        targetRow: opts.targetRow ?? templateCharge?.targetRow ?? 'all',
        basePower: templateCharge?.basePower ?? 140,
        pierceShield: opts.pierceShield ?? templateCharge?.pierceShield ?? false,
        remainingTurns: opts.remainingTurns ?? 2,
        totalTurns: 2,
        interruptKinds: [...opts.interruptKinds],
        ...(opts.interruptMinWeakness !== undefined
          ? { interruptMinWeakness: opts.interruptMinWeakness }
          : {}),
        backlashDamageBp: templateCharge?.backlashDamageBp ?? 800,
        backlashWeakness: templateCharge?.backlashWeakness ?? 2,
        backlashVulnerable: templateCharge?.backlashVulnerable ?? 1,
      },
    },
  };

  const state: RunState = {
    ...base,
    floor: maxPhases === 3 ? 5 : 3,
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
    ...(opts.selectedTargetIndex !== undefined
      ? { selectedTargetIndex: opts.selectedTargetIndex }
      : {}),
  });

  return { state, vm };
}

describe('R16 #2 [P1] Commit 17: Boss Coach [Tab] Cross-Row Target Guidance (rowTarget front/back)', () => {
  const generatedCopies: Array<{ readonly label: string; readonly text: string }> = [];

  describe('0. Live sim step() truth: explicit targetIndex overrides rowTarget front & back cleanly', () => {
    it('proves corrode_rend (rowTarget=front) kills back add via targetIndex=1, while corrode_spout / uni_jade_bolt / ember_wisp (rowTarget=back) interrupt front Boss via targetIndex=0', () => {
      // (a) corrode_rend (rowTarget='front') hits & kills 8-HP back escort on f3_fume -> clear_adds interrupt!
      const rustLead = makeUnit('corrode_rust', 'ally_rust_0', 'front', {
        atk: 30,
        spd: 20,
        charge: 1,
        skillIds: ['corrode_rend', 'corrode_dissolve'],
      });
      const weakBackAdd = makeUnit('corrode_thorn', 'add_weak_1', 'back', {
        hp: 8,
        maxHp: 40,
        shield: 0,
        def: 6,
      });
      const clearAddsCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossHp: 140,
        bossShield: 20,
        interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
        targetRow: 'back',
        remainingTurns: 1,
        adds: [weakBackAdd],
        party: [rustLead, makeUnit('seal_stele', 'ally_bench_1', 'back')],
      });
      // Control: omitted targetIndex auto-targets front Boss -> add survives, no clear_adds interrupt
      const autoRend = step(clearAddsCase.state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(autoRend.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
      // Explicit targetIndex=1 overrides rowTarget='front' -> kills back add -> interrupts!
      const tabRend = step(
        clearAddsCase.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CONTENT_PACK,
      );
      expect(
        tabRend.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'clear_adds',
        ),
      ).toBe(true);

      // (b) corrode_spout (Water, rowTarget='back') hits front Fire Boss via targetIndex=0 -> counter_element interrupt!
      const siltLead = makeUnit('corrode_silt', 'ally_silt_0', 'front', {
        atk: 24,
        spd: 22,
        charge: 0,
        skillIds: ['corrode_spout'],
      });
      const spoutCase = buildChargingBossScenario({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        bossHp: 140,
        bossShield: 0,
        phase: 2,
        interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
        pierceShield: true,
        remainingTurns: 2,
        party: [siltLead, makeUnit('seal_stele', 'ally_bench_1', 'back')],
      });
      const autoSpout = step(spoutCase.state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(autoSpout.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
      const tabSpout = step(
        spoutCase.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(
        tabSpout.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'counter_element',
        ),
      ).toBe(true);

      // (c) uni_jade_bolt (Wood, rowTarget='back', charge_lock: 1) hits front Boss via targetIndex=0 -> charge_lock interrupt!
      const jadeLead = makeUnit('seal_jade', 'ally_jade_0', 'front', {
        atk: 20,
        spd: 22,
        charge: 2,
        skillIds: ['uni_jade_bolt'],
      });
      const jadeCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossHp: 140,
        bossShield: 0,
        interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
        targetRow: 'back',
        remainingTurns: 2,
        party: [jadeLead, makeUnit('seal_stele', 'ally_bench_1', 'back')],
      });
      const autoJade = step(jadeCase.state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(autoJade.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
      const tabJade = step(
        jadeCase.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(
        tabJade.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'charge_lock',
        ),
      ).toBe(true);

      // (d) ember_wisp (Water, rowTarget='back', weakness: 1) hits front Water Boss (weakness 1 -> 2) via targetIndex=0 -> min_weakness interrupt!
      const phosphorLead = makeUnit('ember_phosphor', 'ally_phosphor_0', 'front', {
        atk: 20,
        spd: 22,
        charge: 0,
        skillIds: ['ember_wisp'],
      });
      const wispCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'water',
        bossHp: 140,
        bossShield: 0,
        bossWeakness: 1,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 2,
        remainingTurns: 2,
        party: [phosphorLead, makeUnit('seal_stele', 'ally_bench_1', 'back')],
      });
      const autoWisp = step(wispCase.state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(autoWisp.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
      const tabWisp = step(
        wispCase.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(
        tabWisp.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'min_weakness',
        ),
      ).toBe(true);
    });
  });

  describe('1. Link A (clear_adds): rowTarget="front" skills guide [Tab] when unlocked and highlight directly ONLY when manually locked on back add', () => {
    it('coaches [Tab] + [J] (highlightAction=null) for front-row skills (ember_mound_pack / ember_rake_coal / corrode_dissolve) when !targetingAdd, and direct [J] (highlightAction="skill0") when manualTargetOnAdd=true', () => {
      const frontSkills = [
        { skillId: 'ember_mound_pack', skillName: '夯墩护炭', charge: 0 },
        { skillId: 'ember_rake_coal', skillName: '铁钩拨炭', charge: 0 },
        { skillId: 'corrode_dissolve', skillName: '化盾溶骨', charge: 2 },
      ] as const;

      for (const entry of frontSkills) {
        const active = makeUnit('corrode_rust', 'ally_front_skill', 'front', {
          charge: entry.charge,
          skillIds: [entry.skillId],
        });
        const bench = makeUnit('seal_stele', 'ally_bench_safe', 'back', {
          skillIds: ['seal_bulwark'],
        });

        // A1: Default target on Boss (selectedTargetIndex=0, hasManualTargetSelection=false) -> [Tab] to add + [J], highlightAction=null
        const bossTargetCase = buildChargingBossScenario({
          archetypeId: 'f3_fume',
          bossSpeciesId: 'corrode_fume',
          bossElement: 'fire',
          interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
          targetRow: 'back',
          remainingTurns: 1,
          party: [active, bench],
          selectedTargetIndex: 0,
        });
        const hintNeedTab = resolveBossBattleTacticalHint(
          bossTargetCase.state,
          bossTargetCase.vm,
          CONTENT_PACK,
          false,
        );
        expect(hintNeedTab, `${entry.skillId} !targetingAdd`).not.toBeNull();
        expect(hintNeedTab!.stepTag).toBe('蓄力打断');
        expect(hintNeedTab!.highlightAction).toBeNull();
        expect(hintNeedTab!.text).toContain('[Tab]');
        expect(hintNeedTab!.text).toContain('[J]');
        expect(hintNeedTab!.text).toContain(entry.skillName);
        expect(hintNeedTab!.text).toContain('护卫「棘蚀兽」');
        assertCleanCoachCopy(`${hintNeedTab!.stepTag} ${hintNeedTab!.text}`, `LinkA !targetingAdd ${entry.skillId}`);
        generatedCopies.push({ label: `LinkA-Tab-${entry.skillId}`, text: hintNeedTab!.text });

        // A2: Manually locked on back add (selectedTargetIndex=1, hasManualTargetSelection=true) -> direct [J] + highlightAction='skill0', NO [Tab]!
        const addTargetCase = buildChargingBossScenario({
          archetypeId: 'f3_fume',
          bossSpeciesId: 'corrode_fume',
          bossElement: 'fire',
          interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
          targetRow: 'back',
          remainingTurns: 1,
          party: [active, bench],
          selectedTargetIndex: 1,
        });
        const hintManualAdd = resolveBossBattleTacticalHint(
          addTargetCase.state,
          addTargetCase.vm,
          CONTENT_PACK,
          true,
        );
        expect(hintManualAdd, `${entry.skillId} manualTargetOnAdd`).not.toBeNull();
        expect(hintManualAdd!.stepTag).toBe('蓄力打断');
        expect(hintManualAdd!.highlightAction).toBe('skill0');
        expect(hintManualAdd!.text).not.toContain('[Tab]');
        expect(hintManualAdd!.text).toContain('[J]');
        expect(hintManualAdd!.text).toContain(entry.skillName);
        assertCleanCoachCopy(`${hintManualAdd!.stepTag} ${hintManualAdd!.text}`, `LinkA manualAdd ${entry.skillId}`);
        generatedCopies.push({ label: `LinkA-Manual-${entry.skillId}`, text: hintManualAdd!.text });

        // A3: Safety guard — implicit targetingAdd=true WITHOUT hasManualTargetSelection=true MUST NOT directly pulse [J]!
        const hintImplicitAdd = resolveBossBattleTacticalHint(
          addTargetCase.state,
          addTargetCase.vm,
          CONTENT_PACK,
          false,
        );
        expect(hintImplicitAdd, `${entry.skillId} implicit targetingAdd`).not.toBeNull();
        expect(hintImplicitAdd!.highlightAction).toBeNull();
        expect(hintImplicitAdd!.text).toContain('[Tab]');
        expect(hintImplicitAdd!.text).toContain(entry.skillName);
        assertCleanCoachCopy(`${hintImplicitAdd!.stepTag} ${hintImplicitAdd!.text}`, `LinkA implicitAdd ${entry.skillId}`);
      }
    });

    it('prefers direct back-row/AoE clear_adds skill over rowTarget="front" skill when !targetingAdd, and avoids duplicate escort label with 2 living adds', () => {
      // Direct-hit priority: [J] ember_mound_pack (rowTarget='front') + [K] echo_bell (rowTarget='back') -> prefers direct [K] with NO [Tab]!
      const hybridActive = makeUnit('echo_eave', 'ally_hybrid_0', 'front', {
        charge: 0,
        skillIds: ['ember_mound_pack', 'echo_bell'],
      });
      const directPrefCase = buildChargingBossScenario({
        archetypeId: 'f5_abyss_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        phase: 1,
        maxPhases: 3,
        interruptKinds: ['clear_adds', 'counter_element'],
        targetRow: 'back',
        remainingTurns: 1,
        party: [hybridActive, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        selectedTargetIndex: 0,
      });
      const directPrefHint = resolveBossBattleTacticalHint(
        directPrefCase.state,
        directPrefCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(directPrefHint).not.toBeNull();
      expect(directPrefHint!.highlightAction).toBe('skill1');
      expect(directPrefHint!.text).not.toContain('[Tab]');
      expect(directPrefHint!.text).toContain('檐铃惊夜');
      assertCleanCoachCopy(`${directPrefHint!.stepTag} ${directPrefHint!.text}`, 'LinkA direct pref');

      // Multi-add (2 living back adds) with sole clear_adds route & [J] ember_mound_pack -> [Tab] + clean non-duplicated copy
      const frontOnly = makeUnit('corrode_rust', 'ally_front_multi', 'front', {
        charge: 0,
        skillIds: ['ember_mound_pack'],
      });
      const multiAddSoleCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        interruptKinds: ['clear_adds'],
        targetRow: 'back',
        remainingTurns: 1,
        adds: [
          makeUnit('corrode_thorn', 'add_1', 'back', { hp: 30, maxHp: 40 }),
          makeUnit('corrode_moss', 'add_2', 'back', { hp: 35, maxHp: 40 }),
        ],
        party: [frontOnly, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        selectedTargetIndex: 0,
      });
      const multiSoleHint = resolveBossBattleTacticalHint(
        multiAddSoleCase.state,
        multiAddSoleCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(multiSoleHint).not.toBeNull();
      expect(multiSoleHint!.highlightAction).toBeNull();
      expect(multiSoleHint!.text).toContain('[Tab]');
      expect(multiSoleHint!.text).toContain('夯墩护炭');
      expect(multiSoleHint!.text.match(/护卫「棘蚀兽」/g)?.length ?? 0).toBe(1);
      assertCleanCoachCopy(`${multiSoleHint!.stepTag} ${multiSoleHint!.text}`, 'LinkA multi-add sole clear_adds');
      generatedCopies.push({ label: 'LinkA-MultiAdd-Sole', text: multiSoleHint!.text });

      // Multi-add (2 living back adds) with OR alt interrupt routes & only 70%-penalized front-row skill -> yields to OR/bench fallback (aligns with r68-boss-interrupt-clarity)
      const multiAddOrCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
        targetRow: 'back',
        remainingTurns: 1,
        adds: [
          makeUnit('corrode_thorn', 'add_1', 'back', { hp: 30, maxHp: 40 }),
          makeUnit('corrode_moss', 'add_2', 'back', { hp: 35, maxHp: 40 }),
        ],
        party: [frontOnly, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        selectedTargetIndex: 0,
      });
      const multiOrHint = resolveBossBattleTacticalHint(
        multiAddOrCase.state,
        multiAddOrCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(multiOrHint).not.toBeNull();
      expect(multiOrHint!.highlightAction).toBeNull();
      expect(multiOrHint!.text).toContain('清完 2 名护卫');
      expect(multiOrHint!.text).not.toContain('夯墩护炭');
      assertCleanCoachCopy(`${multiOrHint!.stepTag} ${multiOrHint!.text}`, 'LinkA multi-add OR yield');
      generatedCopies.push({ label: 'LinkA-MultiAdd-OR', text: multiOrHint!.text });
    });
  });

  describe('2. Link B Active: rowTarget="back" counter / shield-pressure / charge_lock / min_weakness skills guide [Tab] lock and yield to direct skills', () => {
    it('coaches active corrode_spout (Water, rowTarget="back") via [Tab] lock on Fire Boss when unlocked, direct highlight when locked, and prioritizes direct uni_night_tide when both are castable', () => {
      // B1a: Only corrode_spout castable (uni_night_tide on cooldown), default target on Boss (!hasManualTargetSelection)
      const siltOnlySpout = makeUnit('corrode_silt', 'ally_silt_active', 'front', {
        charge: 0,
        skillIds: ['corrode_spout', 'uni_night_tide'],
      });
      const spoutOnlyCase = buildChargingBossScenario({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
        pierceShield: true,
        remainingTurns: 2,
        party: [siltOnlySpout, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        skillCooldowns: { 'ally_silt_active:uni_night_tide': 2 },
        selectedTargetIndex: 0,
      });

      const hintAuto = resolveBossBattleTacticalHint(
        spoutOnlyCase.state,
        spoutOnlyCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintAuto).not.toBeNull();
      expect(hintAuto!.stepTag).toBe('蓄力打断');
      expect(hintAuto!.highlightAction).toBeNull();
      expect(hintAuto!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hintAuto!.text).not.toContain('连按 [Tab]');
      expect(hintAuto!.text).toContain('[J]');
      expect(hintAuto!.text).toContain('暗渠喷浊');
      assertCleanCoachCopy(`${hintAuto!.stepTag} ${hintAuto!.text}`, 'LinkB active spout auto');
      generatedCopies.push({ label: 'LinkB-Active-Spout-Auto', text: hintAuto!.text });

      // B1b: Already manually locked on Boss -> direct [J] + highlightAction='skill0', NO [Tab]!
      const hintLocked = resolveBossBattleTacticalHint(
        spoutOnlyCase.state,
        spoutOnlyCase.vm,
        CONTENT_PACK,
        true,
      );
      expect(hintLocked).not.toBeNull();
      expect(hintLocked!.highlightAction).toBe('skill0');
      expect(hintLocked!.text).not.toContain('[Tab]');
      expect(hintLocked!.text).toContain('暗渠喷浊');
      assertCleanCoachCopy(`${hintLocked!.stepTag} ${hintLocked!.text}`, 'LinkB active spout locked');

      // B1c: Targeting back add (selectedTargetIndex=1) -> '切回镇守' + [J] + highlightAction=null
      const onAddVm = projectRunStateToViewModel(spoutOnlyCase.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const hintOnAdd = resolveBossBattleTacticalHint(
        spoutOnlyCase.state,
        onAddVm,
        CONTENT_PACK,
        true,
      );
      expect(hintOnAdd).not.toBeNull();
      expect(hintOnAdd!.highlightAction).toBeNull();
      expect(hintOnAdd!.text).toContain('先按 [Tab] 切回镇守');
      expect(hintOnAdd!.text).toContain('暗渠喷浊');
      assertCleanCoachCopy(`${hintOnAdd!.stepTag} ${hintOnAdd!.text}`, 'LinkB active spout onAdd');

      // B1d: bindingView === null guard -> MUST NOT relax rowTarget='back'
      const nullBindingVm: UiViewModel = {
        ...spoutOnlyCase.vm,
        battle: spoutOnlyCase.vm.battle ? { ...spoutOnlyCase.vm.battle, binding: null } : null,
      };
      const hintNullBinding = resolveBossBattleTacticalHint(
        spoutOnlyCase.state,
        nullBindingVm,
        CONTENT_PACK,
        true,
      );
      expect(hintNullBinding?.text ?? '').not.toContain('暗渠喷浊');

      // B2: Both [J] corrode_spout (rowTarget='back') AND [K] uni_night_tide (direct enemy_single Water) ready
      //     -> direct [K] 夜泉敛气 strictly preferred over [J] 暗渠喷浊 with highlightAction='skill1'!
      const bothReadyCase = buildChargingBossScenario({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
        pierceShield: true,
        remainingTurns: 2,
        party: [siltOnlySpout, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        selectedTargetIndex: 0,
      });
      const hintDirectWins = resolveBossBattleTacticalHint(
        bothReadyCase.state,
        bothReadyCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintDirectWins).not.toBeNull();
      expect(hintDirectWins!.highlightAction).toBe('skill1');
      expect(hintDirectWins!.text).not.toContain('[Tab]');
      expect(hintDirectWins!.text).toContain('夜泉敛气');
      assertCleanCoachCopy(`${hintDirectWins!.stepTag} ${hintDirectWins!.text}`, 'LinkB direct beats back');
    });

    it('coaches active rowTarget="back" counter shield-pressure skill (isCounterShieldSlot) via [Tab] lock when Boss wants shield_break and active lacks strip_shield', () => {
      const siltLead = makeUnit('corrode_silt', 'ally_silt_shield', 'front', {
        charge: 0,
        skillIds: ['corrode_spout'],
      });
      const shieldPressCase = buildChargingBossScenario({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        bossShield: 28,
        interruptKinds: ['shield_break'],
        pierceShield: false,
        remainingTurns: 1,
        party: [siltLead, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        selectedTargetIndex: 0,
      });
      const hint = resolveBossBattleTacticalHint(
        shieldPressCase.state,
        shieldPressCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hint).not.toBeNull();
      expect(hint!.stepTag).toBe('蓄力打断');
      expect(hint!.highlightAction).toBeNull();
      expect(hint!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hint!.text).not.toContain('连按 [Tab]');
      expect(hint!.text).toContain('[J]');
      expect(hint!.text).toContain('暗渠喷浊');
      assertCleanCoachCopy(`${hint!.stepTag} ${hint!.text}`, 'LinkB active shield-pressure spout');
      generatedCopies.push({ label: 'LinkB-ShieldPressure-Spout', text: hint!.text });
    });

    it('coaches active uni_jade_bolt (charge_lock, rowTarget="back") and ember_wisp (weakness, rowTarget="back") via [Tab] lock, while preferring direct uni_night_tide when castable', () => {
      // B4a: Only [J] uni_jade_bolt (charge_lock, rowTarget='back') castable
      const jadeOnly = makeUnit('seal_jade', 'ally_jade_ctrl', 'front', {
        charge: 2,
        skillIds: ['uni_jade_bolt'],
      });
      const jadeCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        interruptKinds: ['charge_lock'],
        targetRow: 'back',
        remainingTurns: 2,
        party: [jadeOnly, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        selectedTargetIndex: 0,
      });
      const hintJadeTab = resolveBossBattleTacticalHint(
        jadeCase.state,
        jadeCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintJadeTab).not.toBeNull();
      expect(hintJadeTab!.stepTag).toBe('蓄力打断');
      expect(hintJadeTab!.highlightAction).toBeNull();
      expect(hintJadeTab!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hintJadeTab!.text).not.toContain('连按 [Tab]');
      expect(hintJadeTab!.text).toContain('[J]');
      expect(hintJadeTab!.text).toContain('青竹截脉');
      assertCleanCoachCopy(`${hintJadeTab!.stepTag} ${hintJadeTab!.text}`, 'LinkB active uni_jade_bolt Tab');
      generatedCopies.push({ label: 'LinkB-Active-JadeBolt-Tab', text: hintJadeTab!.text });

      // bindingView === null guard suppresses active uni_jade_bolt
      const nullBindingJadeVm: UiViewModel = {
        ...jadeCase.vm,
        battle: jadeCase.vm.battle ? { ...jadeCase.vm.battle, binding: null } : null,
      };
      expect(
        resolveBossBattleTacticalHint(jadeCase.state, nullBindingJadeVm, CONTENT_PACK, true)?.text ?? '',
      ).not.toContain('青竹截脉');

      // B4b: Direct control priority — [J] uni_jade_bolt (rowTarget='back') + [K] uni_night_tide (direct enemy_single charge_lock)
      //      -> prefers direct [K] 夜泉敛气 with highlightAction='skill1' and NO [Tab]!
      const jadeAndNight = makeUnit('seal_jade', 'ally_jade_night', 'front', {
        charge: 2,
        skillIds: ['uni_jade_bolt', 'uni_night_tide'],
      });
      const directCtrlCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        interruptKinds: ['charge_lock'],
        targetRow: 'back',
        remainingTurns: 2,
        party: [jadeAndNight, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        selectedTargetIndex: 0,
      });
      const hintDirectCtrl = resolveBossBattleTacticalHint(
        directCtrlCase.state,
        directCtrlCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintDirectCtrl).not.toBeNull();
      expect(hintDirectCtrl!.highlightAction).toBe('skill1');
      expect(hintDirectCtrl!.text).not.toContain('[Tab]');
      expect(hintDirectCtrl!.text).toContain('夜泉敛气');
      assertCleanCoachCopy(`${hintDirectCtrl!.stepTag} ${hintDirectCtrl!.text}`, 'LinkB direct control beats back');

      // B4c: Active ember_wisp (weakness: 1, rowTarget='back') with bossWeakness=1 / requiredWeakness=2
      const phosphorOnly = makeUnit('ember_phosphor', 'ally_wisp_weak', 'front', {
        charge: 0,
        skillIds: ['ember_wisp'],
      });
      const wispWeakCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'water',
        bossWeakness: 1,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 2,
        remainingTurns: 2,
        party: [phosphorOnly, makeUnit('seal_stele', 'ally_bench_1', 'back')],
        selectedTargetIndex: 0,
      });
      const hintWispTab = resolveBossBattleTacticalHint(
        wispWeakCase.state,
        wispWeakCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintWispTab).not.toBeNull();
      expect(hintWispTab!.highlightAction).toBeNull();
      expect(hintWispTab!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hintWispTab!.text).not.toContain('连按 [Tab]');
      expect(hintWispTab!.text).toContain('寒磷掠影');
      assertCleanCoachCopy(`${hintWispTab!.stepTag} ${hintWispTab!.text}`, 'LinkB active ember_wisp Tab');
      generatedCopies.push({ label: 'LinkB-Active-EmberWisp-Tab', text: hintWispTab!.text });

      // Manually locked on Boss -> direct highlightAction='skill0', NO [Tab]
      const hintWispLocked = resolveBossBattleTacticalHint(
        wispWeakCase.state,
        wispWeakCase.vm,
        CONTENT_PACK,
        true,
      );
      expect(hintWispLocked).not.toBeNull();
      expect(hintWispLocked!.highlightAction).toBe('skill0');
      expect(hintWispLocked!.text).not.toContain('[Tab]');
      expect(hintWispLocked!.text).toContain('寒磷掠影');
    });
  });

  describe('3. Link B Bench (remainingTurns >= 2): recommends rowTarget="back" bench switch with [Tab] lock note and strictly prefers direct bench skills', () => {
    it('recommends switching in corrode_silt (corrode_spout, rowTarget="back") with [Tab] lock note when no direct Water bench exists, and prefers direct Water bench when available', () => {
      const neutralLead = makeUnit('seal_stele', 'ally_lead_neutral', 'front', {
        hp: 120,
        maxHp: 120,
        skillIds: ['seal_bulwark'],
      });
      const siltBenchBackOnly = makeUnit('corrode_silt', 'ally_bench_silt', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 0,
        skillIds: ['corrode_spout', 'uni_night_tide'],
      });
      const directWaterBench = makeUnit('echo_well', 'ally_bench_well', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 0,
        skillIds: ['echo_ripple'],
      });

      // B5a: Only [2] corrode_silt (uni_night_tide on CD=2 so only corrode_spout ready next turn) -> recommends [2] + [Tab] lock + 暗渠喷浊!
      const benchBackCase = buildChargingBossScenario({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        interruptKinds: ['counter_element'],
        pierceShield: true,
        remainingTurns: 2,
        party: [neutralLead, siltBenchBackOnly],
        skillCooldowns: { 'ally_bench_silt:uni_night_tide': 2 },
        selectedTargetIndex: 0,
      });
      const hintBenchBack = resolveBossBattleTacticalHint(
        benchBackCase.state,
        benchBackCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintBenchBack).not.toBeNull();
      expect(hintBenchBack!.stepTag).toBe('蓄力打断');
      expect(hintBenchBack!.highlightAction).toBeNull();
      expect(hintBenchBack!.text).toContain('[2]');
      expect(hintBenchBack!.text).toContain('淤蚀兽');
      expect(hintBenchBack!.text).toContain('后按 [Tab] 锁定镇守');
      expect(hintBenchBack!.text).not.toContain('连按 [Tab]');
      expect(hintBenchBack!.text).toContain('暗渠喷浊');
      assertCleanCoachCopy(`${hintBenchBack!.stepTag} ${hintBenchBack!.text}`, 'LinkB bench spout Tab');
      generatedCopies.push({ label: 'LinkB-Bench-Spout-Tab', text: hintBenchBack!.text });

      // B5a-onAdd: When already targeting back add (selectedTargetIndex=1, targetingOtherFoe=true), single [Tab] returns to Boss
      const benchBackOnAddVm = projectRunStateToViewModel(benchBackCase.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const hintBenchBackOnAdd = resolveBossBattleTacticalHint(
        benchBackCase.state,
        benchBackOnAddVm,
        CONTENT_PACK,
        true,
      );
      expect(hintBenchBackOnAdd).not.toBeNull();
      expect(hintBenchBackOnAdd!.highlightAction).toBeNull();
      expect(hintBenchBackOnAdd!.text).toContain('后按 [Tab] 切回镇守');
      expect(hintBenchBackOnAdd!.text).not.toContain('连按 [Tab]');
      expect(hintBenchBackOnAdd!.text).toContain('暗渠喷浊');
      assertCleanCoachCopy(
        `${hintBenchBackOnAdd!.stepTag} ${hintBenchBackOnAdd!.text}`,
        'LinkB bench spout onAdd',
      );
      generatedCopies.push({ label: 'LinkB-Bench-Spout-OnAdd', text: hintBenchBackOnAdd!.text });

      // B5b: Direct bench [3] echo_well (echo_ripple, rowTarget=undefined) ALSO present -> strictly prefers [3] over [2] with NO [Tab]!
      const benchPrefCase = buildChargingBossScenario({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        interruptKinds: ['counter_element'],
        pierceShield: true,
        remainingTurns: 2,
        party: [neutralLead, siltBenchBackOnly, directWaterBench],
        skillCooldowns: { 'ally_bench_silt:uni_night_tide': 2 },
        selectedTargetIndex: 0,
      });
      const hintDirectBench = resolveBossBattleTacticalHint(
        benchPrefCase.state,
        benchPrefCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintDirectBench).not.toBeNull();
      expect(hintDirectBench!.text).toContain('[3]');
      expect(hintDirectBench!.text).toContain('井鸣兽');
      expect(hintDirectBench!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(`${hintDirectBench!.stepTag} ${hintDirectBench!.text}`, 'LinkB direct bench beats back bench');

      // B5c: Lethal switch guard still blocks 1-HP corrode_silt bench switch
      const lethalSilt = makeUnit('corrode_silt', 'ally_bench_silt_lethal', 'back', {
        hp: 1,
        maxHp: 88,
        shield: 0,
        skillIds: ['corrode_spout'],
      });
      const lethalBenchCase = buildChargingBossScenario({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        interruptKinds: ['counter_element'],
        pierceShield: true,
        remainingTurns: 2,
        party: [neutralLead, lethalSilt],
        enemyIntents: [
          {
            actorUid: 'add_r17_back_1',
            skillId: 'corrode_briar',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 40,
          },
        ],
        selectedTargetIndex: 0,
      });
      expect(lethalBenchCase.vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      const hintLethalSkipped = resolveBossBattleTacticalHint(
        lethalBenchCase.state,
        lethalBenchCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintLethalSkipped?.text ?? '').not.toContain('淤蚀兽');
      expect(hintLethalSkipped?.text ?? '').not.toContain('[2]');
    });

    it('recommends switching in bench uni_jade_bolt (charge_lock, rowTarget="back") & ember_wisp (weakness, rowTarget="back") with [Tab] lock note, and prefers direct uni_night_tide bench when available', () => {
      const neutralLead = makeUnit('seal_stele', 'ally_lead_ctrl', 'front', {
        hp: 120,
        maxHp: 120,
        skillIds: ['seal_bulwark'],
      });
      const jadeBench = makeUnit('seal_jade', 'ally_bench_jade', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 2,
        skillIds: ['uni_jade_bolt'],
      });
      const wellDirectBench = makeUnit('echo_well', 'ally_bench_well_lock', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 0,
        skillIds: ['uni_night_tide'],
      });

      // B6a: Only [2] seal_jade (uni_jade_bolt, rowTarget='back', charge_lock: 1) on bench -> recommends [2] + [Tab] + 青竹截脉!
      const benchJadeCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        interruptKinds: ['charge_lock'],
        targetRow: 'back',
        remainingTurns: 2,
        party: [neutralLead, jadeBench],
        selectedTargetIndex: 0,
      });
      const hintBenchJade = resolveBossBattleTacticalHint(
        benchJadeCase.state,
        benchJadeCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintBenchJade).not.toBeNull();
      expect(hintBenchJade!.stepTag).toBe('蓄力打断');
      expect(hintBenchJade!.highlightAction).toBeNull();
      expect(hintBenchJade!.text).toContain('[2]');
      expect(hintBenchJade!.text).toContain('玉印兽');
      expect(hintBenchJade!.text).toContain('后按 [Tab] 锁定镇守');
      expect(hintBenchJade!.text).not.toContain('连按 [Tab]');
      expect(hintBenchJade!.text).toContain('青竹截脉');
      assertCleanCoachCopy(`${hintBenchJade!.stepTag} ${hintBenchJade!.text}`, 'LinkB bench uni_jade_bolt Tab');
      generatedCopies.push({ label: 'LinkB-Bench-JadeBolt-Tab', text: hintBenchJade!.text });

      // B6a-onAdd: When already targeting back add (targetingOtherFoe=true), single [Tab] returns to Boss
      const benchJadeOnAddVm = projectRunStateToViewModel(benchJadeCase.state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const hintBenchJadeOnAdd = resolveBossBattleTacticalHint(
        benchJadeCase.state,
        benchJadeOnAddVm,
        CONTENT_PACK,
        true,
      );
      expect(hintBenchJadeOnAdd).not.toBeNull();
      expect(hintBenchJadeOnAdd!.highlightAction).toBeNull();
      expect(hintBenchJadeOnAdd!.text).toContain('后按 [Tab] 切回镇守');
      expect(hintBenchJadeOnAdd!.text).not.toContain('连按 [Tab]');
      expect(hintBenchJadeOnAdd!.text).toContain('青竹截脉');
      assertCleanCoachCopy(
        `${hintBenchJadeOnAdd!.stepTag} ${hintBenchJadeOnAdd!.text}`,
        'LinkB bench uni_jade_bolt onAdd',
      );
      generatedCopies.push({ label: 'LinkB-Bench-JadeBolt-OnAdd', text: hintBenchJadeOnAdd!.text });

      // B6b: Direct [3] echo_well (uni_night_tide, enemy_single charge_lock) ALSO on bench -> strictly prefers [3] with NO [Tab]!
      const benchCtrlPrefCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        interruptKinds: ['charge_lock'],
        targetRow: 'back',
        remainingTurns: 2,
        party: [neutralLead, jadeBench, wellDirectBench],
        selectedTargetIndex: 0,
      });
      const hintDirectBenchCtrl = resolveBossBattleTacticalHint(
        benchCtrlPrefCase.state,
        benchCtrlPrefCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintDirectBenchCtrl).not.toBeNull();
      expect(hintDirectBenchCtrl!.text).toContain('[3]');
      expect(hintDirectBenchCtrl!.text).toContain('井鸣兽');
      expect(hintDirectBenchCtrl!.text).toContain('夜泉敛气');
      expect(hintDirectBenchCtrl!.text).not.toContain('[Tab]');
      assertCleanCoachCopy(`${hintDirectBenchCtrl!.stepTag} ${hintDirectBenchCtrl!.text}`, 'LinkB direct bench ctrl beats back');

      // B6c: Bench ember_phosphor (ember_wisp, weakness: 1, rowTarget='back') when bossWeakness=1 / requiredWeakness=2
      const phosphorBench = makeUnit('ember_phosphor', 'ally_bench_wisp', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 0,
        skillIds: ['ember_wisp'],
      });
      const benchWeakCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'water',
        bossWeakness: 1,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 2,
        targetRow: 'back',
        remainingTurns: 2,
        party: [neutralLead, phosphorBench],
        selectedTargetIndex: 0,
      });
      const hintBenchWeak = resolveBossBattleTacticalHint(
        benchWeakCase.state,
        benchWeakCase.vm,
        CONTENT_PACK,
        false,
      );
      expect(hintBenchWeak).not.toBeNull();
      expect(hintBenchWeak!.highlightAction).toBeNull();
      expect(hintBenchWeak!.text).toContain('[2]');
      expect(hintBenchWeak!.text).toContain('磷烬兽');
      expect(hintBenchWeak!.text).toContain('后按 [Tab] 锁定镇守');
      expect(hintBenchWeak!.text).not.toContain('连按 [Tab]');
      expect(hintBenchWeak!.text).toContain('寒磷掠影');
      assertCleanCoachCopy(`${hintBenchWeak!.stepTag} ${hintBenchWeak!.text}`, 'LinkB bench ember_wisp Tab');
      generatedCopies.push({ label: 'LinkB-Bench-EmberWisp-Tab', text: hintBenchWeak!.text });
    });
  });

  describe('3b. R2 Red-Team Regressions: bilateral [Tab] state machine, echo_snap target-stack cost, & bench null-binding guard', () => {
    it('proves bilateral 3-step Boss lock transition (auto-target -> 1st [Tab] on add -> 2nd [Tab]/click on Boss) for counter, counterShield, and control', () => {
      const siltLead = makeUnit('corrode_silt', 'ally_bilateral_silt', 'front', {
        charge: 0,
        skillIds: ['corrode_spout'],
      });
      const jadeLead = makeUnit('seal_jade', 'ally_bilateral_jade', 'front', {
        charge: 2,
        skillIds: ['uni_jade_bolt'],
      });
      const bench = makeUnit('seal_stele', 'ally_bilateral_bench', 'back', {
        skillIds: ['seal_bulwark'],
      });

      const cases = [
        {
          label: 'active counterSlot',
          skillName: '暗渠喷浊',
          scenario: buildChargingBossScenario({
            archetypeId: 'f3_kiln',
            bossSpeciesId: 'ember_kiln',
            bossElement: 'fire',
            phase: 2,
            interruptKinds: ['counter_element'],
            pierceShield: true,
            remainingTurns: 2,
            party: [siltLead, bench],
          }),
        },
        {
          label: 'active counterShieldSlot',
          skillName: '暗渠喷浊',
          scenario: buildChargingBossScenario({
            archetypeId: 'f3_abyss',
            bossSpeciesId: 'ember_kiln',
            bossElement: 'fire',
            bossShield: 28,
            interruptKinds: ['shield_break'],
            pierceShield: false,
            remainingTurns: 1,
            party: [siltLead, bench],
          }),
        },
        {
          label: 'active controlHint',
          skillName: '青竹截脉',
          scenario: buildChargingBossScenario({
            archetypeId: 'f3_fume',
            bossSpeciesId: 'corrode_fume',
            bossElement: 'fire',
            interruptKinds: ['charge_lock'],
            targetRow: 'back',
            remainingTurns: 2,
            party: [jadeLead, bench],
          }),
        },
      ] as const;

      for (const entry of cases) {
        // Step 1: Default auto-target (selectedTargetIndex = 0 / omitted, hasManualTargetSelection = false)
        const vmAuto = projectRunStateToViewModel(entry.scenario.state, {
          content: CONTENT_PACK,
          selectedTargetIndex: 0,
        });
        const h1 = resolveBossBattleTacticalHint(entry.scenario.state, vmAuto, CONTENT_PACK, false);
        expect(h1, `${entry.label} step 1`).not.toBeNull();
        expect(h1!.highlightAction).toBeNull();
        expect(h1!.text).toContain('先按 [Tab] 锁定镇守');
        expect(h1!.text).not.toContain('连按 [Tab]');
        expect(h1!.text).toContain(entry.skillName);
        assertCleanCoachCopy(`${h1!.stepTag} ${h1!.text}`, `${entry.label} step 1`);

        // Step 2: After 1 [Tab] (selectedTargetIndex = 1, targetingOtherFoe = true)
        const vmAfterOneTab = projectRunStateToViewModel(entry.scenario.state, {
          content: CONTENT_PACK,
          selectedTargetIndex: 1,
        });
        const h2 = resolveBossBattleTacticalHint(
          entry.scenario.state,
          vmAfterOneTab,
          CONTENT_PACK,
          true,
        );
        expect(h2, `${entry.label} step 2`).not.toBeNull();
        expect(h2!.highlightAction).toBeNull();
        expect(h2!.text).toContain('先按 [Tab] 切回镇守');
        expect(h2!.text).not.toContain('连按 [Tab]');
        expect(h2!.text).toContain(entry.skillName);
        assertCleanCoachCopy(`${h2!.stepTag} ${h2!.text}`, `${entry.label} step 2`);

        // Step 3: After 2nd [Tab] / clicking Boss (selectedTargetIndex = 0, hasManualTargetSelection = true)
        const h3 = resolveBossBattleTacticalHint(entry.scenario.state, vmAuto, CONTENT_PACK, true);
        expect(h3, `${entry.label} step 3`).not.toBeNull();
        expect(h3!.highlightAction).toBe('skill0');
        expect(h3!.text).not.toContain('[Tab]');
        expect(h3!.text).toContain(entry.skillName);
        assertCleanCoachCopy(`${h3!.stepTag} ${h3!.text}`, `${entry.label} step 3`);
      }
    });

    it('rejects echo_snap (断弦绝响) when charging Metal Boss holds 0 or 1 echo stacks even if back add holds 2 echo stacks (counter_element & shield_break), and recommends it when Boss holds >= 2 echo stacks', () => {
      const snapLead = makeUnit('echo_eave', 'ally_echo_snap_0', 'front', {
        atk: 26,
        spd: 22,
        charge: 0,
        skillIds: ['echo_snap'],
      });
      const bench = makeUnit('seal_stele', 'ally_snap_bench_1', 'back', {
        skillIds: ['seal_bulwark'],
      });
      const addWithTwoEcho = makeUnit('corrode_thorn', 'add_echo_2', 'back', {
        hp: 40,
        maxHp: 40,
        statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
      });
      const addWithZeroEcho = makeUnit('corrode_thorn', 'add_echo_0', 'back', {
        hp: 40,
        maxHp: 40,
        statuses: [],
      });

      const modes = [
        {
          label: 'counter_element',
          interruptKinds: ['counter_element'] as const,
          bossShield: 0,
          pierceShield: true,
        },
        {
          label: 'shield_break',
          interruptKinds: ['shield_break'] as const,
          bossShield: 28,
          pierceShield: false,
        },
      ] as const;

      for (const mode of modes) {
        // Trap case: Boss has 0 or 1 echo stacks, back add has 2 echo stacks, selectedTargetIndex omitted
        // (matching ExploreScene auto-target where liveAdapter evaluates echo_snap against backRowTarget -> castable: true!)
        for (const bossEcho of [0, 1] as const) {
          const trapCase = buildChargingBossScenario({
            archetypeId: 'f3_kiln',
            bossSpeciesId: 'ember_kiln',
            bossElement: 'metal',
            bossShield: mode.bossShield,
            bossStatuses:
              bossEcho > 0 ? [{ id: 'echo', stacks: bossEcho, duration: 3 }] : [],
            phase: 2,
            interruptKinds: mode.interruptKinds,
            pierceShield: mode.pierceShield,
            remainingTurns: 2,
            adds: [addWithTwoEcho],
            party: [snapLead, bench],
          });
          // Confirm the liveAdapter trap precondition: slot appears castable against back add!
          expect(trapCase.vm.party[0]?.skills?.[0]?.id).toBe('echo_snap');
          expect(trapCase.vm.party[0]?.skills?.[0]?.castable).toBe(true);

          const hintAuto = resolveBossBattleTacticalHint(
            trapCase.state,
            trapCase.vm,
            CONTENT_PACK,
            false,
          );
          expect(hintAuto?.text ?? '', `${mode.label} bossEcho=${bossEcho} auto`).not.toContain(
            '断弦绝响',
          );

          // Also check targeting back add (selectedTargetIndex=1 -> slot.castable === true on back add)
          const vmOnAdd = projectRunStateToViewModel(trapCase.state, {
            content: CONTENT_PACK,
            selectedTargetIndex: 1,
          });
          expect(vmOnAdd.party[0]?.skills?.[0]?.castable).toBe(true);
          const hintOnAdd = resolveBossBattleTacticalHint(
            trapCase.state,
            vmOnAdd,
            CONTENT_PACK,
            true,
          );
          expect(hintOnAdd?.text ?? '', `${mode.label} bossEcho=${bossEcho} onAdd`).not.toContain(
            '断弦绝响',
          );

          // Live sim proof: casting echo_snap directly at Boss (targetIndex=0) with <2 echo stacks fails to interrupt!
          const simFail = step(
            trapCase.state,
            { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
            CONTENT_PACK,
          );
          expect(simFail.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
        }

        // Positive case A: Boss has 2 echo stacks + back add has 2 echo stacks -> recommended!
        const readyBothCase = buildChargingBossScenario({
          archetypeId: 'f3_kiln',
          bossSpeciesId: 'ember_kiln',
          bossElement: 'metal',
          bossShield: mode.bossShield,
          bossStatuses: [{ id: 'echo', stacks: 2, duration: 3 }],
          phase: 2,
          interruptKinds: mode.interruptKinds,
          pierceShield: mode.pierceShield,
          remainingTurns: 2,
          adds: [addWithTwoEcho],
          party: [snapLead, bench],
        });
        const hintReadyAuto = resolveBossBattleTacticalHint(
          readyBothCase.state,
          readyBothCase.vm,
          CONTENT_PACK,
          false,
        );
        expect(hintReadyAuto, `${mode.label} bossEcho=2 auto`).not.toBeNull();
        expect(hintReadyAuto!.highlightAction).toBeNull();
        expect(hintReadyAuto!.text).toContain('先按 [Tab] 锁定镇守');
        expect(hintReadyAuto!.text).not.toContain('连按 [Tab]');
        expect(hintReadyAuto!.text).toContain('断弦绝响');
        assertCleanCoachCopy(
          `${hintReadyAuto!.stepTag} ${hintReadyAuto!.text}`,
          `echo_snap ${mode.label} ready auto`,
        );
        generatedCopies.push({ label: `EchoSnap-${mode.label}-Auto`, text: hintReadyAuto!.text });

        // Positive case B: Boss has 2 echo stacks + back add has 0 echo stacks -> STILL recommended with Boss-lock prompt,
        // and directly highlighted once manually locked on Boss!
        const readyBossOnlyCase = buildChargingBossScenario({
          archetypeId: 'f3_kiln',
          bossSpeciesId: 'ember_kiln',
          bossElement: 'metal',
          bossShield: mode.bossShield,
          bossStatuses: [{ id: 'echo', stacks: 2, duration: 3 }],
          phase: 2,
          interruptKinds: mode.interruptKinds,
          pierceShield: mode.pierceShield,
          remainingTurns: 2,
          adds: [addWithZeroEcho],
          party: [snapLead, bench],
        });
        const hintBossOnlyAuto = resolveBossBattleTacticalHint(
          readyBossOnlyCase.state,
          readyBossOnlyCase.vm,
          CONTENT_PACK,
          false,
        );
        expect(hintBossOnlyAuto, `${mode.label} bossEcho=2 addEcho=0 auto`).not.toBeNull();
        expect(hintBossOnlyAuto!.highlightAction).toBeNull();
        expect(hintBossOnlyAuto!.text).toContain('先按 [Tab] 锁定镇守');
        expect(hintBossOnlyAuto!.text).not.toContain('连按 [Tab]');
        expect(hintBossOnlyAuto!.text).toContain('断弦绝响');

        const vmLockedBoss = projectRunStateToViewModel(readyBossOnlyCase.state, {
          content: CONTENT_PACK,
          selectedTargetIndex: 0,
        });
        const hintBossOnlyLocked = resolveBossBattleTacticalHint(
          readyBossOnlyCase.state,
          vmLockedBoss,
          CONTENT_PACK,
          true,
        );
        expect(hintBossOnlyLocked, `${mode.label} bossEcho=2 locked`).not.toBeNull();
        expect(hintBossOnlyLocked!.highlightAction).toBe('skill0');
        expect(hintBossOnlyLocked!.text).not.toContain('[Tab]');
        expect(hintBossOnlyLocked!.text).toContain('断弦绝响');
      }

      // Live sim proof: echo_snap with targetIndex=0 interrupts Metal Boss when Boss has 2 echo stacks!
      const simReady = buildChargingBossScenario({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'metal',
        bossShield: 0,
        bossStatuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        phase: 2,
        interruptKinds: ['counter_element'],
        pierceShield: true,
        remainingTurns: 2,
        adds: [addWithZeroEcho],
        party: [snapLead, bench],
      });
      const simOk = step(
        simReady.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(
        simOk.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'counter_element',
        ),
      ).toBe(true);

      // Control path (inspectControlSkill): corrode_bloom (cost: target corrode >= 2, applies weakness)
      // MUST NOT be recommended when back add holds 2 corrode stacks & Boss holds only 1 corrode stack!
      const bloomLead = makeUnit('corrode_moss', 'ally_bloom_0', 'front', {
        atk: 20,
        spd: 22,
        charge: 0,
        skillIds: ['corrode_bloom'],
      });
      const addWithTwoCorrode = makeUnit('corrode_thorn', 'add_corrode_2', 'back', {
        hp: 40,
        maxHp: 40,
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      });
      const bloomTrapCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossWeakness: 0,
        bossStatuses: [{ id: 'corrode', stacks: 1, duration: 3 }],
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 2,
        remainingTurns: 2,
        adds: [addWithTwoCorrode],
        party: [bloomLead, bench],
        selectedTargetIndex: 1,
      });
      expect(bloomTrapCase.vm.party[0]?.skills?.[0]?.castable).toBe(true);
      const hintBloomTrap = resolveBossBattleTacticalHint(
        bloomTrapCase.state,
        bloomTrapCase.vm,
        CONTENT_PACK,
        true,
      );
      expect(hintBloomTrap?.text ?? '').not.toContain('腐渊溃爆');

      // When Boss holds 2 corrode stacks, corrode_bloom IS recommended (switching back to Boss)!
      const bloomReadyCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        bossWeakness: 0,
        bossStatuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 2,
        remainingTurns: 2,
        adds: [addWithTwoCorrode],
        party: [bloomLead, bench],
        selectedTargetIndex: 1,
      });
      const hintBloomReady = resolveBossBattleTacticalHint(
        bloomReadyCase.state,
        bloomReadyCase.vm,
        CONTENT_PACK,
        true,
      );
      expect(hintBloomReady).not.toBeNull();
      expect(hintBloomReady!.highlightAction).toBeNull();
      expect(hintBloomReady!.text).toContain('先按 [Tab] 切回镇守');
      expect(hintBloomReady!.text).toContain('腐渊溃爆');
      assertCleanCoachCopy(`${hintBloomReady!.stepTag} ${hintBloomReady!.text}`, 'corrode_bloom ready');
    });

    it('gates bench rowTarget="back" relaxation on bindingView !== null for both benchCounter and benchControl', () => {
      const neutralLead = makeUnit('seal_stele', 'ally_nullbind_lead', 'front', {
        hp: 120,
        maxHp: 120,
        skillIds: ['seal_bulwark'],
      });
      const siltBench = makeUnit('corrode_silt', 'ally_nullbind_silt', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 0,
        skillIds: ['corrode_spout'],
      });
      const jadeBench = makeUnit('seal_jade', 'ally_nullbind_jade', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 2,
        skillIds: ['uni_jade_bolt'],
      });
      const phosphorBench = makeUnit('ember_phosphor', 'ally_nullbind_wisp', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 0,
        skillIds: ['ember_wisp'],
      });

      const nullBinding = (vm: UiViewModel): UiViewModel => ({
        ...vm,
        battle: vm.battle ? { ...vm.battle, binding: null } : null,
      });

      // 1. benchCounter (corrode_spout, rowTarget='back') suppressed when bindingView === null
      const benchCounterCase = buildChargingBossScenario({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        interruptKinds: ['counter_element'],
        pierceShield: true,
        remainingTurns: 2,
        party: [neutralLead, siltBench],
        selectedTargetIndex: 0,
      });
      const hintCounterNullBind = resolveBossBattleTacticalHint(
        benchCounterCase.state,
        nullBinding(benchCounterCase.vm),
        CONTENT_PACK,
        true,
      );
      expect(hintCounterNullBind?.text ?? '').not.toContain('暗渠喷浊');
      expect(hintCounterNullBind?.text ?? '').not.toContain('淤蚀兽');

      // 2. benchControl charge_lock (uni_jade_bolt, rowTarget='back') suppressed when bindingView === null
      const benchLockCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'fire',
        interruptKinds: ['charge_lock'],
        targetRow: 'back',
        remainingTurns: 2,
        party: [neutralLead, jadeBench],
        selectedTargetIndex: 0,
      });
      const hintLockNullBind = resolveBossBattleTacticalHint(
        benchLockCase.state,
        nullBinding(benchLockCase.vm),
        CONTENT_PACK,
        true,
      );
      expect(hintLockNullBind?.text ?? '').not.toContain('青竹截脉');
      expect(hintLockNullBind?.text ?? '').not.toContain('切出「玉印兽」');
      expect(hintLockNullBind?.text ?? '').not.toContain('下回合施放');

      // 3. benchControl min_weakness (ember_wisp, rowTarget='back') suppressed when bindingView === null
      const benchWeakCase = buildChargingBossScenario({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        bossElement: 'water',
        bossWeakness: 1,
        interruptKinds: ['min_weakness'],
        interruptMinWeakness: 2,
        targetRow: 'back',
        remainingTurns: 2,
        party: [neutralLead, phosphorBench],
        selectedTargetIndex: 0,
      });
      const hintWeakNullBind = resolveBossBattleTacticalHint(
        benchWeakCase.state,
        nullBinding(benchWeakCase.vm),
        CONTENT_PACK,
        true,
      );
      expect(hintWeakNullBind?.text ?? '').not.toContain('寒磷掠影');
      expect(hintWeakNullBind?.text ?? '').not.toContain('切出「磷烬兽」');
      expect(hintWeakNullBind?.text ?? '').not.toContain('下回合施放');
    });
  });

  it('4. Copy audit summary: every generated R17 coach hint passes terminology, slang, stat-abbrev, and conciseness gates', () => {
    expect(generatedCopies.length).toBeGreaterThanOrEqual(10);
    for (const entry of generatedCopies) {
      assertCleanCoachCopy(entry.text, entry.label);
    }
  });
});
