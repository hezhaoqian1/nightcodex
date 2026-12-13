import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossArchetypeId,
  type BossBattleState,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RelicDef,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const ENG_STAT_RE = new RegExp("\\b(?:" + ["H" + "P", "A" + "TK", "D" + "EF", "S" + "PD", "R" + "NG", "D" + "PS", "E" + "OT"].join("|") + ")\\b");
const FORBIDDEN_POKE_RE = new RegExp("\\b" + "po" + "ke", "i");

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function startRealBattle(
  seed: number,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_silt' },
  ],
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, { starterParty, content, maxFloors: 5 });
  for (let steps = 0; steps < 100 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: Direction | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of DIRS) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, content);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function makeCreature(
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

function makeBossCharge(
  archetypeId: BossArchetypeId,
  phase: 1 | 2 | 3,
  overrides?: Partial<BossChargeState>,
): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId)!;
  const ch = spec.phaseCharges[phase]!;
  return {
    ultimateId: ch.ultimateId,
    element: ch.element,
    targetRow: ch.targetRow,
    basePower: ch.basePower,
    pierceShield: ch.pierceShield,
    remainingTurns: 1,
    totalTurns: ch.chargeTurns,
    interruptKinds: [...ch.interruptKinds],
    ...(ch.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: ch.interruptMinWeakness }
      : {}),
    backlashDamageBp: ch.backlashDamageBp,
    backlashWeakness: ch.backlashWeakness,
    backlashVulnerable: ch.backlashVulnerable,
    ...(ch.applyCorrode !== undefined ? { applyCorrode: ch.applyCorrode } : {}),
    ...(ch.applySeal !== undefined ? { applySeal: ch.applySeal } : {}),
    ...(ch.applyWeakness !== undefined ? { applyWeakness: ch.applyWeakness } : {}),
    ...(ch.applyVulnerable !== undefined ? { applyVulnerable: ch.applyVulnerable } : {}),
    ...(ch.applySelfEmber !== undefined ? { applySelfEmber: ch.applySelfEmber } : {}),
    ...overrides,
  };
}

function withExtraContent(
  extraSkills: readonly SkillDef[],
  extraRelics: readonly RelicDef[] = [],
): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
    relics: [...CONTENT_PACK.relics, ...extraRelics],
  };
}

function parseSinglePreviewDamage(effectSummary: string): number {
  const match = /^约 (\d+) 伤/.exec(effectSummary);
  if (!match) {
    throw new Error(`Expected single-target damage summary, got: "${effectSummary}"`);
  }
  return Number.parseInt(match[1]!, 10);
}

function getStatusStacksLocal(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit) return 0;
  return unit.statuses.reduce((sum, st) => (st.id === statusId ? sum + st.stacks : sum), 0);
}

function makeBossState(
  base: RunState,
  partyMembers: readonly CreatureInstance[],
  enemies: readonly CreatureInstance[],
  bossState: BossBattleState,
  content: ContentPack,
  options?: {
    readonly floor?: number;
    readonly turn?: number;
    readonly pactTargetUid?: string;
    readonly baseChanceBp?: number;
    readonly conditionMet?: boolean;
    readonly relics?: RunState['relics'];
    readonly omitEnemyIntents?: boolean;
  },
): RunState {
  const pactTarget =
    enemies.find((e) => e.uid === (options?.pactTargetUid ?? enemies[0]!.uid)) ?? enemies[0]!;
  const baseBp = options?.baseChanceBp ?? 2500;
  const hostilityPenaltyBp = (base.floorHostility + pactTarget.hostility) * 50;
  const weaknessBp = pactTarget.weakness * 800;
  const chanceBp = Math.max(500, Math.min(9500, baseBp + weaknessBp - hostilityPenaltyBp));
  const turn = options?.turn ?? 2;
  const enemyIntents = options?.omitEnemyIntents
    ? []
    : buildEnemyIntents(
        enemies,
        partyMembers[0],
        turn,
        content,
        {},
        partyMembers.filter((m) => m.hp > 0).length,
        partyMembers,
        10000,
        bossState,
      );
  return {
    ...base,
    floor: options?.floor ?? 3,
    floorHostility: 0,
    relics: options?.relics ?? [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [...partyMembers],
    },
    codex: {
      ...base.codex,
      entries: {},
    },
    battle: {
      ...base.battle!,
      isBoss: true,
      turn,
      enemies: [...enemies],
      enemyIntents,
      bossState,
      pactTargetUid: pactTarget.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyShieldBroken: true,
      skillCooldowns: {},
      triggeredOnceKeys: [],
      pactFactors: {
        weakness: pactTarget.weakness,
        sameClanCount: 0,
        hostility: pactTarget.hostility,
        chanceBp,
        conditionMet: options?.conditionMet ?? true,
        bondCondition: { kind: 'none' },
        breakdown: {
          baseBp,
          weaknessBp,
          sameClanBp: 0,
          hostilityPenaltyBp,
          bonusBp: 0,
        },
      },
    },
  };
}

