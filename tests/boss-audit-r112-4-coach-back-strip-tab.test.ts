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
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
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

const BACK_ROW_STRIP_SKILL: SkillDef = {
  id: 'r112_back_row_strip',
  name: '越排裂盾',
  element: 'metal',
  trigger: 'active',
  target: 'enemy_active',
  rowTarget: 'back',
  effect: 'strip_shield',
  power: 28,
  cost: { type: 'none', amount: 0 },
  chargeGain: 1,
  effects: [
    { kind: 'strip_shield', power: 28 },
    { kind: 'damage', power: 10 },
  ],
  description: '单体越排剥 28 盾并造成 10 点金伤。',
};

const DIRECT_SINGLE_STRIP_SKILL: SkillDef = {
  id: 'r112_direct_single_strip',
  name: '碎甲直击',
  element: 'metal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'strip_shield',
  power: 28,
  cost: { type: 'none', amount: 0 },
  chargeGain: 1,
  effects: [
    { kind: 'strip_shield', power: 28 },
    { kind: 'damage', power: 10 },
  ],
  description: '单体直击剥 28 盾并造成 10 点金伤。',
};

const AOE_STRIP_SKILL: SkillDef = {
  id: 'r112_aoe_strip',
  name: '横扫裂壁',
  element: 'metal',
  trigger: 'active',
  target: 'enemy_all',
  effect: 'strip_shield',
  power: 24,
  cost: { type: 'none', amount: 0 },
  chargeGain: 1,
  effects: [
    { kind: 'strip_shield', power: 24 },
    { kind: 'damage', power: 8 },
  ],
  description: '全阵剥 24 盾并造成 8 点金伤。',
};

const CUSTOM_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [
    ...CONTENT_PACK.skills,
    BACK_ROW_STRIP_SKILL,
    DIRECT_SINGLE_STRIP_SKILL,
    AOE_STRIP_SKILL,
  ],
};

