import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type BattleRewardOffer,
  type BattleState,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type FloorEncounterEntry,
  type Point,
  type RunState,
  type ShrineOffer,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

interface ExploreSceneR67Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  battleOutroView: BattleView | null;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh: () => void } | null;
  persistRun: boolean;
  refreshViewModel(): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
    entrance?: unknown,
    isWarmup?: boolean,
  ): void;
  dispose(): void;
}

interface RecordingCanvasResult {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: string[];
}

function createRecordingCanvasContext(): RecordingCanvasResult {
  const texts: string[] = [];
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const ctx = {
    font: '12px monospace',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    setLineDash: noop,
    drawImage: noop,
    fillText: (text: string) => {
      texts.push(String(text));
    },
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 8 }),
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    texts,
  };
}

const origDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');

function installMinimalCanvasDocument(): () => void {
  const fakeDoc = {
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' ? createRecordingCanvasContext().ctx : null),
    }),
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: fakeDoc,
  });
  return () => {
    if (origDocumentDesc !== undefined) {
      Object.defineProperty(globalThis, 'document', origDocumentDesc);
    } else {
      delete (globalThis as Record<string, unknown>).document;
    }
  };
}

let activeDocRestore: (() => void) | null = null;
const activeScenes: ExploreSceneR67Access[] = [];

afterEach(() => {
  while (activeScenes.length > 0) {
    activeScenes.pop()?.dispose();
  }
  if (activeDocRestore !== null) {
    activeDocRestore();
    activeDocRestore = null;
  }
});

function createHeadlessExploreScene(initialState: RunState): ExploreSceneR67Access {
  if (activeDocRestore === null) {
    activeDocRestore = installMinimalCanvasDocument();
  }
  const scene = new ExploreScene();
  const access = scene as unknown as ExploreSceneR67Access;
  access.persistRun = false;
  access.runState = initialState;
  access.currentVm = projectRunStateToViewModel(initialState, { content: CONTENT_PACK });
  access.stageCtx = createRecordingCanvasContext().ctx;
  access.stageTexture = { refresh: () => {} };
  access.refreshViewModel();
  activeScenes.push(access);
  return access;
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  maxFloors: number,
  content: ContentPack,
): RunState {
  let state = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content,
    maxFloors,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    const ready: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(ready, { type: 'interact' }, content);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function findAdjacentMoveToTarget(
  dungeon: DungeonFloor,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const candidates: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: Direction }> = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const c of candidates) {
    const x = target.x + c.dx;
    const y = target.y + c.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall' &&
      !dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      return { from: { x, y }, dir: c.dir };
    }
  }
  throw new Error(`No walkable neighbor around (${target.x}, ${target.y})`);
}

function enterFirstBattle(seed = 67200): RunState {
  const run = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
    battleRewardMode: true,
    shrineChoiceMode: true,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved);
  expect(enc).toBeDefined();
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc!.pos);
  const staged: RunState = {
    ...run,
    dungeon: {
      ...run.dungeon,
      playerPos: from,
    },
  };
  const inBattle = step(staged, { type: 'move', dir }, CONTENT_PACK);
  expect(inBattle.phase).toBe('battle');
  expect(inBattle.battle).not.toBeNull();
  return inBattle;
}

function buildFloor5CustomBossPack(floor5BossEntries: readonly FloorEncounterEntry[]): ContentPack {
  const retained = CONTENT_PACK.encounters.filter(
    (entry) => !(entry.floorMin <= 5 && entry.floorMax >= 5 && (entry.tier === 'boss' || entry.tier === 'elite')),
  );
  return {
    ...CONTENT_PACK,
    encounters: [...retained, ...floor5BossEntries],
  };
}

// =============================================================================
// [R67-1][P1] pickWeightedSpeciesId Uniformity Check Uses Resolved Species ID
// =============================================================================

