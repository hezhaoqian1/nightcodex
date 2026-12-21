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
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel, UnitEotWarningView, UnitView } from '../src/ui/viewModel';

const FORBIDDEN_DROP_BLOOD = '\u6389\u8840';
const FORBIDDEN_STAR = '\u2605';
const FORBIDDEN_IP_PREFIX = 'po' + 'ke';
const FORBIDDEN_IP_PREFIX_RE = new RegExp('\\b' + FORBIDDEN_IP_PREFIX, 'i');
const SLANG_RE = new RegExp(
  '(?:普攻|' +
    FORBIDDEN_DROP_BLOOD +
    '|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)',
);
const ENG_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);
const CTRL_CHAR_RE = /[\u0000-\u001F\u007F]/;

function assertCleanCoachCopy(stepTag: string, text: string, label: string): void {
  const combined = `${stepTag} ${text}`;
  expect(findForbiddenTerm(combined), `${label}: forbidden term`).toBeNull();
  expect(combined, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(combined, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(combined, `${label}: control chars`).not.toMatch(CTRL_CHAR_RE);
  expect(combined, `${label}: star char`).not.toContain(FORBIDDEN_STAR);
  expect(combined.toLowerCase(), `${label}: forbidden ip prefix`).not.toMatch(FORBIDDEN_IP_PREFIX_RE);
  expect(combined, `${label}: undefined leak`).not.toContain('undefined');
  expect(combined, `${label}: NaN leak`).not.toContain('NaN');
  expect(combined, `${label}: Infinity leak`).not.toContain('Infinity');
  expect(combined, `${label}: __proto__ leak`).not.toContain('__proto__');
  expect(combined, `${label}: constructor leak`).not.toContain('constructor');
  expect(combined, `${label}: prototype leak`).not.toContain('prototype');
  expect(combined, `${label}: Object leak`).not.toContain('[object Object]');
  expect(
    text.length,
    `${label}: coach text exceeds 90 chars (${text.length}): "${text}"`,
  ).toBeLessThanOrEqual(90);
}

function makeUnit(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
  content: ContentPack = CONTENT_PACK,
): CreatureInstance {
  const sp = content.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown species: ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 5,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: 0,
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

interface BossPassiveEotFixtureOptions {
  readonly archetypeId: BossArchetypeId;
  readonly bossSpeciesId: string;
  readonly bossElement?: CreatureInstance['element'];
  readonly floor?: number;
  readonly phase?: 1 | 2 | 3;
  readonly maxPhases?: 2 | 3;
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossAtk?: number;
  readonly bossSkillIds?: readonly string[];
  readonly bossStatuses?: CreatureInstance['statuses'];
  readonly escort?: CreatureInstance | null;
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly skillCooldowns?: Readonly<Record<string, number>>;
  readonly content?: ContentPack;
}

function buildBossPassiveEotFixture(opts: BossPassiveEotFixtureOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
} {
  const content = opts.content ?? CONTENT_PACK;
  const base = createRun(15091, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content,
    maxFloors: 5,
  });
  const bossUid = `boss_${opts.archetypeId}_0`;
  const bossSpecies = content.species.find((s) => s.id === opts.bossSpeciesId);
  const maxPhases = opts.maxPhases ?? (opts.archetypeId === 'f5_abyss_fume' ? 3 : 2);
  const phase = opts.phase ?? 1;
  const boss = makeUnit(
    opts.bossSpeciesId,
    bossUid,
    'front',
    {
      element: opts.bossElement ?? bossSpecies?.element ?? 'water',
      hp: opts.bossHp ?? 200,
      maxHp: opts.bossMaxHp ?? 200,
      shield: 0,
      atk: opts.bossAtk ?? 20,
      def: 12,
      spd: 6,
      statuses: opts.bossStatuses ? [...opts.bossStatuses] : [],
      ...(opts.bossSkillIds !== undefined ? { skillIds: [...opts.bossSkillIds] } : {}),
    },
    content,
  );
  const enemies = opts.escort != null ? [boss, opts.escort] : [boss];
  const enemyIntents: BattleState['enemyIntents'] = enemies.map((e) => ({
    actorUid: e.uid,
    skillId: 'seal_bulwark',
    targetSide: 'enemy' as const,
    targetRow: e.row,
    estimatedDamage: 0,
  }));
  const battle: BattleState = {
    encounterId: `enc_${opts.archetypeId}`,
    isBoss: true,
    turn: 4,
    awaitingAction: 'player',
    enemies,
    enemyIntents,
    enemyShieldBroken: true,
    brokenEnemyUids: [bossUid],
    enemyAdvantageHits: 0,
    enemyEnrageStacks: 0,
    skillCooldowns: { ...(opts.skillCooldowns ?? {}) },
    pactAttempts: 2,
    maxPactAttempts: 2,
    pactTargetUid: bossUid,
    pactFactors: {
      weakness: 0,
      sameClanCount: 0,
      hostility: 44,
      chanceBp: 1800,
      breakdown: { baseBp: 1800, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
      bondCondition: bossSpecies?.bondCondition ?? { kind: 'shield_broken' as const },
      conditionMet: false,
    },
    bossState: {
      archetypeId: opts.archetypeId,
      bossUid,
      phase,
      maxPhases,
      phaseThresholdsBp: maxPhases === 3 ? [7000, 4500] : [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    },
  };
  const state: RunState = {
    ...base,
    floor: opts.floor ?? (maxPhases === 3 ? 5 : 3),
    maxFloors: 5,
    phase: 'battle',
    party: {
      ...base.party,
      activeIndex: opts.activeIndex ?? 0,
      members: [...opts.party],
    },
    battle,
  };
  const vm = projectRunStateToViewModel(state, { content });
  return { state, vm };
}

function patchActiveUnitView(
  vm: UiViewModel,
  patch: (unit: UnitView) => UnitView,
): UiViewModel {
  const nextAllies = vm.battle?.allies.map((u, idx) => (idx === 0 ? patch(u) : u)) ?? [];
  const nextParty = vm.party.map((u, idx) => (idx === 0 ? patch(u) : u));
  return {
    ...vm,
    party: nextParty,
    battle: vm.battle ? { ...vm.battle, allies: nextAllies } : null,
  };
}

describe('Wave R150: Boss Coach Priority 6 (回末危急) Enemy on_turn_end Passive Clarity & 2-Phase Parity', () => {
  describe('(1) Named enemy on_turn_end passive source clarity with real bosses & step() parity', () => {
    it('f3_abyss (corrode_seep 夜露暗侵) & f5_abyss_fume: pure passive lethal names 敌方回末「夜露暗侵」 instead of vague 回合末伤害', () => {
      const safeBench = makeUnit('corrode_moss', 'ally_safe_b', 'back', {
        hp: 140,
        maxHp: 140,
        def: 12,
      });

      // Probe exact pure passive turn-end damage from real f3_abyss (`corrode_abyss`) with `corrode_seep`
      const probeActive = makeUnit('echo_eave', 'ally_probe_abyss', 'front', {
        hp: 60,
        maxHp: 100,
        shield: 0,
        atk: 4,
        def: 10,
        spd: 30,
        skillIds: ['seal_etch'],
      });
      const probeFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [probeActive, safeBench],
      });
      const probeAfter = step(
        probeFix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      const seepDmg = 60 - probeAfter.party.members[0]!.hp;
      expect(seepDmg).toBeGreaterThan(0);

      // Exact lethal active (hp === seepDmg, 0 corrode, 0 pending_echo)
      const lethalActive = { ...probeActive, hp: seepDmg };
      const lethalFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [lethalActive, safeBench],
      });
      const eot = lethalFix.vm.battle?.allies[0]?.eotWarning;
      expect(eot?.corrodeDamage).toBe(0);
      expect(eot?.echoDamage).toBe(0);
      expect(eot?.totalDamage).toBe(seepDmg);
      expect(eot?.netHpDamage).toBe(seepDmg);
      expect(eot?.lethalRisk).toBe(true);

      const afterLethal = step(
        lethalFix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterLethal.party.members[0]!.hp).toBe(0);

      const hint = resolveBossBattleTacticalHint(lethalFix.state, lethalFix.vm, CONTENT_PACK);
      expect(hint).not.toBeNull();
      expect(hint!.stepTag).toBe('回末危急');
      expect(hint!.text).toContain('敌方回末「夜露暗侵」');
      expect(hint!.text).not.toContain('回合末伤害');
      expect(hint!.text).toContain(`约 ${seepDmg} 净伤致死`);
      expect(hint!.text).toContain('[2]');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, 'f3_abyss pure corrode_seep');

      // Floor 5 `f5_abyss_fume` (`corrode_fume`) also carries `corrode_seep`
      const f5Probe = buildBossPassiveEotFixture({
        archetypeId: 'f5_abyss_fume',
        bossSpeciesId: 'corrode_fume',
        floor: 5,
        phase: 1,
        maxPhases: 3,
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [probeActive, safeBench],
      });
      const f5Dmg =
        60 -
        step(f5Probe.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK)
          .party.members[0]!.hp;
      expect(f5Dmg).toBeGreaterThan(0);

      const f5LethalFix = buildBossPassiveEotFixture({
        archetypeId: 'f5_abyss_fume',
        bossSpeciesId: 'corrode_fume',
        floor: 5,
        phase: 1,
        maxPhases: 3,
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [{ ...probeActive, hp: f5Dmg }, safeBench],
      });
      const f5Hint = resolveBossBattleTacticalHint(
        f5LethalFix.state,
        f5LethalFix.vm,
        CONTENT_PACK,
      );
      expect(f5Hint).not.toBeNull();
      expect(f5Hint!.stepTag).toBe('回末危急');
      expect(f5Hint!.text).toContain('敌方回末「夜露暗侵」');
      expect(f5Hint!.text).not.toContain('回合末伤害');
      assertCleanCoachCopy(f5Hint!.stepTag, f5Hint!.text, 'f5_abyss_fume pure corrode_seep');
    });

    it('f3_kiln + ember_glimmer (残盏微焰): pure passive lethal on solo active names 敌方回末「残盏微焰」 and recommends ready survival skill', () => {
      const noopSkill: SkillDef = {
        id: 'r150_coach_noop',
        name: '静息观势',
        description: '静息蓄势，不造成伤害也不凝盾。',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'heal',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'calm_hostility', delta: 0 }],
      };
      const kilnPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, noopSkill],
      };
      const probeSolo = makeUnit(
        'seal_stele',
        'ally_kiln_solo',
        'front',
        {
          hp: 60,
          maxHp: 110,
          shield: 0,
          atk: 4,
          def: 9,
          spd: 30,
          element: 'metal',
          skillIds: [noopSkill.id, 'seal_bulwark'],
        },
        kilnPack,
      );
      const probeFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        bossHp: 60,
        bossMaxHp: 200,
        bossStatuses: [{ id: 'ember', stacks: 2, duration: 3 }],
        bossSkillIds: ['seal_bulwark', 'ember_glimmer'],
        party: [probeSolo],
        content: kilnPack,
      });
      const probeAfter = step(
        probeFix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        kilnPack,
      );
      const glimmerDmg = 60 - probeAfter.party.members[0]!.hp;
      expect(glimmerDmg).toBeGreaterThan(0);

      // Exact lethal solo active with ready `seal_bulwark` on [K]
      const lethalFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        bossHp: 60,
        bossMaxHp: 200,
        bossStatuses: [{ id: 'ember', stacks: 2, duration: 3 }],
        bossSkillIds: ['seal_bulwark', 'ember_glimmer'],
        party: [{ ...probeSolo, hp: glimmerDmg }],
        content: kilnPack,
      });
      expect(lethalFix.vm.battle?.allies[0]?.eotWarning?.corrodeDamage).toBe(0);
      expect(lethalFix.vm.battle?.allies[0]?.eotWarning?.echoDamage).toBe(0);
      expect(lethalFix.vm.battle?.allies[0]?.eotWarning?.totalDamage).toBe(glimmerDmg);
      expect(lethalFix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);

      // Real step() casting [J] dies; casting [K] `seal_bulwark` survives!
      const afterDie = step(
        lethalFix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        kilnPack,
      );
      expect(afterDie.party.members[0]!.hp).toBe(0);
      const afterSave = step(
        lethalFix.state,
        { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
        kilnPack,
      );
      expect(afterSave.party.members[0]!.hp).toBeGreaterThan(0);

      const hint = resolveBossBattleTacticalHint(lethalFix.state, lethalFix.vm, kilnPack);
      expect(hint).not.toBeNull();
      expect(hint!.stepTag).toBe('回末危急');
      expect(hint!.highlightAction).toBe('skill1');
      expect(hint!.text).toContain('敌方回末「残盏微焰」');
      expect(hint!.text).not.toContain('回合末伤害');
      expect(hint!.text).toContain('[K]');
      expect(hint!.text).toContain('镇石覆印');
      expect(hint!.text).not.toContain('换阵');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, 'f3_kiln ember_glimmer');
    });

    it('combined corrode + 夜露暗侵 names 腐蚀与敌方回末「夜露暗侵」; echo_wind solo names 敌方回末「断檐余鸣」与余响; triple names all 3 cleanly', () => {
      const safeBench = makeUnit('corrode_moss', 'ally_comb_bench', 'back', {
        hp: 140,
        maxHp: 140,
      });

      // (a) 1-corrode (2 dmg, bypasses Priority 2!) + f3_abyss `corrode_seep`
      const probeActive = makeUnit('echo_eave', 'ally_comb_0', 'front', {
        hp: 60,
        maxHp: 100,
        shield: 0,
        atk: 4,
        def: 10,
        spd: 30,
        skillIds: ['seal_etch'],
        statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
      });
      const probeFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [probeActive, safeBench],
      });
      const combDmg =
        60 -
        step(probeFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK)
          .party.members[0]!.hp;
      expect(combDmg).toBeGreaterThan(2);

      const combFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [{ ...probeActive, hp: combDmg }, safeBench],
      });
      expect(combFix.vm.battle?.allies[0]?.eotWarning?.corrodeDamage).toBe(2);
      expect(combFix.vm.battle?.allies[0]?.eotWarning?.echoDamage).toBe(0);
      expect(combFix.vm.battle?.allies[0]?.eotWarning?.totalDamage).toBe(combDmg);

      const combHint = resolveBossBattleTacticalHint(combFix.state, combFix.vm, CONTENT_PACK);
      expect(combHint).not.toBeNull();
      expect(combHint!.stepTag).toBe('回末危急');
      expect(combHint!.text).toContain('腐蚀与敌方回末「夜露暗侵」');
      expect(combHint!.text).toContain(`约 ${combDmg} 净伤致死`);
      assertCleanCoachCopy(combHint!.stepTag, combHint!.text, 'combined corrode + corrode_seep');

      // (b) Solo active vs `echo_wind` (断檐余鸣): deals BOTH direct passive dmg AND immediate 35% pending_echo!
      const echoWindProbe = makeUnit('seal_stele', 'ally_ew_solo', 'front', {
        hp: 60,
        maxHp: 110,
        shield: 0,
        atk: 4,
        def: 10,
        spd: 30,
        element: 'wood',
        skillIds: ['seal_etch'],
      });
      const ewProbeFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'metal',
        bossSkillIds: ['seal_bulwark', 'echo_wind'],
        party: [echoWindProbe],
      });
      const ewTotal =
        60 -
        step(ewProbeFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK)
          .party.members[0]!.hp;
      expect(ewTotal).toBeGreaterThan(0);

      const ewLethalFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'metal',
        bossSkillIds: ['seal_bulwark', 'echo_wind'],
        party: [{ ...echoWindProbe, hp: ewTotal }],
      });
      const ewEot = ewLethalFix.vm.battle?.allies[0]?.eotWarning;
      expect(ewEot?.corrodeDamage).toBe(0);
      expect(ewEot?.echoDamage).toBeGreaterThan(0);
      expect((ewEot?.totalDamage ?? 0) - (ewEot?.echoDamage ?? 0)).toBeGreaterThan(0);

      const ewHint = resolveBossBattleTacticalHint(
        ewLethalFix.state,
        ewLethalFix.vm,
        CONTENT_PACK,
      );
      expect(ewHint).not.toBeNull();
      expect(ewHint!.stepTag).toBe('回末危急');
      expect(ewHint!.text).toContain('敌方回末「断檐余鸣」与余响');
      assertCleanCoachCopy(ewHint!.stepTag, ewHint!.text, 'echo_wind passive + echo');

      // (c) Triple source: 1-corrode + `corrode_seep` + Boss `pending_echo`
      const tripleFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossStatuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [{ ...probeActive, hp: combDmg + 10 }, safeBench],
      });
      const tripleHint = resolveBossBattleTacticalHint(
        tripleFix.state,
        tripleFix.vm,
        CONTENT_PACK,
      );
      expect(tripleHint).not.toBeNull();
      expect(tripleHint!.stepTag).toBe('回末危急');
      expect(tripleHint!.text).toContain('腐蚀、敌方回末「夜露暗侵」与余响');
      assertCleanCoachCopy(tripleHint!.stepTag, tripleHint!.text, 'triple corrode + passive + echo');

      // (d) Two distinct enemy passives (Boss `corrode_seep` + escort `ember_glimmer` on solo active,
      //     hp survives Boss's first passive hit and is killed by escort's second passive hit!)
      const glimmerEscort = makeUnit('ember_kiln', 'escort_glimmer', 'back', {
        hp: 120,
        maxHp: 120,
        atk: 18,
        skillIds: ['seal_bulwark', 'ember_glimmer'],
      });
      const dualProbe = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        escort: glimmerEscort,
        party: [{ ...echoWindProbe, hp: 60 }],
      });
      const dualTotal = dualProbe.vm.battle?.allies[0]?.eotWarning?.totalDamage ?? 0;
      expect(dualTotal).toBeGreaterThan(6);
      const dualFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        escort: glimmerEscort,
        party: [{ ...echoWindProbe, hp: dualTotal }],
      });
      const dualHint = resolveBossBattleTacticalHint(dualFix.state, dualFix.vm, CONTENT_PACK);
      expect(dualHint).not.toBeNull();
      expect(dualHint!.stepTag).toBe('回末危急');
      expect(dualHint!.text).toContain('敌方回末「夜露暗侵」「残盏微焰」');
      assertCleanCoachCopy(dualHint!.stepTag, dualHint!.text, 'dual enemy passives');

      // (e) `seal_flutter` (散简暗落) solo active -> names `敌方回末「散简暗落」`
      const flutterProbe = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'wood',
        bossSkillIds: ['seal_bulwark', 'seal_flutter'],
        party: [{ ...echoWindProbe, hp: 60, element: 'earth' }],
      });
      const flutterDmg = flutterProbe.vm.battle?.allies[0]?.eotWarning?.totalDamage ?? 0;
      expect(flutterDmg).toBeGreaterThan(0);
      const flutterFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossElement: 'wood',
        bossSkillIds: ['seal_bulwark', 'seal_flutter'],
        party: [{ ...echoWindProbe, hp: flutterDmg, element: 'earth' }],
      });
      const flutterHint = resolveBossBattleTacticalHint(
        flutterFix.state,
        flutterFix.vm,
        CONTENT_PACK,
      );
      expect(flutterHint).not.toBeNull();
      expect(flutterHint!.stepTag).toBe('回末危急');
      expect(flutterHint!.text).toContain('敌方回末「散简暗落」');
      assertCleanCoachCopy(flutterHint!.stepTag, flutterHint!.text, 'seal_flutter solo');
    });

    it('unnamed enemy passive tooltip degrades cleanly to 敌方回末被动 / 腐蚀与敌方回末被动 while passiveDmg===0 stays 100% backward compatible', () => {
      const activeAlly = makeUnit('echo_eave', 'ally_unnamed', 'front', {
        hp: 10,
        maxHp: 100,
        skillIds: ['echo_bell'],
      });
      const safeBench = makeUnit('corrode_moss', 'ally_unnamed_b', 'back', {
        hp: 140,
        maxHp: 140,
      });
      const baseFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark'],
        party: [activeAlly, safeBench],
      });

      const unnamedPureVm = patchActiveUnitView(baseFix.vm, (u) => ({
        ...u,
        eotWarning: {
          corrodeDamage: 0,
          echoDamage: 0,
          totalDamage: 12,
          netHpDamage: 12,
          lethalRisk: true,
          badgeLabel: '末·致死!',
          tooltip: '回合末预计受创 12（敌方回末被动 12） · 净损 12 气血',
        },
      }));
      const unnamedPureHint = resolveBossBattleTacticalHint(
        baseFix.state,
        unnamedPureVm,
        CONTENT_PACK,
      );
      expect(unnamedPureHint).not.toBeNull();
      expect(unnamedPureHint!.text).toContain('敌方回末被动');
      expect(unnamedPureHint!.text).not.toContain('回合末伤害');
      assertCleanCoachCopy(unnamedPureHint!.stepTag, unnamedPureHint!.text, 'unnamed pure passive');

      const unnamedCorrodeVm = patchActiveUnitView(baseFix.vm, (u) => ({
        ...u,
        eotWarning: {
          corrodeDamage: 5,
          echoDamage: 0,
          totalDamage: 15,
          netHpDamage: 15,
          lethalRisk: true,
          badgeLabel: '末·致死!',
          tooltip: '回合末预计受创 15（侵蚀 5 + 敌方回末被动 10） · 净损 15 气血',
        },
      }));
      const unnamedCorrodeHint = resolveBossBattleTacticalHint(
        baseFix.state,
        unnamedCorrodeVm,
        CONTENT_PACK,
      );
      expect(unnamedCorrodeHint).not.toBeNull();
      expect(unnamedCorrodeHint!.text).toContain('腐蚀与敌方回末被动');
      assertCleanCoachCopy(
        unnamedCorrodeHint!.stepTag,
        unnamedCorrodeHint!.text,
        'unnamed corrode+passive',
      );

      // passiveDmg === 0 backward compatibility checks
      const cases: ReadonlyArray<{
        readonly label: string;
        readonly eot: UnitEotWarningView;
        readonly expectedSource: string;
      }> = [
        {
          label: 'pure corrode',
          eot: {
            corrodeDamage: 12,
            echoDamage: 0,
            totalDamage: 12,
            netHpDamage: 12,
            lethalRisk: true,
            badgeLabel: '末·致死!',
            tooltip: '回合末侵蚀余毒预计受创 12（5 层）',
          },
          expectedSource: '将遭腐蚀致死',
        },
        {
          label: 'pure echo',
          eot: {
            corrodeDamage: 0,
            echoDamage: 12,
            totalDamage: 12,
            netHpDamage: 12,
            lethalRisk: true,
            badgeLabel: '末·致死!',
            tooltip: '回合末敌方余响预计受创 12',
          },
          expectedSource: '将遭余响致死',
        },
        {
          label: 'corrode + echo',
          eot: {
            corrodeDamage: 5,
            echoDamage: 10,
            totalDamage: 15,
            netHpDamage: 15,
            lethalRisk: true,
            badgeLabel: '末·致死!',
            tooltip: '回合末预计受创 15（侵蚀 5 + 敌方余响 10）',
          },
          expectedSource: '将遭腐蚀与余响致死',
        },
        {
          label: 'zero breakdown custom',
          eot: {
            corrodeDamage: 0,
            echoDamage: 0,
            totalDamage: 0,
            netHpDamage: 0,
            lethalRisk: true,
            badgeLabel: '末·致死!',
            tooltip: '自定义回合末伤害',
          },
          expectedSource: '将遭回合末伤害致死',
        },
      ];
      for (const c of cases) {
        const vmCase = patchActiveUnitView(baseFix.vm, (u) => ({ ...u, eotWarning: c.eot }));
        const hint = resolveBossBattleTacticalHint(baseFix.state, vmCase, CONTENT_PACK);
        expect(hint, c.label).not.toBeNull();
        expect(hint!.text, c.label).toContain(c.expectedSource);
      }
    });
  });

  describe('(2) 2-phase survival parity on pure enemy on_turn_end passive (seal_rebound, combo, phase-1 corrode, pierceShield)', () => {
    it('suppresses false-positive 回末危急 when active seal_rebound (+10 shield) saves active from pure enemy corrode_seep — matching real step()', () => {
      const safeBench = makeUnit('corrode_moss', 'ally_2p_bench', 'back', { hp: 140, maxHp: 140 });
      const probeActive = makeUnit('seal_stele', 'ally_2p_rebound', 'front', {
        hp: 60,
        maxHp: 110,
        shield: 0,
        atk: 4,
        def: 10,
        spd: 30,
        element: 'fire', // water advantage so corrode_seep hits >= 10+ dmg cleanly
        skillIds: ['seal_etch'],
      });
      const probeFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossAtk: 26,
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [probeActive, safeBench],
      });
      const seepDmg =
        60 -
        step(probeFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK)
          .party.members[0]!.hp;
      expect(seepDmg).toBeGreaterThanOrEqual(8);

      // Active has `seal_rebound` (+10 shield BEFORE enemy `corrode_seep` runs!) and `hp = seepDmg - 2` (< seepDmg -> eotWarning.lethalRisk === true!)
      const startHp = Math.max(2, seepDmg - 2);
      const reboundActive = {
        ...probeActive,
        hp: startHp,
        skillIds: ['seal_etch', 'seal_rebound'],
      };
      const reboundFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossAtk: 26,
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [reboundActive, safeBench],
      });
      expect(reboundFix.vm.battle?.allies[0]?.eotWarning?.corrodeDamage).toBe(0);
      expect(reboundFix.vm.battle?.allies[0]?.eotWarning?.echoDamage).toBe(0);
      expect(reboundFix.vm.battle?.allies[0]?.eotWarning?.totalDamage).toBe(seepDmg);
      expect(reboundFix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);

      // Real step() casting 0-defense `seal_etch` ends ALIVE thanks to `seal_rebound` (+10 shield)!
      const afterStep = step(
        reboundFix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterStep.party.members[0]!.hp).toBe(startHp + Math.min(10, seepDmg) - seepDmg);
      expect(afterStep.party.members[0]!.hp).toBeGreaterThan(0);

      // Coach MUST suppress false-positive alarm!
      expect(
        resolveBossBattleTacticalHint(reboundFix.state, reboundFix.vm, CONTENT_PACK),
      ).toBeNull();
    });

    it('recommends active shield skill + seal_rebound combo when neither alone survives pure enemy passive — matching real step()', () => {
      const safeBench = makeUnit('corrode_moss', 'ally_combo_bench', 'back', {
        hp: 140,
        maxHp: 140,
      });
      const probeActive = makeUnit('seal_stele', 'ally_combo_rebound', 'front', {
        hp: 60,
        maxHp: 110,
        shield: 0,
        atk: 4,
        def: 4,
        spd: 30,
        element: 'fire',
        skillIds: ['seal_etch'],
      });
      const probeFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossAtk: 56,
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [probeActive, safeBench],
      });
      const seepDmg =
        60 -
        step(probeFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK)
          .party.members[0]!.hp;
      expect(seepDmg).toBeGreaterThanOrEqual(15);

      // Choose startHp = seepDmg - 12:
      // - seal_rebound (+10) alone -> startHp + 10 = seepDmg - 2 <= seepDmg (LETHAL!)
      // - echo_ripple (+6) alone -> startHp + 6 = seepDmg - 6 <= seepDmg (LETHAL!)
      // - echo_ripple (+6) + seal_rebound (+10) -> startHp + 16 = seepDmg + 4 > seepDmg (SURVIVES!)
      const startHp = Math.max(1, seepDmg - 12);
      const comboActive = {
        ...probeActive,
        hp: startHp,
        skillIds: ['echo_ripple', 'seal_rebound'],
      };
      const comboFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossAtk: 56,
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [comboActive, safeBench],
      });
      expect(comboFix.vm.battle?.allies[0]?.eotWarning?.corrodeDamage).toBe(0);
      expect(comboFix.vm.battle?.allies[0]?.eotWarning?.echoDamage).toBe(0);
      expect(comboFix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);

      // Real step() casting `echo_ripple` survives with 4 HP!
      const afterCombo = step(
        comboFix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterCombo.party.members[0]!.hp).toBe(startHp + 16 - seepDmg);
      expect(afterCombo.party.members[0]!.hp).toBeGreaterThan(0);

      const hint = resolveBossBattleTacticalHint(comboFix.state, comboFix.vm, CONTENT_PACK);
      expect(hint).not.toBeNull();
      expect(hint!.stepTag).toBe('回末危急');
      expect(hint!.highlightAction).toBe('skill0');
      expect(hint!.text).toContain('敌方回末「夜露暗侵」');
      expect(hint!.text).toContain('枯井余澜');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, 'echo_ripple + seal_rebound combo');
    });

    it('does NOT suppress alarm when Phase-1 corrode kills before seal_rebound OR when pierceShield enemy passive ignores shield', () => {
      const safeBench = makeUnit('corrode_moss', 'ally_p1_bench', 'back', {
        hp: 140,
        maxHp: 140,
      });

      // (a1) Real step(): 1-corrode (2 dmg) leaves hp=3 at 1 HP -> seal_rebound (+10 shield) fires ->
      //      high-ATK corrode_seep (>11 dmg) still kills in Phase 3 -> coach fires naming 腐蚀与敌方回末「夜露暗侵」!
      const p3DeadActive = makeUnit('seal_stele', 'ally_p3_dead', 'front', {
        hp: 3,
        maxHp: 110,
        shield: 0,
        atk: 4,
        def: 4,
        spd: 30,
        element: 'fire',
        statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
        skillIds: ['seal_etch', 'seal_rebound'],
      });
      const p3Fix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossAtk: 56,
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [p3DeadActive, safeBench],
      });
      const afterP3 = step(
        p3Fix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterP3.party.members[0]!.hp).toBe(0);
      const p3Hint = resolveBossBattleTacticalHint(p3Fix.state, p3Fix.vm, CONTENT_PACK);
      expect(p3Hint).not.toBeNull();
      expect(p3Hint!.stepTag).toBe('回末危急');
      expect(p3Hint!.text).toContain('腐蚀与敌方回末「夜露暗侵」');
      assertCleanCoachCopy(p3Hint!.stepTag, p3Hint!.text, 'corrode + passive exceeds seal_rebound');

      // (a2) Phase-1 corrode (2 dmg) kills hp=2 active BEFORE seal_rebound (+10 shield) even triggers,
      //      even when synthetic eotWarning also lists passiveDmg (must NOT falsely suppress!)
      const p1DeadActive = { ...p3DeadActive, uid: 'ally_p1_dead', hp: 2 };
      const p1Fix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [p1DeadActive, safeBench],
      });
      const afterP1 = step(
        p1Fix.state,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterP1.party.members[0]!.hp).toBe(0);
      const p1SyntheticVm = patchActiveUnitView(p1Fix.vm, (u) => ({
        ...u,
        eotWarning: {
          corrodeDamage: 2,
          echoDamage: 0,
          totalDamage: 12,
          netHpDamage: 12,
          lethalRisk: true,
          badgeLabel: '末·致死!',
          tooltip: '回合末预计受创 12（侵蚀 2 + 敌方回末「夜露暗侵」10） · 净损 12 气血',
        },
      }));
      const p1Hint = resolveBossBattleTacticalHint(p1Fix.state, p1SyntheticVm, CONTENT_PACK);
      expect(p1Hint).not.toBeNull();
      expect(p1Hint!.stepTag).toBe('回末危急');
      expect(p1Hint!.text).toContain('腐蚀与敌方回末「夜露暗侵」');
      assertCleanCoachCopy(p1Hint!.stepTag, p1Hint!.text, 'phase-1 corrode kills before seal_rebound');

      // (b) Custom pierceShield:true enemy on_turn_end passive ignores existing shield + seal_rebound + seal_bulwark,
      //     so coach MUST NOT suppress alarm and MUST NOT recommend shield-only skill, while STILL recommending heal!
      const piercePassive: SkillDef = {
        id: 'r150_coach_pierce_eot',
        name: '穿甲寒刃',
        description: '回合末穿盾打击主战。',
        element: 'metal',
        clan: 'seal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 80,
        basePower: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 10, pierceShield: true }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, piercePassive],
      };

      const shieldedVictim = makeUnit(
        'seal_stele',
        'ally_pierce_victim',
        'front',
        {
          hp: 8,
          maxHp: 110,
          shield: 50,
          atk: 4,
          def: 10,
          spd: 30,
          skillIds: ['seal_etch', 'seal_bulwark', 'seal_rebound'],
        },
        customPack,
      );
      const pierceShieldOnlyFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', piercePassive.id],
        party: [shieldedVictim, safeBench],
        content: customPack,
      });
      // Real step() kills victim even if it casts `seal_bulwark` (+22 shield) + `seal_rebound` (+10 shield)!
      const afterPierceBulwark = step(
        pierceShieldOnlyFix.state,
        { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
        customPack,
      );
      expect(afterPierceBulwark.party.members[0]!.hp).toBe(0);

      const pierceShieldHint = resolveBossBattleTacticalHint(
        pierceShieldOnlyFix.state,
        pierceShieldOnlyFix.vm,
        customPack,
      );
      expect(pierceShieldHint).not.toBeNull();
      expect(pierceShieldHint!.stepTag).toBe('回末危急');
      expect(pierceShieldHint!.highlightAction).toBeNull();
      expect(pierceShieldHint!.text).toContain('敌方回末「穿甲寒刃」');
      expect(pierceShieldHint!.text).not.toContain('镇石覆印');
      assertCleanCoachCopy(
        pierceShieldHint!.stepTag,
        pierceShieldHint!.text,
        'pierceShield does not falsely suppress or recommend shield',
      );

      // With a heal skill (`echo_lullaby` +16 heal), real step() survives AND coach recommends [K] 空井安魂!
      const healerVictim = {
        ...shieldedVictim,
        skillIds: ['seal_etch', 'echo_lullaby', 'seal_rebound'],
      };
      const pierceHealFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', piercePassive.id],
        party: [healerVictim, safeBench],
        content: customPack,
      });
      const afterPierceHeal = step(
        pierceHealFix.state,
        { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
        customPack,
      );
      expect(afterPierceHeal.party.members[0]!.hp).toBeGreaterThan(0);

      const pierceHealHint = resolveBossBattleTacticalHint(
        pierceHealFix.state,
        pierceHealFix.vm,
        customPack,
      );
      expect(pierceHealHint).not.toBeNull();
      expect(pierceHealHint!.highlightAction).toBe('skill1');
      expect(pierceHealHint!.text).toContain('敌方回末「穿甲寒刃」');
      expect(pierceHealHint!.text).toContain('空井安魂');
      assertCleanCoachCopy(pierceHealHint!.stepTag, pierceHealHint!.text, 'pierceShield recommends heal');

      // [1646d47f P1-1] Repro Cases A1/A2/1a/1b/2/3/4/E1/E2 + Phase-1 corrode -> Phase-3 pierce:
      // Case A1 & A2: baseShield = 0 + pierceShield passive (14 dmg) -> never suppress via seal_rebound or recommend deadly seal_bulwark
      const unshieldedReboundVictim = makeUnit(
        'seal_stele',
        'ally_pierce_a1',
        'front',
        {
          hp: 14,
          maxHp: 110,
          shield: 0,
          atk: 4,
          def: 10,
          spd: 30,
          skillIds: ['seal_etch', 'seal_bulwark', 'seal_rebound'],
        },
        customPack,
      );
      const caseA1Fix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', piercePassive.id],
        party: [unshieldedReboundVictim, safeBench],
        content: customPack,
      });
      expect(
        step(caseA1Fix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBe(0);
      expect(
        step(caseA1Fix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBe(0);
      const caseA1Hint = resolveBossBattleTacticalHint(caseA1Fix.state, caseA1Fix.vm, customPack);
      expect(caseA1Hint, 'Case A1/A2 must NOT suppress or recommend deadly seal_bulwark').not.toBeNull();
      expect(caseA1Hint!.stepTag).toBe('回末危急');
      expect(caseA1Hint!.highlightAction).toBeNull();
      expect(caseA1Hint!.text).not.toContain('镇石覆印');

      // Case 1a/1b: baseShield = 2 exhausted by 1-stack corrode (2 dmg) + pierce (14 dmg), hp = 14
      const corrodeExhaustVictim = makeUnit(
        'seal_stele',
        'ally_pierce_1ab',
        'front',
        {
          hp: 14,
          maxHp: 110,
          shield: 2,
          atk: 4,
          def: 10,
          spd: 30,
          statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
          skillIds: ['seal_etch', 'seal_bulwark', 'seal_rebound'],
        },
        customPack,
      );
      const case1abFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', piercePassive.id],
        party: [corrodeExhaustVictim, safeBench],
        content: customPack,
      });
      expect(
        step(case1abFix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBe(0);
      expect(
        step(case1abFix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBe(0);
      const case1abHint = resolveBossBattleTacticalHint(case1abFix.state, case1abFix.vm, customPack);
      expect(case1abHint, 'Case 1a/1b must NOT suppress or recommend seal_bulwark').not.toBeNull();
      expect(case1abHint!.stepTag).toBe('回末危急');
      expect(case1abHint!.highlightAction).toBeNull();
      expect(case1abHint!.text).not.toContain('镇石覆印');

      // Case 2/3: baseShield = 4 exhausted by Boss corrode_seep + Escort pierce (14 dmg)
      const pierceEscort = makeUnit(
        'echo_knell',
        'escort_pierce',
        'back',
        {
          hp: 120,
          maxHp: 120,
          atk: 20,
          def: 8,
          spd: 6,
          skillIds: ['seal_bulwark', piercePassive.id],
        },
        customPack,
      );
      const buildCase23 = (hpVal: number, shieldVal: number, skillIds: readonly string[]) => {
        const victim = makeUnit(
          'seal_stele',
          `ally_pierce_23_${hpVal}_${shieldVal}_${skillIds.length}`,
          'front',
          {
            hp: hpVal,
            maxHp: 110,
            shield: shieldVal,
            atk: 4,
            def: 10,
            spd: 30,
            skillIds: [...skillIds],
          },
          customPack,
        );
        const base = buildBossPassiveEotFixture({
          archetypeId: 'f3_abyss',
          bossSpeciesId: 'corrode_abyss',
          bossSkillIds: ['seal_bulwark', 'corrode_seep'],
          party: [victim, safeBench],
          content: customPack,
        });
        const st: RunState = {
          ...base.state,
          battle: {
            ...base.state.battle!,
            enemies: [base.state.battle!.enemies[0]!, pierceEscort],
          },
        };
        return { state: st, vm: projectRunStateToViewModel(st, { content: customPack }) };
      };
      const case23Die = buildCase23(14, 4, ['seal_etch', 'seal_bulwark', 'seal_rebound']);
      expect(
        step(case23Die.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBe(0);
      const case23DieHint = resolveBossBattleTacticalHint(case23Die.state, case23Die.vm, customPack);
      expect(case23DieHint, 'Case 2/3 hp=14 must NOT suppress or recommend seal_bulwark').not.toBeNull();
      expect(case23DieHint!.highlightAction).toBeNull();
      expect(case23DieHint!.text).not.toContain('镇石覆印');

      // With seal_rebound at hp=16, shield=3: seal_rebound blocks corrode_seep leaving 16 > 15 pierce -> real step() survives -> [F2] suppresses!
      const case23ReboundLive = buildCase23(16, 3, ['echo_bell', 'seal_bulwark', 'seal_rebound']);
      expect(
        step(case23ReboundLive.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBeGreaterThan(0);
      expect(
        resolveBossBattleTacticalHint(case23ReboundLive.state, case23ReboundLive.vm, customPack),
      ).toBeNull();

      // Without seal_rebound at hp=16, shield=3: [J] echo_bell spills corrode_seep + pierce = 16 -> dies (hp=0), [K] seal_bulwark blocks corrode_seep and survives pierce (hp=1) -> recommends [K]!
      const case23Live = buildCase23(16, 3, ['echo_bell', 'seal_bulwark']);
      expect(
        step(case23Live.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBe(0);
      expect(
        step(case23Live.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBeGreaterThan(0);
      const case23LiveHint = resolveBossBattleTacticalHint(case23Live.state, case23Live.vm, customPack);
      expect(case23LiveHint, 'Case 2/3 hp=16 shield blocks normal passive and survives pierce').not.toBeNull();
      expect(case23LiveHint!.highlightAction).toBe('skill1');
      expect(case23LiveHint!.text).toContain('镇石覆印');

      // Case 4: baseShield = 5, hp = 16, Boss pierce (14) + pending_echo (8) + Escort pierce2 (7)
      // Baseline kills active during Boss pending_echo BEFORE Escort acts; casting seal_bulwark lets active
      // survive Boss pending_echo only to die to Escort pierce2!
      const piercePassive2: SkillDef = {
        ...piercePassive,
        id: 'test_enemy_eot_pierce_2',
        name: '穿甲余刺',
        effects: [{ kind: 'damage', power: 5, pierceShield: true }],
      };
      const packCase4: ContentPack = {
        ...customPack,
        skills: [...customPack.skills, piercePassive2],
      };
      const escortPierce2 = makeUnit(
        'echo_knell',
        'escort_pierce2',
        'back',
        {
          hp: 120,
          maxHp: 120,
          atk: 20,
          def: 8,
          spd: 6,
          skillIds: ['seal_bulwark', piercePassive2.id],
        },
        packCase4,
      );
      const victimCase4 = makeUnit(
        'seal_stele',
        'ally_pierce_case4',
        'front',
        {
          hp: 16,
          maxHp: 110,
          shield: 5,
          atk: 4,
          def: 10,
          spd: 30,
          skillIds: ['seal_etch', 'seal_bulwark'],
        },
        packCase4,
      );
      const baseCase4 = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', piercePassive.id],
        bossStatuses: [{ id: 'pending_echo', stacks: 8, duration: 1 }],
        party: [victimCase4, safeBench],
        content: packCase4,
      });
      const stateCase4: RunState = {
        ...baseCase4.state,
        battle: {
          ...baseCase4.state.battle!,
          enemies: [baseCase4.state.battle!.enemies[0]!, escortPierce2],
        },
      };
      const vmCase4 = projectRunStateToViewModel(stateCase4, { content: packCase4 });
      expect(
        step(stateCase4, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, packCase4)
          .party.members[0]!.hp,
      ).toBe(0);
      const hintCase4 = resolveBossBattleTacticalHint(stateCase4, vmCase4, packCase4);
      expect(hintCase4, 'Case 4 must NOT recommend deadly seal_bulwark').not.toBeNull();
      expect(hintCase4!.highlightAction).toBeNull();
      expect(hintCase4!.text).not.toContain('镇石覆印');

      // Case E1 (finite strip_shield + normal dmg): casting seal_bulwark genuinely survives -> MUST recommend [K]
      // Case E2 (full strip_shield without power + normal dmg): casting seal_bulwark is stripped to 0 -> MUST NOT recommend [K]
      const finiteStripPassive: SkillDef = {
        ...piercePassive,
        id: 'test_enemy_eot_finite_strip',
        name: '裂盾重压',
        effects: [
          { kind: 'strip_shield', power: 5 },
          { kind: 'damage', power: 35 },
        ],
      };
      const fullStripPassive: SkillDef = {
        ...piercePassive,
        id: 'test_enemy_eot_full_strip',
        name: '碎壁绝杀',
        effects: [
          { kind: 'strip_shield' },
          { kind: 'damage', power: 35 },
        ],
      };
      const packStrip: ContentPack = {
        ...customPack,
        skills: [...customPack.skills, finiteStripPassive, fullStripPassive],
      };
      const stripVictim = makeUnit(
        'seal_stele',
        'ally_strip_e',
        'front',
        {
          hp: 22,
          maxHp: 110,
          shield: 20,
          atk: 4,
          def: 10,
          spd: 30,
          skillIds: ['echo_bell', 'seal_bulwark'],
        },
        packStrip,
      );
      const caseE1Fix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', finiteStripPassive.id],
        party: [stripVictim, safeBench],
        content: packStrip,
      });
      expect(caseE1Fix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(
        step(caseE1Fix.state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, packStrip)
          .party.members[0]!.hp,
      ).toBe(0);
      expect(
        step(caseE1Fix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, packStrip)
          .party.members[0]!.hp,
      ).toBeGreaterThan(0);
      const hintE1 = resolveBossBattleTacticalHint(caseE1Fix.state, caseE1Fix.vm, packStrip);
      expect(hintE1, 'Case E1 finite strip_shield: seal_bulwark genuinely saves').not.toBeNull();
      expect(hintE1!.highlightAction).toBe('skill1');
      expect(hintE1!.text).toContain('镇石覆印');

      const caseE2Fix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', fullStripPassive.id],
        party: [{ ...stripVictim, shield: 0 }, safeBench],
        content: packStrip,
      });
      expect(caseE2Fix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(
        step(caseE2Fix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, packStrip)
          .party.members[0]!.hp,
      ).toBe(0);
      const hintE2 = resolveBossBattleTacticalHint(caseE2Fix.state, caseE2Fix.vm, packStrip);
      expect(hintE2, 'Case E2 full strip_shield: seal_bulwark is stripped to 0 and lethal').not.toBeNull();
      expect(hintE2!.highlightAction).toBeNull();
      expect(hintE2!.text).not.toContain('镇石覆印');

      // Phase-1 corrode lethal baseline (hp = 2, corrode = 1) + Boss pierce (14):
      // Casting seal_bulwark survives Phase-1 corrode then dies to Boss pierce -> MUST NOT recommend seal_bulwark!
      const phase1DieVictim = makeUnit(
        'seal_stele',
        'ally_p1_corrode_p3_pierce',
        'front',
        {
          hp: 2,
          maxHp: 110,
          shield: 0,
          atk: 4,
          def: 10,
          spd: 30,
          statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
          skillIds: ['seal_etch', 'seal_bulwark'],
        },
        customPack,
      );
      const phase1DieFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', piercePassive.id],
        party: [phase1DieVictim, safeBench],
        content: customPack,
      });
      expect(
        step(phase1DieFix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, customPack)
          .party.members[0]!.hp,
      ).toBe(0);
      const phase1DieHint = resolveBossBattleTacticalHint(
        phase1DieFix.state,
        phase1DieFix.vm,
        customPack,
      );
      expect(phase1DieHint).not.toBeNull();
      expect(phase1DieHint!.highlightAction).toBeNull();
      expect(phase1DieHint!.text).not.toContain('镇石覆印');
    });
  });

  describe('(3) Hostile/oversized/redline tooltip fail-closed, single-read TOCTOU & 0-alloc non-lethal parity', () => {
    it('fails closed to 敌方回末被动 on throwing, non-string, oversized, unclosed, control-char, prototype & redline tooltips', () => {
      const activeAlly = makeUnit('echo_eave', 'ally_hostile', 'front', {
        hp: 10,
        maxHp: 100,
        skillIds: ['echo_bell'],
      });
      const safeBench = makeUnit('corrode_moss', 'ally_hostile_b', 'back', {
        hp: 140,
        maxHp: 140,
      });
      const baseFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark'],
        party: [activeAlly, safeBench],
      });

      // 1. Throwing tooltip getter
      const throwingEot = {
        corrodeDamage: 0,
        echoDamage: 0,
        totalDamage: 12,
        netHpDamage: 12,
        lethalRisk: true,
        badgeLabel: '末·致死!',
      };
      Object.defineProperty(throwingEot, 'tooltip', {
        enumerable: true,
        get: () => {
          throw new Error('hostile tooltip');
        },
      });
      const throwingVm = patchActiveUnitView(baseFix.vm, (u) => ({
        ...u,
        eotWarning: throwingEot as unknown as UnitEotWarningView,
      }));
      let throwingHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
      expect(() => {
        throwingHint = resolveBossBattleTacticalHint(baseFix.state, throwingVm, CONTENT_PACK);
      }).not.toThrow();
      expect(throwingHint).not.toBeNull();
      expect(throwingHint!.text).toContain('敌方回末被动');
      assertCleanCoachCopy(throwingHint!.stepTag, throwingHint!.text, 'throwing tooltip');

      // 2. Non-string, oversized, malformed, redline & prototype tooltips
      const hostileTooltips: readonly unknown[] = [
        null,
        undefined,
        42,
        {},
        [],
        Object.create(null),
        '',
        '敌方回末「」12',
        '敌方回末「未闭合12',
        '敌方回末「甲「乙」12',
        'A'.repeat(100_000) + '敌方回末「夜露暗侵」12',
        '敌方回末「' + '夜'.repeat(100_000) + '」12',
        `敌方回末「${FORBIDDEN_DROP_BLOOD}」12`,
        `敌方回末「${FORBIDDEN_STAR}星斩」12`,
        `敌方回末「${FORBIDDEN_IP_PREFIX}ball」12`,
        '敌方回末「HP破防」12',
        '敌方回末「EOT大招」12',
        '敌方回末「__proto__」12',
        '敌方回末「constructor」12',
        '敌方回末「prototype」12',
        '敌方回末「undefined」12',
        '敌方回末「NaN」12',
        '敌方回末「Infinity」12',
        '敌方回末「\x00\x07\x1f」12',
      ];
      for (let i = 0; i < hostileTooltips.length; i += 1) {
        const badTip = hostileTooltips[i];
        const vmBad = patchActiveUnitView(baseFix.vm, (u) => ({
          ...u,
          eotWarning: {
            corrodeDamage: 0,
            echoDamage: 0,
            totalDamage: 12,
            netHpDamage: 12,
            lethalRisk: true,
            badgeLabel: '末·致死!',
            tooltip: badTip as string,
          },
        }));
        const hint = resolveBossBattleTacticalHint(baseFix.state, vmBad, CONTENT_PACK);
        expect(hint, `hostile tooltip #${i}`).not.toBeNull();
        expect(hint!.text, `hostile tooltip #${i}`).toContain('敌方回末被动');
        assertCleanCoachCopy(hint!.stepTag, hint!.text, `hostile tooltip #${i}`);
      }

      // 3. Poisoned 2nd passive name degrades cleanly to `敌方回末「夜露暗侵」等` with zero leakage;
      //    `等` marker, duplicate names, and long 16-char passive name + corrode + echo + skill + bench stay <= 90 chars!
      const poisonedSecondVm = patchActiveUnitView(baseFix.vm, (u) => ({
        ...u,
        eotWarning: {
          corrodeDamage: 0,
          echoDamage: 0,
          totalDamage: 18,
          netHpDamage: 18,
          lethalRisk: true,
          badgeLabel: '末·致死!',
          tooltip: `回合末预计受创 18（敌方回末「夜露暗侵」「__proto__${FORBIDDEN_DROP_BLOOD}」18）`,
        },
      }));
      const poisonedSecondHint = resolveBossBattleTacticalHint(
        baseFix.state,
        poisonedSecondVm,
        CONTENT_PACK,
      );
      expect(poisonedSecondHint).not.toBeNull();
      expect(poisonedSecondHint!.text).toContain('敌方回末「夜露暗侵」等');
      assertCleanCoachCopy(
        poisonedSecondHint!.stepTag,
        poisonedSecondHint!.text,
        'poisoned 2nd passive name',
      );

      const etcVm = patchActiveUnitView(baseFix.vm, (u) => ({
        ...u,
        eotWarning: {
          corrodeDamage: 0,
          echoDamage: 0,
          totalDamage: 24,
          netHpDamage: 24,
          lethalRisk: true,
          badgeLabel: '末·致死!',
          tooltip: '回合末预计受创 24（敌方回末「夜露暗侵」等 24） · 净损 24 气血',
        },
      }));
      const etcHint = resolveBossBattleTacticalHint(baseFix.state, etcVm, CONTENT_PACK);
      expect(etcHint).not.toBeNull();
      expect(etcHint!.text).toContain('敌方回末「夜露暗侵」等');
      assertCleanCoachCopy(etcHint!.stepTag, etcHint!.text, 'etc passive label');

      const healerForBudget = makeUnit('echo_well', 'ally_budget_healer', 'front', {
        hp: 10,
        maxHp: 120,
        skillIds: ['echo_bell', 'echo_lullaby'],
      });
      const budgetFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark'],
        party: [healerForBudget, safeBench],
      });
      const longNameVm = patchActiveUnitView(budgetFix.vm, (u) => ({
        ...u,
        eotWarning: {
          corrodeDamage: 2,
          echoDamage: 2,
          totalDamage: 14,
          netHpDamage: 14,
          lethalRisk: true,
          badgeLabel: '末·致死!',
          tooltip:
            '回合末预计受创 14（侵蚀 2 + 敌方回末「玄溟古渊寒雾凝霜暗蚀秘印诀」10 + 敌方余响 2）',
        },
      }));
      const longNameHint = resolveBossBattleTacticalHint(budgetFix.state, longNameVm, CONTENT_PACK);
      expect(longNameHint).not.toBeNull();
      expect(longNameHint!.highlightAction).toBe('skill1');
      expect(longNameHint!.text).toContain('腐蚀、敌方回末「玄溟古渊寒雾凝霜暗…」与余响');
      assertCleanCoachCopy(longNameHint!.stepTag, longNameHint!.text, 'long passive name budget <=90');
    });

    it('enforces single-read TOCTOU on eotWarning.tooltip (0 reads when passiveDmg===0, 1 read when passiveDmg>0) and <=1 getter read on activeMember/boss, plus 0 Map allocs on non-lethal passive turns', () => {
      const nullProto = Object.create(null) as unknown;
      const baseActive = makeUnit('echo_eave', 'ally_toctou', 'front', {
        hp: 10,
        maxHp: 100,
        shield: 0,
        skillIds: ['echo_bell'],
      });
      const baseBench = makeUnit('corrode_moss', 'ally_toctou_b', 'back', {
        hp: 140,
        maxHp: 140,
      });
      const baseFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [baseActive, baseBench],
      });

      // (a) passiveDmg > 0: tooltip read EXACTLY 1 time; activeMember/boss fields read <= 1 time!
      let tooltipReadsPassive = 0;
      const trackedPassiveEot = {
        corrodeDamage: 0,
        echoDamage: 0,
        totalDamage: 12,
        netHpDamage: 12,
        lethalRisk: true,
        badgeLabel: '末·致死!',
      } as unknown as UnitEotWarningView;
      Object.defineProperty(trackedPassiveEot, 'tooltip', {
        enumerable: true,
        get: () => {
          tooltipReadsPassive += 1;
          return tooltipReadsPassive === 1
            ? '回合末预计受创 12（敌方回末「夜露暗侵」12） · 净损 12 气血'
            : (nullProto as string);
        },
      });
      const reads: Record<string, number> = {};
      const trackOnce = <T extends object, K extends keyof T>(
        obj: T,
        key: K,
        label: string,
        value: T[K],
        flipTo: unknown,
      ): void => {
        reads[label] = 0;
        Object.defineProperty(obj, key, {
          enumerable: true,
          configurable: true,
          get: () => {
            reads[label] = (reads[label] ?? 0) + 1;
            return reads[label] === 1 ? value : (flipTo as T[K]);
          },
        });
      };
      const trackedActive = { ...baseActive };
      trackOnce(trackedActive, 'hp', 'active.hp', baseActive.hp, 0);
      trackOnce(trackedActive, 'maxHp', 'active.maxHp', baseActive.maxHp, -1);
      trackOnce(trackedActive, 'shield', 'active.shield', baseActive.shield, 999);
      trackOnce(trackedActive, 'skillIds', 'active.skillIds', baseActive.skillIds, []);
      trackOnce(trackedActive, 'statuses', 'active.statuses', baseActive.statuses, []);
      const trackedBoss = { ...baseFix.state.battle!.enemies[0]! };
      trackOnce(trackedBoss, 'hp', 'boss.hp', trackedBoss.hp, 0);
      trackOnce(trackedBoss, 'uid', 'boss.uid', trackedBoss.uid, 'bad_uid');
      trackOnce(trackedBoss, 'element', 'boss.element', trackedBoss.element, 'fire');
      trackOnce(trackedBoss, 'skillIds', 'boss.skillIds', trackedBoss.skillIds, []);

      const trackedState: RunState = {
        ...baseFix.state,
        party: { ...baseFix.state.party, members: [trackedActive, baseBench] },
        battle: { ...baseFix.state.battle!, enemies: [trackedBoss] },
      };
      const trackedVm = patchActiveUnitView(baseFix.vm, (u) => ({
        ...u,
        eotWarning: trackedPassiveEot,
      }));
      const passiveHint = resolveBossBattleTacticalHint(trackedState, trackedVm, CONTENT_PACK);
      expect(passiveHint).not.toBeNull();
      expect(passiveHint!.text).toContain('敌方回末「夜露暗侵」');
      expect(tooltipReadsPassive).toBe(1);
      for (const [label, count] of Object.entries(reads)) {
        expect(count, `${label} read <= 1 (got ${count})`).toBeLessThanOrEqual(1);
      }
      expect(reads['boss.skillIds']).toBe(0);

      // (b) passiveDmg === 0: tooltip read 0 times!
      let tooltipReadsZeroPassive = 0;
      const trackedNoPassiveEot = {
        corrodeDamage: 2,
        echoDamage: 10,
        totalDamage: 12,
        netHpDamage: 12,
        lethalRisk: true,
        badgeLabel: '末·致死!',
      } as unknown as UnitEotWarningView;
      Object.defineProperty(trackedNoPassiveEot, 'tooltip', {
        enumerable: true,
        get: () => {
          tooltipReadsZeroPassive += 1;
          return 'should not be read';
        },
      });
      const noPassiveVm = patchActiveUnitView(baseFix.vm, (u) => ({
        ...u,
        eotWarning: trackedNoPassiveEot,
      }));
      const noPassiveHint = resolveBossBattleTacticalHint(baseFix.state, noPassiveVm, CONTENT_PACK);
      expect(noPassiveHint).not.toBeNull();
      expect(noPassiveHint!.text).toContain('腐蚀与余响');
      expect(tooltipReadsZeroPassive).toBe(0);

      // (c) Non-lethal pure enemy on_turn_end passive turn -> null & 0 Map allocations
      const healthyFix = buildBossPassiveEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_abyss',
        bossSkillIds: ['seal_bulwark', 'corrode_seep'],
        party: [{ ...baseActive, hp: 90 }, baseBench],
      });
      expect(healthyFix.vm.battle?.allies[0]?.eotWarning?.totalDamage).toBeGreaterThan(0);
      expect(healthyFix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(false);
      // Warm up CONTENT_PACK WeakMap caches
      resolveBossBattleTacticalHint(healthyFix.state, healthyFix.vm, CONTENT_PACK);

      const OriginalMap = globalThis.Map;
      let mapAllocs = 0;
      globalThis.Map = new Proxy(OriginalMap, {
        construct(target, args, newTarget): Map<unknown, unknown> {
          mapAllocs += 1;
          return Reflect.construct(target, args, newTarget) as Map<unknown, unknown>;
        },
      });
      try {
        expect(
          resolveBossBattleTacticalHint(healthyFix.state, healthyFix.vm, CONTENT_PACK),
        ).toBeNull();
      } finally {
        globalThis.Map = OriginalMap;
      }
      expect(mapAllocs).toBe(0);
    });
  });
});
