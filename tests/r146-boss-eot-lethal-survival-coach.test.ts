import fs from 'node:fs';
import path from 'node:path';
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
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel, UnitEotWarningView, UnitView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE = new RegExp(
  '(?:普攻|\u6389\u8840|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)',
);
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;

function assertCleanCoachCopy(stepTag: string, text: string, label: string): void {
  const combined = `${stepTag} ${text}`;
  expect(findForbiddenTerm(combined), `${label}: forbidden term`).toBeNull();
  expect(combined, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(combined, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(combined, `${label}: star char`).not.toContain('\u2605');
  expect(combined, `${label}: undefined leak`).not.toContain('undefined');
  expect(combined, `${label}: NaN leak`).not.toContain('NaN');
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

interface BossEotFixtureOptions {
  readonly archetypeId?: BossArchetypeId;
  readonly bossSpeciesId?: string;
  readonly bossElement?: CreatureInstance['element'];
  readonly floor?: number;
  readonly phase?: 1 | 2 | 3;
  readonly maxPhases?: 2 | 3;
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossShield?: number;
  readonly bossShieldBroken?: boolean;
  readonly bossWeakness?: number;
  readonly bossStatuses?: CreatureInstance['statuses'];
  readonly bossSkillIds?: readonly string[];
  readonly bossCharge?: NonNullable<BattleState['bossState']>['charge'];
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly escort?: CreatureInstance | null;
  readonly isBoss?: boolean;
  readonly pactAttempts?: number;
  readonly maxPactAttempts?: number;
  readonly pactChanceBp?: number;
  readonly pactConditionMet?: boolean;
  readonly enemyIntents?: BattleState['enemyIntents'];
  readonly skillCooldowns?: Readonly<Record<string, number>>;
  readonly selectedTargetIndex?: number;
  readonly relics?: readonly RelicInstance[];
  readonly relicSynergyMode?: boolean;
  readonly content?: ContentPack;
}

function buildBossEotFixture(opts: BossEotFixtureOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
} {
  const content = opts.content ?? CONTENT_PACK;
  const archetypeId = opts.archetypeId ?? 'f3_kiln';
  const bossSpeciesId = opts.bossSpeciesId ?? 'ember_kiln';
  const base = createRun(14607, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'echo_well' }, { speciesId: 'corrode_moss' }],
    content,
    maxFloors: 5,
  });
  const bossUid = 'boss_r146_0';
  const bossSpecies = content.species.find((s) => s.id === bossSpeciesId);
  const bossMaxHp = opts.bossMaxHp ?? 200;
  const bossHp = opts.bossHp ?? 90;
  const bossShield = opts.bossShield ?? 0;
  const bossShieldBroken = opts.bossShieldBroken ?? true;
  const phase = opts.phase ?? 1;
  const maxPhases = opts.maxPhases ?? 2;
  const boss = makeUnit(
    bossSpeciesId,
    bossUid,
    'front',
    {
      element: opts.bossElement ?? bossSpecies?.element ?? 'earth',
      hp: bossHp,
      maxHp: bossMaxHp,
      shield: bossShield,
      weakness: opts.bossWeakness ?? 0,
      statuses: opts.bossStatuses ? [...opts.bossStatuses] : [],
      ...(opts.bossSkillIds !== undefined ? { skillIds: [...opts.bossSkillIds] } : {}),
      atk: 26,
      def: 14,
      spd: 12,
    },
    content,
  );
  const enemies = opts.escort != null ? [boss, opts.escort] : [boss];
  const activeIndex = opts.activeIndex ?? 0;
  const bondCondition = bossSpecies?.bondCondition ?? { kind: 'shield_broken' as const };
  const conditionMet = opts.pactConditionMet ?? false;

  const battle: BattleState = {
    encounterId: `enc_${archetypeId}`,
    isBoss: opts.isBoss ?? true,
    turn: 5,
    awaitingAction: 'player',
    enemies,
    enemyIntents: opts.enemyIntents ?? [
      {
        actorUid: bossUid,
        skillId: boss.skillIds[0] ?? 'ember_kindle',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 20,
      },
    ],
    enemyShieldBroken: bossShieldBroken,
    brokenEnemyUids: bossShieldBroken ? [bossUid] : [],
    enemyAdvantageHits: 0,
    enemyEnrageStacks: 0,
    skillCooldowns: { ...(opts.skillCooldowns ?? {}) },
    pactAttempts: opts.pactAttempts ?? 2,
    maxPactAttempts: opts.maxPactAttempts ?? 2,
    pactTargetUid: bossUid,
    pactFactors: {
      weakness: boss.weakness,
      sameClanCount: 0,
      hostility: 44,
      chanceBp: opts.pactChanceBp ?? 2200,
      breakdown: { baseBp: 2200, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
      bondCondition,
      conditionMet,
    },
    bossState:
      (opts.isBoss ?? true)
        ? {
            archetypeId,
            bossUid,
            phase,
            maxPhases,
            phaseThresholdsBp: maxPhases === 3 ? [6500, 3000] : [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: opts.bossCharge ?? null,
          }
        : undefined,
  };

  const state: RunState = {
    ...base,
    floor: opts.floor ?? (maxPhases === 3 ? 5 : 3),
    maxFloors: 5,
    phase: 'battle',
    party: {
      ...base.party,
      activeIndex,
      members: [...opts.party],
    },
    ...(opts.relics !== undefined ? { relics: [...opts.relics] } : {}),
    ...(opts.relicSynergyMode !== undefined ? { relicSynergyMode: opts.relicSynergyMode } : {}),
    battle,
  };

  const vm = projectRunStateToViewModel(state, {
    content,
    ...(opts.selectedTargetIndex !== undefined
      ? { selectedTargetIndex: opts.selectedTargetIndex }
      : {}),
  });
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

describe('Wave R146 — Priority 6 回末危急 Boss EoT Lethal Survival Coach', () => {
  it('(a) 1-corrode low-HP lethal EoT bypasses Priority 2 and triggers Priority 6 回末危急 (plus 2-corrode >35% HP lethal case)', () => {
    // 1 stack corrode -> corrodeDamage = floor((1*9+2)/4) = 2. Active HP = 2 -> lethalRisk = true!
    // Priority 2 requires corrode >= 3 or (corrode >= 2 && hp <= 35%), so Priority 2 does NOT fire.
    const activeLowCorrode = makeUnit('echo_eave', 'ally_0', 'front', {
      hp: 2,
      maxHp: 100,
      shield: 0,
      skillIds: ['echo_bell'],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
    });
    const safeBench = makeUnit('corrode_moss', 'ally_1', 'back', {
      hp: 140,
      maxHp: 140,
    });
    const fix1 = buildBossEotFixture({
      party: [activeLowCorrode, safeBench],
    });
    expect(fix1.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);
    expect(fix1.vm.battle?.allies[0]?.eotWarning?.corrodeDamage).toBe(2);
    expect(fix1.vm.battle?.allies[0]?.eotWarning?.echoDamage).toBe(0);

    const hint1 = resolveBossBattleTacticalHint(fix1.state, fix1.vm, CONTENT_PACK);
    expect(hint1).not.toBeNull();
    expect(hint1!.mode).toBe('battle_attack');
    expect(hint1!.stepTag).toBe('回末危急');
    expect(hint1!.highlightAction).toBeNull();
    expect(hint1!.text).toContain('檐鸣兽');
    expect(hint1!.text).toContain('腐蚀');
    expect(hint1!.text).not.toContain('余响');
    expect(hint1!.text).toContain('约 2 净伤致死');
    expect(hint1!.text).toContain('[2]');
    expect(hint1!.text).toContain('苔蚀兽');
    assertCleanCoachCopy(hint1!.stepTag, hint1!.text, '(a) 1-corrode low-HP lethal');

    // 2 stacks corrode -> corrodeDamage = 5. Active HP = 5, maxHp = 10 (50% > 35%) -> Priority 2 skips, Priority 6 fires!
    const activeTwoCorrodeHighPct = makeUnit('echo_eave', 'ally_2c', 'front', {
      hp: 5,
      maxHp: 10,
      shield: 0,
      skillIds: ['echo_bell'],
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
    });
    const fix2 = buildBossEotFixture({
      party: [activeTwoCorrodeHighPct, safeBench],
    });
    expect(fix2.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);
    expect(fix2.vm.battle?.allies[0]?.eotWarning?.corrodeDamage).toBe(5);
    const hint2 = resolveBossBattleTacticalHint(fix2.state, fix2.vm, CONTENT_PACK);
    expect(hint2).not.toBeNull();
    expect(hint2!.stepTag).toBe('回末危急');
    expect(hint2!.text).toContain('约 5 净伤致死');
    assertCleanCoachCopy(hint2!.stepTag, hint2!.text, '(a) 2-corrode >35% HP lethal');
  });

  it('(b) 0-corrode heavy Boss pending_echo lethal EoT via real projectRunStateToViewModel reports 余响 and net HP damage after shield', () => {
    const activeEchoVictim = makeUnit('echo_eave', 'ally_0', 'front', {
      hp: 20,
      maxHp: 120,
      shield: 8,
      skillIds: ['echo_bell'],
      statuses: [], // 0 corrode!
    });
    const safeBench = makeUnit('corrode_moss', 'ally_1', 'back', {
      hp: 140,
      maxHp: 140,
    });
    // Boss pending_echo = 30 -> 8 absorbed by shield -> netHpDamage = 22 >= 20 -> lethal!
    const fix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 30, duration: 1 }],
      party: [activeEchoVictim, safeBench],
    });
    expect(fix.vm.battle?.allies[0]?.eotWarning).toBeDefined();
    expect(fix.vm.battle?.allies[0]?.eotWarning?.corrodeDamage).toBe(0);
    expect(fix.vm.battle?.allies[0]?.eotWarning?.echoDamage).toBe(30);
    expect(fix.vm.battle?.allies[0]?.eotWarning?.netHpDamage).toBe(22);
    expect(fix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);

    const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.mode).toBe('battle_attack');
    expect(hint!.stepTag).toBe('回末危急');
    expect(hint!.highlightAction).toBeNull();
    expect(hint!.text).toContain('余响');
    expect(hint!.text).not.toContain('腐蚀');
    expect(hint!.text).toContain('约 22 净伤致死');
    expect(hint!.text).toContain('建议按 [2] 切出「苔蚀兽」换阵止损！');
    assertCleanCoachCopy(hint!.stepTag, hint!.text, '(b) 0-corrode heavy Boss pending_echo');
  });

  it('(c) combined corrode + pending_echo lethal EoT reports 腐蚀与余响, plus fallback source & netDmg handling', () => {
    const activeBoth = makeUnit('echo_eave', 'ally_0', 'front', {
      hp: 20,
      maxHp: 120,
      shield: 0,
      skillIds: ['echo_bell'],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }], // corrodeDamage = 2
    });
    const safeBench = makeUnit('corrode_moss', 'ally_1', 'back', {
      hp: 140,
      maxHp: 140,
    });
    const fix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }], // echoDamage = 20
      party: [activeBoth, safeBench],
    });
    expect(fix.vm.battle?.allies[0]?.eotWarning?.corrodeDamage).toBe(2);
    expect(fix.vm.battle?.allies[0]?.eotWarning?.echoDamage).toBe(20);
    expect(fix.vm.battle?.allies[0]?.eotWarning?.netHpDamage).toBe(22);
    expect(fix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);

    const hint = resolveBossBattleTacticalHint(fix.state, fix.vm, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('回末危急');
    expect(hint!.text).toContain('腐蚀与余响');
    expect(hint!.text).toContain('约 22 净伤致死');
    assertCleanCoachCopy(hint!.stepTag, hint!.text, '(c) combined corrode + pending_echo');

    // Synthetic custom/passive EoT with 0 corrodeDamage, 0 echoDamage, 0 net/total -> 回合末伤害 + 致死风险
    const customVm = patchActiveUnitView(fix.vm, (u) => ({
      ...u,
      eotWarning: {
        corrodeDamage: 0,
        echoDamage: 0,
        totalDamage: 0,
        netHpDamage: 0,
        lethalRisk: true,
        badgeLabel: '末·致死!',
        tooltip: '自定义回合末伤害',
      },
    }));
    const customHint = resolveBossBattleTacticalHint(fix.state, customVm, CONTENT_PACK);
    expect(customHint).not.toBeNull();
    expect(customHint!.stepTag).toBe('回末危急');
    expect(customHint!.text).toContain('回合末伤害');
    expect(customHint!.text).toContain('致死风险');
    assertCleanCoachCopy(customHint!.stepTag, customHint!.text, '(c) fallback custom EoT');

    // NaN netHpDamage falls back to finite positive totalDamage
    const fallbackTotalVm = patchActiveUnitView(fix.vm, (u) => ({
      ...u,
      eotWarning: {
        corrodeDamage: 0,
        echoDamage: 18,
        totalDamage: 18,
        netHpDamage: Number.NaN,
        lethalRisk: true,
        badgeLabel: '末·致死!',
        tooltip: '余响',
      },
    }));
    const fallbackTotalHint = resolveBossBattleTacticalHint(fix.state, fallbackTotalVm, CONTENT_PACK);
    expect(fallbackTotalHint).not.toBeNull();
    expect(fallbackTotalHint!.text).toContain('约 18 净伤致死');
    assertCleanCoachCopy(fallbackTotalHint!.stepTag, fallbackTotalHint!.text, '(c) totalDamage fallback');
  });

  it('(d) recommends ready active heal/shield/detonate-shield/legacy skills with highlightAction and excludes cooldown/charge/hp_pct/stack/slot-cap blocked skills', () => {
    const safeBench = makeUnit('corrode_moss', 'ally_safe', 'back', { hp: 140, maxHp: 140 });

    // 1. Ready heal skill on [K] (`echo_lullaby`) with safe bench -> highlights skill1 + includes safe bench option
    const healerActive = makeUnit('echo_well', 'ally_healer', 'front', {
      hp: 18,
      maxHp: 110,
      shield: 0,
      skillIds: ['echo_bell', 'echo_lullaby'], // [J] dmg-only, [K] heal 16
    });
    const healFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      party: [healerActive, safeBench],
    });
    const healHint = resolveBossBattleTacticalHint(healFix.state, healFix.vm, CONTENT_PACK);
    expect(healHint).not.toBeNull();
    expect(healHint!.stepTag).toBe('回末危急');
    expect(healHint!.highlightAction).toBe('skill1');
    expect(healHint!.text).toContain('[K]');
    expect(healHint!.text).toContain('空井安魂');
    expect(healHint!.text).toContain('回复稳线');
    expect(healHint!.text).toContain('[2]');
    expect(healHint!.text).toContain('苔蚀兽');
    assertCleanCoachCopy(healHint!.stepTag, healHint!.text, '(d1) ready heal + safe bench');

    // 2. Ready shield skill on [K] (`seal_bulwark`) as sole survivor -> highlights skill1, NO bench/换阵 tail
    const shieldSolo = makeUnit('seal_stele', 'ally_shield', 'front', {
      hp: 15,
      maxHp: 120,
      shield: 0,
      skillIds: ['echo_bell', 'seal_bulwark'],
    });
    const shieldFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [shieldSolo],
    });
    const shieldHint = resolveBossBattleTacticalHint(shieldFix.state, shieldFix.vm, CONTENT_PACK);
    expect(shieldHint).not.toBeNull();
    expect(shieldHint!.stepTag).toBe('回末危急');
    expect(shieldHint!.highlightAction).toBe('skill1');
    expect(shieldHint!.text).toContain('[K]');
    expect(shieldHint!.text).toContain('镇石覆印');
    expect(shieldHint!.text).toContain('叠盾稳线');
    expect(shieldHint!.text).not.toContain('换阵');
    expect(shieldHint!.text).not.toMatch(/\[[123]\]/);
    assertCleanCoachCopy(shieldHint!.stepTag, shieldHint!.text, '(d2) ready shield solo');

    // 3. Cooldown-blocked heal skill -> excluded, falls back to safe bench swap
    const cdFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      party: [healerActive, safeBench],
      skillCooldowns: { [`${healerActive.uid}:echo_lullaby`]: 2 },
    });
    const cdHint = resolveBossBattleTacticalHint(cdFix.state, cdFix.vm, CONTENT_PACK);
    expect(cdHint).not.toBeNull();
    expect(cdHint!.stepTag).toBe('回末危急');
    expect(cdHint!.highlightAction).toBeNull();
    expect(cdHint!.text).not.toContain('空井安魂');
    expect(cdHint!.text).toContain('建议按 [2] 切出「苔蚀兽」换阵止损！');

    // 4. Charge-blocked heal+detonate-shield skill (`ember_char` costs 1 charge)
    const emberNoCharge = makeUnit('ember_candle', 'ally_ember_0', 'front', {
      hp: 15,
      maxHp: 110,
      charge: 0,
      skillIds: ['echo_bell', 'ember_char'],
      statuses: [{ id: 'ember', stacks: 3, duration: 2 }],
    });
    const noChargeFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [emberNoCharge, safeBench],
    });
    const noChargeHint = resolveBossBattleTacticalHint(noChargeFix.state, noChargeFix.vm, CONTENT_PACK);
    expect(noChargeHint).not.toBeNull();
    expect(noChargeHint!.highlightAction).toBeNull();
    expect(noChargeHint!.text).not.toContain('焦木续烬');

    // Same unit WITH 1 charge + 3 ember stacks -> recommends [K] 焦木续烬 with 回复叠盾稳线!
    const emberReady = { ...emberNoCharge, charge: 1 };
    const emberReadyFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [emberReady],
    });
    const emberReadyHint = resolveBossBattleTacticalHint(
      emberReadyFix.state,
      emberReadyFix.vm,
      CONTENT_PACK,
    );
    expect(emberReadyHint).not.toBeNull();
    expect(emberReadyHint!.highlightAction).toBe('skill1');
    expect(emberReadyHint!.text).toContain('焦木续烬');
    expect(emberReadyHint!.text).toContain('回复叠盾稳线');

    // 5. detonate_status (bonusEffect: 'shield') skill (`seal_aegis`, needs >=2 seal stacks on target)
    const aegisAlly = makeUnit('seal_stele', 'ally_aegis', 'front', {
      hp: 15,
      maxHp: 120,
      skillIds: ['echo_bell', 'seal_aegis'],
    });
    const aegisNoSealFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [aegisAlly],
    });
    const aegisNoSealHint = resolveBossBattleTacticalHint(
      aegisNoSealFix.state,
      aegisNoSealFix.vm,
      CONTENT_PACK,
    );
    expect(aegisNoSealHint).not.toBeNull();
    expect(aegisNoSealHint!.highlightAction).toBeNull();
    expect(aegisNoSealHint!.text).not.toContain('金箓引盾');

    const aegisReadyFix = buildBossEotFixture({
      bossStatuses: [
        { id: 'pending_echo', stacks: 20, duration: 1 },
        { id: 'seal', stacks: 2, duration: 2 },
      ],
      party: [aegisAlly],
    });
    const aegisReadyHint = resolveBossBattleTacticalHint(
      aegisReadyFix.state,
      aegisReadyFix.vm,
      CONTENT_PACK,
    );
    expect(aegisReadyHint).not.toBeNull();
    expect(aegisReadyHint!.highlightAction).toBe('skill1');
    expect(aegisReadyHint!.text).toContain('金箓引盾');
    expect(aegisReadyHint!.text).toContain('叠盾稳线');

    // 6. hp_pct cost check (`ember_sear`: costs 10% maxHp, grants 14 shield)
    // At hp = 10, maxHp = 100 -> hpCost = 10 -> hp <= hpCost -> BLOCKED (would kill caster!)
    const hpPctBlocked = makeUnit('ember_candle', 'ally_hppct_bad', 'front', {
      hp: 10,
      maxHp: 100,
      skillIds: ['echo_bell', 'ember_sear'],
    });
    const hpPctBlockedFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [hpPctBlocked],
    });
    const hpPctBlockedHint = resolveBossBattleTacticalHint(
      hpPctBlockedFix.state,
      hpPctBlockedFix.vm,
      CONTENT_PACK,
    );
    expect(hpPctBlockedHint).not.toBeNull();
    expect(hpPctBlockedHint!.highlightAction).toBeNull();
    expect(hpPctBlockedHint!.text).not.toContain('燃血炙锋');

    // At hp = 15, maxHp = 100 -> hpCost = 10 -> postCostHp = 5 + 14 shield = 19 <= 20 echo -> STILL LETHAL, excluded!
    const hpPctStillLethal = { ...hpPctBlocked, hp: 15 };
    const hpPctStillLethalFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [hpPctStillLethal],
    });
    const hpPctStillLethalHint = resolveBossBattleTacticalHint(
      hpPctStillLethalFix.state,
      hpPctStillLethalFix.vm,
      CONTENT_PACK,
    );
    expect(hpPctStillLethalHint).not.toBeNull();
    expect(hpPctStillLethalHint!.highlightAction).toBeNull();
    expect(hpPctStillLethalHint!.text).not.toContain('燃血炙锋');

    // At hp = 17, maxHp = 100 -> hpCost = 10 -> postCostHp = 7 + 14 shield = 21 > 20 echo -> SURVIVES with 1 HP!
    const hpPctOk = { ...hpPctBlocked, hp: 17 };
    const hpPctOkFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [hpPctOk],
    });
    const hpPctOkHint = resolveBossBattleTacticalHint(
      hpPctOkFix.state,
      hpPctOkFix.vm,
      CONTENT_PACK,
    );
    expect(hpPctOkHint).not.toBeNull();
    expect(hpPctOkHint!.highlightAction).toBe('skill1');
    expect(hpPctOkHint!.text).toContain('燃血炙锋');
    expect(hpPctOkHint!.text).toContain('叠盾稳线');

    // 7. Active skill slot cap (4th active skill ignored; passive in index 0 does NOT eat slot so 3rd active [L] IS found!)
    const cappedActive = makeUnit('echo_well', 'ally_cap', 'front', {
      hp: 15,
      maxHp: 110,
      skillIds: ['echo_bell', 'seal_shackle', 'ember_furnace', 'echo_lullaby'], // 4th active slot!
    });
    const capFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      party: [cappedActive],
    });
    const capHint = resolveBossBattleTacticalHint(capFix.state, capFix.vm, CONTENT_PACK);
    expect(capHint).not.toBeNull();
    expect(capHint!.highlightAction).toBeNull();
    expect(capHint!.text).not.toContain('空井安魂');

    const passiveThenL = makeUnit('echo_well', 'ally_slot_l', 'front', {
      hp: 15,
      maxHp: 110,
      skillIds: ['echo_wind', 'echo_bell', 'seal_shackle', 'echo_lullaby'], // non-defensive passive + 3 actives -> [L]
    });
    const slotLFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      party: [passiveThenL],
    });
    const slotLHint = resolveBossBattleTacticalHint(slotLFix.state, slotLFix.vm, CONTENT_PACK);
    expect(slotLHint).not.toBeNull();
    expect(slotLHint!.highlightAction).toBe('skill2');
    expect(slotLHint!.text).toContain('[L]');
    expect(slotLHint!.text).toContain('空井安魂');

    // 8. Legacy skill (`effect: 'heal'` with positive power, no `effects` array) & omitted ContentPack fallback
    const legacyHealSkill: SkillDef = {
      id: 'r146_legacy_heal',
      name: '古泉回春',
      description: '恢复自身气血',
      element: 'water',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 18,
      cost: { type: 'none', amount: 0 },
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, legacyHealSkill],
    };
    const legacyUnit = makeUnit(
      'echo_well',
      'ally_legacy',
      'front',
      { hp: 12, maxHp: 110, skillIds: ['echo_bell', legacyHealSkill.id] },
      customPack,
    );
    const legacyFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      party: [legacyUnit],
      content: customPack,
    });
    const legacyHint = resolveBossBattleTacticalHint(legacyFix.state, legacyFix.vm, customPack);
    expect(legacyHint).not.toBeNull();
    expect(legacyHint!.highlightAction).toBe('skill1');
    expect(legacyHint!.text).toContain('古泉回春');
    expect(legacyHint!.text).toContain('回复稳线');

    // Omitted ContentPack fallback uses projected SkillSlotView metadata
    const noPackHint = resolveBossBattleTacticalHint(healFix.state, healFix.vm, undefined);
    expect(noPackHint).not.toBeNull();
    expect(noPackHint!.stepTag).toBe('回末危急');
    expect(noPackHint!.highlightAction).toBe('skill1');
    expect(noPackHint!.text).toContain('空井安魂');
  });

  it('(e) safe bench swap prefers uncountered living bench, skips fainted bench, and strictly skips lethalRisk bench', () => {
    const activeDoomed = makeUnit('echo_eave', 'ally_0', 'front', {
      hp: 10,
      maxHp: 120,
      skillIds: ['echo_bell'],
    });
    // Boss is Earth (`ember_kiln` P1): Earth counters Water (土克水), does NOT counter Wood (corrode_moss)
    const counteredWaterBench = makeUnit('echo_well', 'ally_countered', 'back', {
      hp: 140,
      maxHp: 140,
    });
    const uncounteredWoodBench = makeUnit('corrode_moss', 'ally_uncountered', 'back', {
      hp: 140,
      maxHp: 140,
    });

    // 1. Prefers uncountered [3] over countered [2]
    const preferFix = buildBossEotFixture({
      bossElement: 'earth',
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      party: [activeDoomed, counteredWaterBench, uncounteredWoodBench],
    });
    expect(preferFix.vm.party[1]?.switchForecast?.lethalRisk).toBe(false);
    expect(preferFix.vm.party[2]?.switchForecast?.lethalRisk).toBe(false);
    const preferHint = resolveBossBattleTacticalHint(preferFix.state, preferFix.vm, CONTENT_PACK);
    expect(preferHint).not.toBeNull();
    expect(preferHint!.stepTag).toBe('回末危急');
    expect(preferHint!.highlightAction).toBeNull();
    expect(preferHint!.text).toContain('建议按 [3] 切出「苔蚀兽」换阵止损！');
    expect(preferHint!.text).not.toContain('[2]');
    assertCleanCoachCopy(preferHint!.stepTag, preferHint!.text, '(e1) prefer uncountered bench');

    // 2. Skips fainted [2] and picks living [3]
    const faintedBench = makeUnit('corrode_moss', 'ally_dead', 'back', { hp: 0, maxHp: 140 });
    const skipFaintedFix = buildBossEotFixture({
      bossElement: 'earth',
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      party: [activeDoomed, faintedBench, counteredWaterBench],
    });
    const skipFaintedHint = resolveBossBattleTacticalHint(
      skipFaintedFix.state,
      skipFaintedFix.vm,
      CONTENT_PACK,
    );
    expect(skipFaintedHint).not.toBeNull();
    expect(skipFaintedHint!.text).toContain('建议按 [3] 切出「井鸣兽」换阵止损！');
    expect(skipFaintedHint!.text).not.toContain('[2]');

    // 3. Strictly skips lethalRisk:true uncountered [2] and falls back to safe (even if countered) [3]
    const lethalWoodBench = makeUnit('corrode_moss', 'ally_lethal_bench', 'back', {
      hp: 3,
      maxHp: 140,
      shield: 0,
    });
    const heavyIntent: BattleState['enemyIntents'] = [
      {
        actorUid: 'boss_r146_0',
        skillId: 'ember_molten',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 65,
      },
    ];
    const skipLethalFix = buildBossEotFixture({
      bossElement: 'earth',
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      enemyIntents: heavyIntent,
      party: [activeDoomed, lethalWoodBench, counteredWaterBench],
    });
    expect(skipLethalFix.vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(skipLethalFix.vm.party[2]?.switchForecast?.lethalRisk).toBe(false);
    const skipLethalHint = resolveBossBattleTacticalHint(
      skipLethalFix.state,
      skipLethalFix.vm,
      CONTENT_PACK,
    );
    expect(skipLethalHint).not.toBeNull();
    expect(skipLethalHint!.text).toContain('建议按 [3] 切出「井鸣兽」换阵止损！');
    expect(skipLethalHint!.text).not.toContain('[2]');
    assertCleanCoachCopy(skipLethalHint!.stepTag, skipLethalHint!.text, '(e3) skip lethal bench');
  });

  it('(f) sole survivor and all-bench-lethal fallback strictly omit 换阵 and [1/2/3]', () => {
    const activeDoomed = makeUnit('echo_eave', 'ally_solo', 'front', {
      hp: 10,
      maxHp: 120,
      skillIds: ['echo_bell'],
    });

    // 1. Sole survivor (1-member party)
    const soloFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      party: [activeDoomed],
    });
    const soloHint = resolveBossBattleTacticalHint(soloFix.state, soloFix.vm, CONTENT_PACK);
    expect(soloHint).not.toBeNull();
    expect(soloHint!.mode).toBe('battle_attack');
    expect(soloHint!.stepTag).toBe('回末危急');
    expect(soloHint!.highlightAction).toBeNull();
    expect(soloHint!.text).toContain('尽力输出收尾或争取结契');
    expect(soloHint!.text).not.toContain('换阵');
    expect(soloHint!.text).not.toMatch(/\[[123](?:\/[123])*\]/);
    assertCleanCoachCopy(soloHint!.stepTag, soloHint!.text, '(f1) sole survivor');

    // 2. All living bench allies have switchForecast.lethalRisk === true
    const lethalBench1 = makeUnit('echo_well', 'ally_lb1', 'back', { hp: 2, maxHp: 110, shield: 0 });
    const lethalBench2 = makeUnit('corrode_moss', 'ally_lb2', 'back', { hp: 2, maxHp: 110, shield: 0 });
    const heavyIntent: BattleState['enemyIntents'] = [
      {
        actorUid: 'boss_r146_0',
        skillId: 'ember_molten',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 70,
      },
    ];
    const allLethalFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 24, duration: 1 }],
      enemyIntents: heavyIntent,
      party: [activeDoomed, lethalBench1, lethalBench2],
    });
    expect(allLethalFix.vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(allLethalFix.vm.party[2]?.switchForecast?.lethalRisk).toBe(true);
    const allLethalHint = resolveBossBattleTacticalHint(
      allLethalFix.state,
      allLethalFix.vm,
      CONTENT_PACK,
    );
    expect(allLethalHint).not.toBeNull();
    expect(allLethalHint!.stepTag).toBe('回末危急');
    expect(allLethalHint!.highlightAction).toBeNull();
    expect(allLethalHint!.text).toContain('尽力输出收尾或争取结契');
    expect(allLethalHint!.text).not.toContain('换阵');
    expect(allLethalHint!.text).not.toMatch(/\[[123](?:\/[123])*\]/);
    assertCleanCoachCopy(allLethalHint!.stepTag, allLethalHint!.text, '(f2) all bench lethal');
  });

  it('(g) non-lethal EoT stays null (0 Map allocations), Priorities 0.5-5 win over Priority 6, and non-boss/dead-boss stay null', () => {
    const activeHealthy = makeUnit('echo_eave', 'ally_ok', 'front', {
      hp: 80,
      maxHp: 120,
      skillIds: ['echo_bell'],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
    });
    const safeBench = makeUnit('echo_well', 'ally_b', 'back', { hp: 140, maxHp: 140 });

    // 1. Non-lethal EoT -> returns null AND allocates zero Maps
    const nonLethalFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }], // total 12 < 80 HP
      party: [activeHealthy, safeBench],
    });
    expect(nonLethalFix.vm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(false);
    // Warm up CONTENT_PACK WeakMap caches
    resolveBossBattleTacticalHint(nonLethalFix.state, nonLethalFix.vm, CONTENT_PACK);
    const OriginalMap = globalThis.Map;
    let mapAllocs = 0;
    globalThis.Map = new Proxy(OriginalMap, {
      construct(target, argArray, newTarget) {
        mapAllocs += 1;
        return Reflect.construct(target, argArray, newTarget);
      },
    });
    try {
      expect(
        resolveBossBattleTacticalHint(nonLethalFix.state, nonLethalFix.vm, CONTENT_PACK),
      ).toBeNull();
    } finally {
      globalThis.Map = OriginalMap;
    }
    expect(mapAllocs).toBe(0);

    // Common lethal active unit for precedence checks
    const activeLethal = makeUnit('echo_eave', 'ally_lethal', 'front', {
      hp: 15,
      maxHp: 120,
      skillIds: ['echo_bell'],
    });
    const lethalEcho = [{ id: 'pending_echo', stacks: 30, duration: 1 }];

    // 2. Priority 0.5 (Boss charging) still wins
    const p05Fix = buildBossEotFixture({
      bossStatuses: lethalEcho,
      bossCharge: {
        ultimateId: 'kiln_meltdown',
        element: 'fire',
        targetRow: 'all',
        basePower: 30,
        pierceShield: false,
        remainingTurns: 1,
        totalTurns: 1,
        interruptKinds: ['counter_element'],
        backlashDamageBp: 1000,
        backlashWeakness: 1,
        backlashVulnerable: 1,
      },
      party: [activeLethal, safeBench],
    });
    expect(resolveBossBattleTacticalHint(p05Fix.state, p05Fix.vm, CONTENT_PACK)?.stepTag).toBe(
      '蓄力打断',
    );

    // 3. Priority 1 (Boss intact shield) still wins
    const p1Fix = buildBossEotFixture({
      bossShield: 25,
      bossShieldBroken: false,
      bossStatuses: lethalEcho,
      party: [activeLethal, safeBench],
    });
    expect(resolveBossBattleTacticalHint(p1Fix.state, p1Fix.vm, CONTENT_PACK)?.stepTag).toBe(
      '镇守破盾',
    );

    // 4. Priority 2 (3-stack corrode) still wins
    const p2Fix = buildBossEotFixture({
      bossStatuses: lethalEcho,
      party: [
        { ...activeLethal, statuses: [{ id: 'corrode', stacks: 3, duration: 2 }] },
        safeBench,
      ],
    });
    expect(resolveBossBattleTacticalHint(p2Fix.state, p2Fix.vm, CONTENT_PACK)?.stepTag).toBe(
      '镇守腐毒',
    );

    // 5. Priority 3 (Boss shield broken + pact condition met) still wins
    const p3Fix = buildBossEotFixture({
      bossShield: 0,
      bossShieldBroken: true,
      bossStatuses: lethalEcho,
      phase: 2,
      maxPhases: 2,
      pactAttempts: 0,
      maxPactAttempts: 2,
      pactConditionMet: true,
      pactChanceBp: 4500,
      party: [activeLethal, safeBench],
    });
    expect(resolveBossBattleTacticalHint(p3Fix.state, p3Fix.vm, CONTENT_PACK)?.stepTag).toBe(
      '破盾契机',
    );

    // 6. Priority 4 (Boss re-condensed shield after prior break) still wins
    const p4Fix = buildBossEotFixture({
      bossShield: 20,
      bossShieldBroken: true,
      bossStatuses: lethalEcho,
      party: [activeLethal, safeBench],
    });
    expect(resolveBossBattleTacticalHint(p4Fix.state, p4Fix.vm, CONTENT_PACK)?.stepTag).toBe(
      '镇守破盾',
    );

    // 7. Priority 5 (Phase 2 shifted fire Boss countering metal active with safe water bench) still wins
    const p5Fix = buildBossEotFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossShield: 0,
      bossShieldBroken: false,
      bossStatuses: lethalEcho,
      party: [activeLethal, safeBench],
    });
    expect(resolveBossBattleTacticalHint(p5Fix.state, p5Fix.vm, CONTENT_PACK)?.stepTag).toBe(
      '转阶换阵',
    );

    // 8. Non-boss battle -> null
    const nonBossFix = buildBossEotFixture({
      isBoss: false,
      bossStatuses: lethalEcho,
      party: [activeLethal, safeBench],
    });
    expect(
      resolveBossBattleTacticalHint(nonBossFix.state, nonBossFix.vm, CONTENT_PACK),
    ).toBeNull();

    // 9. Dead Boss (hp: 0) with living escort -> null
    const livingEscort = makeUnit('corrode_rust', 'escort_0', 'back', {
      hp: 60,
      maxHp: 60,
      statuses: lethalEcho,
    });
    const deadBossFix = buildBossEotFixture({
      bossHp: 0,
      escort: livingEscort,
      party: [activeLethal, safeBench],
    });
    expect(
      resolveBossBattleTacticalHint(deadBossFix.state, deadBossFix.vm, CONTENT_PACK),
    ).toBeNull();
  });

  it('(h) hostile throwing/flipping getters (eotWarning, skills, effects, cost, members, switchForecast, sparse arrays) & static redlines', () => {
    const nullProto = Object.create(null) as unknown;
    const activeAlly = makeUnit('echo_well', 'ally_hostile', 'front', {
      hp: 12,
      maxHp: 110,
      skillIds: ['echo_bell', 'echo_lullaby'],
    });
    const safeBench = makeUnit('corrode_moss', 'ally_safe_h', 'back', {
      hp: 140,
      maxHp: 140,
    });
    const baseFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 25, duration: 1 }],
      party: [activeAlly, safeBench],
    });

    // 1. Single-read TOCTOU counters on eotWarning + every field (flipping to null-proto on read #2!)
    const reads = {
      eotWarning: 0,
      lethalRisk: 0,
      corrodeDamage: 0,
      echoDamage: 0,
      netHpDamage: 0,
      totalDamage: 0,
    };
    const trackedEot = {} as UnitEotWarningView;
    Object.defineProperties(trackedEot, {
      lethalRisk: {
        enumerable: true,
        get: () => {
          reads.lethalRisk += 1;
          return reads.lethalRisk === 1 ? true : (nullProto as boolean);
        },
      },
      corrodeDamage: {
        enumerable: true,
        get: () => {
          reads.corrodeDamage += 1;
          return reads.corrodeDamage === 1 ? 2 : (nullProto as number);
        },
      },
      echoDamage: {
        enumerable: true,
        get: () => {
          reads.echoDamage += 1;
          return reads.echoDamage === 1 ? 23 : (nullProto as number);
        },
      },
      netHpDamage: {
        enumerable: true,
        get: () => {
          reads.netHpDamage += 1;
          return reads.netHpDamage === 1 ? 25 : (nullProto as number);
        },
      },
      totalDamage: {
        enumerable: true,
        get: () => {
          reads.totalDamage += 1;
          return reads.totalDamage === 1 ? 25 : (nullProto as number);
        },
      },
      badgeLabel: { enumerable: true, value: '末·致死!' },
      tooltip: { enumerable: true, value: '致死' },
    });
    const toctouVm = patchActiveUnitView(baseFix.vm, (u) => {
      const cloned = { ...u };
      Object.defineProperty(cloned, 'eotWarning', {
        enumerable: true,
        configurable: true,
        get: () => {
          reads.eotWarning += 1;
          return reads.eotWarning === 1 ? trackedEot : (nullProto as UnitEotWarningView);
        },
      });
      return cloned;
    });
    let toctouHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      toctouHint = resolveBossBattleTacticalHint(baseFix.state, toctouVm, CONTENT_PACK);
    }).not.toThrow();
    expect(reads.eotWarning).toBe(1);
    expect(reads.lethalRisk).toBe(1);
    expect(reads.corrodeDamage).toBe(1);
    expect(reads.echoDamage).toBe(1);
    expect(reads.netHpDamage).toBe(1);
    expect(reads.totalDamage).toBe(1);
    expect(toctouHint).not.toBeNull();
    expect(toctouHint!.stepTag).toBe('回末危急');
    expect(toctouHint!.text).toContain('腐蚀与余响');
    expect(toctouHint!.text).toContain('约 25 净伤致死');

    // 2. Throwing getter on activeViewGlobal.eotWarning & non-object/array eotWarning -> null, 0 throws
    const throwEotVm = patchActiveUnitView(baseFix.vm, (u) => {
      const cloned = { ...u };
      Object.defineProperty(cloned, 'eotWarning', {
        enumerable: true,
        configurable: true,
        get: () => {
          throw new Error('hostile eotWarning');
        },
      });
      return cloned;
    });
    expect(() => resolveBossBattleTacticalHint(baseFix.state, throwEotVm, CONTENT_PACK)).not.toThrow();
    expect(resolveBossBattleTacticalHint(baseFix.state, throwEotVm, CONTENT_PACK)).toBeNull();

    for (const badEot of [null, undefined, [], 42, 'lethal'] as unknown[]) {
      const badVm = patchActiveUnitView(baseFix.vm, (u) => ({
        ...u,
        eotWarning: badEot as UnitEotWarningView,
      }));
      expect(resolveBossBattleTacticalHint(baseFix.state, badVm, CONTENT_PACK)).toBeNull();
    }

    // 3. Throwing getters on skills, def.effects, def.cost, switchForecast + sparse members + non-string skillId/name
    const throwingEffectSkill: SkillDef = {
      id: 'r146_throw_eff',
      name: '裂镜护佑',
      description: '异常词条',
      element: 'water',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 15,
      cost: { type: 'none', amount: 0 },
    };
    Object.defineProperty(throwingEffectSkill, 'effects', {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile effects');
      },
    });
    const throwingCostSkill: SkillDef = {
      id: 'r146_throw_cost',
      name: '碎费护盾',
      description: '异常消耗',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 20,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 20 }],
    };
    Object.defineProperty(throwingCostSkill, 'cost', {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile cost');
      },
    });
    const hostilePack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, throwingEffectSkill, throwingCostSkill],
    };

    const sparseSkillIds = new Array<string>(3);
    sparseSkillIds[0] = throwingEffectSkill.id;
    sparseSkillIds[1] = 999 as unknown as string;
    sparseSkillIds[2] = throwingCostSkill.id;
    const hostileActive = makeUnit(
      'echo_eave',
      'ally_h0',
      'front',
      { hp: 10, maxHp: 110, skillIds: sparseSkillIds },
      hostilePack,
    );
    const throwingForecastBench = makeUnit('echo_well', 'ally_h1', 'back', {
      hp: 140,
      maxHp: 140,
    });
    const safeBenchSlot3 = makeUnit('corrode_moss', 'ally_h3', 'back', {
      hp: 140,
      maxHp: 140,
    });

    // Sparse members: index 0 active, index 1 throwing switchForecast (must fail-closed & skip!), index 2 hole, index 3 safe bench!
    const sparseMembers = new Array<CreatureInstance>(4);
    sparseMembers[0] = hostileActive;
    sparseMembers[1] = throwingForecastBench;
    // index 2 intentionally sparse hole
    sparseMembers[3] = safeBenchSlot3;

    const hostileState: RunState = {
      ...baseFix.state,
      party: { ...baseFix.state.party, activeIndex: 0, members: sparseMembers },
    };
    const throwingSkillsActiveView = { ...baseFix.vm.battle!.allies[0]!, instanceId: hostileActive.uid };
    Object.defineProperty(throwingSkillsActiveView, 'skills', {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile skills');
      },
    });
    const throwingForecastView: UnitView = {
      ...baseFix.vm.party[1]!,
      instanceId: throwingForecastBench.uid,
    };
    Object.defineProperty(throwingForecastView, 'switchForecast', {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile switchForecast');
      },
    });
    const safeSlot3View: UnitView = {
      ...baseFix.vm.party[1]!,
      instanceId: safeBenchSlot3.uid,
      speciesId: 'corrode_moss',
      name: '苔蚀兽',
      switchForecast: {
        ...baseFix.vm.party[1]!.switchForecast!,
        lethalRisk: false,
      },
    };
    const hostileVm: UiViewModel = {
      ...baseFix.vm,
      party: [throwingSkillsActiveView, throwingForecastView, safeSlot3View],
      battle: {
        ...baseFix.vm.battle!,
        allies: [throwingSkillsActiveView, throwingForecastView, safeSlot3View],
      },
    };

    let hostileHint: ReturnType<typeof resolveBossBattleTacticalHint> = null;
    expect(() => {
      hostileHint = resolveBossBattleTacticalHint(hostileState, hostileVm, hostilePack);
    }).not.toThrow();
    expect(hostileHint).not.toBeNull();
    expect(hostileHint!.stepTag).toBe('回末危急');
    // Throwing effects/cost skills rejected; throwing switchForecast [2] fail-closed skipped; sparse hole [3] skipped -> picks [4] 苔蚀兽!
    expect(hostileHint!.highlightAction).toBeNull();
    expect(hostileHint!.text).toContain('[4]');
    expect(hostileHint!.text).toContain('苔蚀兽');
    expect(hostileHint!.text).not.toContain('[2]');
    assertCleanCoachCopy(hostileHint!.stepTag, hostileHint!.text, '(h3) hostile throwing/sparse');

    // 4. Static redlines on src/scenes/sceneHelpers.ts and this test file
    const helperSrc = fs.readFileSync(
      path.join(WORKTREE_ROOT, 'src/scenes/sceneHelpers.ts'),
      'utf8',
    );
    const selfTestSrc = fs.readFileSync(
      path.join(WORKTREE_ROOT, 'tests/r146-boss-eot-lethal-survival-coach.test.ts'),
      'utf8',
    );
    const deepSimRe = /from\s+['"]\.\.\/sim\/(?:battle|boss|dungeon)\//;
    const tsIgnoreRe = new RegExp(['@', 'ts-(?:ignore|expect-error)'].join(''));
    const eslintDisableRe = new RegExp(['eslint', '-disable'].join(''));
    const anyTok = ['a', 'ny'].join('');
    const anyTypeRe = new RegExp(`(?::\\s*${anyTok}\\b|\\bas\\s+${anyTok}\\b|<${anyTok}>)`);
    const mathRandomTok = ['Math', 'random'].join('.');
    const forbiddenShortRe = new RegExp(`\\b${['po', 'ke'].join('')}`, 'i');

    expect(helperSrc).not.toMatch(deepSimRe);
    expect(helperSrc).not.toMatch(tsIgnoreRe);
    expect(helperSrc).not.toMatch(eslintDisableRe);
    expect(helperSrc).not.toMatch(anyTypeRe);
    expect(helperSrc).not.toContain(mathRandomTok);
    expect(helperSrc).not.toMatch(forbiddenShortRe);
    expect(findForbiddenTerm(helperSrc)).toBeNull();

    expect(selfTestSrc).not.toMatch(deepSimRe);
    expect(selfTestSrc).not.toMatch(tsIgnoreRe);
    expect(selfTestSrc).not.toMatch(eslintDisableRe);
    expect(selfTestSrc).not.toMatch(anyTypeRe);
    expect(selfTestSrc).not.toContain(mathRandomTok);
    expect(selfTestSrc).not.toMatch(forbiddenShortRe);
    expect(findForbiddenTerm(selfTestSrc)).toBeNull();
  });

  it('(i) [F1] excludes self-harming hp_pct, full-HP heal, and still-lethal skills with scaleSupportAmount & relic discount parity verified against real step()', () => {
    const safeBench = makeUnit('corrode_moss', 'ally_f1_bench', 'back', {
      hp: 140,
      maxHp: 140,
    });
    const bossZeroDmgIntent: BattleState['enemyIntents'] = [
      {
        actorUid: 'boss_r146_0',
        skillId: 'seal_bulwark',
        targetSide: 'enemy',
        targetRow: 'front',
        estimatedDamage: 0,
      },
    ];
    const discountRelic: RelicDef = {
      id: 'r146_f1_ember_discount_50',
      name: '半烬息印',
      description: '降低火行自损气血消耗',
      category: 'combat',
      rarity: 'common',
      synergyTags: ['ember'],
      upsideSummary: '自损气血减半',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          clanFilter: 'ember',
          elementFilter: 'fire',
          op: { op: 'modify_self_hp_cost_bp', value: -5000 },
        },
      ],
    };
    const shield8Skill: SkillDef = {
      id: 'r146_f1_shield_8',
      name: '薄幕护身',
      description: '凝结少量护盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 8 }],
    };
    const shield9Skill: SkillDef = {
      id: 'r146_f1_shield_9',
      name: '厚幕护身',
      description: '凝结护盾抵御余响',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 9,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 9 }],
    };
    const f1Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, shield8Skill, shield9Skill],
      relics: [...CONTENT_PACK.relics, discountRelic],
    };

    // Helper: run real sim step() for player skillIndex=1 against zero-direct-dmg Boss and check whether active survives EoT
    const activeSurvivesAfterRealStep = (state: RunState, pack: ContentPack): boolean => {
      const next = step(state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack);
      const allyAfter = next.party.members[0];
      return next.phase === 'battle' && allyAfter != null && allyAfter.hp > 0;
    };

    // 1. Still-lethal hp_pct shield skill (`ember_sear`: -10 HP, +14 shield -> 5 + 14 = 19 <= 20 echo)
    const hpPctStillDeadUnit = makeUnit(
      'ember_candle',
      'ally_f1_dead',
      'front',
      { hp: 15, maxHp: 100, shield: 0, spd: 30, skillIds: ['echo_bell', 'ember_sear'] },
      f1Pack,
    );
    const stillDeadFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [hpPctStillDeadUnit, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(stillDeadFix.state, f1Pack)).toBe(false);
    const stillDeadHint = resolveBossBattleTacticalHint(stillDeadFix.state, stillDeadFix.vm, f1Pack);
    expect(stillDeadHint).not.toBeNull();
    expect(stillDeadHint!.stepTag).toBe('回末危急');
    expect(stillDeadHint!.highlightAction).toBeNull();
    expect(stillDeadHint!.text).not.toContain('燃血炙锋');
    expect(stillDeadHint!.text).toContain('[2]');
    assertCleanCoachCopy(stillDeadHint!.stepTag, stillDeadHint!.text, '(i1) still-lethal hp_pct');

    // 2. Self-harming net-negative hp_pct skill (`maxHp=200` -> hpCost=20 > shield=14, net -6!)
    const selfHarmUnit = makeUnit(
      'ember_candle',
      'ally_f1_harm',
      'front',
      { hp: 25, maxHp: 200, shield: 0, spd: 30, skillIds: ['echo_bell', 'ember_sear'] },
      f1Pack,
    );
    const selfHarmFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 26, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [selfHarmUnit, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(selfHarmFix.state, f1Pack)).toBe(false);
    const selfHarmHint = resolveBossBattleTacticalHint(selfHarmFix.state, selfHarmFix.vm, f1Pack);
    expect(selfHarmHint).not.toBeNull();
    expect(selfHarmHint!.highlightAction).toBeNull();
    expect(selfHarmHint!.text).not.toContain('燃血炙锋');

    // 3. Same hp=15 unit WITH -5000bp relic discount -> hpCost=5 -> 10 + 14 = 24 > 20 -> SURVIVES real step()!
    const relicSurviveFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [hpPctStillDeadUnit, safeBench],
      relics: [{ id: discountRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(relicSurviveFix.state, f1Pack)).toBe(true);
    const relicSurviveHint = resolveBossBattleTacticalHint(
      relicSurviveFix.state,
      relicSurviveFix.vm,
      f1Pack,
    );
    expect(relicSurviveHint).not.toBeNull();
    expect(relicSurviveHint!.highlightAction).toBe('skill1');
    expect(relicSurviveHint!.text).toContain('燃血炙锋');
    assertCleanCoachCopy(relicSurviveHint!.stepTag, relicSurviveHint!.text, '(i3) relic discount survives');

    // 4. Full-HP pure heal (`echo_lullaby` at hp=20/20 vs pending_echo=22) gains 0 HP -> dies in real step() -> EXCLUDED!
    const fullHpHealer = makeUnit(
      'echo_well',
      'ally_f1_full',
      'front',
      { hp: 20, maxHp: 20, shield: 0, spd: 30, skillIds: ['echo_bell', 'echo_lullaby'] },
      f1Pack,
    );
    const fullHpFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [fullHpHealer, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(fullHpFix.state, f1Pack)).toBe(false);
    const fullHpHint = resolveBossBattleTacticalHint(fullHpFix.state, fullHpFix.vm, f1Pack);
    expect(fullHpHint).not.toBeNull();
    expect(fullHpHint!.highlightAction).toBeNull();
    expect(fullHpHint!.text).not.toContain('空井安魂');
    expect(fullHpHint!.text).toContain('[2]');
    // Omitted ContentPack fallback must also reject full-HP pure heal!
    const fullHpNoPackHint = resolveBossBattleTacticalHint(fullHpFix.state, fullHpFix.vm, undefined);
    expect(fullHpNoPackHint).not.toBeNull();
    expect(fullHpNoPackHint!.highlightAction).toBeNull();
    expect(fullHpNoPackHint!.text).not.toContain('空井安魂');

    // 5. Exact lethal boundary for heal (`hp=10 + heal 16 = 26 <= 26` dies; `hp=11 + heal 16 = 27 > 26` survives!)
    const healBoundaryDead = makeUnit(
      'echo_well',
      'ally_f1_hdead',
      'front',
      { hp: 10, maxHp: 110, shield: 0, spd: 30, skillIds: ['echo_bell', 'echo_lullaby'] },
      f1Pack,
    );
    const healDeadFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 26, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [healBoundaryDead, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(healDeadFix.state, f1Pack)).toBe(false);
    const healDeadHint = resolveBossBattleTacticalHint(healDeadFix.state, healDeadFix.vm, f1Pack);
    expect(healDeadHint!.highlightAction).toBeNull();
    expect(healDeadHint!.text).not.toContain('空井安魂');

    const healBoundaryLive = { ...healBoundaryDead, hp: 11 };
    const healLiveFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 26, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [healBoundaryLive, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(healLiveFix.state, f1Pack)).toBe(true);
    const healLiveHint = resolveBossBattleTacticalHint(healLiveFix.state, healLiveFix.vm, f1Pack);
    expect(healLiveHint!.highlightAction).toBe('skill1');
    expect(healLiveHint!.text).toContain('空井安魂');

    // 6. `scaleSupportAmount` with `powerScaleBp: 5000` (`seal_bulwark` power 22 -> scaled 11!)
    // hp=10 + 11 = 21 <= 22 -> dies in real step() -> EXCLUDED; hp=12 + 11 = 23 > 22 -> survives -> RECOMMENDED!
    const halfScaleDead = makeUnit(
      'seal_stele',
      'ally_f1_scale_dead',
      'front',
      {
        hp: 10,
        maxHp: 120,
        shield: 0,
        spd: 30,
        powerScaleBp: 5000,
        skillIds: ['echo_bell', 'seal_bulwark'],
      },
      f1Pack,
    );
    const halfScaleDeadFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [halfScaleDead, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(halfScaleDeadFix.state, f1Pack)).toBe(false);
    const halfScaleDeadHint = resolveBossBattleTacticalHint(
      halfScaleDeadFix.state,
      halfScaleDeadFix.vm,
      f1Pack,
    );
    expect(halfScaleDeadHint!.highlightAction).toBeNull();
    expect(halfScaleDeadHint!.text).not.toContain('镇石覆印');

    const halfScaleLive = { ...halfScaleDead, hp: 12 };
    const halfScaleLiveFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [halfScaleLive, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(halfScaleLiveFix.state, f1Pack)).toBe(true);
    const halfScaleLiveHint = resolveBossBattleTacticalHint(
      halfScaleLiveFix.state,
      halfScaleLiveFix.vm,
      f1Pack,
    );
    expect(halfScaleLiveHint!.highlightAction).toBe('skill1');
    expect(halfScaleLiveHint!.text).toContain('镇石覆印');

    // 7. Pre-existing shield + gained shield boundary (`hp=10, shield=8, echo=26 -> netHpDmg=18`):
    // shield +8 -> total 26 <= 26 (dies!); shield +9 -> total 27 > 26 (survives!)
    const preShieldDead = makeUnit(
      'seal_stele',
      'ally_f1_ps_dead',
      'front',
      { hp: 10, maxHp: 120, shield: 8, spd: 30, skillIds: ['echo_bell', shield8Skill.id] },
      f1Pack,
    );
    const preShieldDeadFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 26, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [preShieldDead, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(preShieldDeadFix.state, f1Pack)).toBe(false);
    const preShieldDeadHint = resolveBossBattleTacticalHint(
      preShieldDeadFix.state,
      preShieldDeadFix.vm,
      f1Pack,
    );
    expect(preShieldDeadHint!.highlightAction).toBeNull();
    expect(preShieldDeadHint!.text).not.toContain('薄幕护身');

    const preShieldLive = makeUnit(
      'seal_stele',
      'ally_f1_ps_live',
      'front',
      { hp: 10, maxHp: 120, shield: 8, spd: 30, skillIds: ['echo_bell', shield9Skill.id] },
      f1Pack,
    );
    const preShieldLiveFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 26, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [preShieldLive, safeBench],
      content: f1Pack,
    });
    expect(activeSurvivesAfterRealStep(preShieldLiveFix.state, f1Pack)).toBe(true);
    const preShieldLiveHint = resolveBossBattleTacticalHint(
      preShieldLiveFix.state,
      preShieldLiveFix.vm,
      f1Pack,
    );
    expect(preShieldLiveHint!.highlightAction).toBe('skill1');
    expect(preShieldLiveHint!.text).toContain('厚幕护身');
  });

  it('(j) [F2] 64-cap sparse Proxy arrays (length = 10_000) have zero hole reads and zero touches >= 64 across statuses, skillIds, effects, members, enemies, and views', () => {
    function createSparseTrackedProxy<T>(
      length: number,
      entries: ReadonlyArray<readonly [number, T]>,
    ): {
      readonly proxy: T[];
      readonly getHoleGets: () => number;
      readonly getTouchedAbove63: () => number;
      readonly getLengthReads: () => number;
    } {
      const backing = new Array<T>(length);
      const ownSet = new Set<number>();
      for (const [idx, val] of entries) {
        backing[idx] = val;
        ownSet.add(idx);
      }
      let holeGets = 0;
      let touchedAbove63 = 0;
      let lengthReads = 0;
      const parseIdx = (prop: string | symbol): number | null =>
        typeof prop === 'string' && /^(?:0|[1-9]\d*)$/.test(prop) ? Number(prop) : null;
      const proxy = new Proxy(backing, {
        get(target, prop, receiver): unknown {
          if (prop === 'length') {
            lengthReads += 1;
          } else {
            const idx = parseIdx(prop);
            if (idx !== null) {
              if (idx >= 64) touchedAbove63 += 1;
              if (!ownSet.has(idx)) holeGets += 1;
            }
          }
          return Reflect.get(target, prop, receiver);
        },
        has(target, prop): boolean {
          const idx = parseIdx(prop);
          if (idx !== null && idx >= 64) touchedAbove63 += 1;
          return Reflect.has(target, prop);
        },
        getOwnPropertyDescriptor(target, prop): PropertyDescriptor | undefined {
          const idx = parseIdx(prop);
          if (idx !== null && idx >= 64) touchedAbove63 += 1;
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });
      return {
        proxy,
        getHoleGets: () => holeGets,
        getTouchedAbove63: () => touchedAbove63,
        getLengthReads: () => lengthReads,
      };
    }

    const plainEffectSkill: SkillDef = {
      id: 'r146_f2_sparse_shield',
      name: '疏阵磐盾',
      description: '凝聚稳固护盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 30,
      cost: { type: 'stacks', statusId: 'ember', amount: 1, from: 'self' },
      effects: [{ kind: 'shield', power: 30 }],
    };
    const plainF2Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, plainEffectSkill],
    };

    const benchSafe = makeUnit('corrode_moss', 'ally_f2_2', 'back', { hp: 140, maxHp: 140 }, plainF2Pack);
    const baseFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [
        makeUnit('ember_candle', 'ally_f2_0', 'front', {
          hp: 15,
          maxHp: 120,
          shield: 0,
          skillIds: ['echo_bell', plainEffectSkill.id],
          statuses: [{ id: 'ember', stacks: 2, duration: 2 }],
        }, plainF2Pack),
        benchSafe,
      ],
      content: plainF2Pack,
    });

    const sparseEffects = createSparseTrackedProxy<NonNullable<SkillDef['effects']>[number]>(
      10_000,
      [
        [0, { kind: 'shield', power: 30 }],
        [5000, { kind: 'heal', power: 999 }],
      ],
    );
    const sparseEffectSkill: SkillDef = {
      ...plainEffectSkill,
      effects: sparseEffects.proxy,
    };
    const f2Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, sparseEffectSkill],
    };

    const sparseStatuses = createSparseTrackedProxy<CreatureInstance['statuses'][number]>(10_000, [
      [0, { id: 'ember', stacks: 2, duration: 2 }],
      [5000, { id: 'corrode', stacks: 9, duration: 2 }],
    ]);
    const sparseSkillIds = createSparseTrackedProxy<string>(10_000, [
      [0, 'echo_bell'],
      [1, sparseEffectSkill.id],
      [5000, 'seal_bulwark'],
    ]);
    const activeSparse = makeUnit(
      'ember_candle',
      'ally_f2_0',
      'front',
      {
        hp: 15,
        maxHp: 120,
        shield: 0,
        skillIds: sparseSkillIds.proxy,
        statuses: sparseStatuses.proxy,
      },
      f2Pack,
    );

    const sparseBossStatuses = createSparseTrackedProxy<CreatureInstance['statuses'][number]>(
      10_000,
      [
        [0, { id: 'pending_echo', stacks: 22, duration: 1 }],
        [5000, { id: 'seal', stacks: 5, duration: 2 }],
      ],
    );
    const sparseBoss = { ...baseFix.state.battle!.enemies[0]!, statuses: sparseBossStatuses.proxy };
    const sparseEnemies = createSparseTrackedProxy<CreatureInstance>(10_000, [
      [0, sparseBoss],
      [5000, makeUnit('corrode_rust', 'decoy_foe', 'back', { hp: 50, maxHp: 50 }, f2Pack)],
    ]);
    const sparseMembers = createSparseTrackedProxy<CreatureInstance>(10_000, [
      [0, activeSparse],
      [2, benchSafe],
      [5000, makeUnit('echo_well', 'decoy_bench', 'back', { hp: 120, maxHp: 120 }, f2Pack)],
    ]);
    const sparsePartyViews = createSparseTrackedProxy<UnitView>(10_000, [
      [0, baseFix.vm.party[0]!],
      [2, baseFix.vm.party[1]!],
    ]);
    const sparseSkillsView = createSparseTrackedProxy<NonNullable<UnitView['skills']>[number]>(
      10_000,
      [
        [0, baseFix.vm.battle!.allies[0]!.skills![0]!],
        [1, baseFix.vm.battle!.allies[0]!.skills![1]!],
      ],
    );
    const activeViewSparse: UnitView = {
      ...baseFix.vm.battle!.allies[0]!,
      skills: sparseSkillsView.proxy,
    };
    const sparseAlliesViews = createSparseTrackedProxy<UnitView>(10_000, [
      [0, activeViewSparse],
      [2, baseFix.vm.battle!.allies[1]!],
    ]);

    const sparseState: RunState = {
      ...baseFix.state,
      party: { ...baseFix.state.party, activeIndex: 0, members: sparseMembers.proxy },
      battle: { ...baseFix.state.battle!, enemies: sparseEnemies.proxy },
    };
    const sparseVm: UiViewModel = {
      ...baseFix.vm,
      party: sparsePartyViews.proxy,
      battle: { ...baseFix.vm.battle!, allies: sparseAlliesViews.proxy },
    };

    const hint = resolveBossBattleTacticalHint(sparseState, sparseVm, f2Pack);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('回末危急');
    expect(hint!.highlightAction).toBe('skill1');
    expect(hint!.text).toContain('疏阵磐盾');

    for (const [label, tracker] of [
      ['active.statuses', sparseStatuses],
      ['active.skillIds', sparseSkillIds],
      ['def.effects', sparseEffects],
      ['boss.statuses', sparseBossStatuses],
      ['party.members', sparseMembers],
      ['battle.enemies', sparseEnemies],
      ['vm.party', sparsePartyViews],
      ['vm.allies', sparseAlliesViews],
      ['activeView.skills', sparseSkillsView],
    ] as const) {
      expect(tracker.getHoleGets(), `${label}: zero hole gets`).toBe(0);
      expect(tracker.getTouchedAbove63(), `${label}: zero accesses >= 64`).toBe(0);
    }
    expect(sparseEffects.getLengthReads()).toBe(1);
    expect(sparseStatuses.getLengthReads()).toBe(1);
    expect(sparseSkillIds.getLengthReads()).toBe(1);
  });

  it('(k) [F3] hostile throwing getters across unit/status/skill/battle fields never throw and fail closed without fabricating survival', () => {
    const safeBench = makeUnit('corrode_moss', 'ally_f3_bench', 'back', { hp: 140, maxHp: 140 });
    const baseHealer = makeUnit('echo_well', 'ally_f3_0', 'front', {
      hp: 15,
      maxHp: 120,
      shield: 0,
      skillIds: ['echo_bell', 'echo_lullaby'],
    });
    const baseShielder = makeUnit('seal_stele', 'ally_f3_1', 'front', {
      hp: 15,
      maxHp: 120,
      shield: 0,
      skillIds: ['echo_bell', 'seal_bulwark'],
    });
    const healFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [baseHealer, safeBench],
    });
    const shieldFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [baseShielder, safeBench],
    });

    const withThrowingProp = <T extends object>(obj: T, key: string): T => {
      const clone = { ...obj };
      Object.defineProperty(clone, key, {
        enumerable: true,
        configurable: true,
        get: () => {
          throw new Error(`hostile ${key}`);
        },
      });
      return clone;
    };

    const resolveNoThrow = (
      st: RunState,
      vm: UiViewModel,
      pack: ContentPack,
    ): ReturnType<typeof resolveBossBattleTacticalHint> => {
      let out: ReturnType<typeof resolveBossBattleTacticalHint> = null;
      expect(() => {
        out = resolveBossBattleTacticalHint(st, vm, pack);
      }).not.toThrow();
      return out;
    };

    // 1. Throwing active.hp -> never throws, does not recommend active survival skill
    const throwHpState: RunState = {
      ...healFix.state,
      party: { ...healFix.state.party, members: [withThrowingProp(baseHealer, 'hp'), safeBench] },
    };
    const throwHpHint = resolveNoThrow(throwHpState, healFix.vm, CONTENT_PACK);
    expect(throwHpHint?.text ?? '').not.toContain('空井安魂');

    // 2. Throwing active.maxHp -> fail closed on heal skill (must NOT recommend 空井安魂!)
    const throwMaxHpState: RunState = {
      ...healFix.state,
      party: { ...healFix.state.party, members: [withThrowingProp(baseHealer, 'maxHp'), safeBench] },
    };
    const throwMaxHpHint = resolveNoThrow(throwMaxHpState, healFix.vm, CONTENT_PACK);
    expect(throwMaxHpHint?.stepTag).toBe('回末危急');
    expect(throwMaxHpHint?.highlightAction).toBeNull();
    expect(throwMaxHpHint?.text).not.toContain('空井安魂');

    // 3. Throwing active.shield -> fail closed on shield skill (must NOT fabricate survival with 镇石覆印!)
    const throwShieldState: RunState = {
      ...shieldFix.state,
      party: {
        ...shieldFix.state.party,
        members: [withThrowingProp(baseShielder, 'shield'), safeBench],
      },
    };
    const throwShieldHint = resolveNoThrow(throwShieldState, shieldFix.vm, CONTENT_PACK);
    expect(throwShieldHint?.stepTag).toBe('回末危急');
    expect(throwShieldHint?.highlightAction).toBeNull();
    expect(throwShieldHint?.text).not.toContain('镇石覆印');

    // 4. Throwing active.powerScaleBp -> fail closed on structured shield skill
    const throwScaleState: RunState = {
      ...shieldFix.state,
      party: {
        ...shieldFix.state.party,
        members: [withThrowingProp(baseShielder, 'powerScaleBp'), safeBench],
      },
    };
    const throwScaleHint = resolveNoThrow(throwScaleState, shieldFix.vm, CONTENT_PACK);
    expect(throwScaleHint?.stepTag).toBe('回末危急');
    expect(throwScaleHint?.highlightAction).toBeNull();
    expect(throwScaleHint?.text).not.toContain('镇石覆印');

    // 5. Throwing active.statuses / st.id / st.stacks / st.duration / unit.weakness / element / clan / skillIds
    for (const key of ['statuses', 'weakness', 'element', 'clan', 'skillIds'] as const) {
      const hostileState: RunState = {
        ...shieldFix.state,
        party: {
          ...shieldFix.state.party,
          members: [withThrowingProp(baseShielder, key), safeBench],
        },
      };
      expect(
        () => resolveBossBattleTacticalHint(hostileState, shieldFix.vm, CONTENT_PACK),
        `throwing active.${key}`,
      ).not.toThrow();
    }
    const throwSkillIdsHint = resolveBossBattleTacticalHint(
      {
        ...shieldFix.state,
        party: {
          ...shieldFix.state.party,
          members: [withThrowingProp(baseShielder, 'skillIds'), safeBench],
        },
      },
      shieldFix.vm,
      CONTENT_PACK,
    );
    expect(throwSkillIdsHint?.highlightAction).toBeNull();
    expect(throwSkillIdsHint?.text).not.toContain('镇石覆印');

    // Throwing st.id, st.stacks, st.duration inside active.statuses
    const throwingStId = withThrowingProp({ id: 'ember', stacks: 3, duration: 2 }, 'id');
    const throwingStStacks = withThrowingProp({ id: 'ember', stacks: 3, duration: 2 }, 'stacks');
    const throwingStDur = withThrowingProp({ id: 'ember', stacks: 3, duration: 2 }, 'duration');
    const emberUser = makeUnit('ember_candle', 'ally_f3_ember', 'front', {
      hp: 15,
      maxHp: 110,
      charge: 2,
      skillIds: ['echo_bell', 'ember_char'],
      statuses: [throwingStId, throwingStStacks, throwingStDur],
    });
    const emberStFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 26, duration: 1 }],
      party: [
        makeUnit('ember_candle', 'ally_f3_ember', 'front', {
          hp: 15,
          maxHp: 110,
          charge: 2,
          skillIds: ['echo_bell', 'ember_char'],
          statuses: [],
        }),
        safeBench,
      ],
    });
    const emberStState: RunState = {
      ...emberStFix.state,
      party: { ...emberStFix.state.party, members: [emberUser, safeBench] },
    };
    const emberStHint = resolveNoThrow(emberStState, emberStFix.vm, CONTENT_PACK);
    // throwingStId & throwingStStacks are skipped; throwingStDur has ember=3 (15 shield + 10 heal + 15 hp = 40 > 26)
    expect(emberStHint?.stepTag).toBe('回末危急');

    // 6. Throwing ef.kind, ef.power, and state.battle.skillCooldowns -> fail closed!
    const throwingEfPower = withThrowingProp({ kind: 'shield' as const, power: 50 }, 'power');
    const throwingEfKind = withThrowingProp({ kind: 'shield' as const, power: 50 }, 'kind');
    const hostileEfSkill: SkillDef = {
      id: 'r146_f3_hostile_ef',
      name: '崩效护壁',
      description: '异常效果',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 50,
      cost: { type: 'none', amount: 0 },
      effects: [throwingEfKind, throwingEfPower],
    };
    const f3Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, hostileEfSkill],
    };
    const hostileEfUnit = makeUnit(
      'seal_stele',
      'ally_f3_ef',
      'front',
      { hp: 15, maxHp: 120, shield: 0, skillIds: ['echo_bell', hostileEfSkill.id] },
      f3Pack,
    );
    const hostileEfFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [
        makeUnit('seal_stele', 'ally_f3_ef', 'front', { hp: 15, maxHp: 120, skillIds: ['echo_bell'] }, f3Pack),
        safeBench,
      ],
      content: f3Pack,
    });
    const hostileEfState: RunState = {
      ...hostileEfFix.state,
      party: { ...hostileEfFix.state.party, members: [hostileEfUnit, safeBench] },
    };
    const hostileEfHint = resolveNoThrow(hostileEfState, hostileEfFix.vm, f3Pack);
    expect(hostileEfHint?.highlightAction).toBeNull();
    expect(hostileEfHint?.text).not.toContain('崩效护壁');

    const throwCdState: RunState = {
      ...shieldFix.state,
      battle: withThrowingProp(shieldFix.state.battle!, 'skillCooldowns'),
    };
    const throwCdHint = resolveNoThrow(throwCdState, shieldFix.vm, CONTENT_PACK);
    expect(throwCdHint?.highlightAction).toBeNull();
    expect(throwCdHint?.text).not.toContain('镇石覆印');
  });

  it('(l) [F4] sanitizeCoachName strips/rejects prototype keys, literal tokens, forbidden terms, slang, and star chars in Priority 6 copy', () => {
    const forbiddenEn = ['po', 'ke', 'mon'].join('');
    const forbiddenZh = ['\u5b9d', '\u53ef', '\u68a6'].join('');
    const slangDrop = ['\u6389', '\u8840'].join('');
    const badNames = [
      '__proto__',
      'constructor',
      'prototype',
      'toString',
      'valueOf',
      'NaN',
      'undefined',
      'Infinity',
      '-Infinity',
      '\u2605星耀护盾',
      `${slangDrop}回护`,
      `集火${forbiddenEn}盾`,
      `${forbiddenZh}兽`,
      'HP回复',
    ];

    for (const bad of badNames) {
      const badSkill: SkillDef = {
        id: 'r146_f4_bad_skill',
        name: bad,
        description: '护盾稳线',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 35,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 35 }],
      };
      const pack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, badSkill],
      };
      const activeUnit = makeUnit(
        'seal_stele',
        'ally_f4_0',
        'front',
        { hp: 15, maxHp: 120, shield: 0, skillIds: ['echo_bell', badSkill.id] },
        pack,
      );
      const benchUnit = makeUnit('corrode_moss', 'ally_f4_1', 'back', { hp: 140, maxHp: 140 }, pack);
      const fix = buildBossEotFixture({
        bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
        party: [activeUnit, benchUnit],
        content: pack,
      });
      const poisonedVm: UiViewModel = {
        ...fix.vm,
        party: fix.vm.party.map((u, idx) =>
          idx === 0
            ? {
                ...u,
                name: bad,
                skills: u.skills?.map((s) => (s.id === badSkill.id ? { ...s, name: bad } : s)),
              }
            : { ...u, name: bad },
        ),
        battle: {
          ...fix.vm.battle!,
          allies: fix.vm.battle!.allies.map((u, idx) =>
            idx === 0
              ? {
                  ...u,
                  name: bad,
                  skills: u.skills?.map((s) => (s.id === badSkill.id ? { ...s, name: bad } : s)),
                }
              : { ...u, name: bad },
          ),
        },
      };
      const hint = resolveBossBattleTacticalHint(fix.state, poisonedVm, pack);
      expect(hint, `badName=${bad}`).not.toBeNull();
      expect(hint!.stepTag).toBe('回末危急');
      expect(hint!.text, `badName=${bad} must not leak`).not.toContain(bad);
      expect(hint!.text, `badName=${bad} no __proto__`).not.toContain('__proto__');
      expect(hint!.text, `badName=${bad} no constructor`).not.toContain('constructor');
      expect(hint!.text, `badName=${bad} no prototype`).not.toContain('prototype');
      expect(hint!.text, `badName=${bad} no toString`).not.toContain('toString');
      expect(hint!.text, `badName=${bad} no valueOf`).not.toContain('valueOf');
      expect(hint!.text, `badName=${bad} no Infinity`).not.toContain('Infinity');
      assertCleanCoachCopy(hint!.stepTag, hint!.text, `(l) badName=${bad}`);
    }
  });

  it('(m) [F5] single-read TOCTOU reusing coachCache (active/bench/boss getters read <= 1x across P2/P5->P6) + 0 Map allocs on hot paths', () => {
    const discountRelic: RelicDef = {
      id: 'r146_f5_discount',
      name: '节息火印',
      description: '自损减半',
      category: 'combat',
      rarity: 'common',
      synergyTags: ['ember'],
      upsideSummary: '自损减半',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          clanFilter: 'ember',
          elementFilter: 'fire',
          op: { op: 'modify_self_hp_cost_bp', value: -5000 },
        },
      ],
    };
    const f5Pack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, discountRelic],
    };

    // Phase 2 shifted fire Boss countering metal active; bench is also metal (countered -> P5 finds no safe bench and falls through to P6!)
    // Active has 2-corrode at >35% HP (so P2 reads statuses & maxHp and skips -> falls through to P5 -> falls through to P6!).
    const baseActive = makeUnit(
      'ember_candle',
      'ally_f5_0',
      'front',
      {
        element: 'metal',
        clan: 'ember',
        hp: 15,
        maxHp: 30,
        shield: 0,
        skillIds: ['echo_bell', 'ember_sear'],
        statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
      },
      f5Pack,
    );
    const baseBench = makeUnit(
      'echo_eave',
      'ally_f5_1',
      'back',
      { element: 'metal', hp: 140, maxHp: 140 },
      f5Pack,
    );
    const baseRelic: RelicInstance = {
      id: discountRelic.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    const fix = buildBossEotFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossShield: 0,
      bossShieldBroken: false,
      bossStatuses: [{ id: 'pending_echo', stacks: 15, duration: 1 }],
      party: [baseActive, baseBench],
      relics: [baseRelic],
      content: f5Pack,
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
    trackOnce(trackedActive, 'element', 'active.element', baseActive.element, 'wood');
    trackOnce(trackedActive, 'clan', 'active.clan', baseActive.clan, 'seal');
    trackOnce(trackedActive, 'skillIds', 'active.skillIds', baseActive.skillIds, []);
    trackOnce(trackedActive, 'statuses', 'active.statuses', baseActive.statuses, []);
    trackOnce(trackedActive, 'powerScaleBp', 'active.powerScaleBp', baseActive.powerScaleBp, 1);

    const trackedBench = { ...baseBench };
    trackOnce(trackedBench, 'element', 'bench.element', baseBench.element, 'water');
    trackOnce(trackedBench, 'uid', 'bench.uid', baseBench.uid, 'corrupted_bench_uid');

    const trackedBoss = { ...fix.state.battle!.enemies[0]! };
    trackOnce(trackedBoss, 'element', 'boss.element', trackedBoss.element, 'earth');
    trackOnce(trackedBoss, 'hp', 'boss.hp', trackedBoss.hp, 0);
    trackOnce(trackedBoss, 'uid', 'boss.uid', trackedBoss.uid, 'corrupted_boss_uid');

    const trackedRelic = { ...baseRelic };
    trackOnce(trackedRelic, 'id', 'relic.id', baseRelic.id, 'bogus');
    trackOnce(trackedRelic, 'active', 'relic.active', baseRelic.active, false);

    const trackedState: RunState = {
      ...fix.state,
      party: { ...fix.state.party, members: [trackedActive, trackedBench] },
      battle: { ...fix.state.battle!, enemies: [trackedBoss] },
      relics: [trackedRelic],
    };
    const trackedRelicsArray = [trackedRelic];
    trackOnce(trackedState, 'relics', 'state.relics', trackedRelicsArray, []);

    const hint = resolveBossBattleTacticalHint(trackedState, fix.vm, f5Pack);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('回末危急');
    expect(hint!.highlightAction).toBe('skill1');
    expect(hint!.text).toContain('燃血炙锋');

    for (const [label, count] of Object.entries(reads)) {
      expect(count, `${label} must be read at most once (got ${count})`).toBeLessThanOrEqual(1);
    }

    // [F6] Verify 0 Map allocations across Phase 1, unshifted Phase 2, and non-countered shifted Phase 2 hot paths
    const hotPathFixtures = [
      buildBossEotFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'earth',
        phase: 1,
        maxPhases: 2,
        bossShield: 0,
        bossShieldBroken: true,
        bossStatuses: [],
        party: [makeUnit('echo_eave', 'ally_hot_p1', 'front', { hp: 120, maxHp: 120 })],
      }),
      buildBossEotFixture({
        archetypeId: 'f3_abyss',
        bossSpeciesId: 'corrode_moss',
        bossElement: 'water',
        phase: 2,
        maxPhases: 2,
        bossShield: 0,
        bossShieldBroken: true,
        bossStatuses: [],
        party: [makeUnit('echo_eave', 'ally_hot_p2u', 'front', { hp: 120, maxHp: 120 })],
      }),
      buildBossEotFixture({
        archetypeId: 'f3_kiln',
        bossSpeciesId: 'ember_kiln',
        bossElement: 'fire',
        phase: 2,
        maxPhases: 2,
        bossShield: 0,
        bossShieldBroken: true,
        bossStatuses: [],
        party: [makeUnit('corrode_moss', 'ally_hot_p2nc', 'front', { element: 'water', hp: 120, maxHp: 120 })],
      }),
    ];
    for (const hf of hotPathFixtures) {
      resolveBossBattleTacticalHint(hf.state, hf.vm, CONTENT_PACK);
    }
    const OriginalMap = globalThis.Map;
    let mapAllocations = 0;
    const CountingMap = new Proxy(OriginalMap, {
      construct(target, args, newTarget): Map<unknown, unknown> {
        mapAllocations += 1;
        return Reflect.construct(target, args, newTarget) as Map<unknown, unknown>;
      },
    });
    globalThis.Map = CountingMap;
    try {
      for (const hf of hotPathFixtures) {
        expect(resolveBossBattleTacticalHint(hf.state, hf.vm, CONTENT_PACK)).toBeNull();
      }
    } finally {
      globalThis.Map = OriginalMap;
    }
    expect(mapAllocations).toBe(0);
  });

  it('(n) [F6] clamps weakness stacks to 5, clamps netDmg safely, and enforces rowTarget front/back targeting parity against real step()', () => {
    const safeBench = makeUnit('corrode_moss', 'ally_f6_bench', 'back', { hp: 140, maxHp: 140 });
    const bossZeroDmgIntent: BattleState['enemyIntents'] = [
      {
        actorUid: 'boss_r146_0',
        skillId: 'seal_bulwark',
        targetSide: 'enemy',
        targetRow: 'front',
        estimatedDamage: 0,
      },
    ];

    // 1. Weakness cap 5: skill requires 6 target weakness stacks; Boss has corrupted weakness=9 -> clamped to 5 < 6 -> UNCASTABLE!
    const weakCost6Skill: SkillDef = {
      id: 'r146_f6_weak_cost_6',
      name: '六弱凝盾',
      description: '需目标六层虚弱以凝盾',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'shield',
      power: 40,
      cost: { type: 'stacks', statusId: 'weakness', from: 'target', amount: 6 },
      effects: [{ kind: 'shield', power: 40 }],
    };
    const weakCost5Skill: SkillDef = {
      ...weakCost6Skill,
      id: 'r146_f6_weak_cost_5',
      name: '五弱凝盾',
      cost: { type: 'stacks', statusId: 'weakness', from: 'target', amount: 5 },
    };
    const backRowSealShield: SkillDef = {
      id: 'r146_f6_back_seal_shield',
      name: '越排引印盾',
      description: '越排耗后排印记凝盾',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'shield',
      power: 40,
      cost: { type: 'stacks', statusId: 'seal', from: 'target', amount: 2 },
      effects: [{ kind: 'shield', power: 40 }],
    };
    const frontRowSealShield: SkillDef = {
      id: 'r146_f6_front_seal_shield',
      name: '破阵前印盾',
      description: '优先耗前排印记凝盾',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'front',
      effect: 'shield',
      power: 40,
      cost: { type: 'stacks', statusId: 'seal', from: 'target', amount: 2 },
      effects: [{ kind: 'shield', power: 40 }],
    };
    const f6Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        weakCost6Skill,
        weakCost5Skill,
        backRowSealShield,
        frontRowSealShield,
      ],
    };

    const weak6Unit = makeUnit(
      'seal_stele',
      'ally_f6_w6',
      'front',
      { hp: 15, maxHp: 120, spd: 30, skillIds: ['echo_bell', weakCost6Skill.id] },
      f6Pack,
    );
    const weak6Fix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossWeakness: 9,
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [weak6Unit, safeBench],
      content: f6Pack,
    });
    // Real sim rejects cost 6 even when weakness=9
    const stepWeak6 = step(
      weak6Fix.state,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      f6Pack,
    );
    expect(stepWeak6.lastEvents.some((e) => e.type === 'action_ignored')).toBe(true);
    const weak6Hint = resolveBossBattleTacticalHint(weak6Fix.state, weak6Fix.vm, f6Pack);
    expect(weak6Hint!.highlightAction).toBeNull();
    expect(weak6Hint!.text).not.toContain('六弱凝盾');

    const weak5Unit = { ...weak6Unit, skillIds: ['echo_bell', weakCost5Skill.id] };
    const weak5Fix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossWeakness: 9,
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [weak5Unit, safeBench],
      content: f6Pack,
    });
    const stepWeak5 = step(
      weak5Fix.state,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      f6Pack,
    );
    expect(stepWeak5.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
    expect(stepWeak5.party.members[0]!.hp).toBeGreaterThan(0);
    const weak5Hint = resolveBossBattleTacticalHint(weak5Fix.state, weak5Fix.vm, f6Pack);
    expect(weak5Hint!.highlightAction).toBe('skill1');
    expect(weak5Hint!.text).toContain('五弱凝盾');

    // 2. netDmg clamp: huge 1e25 or Infinity must clamp cleanly (no scientific notation, no fake survival!)
    const shieldUnit = makeUnit(
      'seal_stele',
      'ally_f6_clamp',
      'front',
      { hp: 15, maxHp: 120, skillIds: ['echo_bell', 'seal_bulwark'] },
      f6Pack,
    );
    const clampBaseFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      party: [shieldUnit, safeBench],
      content: f6Pack,
    });
    const hugeEotVm = patchActiveUnitView(clampBaseFix.vm, (u) => ({
      ...u,
      eotWarning: {
        corrodeDamage: 1e25,
        echoDamage: 0,
        totalDamage: 1e25,
        netHpDamage: 1e25,
        lethalRisk: true,
        badgeLabel: '末·致死!',
        tooltip: '超高伤害',
      },
    }));
    const hugeHint = resolveBossBattleTacticalHint(clampBaseFix.state, hugeEotVm, f6Pack);
    expect(hugeHint).not.toBeNull();
    expect(hugeHint!.highlightAction).toBeNull();
    expect(hugeHint!.text).not.toContain('镇石覆印');
    expect(hugeHint!.text).not.toMatch(/e\+/i);
    expect(hugeHint!.text).toContain('约 1000000 净伤致死');
    assertCleanCoachCopy(hugeHint!.stepTag, hugeHint!.text, '(n2) huge netDmg clamp');

    const infEotVm = patchActiveUnitView(clampBaseFix.vm, (u) => ({
      ...u,
      eotWarning: {
        corrodeDamage: Number.POSITIVE_INFINITY,
        echoDamage: -5,
        totalDamage: Number.POSITIVE_INFINITY,
        netHpDamage: Number.POSITIVE_INFINITY,
        lethalRisk: true,
        badgeLabel: '末·致死!',
        tooltip: '异常伤害',
      },
    }));
    const infHint = resolveBossBattleTacticalHint(clampBaseFix.state, infEotVm, f6Pack);
    expect(infHint).not.toBeNull();
    expect(infHint!.highlightAction).toBeNull();
    expect(infHint!.text).not.toContain('镇石覆印');
    expect(infHint!.text).not.toContain('Infinity');
    expect(infHint!.text).toContain('致死风险');
    assertCleanCoachCopy(infHint!.stepTag, infHint!.text, '(n2) Infinity netDmg');

    // Throwing getters on eotWarning.netHpDamage & totalDamage must ALSO fail closed (no fabricated survival)
    const throwingEotWarning = {
      corrodeDamage: 0,
      echoDamage: 0,
      lethalRisk: true,
      badgeLabel: '末·致死!',
      tooltip: '异常伤害',
    };
    Object.defineProperty(throwingEotWarning, 'netHpDamage', {
      enumerable: true,
      get: () => {
        throw new Error('hostile netHpDamage');
      },
    });
    Object.defineProperty(throwingEotWarning, 'totalDamage', {
      enumerable: true,
      get: () => {
        throw new Error('hostile totalDamage');
      },
    });
    const throwingEotVm = patchActiveUnitView(clampBaseFix.vm, (u) => ({
      ...u,
      eotWarning: throwingEotWarning as unknown as NonNullable<typeof u.eotWarning>,
    }));
    const throwingEotHint = resolveBossBattleTacticalHint(
      clampBaseFix.state,
      throwingEotVm,
      f6Pack,
    );
    expect(throwingEotHint).not.toBeNull();
    expect(throwingEotHint!.highlightAction).toBeNull();
    expect(throwingEotHint!.text).not.toContain('镇石覆印');
    expect(throwingEotHint!.text).toContain('致死风险');

    // 3. rowTarget: 'back' guard (Boss front has 2 seal, escort back has 0 seal)
    const backEscortNoSeal = makeUnit(
      'corrode_rust',
      'escort_f6_back_0',
      'back',
      { hp: 80, maxHp: 80, statuses: [], skillIds: ['seal_bulwark'] },
      f6Pack,
    );
    const backSnipeUnit = makeUnit(
      'seal_stele',
      'ally_f6_back',
      'front',
      { hp: 15, maxHp: 120, spd: 30, skillIds: ['echo_bell', backRowSealShield.id] },
      f6Pack,
    );
    const backGuardFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [
        { id: 'pending_echo', stacks: 22, duration: 1 },
        { id: 'seal', stacks: 2, duration: 2 },
      ],
      escort: backEscortNoSeal,
      enemyIntents: bossZeroDmgIntent,
      party: [backSnipeUnit, safeBench],
      content: f6Pack,
    });
    // Without manual target -> real step() auto-targets back escort (0 seal) -> ignored!
    const stepBackAuto = step(backGuardFix.state, { type: 'use_skill', skillIndex: 1 }, f6Pack);
    expect(stepBackAuto.lastEvents.some((e) => e.type === 'action_ignored')).toBe(true);
    const backAutoHint = resolveBossBattleTacticalHint(
      backGuardFix.state,
      backGuardFix.vm,
      f6Pack,
      false,
    );
    expect(backAutoHint!.highlightAction).toBeNull();
    expect(backAutoHint!.text).not.toContain('越排引印盾');

    // With manual target on Boss (targetIndex=0) -> real step() targets Boss (2 seal) -> succeeds & survives!
    const stepBackManual = step(
      backGuardFix.state,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      f6Pack,
    );
    expect(stepBackManual.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
    expect(stepBackManual.party.members[0]!.hp).toBeGreaterThan(0);
    const backManualHint = resolveBossBattleTacticalHint(
      backGuardFix.state,
      backGuardFix.vm,
      f6Pack,
      true,
    );
    expect(backManualHint!.highlightAction).toBe('skill1');
    expect(backManualHint!.text).toContain('越排引印盾');

    // 4. rowTarget: 'front' guard (Boss front has 0 seal, escort back has 2 seal, selectedTargetIndex=1)
    const backEscortWithSeal = makeUnit(
      'corrode_rust',
      'escort_f6_back_2',
      'back',
      { hp: 80, maxHp: 80, statuses: [{ id: 'seal', stacks: 2, duration: 2 }], skillIds: ['seal_bulwark'] },
      f6Pack,
    );
    const frontSkillUnit = makeUnit(
      'seal_stele',
      'ally_f6_front',
      'front',
      { hp: 15, maxHp: 120, spd: 30, skillIds: ['echo_bell', frontRowSealShield.id] },
      f6Pack,
    );
    const frontGuardFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      escort: backEscortWithSeal,
      selectedTargetIndex: 1,
      enemyIntents: bossZeroDmgIntent,
      party: [frontSkillUnit, safeBench],
      content: f6Pack,
    });
    // Without manual target -> real step() auto-targets front Boss (0 seal) -> ignored!
    const stepFrontAuto = step(frontGuardFix.state, { type: 'use_skill', skillIndex: 1 }, f6Pack);
    expect(stepFrontAuto.lastEvents.some((e) => e.type === 'action_ignored')).toBe(true);
    const frontAutoHint = resolveBossBattleTacticalHint(
      frontGuardFix.state,
      frontGuardFix.vm,
      f6Pack,
      false,
    );
    expect(frontAutoHint!.highlightAction).toBeNull();
    expect(frontAutoHint!.text).not.toContain('破阵前印盾');

    // With manual target on back escort (targetIndex=1) -> real step() succeeds & survives!
    const stepFrontManual = step(
      frontGuardFix.state,
      { type: 'use_skill', skillIndex: 1, targetIndex: 1 },
      f6Pack,
    );
    expect(stepFrontManual.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
    expect(stepFrontManual.party.members[0]!.hp).toBeGreaterThan(0);
    const frontManualHint = resolveBossBattleTacticalHint(
      frontGuardFix.state,
      frontGuardFix.vm,
      f6Pack,
      true,
    );
    expect(frontManualHint!.highlightAction).toBe('skill1');
    expect(frontManualHint!.text).toContain('破阵前印盾');
  });

  it('(o) [R3-F2..F5] matches real step() for active on_turn_end defensive passives, throwing boss.uid & shared allies fail-closed, on_hit drain_hp_bp / self-corrode, and rowTarget:undefined auto-target', () => {
    const safeBench = makeUnit('corrode_moss', 'ally_r3_bench', 'back', { hp: 140, maxHp: 140 });
    const bossZeroDmgIntent: BattleState['enemyIntents'] = [
      {
        actorUid: 'boss_r146_0',
        skillId: 'seal_bulwark',
        targetSide: 'enemy',
        targetRow: 'front',
        estimatedDamage: 0,
      },
    ];

    // 1. [F2] Active on_turn_end passive (`seal_rebound` +10 shield) suppresses false-positive 回末危急 alarm!
    const reboundFalseAlarmUnit = makeUnit('seal_stele', 'ally_r3_rebound_ok', 'front', {
      hp: 15,
      maxHp: 104,
      shield: 0,
      spd: 30,
      skillIds: ['seal_etch', 'seal_bulwark', 'seal_rebound'],
    });
    const reboundFalseAlarmFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      skillCooldowns: { 'ally_r3_rebound_ok:seal_bulwark': 2 },
      party: [reboundFalseAlarmUnit, safeBench],
    });
    // Real step() casting 0-defense skill `seal_etch` ends alive at 5 HP thanks to `seal_rebound` (+10 shield)!
    const afterReboundFalseAlarm = step(
      reboundFalseAlarmFix.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterReboundFalseAlarm.party.members[0]!.hp).toBe(5);
    expect(
      resolveBossBattleTacticalHint(
        reboundFalseAlarmFix.state,
        reboundFalseAlarmFix.vm,
        CONTENT_PACK,
      ),
    ).toBeNull();

    // 2. [F2] Active skill (`echo_ripple` +6 shield) + `seal_rebound` (+10 shield) survives 25 echo at 12 HP!
    const reboundComboUnit = makeUnit('seal_stele', 'ally_r3_rebound_combo', 'front', {
      hp: 12,
      maxHp: 104,
      shield: 0,
      spd: 30,
      skillIds: ['echo_ripple', 'seal_rebound'],
    });
    const reboundComboFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 25, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [reboundComboUnit, safeBench],
    });
    const afterReboundCombo = step(
      reboundComboFix.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterReboundCombo.party.members[0]!.hp).toBe(3);
    const reboundComboHint = resolveBossBattleTacticalHint(
      reboundComboFix.state,
      reboundComboFix.vm,
      CONTENT_PACK,
    );
    expect(reboundComboHint).not.toBeNull();
    expect(reboundComboHint!.highlightAction).toBe('skill0');
    expect(reboundComboHint!.text).toContain('枯井余澜');

    // 3. [F2] Corrode executes BEFORE on_turn_end passive: hp=2 + 1 corrode (2 dmg) dies BEFORE seal_rebound!
    const corrodeBeforePassiveUnit = makeUnit('seal_stele', 'ally_r3_corrode_dead', 'front', {
      hp: 2,
      maxHp: 104,
      shield: 0,
      spd: 30,
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
      skillIds: ['seal_etch', 'seal_rebound'],
    });
    const corrodeBeforePassiveFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [],
      enemyIntents: bossZeroDmgIntent,
      party: [corrodeBeforePassiveUnit, safeBench],
    });
    const afterCorrodeBefore = step(
      corrodeBeforePassiveFix.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCorrodeBefore.party.members[0]!.hp).toBe(0);
    const corrodeBeforeHint = resolveBossBattleTacticalHint(
      corrodeBeforePassiveFix.state,
      corrodeBeforePassiveFix.vm,
      CONTENT_PACK,
    );
    expect(corrodeBeforeHint).not.toBeNull();
    expect(corrodeBeforeHint!.stepTag).toBe('回末危急');

    // 4. [F3] Throwing boss.uid getter never crashes resolveBossBattleTacticalHint
    const throwingBossUidFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 25, duration: 1 }],
      party: [
        makeUnit('echo_eave', 'ally_r3_boss_uid', 'front', {
          hp: 15,
          maxHp: 100,
          skillIds: ['echo_bell'],
        }),
        safeBench,
      ],
    });
    const hostileBoss = { ...throwingBossUidFix.state.battle!.enemies[0]! };
    Object.defineProperty(hostileBoss, 'uid', {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile boss.uid');
      },
    });
    const throwingBossState: RunState = {
      ...throwingBossUidFix.state,
      battle: { ...throwingBossUidFix.state.battle!, enemies: [hostileBoss] },
    };
    expect(() => {
      resolveBossBattleTacticalHint(throwingBossState, throwingBossUidFix.vm, CONTENT_PACK);
    }).not.toThrow();

    // 5. [F4] Shared party===allies with throwing bench view getter + throwing bench.uid positional mismatch both fail closed!
    const doomedLead = makeUnit('echo_eave', 'ally_r3_doomed', 'front', {
      hp: 12,
      maxHp: 100,
      skillIds: ['echo_bell'],
    });
    const lethalBench = makeUnit('ember_candle', 'ally_r3_lethal_bench', 'back', {
      hp: 10,
      maxHp: 100,
    });
    const sharedThrowFix = buildBossEotFixture({
      bossStatuses: [{ id: 'pending_echo', stacks: 25, duration: 1 }],
      party: [doomedLead, lethalBench],
    });
    const sharedArr: UiViewModel['party'][number][] = [sharedThrowFix.vm.party[0]!];
    Object.defineProperty(sharedArr, 1, {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile shared allies[1]');
      },
    });
    sharedArr.length = 2;
    const sharedThrowVm: UiViewModel = {
      ...sharedThrowFix.vm,
      party: sharedArr,
      battle: { ...sharedThrowFix.vm.battle!, allies: sharedArr },
    };
    const sharedThrowHint = resolveBossBattleTacticalHint(
      sharedThrowFix.state,
      sharedThrowVm,
      CONTENT_PACK,
    );
    expect(sharedThrowHint).not.toBeNull();
    expect(sharedThrowHint!.text).not.toContain('[2]');
    expect(sharedThrowHint!.text).toContain('暂无稳妥替补');

    const throwingBenchUid = { ...lethalBench };
    Object.defineProperty(throwingBenchUid, 'uid', {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error('hostile bench.uid');
      },
    });
    const sparseMembers: CreatureInstance[] = [doomedLead];
    sparseMembers[2] = throwingBenchUid;
    const sparseUidState: RunState = {
      ...sharedThrowFix.state,
      party: { ...sharedThrowFix.state.party, members: sparseMembers },
    };
    const safeThirdView = {
      ...sharedThrowFix.vm.party[0]!,
      instanceId: 'unrelated_safe_ally',
      switchForecast: {
        ...sharedThrowFix.vm.party[1]!.switchForecast!,
        lethalRisk: false,
      },
    };
    const misalignedVm: UiViewModel = {
      ...sharedThrowFix.vm,
      party: [sharedThrowFix.vm.party[0]!, sharedThrowFix.vm.party[1]!, safeThirdView],
      battle: {
        ...sharedThrowFix.vm.battle!,
        allies: [sharedThrowFix.vm.party[0]!, sharedThrowFix.vm.party[1]!, safeThirdView],
      },
    };
    const sparseUidHint = resolveBossBattleTacticalHint(sparseUidState, misalignedVm, CONTENT_PACK);
    expect(sparseUidHint).not.toBeNull();
    expect(sparseUidHint!.text).not.toContain('[3]');
    expect(sparseUidHint!.text).toContain('暂无稳妥替补');

    // 6. [F5] on_hit drain_hp_bp relic turns `uni_stone_step` (+8 shield + damage) lethal in real step() -> coach excludes it!
    const drainRelic: RelicDef = {
      id: 'r146_r3_drain_500',
      name: '裂血残印',
      description: '命中敌兽时自损5%最大气血',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '命中自损5%气血',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'drain_hp_bp', target: 'self', value: 500 },
        },
      ],
    };
    const selfCorrodeShieldSkill: SkillDef = {
      id: 'r146_r3_self_corrode_shield',
      name: '腐甲逆壁',
      description: '自叠腐蚀并获得护盾',
      element: 'water',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', target: 'self', statusId: 'corrode', stacks: 3 },
        { kind: 'shield', power: 8 },
      ],
    };
    const r3Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, selfCorrodeShieldSkill],
      relics: [...CONTENT_PACK.relics, drainRelic],
    };
    const drainUnit = makeUnit(
      'seal_stele',
      'ally_r3_drain',
      'front',
      { hp: 13, maxHp: 100, shield: 0, spd: 30, skillIds: ['echo_bell', 'uni_stone_step'] },
      r3Pack,
    );
    const drainFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [drainUnit, safeBench],
      relics: [{ id: drainRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      content: r3Pack,
    });
    const afterDrain = step(drainFix.state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, r3Pack);
    expect(afterDrain.party.members[0]!.hp).toBe(0);
    const drainHint = resolveBossBattleTacticalHint(drainFix.state, drainFix.vm, r3Pack);
    expect(drainHint!.highlightAction).toBeNull();
    expect(drainHint!.text).not.toContain('磐石步');

    // 7. [F5] apply_status self-corrode adds real EoT DoT (+7 dmg for 3 stacks) turning +8 shield lethal (15 + 8 - 7 = 16 <= 20)
    const selfCorrodeUnit = makeUnit(
      'seal_stele',
      'ally_r3_self_corrode',
      'front',
      { hp: 15, maxHp: 100, shield: 0, spd: 30, skillIds: ['echo_bell', selfCorrodeShieldSkill.id] },
      r3Pack,
    );
    const selfCorrodeFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      enemyIntents: bossZeroDmgIntent,
      party: [selfCorrodeUnit, safeBench],
      content: r3Pack,
    });
    const afterSelfCorrode = step(
      selfCorrodeFix.state,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      r3Pack,
    );
    expect(afterSelfCorrode.party.members[0]!.hp).toBe(0);
    const selfCorrodeHint = resolveBossBattleTacticalHint(
      selfCorrodeFix.state,
      selfCorrodeFix.vm,
      r3Pack,
    );
    expect(selfCorrodeHint!.highlightAction).toBeNull();
    expect(selfCorrodeHint!.text).not.toContain('腐甲逆壁');

    // 8. [F5] rowTarget: undefined auto-targets livingEnemies[0] (Boss, 0 seal), NOT selectedTargetIndex=1 (escort, 2 seal) when !hasManualTargetSelection!
    const escortWithSeal = makeUnit(
      'corrode_rust',
      'escort_r3_seal2',
      'back',
      { hp: 80, maxHp: 80, statuses: [{ id: 'seal', stacks: 2, duration: 2 }], skillIds: ['seal_bulwark'] },
      r3Pack,
    );
    const aegisUnit = makeUnit(
      'seal_stele',
      'ally_r3_aegis',
      'front',
      { hp: 15, maxHp: 100, shield: 0, spd: 30, skillIds: ['echo_bell', 'seal_aegis'] },
      r3Pack,
    );
    const aegisAutoFix = buildBossEotFixture({
      bossHp: 200,
      bossSkillIds: ['seal_bulwark'],
      bossStatuses: [{ id: 'pending_echo', stacks: 22, duration: 1 }],
      escort: escortWithSeal,
      selectedTargetIndex: 1,
      enemyIntents: bossZeroDmgIntent,
      party: [aegisUnit, safeBench],
      content: r3Pack,
    });
    // Real step() without targetIndex auto-targets Boss (index 0, 0 seal) -> action_ignored!
    const afterAegisAuto = step(aegisAutoFix.state, { type: 'use_skill', skillIndex: 1 }, r3Pack);
    expect(afterAegisAuto.lastEvents.some((e) => e.type === 'action_ignored')).toBe(true);
    const aegisAutoHint = resolveBossBattleTacticalHint(
      aegisAutoFix.state,
      aegisAutoFix.vm,
      r3Pack,
      false,
    );
    expect(aegisAutoHint!.highlightAction).toBeNull();
    expect(aegisAutoHint!.text).not.toContain('金箓引盾');
  });
});