describe('[R67-1][P1] pickWeightedSpeciesId uniformity check uses resolved speciesId', () => {
  it('Case A: paired boss rows with different raw speciesId resolving to the same single boss lead burn ZERO extra RNG draws and produce identical floor state', () => {
    const wardenSlots = [
      { speciesId: 'ember_brazier', row: 'front' as const, levelScaleBp: 6100, extraShield: 6 },
      { speciesId: 'seal_edict', row: 'back' as const, levelScaleBp: 5200, extraShield: 3 },
    ];
    const singleRowPack = buildFloor5CustomBossPack([
      {
        floorMin: 5,
        floorMax: 5,
        tier: 'boss',
        speciesId: 'ember_brazier',
        encounterId: 'enc_f5_elite_warden_brazier',
        weight: 18,
        enemySlots: wardenSlots,
      },
    ]);
    const pairedRowPack = buildFloor5CustomBossPack([
      {
        floorMin: 5,
        floorMax: 5,
        tier: 'boss',
        speciesId: 'ember_brazier',
        encounterId: 'enc_f5_elite_warden_brazier',
        weight: 18,
        enemySlots: wardenSlots,
      },
      {
        floorMin: 5,
        floorMax: 5,
        tier: 'boss',
        speciesId: 'seal_edict',
        encounterId: 'enc_f5_elite_warden_brazier',
        weight: 18,
        enemySlots: wardenSlots,
      },
    ]);

    for (const seed of [67001, 67002, 67003]) {
      const singleFloor5 = descendToFloor(seed, 5, 5, singleRowPack);
      const pairedFloor5 = descendToFloor(seed, 5, 5, pairedRowPack);

      const singleBoss = singleFloor5.dungeon.encounters.find((e) => e.tier === 'boss');
      const pairedBoss = pairedFloor5.dungeon.encounters.find((e) => e.tier === 'boss');
      expect(singleBoss?.speciesId).toBe('ember_brazier');
      expect(pairedBoss?.speciesId).toBe('ember_brazier');

      // Uniform resolved boss lead must NOT burn a spurious cursor.nextInt draw
      expect(pairedFloor5.rngState).toEqual(singleFloor5.rngState);
      expect(pairedFloor5.dungeon).toEqual(singleFloor5.dungeon);
      expect(stateHash(pairedFloor5)).toBe(stateHash(singleFloor5));
    }
  });

  it('Case B: two distinct boss archetypes sharing the same raw speciesId roll via RNG and reach BOTH resolved boss leads across seeds', () => {
    const sharedRawIdPack = buildFloor5CustomBossPack([
      {
        floorMin: 5,
        floorMax: 5,
        tier: 'boss',
        speciesId: 'seal_edict',
        encounterId: 'enc_f5_elite_warden_brazier',
        weight: 10,
        enemySlots: [
          { speciesId: 'ember_brazier', row: 'front', levelScaleBp: 6100, extraShield: 6 },
          { speciesId: 'seal_edict', row: 'back', levelScaleBp: 5200, extraShield: 3 },
        ],
      },
      {
        floorMin: 5,
        floorMax: 5,
        tier: 'boss',
        speciesId: 'seal_edict',
        encounterId: 'enc_f5_elite_abyss_fume',
        weight: 10,
        enemySlots: [
          { speciesId: 'corrode_fume', row: 'front', levelScaleBp: 6100, extraShield: 6 },
          { speciesId: 'seal_edict', row: 'back', levelScaleBp: 5200, extraShield: 3 },
        ],
      },
    ]);

    const observedLeads = new Set<string>();
    for (let seed = 67100; seed < 67124; seed += 1) {
      const floor5 = descendToFloor(seed, 5, 5, sharedRawIdPack);
      const boss = floor5.dungeon.encounters.find((e) => e.tier === 'boss');
      expect(boss).toBeDefined();
      observedLeads.add(boss!.speciesId);
    }

    expect(observedLeads.has('ember_brazier')).toBe(true);
    expect(observedLeads.has('corrode_fume')).toBe(true);
    expect(observedLeads.size).toBe(2);
  });
});

// =============================================================================
// [R67-2][P1] handleUseSkill & handleAttemptPact Guard Non-Array battle.enemies
// =============================================================================

