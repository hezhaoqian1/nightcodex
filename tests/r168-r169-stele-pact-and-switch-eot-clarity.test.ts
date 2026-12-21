import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  computePactFactors,
  getEliteTrialPactBonusBp,
} from '../src/sim/battle/combat';
import { computeRelicCombatProfile } from '../src/sim/battle/relics';
import {
  STELE_BRAZIER_DURATION_TURNS,
  STELE_BRAZIER_LIGHT_RADIUS,
  applySteleBrazierVisibility,
  type Direction,
  type Point,
} from '../src/sim/dungeon';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RelicDef,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const CARDINAL_DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: literal U+2605 star`).not.toContain('\u2605');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked Infinity`).not.toContain('Infinity');
}

function createThemedRun(seed: number): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    trapMode: true,
    relicSynergyMode: true,
    battleRewardMode: true,
    dedupeFloorEncounters: true,
  });
}

function descendToFloor2(initial: RunState): RunState {
  let state = initial;
  while (state.floor < 2) {
    const staged: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    state = step(staged, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function findAdjacentApproach(
  state: RunState,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const { width, height, tiles } = state.dungeon;
  for (const d of CARDINAL_DIRS) {
    const fx = target.x - d.dx;
    const fy = target.y - d.dy;
    if (fx < 0 || fy < 0 || fx >= width || fy >= height) continue;
    if (tiles[fy * width + fx] === 'wall') continue;
    return { from: { x: fx, y: fy }, dir: d.dir };
  }
  throw new Error(`No walkable adjacent tile for (${target.x}, ${target.y})`);
}

function enterFirstBattle(seed: number): RunState {
  const run = createThemedRun(seed);
  const enc = run.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  if (!enc) {
    throw new Error('Expected at least one unresolved non-boss encounter');
  }
  const approach = findAdjacentApproach(run, enc.pos);
  const staged: RunState = {
    ...run,
    dungeon: {
      ...run.dungeon,
      playerPos: approach.from,
      encounters: run.dungeon.encounters.map((e) =>
        e.id === enc.id ? e : { ...e, resolved: true },
      ),
    },
  };
  const entered = step(staged, { type: 'move', dir: approach.dir }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error('Expected battle phase after stepping onto encounter');
  }
  return entered;
}

function withSyncedPactFactors(
  state: RunState,
  content: ContentPack = CONTENT_PACK,
  extraExternalBonusBp = 0,
): RunState {
  const battle = state.battle!;
  const target = battle.enemies.find((e) => e.hp > 0) ?? battle.enemies[0] ?? null;
  const profile = computeRelicCombatProfile(
    state.relics,
    state.party,
    content,
    state.relicSynergyMode,
  );
  const totalBonusBp =
    profile.pactBonusBp + getEliteTrialPactBonusBp(battle) + extraExternalBonusBp;
  const factors = computePactFactors(
    target,
    state.party,
    state.floorHostility,
    battle.isBoss,
    battle.enemyShieldBroken,
    battle.enemies.filter((e) => e.hp > 0).length,
    content,
    battle.enemyAdvantageHits,
    totalBonusBp,
    battle.brokenEnemyUids,
    battle.enemyAdvantageHitsByUid,
  );
  return {
    ...state,
    battle: {
      ...battle,
      pactTargetUid: target?.uid ?? null,
      pactFactors: factors,
    },
  };
}

function makeLiveIntentBattle(
  base: RunState,
  params: {
    readonly activeIndex: number;
    readonly members: readonly CreatureInstance[];
    readonly enemies: readonly CreatureInstance[];
    readonly content?: ContentPack;
  },
): RunState {
  const pack = params.content ?? CONTENT_PACK;
  const staged: RunState = {
    ...base,
    relics: [],
    party: {
      ...base.party,
      activeIndex: params.activeIndex,
      members: [...params.members],
    },
    battle: {
      ...base.battle!,
      enemies: [...params.enemies],
      enemyIntents: params.enemies
        .filter((e) => e.hp > 0)
        .map((e) => ({
          actorUid: e.uid,
          skillId: e.skillIds[0] ?? 'seal_bulwark',
          targetSide: 'player' as const,
          targetRow: 'front' as const,
          estimatedDamage: 0,
        })),
      skillCooldowns: {},
      triggeredOnceKeys: [],
      bossState: undefined,
    },
  };
  return withSyncedPactFactors(staged, pack);
}

describe('[R168-Play-1] 2F stele_mist lit brazier chipLabel & illumination clarity', () => {
  it('shows lamp illumination radius & remaining steps when lit at standard vision 5, while preserving unlit & spent chip labels', () => {
    const f2 = descendToFloor2(createThemedRun(20261681));
    expect(f2.floorTheme?.ruleId).toBe('stele_mist');
    const braziers = f2.floorTheme?.steleBraziers ?? [];
    expect(braziers.length).toBeGreaterThan(0);

    // 1. Unlit: preserve exact `碑雾·视野5·灯N` (audit-r11 compatibility)
    const vmUnlit = projectRunStateToViewModel(f2, { content: CONTENT_PACK });
    expect(vmUnlit.dungeon.floorTheme?.chipLabel).toBe(`碑雾·视野5·灯${braziers.length}`);
    assertCleanPlayerCopy(vmUnlit.dungeon.floorTheme?.chipLabel, 'stele_mist unlit chipLabel');
    assertCleanPlayerCopy(vmUnlit.dungeon.floorTheme?.detail, 'stele_mist unlit detail');

    // 2. Step onto first unlit brazier -> lit for 6 steps with radius 6
    const b0 = braziers[0]!;
    expect(b0.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
    expect(STELE_BRAZIER_LIGHT_RADIUS).toBe(6);
    expect(STELE_BRAZIER_DURATION_TURNS).toBe(6);

    const approach = findAdjacentApproach(f2, b0.pos);
    const staged: RunState = {
      ...f2,
      dungeon: {
        ...f2.dungeon,
        playerPos: approach.from,
        encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const litState = step(staged, { type: 'move', dir: approach.dir }, CONTENT_PACK);
    const vmLit = projectRunStateToViewModel(litState, { content: CONTENT_PACK });
    expect(vmLit.dungeon.floorTheme?.chipLabel).toBe('碑雾·灯照6·余6步');
    expect(vmLit.dungeon.floorTheme?.detail).toContain('照亮 6 格');
    expect(vmLit.dungeon.floorTheme?.detail).toContain('余 6 步');
    assertCleanPlayerCopy(vmLit.dungeon.floorTheme?.chipLabel, 'stele_mist lit chipLabel');
    assertCleanPlayerCopy(vmLit.dungeon.floorTheme?.detail, 'stele_mist lit detail');

    // 3. Advance 2 turns via real step('wait') -> remaining steps decrement cleanly
    let cur = litState;
    for (let i = 0; i < 2; i += 1) {
      cur = step(cur, { type: 'wait' }, CONTENT_PACK);
    }
    const vmTicked = projectRunStateToViewModel(cur, { content: CONTENT_PACK });
    expect(vmTicked.dungeon.floorTheme?.chipLabel).toBe('碑雾·灯照6·余4步');

    // 4. All braziers spent -> preserve exact `碑雾·视野5·灯尽`
    const allSpentState: RunState = {
      ...litState,
      floorTheme: {
        ...litState.floorTheme!,
        steleBraziers: braziers.map((b) => ({ ...b, state: 'spent' as const, turnsRemaining: 0 })),
      },
    };
    const vmSpent = projectRunStateToViewModel(allSpentState, { content: CONTENT_PACK });
    expect(vmSpent.dungeon.floorTheme?.chipLabel).toBe('碑雾·视野5·灯尽');
    assertCleanPlayerCopy(vmSpent.dungeon.floorTheme?.chipLabel, 'stele_mist spent chipLabel');
  });

  it('includes both boosted player vision (> 5) and effective sim lamp illumination radius when vision relics are active, and stays concise at vision <= 5', () => {
    const f2 = descendToFloor2(createThemedRun(20261682));
    const braziers = f2.floorTheme!.steleBraziers!;
    const litBraziers = braziers.map((b, idx) =>
      idx === 0 ? { ...b, state: 'lit' as const, turnsRemaining: 5 } : b,
    );

    // Vision boosted to 7 via vision relic / altar: sim boosts brazier effective radius to max(6, 7+1) = 8
    const boostedDungeon = applySteleBrazierVisibility(
      { ...f2.dungeon, visionRadius: 7 },
      litBraziers,
    );
    const boostedLitState: RunState = {
      ...f2,
      dungeon: boostedDungeon,
      floorTheme: { ...f2.floorTheme!, steleBraziers: litBraziers },
    };
    const vmBoostedLit = projectRunStateToViewModel(boostedLitState, { content: CONTENT_PACK });
    expect(vmBoostedLit.dungeon.floorTheme?.chipLabel).toBe('碑雾·视野7·灯照8·余5步');
    expect(vmBoostedLit.dungeon.floorTheme?.detail).toContain('照亮 8 格');
    assertCleanPlayerCopy(vmBoostedLit.dungeon.floorTheme?.chipLabel, 'stele_mist boosted lit chip');

    // Vision boosted to 7 with unlit braziers still preserves `碑雾·视野7·灯N`
    const boostedUnlitState: RunState = {
      ...f2,
      dungeon: { ...f2.dungeon, visionRadius: 7 },
    };
    const vmBoostedUnlit = projectRunStateToViewModel(boostedUnlitState, { content: CONTENT_PACK });
    expect(vmBoostedUnlit.dungeon.floorTheme?.chipLabel).toBe(`碑雾·视野7·灯${braziers.length}`);

    // Reduced vision (4 <= 5) with lit brazier: concise lamp illumination chip `碑雾·灯照6·余5步`
    const reducedLitState: RunState = {
      ...f2,
      dungeon: { ...f2.dungeon, visionRadius: 4 },
      floorTheme: { ...f2.floorTheme!, steleBraziers: litBraziers },
    };
    const vmReducedLit = projectRunStateToViewModel(reducedLitState, { content: CONTENT_PACK });
    expect(vmReducedLit.dungeon.floorTheme?.chipLabel).toBe('碑雾·灯照6·余5步');
    expect(vmReducedLit.dungeon.floorTheme?.detail).toContain('当前生效 4 格');
    expect(vmReducedLit.dungeon.floorTheme?.detail).toContain('照亮 6 格');
  });
});

describe('[R169-Play-2] Pact bonus breakdown parity, clamp notes, and zero unexplained residual gap', () => {
  const baseBattle = enterFirstBattle(20261691);

  const baseRelicTemplate = CONTENT_PACK.relics[0]!;
  const POS_PACT_RELIC_A: RelicDef = {
    ...baseRelicTemplate,
    id: 'r169_pos_pact_30a',
    name: '赤契玉珏',
    rarity: 'rare',
    description: '结契修正 +30%。',
    synergyTags: [],
    effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 3000 } }],
    downside: undefined,
  };
  const POS_PACT_RELIC_B: RelicDef = {
    ...baseRelicTemplate,
    id: 'r169_pos_pact_30b',
    name: '青契玉珏',
    rarity: 'rare',
    description: '结契修正 +30%。',
    synergyTags: [],
    effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 3000 } }],
    downside: undefined,
  };
  const NEG_PACT_RELIC_A: RelicDef = {
    ...baseRelicTemplate,
    id: 'r169_neg_pact_30a',
    name: '裂契寒灯',
    rarity: 'rare',
    description: '结契修正 -30%。',
    synergyTags: [],
    effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -3000 } }],
    downside: undefined,
  };
  const NEG_PACT_RELIC_B: RelicDef = {
    ...baseRelicTemplate,
    id: 'r169_neg_pact_30b',
    name: '断契残铃',
    rarity: 'rare',
    description: '结契修正 -30%。',
    synergyTags: [],
    effects: [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -3000 } }],
    downside: undefined,
  };
  const TEST_PACK: ContentPack = {
    ...CONTENT_PACK,
    relics: [
      ...CONTENT_PACK.relics,
      POS_PACT_RELIC_A,
      POS_PACT_RELIC_B,
      NEG_PACT_RELIC_A,
      NEG_PACT_RELIC_B,
    ],
  };

  it('reconciles all 4 real sources (elite trial + relics + synergy + active affix) with exact 100% sum parity and no spurious clamp/residual notes', () => {
    const emberWick = CONTENT_PACK.relics.find((r) => r.id === 'relic_ember_wick')!;
    const vermilionCord = CONTENT_PACK.relics.find((r) => r.id === 'relic_vermilion_cord')!;
    const cinnabarCasket = CONTENT_PACK.relics.find((r) => r.id === 'relic_cinnabar_casket')!;
    const activeUnit: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      speciesId: 'ember_candle',
      hp: 80,
      maxHp: 84,
      affixes: ['affix_seal_talisman'],
    };
    const stacked = withSyncedPactFactors(
      {
        ...baseBattle,
        relicSynergyMode: true,
        relics: [
          { id: emberWick.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: vermilionCord.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: cinnabarCasket.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        party: {
          ...baseBattle.party,
          activeIndex: 0,
          members: [activeUnit, baseBattle.party.members[1]!],
        },
        battle: {
          ...baseBattle.battle!,
          eliteTrialId: 'trial_r169_bond',
          eliteTrialRewardKind: 'high_bond_sigil',
        },
      },
      CONTENT_PACK,
    );

    const vm = projectRunStateToViewModel(stacked, { content: CONTENT_PACK });
    const bd = vm.battle?.binding?.breakdown;
    expect(bd).toBeDefined();
    // +15% trial - 24% wick + 18% cord + 21% casket + 7% bond(2) + 5% affix = +42%
    expect(bd?.relicAffixBonusPct).toBe(42);
    const details = bd?.relicAffixBonusDetails ?? [];
    expect(details).toEqual([
      '试炼法则·高契符印 +15%',
      `遗物「${emberWick.name}」-24%`,
      `遗物「${vermilionCord.name}」+18%`,
      `遗物「${cinnabarCasket.name}」+21%`,
      '共鸣「灵契」+7%',
      '词条「符骨」(烛烬兽出战)+5%',
    ]);
    const parsedSum = details.reduce((acc, line) => {
      const m = line.match(/([+-]\d+)%$/);
      return acc + (m ? Number(m[1]) : 0);
    }, 0);
    expect(parsedSum).toBe(bd?.relicAffixBonusPct);
    for (const line of details) {
      assertCleanPlayerCopy(line, 'stacked pact bonus detail');
    }
  });

  it('appends concise clamp notes when raw sum exceeds +/-5000 bp clamp (positive cap, negative floor, profile cap + elite trial, and non-default Tab target)', () => {
    const cleanParty = {
      ...baseBattle.party,
      activeIndex: 0,
      members: baseBattle.party.members.map((m) => ({ ...m, affixes: [] })),
    };

    // 1. Positive clamp: +30% + +30% = +60% -> clamped to +50%
    const posClamped = withSyncedPactFactors(
      {
        ...baseBattle,
        relicSynergyMode: false,
        relics: [
          { id: POS_PACT_RELIC_A.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: POS_PACT_RELIC_B.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        party: cleanParty,
      },
      TEST_PACK,
    );
    const vmPos = projectRunStateToViewModel(posClamped, { content: TEST_PACK });
    expect(vmPos.battle?.binding?.breakdown.relicAffixBonusPct).toBe(50);
    expect(vmPos.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      '遗物「赤契玉珏」+30%',
      '遗物「青契玉珏」+30%',
      '上限钳制至 +50%',
    ]);

    // 2. Negative clamp: -30% + -30% = -60% -> clamped to -50%
    const negClamped = withSyncedPactFactors(
      {
        ...baseBattle,
        relicSynergyMode: false,
        relics: [
          { id: NEG_PACT_RELIC_A.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: NEG_PACT_RELIC_B.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        party: cleanParty,
      },
      TEST_PACK,
    );
    const vmNeg = projectRunStateToViewModel(negClamped, { content: TEST_PACK });
    expect(vmNeg.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-50);
    expect(vmNeg.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      '遗物「裂契寒灯」-30%',
      '遗物「断契残铃」-30%',
      '下限钳制至 -50%',
    ]);

    // 3. Profile clamped at -50% + elite trial +15% => net -35%
    const negProfilePlusTrial = withSyncedPactFactors(
      {
        ...negClamped,
        battle: {
          ...negClamped.battle!,
          eliteTrialId: 'trial_r169_floor_plus_sigil',
          eliteTrialRewardKind: 'high_bond_sigil',
        },
      },
      TEST_PACK,
    );
    const vmProfileTrial = projectRunStateToViewModel(negProfilePlusTrial, { content: TEST_PACK });
    expect(vmProfileTrial.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-35);
    expect(vmProfileTrial.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      '试炼法则·高契符印 +15%',
      '遗物「裂契寒灯」-30%',
      '遗物「断契残铃」-30%',
      '下限钳制至 -35%',
    ]);

    // 4. Non-default [Tab] target preserves exact clamp note as well
    const twoFoePosClamped: RunState = {
      ...posClamped,
      battle: {
        ...posClamped.battle!,
        enemies: [
          posClamped.battle!.enemies[0]!,
          { ...posClamped.battle!.enemies[0]!, uid: 'r169_alt_foe', row: 'back' },
        ],
      },
    };
    const vmAltTarget = projectRunStateToViewModel(twoFoePosClamped, {
      content: TEST_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmAltTarget.battle?.binding?.breakdown.relicAffixBonusPct).toBe(50);
    expect(vmAltTarget.battle?.binding?.breakdown.relicAffixBonusDetails).toContain('上限钳制至 +50%');

    for (const line of [
      ...(vmPos.battle?.binding?.breakdown.relicAffixBonusDetails ?? []),
      ...(vmNeg.battle?.binding?.breakdown.relicAffixBonusDetails ?? []),
      ...(vmProfileTrial.battle?.binding?.breakdown.relicAffixBonusDetails ?? []),
    ]) {
      assertCleanPlayerCopy(line, 'clamped pact detail');
    }
  });

  it('appends 其他契修 residual when breakdown.bonusBp includes an unexplained external/extraPactBonusBp delta (pure, partial, and clamped+residual)', () => {
    const cleanParty = {
      ...baseBattle.party,
      activeIndex: 0,
      members: baseBattle.party.members.map((m) => ({ ...m, affixes: [] })),
    };

    // 1. Pure unexplained external bonus (-1200 bp) with zero relics/affixes/trial
    const pureResidual = withSyncedPactFactors(
      {
        ...baseBattle,
        relics: [],
        party: cleanParty,
      },
      CONTENT_PACK,
      -1200,
    );
    const vmPure = projectRunStateToViewModel(pureResidual, { content: CONTENT_PACK });
    expect(vmPure.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-12);
    expect(vmPure.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual(['其他契修 -12%']);

    // 2. Partial residual: relic_ember_wick (-2400 bp) + external (+1000 bp) => net -14%
    const emberWick = CONTENT_PACK.relics.find((r) => r.id === 'relic_ember_wick')!;
    const partialResidual = withSyncedPactFactors(
      {
        ...baseBattle,
        relics: [{ id: emberWick.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
        party: cleanParty,
      },
      CONTENT_PACK,
      1000,
    );
    const vmPartial = projectRunStateToViewModel(partialResidual, { content: CONTENT_PACK });
    expect(vmPartial.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-14);
    expect(vmPartial.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      `遗物「${emberWick.name}」-24%`,
      '其他契修 +10%',
    ]);

    // 3. Clamped profile (+30% + +30% -> +50%) + external (-1000 bp) => net +40%
    const clampedPlusResidual = withSyncedPactFactors(
      {
        ...baseBattle,
        relicSynergyMode: false,
        relics: [
          { id: POS_PACT_RELIC_A.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: POS_PACT_RELIC_B.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        party: cleanParty,
      },
      TEST_PACK,
      -1000,
    );
    const vmClampedRes = projectRunStateToViewModel(clampedPlusResidual, { content: TEST_PACK });
    expect(vmClampedRes.battle?.binding?.breakdown.relicAffixBonusPct).toBe(40);
    expect(vmClampedRes.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      '遗物「赤契玉珏」+30%',
      '遗物「青契玉珏」+30%',
      '上限钳制至 +50%',
      '其他契修 -10%',
    ]);

    // 4. Synthetic fixture compatibility (stale breakdown without bonusBp -> rawBonusBp === 0):
    // must NOT append spurious 其他契修
    const syntheticUnrefreshed: RunState = {
      ...baseBattle,
      relics: [{ id: emberWick.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      party: cleanParty,
      battle: {
        ...baseBattle.battle!,
        pactFactors: {
          ...baseBattle.battle!.pactFactors,
          breakdown: {
            ...baseBattle.battle!.pactFactors.breakdown,
            bonusBp: undefined,
          },
        },
      },
    };
    const vmSynthetic = projectRunStateToViewModel(syntheticUnrefreshed, { content: CONTENT_PACK });
    expect(vmSynthetic.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      `遗物「${emberWick.name}」-24%`,
    ]);

    for (const line of [
      ...(vmPure.battle?.binding?.breakdown.relicAffixBonusDetails ?? []),
      ...(vmPartial.battle?.binding?.breakdown.relicAffixBonusDetails ?? []),
      ...(vmClampedRes.battle?.binding?.breakdown.relicAffixBonusDetails ?? []),
    ]) {
      assertCleanPlayerCopy(line, 'residual pact detail');
    }
  });
});

describe('Switch-Forecast Turn-End Source Wording & Exact Sim Parity (corrode_seep / echo_wind / seal_flutter / ember_glimmer / on_break)', () => {
  const baseBattle = enterFirstBattle(20261695);

  function makeUnit(
    template: CreatureInstance,
    overrides: Partial<CreatureInstance>,
  ): CreatureInstance {
    return {
      ...template,
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 12,
      def: 8,
      spd: 10,
      charge: 0,
      maxCharge: 3,
      weakness: 0,
      statuses: [],
      affixes: [],
      ...overrides,
    };
  }

  it('names enemy on_turn_end passive 夜露暗侵 (corrode_seep) explicitly instead of ambiguous 被动 N, matching step() bit-for-bit', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_active_seep',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      spd: 12,
      skillIds: ['seal_bulwark'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'ally_bench_seep',
      speciesId: 'ember_candle',
      element: 'fire',
      clan: 'ember',
      row: 'back',
      spd: 9,
      skillIds: ['seal_bulwark'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_corrode_seep',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      spd: 8,
      atk: 12,
      skillIds: ['seal_bulwark', 'corrode_seep'],
    });
    const st = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [active, bench],
      enemies: [foe],
    });

    const after = step(st, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualLoss = bench.hp - after.party.members[1]!.hp;
    expect(actualLoss).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(st, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc?.estimatedIncomingDamage).toBe(actualLoss);
    expect(fc?.estimatedNetDamage).toBe(actualLoss);
    expect(fc?.tooltip).toContain(`含回合末敌方「夜露暗侵」${actualLoss}`);
    expect(fc?.tooltip).not.toContain('含回合末被动');
    expect(fc?.tooltip).not.toContain('余响');
    assertCleanPlayerCopy(fc?.tooltip, 'corrode_seep switch tooltip');
  });

  it('separates 断檐余鸣 (echo_wind) passive direct damage vs strictly pending_echo 敌方余响 discharge with 100% step() parity', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_active_echo',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 80,
      spd: 12,
      skillIds: ['seal_bulwark'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'ally_bench_echo',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'back',
      hp: 80,
      spd: 9,
      skillIds: ['seal_bulwark'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_echo_wind',
      speciesId: 'echo_eave',
      element: 'metal',
      clan: 'echo',
      row: 'front',
      spd: 8,
      atk: 14,
      skillIds: ['seal_bulwark', 'echo_wind'],
    });

    // Case A: 2 living allies -> echo_wind hits back ally (active), pending_echo discharges onto switched-in front (bench)
    const stTwoAllies = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [active, bench],
      enemies: [foe],
    });
    const afterA = step(stTwoAllies, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const echoLossA = bench.hp - afterA.party.members[1]!.hp;
    expect(echoLossA).toBeGreaterThan(0);

    const vmA = projectRunStateToViewModel(stTwoAllies, { content: CONTENT_PACK });
    const fcA = vmA.party[1]?.switchForecast;
    expect(fcA?.estimatedIncomingDamage).toBe(echoLossA);
    expect(fcA?.tooltip).toContain(`含回合末敌方余响 ${echoLossA}`);
    expect(fcA?.tooltip).not.toContain('断檐余鸣');
    assertCleanPlayerCopy(fcA?.tooltip, 'echo_wind back-hit echo-only switch tooltip');

    // Case B: outgoing active faints to own corrode at turn end BEFORE enemy turn-end ->
    // bench becomes sole living ally, so echo_wind hits bench directly AND its generated pending_echo also hits bench!
    const dyingActive = makeUnit(active, {
      hp: 2,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
    });
    const stSoleAfterCorrode = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [dyingActive, bench],
      enemies: [foe],
    });
    const afterB = step(stSoleAfterCorrode, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const totalLossB = bench.hp - afterB.party.members[1]!.hp;
    const echoEventB = afterB.lastEvents.find(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.skillId === 'echo_discharge' &&
        ev.targetUid === bench.uid,
    );
    const echoDmgB = echoEventB?.type === 'attack_resolved' ? echoEventB.damage : 0;
    const directPassiveDmgB = totalLossB - echoDmgB;
    expect(directPassiveDmgB).toBeGreaterThan(0);
    expect(echoDmgB).toBeGreaterThan(0);

    const vmB = projectRunStateToViewModel(stSoleAfterCorrode, { content: CONTENT_PACK });
    const fcB = vmB.party[1]?.switchForecast;
    expect(fcB?.estimatedIncomingDamage).toBe(totalLossB);
    expect(fcB?.tooltip).toContain(
      `含回合末敌方「断檐余鸣」${directPassiveDmgB} + 敌方余响 ${echoDmgB}`,
    );
    assertCleanPlayerCopy(fcB?.tooltip, 'echo_wind direct+echo split switch tooltip');
  });

  it('names 散简暗落 (seal_flutter) and 残盏微焰 (ember_glimmer) accurately when hitting sole surviving switched ally', () => {
    const dyingActive = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_dying_for_back_passive',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 2,
      spd: 12,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
      skillIds: ['seal_bulwark'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'ally_bench_sole_target',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'back',
      hp: 80,
      spd: 9,
      skillIds: ['seal_bulwark'],
    });

    for (const tc of [
      { skillId: 'seal_flutter', name: '散简暗落', speciesId: 'seal_bamboo', element: 'wood' as const, clan: 'seal' as const },
      { skillId: 'ember_glimmer', name: '残盏微焰', speciesId: 'ember_candle', element: 'fire' as const, clan: 'ember' as const },
    ]) {
      const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
        uid: `foe_${tc.skillId}`,
        speciesId: tc.speciesId,
        element: tc.element,
        clan: tc.clan,
        row: 'front',
        spd: 8,
        atk: 14,
        skillIds: ['seal_bulwark', tc.skillId],
      });
      const st = makeLiveIntentBattle(baseBattle, {
        activeIndex: 0,
        members: [dyingActive, bench],
        enemies: [foe],
      });
      const after = step(st, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      const loss = bench.hp - after.party.members[1]!.hp;
      expect(loss, tc.skillId).toBeGreaterThan(0);

      const vm = projectRunStateToViewModel(st, { content: CONTENT_PACK });
      const fc = vm.party[1]?.switchForecast;
      expect(fc?.estimatedIncomingDamage, tc.skillId).toBe(loss);
      expect(fc?.tooltip, tc.skillId).toContain(`含回合末敌方「${tc.name}」${loss}`);
      assertCleanPlayerCopy(fc?.tooltip, `${tc.skillId} switch tooltip`);
    }
  });

  it('clearly combines corrode + enemy on_turn_end passive + enemy pending_echo, includes turn-end on_break cascade, and falls back to 敌方被动 when unnamed', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_active_combo',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 80,
      spd: 12,
      skillIds: ['seal_bulwark'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'ally_bench_combo',
      speciesId: 'ember_candle',
      element: 'fire',
      clan: 'ember',
      row: 'back',
      hp: 80,
      shield: 0,
      spd: 9,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
      skillIds: ['seal_bulwark'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_combo_eot',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      spd: 8,
      atk: 12,
      statuses: [{ id: 'pending_echo', stacks: 6, duration: 1 }],
      skillIds: ['seal_bulwark', 'corrode_seep'],
    });

    // 1. Combined corrode (5) + 夜露暗侵 + 敌方余响 (6)
    const stCombo = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [active, bench],
      enemies: [foe],
    });
    const afterCombo = step(stCombo, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const totalComboLoss = bench.hp - afterCombo.party.members[1]!.hp;
    const passiveDmgCombo = totalComboLoss - 5 - 6;
    expect(passiveDmgCombo).toBeGreaterThan(0);

    const vmCombo = projectRunStateToViewModel(stCombo, { content: CONTENT_PACK });
    const fcCombo = vmCombo.party[1]?.switchForecast;
    expect(fcCombo?.estimatedIncomingDamage).toBe(totalComboLoss);
    expect(fcCombo?.tooltip).toContain(
      `含回合末侵蚀 5 + 敌方「夜露暗侵」${passiveDmgCombo} + 敌方余响 6`,
    );
    assertCleanPlayerCopy(fcCombo?.tooltip, 'combined switch eot tooltip');

    // 2. Enemy turn-end pending_echo breaks bench shield -> triggers enemy on_break (uni_root_crack 裂石断根)
    const shieldedBench = makeUnit(bench, {
      hp: 80,
      shield: 5,
      statuses: [],
    });
    const breakFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_echo_break_eot',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      spd: 8,
      atk: 12,
      statuses: [{ id: 'pending_echo', stacks: 6, duration: 1 }],
      skillIds: ['seal_bulwark', 'uni_root_crack'],
    });
    const stBreak = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [active, shieldedBench],
      enemies: [breakFoe],
    });
    const afterBreak = step(stBreak, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const netLossBreak = shieldedBench.hp - afterBreak.party.members[1]!.hp;
    const totalIncomingBreak = netLossBreak + 5; // 5 shield absorbed
    const onBreakDmg = totalIncomingBreak - 6; // 6 pending_echo + on_break damage
    expect(onBreakDmg).toBeGreaterThan(0);

    const vmBreak = projectRunStateToViewModel(stBreak, { content: CONTENT_PACK });
    const fcBreak = vmBreak.party[1]?.switchForecast;
    expect(fcBreak?.estimatedIncomingDamage).toBe(totalIncomingBreak);
    expect(fcBreak?.estimatedNetDamage).toBe(netLossBreak);
    expect(fcBreak?.tooltip).toContain(`含回合末敌方「裂石断根」${onBreakDmg} + 敌方余响 6`);
    assertCleanPlayerCopy(fcBreak?.tooltip, 'turn-end on_break cascade switch tooltip');

    // 3. Unnamed / empty-name enemy on_turn_end passive falls back cleanly to 敌方被动 N
    const unnamedSkill: SkillDef = {
      id: '   ',
      name: '   ',
      description: 'test',
      element: 'water',
      clan: 'corrode',
      trigger: 'on_turn_end',
      target: 'enemy_all',
      effect: 'damage',
      power: 4,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 4 }],
    };
    const unnamedPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, unnamedSkill],
    };
    const unnamedFoe = makeUnit(foe, {
      uid: 'foe_unnamed_eot',
      statuses: [],
      skillIds: ['seal_bulwark', unnamedSkill.id],
    });
    const stUnnamed = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [active, makeUnit(bench, { statuses: [] })],
      enemies: [unnamedFoe],
      content: unnamedPack,
    });
    const vmUnnamed = projectRunStateToViewModel(stUnnamed, { content: unnamedPack });
    const fcUnnamed = vmUnnamed.party[1]?.switchForecast;
    expect(fcUnnamed?.estimatedIncomingDamage).toBeGreaterThan(0);
    expect(fcUnnamed?.tooltip).toContain(`含回合末敌方被动 ${fcUnnamed?.estimatedIncomingDamage}`);
    assertCleanPlayerCopy(fcUnnamed?.tooltip, 'unnamed passive fallback switch tooltip');

    // 4. Multi-passive (2 distinct named, 1 named + 1 unnamed, and throwing pDef.name getter)
    const multiEnemy1 = makeUnit(foe, {
      uid: 'foe_multi_1',
      speciesId: 'corrode_moss',
      statuses: [],
      skillIds: ['seal_bulwark', 'corrode_seep'],
    });
    const multiEnemy2 = makeUnit(foe, {
      uid: 'foe_multi_2',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      row: 'back',
      statuses: [],
      skillIds: ['seal_bulwark', 'ember_glimmer'],
    });
    const stTwoNamed = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [makeUnit(active, { hp: 1 }), makeUnit(bench, { statuses: [] })],
      enemies: [multiEnemy1, multiEnemy2],
    });
    const vmTwoNamed = projectRunStateToViewModel(stTwoNamed, { content: CONTENT_PACK });
    expect(vmTwoNamed.party[1]?.switchForecast?.tooltip).toContain('敌方「夜露暗侵」「残盏微焰」');

    const stNamedPlusUnnamed = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [active, makeUnit(bench, { statuses: [] })],
      enemies: [multiEnemy1, unnamedFoe],
      content: unnamedPack,
    });
    const vmNamedPlusUnnamed = projectRunStateToViewModel(stNamedPlusUnnamed, {
      content: unnamedPack,
    });
    expect(vmNamedPlusUnnamed.party[1]?.switchForecast?.tooltip).toContain('敌方「夜露暗侵」等');

    const throwingNameSkill: SkillDef = {
      id: '   ',
      name: 'ignored',
      description: 'test',
      element: 'water',
      clan: 'corrode',
      trigger: 'on_turn_end',
      target: 'enemy_all',
      effect: 'damage',
      power: 4,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 4 }],
    };
    Object.defineProperty(throwingNameSkill, 'name', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom-pdef-name');
      },
    });
    const throwingPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, throwingNameSkill],
    };
    const stThrowName = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [active, makeUnit(bench, { statuses: [] })],
      enemies: [
        makeUnit(foe, {
          uid: 'foe_throw_name',
          statuses: [],
          skillIds: ['seal_bulwark', throwingNameSkill.id],
        }),
      ],
      content: throwingPack,
    });
    expect(() => projectRunStateToViewModel(stThrowName, { content: throwingPack })).not.toThrow();
    const vmThrowName = projectRunStateToViewModel(stThrowName, { content: throwingPack });
    expect(vmThrowName.party[1]?.switchForecast?.tooltip).toContain('敌方被动');
  });

  it('[db18cee6 P1 & P2] single-reads steleBraziers/lightRadius/state without throwing-getter ViewModel wipeout and syncs unlit detail illumination radius', () => {
    const f2 = descendToFloor2(createThemedRun(20261689));
    const baseBraziers = f2.floorTheme!.steleBraziers!;
    expect(baseBraziers.length).toBeGreaterThan(0);

    // [P2] Unlit 2F stele_mist detail copy matches effective sim illumination radius when vision > 5
    const boostedUnlitState: RunState = {
      ...f2,
      dungeon: { ...f2.dungeon, visionRadius: 7 },
    };
    const vmBoostedUnlit = projectRunStateToViewModel(boostedUnlitState, { content: CONTENT_PACK });
    expect(vmBoostedUnlit.dungeon.floorTheme?.detail).toContain('踏入点燃照亮 8 格·持续 6 步');
    assertCleanPlayerCopy(vmBoostedUnlit.dungeon.floorTheme?.detail, 'boosted unlit detail');

    const defaultUnlitVm = projectRunStateToViewModel(f2, { content: CONTENT_PACK });
    expect(defaultUnlitVm.dungeon.floorTheme?.detail).toContain('踏入点燃照亮 6 格·持续 6 步');

    // [P1-a] Flipping node.lightRadius getter: strictly 1 read, chipLabel & steleBraziers[0] agree
    let radiusReads = 0;
    const flipRadiusNode = {
      ...baseBraziers[0]!,
      state: 'lit' as const,
      turnsRemaining: 3,
    };
    Object.defineProperty(flipRadiusNode, 'lightRadius', {
      enumerable: true,
      configurable: true,
      get() {
        radiusReads += 1;
        return radiusReads === 1 ? 6 : 12;
      },
    });
    const vmFlipRadius = projectRunStateToViewModel(
      {
        ...f2,
        floorTheme: { ...f2.floorTheme!, steleBraziers: [flipRadiusNode] },
      },
      { content: CONTENT_PACK },
    );
    expect(radiusReads).toBe(1);
    expect(vmFlipRadius.dungeon.floorTheme?.chipLabel).toBe('碑雾·灯照6·余3步');
    expect(vmFlipRadius.dungeon.steleBraziers?.[0]?.lightRadius).toBe(6);

    // [P1-b] Flipping rawTheme.steleBraziers & node.state getters: strictly 1 read each
    let arrReads = 0;
    let stateReads = 0;
    const flipStateNode = { ...baseBraziers[0]!, turnsRemaining: 5, lightRadius: 6 };
    Object.defineProperty(flipStateNode, 'state', {
      enumerable: true,
      configurable: true,
      get() {
        stateReads += 1;
        return stateReads === 1 ? 'lit' : 'unlit';
      },
    });
    const flipTheme = { ...f2.floorTheme! };
    Object.defineProperty(flipTheme, 'steleBraziers', {
      enumerable: true,
      configurable: true,
      get() {
        arrReads += 1;
        return arrReads === 1
          ? [flipStateNode]
          : [{ ...baseBraziers[0]!, state: 'unlit' as const, turnsRemaining: 0 }];
      },
    });
    const vmFlipArr = projectRunStateToViewModel(
      { ...f2, floorTheme: flipTheme },
      { content: CONTENT_PACK },
    );
    expect(arrReads).toBe(1);
    expect(stateReads).toBe(1);
    expect(vmFlipArr.dungeon.floorTheme?.chipLabel).toBe('碑雾·灯照6·余5步');
    expect(vmFlipArr.dungeon.steleBraziers?.[0]?.state).toBe('lit');

    // [P1-c] Throwing node.lightRadius getter must NOT wipe out UiViewModel
    const throwRadiusNode = { ...baseBraziers[0]!, state: 'lit' as const, turnsRemaining: 4 };
    Object.defineProperty(throwRadiusNode, 'lightRadius', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom-lightRadius');
      },
    });
    const vmThrowRadius = projectRunStateToViewModel(
      { ...f2, floorTheme: { ...f2.floorTheme!, steleBraziers: [throwRadiusNode] } },
      { content: CONTENT_PACK },
    );
    expect(vmThrowRadius.dungeon.width).toBeGreaterThan(0);
    expect(vmThrowRadius.party.length).toBeGreaterThan(0);
    expect(vmThrowRadius.dungeon.floorTheme?.chipLabel).toBe('碑雾·灯照6·余4步');
    expect(vmThrowRadius.dungeon.steleBraziers?.[0]?.state).toBe('lit');

    // [P1-d] Throwing rawTheme.steleBraziers getter must NOT wipe out UiViewModel
    const throwTheme = { ...f2.floorTheme! };
    Object.defineProperty(throwTheme, 'steleBraziers', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom-steleBraziers');
      },
    });
    const vmThrowArr = projectRunStateToViewModel(
      { ...f2, floorTheme: throwTheme },
      { content: CONTENT_PACK },
    );
    expect(vmThrowArr.dungeon.width).toBeGreaterThan(0);
    expect(vmThrowArr.party.length).toBeGreaterThan(0);
    expect(vmThrowArr.dungeon.floorTheme?.chipLabel).toBe('碑雾·视野5');
  });
});
