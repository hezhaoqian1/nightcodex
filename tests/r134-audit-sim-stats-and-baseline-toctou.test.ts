import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  saveRunState,
  type RunPreRunBaseline,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type DungeonFloor,
  type Point,
  type RunState,
  type SkillDef,
  type TileKind,
} from '../src/sim/index';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

type CorruptedStatCase = {
  readonly label: string;
  readonly raw: unknown;
  readonly expectedPassThrough: number;
  readonly expectedInc: number;
};

const CORRUPTED_STAT_CASES: readonly CorruptedStatCase[] = [
  { label: 'NaN', raw: Number.NaN, expectedPassThrough: 0, expectedInc: 1 },
  { label: 'Infinity', raw: Number.POSITIVE_INFINITY, expectedPassThrough: 0, expectedInc: 1 },
  { label: '-Infinity', raw: Number.NEGATIVE_INFINITY, expectedPassThrough: 0, expectedInc: 1 },
  { label: 'negative (-5)', raw: -5, expectedPassThrough: 0, expectedInc: 1 },
  { label: 'fractional (1.5)', raw: 1.5, expectedPassThrough: 1, expectedInc: 2 },
  { label: 'string ("10")', raw: '10', expectedPassThrough: 0, expectedInc: 1 },
  {
    label: 'MAX_SAFE_INTEGER',
    raw: Number.MAX_SAFE_INTEGER,
    expectedPassThrough: Number.MAX_SAFE_INTEGER,
    expectedInc: Number.MAX_SAFE_INTEGER,
  },
];

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function assertValidDeterministicHash(
  stateA: RunState,
  stateB?: RunState,
  context = 'state',
): string {
  let hashA = '';
  expect(() => {
    hashA = stateHash(stateA);
  }, `${context}: stateHash must not throw`).not.toThrow();
  expect(hashA, `${context}: stateHash must be 32-char lowercase hex`).toMatch(/^[0-9a-f]{32}$/);
  if (stateB !== undefined) {
    expect(stateHash(stateB), `${context}: repeated step must produce identical hash`).toBe(hashA);
  }
  return hashA;
}

type MoveScenarioMode =
  | 'floor'
  | 'secret_reveal'
  | 'shrine'
  | 'sanctuary'
  | 'vault'
  | 'altar'
  | 'elite_trial'
  | 'secret'
  | 'trap'
  | 'encounter';