// =============================================================================
// 1. [R115-2][P1] computeSkillImpactPreview threads bossState phase floor
// =============================================================================

describe('R115-2 [P1]: computeSkillImpactPreview threads bossState phase-threshold floor', () => {
  const baseBattle = startRealBattle(20261212);

  it('1a: skill with heavy hit + apply_status + calm_hostility crossing P1->P2 clamps boss at phase floor instead of dropping follow-up effects', () => {
    const testSkill: SkillDef = {
      id: 'test_boss_clamp_calm_weak',
      name: '镇岳封势',
      description: '重击并施加虚弱与敛抑敌意。',
      clan: 'seal',
      element: 'water',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'damage',
      power: 180,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 180, hits: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 },
        { kind: 'calm_hostility', delta: 12 },
      ],
    };
    const content = withExtraContent([testSkill]);

    const ally = makeCreature('seal_stele', 'ally_0', 'front', {
      element: 'water',
      atk: 45,
      spd: 30,
      hp: 200,
      maxHp: 200,
      skillIds: [testSkill.id],
    });
    // f3_kiln P1->P2 threshold is 5000 bp = 100 of 200 maxHp; boss sits at 110 so raw hit (>120) would falsely KO without bossState.
    const boss = makeCreature('ember_kiln', 'boss_kiln', 'front', {
      element: 'earth',
      hp: 110,
      maxHp: 200,
      shield: 0,
      def: 10,
      spd: 5,
      weakness: 0,
      hostility: 30,
      skillIds: ['basic_strike'],
      powerScaleBp: 10000,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const state = makeBossState(baseBattle, [ally], [boss], bossState, content, {
      conditionMet: false,
    });

    // Live engine execution: boss clamps at 100, transitions P1->P2, receives +2 weakness and -12 hostility.
    const afterStep = step(state, { type: 'use_skill', skillIndex: 0 }, content);
    const liveBoss = afterStep.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(liveBoss.hp).toBe(100);
    expect(afterStep.battle!.bossState?.phase).toBe(2);
    expect(liveBoss.weakness).toBe(2);
    expect(liveBoss.hostility).toBe(18);

    // Hover preview MUST preserve both follow-up effects (+2 虚弱 and 敌意 -12).
    const vm = projectRunStateToViewModel(state, { content });
    const preview = vm.battle?.activeSkills?.[0]?.impactPreview;
    expect(preview).toBeDefined();
    expect(preview!.effectSummary).toContain('+2 虚弱');
    expect(preview!.effectSummary).toContain('敌意 -12');
  });

  it('1b: multi-hit skill + follow-up status on P1 boss crossing threshold does not truncate Hit 2 or drop follow-up riders', () => {
    const multiSkill: SkillDef = {
      id: 'test_boss_clamp_multihit',
      name: '双浪镇煞',
      description: '二连重击并施加虚弱。',
      clan: 'corrode',
      element: 'metal',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'damage',
      power: 160,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 160, hits: 2 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 },
      ],
    };
    const singleRefSkill: SkillDef = {
      ...multiSkill,
      id: 'test_boss_clamp_single_ref',
      effects: [{ kind: 'damage', power: 160, hits: 1 }],
    };
    const content = withExtraContent([multiSkill, singleRefSkill]);

    const ally = makeCreature('corrode_silt', 'ally_0', 'front', {
      element: 'metal',
      atk: 50,
      spd: 30,
      hp: 200,
      maxHp: 200,
      skillIds: [multiSkill.id, singleRefSkill.id],
    });
    // f3_abyss P1->P2 threshold is 5000 bp = 100 of 200 maxHp; Hit 1 alone (>130) exceeds hp(110)+shield(10)=120.
    const boss = makeCreature('corrode_abyss', 'boss_abyss', 'front', {
      element: 'water',
      hp: 110,
      maxHp: 200,
      shield: 10,
      def: 10,
      spd: 5,
      weakness: 0,
      powerScaleBp: 10000,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const state = makeBossState(baseBattle, [ally], [boss], bossState, content, {
      conditionMet: false,
    });

    // Live engine: BOTH hits resolve on the phase-clamped boss (2 attack_resolved events), shield breaks, +2 weakness sticks.
    const afterStep = step(state, { type: 'use_skill', skillIndex: 0 }, content);
    const attackEvents = afterStep.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === ally.uid && ev.targetUid === boss.uid,
    );
    expect(attackEvents).toHaveLength(2);
    const liveBoss = afterStep.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(liveBoss.hp).toBe(100);
    expect(liveBoss.weakness).toBe(2);

    const vm = projectRunStateToViewModel(state, { content });
    const multiPreview = vm.battle?.activeSkills?.[0]?.impactPreview;
    const singlePreview = vm.battle?.activeSkills?.[1]?.impactPreview;
    expect(multiPreview).toBeDefined();
    expect(singlePreview).toBeDefined();
    const singleDmg = parseSinglePreviewDamage(singlePreview!.effectSummary);
    const multiDmg = parseSinglePreviewDamage(multiPreview!.effectSummary);
    expect(singleDmg).toBeGreaterThan(120);
    expect(multiDmg).toBe(singleDmg * 2);
    expect(multiPreview!.effectSummary).toContain('破盾 10→0');
    expect(multiPreview!.effectSummary).toContain('+2 虚弱');
  });

  it('1c (final-phase control): final-phase boss with no remaining floor still stops after lethal Hit 1 and omits dead-target riders', () => {
    const lethalSkill: SkillDef = {
      id: 'test_final_phase_lethal',
      name: '断岳终击',
      description: '二连重击并施加虚弱与敛抑敌意。',
      clan: 'seal',
      element: 'water',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'damage',
      power: 180,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 180, hits: 2 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 },
        { kind: 'calm_hostility', delta: 12 },
      ],
    };
    const singleRef: SkillDef = {
      ...lethalSkill,
      id: 'test_final_phase_single',
      effects: [{ kind: 'damage', power: 180, hits: 1 }],
    };
    const content = withExtraContent([lethalSkill, singleRef]);

    const ally = makeCreature('seal_stele', 'ally_0', 'front', {
      element: 'water',
      atk: 50,
      spd: 30,
      hp: 200,
      maxHp: 200,
      skillIds: [lethalSkill.id, singleRef.id],
    });
    const boss = makeCreature('ember_kiln', 'boss_kiln_p2', 'front', {
      element: 'fire',
      hp: 40,
      maxHp: 200,
      shield: 0,
      def: 10,
      spd: 5,
      weakness: 0,
      hostility: 30,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const state = makeBossState(baseBattle, [ally], [boss], bossState, content);

    const afterStep = step(state, { type: 'use_skill', skillIndex: 0 }, content);
    const attackEvents = afterStep.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === ally.uid && ev.targetUid === boss.uid,
    );
    expect(attackEvents).toHaveLength(1);

    const vm = projectRunStateToViewModel(state, { content });
    const multiPreview = vm.battle?.activeSkills?.[0]?.impactPreview!;
    const singlePreview = vm.battle?.activeSkills?.[1]?.impactPreview!;
    expect(parseSinglePreviewDamage(multiPreview.effectSummary)).toBe(
      parseSinglePreviewDamage(singlePreview.effectSummary),
    );
    expect(multiPreview.effectSummary).not.toContain('+2 虚弱');
    expect(multiPreview.effectSummary).not.toContain('敌意 -12');
  });
});