describe('[R67-2][P1] handleUseSkill & handleAttemptPact guard battle.enemies === null / non-array with explicit targetIndex', () => {
  it('returns target_index_out_of_bounds without throwing for use_skill when battle.enemies is null or non-array', () => {
    const battleState = enterFirstBattle(67201);
    const malformedEnemyLists: readonly unknown[] = [null, undefined, 42, 'corrupt', { length: 3 }];

    for (const badEnemies of malformedEnemyLists) {
      const corrupted: RunState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          enemies: badEnemies as unknown as BattleState['enemies'],
        },
      };

      const afterSkill = step(
        corrupted,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterSkill.tick).toBe(corrupted.tick + 1);
      expect(afterSkill.battle?.enemies).toEqual([]);
      expect(afterSkill.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: 'use_skill',
          reason: 'target_index_out_of_bounds',
        },
      ]);
    }
  });

  it('returns target_index_out_of_bounds without throwing for attempt_pact when battle.enemies is null or non-array', () => {
    const battleState = enterFirstBattle(67203);
    const malformedEnemyLists: readonly unknown[] = [null, undefined, 42, 'corrupt', { length: 3 }];

    for (const badEnemies of malformedEnemyLists) {
      const corrupted: RunState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          enemies: badEnemies as unknown as BattleState['enemies'],
        },
      };

      const afterPact = step(corrupted, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      expect(afterPact.tick).toBe(corrupted.tick + 1);
      expect(afterPact.battle?.enemies).toEqual([]);
      expect(afterPact.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: 'attempt_pact',
          reason: 'target_index_out_of_bounds',
        },
      ]);
    }
  });

  it('preserves sparse battle.enemies target remapping when battle.enemies is a valid array with holes', () => {
    const battleState = enterFirstBattle(67202);
    const realEnemy = battleState.battle!.enemies[0]!;
    const sparse: RunState = {
      ...battleState,
      battle: {
        ...battleState.battle!,
        enemies: [null as unknown as BattleState['enemies'][number], realEnemy],
      },
    };

    const hitHole = step(sparse, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(hitHole.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'target_fainted' },
    ]);

    const hitOob = step(sparse, { type: 'attempt_pact', targetIndex: 2 }, CONTENT_PACK);
    expect(hitOob.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'target_index_out_of_bounds' },
    ]);

    const hitLiving = step(sparse, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(hitLiving.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
  });
});

// =============================================================================
// [R67-3][P1] choose_reward Guards Null / Non-Array Offer relicIds
// =============================================================================

