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
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  buildEnemyIntents,
  computePactFactors,
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
} from '../src/sim/battle/combat';
import { computeFleeHostilityDelta } from '../src/sim/battle/relics';
import { isBossPhaseLockedForPact } from '../src/sim/boss/mechanics';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Input,
  type Point,
  type RelicInstance,
  type RunState,
  type SecretRoomNode,
  type VaultNode,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796101200000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function findAdjacentMoveToTarget(
  dungeon: DungeonFloor,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  for (const d of DIRS) {
    const x = target.x - d.dx;
    const y = target.y - d.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall' &&
      !dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      return { from: { x, y }, dir: d.dir };
    }
  }
  throw new Error(`No walkable neighbor around (${target.x}, ${target.y})`);
}

function enterF5Boss(
  seed: number,
  bossSpeciesId: 'corrode_fume' | 'ember_brazier',
  party: readonly string[],
  options?: {
    readonly startingRelicIds?: readonly string[];
    readonly content?: ContentPack;
  },
): RunState {
  const pack = options?.content ?? CONTENT_PACK;
  let state = createRun(seed, {
    starterParty: party.map((speciesId) => ({ speciesId })),
    ...(options?.startingRelicIds !== undefined
      ? { startingRelicIds: options.startingRelicIds }
      : {}),
    content: pack,
    maxFloors: 5,
  });
  for (let floor = 1; floor < 5; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      pack,
    );
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No F5 boss encounter for seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: bossSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters, shrines },
      },
      { type: 'move', dir: d.dir },
      pack,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Failed to enter F5 ${bossSpeciesId} for seed=${String(seed)}`);
}

function buildSynthesizedF5AbyssFumeTurn2P3Save(
  start: RunState,
  overrides: {
    readonly damageDealt: number;
    readonly enemyShieldBroken: boolean;
    readonly brokenEnemyUids?: readonly string[];
    readonly activeIndex?: number;
    readonly partyMembers?: RunState['party']['members'];
    readonly lastEvent?: RunState['lastEvents'][number];
    readonly content?: ContentPack;
  },
): RunState {
  const pack = overrides.content ?? CONTENT_PACK;
  const battle = start.battle!;
  const boss = battle.enemies[0]!;
  const spec = BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume!;
  const p2Tr = spec.phaseTransitions[0]!;
  const p3Tr = spec.phaseTransitions[1]!;
  const p3Charge = spec.phaseCharges![3]!;
  const p3ThresholdHp = Math.max(1, Math.floor((boss.maxHp * spec.phaseThresholdsBp[1]!) / 10000));
  const summonBase = pack.species.find((sp) => sp.id === 'corrode_moss')!;
  const bossScale = boss.powerScaleBp ?? 10000;
  const summonScale = Math.max(
    1000,
    Math.floor((bossScale * p2Tr.summon!.scaleRatioBp + 5000) / 10000),
  );
  const summonUnit = {
    uid: 'enemy_summon_1_r68test0',
    speciesId: summonBase.id,
    element: summonBase.element,
    clan: summonBase.clan,
    row: 'back' as const,
    level: 5,
    hp: 20,
    maxHp: 20,
    shield: 0,
    atk: 6,
    def: 4,
    spd: 6,
    charge: 1,
    maxCharge: 3,
    weakness: 0,
    hostility: 20,
    skillIds: [...summonBase.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: summonScale,
  };
  const p3Boss = {
    ...boss,
    hp: p3ThresholdHp,
    shield: Math.max(p3Tr.shieldGain, p3Charge.chargeShieldGain),
    element: 'wood' as const,
    spd: boss.spd + p2Tr.spdDelta + p3Tr.spdDelta,
    def: boss.def + (p2Tr.defDelta ?? 0) + (p3Tr.defDelta ?? 0),
    skillIds: [...p3Tr.phaseSkillIds!],
  };
  const enemies3 = [p3Boss, battle.enemies[1]!, summonUnit];
  const bs3 = {
    ...battle.bossState!,
    phase: 3 as const,
    summonCount: 1,
    turnsSinceCharge: 0,
    charge: {
      ultimateId: p3Charge.ultimateId,
      element: p3Charge.element,
      targetRow: p3Charge.targetRow,
      basePower: p3Charge.basePower,
      pierceShield: p3Charge.pierceShield,
      remainingTurns: p3Charge.chargeTurns,
      totalTurns: p3Charge.chargeTurns,
      interruptKinds: [...p3Charge.interruptKinds],
      ...(p3Charge.interruptMinWeakness !== undefined
        ? { interruptMinWeakness: p3Charge.interruptMinWeakness }
        : {}),
      backlashDamageBp: p3Charge.backlashDamageBp,
      backlashWeakness: p3Charge.backlashWeakness,
      backlashVulnerable: p3Charge.backlashVulnerable,
      ...(p3Charge.applyCorrode !== undefined ? { applyCorrode: p3Charge.applyCorrode } : {}),
      ...(p3Charge.applyVulnerable !== undefined
        ? { applyVulnerable: p3Charge.applyVulnerable }
        : {}),
    },
  };
  const party = {
    ...start.party,
    activeIndex: overrides.activeIndex ?? start.party.activeIndex,
    members: overrides.partyMembers ?? start.party.members,
  };
  const intents3 = buildEnemyIntents(
    enemies3,
    party.members[party.activeIndex],
    2,
    pack,
    {},
    3,
    party.members,
    0,
    bs3,
  );
  const brokenEnemyUids =
    overrides.brokenEnemyUids !== undefined
      ? [...overrides.brokenEnemyUids]
      : overrides.enemyShieldBroken
        ? [boss.uid]
        : [];
  const pf3 = computePactFactors(
    p3Boss,
    party,
    start.floorHostility,
    true,
    overrides.enemyShieldBroken,
    3,
    pack,
    0,
    0,
    brokenEnemyUids,
    {},
    isBossPhaseLockedForPact(bs3, p3Boss),
  );
  return {
    ...start,
    party,
    codex: {
      ...start.codex,
      entries: {
        ...start.codex.entries,
        corrode_moss: {
          speciesId: 'corrode_moss',
          seenCount: Math.max(1, start.codex.entries['corrode_moss']?.seenCount ?? 0),
          pactedCount: start.codex.entries['corrode_moss']?.pactedCount ?? 0,
          discoveredAffixes: start.codex.entries['corrode_moss']?.discoveredAffixes ?? [],
        },
      },
    },
    stats: { ...start.stats, damageDealt: overrides.damageDealt },
    battle: {
      ...battle,
      turn: 2,
      enemies: enemies3,
      enemyIntents: intents3,
      enemyShieldBroken: overrides.enemyShieldBroken,
      ...(overrides.enemyShieldBroken || overrides.brokenEnemyUids !== undefined
        ? { brokenEnemyUids }
        : {}),
      bossState: bs3,
      pactFactors: pf3,
    },
    lastEvents: [
      overrides.lastEvent ?? { type: 'fled', succeeded: false, hostilityDelta: 0 },
    ],
  };
}

function enterFirstNormalBattle(seed = 68100): RunState {
  const run = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  expect(enc).toBeDefined();
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc!.pos);
  const inBattle = step(
    {
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: from,
      },
    },
    { type: 'move', dir },
    CONTENT_PACK,
  );
  expect(inBattle.phase).toBe('battle');
  expect(inBattle.battle).not.toBeNull();
  return inBattle;
}

interface ExploreSceneTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  battleOutroHideFoePlate: boolean;
  boundOutroConvergeRemainingSec: number;
  battleTurnCadenceRemainingSec: number;
  storedMotionChoice: 'auto' | 'full' | 'reduced' | 'calm';
  osReducedMotion: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  isPreview: boolean;
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh: () => void } | null;
  persistRun: boolean;
  vfx: { clear: () => void; [key: string]: unknown };
  audio: { stopAllSfx?: () => void; [key: string]: unknown };
  refreshViewModel(): void;
  getBattleTurnCadenceSec(): number;
  canInteractWithExploreStage(): boolean;
  syncMotionStimulusMode(): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
    entrance?: unknown,
    isWarmup?: boolean,
  ): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
  ): void;
  dispose(): void;
}

function createNoopCanvasContext(): CanvasRenderingContext2D {
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  return {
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
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 8 }),
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  } as unknown as CanvasRenderingContext2D;
}

const origDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');

function installMinimalCanvasDocument(): () => void {
  const fakeDoc = {
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' ? createNoopCanvasContext() : null),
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
const activeScenes: ExploreSceneTestAccess[] = [];

afterEach(() => {
  while (activeScenes.length > 0) {
    activeScenes.pop()?.dispose();
  }
  if (activeDocRestore !== null) {
    activeDocRestore();
    activeDocRestore = null;
  }
});

function createHeadlessExploreScene(initialState: RunState): ExploreSceneTestAccess {
  if (activeDocRestore === null) {
    activeDocRestore = installMinimalCanvasDocument();
  }
  const scene = new ExploreScene();
  const access = scene as unknown as ExploreSceneTestAccess;
  access.persistRun = false;
  access.runState = initialState;
  access.currentVm = projectRunStateToViewModel(initialState, { content: CONTENT_PACK });
  access.stageCtx = createNoopCanvasContext();
  access.stageTexture = { refresh: () => {} };
  access.refreshViewModel();
  activeScenes.push(access);
  return access;
}

// =============================================================================
// [R68-1][P1] partyCanTriggerMultiBossPhaseOnTurn1 & legal 5F boss saves
// =============================================================================

describe('[R68-1][P1] legal Turn-1 Phase-3 5F boss saves + Turn-2 non-advancing events', () => {
  it('accepts genuine f5_abyss_fume Turn-1 P1->P2->P3 via echo_well echo_ripple EOT discharge followed by Turn-2 flee / action_ignored', () => {
    const start = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_rust']);
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0 ? { ...m, atk: 500, maxHp: 500, hp: 500 } : m,
        ),
      },
    };
    const t2 = step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(t2.phase).toBe('battle');
    expect(t2.battle?.turn).toBe(2);
    expect(t2.battle?.bossState?.phase).toBe(3);

    const t2Flee = step(t2, { type: 'flee' }, CONTENT_PACK);
    expect(t2Flee.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);
    const fleeStore = new MemoryStorage();
    writeHashValidSave(fleeStore, t2Flee);
    expect(loadRunSave(fleeStore).status).toBe('ok');

    const t2Ignored = step(t2, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(t2Ignored.lastEvents[0]?.type).toBe('action_ignored');
    const ignoredStore = new MemoryStorage();
    writeHashValidSave(ignoredStore, t2Ignored);
    expect(loadRunSave(ignoredStore).status).toBe('ok');
  });

  it('accepts genuine f5_warden_brazier Turn-1 P1->P2->P3 via echo_well echo_ripple EOT discharge followed by Turn-2 flee', () => {
    const start = enterF5Boss(20002, 'ember_brazier', ['echo_well', 'seal_stele']);
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0 ? { ...m, atk: 700, maxHp: 600, hp: 600 } : m,
        ),
      },
    };
    const t2 = step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(t2.phase).toBe('battle');
    expect(t2.battle?.turn).toBe(2);
    expect(t2.battle?.bossState?.phase).toBe(3);

    const t2Flee = step(t2, { type: 'flee' }, CONTENT_PACK);
    expect(t2Flee.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);
    const storage = new MemoryStorage();
    writeHashValidSave(storage, t2Flee);
    expect(loadRunSave(storage).status).toBe('ok');
  });

  it('accepts Turn-2 Phase-3 non-advancing save when the Turn-1 lead with on_turn_end damage fainted and promoted a passive-less bench unit (seal_stele)', () => {
    const start = enterF5Boss(20001, 'corrode_fume', ['echo_eave', 'seal_stele']);
    const faintedLeadMembers = start.party.members.map((m, i) =>
      i === 0
        ? { ...m, hp: 0, shield: 0, row: 'back' as const }
        : { ...m, row: 'front' as const },
    );
    const save = buildSynthesizedF5AbyssFumeTurn2P3Save(start, {
      damageDealt: 60,
      enemyShieldBroken: true,
      activeIndex: 1,
      partyMembers: faintedLeadMembers,
    });
    const storage = new MemoryStorage();
    writeHashValidSave(storage, save);
    expect(loadRunSave(storage).status).toBe('ok');
  });

  it('accepts Turn-2 Phase-3 non-advancing save for on_break HP-damage passive (ember_locust), corrode DoT skill (corrode_rust), and custom corrode relic', () => {
    // 1. on_break HP-damage passive (ember_locust: uni_root_crack)
    const breakStart = enterF5Boss(20001, 'corrode_fume', ['ember_locust', 'seal_stele']);
    const breakSave = buildSynthesizedF5AbyssFumeTurn2P3Save(breakStart, {
      damageDealt: 60,
      enemyShieldBroken: true,
    });
    const breakStore = new MemoryStorage();
    writeHashValidSave(breakStore, breakSave);
    expect(loadRunSave(breakStore).status).toBe('ok');

    // 2. corrode DoT active skill (corrode_rust: corrode_rend)
    const corrodeStart = enterF5Boss(20001, 'corrode_fume', ['corrode_rust', 'seal_stele']);
    const corrodeSave = buildSynthesizedF5AbyssFumeTurn2P3Save(corrodeStart, {
      damageDealt: 60,
      enemyShieldBroken: true,
    });
    const corrodeStore = new MemoryStorage();
    writeHashValidSave(corrodeStore, corrodeSave);
    expect(loadRunSave(corrodeStore).status).toBe('ok');

    // 3. Unconditional enemy-corrode relic with otherwise plain seal_stele party
    const customRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [
        ...CONTENT_PACK.relics,
        {
          id: 'relic_test_r68_eot_corrode',
          name: 'Test Corrode Censer',
          description: 'Applies 1 corrode to enemy on hit.',
          category: 'combat',
          rarity: 'common',
          synergyTags: ['corrode'],
          upsideSummary: '+1 corrode on hit',
          downsideSummary: 'none',
          effects: [
            {
              hook: 'on_hit',
              op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
            },
          ],
        },
      ],
    };
    const relicStart = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], {
      content: customRelicPack,
    });
    const relicSave = buildSynthesizedF5AbyssFumeTurn2P3Save(
      {
        ...relicStart,
        relics: [
          {
            id: 'relic_test_r68_eot_corrode',
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
      },
      {
        damageDealt: 60,
        enemyShieldBroken: true,
        content: customRelicPack,
      },
    );
    const relicStore = new MemoryStorage();
    writeHashValidSave(relicStore, relicSave);
    expect(loadRunSave(relicStore, { content: customRelicPack }).status).toBe('ok');
  });

  it('still rejects forged Turn-2 Phase-3 saves with plain non-echo/non-corrode/non-passive party (even with forged enemyShieldBroken) or unbroken P2 shield without pierceShield', () => {
    // Plain party: seal_stele + seal_ink have zero on_enter/on_turn_end/on_hit/on_break HP damage, zero echoRatioBp, zero corrode
    const plainStart = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink']);
    const forgedPlain = buildSynthesizedF5AbyssFumeTurn2P3Save(plainStart, {
      damageDealt: 500,
      enemyShieldBroken: true,
    });
    const plainStore = new MemoryStorage();
    writeHashValidSave(plainStore, forgedPlain);
    expect(loadRunSave(plainStore).status).toBe('corrupted');

    // Echo party without pierceShield forging Phase 3 while enemyShieldBroken is still false
    const echoStart = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_rust']);
    const forgedUnbroken = buildSynthesizedF5AbyssFumeTurn2P3Save(echoStart, {
      damageDealt: 100,
      enemyShieldBroken: false,
    });
    const unbrokenStore = new MemoryStorage();
    writeHashValidSave(unbrokenStore, forgedUnbroken);
    expect(loadRunSave(unbrokenStore).status).toBe('corrupted');
  });

  it('[P2-1] rejects unbroken P2 shield bypass via failed pact (pactsSucceeded===0, enemyEnrageStacks===1) or non-replacing append (members.length < 3)', () => {
    // 1. Failed pact on 3-member party (pactAttempts: 1, pactsSucceeded: 0, enemyEnrageStacks: 1, floorHostility + 5)
    const start3 = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_rust']);
    const base3 = buildSynthesizedF5AbyssFumeTurn2P3Save(start3, {
      damageDealt: 100,
      enemyShieldBroken: false,
    });
    const enragedHostility = base3.floorHostility + 5;
    const boss3 = base3.battle!.enemies[0]!;
    const pfFailedPact = computePactFactors(
      boss3,
      base3.party,
      enragedHostility,
      true,
      false,
      base3.battle!.enemies.filter((e) => e.hp > 0).length,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
      isBossPhaseLockedForPact(base3.battle!.bossState!, boss3),
    );
    const failedPactBypass: RunState = {
      ...base3,
      floorHostility: enragedHostility,
      stats: { ...base3.stats, pactsAttempted: 1, pactsSucceeded: 0 },
      battle: {
        ...base3.battle!,
        pactAttempts: 1,
        enemyEnrageStacks: 1,
        pactFactors: pfFailedPact,
      },
    };
    const failedPactStore = new MemoryStorage();
    writeHashValidSave(failedPactStore, failedPactBypass);
    expect(loadRunSave(failedPactStore).status).toBe('corrupted');

    // 2. Non-replacing pact append when members.length < 3 (cannot have replaced a Turn-1 pierceShield unit)
    const start2 = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele']);
    const base2 = buildSynthesizedF5AbyssFumeTurn2P3Save(start2, {
      damageDealt: 100,
      enemyShieldBroken: false,
    });
    const nonReplacingBypass: RunState = {
      ...base2,
      stats: { ...base2.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      battle: {
        ...base2.battle!,
        pactAttempts: 1,
        enemyEnrageStacks: 0,
      },
    };
    const nonReplacingStore = new MemoryStorage();
    writeHashValidSave(nonReplacingStore, nonReplacingBypass);
    expect(loadRunSave(nonReplacingStore).status).toBe('corrupted');
  });
});

// =============================================================================
// [R68-2a][P1] ExploreScene.resolveBattleUnits null / sparse array safety
// =============================================================================

describe('[R68-2a][P1] ExploreScene.resolveBattleUnits tolerates null/undefined/sparse allies and foes', () => {
  it('renders battle stage without throwing when battle.allies or battle.foes contain null, undefined, or sparse holes', () => {
    const battleRun = enterFirstNormalBattle(68201);
    const scene = createHeadlessExploreScene(battleRun);
    const baseBattle = scene.currentVm.battle!;
    expect(baseBattle).not.toBeNull();
    const validAlly = baseBattle.allies[0]!;
    const validFoe = baseBattle.foes[0]!;
    const ctx = createNoopCanvasContext();

    const sparseAllies = new Array<UnitView>(2);
    sparseAllies[1] = validAlly;
    const sparseFoes = new Array<UnitView>(2);
    sparseFoes[1] = validFoe;

    const cases: readonly BattleView[] = [
      { ...baseBattle, allies: [null, validAlly] as unknown as readonly UnitView[] },
      { ...baseBattle, allies: [null, undefined] as unknown as readonly UnitView[] },
      { ...baseBattle, allies: sparseAllies },
      { ...baseBattle, foes: [null, validFoe] as unknown as readonly UnitView[] },
      { ...baseBattle, foes: [null, undefined] as unknown as readonly UnitView[] },
      {
        ...baseBattle,
        foes: [null, { ...validFoe, hp: 0, isActive: false }] as unknown as readonly UnitView[],
      },
      { ...baseBattle, foes: sparseFoes },
      {
        ...baseBattle,
        allies: [null, undefined] as unknown as readonly UnitView[],
        foes: [null, undefined] as unknown as readonly UnitView[],
      },
    ];

    for (const mutated of cases) {
      expect(() => scene.renderBattleStage(ctx, mutated, 1280, 720, false, undefined, true)).not.toThrow();
    }
  });
});

// =============================================================================
// [R68-3][P1] Malformed state.battle in step/combat & relics: null on flee
// =============================================================================

describe('[R68-3][P1] guards malformed state.battle and relics: null during battle actions', () => {
  it('returns action_ignored and valid stateHash without throwing when phase==="battle" has battle = undefined | "corrupt" | []', () => {
    const battleBase = enterFirstNormalBattle(68301);
    const badBattles: readonly unknown[] = [undefined, 'corrupt', []];
    const inputs: readonly Input[] = [
      { type: 'use_skill', skillIndex: 0 },
      { type: 'attempt_pact' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'flee' },
    ];

    for (const badBattle of badBattles) {
      const corruptedState = {
        ...battleBase,
        battle: badBattle as unknown as BattleState | null,
      };
      for (const input of inputs) {
        const next = step(corruptedState, input, CONTENT_PACK);
        expect(next.lastEvents).toHaveLength(1);
        expect(next.lastEvents[0]?.type).toBe('action_ignored');
        if (next.lastEvents[0]?.type === 'action_ignored') {
          expect(next.lastEvents[0].reason).toBe('not_in_battle_phase');
        }
        expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
      }

      // Direct combat.ts handler safety
      expect(() =>
        handleUseSkill(corruptedState, { type: 'use_skill', skillIndex: 0 }, battleBase.tick + 1, CONTENT_PACK),
      ).not.toThrow();
      expect(() =>
        handleAttemptPact(corruptedState, { type: 'attempt_pact' }, battleBase.tick + 1, CONTENT_PACK),
      ).not.toThrow();
      expect(() =>
        handleBattleSwitch(corruptedState, 1, battleBase.tick + 1, CONTENT_PACK),
      ).not.toThrow();
    }
  });

  it('does not throw when fleeing with state.relics === null (step & computeFleeHostilityDelta)', () => {
    const battleBase = enterFirstNormalBattle(68302);
    expect(computeFleeHostilityDelta(10, null as unknown as readonly RelicInstance[], CONTENT_PACK)).toBe(10);

    const nullRelicsBattle: RunState = {
      ...battleBase,
      relics: null as unknown as readonly RelicInstance[],
    };
    const fled = step(nullRelicsBattle, { type: 'flee' }, CONTENT_PACK);
    expect(fled.phase).toBe('explore');
    expect(fled.battle).toBeNull();
    expect(fled.lastEvents.some((ev) => ev.type === 'fled' && ev.succeeded === true)).toBe(true);
    expect(stateHash(fled)).toMatch(/^[0-9a-f]{32}$/);
  });
});

// =============================================================================
// [R68-4][P2] pact_resolved contradiction & clear_adds strict cross-validation
// =============================================================================

describe('[R68-4][P2] rejects contradictory pact_resolved and forged pact-based clear_adds', () => {
  it('rejects contradictory pact_resolved { succeeded: true, enraged: true } in isValidSimEvent', () => {
    const start = enterFirstNormalBattle(68401);
    const enemy = start.battle!.enemies[0]!;
    const contradictory: RunState = {
      ...start,
      stats: { ...start.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      battle: { ...start.battle!, pactAttempts: 1 },
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: enemy.speciesId,
          targetUid: enemy.uid,
          chanceBp: 5000,
        },
        {
          type: 'pact_resolved',
          speciesId: enemy.speciesId,
          succeeded: true,
          chanceBp: 5000,
          enraged: true,
        },
      ],
    };
    const storage = new MemoryStorage();
    writeHashValidSave(storage, contradictory);
    expect(loadRunSave(storage).status).toBe('corrupted');
  });

  it('requires preceding pact_attempted, enraged===false, and own-property codex pactedCount>=1 for pact-based clear_adds while accepting genuine add-pact clear_adds', () => {
    // Build genuine T3 counter_element interrupt where escort corrode_abyss died on T1 (hp:0, shield:0)
    const rawW = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'echo_well', 'corrode_rust']);
    const startW: RunState = {
      ...rawW,
      party: {
        ...rawW.party,
        members: rawW.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 260, maxHp: 300, hp: 300 } : { ...m, maxHp: 300, hp: 300 },
        ),
      },
    };
    const t2W = step(startW, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    const t3Switched = step(t2W, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const t3W = step(t3Switched, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const intIdx = t3W.lastEvents.findIndex((ev) => ev.type === 'boss_charge_interrupted');
    expect(intIdx).toBeGreaterThanOrEqual(0);
    const intEv = t3W.lastEvents[intIdx] as Extract<
      RunState['lastEvents'][number],
      { readonly type: 'boss_charge_interrupted' }
    >;
    const deadAdd = t3W.battle!.enemies[1]!;
    expect(deadAdd.hp).toBe(0);
    expect(deadAdd.shield).toBe(0);

    // 1. Missing preceding pact_attempted (even with stats >= 1 and codex pactedCount >= 1!)
    const missingAttempt: RunState = {
      ...t3W,
      stats: { ...t3W.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      battle: { ...t3W.battle!, pactAttempts: 1 },
      codex: {
        ...t3W.codex,
        entries: {
          ...t3W.codex.entries,
          [deadAdd.speciesId]: {
            speciesId: deadAdd.speciesId,
            seenCount: Math.max(1, t3W.codex.entries[deadAdd.speciesId]?.seenCount ?? 1),
            pactedCount: 1,
            discoveredAffixes: t3W.codex.entries[deadAdd.speciesId]?.discoveredAffixes ?? [],
          },
        },
      },
      lastEvents: [
        ...t3W.lastEvents.slice(0, intIdx),
        {
          type: 'pact_resolved',
          speciesId: deadAdd.speciesId,
          succeeded: true,
          chanceBp: 8000,
          enraged: false,
        },
        { ...intEv, reason: 'clear_adds' },
        ...t3W.lastEvents.slice(intIdx + 1),
      ],
    };
    const store1 = new MemoryStorage();
    writeHashValidSave(store1, missingAttempt);
    expect(loadRunSave(store1).status).toBe('corrupted');

    // 2. Matching pact_attempted present, but codex.entries[speciesId].pactedCount === 0!
    const zeroCodexPact: RunState = {
      ...t3W,
      stats: { ...t3W.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      battle: { ...t3W.battle!, pactAttempts: 1 },
      codex: {
        ...t3W.codex,
        entries: {
          ...t3W.codex.entries,
          [deadAdd.speciesId]: {
            speciesId: deadAdd.speciesId,
            seenCount: Math.max(1, t3W.codex.entries[deadAdd.speciesId]?.seenCount ?? 1),
            pactedCount: 0,
            discoveredAffixes: t3W.codex.entries[deadAdd.speciesId]?.discoveredAffixes ?? [],
          },
        },
      },
      lastEvents: [
        ...t3W.lastEvents.slice(0, intIdx),
        {
          type: 'pact_attempted',
          speciesId: deadAdd.speciesId,
          targetUid: deadAdd.uid,
          chanceBp: 8000,
        },
        {
          type: 'pact_resolved',
          speciesId: deadAdd.speciesId,
          succeeded: true,
          chanceBp: 8000,
          enraged: false,
        },
        { ...intEv, reason: 'clear_adds' },
        ...t3W.lastEvents.slice(intIdx + 1),
      ],
    };
    const store2 = new MemoryStorage();
    writeHashValidSave(store2, zeroCodexPact);
    expect(loadRunSave(store2).status).toBe('corrupted');

    // 3. Mismatched pact_attempted speciesId
    const wrongAttemptSpecies: RunState = {
      ...missingAttempt,
      lastEvents: [
        ...t3W.lastEvents.slice(0, intIdx),
        {
          type: 'pact_attempted',
          speciesId: 'echo_eave',
          targetUid: deadAdd.uid,
          chanceBp: 8000,
        },
        {
          type: 'pact_resolved',
          speciesId: deadAdd.speciesId,
          succeeded: true,
          chanceBp: 8000,
          enraged: false,
        },
        { ...intEv, reason: 'clear_adds' },
        ...t3W.lastEvents.slice(intIdx + 1),
      ],
    };
    const store3 = new MemoryStorage();
    writeHashValidSave(store3, wrongAttemptSpecies);
    expect(loadRunSave(store3).status).toBe('corrupted');

    // 4. Positive control: genuine add-pact clear_adds MUST load 'ok'
    const pactStart = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele']);
    const pactT2 = step(pactStart, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(pactT2.battle?.bossState?.charge).not.toBeNull();
    let genuineAddPactState: RunState | null = null;
    for (let lane = 1; lane <= 40; lane += 1) {
      const cand = step(
        {
          ...pactT2,
          rngState: [lane, lane * 3 + 1, lane * 7 + 2, lane * 11 + 3],
          floorHostility: 0,
          battle: {
            ...pactT2.battle!,
            enemies: pactT2.battle!.enemies.map((e, idx) =>
              idx === 1 ? { ...e, hp: 10, shield: 0, weakness: 5, hostility: 0 } : e,
            ),
          },
        },
        { type: 'attempt_pact', targetIndex: 1 },
        CONTENT_PACK,
      );
      if (
        cand.phase === 'battle' &&
        cand.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds')
      ) {
        genuineAddPactState = cand;
        break;
      }
    }
    expect(genuineAddPactState).not.toBeNull();
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, genuineAddPactState!);
    expect(loadRunSave(okStore).status).toBe('ok');

    // 5. Removing ONLY pact_attempted from the proven-valid genuineAddPactState MUST be rejected
    const strippedAttempt: RunState = {
      ...genuineAddPactState!,
      lastEvents: genuineAddPactState!.lastEvents.filter((ev) => ev.type !== 'pact_attempted'),
    };
    const store4 = new MemoryStorage();
    writeHashValidSave(store4, strippedAttempt);
    expect(loadRunSave(store4).status).toBe('corrupted');

    // 6. Mutating ONLY pact_attempted.speciesId on the proven-valid genuineAddPactState MUST be rejected
    const mismatchedAttempt: RunState = {
      ...genuineAddPactState!,
      lastEvents: genuineAddPactState!.lastEvents.map((ev) =>
        ev.type === 'pact_attempted' ? { ...ev, speciesId: 'echo_eave' } : ev,
      ),
    };
    const store5 = new MemoryStorage();
    writeHashValidSave(store5, mismatchedAttempt);
    expect(loadRunSave(store5).status).toBe('corrupted');

    // 7. Reordering pact_attempted AFTER pact_resolved on the proven-valid genuineAddPactState MUST be rejected
    const attIdx = genuineAddPactState!.lastEvents.findIndex((ev) => ev.type === 'pact_attempted');
    const resIdx = genuineAddPactState!.lastEvents.findIndex((ev) => ev.type === 'pact_resolved');
    expect(attIdx).toBeGreaterThanOrEqual(0);
    expect(resIdx).toBeGreaterThan(attIdx);
    const reorderedEvents = [...genuineAddPactState!.lastEvents];
    const [attEv] = reorderedEvents.splice(attIdx, 1);
    reorderedEvents.splice(resIdx, 0, attEv!);
    const store6 = new MemoryStorage();
    writeHashValidSave(store6, { ...genuineAddPactState!, lastEvents: reorderedEvents });
    expect(loadRunSave(store6).status).toBe('corrupted');
  });
});

// =============================================================================
// [R69-4b][P1] state.relics === null in claimSecretRoom, handleChooseVault, applyShrineBlessing
// =============================================================================

describe('[R69-4b][P1] normalizes non-array state.relics in secret rooms, vaults, and shrine blessings', () => {
  it('claims lore_vault and relic_cache secret rooms cleanly when state.relics is null', () => {
    for (const kind of ['lore_vault', 'relic_cache'] as const) {
      const base = createRun(69401, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        secretRoomMode: true,
      });
      const pos = base.dungeon.playerPos;
      const room: SecretRoomNode = {
        id: `sr_r69_${kind}`,
        kind,
        pos,
        crackedWallPos: { x: Math.max(0, pos.x - 1), y: pos.y },
        chamberTiles: [pos],
        revealed: true,
        claimed: false,
      };
      const staged: RunState = {
        ...base,
        secretRoomMode: true,
        relics: null as unknown as readonly RelicInstance[],
        dungeon: {
          ...base.dungeon,
          encounters: base.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: base.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
          secretRooms: [room],
        },
      };
      const next = step(staged, { type: 'interact' }, CONTENT_PACK);
      expect(Array.isArray(next.relics)).toBe(true);
      expect(next.relics.length).toBe(1);
      expect(next.lastEvents.some((ev) => ev.type === 'secret_room_claimed' && ev.kind === kind)).toBe(true);
      expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('resolves choose_vault cleanly when state.relics is null', () => {
    const base = createRun(69402, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      vaultMode: true,
    });
    const pos = base.dungeon.playerPos;
    const vault: VaultNode = {
      id: 'vault_r69_test',
      pos,
      opened: false,
      alertRadius: 4,
    };
    const staged: RunState = {
      ...base,
      vaultMode: true,
      pendingVaultId: vault.id,
      relics: null as unknown as readonly RelicInstance[],
      dungeon: {
        ...base.dungeon,
        encounters: base.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        vaults: [vault],
      },
    };
    const next = step(staged, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);
    expect(Array.isArray(next.relics)).toBe(true);
    expect(next.relics.length).toBe(1);
    expect(next.pendingVaultId).toBeUndefined();
    expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('applies direct shrine blessing cleanly when state.relics is null', () => {
    const base = createRun(69403, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: false,
    });
    const shrine = base.dungeon.shrines[0];
    expect(shrine).toBeDefined();
    const staged: RunState = {
      ...base,
      relics: null as unknown as readonly RelicInstance[],
      dungeon: {
        ...base.dungeon,
        playerPos: shrine!.pos,
        encounters: base.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        shrines: base.dungeon.shrines.map((s) =>
          s.id === shrine!.id ? { ...s, claimed: false } : { ...s, claimed: true },
        ),
      },
    };
    const next = step(staged, { type: 'interact' }, CONTENT_PACK);
    expect(Array.isArray(next.relics)).toBe(true);
    expect(next.relics.length).toBe(1);
    expect(next.lastEvents.some((ev) => ev.type === 'shrine_claimed')).toBe(true);
    expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('[P2-2] compacts sparse-array holes in state.relics across secret rooms (relic_cache & lore_vault), choose_vault, and direct shrine blessing so saveRunState/loadRunSave succeed', () => {
    const validRelic: RelicInstance = {
      id: CONTENT_PACK.relics[0]!.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    const makeSparseRelics = (): readonly RelicInstance[] => {
      const sp = new Array<RelicInstance>(2);
      sp[1] = validRelic;
      return sp;
    };
    const assertCompactTwoRelics = (relics: readonly RelicInstance[]): void => {
      expect(Array.isArray(relics)).toBe(true);
      expect(relics).toHaveLength(2);
      expect(0 in relics).toBe(true);
      expect(1 in relics).toBe(true);
      expect(relics[0]).toEqual(validRelic);
      expect(relics[1]).toBeDefined();
      expect(relics.every((r) => r != null && typeof r.id === 'string')).toBe(true);
    };

    // 1. Direct shrine blessing with genuinely generated floor -> full saveRunState / loadRunSave round-trip
    const shrineBase = createRun(69404, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: false,
    });
    const shrine = shrineBase.dungeon.shrines[0]!;
    expect(shrine).toBeDefined();
    const shrineNext = step(
      {
        ...shrineBase,
        relics: makeSparseRelics(),
        dungeon: {
          ...shrineBase.dungeon,
          playerPos: shrine.pos,
          encounters: shrineBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: shrineBase.dungeon.shrines.map((s) =>
            s.id === shrine.id ? { ...s, claimed: false } : { ...s, claimed: true },
          ),
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
    assertCompactTwoRelics(shrineNext.relics);
    const shrineStore = new MemoryStorage();
    expect(saveRunState(shrineNext, shrineStore).ok).toBe(true);
    expect(loadRunSave(shrineStore).status).toBe('ok');

    // 2. Secret room relic_cache & lore_vault
    for (const kind of ['relic_cache', 'lore_vault'] as const) {
      const srBase = createRun(69405, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        secretRoomMode: true,
      });
      const pos = srBase.dungeon.playerPos;
      const room: SecretRoomNode = {
        id: `sr_r69_sparse_${kind}`,
        kind,
        pos,
        crackedWallPos: { x: Math.max(0, pos.x - 1), y: pos.y },
        chamberTiles: [pos],
        revealed: true,
        claimed: false,
      };
      const srNext = step(
        {
          ...srBase,
          secretRoomMode: true,
          relics: makeSparseRelics(),
          dungeon: {
            ...srBase.dungeon,
            encounters: srBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
            shrines: srBase.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
            secretRooms: [room],
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
      assertCompactTwoRelics(srNext.relics);
      expect(JSON.parse(JSON.stringify(srNext.relics)).every((r: unknown) => r !== null)).toBe(true);
    }

    // 3. Vault choose_vault with genuinely generated vault -> full saveRunState / loadRunSave round-trip
    let vaultBase: RunState | null = null;
    for (let seed = 69410; seed < 69440; seed += 1) {
      const cand = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        vaultMode: true,
      });
      if ((cand.dungeon.vaults?.length ?? 0) > 0) {
        vaultBase = cand;
        break;
      }
    }
    expect(vaultBase).not.toBeNull();
    const realVault = vaultBase!.dungeon.vaults![0]!;
    const vaultMove = findAdjacentMoveToTarget(vaultBase!.dungeon, realVault.pos);
    const atVault = step(
      {
        ...vaultBase!,
        dungeon: {
          ...vaultBase!.dungeon,
          playerPos: vaultMove.from,
          encounters: vaultBase!.dungeon.encounters.map((e) =>
            e.tier === 'boss' ? e : { ...e, resolved: true },
          ),
        },
      },
      { type: 'move', dir: vaultMove.dir },
      CONTENT_PACK,
    );
    expect(atVault.pendingVaultId).toBe(realVault.id);
    const vaultNext = step(
      {
        ...atVault,
        relics: makeSparseRelics(),
      },
      { type: 'choose_vault', choice: 'skim' },
      CONTENT_PACK,
    );
    assertCompactTwoRelics(vaultNext.relics);
    const vaultStore = new MemoryStorage();
    expect(saveRunState(vaultNext, vaultStore).ok).toBe(true);
    expect(loadRunSave(vaultStore).status).toBe('ok');
  });
});

// =============================================================================
// [R69-1][P1] ExploreScene.updatePresentationState clears VFX & stops SFX on direct explore->victory / explore->gameover
// =============================================================================

describe('[R69-1][P1] updatePresentationState clears VFX and stops SFX on direct terminal-phase transitions', () => {
  it('calls vfx.clear() and audio.stopAllSfx() on explore -> victory and explore -> gameover when hadBattleOrOutro is false', () => {
    const exploreRun = createRun(69101, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const scene = createHeadlessExploreScene(exploreRun);
    const vfxClearSpy = vi.spyOn(scene.vfx, 'clear');
    const stopAllSfxSpy = vi.spyOn(scene.audio as { stopAllSfx: () => void }, 'stopAllSfx');

    expect(scene.battleOutroView).toBeNull();

    // 1. Direct explore -> victory (5F stairs descend)
    const victoryState: RunState = {
      ...exploreRun,
      tick: exploreRun.tick + 1,
      floor: 5,
      phase: 'victory',
      battle: null,
      lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'victory' }],
    };
    scene.updatePresentationState({ type: 'descend' }, exploreRun, victoryState, null);
    expect(vfxClearSpy).toHaveBeenCalledTimes(1);
    expect(stopAllSfxSpy).toHaveBeenCalledTimes(1);

    // 2. Direct explore -> gameover (e.g. sole ally KO on battle entry via enemy on_enter)
    const gameoverState: RunState = {
      ...exploreRun,
      tick: exploreRun.tick + 2,
      phase: 'gameover',
      battle: null,
      stats: { ...exploreRun.stats, deathFloor: 1, deathCause: 'party_defeated' },
      lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'gameover' }],
    };
    scene.updatePresentationState({ type: 'move', dir: 'right' }, exploreRun, gameoverState, null);
    expect(vfxClearSpy).toHaveBeenCalledTimes(2);
    expect(stopAllSfxSpy).toHaveBeenCalledTimes(2);

    // 3. Repeated gameover -> gameover without battle/outro should NOT spuriously clear/stop
    const gameoverIgnored: RunState = {
      ...gameoverState,
      tick: gameoverState.tick + 1,
      lastEvents: [{ type: 'action_ignored', inputType: 'move', reason: 'not_in_explore_phase' }],
    };
    scene.updatePresentationState({ type: 'move', dir: 'left' }, gameoverState, gameoverIgnored, null);
    expect(vfxClearSpy).toHaveBeenCalledTimes(2);
    expect(stopAllSfxSpy).toHaveBeenCalledTimes(2);

    // 4. Partial vfx/audio stubs without clear/stopAllSfx must not throw
    const origVfx = scene.vfx;
    const origAudio = scene.audio;
    scene.vfx = {} as unknown as ExploreSceneTestAccess['vfx'];
    scene.audio = {} as unknown as ExploreSceneTestAccess['audio'];
    try {
      expect(() =>
        scene.updatePresentationState({ type: 'descend' }, exploreRun, victoryState, null),
      ).not.toThrow();
    } finally {
      scene.vfx = origVfx;
      scene.audio = origAudio;
    }
  });
});

// =============================================================================
// [R69-6][P2] ExploreScene.syncMotionStimulusMode Number.isFinite guard against NaN timer poisoning
// =============================================================================

describe('[R69-6][P2] syncMotionStimulusMode guards undefined/non-finite timers against NaN', () => {
  it('does not write NaN into undefined outro/cadence timers on Object.create(ExploreScene.prototype) stubs', () => {
    const stub = Object.create(ExploreScene.prototype) as Record<string, unknown>;
    stub['storedMotionChoice'] = 'reduced';
    stub['osReducedMotion'] = false;
    stub['vfx'] = { setReducedMotion: () => {}, setReducedStimulus: () => {} };
    stub['bossStageDirector'] = { setReducedMotion: () => {}, setReducedStimulus: () => {} };
    stub['audio'] = { setReducedStimulus: () => {} };
    stub['syncContainerMotionClasses'] = () => {};
    stub['shrineBurst'] = null;
    stub['trapBurst'] = null;
    stub['tideSurgeBurst'] = null;
    stub['altarBurst'] = null;
    stub['secretRevealBurst'] = null;
    stub['clickTileFeedbackRemainingSec'] = 0;
    stub['foeTrailHpByUid'] = new Map();
    stub['foeTrailToneByUid'] = new Map();
    stub['battleEntrance'] = { isActive: () => false, getSnapshot: () => ({ mode: 'reduced' }) };
    stub['refreshViewModel'] = () => {};
    // Intentionally leave boundOutroConvergeRemainingSec, battleOutroRemainingSec, battleTurnCadenceRemainingSec undefined!

    (stub as unknown as ExploreSceneTestAccess).syncMotionStimulusMode();

    expect(Number.isNaN(stub['boundOutroConvergeRemainingSec'])).toBe(false);
    expect(Number.isNaN(stub['battleOutroRemainingSec'])).toBe(false);
    expect(Number.isNaN(stub['battleTurnCadenceRemainingSec'])).toBe(false);
  });

  it('still clamps finite positive timers in reduced motion and keeps explore interaction unlocked at 0', () => {
    const exploreRun = createRun(69601, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const scene = createHeadlessExploreScene(exploreRun);
    scene.isPreview = false;
    scene.storedMotionChoice = 'reduced';
    scene.battleOutroView = null;
    scene.battleOutroRemainingSec = 0;
    scene.boundOutroConvergeRemainingSec = 0;
    scene.battleTurnCadenceRemainingSec = 0;
    scene.syncMotionStimulusMode();
    expect(scene.battleOutroRemainingSec).toBe(0);
    expect(scene.canInteractWithExploreStage()).toBe(true);

    const battleRun = enterFirstNormalBattle(69602);
    const battleScene = createHeadlessExploreScene(battleRun);
    battleScene.storedMotionChoice = 'reduced';
    battleScene.boundOutroConvergeRemainingSec = 1.5;
    battleScene.battleOutroHideFoePlate = false;
    battleScene.battleOutroRemainingSec = 1.5;
    battleScene.battleTurnCadenceRemainingSec = 2.0;
    battleScene.syncMotionStimulusMode();
    expect(battleScene.boundOutroConvergeRemainingSec).toBe(0.16);
    expect(battleScene.battleOutroRemainingSec).toBe(0.42);
    expect(battleScene.battleTurnCadenceRemainingSec).toBe(battleScene.getBattleTurnCadenceSec());

    battleScene.battleOutroHideFoePlate = true;
    battleScene.battleOutroRemainingSec = 1.5;
    battleScene.syncMotionStimulusMode();
    expect(battleScene.battleOutroRemainingSec).toBe(0.62);
  });
});
