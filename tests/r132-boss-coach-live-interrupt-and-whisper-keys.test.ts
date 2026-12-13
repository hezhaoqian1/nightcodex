import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type BattleState,
  type BossArchetypeId,
  type BossChargeState,
  type BossInterruptKind,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { buildDefeatPostmortemTip, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { SkillSlotView, UiViewModel } from '../src/ui/viewModel';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;

const ALL_UNSAFE_PROTOTYPE_KEYS = [
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
] as const;

const NEWLY_HARDENED_PROTO_KEYS = [
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
] as const;

function assertCleanCoachCopy(stepTag: string, text: string, label: string): void {
  const combined = `${stepTag} ${text}`;
  expect(findForbiddenTerm(combined), `${label}: forbidden term in "${combined}"`).toBeNull();
  expect(combined, `${label}: slang in "${combined}"`).not.toMatch(SLANG_RE);
  expect(combined, `${label}: English stat abbrev in "${combined}"`).not.toMatch(ENG_STAT_RE);
  expect(combined, `${label}: leaked undefined`).not.toContain('undefined');
  expect(combined, `${label}: leaked NaN`).not.toContain('NaN');
  expect(combined, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(
    text.length,
    `${label}: coach text exceeds 85 chars (${text.length}): "${text}"`,
  ).toBeLessThanOrEqual(85);
}

function enterFirstBattle(
  seed: number,
  starterParty: readonly StarterCreatureSpec[],
): RunState {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content: CONTENT_PACK,
    vaultMode: true,
    relicSynergyMode: true,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const queue: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let path: Direction[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      path = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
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
        queue.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of path) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      return next;
    }
    state = next;
  }
  throw new Error('Failed to enter battle');
}

function makeSpeciesUnit(
  template: CreatureInstance,
  speciesId: string,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const def = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!def) throw new Error(`Unknown species: ${speciesId}`);
  return {
    ...template,
    speciesId: def.id,
    element: def.element,
    clan: def.clan,
    hp: def.baseStats.maxHp,
    maxHp: def.baseStats.maxHp,
    atk: def.baseStats.atk,
    def: def.baseStats.def,
    spd: def.baseStats.spd,
    shield: def.startingShield ?? 0,
    weakness: 0,
    charge: 0,
    statuses: [],
    skillIds: [...def.skillIds],
    ...overrides,
  };
}

interface BossChargingScenarioOpts {
  readonly starterParty?: readonly StarterCreatureSpec[];
  readonly activeIndex?: number;
  readonly modifyParty?: (members: readonly CreatureInstance[]) => readonly CreatureInstance[];
  readonly relics?: readonly string[];
  readonly archetypeId?: BossArchetypeId;
  readonly bossSpeciesId?: string;
  readonly bossElement?: CreatureInstance['element'];
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossShield?: number;
  readonly bossWeakness?: number;
  readonly add1Hp?: number;
  readonly add2Hp?: number;
  readonly livingAdds?: 0 | 1 | 2;
  readonly interruptKinds?: readonly BossInterruptKind[];
  readonly interruptMinWeakness?: number;
  readonly remainingTurns?: number;
  readonly pierceShield?: boolean;
  readonly targetRow?: BossChargeState['targetRow'];
  readonly selectedTargetIndex?: number;
  readonly hasExplicitTarget?: boolean;
}

function buildChargingBossScenario(opts: BossChargingScenarioOpts = {}): {
  readonly state: RunState;
  readonly vm: UiViewModel;
} {
  const starterParty = opts.starterParty ?? [
    { speciesId: 'ember_candle' },
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
  ];
  const base = enterFirstBattle(13201, starterParty);
  if (base.phase !== 'battle' || base.battle === null) {
    throw new Error('Expected battle state');
  }
  const baseEnemy = base.battle.enemies[0]!;
  const boss = makeSpeciesUnit(baseEnemy, opts.bossSpeciesId ?? 'corrode_fume', {
    uid: 'foe_r132_boss',
    row: 'front',
    ...(opts.bossElement !== undefined ? { element: opts.bossElement } : {}),
    hp: opts.bossHp ?? 150,
    maxHp: opts.bossMaxHp ?? 320,
    shield: opts.bossShield ?? 8,
    weakness: opts.bossWeakness ?? 5,
  });
  const add1 = makeSpeciesUnit(baseEnemy, 'corrode_thorn', {
    uid: 'foe_r132_add_1',
    row: 'back',
    hp: opts.add1Hp ?? 72,
    maxHp: 72,
    shield: 0,
  });
  const add2 = makeSpeciesUnit(baseEnemy, 'corrode_moss', {
    uid: 'foe_r132_add_2',
    row: 'back',
    hp: opts.add2Hp ?? 60,
    maxHp: 60,
    shield: 0,
  });
  const livingAdds = opts.livingAdds ?? 2;
  const enemies: CreatureInstance[] =
    livingAdds === 2
      ? [boss, add1, add2]
      : livingAdds === 1
        ? [boss, add1, { ...add2, hp: 0 }]
        : [boss, { ...add1, hp: 0 }, { ...add2, hp: 0 }];

  const members = opts.modifyParty ? opts.modifyParty(base.party.members) : base.party.members;
  const interruptKinds: readonly BossInterruptKind[] = opts.interruptKinds ?? [
    'clear_adds',
    'min_weakness',
    'charge_lock',
  ];

  const charge: BossChargeState = {
    ultimateId: 'fume_blight',
    element: 'fire',
    targetRow: opts.targetRow ?? 'all',
    basePower: 280,
    pierceShield: opts.pierceShield ?? false,
    remainingTurns: opts.remainingTurns ?? 1,
    totalTurns: 2,
    interruptKinds: [...interruptKinds],
    interruptMinWeakness: opts.interruptMinWeakness ?? 2,
    backlashDamageBp: 1400,
    backlashWeakness: 2,
    backlashVulnerable: 2,
  };

  const battle: BattleState = {
    ...base.battle,
    isBoss: true,
    enemies,
    pactTargetUid: boss.uid,
    bossState: {
      archetypeId: opts.archetypeId ?? 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: livingAdds,
      charge,
    },
  };

  const state: RunState = {
    ...base,
    floor: 3,
    relics: opts.relics
      ? opts.relics.map((id) => ({
          id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        }))
      : base.relics,
    party: {
      ...base.party,
      activeIndex: opts.activeIndex ?? 0,
      members,
    },
    battle,
  };

  const vm = projectRunStateToViewModel(state, {
    content: CONTENT_PACK,
    selectedTargetIndex: opts.selectedTargetIndex ?? 0,
    ...(opts.hasExplicitTarget !== undefined ? { hasExplicitTarget: opts.hasExplicitTarget } : {}),
  });

  return { state, vm };
}