function buildMoveScenarioRun(
  mode: MoveScenarioMode,
  statOverrides: Partial<Record<keyof RunState['stats'], unknown>> = {},
  options: {
    readonly shrineChoiceMode?: boolean;
    readonly floorThemeMode?: boolean;
    readonly floorThemeTurn?: number;
    readonly seed?: number;
  } = {},
): RunState {
  const base = createRun(options.seed ?? 13401, {
    starterParty: DEFAULT_STARTERS,
    maxFloors: 5,
    shrineChoiceMode: options.shrineChoiceMode ?? true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    trapMode: true,
    secretRoomMode: true,
    floorThemeMode: options.floorThemeMode ?? false,
    content: CONTENT_PACK,
  });

  const width = 9;
  const height = 7;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (let y = 1; y <= 5; y += 1) {
    for (let x = 1; x <= 7; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const playerPos: Point = { x: 3, y: 3 };
  const targetPos: Point = { x: 4, y: 3 };
  tiles[1 * width + 7] = 'stairs_down';

  if (mode === 'secret_reveal') {
    tiles[targetPos.y * width + targetPos.x] = 'wall';
  }

  const dungeon: DungeonFloor = {
    width,
    height,
    floorIndex: 2,
    tiles,
    rooms: [{ id: 0, x: 1, y: 1, width: 7, height: 5, center: playerPos, kind: 'spawn' }],
    explored: new Array<boolean>(total).fill(true),
    visible: new Array<boolean>(total).fill(true),
    stairsPos: { x: 7, y: 1 },
    stairsUnlocked: true,
    isBossFloor: false,
    playerPos,
    visionRadius: 6,
    encounters:
      mode === 'encounter'
        ? [
            {
              id: 'enc_r134_bump',
              speciesId: 'ember_candle',
              pos: targetPos,
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 3,
              resolved: false,
            },
          ]
        : [],
    shrines:
      mode === 'shrine'
        ? [{ id: 'shrine_r134', pos: targetPos, claimed: false }]
        : [],
    sanctuaries:
      mode === 'sanctuary'
        ? [{ id: 'sanc_r134', pos: targetPos, used: false }]
        : [],
    vaults:
      mode === 'vault'
        ? [{ id: 'vault_r134', pos: targetPos, opened: false, alertRadius: 4 }]
        : [],
    altars:
      mode === 'altar'
        ? [{ id: 'altar_r134', pos: targetPos, kind: 'vitality_pact', used: false, hpCostPct: 20 }]
        : [],
    eliteTrials:
      mode === 'elite_trial'
        ? [
            {
              id: 'trial_r134',
              pos: targetPos,
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              resolved: false,
            },
          ]
        : [],
    traps:
      mode === 'trap'
        ? [
            {
              id: 'trap_r134',
              pos: targetPos,
              kind: 'spike_plate',
              triggered: false,
              disarmed: false,
              visible: true,
            },
          ]
        : [],
    secretRooms:
      mode === 'secret_reveal'
        ? [
            {
              id: 'secret_reveal_r134',
              kind: 'relic_cache',
              crackedWallPos: targetPos,
              pos: { x: 5, y: 3 },
              chamberTiles: [{ x: 5, y: 3 }],
              revealed: false,
              claimed: false,
            },
          ]
        : mode === 'secret'
          ? [
              {
                id: 'secret_claim_r134',
                kind: 'relic_cache',
                crackedWallPos: { x: 2, y: 3 },
                pos: targetPos,
                chamberTiles: [targetPos],
                revealed: true,
                claimed: false,
              },
            ]
          : [],
  };

  return {
    ...base,
    floor: 2,
    phase: 'explore',
    battle: null,
    dungeon,
    ...(options.floorThemeMode === true
      ? {
          floorTheme: {
            ruleId: 'corrode_tide' as const,
            turn: options.floorThemeTurn ?? 1,
            corrodeTide: {
              period: 3,
              turn: options.floorThemeTurn ?? 1,
              phase: 'warning' as const,
              floodedMask: new Array<boolean>(total).fill(true),
            },
          },
        }
      : {}),
    stats: {
      ...base.stats,
      ...statOverrides,
    } as RunState['stats'],
  };
}

function makeLethalOnEnterContent(): ContentPack {
  const lethalOnEnterSkill: SkillDef = {
    id: 'test_r134_lethal_on_enter',
    name: 'Test R134 Instant Win',
    description: 'Lethal on_enter damage skill to exercise enterBattle instant-win path',
    element: 'fire',
    clan: 'ember',
    trigger: 'on_enter',
    target: 'enemy_all',
    effect: 'damage',
    power: 9999,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 9999 }],
  };
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, lethalOnEnterSkill],
  };
}

// =============================================================================
// 1. [R134-3][P2] Explore step() stat sanitization (move, wait, trap, pass-throughs, instant-win)
// =============================================================================