// =============================================================================
// 2. [R115-3][P1] computePactSetupHint boss ult status application on simCaster
// =============================================================================

describe('R115-3 [P1]: computePactSetupHint applies boss ultimate statuses onto simCaster before turn-end and next-turn skill preview', () => {
  const baseBattle = startRealBattle(20261213);

  it('2a: applyCorrode on unleashing boss ultimate kills low-vitality surviving bench ally at turn-end -> hint rejected (both with intents and without intents)', () => {
    const pactSkill: SkillDef = {
      id: 'test_ult_corrode_pact',
      name: '清心抑威',
      description: '对敌施加虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const idleSkill: SkillDef = {
      id: 'test_ult_idle_guard',
      name: '守势',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const content = withExtraContent([pactSkill, idleSkill]);

    // First probe the exact boss ultimate hit damage on bench via live step() with high vitality.
    const active = makeCreature('seal_stele', 'ally_active', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 15,
      spd: 20,
      skillIds: [idleSkill.id],
    });
    const probeBench = makeCreature('seal_slip', 'ally_bench', 'back', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 20,
      spd: 12,
      skillIds: [pactSkill.id],
    });
    const boss = makeCreature('corrode_abyss', 'boss_abyss_p2', 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 12,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['basic_strike'],
      powerScaleBp: 10000,
    });
    const charge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 40,
      pierceShield: false,
      remainingTurns: 1,
      applyCorrode: 4, // turn-end corrode dot = floor((4 * 9 + 2) / 4) = 9
      applyWeakness: 0,
      applyVulnerable: 0,
      applySeal: 0,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge,
    };

    const probeState = makeBossState(baseBattle, [active, probeBench], [boss], bossState, content);
    const probeAfter = step(probeState, { type: 'switch_active', memberIndex: 1 }, content);
    const ultEv = probeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.targetUid === probeBench.uid,
    );
    expect(ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0).toBeGreaterThan(0);
    const ultDmg = ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0;
    const corrodeDot = Math.max(1, Math.floor((4 * 9 + 2) / 4)); // 9

    // Give bench hp = ultDmg + corrodeDot - 2: SURVIVES boss ult with 7 hp, then DIES to turn-end corrode (7 - 9 -> 0)!
    const doomedBench: CreatureInstance = { ...probeBench, hp: ultDmg + corrodeDot - 2 };
    const doomedWithIntents = makeBossState(
      baseBattle,
      [active, doomedBench],
      [boss],
      bossState,
      content,
    );
    const doomedLive = step(doomedWithIntents, { type: 'switch_active', memberIndex: 1 }, content);
    const liveBenchAfter = doomedLive.party.members.find((m) => m.uid === doomedBench.uid)!;
    expect(liveBenchAfter.hp).toBe(0);
    expect(
      doomedLive.lastEvents.some(
        (ev) => ev.type === 'status_damage' && ev.targetUid === doomedBench.uid && ev.statusId === 'corrode',
      ),
    ).toBe(true);

    // With full enemyIntents: must reject suicidal switch-in.
    const vmWithIntents = projectRunStateToViewModel(doomedWithIntents, { content });
    expect(vmWithIntents.battle?.binding?.pactSetupHint).toBeNull();

    // Even with stale/empty enemyIntents (where switchForecast did NOT simulate boss ult):
    // computePactSetupHint's switchBossUnleashes MUST STILL apply ult damage + applyCorrode and reject!
    const doomedNoIntents = makeBossState(
      baseBattle,
      [active, doomedBench],
      [boss],
      bossState,
      content,
      { omitEnemyIntents: true },
    );
    const doomedNoIntentsLive = step(
      doomedNoIntents,
      { type: 'switch_active', memberIndex: 1 },
      content,
    );
    expect(doomedNoIntentsLive.party.members.find((m) => m.uid === doomedBench.uid)!.hp).toBe(0);
    const vmNoIntents = projectRunStateToViewModel(doomedNoIntents, { content });
    expect(vmNoIntents.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('2b: applyWeakness on unleashing boss ultimate reduces simCaster next-turn damage so phantom shield-break weakness hint is rejected', () => {
    const breakStrike: SkillDef = {
      id: 'test_ult_weak_break_strike',
      name: '破壁重击',
      description: '单体打击以测破盾。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'damage',
      power: 100,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 100, hits: 1 }],
    };
    const idleSkill: SkillDef = {
      id: 'test_ult_weak_idle',
      name: '凝神',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const breakWeakRelic: RelicDef = {
      id: 'test_relic_break_weak',
      name: '碎壁印',
      category: 'combat',
      rarity: 'common',
      description: '破盾施虚弱',
      synergyTags: ['seal'],
      upsideSummary: '破盾施虚弱',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_break',
          op: { op: 'apply_weakness', target: 'enemy', stacks: 2 },
        },
      ],
    };
    const content = withExtraContent([breakStrike, idleSkill], [breakWeakRelic]);

    const active = makeCreature('seal_stele', 'ally_active', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 15,
      spd: 20,
      skillIds: [idleSkill.id],
    });
    const bench = makeCreature('seal_slip', 'ally_bench', 'back', {
      element: 'earth',
      atk: 25,
      def: 20,
      spd: 12,
      hp: 200,
      maxHp: 200,
      shield: 0,
      weakness: 0,
      skillIds: [breakStrike.id],
    });
    // Measure unweakened vs weakened (weakness=3 -> 0.79x) hit damage against boss!
    const bossTemplate = makeCreature('corrode_abyss', 'boss_abyss_weak', 'front', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 10,
      def: 12,
      spd: 6,
      weakness: 0,
      hostility: 10,
      powerScaleBp: 10000,
    });
    const charge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 30,
      pierceShield: false,
      remainingTurns: 1,
      applyCorrode: 0,
      applyWeakness: 3, // -21% offense penalty on incoming simCaster!
      applyVulnerable: 0,
      applySeal: 0,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: bossTemplate.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge,
    };

    // Probe unweakened damage (no ult) vs weakened damage (after ult applyWeakness=3).
    const unweakenedProbe = makeBossState(
      baseBattle,
      [bench],
      [bossTemplate],
      { ...bossState, charge: null },
      content,
    );
    const unweakenedStep = step(unweakenedProbe, { type: 'use_skill', skillIndex: 0 }, content);
    const unweakenedEv = unweakenedStep.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === bench.uid && ev.targetUid === bossTemplate.uid,
    );
    const unweakenedDmg = unweakenedEv && unweakenedEv.type === 'attack_resolved' ? unweakenedEv.damage : 0;

    const weakenedProbeState = makeBossState(
      baseBattle,
      [active, bench],
      [bossTemplate],
      bossState,
      content,
    );
    const afterSwitch = step(weakenedProbeState, { type: 'switch_active', memberIndex: 1 }, content);
    expect(afterSwitch.party.members[1]!.weakness).toBe(3);
    const afterCast = step(afterSwitch, { type: 'use_skill', skillIndex: 0 }, content);
    const weakenedEv = afterCast.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === bench.uid && ev.targetUid === bossTemplate.uid,
    );
    const weakenedDmg = weakenedEv && weakenedEv.type === 'attack_resolved' ? weakenedEv.damage : 0;
    expect(unweakenedDmg).toBeGreaterThan(weakenedDmg + 2);

    // Place boss shield strictly between weakenedDmg and unweakenedDmg:
    // - Without ult weakness (0): bench breaks shield -> breakWeakRelic grants +2 weakness (+16% pact chance)!
    // - With ult weakness (3): bench FAILS to break shield -> 0 weakness (+0% pact chance)!
    const thresholdShield = weakenedDmg + 2;
    expect(thresholdShield).toBeLessThanOrEqual(unweakenedDmg);

    const shieldedBoss: CreatureInstance = { ...bossTemplate, shield: thresholdShield };
    const scenarioState = makeBossState(
      baseBattle,
      [active, bench],
      [shieldedBoss],
      bossState,
      content,
      {
        relics: [
          {
            id: breakWeakRelic.id,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
      },
    );

    // Verify live step(): switch -> ult applies weakness=3 -> next-turn cast FAILS to break shield -> boss weakness stays 0!
    const liveTurn1 = step(scenarioState, { type: 'switch_active', memberIndex: 1 }, content);
    expect(liveTurn1.party.members[1]!.weakness).toBe(3);
    const liveTurn2 = step(liveTurn1, { type: 'use_skill', skillIndex: 0 }, content);
    const liveBossEnd = liveTurn2.battle!.enemies.find((e) => e.uid === shieldedBoss.uid)!;
    expect(liveBossEnd.shield).toBeGreaterThan(0);
    expect(liveBossEnd.weakness).toBe(0);

    // UI hint MUST match live step() and return null (no phantom break-weakness hint!).
    const vm = projectRunStateToViewModel(scenarioState, { content });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('2c: applySeal and applyVulnerable (with turn-end transient decay) on boss ult govern next-turn stack-gated skill & targetRow back does not bleed onto front simCaster', () => {
    const sealCostSkill: SkillDef = {
      id: 'test_ult_self_seal_cost',
      name: '借印镇心',
      description: '耗自身印记施虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'stacks', statusId: 'seal', from: 'self', amount: 2 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const vulnCost1Skill: SkillDef = {
      id: 'test_ult_self_vuln_1',
      name: '裂甲反制',
      description: '耗自身 1 层易伤施虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'stacks', statusId: 'vulnerable', from: 'self', amount: 1 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const vulnCost2Skill: SkillDef = {
      id: 'test_ult_self_vuln_2',
      name: '重创反制',
      description: '耗自身 2 层易伤施虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'stacks', statusId: 'vulnerable', from: 'self', amount: 2 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const idleSkill: SkillDef = {
      id: 'test_ult_sv_idle',
      name: '守势',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const content = withExtraContent([sealCostSkill, vulnCost1Skill, vulnCost2Skill, idleSkill]);

    const active = makeCreature('seal_stele', 'ally_active', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 15,
      spd: 20,
      skillIds: [idleSkill.id],
    });
    const boss = makeCreature('corrode_fume', 'boss_fume_p2', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 10,
      def: 12,
      spd: 6,
      weakness: 0,
      hostility: 10,
    });

    // Subcase (i): applySeal=2 (does NOT decay at turn-end) unlocks self seal×2 skill on Turn 2.
    const chargeAll = makeBossCharge('f3_fume', 2, {
      targetRow: 'all',
      basePower: 30,
      pierceShield: false,
      remainingTurns: 1,
      applyCorrode: 0,
      applySeal: 2,
      applyWeakness: 0,
      applyVulnerable: 2, // Decays 2 -> 1 at switch-turn end!
    });
    const bossStateAll: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: chargeAll,
    };

    const sealBench = makeCreature('seal_slip', 'ally_seal', 'back', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 20,
      spd: 12,
      statuses: [],
      skillIds: [sealCostSkill.id],
    });
    const sealState = makeBossState(baseBattle, [active, sealBench], [boss], bossStateAll, content);
    const sealLive1 = step(sealState, { type: 'switch_active', memberIndex: 1 }, content);
    expect(getStatusStacksLocal(sealLive1.party.members[1], 'seal')).toBe(2);
    expect(getStatusStacksLocal(sealLive1.party.members[1], 'vulnerable')).toBe(1);
    const sealLive2 = step(sealLive1, { type: 'use_skill', skillIndex: 0 }, content);
    expect(sealLive2.battle!.enemies[0]!.weakness).toBe(2);
    const sealVm = projectRunStateToViewModel(sealState, { content });
    expect(sealVm.battle?.binding?.pactSetupHint).toContain('借印镇心');
    expect(sealVm.battle?.binding?.pactSetupHint).toContain('+16%');

    // Subcase (ii): applyVulnerable=2 decays to 1 at switch-turn end -> cost=1 IS castable, cost=2 is NOT!
    const vuln1Bench: CreatureInstance = {
      ...sealBench,
      uid: 'ally_vuln1',
      skillIds: [vulnCost1Skill.id],
    };
    const vuln1State = makeBossState(baseBattle, [active, vuln1Bench], [boss], bossStateAll, content);
    const vuln1Live1 = step(vuln1State, { type: 'switch_active', memberIndex: 1 }, content);
    expect(getStatusStacksLocal(vuln1Live1.party.members[1], 'vulnerable')).toBe(1);
    const vuln1Live2 = step(vuln1Live1, { type: 'use_skill', skillIndex: 0 }, content);
    expect(vuln1Live2.battle!.enemies[0]!.weakness).toBe(2);
    const vuln1Vm = projectRunStateToViewModel(vuln1State, { content });
    expect(vuln1Vm.battle?.binding?.pactSetupHint).toContain('裂甲反制');

    const vuln2Bench: CreatureInstance = {
      ...sealBench,
      uid: 'ally_vuln2',
      skillIds: [vulnCost2Skill.id],
    };
    const vuln2State = makeBossState(baseBattle, [active, vuln2Bench], [boss], bossStateAll, content);
    const vuln2Live1 = step(vuln2State, { type: 'switch_active', memberIndex: 1 }, content);
    expect(getStatusStacksLocal(vuln2Live1.party.members[1], 'vulnerable')).toBe(1);
    const vuln2Vm = projectRunStateToViewModel(vuln2State, { content });
    expect(vuln2Vm.battle?.binding?.pactSetupHint).toBeNull();

    // Subcase (iii): targetRow === 'back' hits the OTHER living bench unit (old active), NOT incoming front simCaster!
    const chargeBack = makeBossCharge('f3_fume', 2, {
      ...chargeAll,
      targetRow: 'back',
    });
    const bossStateBack: BossBattleState = { ...bossStateAll, charge: chargeBack };
    const backState = makeBossState(baseBattle, [active, sealBench], [boss], bossStateBack, content);
    const backLive1 = step(backState, { type: 'switch_active', memberIndex: 1 }, content);
    expect(getStatusStacksLocal(backLive1.party.members[1], 'seal')).toBe(0);
    expect(getStatusStacksLocal(backLive1.party.members[0], 'seal')).toBe(2);
    const backVm = projectRunStateToViewModel(backState, { content });
    expect(backVm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('2d (negative/survival control): bench ally surviving BOTH boss ult damage + applyCorrode turn-end tick (with 2 vitality left) still gets exact valid hint (no double-subtraction)', () => {
    const pactSkill: SkillDef = {
      id: 'test_ult_survive_pact',
      name: '稳势抑威',
      description: '对敌施加虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const idleSkill: SkillDef = {
      id: 'test_ult_survive_idle',
      name: '守势',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const content = withExtraContent([pactSkill, idleSkill]);

    const active = makeCreature('seal_stele', 'ally_active', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 15,
      spd: 20,
      skillIds: [idleSkill.id],
    });
    const probeBench = makeCreature('seal_slip', 'ally_bench_survive', 'back', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 20,
      spd: 12,
      skillIds: [pactSkill.id],
    });
    const boss = makeCreature('corrode_abyss', 'boss_abyss_survive', 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 12,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['basic_strike'],
      powerScaleBp: 10000,
    });
    const charge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 40,
      pierceShield: false,
      remainingTurns: 1,
      applyCorrode: 4, // turn-end dot = 9; if double-subtracted, 2 - 9 -> 0 would falsely kill!
      applyWeakness: 0,
      applyVulnerable: 0,
      applySeal: 0,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge,
    };

    const probeState = makeBossState(baseBattle, [active, probeBench], [boss], bossState, content);
    const probeAfter = step(probeState, { type: 'switch_active', memberIndex: 1 }, content);
    const ultEv = probeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.targetUid === probeBench.uid,
    );
    const ultDmg = ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0;
    const corrodeDot = Math.max(1, Math.floor((4 * 9 + 2) / 4)); // 9

    // Calibrate hp = ultDmg + corrodeDot + 2 so bench survives with EXACTLY 2 hp!
    const survivorBench: CreatureInstance = { ...probeBench, hp: ultDmg + corrodeDot + 2 };
    const surviveState = makeBossState(
      baseBattle,
      [active, survivorBench],
      [boss],
      bossState,
      content,
    );

    const liveTurn1 = step(surviveState, { type: 'switch_active', memberIndex: 1 }, content);
    const liveSurvivor = liveTurn1.party.members.find((m) => m.uid === survivorBench.uid)!;
    expect(liveSurvivor.hp).toBe(2);
    expect(getStatusStacksLocal(liveSurvivor, 'corrode')).toBe(3);

    const liveTurn2 = step(liveTurn1, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveTurn2.battle!.enemies[0]!.weakness).toBe(2);

    const vm = projectRunStateToViewModel(surviveState, { content });
    expect(vm.battle?.binding?.pactSetupHint).toContain('稳势抑威');
    expect(vm.battle?.binding?.pactSetupHint).toContain('+16%');

    // Stale non-ultimate boss intent alongside remainingTurns=1 charge must be skipped
    // (mirroring combat.ts:2027,2897-2900) so it is never double-counted with applyBossUltimateForPactHint.
    const surviveStateWithStaleNormalIntent: RunState = {
      ...surviveState,
      battle: {
        ...surviveState.battle!,
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 20,
          },
        ],
      },
    };
    const liveStaleTurn1 = step(
      surviveStateWithStaleNormalIntent,
      { type: 'switch_active', memberIndex: 1 },
      content,
    );
    expect(liveStaleTurn1.party.members.find((m) => m.uid === survivorBench.uid)!.hp).toBe(2);
    const vmStale = projectRunStateToViewModel(surviveStateWithStaleNormalIntent, { content });
    expect(vmStale.battle?.binding?.pactSetupHint).toContain('稳势抑威');
    expect(vmStale.battle?.binding?.pactSetupHint).toContain('+16%');
  });
});

// =============================================================================
// 3. Static Redline Hygiene Guard on src/ui/liveAdapter.ts
// =============================================================================

describe('R115-2/3 static redline hygiene guard on src/ui/liveAdapter.ts', () => {
  it('has zero English stat abbrev leaks, zero deep sim imports, zero unsafe escapes, and zero forbidden terms', () => {
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toMatch(ENG_STAT_RE);
    expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
    expect(src).not.toMatch(new RegExp(["@ts-" + "ignore", "@ts-" + "expect-error", "eslint-" + "disable", "\\bMath\\." + "random\\b"].join("|")));
    expect(src).not.toMatch(FORBIDDEN_POKE_RE);
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
