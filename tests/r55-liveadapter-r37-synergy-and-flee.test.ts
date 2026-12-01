import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type EliteTrialKind,
  type EliteTrialNode,
  type EliteTrialRewardKind,
  type Point,
  type RelicDef,
  type RelicInstance,
  type RunState,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  evaluateRelicSynergiesReadOnly,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

// =============================================================================
// Shared Deterministic Helpers
// =============================================================================

function findPath(state: RunState, from: Point, to: Point): Direction[] | null {
  const { width, height, tiles } = state.dungeon;
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  const key = (x: number, y: number): number => y * width + x;
  const visited = new Set<number>([key(from.x, from.y)]);
  const queue: { readonly x: number; readonly y: number; readonly path: Direction[] }[] = [
    { x: from.x, y: from.y, path: [] },
  ];
  const encounterAt = new Set<number>(
    state.dungeon.encounters.filter((e) => !e.resolved).map((e) => key(e.pos.x, e.pos.y)),
  );
  const targetKey = key(to.x, to.y);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.x === to.x && cur.y === to.y) {
      return cur.path;
    }
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nk = key(nx, ny);
      if (visited.has(nk)) continue;
      const tile = tiles[nk];
      if (tile === 'wall') continue;
      if (nk !== targetKey && encounterAt.has(nk)) continue;
      visited.add(nk);
      queue.push({ x: nx, y: ny, path: [...cur.path, d.dir] });
    }
  }
  return null;
}

function stepOntoTile(state: RunState, target: Point): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  const blockedEnc = new Set<number>(
    encounters.filter((e) => !e.resolved).map((e) => e.pos.y * width + e.pos.x),
  );
  const activeTraps = new Set<number>(
    (state.dungeon.traps ?? [])
      .filter((t) => !t.triggered && !t.disarmed)
      .map((t) => t.pos.y * width + t.pos.x),
  );
  for (const d of dirs) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const idx = py * width + px;
    if (tiles[idx] === 'wall' || blockedEnc.has(idx) || activeTraps.has(idx)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[idx] = true;
    nextExplored[idx] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (
      next.phase === 'battle' ||
      (next.dungeon.playerPos.x === target.x && next.dungeon.playerPos.y === target.y)
    ) {
      return next;
    }
  }
  throw new Error(`Could not step directly onto (${target.x},${target.y})`);
}

function findSeedWithEliteTrial(options: {
  readonly kind?: EliteTrialKind;
  readonly rewardKind?: EliteTrialRewardKind;
  readonly startSeed?: number;
  readonly startingRelicIds?: readonly string[];
  readonly relicSynergyMode?: boolean;
}): { readonly state: RunState; readonly trial: EliteTrialNode } {
  const start = options.startSeed ?? 55_000;
  for (let seed = start; seed < start + 400; seed += 1) {
    const run = createRun(seed, {
      content: CONTENT_PACK,
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }, { speciesId: 'ember_hearth' }],
      eliteTrialMode: true,
      ...(options.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
      ...(options.startingRelicIds !== undefined ? { startingRelicIds: options.startingRelicIds } : {}),
    });
    const trials = run.dungeon.eliteTrials ?? [];
    for (const trial of trials) {
      if (trial.resolved) continue;
      if (options.kind !== undefined && trial.kind !== options.kind) continue;
      if (options.rewardKind !== undefined && trial.rewardKind !== options.rewardKind) continue;
      if (findPath(run, run.dungeon.playerPos, trial.pos) !== null) {
        return { state: run, trial };
      }
    }
  }
  throw new Error(`No EliteTrial matching ${JSON.stringify(options)}`);
}

