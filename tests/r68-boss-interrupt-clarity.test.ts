import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveExploreOnboardingHint } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type BattleState,
  type BossChargeState,
  type BossInterruptKind,
  type CreatureInstance,
  type Direction,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

const FORBIDDEN_SLANG_RE =
  /构筑|面板|破防|大招|真伤|吃满|普攻|掉血|遗物池|集火|血线|爆发输出|速攻收割/;

function assertCleanCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} forbidden term in "${text}"`).toBeNull();
  expect(FORBIDDEN_SLANG_RE.test(text), `${label} slang in "${text}"`).toBe(false);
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
    content: CONTENT_PACK,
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

interface FumePhase2ScenarioOptions {
  readonly starterParty?: readonly StarterCreatureSpec[];
  readonly activeIndex?: number;
  readonly modifyParty?: (members: readonly CreatureInstance[]) => readonly CreatureInstance[];
  readonly bossWeakness?: number;
  readonly bossShield?: number;
  readonly interruptKinds?: readonly BossInterruptKind[];
  readonly interruptMinWeakness?: number;
  readonly remainingTurns?: number;
  readonly targetRow?: BossChargeState['targetRow'];
  readonly livingAdds?: number;
  readonly selectedTargetIndex?: number;
}

function makeFumePhase2ChargingScenario(opts: FumePhase2ScenarioOptions = {}): {
  readonly state: RunState;
  readonly vm: UiViewModel;
} {
  const starterParty = opts.starterParty ?? [
    { speciesId: 'ember_candle' },
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
  ];
  const base = enterFirstBattle(6801, starterParty);
  if (base.phase !== 'battle' || base.battle === null) {
    throw new Error('Expected battle state');
  }

  const baseEnemy = base.battle.enemies[0]!;
  const boss = makeSpeciesUnit(baseEnemy, 'corrode_fume', {
    uid: 'foe_f3_fume_boss',
    row: 'front',
    hp: 160,
    maxHp: 320,
    shield: opts.bossShield ?? 32,
    weakness: opts.bossWeakness ?? 2,
  });
  const add1 = makeSpeciesUnit(baseEnemy, 'corrode_thorn', {
    uid: 'foe_f3_fume_add_1',
    row: 'back',
    hp: 72,
    maxHp: 72,
    shield: 0,
  });
  const add2 = makeSpeciesUnit(baseEnemy, 'corrode_moss', {
    uid: 'foe_f3_fume_add_2',
    row: 'back',
    hp: 60,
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
    pierceShield: false,
    remainingTurns: opts.remainingTurns ?? 2,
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
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge,
    },
  };

  const state: RunState = {
    ...base,
    floor: 3,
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
  });

  return { state, vm };
}

describe('R68-A: Boss Interrupt Coaching Clarity (OR vs Mandatory Guard Clear)', () => {
  it('Case 1: Floor 3 f3_fume Phase 2 charging (OR interruptKinds) with 2 living guards, weakness=2, active ember_candle never contradicts 任一打断', () => {
    // 1a. Targeting boss (needs [Tab] to hit guard with single-target ember_kindle)
    const { state, vm } = makeFumePhase2ChargingScenario({
      bossWeakness: 2,
      selectedTargetIndex: 0,
    });
    expect(vm.battle?.bossStage?.charge?.interruptLabel).toBe(
      '任一打断：清除护卫 或 蓄力期再施弱即破(已有2层) 或 施加封能',
    );
    const hint = resolveExploreOnboardingHint(state, vm, 0, false, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('蓄力打断');
    expect(hint!.text).not.toContain('需先清完剩余');
    expect(hint!.text).not.toContain('才可打断');
    expect(hint!.text).toContain('2 名护卫');
    expect(hint!.text).toContain('再施弱');
    expect(hint!.text).toContain('封能');
    // Concise enough to stay cleanly within 3 lines at 1280x720
    expect(hint!.text.length).toBeLessThanOrEqual(85);
    assertCleanCopy(hint!.text, 'Case 1a targeting boss');

    // 1b. Targeting guard directly
    const { state: sTargetAdd, vm: vmTargetAdd } = makeFumePhase2ChargingScenario({
      bossWeakness: 2,
      selectedTargetIndex: 1,
    });
    const hintAdd = resolveExploreOnboardingHint(sTargetAdd, vmTargetAdd, 0, false, CONTENT_PACK);
    expect(hintAdd).not.toBeNull();
    expect(hintAdd!.stepTag).toBe('蓄力打断');
    expect(hintAdd!.text).not.toContain('需先清完剩余');
    expect(hintAdd!.text).not.toContain('才可打断');
    expect(hintAdd!.text).toContain('2 名护卫');
    expect(hintAdd!.text).toContain('再施弱');
    expect(hintAdd!.text).toContain('封能');
    expect(hintAdd!.text.length).toBeLessThanOrEqual(85);
    assertCleanCopy(hintAdd!.text, 'Case 1b targeting guard');

    // 1c. AoE castable (ember_candle with >= 3 ember stacks -> ember_pyre auto-hits all foes)
    const { state: sAoe, vm: vmAoe } = makeFumePhase2ChargingScenario({
      bossWeakness: 2,
      selectedTargetIndex: 0,
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, statuses: [{ id: 'ember', stacks: 3, duration: 3 }] } : m,
        ),
    });
    const hintAoe = resolveExploreOnboardingHint(sAoe, vmAoe, 0, false, CONTENT_PACK);
    expect(hintAoe).not.toBeNull();
    expect(hintAoe!.stepTag).toBe('蓄力打断');
    expect(hintAoe!.text).not.toContain('需先清完剩余');
    expect(hintAoe!.text).not.toContain('才可打断');
    expect(hintAoe!.text).toContain('2 名护卫');
    expect(hintAoe!.text).toContain('再施弱');
    expect(hintAoe!.text).toContain('封能');
    expect(hintAoe!.text.length).toBeLessThanOrEqual(85);
    assertCleanCopy(hintAoe!.text, 'Case 1c AoE castable');
  });

  it('Case 2: Same multi-option boss with boss.weakness = 0 uses 施弱 (not 再施弱)', () => {
    const { state, vm } = makeFumePhase2ChargingScenario({
      bossWeakness: 0,
      selectedTargetIndex: 0,
    });
    const hint = resolveExploreOnboardingHint(state, vm, 0, false, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('蓄力打断');
    expect(hint!.text).not.toContain('需先清完剩余');
    expect(hint!.text).not.toContain('才可打断');
    expect(hint!.text).toContain('2 名护卫');
    expect(hint!.text).toContain('施弱');
    expect(hint!.text).not.toContain('再施弱');
    expect(hint!.text).toContain('封能');
    assertCleanCopy(hint!.text, 'Case 2 weakness=0');
  });

  it('Case 3: Boss charging with ONLY interruptKinds: [clear_adds] and 2 living guards accurately states 需先清完剩余 2 名护卫才可打断', () => {
    const { state, vm } = makeFumePhase2ChargingScenario({
      bossWeakness: 2,
      interruptKinds: ['clear_adds'],
      selectedTargetIndex: 0,
    });
    const hint = resolveExploreOnboardingHint(state, vm, 0, false, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('蓄力打断');
    expect(hint!.text).toContain('需先清完剩余 2 名护卫才可打断');
    assertCleanCopy(hint!.text, 'Case 3 clear_adds only');

    // Shield-break alt is only available when bossShield > 0
    const { state: sWithShield, vm: vmWithShield } = makeFumePhase2ChargingScenario({
      bossShield: 24,
      interruptKinds: ['clear_adds', 'shield_break'],
      selectedTargetIndex: 0,
    });
    const hintWithShield = resolveExploreOnboardingHint(
      sWithShield,
      vmWithShield,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintWithShield).not.toBeNull();
    expect(hintWithShield!.text).not.toContain('需先清完剩余');
    expect(hintWithShield!.text).not.toContain('才可打断');
    expect(hintWithShield!.text).toContain('破盾');
    assertCleanCopy(hintWithShield!.text, 'Case 3b clear_adds+shield_break with shield');

    const { state: sNoShield, vm: vmNoShield } = makeFumePhase2ChargingScenario({
      bossShield: 0,
      interruptKinds: ['clear_adds', 'shield_break'],
      selectedTargetIndex: 0,
    });
    const hintNoShield = resolveExploreOnboardingHint(
      sNoShield,
      vmNoShield,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintNoShield).not.toBeNull();
    expect(hintNoShield!.text).toContain('需先清完剩余 2 名护卫才可打断');
    assertCleanCopy(hintNoShield!.text, 'Case 3c clear_adds+shield_break with 0 shield');
  });

  it('Case 4: Multi-option boss with boss.weakness = 2 and active beast having a weakness-applying skill recommends casting it immediately', () => {
    // 4a. corrode_moss active (has [L] 冷苔润契, applies 2 weakness)
    const { state, vm } = makeFumePhase2ChargingScenario({
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
        { speciesId: 'echo_eave' },
      ],
      bossWeakness: 2,
      selectedTargetIndex: 0,
    });
    const hint = resolveExploreOnboardingHint(state, vm, 0, false, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('蓄力打断');
    expect(hint!.text).toContain('冷苔润契');
    expect(hint!.text).toContain('[L]');
    expect(hint!.highlightAction).toBe('skill2');
    expect(hint!.text).not.toContain('需先清完剩余');
    assertCleanCopy(hint!.text, 'Case 4a corrode_moss weakness interrupt');

    // 4b. Active beast with a 1-stack weakness skill (ember_boil_wave) still interrupts when boss already has weakness=2
    const { state: s1Stack, vm: vm1Stack } = makeFumePhase2ChargingScenario({
      bossWeakness: 2,
      selectedTargetIndex: 0,
      modifyParty: (members) =>
        members.map((m, idx) =>
          idx === 0 ? { ...m, skillIds: ['ember_boil_wave', 'ember_sear', 'ember_pyre'] } : m,
        ),
    });
    const hint1Stack = resolveExploreOnboardingHint(s1Stack, vm1Stack, 0, false, CONTENT_PACK);
    expect(hint1Stack).not.toBeNull();
    expect(hint1Stack!.stepTag).toBe('蓄力打断');
    expect(hint1Stack!.text).toContain('沸澜蒸薪');
    expect(hint1Stack!.text).toContain('[J]');
    expect(hint1Stack!.highlightAction).toBe('skill0');
    assertCleanCopy(hint1Stack!.text, 'Case 4b 1-stack weakness interrupt at weakness=2');
  });

  it('Case 5: Bench switch and fallback hints stay coherent with boss weakness and multi-guard count', () => {
    // 5a. Active corrode_rust (front-only skills cannot hit back-row guards; bossShield=0 so
    // uni_iron_break on-break passive cannot trigger a direct active interrupt per [R132-Play-1]),
    // bench corrode_moss can interrupt next turn.
    const { state: sBenchWeak2, vm: vmBenchWeak2 } = makeFumePhase2ChargingScenario({
      starterParty: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      bossShield: 0,
      bossWeakness: 2,
      remainingTurns: 2,
      selectedTargetIndex: 0,
    });
    const hintBenchWeak2 = resolveExploreOnboardingHint(
      sBenchWeak2,
      vmBenchWeak2,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintBenchWeak2).not.toBeNull();
    expect(hintBenchWeak2!.stepTag).toBe('蓄力打断');
    expect(hintBenchWeak2!.text).toContain('[2]');
    expect(hintBenchWeak2!.text).toContain('苔蚀兽');
    expect(hintBenchWeak2!.text).toContain('冷苔润契');
    expect(hintBenchWeak2!.text).toContain('再施虚弱');
    expect(hintBenchWeak2!.text).not.toContain('需先清完剩余');
    expect(hintBenchWeak2!.text).not.toContain('才可打断');
    assertCleanCopy(hintBenchWeak2!.text, 'Case 5a bench switch weakness=2');

    // 5b. Same bench switch when boss.weakness = 0 -> says 叠满虚弱
    const { state: sBenchWeak0, vm: vmBenchWeak0 } = makeFumePhase2ChargingScenario({
      starterParty: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      bossShield: 0,
      bossWeakness: 0,
      remainingTurns: 2,
      selectedTargetIndex: 0,
    });
    const hintBenchWeak0 = resolveExploreOnboardingHint(
      sBenchWeak0,
      vmBenchWeak0,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintBenchWeak0).not.toBeNull();
    expect(hintBenchWeak0!.text).toContain('叠满虚弱');
    assertCleanCopy(hintBenchWeak0!.text, 'Case 5b bench switch weakness=0');

    // 5c. Fallback hint (remainingTurns=1, front-only active cannot hit back guards, bossShield=0) with 2 guards & weakness=2
    const { state: sFallback, vm: vmFallback } = makeFumePhase2ChargingScenario({
      starterParty: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'ember_candle' },
      ],
      bossShield: 0,
      bossWeakness: 2,
      remainingTurns: 1,
      selectedTargetIndex: 0,
    });
    const hintFallback = resolveExploreOnboardingHint(
      sFallback,
      vmFallback,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintFallback).not.toBeNull();
    expect(hintFallback!.stepTag).toBe('蓄力打断');
    expect(hintFallback!.text).toContain('清完 2 名护卫');
    expect(hintFallback!.text).toContain('再施虚弱');
    expect(hintFallback!.text).toContain('封能');
    expect(hintFallback!.text).not.toContain('需先清完剩余');
    expect(hintFallback!.text).not.toContain('才可打断');
    assertCleanCopy(hintFallback!.text, 'Case 5c fallback 2 guards weakness=2');

    // 5d. Counter-element + clear_adds + charge_lock (e.g., F5 abyss_fume style) with 2 guards
    const { state: sCounterAlt, vm: vmCounterAlt } = makeFumePhase2ChargingScenario({
      interruptKinds: ['clear_adds', 'counter_element', 'charge_lock'],
      selectedTargetIndex: 0,
    });
    const hintCounterAlt = resolveExploreOnboardingHint(
      sCounterAlt,
      vmCounterAlt,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintCounterAlt).not.toBeNull();
    expect(hintCounterAlt!.stepTag).toBe('蓄力打断');
    expect(hintCounterAlt!.text).not.toContain('需先清完剩余');
    expect(hintCounterAlt!.text).not.toContain('才可打断');
    expect(hintCounterAlt!.text).toContain('水克');
    expect(hintCounterAlt!.text).toContain('封能');
    assertCleanCopy(hintCounterAlt!.text, 'Case 5d counter_element alt');
  });
});
