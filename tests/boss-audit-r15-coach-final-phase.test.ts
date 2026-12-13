import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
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

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

function assertNoPactLeak(text: string, label: string): void {
  expect(text, `${label}: leaked [P]`).not.toContain('[P]');
  expect(text, `${label}: leaked 结契`).not.toContain('结契');
  expect(text, `${label}: leaked 可直接按`).not.toContain('可直接按');
  expect(text, `${label}: leaked 解锁`).not.toContain('解锁');
  expect(text, `${label}: leaked 若欲结契`).not.toContain('若欲结契');
  expect(text, `${label}: leaked 后方可结契`).not.toContain('后方可结契');
}

function enterFirstBattle(
  seed = 15001,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, {
    starterParty,
    maxFloors: 5,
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

function makeCreature(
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

interface ReShieldedBossFixtureOptions {
  readonly content?: ContentPack;
  readonly archetypeId?: BossArchetypeId;
  readonly bossSpeciesId?: string;
  readonly floor?: number;
  readonly phase?: 1 | 2 | 3;
  readonly maxPhases?: 2 | 3;
  readonly phaseThresholdsBp?: readonly number[];
  readonly bossElement?: CreatureInstance['element'];
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossShield?: number;
  readonly bossWeakness?: number;
  readonly bossShieldBroken?: boolean;
  readonly escortSpeciesId?: string;
  readonly escortAlive?: boolean;
  readonly pactTargetIsEscort?: boolean;
  readonly selectedTargetIndex?: number;
  readonly pactChanceBp?: number;
  readonly pactConditionMet?: boolean;
  readonly pactAttempts?: number;
  readonly maxPactAttempts?: number;
  readonly partySpecs?: readonly StarterCreatureSpec[];
  readonly modifyMembers?: (members: readonly CreatureInstance[]) => readonly CreatureInstance[];
  readonly enemyIntents?: BattleState['enemyIntents'];
}

function buildReShieldedBossFixture(options?: ReShieldedBossFixtureOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
} {
  const content = options?.content ?? CONTENT_PACK;
  const partySpecs = options?.partySpecs ?? [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ];
  const base = enterFirstBattle(14001, partySpecs, content);
  const baseBattle = base.battle!;

  const archetypeId = options?.archetypeId ?? 'f5_warden_brazier';
  const bossSpeciesId = options?.bossSpeciesId ?? 'ember_brazier';
  const bossSpecies = content.species.find((s) => s.id === bossSpeciesId);
  if (!bossSpecies) throw new Error(`Unknown boss species: ${bossSpeciesId}`);

  const bossMaxHp = options?.bossMaxHp ?? 200;
  const bossHp = options?.bossHp ?? 60; // 30% HP (< 50% for f5_warden_brazier Phase 3)
  const bossShield = options?.bossShield ?? 36;
  const phase = options?.phase ?? 3;
  const maxPhases = options?.maxPhases ?? 3;
  const bossShieldBroken = options?.bossShieldBroken ?? true;

  const boss = makeCreature(
    bossSpeciesId,
    'boss_r15_0',
    'front',
    {
      element:
        options?.bossElement ?? (phase === 3 ? 'earth' : phase === 2 ? 'fire' : bossSpecies.element),
      hp: bossHp,
      maxHp: bossMaxHp,
      shield: bossShield,
      weakness: options?.bossWeakness ?? 0,
      atk: 30,
      def: 16,
      spd: 12,
    },
    content,
  );

  const escortSpeciesId = options?.escortSpeciesId ?? 'seal_edict';
  const escortAlive = options?.escortAlive ?? true;
  const escort = makeCreature(
    escortSpeciesId,
    'escort_r15_1',
    'back',
    {
      hp: escortAlive ? 90 : 0,
      maxHp: 90,
      shield: escortAlive ? 16 : 0,
      atk: 16,
      def: 14,
      spd: 9,
    },
    content,
  );

  const enemies = escortAlive ? [boss, escort] : [boss];
  const bondCondition = bossSpecies.bondCondition ?? { kind: 'shield_broken' as const };
  const phaseLocked = phase < maxPhases;
  const conditionMet =
    options?.pactConditionMet ??
    (!phaseLocked &&
      (bondCondition.kind === 'none'
        ? true
        : bondCondition.kind === 'hp_below_pct'
          ? bossHp * 100 < bossMaxHp * (bondCondition.value ?? 50)
          : bondCondition.kind === 'min_weakness'
            ? boss.weakness >= (bondCondition.value ?? 2)
            : bossShieldBroken));
  const chanceBp = options?.pactChanceBp ?? 5500;
  const pactTargetUid = options?.pactTargetIsEscort && escortAlive ? escort.uid : boss.uid;

  const rawMembers = base.party.members.map((m, idx) => ({
    ...m,
    hp: m.maxHp,
    charge: 2,
    row: idx === 0 ? ('front' as const) : ('back' as const),
  }));
  const members = options?.modifyMembers ? options.modifyMembers(rawMembers) : rawMembers;

  const battle: BattleState = {
    ...baseBattle,
    turn: 6,
    isBoss: true,
    encounterId:
      archetypeId === 'f5_warden_brazier' ? 'enc_f5_boss_warden_brazier' : 'enc_f3_boss_abyss',
    enemies,
    enemyIntents: options?.enemyIntents ?? [],
    enemyShieldBroken: bossShieldBroken,
    brokenEnemyUids: bossShieldBroken ? [boss.uid] : [],
    pactTargetUid,
    pactAttempts: options?.pactAttempts ?? 0,
    maxPactAttempts: options?.maxPactAttempts ?? 2,
    pactFactors: {
      ...baseBattle.pactFactors,
      weakness: boss.weakness,
      chanceBp,
      bondCondition,
      conditionMet,
    },
    bossState: {
      archetypeId,
      bossUid: boss.uid,
      phase,
      maxPhases,
      phaseThresholdsBp: options?.phaseThresholdsBp ?? (maxPhases === 3 ? [6500, 3000] : [5000]),
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    },
  };

  const state: RunState = {
    ...base,
    floor: options?.floor ?? (maxPhases === 3 ? 5 : 3),
    party: {
      ...base.party,
      activeIndex: 0,
      members,
    },
    battle,
  };

  const vm = projectRunStateToViewModel(state, {
    content,
    ...(options?.selectedTargetIndex !== undefined
      ? { selectedTargetIndex: options.selectedTargetIndex }
      : {}),
  });

  return { state, vm };
}

describe('R15 Finding #4 + R16 Finding #1 [P1]: Final-phase re-shielded Boss & Priority 1 attemptsRemaining tactical coach', () => {
  const generatedCopies: Array<{ readonly label: string; readonly text: string }> = [];

  it('Test 1: f5_warden_brazier Final Phase 3 (bossShieldBroken=true, shield=36, conditionMet=true, chancePct=55, targetingBoss=true) surfaces [P] pact with highlightAction="pact"', () => {
    const { state, vm } = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60, // 30% <= 50%
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      pactChanceBp: 5500,
      selectedTargetIndex: 0,
    });

    expect(vm.battle?.binding?.targetInstanceId).toBe('boss_r15_0');
    expect(vm.battle?.binding?.conditionMet).toBe(true);
    expect(vm.battle?.binding?.chancePct).toBe(55);

    const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.mode).toBe('battle_pact');
    expect(hint!.stepTag).toBe('镇守结契');
    expect(hint!.highlightAction).toBe('pact');
    expect(hint!.text).toContain('36');
    expect(hint!.text).toContain('[P]');
    expect(hint!.text).toContain('55%');
    assertCleanPlayerCopy(`${hint!.stepTag} ${hint!.text}`, 'Test 1 f5_warden_brazier P3 pact >=40%');
    generatedCopies.push({ label: 'Test 1', text: `${hint!.stepTag} ${hint!.text}` });
  });

  it('Test 2: same Final Phase 3 re-shielded Boss with chancePct=28 (< 40) surfaces [P] with highlightAction=null', () => {
    const { state, vm } = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      pactChanceBp: 2800,
      selectedTargetIndex: 0,
    });

    expect(vm.battle?.binding?.conditionMet).toBe(true);
    expect(vm.battle?.binding?.chancePct).toBe(28);

    const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.mode).toBe('battle_pact');
    expect(hint!.stepTag).toBe('镇守结契');
    expect(hint!.highlightAction).toBeNull();
    expect(hint!.text).toContain('36');
    expect(hint!.text).toContain('[P]');
    expect(hint!.text).toContain('28%');
    assertCleanPlayerCopy(`${hint!.stepTag} ${hint!.text}`, 'Test 2 f5_warden_brazier P3 pact <40%');
    generatedCopies.push({ label: 'Test 2', text: `${hint!.stepTag} ${hint!.text}` });
  });

  it('Test 3: same Final Phase 3 re-shielded Boss while targeting escort/summon (targetingBoss=false) directs [Tab] back to Boss then [P] with highlightAction=null', () => {
    // 3a: Player pressed [Tab] onto escort while state.battle.pactTargetUid still points to Boss
    const tabOnEscort = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      pactChanceBp: 5500,
      escortAlive: true,
      selectedTargetIndex: 1,
    });

    expect(tabOnEscort.vm.battle?.binding?.targetInstanceId).toBe('escort_r15_1');
    const hintTab = resolveBossBattleTacticalHint(tabOnEscort.state, tabOnEscort.vm, CONTENT_PACK);
    expect(hintTab).not.toBeNull();
    expect(hintTab!.mode).toBe('battle_pact');
    expect(hintTab!.stepTag).toBe('镇守结契');
    expect(hintTab!.highlightAction).toBeNull();
    expect(hintTab!.text).toContain('36');
    expect(hintTab!.text).toContain('[Tab]');
    expect(hintTab!.text).toContain('[P]');
    assertCleanPlayerCopy(`${hintTab!.stepTag} ${hintTab!.text}`, 'Test 3a off-target Tab->P');
    generatedCopies.push({ label: 'Test 3a', text: `${hintTab!.stepTag} ${hintTab!.text}` });

    // 3b: Even when state.battle.pactTargetUid was moved to escort after attacking escort, Boss bondStatusBadge.met still drives [Tab] -> [P]!
    const attackedEscort = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      escortAlive: true,
      pactTargetIsEscort: true,
      selectedTargetIndex: 1,
    });
    expect(attackedEscort.vm.battle?.binding?.targetInstanceId).toBe('escort_r15_1');
    const hintEscortTarget = resolveBossBattleTacticalHint(
      attackedEscort.state,
      attackedEscort.vm,
      CONTENT_PACK,
    );
    expect(hintEscortTarget).not.toBeNull();
    expect(hintEscortTarget!.mode).toBe('battle_pact');
    expect(hintEscortTarget!.stepTag).toBe('镇守结契');
    expect(hintEscortTarget!.highlightAction).toBeNull();
    expect(hintEscortTarget!.text).toContain('[Tab]');
    expect(hintEscortTarget!.text).toContain('[P]');
    assertCleanPlayerCopy(
      `${hintEscortTarget!.stepTag} ${hintEscortTarget!.text}`,
      'Test 3b pactTargetUid=escort off-target Tab->P',
    );
    generatedCopies.push({
      label: 'Test 3b',
      text: `${hintEscortTarget!.stepTag} ${hintEscortTarget!.text}`,
    });
  });

  it('Test 4: re-shielded Boss NOT pact-ready (phase 2 < 3 OR attemptsRemaining=0) with castable active strip_shield skill recommends [J/K/L] strip skill with highlightAction', () => {
    // 4a: Phase 2 (< 3) re-shielded Boss with active corrode_rust ([J] 锈牙裂甲)
    const phase2StripJ = buildReShieldedBossFixture({
      phase: 2,
      maxPhases: 3,
      bossHp: 110, // 55% HP, Phase 2 locked
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    const hintP2J = resolveBossBattleTacticalHint(phase2StripJ.state, phase2StripJ.vm, CONTENT_PACK);
    expect(hintP2J).not.toBeNull();
    expect(hintP2J!.mode).toBe('battle_attack');
    expect(hintP2J!.stepTag).toBe('镇守破盾');
    expect(hintP2J!.highlightAction).toBe('skill0');
    expect(hintP2J!.text).toContain('36');
    expect(hintP2J!.text).toContain('[J]');
    expect(hintP2J!.text).toContain('锈牙裂甲');
    expect(hintP2J!.text).toContain('终阶');
    assertCleanPlayerCopy(`${hintP2J!.stepTag} ${hintP2J!.text}`, 'Test 4a P2 active [J] strip');
    generatedCopies.push({ label: 'Test 4a', text: `${hintP2J!.stepTag} ${hintP2J!.text}` });

    // 4b: Final Phase 3 with attemptsRemaining=0 and strip_shield in [K] slot (corrode_dissolve)
    const noAttemptsStripK = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      pactAttempts: 2,
      maxPactAttempts: 2,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 0
            ? { ...m, charge: 2, skillIds: ['echo_bell', 'corrode_dissolve', 'echo_wind'] }
            : m,
        ),
      selectedTargetIndex: 0,
    });
    expect(noAttemptsStripK.vm.battle?.binding?.attemptsRemaining).toBe(0);
    const hintNoAttemptsK = resolveBossBattleTacticalHint(
      noAttemptsStripK.state,
      noAttemptsStripK.vm,
      CONTENT_PACK,
    );
    expect(hintNoAttemptsK).not.toBeNull();
    expect(hintNoAttemptsK!.mode).toBe('battle_attack');
    expect(hintNoAttemptsK!.stepTag).toBe('镇守破盾');
    expect(hintNoAttemptsK!.highlightAction).toBe('skill1');
    expect(hintNoAttemptsK!.text).toContain('[K]');
    expect(hintNoAttemptsK!.text).toContain('化盾溶骨');
    expect(hintNoAttemptsK!.text).not.toContain('[P]');
    assertCleanPlayerCopy(
      `${hintNoAttemptsK!.stepTag} ${hintNoAttemptsK!.text}`,
      'Test 4b attemptsRemaining=0 active [K] strip',
    );
    generatedCopies.push({
      label: 'Test 4b',
      text: `${hintNoAttemptsK!.stepTag} ${hintNoAttemptsK!.text}`,
    });

    // 4c: Single-target strip_shield while targeting escort -> [Tab] first with highlightAction=null (never pulses single-target skill at escort!)
    const phase2OffTargetSingle = buildReShieldedBossFixture({
      phase: 2,
      maxPhases: 3,
      bossHp: 110,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      escortAlive: true,
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 1,
    });
    const hintOffSingle = resolveBossBattleTacticalHint(
      phase2OffTargetSingle.state,
      phase2OffTargetSingle.vm,
      CONTENT_PACK,
    );
    expect(hintOffSingle).not.toBeNull();
    expect(hintOffSingle!.mode).toBe('battle_attack');
    expect(hintOffSingle!.stepTag).toBe('镇守破盾');
    expect(hintOffSingle!.highlightAction).toBeNull();
    expect(hintOffSingle!.text).toContain('[Tab]');
    expect(hintOffSingle!.text).toContain('[J]');
    expect(hintOffSingle!.text).toContain('锈牙裂甲');
    assertCleanPlayerCopy(
      `${hintOffSingle!.stepTag} ${hintOffSingle!.text}`,
      'Test 4c P2 off-target single-target strip',
    );
    generatedCopies.push({
      label: 'Test 4c',
      text: `${hintOffSingle!.stepTag} ${hintOffSingle!.text}`,
    });

    // 4d: AoE strip_shield (echo_surge) while targeting escort STILL pulses [J] directly
    const phase2OffTargetAoe = buildReShieldedBossFixture({
      phase: 2,
      maxPhases: 3,
      bossHp: 110,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      escortAlive: true,
      partySpecs: [
        { speciesId: 'echo_tide' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 1,
    });
    const hintOffAoe = resolveBossBattleTacticalHint(
      phase2OffTargetAoe.state,
      phase2OffTargetAoe.vm,
      CONTENT_PACK,
    );
    expect(hintOffAoe).not.toBeNull();
    expect(hintOffAoe!.mode).toBe('battle_attack');
    expect(hintOffAoe!.stepTag).toBe('镇守破盾');
    expect(hintOffAoe!.highlightAction).toBe('skill0');
    expect(hintOffAoe!.text).not.toContain('[Tab]');
    expect(hintOffAoe!.text).toContain('暗汐低鸣');
    assertCleanPlayerCopy(
      `${hintOffAoe!.stepTag} ${hintOffAoe!.text}`,
      'Test 4d P2 off-target AoE strip',
    );
    generatedCopies.push({
      label: 'Test 4d',
      text: `${hintOffAoe!.stepTag} ${hintOffAoe!.text}`,
    });
  });

  it('Test 5: re-shielded Boss NOT pact-ready with bench strip_shield ally recommends switch when safe and avoids lethal switch when high-risk', () => {
    // 5a: Safe bench stripper (slot 2 corrode_thorn with full HP & low incoming intent) -> recommends [2] switch!
    const safeBench = buildReShieldedBossFixture({
      phase: 2,
      maxPhases: 3,
      bossHp: 110,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_thorn' },
        { speciesId: 'ember_candle' },
      ],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 120, maxHp: 120, shield: 12 } : m,
        ),
      enemyIntents: [
        {
          actorUid: 'boss_r15_0',
          skillId: 'ember_kindle',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 18,
        },
      ],
      selectedTargetIndex: 0,
    });
    expect(safeBench.vm.party[1]?.switchForecast?.lethalRisk).toBe(false);
    const hintSafeBench = resolveBossBattleTacticalHint(
      safeBench.state,
      safeBench.vm,
      CONTENT_PACK,
    );
    expect(hintSafeBench).not.toBeNull();
    expect(hintSafeBench!.mode).toBe('battle_attack');
    expect(hintSafeBench!.stepTag).toBe('镇守破盾');
    expect(hintSafeBench!.highlightAction).toBeNull();
    expect(hintSafeBench!.text).toContain('[2]');
    expect(hintSafeBench!.text).toContain('棘蚀兽');
    expect(hintSafeBench!.text).toContain('棘藤穿甲');
    assertCleanPlayerCopy(
      `${hintSafeBench!.stepTag} ${hintSafeBench!.text}`,
      'Test 5a safe bench stripper',
    );
    generatedCopies.push({
      label: 'Test 5a',
      text: `${hintSafeBench!.stepTag} ${hintSafeBench!.text}`,
    });

    // 5b: High-risk lethal bench stripper (slot 2 at 5 HP facing lethal boss intent -> lethalRisk=true, highRisk=true)
    //     MUST NOT recommend switching into lethal slot [2], falling back to WuXing / focused shield break!
    const lethalBench = buildReShieldedBossFixture({
      phase: 2,
      maxPhases: 3,
      bossHp: 110,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_rust' },
        { speciesId: 'ember_candle' },
      ],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 5, maxHp: 100, shield: 0 } : m,
        ),
      enemyIntents: [
        {
          actorUid: 'boss_r15_0',
          skillId: 'ember_molten',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 65,
        },
      ],
      selectedTargetIndex: 0,
    });
    expect(lethalBench.vm.party[1]?.switchForecast?.highRisk).toBe(true);
    expect(lethalBench.vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    const hintLethalBench = resolveBossBattleTacticalHint(
      lethalBench.state,
      lethalBench.vm,
      CONTENT_PACK,
    );
    expect(hintLethalBench).not.toBeNull();
    expect(hintLethalBench!.mode).toBe('battle_attack');
    expect(hintLethalBench!.stepTag).toBe('镇守破盾');
    expect(hintLethalBench!.highlightAction).toBeNull();
    expect(hintLethalBench!.text).not.toContain('[2]');
    expect(hintLethalBench!.text).not.toContain('锈蚀兽');
    expect(hintLethalBench!.text).toContain('36');
    expect(hintLethalBench!.text).toContain('五行克制');
    assertCleanPlayerCopy(
      `${hintLethalBench!.stepTag} ${hintLethalBench!.text}`,
      'Test 5b lethal bench guard fallback',
    );
    generatedCopies.push({
      label: 'Test 5b',
      text: `${hintLethalBench!.stepTag} ${hintLethalBench!.text}`,
    });

    // 5c: Slot 2 is lethal stripper, Slot 3 is safe stripper -> skips lethal [2] and recommends safe [3]!
    const skipLethalPickSafe = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_rust' },
        { speciesId: 'corrode_thorn' },
      ],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 1
            ? { ...m, hp: 4, maxHp: 100, shield: 0 }
            : idx === 2
              ? { ...m, hp: 140, maxHp: 140, shield: 15 }
              : m,
        ),
      enemyIntents: [
        {
          actorUid: 'boss_r15_0',
          skillId: 'ember_kindle',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 24,
        },
      ],
      selectedTargetIndex: 0,
    });
    expect(skipLethalPickSafe.vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(skipLethalPickSafe.vm.party[2]?.switchForecast?.lethalRisk).toBe(false);
    const hintPickSafe = resolveBossBattleTacticalHint(
      skipLethalPickSafe.state,
      skipLethalPickSafe.vm,
      CONTENT_PACK,
    );
    expect(hintPickSafe).not.toBeNull();
    expect(hintPickSafe!.mode).toBe('battle_attack');
    expect(hintPickSafe!.stepTag).toBe('镇守破盾');
    expect(hintPickSafe!.highlightAction).toBeNull();
    expect(hintPickSafe!.text).not.toContain('[2]');
    expect(hintPickSafe!.text).toContain('[3]');
    expect(hintPickSafe!.text).toContain('棘蚀兽');
    expect(hintPickSafe!.text).toContain('棘藤穿甲');
    assertCleanPlayerCopy(
      `${hintPickSafe!.stepTag} ${hintPickSafe!.text}`,
      'Test 5c skip lethal bench [2] pick safe bench [3]',
    );
    generatedCopies.push({
      label: 'Test 5c',
      text: `${hintPickSafe!.stepTag} ${hintPickSafe!.text}`,
    });
  });

  it('Test 6 (Boundary A): off-target re-shielded Boss with undefined bondStatusBadge MUST verify pactTargetUid === boss.uid and never misread escort pactFactors.conditionMet', () => {
    // 6a: Boss HP 70% (>= 50% -> Boss condition UNMET!), targeting escort, pactTargetUid === escort.uid,
    //     escort pactFactors.conditionMet === true, and Boss bondStatusBadge is undefined in VM.
    //     MUST NOT recommend [Tab] -> [P] for the Boss!
    const escortMetFixture = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 140, // 70% -> UNMET for ember_brazier (hp_below_pct 50)
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      escortAlive: true,
      pactTargetIsEscort: true,
      pactConditionMet: true, // belongs to escort (pactTargetUid === escort.uid)!
      selectedTargetIndex: 1,
    });
    const vmNoBossBadge: UiViewModel = {
      ...escortMetFixture.vm,
      battle: escortMetFixture.vm.battle
        ? {
            ...escortMetFixture.vm.battle,
            foes: escortMetFixture.vm.battle.foes.map((f) =>
              f.instanceId === 'boss_r15_0' ? { ...f, bondStatusBadge: undefined } : f,
            ),
          }
        : null,
    };

    expect(escortMetFixture.state.battle!.pactTargetUid).toBe('escort_r15_1');
    expect(escortMetFixture.state.battle!.pactFactors.conditionMet).toBe(true);
    expect(vmNoBossBadge.battle?.foes[0]?.bondStatusBadge).toBeUndefined();
    expect(vmNoBossBadge.battle?.binding?.targetInstanceId).toBe('escort_r15_1');

    const hintIsolation = resolveBossBattleTacticalHint(
      escortMetFixture.state,
      vmNoBossBadge,
      CONTENT_PACK,
    );
    expect(hintIsolation).not.toBeNull();
    expect(hintIsolation!.mode).toBe('battle_attack');
    expect(hintIsolation!.stepTag).toBe('镇守破盾');
    expect(hintIsolation!.text).not.toContain('[P]');
    expect(hintIsolation!.text).not.toContain('结契条件已达成');
    expect(hintIsolation!.text).toContain('36');
    assertCleanPlayerCopy(
      `${hintIsolation!.stepTag} ${hintIsolation!.text}`,
      'Test 6a Boundary A escort pactTargetUid isolation',
    );
    generatedCopies.push({
      label: 'Test 6a',
      text: `${hintIsolation!.stepTag} ${hintIsolation!.text}`,
    });

    // 6b: Companion positive case — when pactTargetUid === boss.uid and pactFactors.conditionMet === true
    //     with undefined bondStatusBadge while off-target, DOES guide [Tab] -> [P].
    const bossMetFixture = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60, // 30% -> MET
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      escortAlive: true,
      pactTargetIsEscort: false,
      pactConditionMet: true,
      selectedTargetIndex: 1,
    });
    const vmBossNoBadge: UiViewModel = {
      ...bossMetFixture.vm,
      battle: bossMetFixture.vm.battle
        ? {
            ...bossMetFixture.vm.battle,
            foes: bossMetFixture.vm.battle.foes.map((f) =>
              f.instanceId === 'boss_r15_0' ? { ...f, bondStatusBadge: undefined } : f,
            ),
          }
        : null,
    };
    const hintBossFallback = resolveBossBattleTacticalHint(
      bossMetFixture.state,
      vmBossNoBadge,
      CONTENT_PACK,
    );
    expect(hintBossFallback).not.toBeNull();
    expect(hintBossFallback!.mode).toBe('battle_pact');
    expect(hintBossFallback!.stepTag).toBe('镇守结契');
    expect(hintBossFallback!.highlightAction).toBeNull();
    expect(hintBossFallback!.text).toContain('[Tab]');
    expect(hintBossFallback!.text).toContain('[P]');
    assertCleanPlayerCopy(
      `${hintBossFallback!.stepTag} ${hintBossFallback!.text}`,
      'Test 6b Boundary A boss pactTargetUid fallback',
    );
    generatedCopies.push({
      label: 'Test 6b',
      text: `${hintBossFallback!.stepTag} ${hintBossFallback!.text}`,
    });
  });

  it('Test 7 (Boundary B): shield_broken & none bondCondition Bosses re-shielded in Final Phase still surface [P] (on-target & off-target)', () => {
    // 7a: shield_broken Boss (seal_edict) Final Phase 2/2, bossShieldBroken=true, re-condensed shield=24, targeting Boss
    const shieldBrokenOnTarget = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 2,
      maxPhases: 2,
      bossHp: 90,
      bossMaxHp: 180,
      bossShield: 24,
      bossShieldBroken: true,
      pactChanceBp: 5500,
      escortAlive: true,
      selectedTargetIndex: 0,
    });
    expect(shieldBrokenOnTarget.vm.battle?.binding?.targetInstanceId).toBe('boss_r15_0');
    expect(shieldBrokenOnTarget.vm.battle?.binding?.conditionMet).toBe(true);

    const hintSbOn = resolveBossBattleTacticalHint(
      shieldBrokenOnTarget.state,
      shieldBrokenOnTarget.vm,
      CONTENT_PACK,
    );
    expect(hintSbOn).not.toBeNull();
    expect(hintSbOn!.mode).toBe('battle_pact');
    expect(hintSbOn!.stepTag).toBe('镇守结契');
    expect(hintSbOn!.highlightAction).toBe('pact');
    expect(hintSbOn!.text).toContain('24');
    expect(hintSbOn!.text).toContain('[P]');
    expect(hintSbOn!.text).toContain('55%');
    assertCleanPlayerCopy(
      `${hintSbOn!.stepTag} ${hintSbOn!.text}`,
      'Test 7a Boundary B shield_broken on-target',
    );
    generatedCopies.push({ label: 'Test 7a', text: `${hintSbOn!.stepTag} ${hintSbOn!.text}` });

    // 7b: shield_broken Boss (seal_edict) Final Phase 2/2, targeting escort -> [Tab] then [P]
    const shieldBrokenOffTarget = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 2,
      maxPhases: 2,
      bossHp: 90,
      bossMaxHp: 180,
      bossShield: 24,
      bossShieldBroken: true,
      pactChanceBp: 5500,
      escortAlive: true,
      pactTargetIsEscort: true,
      selectedTargetIndex: 1,
    });
    expect(shieldBrokenOffTarget.vm.battle?.binding?.targetInstanceId).toBe('escort_r15_1');
    const hintSbOff = resolveBossBattleTacticalHint(
      shieldBrokenOffTarget.state,
      shieldBrokenOffTarget.vm,
      CONTENT_PACK,
    );
    expect(hintSbOff).not.toBeNull();
    expect(hintSbOff!.mode).toBe('battle_pact');
    expect(hintSbOff!.stepTag).toBe('镇守结契');
    expect(hintSbOff!.highlightAction).toBeNull();
    expect(hintSbOff!.text).toContain('24');
    expect(hintSbOff!.text).toContain('[Tab]');
    expect(hintSbOff!.text).toContain('[P]');
    assertCleanPlayerCopy(
      `${hintSbOff!.stepTag} ${hintSbOff!.text}`,
      'Test 7b Boundary B shield_broken off-target',
    );
    generatedCopies.push({ label: 'Test 7b', text: `${hintSbOff!.stepTag} ${hintSbOff!.text}` });

    // 7c: none bondCondition Boss Final Phase 2/2, re-condensed shield=28 (both on-target and off-target)
    const noneConditionPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'seal_edict' ? { ...sp, bondCondition: { kind: 'none' as const } } : sp,
      ),
    };
    const noneOnTarget = buildReShieldedBossFixture({
      content: noneConditionPack,
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 2,
      maxPhases: 2,
      bossHp: 110,
      bossMaxHp: 180,
      bossShield: 28,
      bossShieldBroken: true,
      pactChanceBp: 5200,
      escortAlive: true,
      selectedTargetIndex: 0,
    });
    expect(noneOnTarget.vm.battle?.binding?.conditionMet).toBe(true);
    const hintNoneOn = resolveBossBattleTacticalHint(
      noneOnTarget.state,
      noneOnTarget.vm,
      noneConditionPack,
    );
    expect(hintNoneOn).not.toBeNull();
    expect(hintNoneOn!.mode).toBe('battle_pact');
    expect(hintNoneOn!.stepTag).toBe('镇守结契');
    expect(hintNoneOn!.highlightAction).toBe('pact');
    expect(hintNoneOn!.text).toContain('28');
    expect(hintNoneOn!.text).toContain('[P]');
    expect(hintNoneOn!.text).toContain('52%');
    assertCleanPlayerCopy(
      `${hintNoneOn!.stepTag} ${hintNoneOn!.text}`,
      'Test 7c Boundary B none on-target',
    );
    generatedCopies.push({ label: 'Test 7c', text: `${hintNoneOn!.stepTag} ${hintNoneOn!.text}` });

    const noneOffTarget = buildReShieldedBossFixture({
      content: noneConditionPack,
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 2,
      maxPhases: 2,
      bossHp: 110,
      bossMaxHp: 180,
      bossShield: 28,
      bossShieldBroken: true,
      pactChanceBp: 5200,
      escortAlive: true,
      pactTargetIsEscort: true,
      selectedTargetIndex: 1,
    });
    expect(noneOffTarget.vm.battle?.foes[0]?.bondStatusBadge).toBeUndefined();
    const hintNoneOff = resolveBossBattleTacticalHint(
      noneOffTarget.state,
      noneOffTarget.vm,
      noneConditionPack,
    );
    expect(hintNoneOff).not.toBeNull();
    expect(hintNoneOff!.mode).toBe('battle_pact');
    expect(hintNoneOff!.stepTag).toBe('镇守结契');
    expect(hintNoneOff!.highlightAction).toBeNull();
    expect(hintNoneOff!.text).toContain('[Tab]');
    expect(hintNoneOff!.text).toContain('[P]');
    assertCleanPlayerCopy(
      `${hintNoneOff!.stepTag} ${hintNoneOff!.text}`,
      'Test 7d Boundary B none off-target',
    );
    generatedCopies.push({
      label: 'Test 7d',
      text: `${hintNoneOff!.stepTag} ${hintNoneOff!.text}`,
    });

    // 7e: shield_broken Boss locked in Phase 1/2 OR out of pact attempts MUST NOT show [P]
    const shieldBrokenLocked = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 1,
      maxPhases: 2,
      bossHp: 120,
      bossMaxHp: 180,
      bossShield: 24,
      bossShieldBroken: true,
      escortAlive: false,
      selectedTargetIndex: 0,
    });
    const hintSbLocked = resolveBossBattleTacticalHint(
      shieldBrokenLocked.state,
      shieldBrokenLocked.vm,
      CONTENT_PACK,
    );
    expect(hintSbLocked).not.toBeNull();
    expect(hintSbLocked!.mode).toBe('battle_attack');
    expect(hintSbLocked!.stepTag).toBe('镇守破盾');
    expect(hintSbLocked!.text).not.toContain('[P]');
    assertCleanPlayerCopy(
      `${hintSbLocked!.stepTag} ${hintSbLocked!.text}`,
      'Test 7e Boundary B shield_broken phase-locked guard',
    );
    generatedCopies.push({
      label: 'Test 7e',
      text: `${hintSbLocked!.stepTag} ${hintSbLocked!.text}`,
    });
  });

  it('Test 8 (R16 #1 [P1]): Priority 1 suppresses ALL pact copy when attemptsRemaining === 0 across active strip, bench strip, and generic fallback branches', () => {
    // --- Branch 1: Active strip_shield skill ---
    // 8a-1: metRealNonShieldBond (ember_brazier P3 HP 30%) + intact shield (bossShieldBroken=false) + attemptsRemaining=0
    const p1ActiveMet = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 24,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    expect(p1ActiveMet.vm.battle?.binding?.attemptsRemaining).toBe(0);
    const hintP1ActiveMet = resolveBossBattleTacticalHint(
      p1ActiveMet.state,
      p1ActiveMet.vm,
      CONTENT_PACK,
    );
    expect(hintP1ActiveMet).not.toBeNull();
    expect(hintP1ActiveMet!.mode).toBe('battle_attack');
    expect(hintP1ActiveMet!.stepTag).toBe('镇守破盾');
    expect(hintP1ActiveMet!.highlightAction).toBe('skill0');
    expect(hintP1ActiveMet!.text).toContain('[J]');
    expect(hintP1ActiveMet!.text).toContain('锈牙裂甲');
    assertNoPactLeak(hintP1ActiveMet!.text, 'Test 8a-1 P1 active metRealNonShieldBond 0 attempts');
    assertCleanPlayerCopy(
      `${hintP1ActiveMet!.stepTag} ${hintP1ActiveMet!.text}`,
      'Test 8a-1 P1 active met 0 attempts',
    );
    generatedCopies.push({
      label: 'Test 8a-1',
      text: `${hintP1ActiveMet!.stepTag} ${hintP1ActiveMet!.text}`,
    });

    // 8a-2: shield_broken Boss (seal_edict) + intact shield + attemptsRemaining=0 (on-target & off-target [Tab])
    const p1ActiveSbOn = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 2,
      maxPhases: 2,
      bossHp: 120,
      bossMaxHp: 180,
      bossShield: 24,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: true,
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    const hintP1ActiveSbOn = resolveBossBattleTacticalHint(
      p1ActiveSbOn.state,
      p1ActiveSbOn.vm,
      CONTENT_PACK,
    );
    expect(hintP1ActiveSbOn).not.toBeNull();
    expect(hintP1ActiveSbOn!.highlightAction).toBe('skill0');
    expect(hintP1ActiveSbOn!.text).toContain('[J]');
    assertNoPactLeak(hintP1ActiveSbOn!.text, 'Test 8a-2 P1 active shield_broken on-target 0 attempts');
    assertCleanPlayerCopy(
      `${hintP1ActiveSbOn!.stepTag} ${hintP1ActiveSbOn!.text}`,
      'Test 8a-2 P1 active sb on-target 0 attempts',
    );

    const p1ActiveSbOff = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 1,
      maxPhases: 2,
      bossHp: 120,
      bossMaxHp: 180,
      bossShield: 24,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: true,
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 1,
    });
    const hintP1ActiveSbOff = resolveBossBattleTacticalHint(
      p1ActiveSbOff.state,
      p1ActiveSbOff.vm,
      CONTENT_PACK,
    );
    expect(hintP1ActiveSbOff).not.toBeNull();
    expect(hintP1ActiveSbOff!.highlightAction).toBeNull();
    expect(hintP1ActiveSbOff!.text).toContain('[Tab]');
    expect(hintP1ActiveSbOff!.text).toContain('[J]');
    assertNoPactLeak(hintP1ActiveSbOff!.text, 'Test 8a-3 P1 active off-target phase-lock 0 attempts');
    assertCleanPlayerCopy(
      `${hintP1ActiveSbOff!.stepTag} ${hintP1ActiveSbOff!.text}`,
      'Test 8a-3 P1 active off-target 0 attempts',
    );
    generatedCopies.push({
      label: 'Test 8a-3',
      text: `${hintP1ActiveSbOff!.stepTag} ${hintP1ActiveSbOff!.text}`,
    });

    // 8a-4: unmetNonShieldGuidance (corrode_abyss weakness=0) + intact shield + attemptsRemaining=0
    const p1ActiveUnmet = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'corrode_abyss',
      floor: 3,
      phase: 1,
      maxPhases: 2,
      bossHp: 150,
      bossMaxHp: 200,
      bossShield: 24,
      bossWeakness: 0,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    const hintP1ActiveUnmet = resolveBossBattleTacticalHint(
      p1ActiveUnmet.state,
      p1ActiveUnmet.vm,
      CONTENT_PACK,
    );
    expect(hintP1ActiveUnmet).not.toBeNull();
    expect(hintP1ActiveUnmet!.highlightAction).toBe('skill0');
    assertNoPactLeak(hintP1ActiveUnmet!.text, 'Test 8a-4 P1 active unmetNonShield 0 attempts');
    assertCleanPlayerCopy(
      `${hintP1ActiveUnmet!.stepTag} ${hintP1ActiveUnmet!.text}`,
      'Test 8a-4 P1 active unmet 0 attempts',
    );

    // --- Branch 2: Bench strip_shield ally ---
    // 8b-1: metRealNonShieldBond + bench corrode_thorn + attemptsRemaining=0
    const p1BenchMet = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 24,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_thorn' },
        { speciesId: 'ember_candle' },
      ],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 120, maxHp: 120, shield: 12 } : m,
        ),
      selectedTargetIndex: 0,
    });
    const hintP1BenchMet = resolveBossBattleTacticalHint(
      p1BenchMet.state,
      p1BenchMet.vm,
      CONTENT_PACK,
    );
    expect(hintP1BenchMet).not.toBeNull();
    expect(hintP1BenchMet!.mode).toBe('battle_attack');
    expect(hintP1BenchMet!.stepTag).toBe('镇守破盾');
    expect(hintP1BenchMet!.highlightAction).toBeNull();
    expect(hintP1BenchMet!.text).toContain('[2]');
    expect(hintP1BenchMet!.text).toContain('棘藤穿甲');
    assertNoPactLeak(hintP1BenchMet!.text, 'Test 8b-1 P1 bench metRealNonShieldBond 0 attempts');
    assertCleanPlayerCopy(
      `${hintP1BenchMet!.stepTag} ${hintP1BenchMet!.text}`,
      'Test 8b-1 P1 bench met 0 attempts',
    );
    generatedCopies.push({
      label: 'Test 8b-1',
      text: `${hintP1BenchMet!.stepTag} ${hintP1BenchMet!.text}`,
    });

    // 8b-2: shield_broken Boss + bench stripper + attemptsRemaining=0
    const p1BenchSb = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 2,
      maxPhases: 2,
      bossHp: 120,
      bossMaxHp: 180,
      bossShield: 24,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_thorn' },
        { speciesId: 'ember_candle' },
      ],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 120, maxHp: 120, shield: 12 } : m,
        ),
      selectedTargetIndex: 0,
    });
    const hintP1BenchSb = resolveBossBattleTacticalHint(
      p1BenchSb.state,
      p1BenchSb.vm,
      CONTENT_PACK,
    );
    expect(hintP1BenchSb).not.toBeNull();
    expect(hintP1BenchSb!.text).toContain('[2]');
    assertNoPactLeak(hintP1BenchSb!.text, 'Test 8b-2 P1 bench shield_broken 0 attempts');

    // 8b-3: unmetNonShieldGuidance + bench stripper + attemptsRemaining=0
    const p1BenchUnmet = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'corrode_abyss',
      floor: 3,
      phase: 1,
      maxPhases: 2,
      bossHp: 150,
      bossMaxHp: 200,
      bossShield: 24,
      bossWeakness: 0,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_thorn' },
        { speciesId: 'ember_candle' },
      ],
      modifyMembers: (members) =>
        members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 120, maxHp: 120, shield: 12 } : m,
        ),
      selectedTargetIndex: 0,
    });
    const hintP1BenchUnmet = resolveBossBattleTacticalHint(
      p1BenchUnmet.state,
      p1BenchUnmet.vm,
      CONTENT_PACK,
    );
    expect(hintP1BenchUnmet).not.toBeNull();
    expect(hintP1BenchUnmet!.text).toContain('[2]');
    assertNoPactLeak(hintP1BenchUnmet!.text, 'Test 8b-3 P1 bench unmetNonShield 0 attempts');

    // --- Branch 3: Generic attack / WuXing fallback (no strippers) ---
    // 8c-1: metRealNonShieldBond + no strippers + attemptsRemaining=0
    const p1GenericMet = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 24,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    const hintP1GenericMet = resolveBossBattleTacticalHint(
      p1GenericMet.state,
      p1GenericMet.vm,
      CONTENT_PACK,
    );
    expect(hintP1GenericMet).not.toBeNull();
    expect(hintP1GenericMet!.mode).toBe('battle_attack');
    expect(hintP1GenericMet!.stepTag).toBe('镇守破盾');
    expect(hintP1GenericMet!.highlightAction).toBeNull();
    expect(hintP1GenericMet!.text).toContain('集中攻击或用五行克制击碎护盾');
    assertNoPactLeak(hintP1GenericMet!.text, 'Test 8c-1 P1 generic metRealNonShieldBond 0 attempts');
    assertCleanPlayerCopy(
      `${hintP1GenericMet!.stepTag} ${hintP1GenericMet!.text}`,
      'Test 8c-1 P1 generic met 0 attempts',
    );
    generatedCopies.push({
      label: 'Test 8c-1',
      text: `${hintP1GenericMet!.stepTag} ${hintP1GenericMet!.text}`,
    });

    // 8c-2: shield_broken Boss + no strippers + attemptsRemaining=0
    const p1GenericSb = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'seal_edict',
      floor: 3,
      phase: 2,
      maxPhases: 2,
      bossHp: 120,
      bossMaxHp: 180,
      bossShield: 24,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    const hintP1GenericSb = resolveBossBattleTacticalHint(
      p1GenericSb.state,
      p1GenericSb.vm,
      CONTENT_PACK,
    );
    expect(hintP1GenericSb).not.toBeNull();
    expect(hintP1GenericSb!.text).toContain('集中攻击或用五行克制击碎护盾');
    assertNoPactLeak(hintP1GenericSb!.text, 'Test 8c-2 P1 generic shield_broken 0 attempts');

    // 8c-3: unmetNonShieldGuidance + no strippers + bindingView=null while state pactAttempts >= maxPactAttempts
    const p1GenericUnmetNullBinding = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'corrode_abyss',
      floor: 3,
      phase: 1,
      maxPhases: 2,
      bossHp: 150,
      bossMaxHp: 200,
      bossShield: 24,
      bossWeakness: 0,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    const vmNullBinding: UiViewModel = {
      ...p1GenericUnmetNullBinding.vm,
      battle: p1GenericUnmetNullBinding.vm.battle
        ? { ...p1GenericUnmetNullBinding.vm.battle, binding: null }
        : null,
    };
    const hintP1GenericNullBinding = resolveBossBattleTacticalHint(
      p1GenericUnmetNullBinding.state,
      vmNullBinding,
      CONTENT_PACK,
    );
    expect(hintP1GenericNullBinding).not.toBeNull();
    expect(hintP1GenericNullBinding!.text).toContain('集中攻击或用五行克制击碎护盾');
    assertNoPactLeak(
      hintP1GenericNullBinding!.text,
      'Test 8c-3 P1 generic null binding pactAttempts>=maxPactAttempts',
    );
  });

  it('Test 9: all generated Boss coach strings contain 0 forbidden terms and 0 English stat abbreviations', () => {
    // Also exercise generic fallback when out of pact attempts and no strippers exist, plus f3_abyss non-shield unmet condition
    const genericNoAttempts = buildReShieldedBossFixture({
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 36,
      bossShieldBroken: true,
      pactAttempts: 2,
      maxPactAttempts: 2,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    const hintGeneric = resolveBossBattleTacticalHint(
      genericNoAttempts.state,
      genericNoAttempts.vm,
      CONTENT_PACK,
    );
    expect(hintGeneric).not.toBeNull();
    expect(hintGeneric!.mode).toBe('battle_attack');
    expect(hintGeneric!.stepTag).toBe('镇守破盾');
    expect(hintGeneric!.highlightAction).toBeNull();
    expect(hintGeneric!.text).toContain('36');
    generatedCopies.push({
      label: 'Test 9 generic no attempts',
      text: `${hintGeneric!.stepTag} ${hintGeneric!.text}`,
    });

    const f3AbyssUnmet = buildReShieldedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'corrode_abyss',
      floor: 3,
      phase: 2,
      maxPhases: 2,
      bossHp: 80,
      bossMaxHp: 200,
      bossShield: 84,
      bossWeakness: 1,
      bossShieldBroken: true,
      escortAlive: false,
      partySpecs: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      selectedTargetIndex: 0,
    });
    const hintAbyssUnmet = resolveBossBattleTacticalHint(
      f3AbyssUnmet.state,
      f3AbyssUnmet.vm,
      CONTENT_PACK,
    );
    expect(hintAbyssUnmet).not.toBeNull();
    expect(hintAbyssUnmet!.text).toContain('84');
    expect(hintAbyssUnmet!.text).toContain('虚弱');
    generatedCopies.push({
      label: 'Test 9 f3_abyss unmet',
      text: `${hintAbyssUnmet!.stepTag} ${hintAbyssUnmet!.text}`,
    });

    expect(generatedCopies.length).toBeGreaterThanOrEqual(20);
    for (const entry of generatedCopies) {
      assertCleanPlayerCopy(entry.text, entry.label);
    }
  });
});
