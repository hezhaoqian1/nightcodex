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
    { speciesId: 'corrode_rust' },
    { speciesId: 'echo_eave' },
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

interface BossOffTargetFixtureOptions {
  readonly archetypeId: BossArchetypeId;
  readonly bossSpeciesId: string;
  readonly floor?: number;
  readonly phase?: 1 | 2 | 3;
  readonly maxPhases?: 2 | 3;
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossShield?: number;
  readonly bossWeakness?: number;
  readonly bossShieldBroken?: boolean;
  readonly escortSpeciesId?: string;
  readonly bossAtSecondSlot?: boolean;
  readonly pactTargetIsEscort?: boolean;
  readonly selectedTargetIndex?: number;
  readonly pactAttempts?: number;
  readonly maxPactAttempts?: number;
  readonly partySpecs?: readonly StarterCreatureSpec[];
  readonly modifyMembers?: (members: readonly CreatureInstance[]) => readonly CreatureInstance[];
}

function buildBossOffTargetFixture(opts: BossOffTargetFixtureOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
  readonly bossUid: string;
  readonly escortUid: string;
} {
  const partySpecs = opts.partySpecs ?? [
    { speciesId: 'corrode_rust' },
    { speciesId: 'echo_eave' },
    { speciesId: 'ember_candle' },
  ];
  const base = enterFirstBattle(18003, partySpecs, CONTENT_PACK);
  const baseBattle = base.battle!;

  const bossSpecies = CONTENT_PACK.species.find((s) => s.id === opts.bossSpeciesId);
  if (!bossSpecies) throw new Error(`Unknown boss species: ${opts.bossSpeciesId}`);

  const maxPhases = opts.maxPhases ?? (opts.archetypeId.startsWith('f5_') ? 3 : 2);
  const phase = opts.phase ?? maxPhases;
  const bossMaxHp = opts.bossMaxHp ?? 200;
  const bossHp = opts.bossHp ?? 80;
  const bossShield = opts.bossShield ?? 24;
  const bossShieldBroken = opts.bossShieldBroken ?? false;
  const bossUid = 'boss_r18_0';
  const escortUid = 'escort_r18_1';

  const boss = makeCreature(opts.bossSpeciesId, bossUid, 'front', {
    hp: bossHp,
    maxHp: bossMaxHp,
    shield: bossShield,
    weakness: opts.bossWeakness ?? 0,
    atk: 26,
    def: 14,
    spd: 10,
  });

  const escort = makeCreature(opts.escortSpeciesId ?? 'corrode_moss', escortUid, 'back', {
    hp: 90,
    maxHp: 90,
    shield: 10,
    atk: 14,
    def: 12,
    spd: 9,
  });

  const enemies = opts.bossAtSecondSlot ? [escort, boss] : [boss, escort];
  const bondCondition = bossSpecies.bondCondition ?? { kind: 'shield_broken' as const };
  const phaseLocked = phase < maxPhases;
  const bossConditionMet =
    !phaseLocked &&
    (bondCondition.kind === 'none'
      ? true
      : bondCondition.kind === 'hp_below_pct'
        ? bossHp * 100 < bossMaxHp * (bondCondition.value ?? 50)
        : bondCondition.kind === 'min_weakness'
          ? boss.weakness >= (bondCondition.value ?? 2)
          : bossShieldBroken);

  const pactTargetUid = opts.pactTargetIsEscort ? escortUid : bossUid;
  const rawMembers = base.party.members.map((m, idx) => ({
    ...m,
    hp: m.maxHp,
    charge: 2,
    row: idx === 0 ? ('front' as const) : ('back' as const),
  }));
  const members = opts.modifyMembers ? opts.modifyMembers(rawMembers) : rawMembers;

  const battle: BattleState = {
    ...baseBattle,
    turn: 5,
    isBoss: true,
    encounterId: `enc_${opts.archetypeId}`,
    enemies,
    enemyIntents: [],
    enemyShieldBroken: bossShieldBroken,
    brokenEnemyUids: bossShieldBroken ? [bossUid] : [],
    pactTargetUid,
    pactAttempts: opts.pactAttempts ?? 0,
    maxPactAttempts: opts.maxPactAttempts ?? 2,
    pactFactors: {
      ...baseBattle.pactFactors,
      weakness: opts.pactTargetIsEscort ? escort.weakness : boss.weakness,
      chanceBp: 5500,
      bondCondition: opts.pactTargetIsEscort ? null : bondCondition,
      conditionMet: opts.pactTargetIsEscort ? true : bossConditionMet,
    },
    bossState: {
      archetypeId: opts.archetypeId,
      bossUid,
      phase,
      maxPhases,
      phaseThresholdsBp: maxPhases === 3 ? [6500, 3000] : [5000],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge: null,
    },
  };

  const state: RunState = {
    ...base,
    floor: opts.floor ?? (maxPhases === 3 ? 5 : 3),
    party: {
      ...base.party,
      activeIndex: 0,
      members,
    },
    battle,
  };

  const defaultSelectedTarget = opts.bossAtSecondSlot ? 0 : 1;
  const vm = projectRunStateToViewModel(state, {
    content: CONTENT_PACK,
    selectedTargetIndex: opts.selectedTargetIndex ?? defaultSelectedTarget,
  });

  return { state, vm, bossUid, escortUid };
}