describe('[R67-3][P1] choose_reward safely guards null/non-array pendingBattleReward.relicIds & pendingShrineOffer.relicIds', () => {
  it('ignores invalid optionIndex (0 and null) without throwing and still allows skip (-1) on malformed pendingBattleReward', () => {
    const baseRun = createRun(67301, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      battleRewardMode: true,
      shrineChoiceMode: true,
    });
    const badRelicIdsList: readonly unknown[] = [null, undefined, 'bad_relic_string', 99, {}];

    for (const badRelicIds of badRelicIdsList) {
      const malformedOffer = {
        encounterId: 'enc-1-0',
        source: 'elite',
        relicIds: badRelicIds,
      } as unknown as BattleRewardOffer;
      const stateWithBadReward: RunState = {
        ...baseRun,
        pendingBattleReward: malformedOffer,
      };

      const afterZero = step(
        stateWithBadReward,
        { type: 'choose_reward', optionIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterZero.tick).toBe(stateWithBadReward.tick + 1);
      expect(afterZero.relics).toEqual(baseRun.relics);
      expect(afterZero.pendingBattleReward).toEqual(malformedOffer);
      expect(afterZero.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: 'choose_reward',
          reason: 'invalid_reward_option',
        },
      ]);

      const afterNullIdx = step(
        stateWithBadReward,
        { type: 'choose_reward', optionIndex: null as unknown as number },
        CONTENT_PACK,
      );
      expect(afterNullIdx.tick).toBe(stateWithBadReward.tick + 1);
      expect(afterNullIdx.relics).toEqual(baseRun.relics);
      expect(afterNullIdx.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: 'choose_reward',
          reason: 'invalid_reward_option',
        },
      ]);

      const afterSkip = step(
        stateWithBadReward,
        { type: 'choose_reward', optionIndex: -1 },
        CONTENT_PACK,
      );
      expect(afterSkip.tick).toBe(stateWithBadReward.tick + 1);
      expect(afterSkip.pendingBattleReward).toBeUndefined();
      expect(afterSkip.lastEvents).toEqual([
        {
          type: 'battle_reward_skipped',
          encounterId: 'enc-1-0',
          source: 'elite',
        },
      ]);
    }
  });

  it('ignores invalid optionIndex (0 and null) without throwing and still allows skip (-1) on malformed pendingShrineOffer', () => {
    const baseRun = createRun(67302, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      battleRewardMode: true,
      shrineChoiceMode: true,
    });
    const badRelicIdsList: readonly unknown[] = [null, undefined, 'bad_relic_string', 99, {}];

    for (const badRelicIds of badRelicIdsList) {
      const malformedOffer = {
        shrineId: 'shrine-1-0',
        relicIds: badRelicIds,
      } as unknown as ShrineOffer;
      const stateWithBadShrine: RunState = {
        ...baseRun,
        pendingShrineOffer: malformedOffer,
      };

      const afterZero = step(
        stateWithBadShrine,
        { type: 'choose_reward', optionIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterZero.tick).toBe(stateWithBadShrine.tick + 1);
      expect(afterZero.relics).toEqual(baseRun.relics);
      expect(afterZero.pendingShrineOffer).toEqual(malformedOffer);
      expect(afterZero.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: 'choose_reward',
          reason: 'invalid_shrine_offer_index',
        },
      ]);

      const afterNullIdx = step(
        stateWithBadShrine,
        { type: 'choose_reward', optionIndex: null as unknown as number },
        CONTENT_PACK,
      );
      expect(afterNullIdx.tick).toBe(stateWithBadShrine.tick + 1);
      expect(afterNullIdx.relics).toEqual(baseRun.relics);
      expect(afterNullIdx.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: 'choose_reward',
          reason: 'invalid_shrine_offer_index',
        },
      ]);

      const afterSkip = step(
        stateWithBadShrine,
        { type: 'choose_reward', optionIndex: -1 },
        CONTENT_PACK,
      );
      expect(afterSkip.tick).toBe(stateWithBadShrine.tick + 1);
      expect(afterSkip.pendingShrineOffer).toBeUndefined();
      expect(afterSkip.lastEvents).toEqual([{ type: 'reward_chosen', optionIndex: -1 }]);
    }

    // Valid battle reward & shrine offers remain claimable at optionIndex 0
    const firstRelicId = CONTENT_PACK.relics[0]!.id;
    const validBattleRewardState: RunState = {
      ...baseRun,
      pendingBattleReward: {
        encounterId: 'enc-1-0',
        source: 'elite',
        relicIds: [firstRelicId],
      },
    };
    const claimedBattle = step(
      validBattleRewardState,
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(claimedBattle.pendingBattleReward).toBeUndefined();
    expect(claimedBattle.relics.some((r) => r.id === firstRelicId)).toBe(true);

    const validShrineState: RunState = {
      ...baseRun,
      pendingShrineOffer: {
        shrineId: 'shrine-1-0',
        relicIds: [firstRelicId],
      },
    };
    const claimedShrine = step(
      validShrineState,
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(claimedShrine.pendingShrineOffer).toBeUndefined();
    expect(claimedShrine.relics.some((r) => r.id === firstRelicId)).toBe(true);
  });

  it('sanitizes malformed encounterId/source/shrineId symmetrically across battle_reward_claimed, battle_reward_skipped, and shrine_claimed events', () => {
    const baseRun = createRun(67303, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      battleRewardMode: true,
      shrineChoiceMode: true,
    });
    const firstRelicId = CONTENT_PACK.relics[0]!.id;

    const corruptBattleOffer = {
      encounterId: null,
      source: 'corrupt',
      relicIds: [firstRelicId],
    } as unknown as BattleRewardOffer;
    const stateWithCorruptBattleOffer: RunState = {
      ...baseRun,
      pendingBattleReward: corruptBattleOffer,
    };

    const claimed = step(
      stateWithCorruptBattleOffer,
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(claimed.pendingBattleReward).toBeUndefined();
    expect(claimed.lastEvents).toEqual([
      { type: 'reward_chosen', optionIndex: 0 },
      {
        type: 'battle_reward_claimed',
        encounterId: '',
        source: 'elite',
        relicId: firstRelicId,
      },
    ]);

    const skipped = step(
      stateWithCorruptBattleOffer,
      { type: 'choose_reward', optionIndex: -1 },
      CONTENT_PACK,
    );
    expect(skipped.pendingBattleReward).toBeUndefined();
    expect(skipped.lastEvents).toEqual([
      {
        type: 'battle_reward_skipped',
        encounterId: '',
        source: 'elite',
      },
    ]);

    const corruptShrineOffer = {
      shrineId: null,
      relicIds: [firstRelicId],
    } as unknown as ShrineOffer;
    const claimedShrine = step(
      { ...baseRun, pendingShrineOffer: corruptShrineOffer },
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(claimedShrine.pendingShrineOffer).toBeUndefined();
    expect(claimedShrine.lastEvents).toEqual([
      { type: 'reward_chosen', optionIndex: 0 },
      {
        type: 'shrine_claimed',
        shrineId: '',
        pos: claimedShrine.dungeon.playerPos,
      },
    ]);
  });
});

