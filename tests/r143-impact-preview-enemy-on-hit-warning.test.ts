import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type BossBattleState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label}: leaked __proto__`).not.toContain('__proto__');
  expect(text, `${label}: leaked constructor`).not.toContain('constructor');
  expect(text, `${label}: leaked prototype`).not.toContain('prototype');
  expect(text, `${label}: leaked star`).not.toContain('\u2605');
}

function getStatusStacks(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit) return 0;
  if (statusId === 'weakness') return unit.weakness;
  return unit.statuses
    .filter((st) => st.id === statusId)
    .reduce((sum, st) => sum + st.stacks, 0);
}

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'water',
    clan: overrides.clan ?? species?.clan ?? 'corrode',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 180,
    maxHp: overrides.maxHp ?? 180,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 22,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 30,
    charge: overrides.charge ?? 4,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 30,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    ...(overrides.powerScaleBp !== undefined ? { powerScaleBp: overrides.powerScaleBp } : {}),
  };
}

function makeBattleRun(opts: {
  readonly attacker: CreatureInstance;
  readonly bench?: readonly CreatureInstance[];
  readonly enemies: readonly CreatureInstance[];
  readonly bossState?: BossBattleState;
  readonly isBoss?: boolean;
  readonly floor?: number;
  readonly content?: ContentPack;
}): RunState {
  const base = createRun(20261214, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: opts.content ?? CONTENT_PACK,
    maxFloors: 5,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    floor: opts.floor ?? 2,
    phase: 'battle',
    relics: [],
    lastEvents: [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [opts.attacker, ...(opts.bench ?? [])],
    },
    battle: {
      encounterId: opts.isBoss ? 'enc_f3_boss_kiln' : 'enc_r143_test',
      isBoss: opts.isBoss ?? false,
      turn: 1,
      enemies: opts.enemies,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: firstLiving?.uid ?? null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 30,
        chanceBp: 2500,
        breakdown: {
          baseBp: 3000,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 500,
        },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      ...(opts.bossState !== undefined ? { bossState: opts.bossState } : {}),
    },
  };
}

function withSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

const PLAIN_HIT: SkillDef = {
  id: 'test_r143_plain_hit',
  name: '素锋直击',
  description: '测试用纯伤害单体招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 22,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 22 }],
};

const HEAVY_LETHAL_HIT: SkillDef = {
  id: 'test_r143_lethal_hit',
  name: '断岳重斩',
  description: '测试用一击必杀单体招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 500,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 500 }],
};

const PIERCE_HIT: SkillDef = {
  id: 'test_r143_pierce_hit',
  name: '透壁穿锋',
  description: '测试用穿盾单体招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 18,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 18, pierceShield: true }],
};

const TWO_HIT_FINISHER: SkillDef = {
  id: 'test_r143_two_hit_finisher',
  name: '双连决斩',
  description: '测试用两段连击（首段扣血留存，次段斩杀）',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 20,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 20, hits: 2 }],
};

const STRIP_ONLY: SkillDef = {
  id: 'test_r143_strip_only',
  name: '纯剥护壁',
  description: '测试用纯剥盾无直伤招式',
  element: 'water',
  clan: 'seal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'strip_shield',
  power: 20,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'strip_shield', power: 20 }],
};

const CORRODE_STATUS_ONLY: SkillDef = {
  id: 'test_r143_corrode_only',
  name: '暗蚀浸染',
  description: '测试用仅挂腐蚀零直伤招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'apply_status',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 3 }],
};

const CORRODE_DETONATE_HIT: SkillDef = {
  id: 'test_r143_corrode_detonate',
  name: '引蚀爆裂',
  description: '测试用引爆腐蚀招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 12,
  cost: { type: 'none', amount: 0 },
  effects: [
    {
      kind: 'detonate_status',
      statusId: 'corrode',
      from: 'target',
      consumeAll: true,
      powerPerStack: 12,
      bonusEffect: 'damage',
    },
  ],
};

const AOE_HIT: SkillDef = {
  id: 'test_r143_aoe_hit',
  name: '横潮群击',
  description: '测试用全体伤害招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_all',
  effect: 'damage',
  power: 22,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 22 }],
};

const LOCK_THEN_HIT: SkillDef = {
  id: 'test_r143_lock_then_hit',
  name: '先封后击',
  description: '测试用先施封能再打直伤招式',
  element: 'water',
  clan: 'seal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 20,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 },
    { kind: 'damage', power: 20 },
  ],
};

const HIT_THEN_LOCK: SkillDef = {
  id: 'test_r143_hit_then_lock',
  name: '先击后封',
  description: '测试用先打直伤再施封能招式',
  element: 'water',
  clan: 'seal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 20,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 20 },
    { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 },
  ],
};

const BASE_TEST_PACK = withSkills([
  PLAIN_HIT,
  HEAVY_LETHAL_HIT,
  PIERCE_HIT,
  TWO_HIT_FINISHER,
  STRIP_ONLY,
  CORRODE_STATUS_ONLY,
  CORRODE_DETONATE_HIT,
  AOE_HIT,
  LOCK_THEN_HIT,
  HIT_THEN_LOCK,
]);

describe('Wave R143 — Skill Impact Preview Enemy on_hit Retaliation Warning', () => {
  describe('(a) All 6 real CONTENT_PACK on_hit passives + real step() parity', () => {
    const ALL_REAL_ON_HIT_CASES: ReadonlyArray<{
      readonly skillId: string;
      readonly speciesId: string;
      readonly expectedTag: string;
      readonly verifySimEffect: (before: RunState, after: RunState) => void;
    }> = [
      {
        skillId: 'ember_flare',
        speciesId: 'ember_shrine',
        expectedTag: '敌反「灰龛返照」(敌+1烬)',
        verifySimEffect: (_before, after) => {
          const enemy = after.battle!.enemies[0]!;
          expect(getStatusStacks(enemy, 'ember')).toBeGreaterThanOrEqual(1);
        },
      },
      {
        skillId: 'uni_rubble_ward',
        speciesId: 'corrode_salt',
        expectedTag: '敌反「颓垣返盾」(敌盾/我+1虚弱)',
        verifySimEffect: (_before, after) => {
          const enemy = after.battle!.enemies[0]!;
          const player = after.party.members[0]!;
          expect(enemy.shield).toBeGreaterThan(0);
          expect(getStatusStacks(player, 'weakness')).toBeGreaterThanOrEqual(1);
        },
      },
      {
        skillId: 'uni_tide_calm',
        speciesId: 'echo_tide',
        expectedTag: '敌反「潮息返韵」(敌愈/我+1鸣)',
        verifySimEffect: (before, after) => {
          const enemyBefore = before.battle!.enemies[0]!;
          const enemyAfter = after.battle!.enemies[0]!;
          const playerAfter = after.party.members[0]!;
          expect(getStatusStacks(playerAfter, 'echo')).toBeGreaterThanOrEqual(1);
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'heal_resolved' && ev.targetUid === enemyBefore.uid && ev.amount > 0,
            ),
          ).toBe(true);
          // Enemy-cast calm_hostility NEVER reduces enemy hostility
          expect(enemyAfter.hostility).toBe(enemyBefore.hostility);
        },
      },
      {
        skillId: 'corrode_lime',
        speciesId: 'corrode_loam',
        expectedTag: '敌反「冢灰反蚀」(我+1蚀/我+2易伤)',
        verifySimEffect: (_before, after) => {
          const player = after.party.members[0]!;
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'status_applied' && ev.targetUid === player.uid && ev.statusId === 'corrode',
            ),
          ).toBe(true);
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'status_applied' && ev.targetUid === player.uid && ev.statusId === 'vulnerable',
            ),
          ).toBe(true);
        },
      },
      {
        skillId: 'seal_glare',
        speciesId: 'seal_mirror',
        expectedTag: '敌反「鉴影反印」(敌+1充能/我+2印)',
        verifySimEffect: (before, after) => {
          const enemyBefore = before.battle!.enemies[0]!;
          const enemyAfter = after.battle!.enemies[0]!;
          const playerAfter = after.party.members[0]!;
          expect(getStatusStacks(playerAfter, 'seal')).toBeGreaterThanOrEqual(2);
          expect(enemyAfter.charge).toBeGreaterThan(enemyBefore.charge);
        },
      },
      {
        skillId: 'seal_arch_seal',
        speciesId: 'seal_gate',
        expectedTag: '敌反「双阙合印」(敌盾/敌+1充能/我+1印)',
        verifySimEffect: (before, after) => {
          const enemyBefore = before.battle!.enemies[0]!;
          const enemyAfter = after.battle!.enemies[0]!;
          const playerAfter = after.party.members[0]!;
          expect(enemyAfter.shield).toBeGreaterThan(0);
          expect(enemyAfter.charge).toBeGreaterThan(enemyBefore.charge);
          expect(getStatusStacks(playerAfter, 'seal')).toBeGreaterThanOrEqual(1);
          // Enemy-cast calm_hostility NEVER reduces enemy hostility
          expect(enemyAfter.hostility).toBe(enemyBefore.hostility);
        },
      },
    ];

    it('covers every on_hit passive present in CONTENT_PACK', () => {
      const packOnHitIds = CONTENT_PACK.skills
        .filter((sk) => sk.trigger === 'on_hit')
        .map((sk) => sk.id)
        .sort();
      const testedIds = ALL_REAL_ON_HIT_CASES.map((c) => c.skillId).sort();
      expect(testedIds).toEqual(packOnHitIds);
    });

    for (const tc of ALL_REAL_ON_HIT_CASES) {
      it(`previews "${tc.expectedTag}" and matches real step() for ${tc.speciesId} (${tc.skillId})`, () => {
        const enemy = makeUnit({
          uid: `foe_${tc.skillId}`,
          speciesId: tc.speciesId,
          hp: 200,
          maxHp: 200,
          shield: 0,
          def: 10,
          spd: 5,
          charge: 0,
          maxCharge: 4,
          hostility: 30,
          // Keep enemy's real on_hit passive while avoiding unrelated enemy active side-effects
          skillIds: ['basic_strike', tc.skillId],
        });
        const attacker = makeUnit({
          uid: 'ally_r143',
          speciesId: 'corrode_moss',
          hp: 220,
          maxHp: 220,
          atk: 22,
          spd: 30,
          skillIds: [PLAIN_HIT.id],
        });
        const run = makeBattleRun({ attacker, enemies: [enemy], content: BASE_TEST_PACK });
        const vm = projectRunStateToViewModel(run, { content: BASE_TEST_PACK });
        const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;

        expect(summary).toContain(tc.expectedTag);
        expect(summary.split(' · ').length).toBeLessThanOrEqual(4);
        assertCleanPlayerCopy(summary, tc.skillId);

        const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, BASE_TEST_PACK);
        expect(after.phase).toBe('battle');
        tc.verifySimEffect(run, after);
      });
    }

    it('respects enemy charge_lock for seal_glare & seal_arch_seal (both pre-existing and pre-damage vs post-damage order)', () => {
      // 1. Pre-existing charge_lock on enemy blocks gain_charge in both sim and preview
      const lockedMirror = makeUnit({
        uid: 'foe_locked_mirror',
        speciesId: 'seal_mirror',
        hp: 200,
        maxHp: 200,
        shield: 0,
        spd: 5,
        charge: 0,
        maxCharge: 4,
        statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
        skillIds: ['basic_strike', 'seal_glare'],
      });
      const lockedGate = makeUnit({
        uid: 'foe_locked_gate',
        speciesId: 'seal_gate',
        hp: 200,
        maxHp: 200,
        shield: 0,
        spd: 5,
        charge: 0,
        maxCharge: 4,
        statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
        skillIds: ['basic_strike', 'seal_arch_seal'],
      });
      const attacker = makeUnit({
        uid: 'ally_lock_check',
        speciesId: 'corrode_moss',
        hp: 220,
        maxHp: 220,
        atk: 22,
        spd: 30,
        skillIds: [PLAIN_HIT.id, LOCK_THEN_HIT.id, HIT_THEN_LOCK.id],
      });

      const runLockedMirror = makeBattleRun({
        attacker,
        enemies: [lockedMirror],
        content: BASE_TEST_PACK,
      });
      const vmLockedMirror = projectRunStateToViewModel(runLockedMirror, { content: BASE_TEST_PACK });
      const lockedMirrorSummary = vmLockedMirror.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(lockedMirrorSummary).toContain('敌反「鉴影反印」(我+2印)');
      expect(lockedMirrorSummary).not.toContain('充能');
      assertCleanPlayerCopy(lockedMirrorSummary, 'locked_mirror');

      const afterLockedMirror = step(
        runLockedMirror,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        BASE_TEST_PACK,
      );
      // Enemy had charge_lock -> seal_glare gave 0 charge (and enemy basic_strike on same turn also blocked)
      expect(afterLockedMirror.battle!.enemies[0]!.charge).toBe(0);
      expect(getStatusStacks(afterLockedMirror.party.members[0]!, 'seal')).toBeGreaterThanOrEqual(2);

      const runLockedGate = makeBattleRun({
        attacker,
        enemies: [lockedGate],
        content: BASE_TEST_PACK,
      });
      const vmLockedGate = projectRunStateToViewModel(runLockedGate, { content: BASE_TEST_PACK });
      const lockedGateSummary = vmLockedGate.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(lockedGateSummary).toContain('敌反「双阙合印」(敌盾/我+1印)');
      expect(lockedGateSummary).not.toContain('充能');
      assertCleanPlayerCopy(lockedGateSummary, 'locked_gate');

      // 2. Effect order parity: [charge_lock, damage] blocks seal_glare charge; [damage, charge_lock] does NOT!
      const unlockedMirror = makeUnit({
        uid: 'foe_order_mirror',
        speciesId: 'seal_mirror',
        hp: 200,
        maxHp: 200,
        shield: 0,
        spd: 5,
        charge: 0,
        maxCharge: 4,
        statuses: [],
        skillIds: ['basic_strike', 'seal_glare'],
      });
      const runOrder = makeBattleRun({
        attacker,
        enemies: [unlockedMirror],
        content: BASE_TEST_PACK,
      });
      const vmOrder = projectRunStateToViewModel(runOrder, { content: BASE_TEST_PACK });
      const lockThenHitSummary = vmOrder.battle!.activeSkills![1]!.impactPreview!.effectSummary;
      const hitThenLockSummary = vmOrder.battle!.activeSkills![2]!.impactPreview!.effectSummary;

      expect(lockThenHitSummary).toContain('敌反「鉴影反印」(我+2印)');
      expect(lockThenHitSummary).not.toContain('敌+1充能');
      expect(hitThenLockSummary).toContain('敌反「鉴影反印」(敌+1充能/我+2印)');

      const afterLockThenHit = step(
        runOrder,
        { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
        BASE_TEST_PACK,
      );
      expect(afterLockThenHit.battle!.enemies[0]!.charge).toBe(0);

      const afterHitThenLock = step(
        runOrder,
        { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
        BASE_TEST_PACK,
      );
      expect(afterHitThenLock.battle!.enemies[0]!.charge).toBe(1);
    });
  });

  describe('(b) Multi-hit, pierce, detonate, legacy, on_break cascade, and AoE dedup/cap', () => {
    it('warns when hit #1 of a 2-hit skill deals surviving HP damage even if hit #2 KOs the enemy (exact effects.ts order)', () => {
      // Each hit deals ~20 dmg; enemy has 30 hp -> Hit 1 drops to ~10 (triggers corrode_lime!), Hit 2 KOs!
      const enemy = makeUnit({
        uid: 'foe_two_hit',
        speciesId: 'corrode_loam',
        element: 'water',
        hp: 30,
        maxHp: 200,
        def: 10,
        shield: 0,
        spd: 5,
        skillIds: ['basic_strike', 'corrode_lime'],
      });
      const attacker = makeUnit({
        uid: 'ally_two_hit',
        speciesId: 'corrode_moss',
        element: 'water',
        atk: 20,
        spd: 30,
        skillIds: [TWO_HIT_FINISHER.id],
      });
      const run = makeBattleRun({ attacker, enemies: [enemy], content: BASE_TEST_PACK });
      const vm = projectRunStateToViewModel(run, { content: BASE_TEST_PACK });
      const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;

      expect(summary).toContain('敌反「冢灰反蚀」(我+1蚀/我+2易伤)');
      assertCleanPlayerCopy(summary, 'two_hit_finisher');

      // Real sim parity: enemy dies on hit #2, YET corrode_lime fired on hit #1!
      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, BASE_TEST_PACK);
      expect(
        after.lastEvents.some(
          (ev) => ev.type === 'unit_fainted' && ev.uid === enemy.uid && ev.side === 'enemy',
        ),
      ).toBe(true);
      expect(
        after.lastEvents.some(
          (ev) =>
            ev.type === 'status_applied' &&
            ev.targetUid === attacker.uid &&
            ev.statusId === 'corrode',
        ),
      ).toBe(true);
    });

    it('warns on pierceShield through heavy shield, detonate_status HP damage, legacy basic_strike, and strip_shield -> on_break HP damage', () => {
      const shieldedLoam = makeUnit({
        uid: 'foe_shielded_loam',
        speciesId: 'corrode_loam',
        hp: 160,
        maxHp: 160,
        shield: 80,
        def: 10,
        spd: 5,
        statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
        skillIds: ['basic_strike', 'corrode_lime'],
      });
      const attackerPierce = makeUnit({
        uid: 'ally_pierce',
        speciesId: 'corrode_moss',
        atk: 22,
        spd: 30,
        skillIds: [PIERCE_HIT.id, PLAIN_HIT.id, 'basic_strike'],
      });
      const runShielded = makeBattleRun({
        attacker: attackerPierce,
        enemies: [shieldedLoam],
        content: BASE_TEST_PACK,
      });
      const vmShielded = projectRunStateToViewModel(runShielded, { content: BASE_TEST_PACK });
      const pierceSummary = vmShielded.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const blockedSummary = vmShielded.battle!.activeSkills![1]!.impactPreview!.effectSummary;

      // Pierce goes past 80 shield -> triggers corrode_lime
      expect(pierceSummary).toContain('敌反「冢灰反蚀」(我+1蚀/我+2易伤)');
      // Non-pierce absorbed by 80 shield -> hpDmg === 0 -> NO 敌反!
      expect(blockedSummary).not.toContain('敌反');

      const afterPierce = step(
        runShielded,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        BASE_TEST_PACK,
      );
      expect(
        afterPierce.lastEvents.some(
          (ev) => ev.type === 'status_applied' && ev.targetUid === attackerPierce.uid && ev.statusId === 'corrode',
        ),
      ).toBe(true);

      // Detonate status + legacy basic_strike on unshielded enemy
      const unshieldedLoam = { ...shieldedLoam, shield: 0 };
      const attackerDetLegacy = makeUnit({
        uid: 'ally_det_leg',
        speciesId: 'corrode_moss',
        atk: 22,
        spd: 30,
        skillIds: [CORRODE_DETONATE_HIT.id, 'basic_strike'],
      });
      const runDetLegacy = makeBattleRun({
        attacker: attackerDetLegacy,
        enemies: [unshieldedLoam],
        content: BASE_TEST_PACK,
      });
      const vmDetLegacy = projectRunStateToViewModel(runDetLegacy, { content: BASE_TEST_PACK });
      expect(vmDetLegacy.battle!.activeSkills![0]!.impactPreview!.effectSummary).toContain(
        '敌反「冢灰反蚀」(我+1蚀/我+2易伤)',
      );
      expect(vmDetLegacy.battle!.activeSkills![1]!.impactPreview!.effectSummary).toContain(
        '敌反「冢灰反蚀」(我+1蚀/我+2易伤)',
      );

      // strip_shield + player on_break (uni_root_crack) -> on_break deals surviving HP dmg -> depth-2 enemy on_hit!
      const breakableEnemy = makeUnit({
        uid: 'foe_break_cascade',
        speciesId: 'ember_shrine',
        hp: 150,
        maxHp: 150,
        shield: 10,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'ember_flare'],
      });
      const attackerWithBreak = makeUnit({
        uid: 'ally_with_break',
        speciesId: 'corrode_moss',
        atk: 20,
        spd: 30,
        skillIds: [STRIP_ONLY.id, 'uni_root_crack'],
      });
      const runBreak = makeBattleRun({
        attacker: attackerWithBreak,
        enemies: [breakableEnemy],
        content: BASE_TEST_PACK,
      });
      const vmBreak = projectRunStateToViewModel(runBreak, { content: BASE_TEST_PACK });
      expect(vmBreak.battle!.activeSkills![0]!.impactPreview!.effectSummary).toContain(
        '敌反「灰龛返照」(敌+1烬)',
      );
      const afterBreak = step(
        runBreak,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        BASE_TEST_PACK,
      );
      expect(getStatusStacks(afterBreak.battle!.enemies[0]!, 'ember')).toBeGreaterThanOrEqual(1);

      // Conversely, if on_break KOs the enemy before enemy on_hit runs -> NO 敌反!
      const lowHpBreakable = { ...breakableEnemy, hp: 5, shield: 10 };
      const runBreakKo = makeBattleRun({
        attacker: attackerWithBreak,
        enemies: [lowHpBreakable],
        content: BASE_TEST_PACK,
      });
      const vmBreakKo = projectRunStateToViewModel(runBreakKo, { content: BASE_TEST_PACK });
      expect(vmBreakKo.battle!.activeSkills![0]!.impactPreview!.effectSummary).not.toContain('敌反');
    });

    it('deduplicates identical AoE enemy on_hit triggers and caps distinct AoE triggers compactly', () => {
      const attacker = makeUnit({
        uid: 'ally_aoe',
        speciesId: 'corrode_moss',
        atk: 22,
        spd: 30,
        skillIds: [AOE_HIT.id],
      });
      const salt1 = makeUnit({
        uid: 'foe_salt_1',
        speciesId: 'corrode_salt',
        row: 'front',
        hp: 200,
        maxHp: 200,
        shield: 0,
        skillIds: ['basic_strike', 'uni_rubble_ward'],
      });
      const salt2 = makeUnit({
        uid: 'foe_salt_2',
        speciesId: 'corrode_salt',
        row: 'back',
        hp: 200,
        maxHp: 200,
        shield: 0,
        skillIds: ['basic_strike', 'uni_rubble_ward'],
      });
      const loam2 = makeUnit({
        uid: 'foe_loam_2',
        speciesId: 'corrode_loam',
        row: 'back',
        hp: 200,
        maxHp: 200,
        shield: 0,
        skillIds: ['basic_strike', 'corrode_lime'],
      });

      // Same on_hit passive on 2 enemies -> deduplicated cleanly
      const runSame = makeBattleRun({
        attacker,
        enemies: [salt1, salt2],
        content: BASE_TEST_PACK,
      });
      const vmSame = projectRunStateToViewModel(runSame, { content: BASE_TEST_PACK });
      const sameSummary = vmSame.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(sameSummary).toContain('敌反「颓垣返盾」(敌盾/我+1虚弱)');
      expect(sameSummary).not.toContain('等2项');
      expect(sameSummary.split(' · ').length).toBeLessThanOrEqual(4);
      assertCleanPlayerCopy(sameSummary, 'aoe_same');

      // 2 distinct on_hit passives -> compact cap with 等2项
      const runDistinct = makeBattleRun({
        attacker,
        enemies: [salt1, loam2],
        content: BASE_TEST_PACK,
      });
      const vmDistinct = projectRunStateToViewModel(runDistinct, { content: BASE_TEST_PACK });
      const distinctSummary = vmDistinct.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(distinctSummary).toContain('敌反「颓垣返盾」(敌盾/我+1虚弱)等2项');
      expect(distinctSummary.split(' · ').length).toBeLessThanOrEqual(4);
      assertCleanPlayerCopy(distinctSummary, 'aoe_distinct');
    });
  });

  describe('(c) Negative / non-trigger cases & unaffordable costs (with real step() parity)', () => {
    it('does NOT warn when shield absorbs 100% of damage, on lethal 1-hit KO, on strip_shield-only, or on status-only', () => {
      const attackerBlocked = makeUnit({
        uid: 'ally_neg',
        speciesId: 'corrode_moss',
        atk: 24,
        spd: 30,
        skillIds: [PLAIN_HIT.id, STRIP_ONLY.id, CORRODE_STATUS_ONLY.id],
      });
      const attackerKo = makeUnit({
        uid: 'ally_neg_ko',
        speciesId: 'corrode_moss',
        atk: 24,
        spd: 30,
        skillIds: [HEAVY_LETHAL_HIT.id],
      });

      // 1. Shield absorbs 100% of PLAIN_HIT, strip_shield-only, and status-only
      const thickShieldEnemy = makeUnit({
        uid: 'foe_thick_shield',
        speciesId: 'corrode_loam',
        hp: 150,
        maxHp: 150,
        shield: 120,
        def: 12,
        spd: 5,
        skillIds: ['basic_strike', 'corrode_lime'],
      });
      const runBlocked = makeBattleRun({
        attacker: attackerBlocked,
        enemies: [thickShieldEnemy],
        content: BASE_TEST_PACK,
      });
      const vmBlocked = projectRunStateToViewModel(runBlocked, { content: BASE_TEST_PACK });
      expect(vmBlocked.battle!.activeSkills![0]!.impactPreview!.effectSummary).not.toContain('敌反');
      expect(vmBlocked.battle!.activeSkills![1]!.impactPreview!.effectSummary).not.toContain('敌反');
      expect(vmBlocked.battle!.activeSkills![2]!.impactPreview!.effectSummary).not.toContain('敌反');

      const afterBlocked = step(
        runBlocked,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        BASE_TEST_PACK,
      );
      expect(
        afterBlocked.lastEvents.some(
          (ev) => ev.type === 'status_applied' && ev.targetUid === attackerBlocked.uid && ev.statusId === 'corrode',
        ),
      ).toBe(false);

      const afterStripOnly = step(
        runBlocked,
        { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
        BASE_TEST_PACK,
      );
      expect(
        afterStripOnly.lastEvents.some(
          (ev) => ev.type === 'status_applied' && ev.targetUid === attackerBlocked.uid && ev.statusId === 'corrode',
        ),
      ).toBe(false);

      const afterStatusOnly = step(
        runBlocked,
        { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
        BASE_TEST_PACK,
      );
      expect(
        afterStatusOnly.lastEvents.some(
          (ev) => ev.type === 'status_applied' && ev.targetUid === attackerBlocked.uid && ev.statusId === 'corrode',
        ),
      ).toBe(false);

      // 2. Lethal 1-hit KO -> NO 敌反
      const fragileEnemy = makeUnit({
        uid: 'foe_fragile',
        speciesId: 'corrode_loam',
        hp: 40,
        maxHp: 150,
        shield: 0,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'corrode_lime'],
      });
      const runKo = makeBattleRun({
        attacker: attackerKo,
        enemies: [fragileEnemy],
        content: BASE_TEST_PACK,
      });
      const vmKo = projectRunStateToViewModel(runKo, { content: BASE_TEST_PACK });
      expect(vmKo.battle!.activeSkills![0]!.impactPreview!.effectSummary).not.toContain('敌反');

      const afterKo = step(runKo, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, BASE_TEST_PACK);
      expect(
        afterKo.lastEvents.some(
          (ev) => ev.type === 'status_applied' && ev.targetUid === attackerKo.uid && ev.statusId === 'corrode',
        ),
      ).toBe(false);
    });

    it('keeps non-on_hit enemy previews byte-for-byte identical with 0 extra def.cost reads', () => {
      let enemySkillCostReads = 0;
      const watchedEnemyActive: SkillDef = {
        id: 'test_r143_watched_active',
        name: '寻常敌技',
        description: '非受击被动测试敌技',
        element: 'earth',
        clan: 'seal',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        get cost(): SkillDef['cost'] {
          enemySkillCostReads += 1;
          return { type: 'none', amount: 0 };
        },
        effects: [{ kind: 'damage', power: 10 }],
      };
      const pack = withSkills([PLAIN_HIT, watchedEnemyActive]);
      const enemy = makeUnit({
        uid: 'foe_no_on_hit',
        speciesId: 'seal_stele',
        hp: 200,
        maxHp: 200,
        shield: 0,
        skillIds: [watchedEnemyActive.id],
      });
      const attacker = makeUnit({
        uid: 'ally_no_on_hit',
        speciesId: 'corrode_moss',
        atk: 22,
        spd: 30,
        skillIds: [PLAIN_HIT.id],
      });
      const run = makeBattleRun({ attacker, enemies: [enemy], content: pack });
      enemySkillCostReads = 0;
      const vm = projectRunStateToViewModel(run, { content: pack });
      const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;

      expect(summary).toMatch(/^约 \d+ 伤$/);
      expect(summary).not.toContain('敌反');
      expect(enemySkillCostReads).toBe(0);
    });

    it('suppresses enemy on_hit warning when charge, post-hit hp_pct, or self/target stacks cost is unaffordable (matching step())', () => {
      const chargeCostOnHit: SkillDef = {
        id: 'test_r143_charge_cost_on_hit',
        name: '蓄能反壁',
        description: '耗2充能受击反盾',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 12,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'shield', power: 12 }],
      };
      const hpPctCostOnHit: SkillDef = {
        id: 'test_r143_hp_pct_cost_on_hit',
        name: '残血反焰',
        description: '耗30%最大气血受击叠烬',
        element: 'fire',
        clan: 'ember',
        trigger: 'on_hit',
        target: 'self',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'hp_pct', amount: 3000 },
        effects: [{ kind: 'apply_status', target: 'self', statusId: 'ember', stacks: 2 }],
      };
      const selfStackCostOnHit: SkillDef = {
        id: 'test_r143_self_stack_on_hit',
        name: '燃烬返盾',
        description: '耗自身2层薪火受击获盾',
        element: 'fire',
        clan: 'ember',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'stacks', amount: 2, statusId: 'ember', from: 'self' },
        effects: [{ kind: 'shield', power: 10 }],
      };
      const targetStackCostOnHit: SkillDef = {
        id: 'test_r143_target_stack_on_hit',
        name: '引印反蚀',
        description: '耗攻方2层印记受击反蚀',
        element: 'water',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
        effects: [{ kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 2 }],
      };

      const pack = withSkills([
        PLAIN_HIT,
        chargeCostOnHit,
        hpPctCostOnHit,
        selfStackCostOnHit,
        targetStackCostOnHit,
      ]);

      const attacker = makeUnit({
        uid: 'ally_cost_chk',
        speciesId: 'corrode_moss',
        element: 'water',
        atk: 22,
        spd: 30,
        statuses: [],
        skillIds: [PLAIN_HIT.id],
      });

      // 1. charge cost: charge 1 (< 2) -> NO 敌反; charge 2 -> shows 敌反
      const foeLowCharge = makeUnit({
        uid: 'foe_charge',
        speciesId: 'seal_stele',
        element: 'water',
        hp: 150,
        maxHp: 150,
        charge: 1,
        maxCharge: 4,
        skillIds: ['basic_strike', chargeCostOnHit.id],
      });
      const runLowCharge = makeBattleRun({ attacker, enemies: [foeLowCharge], content: pack });
      expect(
        projectRunStateToViewModel(runLowCharge, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary,
      ).not.toContain('敌反');
      const afterLowCharge = step(runLowCharge, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(afterLowCharge.battle!.enemies[0]!.shield).toBe(0);

      const runHasCharge = makeBattleRun({
        attacker,
        enemies: [{ ...foeLowCharge, charge: 2 }],
        content: pack,
      });
      expect(
        projectRunStateToViewModel(runHasCharge, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary,
      ).toContain('敌反「蓄能反壁」(敌盾)');

      // 2. hp_pct cost: maxHp 100 -> hpCost = 30. Enemy starts at 45 hp (> 30), PLAIN_HIT deals ~22 -> drops to ~23 (<= 30)!
      const foePostHitLowHp = makeUnit({
        uid: 'foe_hp_pct',
        speciesId: 'ember_shrine',
        element: 'water',
        hp: 45,
        maxHp: 100,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', hpPctCostOnHit.id],
      });
      const runPostHitLowHp = makeBattleRun({ attacker, enemies: [foePostHitLowHp], content: pack });
      expect(
        projectRunStateToViewModel(runPostHitLowHp, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary,
      ).not.toContain('敌反');
      const afterPostHitLowHp = step(
        runPostHitLowHp,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(getStatusStacks(afterPostHitLowHp.battle!.enemies[0]!, 'ember')).toBe(0);

      // When enemy starts at 80 hp -> drops to ~58 (> 30) -> DOES fire & warn!
      const runPostHitSafeHp = makeBattleRun({
        attacker,
        enemies: [{ ...foePostHitLowHp, hp: 80 }],
        content: pack,
      });
      expect(
        projectRunStateToViewModel(runPostHitSafeHp, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary,
      ).toContain('敌反「残血反焰」(敌+2烬)');

      // 3. self stack cost: 1 ember (< 2) -> NO 敌反; 2 ember -> shows 敌反
      const foeSelfStack = makeUnit({
        uid: 'foe_self_stack',
        speciesId: 'ember_shrine',
        hp: 150,
        maxHp: 150,
        statuses: [{ id: 'ember', stacks: 1, duration: 2 }],
        skillIds: ['basic_strike', selfStackCostOnHit.id],
      });
      expect(
        projectRunStateToViewModel(
          makeBattleRun({ attacker, enemies: [foeSelfStack], content: pack }),
          { content: pack },
        ).battle!.activeSkills![0]!.impactPreview!.effectSummary,
      ).not.toContain('敌反');
      expect(
        projectRunStateToViewModel(
          makeBattleRun({
            attacker,
            enemies: [{ ...foeSelfStack, statuses: [{ id: 'ember', stacks: 2, duration: 2 }] }],
            content: pack,
          }),
          { content: pack },
        ).battle!.activeSkills![0]!.impactPreview!.effectSummary,
      ).toContain('敌反「燃烬返盾」(敌盾)');

      // 4. target stack cost: attacker has 1 seal (< 2) -> NO 敌反; 2 seal -> shows 敌反
      const foeTargetStack = makeUnit({
        uid: 'foe_target_stack',
        speciesId: 'seal_mirror',
        hp: 150,
        maxHp: 150,
        skillIds: ['basic_strike', targetStackCostOnHit.id],
      });
      expect(
        projectRunStateToViewModel(
          makeBattleRun({
            attacker: { ...attacker, statuses: [{ id: 'seal', stacks: 1, duration: 2 }] },
            enemies: [foeTargetStack],
            content: pack,
          }),
          { content: pack },
        ).battle!.activeSkills![0]!.impactPreview!.effectSummary,
      ).not.toContain('敌反');
      expect(
        projectRunStateToViewModel(
          makeBattleRun({
            attacker: { ...attacker, statuses: [{ id: 'seal', stacks: 2, duration: 2 }] },
            enemies: [foeTargetStack],
            content: pack,
          }),
          { content: pack },
        ).battle!.activeSkills![0]!.impactPreview!.effectSummary,
      ).toContain('敌反「引印反蚀」(我+2蚀)');

      // 5. Multiple on_hit passives on one enemy: unaffordable #1 skipped, affordable #2 fires, #3 blocked by once/turn
      const foeMulti = makeUnit({
        uid: 'foe_multi_on_hit',
        speciesId: 'corrode_loam',
        hp: 150,
        maxHp: 150,
        charge: 0,
        skillIds: ['basic_strike', chargeCostOnHit.id, 'ember_flare', 'corrode_lime'],
      });
      const multiSummary = projectRunStateToViewModel(
        makeBattleRun({ attacker, enemies: [foeMulti], content: pack }),
        { content: pack },
      ).battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(multiSummary).toContain('敌反「灰龛返照」(敌+1烬)');
      expect(multiSummary).not.toContain('蓄能反壁');
      expect(multiSummary).not.toContain('冢灰反蚀');
      expect(multiSummary).not.toContain('等2项');
    });
  });

  describe('(d) Boss phase-transition priority & <= 4 rider budget discipline', () => {
    it('preserves phaseConsequenceTag + +N 封能 + +N 易伤 strictly within <= 4 segments even when Boss has on_hit', () => {
      const crowdedBossSkill: SkillDef = {
        id: 'test_r143_crowded_boss_skill',
        name: '重压封破',
        description: '高伤附带虚弱护盾封能易伤',
        element: 'water',
        clan: 'seal',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 45,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'damage', power: 45 },
          { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
          { kind: 'shield', power: 8 },
          { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 2 },
          { kind: 'apply_status', target: 'target', statusId: 'vulnerable', stacks: 3 },
        ],
      };
      const plainBossTap: SkillDef = {
        id: 'test_r143_plain_boss_tap',
        name: '净潮破阶',
        description: '无附加状态的高伤破阶技',
        element: 'water',
        clan: 'corrode',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 45,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 45 }],
      };
      const pack = withSkills([crowdedBossSkill, plainBossTap]);

      const bossWithOnHit = makeUnit({
        uid: 'boss_kiln_on_hit',
        speciesId: 'ember_kiln',
        element: 'earth',
        hp: 112,
        maxHp: 200,
        def: 10,
        shield: 0,
        spd: 6,
        statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
        skillIds: ['basic_strike', 'corrode_lime'],
      });
      const attacker = makeUnit({
        uid: 'ally_boss_prio',
        speciesId: 'seal_stele',
        element: 'water',
        atk: 26,
        spd: 30,
        skillIds: [crowdedBossSkill.id, plainBossTap.id],
      });
      const bossState: BossBattleState = {
        archetypeId: 'f3_kiln',
        bossUid: bossWithOnHit.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      };
      const runBoss = makeBattleRun({
        attacker,
        enemies: [bossWithOnHit],
        bossState,
        isBoss: true,
        floor: 3,
        content: pack,
      });
      const vmBoss = projectRunStateToViewModel(runBoss, { content: pack });
      const crowdedSummary = vmBoss.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const plainSummary = vmBoss.battle!.activeSkills![1]!.impactPreview!.effectSummary;

      // Crowded skill: phaseConsequenceTag + +2 封能 + +3 易伤 MUST ALL survive within <= 4 segments
      expect(crowdedSummary).toContain('+2 封能');
      expect(crowdedSummary).toContain('+3 易伤');
      expect(crowdedSummary).toContain('转阶转火惧水/清异留弱');
      expect(crowdedSummary.split(' · ').length).toBeLessThanOrEqual(4);
      assertCleanPlayerCopy(crowdedSummary, 'boss_crowded');

      // Plain skill hitting phase floor has budget for BOTH enemyOnHitTag and phaseConsequenceTag
      expect(plainSummary).toContain('敌反「冢灰反蚀」(我+1蚀/我+2易伤)');
      expect(plainSummary).toContain('转阶转火惧水/清异留弱');
      expect(plainSummary.split(' · ').length).toBeLessThanOrEqual(4);
      assertCleanPlayerCopy(plainSummary, 'boss_plain');

      // Non-boss crowded skill: +2 封能 + +3 易伤 AND 敌反 ALL fit within <= 4 segments!
      const runNonBoss = makeBattleRun({
        attacker,
        enemies: [{ ...bossWithOnHit, uid: 'normal_foe', hp: 200 }],
        content: pack,
      });
      const vmNonBoss = projectRunStateToViewModel(runNonBoss, { content: pack });
      const nonBossCrowded = vmNonBoss.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(nonBossCrowded).toContain('+2 封能');
      expect(nonBossCrowded).toContain('+3 易伤');
      expect(nonBossCrowded).toContain('敌反「冢灰反蚀」(我+1蚀/我+2易伤)');
      expect(nonBossCrowded.split(' · ').length).toBeLessThanOrEqual(4);
      assertCleanPlayerCopy(nonBossCrowded, 'non_boss_crowded');
    });
  });

  describe('(e) Hostile/malformed getters, prototype pollution, and single-read TOCTOU safety', () => {
    it('handles throwing getters, NaN/Infinity/-0, statusId=__proto__, and duplicate skillId single-read with 0 throws and 0 leaks', () => {
      let dupCostReads = 0;
      let dupEffectsReads = 0;
      const dupUnaffordableToctou: SkillDef = {
        id: 'test_r143_dup_toctou',
        name: '诡计反制',
        description: '重复读翻转测试',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'shield',
        power: 5,
        get cost(): SkillDef['cost'] {
          dupCostReads += 1;
          // Read #1: unaffordable (charge 3); Read #2 (must never happen): flips to free!
          return dupCostReads === 1 ? { type: 'charge', amount: 3 } : { type: 'none', amount: 0 };
        },
        get effects(): SkillDef['effects'] {
          dupEffectsReads += 1;
          if (dupEffectsReads > 1) {
            throw new Error('TOCTOU effects re-read');
          }
          return [{ kind: 'shield', power: 5 }];
        },
      };

      const throwingGettersSkill: SkillDef = {
        id: 'test_r143_throwing_on_hit',
        name: '异常反制',
        description: '抛出异常测试',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        get target(): SkillDef['target'] {
          throw new Error('hostile target getter');
        },
        effect: 'shield',
        power: 5,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 5 }],
      };

      const throwingEffectsSkill: SkillDef = {
        id: 'test_r143_throwing_effects',
        name: '裂纹反制',
        description: 'effects 抛异常测试',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 5,
        cost: { type: 'none', amount: 0 },
        get effects(): SkillDef['effects'] {
          throw new Error('hostile effects getter');
        },
      };

      const throwingCostSkill: SkillDef = {
        id: 'test_r143_throwing_cost',
        name: '耗能异常',
        description: 'cost 抛异常测试',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 5,
        get cost(): SkillDef['cost'] {
          throw new Error('hostile cost getter');
        },
        effects: [{ kind: 'shield', power: 5 }],
      };

      const malformedPayloadSkill: SkillDef = {
        id: 'test_r143_malformed_payload',
        name: '__proto__',
        description: '畸形数据免疫测试',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        chargeGain: Number.NaN,
        cost: { type: 'none', amount: Number.POSITIVE_INFINITY },
        effects: [
          null as unknown as NonNullable<SkillDef['effects']>[number],
          { kind: 'apply_status', target: 'target', statusId: '__proto__', stacks: 3 },
          { kind: 'apply_status', target: 'target', statusId: 'constructor', stacks: 2 },
          { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: Number.NaN },
          { kind: 'apply_status', target: 'target', statusId: 'seal', stacks: Number.POSITIVE_INFINITY },
          { kind: 'shield', power: -0 },
          { kind: 'gain_charge', amount: Number.NaN },
          { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
        ],
      };

      let sharedCostReads = 0;
      const sharedAoeToctou: SkillDef = {
        id: 'test_r143_shared_aoe_toctou',
        name: '共鸣反盾',
        description: '群攻共享单读测试',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 6,
        get cost(): SkillDef['cost'] {
          sharedCostReads += 1;
          if (sharedCostReads > 1) {
            throw new Error('TOCTOU shared cost re-read');
          }
          return { type: 'none', amount: 0 };
        },
        effects: [{ kind: 'shield', power: 6 }],
      };

      const pack = withSkills([
        PLAIN_HIT,
        AOE_HIT,
        dupUnaffordableToctou,
        throwingGettersSkill,
        throwingEffectsSkill,
        throwingCostSkill,
        malformedPayloadSkill,
        sharedAoeToctou,
      ]);

      const attacker = makeUnit({
        uid: 'ally_hostile',
        speciesId: 'corrode_moss',
        atk: 22,
        spd: 30,
        skillIds: [PLAIN_HIT.id, AOE_HIT.id],
      });

      // 1. Duplicate unaffordable skillId + throwing skills -> 0 throws, cost & effects read <= 1, falls through to malformedPayloadSkill cleanly
      const foeHostile = makeUnit({
        uid: 'foe_hostile',
        speciesId: 'seal_stele',
        hp: 200,
        maxHp: 200,
        charge: 0,
        skillIds: [
          dupUnaffordableToctou.id,
          dupUnaffordableToctou.id,
          throwingGettersSkill.id,
          throwingEffectsSkill.id,
          throwingCostSkill.id,
          malformedPayloadSkill.id,
        ],
      });
      dupCostReads = 0;
      dupEffectsReads = 0;
      const vmHostile = projectRunStateToViewModel(
        makeBattleRun({ attacker, enemies: [foeHostile], content: pack }),
        { content: pack },
      );
      const hostileSummary = vmHostile.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(dupCostReads).toBe(1);
      expect(dupEffectsReads).toBe(1);
      expect(hostileSummary).toContain('我+1虚弱');
      assertCleanPlayerCopy(hostileSummary, 'hostile_malformed');

      // 2. Shared skillId across 2 enemies in AoE -> cost read ONLY once!
      const foeShared1 = makeUnit({
        uid: 'foe_shared_1',
        speciesId: 'seal_stele',
        row: 'front',
        hp: 200,
        maxHp: 200,
        skillIds: [sharedAoeToctou.id],
      });
      const foeShared2 = makeUnit({
        uid: 'foe_shared_2',
        speciesId: 'seal_stele',
        row: 'back',
        hp: 200,
        maxHp: 200,
        skillIds: [sharedAoeToctou.id],
      });
      sharedCostReads = 0;
      const vmShared = projectRunStateToViewModel(
        makeBattleRun({ attacker, enemies: [foeShared1, foeShared2], content: pack }),
        { content: pack },
      );
      const sharedSummary = vmShared.battle!.activeSkills![1]!.impactPreview!.effectSummary;
      expect(sharedCostReads).toBe(1);
      expect(sharedSummary).toContain('敌反「共鸣反盾」(敌盾)');
      assertCleanPlayerCopy(sharedSummary, 'shared_aoe_toctou');
    });

    it('[F2] sanitizes prototype-chain keys (toString/valueOf) and literal tokens (NaN/undefined/Infinity) in name, id, and statusId', () => {
      const protoSkill: SkillDef = {
        id: 'toString',
        name: 'toString',
        description: '原型链键清洗测试',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'apply_status', target: 'target', statusId: 'toString', stacks: 2 },
          { kind: 'apply_status', target: 'target', statusId: 'valueOf', stacks: 2 },
          { kind: 'apply_status', target: 'target', statusId: 'undefined', stacks: 1 },
          { kind: 'apply_status', target: 'target', statusId: 'NaN', stacks: 1 },
          { kind: 'apply_status', target: 'target', statusId: 'Infinity', stacks: 1 },
          { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
        ],
      };
      const literalNameSkill: SkillDef = {
        id: 'NaN',
        name: 'NaN',
        description: '字面量技能名清洗测试',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const pack = withSkills([PLAIN_HIT, protoSkill, literalNameSkill]);
      const attacker = makeUnit({
        uid: 'ally_f2',
        speciesId: 'corrode_moss',
        atk: 22,
        spd: 30,
        skillIds: [PLAIN_HIT.id],
      });

      const vmProto = projectRunStateToViewModel(
        makeBattleRun({
          attacker,
          enemies: [
            makeUnit({
              uid: 'foe_proto',
              speciesId: 'seal_stele',
              hp: 200,
              maxHp: 200,
              skillIds: [protoSkill.id],
            }),
          ],
          content: pack,
        }),
        { content: pack },
      );
      const protoSummary = vmProto.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(protoSummary).toContain('敌反「受击反制」(我+1虚弱)');
      expect(protoSummary).not.toContain('toString');
      expect(protoSummary).not.toContain('valueOf');
      expect(protoSummary).not.toContain('undefined');
      expect(protoSummary).not.toContain('NaN');
      expect(protoSummary).not.toContain('Infinity');
      assertCleanPlayerCopy(protoSummary, 'f2_proto_keys');

      const vmLiteral = projectRunStateToViewModel(
        makeBattleRun({
          attacker,
          enemies: [
            makeUnit({
              uid: 'foe_literal',
              speciesId: 'seal_stele',
              hp: 200,
              maxHp: 200,
              skillIds: [literalNameSkill.id],
            }),
          ],
          content: pack,
        }),
        { content: pack },
      );
      const literalSummary = vmLiteral.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(literalSummary).toContain('敌反「受击反制」(敌盾)');
      expect(literalSummary).not.toContain('NaN');
      assertCleanPlayerCopy(literalSummary, 'f2_literal_name');
    });
  });

  describe('(e2) Audit R2 regressions — F1 trigger-time snapshot, F3 detonate zero-stack, F4 strip_shield + damage', () => {
    it('[F1] snapshots enemy/caster statuses and sibling charge_lock at hit trigger instant (corrode_slake, corrode_quell, ember_furnace, ally_all gain_charge)', () => {
      const selfCorrodeOnHit: SkillDef = {
        id: 'test_r143_f1_self_corrode_shield',
        name: '蚀甲反盾',
        description: '需自身2层蚀触发的受击反盾',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 14,
        cost: { type: 'stacks', amount: 2, statusId: 'corrode', from: 'self' },
        effects: [{ kind: 'shield', power: 14 }],
      };
      const targetEmberOnHit: SkillDef = {
        id: 'test_r143_f1_target_ember_shield',
        name: '借烬反盾',
        description: '需攻击者2层烬触发的受击反盾',
        element: 'fire',
        clan: 'ember',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 14,
        cost: { type: 'stacks', amount: 2, statusId: 'ember', from: 'target' },
        effects: [{ kind: 'shield', power: 14 }],
      };
      const allyAllChargeOnHit: SkillDef = {
        id: 'test_r143_f1_ally_all_charge',
        name: '同脉返能',
        description: '敌方全体充能的受击被动',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'ally_all',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'gain_charge', amount: 1 }],
      };
      const hitThenLockAll: SkillDef = {
        id: 'test_r143_f1_hit_then_lock_all',
        name: '先击后群封',
        description: '先对单体造成伤害再对敌方全体施加封能',
        element: 'water',
        clan: 'seal',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 20,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'damage', power: 20 },
          { kind: 'apply_status', target: 'enemy_all', statusId: 'charge_lock', stacks: 1 },
        ],
      };

      const pack = withSkills([
        selfCorrodeOnHit,
        targetEmberOnHit,
        allyAllChargeOnHit,
        hitThenLockAll,
      ]);

      // 1. corrode_slake ([damage 11, apply_status corrode 2 target, heal 6]) vs 0-corrode enemy -> NO warning, 0 shield in step()
      const slakeRun = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_slake',
          speciesId: 'corrode_moss',
          hp: 200,
          maxHp: 220,
          atk: 24,
          spd: 30,
          charge: 4,
          skillIds: ['corrode_slake'],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_slake',
            speciesId: 'corrode_loam',
            hp: 220,
            maxHp: 220,
            shield: 0,
            spd: 5,
            statuses: [],
            skillIds: ['basic_strike', selfCorrodeOnHit.id],
          }),
        ],
        content: pack,
      });
      const slakeSummary =
        projectRunStateToViewModel(slakeRun, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(slakeSummary).not.toContain('敌反');
      const slakeAfter = step(slakeRun, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(slakeAfter.battle!.enemies[0]!.shield).toBe(0);

      // 2. corrode_quell ([strip_shield 14, damage 10, detonate_status corrode consumeAll:true, ...]) vs 2-corrode enemy -> WARNS, shield > 0 in step()
      const quellRun = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_quell',
          speciesId: 'corrode_moss',
          hp: 220,
          maxHp: 220,
          atk: 24,
          spd: 30,
          charge: 4,
          skillIds: ['corrode_quell'],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_quell',
            speciesId: 'corrode_loam',
            hp: 220,
            maxHp: 220,
            shield: 0,
            spd: 5,
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
            skillIds: ['basic_strike', selfCorrodeOnHit.id],
          }),
        ],
        content: pack,
      });
      const quellSummary =
        projectRunStateToViewModel(quellRun, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(quellSummary).toContain('敌反「蚀甲反盾」(敌盾)');
      const quellAfter = step(quellRun, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(quellAfter.battle!.enemies[0]!.shield).toBeGreaterThan(0);

      // 3. ember_furnace ([damage 30 pierce, apply_status vulnerable 2 target, apply_status ember 3 self]) with 0-ember caster -> NO warning, 0 shield in step()
      const furnaceRun = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_furnace',
          speciesId: 'ember_shrine',
          hp: 220,
          maxHp: 220,
          atk: 24,
          spd: 30,
          charge: 4,
          statuses: [],
          skillIds: ['ember_furnace'],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_furnace',
            speciesId: 'seal_stele',
            hp: 260,
            maxHp: 260,
            shield: 0,
            spd: 5,
            skillIds: ['basic_strike', targetEmberOnHit.id],
          }),
        ],
        content: pack,
      });
      const furnaceSummary =
        projectRunStateToViewModel(furnaceRun, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(furnaceSummary).not.toContain('敌反');
      const furnaceAfter = step(
        furnaceRun,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(furnaceAfter.battle!.enemies[0]!.shield).toBe(0);

      // 4. [damage 20, apply_status charge_lock 1 enemy_all] vs pre-locked Enemy 0 (ally_all gain_charge) + unlocked Enemy 1 -> WARNS 敌全充能, enemy1.charge >= 1 in step()
      const siblingRun = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_sibling',
          speciesId: 'corrode_moss',
          hp: 220,
          maxHp: 220,
          atk: 24,
          spd: 30,
          charge: 4,
          skillIds: [hitThenLockAll.id],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_sib_0',
            speciesId: 'seal_stele',
            row: 'front',
            hp: 220,
            maxHp: 220,
            shield: 0,
            spd: 5,
            charge: 0,
            statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
            skillIds: ['basic_strike', allyAllChargeOnHit.id],
          }),
          makeUnit({
            uid: 'foe_sib_1',
            speciesId: 'seal_stele',
            row: 'back',
            hp: 220,
            maxHp: 220,
            shield: 0,
            spd: 5,
            charge: 0,
            statuses: [],
            skillIds: ['basic_strike'],
          }),
        ],
        content: pack,
      });
      const siblingSummary =
        projectRunStateToViewModel(siblingRun, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(siblingSummary).toContain('敌反「同脉返能」(敌全充能)');
      const siblingAfter = step(
        siblingRun,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(siblingAfter.battle!.enemies[1]!.charge).toBeGreaterThanOrEqual(1);
    });

    it('[F3] suppresses detonate_status damage/shield/weakness tags at 0 stacks and activates them when >=1 stack (or priorApplied) exists', () => {
      const detTargetWeak: SkillDef = {
        id: 'test_r143_f3_det_target_weak',
        name: '蚀爆反噬',
        description: '引爆攻击者蚀层并施加虚弱',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 12,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'corrode',
            from: 'target',
            consumeAll: true,
            powerPerStack: 12,
            bonusEffect: 'weakness',
          },
        ],
      };
      const detSelfShield: SkillDef = {
        id: 'test_r143_f3_det_self_shield',
        name: '收蚀凝壁',
        description: '引爆自身蚀层化为护盾',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'corrode',
            from: 'self',
            consumeAll: true,
            powerPerStack: 10,
            bonusEffect: 'shield',
          },
        ],
      };
      const applyThenDetTarget: SkillDef = {
        id: 'test_r143_f3_apply_then_det',
        name: '先蚀后爆',
        description: '同技能先挂蚀再引爆',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 12,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 1 },
          {
            kind: 'detonate_status',
            statusId: 'corrode',
            from: 'target',
            consumeAll: true,
            powerPerStack: 12,
            bonusEffect: 'damage',
          },
        ],
      };
      const pack = withSkills([PLAIN_HIT, detTargetWeak, detSelfShield, applyThenDetTarget]);

      // 1a. from: 'target', 0 corrode on attacker -> NO 反伤 / 我+虚弱 in preview, 0 damage & 0 weakness from detonate in step()
      const runTarget0 = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_f3_t0',
          speciesId: 'corrode_moss',
          hp: 220,
          maxHp: 220,
          atk: 22,
          spd: 30,
          statuses: [],
          skillIds: [PLAIN_HIT.id],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_f3_t0',
            speciesId: 'corrode_loam',
            hp: 220,
            maxHp: 220,
            spd: 5,
            skillIds: ['basic_strike', detTargetWeak.id],
          }),
        ],
        content: pack,
      });
      const sumTarget0 =
        projectRunStateToViewModel(runTarget0, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumTarget0).toContain('敌反「蚀爆反噬」');
      expect(sumTarget0).not.toContain('反伤');
      expect(sumTarget0).not.toContain('我+虚弱');
      const afterTarget0 = step(
        runTarget0,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(afterTarget0.party.members[0]!.weakness).toBe(0);
      expect(
        afterTarget0.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.targetUid === 'ally_f3_t0' &&
            ev.skillId === detTargetWeak.id &&
            ev.damage > 0,
        ),
      ).toBe(false);

      // 1b. from: 'target', 2 corrode on attacker -> WARNS (反伤/我+虚弱), deals damage & applies weakness in step()
      const runTarget2 = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_f3_t2',
          speciesId: 'corrode_moss',
          hp: 220,
          maxHp: 220,
          atk: 22,
          spd: 30,
          statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
          skillIds: [PLAIN_HIT.id],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_f3_t2',
            speciesId: 'corrode_loam',
            hp: 220,
            maxHp: 220,
            spd: 5,
            skillIds: ['basic_strike', detTargetWeak.id],
          }),
        ],
        content: pack,
      });
      const sumTarget2 =
        projectRunStateToViewModel(runTarget2, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumTarget2).toContain('敌反「蚀爆反噬」(反伤/我+虚弱)');
      const afterTarget2 = step(
        runTarget2,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(afterTarget2.party.members[0]!.weakness).toBeGreaterThanOrEqual(1);
      expect(
        afterTarget2.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.targetUid === 'ally_f3_t2' &&
            ev.skillId === detTargetWeak.id &&
            ev.damage > 0,
        ),
      ).toBe(true);

      // 2a. from: 'self', bonusEffect: 'shield', 0 corrode on enemy (even under corrode_slake!) -> NO 敌盾, 0 shield in step()
      const runSelf0 = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_f3_s0',
          speciesId: 'corrode_moss',
          hp: 200,
          maxHp: 220,
          atk: 24,
          spd: 30,
          charge: 4,
          skillIds: ['corrode_slake'],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_f3_s0',
            speciesId: 'corrode_loam',
            hp: 220,
            maxHp: 220,
            shield: 0,
            spd: 5,
            statuses: [],
            skillIds: ['basic_strike', detSelfShield.id],
          }),
        ],
        content: pack,
      });
      const sumSelf0 =
        projectRunStateToViewModel(runSelf0, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumSelf0).toContain('敌反「收蚀凝壁」');
      expect(sumSelf0).not.toContain('敌盾');
      const afterSelf0 = step(runSelf0, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(afterSelf0.battle!.enemies[0]!.shield).toBe(0);

      // 2b. from: 'self', bonusEffect: 'shield', 2 corrode on enemy -> WARNS (敌盾), shield > 0 in step()
      const runSelf2 = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_f3_s2',
          speciesId: 'corrode_moss',
          hp: 220,
          maxHp: 220,
          atk: 22,
          spd: 30,
          skillIds: [PLAIN_HIT.id],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_f3_s2',
            speciesId: 'corrode_loam',
            hp: 220,
            maxHp: 220,
            shield: 0,
            spd: 5,
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
            skillIds: ['basic_strike', detSelfShield.id],
          }),
        ],
        content: pack,
      });
      const sumSelf2 =
        projectRunStateToViewModel(runSelf2, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumSelf2).toContain('敌反「收蚀凝壁」(敌盾)');
      const afterSelf2 = step(runSelf2, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(afterSelf2.battle!.enemies[0]!.shield).toBeGreaterThan(0);

      // 3. Same-skill priorApplied ([apply_status corrode, detonate_status corrode]) at 0 initial stacks -> WARNS 反伤 & deals damage in step()
      const runPrior = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_f3_prior',
          speciesId: 'corrode_moss',
          hp: 220,
          maxHp: 220,
          atk: 22,
          spd: 30,
          statuses: [],
          skillIds: [PLAIN_HIT.id],
        }),
        enemies: [
          makeUnit({
            uid: 'foe_f3_prior',
            speciesId: 'corrode_loam',
            hp: 220,
            maxHp: 220,
            spd: 5,
            skillIds: ['basic_strike', applyThenDetTarget.id],
          }),
        ],
        content: pack,
      });
      const sumPrior =
        projectRunStateToViewModel(runPrior, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumPrior).toContain('敌反「先蚀后爆」(反伤/我+1蚀)');
      const afterPrior = step(runPrior, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(
        afterPrior.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.targetUid === 'ally_f3_prior' &&
            ev.skillId === applyThenDetTarget.id &&
            ev.damage > 0,
        ),
      ).toBe(true);
    });

    it('[F4] shows both 破我盾 and 反伤/穿盾反伤 when enemy on_hit combines strip_shield and damage', () => {
      const stripAndDmg: SkillDef = {
        id: 'test_r143_f4_strip_dmg',
        name: '裂盾反斩',
        description: '剥盾并造成反击伤害',
        element: 'metal',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 25,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'strip_shield', power: 10 },
          { kind: 'damage', power: 25 },
        ],
      };
      const stripAndPierce: SkillDef = {
        id: 'test_r143_f4_strip_pierce',
        name: '裂盾穿锋',
        description: '剥盾并造成穿盾反击伤害',
        element: 'metal',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 25,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'strip_shield', power: 10 },
          { kind: 'damage', power: 25, pierceShield: true },
        ],
      };
      const pack = withSkills([PLAIN_HIT, stripAndDmg, stripAndPierce]);
      const attacker = makeUnit({
        uid: 'ally_f4',
        speciesId: 'corrode_moss',
        hp: 220,
        maxHp: 220,
        shield: 0,
        atk: 22,
        spd: 30,
        skillIds: [PLAIN_HIT.id],
      });

      const runDmg = makeBattleRun({
        attacker,
        enemies: [
          makeUnit({
            uid: 'foe_f4_dmg',
            speciesId: 'seal_stele',
            hp: 220,
            maxHp: 220,
            spd: 5,
            skillIds: ['basic_strike', stripAndDmg.id],
          }),
        ],
        content: pack,
      });
      const sumDmg =
        projectRunStateToViewModel(runDmg, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumDmg).toContain('敌反「裂盾反斩」(破我盾/反伤)');
      assertCleanPlayerCopy(sumDmg, 'f4_strip_dmg');
      const afterDmg = step(runDmg, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(
        afterDmg.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.targetUid === 'ally_f4' &&
            ev.skillId === stripAndDmg.id &&
            ev.damage > 0,
        ),
      ).toBe(true);

      const runPierce = makeBattleRun({
        attacker,
        enemies: [
          makeUnit({
            uid: 'foe_f4_pierce',
            speciesId: 'seal_stele',
            hp: 220,
            maxHp: 220,
            spd: 5,
            skillIds: ['basic_strike', stripAndPierce.id],
          }),
        ],
        content: pack,
      });
      const sumPierce =
        projectRunStateToViewModel(runPierce, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumPierce).toContain('敌反「裂盾穿锋」(破我盾/穿盾反伤)');
      assertCleanPlayerCopy(sumPierce, 'f4_strip_pierce');
    });
  });

  describe('(f) Static redline compliance on src/ui/liveAdapter.ts', () => {
    it('enforces zero deep sim imports, Math.random, any, pragmas, slang, forbidden terms, star, or ENG_STAT_RE', () => {
      const adapterSrc = fs.readFileSync(
        path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
        'utf8',
      );
      const originalityRe = new RegExp('\\b' + 'po' + 'ke', 'i');
      expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
      expect(adapterSrc).not.toMatch(/\bMath\.random\b/);
      expect(adapterSrc).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(adapterSrc).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
      expect(adapterSrc).not.toMatch(originalityRe);
      expect(adapterSrc).not.toContain('\u2605');
      expect(adapterSrc).not.toContain('掉血');
      expect(findForbiddenTerm(adapterSrc)).toBeNull();
      expect(adapterSrc).not.toMatch(SLANG_RE);
      expect(adapterSrc).not.toMatch(ENG_STAT_RE);
    });
  });

  describe('(g) Audit R2 hardening ([F4] sparse/hostile enemy on_hit bounds & [F5] enemy_all bench detonate parity)', () => {
    function createTrackedSparseArrayProxy<T>(
      length: number,
      entries: ReadonlyArray<readonly [number, T]>,
    ): {
      readonly proxy: readonly T[];
      readonly getNumericGetCount: () => number;
      readonly getTotalNumericAccesses: () => number;
      readonly didTouchIndex: (index: number) => boolean;
    } {
      const backing: T[] = [];
      backing.length = length;
      for (const [idx, val] of entries) {
        backing[idx] = val;
      }
      let numericGetCount = 0;
      let numericHasCount = 0;
      let numericOwnDescCount = 0;
      const touched = new Set<number>();
      const recordIdx = (prop: string | symbol): number | null => {
        if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
          const idx = Number(prop);
          touched.add(idx);
          return idx;
        }
        return null;
      };
      const proxy = new Proxy(backing, {
        get(target, prop, receiver): unknown {
          if (recordIdx(prop) !== null) {
            numericGetCount += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
        has(target, prop): boolean {
          if (recordIdx(prop) !== null) {
            numericHasCount += 1;
          }
          return Reflect.has(target, prop);
        },
        getOwnPropertyDescriptor(target, prop): PropertyDescriptor | undefined {
          if (recordIdx(prop) !== null) {
            numericOwnDescCount += 1;
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });
      return {
        proxy,
        getNumericGetCount: () => numericGetCount,
        getTotalNumericAccesses: () => numericGetCount + numericHasCount + numericOwnDescCount,
        didTouchIndex: (index: number) => touched.has(index),
      };
    }

    it('[F4] bounds enemy.skillIds & def.effects scans to <= 64 own indices and never throws on hostile length proxies', () => {
      const unaffordableOnHit: SkillDef = {
        id: 'test_r143_f4_unaffordable_on_hit',
        name: '高耗反壁',
        description: '需3充能方可受击反盾',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 15,
        cost: { type: 'charge', amount: 3 },
        effects: [{ kind: 'shield', power: 15 }],
      };
      const sparseEffectsTracker = createTrackedSparseArrayProxy<
        NonNullable<SkillDef['effects']>[number]
      >(10_000, [[135, { kind: 'shield', power: 15 }]]);
      const sparseEffectsOnHit: SkillDef = {
        id: 'test_r143_f4_sparse_effects_on_hit',
        name: '稀效反壁',
        description: '测试稀疏效果数组受击反壁',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 15,
        cost: { type: 'none', amount: 0 },
        effects: sparseEffectsTracker.proxy as NonNullable<SkillDef['effects']>,
      };

      let effectsLenReads = 0;
      const flippingEffectsBacking: NonNullable<SkillDef['effects']> = [
        { kind: 'shield', power: 12 },
      ];
      const flippingEffectsProxy = new Proxy(flippingEffectsBacking, {
        get(target, prop, receiver): unknown {
          if (prop === 'length') {
            effectsLenReads += 1;
            if (effectsLenReads === 1) {
              return 1;
            }
            throw new Error('hostile-effects-length-read-twice');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const flippingEffectsOnHit: SkillDef = {
        id: 'test_r143_f4_flip_len_effects',
        name: '单读反壁',
        description: '测试效果数组长度单读防重入',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 12,
        cost: { type: 'none', amount: 0 },
        get effects(): NonNullable<SkillDef['effects']> {
          return flippingEffectsProxy as NonNullable<SkillDef['effects']>;
        },
      };
      const throwingEffectsProxy = new Proxy([{ kind: 'shield', power: 12 }], {
        get(target, prop, receiver): unknown {
          if (prop === 'length') {
            throw new Error('hostile-effects-length-always');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const throwingEffectsOnHit: SkillDef = {
        id: 'test_r143_f4_throw_len_effects',
        name: '坏长反壁',
        description: '测试效果数组长度抛错兜底',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 12,
        cost: { type: 'none', amount: 0 },
        effects: throwingEffectsProxy as NonNullable<SkillDef['effects']>,
      };

      const packSkills = withSkills([PLAIN_HIT, unaffordableOnHit]);
      const packSparseEff = withSkills([PLAIN_HIT, sparseEffectsOnHit]);
      const packFlipEff = withSkills([PLAIN_HIT, flippingEffectsOnHit]);
      const packThrowEff = withSkills([PLAIN_HIT, throwingEffectsOnHit]);
      const attacker = makeUnit({
        uid: 'ally_f4_bounds',
        speciesId: 'corrode_moss',
        atk: 22,
        spd: 30,
        skillIds: [PLAIN_HIT.id],
      });

      // 1. Sparse enemy.skillIds (length=10_000, arr[135]='ember_flare') -> 0 hole reads, <= 64 checks, never touches 135
      const sparseSkills1 = createTrackedSparseArrayProxy<string>(10_000, [[135, 'ember_flare']]);
      const runSparse1 = makeBattleRun({
        attacker,
        enemies: [
          makeUnit({
            uid: 'foe_f4_sparse_1',
            speciesId: 'ember_shrine',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: sparseSkills1.proxy as string[],
          }),
        ],
        content: packSkills,
      });
      let sumSparse1 = '';
      expect(() => {
        sumSparse1 =
          projectRunStateToViewModel(runSparse1, { content: packSkills }).battle!.activeSkills![0]!
            .impactPreview!.effectSummary;
      }).not.toThrow();
      expect(sumSparse1).not.toContain('敌反');
      expect(sparseSkills1.getNumericGetCount()).toBe(0);
      expect(sparseSkills1.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
      expect(sparseSkills1.didTouchIndex(135)).toBe(false);

      // 2. Sparse enemy.skillIds with unaffordable on_hit at index 0 & ember_flare at index 135
      // Exercises resolveEnemyOnHitPreviewTag continuation loop past onHitFirstIndex
      const sparseSkills2 = createTrackedSparseArrayProxy<string>(10_000, [
        [0, unaffordableOnHit.id],
        [135, 'ember_flare'],
      ]);
      const runSparse2 = makeBattleRun({
        attacker,
        enemies: [
          makeUnit({
            uid: 'foe_f4_sparse_2',
            speciesId: 'seal_stele',
            hp: 200,
            maxHp: 200,
            charge: 0,
            spd: 5,
            skillIds: sparseSkills2.proxy as string[],
          }),
        ],
        content: packSkills,
      });
      let sumSparse2 = '';
      expect(() => {
        sumSparse2 =
          projectRunStateToViewModel(runSparse2, { content: packSkills }).battle!.activeSkills![0]!
            .impactPreview!.effectSummary;
      }).not.toThrow();
      expect(sumSparse2).not.toContain('敌反');
      expect(sparseSkills2.getNumericGetCount()).toBeLessThanOrEqual(1);
      expect(sparseSkills2.getTotalNumericAccesses()).toBeLessThanOrEqual(65);
      expect(sparseSkills2.didTouchIndex(135)).toBe(false);

      // 3. Throwing .length Proxy on enemy.skillIds -> 0 throws
      const throwingSkillIdsProxy = new Proxy(['ember_flare'], {
        get(target, prop, receiver): unknown {
          if (prop === 'length') {
            throw new Error('hostile-skillIds-length');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const runThrowingSkillIds = makeBattleRun({
        attacker,
        enemies: [
          makeUnit({
            uid: 'foe_f4_throw_len',
            speciesId: 'ember_shrine',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: throwingSkillIdsProxy as string[],
          }),
        ],
        content: packSkills,
      });
      expect(() => {
        const sum =
          projectRunStateToViewModel(runThrowingSkillIds, { content: packSkills }).battle!
            .activeSkills![0]!.impactPreview!.effectSummary;
        expect(sum).not.toContain('敌反');
      }).not.toThrow();

      // 4. Sparse def.effects (length=10_000, eff[135]={kind:'shield',power:15}) -> 0 hole reads, <= 64 checks, never touches 135
      const runSparseEff = makeBattleRun({
        attacker,
        enemies: [
          makeUnit({
            uid: 'foe_f4_sparse_eff',
            speciesId: 'seal_stele',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: [sparseEffectsOnHit.id],
          }),
        ],
        content: packSparseEff,
      });
      let sumSparseEff = '';
      expect(() => {
        sumSparseEff =
          projectRunStateToViewModel(runSparseEff, { content: packSparseEff }).battle!
            .activeSkills![0]!.impactPreview!.effectSummary;
      }).not.toThrow();
      expect(sumSparseEff).not.toContain('(敌盾)');
      expect(sparseEffectsTracker.getNumericGetCount()).toBe(0);
      expect(sparseEffectsTracker.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
      expect(sparseEffectsTracker.didTouchIndex(135)).toBe(false);

      // 5. Flipping def.effects.length Proxy (returns 1 on read #1, throws on read #2) -> single-read safe & shows (敌盾)
      const runFlipEff = makeBattleRun({
        attacker,
        enemies: [
          makeUnit({
            uid: 'foe_f4_flip_eff',
            speciesId: 'seal_stele',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: [flippingEffectsOnHit.id],
          }),
        ],
        content: packFlipEff,
      });
      let sumFlipEff = '';
      expect(() => {
        sumFlipEff =
          projectRunStateToViewModel(runFlipEff, { content: packFlipEff }).battle!
            .activeSkills![0]!.impactPreview!.effectSummary;
      }).not.toThrow();
      expect(effectsLenReads).toBe(1);
      expect(sumFlipEff).toContain('敌反「单读反壁」(敌盾)');

      // 6. Always-throwing def.effects.length Proxy -> 0 throws across both ContentIndex & enemy on_hit snapshot
      const runThrowEff = makeBattleRun({
        attacker,
        enemies: [
          makeUnit({
            uid: 'foe_f4_throw_eff',
            speciesId: 'seal_stele',
            hp: 200,
            maxHp: 200,
            spd: 5,
            skillIds: [throwingEffectsOnHit.id],
          }),
        ],
        content: packThrowEff,
      });
      expect(() => {
        const sum =
          projectRunStateToViewModel(runThrowEff, { content: packThrowEff }).battle!
            .activeSkills![0]!.impactPreview!.effectSummary;
        expect(sum).not.toContain('敌反');
      }).not.toThrow();
    });

    it('[F5] shows 群反伤/敌盾 for enemy_all on_hit detonate_status(from=target) when only a living bench ally holds stacks (matching step())', () => {
      const aoeDetonateDmg: SkillDef = {
        id: 'test_r143_f5_aoe_det_dmg',
        name: '众蚀引爆',
        description: '受击引爆我方全体蚀层造成群体反伤',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'corrode',
            from: 'target',
            powerPerStack: 18,
            bonusEffect: 'damage',
            consumeAll: true,
          },
        ],
      };
      const aoeDetonateShield: SkillDef = {
        id: 'test_r143_f5_aoe_det_shield',
        name: '众印凝壁',
        description: '受击引爆我方全体印层为自身获盾',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'target',
            powerPerStack: 12,
            bonusEffect: 'shield',
            consumeAll: true,
          },
        ],
      };
      const pack = withSkills([PLAIN_HIT, aoeDetonateDmg, aoeDetonateShield]);
      const cleanAttacker = makeUnit({
        uid: 'ally_f5_active',
        speciesId: 'corrode_moss',
        hp: 220,
        maxHp: 220,
        atk: 22,
        spd: 30,
        statuses: [],
        skillIds: [PLAIN_HIT.id],
      });
      const corrodedBench = makeUnit({
        uid: 'ally_f5_bench',
        speciesId: 'ember_candle',
        row: 'back',
        hp: 180,
        maxHp: 180,
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
        skillIds: ['basic_strike'],
      });
      const enemyDmg = makeUnit({
        uid: 'foe_f5_dmg',
        speciesId: 'corrode_loam',
        hp: 240,
        maxHp: 240,
        spd: 5,
        skillIds: ['basic_strike', aoeDetonateDmg.id],
      });

      // 1. Living bench holds 2 corrode, active holds 0 -> warns (群反伤) & step() deals detonate damage to bench
      const runAliveBench = makeBattleRun({
        attacker: cleanAttacker,
        bench: [corrodedBench],
        enemies: [enemyDmg],
        content: pack,
      });
      const sumAlive =
        projectRunStateToViewModel(runAliveBench, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumAlive).toContain('敌反「众蚀引爆」(群反伤)');
      assertCleanPlayerCopy(sumAlive, 'f5_alive_bench_det_dmg');
      const afterAlive = step(
        runAliveBench,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(
        afterAlive.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.targetUid === corrodedBench.uid &&
            ev.skillId === aoeDetonateDmg.id &&
            ev.damage > 0,
        ),
      ).toBe(true);

      // 2. Fainted bench (hp=0) holds 2 corrode -> suppresses (群反伤) & step() deals 0 detonate damage
      const runFaintedBench = makeBattleRun({
        attacker: cleanAttacker,
        bench: [{ ...corrodedBench, hp: 0 }],
        enemies: [enemyDmg],
        content: pack,
      });
      const sumFainted =
        projectRunStateToViewModel(runFaintedBench, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumFainted).toContain('敌反「众蚀引爆」');
      expect(sumFainted).not.toContain('群反伤');
      const afterFainted = step(
        runFaintedBench,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(
        afterFainted.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === aoeDetonateDmg.id && ev.damage > 0,
        ),
      ).toBe(false);

      // 3. Living bench with 0 corrode -> suppresses (群反伤) & step() deals 0 detonate damage
      const runCleanBench = makeBattleRun({
        attacker: cleanAttacker,
        bench: [{ ...corrodedBench, statuses: [] }],
        enemies: [enemyDmg],
        content: pack,
      });
      const sumClean =
        projectRunStateToViewModel(runCleanBench, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumClean).toContain('敌反「众蚀引爆」');
      expect(sumClean).not.toContain('群反伤');
      const afterClean = step(
        runCleanBench,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(
        afterClean.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === aoeDetonateDmg.id && ev.damage > 0,
        ),
      ).toBe(false);

      // 4. Living bench holds 2 seal, active holds 0 -> warns (敌盾) & step() grants enemy shield
      const sealedBench = makeUnit({
        uid: 'ally_f5_bench_seal',
        speciesId: 'ember_candle',
        row: 'back',
        hp: 180,
        maxHp: 180,
        statuses: [{ id: 'seal', stacks: 2, duration: 3 }],
        skillIds: ['basic_strike'],
      });
      const enemyShield = makeUnit({
        uid: 'foe_f5_shield',
        speciesId: 'seal_stele',
        hp: 240,
        maxHp: 240,
        shield: 0,
        spd: 5,
        skillIds: ['basic_strike', aoeDetonateShield.id],
      });
      const runBenchShield = makeBattleRun({
        attacker: cleanAttacker,
        bench: [sealedBench],
        enemies: [enemyShield],
        content: pack,
      });
      const sumBenchShield =
        projectRunStateToViewModel(runBenchShield, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sumBenchShield).toContain('敌反「众印凝壁」(敌盾)');
      const afterBenchShield = step(
        runBenchShield,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        pack,
      );
      expect(afterBenchShield.battle!.enemies[0]!.shield).toBeGreaterThan(0);
    });

    it('[F3] checks first living party member (not activeIndex > 0) for enemy_all on_hit stacks cost(from=target) matching passives.ts & step()', () => {
      const aoeCostOnHit: SkillDef = {
        id: 'test_r143_f3_aoe_stack_cost',
        name: '众蚀反噬',
        description: '需首位存活目标持蚀触发群体反伤',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'damage',
        power: 16,
        cost: { type: 'stacks', from: 'target', statusId: 'corrode', amount: 1 },
        effects: [{ kind: 'damage', power: 16 }],
      };
      const pack = withSkills([PLAIN_HIT, aoeCostOnHit]);
      const baseRun = makeBattleRun({
        attacker: makeUnit({
          uid: 'ally_f3_slot0',
          speciesId: 'ember_candle',
          row: 'back',
          hp: 180,
          maxHp: 180,
          statuses: [],
          skillIds: ['basic_strike'],
        }),
        bench: [
          makeUnit({
            uid: 'ally_f3_active1',
            speciesId: 'corrode_moss',
            row: 'front',
            hp: 200,
            maxHp: 200,
            atk: 22,
            spd: 30,
            statuses: [],
            skillIds: [PLAIN_HIT.id],
          }),
        ],
        enemies: [
          makeUnit({
            uid: 'foe_f3_aoe_cost',
            speciesId: 'corrode_loam',
            hp: 240,
            maxHp: 240,
            spd: 5,
            skillIds: ['basic_strike', aoeCostOnHit.id],
          }),
        ],
        content: pack,
      });

      // Case 4A (False Negative before fix): activeIndex=1, slot0(bench)=2 corrode, slot1(active)=0 corrode -> MUST warn & step() fires!
      const run4A: RunState = {
        ...baseRun,
        party: {
          ...baseRun.party,
          activeIndex: 1,
          members: [
            { ...baseRun.party.members[0]!, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] },
            { ...baseRun.party.members[1]!, statuses: [] },
          ],
        },
      };
      const sum4A =
        projectRunStateToViewModel(run4A, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sum4A).toContain('敌反「众蚀反噬」(群反伤)');
      const after4A = step(run4A, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(
        after4A.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === aoeCostOnHit.id && ev.damage > 0,
        ),
      ).toBe(true);

      // Case 4B (False Positive before fix): activeIndex=1, slot0(bench)=0 corrode, slot1(active)=2 corrode -> MUST NOT warn & step() does NOT fire!
      const run4B: RunState = {
        ...baseRun,
        party: {
          ...baseRun.party,
          activeIndex: 1,
          members: [
            { ...baseRun.party.members[0]!, statuses: [] },
            { ...baseRun.party.members[1]!, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] },
          ],
        },
      };
      const sum4B =
        projectRunStateToViewModel(run4B, { content: pack }).battle!.activeSkills![0]!
          .impactPreview!.effectSummary;
      expect(sum4B).not.toContain('敌反');
      const after4B = step(run4B, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(
        after4B.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === aoeCostOnHit.id && ev.damage > 0,
        ),
      ).toBe(false);
    });
  });
});