function stubNullBossBadge(vm: UiViewModel, bossUid: string): UiViewModel {
  return {
    ...vm,
    battle: vm.battle
      ? {
          ...vm.battle,
          foes: vm.battle.foes.map((f) =>
            f.instanceId === bossUid
              ? { ...f, bondStatusBadge: null as unknown as undefined }
              : f,
          ),
        }
      : null,
  };
}

describe('R18 #3 [P1] + @mon-core [R101-1][P2]: Priority 1 off-target non-shield boss pact truth & null bondStatusBadge guard', () => {
  const generatedCopies: Array<{ readonly label: string; readonly stepTag: string; readonly text: string }> = [];

  describe('1. R18 #3 [P1]: Final-phase non-shield-bond Boss with unbroken shield & condition MET while targeting escort', () => {
    it('1a (active single-target strip): f3_kiln (hp < 50% met) off-target guides [Tab] -> [P] with highlightAction=null and never falsely claims shield-break before pact', () => {
      const { state, vm } = buildBossOffTargetFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        phase: 2,
        maxPhases: 2,
        bossHp: 80, // 40% < 50% -> MET
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false,
        partySpecs: [
          { speciesId: 'corrode_rust' }, // [J] 锈牙裂甲 single-target strip_shield
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        selectedTargetIndex: 1,
      });

      expect(vm.battle?.binding?.targetInstanceId).toBe('escort_r18_1');
      const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK);
      expect(hint).not.toBeNull();
      expect(hint!.mode).toBe('battle_attack');
      expect(hint!.stepTag).toBe('镇守破盾');
      expect(hint!.highlightAction).toBeNull();
      expect(hint!.text).toContain('结契条件已达成');
      expect(hint!.text).toContain('先按 [Tab] 切回镇守');
      expect(hint!.text).toContain('[P]');
      expect(hint!.text).toContain('锈牙裂甲');
      expect(hint!.text).not.toContain('击碎护盾后再推进结契');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, '1a f3_kiln single-target strip off-target');
      generatedCopies.push({ label: '1a', stepTag: hint!.stepTag, text: hint!.text });
    });

    it('1b (active AoE strip): f3_abyss (weakness >= 3 met) off-target guides [Tab] -> [P] and direct AoE strip without contradicting pact rules', () => {
      const { state, vm } = buildBossOffTargetFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        phase: 2,
        maxPhases: 2,
        bossHp: 110,
        bossMaxHp: 200,
        bossShield: 28,
        bossWeakness: 3, // >= 3 -> MET
        bossShieldBroken: false,
        partySpecs: [
          { speciesId: 'echo_tide' }, // [J] 暗汐低鸣 AoE strip_shield
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        selectedTargetIndex: 1,
      });

      expect(vm.battle?.binding?.targetInstanceId).toBe('escort_r18_1');
      const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK);
      expect(hint).not.toBeNull();
      expect(hint!.mode).toBe('battle_attack');
      expect(hint!.stepTag).toBe('镇守破盾');
      expect(hint!.highlightAction).toBe('skill0');
      expect(hint!.text).toContain('结契条件已达成');
      expect(hint!.text).toContain('先按 [Tab] 切回镇守');
      expect(hint!.text).toContain('[P]');
      expect(hint!.text).toContain('暗汐低鸣');
      expect(hint!.text).not.toContain('击碎护盾后再推进结契');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, '1b f3_abyss AoE strip off-target');
      generatedCopies.push({ label: '1b', stepTag: hint!.stepTag, text: hint!.text });
    });

    it('1c (bench strip): f3_fume (weakness >= 2 met) off-target guides [Tab] -> [P] alongside safe bench strip with highlightAction=null', () => {
      const { state, vm } = buildBossOffTargetFixture({
        archetypeId: 'f3_fume',
        bossSpeciesId: 'corrode_fume',
        phase: 2,
        maxPhases: 2,
        bossHp: 110,
        bossMaxHp: 200,
        bossShield: 22,
        bossWeakness: 2, // >= 2 -> MET
        bossShieldBroken: false,
        pactTargetIsEscort: true,
        partySpecs: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_thorn' }, // bench [2] 棘藤穿甲 strip_shield
          { speciesId: 'ember_candle' },
        ],
        modifyMembers: (members) =>
          members.map((m, idx) =>
            idx === 1 ? { ...m, hp: 120, maxHp: 120, shield: 12 } : m,
          ),
        selectedTargetIndex: 1,
      });

      expect(vm.battle?.binding?.targetInstanceId).toBe('escort_r18_1');
      const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK);
      expect(hint).not.toBeNull();
      expect(hint!.mode).toBe('battle_attack');
      expect(hint!.stepTag).toBe('镇守破盾');
      expect(hint!.highlightAction).toBeNull();
      expect(hint!.text).toContain('结契条件已达成');
      expect(hint!.text).toContain('先按 [Tab] 切回镇守');
      expect(hint!.text).toContain('[P]');
      expect(hint!.text).toContain('[2]');
      expect(hint!.text).toContain('棘藤穿甲');
      expect(hint!.text).not.toContain('击碎护盾后再推进结契');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, '1c f3_fume bench strip off-target');
      generatedCopies.push({ label: '1c', stepTag: hint!.stepTag, text: hint!.text });
    });

    it('1d (generic no-strip fallback): f5_warden_brazier (hp < 50% met, pactTargetUid=escort) off-target guides [Tab] -> [P] with highlightAction=null', () => {
      const { state, vm } = buildBossOffTargetFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        floor: 5,
        phase: 3,
        maxPhases: 3,
        bossHp: 70, // 35% < 50% -> MET
        bossMaxHp: 200,
        bossShield: 30,
        bossShieldBroken: false,
        pactTargetIsEscort: true,
        partySpecs: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        selectedTargetIndex: 1,
      });

      expect(vm.battle?.binding?.targetInstanceId).toBe('escort_r18_1');
      const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK);
      expect(hint).not.toBeNull();
      expect(hint!.mode).toBe('battle_attack');
      expect(hint!.stepTag).toBe('镇守破盾');
      expect(hint!.highlightAction).toBeNull();
      expect(hint!.text).toContain('结契条件已达成');
      expect(hint!.text).toContain('先按 [Tab] 切回镇守');
      expect(hint!.text).toContain('[P]');
      expect(hint!.text).not.toContain('击碎护盾后再推进结契');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, '1d f5_warden_brazier fallback off-target');
      generatedCopies.push({ label: '1d', stepTag: hint!.stepTag, text: hint!.text });
    });
  });

  describe('2. R18 #3 negative guards & non-first bossUid unmet guidance', () => {
    it('2a (phase-locked guard): Phase 1/2 f3_kiln (hp < 50%) & f3_abyss (weakness >= 3) off-target MUST NOT show [P] and MUST surface 终阶 lock', () => {
      const kilnLocked = buildBossOffTargetFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        phase: 1,
        maxPhases: 2,
        bossHp: 80, // 40% < 50%, but Phase 1/2 locked!
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false,
        pactTargetIsEscort: true,
        partySpecs: [
          { speciesId: 'corrode_rust' },
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        selectedTargetIndex: 1,
      });
      const hintKiln = resolveBossBattleTacticalHint(kilnLocked.state, kilnLocked.vm, CONTENT_PACK);
      expect(hintKiln).not.toBeNull();
      expect(hintKiln!.highlightAction).toBeNull();
      expect(hintKiln!.text).not.toContain('[P]');
      expect(hintKiln!.text).not.toContain('结契条件已达成');
      expect(hintKiln!.text).toContain('终阶');
      assertCleanCoachCopy(hintKiln!.stepTag, hintKiln!.text, '2a f3_kiln phase-locked off-target');
      generatedCopies.push({ label: '2a-kiln', stepTag: hintKiln!.stepTag, text: hintKiln!.text });

      const abyssLocked = buildBossOffTargetFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        phase: 1,
        maxPhases: 2,
        bossHp: 140,
        bossMaxHp: 200,
        bossShield: 24,
        bossWeakness: 3, // met weakness, still Phase 1/2 locked!
        bossShieldBroken: false,
        pactTargetIsEscort: false,
        partySpecs: [
          { speciesId: 'echo_tide' },
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        selectedTargetIndex: 1,
      });
      const hintAbyss = resolveBossBattleTacticalHint(abyssLocked.state, abyssLocked.vm, CONTENT_PACK);
      expect(hintAbyss).not.toBeNull();
      expect(hintAbyss!.text).not.toContain('[P]');
      expect(hintAbyss!.text).not.toContain('结契条件已达成');
      expect(hintAbyss!.text).toContain('终阶');
      assertCleanCoachCopy(hintAbyss!.stepTag, hintAbyss!.text, '2a f3_abyss phase-locked off-target');
      generatedCopies.push({ label: '2a-abyss', stepTag: hintAbyss!.stepTag, text: hintAbyss!.text });
    });

    it('2b (attemptsRemaining === 0 guard): Final-phase f3_kiln (hp < 50% met) with 0/2 attempts suppresses [P] and 结契 across all 4 Priority 1 branches', () => {
      const variants = [
        {
          label: '2b-single',
          partySpecs: [
            { speciesId: 'corrode_rust' },
            { speciesId: 'echo_eave' },
            { speciesId: 'ember_candle' },
          ],
        },
        {
          label: '2b-aoe',
          partySpecs: [
            { speciesId: 'echo_tide' },
            { speciesId: 'echo_eave' },
            { speciesId: 'ember_candle' },
          ],
        },
        {
          label: '2b-bench',
          partySpecs: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_thorn' },
            { speciesId: 'ember_candle' },
          ],
        },
        {
          label: '2b-fallback',
          partySpecs: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
        },
      ] as const;

      for (const variant of variants) {
        const fixture = buildBossOffTargetFixture({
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
          partySpecs: variant.partySpecs,
          modifyMembers: (members) =>
            members.map((m, idx) =>
              idx === 1 ? { ...m, hp: 120, maxHp: 120, shield: 12 } : m,
            ),
          selectedTargetIndex: 1,
        });
        expect(fixture.vm.battle?.binding?.attemptsRemaining).toBe(0);
        const hint = resolveBossBattleTacticalHint(fixture.state, fixture.vm, CONTENT_PACK);
        expect(hint, variant.label).not.toBeNull();
        assertNoPactLeak(hint!.text, variant.label);
        assertCleanCoachCopy(hint!.stepTag, hint!.text, variant.label);
        generatedCopies.push({ label: variant.label, stepTag: hint!.stepTag, text: hint!.text });
      }
    });

    it('2c (non-first bossUid unmet guidance): enemies=[escort, boss] with pactTargetUid=escort surfaces real unmet bond guidance instead of dropping it', () => {
      // Priority 1 Final phase: f3_abyss at enemies[1] with weakness=1 (< 3), targeting escort at enemies[0]
      const nonFirstP1 = buildBossOffTargetFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        phase: 2,
        maxPhases: 2,
        bossHp: 120,
        bossMaxHp: 200,
        bossShield: 24,
        bossWeakness: 1, // < 3 -> UNMET
        bossShieldBroken: false,
        bossAtSecondSlot: true,
        pactTargetIsEscort: true,
        partySpecs: [
          { speciesId: 'corrode_rust' },
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        selectedTargetIndex: 0,
      });

      expect(nonFirstP1.state.battle!.enemies[1]?.uid).toBe(nonFirstP1.bossUid);
      expect(nonFirstP1.state.battle!.pactTargetUid).toBe(nonFirstP1.escortUid);
      expect(nonFirstP1.vm.battle?.binding?.targetInstanceId).toBe(nonFirstP1.escortUid);

      const hintP1Unmet = resolveBossBattleTacticalHint(nonFirstP1.state, nonFirstP1.vm, CONTENT_PACK);
      expect(hintP1Unmet).not.toBeNull();
      expect(hintP1Unmet!.highlightAction).toBeNull();
      expect(hintP1Unmet!.text).toContain('若欲结契，请');
      expect(hintP1Unmet!.text).toContain('虚弱');
      expect(hintP1Unmet!.text).toContain('3 层虚弱');
      expect(hintP1Unmet!.text).not.toContain('击碎护盾后再推进结契');
      expect(hintP1Unmet!.text).not.toContain('[P]');
      assertCleanCoachCopy(hintP1Unmet!.stepTag, hintP1Unmet!.text, '2c non-first bossUid P1 unmet');
      generatedCopies.push({ label: '2c-p1', stepTag: hintP1Unmet!.stepTag, text: hintP1Unmet!.text });

      // Phase 1/2 non-first bossUid with unmet weakness -> discloses BOTH 虚弱 AND 并压入终阶!
      const nonFirstP1PhaseLocked = buildBossOffTargetFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        phase: 1,
        maxPhases: 2,
        bossHp: 160,
        bossMaxHp: 200,
        bossShield: 24,
        bossWeakness: 1, // < 3 -> UNMET + phase-locked
        bossShieldBroken: false,
        bossAtSecondSlot: true,
        pactTargetIsEscort: true,
        partySpecs: [
          { speciesId: 'corrode_rust' },
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        selectedTargetIndex: 0,
      });
      const hintPhaseLockedUnmet = resolveBossBattleTacticalHint(
        nonFirstP1PhaseLocked.state,
        nonFirstP1PhaseLocked.vm,
        CONTENT_PACK,
      );
      expect(hintPhaseLockedUnmet).not.toBeNull();
      expect(hintPhaseLockedUnmet!.text).toContain('若欲结契，请');
      expect(hintPhaseLockedUnmet!.text).toContain('虚弱');
      expect(hintPhaseLockedUnmet!.text).toContain('并压入终阶');
      expect(hintPhaseLockedUnmet!.text).not.toContain('[P]');
      assertCleanCoachCopy(
        hintPhaseLockedUnmet!.stepTag,
        hintPhaseLockedUnmet!.text,
        '2c non-first bossUid P1 phase-locked unmet',
      );
      generatedCopies.push({
        label: '2c-p1-locked',
        stepTag: hintPhaseLockedUnmet!.stepTag,
        text: hintPhaseLockedUnmet!.text,
      });

      // Priority 4 re-shielded non-first bossUid f3_kiln (hp 80% >= 50% unmet, pactTargetUid=escort)
      const nonFirstP4 = buildBossOffTargetFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        phase: 2,
        maxPhases: 2,
        bossHp: 160, // 80% >= 50% -> UNMET
        bossMaxHp: 200,
        bossShield: 36,
        bossShieldBroken: true,
        bossAtSecondSlot: true,
        pactTargetIsEscort: true,
        partySpecs: [
          { speciesId: 'corrode_rust' },
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        selectedTargetIndex: 0,
      });
      const hintP4Unmet = resolveBossBattleTacticalHint(nonFirstP4.state, nonFirstP4.vm, CONTENT_PACK);
      expect(hintP4Unmet).not.toBeNull();
      expect(hintP4Unmet!.text).toContain('若欲结契，请');
      expect(hintP4Unmet!.text).toContain('50%');
      expect(hintP4Unmet!.text).not.toContain('[P]');
      assertCleanCoachCopy(hintP4Unmet!.stepTag, hintP4Unmet!.text, '2c non-first bossUid P4 unmet');
      generatedCopies.push({ label: '2c-p4', stepTag: hintP4Unmet!.stepTag, text: hintP4Unmet!.text });
    });
  });

  describe('3. @mon-core [R101-1][P2]: bondStatusBadge: null stub crash guard + off-target shield_broken fallback', () => {
    it('3a (Priority 4 shield_broken + null badge): survives bondStatusBadge: null without TypeError and guides [Tab] -> [P]', () => {
      const fixture = buildBossOffTargetFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict', // bondCondition: shield_broken
        phase: 2,
        maxPhases: 2,
        bossHp: 100,
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: true, // Priority 4: re-condensed shield after prior break!
        pactTargetIsEscort: true,
        selectedTargetIndex: 1,
      });
      const vmNullBadge = stubNullBossBadge(fixture.vm, fixture.bossUid);
      expect(vmNullBadge.battle?.foes[0]?.bondStatusBadge).toBeNull();

      let hint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
      expect(() => {
        hint = resolveBossBattleTacticalHint(fixture.state, vmNullBadge, CONTENT_PACK);
      }).not.toThrow();
      expect(hint).not.toBeNull();
      expect(hint!.mode).toBe('battle_pact');
      expect(hint!.stepTag).toBe('镇守结契');
      expect(hint!.highlightAction).toBeNull();
      expect(hint!.text).toContain('[Tab]');
      expect(hint!.text).toContain('[P]');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, '3a P4 shield_broken null badge');
      generatedCopies.push({ label: '3a', stepTag: hint!.stepTag, text: hint!.text });
    });

    it('3b (Priority 1 shield_broken + null badge): survives bondStatusBadge: null and keeps shield_broken unmet until broken', () => {
      const fixture = buildBossOffTargetFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict', // bondCondition: shield_broken
        phase: 2,
        maxPhases: 2,
        bossHp: 100,
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false, // Priority 1: unbroken shield!
        pactTargetIsEscort: true,
        selectedTargetIndex: 1,
      });
      const vmNullBadge = stubNullBossBadge(fixture.vm, fixture.bossUid);
      expect(vmNullBadge.battle?.foes[0]?.bondStatusBadge).toBeNull();

      let hint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
      expect(() => {
        hint = resolveBossBattleTacticalHint(fixture.state, vmNullBadge, CONTENT_PACK);
      }).not.toThrow();
      expect(hint).not.toBeNull();
      expect(hint!.mode).toBe('battle_attack');
      expect(hint!.stepTag).toBe('镇守破盾');
      expect(hint!.text).not.toContain('结契条件已达成');
      expect(hint!.text).toContain('击碎护盾后解锁 [P] 结契');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, '3b P1 shield_broken null badge');
      generatedCopies.push({ label: '3b', stepTag: hint!.stepTag, text: hint!.text });
    });

    it('3c (Priority 1 non-shield met & unmet + null badge): survives bondStatusBadge: null and evaluates boss condition accurately', () => {
      // Met hp_below_pct with null badge & pactTargetUid=escort -> guides [Tab] -> [P]
      const metFixture = buildBossOffTargetFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        phase: 2,
        maxPhases: 2,
        bossHp: 60, // 30% < 50% -> MET
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false,
        pactTargetIsEscort: true,
        selectedTargetIndex: 1,
      });
      const vmMetNull = stubNullBossBadge(metFixture.vm, metFixture.bossUid);
      let hintMet: ReturnType<typeof resolveBossBattleTacticalHint> = null;
      expect(() => {
        hintMet = resolveBossBattleTacticalHint(metFixture.state, vmMetNull, CONTENT_PACK);
      }).not.toThrow();
      expect(hintMet).not.toBeNull();
      expect(hintMet!.text).toContain('结契条件已达成');
      expect(hintMet!.text).toContain('先按 [Tab] 切回镇守');
      expect(hintMet!.text).toContain('[P]');
      assertCleanCoachCopy(hintMet!.stepTag, hintMet!.text, '3c P1 hp_below_pct met null badge');
      generatedCopies.push({ label: '3c-met', stepTag: hintMet!.stepTag, text: hintMet!.text });

      // Unmet min_weakness with null badge & pactTargetUid=escort -> surfaces unmet guidance, NO [P]
      const unmetFixture = buildBossOffTargetFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        phase: 2,
        maxPhases: 2,
        bossHp: 120,
        bossMaxHp: 200,
        bossShield: 24,
        bossWeakness: 1, // < 3 -> UNMET
        bossShieldBroken: false,
        pactTargetIsEscort: true,
        selectedTargetIndex: 1,
      });
      const vmUnmetNull = stubNullBossBadge(unmetFixture.vm, unmetFixture.bossUid);
      let hintUnmet: ReturnType<typeof resolveBossBattleTacticalHint> = null;
      expect(() => {
        hintUnmet = resolveBossBattleTacticalHint(unmetFixture.state, vmUnmetNull, CONTENT_PACK);
      }).not.toThrow();
      expect(hintUnmet).not.toBeNull();
      expect(hintUnmet!.text).toContain('若欲结契，请');
      expect(hintUnmet!.text).toContain('虚弱');
      expect(hintUnmet!.text).not.toContain('结契条件已达成');
      expect(hintUnmet!.text).not.toContain('[P]');
      assertCleanCoachCopy(hintUnmet!.stepTag, hintUnmet!.text, '3c P1 min_weakness unmet null badge');
      generatedCopies.push({ label: '3c-unmet', stepTag: hintUnmet!.stepTag, text: hintUnmet!.text });
    });
  });

  describe('4. Copy cleanliness gate across all generated outputs', () => {
    it('verifies every generated copy is <= 90 chars with zero forbidden terms, slang, or English stat abbrevs', () => {
      expect(generatedCopies.length).toBeGreaterThanOrEqual(15);
      for (const entry of generatedCopies) {
        assertCleanCoachCopy(entry.stepTag, entry.text, entry.label);
      }
    });
  });
});