function patchActiveSkillSlot(
  vm: UiViewModel,
  slotIndex: number,
  patch: Partial<SkillSlotView>,
): UiViewModel {
  if (!vm.battle) return vm;
  const activeAllyId = vm.battle.allies.find((u) => u.isActive)?.instanceId;
  const patchSkills = (
    skills: readonly SkillSlotView[] | undefined,
  ): readonly SkillSlotView[] =>
    (skills ?? []).map((sk, idx) => (idx === slotIndex ? { ...sk, ...patch } : sk));
  return {
    ...vm,
    party: vm.party.map((u) =>
      u.instanceId === activeAllyId ? { ...u, skills: patchSkills(u.skills) } : u,
    ),
    battle: {
      ...vm.battle,
      activeSkills: patchSkills(vm.battle.activeSkills),
      allies: vm.battle.allies.map((u) =>
        u.instanceId === activeAllyId ? { ...u, skills: patchSkills(u.skills) } : u,
      ),
    },
  };
}

// =============================================================================
// Task 1: [R132-Play-1][P1] Boss Coach vs Live `✦ 可打断` Skill Badge Parity
// =============================================================================

describe('[R132-Play-1][P1] resolveBossBattleTacticalHint respects live sim-verified interruptsBossCharge', () => {
  it('1. Live repro (3F 瘴蚀兽 B#9 T6): active [J] 挑灯引薪 breaks shield + relic_shatter_net applies weakness -> 0-Tab direct interrupt (never contradicts badge with [Tab] to escort)', () => {
    const { state, vm } = buildChargingBossScenario({
      relics: ['relic_shatter_net'], // weakness_on_break (+2 weakness when breaking shield)
      bossShield: 8, // ember_kindle deals >8 dmg, breaking shield and applying weakness on 5/5 boss
      bossWeakness: 5,
      livingAdds: 2,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
    });

    // Confirm liveAdapter genuinely marks [J] ember_kindle as sim-verified interrupt
    const slotJ = vm.battle?.activeSkills?.[0];
    expect(slotJ?.id).toBe('ember_kindle');
    expect(slotJ?.castable).not.toBe(false);
    expect(slotJ?.interruptsBossCharge).toBe(true);
    expect(slotJ?.interruptReason).toBe('叠弱打断');

    // Confirm real sim step() with [J] on Boss genuinely interrupts the boss charge
    const afterCast = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(afterCast.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);

    // Coach MUST recommend pressing [J] directly (0 [Tab]!), NEVER [Tab] to escort
    const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK, false);
    expect(hint).not.toBeNull();
    expect(hint!.mode).toBe('battle_attack');
    expect(hint!.stepTag).toBe('蓄力打断');
    expect(hint!.highlightAction).toBe('skill0');
    expect(hint!.text).toContain('[J]');
    expect(hint!.text).toContain('挑灯引薪');
    expect(hint!.text).toContain('叠弱打断');
    expect(hint!.text).not.toContain('[Tab]');
    expect(hint!.text).not.toContain('走清卫线');
    expect(hint!.text).not.toContain('棘蚀兽');
    assertCleanCoachCopy(hint!.stepTag, hint!.text, 'Live repro 3F 瘴蚀兽');

    // 1b. Passive-driven live interrupt: corrode_rust [K] 化盾溶骨 breaks 32 shield -> uni_iron_break
    // on-break passive applies +2 weakness -> interrupts immediately instead of switching to bench [2]!
    const rustPassive = buildChargingBossScenario({
      starterParty: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      bossShield: 32,
      bossWeakness: 2,
      livingAdds: 2,
      remainingTurns: 2,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
    });
    expect(rustPassive.vm.battle?.activeSkills?.[1]?.id).toBe('corrode_dissolve');
    expect(rustPassive.vm.battle?.activeSkills?.[1]?.interruptsBossCharge).toBe(true);
    expect(rustPassive.vm.battle?.activeSkills?.[1]?.interruptReason).toBe('叠弱打断');
    const rustStep = step(
      rustPassive.state,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(rustStep.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    const rustHint = resolveBossBattleTacticalHint(
      rustPassive.state,
      rustPassive.vm,
      CONTENT_PACK,
      false,
    );
    expect(rustHint).not.toBeNull();
    expect(rustHint!.highlightAction).toBe('skill1');
    expect(rustHint!.text).toContain('[K]');
    expect(rustHint!.text).toContain('化盾溶骨');
    expect(rustHint!.text).toContain('叠弱打断');
    expect(rustHint!.text).not.toContain('[2]');
    expect(rustHint!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(rustHint!.stepTag, rustHint!.text, '1b corrode_rust passive interrupt');
  });

  it('2. Real-sim shield_break: plain non-counter non-strip [J] 挑灯引薪 breaks low boss shield -> 0-Tab direct interrupt', () => {
    const { state, vm } = buildChargingBossScenario({
      bossElement: 'fire', // Fire vs Fire: neutral, NOT counter_element
      bossShield: 8,
      bossWeakness: 0,
      livingAdds: 0,
      remainingTurns: 1,
      interruptKinds: ['shield_break'],
      selectedTargetIndex: 0,
    });

    expect(vm.battle?.activeSkills?.[0]?.interruptsBossCharge).toBe(true);
    expect(vm.battle?.activeSkills?.[0]?.interruptReason).toBe('破盾打断');

    const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK, false);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('蓄力打断');
    expect(hint!.highlightAction).toBe('skill0');
    expect(hint!.text).toContain('[J]');
    expect(hint!.text).toContain('挑灯引薪');
    expect(hint!.text).toContain('破盾打断');
    expect(hint!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(hint!.stepTag, hint!.text, 'Plain damage shield_break');
  });

  it('3. Real-sim clear_adds with 2 low-HP adds: [L] 薪尽爆燃 AoE clears BOTH adds in one cast -> direct interrupt (never says 走清卫线 / 群攻压低)', () => {
    const { state, vm } = buildChargingBossScenario({
      bossShield: 40,
      bossWeakness: 0,
      livingAdds: 2,
      add1Hp: 15,
      add2Hp: 15,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? { ...m, statuses: [{ id: 'ember', stacks: 3, duration: 3 }] }
            : m,
        ),
    });

    expect(vm.battle?.activeSkills?.[2]?.id).toBe('ember_pyre');
    expect(vm.battle?.activeSkills?.[2]?.interruptsBossCharge).toBe(true);
    expect(vm.battle?.activeSkills?.[2]?.interruptReason).toBe('清卫打断');

    const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK, false);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('蓄力打断');
    expect(hint!.highlightAction).toBe('skill2');
    expect(hint!.text).toContain('[L]');
    expect(hint!.text).toContain('薪尽爆燃');
    expect(hint!.text).toContain('清卫打断');
    expect(hint!.text).not.toContain('走清卫线');
    expect(hint!.text).not.toContain('群攻压低');
    expect(hint!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(hint!.stepTag, hint!.text, 'AoE 2-add clear_adds');
  });

  it('4. 0-Tab live interrupt overrides [Tab]-requiring counter/strip/control/clear_adds and bench-switch suggestions', () => {
    // 4a. wantsCounterElement: targeting escort -> single-target Water [J] needs [Tab], but [K] has live interruptsBossCharge=true (0-Tab)
    const counterBase = buildChargingBossScenario({
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      bossElement: 'fire', // countered by Water
      bossShield: 40,
      livingAdds: 1,
      add1Hp: 50,
      remainingTurns: 2,
      interruptKinds: ['counter_element', 'clear_adds'],
      selectedTargetIndex: 1, // targeting escort
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? { ...m, element: 'water', skillIds: ['corrode_mire', 'ember_kindle'] }
            : m,
        ),
    });
    const counterVm = patchActiveSkillSlot(counterBase.vm, 1, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '清卫打断',
    });
    const counterHint = resolveBossBattleTacticalHint(
      counterBase.state,
      counterVm,
      CONTENT_PACK,
      false,
    );
    expect(counterHint).not.toBeNull();
    expect(counterHint!.highlightAction).toBe('skill1');
    expect(counterHint!.text).toContain('[K]');
    expect(counterHint!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(counterHint!.stepTag, counterHint!.text, '4a counter [Tab] overridden');

    // 4b. wantsShieldBreak: [J] partial strip_shield does NOT break 60 shield, while [K] has live interruptsBossCharge=true
    const stripBase = buildChargingBossScenario({
      starterParty: [{ speciesId: 'corrode_rust' }, { speciesId: 'ember_candle' }],
      bossElement: 'fire',
      bossShield: 60,
      bossWeakness: 0,
      livingAdds: 0,
      remainingTurns: 1,
      interruptKinds: ['shield_break', 'min_weakness'],
      selectedTargetIndex: 0,
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? { ...m, charge: 2, skillIds: ['corrode_dissolve', 'ember_kindle'] }
            : m,
        ),
    });
    expect(stripBase.vm.battle?.activeSkills?.[0]?.interruptsBossCharge).not.toBe(true);
    const stripVm = patchActiveSkillSlot(stripBase.vm, 1, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '叠弱打断',
    });
    const stripHint = resolveBossBattleTacticalHint(stripBase.state, stripVm, CONTENT_PACK, false);
    expect(stripHint).not.toBeNull();
    expect(stripHint!.highlightAction).toBe('skill1');
    expect(stripHint!.text).toContain('[K]');
    expect(stripHint!.text).toContain('叠弱打断');
    expect(stripHint!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(stripHint!.stepTag, stripHint!.text, '4b partial strip overridden');

    // 4c. wantsMinWeakness: targeting escort -> single-target control [J] needs [Tab], while [K] has live interruptsBossCharge=true
    const controlBase = buildChargingBossScenario({
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      bossWeakness: 2,
      livingAdds: 2,
      remainingTurns: 2,
      interruptKinds: ['clear_adds', 'min_weakness'],
      selectedTargetIndex: 1, // targeting escort
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? { ...m, charge: 2, skillIds: ['corrode_moss_dew', 'ember_kindle'] }
            : m,
        ),
    });
    const controlVm = patchActiveSkillSlot(controlBase.vm, 1, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '施加虚弱达 2 层',
    });
    const controlHint = resolveBossBattleTacticalHint(
      controlBase.state,
      controlVm,
      CONTENT_PACK,
      false,
    );
    expect(controlHint).not.toBeNull();
    expect(controlHint!.highlightAction).toBe('skill1');
    expect(controlHint!.text).toContain('[K]');
    expect(controlHint!.text).toContain('施加虚弱达 2 层');
    expect(controlHint!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(controlHint!.stepTag, controlHint!.text, '4c control [Tab] overridden');

    // 4d. remainingTurns=2 with bench control ally available: active live interrupt [J] wins over bench switch [2]
    const benchBase = buildChargingBossScenario({
      starterParty: [{ speciesId: 'corrode_rust' }, { speciesId: 'corrode_moss' }],
      bossShield: 8,
      bossWeakness: 5,
      relics: ['relic_shatter_net'],
      livingAdds: 2,
      remainingTurns: 2,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
    });
    expect(benchBase.vm.battle?.activeSkills?.[0]?.interruptsBossCharge).toBe(true);
    const benchHint = resolveBossBattleTacticalHint(
      benchBase.state,
      benchBase.vm,
      CONTENT_PACK,
      false,
    );
    expect(benchHint).not.toBeNull();
    expect(benchHint!.highlightAction).toBe('skill0');
    expect(benchHint!.text).toContain('[J]');
    expect(benchHint!.text).not.toContain('[2]');
    expect(benchHint!.text).not.toContain('切出');
    assertCleanCoachCopy(benchHint!.stepTag, benchHint!.text, '4d active live beats bench');

    // 4e. wantsClearAdds (1 living add, targetingAdd=true): [J] only chips add while [K] kills add (interruptsBossCharge=true)
    const addChipBase = buildChargingBossScenario({
      bossShield: 40,
      bossWeakness: 0,
      livingAdds: 1,
      add1Hp: 35,
      remainingTurns: 1,
      interruptKinds: ['clear_adds'],
      selectedTargetIndex: 1, // targeting sole living add
    });
    const addChipVm = patchActiveSkillSlot(
      patchActiveSkillSlot(addChipBase.vm, 0, {
        castable: true,
        interruptsBossCharge: false,
      }),
      1,
      {
        castable: true,
        interruptsBossCharge: true,
        interruptReason: '清卫打断',
      },
    );
    const addChipHint = resolveBossBattleTacticalHint(
      addChipBase.state,
      addChipVm,
      CONTENT_PACK,
      false,
    );
    expect(addChipHint).not.toBeNull();
    expect(addChipHint!.highlightAction).toBe('skill1');
    expect(addChipHint!.text).toContain('[K]');
    expect(addChipHint!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(addChipHint!.stepTag, addChipHint!.text, '4e lethal add kill beats chip');
  });

  it('5. Preserves richer phrasing for 0-Tab static interrupts, ignores uncastable live slots, and supports snapshot-only mode', () => {
    // 5a. Static 0-Tab weakness control still uses 施加压制打断触发反噬
    const staticCtrl = buildChargingBossScenario({
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      bossWeakness: 2,
      livingAdds: 2,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
    });
    const ctrlHint = resolveBossBattleTacticalHint(
      staticCtrl.state,
      staticCtrl.vm,
      CONTENT_PACK,
      false,
    );
    expect(ctrlHint?.highlightAction).toBe('skill2');
    expect(ctrlHint?.text).toContain('施加压制打断触发反噬');

    // 5b. castable: false with stale interruptsBossCharge: true MUST be ignored
    const baseNoLive = buildChargingBossScenario({
      bossShield: 40,
      bossWeakness: 2,
      livingAdds: 2,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'min_weakness'],
      selectedTargetIndex: 0,
    });
    const staleUncastableVm = patchActiveSkillSlot(baseNoLive.vm, 2, {
      castable: false,
      interruptsBossCharge: true,
      interruptReason: '叠弱打断',
    });
    const staleHint = resolveBossBattleTacticalHint(
      baseNoLive.state,
      staleUncastableVm,
      CONTENT_PACK,
      false,
    );
    expect(staleHint).not.toBeNull();
    expect(staleHint!.text).not.toContain('[L]');
    expect(staleHint!.text).not.toContain('薪尽爆燃');

    // 5c. Snapshot-only (content=undefined) still honors slot.interruptsBossCharge === true
    const liveRepro = buildChargingBossScenario({
      relics: ['relic_shatter_net'],
      bossShield: 8,
      bossWeakness: 5,
      livingAdds: 2,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
    });
    const snapshotOnlyHint = resolveBossBattleTacticalHint(
      liveRepro.state,
      liveRepro.vm,
      undefined,
      false,
    );
    expect(snapshotOnlyHint).not.toBeNull();
    expect(snapshotOnlyHint!.highlightAction).toBe('skill0');
    expect(snapshotOnlyHint!.text).toContain('[J]');
    expect(snapshotOnlyHint!.text).not.toContain('[Tab]');
    // 5d. wantsClearAdds (livingAddsCount === 1, targetingAdd === true) where chosenSlot itself interrupts -> preserves 清除护卫 phrasing
    const soleAddKill = buildChargingBossScenario({
      bossShield: 40,
      bossWeakness: 0,
      livingAdds: 1,
      add1Hp: 10, // ember_kindle kills sole add directly
      remainingTurns: 1,
      interruptKinds: ['clear_adds'],
      selectedTargetIndex: 1,
    });
    expect(soleAddKill.vm.battle?.activeSkills?.[0]?.interruptsBossCharge).toBe(true);
    const soleAddHint = resolveBossBattleTacticalHint(
      soleAddKill.state,
      soleAddKill.vm,
      CONTENT_PACK,
      false,
    );
    expect(soleAddHint).not.toBeNull();
    expect(soleAddHint!.highlightAction).toBe('skill0');
    expect(soleAddHint!.text).toContain('清除护卫「棘蚀兽」打断蓄力');
    expect(soleAddHint!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(soleAddHint!.stepTag, soleAddHint!.text, '5d sole add direct clear preserved');
  });

  it('6. Sanitizes malformed, empty, duplicate-可打断, overly-long, and prototype-key interruptReason cleanly', () => {
    const base = buildChargingBossScenario({
      bossShield: 40,
      bossWeakness: 5,
      livingAdds: 2,
      remainingTurns: 1,
      pierceShield: true,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
    });

    // Duplicate 可打断 / decorative prefix stripping
    const dupCases = ['✦ 可打断', '可打断', '打断', '   \t\n  ', ''] as const;
    for (const raw of dupCases) {
      const vm = patchActiveSkillSlot(base.vm, 0, {
        castable: true,
        interruptsBossCharge: true,
        interruptReason: raw,
      });
      const hint = resolveBossBattleTacticalHint(base.state, vm, CONTENT_PACK, false);
      expect(hint).not.toBeNull();
      expect(hint!.highlightAction).toBe('skill0');
      expect(hint!.text).toContain('穿盾绝技（无视护盾，叠盾无效）');
      expect(hint!.text).toContain('按 [J] 施放「挑灯引薪」直接打断蓄力触发反噬！');
      expect(hint!.text).not.toContain('可打断');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, `dupCase="${raw}"`);
    }

    // Prefix '✦ 可打断：叠弱打断' stripped cleanly to '叠弱打断'
    const prefixedVm = patchActiveSkillSlot(base.vm, 0, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '✦ 可打断：叠弱打断',
    });
    const prefixedHint = resolveBossBattleTacticalHint(base.state, prefixedVm, CONTENT_PACK, false);
    expect(prefixedHint!.text).toContain('（叠弱打断）直接打断触发反噬！');
    expect(prefixedHint!.text).not.toContain('可打断');
    assertCleanCoachCopy(prefixedHint!.stepTag, prefixedHint!.text, 'prefixed reason');

    // Non-string & prototype-pollution & literal tokens never throw or leak
    const unsafeReasons: readonly unknown[] = [
      undefined,
      null,
      42,
      { bad: true },
      'undefined',
      'null',
      'NaN',
      'Infinity',
      ...ALL_UNSAFE_PROTOTYPE_KEYS,
    ];
    for (const bad of unsafeReasons) {
      const vm = patchActiveSkillSlot(base.vm, 0, {
        castable: true,
        interruptsBossCharge: true,
        interruptReason: bad as string,
      });
      const hint = resolveBossBattleTacticalHint(base.state, vm, CONTENT_PACK, false);
      expect(hint).not.toBeNull();
      expect(hint!.highlightAction).toBe('skill0');
      expect(hint!.text).toContain('直接打断蓄力触发反噬！');
      if (typeof bad === 'string') {
        expect(hint!.text).not.toContain(bad);
      }
      assertCleanCoachCopy(hint!.stepTag, hint!.text, `unsafeReason=${String(bad)}`);
    }

    // Overly long reason stays cleanly bounded <= 85 chars
    const longVm = patchActiveSkillSlot(base.vm, 0, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '施加虚弱并顺势破除镇守蓄力防线触发强力反噬效果持续多回合不断压制',
    });
    const longHint = resolveBossBattleTacticalHint(base.state, longVm, CONTENT_PACK, false);
    expect(longHint).not.toBeNull();
    expect(longHint!.highlightAction).toBe('skill0');
    expect(longHint!.text).toContain('…）直接打断触发反噬！');
    assertCleanCoachCopy(longHint!.stepTag, longHint!.text, 'overly long reason');
  });

  it('7. [P1-1] wantsClearAdds (1 surviving add) never lets non-add-clearing AoE hijack 0-cost [J] or emit false 清除护卫 copy', () => {
    // Repro #1: f3_fume + relic_shatter_net + 1 surviving add (72 HP) + ember_candle (3 ember)
    // Both [J] 挑灯引薪 and [L] 薪尽爆燃 break 8 shield -> 叠弱打断, while add survives!
    const repro1 = buildChargingBossScenario({
      relics: ['relic_shatter_net'],
      bossShield: 8,
      bossWeakness: 5,
      livingAdds: 1,
      add1Hp: 72,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, statuses: [{ id: 'ember', stacks: 3, duration: 3 }] } : m,
        ),
    });
    expect(repro1.vm.battle?.activeSkills?.[0]?.id).toBe('ember_kindle');
    expect(repro1.vm.battle?.activeSkills?.[0]?.interruptsBossCharge).toBe(true);
    expect(repro1.vm.battle?.activeSkills?.[0]?.interruptReason).toBe('叠弱打断');
    expect(repro1.vm.battle?.activeSkills?.[2]?.id).toBe('ember_pyre');
    expect(repro1.vm.battle?.activeSkills?.[2]?.interruptsBossCharge).toBe(true);
    expect(repro1.vm.battle?.activeSkills?.[2]?.interruptReason).toBe('叠弱打断');

    const hint1 = resolveBossBattleTacticalHint(repro1.state, repro1.vm, CONTENT_PACK, false);
    expect(hint1).not.toBeNull();
    expect(hint1!.highlightAction).toBe('skill0');
    expect(hint1!.text).toContain('[J]');
    expect(hint1!.text).toContain('挑灯引薪');
    expect(hint1!.text).toContain('叠弱打断');
    expect(hint1!.text).not.toContain('清除护卫');
    expect(hint1!.text).not.toContain('薪尽爆燃');
    assertCleanCoachCopy(hint1!.stepTag, hint1!.text, 'P1-1 repro #1 relic_shatter_net');

    // Repro #2: zero relics, ['clear_adds', 'shield_break'], bossShield=8, 1 add (72 HP), 3 ember
    // Both [J] and [L] interrupt via 破盾打断 while add survives at >0 HP!
    const repro2 = buildChargingBossScenario({
      bossElement: 'fire',
      bossShield: 8,
      bossWeakness: 0,
      livingAdds: 1,
      add1Hp: 72,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'shield_break'],
      selectedTargetIndex: 0,
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, statuses: [{ id: 'ember', stacks: 3, duration: 3 }] } : m,
        ),
    });
    expect(repro2.vm.battle?.activeSkills?.[0]?.interruptsBossCharge).toBe(true);
    expect(repro2.vm.battle?.activeSkills?.[0]?.interruptReason).toBe('破盾打断');
    expect(repro2.vm.battle?.activeSkills?.[2]?.interruptsBossCharge).toBe(true);
    expect(repro2.vm.battle?.activeSkills?.[2]?.interruptReason).toBe('破盾打断');

    const hint2 = resolveBossBattleTacticalHint(repro2.state, repro2.vm, CONTENT_PACK, false);
    expect(hint2).not.toBeNull();
    expect(hint2!.highlightAction).toBe('skill0');
    expect(hint2!.text).toContain('[J]');
    expect(hint2!.text).toContain('挑灯引薪');
    expect(hint2!.text).toContain('破盾打断');
    expect(hint2!.text).not.toContain('清除护卫');
    expect(hint2!.text).not.toContain('薪尽爆燃');
    assertCleanCoachCopy(hint2!.stepTag, hint2!.text, 'P1-1 repro #2 shield_break');
  });

  it('8. [P2-2] liveInterruptSlot normalizes malformed/lowercase/empty keyHint to J|K|L aligned with highlightAction', () => {
    const base = buildChargingBossScenario({
      bossShield: 40,
      bossWeakness: 5,
      livingAdds: 2,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
    });

    const cases: ReadonlyArray<{
      readonly slotIdx: number;
      readonly rawKeyHint: string;
      readonly expectedKey: 'J' | 'K' | 'L';
      readonly expectedHighlight: 'skill0' | 'skill1' | 'skill2';
      readonly label: string;
    }> = [
      { slotIdx: 1, rawKeyHint: 'k', expectedKey: 'K', expectedHighlight: 'skill1', label: 'lowercase k' },
      { slotIdx: 1, rawKeyHint: '2', expectedKey: 'K', expectedHighlight: 'skill1', label: 'numeric 2' },
      { slotIdx: 2, rawKeyHint: '__proto__', expectedKey: 'L', expectedHighlight: 'skill2', label: '__proto__' },
      { slotIdx: 1, rawKeyHint: '', expectedKey: 'K', expectedHighlight: 'skill1', label: 'empty keyHint' },
      { slotIdx: 0, rawKeyHint: 'undefined', expectedKey: 'J', expectedHighlight: 'skill0', label: 'undefined literal' },
    ];

    for (const c of cases) {
      const vm = patchActiveSkillSlot(base.vm, c.slotIdx, {
        castable: true,
        keyHint: c.rawKeyHint,
        interruptsBossCharge: true,
        interruptReason: '叠弱打断',
      });
      const hint = resolveBossBattleTacticalHint(base.state, vm, CONTENT_PACK, false);
      expect(hint, c.label).not.toBeNull();
      expect(hint!.highlightAction, c.label).toBe(c.expectedHighlight);
      expect(hint!.text, c.label).toContain(`[${c.expectedKey}]`);
      if (c.rawKeyHint.length > 0 && c.rawKeyHint !== c.expectedKey) {
        expect(hint!.text, `${c.label} must not leak raw keyHint`).not.toContain(`[${c.rawKeyHint}]`);
      }
      assertCleanCoachCopy(hint!.stepTag, hint!.text, `P2-2 ${c.label}`);
    }
  });

  it('9. [P2-3] hybrid strip+control seal_lock_bolt on 80-shield f3_abyss avoids false 破盾打断 copy, and sanitizeLiveInterruptReason handles trailing separators, nested 可打断, 直接打断 dedup, and surrogate pairs', () => {
    // 9a. Hybrid seal_lock_bolt (strip_shield 13 + charge_lock 2) on 80-shield f3_abyss (['shield_break', 'charge_lock'])
    const abyssHybrid = buildChargingBossScenario({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'corrode_abyss',
      bossElement: 'water',
      bossShield: 80,
      bossWeakness: 0,
      livingAdds: 0,
      remainingTurns: 1,
      interruptKinds: ['shield_break', 'charge_lock'],
      selectedTargetIndex: 0,
      starterParty: [{ speciesId: 'seal_jade' }, { speciesId: 'ember_candle' }],
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, skillIds: ['seal_lock_bolt', 'ember_kindle'] } : m,
        ),
    });
    expect(abyssHybrid.vm.battle?.activeSkills?.[0]?.id).toBe('seal_lock_bolt');
    expect(abyssHybrid.vm.battle?.activeSkills?.[0]?.interruptsBossCharge).toBe(true);
    expect(abyssHybrid.vm.battle?.activeSkills?.[0]?.interruptReason).toBe('封能打断');

    const hybridHint = resolveBossBattleTacticalHint(
      abyssHybrid.state,
      abyssHybrid.vm,
      CONTENT_PACK,
      false,
    );
    expect(hybridHint).not.toBeNull();
    expect(hybridHint!.highlightAction).toBe('skill0');
    expect(hybridHint!.text).toContain('[J]');
    expect(hybridHint!.text).toContain('寒钥锁机');
    expect(hybridHint!.text).not.toContain('优先破盾打断');
    assertCleanCoachCopy(hybridHint!.stepTag, hybridHint!.text, 'P2-3a seal_lock_bolt hybrid');

    // 9b. sanitizeLiveInterruptReason edge cases
    const base = buildChargingBossScenario({
      bossShield: 40,
      bossWeakness: 5,
      livingAdds: 2,
      remainingTurns: 1,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      selectedTargetIndex: 0,
    });

    // Trailing separator after removing 可打断: '破盾 · 可打断' -> '（破盾）直接打断触发反噬！'
    const trailingVm = patchActiveSkillSlot(base.vm, 0, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '破盾 · 可打断',
    });
    const trailingHint = resolveBossBattleTacticalHint(base.state, trailingVm, CONTENT_PACK, false);
    expect(trailingHint!.text).toContain('（破盾）直接打断触发反噬！');
    expect(trailingHint!.text).not.toContain('·）');

    // Nested '可可打断打断' -> stripped completely to empty fallback
    const nestedVm = patchActiveSkillSlot(base.vm, 0, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '可可打断打断',
    });
    const nestedHint = resolveBossBattleTacticalHint(base.state, nestedVm, CONTENT_PACK, false);
    expect(nestedHint!.text).toContain('直接打断蓄力触发反噬！');
    expect(nestedHint!.text).not.toContain('可打断');

    // Duplicate '直接打断' -> empty fallback (never '（直接打断）直接打断触发反噬！')
    const directDupVm = patchActiveSkillSlot(base.vm, 0, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '直接打断',
    });
    const directDupHint = resolveBossBattleTacticalHint(base.state, directDupVm, CONTENT_PACK, false);
    expect(directDupHint!.text).toContain('直接打断蓄力触发反噬！');
    expect(directDupHint!.text).not.toContain('（直接打断）');

    // Surrogate-pair safe truncation: '🔥'.repeat(20) produces valid UTF-16 (zero lone surrogates)
    const emojiVm = patchActiveSkillSlot(base.vm, 0, {
      castable: true,
      interruptsBossCharge: true,
      interruptReason: '🔥'.repeat(20),
    });
    const emojiHint = resolveBossBattleTacticalHint(base.state, emojiVm, CONTENT_PACK, false);
    expect(emojiHint).not.toBeNull();
    expect(emojiHint!.text).toContain(`${'🔥'.repeat(15)}…）直接打断触发反噬！`);
    // Verify well-formed UTF-16 (no unpaired high/low surrogates)
    let hasLoneSurrogate = false;
    for (let i = 0; i < emojiHint!.text.length; i += 1) {
      const code = emojiHint!.text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < emojiHint!.text.length ? emojiHint!.text.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) hasLoneSurrogate = true;
        else i += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        hasLoneSurrogate = true;
      }
    }
    expect(hasLoneSurrogate).toBe(false);
    assertCleanCoachCopy(emojiHint!.stepTag, emojiHint!.text, 'P2-3b surrogate-safe emoji');
  });
});