// =============================================================================
// [R67-6][P2] Battle Outro Dual-Hostility Breakdown Preserves Frozen Floor Hostility
// =============================================================================

describe('[R67-6][P2] Battle outro dual-hostility breakdown preserves frozen floorHostility after victory relief', () => {
  it('keeps frozen (层20+兽44) breakdown on primary foe status plate after -10 victory floorHostility relief instead of shifting relief onto 兽54', () => {
    const battleState = enterFirstBattle(67601);
    const primaryEnemy = battleState.battle!.enemies[0]!;
    const preVictoryBattleState: RunState = {
      ...battleState,
      floorHostility: 20,
      battle: {
        ...battleState.battle!,
        enemies: [
          { ...primaryEnemy, hostility: 44 },
          ...battleState.battle!.enemies.slice(1),
        ],
        pactTargetUid: primaryEnemy.uid,
        pactFactors: {
          ...battleState.battle!.pactFactors!,
          hostility: 64,
        },
      },
    };
    const preVictoryVm = projectRunStateToViewModel(preVictoryBattleState, {
      content: CONTENT_PACK,
    });
    expect(preVictoryVm.battle).not.toBeNull();
    expect(preVictoryVm.battle!.binding?.effectiveHostility).toBe(64);
    expect(preVictoryVm.battle!.binding?.breakdown.floorHostility).toBe(20);
    expect(preVictoryVm.battle!.binding?.breakdown.targetHostility).toBe(44);

    // Freeze outro battle view with dead primary foe (hp: 0) and without bossStage bar so drawEnemyStatusPlate renders
    const outroBattleView: BattleView = {
      ...preVictoryVm.battle!,
      bossStage: undefined,
      foes: preVictoryVm.battle!.foes.map((f) => ({ ...f, hp: 0 })),
    };

    // Simulate post-victory explore state where Boss victory (-10) relieved floorHostility from 20 -> 10
    const postVictoryState: RunState = {
      ...preVictoryBattleState,
      phase: 'explore',
      battle: null,
      floorHostility: 10,
    };
    const scene = createHeadlessExploreScene(postVictoryState);
    scene.battleOutroView = outroBattleView;
    expect(scene.currentVm.dungeon.floorHostility).toBe(10);

    const rec = createRecordingCanvasContext();
    scene.renderBattleStage(rec.ctx, outroBattleView, 1280, 720, false, null, false);

    expect(rec.texts).toContain('敌意 64');
    expect(rec.texts).toContain('(层20+兽44)');
    expect(rec.texts).not.toContain('(层10+兽54)');
  });

  it('preserves (层10+兽44) breakdown even when post-victory relief drops currentVm.dungeon.floorHostility all the way to 0', () => {
    const battleState = enterFirstBattle(67602);
    const primaryEnemy = battleState.battle!.enemies[0]!;
    const preVictoryBattleState: RunState = {
      ...battleState,
      floorHostility: 10,
      battle: {
        ...battleState.battle!,
        enemies: [
          { ...primaryEnemy, hostility: 44 },
          ...battleState.battle!.enemies.slice(1),
        ],
        pactTargetUid: primaryEnemy.uid,
        pactFactors: {
          ...battleState.battle!.pactFactors!,
          hostility: 54,
        },
      },
    };
    const preVictoryVm = projectRunStateToViewModel(preVictoryBattleState, {
      content: CONTENT_PACK,
    });
    const outroBattleView: BattleView = {
      ...preVictoryVm.battle!,
      bossStage: undefined,
      foes: preVictoryVm.battle!.foes.map((f) => ({ ...f, hp: 0 })),
    };

    const postVictoryState: RunState = {
      ...preVictoryBattleState,
      phase: 'explore',
      battle: null,
      floorHostility: 0,
    };
    const scene = createHeadlessExploreScene(postVictoryState);
    scene.battleOutroView = outroBattleView;
    expect(scene.currentVm.dungeon.floorHostility).toBe(0);

    const rec = createRecordingCanvasContext();
    scene.renderBattleStage(rec.ctx, outroBattleView, 1280, 720, false, null, false);

    expect(rec.texts).toContain('敌意 54');
    expect(rec.texts).toContain('(层10+兽44)');
  });

  it('falls back cleanly to currentVm.dungeon.floorHostility during outro when battle.binding.breakdown.floorHostility is absent or non-finite', () => {
    const battleState = enterFirstBattle(67603);
    const primaryEnemy = battleState.battle!.enemies[0]!;
    const stagedBattleState: RunState = {
      ...battleState,
      floorHostility: 12,
      battle: {
        ...battleState.battle!,
        enemies: [
          { ...primaryEnemy, hostility: 30 },
          ...battleState.battle!.enemies.slice(1),
        ],
        pactTargetUid: primaryEnemy.uid,
        pactFactors: {
          ...battleState.battle!.pactFactors!,
          hostility: 42,
        },
      },
    };
    const vm = projectRunStateToViewModel(stagedBattleState, { content: CONTENT_PACK });
    const battleWithoutFrozenFloor: BattleView = {
      ...vm.battle!,
      bossStage: undefined,
      binding: vm.battle!.binding
        ? {
            ...vm.battle!.binding,
            breakdown: {
              ...vm.battle!.binding.breakdown,
              floorHostility: undefined,
            },
          }
        : null,
    };

    const scene = createHeadlessExploreScene(stagedBattleState);
    scene.battleOutroView = battleWithoutFrozenFloor;
    const recUndefined = createRecordingCanvasContext();
    scene.renderBattleStage(recUndefined.ctx, battleWithoutFrozenFloor, 1280, 720, false, null, false);

    expect(recUndefined.texts).toContain('敌意 42');
    expect(recUndefined.texts).toContain('(层12+兽30)');

    const battleWithNaNFrozenFloor: BattleView = {
      ...battleWithoutFrozenFloor,
      binding: battleWithoutFrozenFloor.binding
        ? {
            ...battleWithoutFrozenFloor.binding,
            breakdown: {
              ...battleWithoutFrozenFloor.binding.breakdown,
              floorHostility: Number.NaN,
            },
          }
        : null,
    };
    scene.battleOutroView = battleWithNaNFrozenFloor;
    const recNaN = createRecordingCanvasContext();
    scene.renderBattleStage(recNaN.ctx, battleWithNaNFrozenFloor, 1280, 720, false, null, false);

    expect(recNaN.texts).toContain('敌意 42');
    expect(recNaN.texts).toContain('(层12+兽30)');
  });

  it('keeps active-battle negative floorHostility arithmetic intact (敌意 7, NOT 12) when binding.breakdown.floorHostility is clamped to 0', () => {
    let multiEnemyBattle: RunState | null = null;
    for (let seed = 67610; seed < 67640; seed += 1) {
      const candidate = enterFirstBattle(seed);
      if ((candidate.battle?.enemies.length ?? 0) >= 2) {
        multiEnemyBattle = candidate;
        break;
      }
    }
    expect(multiEnemyBattle).not.toBeNull();
    const negBattleState: RunState = {
      ...multiEnemyBattle!,
      floorHostility: -5,
      battle: {
        ...multiEnemyBattle!.battle!,
        enemies: multiEnemyBattle!.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hostility: 12 } : e,
        ),
      },
    };
    const scene = createHeadlessExploreScene(negBattleState);
    scene.battleOutroView = null;
    scene.selectedTargetIndex = 1;
    scene.hasManualTargetSelection = true;
    scene.refreshViewModel();

    expect(scene.currentVm.battle).not.toBeNull();
    expect(scene.currentVm.battle!.binding?.breakdown.floorHostility).toBe(0);
    expect(scene.currentVm.dungeon.floorHostility).toBe(-5);

    const recActiveNeg = createRecordingCanvasContext();
    scene.renderBattleStage(recActiveNeg.ctx, scene.currentVm.battle!, 1280, 720, false, null, false);

    expect(recActiveNeg.texts).toContain('敌意 7');
    expect(recActiveNeg.texts).not.toContain('敌意 12');
  });
});