function enterFirstBattle(
  seed = 11204,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_rust' },
    { speciesId: 'echo_eave' },
  ],
  maxFloors = 5,
  content: ContentPack = CUSTOM_PACK,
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
  content: ContentPack = CUSTOM_PACK,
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
  readonly pactConditionMet?: boolean;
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
  const content = opts.content ?? CUSTOM_PACK;
  const maxFloors = opts.maxFloors ?? 5;
  const base = enterFirstBattle(
    11204,
    [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_rust' }, { speciesId: 'echo_eave' }],
    maxFloors,
    content,
  );
  const spec = getBossArchetypeSpec(opts.archetypeId);
  const bossSpecies = content.species.find((s) => s.id === opts.bossSpeciesId);
  if (!bossSpecies) throw new Error(`Unknown boss species: ${opts.bossSpeciesId}`);

  const maxPhases = opts.maxPhases ?? (spec?.maxPhases === 3 ? 3 : 2);
  const phase = opts.phase ?? maxPhases;
  const bossMaxHp = opts.bossMaxHp ?? 200;
  const bossHp = opts.bossHp ?? 150;
  const bossShield = opts.bossShield ?? 24;
  const bossShieldBroken = opts.bossShieldBroken ?? false;
  const bossUid = 'boss_r112_0';

  const boss = makeUnit(
    opts.bossSpeciesId,
    bossUid,
    'front',
    {
      element: opts.bossElement ?? bossSpecies.element,
      hp: bossHp,
      maxHp: bossMaxHp,
      shield: bossShield,
      atk: 20,
      def: 10,
      spd: 4,
    },
    content,
  );

  const adds =
    opts.adds ?? [
      makeUnit(
        'corrode_moss',
        'add_r112_1',
        'back',
        { hp: 60, maxHp: 60, shield: 12, spd: 3 },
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
          basePower: templateCharge?.basePower ?? 120,
          pierceShield: opts.charge.pierceShield ?? templateCharge?.pierceShield ?? false,
          remainingTurns: opts.charge.remainingTurns ?? 2,
          totalTurns: 2,
          interruptKinds: [...opts.charge.interruptKinds],
          backlashDamageBp: templateCharge?.backlashDamageBp ?? 800,
          backlashWeakness: templateCharge?.backlashWeakness ?? 2,
          backlashVulnerable: templateCharge?.backlashVulnerable ?? 1,
        }
      : null;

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
    pactTargetUid: bossUid,
    pactAttempts: opts.pactAttempts ?? 0,
    maxPactAttempts: opts.maxPactAttempts ?? 2,
    pactFactors: {
      ...base.battle!.pactFactors,
      weakness: boss.weakness,
      chanceBp: 5500,
      bondCondition,
      conditionMet: computedConditionMet,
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

function twoBackAdds(content: ContentPack = CUSTOM_PACK): readonly CreatureInstance[] {
  return [
    makeUnit('corrode_moss', 'add_r112_b1', 'back', { hp: 60, maxHp: 60, shield: 12, spd: 3 }, content),
    makeUnit('corrode_thorn', 'add_r112_b2', 'back', { hp: 60, maxHp: 60, shield: 12, spd: 3 }, content),
  ];
}

function withNullBinding(vm: UiViewModel): UiViewModel {
  return {
    ...vm,
    battle: vm.battle !== null ? { ...vm.battle, binding: null } : null,
  };
}

describe('[R112-4] Boss Tactical Coach P0.5 / P1 / P4 active rowTarget="back" strip_shield [Tab] guidance', () => {
  const generatedCopies: Array<{
    readonly label: string;
    readonly stepTag: string;
    readonly text: string;
  }> = [];

  const neutralBench = (): CreatureInstance =>
    makeUnit('echo_eave', 'ally_r112_bench', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['echo_chirp'],
    });

  describe('1. Priority 0.5 (charging boss wanting shield_break)', () => {
    it('1a: unlocked front boss (1 add & 2 adds, normal & pierceShield) emits single-press 先按 [Tab] 锁定镇守 with highlightAction=null, and live step() strips & interrupts', () => {
      const lead = makeUnit('corrode_rust', 'ally_p05_lead', 'front', {
        hp: 150,
        maxHp: 150,
        spd: 24,
        skillIds: ['r112_back_row_strip'],
      });

      for (const variant of [
        { label: 'P0.5 1-add normal', adds: undefined, pierceShield: false },
        { label: 'P0.5 2-adds pierce', adds: twoBackAdds(), pierceShield: true },
      ] as const) {
        const fix = buildBossFixture({
          archetypeId: 'f5_warden_brazier',
          bossSpeciesId: 'ember_brazier',
          bossElement: 'water',
          floor: 5,
          phase: 2,
          maxPhases: 3,
          bossShield: 24,
          bossShieldBroken: false,
          charge: {
            remainingTurns: 2,
            pierceShield: variant.pierceShield,
            interruptKinds: ['shield_break'],
          },
          adds: variant.adds,
          party: [lead, neutralBench()],
          selectedTargetIndex: 0,
        });

        // Unlocked on front boss (!manualTargetOnBoss): single [Tab] lock per [R105-Play-1]!
        const hintUnlocked = resolveBossBattleTacticalHint(fix.state, fix.vm, CUSTOM_PACK, false);
        expect(hintUnlocked, variant.label).not.toBeNull();
        expect(hintUnlocked!.stepTag).toBe('蓄力打断');
        expect(hintUnlocked!.highlightAction).toBeNull();
        expect(hintUnlocked!.text).toContain('先按 [Tab] 锁定镇守');
        expect(hintUnlocked!.text).not.toContain('连按 [Tab]');
        expect(hintUnlocked!.text).toContain('[J]');
        expect(hintUnlocked!.text).toContain('越排裂盾');
        assertCleanCoachCopy(hintUnlocked!.stepTag, hintUnlocked!.text, variant.label);
        generatedCopies.push({ label: variant.label, stepTag: hintUnlocked!.stepTag, text: hintUnlocked!.text });

        // Live step() verification: unlocked cast auto-snipes back add (boss shield NOT broken, no interrupt),
        // while locked targetIndex=0 hits & breaks front Boss shield and interrupts!
        const autoRes = step(fix.state, { type: 'use_skill', skillIndex: 0 }, CUSTOM_PACK);
        const autoHits = autoRes.lastEvents.filter(
          (e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> =>
            e.type === 'attack_resolved' && e.skillId === 'r112_back_row_strip',
        );
        expect(autoHits.length).toBeGreaterThan(0);
        expect(autoHits.every((e) => e.targetUid !== fix.bossUid)).toBe(true);
        expect(
          autoRes.lastEvents.some(
            (e) => e.type === 'shield_broken' && e.targetUid === fix.bossUid,
          ),
        ).toBe(false);
        expect(autoRes.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);

        const lockedRes = step(
          fix.state,
          { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
          CUSTOM_PACK,
        );
        const lockedHits = lockedRes.lastEvents.filter(
          (e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> =>
            e.type === 'attack_resolved' && e.skillId === 'r112_back_row_strip',
        );
        expect(lockedHits.length).toBeGreaterThan(0);
        expect(lockedHits.every((e) => e.targetUid === fix.bossUid)).toBe(true);
        expect(
          lockedRes.lastEvents.some(
            (e) => e.type === 'shield_broken' && e.targetUid === fix.bossUid,
          ),
        ).toBe(true);
        expect(
          lockedRes.lastEvents.some(
            (e) => e.type === 'boss_charge_interrupted' && e.reason === 'shield_break',
          ),
        ).toBe(true);
      }
    });

    it('1b: highlighted on add (multi-enemy [boss, add1, add2] & non-first [add1, boss, add2]) emits exact cyclic [Tab] retarget guidance', () => {
      const lead = makeUnit('corrode_rust', 'ally_p05_off', 'front', {
        hp: 150,
        maxHp: 150,
        spd: 24,
        skillIds: ['r112_back_row_strip'],
      });

      // [boss, add1, add2]: idx 1 -> 2 tabs (连按), idx 2 -> 1 tab (先按)
      const firstBoss = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        adds: twoBackAdds(),
        party: [lead, neutralBench()],
        selectedTargetIndex: 1,
      });
      const h2Tabs = resolveBossBattleTacticalHint(firstBoss.state, firstBoss.vm, CUSTOM_PACK, true);
      expect(h2Tabs).not.toBeNull();
      expect(h2Tabs!.stepTag).toBe('蓄力打断');
      expect(h2Tabs!.highlightAction).toBeNull();
      expect(h2Tabs!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(h2Tabs!.text).toContain('越排裂盾');
      assertCleanCoachCopy(h2Tabs!.stepTag, h2Tabs!.text, 'P0.5 add1 2-tab');
      generatedCopies.push({ label: 'p05-add1-2tab', stepTag: h2Tabs!.stepTag, text: h2Tabs!.text });

      const vmAdd2 = projectRunStateToViewModel(firstBoss.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 2,
      });
      const h1Tab = resolveBossBattleTacticalHint(firstBoss.state, vmAdd2, CUSTOM_PACK, true);
      expect(h1Tab).not.toBeNull();
      expect(h1Tab!.highlightAction).toBeNull();
      expect(h1Tab!.text).toContain('先按 [Tab] 切回镇守');
      expect(h1Tab!.text).not.toContain('连按 [Tab]');
      expect(h1Tab!.text).toContain('越排裂盾');
      assertCleanCoachCopy(h1Tab!.stepTag, h1Tab!.text, 'P0.5 add2 1-tab');

      // Non-first bossUid [add1, boss, add2]: idx 0 -> 1 tab, idx 2 -> 2 tabs, idx 1 unlocked -> single lock
      const nonFirst = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        adds: twoBackAdds(),
        bossPosition: 1,
        party: [lead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const hNf1 = resolveBossBattleTacticalHint(nonFirst.state, nonFirst.vm, CUSTOM_PACK, true);
      expect(hNf1!.text).toContain('先按 [Tab] 切回镇守');
      expect(hNf1!.text).not.toContain('连按 [Tab]');
      expect(hNf1!.text).toContain('越排裂盾');

      const vmNf2 = projectRunStateToViewModel(nonFirst.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 2,
      });
      const hNf2 = resolveBossBattleTacticalHint(nonFirst.state, vmNf2, CUSTOM_PACK, true);
      expect(hNf2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(hNf2!.text).toContain('越排裂盾');

      const vmNfBoss = projectRunStateToViewModel(nonFirst.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 1,
      });
      const hNfLock = resolveBossBattleTacticalHint(nonFirst.state, vmNfBoss, CUSTOM_PACK, false);
      expect(hNfLock!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hNfLock!.text).not.toContain('连按 [Tab]');
      expect(hNfLock!.text).toContain('越排裂盾');

      // Live step() against non-first bossUid at targetIndex=1 strips & interrupts!
      const nfRes = step(
        nonFirst.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CUSTOM_PACK,
      );
      expect(
        nfRes.lastEvents.some(
          (e) => e.type === 'shield_broken' && e.targetUid === nonFirst.bossUid,
        ),
      ).toBe(true);
      expect(
        nfRes.lastEvents.some(
          (e) => e.type === 'boss_charge_interrupted' && e.reason === 'shield_break',
        ),
      ).toBe(true);
    });

    it('1c: prefers direct strip over back-row strip, highlights directly when manualTargetOnBoss=true, and fails closed when bindingView is null or skill is on cooldown', () => {
      const bothLead = makeUnit('corrode_rust', 'ally_p05_both', 'front', {
        hp: 150,
        maxHp: 150,
        skillIds: ['r112_back_row_strip', 'r112_direct_single_strip'],
      });
      const bothFix = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [bothLead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const hDirect = resolveBossBattleTacticalHint(bothFix.state, bothFix.vm, CUSTOM_PACK, false);
      expect(hDirect!.highlightAction).toBe('skill1');
      expect(hDirect!.text).toContain('碎甲直击');
      expect(hDirect!.text).not.toContain('[Tab]');

      // AoE strip beats back-row strip when targeting add (zero [Tab] needed)
      const aoeAndBackLead = makeUnit('corrode_rust', 'ally_p05_aoe', 'front', {
        hp: 150,
        maxHp: 150,
        skillIds: ['r112_back_row_strip', 'r112_aoe_strip'],
      });
      const aoeFix = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [aoeAndBackLead, neutralBench()],
        selectedTargetIndex: 1,
      });
      const hAoe = resolveBossBattleTacticalHint(aoeFix.state, aoeFix.vm, CUSTOM_PACK, true);
      expect(hAoe!.highlightAction).toBe('skill1');
      expect(hAoe!.text).toContain('横扫裂壁');
      expect(hAoe!.text).not.toContain('[Tab]');

      // Manual lock on boss -> direct highlight, no [Tab]
      const onlyBackLead = makeUnit('corrode_rust', 'ally_p05_onlyback', 'front', {
        hp: 150,
        maxHp: 150,
        skillIds: ['r112_back_row_strip'],
      });
      const onlyBackFix = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [onlyBackLead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const hLocked = resolveBossBattleTacticalHint(
        onlyBackFix.state,
        onlyBackFix.vm,
        CUSTOM_PACK,
        true,
      );
      expect(hLocked!.highlightAction).toBe('skill0');
      expect(hLocked!.text).toContain('越排裂盾');
      expect(hLocked!.text).not.toContain('[Tab]');

      // bindingView === null -> fail-closed (never recommends back-row strip)
      const hNull = resolveBossBattleTacticalHint(
        onlyBackFix.state,
        withNullBinding(onlyBackFix.vm),
        CUSTOM_PACK,
        false,
      );
      expect(hNull!.text).not.toContain('越排裂盾');

      // Cooldown guard -> never recommends uncastable back-row strip
      const cdFix = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        bossElement: 'water',
        bossShield: 24,
        charge: { remainingTurns: 2, interruptKinds: ['shield_break'] },
        party: [onlyBackLead, neutralBench()],
        skillCooldowns: { 'ally_p05_onlyback:r112_back_row_strip': 2 },
        selectedTargetIndex: 0,
      });
      const hCd = resolveBossBattleTacticalHint(cdFix.state, cdFix.vm, CUSTOM_PACK, false);
      expect(hCd!.text).not.toContain('越排裂盾');
    });
  });

  describe('2. Priority 1 (intact boss shield, not charging)', () => {
    it('2a: unlocked front boss (1 add & 2 adds) emits single-press 先按 [Tab] 锁定镇守 across all bond/phase/pact-attempt sub-cases and live step() strips shield', () => {
      const lead = makeUnit('corrode_rust', 'ally_p1_lead', 'front', {
        hp: 150,
        maxHp: 150,
        spd: 24,
        skillIds: ['r112_back_row_strip'],
      });
      // Bench ally with direct strip skill verifies active 0-turn [Tab] strip beats 1-turn bench switch
      const stripBench = makeUnit('corrode_rust', 'ally_p1_stripbench', 'back', {
        hp: 150,
        maxHp: 150,
        skillIds: ['r112_direct_single_strip'],
      });

      const subCases = [
        {
          label: 'P1 shield_broken final phase (2 adds)',
          bossSpeciesId: 'seal_edict',
          archetypeId: 'f3_abyss' as const,
          phase: 2 as const,
          maxPhases: 2 as const,
          adds: twoBackAdds(),
          expectContain: '解锁 [P] 结契',
          noPact: false,
        },
        {
          label: 'P1 shield_broken phase-locked (1/3)',
          bossSpeciesId: 'seal_edict',
          archetypeId: 'f5_warden_brazier' as const,
          phase: 1 as const,
          maxPhases: 3 as const,
          adds: twoBackAdds(),
          expectContain: '后方可结契',
          noPact: false,
        },
        {
          label: 'P1 no pact attempts remaining',
          bossSpeciesId: 'seal_edict',
          archetypeId: 'f3_abyss' as const,
          phase: 2 as const,
          maxPhases: 2 as const,
          pactAttempts: 2,
          maxPactAttempts: 2,
          expectContain: '集中攻破',
          noPact: true,
        },
        {
          label: 'P1 unmet non-shield bond (hp_below_pct + phase-locked)',
          bossSpeciesId: 'ember_brazier',
          archetypeId: 'f5_warden_brazier' as const,
          phase: 1 as const,
          maxPhases: 3 as const,
          bossHp: 180,
          bossMaxHp: 200,
          adds: twoBackAdds(),
          expectContain: '若欲结契',
          noPact: false,
        },
        {
          label: 'P1 met real non-shield bond (direct [P] OR [Tab] strip)',
          bossSpeciesId: 'ember_brazier',
          archetypeId: 'f5_warden_brazier' as const,
          phase: 3 as const,
          maxPhases: 3 as const,
          bossHp: 40,
          bossMaxHp: 200,
          pactConditionMet: true,
          adds: twoBackAdds(),
          expectContain: '可直接按 [P] 尝试结契',
          noPact: false,
        },
      ] as const;

      for (const sc of subCases) {
        const fix = buildBossFixture({
          archetypeId: sc.archetypeId,
          bossSpeciesId: sc.bossSpeciesId,
          phase: sc.phase,
          maxPhases: sc.maxPhases,
          bossHp: 'bossHp' in sc ? sc.bossHp : 150,
          bossMaxHp: 'bossMaxHp' in sc ? sc.bossMaxHp : 200,
          bossShield: 24,
          bossShieldBroken: false,
          charge: null,
          adds: 'adds' in sc ? sc.adds : undefined,
          pactConditionMet: 'pactConditionMet' in sc ? sc.pactConditionMet : undefined,
          pactAttempts: 'pactAttempts' in sc ? sc.pactAttempts : 0,
          maxPactAttempts: 'maxPactAttempts' in sc ? sc.maxPactAttempts : 2,
          party: [lead, stripBench],
          selectedTargetIndex: 0,
        });

        const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, CUSTOM_PACK, false);
        expect(hint, sc.label).not.toBeNull();
        expect(hint!.stepTag).toBe('镇守破盾');
        expect(hint!.highlightAction).toBeNull();
        expect(hint!.text).toContain('先按 [Tab] 锁定镇守');
        expect(hint!.text).not.toContain('连按 [Tab]');
        expect(hint!.text).toContain('[J]');
        expect(hint!.text).toContain('越排裂盾');
        expect(hint!.text).toContain(sc.expectContain);
        if (sc.noPact) {
          assertNoPactLeak(hint!.text, sc.label);
        }
        assertCleanCoachCopy(hint!.stepTag, hint!.text, sc.label);
        generatedCopies.push({ label: sc.label, stepTag: hint!.stepTag, text: hint!.text });
      }

      // Live step() verification on P1 fixture
      const liveFix = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        bossShield: 24,
        bossShieldBroken: false,
        charge: null,
        party: [lead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const autoRes = step(liveFix.state, { type: 'use_skill', skillIndex: 0 }, CUSTOM_PACK);
      expect(autoRes.battle?.enemies[0]?.shield).toBe(24);
      const lockedRes = step(
        liveFix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CUSTOM_PACK,
      );
      expect(lockedRes.battle?.enemies[0]?.shield).toBe(0);
      expect(lockedRes.battle?.brokenEnemyUids).toContain(liveFix.bossUid);
    });

    it('2b: highlighted on add ([boss, add1, add2] & non-first [add1, boss, add2]) emits cyclic [Tab] retarget guidance & respects direct preference / bindingView===null', () => {
      const lead = makeUnit('corrode_rust', 'ally_p1_off', 'front', {
        hp: 150,
        maxHp: 150,
        skillIds: ['r112_back_row_strip'],
      });

      const fix = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'seal_edict',
        phase: 2,
        maxPhases: 3,
        bossShield: 24,
        bossShieldBroken: false,
        charge: null,
        adds: twoBackAdds(),
        party: [lead, neutralBench()],
        selectedTargetIndex: 1,
      });
      const h2Tabs = resolveBossBattleTacticalHint(fix.state, fix.vm, CUSTOM_PACK, true);
      expect(h2Tabs!.stepTag).toBe('镇守破盾');
      expect(h2Tabs!.highlightAction).toBeNull();
      expect(h2Tabs!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(h2Tabs!.text).toContain('越排裂盾');
      assertCleanCoachCopy(h2Tabs!.stepTag, h2Tabs!.text, 'P1 add1 2-tab');
      generatedCopies.push({ label: 'p1-add1-2tab', stepTag: h2Tabs!.stepTag, text: h2Tabs!.text });

      const vmAdd2 = projectRunStateToViewModel(fix.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 2,
      });
      const h1Tab = resolveBossBattleTacticalHint(fix.state, vmAdd2, CUSTOM_PACK, true);
      expect(h1Tab!.highlightAction).toBeNull();
      expect(h1Tab!.text).toContain('先按 [Tab] 切回镇守');
      expect(h1Tab!.text).not.toContain('连按 [Tab]');
      expect(h1Tab!.text).toContain('越排裂盾');
      assertCleanCoachCopy(h1Tab!.stepTag, h1Tab!.text, 'P1 add2 1-tab');

      // Non-first bossUid [add1, boss, add2] for Priority 1 (1 tab from add1, 2 tabs from add2, single lock on boss)
      const nfP1 = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        phase: 3,
        maxPhases: 3,
        bossHp: 40,
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: false,
        pactConditionMet: true,
        charge: null,
        adds: twoBackAdds(),
        bossPosition: 1,
        party: [lead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const hNf1 = resolveBossBattleTacticalHint(nfP1.state, nfP1.vm, CUSTOM_PACK, true);
      expect(hNf1!.text).toContain('先按 [Tab] 切回镇守');
      expect(hNf1!.text).not.toContain('连按 [Tab]');
      expect(hNf1!.text).toContain('越排裂盾');
      expect(hNf1!.text).toContain('按 [P] 尝试结契');
      assertCleanCoachCopy(hNf1!.stepTag, hNf1!.text, 'P1 non-first add1 met-bond 1-tab');

      const vmNfAdd2 = projectRunStateToViewModel(nfP1.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 2,
      });
      const hNf2 = resolveBossBattleTacticalHint(nfP1.state, vmNfAdd2, CUSTOM_PACK, true);
      expect(hNf2!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(hNf2!.text).toContain('越排裂盾');
      assertCleanCoachCopy(hNf2!.stepTag, hNf2!.text, 'P1 non-first add2 met-bond 2-tab');
      generatedCopies.push({ label: 'p1-nf-add2-metbond', stepTag: hNf2!.stepTag, text: hNf2!.text });

      // Back-row strip in [K] slot (index 1) preserves keyHint [K]
      const slotKLead = makeUnit('corrode_rust', 'ally_p1_slotk', 'front', {
        hp: 150,
        maxHp: 150,
        skillIds: ['basic_strike', 'r112_back_row_strip'],
      });
      const slotKFix = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        bossShield: 24,
        bossShieldBroken: false,
        charge: null,
        party: [slotKLead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const hSlotKUnlocked = resolveBossBattleTacticalHint(
        slotKFix.state,
        slotKFix.vm,
        CUSTOM_PACK,
        false,
      );
      expect(hSlotKUnlocked!.highlightAction).toBeNull();
      expect(hSlotKUnlocked!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hSlotKUnlocked!.text).toContain('[K]');
      expect(hSlotKUnlocked!.text).toContain('越排裂盾');
      const hSlotKLocked = resolveBossBattleTacticalHint(
        slotKFix.state,
        slotKFix.vm,
        CUSTOM_PACK,
        true,
      );
      expect(hSlotKLocked!.highlightAction).toBe('skill1');
      expect(hSlotKLocked!.text).not.toContain('[Tab]');

      // Direct strip strictly preferred over back-row strip
      const bothLead = makeUnit('corrode_rust', 'ally_p1_both', 'front', {
        hp: 150,
        maxHp: 150,
        skillIds: ['r112_back_row_strip', 'r112_direct_single_strip'],
      });
      const bothFix = buildBossFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'seal_edict',
        bossShield: 24,
        bossShieldBroken: false,
        charge: null,
        party: [bothLead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const hDirect = resolveBossBattleTacticalHint(bothFix.state, bothFix.vm, CUSTOM_PACK, false);
      expect(hDirect!.highlightAction).toBe('skill1');
      expect(hDirect!.text).toContain('碎甲直击');
      expect(hDirect!.text).not.toContain('[Tab]');

      // bindingView === null fail-closed
      const hNull = resolveBossBattleTacticalHint(
        fix.state,
        withNullBinding(fix.vm),
        CUSTOM_PACK,
        false,
      );
      expect(hNull!.text).not.toContain('越排裂盾');
    });
  });

  describe('3. Priority 4 (re-condensed boss shield after prior break, not charging)', () => {
    it('3a: unlocked front boss (1 add & 2 adds, standard / unmet bond / no pact attempts) emits single-press 先按 [Tab] 锁定镇守 and live step() strips shield', () => {
      const lead = makeUnit('corrode_rust', 'ally_p4_lead', 'front', {
        hp: 150,
        maxHp: 150,
        spd: 24,
        skillIds: ['r112_back_row_strip'],
      });

      const variants = [
        {
          label: 'P4 standard re-condensed shield (phase-locked)',
          bossSpeciesId: 'seal_edict',
          archetypeId: 'f5_warden_brazier' as const,
          phase: 1 as const,
          maxPhases: 3 as const,
          pactAttempts: 0,
          maxPactAttempts: 2,
          expectContain: '再次剥盾裂甲',
          noPact: false,
        },
        {
          label: 'P4 unmet non-shield bond (hp_below_pct + phase-locked)',
          bossSpeciesId: 'ember_brazier',
          archetypeId: 'f5_warden_brazier' as const,
          phase: 2 as const,
          maxPhases: 3 as const,
          bossHp: 180,
          bossMaxHp: 200,
          pactAttempts: 0,
          maxPactAttempts: 2,
          expectContain: '若欲结契',
          noPact: false,
        },
        {
          label: 'P4 no pact attempts remaining',
          bossSpeciesId: 'ember_brazier',
          archetypeId: 'f5_warden_brazier' as const,
          phase: 2 as const,
          maxPhases: 3 as const,
          bossHp: 180,
          bossMaxHp: 200,
          pactAttempts: 2,
          maxPactAttempts: 2,
          expectContain: '再次剥盾裂甲',
          noPact: true,
        },
      ] as const;

      for (const v of variants) {
        const fix = buildBossFixture({
          archetypeId: v.archetypeId,
          bossSpeciesId: v.bossSpeciesId,
          phase: v.phase,
          maxPhases: v.maxPhases,
          bossHp: 'bossHp' in v ? v.bossHp : 150,
          bossMaxHp: 'bossMaxHp' in v ? v.bossMaxHp : 200,
          bossShield: 24,
          bossShieldBroken: true,
          charge: null,
          adds: twoBackAdds(),
          pactConditionMet: false,
          pactAttempts: v.pactAttempts,
          maxPactAttempts: v.maxPactAttempts,
          party: [lead, neutralBench()],
          selectedTargetIndex: 0,
        });

        const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, CUSTOM_PACK, false);
        expect(hint, v.label).not.toBeNull();
        expect(hint!.stepTag).toBe('镇守破盾');
        expect(hint!.highlightAction).toBeNull();
        expect(hint!.text).toContain('先按 [Tab] 锁定镇守');
        expect(hint!.text).not.toContain('连按 [Tab]');
        expect(hint!.text).toContain('[J]');
        expect(hint!.text).toContain('越排裂盾');
        expect(hint!.text).toContain(v.expectContain);
        if (v.noPact) {
          assertNoPactLeak(hint!.text, v.label);
        }
        assertCleanCoachCopy(hint!.stepTag, hint!.text, v.label);
        generatedCopies.push({ label: v.label, stepTag: hint!.stepTag, text: hint!.text });
      }

      // Live step() verification for P4 re-condensed shield
      const liveFix = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'seal_edict',
        phase: 1,
        maxPhases: 3,
        bossShield: 24,
        bossShieldBroken: true,
        charge: null,
        pactConditionMet: false,
        party: [lead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const autoRes = step(liveFix.state, { type: 'use_skill', skillIndex: 0 }, CUSTOM_PACK);
      expect(autoRes.battle?.enemies[0]?.shield).toBe(24);
      const lockedRes = step(
        liveFix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CUSTOM_PACK,
      );
      expect(lockedRes.battle?.enemies[0]?.shield).toBe(0);
    });

    it('3b: highlighted on add ([boss, add1, add2] & non-first [add1, boss, add2]) emits exact cyclic [Tab] retarget guidance, supports manual lock, direct preference, null bindingView, and omitted-ContentPack fallback', () => {
      const lead = makeUnit('corrode_rust', 'ally_p4_off', 'front', {
        hp: 150,
        maxHp: 150,
        skillIds: ['r112_back_row_strip'],
      });

      const fix = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'ember_brazier',
        phase: 2,
        maxPhases: 3,
        bossHp: 180,
        bossMaxHp: 200,
        bossShield: 24,
        bossShieldBroken: true,
        charge: null,
        adds: twoBackAdds(),
        pactConditionMet: false,
        party: [lead, neutralBench()],
        selectedTargetIndex: 1,
      });
      const h2Tabs = resolveBossBattleTacticalHint(fix.state, fix.vm, CUSTOM_PACK, true);
      expect(h2Tabs!.stepTag).toBe('镇守破盾');
      expect(h2Tabs!.highlightAction).toBeNull();
      expect(h2Tabs!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(h2Tabs!.text).toContain('越排裂盾');
      assertCleanCoachCopy(h2Tabs!.stepTag, h2Tabs!.text, 'P4 add1 2-tab');
      generatedCopies.push({ label: 'p4-add1-2tab', stepTag: h2Tabs!.stepTag, text: h2Tabs!.text });

      const vmAdd2 = projectRunStateToViewModel(fix.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 2,
      });
      const h1Tab = resolveBossBattleTacticalHint(fix.state, vmAdd2, CUSTOM_PACK, true);
      expect(h1Tab!.highlightAction).toBeNull();
      expect(h1Tab!.text).toContain('先按 [Tab] 切回镇守');
      expect(h1Tab!.text).not.toContain('连按 [Tab]');
      expect(h1Tab!.text).toContain('越排裂盾');
      assertCleanCoachCopy(h1Tab!.stepTag, h1Tab!.text, 'P4 add2 1-tab');

      // Non-first bossUid [add1, boss, add2] for Priority 4 (1 tab from add1, 2 tabs from add2, single lock on boss)
      const nfP4 = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'seal_edict',
        phase: 1,
        maxPhases: 3,
        bossShield: 24,
        bossShieldBroken: true,
        charge: null,
        adds: twoBackAdds(),
        bossPosition: 1,
        pactConditionMet: false,
        party: [lead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const hNfP4One = resolveBossBattleTacticalHint(nfP4.state, nfP4.vm, CUSTOM_PACK, true);
      expect(hNfP4One!.text).toContain('先按 [Tab] 切回镇守');
      expect(hNfP4One!.text).not.toContain('连按 [Tab]');
      expect(hNfP4One!.text).toContain('越排裂盾');
      const vmNfP4Two = projectRunStateToViewModel(nfP4.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 2,
      });
      const hNfP4Two = resolveBossBattleTacticalHint(nfP4.state, vmNfP4Two, CUSTOM_PACK, true);
      expect(hNfP4Two!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
      expect(hNfP4Two!.text).toContain('越排裂盾');
      const vmNfP4Boss = projectRunStateToViewModel(nfP4.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 1,
      });
      const hNfP4Lock = resolveBossBattleTacticalHint(nfP4.state, vmNfP4Boss, CUSTOM_PACK, false);
      expect(hNfP4Lock!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hNfP4Lock!.text).not.toContain('连按 [Tab]');
      expect(hNfP4Lock!.text).toContain('越排裂盾');

      // Manual lock on boss -> direct highlight, no [Tab]
      const vmBoss = projectRunStateToViewModel(fix.state, {
        content: CUSTOM_PACK,
        selectedTargetIndex: 0,
      });
      const hLocked = resolveBossBattleTacticalHint(fix.state, vmBoss, CUSTOM_PACK, true);
      expect(hLocked!.highlightAction).toBe('skill0');
      expect(hLocked!.text).toContain('越排裂盾');
      expect(hLocked!.text).not.toContain('[Tab]');

      // ContentPack omitted fallback (SkillSlotView metadata rowTarget='back' + strip desc)
      const hNoPack = resolveBossBattleTacticalHint(fix.state, vmBoss, undefined, false);
      expect(hNoPack).not.toBeNull();
      expect(hNoPack!.stepTag).toBe('镇守破盾');
      expect(hNoPack!.highlightAction).toBeNull();
      expect(hNoPack!.text).toContain('先按 [Tab] 锁定镇守');
      expect(hNoPack!.text).toContain('越排裂盾');
      assertCleanCoachCopy(hNoPack!.stepTag, hNoPack!.text, 'P4 no-pack fallback');

      // Direct strip beats back-row strip
      const bothLead = makeUnit('corrode_rust', 'ally_p4_both', 'front', {
        hp: 150,
        maxHp: 150,
        skillIds: ['r112_back_row_strip', 'r112_direct_single_strip'],
      });
      const bothFix = buildBossFixture({
        archetypeId: 'f5_warden_brazier',
        bossSpeciesId: 'seal_edict',
        phase: 1,
        maxPhases: 3,
        bossShield: 24,
        bossShieldBroken: true,
        charge: null,
        pactConditionMet: false,
        party: [bothLead, neutralBench()],
        selectedTargetIndex: 0,
      });
      const hDirect = resolveBossBattleTacticalHint(bothFix.state, bothFix.vm, CUSTOM_PACK, false);
      expect(hDirect!.highlightAction).toBe('skill1');
      expect(hDirect!.text).toContain('碎甲直击');
      expect(hDirect!.text).not.toContain('[Tab]');

      // bindingView === null fail-closed
      const hNull = resolveBossBattleTacticalHint(
        fix.state,
        withNullBinding(vmBoss),
        CUSTOM_PACK,
        false,
      );
      expect(hNull!.text).not.toContain('越排裂盾');
    });
  });

  describe('4. Copy cleanliness gate across all generated outputs', () => {
    it('verifies every generated copy passes length <= 90 and redline checks', () => {
      expect(generatedCopies.length).toBeGreaterThanOrEqual(10);
      for (const entry of generatedCopies) {
        assertCleanCoachCopy(entry.stepTag, entry.text, entry.label);
      }
    });
  });
});