// =============================================================================
// Task 2: [R130-7][P2] Harden `UNSAFE_WHISPER_ID_KEYS` in `src/ui/liveAdapter.ts`
// =============================================================================

describe('[R130-7][P2] Hardened UNSAFE_WHISPER_ID_KEYS blocks ALL Object.prototype keys + prototype across whisper paths', () => {
  const baseRun = createRun(13007, {
    starterParty: [
      { speciesId: 'ember_candle' },
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    vaultMode: true,
  });

  const baseBattle = enterFirstBattle(13008, [
    { speciesId: 'ember_candle' },
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
  ]);

  it('1. pact_resolved masks ALL Object.prototype keys + prototype to 未知异兽 (never leaks raw key)', () => {
    for (const unsafeKey of ALL_UNSAFE_PROTOTYPE_KEYS) {
      const pactEv: SimEvent = {
        type: 'pact_resolved',
        speciesId: unsafeKey,
        chanceBp: 5000,
        succeeded: false,
        enraged: false,
      };
      const state: RunState = {
        ...baseBattle,
        lastEvents: [pactEv],
      };
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const line = vm.latestEventLine ?? '';
      expect(line, `pact_resolved(${unsafeKey}) must mask to 未知异兽`).toContain('未知异兽');
      expect(line, `pact_resolved(${unsafeKey}) must not leak key`).not.toContain(unsafeKey);
      expect(findForbiddenTerm(line)).toBeNull();
    }
  });

  it('2. vault_resolved (resolveSafeVaultRelicName) masks ALL Object.prototype keys + prototype to 稀珍', () => {
    for (const unsafeKey of ALL_UNSAFE_PROTOTYPE_KEYS) {
      const vaultEv: SimEvent = {
        type: 'vault_resolved',
        vaultId: 'vault_r130_1',
        choice: 'plunder',
        relicId: unsafeKey,
        healed: 0,
        alertedEncounterIds: [],
        hostilityDelta: 0,
      };
      const state: RunState = {
        ...baseRun,
        vaultMode: true,
        lastEvents: [vaultEv],
      };
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const line = vm.latestEventLine ?? '';
      expect(line, `vault_resolved(${unsafeKey}) must fall back to 稀珍`).toContain('稀珍');
      expect(line, `vault_resolved(${unsafeKey}) must not leak key prefix`).not.toContain(
        unsafeKey.slice(0, 5),
      );
      expect(findForbiddenTerm(line)).toBeNull();
    }
  });

  it('3. Party KO whisper (resolvePartyMemberDisplayName & resolveAllyFaintLethalCause) rejects ALL Object.prototype keys + prototype', () => {
    const allyUid = baseBattle.party.members[0]!.uid;
    const foeUid = baseBattle.battle!.enemies[0]!.uid;
    for (const unsafeKey of NEWLY_HARDENED_PROTO_KEYS) {
      // 3a. Corrupted party member speciesId + corrupted lethal attack skillId
      const badMembers = baseBattle.party.members.map((m, idx) =>
        idx === 0 ? { ...m, speciesId: unsafeKey, hp: 0 } : m,
      );
      const events: readonly SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: foeUid,
          targetUid: allyUid,
          skillId: unsafeKey,
          damage: 18,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'unit_fainted',
          uid: allyUid,
          side: 'player',
        },
      ];
      const state: RunState = {
        ...baseBattle,
        party: { ...baseBattle.party, members: badMembers },
        lastEvents: events,
      };
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const line = vm.latestEventLine ?? '';
      expect(line, `ally KO (${unsafeKey}) must fall back to 我方夜兽`).toContain('我方夜兽');
      expect(line, `ally KO (${unsafeKey}) must omit corrupted skill cause`).not.toContain('遭「');
      expect(line, `ally KO (${unsafeKey}) must not leak key`).not.toContain(unsafeKey);
      expect(findForbiddenTerm(line)).toBeNull();
    }
  });

  it('4. encounter_triggered & encounter_moved (formatSafeEncounterDisplayName) block ALL Object.prototype keys even with a forged ContentPack entry', () => {
    const templateSpecies = CONTENT_PACK.species[0]!;
    for (const unsafeKey of ALL_UNSAFE_PROTOTYPE_KEYS) {
      const forgedPack: ContentPack = {
        ...CONTENT_PACK,
        species: [
          ...CONTENT_PACK.species,
          {
            ...templateSpecies,
            id: unsafeKey,
            name: '伪造名',
          },
          {
            ...templateSpecies,
            id: `forged_name_${unsafeKey}`,
            name: unsafeKey,
          },
        ],
      };

      // 4a. encounter_triggered with unsafe speciesId (boss tier)
      const trigEv: SimEvent = {
        type: 'encounter_triggered',
        encounterId: 'enc_unsafe_1',
        speciesId: unsafeKey,
        tier: 'boss',
        initiatedBy: 'player',
      };
      const vmTrig = projectRunStateToViewModel(
        { ...baseRun, lastEvents: [trigEv] },
        { content: forgedPack },
      );
      expect(vmTrig.latestEventLine ?? '').toContain('未知镇守');
      expect(vmTrig.latestEventLine ?? '').not.toContain('伪造名');
      expect(vmTrig.latestEventLine ?? '').not.toContain(unsafeKey);

      // 4b. encounter_triggered where resolved display name itself is an unsafe key (elite tier)
      const trigResolvedEv: SimEvent = {
        type: 'encounter_triggered',
        encounterId: 'enc_unsafe_2',
        speciesId: `forged_name_${unsafeKey}`,
        tier: 'elite',
        initiatedBy: 'enemy',
      };
      const vmTrigResolved = projectRunStateToViewModel(
        { ...baseRun, lastEvents: [trigResolvedEv] },
        { content: forgedPack },
      );
      expect(vmTrigResolved.latestEventLine ?? '').toContain('未知精锐');
      expect(vmTrigResolved.latestEventLine ?? '').not.toContain(unsafeKey);

      // 4c. encounter_moved on visible tile with unsafe speciesId (common tier)
      const px = baseRun.dungeon.playerPos.x;
      const py = baseRun.dungeon.playerPos.y;
      const visible = [...baseRun.dungeon.visible];
      visible[py * baseRun.dungeon.width + px] = true;
      const moveEv: SimEvent = {
        type: 'encounter_moved',
        encounterId: 'enc_move_unsafe',
        from: { x: px, y: py },
        to: { x: px, y: py },
        aiState: 'chasing',
      };
      const moveState: RunState = {
        ...baseRun,
        dungeon: {
          ...baseRun.dungeon,
          visible,
          encounters: [
            {
              id: 'enc_move_unsafe',
              speciesId: unsafeKey,
              pos: { x: px, y: py },
              tier: 'common',
              aiState: 'chasing',
              aggroRadius: 3,
              resolved: false,
            },
          ],
        },
        lastEvents: [moveEv],
      };
      const vmMove = projectRunStateToViewModel(moveState, { content: forgedPack });
      expect(vmMove.latestEventLine ?? '').toContain('未知夜兽');
      expect(vmMove.latestEventLine ?? '').not.toContain('伪造名');
      expect(vmMove.latestEventLine ?? '').not.toContain(unsafeKey);
    }
  });

  it('5. Positive control: legitimate species, skill, and relic IDs continue rendering normal display names', () => {
    const pactVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'corrode_fume',
            chanceBp: 6000,
            succeeded: false,
            enraged: false,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(pactVm.latestEventLine ?? '').toContain('瘴蚀兽');

    const vaultVm = projectRunStateToViewModel(
      {
        ...baseRun,
        vaultMode: true,
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'vault_r130_ctrl',
            choice: 'plunder',
            relicId: 'relic_bronze_ruler',
            healed: 0,
            alertedEncounterIds: [],
            hostilityDelta: 0,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vaultVm.latestEventLine ?? '').toContain('青铜镇尺');

    const allyUid = baseBattle.party.members[0]!.uid;
    const foeUid = baseBattle.battle!.enemies[0]!.uid;
    const koVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        party: {
          ...baseBattle.party,
          members: baseBattle.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 0 } : m,
          ),
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: foeUid,
            targetUid: allyUid,
            skillId: 'ember_kindle',
            damage: 20,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'unit_fainted',
            uid: allyUid,
            side: 'player',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(koVm.latestEventLine ?? '').toContain('烛烬兽');
    expect(koVm.latestEventLine ?? '').toContain('挑灯引薪');

    // [P2-1] Postmortem enemyName-interpolating branches reject ALL Object.prototype keys
    // (bare, 镇守·<key>, 精锐·<key>, and truncated <key>extra across both normal & boss defeat)
    const controlNormalTip = buildDefeatPostmortemTip({
      floorReached: 2,
      battlesWon: 4,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      relicsCollected: 3,
      deathCauseName: '精锐·古碑兽',
      wasBossDefeat: false,
      codexBoundCount: 2,
    });
    expect(controlNormalTip).toContain('「古碑兽」');

    const controlBossTip = buildDefeatPostmortemTip({
      floorReached: 1,
      battlesWon: 2,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      relicsCollected: 3,
      deathCauseName: '镇守·古铜灵',
      wasBossDefeat: true,
      codexBoundCount: 2,
    });
    expect(controlBossTip).toContain('「古铜灵」');

    const truncatedProtoSuffixCauses = [
      '__defineGetter__extra',
      '__defineSetter__extra',
      '__lookupGetter__extra',
      '__lookupSetter__extra',
      '镇守·__defineGetter__extra',
      '精锐·__lookupSetter__extra',
    ];
    for (const unsafeKey of ALL_UNSAFE_PROTOTYPE_KEYS) {
      const candidates = [unsafeKey, `镇守·${unsafeKey}`, `精锐·${unsafeKey}`];
      for (const cause of candidates) {
        const normalTip = buildDefeatPostmortemTip({
          floorReached: 2,
          battlesWon: 4,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          relicsCollected: 3,
          deathCauseName: cause,
          wasBossDefeat: false,
          codexBoundCount: 2,
        });
        expect(normalTip, `normal postmortem(${cause}) must not leak ${unsafeKey}`).not.toContain(
          unsafeKey,
        );
        expect(normalTip, `normal postmortem(${cause}) must not interpolate unsafe enemy`).not.toContain(
          '「',
        );

        const bossTip = buildDefeatPostmortemTip({
          floorReached: 1,
          battlesWon: 2,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          relicsCollected: 3,
          deathCauseName: cause,
          wasBossDefeat: true,
          codexBoundCount: 2,
        });
        expect(bossTip, `boss postmortem(${cause}) must not leak ${unsafeKey}`).not.toContain(
          unsafeKey,
        );
        expect(bossTip, `boss postmortem(${cause}) must fall back to 强敌时`).toContain('遇镇守强敌时');
      }
    }
    for (const cause of truncatedProtoSuffixCauses) {
      const normalTip = buildDefeatPostmortemTip({
        floorReached: 2,
        battlesWon: 4,
        pactsAttempted: 1,
        pactsSucceeded: 1,
        relicsCollected: 3,
        deathCauseName: cause,
        wasBossDefeat: false,
        codexBoundCount: 2,
      });
      expect(normalTip, `truncated normal postmortem(${cause}) must not interpolate`).not.toContain(
        '「',
      );
      const bossTip = buildDefeatPostmortemTip({
        floorReached: 1,
        battlesWon: 2,
        pactsAttempted: 1,
        pactsSucceeded: 1,
        relicsCollected: 3,
        deathCauseName: cause,
        wasBossDefeat: true,
        codexBoundCount: 2,
      });
      expect(bossTip, `truncated boss postmortem(${cause}) must fall back to 强敌时`).toContain(
        '遇镇守强敌时',
      );
    }
  });
});