describe('[R134-3][P2] step() sanitizes stepsTaken, trap damageTaken, pass-throughs, and instant-win battlesWon', () => {
  it('keeps simApi public exports strictly [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('preserves normal monotonic stepsTaken progression 0 -> 1 -> 2 on move and wait', () => {
    const start = buildMoveScenarioRun('floor', { stepsTaken: 0 });
    const afterMove = step(start, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(afterMove.stats.stepsTaken).toBe(1);
    assertValidDeterministicHash(afterMove, step(start, { type: 'move', dir: 'right' }, CONTENT_PACK));

    const afterWait = step(afterMove, { type: 'wait' }, CONTENT_PACK);
    expect(afterWait.stats.stepsTaken).toBe(2);
    assertValidDeterministicHash(afterWait, step(afterMove, { type: 'wait' }, CONTENT_PACK));
  });

  const moveIncrementModes: readonly MoveScenarioMode[] = [
    'floor',
    'secret_reveal',
    'shrine',
    'sanctuary',
    'vault',
    'altar',
    'elite_trial',
    'secret',
    'trap',
  ];

  for (const mode of moveIncrementModes) {
    it(`sanitizes corrupted stepsTaken on move(${mode}) across NaN/Infinity/negative/float/string/MAX_SAFE_INTEGER`, () => {
      for (const c of CORRUPTED_STAT_CASES) {
        const state = buildMoveScenarioRun(mode, { stepsTaken: c.raw });
        const nextA = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
        const nextB = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
        expect(
          Number.isSafeInteger(nextA.stats.stepsTaken),
          `move(${mode}) stepsTaken=${c.label} must yield safe integer`,
        ).toBe(true);
        expect(nextA.stats.stepsTaken, `move(${mode}) stepsTaken=${c.label}`).toBe(c.expectedInc);
        expect(nextA.stats.stepsTaken).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
        assertValidDeterministicHash(nextA, nextB, `move(${mode}) ${c.label}`);
      }
    });
  }

  it('sanitizes corrupted stepsTaken on move(shrine) with shrineChoiceMode=false', () => {
    for (const c of CORRUPTED_STAT_CASES) {
      const state = buildMoveScenarioRun(
        'shrine',
        { stepsTaken: c.raw },
        { shrineChoiceMode: false },
      );
      const next = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(Number.isSafeInteger(next.stats.stepsTaken)).toBe(true);
      expect(next.stats.stepsTaken).toBe(c.expectedInc);
      assertValidDeterministicHash(next);
    }
  });

  it('sanitizes corrupted stepsTaken on wait across NaN/Infinity/negative/float/string/MAX_SAFE_INTEGER', () => {
    for (const c of CORRUPTED_STAT_CASES) {
      const state = buildMoveScenarioRun('floor', { stepsTaken: c.raw });
      const nextA = step(state, { type: 'wait' }, CONTENT_PACK);
      const nextB = step(state, { type: 'wait' }, CONTENT_PACK);
      expect(
        Number.isSafeInteger(nextA.stats.stepsTaken),
        `wait stepsTaken=${c.label} must yield safe integer`,
      ).toBe(true);
      expect(nextA.stats.stepsTaken, `wait stepsTaken=${c.label}`).toBe(c.expectedInc);
      expect(nextA.stats.stepsTaken).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
      assertValidDeterministicHash(nextA, nextB, `wait ${c.label}`);
    }
  });

  it('sanitizes trap damageTaken on move(trap) across NaN/Infinity/negative/float/string/MAX_SAFE_INTEGER while preserving normal accumulation', () => {
    // Normal baseline delta check
    const normalState = buildMoveScenarioRun('trap', { damageTaken: 10, stepsTaken: 4 });
    const normalNext = step(normalState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const trapEv = normalNext.lastEvents.find((e) => e.type === 'trap_triggered');
    expect(trapEv).toBeDefined();
    const delta = trapEv !== undefined && trapEv.type === 'trap_triggered' ? trapEv.damage : 0;
    expect(delta).toBeGreaterThan(0);
    expect(normalNext.stats.damageTaken).toBe(10 + delta);
    expect(normalNext.stats.stepsTaken).toBe(5);

    for (const c of CORRUPTED_STAT_CASES) {
      const state = buildMoveScenarioRun('trap', { damageTaken: c.raw, stepsTaken: c.raw });
      const nextA = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
      const nextB = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
      const expectedDamage = Math.min(Number.MAX_SAFE_INTEGER, c.expectedPassThrough + delta);
      expect(
        Number.isSafeInteger(nextA.stats.damageTaken),
        `trap damageTaken=${c.label} must yield safe integer`,
      ).toBe(true);
      expect(nextA.stats.damageTaken, `trap damageTaken=${c.label}`).toBe(expectedDamage);
      expect(nextA.stats.damageTaken).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
      expect(nextA.stats.stepsTaken, `trap stepsTaken=${c.label}`).toBe(c.expectedInc);
      assertValidDeterministicHash(nextA, nextB, `trap ${c.label}`);
    }
  });

  it('sanitizes corrode_tide surge damageTaken during wait across corrupted inputs', () => {
    const baseline = buildMoveScenarioRun(
      'floor',
      { damageTaken: 5, stepsTaken: 2 },
      { floorThemeMode: true, floorThemeTurn: 1 },
    );
    const normalNext = step(baseline, { type: 'wait' }, CONTENT_PACK);
    const surgeEv = normalNext.lastEvents.find((e) => e.type === 'corrode_tide_surge');
    expect(surgeEv).toBeDefined();
    const surgeDmg = surgeEv !== undefined && surgeEv.type === 'corrode_tide_surge' ? surgeEv.damage : 0;
    expect(surgeDmg).toBeGreaterThan(0);
    expect(normalNext.stats.damageTaken).toBe(5 + surgeDmg);

    for (const c of CORRUPTED_STAT_CASES) {
      const state = buildMoveScenarioRun(
        'floor',
        { damageTaken: c.raw, stepsTaken: c.raw },
        { floorThemeMode: true, floorThemeTurn: 1 },
      );
      const next = step(state, { type: 'wait' }, CONTENT_PACK);
      const expectedDmg = Math.min(Number.MAX_SAFE_INTEGER, c.expectedPassThrough + surgeDmg);
      expect(Number.isSafeInteger(next.stats.damageTaken)).toBe(true);
      expect(next.stats.damageTaken, `corrode_tide damageTaken=${c.label}`).toBe(expectedDmg);
      assertValidDeterministicHash(next);
    }
  });

  it('sanitizes stepsTaken pass-through on move(encounter) (:7280) while preserving valid counts', () => {
    const valid = buildMoveScenarioRun('encounter', { stepsTaken: 7 });
    const validNext = step(valid, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(validNext.phase).toBe('battle');
    expect(validNext.stats.stepsTaken).toBe(7);

    for (const c of CORRUPTED_STAT_CASES) {
      const state = buildMoveScenarioRun('encounter', { stepsTaken: c.raw });
      const nextA = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
      const nextB = step(state, { type: 'move', dir: 'right' }, CONTENT_PACK);
      expect(nextA.phase).toBe('battle');
      expect(
        Number.isSafeInteger(nextA.stats.stepsTaken),
        `move(encounter) stepsTaken=${c.label} must yield safe integer`,
      ).toBe(true);
      expect(nextA.stats.stepsTaken, `move(encounter) stepsTaken=${c.label}`).toBe(
        c.expectedPassThrough,
      );
      assertValidDeterministicHash(nextA, nextB, `move(encounter) ${c.label}`);
    }
  });

  it('sanitizes stepsTaken pass-through on choose_elite_trial accept (:3410) while preserving valid counts', () => {
    const enterTrial = (rawSteps: unknown): RunState => {
      const base = buildMoveScenarioRun('elite_trial', { stepsTaken: rawSteps });
      const trial = base.dungeon.eliteTrials![0]!;
      const pending: RunState = {
        ...base,
        pendingEliteTrialId: trial.id,
        dungeon: { ...base.dungeon, playerPos: trial.pos },
      };
      return step(pending, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    };

    const validNext = enterTrial(7);
    expect(validNext.phase).toBe('battle');
    expect(validNext.stats.stepsTaken).toBe(7);

    for (const c of CORRUPTED_STAT_CASES) {
      const nextA = enterTrial(c.raw);
      const nextB = enterTrial(c.raw);
      expect(nextA.phase).toBe('battle');
      expect(
        Number.isSafeInteger(nextA.stats.stepsTaken),
        `choose_elite_trial stepsTaken=${c.label} must yield safe integer`,
      ).toBe(true);
      expect(nextA.stats.stepsTaken, `choose_elite_trial stepsTaken=${c.label}`).toBe(
        c.expectedPassThrough,
      );
      assertValidDeterministicHash(nextA, nextB, `choose_elite_trial ${c.label}`);
    }
  });

  it('sanitizes stepsTaken pass-through on transitionExploreToPartyDefeated (:5744) while preserving valid counts', () => {
    const triggerDefeated = (rawSteps: unknown): RunState => {
      const base = buildMoveScenarioRun('floor', { stepsTaken: rawSteps });
      const defeated: RunState = {
        ...base,
        party: {
          ...base.party,
          members: base.party.members.map((m) => ({ ...m, hp: 0 })),
        },
      };
      return step(defeated, { type: 'wait' }, CONTENT_PACK);
    };

    const validNext = triggerDefeated(7);
    expect(validNext.phase).toBe('gameover');
    expect(validNext.stats.stepsTaken).toBe(7);

    for (const c of CORRUPTED_STAT_CASES) {
      const nextA = triggerDefeated(c.raw);
      const nextB = triggerDefeated(c.raw);
      expect(nextA.phase).toBe('gameover');
      expect(
        Number.isSafeInteger(nextA.stats.stepsTaken),
        `party_defeated stepsTaken=${c.label} must yield safe integer`,
      ).toBe(true);
      expect(nextA.stats.stepsTaken, `party_defeated stepsTaken=${c.label}`).toBe(
        c.expectedPassThrough,
      );
      assertValidDeterministicHash(nextA, nextB, `party_defeated ${c.label}`);
    }
  });

  it('sanitizes battlesWon on enterBattle instant-win (:6276) across corrupted inputs while preserving normal +1', () => {
    const lethalContent = makeLethalOnEnterContent();
    const runInstantWin = (rawBattlesWon: unknown, rawSteps: unknown = 3): RunState => {
      const base = buildMoveScenarioRun('encounter', {
        battlesWon: rawBattlesWon,
        stepsTaken: rawSteps,
      });
      const armedParty: RunState = {
        ...base,
        party: {
          ...base.party,
          members: base.party.members.map((m, idx) =>
            idx === base.party.activeIndex
              ? { ...m, skillIds: ['test_r134_lethal_on_enter', ...m.skillIds] }
              : m,
          ),
        },
      };
      return step(armedParty, { type: 'move', dir: 'right' }, lethalContent);
    };

    const normalWin = runInstantWin(3, 5);
    expect(normalWin.phase).toBe('explore');
    expect(normalWin.battle).toBeNull();
    expect(normalWin.stats.battlesWon).toBe(4);
    expect(normalWin.stats.stepsTaken).toBe(5);

    for (const c of CORRUPTED_STAT_CASES) {
      const nextA = runInstantWin(c.raw, c.raw);
      const nextB = runInstantWin(c.raw, c.raw);
      expect(nextA.phase).toBe('explore');
      expect(nextA.battle).toBeNull();
      expect(
        Number.isSafeInteger(nextA.stats.battlesWon),
        `instant-win battlesWon=${c.label} must yield safe integer`,
      ).toBe(true);
      expect(nextA.stats.battlesWon, `instant-win battlesWon=${c.label}`).toBe(c.expectedInc);
      expect(nextA.stats.battlesWon).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
      expect(nextA.stats.stepsTaken, `instant-win stepsTaken=${c.label}`).toBe(
        c.expectedPassThrough,
      );
      assertValidDeterministicHash(nextA, nextB, `instant-win ${c.label}`);
    }
  });

  it('[R134-R2][P2-1] clamps enterBattle on_enter passive writeback (damageDealt/damageTaken/creaturesLost) at Number.MAX_SAFE_INTEGER', () => {
    const chipOnEnterSkill: SkillDef = {
      id: 'test_r134_r2_chip_on_enter',
      name: 'Test R134 R2 Chip On Enter',
      description: 'Non-lethal on_enter damage so enemy survives to retaliate',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 12 }],
    };
    const enemyLethalOnEnterSkill: SkillDef = {
      id: 'test_r134_r2_enemy_lethal_on_enter',
      name: 'Test R134 R2 Enemy Lethal On Enter',
      description: 'Enemy on_enter damage that KOs a 1-HP player active ally',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 500,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 500 }],
    };
    const r2Content: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, chipOnEnterSkill, enemyLethalOnEnterSkill],
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'ember_candle'
          ? { ...sp, skillIds: ['test_r134_r2_enemy_lethal_on_enter', ...sp.skillIds] }
          : sp,
      ),
    };

    const runEnterExchange = (
      statOverrides: Partial<Record<keyof RunState['stats'], unknown>>,
    ): RunState => {
      const base = buildMoveScenarioRun('encounter', statOverrides);
      const armed: RunState = {
        ...base,
        party: {
          ...base.party,
          members: base.party.members.map((m, idx) =>
            idx === base.party.activeIndex
              ? { ...m, hp: 1, shield: 0, skillIds: ['test_r134_r2_chip_on_enter', ...m.skillIds] }
              : { ...m, hp: m.maxHp },
          ),
        },
      };
      return step(armed, { type: 'move', dir: 'right' }, r2Content);
    };

    // Normal baseline: confirm all three counters actually increment during on_enter
    const normalNext = runEnterExchange({
      damageDealt: 10,
      damageTaken: 20,
      creaturesLost: 0,
    });
    expect(normalNext.phase).toBe('battle');
    expect(normalNext.stats.damageDealt).toBeGreaterThan(10);
    expect(normalNext.stats.damageTaken).toBeGreaterThan(20);
    expect(normalNext.stats.creaturesLost).toBe(1);

    // Overflow guard at Number.MAX_SAFE_INTEGER across all three writeback counters
    const maxNextA = runEnterExchange({
      damageDealt: Number.MAX_SAFE_INTEGER,
      damageTaken: Number.MAX_SAFE_INTEGER,
      creaturesLost: Number.MAX_SAFE_INTEGER,
    });
    const maxNextB = runEnterExchange({
      damageDealt: Number.MAX_SAFE_INTEGER,
      damageTaken: Number.MAX_SAFE_INTEGER,
      creaturesLost: Number.MAX_SAFE_INTEGER,
    });
    expect(maxNextA.phase).toBe('battle');
    expect(
      Number.isSafeInteger(maxNextA.stats.damageDealt),
      'enterBattle on_enter damageDealt must stay safe integer',
    ).toBe(true);
    expect(maxNextA.stats.damageDealt).toBe(Number.MAX_SAFE_INTEGER);
    expect(
      Number.isSafeInteger(maxNextA.stats.damageTaken),
      'enterBattle on_enter damageTaken must stay safe integer',
    ).toBe(true);
    expect(maxNextA.stats.damageTaken).toBe(Number.MAX_SAFE_INTEGER);
    expect(
      Number.isSafeInteger(maxNextA.stats.creaturesLost),
      'enterBattle on_enter creaturesLost must stay safe integer',
    ).toBe(true);
    expect(maxNextA.stats.creaturesLost).toBe(Number.MAX_SAFE_INTEGER);
    assertValidDeterministicHash(maxNextA, maxNextB, 'enterBattle on_enter MAX_SAFE_INTEGER');

    // Also verify instant-win branch clamps damageDealt at Number.MAX_SAFE_INTEGER
    const lethalContent = makeLethalOnEnterContent();
    const baseInstant = buildMoveScenarioRun('encounter', {
      damageDealt: Number.MAX_SAFE_INTEGER,
      battlesWon: Number.MAX_SAFE_INTEGER,
    });
    const armedInstant: RunState = {
      ...baseInstant,
      party: {
        ...baseInstant.party,
        members: baseInstant.party.members.map((m, idx) =>
          idx === baseInstant.party.activeIndex
            ? { ...m, skillIds: ['test_r134_lethal_on_enter', ...m.skillIds] }
            : m,
        ),
      },
    };
    const instantWinA = step(armedInstant, { type: 'move', dir: 'right' }, lethalContent);
    const instantWinB = step(armedInstant, { type: 'move', dir: 'right' }, lethalContent);
    expect(instantWinA.phase).toBe('explore');
    expect(Number.isSafeInteger(instantWinA.stats.damageDealt)).toBe(true);
    expect(instantWinA.stats.damageDealt).toBe(Number.MAX_SAFE_INTEGER);
    assertValidDeterministicHash(instantWinA, instantWinB, 'enterBattle instant-win MAX_SAFE_INTEGER');
  });

  it('[R134-R2][P2-2] sanitizes corrupted maxFloorReached on descend and interact-on-stairs without crashing stateHash', () => {
    const buildStairsReady = (rawMaxFloorReached: unknown): RunState => {
      const base = buildMoveScenarioRun('floor', { maxFloorReached: rawMaxFloorReached });
      return {
        ...base,
        floor: 2,
        maxFloors: 5,
        dungeon: {
          ...base.dungeon,
          playerPos: { ...base.dungeon.stairsPos },
          stairsUnlocked: true,
        },
      };
    };

    const cases: readonly { readonly label: string; readonly raw: unknown; readonly expected: number }[] = [
      { label: 'NaN', raw: Number.NaN, expected: 3 },
      { label: 'Infinity', raw: Number.POSITIVE_INFINITY, expected: 3 },
      { label: '-Infinity', raw: Number.NEGATIVE_INFINITY, expected: 3 },
      { label: 'string ("bad")', raw: 'bad', expected: 3 },
      { label: 'fractional below nextFloor (2.5)', raw: 2.5, expected: 3 },
      { label: 'fractional above nextFloor (3.5)', raw: 3.5, expected: 3 },
      { label: 'fractional higher floor (4.7)', raw: 4.7, expected: 4 },
      { label: 'unsafe huge (1e20)', raw: 1e20, expected: Number.MAX_SAFE_INTEGER },
      { label: 'normal (2)', raw: 2, expected: 3 },
      { label: 'normal higher (4)', raw: 4, expected: 4 },
    ];

    for (const input of [{ type: 'descend' } as const, { type: 'interact' } as const]) {
      for (const c of cases) {
        const ready = buildStairsReady(c.raw);
        const nextA = step(ready, input, CONTENT_PACK);
        const nextB = step(ready, input, CONTENT_PACK);
        expect(nextA.floor, `${input.type} maxFloorReached=${c.label}`).toBe(3);
        expect(
          Number.isSafeInteger(nextA.stats.maxFloorReached),
          `${input.type} maxFloorReached=${c.label} must yield safe integer`,
        ).toBe(true);
        expect(nextA.stats.maxFloorReached, `${input.type} maxFloorReached=${c.label}`).toBe(
          c.expected,
        );
        expect(nextA.stats.maxFloorReached).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
        assertValidDeterministicHash(nextA, nextB, `${input.type} maxFloorReached=${c.label}`);
      }
    }
  });
});

