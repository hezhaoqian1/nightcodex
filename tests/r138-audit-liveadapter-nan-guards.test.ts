import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RelicInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

const FLEE_ADVICE_RE = /(?:\[F\]|暂避|撤退)/;

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: literal U+2605 star`).not.toContain('\u2605');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked Infinity`).not.toContain('Infinity');
}

function createRealRun(seed = 20270163): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    dedupeFloorEncounters: true,
    battleRewardMode: true,
    relicSynergyMode: true,
    eliteTrialMode: true,
    altarMode: true,
    secretRoomMode: true,
  });
}

function enterNormalFloor1Battle(baseRun: RunState, encounter?: EncounterNode): RunState {
  const target = encounter ?? baseRun.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  if (target === undefined) {
    throw new Error('Expected at least one unresolved non-boss encounter');
  }
  const { width, height, tiles } = baseRun.dungeon;
  const spot = DIRS.find((d) => {
    const px = target.pos.x - d.dx;
    const py = target.pos.y - d.dy;
    return (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall' &&
      !(baseRun.dungeon.eliteTrials ?? []).some((t) => !t.resolved && t.pos.x === px && t.pos.y === py)
    );
  });
  if (spot === undefined) {
    throw new Error(`No walkable adjacent cell for encounter ${target.id}`);
  }
  const staged: RunState = {
    ...baseRun,
    dungeon: {
      ...baseRun.dungeon,
      playerPos: { x: target.pos.x - spot.dx, y: target.pos.y - spot.dy },
      encounters: baseRun.dungeon.encounters.map((enc) =>
        enc.id === target.id ? enc : { ...enc, resolved: true },
      ),
    },
  };
  const entered = step(staged, { type: 'move', dir: spot.dir }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase entering encounter ${target.id}`);
  }
  return entered;
}

function enterFloor1EliteTrialBattle(baseRun: RunState): RunState {
  const trial = (baseRun.dungeon.eliteTrials ?? []).find((t) => !t.resolved);
  if (trial === undefined) {
    throw new Error('Expected an unresolved Floor 1 Elite Trial on dungeon');
  }
  const { width, height, tiles } = baseRun.dungeon;
  const spot = DIRS.find((d) => {
    const px = trial.pos.x - d.dx;
    const py = trial.pos.y - d.dy;
    return px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall';
  });
  if (spot === undefined) {
    throw new Error(`No walkable adjacent cell for trial ${trial.id}`);
  }
  const staged: RunState = {
    ...baseRun,
    dungeon: {
      ...baseRun.dungeon,
      playerPos: { x: trial.pos.x - spot.dx, y: trial.pos.y - spot.dy },
      encounters: baseRun.dungeon.encounters.map((enc) =>
        Math.abs(enc.pos.x - trial.pos.x) + Math.abs(enc.pos.y - trial.pos.y) <= 2
          ? { ...enc, resolved: true }
          : enc,
      ),
    },
  };
  const onTrial = step(staged, { type: 'move', dir: spot.dir }, CONTENT_PACK);
  if (onTrial.phase !== 'explore' || onTrial.pendingEliteTrialId !== trial.id) {
    throw new Error(`Expected pendingEliteTrialId=${trial.id}`);
  }
  const entered = step(onTrial, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle?.eliteTrialId !== trial.id) {
    throw new Error(`Expected active Elite Trial battle ${trial.id}`);
  }
  return entered;
}

function makeSampleRelic(): RelicInstance {
  const relicId = CONTENT_PACK.relics[0]!.id;
  return {
    id: relicId,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function stageBossBattleState(
  baseBattle: RunState,
  overrides: {
    readonly seed?: number;
    readonly floor?: number;
    readonly turn?: number;
    readonly tick?: number;
    readonly lastEvents?: readonly SimEvent[];
  },
): RunState {
  const b = baseBattle.battle!;
  const bossUnit: CreatureInstance = {
    ...b.enemies[0]!,
    uid: 'boss_f3_abyss_uid',
    speciesId: 'abyss_maw',
    hp: 90,
    maxHp: 120,
  };
  return {
    ...baseBattle,
    seed: overrides.seed ?? baseBattle.seed,
    floor: overrides.floor ?? 3,
    tick: overrides.tick ?? 10,
    phase: 'battle',
    relics: [makeSampleRelic()],
    stats: {
      ...baseBattle.stats,
      maxFloorReached: 3,
      pactsAttempted: 1,
      pactsSucceeded: 1,
    },
    battle: {
      ...b,
      encounterId: 'boss_f3_enc',
      turn: overrides.turn ?? 1,
      isBoss: true,
      allowEvade: false,
      enemies: [bossUnit],
      bossState: {
        archetypeId: 'f3_abyss',
        bossUid: bossUnit.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      },
    },
    lastEvents: overrides.lastEvents ?? [],
  };
}

function stagePostBattleGameover(
  battleState: RunState,
  overrides?: {
    readonly seed?: number;
    readonly floor?: number;
    readonly tick?: number;
    readonly deathCause?: string;
    readonly lastEvents?: readonly SimEvent[];
  },
): RunState {
  return {
    ...battleState,
    seed: overrides?.seed ?? battleState.seed,
    floor: overrides?.floor ?? battleState.floor,
    tick: overrides?.tick ?? battleState.tick + 1,
    phase: 'gameover',
    battle: null,
    dungeon: {
      ...battleState.dungeon,
      encounters: [],
      eliteTrials: [],
      sanctuaries: [],
    },
    stats: {
      ...battleState.stats,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      deathCause: overrides?.deathCause ?? '普通强击',
    },
    relics: battleState.relics.length > 0 ? battleState.relics : [makeSampleRelic()],
    lastEvents: overrides?.lastEvents ?? [
      { type: 'phase_changed', from: 'battle', to: 'gameover' } as SimEvent,
    ],
  };
}

describe('[AUD-10R-1] liveAdapter NaN & malformed-bounds guards', () => {
  describe('1. createLiveViewModelSource NaN-safe seed/floor/tick battle context tracking', () => {
    it('1a. preserves Boss charge-interrupt counter across battle frames and into gameover when state.seed is NaN', () => {
      const baseBattle = enterNormalFloor1Battle(createRealRun(20270163));
      const frame1 = stageBossBattleState(baseBattle, {
        seed: Number.NaN,
        floor: 3,
        turn: 1,
        tick: 10,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f3_abyss_uid',
            archetypeId: 'f3_abyss',
            reason: 'shield_broken',
          } as unknown as SimEvent,
        ],
      });
      const frame2 = stageBossBattleState(baseBattle, {
        seed: Number.NaN,
        floor: 3,
        turn: 2,
        tick: 11,
        lastEvents: [],
      });
      const frame3 = stagePostBattleGameover(frame2, {
        seed: Number.NaN,
        floor: 3,
        tick: 12,
        deathCause: '普通强击',
      });

      let current: RunState = frame1;
      const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

      source.getSnapshot();
      current = frame2;
      source.getSnapshot();
      current = frame3;
      const terminalVm = source.getSnapshot();

      expect(terminalVm.settlement).not.toBeNull();
      const postmortem = terminalVm.settlement!.defeatPostmortem;
      expect(postmortem).toContain('已化解镇守「渊蚀兽」蓄力攻势');
      assertCleanPlayerCopy(postmortem, 'boss-seed-nan-postmortem');
    });

    it('1b. preserves Boss charge-interrupt counter across battle frames and into gameover when state.floor is NaN', () => {
      const baseBattle = enterNormalFloor1Battle(createRealRun(20270163));
      const frame1 = stageBossBattleState(baseBattle, {
        seed: 20270163,
        floor: Number.NaN,
        turn: 1,
        tick: 10,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f3_abyss_uid',
            archetypeId: 'f3_abyss',
            reason: 'shield_broken',
          } as unknown as SimEvent,
        ],
      });
      const frame2 = stageBossBattleState(baseBattle, {
        seed: 20270163,
        floor: Number.NaN,
        turn: 2,
        tick: 11,
        lastEvents: [],
      });
      const frame3 = stagePostBattleGameover(frame2, {
        seed: 20270163,
        floor: Number.NaN,
        tick: 12,
        deathCause: '普通强击',
      });

      let current: RunState = frame1;
      const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

      source.getSnapshot();
      current = frame2;
      source.getSnapshot();
      current = frame3;
      const terminalVm = source.getSnapshot();

      expect(terminalVm.settlement).not.toBeNull();
      const postmortem = terminalVm.settlement!.defeatPostmortem;
      expect(postmortem).toContain('已化解镇守「渊蚀兽」蓄力攻势');
      assertCleanPlayerCopy(postmortem, 'boss-floor-nan-postmortem');
    });

    it('1c. does not wipe prior boss_ultimate_unleashed count on subsequent battle frames when seed or floor is NaN', () => {
      for (const variant of ['seed_nan', 'floor_nan'] as const) {
        const baseBattle = enterNormalFloor1Battle(createRealRun(20270163));
        const seedVal = variant === 'seed_nan' ? Number.NaN : 20270163;
        const floorVal = variant === 'floor_nan' ? Number.NaN : 3;

        const frame1 = stageBossBattleState(baseBattle, {
          seed: seedVal,
          floor: floorVal,
          turn: 1,
          tick: 20,
          lastEvents: [
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'boss_f3_abyss_uid',
              archetypeId: 'f3_abyss',
            } as unknown as SimEvent,
          ],
        });
        const frame2 = stageBossBattleState(baseBattle, {
          seed: seedVal,
          floor: floorVal,
          turn: 2,
          tick: 21,
          lastEvents: [
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_f3_abyss_uid',
              archetypeId: 'f3_abyss',
              reason: 'shield_broken',
            } as unknown as SimEvent,
          ],
        });
        const frame3 = stagePostBattleGameover(frame2, {
          seed: seedVal,
          floor: floorVal,
          tick: 22,
          deathCause: '普通强击',
        });

        let current: RunState = frame1;
        const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

        source.getSnapshot();
        current = frame2;
        source.getSnapshot();
        current = frame3;
        const terminalVm = source.getSnapshot();

        const postmortem = terminalVm.settlement?.defeatPostmortem;
        // Because boss_ultimate_unleashed was preserved (=== 1), postmortem must stay on Boss f3_abyss guidance,
        // NOT drop Boss context and NOT falsely claim all charges were neutralized.
        expect(postmortem, variant).toContain('遇镇守「渊蚀兽」时');
        expect(postmortem, variant).not.toContain('已化解镇守');
        assertCleanPlayerCopy(postmortem, `boss-ult-preserved-${variant}`);
      }
    });

    it('1d. preserves Elite Trial defeat context, enrage stacks, and disallow-flee on gameover when seed or floor is NaN', () => {
      for (const variant of ['seed_nan', 'floor_nan'] as const) {
        const eliteBattle = enterFloor1EliteTrialBattle(createRealRun(20270163));
        const seedVal = variant === 'seed_nan' ? Number.NaN : eliteBattle.seed;
        const floorVal = variant === 'floor_nan' ? Number.NaN : eliteBattle.floor;

        const frame1: RunState = {
          ...eliteBattle,
          seed: seedVal,
          floor: floorVal,
          relics: [makeSampleRelic()],
          battle: {
            ...eliteBattle.battle!,
            enemyEnrageStacks: 2,
          },
        };
        const frame2 = stagePostBattleGameover(frame1, {
          seed: seedVal,
          floor: floorVal,
          deathCause: '普通强击',
        });

        let current: RunState = frame1;
        const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

        source.getSnapshot();
        current = frame2;
        const terminalVm = source.getSnapshot();

        const postmortem = terminalVm.settlement?.defeatPostmortem;
        expect(postmortem, variant).toContain('精锐试炼无退路');
        expect(postmortem, variant).toContain('激怒');
        expect(postmortem, variant).not.toMatch(FLEE_ADVICE_RE);
        assertCleanPlayerCopy(postmortem, `elite-trial-${variant}`);
      }
    });

    it('1e. cleanly resets stale NaN-seed battle context on explore or new run seed, and avoids NaN dungeon cache thrashing', () => {
      const eliteBattle = enterFloor1EliteTrialBattle(createRealRun(20270163));
      const nanBattle: RunState = {
        ...eliteBattle,
        seed: Number.NaN,
        floor: Number.NaN,
        floorHostility: Number.NaN,
        tick: Number.NaN,
        relics: [makeSampleRelic()],
      };
      const clonedSameNanBattle: RunState = { ...nanBattle };
      const differentSeedGameover = stagePostBattleGameover(nanBattle, {
        seed: 999888,
        floor: 1,
        tick: 50,
        deathCause: '普通强击',
      });

      let current: RunState = nanBattle;
      const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

      const vm1 = source.getSnapshot();
      current = clonedSameNanBattle;
      const vm2 = source.getSnapshot();
      // Dungeon cache should hit when dungeon reference and NaN numeric fields are unchanged.
      expect(vm2.dungeon).toBe(vm1.dungeon);

      // Switching to a different finite seed on gameover MUST wipe the stale NaN-seed Elite Trial context.
      current = differentSeedGameover;
      const vm3 = source.getSnapshot();
      const postmortem = vm3.settlement?.defeatPostmortem;
      expect(postmortem).not.toContain('精锐试炼无退路');
      assertCleanPlayerCopy(postmortem, 'reset-on-new-seed');
    });

    it('1f. deduplicates boss battle events cleanly when state.tick is NaN across repeated snapshots', () => {
      const baseBattle = enterNormalFloor1Battle(createRealRun(20270163));
      const frame1 = stageBossBattleState(baseBattle, {
        seed: 20270163,
        floor: 3,
        turn: 1,
        tick: Number.NaN,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'boss_f3_abyss_uid',
            archetypeId: 'f3_abyss',
            reason: 'shield_broken',
          } as unknown as SimEvent,
        ],
      });
      // Re-reading at the exact same NaN tick must NOT re-process lastEvents (matching finite tick deduplication).
      const frame2SameNaNTick = stageBossBattleState(baseBattle, {
        seed: 20270163,
        floor: 3,
        turn: 1,
        tick: Number.NaN,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'boss_f3_abyss_uid',
            archetypeId: 'f3_abyss',
          } as unknown as SimEvent,
        ],
      });
      const frame3 = stagePostBattleGameover(frame2SameNaNTick, {
        seed: 20270163,
        floor: 3,
        tick: 99,
        deathCause: '普通强击',
      });

      let current: RunState = frame1;
      const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
      source.getSnapshot();
      current = frame2SameNaNTick;
      source.getSnapshot();
      current = frame3;
      const terminalVm = source.getSnapshot();

      const postmortem = terminalVm.settlement?.defeatPostmortem;
      // Frame 1's charge interrupt was recorded; Frame 2's same NaN tick was deduplicated (not re-ingested).
      expect(postmortem).toContain('已化解镇守「渊蚀兽」蓄力攻势');
      assertCleanPlayerCopy(postmortem, 'boss-tick-nan-dedup');
    });
  });

  describe('2. detectFinalBattleAllowFlee rejects malformed non-finite encounter floorMin/floorMax', () => {
    function buildFloor1EncounterGameoverState(): {
      readonly state: RunState;
      readonly speciesId: string;
    } {
      const baseRun = createRealRun(20270163);
      const targetSpeciesId = 'ember_candle';
      const pos = baseRun.dungeon.playerPos;
      const encounter: EncounterNode = {
        id: 'enc_r138_f1',
        pos: { x: pos.x, y: pos.y },
        speciesId: targetSpeciesId,
        tier: 'elite',
        aiState: 'idle',
        aggroRadius: 3,
        resolved: false,
      };
      const state: RunState = {
        ...baseRun,
        floor: 1,
        phase: 'gameover',
        battle: null,
        relics: [makeSampleRelic()],
        stats: {
          ...baseRun.stats,
          maxFloorReached: 1,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          deathCause: targetSpeciesId,
        },
        dungeon: {
          ...baseRun.dungeon,
          encounters: [encounter],
          eliteTrials: [],
          sanctuaries: [],
        },
        lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' } as SimEvent],
      };
      return { state, speciesId: targetSpeciesId };
    }

    it('2a. skips malformed allowEvade=false entries with NaN or undefined floorMin/floorMax instead of falsely matching Floor 1', () => {
      const { state, speciesId } = buildFloor1EncounterGameoverState();
      const malformedBounds: readonly {
        readonly label: string;
        readonly floorMin: unknown;
        readonly floorMax: unknown;
      }[] = [
        { label: 'floorMin=NaN', floorMin: Number.NaN, floorMax: 5 },
        { label: 'floorMax=NaN', floorMin: 1, floorMax: Number.NaN },
        { label: 'floorMin=undefined', floorMin: undefined, floorMax: 5 },
        { label: 'floorMax=undefined', floorMin: 1, floorMax: undefined },
      ];

      for (const tc of malformedBounds) {
        const customContent: ContentPack = {
          ...CONTENT_PACK,
          encounters: [
            {
              speciesId,
              tier: 'elite',
              weight: 10,
              floorMin: tc.floorMin as number,
              floorMax: tc.floorMax as number,
              allowEvade: false,
            },
            {
              speciesId,
              tier: 'elite',
              weight: 10,
              floorMin: 3,
              floorMax: 5,
              allowEvade: false,
            },
          ],
        };

        const vm = projectRunStateToViewModel(state, { content: customContent });
        const postmortem = vm.settlement?.defeatPostmortem;
        expect(postmortem, tc.label).not.toContain('此战无退路');
        expect(postmortem, tc.label).toContain('[F] 暂避');
        assertCleanPlayerCopy(postmortem, `malformed-no-evade-${tc.label}`);
      }
    });

    it('2b. skips malformed allowEvade=true entries with NaN/undefined bounds so genuine Floor 1 no-evade encounters remain non-fleeable', () => {
      const { state, speciesId } = buildFloor1EncounterGameoverState();
      const malformedAllowEntries: readonly {
        readonly label: string;
        readonly floorMin: unknown;
        readonly floorMax: unknown;
      }[] = [
        { label: 'both-NaN', floorMin: Number.NaN, floorMax: Number.NaN },
        { label: 'floorMin-undefined', floorMin: undefined, floorMax: 5 },
        { label: 'floorMax-undefined', floorMin: 1, floorMax: undefined },
      ];

      for (const tc of malformedAllowEntries) {
        const customContent: ContentPack = {
          ...CONTENT_PACK,
          encounters: [
            {
              speciesId,
              tier: 'elite',
              weight: 10,
              floorMin: 1,
              floorMax: 2,
              allowEvade: false,
            },
            {
              speciesId,
              tier: 'elite',
              weight: 10,
              floorMin: tc.floorMin as number,
              floorMax: tc.floorMax as number,
              allowEvade: true,
            },
          ],
        };

        const vm = projectRunStateToViewModel(state, { content: customContent });
        const postmortem = vm.settlement?.defeatPostmortem;
        expect(postmortem, tc.label).toContain('此战无退路');
        expect(postmortem, tc.label).not.toMatch(FLEE_ADVICE_RE);
        assertCleanPlayerCopy(postmortem, `malformed-poison-allow-${tc.label}`);
      }
    });
  });

  describe('3. projectBattle sanitizes non-default target hostility and pact attempts against NaN/undefined', () => {
    function buildTwoFoeBattleState(): RunState {
      const baseBattle = enterNormalFloor1Battle(createRealRun(20270163));
      const b = baseBattle.battle!;
      const foe0: CreatureInstance = {
        ...b.enemies[0]!,
        uid: 'foe_default_0',
        hp: Math.max(20, b.enemies[0]!.hp),
        hostility: 2,
      };
      const foe1: CreatureInstance = {
        ...b.enemies[0]!,
        uid: 'foe_alt_1',
        hp: Math.max(20, b.enemies[0]!.hp),
        weakness: 1,
        hostility: 4,
      };
      return {
        ...baseBattle,
        floorHostility: 6,
        battle: {
          ...b,
          enemies: [foe0, foe1],
          maxPactAttempts: 3,
          pactAttempts: 1,
        },
      };
    }

    it('3a. yields finite binding.effectiveHostility and non-collapsed binding.chancePct when selecting non-default target with floorHostility NaN/undefined', () => {
      const base = buildTwoFoeBattleState();
      const speciesDef = CONTENT_PACK.species.find((s) => s.id === base.battle!.enemies[1]!.speciesId);
      expect(speciesDef).toBeDefined();

      for (const rawFloorHostility of [Number.NaN, undefined as unknown as number]) {
        const corrupted: RunState = {
          ...base,
          floorHostility: rawFloorHostility,
        };
        const vm = projectRunStateToViewModel(corrupted, {
          content: CONTENT_PACK,
          selectedTargetIndex: 1,
        });
        const binding = vm.battle?.binding;
        expect(binding).not.toBeNull();
        expect(binding!.targetInstanceId).toBe('foe_alt_1');
        expect(Number.isFinite(binding!.effectiveHostility)).toBe(true);
        expect(binding!.effectiveHostility).toBe(4);
        expect(binding!.breakdown.floorHostility).toBe(0);
        expect(binding!.breakdown.targetHostility).toBe(4);
        expect(binding!.breakdown.hostilityPenaltyPct).toBe(2);
        expect(Number.isFinite(binding!.chancePct)).toBe(true);
        expect(binding!.chancePct).toBeGreaterThanOrEqual(5);
        if (binding!.pactSetupHint !== null) {
          assertCleanPlayerCopy(binding!.pactSetupHint, 'floorHostility-nan-setup-hint');
        }
      }
    });

    it('3b. yields finite binding.effectiveHostility and chancePct when selecting non-default target with target.hostility NaN/undefined', () => {
      const base = buildTwoFoeBattleState();

      for (const rawTargetHostility of [Number.NaN, undefined as unknown as number]) {
        const corrupted: RunState = {
          ...base,
          floorHostility: 6,
          battle: {
            ...base.battle!,
            enemies: [
              base.battle!.enemies[0]!,
              {
                ...base.battle!.enemies[1]!,
                hostility: rawTargetHostility,
              },
            ],
          },
        };
        const vm = projectRunStateToViewModel(corrupted, {
          content: CONTENT_PACK,
          selectedTargetIndex: 1,
        });
        const binding = vm.battle?.binding;
        expect(binding).not.toBeNull();
        expect(binding!.targetInstanceId).toBe('foe_alt_1');
        expect(Number.isFinite(binding!.effectiveHostility)).toBe(true);
        expect(binding!.effectiveHostility).toBe(6);
        expect(binding!.breakdown.floorHostility).toBe(6);
        expect(binding!.breakdown.targetHostility).toBe(0);
        expect(binding!.breakdown.hostilityPenaltyPct).toBe(3);
        expect(Number.isFinite(binding!.chancePct)).toBe(true);
        expect(binding!.chancePct).toBeGreaterThanOrEqual(5);
        if (binding!.pactSetupHint !== null) {
          assertCleanPlayerCopy(binding!.pactSetupHint, 'targetHostility-nan-setup-hint');
        }
      }
    });

    it('3c. yields finite non-negative binding.attemptsRemaining and maxAttempts when maxPactAttempts or pactAttempts is NaN/undefined/negative', () => {
      const base = buildTwoFoeBattleState();
      const cases: readonly {
        readonly label: string;
        readonly maxPactAttempts: unknown;
        readonly pactAttempts: unknown;
        readonly expectedRemaining: number;
        readonly expectedMax: number;
      }[] = [
        {
          label: 'max=NaN, used=0',
          maxPactAttempts: Number.NaN,
          pactAttempts: 0,
          expectedRemaining: 0,
          expectedMax: 0,
        },
        {
          label: 'max=3, used=NaN',
          maxPactAttempts: 3,
          pactAttempts: Number.NaN,
          expectedRemaining: 3,
          expectedMax: 3,
        },
        {
          label: 'max=NaN, used=NaN',
          maxPactAttempts: Number.NaN,
          pactAttempts: Number.NaN,
          expectedRemaining: 0,
          expectedMax: 0,
        },
        {
          label: 'max=3, used=undefined',
          maxPactAttempts: 3,
          pactAttempts: undefined,
          expectedRemaining: 3,
          expectedMax: 3,
        },
        {
          label: 'max=-2, used=-5',
          maxPactAttempts: -2,
          pactAttempts: -5,
          expectedRemaining: 0,
          expectedMax: 0,
        },
      ];

      for (const tc of cases) {
        const corrupted: RunState = {
          ...base,
          battle: {
            ...base.battle!,
            maxPactAttempts: tc.maxPactAttempts as number,
            pactAttempts: tc.pactAttempts as number,
          },
        };
        const vm = projectRunStateToViewModel(corrupted, {
          content: CONTENT_PACK,
          selectedTargetIndex: 1,
        });
        const binding = vm.battle?.binding;
        expect(binding, tc.label).not.toBeNull();
        expect(Number.isFinite(binding!.attemptsRemaining), tc.label).toBe(true);
        expect(binding!.attemptsRemaining, tc.label).toBe(tc.expectedRemaining);
        expect(Number.isFinite(binding!.maxAttempts), tc.label).toBe(true);
        expect(binding!.maxAttempts, tc.label).toBe(tc.expectedMax);
        if (binding!.pactSetupHint !== null) {
          assertCleanPlayerCopy(binding!.pactSetupHint, `attempts-${tc.label}`);
        }
      }
    });

    it('3d. preserves signed finite floorHostility + target.hostility sim parity (floorHostility=-15, target.hostility=10 -> effectiveHostility=0)', () => {
      const base = buildTwoFoeBattleState();
      const foe1WithHostility10: CreatureInstance = {
        ...base.battle!.enemies[1]!,
        hostility: 10,
      };
      const zeroFloorState: RunState = {
        ...base,
        floorHostility: 0,
        battle: {
          ...base.battle!,
          enemies: [base.battle!.enemies[0]!, foe1WithHostility10],
        },
      };
      const negFloorState: RunState = {
        ...zeroFloorState,
        floorHostility: -15,
      };
      const partialNegFloorState: RunState = {
        ...zeroFloorState,
        floorHostility: -4,
      };

      const zeroFloorVm = projectRunStateToViewModel(zeroFloorState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const negFloorVm = projectRunStateToViewModel(negFloorState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const partialNegVm = projectRunStateToViewModel(partialNegFloorState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });

      const zeroBinding = zeroFloorVm.battle?.binding;
      const negBinding = negFloorVm.battle?.binding;
      const partialBinding = partialNegVm.battle?.binding;
      expect(zeroBinding).not.toBeNull();
      expect(negBinding).not.toBeNull();
      expect(partialBinding).not.toBeNull();

      // floorHostility=-15 + target.hostility=10 => Math.max(0, -5) = 0 (matches combat.ts:1755)
      expect(negBinding!.effectiveHostility).toBe(0);
      expect(negBinding!.breakdown.hostilityPenaltyPct).toBe(0);
      expect(negBinding!.breakdown.floorHostility).toBe(0);
      expect(negBinding!.breakdown.targetHostility).toBe(10);
      expect(negBinding!.chancePct).toBe(zeroBinding!.chancePct + 5);

      // floorHostility=-4 + target.hostility=10 => Math.max(0, 6) = 6 (3% penalty)
      expect(partialBinding!.effectiveHostility).toBe(6);
      expect(partialBinding!.breakdown.hostilityPenaltyPct).toBe(3);
      expect(partialBinding!.chancePct).toBe(zeroBinding!.chancePct + 2);
    });
  });

  describe('4. Single-read flipping-getter TOCTOU regression guards', () => {
    it('4a. detectFinalBattleAllowFlee single-reads rawContent.encounters and rawDungeon.encounters without crashing on flipping getters', () => {
      const baseRun = createRealRun(20270163);
      const targetSpeciesId = 'ember_candle';
      const pos = baseRun.dungeon.playerPos;
      const encounter: EncounterNode = {
        id: 'enc_r138_toctou_f1',
        pos: { x: pos.x, y: pos.y },
        speciesId: targetSpeciesId,
        tier: 'elite',
        aiState: 'idle',
        aggroRadius: 3,
        resolved: false,
      };
      const noEvadeEntries = [
        {
          speciesId: targetSpeciesId,
          tier: 'elite' as const,
          weight: 10,
          floorMin: 1,
          floorMax: 2,
          allowEvade: false,
        },
      ];

      // Subcase 1: flipping rawContent.encounters getter inside detectFinalBattleAllowFlee
      {
        let armedContentReads = 0;
        const flippingContentBase: Record<string, unknown> = { ...CONTENT_PACK };
        delete flippingContentBase.encounters;
        Object.defineProperty(flippingContentBase, 'encounters', {
          enumerable: true,
          get() {
            if (!(new Error().stack ?? '').includes('detectFinalBattleAllowFlee')) {
              return noEvadeEntries;
            }
            armedContentReads += 1;
            return armedContentReads === 1 ? noEvadeEntries : undefined;
          },
        });
        const flippingContent = flippingContentBase as unknown as ContentPack;

        const gameoverState: RunState = {
          ...baseRun,
          floor: 1,
          phase: 'gameover',
          battle: null,
          eliteTrialMode: false,
          relics: [makeSampleRelic()],
          dungeon: {
            ...baseRun.dungeon,
            encounters: [encounter],
            eliteTrials: [],
            sanctuaries: [],
          },
          stats: {
            ...baseRun.stats,
            maxFloorReached: 1,
            pactsAttempted: 1,
            pactsSucceeded: 1,
            deathCause: targetSpeciesId,
          },
          lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' } as SimEvent],
        };

        const terminalVm = projectRunStateToViewModel(gameoverState, {
          content: flippingContent,
          lastBattleWasBoss: false,
          lastBattleWasEliteTrial: false,
        });
        expect(armedContentReads).toBe(1);
        const postmortem = terminalVm.settlement?.defeatPostmortem;
        expect(postmortem).toContain('此战无退路');
        expect(postmortem).not.toMatch(FLEE_ADVICE_RE);
        assertCleanPlayerCopy(postmortem, 'toctou-content-encounters');
      }

      // Subcase 2: flipping rawDungeon.encounters getter inside detectFinalBattleAllowFlee
      {
        let armedDungeonReads = 0;
        const customContent: ContentPack = {
          ...CONTENT_PACK,
          encounters: noEvadeEntries,
        };
        const dungeonWithFlip: Record<string, unknown> = {
          ...baseRun.dungeon,
          eliteTrials: [],
          sanctuaries: [],
        };
        delete dungeonWithFlip.encounters;
        Object.defineProperty(dungeonWithFlip, 'encounters', {
          enumerable: true,
          get() {
            if (!(new Error().stack ?? '').includes('detectFinalBattleAllowFlee')) {
              return [encounter];
            }
            armedDungeonReads += 1;
            return armedDungeonReads === 1 ? [encounter] : undefined;
          },
        });

        const gameoverState: RunState = {
          ...baseRun,
          floor: 1,
          phase: 'gameover',
          battle: null,
          eliteTrialMode: false,
          relics: [makeSampleRelic()],
          dungeon: dungeonWithFlip as unknown as RunState['dungeon'],
          stats: {
            ...baseRun.stats,
            maxFloorReached: 1,
            pactsAttempted: 1,
            pactsSucceeded: 1,
            deathCause: targetSpeciesId,
          },
          lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' } as SimEvent],
        };

        const terminalVm = projectRunStateToViewModel(gameoverState, {
          content: customContent,
          lastBattleWasBoss: false,
          lastBattleWasEliteTrial: false,
        });
        expect(armedDungeonReads).toBe(1);
        const postmortem = terminalVm.settlement?.defeatPostmortem;
        expect(postmortem).toContain('此战无退路');
        expect(postmortem).not.toMatch(FLEE_ADVICE_RE);
        assertCleanPlayerCopy(postmortem, 'toctou-dungeon-encounters');
      }
    });

    it('4b. createLiveViewModelSource single-reads rawBattle.encounterId, state.stats/stepsTaken, and rawDungeon.visionRadius on flipping getters', () => {
      // Subcase 1: flipping rawBattle.encounterId getter
      {
        const baseBattle = enterNormalFloor1Battle(createRealRun(20270163));
        const frame1Base = stageBossBattleState(baseBattle, {
          seed: 20270163,
          floor: 3,
          turn: 1,
          tick: 10,
          lastEvents: [
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_f3_abyss_uid',
              archetypeId: 'f3_abyss',
              reason: 'shield_broken',
            } as unknown as SimEvent,
          ],
        });
        let encounterIdReads = 0;
        const flippingBattle = { ...frame1Base.battle! } as Record<string, unknown>;
        delete flippingBattle.encounterId;
        Object.defineProperty(flippingBattle, 'encounterId', {
          enumerable: true,
          get() {
            encounterIdReads += 1;
            return encounterIdReads === 1 ? 'boss_f3_enc' : 'corrupted_second_read';
          },
        });
        const frame1: RunState = {
          ...frame1Base,
          battle: flippingBattle as unknown as RunState['battle'],
        };
        const frame2 = stageBossBattleState(baseBattle, {
          seed: 20270163,
          floor: 3,
          turn: 2,
          tick: 11,
          lastEvents: [],
        });
        const frame3 = stagePostBattleGameover(frame2, {
          seed: 20270163,
          floor: 3,
          tick: 12,
          deathCause: '普通强击',
        });

        let current: RunState = frame1;
        const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
        source.getSnapshot();
        current = frame2;
        source.getSnapshot();
        current = frame3;
        const terminalVm = source.getSnapshot();

        expect(terminalVm.settlement?.defeatPostmortem).toContain('已化解镇守「渊蚀兽」蓄力攻势');
      }

      // Subcase 2: flipping state.stats getter (returns valid object on read #1, null on read #2+)
      {
        const baseRun = createRealRun(20270163);
        let statsReads = 0;
        const flippingStatsState = { ...baseRun } as Record<string, unknown>;
        delete flippingStatsState.stats;
        Object.defineProperty(flippingStatsState, 'stats', {
          enumerable: true,
          get() {
            statsReads += 1;
            return statsReads === 1 ? baseRun.stats : null;
          },
        });
        const source = createLiveViewModelSource(
          () => flippingStatsState as unknown as RunState,
          { content: CONTENT_PACK },
        );
        expect(() => source.getSnapshot()).not.toThrow();
      }

      // Subcase 3: flipping stats.stepsTaken getter (returns 5 on read #1, undefined on read #2)
      {
        const baseRun = createRealRun(20270163);
        let stepsReads = 0;
        const flippingStats = { ...baseRun.stats } as Record<string, unknown>;
        delete flippingStats.stepsTaken;
        Object.defineProperty(flippingStats, 'stepsTaken', {
          enumerable: true,
          get() {
            stepsReads += 1;
            return stepsReads === 1 ? 5 : undefined;
          },
        });
        const frame1: RunState = {
          ...baseRun,
          stats: flippingStats as unknown as RunState['stats'],
        };
        const frame2: RunState = {
          ...baseRun,
          stats: { ...baseRun.stats, stepsTaken: 5 },
        };

        let current: RunState = frame1;
        const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
        const vm1 = source.getSnapshot();
        current = frame2;
        const vm2 = source.getSnapshot();
        expect(vm2.dungeon).toBe(vm1.dungeon);
      }

      // Subcase 4: flipping rawDungeon.visionRadius getter (returns 6 on read #1 of frame 1, 99 on any 2nd read in frame 1; 6 on frame 2)
      {
        const baseRun = createRealRun(20270163);
        let inFrame2 = false;
        let frame1VisionReads = 0;
        const flippingDungeon = { ...baseRun.dungeon } as Record<string, unknown>;
        delete flippingDungeon.visionRadius;
        Object.defineProperty(flippingDungeon, 'visionRadius', {
          enumerable: true,
          get() {
            if (inFrame2) {
              return 6;
            }
            frame1VisionReads += 1;
            return frame1VisionReads === 1 ? 6 : 99;
          },
        });
        const frame1: RunState = {
          ...baseRun,
          dungeon: flippingDungeon as unknown as RunState['dungeon'],
        };
        const frame2: RunState = { ...frame1 };

        let current: RunState = frame1;
        const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
        const vm1 = source.getSnapshot();
        expect(frame1VisionReads).toBe(1);
        inFrame2 = true;
        current = frame2;
        const vm2 = source.getSnapshot();
        expect(vm2.dungeon).toBe(vm1.dungeon);
      }
    });

    it('4c. isEliteTrialBattleState single-reads battle.eliteTrialId without throwing on a flipping getter', () => {
      const eliteBattle = enterFloor1EliteTrialBattle(createRealRun(20270163));

      // Subcase 1: createLiveViewModelSource during active battle -> gameover
      {
        let trialIdReads = 0;
        const flippingBattle = { ...eliteBattle.battle! } as Record<string, unknown>;
        delete flippingBattle.eliteTrialId;
        Object.defineProperty(flippingBattle, 'eliteTrialId', {
          enumerable: true,
          get() {
            trialIdReads += 1;
            return trialIdReads === 1 ? 'trial_r138_toctou' : undefined;
          },
        });
        const frame1: RunState = {
          ...eliteBattle,
          relics: [makeSampleRelic()],
          battle: flippingBattle as unknown as RunState['battle'],
        };
        const frame2 = stagePostBattleGameover(frame1, { deathCause: '普通强击' });

        let current: RunState = frame1;
        const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
        expect(() => source.getSnapshot()).not.toThrow();
        current = frame2;
        const terminalVm = source.getSnapshot();
        const postmortem = terminalVm.settlement?.defeatPostmortem;
        expect(postmortem).toContain('精锐试炼无退路');
        expect(postmortem).not.toMatch(FLEE_ADVICE_RE);
        assertCleanPlayerCopy(postmortem, 'toctou-elite-trial-id-live');
      }

      // Subcase 2: direct projectRunStateToViewModel gameover with attached battle
      {
        let trialIdReads = 0;
        const flippingBattle = { ...eliteBattle.battle! } as Record<string, unknown>;
        delete flippingBattle.eliteTrialId;
        Object.defineProperty(flippingBattle, 'eliteTrialId', {
          enumerable: true,
          get() {
            trialIdReads += 1;
            return trialIdReads === 1 ? 'trial_r138_toctou_direct' : undefined;
          },
        });
        const gameoverWithBattle: RunState = {
          ...stagePostBattleGameover(eliteBattle, { deathCause: '普通强击' }),
          battle: flippingBattle as unknown as RunState['battle'],
        };
        const vm = projectRunStateToViewModel(gameoverWithBattle, { content: CONTENT_PACK });
        const postmortem = vm.settlement?.defeatPostmortem;
        expect(postmortem).toContain('精锐试炼无退路');
        expect(postmortem).not.toMatch(FLEE_ADVICE_RE);
        assertCleanPlayerCopy(postmortem, 'toctou-elite-trial-id-direct');
      }
    });
  });
});