function enterFirstWildBattle(
  seed: number,
  options?: {
    readonly starterParty?: readonly { readonly speciesId: string; readonly affixes?: readonly string[] }[];
    readonly startingRelicIds?: readonly string[];
    readonly relicSynergyMode?: boolean;
  },
): RunState {
  for (let s = seed; s < seed + 120; s += 1) {
    const run = createRun(s, {
      content: CONTENT_PACK,
      starterParty: options?.starterParty ?? [
        { speciesId: 'ember_hearth' },
        { speciesId: 'seal_stele' },
        { speciesId: 'echo_eave' },
      ],
      ...(options?.startingRelicIds !== undefined ? { startingRelicIds: options.startingRelicIds } : {}),
      ...(options?.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    });
    const enc = run.dungeon.encounters.find(
      (e) => !e.resolved && e.tier !== 'boss' && findPath(run, run.dungeon.playerPos, e.pos) !== null,
    );
    if (!enc) continue;
    const battled = stepOntoTile(run, enc.pos);
    if (battled.phase === 'battle' && battled.battle !== null) {
      return battled;
    }
  }
  throw new Error('Failed to enter wild battle');
}

function makeUnitFromContent(
  speciesId: string,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
  expect(sp).toBeDefined();
  return {
    uid: overrides.uid ?? `u_${speciesId}`,
    speciesId: sp.id,
    element: overrides.element ?? sp.element,
    clan: overrides.clan ?? sp.clan,
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? sp.baseStats.maxHp,
    maxHp: overrides.maxHp ?? sp.baseStats.maxHp,
    shield: overrides.shield ?? sp.startingShield ?? 0,
    atk: overrides.atk ?? sp.baseStats.atk,
    def: overrides.def ?? sp.baseStats.def,
    spd: overrides.spd ?? sp.baseStats.spd,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? sp.baseHostility,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
    skillIds: overrides.skillIds ?? [...sp.skillIds],
    statuses: overrides.statuses ?? [],
  };
}

function collectRelicTriggers(def: RelicDef): readonly NonNullable<RelicDef['effects']>[number][] {
  return def.downside !== undefined ? [...(def.effects ?? []), def.downside] : (def.effects ?? []);
}

function pickCleanSynergyRelicIds(
  tag: string,
  count: number,
  predicate: (def: RelicDef) => boolean = () => true,
): readonly string[] {
  const chosen: string[] = [];
  for (const def of CONTENT_PACK.relics) {
    if (!def.synergyTags?.includes(tag)) continue;
    if (!predicate(def)) continue;
    chosen.push(def.id);
    if (chosen.length >= count) break;
  }
  expect(chosen.length).toBe(count);
  return chosen;
}

function toActiveRelics(ids: readonly string[]): readonly RelicInstance[] {
  return ids.map((id) => ({
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));
}

function extractFirstDamageFromPreview(effectSummary: string | undefined): number {
  expect(effectSummary).toBeDefined();
  const match = effectSummary!.match(/约\s+(\d+)\s+伤/);
  expect(match, `Expected damage number in "${effectSummary}"`).not.toBeNull();
  return Number(match![1]);
}

// =============================================================================
// Deliverable 1: [R37-3][P1] canFlee during Elite Trial battles
// =============================================================================

describe('[R55-A | R37-3 P1] Elite Trial canFlee parity & truthful flee whisper', () => {
  it('sets battle.canFlee === false during Elite Trial battles (where sim rejects with cannot_flee_elite_trial) while keeping normal wild battles canFlee === true', () => {
    const { state, trial } = findSeedWithEliteTrial({ kind: 'iron_gauntlet', startSeed: 55_100 });
    const offered = stepOntoTile(state, trial.pos);
    const trialBattle = step(offered, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);

    expect(trialBattle.phase).toBe('battle');
    expect(trialBattle.battle).not.toBeNull();
    expect(trialBattle.battle!.isBoss).toBe(false);
    expect(trialBattle.battle!.eliteTrialId).toBe(trial.id);

    const vmTrial = projectRunStateToViewModel(trialBattle, { content: CONTENT_PACK });
    expect(vmTrial.battle).not.toBeNull();
    expect(vmTrial.battle!.isBoss).toBe(false);
    expect(vmTrial.battle!.canFlee).toBe(false);

    // Sim rejects flee with cannot_flee_elite_trial and liveAdapter whisper stays truthful + clean
    const afterFleeAttempt = step(trialBattle, { type: 'flee' }, CONTENT_PACK);
    expect(afterFleeAttempt.phase).toBe('battle');
    expect(afterFleeAttempt.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'flee',
      reason: 'cannot_flee_elite_trial',
    });
    const vmAfterFlee = projectRunStateToViewModel(afterFleeAttempt, { content: CONTENT_PACK });
    expect(vmAfterFlee.battle?.canFlee).toBe(false);
    expect(vmAfterFlee.latestEventLine).not.toBeNull();
    expect(vmAfterFlee.latestEventLine!).toContain('试炼');
    expect(vmAfterFlee.latestEventLine!).toContain('不可撤退');
    expect(findForbiddenTerm(vmAfterFlee.latestEventLine!)).toBeNull();

    // Normal non-boss wild battle still allows flee
    const wildBattle = enterFirstWildBattle(55_150);
    expect(wildBattle.battle!.isBoss).toBe(false);
    expect(wildBattle.battle!.eliteTrialId).toBeUndefined();
    const vmWild = projectRunStateToViewModel(wildBattle, { content: CONTENT_PACK });
    expect(vmWild.battle?.canFlee).toBe(true);

    // Boss battle still disables flee
    const bossBattle: RunState = {
      ...wildBattle,
      battle: {
        ...wildBattle.battle!,
        isBoss: true,
      },
    };
    const vmBoss = projectRunStateToViewModel(bossBattle, { content: CONTENT_PACK });
    expect(vmBoss.battle?.canFlee).toBe(false);
  });
});

// =============================================================================
// Deliverable 2a: Ember 2pc/3pc selfHpCostDeltaBp affordability, costTag & preview
// =============================================================================

describe('[R55-A | R37-3 P1] Ember synergy selfHpCostDeltaBp parity (canCast, costTag, impactPreview)', () => {
  it('discounts hp_pct self-HP cost for ember 2pc (-1500 bp) and 3pc (-2500 bp) in exact parity with sim affordability & recoil damage', () => {
    // Pick 3 ember-tagged relics with NO direct modify_self_hp_cost_bp trigger so discount comes PURELY from ember synergy
    const emberRelicIds = pickCleanSynergyRelicIds(
      'ember',
      3,
      (def) => !collectRelicTriggers(def).some((t) => t.op.op === 'modify_self_hp_cost_bp'),
    );
    const ember2 = emberRelicIds.slice(0, 2);
    const ember3 = emberRelicIds.slice(0, 3);

    expect(evaluateRelicSynergiesReadOnly(toActiveRelics(ember2), CONTENT_PACK).bonuses.selfHpCostDeltaBp).toBe(-1500);
    expect(evaluateRelicSynergiesReadOnly(toActiveRelics(ember3), CONTENT_PACK).bonuses.selfHpCostDeltaBp).toBe(-2500);

    // Prepare controlled battle state with ember_sear (10% hp_pct cost => baseCost = 10 on maxHp = 100)
    // 2pc (-1500 bp): Math.floor((10 * 8500 + 5000) / 10000) = 9  => hp = 10 is CASTABLE (leaves 1 HP), hp = 9 is BLOCKED
    // 3pc (-2500 bp): Math.floor((10 * 7500 + 5000) / 10000) = 8  => hp = 9 is CASTABLE (leaves 1 HP), hp = 8 is BLOCKED
    const baseBattle = enterFirstWildBattle(55_200, {
      starterParty: [{ speciesId: 'ember_hearth' }],
      startingRelicIds: ember2,
      relicSynergyMode: true,
    });
    const buildState = (
      relicIds: readonly string[],
      relicSynergyMode: boolean,
      actorHp: number,
    ): RunState => {
      const actor = makeUnitFromContent('ember_hearth', {
        uid: 'actor_ember',
        hp: actorHp,
        maxHp: 100,
        atk: 16,
        spd: 99,
        charge: 4,
        skillIds: ['ember_kindle', 'ember_sear'],
        statuses: [],
      });
      const foe = makeUnitFromContent('seal_stele', {
        uid: 'foe_dummy',
        hp: 200,
        maxHp: 200,
        shield: 0,
        def: 6,
        spd: 1,
        statuses: [],
      });
      return {
        ...baseBattle,
        relicSynergyMode,
        relics: toActiveRelics(relicIds),
        party: {
          ...baseBattle.party,
          activeIndex: 0,
          members: [actor],
        },
        battle: {
          ...baseBattle.battle!,
          enemies: [foe],
          pactTargetUid: foe.uid,
          skillCooldowns: {},
          triggeredOnceKeys: [],
          awaitingAction: 'player',
        },
      };
    };

    // 1. Ember 2pc with hp=10: sim allows cast (cost=9 -> leaves 1 HP) & HUD castable === true, costTag === '血-9%'
    const s2Castable = buildState(ember2, true, 10);
    const vm2Castable = projectRunStateToViewModel(s2Castable, { content: CONTENT_PACK });
    const slot2Castable = vm2Castable.battle!.activeSkills!.find((s) => s.id === 'ember_sear')!;
    expect(slot2Castable.castable).toBe(true);
    expect(slot2Castable.blockedReason).toBeNull();
    expect(slot2Castable.costTag).toBe('血-9%');

    const afterCast2 = step(s2Castable, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(
      afterCast2.lastEvents.some((e) => e.type === 'action_ignored' && e.reason === 'insufficient_hp'),
    ).toBe(false);
    const simDmg2 = afterCast2.lastEvents
      .filter((e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> => e.type === 'attack_resolved' && e.targetUid === 'foe_dummy')
      .reduce((sum, e) => sum + e.damage + e.blockedByShield, 0);
    expect(simDmg2).toBeGreaterThan(0);
    expect(extractFirstDamageFromPreview(slot2Castable.impactPreview?.effectSummary)).toBe(simDmg2);

    // 2. Ember 2pc with hp=9: sim rejects (insufficient_hp) & HUD castable === false ('气血不足')
    const s2Blocked = buildState(ember2, true, 9);
    const vm2Blocked = projectRunStateToViewModel(s2Blocked, { content: CONTENT_PACK });
    const slot2Blocked = vm2Blocked.battle!.activeSkills!.find((s) => s.id === 'ember_sear')!;
    expect(slot2Blocked.castable).toBe(false);
    expect(slot2Blocked.blockedReason).toBe('气血不足');
    const afterBlocked2 = step(s2Blocked, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(afterBlocked2.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'use_skill',
      reason: 'insufficient_hp',
    });

    // 3. Ember 3pc with hp=9: sim allows cast (cost=8 -> leaves 1 HP) & HUD castable === true, costTag === '血-8%'
    const s3Castable = buildState(ember3, true, 9);
    const vm3Castable = projectRunStateToViewModel(s3Castable, { content: CONTENT_PACK });
    const slot3Castable = vm3Castable.battle!.activeSkills!.find((s) => s.id === 'ember_sear')!;
    expect(slot3Castable.castable).toBe(true);
    expect(slot3Castable.blockedReason).toBeNull();
    expect(slot3Castable.costTag).toBe('血-8%');
    const afterCast3 = step(s3Castable, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(
      afterCast3.lastEvents.some((e) => e.type === 'action_ignored' && e.reason === 'insufficient_hp'),
    ).toBe(false);
    const simDmg3 = afterCast3.lastEvents
      .filter((e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> => e.type === 'attack_resolved' && e.targetUid === 'foe_dummy')
      .reduce((sum, e) => sum + e.damage + e.blockedByShield, 0);
    expect(simDmg3).toBeGreaterThan(0);
    expect(extractFirstDamageFromPreview(slot3Castable.impactPreview?.effectSummary)).toBe(simDmg3);

    // 4. Legacy mode (relicSynergyMode = false) with SAME 3 ember relics & hp=10: ZERO drift (cost=10 -> blocked!)
    const sLegacy = buildState(ember3, false, 10);
    const vmLegacy = projectRunStateToViewModel(sLegacy, { content: CONTENT_PACK });
    const slotLegacy = vmLegacy.battle!.activeSkills!.find((s) => s.id === 'ember_sear')!;
    expect(slotLegacy.castable).toBe(false);
    expect(slotLegacy.blockedReason).toBe('气血不足');
    expect(slotLegacy.costTag).toBe('血-10%');
    const afterLegacy = step(sLegacy, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(afterLegacy.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'use_skill',
      reason: 'insufficient_hp',
    });
  });
});

// =============================================================================
// Deliverable 2b: Bond synergy pactBonusBp + Elite Trial high_bond_sigil (+15%)
// =============================================================================

describe('[R55-A | R37-3 P1] Pact chance preview parity for bond synergy & high_bond_sigil (+15%)', () => {
  it('matches sim pact chance & breakdown bonus on BOTH default and [Tab] alternate targets for bond 2pc/3pc and high_bond_sigil', () => {
    // Pick 3 bond-tagged relics that do NOT directly modify pact bp so bond synergy (+700 / +1400) is cleanly isolated
    const bondRelicIds = pickCleanSynergyRelicIds(
      'bond',
      3,
      (def) => !collectRelicTriggers(def).some((t) => t.hook === 'on_pact_calc'),
    );
    const bond2 = bondRelicIds.slice(0, 2);
    const bond3 = bondRelicIds.slice(0, 3);
    expect(evaluateRelicSynergiesReadOnly(toActiveRelics(bond2), CONTENT_PACK).bonuses.pactBonusBp).toBe(700);
    expect(evaluateRelicSynergiesReadOnly(toActiveRelics(bond3), CONTENT_PACK).bonuses.pactBonusBp).toBe(1400);

    // 1. Live Elite Trial battle with high_bond_sigil (+1500 bp) + NO bond synergy relics
    const { state: trialState, trial } = findSeedWithEliteTrial({
      rewardKind: 'high_bond_sigil',
      startSeed: 55_300,
    });
    const offered = stepOntoTile(trialState, trial.pos);
    const highBondBattle = step(offered, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    expect(highBondBattle.phase).toBe('battle');
    expect(highBondBattle.battle!.eliteTrialRewardKind).toBe('high_bond_sigil');
    expect(highBondBattle.battle!.enemies.length).toBe(2);

    // Default target (index 0)
    const vmTrialDefault = projectRunStateToViewModel(highBondBattle, { content: CONTENT_PACK });
    expect(vmTrialDefault.battle?.binding?.breakdown.relicAffixBonusPct).toBe(15);
    expect(vmTrialDefault.battle?.binding?.chancePct).toBe(
      Math.floor((highBondBattle.battle!.pactFactors.chanceBp + 50) / 100),
    );

    // [Tab] Alternate target (index 1) MUST also include high_bond_sigil +15% and match actual sim attempt_pact!
    const vmTrialAlt = projectRunStateToViewModel(highBondBattle, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmTrialAlt.battle?.binding?.targetInstanceId).toBe(highBondBattle.battle!.enemies[1]!.uid);
    expect(vmTrialAlt.battle?.binding?.breakdown.relicAffixBonusPct).toBe(15);

    // Verify exact parity with sim by actually calling attempt_pact on targetIndex: 1!
    const afterPactAlt = step(highBondBattle, { type: 'attempt_pact', targetIndex: 1 }, CONTENT_PACK);
    const pactEvAlt = afterPactAlt.lastEvents.find((e) => e.type === 'pact_resolved');
    if (pactEvAlt !== undefined && pactEvAlt.type === 'pact_resolved') {
      expect(vmTrialAlt.battle?.binding?.chancePct).toBe(
        Math.floor((pactEvAlt.chanceBp + 50) / 100),
      );
    }

    // 2. Combined: high_bond_sigil (+1500) + relicSynergyMode: true + bond 2pc (+700) => +2200 (+22%) on BOTH targets
    const { state: comboRun, trial: comboTrial } = findSeedWithEliteTrial({
      rewardKind: 'high_bond_sigil',
      startSeed: 55_300,
      startingRelicIds: bond2,
      relicSynergyMode: true,
    });
    const comboOffered = stepOntoTile(comboRun, comboTrial.pos);
    const comboBattle = step(comboOffered, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    expect(comboBattle.battle!.pactFactors.breakdown.bonusBp).toBe(2200);

    const vmComboDefault = projectRunStateToViewModel(comboBattle, { content: CONTENT_PACK });
    const vmComboAlt = projectRunStateToViewModel(comboBattle, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmComboDefault.battle?.binding?.breakdown.relicAffixBonusPct).toBe(22);
    expect(vmComboAlt.battle?.binding?.breakdown.relicAffixBonusPct).toBe(22);
    const afterComboAlt = step(comboBattle, { type: 'attempt_pact', targetIndex: 1 }, CONTENT_PACK);
    const comboAltEv = afterComboAlt.lastEvents.find((e) => e.type === 'pact_resolved');
    if (comboAltEv !== undefined && comboAltEv.type === 'pact_resolved') {
      expect(vmComboAlt.battle?.binding?.chancePct).toBe(
        Math.floor((comboAltEv.chanceBp + 50) / 100),
      );
    }

    // 3. Wild battle with bond 3pc (+1400 bp = +14%) on [Tab] alternate target vs relicSynergyMode = false (omitted)
    const wildBond3 = enterFirstWildBattle(55_350, {
      startingRelicIds: bond3,
      relicSynergyMode: true,
    });
    const twoFoeBond3: RunState =
      wildBond3.battle!.enemies.length >= 2
        ? wildBond3
        : {
            ...wildBond3,
            battle: {
              ...wildBond3.battle!,
              enemies: [
                wildBond3.battle!.enemies[0]!,
                makeUnitFromContent('seal_stele', { uid: 'bond_alt_foe', row: 'back' }),
              ],
            },
          };
    const vmBond3Alt = projectRunStateToViewModel(twoFoeBond3, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmBond3Alt.battle?.binding?.breakdown.relicAffixBonusPct).toBe(14);
    const afterBond3Alt = step(twoFoeBond3, { type: 'attempt_pact', targetIndex: 1 }, CONTENT_PACK);
    const bond3AltEv = afterBond3Alt.lastEvents.find((e) => e.type === 'pact_resolved');
    if (bond3AltEv !== undefined && bond3AltEv.type === 'pact_resolved') {
      expect(vmBond3Alt.battle?.binding?.chancePct).toBe(
        Math.floor((bond3AltEv.chanceBp + 50) / 100),
      );
    }

    // Legacy mode (relicSynergyMode: false) => ZERO bond synergy bonus on [Tab] alt target!
    const legacyBond3 = enterFirstWildBattle(55_350, {
      startingRelicIds: bond3,
      relicSynergyMode: false,
    });
    const twoFoeLegacy: RunState =
      legacyBond3.battle!.enemies.length >= 2
        ? legacyBond3
        : {
            ...legacyBond3,
            battle: {
              ...legacyBond3.battle!,
              enemies: [
                legacyBond3.battle!.enemies[0]!,
                makeUnitFromContent('seal_stele', { uid: 'bond_alt_foe_legacy', row: 'back' }),
              ],
            },
          };
    const vmBond3LegacyAlt = projectRunStateToViewModel(twoFoeLegacy, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmBond3LegacyAlt.battle?.binding?.breakdown.relicAffixBonusPct).toBeUndefined();
  });
});

// =============================================================================
// Deliverable 2c: Combat damage / detonate / defense / echo / break forecasts
// =============================================================================

describe('[R55-A | R37-3 P1] Combat forecast parity under relicSynergyMode (offense, detonate, defense, echo, break)', () => {
  it('folds corrode 3pc detonateOffenseBp (+1500) & offenseBp (+400) into skill impact preview matching exact sim damage', () => {
    // Pick 3 corrode relics with NO direct add_damage_bp on_hit trigger so damage bonus is purely from corrode 3pc synergy
    const corrode3 = pickCleanSynergyRelicIds(
      'corrode',
      3,
      (def) =>
        !collectRelicTriggers(def).some(
          (t) => t.hook === 'on_hit' && t.op.op === 'add_damage_bp',
        ),
    );
    const syn = evaluateRelicSynergiesReadOnly(toActiveRelics(corrode3), CONTENT_PACK).bonuses;
    expect(syn.detonateOffenseBp).toBe(1500);
    expect(syn.offenseBp).toBe(400);

    const base = enterFirstWildBattle(55_400, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      startingRelicIds: corrode3,
      relicSynergyMode: true,
    });
    const buildCorrodeState = (relicSynergyMode: boolean): RunState => {
      const caster = makeUnitFromContent('corrode_moss', {
        uid: 'corrode_caster',
        hp: 80,
        maxHp: 80,
        atk: 15,
        spd: 99,
        charge: 4,
        skillIds: ['corrode_spore', 'corrode_bloom'],
        statuses: [],
      });
      const foe = makeUnitFromContent('seal_stele', {
        uid: 'corrode_foe',
        hp: 250,
        maxHp: 250,
        shield: 0,
        def: 6,
        spd: 1,
        statuses: [{ id: 'corrode', stacks: 3, duration: 3 }],
      });
      return {
        ...base,
        relicSynergyMode,
        relics: toActiveRelics(corrode3),
        party: { ...base.party, activeIndex: 0, members: [caster] },
        battle: {
          ...base.battle!,
          enemies: [foe],
          pactTargetUid: foe.uid,
          skillCooldowns: {},
          triggeredOnceKeys: [],
          awaitingAction: 'player',
        },
      };
    };

    const sOn = buildCorrodeState(true);
    const sOff = buildCorrodeState(false);

    const vmOn = projectRunStateToViewModel(sOn, { content: CONTENT_PACK });
    const vmOff = projectRunStateToViewModel(sOff, { content: CONTENT_PACK });

    // Direct skill (corrode_spore) matches sim with offenseBp +400
    const directPreviewOn = extractFirstDamageFromPreview(
      vmOn.battle!.activeSkills![0]!.impactPreview?.effectSummary,
    );
    const directPreviewOff = extractFirstDamageFromPreview(
      vmOff.battle!.activeSkills![0]!.impactPreview?.effectSummary,
    );
    const simDirectOn = step(sOn, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK)
      .lastEvents.filter((e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> => e.type === 'attack_resolved' && e.targetUid === 'corrode_foe')
      .reduce((sum, e) => sum + e.damage + e.blockedByShield, 0);
    const simDirectOff = step(sOff, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK)
      .lastEvents.filter((e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> => e.type === 'attack_resolved' && e.targetUid === 'corrode_foe')
      .reduce((sum, e) => sum + e.damage + e.blockedByShield, 0);
    expect(simDirectOn).toBeGreaterThan(simDirectOff);
    expect(directPreviewOn).toBe(simDirectOn);
    expect(directPreviewOff).toBe(simDirectOff);

    // Detonate skill (corrode_bloom) matches sim with detonateOffenseBp +1500
    const detPreviewOn = extractFirstDamageFromPreview(
      vmOn.battle!.activeSkills![1]!.impactPreview?.effectSummary,
    );
    const detPreviewOff = extractFirstDamageFromPreview(
      vmOff.battle!.activeSkills![1]!.impactPreview?.effectSummary,
    );
    const simDetOn = step(sOn, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK)
      .lastEvents.filter((e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> => e.type === 'attack_resolved' && e.targetUid === 'corrode_foe')
      .reduce((sum, e) => sum + e.damage + e.blockedByShield, 0);
    const simDetOff = step(sOff, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK)
      .lastEvents.filter((e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> => e.type === 'attack_resolved' && e.targetUid === 'corrode_foe')
      .reduce((sum, e) => sum + e.damage + e.blockedByShield, 0);
    expect(detPreviewOn).toBeGreaterThan(detPreviewOff);
    expect(detPreviewOn).toBe(simDetOn);
    expect(detPreviewOff).toBe(simDetOff);
  });

  it('folds seal 3pc defenseBp (-1000 bp) into switchForecast incoming damage & EoT pending_echo warning matching exact sim damage', () => {
    const seal3 = pickCleanSynergyRelicIds(
      'seal',
      3,
      (def) =>
        !collectRelicTriggers(def).some(
          (t) => t.hook === 'on_damaged' && t.op.op === 'reduce_damage_taken_bp',
        ),
    );
    expect(evaluateRelicSynergiesReadOnly(toActiveRelics(seal3), CONTENT_PACK).bonuses.defenseBp).toBe(-1000);

    const base = enterFirstWildBattle(55_450, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      startingRelicIds: seal3,
      relicSynergyMode: true,
    });
    const buildSealState = (relicSynergyMode: boolean): RunState => {
      const frontAlly = makeUnitFromContent('echo_eave', {
        uid: 'ally_front',
        row: 'front',
        hp: 100,
        maxHp: 100,
        shield: 50,
        def: 5,
        spd: 12,
        skillIds: ['seal_bulwark'],
        statuses: [],
      });
      const benchAlly = makeUnitFromContent('seal_stele', {
        uid: 'ally_bench',
        row: 'back',
        hp: 100,
        maxHp: 100,
        shield: 0,
        def: 5,
        spd: 10,
        skillIds: ['basic_strike'],
        statuses: [],
      });
      const foe = makeUnitFromContent('ember_hearth', {
        uid: 'foe_striker',
        row: 'front',
        hp: 120,
        maxHp: 120,
        shield: 0,
        atk: 24,
        def: 6,
        spd: 8,
        charge: 0,
        skillIds: ['ember_kindle'],
        statuses: [],
      });
      // Advance 1 neutral turn (frontAlly shields itself) so sim generates genuine enemyIntents with exact defenseBp!
      const preState: RunState = {
        ...base,
        relicSynergyMode,
        relics: toActiveRelics(seal3),
        party: { ...base.party, activeIndex: 0, members: [frontAlly, benchAlly] },
        battle: {
          ...base.battle!,
          enemies: [foe],
          enemyIntents: [
            {
              actorUid: foe.uid,
              skillId: 'ember_kindle',
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 20,
            },
          ],
          pactTargetUid: foe.uid,
          skillCooldowns: {},
          triggeredOnceKeys: [],
          awaitingAction: 'player',
        },
      };
      const afterSetup = step(preState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      // Reset clean HP/shield/statuses and attach pending_echo=20 onto foe while keeping sim's real enemyIntents!
      return {
        ...afterSetup,
        party: {
          ...afterSetup.party,
          activeIndex: 0,
          members: [
            { ...frontAlly, shield: 0 },
            { ...benchAlly, hp: 100, shield: 0 },
          ],
        },
        battle: {
          ...afterSetup.battle!,
          enemies: [
            {
              ...afterSetup.battle!.enemies[0]!,
              hp: 120,
              shield: 0,
              statuses: [
                ...afterSetup.battle!.enemies[0]!.statuses,
                { id: 'pending_echo', stacks: 20, duration: 0 },
              ],
            },
          ],
        },
      };
    };

    const sOn = buildSealState(true);
    const sOff = buildSealState(false);

    // EoT warning: enemy pending_echo = 20 -> with seal 3pc (-1000 bp => 9000 bp) => 18; without => 20!
    const vmOn = projectRunStateToViewModel(sOn, { content: CONTENT_PACK });
    const vmOff = projectRunStateToViewModel(sOff, { content: CONTENT_PACK });
    expect(vmOn.party[0]!.eotWarning?.echoDamage).toBe(18);
    expect(vmOff.party[0]!.eotWarning?.echoDamage).toBe(20);

    // Switch forecast incoming damage must match actual sim damage on switch!
    const benchOnForecast = vmOn.party[1]!.switchForecast!;
    const benchOffForecast = vmOff.party[1]!.switchForecast!;
    expect(benchOnForecast.estimatedIncomingDamage).toBeLessThan(benchOffForecast.estimatedIncomingDamage);

    const afterSwitchOn = step(sOn, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualLossOn = 100 - afterSwitchOn.party.members[1]!.hp;
    const afterSwitchOff = step(sOff, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualLossOff = 100 - afterSwitchOff.party.members[1]!.hp;
    expect(benchOnForecast.estimatedNetDamage).toBe(actualLossOn);
    expect(benchOffForecast.estimatedNetDamage).toBe(actualLossOff);

    // Live source cache invalidation when relicSynergyMode toggles on the SAME battle & relics references
    let liveState: RunState = { ...sOn, relicSynergyMode: false };
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    const snapOffSameRef = source.getSnapshot();
    expect(snapOffSameRef.party[1]!.switchForecast!.estimatedNetDamage).toBeGreaterThan(actualLossOn);
    liveState = sOn;
    const snapOnSameRef = source.getSnapshot();
    expect(snapOnSameRef.party[1]!.switchForecast!.estimatedNetDamage).toBe(actualLossOn);
  });

  it('folds breaker 2pc/3pc breakWeaknessEnemyStacks (+1 / +2) into shield-break skill impact preview matching sim', () => {
    const breaker3 = pickCleanSynergyRelicIds(
      'breaker',
      3,
      (def) => !collectRelicTriggers(def).some((t) => t.hook === 'on_break'),
    );
    const breaker2 = breaker3.slice(0, 2);
    expect(evaluateRelicSynergiesReadOnly(toActiveRelics(breaker2), CONTENT_PACK).bonuses.breakWeaknessEnemyStacks).toBe(1);
    expect(evaluateRelicSynergiesReadOnly(toActiveRelics(breaker3), CONTENT_PACK).bonuses.breakWeaknessEnemyStacks).toBe(2);

    const base = enterFirstWildBattle(55_500, {
      starterParty: [{ speciesId: 'seal_stele' }],
      startingRelicIds: breaker3,
      relicSynergyMode: true,
    });
    const buildBreakState = (relicIds: readonly string[], relicSynergyMode: boolean): RunState => {
      const actor = makeUnitFromContent('seal_stele', {
        uid: 'breaker_ally',
        hp: 90,
        maxHp: 90,
        atk: 20,
        spd: 99,
        charge: 4,
        skillIds: ['basic_strike'],
        statuses: [],
      });
      const foe = makeUnitFromContent('echo_eave', {
        uid: 'shielded_foe',
        hp: 150,
        maxHp: 150,
        shield: 5,
        def: 5,
        spd: 1,
        weakness: 0,
        statuses: [],
      });
      return {
        ...base,
        relicSynergyMode,
        relics: toActiveRelics(relicIds),
        party: { ...base.party, activeIndex: 0, members: [actor] },
        battle: {
          ...base.battle!,
          enemies: [foe],
          pactTargetUid: foe.uid,
          skillCooldowns: {},
          triggeredOnceKeys: [],
          awaitingAction: 'player',
        },
      };
    };

    // Breaker 2pc: breaking 5-shield enemy applies +1 weakness in preview AND sim
    const s2 = buildBreakState(breaker2, true);
    const vm2 = projectRunStateToViewModel(s2, { content: CONTENT_PACK });
    expect(vm2.battle!.activeSkills![0]!.impactPreview?.effectSummary).toContain('+1 虚弱');
    const after2 = step(s2, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(after2.battle!.enemies[0]!.weakness).toBe(1);

    // Breaker 3pc: breaking 5-shield enemy applies +2 weakness in preview AND sim
    const s3 = buildBreakState(breaker3, true);
    const vm3 = projectRunStateToViewModel(s3, { content: CONTENT_PACK });
    expect(vm3.battle!.activeSkills![0]!.impactPreview?.effectSummary).toContain('+2 虚弱');
    const after3 = step(s3, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(after3.battle!.enemies[0]!.weakness).toBe(2);

    // Legacy mode (relicSynergyMode: false): ZERO extra break weakness
    const sOff = buildBreakState(breaker3, false);
    const vmOff = projectRunStateToViewModel(sOff, { content: CONTENT_PACK });
    expect(vmOff.battle!.activeSkills![0]!.impactPreview?.effectSummary).not.toContain('虚弱');
    const afterOff = step(sOff, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterOff.battle!.enemies[0]!.weakness).toBe(0);
  });

  it('folds echo 3pc echoDamageBp (+1500) & echoRatioDeltaBp (+1500) into switch-out pending_echo forecast & pactSetupHint lethality', () => {
    const echo3 = pickCleanSynergyRelicIds(
      'echo',
      3,
      (def) =>
        !collectRelicTriggers(def).some(
          (t) =>
            (t.hook === 'on_turn_end' && t.op.op === 'add_damage_bp') ||
            t.op.op === 'modify_echo_ratio_bp',
        ),
    );
    const syn = evaluateRelicSynergiesReadOnly(toActiveRelics(echo3), CONTENT_PACK).bonuses;
    expect(syn.echoDamageBp).toBe(1500);
    expect(syn.echoRatioDeltaBp).toBe(1500);

    // Set enemy HP = 22, active ally has pending_echo = 20:
    // - Without echo 3pc: switch-out echo deals 20 (enemy survives with 2 HP -> still strikes entering bench unit!)
    // - With echo 3pc (+1500 bp => 11500 bp): switch-out echo deals Math.floor((20 * 11500 + 5000)/10000) = 23 -> KILLS enemy on switch-out -> 0 incoming damage!
    const base = enterFirstWildBattle(55_550, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      startingRelicIds: echo3,
      relicSynergyMode: true,
    });
    const buildEchoSwitchState = (relicSynergyMode: boolean): RunState => {
      const frontAlly = makeUnitFromContent('echo_eave', {
        uid: 'echo_front',
        row: 'front',
        hp: 90,
        maxHp: 90,
        spd: 12,
        statuses: [{ id: 'pending_echo', stacks: 20, duration: 0 }],
      });
      const benchAlly = makeUnitFromContent('seal_stele', {
        uid: 'echo_bench',
        row: 'back',
        hp: 90,
        maxHp: 90,
        shield: 0,
        spd: 10,
        skillIds: ['basic_strike'],
        statuses: [],
      });
      const foe = makeUnitFromContent('ember_hearth', {
        uid: 'echo_foe',
        row: 'front',
        hp: 22,
        maxHp: 80,
        shield: 0,
        atk: 24,
        def: 6,
        spd: 8,
        skillIds: ['basic_strike'],
        statuses: [],
      });
      return {
        ...base,
        relicSynergyMode,
        relics: toActiveRelics(echo3),
        party: { ...base.party, activeIndex: 0, members: [frontAlly, benchAlly] },
        battle: {
          ...base.battle!,
          enemies: [foe],
          enemyIntents: [
            {
              actorUid: foe.uid,
              skillId: 'basic_strike',
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 20,
            },
          ],
          pactTargetUid: foe.uid,
          skillCooldowns: {},
          triggeredOnceKeys: [],
          awaitingAction: 'player',
        },
      };
    };

    const sOn = buildEchoSwitchState(true);
    const sOff = buildEchoSwitchState(false);

    const vmOn = projectRunStateToViewModel(sOn, { content: CONTENT_PACK });
    const vmOff = projectRunStateToViewModel(sOff, { content: CONTENT_PACK });

    // With echo 3pc, switch-out echo KOs the 22-HP foe -> 0 incoming damage!
    expect(vmOn.party[1]!.switchForecast!.estimatedIncomingDamage).toBe(0);
    // Without echo 3pc, switch-out echo only deals 20 -> foe survives and attacks entering bench ally!
    expect(vmOff.party[1]!.switchForecast!.estimatedIncomingDamage).toBeGreaterThan(0);

    // Confirm sim matches both outcomes!
    const afterOn = step(sOn, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterOn.phase).toBe('explore'); // battle won by switch-out echo!
    const afterOff = step(sOff, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterOff.phase).toBe('battle');
    expect(afterOff.party.members[1]!.hp).toBeLessThan(90);

    // Also verify echoRatioDeltaBp (+1500) + echoDamageBp (+1500) inside pactSetupHint cast-turn EOT simulation!
    // Use echo_bell (2 hits * power 8, echoRatioBp 4000) + breaker/weakness via shield break so skill applies weakness
    // on a low-HP foe where direct hit + base 40% echo leaves foe alive, while 55% echo * 1.15x echoDamage KOs foe at EOT!
    const breakerEchoRelics = echo3;
    // Use an unbound wild species ('corrode_moss', NOT in starterParty) so pactSetupHint evaluates it!
    const foeSkillTest = makeUnitFromContent('corrode_moss', {
      uid: 'echo_ratio_foe',
      row: 'front',
      hp: 30,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 1,
      weakness: 0,
      hostility: 20,
      skillIds: ['basic_strike'],
      statuses: [],
    });
    const echoCaster = makeUnitFromContent('echo_eave', {
      uid: 'echo_ratio_caster',
      row: 'front',
      hp: 90,
      maxHp: 90,
      atk: 14,
      spd: 99,
      charge: 4,
      // echo_toll: 2 hits power 6, echoRatio 0.30, AND let's use a custom skill copy or probe?
      // Better: give echoCaster a skill from CONTENT_PACK with BOTH echoRatioBp AND weakness or use echo_bell + on_break?
      // Check: echo_ripple or echo_bell with shield=1 and relic_fracture_mirror? No — keep it pure with echo_eave's echo_lullaby?
      // Even cleaner: use a synthetic ContentPack extending CONTENT_PACK with a single test skill (damage + echoRatioBp + apply_status weakness)
      // OR check echo_knell_ring / echo_bell directly! Let's check exact damage of echo_bell with synthetic skill:
      skillIds: ['test_echo_weak_skill'],
      statuses: [],
    });
    const testEchoWeakSkill = {
      id: 'test_echo_weak_skill',
      name: '余音压弱',
      description: '单段攻击并留存余响，同时附加虚弱。',
      element: 'metal' as const,
      clan: 'echo' as const,
      target: 'enemy_active' as const,
      trigger: 'active' as const,
      effect: 'damage' as const,
      power: 100,
      cost: { type: 'none' as const, amount: 0 },
      cooldown: 0,
      effects: [
        { kind: 'damage' as const, power: 16, hits: 1, echoRatioBp: 4000 },
        { kind: 'apply_status' as const, statusId: 'weakness', stacks: 1, duration: 0, target: 'target' as const },
      ],
    };
    const packWithEchoWeak = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, testEchoWeakSkill],
    };
    // Measure exact direct damage + echo with relicSynergyMode false vs true in sim first!
    const makeEchoHintState = (relicSynergyMode: boolean, foeHp: number): RunState => {
      const f = { ...foeSkillTest, hp: foeHp };
      return {
        ...base,
        relicSynergyMode,
        relics: toActiveRelics(breakerEchoRelics),
        floorHostility: 30,
        party: { ...base.party, activeIndex: 0, members: [echoCaster] },
        battle: {
          ...base.battle!,
          enemies: [f],
          pactTargetUid: f.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 50,
            chanceBp: 1500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 2500 },
            bondCondition: null,
            conditionMet: true,
          },
          skillCooldowns: {},
          triggeredOnceKeys: [],
          awaitingAction: 'player',
        },
      };
    };
    // Step sim on a high-HP dummy to measure exact HP lost (direct + EOT echo) under Off vs On
    const probeOff = step(makeEchoHintState(false, 200), { type: 'use_skill', skillIndex: 0 }, packWithEchoWeak);
    const probeOn = step(makeEchoHintState(true, 200), { type: 'use_skill', skillIndex: 0 }, packWithEchoWeak);
    const lossOff = 200 - probeOff.battle!.enemies[0]!.hp;
    const lossOn = 200 - probeOn.battle!.enemies[0]!.hp;
    expect(lossOn).toBeGreaterThan(lossOff);

    // Choose threshold foeHp = lossOn (so Off leaves foe alive at lossOn - lossOff > 0, On kills foe at EOT!)
    const thresholdStateOff = makeEchoHintState(false, lossOn);
    const thresholdStateOn = makeEchoHintState(true, lossOn);
    // Confirm sim lethality matches!
    expect(step(thresholdStateOff, { type: 'use_skill', skillIndex: 0 }, packWithEchoWeak).phase).toBe('battle');
    expect(step(thresholdStateOn, { type: 'use_skill', skillIndex: 0 }, packWithEchoWeak).phase).toBe('explore');

    // Now verify pactSetupHint recommends the skill when Off, and suppresses it (lethal EOT echo!) when On!
    const vmHintOff = projectRunStateToViewModel(thresholdStateOff, { content: packWithEchoWeak });
    const vmHintOn = projectRunStateToViewModel(thresholdStateOn, { content: packWithEchoWeak });
    expect(vmHintOff.battle?.binding?.pactSetupHint).toContain('余音压弱');
    expect(vmHintOn.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('folds seal 3pc defenseBp (-1000 bp) into BossStageHudView charged ultimate estimatedPower', () => {
    const seal3 = pickCleanSynergyRelicIds(
      'seal',
      3,
      (def) =>
        !collectRelicTriggers(def).some(
          (t) => t.hook === 'on_damaged' && t.op.op === 'reduce_damage_taken_bp',
        ),
    );
    const base = enterFirstWildBattle(55_580, {
      starterParty: [{ speciesId: 'seal_stele' }],
      startingRelicIds: seal3,
      relicSynergyMode: true,
    });
    const buildBossChargeState = (relicSynergyMode: boolean): RunState => {
      const ally = makeUnitFromContent('seal_stele', {
        uid: 'boss_ally',
        row: 'front',
        hp: 120,
        maxHp: 120,
        def: 6,
      });
      const boss = makeUnitFromContent('seal_stele', {
        uid: 'boss_foe',
        row: 'front',
        hp: 300,
        maxHp: 300,
        atk: 20,
        def: 8,
        powerScaleBp: 10000,
      });
      return {
        ...base,
        relicSynergyMode,
        relics: toActiveRelics(seal3),
        party: { ...base.party, activeIndex: 0, members: [ally] },
        battle: {
          ...base.battle!,
          isBoss: true,
          enemies: [boss],
          enemyIntents: [],
          bossState: {
            bossUid: boss.uid,
            archetypeId: 'f3_abyss',
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: {
              ultimateId: 'boss_ult_abyss',
              element: 'water',
              targetRow: 'front',
              remainingTurns: 1,
              totalTurns: 2,
              interruptKinds: ['shield_break'],
              basePower: 48,
              pierceShield: false,
              backlashDamageBp: 1000,
              backlashWeakness: 1,
              backlashVulnerable: 1,
            },
          },
        },
      };
    };

    const vmOff = projectRunStateToViewModel(buildBossChargeState(false), { content: CONTENT_PACK });
    const vmOn = projectRunStateToViewModel(buildBossChargeState(true), { content: CONTENT_PACK });
    const powerOff = vmOff.battle!.bossStage!.charge!.estimatedPower!;
    const powerOn = vmOn.battle!.bossStage!.charge!.estimatedPower!;
    expect(powerOff).toBeGreaterThan(0);
    expect(powerOn).toBeLessThan(powerOff);
  });
});

// =============================================================================
// Deliverable 3: R54 Auditor P2 #1 — Floor-scaled iron_gauntlet front-shield copy
// =============================================================================

describe('[R55-A | R54 P2 #1] Accurate floor-scaled iron_gauntlet front-shield copy', () => {
  it('projects exact floor-scaled front extra shield (4 + min(6, max(0, floor - 1))) across floors 1..10 without forbidden terms', () => {
    const { state, trial } = findSeedWithEliteTrial({ kind: 'iron_gauntlet', startSeed: 55_600 });
    const offeredF1 = stepOntoTile(state, trial.pos);

    const expectedByFloor: readonly { readonly floor: number; readonly frontShield: number }[] = [
      { floor: 1, frontShield: 4 },
      { floor: 2, frontShield: 5 },
      { floor: 3, frontShield: 6 },
      { floor: 5, frontShield: 8 },
      { floor: 7, frontShield: 10 },
      { floor: 10, frontShield: 10 },
    ];

    for (const { floor, frontShield } of expectedByFloor) {
      const floorOffered: RunState = {
        ...offeredF1,
        floor,
      };
      const vm = projectRunStateToViewModel(floorOffered, { content: CONTENT_PACK });
      const offer = vm.eliteTrialOffer!;
      expect(offer).toBeDefined();
      expect(offer.kind).toBe('iron_gauntlet');
      expect(offer.floor).toBe(floor);
      expect(offer.modifierHeadline).toContain('+6');
      expect(offer.modifierDetail).toContain(`+${frontShield}`);
      expect(findForbiddenTerm(offer.modifierHeadline)).toBeNull();
      expect(findForbiddenTerm(offer.modifierDetail)).toBeNull();

      // Verify exact parity with actual sim battle launch on this floor (using content-less fallback so startingShield=0 & no on_enter shield passive):
      // Front enemy gets exact frontShield + 6 (iron_gauntlet), back enemy gets exact 6 (iron_gauntlet)
      const launchedFallback = step(floorOffered, { type: 'choose_elite_trial', choice: 'accept' });
      expect(launchedFallback.phase).toBe('battle');
      expect(launchedFallback.battle!.enemies[0]!.shield).toBe(frontShield + 6);
      expect(launchedFallback.battle!.enemies[1]!.shield).toBe(6);
    }
  });
});

// =============================================================================
// Guardrail Self-Checks
// =============================================================================

describe('[R55-A] Architectural guardrails in src/ui/liveAdapter.ts', () => {
  it('has zero deep sim imports, zero Math.random(), and preserves zero-Map/Set projectDungeon slice', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);
    expect(src).not.toContain('Math.random(');
    const start = src.indexOf('function projectDungeon(');
    const end = src.indexOf('function projectRelics(', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const slice = src.slice(start, end);
    expect(slice).not.toContain('new Map<string');
    expect(slice).not.toContain('new Set<string');
  });
});