// =============================================================================
// 2. [R134-4][P2] sanitizeRunPreRunBaseline TOCTOU getter bypass & throwing getter hardening
// =============================================================================

describe('[R134-4][P2] sanitizeRunPreRunBaseline blocks TOCTOU flipping getters and throwing getters', () => {
  const createValidRunAndWarmedStorage = (): {
    readonly validRun: RunState;
    readonly storage: ReturnType<typeof createMemoryStorage>;
  } => {
    const validRun = createRun(13409, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const storage = createMemoryStorage();
    // Warm up JIT & confirm valid baseline round-trip remains intact
    const warmRes = saveRunState(validRun, storage, () => 1_700_000_000_000, {
      preRunBaseline: {
        bestFloor: 2,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: ['echo_eave'],
      },
    });
    expect(warmRes).toEqual({ ok: true });
    const loadedWarm = loadRunSave(storage);
    expect(loadedWarm.status).toBe('ok');
    if (loadedWarm.status === 'ok') {
      expect(loadedWarm.data.preRunBaseline).toEqual({
        bestFloor: 2,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: ['echo_eave'],
      });
    }
    return { validRun, storage };
  };

  it('snapshots unlockedRelicIds once so a flipping getter ([] x2 then new Array(1e9)) cannot bypass MAX_RELICS cap (<5ms)', () => {
    const { validRun, storage } = createValidRunAndWarmedStorage();
    const hugeSparse = new Array<string>(1_000_000_000);
    let relicGetterReads = 0;

    const hostileBaseline = {
      bestFloor: 3,
      get unlockedRelicIds(): readonly string[] {
        relicGetterReads += 1;
        if (relicGetterReads <= 2) {
          return [];
        }
        if (relicGetterReads > 50_000) {
          throw new Error('TOCTOU_DOS_BYPASS_DETECTED_RELICS');
        }
        return hugeSparse;
      },
      unboundStarterIds: ['echo_eave'],
    } as unknown as RunPreRunBaseline;

    const t0 = performance.now();
    const res = saveRunState(validRun, storage, () => 1_700_000_000_100, {
      preRunBaseline: hostileBaseline,
    });
    const elapsedMs = performance.now() - t0;

    expect(relicGetterReads, 'unlockedRelicIds getter must be read strictly once').toBe(1);
    expect(res).toEqual({ ok: true });
    expect(elapsedMs).toBeLessThan(5);

    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.preRunBaseline).toEqual({
        bestFloor: 3,
        unlockedRelicIds: [],
        unboundStarterIds: ['echo_eave'],
      });
    }
  });

  it('snapshots unboundStarterIds once so a flipping getter ([] x2 then new Array(1e9)) cannot bypass MAX_ID_ARRAY_LEN cap (<5ms)', () => {
    const { validRun, storage } = createValidRunAndWarmedStorage();
    const hugeSparse = new Array<string>(1_000_000_000);
    let starterGetterReads = 0;

    const hostileBaseline = {
      bestFloor: 3,
      unlockedRelicIds: ['relic_night_lantern'],
      get unboundStarterIds(): readonly string[] {
        starterGetterReads += 1;
        if (starterGetterReads <= 2) {
          return [];
        }
        if (starterGetterReads > 50_000) {
          throw new Error('TOCTOU_DOS_BYPASS_DETECTED_STARTERS');
        }
        return hugeSparse;
      },
    } as unknown as RunPreRunBaseline;

    const t0 = performance.now();
    const res = saveRunState(validRun, storage, () => 1_700_000_000_200, {
      preRunBaseline: hostileBaseline,
    });
    const elapsedMs = performance.now() - t0;

    expect(starterGetterReads, 'unboundStarterIds getter must be read strictly once').toBe(1);
    expect(res).toEqual({ ok: true });
    expect(elapsedMs).toBeLessThan(5);

    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.preRunBaseline).toEqual({
        bestFloor: 3,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: [],
      });
    }
  });

  it('snapshots array length once against flipping Proxy.length and in-loop length mutation (<5ms)', () => {
    const { validRun, storage } = createValidRunAndWarmedStorage();
    let proxyLengthReads = 0;
    const flippingLengthProxy = new Proxy<string[]>([], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          proxyLengthReads += 1;
          if (proxyLengthReads === 1) {
            return 0;
          }
          if (proxyLengthReads > 50_000) {
            throw new Error('TOCTOU_PROXY_LENGTH_BYPASS');
          }
          return 1_000_000_000;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const mutatingStarters: string[] = [];
    Object.defineProperty(mutatingStarters, 0, {
      enumerable: true,
      configurable: true,
      get() {
        mutatingStarters.length = 1_000_000_000;
        return 'echo_eave';
      },
    });

    const hostileBaseline = {
      bestFloor: 2,
      unlockedRelicIds: flippingLengthProxy,
      unboundStarterIds: mutatingStarters,
    } as unknown as RunPreRunBaseline;

    const t0 = performance.now();
    const res = saveRunState(validRun, storage, () => 1_700_000_000_300, {
      preRunBaseline: hostileBaseline,
    });
    const elapsedMs = performance.now() - t0;

    expect(proxyLengthReads, 'array length must be read strictly once').toBe(1);
    expect(res).toEqual({ ok: true });
    expect(elapsedMs).toBeLessThan(5);

    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.preRunBaseline).toEqual({
        bestFloor: 2,
        unlockedRelicIds: [],
        unboundStarterIds: ['echo_eave'],
      });
    }
  });

  it('handles throwing getters on baseline properties and elements with clean fail-closed fallback (<5ms, no throw)', () => {
    const { validRun, storage } = createValidRunAndWarmedStorage();

    const throwingElementArray: string[] = [];
    Object.defineProperty(throwingElementArray, 0, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('hostile_element_getter');
      },
    });

    const cases: readonly { readonly label: string; readonly options: { readonly preRunBaseline?: RunPreRunBaseline } }[] = [
      {
        label: 'throwing unlockedRelicIds getter',
        options: {
          preRunBaseline: {
            bestFloor: 2,
            get unlockedRelicIds(): readonly string[] {
              throw new Error('hostile_relic_getter');
            },
            unboundStarterIds: ['echo_eave'],
          } as unknown as RunPreRunBaseline,
        },
      },
      {
        label: 'throwing unboundStarterIds getter',
        options: {
          preRunBaseline: {
            bestFloor: 2,
            unlockedRelicIds: ['relic_night_lantern'],
            get unboundStarterIds(): readonly string[] {
              throw new Error('hostile_starter_getter');
            },
          } as unknown as RunPreRunBaseline,
        },
      },
      {
        label: 'throwing bestFloor getter',
        options: {
          preRunBaseline: {
            get bestFloor(): number {
              throw new Error('hostile_best_floor_getter');
            },
            unlockedRelicIds: [],
            unboundStarterIds: [],
          } as unknown as RunPreRunBaseline,
        },
      },
      {
        label: 'throwing array element getter',
        options: {
          preRunBaseline: {
            bestFloor: 2,
            unlockedRelicIds: throwingElementArray,
            unboundStarterIds: ['echo_eave'],
          } as unknown as RunPreRunBaseline,
        },
      },
      {
        label: 'throwing options.preRunBaseline getter',
        options: {
          get preRunBaseline(): RunPreRunBaseline {
            throw new Error('hostile_options_baseline_getter');
          },
        } as unknown as { readonly preRunBaseline?: RunPreRunBaseline },
      },
    ];

    for (const c of cases) {
      const t0 = performance.now();
      let res: ReturnType<typeof saveRunState> | undefined;
      expect(() => {
        res = saveRunState(validRun, storage, () => 1_700_000_000_400, c.options);
      }, `${c.label}: saveRunState must not throw`).not.toThrow();
      const elapsedMs = performance.now() - t0;

      expect(res, `${c.label}: saveRunState must succeed with fail-closed baseline omission`).toEqual({
        ok: true,
      });
      expect(elapsedMs, `${c.label}: must stay <5ms`).toBeLessThan(5);

      const loaded = loadRunSave(storage);
      expect(loaded.status, `${c.label}: saved run must reload cleanly`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.preRunBaseline, `${c.label}: hostile baseline must fail closed`).toBeUndefined();
      }
    }
  });
});
